/**
 * tools/panel-preview.mjs —— 把面板渲染成**真 HTML**并截图（看外观用）
 * ============================================================================
 * 用途：改面板版式时，光看代码看不出"第一眼会不会懵"。
 *   这里把 client.js 的 CSS 和**真实渲染树**（离线 React 替身跑出来的）
 *   拼成一个真页面 ⇒ 截图 = 主人在 DSH 设置里看到的样子
 *   （差 DSH 的设计变量，插件自己的版式是准的）。
 *
 * 用法：
 *   node tools/panel-preview.mjs [tab] [out.png]
 *     tab   = settings | game | movie | experimental（默认 settings）
 *     out   = 截图路径（默认 tools/panel-preview.png）
 *
 * 2026-11-07：主人问「形象卡下面的声音，第一眼看上去会不会困惑」——
 *   光读代码看不出来，**必须看图**。这个工具就是为此生的。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const srcRaw = readFileSync(join(root, 'client.js'), 'utf8')
/* 预览时把形象卡默认展开（静态 HTML 点按钮没反应 —— 没有 React 运行时） */
const src = srcRaw.replace('React.useState(Boolean(isDefault) || Boolean(isCurrent))', 'React.useState(true)')
const tab = process.argv[2] || 'settings'
const shotFile = process.argv[3] || join(root, 'tools', 'panel-preview.png')
const outFile = join(root, 'tools', 'panel-preview.html')

/* ── 1. 抽出 CSS ── */
const cssStart = src.indexOf('const CSS = `')
const cssEnd = src.indexOf('`', cssStart + 14)
const CSS = src.slice(cssStart + 14, cssEnd)

/* ── 2. 极简 React 替身（跟 panel-render-check.mjs 同款，但保留 DOM 语义） ── */
let hookStates = []
let hookIdx = 0
let seedQueue = []
const h = (tag, props, ...kids) => {
  const p = { ...(props || {}) }
  const flat = kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false)
  /* 真 React 把 children 放进 props.children —— class 组件的 render() 靠它拿子树。 */
  if (flat.length) p.children = flat
  return { tag, props: p, kids: flat }
}
const React = {
  createElement(tag, props, ...kids) { return h(tag, props, ...kids) },
  Component: class { constructor(p) { this.props = p; this.state = {} } setState(s) { this.state = { ...this.state, ...s } } },
  useState(init) {
    const i = hookIdx++
    if (hookStates[i] === undefined) {
      const seed = seedQueue.shift()
      hookStates[i] = seed !== undefined && (init === null || init === undefined || i === 2) ? seed : init
    }
    return [hookStates[i], () => { }]
  },
  useEffect() { hookIdx++ },
  useRef(v) { hookIdx++; return { current: v } },
  useMemo(fn) { hookIdx++; return fn() },
  useCallback(fn) { hookIdx++; return fn },
}

let mod = null
const sandbox = { window: { __ModuleLoader__: { load: (def) => { mod = def } } } }
// eslint-disable-next-line no-new-func
new Function('window', 'require', 'document', src)(
  sandbox.window,
  (n) => (n === 'react' ? React : {}),
  { createElement: () => ({ setAttribute() {}, textContent: '', remove() {} }), head: { appendChild() {} } },
)
const client = mod.factory((n) => (n === 'react' ? React : {}))

/* ── 3. 假数据 ── */
const mkState = () => ({
  ok: true, on: true, persona: 'infp', danmaku: true, danmakuMode: 'local',
  toolbar: true, voice: true, voiceName: 'zh-CN-XiaoyiNeural',
  asset_ok: true, host_ok: true, host_fault: '', hidden: false, window_alive: true,
  link: { state: 'watch', linked: true, sources: ['douyin-scroll'] },
  personas: [{ id: 'infp', name: 'INFP · 治愈小鱼' }],
  now: Date.now(),
  /* 语音统计：正常时不失败；有失败时面板要说出原因（2026-11-07）。 */
  tts: process.env.PREVIEW_PROBLEM
    ? { spawned: 3, hits: 1, fails: 2, lastMs: 820, lastError: '没装语音环境（voice-venv 不在）' }
    : { spawned: 3, hits: 3, fails: 0, lastMs: 820, lastError: '' },
  /* 家目录/写盘有问题时，面板要把它说清楚（以前一个字都不说）。 */
  state_dir_error: process.env.PREVIEW_PROBLEM
    ? '状态文件写不进（EPERM: operation not permitted）—— 她可能不会跟着你的改动走'
    : '',
})
const mkCfg = () => ({
  petOn: true, petPersona: 'infp', petDanmaku: true, petDanmakuMode: 'local',
  petToolbar: true, petVoice: true, petVoiceName: 'zh-CN-XiaoyiNeural',
  petLink: 'auto', petDanmakuForm: 'mix', pythonPath: '',
})
const fakeSkins = {
  ok: true,
  skins: [
    { id: 'builtin', name: '默认小鱼', builtin: true, previewUrl: '', voiceId: '@persona', voicePitch: '', actions: ['idle', 'click', 'pat', 'speak', 'crosstalk'], actionsMode: 'all', expressionMode: 'default', expressionCount: 0 },
    { id: 'skin-zhang', name: '张三', builtin: false, previewUrl: '', voiceId: '@persona', voicePitch: '', actions: ['idle', 'click', 'pat', 'speak', 'crosstalk'], actionsMode: 'all', expressionMode: 'default', expressionCount: 0 },
    { id: 'skin-li', name: '蓝发鲸鱼女仆', builtin: false, previewUrl: '', voiceId: 'zh-CN-XiaoxiaoNeural', voicePitch: '+8Hz', actions: ['idle', 'click'], actionsMode: 'custom', expressionCount: 3 },
  ],
  voiceProfiles: [
    { id: 'default', name: '默认（跟随全局语音设置）', readonly: true },
    { id: 'soft', name: '温柔小鱼', pitch: '+8Hz', rate: '+0%' },
  ],
  personaVoices: { infp: 'zh-CN-XiaoxiaoNeural' },
  /* 素材目录没了的卡（2026-11-07）：面板要能告诉主人。 */
  missingSkins: process.env.PREVIEW_PROBLEM ? [{ id: 'ghost', name: '蓝发鲸鱼女仆' }] : [],
  bindings: { mode: 'custom', defaultSkinId: 'builtin', personas: { infp: 'builtin' }, roles: {} },
  actionIds: ['idle', 'click', 'pat', 'speak', 'crosstalk'],
}
const voiceCfg = {
  ok: true, voice: 'zh-CN-XiaoyiNeural', provider: 'edge',
  voices: [
    { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', tag: '女·温暖' },
    { id: 'zh-CN-XiaoyiNeural', name: '晓伊', tag: '女·活泼' },
    { id: 'zh-CN-YunjianNeural', name: '云健', tag: '男·激情' },
    { id: 'zh-CN-YunxiNeural', name: '云希', tag: '男·阳光' },
    { id: 'zh-CN-YunxiaNeural', name: '云夏', tag: '男·少年' },
    { id: 'zh-CN-YunyangNeural', name: '云扬', tag: '男·播音' },
  ],
}
const fakeCast = {
  ok: true, partnerAlive: false,
  cast: {
    partnerMode: 'performance',
    cast: { main: { skinId: '', persona: '', voiceId: '' }, partner: { skinId: '', persona: 'entp', voiceId: '' } },
    crosstalk: { style: 'solo' },
    bindings: {
      mode: 'custom', defaultSkinId: 'builtin', personas: { infp: 'builtin' },
      roles: { dou: { skinId: 'skin-li', voiceId: 'zh-CN-XiaoyiNeural' }, peng: { skinId: '', voiceId: '' }, talk: { skinId: '', voiceId: '' } },
    },
  },
  voiceProfiles: fakeSkins.voiceProfiles,
}

/* ── 4. 渲染 ── */
let renderFn = null
const slots = { inject: (name, fn) => fn(), register: (meta, fn) => { renderFn = fn } }
const ctx = { get: (n) => (n === 'slots' ? slots : undefined), slots, effect: () => {} }
globalThis.fetch = async (url) => ({
  ok: true,
  json: async () => (String(url).includes('/config') ? { ok: true, config: mkCfg() } : mkState()),
})
client.apply(ctx)

/* 先渲染一次拿到树（此时还没种子 ⇒ 面板是"读取中"），
 * 然后重置 hook、塞种子，序列化时**重新渲染**函数组件 ⇒ 拿到有数据的面板。
 * ⚠️ 种子必须在第一次渲染**之后**塞，否则被它消耗掉（panel-render-check.mjs 同款做法）。 */
const tree = renderFn()
if (process.env.PREVIEW_DEBUG) {
  console.log('tree?', !!tree, 'tag:', tree && (typeof tree.tag === 'function' ? (tree.tag.name || 'fn') : tree.tag))
  console.log('tree keys:', tree && Object.keys(tree))
  console.log('kids len:', tree && tree.kids && tree.kids.length)
}

/* seed：st, cfg, tab, msg, busy, diary, voiceTry, voiceCfg, voiceDraft, voiceBusy,
 *       ct, ctMsg, skins, skinMsg, importOpen, importFiles, importDefault, importMsg,
 *       (useRef 占一位) voiceMsg, profileDraft, voiceManageOpen, cast, castMsg, ... */
hookStates = []; hookIdx = 0
seedQueue = [
  mkState(), mkCfg(), tab, '', '', null, '', voiceCfg, null, '',
  null, '', fakeSkins, '', false, [], true, '',
  '', null, false, fakeCast, '', false, null, null, null, null,
]

/* ── 5. 序列化成真 HTML ── */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const VOID = new Set(['img', 'input', 'br', 'hr', 'source'])

function serialize(node, depth = 0) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (Array.isArray(node)) return node.map((n) => serialize(n, depth + 1)).join('')
  if (typeof node === 'string' || typeof node === 'number') return esc(node)
  if (typeof node !== 'object') return ''
  const { tag, props = {} } = node
  /* 组件（class / 函数）要先渲染成元素再序列化。
   * ⚠️ 顺序不能反：`class Boundary extends React.Component` 的 typeof 也是 'function'，
   *    先判普通函数会把 class 当函数调用 ⇒ 报 "cannot be invoked without 'new'"。 */
  if (typeof tag === 'function') {
    const isClass = typeof tag.prototype?.render === 'function'
    const savedStates = hookStates
    const savedIdx = hookIdx
    hookStates = []
    hookIdx = 0
    let rendered
    try {
      rendered = isClass ? new tag(props).render() : tag(props)
    } catch (e) {
      hookStates = savedStates; hookIdx = savedIdx
      return `<pre style="color:#ff8080">${esc(String(e && e.message || e))}</pre>`
    }
    hookStates = savedStates
    hookIdx = savedIdx
    return serialize(rendered, depth + 1)
  }
  /* ⚠️ 插件的 CSS 用的是**属性选择器**（[dp-skin-row]{...}），
   *   真 React 会把不认识的 props 当 HTML 属性透传（dp-skin-row=""），
   *   ⇒ 这里必须照做，不能当成 class（当成 class 就一点样式都不生效）。 */
  const attrs = []
  let cls = ''
  let styleAttr = ''
  for (const [k, v] of Object.entries(props)) {
    if (k === 'children' || k === 'key') continue
    if (k === 'className') { cls = String(v || ''); continue }
    if (k === 'style') {
      if (v && typeof v === 'object') styleAttr = Object.entries(v).map(([p, val]) => `${p}:${val}`).join(';')
      else if (typeof v === 'string') styleAttr = v
      continue
    }
    if (typeof v === 'function') continue
    if (v === true) { attrs.push(` ${k}`); continue }
    if (v === false || v === undefined || v === null) continue
    attrs.push(` ${k}="${esc(v)}"`)
  }
  /* 子节点：本替身放在 node.kids，class 组件的 props.children 也在上面。 */
  const childList = (Array.isArray(node.kids) && node.kids.length)
    ? node.kids
    : (Array.isArray(props.children) ? props.children : (props.children ? [props.children] : []))
  const kids = childList.map((c) => serialize(c, depth + 1)).join('')
  const clsAttr = cls ? ` class="${esc(cls)}"` : ''
  const styleA = styleAttr ? ` style="${esc(styleAttr)}"` : ''
  const open = `<${tag}${clsAttr}${styleA}${attrs.join('')}>`
  if (VOID.has(tag)) return open
  return `${open}${kids}</${tag}>`
}

/* 类组件 / 函数组件已经在 renderFn 里展开过了，这里只处理元素 */
const html = serialize(tree)

const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>面板预览</title>
<style>
/* DSH 设计变量的近似值（真界面里由 DSH 提供） */
:root{
  --dsw-alias-brand-primary:#4c8dff;
  --dsw-alias-border-l2:#2a2a2a;
  --dsw-alias-label-secondary:#9aa0a6;
  --dsw-alias-label-primary:#e8eaed;
  --dsw-alias-surface-default:#16181c;
  --dsw-alias-surface-raised:#1e2126;
  --dsw-alias-interactive-bg-hover:#25282e;
  --dsw-focus-ring-color:#4c8dff;
  --dsw-focus-ring-width:2px;
  --dsw-alias-state-business-primary:#4c8dff;
  color-scheme:dark;
}
body{margin:0;background:#0f1114;color:var(--dsw-alias-label-primary);
  font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:13px;padding:24px;width:1000px}
${CSS}
select,input,button{font-family:inherit;font-size:13px}
select{background:#22262c;color:#e8eaed;border:1px solid #3a3f47;border-radius:6px;padding:4px 6px}
button{background:#252a31;color:#e8eaed;border:1px solid #3a3f47;border-radius:6px;padding:4px 10px;cursor:pointer}
img{background:#2a2e35}
</style></head>
<body>${html}
<script>
/* 预览：自动展开所有"展开设置"按钮（截图才看得到里面的声音/音调那几行） */
setTimeout(function(){
  var bs = document.querySelectorAll('button');
  for (var i=0;i<bs.length;i++){ if ((bs[i].textContent||'').indexOf('展开设置') >= 0) bs[i].click(); }
}, 60);
</script>
</body></html>`
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, page, 'utf8')
console.log('wrote ' + outFile)

/* ── 6. 用无头 Chrome 截图 ──
 *   先用 Chrome 自带的 --screenshot（一条命令，最省事）；
 *   失败了再走 CDP（老版本 Chrome 没有 --screenshot）。 */
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]
const { existsSync, statSync } = await import('node:fs')
const browser = CHROME_CANDIDATES.find((p) => existsSync(p))
if (!browser) {
  console.log('没找到 Chrome/Edge，跳过截图（HTML 已经生成，可以自己打开看）')
  process.exit(0)
}
const fileUrl = 'file:///' + outFile.replace(/\\/g, '/')
const profile = mkdtempSync(join(tmpdir(), 'panel-shot-'))
const runShot = (args) => new Promise((res) => {
  const p = spawn(browser, args, { stdio: 'ignore' })
  const t = setTimeout(() => { try { p.kill('SIGKILL') } catch { } res(false) }, 60000)
  p.on('exit', (code) => { clearTimeout(t); res(code === 0) })
})
let shotOk = await runShot([
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--window-size=1300,2400',
  '--user-data-dir=' + profile,
  '--screenshot=' + shotFile, fileUrl,
])
if (!shotOk || !existsSync(shotFile)) {
  console.log('--screenshot 没成，改走 CDP…')
  const port = 9300 + Math.floor(Math.random() * 500)
  const proc = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--window-size=1300,2400',
    '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let ws = null
  try {
    let wsUrl = ''
    for (let i = 0; i < 60 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
        const p2 = list.find((t) => t.type === 'page')
        if (p2 && p2.webSocketDebuggerUrl) wsUrl = p2.webSocketDebuggerUrl
      } catch { }
      if (!wsUrl) await sleep(250)
    }
    if (!wsUrl) throw new Error('CDP 连不上')
    ws = new WebSocket(wsUrl)
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
    let id = 0
    const pending = new Map()
    const send = (method, params = {}) => new Promise((res, rej) => {
      const mid = ++id
      pending.set(mid, { res, rej })
      ws.send(JSON.stringify({ id: mid, method, params }))
    })
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && pending.has(m.id)) {
        const p3 = pending.get(m.id); pending.delete(m.id)
        if (m.error) p3.rej(new Error(JSON.stringify(m.error))); else p3.res(m.result)
      }
    }
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 2400, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: fileUrl })
    await sleep(2200)
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
    writeFileSync(shotFile, Buffer.from(shot.data, 'base64'))
    shotOk = true
  } catch (e) {
    console.log('截图失败：' + String(e && e.message || e))
  } finally {
    try { ws && ws.close() } catch { }
    try { proc.kill('SIGKILL') } catch { }
  }
}
try { rmSync(profile, { recursive: true, force: true }) } catch { }
if (shotOk && existsSync(shotFile)) {
  console.log('saved ' + shotFile + ' (' + Math.round(statSync(shotFile).size / 1024) + ' KB)')
}
