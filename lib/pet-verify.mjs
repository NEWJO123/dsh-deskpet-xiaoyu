// lib/pet-verify.mjs —— 「操作真的生效了吗」：从 Snapshot 文本里读状态、做机器核对
// ============================================================================
// 主人 2026-11-01 第一阶段令：
//   · 每一步操作都必须有真实结果验证，模型自己说成功不算成功；
//   · 不能把简单的画面变化直接当成点击成功的证据；
//   · 输入文字必须尽可能从实际界面读回来核对；读不回来必须明确说"无法确认"。
//
// ## 这个文件只做三件事（纯函数，零依赖，可离线单测）
//   ① 把 windows-mcp 的 Snapshot 文本解析成结构化状态（焦点窗口/焦点元素/窗口清单）
//   ② 比较"操作前 vs 操作后"的状态，判断到底有没有变化（不是比像素）
//   ③ 给一次操作下结论：ok（有证据）/ fail（明确失败）/ unknown（读不出来，不许当成功）
//
// ## 为什么不用"画面变了"当证据
//   桌面上有秒表、有弹幕、有我们自己会动的桌宠 —— 画面永远在变。
//   ⇒ 只认三类**状态**证据：焦点窗口、焦点元素、窗口清单；Type 另外认"文字回读"。
// ============================================================================

/** 把 Snapshot 的文本块解包：工具返回的是 JSON 数组字符串 `["..."]`，要拼回来 */
export function unwrapSnapshotText(raw) {
  const s = String(raw || '')
  const t = s.trim()
  if (t.startsWith('[')) {
    try {
      const j = JSON.parse(t)
      if (Array.isArray(j)) {
        const parts = j.filter((x) => typeof x === 'string')
        if (parts.length) return parts.join('\n')
      }
    } catch { /* 不是 JSON 数组就按原文 */ }
  }
  return s
}

/** 状态行解析：`名字  Depth  Status  Width  Height  Handle` */
const ROW_RE = /^(.*?)\s{2,}(\d+)\s+(Maximized|Minimized|Normal|Hidden|Visible)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/

function parseRows(lines) {
  const out = []
  for (const line of lines) {
    const m = String(line).match(ROW_RE)
    if (m) out.push({ name: m[1].trim(), depth: Number(m[2]), status: m[3], w: Number(m[4]), h: Number(m[5]), handle: m[6] })
  }
  return out
}

/** 在文本里找某个小节的行（到下一个空行/小节为止） */
function sectionLines(lines, startIdx) {
  const out = []
  for (let i = startIdx + 1; i < lines.length; i++) {
    const l = lines[i]
    if (!l.trim()) { if (out.length) break; else continue }
    if (/^\s*(Opened Windows|UI Tree|Visible Displays|Active Desktop|All Desktops|Cursor Position):/.test(l)) break
    out.push(l)
  }
  return out
}

/**
 * 解析 Snapshot 文本 → 结构化状态。
 * @returns {{text:string, focusedWindow:string, windows:Array, focusedLine:string,
 *            focusedValue:string, treeSig:string, elementCount:number}}
 */
export function parseSnapshot(raw) {
  const text = unwrapSnapshotText(raw)
  const lines = text.split(/\r?\n/)

  let focusedWindow = ''
  const windows = []

  for (let i = 0; i < lines.length; i++) {
    if (/^\s*Focused Window:/.test(lines[i])) {
      const rows = parseRows(sectionLines(lines, i))
      if (rows.length) focusedWindow = rows[0].name
    } else if (/^\s*Opened Windows:/.test(lines[i])) {
      for (const r of parseRows(sectionLines(lines, i))) windows.push(r)
    }
  }

  /* 焦点元素：树里带 [focused] 的那一行（可能不止一个 —— 取第一个带坐标的） */
  let focusedLine = ''
  for (const line of lines) {
    if (line.includes('[focused]')) { focusedLine = line.trim(); break }
  }
  let focusedValue = ''
  const vm = focusedLine.match(/\[value:\s*"((?:[^"\\]|\\.)*)"\]/)
  if (vm) focusedValue = vm[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')

  /* 元素指纹：树里所有 "(x,y) 类型 \"名字\"" 的集合，用来判断"滚动/换页"这类变化 */
  const elems = []
  for (const line of lines) {
    const m = line.match(/\((\d+),\s*(\d+)\)\s+(\S+)\s+"([^"]*)"/)
    if (m) elems.push(m[1] + ',' + m[2] + '|' + m[3] + '|' + m[4])
  }
  elems.sort()
  const treeSig = elems.join('\n')

  return {
    text,
    focusedWindow,
    windows,
    focusedLine,
    focusedValue,
    treeSig,
    elementCount: elems.length,
  }
}

/** 归一化：去空白、小写（中文不受影响） */
export function normText(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase()
}

/** 常见软件的中英别名（开始菜单名 vs 窗口标题） */
const APP_ALIAS = [
  [/记事本|notepad/i, ['记事本', 'notepad']],
  [/画图|paint|mspaint/i, ['画图', 'paint']],
  [/计算器|calc|calculator/i, ['计算器', 'calculator', 'calc']],
  [/剪映|capcut|jianying/i, ['剪映', 'capcut']],
  [/设置|settings/i, ['设置', 'settings']],
  [/资源管理器|explorer|文件/i, ['资源管理器', 'explorer', 'file explorer']],
  [/edge|浏览器|browser/i, ['edge', 'chrome', '浏览器', 'firefox']],
  [/cmd|命令|终端|terminal|powershell/i, ['cmd', '命令', '终端', 'terminal', 'powershell']],
]

/** 应用名 vs 窗口标题/窗口清单：模糊但保守地判断"这个软件是不是开着了" */
export function appMatches(appName, names) {
  const app = String(appName || '').trim()
  if (!app) return false
  const pool = (names || []).map((n) => String(n || '')).filter(Boolean)
  if (!pool.length) return false
  const norm = (x) => normText(x)
  const a = norm(app)
  /* ① 直接包含 */
  if (pool.some((n) => norm(n).includes(a))) return true
  /* ② 别名表：app 命中某组 ⇒ 这组里任意一个出现在窗口里就算 */
  for (const [re, aliases] of APP_ALIAS) {
    if (re.test(app)) {
      for (const al of aliases) {
        if (pool.some((n) => norm(n).includes(norm(al)))) return true
      }
    }
  }
  /* ③ 反过来：窗口标题里有一段完全等于 app（避免"记事本"匹配到"记事本设置"这类） */
  return pool.some((n) => norm(n).split(/[-–—|:：]/).some((seg) => seg.trim() === a))
}

/** 状态对比：返回"哪些状态真的变了"（不是像素） */
export function diffState(before, after) {
  const b = before || {}
  const a = after || {}
  const changed = []
  if (String(b.focusedWindow || '') !== String(a.focusedWindow || '')) changed.push('focusedWindow')
  if (String(b.focusedLine || '') !== String(a.focusedLine || '')) changed.push('focusedElement')
  const bw = (b.windows || []).map((w) => w.name).join('|')
  const aw = (a.windows || []).map((w) => w.name).join('|')
  if (bw !== aw) changed.push('windows')
  return changed
}

/**
 * 给一次操作下结论。
 * @param {string} tool 工具名
 * @param {object} args 参数
 * @param {object|null} before 操作前状态（parseSnapshot 结果）
 * @param {object|null} after  操作后状态
 * @returns {{status:'ok'|'fail'|'unknown'|'na', kind:string, detail:string}}
 */
export function verifyAction(tool, args, before, after) {
  const a = args || {}
  if (!after) return { status: 'unknown', kind: 'no-state', detail: '操作后拿不到界面状态，无法核对' }

  if (tool === 'Type') {
    const want = String(a.text || '')
    if (!want) return { status: 'unknown', kind: 'text-empty', detail: '没有输入内容可核对' }
    const hay = normText(after.text)
    const needle = normText(want)
    /* ① 焦点元素的 value 里读到 ⇒ 最硬的证据 */
    if (after.focusedValue && normText(after.focusedValue).includes(needle)) {
      return { status: 'ok', kind: 'text-readback', detail: `焦点输入框回读到「${want}」` }
    }
    /* ② 整棵界面树里读到（比如窗口标题变成"xxx - 记事本"） */
    if (needle.length >= 2 && hay.includes(needle)) {
      return { status: 'ok', kind: 'text-in-ui', detail: `界面里读到了「${want}」` }
    }
    /* ③ 读不回来 —— 不许当成功 */
    return { status: 'fail', kind: 'text-missing', detail: `界面上没读回「${want}」，输入可能没进去` }
  }

  if (tool === 'App') {
    const name = String(a.name || a.executable || '')
    const names = [after.focusedWindow, ...(after.windows || []).map((w) => w.name)]
    if (appMatches(name, names)) {
      return { status: 'ok', kind: 'window-appeared', detail: `窗口出现了：${after.focusedWindow || (after.windows[0] && after.windows[0].name) || ''}` }
    }
    return { status: 'fail', kind: 'window-missing', detail: `没看到「${name}」的窗口，可能没启动成功` }
  }

  if (tool === 'Click' || tool === 'Shortcut') {
    const changed = diffState(before, after)
    if (changed.length) {
      return { status: 'ok', kind: 'state-changed', detail: '界面状态变了：' + changed.join('/') }
    }
    /* 注意：这里**不**拿"画面像素变了"当证据（主人 2026-11-01 明确要求） */
    return { status: 'unknown', kind: 'no-state-change', detail: '焦点窗口/焦点元素/窗口清单都没变，点没点中读不出来' }
  }

  if (tool === 'Scroll') {
    if (String((before && before.treeSig) || '') !== String(after.treeSig || '')) {
      return { status: 'ok', kind: 'content-changed', detail: '可见内容变了（元素清单有更新）' }
    }
    return { status: 'unknown', kind: 'no-scroll-change', detail: '可见内容没变，滚动可能没生效' }
  }

  /* 观察类/无副作用类：不需要验证 */
  return { status: 'na', kind: 'observe', detail: '观察类操作，不需要验证' }
}

/** 一行摘要（写进步骤记录/给模型看） */
export function verifyBrief(v) {
  if (!v) return ''
  const tag = v.status === 'ok' ? '已核对' : v.status === 'fail' ? '核对失败' : v.status === 'unknown' ? '无法确认' : '无需核对'
  return tag + '：' + String(v.detail || '')
}
