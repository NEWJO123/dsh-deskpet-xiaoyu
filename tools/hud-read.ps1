# tools/hud-read.ps1 -- read a fixed screen region (game HUD)
# ============================================================================
# ASCII ONLY on purpose: Windows PowerShell 5.1 decodes a .ps1 file without a
# BOM using the ANSI code page, so non-ASCII literals silently corrupt (and can
# even break quoting). Every existing script in this repo is ASCII for that
# reason. Comments here are English; the Chinese explanation lives in
# adapters/donotstarve.mjs and V2-*.md.
#
# Purpose:
#   In games like Don't Starve the HUD (day counter / meters) sits at a FIXED
#   screen position. Cut that block out and measure its colour composition.
#   That measurement is COMPUTED, not guessed -- so it can be verified (see
#   tools/hud-read-test.ps1, which feeds in a synthetic image with a known
#   colour mix).
#
#   Why not just let the model look at the whole screen? On a 2560x1440 screen
#   the HUD is a few dozen pixels; a vision model easily misses it. A cropped
#   block turns "is there any red/amber in the top-left corner" into a
#   measurable quantity.
#
# HONEST LIMITS (do not overclaim):
#   * This script outputs only objective measurements (pixel ratios per colour
#     class, luma, dark ratio).
#   * It does NOT know that "red means health" -- that mapping must be
#     calibrated on a real game session.
#   * Until calibrated, the UI shows raw ratios, never invented "HP 62%".
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\hud-read.ps1 `
#     -Region "20,20,320,120" -OutDir "<stateDir>\hud"
#
# Output: exactly one line of JSON on stdout (everything else -> stderr)
#   {"ok":true,"path":"...hud-x.png","w":320,"h":120,"sample":64,"sampled":4096,
#    "colors":{"red":0.031,"amber":0.004,"violet":0.002,"green":0,"blue":0.01,
#              "other":0.95},
#    "luma":18.2,"darkRatio":0.87,"ms":210,"bytes":12345}
# ============================================================================
param(
  [string]$Region = '',
  [string]$Image = '',
  [string]$OutDir = '',
  [int]$Sample = 64
)

$ErrorActionPreference = 'Stop'

function Write-Log([string]$m) {
  try { [Console]::Error.WriteLine($m) } catch { }
}

# Emit one line of pure ASCII JSON (PS 5.1 ConvertTo-Json emits non-ASCII raw).
function Write-JsonLine([string]$json) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $json.ToCharArray()) {
    $code = [int]$ch
    if ($code -lt 32 -or $code -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
    else { [void]$sb.Append($ch) }
  }
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}

function Fail-Json([string]$msg) {
  Write-JsonLine (ConvertTo-Json @{ ok = $false; error = $msg } -Compress)
  exit 1
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()

try {
  Add-Type -AssemblyName System.Drawing | Out-Null

  if ($Sample -lt 8) { $Sample = 8 }
  if ($Sample -gt 256) { $Sample = 256 }

  # ---- get the bitmap: either a file or a screen region ----
  $bmp = $null
  $srcW = 0
  $srcH = 0
  if ($Image -ne '') {
    if (-not (Test-Path -LiteralPath $Image)) { Fail-Json ("image not found: " + $Image) }
    $bmp = New-Object System.Drawing.Bitmap($Image)
    $srcW = $bmp.Width
    $srcH = $bmp.Height
  } elseif ($Region -ne '') {
    $parts = $Region -split ','
    if ($parts.Count -ne 4) { Fail-Json '-Region must be "x,y,w,h"' }
    $nums = @()
    foreach ($p in $parts) {
      $t = $p.Trim()
      $v = 0
      if (-not [int]::TryParse($t, [ref]$v)) { Fail-Json ('-Region has a non-integer part: "' + $t + '"') }
      $nums += $v
    }
    $rx = $nums[0]; $ry = $nums[1]; $rw = $nums[2]; $rh = $nums[3]
    if ($rw -le 0 -or $rh -le 0) { Fail-Json '-Region w and h must be positive' }
    # Physical pixels on both sides (DPI aware), so the region lands where the
    # user pointed on screen.
    $bmp = New-Object System.Drawing.Bitmap($rw, $rh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.CopyFromScreen($rx, $ry, 0, 0, (New-Object System.Drawing.Size($rw, $rh)))
    } finally { $g.Dispose() }
    $srcW = $rw; $srcH = $rh
  } else {
    Fail-Json 'provide either -Region "x,y,w,h" or -Image "path"'
  }

  # ---- downscale to Sample x Sample (cheap: 4096 pixel loop, not 100k) ----
  $small = New-Object System.Drawing.Bitmap($Sample, $Sample, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g2 = [System.Drawing.Graphics]::FromImage($small)
  try {
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
    $g2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
    $g2.DrawImage($bmp, (New-Object System.Drawing.Rectangle(0, 0, $Sample, $Sample)))
  } finally { $g2.Dispose() }

  # ---- classify every sampled pixel by hue (with a saturation/value gate) ----
  $cRed = 0; $cAmber = 0; $cViolet = 0; $cGreen = 0; $cBlue = 0; $cOther = 0
  $lumaSum = 0.0
  $dark = 0
  $n = $Sample * $Sample
  for ($y = 0; $y -lt $Sample; $y++) {
    for ($x = 0; $x -lt $Sample; $x++) {
      $c = $small.GetPixel($x, $y)
      $r = [double]$c.R; $gg = [double]$c.G; $b = [double]$c.B
      $mx = [Math]::Max($r, [Math]::Max($gg, $b))
      $mn = [Math]::Min($r, [Math]::Min($gg, $b))
      $l = (0.299 * $r + 0.587 * $gg + 0.114 * $b)
      $lumaSum += $l
      if ($l -lt 40) { $dark++ }
      $sat = 0.0
      if ($mx -gt 0) { $sat = ($mx - $mn) / $mx }
      $hue = -1.0
      if ($sat -gt 0.18 -and $mx -gt 40) {
        $d = $mx - $mn
        if ($d -gt 0) {
          if ($mx -eq $r) { $hue = 60.0 * ((($gg - $b) / $d) % 6) }
          elseif ($mx -eq $gg) { $hue = 60.0 * ((($b - $r) / $d) + 2) }
          else { $hue = 60.0 * ((($r - $gg) / $d) + 4) }
          if ($hue -lt 0) { $hue += 360 }
        }
      }
      if ($hue -lt 0) { $cOther++ }
      elseif ($hue -lt 20 -or $hue -ge 335) { $cRed++ }
      elseif ($hue -lt 55) { $cAmber++ }
      elseif ($hue -lt 170) { $cGreen++ }
      elseif ($hue -lt 255) { $cBlue++ }
      else { $cViolet++ }
    }
  }
  $small.Dispose()

  # ---- keep a full-size PNG for a human / for the model to look at ----
  $path = ''
  if ($OutDir -ne '') {
    try {
      if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }
      $path = (Join-Path $OutDir ('hud-' + [DateTimeOffset]::Now.ToUnixTimeMilliseconds() + '.png'))
      $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    } catch { Write-Log ('hud save failed: ' + $_.Exception.Message) }
  }

  $bytes = 0
  try { if ($path -ne '' -and (Test-Path -LiteralPath $path)) { $bytes = (Get-Item -LiteralPath $path).Length } } catch { }
  $sw.Stop()

  $out = [ordered]@{
    ok = $true
    path = $path
    bytes = $bytes
    w = $srcW
    h = $srcH
    sample = $Sample
    sampled = $n
    colors = [ordered]@{
      red = [Math]::Round($cRed / $n, 4)
      amber = [Math]::Round($cAmber / $n, 4)
      violet = [Math]::Round($cViolet / $n, 4)
      green = [Math]::Round($cGreen / $n, 4)
      blue = [Math]::Round($cBlue / $n, 4)
      other = [Math]::Round($cOther / $n, 4)
    }
    luma = [Math]::Round($lumaSum / $n, 1)
    darkRatio = [Math]::Round($dark / $n, 3)
    ms = [int]$sw.ElapsedMilliseconds
  }
  $bmp.Dispose()
  Write-JsonLine (ConvertTo-Json $out -Compress -Depth 5)
} catch {
  Fail-Json ([string]$_.Exception.Message)
}
