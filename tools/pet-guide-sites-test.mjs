// tools/pet-guide-sites-test.mjs
// ⭐ 2026-11-16 攻略站直连（3DM 主源 + 搜索引擎兜底）离线回归。
//   主人：「我的插件还需装别人的插件才能用？」「固定几个国内攻略站网址就行了」
//   ⚠️ 这个测试**不联网**：全部喂固定 HTML，只验证解析器和意图匹配。
//      （联网冒烟另有用例，标了 live，默认跳过）
import {
  createGuideSites, parse3dmSearch, parse3dmGuideList, parse3dmArticle,
  parseSogouResults, parseSo360Results, INTENT_TITLE_KEYWORDS,
} from '../lib/pet-guide-sites.mjs'
import { wrapGuideForDanmaku } from '../lib/pet-game.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))
const eq = (g, w, m) => check(JSON.stringify(g) === JSON.stringify(w), `${m}（${JSON.stringify(g)}）`)
console.log('攻略站直连（离线）\n')

/* ══ 1. 3DM 搜索页解析：游戏名 → slug ══ */
console.log('1. 3DM 搜索页 → 专区 slug')
{
  const html = `
  <div class="content"><div class="search_wrap"><div class="search_lis lis_djzq">
    <a href="https://www.3dmgame.com/games/dtse/" class="bt" target="_blank"><em>饥荒</em></a>
    <ul class="info"><li><p>类型：冒险游戏</p></li></ul>
  </div><div class="search_lis lis_djzq">
    <a href="https://www.3dmgame.com/games/dontstarvet/" class="bt" target="_blank"><em>饥荒</em>联机版</a>
  </div><div class="search_lis lis_djzq">
    <a href="https://www.3dmgame.com/games/terraria/" class="bt" target="_blank">泰拉瑞亚</a>
  </div></div></div>`
  const list = parse3dmSearch(html)
  eq(list.length, 3, '解析出 3 个专区')
  eq(list[0].slug, 'dtse', '第一个 slug 正确')
  eq(list[0].name, '饥荒', '中文名正确（去掉 em 标签）')
  eq(list[1].name, '饥荒联机版', '带后缀的中文名正确')
  check(list.every((x) => x.url.startsWith('https://www.3dmgame.com/games/')), 'url 都是专区地址')
}

/* ══ 2. 3DM 攻略列表解析 ══ */
console.log('\n2. 3DM 攻略列表解析')
{
  const html = `
  <a href="https://www.3dmgame.com/gl/3648231.html">饥荒食谱以及配方大全详情一览</a>
  <a href="https://www.3dmgame.com/gl/3709678.html">《饥荒》生物走位打法</a>
  <a href="https://www.3dmgame.com/gl/3710085.html">挂机刷礼物教程</a>
  <a href="https://www.3dmgame.com/gl/9999999.html">《饥荒》特卖活动 70% 折扣</a>
  <a href="https://www.3dmgame.com/gl/3648231.html">重复的同一个 id 应该被去掉</a>`
  const items = parse3dmGuideList(html)
  eq(items.length, 3, '3 条有效攻略（去重 + 过滤新闻）')
  check(items.some((x) => x.title.includes('食谱')), '保留食谱攻略')
  check(items.some((x) => x.title.includes('走位')), '保留打法攻略')
  check(!items.some((x) => /特卖|折扣/.test(x.title)), '过滤掉特卖/折扣新闻（NOT_GUIDE_RE）')
  check(items.every((x) => /^\d+$/.test(x.id)), '每条的 id 都是纯数字')
}

/* ══ 3. 3DM 正文解析（含开头不残留 HTML 的回归） ══ */
console.log('\n3. 3DM 正文解析')
{
  const html = `
  <div class="news_warp_center"><p>《饥荒》这个游戏是一款非常自由的沙盒类型游戏。</p>
  <p>不同的食材能够制作的食物也是不同的。</p></div>
  <div class="gs_comm_content_bot_fun">评论区内容不该被算进正文</div>`
  const body = parse3dmArticle(html)
  check(body.includes('沙盒'), '正文包含真实内容')
  check(!body.includes('news_warp_center'), '⚠️ 正文开头不残留 class 属性（回归）')
  check(!body.includes('评论区'), '正文不含评论区内容（到 gs_comm_content_bot_fun 就截断）')
  eq(parse3dmArticle('<div>没有正文容器</div>'), '', '没有容器时返回空字符串（不瞎编）')
}

/* ══ 4. 意图 → 标题匹配（本地 0 网络） ══ */
console.log('\n4. 意图 → 标题匹配')
{
  const items = [
    { title: '《饥荒》全BOSS各种打法', url: 'u1' },
    { title: '饥荒食谱大全 材料配方一览', url: 'u2' },
    { title: '饥荒地图资源位置在哪', url: 'u3' },
    { title: '《饥荒》游侠对战平台联机教程', url: 'u4' },
    { title: '饥荒全角色图鉴获得方式', url: 'u5' },
  ]
  const gs = createGuideSites({ log: () => {} })
  const combat = gs.pickByIntent(items, 'combat', 2)
  check(combat.length > 0 && combat[0].title.includes('BOSS'), 'combat 优先挑 BOSS 打法')
  const build = gs.pickByIntent(items, 'build', 2)
  check(build.length > 0 && /配方|材料/.test(build[0].title), 'build 优先挑配方/材料')
  const explore = gs.pickByIntent(items, 'explore', 2)
  check(explore.length > 0 && /地图|位置/.test(explore[0].title), 'explore 优先挑地图/位置')
  const collect = gs.pickByIntent(items, 'collect', 2)
  check(collect.length > 0 && /图鉴|获得/.test(collect[0].title), 'collect 优先挑图鉴/获得')
  /* 每种意图都要有关键词表 */
  for (const k of ['stuck', 'build', 'combat', 'explore', 'collect', 'heal', 'boss']) {
    check(Array.isArray(INTENT_TITLE_KEYWORDS[k]) && INTENT_TITLE_KEYWORDS[k].length > 0, `意图 ${k} 有关键词表`)
  }
  /* 匹配不到的意图返回空（不硬凑） */
  eq(gs.pickByIntent([{ title: '完全无关的标题', url: 'x' }], 'combat', 3).length, 0, '匹配不到就返回空（不硬凑）')
}

/* ══ 5. 搜索引擎兜底解析器 ══ */
console.log('\n5. 搜索引擎兜底解析器')
{
  /* 搜狗 */
  const sg = `<h3 class="vr-title"><a href="/link?url=abc">饥荒猪人怎么打</a></h3>
  <h3 class="vr-title"><a href="https://example.com/x">饥荒怎么杀猪人</a></h3>`
  const sogou = parseSogouResults(sg)
  eq(sogou.length, 2, '搜狗解析出 2 条')
  check(sogou[0].url.startsWith('https://www.sogou.com/link?'), '搜狗相对链接补成绝对地址')
  /* 搜狗验证码页：必须判空 */
  eq(parseSogouResults('<html>请输入验证码</html>').length, 0, '搜狗验证码页返回空（不把验证提示当结果）')
  /* 360 */
  const so = `<h3 class="res-title"><a href="https://www.so.com/link?m=x">饥荒猪人怎么打</a></h3>
  <h3 class="res-title"><a href="https://example.com/y">饥荒疯猪走位打法</a></h3>`
  eq(parseSo360Results(so).length, 2, '360 解析出 2 条')
  /* 空页 */
  eq(parseSo360Results('').length, 0, '360 空页返回空')
}

/* ══ 6. 缓存与降级（不联网，用 fake fetch） ══ */
console.log('\n6. 缓存与降级')
{
  let calls = 0
  const fakeFetch = async (url) => {
    calls++
    if (url.includes('so.3dmgame.com')) {
      return '<div class="search_lis"><a href="https://www.3dmgame.com/games/dtse/" class="bt">饥荒</a></div>'
    }
    if (url.includes('/games/dtse/gl/')) {
      return '<a href="https://www.3dmgame.com/gl/111.html">《饥荒》BOSS打法</a>'
    }
    if (url.includes('/gl/111.html')) {
      return '<div class="news_warp_center"><p>' + '正文内容'.repeat(100) + '</p></div>'
    }
    throw new Error('不该请求到这里：' + url)
  }
  const gs = createGuideSites({ log: () => {}, fetchImpl: fakeFetch })
  const r1 = await gs.guideFor({ gameName: '饥荒', intent: 'combat', wantBody: true })
  check(r1.ok && r1.via === '3dm', 'guideFor 走 3DM 主路径')
  check(r1.body && r1.body.length >= 300, '拿到正文（≥300 字）')
  const c1 = calls
  /* 第二次：slug 和列表都该命中缓存 */
  const r2 = await gs.guideFor({ gameName: '饥荒', intent: 'combat', wantBody: true })
  check(r2.ok && r2.via === '3dm', '第二次仍走 3DM')
  check(calls === c1, `第二次零网络请求（全缓存，calls ${c1} → ${calls}）`)
  const st = gs.state()
  check(st.slugCache === 1, 'slug 缓存 1 条')
  check(st.listCache === 1, '列表缓存 1 条')

  /* 3DM 完全失败 → 走搜索兜底 */
  const failFetch = async (url) => {
    if (url.includes('so.3dmgame.com')) throw new Error('3DM 挂了')
    if (url.includes('cn.bing.com')) {
      return '<li class="b_algo"><h2><a href="https://example.com/g">饥荒攻略</a></h2><p>攻略摘要</p></li>'
    }
    throw new Error('不该到这：' + url)
  }
  const gs2 = createGuideSites({ log: () => {}, fetchImpl: failFetch })
  const r3 = await gs2.guideFor({ gameName: '不存在的游戏', intent: 'stuck', wantBody: false })
  check(r3.ok && String(r3.via).startsWith('search:'), '3DM 失败时降级到搜索引擎')
  eq(r3.engine, 'bing', '兜底命中的是必应')
  check((r3.sources || []).length > 0, '兜底也返回来源')
}

/* ══ 7. 源码闸：不许依赖宿主 web 服务 ══ */
console.log('\n7. 独立性（源码闸）')
{
  const src = readFileSync(fileURLToPath(new URL('../lib/pet-guide-sites.mjs', import.meta.url)), 'utf8')
  check(/fetch\(/.test(src), '自己用原生 fetch 发请求')
  check(!/ctx\.get\('web'\)|ctx\.get\?\.\('web'\)/.test(src), '不依赖宿主 ctx.get(\'web\')')
  check(!/from 'node-fetch'|require\('node-fetch'\)|axios/.test(src), '不引入第三方 HTTP 库（零依赖）')
  /* 三个搜索引擎都在 */
  check(/searchBing/.test(src), '有必应兜底')
  check(/searchSogou/.test(src), '有搜狗兜底')
  check(/search360/.test(src), '有 360 兜底')
  /* 百度已弃用（安全验证） */
  check(!/searchBaidu/.test(src), '百度已从兜底链移除（实测触发安全验证）')
  /* 3DM 三环都在 */
  check(/parse3dmSearch/.test(src), '3DM 搜索页解析器')
  check(/parse3dmGuideList/.test(src), '3DM 攻略列表解析器')
  check(/parse3dmArticle/.test(src), '3DM 正文解析器')
}

/* ══ 8. pet-game 接线闸 ══ */
console.log('\n8. pet-game 接线')
{
  const gm = readFileSync(fileURLToPath(new URL('../lib/pet-game.mjs', import.meta.url)), 'utf8')
  check(/deps\.guideSites/.test(gm), 'maybeAutoGuide 用 deps.guideSites')
  check(/guideSites\.guideFor/.test(gm), '调用 guideFor')
  check(/攻略站正文/.test(gm), 'prompt 认「攻略站正文」（可引用具体数值）')
  check(/guideVia/.test(gm), '记录攻略来源（via）')
  /* 旧搜索链路仍是兜底 */
  check(/if \(!sr\) \{[\s\S]{0,200}guideSearch\(/.test(gm), '攻略站失败时仍走旧 guideSearch 兜底')
}

/* ══ 9. 🔴 联网搜索必须有明确标识（主人强调过两次！） ══ */
console.log('\n9. 【联网搜索】标识（红线：网络来源必须标出来）')
{
  const gm = readFileSync(fileURLToPath(new URL('../lib/pet-game.mjs', import.meta.url)), 'utf8')
  /* 标识文案必须是这四个字 */
  check(/const sourceLabel = netSource \? '联网搜索'/.test(gm), "sourceLabel 文案是「联网搜索」")
  check(/const displayLine = netSource \? body \+ '【联网搜索】' : body/.test(gm), '弹幕正文末尾拼【联网搜索】')
  check(/badge: sourceLabel/.test(gm), 'meta.badge 也带标识（原生层显示）')
  /* 🔴 2026-11-17 主人：「搜攻略的弹幕显示不全，……一【联网搜索】就没了」
   *   回归：禁止再按固定字数硬切正文；必须走折行排版函数。 */
  check(!/Array\.from\(cleanSay\)\.slice\(0, netSource \? 42/.test(gm), '不再按 42 字硬切攻略正文')
  check(/wrapGuideForDanmaku\(cleanSay\)/.test(gm), '攻略正文走 wrapGuideForDanmaku 折行')

  /* 🔴 核心回归：攻略站路径（site/3dm/3dm-fallback）必须在 netSource 白名单里。
   *   2026-11-16 犯过：加了攻略站新路径 via='site'，但白名单只认 wiki/web/portal
   *   ⇒ 攻略站拿到的内容上屏时**没有【联网搜索】标识**，主人当场骂了。 */
  const netLine = (gm.match(/const NET_SOURCES = \[([^\]]+)\]/) || [])[1] || ''
  check(netLine.length > 0, '有 NET_SOURCES 白名单')
  for (const via of ['site', '3dm', '3dm-fallback', 'wiki', 'web', 'portal']) {
    check(netLine.includes(`'${via}'`), `白名单包含 via='${via}'`)
  }
  check(/source\.startsWith\('search:'\)/.test(gm), 'search:xxx（搜索引擎兜底）也算联网')
  check(/source\.startsWith\('3dm'\)/.test(gm), '3dm 前缀也算联网（兜底：白名单漏了也能标）')

  /* 行为验证：把所有可能的 via 值喂进去，看会不会漏标 */
  const NET_SOURCES = ['wiki', 'web', 'portal', 'site', '3dm', '3dm-fallback', 'search', 'bing', 'sogou', '360']
  const isNet = (source) => {
    const s = String(source || '').toLowerCase() || 'web'
    return NET_SOURCES.includes(s) || s.startsWith('search:') || s.startsWith('3dm')
  }
  const allVia = ['3dm', '3dm-fallback', 'site', 'search:bing', 'search:sogou', 'search:360', 'wiki', 'web', 'portal', '']
  const missing = allVia.filter((v) => !isNet(v))
  eq(missing, [], `所有网络来源都打标签（漏标：${JSON.stringify(missing)}）`)
  /* profile 是本地档案，不该标联网 */
  check(isNet('profile') === false, 'profile（游戏档案）不标联网搜索（它不是网络来源）')
}

/* ══ 9.5 攻略弹幕折行：完整、不半句截断 ══ */
console.log('\n9.5 攻略弹幕折行（不半句截断 / 正文+标签完整）')
{
  const long = '主人先在草地上捡捡草和树枝打个底，顺手认认周围地形～左边那几只红鸟别急着追，先熟悉一下它们的习性再动手。'
  const wrapped = wrapGuideForDanmaku(long)
  check(wrapped.includes('\n'), '超过一行的长句会折行')
  check(wrapped.replace(/\n/g, '').includes('先熟悉一下它们的习性'), '折行后正文完整（不丢后半句）')
  check(!/…$/.test(wrapped.replace(/\n/g, '')), '没超容量时不加省略号')
  const lines = wrapped.split('\n')
  check(lines.length <= 2, '最多两行（不压下一行弹幕）')
  check(lines.every((x) => Array.from(x).length <= 29), '每行不超过 29 字（含省略号余量）')
  const veryLong = '一'.repeat(80)
  const clipped = wrapGuideForDanmaku(veryLong)
  check(clipped.includes('…'), '真的超容量时用省略号收尾（不是无声硬切）')
  check(wrapGuideForDanmaku('') === '', '空文本返回空')
  /* 🔴 2026-11-25 主人：「最后一个字会变成“...”三个点，然后就换行了」
   *  中间行不许用省略号冒充折行，而且断点处的字不能丢。
   *  下面这段没有标点刚好落在 26 字附近，正是最容易触发的地方。 */
  const noPunct = '主人先砍最近那棵树收木材，再边走边看看周围有什么能砍的～'
  const np = wrapGuideForDanmaku(noPunct)
  check(!np.split('\n')[0].endsWith('…'), '中间行不补省略号（不是句子结束）')
  check(np.replace(/\n/g, '') === noPunct, '无标点折行也逐字保留（不吞断点字）')
  const withComma = '主人～先把脚边的草丛采了，再攒3石头3树枝6草做锤子，用来敲热气球残骸'
  check(wrapGuideForDanmaku(withComma).replace(/\n/g, '') === withComma, '带标点折行也逐字保留')
}

/* ══ 10. 语音不读标签（标识只给眼睛看，不给耳朵听） ══ */
console.log('\n10. 语音不读标签')
{
  const gm = readFileSync(fileURLToPath(new URL('../lib/pet-game.mjs', import.meta.url)), 'utf8')
  /* segments 用 guideText（干净正文），不是 displayLine（带标签） */
  check(/segments: \[\{ role: 'main', text: guideText \}\]/.test(gm), '语音 segments 用干净正文 guideText')
  check(!/segments: \[\{ role: 'main', text: displayLine \}\]/.test(gm), '语音 segments 不用带标签的 displayLine')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
console.log('通过。')
