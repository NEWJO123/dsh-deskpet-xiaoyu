# board-scan-test.ps1 -- self test for board-scan.ps1 (PS 5.1, System.Drawing only).
# ASCII-only on purpose: PS 5.1 reads a BOM-less .ps1 as ANSI; keep every byte < 0x80.
#
# What it does:
# 1. Draws a synthetic 540x540 gomoku board (#DCB35C wood, #4A2E0A grid lines at
#    36px spacing starting at (30,30), black #111 stones r=16, white #F8F8F8
#    stones r=16 with a gray rim, star points) and stores the expected 15x15
#    matrix. Layout: black five-in-a-row with a gap (row 7, cols 3-6 and 8,
#    gap at 7), four white stones blocking it ((2,7),(9,7),(7,6),(7,8)).
# 2. Runs board-scan.ps1 -Image on the PNG and compares cell by cell.
#    PASS requires >= 97% accuracy (>= 220/225 cells), 100% of the black
#    five-in-a-row stones correct, and confidence >= 0.55 (the usability bar
#    below which the host rejects the result anyway).
# 3. Interference test: a flat solid-color image (same wood color, no board)
#    must produce ok:false or confidence < 0.55 -- no phantom boards.
# 4. Region-mode smoke test: a small screen capture must exit 0 and return
#    parseable JSON with an "ok" field (content depends on the live screen
#    and is NOT asserted).
#
# Exit codes: 0 = all tests PASS, 1 = at least one FAIL, 2 = setup error.
param([string]$ScanScript = '')
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($ScanScript -eq '') { $ScanScript = Join-Path $PSScriptRoot 'board-scan.ps1' }
# scratch dir is relative to this repo (no machine-specific paths — release audit scans this file)
$script:scratchDir = Join-Path $PSScriptRoot '..\..\_scratch'
$script:failCount = 0

Write-Host '=== board-scan self test ==='
Write-Host ('scanner: ' + $ScanScript)

if (-not (Test-Path -LiteralPath $ScanScript)) {
  Write-Host ('[SETUP ERROR] scanner not found: ' + $ScanScript) -ForegroundColor Red
  exit 2
}
if (-not (Test-Path -LiteralPath $script:scratchDir)) {
  try {
    New-Item -ItemType Directory -Path $script:scratchDir -Force -ErrorAction Stop | Out-Null
  } catch {
    Write-Host ('[SETUP ERROR] cannot create scratch dir: ' + $_.Exception.Message) -ForegroundColor Red
    exit 2
  }
}
Add-Type -AssemblyName System.Drawing

# ----------------------------------------------------------------- helpers --
function Invoke-Scanner([string]$scannerArgs) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }
  $psi.FileName = $psExe
  $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $ScanScript + '" ' + $scannerArgs
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $so = $p.StandardOutput.ReadToEnd()
  $se = $p.StandardError.ReadToEnd()
  $p.WaitForExit()
  return @{ ExitCode = $p.ExitCode; StdOut = $so.Trim(); StdErr = $se }
}

function Convert-FromJsonSafe([string]$s) {
  if ([string]::IsNullOrWhiteSpace($s)) { return $null }
  try { return ($s | ConvertFrom-Json) } catch { return $null }
}

# strict-mode-safe property read on a parsed JSON object
function Get-Prop($obj, [string]$name) {
  if ($null -eq $obj) { return $null }
  $pi = $obj.PSObject.Properties[$name]
  if ($null -eq $pi) { return $null }
  return $pi.Value
}

function Mark([bool]$ok, [string]$label, [string]$detail) {
  if ($ok) {
    Write-Host ('  [PASS] ' + $label) -ForegroundColor Green
  } else {
    $script:failCount++
    Write-Host ('  [FAIL] ' + $label + '  -- ' + $detail) -ForegroundColor Red
  }
}

function Show-ScannerStderr([hashtable]$res) {
  $lines = ($res.StdErr -split "`r?`n") | Where-Object { $_ -ne '' }
  foreach ($l in $lines) { Write-Host ('    | ' + $l) -ForegroundColor DarkGray }
}

# Draws the synthetic board, saves the PNG and returns the expected matrix.
function New-SyntheticBoard([string]$path) {
  $size = 540; $margin = 30; $cell = 36; $stoneR = 16
  $blackCells = @(@(3, 7), @(4, 7), @(5, 7), @(6, 7), @(8, 7))   # (col,row), five with a gap
  $whiteCells = @(@(2, 7), @(9, 7), @(7, 6), @(7, 8))
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::FromArgb(0xDC, 0xB3, 0x5C))
    $linePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(0x4A, 0x2E, 0x0A), 2)
    $end = $margin + 14 * $cell
    for ($k = 0; $k -lt 15; $k++) {
      $p = $margin + $k * $cell
      $g.DrawLine($linePen, $margin, $p, $end, $p)
      $g.DrawLine($linePen, $p, $margin, $p, $end)
    }
    $starBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0x4A, 0x2E, 0x0A))
    foreach ($pt in @(@(3, 3), @(11, 3), @(3, 11), @(11, 11), @(7, 7))) {
      $px = $margin + $pt[0] * $cell
      $py = $margin + $pt[1] * $cell
      $g.FillEllipse($starBrush, $px - 3, $py - 3, 6, 6)
    }
    $starBrush.Dispose()
    $blackBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0x11, 0x11, 0x11))
    foreach ($c in $blackCells) {
      $px = $margin + $c[0] * $cell
      $py = $margin + $c[1] * $cell
      $g.FillEllipse($blackBrush, $px - $stoneR, $py - $stoneR, 2 * $stoneR, 2 * $stoneR)
    }
    $blackBrush.Dispose()
    $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0xF8, 0xF8, 0xF8))
    $whitePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(0x80, 0x80, 0x80), 2)
    foreach ($c in $whiteCells) {
      $px = $margin + $c[0] * $cell
      $py = $margin + $c[1] * $cell
      $g.FillEllipse($whiteBrush, $px - $stoneR, $py - $stoneR, 2 * $stoneR, 2 * $stoneR)
      $g.DrawEllipse($whitePen, $px - $stoneR, $py - $stoneR, 2 * $stoneR, 2 * $stoneR)
    }
    $whiteBrush.Dispose(); $whitePen.Dispose()
  } finally {
    $g.Dispose()
  }
  try {
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $bmp.Dispose()
  }
  $expected = New-Object 'object[]' 15
  for ($j = 0; $j -lt 15; $j++) { $expected[$j] = New-Object 'int[]' 15 }
  foreach ($c in $blackCells) { $expected[$c[1]][$c[0]] = 1 }
  foreach ($c in $whiteCells) { $expected[$c[1]][$c[0]] = 2 }
  return @{ Path = $path; Expected = $expected; Black = $blackCells; White = $whiteCells }
}

function New-SolidImage([string]$path) {
  $bmp = New-Object System.Drawing.Bitmap(300, 300)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.Clear([System.Drawing.Color]::FromArgb(0xDC, 0xB3, 0x5C))
  } finally {
    $g.Dispose()
  }
  try {
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $bmp.Dispose()
  }
}

# ------------------------------------------------------------------ test 1 --
Write-Host ''
Write-Host '[TEST 1] synthetic board recognition'
$board1 = New-SyntheticBoard (Join-Path $script:scratchDir 'board-synthetic.png')
Write-Host ('  image  : ' + $board1.Path)
Write-Host '  layout : black five row 7 cols 3,4,5,6,8 (gap at 7); white (2,7) (9,7) (7,6) (7,8)'

$res1 = Invoke-Scanner ('-Image "' + $board1.Path + '"')
$parsed1 = Convert-FromJsonSafe $res1.StdOut
Mark ($res1.ExitCode -eq 0) 'scanner exit code 0' ('exit=' + $res1.ExitCode)
Mark ($null -ne $parsed1 -and (Get-Prop $parsed1 'ok') -eq $true) 'scanner returned ok:true' ('stdout: ' + $res1.StdOut)
if ($null -eq $parsed1 -or (Get-Prop $parsed1 'ok') -ne $true) {
  Write-Host '  scanner stderr:' -ForegroundColor DarkGray
  Show-ScannerStderr $res1
}

if ($null -ne $parsed1 -and (Get-Prop $parsed1 'ok') -eq $true) {
  $b = Get-Prop $parsed1 'board'
  $nVal = Get-Prop $parsed1 'n'
  $shapeOk = ($nVal -eq 15) -and ($null -ne $b) -and ($b.Count -eq 15)
  if ($shapeOk) {
    for ($j = 0; $j -lt 15; $j++) { if ($b[$j].Count -ne 15) { $shapeOk = $false } }
  }
  Mark $shapeOk 'json shape n=15 board=15x15' ('n=' + $nVal)

  $ox = [int](Get-Prop (Get-Prop $parsed1 'origin') 'x')
  $oy = [int](Get-Prop (Get-Prop $parsed1 'origin') 'y')
  $cv = [double](Get-Prop $parsed1 'cell')
  $cf = [double](Get-Prop $parsed1 'confidence')
  Write-Host ('  report : origin=(' + $ox + ',' + $oy + ') cell=' + $cv + ' confidence=' + $cf)

  Mark (([math]::Abs($ox - 30) -le 4) -and ([math]::Abs($oy - 30) -le 4)) 'origin within 4px of (30,30)' ('origin=(' + $ox + ',' + $oy + ')')
  Mark ([math]::Abs($cv - 36.0) -le 2.0) 'cell within 2px of 36' ('cell=' + $cv)

  $wrong = New-Object 'System.Collections.Generic.List[string]'
  for ($j = 0; $j -lt 15; $j++) {
    for ($i = 0; $i -lt 15; $i++) {
      $exp = $board1.Expected[$j][$i]
      $got = -1
      try { $got = [int]$b[$j][$i] } catch { }
      if ($got -ne $exp) { $wrong.Add(('row=' + $j + ' col=' + $i + ' expected=' + $exp + ' got=' + $got)) }
    }
  }
  $right = 225 - $wrong.Count
  $acc = $right / 225.0
  Write-Host ('  stones : black=' + (@($board1.Black).Count) + ' white=' + (@($board1.White).Count) + ' (expected)')
  Write-Host ('  accuracy: ' + $right + '/225 cells (' + [math]::Round($acc * 100, 2) + '%)')
  if ($wrong.Count -gt 0) {
    $shown = [math]::Min(20, $wrong.Count)
    for ($i = 0; $i -lt $shown; $i++) { Write-Host ('    wrong: ' + $wrong[$i]) -ForegroundColor Yellow }
    if ($wrong.Count -gt $shown) { Write-Host ('    ... and ' + ($wrong.Count - $shown) + ' more') -ForegroundColor Yellow }
  }
  Mark ($wrong.Count -le 5) 'accuracy >= 97% (>= 220/225 cells)' ("$right/225")

  $keyBad = New-Object 'System.Collections.Generic.List[string]'
  foreach ($c in $board1.Black) {
    $got = -1
    try { $got = [int]$b[$c[1]][$c[0]] } catch { }
    if ($got -ne 1) { $keyBad.Add(('row=' + $c[1] + ' col=' + $c[0] + ' got=' + $got)) }
  }
  Mark ($keyBad.Count -eq 0) 'black five-in-a-row stones 100% correct' ($keyBad -join '; ')
  Mark ($cf -ge 0.55) 'confidence >= 0.55' ('confidence=' + $cf)
}

# ------------------------------------------------------------------ test 2 --
Write-Host ''
Write-Host '[TEST 2] interference: flat solid color (no board)'
$solidPath = Join-Path $script:scratchDir 'board-solid.png'
New-SolidImage $solidPath
Write-Host ('  image  : ' + $solidPath + ' (300x300, #DCB35C flat)')
$res2 = Invoke-Scanner ('-Image "' + $solidPath + '"')
$parsed2 = Convert-FromJsonSafe $res2.StdOut
Mark ($res2.ExitCode -eq 0 -and $null -ne $parsed2) 'interference: exit 0 with parseable JSON' ('exit=' + $res2.ExitCode + ' stdout: ' + $res2.StdOut)
$ok2Val = Get-Prop $parsed2 'ok'
$cf2 = Get-Prop $parsed2 'confidence'
if ($ok2Val -eq $false) {
  Write-Host ('  result : ok=false error="' + (Get-Prop $parsed2 'error') + '" confidence=' + $cf2)
} else {
  Write-Host ('  result : ok=' + $ok2Val + ' confidence=' + $cf2)
}
Mark (($ok2Val -eq $false) -or ([double]$cf2 -lt 0.55)) 'solid color rejected (ok:false or confidence < 0.55)' ('ok=' + $ok2Val + ' confidence=' + $cf2)
if ($null -eq $parsed2) { Show-ScannerStderr $res2 }

# ------------------------------------------------------------------ test 3 --
Write-Host ''
Write-Host '[TEST 3] region mode smoke test (screen capture plumbing)'
$res3 = Invoke-Scanner '-Region "10,10,400,300"'
$parsed3 = Convert-FromJsonSafe $res3.StdOut
$hasOk = $false
if ($null -ne $parsed3) { $hasOk = $null -ne (Get-Prop $parsed3 'ok') }
Mark ($res3.ExitCode -eq 0 -and $hasOk) 'region mode: exit 0, parseable JSON with ok field' ('exit=' + $res3.ExitCode + ' stdout: ' + $res3.StdOut)
if ($null -ne $parsed3) {
  $ok3 = Get-Prop $parsed3 'ok'
  if ($ok3 -eq $true) {
    Write-Host ('  result : ok=true confidence=' + (Get-Prop $parsed3 'confidence') + ' (whatever is on screen right now)')
  } else {
    Write-Host ('  result : ok=false error="' + (Get-Prop $parsed3 'error') + '"')
  }
} else {
  Show-ScannerStderr $res3
}

# ----------------------------------------------------------------- summary --
Write-Host ''
Write-Host '============================================================'
if ($script:failCount -eq 0) {
  Write-Host ' RESULT: PASS (all checks passed)' -ForegroundColor Green
} else {
  Write-Host (' RESULT: FAIL (' + $script:failCount + ' check(s) failed)') -ForegroundColor Red
}
Write-Host '============================================================'
if ($script:failCount -gt 0) { exit 1 }
exit 0
