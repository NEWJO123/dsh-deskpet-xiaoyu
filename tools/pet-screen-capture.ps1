# pet-screen-capture.ps1 -- screen observation for the companion system
# Outputs ONE line of JSON on stdout (the host parses it); everything else goes to stderr.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File pet-screen-capture.ps1 [-Prev "path\prev.png"] [-ThumbOut "path\last.png"] [-MaxTop 12]
#
# Design notes (why it looks like this):
# - This is PURE observation: it never moves the mouse, never types, never steals
#   focus. It reads window titles (EnumWindows/GetForegroundWindow) and captures
#   a downscaled frame of the work area for cheap numeric metrics (luma/delta).
# - We deliberately do NOT run OCR or vision models here: the companion decides
#   events from titles + frame-metric transitions, so the pet's own overlays
#   (danmaku/bubbles) can never be "recognized" as new screen content -- there is
#   no content recognition to fool, only numbers that overlays barely move.
# - One invocation returns everything (titles + metrics) to halve process spawns.
param(
  [string]$Prev = '',
  [string]$ThumbOut = '',
  [int]$MaxTop = 12,
  # 2026-11-01 phase 1: read window titles/process only; do not capture pixels.
  [switch]$NoFrame
)
$ErrorActionPreference = 'Stop'

# 2026-11-15 fix: Node calls PowerShell 5.1 with windowsHide:true; the hidden
# console defaults to the system ANSI/936 code page, so Chinese window titles
# become mojibake when Node decodes stdout as UTF-8. Emit ASCII-safe JSON
# (\uXXXX for every non-ASCII char) exactly like pet-window-watch.ps1.
function Write-AsciiJson([string]$json) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $json.ToCharArray()) {
    $code = [int]$ch
    if ($code -lt 32 -or $code -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
    else { [void]$sb.Append($ch) }
  }
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}
$log = [System.Collections.Generic.List[string]]::new()
function SayLog([string]$m) { $log.Add($m) }

try
{
  Add-Type -AssemblyName System.Drawing | Out-Null
  Add-Type -TypeDefinition @"
using System;using System.Runtime.InteropServices;using System.Text;using System.Collections.Generic;
public class PSCap {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  public static List<string> TopTitles(int max) {
    var outp = new List<string>();
    EnumWindows((h, p) => {
      if (outp.Count >= max) return false;
      if (!IsWindowVisible(h)) return true;
      // skip cloaked toolwindows (pet's own overlays are TOOLWINDOWs: danmaku/whale/marker)
      int ex = GetWindowLong(h, -20);
      if ((ex & 0x80) != 0) return true;   // WS_EX_TOOLWINDOW
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      var t = sb.ToString();
      if (t.Trim().Length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      string proc = "";
      try { var pp = System.Diagnostics.Process.GetProcessById((int)pid); proc = pp.ProcessName; } catch { }
      outp.Add(t + "`t" + proc);
      return true;
    }, IntPtr.Zero);
    return outp;
  }
  public static string FgTitle() {
    var h = GetForegroundWindow();
    if (h == IntPtr.Zero) return "";
    var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
    uint pid; GetWindowThreadProcessId(h, out pid);
    string proc = "";
    string exePath = "";
    long startedAt = 0;
    try {
      var pp = System.Diagnostics.Process.GetProcessById((int)pid);
      proc = pp.ProcessName;
      try { startedAt = new DateTimeOffset(pp.StartTime).ToUnixTimeMilliseconds(); } catch { }
      /* 本地游戏库按安装路径认游戏：steam/epic 的 exe 路径比窗口标题可靠。
         取不到（权限/进程退出/32 位视图）就留空，让上层退回 proc+title。 */
      try { exePath = pp.MainModule.FileName; } catch { }
    } catch { }
    return sb.ToString() + "`t" + proc + "`t" + pid.ToString() + "`t" + startedAt.ToString() + "`t" + exePath;
  }
}
"@ -ErrorAction SilentlyContinue

  [PSCap]::SetProcessDPIAware() | Out-Null

  # ---- window titles (z-order, foreground first) ----
  $fg = [PSCap]::FgTitle()
  $tops = [PSCap]::TopTitles($MaxTop)

  # ---- frame metrics: capture work area, downscale, compute luma stats ----
  # -NoFrame：只读窗口信息，不截图、不碰像素（游戏专区识别用）
  if (-not $NoFrame) {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  $wa = [System.Windows.Forms.Screen]::PrimaryScreen
  $b = $wa.Bounds
  $W = [Math]::Min($b.Width, 240)     # 240 wide thumbnail is plenty for luma stats
  $H = [Math]::Max(1, [int]($W * $b.Height / [Math]::Max(1, $b.Width)))

  $full = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
  $g = [System.Drawing.Graphics]::FromImage($full)
  $g.CopyFromScreen($b.X, $b.Y, 0, 0, (New-Object System.Drawing.Size($b.Width, $b.Height)))
  $g.Dispose()

  # thumbnail
  $thumb = New-Object System.Drawing.Bitmap($W, $H)
  $tg = [System.Drawing.Graphics]::FromImage($thumb)
  $tg.DrawImage($full, 0, 0, $W, $H)
  $tg.Dispose()

  # luma stats from the thumbnail
  $rect = New-Object System.Drawing.Rectangle(0, 0, $W, $H)
  $data = $thumb.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $stride = $data.Stride
  $bytes = New-Object byte[] ($stride * $H)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
  $thumb.UnlockBits($data)

  $sum = 0.0; $sum2 = 0.0; $n = 0; $dark = 0
  for ($yy = 0; $yy -lt $H; $yy++) {
    $rowOff = $yy * $stride
    for ($xx = 0; $xx -lt $W; $xx++) {
      $o = $rowOff + $xx * 4
      $bb = $bytes[$o]; $gg = $bytes[$o + 1]; $rr = $bytes[$o + 2]
      $l = 0.114 * $bb + 0.587 * $gg + 0.299 * $rr
      $sum += $l; $sum2 += $l * $l; $n++
      if ($l -lt 60) { $dark++ }
    }
  }
  $luma = [Math]::Round($sum / [Math]::Max(1, $n), 1)
  $var = $sum2 / [Math]::Max(1, $n) - ($sum / [Math]::Max(1, $n)) * ($sum / [Math]::Max(1, $n))
  $std = [Math]::Round([Math]::Pow([Math]::Max(0, $var), 0.5), 1)
  $darkRatio = [Math]::Round($dark / [Math]::Max(1, $n), 3)

  # delta vs previous thumbnail (mean abs luma diff, same size assumed)
  $delta = -1
  if ($Prev -and (Test-Path $Prev)) {
    try {
      $prevBmp = New-Object System.Drawing.Bitmap($Prev)
      if ($prevBmp.Width -eq $W -and $prevBmp.Height -eq $H) {
        $pd = $prevBmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $pbytes = New-Object byte[] ($pd.Stride * $H)
        [System.Runtime.InteropServices.Marshal]::Copy($pd.Scan0, $pbytes, 0, $pbytes.Length)
        $prevBmp.UnlockBits($pd)
        $diff = 0.0
        for ($yy = 0; $yy -lt $H; $yy++) {
          $rowOff = $yy * $stride
          for ($xx = 0; $xx -lt $W; $xx++) {
            $o = $rowOff + $xx * 4
            $l1 = 0.114 * $pbytes[$o] + 0.587 * $pbytes[$o + 1] + 0.299 * $pbytes[$o + 2]
            $l2 = 0.114 * $bytes[$o] + 0.587 * $bytes[$o + 1] + 0.299 * $bytes[$o + 2]
            $diff += [Math]::Abs($l1 - $l2)
          }
        }
        $delta = [Math]::Round($diff / [Math]::Max(1, $n), 1)
      }
      $prevBmp.Dispose()
    } catch { SayLog ("prev compare failed: " + $_.Exception.Message) }
  }

  if ($ThumbOut) {
    try {
      $dir = Split-Path -Parent $ThumbOut
      if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
      $thumb.Save($ThumbOut, [System.Drawing.Imaging.ImageFormat]::Png)
    } catch { SayLog ("thumb save failed: " + $_.Exception.Message) }
  }
  $thumb.Dispose()
  $full.Dispose()
  }
  else {
    # 不采集画面：指标给 null，调用方据此知道"这次没有画面数据"
    $luma = $null; $std = $null; $darkRatio = $null; $delta = -1
    $W = 0; $H = 0
  }

  $topArr = @()
  foreach ($t in $tops) {
    $parts = $t -split "`t", 2
    $topArr += ,@{ title = $parts[0]; proc = $parts[1] }
  }
  $fgParts = $fg -split "`t", 5
  $fgPid = 0
  $fgStartedAt = [long]0
  $fgExePath = ''
  if ($fgParts.Count -ge 3) { [void][int]::TryParse($fgParts[2], [ref]$fgPid) }
  if ($fgParts.Count -ge 4) { [void][long]::TryParse($fgParts[3], [ref]$fgStartedAt) }
  if ($fgParts.Count -ge 5) { $fgExePath = [string]$fgParts[4] }

  $out = [ordered]@{
    ok = $true
    ts = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    fg = @{ title = $fgParts[0]; proc = $fgParts[1]; pid = $fgPid; startedAt = $fgStartedAt; exePath = $fgExePath }
    tops = $topArr
    metrics = @{ luma = $luma; std = $std; darkRatio = $darkRatio; delta = $delta; w = $W; h = $H }
  }
  ConvertTo-Json $out -Compress -Depth 5 | ForEach-Object { Write-AsciiJson $_ }
}
catch
{
  $err = @{ ok = $false; error = $_.Exception.Message; ts = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
  Write-AsciiJson (ConvertTo-Json $err -Compress)
}
finally
{
  foreach ($m in $log) { [Console]::Error.WriteLine($m) }
}
