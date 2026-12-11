// lib/pet-game-capture.mjs —— 游戏窗口常驻抓屏管理器
// ============================================================================
// 只做三件事：
//   ① 起**一个**常驻 PowerShell worker（tools/pet-game-capture-worker.ps1），
//      Add-Type 只编译一次；之后按行发 JSON 命令、按行收 JSON 结果；
//   ② 把 captureMetrics / captureFrames 包装成 Promise，带请求 id、超时、
//      进程退出自愈（下一次调用自动重启一次）；
//   ③ 维护状态（idle/starting/active/error/stopped）给 gameHub/面板看。
//
// 不落盘：metrics 只在 worker 内算数值；frames 是内存 JPEG 的 base64，
// 到这里转成 Buffer，不写任何临时文件。没有游戏窗口时返回
// {ok:false, code:'no-window'}，绝不抓桌面、不抓别的窗口。
// ============================================================================

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_PLUGIN_DIR = dirname(HERE)

const clampInt = (v, min, max, fallback) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

const errorText = (e) => String(e?.message || e || 'unknown error')

/**
 * @param {object} deps
 *   log(msg)
 *   stateDir        预留（本实现不写临时文件）
 *   pluginDir       插件根目录（默认按本文件位置推导）
 *   spawnImpl       测试注入的 spawn
 *   now()           测试注入的时钟
 *   scriptPath      可选，覆盖 worker 脚本路径
 */
export function createGameCapture(deps = {}) {
  const log = (m) => { try { deps.log?.(`[capture] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const pluginDir = deps.pluginDir || DEFAULT_PLUGIN_DIR
  const script = deps.scriptPath || join(pluginDir, 'tools', 'pet-game-capture-worker.ps1')
  const spawnFn = deps.spawnImpl || spawn
  const METRICS_TIMEOUT_MS = clampInt(deps.metricsTimeoutMs, 200, 10000, 2000)
  const FRAMES_TIMEOUT_MS = clampInt(deps.framesTimeoutMs, 1000, 30000, 8000)

  let child = null
  let status = 'idle'          // idle | starting | active | error | stopped
  let error = ''
  let procName = ''
  let fps = 10
  let defaultWidth = 960
  let defaultQuality = 72
  let defaultMaxWidth = 1280
  let startedAt = 0
  let lastAt = 0
  let frames = 0
  let pending = new Map()      // id(string) -> {resolve, timer}
  let nextId = 1
  let generation = 0
  let manualStop = false

  const failPending = (code, message) => {
    for (const [id, p] of pending) {
      try { clearTimeout(p.timer) } catch { }
      try { p.resolve({ ok: false, code, error: message }) } catch { }
      pending.delete(id)
    }
  }

  const killChild = (code, message) => {
    generation++
    const c = child
    child = null
    if (c) { try { c.kill() } catch { } }
    failPending(code, message)
  }

  const handleLine = (raw, myGen) => {
    if (myGen !== generation) return
    const text = String(raw || '').trim()
    if (!text) return
    if (text[0] !== '{') {
      log('worker stdout: ' + text.slice(0, 200))
      return
    }
    let j = null
    try { j = JSON.parse(text) } catch {
      log('worker non-JSON stdout: ' + text.slice(0, 200))
      return
    }
    if (!j || typeof j !== 'object') return
    if (j.ready) {
      if (status === 'starting') status = 'active'
      error = ''
      log('worker ready pid=' + (j.pid || '?'))
      return
    }
    if (j.ok === false && j.code === 'startup') {
      status = 'error'
      error = String(j.error || 'worker startup failed').slice(0, 300)
      log('worker startup failed: ' + error)
      return
    }
    const id = j.id === undefined || j.id === null ? null : String(j.id)
    if (id !== null && pending.has(id)) {
      const p = pending.get(id)
      pending.delete(id)
      try { clearTimeout(p.timer) } catch { }
      if (status === 'starting' && child) status = 'active'
      try { p.resolve(j) } catch { }
      return
    }
    // 没有 id 的响应只可能是诊断；挂到唯一的等待者上（兼容极老 worker）。
    if (id === null && pending.size === 1) {
      const [onlyId, p] = pending.entries().next().value
      pending.delete(onlyId)
      try { clearTimeout(p.timer) } catch { }
      try { p.resolve(j) } catch { }
      return
    }
    log('worker stray response: ' + text.slice(0, 160))
  }

  const spawnWorker = () => {
    if (!existsSync(script)) {
      status = 'error'
      error = '找不到 tools/pet-game-capture-worker.ps1'
      return { ok: false, code: 'no-script', error }
    }
    manualStop = false
    const myGen = ++generation
    let c = null
    try {
      c = spawnFn('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      ], { windowsHide: true })
    } catch (e) {
      status = 'error'
      error = '起抓屏进程失败：' + errorText(e)
      return { ok: false, code: 'spawn', error }
    }
    child = c
    status = 'starting'
    error = ''
    let buf = ''
    try {
      c.stdout?.on?.('data', (chunk) => {
        if (myGen !== generation) return
        buf += String(chunk || '')
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          handleLine(line, myGen)
        }
      })
      c.stderr?.on?.('data', (chunk) => {
        if (myGen !== generation) return
        const s = String(chunk || '').trim()
        if (s) log('worker stderr: ' + s.slice(0, 300))
      })
      c.on?.('error', (e) => {
        if (myGen !== generation) return
        status = 'error'
        error = '抓屏进程错误：' + errorText(e)
        killChild('worker-error', error)
      })
      c.on?.('exit', (code) => {
        if (myGen !== generation) return
        child = null
        const msg = '抓屏进程退出（code=' + code + '）'
        if (!manualStop) {
          status = 'error'
          error = msg
          failPending('worker-exit', msg)
          log(msg)
        }
      })
      c.stdin?.on?.('error', () => { })
    } catch (e) {
      status = 'error'
      error = '挂接抓屏进程失败：' + errorText(e)
      killChild('spawn', error)
      return { ok: false, code: 'spawn', error }
    }
    log('启动 worker：proc=' + procName + ' fps=' + fps)
    return { ok: true }
  }

  const request = (payload, timeoutMs) => new Promise((resolve) => {
    if (!child || !child.stdin || child.stdin.destroyed) {
      return resolve({ ok: false, code: 'worker-exit', error: error || '抓屏进程不在' })
    }
    const id = nextId++
    const msg = JSON.stringify({ id, ...payload })
    let timer = null
    timer = setTimeout(() => {
      if (!pending.has(String(id))) return
      pending.delete(String(id))
      const message = '抓屏超时（' + timeoutMs + 'ms）'
      status = 'error'
      error = message
      log(message + ' cmd=' + (payload?.cmd || '?'))
      killChild('timeout', message)
      resolve({ ok: false, code: 'timeout', error: message })
    }, Math.max(100, timeoutMs))
    pending.set(String(id), { resolve, timer })
    try {
      child.stdin.write(msg + '\n')
    } catch (e) {
      pending.delete(String(id))
      try { clearTimeout(timer) } catch { }
      resolve({ ok: false, code: 'worker-exit', error: errorText(e) })
    }
  })

  // 进程不在就从零起一个；一次调用最多重启一次（本函数只 spawn 一次）。
  const ensureWorker = () => {
    if (child) return { ok: true }
    return spawnWorker()
  }

  const send = async (payload, timeoutMs) => {
    const up = ensureWorker()
    if (!up.ok) return up
    if (!child) return { ok: false, code: 'worker-exit', error: error || '抓屏进程已退出' }
    return request(payload, timeoutMs)
  }

  const sanitizeRegions = (regions) => {
    const out = []
    if (!Array.isArray(regions)) return out
    for (const r of regions) {
      if (!r || typeof r !== 'object') continue
      const id = String(r.id || '').trim().slice(0, 32)
      if (!id) continue
      const box = Array.isArray(r.box) ? r.box : null
      if (!box || box.length !== 4) continue
      const nums = box.map((v) => Number(v))
      if (!nums.every((v) => Number.isFinite(v))) continue
      out.push({ id, box: nums })
    }
    return out
  }

  /**
   * start({proc, fps, width, quality, maxWidth}) -> {ok, mode, fps, proc, error?}
   * 只起一个常驻 PowerShell 进程；真正的第一帧由后续 captureMetrics 发命令。
   */
  const start = (opt = {}) => {
    const proc = String(opt.proc || '').trim()
    const targetFps = clampInt(opt.fps, 1, 30, 10)
    if (!proc) {
      status = 'error'
      error = '没有指定进程名'
      return { ok: false, mode: 'worker', fps: targetFps, proc: '', code: 'no-proc', error }
    }
    // 先清掉旧进程（包括上次 error/stopped 的残留）。
    manualStop = true
    if (child) killChild('restart', '抓屏进程重启')
    procName = proc
    fps = targetFps
    defaultWidth = clampInt(opt.width, 16, 4096, 960)
    defaultQuality = clampInt(opt.quality, 1, 100, 72)
    defaultMaxWidth = clampInt(opt.maxWidth, 16, 4096, 1280)
    startedAt = now()
    lastAt = 0
    frames = 0
    const r = spawnWorker()
    if (!r.ok) return { ok: false, mode: 'worker', fps, proc, error: r.error, code: r.code }
    return { ok: true, mode: 'worker', fps, proc }
  }

  const stop = () => {
    manualStop = true
    if (child) {
      const c = child
      try { c.stdin?.write?.('{"cmd":"quit"}\n') } catch { }
      generation++
      child = null
      const t = setTimeout(() => { try { c.kill() } catch { } }, 400)
      t.unref?.()
      failPending('stopped', '抓屏已停止')
    }
    status = 'stopped'
    error = ''
    return true
  }

  const isRunning = () => Boolean(child)

  const state = () => {
    const ageMs = lastAt ? Math.max(0, now() - lastAt) : null
    return {
      status,
      mode: 'worker',
      fps,
      proc: procName,
      startedAt,
      lastAt,
      frames,
      ageMs,
      error,
    }
  }

  /**
   * captureMetrics({width=320, height=180, regions=[]})
   * 快感知：只要数值，不要 JPEG。
   */
  const captureMetrics = async (opt = {}) => {
    if (!procName) return { ok: false, code: 'no-proc', error: '没有启动抓屏（proc 为空）' }
    const width = clampInt(opt.width, 16, 1280, 320)
    const height = clampInt(opt.height, 16, 720, 180)
    const regions = sanitizeRegions(opt.regions)
    const r = await send({ cmd: 'metrics', proc: procName, width, height, regions }, METRICS_TIMEOUT_MS)
    if (r && r.ok) {
      status = 'active'
      error = ''
      frames += 1
      lastAt = Number(r.at) || now()
    } else if (r) {
      // 窗口不在不算进程坏，状态保持 active；错误放进 state().error。
      error = String(r.error || r.code || '抓屏失败').slice(0, 200)
      status = child ? 'active' : status
    }
    return r
  }

  /**
   * captureFrames({count=3, intervalMs=120, width=960, quality=72})
   * 返回内存 JPEG Buffer，不落盘。
   */
  const captureFrames = async (opt = {}) => {
    if (!procName) return { ok: false, frames: [], code: 'no-proc', error: '没有启动抓屏（proc 为空）' }
    const count = clampInt(opt.count, 1, 10, 3)
    const intervalMs = clampInt(opt.intervalMs, 0, 2000, 120)
    const requestedWidth = clampInt(opt.width ?? defaultWidth, 16, 4096, 960)
    const width = Math.min(requestedWidth, defaultMaxWidth)
    const quality = clampInt(opt.quality ?? defaultQuality, 1, 100, 72)
    const r = await send({ cmd: 'frames', proc: procName, count, intervalMs, width, quality }, FRAMES_TIMEOUT_MS)
    if (!r || !r.ok) {
      if (r) error = String(r.error || r.code || '抓帧失败').slice(0, 200)
      return { ok: false, frames: [], code: r?.code || 'capture-failed', error: r?.error || error }
    }
    const out = []
    for (const f of Array.isArray(r.frames) ? r.frames : []) {
      let buf = null
      try { buf = Buffer.from(String(f.base64 || ''), 'base64') } catch { buf = null }
      if (!buf || !buf.length) continue
      out.push({
        at: Number(f.at) || now(),
        w: Number(f.w) || 0,
        h: Number(f.h) || 0,
        bytes: Number(f.bytes) || buf.length,
        mediaType: 'image/jpeg',
        buffer: buf,
      })
    }
    if (!out.length) return { ok: false, frames: [], code: 'empty-frames', error: 'worker 没有返回可用帧' }
    status = 'active'
    error = ''
    frames += out.length
    lastAt = out[out.length - 1].at
    return { ok: true, frames: out }
  }

  return {
    start,
    stop,
    isRunning,
    state,
    captureMetrics,
    captureFrames,
    script,
  }
}
