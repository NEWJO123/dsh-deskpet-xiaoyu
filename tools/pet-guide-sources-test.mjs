// tools/pet-guide-sources-test.mjs —— 0.7.2 攻略源扩容 + 聊天攻略问答的回归测试
// 覆盖四件事：
//   ① wiki 站源：萌娘百科 / StrategyWiki / Minecraft Wiki 能拿到 api.php
//   ② 直连 wiki：fextralife / 百度百科能拿到词条页前缀（没有 api.php 也能查）
//   ③ DuckDuckGo HTML 结果解析（uddg 跳转解出真地址 + 摘要对位）
//   ④ looksLikeGuideQuestion：攻略问题命中 / 游戏名命中 / 普通聊天不误触
// 跑法：node tools/pet-guide-sources-test.mjs
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const W = await import(pathToFileURL(join(root, 'lib', 'pet-websearch.mjs')).href)
const G = await import(pathToFileURL(join(root, 'lib', 'pet-game.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const truthy = (v, m) => (v ? ok(m) : bad(m))

console.log('攻略源扩容 + 聊天攻略问答\n')

console.log('1. MediaWiki 站源（api.php）')
{
  eq(W.wikiApiOf('https://zh.moegirl.org.cn/原神'), 'https://zh.moegirl.org.cn/api.php', '萌娘百科 → api.php')
  eq(W.wikiApiOf('https://strategywiki.org/wiki/Tetris'), 'https://strategywiki.org/api.php', 'StrategyWiki → api.php')
  eq(W.wikiApiOf('https://minecraft.wiki/TNT'), 'https://minecraft.wiki/api.php', 'Minecraft Wiki → api.php')
  eq(W.wikiApiOf('https://wiki.biligame.com/ys/钟离'), 'https://wiki.biligame.com/ys/api.php', 'BWIKI slug 保留（回归）')
  eq(W.wikiApiOf('https://eldenring.wiki.fextralife.com/Torch'), '', 'fextralife 没有 api.php（走直连）')
  eq(W.wikiApiOf('https://baike.baidu.com/item/饥荒'), '', '百度百科没有 api.php（走直连）')
}

console.log('\n2. 直连 wiki / 词条前缀')
{
  eq(W.directWikiPrefixOf('https://eldenring.wiki.fextralife.com/Torch'), 'https://eldenring.wiki.fextralife.com', 'fextralife → 子域根路径')
  eq(W.directWikiPrefixOf('https://baike.baidu.com/item/饥荒'), 'https://baike.baidu.com/item', '百度百科 → /item')
  eq(W.wikiPrefixOf('https://eldenring.wiki.fextralife.com'), 'https://eldenring.wiki.fextralife.com', 'wikiPrefixOf 认直连群')
  eq(W.wikiPrefixOf('https://zh.moegirl.org.cn'), 'https://zh.moegirl.org.cn', '萌娘词条在根路径')
  eq(W.wikiPrefixOf('https://strategywiki.org'), 'https://strategywiki.org/wiki', 'StrategyWiki 词条在 /wiki')
  eq(W.wikiPrefixOf('https://wiki.biligame.com/ys'), 'https://wiki.biligame.com/ys', 'BWIKI 词条带 slug（回归）')
}

console.log('\n3. DuckDuckGo HTML 解析')
{
  const html = `
  <div class="result results_links results_links_deep web-result">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwiki.biligame.com%2Fys%2F%E9%92%9F%E7%A6%BB&amp;rut=abc">原神 钟离 - BWIKI</a></h2>
    <a class="result__snippet" href="#">钟离是岩属性长枪角色，护盾强。</a>
  </div>
  <div class="result">
    <h2 class="result__title"><a class="result__a" href="https://example.com/direct">直链结果</a></h2>
    <a class="result__snippet">这是第二个摘要。</a>
  </div>`
  const rs = W.parseDuckResults(html)
  eq(rs.length, 2, '抽出 2 条')
  eq(rs[0] && rs[0].url, 'https://wiki.biligame.com/ys/钟离', 'uddg 跳转解出真地址')
  truthy(rs[0] && rs[0].title.includes('钟离'), '标题在')
  truthy(rs[0] && rs[0].snippet.includes('护盾强'), '摘要对位（第 1 条）')
  truthy(rs[1] && rs[1].url === 'https://example.com/direct', '非跳转直链原样保留')
  eq(W.parseDuckResults('No  results for this query.').length, 0, '空结果页返回空')
}

console.log('\n4. looksLikeGuideQuestion（聊天路闸门）')
{
  const prof = { name: '饥荒', aliases: ["Don't Starve"] }
  truthy(G.looksLikeGuideQuestion('火把的配方是什么', prof), '配方类命中')
  truthy(G.looksLikeGuideQuestion('那个 boss 怎么打', prof), 'boss 类命中')
  truthy(G.looksLikeGuideQuestion('饥荒秋天该怎么过', prof), '提到游戏名命中')
  truthy(G.looksLikeGuideQuestion("Don't Starve 联机版能跨平台吗", prof), '别名命中')
  truthy(G.looksLikeGuideQuestion('钟离配队怎么配', { name: '原神', aliases: ['Genshin'] }), '配队类命中')
  truthy(!G.looksLikeGuideQuestion('我今天好累呀', prof), '日常聊天不误触')
  truthy(!G.looksLikeGuideQuestion('你刚才说什么', prof), '追问不误触')
  truthy(!G.looksLikeGuideQuestion('写代码怎么debug', prof), '非游戏语境不误触')
  eq(G.looksLikeGuideQuestion('', prof), false, '空串安全')
  eq(G.looksLikeGuideQuestion('short', null), false, '没档案时只认攻略词')
}

console.log('\n5. 站源分类（新站标 Wiki）')
{
  eq(W.classifySource('https://zh.moegirl.org.cn/原神', ''), 'Wiki', '萌娘标 Wiki')
  eq(W.classifySource('https://baike.baidu.com/item/饥荒', '饥荒_百度百科'), 'Wiki', '百度百科标 Wiki')
  eq(W.classifySource('https://eldenring.wiki.fextralife.com/Torch', ''), 'Wiki', 'fextralife 标 Wiki')
}

console.log('\n6. 第三兜底：3DM/游民门户查询词')
{
  eq(W.buildPortalQueries('饥荒', '火把'), [
    'site:gamersky.com 饥荒 火把',
    'site:3dmgame.com 饥荒 火把',
  ], '实体带进 site: 查询')
  eq(W.buildPortalQueries('饥荒'), ['site:gamersky.com 饥荒', 'site:3dmgame.com 饥荒'], '没实体也有游戏名')
  eq(W.buildPortalQueries(''), [], '没游戏名不硬凑')
}

console.log(`\n结果：${pass} 通过，${fail} 失败`)
process.exit(fail ? 1 : 0)
