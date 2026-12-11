// lib/pet-preset.mjs —— 游戏/电影预设文件导入（JSON / MD / TXT）
// ============================================================================
// 2026-11-01 阶段 1
//
// 目标：用户从本地选一份资料，先预览「识别出多少条」，确认后才落盘。
// 不联网、不执行文件里的任何代码、不解析 zip。
//
// 支持：
//   JSON：{ schema, type, name, aliases, match, version, sections:{...} }
//   MD/TXT：按 ## 标题分节；标题名映射到 characters / items / maps ...
// ============================================================================

import { canonicalSectionKey, sectionLabel } from './pet-subject.mjs?v=3'

export const PRESET_MAX_BYTES = 10 * 1024 * 1024

export function detectFormat(filename, text) {
  const n = String(filename || '').toLowerCase()
  if (/\.json$/i.test(n)) return 'json'
  if (/\.md$/i.test(n)) return 'md'
  if (/\.txt$/i.test(n)) return 'txt'
  const t = String(text || '').trim()
  if (/^[\[{]/.test(t)) return 'json'
  if (/^#{1,3}\s/m.test(t)) return 'md'
  return 'txt'
}

function asArr(x) {
  if (Array.isArray(x)) return x
  if (x === undefined || x === null || x === '') return []
  return [x]
}

function normalizeEntry(x) {
  if (typeof x === 'string') return { name: x.slice(0, 200), notes: '' }
  if (x && typeof x === 'object') {
    const name = String(x.name || x.title || x.id || x.名称 || '').trim().slice(0, 200)
    const notes = String(x.notes || x.desc || x.description || x.role || x.说明 || '').trim().slice(0, 1200)
    return name || notes ? { name, notes } : null
  }
  return null
}

export function normalizeSections(raw) {
  const out = {}
  for (const [k, v] of Object.entries(raw || {})) {
    const key = canonicalSectionKey(k)
    if (key === 'overview') {
      const text = typeof v === 'string' ? v : (Array.isArray(v) ? v.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join('\n') : JSON.stringify(v))
      if (text && text.trim()) out.overview = String(text).trim().slice(0, 20000)
      continue
    }
    const arr = asArr(v).map(normalizeEntry).filter(Boolean).slice(0, 300)
    if (arr.length) out[key] = arr
  }
  return out
}

/** 纯函数：解析 JSON 预设 */
export function parseJsonPreset(text, filename = '') {
  let raw
  try { raw = JSON.parse(String(text || '').replace(/^\uFEFF/, '')) } catch (e) {
    return { ok: false, error: 'JSON 格式不对：' + String(e?.message || e) }
  }
  const obj = raw && typeof raw === 'object' ? (raw.preset && typeof raw.preset === 'object' ? raw.preset : raw) : null
  if (!obj) return { ok: false, error: 'JSON 顶层不是对象' }
  const name = String(obj.name || obj.title || obj.game || obj.movie || '').trim()
  if (!name) return { ok: false, error: '缺少 name（游戏/影片名称）' }
  const type = String(obj.type || 'game').toLowerCase() === 'movie' ? 'movie' : 'game'
  const sectionsRaw = obj.sections && typeof obj.sections === 'object' ? obj.sections : {}
  /* 允许把角色/道具等直接放在顶层（更手写的格式） */
  for (const k of ['overview', 'characters', 'npcs', 'monsters', 'items', 'equipment', 'skills', 'maps', 'quests', 'mechanics', 'terms', 'plot', 'relationships']) {
    if (obj[k] !== undefined && sectionsRaw[k] === undefined) sectionsRaw[k] = obj[k]
  }
  const sections = normalizeSections(sectionsRaw)
  if (!Object.keys(sections).length) return { ok: false, error: '没有识别到任何资料章节' }
  return {
    ok: true,
    preset: {
      schema: 'deskpet-preset/v1',
      type,
      name: name.slice(0, 120),
      aliases: asArr(obj.aliases || obj.alias).map((x) => String(x).slice(0, 60)).filter(Boolean).slice(0, 30),
      version: String(obj.version || obj.gameVersion || '').slice(0, 60),
      match: {
        appIds: asArr(obj.match?.appIds).map(String).slice(0, 20),
        procs: asArr(obj.match?.procs || obj.procs).map(String).slice(0, 20),
        titles: asArr(obj.match?.titles || obj.titles).map(String).slice(0, 20),
      },
      official: Boolean(obj.official),
      sourceFile: String(filename || '').slice(0, 200),
      sections,
    },
  }
}

/** 纯函数：把 Markdown / TXT 按标题分节 */
export function parseTextPreset(text, filename = '', typeHint = 'game') {
  const src = String(text || '').replace(/^\uFEFF/, '')
  const lines = src.split(/\r?\n/)
  const sections = {}
  let curKey = 'overview'
  let buf = []
  const flush = () => {
    const body = buf.join('\n').trim()
    if (!body) { buf = []; return }
    if (curKey === 'overview') {
      sections.overview = (sections.overview ? sections.overview + '\n' : '') + body.slice(0, 20000)
    } else {
      const arr = body.split(/\n/)
        .map((x) => x.replace(/^\s*[-*+]\s+/, '').trim())
        .filter(Boolean)
        .map((x) => {
          const m = /^([^：:]{1,40})[：:]\s*(.+)$/.exec(x)
          return m ? { name: m[1].trim(), notes: m[2].trim() } : { name: x.slice(0, 200), notes: '' }
        })
      sections[curKey] = [...(sections[curKey] || []), ...arr].slice(0, 300)
    }
    buf = []
  }
  for (const line of lines) {
    const h = /^\s*#{1,4}\s+(.+?)\s*$/.exec(line)
    if (h) {
      flush()
      curKey = canonicalSectionKey(h[1])
      continue
    }
    buf.push(line)
  }
  flush()
  const base = String(filename || '').replace(/\.[^.]+$/, '').trim() || '未命名资料'
  if (!Object.keys(sections).length) return { ok: false, error: '没有识别到任何内容' }
  return {
    ok: true,
    preset: {
      schema: 'deskpet-preset/v1',
      type: typeHint === 'movie' ? 'movie' : 'game',
      name: base.slice(0, 120),
      aliases: [],
      version: '',
      match: { appIds: [], procs: [], titles: [] },
      official: false,
      sourceFile: String(filename || '').slice(0, 200),
      sections: normalizeSections(sections),
    },
  }
}

export function parsePreset({ filename = '', text = '', typeHint = 'game', maxBytes = PRESET_MAX_BYTES } = {}) {
  const byteLen = Buffer.byteLength(String(text || ''), 'utf8')
  if (byteLen > maxBytes) return { ok: false, error: `文件太大（${(byteLen / 1024 / 1024).toFixed(1)} MB，上限 ${(maxBytes / 1024 / 1024).toFixed(0)} MB）` }
  if (!String(text || '').trim()) return { ok: false, error: '文件是空的' }
  const fmt = detectFormat(filename, text)
  const r = fmt === 'json' ? parseJsonPreset(text, filename) : parseTextPreset(text, filename, typeHint)
  if (!r.ok) return r
  return { ok: true, format: fmt, ...previewOf(r.preset), preset: r.preset }
}

export function previewOf(preset) {
  const sections = preset?.sections || {}
  const sectionStats = Object.entries(sections).map(([k, v]) => ({
    key: k, label: sectionLabel(k), count: Array.isArray(v) ? v.length : (v ? 1 : 0),
  })).filter((x) => x.count > 0)
  const entries = sectionStats.reduce((n, x) => n + x.count, 0)
  return {
    name: preset.name,
    type: preset.type,
    version: preset.version || '',
    aliases: preset.aliases || [],
    sectionStats,
    entries,
    sections: Object.keys(sections).length,
  }
}

export function templateFor(type = 'game') {
  const isMovie = type === 'movie'
  const obj = {
    schema: 'deskpet-preset/v1',
    type: isMovie ? 'movie' : 'game',
    name: isMovie ? '示例电影名' : '示例游戏名',
    aliases: ['别名1', '别名2'],
    version: '1.0',
    match: { procs: ['Game.exe'], titles: ['示例游戏'] },
    sections: isMovie
      ? {
        overview: '影片背景……',
        characters: [{ name: '角色名', role: '身份', notes: '关系与介绍' }],
        relationships: [{ name: 'A 与 B', notes: '关系说明' }],
        plot: [{ name: '第 1 幕', notes: '已发生剧情（默认不剧透）', spoiler: false }],
      }
      : {
        overview: '游戏背景……',
        characters: [{ name: '角色名', role: '主角', notes: '介绍' }],
        npcs: [{ name: 'NPC 名', notes: '在哪里、做什么' }],
        monsters: [{ name: '怪物名', notes: '弱点/掉落' }],
        items: [{ name: '道具名', notes: '获取方式' }],
        equipment: [{ name: '装备名', notes: '属性' }],
        skills: [{ name: '技能名', notes: '效果' }],
        maps: [{ name: '地图名', notes: '区域说明' }],
        quests: [{ name: '任务名', notes: '流程' }],
        mechanics: [{ name: '机制名', notes: '规则' }],
        terms: [{ name: '术语', notes: '解释' }],
      },
  }
  return JSON.stringify(obj, null, 2)
}
