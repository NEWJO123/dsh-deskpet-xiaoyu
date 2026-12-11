/**
 * tools/pet-chat-queue-test.mjs —— 连打几句，她会不会只回第一句（离线，假 DOM）
 * ============================================================================
 * 主人原话：「我打字只回第一句吗？」
 *
 * ## 怀疑的病灶
 *   pet.js 里 chatSend() 第一行是：
 *       if (chatBusy) return        ← 上一句还在处理，这一句**直接丢掉**
 *   而 sendChat() 在此之前已经把输入框清空了（chatInput.value = ''）。
 *   ⇒ 一旦撞上 busy，主人的字**已经没了**，也没有任何提示 —— 看起来就是"只回第一句"。
 *
 * ## 这个测试要证明什么
 *   ① 第一句能回
 *   ② 第一句还没处理完就发第二句 ⇒ 第二句**不许静默消失**
 *      （要么排队，要么至少明确说"鱼还在想上一句"）
 *   ③ 连续三句都要有回应
 *
 * 用法：node tools/pet-chat-queue-test.mjs
 * 退出码 0 = 全接住；1 = 有句子被静默吞掉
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

console.log('连打几句：她会不会只回第一句（假 DOM）\n')

/* ── 假 DOM ── */
const glStub = new Proxy({}, { get: () => () => undefined })
const mkEl = () => ({
  style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {}, cssText: '' },
  classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
  children: [], width: 300, height: 150, textContent: '', innerHTML: '', value: '',
  appendChild(c) { this.children.push(c); return c },
  remove() {}, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
  addEventListener() {}, removeEventListener() {},
  getBoundingClientRect: () => ({ x: 0, y: 0, width: 240, height: 240, top: 0, left: 0, right: 240, bottom: 240 }),
  getContext: () => glStub, querySelector: () => mkEl(), querySelectorAll: () => [],
  focus() {}, blur() {}, click() {}, offsetWidth: 240, offsetHeight: 240,
  scrollHeight: 40, clientHeight: 40,
})
const els = {}
const getEl = (id) => (els[id] || (els[id] = mkEl()))

const timers = []
const fakeSetTimeout = (fn, ms) => { timers.push({ fn, at: ms || 0 }); return timers.length }
const advance = (ms) => {
  const due = timers.filter((t) => t.at <= ms)
  for (const t of due) { timers.splice(timers.indexOf(t), 1); try { t.fn() } catch { } }
}

/* 后端替身：记录每一句被问到的文本，第一句故意慢（模拟真模型 2 秒） */
const asked = []
let callNo = 0
const fakeFetch = async (url, opt) => {
  const u = String(url)
  if (u.includes('/pet/chat')) {
    const body = JSON.parse(opt?.body || '{}')
    asked.push(body.text)
    callNo++
    if (callNo === 1) await new Promise((r) => setTimeout(r, 60))   // 第一句慢
    return {
      ok: true,
      json: async () => ({ ok: true, brain: 'local', intent: 'time', say: '第' + callNo + '句的回话', afterSeq: 0 }),
      headers: { get: () => 'application/json' },
    }
  }
  // 其它接口（/pet/reply 等）一律空成功
  return { ok: true, json: async () => ({ ok: true, replies: [], nextSeq: 0 }), headers: { get: () => 'application/json' } }
}

/* 🔴 这里**不能**用假定时器（收集起来不跑）。
 *    因为"排队消化"靠的是 finally 里的 setTimeout(600) —— 假定时器永远不会触发，
 *    队列就永远停在那儿，测试会误报"只回第一句"。
 *    ⚠️ 第一版就是这么误报的：明明排队成功了（queued 有 2 句），
 *      却因为定时器不跑，一句都没发出去。 */
const win = {
  innerWidth: 441, innerHeight: 562, devicePixelRatio: 1.8,
  requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
  setTimeout: (fn, ms) => setTimeout(fn, ms),   // ← 真定时器
  clearTimeout: (id) => clearTimeout(id),
  setInterval: () => 0, clearInterval: () => {},
  addEventListener() {}, removeEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => '', fontSize: '12px' }),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: () => null, setItem() {} },
  postMessage() {}, console,
  fetch: fakeFetch,
  AudioContext: class { constructor() { this.destination = {} } createAnalyser() { return { connect() {}, fftSize: 0, getByteTimeDomainData() {} } } close() {} },
  Image: class { addEventListener() {} },
}
const doc = {
  documentElement: mkEl(), body: mkEl(), head: mkEl(),
  createElement: () => mkEl(), createElementNS: () => mkEl(),
  getElementById: (id) => getEl(id), querySelector: () => mkEl(), querySelectorAll: () => [],
  addEventListener() {}, removeEventListener() {}, createTextNode: () => mkEl(),
  hidden: false, visibilityState: 'visible',
}
win.document = doc; win.window = win; win.globalThis = win
win.navigator = { userAgent: 'node', language: 'zh-CN', platform: 'Win32' }
win.location = { href: 'http://x/tools/pet-page/index.html?host=webview2', search: '?host=webview2', origin: 'http://x' }

const EXPECTED = /模型加载失败|not a function|WebGL|psd|agPsd|RigRenderer|undefined is not/i
process.on('unhandledRejection', (e) => { if (!EXPECTED.test(String(e?.message || e))) { console.error('  rejection:', e?.message); } })

let crashed = null
try {
  const run = new Function(
    'window', 'document', 'navigator', 'location', 'console',
    'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'setInterval',
    'clearTimeout', 'clearInterval', 'getComputedStyle', 'localStorage', 'fetch',
    'AudioContext', 'Image', '"use strict";\n' + src,
  )
  run(win, doc, win.navigator, win.location, console,
    win.requestAnimationFrame, win.cancelAnimationFrame, win.setTimeout, win.setInterval,
    win.clearTimeout, win.clearInterval, win.getComputedStyle, win.localStorage, fakeFetch,
    win.AudioContext, win.Image)
} catch (e) { crashed = e }

if (crashed) {
  bad(`pet.js 执行崩了：${crashed.message}`)
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(1)
}
ok('pet.js 能在假 DOM 里跑起来')

await new Promise((r) => setTimeout(r, 30))

/* ── 连发三句（第二、三句故意在第一句还没回来时就发）── */
if (typeof win.__petChat !== 'function') {
  console.log('  ⏭  没有 __petChat 测试入口 —— 先只做静态检查')
  console.log('     （需要在 pet.js 里暴露一个只给测试用的入口）')
} else {
  /* 🔴 关键：排队是**异步消化**的。
   *    旧版 chatSend 忙就 return，第二句直接没；新版会入队，
   *    等第一句的 finally 里再发。
   *    ⇒ 所以不能 await 三个 promise 就算完（排队那句返回的是 null），
   *      必须**等队列真的清空**。第一版测试就栽在这：只看 promises，
   *      永远只看到 1 句，还以为是 bug。 */
  win.__petChat('第一句')
  await new Promise((r) => setTimeout(r, 5))
  win.__petChat('第二句')      // 第一句还在路上 ⇒ 应入队
  win.__petChat('第三句')      // 也应入队

  const st = typeof win.__petChatState === 'function' ? win.__petChatState() : null
  if (st) console.log(`  发出后立刻：busy=${st.busy} queued=${JSON.stringify(st.queued)}`)
  if (st && st.queued.length >= 2) ok(`忙的时候第二、三句进了队列（${st.queued.length} 句）`)
  else if (st) bad(`只排了 ${st.queued.length} 句 —— 应该 2 句（第二、三句）`)

  /* ⚠️ 等待条件不能只看 "queued 空了"：
   *    队列空了 ≠ 最后一句发完了 —— shift() 之后那句正在路上（busy 仍 true）。
   *    第一版就是这样：queued=[] 立刻退出，第三句还在飞，被判成"丢了"。 */
  for (let i = 0; i < 60; i++) {
    const s = win.__petChatState?.() || {}
    if (!s.busy && (!s.queued || s.queued.length === 0)) break
    await new Promise((r) => setTimeout(r, 100))
  }
  await new Promise((r) => setTimeout(r, 900))   // 再等最后一句的假后端返回

  const st2 = win.__petChatState?.()
  console.log(`  消化完：busy=${st2?.busy} queued=${JSON.stringify(st2?.queued)}`)
  console.log(`  后端实际收到 ${asked.length} 句：${JSON.stringify(asked)}`)
  if (asked.length >= 3) ok(`三句都送到了后端（${asked.length} 句）`)
  else bad(`只送到 ${asked.length} 句 —— 其余被吞掉（主人看到的就是"只回第一句"）`)
  if (asked[0] === '第一句' && asked[1] === '第二句' && asked[2] === '第三句') {
    ok('顺序没乱（先说的先答）')
  } else if (asked.length >= 3) bad(`顺序乱了：${JSON.stringify(asked)}`)
}

/* ── 静态检查：busy 时到底做了什么 ── */
const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
if (/if \(chatBusy\) return/.test(codeOnly)) {
  bad('chatSend 第一行是 `if (chatBusy) return` —— 撞上忙就直接丢，主人没有任何提示')
} else ok('没有"忙就直接丢"的静默丢弃')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
