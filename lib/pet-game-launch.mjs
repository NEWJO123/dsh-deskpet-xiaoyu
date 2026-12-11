/**
 * lib/pet-game-launch.mjs —— 游戏启动弹幕：本地冷启动包 + 真实玩家语料缓存 + 启动计划
 * ============================================================================
 * 主人 2026-11-12 的要求（按原话拆开）：
 *   · 电脑游戏，不要手游；
 *   · 第一次后台查一次，查到就记下来，下次启动就有；
 *   · 不只是「原神启动」，还要真实玩家对最新版本的吐槽；
 *   · 启动要很多句、最好满屏，情绪价值拉满；
 *   · 不要预设台词，不要报幕，不要复杂配置。
 *
 * 这个模块只做三件事：
 *   ① 本地冷启动包（很少，够第一次启动垫场，不当正式内容）；
 *   ② 第一次遇到游戏时后台搜一次真实玩家内容，成功就写 game-launch-cues.json；
 *   ③ 把档案变成 LaunchPlan（时间轴由页面执行器负责）。
 *
 * ⚠️ 不新增用户配置。弹幕开关只看 petDanmakuMode / petDanmakuForm。
 * ============================================================================
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

const CACHE_VERSION = 3
const PROFILE_TTL_MS = 7 * 24 * 3600 * 1000
const NEGATIVE_TTL_MS = 7 * 24 * 3600 * 1000

const COLORS = ['#FFE066', '#FF8FA3', '#7FE3FF', '#B7FF7F', '#FFB86C', '#FFFFFF']

function readJson(file, fallback) {
  try { return JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fallback }
}
function writeJson(file, value) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 6)
    writeFileSync(tmp, JSON.stringify(value, null, 1), 'utf8')
    renameSync(tmp, file)
    return true
  } catch { return false }
}
/** 清掉网页抓来的 HTML 实体（&ensp; / &0183 / &#xxx; …）。
 *  ⭐ 2026-11-15 真机抓到的脏数据：启动弹幕里飘「2013年4月23日&ensp;」「&0183」
 *  —— 搜索摘要原样进了弹幕。干净的文字是陪伴感的底线。 */
function decodeHtmlEntities(s) {
  return String(s || '').replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]{1,10});?/gi, (m) => {
    const k = m.slice(1).replace(/;$/i, '').toLowerCase()
    if (k === 'amp') return '&'
    if (k === 'lt') return '<'
    if (k === 'gt') return '>'
    if (k === 'quot') return '"'
    if (k === 'apos') return "'"
    if (['nbsp', 'ensp', 'emsp', 'thinsp', 'zwnj', 'zwj', 'hellip', 'mdash', 'ndash'].includes(k)) return ' '
    if (/^#x[0-9a-f]+$/.test(k)) {
      const n = parseInt(k.slice(2), 16)
      return Number.isFinite(n) && n > 31 && n < 0x10ffff ? String.fromCodePoint(n) : ' '
    }
    if (/^#?\d{2,5}$/.test(k)) {
      const n = Number(k.replace('#', ''))
      return Number.isFinite(n) && n > 31 && n < 0x10ffff ? String.fromCodePoint(n) : ' '
    }
    return ' '
  })
}
/** 明显不是玩家吐槽的句子：日期、导航符、百科简介、截断残句。 */
function looksLikeJunk(s) {
  const t = String(s || '')
  if (!t.trim()) return true
  if (/&[a-z0-9#]{2,12};?/i.test(t)) return true
  if (/^\d{4}年\d{1,2}月\d{1,2}日/.test(t)) return true
  if (/^\d{2,4}$/.test(t)) return true
  if (/[.…]{2,}$/.test(t) || /…$/.test(t)) return true
  if (/^[-—–·•\s]+$/.test(t)) return true
  if (/(由|于)\s*\d{4}\s*年.*(开发|发行|推出|发售)/.test(t)) return true
  if (/(游戏简介|游戏设定|游戏背景|开放世界|玩家需要|玩家将扮演|游戏讲述|百科)/.test(t)) return true
  return false
}
function cleanLine(s, max = 36) {
  const t = decodeHtmlEntities(s)
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[#*_`>\[\]【】]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (looksLikeJunk(t)) return ''
  return t.slice(0, max).trim()
}
function uniq(a) {
  const out = []
  const seen = new Set()
  for (const x of a || []) {
    const t = cleanLine(x)
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}
function splitSentences(text, max = 40) {
  return String(text || '')
    .split(/[。！？!?；;\n\r]+/)
    .map((x) => cleanLine(x, max))
    .filter((x) => x.length >= 4 && x.length <= max)
}

/** 小工具：带超时的 JSON 请求（B 站兜底用；不碰登录态、不发截图）。 */
async function fetchJson(url, fetchImpl, timeoutMs = 8000) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null)
  if (!doFetch) return null
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = setTimeout(() => { try { ctrl && ctrl.abort() } catch { } }, timeoutMs)
  try {
    const r = await doFetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        Referer: 'https://www.bilibili.com/',
      },
      signal: ctrl ? ctrl.signal : undefined,
    })
    if (!r || !r.ok) return null
    return await r.json()
  } catch { return null } finally { clearTimeout(timer) }
}

/** DSH 的 web.search 不可用时的 B 站兜底：搜索标题/简介 + 前几条评论。
 *  ⚠️ 只读、只发关键词；不登录、不碰 Cookie、不发截图。 */
async function bilibiliPlayerLines(name, fetchImpl) {
  const q = encodeURIComponent(`${name} 最新版本 玩家 吐槽`)
  const j = await fetchJson(`https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${q}`, fetchImpl)
  const list = j && j.data && Array.isArray(j.data.result) ? j.data.result : []
  const out = []
  for (const item of list.slice(0, 8)) {
    if (!item) continue
    out.push(...splitSentences(String(item.title || '').replace(/<[^>]+>/g, ''), 36))
    out.push(...splitSentences(String(item.description || '').replace(/<[^>]+>/g, ''), 40))
  }
  /* 评论比标题更像“真实玩家在说什么”。只取前 3 个视频，失败不影响标题结果。 */
  for (const item of list.slice(0, 3)) {
    if (!item || !item.aid) continue
    const r = await fetchJson(`https://api.bilibili.com/x/v2/reply?type=1&oid=${encodeURIComponent(item.aid)}&sort=2&ps=20`, fetchImpl)
    const replies = r && r.data && Array.isArray(r.data.replies) ? r.data.replies : []
    for (const rep of replies.slice(0, 12)) {
      const msg = rep && rep.content && rep.content.message
      out.push(...splitSentences(msg, 40))
    }
  }
  return out
}

/* ══════════════════════════════════════════════════════════════════════
   本地冷启动包
   ══════════════════════════════════════════════════════════════════════
   ⚠️ 只是第一次启动/缓存还没回来时的垫场，不是正式内容。
   · 不冒充“最新版本吐槽”；
   · 每个游戏只放启动梗 + 少量通用陪伴句；
   · 正式满屏内容优先读 game-launch-cues.json（后台查到的真实玩家语料）。 */
export const STARTER_PACKS = {
  'game.genshin': {
    name: '原神',
    aliases: ['原神', 'Genshin Impact'],
    lines: {
      hero: ['原神，启动！'],
      scroll: ['原神，启动！', '先清体力还是先看卡池', '这版本又要肝了', '鱼陪你一起抽', '别歪，求求了', '今天的树脂清了吗', '先看看新地图', '慢慢玩，不着急'],
      fixedTop: ['原神启动'],
      fixedBottom: ['这版本别又歪了'],
      pop: ['启动！', '原神启动！', '鱼在呢', '先深呼吸'],
      afterglow: ['我在呢，慢慢玩', '今天也陪你'],
    },
  },
  'game.starrail': {
    name: '崩坏：星穹铁道',
    aliases: ['崩坏：星穹铁道', '崩铁', 'Honkai: Star Rail'],
    lines: {
      hero: ['星穹铁道，启动！'],
      scroll: ['星穹铁道，启动！', '先清体力', '这版本又抽谁', '列车要发车了', '鱼陪你抽卡', '别歪别歪', '先看卡池', '慢慢玩'],
      fixedTop: ['星穹铁道启动'],
      fixedBottom: ['这版本别歪'],
      pop: ['启动！', '发车！', '鱼在呢', '祝欧'],
      afterglow: ['我在呢，慢慢玩', '今天也陪你'],
    },
  },
  'game.zzz': {
    name: '绝区零',
    aliases: ['绝区零', 'Zenless Zone Zero'],
    lines: {
      hero: ['绝区零，启动！'],
      scroll: ['绝区零，启动！', '先清体力', '这版本抽谁', '空洞又开了', '鱼陪你打', '别歪别歪', '先看卡池', '慢慢玩'],
      fixedTop: ['绝区零启动'],
      fixedBottom: ['这版本别歪'],
      pop: ['启动！', '开打！', '鱼在呢', '祝欧'],
      afterglow: ['我在呢，慢慢玩', '今天也陪你'],
    },
  },
  'game.wuthering': {
    name: '鸣潮',
    aliases: ['鸣潮', 'Wuthering Waves'],
    lines: {
      hero: ['鸣潮，启动！'],
      scroll: ['鸣潮，启动！', '先清体力', '这版本抽谁', '声骸又来了', '鱼陪你刷', '别歪别歪', '先看卡池', '慢慢玩'],
      fixedTop: ['鸣潮启动'],
      fixedBottom: ['这版本别歪'],
      pop: ['启动！', '开刷！', '鱼在呢', '祝欧'],
      afterglow: ['我在呢，慢慢玩', '今天也陪你'],
    },
  },
  'game.blackmyth': {
    name: '黑神话：悟空',
    aliases: ['黑神话：悟空', 'Black Myth: Wukong'],
    lines: {
      hero: ['黑神话，启动！'],
      scroll: ['黑神话，启动！', '这 Boss 又要卡了', '先蓄一棍', '鱼陪你打', '别贪刀', '这画面真行', '慢慢来', '打得过'],
      fixedTop: ['黑神话启动'],
      fixedBottom: ['别贪刀'],
      pop: ['启动！', '开打！', '鱼在呢', '稳住'],
      afterglow: ['我在呢，慢慢打', '今天也陪你'],
    },
  },
  'game.mine': {
    name: 'Minecraft',
    aliases: ['Minecraft', '我的世界'],
    lines: {
      hero: ['我的世界，启动！'],
      scroll: ['我的世界，启动！', '先挖点木头', '今晚住哪', '鱼陪你挖', '别掉岩浆', '先做个床', '慢慢建', '这存档还在吗'],
      fixedTop: ['我的世界启动'],
      fixedBottom: ['别掉岩浆'],
      pop: ['启动！', '开建！', '鱼在呢', '小心苦力怕'],
      afterglow: ['我在呢，慢慢建', '今天也陪你'],
    },
  },
  'game.donotstarve': {
    name: '饥荒',
    aliases: ["Don't Starve", 'DST', '饥荒'],
    lines: {
      hero: ['饥荒，启动！'],
      scroll: ['饥荒，启动！', '先找草和树枝', '天黑前回家', '鱼陪你活', '别饿死', '先做火把', '慢慢来', '这次活过冬天'],
      fixedTop: ['饥荒启动'],
      fixedBottom: ['天黑前回家'],
      pop: ['启动！', '活下去！', '鱼在呢', '别饿死'],
      afterglow: ['我在呢，慢慢活', '今天也陪你'],
    },
  },
  'game.eldenring': {
    name: '艾尔登法环',
    aliases: ['艾尔登法环', 'ELDEN RING'],
    lines: {
      hero: ['艾尔登法环，启动！'],
      scroll: ['艾尔登法环，启动！', '又要被 Boss 教做人了', '先升级', '鱼陪你受苦', '别贪刀', '这地方真阴间', '慢慢来', '这次一定过'],
      fixedTop: ['法环启动'],
      fixedBottom: ['别贪刀'],
      pop: ['启动！', '受苦！', '鱼在呢', '稳住'],
      afterglow: ['我在呢，慢慢打', '今天也陪你'],
    },
  },
}

/* 冷启动包的共用垫场句：只放**所有游戏都成立**的陪伴话，不放抽卡/清日常
 * 这种品类限定的词（否则饥荒会冒出「先清日常」）。正式内容仍以游戏自己的
 * 冷启动包 + game-launch-cues.json 为准。 */
const COMMON_STARTER = {
  scroll: ['启动！', '鱼陪你一起玩', '慢慢来，不着急', '今天也要玩得开心', '我在旁边看着呢', '这画面真不错', '先试试手感', '鱼在呢', '打完这局再说', '别太肝了', '记得喝水', '我陪你'],
  pop: ['启动！', '鱼在呢', '加油！', '稳住', '冲！', '慢慢来', '我在', '别急', '这波稳了', '开打', '小心点', '我陪你'],
  fixedTop: ['启动', '鱼陪你', '慢慢玩'],
  fixedBottom: ['别急', '我在呢', '玩得开心'],
  afterglow: ['我在呢，慢慢玩', '今天也陪你', '玩累了就歇会儿', '鱼一直在'],
}
for (const p of Object.values(STARTER_PACKS)) {
  for (const k of Object.keys(COMMON_STARTER)) {
    p.lines[k] = uniq([...(p.lines[k] || []), ...COMMON_STARTER[k]])
  }
}

function cloneLines(lines) {
  const src = lines && typeof lines === 'object' ? lines : {}
  const out = {}
  for (const k of ['hero', 'scroll', 'fixedTop', 'fixedBottom', 'pop', 'afterglow']) {
    out[k] = Array.isArray(src[k]) ? src[k].map((x) => cleanLine(x)).filter(Boolean) : []
  }
  return out
}

function starterProfile(gameId, gameName) {
  const s = STARTER_PACKS[gameId]
  if (!s) {
    return {
      gameId, name: gameName || gameId, version: '', source: 'starter',
      checkedAt: 0, status: 'starter', lines: cloneLines({
        hero: [gameName ? `${gameName}，启动！` : '启动！'],
        scroll: ['启动！', '鱼在呢', '慢慢玩'],
        pop: ['启动！', '鱼在呢'],
        afterglow: ['我在呢'],
      }),
    }
  }
  return {
    gameId, name: s.name, aliases: s.aliases || [], version: '', source: 'starter',
    checkedAt: 0, status: 'starter', lines: cloneLines(s.lines),
  }
}

function pickLines(list, n) {
  const src = Array.isArray(list) ? list.filter(Boolean) : []
  if (!src.length || n <= 0) return []
  /* 不循环复用同一句：内容不够就少放，重复同一句比少一句更伤“真实感”。 */
  return src.slice(0, n)
}

/**
 * 把档案变成启动弹幕计划。
 * @param {object} arg
 * @param {string} arg.gameId
 * @param {string} arg.gameName
 * @param {'local'|'full'} arg.mode
 * @param {'scroll'|'pop'|'fixed'|'mix'} arg.form
 * @param {object} arg.profile
 * @param {boolean} arg.repeat
 * @param {boolean} arg.hasCurrentVersion
 */
export function buildLaunchBurst({ gameId, gameName, mode, form, profile, repeat = false, hasCurrentVersion = false } = {}) {
  if (mode !== 'local' && mode !== 'full') return null
  const lines = cloneLines(profile?.lines)
  const title = profile?.name || gameName || gameId || '游戏'
  const total = mode === 'full' ? (repeat ? 22 : 42) : (repeat ? 15 : 29)
  const durationMs = mode === 'full' ? (repeat ? 5600 : 10500) : (repeat ? 4200 : 7600)
  const f = ['scroll', 'pop', 'fixed', 'mix'].includes(String(form)) ? String(form) : 'mix'
  const items = []
  const usedText = new Set()
  const used = { hero: 0, scroll: 0, fixedTop: 0, fixedBottom: 0, pop: 0, afterglow: 0 }

  const take = (key, n) => {
    const arr = pickLines(lines[key], n)
    used[key] += arr.length
    return arr
  }
  const push = (text, at, kind, extra = {}) => {
    const t = cleanLine(text, 38)
    if (!t || usedText.has(t)) return
    usedText.add(t)
    items.push({
      at: Math.max(0, Math.round(at)),
      text: t,
      form: kind,
      lane: Number.isFinite(extra.lane) ? extra.lane : undefined,
      slot: Number.isFinite(extra.slot) ? extra.slot : undefined,
      fs: Number(extra.fs) || (mode === 'full' ? 22 : 18),
      holdMs: Number(extra.holdMs) || 0,
      color: extra.color || COLORS[items.length % COLORS.length],
      launch: true,
    })
  }
  const colorAt = (i) => COLORS[i % COLORS.length]

  /* 火种：先一条主梗，单独站住。 */
  const hero = take('hero', 1)[0] || `${title}，启动！`
  push(hero, 0, 'hero', { slot: 5, fs: mode === 'full' ? 36 : 27, holdMs: 1400, color: '#FFE066' })

  /* ⭐⭐ 2026-11-27 自更新：带上"上次游玩"的记忆（0 token，全本地）。
   *   · 上次玩了 ≥30 分钟 ⇒ 「上次玩了 X 分钟还没够」
   *   · 隔了 ≥14 天再开 ⇒ 「X 天没见」
   *   · 上次时长 <3 分钟 ⇒ 可能是闪退/点了就关 ⇒ 「这次多玩会儿」 */
  try {
    const lastMs = Number(profile?.lastSessionMs) || 0
    const exitedAt = Number(profile?.lastExitedAt) || 0
    const awayDays = exitedAt > 0 ? Math.floor((Date.now() - exitedAt) / 86_400_000) : 0
    if (lastMs >= 30 * 60_000) {
      push(`上次玩了 ${Math.round(lastMs / 60_000)} 分钟还没够呀`, 2200, 'pop', { fs: mode === 'full' ? 20 : 17 })
    } else if (lastMs > 0 && lastMs < 3 * 60_000 && awayDays >= 1) {
      push('上次没玩两分钟就跑了，这次多玩会儿', 2200, 'pop', { fs: mode === 'full' ? 20 : 17 })
    }
    if (awayDays >= 14) {
      push(`${awayDays} 天没见，技术没退步吧`, 3400, 'pop', { fs: mode === 'full' ? 20 : 17 })
    }
  } catch { }

  const wantFixed = f === 'mix' || f === 'fixed'
  const wantScroll = f === 'mix' || f === 'scroll'
  const wantPop = f === 'mix' || f === 'pop'

  const fixedTopN = f === 'fixed' ? (mode === 'full' ? 6 : 4) : (repeat ? 2 : 3)
  const fixedBottomN = f === 'fixed' ? (mode === 'full' ? 6 : 4) : (repeat ? 2 : 3)
  if (wantFixed) {
    const top = take('fixedTop', fixedTopN)
    const bottom = take('fixedBottom', fixedBottomN)
    top.forEach((t, i) => push(t, 450 + i * 240, 'top', { slot: i % 3, fs: mode === 'full' ? 24 : 20, holdMs: 2800, color: colorAt(i) }))
    bottom.forEach((t, i) => push(t, 900 + i * 240, 'bottom', { slot: i % 3, fs: mode === 'full' ? 24 : 20, holdMs: 2800, color: colorAt(i + 2) }))
  }

  if (wantScroll) {
    const n = f === 'scroll'
      ? (mode === 'full' ? (repeat ? 12 : 27) : (repeat ? 8 : 15))
      : (mode === 'full' ? (repeat ? 9 : 18) : (repeat ? 6 : 12))
    const arr = take('scroll', n)
    arr.forEach((t, i) => {
      const firstWave = i < 9
      const at = firstWave
        ? 650 + i * (mode === 'full' ? 135 : 155)
        : (mode === 'full' ? 7600 + (i - 9) * 155 : 6500 + (i - 9) * 155)
      const lane = i % 9
      const depth = lane < 3 ? 0 : lane < 6 ? 1 : 2
      const fs = mode === 'full' ? [18, 22, 26][depth] : [16, 18, 20][depth]
      push(t, at, 'scroll', { lane, fs, color: colorAt(i) })
    })
  }

  if (wantPop) {
    const n = f === 'pop'
      ? (mode === 'full' ? (repeat ? 10 : 22) : (repeat ? 6 : 12))
      : (mode === 'full' ? (repeat ? 6 : 12) : (repeat ? 4 : 8))
    const arr = take('pop', n)
    arr.forEach((t, i) => {
      push(t, 2300 + i * (f === 'pop' ? 190 : 165), 'pop', {
        slot: i % 6,
        fs: mode === 'full' ? 24 : 20,
        holdMs: 1450,
        color: colorAt(i + 3),
      })
    })
  }

  const after = take('afterglow', repeat ? 1 : 3)
  after.forEach((t, i) => push(t, durationMs - 900 + i * 180, 'top', {
    fs: mode === 'full' ? 22 : 18, holdMs: 1200, color: colorAt(i + 1),
  }))

  /* 内容不足时允许少放，不拿假话硬凑；但至少要有火种。 */
  if (items.length < 2) return null
  return {
    v: 1,
    burstId: 'lb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    gameId: String(gameId || ''),
    gameName: String(title),
    mode,
    form: f,
    repeat: Boolean(repeat),
    hasCurrentVersion: Boolean(hasCurrentVersion),
    at: Date.now(),
    durationMs,
    targetCount: total,
    items: items.sort((a, b) => a.at - b.at),
  }
}

/**
 * 启动内容缓存 + 首次后台调研。
 * @param {object} deps
 *  stateDir, log, webSearch, now
 */
export function createLaunchCueStore(deps = {}) {
  const log = (m) => { try { deps.log?.(`[launch] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const file = join(deps.stateDir || '.', 'game-launch-cues.json')
  let cache = readJson(file, null)
  if (!cache || typeof cache !== 'object' || cache.v !== CACHE_VERSION) cache = { v: CACHE_VERSION, games: {} }
  if (!cache.games || typeof cache.games !== 'object') cache.games = {}
  const inflight = new Set()

  const save = () => writeJson(file, cache)

  const profileOf = (gameId, gameName) => {
    const hit = cache.games[gameId]
    if (hit && hit.lines && typeof hit.lines === 'object') return { ...hit, lines: cloneLines(hit.lines) }
    return starterProfile(gameId, gameName)
  }

  const isFresh = (p) => {
    if (!p || !p.checkedAt) return false
    const ttl = p.status === 'empty' ? NEGATIVE_TTL_MS : PROFILE_TTL_MS
    return now() - Number(p.checkedAt) < ttl
  }

  /**
   * 取档案；没有就立刻返回本地冷启动包，同时在后台查一次。
   * @param {string} gameId
   * @param {string} gameName
   * @param {string} [version]
   */
  const ensure = (gameId, gameName, version = '') => {
    const id = String(gameId || '')
    const hit = cache.games[id]
    if (hit && isFresh(hit) && (!version || !hit.version || hit.version === version)) {
      return Promise.resolve({ profile: profileOf(id, gameName), fromCache: true })
    }
    if (!inflight.has(id)) {
      inflight.add(id)
      Promise.resolve()
        .then(() => research(id, gameName, version))
        .catch((e) => log('后台调研失败：' + String(e?.message || e)))
        .finally(() => inflight.delete(id))
    }
    return Promise.resolve({ profile: profileOf(id, gameName), fromCache: Boolean(hit) })
  }

  /** ⭐⭐ 2026-11-27 英文名 → 中文社区名。
   *  以前拿 Steam 英文名直接搜 ⇒「The Binding of Isaac」搜出 binding 词典、
   *  CSDN 的 WPF Binding 教程（真机实锤：启动弹幕里全是滑雪鞋固定装置）。
   *  中文社区有约定俗成的名字，搜中文名才能拿到玩家的吐槽。 */
  const CN_GAME_NAMES = {
    'the binding of isaac': '以撒的结合',
    'binding of isaac': '以撒的结合',
    "don't starve": '饥荒',
    'dave the diver': '潜水员戴夫',
    'thronefall': '王权陨落',
    'elden ring': '艾尔登法环',
    'cyberpunk 2077': '赛博朋克2077',
    "baldur's gate 3": '博德之门3',
    'black myth: wukong': '黑神话悟空',
    'wuthering waves': '鸣潮',
    'genshin impact': '原神',
    'honkai: star rail': '崩坏星穹铁道',
    'zenless zone zero': '绝区零',
    'stardew valley': '星露谷物语',
    'terraria': '泰拉瑞亚',
    'hollow knight': '空洞骑士',
    'hades': '哈迪斯',
    'cuphead': '茶杯头',
    'dead cells': '死亡细胞',
    'slay the spire': '杀戮尖塔',
  }
  const cnNameOf = (name) => {
    const key = String(name || '').toLowerCase().trim()
    if (!key) return ''
    for (const [en, cn] of Object.entries(CN_GAME_NAMES)) {
      if (key.includes(en)) return cn
    }
    return ''
  }

  /** ⭐⭐ 2026-11-27 内容质量闸：挡掉"不像玩家说的话"的搜索残片。
   *  真机实锤混进库里的：裸 BV/av 号、词典释义（音标/词性）、CSDN 教程标题、
   *  "阅读更多"残片、手游推广、"相关素材引用画面"这类搬运声明。 */
  const looksLikePlayerTalk = (x) => {
    const t = String(x || '').trim()
    if (!t) return false
    /* 纯视频 ID / 短链当"句子"没有任何可读性。 */
    if (/^(BV[0-9A-Za-z]{10}|av\d{6,}|av\d+)$/i.test(t)) return false
    if (/^(BV[0-9A-Za-z]{10}|av\d+)\s*[|，,、]|[|，,、]\s*(BV[0-9A-Za-z]{10}|av\d+)/i.test(t)) return false
    /* 词典/翻译站特征：音标、词性缩写、词形变化说明。 */
    if (/[\/\[]*[ˈəɪʊæɒθðŋʃʒ][\w:\/\[\]]*\]/.test(t)) return false
    if (/(^|\s)(n\.|v\.|adj\.|abbr\.|vt\.|vi\.|pl\.)\s/i.test(t)) return false
    if (/英['']?|美[''']?|释义|例句|过去式|过去分词|现在分词|复数：/.test(t)) return false
    /* 网页标题残片 / 教程 / 官网 / 数据库。 */
    if (/阅读更多|展开全部|收起|CSDN|博客园|知乎专栏|- 搜索|必应词典|剑桥词典|欧路词典|有道词典|Dictionary|Cambridge|Home$|官网|数据库/i.test(t)) return false
    /* 搬运声明 / 推广 / 时效碎片。 */
    if (/相关素材引用|素材引用画面|转载|搬运|国服手游|下载地址|礼包码| tapping|1 天前$/i.test(t)) return false
    /* 纯英文句子（中文游戏社区不该出纯英文弹幕；游戏名本身除外）。 */
    const cnChars = (t.match(/[\u4e00-\u9fa5]/g) || []).length
    if (cnChars === 0 && t.length >= 4) return false
    return true
  }

  /** 后台查真实玩家内容：优先 DSH web.search；不可用时用 B 站只读接口兜底。
   *  🔴 2026-11-27：搜索词用**中文名**（cnNameOf），英文名直搜会撞词典/教程；
   *  抓回来的每句都过 looksLikePlayerTalk 质量闸。 */
  const research = async (gameId, gameName, version = '') => {
    const rawName = String(gameName || STARTER_PACKS[gameId]?.name || '').trim()
    if (!rawName) return null
    const cn = cnNameOf(rawName)
    /* 中文名优先；没有映射时才用原名（并打日志方便发现漏映射）。 */
    const name = cn || rawName
    if (!cn) log(`「${rawName}」没有中文名映射，用原名搜索（质量可能差）`)
    const w = deps.webSearch
    const queries = [
      `${name} 最新版本 玩家 吐槽`,
      `${name} 新版本 玩家 评价`,
      `${name} 启动 梗`,
    ]
    const buckets = []
    if (w && typeof w.search === 'function') {
      for (const q of queries.slice(0, 2)) {
        try {
          const r = await w.search({ query: q, maxResults: 6 })
          if (!r || !r.ok) continue
          if (r.content) buckets.push(...splitSentences(r.content, 40))
          for (const s of (r.sources || [])) {
            buckets.push(...splitSentences(s.title || '', 30))
            buckets.push(...splitSentences(s.snippet || '', 40))
          }
        } catch (e) { log('搜索失败：' + q + ' / ' + String(e?.message || e)) }
      }
    }
    /* DSH web 服务没接上/被限流时，B 站搜索 + 评论是纯只读兜底。
       只发关键词，不登录、不碰 Cookie、不发任何本机内容。 */
    if (uniq(buckets).filter((x) => x.length >= 4 && x.length <= 38).length < 6) {
      try {
        const bili = await bilibiliPlayerLines(name, deps.fetchImpl)
        if (bili.length) buckets.push(...bili)
      } catch (e) { log('B站兜底失败：' + String(e?.message || e)) }
    }
    const lines = uniq(buckets)
      .filter((x) => x.length >= 4 && x.length <= 38)
      /* 百科/视频简介不是玩家吐槽：标题里带书名号、攻略/教程/版本说明、
       * 视频内容/启动器/mod/补丁这类句子一律不要。 */
      .filter((x) => !/(《[^》]+》|百科|wiki|游戏简介|游戏设定|游戏背景|开放世界|玩家需要|玩家将扮演|游戏讲述|生存冒险游戏|视频内容|视频是|本视频|请大家|本次新增|版本为|更新启动器|mod启动器|补丁|使用方法|教程|价格|购买|推荐)/i.test(x))
      .filter((x) => !/攻略|wiki|官网|更新公告|下载|充值|广告|礼包|兑换码|百度百科|维基百科|目录|第?\d+[页章]/i.test(x))
      /* ⭐⭐ 2026-11-27 质量闸：词典释义 / 裸 BV 号 / CSDN 标题 / 纯英文残片
       *   不是玩家的话（真机实锤：以撒的库里全是「滑雪鞋固定装置」）。 */
      .filter(looksLikePlayerTalk)
      /* 主人的纠错黑名单：他删过的句子永远不再入库。 */
      .filter((x) => !(prevBanned(gameId)).has(x))
    if (lines.length < 6) {
      const prev = cache.games[gameId] || {}
      cache.games[gameId] = {
        gameId, name, rawName, version: String(version || ''), source: 'web', status: 'empty',
        checkedAt: now(), lastLaunchAt: Number(prev.lastLaunchAt) || 0,
        lastExitedAt: Number(prev.lastExitedAt) || 0,
        lastSessionMs: Number(prev.lastSessionMs) || 0,
        banned: Array.isArray(prev.banned) ? prev.banned : [],
        lines: cloneLines(starterProfile(gameId, name).lines),
      }
      save()
      log(`「${name}」没搜到足够玩家内容，先保留冷启动包，7 天内不重查`)
      return cache.games[gameId]
    }
    const short = lines.filter((x) => x.length <= 14)
    const prev = cache.games[gameId] || {}
    const rec = {
      gameId,
      /* ⭐ 2026-11-27：name 存中文名（搜索/展示统一），原名存 rawName。 */
      name, rawName,
      version: String(version || ''), source: 'web', status: 'ok',
      checkedAt: now(),
      lastLaunchAt: Number(prev.lastLaunchAt) || 0,
      /* ⭐ 自更新字段（②）：上次退出时刻 + 上次游玩时长，由 markExit 写。 */
      lastExitedAt: Number(prev.lastExitedAt) || 0,
      lastSessionMs: Number(prev.lastSessionMs) || 0,
      /* ⭐ 主人纠错过的句子（黑名单）永久保留，重抓也不回来。 */
      banned: Array.isArray(prev.banned) ? prev.banned : [],
      lines: cloneLines({
        hero: [`${name}，启动！`],
        scroll: lines.slice(0, 30),
        fixedTop: lines.slice(0, 4),
        fixedBottom: lines.slice(4, 8),
        pop: (short.length ? short : lines).slice(0, 14),
        afterglow: lines.slice(-4),
      }),
    }
    cache.games[gameId] = rec
    save()
    log(`「${name}」玩家内容已缓存：${lines.length} 条`)
    return rec
  }

  /** 同一个游戏同一天重复启动 → 短版，避免每次都完整演出。 */
  const isRepeat = (gameId) => {
    const p = cache.games[gameId]
    if (!p || !p.lastLaunchAt) return false
    const last = new Date(Number(p.lastLaunchAt))
    const d = new Date(now())
    return last.toDateString() === d.toDateString()
  }

  /* ⭐ 2026-11-27 纠错黑名单（Set 视图）：research 的过滤链用它。 */
  const prevBanned = (gameId) => {
    try { return new Set(cache.games[gameId]?.banned || []) } catch { return new Set() }
  }

  /* ⭐⭐ 2026-11-27 纠错通道（主人点名要的）：他看到疑惑的弹幕，删一条记一条。
   *   · 从 lines 的每一层里删掉
   *   · 进 banned（重抓也不回来）
   *   · 返回是否真的删到了（页面好提示"没有这条"） */
  const banLine = (gameId, text) => {
    const t = String(text || '').trim()
    const p = cache.games[gameId]
    if (!p || !t) return { ok: false, removed: 0 }
    let removed = 0
    const lines = p.lines && typeof p.lines === 'object' ? p.lines : {}
    for (const k of Object.keys(lines)) {
      if (!Array.isArray(lines[k])) continue
      const before = lines[k].length
      lines[k] = lines[k].filter((x) => String(x).trim() !== t)
      removed += before - lines[k].length
    }
    if (!Array.isArray(p.banned)) p.banned = []
    if (!p.banned.includes(t)) p.banned.push(t)
    if (p.banned.length > 200) p.banned.splice(0, p.banned.length - 200)
    save()
    log(`「${p.name || gameId}」弹幕被主人删除：${t.slice(0, 30)}（黑名单共 ${p.banned.length} 条）`)
    return { ok: true, removed }
  }

  /* ⭐⭐ 2026-11-27 自更新数据源：游戏退出时记录（时长 = 退出时刻 - 启动时刻）。
   *   handleGameExit 在 pet-game.mjs 的进程消失检测里调。 */
  const markExit = (gameId, opt = {}) => {
    const p = cache.games[gameId]
    if (!p) return
    p.lastExitedAt = now()
    const sessionMs = Number(opt.sessionMs)
    if (Number.isFinite(sessionMs) && sessionMs > 0) p.lastSessionMs = Math.round(sessionMs)
    save()
  }

  const markLaunch = (gameId) => {
    if (!gameId) return
    cache.games[gameId] = { ...(cache.games[gameId] || {}), lastLaunchAt: now() }
    save()
  }

  return { ensure, profileOf, research, isRepeat, markLaunch, markExit, banLine, file }
}

export default { STARTER_PACKS, buildLaunchBurst, createLaunchCueStore }
