/**
 * tools/pet-movie-bench.mjs —— 观影口味 / 电影索引的离线准确度基准
 * ============================================================================
 * 纯离线：不跑 ffmpeg、不调模型、不联网、不截图。
 *
 * 用 4 组**脚本化 fixture**（正常片 / 恐怖片 / 动作片 / 文艺片）核对：
 *   ① dark / loud 段检测的 precision / recall / F1
 *   ② planReminder 的提醒 precision（不该提醒却提醒 = 假阳）
 *   ③ buildIndex 对合成镜头切点的召回（一个不丢）
 *   ④ 口味账本（emptyTaste / updateTaste / tasteAdvice / mergeTaste）的纯逻辑
 *
 * 验收门槛（任何一项不达标 exit 1）：
 *   dark/loud precision >= 0.9、recall >= 0.8、提醒 precision >= 0.9
 * ============================================================================
 */
import { buildIndex, planReminder, segmentAt } from '../lib/pet-movie-index.mjs'
import { TASTE_SCHEMA, emptyTaste, mergeTaste, tasteAdvice, updateTaste } from '../lib/pet-movie-taste.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => { if (v) ok(m); else bad(m); return Boolean(v) }
const near = (a, b, eps = 1e-9) => Math.abs(Number(a) - Number(b)) <= eps
const fmt = (v) => (Math.round(Number(v) * 1000) / 1000).toFixed(3)

console.log('观影口味 / 电影索引离线基准\n')

/* ══════════════════════════════════════════════════════════════════════════
 * 一、口味账本：纯逻辑（无 IO）
 * ════════════════════════════════════════════════════════════════════════ */
console.log('── 口味账本 ──')
{
  const e = emptyTaste()
  check(e.schema === TASTE_SCHEMA, 'emptyTaste：TASTE_SCHEMA 正确')
  check(
    e.spoke === 0 && e.engaged === 0 && e.skipped === 0 && e.sessions === 0 && e.quietVotes === 0 && e.lastAt === 0,
    'emptyTaste：所有计数从 0 开始',
  )

  const s1 = updateTaste(e, { type: 'spoke' }, 1000)
  check(s1.spoke === 1 && s1.lastAt === 1000, 'spoke：计数 +1、时间戳更新')
  check(e.spoke === 0 && e.lastAt === 0, 'updateTaste：不修改原账本')
  check(s1 !== e, 'updateTaste：返回新对象')

  const s2 = updateTaste(s1, { type: 'engaged' }, 1100)
  check(s2.engaged === 1 && s2.spoke === 1, 'engaged：累计且保留已有计数')
  const s3 = updateTaste(s2, { type: 'skipped' }, 1200)
  check(s3.skipped === 1 && s3.lastAt === 1200, 'skipped：累计')
  const s4 = updateTaste(s3, { type: 'session' }, 1300)
  check(s4.sessions === 1, 'session：累计')
  const s5 = updateTaste(s4, { type: 'quiet' }, 1400)
  check(s5.quietVotes === 1, 'quiet：安静票 +1')
  const s6 = updateTaste(s5, { type: 'unquiet' }, 1500)
  check(s6.quietVotes === 0, 'unquiet：安静票 -1')
  const s7 = updateTaste(s6, { type: 'unquiet' }, 1600)
  check(s7.quietVotes === 0, 'unquiet：不会减成负数')

  const unknown = updateTaste(s7, { type: 'dance' }, 9999)
  check(
    unknown.spoke === s7.spoke && unknown.engaged === s7.engaged && unknown.sessions === s7.sessions && unknown.lastAt === s7.lastAt,
    '未知事件：所有计数原样不变',
  )
  check(unknown !== s7, '未知事件：也返回副本')
  check(updateTaste(null, { type: 'spoke' }, 5).spoke === 1, 'prev 为空：也能从空账本记起')

  const a0 = tasteAdvice({ ...emptyTaste(), sessions: 2, spoke: 10, engaged: 8 })
  check(a0.ok === false && a0.chatter === true && a0.lookGapSec === 60 && a0.sample === 2, '建议：不足 3 场 ⇒ 维持默认，sample=场次')
  const a1 = tasteAdvice({ ...emptyTaste(), sessions: 3, spoke: 10, engaged: 6 })
  check(a1.ok === true && a1.chatter === true && a1.lookGapSec === 45 && a1.reason === 'more-chatty', '建议：互动率 0.6 ⇒ 更爱聊（45 秒）')
  const a2 = tasteAdvice({ ...emptyTaste(), sessions: 3, spoke: 10, engaged: 5 })
  check(a2.chatter === true && a2.lookGapSec === 45, '建议：互动率正好 0.5 ⇒ 更爱聊（边界）')
  const a3 = tasteAdvice({ ...emptyTaste(), sessions: 3, spoke: 20, engaged: 3 })
  check(a3.ok === true && a3.chatter === false && a3.lookGapSec === 120 && a3.reason === 'quieter', '建议：互动率 0.15 且开口 ≥4 ⇒ 更安静（120 秒）')
  const a4 = tasteAdvice({ ...emptyTaste(), sessions: 3, spoke: 20, engaged: 4 })
  check(a4.chatter === true && a4.lookGapSec === 60 && a4.reason === 'default', '建议：互动率 0.2 ⇒ 维持默认')
  const a5 = tasteAdvice({ ...emptyTaste(), sessions: 3, spoke: 3, engaged: 0 })
  check(a5.lookGapSec === 60, '建议：开口不足 4 次不判「嫌吵」')
  const a6 = tasteAdvice({ ...emptyTaste(), sessions: 2, spoke: 20, engaged: 20 })
  check(a6.ok === false && a6.lookGapSec === 60, '建议：场次不足时哪怕全互动也先不调')
  const a7 = tasteAdvice({ ...emptyTaste(), sessions: 3, spoke: 0, engaged: 0 })
  check(a7.ok === true && a7.chatter === true && a7.lookGapSec === 60 && a7.sample === 3, '建议：没开过口 ⇒ 默认，sample=场次')

  const m1 = { ...emptyTaste(), spoke: 2, engaged: 1, sessions: 1, quietVotes: 1, lastAt: 100 }
  const m2 = { ...emptyTaste(), spoke: 3, engaged: 2, skipped: 1, sessions: 2, quietVotes: 2, lastAt: 200 }
  const mm = mergeTaste(m1, m2)
  check(mm.spoke === 5 && mm.engaged === 3 && mm.skipped === 1 && mm.sessions === 3 && mm.quietVotes === 3, 'mergeTaste：计数相加')
  check(mm.lastAt === 200 && mm.schema === TASTE_SCHEMA, 'mergeTaste：取较近时间戳、schema 正确')
  check(m1.spoke === 2 && m2.spoke === 3, 'mergeTaste：不修改入参')
  const mn = mergeTaste(null, m2)
  check(mn.spoke === 3 && mn.sessions === 2, 'mergeTaste：容忍空账本')
}

/* ══════════════════════════════════════════════════════════════════════════
 * 二、脚本化 fixture：4 组片子
 *    blocks 就是"剧本"：每段注明 luma / rms / 该有的标签。
 *    采样帧与音频窗由 blocks 生成，因此期望值是确定的、不依赖 ffmpeg。
 * ════════════════════════════════════════════════════════════════════════ */
const ACTION_DENSE_BLOCKS = Array.from({ length: 15 }, (_, i) => ({
  t0: 60 + i * 2, t1: 62 + i * 2, luma: 105, rms: -35, dense: true,
}))

const FIXTURES = [
  {
    name: '正常片', genre: '剧情', durationSec: 120, frameStepSec: 5,
    cuts: [30, 60, 90],
    blocks: [
      { t0: 0, t1: 30, luma: 150, rms: -45 },
      { t0: 30, t1: 60, luma: 22, rms: -50, events: ['dark'] },
      { t0: 60, t1: 90, luma: 130, rms: -10, events: ['loud'] },
      { t0: 90, t1: 120, luma: 160, rms: -44 },
    ],
    reminderQueries: [
      { t: 10, windowSec: 30 },
      { t: 10, windowSec: 15 },
      { t: 35, windowSec: 30 },
      { t: 65, windowSec: 60 },
      { t: 95, windowSec: 30 },
    ],
  },
  {
    name: '恐怖片', genre: '恐怖', durationSec: 180, frameStepSec: 5,
    cuts: [25, 55, 85, 115, 145],
    blocks: [
      { t0: 0, t1: 25, luma: 95, rms: -45 },
      { t0: 25, t1: 55, luma: 18, rms: -52, events: ['dark'] },
      { t0: 55, t1: 85, luma: 110, rms: -50 },
      { t0: 85, t1: 115, luma: 32, rms: -9, events: ['dark', 'loud'] },
      { t0: 115, t1: 145, luma: 100, rms: -7, events: ['loud'] },
      { t0: 145, t1: 180, luma: 120, rms: -42 },
    ],
    reminderQueries: [
      { t: 5, windowSec: 30 },
      { t: 30, windowSec: 30 },
      { t: 60, windowSec: 30 },
      { t: 90, windowSec: 10 },
      { t: 100, windowSec: 20 },
      { t: 150, windowSec: 40 },
    ],
  },
  {
    name: '动作片', genre: '动作', durationSec: 120, frameStepSec: 1,
    cuts: [20, 40, 60, ...Array.from({ length: 15 }, (_, i) => 62 + i * 2), 100],
    blocks: [
      { t0: 0, t1: 20, luma: 90, rms: -45 },
      { t0: 20, t1: 40, luma: 85, rms: -8, events: ['loud'] },
      { t0: 40, t1: 60, luma: 95, rms: -42 },
      ...ACTION_DENSE_BLOCKS,
      { t0: 90, t1: 100, luma: 105, rms: -36 },
      { t0: 100, t1: 120, luma: 100, rms: -45 },
    ],
    reminderQueries: [
      { t: 5, windowSec: 30 },
      { t: 45, windowSec: 30 },
      { t: 59, windowSec: 5 },
      { t: 61, windowSec: 60 },
      { t: 95, windowSec: 30 },
    ],
  },
  {
    name: '文艺片', genre: '剧情', durationSec: 300, frameStepSec: 10,
    cuts: [90, 210, 240],
    blocks: [
      { t0: 0, t1: 90, luma: 70, rms: -52 },
      { t0: 90, t1: 210, luma: 65, rms: -50 },
      { t0: 210, t1: 240, luma: 28, rms: -55, events: ['dark'] },
      { t0: 240, t1: 300, luma: 75, rms: -48 },
    ],
    reminderQueries: [
      { t: 60, windowSec: 160 },
      { t: 60, windowSec: 140 },
      { t: 215, windowSec: 30 },
      { t: 250, windowSec: 60 },
    ],
  },
]

/** 按剧本生成采样帧 / 音频窗（确定性，无随机）。 */
function samplesFor(fixture) {
  const frames = []
  const audio = []
  const step = fixture.frameStepSec
  const n = Math.floor(fixture.durationSec / step)
  for (let i = 0; i < n; i++) {
    const t = Math.round((i * step + step / 2) * 100) / 100
    const b = fixture.blocks.find((x) => t >= x.t0 && t < x.t1)
    if (!b) continue
    frames.push({ t, luma: b.luma, dark: b.luma < 45 ? 1 : 0 })
    audio.push({ t, rms: b.rms })
  }
  return { frames, audio }
}

function buildFixtureIndex(fixture) {
  const { frames, audio } = samplesFor(fixture)
  const index = buildIndex({
    meta: { title: fixture.name, genre: [fixture.genre], durationSec: fixture.durationSec, hasAudio: true },
    cuts: fixture.cuts,
    frames,
    audio,
    threshold: 0.08,
    builtAt: 1000,
  })
  return { index, frames, audio }
}

/** 剧本里某一段"应该"带哪些标签（顺序无关，比较集合）。 */
function expectedFlags(block) {
  const flags = []
  const events = new Set(block.events || [])
  if (events.has('dark')) flags.push('dark')
  if (events.has('loud')) flags.push('loud')
  if (block.dense) flags.push('dense')
  const len = block.t1 - block.t0
  if (len >= 20 && block.rms < -38 && block.luma > 60) flags.push('quiet')
  return flags
}

function truthOf(fixture) {
  const out = []
  for (const b of fixture.blocks) {
    for (const kind of b.events || []) out.push({ t0: b.t0, t1: b.t1, kind })
  }
  return out
}

/* ══════════════════════════════════════════════════════════════════════════
 * 三、构造索引 + 结构断言
 * ════════════════════════════════════════════════════════════════════════ */
for (const fixture of FIXTURES) {
  const { index, frames, audio } = buildFixtureIndex(fixture)
  fixture.index = index
  fixture.frames = frames
  fixture.audio = audio
  fixture.truth = truthOf(fixture)

  console.log(`\n── ${fixture.name}（${fixture.durationSec} 秒 / ${fixture.cuts.length} 个切点） ──`)
  check(index.schema === 'deskpet-movie-index/v1', `${fixture.name}：索引 schema 正确`)
  check(index.segments.length === fixture.cuts.length + 1, `${fixture.name}：切点把片子切成 ${fixture.cuts.length + 1} 段`)
  check(index.counts.frames === frames.length && index.counts.audio === audio.length, `${fixture.name}：采样帧 / 音频窗全部入索引`)

  const boundaries = index.segments.slice(0, -1).map((s) => s.t1)
  check(
    boundaries.length === fixture.cuts.length && fixture.cuts.every((c, i) => near(boundaries[i], c, 0.011)),
    `${fixture.name}：合成切点全部成为段边界`,
  )

  let flagsOk = true
  for (const seg of index.segments) {
    const mid = (seg.t0 + seg.t1) / 2
    const block = fixture.blocks.find((b) => mid >= b.t0 && mid < b.t1)
    const want = block ? expectedFlags(block) : []
    const got = seg.flags
    if (got.length !== want.length || want.some((k) => !got.includes(k))) {
      flagsOk = false
      console.log(`     段 ${seg.i} [${seg.t0}, ${seg.t1}] 实际 [${got.join(',') || 'normal'}] / 预期 [${want.join(',') || 'normal'}]`)
    }
  }
  check(flagsOk, `${fixture.name}：每段的 dark/loud/dense/quiet 标签都符合剧本`)

  let atOk = true
  for (let i = 0; i < fixture.blocks.length; i++) {
    const b = fixture.blocks[i]
    const seg = segmentAt(index, (b.t0 + b.t1) / 2)
    if (!seg || seg.i !== i) atOk = false
  }
  check(atOk, `${fixture.name}：segmentAt 能按时间定位到每一段`)
}

/* ══════════════════════════════════════════════════════════════════════════
 * 四、dark / loud 段检测准确度
 * ════════════════════════════════════════════════════════════════════════ */
function iou(a, b) {
  const inter = Math.max(0, Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0))
  const union = (a.t1 - a.t0) + (b.t1 - b.t0) - inter
  return union > 0 ? inter / union : 0
}

/** 按类别做事件级匹配（IoU >= 0.5 算命中）。 */
function matchEvents(preds, truths) {
  const used = new Set()
  let tp = 0
  for (const p of preds) {
    let best = -1
    let bestIou = 0
    for (let i = 0; i < truths.length; i++) {
      if (used.has(i) || truths[i].kind !== p.kind) continue
      const x = iou(p, truths[i])
      if (x > bestIou) { bestIou = x; best = i }
    }
    if (best >= 0 && bestIou >= 0.5) { used.add(best); tp += 1 }
  }
  const fp = preds.length - tp
  const fn = truths.length - tp
  const precision = preds.length ? tp / preds.length : 1
  const recall = truths.length ? tp / truths.length : 1
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
  return { tp, fp, fn, precision, recall, f1 }
}

function predictionsOf(index) {
  const out = []
  for (const seg of index.segments) {
    for (const kind of ['dark', 'loud']) {
      if (seg.flags.includes(kind)) out.push({ t0: seg.t0, t1: seg.t1, kind })
    }
  }
  return out
}

const total = { tp: 0, fp: 0, fn: 0 }
for (const fixture of FIXTURES) {
  fixture.metrics = matchEvents(predictionsOf(fixture.index), fixture.truth)
  total.tp += fixture.metrics.tp
  total.fp += fixture.metrics.fp
  total.fn += fixture.metrics.fn
}
total.precision = total.tp + total.fp ? total.tp / (total.tp + total.fp) : 1
total.recall = total.tp + total.fn ? total.tp / (total.tp + total.fn) : 1
total.f1 = total.precision + total.recall > 0
  ? (2 * total.precision * total.recall) / (total.precision + total.recall)
  : 0

console.log('\n── dark/loud 段检测 ──')
for (const fixture of FIXTURES) {
  const m = fixture.metrics
  console.log(`  ${fixture.name}：precision ${fmt(m.precision)} / recall ${fmt(m.recall)} / F1 ${fmt(m.f1)}（TP ${m.tp} / FP ${m.fp} / FN ${m.fn}）`)
  check(m.precision >= 0.9, `${fixture.name}：dark/loud precision ${fmt(m.precision)} ≥ 0.9`)
  check(m.recall >= 0.8, `${fixture.name}：dark/loud recall ${fmt(m.recall)} ≥ 0.8`)
}
console.log(`  总体：precision ${fmt(total.precision)} / recall ${fmt(total.recall)} / F1 ${fmt(total.f1)}（TP ${total.tp} / FP ${total.fp} / FN ${total.fn}）`)

/* ══════════════════════════════════════════════════════════════════════════
 * 五、提醒时机：precision（假阳 = 不该提醒却提醒）
 *    期望值来自剧本：窗口内是否有 dark/loud 段**将要开始**。
 * ════════════════════════════════════════════════════════════════════════ */
function evaluateReminders(fixture) {
  let tp = 0, fp = 0, tn = 0, fn = 0
  for (const q of fixture.reminderQueries) {
    const cur = segmentAt(fixture.index, q.t)
    /* 当前段是 quiet / dense 时设计上就该闭嘴；期望值跟着真实规则走 */
    const blockedByCurrent = Boolean(cur && (cur.kind === 'quiet' || cur.kind === 'dense'))
    const expected = !blockedByCurrent && fixture.truth.some((x) => x.t0 > q.t && x.t0 <= q.t + q.windowSec)
    const plan = planReminder(fixture.index, q.t, { enabled: true, quiet: false, windowSec: q.windowSec })
    const actual = plan.speak === true
    if (expected && actual) tp += 1
    else if (!expected && actual) fp += 1
    else if (!expected && !actual) tn += 1
    else fn += 1
    check(actual === expected, `${fixture.name} 提醒@${q.t}s（窗口 ${q.windowSec}s）：${expected ? '该提醒' : '该闭嘴'} ⇒ ${actual ? '提醒' : '闭嘴'}（${plan.reason}）`)
  }
  return { tp, fp, tn, fn }
}

console.log('\n── 提醒时机 ──')
const reminder = { tp: 0, fp: 0, tn: 0, fn: 0 }
for (const fixture of FIXTURES) {
  const r = evaluateReminders(fixture)
  reminder.tp += r.tp
  reminder.fp += r.fp
  reminder.tn += r.tn
  reminder.fn += r.fn
  console.log(`  ${fixture.name}：TP ${r.tp} / FP ${r.fp} / TN ${r.tn} / FN ${r.fn}`)
}
const reminderPrecision = reminder.tp + reminder.fp ? reminder.tp / (reminder.tp + reminder.fp) : 1
const reminderRecall = reminder.tp + reminder.fn ? reminder.tp / (reminder.tp + reminder.fn) : 1
console.log(`  提醒总体：precision ${fmt(reminderPrecision)} / recall ${fmt(reminderRecall)}（TP ${reminder.tp} / FP ${reminder.fp} / FN ${reminder.fn}）`)
check(reminderPrecision >= 0.9, `提醒 precision ${fmt(reminderPrecision)} ≥ 0.9`)

/* ══════════════════════════════════════════════════════════════════════════
 * 六、镜头切点召回（合成 cuts）
 * ════════════════════════════════════════════════════════════════════════ */
console.log('\n── 镜头切点召回 ──')
let expectedCuts = 0
let keptCuts = 0
for (const fixture of FIXTURES) {
  expectedCuts += fixture.cuts.length
  keptCuts += fixture.index.counts.cuts
  check(fixture.index.counts.cuts === fixture.cuts.length, `${fixture.name}：切点召回 ${fixture.index.counts.cuts}/${fixture.cuts.length}`)
  const sumCuts = fixture.index.segments.reduce((n, s) => n + s.cuts, 0)
  check(sumCuts === fixture.index.counts.cuts, `${fixture.name}：段内切点计数合计 ${sumCuts} = 总数 ${fixture.index.counts.cuts}`)
}
const cutRecall = expectedCuts ? keptCuts / expectedCuts : 1
console.log(`  合成切点召回：${keptCuts} / ${expectedCuts} = ${fmt(cutRecall)}`)

/* 切点清洗：过早 / 过晚 / 过近的切点应该被忽略，且不能误伤正常切点。 */
const dirty = buildIndex({
  meta: { durationSec: 120 },
  cuts: [0.1, 10, 10.1, 10.15, 60, 119.9],
  frames: [{ t: 5, luma: 100 }],
  audio: [],
})
check(dirty.counts.cuts === 2, '切点清洗：过早 / 过晚 / 过近的切点被正确忽略')
check(dirty.segments.length === 3 && dirty.segments[0].t1 === 10 && dirty.segments[1].t1 === 60, '切点清洗：保留的正常切点段边界正确')

/* ══════════════════════════════════════════════════════════════════════════
 * 七、验收门槛
 * ════════════════════════════════════════════════════════════════════════ */
console.log('\n── 验收门槛 ──')
const gate = (name, value, min) => {
  const passed = Number(value) + 1e-12 >= min
  check(passed, `${name} ${fmt(value)} ≥ ${min}`)
}
gate('dark/loud precision', total.precision, 0.9)
gate('dark/loud recall', total.recall, 0.8)
gate('提醒 precision', reminderPrecision, 0.9)
check(cutRecall >= 0.999, `镜头切点召回 ${fmt(cutRecall)} ≥ 0.999`)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
