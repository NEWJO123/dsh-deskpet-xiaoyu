/**
 * tools/pet-live-test.mjs —— 直播弹幕接进桌宠的**接线规矩**
 * ============================================================================
 * 主人原话（2026-10-26）：
 *   「我现在想要的只是获取直播间的，评论跟礼物，然后转发到我们的文本框就行了，
 *     我们自己自带弹幕跟语音输入输出呀，**注意每次输入要等上一条语音说完**」
 *   后来又加了：「重新设计弹幕，面对的对象是社会上形形色色的人」
 *
 * ## 这个测试守什么
 *   ① **合成在宿主那边**（lib/live-say.mjs）—— 页面是普通脚本，拿不到 lib/*.mjs
 *   ② **弹幕那句 / 她念的那句分开**（dmText / sayText）——
 *      观众的话是**素材**，不是她的台词（之前搞成一样的 ⇒ 等于替陌生人传话）
 *   ③ **弹幕走她自己的弹幕队列**（dmQueue + pumpDanmaku），不插队
 *   ④ **念的那条走唯一入口 sayIt()**（字幕/嘴型/语音四路一起动）
 *   ⑤ **念完上一条才念下一条**（bubbleTyping / voiceBusy 两个已有状态）
 *   ⑥ **待念队列有上限**（不能让她的嘴欠一堆债）
 *   ⑦ **位点只进不退**（念失败也不重复念）
 *   ⑧ **桌宠不认插件名**（只认宿主给的接口形状）
 *   ⑨ **内容不进状态文件**（状态文件每 10 秒重写，弹幕塞进去会被覆盖）
 *
 * ## 反向验证（这个测试真的能红）
 *   把 pet.js 里的 sayIt(text, …) 换成 bubble(…) ⇒ ④ 会红；
 *   去掉 bubbleTyping || voiceBusy 那个判断 ⇒ ⑤ 会红；
 *   宿主里把 dmText / sayText 合成成同一个 ⇒ ② 会红。
 *
 * 用法：node tools/pet-live-test.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const petjs = readIf(join(root, 'tools', 'pet-page', 'pet.js'))
const idx = readIf(join(root, 'index.js'))
/**
 * 去掉注释再断言。
 * 🔴 为什么：我们要查的是"代码里有没有写死别人的家目录"，
 *    但解释性注释里天然会出现这些词（"原来在 /api/douyin-duty"）——
 *    不去注释就会把**正确的注释**判成违规（这是假失败，比漏测更糟）。
 */
const stripComments = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
const idxCode = stripComments(idx)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('直播弹幕接进桌宠\n')

/* ① 合成在宿主那边（页面是普通脚本，拿不到 lib） */
{
  if (/makeLiveComposer/.test(idx)) ok('宿主 import 了 makeLiveComposer（合成在宿主做）')
  else bad('宿主没有 makeLiveComposer ⇒ 页面没法做合成（它是普通脚本）')
  if (/live-say\.mjs/.test(idx)) ok('宿主引的是 lib/live-say.mjs')
  else bad('宿主没引 lib/live-say.mjs')
  // 页面**不该**自己写敏感词表（那是引擎的活，页面只负责画）
  const petCode = stripComments(petjs)
  if (!/傻逼|代刷|加微信/.test(petCode)) ok('敏感词表不在页面里（只在那一个地方）')
  else bad('页面里也有敏感词表 ⇒ 两处会走偏')
}

/* ② 弹幕那句 / 她念的那句分开 */
{
  if (/dmText/.test(petjs) && /sayText/.test(petjs)) ok('页面认得 dmText（弹幕那句）和 sayText（她念的那句）')
  else bad('页面没有区分 dmText / sayText ⇒ 弹幕和台词会搞成一样的')
  // 宿主那边两条要分开产出
  if (/dmText/.test(idx) && /sayText/.test(idx)) ok('宿主分开产出 dmText / sayText')
  else bad('宿主没分开产出两条')
}

/* ③ 弹幕走她自己的弹幕队列 */
{
  if (/dmQueue\.push/.test(petjs)) ok('直播弹幕进 dmQueue（她自己的队列，不插队）')
  else bad('直播弹幕没进 dmQueue')
  if (/pumpDanmaku\(\)/.test(petjs)) ok('推完就泵一下（弹幕会真的飘出去）')
  else bad('推完没泵弹幕')
  /* ⚠️ 上面两条是**全文件**搜的，会被别处同名代码顶住 ⇒ 这里再查一次**直播那段里**的。
   *   （反向验证时发现：把 handleLiveEvent 里的 dmQueue.push 去掉，测试居然没红
   *    —— 因为页面别处也有 dmQueue.push ⇒ 假摆设。） */
  const live = petjs.match(/function handleLiveEvent[\s\S]*?\n}/)
  if (!live) bad('找不到 handleLiveEvent')
  /* ⚠️ 2026-10-26：入队那行后来**抽成了 pushLiveDanmakuText()**
   *   （因为直播间模式下要复用它推"给观众看的那套"）
   *   ⇒ 现在要查两处：handleLiveEvent 有没有调它 + 它有没有真的入队。 */
  else if (/pushLiveDanmakuText\(/.test(live[0])) ok('handleLiveEvent 里调了 pushLiveDanmakuText')
  else bad('handleLiveEvent 里没有 pushLiveDanmakuText ⇒ 直播弹幕不会飘')
  const push = petjs.match(/function pushLiveDanmakuText[\s\S]*?\n}/)
  if (!push) bad('找不到 pushLiveDanmakuText')
  else if (/dmQueue\.push/.test(push[0])) ok('pushLiveDanmakuText 里确实进了 dmQueue')
  else bad('pushLiveDanmakuText 里没有 dmQueue.push ⇒ 直播弹幕不会飘')
}

/* ④ 念的那条走唯一入口 sayIt */
{
  if (/pumpLiveSpeaker/.test(petjs)) ok('有 pumpLiveSpeaker（她念的那条的出口）')
  else bad('没有 pumpLiveSpeaker')
  const fn = petjs.match(/function pumpLiveSpeaker[\s\S]*?\n}/)
  if (!fn) bad('找不到 pumpLiveSpeaker 的实现')
  else if (/sayIt\(/.test(fn[0])) ok('她念的那条走 sayIt()（字幕/嘴型/语音一起动）')
  else bad('pumpLiveSpeaker 没有走 sayIt() ⇒ 字幕/嘴型/语音会对不上')
}

/* ⑤ 念完上一条才念下一条 */
{
  const fn = petjs.match(/function pumpLiveSpeaker[\s\S]*?\n}/)
  if (!fn) bad('找不到 pumpLiveSpeaker')
  else if (/bubbleTyping/.test(fn[0]) && /voiceBusy/.test(fn[0])) {
    ok('判断"她还在说"用的是已有状态（bubbleTyping / voiceBusy）')
  } else bad('没判断她是否还在说 ⇒ 会叠着念')
  // 语音串行本身交给 pet-live-voice-test.mjs 真跑
  if (existsSync(join(root, 'tools', 'pet-live-voice-test.mjs'))) {
    ok('语音串行交给 pet-live-voice-test.mjs 真跑（不靠 grep 猜）')
  } else {
    bad('缺 pet-live-voice-test.mjs ⇒ 语音串行没人验')
  }
}

/* ⑥ 待念的话**不排队**，只留最新一条
   ──────────────────────────────────────────────────────────────────
   🔴 2026-10-27 主人：「为什么会排队？念完之后再抓取最新一条就行了，
      没最新的才依次读取」
   ⇒ 原来这条断言是"队列要有限上限（LIVE_SAY_MAX）"，
     那是我上一版的设计 —— 先攒起来再丢最旧的，等于白干。
     现在改成：**只留一条最新的**（liveNextSay，覆盖式），根本不存在积压。
   ⇒ 断言跟着改：要有一条 `let liveNextSay`，而且**不许**再有队列。 */
{
  if (/let liveNextSay/.test(petjs)) ok('只留最新一条（liveNextSay）—— 不排队')
  else bad('没有 liveNextSay ⇒ 又回到排队那条路上了')
  if (!/liveSayQueue\.push/.test(petjs)) ok('不再往队列里 push（攒起来再丢最旧的最荒唐）')
  else bad('还在 push 队列 ⇒ 又积压了')
  // 覆盖而不是追加：赋值必须是 `liveNextSay = sayText`
  if (/liveNextSay = sayText/.test(petjs)) ok('新来的**覆盖**旧的（旧的自然作废，已过时）')
  else bad('不是覆盖 ⇒ 旧评论还会被念出来')
}

/* ⑦ 位点只进不退 */
{
  if (/liveSeq/.test(petjs)) ok('有位点 liveSeq（不会重复念同一条）')
  else bad('没有 liveSeq ⇒ 同一条弹幕会被念好几遍')
  if (/if \(seq > liveSeq\) liveSeq = seq/.test(petjs)) ok('位点只往前推（念失败也不回退）')
  else bad('位点推进的写法不对 ⇒ 可能重复念')
}

/* ⑧ 桌宠不认插件名 */
{
  if (/\/pet\/live/.test(petjs)) ok('页面通过 /pet/live 取直播事件（不直接连别的插件）')
  else bad('页面没有通过 /pet/live 取事件')
  if (/liveFeedOf/.test(idx)) ok('宿主有 liveFeedOf()（只认形状不认插件名）')
  else bad('宿主没有 liveFeedOf()')
  // 🔴 桌宠侧不许出现 douyin 字样去读它的家目录（拆分时定的规矩）
  const bad_hits = (idxCode.match(/douyin-duty|douyin_scroll|dsh-data[\\/]douyin/g) || [])
  if (!bad_hits.length) ok('桌宠侧没有写死抖音的家目录路径')
  else bad(`桌宠侧出现了抖音的路径：${bad_hits.slice(0, 3).join(', ')}`)
}

/* ⑨ 内容不进状态文件 */
{
  if (/live:/.test(idx) && /liveFeedOf/.test(idx)) ok('状态文件只报「有没有源」（live 标志）')
  else bad('状态文件里没有 live 标志')
  /* ⭐ 2026-11-05 双桌宠：状态文件名改成按实例选的 wsFile。 */
  const winState = idx.match(/const writeWinState[\s\S]*?writeJson\(wsFile, next\)/)
  if (!winState) bad('找不到 writeWinState')
  else if (!/events/.test(winState[0])) ok('状态文件里没有塞事件内容（它每 10 秒重写，会被覆盖）')
  else bad('状态文件里塞了事件内容 ⇒ 会被 keeper 覆盖掉')
}

/* ⑩ 话术库在（对谁都合适的那些话） */
{
  const liveFile = join(root, 'personas', 'live', 'phrases.json')
  if (existsSync(liveFile)) {
    ok('话术库在 personas/live/phrases.json')
    try {
      const doc = JSON.parse(readFileSync(liveFile, 'utf8'))
      const n = (doc.stories || []).length
      if (n >= 10) ok(`故事 ${n} 条（一轮下来不重样）`)
      else bad(`故事太少（${n} 条）`)
    } catch (e) { bad('phrases.json 解析失败：' + e.message) }
  } else bad('缺 personas/live/phrases.json（她没话说了）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('直播这条线通了。')
