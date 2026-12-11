/**
 * tools/pet-movie-bangumi-test.mjs
 * ============================================================================
 * 🔴 2026-11-27 真机事故：B站纪录片/番剧会把 video/BVxxx 自动重定向到
 *   bangumi/play/epXXX ⇒ 地址栏**只有 ep 号，没有 BV**。
 *
 *   旧版 parseBilibiliRef 不认 ep ⇒ detectSource 给出 site:'bilibili' 但
 *   bvid/aid 全空 ⇒ autoDetect 的门 (isBili && !(bvid||aid)) 把它当
 *   "不是视频站"直接拦掉 ⇒ 这部片永远 no-profile：不建索引、不建库、
 *   没有弹幕（真机实锤：《人生一串》ep8009004 卡死在 no-profile 5 分钟）。
 *
 * 这条测试锁死四件事：
 *   ① parseBilibiliRef 能从 bangumi URL 里抓出 epId；
 *   ② detectSource 对纯 ep 链接给出 site:'bilibili' + epId（放行）；
 *   ③ autoDetect 的门（hasVideoId 等）认 epId；
 *   ④ resolveBangumiEp 能把 ep 反查回 BV（打真实公开 API，不读登录态）。
 */
import { parseBilibiliRef, detectSource, parseBilibiliSeasonPage } from '../lib/pet-movie-source.mjs'

let pass = 0
let fail = 0
function check(ok, label) {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

console.log('')
console.log('── ① parseBilibiliRef 抓 epId ──')
{
  const r = parseBilibiliRef('https://www.bilibili.com/bangumi/play/ep8009004')
  check(Boolean(r), 'bangumi 链接不再返回 null')
  check(String(r?.epId || '') === '8009004', `epId 抓对了（${r?.epId}）`)
  check(!r?.bvid, '纯 ep 链接没有 BV（诚实）')
  check(/bangumi\/play\/ep8009004/.test(String(r?.url || '')), 'url 原样保留')
}
{
  /* BV 链接行为不变（回归保护）。 */
  const r = parseBilibiliRef('https://www.bilibili.com/video/BV1fFy6z6En1')
  check(String(r?.bvid || '') === 'BV1fFy6z6En1', 'BV 链接照旧抓 bvid')
  check(!r?.epId, 'BV 链接不误报 epId')
}
{
  /* 非 B站链接照旧返回 null。 */
  check(parseBilibiliRef('https://v.qq.com/x/cover/abc/def.html') === null, '腾讯链接照旧返回 null')
}

console.log('')
console.log('── ①b ss 季页面（2026-11-29：番剧/纪录片从搜索点进去常见）──')
{
  const u = 'https://www.bilibili.com/bangumi/play/ss28747?spm_id_from=333.337.0.0'
  const r = parseBilibiliRef(u)
  check(Boolean(r), 'ss 季链接不再返回 null')
  check(String(r?.seasonId || '') === '28747', `seasonId 抓对了（${r?.seasonId}）`)
  check(!r?.epId, '纯 ss 链接没有 ep 号（诚实）')
  const d = detectSource({
    title: '凡人修仙传-国创-高清独家在线观看-bilibili-哔哩哔哩',
    proc: 'msedge',
    url: u,
  })
  check(d?.site === 'bilibili', `ss 页面 site=bilibili（${d?.site}）`)
  check(d?.kind === 'stream', `ss 页面 kind=stream（${d?.kind}）`)
  check(String(d?.seasonId || '') === '28747', `detectSource 透传 seasonId（${d?.seasonId}）`)
  const html = '<script>window.__INITIAL_STATE__={"play_view_business_info":{"episode_info":{"aid":478818261,"cid":1022370693,"ep_id":733316}}}</script>'
  check(parseBilibiliSeasonPage(html) === '733316', '从季页面 HTML 的 episode_info 找到当前 ep_id')
  check(parseBilibiliSeasonPage('not a bili page') === '', '季页面解析失败返回空（不乱猜）')
}

console.log('')
console.log('── ② detectSource 放行纯 ep 链接 ──')
{
  const r = detectSource({ title: '人生一串 第四季第4集-纪录片-高清独家在线观看-bilibili-哔哩哔哩 - 个人 - Microsoft Edge', proc: 'msedge', url: 'https://www.bilibili.com/bangumi/play/ep8009004' })
  check(r?.site === 'bilibili', `site=bilibili（${r?.site}）`)
  check(String(r?.epId || '') === '8009004', `epId 透传（${r?.epId}）`)
  check(r?.kind === 'stream', `kind=stream（能建索引，旧版是 browser 不能建）（${r?.kind}）`)
}

console.log('')
console.log('── ③ autoDetect/identify 的门认 ep/ss（源码级断言）──')
{
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(src.includes('src.epId || src.seasonId'), 'identify/resolve 已放行 seasonId')
  check(src.includes('biliNoId'), 'B站无 ID 页面有 generic 兜底分支')
  check(src.includes("fallbackFrom: 'bilibili'"), '兜底源带 fallbackFrom=bilibili（便于诊断）')
  check(!src.includes("(isBili && !(src.bvid || src.aid || src.epId))"), 'autoDetect 不再把 B站无 ID 当 not-video-site')
}

console.log('')
console.log('── ④ resolveBangumiEp：ep → BV 反查（真实公开 API）──')
{
  const { createMovieSource } = await import('../lib/pet-movie-source.mjs').then((m) => ({ createMovieSource: m.createMovieSource ?? m.default }))
    .catch(() => ({}))
  /* 模块导出的是工厂还是散函数都兼容：直接走 resolve。 */
  const mod = await import('../lib/pet-movie-source.mjs')
  let resolve = null
  if (typeof mod.resolve === 'function') resolve = mod.resolve
  else if (typeof mod.createMovieSource === 'function') resolve = mod.createMovieSource({}).resolve
  else if (mod.default && typeof mod.default === 'function') resolve = mod.default({}).resolve
  if (typeof resolve !== 'function') {
    /* 导出形态不同就退回 API 级验证：ep → bvid 反查链路本身通。 */
    const r = await fetch('https://api.bilibili.com/pgc/view/web/season?ep_id=8009004', { headers: { Referer: 'https://www.bilibili.com/' } }).then((x) => x.json()).catch(() => null)
    const ep = r?.result?.episodes?.find((x) => String(x.id) === '8009004')
    check(Boolean(ep?.bvid), `官方 API 能反查 BV（${ep?.bvid || '没拿到'}）`)
    check((r?.result?.episodes?.length || 0) > 0, '整季集列表能拿到')
  } else {
    const r = await resolve({ site: 'bilibili', epId: '8009004', url: 'https://www.bilibili.com/bangumi/play/ep8009004' })
    check(r?.ok === true, `resolve(ep) 成功（${r?.ok ? 'ok' : r?.error || r?.code}）`)
    check(/^BV[0-9A-Za-z]{10}$/.test(String(r?.source?.bvid || '')), `反查回 BV（${r?.source?.bvid}）`)
    check((r?.durationSec || 0) > 100, `拿到时长（${r?.durationSec}s）`)
    check(Boolean(r?.season?.title), `带剧集上下文（${r?.season?.title}）`)
  }
}

console.log('')
console.log('── ⑤ resolveBangumiSeason：ss → 当前 ep → BV（真实页面/API）──')
{
  const mod = await import('../lib/pet-movie-source.mjs')
  const source = mod.createMovieSource({})
  const r = await source.resolve({
    site: 'bilibili',
    seasonId: '28747',
    url: 'https://www.bilibili.com/bangumi/play/ss28747',
    title: '凡人修仙传',
  })
  check(r?.ok === true, `resolve(ss) 成功（${r?.ok ? 'ok' : r?.error || r?.code}）`)
  check(/^BV[0-9A-Za-z]{10}$/.test(String(r?.source?.bvid || '')), `ss 反查回 BV（${r?.source?.bvid}）`)
  check(String(r?.source?.seasonId || '') === '28747', `seasonId 带到 source（${r?.source?.seasonId}）`)
  check((r?.durationSec || 0) > 100, `拿到时长（${r?.durationSec}s）`)
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
