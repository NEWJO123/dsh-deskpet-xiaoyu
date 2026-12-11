# tools/hud-read-test.ps1 -- self test for hud-read.ps1 (synthetic image)
# ============================================================================
# ASCII ONLY (PS 5.1 decodes BOM-less .ps1 as ANSI; non-ASCII breaks parsing).
#
# Why a self test: colour classification is COMPUTED, so it CAN be verified.
#   Build an image with a known colour mix, run the reader, compare.
#   That is completely different from "the model guesses the HP value",
#   which no synthetic image could validate.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools\hud-read-test.ps1
# Exit: 0 = pass, 1 = fail
# ============================================================================
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing | Out-Null

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $here 'hud-read.ps1'
$tmp = Join-Path $env:TEMP ('hud-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

$pass = 0
$fail = 0
function Ok([string]$m) { $script:pass++; Write-Host ("  OK   " + $m) }
function Bad([string]$m) { $script:fail++; Write-Host ("  FAIL " + $m) }

function Read-Hud([string]$path) {
  $o = & powershell -NoProfile -ExecutionPolicy Bypass -File $script -Image $path 2>$null
  $line = ($o | Where-Object { $_ -like '{*' } | Select-Object -Last 1)
  if (-not $line) { return $null }
  return ($line | ConvertFrom-Json)
}

try {
  Write-Host 'HUD reader self test'

  # ---- synthetic 100x100: red 25%, amber 25%, violet 25%, dark bg 25% ----
  $img = New-Object System.Drawing.Bitmap(100, 100)
  $g = [System.Drawing.Graphics]::FromImage($img)
  try {
    $g.Clear([System.Drawing.Color]::FromArgb(10, 10, 10))
    $redBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(220, 30, 30))
    $amberBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(235, 160, 30))
    $violetBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(150, 60, 220))
    try {
      $g.FillRectangle($redBrush, 0, 0, 50, 50)
      $g.FillRectangle($amberBrush, 50, 0, 50, 50)
      $g.FillRectangle($violetBrush, 0, 50, 50, 50)
    } finally { $redBrush.Dispose(); $amberBrush.Dispose(); $violetBrush.Dispose() }
  } finally { $g.Dispose() }
  $png = Join-Path $tmp 'synth.png'
  $img.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
  $img.Dispose()

  $r = Read-Hud $png
  if ($null -eq $r) { Bad 'no parseable JSON from the script' }
  else {
    if ($r.ok) { Ok ("ok=true, size " + $r.w + "x" + $r.h) }
    else { Bad ('ok=false: ' + $r.error) }

    $c = $r.colors
    $eps = 0.03
    foreach ($pair in @(@('red', $c.red), @('amber', $c.amber), @('violet', $c.violet))) {
      $name = $pair[0]; $val = [double]$pair[1]
      if ([Math]::Abs($val - 0.25) -le $eps) { Ok ("$name ratio $val is about 0.25 (built as 25%)") }
      else { Bad ("$name ratio $val, expected about 0.25") }
    }
    if ([Math]::Abs([double]$c.other - 0.25) -le $eps) { Ok ("other ratio " + $c.other + " is about 0.25") }
    else { Bad ("other ratio " + $c.other + ", expected about 0.25") }
    if ([double]$r.darkRatio -gt 0.2) { Ok ("darkRatio " + $r.darkRatio + " (background is dark)") }
    else { Bad ("darkRatio " + $r.darkRatio + " is too low") }
    if ([int]$r.sampled -eq 4096) { Ok ("sampled 4096 pixels") }
    else { Bad ("sampled " + $r.sampled + ", expected 4096") }
  }

  # ---- error paths must still print one valid JSON line ----
  $o = & powershell -NoProfile -ExecutionPolicy Bypass -File $script -Region 'bad' 2>$null
  $line = ($o | Where-Object { $_ -like '{*' } | Select-Object -Last 1)
  if ($line) {
    $j = $line | ConvertFrom-Json
    if ($j.ok -eq $false -and $j.error) { Ok ('bad -Region reports an error: ' + $j.error) }
    else { Bad 'bad -Region did not report an error' }
  } else { Bad 'bad -Region printed no JSON' }

  $o = & powershell -NoProfile -ExecutionPolicy Bypass -File $script 2>$null
  $line = ($o | Where-Object { $_ -like '{*' } | Select-Object -Last 1)
  if ($line) {
    $j = $line | ConvertFrom-Json
    if ($j.ok -eq $false) { Ok ('no arguments reports an error: ' + $j.error) }
    else { Bad 'no arguments returned ok=true' }
  } else { Bad 'no arguments printed no JSON' }

} finally {
  try { Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue } catch { }
}

Write-Host ''
Write-Host ("result: " + $pass + " passed / " + $fail + " failed")
if ($fail -gt 0) { exit 1 }
exit 0
