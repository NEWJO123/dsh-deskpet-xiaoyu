// lib/pet-browser-url.mjs —— 只读当前浏览器地址栏（Windows UI Automation）
// ============================================================================
// 为什么需要它：
//   浏览器标签页标题只有「视频标题_哔哩哔哩_bilibili」，没有 BV 号；
//   B站关键词搜索接口在本机被 anti-bot 拦截（412）。读地址栏拿到完整 URL，
//   才能自动认出用户随便点开的视频，不需要用户再贴一遍网址。
//
// 边界：
//   · 只读：不点击、不注入、不改页面；
//   · 只跑 Windows PowerShell 5 的一个短脚本，超时就杀；
//   · 拿不到就返回 {ok:false}，不猜、不降级成假 URL。
// ============================================================================

import { spawn } from 'node:child_process'
import { join } from 'node:path'

const DEFAULT_TIMEOUT_MS = 4500

/** 从脚本 stdout 里取最后一行 JSON（容忍 PowerShell 多余输出） */
export function parseBrowserUrlOutput(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const j = JSON.parse(lines[i])
      if (j && j.ok === true && /^https?:\/\//i.test(String(j.url || ''))) {
        return {
          ok: true,
          url: String(j.url),
          title: String(j.title || ''),
          proc: String(j.proc || ''),
          edit: String(j.edit || ''),
        }
      }
      if (j && j.ok === false) return { ok: false, error: String(j.error || '读取失败') }
    } catch { /* 继续找 */ }
  }
  return { ok: false, error: '没有读到地址栏' }
}

/**
 * @param {object} deps { pluginDir, timeoutMs, spawnImpl, script }
 * @returns {function({allowBackground?:boolean}): Promise<object>}
 */
export function createBrowserUrlReader(deps = {}) {
  const script = String(deps.script || join(deps.pluginDir || '.', 'tools', 'pet-browser-url.ps1'))
  const timeoutMs = Math.max(1000, Math.min(15000, Number(deps.timeoutMs) || DEFAULT_TIMEOUT_MS))
  const spawnFn = deps.spawnImpl || spawn
  return (opt = {}) => new Promise((resolve) => {
    let child = null
    let out = ''
    let err = ''
    let done = false
    const finish = (r) => {
      if (done) return
      done = true
      try { child?.kill() } catch { }
      resolve(r)
    }
    try {
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script]
      if (opt && opt.allowBackground) args.push('-AllowBackground')
      child = spawnFn('powershell', args, { windowsHide: true })
    } catch (e) {
      finish({ ok: false, error: '起不来 PowerShell：' + String(e?.message || e) })
      return
    }
    const timer = setTimeout(() => finish({ ok: false, error: '读地址栏超时' }), timeoutMs)
    child.stdout?.on?.('data', (c) => { if (out.length < 200_000) out += String(c) })
    child.stderr?.on?.('data', (c) => { if (err.length < 20_000) err += String(c) })
    child.on?.('error', (e) => { clearTimeout(timer); finish({ ok: false, error: String(e?.message || e) }) })
    child.on?.('close', () => { clearTimeout(timer); finish(parseBrowserUrlOutput(out)) })
  })
}
