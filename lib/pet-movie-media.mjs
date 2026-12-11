// lib/pet-movie-media.mjs —— 调 ffmpeg/ffprobe 取本地信号（只读、不落盘、可超时）
// ============================================================================
// 规矩（照 dsh-douyin-scroll 的做法，别自己加第四条路）：
//   ① 只读：只解码，不改文件、不写盘；
//   ② 不落盘：帧走 stdout 管道，算完就扔；
//   ③ 每次调用都有超时 + 可杀，超时算"没拿到"，不假装成功；
//   ④ 拿不到就报"没拿到"（永不静默降级）。
//
// ⚠️ 实测坑（这台机器）：
//   · ffmpeg 9 已移除 `-vsync`（要用 `-fps_mode vfr`）；
//   · ffmpeg **写文件**在这台机器上会挂死 ⇒ 这里只做只读解码 + 管道输出。
// ============================================================================

import { spawn } from 'node:child_process'

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_BUFFER = 64 * 1024 * 1024

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}

/** 跑一个外部命令，带超时和杀。返回 {code, stdout, stderr, timedOut, error} */
export function runBin(bin, args, opt = {}) {
  const timeoutMs = Math.max(1000, num(opt.timeoutMs, DEFAULT_TIMEOUT_MS))
  const maxBuffer = Math.max(1024 * 1024, num(opt.maxBuffer, MAX_BUFFER))
  const binary = Boolean(opt.binary)
  const input = Buffer.isBuffer(opt.input) ? opt.input : (opt.input ? Buffer.from(String(opt.input)) : null)
  return new Promise((resolve) => {
    let child = null
    let stdout = ''
    const chunks = []
    let stdoutBytes = 0
    let stderr = ''
    let timedOut = false
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
    } catch (e) {
      resolve({ code: -1, stdout: '', stdoutBuffer: Buffer.alloc(0), stderr: '', timedOut: false, error: String(e?.message || e), spawnFailed: true })
      return
    }
    if (input) {
      /* ffmpeg 可能提前退出（坏图/坏输入），写 stdin 会 EPIPE；必须接住，不能打死宿主 */
      try {
        child.stdin?.on?.('error', () => { })
        child.stdin.write(input)
        child.stdin.end()
      } catch { }
    }
    const killer = setTimeout(() => {
      timedOut = true
      try { child.kill() } catch { }
    }, timeoutMs)
    child.stdout?.on?.('data', (c) => {
      if (binary) {
        if (stdoutBytes < maxBuffer) { chunks.push(c); stdoutBytes += c.length }
      } else if (stdout.length < maxBuffer) stdout += String(c)
    })
    child.stderr?.on?.('data', (c) => {
      if (stderr.length < maxBuffer) stderr += String(c)
    })
    child.on?.('error', (e) => {
      clearTimeout(killer)
      resolve({ code: -1, stdout, stdoutBuffer: Buffer.concat(chunks), stderr, timedOut, error: String(e?.message || e), spawnFailed: true })
    })
    child.on?.('close', (code) => {
      clearTimeout(killer)
      resolve({ code: Number(code) || 0, stdout, stdoutBuffer: Buffer.concat(chunks), stderr, timedOut, error: timedOut ? '超时' : '' })
    })
  })
}

/** ffprobe 的 JSON → 我们要的那几项（白名单：只取身份信息，不取剧情） */
export function parseProbeJson(json) {
  const j = typeof json === 'string' ? (() => { try { return JSON.parse(json) } catch { return null } })() : json
  if (!j || typeof j !== 'object') return { ok: false, error: 'ffprobe 输出不是 JSON' }
  const format = j.format && typeof j.format === 'object' ? j.format : {}
  const streams = Array.isArray(j.streams) ? j.streams : []
  const tags = {}
  for (const src of [format.tags, ...streams.map((s) => (s && s.tags) || {})]) {
    for (const [k, v] of Object.entries(src || {})) {
      const key = String(k).toLowerCase()
      if (!tags[key]) tags[key] = String(v)
    }
  }
  let durationSec = num(format.duration, 0)
  if (!durationSec) {
    for (const s of streams) durationSec = Math.max(durationSec, num(s?.duration, 0))
  }
  const chapters = (Array.isArray(j.chapters) ? j.chapters : []).map((c) => {
    const tb = String(c?.time_base || '0/1').split('/')
    /* ffprobe 的 time_base 是「秒/单位」，例如 1/1000；base 必须是 1/1000，不能倒过来 */
    const base = num(tb[0], 1) / Math.max(1, num(tb[1], 1))
    const start = c?.start_time ? num(c.start_time, num(c.start, 0) * base) : num(c.start, 0) * base
    return { t: start, title: String(c?.tags?.title || '').slice(0, 120) }
  })
  const dateStr = String(tags.date || tags.year || '')
  const yearM = dateStr.match(/\d{4}/)
  const genreRaw = String(tags.genre || '')
  return {
    ok: true,
    durationSec,
    title: String(tags.title || '').slice(0, 160),
    artist: String(tags.artist || '').slice(0, 120),
    year: yearM ? yearM[0] : '',
    genre: genreRaw ? genreRaw.split(/[,;、\/]/).map((g) => String(g).trim()).filter(Boolean).slice(0, 8) : [],
    hasAudio: streams.some((s) => String(s?.codec_type) === 'audio'),
    hasSubs: streams.some((s) => String(s?.codec_type) === 'subtitle'),
    chapters,
  }
}

/** 从 ffmpeg 的 showinfo 输出里取镜头切点（秒） */
export function parseCutTimes(text) {
  const out = []
  for (const m of String(text || '').matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/g)) {
    const t = Number(m[1])
    if (Number.isFinite(t)) out.push(t)
  }
  return out
}

/** 从 astats 输出里取 {t, rms}（dB） */
export function parseAudioEnvelope(text) {
  const out = []
  const re = /pts_time:([0-9]+(?:\.[0-9]+)?)[\s\S]{0,240}?RMS_level=(-?[0-9]+(?:\.[0-9]+)?)/g
  for (const m of String(text || '').matchAll(re)) {
    const t = Number(m[1])
    const rms = Number(m[2])
    if (Number.isFinite(t) && Number.isFinite(rms)) out.push({ t, rms })
  }
  return out
}

/** 把密集的 RMS 采样聚成固定窗口（秒） */
export function bucketAudio(samples, windowSec = 1) {
  const w = Math.max(0.1, num(windowSec, 1))
  const buckets = new Map()
  for (const s of Array.isArray(samples) ? samples : []) {
    const key = Math.floor(num(s.t, 0) / w)
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(num(s.rms, -70))
  }
  const out = []
  for (const [key, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    out.push({ t: key * w, rms: Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 100) / 100 })
  }
  return out
}

/** 灰度原始帧 → 每帧的亮度/暗部占比（0..1） */
export function framesFromGray(buf, opt = {}) {
  const width = Math.max(4, num(opt.width, 32))
  const height = Math.max(4, num(opt.height, 32))
  const every = Math.max(0.5, num(opt.everySec, 15))
  const size = width * height
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || [])
  const count = Math.floor(b.length / size)
  const out = []
  for (let i = 0; i < count; i++) {
    const start = i * size
    let sum = 0
    let dark = 0
    for (let j = 0; j < size; j++) {
      const v = b[start + j]
      sum += v
      if (v < 45) dark++
    }
    out.push({
      t: Math.round(i * every * 100) / 100,
      luma: Math.round((sum / size) * 100) / 100,
      dark: Math.round((dark / size) * 1000) / 1000,
    })
  }
  return out
}

/** 探测媒体（时长/元数据/有没有音轨字幕/章节） */
export async function probeMedia(file, opt = {}) {
  const path = String(file || '').trim()
  if (!path) return { ok: false, error: '没有文件' }
  const r = await runBin('ffprobe', [
    '-v', 'error', '-print_format', 'json',
    '-show_format', '-show_streams', '-show_chapters',
    path,
  ], { timeoutMs: Math.min(num(opt.timeoutMs, 30_000), 60_000) })
  if (r.spawnFailed) return { ok: false, error: 'ffprobe 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: 'ffprobe 超时' }
  if (r.code !== 0) return { ok: false, error: 'ffprobe 读不了这个文件' }
  const parsed = parseProbeJson(r.stdout)
  if (!parsed.ok) return parsed
  return { ok: true, ...parsed }
}

/** 镜头切点（硬切） */
export async function detectCuts(file, opt = {}) {
  const path = String(file || '').trim()
  if (!path) return { ok: false, error: '没有文件' }
  const threshold = Math.max(0.01, Math.min(0.9, num(opt.threshold, 0.08)))
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'info',
    '-i', path,
    '-vf', `select='gt(scene,${threshold})',showinfo`,
    '-fps_mode', 'vfr',
    '-f', 'null', '-',
  ], { timeoutMs: num(opt.timeoutMs, DEFAULT_TIMEOUT_MS) })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '抽切点超时' }
  const cuts = parseCutTimes(r.stderr)
  return { ok: true, cuts, threshold }
}

/** 采样帧（缩到 32x32 灰度走管道，只在本机算亮度） */
export async function sampleFrames(file, opt = {}) {
  const path = String(file || '').trim()
  if (!path) return { ok: false, error: '没有文件' }
  const width = Math.max(8, Math.min(96, num(opt.width, 32)))
  const every = Math.max(1, Math.min(600, num(opt.everySec, 15)))
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-i', path,
    '-vf', `fps=1/${every},scale=${width}:${width}:force_original_aspect_ratio=disable,format=gray`,
    '-f', 'rawvideo', '-',
  ], { timeoutMs: num(opt.timeoutMs, DEFAULT_TIMEOUT_MS), binary: true })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '抽帧超时' }
  if (r.code !== 0) return { ok: false, error: '抽帧失败' }
  const frames = framesFromGray(r.stdoutBuffer, { width, height: width, everySec: every })
  return { ok: true, frames, everySec: every }
}

/** 音频包络（1 秒一格的 RMS dB） */
export async function audioEnvelope(file, opt = {}) {
  const path = String(file || '').trim()
  if (!path) return { ok: false, error: '没有文件' }
  const windowSec = Math.max(0.5, Math.min(30, num(opt.windowSec, 1)))
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'info',
    '-i', path,
    '-af', `aresample=1000,astats=metadata=1:reset=1000,ametadata=print:key=lavfi.astats.Overall.RMS_level`,
    '-f', 'null', '-',
  ], { timeoutMs: num(opt.timeoutMs, DEFAULT_TIMEOUT_MS) })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '取音频包络超时' }
  const raw = parseAudioEnvelope(r.stderr + '\n' + r.stdout)
  return { ok: true, windows: bucketAudio(raw, windowSec) }
}

/**
 * ⭐ 2026-11-22：画面指纹（32×18 RGB）。
 *   和 matchFrameInSheet 同一套 32×18 特征；这里只算成 base64 存索引，
 *   播放时一帧探针只跑一次 ffmpeg，剩下纯 JS 比对（不再每格开进程）。
 */
export async function printImage(bytes, opt = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || [])
  if (!buf.length) return { ok: false, error: '没有图片数据' }
  const gw = Math.max(8, Math.min(64, Number(opt.width) || 32))
  const gh = Math.max(6, Math.min(48, Number(opt.height) || 18))
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-f', 'image2pipe', '-i', 'pipe:0',
    '-vf', `scale=${gw}:${gh}:force_original_aspect_ratio=decrease,pad=${gw}:${gh}:(ow-iw)/2:(oh-ih)/2:color=black`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { input: buf, binary: true, timeoutMs: Math.min(num(opt.timeoutMs, 20_000), 40_000), maxBuffer: 4 * 1024 * 1024 })
  if (r.code !== 0 || !r.stdoutBuffer?.length) return { ok: false, error: '算画面指纹失败' }
  return { ok: true, width: gw, height: gh, print: r.stdoutBuffer.toString('base64') }
}

/** 把一张拼图按格算指纹；只给建索引时用，播放时不再调用。 */
export async function printSheetCells(bytes, opt = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || [])
  if (!buf.length) return { ok: false, error: '没有拼图数据' }
  const cols = Math.max(1, Math.min(12, Math.floor(num(opt.cols, 5))))
  const rows = Math.max(1, Math.min(12, Math.floor(num(opt.rows, 5))))
  const cw = Math.max(8, Math.floor(num(opt.cellWidth, 0)))
  const ch = Math.max(8, Math.floor(num(opt.cellHeight, 0)))
  if (!cw || !ch) return { ok: false, error: '缺少单格尺寸' }
  const prints = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const one = await runBin('ffmpeg', [
        '-hide_banner', '-nostats', '-loglevel', 'error',
        '-f', 'image2pipe', '-i', 'pipe:0',
        '-vf', `crop=${cw}:${ch}:${c * cw}:${r * ch},scale=32:18:force_original_aspect_ratio=decrease,pad=32:18:(ow-iw)/2:(oh-ih)/2:color=black`,
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
      ], { input: buf, binary: true, timeoutMs: 20_000, maxBuffer: 2 * 1024 * 1024 })
      if (one.code === 0 && one.stdoutBuffer?.length) prints.push(one.stdoutBuffer.toString('base64'))
      else prints.push('')
    }
  }
  return { ok: prints.some(Boolean), prints, cols, rows }
}

/** 两个 base64 指纹的相似度（0–1）与差值；纯 JS，播放时可用。 */
export function comparePrint(a = '', b = '') {
  try {
    const x = Buffer.from(String(a || ''), 'base64')
    const y = Buffer.from(String(b || ''), 'base64')
    if (!x.length || !y.length || x.length !== y.length) return { ok: false, score: 0, mad: 255 }
    let abs = 0
    for (let i = 0; i < x.length; i++) abs += Math.abs(x[i] - y[i])
    const mad = abs / x.length
    return { ok: true, score: Math.round((1 - mad / 255) * 10000) / 10000, mad: Math.round(mad * 100) / 100 }
  } catch { return { ok: false, score: 0, mad: 255 } }
}

/**
 * 把一张拼图（contact sheet / B站雪碧图）压成 cols×rows 的灰度像素。
 * 每个像素 = 一个格子的平均亮度；只在本机算，0 token。
 */
export async function decodeSpriteLuma(bytes, opt = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || [])
  const cols = Math.max(1, Math.min(20, num(opt.cols, 10)))
  const rows = Math.max(1, Math.min(20, num(opt.rows, 10)))
  if (!buf.length) return { ok: false, error: '没有图片数据' }
  /* 每格再拆 4×4 个小像素：均值给 luma，方差用来识别"纯色填充"（B站雪碧图尾部常见黑块） */
  const sub = 4
  const outCols = cols * sub
  const outRows = rows * sub
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-f', 'image2pipe', '-i', 'pipe:0',
    '-vf', `scale=${outCols}:${outRows}:flags=area,format=gray`,
    '-f', 'rawvideo', 'pipe:1',
  ], { timeoutMs: Math.min(num(opt.timeoutMs, 20_000), 40_000), binary: true, input: buf })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '解拼图超时' }
  const out = r.stdoutBuffer || Buffer.alloc(0)
  if (r.code !== 0 || out.length < outCols * outRows) return { ok: false, error: '解拼图失败' }
  const samples = []
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      let sum = 0
      let sum2 = 0
      let n = 0
      for (let y = 0; y < sub; y++) {
        for (let x = 0; x < sub; x++) {
          const v = out[(ty * sub + y) * outCols + (tx * sub + x)]
          sum += v; sum2 += v * v; n++
        }
      }
      const mean = sum / n
      const variance = Math.max(0, sum2 / n - mean * mean)
      const std = Math.sqrt(variance)
      samples.push({
        luma: Math.round(mean * 100) / 100,
        dark: mean < 45 ? 1 : 0,
        flat: std < 2 ? 1 : 0,
      })
    }
  }
  return { ok: true, cols, rows, samples }
}

/**
 * 从一张大雪碧图里裁出一块（几列×几行的小图），**全程走管道，不落盘**。
 *
 * 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
 *   **B站雪碧图可能大到模型直接不认** ——
 *   实测：单格 480×270、整张 10×10 = **4800×2700**，
 *   送给模型 ⇒ **返回空**（"模型没回内容"）⇒ 标注永远失败
 *   ⇒ 换片后 labeled=0 ⇒ 一条弹幕都没有。
 *   ⇒ 这里把它切成 4×4 格一块（1920×1080，模型完全能吃），
 *     一次标一块，标完拼回去。
 *
 * @param {Buffer} bytes 原图字节
 * @param {{x:number,y:number,w:number,h:number}} opt 裁剪区域（像素）
 * @returns {{ok:boolean,bytes?:Buffer,error?:string}}
 */
/** 把图缩到预算内（等比缩小，不裁）。模型对超大图会输出被截断。 */
export async function shrinkImage(bytes, opt = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || [])
  if (!buf.length) return { ok: false, error: '没有图片数据' }
  const maxW = Math.max(64, Math.floor(num(opt.maxW, 960)))
  const maxH = Math.max(64, Math.floor(num(opt.maxH, 560)))
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-f', 'image2pipe', '-i', 'pipe:0',
    '-vf', `scale=${maxW}:${maxH}:force_original_aspect_ratio=decrease`,
    '-q:v', '4', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
  ], { input: buf, binary: true, timeoutMs: Math.min(num(opt.timeoutMs, 30_000), 60_000), maxBuffer: 24 * 1024 * 1024 })
  if (r.code !== 0 || !r.stdoutBuffer?.length) return { ok: false, error: '缩图失败' }
  return { ok: true, bytes: r.stdoutBuffer }
}

/** 测一张图的像素宽高（ffprobe；读 pipe）。
 *  ⚠️ 必须用**文本模式**跑 ffprobe：runBin 在 binary 模式下 stdout 永远是空字符串
 *     （数据在 stdoutBuffer 里）⇒ 用 binary 就会永远测不出尺寸。 */
export async function probeImageSize(bytes, opt = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || [])
  if (!buf.length) return { ok: false, error: '没有图片数据' }
  const r = await runBin('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height', '-of', 'csv=p=0',
    '-i', 'pipe:0',
  ], { input: buf, timeoutMs: Math.min(num(opt.timeoutMs, 15_000), 30_000), maxBuffer: 1024 * 1024 })
  const out = String(r.stdout || r.stdoutBuffer?.toString?.() || '').trim().split(/\r?\n/)[0] || ''
  const m = out.match(/(\d+)\s*[,x\s]\s*(\d+)/)
  if (!m) return { ok: false, error: '测不出尺寸：' + out.slice(0, 40) }
  return { ok: true, width: Number(m[1]) || 0, height: Number(m[2]) || 0 }
}

export async function cropSpriteRegion(bytes, opt = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || [])
  if (!buf.length) return { ok: false, error: '没有图片数据' }
  let x = Math.max(0, Math.floor(num(opt.x, 0)))
  let y = Math.max(0, Math.floor(num(opt.y, 0)))
  let w = Math.max(16, Math.floor(num(opt.w, 0)))
  let h = Math.max(16, Math.floor(num(opt.h, 0)))
  /* 🔴🔴 2026-11-22 真机实测（B站）：**裁剪区域超出图的范围 ⇒ ffmpeg 直接报错**
   *   ⇒ 整块被跳过 ⇒ 48 块全废 ⇒ 一格都没标出来（整场没弹幕）。
   *   根因是格子尺寸（cellW/cellH）是从 `images[0].width` 猜的，
   *   而各站的拼图尺寸/网格对不上 ⇒ 越界。
   *   ⇒ **裁之前先测实际尺寸并钳位**：宁可裁出一部分，也不要整块失败。 */
  const size = await probeImageSize(buf, { timeoutMs: opt.timeoutMs })
  if (size?.ok && size.width > 0 && size.height > 0) {
    if (x >= size.width) x = Math.max(0, size.width - 1)
    if (y >= size.height) y = Math.max(0, size.height - 1)
    w = Math.max(16, Math.min(w, size.width - x))
    h = Math.max(16, Math.min(h, size.height - y))
  }
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-f', 'image2pipe', '-i', 'pipe:0',
    '-vf', `crop=${w}:${h}:${x}:${y}`,
    '-q:v', '4', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
  ], { input: buf, binary: true, timeoutMs: Math.min(num(opt.timeoutMs, 30_000), 60_000), maxBuffer: 24 * 1024 * 1024 })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '裁剪拼图超时' }
  const out = r.stdoutBuffer || Buffer.alloc(0)
  if (r.code !== 0 || out.length < 512) return { ok: false, error: '裁剪拼图失败：' + String(r.stderr || '').slice(0, 120) }
  return { ok: true, bytes: out }
}

/** 每个格子对应的时间戳 */
export function tileTimes(startSec, everySec, count, durationSec = 0) {
  const start = Math.max(0, num(startSec, 0))
  const every = Math.max(0.5, num(everySec, 10))
  const n = Math.max(0, Math.floor(num(count, 0)))
  const out = []
  for (let i = 0; i < n; i++) {
    const t = start + i * every
    if (durationSec > 0 && t > durationSec) break
    out.push(Math.round(t * 1000) / 1000)
  }
  return out
}

/**
 * 规划整片的拼图覆盖：默认 10 秒一帧、5×5 一张、最多 12 张。
 * 片太长时自动拉大间隔，保证张数不超预算（token 可预估）。
 */
export function contactSheetPlan(durationSec, opt = {}) {
  const duration = Math.max(0, num(durationSec, 0))
  const cols = Math.max(2, Math.min(8, Math.floor(num(opt.cols, 5))))
  const rows = Math.max(2, Math.min(8, Math.floor(num(opt.rows, 5))))
  const perSheet = cols * rows
  const maxSheets = Math.max(1, Math.min(40, Math.floor(num(opt.maxSheets, 12))))
  const baseEvery = Math.max(2, Math.min(120, num(opt.everySec, 10)))
  let every = baseEvery
  if (duration > 0 && duration / every > maxSheets * perSheet) {
    every = Math.ceil(duration / (maxSheets * perSheet))
  }
  const frames = duration > 0 ? Math.max(1, Math.floor(duration / every) + 1) : 0
  const sheetCount = Math.min(maxSheets, Math.ceil(frames / perSheet))
  const sheets = []
  for (let i = 0; i < sheetCount; i++) {
    const startSec = i * perSheet * every
    const count = Math.min(perSheet, Math.max(0, Math.floor((duration - startSec) / every) + 1))
    if (count <= 0) break
    sheets.push({ i, startSec: Math.round(startSec * 1000) / 1000, count, everySec: every })
  }
  return {
    ok: duration > 0,
    durationSec: duration,
    cols, rows, perSheet, everySec: every, maxSheets,
    frames, sheets,
    estimatedImages: sheets.length,
  }
}

/**
 * 从本地视频生成一张 contact sheet（多帧拼一张图，PNG 走管道，不落盘）。
 * 时间戳不烧在图上（避免字体依赖），由调用方按 rows×cols 顺序对应 times[]。
 */
export async function contactSheet(file, opt = {}) {
  const path = String(file || '').trim()
  if (!path) return { ok: false, error: '没有文件' }
  const cols = Math.max(2, Math.min(8, Math.floor(num(opt.cols, 5))))
  const rows = Math.max(2, Math.min(8, Math.floor(num(opt.rows, 5))))
  const perSheet = cols * rows
  const every = Math.max(0.5, Math.min(600, num(opt.everySec, 10)))
  const start = Math.max(0, num(opt.startSec, 0))
  const count = Math.max(1, Math.min(perSheet, Math.floor(num(opt.count, perSheet))))
  const tileWidth = Math.max(96, Math.min(640, Math.floor(num(opt.tileWidth, 320))))
  const durationNeeded = start + count * every + 1
  const headerArgs = []
  if (opt.headers?.userAgent) headerArgs.push('-user_agent', String(opt.headers.userAgent))
  if (opt.headers?.referer) headerArgs.push('-referer', String(opt.headers.referer))
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    ...headerArgs,
    '-ss', String(start), '-i', path, '-t', String(durationNeeded),
    '-vf', `fps=1/${every},scale=${tileWidth}:-2,tile=${cols}x${rows}:padding=2:margin=0`,
    '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-',
  ], { timeoutMs: Math.min(num(opt.timeoutMs, 90_000), 180_000), binary: true })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '拼图超时' }
  const out = r.stdoutBuffer || Buffer.alloc(0)
  if (r.code !== 0 || !out.length) return { ok: false, error: '这张拼图没生成出来' }
  return {
    ok: true, bytes: out, cols, rows, count,
    startSec: start, everySec: every, tileWidth,
    times: tileTimes(start, every, count),
  }
}

/** 探测一条**网络流**的真实时长（ffprobe 走 URL，带请求头）。
 *  ⚠️ 站点的接口常常声称片长 45 分钟，实际给的是 5 分钟试看片段 ——
 *     时间码必须按**真实流**排，否则弹幕说的时间和画面根本不是一回事。 */
export async function probeStreamDuration(url, opt = {}) {
  const path = String(url || '').trim()
  if (!path) return { ok: false, error: '没有地址' }
  const headerArgs = []
  if (opt.headers?.userAgent) headerArgs.push('-user_agent', String(opt.headers.userAgent))
  if (opt.headers?.referer) headerArgs.push('-referer', String(opt.headers.referer))
  const r = await runBin('ffprobe', [
    '-v', 'error',
    ...headerArgs,
    '-show_entries', 'format=duration',
    '-of', 'json',
    path,
  ], { timeoutMs: Math.min(num(opt.timeoutMs, 30_000), 90_000) })
  if (r.spawnFailed) return { ok: false, error: 'ffprobe 没装或起不来' }
  if (r.timedOut) return { ok: false, error: '探测流时长超时' }
  if (r.code !== 0) return { ok: false, error: '探测流时长失败：' + String(r.stderr || '').slice(0, 120) }
  try {
    const j = JSON.parse(r.stdout || '{}')
    const d = num(j?.format?.duration, 0)
    if (!(d > 0)) return { ok: false, error: '这条流没有时长' }
    return { ok: true, durationSec: d }
  } catch {
    return { ok: false, error: '探测结果看不懂' }
  }
}

/** 抽一帧出来（PNG 走管道，不落盘）—— 给"模型标注关键帧"用 */
/** 从一条视频流一次性生成多张 contact sheet（不落盘）。
 *  B站 DASH 的 m4s 地址不适合 `-ss` 输入 seek，所以这里从 0 顺序解码、
 *  用 ffmpeg 的 tile 过滤器每 perSheet 帧输出一张 PNG；12 张约 24MB，走管道。 */
export async function contactSheets(file, opt = {}) {
  const path = String(file || '').trim()
  if (!path) return { ok: false, error: '没有文件' }
  const cols = Math.max(2, Math.min(8, Math.floor(num(opt.cols, 5))))
  const rows = Math.max(2, Math.min(8, Math.floor(num(opt.rows, 5))))
  const perSheet = cols * rows
  const every = Math.max(0.5, Math.min(600, num(opt.everySec, 2)))
  const maxSheets = Math.max(1, Math.min(240, Math.floor(num(opt.maxSheets, 12))))
  const tileWidth = Math.max(96, Math.min(640, Math.floor(num(opt.tileWidth, 320))))
  const duration = Math.max(0, num(opt.durationSec, 0))
  const headerArgs = []
  if (opt.headers?.userAgent) headerArgs.push('-user_agent', String(opt.headers.userAgent))
  if (opt.headers?.referer) headerArgs.push('-referer', String(opt.headers.referer))
  const t = duration > 0 ? duration + 1 : 600
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    ...headerArgs,
    '-i', path, '-t', String(t), '-an',
    '-vf', `fps=1/${every},scale=${tileWidth}:-2,tile=${cols}x${rows}:padding=2:margin=0`,
    '-f', 'image2pipe', '-vcodec', 'png', '-',
  ], { timeoutMs: Math.min(num(opt.timeoutMs, 300_000), 600_000), binary: true, maxBuffer: 256 * 1024 * 1024 })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '抽帧拼图超时' }
  const pngs = splitPngStream(r.stdoutBuffer || Buffer.alloc(0))
  if (!pngs.length) return { ok: false, error: '没有抽到帧' }
  /* ⚠️ 每张拼图里**实际有几帧**，要按片长算出来 ——
   *   否则最后一格的时间码会指向不存在的画面（弹幕跟画面就对不上了）。 */
  const sheets = pngs.slice(0, maxSheets).map((bytes, i) => {
    const startSec = i * perSheet * every
    const count = duration > 0
      ? Math.max(0, Math.min(perSheet, Math.floor((duration - startSec) / every) + 1))
      : perSheet
    return {
      bytes, cols, rows, startSec, count,
      times: tileTimes(startSec, every, count, duration),
    }
  })
  return {
    ok: true, cols, rows, perSheet, everySec: every, tileWidth,
    durationSec: duration,
    sheets,
  }
}

/**
 * 把浏览器截下来的一批 JPEG/PNG 帧拼成 contact sheet（不落盘）。
 * tile 需要固定格子数：不足时用最后一帧补满，避免最后一张缺格让模型误判。
 */
/**
 * 拼图处理顺序：**主人正在看的那张排第一**，然后向前后交替。
 *
 * ## 为什么
 *   一场预标注有几十张拼图（腾讯实测 8 张、B站 48 张），每张要问模型一次
 *   （十几秒）⇒ 全部标完要几分钟。
 *   主人此刻在看的往往是**中间某一段** ⇒ 如果按 0→N 顺序标，
 *   主人看到的那段要等好久才有画面事实 ⇒ 只能靠「现场 T2」⇒
 *   而现场 T2 要 15 秒 ⇒ **弹幕说的画面比主人看到的差 15 秒**
 *   （主人最不满意的那一点：「弹幕是几秒之前的内容」）。
 *
 *   ⇒ 先标主人正在看的那张 ⇒ 十几秒内那一片就有事实 ⇒ 弹幕**零延迟**。
 *
 * @param {object} opt
 *   count     拼图总数
 *   curSec    主人当前播放位置（秒）
 *   perSheet  每张拼图有多少格（算时间跨度用）
 *   everySec  每格多少秒
 * @returns {number[]} 处理顺序（原下标）
 */
export function pickSheetOrder(opt = {}) {
  const count = Math.max(0, Math.floor(Number(opt.count) || 0))
  const list = Array.from({ length: count }, (_, i) => i)
  if (!count) return list
  const curSec = Number(opt.curSec)
  if (!Number.isFinite(curSec) || curSec < 0) return list
  const per = Math.max(1, Number(opt.perSheet) || 25)
  const every = Math.max(1, Number(opt.everySec) || 2)
  const curSheet = Math.floor(curSec / (per * every))
  if (!Number.isFinite(curSheet) || curSheet < 0 || curSheet >= count) return list
  const out = []
  for (let d = 0; d < count; d++) {
    const back = curSheet - d
    const fwd = curSheet + d
    if (d === 0) { out.push(curSheet); continue }
    if (back >= 0) out.push(back)
    if (fwd < count) out.push(fwd)
    if (out.length >= count) break
  }
  return out
}

export async function tileImages(frames = [], opt = {}) {
  const list = (Array.isArray(frames) ? frames : []).filter((f) => f?.bytes?.length)
  if (!list.length) return { ok: false, error: '没有可拼的帧' }
  const cols = Math.max(2, Math.min(8, Math.floor(num(opt.cols, 5))))
  const rows = Math.max(2, Math.min(8, Math.floor(num(opt.rows, 3))))
  const perSheet = cols * rows
  const maxSheets = Math.max(1, Math.min(20, Math.floor(num(opt.maxSheets, 8))))
  const tileWidth = Math.max(96, Math.min(640, Math.floor(num(opt.tileWidth, 320))))
  const tileHeight = Math.max(54, Math.min(360, Math.floor(num(opt.tileHeight, 180))))
  const sheets = []
  for (let base = 0; base < list.length && sheets.length < maxSheets; base += perSheet) {
    const slice = list.slice(base, base + perSheet)
    const chunks = []
    const times = []
    for (let i = 0; i < perSheet; i++) {
      const f = slice[Math.min(i, slice.length - 1)]
      chunks.push(f.bytes)
      times.push(num(f.time ?? f.atSec ?? f.snapshot?.currentTime, base + i))
    }
    const input = Buffer.concat(chunks)
    const r = await runBin('ffmpeg', [
      '-hide_banner', '-nostats', '-loglevel', 'error',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-i', 'pipe:0',
      '-vf', `scale=${tileWidth}:${tileHeight}:force_original_aspect_ratio=decrease,pad=${tileWidth}:${tileHeight}:(ow-iw)/2:(oh-ih)/2,tile=${cols}x${rows}:padding=2:margin=0`,
      '-f', 'image2pipe', '-vcodec', 'png', '-',
    ], { input, binary: true, timeoutMs: Math.min(num(opt.timeoutMs, 30_000), 60_000), maxBuffer: 32 * 1024 * 1024 })
    if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
    if (r.timedOut) return { ok: false, error: '拼浏览器帧超时' }
    if (r.code !== 0 || !r.stdoutBuffer?.length) return { ok: false, error: '浏览器帧拼图失败：' + String(r.stderr || '').slice(0, 120) }
    const pngs = splitPngStream(r.stdoutBuffer)
    if (!pngs.length) return { ok: false, error: '没有拼出图片' }
    sheets.push({ bytes: pngs[0], times: times.slice(0, slice.length), cols, rows, perSheet })
  }
  if (!sheets.length) return { ok: false, error: '没有拼出图片' }
  return { ok: true, cols, rows, perSheet, sheets }
}

/**
 * 在一张拼图里找出**最像探针画面**的那一格。
 *
 * ## 为什么需要
 *   通用站（腾讯/爱奇艺/盗版）的官方流和**浏览器实际播的**时间轴会差几秒到几十秒：
 *   官方流里有广告段（实测 adRanges 105~136 秒），而浏览器那边广告播不播、播哪段
 *   都可能不同 ⇒ 抽出来的帧挂到官方流的时间码上，主人看到的画面就是错位的。
 *
 *   ⇒ 用「**画面长得像不像**」当场校准一次：拿浏览器此刻的画面当探针，
 *     在拼图里找最像的那一格 ⇒ 那一格的时间码就是浏览器此刻对应的时间。
 *
 * ## 做法
 *   把图缩成 16×9 的灰度网格（颜色分布特征）⇒ 算余弦相似度 ⇒ 取最高分。
 *   不需要精确到像素：对「同一段画面」足够稳，对「完全不同的画面」足够远。
 *
 * @param {object} opt
 *   sheetBytes  拼图字节
 *   probeBytes  探针字节（浏览器此刻那一帧）
 *   cols/rows   拼图网格
 *   cellWidth/cellHeight  单格尺寸（像素）
 * @returns {Promise<{ok:boolean, index:number, score:number}>}
 */
export async function matchFrameInSheet(opt = {}) {
  const sheetBytes = opt.sheetBytes
  const probeBytes = opt.probeBytes
  if (!sheetBytes?.length || !probeBytes?.length) return { ok: false, index: -1, score: 0, error: 'no-bytes' }
  const cols = Math.max(1, Math.min(12, Math.floor(num(opt.cols, 5))))
  const rows = Math.max(1, Math.min(12, Math.floor(num(opt.rows, 5))))
  /* ⚠️ 用 **RGB 32×18**（1728 维）：
   *   16×9 太粗 —— 缩放会把纹理/条纹**平均掉**（实测：结构化图案缩完每格方差
   *   就没了 ⇒ 完全分不出是哪一格）。
   *   32×18 每块 10×10 像素 ⇒ 相邻两帧的差别还留着。 */
  const gw = 32, gh = 18
  const dim = gw * gh * 3

  /* ① 探针 → 16×9 RGB */
  const probe = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-f', 'image2pipe', '-i', 'pipe:0',
    '-vf', `scale=${gw}:${gh}:force_original_aspect_ratio=increase,pad=${gw}:${gh}:(ow-iw)/2:(oh-ih)/2:color=black`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { input: probeBytes, binary: true, timeoutMs: 20_000, maxBuffer: 4 * 1024 * 1024 })
  if (probe.code !== 0 || !probe.stdoutBuffer?.length) return { ok: false, index: -1, score: 0, error: 'probe-decode-failed' }
  const pg = probe.stdoutBuffer

  /* ② 拼图 → 每格 16×9 RGB（一次 ffmpeg 拆出来） */
  const cw = Math.max(8, Math.floor(num(opt.cellWidth, 320)))
  const ch = Math.max(8, Math.floor(num(opt.cellHeight, 180)))
  const cells = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cw, y = r * ch
      const g = await runBin('ffmpeg', [
        '-hide_banner', '-nostats', '-loglevel', 'error',
        '-f', 'image2pipe', '-i', 'pipe:0',
        '-vf', `crop=${cw}:${ch}:${x}:${y},scale=${gw}:${gh}:force_original_aspect_ratio=increase,pad=${gw}:${gh}:(ow-iw)/2:(oh-ih)/2:color=black`,
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
      ], { input: sheetBytes, binary: true, timeoutMs: 20_000, maxBuffer: 4 * 1024 * 1024 })
      if (g.code === 0 && g.stdoutBuffer?.length >= dim) cells.push({ r, c, g: g.stdoutBuffer })
    }
  }
  if (!cells.length) return { ok: false, index: -1, score: 0, error: 'no-cells' }

  /* ⚠️🔴 2026-11-22 实测教训：**纯色/黑屏画面不能用来校准** ——
   *   纯色缩成 16×9 后每格都一样 ⇒ 相似度没有区分度
   *   （实测：不相关的纯色图之间相似度高达 0.9999 ⇒ 会校准到错误的格子）。
   *   ⇒ 先看探针自己有没有**信息量**（方差大才像画面）。 */
  const variance = (buf) => {
    let sum = 0, sum2 = 0
    const n = buf.length
    for (let i = 0; i < n; i++) { sum += buf[i]; sum2 += buf[i] * buf[i] }
    const mean = sum / n
    return sum2 / n - mean * mean
  }
  const probeVar = variance(pg)
  if (probeVar < 12) return { ok: false, index: -1, score: 0, error: 'probe-has-no-detail' }

  /* ③ 相似度：**平均绝对差**（MAD）⇒ 分数 = 1 - MAD/255。
   * ⚠️🔴 2026-11-22 实测教训：先用的「归一化欧氏距离补数」**没有区分度**
   *   （不同画面之间的分数也全是 0.9998~0.9999 ⇒ 挑不出正确的格子）。
   *   原因：余弦/归一化欧氏都被**大尺度的整体明暗**主导，
   *   两幅不同画面只要亮度分布接近，分数就一样高。
   *   ⇒ 改用**逐像素平均绝对差**：画面越像，MAD 越小 ⇒ 直接可解释、可设门槛。 */
  let best = { index: -1, score: -1, mad: 255 }
  let second = { index: -1, score: -1, mad: 255 }
  for (let i = 0; i < cells.length; i++) {
    const a = cells[i].g, b = pg
    /* 格子本身也得有信息量（纯色格子直接跳过） */
    if (variance(a) < 12) continue
    let abs = 0
    const n = Math.min(a.length, b.length)
    for (let k = 0; k < n; k++) abs += Math.abs(a[k] - b[k])
    const mad = abs / n
    const score = 1 - mad / 255
    if (score > best.score) { second = best; best = { index: i, score, mad } }
    else if (score > second.score) second = { index: i, score, mad }
  }
  if (best.index < 0) return { ok: false, index: -1, score: 0, error: 'no-informative-cell' }
  const cell = cells[best.index]
  /* 🔴 2026-11-22：把**第二名**也报出去 ——
   *   只看最高分不够（实测：暗画面/广告之间会互认，最高分 0.85、第二名 0.85）。
   *   真正的判据是「第一名比第二名好多少」（margin）。 */
  return {
    ok: true,
    index: best.index,
    row: cell?.r ?? 0,
    col: cell?.c ?? 0,
    score: Number(best.score.toFixed(4)),
    mad: Number(Number(best.mad).toFixed(2)),
    secondScore: Number(second.score.toFixed(4)),
    margin: Number((best.score - second.score).toFixed(4)),
    cellWidth: cw,
    cellHeight: ch,
  }
}

function splitPngStream(buf) {
  const out = []
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  let start = buf.indexOf(sig)
  while (start >= 0 && start < buf.length) {
    let pos = start + 8
    let end = -1
    while (pos + 12 <= buf.length) {
      const len = buf.readUInt32BE(pos)
      const type = buf.toString('ascii', pos + 4, pos + 8)
      const next = pos + 12 + len
      if (next > buf.length) break
      if (type === 'IEND') { end = next; break }
      pos = next
    }
    if (end < 0) break
    out.push(buf.slice(start, end))
    start = buf.indexOf(sig, end)
  }
  return out
}

export async function extractFrame(file, atSec, opt = {}) {
  const path = String(file || '').trim()
  if (!path) return { ok: false, error: '没有文件' }
  const t = Math.max(0, num(atSec, 0))
  const width = Math.max(64, Math.min(1024, num(opt.width, 320)))
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-ss', String(t), '-i', path,
    '-frames:v', '1',
    '-vf', `scale=${width}:-1:force_original_aspect_ratio=decrease`,
    '-f', 'image2pipe', '-vcodec', 'png', '-',
  ], { timeoutMs: Math.min(num(opt.timeoutMs, 30_000), 60_000), binary: true })
  if (r.spawnFailed) return { ok: false, error: 'ffmpeg 没装或起不来：' + (r.error || '') }
  if (r.timedOut) return { ok: false, error: '抽这一帧超时' }
  const out = r.stdoutBuffer || Buffer.alloc(0)
  if (r.code !== 0 || !out.length) return { ok: false, error: '这一帧抽不出来' }
  return { ok: true, bytes: out, at: t }
}
