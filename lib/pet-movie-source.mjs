// lib/pet-movie-source.mjs —— 电影片源适配层（本地 / B站 / YouTube / 通用网页）
// ============================================================================
// 主人 2026-11-03：
//   「这个方案可以支持各大视频网址吗？」「不是只有本地电影文件」
//   「你自己去 b 站找片看」
//
// ## 这一层只做三件事
//   ① 认出来源：窗口标题 / 用户贴的网址 / 本地路径 → {kind, site, bvid, videoId, url}
//   ② 拿身份：B站 view API / YouTube 页面元数据 / 本地文件（ffprobe 由 media 层做）
//   ③ 拿预览：B站 videoshot 的 10×10 雪碧图（100 帧，0 token）；YouTube storyboard
//
// ## 边界
//   · 不下载正片、不绕过 DRM、不读登录态、不调用需要 cookie 的接口；
//   · 所有网络调用都可注入、可超时、失败只返回错误，不抛异常；
//   · 只取白名单字段：标题/时长/分P/cid/封面预览。简介、剧情、评论一律不取。
// ============================================================================

import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { createHash } from 'node:crypto'
import { adapterForUrl, cleanAdapterTitle } from './pet-video-sites.mjs?v=1'

export const SOURCE_SCHEMA = 'deskpet-movie-source/v1'

/** 不依赖全局 fetch 的原生下载（插件宿主里 global fetch 不一定有） */
function nativeGetBuffer(url, timeoutMs = 12_000, redirects = 3, extraHeaders = null) {
  return new Promise((resolve, reject) => {
    let parsed = null
    try { parsed = new URL(String(url)) } catch { reject(new Error('网址不对')); return }
    const lib = parsed.protocol === 'https:' ? httpsGet : httpGet
    const req = lib(parsed, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        referer: 'https://www.bilibili.com/',
        ...(extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {}),
      },
    }, (res) => {
      const status = Number(res.statusCode) || 0
      if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
        res.resume()
        try { resolve(nativeGetBuffer(new URL(res.headers.location, parsed).toString(), timeoutMs, redirects - 1, extraHeaders)) } catch (e) { reject(e) }
        return
      }
      if (status < 200 || status >= 300) { res.resume(); reject(new Error('HTTP ' + status)); return }
      const chunks = []
      let size = 0
      res.on('data', (c) => { chunks.push(c); size += c.length })
      res.on('end', () => resolve(Buffer.concat(chunks)))
      res.on('error', reject)
    })
    req.setTimeout(Math.max(1000, timeoutMs), () => { try { req.destroy(new Error('超时')) } catch { } })
    req.on('error', reject)
  })
}

/** 常见浏览器进程（小写） */
export const BROWSER_PROCS = [
  'chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc',
  '360se', '360chrome', 'qqbrowser', 'sogouexplorer', 'maxthon', 'iexplore', 'safari',
]

const SITE_SUFFIX = [
  { site: 'bilibili', re: /\s*_哔哩哔哩[\s_]*\(?bilibili\)?\s*$/i },
  { site: 'bilibili', re: /\s*[-_—|]\s*(?:哔哩哔哩|bilibili)\s*$/i },
  { site: 'youtube', re: /\s*[-—|]\s*YouTube\s*$/i },
  { site: 'youtube', re: /\s*_YouTube\s*$/i },
]

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const clean = (s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

/** 从一段文字里抠出第一个 http(s) 网址 */
export function findUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i)
  return m ? m[0].replace(/[)，。；、]+$/, '') : ''
}

/** 安全解析 URL */
export function parseUrl(text) {
  const u = findUrl(text)
  if (!u) return null
  try {
    const x = new URL(u)
    return { url: x.toString(), host: x.hostname.toLowerCase(), path: x.pathname, search: x.search, params: x.searchParams }
  } catch { return null }
}

/** B站链接/文字 → {bvid, aid, page} */
export function parseBilibiliRef(text) {
  const s = String(text || '')
  const b = s.match(/BV[0-9A-Za-z]{10}/)
  const a = s.match(/(?:^|[^\d])av(\d{1,12})(?:[^\d]|$)/i)
  /* ⭐ 2026-11-27：bangumi（番剧/纪录片正片）链接长这样：
   *   https://www.bilibili.com/bangumi/play/ep8009004
   *   B站会把 video/BVxxx 自动重定向到它 ⇒ 地址栏里**只有 ep 号，没有 BV**。
   *   旧版不认 ep ⇒ detectSource 给出 site:'bilibili' 但 bvid/aid 全空
   *   ⇒ autoDetect 的门（isBili && !(bvid||aid)）直接把它当"不是视频站"拦掉
   *   ⇒ 这部片永远 no-profile、不建索引、没有弹幕（真机实锤）。
   *   epId 单独返回，resolve 层负责 ep→BV 反查。 */
  const e = s.match(/bangumi\/play\/ep(\d{5,})/i)
  /* ⭐ 2026-11-29：番剧季页面 /bangumi/play/ss28747 没有 ep 号。
   *   不能因为没 ep 就把它当"不是视频"；seasonId 交给 resolve 层找当前集。 */
  const ss = s.match(/bangumi\/play\/ss(\d+)/i)
  const u = parseUrl(s)
  const isBili = /(?:^|\.)bilibili\.com$/i.test(u?.host || '') || /(?:^|\.)b23\.tv$/i.test(u?.host || '')
  if (!b && !a && !e && !ss && !isBili) return null
  let page = 1
  if (u?.params?.get) page = Math.max(1, Math.floor(num(u.params.get('p'), 1)))
  /* 季页面有时会带 ?ep_id=xxx（从某一集点进来）；优先用它当当前集。 */
  const epQuery = String(u?.params?.get?.('ep_id') || u?.params?.get?.('epId') || '').trim()
  return {
    bvid: b ? b[0] : '',
    aid: a ? a[1] : '',
    /* bangumi 剧集 id（epXXXXX）；不是 bangumi 链接时为空。 */
    epId: e ? e[1] : epQuery,
    /* bangumi 季 id（ssXXXXX）；不是季页面时为空。 */
    seasonId: ss ? ss[1] : '',
    page,
    url: u?.url || '',
  }
}

/** 从 B站番剧/纪录片季页面 HTML 里找当前集 id。
 *  页面加载时会把当前播放状态放在 `episode_info`（或
 *  `play_view_business_info.episode_info`）里；比猜第一集可靠。
 *  解析失败返回空字符串，调用方再走 season API 兜底。 */
export function parseBilibiliSeasonPage(text) {
  const s = String(text || '')
  const patterns = [
    /"episode_info"\s*:\s*\{[\s\S]{0,400}?"ep_id"\s*:\s*(\d{3,})/i,
    /"play_view_business_info"[\s\S]{0,1200}?"episode_info"\s*:\s*\{[\s\S]{0,400}?"ep_id"\s*:\s*(\d{3,})/i,
    /"episode_id"\s*:\s*(\d{3,})/i,
  ]
  for (const re of patterns) {
    const m = s.match(re)
    if (m && m[1]) return String(m[1])
  }
  return ''
}

/** YouTube 链接 → {videoId} */
export function parseYoutubeRef(text) {
  const s = String(text || '')
  const u = parseUrl(s)
  if (!u) return null
  const host = u.host.replace(/^www\./, '')
  let id = ''
  if (host === 'youtu.be') id = u.path.split('/').filter(Boolean)[0] || ''
  else if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (u.path === '/watch') id = u.params.get('v') || ''
    else {
      const m = u.path.match(/^\/(?:shorts|embed|live)\/([0-9A-Za-z_-]{6,})/)
      if (m) id = m[1]
    }
  }
  if (!/^[0-9A-Za-z_-]{6,}$/.test(id)) return null
  return { videoId: id, url: `https://www.youtube.com/watch?v=${id}` }
}

/** 去掉站点后缀，只留片名 */
export function cleanSiteTitle(title, site = '') {
  let t = clean(title, 240)
  t = t.replace(/\s*[-–—]\s*(Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Opera|Vivaldi|Arc|360安全浏览器|360极速浏览器|QQ浏览器|搜狗高速浏览器|Safari)\s*$/i, '').trim()
  for (const s of SITE_SUFFIX) {
    if (site && s.site !== site) continue
    t = t.replace(s.re, '').trim()
  }
  return t
}

/** 从窗口标题/进程识别来源（不联网） */
export function detectSource(input = {}) {
  const title = clean(input.title, 400)
  const proc = String(input.proc || '').toLowerCase()
  const url = String(input.url || findUrl(title) || '').trim()
  const file = String(input.file || '').trim()

  if (file) return { schema: SOURCE_SCHEMA, kind: 'local', site: 'local', file, url: '', title: '', confidence: 'high' }

  const bili = parseBilibiliRef(url || title)
  if (bili && (bili.bvid || bili.aid)) {
    return { schema: SOURCE_SCHEMA, kind: 'stream', site: 'bilibili', bvid: bili.bvid, aid: bili.aid, epId: bili.epId, seasonId: bili.seasonId, page: bili.page, url: bili.url, title: cleanSiteTitle(title, 'bilibili'), confidence: 'high' }
  }
  /* b23 短链 / 只有域名 / **只有 ep 号的 bangumi 链接** / **ss 季页面**：
   * 先认成 B站，解析失败时如实提示补 BV 号。
   * 2026-11-27：epId 放行；2026-11-29：seasonId 也放行 ——
   *   番剧季页面 /bangumi/play/ss28747 没有 ep/BV，旧版会在这里被当成非视频。 */
  if (bili && (bili.url || bili.epId || bili.seasonId)) {
    return { schema: SOURCE_SCHEMA, kind: 'stream', site: 'bilibili', bvid: '', aid: '', epId: bili.epId, seasonId: bili.seasonId, page: bili.page, url: bili.url, title: cleanSiteTitle(title, 'bilibili'), confidence: 'medium' }
  }
  const yt = parseYoutubeRef(url || title)
  if (yt) {
    return { schema: SOURCE_SCHEMA, kind: 'stream', site: 'youtube', videoId: yt.videoId, url: yt.url, title: cleanSiteTitle(title, 'youtube'), confidence: 'high' }
  }
  /* 其它视频网站：没有专属 provider，但只要有网址就记成 generic 直播片源；
   * 后面靠浏览器视频元素探针 + 播放器时长做实时索引，不假装能拿到预览图。 */
  if (/^https?:\/\//i.test(url)) {
    const ad = adapterForUrl(url)
    /* 腾讯视频：cover/page 页里能直接拿到 vid ⇒ 能走官方播放接口抽真帧。 */
    const qq = url.match(/v\.qq\.com\/x\/(?:cover\/[a-z0-9]+\/)?([a-z0-9]+)\.html/i)
    if (qq) {
      const m = url.match(/v\.qq\.com\/x\/cover\/([a-z0-9]+)\//i)
      return {
        schema: SOURCE_SCHEMA, kind: 'stream', site: 'tencent',
        vid: qq[1], cid: m ? m[1] : '', url,
        title: cleanSiteTitle(title, 'generic') || title,
        confidence: 'high',
      }
    }
    /* 爱奇艺：v_/a_ 页面 ⇒ 页面里能读出 tvid/vid ⇒ 能走官方播放接口抽真帧。 */
    const iq = url.match(/(?:^|\.)iqiyi\.com\/(v|a)_([a-z0-9]+)\.html/i)
    if (iq) {
      return {
        schema: SOURCE_SCHEMA, kind: 'stream', site: 'iqiyi',
        qid: iq[2], pageType: iq[1], url,
        title: cleanSiteTitle(title, 'generic') || title,
        confidence: 'high',
      }
    }
    return {
      schema: SOURCE_SCHEMA, kind: 'browser', site: 'generic', url,
      adapter: ad.id, siteLabel: ad.label,
      title: cleanAdapterTitle(cleanSiteTitle(title, 'generic') || title, ad),
      confidence: 'medium',
    }
  }
  const lowerTitle = title.toLowerCase()
  const isBrowser = BROWSER_PROCS.some((p) => proc.includes(p))
  if (isBrowser) {
    if (/(?:哔哩哔哩|bilibili)/i.test(title)) {
      return { schema: SOURCE_SCHEMA, kind: 'browser', site: 'bilibili', url: '', title: cleanSiteTitle(title, 'bilibili'), confidence: 'medium' }
    }
    if (/youtube/i.test(title)) {
      return { schema: SOURCE_SCHEMA, kind: 'browser', site: 'youtube', url: '', title: cleanSiteTitle(title, 'youtube'), confidence: 'medium' }
    }
    return { schema: SOURCE_SCHEMA, kind: 'browser', site: 'generic', url: '', title, confidence: 'low' }
  }
  if (/(?:哔哩哔哩|bilibili)/i.test(lowerTitle)) {
    return { schema: SOURCE_SCHEMA, kind: 'browser', site: 'bilibili', url: '', title: cleanSiteTitle(title, 'bilibili'), confidence: 'medium' }
  }
  if (/youtube/i.test(lowerTitle)) {
    return { schema: SOURCE_SCHEMA, kind: 'browser', site: 'youtube', url: '', title: cleanSiteTitle(title, 'youtube'), confidence: 'medium' }
  }
  return { schema: SOURCE_SCHEMA, kind: 'unknown', site: '', url: '', title, confidence: 'low' }
}

/** 帧序号 → 等间隔时间戳（B站 100 帧 / YouTube storyboard 通用） */
export function timesForFrames(count, durationSec) {
  const n = Math.max(1, Math.floor(num(count, 1)))
  const d = Math.max(0, num(durationSec, 0))
  const out = []
  for (let i = 0; i < n; i++) {
    out.push(n === 1 ? 0 : Math.round((d * i / (n - 1)) * 1000) / 1000)
  }
  return out
}

/** 把 B站 view 接口的 data 归一成我们自己的白名单结构 */
export function normalizeBilibiliView(data) {
  if (!data || typeof data !== 'object') return { ok: false, error: 'B站没返回影片信息' }
  const pages = Array.isArray(data.pages) ? data.pages : []
  const first = pages[0] || {}
  const durationSec = num(data.duration, 0) || pages.reduce((a, p) => a + num(p?.duration, 0), 0)
  return {
    ok: true,
    source: {
      schema: SOURCE_SCHEMA, kind: 'stream', site: 'bilibili',
      bvid: String(data.bvid || ''), aid: data.aid ? String(data.aid) : '',
      cid: data.cid ? String(data.cid) : String(first.cid || ''),
      url: data.bvid ? `https://www.bilibili.com/video/${data.bvid}` : '',
    },
    title: clean(data.title, 160),
    durationSec,
    cover: String(data.pic || ''),
    creatorName: clean(data.owner?.name || data.owner?.mid || '', 80),
    description: clean(data.desc || '', 400),
    pages: pages.map((p, i) => ({
      page: num(p?.page, i + 1), cid: String(p?.cid || ''), title: clean(p?.part || '', 120), durationSec: num(p?.duration, 0),
    })),
  }
}

/** 把 B站 videoshot 接口的 data 归一成雪碧图描述（10×10 共 100 帧） */
export function normalizeBilibiliVideoshot(data, durationSec) {
  if (!data || typeof data !== 'object') return { ok: false, error: 'B站没返回预览图' }
  const images = (Array.isArray(data.image) ? data.image : [data.image]).filter(Boolean).map((u) => {
    const s = String(u)
    return s.startsWith('//') ? 'https:' + s : s
  })
  if (!images.length) return { ok: false, error: 'B站没有预览图' }
  const cols = Math.max(1, num(data.img_x_len, 10))
  const rows = Math.max(1, num(data.img_y_len, 10))
  const perImage = cols * rows
  const count = images.length * perImage
  return {
    ok: true,
    provider: 'bilibili',
    images: images.map((url) => ({
      url,
      width: num(data.img_x_size, 160),
      height: num(data.img_y_size, 90),
      mediaType: /\.png(?:\?|$)/i.test(url) ? 'image/png' : 'image/jpeg',
    })),
    sheets: images.map((url, i) => ({ url, index: i, cols, rows, count: perImage })),
    cols, rows, count,
    times: timesForFrames(count, durationSec),
    intervalSec: count > 1 ? Math.round((num(durationSec, 0) / (count - 1)) * 1000) / 1000 : 0,
  }
}

/** YouTube 页面里的 player response（标题/时长/storyboard spec） */
export function parseYoutubePlayerResponse(html) {
  const s = String(html || '')
  const m = s.match(/"playerResponse"\s*:\s*"(\{[\s\S]*?\})"/)
  let text = ''
  if (m) {
    try { text = JSON.parse('"' + m[1].replace(/\\"/g, '\\"') + '"') } catch { text = '' }
  }
  if (!text) {
    const i = s.indexOf('"videoDetails"')
    if (i < 0) return { ok: false, error: '页面里没有视频信息' }
    text = s.slice(Math.max(0, i - 200), i + 6000)
  }
  const title = (text.match(/"title"\s*:\s*"((?:\\.|[^"\\])*)"/) || [])[1] || ''
  const dur = (text.match(/"lengthSeconds"\s*:\s*"(\d+)"/) || [])[1] || ''
  const spec = (text.match(/(?:storyboards?|playerStoryboardSpecRenderer)[\s\S]{0,800}?"spec"\s*:\s*"((?:\\.|[^"\\])*)"/) || [])[1] || ''
  let cleanTitle = ''
  try { cleanTitle = JSON.parse('"' + title + '"') } catch { cleanTitle = title }
  return {
    ok: Boolean(cleanTitle || dur),
    title: clean(cleanTitle, 160),
    durationSec: num(dur, 0),
    storyboardSpec: spec ? spec.replace(/\\\//g, '/') : '',
  }
}

/** YouTube storyboard spec → 一张或多张预览图描述（尽力解析，失败不抛） */
export function parseYoutubeStoryboardSpec(spec, durationSec) {
  const s = String(spec || '').trim()
  if (!s) return { ok: false, error: '没有 storyboard' }
  const parts = s.split('|')
  if (parts.length < 2) return { ok: false, error: 'storyboard 格式不认识' }
  const template = parts[0]
  const p = parts[1].split('#').map((x) => x.trim())
  const width = num(p[0], 160)
  const height = num(p[1], 90)
  const count = num(p[2], 0)
  const cols = num(p[3], 0)
  const rows = num(p[4], 0)
  if (!count || !cols || !rows) return { ok: false, error: 'storyboard 参数不全' }
  const base = template.replace(/\$L/g, '0').replace(/\$N/g, 'M0')
  return {
    ok: true, provider: 'youtube',
    images: [{ url: base, width, height }],
    cols, rows, count, times: timesForFrames(count, durationSec),
  }
}

/** 创建片源适配器（网络可注入；默认用 DSH 的 web.fetch，再退回全局 fetch） */
export function createMovieSource(deps = {}) {
  const log = (m) => { try { deps.log?.(`[movie-source] ${m}`) } catch { } }
  const timeoutMs = Math.max(1000, num(deps.timeoutMs, 12_000))
  /* 🔴 2026-11-22 真机实测：插件宿主里的 global fetch 返回 52 字符错误体，
   *   DSH web.fetch / nativeGetBuffer 又把弹幕 XML 截到 ~53KB（真实 130KB+）。
   *   ⇒ 宿主注入 fetchXml（走 PowerShell HttpWebRequest，已验证能拿全）优先。 */
  const fetchXml = typeof deps.fetchXml === 'function' ? deps.fetchXml : null

  const withTimeout = async (fn, ms = timeoutMs) => {
    const ctl = new AbortController()
    const timer = setTimeout(() => { try { ctl.abort() } catch { } }, ms)
    try { return await fn(ctl.signal) } finally { clearTimeout(timer) }
  }

  const readBody = (raw) => {
    const body = raw?.body
    if (!body) return ''
    if (typeof body === 'string') return body
    if (body.kind === 'html' || body.kind === 'text' || body.kind === 'json') return String(body.content || '')
    return String(body.content || '')
  }

  /** 取 JSON：注入 > DSH web.fetch > 全局 fetch */
  const fetchJson = async (url) => {
    if (typeof deps.fetchJson === 'function') return deps.fetchJson(url)
    const w = (() => { try { return deps.getWeb ? deps.getWeb() : null } catch { return null } })()
    if (w && typeof w.fetch === 'function') {
      try {
        const raw = await withTimeout((sig) => w.fetch({ url }, sig))
        const body = raw?.body
        if (body && typeof body.content === 'object' && body.content !== null) return body.content
        const text = readBody(raw)
        if (text) return JSON.parse(text)
      } catch { /* 继续走原生下载 */ }
    }
    try { return JSON.parse((await nativeGetBuffer(url, timeoutMs)).toString('utf8')) } catch (e) {
      if (typeof fetch !== 'function') throw e
    }
    const res = await withTimeout((sig) => fetch(url, { signal: sig }))
    const text = await res.text()
    return JSON.parse(text)
  }

  /** 取文本（YouTube 页面 / 腾讯 / 爱奇艺）。
   *  opt.headers：自定义请求头（referer、手机 UA 等；部分站必须带）。
   *  opt.native：只走原生下载（DSH 的 web.fetch 会改写请求头，手机 UA 会被覆盖）。 */
  const fetchText = async (url, opt = {}) => {
    const headers = (opt && typeof opt.headers === 'object' && opt.headers) ? opt.headers : null
    const nativeOnly = Boolean(opt && opt.native)
    if (typeof deps.fetchText === 'function') return deps.fetchText(url, opt)
    const w = (() => { try { return deps.getWeb ? deps.getWeb() : null } catch { return null } })()
    if (!nativeOnly && w && typeof w.fetch === 'function') {
      try {
        const raw = await withTimeout((sig) => w.fetch({ url, headers }, sig))
        const text = readBody(raw)
        if (text) return text
      } catch { /* 继续 */ }
    }
    try { return (await nativeGetBuffer(url, timeoutMs, 3, headers)).toString('utf8') } catch (e) {
      if (typeof fetch !== 'function') throw e
    }
    const res = await withTimeout((sig) => fetch(url, { signal: sig, headers }))
    return await res.text()
  }

  /** 取二进制（预览图） */
  const fetchBytes = async (url) => {
    if (typeof deps.fetchBytes === 'function') return deps.fetchBytes(url)
    const w = (() => { try { return deps.getWeb ? deps.getWeb() : null } catch { return null } })()
    if (w && typeof w.fetch === 'function') {
      try {
        const raw = await withTimeout((sig) => w.fetch({ url }, sig))
        const body = raw?.body
        if (body && (body.kind === 'binary' || body.kind === 'bytes' || body.bytes)) {
          return Buffer.from(body.bytes || body.content || [])
        }
        if (body && body.base64) return Buffer.from(String(body.base64), 'base64')
      } catch { /* 继续走原生下载 */ }
    }
    /* 插件宿主里 global fetch 不一定存在：原生 https 兜底（实测 B站雪碧图可用） */
    try { return await nativeGetBuffer(url, timeoutMs) } catch (e) {
      if (typeof fetch !== 'function') throw e
    }
    const res = await withTimeout((sig) => fetch(url, { signal: sig }))
    const ab = await res.arrayBuffer()
    return Buffer.from(ab)
  }

  /** ⭐ 2026-11-27 bangumi ep 号 → BV 反查（官方公开接口，不读登录态）。
   *  B站把 video/BVxxx 重定向到 bangumi/play/epXXX 后，地址栏只有 ep 号；
   *  这一步把 ep 换回 BV，后面整条链路（view/弹幕/抽帧）都按普通视频走。
   *  同时返回**整季**的集列表（epId → 集名/时长），索引时能知道"看到第几集"。 */
  const resolveBangumiEp = async (epId) => {
    try {
      const j = await fetchJson(`https://api.bilibili.com/pgc/view/web/season?ep_id=${encodeURIComponent(epId)}`)
      if (!j || j.code !== 0 || !j.result) return { ok: false, code: 'bangumi-season', error: String(j?.message || 'B站没返回剧集信息') }
      const season = j.result
      const eps = Array.isArray(season.episodes) ? season.episodes : []
      const cur = eps.find((x) => String(x.id) === String(epId)) || eps[0]
      if (!cur || !cur.bvid) return { ok: false, code: 'bangumi-ep', error: '剧集列表里没找到这一集的 BV 号' }
      return {
        ok: true,
        epId: String(epId),
        bvid: String(cur.bvid),
        title: [season.title, cur.title, cur.long_title].filter(Boolean).join(' '),
        durationSec: Number(cur.duration) > 0 ? Math.round(Number(cur.duration) / 1000) : 0,
        seasonTitle: String(season.title || ''),
        episodeTitle: String(cur.long_title || cur.title || ''),
        episodeIndex: eps.findIndex((x) => String(x.id) === String(epId)) + 1,
        episodeTotal: eps.length,
      }
    } catch (e) {
      return { ok: false, code: 'bangumi-season', error: '查 B站剧集失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  /** 从一季的集列表里挑当前集。
   *  只有页面 HTML 拿不到 `episode_info` 时才走这里；先用标题里的
   *  「第 N 集/话」对，再用集名包含关系。
   *  !!! 对不上就返回 null，**绝不退回第一集**：猜错集比暂时没弹幕更糟。 */
  const pickSeasonEpisode = (eps, title = '') => {
    const list = Array.isArray(eps) ? eps : []
    if (!list.length) return null
    const t = String(title || '')
    const m = t.match(/第\s*(\d{1,4})\s*[集话期]/) || t.match(/(?:^|[\s._-])(\d{1,4})(?:[\s._-]|$)/)
    if (m) {
      const n = Number(m[1])
      if (list[n - 1]) return list[n - 1]
    }
    const hit = list.find((x) => {
      const a = String(x?.title || '').trim()
      const b = String(x?.long_title || '').trim()
      return Boolean((a && t.includes(a)) || (b && t.includes(b)))
    })
    return hit || null
  }

  /** ⭐ 2026-11-29：ss 季页面 → 当前 ep → BV。
   *  B站番剧/纪录片从搜索点进去经常是 `/bangumi/play/ss28747`，
   *  页面本身没有 ep 号；先读页面里的 `episode_info.ep_id`，
   *  读不到再查 season API，最后才用第一集兜底（并标记 guessed）。 */
  const resolveBangumiSeason = async (seasonId, opt = {}) => {
    const sid = String(seasonId || '').trim()
    if (!sid) return { ok: false, code: 'bangumi-season', error: '没有季号' }
    let epId = String(opt.epId || '').trim()
    let via = epId ? 'url' : ''
    if (!epId) {
      try {
        const html = await fetchText(`https://www.bilibili.com/bangumi/play/ss${encodeURIComponent(sid)}`, {
          headers: { referer: 'https://www.bilibili.com/' },
        })
        epId = parseBilibiliSeasonPage(html)
        if (epId) via = 'page'
      } catch { /* 页面拉不到就查 API */ }
    }
    if (!epId) {
      try {
        const j = await fetchJson(`https://api.bilibili.com/pgc/view/web/season?season_id=${encodeURIComponent(sid)}`)
        if (j && j.code === 0 && j.result) {
          const eps = Array.isArray(j.result.episodes) ? j.result.episodes : []
          const cur = pickSeasonEpisode(eps, opt.title)
          if (cur && cur.id) { epId = String(cur.id); via = 'season-api' }
        }
      } catch { /* 下面统一报错 */ }
    }
    if (!epId) return { ok: false, code: 'bangumi-season', error: '季页面里没找到当前集' }
    const ep = await resolveBangumiEp(epId)
    if (!ep.ok) return ep
    return {
      ...ep,
      seasonId: sid,
      epId: String(epId),
      episodeVia: via,
      episodeGuessed: via === 'season-api',
    }
  }

  const getBilibiliView = async (ref) => {
    const q = ref.bvid ? `bvid=${encodeURIComponent(ref.bvid)}` : `aid=${encodeURIComponent(ref.aid)}`
    try {
      const j = await fetchJson(`https://api.bilibili.com/x/web-interface/view?${q}`)
      if (!j || j.code !== 0 || !j.data) return { ok: false, code: 'bili-view', error: String(j?.message || 'B站没返回影片信息') }
      const norm = normalizeBilibiliView(j.data)
      if (norm.ok && ref.page > 1) {
        const pg = norm.pages.find((x) => x.page === ref.page)
        if (pg && pg.cid) { norm.source.cid = pg.cid; norm.title = pg.title || norm.title; norm.durationSec = pg.durationSec || norm.durationSec }
      }
      return norm
    } catch (e) {
      return { ok: false, code: 'bili-view', error: '查 B站影片失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  /** 按关键词搜 B站（浏览器标签页只有标题时用；不读登录态） */
  const searchBilibili = async (keyword, opt = {}) => {
    const kw = clean(keyword, 80)
    if (!kw) return { ok: false, error: '没有关键词' }
    try {
      const j = await fetchJson(`https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}`)
      if (!j || j.code !== 0) return { ok: false, code: 'bili-search', error: String(j?.message || 'B站搜索失败') }
      const list = Array.isArray(j?.data?.result) ? j.data.result : []
      const items = list.slice(0, num(opt.limit, 5)).map((x) => ({
        bvid: String(x?.bvid || ''),
        title: clean(String(x?.title || '').replace(/<[^>]+>/g, ''), 160),
        durationSec: parseDurationText(x?.duration),
        author: clean(x?.author, 60),
        play: num(x?.play, 0),
      })).filter((x) => x.bvid)
      return { ok: true, items }
    } catch (e) {
      return { ok: false, code: 'bili-search', error: 'B站搜索失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  /** B站**真实弹幕**（只读）：每条都带精确时间戳 ——
   *  它是「这一刻观众到底看到了什么」的**天然对齐**依据：
   *    · 覆盖 100%（整部片每个时刻都有）
   *    · 免费、一次 HTTP 就拿到（不用视觉模型逐帧标注，也不烧 token）
   *    · 时间戳就是观众按下发送那一刻的播放位置 ⇒ 天然和画面同步
   *  ⇒ 只当**画面线索**喂给表演层（"这一刻观众在说…"），
   *    ⚠️ 绝不让桌宠照抄别人的原话（提示词里明确禁止）。
   *  ⚠️ 站点自带弹幕关不掉时，这些也正是屏幕上飘着的那批 ——
   *    我们用它当线索，反而比"看不见"更准。 */
  const getBilibiliDanmaku = async (ref = {}) => {
    const decode = (s) => String(s || '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    try {
      let cid = Number(ref.cid) || 0
      let durationSec = Number(ref.durationSec) || 0
      if ((!cid || !durationSec) && ref.bvid) {
        const v = await getBilibiliView(ref)
        if (v?.ok) {
          cid = cid || Number(v.data?.cid || v.source?.cid) || 0
          durationSec = durationSec || Number(v.durationSec) || 0
        }
      }
      if (!cid) return { ok: false, code: 'bili-dm-no-cid', error: '不知道 cid，取不到弹幕' }
      /* 🔴🔴 2026-11-22 真机实测（插件宿主 + 这台机器）：
       *   ① `x/v1/dm/list.so` 现在经常直接 412（反爬）——实测 Node fetch / curl 都一样；
       *   ② 老接口 `comment.bilibili.com/<cid>.xml` 实测 200、**一次给全片**：
       *        · 121 秒视频：515 条 / 44KB
       *        · 1226 秒视频：3600 条 / 305KB，最后一条在 1225 秒（整片覆盖）
       *   ⇒ 先走老接口（一次拿全，不用分段）；它不行再退回新接口逐段取。
       *   两条路都优先走宿主注入的 fetchXml（PowerShell 下载，能拿全 1.2MB）。
       * ⚠️ 不走 fetchText：实测 DSH web.fetch / nativeGetBuffer 会截到 ~53KB。 */
      const fetchOne = async (url) => {
        let text = ''
        if (fetchXml) {
          try {
            const r = await fetchXml(url)
            if (r && r.ok && typeof r.text === 'string' && r.text) text = r.text
          } catch { text = '' }
        }
        try {
          if (!text && typeof fetch === 'function') {
            const res = await withTimeout((sig) => fetch(url, {
              signal: sig,
              headers: { referer: 'https://www.bilibili.com/', 'accept-encoding': 'identity' },
            }))
            if (res && res.ok !== false && typeof res.text === 'function') text = await res.text()
          }
        } catch { text = '' }
        if (!text) {
          try {
            text = await fetchText(url, { headers: { referer: 'https://www.bilibili.com/' } })
          } catch { text = '' }
        }
        return String(text || '')
      }
      const hasD = (t) => /<d p="/.test(String(t || ''))
      const texts = []
      let segments = 0
      /* ① 老接口：一次拿全片（首选） */
      const legacy = await fetchOne(`https://comment.bilibili.com/${cid}.xml`)
      if (hasD(legacy)) { texts.push(legacy); segments = 1 }
      /* ② 老接口不行：新接口按 6 分钟分段并发 */
      if (!texts.length) {
        const segCount = durationSec > 360 ? Math.max(1, Math.min(40, Math.ceil(durationSec / 360))) : 1
        segments = segCount
        const buf = new Array(segCount).fill('')
        let cursor = 0
        const worker = async () => {
          while (cursor < segCount) {
            const seg = cursor
            cursor += 1
            buf[seg] = await fetchOne(`https://api.bilibili.com/x/v1/dm/list.so?oid=${cid}&segment=${seg + 1}`)
          }
        }
        await Promise.all(Array.from({ length: Math.min(4, segCount) }, () => worker()))
        for (const t of buf) if (t) texts.push(t)
      }
      const items = []
      const seen = new Set()
      for (const text of texts) {
        const re = /<d p="([^"]*)">([^<]*)<\/d>/g
        let m
        while ((m = re.exec(String(text || '')))) {
          const p = String(m[1] || '').split(',')
          const t = Number(p[0])
          const body = decode(m[2]).trim()
          if (!Number.isFinite(t) || !body) continue
          const key = `${Math.round(t * 100)}|${body}`
          if (seen.has(key)) continue
          seen.add(key)
          items.push({ t: Math.round(t * 100) / 100, text: body.slice(0, 40) })
        }
      }
      items.sort((a, b) => a.t - b.t)
      return { ok: true, cid, segments, items, count: items.length, rawLen: texts.reduce((n, x) => n + String(x || '').length, 0) }
    } catch (e) {
      return { ok: false, code: 'bili-dm', error: '取 B站弹幕失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  const getBilibiliSheet = async (ref) => {
    const q = ref.bvid ? `bvid=${encodeURIComponent(ref.bvid)}` : `aid=${encodeURIComponent(ref.aid)}`
    const cid = ref.cid ? `&cid=${encodeURIComponent(ref.cid)}` : ''
    try {
      const j = await fetchJson(`https://api.bilibili.com/x/player/videoshot?${q}${cid}`)
      if (!j || j.code !== 0 || !j.data) return { ok: false, code: 'bili-sheet', error: String(j?.message || 'B站没有预览图') }
      return normalizeBilibiliVideoshot(j.data, ref.durationSec)
    } catch (e) {
      return { ok: false, code: 'bili-sheet', error: '取 B站预览图失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  /** B站视频流地址（只读；不下载正片、不读登录态）。
   *  预标注用它抽真实播放帧，替代官方 5–8 秒一张的 videoshot。 */
  const getBilibiliPlayurl = async (ref = {}) => {
    let bvid = String(ref.bvid || '')
    let aid = String(ref.aid || '')
    let cid = String(ref.cid || '')
    try {
      if ((!bvid && !aid) || !cid) {
        const v = await getBilibiliView({ ...ref, page: ref.page || 1 })
        if (v.ok && v.source) {
          bvid = bvid || String(v.source.bvid || '')
          aid = aid || String(v.source.aid || '')
          cid = cid || String(v.source.cid || '')
        }
      }
      if ((!bvid && !aid) || !cid) return { ok: false, code: 'bili-playurl', error: '缺少 B站 BV号/cid' }
      const q = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${encodeURIComponent(aid)}`
      const j = await fetchJson(`https://api.bilibili.com/x/player/playurl?${q}&cid=${encodeURIComponent(cid)}&qn=64&fnval=16&fourk=1`)
      if (!j || j.code !== 0 || !j.data) return { ok: false, code: 'bili-playurl', error: String(j?.message || 'B站没返回视频流') }
      const videos = Array.isArray(j.data?.dash?.video) ? j.data.dash.video : []
      const pick = videos
        .filter((v) => String(v?.codecs || '').toLowerCase().includes('avc'))
        .sort((a, b) => (Number(a?.height) || 0) - (Number(b?.height) || 0))[0]
        || videos.slice().sort((a, b) => (Number(a?.height) || 0) - (Number(b?.height) || 0))[0]
      const url = String(pick?.baseUrl || pick?.base_url || '')
      if (!url) return { ok: false, code: 'bili-playurl', error: 'B站视频流没有可用地址' }
      return {
        ok: true, url,
        width: Number(pick.width) || 0,
        height: Number(pick.height) || 0,
        codecs: String(pick.codecs || ''),
        durationSec: Number(ref.durationSec) || Number(j.data.timelength) / 1000 || 0,
        headers: {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          referer: 'https://www.bilibili.com/',
        },
      }
    } catch (e) {
      return { ok: false, code: 'bili-playurl', error: '取 B站视频流失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  /** 腾讯视频真实播放流（只读；不下载正片、不读登录态）。
   *  实测：h5vv 的 getinfo 直接给 mp4 直链（ul.ui[].url + fn + ?vkey=），
   *  ffmpeg 能直接抽帧 ⇒ 不需要浏览器开口、不需要装扩展、不碰主人的播放器。 */
  const getTencentPlayurl = async (ref = {}) => {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
    try {
      const vid = String(ref.vid || '')
      if (!vid) return { ok: false, code: 'qq-playurl', error: '缺少腾讯视频 vid' }
      const api = `https://h5vv.video.qq.com/getinfo?vids=${encodeURIComponent(vid)}&platform=11001&charge=0&otype=json`
      const raw = await fetchText(api, { headers: { 'user-agent': UA, referer: 'https://v.qq.com/' } })
      const body = String(raw || '').replace(/^[\s\S]*?QZOutputJson=/, '').replace(/;\s*$/, '').trim()
      if (!body || body[0] !== '{') return { ok: false, code: 'qq-playurl', error: '腾讯没返回视频信息' }
      let j = null
      try { j = JSON.parse(body) } catch { j = null }
      if (!j || !j.vl || !Array.isArray(j.vl.vi) || !j.vl.vi.length) {
        return { ok: false, code: 'qq-playurl', error: '腾讯没返回视频流（可能需要登录/地区限制）' }
      }
      const v = j.vl.vi[0] || {}
      const ui = Array.isArray(v.ul?.ui) ? v.ul.ui.filter((x) => x && x.url) : []
      if (!ui.length) return { ok: false, code: 'qq-playurl', error: '腾讯这条视频没有可用的播放地址' }
      /* 优先低清（够看清画面、下载最少）；高清单在 fl.fi 里按分辨率排。 */
      const formats = Array.isArray(j.fl?.fi) ? j.fl.fi : []
      const lowest = formats.filter((f) => Number(f?.drm || 0) === 0)
        .sort((a, b) => (Number(a?.height) || 0) - (Number(b?.height) || 0))[0]
      const target = lowest
        ? (ui.find((x) => Number(x.lmt) === Number(lowest.lmt)) || ui[0])
        : ui[0]
      const fn = String(v.fn || '')
      const url = fn ? `${target.url}${fn}?vkey=${encodeURIComponent(v.fvkey || '')}` : `${target.url}?vkey=${encodeURIComponent(v.fvkey || '')}`
      /* dotinfo 里有广告插播的时间段 ⇒ 别把广告画面当剧情。 */
      let adRanges = []
      try {
        const dot = JSON.parse(String(v.dotinfo || '{}'))
        adRanges = (Array.isArray(dot?.dot) ? dot.dot : [])
          .filter((d) => Number(d?.start_time) >= 0 && Number(d?.end_time) > Number(d?.start_time))
          .map((d) => ({ startSec: num(d.start_time, 0) / 1000, endSec: num(d.end_time, 0) / 1000 }))
      } catch { }
      return {
        ok: true, url,
        width: Number(v.vw) || 0,
        height: Number(v.vh) || 0,
        codecs: 'avc',
        durationSec: num(v.td, 0) || num(ref.durationSec, 0),
        title: clean(v.ti, 160),
        site: 'tencent',
        vid,
        cid: String(v.cid || ref.cid || ''),
        adRanges,
        headers: { userAgent: UA, referer: 'https://v.qq.com/' },
      }
    } catch (e) {
      return { ok: false, code: 'qq-playurl', error: '取腾讯视频流失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  /** 爱奇艺真实播放流（只读）。
   *  实测：手机 UA 的页面里有 tvid/vid；再按官方算法拿 cache.m.iqiyi.com 的 m3u8。 */
  const getIqiyiPlayurl = async (ref = {}) => {
    const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    try {
      const url = String(ref.url || '')
      if (!url) return { ok: false, code: 'iqiyi-playurl', error: '缺少爱奇艺页面地址' }
      const html = await fetchText(url, { headers: { 'user-agent': UA }, native: true })
      const tvid = String((html.match(/"tvid"\s*:\s*"?(\d+)"?/) || [])[1] || ref.tvid || '')
      const vid = String((html.match(/"vid"\s*:\s*"([a-f\d]{8,})"/) || [])[1] || ref.vid || '')
      const durationSec = num((html.match(/"duration"\s*:\s*(\d+)/) || [])[1], 0) || num(ref.durationSec, 0)
      if (!tvid || !vid) return { ok: false, code: 'iqiyi-playurl', error: '爱奇艺页面没读到影片信息（可能需要登录）' }
      const tm = Date.now()
      const sc = createHash('md5')
        .update(`${tm}d5fb4bd9d50c4be6948c97edd7254b0e${tvid}`)
        .digest('hex')
      const api = `http://cache.m.iqiyi.com/jp/tmts/${encodeURIComponent(tvid)}/${encodeURIComponent(vid)}/`
        + `?tvid=${encodeURIComponent(tvid)}&vid=${encodeURIComponent(vid)}`
        + `&src=76f90cbd92f94a2e925d83e8ccd22cb7&sc=${sc}&t=${tm}`
      const raw = await fetchText(api, { headers: { 'user-agent': UA, referer: 'https://www.iqiyi.com/' }, native: true })
      const body = String(raw || '').replace(/^var tvInfoJs=/, '').trim()
      let j = null
      try { j = JSON.parse(body) } catch { j = null }
      if (!j) return { ok: false, code: 'iqiyi-playurl', error: '爱奇艺没返回播放信息' }
      if (String(j.code || '') !== 'A00000') {
        return { ok: false, code: 'iqiyi-playurl', error: j.code === 'A00111' ? '爱奇艺：这片地区不可看' : `爱奇艺返回 ${j.code}` }
      }
      if (!j.data) return { ok: false, code: 'iqiyi-playurl', error: '爱奇艺没返回播放信息' }
      const streams = Array.isArray(j.data.vidl) ? j.data.vidl.filter((s) => s && s.m3u) : []
      if (!streams.length) return { ok: false, code: 'iqiyi-playurl', error: '爱奇艺这条视频没有可播放的地址（可能需要会员）' }
      /* 优先 720P（vd=4）；没有就挑清晰度最高的一条里最省带宽的。 */
      const order = { 4: 0, 5: 1, 17: 2, 21: 3, 2: 4, 19: 5, 1: 6 }
      const pick = streams.slice().sort((a, b) => (order[a.vd] ?? 9) - (order[b.vd] ?? 9))[0]
      return {
        ok: true, url: String(pick.m3u),
        width: 0, height: 0,
        codecs: String(pick.fileFormat || 'm3u8'),
        durationSec: num(j.data.duration, 0) || durationSec,
        site: 'iqiyi',
        tvid, vid,
        headers: { userAgent: UA, referer: 'https://www.iqiyi.com/' },
      }
    } catch (e) {
      return { ok: false, code: 'iqiyi-playurl', error: '取爱奇艺视频流失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  const resolveYoutube = async (ref) => {
    try {
      const html = await fetchText(`https://www.youtube.com/watch?v=${encodeURIComponent(ref.videoId)}`)
      const p = parseYoutubePlayerResponse(html)
      if (!p.ok) return { ok: false, code: 'yt-page', error: 'YouTube 页面没读到视频信息（可能需要登录/被墙）' }
      const sb = parseYoutubeStoryboardSpec(p.storyboardSpec, p.durationSec)
      return {
        ok: true,
        source: { schema: SOURCE_SCHEMA, kind: 'stream', site: 'youtube', videoId: ref.videoId, url: ref.url },
        title: p.title, durationSec: p.durationSec, storyboard: sb.ok ? sb : null,
      }
    } catch (e) {
      return { ok: false, code: 'yt-page', error: 'YouTube 读取失败：' + String(e?.message || e).slice(0, 160) }
    }
  }

  const resolve = async (ref) => {
    if (!ref || typeof ref !== 'object') return { ok: false, code: 'bad-ref', error: '没有片源' }
    if (ref.kind === 'local') return { ok: true, source: { ...ref }, title: ref.title || '', durationSec: 0 }
    if (ref.site === 'bilibili') {
      /* ⭐ bangumi ep / ss：先反查回 BV，再走普通 view 流程。
       *   ep 页面直接查 ep；ss 季页面先找当前 ep（页面状态优先，season API 兜底）。 */
      let epInfo = null
      if (!ref.bvid && !ref.aid && ref.epId) {
        epInfo = await resolveBangumiEp(ref.epId)
      } else if (!ref.bvid && !ref.aid && ref.seasonId) {
        epInfo = await resolveBangumiSeason(ref.seasonId, {
          epId: ref.epId,
          title: ref.title,
        })
      }
      if (!ref.bvid && !ref.aid && !epInfo) {
        return { ok: false, code: 'need-bvid', error: '只知道是 B站，但没拿到 BV 号（在面板贴一下视频网址，或让浏览器只读桥读当前网址）' }
      }
      if (epInfo) {
        if (!epInfo.ok) return epInfo
        const v = await getBilibiliView({ ...ref, bvid: epInfo.bvid, aid: '', epId: epInfo.epId })
        if (!v.ok) return v
        return {
          ...v,
          title: epInfo.title || v.title,
          /* 把剧集上下文带给上层（建档/索引用它知道"第几集/共几集"）。 */
          season: {
            title: epInfo.seasonTitle,
            episodeTitle: epInfo.episodeTitle,
            index: epInfo.episodeIndex,
            total: epInfo.episodeTotal,
            guessed: Boolean(epInfo.episodeGuessed),
          },
          source: {
            ...v.source,
            epId: String(epInfo.epId || ref.epId || ''),
            seasonId: String(ref.seasonId || epInfo.seasonId || ''),
            url: ref.url || v.source?.url,
          },
        }
      }
      const v = await getBilibiliView(ref)
      if (!v.ok) return v
      return { ...v, source: { ...v.source, page: ref.page || 1 } }
    }
    if (ref.site === 'youtube') {
      if (!ref.videoId) return { ok: false, code: 'need-videoid', error: '没拿到 YouTube 视频 ID' }
      return await resolveYoutube(ref)
    }
    /* 腾讯 / 爱奇艺：官方公开接口直接给播放地址（不读登录态、不碰浏览器）。 */
    if (ref.site === 'tencent') {
      if (!ref.vid) return { ok: false, code: 'need-vid', error: '没拿到腾讯视频的 vid' }
      const r = await getTencentPlayurl(ref)
      if (!r.ok) return r
      return {
        ok: true,
        source: { ...ref, kind: 'stream', site: 'tencent' },
        title: r.title || '', durationSec: r.durationSec || 0,
        creatorName: '', description: '',
      }
    }
    if (ref.site === 'iqiyi') {
      if (!ref.url) return { ok: false, code: 'need-url', error: '没拿到爱奇艺的页面地址' }
      const r = await getIqiyiPlayurl(ref)
      if (!r.ok) return r
      return {
        ok: true,
        source: { ...ref, kind: 'stream', site: 'iqiyi' },
        title: ref.title || '', durationSec: r.durationSec || 0,
        creatorName: '', description: '',
      }
    }
    return { ok: false, code: 'no-provider', error: '这个来源暂时只能实时陪看，没法提前建索引' }
  }

  return { resolve, resolveBangumiEp, resolveBangumiSeason, getBilibiliView, getBilibiliSheet, getBilibiliDanmaku, getBilibiliPlayurl, getTencentPlayurl, getIqiyiPlayurl, searchBilibili, resolveYoutube, fetchJson, fetchText, fetchBytes }
}

/** B站搜索结果的 "12:34" → 秒 */
export function parseDurationText(text) {
  const s = String(text || '').trim()
  if (!s) return 0
  const m = s.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/)
  if (!m) return num(s, 0)
  if (m[3]) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
  return Number(m[1]) * 60 + Number(m[2])
}
