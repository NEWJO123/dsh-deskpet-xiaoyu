# board-scan.ps1 -- Gomoku (five-in-a-row) board visual scanner, pure local CV.
# ASCII-only on purpose: PS 5.1 reads a BOM-less .ps1 as ANSI and any non-ASCII
# byte (emoji/CJK) in comments can break quote pairing -> "Unexpected token".
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File board-scan.ps1 -Region "x,y,w,h"
#   powershell -NoProfile -ExecutionPolicy Bypass -File board-scan.ps1 -Image "<path>\board.png"
#   (when -Image is given the screen is NOT captured; the whole image is analyzed)
#
# Contract with the host (Node):
# - stdout carries EXACTLY ONE line of JSON; everything else (diagnostics, the
#   debug screenshot path, errors) goes to stderr. The script ALWAYS exits 0;
#   the caller must branch on the "ok" field.
# - Success:
#   {"ok":true,"n":15,"board":[[...]],"confidence":0.87,
#    "region":{"x":..,"y":..,"w":..,"h":..},"origin":{"x":..,"y":..},"cell":12.3}
#   board  : 15x15 matrix, outer index = row (y), inner = col (x); 0 empty, 1 black, 2 white
#   region : the analyzed rectangle in screen coordinates (Region mode, clamped
#            to the virtual screen) or {0,0,w,h} of the image (Image mode)
#   origin : top-left intersection of the grid in REGION coordinates
#            (screen position = region.x + origin.x, region.y + origin.y)
#   cell   : average distance between adjacent intersections, in pixels
#   -Region is interpreted in PHYSICAL pixels (this script is DPI-aware).
# - Failure: {"ok":false,"error":"...","confidence":0}
#
# Algorithm (System.Drawing only, no external libraries):
# 1. Grayscale + 256-bin histogram. Background = median luminance. An Otsu
#    threshold isolates the dark grid lines; stone thresholds adapt from the
#    1% / 99% histogram percentiles, so nothing is hardcoded to one board skin.
# 2. Grid detection: dark-pixel row/column projections -> peak finding ->
#    arithmetic-lattice fit (anchor + spacing, least squares, outlier rejection,
#    15-line window selection, lattice-extension post-check). Fewer than 13
#    evenly spaced lines -> ok:false. Detected spacing outside plausible board
#    proportions -> ok:false.
# 3. Stones: at each intersection a circular window of radius 0.4*cell; the
#    MEDIAN luminance is used because the grid-line cross and star points bias
#    a plain mean; the standard deviation provides the uniformity check.
# 4. confidence = grid regularity x coverage x squareness x classification
#    clarity. Reported honestly; below ~0.55 the host should reject the result.
#
# Known limitations:
# - The board must be axis-aligned in the screenshot (no rotation/perspective).
# - Grid lines must be DARKER than the board background (standard goban style).
# - The region should include a small margin (>= 0.45*cell) beyond the outer
#   grid lines, otherwise edge stones are partially cut and may be missed.
param(
  [string]$Region = '',
  [string]$Image = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# ----------------------------------------------------------------- helpers --
function Write-Log([string]$m) { [Console]::Error.WriteLine('[board-scan] ' + $m) }

function JsonEscape([string]$s) {
  if ($null -eq $s) { $s = '' }
  $s = $s.Replace('\', '\\').Replace('"', '\"')
  $s = $s.Replace("`r", '\r').Replace("`n", '\n').Replace("`t", '\t')
  return $s
}

function Fail-Json([string]$reason) {
  Write-Log ('FAILED: ' + $reason)
  [Console]::Out.WriteLine('{"ok":false,"error":"' + (JsonEscape $reason) + '","confidence":0}')
  exit 0
}

# JSON number formatting must be locale-independent (some locales print 0,93).
function FmtNum([double]$v, [int]$digits) {
  return [math]::Round($v, $digits).ToString([System.Globalization.CultureInfo]::InvariantCulture)
}

function Clamp01([double]$v) {
  if ($v -lt 0.0) { return 0.0 }
  if ($v -gt 1.0) { return 1.0 }
  return $v
}

# Median of a List[double]. Sorts the list in place; callers must not need order.
function Get-Median([System.Collections.Generic.List[double]]$vals) {
  if ($vals.Count -eq 0) { return 0.0 }
  $vals.Sort()
  $m = $vals.Count
  if (($m % 2) -eq 1) { return $vals[[int](($m - 1) / 2)] }
  return ($vals[[int]($m / 2) - 1] + $vals[[int]($m / 2)]) / 2.0
}

# q-th quantile (q in 0..1) from a 256-bin histogram.
function Get-Percentile([int[]]$hist, [int]$total, [double]$q) {
  $target = [int][math]::Ceiling($q * $total)
  if ($target -lt 1) { $target = 1 }
  $cum = 0
  for ($v = 0; $v -lt 256; $v++) {
    $cum += $hist[$v]
    if ($cum -ge $target) { return $v }
  }
  return 255
}

# Otsu threshold from a 256-bin histogram; -1 when the image is uniform.
function Get-OtsuThreshold([int[]]$hist, [int]$total) {
  $sumAll = 0.0
  for ($v = 0; $v -lt 256; $v++) { $sumAll += $v * $hist[$v] }
  $sumB = 0.0; $wB = 0; $best = 0.0; $thr = -1
  for ($t = 0; $t -lt 256; $t++) {
    $wB += $hist[$t]
    if ($wB -le 0) { continue }
    $wF = $total - $wB
    if ($wF -le 0) { break }
    $sumB += $t * $hist[$t]
    $mB = $sumB / $wB
    $mF = ($sumAll - $sumB) / $wF
    $between = [double]$wB * [double]$wF * ($mB - $mF) * ($mB - $mF)
    if ($between -gt $best) { $best = $between; $thr = $t }
  }
  return $thr
}

# Least squares fit p = a + b*k over (k, pos) pairs; $null when degenerate.
function Invoke-LsqFit([System.Collections.Generic.List[int]]$ks, [System.Collections.Generic.List[int]]$ps) {
  $n = $ks.Count
  if ($n -lt 2) { return $null }
  $sk = 0.0; $sp = 0.0; $skk = 0.0; $skp = 0.0
  for ($i = 0; $i -lt $n; $i++) {
    $k = [double]$ks[$i]; $p = [double]$ps[$i]
    $sk += $k; $sp += $p; $skk += $k * $k; $skp += $k * $p
  }
  $den = $n * $skk - $sk * $sk
  if ([math]::Abs($den) -lt 0.5) { return $null }
  $b = ($n * $skp - $sk * $sp) / $den
  if ($b -le 0.5) { return $null }
  $a = ($sp - $b * $sk) / $n
  return @{ a = $a; b = $b }
}

# Peaks of a projection: local maxima of a lightly smoothed signal above
# thrFrac*len, merged when closer than minSep (keeps the stronger one).
function Find-LinePeaks([int[]]$proj, [int]$len, [double]$thrFrac) {
  $thr = $thrFrac * $len
  $minSep = [math]::Max(3, [int][math]::Floor($len / 60))
  $sm = New-Object 'double[]' $len
  for ($i = 0; $i -lt $len; $i++) {
    $l = $proj[[math]::Max(0, $i - 1)]
    $r = $proj[[math]::Min($len - 1, $i + 1)]
    $sm[$i] = ($l + 2.0 * $proj[$i] + $r) / 4.0
  }
  $cand = New-Object 'System.Collections.Generic.List[int]'
  for ($i = 0; $i -lt $len; $i++) {
    if ($sm[$i] -lt $thr) { continue }
    $lo = [math]::Max(0, $i - $minSep)
    $hi = [math]::Min($len - 1, $i + $minSep)
    $isPeak = $true
    for ($j = $lo; $j -le $hi; $j++) {
      if ($sm[$j] -gt $sm[$i]) { $isPeak = $false; break }
    }
    if ($isPeak) { $cand.Add($i) }
  }
  $out = New-Object 'System.Collections.Generic.List[int]'
  if ($cand.Count -gt 0) {
    $out.Add($cand[0])
    for ($i = 1; $i -lt $cand.Count; $i++) {
      $p = $cand[$i]
      $last = $out[$out.Count - 1]
      if (($p - $last) -lt $minSep) {
        if ($sm[$p] -gt $sm[$last]) { $out[$out.Count - 1] = $p }
      } else {
        $out.Add($p)
      }
    }
  }
  return ,$out
}

# Does a strong grid line sit at lattice slot k (position a + b*k)?
# Requires a strong projection there AND an actually detected peak nearby,
# so a dark window bezel far from the lattice can never trigger it.
function Test-LatticeLine([int[]]$proj, [int]$len, [double]$a, [double]$b, [int]$k, [double]$cell, [System.Collections.Generic.List[int]]$peaks) {
  $pos = [int][math]::Round($a + $b * $k)
  if ($pos -lt 1 -or $pos -gt ($len - 2)) { return $false }
  $s1 = $proj[$pos - 1]; $s2 = $proj[$pos]; $s3 = $proj[$pos + 1]
  $strength = [math]::Max([math]::Max($s1, $s2), $s3)
  if ($strength -lt (0.40 * $len)) { return $false }
  $tol = 0.30 * $cell
  for ($i = 0; $i -lt $peaks.Count; $i++) {
    if ([math]::Abs($peaks[$i] - $pos) -le $tol) { return $true }
  }
  return $false
}

# Fit an arithmetic lattice (grid lines) to projection peaks.
# Returns @{ a; b; start; observed; resid } or $null when no plausible grid.
function Select-BestGrid([int[]]$proj, [int]$len, [System.Collections.Generic.List[int]]$peaks) {
  $n = $peaks.Count
  if ($n -lt 4 -or $n -gt 120) { return $null }

  # candidate spacings: consecutive peak distances + their median
  $cellCands = New-Object 'System.Collections.Generic.HashSet[double]'
  $diffs = New-Object 'System.Collections.Generic.List[double]'
  for ($i = 1; $i -lt $n; $i++) {
    $d = [double]($peaks[$i] - $peaks[$i - 1])
    if ($d -ge 4.0) { [void]$cellCands.Add($d); $diffs.Add($d) }
  }
  $med = Get-Median $diffs
  if ($med -ge 4.0) { [void]$cellCands.Add($med) }

  # a 15-line board fits its span into the projection: cell <= len/12 with
  # margins; anything below len/45 is texture, not a board
  $cellLo = [math]::Max(6.0, $len / 45.0)
  $cellHi = $len / 12.0

  $bestInlier = 0; $bestA = 0.0; $bestB = 0.0
  $bestKs = $null; $bestPs = $null

  foreach ($c in $cellCands) {
    if ($c -lt $cellLo -or $c -gt $cellHi) { continue }
    $tol = 0.30 * $c
    foreach ($p0 in $peaks) {
      $ks = New-Object 'System.Collections.Generic.List[int]'
      $ps = New-Object 'System.Collections.Generic.List[int]'
      for ($i = 0; $i -lt $n; $i++) {
        $rel = [double]($peaks[$i] - $p0)
        $k = [int][math]::Round($rel / $c)
        if ($k -lt 0 -or $k -gt 24) { continue }
        if ([math]::Abs($rel - $k * $c) -gt $tol) { continue }
        $ks.Add($k); $ps.Add($peaks[$i])
      }
      if ($ks.Count -le $bestInlier) { continue }
      $fit = Invoke-LsqFit $ks $ps
      if ($fit -eq $null) { continue }
      # one refinement round against the fitted model
      $ks2 = New-Object 'System.Collections.Generic.List[int]'
      $ps2 = New-Object 'System.Collections.Generic.List[int]'
      for ($i = 0; $i -lt $n; $i++) {
        $k = [int][math]::Round(($peaks[$i] - $fit.a) / $fit.b)
        if ($k -lt 0 -or $k -gt 24) { continue }
        if ([math]::Abs($peaks[$i] - ($fit.a + $fit.b * $k)) -gt $tol) { continue }
        $ks2.Add($k); $ps2.Add($peaks[$i])
      }
      if ($ks2.Count -le $bestInlier) { continue }
      $fit2 = Invoke-LsqFit $ks2 $ps2
      if ($fit2 -eq $null) { continue }
      $bestInlier = $ks2.Count
      $bestA = $fit2.a; $bestB = $fit2.b
      $bestKs = $ks2; $bestPs = $ps2
    }
  }
  if ($bestKs -eq $null -or $bestInlier -lt 13) { return $null }

  $kmin = $bestKs[0]; $kmax = $bestKs[0]
  for ($i = 1; $i -lt $bestKs.Count; $i++) {
    if ($bestKs[$i] -lt $kmin) { $kmin = $bestKs[$i] }
    if ($bestKs[$i] -gt $kmax) { $kmax = $bestKs[$i] }
  }
  $span = $kmax - $kmin + 1
  if ($span -lt 13 -or $span -gt 19) { return $null }

  $ksSet = New-Object 'System.Collections.Generic.HashSet[int]'
  foreach ($k in $bestKs) { [void]$ksSet.Add($k) }

  # if more than 15 slots fit, slide a 15-wide window and keep the one backed
  # by the strongest evidence (raw projection + observed-peak bonus)
  $start = $kmin
  if ($span -gt 15) {
    $bestScore = -1.0
    for ($s = $kmin; ($s + 14) -le $kmax; $s++) {
      $score = 0.0
      for ($k = $s; $k -le ($s + 14); $k++) {
        $pos = [int][math]::Round($bestA + $bestB * $k)
        if ($pos -ge 0 -and $pos -lt $len) { $score += $proj[$pos] }
        if ($ksSet.Contains($k)) { $score += 0.4 * $len }
      }
      if ($score -gt $bestScore) { $bestScore = $score; $start = $s }
    }
  }

  # lattice-extension post-check: if a strong detected line still fits one slot
  # beyond the window, the window is clipped (e.g. an edge bezel joined the
  # lattice) and must slide to cover the real grid
  $shifts = 0
  while ($shifts -lt 4) {
    $moved = $false
    if (Test-LatticeLine $proj $len $bestA $bestB ($start - 1) $bestB $peaks) {
      $start--; $moved = $true
    } elseif (Test-LatticeLine $proj $len $bestA $bestB ($start + 15) $bestB $peaks) {
      $start++; $moved = $true
    }
    if (-not $moved) { break }
    $ks2 = New-Object 'System.Collections.Generic.List[int]'
    $ps2 = New-Object 'System.Collections.Generic.List[int]'
    for ($i = 0; $i -lt $peaks.Count; $i++) {
      $k = [int][math]::Round(($peaks[$i] - $bestA) / $bestB)
      if ($k -lt $start -or $k -gt ($start + 14)) { continue }
      if ([math]::Abs($peaks[$i] - ($bestA + $bestB * $k)) -gt (0.30 * $bestB)) { continue }
      $ks2.Add($k); $ps2.Add($peaks[$i])
    }
    if ($ks2.Count -ge 4) {
      $fit = Invoke-LsqFit $ks2 $ps2
      if ($fit -ne $null) { $bestA = $fit.a; $bestB = $fit.b }
    }
    $shifts++
  }

  # dedupe slots and measure how well observations sit on the final lattice
  $map = @{}
  for ($i = 0; $i -lt $bestKs.Count; $i++) {
    $k = $bestKs[$i]
    if ($k -lt $start -or $k -gt ($start + 14)) { continue }
    $dist = [math]::Abs([double]$bestPs[$i] - ($bestA + $bestB * $k))
    if (-not $map.ContainsKey($k)) { $map[$k] = $dist }
    elseif ([double]$map[$k] -gt $dist) { $map[$k] = $dist }
  }
  $observed = 0; $residSq = 0.0
  foreach ($k in $map.Keys) {
    $observed++
    $residSq += [double]$map[$k] * [double]$map[$k]
  }
  if ($observed -lt 13) { return $null }
  $resid = [math]::Sqrt($residSq / [double][math]::Max(1, $observed))
  return @{ a = $bestA; b = $bestB; start = $start; observed = $observed; resid = $resid }
}

# Ladder wrapper: try peak thresholds from strict to loose until a grid fits.
function Get-GridFromProjection([int[]]$proj, [int]$len, [string]$label) {
  foreach ($frac in @(0.45, 0.32, 0.22)) {
    $peaks = Find-LinePeaks $proj $len $frac
    Write-Log ($label + ' peaks @' + $frac + 'x: ' + $peaks.Count)
    if ($peaks.Count -ge 4) {
      $fit = Select-BestGrid $proj $len $peaks
      if ($fit -ne $null) { return @{ fit = $fit; peaks = $peaks } }
    }
  }
  throw ([System.InvalidOperationException]::new(('no ' + $label + ' grid: fewer than 13 evenly spaced dark lines detected')))
}

# ------------------------------------------------------------------- main --
function Main {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Windows.Forms
  try {
    Add-Type -Namespace Native -Name DpiHelper -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  } catch {
    if ($_.Exception.Message -notmatch 'already exists') { throw }
  }
  [void][Native.DpiHelper]::SetProcessDPIAware()

  # ---- source bitmap: image file or screen region ----
  if ($Image -ne '') {
    if (-not (Test-Path -LiteralPath $Image)) { Fail-Json ('image not found: ' + $Image) }
    $fs = $null
    try {
      $fs = [System.IO.File]::OpenRead($Image)
      $bmp = New-Object System.Drawing.Bitmap($fs)
    } catch {
      Fail-Json ('cannot load image: ' + $_.Exception.Message)
    } finally {
      if ($fs -ne $null) { $fs.Dispose() }
    }
    $rx = 0; $ry = 0; $rw = $bmp.Width; $rh = $bmp.Height
    Write-Log ('mode=image file=' + $Image)
  } elseif ($Region -ne '') {
    Write-Log ('mode=region "' + $Region + '"')
    $parts = $Region -split ','
    if ($parts.Count -ne 4) { Fail-Json '-Region must be "x,y,w,h"' }
    $nums = New-Object 'int[]' 4
    for ($i = 0; $i -lt 4; $i++) {
      $t = $parts[$i].Trim()
      $v = 0
      if (-not [int]::TryParse($t, [ref]$v)) { Fail-Json ('-Region has a non-integer part: "' + $t + '"') }
      $nums[$i] = $v
    }
    if ($nums[2] -le 0 -or $nums[3] -le 0) { Fail-Json '-Region w and h must be positive' }
    # clamp to the virtual screen; out-of-screen parts would capture garbage
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $cx = [math]::Max($nums[0], $vs.Left)
    $cy = [math]::Max($nums[1], $vs.Top)
    $cx = [math]::Min($cx, $vs.Right - 1)
    $cy = [math]::Min($cy, $vs.Bottom - 1)
    $cw = [math]::Min($nums[0] + $nums[2], $vs.Right) - $cx
    $ch = [math]::Min($nums[1] + $nums[3], $vs.Bottom) - $cy
    if ($cw -ne $nums[2] -or $ch -ne $nums[3]) {
      Write-Log ('region clamped to virtual screen: ' + $cx + ',' + $cy + ',' + $cw + ',' + $ch)
    }
    if ($cw -lt 120 -or $ch -lt 120) {
      Fail-Json ('region too small for a 15x15 board after clamping: ' + $cw + 'x' + $ch)
    }
    try {
      $bmp = New-Object System.Drawing.Bitmap($cw, $ch)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($cx, $cy, 0, 0, (New-Object System.Drawing.Size($cw, $ch)))
      $g.Dispose()
    } catch {
      Fail-Json ('screen capture failed: ' + $_.Exception.Message)
    }
    # debug copy for troubleshooting; the path is reported on stderr
    # (no hardcoded machine paths here — release audit scans this file)
    $debugDir = if ($env:BOARD_SCAN_DEBUG_DIR) { $env:BOARD_SCAN_DEBUG_DIR } else { Join-Path $env:TEMP 'board-scan-debug' }
    try {
      if (-not (Test-Path -LiteralPath $debugDir)) {
        New-Item -ItemType Directory -Path $debugDir -Force -ErrorAction Stop | Out-Null
      }
      $debugPath = Join-Path $debugDir 'board-scan-last.png'
      $bmp.Save($debugPath, [System.Drawing.Imaging.ImageFormat]::Png)
      Write-Log ('debug screenshot: ' + $debugPath)
    } catch {
      Write-Log ('debug screenshot save failed: ' + $_.Exception.Message)
    }
    $rx = $cx; $ry = $cy; $rw = $cw; $rh = $ch
  } else {
    Fail-Json 'provide either -Region "x,y,w,h" or -Image "path"'
  }

  $imgW = $bmp.Width; $imgH = $bmp.Height
  Write-Log ('analyzing ' + $imgW + 'x' + $imgH)
  if ($imgW -lt 120 -or $imgH -lt 120) {
    Fail-Json ('image too small for a 15x15 board: ' + $imgW + 'x' + $imgH + ' (min 120x120)')
  }
  if (($imgW * $imgH) -gt 12000000) {
    Fail-Json ('image too large: ' + $imgW + 'x' + $imgH + ' - pass a cropped board rectangle')
  }

  # ---- grayscale + histogram (24-bit luminance, single pass) ----
  $rect = New-Object System.Drawing.Rectangle(0, 0, $imgW, $imgH)
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $stride = $data.Stride
  $pix = New-Object 'byte[]' ($stride * $imgH)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $pix, 0, $pix.Length)
  $bmp.UnlockBits($data)

  $gray = New-Object 'byte[]' ($imgW * $imgH)
  $hist = New-Object 'int[]' 256
  for ($y = 0; $y -lt $imgH; $y++) {
    $rowOff = $y * $stride
    $gOff = $y * $imgW
    for ($x = 0; $x -lt $imgW; $x++) {
      $o = $rowOff + $x * 4
      # 32bppArgb layout is B,G,R,A; Rec.601 weights scaled by 1/256
      $lum = ($pix[$o] * 28 + $pix[$o + 1] * 151 + $pix[$o + 2] * 77) -shr 8
      $gray[$gOff + $x] = $lum
      $hist[$lum]++
    }
  }
  Write-Log ('grayscale+histogram ' + $sw.ElapsedMilliseconds + 'ms')

  $total = $imgW * $imgH
  $bg = Get-Percentile $hist $total 0.5
  $p1 = Get-Percentile $hist $total 0.01
  $p99 = Get-Percentile $hist $total 0.99
  $otsu = Get-OtsuThreshold $hist $total
  if ($otsu -lt 0 -or (($bg - $otsu) -lt 12)) {
    Fail-Json ('no grid contrast: background=' + $bg + ', otsu=' + $otsu + ' (grid lines must be darker than the board)')
  }
  $tLine = [math]::Min([double]$otsu, [double]($bg - 12))
  $tDark = [math]::Min(90.0, [math]::Max(25.0, 0.30 * ($bg - $p1)))
  $tLight = [math]::Min(70.0, [math]::Max(20.0, 0.30 * ($p99 - $bg)))
  Write-Log ('bg=' + $bg + ' p1=' + $p1 + ' p99=' + $p99 + ' otsu=' + $otsu + ' tLine=' + $tLine + ' tDark=' + [math]::Round($tDark, 1) + ' tLight=' + [math]::Round($tLight, 1))

  # ---- dark-pixel projections ----
  $rowProj = New-Object 'int[]' $imgH
  $colProj = New-Object 'int[]' $imgW
  for ($y = 0; $y -lt $imgH; $y++) {
    $gOff = $y * $imgW
    for ($x = 0; $x -lt $imgW; $x++) {
      if ($gray[$gOff + $x] -lt $tLine) {
        $rowProj[$y]++
        $colProj[$x]++
      }
    }
  }
  Write-Log ('projections ' + $sw.ElapsedMilliseconds + 'ms')

  # ---- grid fit (vertical lines -> x positions, horizontal lines -> y) ----
  $gridX = Get-GridFromProjection $colProj $imgW 'vertical'
  $gridY = Get-GridFromProjection $rowProj $imgH 'horizontal'
  $fitX = $gridX.fit; $fitY = $gridY.fit
  $cellX = $fitX.b; $cellY = $fitY.b
  Write-Log ('vertical: cell=' + [math]::Round($cellX, 2) + ' observed=' + $fitX.observed + ' resid=' + [math]::Round($fitX.resid, 2) + ' start=' + $fitX.start)
  Write-Log ('horizontal: cell=' + [math]::Round($cellY, 2) + ' observed=' + $fitY.observed + ' resid=' + [math]::Round($fitY.resid, 2) + ' start=' + $fitY.start)
  if ([math]::Abs($cellX - $cellY) -gt (0.12 * [math]::Max($cellX, $cellY))) {
    Fail-Json ('grid is not square: cellX=' + [math]::Round($cellX, 2) + ' cellY=' + [math]::Round($cellY, 2))
  }

  $xLines = New-Object 'double[]' 15
  $yLines = New-Object 'double[]' 15
  for ($k = 0; $k -lt 15; $k++) {
    $xLines[$k] = $fitX.a + $fitX.b * $k
    $yLines[$k] = $fitY.a + $fitY.b * $k
  }
  $originX = [int][math]::Round($xLines[0])
  $originY = [int][math]::Round($yLines[0])
  $cellAvg = ($cellX + $cellY) / 2.0

  # ---- classify every intersection ----
  $r = [int][math]::Round(0.40 * $cellAvg)
  if ($r -lt 3) { $r = 3 }
  $r2 = [double]$r * [double]$r
  $board = New-Object 'object[]' 15
  $wSum = 0.0; $wCnt = 0.0
  $nBlack = 0; $nWhite = 0
  for ($j = 0; $j -lt 15; $j++) {
    $rowArr = New-Object 'int[]' 15
    $cy = [int][math]::Round($yLines[$j])
    for ($i = 0; $i -lt 15; $i++) {
      $cx = [int][math]::Round($xLines[$i])
      $lums = New-Object 'System.Collections.Generic.List[double]'
      $sum = 0.0; $sumSq = 0.0
      for ($dy = -$r; $dy -le $r; $dy++) {
        $yy = $cy + $dy
        if ($yy -lt 0) { $yy = 0 } elseif ($yy -ge $imgH) { $yy = $imgH - 1 }
        $dxm = [math]::Sqrt($r2 - [double]($dy * $dy))
        $x0 = [int][math]::Ceiling([double]$cx - $dxm)
        $x1 = [int][math]::Floor([double]$cx + $dxm)
        if ($x0 -lt 0) { $x0 = 0 }
        if ($x1 -ge $imgW) { $x1 = $imgW - 1 }
        $base = $yy * $imgW
        for ($xx = $x0; $xx -le $x1; $xx++) {
          $xc = $xx
          if ($xc -lt 0) { $xc = 0 } elseif ($xc -ge $imgW) { $xc = $imgW - 1 }
          $v = [double]$gray[$base + $xc]
          $lums.Add($v); $sum += $v; $sumSq += $v * $v
        }
      }
      $cnt = [double]$lums.Count
      if ($cnt -lt 5) { Fail-Json ('cell window collapsed at col=' + $i + ' row=' + $j) }
      $mean = $sum / $cnt
      $var = $sumSq / $cnt - $mean * $mean
      if ($var -lt 0.0) { $var = 0.0 }
      $std = [math]::Sqrt($var)
      $med = Get-Median $lums

      $d = $med - $bg
      $ad = [math]::Abs($d)
      $rough = $std / [math]::Max(12.0, $ad)
      $state = 0
      $conf = 0.0
      if (($d -le -$tDark) -and ($rough -lt 0.90)) {
        # clearly darker than the board AND uniform -> black stone
        $state = 1
        $conf = (0.55 + 0.45 * [math]::Min(1.0, ($ad - $tDark) / (2.0 * $tDark))) * (1.0 - 0.5 * [math]::Min(1.0, $rough))
      } elseif (($d -ge $tLight) -and ($rough -lt 0.90)) {
        # clearly lighter than the board AND uniform -> white stone
        $state = 2
        $conf = (0.55 + 0.45 * [math]::Min(1.0, ($ad - $tLight) / (2.0 * $tLight))) * (1.0 - 0.5 * [math]::Min(1.0, $rough))
      } else {
        # empty: confidence grows with distance from both decision boundaries
        $distIn = [math]::Min($d + $tDark, $tLight - $d)
        $conf = Clamp01 ($distIn / (0.6 * [math]::Min($tDark, $tLight)))
      }
      $rowArr[$i] = $state
      if ($state -eq 0) { $wgt = 1.0 } else {
        $wgt = 3.0
        if ($state -eq 1) { $nBlack++ } else { $nWhite++ }
      }
      $wSum += $wgt * $conf; $wCnt += $wgt
    }
    $board[$j] = $rowArr
  }
  $classifyScore = $wSum / [math]::Max(1.0, $wCnt)

  # ---- confidence: honest composite, never padded ----
  $coverage = [math]::Min($fitX.observed, $fitY.observed) / 15.0
  $resid = [math]::Max($fitX.resid, $fitY.resid)
  $regularity = Clamp01 (1.0 - $resid / (0.20 * $cellAvg))
  $ratioScore = Clamp01 (1.0 - ([math]::Abs($cellX - $cellY) / (0.10 * [math]::Max($cellX, $cellY))))
  $gridScore = $regularity * (0.5 + 0.5 * $coverage) * $ratioScore
  $confidence = [math]::Round($gridScore * $classifyScore, 3)
  Write-Log ('stones: black=' + $nBlack + ' white=' + $nWhite + ' empty=' + (225 - $nBlack - $nWhite))
  Write-Log ('scores: grid=' + [math]::Round($gridScore, 3) + ' classify=' + [math]::Round($classifyScore, 3) + ' confidence=' + $confidence)
  Write-Log ('total ' + $sw.ElapsedMilliseconds + 'ms')

  # ---- single-line JSON on stdout ----
  $rowsJson = New-Object 'System.Collections.Generic.List[string]'
  for ($j = 0; $j -lt 15; $j++) {
    $rowsJson.Add('[' + ($board[$j] -join ',') + ']')
  }
  $json = '{"ok":true,"n":15,"board":[' + ($rowsJson -join ',') + ']' +
          ',"confidence":' + (FmtNum $confidence 3) +
          ',"region":{"x":' + $rx + ',"y":' + $ry + ',"w":' + $rw + ',"h":' + $rh + '}' +
          ',"origin":{"x":' + $originX + ',"y":' + $originY + '}' +
          ',"cell":' + (FmtNum $cellAvg 2) + '}'
  [Console]::Out.WriteLine($json)
  $bmp.Dispose()
}

try {
  Main
} catch {
  $ex = $_.Exception
  # analysis failures (thrown as InvalidOperationException) are expected
  # outcomes, not bugs; anything else is a genuine unexpected error
  if ($ex -is [System.InvalidOperationException]) { Fail-Json $ex.Message }
  Fail-Json ('unexpected error: ' + $ex.Message)
}
exit 0
