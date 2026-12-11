// lib/pet-vision-stats.mjs —— 「这台机器上，哪只眼睛最可靠」
//
// 为什么要有这个文件（2026-11-11）：
//   视觉模型改成**用户自己选**之后（不同机器可用的 provider/model 完全不同），
//   普通用户没法从 `provider-a/fast-model` 和 `provider-b/slow-model`
//   这两个名字里看出任何区别。
//   区别只能从**本机实测**里看：成不成功、空回几次、一次多少秒、
//   看出来的东西"值不值得说"（worth 过门槛的比例）。
// ⇒ 这里把 vision.log + decision.log 两张表按时间对齐，算出每个 route 的成绩单。
//    面板按它排序、标「推荐」。换台机器、换额度，成绩单自然就不一样 ——
//    所以这里**不写死任何 provider/model**，只做统计算术。
//
// ⚠️ 只读本地日志，不联网、不采集新数据、不含画面内容（日志里本来就没有截图）。

/** 纯函数：把 jsonl 文本切成对象数组（坏行直接跳过，不许因为一行脏数据整份失效）。 */
export function parseLines(txt) {
  const out = []
  for (const line of String(txt || '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s[0] !== '{') continue
    try { out.push(JSON.parse(s)) } catch { /* 半行/坏行 */ }
  }
  return out
}

/**
 * 纯函数：两张日志 → 每个视觉路由的成绩单。
 *
 * @param {object} opt
 * @param {Array}  [opt.vision]    vision.log 的记录（{at, ok, code, error, route, ms}）
 * @param {Array}  [opt.decision]  decision.log 的记录（{at, ok, worth, said, heldBack, route?}）
 * @param {number} [opt.nowMs]     现在（毫秒）
 * @param {number} [opt.days]      只看最近几天（默认 7）
 * @param {number} [opt.worthFloor] "值得说"门槛（默认 INFP 的 0.5075）
 * @param {number} [opt.joinMs]     decision 没有 route 时，按时间找最近一次 vision 的距离上限
 * @returns {{windowDays:number, routes:Array, recommended:string, totals:object}}
 */
export function summarizeRoutes(opt = {}) {
  const nowMs = Number(opt.nowMs) || Date.now()
  const days = Math.max(1, Math.min(90, Number(opt.days) || 7))
  const since = nowMs - days * 86_400_000
  const worthFloor = Number.isFinite(Number(opt.worthFloor)) ? Number(opt.worthFloor) : 0.5075
  const joinMs = Number.isFinite(Number(opt.joinMs)) ? Number(opt.joinMs) : 4000
  const vision = (Array.isArray(opt.vision) ? opt.vision : []).filter((r) => r && Number(r.at) >= since)
  const decision = (Array.isArray(opt.decision) ? opt.decision : []).filter((r) => r && Number(r.at) >= since)

  const map = new Map()
  const bucket = (route) => {
    const k = String(route || '')
    if (!map.has(k)) {
      map.set(k, {
        route: k, looks: 0, ok: 0, errors: 0, emptyReply: 0,
        msSum: 0, msN: 0, worthPass: 0, worthN: 0, said: 0,
        lastAt: 0, lastError: '', errorCodes: {},
      })
    }
    return map.get(k)
  }

  for (const r of vision) {
    const g = bucket(r.route)
    const at = Number(r.at) || 0
    g.looks++
    if (r.ok) {
      g.ok++
      const ms = Number(r.ms)
      if (Number.isFinite(ms) && ms > 0) { g.msSum += ms; g.msN++ }
    } else {
      g.errors++
      const code = String(r.code || 'error')
      g.errorCodes[code] = (g.errorCodes[code] || 0) + 1
      if (code === 'empty-reply' || /empty reply/i.test(String(r.error || ''))) g.emptyReply++
      if (at >= g.lastAt) { g.lastAt = at; g.lastError = String(r.error || code).slice(0, 160) }
    }
    if (at > g.lastAt) g.lastAt = at
  }

  /* decision.log 的 worth/said 是"这次看值不值得说"的唯一证据。
   * 老记录没有 route 字段 ⇒ 按时间就近对齐（同一拍两边误差 < 1 秒）。 */
  const visionByAt = vision
    .filter((r) => r && Number(r.at) > 0 && r.route)
    .map((r) => ({ at: Number(r.at), route: String(r.route) }))
    .sort((a, b) => a.at - b.at)
  const routeNear = (at) => {
    if (!visionByAt.length) return ''
    let best = ''
    let bd = Infinity
    /* 二分找一个大致位置再往两边扫（日志按时间基本有序） */
    let lo = 0
    let hi = visionByAt.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (visionByAt[mid].at <= at) lo = mid + 1
      else hi = mid - 1
    }
    for (let i = Math.max(0, hi - 3); i < Math.min(visionByAt.length, lo + 3); i++) {
      const d = Math.abs(visionByAt[i].at - at)
      if (d < bd) { bd = d; best = visionByAt[i].route }
    }
    return bd <= joinMs ? best : ''
  }
  for (const d of decision) {
    if (!d || !d.ok) continue
    const route = String(d.route || '') || routeNear(Number(d.at) || 0)
    if (!route) continue
    const g = bucket(route)
    const w = Number(d.worth)
    if (Number.isFinite(w)) {
      g.worthN++
      if (w >= worthFloor) g.worthPass++
    }
    if (d.said) g.said++
  }

  const routes = [...map.values()]
    .filter((g) => g.looks > 0)
    .map((g) => {
      const okRate = g.looks ? g.ok / g.looks : 0
      const avgMs = g.msN ? Math.round(g.msSum / g.msN) : 0
      /* 说来率：过 worth 门槛的比例（更接近"她真的开口"的体验）。
       * 没有 decision 样本时退化成 said/looks，避免面板空白。 */
      const passRate = g.worthN ? g.worthPass / g.worthN : (g.looks ? g.said / g.looks : 0)
      /* 成绩单：能用（成功率）× 值得说（过门槛率）× 快（秒数惩罚）。
       * 权重偏向"说来率"—— 主人要的是"像活人说话"，不是"看一眼最快"；
       * 但 20 秒以上才出结果会错过说话的时机，所以速度也要算进来。
       * 系数只做排序用，不对外当"分数"承诺。 */
      const score = okRate * (0.3 + 0.7 * passRate) / (1 + avgMs / 25_000)
      return {
        route: g.route,
        looks: g.looks,
        ok: g.ok,
        errors: g.errors,
        errored: g.errors,
        emptyReply: g.emptyReply,
        okRate: Number(okRate.toFixed(3)),
        avgMs,
        worthPass: g.worthPass,
        worthN: g.worthN,
        worthPassRate: Number(passRate.toFixed(3)),
        said: g.said,
        lastAt: g.lastAt,
        lastError: g.lastError,
        errorCodes: g.errorCodes,
        score: Number(score.toFixed(4)),
      }
    })
    .sort((a, b) => b.score - a.score || b.looks - a.looks)

  /* ⚠️ 推荐只在样本够的时候给：只看了 1 次就推荐，等于扔硬币。
   *    （跟 pet-feedback 的"样本太少不动手"同一个道理。） */
  const solid = routes.filter((r) => r.looks >= 3 && r.avgMs > 0)
  const recommended = solid.length ? solid[0].route : ''

  return {
    windowDays: days,
    routes,
    recommended,
    totals: {
      looks: routes.reduce((n, r) => n + r.looks, 0),
      errors: routes.reduce((n, r) => n + r.errors, 0),
      emptyReply: routes.reduce((n, r) => n + r.emptyReply, 0),
    },
  }
}

/** 纯函数：给面板的一句话解释（不吹排名，只说事实）。 */
export function routeBadge(stat = {}) {
  const looks = Number(stat.looks) || 0
  if (!looks) return ''
  const parts = []
  parts.push(`成功 ${Math.round((Number(stat.okRate) || 0) * 100)}%`)
  if (Number(stat.avgMs) > 0) parts.push(`均 ${(Number(stat.avgMs) / 1000).toFixed(1)}s`)
  if (Number(stat.worthN) > 0) parts.push(`说来率 ${Math.round((Number(stat.worthPassRate) || 0) * 100)}%`)
  if (Number(stat.emptyReply) > 0) parts.push(`空回 ${stat.emptyReply} 次`)
  return parts.join(' · ')
}
