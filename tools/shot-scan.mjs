/**
 * tools/shot-scan.mjs —— 扫描整张截图，报"暗色区域"（菜单/气泡）的分布
 *
 * 用途：验收时确认"菜单够不够实"。
 *   分层透明窗截出来的图里，桌面/DSH 页面是亮的，菜单/气泡是暗的。
 *   如果菜单太透（旧的 .66），它的像素亮度会接近背后的页面（亮的）；
 *   够实（.90）时整块都会是暗的。
 *
 * 用法：node tools/shot-scan.mjs <png>
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const png = process.argv[2]
if (!png) { console.log('用法：node tools/shot-scan.mjs <png>'); process.exit(1) }

const ps = `
Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile('${png.replace(/\\/g, '\\\\')}')
$W = $bmp.Width; $H = $bmp.Height
# 按 20x20 的块统计平均亮度，输出"暗块"的坐标范围
$cols = [int][Math]::Floor($W / 20); $rows = [int][Math]::Floor($H / 20)
$dark = @()
$darkCount = 0
for ($ry = 0; $ry -lt $rows; $ry++) {
  for ($rx = 0; $rx -lt $cols; $rx++) {
    $s = 0.0; $n = 0
    for ($y = $ry*20; $y -lt ($ry+1)*20; $y++) {
      for ($x = $rx*20; $x -lt ($rx+1)*20; $x++) {
        $c = $bmp.GetPixel($x, $y)
        $s += (0.2126 * $c.R + 0.7152 * $c.G + 0.0722 * $c.B) / 255.0
        $n++
      }
    }
    $m = $s / $n
    if ($m -lt 0.45) { $darkCount++ }
  }
}
Write-Output ("size=" + $W + "x" + $H)
Write-Output ("blocks=" + ($cols*$rows) + " darkBlocks=" + $darkCount)
# 再报整张图的亮度分布
$sum = 0.0; $n2 = 0; $lo = 0; $hi = 0
for ($y = 0; $y -lt $H; $y += 3) {
  for ($x = 0; $x -lt $W; $x += 3) {
    $c = $bmp.GetPixel($x, $y)
    $l = (0.2126 * $c.R + 0.7152 * $c.G + 0.0722 * $c.B) / 255.0
    $sum += $l; $n2++
    if ($l -lt 0.2) { $lo++ }
    if ($l -gt 0.8) { $hi++ }
  }
}
Write-Output ("sampled=" + $n2)
Write-Output ("meanL=" + [Math]::Round($sum / $n2, 4))
Write-Output ("darkPct=" + [Math]::Round(100.0 * $lo / $n2, 1))
Write-Output ("brightPct=" + [Math]::Round(100.0 * $hi / $n2, 1))
$bmp.Dispose()
`
const tmp = join(root, 'tools', '_scan.ps1')
writeFileSync(tmp, ps, 'utf8')
try {
  console.log(execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' }).trim())
} catch (e) {
  console.error('scan failed: ' + (e.stdout || e.message))
} finally {
  try { unlinkSync(tmp) } catch { }
}
