/**
 * tools/pet-danmaku-fit-test.mjs —— 弹幕屏幕适配矩阵（纯几何，不启浏览器）
 *
 * 守：
 *   ① 字号随视口缩放，夹在 16~34（全屏）/ 16~30（局域）
 *   ② 任何文字经过 fitText 后，宽度不超过安全区
 *   ③ 超长文字：滚动拆成多条单行；固定形态最多 maxLines 行，overflow 可观测
 *   ④ 轨道数 = 可用高度 / 行高，夹在 6~48
 *   ⑤ 32×32 兜底视口不崩（B2 隐藏 WebView 曾经把 innerWidth 当真实屏幕）
 *
 * 用法：node tools/pet-danmaku-fit-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const src = readFileSync(join(root, 'tools', 'pet-page', 'danmaku-fit.js'), 'utf8')
const ctx = vm.createContext({ console })
vm.runInContext(src, ctx)
const F = ctx.DanmakuFit

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => cond ? ok(m) : bad(m)

console.log('弹幕屏幕适配矩阵\n')

const SCREENS = [
  ['1920x1080', 1920, 1080],
  ['1366x768', 1366, 768],
  ['1280x720', 1280, 720],
  ['1024x600', 1024, 600],
  ['800x600', 800, 600],
  ['2560x1440', 2560, 1440],
  ['3840x2160', 3840, 2160],
  ['竖屏1080x1920', 1080, 1920],
  ['超宽3440x1440', 3440, 1440],
  ['本机1325x878', 1325, 878],
]
const LONG = '这是一条特别特别长的弹幕内容用来模拟真实观众发了一大段话而且完全停不下来一直说一直说'

console.log('1. 字号缩放与安全区')
for (const [name, vw, vh] of SCREENS) {
  const fs = F.fontSizeFor(vw, vh)
  is(fs >= 16 && fs <= 34, `${name}: 字号 ${fs}px 在 16~34`)
  const inset = F.safeInsets(vw, vh, fs)
  const fit = F.fitText(LONG, { vw, vh, form: 'top', maxLines: 3 })
  is(fit.fontSize >= 16 && fit.fontSize <= 34, `${name}: fit 字号 ${fit.fontSize}px 合法`)
  is(fit.width <= fit.maxWidth, `${name}: 文字宽 ${fit.width} ≤ 安全宽 ${fit.maxWidth}`)
  is(fit.maxWidth <= inset.width, `${name}: 安全宽没有超过视口安全区`)
  is(fit.lines.length <= 3, `${name}: 固定形态最多 3 行`)
  is(fit.height <= vh, `${name}: 文字块高 ${fit.height} ≤ 视口高`)
}

console.log('\n2. 超长滚动弹幕必须拆成单行，不能横着出屏')
for (const [name, vw, vh] of SCREENS) {
  const fit = F.fitText(LONG, { vw, vh, form: 'scroll', maxLines: 1 })
  is(fit.parts.length >= 1, `${name}: 拆出 ${fit.parts.length} 段`)
  is(fit.parts.every((p) => F.measureText(p, fit.fontSize) <= fit.maxWidth),
    `${name}: 每一段都 ≤ ${fit.maxWidth}px`)
  is(fit.height <= vh, `${name}: 滚动单行高度 ${fit.height} ≤ 视口高`)
}

console.log('\n3. 轨道数')
for (const [name, vw, vh] of SCREENS) {
  const fs = F.fontSizeFor(vw, vh)
  const n = F.laneCountFor(vh, fs)
  is(n >= 6 && n <= 48, `${name}: ${n} 条轨道（6~48）`)
  const laneH = vh / n
  is(laneH >= fs * 1.35, `${name}: 行高 ${laneH.toFixed(1)} ≥ 字号行高 ${(fs * 1.35).toFixed(1)}`)
}

console.log('\n4. 32×32 兜底 / 极端小视口')
{
  const fs = F.fontSizeFor(32, 32)
  is(fs === 16, '32×32 字号夹到 16px')
  const fit = F.fitText(LONG, { vw: 32, vh: 32, form: 'top', maxLines: 3 })
  is(fit.maxWidth >= 16, '32×32 仍然给出正的安全宽度（不返回 0）')
  is(Number.isFinite(fit.width) && fit.width > 0, '32×32 宽度是有限正数（不崩）')
  const tiny = F.fitText('短句', { vw: 120, vh: 40, form: 'pop', maxLines: 2 })
  is(tiny.fontSize >= 16, '120×40 视口字号仍有 16px 下限')
}

console.log('\n5. 局域窗口参数')
{
  for (const [name, vw, vh] of [['520x406', 520, 406], ['520x720', 520, 720], ['800x600', 800, 600], ['360x200', 360, 200]]) {
    const fs = F.fontSizeFor(vw, vh, { baseFont: 22, baseW: 520, baseH: 720, minFont: 16, maxFont: 30 })
    is(fs >= 16 && fs <= 30, `${name}: 局域字号 ${fs}px 在 16~30`)
    const fit = F.fitText(LONG, { vw, vh, form: 'top', maxLines: 3, baseFont: 22, baseW: 520, baseH: 720, minFont: 16, maxFont: 30 })
    is(fit.width <= fit.maxWidth, `${name}: 文字宽 ${fit.width} ≤ ${fit.maxWidth}`)
  }
}

console.log('\n6. 公式单调性')
{
  const a = F.fontSizeFor(1280, 720)
  const b = F.fontSizeFor(1920, 1080)
  const c = F.fontSizeFor(3840, 2160)
  is(a <= b && b <= c, `字号随屏幕变大：${a} → ${b} → ${c}`)
  const d = F.fontSizeFor(520, 406, { baseFont: 22, baseW: 520, baseH: 720, minFont: 16, maxFont: 30 })
  const e = F.fontSizeFor(800, 600, { baseFont: 22, baseW: 520, baseH: 720, minFont: 16, maxFont: 30 })
  is(d <= e, `局域字号随窗口变大：${d} → ${e}`)
}

console.log('\n7. 三端接线（页面/局域/宿主）')
{
  const html = readFileSync(join(root, 'tools', 'pet-page', 'danmaku.html'), 'utf8')
  const pet = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  const index = readFileSync(join(root, 'tools', 'pet-page', 'index.html'), 'utf8')
  const host = readFileSync(join(root, 'tools', 'pet-host', 'PetHost.cs'), 'utf8')
  const b2 = readFileSync(join(root, 'tools', 'pet-host', 'DanmakuOverlayB2.cs'), 'utf8')
  is(/danmaku-fit\.js/.test(html) && /window\.__dmScreen/.test(html), '全屏页加载 danmaku-fit.js 并接收 dm:screen')
  is(/fitText\(/.test(html) && /dmViewport\(/.test(html), '全屏页所有排版走 fitText/真实视口')
  is(/danmaku-fit\.js/.test(index), '局域页加载 danmaku-fit.js')
  is(/DanmakuFit\.fitText/.test(pet) && /ensureDmLanes/.test(pet), '局域页字号/宽度/轨道接入统一公式')
  is(/static void PushDanmakuScreen/.test(host) && /DanmakuFit\.MaxTextWidth/.test(host), '宿主推真实屏幕并限制文字宽度')
  is(/public static class DanmakuFit/.test(b2) && /BaseFont = 25/.test(b2), 'C# 公式与 JS 基准一致')
  is(/new long\[48\]/.test(host), '原生轨道占用表支持 48 条上限')
  /* 2026-11-25 主人：「换的第二行没有居中」——B2 整块居中还不够，
     多行文字在 bitmap 内部也必须按行居中，否则短的第二行会贴左边。 */
  is(/StringAlignment\.Center/.test(b2) && /StringFormatFlags\.NoWrap/.test(b2),
    'B2 多行文字按行居中（StringAlignment.Center）')
  /* DPI/窗口尺寸变化（双屏拖动）要能重新算缓冲区和安全宽度。 */
  is(/public static void UpdateScreen\(int width, int height, double pxPerDip\)/.test(b2), 'B2 支持 UpdateScreen（DPI/窗口尺寸变化）')
  is(/DanmakuOverlayB2\.UpdateScreen\(pw, ph, k\)/.test(host), '宿主把真实工作区/DPI 传给 B2 的 UpdateScreen')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 屏幕适配公式没兜住。')
  process.exit(1)
}
console.log('弹幕屏幕适配矩阵全过 ✅')
