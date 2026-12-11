/**
 * tools/pet-movie-continuity-test.mjs
 * ============================================================================
 * 真机连续观看回归（2026-11-22）：
 *   主人报「弹幕就一段，1.弹幕不连续，一段有一段没有。2.弹幕出现一会大概一分钟左右就没了」。
 *
 * 这个测试用真 createMovieHub + 真 createVoiceRewriter，假时钟跑 90 秒：
 *   ① 连续 90 秒不断（第 1 条 ≤1.5 秒、任意相邻 ≤3 秒）
 *   ② 小鱼改写池不会在前面 30 秒用完后突然空掉
 *   ③ 暂停再恢复：不涌 0 秒旧词，恢复后接着有
 *
 * 用法：node tools/pet-movie-continuity-test.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { createMovieHub } = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)
const { createDanmakuStream } = await import(pathToFileURL(join(root, 'lib', 'pet-movie-stream.mjs')).href)
const { createVoiceRewriter } = await import(pathToFileURL(join(root, 'lib', 'pet-movie-voice.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) } else { fail++; console.log('  ❌ ' + label) }
}

const T0 = 1_790_000_000_000

const makeItems = (tag = 'A片', seconds = 240) => {
  const out = []
  for (let i = 0; i < seconds * 2; i++) {
    const t = Math.round((i / 2) * 100) / 100
    out.push({
      t,
      text: i % 4 === 0
        ? `${tag}第${Math.round(t)}秒有一只橘猫趴在窗台上`
        : `${tag}第${Math.round(t)}秒这段还挺好看的${i % 7}`,
    })
  }
  return out
}

async function makeHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'dp-continuity-'))
  let clock = T0
  const emitted = []
  let hubRef = null
  const items = makeItems('A片', 240)
  const stream = createDanmakuStream({
    stateDir: dir,
    now: () => clock,
    log: () => {},
    fetchDanmaku: async () => ({ ok: true, cid: 1, items }),
  })
  const voice = createVoiceRewriter({
    persona: () => ({ name: '小鱼', live: { selfName: '小鱼' }, chat_style: '软软的、爱说小感受，句尾常带～' }),
    log: () => {},
    now: () => clock,
  })
  const askModel = async ({ text }) => {
    const rows = [...String(text || '').matchAll(/^(\d+)\. (.+)$/gm)]
      .map((m) => ({ i: Number(m[1]), text: String(m[2]) }))
    /* 连续观看这条链路按正常满批回复；漏批的补句由 pet-movie-voice-test 覆盖。 */
    return {
      say: JSON.stringify({
        lines: rows.map((x) => {
          const anchor = String(x.text || '').match(/[\u4e00-\u9fa5]{2}/)?.[0] || '画面'
          return { i: x.i, text: `看到${anchor}，我有点好奇呀` }
        }),
      }),
    }
  }
  const hub = createMovieHub({
    stateDir: dir,
    now: () => clock,
    danmakuStream: stream,
    voiceRewriter: voice,
    persona: () => ({ name: '小鱼', live: { selfName: '小鱼' }, chat_style: '软软的、爱说小感受，句尾常带～' }),
    askModel,
    getLlm: () => ({ fake: true }),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    source: {
      resolve: async () => ({ ok: false, error: '本测试不联网' }),
      getBilibiliDanmaku: async () => ({ ok: false, error: '应该走注入的 stream' }),
    },
    queueDm: (text, kind, meta) => {
      emitted.push({ text, kind, meta, at: clock })
      return true
    },
    log: () => {},
  })
  hubRef = hub
  hub.setSetting('liveOn', true)
  hub.setSetting('smartOn', true)
  const c = hub.create('连续观看测试片')
  const p = hub.store.get('movie', c.profile.id)
  p.movie = {
    source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV_CONT', cid: '1', url: 'https://www.bilibili.com/video/BV_CONT' },
    sourceUrl: 'https://www.bilibili.com/video/BV_CONT',
    durationSec: 240,
  }
  hub.store.save('movie', p)
  hub.select(p.id)
  hub._S.lastSource = { site: 'bilibili', bvid: 'BV_CONT' }
  hub._S.liveScene = 'video'
  await new Promise((r) => setTimeout(r, 30))
  return {
    dir, hub, stream, voice, emitted, items,
    get clock() { return clock },
    advance(ms) { clock += ms },
    async play(fromSec, seconds, opt = {}) {
      const stepMs = Number(opt.stepMs) || 100
      const n = Math.round((seconds * 1000) / stepMs)
      for (let i = 0; i <= n; i++) {
        clock += stepMs
        const sec = fromSec + (i * stepMs) / 1000
        hub.onPlayerTime({ sec, duration: 240, paused: false, at: clock })
        hub.pumpPerformance()
        /* 让后台的 askModel 和 rewrite Promise 有机会跑完；否则整个 90 秒都在
         * 一个同步循环里，voice 永远是 inFlight。 */
        if (i % 5 === 0) await new Promise((r) => setTimeout(r, 0))
      }
    },
  }
}

function maxGapMs(emitted) {
  let max = 0
  for (let i = 1; i < emitted.length; i++) max = Math.max(max, Number(emitted[i].at) - Number(emitted[i - 1].at))
  return max
}

console.log('真实连续观看（真 hub + 真小鱼改写）')
try {
  const h = await makeHarness()
  try {
    const openedAt = h.clock
    await h.play(0, 90)
    const first = h.emitted[0]
    check(Boolean(first), '90 秒内真的出了弹幕')
    if (first) check((first.at - openedAt) / 1000 <= 1.5, `第一条 ≤1.5 秒（实际 ${((first.at - openedAt) / 1000).toFixed(2)} 秒）`)
    const st = h.hub.streamState()
    const n = h.emitted.length
    check(n >= 120, `90 秒至少 120 条（实际 ${n} 条，约 ${(n / 90).toFixed(2)} 条/秒）`)
    const gap = maxGapMs(h.emitted)
    check(gap <= 3000, `最大空档 ≤3 秒（实际 ${(gap / 1000).toFixed(2)} 秒）`)
    check(Number(st.voice?.rewritten || 0) >= 100, `小鱼改写池持续供词（rewritten=${st.voice?.rewritten}）`)
    check(Number(st.voice?.pending || 0) === 0, `没有长期压着没处理的句子（pending=${st.voice?.pending}）`)
    check(h.emitted.every((x) => !/A片第/.test(x.text)), '上屏不是观众原句（都经过小鱼改写）')

    /* 暂停再恢复：不能涌出 0 秒的旧词，恢复后要接着当前秒。 */
    h.emitted.length = 0
    h.hub.onPlayerTime({ sec: 90, duration: 240, paused: true, at: h.clock })
    for (let i = 0; i < 10; i++) { h.advance(100); h.hub.pumpPerformance() }
    check(h.emitted.length === 0, '暂停期间不出弹幕')
    h.hub.onPlayerTime({ sec: 90, duration: 240, paused: false, at: h.clock })
    await h.play(90, 5, { stepMs: 100 })
    check(h.emitted.length > 0, '恢复后重新出弹幕')
    const lastSec = Number(h.hub.streamState().lastSec)
    check(lastSec >= 89, `恢复后用的是当前播放位置（lastSec=${lastSec}）`)
    const oldWords = h.emitted.filter((x) => /第[0-9]秒/.test(x.text) && /第(?:[0-9]|[1-8][0-9])秒/.test(x.text))
    check(oldWords.length === 0, '没有把片头旧秒数的词搬到 90 秒')
  } finally {
    try { rmSync(h.dir, { recursive: true, force: true }) } catch { }
  }
} catch (e) {
  console.log('  ❌ 异常：' + String(e?.stack || e))
  fail++
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
