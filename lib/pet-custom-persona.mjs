// lib/pet-custom-persona.mjs —— 自定义人格：纯数据规则 + 多人格存储（可单测）
// ============================================================================
// 主人 2026-11-10：
//   「自定义人格是不是也可以除了设置也要有个入口或者方案来调节属性」
//   「是不是可以自定义多个？」
//
// ## 调研结论（三个同类项目的做法，决定这里的数据形状）
//   · Mochi（NatBrian/mochi-llm-pet）：**一个角色 = 一份完整配置文件**
//     （config_ginger.toml / config_grey.toml / …），不是把角色塞进一个数组。
//   · WhalePet：一个角色 = 一张立绘 + 一段性格文本，逻辑共用。
//   · SillyTavern（35k star）：角色卡 = 一张 PNG（内嵌 JSON）+ 一组情绪立绘。
//   ⇒ 三家一致：**多角色 = 多文件**，不是"一个 JSON 里的数组"。
//     所以这里每个自定义角色一个文件：`<stateDir>/custom-personas/<id>.json`。
//
// ## 兼容
//   老版本只有一个 `<stateDir>/custom-persona.json`，id 固定是 'custom'。
//   这里首次读取时把它迁到 `custom-personas/custom.json`，**id 不变** ⇒
//   配置里的 petPersona:'custom' 照旧有效，主人的自定义小鱼一个字都不丢。
//
// ## 字段（13 个，分四组 —— 就是面板上的四段）
//   【她是谁】   name / mbti / desc
//   【怎么说话】 tone / tempo / chatStyle / catchphrases / questionRate
//   【她的情绪】 emotionExposure / smileTendency / chattiness
//   【她的边界】 taboo / judgeMode
//   （外加 id —— 人格的存储键；形象/声音/称呼都不属于人格）
// ============================================================================

import { customLinesFor } from './pet-custom-lines.mjs'
import { PERSONA_EXPRESSIONS } from './pet-expressions.mjs?v=10'

/** 自定义角色按语气借用一套**表情动作**（不借台词；表情是动作层，不串味）。 */
const TONE_EXPRESSIONS = { gentle: 'infp', sharp: 'entp', energetic: 'esfp', dry: 'istj' }

/** 最多几个自定义角色（防止无限建导致启动变慢）。 */
export const MAX_CUSTOM_PERSONAS = 20

/** 内置五个的 id（自定义 id 一律以 'custom' 开头）。 */
export const BUILTIN_PERSONA_IDS = ['infp', 'entp', 'esfp', 'istj', 'estj']

/** MBTI 的 16 型（面板下拉用；空串 = 不指定）。 */
export const MBTI_OPTIONS = [
  '', 'INFP', 'INFJ', 'INTP', 'INTJ',
  'ENFP', 'ENFJ', 'ENTP', 'ENTJ',
  'ISFP', 'ISFJ', 'ISTP', 'ISTJ',
  'ESFP', 'ESFJ', 'ESTP', 'ESTJ',
]

export const CUSTOM_DEFAULTS = {
  name: '自定义人格',
  mbti: '',
  desc: '你亲手设定的人格',
  chatStyle: '自然、简短、像桌面小人随口说话',
  tone: 'gentle',
  tempo: 'normal',
  chattiness: 0.5,
  questionRate: 0.12,
  catchphrases: [],
  judgeMode: false,
  /* ⭐ 2026-11-10 新增三字段（主人：「调节属性」） */
  emotionExposure: 0.7,   // 情绪外露程度 0..1（影响表情幅度 + 语速偏移）
  smileTendency: 0.5,     // 爱笑程度 0..1（影响嘴角基础位置）
  taboo: '',              // 绝对不说的内容（进提示词）
}

const TONES = ['gentle', 'sharp', 'energetic', 'dry']
const TEMPOS = ['slow', 'normal', 'fast']

const clamp01 = (x) => Math.max(0, Math.min(1, Number.isFinite(Number(x)) ? Number(x) : 0))

/** 自定义角色 id 的合法形状：'custom' 或 'custom-<小写字母数字-短横线>'。 */
const CUSTOM_ID_RE = /^custom(?:-[a-z0-9][a-z0-9_-]{0,31})?$/

/** 这个 id 是不是自定义角色。 */
export function isCustomPersonaId(id) {
  return CUSTOM_ID_RE.test(String(id || ''))
}

/** 全部合法人格 id 判断（内置 5 个 + 任意自定义）。 */
export function isPersonaId(id) {
  const s = String(id || '')
  return BUILTIN_PERSONA_IDS.includes(s) || isCustomPersonaId(s)
}

/**
 * 生成一个新的自定义角色 id（不和现有 id 撞）。
 * @param {string[]} existing 现有 id 列表
 * @returns {string}
 */
export function newCustomPersonaId(existing = []) {
  const used = new Set((Array.isArray(existing) ? existing : []).map(String))
  /* 第一个自定义角色用干净的 'custom'（跟老版本一致，配置不用改） */
  if (!used.has('custom')) return 'custom'
  for (let i = 2; i < 1000; i++) {
    const id = 'custom-' + i
    if (!used.has(id)) return id
  }
  /* 兜底：随机后缀（正常情况下永远走不到） */
  for (let i = 0; i < 50; i++) {
    const id = 'custom-' + Math.random().toString(36).slice(2, 8)
    if (!used.has(id)) return id
  }
  return 'custom-' + Date.now().toString(36)
}

/**
 * 清洗一个自定义角色的字段（**只留 schema 里真有的键**，别的一律丢掉）。
 * 这是写盘前唯一入口 —— 面板传什么脏东西进来都不会污染文件。
 */
export function cleanCustomPersona(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const str = (v, n) => String(v ?? '').trim().slice(0, n)
  const mbti = str(r.mbti, 10).toUpperCase()
  return {
    name: str(r.name, 20) || CUSTOM_DEFAULTS.name,
    mbti: MBTI_OPTIONS.includes(mbti) ? mbti : '',
    desc: str(r.desc, 120) || CUSTOM_DEFAULTS.desc,
    chatStyle: str(r.chatStyle, 160) || CUSTOM_DEFAULTS.chatStyle,
    tone: TONES.includes(String(r.tone)) ? String(r.tone) : CUSTOM_DEFAULTS.tone,
    tempo: TEMPOS.includes(String(r.tempo)) ? String(r.tempo) : CUSTOM_DEFAULTS.tempo,
    chattiness: clamp01(Number.isFinite(Number(r.chattiness)) ? Number(r.chattiness) : CUSTOM_DEFAULTS.chattiness),
    questionRate: clamp01(Number.isFinite(Number(r.questionRate)) ? Number(r.questionRate) : CUSTOM_DEFAULTS.questionRate),
    catchphrases: (Array.isArray(r.catchphrases) ? r.catchphrases : [])
      .map((x) => str(x, 16)).filter(Boolean).slice(0, 3),
    judgeMode: r.judgeMode === true,
    emotionExposure: clamp01(Number.isFinite(Number(r.emotionExposure)) ? Number(r.emotionExposure) : CUSTOM_DEFAULTS.emotionExposure),
    smileTendency: clamp01(Number.isFinite(Number(r.smileTendency)) ? Number(r.smileTendency) : CUSTOM_DEFAULTS.smileTendency),
    taboo: str(r.taboo, 200),
  }
}

/** 用 infp 作为结构底座，叠加用户字段；保证页面需要的 lines/expressions 等字段齐全。 */
export function mergeCustomPersona(base, raw, id = 'custom') {
  const b = base && typeof base === 'object' ? base : {}
  const c = cleanCustomPersona(raw)
  const pid = isCustomPersonaId(id) ? id : 'custom'
  /* ⭐ 2026-11-20 多角色联动：结构字段继续用 infp 底座（保证 expressions 等齐全），
   *   但**内容池**必须换成按语气分的自定义台词 —— 否则自定义角色会突然说 INFP 的
   *   弹幕/心事/短评（主人看到的就是"换了个人，嘴还是原来那张"）。 */
  const toneLines = customLinesFor(c.tone)
  return {
    ...b,
    id: pid,
    name: c.name,
    mbti: c.mbti,
    desc: c.desc,
    chat_style: c.chatStyle,
    /* 这些是"她说的话"，全部按语气走；不再继承 infp 的原句。 */
    chat_danmaku: toneLines.chat_danmaku,
    thoughts: toneLines.thoughts,
    danmaku: toneLines.danmaku,
    lines: {
      ...(b.lines || {}),
      chat_fallback: toneLines.chat_fallback,
      chat_greet: toneLines.chat_greet,
      call_greet: toneLines.call_greet,
    },
    live: {
      ...(b.live || {}),
      click: toneLines.live_click,
    },
    expressions: PERSONA_EXPRESSIONS[TONE_EXPRESSIONS[c.tone] || 'infp'],
    speech: {
      ...(b.speech || {}),
      tone: c.tone,
      tempo: c.tempo,
      questionRate: c.questionRate,
      catchphrases: c.catchphrases,
    },
    mind: { ...(b.mind || {}), chattiness: c.chattiness },
    /* ⭐ 2026-11-10：情绪外露 / 爱笑 / 禁区 —— 三个新字段也要落到人设里，
     *   否则它们只是面板上的滑块，对行为一点影响都没有。 */
    emotion: {
      ...(b.emotion || {}),
      exposure: c.emotionExposure,
      smile: c.smileTendency,
    },
    boundaries: { ...(b.boundaries || {}), taboo: c.taboo },
    court: c.judgeMode
      ? { enabled: true, scenes: ['watching_video', 'gaming'], maxCrimes: 3, cooldownSec: 180, disclaimer: '本鱼法庭纯属娱乐，不构成法律意见，请勿模仿。' }
      : null,
  }
}

/**
 * 人格档案的内容指纹（判断"json 改过了没有"）。
 * ⚠️ 必须跟 index.js 里的 personaHash 一致 —— 改了内容页面才会收到新档案。
 */
export function customPersonaStamp(rec) {
  try { return JSON.stringify(rec || {}).length + ':' + JSON.stringify(rec || {}).slice(0, 40) } catch { return '0' }
}

export default {
  CUSTOM_DEFAULTS, MAX_CUSTOM_PERSONAS, MBTI_OPTIONS, BUILTIN_PERSONA_IDS,
  cleanCustomPersona, mergeCustomPersona, isCustomPersonaId, isPersonaId,
  newCustomPersonaId, customPersonaStamp,
}
