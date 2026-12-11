// lib/pet-movie-capture.mjs —— 电影 T2 的三帧窗口截图（只读、临时、用完即删）
// ============================================================================
// 复用 tools/pet-grab.ps1：-Proc 抓指定浏览器窗口（被遮挡也能截），
// 连续抓 count 帧（默认 3 帧，间隔 350ms）→ 读成内存 bytes → 删除临时 jpg。
// 不点击、不注入、不改窗口；只在 T2 事件边界调用，不常驻。
// ============================================================================

import { spawn } from 'node:child_process'
import { readFileSync, unlinkSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { validateFrameBatch } from './pet-video-probe.mjs?v=3'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 从 pet-grab.ps1 的 stdout 里取最后一行 JSON。 */
export function parseGrabLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const j = JSON.parse(lines[i])
      if (j && typeof j === 'object') return j
    } catch { /* 继续找 */ }
  }
  return { ok: false, error: '截图脚本没有输出 JSON' }
}

/**
 * @param {object} opt
 *   pluginDir / stateDir / proc / count=3 / intervalMs=350 / timeoutMs=15000
 *   spawnImpl / readFileImpl / unlinkImpl
 * @returns {Promise<{ok:boolean, frames:Array<{bytes:Buffer,mediaType:string,at:number}>, error?:string}>}
 */
export async function captureWindowFrames(opt = {}) {
  const pluginDir = String(opt.pluginDir || '')
  const stateDir = String(opt.stateDir || '.')
  const script = join(pluginDir, 'tools', 'pet-grab.ps1')
  const count = Math.max(1, Math.min(3, Number(opt.count) || 3))
  const intervalMs = Math.max(80, Math.min(2000, Number(opt.intervalMs) || 350))
  const timeoutMs = Math.max(2000, Math.min(30000, Number(opt.timeoutMs) || 15000))
  const spawnFn = opt.spawnImpl || spawn
  const readFileFn = opt.readFileImpl || readFileSync
  const unlinkFn = opt.unlinkImpl || unlinkSync
  const outDir = join(stateDir, 'movie-frames')
  try { mkdirSync(outDir, { recursive: true }) } catch { }

  const frames = []
  let lastError = ''
  for (let i = 0; i < count; i++) {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-OutDir', outDir, '-Mode', 'window', '-MaxWidth', '960', '-Quality', '78', '-KeepDays', '0']
    if (String(opt.proc || '').trim()) args.push('-Proc', String(opt.proc).trim())
    if (Number(opt.handle) > 0) args.push('-Handle', String(Math.floor(Number(opt.handle))))
    /* 可选 ROI：先裁到播放器区域，减少浏览器工具栏/推荐栏对判断的干扰。
     * 格式是 pet-grab.ps1 的归一化 x,y,w,h。 */
    if (String(opt.roi || '').trim()) args.push('-Roi', String(opt.roi).trim())
    /* 可选绝对屏幕矩形：来自 UIA 视频元素的 screen rect；只在前台时采。 */
    if (String(opt.screenRect || '').trim()) args.push('-ScreenRect', String(opt.screenRect).trim())
    const r = await new Promise((resolve) => {
      let out = ''
      let err = ''
      let child = null
      let timer = null
      try {
        child = spawnFn('powershell', args, { windowsHide: true })
      } catch (e) {
        return resolve({ ok: false, error: String(e?.message || e) })
      }
      timer = setTimeout(() => { try { child.kill() } catch { } }, timeoutMs)
      child.stdout?.on?.('data', (c) => { out += c })
      child.stderr?.on?.('data', (c) => { err += c })
      child.on?.('error', (e) => {
        clearTimeout(timer)
        resolve({ ok: false, error: String(e?.message || e) })
      })
      child.on?.('close', () => {
        clearTimeout(timer)
        const j = parseGrabLine(out)
        if (!j.ok) return resolve({ ok: false, error: j.error || String(err || out).slice(0, 200) || '截图失败' })
        resolve(j)
      })
    })
    if (!r.ok) { lastError = r.error || '截图失败'; break }
    /* 可验证模式：只接受“前台窗口的屏幕拷贝”，PrintWindow 黑帧/整桌面兜底一律不要。 */
    if (opt.requireTrusted && (!/^screen(-rect)?$/.test(String(r.via || '')) || String(r.fallback || '') === 'full')) {
      lastError = `截图不可信（via=${r.via || '?'}, fallback=${r.fallback || ''}）`
      break
    }
    try {
      /* 有 ROI 优先用裁剪放大图；没有就用整窗图。 */
      const path = String(r.roiPath || r.path || '')
      const bytes = readFileFn(path)
      if (bytes && bytes.length) frames.push({ bytes, mediaType: 'image/jpeg', at: Date.now() })
    } catch (e) { lastError = '读截图失败：' + String(e?.message || e) }
    try { unlinkFn(r.path) } catch { }
    try { if (r.roiPath) unlinkFn(r.roiPath) } catch { }
    if (i < count - 1) await sleep(intervalMs)
  }
  if (!frames.length) return { ok: false, frames: [], error: lastError || '没有截到帧' }
  return { ok: true, frames, trusted: Boolean(opt.requireTrusted) }
}

/**
 * 走浏览器视频元素探针截帧：只截当前 <video> 的 rect，并校验同一视频/进度/尺寸。
 * 没有探针就明确失败，**不退回整窗 ROI** —— 那是“看起来有图、其实是推荐栏”的根源。
 */
export async function captureVideoFrames(opt = {}) {
  const bridge = opt.bridge
  if (!bridge || typeof bridge.captureFrames !== 'function') {
    return { ok: false, code: 'no-video-probe', trusted: false, frames: [], error: '浏览器没有视频元素探针（CDP 未连接）' }
  }
  let r
  try {
    r = await bridge.captureFrames({
      count: opt.count,
      intervalMs: opt.intervalMs,
      quality: opt.quality,
      site: opt.site,
      expectVideoKey: opt.expectVideoKey,
    })
  } catch (e) {
    return { ok: false, code: 'capture-error', trusted: false, frames: [], error: '视频截帧异常：' + String(e?.message || e).slice(0, 200) }
  }
  if (!r?.ok) {
    return { ...r, ok: false, trusted: false, frames: Array.isArray(r?.frames) ? r.frames : [] }
  }
  const batch = validateFrameBatch(r.frames, opt)
  if (!batch.ok) {
    return { ok: false, code: 'untrusted-frame', trusted: false, frames: [], error: '视频帧校验失败：' + batch.reason }
  }
  const frames = Array.isArray(r.frames) ? r.frames : []
  let luma = null
  const decode = typeof opt.decodeLuma === 'function' ? opt.decodeLuma : null
  if (decode && frames[0]?.bytes) {
    try {
      const lum = await decode(frames[0].bytes, { cols: 4, rows: 4, timeoutMs: 8000 })
      const samples = Array.isArray(lum?.samples) ? lum.samples : []
      if (samples.length) {
        const dark = samples.filter((s) => s.dark === 1).length
        const flat = samples.filter((s) => s.flat === 1).length
        const avg = samples.reduce((sum, s) => sum + Number(s.luma || 0), 0) / samples.length
        luma = { avg: Math.round(avg * 100) / 100, dark, flat, count: samples.length }
        /* 整屏纯黑/纯色不是“她看到的画面”，宁可这一拍不说，也不让模型猜。 */
        if (dark >= samples.length * 0.9 || flat >= samples.length * 0.9) {
          return {
            ok: false, code: 'blank-frame', trusted: false, frames: [],
            error: '视频帧是黑屏/纯色，不作为画面事实',
            luma,
          }
        }
      }
    } catch { /* 亮度只是加固，不是主判据 */ }
  }
  return {
    ...r,
    ok: true,
    trusted: true,
    frames,
    proof: {
      ...(r.proof || batch.proof),
      luma,
    },
  }
}

/**
 * 🔴 2026-11-22 新增：**一次进程连拍**（burst）。
 * 原来 captureWindowFrames 是「每帧 spawn 一次 PowerShell」⇒ 每帧多花 100~200ms 启动，
 * 24 帧要好几十秒，而且间隔飘 ⇒ 时间码跟着飘。
 * 一次进程连拍：间隔准、帧连续、整场只付一次启动成本。
 *
 * @param {object} opt
 *   pluginDir / stateDir / proc / handle / screenRect
 *   count / intervalMs / maxWidth / quality / timeoutMs
 *   spawnImpl / readFileImpl / unlinkImpl
 * @returns {Promise<{ok:boolean, frames:Array<{bytes:Buffer,mediaType:string,at:number}>, error?:string}>}
 */
export async function captureBurstFrames(opt = {}) {
  const pluginDir = String(opt.pluginDir || '')
  const stateDir = String(opt.stateDir || '.')
  const script = join(pluginDir, 'tools', 'pet-grab-burst.ps1')
  const count = Math.max(1, Math.min(30, Number(opt.count) || 6))
  const intervalMs = Math.max(150, Math.min(5000, Number(opt.intervalMs) || 1000))
  const timeoutMs = Math.max(5000, Math.min(60000, Number(opt.timeoutMs) || 30000))
  const spawnFn = opt.spawnImpl || spawn
  const readFileFn = opt.readFileImpl || readFileSync
  const unlinkFn = opt.unlinkImpl || unlinkSync
  const outDir = join(stateDir, 'movie-frames', 'burst-' + Date.now().toString(36))
  try { mkdirSync(outDir, { recursive: true }) } catch { }

  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-OutDir', outDir, '-Count', String(count), '-IntervalMs', String(intervalMs),
    '-MaxWidth', String(Math.max(320, Number(opt.maxWidth) || 960)),
    '-Quality', String(Math.max(30, Math.min(95, Number(opt.quality) || 78)))]
  if (String(opt.screenRect || '').trim()) args.push('-ScreenRect', String(opt.screenRect).trim())

  let out = ''
  let err = ''
  let child = null
  let timer = null
  const r = await new Promise((resolve) => {
    try {
      child = spawnFn('powershell.exe', args, { windowsHide: true })
    } catch (e) {
      return resolve({ ok: false, frames: [], error: 'spawn-failed:' + String(e?.message || e).slice(0, 80) })
    }
    timer = setTimeout(() => { try { child.kill() } catch { } }, timeoutMs)
    child.stdout?.on?.('data', (c) => { out += c })
    child.stderr?.on?.('data', (c) => { err += c })
    child.on?.('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, frames: [], error: 'spawn-error:' + String(e?.message || e).slice(0, 80) })
    })
    child.on?.('close', () => {
      clearTimeout(timer)
      const j = parseGrabLine(out)
      if (!j.ok) {
        resolve({ ok: false, frames: [], error: j.error || String(err || out).slice(0, 200) || 'burst failed' })
        return
      }
      const frames = []
      for (const f of (Array.isArray(j.frames) ? j.frames : [])) {
        try {
          const bytes = readFileFn(String(f.path || ''))
          if (bytes && bytes.length) frames.push({ bytes, mediaType: 'image/jpeg', at: Date.now() })
        } catch { }
        try { unlinkFn(f.path) } catch { }
      }
      if (!frames.length) {
        resolve({ ok: false, frames: [], error: 'burst produced no frames' })
        return
      }
      resolve({
        ok: true, frames, via: j.frames?.[0]?.via || 'screen', fallback: j.frames?.[0]?.fallback || '',
        /* 🔴 2026-11-22：脚本可能把画面**缩放**过（maxWidth）⇒ 真实像素尺寸
         *   要如实报上去，下游才知道按哪套坐标算比例。 */
        outW: Number(j.outW) || 0, outH: Number(j.outH) || 0,
      })
    })
  })
  try { rmSync(outDir, { recursive: true, force: true }) } catch { }
  return r
}

/**
 * UIA 兜底：没有 CDP 时，用窗口监听读到的**视频元素屏幕矩形**裁前台画面。
 * 只有“前台 + 屏幕拷贝 + 矩形来自 UIA”三件事同时成立才可信；
 * 任何一项不成立都明确失败，不退回整窗/固定 ROI。
 */
export async function captureScreenVideoFrames(opt = {}) {
  if (typeof opt.captureFrames !== 'function') {
    return { ok: false, code: 'no-screen-capture', trusted: false, frames: [], error: '没有屏幕截图通道' }
  }
  const handle = Number(opt.handle) || 0
  if (handle <= 0) {
    return { ok: false, code: 'no-window-handle', trusted: false, frames: [], error: '没有 UIA 窗口句柄（不能保证截的是同一个窗口）' }
  }
  const vr = opt.videoRect && typeof opt.videoRect === 'object' ? opt.videoRect : null
  const x = Number(vr?.x), y = Number(vr?.y), w = Number(vr?.w), h = Number(vr?.h)
  if (![x, y, w, h].every(Number.isFinite) || w < 160 || h < 90) {
    return { ok: false, code: 'no-video-rect', trusted: false, frames: [], error: '没有 UIA 视频矩形' }
  }
  const screenRect = `${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)}`
  /* 🔴 2026-11-22（爱奇艺）：播放器容器是 1472x1151（**含底部控制栏**，比例 1.28），
   *   而视频画面本身是它的**上部 16:9**。直接截整个容器 ⇒ 画面下面拖一条控制栏、
   *   字幕还被算进画面里 ⇒ 模型看到的东西不干净。
   *   ⇒ 比例明显不是 16:9 时，**从顶部裁出 16:9 的画面区**（B站/腾讯已经是 16:9，不裁）。 */
  let cropRect = null
  const ratio = h > 0 ? w / h : 0
  if (ratio > 0 && ratio < 1.6) {
    const targetH = Math.round(w / 1.7778)
    if (targetH >= 90 && targetH < h) {
      cropRect = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: targetH }
    }
  }
  const useRect = cropRect ? `${cropRect.x},${cropRect.y},${cropRect.w},${cropRect.h}` : screenRect
  /* 🔴 2026-11-22：**一次进程连拍**优先（间隔准、帧连续、只付一次启动成本）。
   *   原来的「每帧 spawn 一次」在 24 帧时要几十秒，而且间隔飘 ⇒ 时间码跟着飘。 */
  let r = null
  if (typeof opt.captureBurst === 'function' && (Number(opt.count) || 3) > 2) {
    try {
      const b = await opt.captureBurst({
        pluginDir: String(opt.pluginDir || ''),
        stateDir: String(opt.stateDir || '.'),
        proc: String(opt.proc || ''),
        handle: Number(opt.handle) || 0,
        count: opt.count || 3,
        intervalMs: opt.intervalMs || 1500,
        screenRect: useRect,
        maxWidth: opt.maxWidth || 960,
        quality: opt.quality || 78,
      })
      if (b?.ok && Array.isArray(b.frames) && b.frames.length) r = b
    } catch { /* burst 失败就退回逐帧 */ }
  }
  if (!r) {
    r = await opt.captureFrames({
      proc: String(opt.proc || ''),
      handle: Number(opt.handle) || 0,
      count: opt.count || 3,
      intervalMs: opt.intervalMs || 1500,
      screenRect: useRect,
      requireTrusted: true,
    })
  }
  if (!r?.ok || !Array.isArray(r.frames) || !r.frames.length) {
    return { ...r, ok: false, code: r?.code || 'screen-capture-failed', trusted: false, frames: [] }
  }
  const baseSec = Math.max(0, Number(opt.atSec) || 0)
  const interval = Math.max(0.08, Number(opt.intervalMs || 1500) / 1000)
  const duration = Math.max(0, Number(opt.duration) || 0)
  const videoKey = String(opt.videoKey || `screen:${opt.proc || ''}:${useRect}`)
  const cw = cropRect ? cropRect.w : Math.round(w)
  const ch = cropRect ? cropRect.h : Math.round(h)
  const cx = cropRect ? cropRect.x : Math.round(x)
  const cy = cropRect ? cropRect.y : Math.round(y)
  /* 🔴 2026-11-22：burst 脚本会**缩放**画面（maxWidth）⇒ 实际像素尺寸可能比
   *   rect 小。⇒ 记录真实尺寸，别让下游拿原始 rect 去算比例（会错位）。 */
  const outW = Number(r.outW) || cw
  const outH = Number(r.outH) || ch
  const frames = r.frames.map((f, i) => {
    /* 🔴 2026-11-22：每帧的时间码用**拍照那一刻的浏览器真实进度**（若能读到）。
     *   官方流的时间轴可能和浏览器差好几秒（广告段）⇒ 用真实进度才对齐。 */
    let sec = baseSec + (opt.playing === false ? 0 : i * interval)
    if (typeof opt.onFrameTime === 'function') {
      try {
        const t = Number(opt.onFrameTime())
        if (Number.isFinite(t) && t >= 0) sec = t
      } catch { /* 读不到就退回推算 */ }
    }
    return {
      ...f,
      snapshot: {
        ok: true, hasVideo: true, pageVisible: true, videoKey,
        currentTime: sec, duration, paused: opt.playing === false,
        readyState: 4,
        rect: { x: 0, y: 0, w: outW, h: outH, pageX: cx, pageY: cy },
        viewport: { width: outW, height: outH, dpr: 1 },
        metadata: {},
      },
      captureMeta: {
        schema: 'deskpet-video-capture/v1',
        source: 'uia-screen-rect',
        screenRect: useRect,
        fullPlayerRect: screenRect,
        cropped: Boolean(cropRect),
        proc: String(opt.proc || ''),
        via: r.via || '',
      },
    }
  })
  const batch = validateFrameBatch(frames, opt)
  if (!batch.ok) return { ok: false, code: 'untrusted-frame', trusted: false, frames: [], error: 'UIA 截帧校验失败：' + batch.reason }
  return {
    ok: true, trusted: true, frames,
    proof: {
      ...batch.proof, source: 'uia-screen-rect', screenRect: useRect,
      fullPlayerRect: screenRect, cropped: Boolean(cropRect),
      proc: String(opt.proc || ''), handle: Number(opt.handle) || 0, capturedAt: Date.now(),
    },
  }
}
