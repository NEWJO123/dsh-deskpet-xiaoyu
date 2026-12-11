// lib/pet-subject.mjs —— 游戏/电影「主题档案」：按游戏独立保存的长期知识
// ============================================================================
// 2026-11-01 阶段 1：游戏专区的地基。
//
// ## 为什么不是「再写一套记忆」
//   lib/pet-memory.mjs 记的是**观察流水账**（最近 6 眼、12 条事实、14 天过期），
//   适合"刚才在干嘛"，不适合"这款游戏的角色/道具/任务/进度"。
//   这里给同一个记忆体系加一个**档案抽屉**：
//     <桌宠家目录>/knowledge/games/<id>/profile.json
//     <桌宠家目录>/knowledge/movies/<id>/profile.json
//   游戏和电影从文件路径就物理分开，不会串。
//
// ## 每条知识必须带来源
//   source: official | web | preset | vision | model | user | correction
//   status: confirmed | corrected | reference | inferred
//   用户确认 / 用户纠错 = 最高优先级；模型推测永远不能冒充事实。
//
// ## 只给模型「相关的」记忆
//   briefFor() 按当前问题/画面关键词挑事实和预设片段，绝不整份塞进去。
// ============================================================================

import {
  existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmdirSync, statSync,
  renameSync, copyFileSync, unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
/* 2026-11-08：分词/相关度抽到 pet-text.mjs，游戏档案和记忆库共用同一套。 */
import { tokens, relevance } from './pet-text.mjs?v=2'

export { tokens, relevance }

const FACT_CAP = 500
const OBS_CAP = 40
const GUIDE_CAP = 60
const SEARCH_CAP = 100
const CORRECTION_CAP = 120
const INDEX_CAP = 200
const PRESET_FILE_MAX = 10 * 1024 * 1024

export const SOURCE_LABEL = {
  official: '官方',
  web: '网络',
  preset: '预设',
  vision: '画面识别',
  model: '推测',
  user: '用户确认',
  correction: '用户纠错',
}
export const STATUS_LABEL = {
  confirmed: '已确认',
  corrected: '已纠正',
  reference: '参考资料',
  inferred: '推测',
}

const SECTION_KEYS = [
  ['overview', '背景'],
  ['characters', '角色'],
  ['npcs', 'NPC'],
  ['monsters', '怪物'],
  ['items', '道具'],
  ['equipment', '装备'],
  ['skills', '技能'],
  ['maps', '地图'],
  ['quests', '任务'],
  ['mechanics', '机制'],
  ['terms', '术语'],
  ['plot', '剧情'],
  ['relationships', '人物关系'],
]

const SECTION_ALIAS = {
  '背景': 'overview', '游戏背景': 'overview', '简介': 'overview', 'overview': 'overview',
  '角色': 'characters', '人物': 'characters', 'characters': 'characters',
  'npc': 'npcs', 'NPC': 'npcs', 'npcs': 'npcs',
  '怪物': 'monsters', '敌人': 'monsters', 'monsters': 'monsters',
  '道具': 'items', '物品': 'items', 'items': 'items',
  '装备': 'equipment', 'equipment': 'equipment',
  '技能': 'skills', 'skills': 'skills',
  '地图': 'maps', '地点': 'maps', '区域': 'maps', 'maps': 'maps',
  '任务': 'quests', 'quests': 'quests',
  '机制': 'mechanics', '规则': 'mechanics', '玩法': 'mechanics', 'mechanics': 'mechanics',
  '术语': 'terms', 'terms': 'terms',
  '剧情': 'plot', 'plot': 'plot',
  '人物关系': 'relationships', '关系': 'relationships', 'relationships': 'relationships',
}

export function sectionLabel(key) {
  const hit = SECTION_KEYS.find((x) => x[0] === key)
  return hit ? hit[1] : String(key || '')
}

export function canonicalSectionKey(raw) {
  const s = String(raw || '').trim()
  if (SECTION_ALIAS[s]) return SECTION_ALIAS[s]
  const low = s.toLowerCase()
  if (SECTION_ALIAS[low]) return SECTION_ALIAS[low]
  return 'overview'
}

export function emptyProfile(type, id, name) {
  const t = type === 'movie' ? 'movie' : 'game'
  return {
    schema: 'deskpet-subject/v1',
    type: t,
    id: String(id || ''),
    name: String(name || '').trim(),
    aliases: [],
    version: '',
    match: { appIds: [], procs: [], titles: [] },
    createdAt: Date.now(),
    lastSeenAt: 0,
    preset: { name: '', version: '', importedAt: 0, sourceFile: '', sections: {} },
    facts: [],
    observations: [],
    guides: [],
    searchHistory: [],
    corrections: [],
    progress: { currentQuest: '', level: '', area: '', notes: '' },
    updatedAt: Date.now(),
  }
}

export function normalizeProfile(raw, type, id) {
  const p = { ...emptyProfile(type, id, raw?.name), ...(raw || {}) }
  p.type = type === 'movie' ? 'movie' : 'game'
  p.id = String(id || p.id || '')
  p.name = String(p.name || '').trim().slice(0, 120)
  p.aliases = Array.isArray(p.aliases) ? p.aliases.map((x) => String(x).slice(0, 60)).filter(Boolean).slice(0, 30) : []
  p.version = String(p.version || '').slice(0, 60)
  p.match = p.match && typeof p.match === 'object' ? p.match : {}
  p.match.appIds = Array.isArray(p.match.appIds) ? p.match.appIds.map(String).slice(0, 30) : []
  p.match.procs = Array.isArray(p.match.procs) ? p.match.procs.map(String).slice(0, 30) : []
  p.match.titles = Array.isArray(p.match.titles) ? p.match.titles.map(String).slice(0, 30) : []
  p.preset = p.preset && typeof p.preset === 'object' ? p.preset : { name: '', version: '', importedAt: 0, sourceFile: '', sections: {} }
  p.preset.sections = p.preset.sections && typeof p.preset.sections === 'object' ? p.preset.sections : {}
  p.facts = Array.isArray(p.facts) ? p.facts.slice(-FACT_CAP) : []
  p.observations = Array.isArray(p.observations) ? p.observations.slice(-OBS_CAP) : []
  p.guides = Array.isArray(p.guides) ? p.guides.slice(-GUIDE_CAP) : []
  p.searchHistory = Array.isArray(p.searchHistory) ? p.searchHistory.slice(-SEARCH_CAP) : []
  p.corrections = Array.isArray(p.corrections) ? p.corrections.slice(-CORRECTION_CAP) : []
  p.progress = p.progress && typeof p.progress === 'object' ? p.progress : { currentQuest: '', level: '', area: '', notes: '' }
  return p
}

function slugBase(name) {
  return String(name || 'game').trim().toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'game'
}
function shortHash(s) {
  let h = 0
  for (let i = 0; i < String(s).length; i++) h = ((h * 31) + String(s).charCodeAt(i)) | 0
  return (h >>> 0).toString(36).slice(0, 6)
}
export function subjectIdOf(type, name) {
  const t = type === 'movie' ? 'movie' : 'game'
  return `${t}-${slugBase(name)}-${shortHash(name)}`
}

/** 纯函数：预设里的 sections 展平成可检索片段 */
export function flattenSections(sections) {
  const out = []
  for (const [key, value] of Object.entries(sections || {})) {
    const label = sectionLabel(key)
    if (Array.isArray(value)) {
      for (const item of value) {
        const text = typeof item === 'string'
          ? item
          : [item?.name, item?.role, item?.notes, item?.text, item?.desc].filter(Boolean).join('：')
        if (text && String(text).trim()) out.push({ key, label, text: String(text).slice(0, 600) })
      }
    } else if (typeof value === 'string' && value.trim()) {
      out.push({ key, label, text: value.slice(0, 1200) })
    } else if (value && typeof value === 'object') {
      out.push({ key, label, text: JSON.stringify(value).slice(0, 800) })
    }
  }
  return out
}

/** 纯函数：生成给模型的「相关记忆卡」——只挑相关，不整份塞 */
export function briefFor(profile, opt = {}) {
  const p = profile || emptyProfile('game', '', '')
  const query = [opt.query, opt.sceneSummary, p.name, p.version].filter(Boolean).join(' ')
  const max = Math.max(400, Math.min(4000, Number(opt.maxChars) || 2200))
  const lines = [`【游戏档案】${p.name}${p.version ? '（版本：' + p.version + '）' : ''}`]
  const scored = (arr) => (arr || [])
    .map((x) => ({ x, s: relevance([x.text, x.category, x.note].filter(Boolean).join(' '), query) }))
    .sort((a, b) => (b.s - a.s) || ((Number(b.x.at) || 0) - (Number(a.x.at) || 0)))
  const confirmed = scored(p.facts.filter((f) => f && f.status === 'confirmed')).slice(0, 12)
  const refs = scored(p.facts.filter((f) => f && f.status === 'reference')).slice(0, 8)
  const inferred = scored(p.facts.filter((f) => f && f.status === 'inferred')).slice(0, 4)

  if (p.corrections && p.corrections.length) {
    lines.push('【用户纠错（最高优先级）】')
    for (const c of p.corrections.slice(-6)) lines.push(`- 原「${String(c.wrong || '').slice(0, 80)}」→ 现「${String(c.right || '').slice(0, 100)}」`)
  }
  if (confirmed.length) {
    lines.push('【用户确认过的】')
    for (const { x } of confirmed) lines.push(`- [${sectionLabel(x.category)}] ${String(x.text).slice(0, 220)}`)
  }
  const chunks = flattenSections(p.preset?.sections).map((c) => ({ c, s: relevance(c.text, query) })).sort((a, b) => b.s - a.s)
  if (chunks.length) {
    lines.push('【预设/官方资料（相关片段）】')
    for (const { c } of chunks.slice(0, 5)) lines.push(`- [${c.label}] ${c.text.slice(0, 260)}`)
  }
  if (refs.length) {
    lines.push('【网络/参考资料（未确认，仅供参考）】')
    for (const { x } of refs) lines.push(`- [${SOURCE_LABEL[x.source] || x.source || '资料'}] ${String(x.text).slice(0, 220)}${x.url ? '（' + x.url + '）' : ''}`)
  }
  if (inferred.length) {
    lines.push('【画面/模型推测（不一定对）】')
    for (const { x } of inferred) lines.push(`- ${String(x.text).slice(0, 180)}`)
  }
  if (p.progress && (p.progress.currentQuest || p.progress.level || p.progress.area)) {
    lines.push(`【进度】${[p.progress.currentQuest && '任务：' + p.progress.currentQuest, p.progress.level && '等级：' + p.progress.level, p.progress.area && '区域：' + p.progress.area].filter(Boolean).join('；')}`)
  }
  if (p.observations && p.observations.length) {
    const last = p.observations.slice(-2).map((o) => String(o.summary || '').slice(0, 120)).filter(Boolean)
    if (last.length) lines.push('【最近画面观察】' + last.join('；'))
  }
  const out = lines.join('\n')
  return out.length > max ? out.slice(0, max) + '…' : out
}

function safeWriteJson(file, obj) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)
    writeFileSync(tmp, JSON.stringify(obj), 'utf8')
    renameSync(tmp, file)
    return true
  } catch { return false }
}
function readJson(file, fallback) {
  try { return JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fallback }
}

/** 把一条索引项编译成可匹配形态（坏正则不拖垮整库） */
function compileEntry(e) {
  const re = (s) => { try { return new RegExp(String(s), 'i') } catch { return null } }
  return {
    ...e,
    _appIds: new Set((e.match?.appIds || []).map(String)),
    _procs: (e.match?.procs || []).map(re).filter(Boolean),
    _titles: (e.match?.titles || []).map(re).filter(Boolean),
  }
}
function scoreEntry(e, scene) {
  const appId = String(scene?.appId || '')
  const proc = String(scene?.proc || '')
  const title = String(scene?.title || '')
  const label = String(scene?.label || '')
  let s = 0
  if (appId && e._appIds && e._appIds.has(appId)) s += 4
  for (const re of e._procs || []) if (proc && re.test(proc)) { s += 3; break }
  for (const re of e._titles || []) if (title && re.test(title)) { s += 2; break }
  const names = [e.name, ...(e.aliases || [])].filter(Boolean)
  for (const n of names) {
    if (title && String(title).toLowerCase().includes(String(n).toLowerCase())) { s += 2; break }
    if (label && String(label).toLowerCase() === String(n).toLowerCase()) { s += 1; break }
  }
  return s
}

/**
 * @param {object} deps { stateDir, log, now }
 */
export function createSubjectStore(deps = {}) {
  const log = (m) => { try { deps.log?.(`[subject] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const root = join(deps.stateDir || '.', 'knowledge')
  const dirOf = (type) => join(root, type === 'movie' ? 'movies' : 'games')
  const indexOf = (type) => join(dirOf(type), 'index.json')
  const profileOf = (type, id) => join(dirOf(type), String(id), 'profile.json')

  /* 2026-11-05 P2：list() 原来每 8 秒把每个 profile.json 全量读一遍。
   * 档案文件只在 save()/导入时改；用 mtime 缓存 counts，没变就不重复读盘。
   * 缓存只按 profile 文件路径记，写回时 mtime 会变，下一次自然重读。 */
  const countsCache = new Map()
  const EMPTY_COUNTS = { facts: 0, guides: 0, corrections: 0, hasPreset: false }
  const countsOf = (type, id) => {
    const file = profileOf(type, id)
    let mtime = 0
    try { mtime = statSync(file).mtimeMs } catch { return { ...EMPTY_COUNTS } }
    const hit = countsCache.get(file)
    if (hit && hit.mtime === mtime) return hit.counts
    const p = readJson(file, null)
    const counts = p ? {
      facts: (p.facts || []).length,
      guides: (p.guides || []).length,
      corrections: (p.corrections || []).length,
      hasPreset: Boolean(p.preset && (p.preset.name || Object.keys(p.preset.sections || {}).length)),
    } : { ...EMPTY_COUNTS }
    if (countsCache.size > 500) countsCache.clear()
    countsCache.set(file, { mtime, counts })
    return counts
  }

  const readIndex = (type) => {
    const raw = readJson(indexOf(type), null)
    const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.subjects) ? raw.subjects : [])
    return arr.filter((x) => x && x.id && x.name).slice(-INDEX_CAP)
  }
  const writeIndex = (type, arr) => safeWriteJson(indexOf(type), { schema: 'deskpet-subject-index/v1', subjects: arr.slice(-INDEX_CAP) })

  const list = (type) => readIndex(type).map((e) => ({
    id: e.id, name: e.name, aliases: e.aliases || [], version: e.version || '',
    lastSeenAt: Number(e.lastSeenAt) || 0, createdAt: Number(e.createdAt) || 0,
    counts: countsOf(type, e.id),
  })).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))

  const get = (type, id) => {
    const p = readJson(profileOf(type, id), null)
    return p ? normalizeProfile(p, type, id) : null
  }

  const create = (type, input = {}) => {
    const name = String(input.name || '').trim().slice(0, 80)
    if (!name) return { ok: false, error: '游戏名不能为空' }
    const arr = readIndex(type)
    const existing = arr.find((e) => e.name === name || (e.aliases || []).includes(name))
    if (existing) return { ok: true, created: false, entry: existing, profile: get(type, existing.id) }
    const id = String(input.id || subjectIdOf(type, name))
    const p = emptyProfile(type, id, name)
    p.aliases = Array.isArray(input.aliases) ? input.aliases.map(String).filter(Boolean).slice(0, 30) : []
    p.version = String(input.version || '').slice(0, 60)
    p.match.appIds = Array.isArray(input.match?.appIds) ? input.match.appIds.map(String) : []
    p.match.procs = Array.isArray(input.match?.procs) ? input.match.procs.map(String) : []
    p.match.titles = Array.isArray(input.match?.titles) ? input.match.titles.map(String) : []
    mkdirSync(join(dirOf(type), id), { recursive: true })
    if (!safeWriteJson(profileOf(type, id), p)) return { ok: false, error: '档案写不进去' }
    arr.push({ id, name, aliases: p.aliases, version: p.version, match: p.match, createdAt: p.createdAt, lastSeenAt: 0 })
    writeIndex(type, arr)
    log(`新建${type === 'movie' ? '电影' : '游戏'}档案：${name} (${id})`)
    return { ok: true, created: true, entry: arr[arr.length - 1], profile: p }
  }

  const save = (type, profile) => {
    const p = normalizeProfile(profile, type, profile.id)
    p.updatedAt = now()
    const ok = safeWriteJson(profileOf(type, p.id), p)
    if (ok) {
      const arr = readIndex(type)
      const i = arr.findIndex((e) => e.id === p.id)
      const entry = { id: p.id, name: p.name, aliases: p.aliases, version: p.version, match: p.match, createdAt: p.createdAt, lastSeenAt: p.lastSeenAt || now() }
      if (i >= 0) arr[i] = entry; else arr.push(entry)
      writeIndex(type, arr)
    }
    return ok
  }

  const touch = (type, id, scene) => {
    const p = get(type, id)
    if (!p) return null
    p.lastSeenAt = now()
    if (scene?.title) p.lastTitle = String(scene.title).slice(0, 120)
    save(type, p)
    return p
  }

  /** 找当前场景对应的档案；不唯一就不自动加载（防串记忆） */
  const find = (type, scene, opt = {}) => {
    const minScore = Number(opt.minScore) || 2
    const compiled = readIndex(type).map((e) => compileEntry(e))
    const scored = compiled.map((e) => ({ entry: e, score: scoreEntry(e, scene) })).filter((x) => x.score > 0)
    scored.sort((a, b) => b.score - a.score)
    if (!scored.length) return { match: null, candidates: [], ambiguous: false }
    const top = scored[0].score
    const best = scored.filter((x) => x.score === top)
    if (top < minScore) return { match: null, candidates: scored.slice(0, 3), ambiguous: false, belowThreshold: true }
    if (best.length > 1) return { match: null, candidates: best.slice(0, 5), ambiguous: true }
    const e = best[0].entry
    return { match: { id: e.id, name: e.name, score: top }, candidates: [], ambiguous: false }
  }

  const bindMatch = (type, id, scene) => {
    const p = get(type, id)
    if (!p) return false
    const proc = String(scene?.proc || '').trim()
    const title = String(scene?.title || '').trim()
    const appId = String(scene?.appId || '').trim()
    const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (appId && appId !== 'unknown' && !p.match.appIds.includes(appId)) p.match.appIds.push(appId)
    if (proc) {
      const re = '^' + esc(proc) + '$'
      if (!p.match.procs.includes(re)) p.match.procs.push(re)
    }
    if (title) {
      const prefix = '^' + esc(title.slice(0, 24))
      if (!p.match.titles.includes(prefix)) p.match.titles.push(prefix)
    }
    return save(type, p)
  }

  const upsertFact = (type, id, fact = {}) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    const text = String(fact.text || '').trim().slice(0, 500)
    if (!text) return { ok: false, error: '内容不能为空' }
    const src = String(fact.source || 'model')
    const status = String(fact.status || (src === 'user' || src === 'correction' ? 'confirmed' : (src === 'vision' || src === 'model' ? 'inferred' : 'reference')))
    const key = text.replace(/\s+/g, '')
    const existing = p.facts.find((f) => String(f.text || '').replace(/\s+/g, '') === key && f.status === status)
    if (existing) {
      existing.lastSeenAt = now()
      existing.confidence = Math.max(Number(existing.confidence) || 0, Number(fact.confidence) || 0)
      if (fact.url) existing.url = String(fact.url)
      save(type, p)
      return { ok: true, fact: existing, duplicate: true }
    }
    const idNew = 'f' + shortHash(text + now()) + (p.facts.length + 1)
    const rec = {
      id: idNew,
      category: String(fact.category || 'other').slice(0, 40),
      text,
      status,
      source: src,
      confidence: Math.max(0, Math.min(1, Number(fact.confidence) || (status === 'confirmed' ? 1 : 0.5))),
      version: String(fact.version || p.version || '').slice(0, 60),
      url: String(fact.url || '').slice(0, 500),
      note: String(fact.note || '').slice(0, 300),
      at: now(),
      lastSeenAt: now(),
    }
    p.facts.push(rec)
    save(type, p)
    return { ok: true, fact: rec }
  }

  const correct = (type, id, input = {}) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    const right = String(input.right || input.text || '').trim().slice(0, 500)
    if (!right) return { ok: false, error: '修正后的内容不能为空' }
    const wrong = String(input.wrong || '').trim().slice(0, 500)
    let old = null
    if (input.factId) old = p.facts.find((f) => f.id === input.factId) || null
    if (!old && wrong) {
      const key = wrong.replace(/\s+/g, '')
      old = p.facts.find((f) => String(f.text || '').replace(/\s+/g, '').includes(key) || key.includes(String(f.text || '').replace(/\s+/g, ''))) || null
    }
    const newId = 'f' + shortHash(right + now()) + (p.facts.length + 1)
    if (old) {
      old.status = 'corrected'
      old.correctedAt = now()
      old.correctedTo = newId
    }
    const rec = {
      id: newId,
      category: String(input.category || old?.category || 'other').slice(0, 40),
      text: right,
      status: 'confirmed',
      source: 'user',
      confidence: 1,
      version: String(input.version || p.version || '').slice(0, 60),
      url: '',
      note: wrong ? '用户纠正，原说法：' + wrong : '用户纠正',
      correctedFrom: old?.id || '',
      at: now(),
      lastSeenAt: now(),
    }
    p.facts.push(rec)
    p.corrections.push({
      at: now(), wrong: wrong || (old?.text || ''), right,
      category: rec.category, factId: old?.id || '', newFactId: newId,
      source: 'user', conflict: String(input.conflict || '').slice(0, 40),
    })
    save(type, p)
    return { ok: true, fact: rec, corrected: old || null }
  }

  const updateFact = (type, id, factId, patch = {}) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    const f = p.facts.find((x) => x.id === factId)
    if (!f) return { ok: false, error: '这条知识不存在' }
    if (typeof patch.text === 'string' && patch.text.trim()) f.text = patch.text.trim().slice(0, 500)
    if (typeof patch.category === 'string' && patch.category.trim()) f.category = patch.category.trim().slice(0, 40)
    f.status = 'confirmed'
    f.source = 'user'
    f.confidence = 1
    f.lastSeenAt = now()
    save(type, p)
    return { ok: true, fact: f }
  }

  const removeFact = (type, id, factId) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    const before = p.facts.length
    p.facts = p.facts.filter((f) => f.id !== factId)
    save(type, p)
    return { ok: before !== p.facts.length }
  }

  const setProgress = (type, id, patch = {}) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    p.progress = {
      ...p.progress,
      currentQuest: String(patch.currentQuest ?? p.progress?.currentQuest ?? '').slice(0, 200),
      level: String(patch.level ?? p.progress?.level ?? '').slice(0, 80),
      area: String(patch.area ?? p.progress?.area ?? '').slice(0, 120),
      notes: String(patch.notes ?? p.progress?.notes ?? '').slice(0, 500),
    }
    save(type, p)
    return { ok: true, progress: p.progress }
  }

  const addObservation = (type, id, obs = {}) => {
    const p = get(type, id)
    if (!p) return null
    p.observations.push({
      at: now(), summary: String(obs.summary || '').slice(0, 300),
      details: Array.isArray(obs.details) ? obs.details.map((x) => String(x).slice(0, 160)).slice(0, 8) : [],
      confidence: Math.max(0, Math.min(1, Number(obs.confidence) || 0)),
      unsure: Array.isArray(obs.unsure) ? obs.unsure.map((x) => String(x).slice(0, 120)).slice(0, 5) : [],
      source: 'vision', channel: String(obs.channel || 'vision'),
    })
    p.observations = p.observations.slice(-OBS_CAP)
    p.lastSeenAt = now()
    save(type, p)
    return p.observations[p.observations.length - 1]
  }

  const addGuide = (type, id, guide = {}) => {
    const p = get(type, id)
    if (!p) return null
    const rec = {
      at: now(), question: String(guide.question || '').slice(0, 500),
      answer: String(guide.answer || '').slice(0, 6000),
      sources: Array.isArray(guide.sources) ? guide.sources.slice(0, 12) : [],
      usedSearch: Boolean(guide.usedSearch), helpful: null,
    }
    p.guides.push(rec)
    p.guides = p.guides.slice(-GUIDE_CAP)
    save(type, p)
    return rec
  }
  const setGuideHelpful = (type, id, idx, verdict) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    const i = Number(idx)
    if (!Number.isInteger(i) || !p.guides[i]) return { ok: false, error: '找不到这条攻略记录' }
    p.guides[i].helpful = verdict === 'good' ? 'good' : 'bad'
    p.guides[i].helpedAt = now()
    save(type, p)
    return { ok: true, guide: p.guides[i] }
  }
  const addSearchHistory = (type, id, rec = {}) => {
    const p = get(type, id)
    if (!p) return null
    p.searchHistory.push({
      at: now(), query: String(rec.query || '').slice(0, 200),
      sources: Array.isArray(rec.sources) ? rec.sources.slice(0, 12) : [],
      note: String(rec.note || '').slice(0, 200), cached: Boolean(rec.cached),
    })
    p.searchHistory = p.searchHistory.slice(-SEARCH_CAP)
    save(type, p)
    return p.searchHistory[p.searchHistory.length - 1]
  }

  const setPreset = (type, id, preset = {}) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    p.preset = {
      name: String(preset.name || p.name).slice(0, 120),
      version: String(preset.version || '').slice(0, 60),
      importedAt: now(),
      sourceFile: String(preset.sourceFile || '').slice(0, 200),
      sections: preset.sections && typeof preset.sections === 'object' ? preset.sections : {},
    }
    if (!p.version && p.preset.version) p.version = p.preset.version
    save(type, p)
    return { ok: true, profile: p }
  }

  const exportProfile = (type, id) => {
    const p = get(type, id)
    if (!p) return null
    return JSON.stringify({ exportedAt: new Date(now()).toISOString(), schema: 'deskpet-subject-export/v1', profile: p }, null, 2)
  }

  const backupProfile = (type, id) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    const dir = join(root, 'backups')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${type}-${id}-${now()}.json`)
    try {
      writeFileSync(file, JSON.stringify({ profile: p }, null, 2), 'utf8')
      return { ok: true, file }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }

  const removeSubject = (type, id, opt = {}) => {
    const p = get(type, id)
    if (!p) return { ok: false, error: '档案不存在' }
    const bak = backupProfile(type, id)
    if (opt.keepBackup !== false && !bak.ok) return { ok: false, error: '备份失败，为避免丢数据已停止删除' }
    try {
      const dir = join(dirOf(type), String(id))
      for (const n of ['profile.json', 'preset.json']) { try { unlinkSync(join(dir, n)) } catch { } }
      /* 2026-11-05 审计：目录空了就删 —— 原来 readdirSync 读了个寂寞，空目录越积越多 */
      try { if (readdirSync(dir).length === 0) rmdirSync(dir) } catch { }
      const arr = readIndex(type).filter((e) => e.id !== id)
      writeIndex(type, arr)
      return { ok: true, backup: bak.file || '' }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }

  const searchFacts = (type, id, query, limit = 30) => {
    const p = get(type, id)
    if (!p) return []
    return (p.facts || [])
      .map((f) => ({ ...f, _s: relevance([f.text, f.category, f.note].filter(Boolean).join(' '), query) }))
      .filter((f) => f._s > 0)
      .sort((a, b) => b._s - a._s)
      .slice(0, limit)
  }

  return {
    root, list, get, create, save, touch, find, bindMatch,
    upsertFact, correct, updateFact, removeFact, setProgress,
    addObservation, addGuide, setGuideHelpful, addSearchHistory,
    setPreset, exportProfile, backupProfile, removeSubject, searchFacts,
    profileFile: profileOf,
    indexFile: indexOf,
    limits: { FACT_CAP, OBS_CAP, GUIDE_CAP, SEARCH_CAP, CORRECTION_CAP, INDEX_CAP, PRESET_FILE_MAX },
  }
}
