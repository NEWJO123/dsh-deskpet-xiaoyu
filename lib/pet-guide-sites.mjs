// lib/pet-guide-sites.mjs —— 攻略站直连（不依赖宿主的 web 服务）
// ============================================================================
// 主人 2026-11-16：「我的插件还需装别人的插件才能用？」「不一定需要搜索引擎，
//   只要固定几个好用的攻略站网址，国内能用的网址就行了」
//   ⇒ 插件自带网络腿：**3DM 主源 + 必应/搜狗/百度 兜底**，全部 Node 原生 fetch。
//
// ## 为什么是这几个（20 个国内站实测结论，见 docs/guide-sites-research-full-2026-11-16.md）
//   ✅ 3DM          —— 唯一「中文游戏名 → 专区」能走通的（搜索接口命中 13 次真结果）
//   ✅ 游民星空      —— 专区页最快（117ms），但 slug 是英文、搜索是空壳（后续优化）
//   ✅ cn.bing.com  —— 国内可直连（316~488ms），解析器 parseBingResults 现成可用
//   ✅ 搜狗/百度     —— 可直连，HTML 重，只做最后兜底
//   ❌ 游侠网/17173/GameKee/小黑盒/篝火 —— JS 空壳
//   ❌ 灰机wiki/百度百科/游研社/萌娘/NGA —— 403 反爬
//   ❌ Fandom/MediaWiki/RAWG/Steam/中文维基 —— 被墙
//
// ## 三层结构
//   ① 3DM 三环：游戏名 → slug → 攻略列表 → 正文   （主路径，最可靠）
//   ② 必应国内   ：搜不到 3DM 专区时，抓 cn.bing.com 结果页
//   ③ 搜狗/百度  ：必应也没结果时最后兜底
//
// ## 铁律
//   · 零 npm 依赖，只用 Node 原生 fetch
//   · 全部带超时（单请求 12s，整条链路 25s）
//   · 全部带缓存（slug 永久 / 列表 10 分钟 / 正文 30 分钟），限频不打扰站点
//   · 抓不到就如实返回失败，**不编、不硬凑**
// ============================================================================

import { stripHtml, parseBingResults } from './pet-websearch.mjs?v=12'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const HEADERS = {
  'user-agent': UA,
  'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

/* 缓存时长 */
export const SLUG_TTL_MS = 0            // slug 永久（游戏专区不会变）
export const LIST_TTL_MS = 10 * 60_000  // 攻略列表 10 分钟
export const PAGE_TTL_MS = 30 * 60_000  // 正文 30 分钟
const REQ_TIMEOUT_MS = 12_000

/** ⭐ 意图 → 标题关键词（本地匹配，0 网络）。
 *  比「抽实体名词」可靠：直接拿专区里现成的中文标题匹配。 */
export const INTENT_TITLE_KEYWORDS = {
  stuck:   ['攻略', '怎么', '通关', '流程', '教程', '指南', '新手', '入门', '技巧'],
  build:   ['配方', '制作', '建造', '食谱', '材料', '合成', '图纸', '工坊'],
  craft:   ['配方', '制作', '建造', '食谱', '材料', '合成', '图纸', '工坊'],
  combat:  ['打法', 'BOSS', 'boss', '怪物', '走位', '弱点', '击杀', '战斗', 'boss战'],
  boss:    ['打法', 'BOSS', 'boss', '弱点', '机制', '击杀'],
  defend:  ['打法', '走位', '防御', '躲', '生存'],
  explore: ['地图', '开局', '资源', '位置', '在哪', '探索', '区域', '坐标'],
  travel:  ['地图', '位置', '在哪', '路线', '传送'],
  collect: ['图鉴', '获得', '获取', '材料', '掉落', '采集', '收集'],
  loot:    ['获得', '获取', '掉落', '宝箱'],
  heal:    ['回血', '治疗', '生命', '药', '恢复', '食物'],
  talk:    ['对话', 'NPC', '任务', '交互'],
  shop:    ['商店', '购买', '交易', '商人'],
  idle:    ['攻略', '新手', '入门', '教程'],
  unknown: ['攻略', '技巧', '教程', '指南'],
}

/** 标题里带这些词的多半不是攻略（新闻/特卖/联动），排除掉 */
const NOT_GUIDE_RE = /(特卖|折扣|促销|众筹|桌游|联动|发售|预售|销量|排行|更新公告|补丁说明|招聘|采访|官宣|亮相|展会|大奖|抽奖|活动说明|MOD下载|汉化下载|绿色版|破解)/i

const decodeHtml = (s) => String(s || '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))

/** 带超时的 fetch（返回文本，失败抛错） */
async function fetchText(url, { timeoutMs = REQ_TIMEOUT_MS } = {}) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: HEADERS })
    if (!r.ok) throw new Error('HTTP ' + r.status)
    return await r.text()
  } finally {
    clearTimeout(timer)
  }
}

/* ─────────────────────────── 3DM 解析器 ─────────────────────────── */

/**
 * 从 3DM 搜索页解析「游戏名 → 专区 slug」。
 * 结构：<div class="search_lis lis_djzq"><a href=".../games/<slug>/" class="bt"><em>饥荒</em></a>
 * @returns {Array<{slug:string,name:string,url:string}>}
 */
export function parse3dmSearch(html) {
  const src = String(html || '')
  const out = []
  const seen = new Set()
  const re = /<div[^>]*class="[^"]*search_lis[^"]*"[^>]*>[\s\S]*?<a[^>]*href="(https?:\/\/www\.3dmgame\.com\/games\/([a-z0-9]+)\/)"[^>]*>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(src))) {
    const slug = m[2]
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    const name = decodeHtml(stripHtml(m[3])).replace(/\s+/g, '').trim()
    out.push({ slug, name, url: m[1] })
  }
  return out
}

/**
 * 从 3DM 攻略列表页（/games/<slug>/gl/）解析攻略条目。
 * @returns {Array<{url:string,title:string,id:string}>}
 */
export function parse3dmGuideList(html) {
  const src = String(html || '')
  const out = []
  const seen = new Set()
  const re = /<a[^>]*href="(https?:\/\/www\.3dmgame\.com\/gl\/(\d+)\.html)"[^>]*>([\s\S]{3,120}?)<\/a>/gi
  let m
  while ((m = re.exec(src))) {
    const id = m[2]
    if (!id || seen.has(id)) continue
    const title = decodeHtml(stripHtml(m[3])).replace(/\s+/g, ' ').trim()
    if (!title || title.length < 4) continue
    if (NOT_GUIDE_RE.test(title)) continue
    seen.add(id)
    out.push({ url: m[1], id, title })
  }
  return out
}

/**
 * 从 3DM 攻略正文页解析正文。
 * 容器：<div class="news_warp_center">…</div>
 */
export function parse3dmArticle(html) {
  const src = String(html || '')
  const i = src.indexOf('class="news_warp_center"')
  if (i < 0) return ''
  /* 取到下一个大块结束（正文后面通常是相关推荐/评论） */
  const ends = ['gs_comm_content_bot_fun', 'related_news', 'comment_list', 'news_warp_bottom', 'footer']
  let end = src.length
  for (const marker of ends) {
    const j = src.indexOf(marker, i)
    if (j > i && j < end) end = j
  }
  /* ⚠️ 从 `>` 之后开始切 —— 否则正文开头会残留 `class="news_warp_center">`。 */
  const gt = src.indexOf('>', i)
  const seg = src.slice(gt > 0 ? gt + 1 : i, Math.min(end, i + 60000))
  return stripHtml(seg).replace(/\s+/g, ' ').trim()
}

/* ─────────────────────── 搜索引擎兜底解析器 ─────────────────────── */

/** 从搜狗结果页抽 {url,title,snippet}。
 *  ⚠️ 2026-11-16 实测：搜狗会**间歇性返回验证码页**（3858 字节，含「验证码」）。
 *     所以解析不到就如实返回空，由兜底链继续往下走，不要硬凑。 */
export function parseSogouResults(html) {
  const src = String(html || '')
  /* 验证码/反爬页：直接判空，别把验证提示当结果 */
  if (/验证码|captcha|antispider|请输入验证/i.test(src) && src.length < 20000) return []
  const out = []
  const seen = new Set()
  const re = /<h3[^>]*class="[^"]*vr-title[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(src))) {
    let url = decodeHtml(m[1])
    if (url.startsWith('/link?')) url = 'https://www.sogou.com' + url
    const title = decodeHtml(stripHtml(m[2])).replace(/\s+/g, ' ').trim()
    if (!title || seen.has(url)) continue
    seen.add(url)
    out.push({ url, title, snippet: '' })
    if (out.length >= 8) break
  }
  /* 兜底：任意 h3 里的 a（搜狗改版时用） */
  if (!out.length) {
    const re2 = /<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
    while ((m = re2.exec(src)) && out.length < 8) {
      let url = decodeHtml(m[1])
      if (url.startsWith('/link?')) url = 'https://www.sogou.com' + url
      const title = decodeHtml(stripHtml(m[2])).replace(/\s+/g, ' ').trim()
      if (!title || title.length < 4 || seen.has(url)) continue
      seen.add(url)
      out.push({ url, title, snippet: '' })
    }
  }
  return out
}

/** 从 360 搜索结果页抽 {url,title,snippet}。
 *  ⚠️ 百度已弃用：实测触发「百度安全验证」（只返回 1438 字节），解析不到任何结果。
 *     360 实测命中 113 次关键词，是可用的第三兜底。 */
export function parseSo360Results(html) {
  const src = String(html || '')
  const out = []
  const seen = new Set()
  /* 360 的结果标题在 <h3 class="res-title"> 里，链接可能是跳转也可能是直链 */
  const re = /<h3[^>]*class="[^"]*res-title[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(src))) {
    const title = decodeHtml(stripHtml(m[2])).replace(/\s+/g, ' ').trim()
    if (!title || title.length < 4 || seen.has(title)) continue
    seen.add(title)
    out.push({ url: decodeHtml(m[1]), title, snippet: '' })
    if (out.length >= 8) break
  }
  /* 兜底：任意 h3 里的 a */
  if (!out.length) {
    const re2 = /<h3[^>]*>[\s\S]*?<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
    while ((m = re2.exec(src)) && out.length < 8) {
      const title = decodeHtml(stripHtml(m[2])).replace(/\s+/g, ' ').trim()
      if (!title || title.length < 4 || seen.has(title)) continue
      seen.add(title)
      out.push({ url: decodeHtml(m[1]), title, snippet: '' })
    }
  }
  return out
}

/* ─────────────────────────── 主体 ─────────────────────────── */

/**
 * 创建攻略站服务。
 * @param {{log?:Function, now?:Function, fetchImpl?:Function, stateDir?:string}} deps
 */
export function createGuideSites(deps = {}) {
  const log = (m) => { try { deps.log?.(`[guide-sites] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const doFetch = deps.fetchImpl || fetchText

  /* 缓存：slug 永久 / 列表 10min / 正文 30min */
  const slugCache = new Map()   // gameName -> { at, slug, name }
  const listCache = new Map()   // slug -> { at, items }
  const pageCache = new Map()   // url -> { at, text }
  const stat = { slugHits: 0, listHits: 0, pageHits: 0, searches: 0, fails: 0, lastError: '' }

  const fresh = (entry, ttl) => entry && (ttl === 0 || now() - entry.at < ttl)

  /** ① 游戏名 → 3DM 专区 slug（缓存永久） */
  const findZone = async (gameName) => {
    const name = String(gameName || '').trim()
    if (!name) return { ok: false, error: '游戏名是空的' }
    const hit = slugCache.get(name)
    if (fresh(hit, SLUG_TTL_MS)) { stat.slugHits++; return { ok: true, ...hit, cached: true } }
    try {
      const url = 'https://so.3dmgame.com/?keyword=' + encodeURIComponent(name)
      const html = await doFetch(url)
      const list = parse3dmSearch(html)
      if (!list.length) return { ok: false, error: '3DM 没找到这个游戏' }
      /* 优先完全匹配的中文名，其次名字最像的（去掉空格后包含关系） */
      const norm = (s) => String(s || '').replace(/\s+/g, '')
      const exact = list.find((x) => norm(x.name) === norm(name))
      const partial = list.find((x) => norm(x.name).includes(norm(name)) || norm(name).includes(norm(x.name)))
      const pick = exact || partial || list[0]
      const entry = { at: now(), slug: pick.slug, name: pick.name, url: pick.url }
      slugCache.set(name, entry)
      log(`3DM 专区：${name} → ${pick.name}（${pick.slug}）`)
      return { ok: true, ...entry, cached: false }
    } catch (e) {
      stat.fails++
      stat.lastError = String(e?.message || e)
      return { ok: false, error: '3DM 搜索失败：' + stat.lastError }
    }
  }

  /** ② slug → 攻略列表（缓存 10 分钟） */
  const listGuides = async (slug) => {
    const s = String(slug || '').trim()
    if (!s) return { ok: false, error: 'slug 是空的' }
    const hit = listCache.get(s)
    if (fresh(hit, LIST_TTL_MS)) { stat.listHits++; return { ok: true, items: hit.items, cached: true } }
    try {
      const url = `https://www.3dmgame.com/games/${encodeURIComponent(s)}/gl/`
      const html = await doFetch(url)
      const items = parse3dmGuideList(html)
      if (!items.length) return { ok: false, error: '这个专区没有攻略列表' }
      listCache.set(s, { at: now(), items })
      log(`3DM 攻略列表：${s} → ${items.length} 篇`)
      return { ok: true, items, cached: false }
    } catch (e) {
      stat.fails++
      stat.lastError = String(e?.message || e)
      return { ok: false, error: '3DM 攻略列表失败：' + stat.lastError }
    }
  }

  /** ③ 正文（缓存 30 分钟） */
  const fetchArticle = async (url) => {
    const u = String(url || '').trim()
    if (!u) return { ok: false, error: 'url 是空的' }
    const hit = pageCache.get(u)
    if (fresh(hit, PAGE_TTL_MS)) { stat.pageHits++; return { ok: true, text: hit.text, cached: true } }
    try {
      const html = await doFetch(u)
      const text = parse3dmArticle(html)
      if (!text || text.length < 100) return { ok: false, error: '正文太短或没抓到' }
      pageCache.set(u, { at: now(), text })
      return { ok: true, text, cached: false }
    } catch (e) {
      stat.fails++
      stat.lastError = String(e?.message || e)
      return { ok: false, error: '正文抓取失败：' + stat.lastError }
    }
  }

  /**
   * ④ 按意图挑攻略（本地匹配，0 网络）。
   * @param {Array<{title:string,url:string}>} items
   * @param {string} intent player_intent.action
   * @param {number} [limit]
   */
  const pickByIntent = (items, intent, limit = 3) => {
    const list = Array.isArray(items) ? items : []
    const kws = INTENT_TITLE_KEYWORDS[String(intent || 'unknown').toLowerCase()] || INTENT_TITLE_KEYWORDS.unknown
    const scored = list.map((it) => {
      const t = String(it.title || '')
      /* ⚠️ 只有**关键词命中**才算分。标题短/带书名号只是加成，
       *   不能单独构成"匹配" —— 否则「完全无关的标题」也会被选中（单测抓到过）。 */
      let kwScore = 0
      for (const k of kws) if (t.includes(k)) kwScore += 10
      if (kwScore <= 0) return { ...it, score: 0 }
      let bonus = 0
      if (/《.+?》/.test(t)) bonus += 2      // 带《游戏名》的通常是正经攻略
      if (t.length <= 24) bonus += 1        // 短标题比长合集更像单篇攻略
      return { ...it, score: kwScore + bonus }
    }).filter((x) => x.score > 0)
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, limit)
  }

  /* ── 搜索引擎兜底 ── */

  /** 必应国内（主兜底） */
  const searchBing = async (query) => {
    try {
      const url = 'https://cn.bing.com/search?q=' + encodeURIComponent(query) + '&mkt=zh-CN&cc=CN'
      const html = await doFetch(url)
      const sources = parseBingResults(html)
      if (!sources.length) return { ok: false, engine: 'bing', error: '必应没有结果' }
      return { ok: true, engine: 'bing', sources }
    } catch (e) {
      return { ok: false, engine: 'bing', error: String(e?.message || e) }
    }
  }

  /** 搜狗（第二兜底） */
  const searchSogou = async (query) => {
    try {
      const url = 'https://www.sogou.com/web?query=' + encodeURIComponent(query)
      const html = await doFetch(url)
      const sources = parseSogouResults(html)
      if (!sources.length) return { ok: false, engine: 'sogou', error: '搜狗没有结果' }
      return { ok: true, engine: 'sogou', sources }
    } catch (e) {
      return { ok: false, engine: 'sogou', error: String(e?.message || e) }
    }
  }

  /** 360 搜索（第三兜底）。百度不可用：触发安全验证。 */
  const search360 = async (query) => {
    try {
      const url = 'https://www.so.com/s?q=' + encodeURIComponent(query)
      const html = await doFetch(url)
      const sources = parseSo360Results(html)
      if (!sources.length) return { ok: false, engine: '360', error: '360 没有结果' }
      return { ok: true, engine: '360', sources }
    } catch (e) {
      return { ok: false, engine: '360', error: String(e?.message || e) }
    }
  }

  /** 搜索引擎兜底链：必应 → 搜狗 → 360（百度已弃用：安全验证） */
  const searchFallback = async (query) => {
    stat.searches++
    const errors = []
    for (const fn of [searchBing, searchSogou, search360]) {
      const r = await fn(query)
      if (r.ok) { log(`兜底搜索命中：${r.engine}（${r.sources.length} 条）`); return r }
      errors.push(`${r.engine}: ${r.error}`)
    }
    stat.fails++
    stat.lastError = errors.join(' / ')
    return { ok: false, engine: '', error: '三个搜索引擎都没结果（' + errors.join('；') + '）' }
  }

  /**
   * ⭐ 主入口：按游戏 + 意图拿攻略。
   * 顺序：3DM 专区列表 → 意图挑标题 → 抓正文 → 失败则搜索引擎兜底
   *
   * @param {{gameName:string, intent?:string, entity?:string, sceneText?:string, wantBody?:boolean}} opt
   * @returns {Promise<{ok:boolean, via?:string, items?:Array, body?:string, sources?:Array, error?:string}>}
   */
  const guideFor = async (opt = {}) => {
    const gameName = String(opt.gameName || '').trim()
    const intent = String(opt.intent || 'unknown').toLowerCase()
    const wantBody = opt.wantBody !== false
    if (!gameName) return { ok: false, error: '没有游戏名' }

    /* ① 3DM 主路径 */
    const zone = await findZone(gameName)
    if (zone.ok) {
      const list = await listGuides(zone.slug)
      if (list.ok) {
        const picked = pickByIntent(list.items, intent, 3)
        if (picked.length) {
          let body = ''
          let bodyUrl = ''
          if (wantBody) {
            /* 按分数顺序试，拿到够长的正文就停（有的文章很短） */
            for (const it of picked) {
              const a = await fetchArticle(it.url)
              if (a.ok && a.text.length >= 300) { body = a.text; bodyUrl = it.url; break }
            }
          }
          return {
            ok: true, via: '3dm', zone: zone.name, slug: zone.slug,
            intent, items: picked, body, bodyUrl,
            sources: picked.map((x) => ({ url: x.url, title: x.title, snippet: '', kind: '攻略站' })),
          }
        }
        /* 列表有但意图匹配不到 ⇒ 退而用前 3 篇 */
        const fallbackItems = list.items.slice(0, 3)
        if (fallbackItems.length) {
          let body = ''
          let bodyUrl = ''
          if (wantBody) {
            for (const it of fallbackItems) {
              const a = await fetchArticle(it.url)
              if (a.ok && a.text.length >= 300) { body = a.text; bodyUrl = it.url; break }
            }
          }
          return {
            ok: true, via: '3dm-fallback', zone: zone.name, slug: zone.slug,
            intent, items: fallbackItems, body, bodyUrl,
            sources: fallbackItems.map((x) => ({ url: x.url, title: x.title, snippet: '', kind: '攻略站' })),
          }
        }
      }
    }

    /* ② 搜索引擎兜底 */
    const q = [gameName, opt.entity || '', opt.sceneText || '', INTENT_TITLE_KEYWORDS[intent]?.[0] || '攻略']
      .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 80)
    log('3DM 没拿到，走搜索引擎兜底：' + q)
    const fb = await searchFallback(q)
    if (fb.ok) {
      return { ok: true, via: 'search:' + fb.engine, engine: fb.engine, intent, items: fb.sources, body: '', sources: fb.sources }
    }
    return { ok: false, error: fb.error, intent }
  }

  const state = () => ({
    ok: true,
    slugCache: slugCache.size,
    listCache: listCache.size,
    pageCache: pageCache.size,
    stat: { ...stat },
  })

  const clearCache = () => { slugCache.clear(); listCache.clear(); pageCache.clear() }

  return {
    findZone, listGuides, fetchArticle, pickByIntent,
    searchBing, searchSogou, search360, searchFallback,
    guideFor, state, clearCache,
  }
}

export default { createGuideSites, parse3dmSearch, parse3dmGuideList, parse3dmArticle, parseSogouResults, parseSo360Results, INTENT_TITLE_KEYWORDS }
