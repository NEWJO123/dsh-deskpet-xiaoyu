/**
 * tools/pet-movie-runtime-test.mjs
 * ============================================================================
 * 2026-11-26 电影弹幕运行时改造的离线回归：
 *   ① PlaybackClock 只选一个可信播放头；
 *   ② SessionState 正确表达 loading/paused/background；
 *   ③ DanmakuScheduler 只有一个发送口，queueDm=false 不丢句；
 *   ④ VoiceWorker 有界并发、不会头部阻塞（前 48 条全坏，后面仍能改写）。
 *
 * 用法：node tools/pet-movie-runtime-test.mjs
 */
import { pickPlaybackClock, deriveSessionState } from '../lib/pet-movie-clock.mjs'
import { createDanmakuScheduler } from '../lib/pet-movie-scheduler.mjs'
import { createVoiceWorker } from '../lib/pet-movie-voice-worker.mjs'

let pass = 0, fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms))

console.log('电影弹幕统一运行时（离线）\n')

/* ── ① PlaybackClock ───────────────────────────────────────────── */
{
  const now = 100_000
  const cd = pickPlaybackClock({
    now,
    bridge: { ok: true, hasVideo: true, currentTime: 42.5, duration: 100, paused: false, at: now - 1000 },
    playerClock: { sec: 12, duration: 100, paused: false, at: now - 500 },
    site: 'bilibili',
    windowProc: 'msedge',
  })
  check(cd.source === 'browser-cdp' && cd.sec === 42.5 && cd.trusted, '时钟：CDP 最新时优先 CDP')

  const uia = pickPlaybackClock({
    now,
    bridge: { ok: false, at: now },
    playerClock: { sec: 12, duration: 100, paused: false, at: now - 1000 },
    site: 'bilibili',
    windowProc: 'msedge',
  })
  check(uia.source === 'browser-uia' && Math.abs(uia.sec - 13) < 0.01, '时钟：UIA 新鲜时按流逝时间外推')

  const stale = pickPlaybackClock({
    now,
    bridge: { ok: false },
    playerClock: { sec: 12, duration: 100, paused: false, at: now - 10_000 },
    site: 'bilibili',
    windowProc: 'msedge',
  })
  check(stale.source === 'unknown' && stale.sec === null, '时钟：过期 UIA 不硬猜')

  const paused = pickPlaybackClock({
    now,
    playerClock: { sec: 12, duration: 100, paused: true, at: now - 1000 },
    site: 'bilibili',
    windowProc: 'msedge',
  })
  check(paused.source === 'browser-uia' && paused.paused === true && paused.sec === 12, '时钟：暂停时停在当前秒')

  const session = deriveSessionState({ currentId: 'p', clock: paused })
  check(session.mode === 'paused' && session.canSend === false, '会话：暂停不发')
  check(deriveSessionState({ currentId: '', clock: cd }).mode === 'idle', '会话：无档案是 idle')
  check(deriveSessionState({ currentId: 'p', clock: cd, foregroundVideo: false, allowBackgroundVideo: false }).mode === 'background', '会话：默认 DSH 前台停止')
  check(deriveSessionState({ currentId: 'p', clock: cd, foregroundVideo: false, allowBackgroundVideo: true, videoVisible: true }).canSend === true, '会话：显式允许后台时继续')
}
console.log('')

/* ── ② Scheduler ──────────────────────────────────────────────── */
{
  let now = 100_000
  const sent = []
  let blocked = true
  const s = createDanmakuScheduler({ now: () => now })
  check(!s.offer({ source: 'raw', text: '观众原话', dueSec: 1, evidence: 'x' }), '调度：raw 候选拒绝进入 ready')
  check(s.offer({ id: 'a', source: 'bank', text: '银行句', dueSec: 10, validFrom: 9, validTo: 13, evidence: 'beat', priority: 80 }), '调度：银行候选入队')
  check(s.offer({ id: 'a', source: 'bank', text: '银行句', dueSec: 10, evidence: 'beat' }) === false, '调度：同一 id 还在队列时不会重复入队')
  check(s.pump({ atSec: 10, gapMs: 0, send: (text) => { if (blocked) return false; sent.push(text); return true } }) === null, '调度：发送被拦时不出队')
  check(s.snapshot().queued === 1 && s.snapshot().sendBlocked === 1, '调度：发送被拦候选仍留在队列并记账')
  blocked = false
  const out = s.pump({ atSec: 10, gapMs: 0, send: (text) => { sent.push(text); return true } })
  check(out?.ok && sent.length === 1 && s.snapshot().queued === 0, '调度：解除拦截后成功发出一条')
  check(s.offer({ id: 'b', source: 'bank', text: '过期句', dueSec: 1, validFrom: 0, validTo: 2, evidence: 'beat' }), '调度：过期候选先入队')
  s.pump({ atSec: 20, gapMs: 0, send: () => true })
  check(s.snapshot().droppedExpired >= 1, '调度：过期候选被清理而不是补放')
}
console.log('')

/* ── ③ VoiceWorker：头部坏句不堵后面 ─────────────────────────── */
{
  const items = Array.from({ length: 160 }, (_, i) => ({
    index: i, t: i * 0.5, text: `第${i}秒观众原话里有橘猫`,
  }))
  let calls = 0
  const worker = createVoiceWorker({
    now: () => Date.now(),
    persona: () => ({ name: '小鱼', chat_style: '短句' }),
  })
  /* 前 48 条故意全部返回原句（会被 tooCloseToOriginal 丢）；
     后面的条目返回合法小鱼句，验证不会被前 48 条永远卡住。 */
  const ask = async ({ text }) => {
    calls++
    const rows = [...String(text || '').matchAll(/^(\d+)\. (.+)$/gm)].map((m) => ({ i: Number(m[1]), text: m[2] }))
    return {
      say: JSON.stringify({
        lines: rows.map((x) => ({
          i: x.i,
          text: x.i < 48 ? x.text : `看到第${x.i}秒的橘猫，我有点好奇呀～`,
        })),
      }),
    }
  }
  worker.request({ id: 'p', atSec: 0, items, askModel: ask, llm: {}, route: {} })
  for (let i = 0; i < 120; i++) {
    const info = worker.info('p')
    if (!info.inFlight && info.pending === 0) break
    await sleep(2)
  }
  const info = worker.info('p')
  check(info.rewritten >= 30, `小鱼化：前 48 条坏句之后仍改写 ${info.rewritten} 条`)
  check(info.pending === 0, `小鱼化：最终队列清空（pending=${info.pending}）`)
  check(worker.textFor('p', 60).includes('橘猫'), '小鱼化：后面的句子确实可取出')
  check(info.rawCopies >= 40, `小鱼化：原话复读被计数（rawCopies=${info.rawCopies}）`)
  check(calls >= 4, `小鱼化：确实分批调用（calls=${calls}）`)
}
console.log('')

console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
