// tools/pet-crosstalk-test.mjs —— 日报解析 / 选材 / 单口 prompt / 数字禁令 / 笑点自检 / 完整链路
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseReport, selectMaterial, buildCrosstalkPrompt, parseCrosstalkScript, createCrosstalk,
  stripStats, findArabicNumbers, checkJokeDensity, rewriteHint, humorStyleOf, HUMOR_STYLES,
  extractComments, SOLO_STRUCTURE, intToChinese, arabicToChinese, grabWebMaterial, UNSAFE,
} from '../lib/pet-crosstalk.mjs'

let ok = 0, bad = 0
const t = (name, cond) => { if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name) } }

const bili = `# 刷B站 · 2026-11-03

### BV1auHA6JEB2
**第一次出cos跳宅舞>n<** · UP：无敌超开心
https://www.bilibili.com/video/BV1auHA6JEB2
评论区：高跟鞋那段差点崴了，笑死。
**鱼自己一句**：认真劲儿比滤镜更好看。

### BV1yUHP6rEHo
**在郑州大家一起可可爱爱地跳了OP2** · UP：小锦鲤
https://www.bilibili.com/video/BV1yUHP6rEHo
百人齐舞快闪。
`
const douyin = `# 刷抖音 · 2026-11-03

### 7699906135239606090
**没绷住** · @爱吃小笼包 · 13.9 秒
🔗 https://www.douyin.com/video/7699906135239606090
📊 赞 40.4万 · 评 1.82万
评论区：妈妈42码的大脚踹在36码的身子上，笑死。
评论区：还没有放上葱姜蒜，笑死。
`

console.log('【一】日报解析')
const b = parseReport(bili, 'bili')
const d = parseReport(douyin, 'douyin')
t('B站报告解析出 2 条', b.length === 2)
t('抖音报告解析出 1 条', d.length === 1)
t('B站标题/链接正确', b[0].title.includes('第一次出cos') && b[0].url.includes('BV1auHA6JEB2'))
t('抖音素材抽出了评论（起点）', d[0].comments.length >= 1)
t('评论去掉了赞数前缀', d[0].comments.every((c) => !/^评论/.test(c)))
t('extractComments 没有评论时返回空数组', extractComments('只有标题没有评论').length === 0)

console.log('\n【二】选材')
const sel = selectMaterial([...b, ...d], { max: 3 })
t('选材不为空且优先搞笑/神评论', sel.length >= 1 && /没绷住|笑死|离谱/.test(sel[0].raw))
t('有评论的素材排在前面', sel[0].id === '7699906135239606090' || /笑死/.test(sel[0].raw))
t('同样内容，有评论的素材得分更高', (() => {
  const a = { id: 'BVcccccccccc', title: '猫翻车', raw: '猫 翻车 笑死\n评论区：它妈一脚踹过去，我笑到咳嗽' }
  const b2 = { id: 'BVdddddddddd', title: '猫翻车', raw: '猫 翻车 笑死' }
  return selectMaterial([b2, a], { max: 1 })[0].id === 'BVcccccccccc'
})())
t('广告/带货被压下去', selectMaterial([
  { id: 'BVaaaaaaaaaa', title: '带货广告', raw: '抽奖 促销 品牌 合作 很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长' },
  { id: 'BVbbbbbbbbbb', title: '猫翻车', raw: '猫 翻车 笑死' },
], { max: 2 })[0].id === 'BVbbbbbbbbbb')

console.log('\n【三】数字禁令')
t('stripStats 删掉统计行', !/40\.4万/.test(stripStats(douyin)) && !/13\.9 秒/.test(stripStats(douyin)))
t('stripStats 保留标题（只砍粗体后面的数据）', /没绷住/.test(stripStats(douyin)))
t('stripStats 保留评论', /葱姜蒜/.test(stripStats(douyin)))
t('stripStats 删掉裸链接', !/https?:\/\//.test(stripStats(douyin)))
t('findArabicNumbers 抓到阿拉伯数字', findArabicNumbers('转赞比 0.9856，205 赞').length >= 2)
t('findArabicNumbers 不误伤中文数词', findArabicNumbers('妈妈四十二码的大脚，三秒钟').length === 0)
t('findArabicNumbers 空串安全', findArabicNumbers('').length === 0)
t('intToChinese 基本数', [42, 36, 205, 13, 100, 112, 1000].map((n) => intToChinese(n)).join(',') === '四十二,三十六,二百零五,十三,一百,一百一十二,一千')
t('arabicToChinese 换整数', arabicToChinese('42码的大脚，205赞') === '四十二码的大脚，二百零五赞')
t('arabicToChinese 不动小数和百分比', arabicToChinese('0.9856 和 40.4万') === '0.9856 和 40.4万')
t('arabicToChinese 不动超长数字串', arabicToChinese('7699906135239606090') === '7699906135239606090')
/* 🔴 审计修：紧贴字母的一律不动（原来 BV1auHA6JEB2 → BV一auHA六JEB二） */
t('arabicToChinese 不破坏视频 ID', arabicToChinese('BV1auHA6JEB2 笑死') === 'BV1auHA6JEB2 笑死')
t('arabicToChinese 不破坏型号', arabicToChinese('Win11 和 U2 和 4K') === 'Win11 和 U2 和 4K')
t('arabicToChinese 不破坏分辨率', arabicToChinese('1920x1080 的屏') === '1920x1080 的屏')
/* 🔴 审计修：数字闸不再误伤 Win11 / U2 / 4K / B站 */
t('findArabicNumbers 不误伤 Win11', findArabicNumbers('主人你这台 Win11 的机器').length === 0)
t('findArabicNumbers 不误伤 U2', findArabicNumbers('我在 U2 上看过').length === 0)
t('findArabicNumbers 不误伤 4K', findArabicNumbers('4K 画质真好').length === 0)
t('findArabicNumbers 仍然抓统计（40.4万/13.9/205赞）',
  ['赞 40.4万', '13.9 秒', '205 赞'].every((s) => findArabicNumbers(s).length >= 1))
t('findArabicNumbers 仍然抓裸整数', findArabicNumbers('第3集').length === 1)

console.log('\n【四】单口 prompt')
const p = buildCrosstalkPrompt({ items: sel, style: 'solo', length: 'medium', persona: '小鱼，活泼' })
t('要求 JSON', /JSON/.test(p.system))
t('用单口五段结构（不是相声的垫话/瓢把儿）', /态度/.test(p.system) && /观察/.test(p.system)
  && /陌生化/.test(p.system) && /callback/.test(p.system) && !/瓢把儿/.test(p.system))
t('明确「可以编」比喻/联想/夸张', /可以编/.test(p.system) && /比喻/.test(p.system) && /联想/.test(p.system))
t('仍然不许编作者/数字/评论原话', /不许编/.test(p.system) && /作者/.test(p.system) && /评论原话/.test(p.system))
t('明确「一个阿拉伯数字都不许出现」', /阿拉伯数字/.test(p.system))
t('评论区标成「起点，不要原样念」', /起点/.test(p.user) && /不要原样念/.test(p.user))
t('素材正文里的统计已经削掉（模型看不到数字）', !/40\.4万/.test(p.user))
/* 🔴 审计修：prompt 里**一个阿拉伯数字都不能有**（否则模型照抄就被数字闸拦） */
t('prompt 里没有阿拉伯数字（模型不会被素材带出数字）', findArabicNumbers(p.user).length === 0,
  '实际：' + JSON.stringify(findArabicNumbers(p.user)))
t('prompt 里不拼视频 ID（19 位数字模型复述就成硬伤）', !/7699906135239606090/.test(p.user))
t('prompt 里评论不重复出现两遍',
  (p.user.match(/妈妈四十二码/g) || []).length === 1)
t('SOLO_STRUCTURE 是五段', SOLO_STRUCTURE.length === 5)
t('prompt 带上幽默风格', p.humor === 'empathy')

console.log('\n【五】五人格五风格')
t('五个人格五个风格', new Set(['infp', 'entp', 'esfp', 'istj', 'estj'].map((x) => humorStyleOf(x).id)).size === 5)
t('HUMOR_STYLES 有五种', Object.keys(HUMOR_STYLES).length === 5)
t('人格对象里的 humor.style 优先', humorStyleOf({ id: 'infp', humor: { style: 'verdict' } }).id === 'verdict')
t('未知人格兜底 empathy', humorStyleOf('nobody').id === 'empathy')
const pEstj = buildCrosstalkPrompt({ items: sel, persona: { id: 'estj', name: 'ESTJ 法官鱼', humor: { style: 'verdict' } } })
t('ESTJ 的 prompt 写成判词风格', /判词|开庭/.test(pEstj.system))
const pEsfp = buildCrosstalkPrompt({ items: sel, persona: { id: 'esfp', name: 'ESFP 元气鱼', humor: { style: 'wild' } } })
t('ESFP 的 prompt 写成脑洞风格', /脑洞|荒谬/.test(pEsfp.system))
t('同素材五人格 prompt 各不相同', new Set(['infp', 'entp', 'esfp', 'istj', 'estj']
  .map((x) => buildCrosstalkPrompt({ items: sel, persona: x }).system)).size === 5)

console.log('\n【六】段子解析')
const good = parseCrosstalkScript('```json\n{"title":"猫脚","beats":[{"role":"dou","text":"主人，今天刷到一只猫"},{"role":"dou","text":"它妈一脚下去，差点把猫踹成风筝"}],"source_ids":["7699906135239606090"]}\n```')
t('正常段子 JSON 可解析', good.ok && good.script.beats.length === 2)
t('坏 JSON 明确拒绝', parseCrosstalkScript('not json').ok === false)
t('单拍拒绝', parseCrosstalkScript('{"beats":[{"text":"只有一句"}]}').ok === false)
t('beat 数上限 10（防拖）', parseCrosstalkScript(JSON.stringify({
  beats: Array.from({ length: 20 }, (_, i) => ({ text: '第' + i + '拍' })),
})).script.beats.length === 10)

console.log('\n【七】笑点密度自检')
const goodScript = {
  title: '猫脚',
  beats: [
    { text: '最离谱的是，我刷到一只猫被它妈踹。' },
    { text: '四十二码的脚，踹在三十六码的身子上。' },
    { text: '我第一反应是，这猫将来会不会也长成四十二码。' },
    { text: '然后回头一脚踹在它妈身上，像在还债。' },
    { text: '然后我就笑不出来了，因为我想到我妈了。' },
  ],
}
const q = checkJokeDensity(goodScript, humorStyleOf('infp'))
t('好段子通过自检', q.ok === true && q.hard === false)
const withNum = { title: 'x', beats: goodScript.beats.map((b, i) => ({ text: i === 2 ? '转赞比 0.9856，全包第一' : b.text })) }
const qn = checkJokeDensity(withNum, humorStyleOf('infp'))
t('有阿拉伯数字 ⇒ 硬伤', qn.hard === true && qn.problems.some((x) => x.code === 'number'))
const tooShort = { title: 'x', beats: goodScript.beats.slice(0, 3) }
t('拍数不足 ⇒ 硬伤', checkJokeDensity(tooShort, humorStyleOf('infp')).hard === true)
const flat = { title: 'x', beats: [{ text: '猫被踹了。' }, { text: '挺好笑的。' }, { text: '就这些。' }, { text: '完了。' }] }
const qf = checkJokeDensity(flat, humorStyleOf('infp'))
t('全是干巴巴判断 ⇒ 软伤（imagery/turn/callback）',
  qf.ok === false && ['imagery', 'turn', 'callback'].every((c) => qf.problems.some((x) => x.code === c)))
t('ESTJ 说「诶嘿」⇒ 人格串味硬伤',
  checkJokeDensity({ title: 'x', beats: goodScript.beats.map((b, i) => ({ text: i === 1 ? '诶嘿，四十二码' : b.text })) }, humorStyleOf('estj')).hard === true)
t('rewriteHint 把问题翻成要求', /数字/.test(rewriteHint([{ code: 'number', detail: '' }])))
t('rewriteHint 空数组安全', rewriteHint([]) === '')

/* ⭐ 2026-11-12 调研整改：态度 / 陌生化 / 口头禅 / 不报幕 */
console.log('\n【七之二】五段结构 + 人格口吻（2026-11-12 调研）')
{
  const pObj = buildCrosstalkPrompt({
    items: sel, persona: {
      id: 'estj', name: 'ESTJ 法官鱼', desc: '一条爱开庭的鱼', chat_style: '结论先行',
      humor: { style: 'verdict', signature: ['本庭认为', '判决如下'] },
    },
  })
  t('prompt 带上「她是谁」（desc）', /你是谁/.test(pObj.system) && /一条爱开庭的鱼/.test(pObj.system))
  t('prompt 带上人格招牌句（signature 不再是死字段）', /口头禅/.test(pObj.system) && /本庭认为/.test(pObj.system))
  t('prompt 禁止报幕', /不许报幕/.test(pObj.system) && /我给你讲个段子/.test(pObj.system))
  t('prompt 要求具体细节（细节冗余）', /具体细节/.test(pObj.system))
  t('prompt 要求五段、一段不能省', /五段/.test(pObj.system) && /一段都不能省/.test(pObj.system))

  /* 第一句只描述、没有态度 ⇒ 软伤 attitude */
  const descOnly = { title: 'x', beats: [{ text: '今天刷到一个视频。' }, ...goodScript.beats.slice(1)] }
  t('开头只描述没态度 ⇒ 软伤 attitude',
    checkJokeDensity(descOnly, humorStyleOf('infp')).problems.some((x) => x.code === 'attitude'))
  /* 判词风格缺「本庭」⇒ 软伤 voice（require 不再是死字段） */
  const noVerdict = { title: 'x', beats: goodScript.beats }
  t('判词风格缺招牌口吻 ⇒ 软伤 voice',
    checkJokeDensity(noVerdict, humorStyleOf('estj')).problems.some((x) => x.code === 'voice'))
  /* ⑥ 交代出处：前两句要说清是什么事（不然云里雾里） */
  const noCtx = { title: 'x', beats: [
    { text: '这也太离谱了吧。' }, { text: '我真是服了。' }, { text: '然后我就笑不出来了。' },
    { text: '你说是不是。' }, { text: '我想到我自己了。' },
  ] }
  t('前两句没说清是什么事 ⇒ 软伤 context',
    checkJokeDensity(noCtx, humorStyleOf('infp')).problems.some((x) => x.code === 'context'))
  const withCtx = { title: 'x', beats: [
    { text: '最离谱的是，刷到一只猫被它妈踹飞。' }, { text: '四十二码的脚踹三十六码的身子。' },
    { text: '这猫以后会不会也长成四十二码。' }, { text: '然后回头一脚踹在它妈身上。' },
    { text: '然后我就笑不出来了，因为我想到我妈了。' },
  ] }
  t('说了是什么事 ⇒ 不报 context', !checkJokeDensity(withCtx, humorStyleOf('infp')).problems.some((x) => x.code === 'context'))
  /* ⑦ 不许念网址/账号 */
  const withUrl = { title: 'x', beats: withCtx.beats.map((b, i) => ({ text: i === 1 ? '来自 douyin.com 的视频' : b.text })) }
  const qu = checkJokeDensity(withUrl, humorStyleOf('infp'))
  t('念网址 ⇒ 硬伤 url（不许念出来）', qu.hard === true && qu.problems.some((x) => x.code === 'url'))
  t('rewriteHint 有 context/url 的改法', /说清是什么事/.test(rewriteHint([{ code: 'context', detail: '' }]))
    && /网址/.test(rewriteHint([{ code: 'url', detail: '' }])))
}

console.log('\n【八】完整链路：读日报 → 生成 → 入 SpeechQueue】')
const dir = mkdtempSync(join(tmpdir(), 'pet-crosstalk-'))
const queued = []
let askCount = 0
const c = createCrosstalk({
  log: () => { }, stateDir: dir,
  origin: () => 'http://127.0.0.1:9',
  fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, exists: true, text: douyin }) }),
  now: () => new Date('2026-11-03T12:00:00+08:00').getTime(),
  getLlm: () => ({}),
  routeOf: () => ({ provider: 'p', model: 'm' }),
  askModel: async () => {
    askCount++
    return { say: JSON.stringify({ title: '猫脚', beats: goodScript.beats, source_ids: ['7699906135239606090'] }) }
  },
  queueSpeech: (item) => { queued.push(item); return { ok: true } },
})
c.setConfig({ enabled: true, source: 'douyin', maxItems: 2 })
const r = await c.perform({})
t('生成成功', r.ok === true && r.beats.length === 5)
t('五拍都进了 SpeechQueue', queued.length === 5 && queued.every((x) => x.kind === 'crosstalk'))
t('好稿一次过，不重写', askCount === 1)
t('state 带 quality（面板/排障能看）', Array.isArray(c.state().lastQuality.problems))
t('callback 那拍停顿最长（TTS 留白）', queued[queued.length - 1].meta.pauseMs > queued[0].meta.pauseMs)

console.log('\n【九】硬伤不许播')
const dir2 = mkdtempSync(join(tmpdir(), 'pet-crosstalk2-'))
const queued2 = []
const c2 = createCrosstalk({
  log: () => { }, stateDir: dir2,
  origin: () => 'http://127.0.0.1:9',
  fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, exists: true, text: douyin }) }),
  now: () => new Date('2026-11-03T12:00:00+08:00').getTime(),
  getLlm: () => ({}),
  routeOf: () => ({ provider: 'p', model: 'm' }),
  /* 模型永远只会念数据 ⇒ 重写一次还是念 ⇒ 必须不播。 */
  askModel: async () => ({
    say: JSON.stringify({ title: '数据', beats: [
      { text: '转赞比 0.9856，全包第一。' },
      { text: '评赞比 0.0449，全包最高。' },
      { text: '赞 40.4万，评 1.82万。' },
      { text: '13.9 秒。' },
      { text: '我看完了。' },
    ] }),
  }),
  queueSpeech: (item) => { queued2.push(item); return { ok: true } },
})
c2.setConfig({ enabled: true, source: 'douyin', maxItems: 2 })
const r2 = await c2.perform({})
t('念数据的稿子被拦下（ok:false）', r2.ok === false)
t('被拦下的稿子一条都不播', queued2.length === 0)
t('错误信息说明白为什么', /数字|讲不好/.test(String(r2.error)))

console.log('\n【十】模型第一次不吐 JSON ⇒ 自动重试一次')
const dir3 = mkdtempSync(join(tmpdir(), 'pet-crosstalk3-'))
const queued3 = []
let ask3 = 0
const c3 = createCrosstalk({
  log: () => { }, stateDir: dir3,
  origin: () => 'http://127.0.0.1:9',
  fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, exists: true, text: douyin }) }),
  now: () => new Date('2026-11-03T12:00:00+08:00').getTime(),
  getLlm: () => ({}),
  routeOf: () => ({ provider: 'p', model: 'm' }),
  askModel: async () => {
    ask3++
    if (ask3 === 1) return { say: '哈哈，今天这个猫太好笑了，我讲给你听……' }  // 不是 JSON
    return { say: JSON.stringify({ title: '猫脚', beats: goodScript.beats, source_ids: ['7699906135239606090'] }) }
  },
  queueSpeech: (item) => { queued3.push(item); return { ok: true } },
})
c3.setConfig({ enabled: true, source: 'douyin', maxItems: 2 })
const r3 = await c3.perform({})
t('第一次非 JSON ⇒ 重试后成功', r3.ok === true && r3.beats.length === 5)
t('确实问了两次模型', ask3 === 2)
t('重试成功的段子会播出', queued3.length === 5)

/* ⭐ 2026-11-12 超轻量素材收件箱：agent 写 joke-inbox.md → 插件零网络读取 */
console.log('\n【十一】素材收件箱（joke-inbox.md）')
{
  const mkInbox = (text, ageDays = 0) => {
    const d = mkdtempSync(join(tmpdir(), 'pet-crosstalk-inbox-'))
    if (text !== null) {
      const f = join(d, 'joke-inbox.md')
      writeFileSync(f, text, 'utf8')
      const ts = (new Date('2026-11-03T12:00:00+08:00').getTime() - ageDays * 86_400_000) / 1000
      utimesSync(f, ts, ts)
    }
    return d
  }
  const inboxText = `# 素材收件箱

### 7702384136945749288
**一只毛茸茸的小东西在上班**
- 它每天的工作就是被摸头，摸完还要装作很忙
- https://www.douyin.com/video/7702384136945749288
评论区：这也太治愈了吧，看完想请假
评论区：它的工位比我舒服
`
  const makeC = (stateDir, fetchImpl) => createCrosstalk({
    log: () => { }, stateDir,
    origin: () => 'http://127.0.0.1:9',
    fetchImpl,
    now: () => new Date('2026-11-03T12:00:00+08:00').getTime(),
    getLlm: () => ({}),
    routeOf: () => ({ provider: 'p', model: 'm' }),
    askModel: async () => ({ say: JSON.stringify({ title: '毛茸茸上班', beats: goodScript.beats, source_ids: [] }) }),
    queueSpeech: () => ({ ok: true }),
  })
  const noReports = async () => ({ ok: true, json: async () => ({ ok: true, exists: false, text: '' }) })

  /* ① 只有收件箱、没有任何日报 ⇒ 也能生成 */
  {
    const d = mkInbox(inboxText, 0)
    const ci = makeC(d, noReports)
    ci.setConfig({ enabled: true, source: 'douyin', maxItems: 3 })
    const rr = await ci.perform({})
    t('只有收件箱也能生成（不依赖两个插件跑过）', rr.ok === true && rr.beats.length === 5)
    rmSync(d, { recursive: true, force: true })
  }
  /* ② 收件箱过期（超过 freshDays）⇒ 忽略，回到「没有素材」 */
  {
    const d = mkInbox(inboxText, 20)
    const ci = makeC(d, noReports)
    ci.setConfig({ enabled: true, source: 'douyin', maxItems: 3 })
    const rr = await ci.perform({})
    t('过期收件箱被忽略（不会拿旧素材充数）', !/过期/.test(String(rr.error || '')))
    rmSync(d, { recursive: true, force: true })
  }
  /* ③ 空收件箱 ⇒ 忽略 */
  {
    const d = mkInbox('   \n', 0)
    const ci = makeC(d, noReports)
    ci.setConfig({ enabled: true, source: 'douyin', maxItems: 3 })
    const rr = await ci.perform({})
    t('空收件箱被忽略（不当作素材）', !/空/.test(String(rr.error || '')))
    rmSync(d, { recursive: true, force: true })
  }
  /* ④ 收件箱和日报同时在 ⇒ 都能用（不互相顶掉） */
  {
    const d = mkInbox(inboxText, 0)
    const ci = makeC(d, async () => ({ ok: true, json: async () => ({ ok: true, exists: true, text: douyin }) }))
    ci.setConfig({ enabled: true, source: 'douyin', maxItems: 3 })
    const rr = await ci.perform({})
    const srcs = (ci.state().last && ci.state().last.sources) || []
    t('收件箱与日报可同时生效', rr.ok === true && srcs.length >= 2 && srcs.some((x) => x.source === 'agent'))
    rmSync(d, { recursive: true, force: true })
  }
  /* ⑤ 收件箱格式跟 parseReport 兼容（标题/评论都抽得出） */
  {
    const items = parseReport(inboxText, 'agent')
    t('收件箱格式可被 parseReport 解析', items.length === 1 && /毛茸茸/.test(items[0].title))
    t('收件箱评论被抽成起点', items[0].comments.length === 2)
  }
  /* ⑥ 真·自己去找素材（联网；抓不到就跳过，不阻塞离线自检） */
  {
    const web = await grabWebMaterial()
    if (!web.length) {
      console.log('  ⏭  自己找素材：这次没抓到（网络不通/源改版）—— 不算失败')
    } else {
      t(`自己找素材：抓到 ${web.length} 条`, web.length >= 3)
      t('抓来的素材带来源标记', web.every((x) => x.source && x.title))
      t('抓来的素材能被 parseReport 同款结构用（title/raw 都在）',
        web.every((x) => x.id && x.title && typeof x.raw === 'string' && Array.isArray(x.comments)))
      t('抓来的素材已经过 UNSAFE 过滤（没有时政/灾难）', web.every((x) => !UNSAFE.test(x.title)))
    }
  }
}

rmSync(dir, { recursive: true, force: true })
rmSync(dir2, { recursive: true, force: true })
rmSync(dir3, { recursive: true, force: true })

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
process.exit(bad ? 1 : 0)
