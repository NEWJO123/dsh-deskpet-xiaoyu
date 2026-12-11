/**
 * tools/pet-movie-capture-test.mjs —— 电影 T2 三帧截图包装（离线假进程）
 * 守：pet-grab JSON 解析、三帧收集、临时文件读完即删、失败返回不抛。
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { captureScreenVideoFrames, captureVideoFrames, captureWindowFrames, parseGrabLine } from '../lib/pet-movie-capture.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => { if (v) ok(m); else bad(m); return Boolean(v) }

function snap(t = 10, key = 'v1') {
  return {
    ok: true, hasVideo: true, pageVisible: true, videoKey: key,
    currentTime: t, duration: 100, paused: false, readyState: 4,
    rect: { x: 80, y: 40, w: 900, h: 506, pageX: 80, pageY: 40 },
    viewport: { width: 1280, height: 800, dpr: 1 },
    metadata: {},
  }
}
function fakeVideoBridge(opt = {}) {
  const frames = (opt.times || [10, 11.5, 13]).map((t) => ({
    bytes: Buffer.alloc(2048, 1), mediaType: 'image/jpeg', at: Date.now(), snapshot: snap(t, opt.key || 'v1'),
  }))
  return {
    captureFrames: async () => opt.fail
      ? { ok: false, code: opt.fail.code || 'bad', error: opt.fail.error || '失败', frames: [] }
      : { ok: true, trusted: true, frames, proof: { videoKey: opt.key || 'v1', frames: frames.length, monotonic: true } },
  }
}
function fakeSpawnFactory(paths) {
  let i = 0
  return (cmd, args) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    const path = paths[Math.min(i++, paths.length - 1)]
    process.nextTick(() => {
      child.stdout.emit('data', JSON.stringify({ ok: true, path, w: 960, h: 540 }) + '\n')
      child.emit('close', 0)
    })
    return child
  }
}

console.log('电影 T2 三帧截图（离线）\n')
try {
  check(parseGrabLine('noise\n{"ok":true,"path":"x"}\n').ok === true, 'parseGrabLine：取最后一行 JSON')
  check(parseGrabLine('{"ok":false,"error":"nope"}').ok === false, 'parseGrabLine：失败 JSON 如实返回')
  check(parseGrabLine('not json').ok === false, 'parseGrabLine：坏输出不抛')

  const dir = mkdtempSync(join(tmpdir(), 'dp-movie-capture-'))
  const paths = [join(dir, 'a.jpg'), join(dir, 'b.jpg'), join(dir, 'c.jpg')]
  let unlinked = 0
  const r = await captureWindowFrames({
    pluginDir: '.', stateDir: dir, proc: 'msedge', count: 3, intervalMs: 1,
    spawnImpl: fakeSpawnFactory(paths),
    readFileImpl: () => Buffer.from('jpg'),
    unlinkImpl: () => { unlinked++ },
  })
  check(r.ok && r.frames.length === 3, 'capture：三帧都收集到')
  check(r.frames.every((f) => f.bytes.toString() === 'jpg'), 'capture：bytes 读出来了')
  check(unlinked === 3, 'capture：三帧临时文件读完即删')

  /* 新链路：只认视频元素探针，不退回整窗 ROI。 */
  const noProbe = await captureVideoFrames({})
  check(noProbe.ok === false && noProbe.code === 'no-video-probe', '视频采集：没有探针 ⇒ 明确失败，不退回截窗')
  const viaBridge = await captureVideoFrames({ bridge: fakeVideoBridge() })
  check(viaBridge.ok === true && viaBridge.trusted === true && viaBridge.frames.length === 3, '视频采集：探针三帧通过校验')
  check(viaBridge.proof && viaBridge.proof.videoKey === 'v1' && viaBridge.proof.frames === 3, '视频采集：带同视频证明')
  const changed = await captureVideoFrames({ bridge: fakeVideoBridge({ fail: { code: 'video-changed', error: '换了' } }) })
  check(changed.ok === false && changed.code === 'video-changed', '视频采集：桥报换视频 ⇒ 不采')
  const blank = await captureVideoFrames({
    bridge: fakeVideoBridge(),
    decodeLuma: async () => ({ ok: true, samples: Array.from({ length: 16 }, () => ({ luma: 0, dark: 1, flat: 1 })) }),
  })
  check(blank.ok === false && blank.code === 'blank-frame', '视频采集：黑屏/纯色帧 ⇒ blank-frame')

  const screenFrames = [0, 1, 2].map(() => ({ bytes: Buffer.alloc(2048, 2), mediaType: 'image/jpeg', at: Date.now() }))
  const fb = await captureScreenVideoFrames({
    captureFrames: async () => ({ ok: true, via: 'screen-rect', frames: screenFrames }),
    videoRect: { x: 80, y: 446, w: 1205, h: 679 },
    proc: 'msedge', handle: 123456, atSec: 58, duration: 71, intervalMs: 500,
  })
  check(fb.ok === true && fb.trusted === true && fb.frames.length === 3, 'UIA 兜底：视频矩形 + 前台屏幕拷贝 ⇒ 可信三帧')
  check(fb.proof?.source === 'uia-screen-rect' && fb.proof?.screenRect === '80,446,1205,679', 'UIA 兜底：带屏幕矩形证明')
  const fbNoRect = await captureScreenVideoFrames({ captureFrames: async () => ({ ok: true, frames: screenFrames }), videoRect: null, handle: 123456 })
  check(fbNoRect.ok === false && fbNoRect.code === 'no-video-rect', 'UIA 兜底：没有视频矩形 ⇒ 明确失败')
  const fbNoHandle = await captureScreenVideoFrames({ captureFrames: async () => ({ ok: true, frames: screenFrames }), videoRect: { x: 80, y: 446, w: 1205, h: 679 } })
  check(fbNoHandle.ok === false && fbNoHandle.code === 'no-window-handle', 'UIA 兜底：没有窗口句柄 ⇒ 失败（不跨窗口瞎截）')
  const fbPrint = await captureScreenVideoFrames({
    captureFrames: async () => ({ ok: false, error: '截图不可信（via=printwindow）' }),
    videoRect: { x: 80, y: 446, w: 1205, h: 679 }, handle: 123456,
  })
  check(fbPrint.ok === false && fbPrint.code === 'screen-capture-failed', 'UIA 兜底：PrintWindow 不可信 ⇒ 失败')
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
} finally { /* no-op */ }

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
