// lib/pet-websearch.mjs —— 游戏专区的联网搜索/抓网页（薄封装 DSH 的 web 服务）
// ============================================================================
// 2026-11-01 阶段 1
//
// 🔴 重要：不自己写 HTTP 搜索、不引入搜索 SDK。
//   DSH 已经有 `ctx.get('web')`：
//     web.search({ query, maxResults }) -> { content?, sources:[{url,title,snippet,publishedAt}], truncated }
//     web.fetch({ url })               -> { url, statusCode, body:{kind:'html'|'text',content}, truncated }
//   这里只做三件薄事：
//     ① 参数校验/超时
//     ② 短期缓存（相同问题不重复请求）
//     ③ 把 HTML 变纯文本（给模型看，不带标签）
//
// 隐私：只发送搜索关键词，**绝不**发送截图或个人文件。
// ============================================================================

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const SEARCH_TTL_MS = 6 * 3600 * 1000
export const FETCH_TTL_MS = 12 * 3600 * 1000
export const WEBSEARCH_STAMP = 'pet-websearch-v11'
const CACHE_MAX = 160
const CACHE_MAX_BYTES = 8 * 1024 * 1024

export function stripHtml(html) {
  let s = String(html || '')
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
  s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ')
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
  s = s.replace(/<!--[\s\S]*?-->/g, ' ')
  /* ⭐ 2026-11-12：Wiki 的配方是**图标 + 数量**，材料名只在 <a title>/<img title> 里。
   *   以前直接剥掉 <img> ⇒ 正文只剩「制作配方 2 2 1」⇒ 模型只能瞎猜成"花瓣"。
   *   现在把带中文 title 的图标链接/图片还原成文字（跳过装饰图标）。 */
  const cn = (x) => /[\u4e00-\u9fa5]/.test(String(x || ''))
  s = s.replace(/<a\b[^>]*title="([^"]+)"[^>]*>\s*<img\b[^>]*>\s*<\/a>/gi,
    (m, t) => cn(t) ? ` ${t} ` : ' ')
  s = s.replace(/<img\b[^>]*>/gi, (m) => {
    const t = (/\btitle="([^"]+)"/i.exec(m) || /\balt="([^"]+)"/i.exec(m) || [])[1] || ''
    return cn(t) ? ` ${t} ` : ' '
  })
  s = s.replace(/<\/(p|div|li|tr|h[1-6]|section|article|br)>/gi, '\n')
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<[^>]+>/g, ' ')
  s = s.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
  s = s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
  s = s.split('\n').map((x) => x.trim()).filter((x) => x).join('\n').trim()
  return s
}

/**
 * ⭐ 2026-11-12：灰机/BWIKI 的词条正文里常夹着 ECharts 的 JSON 配置
 *   （`{"color":[...],"backgroundColor":...}`），stripHtml 去不掉（它是正文文本节点）。
 *   实测「饥荒 火把」的词条前 1KB 全是 JSON，模型只能看到图表代码 ⇒ 说"配方没拿到"。
 *   这里把包含 color/series/grid/tooltip 的大 JSON 块整段删掉，再清掉残留的脚本式赋值。
 */
export function stripWikiNoise(text) {
  let s = String(text || '')
  for (let guard = 0; guard < 50; guard++) {
    let cut = false
    for (let i = 0; i < s.length; i++) {
      if (s[i] !== '{') continue
      let depth = 0, end = -1
      for (let j = i; j < s.length; j++) {
        if (s[j] === '{') depth++
        else if (s[j] === '}') { depth--; if (depth === 0) { end = j; break } }
      }
      if (end > i && end - i > 40 && /"(color|series|grid|tooltip|legend|xAxis|yAxis)"/.test(s.slice(i, end + 1))) {
        s = s.slice(0, i) + ' ' + s.slice(end + 1)
        cut = true
        break
      }
    }
    if (!cut) break
  }
  s = s.replace(/\b(var|function)\s+[\w$]+\s*=\s*[^;]{20,};?/g, ' ')
  s = s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
  return s.split('\n').map((x) => x.trim()).filter((x) => x).join('\n').trim()
}

/* ⭐ 2026-11-15：灰机 Wiki 对不存在的词条会返回「本页面目前没有内容…」的**空壳页**，
 *   长度远超 20，以前会被当成正文喂给模型 ⇒ 模型据此硬编攻略。
 *   这里统一判定：命中空壳话术 ⇒ 空；正文不足 20 字 ⇒ 空；20~80 字的短页只有在
 *   带正文标点/数字时才认（小词条可能真的只有一两句，导航条则没有这些特征）。 */
export const WIKI_EMPTY_RE = /本页面目前没有内容|没有权限创建此页面|This page does not exist|There is currently no text|页面不存在|暂无内容/i

/** text 是不是一段可用的 Wiki 正文（false = 空壳/太短）。 */
export function isWikiContent(text) {
  const s = String(text ?? '').trim()
  if (!s) return false
  if (WIKI_EMPTY_RE.test(s)) return false
  if (s.length < 20) return false
  if (s.length < 80) return /[。！？.!?；;：:\n]/.test(s) || /\d/.test(s)
  return true
}

export function cacheKeyOf(kind, query) {
  return String(kind) + ':' + String(query || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

export function pruneCache(cache, ts, max = CACHE_MAX) {
  const entries = Object.entries(cache || {})
    .filter(([, v]) => v && Number(v.at) > 0 && ts - Number(v.at) < Math.max(SEARCH_TTL_MS, FETCH_TTL_MS))
    .sort((a, b) => Number(b[1].at) - Number(a[1].at))
  return Object.fromEntries(entries.slice(0, max))
}

/** 粗分类来源：官方 / Wiki / 攻略站 / 玩家社区 / 普通网页。
 *  只根据域名和标题做保守判断，拿不准就写“网页”，绝不冒充官方。 */
export function classifySource(url, title = '') {
  const s = (String(url || '') + ' ' + String(title || '')).toLowerCase()
  if (/steampowered\.com|epicgames\.com|nintendo\.|playstation\.|xbox\.|microsoft\.com|official|官网|官方/.test(s)) return '官方/商店'
  if (/wiki|fandom|huijiwiki|gamepedia|moegirl|百科|bilibili.com\/read/.test(s)) return 'Wiki'
  if (/zhihu\.com|tieba\.baidu|reddit\.com|nga\.|bilibili\.com|douyin\.com|discord/.test(s)) return '玩家社区'
  if (/gamersky|3dmgame|ali213|17173|duowan|game8|gamesradar|ign\.com|攻略/.test(s)) return '攻略站'
  return '网页'
}

/** 把 web.search 的结果整理成我们面板要的形状（来源必须有 url） */
export function normalizeSearchResult(raw) {
  const sources = (Array.isArray(raw?.sources) ? raw.sources : [])
    .filter((s) => s && /^https?:\/\//i.test(String(s.url || '')))
    .map((s) => ({
      url: String(s.url).slice(0, 1000),
      title: String(s.title || '').slice(0, 200),
      snippet: String(s.snippet || '').slice(0, 600),
      publishedAt: String(s.publishedAt || '').slice(0, 60),
      kind: classifySource(s.url, s.title),
    }))
  return {
    content: String(raw?.content || '').slice(0, 12000),
    sources: sources.slice(0, 8),
    truncated: Boolean(raw?.truncated),
  }
}

export function extractPublishedAt(text) {
  const s = String(text || '')
  const m = /(\d{4}\s*[年\/-]\s*\d{1,2}\s*[月\/-]\s*\d{1,2}\s*日?)/.exec(s)
  if (m) return m[1].replace(/\s+/g, '')
  const rel = /(\d+\s*(?:天|小时|分钟|分钟前|天前|小时前|分钟前)前)/.exec(s)
  return rel ? rel[1] : ''
}

function decodeHtmlText(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&#x27;/gi, "'")
    .replace(/\s+/g, ' ').trim()
}

/** 纯函数：从 Bing HTML 搜索结果里抽 {url,title,snippet}（搜索服务不可用时的兜底） */
export function parseBingResults(html) {
  const src = String(html || '')
  /* 明确“没有结果”页面：不要退回到侧栏/热搜的 h2 链接，否则会把“星字解释”当成游戏资料。 */
  if (/没有与此相关的结果|There are no results for/i.test(src)) return []
  const blocks = src.match(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"[\s\S]*?<\/li>/gi) || []
  const out = []
  for (const block of blocks) {
    const a = /<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block)
    if (!a) continue
    const url = decodeHtmlText(a[1])
    if (!/^https?:\/\//i.test(url)) continue
    const title = decodeHtmlText(a[2])
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block)
    const snippet = p ? decodeHtmlText(p[1]) : ''
    out.push({ url, title: title.slice(0, 200), snippet: snippet.slice(0, 600), publishedAt: extractPublishedAt(snippet), kind: classifySource(url, title) })
    if (out.length >= 8) break
  }
  if (!out.length) {
    const re = /<h2[^>]*>[\s\S]*?<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
    let m
    while ((m = re.exec(src)) && out.length < 8) {
      const url = decodeHtmlText(m[1]); const title = decodeHtmlText(m[2]).slice(0, 200)
      out.push({ url, title, snippet: '', publishedAt: '', kind: classifySource(url, title) })
    }
  }
  return out
}

/**
 * ⭐ 2026-11-15：从 DuckDuckGo HTML 结果页抽 {url,title,snippet}（第二兜底引擎）。
 *   为什么加：主人「攻略网站不够全」—— Bing 搜不到的（索引差异/降权），DDG 常有。
 *   DDG 的链接是 //duckduckgo.com/l/?uddg=<urlencoded> 跳转，要解出真地址。
 */
export function parseDuckResults(html) {
  const src = String(html || '')
  if (/No  results|no results were found/i.test(src)) return []
  const as = [...src.matchAll(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
  const snips = [...src.matchAll(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)]
  const out = []
  for (let i = 0; i < as.length; i++) {
    let url = decodeHtmlText(as[i][1])
    const title = decodeHtmlText(as[i][2])
    const uddg = /[?&]uddg=([^&]+)/.exec(url)
    if (uddg) { try { url = decodeURIComponent(uddg[1]) } catch { /* 保持原样 */ } }
    if (!/^https?:\/\//i.test(url)) continue
    const snippet = snips[i] ? decodeHtmlText(snips[i][1]) : ''
    out.push({ url: url.slice(0, 1000), title: title.slice(0, 200), snippet: snippet.slice(0, 600), publishedAt: extractPublishedAt(snippet), kind: classifySource(url, title) })
    if (out.length >= 8) break
  }
  return out
}

/** 纯函数：过滤明显不相关的网页兜底结果（防止 Bing 把“不存在”拆成单字词典页）。
 *
 * 🔴🔴 2026-11-12 主人：「玩游戏的时候自动联网查询的攻略你怎么设计的，感觉你搜不准啊」。
 *
 * ## 病根（原来这套过滤太松）
 *   中文按 **3 字片段**切片，只要标题里含任意一个片段就算相关。
 *   而「原神」「攻略」「怎么打」这种高频片段，会把**任何**游戏攻略页都放进来
 *   ⇒ 她看到的是"通用攻略"，跟眼前这一屏画面没关系 ⇒ 搜不准。
 *
 * ## 修法（参考 RAG 领域的 query-rewrite + relevance-filter 做法）
 *   ① 从查询里抽出**主体词**（游戏名/怪物名/道具名），它必须在标题里出现；
 *   ② 主体词之外的**具体限定词**（怪物/地点/道具）至少命中一个；
 *   ③ 「攻略/怎么打/机制」这类泛词**不参与判分**（它们对区分度是负贡献）。
 *   ⇒ 宁可返回空（她老实说"这条没查到"），也不拿通用攻略糊弄。 */
export function filterRelevantSources(sources, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  const cjkAll = q.replace(/[^\u4e00-\u9fa5]/g, '')
  /* 泛词表：这些词命中不算"相关"（任何攻略页都有）。 */
  const GENERIC = /^(攻略|怎么打|怎么|机制|打法|教程|方法|技巧|介绍|大全|指南|位置|获取|任务|活动|版本|更新|最新|什么|如何|哪里|在哪)$/
  const tokens = []
  /* 中文：按 2~4 字滑窗抽候选，再按泛词表过滤 */
  for (let n = 4; n >= 2; n--) {
    for (let i = 0; i + n <= cjkAll.length; i++) {
      const t = cjkAll.slice(i, i + n)
      if (GENERIC.test(t)) continue
      if (tokens.includes(t)) continue
      /* ⚠️ 不能因为"被长词覆盖"就跳过短词：标题里常有空格/标点，
       *   长串「饥荒火把」匹配不上，而「饥荒」「火把」两个短词都能命中。
       *   多留短词只会提高召回，泛词已在上面剔掉。 */
      tokens.push(t)
    }
  }
  /* 英文/数字词 */
  for (const w of (q.match(/[a-z0-9_]{3,}/g) || [])) if (!tokens.includes(w)) tokens.push(w)
  if (!tokens.length) return []
  /* ⚠️ 2026-11-12 实测：把"第一个 token 当主体词、必须命中"太脆 ——
   *   「原神 深渊法师 怎么打」抽出来的第一个 token 可能是「深渊」，
   *   而攻略标题常常只写「原神」不写「深渊」⇒ 全被挡掉（实测返回空）。
   *   ⇒ 改成两条独立判据：
   *     ① 标题里要命中**至少两个**不同 token（中文标题通常短，两个就有区分度）
   *     ② 或者命中一个 token 且它长度 ≥3（长词本身就是强信号）
   *   ⇒ 泛词（攻略/怎么打/机制…）已经在上面剔掉了，不参与。 */
  const MIN_HITS = 2
  return (sources || []).filter((s) => {
    const hay = (String(s.title || '') + ' ' + String(s.snippet || '')).toLowerCase()
    let hits = 0
    let strong = false
    for (const t of tokens) {
      if (!hay.includes(t)) continue
      hits++
      if (t.length >= 3) strong = true
    }
    return hits >= MIN_HITS || (hits >= 1 && strong)
  })
}

/* ══ 2026-11-12：游戏攻略搜索（不是通用网页搜索）══════════════════════
 *
 * 调研结论：
 *   · 游戏攻略的核心是**实体**（怪名/Boss/道具/任务），不是画面描述句；
 *   · 通用门户（游民星空/TapTap/3DM）只有新手通稿，专项答案在游戏 Wiki；
 *   · Wiki 的 MediaWiki API 可以按词条精确检索，正文含配方/数值/机制。
 *
 * 所以：先找这款游戏的 Wiki（灰机/BWIKI/Fandom/wiki.gg），用实体名直接查词条；
 *      查不到再走通用搜索，但必须过"实体 + 游戏名"双重过滤。
 */
const WIKI_HOST_RE = /(^|\.)huijiwiki\.com$|^wiki\.biligame\.com$|(^|\.)fandom\.com$|(^|\.)wiki\.gg$|(^|\.)moegirl\.org\.cn$|(^|\.)strategywiki\.org$|(^|\.)minecraft\.wiki$/i

/* ⭐ 2026-11-15 主人：「查游戏攻略的网站还不够全」—— 直连 wiki（非 MediaWiki 站）。
 *   fextralife 是西式 ARPG 最大的攻略 wiki 群（艾尔登法环/黑魂/怪物猎人…），
 *   百度百科兜底中文冷门游戏；两者没有 api.php，只能直连词条页。 */
const DIRECT_WIKI_HOST_RE = /(^|\.)fextralife\.com$|^baike\.baidu\.com$/i

export function wikiApiOf(url) {
  try {
    const u = new URL(String(url || ''))
    const host = u.hostname.toLowerCase()
    if (/(^|\.)huijiwiki\.com$/.test(host)) return `https://${host}/api.php`
    if (host === 'wiki.biligame.com') {
      const slug = u.pathname.split('/').filter(Boolean)[0] || ''
      return slug ? `https://wiki.biligame.com/${slug}/api.php` : ''
    }
    if (/(^|\.)fandom\.com$/.test(host)) {
      const seg = u.pathname.split('/').filter(Boolean)[0] || ''
      return `https://${host}/${seg === 'zh' ? 'zh/' : ''}api.php`
    }
    if (/(^|\.)wiki\.gg$/.test(host)) return `https://${host}/api.php`
    /* ⭐ 2026-11-15 扩源：萌娘百科（二次元游戏主力）/ StrategyWiki / Minecraft Wiki */
    if (/(^|\.)moegirl\.org\.cn$/.test(host)) return `https://${host}/api.php`
    if (/(^|\.)strategywiki\.org$/.test(host)) return `https://strategywiki.org/api.php`
    if (/(^|\.)minecraft\.wiki$/.test(host)) return `https://minecraft.wiki/api.php`
  } catch { }
  return ''
}

/** ⭐ 2026-11-15：直连 wiki 的词条页前缀（非 MediaWiki，没有 api.php）。
 *  fextralife 每款游戏一个子域，词条就是根路径；百度百科走 /item/<词条>。 */
export function directWikiPrefixOf(url) {
  try {
    const u = new URL(String(url || ''))
    const host = u.hostname.toLowerCase()
    if (/(^|\.)fextralife\.com$/.test(host)) return `https://${host}`
    if (host === 'baike.baidu.com') return 'https://baike.baidu.com/item'
  } catch { }
  return ''
}

/** ⭐ 2026-11-15：wiki 域名的词条页直连前缀（wikiSearch 的直连兜底用）。
 *  各家 MediaWiki 的词条路径不一样：biligame 带 slug、moegirl/minecraft.wiki 在根路径、
 *  其它（huijiwiki/fandom/wiki.gg/strategywiki）在 /wiki/ 下；直连群走 directWikiPrefixOf。 */
export function wikiPrefixOf(url) {
  try {
    const u = new URL(String(url || ''))
    const host = u.hostname.toLowerCase()
    if (host === 'wiki.biligame.com') {
      const slug = u.pathname.split('/').filter(Boolean)[0] || ''
      return slug ? `https://wiki.biligame.com/${slug}` : ''
    }
    if (/(^|\.)fandom\.com$/.test(host)) return `https://${host}/wiki`
    if (/(^|\.)moegirl\.org\.cn$/.test(host)) return `https://${host}`
    if (/(^|\.)minecraft\.wiki$/.test(host)) return 'https://minecraft.wiki'
    if (/(^|\.)huijiwiki\.com$/.test(host) || /(^|\.)wiki\.gg$/.test(host) || /(^|\.)strategywiki\.org$/.test(host)) return `https://${host}/wiki`
  } catch { }
  return directWikiPrefixOf(url)
}

/** ⭐ 2026-11-15 主人点名：攻略门户第三兜底（3DM/游民星空）——
 *  实测你机器上 3DM 557ms / 游民 1.5s 全通；wiki 没建库的新游靠它们的 site: 搜索补。
 *  site: 本身就是强约束，两个词就够；生成两个查询词，查不到交给上层老实报缺。 */
export function buildPortalQueries(gameName, entity = '') {
  const g = String(gameName || '').trim()
  if (!g) return []
  const e = String(entity || '').trim().slice(0, 20)
  const tail = e ? ` ${e}` : ''
  return [
    `site:gamersky.com ${g}${tail}`,
    `site:3dmgame.com ${g}${tail}`,
  ]
}

/** 攻略搜索词：人话、实体优先、不带画面描述。 */
export function buildGuideQueries({ gameName, aliases = [], entity = '', question = '' } = {}) {
  const g = String(gameName || '').trim()
  if (!g) return []
  const e = String(entity || '').trim().slice(0, 20)
  const q = String(question || '').trim().slice(0, 40)
  const out = []
  const add = (s) => { const x = String(s || '').trim(); if (x && !out.includes(x)) out.push(x) }
  if (q) {
    add(`${g} ${q}`)
    if (e && !q.includes(e)) add(`${g} ${e} ${q}`)
  } else if (e) {
    /* 玩家真实搜法：名字 + 怎么打/弱点/位置；不是"角色站在左边" */
    add(`${g} ${e}`)
    add(`${g} ${e} 攻略`)
    add(`${g} ${e} 怎么过`)
  } else {
    /* 没有实体就别硬凑攻略：只查版本公告/基础资料 */
    add(`${g} 更新公告`)
    add(`${g} 新手 攻略`)
  }
  return out.slice(0, 3)
}

/**
 * ⭐ 2026-11-12：从主人的问题里猜"要查的词条"。
 *   「饥荒火把怎么做」→ 火把；「原神钟离怎么配队」→ 钟离。
 *   只做保守抽取：先去掉游戏名/别名和疑问词，再取最长的那个中文/英文名词片段。
 *   猜不出来就返回空，交给调用方走通用搜索 —— 绝不硬编。
 */
export function guessEntityFromQuestion(question = '', gameName = '', aliases = []) {
  let s = String(question || '').trim()
  if (!s) return ''
  const names = [gameName, ...(Array.isArray(aliases) ? aliases : [])].map((x) => String(x || '').trim()).filter(Boolean)
  for (const n of names.sort((a, b) => b.length - a.length)) {
    if (n.length >= 2) s = s.split(n).join(' ')
  }
  s = s.replace(/(这个|那个|这只|那只|这件|那件|这位|那位|这些|那些|怎么|怎样|如何|为什么|为啥|在哪|哪里|哪儿|多少|什么|啥|攻略|一下|请问|大佬|求助|萌新|怎么打|怎么做|怎么弄|怎么获得|怎么获取|怎么合成|怎么制作|获取|获得|合成|制作|配方|位置|地点|技能|打法|加点|升级|任务|材料|有什么用|值得|推荐|配队|阵容|顺序|条件|要求|吗|呢|啊|呀|吧|？|\?|，|,|。|！|!)/g, ' ')
  const toks = s.match(/[\u4e00-\u9fa5A-Za-z0-9·]{2,12}/g) || []
  toks.sort((a, b) => b.length - a.length)
  /* ⭐ 2026-11-15 实测修（主人：「火把的配方是什么」→ 实体抽成「火把的」）：
   *  Wiki 按整词查，「火把的」查到空页（"本页面目前没有内容"）—— 尾缀虚词必须剥掉。 */
  const pick = (toks[0] || '').replace(/[的了着们者]+$/, '')
  return pick.slice(0, 12)
}


export function buildSearchQueries({ gameName, version, question, sceneSummary, unknownHint } = {}) {
  const g = String(gameName || '').trim()
  const q = String(question || '').trim()
  const v = String(version || '').trim()
  const out = []
  const add = (s) => { const x = String(s || '').trim().slice(0, 180); if (x && !out.includes(x)) out.push(x) }
  if (!g) return out
  /* 🔴 2026-11-12 主人：「感觉你搜不准啊」。
   *
   * ## 原来的病
   *   搜索词是 `${g} ${focus} 攻略` —— focus 来自画面识别的 details
   *   （每条 18 字、最多 2 条），拼出来是
   *     「原神 一个红色的怪站在左边 攻略」
   *   这种句子**人不会这么搜**，搜索引擎也匹配不到。
   *
   * ## 修法（参考 RAG 的 query rewriting：把长描述压成"主体 + 限定词"）
   *   ① 优先短、具体的组合：`游戏名 + 怪物/道具名 + 怎么打`（人话，不是描述句）
   *   ② 描述句只保留**名词性片段**（去掉"一个/红色的/站在/左边"这类修饰）
   *   ③ 兜底不再是无脑「游戏名 攻略」—— 那必然是一堆通用攻略，跟画面无关；
   *      改成「游戏名 + 具体疑问词」，仍搜不到就老实说没查到。 */
  const nounish = (s) => {
    const t = String(s || '')
      .replace(/[一两这那哪几]?[个只条种件把张位名]/g, ' ')
      .replace(/(红色的|蓝色的|绿色的|黑色的|白色的|黄色的|紫色的|橙色的|灰色的|金色的|银色的)/g, ' ')
      .replace(/(站在|坐在|趴在|躺在|出现|旁边|左边|右边|上面|下面|前面|后面|中间)/g, ' ')
      .replace(/(看起来|好像|似乎|可能|大概|有点|非常|特别|很)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return t.slice(0, 20)
  }
  const focus = nounish(sceneSummary || unknownHint || '')
  if (q) {
    /* 主人在问话：用他的原话（那本来就是人话），只补游戏名 */
    add(`${g}${v ? ' ' + v : ''} ${q}`)
    if (focus && !q.includes(focus)) add(`${g} ${focus} ${q}`)
  } else if (focus) {
    /* 画面触发：游戏名 + 具体对象 + 人话疑问 */
    add(`${g} ${focus} 怎么打`)
    add(`${g} ${focus} 是什么`)
  } else {
    /* 没有任何具体线索：只搜版本/公告，不硬凑攻略（凑出来的一定不准） */
    add(`${g}${v ? ' ' + v : ''} 更新公告`)
  }
  return out.slice(0, 3)
}

/**
 * @param {object} deps
 *   getWeb() -> ctx.get('web') | null
 *   stateDir, log, now
 */
export function createWebSearch(deps = {}) {
  const log = (m) => { try { deps.log?.(`[websearch] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const file = join(deps.stateDir || '.', 'game-search-cache.json')
  let cache = (() => { try { return JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, '')) || {} } catch { return {} } })()

  const persist = () => {
    try {
      cache = pruneCache(cache, now())
      mkdirSync(join(file, '..'), { recursive: true })
      const tmp = file + '.tmp-' + process.pid
      writeFileSync(tmp, JSON.stringify(cache), 'utf8')
      renameSync(tmp, file)
      try { if (statSync(file).size > CACHE_MAX_BYTES) { cache = pruneCache(cache, now(), CACHE_MAX / 2); writeFileSync(file, JSON.stringify(cache), 'utf8') } } catch { }
    } catch { /* 缓存写不进不影响搜索 */ }
  }

  const webOf = () => {
    try { return deps.getWeb ? deps.getWeb() : null } catch { return null }
  }
  const available = () => {
    const w = webOf()
    return Boolean(w && typeof w.search === 'function')
  }

  /* 超时不能只靠 AbortSignal：DSH 的 web 服务不一定理会 signal。
   * Promise.race 保证即使对方是"永不返回"的实现，到点也肯定失败；
   * 仍然把 signal 传下去，能真取消的请求让它尽早收摊。 */
  const timeoutMs = Math.max(50, Number(deps.timeoutMs) || 15000)
  const withTimeout = async (fn, ms) => {
    const ctl = new AbortController()
    let timer = null
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { ctl.abort() } catch { }
        reject(new Error('请求超时（' + Math.round(ms / 1000) + ' 秒）'))
      }, ms)
    })
    try { return await Promise.race([fn(ctl.signal), timeout]) } finally { if (timer) clearTimeout(timer) }
  }

  const search = async ({ query, maxResults = 5, fresh = false, signal, strict = false } = {}) => {
    const q = String(query || '').trim().slice(0, 200)
    if (!q) return { ok: false, code: 'empty-query', error: '搜索词是空的' }
    const w = webOf()
    if (!w || typeof w.search !== 'function') {
      return { ok: false, code: 'no-web', error: 'DSH 的联网搜索服务没接上（不代表游戏不能用，只是搜不了网）' }
    }
    const key = cacheKeyOf('s', WEBSEARCH_STAMP + ':' + q)
    const hit = cache[key]
    if (!fresh && hit && now() - Number(hit.at) < SEARCH_TTL_MS) {
      log(`命中缓存：${q}`)
      return { ...hit.result, ok: true, cached: true, at: hit.at }
    }
    let primaryError = ''
    try {
      const raw = await withTimeout((sig) => w.search({ query: q, maxResults: Math.max(1, Math.min(8, Number(maxResults) || 5)) }, sig || signal), timeoutMs)
      const norm = normalizeSearchResult(raw)
      /* ⭐ 2026-11-12：攻略搜索走 strict —— 来源标题/摘要必须含实体+游戏名，
       *   通用"攻略大全/新手入门"页面直接淘汰。普通搜索不受影响。 */
      const sources = strict ? filterRelevantSources(norm.sources, q) : norm.sources
      if (sources.length || (!strict && norm.content)) {
        const result = { ...norm, sources, query: q, at: now() }
        cache[key] = { at: now(), result }
        persist()
        log(`搜索完成：${q}（来源 ${sources.length} 条${strict ? '·严格' : ''}）`)
        return { ok: true, cached: false, ...result }
      }
      primaryError = strict ? '没有找到与这个实体直接相关的来源' : '搜索服务没有返回结果'
    } catch (e) {
      primaryError = String(e?.message || e)
      log(`搜索服务失败，尝试网页兜底：${q} — ${primaryError.slice(0, 160)}`)
    }

    /* 兜底：DSH 的 search provider 没配好/没额度时，用同一个 web.fetch 抓 Bing 结果页。
     * 这不是第二套搜索服务，只是不依赖 API key 的网页兜底；来源仍然带原始链接。 */
    if (typeof w.fetch === 'function') {
      try {
        const url = 'https://cn.bing.com/search?q=' + encodeURIComponent(q) + '&mkt=zh-CN&cc=CN'
        const raw = await withTimeout((sig) => w.fetch({ url }, sig), timeoutMs)
        const html = raw?.body?.kind === 'html' ? raw.body.content : String(raw?.body?.content || '')
        const sources = filterRelevantSources(parseBingResults(html), q)
        if (sources.length) {
          const result = { content: '', sources, truncated: Boolean(raw?.truncated), query: q, at: now(), fallback: 'bing-html' }
          cache[key] = { at: now(), result }
          persist()
          log(`网页兜底搜索完成：${q}（来源 ${sources.length} 条）`)
          return { ok: true, cached: false, ...result }
        }
        primaryError = '没有找到与这个问题相关的可靠网页结果'
      } catch (e) {
        primaryError = '搜索失败：' + String(e?.message || e).slice(0, 160)
      }
      /* ⭐ 2026-11-15 第二兜底：DuckDuckGo HTML（索引跟 Bing 不同，Bing 搜不到的它常有）。 */
      try {
        const url = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q) + '&kl=cn-zh'
        const raw = await withTimeout((sig) => w.fetch({ url }, sig), timeoutMs)
        const html = raw?.body?.kind === 'html' ? raw.body.content : String(raw?.body?.content || '')
        const sources = filterRelevantSources(parseDuckResults(html), q)
        if (sources.length) {
          const result = { content: '', sources, truncated: Boolean(raw?.truncated), query: q, at: now(), fallback: 'duck-html' }
          cache[key] = { at: now(), result }
          persist()
          log(`DDG 兜底搜索完成：${q}（来源 ${sources.length} 条）`)
          return { ok: true, cached: false, ...result }
        }
      } catch (e) {
        log(`DDG 兜底失败：${q} — ${String(e?.message || e).slice(0, 120)}`)
      }
    }
    log(`搜索失败：${q} — ${primaryError}`)
    return { ok: false, code: 'search-error', error: '联网搜索失败：' + primaryError.slice(0, 240) }
  }

  const fetchPage = async ({ url, fresh = false } = {}) => {
    const u = String(url || '').trim()
    if (!/^https?:\/\//i.test(u)) return { ok: false, code: 'bad-url', error: '不是有效的网页地址' }
    const w = webOf()
    if (!w || typeof w.fetch !== 'function') return { ok: false, code: 'no-web', error: 'DSH 的抓网页服务没接上' }
    const key = cacheKeyOf('f', WEBSEARCH_STAMP + ':' + u)
    const hit = cache[key]
    if (!fresh && hit && now() - Number(hit.at) < FETCH_TTL_MS) return { ok: true, cached: true, ...hit.result }
    try {
      const raw = await withTimeout((sig) => w.fetch({ url: u }, sig), timeoutMs)
      const statusCode = Number(raw?.statusCode) || 0
      /* HTTP 错误页不是正文：404/500 直接如实报错，绝不把错误页缓存成"网页内容"。 */
      if (statusCode >= 400) {
        return { ok: false, code: 'http-error', statusCode, url: String(raw?.url || u), error: '网页返回 HTTP ' + statusCode }
      }
      const body = raw?.body || {}
      let text = body.kind === 'html' ? stripHtml(body.content) : String(body.content || '')
      /* Wiki 页面还要再清一层 ECharts JSON（否则模型看到的是图表代码）。 */
      if (/wiki|huijiwiki|biligame|fandom|wiki\.gg/i.test(u)) text = stripWikiNoise(text)
      const result = { url: String(raw?.url || u), statusCode, text: text.slice(0, 12000), truncated: Boolean(raw?.truncated), at: now() }
      cache[key] = { at: now(), result }
      persist()
      return { ok: true, cached: false, ...result }
    } catch (e) {
      return { ok: false, code: 'fetch-error', error: '抓网页失败：' + String(e?.message || e).slice(0, 200) }
    }
  }

  /* ⭐ 2026-11-12：找这款游戏的 Wiki（只找一次，调用方存进档案）。
   *   ⭐ 2026-11-15 扩源：MediaWiki 群（灰机/BWIKI/Fandom/wiki.gg/萌娘/StrategyWiki/
   *   minecraft.wiki）+ 直连群（fextralife/百度百科）；搜 wiki 和 百科 两轮。 */
  const discoverWiki = async (gameName) => {
    const g = String(gameName || '').trim()
    if (!g) return { ok: false, error: '没有游戏名' }
    const pick = (sources) => {
      for (const s of sources || []) {
        const api = wikiApiOf(s.url)
        if (api) {
          return { ok: true, api, prefix: '', kind: 'mediawiki', host: (() => { try { return new URL(s.url).hostname } catch { return '' } })(), from: s.url }
        }
        const prefix = directWikiPrefixOf(s.url)
        if (prefix) {
          return { ok: true, api: '', prefix, kind: 'direct', host: (() => { try { return new URL(s.url).hostname } catch { return '' } })(), from: s.url }
        }
      }
      return null
    }
    for (const q of [`${g} wiki 攻略`, `${g} 百科 wiki`]) {
      let r = null
      try { r = await search({ query: q, maxResults: 8 }) } catch { r = null }
      const hit = pick((r && r.sources) || [])
      if (hit) return hit
    }
    return { ok: false, error: '没找到这款游戏的 Wiki' }
  }

  const wikiJson = async (url) => {
    const w = webOf()
    if (!w || typeof w.fetch !== 'function') return { ok: false, error: '抓网页服务没接上' }
    try {
      const raw = await withTimeout((sig) => w.fetch({ url }, sig), timeoutMs)
      const body = raw?.body || {}
      const text = body.kind === 'html' ? String(body.content || '') : String(body.content || '')
      const j = JSON.parse(text.replace(/^\uFEFF/, ''))
      return { ok: true, json: j }
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200) }
    }
  }

  /* ⭐ 按实体名查 Wiki 词条：list=search 找标题 → parse 取正文。
   *  ⭐ 2026-11-15：支持 prefix（直连 wiki，无 api.php 的站也能查词条）。 */
  const wikiSearch = async ({ api, prefix, entity, gameName } = {}) => {
    const base = String(api || '').trim()
    const directPrefix = String(prefix || '').trim() || (base ? wikiPrefixOf(base) : '')
    if (!base && !directPrefix) return { ok: false, code: 'no-wiki', error: '还没有这款游戏的 Wiki' }
    const term = String(entity || gameName || '').trim().slice(0, 30)
    if (!term) return { ok: false, code: 'empty', error: '没有实体名' }
    /* 是否真的碰到过“页面存在但没正文”的空壳页 —— 用来区分 wiki-empty / wiki-miss。 */
    let sawEmpty = false
    /* ① MediaWiki API：list=search 找标题 → parse 取正文。 */
    let title = ''
    let hits = []
    if (base) {
      const sr = await wikiJson(`${base}?action=query&list=search&srsearch=${encodeURIComponent(term)}&format=json&srlimit=6`)
      if (sr.ok && sr.json) {
        hits = ((sr.json.query && sr.json.query.search) || [])
          .map((x) => String(x.title || '').trim()).filter(Boolean)
        /* 取 Wiki 搜索的第一条：它的相关度最高。
         *   「火把」的第一条是重定向后的主词条「火炬」，比「火把/单机版」更合适。 */
        if (hits.length) title = hits[0]
      }
      /* ⭐ 2026-11-15 实测修：搜索第一条可能是空壳页（"本页面目前没有内容"）——
       *   逐个试候选词条（最多 3 个），拿到正文才算命中，而不是第一条就放弃。 */
      const titles = hits.length ? hits.slice(0, 3) : []
      for (const t of titles) {
        const pg = await wikiJson(`${base}?action=parse&page=${encodeURIComponent(t)}&prop=text&format=json&disablelimitreport=1&redirects=1`)
        if (pg.ok && pg.json && pg.json.parse) {
          const parsedTitle = String((pg.json.parse.title) || t)
          const html = String((pg.json.parse.text && pg.json.parse.text['*']) || '')
          const text = stripWikiNoise(stripHtml(html)).slice(0, 12000)
          if (isWikiContent(text)) {
            let url = ''
            try { url = new URL(base).origin + '/wiki/' + encodeURIComponent(parsedTitle) } catch { }
            return { ok: true, via: 'wiki', api: base, title: parsedTitle, url, text, term, hits }
          }
          /* 空壳页 / 只有导航文字：继续试下一个候选，不能当成命中。 */
          if (text) sawEmpty = true
        }
      }
    }
    /* ② 直连词条页兜底：有些 Wiki 的 api.php 会被 CDN 挡（fextralife/百度百科压根没有
     *    api.php）—— 但词条页能打开就照样有正文。 */
    const w = webOf()
    if (w && typeof w.fetch === 'function' && directPrefix) {
      try {
        const raw = await withTimeout((sig) => w.fetch({ url: `${directPrefix}/${encodeURIComponent(term)}` }, sig), timeoutMs)
        const body = raw?.body || {}
        const html = body.kind === 'html' ? String(body.content || '') : String(body.content || '')
        const text = stripWikiNoise(stripHtml(html)).slice(0, 12000)
        if (isWikiContent(text)) {
          return { ok: true, via: base ? 'wiki-direct' : 'wiki-direct-only', api: base, title: term, url: `${directPrefix}/${encodeURIComponent(term)}`, text, term, hits }
        }
        if (text) sawEmpty = true
      } catch { }
    }
    /* ③ 搜索引擎兜底：`site:<wiki域名> 游戏名 实体`，再抓命中的词条页。 */
    try {
      const host = new URL(base || directPrefix).hostname
      const s = await search({ query: `${gameName || ''} ${term} site:${host}`, maxResults: 6 })
      const hit = (s.sources || []).find((x) => {
        try { return new URL(x.url).hostname === host } catch { return false }
      })
      if (hit && w && typeof w.fetch === 'function') {
        const raw = await withTimeout((sig) => w.fetch({ url: hit.url }, sig), timeoutMs)
        const body = raw?.body || {}
        const html = body.kind === 'html' ? String(body.content || '') : String(body.content || '')
        const text = stripWikiNoise(stripHtml(html)).slice(0, 12000)
        if (isWikiContent(text)) {
          return { ok: true, via: 'wiki-bing', api: base, title: hit.title || term, url: hit.url, text, term, hits }
        }
        if (text) sawEmpty = true
      }
    } catch { }
    if (sawEmpty) return { ok: false, code: 'wiki-empty', error: 'Wiki 是空壳页（页面存在但没有正文内容）' }
    return { ok: false, code: 'wiki-miss', error: 'Wiki 没有这个词条（API / 直连 / 搜索都没找到）' }
  }

  const state = () => ({ available: available(), cacheEntries: Object.keys(cache).length, file, stamp: WEBSEARCH_STAMP })

  return { available, search, fetchPage, state, buildSearchQueries, buildGuideQueries, buildPortalQueries, guessEntityFromQuestion, discoverWiki, wikiSearch, wikiPrefixOf, directWikiPrefixOf, parseDuckResults, stripHtml, stripWikiNoise, isWikiContent }
}
