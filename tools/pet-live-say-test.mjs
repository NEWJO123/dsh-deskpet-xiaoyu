/**
 * tools/pet-live-say-test.mjs —— 直播话术引擎（洗 / 写 / 排）
 * ============================================================================
 * 主人 2026-10-26：
 *   「要求重新设计弹幕，获取到的弹幕面对的对象是社会上形形色色的人，哥哥姐姐叔叔阿姨」
 *   「送礼物可以感谢说小鱼给你讲个故事吧，注意故事别重样，
 *     然后普通评论跟送的礼物可以变成弹幕，弹幕也要礼物要感谢，
 *     用户名加弹幕，过滤敏感字，评论里对小鱼的关心可以也说谢谢」
 *
 * ## 这个测试守什么
 *   ① **过滤敏感字**：辱骂/引流/诈骗 ⇒ 整条丢掉，不进屏也不念
 *   ② **昵称也要洗**（有人拿昵称打广告）
 *   ③ **用户名 + 弹幕**：弹幕那句必须带昵称
 *   ④ **礼物要感谢**：她念的那句必须是感谢语（不是观众原话）
 *   ⑤ **故事不重样**：一轮内每条故事恰好出现一次
 *   ⑥ **礼物感谢不按金额区别对待**（送 1 钻和 3000 钻同款）
 *   ⑦ **关心小鱼 ⇒ 她说谢谢**
 *   ⑧ **念完上一条再取最新一条**（评论只留最新、礼物排队）
 *   ⑨ **一句话不能太长**（直播弹幕一行看不完）
 *   ⑩ **台词里不许出现「主人」**（对着陌生观众喊主人很怪）
 *
 * 用法：node tools/pet-live-say-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  sanitizeLiveText, sanitizeNick, isCareAbout, makeBag,
  composeChatDanmaku, composeGiftDanmaku, composeThanks,
  composeReadChat, composeReadChatWithCare, worthReading, isWelcomeWord,
  makeLiveSpeaker, makeRateLimiter, makeLiveComposer,
} from '../lib/live-say.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('直播话术引擎\n')

/* ── ① 敏感字：整条丢 ── */
{
  const cases = [
    ['你是傻逼', '辱骂'],
    ['加微信12345领福利', '引流'],
    ['代刷单日结500', '诈骗'],
    ['nmsl', '拼音辱骂'],
  ]
  let allDrop = true
  for (const [text, why] of cases) {
    const r = sanitizeLiveText(text)
    if (r.ok) { bad(`「${text}」（${why}）没被拦住`); allDrop = false }
  }
  if (allDrop) ok('辱骂/引流/诈骗都整条丢掉')
  const clean = sanitizeLiveText('这个豌豆苗好可爱')
  if (clean.ok && clean.text === '这个豌豆苗好可爱') ok('正常弹幕放行')
  else bad('正常弹幕被误伤了')
}

/* ── ② 昵称也要洗 ── */
{
  if (sanitizeNick('加微信:abc12345') === '') ok('昵称里的引流信息 ⇒ 整个昵称不要')
  else bad('昵称里的引流没被洗掉')
  if (sanitizeNick('正常昵称') === '正常昵称') ok('正常昵称放行')
  else bad('正常昵称被误伤')
  if (sanitizeNick('名字😀带表情') === '名字😀带表情') ok('昵称里的表情保留（观众都爱用）')
  else bad('昵称里的表情被误删了')
}

/* ── ③ 弹幕那句要带用户名 ── */
{
  const d = composeChatDanmaku({ nick: '小明', content: '好可爱' })
  if (d.includes('小明') && d.includes('好可爱')) ok(`弹幕带用户名：「${d}」`)
  else bad(`弹幕没带用户名：「${d}」`)
  const g = composeGiftDanmaku({ nick: '小红', giftName: '小心心', repeatCount: 3 })
  if (g.includes('小红') && g.includes('小心心') && g.includes('3')) ok(`礼物弹幕带用户名：「${g}」`)
  else bad(`礼物弹幕不对：「${g}」`)
}

/* ── ④ 礼物 ⇒ 感谢（不是观众原话） ── */
{
  const pools = { thanks: ['谢谢你的心意呀～'], stories: ['从前有只小狐狸。'] }
  const bag = makeBag(pools.thanks)
  const t = composeThanks({ nick: '小明', giftName: '小心心' }, pools, bag)
  if (/谢谢/.test(t)) ok(`礼物⇒感谢：「${t}」`)
  else bad(`礼物没有感谢：「${t}」`)
  if (t.includes('小明') && t.includes('小心心')) ok('感谢里带用户名和礼物名')
  else bad(`感谢里信息不全：「${t}」`)
}

/* ── ⑤ 故事不重样（洗牌袋一轮内每条恰好一次） ── */
{
  const stories = ['故事A', '故事B', '故事C', '故事D']
  const bag = makeBag(stories)
  const got = []
  for (let i = 0; i < stories.length; i++) got.push(bag.next())
  const uniq = new Set(got)
  if (uniq.size === stories.length) ok('一轮内每条故事恰好出现一次（不重样）')
  else bad(`一轮内重复了：${JSON.stringify(got)}`)
  // 第二轮：应该重新洗（每条又出现一次）
  const second = []
  for (let i = 0; i < stories.length; i++) second.push(bag.next())
  if (new Set(second).size === stories.length) ok('第二轮也是每条一次（洗牌袋会重洗）')
  else bad('第二轮乱了')
}

/* ── ⑥ 不按金额区别对待 ── */
{
  /* ⚠️ 这条必须**真的带上 diamond** 去试 —— 原来我造的两个事件都没带这个字段
   *   ⇒ 就算代码里按金额分叉了，这条测试也测不出来（反向验证时没红 ⇒ 假摆设）。
   *   ⇒ 现在造"送 1 钻"和"送 3000 钻"两个**字段齐全**的事件。 */
  const pools = { thanks: ['谢谢你的心意呀～'] }
  const t1 = composeThanks({ nick: 'A', giftName: '小心心', diamond: 1 }, pools, makeBag(pools.thanks))
  const t2 = composeThanks({ nick: 'B', giftName: '嘉年华', diamond: 3000 }, pools, makeBag(pools.thanks))
  const strip = (s) => s.replace(/^[^，]*[，,]/, '')   // 去掉"某某送的X，"
  if (strip(t1) === strip(t2)) ok('礼物金额不同 ⇒ 感谢语一样（一视同仁，不显得功利）')
  else bad(`按金额区别对待了：${strip(t1)} vs ${strip(t2)}`)
  // 再用合成器走一遍（真实路径）
  /* ⚠️ 比较时**只比"感谢"那一段**，不比整句 ——
   *   合成器会**轮流**讲故事（A 有故事、B 没有）⇒ 比整句必然不等
   *   （我第一版就踩了这个 ⇒ 误报）。 */
  const c = makeLiveComposer({ pools: { ...pools, stories: ['故事'], storyLead: ['讲个故事～'] } })
  const a = await c.compose({ kind: 'gift', nick: 'A', giftName: '小心心', repeatCount: 1, diamond: 1 })
  const b = await c.compose({ kind: 'gift', nick: 'B', giftName: '嘉年华', repeatCount: 1, diamond: 3000 })
  // 取第一个逗号之后、句号之前的那段（= 感谢语）
  const thanksOf = (s) => {
    const t = String(s || '')
    const m = t.match(/[，,]([^。]*?)(?:。|$)/)
    return m ? m[1] : ''
  }
  if (a && b && thanksOf(a.sayText) === thanksOf(b.sayText)) {
    ok(`走完整合成器也是一视同仁（都是「${thanksOf(a.sayText)}」）`)
  } else bad(`合成器按金额分叉了：${thanksOf(a?.sayText)} vs ${thanksOf(b?.sayText)}`)
}

/* ── ⑦ 关心小鱼 ⇒ 她说谢谢 ── */
{
  const care = ['小鱼好可爱', '心疼小鱼', '小鱼吃饭了吗', '小鱼辛苦了']
  const notCare = ['这个鱼好肥', '鱼缸在哪', '好想吃鱼']
  let okAll = true
  for (const c of care) if (!isCareAbout(c)) { bad(`「${c}」算关心却没认出来`); okAll = false }
  for (const c of notCare) if (isCareAbout(c)) { bad(`「${c}」不算关心却认错了`); okAll = false }
  if (okAll) ok('关心小鱼的话认得出来（但不会乱认）')
}

/* ── ⑧ 念完上一条，再取最新一条 ── */
{
  const sp = makeLiveSpeaker({ maxGiftQueue: 3 })
  sp.push({ kind: 'chat', text: '第一条评论' })
  sp.push({ kind: 'chat', text: '第二条评论' })
  sp.push({ kind: 'chat', text: '第三条评论' })
  const first = sp.take()
  if (first && first.text === '第三条评论') ok('评论只留最新一条（中间的直接丢）')
  else bad(`评论没留最新：${first?.text}`)
  if (sp.dropped === 2) ok('丢掉的条数有计数（排障用）')
  else bad(`丢了 ${sp.dropped} 条（应为 2）`)

  // 礼物排队，且优先于评论
  const sp2 = makeLiveSpeaker({ maxGiftQueue: 3 })
  sp2.push({ kind: 'chat', text: '一条评论' })
  sp2.push({ kind: 'gift', text: '礼物1' })
  sp2.push({ kind: 'gift', text: '礼物2' })
  const t1 = sp2.take()
  if (t1 && t1.kind === 'gift') ok('礼物优先念（比评论稀罕）')
  else bad(`礼物没优先：${t1?.text}`)

  // 礼物队列有上限
  const sp3 = makeLiveSpeaker({ maxGiftQueue: 3 })
  for (let i = 0; i < 10; i++) sp3.push({ kind: 'gift', text: `礼物${i}` })
  if (sp3.gifts === 3) ok('礼物队列有上限（超了丢最旧的）')
  else bad(`礼物队列没上限：${sp3.gifts}`)
}

/* ── ⑨ 弹幕不能太长 ── */
{
  const long = '啊'.repeat(200)
  const r = sanitizeLiveText(long)
  if (r.ok && r.text.length <= 61) ok(`太长的弹幕被截断（${r.text.length} 字）`)
  else bad(`没截断：${r.text.length} 字`)
}

/* ── ⑩ 台词里不许出现「主人」（对着陌生观众喊主人很怪） ── */
{
  const liveRaw = readFileSync(join(root, 'personas', 'live', 'phrases.json'), 'utf8')
  const liveDoc = JSON.parse(liveRaw)
  /* ⚠️ 规则要分清：
   *   · **她对观众说的话**（感谢/关心/搭话/开场白）⇒ 不许有「主人」
   *     （对着陌生观众喊主人很怪）
   *   · **故事本体** ⇒ 原本想说"可以有"（故事人物叫什么都行），
   *     但**故事也是她念出来的** ⇒ 主人会当成她在叫人 ⇒ 也不许有。
   *   以前我一条规则套到所有台词上（误报：故事里的"主人"也算违规），
   *   后来改成"故事可以有" ⇒ 那个故事就留着「主人」被念出来了（实测听到过）。
   *   ⇒ 现在统一：**所有会被念出来的台词**都不许有「主人」。 */
  const allSpoken = [
    ...(liveDoc.thanks || []), ...(liveDoc.care || []),
    ...(liveDoc.chatReply || []), ...(liveDoc.storyLead || []),
    ...(liveDoc.stories || []),
  ]
  const withMaster = allSpoken.filter((t) => t.includes('主人'))
  if (!withMaster.length) ok('所有会被念出来的台词里没有「主人」（对陌生观众不这么叫）')
  else bad(`台词里有「主人」：${withMaster.slice(0, 2).join('、')}`)
}

/* ── ⑪ 话术库本身要合格 ── */
{
  const doc = JSON.parse(readFileSync(join(root, 'personas', 'live', 'phrases.json'), 'utf8'))
  const stories = doc.stories || []
  if (stories.length >= 10) ok(`故事够多（${stories.length} 条，一轮下来不重样）`)
  else bad(`故事太少（${stories.length} 条）`)
  const tooLong = stories.filter((s) => s.length > 70)
  if (!tooLong.length) ok('故事都不长（念出来 20 秒内）')
  else bad(`有 ${tooLong.length} 条故事太长（>70 字）`)
  // 不许有网络黑话（对着叔叔阿姨说"绝绝子"很怪）
  const slang = ['绝绝子', 'yyds', '666', 'yyds', '绝了', '绷不住了', '笑死']
  const hits = texts2(doc).filter((t) => slang.some((w) => t.includes(w)))
  if (!hits.length) ok('台词里没有网络黑话（对着叔叔阿姨要听得懂）')
  else bad(`有黑话：${hits.slice(0, 2).join('、')}`)
}

function texts2(doc) {
  return [
    ...(doc.thanks || []), ...(doc.stories || []),
    ...(doc.care || []), ...(doc.chatReply || []), ...(doc.storyLead || []),
  ]
}

/* ── ⑫ 同一个人刷屏 ⇒ 降频 ── */
{
  const rl = makeRateLimiter({ gapMs: 8000 })
  const first = rl.allow('刷屏的')
  const second = rl.allow('刷屏的')
  if (first && !second) ok('同一个人连着来 ⇒ 第二次不让念')
  else bad(`降频没生效：first=${first} second=${second}`)
  if (rl.allow('另一个人')) ok('别人还是能念（降频只针对同一个人）')
  else bad('降频误伤了别人')
}

/* ── ⑬ 合成器整体 ── */
{
  const pools = {
    thanks: ['谢谢你的心意呀～'],
    storyLead: ['小鱼给你讲个故事吧～'],
    stories: ['从前有只小狐狸。'],
    care: ['谢谢你呀～'],
    chatReply: ['嗯嗯，小鱼看到啦～'],
  }
  const c = makeLiveComposer({ pools })
  const g = await c.compose({ kind: 'gift', nick: '小明', giftName: '小心心', repeatCount: 1 })
  if (g && g.dmText.includes('小明') && g.sayText.includes('谢谢')) {
    ok(`礼物⇒弹幕+感谢：弹幕「${g.dmText}」念「${g.sayText}」`)
  } else bad(`礼物合成不对：${JSON.stringify(g)}`)

  const ch = await c.compose({ kind: 'chat', nick: '小红', content: '好可爱' })
  if (ch && ch.dmText.includes('小红') && ch.dmText.includes('好可爱')) {
    ok(`评论⇒弹幕带用户名：「${ch.dmText}」`)
  } else bad(`评论合成不对：${JSON.stringify(ch)}`)

  const bad1 = await c.compose({ kind: 'chat', nick: '坏人', content: '你是傻逼' })
  if (bad1 === null) ok('敏感评论 ⇒ 整条丢掉（不进屏也不念）')
  else bad(`敏感评论没丢：${JSON.stringify(bad1)}`)

  const care = await c.compose({ kind: 'chat', nick: '小红', content: '小鱼好可爱' })
  if (care && care.dmText && care.sayText === '') ok('关心小鱼 ⇒ 不出道谢池（③走宿主模型现编）')
  else bad(`关心小鱼还在退预设：${JSON.stringify(care)}`)
}

/* ── ⑭ 普通评论也念（主人：「没礼物就念呀」） ── */
{
  const r = composeReadChat({ nick: '小明', content: '这个菜真好看' })
  if (r.includes('小明') && r.includes('这个菜真好看')) ok(`念的是观众原话（带用户名）：「${r}」`)
  else bad(`念的不是原话：「${r}」`)
  // ⚠️ 要带"说"字 ⇒ 跟"她自己说的话"区分开（人设不串）
  if (/说[:：]/.test(r)) ok('念的那句带「说」字（能跟她说的话区分开）')
  else bad(`没带「说」字，听起来像她自己在说：「${r}」`)
  // 关心小鱼的 ⇒ 念完加一句谢谢
  const c = composeReadChatWithCare({ nick: '小红', content: '小鱼好可爱' }, {}, makeBag(['谢谢你呀～']))
  if (c.includes('小鱼好可爱') && /谢谢/.test(c)) ok(`关心 ⇒ 念原话 + 说谢谢：「${c}」`)
  else bad(`关心的评论没加谢谢：「${c}」`)
}

/* ── ⑮ 不值得念的（噪音 / 欢迎词） ── */
{
  const junk = ['@宋浩文 $%', 'G', '???', '[比心][捂脸]', '$$$']
  let allJunk = true
  for (const t of junk) if (worthReading(t)) { bad(`「${t}」被当成值得念的`); allJunk = false }
  if (allJunk) ok('纯符号/@人名/单个字母 ⇒ 不念（只飘弹幕）')
  const good = ['这个菜真好看', '主播讲得好', '哈哈哈']
  let allGood = true
  for (const t of good) if (!worthReading(t)) { bad(`「${t}」没被当成值得念的`); allGood = false }
  if (allGood) ok('正常评论值得念')
  // 主播的欢迎词（每次开播都念一遍）⇒ 不念
  if (isWelcomeWord('欢迎来到来到@豆苗日记直播间，喜欢可以点点关注，点点赞')) ok('主播的欢迎词认得出来')
  else bad('欢迎词没认出来')
  if (!isWelcomeWord('这个菜真好看')) ok('普通评论不会被误认成欢迎词')
  else bad('普通评论被误认成欢迎词了')
}

/* ── ⑯ 走**完整合成器**（前面那些只测了函数，没测"合成器真的用了它"） ── */
{
  /* ⚠️ 这一段是补的：反向验证时发现
   *   「普通评论不念了」「噪音也念」这两条破坏，测试**居然没红** ——
   *   因为前面的断言只测了 composeReadChat / worthReading 这些**函数本身**，
   *   而真正决定"念不念"的是**合成器有没有调用它们**。
   *   ⇒ 断言必须**走合成器**（真实路径）。 */
  const pools = {
    thanks: ['谢谢你的心意呀～'],
    storyLead: ['小鱼给你讲个故事吧～'],
    stories: ['从前有只小狐狸。'],
    care: ['谢谢你呀～'],
    chatReply: ['嗯嗯，小鱼看到啦～'],
  }
  const c = makeLiveComposer({ pools })

  /* 🔴 2026-10-28 早 主人定案：「不要预设回复」——
     评论的回应由宿主 scheduleLiveReply **异步现编**（编出来才有 ③），
     compose 不再产出口话：预设池（chatReply / 道谢 / 念原话）全部下架。 */
  const c1 = await c.compose({ kind: 'chat', nick: '路人甲', content: '这个菜真好看' })
  if (c1 && c1.dmText && c1.sayText === '' && !String(c1.sayText).includes('嗯嗯，小鱼看到啦～')) {
    ok('普通评论 ⇒ 只飘不念（③由宿主异步现编，compose 不出预设口话）')
  } else bad(`普通评论不该带口话（③在宿主那边）：${JSON.stringify(c1)}`)

  // 噪音 ⇒ 只飘不念
  const c2 = await c.compose({ kind: 'chat', nick: '路人乙', content: '@宋浩文 $%' })
  if (c2 && c2.dmText && !c2.sayText) ok('噪音评论只飘不念')
  else bad(`噪音评论不该念：${c2?.sayText}`)

  // 欢迎词 ⇒ 只飘不念
  const c3 = await c.compose({ kind: 'chat', nick: '主播', content: '欢迎来到来到@某直播间，喜欢可以点点关注，点点赞' })
  if (c3 && c3.dmText && !c3.sayText) ok('主播的欢迎词只飘不念')
  else bad(`欢迎词不该念：${c3?.sayText}`)

  // 关心 ⇒ 也不出道谢池了（同样是预设）—— 回应走宿主异步现编
  const c4 = await c.compose({ kind: 'chat', nick: '小红', content: '小鱼好可爱' })
  if (c4 && c4.dmText && c4.sayText === '') ok('关心类评论也不出预设道谢（③走模型现编）')
  else bad(`关心类还在退预设道谢：${c4?.sayText}`)

  // 礼物 ⇒ 感谢（+ 故事）
  const c5 = await c.compose({ kind: 'gift', nick: '大哥', giftName: '小心心', repeatCount: 1 })
  if (c5 && /谢谢/.test(c5.sayText)) ok(`礼物 ⇒ 感谢：「${c5.sayText.slice(0, 30)}…」`)
  else bad(`礼物没感谢：${c5?.sayText}`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('直播话术没问题。')
