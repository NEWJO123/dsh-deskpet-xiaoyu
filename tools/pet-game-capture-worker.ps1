# pet-game-capture-worker.ps1 -- persistent game-window capture worker.
# ============================================================================
# One long-lived PowerShell process for the game companion fast layer.
# Add-Type compiles the P/Invoke + metrics engine ONCE at startup; after that it
# reads one JSON command per line from stdin and writes exactly one ASCII JSON
# line per command to stdout. Diagnostics go to stderr. No temp files, no
# network, no input injection, no window mutation.
#
# Commands (stdin, UTF-8 JSON per line):
#   {"id":1,"cmd":"metrics","proc":"Game","width":320,"height":180,
#    "regions":[{"id":"health","box":[0.02,0.80,0.20,0.06]}]}
#   {"id":2,"cmd":"frames","proc":"Game","count":3,"intervalMs":120,
#    "width":960,"quality":72}
#   {"id":3,"cmd":"ping"}
#   {"id":4,"cmd":"quit"}
#
# Responses (stdout, ASCII JSON per line; "id" echoed when supplied):
#   {"id":1,"ok":true,"at":1760000000000,"w":320,"h":180,
#    "metrics":{"brightness":0.42,"diff":0.03,"motion":0.05,"flash":0.01,
#               "dhash":"a3f0...","blocks":[16 numbers],
#               "hud":[{"id":"health","brightness":0.3,"r":0.8,"g":0.1,"b":0.1}]}}
#   {"id":2,"ok":true,"frames":[{"at":...,"w":960,"h":540,"bytes":12345,
#                                 "base64":"..."}]}
#   {"ok":false,"code":"no-window","error":"..."}
#
# Design notes:
# - ASCII-ONLY source. PS 5.1 decodes a BOM-less .ps1 using the ANSI code page,
#   so any non-ASCII literal would silently corrupt. All emitted JSON is ASCII
#   (non-ASCII exception text is \uXXXX escaped by C# / Write-JsonLine).
# - Window selection: largest visible, non-minimized window of the requested
#   process whose rect is at least 64x64 (large enough to be the game, not a
#   tooltip/popup). PetHost windows are never captured.
# - Capture: GDI CopyFromScreen of the window rect only when the target is the
#   foreground process (otherwise it would photograph whatever covers it);
#   occluded/background targets use PrintWindow(PW_RENDERFULLCONTENT). If both
#   fail (locked desktop / protected surface) a clear ASCII error is returned.
# - metrics are computed inside C# on a 320x180 downscale (or the requested
#   size), against the previous metrics frame. No JPEG is produced for metrics.
# - frames are JPEG-encoded in memory and returned as base64. Nothing is ever
#   written to disk.
# - A closed stdin (parent went away) ends the loop with exit code 0.
# ============================================================================

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try { [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

function Note([string]$m) {
  try { [Console]::Error.WriteLine($m) } catch { }
}

# Emit one line that is guaranteed pure ASCII JSON (escapes anything > 0x7E).
# Use for short PowerShell-generated lines; big C# payloads use Write-RawLine
# because the C# side already guarantees ASCII (base64/numbers/hex only).
function Write-JsonLine([string]$json) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $json.ToCharArray()) {
    $code = [int]$ch
    if ($code -lt 32 -or $code -gt 126) {
      [void]$sb.Append(('\u{0:x4}' -f $code))
    } else {
      [void]$sb.Append($ch)
    }
  }
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}

function Write-RawLine([string]$json) {
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Add-Id([string]$json, $id) {
  if ($null -eq $id) { return $json }
  $idJson = ConvertTo-Json $id -Compress
  if ($json.Length -gt 0 -and $json[0] -eq [char]'{') {
    return ('{"id":' + $idJson + ',' + $json.Substring(1))
  }
  return $json
}

function Error-Json($id, [string]$code, [string]$message) {
  $safe = ConvertTo-Json ([ordered]@{ ok = $false; code = $code; error = $message }) -Compress -Depth 3
  return (Add-Id $safe $id)
}

function Clamp-Int($v, [int]$min, [int]$max, [int]$def) {
  if ($null -eq $v) { return $def }
  try { $n = [int][double]$v } catch { return $def }
  if ($n -lt $min) { return $min }
  if ($n -gt $max) { return $max }
  return $n
}

# --- embedded engine (C# 5 syntax: PS 5.1 ships the .NET Framework compiler) --
$csSource = @'
namespace PetGameCapture {
  using System;
  using System.Collections.Generic;
  using System.Diagnostics;
  using System.Drawing;
  using System.Drawing.Imaging;
  using System.Globalization;
  using System.IO;
  using System.Runtime.InteropServices;
  using System.Text;

  public static class Native {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    public const int SM_XVIRTUALSCREEN = 76;
    public const int SM_YVIRTUALSCREEN = 77;
    public const int SM_CXVIRTUALSCREEN = 78;
    public const int SM_CYVIRTUALSCREEN = 79;

    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out RECT rect, int size);
    [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")] public static extern bool SetStretchBltMode(IntPtr hdc, int mode);
    [DllImport("gdi32.dll")] public static extern bool StretchBlt(IntPtr hdcDest, int xDest, int yDest, int wDest, int hDest, IntPtr hdcSrc, int xSrc, int ySrc, int wSrc, int hSrc, uint rop);

    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    public static bool EnableDpiAwareness() {
      try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return true; } catch { }
      try { return SetProcessDPIAware(); } catch { }
      return false;
    }

    public static int[] WindowRect(IntPtr hWnd) {
      RECT r;
      try {
        int hr = DwmGetWindowAttribute(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
        if (hr == 0) { int[] a = Pack(r); if (a != null) return a; }
      } catch { }
      try { if (GetWindowRect(hWnd, out r)) return Pack(r); } catch { }
      return null;
    }

    private static int[] Pack(RECT r) {
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (w <= 0 || h <= 0) return null;
      return new int[] { r.Left, r.Top, w, h };
    }

    // True when the captured window belongs to the foreground process. Screen
    // copy is only trustworthy then; otherwise it would photograph whatever
    // window covers the target (observed: capturing the DSH panel instead of
    // the game). Occluded targets use PrintWindow instead.
    public static bool IsForegroundTarget(IntPtr hWnd) {
      try {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        if (fg == hWnd) return true;
        uint p1; uint p2;
        GetWindowThreadProcessId(fg, out p1);
        GetWindowThreadProcessId(hWnd, out p2);
        return p1 != 0 && p1 == p2;
      } catch { return false; }
    }

    // Largest visible, non-minimized window of the named process with area >=
    // 64x64 (largest avoids tiny helper popups). PetHost (the desk pet itself)
    // is always skipped so the worker can never photograph the pet instead of
    // the game.
    public static IntPtr FindWindow(string proc) {
      string want = proc == null ? "" : proc.Trim();
      if (want.Length == 0) return IntPtr.Zero;
      if (want.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) want = want.Substring(0, want.Length - 4);
      if (want.Equals("PetHost", StringComparison.OrdinalIgnoreCase)) return IntPtr.Zero;
      HashSet<int> pids = new HashSet<int>();
      Process[] ps = null;
      try { ps = Process.GetProcessesByName(want); } catch { return IntPtr.Zero; }
      if (ps == null || ps.Length == 0) return IntPtr.Zero;
      foreach (Process p in ps) {
        try { pids.Add(p.Id); } catch { }
        try { p.Dispose(); } catch { }
      }
      IntPtr found = IntPtr.Zero;
      long bestArea = 0;
      EnumProc cb = delegate(IntPtr h, IntPtr l) {
        if (!IsWindowVisible(h)) return true;
        if (IsIconic(h)) return true;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        if (pid == 0 || !pids.Contains((int)pid)) return true;
        int[] r = WindowRect(h);
        if (r == null || r[2] < 64 || r[3] < 64) return true;
        long area = (long)r[2] * (long)r[3];
        if (area > bestArea) { bestArea = area; found = h; }
        return true;
      };
      try { EnumWindows(cb, IntPtr.Zero); } catch { return IntPtr.Zero; }
      return bestArea >= 64L * 64L ? found : IntPtr.Zero;
    }

    private static IntPtr _cachedHwnd = IntPtr.Zero;
    private static string _cachedProc = "";

    // Cached variant for the 10fps metrics path: verifying one known handle is
    // much cheaper than Process.GetProcessesByName + EnumWindows every frame.
    // Handle is re-found automatically when the window closes / hides / shrinks.
    public static IntPtr FindWindowCached(string proc) {
      string want = proc == null ? "" : proc.Trim();
      if (want.Length == 0) return IntPtr.Zero;
      if (want.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) want = want.Substring(0, want.Length - 4);
      if (_cachedHwnd != IntPtr.Zero && _cachedProc.Equals(want, StringComparison.OrdinalIgnoreCase)) {
        try {
          if (IsWindow(_cachedHwnd) && IsWindowVisible(_cachedHwnd) && !IsIconic(_cachedHwnd)) {
            int[] rr = WindowRect(_cachedHwnd);
            if (rr != null && rr[2] >= 64 && rr[3] >= 64) return _cachedHwnd;
          }
        } catch { }
      }
      IntPtr h = FindWindow(want);
      _cachedHwnd = h;
      _cachedProc = want;
      return h;
    }
  }

  public static class Engine {
    private static double[] _prevGray = null;
    private static int _prevW = 0;
    private static int _prevH = 0;
    private static double _prevBright = 0;
    private static ImageCodecInfo _jpeg = null;

    private static long NowMs() {
      return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    }

    private static string Num(double v) {
      if (double.IsNaN(v) || double.IsInfinity(v)) v = 0;
      return Math.Round(v, 4).ToString("0.####", CultureInfo.InvariantCulture);
    }

    private static string JsonEscape(string s) {
      if (s == null) return "";
      StringBuilder sb = new StringBuilder(s.Length + 8);
      foreach (char c in s) {
        if (c == '"') sb.Append("\\\"");
        else if (c == '\\') sb.Append("\\\\");
        else if (c == '\r') sb.Append("\\r");
        else if (c == '\n') sb.Append("\\n");
        else if (c == '\t') sb.Append("\\t");
        else if (c < 32 || c > 126) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
        else sb.Append(c);
      }
      return sb.ToString();
    }

    private static string Error(string code, string msg) {
      return "{\"ok\":false,\"code\":\"" + JsonEscape(code) + "\",\"error\":\"" + JsonEscape(msg) + "\"}";
    }

    // 2026-11-16: a plain screen copy also captures the pet's own diary/danmaku
    // overlays; the VLM then mistakes that overlay for the game. Full frames use
    // PrintWindow first because it draws only the target window itself.
    private static bool MostlyBlack(Bitmap bmp) {
      try {
        int stepX = Math.Max(1, bmp.Width / 16);
        int stepY = Math.Max(1, bmp.Height / 16);
        double sum = 0; int n = 0;
        for (int y = 0; y < bmp.Height; y += stepY) {
          for (int x = 0; x < bmp.Width; x += stepX) {
            Color c = bmp.GetPixel(x, y);
            sum += (c.R * 0.299 + c.G * 0.587 + c.B * 0.114) / 255.0;
            n++;
          }
        }
        return n > 0 && sum / n < 0.015;
      } catch { return true; }
    }

    private static Bitmap CaptureWindow(IntPtr hWnd, int[] rect) {
      int x = rect[0]; int y = rect[1]; int w = rect[2]; int h = rect[3];
      int vx = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
      int vy = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
      int vw = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
      int vh = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
      if (vw <= 0 || vh <= 0) {
        vx = 0; vy = 0;
        vw = Native.GetSystemMetrics(0); vh = Native.GetSystemMetrics(1);
      }
      int cx0 = Math.Max(x, vx); int cy0 = Math.Max(y, vy);
      int cx1 = Math.Min(x + w, vx + vw); int cy1 = Math.Min(y + h, vy + vh);
      int cw = cx1 - cx0; int ch = cy1 - cy0;
      Bitmap bmp = null;
      /* 2026-11-16 fix "screen flashes 3 times while gaming":
       *   PrintWindow(PW_RENDERFULLCONTENT) forces the game to redraw on every call;
       *   understandNow captures 3 frames per look (count=3, intervalMs=120),
       *   so the game flashed 3 times per cycle.
       *   => Use screen copy first when the target is foreground. CopyFromScreen only
       *      reads pixels and never touches the game renderer, so it cannot flash.
       *   Tradeoff: the pet's own danmaku/bubbles are included in the capture; the
       *   vision prompt now explicitly tells the model to ignore the pet's own overlay.
       *   PrintWindow is only a fallback when the target is not foreground (invisible then). */
      if (cw >= 8 && ch >= 8 && Native.IsForegroundTarget(hWnd)) {
        try {
          bmp = new Bitmap(cw, ch, PixelFormat.Format24bppRgb);
          using (Graphics g = Graphics.FromImage(bmp)) {
            g.CopyFromScreen(cx0, cy0, 0, 0, new Size(cw, ch), CopyPixelOperation.SourceCopy);
          }
        } catch {
          if (bmp != null) { try { bmp.Dispose(); } catch { } bmp = null; }
        }
      }
      if (bmp == null) {
        /* Screen copy unavailable (target not foreground): ask the window to render itself. */
        try {
          bmp = new Bitmap(w, h, PixelFormat.Format24bppRgb);
          using (Graphics g = Graphics.FromImage(bmp)) {
            IntPtr hdc = g.GetHdc();
            try { Native.PrintWindow(hWnd, hdc, 2); } finally { g.ReleaseHdc(hdc); }
          }
          if (MostlyBlack(bmp)) { try { bmp.Dispose(); } catch { } bmp = null; }
        } catch {
          if (bmp != null) { try { bmp.Dispose(); } catch { } bmp = null; }
        }
      }
      return bmp;
    }

    // One-pass capture+downscale for metrics: StretchBlt from the screen DC
    // straight into a small bitmap. Avoids copying a multi-megapixel window
    // bitmap 10 times per second just to throw the pixels away.
    private static Bitmap CaptureWindowScaled(IntPtr hWnd, int[] rect, int outW, int outH, bool speedCrop) {
      int x = rect[0]; int y = rect[1]; int w = rect[2]; int h = rect[3];
      int vx = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
      int vy = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
      int vw = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
      int vh = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
      if (vw <= 0 || vh <= 0) {
        vx = 0; vy = 0;
        vw = Native.GetSystemMetrics(0); vh = Native.GetSystemMetrics(1);
      }
      int cx0 = Math.Max(x, vx); int cy0 = Math.Max(y, vy);
      int cx1 = Math.Min(x + w, vx + vw); int cy1 = Math.Min(y + h, vy + vh);
      int cw = cx1 - cx0; int ch = cy1 - cy0;
      if (cw < 8 || ch < 8) return null;
      if (!Native.IsForegroundTarget(hWnd)) return null;
      /* 2026-11-16 speed crop: for motion-only metrics, sample the central 70%
       * of the window. A 2388x1668 full-window StretchBlt scans ~4M pixels and
       * dropped the loop to 6-8fps; central 70% keeps 49% of source pixels.
       * When HUD regions are requested (ids non-empty), keep the full frame so
       * normalized HUD coordinates stay accurate. */
      int sx = cx0, sy = cy0, sw = cw, sh = ch;
      if (speedCrop && cw >= 64 && ch >= 64) {
        sw = Math.Max(8, (int)(cw * 0.70));
        sh = Math.Max(8, (int)(ch * 0.70));
        sx = cx0 + (cw - sw) / 2;
        sy = cy0 + (ch - sh) / 2;
      }
      Bitmap bmp = null;
      Graphics g = null;
      IntPtr hdcDest = IntPtr.Zero;
      IntPtr hdcScreen = IntPtr.Zero;
      try {
        bmp = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
        g = Graphics.FromImage(bmp);
        hdcDest = g.GetHdc();
        hdcScreen = Native.GetDC(IntPtr.Zero);
        if (hdcScreen == IntPtr.Zero) throw new InvalidOperationException("no screen dc");
        Native.SetStretchBltMode(hdcDest, 3); // COLORONCOLOR
        bool ok = Native.StretchBlt(hdcDest, 0, 0, outW, outH, hdcScreen, sx, sy, sw, sh, 0x00CC0020);
        if (!ok) throw new InvalidOperationException("stretchblt failed");
        return bmp;
      } catch {
        if (bmp != null) { try { bmp.Dispose(); } catch { } bmp = null; }
        return null;
      } finally {
        if (hdcScreen != IntPtr.Zero) { try { Native.ReleaseDC(IntPtr.Zero, hdcScreen); } catch { } }
        if (g != null) {
          if (hdcDest != IntPtr.Zero) { try { g.ReleaseHdc(hdcDest); } catch { } }
          try { g.Dispose(); } catch { }
        }
      }
    }

    private static Bitmap ResizeBitmap(Bitmap src, int w, int h, bool fast) {
      Bitmap dst = new Bitmap(w, h, PixelFormat.Format24bppRgb);
      using (Graphics g = Graphics.FromImage(dst)) {
        g.InterpolationMode = fast
          ? System.Drawing.Drawing2D.InterpolationMode.Bilinear
          : System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
        g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
        g.DrawImage(src, new Rectangle(0, 0, w, h));
      }
      return dst;
    }

    // Compact BGR24 bytes, top-down, stride stripped.
    private static byte[] LockBytes(Bitmap bmp, out int w, out int h) {
      w = bmp.Width; h = bmp.Height;
      BitmapData bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      try {
        byte[] data = new byte[w * h * 3];
        int stride = bd.Stride;
        int absStride = Math.Abs(stride);
        byte[] row = new byte[absStride];
        for (int y = 0; y < h; y++) {
          IntPtr line = new IntPtr(bd.Scan0.ToInt64() + (long)y * stride);
          Marshal.Copy(line, row, 0, absStride);
          Buffer.BlockCopy(row, 0, data, y * w * 3, w * 3);
        }
        return data;
      } finally {
        bmp.UnlockBits(bd);
      }
    }

    // Box-average downsample of a grayscale plane (used by dHash 9x8 and blocks).
    private static double[] DownsampleGray(double[] gray, int w, int h, int nw, int nh) {
      double[] outp = new double[nw * nh];
      for (int y = 0; y < nh; y++) {
        int y0 = (int)Math.Floor((double)y * h / nh);
        int y1 = (int)Math.Floor((double)(y + 1) * h / nh);
        if (y1 <= y0) y1 = y0 + 1;
        if (y1 > h) y1 = h;
        for (int x = 0; x < nw; x++) {
          int x0 = (int)Math.Floor((double)x * w / nw);
          int x1 = (int)Math.Floor((double)(x + 1) * w / nw);
          if (x1 <= x0) x1 = x0 + 1;
          if (x1 > w) x1 = w;
          double sum = 0; int n = 0;
          for (int yy = y0; yy < y1; yy++) {
            for (int xx = x0; xx < x1; xx++) { sum += gray[yy * w + xx]; n++; }
          }
          outp[y * nw + x] = n > 0 ? sum / n : 0;
        }
      }
      return outp;
    }

    // 64-bit dHash: 9x8 grayscale, one bit per horizontal neighbour pair.
    private static string Dhash(double[] gray, int w, int h) {
      double[] s = DownsampleGray(gray, w, h, 9, 8);
      ulong bits = 0;
      for (int y = 0; y < 8; y++) {
        for (int x = 0; x < 8; x++) {
          bits <<= 1;
          if (s[y * 9 + x] > s[y * 9 + x + 1]) bits |= 1UL;
        }
      }
      return bits.ToString("x16", CultureInfo.InvariantCulture);
    }

    private static ImageCodecInfo JpegCodec() {
      if (_jpeg != null) return _jpeg;
      ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
      for (int i = 0; i < codecs.Length; i++) {
        if (codecs[i].MimeType == "image/jpeg") { _jpeg = codecs[i]; break; }
      }
      return _jpeg;
    }

    private static byte[] EncodeJpeg(Bitmap bmp, int quality) {
      if (quality < 1) quality = 1;
      if (quality > 100) quality = 100;
      ImageCodecInfo codec = JpegCodec();
      if (codec == null) return null;
      using (EncoderParameters ep = new EncoderParameters(1)) {
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
        using (MemoryStream ms = new MemoryStream()) {
          bmp.Save(ms, codec, ep);
          return ms.ToArray();
        }
      }
    }

    public static string CaptureMetrics(string proc, int outW, int outH, string[] ids, double[] boxes) {
      if (outW < 8) outW = 8;
      if (outH < 8) outH = 8;
      IntPtr hWnd = Native.FindWindowCached(proc);
      if (hWnd == IntPtr.Zero) return Error("no-window", "no visible window for process");
      int[] rect = Native.WindowRect(hWnd);
      if (rect == null) return Error("no-window", "no window rect");
      Bitmap full = null;
      bool speedCrop = ids == null || ids.Length == 0;
      Bitmap small = CaptureWindowScaled(hWnd, rect, outW, outH, speedCrop);
      if (small == null) {
        full = CaptureWindow(hWnd, rect);
        if (full == null) return Error("capture-failed", "copyfromscreen and printwindow failed");
        small = ResizeBitmap(full, outW, outH, true);
      }
      try {
          int w; int h;
          byte[] px = LockBytes(small, out w, out h);
          int n = w * h;
          double[] gray = new double[n];
          double sum = 0;
          for (int i = 0; i < n; i++) {
            int o = i * 3;
            double l = (px[o + 2] * 0.299 + px[o + 1] * 0.587 + px[o] * 0.114) / 255.0;
            gray[i] = l; sum += l;
          }
          double bright = n > 0 ? sum / n : 0;
          double diff = 0; double motion = 0;
          bool havePrev = _prevGray != null && _prevW == w && _prevH == h;
          if (havePrev) {
            double dsum = 0; int mcount = 0;
            for (int i = 0; i < n; i++) {
              double d = Math.Abs(gray[i] - _prevGray[i]);
              dsum += d;
              if (d * 255.0 > 20.0) mcount++;
            }
            diff = n > 0 ? dsum / n : 0;
            motion = n > 0 ? (double)mcount / n : 0;
          }
          double flash = havePrev ? Math.Abs(bright - _prevBright) : 0;
          string dhash = Dhash(gray, w, h);
          double[] blocks = DownsampleGray(gray, w, h, 4, 4);

          StringBuilder sb = new StringBuilder(768);
          sb.Append("{\"ok\":true,\"at\":").Append(NowMs());
          sb.Append(",\"w\":").Append(w).Append(",\"h\":").Append(h);
          sb.Append(",\"metrics\":{\"brightness\":").Append(Num(bright));
          sb.Append(",\"diff\":").Append(Num(diff));
          sb.Append(",\"motion\":").Append(Num(motion));
          sb.Append(",\"flash\":").Append(Num(flash));
          sb.Append(",\"dhash\":\"").Append(dhash).Append("\"");
          sb.Append(",\"blocks\":[");
          for (int i = 0; i < blocks.Length; i++) {
            if (i > 0) sb.Append(',');
            sb.Append(Num(blocks[i]));
          }
          sb.Append("],\"hud\":[");
          int hudCount = 0;
          if (ids != null && boxes != null) {
            for (int i = 0; i < ids.Length; i++) {
              if (i * 4 + 3 >= boxes.Length) break;
              double bx = boxes[i * 4]; double by = boxes[i * 4 + 1];
              double bw = boxes[i * 4 + 2]; double bh = boxes[i * 4 + 3];
              bool norm = bx >= 0 && bx <= 1 && by >= 0 && by <= 1 && bw > 0 && bw <= 1 && bh > 0 && bh <= 1;
              int rx; int ry; int rw; int rh;
              if (norm) {
                rx = (int)Math.Floor(bx * w); ry = (int)Math.Floor(by * h);
                rw = (int)Math.Ceiling(bw * w); rh = (int)Math.Ceiling(bh * h);
              } else {
                rx = (int)Math.Round(bx); ry = (int)Math.Round(by);
                rw = (int)Math.Round(bw); rh = (int)Math.Round(bh);
              }
              if (rx < 0) rx = 0;
              if (ry < 0) ry = 0;
              if (rx >= w) rx = w - 1;
              if (ry >= h) ry = h - 1;
              if (rx + rw > w) rw = w - rx;
              if (ry + rh > h) rh = h - ry;
              if (rw < 1 || rh < 1) continue;
              double sr = 0; double sg = 0; double sblue = 0; int cnt = 0;
              for (int yy = ry; yy < ry + rh; yy++) {
                for (int xx = rx; xx < rx + rw; xx++) {
                  int o = (yy * w + xx) * 3;
                  sblue += px[o]; sg += px[o + 1]; sr += px[o + 2]; cnt++;
                }
              }
              if (cnt == 0) continue;
              if (hudCount > 0) sb.Append(',');
              double dn = (double)cnt;
              sb.Append("{\"id\":\"").Append(JsonEscape(ids[i])).Append("\",\"brightness\":");
              sb.Append(Num((sr * 0.299 + sg * 0.587 + sblue * 0.114) / (255.0 * dn)));
              sb.Append(",\"r\":").Append(Num(sr / (255.0 * dn)));
              sb.Append(",\"g\":").Append(Num(sg / (255.0 * dn)));
              sb.Append(",\"b\":").Append(Num(sblue / (255.0 * dn))).Append('}');
              hudCount++;
            }
          }
          sb.Append("]}}");
          _prevGray = gray; _prevW = w; _prevH = h; _prevBright = bright;
          return sb.ToString();
      } catch (Exception ex) {
        return Error("metrics-failed", ex.Message);
      } finally {
        if (small != null) { try { small.Dispose(); } catch { } }
        if (full != null) { try { full.Dispose(); } catch { } }
      }
    }

    public static string CaptureFrames(string proc, int count, int intervalMs, int maxWidth, int quality) {
      if (count < 1) count = 1;
      if (count > 10) count = 10;
      IntPtr hWnd = Native.FindWindowCached(proc);
      if (hWnd == IntPtr.Zero) return Error("no-window", "no visible window for process");
      StringBuilder body = new StringBuilder(1024 * 256);
      int made = 0;
      for (int i = 0; i < count; i++) {
        if (!Native.IsWindow(hWnd)) {
          hWnd = Native.FindWindowCached(proc);
          if (hWnd == IntPtr.Zero) break;
        }
        int[] rect = Native.WindowRect(hWnd);
        if (rect == null) break;
        Bitmap full = CaptureWindow(hWnd, rect);
        if (full == null) break;
        Bitmap outBmp = full;
        try {
          int outW = full.Width; int outH = full.Height;
          if (maxWidth > 0 && outW > maxWidth) {
            outW = maxWidth;
            outH = (int)Math.Round((double)full.Height * maxWidth / full.Width);
            if (outH < 1) outH = 1;
            outBmp = ResizeBitmap(full, outW, outH, false);
          }
          long at = NowMs();
          byte[] jpeg = EncodeJpeg(outBmp, quality);
          if (jpeg != null && jpeg.Length > 0) {
            if (made > 0) body.Append(',');
            body.Append("{\"at\":").Append(at)
              .Append(",\"w\":").Append(outW)
              .Append(",\"h\":").Append(outH)
              .Append(",\"bytes\":").Append(jpeg.Length)
              .Append(",\"base64\":\"").Append(Convert.ToBase64String(jpeg)).Append("\"}");
            made++;
          }
        } finally {
          if (outBmp != full) { try { outBmp.Dispose(); } catch { } }
          try { full.Dispose(); } catch { }
        }
        if (i < count - 1 && intervalMs > 0) System.Threading.Thread.Sleep(intervalMs);
      }
      if (made == 0) return Error("capture-failed", "no frames captured");
      return "{\"ok\":true,\"frames\":[" + body.ToString() + "]}";
    }
  }
}
'@

try {
  Add-Type -AssemblyName System.Drawing | Out-Null
  if (-not ('PetGameCapture.Engine' -as [type])) {
    Add-Type -TypeDefinition $csSource -Language CSharp -ReferencedAssemblies System.Drawing -ErrorAction Stop
  }
  $dpiOk = [PetGameCapture.Native]::EnableDpiAwareness()
  Note ("worker ready dpi=" + $dpiOk + " pid=" + $PID)
} catch {
  Note ("startup failed: " + $_.Exception.Message)
  Write-JsonLine (ConvertTo-Json ([ordered]@{ ok = $false; code = 'startup'; error = $_.Exception.Message }) -Compress -Depth 3)
  exit 1
}

$quit = $false
while ($true) {
  $line = $null
  try { $line = [Console]::In.ReadLine() } catch { break }
  if ($null -eq $line) { break }
  $text = ([string]$line).Trim()
  if ($text.Length -eq 0) { continue }

  $req = $null
  try {
    $req = $text | ConvertFrom-Json
  } catch {
    Note ("bad json: " + $_.Exception.Message)
    Write-JsonLine '{"ok":false,"code":"bad-json","error":"invalid json"}'
    continue
  }

  $id = $null
  try { if ($null -ne $req.id) { $id = $req.id } } catch { }
  $cmd = ''
  try { if ($null -ne $req.cmd) { $cmd = ([string]$req.cmd).Trim().ToLowerInvariant() } } catch { }

  if ($cmd -eq 'quit') {
    Write-RawLine (Add-Id '{"ok":true}' $id)
    $quit = $true
  } elseif ($cmd -eq 'ping') {
    Write-RawLine (Add-Id ('{"ok":true,"worker":true,"pid":' + $PID + '}') $id)
  } elseif ($cmd -eq 'metrics') {
    try {
      $proc = ''
      if ($null -ne $req.proc) { $proc = ([string]$req.proc).Trim() }
      $w = Clamp-Int $req.width 16 1280 320
      $h = Clamp-Int $req.height 16 720 180
      $ids = New-Object 'System.Collections.Generic.List[string]'
      $boxes = New-Object 'System.Collections.Generic.List[double]'
      if ($null -ne $req.regions) {
        foreach ($r in @($req.regions)) {
          if ($null -eq $r) { continue }
          $rid = ''
          if ($null -ne $r.id) { $rid = ([string]$r.id).Trim() }
          if ($rid.Length -eq 0) { continue }
          if ($rid.Length -gt 32) { $rid = $rid.Substring(0, 32) }
          $box = @($r.box)
          if ($box.Count -ne 4) { continue }
          $vals = New-Object 'System.Collections.Generic.List[double]'
          $good = $true
          foreach ($v in $box) {
            $n = 0.0
            if (-not [double]::TryParse([string]$v, [ref]$n)) { $good = $false; break }
            $vals.Add($n)
          }
          if (-not $good) { continue }
          $ids.Add($rid)
          $boxes.Add($vals[0]); $boxes.Add($vals[1]); $boxes.Add($vals[2]); $boxes.Add($vals[3])
        }
      }
      $json = [PetGameCapture.Engine]::CaptureMetrics($proc, $w, $h, $ids.ToArray(), $boxes.ToArray())
      Write-RawLine (Add-Id $json $id)
    } catch {
      Write-JsonLine (Error-Json $id 'metrics-error' $_.Exception.Message)
    }
  } elseif ($cmd -eq 'frames') {
    try {
      $proc = ''
      if ($null -ne $req.proc) { $proc = ([string]$req.proc).Trim() }
      $count = Clamp-Int $req.count 1 10 3
      $intervalMs = Clamp-Int $req.intervalMs 0 2000 120
      $w = Clamp-Int $req.width 16 4096 960
      $quality = Clamp-Int $req.quality 1 100 72
      $json = [PetGameCapture.Engine]::CaptureFrames($proc, $count, $intervalMs, $w, $quality)
      Write-RawLine (Add-Id $json $id)
    } catch {
      Write-JsonLine (Error-Json $id 'frames-error' $_.Exception.Message)
    }
  } else {
    Write-JsonLine (Error-Json $id 'bad-command' ('unknown cmd: ' + $cmd))
  }

  if ($quit) { break }
}

exit 0
