/**
 * tools/pet-stream-offset-test.mjs —— 通用站「官方流时间轴偏移」校准（2026-11-22）
 * ============================================================================
 * 真机实测（腾讯）：官方流里有**广告段**（实测 adRanges 105~136 秒），
 * 浏览器那边广告播不播、播哪段都可能不同 ⇒ 同一部片子两条流的时间轴**差 10 秒**
 * ⇒ 抽出来的帧挂到官方流的时间码上 ⇒ **主人看到的画面是错位的**。
 *
 * 这个测试守什么：
 *   ① 匹配器能在拼图里**找出正确的格子**（用合成图，颜色唯一 ⇒ 答案唯一）
 *   ② 偏移算得对（格时间 - 浏览器时间）
 *   ③ 插件真的接上了校准（通用站 + direct-frames 才校准）
 *   ④ 校不准就不许瞎改时间码（相似度太低 ⇒ 保持原样）
 */
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync } from 'node:fs'
import { matchFrameInSheet } from '../lib/pet-movie-media.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const check = (cond, m) => (cond ? ok(m) : bad(m))

console.log('通用站时间轴偏移校准（弹幕要跟画面严格对齐）\n')

const dir = join(tmpdir(), 'dsh-offset-test')
mkdirSync(dir, { recursive: true })

/** 纯色图（用来测「没有信息量 ⇒ 拒绝校准」）。 */
function solid(r, g, b, w = 320, h = 180) {
  const buf = Buffer.alloc(w * h * 3)
  for (let i = 0; i < w * h; i++) { buf[i * 3] = r; buf[i * 3 + 1] = g; buf[i * 3 + 2] = b }
  return buf
}

/** 生成一张有结构的图案（条纹 + 亮度梯度 + 色调）。
 *  ⚠️ 不能用纯色：纯色缩成 16×9 后每格一模一样 ⇒ 没有区分度
 *     （实测：不相关的纯色图相似度 0.9999 ⇒ 会校准到错误的格子）。 */
function pattern(idx, w = 320, h = 180) {
  const buf = Buffer.alloc(w * h * 3)
  const period = 3 + (idx % 11)
  const tilt = idx % 7
  const bright = 40 + (idx % 5) * 45
  /* 黄金角色相：每一格的色调都不同 ⇒ 缩放之后仍然认得出来。
   * ⚠️ 不能只用几种色循环（实测：同色不同亮度的两格缩放后几乎一样 ⇒ 认错格子）。 */
  const hue = (idx * 137.508) % 360
  const hueR = Math.round(127 + 120 * Math.sin(hue * Math.PI / 180))
  const hueG = Math.round(127 + 120 * Math.sin((hue + 120) * Math.PI / 180))
  const hueB = Math.round(127 + 120 * Math.sin((hue + 240) * Math.PI / 180))
  /* 每格再放一个**位置随 idx 变**的亮块 ⇒ 缩放后空间分布也不同
   *（只靠色调不够：同一行的相邻格色调可能很接近）。 */
  const bx = (idx * 37) % (w - 60)
  const by = (idx * 53) % (h - 50)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const on = (Math.floor((x + y * tilt) / period) % 2) ? 1 : 0
      let v = on ? bright : 255 - bright
      if (x >= bx && x < bx + 60 && y >= by && y < by + 50) v = 255
      const i = (y * w + x) * 3
      buf[i] = Math.max(0, Math.min(255, (hueR * v) / 255))
      buf[i + 1] = Math.max(0, Math.min(255, (hueG * v) / 255))
      buf[i + 2] = Math.max(0, Math.min(255, (hueB * v) / 255))
    }
  }
  return buf
}
/** 把若干格**按网格摆**成一张大图（不是首尾相接！）。 */
function buildSheet(cells, cols, rows, cw, ch) {
  const W = cols * cw, H = rows * ch
  const out = Buffer.alloc(W * H * 3)
  for (let i = 0; i < cells.length; i++) {
    const r = Math.floor(i / cols), c = i % cols
    const src = cells[i]
    for (let y = 0; y < ch; y++) {
      const s = (y * cw) * 3
      const d = ((r * ch + y) * W + c * cw) * 3
      src.copy(out, d, s, s + cw * 3)
    }
  }
  return out
}

async function toPng(rgb, w = 320, h = 180) {
  const out = join(dir, `c-${Math.random().toString(36).slice(2, 8)}.png`)
  await new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-i', 'pipe:0', out])
    const chunks = []
    p.stdin.on('error', () => { })
    p.stdin.end(rgb)
    p.stderr.on('data', () => { })
    p.on('close', (c) => (c === 0 ? resolve(out) : reject(new Error('ffmpeg failed'))))
  })
  return out
}

/* ① 拼图里找出正确格子 */
{
  const cols = 5, rows = 5, cw = 320, ch = 180
  const target = 17
  const probeRgb = pattern(target)
  const sheetRgb = buildSheet(Array.from({ length: cols * rows }, (_, i) => pattern(i)), cols, rows, cw, ch)
  const sheetPng = await toPng(sheetRgb, cols * cw, rows * ch)
  const probePng = await toPng(probeRgb)
  const m = await matchFrameInSheet({
    sheetBytes: readFileSync(sheetPng),
    probeBytes: readFileSync(probePng),
    cols, rows, cellWidth: cw, cellHeight: ch,
  })
  check(m.ok === true, '匹配器跑通了')
  check(m.index === target, `找出正确的格子（拿到 ${m?.index}，应是 ${target}）`)
  check(Number(m.score) > 0.9, `相似度够高（${m?.score}）`)
}

/* ② 纯色/黑屏 ⇒ 没有信息量 ⇒ 明确失败（插件据此拒绝校准） */
{
  const cols = 5, rows = 5, cw = 320, ch = 180
  const sheetRgb = buildSheet(Array.from({ length: cols * rows }, (_, i) => pattern(i)), cols, rows, cw, ch)
  const sheetPng = await toPng(sheetRgb, cols * cw, rows * ch)
  const probePng = await toPng(solid(128, 128, 128))
  const m = await matchFrameInSheet({
    sheetBytes: readFileSync(sheetPng),
    probeBytes: readFileSync(probePng),
    cols, rows, cellWidth: cw, cellHeight: ch,
  })
  check(m.ok === false && /no-detail/.test(String(m.error || '')),
    `纯色探针 ⇒ 明确失败不乱校准（${m?.error || m?.ok}）`)
}

/* ③ 插件接线 */
{
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/calibrateStreamOffset/.test(src), '插件有「校准官方流时间轴」这一步')
  check(/matchFrameInSheet/.test(src), '用了拼图匹配器')
  check(/streamTimeOffsetSec/.test(src), '偏移量记进索引（能查、能复查）')
  check(/Math\.abs\(cal\.offsetSec\) >= 0\.5/.test(src), '偏移太小就不动时间码（不折腾）')
  check(/Number\(m\.score\) < 0\.82/.test(src), '相似度太低就不校准（宁可偏移已知，也不瞎猜）')
  check(/margin < 0\.02/.test(src), '第一名和第二名分不出来就不校准（暗画面会互认）')
  check(/matched-into-ad-range/.test(src), '匹配到广告段就不采信')
  check(/browserSec < 15/.test(src), '刚打开（进度 0、画面还在加载）时不校准')
  check(/Math\.abs\(offset\) > 120/.test(src), '偏移大得离谱就当是认错格子了（不采信）')
  check(/only for generic/.test(src) || /mode === 'generic' && fetched\.length/.test(src), '只对通用站的官方流校准')
}

/* ④ 校准后时间码要平移，而且 **samples 也要一起平移** */
{
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/cellTimes = cellTimes\.map/.test(src) || /const shifted = cellTimes\.map/.test(src), '校准后所有时间码平移同一个偏移')
  check(/sheet\.times = shifted/.test(src), '平移写回 sheet.times（samples/segments/cells 必须用同一套时间码）')
}

/* ⑤ 🔴🔴 2026-11-22 真机实测（腾讯/爱奇艺/盗版站，通用）：
 *   站点自带弹幕**关不掉**（腾讯控制栏是 WASM/canvas，不渲染 ⇒ 没有可点的开关）
 *   ⇒ 抓帧/拼图里**一定**拍进别人发的弹幕
 *   ⇒ 模型以前把那些**别人说的话**当画面内容来描述 ⇒ 事实带上了别人的话
 *   ⇒ 弹幕跟视频对不上。
 *   ⇒ 提示词必须明确：飘过去的短句是别的观众发的，不是画面内容。 */
{
  const t2 = readFileSync(new URL('../lib/pet-movie-t2.mjs', import.meta.url), 'utf8')
  check(/别的观众发的弹幕/.test(t2), 'T2 告诉模型「别人发的弹幕不是画面内容」')
  check(/不要复述/.test(t2), 'T2 明确不许复述别人的弹幕')
  const lb = readFileSync(new URL('../lib/pet-movie-label.mjs', import.meta.url), 'utf8')
  check(/别的观众发的弹幕/.test(lb), '预标注也告诉模型「飘过去的短句不是画面里的字」')
  check(/不要把它们写进 note/.test(lb), '预标注不许把别人的弹幕写进事实')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 通用站的时间轴还会错位。'); process.exit(1) }
console.log('✓ 通用站的时间轴能校准到主人的浏览器上')
