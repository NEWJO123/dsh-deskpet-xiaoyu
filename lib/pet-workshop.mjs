/**
 * dsh-deskpet-xiaoyu —— 创意工坊（1.0 静态工坊）
 * ============================================================================
 *
 * 是什么：一份 JSON 索引 + 一堆 .dshpet 包，插件读索引、按需下载、验货后安装。
 * 没有服务器、没有账号、没有审核后台 —— 索引就在仓库里，包走 Releases。
 *
 * 🔴 这个文件只做四件事，别往里塞别的：
 *   ① 读索引（远端 → 缓存 → 包内置兜底，三级）
 *   ② 列表（搜索/标签/排序 + 本地安装状态）
 *   ③ 安装（URL 策略 → 大小 → 哈希 → 预检 → skins.install）
 *   ④ 导出（转发给 skins.exportSkin，不另写打包）
 *
 * 🔴 安全底线（每一条都有测试盯着）：
 *   · 只允许 https；拒绝 http/file/ftp、拒绝本机与内网地址、重定向 ≤ 3 次
 *   · 索引 ≤ 2MB / ≤ 200 条；包 ≤ 50MB；总超时 60 秒
 *   · 索引里没有 sha256 的条目**拒绝安装**（宁可装不上，也不装一个验不了的包）
 *   · 包里 id / version 必须和索引一致
 *   · 安装仍然走 skins.install() 的路径安全 + 扩展名白名单，这里不重复实现
 *
 * ⚠️ 这个模块**不发网络请求**除非调用方显式要（list/install/refresh）；
 *    status() 只读缓存，绝不联网 —— 面板每 8 秒 pull() 不会打到工坊。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { inspectPackage, BUILTIN_ID } from './pet-skin.mjs'

export const WORKSHOP_SCHEMA = 'deskpet-workshop/v1'
/** 索引默认地址（仓库 raw）。配置项能覆盖，见 index.js。 */
export const DEFAULT_INDEX_URL = 'https://raw.githubusercontent.com/NEWJO123/dsh-deskpet-xiaoyu/main/workshop/index.json'

const MAX_INDEX_BYTES = 2 * 1024 * 1024
const MAX_ITEMS = 200
const CACHE_TTL_MS = 10 * 60 * 1000
const MAX_PACKAGE_BYTES = 50 * 1024 * 1024
const FETCH_TIMEOUT_MS = 60 * 1000
const MAX_REDIRECTS = 3
export const LICENSES = ['CC0', 'CC-BY-4.0', 'CC-BY-NC-4.0', 'All-Rights-Reserved']
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const SHA_RE = /^[0-9a-f]{64}$/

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

/* ── 索引归一化 ─────────────────────────────────────────────────────── */
const text = (v, max) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max)
const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** 一条索引能不能信：字段不合规就丢掉这一条（不整份拒绝，别让一条坏数据毁掉整张表）。 */
function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = String(raw.id || '').trim()
  if (!ID_RE.test(id) || id === BUILTIN_ID) return null
  const name = text(raw.name, 80)
  if (!name) return null
  const version = text(raw.version, 32) || '0.0.0'
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => text(t, 12)).filter(Boolean))].slice(0, 5)
    : []
  const license = LICENSES.includes(String(raw.license || '')) ? String(raw.license) : 'All-Rights-Reserved'
  const bytes = Number(raw.bytes)
  return {
    id,
    name,
    author: text(raw.author, 40),
    version,
    description: oneLine(raw.description, 500),
    tags,
    license,
    previewUrl: text(raw.previewUrl, 500),
    downloadUrl: text(raw.downloadUrl, 500),
    sha256: String(raw.sha256 || '').toLowerCase(),
    bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0,
    canvas: Number(raw.canvas) > 0 ? Math.round(Number(raw.canvas)) : 0,
    minPluginVersion: text(raw.minPluginVersion, 32),
    blocked: raw.blocked === true,
    createdAt: text(raw.createdAt, 40),
    updatedAt: text(raw.updatedAt, 40),
  }
}

export function normalizeIndex(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const items = Array.isArray(r.items) ? r.items : null
  if (!items) throw new Error('工坊索引格式不对（缺 items 数组）')
  const out = []
  const seen = new Set()
  let dropped = 0
  for (const it of items) {
    const n = normalizeItem(it)
    if (!n || seen.has(n.id)) { dropped++; continue }
    seen.add(n.id)
    out.push(n)
    if (out.length >= MAX_ITEMS) break
  }
  return { schema: WORKSHOP_SCHEMA, updatedAt: text(r.updatedAt, 40), items: out, dropped }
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
  const doFetch = (...args) => (typeof fetchImpl === 'function' ? fetchImpl(...args) : fetch(...args))

  const readCache = () => {
    try {
      const j = JSON.parse(readFileSync(cacheFile(), 'utf8'))
      if (!j || j.schema !== WORKSHOP_SCHEMA || !Array.isArray(j.items)) return null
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
      return normalizeIndex(JSON.parse(readFileSync(bundledFile(), 'utf8')))
    } catch { return { schema: WORKSHOP_SCHEMA, updatedAt: '', items: [], dropped: 0 } }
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
   * 返回 { index, source: 'remote'|'cache'|'bundled', fetchedAt, stale, staleMinutes, reason }
   */
  const loadIndex = async ({ force = false } = {}) => {
    const cached = memory || readCache()
    const age = cached && cached.fetchedAt ? now() - Number(cached.fetchedAt) : Infinity
    if (!force && cached && age >= 0 && age < CACHE_TTL_MS) {
      memory = cached
      return { index: cached, source: 'cache', fetchedAt: Number(cached.fetchedAt), stale: false, staleMinutes: 0, reason: '' }
    }
    try {
      const r = await fetchRemoteIndex()
      if (r.notModified && cached) {
        const merged = { ...cached, fetchedAt: now() }
        writeCache(merged)
        memory = merged
        return { index: merged, source: 'cache', fetchedAt: Number(merged.fetchedAt), stale: false, staleMinutes: 0, reason: '远端说没变（304）' }
      }
      const payload = { ...r.index, fetchedAt: now(), etag: r.etag || '', source: 'remote' }
      writeCache(payload)
      memory = payload
      return { index: payload, source: 'remote', fetchedAt: Number(payload.fetchedAt), stale: false, staleMinutes: 0, reason: '' }
    } catch (e) {
      const reason = String((e && e.message) || e)
      if (cached) {
        memory = cached
        const mins = cached.fetchedAt ? Math.max(0, Math.round((now() - Number(cached.fetchedAt)) / 60000)) : 0
        log('工坊连不上，用缓存：' + reason)
        return { index: cached, source: 'cache', fetchedAt: Number(cached.fetchedAt) || 0, stale: true, staleMinutes: mins, reason }
      }
      const bundled = readBundled()
      log('工坊连不上，用内置清单：' + reason)
      return { index: bundled, source: 'bundled', fetchedAt: 0, stale: true, staleMinutes: 0, reason }
    }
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

  /**
   * 列表。q 匹配名/作者/标签；tag 精确匹配；sort=newest|name。
   * 返回里每条带 installState，面板直接用。
   */
  const list = async ({ q = '', tag = '', sort = 'newest', force = false } = {}) => {
    const loaded = await loadIndex({ force })
    const local = localMap()
    const needle = String(q || '').trim().toLowerCase()
    const wantTag = String(tag || '').trim()
    let items = loaded.index.items.map((it) => ({
      ...it,
      installState: installStateOf(it, local),
      installedVersion: (local.get(it.id) || {}).version || '',
    }))
    if (needle) {
      items = items.filter((it) => (it.name + ' ' + it.author + ' ' + it.tags.join(' ')).toLowerCase().includes(needle))
    }
    if (wantTag) items = items.filter((it) => it.tags.includes(wantTag))
    if (sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    else items.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
    return {
      ok: true,
      items,
      total: items.length,
      source: loaded.source,
      stale: loaded.stale,
      staleMinutes: loaded.staleMinutes,
      reason: loaded.reason,
      updatedAt: loaded.index.updatedAt || '',
      fetchedAt: loaded.fetchedAt,
      currentVersion,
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
    if (!item.downloadUrl) throw new Error('工坊索引里没有这张卡的下载地址')

    const buf = await download(item.downloadUrl)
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
    if (setCurrent) {
      try { skins.use(key) } catch (e) { log('装好了但切不过去（不影响安装）：' + String((e && e.message) || e)) }
    }
    log('工坊安装成功 ' + key + ' ' + item.version + '（' + buf.length + ' 字节）')
    return { ok: true, id: key, version: item.version, bytes: buf.length, sha256: sha, skin, setCurrent: Boolean(setCurrent) }
  }

  /** 导出本地形象（转发给 skins.exportSkin，不在这重写打包）。 */
  const exportSkin = (id) => skins.exportSkin(id)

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
      currentVersion,
      licenses: LICENSES,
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
      updatedAt: loaded.index.updatedAt || '',
    }
  }

  return { status, list, install, refresh, exportSkin, loadIndex, cacheFile, bundledFile, indexUrl, currentVersion }
}