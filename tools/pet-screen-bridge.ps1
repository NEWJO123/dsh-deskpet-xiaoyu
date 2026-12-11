# pet-screen-bridge.ps1 -- persistent local screen reader for the game state bridge.
# ============================================================================
# Reads a small normalized ROI of the FOREGROUND game window at a fixed interval
# and prints one JSON line per tick. No network, no model, no input injection.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File pet-screen-bridge.ps1 `
#       -Config <json-file> [-Once]
#
# Config JSON:
#   {
#     "proc": "dontstarve_steam",
#     "intervalMs": 1000,
#     "ocrLanguage": "zh-Hans-CN",
#     "regions": [
#       {"id":"time","box":[0.78,0.01,0.21,0.17],"ocr":true,"colors":true},
#       {"id":"vitals","box":[0.02,0.80,0.22,0.18],"ocr":false,"colors":true}
#     ]
#   }
#
# Design:
# - Only captures when the configured process is the FOREGROUND window.
#   If the game is behind the panel / minimized, it emits active=false and
#   captures nothing (no desktop screenshots, no private windows).
# - Only small ROIs are copied from the screen (CopyFromScreen), never the
#   whole desktop.
# - OCR uses Windows.Media.Ocr locally (installed language packs only).
# - No images are kept: OCR uses a tiny temp PNG which is deleted immediately.
# ============================================================================
param(
  [Parameter(Mandatory = $true)][string]$Config,
  [switch]$Once
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Note([string]$m) {
  try { [Console]::Error.WriteLine($m) } catch { }
}

# --- Win32 / DWM (read-only) ------------------------------------------------
$cs = @'
namespace PetBridge {
  using System;
  using System.Runtime.InteropServices;
  public static class Native {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);

    public static bool EnableDpi() {
      try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return true; } catch { }
      try { return SetProcessDPIAware(); } catch { }
      return false;
    }
    public static string Title(IntPtr h) {
      try { var sb = new System.Text.StringBuilder(1024); int n = GetWindowText(h, sb, sb.Capacity); return n > 0 ? sb.ToString() : ""; } catch { return ""; }
    }
    public static string ProcOf(IntPtr h) {
      try {
        uint pid; GetWindowThreadProcessId(h, out pid); if (pid == 0) return "";
        using (var p = System.Diagnostics.Process.GetProcessById((int)pid)) return p.ProcessName;
      } catch { return ""; }
    }
    public static int[] Rect(IntPtr h) {
      RECT r;
      try {
        int hr = DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
        if (hr == 0) { int w = r.Right - r.Left, hh = r.Bottom - r.Top; if (w > 0 && hh > 0) return new int[] { r.Left, r.Top, w, hh }; }
      } catch { }
      try {
        if (GetWindowRect(h, out r)) { int w = r.Right - r.Left, hh = r.Bottom - r.Top; if (w > 0 && hh > 0) return new int[] { r.Left, r.Top, w, hh }; }
      } catch { }
      return null;
    }
  }
}
'@
Add-Type -AssemblyName System.Drawing | Out-Null
if (-not ('PetBridge.Native' -as [type])) {
  Add-Type -TypeDefinition $cs -Language CSharp -ReferencedAssemblies System.Drawing -ErrorAction Stop
}
[void][PetBridge.Native]::EnableDpi()

# --- WinRT OCR (local) ------------------------------------------------------
$ocrReady = $false
$ocrEngine = $null
$asTaskGeneric = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
  if ($asTaskGeneric) { $ocrReady = $true }
} catch { Note ('OCR types unavailable: ' + $_.Exception.Message) }

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

function New-OcrEngine([string]$langTag) {
  if (-not $ocrReady) { return $null }
  try {
    $lang = [Windows.Globalization.Language]::new($langTag)
    $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    if ($e) { return $e }
  } catch { }
  try { return [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() } catch { return $null }
}

function Read-OcrText([System.Drawing.Bitmap]$bmp, [string]$tmp) {
  if (-not $ocrEngine) { return '' }
  try {
    $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
      $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $sb = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        $res = Await ($ocrEngine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
        return [string]$res.Text
      } finally { try { $sb.Dispose() } catch { } }
    } finally { try { $stream.Dispose() } catch { } }
  } catch { Note ('OCR failed: ' + $_.Exception.Message); return '' }
  finally { try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch { } }
}

# --- config -----------------------------------------------------------------
$cfg = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
$proc = [string]$cfg.proc
$interval = [int]$cfg.intervalMs
if ($interval -lt 200) { $interval = 200 }
if ($interval -gt 10000) { $interval = 10000 }
$regions = @($cfg.regions)
$ocrEngine = New-OcrEngine ([string]$cfg.ocrLanguage)
Note ('screen bridge start: proc=' + $proc + ' interval=' + $interval + ' regions=' + $regions.Count + ' ocr=' + [bool]$ocrEngine)
$tmpBase = Join-Path $env:TEMP ('pet-bridge-' + $PID)

function Emit([object]$obj) {
  [Console]::Out.WriteLine((ConvertTo-Json $obj -Compress -Depth 8))
  [Console]::Out.Flush()
}

function Analyze-Bitmap([System.Drawing.Bitmap]$bmp) {
  $w = $bmp.Width; $h = $bmp.Height
  $clockAngle = $null; $clockColor = ''; $clockPhase = 'unknown'; $clockConfidence = 0
  $sx = [Math]::Max(1, [int]($w / 160))
  $sy = [Math]::Max(1, [int]($h / 100))
  $n = 0; $lumaSum = 0.0
  $yellow = 0; $orange = 0; $blue = 0; $red = 0; $green = 0; $white = 0; $dark = 0
  $bx = 0.0; $by = 0.0; $bn = 0
  $yMinX = 999999; $yMaxX = -1; $yMinY = 999999; $yMaxY = -1
  for ($y = 0; $y -lt $h; $y += $sy) {
    for ($x = 0; $x -lt $w; $x += $sx) {
      $p = $bmp.GetPixel($x, $y)
      $r = [int]$p.R; $g = [int]$p.G; $b = [int]$p.B
      $l = 0.299 * $r + 0.587 * $g + 0.114 * $b
      $lumaSum += $l; $n++
      $mx = [Math]::Max($r, [Math]::Max($g, $b)); $mn = [Math]::Min($r, [Math]::Min($g, $b))
      $v = $mx / 255.0
      $s = if ($mx -le 0) { 0.0 } else { ($mx - $mn) / [double]$mx }
      if ($l -lt 45) { $dark++; continue }
      if ($s -lt 0.18 -and $v -gt 0.72) { $white++; $bx += $x; $by += $y; $bn++; continue }
      $hue = 0.0
      if ($mx -gt $mn) {
        if ($mx -eq $r) { $hue = 60.0 * (($g - $b) / [double]($mx - $mn)) }
        elseif ($mx -eq $g) { $hue = 60.0 * (2.0 + ($b - $r) / [double]($mx - $mn)) }
        else { $hue = 60.0 * (4.0 + ($r - $g) / [double]($mx - $mn)) }
        if ($hue -lt 0) { $hue += 360 }
      }
      if ($s -lt 0.28) { continue }
      if ($hue -ge 40 -and $hue -lt 70) {
        $yellow++
        if ($x -lt $yMinX) { $yMinX = $x }
        if ($x -gt $yMaxX) { $yMaxX = $x }
        if ($y -lt $yMinY) { $yMinY = $y }
        if ($y -gt $yMaxY) { $yMaxY = $y }
      }
      elseif ($hue -ge 15 -and $hue -lt 40) { $orange++ }
      elseif ($hue -ge 185 -and $hue -lt 255) { $blue++ }
      elseif ($hue -lt 15 -or $hue -ge 345) { $red++ }
      elseif ($hue -ge 80 -and $hue -lt 165) { $green++ }
    }
  }
  if ($n -le 0) { $n = 1 }

  $angle = $null
  if ($bn -gt 0) {
    $cx = $bx / $bn - ($w - 1) / 2.0
    $cy = $by / $bn - ($h - 1) / 2.0
    $angle = [Math]::Round(([Math]::Atan2($cy, $cx) * 180.0 / [Math]::PI + 360.0) % 360.0, 1)
  }
  return [ordered]@{
    w = $w; h = $h
    luma = [Math]::Round($lumaSum / $n, 1)
    colors = [ordered]@{
      yellow = [Math]::Round($yellow / [double]$n, 3)
      orange = [Math]::Round($orange / [double]$n, 3)
      blue = [Math]::Round($blue / [double]$n, 3)
      red = [Math]::Round($red / [double]$n, 3)
      green = [Math]::Round($green / [double]$n, 3)
      white = [Math]::Round($white / [double]$n, 3)
      dark = [Math]::Round($dark / [double]$n, 3)
    }
    brightAngle = $angle
    brightPixels = $bn
    clockAngle = $clockAngle
    clockColor = $clockColor
    clockPhase = $clockPhase
    clockConfidence = $clockConfidence
  }
}

$tick = 0
while ($true) {
  $tick++
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  try {
    $h = [PetBridge.Native]::GetForegroundWindow()
    $fgProc = [PetBridge.Native]::ProcOf($h)
    if (-not $h -or $fgProc -ne $proc -or [PetBridge.Native]::IsIconic($h)) {
      Emit ([ordered]@{ ok = $true; active = $false; t = $t; proc = $proc; foreground = $fgProc; reason = 'not-foreground' })
    } else {
      $rect = [PetBridge.Native]::Rect($h)
      if (-not $rect) {
        Emit ([ordered]@{ ok = $true; active = $false; t = $t; proc = $proc; reason = 'no-rect' })
      } else {
        $wx = [int]$rect[0]; $wy = [int]$rect[1]; $ww = [int]$rect[2]; $wh = [int]$rect[3]
        $outRegions = [ordered]@{}
        foreach ($reg in $regions) {
          $id = [string]$reg.id
          $box = @($reg.box)
          if ($box.Count -ne 4) { continue }
          $rx = $wx + [int][Math]::Floor([double]$box[0] * $ww)
          $ry = $wy + [int][Math]::Floor([double]$box[1] * $wh)
          $rw = [int][Math]::Ceiling([double]$box[2] * $ww)
          $rh = [int][Math]::Ceiling([double]$box[3] * $wh)
          if ($rw -lt 8 -or $rh -lt 8) { continue }
          if ($rx -lt $wx) { $rx = $wx }
          if ($ry -lt $wy) { $ry = $wy }
          if ($rx + $rw -gt $wx + $ww) { $rw = $wx + $ww - $rx }
          if ($ry + $rh -gt $wy + $wh) { $rh = $wy + $wh - $ry }
          if ($rw -lt 8 -or $rh -lt 8) { continue }
          $bmp = New-Object System.Drawing.Bitmap($rw, $rh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
          try {
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try { $g.CopyFromScreen($rx, $ry, 0, 0, (New-Object System.Drawing.Size($rw, $rh)), [System.Drawing.CopyPixelOperation]::SourceCopy) }
            finally { $g.Dispose() }
            $m = Analyze-Bitmap $bmp
            $m.id = $id
            $m.label = [string]$reg.label
            if ($reg.ocr -eq $true -and $ocrEngine) {
              $tmp = $tmpBase + '-' + $id + '.png'
              $m.text = (Read-OcrText $bmp $tmp).Trim()
              $m.digits = @([regex]::Matches($m.text, '\d+') | ForEach-Object { [int]$_.Value })
            }
            $outRegions[$id] = $m
          } finally { try { $bmp.Dispose() } catch { } }
        }
        Emit ([ordered]@{
            ok = $true; active = $true; t = $t; proc = $proc
            title = [PetBridge.Native]::Title($h)
            rect = [ordered]@{ x = $wx; y = $wy; w = $ww; h = $wh }
            regions = $outRegions
          })
      }
    }
  } catch {
    Emit ([ordered]@{ ok = $false; active = $false; t = $t; proc = $proc; error = $_.Exception.Message; line = $_.InvocationInfo.ScriptLineNumber })
  }
  if ($Once) { break }
  Start-Sleep -Milliseconds $interval
}
