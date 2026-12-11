/**
 * tools/pet-movie-fastdetect-test.mjs
 * ============================================================================
 * 2026-11-23 首响回归：
 *   ① 窗口监听每 700ms 的心跳也能触发认片（不再只靠 changed 事件/30 秒拍）；
 *   ② 同一窗口 2 秒内只踢一次，不能每个心跳都开一次重活；
 *   ③ 非浏览器 / 忙碌时不乱踢。
 *
 * 用法：node tools/pet-movie-fastdetect-test.mjs
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMovieHub } from '../lib/pet-movie.mjs'

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) } else { fail++; console.log('  ❌ ' + label) }
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const dir = mkdtempSync(join(tmpdir(), 'dp-fastdetect-'))
let clock = 1_000
const hub = createMovieHub({
  stateDir: dir,
  now: () => clock,
  sceneResolver: { resolve: () => ({ kind: 'video' }) },
  browserBridge: { probe: async () => null, state: () => ({}) },
  persona: () => ({ name: '小鱼' }),
  log: () => {},
})
hub.setSetting('liveOn', true)
hub.setSetting('autoDetect', false)

console.log('电影首响：窗口心跳快速认片')
try {
  const browser = { fg: { title: '某视频 - 哔哩哔哩', proc: 'msedge.exe' }, tops: [] }
  const r1 = hub.onWindowStatus(browser)
  check(r1.ok === true && r1.armed === true, '浏览器 + 视频场景 ⇒ 立即武装认片')
  check(hub._S.lastFastDetectAt === clock, '记录本次心跳时刻')

  const r2 = hub.onWindowStatus(browser)
  check(r2.skipped === 'throttle', '2 秒内重复心跳不再踢（防重复重活）')

  clock += 2_001
  const r3 = hub.onWindowStatus(browser)
  check(r3.ok === true && r3.armed === true, '超过 2 秒后能再次触发')

  const r4 = hub.onWindowStatus({ fg: { title: '记事本 - 未命名', proc: 'notepad.exe' } })
  check(r4.skipped === 'not-browser', '非浏览器窗口不踢')

  hub._S.tickBusy = true
  clock += 2_001
  const r5 = hub.onWindowStatus(browser)
  check(r5.skipped === 'busy', '已有认片拍在跑时不叠第二个')
  hub._S.tickBusy = false

  /* 静态闸：index.js 的窗口心跳真的接上了，否则前面只是单测假路径。 */
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  check(/movieHub\.onWindowStatus\?\.\(sample\)/.test(idx), 'index.js 窗口心跳已接 movieHub.onWindowStatus')
  check(/const movieTimer = setInterval\([\s\S]{0,300}?30_000/.test(idx), '30 秒兜底拍仍保留')
  await sleep(20)
} catch (e) {
  console.log('  ❌ 异常：' + String(e?.stack || e))
  fail++
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
