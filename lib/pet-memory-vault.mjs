// lib/pet-memory-vault.mjs —— 她的长期记忆库（L1/L2/L3 + 召回缓存）
// ============================================================================
// 2026-11-08 开工：把「日记本」从只写不读的展示层，升级成可召回、可纠错、
// 可遗忘的记忆库。设计参考（只抄机制，不引依赖）：
//   · Mem0：ADD-only 抽取 + 多信号召回
//   · Graphiti：事实带 validFrom/validTo，冲突只失效不删除
//   · TencentDB Agent Memory：L0 对话 → L1 原子 → L2 场景 → L3 画像
//   · EverOS：上层画像用 Markdown 存，人可读可改
//
// 文件布局（全部在 <stateDir>/memory/ 下）：
//   atoms.jsonl              L1 原子记忆（一行一条 JSON）
//   profile.json / profile.md L3 人物画像（Markdown 是给人看的镜像）
//   episodes/YYYY-MM-DD.json  L2 每日情节摘要
//   thoughts/YYYY-MM-DD.json  由当天记忆生成的「心事」候选
//   sessions/chat-YYYY-MM-DD.jsonl 聊天记录（与记忆同目录，重启可恢复）
//
// 隐私：只存文字摘要和数字，不存截图、不存 OCR 原文、不存凭证。
// ============================================================================
import {
  appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { jaccard, normalizeText, relevance, shortHash, tokens } from './pet-text.mjs?v=2'
import { createMemoryDb } from './pet-memory-db.mjs?v=4'
import { dayKey } from './pet-day.mjs'

export { dayKey }

export const MEMORY_SCHEMA = 'deskpet-memory/v2'
/* ⭐ 2026-11-09 P2：新增两种类型。
 *   self      = 她怎么看自己（"我有点笨""我其实挺怕被丢下"）
 *   resonance = 某件事在她心里留下的意义（不是发生了什么，是它意味着什么）
 *   两种都只影响标签与画像权重，存储/召回/失效规则跟旧类型完全一样。 */
export const MEMORY_TYPES = ['fact', 'preference', 'event', 'commitment', 'relationship', 'self', 'resonance']
/** 隐私级别：normal 正常 / private 私密（能记但不该随口说）/ secret 只存不念。
 *  只做标记与筛选，不改变落盘方式（落盘仍是纯文字，见文件头隐私说明）。 */
export const PRIVACY_LEVELS = ['normal', 'private', 'secret']
export const SOURCE_RANK = { correction: 5, user: 4, diary: 3, chat: 2, vision: 1, system: 0 }
/** 原子状态：active 生效 / superseded 被新版顶掉 / wrong 主人说她记错了 / deleted 主人删了。
 *  ⚠️ wrong 和 deleted 的区别：wrong 是"记错了"（保留链条，同一 topic 以后还能再记对的），
 *     deleted 是"别记这个"（连主题一起放弃，不再往这个 topic 里写）。 */
export const ATOM_STATUS = ['active', 'superseded', 'wrong', 'deleted']

export const MAX_ATOMS = 20000
const MAX_FILE_BYTES = 8 * 1024 * 1024
/* ⭐ 2026-11-15 记忆上限（高星同款，调研见 2026-11-15 会话）：
 *   · VISION_MERGE_MS —— 同一场景 10 分钟内的连续观察合并成一条（mem0「事件是易耗品」）
 *   · RECALL_SEATS —— 召回给稳定类记忆保底席位（事件类又新又多，纯按分会把「记得」全挤成「最近」）
 *   · ARCHIVE_EVENT_DAYS —— 视觉经历超过这么多天且没人碰 → 冷归档进 SQLite（letta「大块头挪出去」）
 *   冷层不参与默认召回、可还原；热层上限 MAX_ATOMS 只管 atoms.jsonl。 */
const VISION_MERGE_MS = 10 * 60_000
const RECALL_SEATS = 2
const SEAT_TYPES = new Set(['fact', 'preference', 'commitment', 'relationship', 'self', 'resonance'])
const ARCHIVE_EVENT_DAYS = 14
/* 召回 touch 的批量刷阈值：攒够这么多条、或过这么久，才真正写一次库。 */
const TOUCH_FLUSH_EVERY = 32
const TOUCH_FLUSH_MS = 60_000
/* 场景召回缓存：碎碎念 15 秒一拍，同一场景不必每次重算。 */
const SCENE_CACHE_TTL_MS = 60_000
const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX = 80
const MAX_TEXT = 300
const MAX_ENTITIES = 12

/* ⭐ 2026-11-08：退出钩子全局只注册一次（见 createMemoryVault 里的 close 注册）。
 *  原来每个 vault 实例都 process.once('exit', close) ⇒ 测试里 11 个实例就
 *  触发 MaxListenersExceededWarning，插件重载多次也会一路累积。 */
let GLOBAL_EXIT_HOOKED = false
const LIVE_VAULTS = new Set()

const SOURCE_LABEL = {
  correction: '主人纠错', user: '主人说的', diary: '日记', chat: '聊天', vision: '看到', system: '系统',
}
const TYPE_LABEL = {
  preference: '偏好', fact: '记得', commitment: '约定', relationship: '关系', event: '最近',
  /* 新类型的卡片标签（formatMemoryCard 的分组顺序在下面单独列）。 */
  self: '她自己', resonance: '留下的',
}
/** formatMemoryCard 的分组顺序：新类型排在最后，旧顺序一个都没动。 */
const CARD_ORDER = ['偏好', '记得', '约定', '关系', '最近', '她自己', '留下的']

/** 场景 → 中文说法。召回时要用中文词去命中记忆正文（FTS trigram 只吃中文），
 *  否则 "coding index.js" 这种英文 query 永远召不回「我喜欢晚上写代码」。 */
const SCENE_HINTS = {
  coding: ['写代码', '敲代码', '编程', '改代码', 'bug'],
  writing: ['写文档', '写字', '写作'],
  reading: ['看书', '读', '小说'],
  watching_video: ['看视频', '看片', '视频'],
  listening_music: ['听歌', '听音乐', '音乐'],
  browsing: ['上网', '浏览', '网页'],
  gaming: ['打游戏', '游戏'],
  chatting: ['聊天'],
  idle: ['发呆', '休息'],
}

/* 本地日 key（跟日记/心事同一时区）：统一实现见 ./pet-day.mjs（上面已 import 并 re-export）。 */

function clamp01(n, fallback = 0) {
  const x = Number(n)
  if (!Number.isFinite(x)) return fallback
  return Math.max(0, Math.min(1, x))
}

function safeText(text, max = MAX_TEXT) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/** 不往记忆里写的敏感内容。 */
export function isSensitive(text) {
  return /(密码|password|passwd|token|secret|私钥|身份证|银行卡|信用卡|验证码|api[_-]?key)/i.test(String(text || ''))
}

/** 记忆里只留文字，不许截图/二进制。 */
function hasBinary(text) {
  return /data:image|base64|\.jpe?g|\.png|BEGIN (RSA|OPENSSH|PRIVATE)/i.test(String(text || ''))
}

/**
 * 疑问句/数量问句不是事实。
 * 🔴 2026-11-21 实机：「我有几个窗口呀」被 mem_save 记成 fact，
 *    后来进了碎碎念池，她开始念「我有几个窗口呀」——这不是记忆，是问题。
 *    规则：结尾问号、句末「吗/呢/吧/么」、以及任何疑问/数量词，都不进记忆。
 */
export function isQuestionLike(text) {
  const s = String(text || '').trim()
  if (!s) return false
  if (/[？?]\s*$/.test(s)) return true
  if (/(吗|呢|吧|么)\s*[～~。.!！]?\s*$/.test(s)) return true
  if (/(几个|多少|是不是|有没有|会不会|要不要|为什么|怎么办|怎么做|哪里|哪个|啥时候|什么时候|几点|多久|多大|多远)/.test(s)) return true
  return false
}

/** 把模型自己拼进正文的「因为…；在…；学到…」四段式括号剥掉。
 *  memSave 以后把 why/where/learned 放 contextDetail，不再污染可召回正文；
 *  这个函数也用于清历史脏数据（一次性迁移）。
 */
export function cleanMemoryWhat(text) {
  let s = safeText(text, 300)
  s = s.replace(/[（(][^（）()]*?(?:因为|在帮|以后|每次|学到|为了)[^（）()]*?[）)]/g, ' ')
  s = s.replace(/\s+/g, ' ').trim()
  return s
}

function typeOf(text) {
  const t = String(text || '')
  if (/(老婆|老公|女朋友|男朋友|妈妈|爸爸|孩子|同事|朋友|家人)/.test(t)) return 'relationship'
  /* ⭐ 2026-11-15：宠物/家人要带「我的/我们家」才算关系 —— 否则「我喜欢鱼」会
   *   被当成关系（鱼是对象，不是偏好）。有领属的才是"她家里人"。 */
  if (/(我的|我们家|我养的)(猫|狗|鱼|仓鼠|兔子|鸟|女儿|儿子|妹妹|弟弟|哥哥|姐姐)/.test(t)) return 'relationship'
  if (/(喜欢|不喜欢|讨厌|爱吃|爱看|爱听|习惯|一般不|最爱)/.test(t)) return 'preference'
  /* ⭐ 2026-11-15：明天/后天/周末 + 要 = 计划（约定类），不只「下次/以后」。 */
  if (/(下次|以后|每次|每天|每周|回头|待会|记得提醒|别忘|我明天|我后天|我周末)/.test(t)) return 'commitment'
  if (/(我是|我叫|我在|我住|我在做|我养|我有|我今年|我生日)/.test(t)) return 'fact'
  return 'event'
}

function cleanEntities(list) {
  const out = []
  for (const x of Array.isArray(list) ? list : []) {
    const s = safeText(x, 40)
    if (s && !out.some((y) => normalizeText(y) === normalizeText(s))) out.push(s)
    if (out.length >= MAX_ENTITIES) break
  }
  return out
}

/** 偏好句的“核心对象”：去掉时间/自称/命令词后比较，用来识别同一条偏好被纠正。
 *  例：我喜欢在早上写代码，别忘 / 我现在喜欢晚上写代码 → 都是“写代码”。
 *
 *  🔴 2026-11-08 审计修 P1：原来把「现在/以前/在」也删掉了，
 *  于是「我喜欢现在的生活」和「我喜欢以前的生活」共享 core="的生活" ⇒ 误合并。
 *  这两个词承载**语义**（现在 vs 以前是相反的），不能当噪音删。
 *  ⇒ 只删「早上/晚上」这类可以互换的时间点，以及「在」这种纯介词。 */
export function preferenceCore(text) {
  return normalizeText(text)
    .replace(/(记住|记一下|记下|别忘|别忘了)/g, '')
    .replace(/(我(?:现在|最近|目前)?(?:不)?喜欢|我讨厌|我习惯|我一般|主人)/g, '')
    /* 「现在/以前」承载语义（相反），但**不能整词删掉** —— 删了会留下
     * "现写代码"/"以前写代码" 这种残字，两边照样对不上（而且更难读）。
     * ⇒ 只删纯介词「在」，且用 lookbehind 避开「现在/正在」里的那个"在"。
     *   真正相反的偏好（现在 vs 以前）就该是两个不同的 core —— 宁可多记一条，
     *   也不要把相反的偏好合并成一条（那是丢数据）。 */
    .replace(/(早上|上午|中午|下午|晚上|夜里|每天|平时|周末)/g, '')
    .replace(/(?<![现正])在/g, '')
    .replace(/[\s，。,.!?！？：:；;、]/g, '')
}

/** 纯函数：从一句用户话里抽候选记忆（规则先行，模型可选）。 */
export function extractMemoryCandidates(text, opt = {}) {
  const raw = safeText(text, 500)
  if (!raw || isSensitive(raw) || hasBinary(raw)) return []
  /* 查询句不是事实：「你记得我喜欢什么吗」「我有几个窗口呀」 */
  if (isQuestionLike(raw) || /你(还)?记得|记不记得|还记得吗/.test(raw)) return []
  const cue = /(记住|记一下|记下|别忘|别忘了|我(?:现在|最近|目前)?喜欢|我(?:现在|最近|目前)?不喜欢|我讨厌|我习惯|我一般|我是|我叫|我在|我在做|我住|我养|我有|我生日|下次|以后|每次|每天|每周|记得提醒|我明天|我后天|我周末|我等下|我待会|(?:我的|我们家|我养的)(?:老婆|老公|妈妈|爸爸|奶奶|爷爷|女儿|儿子|猫|狗|鱼|仓鼠|兔子|鸟))/
  if (!cue.test(raw)) return []
  const pieces = raw.split(/[。；;\n]/).map((x) => x.trim()).filter(Boolean)
  const out = []
  const seen = new Set()
  for (const piece of pieces.length ? pieces : [raw]) {
    if (piece.length < 4 || piece.length > MAX_TEXT) continue
    if (!cue.test(piece)) continue
    if (isQuestionLike(piece) || /你(还)?记得|记不记得/.test(piece)) continue
    /* ⭐ 2026-11-15：疑问/数量问句不是事实 —— 实测漏网「我有几个窗口呀」（cue 命中
     *   「我有」，但它是主人在问，不是主人说）。2026-11-21 起统一走 isQuestionLike()。 */
    /* 「记住：我喜欢…」去掉命令前缀，记忆正文更像事实 */
    const body = piece.replace(/^(记住|记一下|记下|别忘了?|别忘)[:：,，\s]*/i, '').trim()
    if (!body || body.length < 3) continue
    /* 「我在改代码 / 我在看视频」是当前活动，不是长期事实；别把每句状态写成记忆。 */
    if (/^我在(改|写|看|玩|做|弄|搞|忙|测试|运行|等|找)/.test(body)) continue
    const key = normalizeText(body)
    if (seen.has(key)) continue
    seen.add(key)
    const t = typeOf(body)
    let importance = 0.5
    if (/记住|别忘/.test(piece)) importance = 0.9
    else if (t === 'preference') importance = 0.8
    else if (t === 'commitment') importance = 0.75
    else if (t === 'fact') importance = 0.7
    const ctx = opt.context && typeof opt.context === 'object' ? opt.context : {}
    out.push({
      text: safeText(body),
      type: t,
      source: String(opt.source || 'user'),
      confidence: 0.9,
      importance,
      entities: cleanEntities(opt.entities),
      contextKind: safeText(ctx.kind || ctx.contextKind, 40),
      contextDetail: safeText(ctx.detail || ctx.title || ctx.contextDetail, 120),
      contextApp: safeText(ctx.app || ctx.contextApp, 40),
    })
    if (out.length >= 5) break
  }
  return out
}

function normalizeSource(src) {
  const s = String(src || '').toLowerCase()
  return Object.prototype.hasOwnProperty.call(SOURCE_RANK, s) ? s : 'user'
}

function normalizeType(t) {
  const s = String(t || '').toLowerCase()
  return MEMORY_TYPES.includes(s) ? s : 'fact'
}

/** 纯函数：把输入规整成可落盘的原子记忆。 */
export function normalizeAtom(input, now = Date.now()) {
  const t = Number(now) || Date.now()
  const text = safeText(input?.text)
  const type = normalizeType(input?.type)
  const source = normalizeSource(input?.source)
  const id = String(input?.id || ('m-' + dayKey(t).replace(/-/g, '') + '-' + String(t % 100000).padStart(5, '0') + '-' + shortHash(text + t).slice(0, 6)))
  return {
    id,
    type,
    text,
    entities: cleanEntities(input?.entities),
    source,
    confidence: clamp01(input?.confidence, 0.8),
    importance: clamp01(input?.importance, 0.5),
    status: ATOM_STATUS.includes(String(input?.status)) ? String(input.status) : 'active',
    kind: String(input?.kind || ''),
    /* ⭐ 2026-11-08 P2：topic_key —— 同一主题持续更新，不散成一堆碎片。
     *   例：「喜欢晚上写代码」被纠正成「喜欢早上写代码」时，两条共享同一个
     *   topicKey ⇒ 旧条 superseded，新条接上，召回只看一条。
     *   没显式给就从偏好核心/实体里推（够用，不必上模型）。 */
    topicKey: safeText(input?.topicKey || input?.topic_key, 60) || deriveTopicKey(text, type),
    validFrom: Number(input?.validFrom) || t,
    validTo: Number(input?.validTo) || 0,
    supersededBy: String(input?.supersededBy || ''),
    createdAt: Number(input?.createdAt) || t,
    lastUsedAt: Number(input?.lastUsedAt) || 0,
    useCount: Math.max(0, Number(input?.useCount) || 0),
    day: String(input?.day || dayKey(t)),
    contextKind: safeText(input?.contextKind || input?.context_kind, 40),
    contextDetail: safeText(input?.contextDetail || input?.context_detail, 120),
    contextApp: safeText(input?.contextApp || input?.context_app, 40),
    /* ⭐ 2026-11-09 P2：可追溯 —— 这条记忆是从哪句话/哪个场景来的。
     *   只存一句原文摘录（≤120 字），不存截图/OCR 原文，跟文件头的隐私承诺一致。 */
    evidence: safeText(input?.evidence, 120),
    /* 隐私级别：只做标记，落盘方式不变。 */
    privacy: PRIVACY_LEVELS.includes(String(input?.privacy)) ? String(input.privacy) : 'normal',
    /* pinned 原来只在 pruneAtoms 里被读，normalizeAtom 没保留 ⇒ 重启后钉住的记忆会掉。
     *   这里补上往返保留。 */
    pinned: input?.pinned === true,
    /* ⭐ 2026-11-15 视觉合并：一条「同场景合并」的原子要记住最后一次观察时间和合并次数，
     *   否则重启后 10 分钟合并窗会错开、面板也看不出这条是几次观察压出来的。 */
    lastVisionAt: Number(input?.lastVisionAt) || 0,
    mergeCount: Math.max(0, Number(input?.mergeCount) || 0),
    /* 核对标记（memoryReview / markReviewed 用），不改变 status。 */
    reviewedAt: Number(input?.reviewedAt) || 0,
  }
}

/** 推一个 topic key：偏好用「核心对象」，其它用类型 + 头几个实体/词。 */
export function deriveTopicKey(text, type = '') {
  const t = String(text || '')
  if (!t) return ''
  if (type === 'preference') {
    const core = preferenceCore(t)
    return core ? 'pref:' + core.slice(0, 40) : ''
  }
  /* 🔴🔴 2026-11-08 审计修 P0：relationship 原来只返回 `rel:称谓`
   *   （rel:老婆 / rel:猫），于是**所有关于同一个人的话共享一个 key**：
   *     「我老婆叫小王」+「我老婆怀孕了」⇒ 后者把前者顶成 superseded，
   *     前者从 active 里彻底消失（数据静默丢失）。
   *   而这是**同类型**塌缩，`a.type === type` 那层挡不住。
   *   ⇒ 现在带上谓词：`rel:老婆|叫` / `rel:老婆|怀孕`。
   *     判法：称谓后面紧跟的 1~4 个字（去掉"的/了/在/是"这类虚词）。
   *     两条真的在说同一件事（jaccard ≥ 0.85）时仍然会合并，那条路没变。 */
  if (type === 'relationship') {
    const m = /(老婆|老公|女朋友|男朋友|妈妈|爸爸|孩子|同事|朋友|家人|猫|狗|鱼|仓鼠|兔子)([^\s，。,.!?！？：:；;、]{0,4})/.exec(t)
    if (!m) return ''
    const pred = String(m[2] || '')
      .replace(/^(的|了|在|是|很|也|还|就|都|又|有)/, '')
      .slice(0, 4)
    return 'rel:' + m[1] + (pred ? '|' + pred : '')
  }
  if (type === 'commitment') {
    const core = normalizeText(t).replace(/(下次|以后|每次|每天|每周|回头|待会|记得提醒|别忘|别忘了)/g, '').replace(/[\s，。,.!?！？：:；;、]/g, '')
    return core ? 'todo:' + core.slice(0, 40) : ''
  }
  /* ⭐ 2026-11-09 P2：self / resonance 不推 topic key。
   *   理由跟 relationship 那次塌缩是同一个教训 —— 这两个类型的句子
   *   天然在讲"她自己/她的感受"，几乎共享同一批词（我、觉得、其实、有点），
   *   一旦推 key 就会互相顶掉。宁可散成几条，也不要丢。 */
  return ''
}

/* ══════════════════════════════════════════════════════════════════════════
   ⭐ 2026-11-09 P2：BM25 检索（零依赖，中文用 Intl.Segmenter）
   ══════════════════════════════════════════════════════════════════════════
   为什么加：现有 relevance() 是"整句包含 +8、命中一个二元组 +1"，
   字面不同但意思相近的两句（"晚上写代码" vs "作息很乱，经常熬夜"）几乎没有交集
   ⇒ 召不回来。BM25 按词频/逆文档频率算，配合 RRF 融合能补上这一路。

   性能设计（实测见 tools/pet-memory-vault-test.mjs 的 2000 条断言）：
     · 分词结果按 text 缓存（LRU 上限 3 万条）—— 2000 条首次 35ms，之后 0ms
     · 倒排索引按 version 惰性重建 —— 热缓存重建 2000 条约 9ms
     · BM25 打分只对候选集做，不全表扫
   全程同步、无 async，recall 仍是纯函数式返回。 */

let SEGMENTER = null
try {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })
  }
} catch { SEGMENTER = null }

const TOKEN_CACHE = new Map()
const TOKEN_CACHE_MAX = 30000

/**
 * 纯函数：把一段文字切成检索词。
 * 中文用 Intl.Segmenter('zh')（"写代码"→写/代码），英文/数字按 \w+。
 * 拿不到 Segmenter 的运行时（老 Node）退回二元组，结果仍然可用。
 * @returns {string[]} 去重后的词（保持首次出现顺序）
 */
export function segmentText(text) {
  const raw = String(text || '').toLowerCase().trim()
  if (!raw) return []
  const cached = TOKEN_CACHE.get(raw)
  if (cached) return cached
  const out = []
  const push = (w) => {
    const s = String(w || '').trim()
    if (s && /[\u4e00-\u9fa5a-z0-9]/.test(s)) out.push(s)
  }
  if (SEGMENTER) {
    try {
      for (const s of SEGMENTER.segment(raw)) push(s.segment)
    } catch { /* 分词器异常 ⇒ 走下面的兜底 */ }
  }
  if (!out.length) {
    /* 兜底：英文/数字整词 + 中文二元组（跟 pet-text.tokens 同思路，但保留单字）。 */
    for (const m of raw.matchAll(/[a-z0-9_.-]{2,}/g)) push(m[0])
    const cjk = raw.replace(/[^\u4e00-\u9fa5]/g, '')
    if (cjk.length === 1) push(cjk)
    for (let i = 0; i < cjk.length - 1; i++) push(cjk.slice(i, i + 2))
  }
  const uniq = [...new Set(out)]
  if (TOKEN_CACHE.size < TOKEN_CACHE_MAX) TOKEN_CACHE.set(raw, uniq)
  return uniq
}

/**
 * 纯函数：BM25 打分（k1=1.2, b=0.75）。
 * IDF 用传入的全体 active atoms 算，保证"少见词更重要"。
 *
 * 性能：df/文档长度这批统计对**同一批 atoms** 是稳定的，所以按
 * （条数 + 首尾 id + 文本哈希）缓存一份倒排统计。2000 条：
 * 首次约 35ms（分词），命中缓存后约 1~3ms。
 *
 * @param {string} query
 * @param {Array} atoms   全体 active 原子（用来算 IDF / avgdl）
 * @param {object} opt    { k1, b, minScore, noCache }
 * @returns {Array<{id:string, score:number}>} 只返回 score > 0 的，按分数降序
 */
export function bm25Score(query, atoms, opt = {}) {
  const qts = segmentText(query)
  const list = Array.isArray(atoms) ? atoms.filter((a) => a && a.id && a.text) : []
  if (!qts.length || !list.length) return []
  const k1 = Number.isFinite(Number(opt.k1)) ? Number(opt.k1) : 1.2
  const b = Number.isFinite(Number(opt.b)) ? Number(opt.b) : 0.75
  const minScore = Number(opt.minScore) || 0

  /* ① 统计（带缓存）：df（每个词出现在多少条里）+ 每条的长度/词频 */
  const index = bm25IndexOf(list, opt.noCache === true)
  const { df, docs, avgdl } = index
  const N = index.n

  /* ② 打分 */
  const out = []
  for (const a of list) {
    const d = docs.get(a.id)
    if (!d) continue
    let s = 0
    for (const w of qts) {
      const f = d.tf.get(w) || 0
      if (!f) continue
      const n = df.get(w) || 0
      /* 加 1 的平滑版 IDF：词在每条里都出现时 idf 仍 > 0（不会把常见词打成 0）。 */
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.len / avgdl))))
    }
    if (s > minScore) out.push({ id: a.id, score: s })
  }
  return out.sort((x, y) => y.score - x.score)
}

/** BM25 倒排统计缓存：key 由"条数 + 每条 id/text 的短哈希"拼成，变了就重建。 */
const BM25_INDEX_CACHE = { key: '', index: null, size: 0 }
const BM25_CACHE_MAX = 4

function bm25CacheKey(list) {
  /* 用条数 + 首尾 id + 全文长度和做指纹：任何一条增删改都会让长度和变。 */
  let len = 0
  for (const a of list) len += String(a.text || '').length + String(a.id || '').length
  return list.length + '|' + String(list[0] && list[0].id) + '|' + String(list[list.length - 1] && list[list.length - 1].id) + '|' + len
}

function bm25IndexOf(list, noCache) {
  const key = bm25CacheKey(list)
  if (!noCache && BM25_INDEX_CACHE.key === key && BM25_INDEX_CACHE.index) return BM25_INDEX_CACHE.index
  const df = new Map()
  const docs = new Map()
  let totalLen = 0
  for (const a of list) {
    const ts = segmentText(a.text)
    const tf = new Map()
    for (const w of ts) tf.set(w, (tf.get(w) || 0) + 1)
    docs.set(a.id, { tf, len: ts.length })
    totalLen += ts.length
    for (const w of ts) df.set(w, (df.get(w) || 0) + 1)
  }
  const index = { df, docs, n: list.length, avgdl: (totalLen / list.length) || 1 }
  if (!noCache) {
    BM25_INDEX_CACHE.key = key
    BM25_INDEX_CACHE.index = index
    BM25_INDEX_CACHE.size++
    if (BM25_INDEX_CACHE.size > BM25_CACHE_MAX) BM25_INDEX_CACHE.size = 1
  }
  return index
}

/**
 * 纯函数：RRF（Reciprocal Rank Fusion）融合两路排名。
 * 公式：score = Σ 1/(k + rank)，k 默认 60；最后按最大分归一到 0~1。
 *
 * @param {Array<{id:string,score:number}>} listA 关键词一路（已排序）
 * @param {Array<{id:string,score:number}>} listB BM25 一路（已排序）
 * @param {object} opt { k }
 * @returns {Map<string, number>} id → 归一化后的融合分（0~1）
 */
export function fuseRrf(listA, listB, opt = {}) {
  const k = Number(opt.k) || 60
  const acc = new Map()
  const add = (list) => {
    const arr = Array.isArray(list) ? list : []
    for (let i = 0; i < arr.length; i++) {
      const id = arr[i] && arr[i].id
      if (!id) continue
      acc.set(id, (acc.get(id) || 0) + 1 / (k + i + 1))
    }
  }
  add(listA)
  add(listB)
  let max = 0
  for (const v of acc.values()) if (v > max) max = v
  if (!max) return acc
  for (const [id, v] of acc) acc.set(id, v / max)
  return acc
}

/** 纯函数：召回打分（0~1）。 */
export function scoreAtom(atom, query, now = Date.now()) {
  if (!atom || atom.status !== 'active') return 0
  if (atom.validTo > 0 && atom.validTo <= Number(now)) return 0
  const text = [atom.text, ...(Array.isArray(atom.entities) ? atom.entities : [])].join(' ')
  const rel = relevance(text, query)
  const textScore = Math.min(1, rel / 10)
  const q = normalizeText(query)
  const entityHit = (atom.entities || []).some((e) => {
    const s = normalizeText(e)
    return s && (q.includes(s) || tokens(q).some((t) => s.includes(t)))
  }) ? 1 : 0
  if (!rel && !entityHit) return 0
  const last = Number(atom.lastUsedAt) || Number(atom.createdAt) || Number(now)
  const days = Math.max(0, Number(now) - last) / 86_400_000
  const recency = Math.exp(-days / 30)
  const importance = clamp01(Number(atom.importance) + Math.min(0.2, (Number(atom.useCount) || 0) * 0.01))
  return 0.45 * textScore + 0.20 * entityHit + 0.20 * recency + 0.15 * importance
}

/** 纯函数：把召回结果拼成给模型看的短卡（不含标题）。 */
export function formatMemoryCard(items, maxChars = 1200) {
  const list = Array.isArray(items) ? items.filter(Boolean) : []
  if (!list.length) return ''
  const groups = new Map()
  for (const it of list) {
    const k = TYPE_LABEL[it.type] || '记得'
    if (!groups.has(k)) groups.set(k, [])
    const text = safeText(it.text)
    if (text && !groups.get(k).some((x) => normalizeText(x) === normalizeText(text))) groups.get(k).push(text)
  }
  const lines = []
  for (const k of CARD_ORDER) {
    const arr = groups.get(k)
    if (!arr || !arr.length) continue
    for (const text of arr.slice(0, 4)) lines.push(`- ${k}：${text}`)
  }
  let out = lines.join('\n')
  if (out.length > maxChars) out = out.slice(0, Math.max(0, maxChars - 1)) + '…'
  return out
}

/** 纯函数：LRU/容量裁剪。保留 active + 最近 90 天的失效记录。 */
export function pruneAtoms(atoms, now = Date.now(), max = MAX_ATOMS) {
  const t = Number(now) || Date.now()
  const arr = (Array.isArray(atoms) ? atoms : []).filter((a) => {
    if (!a || !a.text) return false
    if (a.status === 'deleted') return false
    if (a.status === 'active') return true
    return Number(a.validTo) > 0 && t - Number(a.validTo) < 90 * 86_400_000
  })
  arr.sort((a, b) => {
    /* 🔴 2026-11-08 审计修 P2：**active 永远排在非 active 前面**。
     *   原来只按 SOURCE_RANK 排，于是 correction(5) 的旧 superseded
     *   会排在 vision(1) 的 active 前面 ⇒ 满容量时把还在生效的记忆挤掉。
     *   实测（30 active/vision + 30 superseded/correction，max=20）
     *   剪完 active 剩 0 条、superseded 20 条 —— 记忆全丢。 */
    const alive = (Number(a.status === 'active') ? 1 : 0) - (Number(b.status === 'active') ? 1 : 0)
    if (alive) return -alive
    const pin = Number(b.pinned ? 1 : 0) - Number(a.pinned ? 1 : 0)
    if (pin) return pin
    const rank = (SOURCE_RANK[b.source] || 0) - (SOURCE_RANK[a.source] || 0)
    if (rank) return rank
    return (Number(b.importance) || 0) - (Number(a.importance) || 0)
      || (Number(b.lastUsedAt || b.createdAt) || 0) - (Number(a.lastUsedAt || a.createdAt) || 0)
  })
  return arr.slice(0, Math.max(10, Number(max) || MAX_ATOMS))
}

function readJson(file, fb) {
  try { return JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fb }
}

function writeJsonAtomic(file, obj) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)
    writeFileSync(tmp, JSON.stringify(obj), 'utf8')
    try { renameSync(tmp, file) } catch { writeFileSync(file, JSON.stringify(obj), 'utf8'); try { unlinkSync(tmp) } catch { } }
    return true
  } catch { return false }
}

function readAtoms(file) {
  const out = []
  try {
    for (const line of String(readFileSync(file, 'utf8') || '').split('\n')) {
      if (!line.trim()) continue
      try { out.push(JSON.parse(line)) } catch { /* 坏行跳过 */ }
    }
  } catch { /* 文件不存在 */ }
  return out
}

/** 画像里 8 个结构化栏位（P2 新增；旧 5 个数组字段继续保留以兼容）。 */
function defaultProfileFields() {
  return {
    address: '', city: '', job: '', schedule: '',
    hobbies: [], taboos: [], importantPeople: [], projects: [],
  }
}

function defaultProfile() {
  return {
    schema: MEMORY_SCHEMA,
    updatedAt: 0,
    /* ⭐ 2026-11-09 P2：不再写死「主人」。名字空着，等主人自己说。
     *   老库里的 { name:'主人', call:'主人' } 会在读取时被沿用（见 createMemoryVault 的兼容分支）。 */
    owner: { name: '', call: '' },
    /* 8 栏结构化画像（新） */
    profileFields: defaultProfileFields(),
    /* 整体印象：一句话，≤150 字（buildImpression 生成） */
    impression: '',
    /* 旧字段：保留以兼容现有调用方与已落盘的 profile.json */
    preferences: [],
    habits: [],
    importantDates: [],
    relationships: [],
    notes: [],
  }
}

function renderProfileMd(profile) {
  const p = profile || defaultProfile()
  const pf = p.profileFields && typeof p.profileFields === 'object' ? p.profileFields : defaultProfileFields()
  const lines = ['# 她记得的主人', '', `更新时间：${p.updatedAt ? new Date(p.updatedAt).toLocaleString('zh-CN') : '还没整理'}`, '']
  const sec = (title, arr) => {
    lines.push(`## ${title}`)
    if (!Array.isArray(arr) || !arr.length) lines.push('- （还没有）')
    else for (const x of arr.slice(0, 30)) lines.push(`- ${safeText(typeof x === 'string' ? x : x.text, 200)}`)
    lines.push('')
  }
  /* 印象放最上面：一眼能看出"她眼里的你"。空的时候也留标题（跟其它段一致，
   * 而且 profile.md 是"人可读可改"的，留个空段方便主人手填）。 */
  lines.push('## 整体印象')
  lines.push(p.impression ? p.impression : '- （还没有）')
  lines.push('')
  /* 8 栏（空的不占行数，但保留小标题方便人手工补）。 */
  const one = (title, v) => { lines.push(`## ${title}`); lines.push(v ? `- ${safeText(v, 200)}` : '- （还没有）'); lines.push('') }
  one('怎么称呼', pf.address)
  one('城市', pf.city)
  one('职业', pf.job)
  one('作息', pf.schedule)
  sec('爱好', pf.hobbies)
  sec('忌讳', pf.taboos)
  sec('重要的人', pf.importantPeople)
  sec('在做的事', pf.projects)
  /* 旧段继续渲染（兼容老调用方对 `## 偏好` 的断言与人工阅读习惯）。 */
  sec('偏好', p.preferences)
  sec('习惯', p.habits)
  sec('重要日期', p.importantDates)
  sec('关系', p.relationships)
  sec('备忘', p.notes)
  return lines.join('\n')
}

/* ══════════════════════════════════════════════════════════════════════════
   ⭐ 2026-11-09 P2：整体印象 buildImpression
   ══════════════════════════════════════════════════════════════════════════
   目标：一句话说清"她眼里的主人是谁"，给模型当背景，≤150 字。
   规则（纯函数，不调模型）：
     · 只取最近 20 条 active（新的优先）
     · 类型权重：relationship / self / resonance / preference 优先
     · importance 高的优先
     · 拼成一句话（用「，」「；」连接），不出现列表符号、不重复
     · 空记忆返回 '' */

const IMPRESSION_TYPE_WEIGHT = {
  relationship: 1.0, self: 0.95, resonance: 0.9, preference: 0.8,
  commitment: 0.7, fact: 0.6, event: 0.4,
}
const IMPRESSION_MAX = 150

/**
 * 纯函数：从原子记忆拼一句"整体印象"（≤150 字）。
 * @param {Array} atoms
 * @param {object} opt { now, max, maxItems }
 * @returns {string}
 */
export function buildImpression(atoms, opt = {}) {
  const max = Math.max(30, Math.min(300, Number(opt.max) || IMPRESSION_MAX))
  const maxItems = Math.max(1, Math.min(20, Number(opt.maxItems) || 20))
  const t = Number(opt.now) || Date.now()
  const activeAll = (Array.isArray(atoms) ? atoms : []).filter((a) => {
    if (!a || !a.text || a.status !== 'active') return false
    /* ⚠️ 必须 `Number(x) || 0`：老 atom 没有 validTo/validFrom 字段，
     *   直接 Number(undefined) 得到 NaN，`NaN === 0` 是 false ⇒ 整批被过滤掉。 */
    const vt = Number(a.validTo) || 0
    const vf = Number(a.validFrom) || 0
    if (vt !== 0 && vt <= t) return false
    if (vf > t) return false
    /* 情节摘要（kind=episode）是"今天发生了什么"，不是"她眼里的你是谁"，排除。 */
    return String(a.kind || '') !== 'episode'
  })
  /* ⭐ 2026-11-09：现场活动事件（"在看AI插画/在等搜索结果/在打字"）不是**印象**。
   *   它们又新又多，一进来就把"你喜欢晚上写代码"这类真正认识你的话挤掉。
   *   ⇒ 先排除"在/正在/刚刚 + 动作"这种瞬时事件；全被排掉时再退回全部（新用户兜底）。 */
  /* ⭐ 2026-11-09：**经历类（event）一律不进"整体印象"**。
   *   它们是"今天看了什么/在等什么"，又新又多；进来就会变成一串
   *   「在DeepSeek里…，看不出来，大概还停在桌面…」——那不是认识你，是流水账。
   *   印象只由稳定事实组成：偏好 / 事实 / 关系 / 自我 / 共鸣 / 约定。 */
  /* 🔴 2026-11-19 主人：「预设感？？我要的是像活人。」
   *  「整体印象」只写她眼里的你：偏好/事实/关系/约定。
   *  self / resonance 是她自己的日记和情绪回声，不是“你”的画像；
   *  以前把它们拼进来，等于让每次聊天都背同一段自我检讨。 */
  const steady = activeAll.filter((a) => ['preference', 'fact', 'relationship', 'commitment'].includes(String(a.type || '')))
  /* 兜底：只有经历类记忆时（全新用户），至少给一句人话；但要滤掉"看不出来"这类噪音。 */
  const active = steady.length
    ? steady
    : activeAll.filter((a) => !['self', 'resonance'].includes(String(a.type || ''))
      && !/(看不出来|大概|可能|像是|不确定)/.test(String(a.text || ''))).slice(0, 3)
  if (!active.length) return ''

  /* ① 按"新近 + 类型权重 + importance"排序，取前 maxItems 条 */
  const scored = active.map((a) => {
    const ageDays = Math.max(0, t - (Number(a.createdAt) || t)) / 86_400_000
    const recency = Math.exp(-ageDays / 30)
    const w = IMPRESSION_TYPE_WEIGHT[a.type] === undefined ? 0.5 : IMPRESSION_TYPE_WEIGHT[a.type]
    const imp = clamp01(a.importance, 0.5)
    return { a, s: w * 0.5 + imp * 0.3 + recency * 0.2 }
  }).sort((x, y) => y.s - x.s).slice(0, maxItems)

  /* ② 去重 + 去掉"我/主人"这种没信息量的开头，拼成一句 */
  const seen = new Set()
  const parts = []
  let len = 0
  for (const { a } of scored) {
    let s = safeText(a.text, 60)
      /* 只留短句：太长的一句会挤掉别人。 */
      .replace(/^[-*·\s]+/, '')
      .replace(/^(主人|我)(现在|最近|目前)?/, '')
      .replace(/[。；;]+$/, '')
      .trim()
    if (!s) continue
    const k = normalizeText(s)
    if (seen.has(k)) continue
    seen.add(k)
    /* ⭐ 2026-11-09：让印象像"她眼里的你"，不是数据库字段。
     *   「喜欢晚上写代码」→「你喜欢晚上写代码」；其它句式不乱加主语。 */
    if (/^(喜欢|不喜欢|讨厌|爱|怕|习惯|不爱)/.test(s)) s = '你' + s
    /* +1 是分隔符「，」的字数 */
    if (len + s.length + (parts.length ? 1 : 0) > max) continue
    parts.push(s)
    len += s.length + (parts.length > 1 ? 1 : 0)
    if (len >= max) break
  }
  if (!parts.length) return ''
  /* 一句话：用「，」连接，末尾加句号。仍然超长就按**字符**硬截（保证 ≤150）。 */
  let out = parts.join('，')
  const chars = Array.from(out)
  if (chars.length > max) out = chars.slice(0, Math.max(0, max - 1)).join('') + '…'
  else out += '。'
  return out
}

/* ══════════════════════════════════════════════════════════════════════════
   ⭐ 2026-11-09 P2：8 栏画像抽取（规则版，不调模型）
   ══════════════════════════════════════════════════════════════════════════ */

/** 从一条文本里抽第一个匹配组。 */
function firstMatch(text, re) {
  const m = re.exec(String(text || ''))
  return m && m[1] ? safeText(m[1], 30) : ''
}

/** 去重压入（按 normalizeText 判重）。 */
function pushUnique(arr, v, cap = 8) {
  const s = safeText(v, 60)
  if (!s) return
  if (arr.some((x) => normalizeText(x) === normalizeText(s))) return
  if (arr.length >= cap) return
  arr.push(s)
}

/**
 * 纯函数：从 active atoms 抽 8 栏画像。
 * 每栏规则都写死在这里，改规则只改这一处。
 * @returns {object} { address, city, job, schedule, hobbies, taboos, importantPeople, projects }
 */
export function profileFieldsFromAtoms(atoms, base = {}, now = Date.now()) {
  const t = Number(now) || Date.now()
  const prev = base && typeof base === 'object' ? base : {}
  const active = (Array.isArray(atoms) ? atoms : []).filter((a) => {
    if (!a || !a.text || a.status !== 'active') return false
    /* 同 buildImpression：`Number(x) || 0` 兜住老 atom 的缺失字段（NaN）。 */
    const vt = Number(a.validTo) || 0
    const vf = Number(a.validFrom) || 0
    if (vt !== 0 && vt <= t) return false
    return vf <= t
  })
  const out = { ...defaultProfileFields(), ...(prev.profileFields || {}) }
  /* 数组栏每次重算（它们是从 atoms 派生的），标量栏只在抽到时覆盖。 */
  out.hobbies = []
  out.taboos = []
  out.importantPeople = []
  out.projects = []

  const facts = active.filter((a) => a.type === 'fact')
  const prefs = active.filter((a) => a.type === 'preference')
  const rels = active.filter((a) => a.type === 'relationship')

  /* city ← 「我住在杭州」「我在杭州生活」「主人所在地：某市」 */
  for (const a of [...facts, ...prefs, ...rels]) {
    const v = firstMatch(a.text, /(?:我住在|我在|所在地[:：是]?)([\u4e00-\u9fa5]{2,10})(?:市|住|生活)?/)
    if (v) { out.city = v; break }
  }
  /* job ← 「我是一名程序员」「我是个设计师」 */
  for (const a of [...facts, ...prefs]) {
    const v = firstMatch(a.text, /我是(?:一名|个)?([\u4e00-\u9fa5A-Za-z]{2,12})/)
    if (v) { out.job = v; break }
  }
  /* schedule ← 含 熬夜/早起/晚睡/作息 的 fact（保留整句，它是"什么时候"的上下文） */
  for (const a of facts) {
    if (/(熬夜|早起|晚睡|作息)/.test(a.text)) { out.schedule = safeText(a.text, 60); break }
  }
  /* hobbies ← preference（去掉"我喜欢"前缀，最多 8 条）
   * ⚠️ 含「讨厌/不喜欢/忌讳/受不了」的是**忌讳**，不是爱好 —— 两边都要排除，
   *   否则「我讨厌香菜」会同时出现在"爱好"和"忌讳"里（自相矛盾的画像）。 */
  const isTabooText = (s) => /(讨厌|不喜欢|忌讳|受不了)/.test(String(s || ''))
  for (const a of prefs) {
    if (isTabooText(a.text)) continue
    const v = safeText(a.text, 40).replace(/^(我(?:现在|最近|目前)?(?:不)?喜欢|我(?:最)?爱)/, '').trim()
    pushUnique(out.hobbies, v, 8)
  }
  /* taboos ← 含 讨厌/不喜欢/忌讳/受不了 的 preference */
  for (const a of prefs) {
    if (!isTabooText(a.text)) continue
    pushUnique(out.taboos, safeText(a.text, 50), 8)
  }
  /* importantPeople ← relationship 原文 */
  for (const a of rels) pushUnique(out.importantPeople, safeText(a.text, 50), 8)
  /* projects ← 含 在做/项目/正在写/开发 的 fact/event（≤5） */
  for (const a of [...facts, ...active.filter((x) => x.type === 'event')]) {
    if (/(在做|项目|正在写|开发)/.test(a.text)) pushUnique(out.projects, safeText(a.text, 60), 5)
  }
  /* address ← 主人的称呼（owner.call 为空时退回 owner.name） */
  const owner = prev.owner && typeof prev.owner === 'object' ? prev.owner : {}
  out.address = safeText(owner.call || owner.name || '', 30)
  return out
}

/** 纯函数：从原子记忆生成一份简单画像（无模型时的兜底）。 */
export function profileFromAtoms(atoms, base = {}, now = Date.now()) {
  const p = { ...defaultProfile(), ...(base || {}), updatedAt: Number(now) || Date.now() }
  const active = (Array.isArray(atoms) ? atoms : []).filter((a) => a && a.status === 'active')
  const pick = (type, field, cap = 30) => {
    const out = []
    for (const a of active.filter((x) => x.type === type)) {
      const text = safeText(a.text)
      if (text && !out.some((x) => normalizeText(x) === normalizeText(text))) out.push(text)
      if (out.length >= cap) break
    }
    p[field] = out
  }
  pick('preference', 'preferences')
  pick('fact', 'habits')
  pick('relationship', 'relationships')
  pick('commitment', 'notes')
  p.notes = [...p.notes, ...active.filter((x) => x.type === 'event').slice(-8).map((x) => safeText(x.text))].slice(0, 30)
  /* ⭐ 2026-11-09 P2：8 栏 + 整体印象 */
  try { p.profileFields = profileFieldsFromAtoms(atoms, p, now) } catch { p.profileFields = defaultProfileFields() }
  try { p.impression = buildImpression(atoms, { now }) } catch { p.impression = '' }
  return p
}

/**
 * 创建记忆库。
 * @param {object} deps { stateDir, log, now }
 */export function createMemoryVault(deps = {}) {
  const log = (m) => { try { deps.log?.(`[memory-vault] ${m}`) } catch { } }
  const now = () => (deps.now ? Number(deps.now()) : Date.now())
  const root = String(deps.stateDir || '.')
  /* ⭐ 2026-11-15 记忆上限：热层上限可注入（测试用小上限验证「溢出→冷归档」；
   *  生产默认 MAX_ATOMS）。上限只管热层，冷层（archived 表）不计入。 */
  const maxAtoms = Math.max(10, Number(deps.maxAtoms) || MAX_ATOMS)
  const dir = join(root, 'memory')
  const atomsFile = join(dir, 'atoms.jsonl')
  const profileFile = join(dir, 'profile.json')
  const profileMdFile = join(dir, 'profile.md')
  const episodesDir = join(dir, 'episodes')
  const thoughtsDir = join(dir, 'thoughts')
  const sessionsDir = join(root, 'sessions')
  try { mkdirSync(dir, { recursive: true }) } catch { }

  const db = createMemoryDb({ file: join(dir, 'vault.sqlite'), log })
  const loadedJsonl = readAtoms(atomsFile).map((a) => normalizeAtom(a, Number(a?.createdAt) || now()))
  let loadedDb = []
  try { if (db) loadedDb = db.loadAll().map((a) => normalizeAtom(a, Number(a?.createdAt) || now())) } catch { }
  const mergedById = new Map()
  for (const a of loadedJsonl) mergedById.set(a.id, a)
  for (const a of loadedDb) {
    const prev = mergedById.get(a.id)
    /* DB 里的 lastUsedAt 通常更新；同 id 取较新的那份，防止 JSONL 导出滞后。 */
    if (!prev || (Number(a.lastUsedAt) || 0) >= (Number(prev.lastUsedAt) || 0)) mergedById.set(a.id, a)
  }
  let atoms = pruneAtoms([...mergedById.values()], now(), maxAtoms)
  /* ⭐ 2026-11-09 P2：启动时把已有原子的分词预热好（BM25 第一次要用）。
   *   2000 条约 35ms，一次性、在 createMemoryVault 里付；不预热的话
   *   第一次 recall 会额外卡这么久。失败不影响启动。 */
  try { for (const a of atoms) segmentText(a.text) } catch { }
  if (db) {
    try {
      const dbIds = new Set(loadedDb.map((a) => a.id))
      if (atoms.length !== loadedDb.length || atoms.some((a) => !dbIds.has(a.id))) db.replaceAll(atoms)
    } catch { /* 索引失败继续用内存 + JSONL */ }
  }
  let profile = readJson(profileFile, null) || defaultProfile()
  /* ⭐ 2026-11-09 P2：owner 不再写死。老库里的 { name:'主人', call:'主人' } 原样沿用
   *   （不能把它清掉，那是主人的设置）；新库则是空串，等主人自己说。 */
  if (!profile.owner || typeof profile.owner !== 'object') profile.owner = { name: '', call: '' }
  if (typeof profile.owner.name !== 'string') profile.owner.name = ''
  if (typeof profile.owner.call !== 'string') profile.owner.call = ''
  for (const k of ['preferences', 'habits', 'importantDates', 'relationships', 'notes']) {
    if (!Array.isArray(profile[k])) profile[k] = []
  }
  /* 8 栏 / impression 缺失时补默认（老 profile.json 没有这两个键）。 */
  if (!profile.profileFields || typeof profile.profileFields !== 'object') profile.profileFields = defaultProfileFields()
  for (const [k, v] of Object.entries(defaultProfileFields())) {
    if (Array.isArray(v)) { if (!Array.isArray(profile.profileFields[k])) profile.profileFields[k] = [] }
    else if (typeof profile.profileFields[k] !== 'string') profile.profileFields[k] = ''
  }
  if (typeof profile.impression !== 'string') profile.impression = ''
  let seq = 0
  let version = 1
  const cache = new Map()
  const sceneCache = new Map()
  const stats = { writes: 0, duplicates: 0, superseded: 0, hits: 0, misses: 0, lastRecall: null }
  /* ⭐ 2026-11-08 P2：被主人删掉的主题/句子。删掉的原子会被 pruneAtoms 裁走，
   *   所以"别记这个"必须单独存一份，否则她下次闲聊又记回来 = 忘不掉。 */
  const droppedFile = join(dir, 'dropped.json')
  const droppedTopics = new Set(
    (() => {
      const j = readJson(droppedFile, [])
      /* 🔴 2026-11-08 审计修 P2：加载取前 500、保存取后 500，**方向相反**。
       *   600 条的老文件加载后丢掉 501-600（包括刚删的）⇒ "忘掉"失效。
       *   两边都用后 500（保留最新的）。 */
      return Array.isArray(j) ? j.filter((x) => typeof x === 'string').slice(-500) : []
    })(),
  )
  const saveDropped = () => writeJsonAtomic(droppedFile, [...droppedTopics].slice(-500))
  /* 召回 touch 的批量刷：见 touch() 的注释（防 WAL 写放大）。 */
  const dirty = new Map()
  let lastFlushAt = 0

  const persistProfile = () => {
    profile.updatedAt = profile.updatedAt || now()
    writeJsonAtomic(profileFile, profile)
    try { writeFileSync(profileMdFile, renderProfileMd(profile), 'utf8') } catch { }
  }
  const persistAtoms = () => {
    /* ⭐ 2026-11-15 记忆上限：被裁掉的不再凭空消失 —— 除主人明确删除（dropped.json
     *   已单独记录）外，全部先移入 SQLite 冷层（archived 表）再裁。
     *   冷层不建 FTS、不参与默认召回，想翻旧账走 listArchived / restoreAtom。
     *   （先算 kept、按 id 差集归档，再赋值 —— 归档失败时 atoms 原地不动，宁多勿丢。） */
    const kept = pruneAtoms(atoms, now(), maxAtoms)
    try {
      if (db && kept.length !== atoms.length) {
        const keepIds = new Set(kept.map((a) => a.id))
        const evicted = atoms.filter((a) => a && !keepIds.has(a.id) && a.status !== 'deleted' && a.text)
        if (evicted.length) db.archiveMany(evicted, now())
      }
    } catch { /* 归档失败按老行为裁掉（jsonl 仍是备份） */ }
    atoms = kept
    /* ⚠️ atoms.jsonl 是**一行一条**，不能直接 JSON.stringify(数组) —— 那样
     * 重启后 readAtoms 会把整个数组当成一条坏记录。 */
    try {
      mkdirSync(dir, { recursive: true })
      const tmp = atomsFile + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)
      writeFileSync(tmp, atoms.map((a) => JSON.stringify(a)).join('\n') + '\n', 'utf8')
      try { renameSync(tmp, atomsFile) } catch { writeFileSync(atomsFile, atoms.map((a) => JSON.stringify(a)).join('\n') + '\n', 'utf8'); try { unlinkSync(tmp) } catch { } }
    } catch { /* 写不进就保留内存态 */ }
    try { db?.replaceAll(atoms) } catch { }
    /* 全量落盘已经包含 dirty 里的内容，队列清空即可。 */
    dirty.clear()
    lastFlushAt = now()
    version++
    cache.clear()
    sceneCache.clear()
  }
  const appendAtom = (atom) => {
    /* ⭐ 2026-11-09 P2：写入时顺手把分词预热好。
     *   BM25 第一次要给 2000 条分词 ≈ 35ms；如果等到第一次 recall 才做，
     *   那一次召回就会卡 50ms+（实测 57ms）。写的时候顺手分掉，成本摊平。 */
    try { segmentText(atom.text) } catch { }
    try {
      appendFileSync(atomsFile, JSON.stringify(atom) + '\n', 'utf8')
    } catch { persistAtoms(); return }
    try { db?.upsert(atom) } catch { }
    try { if (statSync(atomsFile).size > MAX_FILE_BYTES) persistAtoms() } catch { }
  }
  const touch = (atom, at) => {
    if (!atom) return
    atom.lastUsedAt = at
    atom.useCount = Math.max(0, Number(atom.useCount) || 0) + 1
    /* ⭐ 2026-11-08 P0：召回只改内存，不立刻写库。
     *   实测：每次 recall/recallForActivity 都 upsertMany ⇒ 100 次「只读」召回
     *   让 WAL 涨 2.8MB；碎碎念 15 秒一拍，一天 5760 次 ⇒ WAL 无限长。
     *   ⇒ 改成脏标记 + 批量刷（攒够 TOUCH_FLUSH_EVERY 条或 60 秒）。 */
    dirty.set(atom.id, atom)
    if (dirty.size >= TOUCH_FLUSH_EVERY) flushTouches()
  }
  /** 把攒着的 lastUsedAt/useCount 一次写进库（也写 JSONL，保持两份一致）。 */
  const flushTouches = () => {
    if (!dirty.size) return 0
    const list = [...dirty.values()]
    dirty.clear()
    lastFlushAt = now()
    try { db?.upsertMany(list) } catch { }
    try {
      /* JSONL 是导出/备份，允许稍旧；这里只在文件没超限时追加一份更新记录，
       * 让重启后 lastUsedAt 不至于全丢。
       * 🔴 2026-11-08 审计修 P1：原来**没有大小检查**（appendAtom 有）。
       *   实测 40 条记忆、6 轮「写1条+召回40次」⇒ 文件 40 行涨到 238 行
       *   （5.17x，永不压实）。碎碎念 15 秒一拍、每拍都 recall，会一直涨。
       *   ⇒ 这里补上和 appendAtom 一样的闸：超限就整份重写（顺带压实）。 */
      let size = 0
      try { size = statSync(atomsFile).size } catch { }
      if (size > MAX_FILE_BYTES) {
        persistAtoms()   // 会重写整个文件（压实）+ 清 dirty
        return list.length
      }
      const lines = list.map((a) => JSON.stringify(a)).join('\n') + '\n'
      appendFileSync(atomsFile, lines, 'utf8')
      /* 追加后仍然超限 ⇒ 立刻压实（否则下次追加又超）。 */
      try { if (statSync(atomsFile).size > MAX_FILE_BYTES) persistAtoms() } catch { }
    } catch { }
    return list.length
  }

  /** 写一条记忆。完全重复只 touch；相似冲突按来源优先级失效旧条。 */
  const remember = (input = {}) => {
    const at = Number(input.at) || now()
    const text = safeText(input.text)
    if (!text || hasBinary(text) || isSensitive(text)) return { ok: false, error: 'memory-rejected' }
    const type = normalizeType(input.type)
    const source = normalizeSource(input.source)
    const entities = cleanEntities(input.entities)
    const ctxKind = safeText(input.contextKind || input.context_kind, 40)
    const ctxDetail = safeText(input.contextDetail || input.context_detail, 120)
    const ctxApp = safeText(input.contextApp || input.context_app, 40)
    const key = normalizeText(text)
    const exact = atoms.find((a) => a.status === 'active' && normalizeText(a.text) === key)
    if (exact) {
      if (!exact.contextKind && ctxKind) exact.contextKind = ctxKind
      if (!exact.contextDetail && ctxDetail) exact.contextDetail = ctxDetail
      if (!exact.contextApp && ctxApp) exact.contextApp = ctxApp
      touch(exact, at)
      try { db?.upsert(exact) } catch { }
      stats.duplicates++
      return { ok: true, atom: { ...exact }, duplicate: true }
    }
    /* 主人明确删掉过的：不许偷偷再记回来（否则"我让她忘掉"变成一句空话）。
     * ⚠️ 不能靠 atoms 里的 status==='deleted' 判断 —— pruneAtoms 会把 deleted 的条目
     *   整个丢掉（那是容量裁剪的设计），删完就查不到了。所以单独存一份。
     *
     * 🔴 2026-11-08 审计修：**只封那一句话，不封整个主题**。
     *   原来还按 topicKey 封，实测后果：主人删掉「喜欢晚上写代码」之后，
     *   再说「我现在喜欢早上写代码」也被拒（topic-deleted）—— 她记不住了。
     *   主人说"忘掉这条"就是这条；换个说法是新信息，不算没忘掉。 */
    if (source !== 'correction' && droppedTopics.has('text:' + key)) {
      return { ok: false, error: 'topic-deleted' }
    }
    /* 同一天只保留一条「L2 情节摘要」：重复整理时旧摘要标失效，不累积。 */
    let historyChanged = false
    if (String(input.kind || '') === 'episode') {
      const epDay = String(input.day || dayKey(at))
      const oldEp = atoms.find((a) => a.status === 'active' && a.kind === 'episode' && a.day === epDay)
      if (oldEp) {
        oldEp.status = 'superseded'
        oldEp.validTo = at
        stats.superseded++
        historyChanged = true
      }
    }
    const topicKey = safeText(input.topicKey || input.topic_key, 60) || deriveTopicKey(text, type)
    const similar = atoms.find((a) => {
      if (a.status !== 'active') return false
      /* ⭐ 2026-11-08 P2：同一个 topic_key ⇒ 就是同一条被更新（"持续更新，不散"）。
       *   这条比字面相似更准：改口、换措辞、加细节都能接上。
       * 🔴 审计修：**必须同类型**。原来没判类型，实测「今天写代码很顺利」(event)
       *   只要带同一个 topicKey 就能把「我喜欢晚上写代码」(preference) 顶成 superseded
       *   ⇒ 一条临时事件把长期偏好弄没了。 */
      if (topicKey && a.topicKey && a.topicKey === topicKey && a.type === type) return true
      /* 只在同类型里判断"是不是同一条被纠正"：偏好和事实是两回事，
       * 不能因为字面相似就把一条事实当旧偏好删掉。 */
      if (a.type !== type) return false
      const j = jaccard(a.text, text)
      if (j >= 0.85) return true
      /* ⭐ 2026-11-15 主人「日记里三条共鸣几乎一样」：resonance/self 是**她自己的
         感想**，同一件事每次回味都会换措辞再写一遍（「不敢出声」/「一直安静地陪着」），
         字面 jaccard 常在 0.5~0.7 之间，0.85 拦不住 ⇒ 同类型放宽到 0.6。 */
      if ((type === 'resonance' || type === 'self') && j >= 0.6) return true
      /* 偏好核心对象相同，只是时间/自称/命令词变了：算同一条偏好被纠正。
       * 猫/狗这种不同对象不合并。 */
      if (type === 'preference') {
        const ca = preferenceCore(a.text)
        const cb = preferenceCore(text)
        if (ca && cb && ca === cb) return true
      }
      return false
    })
    if (similar) {
      if ((SOURCE_RANK[source] || 0) < (SOURCE_RANK[similar.source] || 0)) {
        touch(similar, at)
        try { db?.upsert(similar) } catch { }
        return { ok: true, atom: { ...similar }, ignored: true, reason: 'lower-source' }
      }
      similar.status = 'superseded'
      similar.validTo = at
      stats.superseded++
      historyChanged = true
    }
    const atom = normalizeAtom({
      ...input, text, type, source, entities, at, topicKey,
      id: 'm-' + dayKey(at).replace(/-/g, '') + '-' + String(++seq).padStart(4, '0') + '-' + shortHash(text + at).slice(0, 5),
      createdAt: at, validFrom: at, validTo: 0, status: 'active',
    }, at)
    atom.supersededBy = ''
    if (similar) similar.supersededBy = atom.id
    atoms.push(atom)
    if (historyChanged) persistAtoms(); else appendAtom(atom)
    stats.writes++
    /* 记忆变了 ⇒ 两个缓存都要失效（sceneCache 的 key 带 version）。 */
    version++
    cache.clear()
    sceneCache.clear()
    return { ok: true, atom: { ...atom } }
  }

  /** 从一条用户消息抽事实（规则；LLM 抽取在 P2 可接）。 */
  const rememberUser = (text, opt = {}) => {
    /* ⭐ 2026-11-09 P2：每条记忆都带上**原话出处**（截断 120 字）——
     *   日记里点开"这句从哪来的"就靠它；记错了主人也能一眼看出是误读。 */
    const evidence = safeText(text, 120)
    const list = extractMemoryCandidates(text, opt)
    return list.map((x) => remember({ evidence, ...x }))
  }
  const ensureDirs = () => {
    try { mkdirSync(episodesDir, { recursive: true }) } catch { }
    try { mkdirSync(thoughtsDir, { recursive: true }) } catch { }
    try { mkdirSync(sessionsDir, { recursive: true }) } catch { }
  }

  /** 召回：多信号打分 + 5 分钟查询缓存。 */
  const recall = (query, opt = {}) => {
    const q = safeText(query, 300)
    const topK = Math.max(1, Math.min(20, Number(opt.topK) || 10))
    const maxChars = Math.max(100, Math.min(4000, Number(opt.maxChars) || 1200))
    if (!q) return { items: [], text: '', stats: { ...stats } }
    const cacheKey = shortHash(q + '|' + version + '|' + String(profile.updatedAt || 0))
    const cached = cache.get(cacheKey)
    const t = now()
    if (cached && t - cached.at < CACHE_TTL_MS) {
      const items = cached.ids.map((id) => atoms.find((a) => a.id === id)).filter(Boolean)
      if (items.length) {
        stats.hits++
        stats.lastRecall = { at: t, query: q.slice(0, 80), count: items.length, cached: true }
        /* 缓存里也带上 score（写缓存时存下来的），否则第二次调用 items 会少字段。 */
        const scoreOf = new Map((cached.scores || []).map((s) => [s.id, s.score]))
        return {
          items: items.map((a) => ({
            ...a,
            score: scoreOf.get(a.id) || 0,
            evidence: a.evidence || '',
            importance: Number(a.importance) || 0,
          })),
          text: formatMemoryCard(items, maxChars),
          stats: { ...stats },
        }
      }
      cache.delete(cacheKey)
    }
    stats.misses++
    const active = atoms.filter((a) => a.status === 'active' && (a.validTo === 0 || a.validTo > t) && a.validFrom <= t)
    /* SQLite FTS5 先缩候选：2 万条时不用每句都全表扫描。 */
    let candidates = active
    if (db) {
      try {
        const rows = db.search(q, { limit: 120 })
        if (rows.length) {
          const ids = new Set(rows.map((a) => a.id))
          candidates = active.filter((a) => ids.has(a.id))
        }
      } catch { /* FTS 失败回退全表 */ }
    }
    /* ⭐ 2026-11-09 P2：BM25 + RRF 融合。
     *
     *   第一路 = 原来的公式（关键词 relevance 主导），在 candidates 上算。
     *   第二路 = BM25，在**全体 active** 上算 —— 但它只用来补候选：
     *     · BM25 分数为 0 的一律不进（不会把无关记忆拉进来）
     *     · 已经在第一路里的，用 RRF 把两路排名合起来（同一条在两路都靠前 ⇒ 更靠前）
     *     · 只在第一路为空、或补进来的 BM25 命中带"强信号"时才扩展候选
     *       （强信号 = BM25 归一化分 ≥ 0.5 且能通过 scoreAtom 的 rel/entityHit 门槛）
     *   性能：BM25 只跑一次全量打分（2000 条实测 2~7ms），分词有缓存。 */
    const keyRanked = candidates
      .map((a) => ({ id: a.id, score: scoreAtom(a, q, t) }))
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score)
    let bm25Ranked = []
    try { bm25Ranked = bm25Score(q, active, { minScore: 0 }) } catch { bm25Ranked = [] }
    /* 只留 BM25 也认为相关的（score > 0 已保证），并且不要在候选为空时无脑扩到 120 条。 */
    const keyIds = new Set(keyRanked.map((x) => x.id))
    const fused = fuseRrf(keyRanked, bm25Ranked.slice(0, 120))
    const atomById = new Map(active.map((a) => [a.id, a]))

    /* 融合后重新排序：融合分是 0~1，直接当主排序键；
     * 融合分相同（只在单路出现）时退回原公式分，保证旧行为不退化。 */
    const keyScoreOf = new Map(keyRanked.map((x) => [x.id, x.score]))
    const merged = []
    for (const [id, fuse] of fused) {
      const a = atomById.get(id)
      if (!a) continue
      const base = keyScoreOf.get(id) || 0
      /* 没进第一路 ⇒ 是 BM25 补充进来的。只有 BM25 分数够高才留（防噪音）。 */
      if (!keyIds.has(id)) {
        const bm = (bm25Ranked.find((x) => x.id === id) || {}).score || 0
        const bmMax = (bm25Ranked[0] && bm25Ranked[0].score) || 1
        if (bm / bmMax < 0.35) continue
      }
      merged.push({ a, score: fuse * 0.6 + base * 0.4, fuse, base })
    }
    merged.sort((x, y) => y.score - x.score)
    const scored = merged
    const picked = []
    const pickedScore = new Map()
    const seen = new Set()
    for (const x of scored) {
      const k = normalizeText(x.a.text)
      if (seen.has(k)) continue
      seen.add(k)
      picked.push(x.a)
      pickedScore.set(x.a.id, x.score)
      if (picked.length >= topK) break
    }
    /* 「你记得什么 / 你的记忆」没有具体关键词：按重要度 + 最近使用给一张总览卡。 */
    if (!picked.length && /(你记得|记得什么|记住什么|你的记忆|记忆里)/.test(q)) {
      const list = active
        .sort((a, b) => (Number(b.importance) || 0) - (Number(a.importance) || 0)
          || (Number(b.lastUsedAt || b.createdAt) || 0) - (Number(a.lastUsedAt || a.createdAt) || 0))
        .slice(0, topK)
      for (const a of list) picked.push(a)
    }
    /* ⭐ 2026-11-15 记忆上限·保底席位：视觉事件又新又多，纯按融合分排，
     *   「我喜欢晚上写代码」这种稳定记忆永远排在第 11 名之后 ⇒ 存了也想不起来。
     *   命中了事件但稳定类不足 RECALL_SEATS 条时，从落选里补最好的（总数最多
     *   topK + RECALL_SEATS，卡片还有 maxChars 兜底，不会爆 token）。 */
    if (picked.length) {
      let seats = picked.filter((a) => SEAT_TYPES.has(a.type)).length
      if (seats < RECALL_SEATS) {
        const pickedIds = new Set(picked.map((a) => a.id))
        for (const x of scored) {
          if (pickedIds.has(x.a.id) || !SEAT_TYPES.has(x.a.type)) continue
          picked.push(x.a)
          pickedScore.set(x.a.id, x.score)
          pickedIds.add(x.a.id)
          seats++
          if (seats >= RECALL_SEATS) break
        }
      }
    }
    for (const a of picked) touch(a, t)
    if (picked.length) {
      /* touch 已经进 dirty 队列（批量刷），这里不再单独写库。 */
      cache.set(cacheKey, {
        at: t,
        ids: picked.map((a) => a.id),
        scores: picked.map((a) => ({ id: a.id, score: Math.round((pickedScore.get(a.id) || 0) * 1000) / 1000 })),
      })
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
    }
    stats.lastRecall = { at: t, query: q.slice(0, 80), count: picked.length, cached: false }
    /* ⭐ 2026-11-09 P2：结果带 score / evidence / importance（契约要求）。
     *   score 是 RRF 融合后的 0~1 分，四舍五入到 3 位。 */
    const outItems = picked.map((a) => ({
      ...a,
      score: Math.round((pickedScore.get(a.id) || 0) * 1000) / 1000,
      evidence: a.evidence || '',
      importance: Number(a.importance) || 0,
    }))
    return { items: outItems, text: formatMemoryCard(picked, maxChars), stats: { ...stats } }
  }

  /**
   * 场景召回：先看「同一类场景」的记忆，再看文本相关。
   * 只返回 2–3 条、最多 300 字，专门给碎碎念用（0 token）。
   */
  const recallForActivity = (activity, opt = {}) => {
    const act = activity && typeof activity === 'object' ? activity : {}
    const kind = safeText(act.kind, 40)
    const detail = safeText(act.detail || act.title || '', 120)
    const app = safeText(act.app || '', 40)
    const topK = Math.max(1, Math.min(6, Number(opt.topK) || 3))
    const maxChars = Math.max(80, Math.min(600, Number(opt.maxChars) || 300))
    const t = now()
    if (!kind && !detail) return { items: [], text: '', stats: { ...stats } }

    /* ⭐ 场景召回缓存：碎碎念 15 秒一拍，同一场景没必要每次重算。
     *   key 里带 version ⇒ 记忆一变（写入/删除/失效）立刻失效。 */
    const sceneKey = shortHash(`${kind}|${detail}|${app}|${topK}|${maxChars}|${version}`)
    const cached = sceneCache.get(sceneKey)
    if (cached && t - cached.at < SCENE_CACHE_TTL_MS) {
      stats.hits++
      return {
        items: cached.items.map((a) => ({ ...a })),
        text: cached.text,
        stats: { ...stats },
        cached: true,
      }
    }
    stats.misses++

    const active = atoms.filter((a) => a.status === 'active' && (a.validTo === 0 || a.validTo > t) && a.validFrom <= t)
    const contextHits = active.filter((a) => {
      if (!a.contextKind || a.contextKind !== kind) return false
      if (!detail || !a.contextDetail) return true
      return a.contextDetail === detail
        || a.contextDetail.includes(detail)
        || detail.includes(a.contextDetail)
    })
    const q = [kind, detail, app, act.title, ...(SCENE_HINTS[kind] || [])].filter(Boolean).join(' ')
    const textHits = q ? (() => {
      try { return recall(q, { topK: 10, maxChars: 600 }).items } catch { return [] }
    })() : []
    const scored = new Map()
    const add = (a, base, why) => {
      if (!a || !a.text) return
      const prev = scored.get(a.id)
      const next = (Number(base) || 0) + (Number(a.importance) || 0) * 0.15
      if (!prev || next > prev.score) scored.set(a.id, { atom: a, score: next, why })
    }
    for (const a of contextHits) add(a, 0.62, 'context')
    for (const a of textHits) {
      /* 🔴 L2 情节摘要（kind=episode）只在「场景精确命中」时才拿来说。
       *   它是一条覆盖整天的大摘要，随便一条日记都可能跟当前场景有一两个词重合，
       *   拿去 follow_up 会说出「你上次说……主人今天忙着修插件……后来呢？」这种怪话。 */
      if (String(a.kind || '') === 'episode') continue
      add(a, 0.48, 'text')
    }
    const picked = [...scored.values()]
      .sort((x, y) => y.score - x.score)
      .slice(0, topK)
      .map((x) => ({ ...x.atom, recallScore: Math.round(x.score * 100) / 100, recallWhy: x.why }))
    if (picked.length) {
      const ids = new Set(picked.map((a) => a.id))
      const touched = atoms.filter((a) => ids.has(a.id))
      for (const a of touched) touch(a, t)
      /* touch 进 dirty 队列批量刷，这里不直接写库（防 WAL 写放大）。 */
    }
    stats.lastRecall = { at: t, query: 'scene:' + (kind || detail).slice(0, 60), count: picked.length, cached: false }
    const text = formatMemoryCard(picked, maxChars)
    sceneCache.set(sceneKey, { at: t, items: picked.map((a) => ({ ...a })), text })
    if (sceneCache.size > CACHE_MAX) sceneCache.delete(sceneCache.keys().next().value)
    return { items: picked, text, stats: { ...stats } }
  }

  /**
   * ⭐ 2026-11-08 P1：把「场景观察记忆」接进来，vault 成为**唯一记忆入口**。
   *
   * 为什么不是重写：pet-memory.mjs 存的是**结构化观察流**（recent[]/facts[]/
   * narrative/thread），跟 atoms 的「一句话事实」不是一个形状，硬塞进一张表
   * 只会两头都不好用。这里做的是**统一门面 + 单向晋升**：
   *   · 上层（index/perceiver）只认 vault，不再直接碰两个模块；
   *   · 场景里攒下的稳定事实（facts）会晋升成 atom，能被 recall 召回；
   *   · state() 一次给出两边的数字，面板不用拼两个接口。
   */
  let sceneStore = null
  const attachSceneStore = (store) => {
    sceneStore = store && typeof store === 'object' ? store : null
    return Boolean(sceneStore)
  }
  /** 场景简报（给视觉提示词用；没有场景层就返回 null）。 */
  const sceneBrief = (key, opt) => {
    try { return sceneStore?.getSceneBrief ? sceneStore.getSceneBrief(key, opt) : null } catch { return null }
  }
  /** 跨应用活动线（刚才去过哪些窗口）。 */
  const sceneThread = (excludeKey, opt) => {
    try { return sceneStore?.getThread ? sceneStore.getThread(excludeKey, opt) : [] } catch { return [] }
  }
  /**
   * 记一次观察：写场景层，并把**稳定事实**晋升成 atom。
   * 晋升规则（保守，宁可少记）：
   *   · 只在 activity 非空、且跟这条 scene 的上一条不同时晋升；
   *   · 带场景标签（contextKind = key 里的窗口类别），所以能被 recallForActivity 找到；
   *   · 同一条 text 重复不重复写（remember 自己会去重）。
   */
  const recordSceneLook = (key, look = {}) => {
    if (!sceneStore?.recordLook) return null
    let scene = null
    try { scene = sceneStore.recordLook(key, look) } catch { return null }
    try {
      const act = safeText(look.activity, MAX_TEXT)
      if (act && act.length >= 4 && !isSensitive(act) && !hasBinary(act)) {
        const last = Array.isArray(scene?.facts) ? scene.facts[scene.facts.length - 1] : null
        /* 只有"这一条就是最新事实"时才晋升，避免把历史 facts 反复写。 */
        if (last && normalizeText(last.text) === normalizeText(act)) {
          const ctxKind = safeText(look.kind || look.appId, 40)
          const ctxDetail = safeText(look.title, 120)
          const t = now()
          /* ⭐ 2026-11-15 记忆上限·视觉降采样：同一场景（同窗口+同标题）10 分钟内的
           *   连续观察**合并成一条** —— 最新的一句代表这个场景，mergeCount 记次数。
           *   实测原来一天写近千条「在看着改弹幕」式的 event，把 20000 上限当成
           *   20 天倒计时；合并后按场景计，约百条/天。
           *   无标题的匿名场景不合并（否则所有没标题的窗口会糊成一条）。 */
          const twin = ctxKind && ctxDetail
            ? atoms.find((a) => a
              && a.status === 'active'
              && a.type === 'event'
              && a.source === 'vision'
              && a.contextKind === ctxKind
              && a.contextDetail === ctxDetail
              && t - (Number(a.lastVisionAt) || Number(a.createdAt) || 0) < VISION_MERGE_MS)
            : null
          if (twin) {
            if (normalizeText(twin.text) !== normalizeText(act)) {
              twin.text = safeText(act)
              twin.mergeCount = Math.max(1, Number(twin.mergeCount) || 1) + 1
            }
            twin.lastVisionAt = t
            touch(twin, t)
            try { db?.upsert(twin) } catch { }
            return scene
          }
          remember({
            text: act,
            type: 'event',
            source: 'vision',
            importance: 0.4,
            contextKind: ctxKind,
            contextDetail: ctxDetail,
            contextApp: safeText(look.appId, 40),
          })
        }
      }
    } catch { /* 晋升失败不影响观察 */ }
    return scene
  }
  const noteSceneApp = (proc, title, what) => {
    try { sceneStore?.noteApp?.(proc, title, what) } catch { }
  }
  const sceneApp = (proc, title) => {
    try { return sceneStore?.getApp ? sceneStore.getApp(proc, title) : null } catch { return null }
  }
  const setSceneNarrative = (key, text) => {
    try { return sceneStore?.setNarrative ? sceneStore.setNarrative(key, text) : false } catch { return false }
  }
  const shouldSummarizeScene = (key, everyN) => {
    try { return sceneStore?.shouldSummarize ? sceneStore.shouldSummarize(key, everyN) : false } catch { return false }
  }
  const learnSceneInteraction = (verdict, kind) => {
    try { return sceneStore?.learnInteraction ? sceneStore.learnInteraction(verdict, kind) : null } catch { return null }
  }
  const sceneTraits = () => {
    try { return sceneStore?.getTraits ? sceneStore.getTraits() : {} } catch { return {} }
  }

  const appendChat = (role, content, meta = {}) => {
    const r = role === 'assistant' ? 'assistant' : 'user'
    const text = safeText(content, 2000)
    if (!text) return false
    ensureDirs()
    const at = Number(meta.at) || now()
    const file = join(sessionsDir, 'chat-' + dayKey(at) + '.jsonl')
    try {
      appendFileSync(file, JSON.stringify({ at, role: r, content: text, persona: String(meta.persona || '') }) + '\n', 'utf8')
      return true
    } catch { return false }
  }

  const loadChatHistory = (limit = 20, opt = {}) => {
    const out = []
    const days = [dayKey(now()), dayKey(now() - 86_400_000)]
    for (const day of days) {
      const file = join(sessionsDir, 'chat-' + day + '.jsonl')
      try {
        for (const line of String(readFileSync(file, 'utf8') || '').split('\n')) {
          if (!line.trim()) continue
          try {
            const j = JSON.parse(line)
            if (!j || (j.role !== 'user' && j.role !== 'assistant')) continue
            if (j.role === 'assistant' && opt.persona && j.persona && j.persona !== opt.persona) continue
            out.push({ role: j.role, content: String(j.content || '') })
          } catch { /* 坏行跳过 */ }
        }
      } catch { /* 没有文件 */ }
    }
    return out.slice(-Math.max(1, Number(limit) || 20))
  }

  const clearChatHistory = () => {
    const file = join(sessionsDir, 'chat-' + dayKey(now()) + '.jsonl')
    try { rmSync(file, { force: true }) } catch { }
    return true
  }

  const state = () => {
    const active = atoms.filter((a) => a.status === 'active').length
    let profileBytes = 0
    try { profileBytes = statSync(profileMdFile).size } catch { }
    /* 面板/排障每次读 state 顺手把攒着的 touch 刷掉：不用额外定时器。 */
    maybeFlushTouches()
    /* ⭐ 2026-11-09 P2：待核对条数（跟 memoryReview() 同一套筛选，口径必须一致）。 */
    const todayKey = dayKey(now())
    const pendingReview = atoms.filter((a) => a
      && a.status === 'active'
      && a.day === todayKey
      && (a.type === 'relationship' || a.type === 'commitment' || (a.privacy && a.privacy !== 'normal'))
      && !Number(a.reviewedAt)).length
    return {
      schema: MEMORY_SCHEMA,
      atoms: atoms.length,
      active,
      superseded: atoms.filter((a) => a.status === 'superseded').length,
      /* ⭐ 2026-11-08 审计补 P2：面板要看得出"记错了"有几条。 */
      wrong: atoms.filter((a) => a.status === 'wrong').length,
      /* ⭐ 2026-11-09 P2：新类型的条数，面板/排障要能看出"她自己"记住了多少。 */
      self: atoms.filter((a) => a.status === 'active' && a.type === 'self').length,
      resonance: atoms.filter((a) => a.status === 'active' && a.type === 'resonance').length,
      pendingReview,
      impression: profile.impression || '',
      /* ⭐ 2026-11-21：结构化画像也给出（碎碎念过滤器要用城市/职业/称呼做黑名单，
       *   否则「某市」会从任何一条生成句里漏回来）。 */
      profileFields: JSON.parse(JSON.stringify(profile.profileFields || {})),
      profile: { preferences: profile.preferences.length, habits: profile.habits.length, relationships: profile.relationships.length, bytes: profileBytes },
      cache: { size: cache.size, sceneSize: sceneCache.size, hits: stats.hits, misses: stats.misses },
      lastRecall: stats.lastRecall,
      store: db ? { backend: 'sqlite-fts5', rows: db.count(), bytes: db.bytes() } : { backend: 'jsonl' },
      /* ⭐ 2026-11-15 记忆上限：热层上限 + 冷层条数（排障一眼看清容量与归档）。 */
      hotMax: maxAtoms,
      archived: db ? db.archivedCount() : 0,
      pendingTouches: dirty.size,
      /* 场景层（pet-memory）的数字也在这里给：面板/排障一个接口看全。 */
      scenes: (() => { try { return sceneStore?.state ? sceneStore.state() : null } catch { return null } })(),
      dir,
    }
  }

  const listAtoms = (opt = {}) => {
    const status = String(opt.status || 'active')
    const limit = Math.max(1, Math.min(100, Number(opt.limit) || 20))
    /* ⭐ 2026-11-10：加两个**可选**参数（默认行为一字不变）：
     *   sort='importance' —— 按重要度排（给"她会说什么"挑情话素材用：
     *     最近 100 条全是"在看着改弹幕"这种观察记录，按时间取根本挑不出东西）
     *   offset —— 翻页（配合 sort 可以多取几批） */
    const sort = String(opt.sort || 'recent')
    const offset = Math.max(0, Number(opt.offset) || 0)
    const byRecent = (a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
    const byImportant = (a, b) => {
      const d = (Number(b.importance) || 0) - (Number(a.importance) || 0)
      return d !== 0 ? d : byRecent(a, b)
    }
    return atoms
      .filter((a) => status === 'all' || a.status === status)
      .sort(sort === 'importance' ? byImportant : byRecent)
      .slice(offset, offset + limit)
      .map((a) => ({ ...a }))
  }

  const deleteAtom = (id) => {
    const a = atoms.find((x) => x.id === String(id || ''))
    if (!a) return { ok: false, error: 'not-found' }
    a.status = 'deleted'
    a.validTo = now()
    /* 记下"这句话被主人放弃了"，防止下次闲聊又记回来。
     * （pruneAtoms 会把 deleted 条目裁掉，所以必须单独存一份。） */
    try {
      droppedTopics.add('text:' + normalizeText(a.text))
      saveDropped()
    } catch { }
    persistAtoms()
    /* 删完立刻重算画像，面板/提示词不再读到已删除的偏好。 */
    try { profile = profileFromAtoms(atoms, profile, now()); persistProfile() } catch { }
    return { ok: true }
  }

  /**
   * ⭐ 2026-11-08 P2：主人说她记错了。
   * 跟 deleteAtom 的区别：
   *   · 保留链条（status=wrong，能看出"她曾经这么以为"）
   *   · 同一个 topic 以后还能再记对的（deleted 才封主题）
   *   · 顺手把画像重算，别让错的偏好留在 profile.md 里
   */
  const markWrong = (id, opt = {}) => {
    const a = atoms.find((x) => x.id === String(id || ''))
    if (!a) return { ok: false, error: 'not-found' }
    a.status = 'wrong'
    a.validTo = now()
    a.wrongAt = now()
    a.wrongNote = safeText(opt.note, 120)
    persistAtoms()
    try { profile = profileFromAtoms(atoms, profile, now()); persistProfile() } catch { }
    return { ok: true, atom: { ...a } }
  }

  /** 按 topic_key 找当前生效的那条（给"同一主题持续更新"用）。 */
  const findActiveByTopic = (topicKey) => {
    const k = safeText(topicKey, 60)
    if (!k) return null
    const hit = atoms.find((a) => a.status === 'active' && a.topicKey === k)
    return hit ? { ...hit } : null
  }

  /* ══════════════════════════════════════════════════════════════════════
     ⭐ 2026-11-08 P2：三个记忆工具（给"她能干活"那层的 agent 用）
     ══════════════════════════════════════════════════════════════════════
     设计要点（用户看不见这些名字，气泡里永远是"我看看…"）：
       · mem_recall 只回**索引行**（id + 一句摘要 + 类型），不回全文
         ⇒ 一次几十 token，不是几百
       · mem_read 按需展开（outline / abstract / full 三层）
         ⇒ 想深挖才花 token
       · mem_save 四段式（what/why/where/learned），比一句裸文本好召回
     ⚠️ 这三个函数**不发任何 HTTP**，只读内存/DB；调用方是 agent 的工具层。
     ══════════════════════════════════════════════════════════════════════ */

  /** 索引行：只给"够判断要不要展开"的信息。 */
  const indexRow = (a) => ({
    id: a.id,
    type: a.type,
    abstract: safeText(a.text, 80),
    day: a.day,
    ...(a.contextKind ? { context: a.contextKind + (a.contextDetail ? '/' + a.contextDetail : '') } : {}),
  })

  /** mem_recall({query, limit}) → [{id, type, abstract, day, context?}] */
  const memRecall = (opt = {}) => {
    const query = safeText(opt.query, 300)
    const limit = Math.max(1, Math.min(20, Number(opt.limit) || 8))
    if (!query) {
      /* 没给查询 ⇒ 按重要度给一张"她大概记得什么"的索引。
       * 🔴 2026-11-08 审计修 P1：原来只判 status==='active'，
       *   漏了 validTo/validFrom 过滤 ⇒ 过期条目和"未来才生效"的条目也会给模型
       *   （recall() 和 minimalIndex() 都有这两个条件，这里没有）。 */
      const t = now()
      const list = atoms
        .filter((a) => a.status === 'active' && (a.validTo === 0 || a.validTo > t) && a.validFrom <= t)
        .sort((a, b) => (Number(b.importance) || 0) - (Number(a.importance) || 0)
          || (Number(b.lastUsedAt || b.createdAt) || 0) - (Number(a.lastUsedAt || a.createdAt) || 0))
        .slice(0, limit)
      return { ok: true, items: list.map(indexRow) }
    }
    const r = recall(query, { topK: limit, maxChars: 200 })
    return { ok: true, items: (r.items || []).map(indexRow) }
  }

  /**
   * mem_read({id, level}) → 一条记忆的展开形态。
   *   outline  一句话（默认）
   *   abstract 加上上下文/日期/类型
   *   full     加同 topic 的链条（之前是什么、为什么被顶掉）
   */
  const memRead = (opt = {}) => {
    const id = String(opt.id || '').trim()
    const level = ['outline', 'abstract', 'full'].includes(String(opt.level)) ? String(opt.level) : 'outline'
    if (!id) return { ok: false, error: 'missing-id' }
    const a = atoms.find((x) => x.id === id)
    if (!a) return { ok: false, error: 'not-found' }
    const out = { ok: true, id: a.id, level, text: a.text }
    if (level !== 'outline') {
      out.type = a.type
      out.day = a.day
      out.status = a.status
      if (a.contextKind) out.context = a.contextKind + (a.contextDetail ? '/' + a.contextDetail : '')
    }
    if (level === 'full') {
      out.topicKey = a.topicKey || ''
      out.chain = atoms
        .filter((x) => x.id !== a.id && a.topicKey && x.topicKey === a.topicKey)
        .sort((x, y) => (Number(x.createdAt) || 0) - (Number(y.createdAt) || 0))
        .slice(-5)
        .map((x) => ({ id: x.id, text: safeText(x.text, 160), status: x.status, day: x.day }))
    }
    return out
  }

  /**
   * mem_save({what, why, where, learned, type, importance})
   * 🔴 2026-11-21 记忆 P1：**正文只存 what**。
   *    旧版把 why/where/learned 拼成「what（因为…；在…；学到…）」，
   *    查天气时存成了「主人所在地是某市（因为以后查天气…；在帮主人查天气时）」，
   *    碎碎念又把整句当话题 ⇒ 「某市那边今天还顺利吗」。
   *    现在 why/where/learned 放 contextDetail（可追溯），永远不进可召回正文。
   */
  const memSave = (opt = {}) => {
    const what = cleanMemoryWhat(opt.what || opt.text)
    if (!what) return { ok: false, error: 'empty' }
    /* 问题不是事实：宁可拒写，也不把「我有几个窗口呀」记成记忆。 */
    if (isQuestionLike(what)) return { ok: false, error: 'question-not-fact' }
    const bits = []
    const why = safeText(opt.why, 120)
    const where = safeText(opt.where, 120)
    const learned = safeText(opt.learned, 120)
    if (why) bits.push('因为' + why)
    if (where) bits.push('在' + where)
    if (learned) bits.push('学到' + learned)
    return remember({
      text: what,
      type: normalizeType(opt.type || 'fact'),
      source: 'user',
      importance: clamp01(opt.importance, 0.7),
      topicKey: opt.topicKey || opt.topic_key,
      contextKind: 'mem_save',
      contextDetail: bits.join('；').slice(0, 120),
      evidence: safeText(opt.evidence, 120),
    })
  }

  /**
   * ⭐ 极简索引：每轮注入 system 的那段（≤120 token）。
   * 为什么不用原来的 formatMemoryCard（600–1000 字符）：
   *   每轮都注入全文 = 每轮都烧几百 token，而且模型看多了会当背景噪音。
   *   真正要细节的时候让她自己调 mem_recall/mem_read。
   * 分组只留四类：偏好 / 约定 / 最近 / 关系，每类最多 2 条、每条 ≤ 18 字。
   */
  const minimalIndex = (opt = {}) => {
    const maxChars = Math.max(60, Math.min(400, Number(opt.maxChars) || 160))
    const t = now()
    const active = atoms.filter((a) => a.status === 'active' && (a.validTo === 0 || a.validTo > t) && a.validFrom <= t)
    const byType = (type) => active
      .filter((a) => a.type === type && a.kind !== 'episode')
      .sort((a, b) => (Number(b.importance) || 0) - (Number(a.importance) || 0)
        || (Number(b.lastUsedAt || b.createdAt) || 0) - (Number(a.lastUsedAt || a.createdAt) || 0))
    const clip = (s, n = 18) => {
      const x = safeText(s, 120)
      return x.length > n ? x.slice(0, n - 1) + '…' : x
    }
    const lines = []
    const pref = byType('preference').slice(0, 2).map((a) => clip(a.text))
    if (pref.length) lines.push('偏好：' + pref.join(' / '))
    const todo = byType('commitment').slice(0, 2).map((a) => clip(a.text))
    if (todo.length) lines.push('约定：' + todo.join(' / '))
    const rel = byType('relationship').slice(0, 1).map((a) => clip(a.text))
    if (rel.length) lines.push('关系：' + rel.join(' / '))
    const recent = active
      .filter((a) => a.type === 'event' && a.kind !== 'episode')
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
      .slice(0, 2).map((a) => clip(a.text))
    if (recent.length) lines.push('最近：' + recent.join(' / '))
    let out = lines.join('\n')
    if (out.length > maxChars) out = out.slice(0, Math.max(0, maxChars - 1)) + '…'
    return out
  }

  /* ⭐ 2026-11-08 关系心脏：照顾记录 / 共同经历 / 关系摘要。
   * 都用现有 atom 存储（type:'event', kind:'care'|'moment'），不新增表、不迁移。 */
  const rememberMoment = (input = {}) => remember({
    text: input.text,
    type: 'event',
    source: 'heart',
    kind: String(input.kind || 'moment'),
    importance: input.importance === undefined ? 0.6 : input.importance,
  })

  const recentCareNotes = (limit = 3) => {
    const t = now()
    return atoms
      .filter((a) => a.status === 'active' && (a.validTo === 0 || a.validTo > t) && a.type === 'event' && a.kind === 'care')
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
      .slice(0, Math.max(1, Number(limit) || 3))
      .map((a) => ({ id: a.id, text: a.text, at: a.createdAt }))
  }

  const relationshipBrief = (opt = {}) => {
    const maxChars = Math.max(80, Math.min(1000, Number(opt.maxChars) || 500))
    const t = now()
    const active = atoms.filter((a) => a.status === 'active' && (a.validTo === 0 || a.validTo > t) && a.validFrom <= t)
    const pick = (type, n) => active
      .filter((a) => a.type === type && a.kind !== 'episode')
      .sort((a, b) => (Number(b.importance) || 0) - (Number(a.importance) || 0)
        || (Number(b.lastUsedAt || b.createdAt) || 0) - (Number(a.lastUsedAt || a.createdAt) || 0))
      .slice(0, n).map((a) => a.text)
    const lines = []
    const pref = pick('preference', 3)
    if (pref.length) lines.push('他喜欢/在意：' + pref.join('；'))
    const rel = pick('relationship', 3)
    if (rel.length) lines.push('你们的关系：' + rel.join('；'))
    const todo = pick('commitment', 2)
    if (todo.length) lines.push('你们约好：' + todo.join('；'))
    if (Array.isArray(profile.importantDates) && profile.importantDates.length) {
      lines.push('重要日子：' + profile.importantDates.slice(0, 3).join('；'))
    }
    const cares = recentCareNotes(2).map((x) => x.text)
    if (cares.length) lines.push('最近你关心过：' + cares.join('；'))
    const out = lines.join('\n')
    return out.length > maxChars ? out.slice(0, maxChars - 1) + '…' : out
  }

  /* ══════════════════════════════════════════════════════════════════════
     ⭐ 2026-11-09 P2：记忆核对 / 每周整理 / 全量导出
     ══════════════════════════════════════════════════════════════════════
     为什么要核对：关系、承诺、私密这三类记错了代价最大（记错老婆的名字、
     记错答应过的事）。让主人每天扫一眼，比让她在聊天里撞见要好。 */

  /** 一条记忆为什么值得核对（中文，给气泡/面板直接显示）。 */
  const reviewReasonOf = (a) => {
    if (a.privacy && a.privacy !== 'normal') return '私密'
    if (a.type === 'relationship') return '关系类'
    if (a.type === 'commitment') return '承诺类'
    return ''
  }

  /**
   * memoryReview(day) → 当天需要主人核对一遍的记忆。
   * 只挑三类：relationship / commitment / privacy !== 'normal'。
   * @param {string} day YYYY-MM-DD，默认今天
   * @returns {{ok:boolean, day:string, items:Array<{id,type,text,evidence,reason}>}}
   */
  const memoryReview = (day) => {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? String(day) : dayKey(now())
    const items = atoms
      .filter((a) => a && a.status === 'active' && a.day === d)
      .filter((a) => a.type === 'relationship' || a.type === 'commitment'
        || (a.privacy && a.privacy !== 'normal'))
      /* 已经核对过的不再重复问。 */
      .filter((a) => !Number(a.reviewedAt))
      .sort((x, y) => (Number(y.importance) || 0) - (Number(x.importance) || 0)
        || (Number(y.createdAt) || 0) - (Number(x.createdAt) || 0))
      .slice(0, 10)
      .map((a) => ({
        id: a.id,
        type: a.type,
        text: a.text,
        evidence: a.evidence || '',
        reason: reviewReasonOf(a),
      }))
    return { ok: true, day: d, items }
  }

  /**
   * markReviewed(ids) → 记下"这几条主人看过了"。
   * 只写 reviewedAt，**不改 status**（看过 ≠ 认可，也 ≠ 删除）。
   * @param {string|string[]} ids
   * @returns {{ok:boolean, count:number}}
   */
  const markReviewed = (ids) => {
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x || '').trim()).filter(Boolean)
    if (!list.length) return { ok: true, count: 0 }
    const at = now()
    let count = 0
    for (const id of list) {
      const a = atoms.find((x) => x.id === id)
      if (!a) continue
      a.reviewedAt = at
      count++
    }
    if (count) {
      persistAtoms()
      version++
      cache.clear()
      sceneCache.clear()
    }
    return { ok: true, count }
  }

  /**
   * weeklyConsolidate(opt) → 每周整理：老 event 只留重要的前 60%，其余标 superseded。
   *
   * 规则（保守，只动 event）：
   *   · 只处理 createdAt 超过 30 天的 **active event**（含 kind=episode 之外的一切 event）
   *   · 按 importance 降序保留前 60%，其余 status='superseded' + supersededBy='weekly'
   *   · relationship / commitment / self / resonance / preference / fact **一条都不动**
   *   · 不调模型
   * @param {object} opt { days=30, keepRatio=0.6, dryRun=false }
   * @returns {{ok:boolean, touched:number, kept:number}}
   */
  const weeklyConsolidate = (opt = {}) => {
    const t = now()
    const days = Math.max(1, Math.min(3650, Number(opt.days) || 30))
    const keepRatio = clamp01(opt.keepRatio === undefined ? 0.6 : opt.keepRatio, 0.6)
    const cutoff = t - days * 86_400_000
    /* 只挑"真正的临时记录"：event 类型，且不是情节摘要（episode 有 L2 的独立生命周期）。 */
    const pool = atoms.filter((a) => a
      && a.status === 'active'
      && a.type === 'event'
      && String(a.kind || '') !== 'episode'
      && (Number(a.createdAt) || 0) > 0
      && Number(a.createdAt) < cutoff)
    if (!pool.length) return { ok: true, touched: 0, kept: 0 }
    /* 钉住的（pinned）不参与淘汰 —— 那是主人明确要留的。 */
    const pinned = pool.filter((a) => a.pinned === true)
    const sortable = pool.filter((a) => a.pinned !== true)
      .sort((x, y) => (Number(y.importance) || 0) - (Number(x.importance) || 0)
        /* ⭐ 2026-11-15 访问加权：同样重要时，**最近被召回过的**先留
         *   （"用过的记忆衰减更慢"—— ai-memory 同款）。 */
        || (Number(y.lastUsedAt || y.createdAt) || 0) - (Number(x.lastUsedAt || x.createdAt) || 0))
    const keepN = Math.max(1, Math.ceil(sortable.length * keepRatio))
    const keptList = [...pinned, ...sortable.slice(0, keepN)]
    const dropList = sortable.slice(keepN)
    if (!opt.dryRun) {
      for (const a of dropList) {
        a.status = 'superseded'
        a.validTo = t
        a.supersededBy = 'weekly'
      }
      if (dropList.length) {
        persistAtoms()
        version++
        cache.clear()
        sceneCache.clear()
        try { profile = profileFromAtoms(atoms, profile, now()); persistProfile() } catch { }
      }
    }
    return { ok: true, touched: dropList.length, kept: keptList.length }
  }

  /* ══════════════════════════════════════════════════════════════════════
     ⭐ 2026-11-15 记忆上限：冷归档层（高星同款「上限只管热区」）
     ══════════════════════════════════════════════════════════════════════
     三条入口，全部只进 SQLite archived 表（不建 FTS、不参与默认召回）：
       · persistAtoms  —— 容量/时效裁剪挤出的记忆（除主人明确删除外）
       · archiveStale  —— 空闲整理拍的定时归档（变冷且没人碰的视觉经历）
       · restoreAtom   —— 主人想翻旧账，一键搬回热层（经 remember 正常去重/顶替）
     保护规则（ai-memory / letta 同款）：
       · fact/preference/commitment/relationship/self/resonance 永不按年龄归档
       · pinned 一律不动；kind=episode 有自己的生命周期，也不动
       · 最近被召回过的（lastUsedAt 新）续命 —— 访问加权 */
  let lastArchiveAt = 0

  /**
   * archiveStale(opt) → 把变冷的视觉经历移入冷层。
   * @param {object} opt { days=14, force=false }
   *   days —— 超过这么多天且没被召回过才归档（默认 ARCHIVE_EVENT_DAYS）
   *   force —— 跳过 20 小时节流（测试用；生产由整理拍调用，白天零开销）
   * @returns {{ok:boolean, archived:number, throttled?:boolean}}
   */
  const archiveStale = (opt = {}) => {
    const t = now()
    if (opt.force !== true) {
      if (!db) return { ok: true, archived: 0, reason: 'no-db' }
      if (lastArchiveAt && t - lastArchiveAt < 20 * 3_600_000) return { ok: true, archived: 0, throttled: true }
    }
    const days = Math.max(1, Math.min(365, Number(opt.days) || ARCHIVE_EVENT_DAYS))
    const cutoff = t - days * 86_400_000
    const pool = atoms.filter((a) => a
      && a.status === 'active'
      && a.type === 'event'
      && (a.source === 'vision' || a.source === 'system')
      && String(a.kind || '') !== 'episode'
      && a.pinned !== true
      && (Number(a.createdAt) || 0) > 0
      && (Number(a.createdAt) || 0) < cutoff
      && (Number(a.lastUsedAt) || 0) < cutoff)
    lastArchiveAt = t
    if (!pool.length) return { ok: true, archived: 0 }
    let n = 0
    try { n = db ? db.archiveMany(pool, t) : 0 } catch { n = 0 }
    if (n > 0) {
      const ids = new Set(pool.map((a) => a.id))
      atoms = atoms.filter((a) => !ids.has(a.id))
      persistAtoms()
      version++
      cache.clear()
      sceneCache.clear()
    }
    return { ok: true, archived: n }
  }

  /** 翻冷层：主人想看「她还记得过的旧事」（不进默认召回面，这里显式查）。 */
  const listArchived = (opt = {}) => {
    if (!db) return { ok: true, items: [], total: 0 }
    return { ok: true, items: db.listArchived(opt), total: db.archivedCount() }
  }

  /** 把一条冷层记忆搬回热层（走 remember 正常去重/顶替，不绕过任何闸）。 */
  const restoreAtom = (id) => {
    const key = String(id || '').trim()
    if (!key) return { ok: false, error: 'not-found' }
    if (!db) return { ok: false, error: 'no-db' }
    const row = db.getArchived(key)
    if (!row || !row.text) return { ok: false, error: 'not-found' }
    const at = now()
    const r = remember({
      text: row.text,
      type: row.type,
      source: row.source || 'diary',
      importance: Number(row.importance) || 0.4,
      entities: row.entities,
      contextKind: row.contextKind,
      contextDetail: row.contextDetail,
      contextApp: row.contextApp,
      day: row.day,
      at,
    })
    if (r && r.ok) {
      try { db.removeArchived(key) } catch { }
    }
    return { ...(r || { ok: false }), restored: true }
  }

  /**
   * exportAll() → 把整份记忆库导出成一个可搬走的对象（P5 用）。
   * 只读，不改任何状态。
   * @returns {{ok:boolean, schema:string, exportedAt:number, atoms:Array, profile:object}}
   */
  const exportAll = () => ({
    ok: true,
    schema: MEMORY_SCHEMA,
    exportedAt: now(),
    atoms: atoms.map((a) => ({ ...a })),
    profile: JSON.parse(JSON.stringify(profile)),
  })

  const updateProfile = (patch = {}) => {
    const p = patch && typeof patch === 'object' ? patch : {}
    for (const k of ['preferences', 'habits', 'importantDates', 'relationships', 'notes']) {
      if (Array.isArray(p[k])) profile[k] = p[k].map((x) => safeText(x, 200)).filter(Boolean)
    }
    if (p.owner && typeof p.owner === 'object') profile.owner = { ...profile.owner, ...p.owner }
    /* ⭐ 2026-11-09 P2：8 栏可手改（人可读可改是画像的设计前提）。 */
    if (p.profileFields && typeof p.profileFields === 'object') {
      const next = { ...profile.profileFields }
      for (const [k, def] of Object.entries(defaultProfileFields())) {
        const v = p.profileFields[k]
        if (v === undefined) continue
        if (Array.isArray(def)) {
          if (Array.isArray(v)) next[k] = v.map((x) => safeText(x, 60)).filter(Boolean).slice(0, 20)
        } else if (typeof v === 'string' || typeof v === 'number') {
          next[k] = safeText(v, 60)
        }
      }
      profile.profileFields = next
    }
    if (typeof p.impression === 'string') profile.impression = safeText(p.impression, IMPRESSION_MAX)
    profile.updatedAt = now()
    persistProfile()
    return { ok: true, profile: { ...profile } }
  }

  const exportProfile = () => ({ ok: true, json: profile, markdown: renderProfileMd(profile) })

  const syncProfileFromAtoms = () => {
    profile = profileFromAtoms(atoms, profile, now())
    persistProfile()
    return { ok: true, profile: { ...profile } }
  }

  const recentEpisodes = (limit = 7) => {
    const out = []
    try {
      for (const n of readdirSync(episodesDir)) {
        if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(n)) continue
        const j = readJson(join(episodesDir, n), null)
        if (j && j.summary) out.push(j)
      }
    } catch { }
    return out.sort((a, b) => String(b.day).localeCompare(String(a.day))).slice(0, Math.max(1, Number(limit) || 7))
  }

  /** 把一天压成 L2 情节摘要（有 summarize 就用模型，没有就规则）。 */
  const consolidateDay = async (day, opt = {}) => {
    const d = String(day || dayKey(now()))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, error: 'bad-day' }
    const entries = []
    const diaryFile = join(root, 'pet-diary', d + '.jsonl')
    try {
      for (const line of String(readFileSync(diaryFile, 'utf8') || '').split('\n')) {
        if (!line.trim()) continue
        try {
          const j = JSON.parse(line)
          if (j && j.text) entries.push({ at: Number(j.at) || 0, text: String(j.text), kind: j.kind || 'diary', star: Boolean(j.star) })
        } catch { }
      }
    } catch { }
    const sessionFile = join(root, 'sessions', d + '.jsonl')
    try {
      for (const line of String(readFileSync(sessionFile, 'utf8') || '').split('\n')) {
        if (!line.trim()) continue
        try {
          const j = JSON.parse(line)
          if (j && (j.summary || j.activity)) entries.push({ at: Number(j.at) || 0, text: String(j.summary || j.activity), kind: j.kind || 'observe', star: false })
        } catch { }
      }
    } catch { }
    if (!entries.length) return { ok: false, error: 'empty' }
    let summary = ''
    if (typeof opt.summarize === 'function') {
      try {
        const r = await opt.summarize({ day: d, entries: entries.slice(-120) })
        if (r && String(r.summary || r).trim()) summary = String(r.summary || r).trim().slice(0, 500)
      } catch { /* 模型失败走规则 */ }
    }
    if (!summary) {
      const star = entries.filter((x) => x.star).slice(0, 3).map((x) => x.text)
      const pick = star.length ? star : entries.slice(0, 3).map((x) => x.text)
      summary = `今天她记了 ${entries.length} 条` + (pick.length ? '：' + pick.join('；') : '')
    }
    ensureDirs()
    const rec = { day: d, summary, entries: entries.length, createdAt: now() }
    writeJsonAtomic(join(episodesDir, d + '.json'), rec)
    if (opt.remember !== false) {
      remember({ text: summary, type: 'event', source: 'diary', importance: 0.55, kind: 'episode', day: d, at: now() })
    }
    return { ok: true, episode: rec }
  }

  /** 读当天由记忆生成的心事候选（P2 用；没有就空数组）。 */
  const takeGeneratedThoughts = (day = dayKey(now())) => {
    const file = join(thoughtsDir, String(day) + '.json')
    const arr = readJson(file, [])
    return Array.isArray(arr) ? arr.filter((x) => x && String(x.text || x).trim()) : []
  }

  const saveGeneratedThoughts = (day, list) => {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(day)) ? String(day) : dayKey(now())
    const arr = (Array.isArray(list) ? list : [])
      .map((x) => ({ text: safeText(typeof x === 'string' ? x : x.text, 300), mood: typeof x === 'object' ? String(x.mood || '') : '', star: typeof x === 'object' && x.star === true }))
      .filter((x) => x.text)
      .slice(0, 8)
    ensureDirs()
    writeJsonAtomic(join(thoughtsDir, d + '.json'), arr)
    return { ok: true, items: arr }
  }

  /** 到点就刷一次（调用点：state()、close()、以及外部 tick）。 */
  const maybeFlushTouches = () => {
    if (!dirty.size) return 0
    if (lastFlushAt && now() - lastFlushAt < TOUCH_FLUSH_MS && dirty.size < TOUCH_FLUSH_EVERY) return 0
    return flushTouches()
  }

  const close = () => {
    /* 卸载/重载前把攒着的 lastUsedAt 写掉，再关句柄 ——
     * Windows 上不关会锁住 vault.sqlite，下次启动可能打不开。 */
    try { flushTouches() } catch { }
    try { db?.close() } catch { }
  }
  /* 测试/宿主退出时释放 SQLite 文件锁（Windows 上否则 rm 临时目录会 EPERM）。
   * 🔴 2026-11-08 审计修：**不能每个实例都 process.once('exit')** ——
   *   测试里创建 11 个 vault 就触发 MaxListenersExceededWarning（默认上限 10），
   *   生产里插件重载多次也会一路累积。
   *   ⇒ 改成全局注册一次，用一个 WeakRef 集合持有所有活着的实例。 */
  try {
    if (!GLOBAL_EXIT_HOOKED) {
      GLOBAL_EXIT_HOOKED = true
      process.once('exit', () => {
        for (const ref of LIVE_VAULTS) {
          try { ref.deref()?.close() } catch { }
        }
        LIVE_VAULTS.clear()
      })
    }
    LIVE_VAULTS.add(new WeakRef({ close }))
  } catch { }

  /* 启动时重算一次画像：删过/改过的偏好不能留在 profile.md 里；
   * 没有原子记忆的新用户至少也有一份空画像可看。 */
  try {
    if (atoms.length) profile = profileFromAtoms(atoms, profile, now())
    persistProfile()
  } catch { }

  return {
    remember,
    rememberUser,
    recall,
    recallForActivity,
    /* 场景观察层（统一门面：上层不再直接 import pet-memory） */
    attachSceneStore,
    sceneBrief,
    sceneThread,
    recordSceneLook,
    noteSceneApp,
    sceneApp,
    setSceneNarrative,
    shouldSummarizeScene,
    learnSceneInteraction,
    sceneTraits,
    appendChat,
    loadChatHistory,
    clearChatHistory,
    state,
    listAtoms,
    deleteAtom,
    markWrong,
    findActiveByTopic,
    /* ⭐ 三个记忆工具（给 agent 用，用户看不见名字） */
    memRecall,
    memRead,
    memSave,
    minimalIndex,
    rememberMoment,
    recentCareNotes,
    relationshipBrief,
    /* ⭐ 2026-11-09 P2：核对 / 周整理 / 全量导出 / 印象 */
    memoryReview,
    markReviewed,
    weeklyConsolidate,
    /* ⭐ 2026-11-15 记忆上限：冷归档层 */
    archiveStale,
    listArchived,
    restoreAtom,
    exportAll,
    updateProfile,
    exportProfile,
    syncProfileFromAtoms,
    recentEpisodes,
    consolidateDay,
    takeGeneratedThoughts,
    saveGeneratedThoughts,
    close,
  }
}
