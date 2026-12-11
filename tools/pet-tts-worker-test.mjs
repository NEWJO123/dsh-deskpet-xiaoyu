/**
 * tools/pet-tts-worker-test.mjs —— 宿主侧 createTtsWorker（lib/pet-tts.mjs）测试
 * ============================================================================
 * 常驻 worker 的 **JS 半边**：起进程、读 ready、按 id 派发、超时 kill、
 * 崩溃重启、连续崩就永久回退。这一半坏起来同样是静默的：
 *   · 请求永远不 resolve ⇒ 语音队列卡死（主人看到"她不说话了"）
 *   · 崩了不重启 ⇒ 之后每条都回退 spawn（更慢，但至少有声）
 *   · 无限重启 ⇒ 疯狂拉进程
 * ⇒ 全部用**假 child** 精确控制，不依赖 python。
 *
 * 真 python 那一半由 tools/pet-tts-worker-proto-test.mjs 守。
 * 用法：node tools/pet-tts-worker-test.mjs
 * ============================================================================
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { createTtsWorker, synthesize } from '../lib/pet-tts.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('宿主侧 createTtsWorker（假 child）\n')

const tmp = join(os.tmpdir(), 'pet-tts-worker-test')
try { rmSync(tmp, { recursive: true, force: true }) } catch { }
mkdirSync(tmp, { recursive: true })

/**
 * 造一个假 child：记录写进来的请求，按剧本回行。
 * @param {{readyDelayMs?:number, ready?:boolean, answer?:(req)=>any, dieAfter?:number}} opt
 */
function fakeChild(opt = {}) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.pid = 4242
  child.killed = false
  child.kill = () => { child.killed = true; setTimeout(() => child.emit('close', -1), 0) }
  const sent = []
  let n = 0
  child.stdin = {
    write(line) {
      let req = null
      try { req = JSON.parse(String(line)) } catch { return }
      sent.push(req)
      n++
      if (opt.dieAfter && n >= opt.dieAfter) {
        setTimeout(() => { try { child.kill() } catch { } }, 1)
        return
      }
      if (typeof opt.answer === 'function') {
        const r = opt.answer(req)
        if (r === 'hang') return
        if (r) setTimeout(() => child.stdout.emit('data', JSON.stringify(r) + '\n'), 1)
        return
      }
      // 默认：成功
      setTimeout(() => child.stdout.emit('data', JSON.stringify({
        id: req.id, ok: true, mp3Path: req.mp3Path, bytes: 6000, ms: 5,
      }) + '\n'), 1)
    },
  }
  child.sent = sent
  const readyDelay = Number(opt.readyDelayMs ?? 1)
  setTimeout(() => {
    if (opt.ready === false) {
      child.stdout.emit('data', JSON.stringify({ ready: false, error: '没有 edge_tts' }) + '\n')
      setTimeout(() => child.emit('close', 3), 1)
    } else {
      child.stdout.emit('data', JSON.stringify({ ready: true, version: '7.3.1' }) + '\n')
    }
  }, readyDelay)
  return child
}

/** 一个能反复产出假 child 的 spawn 工厂 */
function spawnFactory(opt) {
  const made = []
  const fn = () => { const c = fakeChild(typeof opt === 'function' ? opt(made.length) : opt); made.push(c); return c }
  fn.made = made
  return fn
}

/* ── 1. 正常路：ready → 请求成功 ── */
{
  const spawnFn = spawnFactory({})
  const w = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn })
  const mp3 = join(tmp, 'a.mp3')
  const r = await w.synthesize({ text: '你好', voice: 'zh-CN-XiaoyiNeural', mp3Path: mp3, srtPath: join(tmp, 'a.srt') })
  if (r && r.ok === true) ok('worker 正常路：合成成功')
  else bad('worker 正常路失败：' + JSON.stringify(r))
  const st = w.state()
  if (st.ready && st.version === '7.3.1') ok(`状态里能看到 ready + 版本（${st.version}）`)
  else bad('状态不对：' + JSON.stringify(st))
  if (spawnFn.made.length === 1) ok('只起了一个子进程（复用了）')
  else bad(`起了 ${spawnFn.made.length} 个进程 —— 没复用`)
  /* 第二次请求不许再起进程 */
  await w.synthesize({ text: '第二句', voice: 'zh-CN-XiaoyiNeural', mp3Path: join(tmp, 'b.mp3'), srtPath: join(tmp, 'b.srt') })
  if (spawnFn.made.length === 1) ok('第二次请求没有重新起进程（这就是提速的关键）')
  else bad(`第二次请求又起进程了（${spawnFn.made.length} 个）`)
  if (spawnFn.made[0].sent.length === 2) ok('两条请求都写进了 stdin')
  else bad(`stdin 里只有 ${spawnFn.made[0].sent.length} 条`)
  w.dispose()
}

/* ── 2. 并发请求按 id 配对（不能按顺序假设） ── */
{
  /* 故意**倒序**回：第二条先回，第一条后回 */
  let k = 0
  const spawnFn = spawnFactory({
    answer: (req) => {
      k++
      const delay = k === 1 ? 30 : 1
      setTimeout(() => {
        spawnFn.made[0].stdout.emit('data', JSON.stringify({ id: req.id, ok: true, bytes: 6000, ms: 9 }) + '\n')
      }, delay)
      return 'hang'      // 别让默认分支再回一次
    },
  })
  const w = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn })
  const [r1, r2] = await Promise.all([
    w.synthesize({ text: '甲', voice: 'v', mp3Path: join(tmp, 'c1.mp3'), srtPath: join(tmp, 'c1.srt') }),
    w.synthesize({ text: '乙', voice: 'v', mp3Path: join(tmp, 'c2.mp3'), srtPath: join(tmp, 'c2.srt') }),
  ])
  if (r1 && r1.ok && r2 && r2.ok) ok('并发两条请求都拿到结果（按 id 配对，不靠顺序）')
  else bad('并发配对失败：' + JSON.stringify([r1, r2]))
  w.dispose()
}

/* ── 3. worker 起不来 ⇒ workerUnavailable，让调用方回退 ── */
{
  const spawnFn = spawnFactory({ ready: false })
  const w = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn })
  const r = await w.synthesize({ text: '你好', voice: 'v', mp3Path: join(tmp, 'd.mp3'), srtPath: join(tmp, 'd.srt') })
  if (r && r.ok === false && r.workerUnavailable === true) ok('worker 起不来 ⇒ workerUnavailable:true（调用方据此回退 spawn）')
  else bad('起不来时的返回值不对：' + JSON.stringify(r))
  w.dispose()
}

/* ── 4. 请求超时 ⇒ kill + 回 workerUnavailable（不许永远挂着） ── */
{
  const spawnFn = spawnFactory({ answer: () => 'hang' })
  const w = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn })
  const t0 = Date.now()
  const r = await w.synthesize({ text: '卡住', voice: 'v', mp3Path: join(tmp, 'e.mp3'), srtPath: join(tmp, 'e.srt'), timeoutMs: 1000 })
  const ms = Date.now() - t0
  if (r && r.ok === false && r.workerUnavailable === true) ok(`超时回 workerUnavailable（${ms}ms，不会永远挂）`)
  else bad('超时没兜住：' + JSON.stringify(r))
  if (ms < 5000) ok(`超时在 ${ms}ms 内返回（timeoutMs 1000 + 2 秒余量）`)
  else bad(`超时用了 ${ms}ms —— 兜底给太多余量了`)
  if (spawnFn.made[0].killed) ok('超时把卡住的子进程 kill 掉了')
  else bad('超时没 kill 子进程 —— 会一直留着')
  w.dispose()
}

/* ── 5. 崩溃后自动重启（下一次请求能恢复） ── */
{
  const spawnFn = spawnFactory({ dieAfter: 1 })     // 第一个请求就崩
  const w = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn })
  const r1 = await w.synthesize({ text: '第一句', voice: 'v', mp3Path: join(tmp, 'f1.mp3'), srtPath: join(tmp, 'f1.srt') })
  if (r1 && r1.ok === false) ok('崩溃时那条请求如实失败（不是永远挂）')
  else bad('崩溃那条竟然成功了：' + JSON.stringify(r1))
  /* 第二次：新的假 child 不会再崩（dieAfter 只对第一个 child 生效？—— 简化：让工厂第二个起正常的） */
  const spawnFn2 = spawnFactory((idx) => (idx === 0 ? { dieAfter: 1 } : {}))
  const w2 = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn2 })
  await w2.synthesize({ text: '第一句', voice: 'v', mp3Path: join(tmp, 'g1.mp3'), srtPath: join(tmp, 'g1.srt') })
  const r2 = await w2.synthesize({ text: '第二句', voice: 'v', mp3Path: join(tmp, 'g2.mp3'), srtPath: join(tmp, 'g2.srt') })
  if (r2 && r2.ok === true) ok('崩溃之后下一次请求自动重启 worker 并成功')
  else bad('崩溃之后恢复不了：' + JSON.stringify(r2))
  const st = w2.state()
  if (st.restarts >= 1) ok(`状态里记了重启次数（restarts=${st.restarts}）`)
  else bad('没记重启次数：' + JSON.stringify(st))
  w.dispose()
  w2.dispose()
}

/* ── 6. 连续崩超过上限 ⇒ 永久禁用（不再无限拉进程） ── */
{
  const spawnFn = spawnFactory({ dieAfter: 1 })
  const w = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn, maxRestarts: 1 })
  for (let i = 0; i < 4; i++) {
    await w.synthesize({ text: '第' + i + '句', voice: 'v', mp3Path: join(tmp, `h${i}.mp3`), srtPath: join(tmp, `h${i}.srt`) })
  }
  const st = w.state()
  if (st.disabled) ok(`连续崩溃后永久禁用（disabled=true，restarts=${st.restarts}）—— 不会无限拉进程`)
  else bad('连续崩溃还在重启：' + JSON.stringify(st))
  if (spawnFn.made.length <= 3) ok(`最多只起了 ${spawnFn.made.length} 个进程（有上限）`)
  else bad(`起了 ${spawnFn.made.length} 个进程 —— 没有上限`)
  w.dispose()
}

/* ── 7. dispose 之后不再起进程 ── */
{
  const spawnFn = spawnFactory({})
  const w = createTtsWorker({ python: 'fake-python', scriptPath: 'x.py', spawn: spawnFn })
  await w.synthesize({ text: '先来一句', voice: 'v', mp3Path: join(tmp, 'i1.mp3'), srtPath: join(tmp, 'i1.srt') })
  w.dispose()
  const before = spawnFn.made.length
  const r = await w.synthesize({ text: 'dispose 之后', voice: 'v', mp3Path: join(tmp, 'i2.mp3'), srtPath: join(tmp, 'i2.srt') })
  if (r && r.ok === false && spawnFn.made.length === before) ok('dispose 之后不再起新进程（插件卸载干净）')
  else bad('dispose 之后又起进程了')
}

/* ── 8. synthesize() 接到 worker：成功走 worker，worker 不可用自动回退 spawn ── */
{
  /* 8a. worker 成功 ⇒ via=worker，而且**不 spawn python** */
  const w = createTtsWorker({
    python: 'fake-python', scriptPath: 'x.py',
    spawn: spawnFactory({
      answer: (req) => {
        // 真把文件写出来，synthesize 会 stat 它
        writeFileSync(req.mp3Path, Buffer.alloc(6000, 0xFF))
        writeFileSync(req.srtPath, '1\n00:00:00,000 --> 00:00:01,000\n假话\n')
        return { id: req.id, ok: true, bytes: 6000, ms: 7 }
      },
    }),
  })
  let spawned = 0
  const fakeSpawn = () => { spawned++; throw new Error('不该走到 spawn') }
  const r1 = await synthesize({
    python: 'fake-python', text: '走 worker 的一句', outDir: tmp, worker: w, spawn: fakeSpawn,
  })
  if (r1.ok && r1.via === 'worker') ok(`synthesize 走 worker 成功（via=${r1.via}，${r1.ms}ms）`)
  else bad('synthesize 没走 worker：' + JSON.stringify(r1))
  if (spawned === 0) ok('走 worker 时完全没有 spawn python（冷启动省掉了）')
  else bad(`走 worker 还 spawn 了 ${spawned} 次 python`)
  if (Array.isArray(r1.cues) && r1.cues.length) ok('worker 路的 srt 也解析成 cues（嘴型能对齐）')
  else bad('worker 路没拿到 cues')
  w.dispose()

  /* 8b. worker 不可用 ⇒ 自动回退 spawn（老机器行为不变） */
  const deadWorker = createTtsWorker({
    python: 'fake-python', scriptPath: 'x.py', spawn: spawnFactory({ ready: false }),
  })
  let fallbackSpawned = 0
  const okSpawn = (cmd, args) => {
    fallbackSpawned++
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { }
    const mi = args.indexOf('--write-media')
    const si = args.indexOf('--write-subtitles')
    writeFileSync(args[mi + 1], Buffer.alloc(6000, 0xFF))
    writeFileSync(args[si + 1], '1\n00:00:00,000 --> 00:00:01,000\n回退\n')
    setTimeout(() => child.emit('close', 0), 1)
    return child
  }
  const r2 = await synthesize({
    python: 'fake-python', text: '回退的一句', outDir: tmp, worker: deadWorker, spawn: okSpawn,
  })
  if (r2.ok && r2.via === 'spawn') ok('worker 不可用 ⇒ 自动回退 spawn 且成功（via=spawn）')
  else bad('回退失败：' + JSON.stringify(r2))
  if (fallbackSpawned === 1) ok('回退路径真的 spawn 了一次 python')
  else bad(`回退 spawn 次数 ${fallbackSpawned}`)
  deadWorker.dispose()

  /* 8c. worker 说"合成失败"（edge-tts 真报错）⇒ 如实返回，**不重复烧一次 spawn** */
  const failWorker = createTtsWorker({
    python: 'fake-python', scriptPath: 'x.py',
    spawn: spawnFactory({ answer: (req) => ({ id: req.id, ok: false, error: '403 handshake', ms: 3 }) }),
  })
  let again = 0
  const noSpawn = () => { again++; throw new Error('不该 spawn') }
  const r3 = await synthesize({
    python: 'fake-python', text: '会失败的一句', outDir: tmp, worker: failWorker, spawn: noSpawn,
  })
  if (!r3.ok && /403 handshake/.test(String(r3.error))) ok('worker 报错如实带回（' + String(r3.error).slice(0, 60) + '）')
  else bad('worker 报错没带回来：' + JSON.stringify(r3))
  if (again === 0) ok('worker 明确报错时不再 spawn 重试（不白烧一次 2 秒）')
  else bad(`worker 报错后又 spawn 了 ${again} 次`)
  failWorker.dispose()

  /* 8d. worker 写出来的文件太小 ⇒ 当失败（半截文件不许放给主人听） */
  const tinyWorker = createTtsWorker({
    python: 'fake-python', scriptPath: 'x.py',
    spawn: spawnFactory({
      answer: (req) => {
        writeFileSync(req.mp3Path, Buffer.alloc(10, 0xFF))
        return { id: req.id, ok: true, bytes: 10, ms: 2 }
      },
    }),
  })
  const r4 = await synthesize({ python: 'fake-python', text: '半截文件', outDir: tmp, worker: tinyWorker })
  if (!r4.ok) ok('worker 写出 10 字节 mp3 ⇒ 当失败（不放半截音频）')
  else bad('半截文件被当成功了：' + JSON.stringify(r4))
  tinyWorker.dispose()
}

try { rmSync(tmp, { recursive: true, force: true }) } catch { /* 清不掉算了 */ }

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ worker 接线可用`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
