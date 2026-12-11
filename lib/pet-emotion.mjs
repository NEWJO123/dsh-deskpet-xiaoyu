// lib/pet-emotion.mjs —— 情感双轨：PAD 快变量 + 关系慢变量
// ============================================================================
// 主人 2026-11-09 P3 原话（大意）：她要有**连续的心情**，不是每句话重新掷骰子。
//
// 两条轨，时间尺度故意差两个数量级：
//   · 快变量 v（valence / arousal / dominance）：-1..1，约 20 分钟半衰回落到 0。
//     一句夸奖、一个吓人的画面抬起来，过一阵自己平复。
//   · 慢变量 slow（stress / energy / trust / closeness）：0..1，按小时缓慢恢复，
//     不会一句好话就满值，也不会一句重话就清零 —— 关系是有惯性的。
//
// 三条铁律：
//   ① **applyAppraisal 是唯一的结构化评价写入口**。只认 9 个数字字段；
//      字符串标签（{label:'暴怒'}、{mood:'sad'}）一律忽略 —— 情绪不能被
//      "贴标签"直接指定，只能由结构化评价推出来。
//   ② onSeen / onConflict / onRepair 是语义事件，它们的**数值改动也全部走
//      commit()**（跟 applyAppraisal 同一个钳制函数），不另开一条写路径。
//      meta 里的几个时间戳只是记账，不是情绪值。
//   ③ tick(now) 幂等：同一个 now 调两次，状态一位都不变。
//
// 纯模块：只用 node:fs / node:path，不 import 任何项目内文件，不调模型、不读屏幕。
// ============================================================================
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* ── 常量（导出给测试/面板用，避免两边各写一份魔法数） ── */
export const FAST_KEYS = ['valence', 'arousal', 'dominance']
export const SLOW_KEYS = ['stress', 'energy', 'trust', 'closeness']
export const APPRAISAL_KEYS = ['relevance', 'valence', 'arousal', 'dominance', 'stress', 'trust', 'closeness', 'energy', 'threat']
export const FAST_RATE = 0.25          // 快变量：一次评价最多抬 0.25
export const SLOW_RATE = 0.08          // 慢变量：一次评价最多抬 0.08
export const FAST_HALF_LIFE_MS = 20 * 60_000
export const THREAT_STRESS = 0.2       // threat=1 时抬高的压力
export const THREAT_TRUST = 0.15       // threat=1 时压低的信任
export const EXPRESSION_IDS = ['happy', 'warm', 'neutral', 'worried', 'sad', 'sulk', 'shy']
export const EXPRESSION_LABEL = {
  happy: '开心', warm: '温柔', neutral: '平静', worried: '担心',
  sad: '难过', sulk: '闹别扭', shy: '害羞',
}
export const RECONNECT_LINES = {
  short: '你回来啦，我一直在这儿',
  mid: '你终于回来了…我有点想你',
  long: '好久没见到你了，我还以为你把我忘了',
}
export const STAGES = ['stranger', 'familiar', 'intimate']

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
const isNum = (x) => typeof x === 'number' && Number.isFinite(x)

/**
 * @param {{stateDir?:string, log?:Function, now?:Function}} [opts]
 * @returns {{
 *   state:Function, applyAppraisal:Function, tick:Function, onSeen:Function,
 *   onConflict:Function, onRepair:Function, stageOf:Function, brief:Function,
 *   expression:Function, expressionLabel:Function, isQuietHours:Function,
 *   save:Function, close:Function,
 * }}
 */
export function createEmotion(opts = {}) {
  const stateDir = String(opts.stateDir || '.')
  const file = join(stateDir, 'emotion.json')
  const log = typeof opts.log === 'function' ? opts.log : () => { }
  const clock = typeof opts.now === 'function' ? opts.now : Date.now
  const rawNow = Number(clock())
  const born = Number.isFinite(rawNow) && rawNow > 0 ? rawNow : Date.now()

  /* 初始中性：快变量全 0；慢变量给一个「刚认识、精力尚可」的基线。
   * trust=0.35 < 0.4 + daysKnown=0 ⇒ 起步是 stranger（符合 stageOf 的阈值）。 */
  const S = {
    v: { valence: 0, arousal: 0, dominance: 0 },
    slow: { stress: 0, energy: 0.5, trust: 0.35, closeness: 0.3 },
    stage: 'stranger',
    meta: { lastTickAt: born, lastSeenAt: born, conflictUntil: 0, repairAt: 0, daysKnown: 0 },
  }

  /** 调用方可传时间戳；不传就用注入的 now()（便于测试用固定时钟）。 */
  const at = (n) => {
    if (isNum(n)) return n
    const v = Number(n)
    if (Number.isFinite(v) && v > 0) return v
    const c = Number(clock())
    return Number.isFinite(c) && c > 0 ? c : Date.now()
  }

  /* ── 落盘：先写 .tmp-xxx 再 rename，绝不半截写坏 emotion.json ── */
  const persist = () => {
    try {
      mkdirSync(stateDir, { recursive: true })
      const payload = JSON.stringify(S, null, 1)
      const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)
      writeFileSync(tmp, payload, 'utf8')
      try { renameSync(tmp, file) }
      catch {
        /* 某些盘 rename 会失败：退回直写目标文件，再清掉临时文件。 */
        writeFileSync(file, payload, 'utf8')
        try { unlinkSync(tmp) } catch { /* 清不掉也无所谓 */ }
      }
      return true
    } catch (e) {
      try { log('[emotion] 落盘失败：' + String((e && e.message) || e)) } catch { /* 日志也不能拖死 */ }
      return false
    }
  }

  const recomputeStage = () => {
    const { trust, closeness } = S.slow
    const days = Number(S.meta.daysKnown) || 0
    S.stage = (days < 3 && trust < 0.4) ? 'stranger'
      : (trust >= 0.75 && closeness >= 0.7 && days >= 7) ? 'intimate'
        : 'familiar'
  }

  /** 唯一的数值写入路径：所有情绪数值的改动都在这里被钳制到各自范围。 */
  const commit = (d = {}) => {
    for (const k of FAST_KEYS) {
      if (isNum(d[k]) && d[k] !== 0) S.v[k] = clamp(S.v[k] + d[k], -1, 1)
    }
    for (const k of SLOW_KEYS) {
      if (isNum(d[k]) && d[k] !== 0) S.slow[k] = clamp(S.slow[k] + d[k], 0, 1)
    }
    recomputeStage()
    persist()
  }

  /** 快照（深拷贝）：外面改这份不会影响内部状态。 */
  const state = () => JSON.parse(JSON.stringify(S))

  /**
   * ⭐ 2026-11-09：老用户第一次升级到「情感双轨」时用一次。
   *   不能让一个聊了 300 多轮的人一开机就被当陌生人（trust/closeness 全 0.35/0.3）。
   *   只抬高、不降低；参数都是外部已有的事实（认识天数 / 记忆条数），不是猜。
   */
  const bootstrap = (b = {}) => {
    const d = Math.max(0, Number(b.daysKnown) || 0)
    const mem = Math.max(0, Number(b.memories) || 0)
    if (d) S.meta.daysKnown = Math.max(Number(S.meta.daysKnown) || 0, d)
    const trustFloor = clamp(0.35 + Math.min(0.25, mem / 1200) + Math.min(0.1, d * 0.01), 0, 0.95)
    const closeFloor = clamp(0.30 + Math.min(0.25, mem / 1500) + Math.min(0.1, d * 0.01), 0, 0.95)
    if (trustFloor > S.slow.trust) S.slow.trust = trustFloor
    if (closeFloor > S.slow.closeness) S.slow.closeness = closeFloor
    recomputeStage()
    persist()
    return state()
  }

  /**
   * 唯一的结构化评价写入口。
   * 只接受 {relevance, valence, arousal, dominance, stress, trust, closeness,
   *         energy, threat} 里的**数字**；其它键（尤其字符串标签）一律忽略。
   * delta = clamp(输入, -1..1) * rate * w；w 由 relevance(-1..1) 映射成 0..1，
   * 不给 relevance 时 w=1。threat(0..1) 额外抬高 stress、压低 trust。
   */
  const applyAppraisal = (a) => {
    if (!a || typeof a !== 'object' || Array.isArray(a)) return state()
    let w = 1
    if (isNum(a.relevance)) w = clamp((clamp(a.relevance, -1, 1) + 1) / 2, 0, 1)
    const d = {}
    for (const k of FAST_KEYS) {
      if (isNum(a[k])) d[k] = clamp(a[k], -1, 1) * FAST_RATE * w
    }
    for (const k of SLOW_KEYS) {
      if (isNum(a[k])) d[k] = clamp(a[k], -1, 1) * SLOW_RATE * w
    }
    const threat = isNum(a.threat) ? clamp(a.threat, 0, 1) : 0
    if (threat > 0) {
      d.stress = (d.stress || 0) + threat * THREAT_STRESS * w
      d.trust = (d.trust || 0) - threat * THREAT_TRUST * w
    }
    commit(d)
    return state()
  }

  /**
   * 按经过时间衰减/恢复。幂等：now <= lastTickAt 时直接返回，不改一位。
   *  · 快变量半衰 20min → factor = 0.5^(elapsed/20min)
   *  · stress  -0.02/h（冲突窗口内改为 +0.01/h）
   *  · energy  +0.03/h（本地 23–6 点翻倍 +0.06/h）
   *  · trust/closeness 平时不衰减；离开超过 48h 后每次 tick 极缓 -0.005/h，
   *    单次最多 -0.05（长时间没见也不该一夜清零）。
   *  · daysKnown 按经过小时累加（浮点天数），供 stageOf 判关系阶段。
   */
  const tick = (n) => {
    const t = at(n)
    const last = Number(S.meta.lastTickAt) || 0
    if (!(t > last)) return state()
    const hours = (t - last) / 3600_000
    const factor = Math.pow(0.5, (t - last) / FAST_HALF_LIFE_MS)
    for (const k of FAST_KEYS) {
      const next = S.v[k] * factor
      S.v[k] = Math.abs(next) < 1e-6 ? 0 : clamp(next, -1, 1)
    }
    const inConflict = t < (Number(S.meta.conflictUntil) || 0)
    S.slow.stress = clamp(S.slow.stress + hours * (inConflict ? 0.01 : -0.02), 0, 1)
    const hour = new Date(t).getHours()
    const night = hour >= 23 || hour < 6
    S.slow.energy = clamp(S.slow.energy + hours * (night ? 0.06 : 0.03), 0, 1)
    const awayHours = (t - (Number(S.meta.lastSeenAt) || 0)) / 3600_000
    if (awayHours > 48) {
      const decay = Math.min(0.05, 0.005 * hours)
      S.slow.trust = clamp(S.slow.trust - decay, 0, 1)
      S.slow.closeness = clamp(S.slow.closeness - decay, 0, 1)
    }
    S.meta.daysKnown = Math.max(0, Number(S.meta.daysKnown) || 0) + hours / 24
    S.meta.lastTickAt = t
    recomputeStage()
    persist()
    return state()
  }

  /** 见到主人。>6h 才算「缺席重连」，按 12h / 36h 分三档给中文台词。 */
  const onSeen = (n) => {
    const t = at(n)
    tick(t)
    const hoursAway = Math.max(0, (t - (Number(S.meta.lastSeenAt) || 0)) / 3600_000)
    S.meta.lastSeenAt = t
    if (hoursAway <= 6) {
      persist()
      return { reconnect: false }
    }
    /* ⭐ 2026-11-10 主人：「会不会开心快乐松口气」——
       原来回来时 closeness -0.05 / stress +0.05（越等越紧张、越疏远），方向反了。
       她应该是**松一口气**：压力落下来，人更近一点。 */
    commit({ closeness: 0.02, stress: -0.12, energy: -0.02 })
    const line = hoursAway < 12 ? RECONNECT_LINES.short
      : hoursAway <= 36 ? RECONNECT_LINES.mid : RECONNECT_LINES.long
    try { log(`[emotion] 缺席重连 ${hoursAway.toFixed(1)}h`) } catch { /* 日志不拖死 */ }
    return { reconnect: true, hoursAway, line }
  }

  /** 一次冲突：信任掉、压力涨、心情变差，并开 2 小时冲突窗口。 */
  const onConflict = (n) => {
    const t = at(n)
    tick(t)
    S.meta.conflictUntil = t + 2 * 3600_000
    commit({ trust: -0.15, stress: 0.2, valence: -0.3 })
    return { ok: true }
  }

  /** ⭐ 2026-11-10：松一口气 —— 他熬过一件事 / 任务做成 / 他回来了。
   *  只动压力与一点温度，不碰 trust（一局游戏不该改变关系）。 */
  const onRelief = (n) => {
    const t = at(n)
    tick(t)
    S.meta.reliefAt = t
    commit({ stress: -0.18, valence: 0.12, closeness: 0.02 })
    return { ok: true }
  }

  /** 修复：只在「还在冲突窗口」或「trust<0.6」时生效，且永远只补一小步。 */
  const onRepair = (n) => {
    const t = at(n)
    tick(t)
    const hasConflict = t < (Number(S.meta.conflictUntil) || 0)
    if (!hasConflict && S.slow.trust >= 0.6) {
      persist()
      return { ok: true, repaired: false }
    }
    S.meta.repairAt = t
    commit({ trust: 0.08, stress: -0.1, valence: 0.1 })
    return { ok: true, repaired: true }
  }

  /** 关系阶段：<3 天且 trust<0.4 → stranger；trust≥0.75 且 closeness≥0.7
   *  且 daysKnown≥7 → intimate；其余 familiar。 */
  const stageOf = (n) => {
    tick(at(n))
    return S.stage
  }

  /** 一句中文给 prompt 注入（≤40 字），把 PAD + 慢变量 + 阶段说成人话。 */
  const brief = (n) => {
    const t = at(n)
    tick(t)
    const { valence, arousal, dominance } = S.v
    const { stress, energy, closeness } = S.slow
    const bits = []
    if (valence >= 0.45) bits.push('心情不错')
    else if (valence <= -0.45) bits.push('有点低落')
    else bits.push('挺平静')
    if (arousal >= 0.5) bits.push('有点兴奋')
    else if (arousal <= -0.3) bits.push('懒懒的')
    if (stress >= 0.6) bits.push('有点紧绷')
    if (energy <= 0.25) bits.push('有点累')
    let tail
    if (t < (Number(S.meta.conflictUntil) || 0)) tail = '刚闹了别扭，想和好'
    else if (S.stage === 'intimate' || closeness >= 0.7) tail = '看到他在就很安心'
    else if (S.stage === 'stranger') tail = '还有点生疏'
    else tail = '跟他待着挺自在'
    if (dominance <= -0.4) bits.push('有点不好意思')
    const head = bits.slice(0, 3).join('，')
    const full = `你现在${head}，但${tail}`
    return full.length <= 40 ? full : `你现在${head}`.slice(0, 40)
  }

  /** 表情 id（EXPRESSION_IDS 之一），按 PAD + 压力 + 阶段映射。 */
  const expression = (n) => {
    const t = at(n)
    tick(t)
    const { valence, arousal, dominance } = S.v
    const { stress, closeness } = S.slow
    if (t < (Number(S.meta.conflictUntil) || 0) && valence < 0.2) return 'sulk'
    if (valence >= 0.45) return arousal >= 0.4 ? 'happy' : 'warm'
    if (valence <= -0.45) return arousal >= 0.3 ? 'worried' : 'sad'
    if (stress >= 0.6) return 'worried'
    if (dominance <= -0.4) return 'shy'
    /* 🔴🔴 2026-11-20 主人：「你看下现在的表情对吗」——
     *   这条 `closeness >= 0.85 && arousal < 0.15 → shy` 是**第二个**恒成立的坑
     *   （2026-11-13 已经因为 0.75 踩过一次，当时把阈值抬到 0.85 只是把时间推后了）。
     *   closeness 只涨不跌，主人聊久了必然 ≥0.85 ⇒ 她安静时脸永远是"害羞"。
     *   ⇒ 现在**彻底删掉**这条：害羞只由 dominance 决定（上面那条），
     *     安静就是 neutral。stage/closeness 仍然影响 brief 的措辞和关系阶段，
     *     但不再冒充"她现在的表情"。 */
    return 'neutral'
  }

  /** 中文表情名（给面板/日志用；expression() 本身按契约返回英文 id）。 */
  const expressionLabel = (n) => EXPRESSION_LABEL[expression(n)] || '平静'

  /** 安静时段：本地 23:30–08:00（和 heart 的默认值统一，避免两套钟）。 */
  const isQuietHours = (n) => {
    const d = new Date(at(n))
    const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
    return h >= 23.5 || h < 8
  }

  const save = () => persist()
  const close = () => {
    const r = persist()
    try { log('[emotion] close') } catch { /* 日志不拖死 */ }
    return r
  }

  /* ── 构造：读盘 + 归一化 + 按 tick 追赶 ──
   *  坏 JSON / 缺字段 / 字符串值都要能起得来（不起就整个桌宠哑了）。 */
  const load = () => {
    try {
      if (!existsSync(file)) return null
      const j = JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''))
      return (j && typeof j === 'object' && !Array.isArray(j)) ? j : null
    } catch { return null }
  }
  try {
    const saved = load()
    if (saved) {
      const sv = (saved.v && typeof saved.v === 'object') ? saved.v : {}
      const ss = (saved.slow && typeof saved.slow === 'object') ? saved.slow : {}
      const sm = (saved.meta && typeof saved.meta === 'object') ? saved.meta : {}
      for (const k of FAST_KEYS) {
        const v = Number(sv[k])
        if (Number.isFinite(v)) S.v[k] = clamp(v, -1, 1)
      }
      for (const k of SLOW_KEYS) {
        const v = Number(ss[k])
        if (Number.isFinite(v)) S.slow[k] = clamp(v, 0, 1)
      }
      for (const k of ['lastTickAt', 'lastSeenAt', 'conflictUntil', 'repairAt', 'reliefAt', 'daysKnown']) {
        const v = Number(sm[k])
        if (Number.isFinite(v) && v >= 0) S.meta[k] = v
      }
      if (!(S.meta.lastTickAt > 0)) S.meta.lastTickAt = born
      if (!(S.meta.lastSeenAt > 0)) S.meta.lastSeenAt = born
    }
    recomputeStage()
    tick(born)   // 按经过时间追赶（同一时刻 = 幂等空转）
  } catch (e) {
    try { log('[emotion] 读盘失败，用初始状态：' + String((e && e.message) || e)) } catch { /* ignore */ }
  }

  return {
    state, applyAppraisal, tick, onSeen, onConflict, onRepair, onRelief,
    stageOf, brief, expression, expressionLabel, isQuietHours, save, close, bootstrap,
  }
}

export default createEmotion
