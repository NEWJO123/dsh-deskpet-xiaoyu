// lib/pet-task-archive.mjs —— 小鱼的任务档案（她做过什么事，细节都在这里）
// ============================================================================
// 2026-11-15 主人：「任务结束后自动归档，那小鱼还会记得上件事吗」「如果想问细节呢」
//
// 背景：DSH 的 deskpet-task-* 会话会堆在「未分组」工作区里；任务结束后要归档它们。
//  但归档不能把「她做过什么」也一起藏起来 ⇒ 这里给她自己留一份**任务档案**：
//    <stateDir>/tasks/<YYYY-MM-DD>/<taskId>.json   一条任务一个文件
//    <stateDir>/tasks/index.jsonl                   一行一条摘要（搜索/列表用）
//
// 记什么：请求原文、时间、状态、步数、每步「工具名 + 参数摘要」、最终回复、错误。
// 不记什么：文件正文、命令完整输出、截图 —— 隐私和体积都守住。
// ============================================================================
import {
  appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { dayKey } from './pet-day.mjs'

const INDEX_MAX = 5000
const REQUEST_MAX = 400
const SAY_MAX = 500
const STEP_MAX = 40
const ARG_MAX = 100

function safeText(s, n) {
  return String(s || '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
}

function tokenize(q) {
  const s = String(q || '').toLowerCase().trim()
  const out = []
  for (const m of s.matchAll(/[\u4e00-\u9fa5]{2,}|[a-z0-9_.-]{2,}/g)) out.push(m[0])
  return [...new Set(out)].slice(0, 8)
}

function parseIndex(file) {
  const out = []
  try {
    for (const line of String(readFileSync(file, 'utf8') || '').split('\n')) {
      if (!line.trim()) continue
      try { const j = JSON.parse(line); if (j && j.id) out.push(j) } catch { }
    }
  } catch { }
  return out
}

function writeAtomic(file, text) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 6)
    writeFileSync(tmp, text, 'utf8')
    try { renameSync(tmp, file) } catch { writeFileSync(file, text, 'utf8'); try { rmSafe(tmp) } catch { } }
    return true
  } catch { return false }
}

function rmSafe(p) { try { if (existsSync(p)) unlinkSync(p) } catch { } }

/**
 * @param {object} deps { stateDir, log, now }
 */
export function createTaskArchive(deps = {}) {
  const log = (m) => { try { deps.log?.(`[task-archive] ${m}`) } catch { } }
  const now = () => (deps.now ? Number(deps.now()) : Date.now())
  const root = String(deps.stateDir || '.')
  const dir = join(root, 'tasks')
  const indexFile = join(dir, 'index.jsonl')
  try { mkdirSync(dir, { recursive: true }) } catch { }

  let seq = 0
  const nextId = (at) => {
    seq = (seq + 1) % 10000
    const d = dayKey(at).replace(/-/g, '')
    const hh = String(new Date(at).getHours()).padStart(2, '0')
    const mm = String(new Date(at).getMinutes()).padStart(2, '0')
    const ss = String(new Date(at).getSeconds()).padStart(2, '0')
    return `t-${d}-${hh}${mm}${ss}-${String(seq).padStart(3, '0')}`
  }

  /** 记一条任务。成功/失败都记。 */
  const record = (input = {}) => {
    const at = Number(input.at) || now()
    const day = dayKey(at)
    const id = safeText(input.id, 40) || nextId(at)
    const steps = (Array.isArray(input.steps) ? input.steps : []).slice(0, STEP_MAX).map((s, i) => ({
      n: Number(s?.n) || i + 1,
      name: safeText(s?.name, 40),
      args: safeText(s?.args, ARG_MAX),
      at: Number(s?.at) || 0,
    })).filter((s) => s.name)
    const rec = {
      schema: 'deskpet-task/v1',
      id,
      at,
      day,
      request: safeText(input.request, REQUEST_MAX),
      status: input.status === 'ok' ? 'ok' : 'fail',
      steps,
      stepCount: Number(input.stepCount) || steps.length,
      say: safeText(input.say, SAY_MAX),
      error: safeText(input.error, 200),
      route: safeText(input.route, 80),
      sessionId: safeText(input.sessionId, 80),
      durationMs: Math.max(0, Number(input.durationMs) || 0),
    }
    const file = join(dir, day, id + '.json')
    if (!writeAtomic(file, JSON.stringify(rec, null, 2))) {
      log('任务档案写失败：' + id)
      return { ok: false, error: 'write-failed', id }
    }
    const line = {
      id, at, day,
      request: rec.request,
      status: rec.status,
      stepCount: rec.stepCount,
      toolNames: [...new Set(steps.map((s) => s.name))].slice(0, 8),
      say: rec.say.slice(0, 160),
      file,
    }
    try { appendFileSync(indexFile, JSON.stringify(line) + '\n', 'utf8') } catch { }
    /* 索引只留最近 INDEX_MAX 行（档案文件永远不删）。 */
    try {
      if (statSync(indexFile).size > 2 * 1024 * 1024) {
        const all = parseIndex(indexFile).slice(-INDEX_MAX)
        writeAtomic(indexFile, all.map((x) => JSON.stringify(x)).join('\n') + '\n')
      }
    } catch { }
    log(`记档：${id} ${rec.status} ${rec.request.slice(0, 30)}`)
    return { ok: true, id, record: rec, file }
  }

  /** 搜索：关键词（请求/回复/工具名）+ 日期。 */
  const search = (opt = {}) => {
    const q = safeText(opt.query, 200)
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(opt.date || '')) ? String(opt.date) : ''
    const limit = Math.max(1, Math.min(50, Number(opt.limit) || 10))
    const tokens = tokenize(q)
    const all = parseIndex(indexFile)
    const scored = []
    for (const it of all) {
      if (date && it.day !== date) continue
      let score = 0
      if (tokens.length) {
        const hay = [it.request, it.say, ...(it.toolNames || [])].join(' ').toLowerCase()
        let hit = 0
        for (const t of tokens) if (hay.includes(t)) hit++
        if (!hit) continue
        score += hit * 10
      }
      /* 越新越靠前（同分时） */
      score += Math.min(5, Math.max(0, 5 - (Date.now() - Number(it.at || 0)) / (7 * 86_400_000)))
      scored.push({ it, score })
    }
    scored.sort((a, b) => b.score - a.score || Number(b.it.at) - Number(a.it.at))
    return { ok: true, items: scored.slice(0, limit).map((x) => ({ ...x.it })) }
  }

  /** 读一条任务的完整档案。 */
  const read = (id) => {
    const key = safeText(id, 60)
    if (!key) return { ok: false, error: 'missing-id' }
    const it = parseIndex(indexFile).find((x) => x.id === key)
    const candidates = []
    if (it && it.file) candidates.push(it.file)
    try {
      for (const d of readdirSync(dir)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue
        candidates.push(join(dir, d, key + '.json'))
      }
    } catch { }
    for (const f of candidates) {
      try {
        const rec = JSON.parse(String(readFileSync(f, 'utf8')).replace(/^\uFEFF/, ''))
        if (rec && rec.id === key) return { ok: true, record: rec, file: f }
      } catch { }
    }
    return { ok: false, error: 'not-found' }
  }

  /** 最近 N 条（旧→新）。 */
  const recent = (limit = 5) => {
    const n = Math.max(1, Math.min(50, Number(limit) || 5))
    return { ok: true, items: parseIndex(indexFile).slice(-n).map((x) => ({ ...x })) }
  }

  /**
   * 给聊天 system 用的任务简报：最近 3 条 + 与当前问题相关的 3 条。
   * 只拼短行，≤900 字，够她接住「上次那件事」。
   */
  const briefFor = (query = '', opt = {}) => {
    const max = Math.max(120, Math.min(1200, Number(opt.maxChars) || 800))
    const picked = []
    const push = (it) => { if (it && !picked.some((x) => x.id === it.id)) picked.push(it) }
    if (String(query || '').trim()) {
      for (const it of search({ query, limit: 3 }).items) push(it)
    }
    for (const it of recent(3).items.slice().reverse()) push(it)
    if (!picked.length) return ''
    const lines = picked.slice(0, 5).map((it) => {
      const when = String(it.day || '') + ' ' + new Date(Number(it.at) || 0).toTimeString().slice(0, 5)
      const st = it.status === 'ok' ? '完成' : '没完成'
      const tools = (it.toolNames || []).slice(0, 3).join('/')
      return `· ${when}：${it.request}（${st}，${it.stepCount || 0} 步${tools ? '；' + tools : ''}）`
    })
    let out = lines.join('\n')
    if (out.length > max) out = out.slice(0, max - 1) + '…'
    return out
  }

  const state = () => {
    const all = parseIndex(indexFile)
    return { dir, count: all.length, lastAt: Number(all[all.length - 1]?.at) || 0 }
  }

  return { record, search, read, recent, briefFor, state, dir, indexFile }
}

export default createTaskArchive
