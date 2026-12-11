/**
 * tools/pet-tts-first-chunk.mjs —— 首段长度 vs 首声延迟（决定 firstMaxChars）
 * ============================================================================
 * 2026-11-08 实测结论：
 *   · worker 已经消掉 python 冷启动（2.3s → 0）
 *   · 但 edge-tts **服务端 WebSocket 握手 + 流式合成**有固定成本 ≈1.3~2s
 *   · 所以"第一声"快不快，几乎只取决于**第一段有多长**
 *
 * 这个脚本量 20/30/40/50/70 字的实际耗时分布，用来定"第一段切多短"。
 *
 * 用法：node tools/pet-tts-first-chunk.mjs [--runs 5]
 * ============================================================================
 */
import { mkdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTtsWorker } from '../lib/pet-tts.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const ai = args.indexOf('--runs')
const runs = Math.max(1, Math.min(10, Number(ai >= 0 ? args[ai + 1] : 5) || 5))

function findPython() {
  for (const spec of [['python'], ['py', '-3'], ['python3']]) {
    const r = spawnSync(spec[0], [...spec.slice(1), '--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true })
    if (r.status === 0) return { command: spec[0], args: spec.slice(1) }
  }
  return null
}
const py = findPython()
if (!py) { console.log('没有 python，跳过'); process.exit(0) }

const outDir = join(os.tmpdir(), 'pet-tts-first-chunk')
try { rmSync(outDir, { recursive: true, force: true }) } catch { }
mkdirSync(outDir, { recursive: true })

const w = createTtsWorker({ python: py.command, args: py.args, scriptPath: join(here, 'pet-tts-worker.py'), log: () => { } })
await w.warm()

/* 每句都不同（否则命中磁盘缓存，量到的是 0ms） */
const SENT = [
  '小鱼今天在窗边看云。', '风把窗帘吹起来又放下。', '她觉得这样很好。',
  '不过你今天是不是有点累。', '先歇会儿也行。', '我在这儿陪着你。',
  '刚才那个报错不难。', '就是有个变量没传进去。', '要不要我帮你翻一下。',
]
const mk = (n, tag) => {
  let s = `第${tag}组。`
  let i = 0
  while (s.length < n) s += SENT[i++ % SENT.length]
  return s.slice(0, n - 1) + '。'
}

console.log('首段长度 vs 首声延迟（常驻 worker，每格取中位数）\n')
console.log('  字数 |  中位  |  最小  |  ≤1500ms 概率')
console.log('  -----|--------|--------|--------------')
const rows = []
for (const n of [20, 30, 40, 50, 70]) {
  const times = []
  for (let i = 0; i < runs; i++) {
    const t = Date.now()
    const r = await w.synthesize({
      text: mk(n, `${n}-${i}`), voice: 'zh-CN-XiaoyiNeural',
      mp3Path: join(outDir, `f${n}-${i}.mp3`), srtPath: join(outDir, `f${n}-${i}.srt`), timeoutMs: 30_000,
    })
    if (r.ok) times.push(Date.now() - t)
  }
  if (!times.length) { console.log(`  ${String(n).padStart(4)} | 全失败`); continue }
  const sorted = [...times].sort((a, b) => a - b)
  const med = sorted[Math.floor(sorted.length / 2)]
  const min = sorted[0]
  const fast = Math.round((times.filter((x) => x <= 1500).length / times.length) * 100)
  rows.push({ n, med, min, fast })
  console.log(`  ${String(n).padStart(4)} | ${String(med).padStart(5)}ms | ${String(min).padStart(5)}ms | ${String(fast).padStart(3)}%`)
}

w.dispose()
try { rmSync(outDir, { recursive: true, force: true }) } catch { }

console.log('\n结论：')
if (!rows.length) { console.log('  一条都没量到'); process.exit(0) }
const best = rows.reduce((a, b) => (a.med <= b.med ? a : b))
console.log(`  中位最快的是 ${best.n} 字（${best.med}ms）`)
const good = rows.filter((r) => r.fast >= 50)
if (good.length) {
  console.log(`  ≥50% 概率在 1.5s 内的最大段长：${Math.max(...good.map((r) => r.n))} 字`)
} else {
  console.log('  没有任何段长能稳定在 1.5s 内 —— edge-tts 服务端成本就是这么高。')
}
