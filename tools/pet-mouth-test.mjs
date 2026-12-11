/**
 * tools/pet-mouth-test.mjs —— 嘴型是不是真的跟着字走（离线，假 DOM）
 * ============================================================================
 * 主人原话：「我跟宠物文本框对话，不仅回复有问题，而且嘴型对不上」
 *
 * ## 为什么要单独测这个
 *   "嘴型对不对"肉眼看很容易被骗（动画本来就在动）。必须**量**：
 *     字在涨的时候，嘴张幅度应该在变；字打完之后，嘴应该回落到 0。
 *
 *   而旧实现是**纯随机张嘴**：
 *     if (talkOn) talkTgt = Math.random() < .25 ? .04 : .25 + Math.random() * .75
 *   ⇒ 文字和嘴各走各的，怎么测都"看起来在动"，但对不上。
 *
 * ## 做法
 *   在假 DOM 里加载 pet.js，然后：
 *     ① 调 sayIt() 让它说话
 *     ② 逐帧推进，记录 (chars, mouth) 对
 *     ③ 断言：字在涨时 mouth 有起伏；打完后 mouth 回 0
 *   ⚠️ 假 DOM 没有真渲染，所以这里量的是 **驱动逻辑**（T.mouthOpen / talkTgt），
 *      不是像素。逻辑对了，真机上才可能对；逻辑不对，真机一定不对。
 *
 * 用法：node tools/pet-mouth-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const src = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('嘴型 × 字幕 同步检查（假 DOM，量驱动逻辑）\n')

/* ── 假 DOM（和 pet-page-check 同款，够用即可）── */
const glStub = new Proxy({}, {
  get: (t, k) => {
    if (k === 'canvas') return { width: 1024, height: 1024 }
    if (k === 'getParameter') return () => 1024
    if (k === 'getShaderParameter' || k === 'getProgramParameter') return () => true
    if (/^create/.test(String(k))) return () => ({})
    if (k === 'getUniformLocation') return () => ({})
    if (k === 'getAttribLocation') return () => 0
    if (k === 'checkFramebufferStatus') return () => 36053
    if (k === 'getError') return () => 0
    return () => undefined
  },
})
const mkEl = (tag = 'div') => ({
  tagName: String(tag).toUpperCase(),
  style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {}, cssText: '' },
  classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
  dataset: {}, children: [], width: 300, height: 150,
  textContent: '', innerHTML: '',
  appendChild(c) { this.children.push(c); return c },
  removeChild() {}, remove() {}, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
  addEventListener() {}, removeEventListener() {},
  getBoundingClientRect: () => ({ x: 0, y: 0, width: 240, height: 240, top: 0, left: 0, right: 240, bottom: 240 }),
  getContext: () => glStub, querySelector: () => mkEl(), querySelectorAll: () => [],
  focus() {}, blur() {}, click() {}, scrollIntoView() {},
  offsetWidth: 240, offsetHeight: 240, clientWidth: 240, clientHeight: 240,
})

/* 可控时钟：把 setTimeout 收集起来手工推进，这样才能"逐帧"看嘴 */
let timerQ = []
let now = 0
const fakeSetTimeout = (fn, ms) => { timerQ.push({ fn, at: now + (ms || 0) }); return timerQ.length }
const advance = (ms) => {
  now += ms
  const due = timerQ.filter((t) => t.at <= now)
  timerQ = timerQ.filter((t) => t.at > now)
  for (const t of due) { try { t.fn() } catch { /* 单个回调失败不影响推进 */ } }
}

const win = {
  innerWidth: 441, innerHeight: 562, devicePixelRatio: 1.8,
  requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
  setTimeout: fakeSetTimeout, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  addEventListener() {}, removeEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => '', fontSize: '12px' }),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  chrome: undefined, postMessage() {}, console,
  fetch: async () => ({ ok: false, status: 0, json: async () => ({}), text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
  AudioContext: class { constructor() { this.destination = {} } createAnalyser() { return { connect() {}, fftSize: 0, getByteTimeDomainData() {} } } close() {} },
  Image: class { constructor() { this.style = {} } addEventListener() {} set src(v) {} },
  URL, Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, Error, RegExp, Map, Set, Symbol,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
  Float32Array, Uint8Array, Uint8ClampedArray, Int32Array, Int16Array, ArrayBuffer,
}
const doc = {
  documentElement: mkEl('html'), body: mkEl('body'), head: mkEl('head'),
  createElement: (t) => mkEl(t), createElementNS: (ns, t) => mkEl(t),
  getElementById: () => mkEl(), querySelector: () => mkEl(), querySelectorAll: () => [],
  addEventListener() {}, removeEventListener() {}, createTextNode: () => mkEl('#text'),
  hidden: false, visibilityState: 'visible',
}
win.document = doc
win.window = win
win.globalThis = win
win.navigator = { userAgent: 'node-selfcheck', language: 'zh-CN', platform: 'Win32' }
win.location = { href: 'http://127.0.0.1:8611/tools/pet-page/index.html?host=webview2', search: '?host=webview2', origin: 'http://127.0.0.1:8611' }

/* ⚠️ 假环境里 initModel 必然失败（没有真 WebGL/PSD），那是预期的 */
const EXPECTED = /模型加载失败|not a function|WebGL|psd|agPsd|RigRenderer|undefined is not/i
process.on('unhandledRejection', (e) => { if (!EXPECTED.test(String(e?.message || e))) { console.error('  ❌ rejection:', e); process.exitCode = 1 } })

let crashed = null
try {
  const run = new Function(
    'window', 'document', 'navigator', 'location', 'console',
    'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'setInterval',
    'clearTimeout', 'clearInterval', 'getComputedStyle', 'localStorage', 'fetch',
    'AudioContext', 'Image', '"use strict";\n' + src,
  )
  run(
    win, doc, win.navigator, win.location, console,
    win.requestAnimationFrame, win.cancelAnimationFrame, fakeSetTimeout, win.setInterval,
    win.clearTimeout, win.clearInterval, win.getComputedStyle, win.localStorage, win.fetch,
    win.AudioContext, win.Image,
  )
} catch (e) { crashed = e }

/* 🔴 让"文件末尾的 async IIFE"有机会跑完再检查探针。
 *    pet.js 结尾是 `(async () => { ... await initModel(...) })()`，
 *    而 initModel 在假环境里必然失败（没有真 WebGL/PSD）。
 *    同步 new Function 返回时，那个 await 还挂着 ⇒ 后面才定义的
 *    __petMouthProbe / __petSay 还没挂上。
 *    ⚠️ 第一次就是没等，直接判"没有 __petSay"，白折腾一轮。
 *    ⚠️ 第二次把 crashed 的判断放在 await 之后，结果真异常被这个 await 掩盖了。
 *       ⇒ 顺序必须是：**先看有没有崩，再等，再看探针**。 */
if (crashed) {
  bad(`pet.js 执行崩了：${crashed.name}: ${crashed.message}`)
  console.log('      栈：' + String(crashed.stack || '').split('\n').slice(1, 4).join('\n          '))
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(1)
}
ok('pet.js 能在假 DOM 里跑起来（没有顶层崩溃）')

await new Promise((r) => setTimeout(r, 50))

/* ── 关键：sayIt 有没有暴露出来？没有就没法测 ── */
if (typeof win.__petMouthProbe !== 'function') {
  bad('没有 __petMouthProbe —— 嘴型同步没法量，只能靠肉眼（那就是被骗的开始）')
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(1)
}
ok('有 __petMouthProbe 探针（嘴型和字幕能同时报出来）')
console.log('     [调试] win 上的 __ 键：' + Object.keys(win).filter((k) => k.startsWith('__')).join(', '))

/* ── 让它说话，逐帧记录 (chars, mouth) ── */
const TEXT = '主人你看，鱼一个字一个字地说，嘴跟着每个字动'
// sayIt 不是全局，但 bubbleType 会经 __petOnActivity 之外的路……
// 这里用探针能看到的路径：直接驱动 bubbleType 的公开入口不存在，
// 所以用 __petSay（如果没有就跳过并说明）。
if (typeof win.__petSay !== 'function') {
  console.log('  ⏭  没有 __petSay 测试入口 —— 只能检查静态约束（见下）')
  console.log('     调试：__petBooted=' + typeof win.__petBooted
    + ' __petMouthProbe=' + typeof win.__petMouthProbe
    + ' keys=' + Object.keys(win).filter((k) => k.startsWith('__')).join(','))
} else {
  win.__petSay(TEXT, 45)
}

/* ── 逐帧推进：每 45ms 一个字，看嘴跟不跟 ──
 *  ⚠️ 量的是 **tgt / talkV**（驱动量），不是 T.mouthOpen（引擎里的实际值）——
 *     假 DOM 里没有引擎，T 根本不存在，量 T 永远拿到 null
 *     （第一版就是这样：mouths 全空 ⇒ 直接跳过 ⇒ 什么都测不到）。 */
const samples = []
for (let i = 0; i < 80; i++) {
  advance(45)
  const s = win.__petMouthProbe()
  samples.push({ chars: s.chars, tgt: s.tgt, talkV: s.talkV, hold: s.hold })
}

const typingSamples = samples.filter((s, i) => i < TEXT.length && s.chars > 0)
const tgts = typingSamples.map((s) => s.tgt).filter((m) => typeof m === 'number')

if (!tgts.length) {
  bad('没采到逐字样本 —— 连"字在涨"都没看到，说明 sayIt/bubbleType 没真的跑起来')
} else {
  const uniq = new Set(tgts.map((m) => Math.round(m * 10)))
  if (uniq.size >= 3) ok(`逐字期间嘴型驱动有起伏（${uniq.size} 种不同幅度）`)
  else bad(`逐字期间嘴型驱动几乎不变（只有 ${uniq.size} 种）—— 没跟着字动`)

  const maxTgt = Math.max(...tgts)
  if (maxTgt > 0.15) ok(`逐字期间嘴确实被驱动张开（最大 ${maxTgt}）`)
  else bad(`逐字期间嘴几乎没张（最大 ${maxTgt}）`)

  const holds = typingSamples.filter((s) => s.hold).length
  if (holds > 0) ok(`有 ${holds} 拍处在"气口"（标点处闭嘴换气）`)
  else bad('整段没有一次气口 —— 嘴会一路张着，不像说话')

  const last = samples[samples.length - 1]
  if (last.tgt <= 0.12) ok(`说完之后嘴合上了（tgt=${last.tgt}）`)
  else bad(`说完了嘴还张着（tgt=${last.tgt}）—— 会一直"假说话"`)
}

/* ── 静态约束：这几条才是长期防线 ── */
console.log('')
const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
if (/if \(talkOn\) talkTgt = Math\.random\(\)/.test(codeOnly)) {
  bad('代码里还有"随机张嘴" —— 那正是"对不上"的来源')
} else ok('没有随机张嘴（旧版的问题源头已移除）')
if (/function mouthFromChar\(/.test(codeOnly)) ok('有 mouthFromChar（每个字驱动一次嘴型）')
else bad('没有 mouthFromChar')
if (/MOUTH_PAUSE_RE/.test(codeOnly)) ok('有气口判定（标点处闭嘴一拍，像真人换气）')
else bad('没有气口判定 —— 嘴会一路张着不换气')

/* ══════════════════════════════════════════════════════════════════════
   ⭐ "第二句不许打断第一句"（2026-10-26 真机抓到的）
   ──────────────────────────────────────────────────────────────────────
   真机日志：
     第一句  bubbleType prevPrio=2 typing=false
     第二句  bubbleType prevPrio=3 typing=true    ← 第一句才冒 4 个字就被清掉
   主人描述成「第二句没反应」，实际是"两句互相盖、都看不清"。

   ⇒ 现在 bubbleType 开头：正在逐字 ⇒ 排进 speakQueue，等上一句说完再念。
   ══════════════════════════════════════════════════════════════════════ */
console.log('')
if (/if \(bubbleTyping\) \{/.test(codeOnly) && /speakQueue\.push/.test(codeOnly)) {
  ok('正在逐字时新的一句会排队，不打断上一句')
} else bad('bubbleType 还在无条件抢气泡 —— 连问两句会互相盖，看起来像"第二句没反应"')

if (/if \(speakQueue\.length\) \{/.test(codeOnly) && /bubbleType\(next\.text/.test(codeOnly)) {
  ok('上一句说完会自动接着念排队那句（不用等 6 秒消失）')
} else bad('说完不会接着念队列 —— 排队的话要等气泡消失才出现，像卡住')

if (/chatQueue/.test(codeOnly) && /speakQueue/.test(codeOnly)) {
  ok('两层队列分开（chatQueue=主人还没发出去的字 / speakQueue=她还没念完的话）')
} else bad('队列混在一起了 —— 一个卡住另一个')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
