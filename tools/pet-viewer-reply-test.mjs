/**
 * tools/pet-viewer-reply-test.mjs —— 观众评论「悬停回答」这条线
 * ============================================================================
 * 主人 2026-10-27 原话（这套设计的**唯一需求来源**）：
 *
 *   「首先保持现在的样子不变，单独加一个观众的评论处理的方式，
 *     可以满屏飘观众评论但是**要回的那句话要飘在小鱼的头上，然后停住，
 *     小鱼回答完才飘走**，小鱼对这个悬在头上的评论依旧要联动满屏弹幕」
 *
 * ## 这句话拆成 6 条能测的规矩
 *   ① **保持现在的样子不变** —— 她自己的弹幕 / 台词 / 模式一行没改
 *   ② **满屏飘观众评论** —— 全屏窗真的能收到并画出来（不是只进队列）
 *   ③ **要回的那条悬在她头上** —— 有独立的一层，停住，不是飞过去
 *   ④ **她回答完才飘走** —— 放走的时机绑在"这句说完"，不是"开始说"，
 *      也不是"随便谁说完一句"
 *   ⑤ **联动满屏弹幕** —— 悬停期间满屏照飘，两件事互不等待
 *   ⑥ **不回的评论照样飘，但不悬停**
 *
 * ## 为什么这些断言要读源码而不是跑起来
 *   页面是 WebView2 里的普通脚本，没有 DOM 环境可跑。
 *   ⇒ 沿用这个仓库既有的做法：**读源码 + 剥注释**，断言"那段逻辑还在、
 *      而且顺序对"。剥注释是关键 —— 注释里也写着一样的词，不剥会假绿。
 *
 * 用法：node tools/pet-viewer-reply-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { worthFloating } from '../lib/live-say.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

/* ══════════════════════════════════════════════════════════════════════
   工具：剥掉注释（**必须**）
   ──────────────────────────────────────────────────────────────────────
   这个仓库的注释密度极高，而且注释里写的就是需求原文 ——
   不剥注释的话，`src.includes('回答完才飘走')` 永远为真（注释里有），
   测试就变成了"检查我有没有把需求抄进注释"，而不是"检查代码。

   ⚠️ 要**按字符扫描**跳字符串，不能直接正则去注释：
      `'pin 放走（' + why` 这种字符串里有括号，
      简单正则会把它当注释开头或结尾，剥出畸形源码（我在别的测试里踩过）。
   ══════════════════════════════════════════════════════════════════════ */
function stripComments(src) {
  let out = ''
  let i = 0
  const n = src.length
  let state = 'code'          // code | line | block | sq | dq | tpl
  while (i < n) {
    const c = src[i]
    const c2 = src[i + 1]
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && c2 === '*') { state = 'block'; i += 2; continue }
      if (c === "'") { state = 'sq'; out += c; i++; continue }
      if (c === '"') { state = 'dq'; out += c; i++; continue }
      if (c === '`') { state = 'tpl'; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c }
      i++; continue
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; i += 2; continue }
      i++; continue
    }
    // 字符串里：只管转义和结束引号
    if (c === '\\') { out += c + (c2 === undefined ? '' : c2); i += 2; continue }
    out += c
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) {
      state = 'code'
    }
    i++
  }
  return out
}

/** 取一个函数/方法的**函数体**（花括号配对，跳过字符串和注释）。找不到返回 '' */
function bodyOf(src, sig) {
  const at = src.indexOf(sig)
  if (at < 0) return ''
  let i = src.indexOf('{', at + sig.length)
  if (i < 0) return ''
  let depth = 0
  const start = i
  let state = 'code'
  for (; i < src.length; i++) {
    const c = src[i]
    const c2 = src[i + 1]
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; i++; continue }
      if (c === '/' && c2 === '*') { state = 'block'; i++; continue }
      if (c === "'") { state = 'sq'; continue }
      if (c === '"') { state = 'dq'; continue }
      if (c === '`') { state = 'tpl'; continue }
      if (c === '{') { depth++; continue }
      if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); continue }
      continue
    }
    if (state === 'line') { if (c === '\n') state = 'code'; continue }
    if (state === 'block') { if (c === '*' && c2 === '/') { state = 'code'; i++ } continue }
    if (c === '\\') { i++; continue }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code'
  }
  return ''
}

const read = (p) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n')

const petJsRaw = read('tools/pet-page/pet.js')
const petJs = stripComments(petJsRaw)
const petCss = stripComments(read('tools/pet-page/pet.css'))
const indexHtml = read('tools/pet-page/index.html')
const danmakuRaw = read('tools/pet-page/danmaku.html')
const hostCsRaw = read('tools/pet-host/PetHost.cs')
const hostCs = stripComments(hostCsRaw)
const indexJs = stripComments(read('index.js'))

console.log('观众评论「悬停回答」这条线\n')

/* ══════════════════════════════════════════════════════════════════════
   ⓪ 过滤：哪条该飘
   ══════════════════════════════════════════════════════════════════════ */
console.log('⓪ 哪条评论该飘（worthFloating）')

is(worthFloating('这条鱼好肥') === true, '正常评论 ⇒ 飘')
is(worthFloating('小鱼今天吃的什么呀') === true, '提问 ⇒ 飘')
is(worthFloating('666') === false, '「666」⇒ 不飘（纯数字）')
is(worthFloating('666666') === false, '「666666」⇒ 不飘')
is(worthFloating('哈哈哈') === false, '「哈哈哈」⇒ 不飘（复读）')
is(worthFloating('哈哈哈哈哈哈') === false, '「哈哈哈哈哈哈」⇒ 不飘')
is(worthFloating('啊啊啊啊') === false, '「啊啊啊啊」⇒ 不飘')
is(worthFloating('G') === false, '单个字母 ⇒ 不飘')
is(worthFloating('[比心][比心]') === false, '纯表情 ⇒ 不飘')
is(worthFloating('@宋浩文') === false, '纯 @ ⇒ 不飘')
is(worthFloating('   ') === false, '空白 ⇒ 不飘')
is(worthFloating('') === false, '空串 ⇒ 不飘')
is(worthFloating('欢迎来到我的直播间') === false, '主播欢迎词 ⇒ 不飘')
is(worthFloating('[比心] 小鱼可爱') === true, '表情 + 有字 ⇒ 飘（别误伤）')
is(worthFloating('23333') === false, '「23333」⇒ 不飘（复读数字）')

/* ══════════════════════════════════════════════════════════════════════
   ① 保持现在的样子不变
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n① 保持现在的样子不变')

is(/const DM_POOL_SIZE = 40/.test(petJs), '她的弹幕池还是 40 条（没被这次改动动过）')
is(/let DM_LANES = 9/.test(petJs) && /function ensureDmLanes\(/.test(petJs), '轨道以 9 为底、按屏幕高度动态算（6~48）')
is(/function emitDanmaku\(item\)/.test(petJs), '她的发射出口 emitDanmaku 还在')
is(/function pumpDanmaku\(/.test(petJs), '她的泵 pumpDanmaku 还在')
is(/function nextDanmakuPhrase\(/.test(petJs), '她的洗牌袋取句 nextDanmakuPhrase 还在')
is(/function speakViaDanmaku\(/.test(petJs), '她的话切片 speakViaDanmaku 还在')
is(/function danmakuPhrasePool\(/.test(petJs), '她的台词池 danmakuPhrasePool 还在')

// 她的发射逻辑里**不许**出现 pin（那是另一条独立通道，不能混进来）
{
  const emit = bodyOf(petJs, 'function emitDanmaku(item)')
  is(emit.length > 200, 'emitDanmaku 函数体取到了（自检：别因为取不到而假绿）')
  is(!/\bpin/i.test(emit), 'emitDanmaku 里没有 pin —— 她的弹幕一行没改')
}

/* ══════════════════════════════════════════════════════════════════════
   ② 要回的那条：悬在她头顶，停住
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n② 要回的那条悬在她头顶')

is(/id="reply-pin"/.test(indexHtml), 'index.html 里有一层 #reply-pin（独立的层，不跟弹幕抢）')
is(/#reply-pin \{/.test(petCss), 'CSS 里有 #reply-pin 的规则')
{
  // 它必须钉在窗口顶部（= 她头顶上方那条气泡带），而不是跟着弹幕跑
  const rule = petCss.slice(petCss.indexOf('#reply-pin {'))
  const head = rule.slice(0, 320)
  is(/position: fixed/.test(head), '#reply-pin 是 fixed')
  is(/top: 0/.test(head), '#reply-pin 贴在窗口最顶（她头顶上方）')
  is(/pointer-events: none/.test(head), '#reply-pin 不吃鼠标（不挡桌面和她）')
}
// 停住 = 进场动画结束就固化位置 ⇒ 必须真有"固化"这个动作
is(/function bakePinStop\(el\)/.test(petJs), '有 bakePinStop：把"飞到位"的位置固化住 = 停住')
{
  const bake = bodyOf(petJs, 'function bakePinStop(el)')
  is(bake.length > 100, 'bakePinStop 函数体取到了')
  is(/el\.style\.animation = 'none'/.test(bake), '停住时把动画撤掉（否则它会继续飞）')
  is(/el\.__pinBaked = true/.test(bake), '停住有幂等标记（重复调用不跳位置）')
}
// 进场结束必须**主动**调到固化，否则它会停在"飞到一半"
{
  const ens = bodyOf(petJs, 'function ensurePinEls()')
  is(/animationend/.test(ens), '监听 animationend')
  is(/pinIn/.test(ens), '只认进场那一段（pinIn）')
  is(/bakePinStop\(el\)/.test(ens), 'animationend 一到就固化 ⇒ 这就是"停住"')
}

/* ══════════════════════════════════════════════════════════════════════
   ③ 她回答完才飘走
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n③ 她回答完才飘走')

is(/function releasePin\(why\)/.test(petJs), '有 releasePin：放走头顶那条')
// ① 放走必须发生在"说完那一拍"，不是 sayIt 开头
{
  const bubble = bodyOf(petJs, 'function bubbleType(text, speed)')
  is(bubble.length > 400, 'bubbleType 函数体取到了')
  /* 🔴 锚点必须是 `if (i < s.length)` —— 不能拿 `bubbleTyping = false` 找：
     那个赋值在函数体里出现**两次**（还有一处是"救回卡住的 typing"的保险），
     indexOf 会命中前面那个保险分支 ⇒ 截出来的窗口里根本没有 releasePin
     ⇒ 断言假红（我自己踩了一次）。                           */
  const branchAt = bubble.indexOf('if (i < s.length)')
  is(branchAt > 0, '找到"还在逐字 / 已经说完"那个分叉')
  const doneBranch = bubble.slice(branchAt)
  /* ⚠️ 这里判"这个分支里有没有放走"，不能写死旧文案
     `releasePin('她答完这条评论')` —— 2026-10-27 改成等语音之后，
     文案变成 `（无语音）/（语音超时）/（语音也放完了）` 三种。 */
  is(/releasePin\(['"]她答完这条评论/.test(doneBranch),
    '说完了才放走 —— 不是"开始说"就放')
  // 而且"还在逐字"那一半**不许**有 releasePin（否则每冒一个字就放一次）
  const typingBranch = bubble.slice(branchAt, doneBranch.indexOf('} else {'))
  is(!/releasePin/.test(typingBranch), '"还在逐字"那一支里没有 releasePin')
}
// ② 只有"她正在回那条评论"的那句说完才算 —— 不能谁说完都放
{
  const bubble = bodyOf(petJs, 'function bubbleType(text, speed)')
  is(/pendingPinSay/.test(bubble), '放走前先认 pendingPinSay（认"哪一句话是回答"）')
  is(/pendingPinSay === s/.test(bubble), '必须是**这一句**说完（字符串相等），不是随便哪句')
}
// ③ sayIt（开始说）里**不许**放走
{
  const say = bodyOf(petJs, 'function sayIt(text, opt = {})')
  is(say.length > 200, 'sayIt 函数体取到了')
  is(!/releasePin/.test(say), 'sayIt（开始回答）里没有 releasePin —— 主人要的是"回答完"')
}
// ④ 念她该念的那句时，把"这是回答"记下来
{
  const spk = bodyOf(petJs, 'function pumpLiveSpeaker()')
  is(spk.length > 100, 'pumpLiveSpeaker 函数体取到了')
  is(/pendingPinSay = text/.test(spk), '念这句之前记下"这就是对头顶那条的回答"')
  // 顺序：先记再 sayIt（先 sayIt 的话，说完那一拍可能比记账更快，永远对不上）
  const recAt = spk.indexOf('pendingPinSay = text')
  const sayAt = spk.indexOf('sayIt(')
  is(recAt > 0 && sayAt > 0 && recAt < sayAt, '记账在 sayIt 之前（顺序反了会永远对不上）')
}

/* ══════════════════════════════════════════════════════════════════════
   ④ 联动满屏弹幕：两件事互不等待
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n④ 悬停期间，满屏弹幕照常飘')

{
  const h = bodyOf(petJs, 'function handleLiveEvent(ev)')
  is(h.length > 200, 'handleLiveEvent 函数体取到了')
  // 飘和悬停**各自独立**：都得有，而且飘在前
  const floatAt = h.indexOf('pushLiveDanmakuText(dmText)')
  const pinAt = h.indexOf('pinViewerComment(')
  is(floatAt > 0, '该飘的照样进她的弹幕队列')
  is(pinAt > 0, '要回的额外悬到头顶（多一步，不是替代）')
  is(floatAt < pinAt, '先飘、后悬 —— 悬停不许把飘挤掉')
  // 关键：悬停**不许** await / return 掉飘那条路
  is(!/await\s+pinViewerComment/.test(h), '悬停不是 await 的（飘不等它）')
}
// 悬停层的指针穿透 ⇒ 她自己的弹幕照样能飞过它
is(/pointer-events: none/.test(petCss), '悬停层整层不吃点击也不挡弹幕')

/* ══════════════════════════════════════════════════════════════════════
   ⑤ 满屏窗：观众评论真的能飘上去
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑤ 全屏窗能画观众评论（不是只进队列）')

{
  const d = stripComments(danmakuRaw.match(/<script>([\s\S]*?)<\/script>/)[1])
  is(/window\.__dmViewer = /.test(d), '全屏窗有 __dmViewer 入口')
  is(/const viewerQ = \[\]/.test(d), '观众评论有自己的队列（抽不回来，不能丢）')
  is(/VIEWER_Q_MAX/.test(d), '队列有上限（否则是"三分钟前的评论现在才飘"）')
  is(/VIEWER_COLOR/.test(d), '观众评论有固定颜色（一眼分清是谁在说）')
  // spawn 必须能报告"发没发出去"，否则队列不知道该不该出队
  const sp = bodyOf(d, 'function spawn(startX, opt)')
  is(sp.length > 500, 'spawn 函数体取到了')
  is(/return true/.test(sp), 'spawn 发成功返回 true')
  is(/return false/.test(sp), 'spawn 发不出去返回 false（轨道满 / 池满）')
  is(/opt\.text/.test(sp), 'spawn 支持从外面传文本（观众评论）')
  is(/opt\.color/.test(sp), 'spawn 支持从外面传颜色')
  // drain 必须看返回值再出队
  const dr = bodyOf(d, 'function drainViewer()')
  is(dr.length > 100, 'drainViewer 函数体取到了')
  is(/!==\s*true/.test(dr) || /===\s*true/.test(dr), '按 spawn 的返回值决定"出不出队"')
  is(/viewerQ\.shift/.test(dr), '真发出去了才出队')
  // 每一拍都要给观众评论机会
  is(/if \(viewerQ\.length\)/.test(d), '每一拍先问"有没有观众评论在等"')
}
{
  // 宿主必须真的把消息转给全屏窗
  is(/pet:viewer:/.test(hostCs), '宿主认 pet:viewer: 这条消息')
  /* 🔴 这里必须断言**完整的调用形式**，不能只 /__dmViewer/ ——
     我第一版就是那么简单，反证时把注入改成 `window.__dmViewerXXX(` 仍然**绿**：
     子串里还带着 `__dmViewer` ⇒ 断言是假的（这条是我反证才抓出来的）。 */
  is(/window\.__dmViewer && window\.__dmViewer\(/.test(hostCs),
    '宿主把它转给全屏窗的 __dmViewer（完整调用形式）')
  const at = hostCs.indexOf('pet:viewer:')
  const seg = hostCs.slice(at, at + 1600)
  is(/DanmakuWv/.test(seg), '转发走的是全屏那个 WebView（不是她自己的窗）')
  is(/CoreWebView2\.ExecuteScriptAsync/.test(seg), '真往那个窗里注了脚本')
  is(/JsString\(vt\)/.test(seg), '评论正文转义后再注入（不然引号会炸掉注入）')
}
{
  // 页面必须真的发出这条消息
  const h = bodyOf(petJs, 'function handleLiveEvent(ev)')
  is(/pet:viewer:/.test(h), '全屏模式下页面把评论发给宿主')
  is(/danmakuMode === 'full'/.test(h), '只在全屏模式下走这条路（局域她自己画）')
  /* 🔴🔴 2026-10-27 自查抓到的真 bug（必须有断言咬住）：
     全屏模式下**不能**再往本窗口的队列推 —— 本窗口弹幕层是关着的，
     pumpDanmaku 一进来就 return ⇒ 推一条积压一条，
     切回局域的那一瞬间会把一堆几分钟前的旧评论放出来（看着像穿越）。
     ⇒ 两条分支必须**互斥**（if 全屏走 postMessage，else 才 push）。 */
  is(/else \{[\s\S]{0,200}pushLiveDanmakuText\(dmText\)/.test(h),
    '全屏 / 局域两条路互斥：全屏不发本窗口队列（否则积压、切回来会炸出一堆旧评论）')
  // 而且 pushLiveDanmakuText 必须在 else 里面，不能继续挂在飘那条路上
  const pushAt = h.indexOf('pushLiveDanmakuText(dmText)')
  const elseAt = h.indexOf('} else {')
  is(pushAt > 0 && elseAt > 0 && pushAt > elseAt,
    'pushLiveDanmakuText 在 else 分支里（不在全屏那条路上）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑥ 不回的评论：飘，但不悬停
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑥ 不回的评论不悬停')

{
  const h = bodyOf(petJs, 'function handleLiveEvent(ev)')
  is(/const needReply = ev\?\.reply === true/.test(h), '悬不悬停看宿主给的 reply 标记')
  is(/if \(dmText && needReply\)/.test(h), '只有 reply=true 才悬停')
  is(/canFloat/.test(h), '该不该飘也看宿主的 float 标记')
  // 悬停必须在 needReply 的条件里 —— 别写成"有 dmText 就悬"
  const pinLine = h.slice(h.indexOf('pinViewerComment(') - 220, h.indexOf('pinViewerComment(') + 60)
  is(/needReply/.test(pinLine), '悬停那一步被 needReply 管着（不是每条都悬）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑦ 宿主：把"要不要回 / 要不要飘"算好交给页面
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑦ 宿主给页面两个标记')

is(/import \{[^}]*worthFloating[^}]*\} from '\.\/lib\/live-say\.mjs(\?v=\d+)?'/.test(indexJs),
  '宿主从 live-say 引入 worthFloating（判据只有一份）')
{
  const at = indexJs.indexOf('reply: Boolean(')
  is(at > 0, '事件里带 reply 标记')
  const seg = indexJs.slice(at, at + 700)
  is(/float: worthFloating/.test(seg), '事件里带 float 标记')
  is(/sayText/.test(indexJs.slice(at - 100, at + 200)), 'reply 的判据是 sayText 非空（有话说 = 要回）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑧ 2026-10-27 主人反馈的三件事
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑧ 主人反馈：速度 / 语音没念完气泡不许没')

/* ── ⑧-1 「观众的评论动得好快啊，你这速度是不是不合理」 ── */
{
  // 局域：观众评论按距离定速（原来跟她的话一样 7~11 秒，窗口窄但全屏会快 5 倍）
  const emit = bodyOf(petJs, 'function emitDanmaku(item)')
  is(/item\.viewer/.test(emit), '局域弹幕认 viewer 标记（观众评论单独定速）')
  is(/dist \/ 0\.55/.test(emit), '观众评论按"每 0.55 屏一秒"定速（不是写死 7~11 秒）')
  is(/Math\.min\(20_000, Math\.max\(9_000/.test(emit), '时长有上下限（别快得看不清 / 慢到堵轨道）')
  // 她自己的台词必须**不受影响**（主人只说了观众评论快）
  is(/item\.strong \? 6800 : \(7 \+ Math\.random\(\) \* 4\) \* 1000/.test(emit),
    '她自己的台词时长原样保留（这次只改观众评论）')
  // 进队列时带 viewer 标记
  const push = bodyOf(petJs, 'function pushLiveDanmakuText(text)')
  is(/viewer: true/.test(push), '观众评论进队列时打了 viewer 标记')

  // 全屏：同样按距离定速
  const d = stripComments(danmakuRaw.match(/<script>([\s\S]*?)<\/script>/)[1])
  is(/dist \/ 0\.55/.test(d), '全屏窗的观众评论也按距离定速')
  is(/opt && opt\.text/.test(d), '全屏窗按"是不是观众评论"分流（她自己的台词不动）')
}

/* ── ⑧-2 「两个字幕模式里的语音没念完之前气泡不要变」 ── */
{
  const bubble = bodyOf(petJs, 'function bubbleType(text, speed)')
  /* 原来的病：写死 6000ms 后就把气泡藏了，完全不管语音。
     ⇒ 现在藏之前必须问 voiceBusy / voiceQueue。 */
  is(/voiceBusy/.test(bubble), '气泡消失前会看"语音是不是还在放"')
  is(/voiceQueue\.length/.test(bubble), '气泡消失前会看"还有没有排队的语音"')
  is(/hideWhenQuiet/.test(bubble), '收敛成一个判据函数（不是散着写）')
  is(/voiceOn && \(voiceBusy \|\| voiceQueue\.length\)/.test(bubble) || /voiceQuiet/.test(bubble),
    '判据：语音开着 +（正在放 或 还有排队）⇒ 不藏')
  // 兜底：音频卡死也不能永远挂着
  is(/30_000/.test(bubble) || /30000/.test(bubble), '有 30 秒上限（音频卡死也不至于永远挂着）')
  // 排队的话必须等语音放完才冒下一句（原来一说完就立刻冒）
  is(/speakQueue\.length/.test(bubble), '排队的话也走同一个判据（音没放完不冒下一句）')
  /* 位置：这段判断必须在**藏气泡那一行之前**。
     如果写在后面，气泡早就藏了，等于没改。
     🔴 2026-11-10：藏气泡从 `display='none'` 改成 `hideBubbleSoft()`（淡出），
        断言跟着改 —— 锚点必须是"真正藏的那一下"，不是旧的实现细节。 */
  const hideAt = bubble.indexOf('hideBubbleSoft')
  const quietAt = bubble.indexOf('hideWhenQuiet')
  is(quietAt > 0 && hideAt > 0 && quietAt < hideAt,
    '"等语音"这段写在藏气泡之前（写晚了等于没改）')
}

/* ── ⑧-3 悬停条的飞行速度 ── */
{
  const pump = bodyOf(petJs, 'function pumpPin()')
  is(/__pinInX \/ 950/.test(pump), '进场速度按屏宽算（不是写死的 0.45 秒）')
  is(/Math\.min\(1\.3, Math\.max\(0\.85/.test(pump), '进场 0.85~1.3 秒（原来 0.57 秒，太快）')
  const outConst = petJs.match(/const\s+PIN_OUT\s*=\s*([0-9.]+)/)
  is(outConst && Number(outConst[1]) >= 1.0, `出场也放慢了（PIN_OUT=${outConst ? outConst[1] : '?'}）`)
}

/* ══════════════════════════════════════════════════════════════════════
   ⑨ 2026-10-27 主人：「还是只出现第一次，第二次不行了」
      真因：放走只认"她说完**正是为它**念的那句"，而大量评论**根本不会被念**
      ⇒ 那条永久占着头顶，第二条全被堵在队列里。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑨ 第二次也能出来（不排队 + 说完才放）')
{
  const spk = bodyOf(petJs, 'function pumpLiveSpeaker()')
  is(spk.length > 100, 'pumpLiveSpeaker 函数体取到了')
  /* 🔴 2026-10-27 主人最终定法：
       「评论的时候要她**说完**才放」
       「为什么会排队？念完之后再抓取最新一条就行了」】
     ⇒ 上一版我加的"她开口即放"已经删掉（那是将就），
       改成"只留最新一条、不排队"——从根上消掉了那个死结。 */
  is(!/releasePin\('她开口回应了'\)/.test(petJs),
    '"开口即放"已删除（主人要的是说完才放）')
  is(/let liveNextSay/.test(petJs), '待念的只留最新一条（不排队）')
  is(/liveNextSay = sayText/.test(petJs), '新评论**覆盖**旧的（不是追加）')
  is(!/liveSayQueue/.test(petJs.replace(/`liveSayQueue`[^\n]*/g, '')),
    '代码里不再有 liveSayQueue 队列（只剩注释里的历史说明）')
  is(/pendingPinSay = text/.test(spk), '"说完"那条判据还在（pendingPinSay 认字）')
  // 必须先记账、再 sayIt
  const recAt = spk.indexOf('pendingPinSay = text')
  const sayAt = spk.indexOf('sayIt(text')
  is(recAt > 0 && sayAt > 0 && recAt < sayAt, '顺序：记账 → sayIt')
  /* 🔴 我改这段时把 sayIt 弄成了**调用两次**（插入时没删旧行）。
     她一句话会被说两遍（第二遍进队列）——这条断言就是钉它的。 */
  is((spk.match(/sayIt\(text/g) || []).length === 1, 'sayIt(text) 只调用一次（不能重复说）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑩ 2026-10-27 主人：「小鱼的气泡什么时候切换，也有问题」
      真因是**我上一版引入的回归**：把"接下一句"和"藏气泡"都塞进 6 秒后的
      定时器里 ⇒ 连着说两句之间硬等 6 秒（原来是有货立刻接，320ms）。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑩ 气泡切换不能被"等语音"拖慢')
{
  const bubble = bodyOf(petJs, 'function bubbleType(text, speed)')
  /* 有排队的话 ⇒ **立刻**接（不等）。判据：speakNextIfAny 在
     setTimeout(hideWhenQuiet, ...) 之前被**直接调用**。
     🔴 2026-11-10：延时从 6000 改成 BUBBLE_LINGER_MS(800)（余韵），
        但"先问有没有下一句、没有再排延时"这个**顺序**一点不能变 ——
        顺序反了就会重演"连着说两句之间硬等"的老 bug。 */
  is(/speakNextIfAny/.test(bubble), '有"接下一句"的独立函数')
  const callAt = bubble.indexOf('if (!speakNextIfAny())')
  const hideAt = bubble.indexOf('setTimeout(hideWhenQuiet, BUBBLE_LINGER_MS)')
  is(callAt > 0 && hideAt > 0 && callAt < hideAt,
    '先**立刻**问有没有下一句，没有再排"延时后藏气泡"（顺序反了就会硬等）')
  // "接下一句"的延时必须是 320ms（原来的值），不能跟着藏气泡的延时走
  /* ⚠️ 这里必须取 speakNextIfAny 的**函数体**再判，
     不能拿 callAt 往后截 600 字 —— 那会把后面的 hideWhenQuiet
     一起圈进来，断言假红。 */
  const nextFnAt = bubble.indexOf('const speakNextIfAny')
  /* ⚠️ 2026-11-21：必须**剥注释**再判 —— 这段函数里的注释写着
     「延时从 6000 改成 BUBBLE_LINGER_MS(800)」，不剥的话
     BUBBLE_LINGER_MS 会从注释里被匹配到 ⇒ 断言假红（不是代码问题）。 */
  const nextFn = stripComments(bubble.slice(nextFnAt, bubble.indexOf('const hideWhenQuiet')))
  is(nextFn.length > 100, 'speakNextIfAny 函数体取到了（自检）')
  is(/}, 320\)/.test(nextFn), '"接下一句"用 320ms（原来就是这个值，不许变慢）')
  is(!/BUBBLE_LINGER_MS/.test(nextFn), '"接下一句"不跟着藏气泡的余韵延时（不能等它才换句）')
  // 语音判据还在（主人上一轮要求的）
  is(/voiceQuiet/.test(bubble), '语音放完的判据还在（上一轮的修复没被这次改回去）')
  is(/30_000/.test(bubble), '30 秒上限还在（音频卡死也不至于永远挂着）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑫ 2026-10-27 主人：「只有气泡出声」
      —— 弹幕碎碎念 / 状态播报 都**不许**出声，只有气泡（sayIt）能出声。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑫ 只有气泡出声')
{
  /* 🔴🔴 这里绕了两圈，记下来免得以后又踩：
     `petJs` 是**剥过注释**的版本（stripComments）——
     所以"这一处是不是在注释里"这种判据永远为假（注释早没了）。

     ⇒ 不要在"注释"上纠缠。只查真正要守的东西：
           · 那三条碎碎念的路里没有 speak
           · sayIt 里有 speak
           · 语音开关的测试音在（那是"证明能出声"，不是碎碎念）
     这才是"只有气泡出声"的全部实质内容；
     不去数全页有几个 speak —— 那个数字受注释残留影响，本来就不该当判据。 */
  const say = bodyOf(petJs, 'function sayIt(text, opt = {})')
  is(/(^|[^.\w])speak\(/.test(say), 'sayIt 里有 speak（气泡说话才出声）')

  /* 2026-11-08：断言跟着实现走 —— 现在开嗓那句是 voiceLine（'开嗓啦～鱼会出声了'），
   *   不再是写死的 '主人，小鱼出声啦'。守的是**同一件事**：开语音时真的调 speak。 */
  is(/const voiceLine = voiceOn \?/.test(petJs) && /if \(voiceOn\) \{[\s\S]{0,200}speak\(voiceLine\)/.test(petJs),
    '语音开关的测试音还在（证明能出声）')

  const danmakuFns = ['function emitDanmaku(item)', 'function pushLiveDanmakuText(text)', 'function pumpDanmaku()']
  for (const sig of danmakuFns) {
    const b = bodyOf(petJs, sig)
    is(b.length > 50, `${sig.split(' ')[1]} 函数体取到了（自检）`)
    is(!/(^|[^.\w])speak\s*\(/.test(b), `${sig.split(' ')[1]} 里没有 speak（弹幕不出声）`)
  }

  // 状态播报（renderActivity）也不许出声
  const act = bodyOf(petJs, 'function renderActivity(text, at)')
  is(act.length > 50, 'renderActivity 函数体取到了（自检）')
  is(!/(^|[^.\w])speak\s*\(/.test(act), 'renderActivity 里没有 speak（状态播报不出声）')
}
console.log('\n⑪ 不排队（只念最新那条）')
{
  /* ① 存的时候是**覆盖**（`=`），不是追加（`push`）。
     追加就会攒起来 ⇒ 又回到"念 20 秒前那句"。 */
  const h = bodyOf(petJs, 'function handleLiveEvent(ev)')
  is(/liveNextSay = sayText/.test(h), '新评论覆盖 liveNextSay（不是 push 进队列）')
  is(!/liveNextSay\.push/.test(h), '没有往 liveNextSay 上 push')

  /* ② 取的时候先清空再念 ⇒ "这期间来的更新的"能重新填上。
     不清的话，她念完会立刻把同一条再念一遍。 */
  const spk = bodyOf(petJs, 'function pumpLiveSpeaker()')
  const takeAt = spk.indexOf('const text = liveNextSay')
  const clearAt = spk.indexOf("liveNextSay = ''")
  is(takeAt > 0 && clearAt > 0 && takeAt < clearAt, '取走之后立刻清空（否则会重复念同一条）')

  /* ③ 她嘴上空着才念 ⇒ 这就是主人要的"念完之后再抓取最新一条"。
     判据是 bubbleTyping / voiceBusy，两个都要（只判一个是漏的）。 */
  is(/bubbleTyping \|\| voiceBusy/.test(spk), '她还在说（逐字 / 语音）⇒ 先不念，等下一拍抓最新的')

  /* ④ 念完立刻再看一眼有没有更新的 —— 不这么做的话，
     下一句要等 2 秒轮询才动（中间有明显停顿）。 */
  is(/if \(liveNextSay\) setTimeout\(pumpLiveSpeaker, 800\)/.test(spk),
    '念完立刻看有没有更新的（有就接着念，不等下一轮轮询）')

  /* ⑤ 停播时清空 —— 否则下次开播第一句念上一场的评论。 */
  is(/liveNextSay = ''/.test(bodyOf(petJs, 'function setLivePolling(on)')),
    '停播时清空待念的（不会念上一场直播的话）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑬ 2026-10-27 主人三条实测反馈（改完没生效，全是真 bug）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑬ 三条实测反馈')

/* ── ① 「小鱼没有念完自己的话，观众的评论就消失了」 ──
   真因：放走挂在**逐字冒完**那一拍，可"说完"是**语音放完**。
   逐字 1.4 秒就完了，语音还要好几秒 ⇒ 评论早飞了、声音还在响。 */
{
  const bubble = bodyOf(petJs, 'function bubbleType(text, speed)')
  is(/finishPin/.test(bubble), '收敛成一个"等语音"的函数 finishPin（不是散着写）')
  /* ⚠️ 必须取 finishPin 的**函数体**再判，不能拿 indexOf("releasePin('她答完")
     往前截——那样窗口会截偏（我第一版就这么写，4 条断言假红）。 */
  const fnAt = bubble.indexOf('const finishPin = () => {')
  const fn = bubble.slice(fnAt, bubble.indexOf('finishPin()', fnAt))
  is(fn.length > 100, 'finishPin 函数体取到了（自检）')
  is(/voiceBusy/.test(fn), '放走前会等语音放完（不只看逐字冒完）')
  is(/voiceQueue\.length/.test(fn), '放走前会看还有没有排队的语音')
  is(/30_000|30000/.test(fn), '语音卡死有 30 秒上限（不能永远钉着）')
  // 语音关着 ⇒ 不用等（否则关了语音也要等 30 秒）
  is(/if \(!voiceOn\)/.test(fn), '语音关着就不等（立刻放）')
  // 它必须在"逐字冒完"那一拍被调用（不是开头）
  const doneAt = bubble.indexOf('bubbleTyping = false\n      talkTgt = 0')
  is(doneAt > 0 && fnAt > doneAt, 'finishPin 定义在"说完了"那一拍（不是 sayIt 开头）')
}

/* ── ② 「平时的碎碎念没有语音」⇒ 主人要碎碎念也念出来 ── */
{
  const act = bodyOf(petJs, 'function renderActivity(text, at)')
  is(act.length > 200, 'renderActivity 函数体取到了')
  is(/sayIt\(text/.test(act), '碎碎念走 sayIt（气泡冒字 + 语音 + 表情一起动）')
  is(/chatter: true/.test(act), '标记成 chatter（让 sayIt 知道这是碎碎念）')
  // 关键：她正说着时不许用碎碎念顶掉
  is(/bubbleTyping \|\| voiceBusy/.test(act), '她嘴上忙时碎碎念不抢（不能打断她的话）')
  is(/tooLong|length > 40/.test(act), '太长的 activity 不出声（有些状态源塞整段日志）')
  // sayIt 里也要有 chatter 的保护（双保险：调用点 + 入口都判）
  const say = bodyOf(petJs, 'function sayIt(text, opt = {})')
  is(/opt\.chatter && \(bubbleTyping \|\| voiceBusy[^)]*\)/.test(say),
    'sayIt 入口自己也判 chatter（不靠调用点自觉）')
}

/* ── ③ 「文本输入后而且小鱼没有回应我」 ──
   真因：`setLivePolling` 在字幕模式同步**之前**执行，用的是页面内存里的旧值
   ⇒ 页面刚起来那一拍，直播间模式下轮询根本没开 ⇒ 注入的评论没人取。 */
{
  const poll = petJs.slice(petJs.indexOf('setInterval(() => {'))
  const syncAt = poll.indexOf("const wantSub =")
  const pollAt = poll.indexOf("if (subtitleMode === 'live') setLivePolling(true)")
  is(syncAt > 0, '找到字幕模式同步那一段')
  is(pollAt > 0, '找到"要不要开直播轮询"那一段')
  is(syncAt < pollAt,
    '轮询开关在**字幕模式同步之后**（否则页面刚起来会拿旧值判断 ⇒ 轮询不开）')
  // 确认它不在同步之前还留着一份（留两份就会有一份用错值）
  const beforeSync = poll.slice(0, syncAt)
  is(!/if \(subtitleMode === 'live'\) setLivePolling\(true\)/.test(beforeSync),
    '同步之前没有残留的旧判断（有的话会先按错值跑一次）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑭ 2026-10-27 主人：「碎碎念有声音了，嘴巴也要动」
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑭ 有声音时嘴也要动')
{
  const m = bodyOf(petJs, 'function mouthFromChar(ch)')
  is(m.length > 60, 'mouthFromChar 函数体取到了')
  /* ⚠️ 2026-11-21：必须**剥注释**再判 —— 函数体开头的注释里就写着
     「以前 `if (voiceOn) return` 把逐字这层完全关掉」，不剥的话这句话
     会被当成"代码里还有 if (voiceOn) return" ⇒ 断言假红（不是代码问题）。 */
  const mCode = stripComments(m)
  is(!/if \(voiceOn\) return/.test(mCode), 'mouthFromChar 不再因为 voiceOn 就 return（否则嘴僵住）')
  is(/talkTgt = 0\.35/.test(mCode), '逐字仍然会给 talkTgt 赋值（假口型兜底）')

  /* 主循环里也不许"语音开着就整个跳过"假口型 ——
     要改成两层取大：RMS 有值就盖过假口型，RMS 没值假口型顶上。 */
  const tk = bodyOf(petJs, 'function tickTargets(t, dt)')
  is(tk.length > 500, 'tickTargets 函数体取到了')
  /* ⚠️ 判据要**结构性的**，不能判注释文字 ——
     `petJs` 已经剥过注释，注释里的 "// 有语音" 根本不存在
     ⇒ 拿那串文字做正则，反证时永远不红（我第一版就是这样，假断言）。
     真正的结构判据：`talkTgt = 0` 的那两个判断前面
     **不许**再有一个 `if (voiceOn ...) { }` 把它整个包住。
     换个等价说法：`talkV +=` 之前的那段里，`nowMs < mouthHoldUntil`
     必须是**第一个** if（前面不能有别的东西抢先吞掉它）。 */
  const gateAt = tk.indexOf('const nowMs = Date.now()')
  const holdAt = tk.indexOf('nowMs < mouthHoldUntil')
  const voiceGate = tk.slice(gateAt, holdAt)
  is(gateAt > 0 && holdAt > 0 && holdAt > gateAt, '找到"气口判断"那一行')
  is(!/if \(voiceOn/.test(voiceGate),
    '气口判断前面**没有** voiceOn 的分支抢先吞掉它（有就是"语音开着嘴不动"）')
  is(/tgt\.mouthOpen = Math\.max\(tgt\.mouthOpen, talkV, envOpen\)/.test(tk),
    '两层取大：talkV（逐字）与 envOpen（音频）谁大用谁')
  // 气口要合嘴、没说话要闭嘴（这两条不能被改没）
  is(/nowMs < mouthHoldUntil/.test(tk), '气口仍然合嘴')
  is(/nowMs > talkUntil/.test(tk), '没在说话仍然闭嘴')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑮ 2026-10-27 主人：「她念了两次，她说，发呆，发呆也很重要哦」
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑮ 碎碎念不许念两次')
{
  const act = bodyOf(petJs, 'function renderActivity(text, at)')
  is(act.length > 400, 'renderActivity 函数体取到了')

  /* 真因：只有 `text === curActivity` 这一条，它只挡**紧挨着**的重复。
     实际顺序常是：推A ⇒ 推B ⇒ 又推回A ⇒ A 被念第二遍。
     ⇒ 必须有"最近念过的一批"，不是只记一句。 */
  is(/ACTIVITY_SPOKEN_RECENT/.test(petJs), '有"最近念过"的记录表（不是只记一句）')
  is(/ACTIVITY_SPOKEN_MAX/.test(petJs), '记录表有上限（否则无限涨）')
  is(/if \(activityRecentlySpoken\(text\)(?:\)| &&)/.test(act),
    '见到"最近念过的"就跳过（call 源例外，保证每通电话开场白）')
  is(/markActivitySpoken\(text\)/.test(act), '念完记一笔')

  /* 顺序：必须"先判重、再念"。反了就等于没防。 */
  const checkAt = act.indexOf('activityRecentlySpoken(text)')
  const sayAt = act.indexOf('sayIt(text')
  const markAt = act.indexOf('markActivitySpoken(text)')
  is(checkAt > 0 && sayAt > 0 && checkAt < sayAt, '判重在念之前（反了等于没防）')
  is(markAt > sayAt, '记一笔在念之后（先记后念的话，念失败就永远不念了）')

  /* 只记"真的念出来"的那句 —— 没念的（她正忙 / 太长）不记，
     否则那句永远没机会念。 */
  const beforeSay = act.slice(0, sayAt)
  is(!/markActivitySpoken/.test(beforeSay), '没走到"念"就不记（那句下次还有机会）')

  /* ⭐ 2026-11-14 主人实测：找豆姐的回答由回话通道念过一遍，
     16 秒后 state 轮询又把同一条 activity 当碎碎念念了第二遍。
     ⇒ 回话通道去重时也必须把 curActivity 更新掉，不能只 return。 */
  const replyDedupeAt = act.indexOf('lastReplyText && normSayText(text)')
  const replyDedupe = replyDedupeAt >= 0 ? act.slice(replyDedupeAt, replyDedupeAt + 700) : ''
  is(/curActivity = text/.test(replyDedupe),
    '回话通道念过的同一句，在 activity 通道也要记为当前句（否则 15 秒后再念）')

  /* ⭐ 2026-11-14 第二通电话开场白被“最近念过”环吞掉：call 源必须能重复说。 */
  is(/activityRecentlySpoken\(text\) && !\(callModeOn && actSrc === 'call'\)/.test(act),
    '通话 call 源不受“最近念过”环限制（每通电话的开场白都要能说）')

  // 连续重复那条也要留着（更省事的第一道闸）
  /* 2026-11-08：实现改成了多行 if（要顺手刷新 curActivityAt），
   *   断言跟着放宽成「先比 text === curActivity，再 return」。 */
  is(/if \(text === curActivity\) \{[\s\S]{0,300}?\breturn\b/.test(act),
    '连续重复仍然当场 return（第一道闸）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
