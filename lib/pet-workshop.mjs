/**
 * dsh-deskpet-xiaoyu —— 创意工坊（2.0）
 * ============================================================================
 *
 * 是什么：一份 JSON 索引 + 一堆 .dshpet 包，插件读索引、按需下载、验货后安装。
 * 没有服务器、没有账号、没有审核后台 —— 索引就在仓库里，包走仓库/Release。
 *
 * 2.0 比 1.0 多了：
 *   ① 索引 v2（分类 / 一句话 / 长文 / 多图 / 版本记录 / 精选）—— 老 v1 索引照样能读
 *   ② 本机内容源（stateDir/workshop/local/）：只在本机显示的演示/离线内容，不上传
 *   ③ 安装记录（stateDir/workshop/installed.json）：已安装页 / 更新 / 卸载
 *   ④ 列表支持 分类 / 标签多选 / 推荐·最新·名称 排序 + 分类/标签统计
 *   ⑤ 详情（含相关推荐）与卸载
 *
 * 🔴 这个文件只做五件事，别往里塞别的：
 *   ① 读索引（远端 → 缓存 → 包内置兜底，再合并本机内容）
 *   ② 列表 / 详情（搜索/分类/标签/排序 + 本地安装状态）
 *   ③ 安装（URL 策略 → 大小 → 哈希 → 预检 → skins.install → 记一笔）
 *   ④ 已安装 / 卸载
 *   ⑤ 导出（转发给 skins.exportSkin，不另写打包）
 *
 * 🔴 安全底线（每一条都有测试盯着）：
 *   · 远端只允许 https；拒绝 http/file/ftp、拒绝本机与内网地址、重定向 ≤ 3 次
 *   · 本机内容只读 stateDir/workshop/local/ 里的文件，文件名只认 basename，不能跳目录
 *   · 索引 ≤ 2MB / ≤ 200 条；包 ≤ 50MB；总超时 60 秒
 *   · 索引里没有 sha256 的条目**拒绝安装**（宁可装不上，也不装一个验不了的包）
 *   · 包里 id / version 必须和索引一致
 *   · 安装仍然走 skins.install() 的路径安全 + 扩展名白名单，这里不重复实现
 *   · 长文/截图只收安全字段：截图只认 https（本机内容允许 /api/deskpet/pet/ 同源图），
 *     链接只认 https；不存 HTML、不执行任何东西
 *
 * ⚠️ 这个模块**不发网络请求**除非调用方显式要（list/install/refresh/installed）；
 *    status() 只读缓存，绝不联网 —— 面板每 8 秒 pull() 不会打到工坊。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, basename, resolve, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { inspectPackage, BUILTIN_ID } from './pet-skin.mjs'

export const WORKSHOP_SCHEMA = 'deskpet-workshop/v2'
export const LEGACY_SCHEMA = 'deskpet-workshop/v1'
export const INSTALLED_SCHEMA = 'deskpet-workshop-installed/v1'
/** 索引默认地址（仓库 raw）。配置项能覆盖，见 index.js。 */
export const DEFAULT_INDEX_URL = 'https://raw.githubusercontent.com/NEWJO123/dsh-deskpet-xiaoyu/main/workshop/index.json'

const MAX_INDEX_BYTES = 2 * 1024 * 1024
const MAX_ITEMS = 200
const CACHE_TTL_MS = 10 * 60 * 1000
const MAX_PACKAGE_BYTES = 50 * 1024 * 1024
const FETCH_TIMEOUT_MS = 60 * 1000
const MAX_REDIRECTS = 3
export const LICENSES = ['CC0', 'CC-BY-4.0', 'CC-BY-NC-4.0', 'All-Rights-Reserved']
/** 分类是**固定枚举**（面板按它出胶囊）；未知分类一律归 other。 */
export const CATEGORIES = [
  { id: 'healing', label: '治愈' },
  { id: 'funny', label: '搞怪' },
  { id: 'anime', label: '二次元' },
  { id: 'guofeng', label: '国风' },
  { id: 'original', label: '原创' },
  { id: 'other', label: '其他' },
]
export const SORTS = ['recommend', 'newest', 'name']
const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id))
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.label]))
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const SHA_RE = /^[0-9a-f]{64}$/
const LOCAL_FILE_RE = /^[a-z0-9][a-z0-9._-]{0,120}\.dshpet$/i
const MEDIA_FILE_RE = /^[a-z0-9][a-z0-9._-]{0,120}\.(png|jpe?g|webp)$/i

/* ── 版本比较：只比数字段，1.0 == 1.0.0 ─────────────────────────────── */
const versionParts = (v) => String(v || '').trim().replace(/^v/i, '').split(/[.+-]/).slice(0, 4).map((x) => parseInt(x, 10) || 0)
export function compareVersions(a, b) {
  const pa = versionParts(a)
  const pb = versionParts(b)
  for (let i = 0; i < 4; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

/* ── 地址策略 ───────────────────────────────────────────────────────── */
const isPrivateV4 = (ip) => {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true
  if (p[0] === 169 && p[1] === 254) return true
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true
  if (p[0] === 192 && p[1] === 168) return true
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true
  return false
}
const isPrivateHost = (hostRaw) => {
  const host = String(hostRaw || '').toLowerCase()
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  const bare = host.replace(/^\[/, '').replace(/\]$/, '')
  const kind = isIP(bare)
  if (kind === 4) return isPrivateV4(bare)
  if (kind === 6) {
    if (bare === '::1' || bare === '::') return true
    if (bare.startsWith('fe80') || bare.startsWith('fc') || bare.startsWith('fd')) return true
    if (bare.startsWith('::ffff:')) {
      const tail = bare.slice(7)
      if (isIP(tail) === 4) return isPrivateV4(tail)
    }
  }
  return false
}
/** 工坊只允许公网 https；不合格就抛人话（下载/索引两条路共用）。 */
export function assertWorkshopUrl(raw, what = '地址') {
  let u
  try { u = new URL(String(raw || '')) } catch { throw new Error(what + '不是合法网址：' + String(raw || '(空)')) }
  if (u.protocol !== 'https:') throw new Error(what + '必须是 https（拒绝 http/file/ftp）')
  if (u.username || u.password) throw new Error(what + '不能带账号密码')
  if (isPrivateHost(u.hostname)) throw new Error(what + '不能指向本机或内网：' + u.hostname)
  return u
}

/* ── 字段清洗 ───────────────────────────────────────────────────────── */
const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const textBlock = (v, max) => String(v ?? '')
  .replace(/\r\n?/g, '\n')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .trim()
  .slice(0, max)
/** 图片/链接地址：只认 https；本机内容额外允许同源 /api/deskpet/pet/ 路径。 */
const safeAssetUrl = (raw, local = false) => {
  const s = String(raw ?? '').trim().slice(0, 500)
  if (!s) return ''
  if (local && s.startsWith('/api/deskpet/pet/') && !s.includes('..') && !s.includes('\\')) return s
  try { return assertWorkshopUrl(s, '图片地址').toString() } catch { return '' }
}
const safeLink = (raw) => {
  const s = String(raw ?? '').trim().slice(0, 500)
  if (!s) return ''
  try { return assertWorkshopUrl(s, '链接').toString() } catch { return '' }
}
const safeLocalFile = (raw) => {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (s !== basename(s)) return ''
  if (!LOCAL_FILE_RE.test(s)) return ''
  return s
}
const normalizeScreenshots = (raw, previewUrl, local) => {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  for (const s of list) {
    if (out.length >= 6) break
    const url = safeAssetUrl(typeof s === 'string' ? s : (s && s.url), local)
    if (!url) continue
    const caption = oneLine((s && s.caption) || '', 60)
    if (out.some((x) => x.url === url)) continue
    out.push({ url, caption })
  }
  /* 封面永远排第一（作者没把它写进 screenshots 时补上），详情页轮播才完整。 */
  if (previewUrl && !out.some((x) => x.url === previewUrl)) out.unshift({ url: previewUrl, caption: '' })
  return out.slice(0, 6)
}
const normalizeVersions = (raw, fallback) => {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  for (const v of list) {
    if (out.length >= 20) break
    if (!v || typeof v !== 'object') continue
    const version = oneLine(v.version, 32)
    if (!version) continue
    if (out.some((x) => x.version === version)) continue
    const bytes = Number(v.bytes)
    out.push({
      version,
      date: oneLine(v.date || v.publishedAt || '', 40),
      changelog: textBlock(v.changelog || v.notes || '', 2000),
      downloadUrl: String(v.downloadUrl || '').trim().slice(0, 500),
      sha256: String(v.sha256 || '').toLowerCase(),
      bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0,
    })
  }
  if (!out.length && fallback) {
    out.push({
      version: fallback.version,
      date: fallback.updatedAt || fallback.createdAt || '',
      changelog: '',
      downloadUrl: fallback.downloadUrl || '',
      sha256: fallback.sha256 || '',
      bytes: fallback.bytes || 0,
    })
  }
  return out
}

/**
 * 一条索引能不能信：字段不合规就丢掉这一条（不整份拒绝，别让一条坏数据毁掉整张表）。
 * @param {object} raw
 * @param {{local?: boolean}} [opts] local=true 时允许本机文件与同源图片路径
 */
function normalizeItem(raw, opts = {}) {
  const local = Boolean(opts.local)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = String(raw.id || '').trim()
  if (!ID_RE.test(id) || id === BUILTIN_ID) return null
  const name = oneLine(raw.name, 80)
  if (!name) return null
  const version = oneLine(raw.version, 32) || '0.0.0'
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => oneLine(t, 12)).filter(Boolean))].slice(0, 5)
    : []
  const license = LICENSES.includes(String(raw.license || '')) ? String(raw.license) : 'All-Rights-Reserved'
  const bytes = Number(raw.bytes)
  const category = CATEGORY_IDS.has(String(raw.category || '')) ? String(raw.category) : 'other'
  const previewUrl = safeAssetUrl(raw.previewUrl, local)
  const shortDescription = oneLine(raw.shortDescription || raw.description || '', 100)
  const description = textBlock(raw.description || '', 4000)
  const updatedAt = oneLine(raw.updatedAt, 40)
  const createdAt = oneLine(raw.createdAt, 40)
  const downloadUrl = String(raw.downloadUrl || '').trim().slice(0, 500)
  const sha256 = String(raw.sha256 || '').toLowerCase()
  const item = {
    id,
    name,
    author: oneLine(raw.author, 40),
    authorUrl: safeLink(raw.authorUrl),
    version,
    category,
    tags,
    shortDescription,
    description,
    license,
    previewUrl,
    screenshots: [],
    downloadUrl,
    localFile: local ? safeLocalFile(raw.localFile) : '',
    sha256,
    bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0,
    canvas: Number(raw.canvas) > 0 ? Math.round(Number(raw.canvas)) : 0,
    minPluginVersion: oneLine(raw.minPluginVersion, 32),
    blocked: raw.blocked === true,
    featured: raw.featured === true,
    createdAt,
    updatedAt,
    versions: [],
  }
  item.screenshots = normalizeScreenshots(raw.screenshots, previewUrl, local)
  item.versions = normalizeVersions(raw.versions, item)
  return item
}

export function normalizeIndex(raw, opts = {}) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const items = Array.isArray(r.items) ? r.items : null
  if (!items) throw new Error('工坊索引格式不对（缺 items 数组）')
  const out = []
  const seen = new Set()
  let dropped = 0
  for (const it of items) {
    const n = normalizeItem(it, opts)
    if (!n || seen.has(n.id)) { dropped++; continue }
    seen.add(n.id)
    out.push(n)
    if (out.length >= MAX_ITEMS) break
  }
  return { schema: WORKSHOP_SCHEMA, updatedAt: oneLine(r.updatedAt, 40), items: out, dropped }
}

/* ── 主入口 ─────────────────────────────────────────────────────────── */
/**
 * @param {object} o
 * @param {string} o.stateDir   状态目录（缓存写 stateDir/workshop/）
 * @param {string} o.pluginDir  插件目录（内置兜底清单读 pluginDir/workshop/index.json）
 * @param {object} o.skins      createSkins() 的返回值
 * @param {string} o.currentVersion 当前插件版本（比 minPluginVersion）
 * @param {Function} [o.log]
 * @param {string} [o.indexUrl]  覆盖索引地址
 * @param {Function} [o.fetchImpl] 注入 fetch（离线单测用）
 */
export function createWorkshop({
  stateDir, pluginDir, skins, currentVersion = '0.0.0', log = () => { },
  indexUrl = DEFAULT_INDEX_URL, fetchImpl = null, now = () => Date.now(),
} = {}) {
  if (!skins) throw new Error('创意工坊需要形象库（skins）')
  const cacheDir = () => join(stateDir, 'workshop')
  const cacheFile = () => join(cacheDir(), 'index-cache.json')
  const bundledFile = () => join(pluginDir, 'workshop', 'index.json')
  const localDir = () => join(cacheDir(), 'local')
  const localIndexFile = () => join(localDir(), 'index.json')
  const localPackagesDir = () => join(localDir(), 'packages')
  const localMediaDir = () => join(localDir(), 'media')
  const installedFile = () => join(cacheDir(), 'installed.json')
  const doFetch = (...args) => (typeof fetchImpl === 'function' ? fetchImpl(...args) : fetch(...args))

  const readCache = () => {
    try {
      const j = JSON.parse(readFileSync(cacheFile(), 'utf8'))
      if (!j || (j.schema !== WORKSHOP_SCHEMA && j.schema !== LEGACY_SCHEMA) || !Array.isArray(j.items)) return null
      return j
    } catch { return null }
  }
  const writeCache = (payload) => {
    try {
      mkdirSync(cacheDir(), { recursive: true })
      writeFileSync(cacheFile(), JSON.stringify(payload), 'utf8')
      return true
    } catch (e) {
      log('工坊缓存写不进（不影响使用）：' + String((e && e.message) || e))
      return false
    }
  }
  const readBundled = () => {
    try {
      const j = normalizeIndex(JSON.parse(readFileSync(bundledFile(), 'utf8')))
      return j
    } catch { return { schema: WORKSHOP_SCHEMA, updatedAt: '', items: [], dropped: 0 } }
  }
  /** 本机内容源：只读 stateDir/workshop/local/index.json；读不到就当没有（不报错）。 */
  const readLocalItems = () => {
    try {
      const j = JSON.parse(readFileSync(localIndexFile(), 'utf8'))
      const norm = normalizeIndex(j, { local: true })
      return norm.items.map((it) => ({ ...it, local: true, origin: 'local' }))
    } catch { return [] }
  }
  /** 把本机条目并进来（同 id 时远端优先，本机不覆盖线上）。 */
  const withLocal = (index, source) => {
    const localItems = readLocalItems()
    if (!localItems.length) return { index, localCount: 0 }
    const seen = new Set(index.items.map((x) => x.id))
    const base = index.items.map((it) => ({
      ...it,
      local: false,
      origin: source === 'bundled' ? 'bundled' : 'remote',
    }))
    const merged = [...base]
    for (const li of localItems) {
      if (seen.has(li.id)) continue
      seen.add(li.id)
      merged.push(li)
    }
    return { index: { ...index, items: merged }, localCount: localItems.length }
  }

  /** 拉远端索引。成功回 { index, etag }；304 回 { notModified: true }。 */
  const fetchRemoteIndex = async () => {
    assertWorkshopUrl(indexUrl, '工坊索引地址')
    const cache = readCache()
    const headers = { accept: 'application/json' }
    if (cache && cache.etag) headers['if-none-match'] = String(cache.etag)
    let current = indexUrl
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (hop > 0) assertWorkshopUrl(current, '工坊索引跳转地址')
      const res = await doFetch(current, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (res.status === 304) return { notModified: true }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        if (!loc) throw new Error('索引地址重定向但没给目标')
        current = new URL(loc, current).toString()
        continue
      }
      if (!res.ok) throw new Error('索引拉取失败：HTTP ' + res.status)
      const len = Number(res.headers.get('content-length') || 0)
      if (len > MAX_INDEX_BYTES) throw new Error('工坊索引太大（> 2MB）')
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > MAX_INDEX_BYTES) throw new Error('工坊索引太大（> 2MB）')
      let parsed
      try { parsed = JSON.parse(buf.toString('utf8')) } catch { throw new Error('工坊索引不是合法 JSON') }
      const index = normalizeIndex(parsed)
      return { index, etag: res.headers.get('etag') || '' }
    }
    throw new Error('索引重定向太多次（最多 ' + MAX_REDIRECTS + ' 次）')
  }

  let memory = null   // 本进程内最近一次成功的索引（省得每次切页签都读盘）

  /**
   * 拿索引。force=true 强制拉远端。
   * 返回 { index, source: 'remote'|'cache'|'bundled', fetchedAt, stale, staleMinutes, reason, localCount }
   */
  const loadIndex = async ({ force = false } = {}) => {
    const cached = memory || readCache()
    const age = cached && cached.fetchedAt ? now() - Number(cached.fetchedAt) : Infinity
    if (!force && cached && age >= 0 && age < CACHE_TTL_MS) {
      memory = cached
      const m = withLocal(cached, 'cache')
      return { index: m.index, source: 'cache', fetchedAt: Number(cached.fetchedAt), stale: false, staleMinutes: 0, reason: '', localCount: m.localCount }
    }
    try {
      const r = await fetchRemoteIndex()
      if (r.notModified && cached) {
        const merged = { ...cached, fetchedAt: now() }
        writeCache(merged)
        memory = merged
        const m = withLocal(merged, 'cache')
        return { index: m.index, source: 'cache', fetchedAt: Number(merged.fetchedAt), stale: false, staleMinutes: 0, reason: '远端说没变（304）', localCount: m.localCount }
      }
      const payload = { ...r.index, fetchedAt: now(), etag: r.etag || '', source: 'remote' }
      writeCache(payload)
      memory = payload
      const m = withLocal(payload, 'remote')
      return { index: m.index, source: 'remote', fetchedAt: Number(payload.fetchedAt), stale: false, staleMinutes: 0, reason: '', localCount: m.localCount }
    } catch (e) {
      const reason = String((e && e.message) || e)
      if (cached) {
        memory = cached
        const mins = cached.fetchedAt ? Math.max(0, Math.round((now() - Number(cached.fetchedAt)) / 60000)) : 0
        log('工坊连不上，用缓存：' + reason)
        const m = withLocal(cached, 'cache')
        return { index: m.index, source: 'cache', fetchedAt: Number(cached.fetchedAt) || 0, stale: true, staleMinutes: mins, reason, localCount: m.localCount }
      }
      const bundled = readBundled()
      log('工坊连不上，用内置清单：' + reason)
      const m = withLocal(bundled, 'bundled')
      return { index: m.index, source: 'bundled', fetchedAt: 0, stale: true, staleMinutes: 0, reason, localCount: m.localCount }
    }
  }

  const currentSkinId = () => {
    try {
      const hit = skins.list().find((s) => s && s.current)
      return (hit && hit.id) || 'builtin'
    } catch { return 'builtin' }
  }

  /** 本地装了没、要不要更新、插件够不够新。 */
  const installStateOf = (item, localIdMap) => {
    if (item.blocked) return 'blocked'
    const local = localIdMap.get(item.id)
    if (!local) {
      if (item.minPluginVersion && compareVersions(currentVersion, item.minPluginVersion) < 0) return 'tooNew'
      return 'install'
    }
    const lv = String(local.version || '0.0.0')
    return compareVersions(item.version, lv) > 0 ? 'update' : 'installed'
  }

  const localMap = () => {
    const m = new Map()
    try {
      for (const s of skins.list()) if (s && s.id && !s.builtin) m.set(s.id, s)
    } catch (e) { log('读本地形象失败（工坊列表照常）：' + String((e && e.message) || e)) }
    return m
  }

  const decorate = (item, local, currentId) => ({
    ...item,
    installState: installStateOf(item, local),
    installedVersion: (local.get(item.id) || {}).version || '',
    isCurrent: item.id === currentId,
  })

  const catLabel = (id) => CATEGORY_LABEL[id] || '其他'

  /**
   * 列表。q 匹配名/作者/标签/一句话；category 分类；tags 多选（命中任一）；
   * tag 单标签（1.0 兼容）；sort=recommend|newest|name。
   * 返回里每条带 installState / installedVersion / isCurrent，面板直接用。
   */
  const list = async ({ q = '', tag = '', tags = [], category = '', sort = 'newest', force = false } = {}) => {
    const loaded = await loadIndex({ force })
    const local = localMap()
    const currentId = currentSkinId()
    const needle = String(q || '').trim().toLowerCase()
    const tokens = needle.split(/\s+/).filter(Boolean)
    const wantCat = String(category || '').trim()
    const tagList = (Array.isArray(tags) ? tags : String(tags || '').split(/[,，]/)).map((t) => String(t || '').trim()).filter(Boolean)
    if (tag) tagList.push(String(tag).trim())
    const all = loaded.index.items.map((it) => decorate(it, local, currentId))

    /* 分类/标签统计（基于全量，不随当前筛选变来变去，按钮不跳）。 */
    const catCounts = new Map()
    const tagCounts = new Map()
    for (const it of all) {
      catCounts.set(it.category, (catCounts.get(it.category) || 0) + 1)
      for (const t of it.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1)
    }

    let items = all
    if (tokens.length) {
      items = items.filter((it) => {
        const hay = [it.name, it.author, it.tags.join(' '), it.shortDescription, catLabel(it.category)].join(' ').toLowerCase()
        return tokens.every((t) => hay.includes(t))
      })
    }
    if (wantCat && wantCat !== 'all') items = items.filter((it) => it.category === wantCat)
    if (tagList.length) items = items.filter((it) => tagList.some((t) => it.tags.includes(t)))

    const sortKey = SORTS.includes(sort) ? sort : 'newest'
    const byUpdated = (a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
    if (sortKey === 'name') items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    else if (sortKey === 'recommend') {
      items.sort((a, b) => (Number(b.featured) - Number(a.featured)) || byUpdated(a, b) || a.name.localeCompare(b.name, 'zh-CN'))
    } else items.sort((a, b) => String(b.createdAt || b.updatedAt || '').localeCompare(String(a.createdAt || a.updatedAt || '')) || byUpdated(a, b))

    const featuredItems = all.filter((it) => it.featured && !it.blocked).slice(0, 3)
    return {
      ok: true,
      items,
      total: items.length,
      allTotal: all.length,
      facets: {
        categories: CATEGORIES.map((c) => ({ id: c.id, label: c.label, count: catCounts.get(c.id) || 0 })).filter((c) => c.count > 0),
        tags: [...tagCounts.entries()].map(([t, count]) => ({ tag: t, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN')).slice(0, 16),
      },
      featuredItems,
      source: loaded.source,
      stale: loaded.stale,
      staleMinutes: loaded.staleMinutes,
      reason: loaded.reason,
      updatedAt: loaded.index.updatedAt || '',
      fetchedAt: loaded.fetchedAt,
      currentVersion,
      currentSkinId: currentId,
      localCount: loaded.localCount,
    }
  }

  /** 单张详情 + 相关推荐（同分类或同标签，最多 3 张）。 */
  const getItem = async (id, { force = false } = {}) => {
    const key = String(id || '').trim()
    if (!key) throw new Error('要查哪张形象？id 不能为空')
    const loaded = await loadIndex({ force })
    const local = localMap()
    const currentId = currentSkinId()
    const all = loaded.index.items.map((it) => decorate(it, local, currentId))
    const item = all.find((it) => it.id === key)
    if (!item) throw new Error('工坊里没有这个形象：' + key + '（可能刚下架，点「刷新」再试）')
    const related = all
      .filter((it) => it.id !== key && !it.blocked)
      .map((it) => ({ it, score: (it.category === item.category ? 2 : 0) + it.tags.filter((t) => item.tags.includes(t)).length }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || String(b.it.updatedAt || '').localeCompare(String(a.it.updatedAt || '')))
      .slice(0, 3)
      .map((x) => x.it)
    return {
      ok: true, item, related,
      source: loaded.source, stale: loaded.stale, staleMinutes: loaded.staleMinutes, reason: loaded.reason,
      currentVersion, currentSkinId: currentId, localCount: loaded.localCount,
    }
  }

  /** 按 URL 下载，边下边卡大小；重定向每次重新过地址策略。 */
  const download = async (rawUrl) => {
    let current = rawUrl
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      assertWorkshopUrl(current, '下载地址')
      const res = await doFetch(current, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        if (!loc) throw new Error('下载地址重定向但没给目标')
        current = new URL(loc, current).toString()
        continue
      }
      if (!res.ok) throw new Error('下载失败：HTTP ' + res.status)
      const len = Number(res.headers.get('content-length') || 0)
      if (len > MAX_PACKAGE_BYTES) throw new Error('这个包太大（' + Math.round(len / 1048576) + 'MB，上限 50MB）')
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > MAX_PACKAGE_BYTES) throw new Error('这个包太大（上限 50MB）')
      return buf
    }
    throw new Error('下载重定向太多次（最多 ' + MAX_REDIRECTS + ' 次）')
  }

  /* ── 安装记录（已安装页 / 更新 / 卸载都靠它） ─────────────────────── */
  const readInstalled = () => {
    try {
      const j = JSON.parse(readFileSync(installedFile(), 'utf8'))
      if (j && j.schema === INSTALLED_SCHEMA && j.items && typeof j.items === 'object') return j
    } catch { /* 没有记录 */ }
    return { schema: INSTALLED_SCHEMA, items: {} }
  }
  const writeInstalled = (payload) => {
    try {
      mkdirSync(cacheDir(), { recursive: true })
      writeFileSync(installedFile(), JSON.stringify(payload, null, 2), 'utf8')
    } catch (e) { log('安装记录写不进（不影响已装形象）：' + String((e && e.message) || e)) }
  }
  const recordInstalled = (item) => {
    const j = readInstalled()
    j.items[item.id] = {
      id: item.id,
      name: item.name,
      version: item.version,
      author: item.author,
      origin: item.local ? 'local' : 'remote',
      installedAt: now(),
    }
    writeInstalled(j)
  }
  const forgetInstalled = (id) => {
    const j = readInstalled()
    if (j.items[id]) {
      delete j.items[id]
      writeInstalled(j)
    }
  }

  /** 读本机包（本机内容源）。只认 basename，不跳目录。 */
  const readLocalPackage = (item) => {
    const name = safeLocalFile(item.localFile)
    if (!name) throw new Error('本机内容缺包文件名（localFile），装不了')
    const dir = resolve(localPackagesDir())
    const file = resolve(dir, name)
    if (dirname(file) !== dir) throw new Error('本机包路径不安全：' + name)
    if (!existsSync(file)) throw new Error('本机演示包不见了：' + name + '（重新打包一次本机内容）')
    const buf = readFileSync(file)
    if (buf.length > MAX_PACKAGE_BYTES) throw new Error('这个包太大（上限 50MB）')
    return buf
  }

  /**
   * 安装一张工坊形象。
   * @param {string} id
   * @param {object} o  force=覆盖同 id；setCurrent=装完切过去（默认不切）
   */
  const install = async (id, { force = false, setCurrent = false } = {}) => {
    const key = String(id || '').trim()
    if (!key) throw new Error('要安装哪个形象？id 不能为空')
    const loaded = await loadIndex({})
    const item = loaded.index.items.find((it) => it.id === key)
    if (!item) throw new Error('工坊里没有这个形象：' + key + '（可能是刚上架/已下架，点「刷新」再试）')
    if (item.blocked) throw new Error('这个形象已被下架，不能再安装')
    if (item.minPluginVersion && compareVersions(currentVersion, item.minPluginVersion) < 0) {
      throw new Error('这张卡需要更新的桌宠插件（要 ≥ ' + item.minPluginVersion + '，当前 ' + currentVersion + '）')
    }
    if (!SHA_RE.test(item.sha256)) throw new Error('工坊索引里缺这张卡的 sha256，为安全起见拒绝安装（请作者补上）')
    if (!item.downloadUrl && !item.localFile) {
      throw new Error(item.local ? '本机内容缺包文件名（localFile），装不了' : '工坊索引里没有这张卡的下载地址')
    }

    let buf
    if (item.localFile) {
      buf = readLocalPackage(item)
    } else {
      buf = await download(item.downloadUrl)
    }
    if (item.bytes && buf.length !== item.bytes) {
      throw new Error('包大小对不上（索引 ' + item.bytes + ' 字节，实际 ' + buf.length + '）')
    }
    const sha = createHash('sha256').update(buf).digest('hex')
    if (sha !== item.sha256) throw new Error('包内容校验失败（sha256 不匹配）—— 下载可能被截断，重试一次；一直这样就别装')
    let inspected
    try { inspected = inspectPackage(buf) } catch (e) {
      throw new Error('这个包不能用：' + String((e && e.message) || e))
    }
    if (inspected.manifest.id !== item.id) {
      throw new Error('包的 id 和索引不一致（索引 ' + item.id + '，包内 ' + inspected.manifest.id + '）')
    }
    if (compareVersions(inspected.manifest.version, item.version) !== 0) {
      throw new Error('包的版本和索引不一致（索引 ' + item.version + '，包内 ' + (inspected.manifest.version || '(空)') + '）')
    }
    const already = localMap().has(key)
    if (already && !force) throw new Error('已经装过这张卡了（要覆盖请先确认）')
    const skin = skins.install(buf, { force: already })
    recordInstalled(item)
    if (setCurrent) {
      try { skins.use(key) } catch (e) { log('装好了但切不过去（不影响安装）：' + String((e && e.message) || e)) }
    }
    log('工坊安装成功 ' + key + ' ' + item.version + '（' + buf.length + ' 字节' + (item.local ? '，本机' : '') + '）')
    return { ok: true, id: key, version: item.version, bytes: buf.length, sha256: sha, skin, setCurrent: Boolean(setCurrent), origin: item.local ? 'local' : 'remote' }
  }

  /** 已安装列表：只列**从工坊装的**（本机导入的仍在「我的形象」里管理）。 */
  const installed = async ({ force = false } = {}) => {
    const j = readInstalled()
    let localList = []
    try { localList = skins.list() } catch { localList = [] }
    const byId = new Map(localList.filter((s) => s && !s.builtin).map((s) => [s.id, s]))
    let changed = false
    const entries = []
    for (const rec of Object.values(j.items || {})) {
      if (!rec || !rec.id) continue
      const skin = byId.get(rec.id)
      if (!skin) { delete j.items[rec.id]; changed = true; continue }
      entries.push({ ...rec, previewUrl: skin.previewUrl || '', current: Boolean(skin.current) })
    }
    if (changed) writeInstalled(j)

    let loaded = null
    try { loaded = await loadIndex({ force }) } catch { loaded = null }
    const indexById = new Map(((loaded && loaded.index && loaded.index.items) || []).map((it) => [it.id, it]))
    const currentId = currentSkinId()
    const out = entries.map((e) => {
      const latest = indexById.get(e.id) || null
      const hasUpdate = Boolean(latest && !latest.blocked && compareVersions(latest.version, e.version) > 0)
      const latestDecorated = latest ? {
        ...latest,
        local: latest.local === true,
        installState: latest.blocked ? 'blocked' : (hasUpdate ? 'update' : 'installed'),
        installedVersion: e.version || '',
        isCurrent: e.id === currentId,
      } : null
      return {
        id: e.id,
        name: (latest && latest.name) || e.name || e.id,
        version: e.version || (latest && latest.version) || '',
        author: (latest && latest.author) || e.author || '',
        installedAt: e.installedAt || 0,
        origin: e.origin || 'remote',
        previewUrl: (latest && latest.previewUrl) || e.previewUrl || '',
        isCurrent: e.id === currentId,
        inIndex: Boolean(latest),
        blocked: Boolean(latest && latest.blocked),
        latestVersion: latest ? latest.version : '',
        hasUpdate,
        bytes: (latest && latest.bytes) || 0,
        shortDescription: (latest && latest.shortDescription) || '',
        latest: latestDecorated,
      }
    })
    out.sort((a, b) => Number(b.installedAt) - Number(a.installedAt) || a.name.localeCompare(b.name, 'zh-CN'))
    return {
      ok: true, items: out, total: out.length, currentSkinId: currentId,
      source: loaded ? loaded.source : 'bundled',
      stale: loaded ? loaded.stale : false,
      staleMinutes: loaded ? loaded.staleMinutes : 0,
      reason: loaded ? loaded.reason : '',
    }
  }

  /** 卸载：删形象 + 清安装记录。内置小鱼不能卸。 */
  const uninstall = async (id) => {
    const key = String(id || '').trim()
    if (!key) throw new Error('要卸载哪个形象？id 不能为空')
    if (key === BUILTIN_ID) throw new Error('内置小鱼不能卸载（它是兜底）')
    const j = readInstalled()
    const hasRecord = Boolean(j.items[key])
    let listAfter = null
    if (skins.exists(key)) {
      listAfter = skins.remove(key)
    } else if (!hasRecord) {
      throw new Error('没有装这个形象：' + key)
    }
    if (hasRecord) {
      delete j.items[key]
      writeInstalled(j)
    }
    log('工坊卸载 ' + key)
    return { ok: true, id: key, skins: listAfter || skins.list() }
  }

  /** 导出本地形象（转发给 skins.exportSkin，不在这重写打包）。 */
  const exportSkin = (id, opts) => skins.exportSkin(id, opts)

  /** 本机展示图路径（只认 basename + 图片后缀，防跳目录）。 */
  const localMediaPath = (name) => {
    const raw = String(name || '').trim()
    if (!raw || raw !== basename(raw) || !MEDIA_FILE_RE.test(raw)) return ''
    const dir = resolve(localMediaDir())
    const file = resolve(dir, raw)
    if (dirname(file) !== dir) return ''
    return existsSync(file) ? file : ''
  }

  /** 只读状态，**不联网**（面板 8 秒 pull 只碰这个）。 */
  const status = () => {
    const c = memory || readCache()
    const ageMs = c && c.fetchedAt ? now() - Number(c.fetchedAt) : null
    return {
      ok: true,
      configured: Boolean(indexUrl),
      indexUrl,
      source: c ? (c.source || 'cache') : 'bundled',
      fetchedAt: c && c.fetchedAt ? Number(c.fetchedAt) : 0,
      cacheAgeMinutes: ageMs === null ? null : Math.max(0, Math.round(ageMs / 60000)),
      itemCount: c && Array.isArray(c.items) ? c.items.length : readBundled().items.length,
      localCount: readLocalItems().length,
      installedCount: Object.keys(readInstalled().items || {}).length,
      currentVersion,
      licenses: LICENSES,
      categories: CATEGORIES,
    }
  }

  const refresh = async () => {
    const loaded = await loadIndex({ force: true })
    return {
      ok: !loaded.stale || loaded.source !== 'bundled',
      source: loaded.source,
      stale: loaded.stale,
      staleMinutes: loaded.staleMinutes,
      reason: loaded.reason,
      itemCount: loaded.index.items.length,
      localCount: loaded.localCount,
      updatedAt: loaded.index.updatedAt || '',
    }
  }

  return {
    status, list, getItem, install, installed, uninstall, refresh, exportSkin,
    localMediaPath, loadIndex, cacheFile, bundledFile, indexUrl, currentVersion,
    localIndexFile, localPackagesDir, localMediaDir, installedFile,
  }
}
