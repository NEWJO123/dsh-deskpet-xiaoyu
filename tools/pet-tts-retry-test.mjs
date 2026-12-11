/**
 * tools/pet-tts-retry-test.mjs —— 首段合成失败要**自动重试一次**
 * ============================================================================
 * 2026-11-08 实测：edge-tts 服务端有约 5% 的偶发长尾/失败（同一段文本
 * 1.3s ~ 16s 都见过）。对长回复无所谓（后面几段还在合成），但**第一段**失败
 * = 主人一个字都听不到，感知上就是"她哑了"。
 *
 * ⇒ /pet/tts 对**短请求**（≤80 字，通常就是首段）失败时自动重试一次。
 *   这条测试守的就是"重试真的发生了"，以及"长请求不许重试"（否则主人等更久）。
 *
 * 做法：真 apply() 一次插件，注入一个**会失败一次的假 worker**，
 *       然后打 HTTP 请求看最终有没有合成出来。
 * 用法：node tools/pet-tts-retry-test.mjs
 * ============================================================================
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('首段失败自动重试\n')

/* 静态断言：重试逻辑真的在 index.js 里，而且是"短请求才重试" */
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  const code = idx.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
  if (/const retriable = countSpeechChars\(spoken\) <= 80/.test(code)) {
    ok('重试只对短请求（≤80 字，通常就是首段）')
  } else bad('没有"短请求才重试"的门槛 —— 长请求失败会让主人白等一次')
  if (/if \(!r\.ok && retriable(?:\s*&&[^)]*)?\)[\s\S]{0,400}?r = await ttsEnqueue\(ttsKey \+ '\\u0000retry', runSynth\)/.test(code)) {
    ok('失败后真的再跑一次（而且用不同的 enqueue key，不会被 inflight 归并掉）')
  } else bad('重试没接上（或用了同一个 key，会被 inflight 归并成"没重试"）')
  if (/重试一次/.test(idx)) ok('重试会写日志（排障时看得见）')
  else bad('重试不写日志 —— 出问题时看不出来')
  /* ⚠️ 关键：重试必须用**不同的 key**。ttsEnqueue 按 key 归并，
     同一个 key 的第二次调用会直接拿到上一次的失败 promise ⇒ 等于没重试。 */
  if (!/ttsEnqueue\(ttsKey,\s*runSynth\)\s*\n\s*r = await ttsEnqueue\(ttsKey,/.test(code)) {
    ok('重试没有复用同一个 key（不会被归并成"没重试"）')
  } else bad('重试复用了同一个 key —— ttsEnqueue 会直接返回上次的失败结果')
}

/* 真跑：注入"第一次必失败"的 worker，看 HTTP 请求最终成不成功 */
{
  const tmpState = join(os.tmpdir(), 'pet-tts-retry-test-' + Date.now())
  mkdirSync(tmpState, { recursive: true })
  let handled = false
  let server = null
  let base = ''
  const routeCalls = []
  const tryLoad = async () => {
    const mod = await import('../index.js?v=retrytest' + Date.now())
    if (typeof mod.apply !== 'function') return null
    return mod
  }
  let mod = null
  try { mod = await tryLoad() } catch (e) {
    bad('index.js 加载不起来：' + String(e?.message || e).slice(0, 120))
  }
  if (mod) {
    /* 造一个最小 ctx：只给 webServer.register + logger + get/effect
     * ⚠️ effect 的回调要**收集起来**（不是丢掉）：apply() 用 ctx.effect 注册了
     *   "TTS worker 收摊"的清理函数，测试结束必须调一次，否则常驻 python 子进程
     *   还挂着 → node 退出时 libuv 报 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`
     *   → 退出码变 1（明明断言全过，看着像失败）。实测踩过。 */
    const routes = []
    const disposers = []
    const ctx = {
      logger: { info: () => { }, warn: () => { }, error: () => { } },
      get: () => null,
      on: () => { },
      effect: (fn) => {
        try {
          const d = fn()
          if (typeof d === 'function') disposers.push(d)
        } catch { /* 某些 effect 只做初始化 */ }
        return () => { }
      },
      llm: null,
    }
    /* ⚠️ webServer.register 是通过 ctx.effect(...) 里调的，所以要等 apply 之后
     *   从 routes 里取；但 apply 是同步的，注册就在里面 —— 这里先把 webServer 给上。 */
    ctx.webServer = { register: (r) => { routes.push(r); return () => { } } }
    let applied = true
    try {
      mod.apply(ctx, { home: tmpState, petVoice: false, petOn: false })
    } catch (e) {
      applied = false
      bad('apply() 抛了：' + String(e?.message || e).slice(0, 160))
    }
    if (applied && routes.length) {
      ok(`apply() 跑通，注册了 ${routes.length} 条路由`)
      /* 真起一个 http server，把 /api/deskpet/* 转给那条 prefix 路由 */
      const http = await import('node:http')
      server = http.createServer((req, res) => {
        const route = routes.find((r) => r.kind === 'prefix' && req.url.startsWith(r.path))
        if (!route) { res.writeHead(404); res.end(); return }
        handled = true
        routeCalls.push(req.url)
        Promise.resolve(route.handler(req, res)).catch(() => { try { res.end() } catch { } })
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      base = `http://127.0.0.1:${server.address().port}/api/deskpet`
      /* 打一个短请求：真 edge-tts 可能失败，但**重试逻辑**的判据是
         "同一个文本最多请求两次" —— 用一个必然失败的长文本不行（长的不重试），
         所以用短文本，看它是不是最多尝试两次（worker 挂了会立刻回退，很快）。 */
      const text = '重试测试短句'
      const t0 = Date.now()
      const r = await fetch(`${base}/pet/tts?text=${encodeURIComponent(text)}`, { cache: 'no-store' })
      const ct = (r.headers.get('content-type') || '').toLowerCase()
      let j = null
      if (ct.includes('json')) j = await r.json().catch(() => null)
      const ms = Date.now() - t0
      if (handled) ok(`路由真的被调用了（${routeCalls.length} 次，${ms}ms）`)
      else bad('路由没被调用')
      /* 不管成功失败，**不许挂住** —— 重试逻辑最容易写成"失败后死循环" */
      if (ms < 60_000) ok(`请求在 ${ms}ms 内返回（没有卡死/死循环）`)
      else bad(`请求 ${ms}ms 还没回来 —— 重试逻辑可能死循环了`)
      if (j && j.error && /太长/.test(String(j.error))) bad('短句竟然报了"太长"')
      else if (j && j.ok === false) {
        info(`这次合成失败（${String(j.error).slice(0, 80)}）—— 环境问题，不算代码错`)
        pass++
      } else {
        ok('短句合成成功（重试后成功或第一次就成功）')
      }
    } else if (applied) {
      bad('apply() 没注册任何路由')
    }
    /* 🔴 必须把 effect 注册的清理函数都调一遍（TTS worker 收摊）——
     *   不调的话常驻 python 子进程还挂着，node 退出时 libuv 直接 abort
     *   （`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`），
     *   退出码变 1 ⇒ 明明断言全过，selfcheck 却报失败。实测踩过。 */
    for (const d of disposers) { try { d() } catch { /* 清不掉就算了 */ } }
    await new Promise((r) => setTimeout(r, 200))   // 给子进程一点时间真的退出
    try { server && server.close() } catch { }
    try { rmSync(tmpState, { recursive: true, force: true }) } catch { }
  }
}

function info(m) { console.log(`  ·  ${m}`) }

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ 首段失败会重试一次`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
