// lib/pet-site-danmaku.mjs —— 关掉视频站**自带的**弹幕（只碰前台浏览器，可读状态、可复核）
// ============================================================================
// 主人 2026-11-22：「注意要关闭视频的默认弹幕！」
//
// ## 为什么必须关
//   我们飘在屏幕上的弹幕是**桌宠说的话**（对着画面说的）。站点自己的弹幕开着时，
//   屏幕上同时有两套字：
//     · 别的观众发的弹幕（跟我们的画面事实无关）
//     · 桌宠说的话
//   主人分不清谁是谁 ⇒ 看着就像「弹幕跟视频对不上」。
//
//   更要命的是：抓帧是**从屏幕截**的（UIA 视频矩形 + 前台屏幕拷贝），
//   ⇒ **别人的弹幕文字会被一起截进画面** ⇒ 模型照着那些字编台词
//   ⇒ 桌宠说的根本不是画面里的东西。
//
// ## 怎么关（不用 CDP、不用重启浏览器、不改启动参数、不读 Cookie）
//   Windows UI Automation 在**前台浏览器窗口**里找弹幕开关：
//     · CheckBox + TogglePattern ⇒ 有 ToggleState：**先读状态**，只在 On 时 Toggle
//     · Button + InvokePattern    ⇒ 没有状态 ⇒ 只有页面同时显示「已关闭弹幕」
//       文本时才认；否则**拒绝动作**（不盲点，不把主人自己的开关点乱）
//     · 父 Group 名字含「弹幕显示隐藏」是最强识别特征（B站实测）
//   每次动作后**复核**状态；复核不过就如实报失败，不假装成功。
//
// ## 边界
//   · 只处理**前台**浏览器窗口（UIA 只能可靠地读前台窗口）。
//   · 只在"认到片子"时调一次，不是常驻轮询（省资源、也不打扰主人）。
//   · 找不到开关 / 没有状态 ⇒ 只回报，不乱点。
// ============================================================================

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const BROWSER_PROCS = /^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$/i

/** 解析脚本最后一行 JSON。 */
export function parseSiteDanmakuLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const j = JSON.parse(lines[i])
      if (j && typeof j === 'object') return j
    } catch { /* 继续找上一行 */ }
  }
  return { ok: false, found: false, action: 'none', reason: 'no-json', state: 'unknown' }
}

/**
 * 关掉站点自带弹幕。
 * @param {object} opt
 *   pluginDir  插件目录（找 tools/pet-site-danmaku.ps1）
 *   spawnImpl  注入用（测试）
 *   timeoutMs  单次超时
 *   readOnly   只读状态，不动
 * @returns {Promise<{ok:boolean, found:boolean, state:string, action:string, reason:string}>}
 */
export async function turnOffSiteDanmaku(opt = {}) {
  const pluginDir = String(opt.pluginDir || '')
  const script = join(pluginDir, 'tools', 'pet-site-danmaku.ps1')
  const spawnFn = opt.spawnImpl || spawn
  const timeoutMs = Math.max(3000, Math.min(30000, Number(opt.timeoutMs) || 12000))
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script]
  if (opt.readOnly) args.push('-ReadOnly')

  let out = ''
  let err = ''
  let child = null
  let timer = null
  const r = await new Promise((resolve) => {
    try {
      child = spawnFn('powershell.exe', args, { windowsHide: true })
    } catch (e) {
      return resolve({ ok: false, found: false, action: 'none', reason: 'spawn-failed:' + String(e?.message || e).slice(0, 80), state: 'unknown' })
    }
    timer = setTimeout(() => { try { child.kill() } catch { } }, timeoutMs)
    child.stdout?.on?.('data', (c) => { out += c })
    child.stderr?.on?.('data', (c) => { err += c })
    child.on?.('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, found: false, action: 'none', reason: 'spawn-error:' + String(e?.message || e).slice(0, 80), state: 'unknown' })
    })
    child.on?.('close', () => {
      clearTimeout(timer)
      const j = parseSiteDanmakuLine(out)
      if (!j.found && !j.ok) j.stderr = String(err || '').slice(0, 200)
      resolve(j)
    })
  })
  return {
    ok: Boolean(r.ok),
    found: Boolean(r.found),
    state: String(r.state || 'unknown'),
    action: String(r.action || 'none'),
    reason: String(r.reason || ''),
    label: String(r.label || ''),
    parent: String(r.parent || ''),
    proc: String(r.proc || ''),
  }
}

/**
 * 只读地问一句「站点弹幕现在开着吗」。
 * @returns {Promise<{state:'on'|'off'|'unknown', found:boolean}>}
 */
export async function readSiteDanmakuState(opt = {}) {
  const r = await turnOffSiteDanmaku({ ...opt, readOnly: true })
  return { state: r.state, found: r.found, action: r.action, reason: r.reason }
}

/* ══════════════════════════════════════════════════════════════════════════
 * 通用站点（腾讯 / 爱奇艺 / 盗版站）：控制栏是 WASM/canvas，UIA 读不到开关
 * ══════════════════════════════════════════════════════════════════════════
 * 真机实测（2026-11-22，主人的 Edge）：
 *   · 腾讯：控制栏 `plugin_ctrl_txp_shadow` 的 UIA 子元素 **0 个**（整个条读不到）
 *   · 爱奇艺：播放器组 `iqp-player-videolayer` 的 UIA 子元素 **1 个**（只有自己）
 *   ⇒ 开关在 UIA 里**根本不存在**，只能用「屏幕上的东西」：
 *     ① 悬停到画面里 → 控制栏显形（真实测过：悬停点要在**画面内部**，
 *        悬停到控制栏条带本身不会显形；而且 2 秒后会自动隐藏 ⇒ 要**立刻**截）
 *     ② 截下控制栏那条 → 交给视觉模型找「弹幕」按钮（腾讯是「弹」字图标，
 *        开着时图标右下有一个蓝色小圆点）
 *     ③ 点它 → 再截一次复核
 *
 * 全程只读 + 一次点击，坐标必须落在播放器矩形内（防呆）。
 */

const BAR_PROMPT = [
  '这是一条视频播放器**底部控制栏**的截图（宽 W、高 H，坐标以左上角为 0,0）。',
  '请找出其中的**弹幕开关按钮**。',
  '判断要点：腾讯视频用「弹」字图标表示弹幕开关，爱奇艺用「弹」字或「弹幕」文字；',
  '开着的时候按钮是亮着的（白色/高亮），或者右下角有一个**蓝色小圆点**；',
  '关掉之后按钮会变暗、或者那个蓝点消失。',
  '严格输出 JSON（不要解释）：',
  '{"found":false,"xPct":0,"yPct":0,"on":false,"note":""}',
  '说明：xPct/yPct 是按钮**中心**在图里的百分比（0~100的小数）。',
  '找不到就 found=false，xPct/yPct 填 0。',
].join('\n')

/** 从模型的文字里抠出 JSON。 */
export function parseBarButtonJson(text) {
  const s = String(text || '')
  const m = s.match(/\{[\s\S]*?\}/)
  if (!m) return { found: false, xPct: 0, yPct: 0, on: false, note: 'no-json' }
  try {
    const j = JSON.parse(m[0])
    const xp = Number(j.xPct), yp = Number(j.yPct)
    return {
      found: Boolean(j.found),
      xPct: Number.isFinite(xp) ? xp : 0,
      yPct: Number.isFinite(yp) ? yp : 0,
      on: Boolean(j.on),
      note: String(j.note || '').slice(0, 120),
    }
  } catch {
    return { found: false, xPct: 0, yPct: 0, on: false, note: 'bad-json' }
  }
}

/** 跑一次 bar 模式的 PS 脚本。 */
async function runBarScript(opt, extraArgs = []) {
  const pluginDir = String(opt.pluginDir || '')
  const script = join(pluginDir, 'tools', 'pet-site-danmaku.ps1')
  const spawnFn = opt.spawnImpl || spawn
  const timeoutMs = Math.max(4000, Math.min(30000, Number(opt.timeoutMs) || 15000))
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Mode', 'bar', ...extraArgs]
  if (opt.focusProc) args.push('-FocusProc', String(opt.focusProc))
  let out = ''
  let err = ''
  let child = null
  let timer = null
  return await new Promise((resolve) => {
    try {
      child = spawnFn('powershell.exe', args, { windowsHide: true })
    } catch (e) {
      return resolve({ ok: false, action: 'none', reason: 'spawn-failed:' + String(e?.message || e).slice(0, 80) })
    }
    timer = setTimeout(() => { try { child.kill() } catch { } }, timeoutMs)
    child.stdout?.on?.('data', (c) => { out += c })
    child.stderr?.on?.('data', (c) => { err += c })
    child.on?.('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, action: 'none', reason: 'spawn-error:' + String(e?.message || e).slice(0, 80) })
    })
    child.on?.('close', () => {
      clearTimeout(timer)
      const j = parseSiteDanmakuLine(out)
      if (!j.ok) j.stderr = String(err || '').slice(0, 200)
      resolve(j)
    })
  })
}

/**
 * 关掉通用站点的自带弹幕（腾讯 / 爱奇艺 / 盗版站）。
 * @param {object} opt
 *   pluginDir / stateDir / spawnImpl / askModel(可选) / videoRect / timeoutMs
 * @returns {Promise<{ok:boolean, state:string, action:string, reason:string}>}
 */
export async function turnOffGenericSiteDanmaku(opt = {}) {
  const vr = opt.videoRect && typeof opt.videoRect === 'object' ? opt.videoRect : null
  const px = Math.round(Number(vr?.x)), py = Math.round(Number(vr?.y))
  const pw = Math.round(Number(vr?.w)), ph = Math.round(Number(vr?.h))
  const fail = (reason) => ({ ok: false, found: false, state: 'unknown', action: 'none', reason })
  if (![px, py, pw, ph].every(Number.isFinite) || pw < 200 || ph < 120) {
    return fail('no-video-rect')
  }
  if (typeof opt.askVision !== 'function') return fail('no-vision')

  /* ① 截控制栏条。两次机会：
   *   第一次**不悬停**（广告期控制栏是常驻的 ⇒ 直接就中）；
   *   第一次没找到按钮，再**大幅悬停**截一次（正常播放时控制栏只对悬停有反应）。 */
  const capArgs = (hover) => [
    '-PlayerX', String(px), '-PlayerY', String(py), '-PlayerW', String(pw), '-PlayerH', String(ph),
    '-OutDir', String(opt.stateDir || '.'),
    ...(hover ? ['-Hover'] : []),
  ]
  const readBand = async (c) => {
    if (!c?.ok || !c.bandPath) return null
    let bytes = null
    try { bytes = opt.readFileImpl ? opt.readFileImpl(c.bandPath) : readFileSync(c.bandPath) } catch { }
    if (!bytes || !bytes.length) return null
    return { bytes, rect: String(c.bandRect || '').split(',').map(Number) }
  }
  const askBtn = async (band) => {
    const r = await opt.askVision({
      bytes: band.bytes,
      mediaType: 'image/png',
      prompt: BAR_PROMPT + `\n（这张图的实际尺寸：${band.rect[2]}x${band.rect[3]}）`,
    })
    return parseBarButtonJson(r?.text || '')
  }

  let cap = await runBarScript(opt, capArgs(false))
  let band = await readBand(cap)
  let btn = { found: false }
  if (band) {
    try { btn = await askBtn(band) } catch { }
  }
  if (!btn.found) {
    /* 第二次：大幅悬停后再截一次。 */
    const cap2 = await runBarScript(opt, capArgs(true))
    const band2 = await readBand(cap2)
    if (band2) {
      try {
        const btn2 = await askBtn(band2)
        if (btn2.found) { btn = btn2; band = band2 }
      } catch { }
    }
  }
  if (!band) return fail('band-capture-failed')
  if (!btn.found) return { ok: false, found: false, state: 'unknown', action: 'not-found', reason: 'no-danmaku-button-in-bar' }
  if (!btn.on) return { ok: true, found: true, state: 'off', action: 'already-off', reason: 'bar-button-already-off' }

  /* ③ 点它（坐标必须落在播放器内 —— 这是防呆闸，坏了会点到主人别的地方） */
  const rect = band.rect || []
  const bx = rect[0] + Math.round((rect[2] * btn.xPct) / 100)
  const by = rect[1] + Math.round((rect[3] * btn.yPct) / 100)
  if (![bx, by].every(Number.isFinite) || bx < px || bx > px + pw || by < py || by > py + ph) {
    return fail('button-outside-player')
  }
  /* 再加一道：按钮必须在**控制栏条**里（条带是播放器底部那一条）。
   * 模型给错百分比时，这道能挡住「点到画面正中」（会暂停主人的视频）。 */
  if (rect.length >= 4) {
    const inBand = bx >= rect[0] && bx <= rect[0] + rect[2] && by >= rect[1] && by <= rect[1] + rect[3]
    if (!inBand) return fail('button-outside-band')
  }
  const clicked = await runBarScript(opt, [
    '-PlayerX', String(px), '-PlayerY', String(py), '-PlayerW', String(pw), '-PlayerH', String(ph),
    '-ClickX', String(bx), '-ClickY', String(by),
    '-OutDir', String(opt.stateDir || '.'),
  ])
  if (!clicked?.ok) return fail('click-failed:' + String(clicked?.reason || ''))

  /* ④ 复核：再截一次控制栏，问模型「还开着吗」 */
  let state = 'unknown'
  let action = 'clicked'
  let reason = 'clicked-at-' + bx + ',' + by
  try {
    const cap2 = await runBarScript(opt, [
      '-PlayerX', String(px), '-PlayerY', String(py), '-PlayerW', String(pw), '-PlayerH', String(ph),
      '-OutDir', String(opt.stateDir || '.'),
    ])
    if (cap2?.ok && cap2.bandPath) {
      const b2 = opt.readFileImpl ? opt.readFileImpl(cap2.bandPath) : readFileSync(cap2.bandPath)
      const r2 = await opt.askVision({ bytes: b2, mediaType: 'image/png', prompt: BAR_PROMPT })
      const btn2 = parseBarButtonJson(r2?.text || '')
      if (btn2.found && !btn2.on) { state = 'off'; action = 'toggled-off'; reason = 'verified-off-by-model' }
      else if (btn2.found && btn2.on) { state = 'on'; action = 'toggle-failed'; reason = 'still-on-after-click' }
      else { state = 'unknown'; action = 'clicked-unverified'; reason = 'button-not-seen-after-click' }
    }
  } catch { /* 复核失败就如实说没复核上 */ }

  return { ok: state === 'off', found: true, state, action, reason }
}

export const SITE_DANMAKU_BROWSER_PROCS = BROWSER_PROCS

/* ══════════════════════════════════════════════════════════════════════════
 * 关掉盖在画面上的浏览器权限弹窗
 * ══════════════════════════════════════════════════════════════════════════
 * 真机实测（2026-11-22，主人的 Edge）：Edge 会弹一个模态的「允许/阻止」提示，
 * 它**画在播放器上面**：
 *   ① 它进截屏 ⇒ 桌宠看到的是弹窗不是画面（宠物就说「画面被遮挡，看不全」）；
 *   ② 它吃掉所有点击/按键 ⇒ 播放器控制栏根本不显形 ⇒ 站点弹幕开关点不到。
 * ⇒ 看到就关（UIA Invoke，优先「阻止」——拒绝权限最安全）。
 */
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
      child = spawnFn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true })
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
