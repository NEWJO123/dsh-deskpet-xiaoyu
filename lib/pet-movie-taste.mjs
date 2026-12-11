// lib/pet-movie-taste.mjs —— 观影口味：她该多聊还是少聊（纯逻辑，无 IO）
// ============================================================================
// 主人 2026-11-03：
//   「电影陪伴不一定只靠识别怪物跟查攻略，小鱼是不是还能观察我的打法，
//     慢慢学会什么时候提醒，什么时候安静」
//
// ## 这一层管什么
//   把「她开口 / 主人接话 / 她忍住 / 看了几场 / 主人示意安静」记成一本小账，
//   再按**保守规则**给陪看节奏两个旋钮：
//     · chatter     —— 允不允许闲聊
//     · lookGapSec  —— 两次看图的最短间隔
//
// ## 为什么保守
//   · 样本太少不下结论：不足 3 场观影一律维持默认；
//   · 只有**明显**爱聊 / 明显嫌吵才调，模棱两可也维持默认；
//   · 这一层不落盘、不读文件、不调模型：存哪儿由调用方决定。
// ============================================================================

export const TASTE_SCHEMA = 'deskpet-movie-taste/v1'

/** 会被累计的计数字段（更新 / 合并都只认这些）。 */
const COUNTERS = ['spoke', 'engaged', 'skipped', 'sessions', 'quietVotes']

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const count = (v) => Math.max(0, Math.floor(num(v, 0)))

/** 空账本：所有计数从 0 开始。 */
export function emptyTaste() {
  return { schema: TASTE_SCHEMA, spoke: 0, engaged: 0, skipped: 0, sessions: 0, quietVotes: 0, lastAt: 0 }
}

/** 复制一份并补全缺字段（不修改入参；自定义的额外字段也原样保留）。 */
function cloneTaste(prev) {
  const src = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev : {}
  const out = { ...emptyTaste(), ...src, schema: TASTE_SCHEMA }
  for (const k of COUNTERS) out[k] = count(src[k])
  out.lastAt = Math.max(0, num(src.lastAt, 0))
  return out
}

/**
 * 记一个观影行为，返回**新账本**（不修改 prev）。
 * event.type：
 *   spoke   —— 她开口一次
 *   engaged —— 主人接话了（一次开口最多记一次）
 *   skipped —— 她忍住了 / 这次没打扰
 *   session —— 又看完一场
 *   quiet   —— 主人示意安静（票 +1）
 *   unquiet —— 取消一次安静票（票 -1，最低 0）
 * 未知事件：原样返回副本，不动任何计数。
 */
export function updateTaste(prev, event, now = 0) {
  const next = cloneTaste(prev)
  const type = typeof event === 'string' ? event : String(event?.type || '')
  const at = Math.max(0, num(now, 0))
  switch (type) {
    case 'spoke': next.spoke += 1; break
    case 'engaged': next.engaged += 1; break
    case 'skipped': next.skipped += 1; break
    case 'session': next.sessions += 1; break
    case 'quiet': next.quietVotes += 1; break
    case 'unquiet': next.quietVotes = Math.max(0, next.quietVotes - 1); break
    default: return next
  }
  next.lastAt = at
  return next
}

/**
 * 给陪看节奏的建议（保守）。
 * 规则：
 *   · sessions < 3            ⇒ 样本不足，维持默认（chatter true / 60 秒）
 *   · engaged / spoke >= 0.5  ⇒ 更爱聊（chatter true / 45 秒）
 *   · engaged / spoke <= 0.15 且 spoke >= 4 ⇒ 更安静（chatter false / 120 秒）
 *   · 其余                    ⇒ 维持默认（chatter true / 60 秒）
 * sample = 样本量（看过的场次 sessions）—— 给 UI 显示"基于几场观影"。
 */
export function tasteAdvice(taste) {
  const t = cloneTaste(taste)
  const sample = t.sessions
  if (t.sessions < 3) {
    return { ok: false, chatter: true, lookGapSec: 60, reason: 'not-enough-sessions', sample }
  }
  const rate = t.spoke > 0 ? t.engaged / t.spoke : 0
  if (rate >= 0.5) {
    return { ok: true, chatter: true, lookGapSec: 45, reason: 'more-chatty', sample }
  }
  if (rate <= 0.15 && t.spoke >= 4) {
    return { ok: true, chatter: false, lookGapSec: 120, reason: 'quieter', sample }
  }
  return { ok: true, chatter: true, lookGapSec: 60, reason: 'default', sample }
}

/** 合并两个账本：计数相加，lastAt 取较近的；不修改 a / b。 */
export function mergeTaste(a, b) {
  const x = cloneTaste(a)
  const y = cloneTaste(b)
  const out = { ...x, ...y }
  for (const k of COUNTERS) out[k] = x[k] + y[k]
  out.schema = TASTE_SCHEMA
  out.lastAt = Math.max(x.lastAt, y.lastAt)
  return out
}
