/**
 * tools/pet-tts-worker-bench.mjs —— 直接量**常驻 worker 本身**的合成延迟
 * ============================================================================
 * 为什么要单独量它：/pet/tts 那条路还叠了 HTTP、清洗、缓存、3 路并发道，
 * 想判断"2~3 秒到底还剩在哪"，必须把 worker 单独拎出来量。
 *
 * 用法：node tools/pet-tts-worker-bench.mjs [--runs 3]
 * ============================================================================
 */
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTtsWorker } from '../lib/pet-tts.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const runs = Math.max(1, Math.min(10, Number(args[args.indexOf('--runs') + 1]) || 3))

function findPython() {
  for (const spec of [['python'], ['py', '-3'], ['python3']]) {
    const r = spawnSync(spec[0], [...spec.slice(1), '--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true })
    if (r.status === 0) return { command: spec[0], args: spec.slice(1) }
  }
  return null
}
const py = findPython()
if (!py) { console.log('没有 python，跳过'); process.exit(0) }

const outDir = join(os.tmpdir(), 'pet-tts-worker-bench')
try { rmSync(outDir, { recursive: true, force: true }) } catch { }
mkdirSync(outDir, { recursive: true })

const w = createTtsWorker({
  python: py.command, args: py.args,
  scriptPath: join(here, 'pet-tts-worker.py'),
  log: () => { },
})

const POOL = '小鱼今天在窗边看云，风把窗帘吹起来又放下，她觉得这样的下午很适合说说话。'
const mk = (n) => {
  let s = ''
  while (s.length < n) s += POOL
  return s.slice(0, n)
}

console.log('常驻 worker 直接测量（不含 HTTP / 清洗 / 缓存）\n')
const t0 = Date.now()
const warmOk = await w.warm()
console.log(`  启动 + import edge_tts：${Date.now() - t0}ms（ok=${warmOk}，版本 ${w.state().version}）\n`)

for (const n of [16, 70, 150, 300]) {
  const times = []
  for (let i = 0; i < runs; i++) {
    const mp3 = join(outDir, `w${n}-${i}.mp3`)
    const srt = join(outDir, `w${n}-${i}.srt`)
    const t = Date.now()
    const r = await w.synthesize({ text: mk(n), voice: 'zh-CN-XiaoyiNeural', mp3Path: mp3, srtPath: srt, timeoutMs: 30_000 })
    const ms = Date.now() - t
    if (r.ok) {
      let size = 0
      try { size = statSync(mp3).size } catch { }
      times.push(ms)
      console.log(`  ${String(n).padStart(3)} 字 #${i + 1}: ✅ ${ms}ms（worker 自报 ${r.ms}ms，${size} 字节）`)
    } else {
      console.log(`  ${String(n).padStart(3)} 字 #${i + 1}: ❌ ${ms}ms ${String(r.error).slice(0, 80)}`)
    }
  }
  if (times.length) {
    const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length)
    console.log(`  → ${n} 字平均 ${avg}ms（${Math.min(...times)}~${Math.max(...times)}ms）\n`)
  }
}

w.dispose()
try { rmSync(outDir, { recursive: true, force: true }) } catch { }
