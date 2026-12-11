// lib/pet-read-text.mjs —— 读取当前前台窗口的**可见文字**
// ============================================================================
// 主人 2026-11-05 的问题：
//   「看视频/看网页时像读不懂文字」「看小说完全没办法」。
//
// 这里不猜、不让视觉模型读小字：
//   · 先走 Windows UI Automation 的 TextPattern（浏览器/阅读器/文档的原生文字）
//   · 拿不到再走本地 Windows OCR（只截当前前台窗口，不截整屏）
//   · 不落盘、不联网；图片临时文件用完立即删
//
// 这个模块只是**调度和 JSON 解析**，真正的读屏在 tools/pet-read-text.ps1。
// 权限仍由 petVisionOn / petVisionScenes 那两道闸控制，调用方负责检查。
// ============================================================================

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** 纯函数：从脚本输出里取最后一行 JSON。 */
export function parseReadOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const j = JSON.parse(lines[i])
      if (j && typeof j === 'object') return j
    } catch { /* 继续往前找 */ }
  }
  return null
}

/** 纯函数：把脚本输出规整成稳定结构（不编内容）。 */
export function normalizeReadResult(raw, fallback = {}) {
  const j = raw && typeof raw === 'object' ? raw : {}
  const text = String(j.text || '').replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim()
  return {
    ok: Boolean(j.ok),
    text: text.slice(0, 12000),
    chars: text.length,
    truncated: Boolean(j.truncated),
    source: String(j.source || '').slice(0, 20),
    proc: String(j.proc || fallback.proc || '').slice(0, 80),
    title: String(j.title || fallback.title || '').slice(0, 200),
    reason: String(j.reason || j.error || '').slice(0, 200),
  }
}

/**
 * @param {object} deps
 *   pluginDir  插件目录（找 tools/pet-read-text.ps1）
 *   log
 *   spawnImpl  测试注入
 */
export function createTextReader(deps = {}) {
  const log = (m) => { try { deps.log?.(`[read-text] ${m}`) } catch { } }
  const script = join(deps.pluginDir || '.', 'tools', 'pet-read-text.ps1')

  const readText = (opts = {}) => new Promise((resolve) => {
    if (!existsSync(script)) {
      resolve(normalizeReadResult({ ok: false, reason: 'script-missing' }, opts))
      return
    }
    const maxChars = Math.max(500, Math.min(12000, Number(opts.maxChars) || 4000))
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-MaxChars', String(maxChars)]
    if (opts.proc) args.push('-Proc', String(opts.proc).slice(0, 80))
    const spawnFn = deps.spawnImpl || spawn
    let out = ''
    let err = ''
    let ps
    try {
      ps = spawnFn('powershell', args, { windowsHide: true })
    } catch (e) {
      resolve(normalizeReadResult({ ok: false, reason: 'spawn-failed: ' + String(e?.message || e) }, opts))
      return
    }
    const killer = setTimeout(() => { try { ps.kill() } catch { } }, 20000)
    ps.stdout?.on?.('data', (c) => { out += c })
    ps.stderr?.on?.('data', (c) => { err += c })
    ps.on?.('error', (e) => {
      clearTimeout(killer)
      resolve(normalizeReadResult({ ok: false, reason: 'process-error: ' + String(e?.message || e) }, opts))
    })
    ps.on?.('close', () => {
      clearTimeout(killer)
      const j = parseReadOutput(out)
      if (!j) {
        resolve(normalizeReadResult({ ok: false, reason: (err || out || 'no-json').slice(0, 160) }, opts))
        return
      }
      const r = normalizeReadResult(j, opts)
      if (!r.ok) log('读取失败：' + (r.reason || 'unknown'))
      else log(`读到 ${r.chars} 字（${r.source || '?'}，${r.proc || '?'}）`)
      resolve(r)
    })
  })

  return { readText, script }
}
