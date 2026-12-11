// lib/pet-game-fast.mjs —— 游戏本地快感知（0 token）
// ============================================================================
// 以固定 fps 调 capture.captureMetrics（默认 10fps，320x180 灰度），在纯 JS
// 里算事件：scene_change / motion_burst / flash / static / hud_drop / menu。
// 事件只保留最近 20 条，做去重窗口；不碰模型、不落盘、不发任何输入。
// ============================================================================

const clampInt = (v, min, max, fallback) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000

// 两个 16 位 hex dHash 的汉明距离（64 bit）。
export function hammingHex(a, b) {
  const sa = String(a || '')
  const sb = String(b || '')
  if (sa.length !== 16 || sb.length !== 16) return 64
  let dist = 0
  for (let i = 0; i < 16; i++) {
    const x = parseInt(sa[i], 16) ^ parseInt(sb[i], 16)
    if (!Number.isFinite(x)) return 64
    dist += ((x & 1) ? 1 : 0) + ((x & 2) ? 1 : 0) + ((x & 4) ? 1 : 0) + ((x & 8) ? 1 : 0)
  }
  return dist
}

const DEDUP_MS = {
  scene_change: 1500,
  motion_burst: 1000,
  flash: 2000,
  static: 0,
  hud_drop: 2000,
  menu: 15000,
}

/**
 * @param {object} deps
 *   capture  createGameCapture() 的实例（必须有 captureMetrics）
 *   log(msg)
 *   now()    测试注入时钟
 *   regions  可选 HUD 区域（[{id,box:[x,y,w,h]}]），也可在 start 时传
 */
export function createGameFast(deps = {}) {
  const log = (m) => { try { deps.log?.(`[fast] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const capture = deps.capture || null

  let running = false
  let fps = 10
  let frames = 0
  let lastAt = 0
  let lastEvent = null
  let error = ''
  let timer = null
  let ownsCapture = false
  let procName = ''
  let nextTickAt = 0
  let regions = Array.isArray(deps.regions) ? deps.regions : []
  let latestMetrics = null
  let prevMetrics = null
  let events = []
  const listeners = new Set()
  const lastByKey = new Map()
  let staticSince = 0
  let staticReported = false
  let menuSince = 0
  const hudBase = new Map()

  const emit = (type, data, confidence, at) => {
    const dedupKey = type === 'hud_drop' && data?.hudId ? `hud_drop:${data.hudId}` : type
    const windowMs = DEDUP_MS[type] ?? 1000
    const prev = lastByKey.get(dedupKey)
    if (prev !== undefined && at - prev < windowMs) return false
    lastByKey.set(dedupKey, at)
    const ev = {
      type,
      at,
      confidence: Math.max(0, Math.min(1, round3(confidence))),
      data: data || {},
    }
    events.push(ev)
    if (events.length > 20) events.shift()
    lastEvent = ev
    for (const fn of listeners) {
      try { fn(ev) } catch (e) { log('onEvent 回调异常：' + String(e?.message || e)) }
    }
    return true
  }

  const evaluateHud = (metrics, at) => {
    const hud = Array.isArray(metrics?.hud) ? metrics.hud : []
    for (const item of hud) {
      if (!item || !item.id) continue
      const id = String(item.id)
      const brightness = Number(item.brightness) || 0
      const cur = {
        brightness,
        r: Number(item.r) || 0,
        g: Number(item.g) || 0,
        b: Number(item.b) || 0,
      }
      const base = hudBase.get(id)
      if (!base) {
        hudBase.set(id, { ...cur })
        continue
      }
      const denom = Math.max(base.brightness, 0.02)
      const drop = (base.brightness - brightness) / denom
      if (drop >= 0.15) {
        emit('hud_drop', {
          drop: round3(drop),
          hudId: id,
          brightness: round3(brightness),
          baseline: round3(base.brightness),
        }, Math.min(0.95, 0.6 + drop), at)
      }
      // 慢速基线：正常波动不误报，持续下降会跟随到新水平。
      base.brightness = base.brightness * 0.9 + brightness * 0.1
      base.r = base.r * 0.9 + cur.r * 0.1
      base.g = base.g * 0.9 + cur.g * 0.1
      base.b = base.b * 0.9 + cur.b * 0.1
    }
  }

  const evaluate = (metrics, at) => {
    const m = metrics || {}
    const diff = Number(m.diff) || 0
    const motion = Number(m.motion) || 0
    const flash = Number(m.flash) || 0
    const brightness = Number(m.brightness) || 0
    const dhash = String(m.dhash || '')
    const prevHash = prevMetrics ? String(prevMetrics.dhash || '') : ''
    const hamming = prevHash ? hammingHex(prevHash, dhash) : 0

    if (hamming >= 10 || diff >= 0.18) {
      const confidence = Math.min(1, Math.max(diff / 0.18, hamming / 10))
      emit('scene_change', {
        diff: round3(diff),
        motion: round3(motion),
        brightness: round3(brightness),
        dhashDist: hamming,
      }, confidence, at)
    }
    if (motion >= 0.18) {
      emit('motion_burst', {
        motion: round3(motion),
        diff: round3(diff),
        brightness: round3(brightness),
      }, Math.min(1, motion / 0.4), at)
    }
    if (flash >= 0.22) {
      emit('flash', {
        flash: round3(flash),
        brightness: round3(brightness),
      }, Math.min(1, flash / 0.5), at)
    }

    if (diff < 0.008) {
      if (!staticSince) staticSince = at
      if (!staticReported && at - staticSince >= 4000) {
        staticReported = true
        emit('static', {
          diff: round3(diff),
          durationMs: at - staticSince,
          brightness: round3(brightness),
        }, 0.8, at)
      }
    } else {
      staticSince = 0
      staticReported = false
    }

    // menu：连续 3 秒画面几乎不动且 dHash 基本不变（可与 static 合并，不强制）。
    if (diff < 0.02 && hamming <= 2) {
      if (!menuSince) menuSince = at
      if (at - menuSince >= 3000) {
        emit('menu', { diff: round3(diff), dhashDist: hamming }, 0.6, at)
        menuSince = at // 避免同一静止画面每帧重复（去重窗口再兜一层）
      }
    } else {
      menuSince = 0
    }

    evaluateHud(m, at)
    prevMetrics = m
  }

  const schedule = (delayMs) => {
    if (!running) return
    timer = setTimeout(tick, Math.max(0, delayMs))
    timer.unref?.()
  }

  const tick = async () => {
    timer = null
    if (!running) return
    let r = null
    try {
      r = await capture.captureMetrics({ width: 320, height: 180, regions })
    } catch (e) {
      error = 'captureMetrics 异常：' + String(e?.message || e).slice(0, 180)
      log(error)
    }
    if (!running) return
    const end = now()
    if (r && r.ok && r.metrics) {
      frames += 1
      const at = Number(r.at) || end
      lastAt = at
      latestMetrics = { ...r.metrics, at, w: r.w, h: r.h }
      error = ''
      try { evaluate(r.metrics, at) } catch (e) { log('evaluate 异常：' + String(e?.message || e)) }
    } else if (r) {
      error = String(r.error || r.code || 'captureMetrics 失败').slice(0, 200)
    }
    const interval = 1000 / fps
    // 固定节拍：按“下一个目标时刻”排程，避免 setTimeout 的粒度误差累积。
    nextTickAt += interval
    let wait = nextTickAt - now()
    if (wait < -interval) {
      // 落后超过一整拍（机器卡顿）：重新对齐，不补帧。
      nextTickAt = now() + interval
      wait = interval
    }
    schedule(wait > 0 ? wait : 0)
  }

  const start = (opt = {}) => {
    if (!capture || typeof capture.captureMetrics !== 'function') {
      return { ok: false, fps, error: '没有 capture' }
    }
    if (running) stop()
    const proc = String(opt.proc || '').trim()
    if (!proc) return { ok: false, fps, error: '没有指定进程名' }
    procName = proc
    fps = clampInt(opt.fps, 1, 30, 10)
    if (Array.isArray(opt.regions)) regions = opt.regions
    // 自己启动 capture（game-core 只在 fast 没跑时调 fast.start，不必再管 capture）。
    if (typeof capture.start === 'function') {
      const runningNow = typeof capture.isRunning === 'function' ? capture.isRunning() : false
      const cur = typeof capture.state === 'function' ? capture.state() : null
      const norm = (s) => String(s || '').replace(/\.exe$/i, '').toLowerCase()
      const sameProc = cur?.proc ? norm(cur.proc) === norm(proc) : false
      if (!runningNow || !sameProc) {
        const sr = capture.start({ proc, fps })
        if (sr && sr.ok === false) {
          error = String(sr.error || sr.code || 'capture.start 失败')
          return { ok: false, fps, error }
        }
        ownsCapture = true
      }
    }
    running = true
    frames = 0
    lastAt = 0
    lastEvent = null
    events = []
    latestMetrics = null
    prevMetrics = null
    lastByKey.clear()
    hudBase.clear()
    staticSince = 0
    staticReported = false
    menuSince = 0
    error = ''
    log('启动 fps=' + fps + ' proc=' + proc)
    nextTickAt = now()
    schedule(0)
    return { ok: true, fps }
  }

  const stop = () => {
    running = false
    if (timer) { try { clearTimeout(timer) } catch { } timer = null }
    if (ownsCapture && typeof capture?.stop === 'function') {
      try { capture.stop() } catch { }
    }
    ownsCapture = false
    return true
  }

  const isRunning = () => running

  const state = () => ({
    running,
    fps,
    frames,
    lastAt,
    lastEvent,
    events: events.slice(),
    error,
  })

  const latest = () => latestMetrics

  const eventsSince = (ts) => {
    const since = Number(ts) || 0
    return events.filter((e) => e.at > since)
  }

  const onEvent = (fn) => {
    if (typeof fn !== 'function') return () => { }
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }

  return {
    start,
    stop,
    isRunning,
    state,
    latest,
    eventsSince,
    onEvent,
  }
}
