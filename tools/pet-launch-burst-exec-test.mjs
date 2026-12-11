/**
 * tools/pet-launch-burst-exec-test.mjs —— 启动弹幕执行器（假时钟真跑）
 * 守：逐条发、不同时喷完、cancel 后不再发。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const source = readFileSync(join(root, 'tools', 'pet-page', 'launch-burst.js'), 'utf8')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

let clock = 0
const timers = new Map()
let nextId = 1
const sandbox = {
  console,
  window: {},
  performance: { now: () => clock },
  Date,
  setTimeout(fn, ms) {
    const id = nextId++
    timers.set(id, { at: clock + Math.max(0, Number(ms) || 0), fn })
    return id
  },
  clearTimeout(id) { timers.delete(id) },
}
const ctx = vm.createContext(sandbox)
vm.runInContext(source, ctx)
const LB = sandbox.window.LaunchBurst

function advance(ms) {
  const end = clock + ms
  for (let guard = 0; guard < 10000; guard++) {
    const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)
    if (!due.length) break
    const [id, t] = due[0]
    timers.delete(id)
    clock = t.at
    try { t.fn() } catch (e) { bad('定时器回调抛错：' + e.message); break }
  }
  clock = end
}

console.log('启动弹幕执行器（假时钟真跑）\n')
const plan = {
  burstId: 'test', mode: 'full', durationMs: 5000, at: Date.now(),
  items: Array.from({ length: 12 }, (_, i) => ({ at: i * 100, text: '第' + i + '条', form: 'scroll', lane: i % 9, fs: 20, holdMs: 0 })),
}
const spawns = []
const sink = { spawn(item) { spawns.push({ at: clock, text: item.text }); return true }, clear() { } }
const started = LB.run(plan, sink)
check(started === true, 'run 返回 true')
advance(350)
check(spawns.length > 0 && spawns.length < 12, `不是一瞬间全部出来（350ms 只发了 ${spawns.length} 条）`)
const gaps = spawns.slice(1).map((x, i) => x.at - spawns[i].at)
check(gaps.every((g) => g >= 40), '相邻发射至少隔约 40ms')
advance(6000)
check(spawns.length === 12, `最终全部发完（${spawns.length}/12）`)
check(LB.state().running === false, '结束后 running=false')
const before = spawns.length
LB.run({ ...plan, burstId: 'test2' }, sink)
advance(100)
LB.cancel('test')
const afterCancel = spawns.length
advance(1000)
check(spawns.length === afterCancel, 'cancel 后不再发射')
check(before >= 0 && afterCancel >= before, '计数正常')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
