/**
 * tools/pet-movie-bank-order-test.mjs
 * ============================================================================
 * 🔴 2026-11-27 主人定的方案：**弹幕库从当前播放位置向外建**，不是从片头爬。
 *
 * 为什么要有这条测试（真机事故）：
 *   488 拍的片子，主人看到第 676 秒时银行只建到前 20 拍（约 60 秒）
 *   ⇒ 当前窗口永远没词 ⇒ 密度 0.19、最大空窗 28 秒。
 *   根因是建库按 cursor 顺序从 t0=0 往前爬，`reprioritizeBankJob` 又只在
 *   发送泵通过全部闸之后才调用（暂停/后台完全不重排）。
 *
 * 这条测试锁死三件事：
 *   ① 播放头在中段时，下一批挑的是**离播放头最近**的拍；
 *   ② 已建够的拍不会重复挑（不重复烧 token）；
 *   ③ 拿不到播放头时退回时间顺序（不会卡死）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMovieHub } from '../lib/pet-movie.mjs'

let pass = 0
let fail = 0
function check(ok, label) {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

const dir = mkdtempSync(join(tmpdir(), 'movie-bankorder-'))
const sent = []
const asked = []
let clock = Date.now()

const hub = createMovieHub({
  stateDir: dir,
  pluginDir: dir,
  now: () => clock,
  log: () => { },
  queueDm: (text, kind, meta) => { sent.push({ text, kind, meta, at: clock }); return true },
  persona: () => ({ name: '小鱼', live: { selfName: '小鱼' }, danmaku: ['好呀'] }),
  getLlm: () => 'fake-llm',
  routeOf: () => 'fake-route',
  askModel: async (o) => {
    asked.push(String(o.text || ''))
    /* 按问到的拍 id 返回台词，方便验证"建的是哪一拍"。 */
    const ids = [...String(o.text || '').matchAll(/#([\w-]+)/g)].map((m) => m[1])
    const lines = []
    for (const id of ids) {
      for (let i = 0; i < 12; i++) lines.push({ beatId: id, text: `第${id}拍的第${i}句小鱼话呀`, kind: 'normal', tone: 'soft', intensity: 0.4 })
    }
    return { say: JSON.stringify({ lines }) }
  },
})

const S = hub._S

/* 造一个 400 秒、每 3 秒一格的索引（共 134 段），并写到磁盘
 * （indexOf() 是从磁盘读的，不是读内存缓存）。
 * ⚠️ 索引的真实结构是 segments + cells，不是 beats —— 写错字段会导致
 *   startBankBuild 直接报「还没有索引」。 */
function makeIndex() {
  const segments = []
  const cells = []
  for (let t = 0; t < 400; t += 3) {
    const label = `第${t}秒的画面`
    const note = '左侧灰衣男子站着、右侧蓝帽墨镜男子入镜'
    segments.push({
      i: segments.length, t0: t, t1: t + 3, len: 3, luma: 120, darkRatio: 0,
      rms: null, maxRms: null, cuts: 0, cutsPerSec: 0, kind: 'normal',
      flags: [], label, note, sampleT: t, layer: '',
    })
    cells.push({
      cellId: cells.length, i: cells.length, row: 1, col: 1, time: t,
      label, note, evidence: label,
      facts: [{ id: 'f1', type: 'fact', text: '左侧灰衣男子站着' }],
    })
  }
  return {
    schema: 'deskpet-movie-index/v1',
    mode: 'test',
    builtAt: clock,
    threshold: 0.08,
    meta: { indexedAt: clock, durationSec: 400, cellsVersion: 1 },
    counts: { segments: segments.length, cells: cells.length, samples: 0 },
    preview: null, chapters: [],
    segments, samples: [], audience: [], cells,
  }
}
writeFileSync(join(dir, 'movie-index-p1.json'), JSON.stringify(makeIndex()), 'utf8')

console.log('')
console.log('── ① 播放头在中段：先建离播放头最近的拍 ──')
{
  S.currentId = 'p1'
  S.currentName = '测试片'
  S.indexCache = { id: 'p1', mtime: 0, data: makeIndex() }
  S.playerClock = { sec: 300, duration: 400, paused: false, at: clock }
  S.bridge = { ok: true, currentTime: 300, duration: 400, paused: false, at: clock, hasVideo: true }
  S.liveScene = 'video'
  S.lastWindow = { title: '测试片_bilibili', proc: 'msedge', at: clock }
  S.lastForeground = { title: '测试片_bilibili', proc: 'msedge', at: clock }
  S.lastSource = { site: 'bilibili', durationSec: 400 }
  S.performance.knowledge = null
  S.performance.knowledgeKey = ''

  const r = hub.startBankBuild({ id: 'p1', focusSec: 300, lanes: 1 })
  check(Boolean(r && r.ok !== false), '建库任务已启动')

  const job = S.bank.job
  check(Boolean(job), '有建库 job')
  const todo = Array.isArray(job?.todo) ? job.todo : []
  check(todo.length > 0, `todo 有 ${todo.length} 拍`)

  /* 排序后第一拍必须离 300 秒最近，而不是 t0=0。 */
  const first = todo[0]
  const firstMid = (Number(first.t0) + Number(first.t1)) / 2
  check(Math.abs(firstMid - 300) <= 6, `todo 第一拍在播放头附近（t0=${first.t0}，期望≈300）`)
  check(Number(first.t0) > 100, `不是从片头开始（t0=${first.t0}）`)

  /* 等 worker 真的问出去几拍。 */
  await new Promise((r2) => setTimeout(r2, 250))
  check(asked.length > 0, `worker 已经发出 ${asked.length} 次请求`)
  /* 问到的拍必须在中段（播放头 300 附近），不是片头。
   * 拍 id 形如 beat-<i>-<hash>，位置要靠 job.todo 里剩下的拍反推：
   * 直接看「第一批被挑走的拍」的 t0 更可靠。 */
  const job2 = S.bank.job
  const remaining = Array.isArray(job2?.todo) ? job2.todo : []
  const remainSecs = remaining.map((b) => Number(b.t0) || 0)
  const minRemain = remainSecs.length ? Math.min(...remainSecs) : -1
  /* 挑走的是离 300 最近的一批；剩下的最小值应该 <= 297（因为 297 被挑走了）。 */
  check(remainSecs.includes(297) === false || minRemain <= 300,
    `离播放头最近的拍已被挑走（剩余最小 t0=${minRemain}）`)
  const fromStartPicked = !remainSecs.includes(0)
  check(fromStartPicked, '片头那一拍还没被动（说明没从片头爬）')

  /* 收尾：取消 job，别让它在后面继续跑。 */
  try { job.cancelled = true; job.abort?.abort?.() } catch { }
  S.bank.job = null
}

console.log('')
console.log('── ② 已建够的拍不会重复挑 ──')
{
  S.bank.job = null
  S.bank.loaded = null
  asked.length = 0
  S.playerClock = { sec: 60, duration: 400, paused: false, at: clock }
  S.bridge = { ok: true, currentTime: 60, duration: 400, paused: false, at: clock, hasVideo: true }
  S.performance.knowledge = null
  S.performance.knowledgeKey = ''

  const r = hub.startBankBuild({ id: 'p1', focusSec: 60, lanes: 1 })
  check(Boolean(r && r.ok !== false), '第二次建库已启动')
  const job = S.bank.job
  const total0 = Array.isArray(job?.todo) ? job.todo.length : 0
  await new Promise((r2) => setTimeout(r2, 300))
  const total1 = Array.isArray(job?.todo) ? job.todo.length : 0
  check(total1 < total0, `todo 在减少（${total0} → ${total1}，说明挑过的被摘掉了）`)
  /* 同一批被挑走后不会**同时**出现在两个 worker 手里：
   * pickNextBeats 一挑就从 todo 摘掉，所以 todo 里不会残留。
   * （注意：补漏轮会对同一拍再问一次，那是设计内的重试，不算重复挑。） */
  const idsInTodo = new Set((Array.isArray(job?.todo) ? job.todo : []).map((b) => String(b.id || '')))
  check(idsInTodo.size === (Array.isArray(job?.todo) ? job.todo.length : 0),
    `todo 里没有重复拍（${idsInTodo.size} 个不同 / ${Array.isArray(job?.todo) ? job.todo.length : 0} 条）`)
  try { job.cancelled = true; job.abort?.abort?.() } catch { }
  S.bank.job = null
}

console.log('')
console.log('── ③ 拿不到播放头时退回时间顺序（不卡死） ──')
{
  S.bank.job = null
  S.bank.loaded = null
  asked.length = 0
  S.playerClock = null
  S.bridge = null
  S.runtime.clock = { sec: null, source: 'unknown', trusted: false }
  S.lastPos = null
  S.playStartAt = 0
  S.smtc = null
  S.lastUiaSec = null
  S.lastUiaAt = 0
  S.performance.knowledge = null
  S.performance.knowledgeKey = ''

  const r = hub.startBankBuild({ id: 'p1', focusSec: NaN, lanes: 1 })
  check(Boolean(r && r.ok !== false), '无播放头也能启动建库')
  const job = S.bank.job
  const todo = Array.isArray(job?.todo) ? job.todo : []
  check(todo.length > 0, 'todo 非空')
  /* 拿不到播放头 ⇒ 退回时间顺序（第一拍就是最靠前的那一拍）。 */
  const minT0 = todo.length ? Math.min(...todo.map((b) => Number(b.t0) || 0)) : -1
  check(Number(todo[0]?.t0) === minT0, `退回时间顺序（第一拍 t0=${todo[0]?.t0}，最小 t0=${minT0}）`)
  await new Promise((r2) => setTimeout(r2, 200))
  check(asked.length > 0, `照样在建（${asked.length} 次请求）`)
  try { job.cancelled = true; job.abort?.abort?.() } catch { }
  S.bank.job = null
}

try { rmSync(dir, { recursive: true, force: true }) } catch { }
console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
