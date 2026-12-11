/**
 * tools/pet-danmaku-visible-test.mjs —— 弹幕"在飞"却飞出了屏幕（主人：「聊着聊着弹幕没了」）
 * ============================================================================
 * 主人原话：「聊着聊着弹幕怎么没了」
 *
 * ## 真因（实测，7/7 证实）
 *   开场铺弹幕时起点是：
 *       startX = window.innerWidth - Math.random() * window.innerWidth * 0.6
 *   ⇒ 起点已经在**屏幕内**（40%~100% 宽度处），
 *     而动画距离 dist = innerWidth + elW + 40 是按"从最右边飞出去"算的。
 *   ⇒ 实际只飞了 0~0.6 屏宽就出界了，
 *     可轨道记账 laneFreeAt 按**完整 dur**（7~11 秒）算 ⇒ 轨道白占 7~11 秒。
 *   ⇒ 7 条轨道全被"早就飞走了的弹幕"占着 ⇒ 新的挤不进来
 *   ⇒ 屏幕上看着就是"弹幕没了"（其实它们早飞到屏幕左边外了）。
 *
 *   实测证据（修之前）：
 *       innerWidth=441 flying=7
 *         left=-130 w=90  untilIn=3456ms ★已出界但还占着轨道
 *         ... 7 条**全部**已出界
 *       出界但占轨道的 = 7/7
 *
 * ## 这个测试守什么
 *   ① 开场弹幕的起点在**屏幕右边缘**（不能在屏幕内）
 *   ② 轨道记账按**真实飞行时间**算（不是理论时长）
 *   ③ 已经出界的弹幕要**立刻回收**（别占 DOM）
 *   ④ 统计要能区分"没到期"和"**还在屏上**"（原来混在一起，骗人）
 *
 * 用法：node tools/pet-danmaku-visible-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

const petjs = strip(readIf(join(root, 'tools', 'pet-page', 'pet.js')))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('弹幕会不会飞出场外还占着轨道（主人：「弹幕怎么没了」）\n')

/* ① 真实弹幕默认从屏幕右边缘入场；不再有预设开场铺弹幕 */
{
  /* ⭐ 2026-11-10 主人「我不喜欢预设」：resetDanmakuPhrases 不再铺罐头开场弹幕，
     所以原来那条 `dmQueue.push({ text: t, startX: ... })` 入口已经删掉。
     真正要守的是：**真实台词**（她的话/联动）默认从屏幕右边缘入场。 */
  if (!/dmQueue\.push\(\{\s*text:\s*t,\s*startX:/.test(petjs)) {
    ok('不再有"开场铺预设弹幕"的 startX 入口（预设已删）')
  } else {
    bad('还有开场铺预设弹幕的入口')
  }
  if (/item\.startX !== undefined \? item\.startX : Math\.round\(box\.right\)|item\.startX !== undefined \? item\.startX : box\.right/.test(petjs)) {
    ok('真实弹幕默认从**局域框右边缘**入场（走完整程，不会早早出界）')
  } else {
    bad('真实弹幕的默认入场点不是局域框右边缘')
  }
  if (/function danmakuBox\(\)/.test(petjs) && /--bubble-band/.test(petjs) && /--foot-gap/.test(petjs) && /canvasTop/.test(petjs) && /canvasBottom/.test(petjs)) {
    ok('局域弹幕空间按气泡带 + 画布整块计算（不是只围画布）')
  } else {
    bad('局域弹幕空间还是只按画布/整窗口算，没吃到气泡带')
  }
  if (/DM_LANES\s*=\s*9/.test(petjs)) {
    ok('局域弹幕轨道按整块区域扩到 9 条')
  } else {
    bad('局域弹幕轨道还是旧数量，没跟上区域高度')
  }
  if (/function dmTextWidth\(/.test(petjs) && /window\.DanmakuFit\.fitText|DanmakuFit\.fitText/.test(petjs) && /dmFitOpts/.test(petjs)) {
    ok('字号/宽度/换行走统一 fitText（长句不会超出局域框）')
  } else {
    bad('字号还是固定 17–30px，长句会超出局域框')
  }
}

/* ② 轨道记账按真实飞行时间 */
{
  if (/realDur/.test(petjs) && /needPx/.test(petjs)) {
    ok('轨道记账按**真实飞行时间**算（按起点+宽度推算它什么时候出界）')
  } else {
    bad('轨道还是按理论时长记账 ⇒ 已出界的弹幕还占着轨道 7~11 秒')
  }
  if (/el\.__until\s*=\s*now\s*\+\s*realDur/.test(petjs)) {
    ok('__until 用的是 realDur')
  } else {
    bad('__until 没改成 realDur')
  }
}

/* ③ 出界即回收 */
{
  if (/el\.__gone/.test(petjs)) ok('记了"出界时刻"（__gone）')
  else bad('没记出界时刻 ⇒ 已出界的弹幕一直占着 DOM')
  if (/__gone\s*\)[\s\S]{0,400}display\s*=\s*'none'/.test(petjs) || /__gone[\s\S]{0,300}el\.style\.display = 'none'/.test(petjs)) {
    ok('泵里会把已出界的弹幕收起来')
  } else {
    bad('没有回收已出界的弹幕')
  }
}

/* ④ 统计口径 */
{
  if (/onScreen/.test(petjs)) ok('统计分了两个口径：flying（没到期）/ onScreen（还在屏上）')
  else bad('统计只有一个口径 ⇒ "flying=7" 实际可能一条都看不见')
  if (/r\.right > box\.left && r\.left < box\.right/.test(petjs)) {
    ok('onScreen 是按**局域框里的实际位置**算的（出界的不算）')
  } else {
    bad('onScreen 没按局域框位置算')
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 弹幕还会"飞没了"。'); process.exit(1) }
console.log('✓ 弹幕会在屏上好好飘着')
