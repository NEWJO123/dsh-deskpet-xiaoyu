// lib/pet-screen-bridge.mjs —— 状态桥的“本地实时读”管理器
// ============================================================================
// 它只做三件事：
//   ① 起一个**常驻** PowerShell 读屏进程（不再每次抓图都起进程）；
//   ② 每 1 秒收一行 JSON：区域 OCR / 颜色比例 / 亮度 / 指针角度；
//   ③ 维护“最后更新时间”，超过 3 个周期没更新就标 stale（不拿旧值冒充实时）。
//
// 读屏进程只在配置的游戏是**前台窗口**时才截图；游戏在后台/最小化时输出
// active:false，不截桌面、不截别的窗口。
// ============================================================================

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const clampInt = (v, min, max, fallback) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

/**
 * @param {object} deps
 *   log(msg)
 *   stateDir       存临时 config
 *   pluginDir      找 tools/pet-screen-bridge.ps1
 *   spawnImpl      （测试注入）
 *   now()          （测试注入）
 */
export function createScreenBridge(deps = {}) {
  const log = (m) => { try { deps.log?.(`[bridge] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const stateDir = deps.stateDir || '.'
  const pluginDir = deps.pluginDir || ''
  const script = join(pluginDir, 'tools', 'pet-screen-bridge.ps1')

  let child = null
  let configPath = ''
  let latest = null
  let lastAt = 0
  let startedAt = 0
  let intervalMs = 1000
  let procName = ''
  let status = 'idle'          // idle | starting | active | inactive | stale | error | stopped | no-regions
  let error = ''
  let generation = 0

  const cleanupConfig = () => {
    if (!configPath) return
    try { unlinkSync(configPath) } catch { }
    configPath = ''
  }

  const stop = () => {
    generation++
    if (child) {
      try { child.kill() } catch { }
      child = null
    }
    cleanupConfig()
    latest = null
    lastAt = 0
    startedAt = 0
    status = 'stopped'
    error = ''
    return true
  }

  const start = (opt = {}) => {
    stop()
    const proc = String(opt.procName || opt.proc || '').trim()
    const regions = Array.isArray(opt.regions) ? opt.regions : []
    const good = regions.filter((r) => r && r.id && Array.isArray(r.box) && r.box.length === 4
      && r.box.every((v) => Number.isFinite(Number(v))))
      .map((r) => ({
        id: String(r.id).slice(0, 30),
        label: String(r.label || r.id).slice(0, 40),
        box: r.box.map((v) => Number(v)),
        ocr: r.ocr !== false,
        colors: r.colors !== false,
      }))
    if (!proc || !good.length) {
      status = 'no-regions'
      error = '没有可读区域'
      return { ok: false, code: 'no-regions', error }
    }
    if (!existsSync(script)) {
      status = 'error'
      error = '找不到 tools/pet-screen-bridge.ps1'
      return { ok: false, code: 'no-script', error }
    }
    try { mkdirSync(stateDir, { recursive: true }) } catch { }
    /* 2026-11-05 审计：崩溃残留的 screen-bridge-<pid>-<ts>.json 清掉
     *   （pid 段不是本进程的都是尸体，留着只会越积越多）。 */
    try {
      for (const f of readdirSync(stateDir)) {
        if (/^screen-bridge-\d+-\d+\.json$/.test(f) && !f.includes('-' + process.pid + '-')) {
          try { unlinkSync(join(stateDir, f)) } catch { }
        }
      }
    } catch { }
    intervalMs = clampInt(opt.intervalMs, 200, 5000, 1000)
    procName = proc
    configPath = join(stateDir, `screen-bridge-${process.pid}-${Date.now()}.json`)
    try {
      writeFileSync(configPath, JSON.stringify({
        proc,
        intervalMs,
        ocrLanguage: String(opt.ocrLanguage || 'zh-Hans-CN'),
        regions: good,
      }, null, 1), 'utf8')
    } catch (e) {
      status = 'error'
      error = '写配置失败：' + String(e?.message || e)
      return { ok: false, code: 'config', error }
    }

    const myGen = ++generation
    const spawnFn = deps.spawnImpl || spawn
    try {
      child = spawnFn('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Config', configPath,
      ], { windowsHide: true })
    } catch (e) {
      status = 'error'
      error = '起读屏进程失败：' + String(e?.message || e)
      return { ok: false, code: 'spawn', error }
    }
    status = 'starting'
    startedAt = now()
    error = ''
    let buf = ''
    const onLine = (line) => {
      if (myGen !== generation) return
      const text = String(line || '').trim()
      if (!text || text[0] !== '{') return
      let j = null
      try { j = JSON.parse(text) } catch { return }
      if (!j || typeof j !== 'object') return
      lastAt = now()
      latest = j
      if (j.ok === false) {
        status = 'error'
        error = String(j.error || '读屏失败').slice(0, 200)
        return
      }
      status = j.active ? 'active' : 'inactive'
      error = ''
    }
    child.stdout?.on?.('data', (c) => {
      buf += String(c || '')
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        onLine(line)
      }
    })
    child.stderr?.on?.('data', (c) => {
      const s = String(c || '').trim()
      if (s) log('读屏进程：' + s.slice(0, 200))
    })
    child.on?.('exit', (code) => {
      if (myGen !== generation) return
      child = null
      status = 'stopped'
      error = '读屏进程退出（code=' + code + '）'
      log(error)
    })
    log(`启动：proc=${proc} regions=${good.length} interval=${intervalMs}ms`)
    return { ok: true, proc, regions: good.length, intervalMs }
  }

  const state = () => {
    const age = latest ? Math.max(0, now() - lastAt) : null
    let st = status
    /* 超过 3 个周期没有新行 ⇒ stale。active=false 的行也算“有更新”，
     * 表示进程还在，只是游戏不在前台。 */
    if (status === 'active' && age !== null && age > Math.max(intervalMs * 3, 2500)) st = 'stale'
    return {
      status: st,
      active: st === 'active',
      ageMs: age,
      intervalMs,
      proc: procName,
      startedAt,
      lastAt,
      error,
      latest,
    }
  }

  return {
    start,
    stop,
    state,
    isRunning: () => Boolean(child),
    script,
  }
}
