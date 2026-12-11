// lib/pet-movie-voice-worker.mjs —— 小鱼化 worker（有界并发 / 按截止时间 / 不堵队）
// ============================================================================
// 2026-11-26 改造：
//   旧 createVoiceRewriter 是单 inFlight + 固定 28 条一批 + 同一批失败重试 6 次。
//   真机实测会头部阻塞：39 次调用只处理到最前面的约 170 条，后面 332 条
//   虽然被 peekRange 看见，却永远没被真正请求（pending 虚高）。
//
// 这个 worker 的硬规矩：
//   ① 只登记“真正进入队列”的句子，不再把 peek 的 80 条全部算成 seen；
//   ② 2 路并发，每批最多 48 条，先处理 attempts 少的（不让坏句子堵住后面）；
//   ③ 只处理当前播放头附近（默认 45 秒内）的句子，未来太远的留在原流里；
//   ④ 单条最多试 3 次；失败/复读/没味道都记原因；
//   ⑤ 对外保持 request/textFor/info/forget/stateOf 与旧模块兼容。
// ============================================================================

import {
  anchorTokensOf,
  buildVoiceQuestion,
  buildVoiceSystem,
  hasVoiceFlavor,
  keepsAnchor,
  parseVoiceReply,
  tooCloseToOriginal,
  voicePersona,
} from './pet-movie-voice.mjs?v=6'

const MAX_BATCH = 8
const MAX_ATTEMPTS = 3
/* 2026-11-26：队列要能吃下「8 路并发 × 8 条/批 × 数轮」的量。
 * 旧值 240 看着够，但配 HORIZON 45 秒的实际供给常常溢出 ⇒ 后面的句子被裁掉，
 * 真机表现就是并发吃不满、密度上不去。 */
const MAX_QUEUE = 600
const MAX_INFLIGHT = 8
const HORIZON_SEC = 45

export function createVoiceWorker(deps = {}) {
  const log = (m) => { try { deps.log?.(`[movie-voice] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const store = new Map()

  const stateOf = (id) => {
    const k = String(id || '')
    if (!store.has(k)) {
      store.set(k, {
        done: new Set(), dropped: new Set(), attempts: new Map(),
        queue: [], queued: new Set(), seen: new Set(), map: new Map(),
        calls: 0, ok: 0, failed: 0, retried: 0, rawCopies: 0, flat: 0,
        lastError: '', inFlight: 0, lastReqAt: 0, latencyMs: 0, atSec: 0,
      })
    }
    return store.get(k)
  }

  const bumpAttempt = (st, index) => {
    const n = Number(st.attempts.get(index) || 0) + 1
    st.attempts.set(index, n)
    if (n >= MAX_ATTEMPTS) {
      st.dropped.add(index)
      st.queued.delete(index)
      st.queue = st.queue.filter((x) => x.index !== index)
      return false
    }
    return true
  }

  const requeue = (st, item) => {
    if (st.done.has(item.index) || st.dropped.has(item.index)) return
    if (!bumpAttempt(st, item.index)) return
    if (st.queued.has(item.index)) return
    st.queued.add(item.index)
    st.queue.push({ ...item, attempts: Number(st.attempts.get(item.index) || 0) })
    /* 只为当前尚在窗口内的句子排队；未来很远的句子交回 stream，下一拍再取。 */
    const at = Number(st.atSec) || 0
    if (st.queue.length > MAX_QUEUE) {
      st.queue.sort((a, b) => Number(a.t) - Number(b.t))
      const removed = st.queue.splice(0, st.queue.length - MAX_QUEUE)
      for (const x of removed) st.queued.delete(x.index)
    } else if (at > 0) {
      const stale = st.queue.filter((x) => Number(x.t) < at - 8)
      if (stale.length) {
        st.queue = st.queue.filter((x) => Number(x.t) >= at - 8)
        for (const x of stale) st.queued.delete(x.index)
      }
    }
  }

  const pickBatch = (st) => {
    const at = Number(st.atSec) || 0
    /* 🔴🔴 2026-11-27 真机根因（pending 积压 53 条、no-voice-text 刷屏 128 次、密度 0.27）：
     *   旧版窗口划分是
     *     nearNow: at-3 → at+12
     *     far    : at+12 → at+45
     *   —— **at-3 之前的句子两边都不在**！它们既不会被挑去改写，
     *   也不会被丢掉，就一直在队列里占位（实测 pending=53 常年不降）。
     *   而弹幕本来就滞后（peekRange 从 at-3 取），播放头一动这些句子
     *   立刻落到 at-3 之前 ⇒ 刚入队就变成"永远选不到的僵尸"。
     *   ⇒ 现在：① 超过 LATE_TOLERANCE 还没改的句子**直接丢**（它已经错过画面了，
     *            再改出来也不能用 —— 拿 3 秒前的画面说现在的词就是"对不上"）；
     *          ② near 窗口向前放到 at-8（和入队规则同一口径），
     *            让还来得及的句子一定能被选中。 */
    const LATE_TOLERANCE = 8
    const late = []
    let pool = st.queue.filter((x) => {
      if (st.done.has(x.index) || st.dropped.has(x.index)) return false
      if (at > 0 && Number(x.t) < at - LATE_TOLERANCE) { late.push(x.index); return false }
      return true
    })
    if (late.length) {
      for (const idx of late) {
        st.dropped.add(idx)
        st.queued.delete(idx)
      }
      st.queue = st.queue.filter((x) => !st.dropped.has(x.index))
      st.droppedLate = Number(st.droppedLate || 0) + late.length
    }
    if (!pool.length) return []
    /* 🔴 2026-11-26 密度根因（真机实测 1.8 条/秒 vs 目标 3–4）：
     *   旧排序是「先 attempts，再时间」，于是一批 8 条可能全落在未来 40 秒，
     *   而**眼前这几秒**需要的句子排在后面 —— 播放头到了还没改好，
     *   表现就是 no-voice-text 刷屏（实测 1019 次）、密度上不去。
     *   现在分两档：
     *     ① 眼前窗口（at-8 → at+12）优先，按离播放头远近排；
     *     ② 更远的（到 HORIZON）才按 attempts / 时间排。
     *   attempts 仍然只在同档内起作用，不会让坏句子堵死整条队列。
     * ⚠️ 窗口不能太窄：11 秒里真实可用弹幕可能只有 20 条，8 路并发两轮就吃空，
     *   后面就只能空转等新句子 —— 所以窗口给到 12 秒，且不足时用远档补齐。 */
    const NEAR_AHEAD = 12
    const nearNow = at > 0
      ? pool.filter((x) => Number(x.t) >= at - LATE_TOLERANCE && Number(x.t) <= at + NEAR_AHEAD)
      : []
    const far = at > 0
      ? pool.filter((x) => Number(x.t) > at + NEAR_AHEAD && Number(x.t) <= at + HORIZON_SEC)
      : pool
    let batch = []
    if (nearNow.length) {
      nearNow.sort((a, b) => (Number(a.t) - Number(b.t))
        || (Number(a.attempts || 0) - Number(b.attempts || 0)))
      batch = nearNow.slice(0, MAX_BATCH)
    }
    if (batch.length < MAX_BATCH) {
      far.sort((a, b) => (Number(a.attempts || 0) - Number(b.attempts || 0))
        || (Number(a.t) - Number(b.t)))
      const need = MAX_BATCH - batch.length
      const taken = new Set(batch.map((x) => x.index))
      for (const x of far) {
        if (batch.length >= MAX_BATCH) break
        if (taken.has(x.index)) continue
        batch.push(x)
      }
    }
    /* 队列里没有眼前窗口的句子时，退回全池按时间取（避免整段饿死）。 */
    if (!batch.length) {
      pool.sort((a, b) => (Number(a.t) - Number(b.t))
        || (Number(a.attempts || 0) - Number(b.attempts || 0)))
      batch = pool.slice(0, MAX_BATCH)
    }
    const picked = new Set(batch.map((x) => x.index))
    st.queue = st.queue.filter((x) => !picked.has(x.index))
    for (const x of batch) st.queued.delete(x.index)
    return batch
  }

  const runBatch = (id, st, batch) => {
    if (!batch.length) return
    st.lastBatch = batch.slice(0, 8).map((x) => ({ index: x.index, t: Number(x.t) || 0 }))
    st.lastBatchAt = now()
    const persona = deps.persona?.() || {}
    const question = buildVoiceQuestion(batch, {
      name: voicePersona(persona).name,
      workTitle: st.workTitle || '',
      recentLines: st.recentLines || [],
    })
    const system = buildVoiceSystem(persona)
    const baseAsk = {
      llm: st.llm,
      route: st.route,
      text: question,
      history: [],
      maxTokens: Math.max(2000, Math.min(6000, batch.length * 160)),
      system,
      reasoningEffort: 'low',
    }
    st.inFlight += 1
    st.calls += 1
    st.lastReqAt = now()
    const reqAt = now()
    Promise.resolve()
      .then(async () => {
        let r = await st.askModel(baseAsk)
        if (!String(r?.say || '').trim()) {
          st.retried = Number(st.retried || 0) + 1
          r = await st.askModel({
            ...baseAsk,
            maxTokens: Math.min(5000, Number(baseAsk.maxTokens) * 2),
            system: `${system}\n只输出 JSON，不要思考、不要解释。`,
            reasoningEffort: 'low',
          })
        }
        return r
      })
      .then((r) => {
        st.lastRaw = String(r?.say || '').slice(0, 1200)
        const parsed = parseVoiceReply(r?.say || '')
        if (!parsed.ok) {
          st.failed += 1
          st.lastError = parsed.error
          for (const x of batch) requeue(st, x)
          return
        }
        let kept = 0
        const returned = new Set()
        for (const x of parsed.lines) {
          /* 模型有时不照抄我们给的高位 index，而是从 0 开始编号。
           * 只要 0..batch.length-1 能对上，就按“第几条”映射；不能因此丢掉整批。 */
          let source = batch.find((f) => f.index === x.i)
          if (!source) {
            const ordinal = Number(x.i)
            if (Number.isInteger(ordinal) && ordinal >= 0 && ordinal < batch.length) source = batch[ordinal]
          }
          if (!source) continue
          returned.add(source.index)
          if (!keepsAnchor(source.text, x.text)) { st.failed += 1; bumpAttempt(st, source.index); continue }
          if (tooCloseToOriginal(source.text, x.text)) {
            st.failed += 1; st.rawCopies += 1; bumpAttempt(st, source.index); continue
          }
          if (!hasVoiceFlavor(x.text)) { st.failed += 1; st.flat += 1; bumpAttempt(st, source.index); continue }
          st.map.set(source.index, x.text)
          st.done.add(source.index)
          st.queued.delete(source.index)
          kept += 1
        }
        for (const x of batch) {
          if (!returned.has(x.index) && !st.done.has(x.index)) requeue(st, x)
        }
        st.ok += kept
        if (kept) st.lastError = ''
        else st.lastError = '这一批没有一句像小鱼的话（复读/没味道/没保住具体东西，已全丢）'
      })
      .catch((e) => {
        st.failed += 1
        st.lastError = String(e?.message || e).slice(0, 160)
        for (const x of batch) requeue(st, x)
      })
      .finally(() => {
        const ms = Math.max(0, now() - reqAt)
        st.latencyMs = st.latencyMs > 0 ? Math.round(st.latencyMs * 0.7 + ms * 0.3) : ms
        st.inFlight = Math.max(0, Number(st.inFlight || 0) - 1)
        pump(id, st)
      })
  }

  const pump = (id, st) => {
    while (st.inFlight < MAX_INFLIGHT) {
      const batch = pickBatch(st)
      if (!batch.length) return
      runBatch(id, st, batch)
    }
  }

  /** 请求改写；只把真正进入队列的句子记成 pending。 */
  const request = (opt = {}) => {
    const id = String(opt.id || '')
    const items = Array.isArray(opt.items)
      ? opt.items.filter((x) => Number.isInteger(x.index) && Number.isFinite(Number(x.t)))
      : []
    if (!id || !items.length || typeof opt.askModel !== 'function') return false
    const st = stateOf(id)
    if (Number(opt.atSec) >= 0) st.atSec = Number(opt.atSec)
    st.llm = opt.llm
    st.route = opt.route
    st.askModel = opt.askModel
    st.workTitle = String(opt.workTitle || st.workTitle || '')
    st.recentLines = Array.isArray(opt.recentLines) ? opt.recentLines.slice(-10) : (st.recentLines || [])
    const at = Number(st.atSec) || 0
    for (const x of items) {
      const idx = Number(x.index)
      if (!Number.isInteger(idx)) continue
      if (st.done.has(idx) || st.dropped.has(idx) || st.queued.has(idx)) continue
      /* 太远的不登记，留给下一次 peekRange；避免 seen 虚高和内存积压。 */
      if (at > 0 && Number(x.t) < at - 8) continue
      if (at > 0 && Number(x.t) > at + HORIZON_SEC + 15) continue
      st.seen.add(idx)
      st.queued.add(idx)
      st.queue.push({ index: idx, t: Number(x.t), text: String(x.text || ''), attempts: Number(st.attempts.get(idx) || 0) })
    }
    if (!st.queue.length) return false
    pump(id, st)
    return true
  }

  const textFor = (id, index) => {
    const st = store.get(String(id || ''))
    return st ? (st.map.get(Number(index)) || '') : ''
  }

  const info = (id) => {
    const st = store.get(String(id || ''))
    if (!st) {
      return {
        calls: 0, ok: 0, failed: 0, rewritten: 0, retried: 0, rawCopies: 0, flat: 0,
        inFlight: false, pending: 0, dropped: 0, seen: 0, lastError: '', latencyMs: 0,
      }
    }
    return {
      calls: st.calls,
      ok: st.ok,
      failed: st.failed,
      rewritten: st.map.size,
      retried: st.retried || 0,
      rawCopies: st.rawCopies || 0,
      flat: st.flat || 0,
      inFlight: st.inFlight > 0,
      latencyMs: Number(st.latencyMs) || 0,
      pending: st.queue.length,
      dropped: st.dropped.size,
      /* 因为"已经错过画面"被丢掉的条数（不是模型失败，是来不及了）。 */
      droppedLate: Number(st.droppedLate || 0),
      /* 排障用：队列里最老/最新的句子时间，以及当前 atSec。
       * 判断"队列有货却不干活"到底是 atSec 没更新，还是全过期了。 */
      queueHeadT: st.queue.length ? Number(st.queue[0].t) || 0 : 0,
      queueTailT: st.queue.length ? Number(st.queue[st.queue.length - 1].t) || 0 : 0,
      queueMinT: st.queue.length ? Math.min(...st.queue.map((x) => Number(x.t) || 0)) : 0,
      queueMaxT: st.queue.length ? Math.max(...st.queue.map((x) => Number(x.t) || 0)) : 0,
      atSec: Number(st.atSec) || 0,
      inFlightCount: Number(st.inFlight || 0),
      seen: st.seen.size,
      lastError: st.lastError,
      lastRaw: st.lastRaw || '',
      atSec: Number(st.atSec) || 0,
      lastBatch: st.lastBatch || [],
      lastBatchAt: Number(st.lastBatchAt) || 0,
    }
  }

  const forget = (id) => { store.delete(String(id || '')) }

  return { request, textFor, info, forget, stateOf }
}
