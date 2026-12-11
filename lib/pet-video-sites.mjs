// lib/pet-video-sites.mjs —— 常用视频网站适配表 + 本地学习（纯逻辑，可离线单测）
// ============================================================================
// 这一层不抓视频、不截图，只回答：
//   ① 这个 URL 属于哪个常用视频网站？
//   ② 标题里哪些是网站后缀，应该去掉？
//   ③ 这次看过的站点信息，下次怎么复用？
//
// 学习不是训练模型：是本地记“这个域名怎么工作的”：
//   host / adapter / 标题后缀 / 上次时长 / 成功次数。
// 新站第一次需要主人确认；之后命中学习表就自动按同一套处理。
// ============================================================================

export const SITE_SCHEMA = 'deskpet-video-sites/v1'

/** 常用站点；顺序用于同域多适配时的优先匹配。 */
export const VIDEO_SITE_ADAPTERS = [
  { id: 'bilibili', label: 'B站', hosts: ['bilibili.com', 'b23.tv'], titleSuffixes: ['_哔哩哔哩_bilibili', '- 哔哩哔哩', '哔哩哔哩'] },
  { id: 'youtube', label: 'YouTube', hosts: ['youtube.com', 'youtu.be'], titleSuffixes: ['- YouTube', '_YouTube'] },
  { id: 'vimeo', label: 'Vimeo', hosts: ['vimeo.com'], titleSuffixes: ['- Vimeo', '| Vimeo'] },
  { id: 'tencent', label: '腾讯视频', hosts: ['v.qq.com', 'qq.com'], titleSuffixes: ['_腾讯视频', '- 腾讯视频', '腾讯视频'] },
  { id: 'iqiyi', label: '爱奇艺', hosts: ['iqiyi.com'], titleSuffixes: ['- 爱奇艺', '_爱奇艺', '爱奇艺'] },
  { id: 'youku', label: '优酷', hosts: ['youku.com'], titleSuffixes: ['- 优酷', '_优酷', '优酷'] },
  { id: 'mgtv', label: '芒果TV', hosts: ['mgtv.com'], titleSuffixes: ['- 芒果TV', '_芒果TV', '芒果TV'] },
  { id: 'xigua', label: '西瓜视频', hosts: ['ixigua.com'], titleSuffixes: ['- 西瓜视频', '_西瓜视频', '西瓜视频'] },
  { id: 'douyin', label: '抖音', hosts: ['douyin.com', 'iesdouyin.com'], titleSuffixes: ['- 抖音', '_抖音', '抖音'] },
  { id: 'xiaohongshu', label: '小红书', hosts: ['xiaohongshu.com', 'xhslink.com'], titleSuffixes: ['- 小红书', '_小红书', '小红书'] },
  { id: 'weibo', label: '微博', hosts: ['weibo.com', 'weibo.cn'], titleSuffixes: ['- 微博', '_微博', '微博'] },
  { id: 'generic', label: '网页视频', hosts: [], titleSuffixes: [] },
]

const clean = (s, n = 160) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

/** 从 URL 取 host（小写，去端口/www）；失败返回 ''。 */
export function hostOf(url = '') {
  try {
    const u = new URL(String(url || '').trim())
    return u.hostname.toLowerCase().replace(/^www\./, '')
  } catch { return '' }
}

/** 找适配器；未知域名返回 generic。 */
export function adapterForUrl(url = '') {
  const host = hostOf(url)
  if (!host) return VIDEO_SITE_ADAPTERS[VIDEO_SITE_ADAPTERS.length - 1]
  for (const a of VIDEO_SITE_ADAPTERS) {
    if (a.id === 'generic') continue
    if (a.hosts.some((h) => host === h || host.endsWith('.' + h))) return a
  }
  return VIDEO_SITE_ADAPTERS[VIDEO_SITE_ADAPTERS.length - 1]
}

/** 按适配器去掉标题里的网站后缀；未知后缀也做常见的浏览器后缀清理。 */
export function cleanAdapterTitle(title = '', adapter = null) {
  let t = clean(title, 200)
  if (!t) return ''
  const a = adapter && typeof adapter === 'object' ? adapter : null
  for (const suffix of (a?.titleSuffixes || [])) {
    if (suffix && t.endsWith(suffix)) t = t.slice(0, -suffix.length).trim()
  }
  t = t.replace(/\s*[-–—|]\s*(Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Opera|Vivaldi|Arc|Safari)\s*$/i, '').trim()
  return t
}

/** 从 pageTitle / ogTitle 猜网站后缀，例如 "标题 - Vimeo" → "- Vimeo"。 */
export function titleSuffixFrom(pageTitle = '', ogTitle = '') {
  const page = clean(pageTitle, 220)
  const og = clean(ogTitle, 200)
  if (!page || !og || page === og) return ''
  if (!page.includes(og)) return ''
  const suffix = page.replace(og, '').trim()
  return suffix.length >= 2 && suffix.length <= 40 ? suffix : ''
}

/** 本地学习表键：host（不再按完整 URL，避免每次查询串失效）。 */
export function learningKey(url = '') {
  return hostOf(url)
}

/** 合并一次站点观察；纯函数，不写盘。 */
export function mergeSiteObservation(book = {}, obs = {}) {
  const src = book && typeof book === 'object' && !Array.isArray(book) ? book : {}
  const out = { ...src }
  const key = clean(obs.host || learningKey(obs.url), 120)
  if (!key) return out
  const prev = src[key] && typeof src[key] === 'object' ? src[key] : {}
  const adapter = obs.adapter && obs.adapter.id ? obs.adapter.id : String(obs.adapter || prev.adapter || 'generic')
  const label = obs.adapter && obs.adapter.label ? obs.adapter.label : String(prev.label || '')
  const suffixes = Array.isArray(prev.titleSuffixes) ? prev.titleSuffixes.slice(0, 8) : []
  const learnedSuffix = clean(obs.titleSuffix || '', 40)
  if (learnedSuffix && !suffixes.includes(learnedSuffix)) suffixes.push(learnedSuffix)
  const ok = obs.ok !== false
  out[key] = {
    schema: SITE_SCHEMA,
    host: key,
    adapter,
    label,
    uses: Math.max(0, Number(prev.uses) || 0) + 1,
    ok: Math.max(0, Number(prev.ok) || 0) + (ok ? 1 : 0),
    lastTitle: clean(obs.title || prev.lastTitle || '', 160),
    lastDurationSec: Math.max(0, Number(obs.durationSec) || Number(prev.lastDurationSec) || 0),
    titleSuffixes: suffixes,
    lastAt: Number(obs.at) || Date.now(),
  }
  return out
}

/** 取学习表里某 URL 已记录的标题后缀。 */
export function learnedTitleSuffix(book = {}, url = '') {
  const key = learningKey(url)
  const rec = book && typeof book === 'object' ? book[key] : null
  return rec && Array.isArray(rec.titleSuffixes) ? rec.titleSuffixes[0] || '' : ''
}

/** 供状态面板看的摘要：只暴露域名/适配器/次数，不暴露完整 URL。 */
export function siteLearningSummary(book = {}, limit = 20) {
  const items = Object.values(book && typeof book === 'object' ? book : {})
    .filter((x) => x && typeof x === 'object')
    .sort((a, b) => Number(b.lastAt || 0) - Number(a.lastAt || 0))
    .slice(0, Math.max(0, limit))
    .map((x) => ({
      host: String(x.host || ''),
      adapter: String(x.adapter || 'generic'),
      label: String(x.label || ''),
      uses: Number(x.uses) || 0,
      ok: Number(x.ok) || 0,
      lastTitle: String(x.lastTitle || ''),
      lastDurationSec: Number(x.lastDurationSec) || 0,
    }))
  return { schema: SITE_SCHEMA, count: Object.keys(book || {}).length, items }
}

/** 是否是我们已明确知道/已学过的可自动处理站点。 */
export function isKnownVideoSite(url = '', book = {}) {
  const a = adapterForUrl(url)
  if (a.id !== 'generic') return true
  const rec = book && typeof book === 'object' ? book[learningKey(url)] : null
  return Boolean(rec && Number(rec.ok) > 0)
}
