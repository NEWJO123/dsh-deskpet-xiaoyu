# pet-grab.ps1 -- grab one frame of the screen (foreground window or whole virtual desktop)
# ============================================================================
# Prints EXACTLY ONE line of JSON on stdout (the host parses it); every other
# message goes to stderr. Exit code 0 = ok, 1 = failure (JSON still printed).
#
# Usage (all parameters optional; bare invocation works):
#   powershell -NoProfile -ExecutionPolicy Bypass -File pet-grab.ps1 `
#       [-OutDir <dir>] [-Mode window|full] [-MaxWidth 1600] [-Quality 80] [-KeepDays 1] `
#       [-Roi x,y,w,h] [-RoiWidth 900]
#
# Design notes (why it looks like this):
# - PURE READ-ONLY observation. The whole P/Invoke surface imported below is
#   read-only: window handle, window geometry, window title, owning process id,
#   screen metrics and a BitBlt of the desktop. Not a single input-injection or
#   window-mutating entry point is imported or called -- it never moves the
#   cursor, never clicks, never types, never changes focus, never resizes or
#   closes anything, and it does not touch the clipboard. (Names of the input
#   injection APIs are deliberately not spelled out here so that a grep-based
#   audit of this file stays clean.)
# - No machine-specific absolute path is hardcoded anywhere. The default output
#   directory is derived from the TEMP environment variable at run time, and
#   every path used by the script comes from a parameter or from that variable.
# - The JPEG frame is written to disk so the caller can inspect it; nothing is
#   uploaded anywhere and no network access happens at all.
# - ASCII-ONLY source on purpose: Windows PowerShell 5.1 decodes a .ps1 file
#   without a BOM using the ANSI code page, so non-ASCII literals inside the
#   script would silently corrupt. Keeping the file pure ASCII makes the script
#   behave identically on any code page. The JSON we emit is ASCII-escaped for
#   the same reason (see Write-JsonLine).
param(
  [string]$OutDir = '',
  [string]$Mode = 'window',
  [int]$MaxWidth = 1600,
  [int]$Quality = 80,
  [int]$KeepDays = 1,
  # Process name to skip when picking the window to capture.
  # The desk pet itself is a topmost always-on-top window: the moment the user
  # clicks her she becomes the foreground window, and a naive capture would then
  # photograph the pet instead of what the user is actually doing (observed for
  # real: she stared at herself). So when the foreground window belongs to this
  # process we walk the z-order and take the first visible window that does not.
  [string]$SkipProc = 'PetHost',
  # Capture the top visible window of THIS process instead of the foreground
  # one (PrintWindow, works when the window is occluded; no focus stealing).
  # Used to observe a specific app on request.
  [string]$Proc = '',
  # Optional second image: crop a normalised region of the captured window.
  # Format "x,y,w,h" with fractions 0..1 (e.g. the top-right clock:
  # "0.78,0.01,0.21,0.17"). The crop is taken from the full-resolution
  # bitmap before the main frame is downscaled, then enlarged so small HUD
  # elements survive JPEG + vision-model resizing.
  [string]$Roi = '',
  [int]$RoiWidth = 900,
  # Optional absolute screen rectangle "x,y,w,h" (physical pixels).
  # When set, capture only that rectangle from the desktop (screen copy).
  # Used by the generic video-element fallback: the rectangle comes from UIA,
  # never from a site-specific hardcoded layout.
  [string]$ScreenRect = '',
  # Optional exact top-level window handle (decimal). Preferred over -Proc when
  # the browser has multiple windows of the same process: the UIA video rect and
  # the screen capture must describe the SAME window.
  [long]$Handle = 0
)

$ErrorActionPreference = 'Stop'

# Wall-clock budget starts here so the reported "ms" covers the whole run.
$sw = [System.Diagnostics.Stopwatch]::StartNew()

# --- every non-JSON diagnostic goes to stderr, never to stdout ---------------
function Note([string]$m) {
  try { [Console]::Error.WriteLine($m) } catch { }
}

# --- emit one line of JSON that is guaranteed pure ASCII ---------------------
# PS 5.1's ConvertTo-Json emits non-ASCII characters literally; if the console
# or the redirection target is not UTF-8 the caller receives mojibake (a window
# title in Chinese is the normal case here). Escaping everything above 0x7F as
# \uXXXX keeps the line valid JSON on any code page.
# Takes an ALREADY serialized JSON string (no second ConvertTo-Json here, that
# would double-encode it into a quoted string).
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

# --- embedded P/Invoke layer -------------------------------------------------
# Kept to C# 5 syntax on purpose: PS 5.1 ships the .NET Framework compiler, so
# no string interpolation, no expression-bodied members, no out-var declarations.
$csSource = @'
namespace PetGrab {
  using System;
  using System.Collections.Generic;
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
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out RECT rect, int size);

    // Per-monitor-v2 first (physical pixels, correct on high-DPI displays),
    // then the legacy system-wide call for pre-1703 Windows.
    public static bool EnableDpiAwareness() {
      try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return true; } catch { }
      try { return SetProcessDPIAware(); } catch { }
      return false;
    }

    // {x, y, w, h} of the whole virtual desktop (all monitors), physical pixels.
    public static int[] VirtualScreenRect() {
      return new int[] {
        GetSystemMetrics(SM_XVIRTUALSCREEN),
        GetSystemMetrics(SM_YVIRTUALSCREEN),
        GetSystemMetrics(SM_CXVIRTUALSCREEN),
        GetSystemMetrics(SM_CYVIRTUALSCREEN)
      };
    }

    public static bool IsMinimized(IntPtr hWnd) {
      try { return IsIconic(hWnd); } catch { return false; }
    }

    public static string WindowTitle(IntPtr hWnd) {
      try {
        StringBuilder sb = new StringBuilder(1024);
        int n = GetWindowText(hWnd, sb, sb.Capacity);
        if (n <= 0) return "";
        return sb.ToString();
      } catch { return ""; }
    }

    public static string WindowProcess(IntPtr hWnd) {
      try {
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        if (pid == 0) return "";
        using (System.Diagnostics.Process p = System.Diagnostics.Process.GetProcessById((int)pid)) {
          return p.ProcessName;
        }
      } catch { return ""; }
    }

    // DWM extended frame bounds first: it excludes the invisible resize/shadow
    // border that GetWindowRect includes, so the captured image matches what the
    // user actually sees. Falls back to GetWindowRect when DWM refuses (some
    // windows return a non-zero HRESULT, and DWM can be disabled entirely).
    // Returns {x, y, w, h, src}: src 1 = DWM, 2 = GetWindowRect, null = neither.
    public static int[] WindowRectArray(IntPtr hWnd) {
      RECT r;
      try {
        int hr = DwmGetWindowAttribute(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
        if (hr == 0) {
          int[] a = Pack(r, 1);
          if (a != null) return a;
        }
      } catch { }
      try {
        if (GetWindowRect(hWnd, out r)) {
          int[] a = Pack(r, 2);
          if (a != null) return a;
        }
      } catch { }
      return null;
    }

    private static int[] Pack(RECT r, int src) {
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (w <= 0 || h <= 0) return null;
      return new int[] { r.Left, r.Top, w, h, src };
    }

    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
    [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hWnd, out WINDOWPLACEMENT wp);

    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT {
      public int length, flags, showCmd;
      public int ptMinX, ptMinY, ptMaxX, ptMaxY;
      public RECT rcNormal;
    }

    // Main window of a named process = the LARGEST window of its processes.
    // Why largest: Process.MainWindowHandle can point at a tiny helper window
    // (observed: Clash Verge's handle was a 24x24 tray window while the real
    // UI window is much bigger). Area = DWM bounds, GetWindowRect, or restored
    // (placement) bounds -- whichever is largest.
    public static IntPtr MainWindowOf(string proc) {
      try {
        string name = proc == null ? "" : proc.Trim();
        System.Diagnostics.Process[] ps = System.Diagnostics.Process.GetProcessesByName(name);
        if (ps.Length == 0) return IntPtr.Zero;
        HashSet<int> pids = new HashSet<int>();
        foreach (System.Diagnostics.Process p in ps) pids.Add(p.Id);
        IntPtr best = IntPtr.Zero;
        long bestArea = 0;
        EnumProc cb = delegate(IntPtr h, IntPtr l) {
          uint pid;
          GetWindowThreadProcessId(h, out pid);
          if (!pids.Contains((int)pid)) return true;
          // Skip the desktop itself: explorer.exe also owns "Program Manager"
          // (the wallpaper), whose area is the whole screen -- it would always
          // win and we would photograph the desktop instead of the folder.
          string t = WindowTitle(h);
          if (t == "Program Manager") return true;
          long area = WindowArea(h);
          if (area > bestArea) { bestArea = area; best = h; }
          return true;
        };
        EnumWindows(cb, IntPtr.Zero);
        return bestArea >= 64L * 64L ? best : IntPtr.Zero;
      } catch { return IntPtr.Zero; }
    }

    private static long WindowArea(IntPtr h) {
      long best = 0;
      int[] r = WindowRectArray(h);
      if (r != null) best = (long)r[2] * (long)r[3];
      int[] pr = PlacementRect(h);
      if (pr != null) { long a2 = (long)pr[2] * (long)pr[3]; if (a2 > best) best = a2; }
      return best;
    }

    // The window's RESTORED bounds -- correct even while minimized (the DWM
    // bounds of a minimized window are the taskbar thumbnail, not the window).
    // Returns {x, y, w, h, src}: src 3 = placement.
    public static int[] PlacementRect(IntPtr hWnd) {
      try {
        WINDOWPLACEMENT wp = new WINDOWPLACEMENT();
        wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
        if (!GetWindowPlacement(hWnd, out wp)) return null;
        int w = wp.rcNormal.Right - wp.rcNormal.Left;
        int h = wp.rcNormal.Bottom - wp.rcNormal.Top;
        if (w <= 0 || h <= 0) return null;
        return new int[] { wp.rcNormal.Left, wp.rcNormal.Top, w, h, 3 };
      } catch { return null; }
    }

    // Top visible window whose process name matches EXACTLY (case-insensitive).
    // No prefix fallback on purpose: 'msedge' must not hit 'msedgewebview2'
    // (the desk pet's own WebView) -- observed for real; a prefix fallback
    // silently photographs the pet instead of the browser.
    public static IntPtr FindProcessWindow(string proc) {
      string want = (proc == null ? "" : proc.Trim().ToLowerInvariant());
      if (want.Length == 0) return IntPtr.Zero;
      IntPtr found = IntPtr.Zero;
      EnumProc cb = delegate(IntPtr h, IntPtr l) {
        if (found != IntPtr.Zero) return false;
        if (!IsWindowVisible(h)) return true;
        string p = WindowProcess(h);
        if (p == null || p.Length == 0) return true;
        if (!p.ToLowerInvariant().Equals(want)) return true;
        string t = WindowTitle(h);
        if (t == null || t.Length == 0) return true;
        int[] r = WindowRectArray(h);
        if (r == null || r[2] < 64 || r[3] < 64) return true;
        found = h;
        return false;
      };
      EnumWindows(cb, IntPtr.Zero);
      return found;
    }

    // Ask a window to render itself into the bitmap (PW_RENDERFULLCONTENT = 2).
    // Works for most modern apps even while occluded. Fully-qualified types so
    // the C# source needs no extra using directives.
    public static bool PrintToBitmap(IntPtr hWnd, System.Drawing.Bitmap bmp) {
      System.Drawing.Graphics g = null;
      IntPtr hdc = IntPtr.Zero;
      try {
        g = System.Drawing.Graphics.FromImage(bmp);
        hdc = g.GetHdc();
        return PrintWindow(hWnd, hdc, 2);
      } catch { return false; }
      finally {
        if (g != null) { try { g.ReleaseHdc(hdc); } catch { } g.Dispose(); }
      }
    }

    // Pick the window the user is actually looking at.
    //
    // The desk pet is a topmost always-on-top window, so the instant it is
    // clicked it becomes GetForegroundWindow() -- and a naive capture would then
    // photograph the pet itself instead of the user's real work (this happened
    // for real: she kept describing her own sprite). So: if the foreground
    // window belongs to skipProc, walk the z-order and return the first visible,
    // non-minimized, reasonably sized window of any other process.
    //
    // C# 5 only (PS 5.1 ships the .NET Framework compiler): no string
    // interpolation, no expression-bodied members, no 'out var'.
    public static IntPtr TargetWindow(string skipProc) {
      IntPtr fg = GetForegroundWindow();
      bool haveSkip = skipProc != null && skipProc.Length > 0;
      if (fg != IntPtr.Zero) {
        string fp = WindowProcess(fg);
        if (!haveSkip || !fp.Equals(skipProc, StringComparison.OrdinalIgnoreCase)) return fg;
      }
      IntPtr found = IntPtr.Zero;
      EnumProc cb = delegate(IntPtr h, IntPtr l) {
        if (found != IntPtr.Zero) return false;
        if (!IsWindowVisible(h)) return true;
        if (IsIconic(h)) return true;
        string p = WindowProcess(h);
        if (haveSkip && p.Equals(skipProc, StringComparison.OrdinalIgnoreCase)) return true;
        string t = WindowTitle(h);
        if (t == null || t.Length == 0) return true;
        int[] r = WindowRectArray(h);
        if (r == null) return true;
        if (r[2] < 64 || r[3] < 64) return true;
        found = h;
        return false;
      };
      EnumWindows(cb, IntPtr.Zero);
      return found;
    }
  }
}
'@

# A window narrower or shorter than this is not worth capturing (menus, tooltips,
# zero-size helper windows); we fall back to the full desktop instead.
$MIN_SIDE = 64

$bmp = $null
$scaled = $null
$exitCode = 1
$json = ''

try {
  # System.Drawing must be loaded before any of its types are touched.
  Add-Type -AssemblyName System.Drawing | Out-Null
  if (-not ('PetGrab.Native' -as [type])) {
    # System.Drawing must be referenced: PrintToBitmap takes a Bitmap.
    # (PS 5.1 compiles this in-memory; without the reference it fails with
    #  "namespace System.Drawing does not contain type Bitmap".)
    Add-Type -TypeDefinition $csSource -Language CSharp -ReferencedAssemblies System.Drawing -ErrorAction Stop
  }

  # --- parameter sanity (never trust the caller; a bad value is a JSON error) --
  $Mode = "$Mode".Trim().ToLowerInvariant()
  if ($Mode -ne 'window' -and $Mode -ne 'full') {
    throw "bad -Mode '$Mode' (expected 'window' or 'full')"
  }
  if ($MaxWidth -lt 16) { Note "clamp: -MaxWidth $MaxWidth -> 16"; $MaxWidth = 16 }
  if ($Quality -lt 1) { Note "clamp: -Quality $Quality -> 1"; $Quality = 1 }
  if ($Quality -gt 100) { Note "clamp: -Quality $Quality -> 100"; $Quality = 100 }
  if ($KeepDays -lt 0) { Note "clamp: -KeepDays $KeepDays -> 0"; $KeepDays = 0 }

  # --- DPI awareness BEFORE any coordinate is read --------------------------
  # Without this the process runs DPI-unaware: GetWindowRect/DWM and
  # CopyFromScreen then disagree at non-100% scaling and the frame is cropped or
  # offset (the 180% test display made this obvious).
  $dpiOk = [PetGrab.Native]::EnableDpiAwareness()
  Note ("dpi-aware=" + $dpiOk)

  # --- output directory -----------------------------------------------------
  if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $base = $env:TEMP
    if ([string]::IsNullOrWhiteSpace($base)) { $base = [System.IO.Path]::GetTempPath() }
    $OutDir = Join-Path $base 'pet-grab'
  }
  $OutDir = [System.IO.Path]::GetFullPath($OutDir)
  if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    Note ("created outdir: " + $OutDir)
  }
  if (-not (Test-Path -LiteralPath $OutDir -PathType Container)) {
    throw "outdir is not a directory: $OutDir"
  }

  # --- prune old frames BEFORE writing, so the new frame is never a victim ---
  # Threshold is (now - KeepDays). KeepDays 0 therefore removes every jpg that
  # already existed in the folder, including frames written earlier today; the
  # frame produced by this very run survives because it does not exist yet.
  $pruned = 0
  $cutoff = (Get-Date).AddDays(-$KeepDays)
  try {
    Get-ChildItem -LiteralPath $OutDir -Filter '*.jpg' -File -ErrorAction SilentlyContinue |
      Where-Object { $_.LastWriteTime -lt $cutoff } |
      ForEach-Object {
        try { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction Stop; $pruned++ } catch { Note ("prune failed: " + $_.Exception.Message) }
      }
  } catch {
    Note ("prune skipped: " + $_.Exception.Message)
  }
  if ($pruned -gt 0) { Note ("pruned " + $pruned + " jpg older than " + $KeepDays + " day(s)") }

  # --- decide the capture rectangle -----------------------------------------
  $v = [PetGrab.Native]::VirtualScreenRect()
  $vx = [int]$v[0]; $vy = [int]$v[1]; $vw = [int]$v[2]; $vh = [int]$v[3]
  if ($vw -le 0 -or $vh -le 0) {
    # no virtual desktop metrics (should not happen on a real desktop)
    $vx = 0; $vy = 0
    $vw = [PetGrab.Native]::GetSystemMetrics(0)
    $vh = [PetGrab.Native]::GetSystemMetrics(1)
  }
  if ($vw -le 0 -or $vh -le 0) { throw 'cannot determine screen size (no desktop?)' }

  $hWnd = [PetGrab.Native]::TargetWindow($SkipProc)
  # -Handle is the exact window UIA measured. Prefer it over -Proc: a browser
  # process can own several top-level windows, and cropping the wrong one is
  # exactly how page sidebars get mistaken for video content.
  if ($Handle -gt 0) {
    $hWnd = [IntPtr]$Handle
    Note ("target by -Handle " + $Handle)
  } elseif ($Proc -ne '') {
    # -Proc overrides the foreground pick: observe a specific app on request.
    # MainWindowOf first (works while minimized), EnumWindows as fallback.
    $hWnd = [PetGrab.Native]::MainWindowOf($Proc)
    if ($hWnd -eq [IntPtr]::Zero) { $hWnd = [PetGrab.Native]::FindProcessWindow($Proc) }
    if ($hWnd -eq [IntPtr]::Zero) { throw ("no window for process '" + $Proc + "'") }
    Note ("target by -Proc '" + $Proc + "'")
  }
  # Title/process are reported in both modes: in full mode they describe what
  # the user was looking at when the frame was taken.
  $title = ''
  $proc = ''
  if ($hWnd -ne [IntPtr]::Zero) {
    $title = [PetGrab.Native]::WindowTitle($hWnd)
    $proc = [PetGrab.Native]::WindowProcess($hWnd)
    $fgRaw = [PetGrab.Native]::GetForegroundWindow()
    if ($fgRaw -ne $hWnd) { Note ("foreground was '" + [PetGrab.Native]::WindowProcess($fgRaw) + "', skipped it, captured '" + $proc + "'") }
  }

  $fallback = ''
  $gx = $vx; $gy = $vy; $gw = $vw; $gh = $vh
  $screenRectMode = $false
  if ($ScreenRect -ne '') {
    $parts = $ScreenRect -split ','
    if ($parts.Length -ne 4) { throw "bad -ScreenRect '$ScreenRect' (expected x,y,w,h)" }
    $gx = [int]$parts[0]; $gy = [int]$parts[1]
    $gw = [int]$parts[2]; $gh = [int]$parts[3]
    if ($gw -lt 8 -or $gh -lt 8) { throw "bad -ScreenRect size '$ScreenRect'" }
    $screenRectMode = $true
    $fallback = ''
    Note ("screen rect x=$gx y=$gy w=$gw h=$gh")
  }
  if (-not $screenRectMode -and $Mode -eq 'window') {
    $why = ''
    if ($hWnd -eq [IntPtr]::Zero) {
      $why = 'no-foreground-window'
    } elseif ([PetGrab.Native]::IsMinimized($hWnd) -and $Proc -eq '') {
      $why = 'minimized'
    } else {
      $r = [PetGrab.Native]::WindowRectArray($hWnd)
      # -Proc: a minimized window reports a tiny DWM rect (its taskbar
      # thumbnail). Use the RESTORED bounds instead -- that is the size the
      # window will actually render at. (IsMinimized is allowed in -Proc mode:
      # PrintWindow renders the real content without touching window state.)
      if ($Proc -ne '') {
        $pr = [PetGrab.Native]::PlacementRect($hWnd)
        if ($null -ne $pr -and (($pr[2] * $pr[3]) -gt ([int]$r[2] * [int]$r[3]))) {
          Note ("using placement rect " + $pr[2] + "x" + $pr[3] + " (dwm/getwindowrect was " + $r[2] + "x" + $r[3] + ", minimized?)")
          $r = $pr
        }
      }
      if ($null -eq $r) {
        $why = 'no-window-rect'
      } else {
        $rx = [int]$r[0]; $ry = [int]$r[1]; $rw = [int]$r[2]; $rh = [int]$r[3]
        $src = [int]$r[4]
        Note ("window rect src=" + $(if ($src -eq 1) { 'dwm' } else { 'getwindowrect' }) + " x=$rx y=$ry w=$rw h=$rh")
        # Clip to the virtual desktop: a window can hang off-screen and
        # CopyFromScreen would throw or return garbage for off-screen pixels.
        # (In -Proc mode PrintWindow renders off-screen, so no clamping.)
        if ($Proc -ne '') {
          $gx = $rx; $gy = $ry; $gw = $rw; $gh = $rh
        } else {
          $cx0 = [Math]::Max($rx, $vx)
          $cy0 = [Math]::Max($ry, $vy)
          $cx1 = [Math]::Min($rx + $rw, $vx + $vw)
          $cy1 = [Math]::Min($ry + $rh, $vy + $vh)
          $cw = $cx1 - $cx0
          $ch = $cy1 - $cy0
          if ($cw -lt $MIN_SIDE -or $ch -lt $MIN_SIDE) {
            $why = 'rect-too-small'
          } else {
            if ($cw -ne $rw -or $ch -ne $rh) { Note "clamped to desktop: $cw x $ch (was $rw x $rh)" }
            $gx = $cx0; $gy = $cy0; $gw = $cw; $gh = $ch
          }
        }
      }
    }
    if ($why) {
      Note ("window mode unusable (" + $why + "), falling back to full desktop")
      $fallback = 'full'
      $gx = $vx; $gy = $vy; $gw = $vw; $gh = $vh
    }
  }

  # --- capture --------------------------------------------------------------
  # 24bpp: JPEG has no alpha channel, so an ARGB buffer would only add work.
  $bmp = New-Object System.Drawing.Bitmap($gw, $gh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $via = 'screen'
  # 2026-11-01 fix: if -Proc target is foreground and not minimized, prefer
  # CopyFromScreen. Some fullscreen/borderless DirectX games flash a black
  # frame when they receive WM_PRINT (PrintWindow / PW_RENDERFULLCONTENT).
  # The auto-guide loop looks every 5s, so that became a black flash every 5s.
  # Screen copy only reads desktop pixels and never touches the game renderer.
  # When occluded/minimized we still use PrintWindow (screen copy would
  # photograph whatever covers the game and lie to the model).
  # Compare the foreground PROCESS too: fullscreen games often use a different
  # top-level window handle than the largest window found by MainWindowOf().
  $fgH = [PetGrab.Native]::GetForegroundWindow()
  $fgProc = [PetGrab.Native]::WindowProcess($fgH)
  $isFgTarget = ($Proc -ne '' -and $hWnd -ne [IntPtr]::Zero -and (-not [PetGrab.Native]::IsMinimized($hWnd)) -and (($fgH -eq $hWnd) -or ($fgProc -eq $Proc)))
  if ($screenRectMode -and $hWnd -ne [IntPtr]::Zero -and $fgH -ne $hWnd) {
    $bmp.Dispose()
    throw ("screen rect captured only when the measured window is foreground (foreground process was '" + $fgProc + "')")
  }
  if ($screenRectMode) {
    $via = 'screen-rect'
  } elseif ($isFgTarget) {
    Note "foreground target -> screen copy (avoid PrintWindow black flash)"
    $via = 'screen'
  } elseif ($Proc -ne '' -and $Mode -eq 'window' -and $hWnd -ne [IntPtr]::Zero -and $fallback -eq '') {
    # Ask the window to render itself (PW_RENDERFULLCONTENT). This works even
    # when the window is occluded -- useful for observing a specific app without
    # stealing focus. If the window refuses, fall back to screen copy, which
    # still works whenever the window is actually visible on the desktop.
    $ok = [PetGrab.Native]::PrintToBitmap($hWnd, $bmp)
    if ($ok) { $via = 'printwindow' }
  }
  if ($via -eq 'screen' -or $via -eq 'screen-rect') {
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.CopyFromScreen($gx, $gy, 0, 0, (New-Object System.Drawing.Size($gw, $gh)), [System.Drawing.CopyPixelOperation]::SourceCopy)
    } finally {
      $g.Dispose()
    }
  }

  # --- blank-frame guard (printwindow only) ---------------------------------
  # A minimized (or stubborn) window often renders an all-black frame through
  # PrintWindow. Feeding that to the model would be dishonest -- it would have
  # to guess. Criterion: almost no pixel brighter than luma 60. A real dark
  # themed app still has white text (luma 200+); a black frame has nothing.
  # Observed for real: minimized Notepad mean=0.5 max=32, minimized Clash Verge
  # mean=0.4 max=32, minimized Edge = black + a white title bar (mean 2.8).
  #
  # Some games/Chromium windows also return a blank PrintWindow even when they
  # are visible. If the target is the foreground window (not minimized), retry
  # once with CopyFromScreen. If it is occluded, do NOT screen-copy: that would
  # photograph the window covering it and lie about what the game shows.
  function Get-BrightRatio([System.Drawing.Bitmap]$b, [int]$w, [int]$h) {
    $bright = 0; $n2 = 0
    for ($sy = 0; $sy -lt 16; $sy++) {
      for ($sx = 0; $sx -lt 16; $sx++) {
        $px = $b.GetPixel([int]($sx * ($w - 1) / 15), [int]($sy * ($h - 1) / 15))
        $l = 0.299 * $px.R + 0.587 * $px.G + 0.114 * $px.B
        $n2++
        if ($l -gt 60) { $bright++ }
      }
    }
    return $bright / [Math]::Max(1, $n2)
  }
  if ($via -eq 'printwindow') {
    $ratio = Get-BrightRatio $bmp $gw $gh
    Note ("printwindow bright-ratio=" + [Math]::Round($ratio, 3))
    if ($ratio -lt 0.02) {
      $isMin = [PetGrab.Native]::IsMinimized($hWnd)
      $isFg = ([PetGrab.Native]::GetForegroundWindow() -eq $hWnd)
      if ($Proc -ne '' -and -not $isMin -and $isFg) {
        Note "printwindow blank; target is foreground, retrying with screen copy"
        $via = 'screen'
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
          $g.CopyFromScreen($gx, $gy, 0, 0, (New-Object System.Drawing.Size($gw, $gh)), [System.Drawing.CopyPixelOperation]::SourceCopy)
        } finally {
          $g.Dispose()
        }
        $ratio2 = Get-BrightRatio $bmp $gw $gh
        Note ("screen-after-printwindow bright-ratio=" + [Math]::Round($ratio2, 3))
        if ($ratio2 -lt 0.02) {
          $bmp.Dispose()
          throw ("window rendered no readable content even from screen (protected or blank). Try borderless windowed mode")
        }
      } else {
        $bmp.Dispose()
        if ($isMin) {
          throw ("game window is minimized. Restore it and try again")
        }
        throw ("window rendered no readable content (occluded or protected). Bring the game to the foreground and try again")
      }
    }
  }

  # --- optional ROI close-up (game HUD) ------------------------------------
  # Roi is normalised to the captured window: "x,y,w,h" in 0..1. Crop from the
  # full-resolution bitmap BEFORE the full frame is downscaled, then enlarge
  # the crop so small UI elements (clock hand, segmented ring) stay readable.
  $roiPath = ''
  $roiOutW = 0
  $roiOutH = 0
  $roiScaled = $null
  if ($Roi -ne '') {
    try {
      $parts = $Roi -split ','
      if ($parts.Length -ne 4) { throw "bad -Roi '$Roi' (expected x,y,w,h in 0..1)" }
      $fx = [double]$parts[0]; $fy = [double]$parts[1]
      $fw = [double]$parts[2]; $fh = [double]$parts[3]
      if ($fw -le 0 -or $fh -le 0) { throw "bad -Roi size '$Roi'" }
      $rx = [int][Math]::Floor($fx * $gw)
      $ry = [int][Math]::Floor($fy * $gh)
      $rw = [int][Math]::Ceiling($fw * $gw)
      $rh = [int][Math]::Ceiling($fh * $gh)
      if ($rx -lt 0) { $rx = 0 }
      if ($ry -lt 0) { $ry = 0 }
      if ($rx -ge $gw - 1 -or $ry -ge $gh - 1) { throw "bad -Roi origin '$Roi'" }
      if ($rx + $rw -gt $gw) { $rw = $gw - $rx }
      if ($ry + $rh -gt $gh) { $rh = $gh - $ry }
      if ($rw -lt 8 -or $rh -lt 8) { throw "bad -Roi crop too small '$Roi'" }
      $roiBmp = New-Object System.Drawing.Bitmap($rw, $rh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      $rg = [System.Drawing.Graphics]::FromImage($roiBmp)
      try {
        $srcRect = New-Object System.Drawing.Rectangle -ArgumentList $rx, $ry, $rw, $rh
        $dstRect = New-Object System.Drawing.Rectangle -ArgumentList 0, 0, $rw, $rh
        $rg.DrawImage($bmp, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
      } finally { $rg.Dispose() }
      $roiOut = $roiBmp
      $roiOutW = $rw
      $roiOutH = $rh
      if ($rw -lt $RoiWidth) {
        $scale = [Math]::Min(4.0, [double]$RoiWidth / [double]$rw)
        if ($scale -gt 1.0) {
          $scaledW = [int][Math]::Round($rw * $scale)
          $scaledH = [int][Math]::Round($rh * $scale)
          $roiScaled = New-Object System.Drawing.Bitmap($scaledW, $scaledH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
          $sg = [System.Drawing.Graphics]::FromImage($roiScaled)
          try {
            $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $sg.DrawImage($roiBmp, (New-Object System.Drawing.Rectangle -ArgumentList 0, 0, $scaledW, $scaledH))
          } finally { $sg.Dispose() }
          $roiOut = $roiScaled
          $roiOutW = $scaledW
          $roiOutH = $scaledH
        }
      } elseif ($rw -gt $RoiWidth) {
        # Do not send a huge retina crop to the model; cap the ROI width.
        $scale = [double]$RoiWidth / [double]$rw
        $scaledW = [int][Math]::Round($rw * $scale)
        $scaledH = [int][Math]::Round($rh * $scale)
        if ($scaledW -lt 8 -or $scaledH -lt 8) { throw "ROI downscale too small" }
        $roiScaled = New-Object System.Drawing.Bitmap($scaledW, $scaledH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $sg = [System.Drawing.Graphics]::FromImage($roiScaled)
        try {
          $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
          $sg.DrawImage($roiBmp, (New-Object System.Drawing.Rectangle -ArgumentList 0, 0, $scaledW, $scaledH))
        } finally { $sg.Dispose() }
        $roiOut = $roiScaled
        $roiOutW = $scaledW
        $roiOutH = $scaledH
      }
      $stampRoi = (Get-Date).ToString('yyyyMMdd-HHmmss-fff')
      $roiPath = Join-Path $OutDir ('roi-' + $stampRoi + '.jpg')
      $dupR = 1
      while (Test-Path -LiteralPath $roiPath) {
        $roiPath = Join-Path $OutDir ('roi-' + $stampRoi + '-' + $dupR + '.jpg')
        $dupR++
      }
      $codec0 = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
        Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
      if (-not $codec0) { throw 'no JPEG encoder found in System.Drawing' }
      $ep0 = New-Object System.Drawing.Imaging.EncoderParameters(1)
      $ep0.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)
      try { $roiOut.Save($roiPath, $codec0, $ep0) } finally { $ep0.Dispose() }
      Note ("roi saved: " + $roiPath + " " + $roiOutW + "x" + $roiOutH)
    } catch {
      Note ("roi skipped: " + $_.Exception.Message)
      $roiPath = ''
      $roiOutW = 0
      $roiOutH = 0
    } finally {
      if ($roiScaled) { try { $roiScaled.Dispose() } catch { } }
      if ($roiBmp) { try { $roiBmp.Dispose() } catch { } }
    }
  }

  # --- downscale only when needed (never upscale a small window) ------------
  $outW = $gw
  $outH = $gh
  $toSave = $bmp
  if ($gw -gt $MaxWidth) {
    $outW = $MaxWidth
    $outH = [int][Math]::Round($gh * ($MaxWidth / [double]$gw))
    if ($outH -lt 1) { $outH = 1 }
    $scaled = New-Object System.Drawing.Bitmap($outW, $outH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $sg = [System.Drawing.Graphics]::FromImage($scaled)
    try {
      $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $sg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $sg.DrawImage($bmp, (New-Object System.Drawing.Rectangle(0, 0, $outW, $outH)))
    } finally {
      $sg.Dispose()
    }
    $toSave = $scaled
  }

  # --- write the frame ------------------------------------------------------
  $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss-fff')
  $path = Join-Path $OutDir ('frame-' + $stamp + '.jpg')
  $dup = 1
  while (Test-Path -LiteralPath $path) {
    $path = Join-Path $OutDir ('frame-' + $stamp + '-' + $dup + '.jpg')
    $dup++
  }

  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
    Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  if (-not $codec) { throw 'no JPEG encoder found in System.Drawing' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)
  try {
    $toSave.Save($path, $codec, $ep)
  } finally {
    $ep.Dispose()
  }

  $bytes = (Get-Item -LiteralPath $path -ErrorAction Stop).Length

  $sw.Stop()
  $json = ConvertTo-Json ([ordered]@{
    ok       = $true
    path     = $path
    w        = $outW
    h        = $outH
    bytes    = [long]$bytes
    ms       = [int]$sw.ElapsedMilliseconds
    mode     = $Mode
    fallback = $fallback
    via      = $via
    title    = $title
    proc     = $proc
    roiPath  = $roiPath
    roiW     = $roiOutW
    roiH     = $roiOutH
  }) -Compress -Depth 6
  $exitCode = 0
} catch {
  $exitCode = 1
  $json = ConvertTo-Json ([ordered]@{ ok = $false; error = $_.Exception.Message }) -Compress -Depth 4
} finally {
  if ($scaled) { try { $scaled.Dispose() } catch { } }
  if ($bmp) { try { $bmp.Dispose() } catch { } }
}

Write-JsonLine $json
exit $exitCode
