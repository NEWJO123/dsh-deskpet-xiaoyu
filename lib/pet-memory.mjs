// lib/pet-memory.mjs —— 统一记忆（L3 的真实现）
// ============================================================================
// 主人 2026-10-30 方向纠正后点名的三个缺口，这个模块管两个半：
//   ① 连续上下文：她得知道"刚才发生了什么、现在进行到哪一步"
//      —— 之前 sessions/<天>.jsonl 是**只写不读**的日志，写了从来没人用
//   ② 跨会话：重载/重启后，同一个软件她应该还记得上次看到什么
//   ③ 长期了解：认识过的软件要记住（"这个窗口上次看是干这个的"）
//
// ## 三层分清楚（别把每张截图都变成长期记忆）
//   · 观察流（recent，最多 6 条）—— 当前活动的连续记录，滚动覆盖
//   · 场景事实（facts，最多 12 条）—— 这个场景里稳定的东西（在做什么任务）
//   · 应用笔记（apps）—— "某窗口是什么软件"，看一次记一次，下次直接知道
//   主人的**偏好**只存主人明确说过的（面板/接口），绝不从截图里猜。
//
// ## 硬边界
//   · 记忆里**没有截图**（只有文字摘要和数字）
//   · 容量有上限：场景最多 40 个（LRU），单条 recent 6 条，总大小超了丢最旧
//   · 14 天没见的场景自动过期
// ============================================================================

import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MAX_SCENES = 40
const MAX_RECENT = 6
const MAX_FACTS = 12
const MAX_BYTES = 512 * 1024
const TTL_MS = 14 * 24 * 3600 * 1000

/** 纯函数：场景存储的文件内键（key 里可能有任意字符，这里做个稳定短键） */
export function sceneSlot(key) {
  const s = String(key || 'unknown')
  let h = 0
  for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) | 0
  return 's' + (h >>> 0).toString(36) + '-' + s.slice(0, 24).replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
}

/** 纯函数：把一次观察并进场景记录（不碰 IO，可单测） */
export function mergeLook(scene, look, ts, cap = MAX_RECENT) {
  const s = { ...(scene || {}) }
  s.key = String(look.key || s.key || 'unknown')
  s.observations = (Number(s.observations) || 0) + 1
  s.firstSeen = Number(s.firstSeen) || Number(ts) || Date.now()
  s.lastSeen = Number(ts) || Date.now()
  const rec = {
    at: Number(ts) || Date.now(),
    summary: String(look.summary || '').slice(0, 120),
    activity: String(look.activity || '').slice(0, 120),
    confidence: Number(look.confidence) || 0,
    appId: String(look.appId || ''),
    title: String(look.title || '').slice(0, 80),
  }
  s.recent = [...(Array.isArray(s.recent) ? s.recent : []), rec].slice(-cap)
  /* 事实：模型说 activity 且跟上一条不同 ⇒ 记一条（去重、封顶） */
  const act = String(look.activity || '').trim()
  if (act && act !== String((s.recent[s.recent.length - 2] || {}).activity || '')) {
    const facts = [...(Array.isArray(s.facts) ? s.facts : [])]
    const dup = facts.findIndex((f) => String(f.text) === act)
    if (dup >= 0) facts[dup].at = rec.at
    else facts.push({ text: act.slice(0, 100), at: rec.at })
    s.facts = facts.slice(-MAX_FACTS)
  }
  if (rec.summary) s.lastSummary = rec.summary
  if (rec.activity) s.lastActivity = rec.activity
  return s
}

/** 纯函数：读出"这个场景之前发生了什么"（给模型看的简报素材） */
export function sceneBriefOf(scene, opt = {}) {
  if (!scene) return null
  const recents = Array.isArray(scene.recent) ? scene.recent : []
  const summaries = recents.slice(-(opt.maxRecent ?? 3)).map((r) => r.summary).filter(Boolean)
  const facts = (Array.isArray(scene.facts) ? scene.facts : []).slice(-4).map((f) => f.text)
  if (!summaries.length && !facts.length && !scene.lastActivity && !scene.narrative) return null
  return {
    key: scene.key,
    observations: Number(scene.observations) || 0,
    narrative: String(scene.narrative || ''),
    lastSummary: String(scene.lastSummary || ''),
    lastActivity: String(scene.lastActivity || ''),
    summaries,
    facts,
    firstSeen: Number(scene.firstSeen) || 0,
    lastSeen: Number(scene.lastSeen) || 0,
    appNote: String(scene.appNote || ''),
  }
}

/** 纯函数：LRU + TTL + 容量裁剪 */
export function pruneScenes(scenes, ts, maxScenes = MAX_SCENES, ttl = TTL_MS) {
  const t = Number(ts) || Date.now()
  const arr = Object.entries(scenes || {})
    .filter(([, v]) => v && (t - (Number(v.lastSeen) || 0)) < ttl)
    .sort((a, b) => (Number(b[1].lastSeen) || 0) - (Number(a[1].lastSeen) || 0))
  return Object.fromEntries(arr.slice(0, maxScenes))
}

/**
 * @param {object} deps { stateDir, log, now }
 */
export function createMemory(deps = {}) {
  const log = (m) => { try { deps.log?.(`[memory] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const dir = join(deps.stateDir, 'memory')
  const scenesFile = join(dir, 'scenes.json')
  const ownerFile = join(dir, 'owner.json')

  const readJson = (p, fb) => { try { return JSON.parse(String(readFileSync(p, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fb } }
  const writeJsonSafe = (p, o) => {
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(p, JSON.stringify(o), 'utf8')
      return true
    } catch { return false }
  }

  let scenes = readJson(scenesFile, {}) || {}
  let owner = readJson(ownerFile, {}) || { apps: {}, prefs: {} }
  if (!owner.apps || typeof owner.apps !== 'object') owner.apps = {}
  if (!owner.prefs || typeof owner.prefs !== 'object') owner.prefs = {}

  const persistScenes = () => {
    scenes = pruneScenes(scenes, now())
    const okWrite = writeJsonSafe(scenesFile, scenes)
    if (!okWrite) return
    try {
      if (statSync(scenesFile).size > MAX_BYTES) {
        /* 超容量：丢一半最旧的，宁可少记不许写爆 */
        const keep = pruneScenes(scenes, now(), Math.floor(MAX_SCENES / 2))
        scenes = keep
        writeJsonSafe(scenesFile, keep)
        log('记忆超容量，已裁到 ' + Object.keys(keep).length + ' 个场景')
      }
    } catch { }
  }
  const persistOwner = () => writeJsonSafe(ownerFile, owner)

  /** 这个场景之前发生了什么（给 vision.look 当上下文；没有就 null） */
  const getSceneBrief = (key, opt) => sceneBriefOf(scenes[sceneSlot(key)], opt)

  /** 记一次观察（perceiver 每次成功看完都调） */
  const recordLook = (key, look) => {
    const slot = sceneSlot(key)
    scenes[slot] = mergeLook(scenes[slot], { key, ...look }, now())
    persistScenes()
    /* ⭐ 跨应用活动线：不管在哪个窗口，她去过的每个地方都留一笔
     *   （切换窗口不断片的关键 —— 场景记忆按窗口分键，这条是**全局**的） */
    try {
      const t = now()
      owner.thread = [
        ...(Array.isArray(owner.thread) ? owner.thread : []).filter((x) => t - (Number(x.at) || 0) < 30 * 60_000),
        {
          at: t, key: String(look.key || key || ''),
          appId: String(look.appId || ''), label: String(look.label || ''),
          summary: String(look.summary || '').slice(0, 100),
          activity: String(look.activity || '').slice(0, 100),
        },
      ].slice(-20)
      persistOwner()
    } catch { /* 活动线坏了不影响场景记忆 */ }
    return scenes[slot]
  }

  /** 刚去过哪些地方（跨应用的连续线索；不含当前场景） */
  const getThread = (excludeKey, opt = {}) => {
    const t = now()
    const maxMs = Number(opt.maxMs) || 30 * 60_000
    return (Array.isArray(owner.thread) ? owner.thread : [])
      .filter((x) => t - (Number(x.at) || 0) < maxMs && x.key !== String(excludeKey || ''))
      .slice(-(opt.max ?? 4))
  }

  /** ⭐ 长活动的连贯摘要：模型压出来的那句话存在这里（不是拼接） */
  const setNarrative = (key, text) => {
    const slot = sceneSlot(key)
    if (!scenes[slot]) return false
    scenes[slot].narrative = String(text || '').slice(0, 200)
    persistScenes()
    return true
  }
  /** 该不该做一次摘要压缩（每 N 次观察做一次，便宜且够用） */
  const shouldSummarize = (key, everyN = 5) => {
    const s = scenes[sceneSlot(key)]
    if (!s) return false
    const n = Number(s.observations) || 0
    return n >= everyN && n % everyN === 0
  }

  /** ⭐ 主人的互动画像：从**真实反馈**里攒（不是从截图猜）。
   *  verdict='bad'（点她）/ 'good'（主动找她聊）按场景类型累计 ——
   *  这就是"在获得确认或可靠证据后积累主人的偏好与互动反馈"。 */
  const learnInteraction = (verdict, sceneKind) => {
    const k = String(sceneKind || 'other')
    if (!owner.traits || typeof owner.traits !== 'object') owner.traits = {}
    const cur = owner.traits[k] || { bad: 0, good: 0, at: 0 }
    if (verdict === 'bad') cur.bad++
    else if (verdict === 'good') cur.good++
    cur.at = now()
    owner.traits[k] = cur
    persistOwner()
    return cur
  }
  const getTraits = () => JSON.parse(JSON.stringify(owner.traits || {}))

  /** 直接给场景补一条事实（适配器/适配器外的 HUD 测量等） */
  const addFact = (key, text) => {
    const slot = sceneSlot(key)
    const s = scenes[slot] || { key, recent: [], facts: [], observations: 0, firstSeen: now(), lastSeen: now() }
    const facts = [...(Array.isArray(s.facts) ? s.facts : [])]
    if (!facts.some((f) => f.text === String(text).slice(0, 100))) {
      facts.push({ text: String(text).slice(0, 100), at: now() })
      s.facts = facts.slice(-MAX_FACTS)
      scenes[slot] = s
      persistScenes()
    }
  }

  /** 应用笔记：看过的窗口记一笔，下次她"认识"它 */
  const noteApp = (proc, title, what) => {
    const id = String(proc || '').toLowerCase() + '|' + String(title || '').slice(0, 40)
    if (!id || id === '|') return
    owner.apps[id] = { what: String(what || '').slice(0, 120), at: now(), seen: (Number((owner.apps[id] || {}).seen) || 0) + 1 }
    /* 上限：200 个应用，满了丢最久没见的 */
    const ids = Object.entries(owner.apps).sort((a, b) => (Number(a[1].at) || 0) - (Number(b[1].at) || 0))
    if (ids.length > 200) owner.apps = Object.fromEntries(ids.slice(-200))
    persistOwner()
  }
  const getApp = (proc, title) => {
    const id = String(proc || '').toLowerCase() + '|' + String(title || '').slice(0, 40)
    return owner.apps[id] || null
  }

  /** 主人的偏好：只收**明确设置**的，绝不从截图猜 */
  const setPref = (k, v) => {
    owner.prefs[String(k || '').slice(0, 40)] = String(v ?? '').slice(0, 200)
    persistOwner()
  }
  const getPrefs = () => ({ ...owner.prefs })

  const state = () => ({
    scenes: Object.keys(scenes).length,
    apps: Object.keys(owner.apps).length,
    prefs: Object.keys(owner.prefs).length,
    traits: Object.keys(owner.traits || {}).length,
    thread: (Array.isArray(owner.thread) ? owner.thread : []).length,
    scenesFile, ownerFile,
  })

  return { getSceneBrief, recordLook, addFact, noteApp, getApp, setPref, getPrefs, state, getThread, setNarrative, shouldSummarize, learnInteraction, getTraits }
}
