/**
 * tools/pet-movie-generic-test.mjs —— 通用网页视频帧源（离线）
 * 覆盖：直链全片粗图 → 浏览器/直链当前窗口细图 → L0/L1 合并。
 * 全部用假 media / 假 bridge，不联网、不跑 ffmpeg、不调真模型。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMovieHub } from '../lib/pet-movie.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))
const DIR = mkdtempSync(join(tmpdir(), 'dp-movie-generic-'))

const sheetTimes = (n, every = 5) => Array.from({ length: n }, (_, i) => i * every)
const fakeMedia = {
  contactSheetPlan: (duration) => ({
    ok: true, durationSec: duration, cols: 5, rows: 5, perSheet: 25, everySec: 5,
    maxSheets: 12, frames: 25, estimatedImages: 1,
    sheets: [{ i: 0, startSec: 0, count: 25, everySec: 5 }],
  }),
  contactSheets: async () => ({
    ok: true, cols: 5, rows: 5, perSheet: 25, everySec: 5, tileWidth: 320,
    sheets: [{ bytes: Buffer.from('direct-sheet'), times: sheetTimes(25, 5) }],
  }),
  contactSheet: async (url, opt = {}) => ({
    ok: true, bytes: Buffer.from('direct-window'), cols: opt.cols || 5, rows: opt.rows || 3,
    count: opt.count || 15, startSec: opt.startSec || 0, everySec: opt.everySec || 3,
    times: Array.from({ length: Number(opt.count) || 15 }, (_, i) => (Number(opt.startSec) || 0) + i * (Number(opt.everySec) || 3)),
  }),
  tileImages: async (frames, opt = {}) => ({
    ok: true, cols: opt.cols || 5, rows: opt.rows || 3, perSheet: (opt.cols || 5) * (opt.rows || 3),
    sheets: [{ bytes: Buffer.from('browser-tile'), times: (frames || []).map((f) => Number(f.time) || 0) }],
  }),
  decodeSpriteLuma: async (bytes, opt = {}) => ({
    ok: true, cols: opt.cols || 1, rows: opt.rows || 1,
    samples: Array.from({ length: (opt.cols || 1) * (opt.rows || 1) }, (_, i) => ({
      luma: i % 5 === 0 ? 120 : 60, dark: 0, flat: 0,
    })),
  }),
  extractFrame: async () => ({ ok: false, error: 'not-used' }),
}

const snapshot = (extra = {}) => ({
  ok: true, url: 'https://v.qq.com/x/cover/test.html', title: '通用测试片', pageVisible: true,
  hasVideo: true, videosCount: 1, selectedIndex: 0,
  videoKey: 'page:https://v.qq.com/x/cover/test.html#~120x1280x720',
  srcKey: 'https://cdn.example/video.mp4', srcKind: 'http', stableKey: 'page:test',
  videoWidth: 1280, videoHeight: 720, mediaKeys: false,
  seekable: [{ start: 0, end: 120 }], seekableFull: true, canSeek: true, isLive: false,
  currentTime: 10, duration: 120, paused: true, readyState: 4,
  seeking: false, ended: false, muted: false, playbackRate: 1,
  rect: { x: 100, y: 50, w: 800, h: 450, pageX: 100, pageY: 50 },
  viewport: { width: 1280, height: 800, dpr: 1 },
  metadata: { pageTitle: '通用测试片', ogTitle: '通用测试片', author: '测试作者' },
  at: Date.now(),
  ...extra,
})

const makeBridge = (kind = 'http') => {
  const base = kind === 'blob'
    ? snapshot({ srcKey: 'blob:https://v.qq.com/abc', srcKind: 'blob' })
    : snapshot()
  return {
    probe: async () => base,
    scanFrames: async ({ times }) => ({
      ok: true,
      frames: (times || []).map((t) => ({
        bytes: Buffer.alloc(2000, 7), mediaType: 'image/jpeg', at: Date.now(),
        snapshot: { ...base, currentTime: t, paused: true },
      })),
      proof: { videoKey: base.videoKey, frames: (times || []).length, source: 'cdp-seek-scan' },
      trusted: true,
    }),
    captureFrames: async ({ count }) => ({
      ok: true, trusted: true,
      frames: Array.from({ length: Math.max(1, Number(count) || 3) }, (_, i) => ({
        bytes: Buffer.alloc(2000, 9), mediaType: 'image/jpeg', at: Date.now(),
        snapshot: { ...base, currentTime: (Number(base.currentTime) || 0) + i * 1.5, paused: false },
      })),
      proof: { videoKey: base.videoKey, frames: Math.max(1, Number(count) || 3), monotonic: true },
    }),
    state: () => ({}),
  }
}

const screenSheets = async ({ sheets }) => ({
  ok: true, sheets: 1, count: 1,
  cells: [{ i: sheets?.[0]?.startIndex || 0, label: '字幕', note: '屏幕上有字', kind: 'normal' }],
})

const makeHub = (bridge, extra = {}) => createMovieHub({
  stateDir: DIR,
  media: fakeMedia,
  source: {
    resolve: async () => ({ ok: false, error: 'not-used' }),
    fetchBytes: async () => Buffer.alloc(0),
  },
  screenSheets,
  labelFrames: async ({ frames }) => ({ ok: true, labels: [], count: frames.length }),
  browserBridge: bridge,
  perceiver: { observe: async () => ({ fg: { title: '通用测试片', proc: 'chrome' }, tops: [] }) },
  queueDm: () => {},
  searchInfo: async () => ({ year: '', genre: [], source: 'none' }),
  ...extra,
})

const waitJob = async (hub, kind = 'job') => {
  for (let i = 0; i < 300; i++) {
    if (!hub._S[kind]) return
    await new Promise((r) => setTimeout(r, 5))
  }
}

console.log('通用网页视频帧源（离线）\n')
try {
  /* ── 直链：全片粗图 L0 + 当前窗口细图 L1 ── */
  {
    const bridge = makeBridge('http')
    const hub = makeHub(bridge)
    const id = hub.create('直链通用片').profile.id
    hub.setFile(id, 'https://v.qq.com/x/cover/test.html')
    hub._S.bridge = snapshot()
    hub.onPlayerTime({ sec: 10, duration: 120, paused: true })
    const r = await hub.startIndex({ id })
    check(r.ok && r.started === true, '直链：能开始建索引')
    await waitJob(hub)
    const idx = hub.indexOf(id)
    check(idx?.mode === 'snapshot', '直链：建的是 snapshot 索引')
    check(idx?.meta?.provider === 'generic-frames', '直链：provider=generic-frames')
    check(idx?.meta?.framesVersion === 1, '直链：L0 完成后 framesVersion=1')
    check((idx?.samples || []).length === 25, '直链：L0 样本落盘')
    check(idx?.segments?.every((s) => s.layer === 'coarse'), '直链：L0 段标记 coarse')

    const sr = await hub.startSheetScan({ id, limit: 2 })
    check(sr.ok && sr.job.mode === 'generic', '直链：窗口扫描走 generic')
    await waitJob(hub, 'sheetJob')
    const idx2 = hub.indexOf(id)
    check(idx2?.meta?.framesVersion === 2, '直链：L1 完成后 framesVersion=2')
    check((idx2?.samples || []).some((s) => s.layer === 'fine'), '直链：细样本写进 samples')
    check((idx2?.segments || []).some((s) => s.layer === 'fine'), '直链：细段覆盖粗段')
    check((idx2?.cells || []).length >= 1, '直链：L1 标注落进 cells')
  }

  /* ── blob/MSE：浏览器 seek 帧源 ── */
  {
    const bridge = makeBridge('blob')
    const hub = makeHub(bridge)
    const id = hub.create('浏览器通用片').profile.id
    hub.setFile(id, 'https://v.qq.com/x/cover/test.html')
    hub._S.bridge = snapshot({ srcKey: 'blob:https://v.qq.com/abc', srcKind: 'blob' })
    hub.onPlayerTime({ sec: 10, duration: 120, paused: true })
    const r = await hub.startIndex({ id })
    check(r.ok && r.started === true, '浏览器：能开始建索引')
    await waitJob(hub)
    const idx = hub.indexOf(id)
    check(idx?.mode === 'snapshot', '浏览器：建的是 snapshot 索引')
    check(idx?.meta?.provider === 'generic-frames', '浏览器：provider=generic-frames')
    check(idx?.meta?.frameSource === 'browser-frames', '浏览器：帧源标记 browser-frames')
    check((idx?.samples || []).length > 0, '浏览器：真实帧样本落盘')

    const sr = await hub.startSheetScan({ id, limit: 2 })
    check(sr.ok && sr.job.mode === 'generic', '浏览器：窗口扫描走 generic')
    await waitJob(hub, 'sheetJob')
    const idx2 = hub.indexOf(id)
    check(idx2?.meta?.framesVersion === 2, '浏览器：L1 完成后 framesVersion=2')
    check((idx2?.segments || []).some((s) => s.layer === 'fine'), '浏览器：细段覆盖粗段')
  }

  /* ── 播放器不让人拖进度条 ⇒ 只能实时陪看；现场看到的画面要存回索引 ── */
  {
    const bridge = makeBridge('blob')
    bridge.scanFrames = async () => ({ ok: false, code: 'seek-rejected', error: '不让人拖进度条' })
    let t2Calls = 0
    const hub = makeHub(bridge, {
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
      analyzeMovieFrames: async ({ frames, event }) => {
        t2Calls++
        return {
          ok: true, scene: '两个人在说话', action: '其中一个抬头', mood: '平静',
          tags: ['quiet'], importance: 0.3, confidence: 0.8, evidence: '三帧里都有角色',
          effect: { type: 'none', intensity: 0 }, danmaku: [], frames: frames.length,
        }
      },
    })
    const id = hub.create('不让拖的片').profile.id
    hub.setFile(id, 'https://v.qq.com/x/cover/test.html')
    hub._S.bridge = snapshot({ srcKey: 'blob:https://v.qq.com/abc', srcKind: 'blob' })
    hub.onPlayerTime({ sec: 10, duration: 120, paused: true })
    await hub.startIndex({ id })
    await waitJob(hub)
    const idx = hub.indexOf(id)
    check(idx?.mode === 'live', '拒绝 seek：索引退回 live（不假装提前看过）')
    check(idx?.meta?.provider === 'generic', '拒绝 seek：provider=generic')

    /* 现场看的一拍要写回索引 ⇒ 第二次看这段就有依据了。 */
    hub.setSetting('autoDetect', false)
    hub.setSetting('liveOn', true)
    hub._S.lastWindow = { title: '不让拖的片', proc: 'msedge', at: Date.now() }
    hub._S.playerClock = { sec: 12, duration: 120, paused: false, at: Date.now() }
    hub._S.bridge = null
    hub._S.playStartAt = 0
    hub._S.lastPos = null
    const tick = await hub.smartTick()
    for (let i = 0; i < 80 && !hub._S.smart.lastT2; i++) await new Promise((r) => setTimeout(r, 5))
    check(t2Calls >= 1, '拒绝 seek：照样能现场看图（T2 跑起来）')
    const idx2 = hub.indexOf(id)
    const liveCells = (idx2?.cells || []).filter((c) => c.source === 'live-t2')
    check(liveCells.length >= 1, '拒绝 seek：现场画面写回索引（live-t2 cell）')
    check(Number(liveCells[0]?.time) >= 0 && Number(liveCells[0]?.time) < 120, '拒绝 seek：写回的 cell 带真实时间码')
    check(String(liveCells[0]?.label || '').includes('说话'), '拒绝 seek：cell 里是模型看到的画面')
  }
  /* ── 无 CDP / 无直链：UIA 视频矩形 + 屏幕连拍兜底 ── */
  {
    const noCdpBridge = {
      probe: async () => ({ ok: false, code: 'no-target', error: '没开 CDP' }),
      state: () => ({}),
    }
    const liveFrames = async ({ count }) => ({
      ok: true, trusted: true,
      frames: Array.from({ length: Math.max(2, Number(count) || 3) }, (_, i) => ({
        bytes: Buffer.alloc(2048, 11), mediaType: 'image/jpeg', at: Date.now(),
      })),
    })
    const hub = makeHub(noCdpBridge, { captureFrames: liveFrames })
    const id = hub.create('无CDP通用片').profile.id
    hub.setFile(id, 'https://v.qq.com/x/cover/no-cdp.html')
    /* 窗口监听在真实机器上会给：视频矩形 + hwnd + 播放头；这里模拟这三件。 */
    hub.onPlayerTime({
      sec: 10, duration: 120, paused: false, hwnd: 123,
      videoRect: { x: 0, y: 0, w: 800, h: 450 },
    })
    const r = await hub.startIndex({ id })
    check(r.ok && r.started === true, '无CDP：能开始建索引')
    await waitJob(hub)
    const idx = hub.indexOf(id)
    check(idx?.mode === 'snapshot', '无CDP：建的是 snapshot 索引')
    check((idx?.samples || []).length > 0, '无CDP：UIA 屏幕连拍样本落盘')
    check(String(idx?.meta?.frameSource || '') === 'live-screen', `无CDP：帧源标记 live-screen（${idx?.meta?.frameSource}）`)
    check((idx?.segments || []).length > 0, '无CDP：索引有可表演段')
    const sr = await hub.startSheetScan({ id, limit: 2 })
    check(sr.ok, '无CDP：播放中也允许开预扫（不强制暂停）')
    await waitJob(hub, 'sheetJob')
  }
} catch (e) {
  bad('测试抛异常：' + String(e?.message || e))
}

try { rmSync(DIR, { recursive: true, force: true }) } catch { }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
