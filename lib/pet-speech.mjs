// lib/pet-speech.mjs —— 重要信息“语音播完才滚下一条”的宿主侧队列
// ============================================================================
// 为什么放在宿主，而不是页面内存：
//   全屏弹幕在 PetHost 的隐藏 DanmakuWv 里（danmaku.html），语音在桌宠主窗口
//   （pet.js）——两个 WebView 不共享 JS 内存，必须由宿主做唯一的队列/ack。
//
// 协议（最小闭环）：
//   1. pet.js 轮询 next() 拿一条 pending
//   2. pet.js 先合成、再串行播放 segments
//   3. 最后一段 onended 后 POST ack(id)
//   4. 宿主把这条的弹幕放进 dmQueue，danmaku.html 只在下一条之后才看到它
//
// 没开语音也不会“假播报”：页面按字数估一个阅读时间再 ack，弹幕仍按节奏滚。
// ============================================================================

/* ⭐ 2026-11-20 主人：「还有白饭？应该是大白饭！算力跟token也应该换成是白饭。
 *   请你查下原因修复下，确保别的人格也没这个问题。」
 *   ⇒ 语音队列（唯一入口）做一次归一：白饭 / 算力 / token 一律说成「大白饭」。
 *   以前只有气泡出口带归一，游戏/电影的语音是漏的 ⇒ 模型临场说「本鱼要token」
 *   会原样念出来。 */
import { fishMoneyTalk } from './pet-text.mjs?v=5'

const DEFAULT_LEASE_MS = 60_000
const DEFAULT_DEDUPE_MS = 15_000
const MAX_RELEASED = 200

const clean = (v, n = 160) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
/* 气泡/弹幕的展示文本：保留换行（攻略弹幕靠它折成两行，避免被屏幕左右裁掉）。
 * 语音 segments 仍走 clean（TTS 不需要换行）。 */
const cleanDisplay = (v, n = 300) => String(v ?? '')
  .replace(/[^\S\r\n]+/g, ' ').replace(/\r\n?/g, '\n').trim().slice(0, n)

function normalizeSegments(segments, fallbackText) {
  const list = Array.isArray(segments) ? segments : []
  const out = list
    .map((s) => ({
      role: s && (s.role === 'system' || s.role === 'partner') ? s.role : 'main',
      text: clean(s && s.text, 300),
    }))
    .filter((s) => s.text)
  if (!out.length && fallbackText) out.push({ role: 'main', text: clean(fallbackText, 300) })
  return out
}

/**
 * @param {{now?:Function, leaseMs?:number, dedupeMs?:number}} [opts]
 */
export function createSpeechQueue(opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const leaseMs = Number(opts.leaseMs) > 0 ? Number(opts.leaseMs) : DEFAULT_LEASE_MS
  const dedupeMs = Number(opts.dedupeMs) >= 0 ? Number(opts.dedupeMs) : DEFAULT_DEDUPE_MS

  let nextId = 1
  let nextDmSeq = 1
  const pending = []
  const dmQueue = []
  const lastSigAt = new Map()
  let last = null

  const sigOf = (item) => `${item.kind || ''}\u0000${item.text || ''}`

  /* ⭐⭐ 2026-11-16 实机反馈「气泡语音是几分钟之前的」根治。
   *   队列原来**完全没有年龄上限**：页面被语音/气泡/直播守卫压住时，
   *   旧条目在 pending 里静静躺着，几分钟后照样被取出来合成、冒泡、念出来。
   *   ⇒ 只对**声明了 meta.maxAgeMs 的条目**判龄（游戏 gameInfo/gameGuide 都带，
   *     相声拍/聊天/日常气泡不带 ⇒ 语义完全不变）。
   *   ⚠️ 语音侧的 important **不豁免**：弹幕可以补一条旧的，出声不行 ——
   *     宁可这一句不说，也不要说三分钟前的画面。
   *   倍数：弹幕是 5 秒一轮，语音合成+念完本来就慢，放宽到 3 倍、上下夹 [10s, 20s]。
   * 🔴 2026-11-16 二次实测：`maxAgeMs=5000` 的 important 条目带 `holdMs=3720`，
   *   页面每条要占 3.7~7.7 秒（没开语音也按字数等），而供给端每 4 秒进 6~8 条
   *   ⇒ 队列稳定积压 14 条、最旧 19 秒。15 秒的年龄闸一直在杀刚进来的条目，
   *   反而让"能念的"变少、队列看着乱。
   *   ⇒ 队列**深度**也要管：语音队列超过 6 条就直接丢最旧的普通条目
   *     （important 保留，因为那是主人真该听的那一句）。
   *     6 条 × ~4 秒 ≈ 24 秒的说话量，够覆盖一次合成抖动，又不会攒成旧闻。 */
  const VOICE_AGE_MIN_MS = 10_000
  const VOICE_AGE_MAX_MS = 20_000
  const VOICE_MAX_PENDING = 6
  const voiceAgeLimitOf = (it) => {
    const raw = Number(it && it.meta && it.meta.maxAgeMs)
    if (!Number.isFinite(raw) || raw <= 0) return 0
    return Math.min(VOICE_AGE_MAX_MS, Math.max(VOICE_AGE_MIN_MS, raw * 3))
  }
  /** 丢掉所有「已超龄的待播条目」+ 把队列压到 VOICE_MAX_PENDING，返回丢了几条。 */
  const dropExpired = () => {
    const t = now()
    let dropped = 0
    for (let i = pending.length - 1; i >= 0; i--) {
      const it = pending[i]
      /* 正在播的不动（页面可能马上就 ack）；只在 queued 上判龄。 */
      if (!it || it.status !== 'queued') continue
      const limit = voiceAgeLimitOf(it)
      if (!limit) continue
      if (t - Number(it.createdAt || 0) > limit) { pending.splice(i, 1); dropped++ }
    }
    /* 深度闸：超了就先丢最旧的**非 important、非相声拍**条目。
     * ⚠️ 相声拍必须保住 —— B37 定过规矩：段子被挤压会缺词，宁可丢别的。
     *    重要句也留着（那是主人该听的那一句）。 */
    let queued = pending.filter((x) => x && x.status === 'queued')
    while (queued.length > VOICE_MAX_PENDING) {
      const idx = pending.findIndex((x) => x && x.status === 'queued'
        && x.kind !== 'crosstalk' && !(x.meta && x.meta.important))
      if (idx < 0) break
      pending.splice(idx, 1)
      dropped++
      queued = pending.filter((x) => x && x.status === 'queued')
    }
    return dropped
  }

  /**
   * @param {{kind?:string,text:string,segments?:Array<{role?:string,text:string}>,
   *          priority?:number,meta?:object}} input
   * @returns {{ok:boolean,id?:number,duplicate?:boolean,error?:string}}
   */
  const enqueue = (input = {}) => {
    /* ⭐ 2026-11-20：口粮统一说「大白饭」（见文件头的说明）。 */
    const text = cleanDisplay(fishMoneyTalk(input.text), 300)
    if (!text) return { ok: false, error: '空文本' }
    const sig = sigOf({ kind: input.kind, text })
    const lastAt = Number(lastSigAt.get(sig) || 0)
    if (dedupeMs > 0 && lastAt > 0 && now() - lastAt < dedupeMs) return { ok: true, duplicate: true }
    lastSigAt.set(sig, now())
    /* 只保留最近 80 个签名，避免长会话内存涨 */
    if (lastSigAt.size > 80) {
      const cutoff = now() - Math.max(dedupeMs, 60_000)
      for (const [k, v] of lastSigAt) if (Number(v) < cutoff) lastSigAt.delete(k)
    }
    const item = {
      id: nextId++,
      kind: clean(input.kind || 'info', 20) || 'info',
      text,
      segments: normalizeSegments(input.segments, text),
      priority: Number.isFinite(Number(input.priority)) ? Number(input.priority) : 50,
      /* meta 原样透传（badge/source/sourceUrl/playoutMs/maxAgeMs/local 都靠它到页面）。 */
      meta: input.meta && typeof input.meta === 'object' ? input.meta : null,
      status: 'queued',           // queued | dispatched | done
      createdAt: now(),
      dispatchedAt: 0,
    }
    pending.push(item)
    /* 高优先级先出；同优先级保持入队顺序（Array.sort 在现代 Node 是稳定的）。 */
    pending.sort((a, b) => Number(b.priority) - Number(a.priority) || Number(a.id) - Number(b.id))
    /* ⭐ 2026-11-16：入队这一拍就先压一次深度/年龄 ——
     *   只在 next() 里压的话，页面被守卫挡住时队列会一直涨，
     *   等它终于来取的时候已经是几十条旧闻。 */
    dropExpired()
    while (pending.length > 20) {
      /* 2026-11-05 审计：pop 会挤掉**正在播**（dispatched）的条目
       *   ⇒ 页面 ack 时找不到这条，对应弹幕永不放行。只挤没在播的。
       *  ⭐（B37）双口相声的拍子被轮流闸压着（status=queued）也算"等着上场"，
       *   挤压时先丢别的 —— 否则主人聊得热络时，长段子会缺词。
       *   全队列只剩相声拍时才退回旧行为（防无限增长）。
       * 🔴🔴 2026-11-16 实机反馈「语音是几分钟前的」：这里原来是 findLastIndex
       *   —— 排序是同优先级 id **升序**（旧在前），所以 last 就是**刚入队的最新一条**。
       *   队列一满 20 就冻结在「最旧的 20 条」上，新台词一条都进不来，
       *   页面慢慢放的就是几分钟前那批。改成丢最旧（findIndex）。 */
      let dropIdx = pending.findIndex((x) => x.status !== 'dispatched' && x.kind !== 'crosstalk')
      if (dropIdx < 0) dropIdx = pending.findIndex((x) => x.status !== 'dispatched')
      if (dropIdx < 0) break
      pending.splice(dropIdx, 1)
    }
    return { ok: true, id: item.id }
  }

  /** pet.js 取一条待播；重复轮询不会拿到同一条（dispatched 不再返回）。
   *  gate（可选）：双口相声的轮流闸 —— 没轮到自己的拍子就先不放行，
   *  页面下一拍再来问（队列在宿主里不会丢）。不传 gate 行为与旧版完全一致。 */
  const next = (gate) => {
    const t = now()
    /* 页面崩溃/刷新导致 dispatched 卡住：超时后放回队列，避免永久堵死。 */
    for (const it of pending) {
      if (it.status === 'dispatched' && t - it.dispatchedAt > leaseMs) {
        it.status = 'queued'; it.dispatchedAt = 0
      }
    }
    /* ⭐ 2026-11-16：派发前先清掉超龄条目 —— 见 voiceAgeLimitOf 的注释。
     *   放在租约回收**之后**，这样刚被放回队列的旧条目也会立刻被这一闸收掉
     *   （否则「看门狗超时不 ack → 60 秒后重播」的老问题还在）。 */
    dropExpired()
    const item = typeof gate === 'function'
      ? pending.find((x) => x.status === 'queued' && gate(x))
      : pending.find((x) => x.status === 'queued')
    const waiting = typeof gate === 'function' && !item && pending.some((x) => x.status === 'queued')
    if (!item) return { ok: true, item: null, waiting, pending: pending.filter((x) => x.status === 'queued').length }
    item.status = 'dispatched'
    item.dispatchedAt = t
    return {
      ok: true,
      item: {
        id: item.id, kind: item.kind, text: item.text, segments: item.segments,
        priority: item.priority, meta: item.meta,
        /* ⭐ 2026-11-16：把入队时刻带给页面 —— 页面拿到后再判一次龄，
         *   合成前就丢掉，连气泡都不冒（宿主闸只管队列，管不到「刚取到就超龄」）。 */
        createdAt: item.createdAt,
      },
      pending: pending.filter((x) => x.status === 'queued').length,
    }
  }

  /** pet.js 播完（或没开语音时的阅读时间到）后确认，宿主才放行弹幕。
   *  ⭐ 2026-11-16：opt.drop=true 表示「这条过期了，页面主动丢弃」——
   *   条目照样出队（否则页面会一直取到它），但**不放行弹幕、不当成说过的话**。 */
  const ack = (id, opt = {}) => {
    const i = pending.findIndex((x) => Number(x.id) === Number(id))
    if (i < 0) return { ok: false, error: '没有这条' }
    const item = pending[i]
    if (item.status === 'done') return { ok: true, duplicate: true }
    item.status = 'done'
    pending.splice(i, 1)
    if (opt && opt.drop) return { ok: true, dropped: true }
    const dm = {
      seq: nextDmSeq++,
      id: item.id,
      kind: item.kind,
      text: item.text,
      /* ack 放行的 dm 也带 meta（页面用 badge/source/playoutMs 排版）。 */
      meta: item.meta,
      at: now(),
    }
    dmQueue.push(dm)
    if (dmQueue.length > MAX_RELEASED) dmQueue.splice(0, dmQueue.length - MAX_RELEASED)
    last = { ...dm, segments: item.segments }
    return { ok: true, dm }
  }

  const pollDm = (since = 0) => {
    const n = Number(since)
    const lastSeq = dmQueue.length ? Number(dmQueue[dmQueue.length - 1].seq) : 0
    /* 插件重载后 seq 从 1 重新数；页面 localStorage 还记着旧的大数就永远收不到。
     * 发现 since 超过当前最大序号 ⇒ 当重置，从 0 重新取。 */
    const from = Number.isFinite(n) && n > 0 && n <= lastSeq ? n : 0
    const lines = dmQueue.filter((x) => Number(x.seq) > from)
    return { ok: true, lines, next: dmQueue.length ? lastSeq : from }
  }

  const clearKind = (kind) => {
    const k = clean(kind, 20)
    let removed = 0
    for (let i = pending.length - 1; i >= 0; i--) {
      if (pending[i].kind === k) { pending.splice(i, 1); removed++ }
    }
    return { ok: true, removed }
  }

  const state = () => ({
    queued: pending.filter((x) => x.status === 'queued').length,
    dispatched: pending.filter((x) => x.status === 'dispatched').length,
    released: dmQueue.length,
    /* ⭐ 2026-11-16 排障：队列里最旧那条的年龄 —— 「语音是几分钟前的」直接看这个数。 */
    oldestAgeMs: pending.length
      ? Math.max(0, now() - Math.min(...pending.map((x) => Number(x.createdAt) || now())))
      : 0,
    last,
  })

  return { enqueue, next, ack, pollDm, clearKind, state, dropExpired }
}
