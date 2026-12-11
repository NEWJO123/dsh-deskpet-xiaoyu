// lib/pet-playstyle.mjs —— 她对「主人怎么玩」的观察，和「什么时候该说话」的判断
// ============================================================================
// 主人 2026-11-03：
//   「游戏陪伴不一定只靠识别怪物跟查攻略，小鱼是不是还能观察我的打法，
//     慢慢学会什么时候提醒，什么时候安静」
//
// ## 这一层管什么
//   ① 观察（只读，不影响现有播报）：
//      每一帧记下主人**在干什么**（player_intent.action）、画面在发生什么
//      （event）、危不危险（danger/health）、是不是卡住、动作跳不跳。
//   ② 说话节奏（P1）：
//      · 同一个话题刚说过 ⇒ 先安静（冷却随重复次数变长）；
//      · 连续几帧平平安安 ⇒ 闲聊门槛抬高（稳定局面少啰嗦）；
//      · 重要信息（Boss/失败/低血量）不吃安静策略照说。
//
// ## 不管什么
//   · 不猜游戏机制、不编攻略、不读内存、不注入输入、不额外截图；
//   · P0/P1 只用已有观察；「提醒有没有被采纳」那种结果学习是后面的期次；
//   · 每款游戏各学各的（玩 A 嫌吵不影响玩 B）。
//
// ## 落盘
//   game-playstyle.json —— 画像 + 说话节奏（可删可重置）
//   game-playstyle.log  —— 变化流水（可查可删）
// ============================================================================

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'

const MAX_TOPICS = 40
const LOG_INTERVAL_MS = 20_000

const ACTION_LABEL = {
  combat: '打架', explore: '探索', collect: '收集', build: '建造', talk: '社交',
  shop: '逛商店', menu: '菜单', travel: '赶路', idle: '发呆', stuck: '卡住',
  /* ⭐ 2026-11-15 意图 v2：逃跑/回血/拾取/制作/防守也要能进画像和面板。 */
  flee: '逃跑', heal: '回血', loot: '拾取', craft: '制作', defend: '防守', unknown: '看不出',
}
const MEANINGFUL_ACTIONS = new Set(['combat', 'explore', 'collect', 'build', 'talk', 'shop', 'travel', 'stuck', 'flee', 'heal', 'loot', 'craft', 'defend'])
/* ⭐ 2026-11-15 主人报「游戏模式弹幕跟没开一样，强烈陪伴的感觉没了」：
 *   旧冷却 chatter 60s / important 45s，重复一次还翻倍到 4 分钟 —— 模型每 5 秒
 *   看到一帧，第一句就被按 1~4 分钟，整局只剩几条。游戏是连续陪伴，不是提醒。
 *   现在保留「同一话题别刷屏」的核心，但把冷却压到能跟得上画面：
 *   chatter 20s / important 30s / stuck 45s / guide 90s。 */
const TOPIC_COOLDOWN_MS = { important: 30_000, chatter: 20_000, stuck: 45_000, guide: 90_000 }
const CALM_STREAK_FOR_QUIET = 5
const CALM_WORTH_BAR = 0.5

const clamp01 = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}
const clean = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const bump = (obj, key) => { if (!key) return; obj[key] = (obj[key] || 0) + 1 }

/** 话题键：把一句话压成"同一个话题"的短标签（去掉标点、只留前 N 个字）。
 *
 * 🔴🔴 2026-11-20 主人：「还有游戏，请你确保没有视频的问题」——
 *   实测（tools/_probe-game-gates.mjs）静态画面下：
 *     模型调用 12 次、生成 24 句、**只有 2 句上屏**（丢光率 92%），
 *     日志原话「游戏陪伴：按学到的节奏先安静（topic-cooldown）」。
 *
 * ## 真因
 *   话题键原来只留**前 14 个字**，而调用方传的是
 *   `[画面摘要, 最后一句反应].join(' ')` —— 摘要一般 ≥14 字，
 *   ⇒ 「最后一句」**永远进不去**，话题键实际 = 摘要的前 14 字。
 *   静态画面里摘要恒定 ⇒ 话题键恒定 ⇒ 冷却一直命中（20s→36s→52s→68s→80s）。
 *   （`pet-game.mjs` 那句注释写着"话题键改成画面+最后一句"—— **被 14 字截断吃掉了**。）
 *
 * ## 改法
 *   截断长度 14 → 28，并让调用方**分两段**算键（各自 14 字）。
 *   于是 shouldSpeak 里再过一次 topicKeyOf 也不会把后半段切掉。 */
export const TOPIC_KEY_CHARS = 28
export function topicKeyOf(text) {
  return String(text || '')
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .slice(0, TOPIC_KEY_CHARS)
}

/** 从一帧理解结果里抽出打法特征（全部是现成字段，不额外推理）。 */
export function extractFeatures(rec = {}, screenType = '') {
  const action = clean(rec?.player_intent?.action || 'unknown', 20).toLowerCase() || 'unknown'
  const event = clean(rec?.event || 'none', 30).toLowerCase() || 'none'
  const danger = clean(rec?.state?.danger?.level || 'unknown', 20).toLowerCase() || 'unknown'
  const health = clean(rec?.state?.vitals?.health || 'unknown', 20).toLowerCase() || 'unknown'
  const scene = clean(screenType || 'unknown', 20).toLowerCase() || 'unknown'
  const summary = clean(rec?.summary || '', 60)
  const calm = (event === 'none' || event === '')
    && (danger === 'none' || danger === 'unknown')
    && health !== 'low'
  return { action, event, danger, health, scene, summary, calm }
}

/**
 * 画像 + 说话节奏的存储。
 * @param {object} deps  log / stateDir / now
 */
export function createPlaystyleStore(deps = {}) {
  const log = (m) => { try { deps.log?.(`[playstyle] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const stateDir = deps.stateDir || '.'
  const file = join(stateDir, 'game-playstyle.json')
  const logFile = join(stateDir, 'game-playstyle.log')

  const readStore = () => {
    try {
      const raw = JSON.parse(String(readFileSync(file, 'utf8') || '{}').replace(/^\uFEFF/, ''))
      if (raw && typeof raw === 'object' && raw.games && typeof raw.games === 'object') return raw
    } catch { /* 没有或坏了就当空 */ }
    return { schema: 'deskpet-playstyle/v1', games: {} }
  }
  let store = readStore()

  const save = () => {
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = file + '.tmp-' + process.pid
      writeFileSync(tmp, JSON.stringify(store, null, 1), 'utf8')
      renameSync(tmp, file)
    } catch { /* 写不进不影响主流程 */ }
  }
  const appendLog = (obj) => {
    try {
      mkdirSync(dirname(logFile), { recursive: true })
      writeFileSync(logFile, JSON.stringify(obj) + '\n', { encoding: 'utf8', flag: 'a' })
    } catch { }
  }

  const blank = (gameId, name) => ({
    gameId: String(gameId || ''),
    name: clean(name || '', 60),
    frames: 0,
    actions: {}, events: {}, scenes: {}, dangers: {},
    prevAction: '',
    actionChanges: 0,
    sameText: 0,
    lastText: '',
    stuck: { active: false, streak: 0 },
    stable: 0,
    nag: {},
    voice: 0.55,
    createdAt: now(),
    updatedAt: 0,
    lastLoggedAt: 0,
  })

  const get = (gameId) => {
    const id = String(gameId || '')
    if (!id) return null
    if (!store.games[id]) store.games[id] = blank(id, '')
    const p = store.games[id]
    /* 🔴 判据要用 typeof：nag 是对象不是数组，写成 Array.isArray 会每次都换成新空对象，
     *    刚记下的"这个话题我说过"就被冲掉了（自己踩的坑）。 */
    if (!p.nag || typeof p.nag !== 'object' || Array.isArray(p.nag)) p.nag = {}
    if (!p.stuck || typeof p.stuck !== 'object') p.stuck = { active: false, streak: 0 }
    return p
  }
  /** 只读地看一眼；没有就返回 null（不许凭空造一份画像出来）。 */
  const peek = (gameId) => {
    const p = store.games[String(gameId || '')]
    if (!p || typeof p !== 'object') return null
    if (!p.nag || typeof p.nag !== 'object' || Array.isArray(p.nag)) p.nag = {}
    if (!p.stuck || typeof p.stuck !== 'object') p.stuck = { active: false, streak: 0 }
    return p
  }

  const topMix = (obj, limit = 3) => Object.entries(obj || {})
    .map(([k, v]) => ({ key: k, count: Number(v) || 0 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)

  /** 画像摘要（面板和日志用）。没有这个游戏就返回 null。 */
  const snapshot = (gameId) => {
    const p = peek(gameId)
    if (!p) return null
    const meaningful = Object.entries(p.actions || {}).filter(([k]) => MEANINGFUL_ACTIONS.has(k))
    const pool = meaningful.length ? meaningful : Object.entries(p.actions || {})
    const totalAct = pool.reduce((a, [, v]) => a + (Number(v) || 0), 0) || 0
    const dominant = pool.length
      ? pool.slice().sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))[0][0]
      : 'unknown'
    const share = totalAct ? Math.round(((Number(p.actions[dominant]) || 0) / totalAct) * 100) : 0
    const jumpiness = p.actionChanges && p.frames > 1
      ? Math.round((p.actionChanges / (p.frames - 1)) * 100) / 100
      : 0
    const dangerFrames = Object.entries(p.dangers || {})
      .filter(([k]) => k === 'high' || k === 'medium')
      .reduce((a, [, v]) => a + (Number(v) || 0), 0)
    const dangerShare = p.frames ? Math.round((dangerFrames / p.frames) * 100) / 100 : 0
    const topics = Object.entries(p.nag || {})
      .map(([topic, n]) => ({ topic, count: n.count || 0, repeat: n.repeat || 0, lastAt: n.lastAt || 0 }))
      .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))
      .slice(0, 6)
    const voiceLabel = p.voice >= 0.7 ? '爱说话' : (p.voice >= 0.45 ? '正常' : '偏安静')
    const bits = []
    bits.push(p.frames ? `打法偏${ACTION_LABEL[dominant] || dominant}（${share}%）` : '还没看出打法')
    if (p.stuck.active) bits.push(`连续 ${p.stuck.streak} 帧同一画面（可能卡住）`)
    if (jumpiness >= 0.5 && p.frames >= 6) bits.push('动作很跳')
    if (p.stable >= CALM_STREAK_FOR_QUIET) bits.push('局面很稳')
    bits.push(`现在${voiceLabel}`)
    return {
      gameId: p.gameId,
      name: p.name,
      frames: p.frames,
      style: {
        dominantAction: dominant,
        dominantLabel: ACTION_LABEL[dominant] || dominant,
        share,
        actionMix: topMix(p.actions).map((x) => ({
          action: x.key, label: ACTION_LABEL[x.key] || x.key, count: x.count,
          share: p.frames ? Math.round((x.count / p.frames) * 100) : 0,
        })),
        events: topMix(p.events),
        scenes: topMix(p.scenes),
        jumpiness,
        dangerShare,
        stuck: { active: Boolean(p.stuck.active), streak: Number(p.stuck.streak) || 0 },
        stable: Number(p.stable) || 0,
      },
      policy: { voice: clamp01(p.voice), voiceLabel, topics },
      brief: bits.join('；'),
      updatedAt: p.updatedAt,
    }
  }

  /**
   * 记一帧。**不改播报行为**（P0 只记录）。
   */
  const observe = ({ gameId, name, rec, screenType } = {}) => {
    const p = get(gameId)
    if (!p) return null
    if (name && !p.name) p.name = clean(name, 60)
    const f = extractFeatures(rec, screenType)
    p.frames++
    bump(p.actions, f.action)
    bump(p.events, f.event)
    bump(p.scenes, f.scene)
    bump(p.dangers, f.danger)

    /* 动作跳变率：相邻两帧的"有效动作"不一样算一次跳。 */
    if (f.action !== 'unknown' && p.prevAction && f.action !== p.prevAction) {
      p.actionChanges++
    }
    if (f.action !== 'unknown') p.prevAction = f.action

    /* 卡住：模型直接说 stuck，或者同一句画面描述连着出现 3 帧。 */
    const text = f.summary.replace(/[\s\p{P}\p{S}]/gu, '')
    if (text && text.length >= 4 && text === p.lastText) p.sameText++
    else p.sameText = text && text.length >= 4 ? 1 : 0
    p.lastText = text
    const stuckByText = p.sameText >= 3
    const stuckByModel = f.action === 'stuck'
    const wasStuck = Boolean(p.stuck.active)
    p.stuck.active = Boolean(stuckByText || stuckByModel)
    p.stuck.streak = stuckByText ? p.sameText : (stuckByModel ? Math.max(1, p.stuck.streak) : 0)

    /* 稳定局面：连续几帧平平安安（用来"该安静时安静"）。 */
    p.stable = f.calm ? (Number(p.stable) || 0) + 1 : 0

    p.updatedAt = now()
    /* 流水日志：卡住状态变化必记；其余最多 20 秒一条。 */
    const changed = wasStuck !== p.stuck.active
    if (changed || now() - (p.lastLoggedAt || 0) >= LOG_INTERVAL_MS) {
      p.lastLoggedAt = now()
      appendLog({
        at: p.updatedAt, gameId: p.gameId, frames: p.frames,
        action: f.action, event: f.event, danger: f.danger, scene: f.scene,
        stuck: p.stuck.active, stable: p.stable, brief: snapshot(p.gameId)?.brief || '',
      })
    }
    save()
    return snapshot(p.gameId)
  }

  const cooldownOf = (category, nag) => {
    const base = TOPIC_COOLDOWN_MS[category] || TOPIC_COOLDOWN_MS.chatter
    /* 🔴 2026-11-20：重复惩罚原来最多翻到 4 倍（20s→80s）。
     *   游戏是连续陪伴，一句被挡就整段哑 80 秒，太狠。收到 2 倍。 */
    const repeat = Math.min(3, Number(nag?.repeat) || 0)
    return Math.round(base * Math.min(2, 1 + repeat * 0.5))
  }

  /**
   * P1：这一条到底说不说。
   * @param {object} input
   *   gameId / topic（话题键）/ category（important|chatter|stuck|guide）
   *   worth（模型给的价值，null=不知道）/ important（是不是必须说的）
   */
  const shouldSpeak = ({ gameId, topic, category = 'chatter', worth = null, important = false } = {}) => {
    const p = get(gameId)
    if (!p) return { speak: true, reason: 'no-profile' }
    const key = topicKeyOf(topic)
    const nag = (key && p.nag[key]) ? p.nag[key] : null
    if (nag && nag.lastAt) {
      const cd = cooldownOf(category, nag)
      const since = now() - nag.lastAt
      if (since < cd) {
        /* 这次被冷却挡下 ⇒ 记一次重复，下次冷却更长。 */
        nag.repeat = Math.min(5, (Number(nag.repeat) || 0) + 1)
        p.nag[key] = nag
        save()
        return { speak: false, reason: 'topic-cooldown', waitMs: cd - since }
      }
    }
    if (!important && category === 'chatter') {
      /* ⭐ 2026-11-11：游戏不再用 worth 门槛卡她。
       *   稳定局面只保留话题冷却/重复惩罚，不再因为“worth 低”整句吞掉。
       *   （CALM_WORTH_BAR 仍保留给旧画像统计，不再参与 speak/不 speak 判断。） */
    }
    return { speak: true, reason: 'allowed', threshold: CALM_WORTH_BAR }
  }

  /** 说过了 ⇒ 记进这个话题的冷却。 */
  const markSpoke = ({ gameId, topic, category = 'chatter' } = {}) => {
    const p = get(gameId)
    if (!p) return null
    const key = topicKeyOf(topic)
    if (!key) return null
    const prev = p.nag[key] || { count: 0, repeat: 0, lastAt: 0 }
    p.nag[key] = {
      count: (Number(prev.count) || 0) + 1,
      repeat: Number(prev.repeat) || 0,
      lastAt: now(),
      category,
    }
    /* 话题太多就淘汰最老的（按最后说话时间）。 */
    const keys = Object.keys(p.nag)
    if (keys.length > MAX_TOPICS) {
      keys.sort((a, b) => (p.nag[a].lastAt || 0) - (p.nag[b].lastAt || 0))
      for (const k of keys.slice(0, keys.length - MAX_TOPICS)) delete p.nag[k]
    }
    p.updatedAt = now()
    save()
    return p.nag[key]
  }

  /** 面板/接口用：当前游戏 + 每款游戏的画像。 */
  const state = (gameId) => {
    const ids = Object.keys(store.games || {})
    return {
      file,
      logFile,
      games: ids.map((id) => snapshot(id)).filter(Boolean),
      current: gameId ? snapshot(gameId) : null,
    }
  }

  const brief = (gameId) => snapshot(gameId)?.brief || ''

  return { observe, shouldSpeak, markSpoke, snapshot, brief, state, file, logFile }
}
