// lib/pet-browser-dialog.mjs —— 关掉盖在视频画面上的浏览器权限弹窗
// ============================================================================
// 真机实测（2026-11-22，主人的 Edge）：Edge 会弹一个模态的「允许/阻止」提示，
// 它**画在播放器上面**：
//   ① 它进截屏 ⇒ 桌宠看到的是弹窗不是画面（宠物就说「画面被遮挡，看不全」）；
//   ② 它吃掉所有点击/按键 ⇒ 播放器控制栏根本不显形。
// ⇒ 看到就关（UIA Invoke，优先「阻止」——拒绝权限最安全）。
// ============================================================================

import { spawn } from 'node:child_process'
import { join } from 'node:path'

/** 解析脚本最后一行 JSON。 */
export function parseDismissLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const j = JSON.parse(lines[i])
      if (j && typeof j === 'object') return j
    } catch { /* 继续找上一行 */ }
  }
  return { ok: false, found: false, action: 'none', reason: 'no-json' }
}

/**
 * 关掉浏览器里盖在画面上的权限弹窗。
 * @param {object} opt  pluginDir / spawnImpl / timeoutMs
 * @returns {Promise<{ok:boolean, found:boolean, action:string, reason:string, name:string}>}
 */
export async function runDismissDialog(opt = {}) {
  const pluginDir = String(opt.pluginDir || '')
  const script = join(pluginDir, 'tools', 'pet-dismiss-dialog.ps1')
  const spawnFn = opt.spawnImpl || spawn
  const timeoutMs = Math.max(3000, Math.min(20000, Number(opt.timeoutMs) || 10000))
  const vr = opt.videoRect && typeof opt.videoRect === 'object' ? opt.videoRect : null
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script]
  /* 🔴🔴 2026-11-22：必须把**播放器矩形**传进去 ——
   *   否则脚本会按名字匹配到 Edge **窗口自己的关闭按钮**（name='关闭'，
   *   class=EdgeWindowsCaptionButton）⇒ 一 Invoke 就把主人的浏览器关了
   *   （实测真的发生了）。限定在播放器矩形内就碰不到它。 */
  if (vr) {
    args.push('-PlayerX', String(Math.round(Number(vr.x) || 0)))
    args.push('-PlayerY', String(Math.round(Number(vr.y) || 0)))
    args.push('-PlayerW', String(Math.round(Number(vr.w) || 0)))
    args.push('-PlayerH', String(Math.round(Number(vr.h) || 0)))
  }
  let out = ''
  let err = ''
  let child = null
  let timer = null
  return await new Promise((resolve) => {
    try {
      child = spawnFn('powershell.exe', args, { windowsHide: true })
    } catch (e) {
      return resolve({ ok: false, found: false, action: 'none', reason: 'spawn-failed:' + String(e?.message || e).slice(0, 80) })
    }
    timer = setTimeout(() => { try { child.kill() } catch { } }, timeoutMs)
    child.stdout?.on?.('data', (c) => { out += c })
    child.stderr?.on?.('data', (c) => { err += c })
    child.on?.('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, found: false, action: 'none', reason: 'spawn-error:' + String(e?.message || e).slice(0, 80) })
    })
    child.on?.('close', () => {
      clearTimeout(timer)
      const j = parseDismissLine(out)
      if (!j.ok && !j.found) j.stderr = String(err || '').slice(0, 200)
      resolve({
        ok: Boolean(j.ok),
        found: Boolean(j.found),
        action: String(j.action || 'none'),
        reason: String(j.reason || ''),
        name: String(j.name || ''),
      })
    })
  })
}
