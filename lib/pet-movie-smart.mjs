// lib/pet-movie-smart.mjs —— 电影智能弹幕的纯逻辑（事件记忆 / T0 级联 / 动态说话 / 编排）
// ============================================================================
// 这一层不碰 IO、不调模型、不截图，只做可以单测的判断：
//   ① 把现有电影索引的 dark/loud/dense/quiet 段，变成带生命周期的“事件”；
//   ② 维护事件记忆：当前事件 / 最近窗口 / 历史摘要（固定预算，防长片爆上下文）；
//   ③ T0 本地级联：亮度/帧差/音量/切点 → 事件候选（0 token）；
//   ④ 动态说话时机：按上一句阅读时长 + 事件重要度决定下一句，而不是固定间隔；
//   ⑤ ComVi 式编排：候选弹幕按相关性/新鲜度/防剧透/可读性打分，只挑最合适的；
//   ⑥ 单帧基线对比工具：为“三帧+证据链”与“游戏模式单帧”提供可计算的对照。
//
// 设计参考（只取思想，不依赖外部包）：
//   · StreamSoccer：事件驱动记忆 + 当前/最近/历史三种解说模式 + 规则调度器
//   · Pause-Aware Decoding：按上一句时长动态调整下一句时机
//   · ComVi：按时间相关性/展示时长/防剧透编排评论
//   · Proact-VL：先决定该不该回应，再决定说什么
// ============================================================================

export const EVENT_SCHEMA = 'deskpet-movie-event/v1'
export const SMART_SCHEMA = 'deskpet-movie-smart/v1'

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const clamp01 = (v) => Math.max(0, Math.min(1, num(v, 0)))
const clean = (s, n = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const round2 = (v) => Math.round(num(v, 0) * 100) / 100

const KIND_MAP = {
  dark: { type: 'dark', tags: ['dark'], importance: 0.68, confidence: 0.62, evidence: '索引：画面平均亮度偏低/暗比例高' },
  loud: { type: 'loud', tags: ['loud'], importance: 0.78, confidence: 0.66, evidence: '索引：音频峰值超过阈值' },
  dense: { type: 'action', tags: ['action'], importance: 0.58, confidence: 0.55, evidence: '索引：镜头切点密度偏高' },
  quiet: { type: 'quiet', tags: ['quiet'], importance: 0.12, confidence: 0.6, evidence: '索引：长段安静、亮度正常' },
  normal: { type: 'scene', tags: [], importance: 0.3, confidence: 0.45, evidence: '索引：普通段' },
}

/** 索引段 → 事件。事件 id 带段号和时间，切索引/换片不会串。 */
export function eventFromSegment(seg, i = 0) {
  const kind = String(seg?.kind || 'normal')
  const map = KIND_MAP[kind] || KIND_MAP.normal
  const t0 = round2(seg?.t0)
  const t1 = round2(seg?.t1)
  return {
    schema: EVENT_SCHEMA,
    id: `ev-${i}-${Math.round(t0 * 10)}`,
    type: map.type,
    kind,
    t0,
    t1,
    label: clean(seg?.label || '', 60),
    note: clean(seg?.note || '', 120),
    tags: map.tags.slice(),
    importance: map.importance,
    confidence: map.confidence,
    evidence: map.evidence,
    status: 'active',
    source: 't0',
    lowValue: false,
    danmaku: [],
    effect: null,
    t2At: 0,
  }
}

/** 把一份电影索引转成事件列表；连续同 kind 段会合并，避免把 15 个快切段拆成 15 个事件。 */
export function eventsFromIndex(index) {
  const segs = Array.isArray(index?.segments) ? index.segments : []
  const out = []
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]
    if (!s || !Number.isFinite(Number(s.t0)) || !Number.isFinite(Number(s.t1))) continue
    const ev = eventFromSegment(s, i)
    const prev = out[out.length - 1]
    if (prev && prev.kind === ev.kind && ev.t0 - prev.t1 <= 2.5) {
      prev.t1 = Math.max(prev.t1, ev.t1)
      prev.importance = Math.max(prev.importance, ev.importance)
      prev.confidence = Math.max(prev.confidence, ev.confidence)
      if (ev.label && !prev.label) prev.label = ev.label
      if (ev.note && !prev.note) prev.note = ev.note
      continue
    }
    out.push(ev)
  }
  return out
}

/** T0 本地信号 → 事件候选；全部是廉价算术，不调模型。 */
export function classifyT0Sample(sample = {}) {
  const luma = Number(sample.luma)
  const delta = Number(sample.delta)
  const darkRatio = Number(sample.darkRatio)
  const rms = Number(sample.rms)
  const cutRate = Number(sample.cutRate)
  const at = round2(sample.at)

  if (Number.isFinite(luma) && luma < 45 && (!Number.isFinite(darkRatio) || darkRatio > 0.35)) {
    return {
      ok: true, type: 'dark', tags: ['dark'], importance: 0.8, confidence: 0.66,
      at, evidence: `本地：平均亮度 ${Math.round(luma)}，暗比例 ${Number.isFinite(darkRatio) ? Math.round(darkRatio * 100) + '%' : '未知'}`,
    }
  }
  if (Number.isFinite(delta) && delta > 55) {
    return {
      ok: true, type: 'loud', tags: ['loud'], importance: 0.82, confidence: 0.7,
      at, evidence: `本地：帧差 ${Math.round(delta)}（画面剧变）`,
    }
  }
  if (Number.isFinite(rms) && rms > -18) {
    return {
      ok: true, type: 'loud', tags: ['loud'], importance: 0.8, confidence: 0.72,
      at, evidence: `本地：音量 ${Math.round(rms)} dB（突然很响）`,
    }
  }
  if (Number.isFinite(cutRate) && cutRate >= 0.35) {
    return {
      ok: true, type: 'action', tags: ['action'], importance: 0.55, confidence: 0.58,
      at, evidence: `本地：切点密度 ${round2(cutRate)}/秒`,
    }
  }
  return { ok: false, type: 'quiet', tags: [], importance: 0.05, confidence: 0.5, at, evidence: '' }
}

/**
 * 事件记忆：固定预算，不随片长无限增长。
 * - active：当前/近期事件（最多 maxActive 条）
 * - history：已完成事件压缩成一句话（最多 maxHistory 条）
 */
export function createEventMemory(opt = {}) {
  const maxActive = Math.max(1, Math.min(100, Number(opt.maxActive) || 20))
  const recentSec = Math.max(10, Math.min(1800, Number(opt.recentSec) || 180))
  const maxHistory = Math.max(1, Math.min(200, Number(opt.maxHistory) || 40))
  let events = []
  const history = []

  const reset = () => { events = []; history.length = 0 }

  const sort = () => { events.sort((a, b) => num(a.t0) - num(b.t0)) }

  /** 合并一批事件；同 id 覆盖，不同 id 追加。 */
  const ingest = (list = [], at = 0) => {
    for (const raw of Array.isArray(list) ? list : []) {
      if (!raw || !Number.isFinite(Number(raw.t0)) || !Number.isFinite(Number(raw.t1))) continue
      const ev = {
        schema: EVENT_SCHEMA,
        id: String(raw.id || `ev-${Math.round(num(raw.t0) * 10)}`),
        type: String(raw.type || 'scene'),
        kind: String(raw.kind || 'normal'),
        t0: round2(raw.t0),
        t1: round2(raw.t1),
        label: clean(raw.label || '', 60),
        note: clean(raw.note || '', 120),
        tags: Array.isArray(raw.tags) ? raw.tags.map((x) => clean(x, 20)).filter(Boolean).slice(0, 12) : [],
        importance: clamp01(raw.importance),
        confidence: clamp01(raw.confidence),
        evidence: clean(raw.evidence || '', 160),
        status: raw.status === 'completed' ? 'completed' : 'active',
        source: String(raw.source || 't0'),
        lowValue: Boolean(raw.lowValue),
        danmaku: Array.isArray(raw.danmaku) ? raw.danmaku.slice(0, 20) : [],
        effect: raw.effect && typeof raw.effect === 'object' ? { ...raw.effect } : null,
        t2At: num(raw.t2At, 0),
      }
      const i = events.findIndex((x) => x.id === ev.id)
      if (i >= 0) events[i] = { ...events[i], ...ev, danmaku: ev.danmaku.length ? ev.danmaku : events[i].danmaku }
      else events.push(ev)
    }
    sort()
    // 固定预算：只保留离 at 最近的 maxActive 条；更早的压缩进历史
    while (events.length > maxActive) {
      const old = events.shift()
      if (old) history.push({ t0: old.t0, t1: old.t1, type: old.type, label: old.label || old.type, confidence: old.confidence })
    }
    while (history.length > maxHistory) history.shift()
    return snapshot(at)
  }

  const mergeT2 = (id, patch = {}, at = 0) => {
    const i = events.findIndex((x) => x.id === String(id))
    if (i < 0) return null
    const ev = events[i]
    const tags = Array.isArray(patch.tags) ? patch.tags.map((x) => clean(x, 20)).filter(Boolean).slice(0, 12) : ev.tags
    events[i] = {
      ...ev,
      type: clean(patch.type || ev.type, 30),
      label: clean(patch.label || ev.label, 60),
      note: clean(patch.note || ev.note, 120),
      tags,
      importance: Number.isFinite(Number(patch.importance)) ? clamp01(patch.importance) : ev.importance,
      confidence: Number.isFinite(Number(patch.confidence)) ? clamp01(patch.confidence) : ev.confidence,
      evidence: clean(patch.evidence || ev.evidence, 160),
      lowValue: typeof patch.lowValue === 'boolean' ? patch.lowValue : ev.lowValue,
      danmaku: Array.isArray(patch.danmaku) ? patch.danmaku.slice(0, 20) : ev.danmaku,
      effect: patch.effect && typeof patch.effect === 'object' ? { ...patch.effect } : ev.effect,
      t2At: num(patch.t2At, ev.t2At || at),
      source: 't0+t2',
    }
    return events[i]
  }

  /** 画面有新的本地信号时，清掉“低价值”缓存，让下一次 T2 重新看。 */
  const clearLowValue = () => {
    let n = 0
    for (const ev of events) {
      if (ev.lowValue) {
        ev.lowValue = false
        ev.t2At = 0
        n++
      }
    }
    return n
  }

  const at = (t) => {
    const x = num(t, 0)
    const current = events.find((e) => x >= e.t0 && x <= e.t1) || null
    const recent = events.filter((e) => e.t1 < x && x - e.t1 <= recentSec).slice(-5)
    const next = events.find((e) => e.t0 > x) || null
    return { current, recent, next, at: round2(x) }
  }

  const all = () => events.slice()
  const historyList = () => history.slice()
  const snapshot = (t = 0) => {
    const a = at(t)
    return {
      schema: SMART_SCHEMA,
      at: round2(t),
      active: events.length,
      history: history.length,
      current: a.current ? { ...a.current } : null,
      recent: a.recent.map((e) => ({ ...e })),
      next: a.next ? { ...a.next } : null,
      events: events.map((e) => ({ ...e })),
      historyItems: historyList(),
    }
  }

  return { reset, ingest, mergeT2, clearLowValue, at, all, history: historyList, snapshot }
}

/** 一句弹幕的阅读时长（毫秒）——动态说话时机的核心。 */
export function readingMs(text) {
  const n = String(text || '').replace(/\s+/g, '').length
  return Math.max(1200, Math.min(9000, n * 220))
}

/**
 * 下一句最早可以说的时间（毫秒时间戳）。
 * 规则：上一句阅读时长 + 事件冷却；高能事件可缩短冷却，安静段拉长。
 */
export function nextSpeakAt(opt = {}) {
  const at = num(opt.at, 0)
  const lastText = String(opt.lastText || '')
  const event = opt.event || null
  const lastAt = num(opt.lastAt, 0)
  /* baseGapSec 是“最低冷却”，不参与和阅读时长比大小：
   * 否则 20 秒下限会把“长句多等”完全吃掉。这里把它夹到 3~8 秒。 */
  const baseGap = Math.max(3, Math.min(8, num(opt.baseGapSec, 8))) * 1000
  const type = String(event?.type || '')
  const eventGap = type === 'quiet' ? 30_000
    : type === 'action' ? 6_000
      : type === 'dark' ? 5_000
        : type === 'loud' ? 3_000
          : 8_000
  const read = readingMs(lastText)
  /* 冷却 + 阅读时长相加：这样“上一句越长，下一句等越久”才真的生效。 */
  return Math.max(at, lastAt + Math.max(baseGap, eventGap) + read)
}

/** 防剧透词：不绝对，但能拦住模型最容易犯的“后面/结局/原来”。 */
const SPOILER_WORDS = /(后面|接下来|最后|结局|结尾|原来|其实.*(?:死|是|凶手)|剧透|剧终|下一集|下一幕|之后会)/

export function spoilerSafe(text) {
  const t = String(text || '')
  if (!t.trim()) return false
  if (SPOILER_WORDS.test(t)) return false
  return true
}

const FUTURE_EVENT_PENALTY = (cand, at) => {
  const from = Number(cand?.visibleFrom)
  if (Number.isFinite(from) && from > at + 0.8) return -1.5
  const to = Number(cand?.visibleTo)
  if (Number.isFinite(to) && to < at - 0.3) return -1.5
  return 0
}

/**
 * ComVi 式候选打分。候选：
 * { text, form, eventId, visibleFrom, visibleTo, relevance?, eventType? }
 * context：{ at, currentEvent, recentEvents, shownTexts, taste }
 */
export function scoreDanmaku(candidate, context = {}) {
  const text = clean(candidate?.text || '', 60)
  if (!text || (context.antiSpoiler !== false && !spoilerSafe(text))) return -Infinity
  const at = num(context.at, 0)
  const future = FUTURE_EVENT_PENALTY(candidate, at)
  if (future < 0) return future
  let score = 0.5
  const ev = context.currentEvent || null
  if (ev && candidate.eventId && candidate.eventId === ev.id) score += 0.25
  if (ev && candidate.eventType && candidate.eventType === ev.type) score += 0.08
  if (candidate.relevance && Number.isFinite(Number(candidate.relevance))) score += clamp01(candidate.relevance) * 0.15
  const len = text.replace(/\s+/g, '').length
  if (len >= 2 && len <= 18) score += 0.1
  else if (len > 36) score -= 0.15
  const shown = Array.isArray(context.shownTexts) ? context.shownTexts : []
  if (shown.some((x) => String(x?.text || x) === text)) return -Infinity
  if (ev && ev.type === 'quiet') score -= 0.25
  if (ev && ev.type === 'dark' && /恐怖|不敢|护体|高能|黑/.test(text)) score += 0.12
  return score
}

/** 从候选里选出最多 limit 条；同文本去重，按分数降序。 */
export function selectDanmaku(candidates = [], context = {}, limit = 1) {
  const seen = new Set()
  return (Array.isArray(candidates) ? candidates : [])
    .map((c) => ({ ...c, score: scoreDanmaku(c, context) }))
    .filter((c) => Number.isFinite(c.score) && c.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      const k = String(c.text || '')
      if (!k || seen.has(k)) return false
      seen.add(k)
      return true
    })
    .slice(0, Math.max(0, Number(limit) || 1))
}

/** 事件的重要度/类型 → 弹幕形式。用户设置可覆盖（mix 用默认混合）。 */
export function formForEvent(event, setting = 'mix') {
  const s = String(setting || 'mix')
  if (['scroll', 'top', 'bottom', 'pop'].includes(s)) return s
  const type = String(event?.type || '')
  if (type === 'dark' || type === 'loud') return 'pop'
  if (type === 'action') return 'scroll'
  if (type === 'quiet') return 'bottom'
  return 'scroll'
}

/** 事件是否值得触发弹幕护体。 */
export function isShieldEvent(event, opt = {}) {
  if (!opt.shieldOn) return false
  const type = String(event?.type || '')
  const tags = Array.isArray(event?.tags) ? event.tags : []
  const horror = type === 'dark' || type === 'loud' || tags.includes('horror') || tags.includes('blood')
  return horror && num(event?.importance, 0) >= Math.max(0, Math.min(1, num(opt.minImportance, 0.55)))
}

/**
 * 单帧基线 vs 三帧/事件链的离线对比。
 * 输入为同一批样本的期望标签、单帧预测、智能预测；输出 precision/recall/F1。
 * 这是“游戏模式单帧基线”的可计算对照，不依赖真模型。
 */
export function compareTagPredictions(expected = [], baseline = [], smart = []) {
  const set = (a) => new Set((Array.isArray(a) ? a : []).map((x) => String(x)))
  const exp = set(expected)
  const calc = (pred) => {
    const p = set(pred)
    let hit = 0
    for (const x of p) if (exp.has(x)) hit++
    const precision = p.size ? hit / p.size : (exp.size ? 0 : 1)
    const recall = exp.size ? hit / exp.size : 1
    const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0
    return { precision: round2(precision), recall: round2(recall), f1: round2(f1), predicted: [...p] }
  }
  const b = calc(baseline)
  const s = calc(smart)
  return { expected: [...exp], baseline: b, smart: s, liftF1: round2(s.f1 - b.f1) }
}

/** 把模型输出的候选弹幕规范成可编排结构（纯函数，供 T2 解析后用）。 */
export function normalizeDanmakuList(list, event = null, at = 0, opt = {}) {
  const out = []
  const t0 = num(event?.t0, at)
  const t1 = num(event?.t1, at + 5)
  for (const raw of Array.isArray(list) ? list : []) {
    const x = typeof raw === 'string' ? { text: raw } : (raw && typeof raw === 'object' ? raw : null)
    if (!x) continue
    const text = clean(x.text || x.line || '', 60)
    if (!text || (opt.antiSpoiler !== false && !spoilerSafe(text))) continue
    const form = ['scroll', 'top', 'bottom', 'pop'].includes(String(x.form || '')) ? String(x.form) : 'scroll'
    const off = Math.max(0, Math.min(8, num(x.tOffset ?? x.offsetSec, 0)))
    out.push({
      text,
      form,
      eventId: String(event?.id || ''),
      eventType: String(event?.type || ''),
      visibleFrom: round2(Math.max(t0, at + off)),
      visibleTo: round2(Math.min(t1 + 1, at + off + 15)),
      relevance: clamp01(x.relevance),
    })
  }
  return out.slice(0, 20)
}
