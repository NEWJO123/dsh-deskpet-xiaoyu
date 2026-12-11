/**
 * tools/pet-tts-curve.mjs —— 合成耗时 vs 文本长度曲线（决定"每段切多长"）
 * ============================================================================
 * 2026-11-08 语音提速 Phase 2 之后发现的关键事实：
 *   worker 把"起 python + import edge_tts"（约 1.5~2.3 秒）消掉了，
 *   但**单次合成的绝对耗时**仍然是 1.7 秒起（16 字）——那部分是 edge-tts
 *   服务端的 WebSocket 握手 + 流式合成，跟文字长度只有弱相关。
 *
 * ⇒ 想让"第一声"快，唯一可控的杠杆是**第一段多长**。
 *   这个脚本量 10/20/30/40/60/70/100 字的实际耗时，用来定切分粒度。
 *
 * 用法：node tools/pet-tts-curve.mjs [--runs 3]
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
const runs = Math.max(1, Math.min(8, Number(args[args.indexOf('--runs') + 1]) || 3))

function findPython() {
  for (const spec of [['python'], ['py', '-3'], ['python3']]) {
    const r = spawnSync(spec[0], [...spec.slice(1), '--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true })
    if (r.status === 0) return { command: spec[0], args: spec.slice(1) }
  }
  return null
}
const py = findPython()
if (!py) { console.log('没有 python，跳过'); process.exit(0) }

const outDir = join(os.tmpdir(), 'pet-tts-curve')
try { rmSync(outDir, { recursive: true, force: true }) } catch { }
mkdirSync(outDir, { recursive: true })

const w = createTtsWorker({ python: py.command, args: py.args, scriptPath: join(here, 'pet-tts-worker.py'), log: () => { } })
await w.warm()

/* 语料要**各不相同**（否则命中磁盘同名文件，量到的是缓存） */
const SENT = [
  '小鱼今天在窗边看云。',
  '风把窗帘吹起来又放下。',
  '她觉得这样的下午很适合说说话。',
  '不过话说回来，你今天是不是有点累。',
  '先歇会儿也行，我在这儿陪着你。',
  '刚才那个报错其实不难，就是有个变量没传进去。',
  '要不要我帮你翻一下具体在哪个文件里。',
  '反正也不急，你说了算。',
]
function mk(n, tag) {
  let s = `第${tag}组。`
  let i = 0
  while (s.length < n) s += SENT[i++ % SENT.length]
  return s.slice(0, n - 1) + '。'
}

console.log('合成耗时 vs 文本长度（常驻 worker，已排除冷启动）\n')
console.log('  字数 |  平均  |  最小~最大   | 首声可用？')
console.log('  -----|--------|--------------|----------')
const rows = []
for (const n of [10, 20, 30, 40, 60, 70, 100]) {
  const times = []
  for (let i = 0; i < runs; i++) {
    const t = Date.now()
    const r = await w.synthesize({
      text: mk(n, `${n}-${i}`), voice: 'zh-CN-XiaoyiNeural',
      mp3Path: join(outDir, `c${n}-${i}.mp3`), srtPath: join(outDir, `c${n}-${i}.srt`), timeoutMs: 30_000,
    })
    const ms = Date.now() - t
    if (r.ok) times.push(ms)
    else console.log(`  ${n} 字 #${i + 1} 失败：${String(r.error).slice(0, 60)}`)
  }
  if (!times.length) { console.log(`  ${String(n).padStart(4)} | 全失败`); continue }
  const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length)
  rows.push({ n, avg, min: Math.min(...times), max: Math.max(...times) })
  console.log(`  ${String(n).padStart(4)} | ${String(avg).padStart(5)}ms | ${String(Math.min(...times)).padStart(5)}~${String(Math.max(...times)).padStart(5)}ms | ${avg <= 1000 ? '✅ 是' : '❌ 否（>' + avg + 'ms）'}`)
}

w.dispose()
try { rmSync(outDir, { recursive: true, force: true }) } catch { }

console.log('\n结论：')
if (!rows.length) { console.log('  一条都没量到（网络/edge-tts 有问题）'); process.exit(0) }
const minRow = rows.reduce((a, b) => (a.avg <= b.avg ? a : b))
console.log(`  最短的一段（${minRow.n} 字）平均也要 ${minRow.avg}ms ⇒ edge-tts 服务端握手是固定成本，切再短也压不到 1000ms 以内。`)
const fit = rows.filter((r) => r.avg <= 1500)
if (fit.length) console.log(`  ≤1500ms 的段长上限：${Math.max(...fit.map((r) => r.n))} 字（这段长以内首声基本能压在 1.5 秒）`)
else console.log('  所有段长都 >1500ms。')
