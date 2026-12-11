/**
 * tools/pet-video-probe-test.mjs —— 通用视频元素探针（离线）
 * ============================================================================
 * 守：
 *   ① 不依赖站点选择器：只看页面里的 <video>，支持 iframe / shadowRoot；
 *   ② 选“面积大 + 正在播 + readyState 高”的那个；
 *   ③ 只返回 video rect，不返回整窗；
 *   ④ 探针解析、可见性、连续帧校验全是纯逻辑，坏数据不抛。
 * 全部离屏：不连真浏览器、不截图。
 */
import {
  buildScanPrepareExpression, buildScanRestoreExpression, buildSeekFrameExpression,
  buildVideoProbeExpression, metadataOfProbe, parseVideoProbeValue, probeSummary,
  validateFrameBatch, validateSeekFrames, validateVideoSnapshot, VIDEO_PROBE_SCHEMA,
} from '../lib/pet-video-probe.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => { if (v) ok(m); else bad(m); return Boolean(v) }

function fakeWindow() {
  return {
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
    scrollX: 0, scrollY: 0,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  }
}
function fakeDoc(videos = []) {
  return {
    title: '测试页', visibilityState: 'visible',
    querySelectorAll: (sel) => sel === 'video' ? videos : [],
    querySelector: () => null,
  }
}
function fakeVideo(opt = {}) {
  return {
    currentTime: opt.currentTime ?? 10,
    duration: opt.duration ?? 100,
    paused: opt.paused ?? false,
    readyState: opt.readyState ?? 4,
    seeking: false, ended: false, muted: false, playbackRate: 1,
    currentSrc: opt.src || 'https://example.com/video.mp4',
    src: opt.src || 'https://example.com/video.mp4',
    poster: '',
    videoWidth: opt.videoWidth ?? 1280,
    videoHeight: opt.videoHeight ?? 720,
    mediaKeys: opt.mediaKeys ?? null,
    seekable: opt.seekable || { length: 1, start: () => 0, end: () => 100 },
    buffered: opt.buffered || { length: 1, start: () => 0, end: () => 100 },
    getBoundingClientRect: () => opt.rect || { left: 80, top: 40, width: 900, height: 506 },
  }
}
const runExpr = (doc, win = fakeWindow(), url = 'https://example.com/watch') => {
  const fn = new Function('location', 'document', 'window', 'return (' + buildVideoProbeExpression() + ')')
  return JSON.parse(fn({ href: url }, doc, win))
}

console.log('通用视频元素探针（离线）\n')
try {
  /* ── 1. 表达式本身 ── */
  const expr = buildVideoProbeExpression()
  check(typeof expr === 'string' && expr.length > 1000, '表达式：非空且足够完整')
  check(expr.includes("querySelectorAll('video')"), '表达式：找 <video>，不写站点选择器')
  check(expr.includes('shadowRoot'), '表达式：递归 shadowRoot')
  check(expr.includes('iframe'), '表达式：递归 iframe')
  check(expr.includes('getBoundingClientRect'), '表达式：读元素 rect')
  check(expr.includes('currentTime') && expr.includes('duration') && expr.includes('paused'), '表达式：读进度/总长/暂停')
  check(expr.includes('jsonld') || expr.includes('application/ld+json'), '表达式：读 JSON-LD 元数据')

  /* ── 2. 真实形状的假页面 ── */
  const doc = fakeDoc([
    fakeVideo({ rect: { left: 100, top: 60, width: 800, height: 450 }, currentTime: 12.5 }),
    fakeVideo({ rect: { left: 0, top: 0, width: 320, height: 180 }, paused: true, currentTime: 3 }),
  ])
  const raw = runExpr(doc)
  const p = parseVideoProbeValue({ result: { value: JSON.stringify(raw) } })
  check(p.ok === true && p.schema === VIDEO_PROBE_SCHEMA, '解析：探针返回可解析')
  check(p.hasVideo === true && p.videosCount === 2, '选择：能数出两个视频元素')
  check(p.rect.w === 800 && p.rect.h === 450, '选择：优先面积大的（rect 800×450）')
  check(p.currentTime === 12.5 && p.duration === 100 && p.paused === false, '进度：当前播放状态读对')
  check(p.videoKey.includes('video.mp4'), '身份：videoKey 来自 currentSrc')
  check(p.seekableFull === true && p.canSeek === true, '能力：seekable 覆盖全片 ⇒ canSeek')
  const bufferedOnly = parseVideoProbeValue({
    result: {
      value: JSON.stringify({
        schema: VIDEO_PROBE_SCHEMA, ok: true, url: 'https://example.com/watch',
        title: 't', pageVisible: true, hasVideo: true, videosCount: 1,
        videoKey: 'v', currentTime: 1, duration: 3, paused: true, readyState: 4,
        seekable: [], buffered: [{ start: 0, end: 3 }],
        rect: { x: 0, y: 0, w: 640, h: 360, pageX: 0, pageY: 0 },
      }),
    },
  })
  check(bufferedOnly.ok === true && bufferedOnly.seekableFull === true && bufferedOnly.canSeek === true, '能力：没有 seekable 但 buffered 覆盖全片也能 seek')
  check(p.videoWidth === 1280 && p.videoHeight === 720, '能力：视频原生宽高读出来')
  check(p.drmLikely === false, '能力：没有 mediaKeys ⇒ 不标 DRM')
  check(p.rect.pageX === 100 && p.rect.pageY === 60, '坐标：页面坐标可给截图用')

  /* ── 3. 无视频 / 隐藏页 ── */
  const empty = parseVideoProbeValue(runExpr(fakeDoc([])))
  check(empty.ok === true && empty.hasVideo === false && empty.videosCount === 0, '无视频：返回 hasVideo=false，不抛')
  const hiddenDoc = fakeDoc([fakeVideo()])
  hiddenDoc.visibilityState = 'hidden'
  const hidden = parseVideoProbeValue(runExpr(hiddenDoc))
  check(hidden.ok === true && hidden.pageVisible === false, '隐藏标签页：pageVisible=false')

  /* ── 4. 可见性校验 ── */
  const good = {
    ok: true, hasVideo: true, pageVisible: true, videoKey: 'v1', currentTime: 10, duration: 100,
    viewport: { width: 1280, height: 800 }, rect: { x: 80, y: 40, w: 900, h: 506, pageX: 80, pageY: 40 },
  }
  check(validateVideoSnapshot(good).ok === true, '校验：正常 video rect 通过')
  check(validateVideoSnapshot({ ...good, hasVideo: false }).reason === 'no-video', '校验：没有视频 ⇒ no-video')
  check(validateVideoSnapshot({ ...good, pageVisible: false }).reason === 'page-hidden', '校验：后台页 ⇒ page-hidden')
  check(validateVideoSnapshot({ ...good, rect: { x: 0, y: 0, w: 50, h: 20 } }).reason === 'video-rect-too-small', '校验：视频太小 ⇒ video-rect-too-small')
  check(validateVideoSnapshot({ ...good, rect: { x: 1200, y: 700, w: 500, h: 300 } }).reason === 'video-mostly-offscreen', '校验：大部分在视口外 ⇒ video-mostly-offscreen')
  check(validateVideoSnapshot({ ...good, rect: { x: 2000, y: 900, w: 500, h: 300 } }).reason === 'video-not-in-viewport', '校验：完全在视口外 ⇒ video-not-in-viewport')

  /* ── 5. 连续帧校验：同一视频 + 进度单调 + 尺寸一致 ── */
  const frame = (t, key = 'v1', bytes = 2000) => ({
    bytes: Buffer.alloc(bytes, 1),
    snapshot: { ...good, videoKey: key, currentTime: t },
  })
  const batch = validateFrameBatch([frame(10), frame(11.5), frame(13)])
  check(batch.ok === true && batch.proof.frames === 3 && batch.proof.monotonic === true, '帧批：三帧同一视频/进度向前 ⇒ 通过')
  check(batch.proof.progressBefore === 10 && batch.proof.progressAfter === 13, '帧批：记录进度前后，可回溯')
  check(validateFrameBatch([frame(10), frame(11, 'v2')]).reason === 'video-changed', '帧批：中途换视频 ⇒ video-changed')
  check(validateFrameBatch([frame(10), frame(9)]).reason === 'progress-went-backwards', '帧批：进度倒退 ⇒ progress-went-backwards')
  check(validateFrameBatch([frame(10, 'v1', 20)]).reason === 'frame-too-small', '帧批：图片太小 ⇒ frame-too-small')
  check(validateFrameBatch([]).reason === 'no-frames', '帧批：空列表 ⇒ no-frames')
  const changedDuration = [
    frame(10),
    { ...frame(11), snapshot: { ...frame(11).snapshot, duration: 102 } },
  ]
  check(validateFrameBatch(changedDuration).reason === 'duration-changed', '帧批：总长变化 ⇒ duration-changed')

  /* ── 6. 元数据/摘要 ── */
  const meta = metadataOfProbe({
    metadata: { author: '某某UP', ogDescription: '一段舞蹈', description: '简介', jsonLdDescription: 'ld' },
  })
  check(meta.creator === '某某UP' && meta.description === '一段舞蹈', '元数据：作者/简介提取')
  const sum = probeSummary(p)
  check(sum.hasVideo === true && sum.currentTime === 12.5 && sum.rect.w === 800, '摘要：给状态面板的字段正确')
  check(!JSON.stringify(sum).includes('base64') && !JSON.stringify(sum).includes('bytes'), '摘要：不含图片数据')

  /* ── 7. 预扫表达式 / seek 帧校验 ── */
  const prep = buildScanPrepareExpression(0, 'https://example.com/video.mp4')
  check(prep.includes('__deskpetScanVideo') && prep.includes('v.pause()'), '预扫：准备表达式暂停并保存句柄')
  check(prep.includes('contentDocument') && prep.includes('shadowRoot'), '预扫：支持同源 iframe / shadowRoot')
  const seekExpr = buildSeekFrameExpression(12.5, 2600)
  check(seekExpr.includes('requestVideoFrameCallback') && seekExpr.includes('mediaTime'), '预扫：seek 后用 rVFC 的 mediaTime')
  const restore = buildScanRestoreExpression()
  check(restore.includes('__deskpetScanState') && restore.includes('playbackRate'), '预扫：恢复表达式还原进度/速率/静音')
  const seekFrames = [
    { bytes: Buffer.alloc(2000), snapshot: { ...good, currentTime: 0 } },
    { bytes: Buffer.alloc(2000), snapshot: { ...good, currentTime: 30 } },
    { bytes: Buffer.alloc(2000), snapshot: { ...good, currentTime: 60 } },
  ]
  const sb = validateSeekFrames(seekFrames)
  check(sb.ok === true && sb.proof.seek === true && sb.proof.times.length === 3, '预扫：seek 帧可验证（不要求单调）')
  check(validateSeekFrames([{ ...seekFrames[0], bytes: Buffer.alloc(10) }]).reason === 'frame-too-small', '预扫：小图被拦')

  /* ── 8. 脏数据不抛 ── */
  check(parseVideoProbeValue(null).ok === false, '解析：null ⇒ 失败不抛')
  check(parseVideoProbeValue('不是 JSON').ok === false, '解析：坏 JSON ⇒ 失败不抛')
  check(parseVideoProbeValue({ result: { value: JSON.stringify({ title: '没有 url' }) } }).ok === false, '解析：缺 url ⇒ 失败不抛')
} catch (e) {
  bad('测试抛异常：' + String(e?.message || e))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
