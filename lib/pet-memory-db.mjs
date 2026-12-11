// lib/pet-memory-db.mjs —— 记忆库的 SQLite FTS5 索引层（零外部依赖）
// ============================================================================
// 2026-11-08 记忆系统 P1：
//   · JSONL 仍是可读的导出/备份；SQLite 负责 2 万条级别的结构化查询；
//   · FTS5 用 trigram 分词，中文按「连续 3 字」建索引，短词走 LIKE 兜底；
//   · node:sqlite 不可用 / 数据库损坏时 createMemoryDb 返回 null，
//     上层自动退回原来的 JSONL 扫描，不影响桌宠启动。
// ============================================================================
import { createRequire } from 'node:module'
import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

const require = createRequire(import.meta.url)
let DatabaseSync = null
try {
  const sqlite = require('node:sqlite')
  if (sqlite && typeof sqlite.DatabaseSync === 'function') DatabaseSync = sqlite.DatabaseSync
} catch { /* Node < 22.5 / 未编译 sqlite：回退 JSONL */ }

export function isMemoryDbAvailable() {
  return Boolean(DatabaseSync)
}

function safeLog(log, msg) {
  try { log?.(`[memory-db] ${msg}`) } catch { }
}

/** 把查询拆成 FTS 能吃的词：3 字以上走 MATCH，1–2 字走 LIKE。 */
function queryParts(query) {
  const s = String(query || '').trim().toLowerCase()
  const terms = []
  const short = []
  // 英文/数字/下划线/点：整体当一个词；"index.js" 会作为短语查询。
  for (const m of s.matchAll(/[a-z0-9_][a-z0-9_.-]{1,}/g)) {
    const t = m[0]
    if (t.length >= 3) terms.push(t)
    else short.push(t)
  }
  // 中文连续段：整段给 FTS；2 字及以下没有 trigram，走 LIKE。
  const cjk = s.replace(/[^\u4e00-\u9fa5]/g, '')
  for (const m of cjk.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
    const t = m[0]
    if (t.length >= 3) terms.push(t)
    else short.push(t)
  }
  return { terms: [...new Set(terms)].slice(0, 12), short: [...new Set(short)].slice(0, 12) }
}

function ftsPhrase(term) {
  return '"' + String(term).replace(/"/g, '""') + '"'
}

function escapeLike(term) {
  return String(term).replace(/[\\%_]/g, (m) => '\\' + m)
}

/**
 * @param {object} deps { file, log }
 * @returns {null | object}
 */
export function createMemoryDb(deps = {}) {
  if (!DatabaseSync || !deps.file) return null
  const file = String(deps.file)
  let db = null
  try {
    mkdirSync(dirname(file), { recursive: true })
    db = new DatabaseSync(file)
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS atoms (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL DEFAULT 'fact',
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        day TEXT,
        context_kind TEXT DEFAULT '',
        context_detail TEXT DEFAULT '',
        context_app TEXT DEFAULT '',
        topic_key TEXT DEFAULT '',
        importance REAL DEFAULT 0,
        last_used_at INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT 0,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_atoms_status ON atoms(status, last_used_at);
      CREATE INDEX IF NOT EXISTS idx_atoms_context ON atoms(context_kind, context_detail);
      CREATE VIRTUAL TABLE IF NOT EXISTS atoms_fts USING fts5(
        text,
        content='atoms',
        content_rowid='rowid',
        tokenize='trigram'
      );
      CREATE TRIGGER IF NOT EXISTS atoms_ai AFTER INSERT ON atoms BEGIN
        INSERT INTO atoms_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS atoms_ad AFTER DELETE ON atoms BEGIN
        INSERT INTO atoms_fts(atoms_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS atoms_au AFTER UPDATE ON atoms BEGIN
        INSERT INTO atoms_fts(atoms_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        INSERT INTO atoms_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      CREATE TABLE IF NOT EXISTS meta (
        k TEXT PRIMARY KEY,
        v TEXT
      );
      /* ⭐ 2026-11-15 记忆上限（高星同款「冷归档」层）：
       *   上限只管热层（atoms）；被挤出/变冷的记忆移到这里 ——
       *   不建 FTS、不参与默认召回（search 只查 atoms.status='active'），可还原。 */
      CREATE TABLE IF NOT EXISTS archived (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL DEFAULT 'event',
        text TEXT NOT NULL,
        day TEXT,
        source TEXT DEFAULT '',
        importance REAL DEFAULT 0,
        created_at INTEGER DEFAULT 0,
        archived_at INTEGER DEFAULT 0,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_archived_time ON archived(archived_at DESC);
    `)
    /* ⭐ 2026-11-08 P2：topic_key 迁移。
     *   老库是 v1 表结构（没有 topic_key 列），CREATE TABLE IF NOT EXISTS 不会补列
     *   ⇒ 必须显式 ALTER。补完再建索引（顺序不能反：先有列才能建索引）。 */
    try {
      const cols = db.prepare("PRAGMA table_info(atoms)").all().map((r) => String(r.name))
      if (!cols.includes('topic_key')) {
        db.exec("ALTER TABLE atoms ADD COLUMN topic_key TEXT DEFAULT ''")
        safeLog(deps.log, '迁移：atoms 补上 topic_key 列')
      }
    } catch (e) {
      safeLog(deps.log, 'topic_key 迁移失败（继续用旧列）：' + String(e?.message || e))
    }
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_atoms_topic ON atoms(topic_key, status)')
    } catch { }
    /* ⭐ 2026-11-08：老库（先有 atoms 表、后有 FTS 表）的存量行不会被触发器索引。
     *   FTS5 的 external-content 表靠 `rebuild` 一次性补索引 —— 幂等、几十毫秒。 */
    try {
      db.exec("INSERT INTO atoms_fts(atoms_fts) VALUES('rebuild')")
    } catch (e) {
      safeLog(deps.log, 'FTS 重建失败（继续，召回会走 LIKE）：' + String(e?.message || e))
    }
    db.prepare("INSERT INTO meta(k,v) VALUES('schema','deskpet-memory-db/v2') ON CONFLICT(k) DO UPDATE SET v=excluded.v").run()
  } catch (e) {
    safeLog(deps.log, '打开失败，回退 JSONL：' + String(e?.message || e))
    try { db?.close() } catch { }
    return null
  }

  let closed = false
  const guard = (fn, fallback) => {
    if (closed) return fallback
    try { return fn() } catch (e) {
      safeLog(deps.log, '操作失败：' + String(e?.message || e))
      return fallback
    }
  }

  const rowOf = (a) => [
    String(a.id || ''),
    String(a.type || 'fact'),
    String(a.text || ''),
    String(a.status || 'active'),
    String(a.day || ''),
    String(a.contextKind || a.context_kind || ''),
    String(a.contextDetail || a.context_detail || ''),
    String(a.contextApp || a.context_app || ''),
    String(a.topicKey || a.topic_key || ''),
    Number(a.importance) || 0,
    Number(a.lastUsedAt) || 0,
    Number(a.createdAt) || 0,
    JSON.stringify(a),
  ]

  /* 🔴🔴 2026-11-08 审计修 P0：所有 prepare 必须在 try 里。
   *   原来 `upsertStmt` 等定义在打开用的 try/catch **之外**，而它们引用
   *   `topic_key` 列。迁移若静默失败（catch 里只写日志），这里 `prepare`
   *   会抛 `table atoms has no column named topic_key` —— 而 createMemoryDb
   *   此时**不是返回 null**，是直接抛；index.js 的 `const vault = createMemoryVault()`
   *   又没有 try 包裹 ⇒ **整个桌宠起不来**。
   *   ⇒ 现在 prepare 也进 try，任何失败统一 return null（回退 JSONL，功能降级但不崩）。 */
  let upsertStmt, deleteStmt, countStmt, archiveStmt, archivedCountStmt
  try {
    upsertStmt = db.prepare(`
    INSERT INTO atoms (id, type, text, status, day, context_kind, context_detail, context_app,
      topic_key, importance, last_used_at, created_at, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      type = excluded.type, text = excluded.text, status = excluded.status, day = excluded.day,
      context_kind = excluded.context_kind, context_detail = excluded.context_detail,
      context_app = excluded.context_app, topic_key = excluded.topic_key,
      importance = excluded.importance,
      last_used_at = excluded.last_used_at, created_at = excluded.created_at, data = excluded.data
  `)
    deleteStmt = db.prepare('DELETE FROM atoms')
    countStmt = db.prepare('SELECT COUNT(*) AS n FROM atoms')
    archiveStmt = db.prepare(`
    INSERT INTO archived (id, type, text, day, source, importance, created_at, archived_at, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET archived_at = excluded.archived_at, data = excluded.data
  `)
    archivedCountStmt = db.prepare('SELECT COUNT(*) AS n FROM archived')
  } catch (e) {
    safeLog(deps.log, '预编译失败（列结构不对？回退 JSONL）：' + String(e?.message || e))
    try { db.close() } catch { }
    return null
  }
  closed = false

  const upsert = (atom) => guard(() => {
    if (!atom || !atom.id || !atom.text) return false
    upsertStmt.run(...rowOf(atom))
    return true
  }, false)

  const upsertMany = (atoms) => guard(() => {
    const list = (Array.isArray(atoms) ? atoms : []).filter((a) => a && a.id && a.text)
    if (!list.length) return 0
    db.exec('BEGIN')
    try {
      for (const a of list) upsertStmt.run(...rowOf(a))
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch { }
      throw e
    }
    return list.length
  }, 0)

  const replaceAll = (atoms) => guard(() => {
    const list = (Array.isArray(atoms) ? atoms : []).filter((a) => a && a.id && a.text)
    db.exec('BEGIN')
    try {
      deleteStmt.run()
      for (const a of list) upsertStmt.run(...rowOf(a))
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch { }
      throw e
    }
    return list.length
  }, 0)

  const count = () => guard(() => Number(countStmt.get()?.n) || 0, 0)
  const loadAll = () => guard(() => {
    const rows = db.prepare('SELECT data FROM atoms ORDER BY created_at ASC, rowid ASC').all()
    const out = []
    for (const r of rows) {
      try { out.push(JSON.parse(String(r.data || '{}'))) } catch { }
    }
    return out
  }, [])

  /**
   * 返回候选原子（已反序列化），按 FTS rank / 重要度排序。
   * 短词/特殊符号失败时自动走 LIKE。
   *
   * ⚠️ 2026-11-08 修：2 字中文（「卡了」「累了」）**没有 trigram**，只能 LIKE。
   *   原来这段逻辑写在 `if (terms.length)` 后面 —— 而 queryParts 会把
   *   「卡了」整个丢进 short（terms 是空的）⇒ 那段 LIKE 一次都没跑过，
   *   2 字查询永远返回 []。现在短词**无条件**先跑 LIKE。
   */
  const search = (query, opt = {}) => {
    const limit = Math.max(1, Math.min(300, Number(opt.limit) || 80))
    const q = String(query || '').trim()
    if (!q) return []
    const { terms, short } = queryParts(q)
    const out = []
    const seen = new Set()
    const push = (data) => {
      try {
        const a = JSON.parse(String(data || '{}'))
        if (!a.id || seen.has(a.id)) return
        seen.add(a.id)
        out.push(a)
      } catch { }
    }
    const likeOne = (t, n) => {
      if (!t || n <= 0) return
      try {
        const rows = db.prepare(`
          SELECT data FROM atoms
          WHERE status = 'active' AND text LIKE ? ESCAPE '\\'
          ORDER BY importance DESC, last_used_at DESC
          LIMIT ?
        `).all('%' + escapeLike(t) + '%', n)
        for (const r of rows) push(r.data)
      } catch { }
    }

    /* ① 1–2 字短词：trigram 是盲的，无条件走 LIKE（修 2 字中文永远搜不到）。 */
    for (const t of short.slice(0, 12)) {
      if (out.length >= limit) break
      likeOne(t, limit - out.length)
    }

    /* ② 3 字以上走 FTS5 MATCH（快、有 rank）。 */
    if (terms.length && out.length < limit) {
      const match = terms.map(ftsPhrase).join(' OR ')
      try {
        const rows = db.prepare(`
          SELECT a.data
          FROM atoms_fts f JOIN atoms a ON a.rowid = f.rowid
          WHERE atoms_fts MATCH ? AND a.status = 'active'
          ORDER BY rank, a.importance DESC, a.last_used_at DESC
          LIMIT ?
        `).all(match, limit - out.length)
        for (const r of rows) push(r.data)
      } catch (e) {
        safeLog(deps.log, 'FTS 查询失败，走 LIKE：' + String(e?.message || e))
        for (const t of terms) { if (out.length >= limit) break; likeOne(t, limit - out.length) }
      }
    }

    /* ③ 还是一条都没有：整句 LIKE 兜底。 */
    if (!out.length) likeOne(q.slice(0, 80), limit)
    return out.slice(0, limit)
  }

  const bytes = () => {
    try { return statSync(file).size } catch { return 0 }
  }

  /* ══ 冷归档层（⭐ 2026-11-15 记忆上限）：搬进去的不再进默认召回面 ══ */
  const archiveMany = (atoms, at) => guard(() => {
    const list = (Array.isArray(atoms) ? atoms : []).filter((a) => a && a.id && a.text)
    if (!list.length) return 0
    const t = Number(at) || Date.now()
    db.exec('BEGIN')
    try {
      for (const a of list) {
        archiveStmt.run(
          String(a.id), String(a.type || 'event'), String(a.text), String(a.day || ''),
          String(a.source || ''), Number(a.importance) || 0, Number(a.createdAt) || 0, t,
          JSON.stringify(a),
        )
      }
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch { }
      throw e
    }
    return list.length
  }, 0)

  const archivedCount = () => guard(() => Number(archivedCountStmt.get()?.n) || 0, 0)

  const listArchived = (opt = {}) => guard(() => {
    const limit = Math.max(1, Math.min(200, Number(opt.limit) || 20))
    const offset = Math.max(0, Number(opt.offset) || 0)
    const parse = (r) => { try { return JSON.parse(String(r?.data || '{}')) } catch { return null } }
    const q = String(opt.query || '').trim()
    if (q) {
      const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%'
      return db.prepare(`
        SELECT data FROM archived WHERE text LIKE ? ESCAPE '\\'
        ORDER BY archived_at DESC LIMIT ? OFFSET ?
      `).all(like, limit, offset).map(parse).filter(Boolean)
    }
    return db.prepare('SELECT data FROM archived ORDER BY archived_at DESC LIMIT ? OFFSET ?')
      .all(limit, offset).map(parse).filter(Boolean)
  }, [])

  const getArchived = (id) => guard(() => {
    const r = db.prepare('SELECT data FROM archived WHERE id = ?').get(String(id || ''))
    if (!r) return null
    try { return JSON.parse(String(r.data || '{}')) } catch { return null }
  }, null)

  const removeArchived = (id) => guard(() =>
    db.prepare('DELETE FROM archived WHERE id = ?').run(String(id || '')).changes > 0, false)

  const close = () => {
    if (closed) return
    closed = true
    try { db.close() } catch { }
  }

  return { upsert, upsertMany, replaceAll, count, loadAll, search, bytes, close, file, archiveMany, archivedCount, listArchived, getArchived, removeArchived }
}
