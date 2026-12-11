// lib/pet-heart.mjs —— 陪伴感的「关系心脏」
// ============================================================================
// 2026-11-08：所有功能共用的关系状态。
//
// 为什么单独一个模块：
//   之前她的「记忆」在 vault、「情绪」在 mood、「主动」在 companion、「任务」在
//   agent —— 各功能各说各话。聊天只拿 160 字记忆索引，mood 从来没进过聊天
//   prompt，主动弹幕多是人 格台词池。用户要的不是「功能多」，而是「同一个她」。
//
// 这个模块只做三件事：
//   ① 记住关系：认识第几天、照顾过什么、一起经历过什么
//   ② 给所有 prompt 提供同一份「关系上下文」
//   ③ 决定主动消息该不该说（安静时段/专注/冷却）
//
// 它不直接说话 —— 说话还是走 say / sayIt / speech，保证所有出口一致。
// ============================================================================

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SCHEMA = 'deskpet-heart/v1'
const DEFAULT_QUIET = { start: '23:30', end: '08:00' }

const DEFAULTS = {
  schema: SCHEMA,
  firstMetAt: 0,
  lastSeenAt: 0,
  lastChatAt: 0,
  daysKnown: 1,
  careNotes: [],
  moments: [],
  rituals: { welcomeBack: true, night: true, monthly: true },
  quietHours: { ...DEFAULT_QUIET },
  preferences: { addressAs: '', careLevel: 'normal' },
}

function clone(v) {
  try { return JSON.parse(JSON.stringify(v)) } catch { return v }
}

function safeText(v, max = 200) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function dayKeyOf(ts) {
  const d = new Date(Number(ts) || Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function parseClock(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''))
  if (!m) return null
  const h = Number(m[1]), min = Number(m[2])
  if (h < 0 || h > 23 || min < 0 || min > 59) return null
  return h * 60 + min
}

function inQuietHours(q, nowMs) {
  const a = parseClock(q?.start), b = parseClock(q?.end)
  if (a === null || b === null) return false
  const d = new Date(Number(nowMs) || Date.now())
  const cur = d.getHours() * 60 + d.getMinutes()
  if (a === b) return false
  return a < b ? (cur >= a && cur < b) : (cur >= a || cur < b)
}

export function createHeart({ stateDir, vault, log, now = () => Date.now(), mood, activity } = {}) {
  const file = join(stateDir || '.', 'heart.json')
  const note = (msg) => { try { log?.(`[heart] ${msg}`) } catch { } }
  let S = { ...clone(DEFAULTS) }
  try {
    const loaded = JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''))
    if (loaded && typeof loaded === 'object') S = { ...clone(DEFAULTS), ...loaded, preferences: { ...DEFAULTS.preferences, ...(loaded.preferences || {}) }, quietHours: { ...DEFAULT_QUIET, ...(loaded.quietHours || {}) }, rituals: { ...DEFAULTS.rituals, ...(loaded.rituals || {}) } }
  } catch { /* 没文件/坏文件 → 空状态，不拖垮插件 */ }

  if (!S.firstMetAt) { S.firstMetAt = now(); S.lastSeenAt = S.firstMetAt }
  /* ⭐ 2026-11-09：heart.json 是后来才有的文件，很多老用户第一次生成时
   *   firstMetAt 只记到"上线那天"，于是会显示"认识第 1 天"——
   *   可她明明陪你半个月了。用最早一篇日记的日期兜底（只提前、不推后）。 */
  try {
    const diaryDir = join(stateDir || '.', 'pet-diary')
    const days = readdirSync(diaryDir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort()
    if (days.length) {
      const firstDay = days[0].slice(0, 10)
      const ts = new Date(firstDay + 'T00:00:00').getTime()
      if (Number.isFinite(ts) && ts > 0 && ts < Number(S.firstMetAt || 0)) S.firstMetAt = ts
    }
  } catch { /* 没日记目录就按原值 */ }
  if (!Array.isArray(S.careNotes)) S.careNotes = []
  if (!Array.isArray(S.moments)) S.moments = []
  /* 说话日志只在内存里（重启不清零也没关系；重启本身已经是一次安静） */
  const speakLog = []
  function save() {
    try {
      mkdirSync(stateDir || '.', { recursive: true })
      const tmp = file + '.tmp-' + process.pid
      writeFileSync(tmp, JSON.stringify(S, null, 1), 'utf8')
      try { renameSync(tmp, file) } catch { try { writeFileSync(file, JSON.stringify(S, null, 1), 'utf8') } finally { try { unlinkSync(tmp) } catch { } } }
      return true
    } catch (e) {
      note('写不进：' + String(e?.message || e))
      return false
    }
  }
  function daysKnown() {
    const ts = Number(S.firstMetAt) || now()
    return Math.max(1, Math.floor((now() - ts) / 86_400_000) + 1)
  }
  function state() {
    const m = (() => { try { return typeof mood === 'function' ? mood() : null } catch { return null } })()
    return {
      ...clone(S),
      daysKnown: daysKnown(),
      mood: m ? { label: String(m.label || 'neutral'), style: m.style || null } : null,
    }
  }
  function relationshipBrief({ maxChars = 500 } = {}) {
    const parts = []
    try {
      if (vault && typeof vault.relationshipBrief === 'function') {
        const s = String(vault.relationshipBrief({ maxChars: 400 }) || '').trim()
        if (s) parts.push(s)
      }
    } catch { }
    if (!parts.length) {
      const picks = []
      const care = S.careNotes.slice(-2).map((x) => x.text).filter(Boolean)
      if (care.length) picks.push('记得：' + care.join(' / '))
      const moments = S.moments.slice(-2).map((x) => x.text).filter(Boolean)
      if (moments.length) picks.push('一起：' + moments.join(' / '))
      if (picks.length) parts.push(picks.join('\n'))
    }
    return parts.join('\n').slice(0, Math.max(80, maxChars))
  }
  function contextFor({ feature = 'chat', text = '', live = false } = {}) {
    const st = state()
    const m = st.mood || {}
    const a = (() => { try { return typeof activity === 'function' ? activity() : null } catch { return null } })()
    const relationship = live
      ? '你在直播，面前是观众；私下对主人的称呼和关系不要带到公开场合。'
      : `你和主人认识第 ${st.daysKnown} 天。` + (relationshipBrief() ? '\n' + relationshipBrief() : '')
    const nowBrief = (() => {
      const parts = []
      try {
        const d = new Date(now())
        const h = d.getHours()
        parts.push(h < 6 ? '现在是深夜' : h < 11 ? '现在是早上' : h < 13 ? '现在是中午' : h < 18 ? '现在是下午' : h < 23 ? '现在是晚上' : '现在是深夜')
        if (a && a.kind) parts.push('主人现在：' + (a.text || a.label || a.kind))
      } catch { }
      return parts.join('；')
    })()
    const moodBrief = m.label && m.label !== 'neutral' ? `你现在的心情是「${m.label}」，说话语气要跟着它，不要装没事。` : ''
    const lastTalk = S.lastChatAt ? `你们上次聊天：${dayKeyOf(S.lastChatAt)}。` : ''
    const care = S.careNotes.slice(-3).map((x) => `· ${x.text}`).filter(Boolean).join('\n')
    const moments = S.moments.slice(-3).map((x) => `· ${x.text}`).filter(Boolean).join('\n')
    return {
      relationship,
      care: care ? '【你记得的照顾】\n' + care : '',
      moments: moments ? '【你们一起经历】\n' + moments : '',
      now: nowBrief,
      mood: moodBrief,
      lastTalk,
      brief: [relationship, nowBrief, moodBrief, lastTalk, care, moments].filter(Boolean).join('\n').slice(0, 1600),
    }
  }
  function shouldSpeak({ kind = 'observe', urgency = 0 } = {}) {
    const t = now()
    /* ⭐⭐ 2026-11-11 B3：深夜安静时段不再一刀切。
     *   判据是“主人此刻是不是真的在用电脑”：键鼠 2 分钟内动过，或者视频/音乐在放。
     *   人在 ⇒ 安静时段改成“更挑一点”（机会 ≥0.75 才开口），而不是彻底闭嘴；
     *   人不在 ⇒ 照旧安静（那时候说什么都没人听）。
     *   ⚠️ 判断放在 heart 里，因为 companion / game / 表达层 / 重连问候
     *      都走这一个闸 —— 以前只有表达层在 index.js 里做了补偿，别的出口全哑。 */
    let quietActive = false
    if (inQuietHours(S.quietHours, t)) {
      let a = null
      try { a = typeof activity === 'function' ? activity() : null } catch { a = null }
      const idle = Number(a && a.idleMs)
      const playing = Boolean(a && (
        (a.player && a.player.paused === false && Number(a.player.duration) > 0)
        || (a.media && a.media.playing !== false)
      ))
      const activelyHere = (Number.isFinite(idle) && idle >= 0 && idle < 120_000) || playing
      if (!(activelyHere && Number(urgency) >= 0.75)) return { ok: false, reason: 'quiet-hours' }
      quietActive = true
    }
    const level = String(S.preferences?.careLevel || 'normal')
    /* ⭐ 2026-11-11 A4：主人说“不考虑 token，只考虑质量，不要扣扣搜搜的”。
     *   原来的 3 条/小时太抠，真机上她看见了也常常轮不到开口。
     *   normal 3→6，clingy 8→12；quiet 仍然 1（那是主人主动要的安静档）。 */
    const maxPerHour = level === 'quiet' ? 1 : level === 'clingy' ? 12 : 6
    const cutoff = t - 3_600_000
    for (let i = speakLog.length - 1; i >= 0; i--) if (speakLog[i].at < cutoff) speakLog.splice(i, 1)
    if (speakLog.length >= maxPerHour && Number(urgency) < 0.9) return { ok: false, reason: 'hourly-cap' }
    const lastSame = [...speakLog].reverse().find((x) => x.kind === kind)
    /* 同类消息冷却：observe 从 10 分钟收到 4 分钟（她看得勤了，不该被旧冷却憋住）；
     * care 仍 15 分钟（健康提醒不能刷屏）。 */
    const gap = kind === 'care' ? 15 * 60_000 : kind === 'share' ? 45 * 60_000 : 4 * 60_000
    if (lastSame && t - lastSame.at < gap && Number(urgency) < 0.9) return { ok: false, reason: 'cooldown' }
    return { ok: true, reason: quietActive ? 'quiet-hours-active' : '' }
  }
  function markSpoke(kind) {
    speakLog.push({ kind: String(kind || 'observe'), at: now() })
    if (speakLog.length > 100) speakLog.splice(0, speakLog.length - 100)
  }
  function recordCare({ kind = 'care', text = '' } = {}) {
    const t = safeText(text, 160)
    if (!t) return { ok: false }
    S.careNotes.push({ id: 'care-' + now() + '-' + Math.random().toString(36).slice(2, 6), text: t, kind, at: now() })
    if (S.careNotes.length > 50) S.careNotes.splice(0, S.careNotes.length - 50)
    try { vault?.rememberMoment?.({ text: t, kind: 'care', importance: 0.7 }) } catch { }
    save()
    return { ok: true }
  }
  function observe(event = {}) {
    const t = now()
    const type = String(event.type || event.kind || 'event')
    if (type === 'chat') {
      S.lastChatAt = t
      S.lastSeenAt = t
      const text = safeText(event.text, 300)
      /* 只记「情绪型」对话，不把每句闲聊都写进照顾记录 */
      if (text && /(累|难过|不开心|头疼|生病|焦虑|压力|开心|高兴|生日|喜欢|讨厌|害怕|孤单|想哭|好烦)/.test(text)) {
        recordCare({ kind: 'care', text })
      } else save()
      return
    }
    if (type === 'task' || type === 'game' || type === 'movie' || type === 'crosstalk' || type === 'live') {
      const text = safeText(event.text, 160)
      if (text) {
        S.moments.push({ id: 'mom-' + t + '-' + Math.random().toString(36).slice(2, 5), text, kind: type, at: t })
        if (S.moments.length > 60) S.moments.splice(0, S.moments.length - 60)
      }
    }
    S.lastSeenAt = t
    save()
  }
  function noteChat({ role = 'user', text = '' } = {}) {
    if (role === 'user') observe({ type: 'chat', text })
    else { S.lastChatAt = now(); save() }
  }
  function welcomeLine() {
    const gap = now() - Number(S.lastSeenAt || 0)
    if (gap < 2 * 3_600_000) return ''
    const h = new Date(now()).getHours()
    if (h >= 23 || h < 5) return '这么晚还没睡呀，我陪你一会儿。'
    if (h >= 5 && h < 11) return '早上好呀，我一睁眼就在等你。'
    return '你回来啦，我一直在。'
  }
  function briefForPanel() {
    return {
      daysKnown: daysKnown(),
      lastSeenAt: Number(S.lastSeenAt) || 0,
      lastChatAt: Number(S.lastChatAt) || 0,
      careCount: S.careNotes.length,
      careNotes: S.careNotes.slice(-3).map((x) => x.text),
      mood: (() => { try { return mood?.()?.label || 'neutral' } catch { return 'neutral' } })(),
    }
  }
  function markSeen() { S.lastSeenAt = now(); save() }

  save()
  return { state, contextFor, shouldSpeak, markSpoke, observe, recordCare, noteChat, welcomeLine, briefForPanel, markSeen, _file: file }
}
