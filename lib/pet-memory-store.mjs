// lib/pet-memory-store.mjs —— P5 多用户 + 可插拔记忆（MemoryStore）
// ============================================================================
// 目标：
//   ① 用户命名空间：记忆放进 <stateDir>/memory/<safeProfileId>/，
//      换一个 DSH profile 完全是另一份记忆（A 记住的 B 查不到）
//   ② 老布局迁移：<stateDir>/memory/atoms.jsonl 等旧文件首次启动时
//      只复制一次进命名空间（**只复制、不删源**）
//   ③ 可插拔 provider：默认 builtin（本地 vault），可换 http endpoint；
//      任何 provider 失败都自动回退内置，并且只 log 一次（不刷屏）
//   ④ 导出 / 恢复 / 清空：exportAll() / importAll() / clearAll()
//      clearAll 删除前必须用 path.resolve 校验路径在 stateDir 内，绝不误删用户目录
//
// 说明：内置 vault 自己会在传入的 stateDir 下再建 memory/ 子目录，
// 所以 createMemoryStore 的命名空间目录（<stateDir>/memory/<id>/）就是
// vault 的 root，实际数据落在 <stateDir>/memory/<id>/memory/ 下。
// ============================================================================
import {
  copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createMemoryVault } from './pet-memory-vault.mjs?v=26'

export const MEMORY_STORE_SCHEMA = 'deskpet-memory-store/v1'

/** profileId → 安全目录名：只保留 [A-Za-z0-9_-]，最长 64；空则 'default'。 */
export function safeProfileId(id) {
  const s = String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
  return s || 'default'
}

/** 目标路径必须严格位于 base 内（不允许 base 本身）。用于 clearAll 的删除前校验。 */
function assertInside(base, target) {
  const b = resolve(String(base || '.'))
  const t = resolve(String(target || '.'))
  const rel = relative(b, t)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`unsafe-path: ${t} is not inside ${b}`)
  }
  return t
}

/** 递归列出目录里的文件（不跟随符号链接；只用于 clearAll 收集 removed 清单）。 */
function listFiles(dir) {
  const out = []
  const walk = (d) => {
    let entries = []
    try { entries = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      const p = join(d, ent.name)
      if (ent.isDirectory()) { out.push(p); walk(p) }
      else out.push(p)
    }
  }
  walk(dir)
  return out
}

/**
 * 创建 provider。
 * @param {object} config { kind:'builtin' } | { kind:'http', endpoint, token, timeoutMs }
 * @param {object} deps { fetch, profileId }（fetch 可注入，测试不联网）
 * @returns {object} provider 对象；builtin 只有 kind，http 有 remember/recall/forget/profile
 */
export function createProvider(config = {}, deps = {}) {
  const kind = String(config?.kind || 'builtin').toLowerCase()
  if (kind !== 'http') return { kind: 'builtin' }

  const endpoint = String(config.endpoint || '').replace(/\/+$/, '')
  const token = String(config.token || '')
  const timeoutMs = Math.max(1, Number(config.timeoutMs) || 10_000)
  const fetchImpl = deps.fetch || globalThis.fetch
  const profileId = deps.profileId ? safeProfileId(deps.profileId) : ''

  const post = async (path, body = {}) => {
    if (!endpoint || typeof fetchImpl !== 'function') return null
    const payload = profileId ? { profileId, ...(body && typeof body === 'object' ? body : {}) } : body
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null
    let timer = null
    try {
      const headers = { 'Content-Type': 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`
      const fetchPromise = Promise.resolve().then(() => fetchImpl(endpoint + path, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      }))
      let res
      if (ctrl) {
        /* 双保险：既 abort，也用 race 兜住"假 fetch 不理会 abort"的情况。 */
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            try { ctrl.abort() } catch { /* ignore */ }
            reject(new Error('timeout'))
          }, timeoutMs)
        })
        fetchPromise.catch(() => { /* race 已经处理，避免迟到的 rejection 变成 unhandled */ })
        res = await Promise.race([fetchPromise, timeoutPromise])
      } else {
        res = await fetchPromise
      }
      if (!res || res.ok === false) return null
      if (typeof res.status === 'number' && (res.status < 200 || res.status >= 300)) return null
      try { return await res.json() } catch { return null }
    } catch {
      return null
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  return {
    kind: 'http',
    endpoint,
    remember: (input) => post('/remember', input || {}),
    recall: (query, opt) => post('/recall', { query, ...(opt && typeof opt === 'object' ? opt : {}) }),
    forget: (id) => post('/forget', { id }),
    profile: () => post('/profile', {}),
  }
}

/** 老 memory/ 布局迁移到命名空间。只在命名空间不存在/为空时发生，只复制不删源。
 *  用 <memoryRoot>/.legacy-migrated 做全局标记：老数据只归第一个用到它的 profile，
 *  否则源文件保留着，之后每新建一个 profile 都会把同一份老记忆复制一遍 = 串号。 */
function migrateLegacyLayout(stateDir, namespaceDir, profileId, log) {
  const memoryRoot = join(stateDir, 'memory')
  const legacyAtoms = join(memoryRoot, 'atoms.jsonl')
  const marker = join(memoryRoot, '.legacy-migrated')
  if (existsSync(marker)) return false
  if (!existsSync(legacyAtoms)) return false
  let existing = []
  try { existing = readdirSync(namespaceDir) } catch { /* 不存在 */ }
  if (existing.length) {
    /* 命名空间已经有自己的数据：不重复搬老库，但打标记，别让后来的 profile 捡走。 */
    try { writeFileSync(marker, profileId, 'utf8') } catch { }
    return false
  }

  /* 内置 vault 会在 namespaceDir 下再建 memory/，迁移文件必须放进它真正读取的位置。 */
  const vaultDir = join(namespaceDir, 'memory')
  try { mkdirSync(vaultDir, { recursive: true }) } catch { }
  for (const name of ['atoms.jsonl', 'profile.json', 'profile.md']) {
    const src = join(memoryRoot, name)
    if (!existsSync(src)) continue
    try { copyFileSync(src, join(vaultDir, name)) } catch (e) { try { log?.(`[memory-store] migrate ${name} failed: ${e?.message || e}`) } catch { } }
  }
  for (const name of ['episodes', 'thoughts']) {
    const src = join(memoryRoot, name)
    if (!existsSync(src)) continue
    try { cpSync(src, join(vaultDir, name), { recursive: true }) } catch (e) { try { log?.(`[memory-store] migrate ${name}/ failed: ${e?.message || e}`) } catch { } }
  }
  try { mkdirSync(memoryRoot, { recursive: true }); writeFileSync(marker, profileId, 'utf8') } catch { }
  return true
}

/**
 * 创建多用户记忆门面。
 * @param {object} deps { stateDir, profileId, provider, log, now }
 */
export function createMemoryStore(deps = {}) {
  const stateDir = String(deps.stateDir || '.')
  const profileId = safeProfileId(deps.profileId)
  const memoryRoot = join(stateDir, 'memory')
  const namespaceDir = join(memoryRoot, profileId)
  const vaultDir = join(namespaceDir, 'memory')
  const log = typeof deps.log === 'function' ? deps.log : () => {}
  const now = () => {
    try {
      const n = Number(deps.now ? deps.now() : Date.now())
      return Number.isFinite(n) && n > 0 ? n : Date.now()
    } catch { return Date.now() }
  }

  const migrated = migrateLegacyLayout(stateDir, namespaceDir, profileId, log)
  let vault = createMemoryVault({ stateDir: namespaceDir, log, now })
  /* clearAll 之后不立刻重建 vault：目录保持真正清空，下一次写入时才懒重建。 */
  let cleared = false
  const ensureVault = () => {
    if (cleared) {
      vault = createMemoryVault({ stateDir: namespaceDir, log, now })
      cleared = false
    }
    return vault
  }
  const emptyRecall = () => ({ items: [], text: '', stats: {} })
  let provider = deps.provider || null
  if (provider && typeof provider === 'object' && typeof provider.remember !== 'function'
    && typeof provider.recall !== 'function' && typeof provider.forget !== 'function' && provider.kind) {
    provider = createProvider(provider, { fetch: deps.fetch, log, profileId })
  }
  const providerKind = provider ? String(provider.kind || 'custom') : 'builtin'
  const providerHas = (method) => Boolean(provider && providerKind !== 'builtin' && typeof provider[method] === 'function')

  /* provider 失败只提示一次：否则每次 recall 都刷一行日志。 */
  let warned = false
  const warnOnce = (reason) => {
    if (warned) return
    warned = true
    try { log(`[memory-store] provider ${providerKind} failed, fallback to builtin (${reason})`) } catch { }
  }

  /**
   * 调 provider；没有该方法直接走 builtin。失败/返回 null ⇒ 走 builtin。
   * 没有 provider 时保持同步返回（兼容老调用）；有 provider 时返回 Promise。
   */
  const viaProvider = (method, args, fallback) => {
    if (!providerHas(method)) return fallback()
    return (async () => {
      try {
        const r = await provider[method](...args)
        if (r == null) { warnOnce('null'); return fallback() }
        return r
      } catch (e) {
        warnOnce(e?.message || e)
        return fallback()
      }
    })()
  }

  /** 全部记忆（优先 vault.exportAll().atoms，退回 listAtoms；>100 时从 JSONL 补全）。 */
  const allAtoms = () => {
    try {
      if (typeof vault.exportAll === 'function') {
        const r = vault.exportAll()
        if (r && Array.isArray(r.atoms)) return r.atoms.map((a) => ({ ...a }))
      }
    } catch { /* 走下面 */ }
    let list = []
    try { list = vault.listAtoms({ status: 'all', limit: 100000 }) || [] } catch { list = [] }
    /* 旧版 listAtoms 把 limit 夹到 100；大库导出会被截断。
     * 读 atoms.jsonl（一行一条，同 id 后写覆盖前写）补完整，取更全的那份。 */
    try {
      const raw = readFileSync(join(vaultDir, 'atoms.jsonl'), 'utf8')
      const map = new Map()
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try { const a = JSON.parse(line); if (a && a.id) map.set(a.id, a) } catch { /* 坏行跳过 */ }
      }
      if (map.size > (Array.isArray(list) ? list.length : 0)) return [...map.values()]
    } catch { /* 没有文件就返回 list */ }
    return Array.isArray(list) ? list : []
  }

  const remember = (input) => viaProvider('remember', [input], () => { ensureVault(); return vault.remember(input) })
  const recall = (query, opt) => viaProvider('recall', [query, opt], () => (cleared ? emptyRecall() : vault.recall(query, opt)))
  const recallForActivity = (activity, opt) => viaProvider('recallForActivity', [activity, opt], () => (cleared ? emptyRecall() : vault.recallForActivity(activity, opt)))
  const forget = (id) => viaProvider('forget', [id], () => {
    if (cleared) return { ok: false, error: 'not-found' }
    try { if (typeof vault.forget === 'function') return vault.forget(id) } catch { /* ignore */ }
    return vault.deleteAtom(id)
  })

  const profile = () => {
    const fallback = () => {
      if (cleared) return {}
      try { return vault.exportProfile().json } catch { return {} }
    }
    if (!providerHas('profile')) return fallback()
    return (async () => {
      try {
        const r = await provider.profile()
        if (r == null) { warnOnce('null'); return fallback() }
        if (r && typeof r === 'object' && Object.prototype.hasOwnProperty.call(r, 'json')) return r.json
        if (r && typeof r === 'object' && Object.prototype.hasOwnProperty.call(r, 'profile')) return r.profile
        return r
      } catch (e) {
        warnOnce(e?.message || e)
        return fallback()
      }
    })()
  }

  const impression = () => {
    const p = profile()
    if (p && typeof p.then === 'function') return p.then((x) => String(x?.impression || ''))
    return String(p?.impression || '')
  }

  const state = () => viaProvider('state', [], () => {
    if (cleared) return { profileId, atoms: 0, active: 0 }
    try { return { ...vault.state(), profileId } } catch { return { profileId, atoms: 0, active: 0 } }
  })

  const exportAll = () => {
    if (cleared) {
      return { ok: true, schema: MEMORY_STORE_SCHEMA, exportedAt: now(), profileId, profile: {}, atoms: [], episodes: [] }
    }
    let profileObj = {}
    try { profileObj = vault.exportProfile().json } catch { profileObj = {} }
    let episodes = []
    try { episodes = vault.recentEpisodes(365) || [] } catch { episodes = [] }
    return {
      ok: true,
      schema: MEMORY_STORE_SCHEMA,
      exportedAt: now(),
      profileId,
      profile: profileObj,
      atoms: allAtoms(),
      episodes,
    }
  }

  const importAll = (json) => {
    if (!json || typeof json !== 'object' || json.schema !== MEMORY_STORE_SCHEMA || !Array.isArray(json.atoms)) {
      return { ok: false, error: 'bad-schema' }
    }
    const existing = new Set((cleared ? [] : allAtoms()).map((a) => String(a?.id || '')).filter(Boolean))
    if (json.atoms.length) ensureVault()
    let imported = 0
    let skipped = 0
    for (const a of json.atoms) {
      if (!a || typeof a !== 'object') { skipped++; continue }
      const id = String(a.id || '')
      if (id && existing.has(id)) { skipped++; continue }
      const at = Number(a.createdAt) || Number(a.at) || now()
      const input = {
        id: id || undefined,
        text: a.text,
        type: a.type,
        source: a.source,
        entities: a.entities,
        confidence: a.confidence,
        importance: a.importance,
        evidence: a.evidence,
        privacy: a.privacy,
        status: a.status,
        kind: a.kind,
        day: a.day,
        contextKind: a.contextKind,
        contextDetail: a.contextDetail,
        contextApp: a.contextApp,
        topicKey: a.topicKey,
        at,
        createdAt: at,
      }
      let r = null
      try { r = vault.remember(input) } catch { r = null }
      if (r && r.ok && !r.duplicate && !r.ignored) {
        imported++
        const newId = String(r.atom?.id || id || '')
        if (newId) existing.add(newId)
      } else {
        skipped++
      }
    }
    /* profile 也尽量还原（老 store 没有 profile 字段时不影响原子导入）。 */
    try {
      const p = json.profile
      if (p && typeof p === 'object' && typeof vault.updateProfile === 'function') {
        const patch = {}
        for (const k of ['preferences', 'habits', 'importantDates', 'relationships', 'notes']) {
          if (Array.isArray(p[k]) && p[k].length) patch[k] = p[k]
        }
        if (p.owner && typeof p.owner === 'object' && (p.owner.name || p.owner.call)) patch.owner = p.owner
        if (p.profileFields && typeof p.profileFields === 'object') {
          const fields = {}
          for (const [k, v] of Object.entries(p.profileFields)) {
            if (Array.isArray(v) ? v.length : (typeof v === 'string' && v)) fields[k] = v
          }
          if (Object.keys(fields).length) patch.profileFields = fields
        }
        if (typeof p.impression === 'string' && p.impression) patch.impression = p.impression
        if (Object.keys(patch).length) vault.updateProfile(patch)
      }
    } catch { /* profile 恢复失败不影响原子导入 */ }
    return { ok: true, imported, skipped }
  }

  const clearAll = () => {
    try {
      if (cleared) return { ok: true, removed: [] }
      /* 安全闸：resolved 路径必须严格在 stateDir 之内（profileId 已过 safeProfileId）。 */
      const target = assertInside(stateDir, namespaceDir)
      const removed = existsSync(target) ? listFiles(target) : []
      try { vault.close() } catch { /* ignore */ }
      if (existsSync(target)) rmSync(target, { recursive: true, force: true })
      cleared = true
      return { ok: true, removed }
    } catch (e) {
      try { log(`[memory-store] clearAll failed: ${e?.message || e}`) } catch { }
      return { ok: false, error: String(e?.message || e) }
    }
  }

  const close = () => {
    let out
    if (providerHas('close')) {
      try { out = provider.close() } catch (e) { warnOnce(e?.message || e) }
    }
    if (!cleared) { try { vault.close() } catch { /* ignore */ } }
    return out
  }

  return {
    profileId,
    migrated: () => migrated,
    namespaceDir: () => namespaceDir,
    /* ⭐ 2026-11-09：给宿主用的「底库」引用 —— index.js 已经有 40+ 处直接调用
     *   vault 的方法（appendChat/consolidateDay/scene* 等），全部重写成 store
     *   门面既没必要也会引入异步差异。命名空间隔离只要**这一个实例**就够了；
     *   store 仍是导出/导入/清空/换 provider 的唯一入口。 */
    raw: () => ensureVault(),
    remember,
    recall,
    recallForActivity,
    forget,
    profile,
    impression,
    state,
    exportAll,
    importAll,
    clearAll,
    close,
  }
}

