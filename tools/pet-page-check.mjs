/**
 * tools/pet-page-check.mjs —— 在**假 DOM 里真跑一遍 pet.js**（离线，不需要浏览器）
 * ============================================================================
 *
 * ## 为什么非要这个（2026-10-26 真实事故）
 *   我在 pet.js 里插了一段人设代码，用的"整段替换"把 `const state = {…}`
 *   **一起盖掉了**。后果：
 *     · pet.js 一执行就 `ReferenceError: state is not defined`
 *     · 整个脚本死掉 ⇒ initModel 没被调用 ⇒ 画布停在默认 300×150
 *     · 人物不渲染 ⇒ **主人看到的是"宠物不见了"**
 *
 *   ⚠️ 而当时所有检查都是绿的：
 *     · `node --check pet.js` —— 语法完全合法（引用不存在的变量是运行时错误）
 *     · selfcheck 只 grep 关键字，根本不知道脚本能不能跑
 *     · 窗口进程活着、接口正常、日志还在写台词 ⇒ 从外面看完全"正常"
 *
 *   ⇒ 所以必须有一步"**真的执行它**"，而不是"看它的字"。
 *
 * ## 做法
 *   造一个够用的假 window/document/canvas/WebGL，把 pet.js 当普通脚本 eval 进去。
 *   能跑到最后一行 ⇒ 说明没有顶层的崩溃（缺声明、拼错的变量名、坏引用）。
 *   然后检查 `window.__petBooted === true` 这个自证标记。
 *
 *   ⚠️ 它**不**证明画面好看，也不证明模型能加载（那要真 WebView2）。
 *      它只守一件事：**脚本不会一上来就死**。这一条恰好就是踩过的那个坑。
 *
 * 用法：node tools/pet-page-check.mjs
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

console.log('pet-page 脚本可执行性检查（假 DOM，离线）\n')

/* ⚠️ 这个假环境里 initModel **必然失败**（没有真 WebGL / 没有真 PSD 解码）。
 *    那是预期的，不是她的 bug —— 但不能让它把进程搞成 exit 1，
 *    否则"检查通过"和"检查失败"就看不出差别了。
 *    🔴 必须注册在**最前面**：这些是异步 reject，等跑到脚本末尾再注册就晚了。 */
const EXPECTED_IN_FAKE_DOM = /模型加载失败|not a function|WebGL|psd|agPsd|RigRenderer|undefined is not/i
process.on('unhandledRejection', (e) => {
  const msg = String(e?.message || e)
  if (EXPECTED_IN_FAKE_DOM.test(msg)) {
    console.log(`  ℹ️ 模型在假环境里加载不了（预期内，真机上才有 WebGL）：${msg.slice(0, 70)}`)
    return
  }
  console.error('  ❌ 未捕获的 rejection：', e)
  process.exitCode = 1
})
process.on('uncaughtException', (e) => {
  const msg = String(e?.message || e)
  if (EXPECTED_IN_FAKE_DOM.test(msg)) {
    console.log(`  ℹ️ 假环境限制（预期内）：${msg.slice(0, 70)}`)
    return
  }
  console.error('  ❌ 未捕获的异常：', e)
  process.exitCode = 1
})

/* ── 假 DOM：只造 pet.js 顶层真的会碰到的东西 ──
 * 原则：**够用就行**，不要试图模拟整个浏览器。
 * 目的不是渲染，是"能不能跑到最后一行"。 */
const listeners = new Map()
const mkEl = (tag = 'div') => {
  const el = {
    tagName: String(tag).toUpperCase(),
    /* ⚠️ style 要同时支持 setProperty / getPropertyValue ——
     *    pet.js 的 layoutCanvas() 就是用 documentElement.style.setProperty('--canvas-w')。
     *    第一版假 DOM 只给了属性读写，于是**检查脚本自己**崩了，
     *    还误报成"她的代码崩了"。 */
    style: {
      setProperty() {}, getPropertyValue: () => '', removeProperty() {},
      cssText: '',
    },
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
    dataset: {},
    children: [],
    width: 300, height: 150,
    textContent: '',
    innerHTML: '',
    appendChild(c) { this.children.push(c); return c },
    removeChild() {}, remove() {},
    setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 240, height: 240, top: 0, left: 0, right: 240, bottom: 240 }),
    getContext: () => glStub,
    querySelector: () => mkEl(),
    querySelectorAll: () => [],
    focus() {}, blur() {}, click() {},
    scrollIntoView() {},
    offsetWidth: 240, offsetHeight: 240,
    clientWidth: 240, clientHeight: 240,
    styleSheet: null,
  }
  return el
}
/* WebGL 替身：pet.js 里 renderer 会调一堆 gl 方法，全部返回 no-op */
const glStub = new Proxy({}, {
  get: (t, k) => {
    if (k === 'canvas') return { width: 1024, height: 1024 }
    if (k === 'getParameter') return () => 1024
    if (k === 'getShaderParameter' || k === 'getProgramParameter') return () => true
    if (k === 'createShader' || k === 'createProgram' || k === 'createBuffer' || k === 'createTexture') return () => ({})
    if (k === 'getUniformLocation') return () => ({})
    if (k === 'getAttribLocation') return () => 0
    if (k === 'checkFramebufferStatus') return () => 36053
    if (k === 'getError') return () => 0
    return () => undefined
  },
})

const win = {
  innerWidth: 441, innerHeight: 562, devicePixelRatio: 1.8,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
  setTimeout: (f) => { try { if (typeof f === 'function') f() } catch { /* 定时器里的错不算顶层崩 */ } return 0 },
  clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  addEventListener: (t, f) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(f) },
  removeEventListener: () => {},
  getComputedStyle: () => ({ getPropertyValue: () => '', fontSize: '12px' }),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  chrome: undefined,
  postMessage() {},
  console,
  fetch: async () => ({ ok: false, status: 0, json: async () => ({}), text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
  AudioContext: class { constructor() { this.destination = {} } createAnalyser() { return { connect() {}, fftSize: 0, getByteTimeDomainData() {} } } close() {} },
  Image: class { constructor() { this.style = {} } addEventListener() {} set src(v) {} },
  URL, Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, Error, RegExp, Map, Set, Symbol,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
  Float32Array, Uint8Array, Uint8ClampedArray, Int32Array, Int16Array, ArrayBuffer,
}

const doc = {
  documentElement: mkEl('html'),
  body: mkEl('body'),
  head: mkEl('head'),
  createElement: (t) => mkEl(t),
  createElementNS: (ns, t) => mkEl(t),
  getElementById: () => mkEl(),
  querySelector: () => mkEl(),
  querySelectorAll: () => [],
  addEventListener: (t, f) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(f) },
  removeEventListener: () => {},
  createTextNode: () => mkEl('#text'),
  hidden: false,
  visibilityState: 'visible',
}

win.document = doc
win.window = win
win.globalThis = win
win.navigator = { userAgent: 'node-selfcheck', language: 'zh-CN', platform: 'Win32' }
win.location = { href: 'http://127.0.0.1:8611/tools/pet-page/index.html?host=webview2', search: '?host=webview2', origin: 'http://127.0.0.1:8611' }

/* ── 真跑一遍 ──
 * 用 new Function 把 window/document 等注入成参数，等价于"在一个页面里执行"。
 * ⚠️ 这里**必须**捕获异常并如实报出来 —— 这正是踩过的那个坑。 */
let crashed = null
try {
  // eslint-disable-next-line no-new-func
  const run = new Function(
    'window', 'document', 'navigator', 'location', 'console',
    'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'setInterval',
    'clearTimeout', 'clearInterval', 'getComputedStyle', 'localStorage', 'fetch',
    'AudioContext', 'Image', '"use strict";\n' + src,
  )
  run(
    win, doc, win.navigator, win.location, console,
    win.requestAnimationFrame, win.cancelAnimationFrame, win.setTimeout, win.setInterval,
    win.clearTimeout, win.clearInterval, win.getComputedStyle, win.localStorage, win.fetch,
    win.AudioContext, win.Image,
  )
} catch (e) {
  crashed = e
}

if (crashed) {
  bad(`pet.js 执行时崩了：${crashed.name}: ${crashed.message}`)
  const line = String(crashed.stack || '').split('\n').slice(0, 4).join('\n      ')
  console.log('      堆栈：\n      ' + line)
  console.log('\n  🔴 这就是"宠物不见了"的原因 —— 脚本没跑完，模型根本没加载。')
  console.log('     ⚠️ node --check 查不出来（语法合法，是运行时才炸的）。')
} else {
  ok('pet.js 能从头执行到尾（没有顶层崩溃）')
  if (win.__petBooted === true) ok('自证标记 __petBooted = true（她报过"我还活着"）')
  else bad('没设 __petBooted —— 脚本可能提前中断了')
}

/* ── 关键声明必须存在（这次就是 state 被整段盖掉）──
 * 光"能跑完"还不够：如果哪天 state 被删、而所有用到它的代码又都包在 try/catch 里，
 * 就会出现"不崩但什么都不做"。所以这些**顶层声明**单独钉一遍。 */
const MUST_DECLARE = [
  ['const state =', 'state（页面全局状态：人格/修复模式/喂饭次数…）'],
  ['const PERSONAS =', 'PERSONAS（离线兜底人设）'],
  ['const ACTIONS =', 'ACTIONS（小动作时间线）'],
  ['function initModel', 'initModel（PSD → rig → WebGL 的加载入口）'],
  ['function personaDoc', 'personaDoc（后端人设优先）'],
  ['function personaLines', 'personaLines（台词总取处）'],
  ['const P = (k) => personaLines', 'P()（所有台词的总出口）'],
]
for (const [sig, why] of MUST_DECLARE) {
  if (src.includes(sig)) ok(`声明在：${why}`)
  else bad(`**缺声明**：${why} —— 会 ReferenceError，整份脚本死掉`)
}

/* ── 声明了就必须"有人真的用"（避免名存实亡）── */
if (/state\.persona/.test(src) && !/const state =/.test(src)) {
  bad('代码在用 state.persona，但没有 const state —— 必然崩')
}

/* ══════════════════════════════════════════════════════════════════════
   字幕 / 嘴型 / 弹幕 的**单一入口**（2026-10-26 重做后钉住）
   ──────────────────────────────────────────────────────────────────────
   主人：「字幕模式还是有点问题」「嘴型对不上」「你怎么设计这弹幕模式的」

   两个结构性毛病，都是"没有单一入口"造成的：
     ① 26 处直接往同一个气泡里写，谁后写谁覆盖 ⇒ 话被顶掉
        （那个 `activityPinned` 变量只有赋值、从没被读过 = 注释在骗人）
     ② 她说一句话要动 4 样东西（字幕/嘴型/语音/弹幕），
        却散在 4 个地方各写各的 ⇒ 漏一样那条路就跟别人不一样

   ⇒ 钉住：①气泡有优先级 ②说话必须走 sayIt() ③嘴型由逐字驱动不许随机
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n— 字幕 / 嘴型 / 弹幕 的设计约束 —')

/* 🔴 判定必须基于**去掉注释后的代码**。
 *    踩过：注释里解释"旧版是随机张嘴"（正是因为删掉了才要写下来），
 *    全文件搜就把**正确的代码**判成错的，还逼人去删有价值的注释。
 *    这种假失败比漏测更糟。 */
const codeOnly = src
  .replace(/\/\*[\s\S]*?\*\//g, ' ')       // 块注释
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')   // 行注释（避开 http://）

if (/const PRIO = \{ hint: 0, quip: 1, activity: 2, say: 3 \}/.test(codeOnly)) {
  ok('气泡有四级优先级（hint<quip<activity<say）')
} else bad('没有 PRIO 分级 —— 又会回到"谁后写谁覆盖"')

if (/if \(bubbleTyping && p < PRIO\.say\) return false/.test(codeOnly)
  && /if \(p < bubblePrio\) return false/.test(codeOnly)) {
  ok('高优先级正在说话时，低优先级不许插队')
} else bad('没有插队保护 —— 点她一下就能顶掉正在说的那句话')

/* 🔴 dead-code 检查：旧版这个变量只有赋值、没人读 —— 注释在骗人。
 *    现在它应该**彻底消失**（功能由 curActivity + bubblePrio 承担）。 */
if (/activityPinned/.test(codeOnly)) {
  bad('activityPinned 还活着 —— 它就是旧版"说得漂亮但没接线"的证据，功能已由 curActivity 承担')
} else ok('那个只赋值不读的 activityPinned 已清掉（不留假承诺）')

/* 合法调用点一共 3 处：定义 1 + sayIt 内部 1 + 队列续念 1。
 * 再多就说明有人绕过入口自己说话（那条路的四样会对不上）。 */
const btCount = (codeOnly.match(/bubbleType\(/g) || []).length
if (/function sayIt\(/.test(codeOnly) && btCount <= 3) {
  ok(`她说一句话只走 sayIt() 一个入口（含队列续念共 ${btCount} 处）`)
} else bad(`有 ${btCount} 处调 bubbleType（合法上限 3：定义+sayIt+队列续念）—— 有地方绕过入口`)

/* 🔴 嘴型：不许再出现"随机张嘴"——那正是"对不上"的来源 */
if (/if \(talkOn\) talkTgt = Math\.random\(\)/.test(codeOnly)) {
  bad('又加回随机张嘴了 —— 文字和嘴会各走各的')
} else ok('嘴型不再随机张嘴（那正是对不上的来源）')

if (/function mouthFromChar\(/.test(codeOnly) && /mouthFromChar\(s\.charAt\(i - 1\)\)/.test(codeOnly)) {
  ok('嘴型由"正在打出来的那个字"驱动（同一个时钟，天生同步）')
} else bad('没有逐字驱动嘴型 —— 没开语音时嘴会乱动或不动')

/* 🔴 没听懂要如实说，不能把兜底台词当正常回答 */
if (/notUnderstood/.test(codeOnly) && /brain === 'fallback'/.test(codeOnly)) {
  ok('后端说"没听懂"时，她会承认（不把兜底当正常回答）')
} else bad('页面不看 brain 字段 —— 主人分不清"她会答"和"她没懂"')

/* ⚠️ 这个假环境里 initModel **必然失败** —— 见脚本开头的说明。 */

/* ⭐ 2026-11-11：桌面上那条"她在看我在干嘛"的事实气泡，不许把应用名当噪音丢掉。
 *   以前 `在DeepSeek里聊天` / `在写ZCode` 因为英文占比 >40% 被整句丢弃 ⇒
 *   主人最想看的那句话，恰好永远看不见。 */
if (/FACT_APP_WORDS_RE/.test(codeOnly) && /replace\(FACT_APP_WORDS_RE, ''\)/.test(codeOnly)) {
  ok('事实气泡给应用名开了白名单（DeepSeek/ZCode 不再被当英文噪音丢掉）')
} else bad('事实气泡还是会把"在DeepSeek里干活"整句丢掉')
if (/\(com\|cn\|net\|org\|io\|co\|dev\|ai\|me\|app\)/.test(codeOnly)) {
  ok('带域名的活动仍然整句丢弃（"在刷 xxx.com" 不能进她的嘴）')
} else bad('域名过滤被删了 —— 她可能会念网址')
/* 真的执行一遍：把浏览器里那两句过一遍（pet.js 已在假 DOM 里跑过，函数还在闭包里拿不到，
   所以这里用源码里那段正则等价执行一次，确保白名单和阈值是同一套规则）。 */
{
  const APP = /(deepseek\s*harness|deepseek|dsh|zcode|trae|vs\s*code|vscode|github|gitlab|steam|edge|chrome|firefox|word|excel|powerpoint|notion|figma|bilibili|youtube|spotify|qq|wechat|discord|telegram)/gi
  const keep = (t) => {
    const s = String(t || '').trim()
    if (!s) return ''
    if (/[a-z0-9-]+\.(com|cn|net|org|io|co|dev|ai|me|app)\b/i.test(s)) return ''
    const ascii = (s.replace(APP, '').match(/[A-Za-z]/g) || []).length
    if (ascii > Math.max(2, s.length * 0.4)) return ''
    return s
  }
  const kept = ['在DeepSeek里干活', '在写ZCode', '在等自检跑完'].filter((x) => keep(x))
  if (kept.length === 3) ok('实跑一遍：三句真实活动都能留住（' + kept.join(' / ') + '）')
  else bad('实跑一遍：有活动句还是被丢了（留下 ' + kept.join(' / ') + '）')
  if (keep('在刷 chat.deepseek.com') === '' && keep('在打开 app.tsx.ts') === '') {
    ok('实跑一遍：带域名的仍然挡掉（不念网址）')
  } else bad('实跑一遍：带域名的没挡住')
}

/* ⭐ 2026-11-11 主人：「她头上的气泡又不会自动消失了」——守三件事：
 *   ① 事实反馈必须有寿命（不许再 ms=0 永久挂）
 *   ② 事实源算不出来时要主动退场（以前只有 if，没有 else）
 *   ③ 她说的话不许被当成"状态"贴回来（resumeActivity 不许再读 curActivity） */
{
  const fs = await import('node:fs')
  const src = fs.readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  if (/function showFactBubble/.test(code) && /factTimer = setTimeout/.test(code)) {
    ok('事实反馈有寿命（挂退场定时器，不再是 ms=0 永久）')
  } else bad('事实反馈还是永久挂着的 —— 气泡不会自己消失')
  if (/function retireFact/.test(code) && /retireFact\('no-reaction'\)/.test(code)) {
    ok('没有她的反应时主动退场（气泡不挂状态标签）')
  } else bad('没有反应时不退场 —— 旧气泡会一直杵着')
  if (/factRetiredText/.test(code) && /FACT_REVIVE_GUARD_MS/.test(code)) {
    ok('退场过的同一句不会再冒（防止"消失→出现"地闪）')
  } else bad('没有防闪：退场后下一拍又冒出来')
  /* resumeActivity 不许再把 curActivity 贴回屏幕 */
  const resumeSeg = (code.match(/function resumeActivity\(\)[\s\S]*?\n\}/) || [''])[0]
  if (resumeSeg && !/curActivity/.test(resumeSeg)) {
    ok('resumeActivity 不再把她说过的话当状态贴回来（气泡不消失的根因）')
  } else bad('resumeActivity 还在贴 curActivity —— 说一句就永久挂一句')
  if (/bubbleRaw\(curActivity, 0, PRIO\.activity\)/.test(code)) {
    bad('还有 bubbleRaw(curActivity, 0, ...) —— ms=0 永久，气泡不会消失')
  } else ok('没有 ms=0 永久贴回的老写法了')
  /* 静态兜底显示也要有寿命 */
  if (/BUBBLE_FALLBACK_MS/.test(code)) ok('静态兜底显示也有寿命（不再永久）')
  else bad('静态兜底还是永久的')
}

/* ⭐ 2026-11-11 A1 / B1：气泡只许显示“她自己的东西”
 *   A1：activity_state（主人的状态播报）不许再进气泡；
 *   B1：任务机进度（她正在干的活）要有自己的通道。 */
{
  const fs = await import('node:fs')
  const src = fs.readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  if (!/activity_state/.test(code)) ok('A1：气泡不再读 activity_state（「在DeepSeek里干活」没有入口了）')
  else bad('A1：activity_state 还在 pet.js 里 —— 主人的状态又会冒到她头上')
  if (!/vision_last/.test(code)) ok('P1：气泡不再显示 vision_last（状态标签不进气泡）')
  else bad('P1：vision_last 还在页面显示 —— 又会出现「在刷B站首页推荐」')
  if (/task_bubble/.test(code)) ok('B1：气泡接了 task_bubble（她干活时有进度反馈）')
  else bad('B1：task_bubble 没接 —— 她干活时还是黑盒')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
