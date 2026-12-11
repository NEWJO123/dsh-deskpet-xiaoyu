// lib/pet-window-watch.mjs —— 常驻前台窗口监听（只读）
// ============================================================================
// 为什么需要它：
//   电影自动认片原来是 30 秒一拍，刚换视频要等半分钟。这里用一个常驻
//   PowerShell 进程读前台窗口标题/进程，变化时 Node 立即收到事件；电影 hub
//   做 1.2 秒防抖后再拍，仍然不截图、不调模型。
//
// 边界：
//   · 只读窗口标题/进程名；
//   · 拿不到就回调失败，hub 仍保留 30 秒兜底拍；
//   · 子进程挂了自动重启一次，插件卸载时 stop()。
// ============================================================================

import { spawn } from 'node:child_process'
import { join } from 'node:path'

const DEFAULT_RESTART_MS = 10_000

/** 解析 watcher 的一行 stdout；非法行返回 null，绝不抛。 */
export function parseWindowWatchLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const j = JSON.parse(lines[i])
      if (!j || j.ok !== true) continue
      const title = String(j.title || '')
      const proc = String(j.proc || '')
      const pid = Number.isFinite(Number(j.pid)) ? Math.floor(Number(j.pid)) : 0
      const startedAt = Number.isFinite(Number(j.startedAt)) ? Math.floor(Number(j.startedAt)) : 0
      const tops = Array.isArray(j.tops) ? j.tops.map((w) => ({
        title: String(w?.title || ''),
        proc: String(w?.proc || ''),
        pid: Number.isFinite(Number(w?.pid)) ? Math.floor(Number(w.pid)) : 0,
        startedAt: Number.isFinite(Number(w?.startedAt)) ? Math.floor(Number(w.startedAt)) : 0,
      })).filter((w) => w.title || w.proc) : []
      const vr = j.player && j.player.videoRect && typeof j.player.videoRect === 'object'
        ? {
            x: Math.round(Number(j.player.videoRect.x) || 0),
            y: Math.round(Number(j.player.videoRect.y) || 0),
            w: Math.max(0, Math.round(Number(j.player.videoRect.w) || 0)),
            h: Math.max(0, Math.round(Number(j.player.videoRect.h) || 0)),
          }
        : null
      const player = j.player && typeof j.player === 'object' && Number.isFinite(Number(j.player.sec))
        ? {
            sec: Math.max(0, Number(j.player.sec)),
            duration: Math.max(0, Number(j.player.duration) || 0),
            paused: Boolean(j.player.paused),
            at: Number(j.player.at) || 0,
            hwnd: Number.isFinite(Number(j.player.hwnd)) ? Math.floor(Number(j.player.hwnd)) : 0,
            videoRect: vr && vr.w >= 160 && vr.h >= 90 ? vr : null,
          }
        : null
      const vv = j.video && typeof j.video === 'object'
        ? {
            x: Math.round(Number(j.video.x) || 0),
            y: Math.round(Number(j.video.y) || 0),
            w: Math.max(0, Math.round(Number(j.video.w) || 0)),
            h: Math.max(0, Math.round(Number(j.video.h) || 0)),
            hwnd: Number.isFinite(Number(j.video.hwnd)) ? Math.floor(Number(j.video.hwnd)) : 0,
            proc: String(j.video.proc || ''),
          }
        : null
      const video = vv && vv.w >= 160 && vv.h >= 90 ? vv : null
      const idleMs = Number.isFinite(Number(j.idleMs)) ? Math.max(0, Number(j.idleMs)) : -1
      const input = ['keyboard', 'mouse'].includes(String(j.input || '')) ? String(j.input) : ''
      const lastInput = ['keyboard', 'mouse'].includes(String(j.lastInput || '')) ? String(j.lastInput) : ''
      const url = /^https?:\/\//i.test(String(j.url || '')) ? String(j.url).slice(0, 2000) : ''
      const media = j.media && typeof j.media === 'object'
        ? {
            app: String(j.media.app || ''),
            playing: j.media.playing !== false,
            kind: String(j.media.kind || ''),
            title: String(j.media.title || '').slice(0, 300),
          }
        : null
      /* Windows 媒体会话：浏览器真实播放头/标题/暂停状态（只读）。 */
      const smtc = j.smtc && typeof j.smtc === 'object' && Number.isFinite(Number(j.smtc.sec))
        ? {
            app: String(j.smtc.app || '').slice(0, 120),
            title: String(j.smtc.title || '').slice(0, 400),
            sec: Math.max(0, Number(j.smtc.sec)),
            duration: Math.max(0, Number(j.smtc.duration) || 0),
            status: String(j.smtc.status || ''),
            at: Number(j.smtc.at) || 0,
            lastUpdatedAt: Number(j.smtc.lastUpdatedAt) || 0,
          }
        : null
      /* 🔴 2026-11-22 真机实测（B站连播推荐）：Edge 里同时有多个媒体会话
       *   （主视频 + 连播推荐的下一个 + 预载）⇒ 挑错会话 = 播放头是另一片的。
       * ⇒ 全部带上来，由 Node 侧按当前档案的片名挑最匹配的那个。 */
      const smtcs = Array.isArray(j.smtcs)
        ? j.smtcs.filter((x) => x && Number.isFinite(Number(x.sec))).map((x) => ({
            app: String(x.app || '').slice(0, 120),
            title: String(x.title || '').slice(0, 400),
            sec: Math.max(0, Number(x.sec)),
            duration: Math.max(0, Number(x.duration) || 0),
            status: String(x.status || ''),
            at: Number(x.at) || 0,
            lastUpdatedAt: Number(x.lastUpdatedAt) || 0,
          }))
        : []
      /* 🔴 2026-11-22 真机实测：Edge 的权限弹窗（"允许/阻止"）会**盖在播放器上**：
       *   ① 它进截屏 ⇒ 桌宠看到的是弹窗不是画面（宠物就说"画面被遮挡"）；
       *   ② 它吃掉所有点击/按键 ⇒ 播放器控制栏根本不显形 ⇒ 弹幕开关点不到。
       * ⇒ 上层拿到它就用 UIA Invoke 关掉（优先"阻止"，最安全）。 */
      const blocker = j.blocker && typeof j.blocker === 'object'
        ? {
            kind: ['block', 'allow', 'close', 'dismiss'].includes(String(j.blocker.kind)) ? String(j.blocker.kind) : 'dismiss',
            name: String(j.blocker.name || '').slice(0, 40),
            x: Math.round(Number(j.blocker.x) || 0),
            y: Math.round(Number(j.blocker.y) || 0),
            w: Math.max(0, Math.round(Number(j.blocker.w) || 0)),
            h: Math.max(0, Math.round(Number(j.blocker.h) || 0)),
          }
        : null
      if (!title && !proc && !player && !video && !smtc && !smtcs.length) continue
      return {
        ok: true,
        fg: { title, proc, pid, startedAt },
        tops, player, video, smtc, smtcs, blocker,
        idleMs, input, lastInput, url, media,
        heartbeat: j.heartbeat === true,
        changed: j.changed !== false,
      }
    } catch { /* 继续找下一条 */ }
  }
  return null
}

/**
 * @param {object} deps
 *   pluginDir / spawnImpl / log / now
 *   onEvent({fg:{title,proc}, tops, at})
 *   restartMs
 */
export function createWindowWatcher(deps = {}) {
  const log = (m) => { try { deps.log?.(`[movie-watch] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const script = String(deps.script || join(deps.pluginDir || '.', 'tools', 'pet-window-watch.ps1'))
  const spawnFn = deps.spawnImpl || spawn
  const restartMs = Math.max(1000, Number(deps.restartMs) || DEFAULT_RESTART_MS)
  let child = null
  let stopped = true
  let restartTimer = null
  let buffer = ''
  let lastAt = 0
  let lastError = ''
  let events = 0
  let statusUpdates = 0
  let playerUpdates = 0
  let videoUpdates = 0
  let smtcUpdates = 0

  const handleChunk = (chunk) => {
    buffer += String(chunk || '')
    let idx = buffer.indexOf('\n')
    while (idx >= 0) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      const evt = parseWindowWatchLine(line)
      if (evt) {
        lastAt = now()
        /* Every line is a status sample (heartbeats included). The movie hub
         * only receives changed=true events below; the activity tracker uses
         * this callback to build idle/URL/media state without another process. */
        statusUpdates++
        try { deps.onStatus?.({ ...evt, at: lastAt }) } catch (e) { log('状态回调失败：' + String(e?.message || e)) }
        if (evt.player) {
          playerUpdates++
          try { deps.onPlayerTime?.({ ...evt.player, at: lastAt }) } catch (e) { log('播放进度回调失败：' + String(e?.message || e)) }
        }
        if (evt.video) {
          videoUpdates++
          try { deps.onVideo?.({ ...evt.video, at: lastAt }) } catch (e) { log('视频矩形回调失败：' + String(e?.message || e)) }
        }
        if (evt.smtc || (Array.isArray(evt.smtcs) && evt.smtcs.length)) {
          smtcUpdates++
          /* 🔴 2026-11-22（B站连播推荐）：Edge 同时有多个媒体会话 ⇒
           *   全部带下去，让电影 hub 按当前档案挑匹配的那个。
           *   只带一个 ⇒ 挑错 ⇒ 播放头是另一片的 ⇒ 时间轴整体错位。 */
          try {
            deps.onSmtc?.({
              ...(evt.smtc || {}),
              smtcs: Array.isArray(evt.smtcs) ? evt.smtcs : [],
              at: lastAt,
            })
          } catch (e) { log('媒体会话回调失败：' + String(e?.message || e)) }
        }
        if (evt.changed !== false) {
          events++
          try { deps.onEvent?.({ ...evt, at: lastAt }) } catch (e) { log('事件回调失败：' + String(e?.message || e)) }
        }
      }
      idx = buffer.indexOf('\n')
    }
    /* 防止异常超长行把内存撑爆 */
    if (buffer.length > 200_000) buffer = ''
  }

  const start = () => {
    if (child) return false
    stopped = false
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
    try {
      child = spawnFn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-IntervalMs', '700'], { windowsHide: true })
    } catch (e) {
      child = null
      lastError = '启动窗口监听失败：' + String(e?.message || e)
      log(lastError)
      scheduleRestart()
      return false
    }
    buffer = ''
    lastError = ''
    child.stdout?.on?.('data', handleChunk)
    child.stderr?.on?.('data', (c) => { lastError = String(c || '').slice(0, 300) })
    child.on?.('error', (e) => {
      lastError = '窗口监听错误：' + String(e?.message || e)
      log(lastError)
    })
    child.on?.('close', () => {
      child = null
      if (stopped) return
      log('窗口监听退出，' + Math.round(restartMs / 1000) + ' 秒后重启')
      scheduleRestart()
    })
    return true
  }

  const scheduleRestart = () => {
    if (stopped || restartTimer) return
    restartTimer = setTimeout(() => {
      restartTimer = null
      if (!stopped) start()
    }, restartMs)
    try { restartTimer.unref?.() } catch { }
  }

  const stop = () => {
    stopped = true
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
    const c = child
    child = null
    if (c) {
      try { c.kill() } catch { }
    }
    return true
  }

  const state = () => ({
    running: Boolean(child),
    lastAt,
    lastError,
    events,
    statusUpdates,
    playerUpdates,
    videoUpdates,
    smtcUpdates,
  })

  return { start, stop, state }
}
