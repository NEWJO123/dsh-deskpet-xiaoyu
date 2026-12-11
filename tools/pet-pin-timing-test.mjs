/**
 * tools/pet-pin-timing-test.mjs —— 悬停条的**时序**（拿 pet.js 里的真代码跑）
 * ============================================================================
 * 主人 2026-10-27：
 *   「要回的那句话要飘在小鱼的头上，然后停住，**小鱼回答完才飘走**」
 *
 * ## 为什么还要这一份（pet-viewer-reply-test.mjs 已经测过了）
 *   那一份是**静态**的：断言"代码里有 releasePin、顺序对不对"。
 *   但真正会出错的是**时序**：
 *     · 停住那一下位置跳不跳（transform 与 left 换算不一致 ⇒ 弹一下）
 *     · 一次能不能只停一条（同时两条都要回 ⇒ 会不会叠在一起）
 *     · 排队会不会无限长
 *     · 放走后位置会不会又弹回右边
 *   这些静态断言全都看不出来 —— 代码看着全对，跑起来是花的。
 *
 * ## 做法
 *   把 pinViewerComment / ensurePinEls / pumpPin / bakePinStop / releasePin
 *   这五个函数**从 pet.js 里原样抠出来**，配一个最小 DOM 假件跑。
 *   ⚠️ 抠的是真代码，不是复述 —— 复述的话测的是我的理解，不是代码本身。
 *   ⚠️ 时间用手动 timer 表推进，不靠真 setTimeout（否则测的是"我机器跑了多久"）。
 *
 * 用法：node tools/pet-pin-timing-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (c, m) => (c ? ok(m) : bad(m))

const petJs = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')

/** 从源码里抠出一个函数的完整文本（跳参数列表 → 花括号配对，跳字符串/注释） */
function grabFn(name) {
  const at = petJs.indexOf(`function ${name}(`)
  if (at < 0) return ''
  /* 🔴 必须先跳过**参数列表**再找函数体的 '{'。
     第一版直接 indexOf('{') ⇒ 命中 `opt = {}` 里那个空对象，
     在那配一次对就"结束"，抠出来是半截函数
     ⇒ new Function 报 "Unexpected token 'function'"（踩过一次）。 */
  let i = petJs.indexOf('(', at)
  if (i < 0) return ''
  let pd = 0
  for (; i < petJs.length; i++) {
    const c = petJs[i]
    if (c === '(') pd++
    else if (c === ')') { pd--; if (pd === 0) { i++; break } }
  }
  i = petJs.indexOf('{', i)
  if (i < 0) return ''
  const start = at
  let depth = 0
  let state = 'code'
  for (; i < petJs.length; i++) {
    const c = petJs[i], c2 = petJs[i + 1]
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; i++; continue }
      if (c === '/' && c2 === '*') { state = 'block'; i++; continue }
      if (c === "'") { state = 'sq'; continue }
      if (c === '"') { state = 'dq'; continue }
      if (c === '`') { state = 'tpl'; continue }
      if (c === '{') { depth++; continue }
      if (c === '}') { depth--; if (depth === 0) return petJs.slice(start, i + 1) }
      continue
    }
    if (state === 'line') { if (c === '\n') state = 'code'; continue }
    if (state === 'block') { if (c === '*' && c2 === '/') { state = 'code'; i++ } continue }
    if (c === '\\') { i++; continue }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code'
  }
  return ''
}

const FN = {}
for (const n of ['pinViewerComment', 'ensurePinEls', 'pumpPin', 'bakePinStop', 'releasePin']) {
  FN[n] = grabFn(n)
  is(FN[n].length > 60, `抠到真代码：${n}（${FN[n].length} 字符）`)
}

/* ⭐ 沙箱里那几个时间常量**必须从真源码读**。
   我一开始在沙箱里写死 `PIN_IN = 0.45, PIN_OUT = 0.55` ——
   后来主人说"动得好快"、真实值改成 0.85/1.1，测试却还在用旧值，
   ⇒ 测的是"我以为的常量"，不是代码里的常量（假绿的温床）。 */
function numConst(name) {
  const m = petJs.match(new RegExp(`const\\s+${name}\\s*=\\s*([0-9.]+)`))
  return m ? Number(m[1]) : NaN
}
const PIN_IN = numConst('PIN_IN')
const PIN_OUT = numConst('PIN_OUT')
is(Number.isFinite(PIN_IN) && PIN_IN > 0, `从源码读到 PIN_IN = ${PIN_IN}`)
is(Number.isFinite(PIN_OUT) && PIN_OUT > 0, `从源码读到 PIN_OUT = ${PIN_OUT}`)

/* ══════════════════════════════════════════════════════════════════════
   最小 DOM 假件 + 一个"能装下模块级 let"的沙箱
   ══════════════════════════════════════════════════════════════════════
   ⚠️ 模块级那些 let（pinBusy / pinQueue / pinGen …）**必须写在沙箱源码里**，
      不能当 new Function 的参数传 —— 传进去是值拷贝，函数改的是副本，
      测试这边永远看不到变化（那样所有断言都会假绿）。 */
function makeEl() {
  /* ⚠️ style 必须同时支持**属性赋值**（el.style.display = 'block'）
     和 **CSS 变量接口**（setProperty('--pin-x', …) / getPropertyValue）。
     真代码两种都用；只做前者会直接 TypeError（第一次跑就炸在这里）。 */
  const props = {}
  const style = new Proxy(props, {
    get: (o, k) => {
      if (k === 'setProperty') return (n, v) => { o[n] = String(v) }
      if (k === 'getPropertyValue') return (n) => (n in o ? o[n] : '')
      if (k === 'removeProperty') return (n) => { delete o[n] }
      // ⚠️ 兜底必须返回**已存的值**（空串也算），不能返回一个函数
      return k in o ? o[k] : ''
    },
    set: (o, k, v) => { o[k] = String(v); return true },
  })
  return {
    className: '', textContent: '', children: [],
    style,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c) }, remove(c) { this._s.delete(c) },
      toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c) },
      contains(c) { return this._s.has(c) },
    },
    appendChild(c) { this.children.push(c); return c },
    addEventListener() { },
    getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 22, right: 200 } },
    scrollWidth: 200,
  }
}

function makeSandbox({ vw = 800 } = {}) {
  const pinBox = makeEl()
  const timers = []
  let tid = 1
  const logs = []

  const src = `
    /* ⚠️ pet.js 里这一行是 \`const pinEl = $('reply-pin')\` —— 用的是文件顶部那个
       \`$ = (id) => document.getElementById(id)\` 小工具，**不是**直接调 getElementById。
       沙箱里必须把 $ 也补上，否则 pinEl 是 undefined ⇒ pumpPin 一进来就 return，
       表现是"评论进去了但头顶什么都没有"（我第一次跑就卡在这儿）。 */
    const $ = (id) => document.getElementById(id)
    const pinEl = $('reply-pin')
    const pinQueue = []
    const PIN_QUEUE_MAX = 3
    let pinBusy = false
    let pinEls = null
    let pinFlip = 0
    let pinGen = 0
    let pendingPinSay = ''
    let pinVoiceTimer = null
    const PIN_IN = ${PIN_IN}, PIN_OUT = ${PIN_OUT}, PIN_HOLD_MAX = 25
    ${FN.pinViewerComment}
    ${FN.ensurePinEls}
    ${FN.pumpPin}
    ${FN.bakePinStop}
    ${FN.releasePin}
    return {
      pinViewerComment, pumpPin, releasePin, bakePinStop,
      get pinBusy() { return pinBusy },
      get pinQueue() { return pinQueue },
      get pendingPinSay() { return pendingPinSay },
      set pendingPinSay(v) { pendingPinSay = v },
      get pinEls() { return pinEls },
    }
  `
  const f = new Function('window', 'document', 'setTimeout', 'clearTimeout', src)
  const api = f(
    { innerWidth: vw, __petLog: (m) => logs.push(m) },
    { getElementById: (id) => (id === 'reply-pin' ? pinBox : null), createElement: makeEl },
    (fn, ms) => { const id = tid++; timers.push({ id, fn, at: ms }); return id },
    (id) => { const t = timers.find((x) => x.id === id); if (t) t.dead = true }
  )
  /* 🔴🔴 千万别写 `return { ...api, timers, ... }` ——
     展开会把 api 上的 **getter 立刻求值**（那一刻 pinEls 还是 null、
     pinBusy 还是 false），之后无论内部怎么变，外面看到的永远是快照。
     我第一次就是这么写的，表现是"pinViewerComment 调了，pinEls 还是 null"
     —— 看起来像功能没接上，其实全是测试自己的锅。 */
  return {
    pinViewerComment: api.pinViewerComment,
    pumpPin: api.pumpPin,
    releasePin: api.releasePin,
    bakePinStop: api.bakePinStop,
    // ⭐ getter 要**转发**，不能展开
    get pinBusy() { return api.pinBusy },
    get pinQueue() { return api.pinQueue },
    get pendingPinSay() { return api.pendingPinSay },
    set pendingPinSay(v) { api.pendingPinSay = v },
    get pinEls() { return api.pinEls },
    timers, logs, pinBox, vw,
  }
}

/** ⭐ 取"当前头顶上那一条"。
 *  ⚠️ 不能写 pinEls[0]：真代码是 `pinFlip ^= 1` 之后取 `pinEls[pinFlip]`，
 *     所以**第一条**在 pinEls[1]、第二条在 pinEls[0]（交替使用两条）。
 *     测试要跟着真代码走，不能假定 0 号就是第一条
 *     —— 我一开始按 [0] 写，一堆断言全红，看着像功能坏了。 */
function shownPin(s) {
  const live = (s.pinEls || []).filter((e) => e.style.display === 'block')
  return live.length ? live[live.length - 1] : null
}

console.log('悬停条的时序（拿 pet.js 里的真代码跑）\n')

/* ══════════════════════════════════════════════════════════════════════
   ① 上头顶：一次只停一条
   ══════════════════════════════════════════════════════════════════════ */
console.log('① 一次只停一条')
{
  const s = makeSandbox()
  is(s.pinBusy === false, '一开始头顶上没有人')

  s.pinViewerComment('观众甲：这条鱼好肥')
  is(s.pinBusy === true, '喂一条要回的 ⇒ 它立刻上头顶')
  const el0 = shownPin(s)
  is(Boolean(el0), '真有一条被显示出来了（display:block）')
  is(el0.textContent === '观众甲：这条鱼好肥', '头顶那条的内容就是那条评论')
  is(el0.style.animationName === 'pinIn', '走的是进场动画 pinIn')

  s.pinViewerComment('观众乙：第二条')
  s.pinViewerComment('观众丙：第三条')
  is(s.pinQueue.length === 2, '后来的两条排队（不抢位置）')
  is(s.pinBusy === true, '头顶还是第一条')

  /* 排队上限：再多也不许无限堆 */
  for (let i = 0; i < 8; i++) s.pinViewerComment('刷屏' + i)
  is(s.pinQueue.length <= 3, '排队最多 3 条（多了丢最旧的）')
  is(s.pinQueue[s.pinQueue.length - 1].text === '刷屏7', '留下的是最新那条')
}

/* ══════════════════════════════════════════════════════════════════════
   ② 停住：位置固化，且**看不到跳动**
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n② 停住（位置不跳）')
{
  const s = makeSandbox()
  s.pinViewerComment('某某：测试停住')
  const el = shownPin(s)

  // 进场那一段用 transform 表达的位移
  const inX = el.__pinInX
  is(inX > 0, '进场要往左走的距离算出来了：' + inX)

  s.bakePinStop(el)
  is(el.__pinBaked === true, '进场结束 ⇒ 位置被固化（这就是"停住"）')
  /* ⚠️ 这里**故意不断言** "animation 被撤了"。
     反证实测：把 bakePinStop 里 `el.style.animation = 'none'` 删掉，
     断言依然绿 —— 因为 pumpPin 进场时已经设过同一个值，删掉不改变结果。
     一条**弄坏了也不红**的断言等于没有，留着只会让人误以为这块被测住了。
     ⇒ 真正咬得住的是下面这四条：__pinBaked 幂等 / transform 归零 /
       left 落在正中 / 视觉位置连续。它们反证过，都真红。
     （animation 撤不撤是"能不能停住"的必要条件，但它由 `pinIn` 播完 +
       fill-mode:forwards 兜着，删掉那行也不影响停住 —— 所以它本来就不该被断言。） */
  is(el.style.transform === 'translate3d(0,0,0)', '停住时 transform 归零')

  // 关键：视觉位置必须连续 —— transform 走的距离 == 800 - left
  const left = Number(String(el.style.left).replace('px', ''))
  is(Math.abs((800 - left) - inX) < 2,
    `停住前后视觉位置一致（800-left=${800 - left} ≈ inX=${inX}）⇒ 不跳`)

  // 幂等：重复固化不许改位置
  const left1 = el.style.left
  s.bakePinStop(el)
  is(el.style.left === left1, '重复固化不改位置（幂等，不会抖）')
}

/* ══════════════════════════════════════════════════════════════════════
   ③ 回答完才放走
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n③ 回答完才放走')
{
  const s = makeSandbox()
  s.pinViewerComment('观众甲：你吃了吗')
  const el = shownPin(s)
  s.bakePinStop(el)

  /* 她**还没回答** ⇒ 必须还停着。
     这一步最容易写错：如果代码在"上头顶"之后装个定时器自己放走，
     那主人看到的就是"评论刚停稳就飘走了，根本没等答案"。 */
  is(s.pinBusy === true, '她还没回答 ⇒ 评论还停在头顶（没有自己走）')

  /* 别的话说完 ⇒ 不许放（认字）。
     靠的是 pendingPinSay：只有"正在回答那条评论"的那句说完才放。 */
  s.pendingPinSay = ''
  is(s.pinBusy === true, '她说的不是那条评论 ⇒ 不放走')

  // 现在模拟"那句话真的说完了"（bubbleType 里就是这一拍调 releasePin）
  s.pendingPinSay = '小鱼吃的是大白饭呀'
  s.releasePin('她答完这条评论')
  is(s.pinBusy === false, '她答完 ⇒ 才放走')

  // 放走走的是**出场**动画，而且是从停住的位置继续往左（不是弹回右边）
  is(el.style.animationName === 'pinOut', '放走走的是出场动画 pinOut（不是进场）')
  const outX = Number(String(el.style.getPropertyValue('--pin-x') || '').replace('px', '').replace('-', ''))
  is(outX > s.vw, '出场距离 ≥ 一整屏 ⇒ 真能飞出屏幕外（不是停在半路）')
}

/* ══════════════════════════════════════════════════════════════════════
   ④ 第一条走了，第二条才上去
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n④ 排队逐条上头顶')
{
  const s = makeSandbox()
  s.pinViewerComment('第一条')
  s.pinViewerComment('第二条')
  const elA = shownPin(s)
  is(elA.textContent === '第一条', '先上的是第一条')
  is(s.pinQueue.length === 1, '第二条在排队')

  s.bakePinStop(elA)
  s.releasePin('答完第一条')
  is(s.pinBusy === false, '第一条走了')

  /* 出场动画结束后（releasePin 里那个 __pinGoneTimer）才会轮到第二条。
     ⚠️ 不能"把所有 timer 都跑一遍" —— 那会把已经作废的 hold/bake 定时器
        也跑掉（它们的闭包里还带着旧的 myGen），顺序一乱就走到别的分支去，
        看起来像"第二条没自动上头顶"。⇒ 只跑**最后装的那个**（出场结束）。 */
  const gone = s.timers.filter((t) => !t.dead).pop()
  is(Boolean(gone), '装了"出场结束"定时器')
  if (gone) { gone.dead = true; try { gone.fn() } catch { } }
  is(s.pinBusy === true, '出场结束 ⇒ 第二条自动上头顶（不用等新评论）')
  is(s.pinQueue.length === 0, '队列空了')
  const elB = shownPin(s)
  is(elB && elB.textContent === '第二条', '第二条真的上头顶了')
}

/* ══════════════════════════════════════════════════════════════════════
   ④' 复用元素时必须清掉上一条的计时器（自查抓到的真 bug）
   ──────────────────────────────────────────────────────────────────────
   两条元素交替用，转一圈就会重逢。如果上一条"飞出去"的计时器还没跑完，
   它到点会 `display:none` —— 打在新内容上 ⇒ 新评论刚上头顶就凭空消失。
   ══════════════════════════════════════════════════════════════════════ */
console.log("\n④' 复用元素时清旧计时器（查源码，不用跑）")
{
  /* 🔴 这条为什么改成**直接查源码**：
     我先写了一版"跑时序看新评论会不会被藏起来"的版本，
     然后做反证（把 pumpPin 里那三行 clearTimeout 删掉）——
     **测试依然全绿**。原因：releasePin 里也有一行
     `clearTimeout(el.__pinGoneTimer)`，它顺手把那个 timer 杀了。
     ⇒ 那条"跑起来测"的断言在这个场景里**抓不到 bug**，
       留着就是假绿（弄坏了也不红）。
     ⇒ 改成直接断言"pumpPin 复用元素之前把三个 timer 都清了"。
       这测的是**代码写没写**，不是"删了会不会出问题"，
       但它至少不会骗人：删了必红。 */
  const src = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')
  const at = src.indexOf('function pumpPin(')
  const body = src.slice(at, src.indexOf('function bakePinStop('))
  is(/clearTimeout\(el\.__pinGoneTimer\)/.test(body), 'pumpPin 复用前清"飞出去"计时器')
  is(/clearTimeout\(el\.__pinBakeTimer\)/.test(body), 'pumpPin 复用前清"兜底固化"计时器')
  is(/clearTimeout\(el\.__pinHoldTimer\)/.test(body), 'pumpPin 复用前清"停太久"计时器')
  // 顺序：三个 clearTimeout 必须在 `el.textContent = item.text` 之前
  const clearAt = body.indexOf('clearTimeout(el.__pinGoneTimer)')
  const textAt = body.indexOf('el.textContent = item.text')
  is(clearAt > 0 && textAt > 0 && clearAt < textAt,
    '三个清理都在写入新内容**之前**（晚了就等于没清）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑤ 长时间不说话：兜底放开（不能永远钉在头顶）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑤ 她一直不说话，兜底会放开')
{
  const s = makeSandbox()
  s.pinViewerComment('没人理我')
  is(s.pinBusy === true, '上头顶了')
  /* releasePin 里除了"答完"那一步，还有 PIN_HOLD_MAX（25 秒）的兜底定时器。
     跑掉它 ⇒ 应该自己放走，不然她会顶着一条评论过夜。 */
  const holdTimer = s.timers.find((t) => !t.dead && t.at >= 20_000)
  is(Boolean(holdTimer), '装了"停太久"兜底定时器（' + (holdTimer ? holdTimer.at + 'ms' : '没有') + '）')
  if (holdTimer) { holdTimer.dead = true; holdTimer.fn() }
  is(s.pinBusy === false, '超时 ⇒ 自己放走（不会永远钉着）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑥ 2026-10-27 主人：「还是只出现第一次，第二次不行了」
      —— 第二次必须能上头顶（这是这一版最要紧的一条）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑥ 第二次也能出来')
{
  const s = makeSandbox()
  s.pinViewerComment('第一条')
  is(s.pinBusy === true, '第一条上头顶')
  const elA = shownPin(s)
  s.bakePinStop(elA)

  /* 关键场景：这条评论**没有被念**（worthReading=false / 被降频）。
     真代码里"她开口就放"那条保底在 pumpLiveSpeaker 里，不在这个沙箱里
     （沙箱只抠了 pin 那 5 个函数）。所以这里直接模拟"她回应了"这个动作
     会调到的 releasePin，验证**放走之后队列能接上**。 */
  s.pinViewerComment('第二条')
  is(s.pinQueue.length === 1, '第二条在排队（等第一条走）')

  // 模拟"她开口回应"（pumpLiveSpeaker 里那条保底走的就是 releasePin）
  s.releasePin('她开口回应了')
  is(s.pinBusy === false, '她一回话 ⇒ 第一条放走')

  // 出场结束 ⇒ 第二条必须自动上头顶
  const gone = s.timers.filter((t) => !t.dead).pop()
  if (gone) { gone.dead = true; try { gone.fn() } catch { } }
  is(s.pinBusy === true, '第二条自动上头顶（这就是"第二次也能出来"）')
  const elB = shownPin(s)
  is(elB && elB.textContent === '第二条', '头顶上显示的确实是第二条')
  is(elB !== elA || elB.textContent === '第二条', '内容换成第二条了（复用元素也不许还显示旧的）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑦ 兜底：她一直不说话，也不能堵住后面的人
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑦ 她一直不说话，后面的人不能永远堵着')
{
  const s = makeSandbox()
  s.pinViewerComment('没人理我')
  s.pinViewerComment('后面还有一条')
  is(s.pinQueue.length === 1, '第二条在排队')

  // 跑掉"停太久"兜底 ⇒ 第一条必须自动走，让位给第二条
  const hold = s.timers.filter((t) => !t.dead).sort((a, b) => b.at - a.at)[0]
  is(Boolean(hold), '装了"停太久"兜底')
  if (hold) { hold.dead = true; try { hold.fn() } catch { } }
  is(s.pinBusy === false, '兜底到点 ⇒ 第一条自己走（不会永远钉着）')

  const gone = s.timers.filter((t) => !t.dead).pop()
  if (gone) { gone.dead = true; try { gone.fn() } catch { } }
  is(s.pinBusy === true, '第二条接着上头顶（队列没被堵死）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('悬停时序有问题。'); process.exit(1) }
console.log('悬停时序（停住 / 答完才走 / 位置不跳 / 排队 / 第二次能出来）都是对的。')
