/**
 * tools/pet-movie-smart-bench.mjs —— “三帧/事件链” vs “游戏模式单帧基线”离线对比
 * ============================================================================
 * 不跑 ffmpeg、不调模型、不联网：用脚本化 fixture 模拟两种看法的可见范围。
 * 基线：每 10 秒只看一帧（像游戏模式单帧实时看）。
 * 智能：用切点 + 1 秒采样 + 事件链（本地规则）把短事件捞出来。
 * 输出 precision / recall / F1 / 提升，并打印每个 fixture 的对照。
 * ============================================================================
 */
import { buildIndex } from '../lib/pet-movie-index.mjs'
import { eventsFromIndex, compareTagPredictions } from '../lib/pet-movie-smart.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => { if (v) ok(m); else bad(m); return Boolean(v) }

const round = (v) => Math.round(Number(v) * 1000) / 1000
const FIXTURES = [
  {
    name: '恐怖片：两次 2 秒暗场',
    duration: 120, step: 1,
    cuts: [10, 12, 40, 42, 80],
    blocks: [
      { t0: 0, t1: 10, luma: 140, rms: -45, tags: [] },
      { t0: 10, t1: 12, luma: 20, rms: -50, tags: ['dark'] },
      { t0: 12, t1: 40, luma: 135, rms: -45, tags: [] },
      { t0: 40, t1: 42, luma: 18, rms: -50, tags: ['dark'] },
      { t0: 42, t1: 80, luma: 140, rms: -45, tags: [] },
      { t0: 80, t1: 82, luma: 110, rms: -8, tags: ['loud'] },
      { t0: 82, t1: 120, luma: 130, rms: -42, tags: [] },
    ],
  },
  {
    name: '动作片：2 秒快切段',
    duration: 90, step: 1,
    cuts: [20, 22, 50, 52, 70],
    blocks: [
      { t0: 0, t1: 20, luma: 100, rms: -40, tags: [] },
      { t0: 20, t1: 22, luma: 90, rms: -35, tags: ['dense'] },
      { t0: 22, t1: 50, luma: 100, rms: -40, tags: [] },
      { t0: 50, t1: 52, luma: 95, rms: -10, tags: ['loud'] },
      { t0: 52, t1: 90, luma: 100, rms: -40, tags: [] },
    ],
  },
  {
    name: '正常片：没有事件',
    duration: 90, step: 2,
    cuts: [30, 60],
    blocks: [
      { t0: 0, t1: 30, luma: 130, rms: -42, tags: [] },
      { t0: 30, t1: 60, luma: 120, rms: -40, tags: [] },
      { t0: 60, t1: 90, luma: 125, rms: -41, tags: [] },
    ],
  },
]

function buildFixture(f) {
  const frames = []
  const audio = []
  for (let t = 0; t < f.duration; t += f.step) {
    const b = f.blocks.find((x) => t >= x.t0 && t < x.t1)
    if (!b) continue
    frames.push({ t, luma: b.luma, dark: b.luma < 45 ? 1 : 0 })
    audio.push({ t, rms: b.rms })
  }
  const index = buildIndex({
    meta: { title: f.name, durationSec: f.duration, hasAudio: true },
    cuts: f.cuts, frames, audio, threshold: 0.08, builtAt: 1,
  })
  return index
}

/** 游戏模式基线：每 baselineSec 只看一个采样点（midpoint 所在 block）。
 *  默认 5 秒，对齐 petGameLookGapSec 的默认节奏；短事件本来就容易被单帧错过。 */
function baselineTags(f, baselineSec = 5) {
  const out = []
  for (let t = baselineSec / 2; t < f.duration; t += baselineSec) {
    const b = f.blocks.find((x) => t >= x.t0 && t < x.t1)
    if (!b) continue
    if (b.luma < 45) out.push('dark')
    if (b.rms > -18) out.push('loud')
  }
  return out
}

function expectedTags(f) {
  const out = []
  for (const b of f.blocks) for (const t of b.tags) out.push(t)
  return out
}

function smartTags(index) {
  const out = []
  for (const ev of eventsFromIndex(index)) {
    if (ev.type === 'dark') out.push('dark')
    if (ev.type === 'loud') out.push('loud')
    if (ev.type === 'action') out.push('dense')
  }
  return out
}

console.log('电影智能弹幕：三帧/事件链 vs 单帧基线\n')
let allExpected = []
let allBaseline = []
let allSmart = []
for (const f of FIXTURES) {
  const index = buildFixture(f)
  const exp = expectedTags(f)
  const base = baselineTags(f)
  const smart = smartTags(index)
  allExpected = allExpected.concat(exp)
  allBaseline = allBaseline.concat(base)
  allSmart = allSmart.concat(smart)
  const cmp = compareTagPredictions(exp, base, smart)
  console.log(`── ${f.name} ──`)
  console.log(`   期望 ${exp.join(',') || '(无)'} | 单帧 ${base.join(',') || '(无)'} | 智能 ${smart.join(',') || '(无)'}`)
  check(cmp.smart.f1 >= cmp.baseline.f1, `${f.name}：智能 F1 不低于单帧基线（${cmp.baseline.f1} → ${cmp.smart.f1}）`)
  check(cmp.smart.precision >= 0.8 || exp.length === 0, `${f.name}：智能 precision ≥0.8（${cmp.smart.precision}）`)
  check(cmp.smart.recall >= 0.8 || exp.length === 0, `${f.name}：智能 recall ≥0.8（${cmp.smart.recall}）`)
}

const total = compareTagPredictions(allExpected, allBaseline, allSmart)
console.log('\n── 总体 ──')
console.log(`   单帧基线：precision ${round(total.baseline.precision)} / recall ${round(total.baseline.recall)} / F1 ${round(total.baseline.f1)}`)
console.log(`   智能事件链：precision ${round(total.smart.precision)} / recall ${round(total.smart.recall)} / F1 ${round(total.smart.f1)}`)
console.log(`   F1 提升：${round(total.liftF1)}`)
check(total.smart.f1 > total.baseline.f1, '总体：智能事件链 F1 高于单帧基线')
check(total.liftF1 > 0, '总体：F1 有正提升')
check(total.smart.recall >= total.baseline.recall, '总体：召回不低于单帧基线')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
