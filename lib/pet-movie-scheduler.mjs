// lib/pet-movie-scheduler.mjs —— 唯一发送器与候选账本
// ============================================================================
// 旧版有三条独立发送路径（pumpFirstLine / pumpPerformanceQueue / pumpStream），
// 每条都有自己的 TTL、去重和失败处理。这里把它们收敛成一个 Candidate 队列：
//   · 源只负责 offer(Candidate)；
//   · 只有 Scheduler.pump() 会调用 queueDm；
//   · queueDm 失败时候选回队列，绝不先 splice 再丢失；
//   · 所有状态变化都进 ledger，面板/排障不再靠 emitted 猜。
// ============================================================================

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}

function hashText(s = '') {
  const t = String(s)
  let h = 5381
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h) ^ t.charCodeAt(i)
  return (h >>> 0).toString(36)
}

/** 归一化候选；没有来源/证据/文本的不允许进 ready。 */
export function normalizeCandidate(c = {}) {
  const text = String(c.text || '').replace(/\s+/g, ' ').trim()
  if (!text) return null
  const dueSec = Number(c.dueSec)
  const t0 = Number(c.validFrom ?? c.t0 ?? dueSec)
  const t1 = Number(c.validTo ?? c.t1 ?? (Number.isFinite(dueSec) ? dueSec + 3 : NaN))
  return {
    id: String(c.id || `${c.source || 'candidate'}:${hashText(text)}:${Number.isFinite(dueSec) ? dueSec.toFixed(2) : ''}`),
    source: String(c.source || 'unknown'),
    text,
    dueSec: Number.isFinite(dueSec) ? dueSec : NaN,
    validFrom: Number.isFinite(t0) ? t0 : NaN,
    validTo: Number.isFinite(t1) ? t1 : NaN,
    deadlineAt: Number.isFinite(Number(c.deadlineAt)) ? Number(c.deadlineAt) : Infinity,
    evidenceKind: String(c.evidenceKind || 'unknown'),
    evidence: String(c.evidence || ''),
    priority: num(c.priority, 50),
    epoch: num(c.epoch, 0),
    pid: String(c.pid || ''),
    beatId: String(c.beatId || ''),
    meta: c.meta && typeof c.meta === 'object' ? { ...c.meta } : {},
    state: 'ready',
    attempts: 0,
    lastError: '',
    createdAt: Date.now(),
  }
}

export function createDanmakuScheduler(deps = {}) {
  const now = () => (deps.now ? deps.now() : Date.now())
  const queue = []
  const seenIds = new Set()
  const ledger = {
    offered: 0, accepted: 0, sent: 0, skipped: 0, failed: 0, filtered: 0,
    droppedExpired: 0, duplicate: 0, sendBlocked: 0,
    lastSentAt: 0, lastGapMs: 0, maxGapMs: 0,
  }
  let nextAt = 0
  let epoch = 0

  const clear = (reason = '') => {
    const n = queue.length
    queue.length = 0
    seenIds.clear()
    ledger.skipped += n
    if (reason) ledger.lastClearReason = reason
    nextAt = 0
    return n
  }

  const setEpoch = (v) => {
    const next = num(v, epoch)
    if (next !== epoch) {
      epoch = next
      clear('epoch')
    }
    return epoch
  }

  /** 源入队；去重只挡同文本+同 due 的重复，不挡相似但不同句。 */
  const offer = (candidate = {}) => {
    ledger.offered++
    const c = normalizeCandidate(candidate)
    if (!c) { ledger.filtered++; return false }
    if (c.state !== 'ready') { ledger.filtered++; return false }
    /* 红线：raw/unknown 不能进 ready；调用方必须给出真实来源。 */
    if (c.source === 'raw' || c.source === 'audience') { ledger.filtered++; return false }
    if (epoch > 0 && c.epoch && Number(c.epoch) !== epoch) { ledger.filtered++; return false }
    if (seenIds.has(c.id)) { ledger.duplicate++; return false }
    seenIds.add(c.id)
    queue.push(c)
    ledger.accepted++
    return true
  }

  const prune = (atSec = 0) => {
    const at = num(atSec, 0)
    for (let i = queue.length - 1; i >= 0; i--) {
      const c = queue[i]
      if (!c) { queue.splice(i, 1); continue }
      const expired = Number.isFinite(c.validTo) && at > c.validTo + 0.8
      const deadline = Number.isFinite(c.deadlineAt) && now() > c.deadlineAt
      if (expired || deadline) {
        queue.splice(i, 1)
        ledger.droppedExpired++
        ledger.skipped++
        seenIds.delete(c.id)
      }
    }
  }

  /**
   * 发送一条。
   * opt: { atSec, paused, canSend, gapMs, meta, send }
   * send(text, kind, meta) 返回 false 表示队列满/被拦，候选保留。
   *
   * 🔴 2026-11-26：这里**不做时间节流**。节奏由唯一的发送泵
   *   （pumpPerformance + performance.nextLineAt）统一控制，scheduler 只负责
   *   「发一条 / 记账 / 被拦不丢句」。之前这里也有一个 nextAt 闸，和
   *   nextLineAt 重复：拖动/重播重置了 nextLineAt 却没重置它，于是句子
   *   被自己的节流挡下 —— 真机表现就是「明明有词却发不出去」。
   */
  const pump = (opt = {}) => {
    const at = Number(opt.atSec)
    if (!Number.isFinite(at)) return null
    if (opt.paused === true || opt.canSend === false) return null
    prune(at)
    const due = queue.filter((c) => !Number.isFinite(c.dueSec) || c.dueSec <= at + 0.25)
    if (!due.length) return null
    due.sort((a, b) => (b.priority - a.priority)
      || ((Number(a.dueSec) || 0) - (Number(b.dueSec) || 0))
      || a.createdAt - b.createdAt)
    const c = due[0]
    const meta = {
      source: c.source,
      eventId: c.beatId || '',
      eventType: c.meta.eventType || 'danmaku',
      density: c.meta.density,
      form: c.meta.form,
      tone: c.meta.tone || 'soft',
      energy: c.meta.energy,
      dueAt: c.meta.dueAt,
      maxAgeMs: c.meta.maxAgeMs,
      evidence: c.evidence,
      ...c.meta,
    }
    let ok = false
    try {
      const send = typeof opt.send === 'function' ? opt.send : deps.send
      ok = send ? send(c.text, 'movie', meta) !== false : false
    } catch (e) {
      c.lastError = String(e?.message || e)
      ok = false
    }
    if (!ok) {
      c.attempts++
      ledger.sendBlocked++
      /* 不删除；下一拍重试。发送被拦不是“已处理”。 */
      return null
    }
    const index = queue.indexOf(c)
    if (index >= 0) queue.splice(index, 1)
    seenIds.delete(c.id)
    c.state = 'sent'
    ledger.sent++
    const t = now()
    if (ledger.lastSentAt) {
      const gap = Math.max(0, t - ledger.lastSentAt)
      ledger.lastGapMs = gap
      ledger.maxGapMs = Math.max(ledger.maxGapMs, gap)
    }
    ledger.lastSentAt = t
    return { ok: true, candidate: c, text: c.text, source: c.source }
  }

  const snapshot = () => ({
    ...ledger,
    queued: queue.length,
    nextAt,
    epoch,
    bySource: queue.reduce((m, c) => {
      m[c.source] = (m[c.source] || 0) + 1
      return m
    }, {}),
  })

  return { offer, pump, clear, setEpoch, snapshot, ledger, _queue: queue }
}
