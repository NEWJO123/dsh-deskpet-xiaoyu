/**
 * tools/shot-analyze.mjs —— 量截图里菜单的**实际对比度**（不靠肉眼判断）
 *
 * ## 为什么要有这个
 *   2026-11-10 菜单从 rgba(...,.66) 改到 .90，肉眼看着"好像能看清了"，
 *   但"好像"不算验收。这里直接读像素：
 *     · 菜单底色区域的平均亮度
 *     · 菜单文字的亮度
 *     · 两者差值（对比度）
 *   WCAG 的正文标准是 4.5:1，菜单这种小字至少要到 4.5。
 *
 * ## 用法
 *   node tools/shot-analyze.mjs <png> <x> <y> <w> <h>
 *   矩形用**截图内坐标**（跟 shot-pet.mjs 输出的是同一张图）。
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const [png, xs, ys, ws, hs] = process.argv.slice(2)
if (!png) {
  console.log('用法：node tools/shot-analyze.mjs <png> <x> <y> <w> <h>')
  process.exit(1)
}
const X = Number(xs) || 0, Y = Number(ys) || 0, W = Number(ws) || 0, H = Number(hs) || 0

/* 纯二进制操作，脚本里不含中文，避免 shell 转码 */
const ps = `
Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile('${png.replace(/\\/g, '\\\\')}')
$X = ${X}; $Y = ${Y}; $W = ${W}; $H = ${H}
if ($W -le 0) { $W = $bmp.Width - $X }
if ($H -le 0) { $H = $bmp.Height - $Y }
$sum = 0.0; $n = 0
$minL = 999.0; $maxL = -1.0
$hist = New-Object 'int[]' 32
for ($y = $Y; $y -lt [Math]::Min($Y + $H, $bmp.Height); $y++) {
  for ($x = $X; $x -lt [Math]::Min($X + $W, $bmp.Width); $x++) {
    $c = $bmp.GetPixel($x, $y)
    $l = (0.2126 * $c.R + 0.7152 * $c.G + 0.0722 * $c.B) / 255.0
    $sum += $l; $n++
    if ($l -lt $minL) { $minL = $l }
    if ($l -gt $maxL) { $maxL = $l }
    $b = [Math]::Min(31, [int][Math]::Floor($l * 32))
    $hist[$b]++
  }
}
$mean = if ($n -gt 0) { $sum / $n } else { 0 }
Write-Output ("pixels=" + $n)
Write-Output ("meanL=" + [Math]::Round($mean, 4))
Write-Output ("minL=" + [Math]::Round($minL, 4))
Write-Output ("maxL=" + [Math]::Round($maxL, 4))
Write-Output ("hist=" + ($hist -join ','))
$bmp.Dispose()
`
const tmp = join(root, 'tools', '_analyze.ps1')
writeFileSync(tmp, ps, 'utf8')
try {
  console.log(execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' }).trim())
} catch (e) {
  console.error('analyze failed: ' + (e.stdout || e.message))
} finally {
  try { unlinkSync(tmp) } catch { }
}
