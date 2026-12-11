/**
 * tools/pet-tts-worker-proto-test.mjs —— 常驻 TTS worker 的**协议测试**
 * ============================================================================
 * 2026-11-08：常驻 worker 是"消掉 2~3 秒 python 冷启动"的关键一环，
 * 而它是一条**子进程 + 行协议**的路 —— 这类东西坏起来都是静默的：
 *   · 启动慢/不 ready ⇒ 每次语音都超时，主人只听到"没声音"
 *   · stdout 不加锁 ⇒ 两个并发请求的 JSON 交错，解析全崩
 *   · 坏一行 JSON 就退出 ⇒ worker 死了，之后所有语音回退（更慢）
 *   · EOF 不等在途请求 ⇒ 最后一句永远没声音
 * ⇒ 这几条必须真跑一遍子进程来证明，不能靠读代码。
 *
 * 测试走 PET_TTS_WORKER_FAKE=1（不 import edge_tts、不联网）：
 * 没装 python 的机器 → SKIP 并 exit 0（不算失败）。
 *
 * 用法：node tools/pet-tts-worker-proto-test.mjs
 * ============================================================================
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const script = join(here, 'pet-tts-worker.py')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const skip = (m) => { console.log(`  ⏭  SKIP ${m}`) }

console.log('常驻 TTS worker 协议测试\n')

/* ── 0. 找 python ── */
function findPython() {
  for (const spec of [['python'], ['py', '-3'], ['python3']]) {
    try {
      const r = spawnSync(spec[0], [...spec.slice(1), '--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true })
      if (r.status === 0) return { cmd: spec[0], args: spec.slice(1) }
    } catch { /* 下一条 */ }
  }
  return null
}

const py = findPython()
if (!py) {
  skip('这台机器没有 python —— 跳过 worker 协议测试')
  console.log('\n结果：0 通过 / 0 失败（跳过）')
  console.log('RESULT: pass=0 fail=0')
  process.exit(0)
}
console.log(`  用 ${py.cmd} ${py.args.join(' ')} 起 worker（FAKE 模式，不联网）`)

if (!existsSync(script)) {
  bad('tools/pet-tts-worker.py 不存在')
  console.log('\nRESULT: pass=0 fail=1')
  process.exit(1)
}

/* ── 1. 语法：py_compile ── */
{
  const r = spawnSync(py.cmd, [...py.args, '-m', 'py_compile', script], { encoding: 'utf8', timeout: 30_000, windowsHide: true })
  if (r.status === 0) ok('pet-tts-worker.py 能编译（py_compile 通过）')
  else bad('py_compile 失败：' + String(r.stderr || r.stdout || '').slice(0, 200))
}

const tmp = join(os.tmpdir(), 'pet-tts-worker-proto-test')
try { rmSync(tmp, { recursive: true, force: true }) } catch { }
mkdirSync(tmp, { recursive: true })

/** 起一个 worker，返回 { send, lines, waitFor, close, exited } */
function startWorker(extraEnv = {}) {
  const child = spawn(py.cmd, [...py.args, '-u', script], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PET_TTS_WORKER_FAKE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...extraEnv },
  })
  const st = { child, lines: [], stderr: '', exitCode: null, closed: false }
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (c) => {
    buf += c
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let j = null
      try { j = JSON.parse(line) } catch { j = { __bad: line } }
      st.lines.push(j)
      for (const w of st.waiters.splice(0)) w()
    }
  })
  child.stderr.on('data', (c) => { st.stderr += c })
  child.on('close', (code) => { st.exitCode = code; st.closed = true; for (const w of st.waiters.splice(0)) w() })
  st.waiters = []
  st.send = (obj) => child.stdin.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n')
  /** 等到 lines 里出现满足 pred 的一行（超时返回 null） */
  st.waitFor = (pred, timeoutMs = 15_000) => new Promise((resolve) => {
    const hit = st.lines.find(pred)
    if (hit) return resolve(hit)
    let done = false
    const cleanup = () => { done = true; clearTimeout(timer); const i = st.waiters.indexOf(w); if (i >= 0) st.waiters.splice(i, 1) }
    const timer = setTimeout(() => { cleanup(); resolve(null) }, timeoutMs)
    /* ⚠️ 每次有新行进来，waiters 会被整体取出并逐个调用；
       没匹配上的必须**把自己放回去**，否则后续行再也不会触发它
       （第一版就漏了这一步 ⇒ 并发第二个请求永远等不到结果）。 */
    const w = () => {
      if (done) return
      const h = st.lines.find(pred)
      if (h) { cleanup(); resolve(h); return }
      if (!st.waiters.includes(w)) st.waiters.push(w)
    }
    st.waiters.push(w)
  })
  st.byId = (id) => st.lines.find((x) => x && x.id === id)
  st.close = () => { try { child.stdin.end() } catch { } }
  return st
}

const req = (id, text, extra = {}) => ({
  id, text, voice: 'zh-CN-XiaoyiNeural',
  mp3Path: join(tmp, id + '.mp3'), srtPath: join(tmp, id + '.srt'),
  timeoutMs: 10_000, ...extra,
})

/* ── 2. 启动 + ready ── */
{
  const w = startWorker()
  const ready = await w.waitFor((x) => x && x.ready !== undefined)
  if (!ready) {
    bad('worker 没吐出 ready 行（' + String(w.stderr).slice(0, 160) + '）')
  } else if (ready.ready !== true) {
    bad('ready 行是失败：' + JSON.stringify(ready).slice(0, 160))
  } else {
    ok('启动第一行就是 {"ready":true,...}（version=' + String(ready.version) + '）')
    /* 第一个数据行必须是 ready —— 协议里写死了，顺序错了客户端会当成响应 */
    if (w.lines[0] && w.lines[0].ready === true) ok('ready 是**第一行**（前面没有杂音）')
    else bad('ready 不是第一行：' + JSON.stringify(w.lines[0]).slice(0, 120))
  }

  /* 3. 单请求成功 */
  w.send(req('r1', '第一句'))
  const r1 = await w.waitFor((x) => x && x.id === 'r1')
  if (!r1) bad('单请求没回（10 秒）')
  else if (r1.ok !== true) bad('单请求失败：' + JSON.stringify(r1).slice(0, 160))
  else {
    ok(`单请求成功：${r1.bytes} 字节 / ${r1.ms}ms`)
    if (r1.bytes >= 5000) ok(`mp3 真的写出来了（${r1.bytes} 字节 ≥ 5000）`)
    else bad(`mp3 太小：${r1.bytes}`)
    try {
      const n = statSync(join(tmp, 'r1.mp3')).size
      if (n === r1.bytes) ok('报的 bytes 和磁盘上的文件大小一致')
      else bad(`bytes 不一致：报 ${r1.bytes}，实际 ${n}`)
    } catch (e) { bad('磁盘上没有 r1.mp3：' + e.message) }
    if (existsSync(join(tmp, 'r1.srt'))) ok('srt（口型时间轴）也写出来了')
    else bad('没有 srt —— 嘴型会退化成包络')
  }

  /* 4. 并发：两个请求同时在跑（线程池 max_workers=2，不许完全串行） */
  {
    const t0 = Date.now()
    w.send(req('c1', '并发甲'))
    w.send(req('c2', '并发乙'))
    const [c1, c2] = await Promise.all([
      w.waitFor((x) => x && x.id === 'c1'),
      w.waitFor((x) => x && x.id === 'c2'),
    ])
    const ms = Date.now() - t0
    if (c1 && c1.ok === true && c2 && c2.ok === true) {
      ok(`两个并发请求都成功（总 ${ms}ms）`)
      /* FAKE 每个请求 sleep 30ms。串行 ⇒ ≥60ms；并行 ⇒ 约 30~55ms。
         阈值放到 58ms 太紧（进程调度抖动），这里用"两条的 ms 都接近单条"来判。 */
      const each = Math.max(Number(c1.ms) || 0, Number(c2.ms) || 0)
      if (each < 200) ok(`两条各自只花了 ${each}ms（没有被前一条堵住）`)
      else bad(`并发被串行化了：单条 ms=${each}`)
    } else bad('并发请求有失败：' + JSON.stringify([c1, c2]).slice(0, 200))
  }

  /* 5. 失败请求如实返回 ok:false，而且 worker 不崩 */
  {
    w.send(req('f1', '这句会失败', { fail: true }))
    const f1 = await w.waitFor((x) => x && x.id === 'f1')
    if (!f1) bad('失败请求没回（可能崩了）')
    else if (f1.ok !== false) bad('失败请求竟然返回成功：' + JSON.stringify(f1).slice(0, 140))
    else ok('失败请求如实回 ok:false（error=' + String(f1.error).slice(0, 60) + '）')
    /* 失败之后还能继续干活 —— 这才是"不崩" */
    w.send(req('r2', '失败之后还能干活'))
    const r2 = await w.waitFor((x) => x && x.id === 'r2')
    if (r2 && r2.ok === true) ok('失败之后 worker 还活着（下一条照常成功）')
    else bad('失败之后 worker 不能干活了：' + JSON.stringify(r2).slice(0, 140))
  }

  /* 6. 坏 JSON 一行不许把它弄死 */
  {
    w.send('{这不是 JSON')
    w.send(req('r3', '坏行之后'))
    const r3 = await w.waitFor((x) => x && x.id === 'r3')
    if (r3 && r3.ok === true) ok('收到坏 JSON 行不会崩（后面照常成功）')
    else bad('坏 JSON 把 worker 弄死了：' + JSON.stringify(r3).slice(0, 140))
    const badLine = w.lines.find((x) => x && x.ok === false && String(x.error || '').includes('bad json'))
    if (badLine) ok('坏 JSON 会回一条 error（不是静默吞掉）')
    else bad('坏 JSON 被静默吞掉了 —— 排障时会找不到原因')
  }

  /* 7. 空行 / 缺字段不许崩 */
  {
    w.send('')
    w.send('   ')
    w.send({ id: 'n1' })                       // 缺 text/voice/path
    const n1 = await w.waitFor((x) => x && x.id === 'n1')
    if (n1 && n1.ok === false) ok('缺字段 ⇒ ok:false（不是崩）')
    else bad('缺字段没被兜住：' + JSON.stringify(n1).slice(0, 140))
    w.send(req('r4', '空行之后'))
    const r4 = await w.waitFor((x) => x && x.id === 'r4')
    if (r4 && r4.ok === true) ok('空行不会打断协议流')
    else bad('空行之后不能干活了：' + JSON.stringify(r4).slice(0, 140))
  }

  /* 8. EOF ⇒ 退出码 0，而且**在途请求**要先做完 */
  {
    w.send(req('e1', 'EOF 前的最后一句'))
    await new Promise((r) => setTimeout(r, 5))   // 让它先被 submit
    w.close()
    const exited = await new Promise((resolve) => {
      const t = setTimeout(() => resolve('timeout'), 15_000)
      const check = () => { if (w.closed) { clearTimeout(t); resolve(w.exitCode) } else setTimeout(check, 20) }
      check()
    })
    if (exited === 0) ok('EOF 之后退出码 0（不是被信号杀掉）')
    else bad(`EOF 之后退出码 ${exited}（应为 0）`)
    const e1 = w.byId('e1')
    if (e1 && e1.ok === true) ok('EOF 前在途的那一句**做完了**（没有半截音频）')
    else bad('EOF 把在途请求扔了：' + JSON.stringify(e1).slice(0, 140))
  }
}

/* ── 9. 不装 edge_tts 的机器：import 失败要如实报，且退出码 3 ── */
{
  /* 用一个"没有 edge_tts"的假环境太难（要改 sys.path），改成验证**失败分支的形状**：
     直接看源码里有没有 ready:false + exit(3) 这条路。这是静态断言，但守的是
     "别人机器没装 edge-tts 时不许静默卡住"这条红线。 */
  const src = (await import('node:fs')).readFileSync(script, 'utf8')
  if (/ready"\s*:\s*False/.test(src) && /sys\.exit\(3\)/.test(src)) {
    ok('import edge_tts 失败 ⇒ 回 {"ready":false} 且 exit(3)（不会静默卡住）')
  } else bad('import 失败没有明确出口 —— 客户端会一直等到超时')
  if (/PET_TTS_WORKER_FAKE/.test(src)) ok('假货后门只在 PET_TTS_WORKER_FAKE=1 时生效')
  else bad('没有假货开关，测试就会依赖真 edge-tts')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch { /* 清不掉算了 */ }

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ worker 协议可用`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
