/**
 * tools/pet-wiki-search-test.mjs —— 游戏攻略 Wiki 优先路径（离线）
 * ============================================================================
 * 守（2026-11-12 主人：「攻略搜索调研了吗，知道这是游戏攻略搜索吗？」）：
 *   ① 攻略不是通用网页搜索：先找游戏 Wiki，按实体词条精确查；
 *   ② Wiki 正文要能被取出来喂给模型（配方/数值/机制）；
 *   ③ 找不到时必须失败（ok:false），不许拿通用攻略凑；
 *   ④ Wiki 地址归一化（灰机/BWIKI/Fandom/wiki.gg）。
 *
 * 用法：node tools/pet-wiki-search-test.mjs
 */
import { createWebSearch, wikiApiOf, stripWikiNoise, stripHtml } from '../lib/pet-websearch.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('游戏攻略 Wiki 优先（离线）\n')

const searchJson = JSON.stringify({
  query: { search: [{ title: '火炬' }, { title: '火把/单机版' }] },
})
const pageJson = JSON.stringify({
  parse: { title: '火炬', text: { '*': '<p>火炬（Torch）是饥荒联机版中的可制作物品。</p><p>制作配方：采下的草2 + 树枝2；耐久 1.25 分钟。</p>' } },
})

const makeWs = (fetchImpl) => createWebSearch({
  stateDir: 'C:/Temp',
  getWeb: () => ({
    search: async () => ({ sources: [{ url: 'https://dontstarve.huijiwiki.com/wiki/首页', title: '饥荒维基' }] }),
    fetch: fetchImpl,
  }),
})

/* ① Wiki 地址归一化 */
{
  check(wikiApiOf('https://dontstarve.huijiwiki.com/wiki/火炬') === 'https://dontstarve.huijiwiki.com/api.php', '灰机 wiki → api.php')
  check(wikiApiOf('https://wiki.biligame.com/dontstarve/首页') === 'https://wiki.biligame.com/dontstarve/api.php', 'BWIKI → 子站 api.php')
  check(wikiApiOf('https://dontstarve.wiki.gg/zh/') === 'https://dontstarve.wiki.gg/api.php', 'wiki.gg → api.php')
  check(wikiApiOf('https://example.com/x') === '', '非 Wiki 域名不硬认')
}

/* ② discoverWiki 能从搜索结果里认出 Wiki */
{
  const ws = makeWs(async () => ({ statusCode: 200, body: { kind: 'text', content: '{}' } }))
  const d = await ws.discoverWiki('饥荒')
  check(d.ok && d.api === 'https://dontstarve.huijiwiki.com/api.php', 'discoverWiki 找到灰机 api')
}

/* ③ wikiSearch：搜到标题 → 取正文（含配方/耐久） */
{
  const ws = makeWs(async ({ url }) => {
    if (String(url).includes('list=search')) return { statusCode: 200, body: { kind: 'text', content: searchJson } }
    if (String(url).includes('action=parse')) return { statusCode: 200, body: { kind: 'text', content: pageJson } }
    return { statusCode: 404, body: { kind: 'text', content: '' } }
  })
  const w = await ws.wikiSearch({ api: 'https://dontstarve.huijiwiki.com/api.php', entity: '火把', gameName: '饥荒' })
  check(w.ok && w.title === '火炬', '实体「火把」命中词条「火炬」')
  check(/草2/.test(w.text) && /树枝2/.test(w.text), '正文带出配方（草2+树枝2）')
  check(/1\.25 分钟/.test(w.text), '正文带出耐久（1.25 分钟）')
  check(String(w.url).includes('huijiwiki.com'), '带得出词条 URL')
}

/* ③b 灰机词条里的 ECharts JSON 必须清掉，别让模型看图表代码 */
{
  const noisy = '火炬\n{\n"color": ["#dd6b66","#759aa0"],\n"series": [{"type":"line","data":[1,2,3]}],\n"tooltip": {}\n}\n制作配方：草2 + 树枝2；耐久 1.25 分钟。'
  const clean = stripWikiNoise(noisy)
  check(!/"color"|"series"|"tooltip"/.test(clean), 'ECharts JSON 块被清掉')
  check(/草2/.test(clean) && /1\.25 分钟/.test(clean), '清噪声后配方/耐久仍在')
}

/* ③c 配方图标的中文名必须还原（以前只剩「2 2 1」，模型会猜成花瓣） */
{
  const html = '<p>制作配方</p><a href="/wiki/采下的草" title="采下的草"><img alt="Cut Grass.png"></a>2<a href="/wiki/树枝" title="树枝"><img alt="Twigs.png"></a>2<a href="/wiki/火炬" title="火炬"><img alt="Torch.png"></a>1 <img alt="Inventory slot background.png">'
  const clean = stripWikiNoise(stripHtml(html))
  check(/采下的草/.test(clean) && /树枝/.test(clean), '配方图标中文名还原（采下的草 / 树枝）')
  check(!/Inventory slot background/.test(clean), '装饰图标不混进正文')
}

/* ④ 找不到时必须失败，不许编 */
{
  const ws = makeWs(async ({ url }) => {
    if (String(url).includes('list=search')) return { statusCode: 200, body: { kind: 'text', content: JSON.stringify({ query: { search: [] } }) } }
    return { statusCode: 404, body: { kind: 'text', content: '' } }
  })
  const w = await ws.wikiSearch({ api: 'https://dontstarve.huijiwiki.com/api.php', entity: '不存在的蓝色蘑菇', gameName: '饥荒' })
  check(w.ok === false, 'Wiki 没查到 ⇒ ok:false（上游必须说没查到）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
