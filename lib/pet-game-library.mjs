// lib/pet-game-library.mjs —— 本地游戏库自动索引（Steam / 常见安装目录）
// ============================================================================
// 目的：**不要求主人确认**，也**不靠“标题里有 game/游戏”**。
// 扫描本机已安装游戏目录，生成 {进程名, 窗口标题} → 游戏身份 的本地指纹。
//
// 只读：
//   · 只读 Steam 的 libraryfolders.vdf / appmanifest_*.acf / common 目录；
//   · 不读游戏内存、不注入输入、不截图；
//   · 只把本地文件名/目录名当线索，不联网。
//
// 不追求一次认全所有平台。Steam 能覆盖多少算多少，剩下的以后可接 Epic/GOG/网上游戏库。
// ============================================================================

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { basename, join } from 'node:path'

const UTILITY_APPIDS = new Set(['228980', '431960', '993090']) // Steamworks / Wallpaper Engine / Lossless Scaling
const UTILITY_FOLDERS = new Set([
  'steamworks_shared', 'steamworks_common_redistributables', 'steam_controller_configs',
  'steamvr', 'wallpaper_engine', 'lossless_scaling', 'commonredist', 'directx', 'vcredist',
])
const SKIP_DIRS = new Set([
  'redist', '_commonredist', 'directx', 'vcredist', 'support', 'tools', 'installer',
  'installers', 'easyanticheat', 'eac', 'battleye', 'anticheat', 'docs', 'manual',
])
const SKIP_EXE_RE = /(^|[-_.])(unitycrashhandler\d*|crashreport\w*|restarter|createdump|dxsetup|vcredist\w*|installer|unins\w*|uninstall\w*|setup|launcher|steamerrorreporter|easyanticheat\w*|beclient|activation|register)([-_.\d]|$)/i
const MAX_SCAN_ENTRIES = 4000

const clean = (s) => String(s ?? '').replace(/\0/g, '').trim()
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const unique = (arr) => [...new Set(arr.filter(Boolean))]

function normName(s) {
  return clean(s).toLowerCase().replace(/\s+/g, ' ').trim()
}
function prettyFolder(name) {
  return clean(name)
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
}
function nameRegex(name) {
  const parts = prettyFolder(name).split(/[\s:：\-–—]+/).filter(Boolean).map(escapeRe)
  return parts.length ? parts.join('[\\s:：\\-–—]*') : ''
}

/** 统一生成 scene.mjs 能吃的 app 条目；各平台 provider 只负责提供 exe/名称。 */
function appEntry({ id, label, exeNames = [], installDir = '', source, confidence, aliases = [] }) {
  const name = clean(label)
  if (!name) return null
  const ids = unique([name, ...aliases.map(prettyFolder), ...aliases])
  const normalizedExeNames = unique(exeNames
    .map((x) => String(x || '').replace(/\.exe$/i, '').toLowerCase().trim())
    .filter(Boolean))
  /* 2026-11-05 审计：proc **全锚定**（^...$）—— 原来未锚定的 /rust/ 会命中
   *   rustdesk 这类子串进程，单词名游戏存在误认链路。title 加 ^ 前缀锚 +
   *   非字母数字后顾（(?![a-z0-9])），"rust — Steam" 仍命中、"rustdesk" 不再命中，
   *   中文标题不受影响（中文后面跟的不是 [a-z0-9]）。 */
  const title = unique(ids.map(nameRegex)).filter(Boolean).map((x) => '^(?:' + x + ')(?![a-z0-9])').join('|')
  const proc = normalizedExeNames.length
    ? '^(?:' + normalizedExeNames.map(escapeRe).join('|') + ')$'
    : ''
  if (!title && !proc) return null
  return {
    id, kind: 'game', label: name, proc, title, confidence, source,
    /* 仅供运行态路径匹配：不写日志、不上面板；scene.mjs 会按需读取。 */
    installDir: clean(installDir),
    exeNames: normalizedExeNames,
  }
}

/** 找 Steam 根目录：注册表 + 常见路径；都找不到就返回空。 */
export function findSteamRoots() {
  const roots = []
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
      encoding: 'utf8', windowsHide: true, timeout: 2000,
    })
    const m = String(out || '').match(/SteamPath\s+REG_\w+\s+(.+)/i)
    if (m) roots.push(clean(m[1]))
  } catch { /* 没有注册表就当没装 Steam */ }
  const env = process.env || {}
  for (const p of [
    env.STEAM_PATH, env['ProgramFiles(x86)'] ? join(env['ProgramFiles(x86)'], 'Steam') : '',
    env.ProgramFiles ? join(env.ProgramFiles, 'Steam') : '',
    'C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam',
    'D:\\steam', 'D:\\Steam', 'E:\\steam', 'E:\\Steam',
  ]) if (p) roots.push(p)
  return unique(roots.map((x) => String(x).replace(/[\\/]+$/, ''))).filter((p) => existsSync(join(p, 'steamapps')))
}

/** VDF 里的 path 行；只处理我们需要的这一种键。 */
export function parseVdfPaths(text) {
  const out = []
  for (const m of String(text || '').matchAll(/"path"\s+"([^"]+)"/g)) {
    out.push(clean(m[1]).replace(/\\\\/g, '\\'))
  }
  return unique(out)
}

/** 解析 appmanifest_*.acf 的少量字段。 */
export function parseAcf(text) {
  const get = (key) => {
    const m = String(text || '').match(new RegExp(`"${escapeRe(key)}"\\s+"([^"]*)"`, 'i'))
    return m ? clean(m[1]) : ''
  }
  return { appid: get('appid'), name: get('name'), installdir: get('installdir') }
}

/** 在游戏目录里找主 exe 的基名（不含 .exe）；最多扫两层，避免把整个 3A 文件树翻一遍。 */
export function listExeNames(dir, maxDepth = 2) {
  const names = []
  let entries = 0
  const walk = (d, depth) => {
    if (entries >= MAX_SCAN_ENTRIES) return
    let list
    try { list = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const it of list) {
      entries++
      if (entries >= MAX_SCAN_ENTRIES) return
      const p = join(d, it.name)
      if (it.isDirectory()) {
        if (depth > 0 && !SKIP_DIRS.has(it.name.toLowerCase())) walk(p, depth - 1)
        continue
      }
      if (!it.isFile() || !/\.exe$/i.test(it.name)) continue
      const base = it.name.replace(/\.exe$/i, '')
      if (SKIP_EXE_RE.test(base)) continue
      names.push(base.toLowerCase())
    }
  }
  walk(dir, maxDepth)
  return unique(names).slice(0, 12)
}

/** 扫描本地 Steam 游戏库，返回可直接给 scene.mjs 的 apps 条目。 */
export function scanSteamLibrary(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const roots = unique([
    ...(Array.isArray(opts.roots) ? opts.roots : []),
    ...(opts.useDefaultRoots === false ? [] : findSteamRoots()),
  ])
  const libraryRoots = []
  for (const root of roots) {
    libraryRoots.push(root)
    const lf = join(root, 'steamapps', 'libraryfolders.vdf')
    if (existsSync(lf)) {
      try {
        for (const p of parseVdfPaths(readFileSync(lf, 'utf8'))) libraryRoots.push(p)
      } catch (e) { log('Steam libraryfolders 读不了：' + String(e?.message || e)) }
    }
  }

  const out = []
  const seen = new Set()
  for (const libRoot of unique(libraryRoots)) {
    const appsDir = join(libRoot, 'steamapps')
    const commonDir = join(appsDir, 'common')
    if (!existsSync(commonDir)) continue

    /* appmanifest → installdir 映射，用来拿到官方游戏名和 appid */
    const manifestByDir = new Map()
    try {
      for (const f of readdirSync(appsDir)) {
        if (!/^appmanifest_.*\.acf$/i.test(f)) continue
        try {
          const m = parseAcf(readFileSync(join(appsDir, f), 'utf8'))
          if (m.installdir) manifestByDir.set(normName(m.installdir), m)
        } catch { }
      }
    } catch { }

    let dirs = []
    try { dirs = readdirSync(commonDir, { withFileTypes: true }).filter((d) => d.isDirectory()) } catch { }
    for (const d of dirs) {
      const folder = clean(d.name)
      const folderKey = folder.toLowerCase().replace(/\s+/g, '_')
      if (!folder || UTILITY_FOLDERS.has(folderKey)) continue
      const manifest = manifestByDir.get(normName(folder)) || null
      if (manifest && UTILITY_APPIDS.has(String(manifest.appid))) continue
      const full = join(commonDir, folder)
      let exists = false
      try { exists = statSync(full).isDirectory() } catch { }
      if (!exists) continue

      const exes = listExeNames(full)
      const label = clean(manifest?.name || prettyFolder(folder))
      if (!label) continue
      const id = manifest?.appid ? `steam.${manifest.appid}` : `local.${label.toLowerCase().replace(/[^\w]+/g, '-')}`
      if (seen.has(id)) continue
      const app = appEntry({
        id, label, exeNames: exes, installDir: full, source: 'steam-library',
        confidence: manifest && exes.length ? 0.9 : (exes.length ? 0.84 : 0.76),
        aliases: [folder],
      })
      if (!app) continue
      seen.add(id)
      out.push(app)
    }
  }
  log(`Steam 游戏库：${out.length} 条（${roots.length} 个根目录）`)
  return out
}

/** Epic 的 manifest 目录；没有装 Epic 就返回空。 */
export function findEpicManifestRoots() {
  const programData = process.env.ProgramData || 'C:\\ProgramData'
  return unique([
    join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests'),
    'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests',
  ]).filter((p) => existsSync(p))
}

/** 扫描 Epic 本地 manifest（.item JSON），返回 scene.mjs 的 apps 条目。 */
export function scanEpicLibrary(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const roots = unique([
    ...(Array.isArray(opts.roots) ? opts.roots : []),
    ...(opts.useDefaultRoots === false ? [] : findEpicManifestRoots()),
  ])
  const out = []
  const seen = new Set()
  for (const root of roots) {
    let files = []
    try { files = readdirSync(root).filter((f) => /\.item$/i.test(f)) } catch { continue }
    for (const file of files) {
      let item = null
      try { item = JSON.parse(readFileSync(join(root, file), 'utf8')) } catch { continue }
      const label = clean(item?.DisplayName || item?.AppName)
      const install = clean(item?.InstallLocation)
      if (!label || !install) continue
      const exes = []
      const launch = clean(item?.LaunchExecutable)
      if (launch) {
        const base = basename(launch).replace(/\.exe$/i, '').toLowerCase()
        if (base) exes.push(base)
      }
      if (!exes.length && existsSync(install)) exes.push(...listExeNames(install))
      const key = clean(item?.AppName || label).toLowerCase().replace(/[^\w]+/g, '-')
      const id = `epic.${key || label.toLowerCase().replace(/[^\w]+/g, '-')}`
      if (seen.has(id)) continue
      const app = appEntry({
        id, label, exeNames: exes, installDir: install, source: 'epic-library',
        confidence: exes.length ? 0.87 : 0.78,
        aliases: [basename(install)],
      })
      if (!app) continue
      seen.add(id)
      out.push(app)
    }
  }
  log(`Epic 游戏库：${out.length} 条（${roots.length} 个根目录）`)
  return out
}

/**
 * 本地游戏库总入口：每个平台一个 provider，坏一个不影响其他。
 * 以后加 GOG / Xbox / 绿色版目录，只需要往 providers 里加一项。
 */
export function scanGameLibraries(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const providers = Array.isArray(opts.providers) && opts.providers.length
    ? opts.providers
    : [
      { id: 'steam', scan: scanSteamLibrary },
      { id: 'epic', scan: scanEpicLibrary },
    ]
  const out = []
  const seenId = new Set()
  const seenName = new Set()
  for (const provider of providers) {
    if (!provider || typeof provider.scan !== 'function') continue
    try {
      const apps = provider.scan({ ...opts, ...(opts[provider.id] && typeof opts[provider.id] === 'object' ? opts[provider.id] : {}) })
      for (const app of Array.isArray(apps) ? apps : []) {
        if (!app || !app.id) continue
        const nameKey = normName(app.label)
        if (seenId.has(app.id) || (nameKey && seenName.has(nameKey))) continue
        seenId.add(app.id)
        if (nameKey) seenName.add(nameKey)
        out.push(app)
      }
    } catch (e) {
      log(`游戏库 provider ${provider.id} 失败（不影响其他）：` + String(e?.message || e))
    }
  }
  log(`本地游戏库合计：${out.length} 条（${providers.length} 个来源）`)
  return out
}
