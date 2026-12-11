// lib/pet-movie-bridge.mjs —— 浏览器只读桥（CDP）
// ============================================================================
// 陪看电影时，桌宠需要知道「浏览器里现在放的是什么、放到哪儿了」。
// 这一层只做**只读**的事：
//   ① 从本机 CDP 端口（/json/list）找到正在播放的页面；
//   ② 用 Runtime.evaluate 读 location.href / document.title / <video> 状态；
//   ③ 把结果整理成统一对象，交给电影专区判断"是不是在看我认得的片子"。
//
// ## 边界（重要）
//   · 不注入脚本、不点击、不改页面、不截图；只读一次就断开；
//   · 浏览器没开远程调试 ⇒ 明确返回 no-target，不猜、不降级；
//   · 任何异常都不外抛：调用方拿到的一定是 { ok:false, code, error }；
//   · fetchJson / wsFactory 都可注入，离线测试不碰真端口。
// ============================================================================

import {
  buildScanPrepareExpression, buildScanRestoreExpression, buildSeekFrameExpression, buildVideoProbeExpression,
  parseEvalJson, parseVideoProbeValue, validateFrameBatch, validateSeekFrames, validateVideoSnapshot,
} from './pet-video-probe.mjs?v=3'

const DEFAULT_PORTS = [9222, 9223, 9333]
const DEFAULT_TIMEOUT_MS = 2500
const HTTP_RE = /^https?:\/\//i
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const textOf = (v) => (typeof v === 'string' ? v : '')
const errorText = (e) => String((e && e.message) || e || '未知错误').slice(0, 200)

/** 默认的 /json/list 读取：Node 18+ 自带 fetch。 */
const defaultFetchJson = async (url) => {
  const res = await fetch(url)
  if (!res || res.ok === false) throw new Error('HTTP ' + (res ? res.status : '?'))
  return await res.json()
}

/** 默认的 WebSocket：Node 24 有全局 WebSocket；没有就明确报错（由调用方转成 no-ws）。 */
const defaultWsFactory = (url) => {
  if (typeof WebSocket !== 'function') throw new Error('当前环境没有 WebSocket')
  return new WebSocket(url)
}

/**
 * 解析 /json/list 的返回。
 * @param {string|Array} raw JSON 字符串或已经解析好的数组
 * @param {{includeFrames?:boolean}} [opt] 为 true 时也保留 type='iframe' 的跨域子页目标
 * @returns {Array<{id:string,type:string,title:string,url:string,wsUrl:string,parentId?:string}>}
 *          默认只保留 type==='page' 且 URL 是 http(s) 的条目；坏数据一律返回 []
 */
export function parseCdpTargets(raw, opt = {}) {
  try {
    let list = raw
    if (typeof raw === 'string') {
      const text = raw.trim()
      if (!text) return []
      list = JSON.parse(text)
    }
    if (!Array.isArray(list)) return []
    const includeFrames = opt && opt.includeFrames === true
    const out = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const type = String(item.type || '')
      if (type !== 'page' && !(includeFrames && type === 'iframe')) continue
      const url = textOf(item.url)
      if (!HTTP_RE.test(url)) continue
      out.push({
        id: textOf(item.id),
        type,
        title: textOf(item.title),
        url,
        wsUrl: textOf(item.webSocketDebuggerUrl || item.wsUrl),
        parentId: textOf(item.parentId),
      })
    }
    return out
  } catch {
    return []
  }
}

/**
 * 从页面目标里挑一个。
 * @param {Array} targets parseCdpTargets 的返回
 * @param {{site?:'bilibili'|'youtube'|string}} [opt]
 *        site='bilibili' 只找 bilibili.com；site='youtube' 找 youtube.com / youtu.be；
 *        不指定（或未知 site）取第一个；指定了但没匹配返回 null。
 */
export function pickPageTarget(targets, { site } = {}) {
  try {
    const list = Array.isArray(targets) ? targets.filter((t) => t && t.type === 'page') : []
    if (!list.length) return null
    const key = String(site || '').trim().toLowerCase()
    if (!key) return list[0]
    const matchHost = (url, hosts) => {
      const text = textOf(url).toLowerCase()
      try {
        const host = new URL(text).hostname.toLowerCase()
        return hosts.some((h) => host === h || host.endsWith('.' + h))
      } catch {
        return hosts.some((h) => text.includes(h))
      }
    }
    if (key === 'bilibili') return list.find((t) => matchHost(t && t.url, ['bilibili.com'])) || null
    if (key === 'youtube') return list.find((t) => matchHost(t && t.url, ['youtube.com', 'youtu.be'])) || null
    return list[0]
  } catch {
    return null
  }
}

/**
 * CDP Runtime.evaluate 要执行的那段表达式。
 * 只读页面现状：当前地址、标题、第一个 <video> 的进度/总长/是否暂停。
 * 返回 JSON 字符串（CDP 那边按 string 取回，避免对象序列化差异）。
 */
export function buildEvalExpression() {
  return `(() => {
  const video = document.querySelector('video')
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  return JSON.stringify({
    url: String(location.href || ''),
    title: String(document.title || ''),
    currentTime: video ? num(video.currentTime) : 0,
    duration: video ? num(video.duration) : 0,
    paused: video ? Boolean(video.paused) : true
  })
})()`
}

/**
 * 解析 CDP Runtime.evaluate 的返回。
 * 支持 { result: { value: '{"url":...}' } }、纯字符串、或直接给对象的宽松写法。
 * 非法返回 { ok:false, error }，绝不抛。
 */
export function parseEvalValue(raw) {
  try {
    let value = raw
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (value.exceptionDetails) {
        const detail = value.exceptionDetails
        const msg = (detail.exception && detail.exception.description) || detail.text || '页面执行出错'
        return { ok: false, error: String(msg).slice(0, 200) }
      }
      if (value.error && !('result' in value)) {
        const msg = value.error.message || value.error.data || 'CDP 执行失败'
        return { ok: false, error: String(msg).slice(0, 200) }
      }
      if ('result' in value) {
        const r = value.result
        /* 兼容整条 CDP 消息 {id,result:{result:{value}}} 和只给 {result:{value}} 两种。 */
        if (r && typeof r === 'object' && 'result' in r) value = r.result ? r.result.value : undefined
        else value = r ? r.value : undefined
      }
    }
    if (typeof value === 'string') {
      const text = value.trim()
      if (!text) return { ok: false, error: '执行结果为空' }
      value = JSON.parse(text)
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, error: '执行结果不是对象' }
    }
    const url = typeof value.url === 'string' ? value.url : ''
    if (!url) return { ok: false, error: '执行结果缺少 url' }
    const safeNum = (v) => {
      const n = Number(v)
      return Number.isFinite(n) && n >= 0 ? n : 0
    }
    return {
      ok: true,
      url,
      title: typeof value.title === 'string' ? value.title : '',
      currentTime: safeNum(value.currentTime),
      duration: safeNum(value.duration),
      paused: Boolean(value.paused),
    }
  } catch (e) {
    return { ok: false, error: '解析执行结果失败：' + errorText(e) }
  }
}

/** 从窗口标题判断是不是浏览器（Chrome/Edge/Firefox/Brave/Opera/360/QQ浏览器/搜狗）。 */
export function detectBrowserFromTitle(title) {
  try {
    const text = textOf(title)
    if (!text) return false
    const patterns = [
      /\bchrome\b/i,
      /\bmsedge\b/i,
      /\bedge\b/i,
      /\bfirefox\b/i,
      /\bbrave\b/i,
      /\bopera\b/i,
      /360/,
      /qq浏览器/i,
      /搜狗/,
    ]
    return patterns.some((re) => re.test(text))
  } catch {
    return false
  }
}

/**
 * 浏览器只读桥。
 * @param {object} deps
 *   fetchJson(url)     读 /json/list（测试注入）
 *   wsFactory(url)     返回 {send,close,onmessage,onopen,onerror}（测试注入）
 *   log(msg)           日志
 *   now()              当前时间戳
 *   ports              默认 [9222, 9223, 9333]
 *   timeoutMs          默认 2500
 * @returns {{probe:Function, state:Function}}
 */
export function createBrowserBridge(deps = {}) {
  const log = (msg) => { try { deps.log?.(`[movie-bridge] ${msg}`) } catch { } }
  const now = () => {
    try {
      const n = Number(deps.now ? deps.now() : Date.now())
      return Number.isFinite(n) ? n : 0
    } catch {
      return 0
    }
  }
  const ports = (() => {
    try {
      const list = Array.isArray(deps.ports) && deps.ports.length ? deps.ports : DEFAULT_PORTS
      const good = list.map((p) => Number(p)).filter((p) => Number.isInteger(p) && p > 0 && p < 65536)
      return good.length ? good : DEFAULT_PORTS.slice()
    } catch {
      return DEFAULT_PORTS.slice()
    }
  })()
  const timeoutMs = (() => {
    try {
      const n = Number(deps.timeoutMs)
      return Number.isFinite(n) && n > 0 ? Math.min(n, 60000) : DEFAULT_TIMEOUT_MS
    } catch {
      return DEFAULT_TIMEOUT_MS
    }
  })()
  /* 2026-11-23：浏览器没开调试端口时，三个端口逐个 fetch 会反复等 1.2~2.5 秒。
   * 失败结果短暂缓存，避免每个认片拍都白等；浏览器换了/开了端口最多等 30 秒。 */
  const failTtlMs = (() => {
    try {
      const n = Number(deps.failTtlMs)
      return Number.isFinite(n) && n > 0 ? Math.min(n, 120000) : 30_000
    } catch { return 30_000 }
  })()
  const fetchJson = typeof deps.fetchJson === 'function' ? deps.fetchJson : defaultFetchJson
  const wsFactory = typeof deps.wsFactory === 'function' ? deps.wsFactory : defaultWsFactory

  let last = null
  let lastAt = 0
  let lastOk = false
  let lastError = ''
  let lastPort = 0
  let lastTarget = null
  let lastCapture = null
  /* 只缓存「一个 CDP 端口都连不上」这种环境失败；页面在但没有 video 不缓存，
   * 否则视频刚开/刚切集时会被旧失败挡住。 */
  let lastPortFail = null
  let lastPortFailAt = 0

  const failResult = (code, message) => ({
    ok: false,
    code,
    error: String(message || code).slice(0, 300),
  })

  const remember = (result, usedPort) => {
    last = result
    lastOk = Boolean(result && result.ok)
    lastAt = lastOk && Number.isFinite(Number(result.at)) ? Number(result.at) : now()
    lastError = lastOk ? '' : String((result && result.error) || '')
    lastPort = Number.isFinite(Number(usedPort)) ? Number(usedPort) : 0
    if (lastOk) {
      lastPortFail = null
      lastPortFailAt = 0
    }
    return result
  }

  const rememberCapture = (result) => {
    lastCapture = {
      ok: Boolean(result && result.ok),
      at: now(),
      code: String(result?.code || ''),
      error: String(result?.error || ''),
      videoKey: String(result?.proof?.videoKey || result?.snapshot?.videoKey || ''),
      frames: Array.isArray(result?.frames) ? result.frames.length : 0,
    }
    return result
  }

  /** 开一条 CDP WebSocket；成功时返回 socket 由调用方关闭。所有路径都 resolve。 */
  const openSocket = (target, opt = {}) => new Promise((resolve) => {
    let settled = false
    let socket = null
    let timer = null
    const waitMs = Math.max(500, Math.min(120_000, Number(opt.timeoutMs) || timeoutMs))
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) { try { clearTimeout(timer) } catch { } timer = null }
      if (!result.ok) { try { socket?.close?.() } catch { } }
      resolve(result)
    }
    try {
      socket = wsFactory(target.wsUrl)
    } catch (e) {
      return finish(failResult('no-ws', '创建 WebSocket 失败：' + errorText(e)))
    }
    if (!socket || typeof socket.send !== 'function') return finish(failResult('no-ws', 'WebSocket 不可用'))
    timer = setTimeout(() => finish(failResult('timeout', `等待页面响应超时（${waitMs}ms）`)), waitMs)
    const opened = () => finish({ ok: true, socket })
    try {
      socket.onopen = opened
      socket.onerror = (ev) => {
        const msg = (ev && (ev.message || (ev.error && ev.error.message))) || 'WebSocket 错误'
        finish(failResult('error', String(msg)))
      }
      if (socket.readyState === 1) opened()
    } catch (e) {
      finish(failResult('error', '绑定 WebSocket 事件失败：' + errorText(e)))
    }
  })

  const closeSocket = (socket) => { try { socket?.close?.() } catch { } }

  /** 在已打开的 socket 上发一条 CDP 命令，等 id 对应的回包。 */
  const cdpCall = (socket, id, method, params = {}, opt = {}) => new Promise((resolve) => {
    let settled = false
    let timer = null
    const waitMs = Math.max(500, Math.min(120_000, Number(opt.timeoutMs) || timeoutMs))
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) { try { clearTimeout(timer) } catch { } timer = null }
      try { socket.onmessage = null } catch { }
      resolve(result)
    }
    timer = setTimeout(() => finish(failResult('timeout', `CDP ${method} 响应超时（${waitMs}ms）`)), waitMs)
    try {
      socket.onmessage = (ev) => {
        try {
          const data = ev && typeof ev === 'object' && 'data' in ev ? ev.data : ev
          let msg = data
          if (typeof msg === 'string') {
            try { msg = JSON.parse(msg) } catch { return finish(failResult('error', 'CDP 返回不是 JSON')) }
          }
          if (!msg || typeof msg !== 'object') return finish(failResult('error', 'CDP 返回为空'))
          if (msg.id !== undefined && Number(msg.id) !== Number(id)) return
          if (msg.error) {
            const m = (msg.error && (msg.error.message || msg.error.data)) || 'CDP 执行失败'
            return finish(failResult('error', String(m)))
          }
          finish({ ok: true, result: msg.result })
        } catch (e) {
          finish(failResult('error', '处理 CDP 返回失败：' + errorText(e)))
        }
      }
      socket.send(JSON.stringify({ id, method, params }))
    } catch (e) {
      finish(failResult('error', '发送 CDP 命令失败：' + errorText(e)))
    }
  })

  /** 连上目标页，读一次通用 <video> 快照。 */
  const probeOnTarget = async (target) => {
    const opened = await openSocket(target)
    if (!opened.ok) return opened
    try {
      const ev = await cdpCall(opened.socket, 1, 'Runtime.evaluate', {
        expression: buildVideoProbeExpression(),
        returnByValue: true,
        awaitPromise: false,
      })
      if (!ev.ok) return ev
      const parsed = parseVideoProbeValue(ev.result)
      if (!parsed.ok) return failResult('error', parsed.error || '解析视频元素失败')
      return { ok: true, snapshot: parsed, at: now() }
    } finally {
      closeSocket(opened.socket)
    }
  }

  /** 读父页面里所有 iframe 的位置（用于跨域 iframe 目标换算页面坐标）。 */
  const probeFrameRects = async (pageTarget) => {
    if (!pageTarget) return []
    const opened = await openSocket(pageTarget)
    if (!opened.ok) return []
    try {
      const ev = await cdpCall(opened.socket, 1, 'Runtime.evaluate', {
        expression: `(() => {
          const out = []
          const sx = Number(window.scrollX) || 0
          const sy = Number(window.scrollY) || 0
          const fs = [...document.querySelectorAll('iframe')]
          for (const f of fs) {
            try {
              const r = f.getBoundingClientRect()
              out.push({
                src: String(f.src || ''), x: r.left + sx, y: r.top + sy,
                w: Math.max(0, r.width), h: Math.max(0, r.height),
              })
            } catch (e) { }
          }
          return JSON.stringify({ frames: out, viewport: { width: window.innerWidth || 0, height: window.innerHeight || 0 } })
        })()`,
        returnByValue: true,
        awaitPromise: false,
      }, { timeoutMs: 5000 })
      if (!ev.ok) return []
      const parsed = parseEvalJson(ev.result)
      const value = parsed?.value || {}
      return Array.isArray(value.frames) ? value.frames : []
    } finally {
      closeSocket(opened.socket)
    }
  }

  const sameFrameUrl = (a, b) => {
    const norm = (u) => {
      try { const x = new URL(String(u || '')); return x.origin + x.pathname } catch { return String(u || '') }
    }
    return norm(a) === norm(b)
  }

  /** 只读探测一次：找端口 → 挑页面 → 读当前 <video>；没有顶层 video 时尝试跨域 iframe 目标。 */
  const probe = async (opt = {}) => {
    try {
      /* 失败缓存：不重复等三个端口。命中时返回同一份“没端口”结果。
       * 面板「测一下浏览器桥」会 force:true 绕过缓存，开了端口立刻能测到。 */
      if (!opt.force && lastPortFail && now() - Number(lastPortFailAt || 0) < failTtlMs) {
        return lastPortFail
      }
      let sawPage = false
      let sawPort = false
      let lastPortError = ''
      for (const port of ports) {
        let rawList
        try {
          rawList = await fetchJson(`http://127.0.0.1:${port}/json/list`)
          sawPort = true
        } catch (e) {
          lastPortError = `端口 ${port}：${errorText(e)}`
          log(`端口 ${port} 读取失败：${errorText(e)}`)
          continue
        }
        const targets = parseCdpTargets(rawList)
        if (!targets.length) continue
        sawPage = true
        const site = opt && typeof opt === 'object' ? opt.site : undefined
        const target = pickPageTarget(targets, { site })
        if (!target) continue
        if (!target.wsUrl) {
          return remember(failResult('no-ws', `页面「${target.title || target.id || '未知'}」没有 CDP WebSocket 地址`), port)
        }
        const r = await probeOnTarget(target)
        if (r.ok && r.snapshot?.hasVideo === true) {
          lastTarget = { target, port, at: now(), videoKey: r.snapshot.videoKey }
          return remember({
            ...r.snapshot,
            source: 'cdp',
            port,
            at: r.at,
          }, port)
        }
        /* 顶层没有 <video>：尝试 /json/list 里独立的 cross-origin iframe target。 */
        const allTargets = parseCdpTargets(rawList, { includeFrames: true })
        const frameTargets = allTargets.filter((t) => t.type === 'iframe' && t.wsUrl &&
          (!t.parentId || String(t.parentId) === String(target.id)))
        for (const ft of frameTargets) {
          const fr = await probeOnTarget(ft)
          if (!fr.ok || fr.snapshot?.hasVideo !== true) continue
          const rects = await probeFrameRects(target)
          const norm = (u) => {
            try { const x = new URL(String(u || '')); return x.origin + x.pathname } catch { return String(u || '') }
          }
          const frameRect = rects.find((x) => sameFrameUrl(x.src, ft.url))
            || rects.find((x) => norm(x.src) === norm(ft.url))
            || rects.slice().sort((a, b) => (Number(b.w) * Number(b.h)) - (Number(a.w) * Number(a.h)))[0]
          if (!frameRect) continue
          const inner = fr.snapshot.rect || {}
          const snapshot = {
            ...fr.snapshot,
            /* 页面身份用父页面，不拿 iframe 里的广告页/播放器页冒充当前视频页。 */
            url: target.url || fr.snapshot.url,
            title: target.title || fr.snapshot.title,
            metadata: (r.ok && r.snapshot?.metadata) || fr.snapshot.metadata || {},
            remoteFrame: true,
            frameRect: { x: Number(inner.x) || 0, y: Number(inner.y) || 0, w: Number(inner.w) || 0, h: Number(inner.h) || 0 },
            frameOffset: { x: Number(frameRect.x) || 0, y: Number(frameRect.y) || 0 },
            rect: {
              x: (Number(frameRect.x) || 0) + (Number(inner.x) || 0),
              y: (Number(frameRect.y) || 0) + (Number(inner.y) || 0),
              w: Number(inner.w) || 0, h: Number(inner.h) || 0,
              pageX: (Number(frameRect.x) || 0) + (Number(inner.x) || 0),
              pageY: (Number(frameRect.y) || 0) + (Number(inner.y) || 0),
            },
            viewport: (r.ok && r.snapshot?.viewport) || fr.snapshot.viewport || { width: 0, height: 0, dpr: 1 },
          }
          lastTarget = { target: ft, parentTarget: target, port, at: now(), videoKey: snapshot.videoKey }
          return remember({ ...snapshot, source: 'cdp', port, at: fr.at }, port)
        }
        if (!r.ok) return remember(r, port)
        lastTarget = { target, port, at: now(), videoKey: r.snapshot.videoKey }
        return remember({ ...r.snapshot, source: 'cdp', port, at: r.at }, port)
      }
      const message = sawPage
        ? '找到了页面，但没有符合条件的目标'
        : sawPort
          ? '找到了 CDP 端口，但没有页面'
          : `没有找到可连的 CDP 端口（${ports.join('、')}）${lastPortError ? '：' + lastPortError : ''}`
      const result = remember(failResult('no-target', message), 0)
      if (!sawPort) {
        lastPortFail = result
        lastPortFailAt = now()
      } else {
        lastPortFail = null
        lastPortFailAt = 0
      }
      return result
    } catch (e) {
      return remember(failResult('error', 'probe 异常：' + errorText(e)), 0)
    }
  }

  /**
   * 截一帧“当前视频元素”的画面。
   * 只截 <video> 的 rect；截图前重新读一次同一视频的进度，保证帧和进度对得上。
   */
  const captureFrame = async (opt = {}) => {
    try {
      const site = opt && typeof opt === 'object' ? opt.site : undefined
      let base = last && last.ok && now() - Number(lastAt || 0) < 12_000 ? last : null
      let target = lastTarget && now() - Number(lastTarget.at || 0) < 12_000 ? lastTarget.target : null
      if (!base || !target) {
        const p = await probe({ site })
        if (!p.ok) return rememberCapture(p)
        base = p
        target = lastTarget?.target || null
      }
      const valid = validateVideoSnapshot(base, opt)
      if (!valid.ok) return rememberCapture(failResult('bad-video', valid.reason))
      if (opt.expectVideoKey && String(base.videoKey || '') !== String(opt.expectVideoKey)) {
        return rememberCapture(failResult('video-changed', '当前视频已经换了，不能拿旧帧继续'))
      }
      if (!target) return rememberCapture(failResult('no-target', '没有可截图的页面目标'))
      const opened = await openSocket(target)
      if (!opened.ok) return rememberCapture(opened)
      let shotOpened = null
      let shotSocket = opened.socket
      if (base.remoteFrame === true) {
        const parentTarget = lastTarget?.parentTarget || null
        if (!parentTarget) { closeSocket(opened.socket); return rememberCapture(failResult('no-target', '跨域 iframe 没有父页面目标')) }
        shotOpened = await openSocket(parentTarget)
        if (!shotOpened.ok) { closeSocket(opened.socket); return rememberCapture(shotOpened) }
        shotSocket = shotOpened.socket
      }
      try {
        const ev = await cdpCall(opened.socket, 1, 'Runtime.evaluate', {
          expression: buildVideoProbeExpression(),
          returnByValue: true,
          awaitPromise: false,
        })
        if (!ev.ok) return rememberCapture(ev)
        const parsed = parseVideoProbeValue(ev.result)
        if (!parsed.ok) return rememberCapture(failResult('error', parsed.error || '截图前读视频失败'))
        const remote = base.remoteFrame === true
        const snap = remote ? {
          ...parsed,
          url: base.url || parsed.url,
          title: base.title || parsed.title,
          metadata: base.metadata || parsed.metadata || {},
          remoteFrame: true,
          frameRect: { x: Number(parsed.rect?.x) || 0, y: Number(parsed.rect?.y) || 0, w: Number(parsed.rect?.w) || 0, h: Number(parsed.rect?.h) || 0 },
          frameOffset: base.frameOffset || { x: 0, y: 0 },
          rect: {
            x: (Number(base.frameOffset?.x) || 0) + (Number(parsed.rect?.x) || 0),
            y: (Number(base.frameOffset?.y) || 0) + (Number(parsed.rect?.y) || 0),
            w: Number(parsed.rect?.w) || 0, h: Number(parsed.rect?.h) || 0,
            pageX: (Number(base.frameOffset?.x) || 0) + (Number(parsed.rect?.x) || 0),
            pageY: (Number(base.frameOffset?.y) || 0) + (Number(parsed.rect?.y) || 0),
          },
        } : parsed
        const v = validateVideoSnapshot(snap, opt)
        if (!v.ok) return rememberCapture(failResult('bad-video', v.reason))
        if (opt.expectVideoKey && String(snap.videoKey || '') !== String(opt.expectVideoKey)) {
          return rememberCapture(failResult('video-changed', '截图前后视频变了'))
        }
        const clip = {
          x: Number(remote ? (snap.rect?.pageX ?? 0) : (snap.rect?.pageX ?? snap.rect?.x ?? 0)),
          y: Number(remote ? (snap.rect?.pageY ?? 0) : (snap.rect?.pageY ?? snap.rect?.y ?? 0)),
          width: Number(snap.rect?.w || 0),
          height: Number(snap.rect?.h || 0),
          scale: 1,
        }
        if (!(clip.width > 0) || !(clip.height > 0)) return rememberCapture(failResult('bad-video', '视频区域为空'))
        const shot = await cdpCall(shotSocket, 2, 'Page.captureScreenshot', {
          format: 'jpeg',
          quality: Math.max(1, Math.min(100, Number(opt.quality) || 78)),
          fromSurface: true,
          captureBeyondViewport: false,
          clip,
        })
        if (!shot.ok) return rememberCapture(shot)
        const b64 = String(shot.result?.data || '')
        if (!b64) return rememberCapture(failResult('empty-shot', '截图没有返回图片数据'))
        const bytes = Buffer.from(b64, 'base64')
        if (!bytes.length) return rememberCapture(failResult('empty-shot', '截图数据为空'))
        const result = {
          ok: true,
          bytes,
          mediaType: 'image/jpeg',
          at: now(),
          snapshot: snap,
          clip,
        }
        rememberCapture(result)
        return result
      } finally {
        try { if (shotOpened) closeSocket(shotOpened.socket) } catch { }
        closeSocket(opened.socket)
      }
    } catch (e) {
      return rememberCapture(failResult('error', 'captureFrame 异常：' + errorText(e)))
    }
  }

  /** 连续截 count 帧，并做同视频/进度单调/尺寸一致校验。 */
  const captureFrames = async (opt = {}) => {
    const count = Math.max(1, Math.min(3, Number(opt.count) || 3))
    const intervalMs = Math.max(80, Math.min(3000, Number(opt.intervalMs) || 1500))
    const frames = []
    try {
      for (let i = 0; i < count; i++) {
        const r = await captureFrame({
          ...opt,
          expectVideoKey: frames[0]?.snapshot?.videoKey || opt.expectVideoKey || '',
        })
        if (!r.ok) return rememberCapture({ ...r, frames: [] })
        frames.push({
          bytes: r.bytes,
          mediaType: r.mediaType,
          at: r.at,
          snapshot: r.snapshot,
          captureMeta: {
            schema: 'deskpet-video-capture/v1',
            videoKey: r.snapshot.videoKey,
            currentTime: r.snapshot.currentTime,
            paused: r.snapshot.paused,
            rect: r.snapshot.rect,
            clip: r.clip,
            source: 'cdp-video-element',
          },
        })
        if (i < count - 1) await sleep(intervalMs)
      }
      const batch = validateFrameBatch(frames, opt)
      if (!batch.ok) return rememberCapture(failResult('untrusted-frame', batch.reason))
      const result = {
        ok: true,
        frames,
        proof: {
          ...batch.proof,
          source: 'cdp-video-element',
          capturedAt: now(),
        },
        trusted: true,
      }
      return rememberCapture(result)
    } catch (e) {
      return rememberCapture(failResult('error', 'captureFrames 异常：' + errorText(e)))
    }
  }

  /**
   * 主动 seek 预扫：一次连接里暂停 → 逐点 seek → 截视频矩形 → 恢复原状态。
   * 只用于 `paused` 或用户明确允许的场景；播放中调用会明确返回 need-pause。
   * `times` 最多 120 个，按秒；返回帧的 `snapshot.currentTime` 用 rVFC 的 mediaTime。
   */
  const scanFrames = async (opt = {}) => {
    const rawTimes = Array.isArray(opt.times) ? opt.times : []
    const times = [...new Set(rawTimes
      .map((x) => Math.max(0, Number(x) || 0))
      .filter((x) => Number.isFinite(x)))]
      .sort((a, b) => a - b)
      .slice(0, 120)
    if (!times.length) return rememberCapture(failResult('bad-times', '没有要扫的时间点'))
    if (opt.signal?.aborted) return rememberCapture(failResult('cancelled', '预扫已取消'))
    try {
      const site = opt.site
      const p = await probe({ site })
      if (!p.ok) return rememberCapture(p)
      const base = p
      const valid = validateVideoSnapshot(base, opt)
      if (!valid.ok) return rememberCapture(failResult('bad-video', valid.reason))
      if (base.isLive) return rememberCapture(failResult('live-stream', '直播流不能预扫'))
      if (base.mediaKeys) return rememberCapture(failResult('drm', '这个视频有 DRM，不能预扫'))
      if (!base.seekableFull && opt.allowPartialSeek !== true) {
        return rememberCapture(failResult('seek-limited', '播放器只允许拖到已缓冲范围，不能整段预扫'))
      }
      if (base.paused !== true && opt.allowPlaying !== true) {
        return rememberCapture(failResult('need-pause', '视频正在播放，先暂停再预扫'))
      }
      const target = lastTarget?.target || null
      if (!target) return rememberCapture(failResult('no-target', '没有可截图的页面目标'))
      const opened = await openSocket(target, { timeoutMs: Math.max(4000, Number(opt.connectTimeoutMs) || 5000) })
      if (!opened.ok) return rememberCapture(opened)
      let shotOpened = null
      let shotSocket = opened.socket
      if (base.remoteFrame === true) {
        const parentTarget = lastTarget?.parentTarget || null
        if (!parentTarget) { closeSocket(opened.socket); return rememberCapture(failResult('no-target', '跨域 iframe 没有父页面目标')) }
        shotOpened = await openSocket(parentTarget, { timeoutMs: Math.max(4000, Number(opt.connectTimeoutMs) || 5000) })
        if (!shotOpened.ok) { closeSocket(opened.socket); return rememberCapture(shotOpened) }
        shotSocket = shotOpened.socket
      }
      try {
        const prep = await cdpCall(opened.socket, 1, 'Runtime.evaluate', {
          expression: buildScanPrepareExpression(base.selectedIndex, base.srcKey),
          returnByValue: true,
          awaitPromise: false,
        }, { timeoutMs: 5000 })
        if (!prep.ok) return rememberCapture(prep)
        const prepared = parseEvalJson(prep.result)
        if (!prepared.ok) return rememberCapture(failResult('prepare-failed', prepared.error || '预扫准备失败'))
        if (prepared.value?.ok === false) return rememberCapture(failResult('prepare-failed', prepared.value.error || '预扫准备失败'))
        const preparedState = prepared.value || {}
        if (opt.expectVideoKey && String(base.videoKey || '') !== String(opt.expectVideoKey)) {
          return rememberCapture(failResult('video-changed', '预扫前视频已经换了'))
        }

        const frames = []
        const misses = []
        let userResumed = false
        for (let i = 0; i < times.length; i++) {
          if (opt.signal?.aborted) return rememberCapture(failResult('cancelled', '预扫已取消'))
          const t = times[i]
          const seekRes = await cdpCall(opened.socket, 10 + i * 2, 'Runtime.evaluate', {
            expression: buildSeekFrameExpression(t, Number(opt.seekTimeoutMs) || 2600),
            returnByValue: true,
            awaitPromise: true,
          }, { timeoutMs: Math.max(3000, Number(opt.seekTimeoutMs) || 2600) + 2000 })
          if (!seekRes.ok) { misses.push({ t, error: seekRes.error || 'seek-failed' }); continue }
          const seekParsed = parseEvalJson(seekRes.result)
          if (!seekParsed.ok || seekParsed.value?.ok === false) {
            const err = seekParsed.error || seekParsed.value?.error || 'seek-failed'
            misses.push({ t, error: err })
            if (err === 'user-resumed') { userResumed = true; break }
            continue
          }
          const s = seekParsed.value || {}
          const mediaTime = Number.isFinite(Number(s.mediaTime)) ? Number(s.mediaTime) : Number(s.currentTime)
          if (!Number.isFinite(mediaTime)) { misses.push({ t, error: 'bad-media-time' }); continue }
          /* 🔴🔴 关键：有些播放器（实测腾讯 MSE 广告）**拒绝 seek** ——
           * 设了 currentTime=5，它会弹回原来的 17.9 秒。
           * 如果照抄 mediaTime，三帧的时间码会全变成同一个值 ⇒
           * 弹幕按错误的画面说话（就是主人说的「弹幕跟画面不符」）。
           * ⇒ 帧时间必须落在目标附近，否则这一拍当作没截到。
           * ⚠️ 但实测爱奇艺会落在关键帧上（差 1.5 秒）——那是**真的这一帧**，
           *   记它自己的 mediaTime 就对，所以差得不多就收下，只是标成 approximate。 */
          const maxSkewSec = Math.max(0.35, Math.min(5, Number(opt.maxSkewSec) || 1.0))
          const hardSkewSec = Math.max(maxSkewSec, Math.min(10, Number(opt.hardSkewSec) || 4.0))
          const skew = Math.abs(mediaTime - t)
          if (skew > hardSkewSec) {
            misses.push({ t, error: 'seek-rejected', mediaTime: Math.round(mediaTime * 1000) / 1000 })
            continue
          }
          /* 卡住的播放器：几个目标点拍出来是同一帧 ⇒ 这一批都不能信。 */
          const stuck = frames.find((f) => Math.abs(Number(f.snapshot?.currentTime) - mediaTime) < 0.25)
          if (stuck && Math.abs(t - Number(stuck.captureMeta?.targetSec ?? t)) > 1.5) {
            misses.push({ t, error: 'stuck-player', mediaTime: Math.round(mediaTime * 1000) / 1000 })
            continue
          }
          const approx = skew > maxSkewSec
          const remote = base.remoteFrame === true
          const rect = s.rect && typeof s.rect === 'object' ? s.rect : base.frameRect || base.rect
          const clip = {
            x: Number(remote ? ((base.frameOffset?.x || 0) + (rect.x ?? base.frameRect?.x ?? 0)) : (rect.pageX ?? rect.x ?? base.rect?.pageX ?? 0)),
            y: Number(remote ? ((base.frameOffset?.y || 0) + (rect.y ?? base.frameRect?.y ?? 0)) : (rect.pageY ?? rect.y ?? base.rect?.pageY ?? 0)),
            width: Number(rect.w || base.frameRect?.w || base.rect?.w || 0),
            height: Number(rect.h || base.frameRect?.h || base.rect?.h || 0),
            scale: 1,
          }
          if (!(clip.width > 0) || !(clip.height > 0)) { misses.push({ t, error: 'bad-rect' }); continue }
          const shot = await cdpCall(shotSocket, 11 + i * 2, 'Page.captureScreenshot', {
            format: 'jpeg',
            quality: Math.max(1, Math.min(100, Number(opt.quality) || 78)),
            fromSurface: true,
            captureBeyondViewport: false,
            clip,
          }, { timeoutMs: Math.max(4000, Number(opt.shotTimeoutMs) || 8000) })
          if (!shot.ok) { misses.push({ t, error: shot.error || 'shot-failed' }); continue }
          const b64 = String(shot.result?.data || '')
          if (!b64) { misses.push({ t, error: 'empty-shot' }); continue }
          const bytes = Buffer.from(b64, 'base64')
          if (!bytes.length) { misses.push({ t, error: 'empty-shot' }); continue }
          const snapshot = {
            ...base,
            currentTime: Math.max(0, mediaTime),
            paused: true,
            readyState: Number(s.readyState) || base.readyState,
            seeking: false,
            rect: remote ? {
              x: (Number(base.frameOffset?.x) || 0) + (Number(rect.x) || 0),
              y: (Number(base.frameOffset?.y) || 0) + (Number(rect.y) || 0),
              w: clip.width, h: clip.height,
              pageX: (Number(base.frameOffset?.x) || 0) + (Number(rect.x) || 0),
              pageY: (Number(base.frameOffset?.y) || 0) + (Number(rect.y) || 0),
            } : {
              x: Number(rect.x ?? base.rect?.x ?? 0),
              y: Number(rect.y ?? base.rect?.y ?? 0),
              w: clip.width, h: clip.height,
              pageX: clip.x, pageY: clip.y,
            },
            frameRect: remote ? { x: Number(rect.x) || 0, y: Number(rect.y) || 0, w: clip.width, h: clip.height } : base.frameRect,
            videoWidth: Number(base.videoWidth) || 0,
            videoHeight: Number(base.videoHeight) || 0,
          }
          frames.push({
            bytes,
            mediaType: 'image/jpeg',
            at: now(),
            snapshot,
            captureMeta: {
              schema: 'deskpet-video-capture/v1',
              source: 'cdp-seek-scan',
              targetSec: t,
              mediaTime: Math.round(mediaTime * 1000) / 1000,
              skewSec: Math.round(skew * 1000) / 1000,
              approximate: Boolean(approx),
              rawCurrentTime: Number.isFinite(Number(s.currentTime)) ? Math.round(Number(s.currentTime) * 1000) / 1000 : null,
              clip,
            },
          })
        }
        if (userResumed) {
          return rememberCapture(failResult('cancelled', '用户恢复播放，预扫已取消'))
        }
        if (!frames.length) {
          /* 一个都没截到：多半是播放器不让人拖进度条（腾讯广告就是这样）。 */
          const rejected = misses.filter((m) => m.error === 'seek-rejected').length
          return rememberCapture(failResult(rejected ? 'seek-rejected' : 'no-frames',
            rejected ? '这个播放器不让人拖动进度条（只能实时陪看）' : '没有截到任何帧'))
        }
        const proofCheck = validateSeekFrames(frames, opt)
        if (!proofCheck.ok) {
          return rememberCapture(failResult('untrusted-frame', proofCheck.reason || '预扫帧不可信'))
        }
        const result = {
          ok: true,
          frames,
          proof: {
            ...proofCheck.proof,
            source: 'cdp-seek-scan',
            requested: times.length,
            captured: frames.length,
            misses,
            prepared: {
              paused: Boolean(preparedState.paused),
              currentTime: Number(preparedState.currentTime) || 0,
              duration: Number(preparedState.duration) || 0,
            },
            capturedAt: now(),
          },
          trusted: true,
        }
        rememberCapture(result)
        return result
      } finally {
        try {
          await cdpCall(opened.socket, 999, 'Runtime.evaluate', {
            expression: buildScanRestoreExpression(),
            returnByValue: true,
            awaitPromise: false,
          }, { timeoutMs: 3000 })
        } catch { }
        try { if (shotOpened) closeSocket(shotOpened.socket) } catch { }
        closeSocket(opened.socket)
      }
    } catch (e) {
      return rememberCapture(failResult('error', 'scanFrames 异常：' + errorText(e)))
    }
  }

  /** 最近一次探测/截图的状态快照。 */
  const state = () => ({
    last,
    at: lastAt,
    ok: lastOk,
    error: lastError,
    port: lastPort,
    capture: lastCapture,
    target: lastTarget ? {
      title: lastTarget.target?.title || '',
      url: lastTarget.target?.url || '',
      port: lastTarget.port,
      at: lastTarget.at,
      videoKey: lastTarget.videoKey,
    } : null,
  })

  return { probe, captureFrame, captureFrames, scanFrames, state }
}
