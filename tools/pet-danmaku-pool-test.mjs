/**
 * tools/pet-danmaku-pool-test.mjs —— 弹幕**飘什么文字**跟字幕模式走
 * ============================================================================
 * 主人原话（2026-10-26）：
 *   「现在是默认模式，直播间模式，这两个要有按钮，
 *     右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」
 *   「我说的直播间模式只是**换个不同文字的弹幕模式**，
 *     你我现在点了直播间模式，为什么还有**主人的字眼**，
 *     这是bug吗还是没生效」
 *
 * ## 真因（主人当场抓到的）
 *   弹幕池 `danmakuPhrasePool()` 原来**只装她自己那套话**
 *   （personas/*.json 的 danmaku + 各状态台词）——
 *   那些全是**对着主人说的**（"主人加油呀～""不要熬夜呀主人"）。
 *   ⇒ 切到直播间模式，飘的还是这些 ⇒ 观众看着满屏"主人"。
 *   ⇒ **不是没生效，是模式根本没接到弹幕池上**。
 *
 * ## 这个测试守什么
 *   ① **普通模式** ⇒ 弹幕池是她自己那套（可以有"主人"）
 *   ② **直播间模式** ⇒ 弹幕池是 personas/live/phrases.json 那套，**一个"主人"都没有**
 *   ③ **局域 + 全屏**两个实现都要改（它们是**两套代码**！改一处漏一处）
 *      —— 全屏弹幕窗（danmaku.html）不加载 pet.js ⇒ 它自己也要认模式
 *   ④ 全屏弹幕窗要能收到字幕模式（宿主推过去）
 *
 * ## 反向验证
 *   把 pet.js 里的 `if (subtitleMode === 'live')` 那段删掉 ⇒ ② 会红。
 *
 * 用法：node tools/pet-danmaku-pool-test.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const petjs = readIf(join(root, 'tools', 'pet-page', 'pet.js'))
const dmhtml = readIf(join(root, 'tools', 'pet-page', 'danmaku.html'))
const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const stripComments = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('弹幕飘什么文字（跟字幕模式走）\n')

/* ── ① 直播话术库本身：一个"主人"都不能有 ── */
{
  const liveFile = join(root, 'personas', 'live', 'phrases.json')
  if (!existsSync(liveFile)) { bad('缺 personas/live/phrases.json') }
  else {
    const doc = JSON.parse(readFileSync(liveFile, 'utf8'))
    const all = [
      ...(doc.thanks || []), ...(doc.stories || []), ...(doc.care || []),
      ...(doc.chatReply || []), ...(doc.storyLead || []), ...(doc.careAll || []),
      ...(doc.chatter || []), ...(doc.giftThanks || []),
    ]
    const hits = all.filter((t) => t.includes('主人'))
    if (!hits.length) ok(`直播话术库 ${all.length} 条，一个"主人"都没有`)
    else bad(`直播话术库里有 ${hits.length} 条带"主人"：${hits.slice(0, 2).join('、')}`)
    // 直播间模式的弹幕池用得到这些
    for (const k of ['chatReply', 'thanks', 'stories', 'care']) {
      if (Array.isArray(doc[k]) && doc[k].length) ok(`话术库有 ${k}（${doc[k].length} 条）`)
      else bad(`话术库缺 ${k}`)
    }
    if (Array.isArray(doc.careAll) && doc.careAll.length >= 20) {
      ok(`话术库有 careAll（${doc.careAll.length} 条，主动关心大家）`)
    } else bad('话术库缺 careAll / 条数不够（应 ≥20）')
    /* ⭐ 2026-10-28 主人：「普通模式怎么关心的，照搬过来，把主人改成哥哥姐姐们」
       ⇒ 普通模式 INFP 的 danmaku 20 条 + quip 里那条喝水，必须都能在 careAll 找到。 */
    const infp = JSON.parse(readFileSync(join(root, 'personas', 'infp.json'), 'utf8'))
    const normalCare = [
      ...(infp.danmaku || []),
      ...((infp.lines?.quip || []).filter((t) => /喝水|照顾|休息|熬夜|眼睛|肩膀|吃饭|衣服|慢慢/.test(t))),
    ]
    const expected = normalCare.map((t) => String(t).replace(/主人/g, '哥哥姐姐们'))
    const missing = expected.filter((t) => !(doc.careAll || []).includes(t))
    if (expected.length && !missing.length) {
      ok(`careAll 照搬普通模式关心句 ${expected.length} 条（主人→哥哥姐姐们）`)
    } else bad(`careAll 少了 ${missing.length} 条普通模式关心句：${missing.slice(0, 2).join('、')}`)
  }
}

/* ── ② 局域弹幕（pet.js）：池子跟模式走 ── */
{
  const pool = petjs.match(/function danmakuPhrasePool\(\) \{[\s\S]*?\n\}/)
  if (!pool) bad('找不到 danmakuPhrasePool')
  else {
    const body = pool[0]
    if (/subtitleMode === 'live'/.test(body)) ok('局域弹幕池认字幕模式')
    else bad('局域弹幕池不认字幕模式 ⇒ 切了也是同一套话')
    // 直播间那一支必须用 liveDocCache（= personas/live/phrases.json）
    if (/liveDocCache\(\)/.test(body)) ok('直播间模式用 liveDocCache（personas/live/phrases.json 那套）')
    else bad('直播间模式没用 liveDocCache')
    // ⚠️ 关键：直播间那一支**不能**混 idle/watch/run 那些状态台词
    //    （那些也是对主人说的："主人在忙吗…"）
    const liveBranch = body.match(/if \(subtitleMode === 'live'\) \{[\s\S]*?\n  \}/)
    if (!liveBranch) bad('找不到直播间那一支')
    else {
      const lb = liveBranch[0]
      if (!/idle/.test(lb) && !/watch/.test(lb)) ok('直播间模式不混状态台词（那些含"主人"）')
      else bad('直播间模式混了 idle/watch 状态台词 ⇒ 又会漏"主人"')
    }
  }
}

/* ── ③ 全屏弹幕窗（danmaku.html）：它是**另一套实现** ── */
{
  if (/LIVE_LINES/.test(dmhtml)) ok('全屏弹幕窗有直播话术池 LIVE_LINES')
  else bad('全屏弹幕窗没有直播话术池 ⇒ 全屏还是满屏"主人"')
  /* ⚠️ 下面两条要**卡在具体那几行**上，不能全文件搜 ——
   *   全文件搜的话，把 danmaku.html 里的那行改坏，测试照样过
   *   （文件里别处还有 liveDoc / subtitleMode 这些词）⇒ 假摆设。 */
  // ① 取弹幕的那一行
  const linePick = dmhtml.match(/const lines = [\s\S]*?\n/)
  if (!linePick) bad('全屏弹幕窗里找不到取弹幕的那一行')
  else if (/subtitleMode === 'live'/.test(linePick[0]) && /LIVE_LINES/.test(linePick[0])) {
    ok('全屏弹幕窗取弹幕时按模式分流')
  } else bad('全屏弹幕窗取弹幕时没按模式分流 ⇒ 全屏还是满屏"主人"')

  // ② 拉 liveDoc 的那一段
  // ⚠️ 2026-10-27：函数签名加了 keepSub 参数（宿主推来的模式优先），
  //    所以这里不能写死 `()`，要认参数。
  const loader = dmhtml.match(/async function loadServerLines\([^)]*\) \{[\s\S]*?\n  \}/)
  if (!loader) bad('全屏弹幕窗里找不到 loadServerLines')
  else if (/liveDoc/.test(loader[0]) && /LIVE_LINES/.test(loader[0])) {
    ok('全屏弹幕窗会拉 liveDoc 并灌进 LIVE_LINES')
  } else bad('全屏弹幕窗不拉 liveDoc（拉到了也没灌进 LIVE_LINES）')

  // __dmSetMode 要收第三个参数（字幕模式）
  if (/__dmSetMode = \(m, p, sub\)/.test(dmhtml)) ok('__dmSetMode 收第三个参数（字幕模式）')
  else bad('__dmSetMode 没收字幕模式 ⇒ 宿主推了也接不住')
}

/* ── ④ 宿主把字幕模式推给全屏窗 ── */
{
  /* ⚠️ 要卡在 PushDanmakuMode 这个函数体里 —— 全文件搜 JsString(sub)
   *   会命中别处 ⇒ 假摆设。
   *   ⚠️ 而且这个函数的 `try { ... } catch { }` 里有**嵌套的花括号** ⇒
   *   用 `\n    \}` 去截会截早 ⇒ 改成按行截（到下一个 "static " 之前）。 */
  const pushStart = host.indexOf('static void PushDanmakuMode()')
  if (pushStart < 0) bad('找不到 PushDanmakuMode')
  else {
    const nextStatic = host.indexOf('static ', pushStart + 10)
    const push = host.slice(pushStart, nextStatic > 0 ? nextStatic : pushStart + 1500)
    if (/JsString\(sub\)/.test(push)) ok('宿主把字幕模式推给全屏弹幕窗')
    else bad('宿主没推字幕模式给全屏窗')
  }

  // 切模式时也要推一次（不然开着全屏时切了不生效）
  const msgStart = host.indexOf('else if (msg.StartsWith("pet:subtitle:"))')
  if (msgStart < 0) bad('宿主没处理 pet:subtitle 消息')
  else {
    const seg = host.slice(msgStart, msgStart + 700)
    if (/PushDanmakuMode\(\)/.test(seg)) ok('切模式时会重新推给全屏窗（开着全屏也能生效）')
    else bad('切模式没重新推给全屏窗')
  }
}

/* ── ⑤ 两种模式的话术不能串 ── */
{
  // 普通模式那套**可以有**"主人"（那是对主人说的）
  const infp = JSON.parse(readFileSync(join(root, 'personas', 'infp.json'), 'utf8'))
  const normal = [...(infp.danmaku || []), ...(infp.lines?.danmaku || [])]
  if (normal.some((t) => t.includes('主人'))) ok('普通模式那套照旧有"主人"（那是对主人说的）')
  else bad('普通模式那套没有"主人"了 ⇒ 跟主人说的话变了味道')

  // 毒舌模式（ENTP）的直播弹幕/关心句也必须是本鱼口吻
  const entp = JSON.parse(readFileSync(join(root, 'personas', 'entp.json'), 'utf8'))
  const entpLive = entp.live && Array.isArray(entp.live.careAll) ? entp.live.careAll : []
  if (entpLive.some((t) => /本鱼|别老|别刷屏|别饿着|坐直/.test(t))) {
    ok(`ENTP 直播关心句是毒舌口吻（${entpLive.length} 条）`)
  } else bad('ENTP 直播关心句不是本鱼口吻')

  /* 每个人格：直播关心句够用、不带"主人"、也别跟自己的碎碎念一字不差
     （两套都是一句句飘/念出来的，重复 = 观众十分钟听同一句话两遍） */
  const norm = (s) => String(s).replace(/[。！？～…，,.!?~、\s]/g, '')
  for (const id of ['infp', 'entp', 'esfp', 'istj']) {
    const p = JSON.parse(readFileSync(join(root, 'personas', id + '.json'), 'utf8'))
    const l = p.live || {}
    const ca = Array.isArray(l.careAll) ? l.careAll : []
    const ch = new Set((Array.isArray(l.chatter) ? l.chatter : []).map(norm))
    const dup = ca.filter((t) => ch.has(norm(t)))
    const zhu = ca.filter((t) => t.includes('主人'))
    if (ca.length >= 8 && !dup.length && !zhu.length) {
      ok(`${id} 直播关心句 ${ca.length} 条：够用、不重样、不带"主人"`)
    } else {
      bad(`${id} 直播关心句有问题（${ca.length} 条 / 重复 ${dup.length} / 带主人 ${zhu.length}）`)
    }
  }

  /* 🔴 2026-10-28：换池子的**时机**也得对。
     状态每 2 秒重新 parse 一次 ⇒ 比"对象身份"永远判成"变了"
     ⇒ 弹幕池每 2 秒被倒空重铺（洗牌袋走不完一轮，翻来覆去那几句）。
     实测 trace：每 2 秒一条「弹幕池换新」。⇒ 必须比内容指纹 __ph。 */
  const petCode = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  /* 注释里会写到"原来比的是对象身份"这种句子 ⇒ 先剥掉注释再判，别自己骗自己 */
  const petCodeNoComment = petCode
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  if (/__petPersonaDoc\s*!==\s*j\.personaDoc/.test(petCodeNoComment)) {
    bad('人格"换没换"还在比对象身份 ⇒ 状态每 2 秒重 parse 一次，弹幕池会被反复重置')
  } else if (/prevDoc\.__ph/.test(petCodeNoComment)) {
    ok('人格"换没换"按内容指纹 __ph 判断（真换了才重铺弹幕池）')
  } else bad('没找到人格变化的判断依据')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('弹幕飘什么文字，跟字幕模式对上了。')
