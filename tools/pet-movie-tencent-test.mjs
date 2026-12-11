/**
 * tools/pet-movie-tencent-test.mjs
 * ============================================================================
 * 2026-11-23 腾讯视频真机回归（离线模拟）：
 *   ① 前台是 DSH、腾讯视频在后台 tops 里：仍然能自动认领真实剧集（不再卡 pending）；
 *   ② 标签组标题「腾讯视频 和另外 N 个页面」不能当片名，要用地址栏的页面标题；
 *   ③ 自动认片仍然能从后台浏览器找到腾讯视频；但 liveScene 只认真正前台，
 *      DSH 在前台时是 other（2026-11-25 主人要求：切走就停电影弹幕）；
 *   ④ v.qq.com 首页（不是 /x/cover 剧集页）不会被当成电影自动建档。
 *
 * 不联网、不截图、不调真模型。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMovieHub } from '../lib/pet-movie.mjs'
import { createSceneResolver } from '../lib/scene.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

const URL = 'https://v.qq.com/x/cover/mzc002001hup007/c3178iu96ww.html'
const PAGE_TITLE = '《剑来》首发概念片 - 腾讯视频 和另外 2 个页面 - 个人 - Microsoft​ Edge'
const TAB_TITLE = '腾讯视频 和另外 2 个页面 - 个人 - Microsoft Edge'
const DSH = { title: 'DeepSeek Harness', proc: 'DeepSeek Harness' }
const EDGE = { title: TAB_TITLE, proc: 'msedge' }

const fakeMedia = {
  probeStreamDuration: async () => ({ ok: false, error: 'not-used' }),
  contactSheetPlan: (duration) => ({
    ok: true, durationSec: duration, cols: 5, rows: 5, perSheet: 25, everySec: 5,
    maxSheets: 12, frames: 25, sheets: [{ i: 0, startSec: 0, count: 25, everySec: 5 }],
  }),
  contactSheets: async () => ({ ok: true, cols: 5, rows: 5, sheets: [{ bytes: Buffer.from('direct'), times: [0, 10, 20] }] }),
  contactSheet: async () => ({ ok: false, error: 'not-used' }),
  tileImages: async (frames, opt = {}) => ({
    ok: true, cols: opt.cols || 5, rows: opt.rows || 5,
    sheets: [{ bytes: Buffer.from('live'), times: (frames || []).map((f) => Number(f.time) || 0) }],
  }),
  decodeSpriteLuma: async (bytes, opt = {}) => ({
    ok: true, cols: opt.cols || 5, rows: opt.rows || 5,
    samples: Array.from({ length: (opt.cols || 5) * (opt.rows || 5) }, (_, i) => ({ luma: i % 5 ? 70 : 12, dark: i % 5 ? 0 : 1, flat: 0 })),
  }),
  extractFrame: async () => ({ ok: false, error: 'not-used' }),
}

const makeHub = (extra = {}) => createMovieHub({
  stateDir: extra.stateDir || mkdtempSync(join(tmpdir(), 'dp-movie-tencent-')),
  sceneResolver: createSceneResolver(),
  browserBridge: { probe: async () => ({ ok: false, code: 'no-target', error: '没开 CDP' }), state: () => ({}) },
  browserUrlReader: async () => ({ ok: true, url: URL, title: PAGE_TITLE, proc: 'msedge' }),
  queueDm: () => {},
  searchInfo: async () => ({ year: '', genre: [], source: 'none' }),
  ...extra,
})

const cleanup = (dir) => { try { rmSync(dir, { recursive: true, force: true }) } catch { } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('腾讯视频自动认片（DSH 前台 + 后台浏览器）\n')
const dir1 = mkdtempSync(join(tmpdir(), 'dp-movie-tencent-auto-'))
try {
  const hub = makeHub({ stateDir: dir1 })
  hub.setSetting('liveOn', true)
  hub.setSetting('autoIndex', false)
  await hub.tick({
    fg: DSH,
    tops: [DSH, EDGE],
  })
  check(hub._S.lastAuto?.created === true, 'DSH 前台 + 腾讯后台：自动认领成功（不再停在 pending）')
  check(hub.state().current?.name === '《剑来》首发概念片', '片名取地址栏页面标题（不是标签组标题）')
  check(hub.state().source?.site === 'tencent', '片源识别为 tencent')
  check(hub.state().sourceUrl === URL, 'sourceUrl 是真实剧集地址')
  check(hub._S.liveScene === 'other', 'DSH 前台时 liveScene 是 other，不再冒充还在看视频')
  check(String(hub._S.lastForeground?.proc || '') === 'DeepSeek Harness', '真正前台记的是 DSH')
  check(hub.state().window?.proc === 'msedge', '电影场景窗口是后台 Edge（不是 DSH）')
} catch (e) {
  bad('自动认领测试异常：' + String(e?.stack || e))
} finally { cleanup(dir1) }

console.log('腾讯官方流失败：退回 UIA 现场连拍\n')
const dir1b = mkdtempSync(join(tmpdir(), 'dp-movie-tencent-fallback-'))
try {
  const hub = makeHub({
    stateDir: dir1b,
    media: fakeMedia,
    source: { resolve: async () => ({ ok: false, error: '官方流暂时拿不到' }) },
    captureFrames: async ({ count }) => ({
      ok: true, trusted: true,
      frames: Array.from({ length: Math.max(2, Number(count) || 3) }, (_, i) => ({
        bytes: Buffer.alloc(4096, 5), mediaType: 'image/jpeg', at: Date.now(),
      })),
    }),
  })
  const id = hub.create('腾讯兜底片').profile.id
  hub.setFile(id, URL)
  hub.onPlayerTime({
    sec: 10, duration: 120, paused: false, hwnd: 123,
    videoRect: { x: 0, y: 0, w: 800, h: 450 },
  })
  hub._S.lastWindow = { title: PAGE_TITLE, proc: 'msedge', at: Date.now() }
  const r = await hub.startIndex({ id })
  check(r.ok && r.started === true, '腾讯官方流失败：仍能开始建索引')
  for (let i = 0; i < 300 && hub._S.job; i++) await new Promise((x) => setTimeout(x, 5))
  const idx = hub.indexOf(id)
  check(Boolean(idx), '腾讯官方流失败：索引落盘')
  check(idx?.mode === 'snapshot', '腾讯官方流失败：用 UIA 连拍建立 snapshot 索引')
  check(String(idx?.meta?.frameSource || '') === 'live-screen', '腾讯官方流失败：帧源是 live-screen（不是假官方流）')
} catch (e) {
  bad('腾讯兜底测试异常：' + String(e?.stack || e))
} finally { cleanup(dir1b) }

console.log('腾讯首页不误认\n')
const dir2 = mkdtempSync(join(tmpdir(), 'dp-movie-tencent-home-'))
try {
  const hub = makeHub({
    stateDir: dir2,
    browserUrlReader: async () => ({ ok: true, url: 'https://v.qq.com', title: '腾讯视频 - 中国领先的在线视频媒体平台', proc: 'msedge' }),
  })
  hub.setSetting('autoIndex', false)
  const r = await hub.tick({ fg: DSH, tops: [DSH, EDGE] })
  check(r?.auto?.skipped === 'not-video-site' || r?.auto?.skipped === 'need-confirm', '腾讯首页不会被自动建造成电影档案')
  check(!hub.state().current, '首页没有留下 current 档案')
} catch (e) {
  bad('首页测试异常：' + String(e?.stack || e))
} finally { cleanup(dir2) }

console.log('窗口心跳：后台浏览器也能触发认片\n')
const dir3 = mkdtempSync(join(tmpdir(), 'dp-movie-tencent-heart-'))
try {
  const hub = makeHub({ stateDir: dir3 })
  const r = hub.onWindowStatus({ fg: DSH, tops: [DSH, EDGE] })
  check(r?.ok === true && r?.armed === true, '心跳从 tops 找到腾讯视频并武装认片')
  await sleep(80)
  check(hub.state().current?.name === '《剑来》首发概念片', '心跳触发的 tick 也能自动建档')
} catch (e) {
  bad('心跳测试异常：' + String(e?.stack || e))
} finally { cleanup(dir3) }

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
