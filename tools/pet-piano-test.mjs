// tools/pet-piano-test.mjs —— 谱面解析 / batch 展开 / 和弦拒绝 / 内置曲目
import assert from 'node:assert/strict'
import { normalizeSheet, buildBatches, DEMO_TWINKLE, NOTE_KEYS } from '../lib/pet-piano.mjs'

let pass = 0
const ok = (n) => { pass++; console.log('  ✓ ' + n) }
const section = (s) => console.log('\n== ' + s + ' ==')

section('谱面规范化')
const s = normalizeSheet({ bpm: 100, notes: [{ keys: ['A'], beat: 1, beats: 0.5 }, { key: 's', beat: 0, beats: 1 }] })
assert.equal(s.bpm, 100)
assert.equal(s.notes.length, 2)
assert.equal(s.notes[0].keys[0], 's') // 按 beat 排序
assert.equal(s.notes[0].beat, 0)
ok('按 beat 排序 + key/keys 兼容')
assert.throws(() => normalizeSheet({ notes: [{ beat: 0 }] }), /keys/)
ok('无键音符报错')
assert.throws(() => normalizeSheet({ notes: [{ keys: ['a'], beat: -1 }] }), /beat/)
ok('非法 beat 报错')

section('batch 展开')
const b = buildBatches({ bpm: 100, notes: [{ keys: ['a'], beat: 0, beats: 0.5 }, { keys: ['g'], beat: 0.5, beats: 0.5 }] })
assert.equal(b.noteCount, 2)
assert.ok(b.entries.some((e) => e.command === 'press' && e.args.combo === 'a'))
assert.ok(b.entries.some((e) => e.command === 'press' && e.args.combo === 'g'))
assert.ok(b.entries.some((e) => e.command === 'wait' && e.args.ms === 300))
ok('单音展开成 press + wait')

const chord = { bpm: 100, notes: [{ keys: ['a', 's', 'd'], beat: 0, beats: 1 }] }
assert.throws(() => buildBatches(chord), /和弦/)
ok('simple 模式拒绝和弦（明确让人走 native）')

const mouse = buildBatches(chord, { mousePoints: { a: [10, 20], s: [30, 40], d: [50, 60] } })
assert.equal(mouse.entries.filter((e) => e.command === 'mouse-click').length, 3)
ok('鼠标钢琴可点多个键（仍是单音/顺序，不是同时按住）')

section('内置曲目')
const tw = buildBatches(DEMO_TWINKLE)
assert.equal(tw.noteCount, 30)
assert.ok(tw.batches.length >= 1)
assert.ok(tw.entries.filter((e) => e.command === 'press').length === 30)
ok('小星星 30 个音、全部展开')
/* 🔴 2026-11-12 主人：「看b站视频时按 u/j 会自动播放暂停，不管在什么界面都有反应」。
 *   根因：钢琴用 keybd_event 向**整个系统**发键，而 j/k/l/u 是播放器快捷键。
 *   ⇒ 这条守的是"音阶里绝不能再出现播放器快捷键"。 */
assert.ok(NOTE_KEYS.includes('a') && NOTE_KEYS.includes('h'))
ok('NOTE_KEYS 映射表存在')
{
  const { RESERVED_KEYS } = await import('../lib/pet-piano.mjs')
  const bad = ['j', 'k', 'l', 'u'].filter((k) => NOTE_KEYS.includes(k))
  assert.ok(bad.length === 0, '音阶里还有播放器快捷键：' + bad.join(','))
  ok('音阶里没有 j/k/l/u（不会误触播放器播放暂停）')
  assert.ok(Array.isArray(RESERVED_KEYS) && RESERVED_KEYS.length === 4)
  ok('RESERVED_KEYS 明确列出禁用的 4 个键（防以后加回去）')
  assert.ok(NOTE_KEYS.length >= 12)
  ok(`音阶仍然够用（${NOTE_KEYS.length} 个键）`)
}

console.log(`\n全部通过：${pass} 项`)
