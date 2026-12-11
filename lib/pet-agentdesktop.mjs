// lib/pet-agentdesktop.mjs —— agent-desktop 生命周期 + 任务机工具适配
// ============================================================================
// 2026-11-09 主人决定：windows-mcp 直接不用了（219MB / 161MB 内存 / 物理输入卡 Alt）。
// 换成 vercel-labs/agent-desktop 1.2.0（Rust 单文件，Accessibility Tree + 光标 overlay）。
//
// 本文件干三件事：
//   ① 管理 agent-desktop 进程：session start → mcp over stdio
//      ⚠️ 2026-11-09 整改：**不传 --cursor，也不传 --multi-agent**。
//         · `--cursor` = 开光标 overlay（会画出第二只鱼，且每个动作 +355ms）
//         · `--multi-agent` 强制要求 `--cursor`（实测报 "required arguments were not provided: --cursor"）
//         「操作可视化」由 whale 层负责：游到目标 → 到位 → 才真操作。
//   ② 把 pet-task 的 11 个工具名翻译成 agent-desktop 的 desktop_* 命令
//   ③ Snapshot 渲染成和 windows-mcp 同形的文本 —— pet-verify / 规划器提示词都不用改
//
// 重要事实（均在本机实测）：
//   · agent-desktop mcp 进程约 11.4MB，list-windows ~71ms，snapshot ~0.7s
//   · press 批量 20 键 ~161ms（8ms/键）；mouse-click 批量 20 次 ~681ms（34ms/次）
//   · 严格 headless 下 Notepad 的 type 会被拒，但 set-value 能成功；--headed type 也能成
//   · AGENT_DESKTOP_HOME 不能放 %TEMP%（DACL 会报 untrusted principal），默认 ~/.agent-desktop
// ============================================================================
import { spawn, execFile } from 'node:child_process'
import { existsSync, mkdirSync, copyFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export class AgentDesktopError extends Error {
  constructor(message, { code = '', raw = null } = {}) {
    super(String(message || 'agent-desktop 调用失败'))
    this.name = 'AgentDesktopError'
    this.code = code
    this.raw = raw
  }
}

/** 找内置 exe：优先配置 → 插件 tools/agent-desktop → 开发机 node_modules → PATH */
export function resolveAgentDesktopExe({ pluginDir = '', explicit = '' } = {}) {
  const cands = []
  if (explicit) cands.push(String(explicit))
  if (pluginDir) cands.push(join(pluginDir, 'tools', 'agent-desktop', 'agent-desktop-win32-x64.exe'))
  if (pluginDir) cands.push(join(pluginDir, 'node_modules', 'agent-desktop', 'bin', 'agent-desktop-win32-x64.exe'))
  cands.push('agent-desktop')
  for (const c of cands) {
    try {
      if (c === 'agent-desktop' || existsSync(c)) return c
    } catch { /* 下一个 */ }
  }
  return cands[cands.length - 1]
}

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))

function parseJsonLoose(text) {
  const s = String(text || '').trim()
  if (!s) return null
  try { return JSON.parse(s) } catch { }
  const a = s.indexOf('{'); const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)) } catch { } }
  return null
}

function escapeText(s, max = 80) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/"/g, "'").slice(0, max)
}

function roundNum(n, d = 0) {
  const v = Number(n)
  if (!Number.isFinite(v)) return 0
  const p = 10 ** d
  return Math.round(v * p) / p
}

function nodeBounds(n) {
  const b = n && n.bounds
  if (!b) return null
  const x = Number(b.x), y = Number(b.y), w = Number(b.width), h = Number(b.height)
  if (![x, y, w, h].every(Number.isFinite)) return null
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 }
}

function flattenTree(root, out = [], depth = 0) {
  if (!root || typeof root !== 'object') return out
  const n = { ...root, _depth: depth }
  out.push(n)
  const kids = Array.isArray(root.children) ? root.children : []
  for (const k of kids) flattenTree(k, out, depth + 1)
  return out
}

function kindOfRole(role) {
  return String(role || 'element')
}

/**
 * @param {object} opts
 *   pluginDir, exePath, home, log, say
 *
 * ⚠️ 2026-11-09 整改：**不启用 agent-desktop 的 cursor-overlay**。
 *   主人只有一只小小鱼，「操作可视化」的职责已经由 whale 层承担
 *   （goto 游到目标 → waitWhaleArrive 到位 → 才真操作）。
 *   再加一个光标 = 屏幕上两只鱼 + 每个动作 +355ms，纯负收益。
 */
export function createAgentDesktopService(opts = {}) {
  const {
    pluginDir = '',
    exePath = '',
    home = '',
    log = () => { },
    say = () => { },
    agentId = 'xiaoyu',
    startTimeoutMs = 12000,
    callTimeoutMs = 20000,
  } = opts

  const sourceExe = resolveAgentDesktopExe({ pluginDir, explicit: exePath })
  /* 🔴 2026-11-09 真机踩坑：agent-desktop 从 D:\ 仓库目录运行 `session start` 会 Access Denied，
   *   从 C:\Users\<user>\AppData\Local 下运行就正常（它会在 exe 同目录/用户目录建私有文件，
   *   D: 的 Authenticated Users/Users ACL 被它判成不可信）。⇒ 把 bundled exe 复制到
   *   %LOCALAPPDATA%\dsh-deskpet-xiaoyu\agent-desktop\ 再运行；仓库里只保存源文件。 */
  const localBase = process.env.LOCALAPPDATA || join(homedir() || '.', 'AppData', 'Local')
  const cacheDir = join(localBase, 'dsh-deskpet-xiaoyu', 'agent-desktop')
  const exe = join(cacheDir, 'agent-desktop.exe')
  const stateRoot = String(home || '').trim() || join(cacheDir, 'state')
  const ensureExe = () => {
    try {
      mkdirSync(cacheDir, { recursive: true })
      let need = true
      try { need = !existsSync(exe) || statSync(exe).size !== statSync(sourceExe).size } catch { need = true }
      if (need) copyFileSync(sourceExe, exe)
    } catch (e) {
      throw new AgentDesktopError(`agent-desktop 复制到用户目录失败：${String(e?.message || e)}`)
    }
    return exe
  }
  const st = {
    phase: 'down',          // down | starting | ready
    pid: 0,
    sessionId: '',
    lastError: '',
    startedAt: 0,
    restarts: 0,
    lastCallAt: 0,
  }
  let child = null
  let buf = ''
  let nextId = 1
  let pending = new Map()
  let startPromise = null
  let closing = false
  let lastNodes = []
  let lastWindows = []
  let lastSnapshotAt = 0
  let lastTargetWindowId = ''

  const state = () => ({ ...st, exe, sourceExe, home: stateRoot })

  const cliEnv = () => ({ ...process.env, AGENT_DESKTOP_HOME: stateRoot })

  function runCli(args, { timeout = 30000, allowFail = true } = {}) {
    return new Promise((resolve, reject) => {
      let real = ''
      try {
        real = ensureExe()
        mkdirSync(stateRoot, { recursive: true })
      } catch (e) {
        return reject(e)
      }
      const p = execFile(real, args, {
        windowsHide: true,
        timeout,
        env: cliEnv(),
        maxBuffer: 8 * 1024 * 1024,
      }, (err, stdout, stderr) => {
        const text = String(stdout || '')
        const j = parseJsonLoose(text)
        if (err && !j) {
          const msg = String(stderr || err.message || '').trim().slice(0, 240)
          if (allowFail) return resolve({ ok: false, err: msg, stdout: text, stderr: String(stderr || '') })
          return reject(new AgentDesktopError(msg || 'agent-desktop 启动失败'))
        }
        if (j && j.ok === false) {
          const e = j.error || {}
          const msg = [e.code, e.message].filter(Boolean).join(': ') || 'agent-desktop 返回失败'
          if (allowFail) return resolve({ ok: false, err: msg, json: j, stdout: text, stderr: String(stderr || '') })
          return reject(new AgentDesktopError(msg, { code: String(e.code || ''), raw: j }))
        }
        resolve({ ok: true, json: j, stdout: text, stderr: String(stderr || '') })
      })
      /* execFile 已带 timeout；这里只兜底极端不回调 */
      void p
    })
  }

  async function ensureSession() {
    if (st.sessionId) return st.sessionId
    try { mkdirSync(stateRoot, { recursive: true }) } catch { }
    const r = await runCli(['session', 'start'], { timeout: 15000, allowFail: false })
    const sid = r.json && r.json.data && r.json.data.session_id
    if (!sid) throw new AgentDesktopError('agent-desktop 没返回 session_id')
    st.sessionId = String(sid)
    log(`[agent-desktop] session ${st.sessionId}`)
    return st.sessionId
  }

  function handleMessage(msg) {
    if (!msg || msg.id == null) return
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.error) return p.reject(new AgentDesktopError(msg.error.message || JSON.stringify(msg.error), { code: String(msg.error.code || ''), raw: msg }))
    p.resolve(msg.result)
  }

  function onStdout(d) {
    buf += String(d)
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      const j = parseJsonLoose(line)
      if (j) handleMessage(j)
    }
  }

  function onExit(code, signal) {
    const wasReady = st.phase === 'ready'
    st.phase = 'down'
    st.pid = 0
    for (const [, p] of pending) {
      clearTimeout(p.timer)
      p.reject(new AgentDesktopError(`agent-desktop 进程退出（${code ?? signal ?? '?'}）`))
    }
    pending = new Map()
    if (!closing && wasReady && st.restarts < 2) {
      st.restarts++
      log(`[agent-desktop] mcp 掉线，第 ${st.restarts} 次重启`)
      setTimeout(() => { ensureStarted('restart').catch((e) => log(`[agent-desktop] 重启失败：${e?.message || e}`)) }, 300)
    }
  }

  function sendRpc(method, params, timeoutMs = callTimeoutMs) {
    if (!child || !child.stdin || child.killed) return Promise.reject(new AgentDesktopError('agent-desktop mcp 没在跑'))
    const id = nextId++
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new AgentDesktopError(`agent-desktop ${method} 超时（${timeoutMs}ms）`))
      }, Math.max(1000, timeoutMs))
      pending.set(id, { resolve, reject, timer })
      try { child.stdin.write(body + '\n') } catch (e) {
        clearTimeout(timer); pending.delete(id); reject(new AgentDesktopError(String(e?.message || e)))
      }
    })
  }

  async function startInternal() {
    if (closing) throw new AgentDesktopError('插件正在关闭')
    st.phase = 'starting'
    st.lastError = ''
    try {
      await ensureSession()
      const args = ['mcp', '--session', st.sessionId, '--agent-id', agentId]
      child = spawn(ensureExe(), args, {
        windowsHide: true,
        env: cliEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      st.pid = child.pid || 0
      buf = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', onStdout)
      child.stderr.on('data', (d) => {
        const s = String(d || '').trim()
        if (s && /error|fail|panic/i.test(s)) log(`[agent-desktop] stderr: ${s.slice(0, 200)}`)
      })
      child.on('error', (e) => {
        st.lastError = String(e?.message || e)
        log(`[agent-desktop] spawn 错误：${st.lastError}`)
      })
      child.on('exit', onExit)

      const init = await sendRpc('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'deskpet-xiaoyu', version: '0.1.0' },
      }, startTimeoutMs)
      if (!init || !init.serverInfo) throw new AgentDesktopError('agent-desktop initialize 没有返回 serverInfo')
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
      } catch { }
      st.phase = 'ready'
      st.startedAt = Date.now()
      log(`[agent-desktop] ready pid=${st.pid} session=${st.sessionId}`)
      return { ok: true }
    } catch (e) {
      st.phase = 'down'
      st.lastError = String(e?.message || e)
      try { if (child) child.kill() } catch { }
      child = null
      throw e
    }
  }

  async function ensureStarted() {
    if (st.phase === 'ready' && child && !child.killed) return { ok: true }
    if (startPromise) return startPromise
    startPromise = startInternal().finally(() => { startPromise = null })
    return startPromise
  }

  async function raw(name, args = {}, { timeoutMs = callTimeoutMs } = {}) {
    await ensureStarted()
    const result = await sendRpc('tools/call', { name, arguments: args || {} }, timeoutMs)
    const content = Array.isArray(result && result.content) ? result.content : []
    const text = content.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')).join('\n').trim()
    const images = content.filter((b) => b && b.type === 'image').map((b) => ({
      type: 'image',
      data: String(b.data || ''),
      mimeType: String(b.mimeType || b.mime_type || 'image/png'),
    }))
    const sc = result && result.structuredContent
    const data = sc && typeof sc === 'object' && Object.prototype.hasOwnProperty.call(sc, 'data') ? sc.data : null
    if (result && result.isError) {
      let msg = text || 'agent-desktop 工具失败'
      let code = ''
      try { const j = JSON.parse(text); if (j && j.error) { msg = j.error.message || msg; code = j.error.code || '' } } catch { }
      throw new AgentDesktopError(msg, { code, raw: result })
    }
    st.lastCallAt = Date.now()
    return { text, images, data, raw: result }
  }

  /* ── Snapshot 渲染：和 windows-mcp 同形，pet-verify 不用改 ── */
  function renderSnapshot(tree, windows, focused) {
    const lines = []
    lines.push('    Cursor Position: (0, 0)')
    lines.push('    Visible Displays: 0 (0,0,0,0)')
    lines.push('')
    const row = (name, depth, status, w, h, handle) =>
      `${escapeText(name, 120)}  ${depth}  ${status}  ${roundNum(w)}  ${roundNum(h)}  ${handle}`
    lines.push('    Focused Window:')
    lines.push('    Name                                                                     Depth  Status       Width    Height    Handle')
    lines.push('---------------------------------------------------------------------  -------  ---------  -------  --------  --------')
    if (focused) lines.push(row(focused.title || focused.app_name, 1, focused.minimized ? 'Minimized' : 'Normal', focused.bounds?.width || 0, focused.bounds?.height || 0, String(focused.id || '').replace(/\D/g, '') || 0))
    lines.push('')
    lines.push('    Opened Windows:')
    lines.push('    Name                                  Depth  Status       Width    Height    Handle')
    lines.push('----------------------------------  -------  ---------  -------  --------  --------')
    for (const w of windows || []) {
      lines.push(row(w.title || w.app_name || '', 1, w.minimized ? 'Minimized' : 'Normal', w.bounds?.width || 0, w.bounds?.height || 0, String(w.id || '').replace(/\D/g, '') || 0))
    }
    lines.push('')
    lines.push('    UI Tree:')
    lines.push('    desktop')
    if (tree) {
      lines.push(`    ├── window "${escapeText(tree.name || focused?.title || '', 60)}"`)
      /* 扁平化：只给「真的能操作」的元素，每行带坐标和 ref。
       * DSH/Edge 这类窗口的完整树能到 400+ 节点、70k 字；模型要的是可点元素，
       * 不是所有容器。保留 press/click/setvalue/setfocus/select/toggle/expand 等，
       * 跳过只能 scrollto 的容器。 */
      const all = flattenTree(tree)
      const fb = focused?.bounds || null
      const inView = (n) => {
        if (!fb) return true
        const b = nodeBounds(n)
        if (!b) return false
        const mx = Math.max(40, Number(fb.width) * 0.05)
        const my = Math.max(40, Number(fb.height) * 0.05)
        return b.x >= Number(fb.x) - mx && b.x <= Number(fb.x) + Number(fb.width) + mx
          && b.y >= Number(fb.y) - my && b.y <= Number(fb.y) + Number(fb.height) + my
      }
      const actionable = all.filter((n) => {
        if (!n || !n.ref_id || !inView(n)) return false
        const acts = Array.isArray(n.available_actions) ? n.available_actions : []
        return acts.some((a) => /^(press|click|setfocus|setvalue|select|toggle|expand|collapse|check|uncheck|clear)$/i.test(String(a)))
      })
      /* 去重：同一 ref 只留一行；按深度 + 位置排序，最多 140 行 */
      const seen = new Set()
      const uniq = []
      for (const n of actionable) {
        const key = String(n.ref_id)
        if (seen.has(key)) continue
        seen.add(key)
        uniq.push(n)
      }
      uniq.sort((a, b) => (a._depth || 0) - (b._depth || 0) || (nodeBounds(a)?.y || 0) - (nodeBounds(b)?.y || 0) || (nodeBounds(a)?.x || 0) - (nodeBounds(b)?.x || 0))
      const list = uniq.slice(0, 140)
      for (const c of list) {
        const b = nodeBounds(c)
        const role = kindOfRole(c.role)
        const name = escapeText(c.name, 40)
        const action = Array.isArray(c.available_actions) && c.available_actions.length ? `  [action: ${String(c.available_actions[0]).toLowerCase()}]` : ''
        const focusedMark = (Array.isArray(c.states) && c.states.includes('focused')) ? '  [focused]' : ''
        const val = (c.value != null && String(c.value) !== '') ? `  [value: "${escapeText(c.value, 60)}"]` : ''
        const ref = c.ref_id ? `  [ref:${c.ref_id}]` : ''
        const pos = b ? `(${roundNum(b.x)},${roundNum(b.y)})` : '(0,0)'
        lines.push(`    ├── ${pos} ${role} "${name}"${action}${focusedMark}${val}${ref}`)
      }
      if (uniq.length > list.length) lines.push(`    ├── ……还有 ${uniq.length - list.length} 个可操作元素未列出（先用上面这些，不够再缩小范围）`)
    }
    return lines.join('\n')
  }

  async function snapshot() {
    let wins = []
    try {
      const wr = await raw('desktop_list_windows', {}, { timeoutMs: 8000 })
      wins = Array.isArray(wr.data) ? wr.data : []
    } catch { /* 没有窗口清单也能 snapshot */ }
    /* 有时候 Windows 会把焦点放到桌宠/无焦点窗口上，agent-desktop 的 is_focused 全是 false。
     * 先认刚启动/切换的目标窗口（lastTargetWindowId），再退而求其次选可见窗口。 */
    const focused = wins.find((w) => w && String(w.id) === lastTargetWindowId)
      || wins.find((w) => w && w.is_focused)
      || wins.find((w) => w && w.visible && !/deskpet/i.test(String(w.app_name || '')))
      || wins[0] || null
    const args = { interactive_only: true, include_bounds: true, max_depth: 8, compact: true }
    if (focused && focused.id) args.window_id = focused.id
    else if (focused && focused.app_name) args.app = focused.app_name
    const r = await raw('desktop_snapshot', args, { timeoutMs: 20000 })
    const data = r.data || {}
    const tree = data.tree || null
    lastWindows = wins
    lastNodes = tree ? flattenTree(tree) : []
    lastSnapshotAt = Date.now()
    return { text: renderSnapshot(tree, wins, focused), images: [], data, nodes: lastNodes, windows: wins, focused }
  }

  function findNodeAt(loc) {
    const x = Number(loc?.[0]), y = Number(loc?.[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    let best = null, bestScore = Infinity
    for (const n of lastNodes) {
      if (!n || !n.ref_id) continue
      const b = nodeBounds(n)
      if (!b || b.w <= 0 || b.h <= 0) continue
      const inside = x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h
      const dist = Math.hypot(x - b.cx, y - b.cy)
      /* 元素面积越小越优先（避免点到大容器）；必须能操作或可聚焦 */
      const acts = Array.isArray(n.available_actions) ? n.available_actions : []
      const actionable = acts.some((a) => /press|click|setfocus|setvalue|select|toggle|expand|collapse/i.test(String(a)))
      if (!actionable && !inside) continue
      const score = (inside ? 0 : 10000) + dist + b.w * b.h * 0.00001
      if (score < bestScore) { bestScore = score; best = n }
    }
    if (best) return best
    /* 放宽：取离坐标最近、带 ref 的元素（半径 60px） */
    let near = null, nd = 60
    for (const n of lastNodes) {
      if (!n?.ref_id) continue
      const b = nodeBounds(n)
      if (!b) continue
      const d = Math.hypot(x - b.cx, y - b.cy)
      if (d < nd) { nd = d; near = n }
    }
    return near
  }

  async function mouseClick(x, y, clicks = 1) {
    /* Canvas/游戏/自绘 UI 只能物理点；agent-desktop 的 headless 模式明确禁止 mouse-click，
     * 所以这里走 CLI `--headed`（会移动真实鼠标，属于主人已发起任务的显式兜底）。 */
    const n = Math.max(1, Number(clicks) || 1)
    const r = await runCli(['--session', st.sessionId, '--agent-id', agentId, '--headed', 'mouse-click', '--xy', `${roundNum(x)},${roundNum(y)}`, '--count', String(n)], { timeout: 20000, allowFail: true })
    if (!r.ok) throw new AgentDesktopError(r.err || 'mouse-click 失败')
    return { text: '', images: [], data: null, raw: r.json }
  }

  async function click(args = {}) {
    const loc = Array.isArray(args.loc) ? args.loc : null
    if (!loc) throw new AgentDesktopError('Click 必须给 loc:[x,y]')
    const clicks = Math.max(1, Number(args.clicks) || 1)
    const n = findNodeAt(loc)
    if (n && n.ref_id) {
      try {
        const r = await raw('desktop_click', { ref_id: n.ref_id }, { timeoutMs: 15000 })
        if (clicks === 2) { try { await raw('desktop_click', { ref_id: n.ref_id }, { timeoutMs: 15000 }) } catch { } }
        return r
      } catch (e) {
        log(`[agent-desktop] click ref=${n.ref_id} 失败：${String(e?.message || e).slice(0, 180)}`)
        const acts = Array.isArray(n.available_actions) ? n.available_actions : []
        if (acts.some((a) => /setfocus/i.test(String(a)))) {
          try {
            const f = await raw('desktop_focus', { ref_id: n.ref_id }, { timeoutMs: 8000 })
            return { ...f, text: (f.text || '') + '\n（元素不支持 Press，已改为聚焦）' }
          } catch { }
        }
      }
    }
    /* 没有 UIA 元素（Canvas/游戏/自绘 UI）→ 物理点击兜底 */
    return mouseClick(loc[0], loc[1], clicks)
  }

  async function type(args = {}) {
    const loc = Array.isArray(args.loc) ? args.loc : null
    const n = loc ? findNodeAt(loc) : null
    const text = String(args.text ?? '')
    if (!n || !n.ref_id) throw new AgentDesktopError('Type 找不到目标输入框（请先 Snapshot，loc 要落在输入框内）')
    if (args.clear) {
      try { await raw('desktop_clear', { ref_id: n.ref_id }, { timeoutMs: 8000 }) } catch { }
    }
    try {
      return await raw('desktop_type', { ref_id: n.ref_id, text }, { timeoutMs: 20000 })
    } catch (e1) {
      try {
        return await raw('desktop_set_value', { ref_id: n.ref_id, value: text }, { timeoutMs: 10000 })
      } catch (e2) {
        /* 经典控件（如 Notepad Edit）没有 Text pattern：用 headed CLI 真键入 */
        const r = await runCli(['--session', st.sessionId, '--agent-id', agentId, '--headed', 'type', n.ref_id, text], { timeout: 30000, allowFail: true })
        if (r.ok) return { text: '', images: [], data: null, raw: r.json }
        throw new AgentDesktopError(`输入失败：type=${String(e1?.message || e1).slice(0, 80)}；set-value=${String(e2?.message || e2).slice(0, 80)}`)
      }
    }
  }

  async function scroll(args = {}) {
    const loc = Array.isArray(args.loc) ? args.loc : null
    const n = loc ? findNodeAt(loc) : null
    const direction = String(args.direction || 'down')
    const amount = Math.max(1, Number(args.amount) || 3)
    if (n && n.ref_id) {
      try { return await raw('desktop_scroll', { ref_id: n.ref_id, direction, amount }, { timeoutMs: 15000 }) } catch { }
    }
    if (loc) {
      try {
        const dy = /down/i.test(direction) ? -Math.abs(amount) * 3 : Math.abs(amount) * 3
        const dx = /right/i.test(direction) ? Math.abs(amount) * 3 : /left/i.test(direction) ? -Math.abs(amount) * 3 : 0
        const r = await runCli(['--session', st.sessionId, '--agent-id', agentId, '--headed', 'mouse-wheel', '--x', String(roundNum(loc[0])), '--y', String(roundNum(loc[1])), '--dx', String(dx), '--dy', String(dy)], { timeout: 15000, allowFail: true })
        if (!r.ok) throw new AgentDesktopError(r.err || 'mouse-wheel 失败')
        return { text: '', images: [], data: null, raw: r.json }
      } catch { }
    }
    throw new AgentDesktopError('Scroll 失败：没有可滚动元素，也没有有效坐标')
  }

  async function idleMs() {
    const code = 'Add-Type -AssemblyName System.Windows.Forms; [int][System.Windows.Forms.SystemInformation]::IdleTime.TotalMilliseconds'
    return new Promise((resolve) => {
      try {
        const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
        let out = ''
        p.stdout.on('data', (d) => { out += String(d) })
        p.on('error', () => resolve(999999))
        p.on('close', () => { const n = Number(String(out).trim()); resolve(Number.isFinite(n) ? n : 999999) })
      } catch { resolve(999999) }
    })
  }

  async function waitUserIdle(minMs = 800, maxWaitMs = 5000) {
    const t0 = Date.now()
    for (;;) {
      const ms = await idleMs()
      if (ms >= minMs) return true
      if (Date.now() - t0 >= maxWaitMs) return false
      await sleep(250)
    }
  }

  async function shortcut(args = {}) {
    const combo = String(args.shortcut || '').trim()
    if (!combo) throw new AgentDesktopError('Shortcut 缺少 shortcut')
    const idleOk = await waitUserIdle(800, 5000)
    if (!idleOk) throw new AgentDesktopError('主人正在用电脑，先不发送物理按键（等空闲再试）')
    try {
      return await raw('desktop_press', { combo }, { timeoutMs: 10000 })
    } catch (e) {
      const r = await runCli(['--session', st.sessionId, '--agent-id', agentId, '--headed', 'press', combo], { timeout: 20000, allowFail: true })
      if (r.ok) return { text: '', images: [], data: null, raw: r.json }
      throw e
    }
  }

  async function findWindowByName(name) {
    const want = String(name || '').toLowerCase().replace(/\.exe$/i, '').trim()
    if (!want) return null
    /* 常用中英别名：计算器 / 记事本 / 画图 / Edge / 资源管理器 */
    const alias = want.includes('calc') || want.includes('计算器') ? ['calc', 'calculator', '计算器']
      : want.includes('notepad') || want.includes('记事本') ? ['notepad', '记事本']
        : want.includes('paint') || want.includes('画图') ? ['mspaint', 'paint', '画图']
          : want.includes('edge') || want.includes('浏览器') ? ['msedge', 'edge', '浏览器']
            : want.includes('explorer') || want.includes('资源管理器') ? ['explorer', '资源管理器'] : [want]
    try {
      const wr = await raw('desktop_list_windows', {}, { timeoutMs: 6000 })
      const wins = Array.isArray(wr.data) ? wr.data : []
      return wins.find((w) => {
        const app = String(w.app_name || '').toLowerCase().replace(/\.exe$/i, '').trim()
        const title = String(w.title || '').toLowerCase()
        return alias.some((a) => app === a || app.includes(a) || title.includes(a))
      }) || null
    } catch { return null }
  }

  async function focusWindow(name) {
    const hit = await findWindowByName(name)
    if (!hit) return { ok: false, hit: null }
    lastTargetWindowId = String(hit.id || '')
    const r = await raw('desktop_focus_window', { window_id: hit.id }, { timeoutMs: 10000 })
    return { ok: true, hit, r }
  }

  /** 开始菜单中文名 → Windows 可执行名/URI（cmd start 不能直接认「记事本」） */
  function exeOfApp(name) {
    const s = String(name || '').toLowerCase().trim()
    if (/记事本|notepad/.test(s)) return 'notepad'
    if (/计算器|calc|calculator/.test(s)) return 'calc'
    if (/画图|paint|mspaint/.test(s)) return 'mspaint'
    if (/资源管理器|explorer|文件管理/.test(s)) return 'explorer'
    if (/edge|浏览器/.test(s)) return 'msedge'
    if (/命令提示符|cmd|终端/.test(s)) return 'cmd'
    if (/设置|settings/.test(s)) return 'ms-settings:'
    return name
  }

  async function app(args = {}) {
    const name = String(args.name || args.executable || '').trim()
    if (!name) throw new AgentDesktopError('App 缺少 name')
    /* switch：按窗口清单精确找（app_name/title 模糊），用 window_id 切，避免 app 名字不匹配 */
    if (String(args.mode || 'launch') === 'switch') {
      const f = await focusWindow(name)
      if (f.ok) return f.r
      return { text: `没找到 ${name} 的窗口`, images: [], data: null, raw: null }
    }
    /* 已经开着就切过去，绝不重新 launch（agent-desktop launch 默认 attach 会卡 30 秒） */
    const existing = await focusWindow(name)
    if (existing.ok) return existing.r
    /* 系统 start 拉起；随后等窗口出现并主动 focus，保证任务机下一步 Snapshot 看到它 */
    try {
      const launch = exeOfApp(name)
      const p = spawn('cmd.exe', ['/c', 'start', '', launch], { windowsHide: true, detached: true, stdio: 'ignore' })
      p.unref?.()
      for (let i = 0; i < 16; i++) {
        await sleep(200)
        const hit = await findWindowByName(name)
        if (hit) {
          lastTargetWindowId = String(hit.id || '')
          try { await raw('desktop_focus_window', { window_id: hit.id }, { timeoutMs: 10000 }) } catch { }
          return { text: `已启动 ${name}`, images: [], data: { window: hit }, raw: null }
        }
      }
      return { text: `已启动 ${name}（窗口还没出现，下一步 Snapshot 再核对）`, images: [], data: null, raw: null }
    } catch (e) {
      throw new AgentDesktopError(`启动 ${name} 失败：${String(e?.message || e)}`)
    }
  }

  async function waitFor(args = {}) {
    const cond = String(args.condition || '')
    const timeout = Math.max(500, Math.min(30000, Number(args.timeout) * 1000 || 10000))
    const wargs = { timeout }
    if (/text_exists/i.test(cond)) wargs.text = String(args.text || '')
    else if (/active_window|window/i.test(cond)) wargs.window = String(args.text || args.name || '')
    else if (/element_exists|element_enabled/i.test(cond)) wargs.text = String(args.text || '')
    else { await sleep(Math.min(timeout, 1000)); return { text: '', images: [], data: null } }
    try { return await raw('desktop_wait', wargs, { timeoutMs: timeout + 2000 }) } catch (e) { return { text: String(e?.message || e), images: [], data: null } }
  }

  /** 直接跑 agent-desktop batch（钢琴/批量动作用；headed 全局放在命令前） */
  async function runBatch(entries, { headed = false, timeoutMs = 60000 } = {}) {
    await ensureStarted()
    const args = []
    if (headed) args.push('--headed')
    args.push('--session', st.sessionId, '--agent-id', agentId, 'batch', JSON.stringify(entries), '--timeout-ms', String(Math.max(1000, timeoutMs)))
    const r = await runCli(args, { timeout: Math.max(5000, timeoutMs + 5000), allowFail: true })
    if (!r.ok) throw new AgentDesktopError(r.err || 'batch 失败')
    if (r.json && r.json.data && r.json.data.results) {
      const bad = r.json.data.results.find((x) => x && x.ok === false)
      if (bad) throw new AgentDesktopError(`batch 第 ${bad.index} 条失败：${JSON.stringify(bad.error || bad).slice(0, 200)}`)
    }
    return r.json
  }

  async function call(petTool, args = {}, opt = {}) {
    const timeoutMs = Number(opt.timeoutMs) > 0 ? Number(opt.timeoutMs) : callTimeoutMs
    const name = String(petTool || '')
    if (name === 'Screenshot') {
      const r = await raw('desktop_screenshot', { screen: 0 }, { timeoutMs: Math.max(15000, timeoutMs) })
      return { text: r.text || '截图完成', images: r.images, raw: r.raw }
    }
    if (name === 'Snapshot') {
      const s = await snapshot()
      return { text: s.text, images: [], raw: s.data }
    }
    if (name === 'DisplayInventory') {
      const r = await raw('desktop_list_displays', {}, { timeoutMs: 8000 })
      return { text: r.text || JSON.stringify(r.data || []), images: [], raw: r.raw }
    }
    if (name === 'ControlStatus') {
      return { text: 'agent-desktop（headless，默认不移动真实鼠标、不抢焦点）', images: [], raw: null }
    }
    if (name === 'Move') {
      const loc = Array.isArray(args.loc) ? args.loc : null
      if (!loc) throw new AgentDesktopError('Move 缺少 loc')
      const r = await runCli(['--session', st.sessionId, '--agent-id', agentId, '--headed', 'mouse-move', '--xy', `${roundNum(loc[0])},${roundNum(loc[1])}`], { timeout: 15000, allowFail: true })
      if (!r.ok) throw new AgentDesktopError(r.err || '移动鼠标失败')
      return { text: '', images: [], raw: r.json }
    }
    if (name === 'Click') return { ...(await click(args)), images: [] }
    if (name === 'Type') return { ...(await type(args)), images: [] }
    if (name === 'Scroll') return { ...(await scroll(args)), images: [] }
    if (name === 'Shortcut') return { ...(await shortcut(args)), images: [] }
    if (name === 'App') return { ...(await app(args)), images: [] }
    if (name === 'Wait') {
      await sleep(Math.max(0, Math.min(30000, (Number(args.duration) || 0) * 1000)))
      return { text: '', images: [], raw: null }
    }
    if (name === 'WaitFor') return { ...(await waitFor(args)), images: [] }
    throw new AgentDesktopError(`不认识的工具「${name}」`)
  }

  async function shutdown() {
    closing = true
    try { if (child) { child.kill() } } catch { }
    child = null
    try {
      if (st.sessionId) await runCli(['session', 'end', st.sessionId], { timeout: 8000, allowFail: true })
    } catch { }
    st.phase = 'down'
    st.pid = 0
    st.sessionId = ''
  }

  return {
    exe, state, ensureStarted, call, runBatch, shutdown,
    /* 测试/排障用 */
    _internal: { runCli, snapshot, findNodeAt, idleMs },
  }
}
