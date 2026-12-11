// lib/pet-activity.mjs —— 轻量活动理解（窗口 + 输入 + URL + 媒体）
// ============================================================================
// 主人 2026-11-07 的方案：
//   不搬 ActivityWatch 的服务器，也不做 screenpipe 那种持续录屏；
//   只复用 tools/pet-window-watch.ps1 这个常驻进程（700ms），把
//   前台窗口 / 空闲时间 / 浏览器地址栏 / 媒体标题合并成一个活动状态。
//
// 产出：
//   { kind, label, detail, text, confidence, since, evidence, ... }
//   text 是直接能进气泡的中文事实句（不是预设台词池）。
//
// 边界：
//   · 只读窗口标题/进程/UIA 地址栏；不读按键内容、不读剪贴板、不录屏；
//   · 规则优先，0 token；认不出就 other/confidence 低，不假装知道；
//   · 事件触发的 JSONL 历史（activity/YYYY-MM-DD.jsonl），默认保留 7 天。
// ============================================================================

import {
  appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { classifyScene } from './pet-companion.mjs?v=8'

const IDLE_MS = 60_000
const AWAY_MS = 300_000
const SWITCH_STABLE_MS = 5_000
const PLAYER_FRESH_MS = 6_000
const HISTORY_KEEP_DAYS = 7

const BROWSER_RE = /^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$/i
const IDE_RE = /(visual studio code|vscode|cursor|pycharm|intellij|webstorm|sublime|notepad\+\+|zed|neovim|vim|android studio)/i
const DOC_RE = /(word|excel|powerpoint|wps|acrobat|pdf|文档|表格|演示)/i
const CHAT_RE = /(微信|wechat|qq|钉钉|飞书|telegram|discord|slack|聊天|会话)/i
/* DeepSeek Harness 本身也是“在对话里”：窗口标题认不出时，至少别装成 other。 */
const DSH_RE = /(deepseek harness|deepseek)/i
const MUSIC_APP_RE = /^(cloudmusic|qqmusic|spotify|foobar2000|musicbee|aimp|kugou|kuwo|winamp|itunes)$/i
const VIDEO_APP_RE = /^(potplayer|potplayermini64|vlc|mpv)$/i

const SITE_LABEL = [
  [/bilibili\.com|b23\.tv/i, 'B站'],
  [/youtube\.com|youtu\.be/i, 'YouTube'],
  [/douyin\.com/i, '抖音'],
  [/zhihu\.com/i, '知乎'],
  [/weibo\.com/i, '微博'],
  [/qidian\.com/i, '起点'],
  [/jjwxc\.net/i, '晋江'],
  [/fanqienovel\.com/i, '番茄小说'],
  [/weread\.qq\.com/i, '微信读书'],
  [/github\.com/i, 'GitHub'],
  [/stackoverflow\.com/i, 'Stack Overflow'],
  [/baidu\.com/i, '百度'],
  [/google\.com/i, 'Google'],
  [/taobao\.com|tmall\.com/i, '淘宝'],
  [/jd\.com/i, '京东'],
  [/163\.com/i, '网易'],
  [/qq\.com/i, '腾讯'],
]

const READING_URL_RE = /(qidian|jjwxc|fanqienovel|weread|kindle|novel|book|chapter|read)/i
const VIDEO_URL_RE = /(bilibili|b23\.tv|youtube|youtu\.be|douyin|iqiyi|youku|v\.qq\.com|mgtv|netflix|video)/i
const MUSIC_URL_RE = /(music\.163\.com|y\.qq\.com|spotify|kugou|kuwo)/i

export const ACTIVITY_KINDS = [
  'away', 'idle', 'reading', 'coding', 'writing', 'watching_video',
  'listening_music', 'browsing', 'gaming', 'chatting', 'ai_work', 'other',
]

const LABELS = {
  away: '离开',
  idle: '发呆',
  reading: '看小说',
  coding: '写代码',
  writing: '写文档',
  watching_video: '看视频',
  listening_music: '听音乐',
  browsing: '上网',
  gaming: '玩游戏',
  chatting: '聊天',
  /* ⭐ 2026-11-11：和 AI 一起干活 ≠ 跟人聊天。
   *   以前 DSH 窗口被归进 `chatting` ⇒ 表达层当作"社交中，不打扰" ⇒ **一直静音**
   *   （主人：「下午看我在干嘛没生效」的主体原因之一）。
   *   ⇒ 单独一个 ai_work：算**工作**，看得到、也能说话。 */
  ai_work: '干活',
  other: '看不出来',
}

function clip(s, n = 80) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/** 去掉浏览器/音乐 App 常见的标题后缀，保留真正的内容标题。 */
export function cleanWindowTitle(title) {
  return clip(String(title || '')
    /* 🔴 2026-11-12 泄露专项审计（OpenPets 的"动态台词防泄露"提醒了我）：
     *  阅读器/本地播放器的窗口标题经常是**整条文件路径**
     *  （「D:\私密文档\合同草稿.pdf - Foxit」）⇒ detailFor 的 reading/watching_video
     *  分支会把 `clean` 整条当 detail ⇒ 她的气泡/碎碎念会说
     *  「在看D:\私密文档\合同草稿.pdf」—— 盘符路径进了台词。
     *  修法：路径一律折叠成最后一段文件名（UNC \\server\share 同样处理）。
     *  文件名本身还是可以说（那是他正在做的事）；目录结构一个字不进台词。 */
    .replace(/\\\\[^\\/:*?"<>|\r\n]+(?:\\[^\\/:*?"<>|\r\n]+)+/g, (m) => m.split('\\').pop() || m)
    .replace(/[A-Za-z]:\\[^|]*?(?=(?:\s[-–—|]\s)|$)/g, (m) => {
      const segs = m.split('\\').filter(Boolean)
      return segs[segs.length - 1] || m
    })
    .replace(/[A-Za-z]:\/[^|]*?(?=(?:\s[-–—|]\s)|$)/g, (m) => {
      const segs = m.split('/').filter(Boolean)
      return segs[segs.length - 1] || m
    })
    /* 兜底：带盘符的已折成文件名；剩下任何还带反斜杠的片段（UNC \\server\share\…、
     * 无盘符路径）也折成最后一段 —— 反斜杠一个都不许留到台词里。 */
    .replace(/[^\s|]*\\[^\s|]*/g, (m) => m.split('\\').pop() || m)
    .replace(/\s*[-–—]\s*(Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Opera|Vivaldi)\s*$/i, '')
    .replace(/\s*[-–—]\s*(哔哩哔哩|bilibili|YouTube|网易云音乐|QQ音乐|酷狗音乐|酷我音乐|Spotify|Apple Music)\s*$/i, '')
    .replace(/_哔哩哔哩_bilibili$/i, '')
    .replace(/\s*[-–—]\s*[^-–—]{0,30}(网易云音乐|QQ音乐|酷狗音乐|酷我音乐)\s*$/i, '')
    .trim(), 120)
}

function partsOf(title) {
  return String(title || '').split(/\s+[-–—|]\s+/).map((x) => x.trim()).filter(Boolean)
}

function fileOf(title) {
  const m = String(title || '').match(/([^\\/:*?"<>|]+\.[a-z0-9]{1,8})\b/i)
  return m ? clip(m[1], 48) : ''
}

function chapterOf(title) {
  const m = String(title || '').match(/(第\s*\d+\s*[章节回集话])/i)
  return m ? m[1].replace(/\s+/g, ' ') : ''
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./i, '').toLowerCase() } catch { return '' }
}

/** 只留 origin + path：不把搜索词/分享参数写进活动历史。 */
export function sanitizeUrl(url) {
  const s = String(url || '').trim()
  if (!/^https?:\/\//i.test(s)) return ''
  try {
    const u = new URL(s)
    return (u.origin + u.pathname).slice(0, 300)
  } catch { return s.slice(0, 300) }
}

export function siteLabelOf(url) {
  const host = hostOf(url)
  if (!host) return ''
  for (const [re, label] of SITE_LABEL) if (re.test(host)) return label
  return host
}

function mediaSong(media, title) {
  const t = cleanWindowTitle(media?.title || title)
  const parts = partsOf(t)
  if (parts.length >= 2) return clip(parts[0], 36)
  return clip(t, 36)
}

function detailFor(kind, title, url, media) {
  const clean = cleanWindowTitle(title)
  if (kind === 'reading') return chapterOf(clean) || clean || siteLabelOf(url) || '小说'
  if (kind === 'coding' || kind === 'writing') {
    /* 标题常是「文件名 - 项目 - 浏览器」，优先文件名，其次第一段，别整条塞给气泡。 */
    return fileOf(clean) || partsOf(clean)[0] || clean || '代码'
  }
  if (kind === 'watching_video') return clean || siteLabelOf(url) || '视频'
  if (kind === 'listening_music') return mediaSong(media, clean) || '音乐'
  if (kind === 'browsing') return siteLabelOf(url) || clean || '网页'
  if (kind === 'gaming') return clean || '游戏'
  if (kind === 'chatting') return clip(partsOf(clean)[0] || '聊天', 20)
  /* AI 工具窗口的标题通常是"这次聊的主题" —— 当标签念出来像日志，
   * 所以 ai_work 的 detail 在 classifyActivity 里固定成应用名（例如 DeepSeek）。 */
  if (kind === 'ai_work') return clip(partsOf(clean)[0] || '电脑', 20)
  if (kind === 'other') {
    /* 不把整条窗口标题塞进气泡：先去掉“ — 应用名”尾巴，再截短。 */
    return clip(partsOf(clean)[0] || clean, 24)
  }
  return ''
}

function textFor(kind, detail, extra = {}) {
  const d = clip(detail, 36)
  if (kind === 'reading') return d ? `在看${d}` : '在看小说'
  if (kind === 'coding') return d ? `在写${d}` : '在写代码'
  if (kind === 'writing') return d ? `在写${d}` : '在写文档'
  if (kind === 'watching_video') return extra.paused ? '视频暂停了' : (d ? `在看${d}` : '在看视频')
  if (kind === 'listening_music') return d ? `在听${d}` : '在听音乐'
  if (kind === 'browsing') return d ? `在刷${d}` : '在上网'
  if (kind === 'gaming') return d ? `在玩${d}` : '在玩游戏'
  if (kind === 'chatting') return d ? `在${d}里聊天` : '在聊天'
  if (kind === 'ai_work') return d ? `在${d}里干活` : '在电脑前忙'
  if (kind === 'idle') return '发呆中…'
  if (kind === 'other') return d ? `在用${d}` : ''
  return ''
}

function sceneKind(kind) {
  if (kind === 'reading') return 'reading'
  if (kind === 'music') return 'listening_music'
  if (kind === 'video') return 'watching_video'
  if (kind === 'game' || kind === 'board') return 'gaming'
  if (kind === 'ide') return 'coding'
  if (kind === 'doc') return 'writing'
  if (kind === 'chat') return 'chatting'
  if (kind === 'web') return 'browsing'
  return 'other'
}

/**
 * 纯函数：一堆廉价信号 → 一个活动候选。
 * 不调模型、不读正文；返回的 confidence 是规则置信度。
 */
export function classifyActivity(input = {}) {
  const now = Number(input.now) || Date.now()
  const fg = input.fg || {}
  const title = cleanWindowTitle(fg.title)
  const proc = String(fg.proc || '').toLowerCase().replace(/\.exe$/i, '')
  const url = /^https?:\/\//i.test(String(input.url || '')) ? String(input.url) : ''
  const idleMs = Number.isFinite(Number(input.idleMs)) ? Math.max(0, Number(input.idleMs)) : -1
  const player = input.player && Number.isFinite(Number(input.player.sec))
    ? input.player
    : null
  const video = input.video && Number(input.video.w) > 0 ? input.video : null
  const media = input.media && typeof input.media === 'object' ? input.media : null
  const lastInputAt = Number(input.lastInputAt) || 0
  const recentKeyboard = String(input.lastInputKind || '') === 'keyboard'
    && lastInputAt > 0 && now - lastInputAt < 20_000
  const evidence = []
  const add = (s) => { if (s && !evidence.includes(s)) evidence.push(s) }

  const playerFresh = player && (now - (Number(player.at) || now) < 10_000 || input.playerFresh !== false)
  const activeVideo = playerFresh && player && !player.paused && Number(player.duration) > 0
  const pausedVideo = playerFresh && player && player.paused && Number(player.duration) > 0
  const mediaActive = media && media.playing !== false

  // 正在播放的媒体比“多少秒没输入”更强：看视频/听歌时人本来就可以不动。
  if (activeVideo || (video && !player)) {
    const kind = 'watching_video'
    const detail = detailFor(kind, title, url, media)
    add('player:playing')
    if (video) add('video-element')
    return {
      kind, label: LABELS[kind], detail,
      text: textFor(kind, detail, { paused: false }),
      confidence: activeVideo ? 0.94 : 0.68,
      evidence, app: proc, title: clip(fg.title, 120), url, media,
      player: player ? { sec: player.sec, duration: player.duration, paused: false } : null,
    }
  }
  if (mediaActive) {
    const kind = media.kind === 'video' ? 'watching_video' : 'listening_music'
    const detail = detailFor(kind, title, url, media)
    add('media:' + (media.app || 'native'))
    return {
      kind, label: LABELS[kind], detail,
      text: textFor(kind, detail),
      confidence: 0.86,
      evidence, app: proc, title: clip(fg.title, 120), url, media,
      player: null,
    }
  }
  if (pausedVideo && idleMs >= 0 && idleMs < AWAY_MS) {
    const kind = 'watching_video'
    const detail = detailFor(kind, title, url, media)
    add('player:paused')
    return {
      kind, label: LABELS[kind], detail,
      text: textFor(kind, detail, { paused: true }),
      confidence: 0.78,
      evidence, app: proc, title: clip(fg.title, 120), url, media,
      player: { sec: player.sec, duration: player.duration, paused: true },
    }
  }

  // 没在播放媒体，再看人还在不在。
  if (idleMs >= AWAY_MS) {
    return {
      kind: 'away', label: LABELS.away, detail: '', text: '',
      confidence: 0.95, evidence: ['idle>=5min'], app: proc,
      title: clip(fg.title, 120), url, media: null, player: null,
    }
  }
  /* ⭐ 2026-11-10：以前 `idle>=60s` 一刀切判"发呆"——
   *   读长文 / 看长视频 / 写代码停下来想，都会 60 秒没输入，于是她一直以为你在发呆，
   *   主人问「真的能判断我现在在干嘛吗」就是这个原因。
   *   ⇒ 先照常判断场景；只有**确实没有内容**（未知窗口/空标签页）才落到 idle。 */
  const longIdle = idleMs >= IDLE_MS

  // URL 先于标题：小说页/视频页的标题经常只写浏览器名字。
  let kind = 'other'
  let confidence = 0.3
  if (url && READING_URL_RE.test(url)) { kind = 'reading'; confidence = 0.8; add('url:reading') }
  else if (url && VIDEO_URL_RE.test(url)) { kind = 'watching_video'; confidence = 0.82; add('url:video') }
  else if (url && MUSIC_URL_RE.test(url)) { kind = 'listening_music'; confidence = 0.8; add('url:music') }
  else {
    const scene = classifyScene({ title: fg.title || '', proc })
    kind = sceneKind(scene.kind)
    confidence = Number(scene.confidence) || 0.3
    add('scene:' + scene.kind)
  }

  // 进程/标题的兜底（classifyScene 的 web/other 很宽，这里再精细一点）。
  const hay = `${title} ${proc}`
  if (kind === 'browsing' || kind === 'other') {
    if (IDE_RE.test(hay)) { kind = 'coding'; confidence = Math.max(confidence, 0.72); add('ide') }
    else if (MUSIC_APP_RE.test(proc) || /(网易云音乐|qq音乐|酷狗音乐|spotify)/i.test(hay)) {
      kind = 'listening_music'; confidence = Math.max(confidence, 0.74); add('music-app')
    } else if (VIDEO_APP_RE.test(proc)) { kind = 'watching_video'; confidence = Math.max(confidence, 0.78); add('video-app') }
    else if (CHAT_RE.test(hay)) { kind = 'chatting'; confidence = Math.max(confidence, 0.65); add('chat') }
    else if (DSH_RE.test(hay)) { kind = 'ai_work'; confidence = Math.max(confidence, 0.72); add('deepseek') }
    else if (DOC_RE.test(hay) && BROWSER_RE.test(proc)) { kind = 'reading'; confidence = Math.max(confidence, 0.62); add('doc-in-browser') }
    else if (BROWSER_RE.test(proc)) { kind = 'browsing'; confidence = Math.max(confidence, 0.58); add('browser') }
  }

  // 文档 + 键盘输入 = 在写；只读 = 在看。
  if (kind === 'writing' && !recentKeyboard) { kind = 'reading'; confidence = Math.max(confidence, 0.62); add('doc:no-typing') }
  if (kind === 'coding' && recentKeyboard) { confidence = Math.min(0.98, confidence + 0.08); add('input:keyboard') }
  if (kind === 'writing' && recentKeyboard) { confidence = Math.min(0.98, confidence + 0.08); add('input:keyboard') }
  if (kind === 'browsing' && recentKeyboard) confidence = Math.min(0.95, confidence + 0.04)

  if (kind === 'reading') {
    if (chapterOf(title)) { confidence = Math.min(0.98, confidence + 0.06); add('chapter') }
    if (url && READING_URL_RE.test(url)) confidence = Math.min(0.98, confidence + 0.05)
  }
  if ((kind === 'watching_video' || kind === 'listening_music') && url) confidence = Math.min(0.98, confidence + 0.04)

  let detail = detailFor(kind, title, url, media)
  /* DSH 的窗口标题是"这次在弄什么"，当标签念出来像日志 ⇒ 固定用应用名。 */
  if (kind === 'ai_work') detail = 'DeepSeek'
  /* 60 秒没输入 ≠ 发呆：只要前台确实有内容（在读/在写/在看/在听），就保留事实。
     真正看不出来的窗口（空白页/未知应用）才落到 idle。 */
  if (longIdle) {
    const contentKinds = ['reading', 'coding', 'writing', 'watching_video', 'listening_music', 'browsing', 'ai_work']
    const meaningful = detail.length >= 2
      && !/^(新标签页|新建标签页|主页|首页|about:blank|网页|代码|视频|音乐|任意)$/i.test(detail)
    if (!contentKinds.includes(kind) || !meaningful) {
      return {
        kind: 'idle', label: LABELS.idle, detail: '', text: textFor('idle', ''),
        confidence: 0.9, evidence: ['idle>=60s'], app: proc,
        title: clip(fg.title, 120), url, media: null, player: null,
      }
    }
    add('idle>=60s:content')
    confidence = Math.min(0.68, confidence)
  }
  return {
    kind, label: LABELS[kind] || LABELS.other, detail,
    text: textFor(kind, detail),
    confidence: Math.max(0.2, Math.min(0.98, confidence)),
    evidence, app: proc, title: clip(fg.title, 120), url, media: null, player: null,
  }
}

function dateKey(ts) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function tailLines(file, maxBytes = 256 * 1024) {
  try {
    const st = statSync(file)
    const buf = readFileSync(file)
    const slice = st.size > maxBytes ? buf.subarray(buf.length - maxBytes) : buf
    return slice.toString('utf8').split(/\r?\n/).filter(Boolean)
  } catch { return [] }
}

function pruneHistory(dir, now) {
  try {
    if (!existsSync(dir)) return
    const cutoff = now - HISTORY_KEEP_DAYS * 24 * 60 * 60 * 1000
    for (const name of readdirSync(dir)) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue
      const full = join(dir, name)
      try { if (statSync(full).mtimeMs < cutoff) unlinkSync(full) } catch { /* ignore */ }
    }
  } catch { /* history is best effort */ }
}

/**
 * 常驻活动状态机（内存 + JSONL 历史）。
 * @param {object} deps { stateDir, log, now, onChange(state), maxHistoryDays }
 */
export function createActivityTracker(deps = {}) {
  const log = (m) => { try { deps.log?.(`[activity] ${m}`) } catch { } }
  const now = () => (deps.now ? Number(deps.now()) : Date.now())
  const stateDir = deps.stateDir || '.'
  const historyDir = join(stateDir, 'activity')
  const latestFile = join(historyDir, 'latest.json')

  let current = null
  let pending = null
  let lastRaw = null
  let lastObsAt = 0
  let lastIdleMs = -1
  let lastIdleAt = 0
  let lastPlayer = null
  let lastPlayerAt = 0
  let lastVideo = null
  let lastVideoAt = 0
  let lastInputKind = ''
  let lastInputAt = 0
  let written = 0

  const historyFileAt = (ts) => join(historyDir, `${dateKey(ts)}.jsonl`)

  const append = (obj) => {
    try {
      mkdirSync(historyDir, { recursive: true })
      const file = historyFileAt(now())
      appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8')
      written++
    } catch (e) { log('历史写不进（不影响气泡）：' + String(e?.message || e)) }
  }

  const writeLatest = () => {
    try {
      mkdirSync(historyDir, { recursive: true })
      writeFileSync(latestFile, JSON.stringify(current || {}), 'utf8')
    } catch { /* best effort */ }
  }

  const publicState = () => {
    if (!current) return null
    return {
      ok: true,
      ...current,
      /* 2026-11-08：碎碎念反应层需要「多久没输入」和「这个场景待了多久」。 */
      idleMs: Number.isFinite(Number(current.idleMs)) && Number(current.idleMs) >= 0
        ? Number(current.idleMs)
        : (lastIdleMs >= 0 ? lastIdleMs : -1),
      since: Number(current.since) || 0,
      lastInputKind,
      lastInputAt,
      updatedAt: lastObsAt,
    }
  }

  const changedSince = (prev, next) => !prev
    || prev.kind !== next.kind
    || prev.text !== next.text
    || prev.detail !== next.detail

  const accept = (candidate, at) => {
    const prev = current
    const kindSince = prev && prev.kind === candidate.kind ? (Number(prev.since) || at) : at
    const changedAt = changedSince(prev, candidate) ? at : (Number(prev?.changedAt) || at)
    current = {
      ...candidate,
      since: kindSince,
      changedAt,
      at,
    }
    append({ type: 'state', at, state: current })
    writeLatest()
    if (changedSince(prev, candidate)) {
      try { deps.onChange?.(publicState()) } catch (e) { log('onChange 失败：' + String(e?.message || e)) }
    }
    return true
  }

  const consider = (candidate, at) => {
    if (!current) return accept(candidate, at)
    const prev = current
    if (prev.kind === candidate.kind && prev.text === candidate.text) {
      /* 同一状态：只更新置信度/证据，不动气泡时间戳。 */
      current = { ...prev, confidence: candidate.confidence, evidence: candidate.evidence, at }
      return false
    }
    /* 离开/发呆/恢复是明确边界，立即切（不用等 5 秒）。 */
    if (['away', 'idle'].includes(candidate.kind) || ['away', 'idle'].includes(prev.kind)) {
      pending = null
      return accept(candidate, at)
    }
    /* 低置信度候选不许抢当前状态 —— 宁可保持上一个真实状态。
     * 但 other（认不出）稳定 8 秒必须允许落地，否则换了陌生应用会一直
     * 挂着上一个“在看小说”的旧状态，变成撒谎。 */
    if (candidate.confidence < 0.5) {
      if (candidate.kind !== 'other') return false
      const otherKey = `other|${candidate.text}`
      if (!pending || pending.key !== otherKey) {
        pending = { key: otherKey, since: at, candidate }
        return false
      }
      if (at - pending.since < 8_000) return false
      pending = null
      return accept(candidate, at)
    }
    const key = `${candidate.kind}|${candidate.detail}|${candidate.text}`
    if (!pending || pending.key !== key) {
      pending = { key, since: at, candidate }
      return false
    }
    if (at - pending.since < SWITCH_STABLE_MS) return false
    pending = null
    return accept(candidate, at)
  }

  const observe = (evt = {}) => {
    if (!evt || typeof evt !== 'object') return publicState()
    const at = Number(evt.at) || now()
    if (evt.input === 'keyboard' || evt.input === 'mouse') {
      lastInputKind = evt.input
      lastInputAt = at
    } else if (evt.lastInput === 'keyboard' || evt.lastInput === 'mouse') {
      lastInputKind = evt.lastInput
    }
    if (Number.isFinite(Number(evt.idleMs)) && Number(evt.idleMs) >= 0) {
      lastIdleMs = Number(evt.idleMs)
      lastIdleAt = at
    }
    if (evt.player && Number.isFinite(Number(evt.player.sec))) {
      lastPlayer = evt.player
      lastPlayerAt = at
    }
    if (evt.video && Number(evt.video.w) > 0) {
      lastVideo = evt.video
      lastVideoAt = at
    }
    const player = lastPlayer && (at - lastPlayerAt < PLAYER_FRESH_MS) ? lastPlayer : null
    const video = lastVideo && (at - lastVideoAt < 8_000) ? lastVideo : null
    lastRaw = {
      fg: evt.fg || {}, url: sanitizeUrl(evt.url), media: evt.media || null,
      player, video,
    }
    lastObsAt = at
    const candidate = classifyActivity({
      ...lastRaw,
      idleMs: lastIdleMs,
      lastInputKind,
      lastInputAt,
      now: at,
    })
    consider(candidate, at)
    return publicState()
  }

  const tick = () => {
    const at = now()
    if (!lastRaw) return publicState()
    if (lastIdleMs >= 0 && lastIdleAt > 0) {
      const idleMs = lastIdleMs + Math.max(0, at - lastIdleAt)
      lastIdleMs = idleMs
      lastIdleAt = at
      const candidate = classifyActivity({
        ...lastRaw,
        idleMs,
        lastInputKind,
        lastInputAt,
        now: at,
      })
      consider(candidate, at)
    }
    return publicState()
  }

  const reset = () => {
    current = null
    pending = null
    lastRaw = null
    lastObsAt = 0
    lastIdleMs = -1
    lastIdleAt = 0
    lastPlayer = null
    lastPlayerAt = 0
    lastVideo = null
    lastVideoAt = 0
    lastInputKind = ''
    lastInputAt = 0
  }

  const state = () => publicState()
  const bubbleText = () => (current ? { text: current.text || '', at: current.changedAt || 0, kind: current.kind, confidence: current.confidence } : null)
  const stats = () => ({ writes: written, historyFile: historyFileAt(now()) })
  const loadLatest = () => {
    try {
      const files = [historyFileAt(now()), historyFileAt(now() - 86_400_000)]
      for (const file of files) {
        const lines = tailLines(file, 128 * 1024)
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const j = JSON.parse(lines[i])
            if (j && j.type === 'state' && j.state && j.state.kind) {
              const at = Number(j.state.at) || Number(j.at) || 0
              /* 旧会话的空白 other / 超过 10 分钟的状态不复活：
               * 否则插件刚重载的前几秒会拿旧状态压住新 watcher 的第一拍。 */
              if ((!j.state.text && j.state.kind === 'other') || (at && now() - at > 10 * 60 * 1000)) continue
              current = { ...j.state, at }
              lastObsAt = Number(j.at) || at
              return true
            }
          } catch { /* next line */ }
        }
      }
    } catch { /* no history */ }
    return false
  }

  // Best effort: load the last state across a plugin reload; a stale one is
  // harmless because the first watcher heartbeat re-classifies immediately.
  loadLatest()
  pruneHistory(historyDir, now())

  return { observe, tick, state, bubbleText, reset, stats, loadLatest }
}

export default createActivityTracker
