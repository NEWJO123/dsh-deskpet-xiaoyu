/**
 * tools/pet-movie-runtime-integration-test.mjs
 * ============================================================================
 * 2026-11-26 改造集成回归：真 createMovieHub + 默认 VoiceWorker（不注入旧 rewriter）
 *   ① 新视频 90 秒连续，密度 ≥ 1.5 条/秒（normal 档 offline 模型）
 *   ② 最大空档 ≤ 3 秒
 *   ③ 全部上屏句是改写句，不是观众原话
 *   ④ 暂停恢复不补旧词
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { createMovieHub } = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)
const { createDanmakuStream } = await import(pathToFileURL(join(root, 'lib', 'pet-movie-stream.mjs')).href)

let pass = 0, fail = 0
const check = (ok, label) => { if (ok) { pass++; console.log('  ✅ ' + label) } else { fail++; console.log('  ❌ ' + label) } }
const T0 = 1_790_000_000_000

const makeItems = (seconds = 240) => {
  const out = []
  for (let i = 0; i < seconds * 3; i++) {
    const t = Math.round((i / 3) * 100) / 100
    out.push({
      t,
      text: i % 5 === 0 ? `第${Math.round(t)}秒画面里有一只橘猫趴在窗台上` : `第${Math.round(t)}秒这段还挺好看的${i % 7}`,
    })
  }
  return out
}

const dir = mkdtempSync(join(tmpdir(), 'pet-runtime-int-'))
let clock = T0
const emitted = []
try {
  const stream = createDanmakuStream({
    stateDir: dir,
    now: () => clock,
    log: () => {},
    fetchDanmaku: async () => ({ ok: true, cid: 1, items: makeItems() }),
  })
  const askModel = async ({ text }) => {
    const rows = [...String(text || '').matchAll(/^(\d+)\. (.+)$/gm)].map((m) => ({ i: Number(m[1]), text: m[2] }))
    return {
      say: JSON.stringify({
        lines: rows.map((x) => {
          const anchor = String(x.text || '').match(/橘猫|第[0-9]+秒/)?.[0] || '画面'
          return { i: x.i, text: `看到第${x.i}个画面里的${anchor}，我有点好奇呀～` }
        }),
      }),
    }
  }
  const hub = createMovieHub({
    stateDir: dir,
    now: () => clock,
    danmakuStream: stream,
    persona: () => ({ name: '小鱼', live: { selfName: '小鱼' }, chat_style: '短句，句尾常带～' }),
    askModel,
    getLlm: () => ({ fake: true }),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    source: {
      resolve: async () => ({ ok: false, error: 'offline' }),
      getBilibiliDanmaku: async () => ({ ok: false, error: 'offline' }),
    },
    queueDm: (text, kind, meta) => { emitted.push({ text, at: clock, meta }); return true },
    log: () => {},
  })
  hub.setSetting('liveOn', true)
  hub.setSetting('smartOn', true)
  const c = hub.create('运行时测试片')
  const p = hub.store.get('movie', c.profile.id)
  p.movie = {
    source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV_RUNTIME', cid: '1', url: 'https://www.bilibili.com/video/BV_RUNTIME' },
    sourceUrl: 'https://www.bilibili.com/video/BV_RUNTIME',
    durationSec: 240,
  }
  hub.store.save('movie', p)
  hub.select(p.id)
  hub._S.lastSource = { site: 'bilibili', bvid: 'BV_RUNTIME' }
  hub._S.liveScene = 'video'
  await new Promise((r) => setTimeout(r, 30))

  const opened = clock
  for (let i = 0; i <= 900; i++) {
    clock += 100
    hub.onPlayerTime({ sec: i / 10, duration: 240, paused: false, at: clock })
    hub.pumpPerformance()
    if (i % 5 === 0) await new Promise((r) => setTimeout(r, 0))
  }
  const first = emitted[0]
  console.log('DEBUG runtime', JSON.stringify(hub._S.runtime?.scheduler?.snapshot?.() || null))
  console.log('DEBUG stream', JSON.stringify(hub.streamState()))
  check(Boolean(first), '90 秒内真的出弹幕')
  if (first) check((first.at - opened) / 1000 <= 2.0, `首条 ≤2.0 秒（实际 ${((first.at - opened) / 1000).toFixed(2)}）`)
  check(emitted.length >= 135, `90 秒 ≥135 条（实际 ${emitted.length} 条，${(emitted.length / 90).toFixed(2)}/秒）`)
  let maxGap = 0
  for (let i = 1; i < emitted.length; i++) maxGap = Math.max(maxGap, emitted[i].at - emitted[i - 1].at)
  check(maxGap <= 3000, `最大空档 ≤3 秒（实际 ${(maxGap / 1000).toFixed(2)}）`)
  check(emitted.every((x) => !/观众原话|第[0-9]+秒这段/.test(x.text)), '上屏不是观众原句')
  const vs = hub.streamState().voice
  check(Number(vs.rewritten) >= 135, `默认 VoiceWorker 改写池持续供词（rewritten=${vs.rewritten}，pending=${vs.pending}）`)
  check(Number(vs.pending) === 0, '默认 VoiceWorker 没有长期积压')
  hub.onPlayerTime({ sec: 90, duration: 240, paused: true, at: clock })
  emitted.length = 0
  for (let i = 0; i < 10; i++) { clock += 100; hub.pumpPerformance() }
  check(emitted.length === 0, '暂停期间 0 条')
  hub.onPlayerTime({ sec: 90, duration: 240, paused: false, at: clock })
  for (let i = 0; i <= 50; i++) { clock += 100; hub.onPlayerTime({ sec: 90 + i / 10, duration: 240, paused: false, at: clock }); hub.pumpPerformance(); if (i % 5 === 0) await new Promise((r) => setTimeout(r, 0)) }
  check(emitted.length > 0, '恢复后继续出弹幕')
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
