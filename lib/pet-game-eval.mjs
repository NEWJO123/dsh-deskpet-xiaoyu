// lib/pet-game-eval.mjs —— 游戏识别/观察的离线评分（纯函数，不发请求、不截图）
// ============================================================================
// 这套分数的用途：**先量再改**。
//   · 场景识别：知道“这款游戏”有没有被认出来；
//   · 场景/菜单：知道当前是菜单、战斗、过场还是普通游玩；
//   · 数值字段：知道 HUD/OCR 读到的数字有多少对；
//   · 事件检测：知道闪光/暗部/读数变化/模型事件有没有被漏掉或误报；
//   · unknown：知道有多少字段是明确“读不到”，而不是被模型编出来。
//
// 输入是“已经跑出来的实际结果”，不是这里去调用视觉模型。
// 这样同一套分数既能测当前离线样例，也能测以后录下来的真实游戏片段。
// ============================================================================

const pct = (n) => {
  const x = Number(n)
  if (!Number.isFinite(x)) return '0%'
  return (Math.round(x * 1000) / 10).toFixed(1) + '%'
}
const asArray = (v) => Array.isArray(v) ? v : []
const normType = (v) => String(v || '').trim().toLowerCase()

function summarize(items = []) {
  const total = items.length
  const correct = items.filter((x) => x && x.ok).length
  return { total, correct, accuracy: total ? correct / total : 0, cases: items }
}

/** 场景身份：appId + kind 都对才算对。 */
export function scoreSceneCases(cases = []) {
  return summarize(asArray(cases).map((c) => {
    const expected = c && c.expected && typeof c.expected === 'object' ? c.expected : {}
    const actual = c && c.actual && typeof c.actual === 'object' ? c.actual : {}
    return {
      id: c && c.id || '',
      expected,
      actual,
      ok: String(actual.appId || '') === String(expected.appId || '')
        && String(actual.kind || '') === String(expected.kind || ''),
    }
  }))
}

/** 场景/菜单类型：actual.screen.type 对上 expected.type。 */
export function scoreScreenCases(cases = []) {
  return summarize(asArray(cases).map((c) => {
    const expected = c && c.expected && typeof c.expected === 'object' ? c.expected : {}
    const actual = c && c.actual && typeof c.actual === 'object' ? c.actual : {}
    return {
      id: c && c.id || '',
      expected,
      actual,
      ok: normType(actual.type) === normType(expected.type),
    }
  }))
}

/**
 * 数值字段：expected 里每个 key 都要在 actual.fields 里。
 * 缺失或 kind=unknown 记为 wrong，同时计入 unknown（不能把“没读到”算成读对）。
 */
export function scoreNumericCases(cases = []) {
  const items = []
  for (const c of asArray(cases)) {
    const expected = c && c.expected && typeof c.expected === 'object' ? c.expected : {}
    const actual = c && c.actual && typeof c.actual === 'object' ? c.actual : {}
    const fields = actual.fields && typeof actual.fields === 'object' ? actual.fields : {}
    for (const [key, want] of Object.entries(expected)) {
      const got = fields[key]
      const isUnknown = !got || got.kind === 'unknown' || got.value === null || got.value === undefined || got.value === ''
      let ok = false
      if (!isUnknown) {
        if (typeof want === 'number') {
          const n = Number(got.value)
          const tol = Number.isFinite(Number(c.tolerance)) ? Number(c.tolerance) : 0
          ok = Number.isFinite(n) && Math.abs(n - want) <= tol
        } else {
          ok = String(got.value) === String(want)
        }
      }
      items.push({ id: c && c.id || '', key, want, got: got ? got.value : null, unknown: isUnknown, ok })
    }
  }
  const total = items.length
  const correct = items.filter((x) => x.ok).length
  const unknown = items.filter((x) => x.unknown).length
  return { total, correct, accuracy: total ? correct / total : 0, unknown, cases: items }
}

/** 事件检测：按 type(+event) 匹配；一张图里的同类事件只算一次。 */
export function scoreEventCases(cases = []) {
  let tp = 0, fp = 0, fn = 0
  const details = []
  const keyOf = (e) => {
    const type = normType(e && e.type)
    const event = normType(e && e.event)
    return event ? `${type}:${event}` : type
  }
  for (const c of asArray(cases)) {
    const expected = asArray(c && c.expected).map(keyOf).filter(Boolean)
    const actual = asArray(c && c.actual).map(keyOf).filter(Boolean)
    const eSet = new Set(expected)
    const aSet = new Set(actual)
    const hit = [...aSet].filter((k) => eSet.has(k))
    const miss = [...eSet].filter((k) => !aSet.has(k))
    const extra = [...aSet].filter((k) => !eSet.has(k))
    tp += hit.length
    fn += miss.length
    fp += extra.length
    details.push({ id: c && c.id || '', hit, miss, extra })
  }
  const precision = tp + fp ? tp / (tp + fp) : 0
  const recall = tp + fn ? tp / (tp + fn) : 0
  const f1 = precision + recall ? 2 * precision * recall / (precision + recall) : 0
  return { tp, fp, fn, precision, recall, f1, cases: details }
}

/** unknown 项：expectedUnknown 里的每一项是否真的被标出来了。 */
export function scoreUnknownCases(cases = []) {
  let expected = 0, found = 0
  const details = []
  for (const c of asArray(cases)) {
    const want = asArray(c && c.expectedUnknown).map((x) => String(x))
    const obs = c && c.actual && typeof c.actual === 'object' ? c.actual : {}
    const actualUnknown = new Set([
      ...(Array.isArray(obs.unknown) ? obs.unknown.map(String) : []),
      ...Object.values(obs.fields && typeof obs.fields === 'object' ? obs.fields : {})
        .filter((f) => f && f.kind === 'unknown').map((f) => String(f.id)),
    ])
    const hit = want.filter((x) => actualUnknown.has(x))
    expected += want.length
    found += hit.length
    details.push({ id: c && c.id || '', want, hit })
  }
  return { expected, found, rate: expected ? found / expected : 0, cases: details }
}

/** 总评分：传进来一组已经跑出来的 cases。 */
export function evaluateGameBaseline(dataset = {}) {
  const scene = scoreSceneCases(dataset.scene)
  const unseen = scoreSceneCases(dataset.unseen)
  const screen = scoreScreenCases(dataset.screen)
  const numeric = scoreNumericCases(dataset.numeric)
  const events = scoreEventCases(dataset.events)
  const unknown = scoreUnknownCases(dataset.unknown)
  return { scene, unseen, screen, numeric, events, unknown }
}

export function formatBaselineReport(report = {}) {
  const lines = []
  const put = (label, total, correct, extra = '') => {
    lines.push(`- ${label}：${correct}/${total}（${pct(total ? correct / total : 0)}）${extra}`)
  }
  if (report.scene) put('已知游戏场景识别', report.scene.total, report.scene.correct)
  if (report.unseen) put('未收录游戏（应识别为 game）', report.unseen.total, report.unseen.correct)
  if (report.screen) put('场景/菜单识别', report.screen.total, report.screen.correct)
  if (report.numeric) put('数值字段读取', report.numeric.total, report.numeric.correct, `；unknown ${report.numeric.unknown}`)
  if (report.events) {
    lines.push(`- 事件检测：precision ${pct(report.events.precision)} / recall ${pct(report.events.recall)} / F1 ${pct(report.events.f1)}（TP ${report.events.tp}，FP ${report.events.fp}，FN ${report.events.fn}）`)
  }
  if (report.unknown) put('unknown 标记', report.unknown.expected, report.unknown.found)
  return lines.join('\n')
}
