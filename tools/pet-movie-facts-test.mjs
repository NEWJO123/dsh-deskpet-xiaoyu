// tools/pet-movie-facts-test.mjs —— 看得见清单 → 多角度台词的事实闸
import { buildFactPack, buildMovieKnowledge, buildShotBatchQuestion, filterPerformanceLines } from '../lib/pet-movie-performance.mjs'

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

console.log('电影看得见清单 + 多角度事实闸（离线）\n')

const beat = {
  id: 'shot-1', t0: 10, t1: 13, kind: 'normal', importance: 0.6, motionScore: 0.7,
  facts: [
    { id: 'f1', type: 'person', text: '红发女孩，白裙子' },
    { id: 'f2', type: 'object', text: '蓝色杯子' },
    { id: 'f3', type: 'action', text: '手从桌边抬到胸口' },
  ],
}
const fp = buildFactPack(beat)
check(fp.facts.some((f) => f.id === 'f1') && fp.facts.some((f) => f.id === 'f2'), '事实包保留结构化 facts 的 id')

const items = [
  { factId: 'f1', angle: 'see', text: '红发白裙的姑娘抬眼看了下' },
  { factId: 'f2', angle: 'see', text: '蓝杯子举到胸口了' },
  { factId: 'f3', angle: 'change', text: '刚还在桌边，这一下抬起来了' },
  { factId: 'f1', angle: 'joke', text: '白裙子配蓝杯子，挺讲究' }, // 蓝杯子属于 f2，单 factId f1 应丢
  { factId: 'f1', angle: 'joke', text: '白裙子配黑帽子，挺讲究' }, // 黑帽子不在 facts，应丢
]
const out = filterPerformanceLines(items, { beat, factPack: fp, recentLines: [], max: 20, density: 'normal' })
check(out.includes('红发白裙的姑娘抬眼看了下'), '正确 fact 的句子保留')
check(out.includes('蓝杯子举到胸口了'), '具体物体事实保留')
check(out.includes('刚还在桌边，这一下抬起来了'), '变化事实保留')
check(!out.some((x) => x.includes('白裙子配蓝杯子')), '串到另一个 fact 的物体被丢')
check(!out.some((x) => x.includes('黑帽子')), '清单里没有的黑帽子被丢')

const prompt = buildShotBatchQuestion([beat], { persona: { name: '小鱼' }, density: 'normal' })
check(prompt.includes('f1:红发女孩') && prompt.includes('f2:蓝色杯子'), '多角度 prompt 把每条 fact 带 id 喂给模型')
check(prompt.includes('factId') && prompt.includes('每一个具体东西'), '多角度 prompt 要求 factId + 全量事实')
check(!prompt.includes('视频标题'), '主方案 prompt 不带标题（防止拿外部知识编画面）')

const knowledge = buildMovieKnowledge({
  mode: 'snapshot', meta: { durationSec: 6 },
  segments: [
    { i: 0, t0: 0, t1: 3, kind: 'normal', sampleT: 0.5 },
    { i: 1, t0: 3, t1: 6, kind: 'normal', sampleT: 3.5 },
  ],
  cells: [
    { cellId: 0, time: 0.5, label: '红发女孩', note: '', facts: [{ id: 'f1', text: '红发女孩，白裙子' }] },
    { cellId: 1, time: 1.5, label: '蓝杯子', note: '', facts: [{ id: 'f1', text: '蓝色杯子' }] },
    { cellId: 2, time: 2.5, label: '抬手', note: '', facts: [{ id: 'f1', text: '手抬起来' }] },
  ],
}, { maxBeatSec: 3 })
check(Array.isArray(knowledge.beats[0]?.facts) && knowledge.beats[0].facts.length >= 3, '一个 beat 合并多个格子的 facts（不再只标中点一格）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
