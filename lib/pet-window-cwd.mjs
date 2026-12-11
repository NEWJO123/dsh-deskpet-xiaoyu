// lib/pet-window-cwd.mjs —— 任务执行目录：跟主人当前打开的窗口走
// ============================================================================
// 2026-11-15 主人：「跟她当前打开的窗口走，这个最好」
//
// 之前任务 cwd 取的是 DSH 的 workingDirectory.defaultDirectory —— 在桌面版
// profile 下它指向 DSH 自己的插件配置目录（`...\dsh-data\profiles\desktop`），
// 于是「帮我整理这个项目」会站错房间。
//
// 这里调 tools/pet-window-cwd.ps1（约 300–600ms，只在任务开始时跑一次）：
//   资源管理器窗口 → 那个文件夹；编辑器 → 最近打开的工作区；终端 → 最近的文件窗口。
// 拿不到就 ok=false，调用方回退到 DSH 工作区，绝不瞎猜。
// ============================================================================
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const CACHE_MS = 15_000

/**
 * @param {object} deps { pluginDir, log, now, timeoutMs }
 */
export function createWindowCwd(deps = {}) {
  const log = (m) => { try { deps.log?.(`[window-cwd] ${m}`) } catch { } }
  const now = () => (deps.now ? Number(deps.now()) : Date.now())
  const timeoutMs = Math.max(1000, Number(deps.timeoutMs) || 6000)
  const spawnFn = deps.spawnImpl || spawn
  let cache = { at: 0, value: null }

  const runOnce = () => new Promise((resolve) => {
    const script = join(String(deps.pluginDir || '.'), 'tools', 'pet-window-cwd.ps1')
    if (!existsSync(script)) return resolve({ ok: false, error: 'no-script' })
    let out = ''
    let err = ''
    let done = false
    let ps
    const finish = (v) => { if (done) return; done = true; clearTimeout(killer); resolve(v) }
    const killer = setTimeout(() => { try { ps?.kill() } catch { } ; finish({ ok: false, error: 'timeout' }) }, timeoutMs)
    try {
      ps = spawnFn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true })
    } catch (e) { return finish({ ok: false, error: String(e?.message || e) }) }
    ps.stdout?.on?.('data', (c) => { out += c })
    ps.stderr?.on?.('data', (c) => { err += c })
    ps.on?.('error', (e) => finish({ ok: false, error: String(e?.message || e) }))
    ps.on?.('close', () => {
      const line = String(out || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop() || ''
      try {
        const j = JSON.parse(line)
        return finish({ ok: Boolean(j.ok), path: String(j.path || ''), source: String(j.source || ''), title: String(j.title || ''), proc: String(j.proc || ''), pid: Number(j.pid) || 0 })
      } catch {
        return finish({ ok: false, error: 'bad-json', raw: (out || err).slice(0, 200) })
      }
    })
  })

  /** 取当前窗口目录（15 秒缓存，避免连点任务重复 spawn）。 */
  const resolve = async (opt = {}) => {
    if (!opt.fresh && cache.value && now() - cache.at < CACHE_MS) return cache.value
    const v = await runOnce()
    cache = { at: now(), value: v }
    if (v.ok) log(`窗口目录：${v.path}（${v.source} / ${v.proc}）`)
    else log('没从窗口找到目录：' + (v.error || 'unknown'))
    return v
  }

  return { resolve, state: () => ({ ...cache }) }
}

export default createWindowCwd
