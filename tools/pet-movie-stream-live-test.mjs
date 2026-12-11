/**
 * tools/pet-movie-stream-live-test.mjs
 * ============================================================================
 * 🔴 真机联网验证（不进 selfcheck，手动跑）：
 *   用**真的** B站接口取一部**没看过的新视频**的弹幕，走**真的** hub 链路，
 *   量三件事：
 *     ① 从认片到弹幕流就绪要多久（点开→有词的总延迟）
 *     ② 模拟播放 30 秒能吐多少条（连续不中断）
 *     ③ 每一条是不是都落在对应秒（对得上）
 *
 * 用法：node tools/pet-movie-stream-live-test.mjs [BV号]
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { createMovieHub } = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)

const BV = String(process.argv[2] || 'BV1rhyszPE6p')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const dir = mkdtempSync(join(tmpdir(), 'pet-stream-live-'))
let clock = 1_790_000_000_000
const emitted = []
try {
  const hub = createMovieHub({
    stateDir: dir,
    now: () => clock,
    /* 真机只验证“流 + 密度”；小鱼化出口用最简 fake（正式路径没改写不发原话）。 */
    voiceRewriter: {
      request: () => false,
      textFor: (id, index) => '小鱼说第' + index + '条',
      info: () => ({ calls: 1, ok: 1, failed: 0, rewritten: 1, inFlight: false, lastError: '' }),
      forget: () => {},
      stateOf: () => new Map(),
    },
    queueDm: (text, kind, meta) => { emitted.push({ text, kind, meta, at: clock }); return true },
    log: (m) => { if (/弹幕流|换片/.test(String(m))) console.log('  [log] ' + m) },
  })
  hub.setSetting('liveOn', true)
  hub.setSetting('smartOn', true)
  /* 模拟真机：窗口监听的拍刚探过 CDP（没有调试端口）⇒ identify 复用这次结果，
   * 不再重复等 1.2 秒超时。 */
  hub._S.bridge = { ok: false, code: 'no-target', at: clock }

  const t0 = Date.now()
  const url = `https://www.bilibili.com/video/${BV}`
  const r = await hub.identify({
    obs: { fg: { title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge' }, tops: [] },
    url, auto: true,
  })
  if (!r.ok) throw new Error('认片失败：' + (r.error || '?'))
  const cand = r.candidate || {}
  console.log(`认片：${cand.title || '?'} / ${cand.durationSec || '?'} 秒 / ${Date.now() - t0}ms`)
  if (!cand.title) throw new Error('没拿到片名，停止')
  const c = await hub.confirm(cand.title)
  if (!c.ok) throw new Error('建档失败：' + (c.error || '?'))
  const pid = c.profile.id
  hub._S.lastSource = { site: 'bilibili', bvid: BV }
  hub._S.liveScene = 'video'

  /* 等弹幕流就绪（真实网络） */
  let st = null
  let readyMs = -1
  for (let i = 0; i < 200; i++) {
    st = hub.streamState()
    if (st.count > 0 || st.error) { readyMs = Date.now() - t0; break }
    await sleep(50)
  }
  if (!st || !st.count) throw new Error('弹幕流没就绪：' + (st?.error || '超时'))
  console.log(`弹幕流：${st.count} 条 / 就绪耗时 ${readyMs}ms / 接口耗时 ${st.tookMs}ms`)

  /* 模拟播放 45 秒（假时钟，真实发送逻辑） */
  const dur = Number(cand.durationSec) || 600
  const openedAt = clock
  for (let i = 0; i <= 450; i++) {
    clock += 100
    hub.onPlayerTime({ sec: (i * 100) / 1000, duration: dur, paused: false, at: clock })
    hub.pumpPerformance()
  }
  const in30 = emitted.filter((x) => (x.at - openedAt) / 1000 <= 30)
  const firstAt = emitted.length ? emitted[0].at : 0
  const firstDelay = emitted.length ? (firstAt - openedAt) / 1000 : -1
  const maxGap = (() => {
    let g = 0
    for (let i = 1; i < in30.length; i++) g = Math.max(g, in30[i].at - in30[i - 1].at)
    return g
  })()
  console.log('')
  console.log(`第一条：${firstDelay.toFixed(2)} 秒（含真实取弹幕 ${readyMs}ms）`)
  console.log(`30 秒条数：${in30.length}`)
  console.log(`最大空档：${(maxGap / 1000).toFixed(1)} 秒`)
  console.log(`密度：${(in30.length / 30).toFixed(2)} 条/秒`)
  console.log('')
  console.log('前 12 条：')
  for (const x of emitted.slice(0, 12)) console.log(`  ${((x.at - openedAt) / 1000).toFixed(1)}s  ${x.text}`)
  console.log('')
  console.log('30~40 秒的 12 条：')
  const from30 = emitted.filter((x) => (x.at - openedAt) / 1000 >= 30).slice(0, 12)
  for (const x of from30) console.log(`  ${((x.at - openedAt) / 1000).toFixed(1)}s  ${x.text}`)

  const pass1 = firstDelay >= 0 && firstDelay + readyMs / 1000 <= 2.5
  const pass2 = in30.length >= 27
  const pass3 = maxGap <= 3000
  console.log('')
  console.log(`判定：①点开≤2.5秒有词 ${pass1 ? 'PASS' : 'FAIL'} / ②30秒≥27条 ${pass2 ? 'PASS' : 'FAIL'} / ③最大空档≤3秒 ${pass3 ? 'PASS' : 'FAIL'}`)
  process.exit(pass1 && pass2 && pass3 ? 0 : 1)
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
}
