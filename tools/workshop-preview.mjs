/**
 * tools/workshop-preview.mjs —— 创意工坊 2.0 成品图（真组件 + 假数据，不联网）
 * ============================================================================
 * 用法：
 *   node tools/workshop-preview.mjs --state-dir "<桌宠家目录>"
 *   node tools/workshop-preview.mjs --state-dir <...> --only home,detail,installed
 *
 * 做法：用离线 React 替身跑 client.js 里的**真组件**（WorkshopPanel），
 *   window.__DSH_PET_WORKSHOP_PREVIEW__ 注入假数据（封面来自本机演示内容），
 *   把 [dp-ws] 那棵子树抠出来拼成 HTML，再用无头 Chrome 截图。
 * 产物：tools/workshop-shots/<view>.html + <view>.png
 *
 * 也被 tools/pet-workshop-ui-test.mjs 复用（不截图，只断言渲染结果）。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const srcRaw = readFileSync(join(root, 'client.js'), 'utf8')
const cssStart = srcRaw.indexOf('const CSS = `')
const cssEnd = srcRaw.indexOf('`', cssStart + 14)
const CSS = srcRaw.slice(cssStart + 14, cssEnd)

/* ── 1. 读本机演示内容 → 预览数据 ── */
export function buildPreviewData(stateDir) {
  const localIndexFile = join(stateDir, 'workshop', 'local', 'index.json')
  if (!existsSync(localIndexFile)) throw new Error('没有本机演示内容：' + localIndexFile + '（先跑 tools/workshop-local-pack.mjs）')
  const mediaDir = join(stateDir, 'workshop', 'local', 'media')
  const dataUrl = (p) => {
    try {
      const b = readFileSync(p)
      const low = p.toLowerCase()
      const ext = low.endsWith('.webp') ? 'webp' : ((low.endsWith('.jpg') || low.endsWith('.jpeg')) ? 'jpeg' : 'png')
      return 'data:image/' + ext + ';base64,' + b.toString('base64')
    } catch { return '' }
  }
  const localIndex = JSON.parse(readFileSync(localIndexFile, 'utf8'))
  const mediaOf = (url) => {
    const name = String(url || '').split('/').pop()
    return name ? join(mediaDir, name) : ''
  }
  const CAT_LABEL = { healing: '治愈', funny: '搞怪', anime: '二次元', guofeng: '国风', original: '原创', other: '其他' }
  const rawItems = (localIndex.items || []).map((it) => ({
    ...it,
    local: true,
    previewUrl: dataUrl(mediaOf(it.previewUrl)),
    screenshots: (it.screenshots || []).map((s) => ({ url: dataUrl(mediaOf(s.url)), caption: s.caption || '' })).filter((s) => s.url),
  }))
  if (!rawItems.length) throw new Error('本机演示内容是空的')

  /* 真实状态：这 6 张本机都已经装了（我的形象里本来就有）。 */
  const items = rawItems.map((it, i) => ({ ...it, installState: 'installed', installedVersion: '1.0.0', isCurrent: i === 0 }))
  /* 混合状态（演示用：卸载几张 / 线上有新版本时的样子）。 */
  const itemsMixed = rawItems.map((it, i) => ({
    ...it,
    installState: i === 0 || i === 1 ? 'installed' : (i === 2 ? 'update' : 'install'),
    installedVersion: i === 0 || i === 1 ? '1.0.0' : (i === 2 ? '0.9.0' : ''),
    isCurrent: i === 0,
  }))
  const catCounts = {}
  const tagCounts = {}
  for (const it of items) {
    catCounts[it.category] = (catCounts[it.category] || 0) + 1
    for (const t of it.tags || []) tagCounts[t] = (tagCounts[t] || 0) + 1
  }
  const meta = {
    ok: true, source: 'remote', stale: false, staleMinutes: 0, reason: '',
    updatedAt: '2026-12-15T00:00:00+08:00', fetchedAt: Date.now(), currentVersion: '1.2.0', currentSkinId: items[0].id,
    localCount: items.length, allTotal: items.length, total: items.length,
    facets: {
      categories: Object.entries(catCounts).map(([id, count]) => ({ id, label: CAT_LABEL[id] || '其他', count })),
      tags: Object.entries(tagCounts).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
    },
    featuredItems: items.filter((x) => x.featured),
  }
  const installedOne = (it, i, version, hasUpdate, latestVersion, latest) => ({
    id: it.id, name: it.name, version, author: it.author,
    installedAt: Date.parse('2026-12-15T10:00:00+08:00') + i * 60000, origin: 'local', previewUrl: it.previewUrl,
    isCurrent: i === 0, inIndex: true, blocked: false, latestVersion, hasUpdate, bytes: it.bytes,
    shortDescription: it.shortDescription, latest,
  })
  const installedAll = items.map((it, i) => installedOne(it, i, '1.0.0', false, '1.0.0', it))
  const installedMixed = [
    installedOne(itemsMixed[0], 0, '1.0.0', false, '1.0.0', itemsMixed[0]),
    installedOne(itemsMixed[1], 1, '1.0.0', false, '1.0.0', itemsMixed[1]),
    installedOne(itemsMixed[2], 2, '0.9.0', true, '1.0.0', itemsMixed[2]),
  ]
  const favSnap = (it) => ({ id: it.id, name: it.name, author: it.author, version: it.version, previewUrl: it.previewUrl, shortDescription: it.shortDescription, category: it.category, tags: it.tags, bytes: it.bytes, savedAt: Date.now() })
  const favs = { [items[0].id]: favSnap(items[0]), [items[4].id]: favSnap(items[4]) }
  const base = { items, meta, installed: installedAll, favs }
  const mixedBase = { items: itemsMixed, meta: { ...meta, featuredItems: itemsMixed.filter((x) => x.featured) }, installed: installedMixed, favs }
  const emptyMeta = { ...meta, localCount: 0, allTotal: 0, total: 0, facets: { categories: [], tags: [] }, featuredItems: [] }
  const views = {
    home: { ...base, tab: 'home' },
    'home-mixed': { ...mixedBase, tab: 'home' },
    'home-tagmenu': { ...base, tab: 'home', tagOpen: true, selTags: ['治愈'] },
    'home-search-empty': { ...base, tab: 'home', q: '不存在的形象' },
    'home-empty': { tab: 'home', items: [], meta: emptyMeta, installed: [], favs: {} },
    'home-error': { tab: 'home', items: [], meta: null, error: '索引拉取失败：HTTP 404（网络可能断了）' },
    'home-skeleton': { tab: 'home', items: [], meta: null, loading: true, installed: [], favs: {} },
    detail: { ...base, tab: 'home', detailId: items[0].id, detailTab: 'intro' },
    'detail-versions': { ...base, tab: 'home', detailId: items[2].id, detailTab: 'versions' },
    confirm: { ...mixedBase, tab: 'home', confirmId: items[3].id },
    installing: { ...mixedBase, tab: 'home', confirmId: items[3].id, installing: items[3].id },
    'install-error': { ...mixedBase, tab: 'home', confirmId: items[3].id, installErr: '下载超时（60 秒）—— 网络可能断了，重试一次；一直这样就先别装' },
    installed: { ...mixedBase, tab: 'installed' },
    favorites: { ...base, tab: 'favorites' },
    submit: {
      ...base, tab: 'home', submitOpen: true, submitTab: 'form', submitSkinId: 'skin-zhang',
      submitForm: { name: '清风小鱼', version: '1.0.0', author: '本机', shortDescription: '蓝发少年，白条纹睡衣，和明月小鱼是一对。', description: '## 关于这张形象\n\n蓝发少年，白条纹睡衣，和明月小鱼是一对。', category: 'healing', tags: '治愈, 原创', license: 'CC-BY-4.0' },
    },
    'submit-done': {
      ...base, tab: 'home', submitOpen: true, submitTab: 'done',
      subDone: { key: 1, skinId: items[1].id, name: items[1].name, version: '1.0.0', author: '本机', category: 'healing', tags: '治愈, 原创', license: 'CC-BY-4.0', shortDescription: items[1].shortDescription, description: '## 关于这张形象\n\n蓝发少年，白条纹睡衣。', at: Date.now(), status: '等待上架', bytes: 23000000 },
    },
  }
  return { views, items, meta }
}

/* ── 2. 极简 React 替身（同 panel-preview.mjs） ── */
const VOID = new Set(['img', 'input', 'br', 'hr', 'source'])
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function makeRuntime() {
  let hookStates = [], hookIdx = 0, seedQueue = []
  const h = (tag, props, ...kids) => {
    const p = { ...(props || {}) }
    const flat = kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false)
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
  return { h, React, get hooks() { return hookStates }, set hooks(v) { hookStates = v }, set idx(v) { hookIdx = v }, get idx() { return hookIdx }, set seed(v) { seedQueue = v } }
}

const mkState = () => ({
  ok: true, on: true, persona: 'infp', danmaku: true, danmakuMode: 'local',
  toolbar: true, voice: true, voiceName: 'zh-CN-XiaoyiNeural',
  asset_ok: true, host_ok: true, host_fault: '', hidden: false, window_alive: true,
  link: { state: 'watch', linked: true, sources: ['douyin-scroll'] },
  personas: [{ id: 'infp', name: 'INFP · 治愈小鱼' }], now: Date.now(),
  tts: { spawned: 3, hits: 3, fails: 0, lastMs: 820, lastError: '' }, state_dir_error: '',
})
const mkCfg = () => ({ petOn: true, petPersona: 'infp', petDanmaku: true, petDanmakuMode: 'local', petToolbar: true, petVoice: true, petVoiceName: 'zh-CN-XiaoyiNeural', petLink: 'auto', petDanmakuForm: 'mix', pythonPath: '' })
const fakeSkins = {
  ok: true,
  skins: [
    { id: 'builtin', name: '默认小鱼', builtin: true, previewUrl: '', voiceId: '@persona', voicePitch: '', actions: ['idle', 'click', 'pat', 'speak', 'crosstalk'], actionsMode: 'all', expressionMode: 'default', expressionCount: 0 },
    { id: 'skin-zhang', name: '清风小鱼', builtin: false, previewUrl: '', voiceId: '@persona', voicePitch: '', actions: ['idle', 'click'], actionsMode: 'all', expressionMode: 'default', expressionCount: 0, version: '', author: '本机' },
  ],
  voiceProfiles: [{ id: 'default', name: '默认（跟随全局语音设置）', readonly: true }],
  personaVoices: {}, missingSkins: [],
  bindings: { mode: 'global', defaultSkinId: 'builtin', personas: {}, roles: {} },
  actionIds: ['idle', 'click', 'pat', 'speak', 'crosstalk'],
}
const voiceCfg = { ok: true, voice: 'zh-CN-XiaoyiNeural', provider: 'edge', voices: [{ id: 'zh-CN-XiaoyiNeural', name: '晓伊', tag: '女·活泼' }] }
const fakeCast = { ok: true, partnerAlive: false, cast: { partnerMode: 'performance', cast: { main: { skinId: '', persona: '', voiceId: '' }, partner: { skinId: '', persona: 'entp', voiceId: '' } }, crosstalk: { style: 'solo' }, bindings: { mode: 'global', defaultSkinId: 'builtin', personas: {}, roles: {} } }, voiceProfiles: fakeSkins.voiceProfiles }

function serialize(node, rt, ctx = {}) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (Array.isArray(node)) return node.map((n) => serialize(n, rt, ctx)).join('')
  if (typeof node === 'string' || typeof node === 'number') return esc(node)
  if (typeof node !== 'object') return ''
  const { tag, props = {} } = node
  if (typeof tag === 'function') {
    const isClass = typeof tag.prototype?.render === 'function'
    const savedStates = rt.hooks, savedIdx = rt.idx
    rt.hooks = []; rt.idx = 0
    let rendered
    try { rendered = isClass ? new tag(props).render() : tag(props) } catch (e) {
      rt.hooks = savedStates; rt.idx = savedIdx
      return `<pre style="color:#ff8080;white-space:pre-wrap">#ERROR ${esc(String(e && e.stack || e))}</pre>`
    }
    rt.hooks = savedStates; rt.idx = savedIdx
    return serialize(rendered, rt, ctx)
  }
  const attrs = []
  let cls = '', styleAttr = ''
  for (const [k, v] of Object.entries(props)) {
    if (k === 'children' || k === 'key') continue
    if (k === 'className') { cls = String(v || ''); continue }
    if (k === 'style') {
      if (v && typeof v === 'object') styleAttr = Object.entries(v).map(([p, val]) => `${p}:${val}`).join(';')
      else if (typeof v === 'string') styleAttr = v
      continue
    }
    if (typeof v === 'function') continue
    if (tag === 'option' && ctx.selectVal !== undefined && String(props.value) === String(ctx.selectVal)) { attrs.push(' selected'); continue }
    if (v === true) { attrs.push(` ${k}`); continue }
    if (v === false || v === undefined || v === null) continue
    attrs.push(` ${k}="${esc(v)}"`)
  }
  const childList = (Array.isArray(node.kids) && node.kids.length) ? node.kids : (Array.isArray(props.children) ? props.children : (props.children ? [props.children] : []))
  const childCtx = tag === 'select' ? { ...ctx, selectVal: props.value } : ctx
  let kids = childList.map((c) => serialize(c, rt, childCtx)).join('')
  if (tag === 'textarea' && props.value !== undefined && props.value !== null) kids = esc(props.value)
  const clsAttr = cls ? ` class="${esc(cls)}"` : ''
  const styleA = styleAttr ? ` style="${esc(styleAttr)}"` : ''
  const open = `<${tag}${clsAttr}${styleA}${attrs.join('')}>`
  if (VOID.has(tag)) return open
  return `${open}${kids}</${tag}>`
}

/** 渲染一个视图，返回整页 HTML（只有 [dp-ws] 那块会显示）。 */
export function renderView(pv) {
  const rt = makeRuntime()
  let renderFn = null
  let mod = null
  const slots = { inject: (n, fn) => fn(), register: (meta2, fn) => { renderFn = fn } }
  const ctx = { get: (n) => (n === 'slots' ? slots : undefined), slots, effect: () => { } }
  const win = { __ModuleLoader__: { load: (def) => { mod = def } }, __DSH_PET_WORKSHOP_PREVIEW__: pv, localStorage: { getItem: () => null, setItem: () => { } }, addEventListener: () => { }, removeEventListener: () => { } }
  globalThis.fetch = async () => ({ ok: true, json: async () => mkState() })
  // eslint-disable-next-line no-new-func
  new Function('window', 'require', 'document', srcRaw)(win, (n) => (n === 'react' ? rt.React : {}), { createElement: () => ({ setAttribute() { }, textContent: '', remove() { } }), head: { appendChild() { } }, body: { appendChild() { } } })
  const client = mod.factory((n) => (n === 'react' ? rt.React : {}))
  client.apply(ctx)
  const tree = renderFn()
  rt.hooks = []; rt.idx = 0
  rt.seed = [mkState(), mkCfg(), 'settings', '', '', null, '', voiceCfg, null, '', null, '', fakeSkins, '', false, [], true, '', '', null, false, fakeCast, '', false, null, null, null, null]
  const body = serialize(tree, rt)
  return PAGE_HEAD.replace('__BODY__', body)
}

const PAGE_HEAD = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>创意工坊预览</title>
<style>
:root{
  --dsw-alias-brand-primary:#4c8dff;
  --dsw-alias-border-l2:#2b3038;
  --dsw-alias-border-l3:#3a414c;
  --dsw-alias-label-primary:#e8eaed;
  --dsw-alias-label-secondary:#9aa3b0;
  --dsw-alias-label-tertiary:#7b8492;
  --dsw-alias-bg-base:#121418;
  --dsw-alias-bg-layer-1:#1b1f26;
  --dsw-alias-bg-overlay:#232830;
  --dsw-alias-surface-default:#16181c;
  --dsw-alias-surface-raised:#1e2126;
  --dsw-alias-settings-card-fill:#191d23;
  --dsw-alias-settings-card-stroke:#2b3038;
  --dsw-alias-interactive-bg-hover:#262b33;
  --dsw-alias-state-business-primary:#4c8dff;
  --dsw-alias-state-warn-primary:#e6a23c;
  --dsw-alias-state-success-primary:#2f9e6e;
  --dsw-alias-button-primary-fill:#4c8dff;
  --dsw-alias-button-primary-hover:#3d7bf0;
  --dsw-alias-label-primary-foreground:#ffffff;
  --dsw-radius-sm:6px;--dsw-radius-md:8px;--dsw-radius-lg:12px;--dsw-radius-xl:16px;
  --dsw-elevation-soft:0 10px 28px rgba(0,0,0,.35);
  --dsw-focus-ring-color:#4c8dff;--dsw-focus-ring-width:2px;
  color-scheme:dark;
}
html,body{margin:0;background:#121418;}
body{width:760px;margin:0 auto;padding:20px 0 30px;color:var(--dsw-alias-label-primary);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:13px;line-height:20px;}
${CSS}
img{background:transparent;}
</style></head><body>__BODY__
<script>
/* 只留 [dp-ws] 那一块：把从 body 到它的路径之外的兄弟都藏掉，并去掉外壳卡片的内边距/边框。 */
(function(){
  var ws = document.querySelector('[dp-ws]');
  if (!ws) return;
  var el = ws;
  while (el && el.parentElement && el.parentElement !== document.body) {
    var p = el.parentElement;
    for (var i = 0; i < p.children.length; i++) if (p.children[i] !== el) p.children[i].style.display = 'none';
    el = p;
  }
  if (el && el.parentElement === document.body) {
    for (var j = 0; j < document.body.children.length; j++) {
      var c = document.body.children[j];
      if (c !== el && c.tagName !== 'SCRIPT') c.style.display = 'none';
    }
  }
  var a = ws;
  while (a && a !== document.body) {
    a.style.border = '0'; a.style.padding = '0'; a.style.background = 'transparent'; a.style.maxWidth = '760px'; a.style.margin = '0';
    a = a.parentElement;
  }
})();
</script>
</body></html>`

const SHOT_H = { home: 1320, 'home-mixed': 1320, 'home-tagmenu': 1200, 'home-search-empty': 1000, 'home-empty': 760, 'home-error': 720, 'home-skeleton': 1050, detail: 1320, 'detail-versions': 1100, confirm: 760, installing: 780, 'install-error': 860, installed: 900, favorites: 1000, submit: 1180, 'submit-done': 1180 }

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]
const runShot = (browser, argsArr) => new Promise((res) => {
  const p = spawn(browser, argsArr, { stdio: 'ignore' })
  const t = setTimeout(() => { try { p.kill('SIGKILL') } catch { } res(false) }, 90000)
  p.on('exit', (code) => { clearTimeout(t); res(code === 0) })
})

async function main() {
  const args = {}
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i]
    if (a === '--state-dir') args.stateDir = process.argv[++i]
    else if (a === '--only') args.only = process.argv[++i]
    else if (a === '--out') args.out = process.argv[++i]
  }
  const stateDir = args.stateDir || process.env.DSH_DESKPET_STATE || ''
  if (!stateDir) { console.error('用法：node tools/workshop-preview.mjs --state-dir <桌宠家目录>'); process.exit(1) }
  const outDir = args.out || join(here, 'workshop-shots')
  const only = args.only ? args.only.split(',').map((s) => s.trim()).filter(Boolean) : null
  const { views } = buildPreviewData(stateDir)
  const browser = CHROME_CANDIDATES.find((p) => existsSync(p))
  mkdirSync(outDir, { recursive: true })
  const names = Object.keys(views).filter((n) => !only || only.includes(n))
  console.log('生成 ' + names.length + ' 张预览图 → ' + outDir)
  for (const name of names) {
    const html = renderView(views[name])
    const htmlFile = join(outDir, name + '.html')
    writeFileSync(htmlFile, html, 'utf8')
    const shotFile = join(outDir, name + '.png')
    try { if (existsSync(shotFile)) rmSync(shotFile) } catch { }
    if (!browser) { console.log('  · ' + name + '：HTML 已写（没找到 Chrome，跳过截图）'); continue }
    const profile = mkdtempSync(join(tmpdir(), 'ws-shot-'))
    const h = SHOT_H[name] || 1200
    const ok = await runShot(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--hide-scrollbars', '--force-device-scale-factor=1',
      '--window-size=800,' + h, '--user-data-dir=' + profile,
      '--screenshot=' + shotFile, 'file:///' + htmlFile.replace(/\\/g, '/'),
    ])
    try { rmSync(profile, { recursive: true, force: true }) } catch { }
    console.log('  ' + (ok && existsSync(shotFile) ? '✓' : '✗') + ' ' + name + (existsSync(shotFile) ? '  ' + Math.round(statSync(shotFile).size / 1024) + 'KB' : ''))
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => { console.error(String(e && e.stack || e)); process.exit(1) })
}
