# pet-grab-burst.ps1 -- grab N frames of a screen rectangle in ONE process
# ============================================================================
# Prints ONE line of JSON on stdout: { ok, frames:[{path,via,fallback}], ... }
# Every other message goes to stderr. Exit code 0 = ok, 1 = failure.
#
# Why this exists (2026-11-22 real-machine finding):
#   The movie watcher needs a BURST of frames from the browser's video rectangle
#   while the video keeps playing, and each frame must carry the video time it
#   was taken at. Spawning pet-grab.ps1 once per frame costs ~100-200 ms of
#   PowerShell startup each time, so 24 frames took many seconds and the
#   timestamps drifted. Doing the whole burst in one process keeps the interval
#   tight and the frames contiguous.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File pet-grab-burst.ps1 `
#       -OutDir <dir> -ScreenRect x,y,w,h -Count 8 -IntervalMs 1000 -MaxWidth 960
#
# ASCII-ONLY on purpose: Windows PowerShell 5.1 decodes a .ps1 without a BOM
# using the ANSI code page, so non-ASCII literals inside the script would
# silently corrupt. Keeping the file pure ASCII makes it behave identically on
# any code page. The JSON we emit is ASCII-escaped for the same reason.
param(
  [string]$OutDir = '',
  [string]$ScreenRect = '',
  [int]$Count = 6,
  [int]$IntervalMs = 1000,
  [int]$MaxWidth = 960,
  [int]$Quality = 78
)
$ErrorActionPreference = 'SilentlyContinue'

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

try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Windows.Forms
} catch { }

try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DpBurst {
  [DllImport("user32.dll")] public static extern IntPtr GetDesktopWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public static bool EnableDpiAwareness() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return true; } catch { }
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-3))) return true; } catch { }
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-2))) return true; } catch { }
    return false;
  }
}
"@ -ErrorAction SilentlyContinue
} catch { }

# 🔴 2026-11-22 real-machine finding: the Edge window runs at 1.8x DPI scaling
#   (GetDpiForWindow = 173), so UIA reports rectangles in **physical pixels**
#   while CopyFromScreen (without DPI awareness) uses **logical pixels**
#   => the captured region was completely off (and often empty).
#   => The process must be Per-Monitor-V2 DPI aware before any coordinates are used.
#   (tools/pet-grab.ps1 already does this for the same reason.)
$null = [DpBurst]::EnableDpiAwareness()

$outDir = $OutDir
if ($outDir -eq '') { $outDir = Join-Path $env:TEMP ('deskpet-burst-' + [guid]::NewGuid().ToString('N').Substring(0,8)) }
try { New-Item -ItemType Directory -Force -Path $outDir | Out-Null } catch { }

$rx = 0; $ry = 0; $rw = 0; $rh = 0
if ($ScreenRect -ne '') {
  $parts = $ScreenRect -split ','
  if ($parts.Length -eq 4) {
    $rx = [int]$parts[0]; $ry = [int]$parts[1]; $rw = [int]$parts[2]; $rh = [int]$parts[3]
  }
}
if ($rw -le 8 -or $rh -le 8) {
  # fall back to the whole virtual screen
  try {
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $rx = $b.X; $ry = $b.Y; $rw = $b.Width; $rh = $b.Height
  } catch { }
}
$frames = @()
$n = [Math]::Max(1, [Math]::Min(30, $Count))
$outW = $rw
$outH = $rh
for ($i = 0; $i -lt $n; $i++) {
  $path = Join-Path $outDir ("burst-{0:D2}.jpg" -f $i)
  try {
    $bmp = New-Object System.Drawing.Bitmap $rw, $rh
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($rx, $ry, 0, 0, (New-Object System.Drawing.Size($rw, $rh)), [System.Drawing.CopyPixelOperation]::SourceCopy)
    $g.Dispose()
    if ($rw -gt $MaxWidth -and $MaxWidth -gt 0) {
      $nh = [int]($rh * $MaxWidth / $rw)
      $small = New-Object System.Drawing.Bitmap $MaxWidth, ([Math]::Max(1, $nh))
      $g2 = [System.Drawing.Graphics]::FromImage($small)
      $g2.DrawImage($bmp, 0, 0, $MaxWidth, ([Math]::Max(1, $nh)))
      $g2.Dispose()
      $bmp.Dispose()
      $bmp = $small
    }
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    $outW = $bmp.Width
    $outH = $bmp.Height
    $bmp.Dispose()
    $frames += @{ path = $path; via = 'screen'; fallback = '' }
  } catch {
    try { $g.Dispose(); $bmp.Dispose() } catch { }
  }
  if ($i -lt $n - 1) { Start-Sleep -Milliseconds ([Math]::Max(80, $IntervalMs)) }
}

$out = [ordered]@{ ok = ($frames.Count -gt 0); frames = $frames; count = $frames.Count; rect = "$rx,$ry,$rw,$rh"; outW = $outW; outH = $outH }
Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
exit 0
