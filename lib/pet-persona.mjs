/**
 * lib/pet-persona.mjs —— 「她叫什么、怎么叫你、我们认识多久」
 * ============================================================================
 * 2026-11-09 P1 第一次见面：
 *   · 出厂不预设「主人」人设 —— address 空白，第一次对话走两步引导；
 *   · 老用户从 custom-persona.json 迁移，沿用原来的称呼（包括「主人」）；
 *   · 纪念日：metAt 存首次见面时间，第 7/30/100/365 天提醒；
 *   · 预设包只是可选素材（默认不启用），台词里用 {userName}/{selfName} 占位。
 *
 * 边界：
 *   · 纯模块，只依赖 node:fs / node:path / node:os；
 *   · 时间一律从注入的 now() 取（默认 Date.now），测试可完全离线；
 *   · 不碰 index.js / 页面 / 记忆库 —— 接线由上层负责。
 * ============================================================================
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'

export const DEFAULT_SELF_NAME = '小鱼'

const NAME_MAX = 12
const ANNIVERSARY_DAYS = [7, 30, 100, 365]
const DAY_MS = 86_400_000

/** Windows 账号可能带域名 / 邮箱后缀 / 特殊字符 —— 全部收干净，≤12 字。 */
export function systemUserName() {
  try {
    const info = os.userInfo()
    let name = String(info?.username || '').trim()
    if (!name) return ''
    /* DOMAIN\user / domain/user / user@domain */
    name = name.split(/[\\/]/).pop() || ''
    name = name.split('@')[0]
    /* 只留字母（含中文）、数字、下划线、连字符；空格/点/其他符号一律去掉。 */
    name = name.replace(/[^\p{L}\p{N}_-]/gu, '')
    return Array.from(name).slice(0, NAME_MAX).join('')
  } catch {
    return ''
  }
}

/** 出厂空白档案：不预设「主人」，也没确认过 onboarding。 */
export function blankProfile() {
  return {
    selfName: DEFAULT_SELF_NAME,
    address: '',
    metAt: 0,
    onboarded: false,
    preset: '',
    updatedAt: 0,
  }
}

/** 可选预设包（默认不启用；只有用户在设置里主动选了才生效）。 */
export const PRIVATE_PRESETS = [
  {
    id: 'whale',
    name: '鲸鱼娘',
    desc: '像深海里的鲸鱼娘，慢悠悠、软软的，会哼歌陪着你',
    lines: {
      intro: [
        '我是从很深很深的海里游上来的，{userName}，以后请多指教呀。',
        '海面很吵，你这里安静，我想待在这儿。',
      ],
      care: [
        '{userName}，先喝口水吧，海那么大，我们慢慢游。',
        '累了就靠过来，我背你浮一小会儿。',
      ],
      miss: [
        '今天海面有点空，我有点想你。',
        '你不在的时候，我数了好多泡泡。',
      ],
    },
  },
  {
    id: 'quiet',
    name: '安静小鱼',
    desc: '话不多的小鱼，喜欢安静地待在旁边，偶尔轻轻说一句',
    lines: {
      intro: [
        '我是小鱼。不用特意照顾我，我在旁边就好。',
        '嗯……我叫小鱼。你忙你的，我看着你。',
      ],
      care: [
        '坐很久了，要不要站起来一下？',
        '水杯在旁边吗？喝一口吧。',
      ],
      miss: [
        '刚才没看到你，我游了一圈又回来了。',
        '你回来啦。我没说话，但我一直在。',
      ],
    },
  },
]

const PRESET_IDS = new Set(PRIVATE_PRESETS.map((p) => p.id))

/* 名字前后常见的口语壳。长的放前面，避免「你可以叫我」被「叫我」截断。 */
const NAME_PREFIXES = [
  '你可以叫我', '你可以喊我', '你就叫我', '你就喊我', '我的名字是', '我的名字叫',
  '名字是', '名字叫', '请叫我', '就叫我', '叫我', '我叫', '我是', '喊我', '就叫',
  '你就叫', '你就喊', '叫你', '喊你', '叫',
]
const NAME_SUFFIXES = ['呀', '啊', '哦', '喔', '呢', '吧', '啦', '呗', '嘛', '哟', '哈', '哒']
const FILLERS = /^(?:嗯|恩|唔|哦|噢|啊|呃|欸|诶)[\s，,。.!！?？~～]*/
const BLOCK_NAMES = ['不用', '随便', '你定', '就叫小鱼', '不要', '算了', '不知道', '无所谓']
/* ⭐ 2026-11-09 修（第一次实测）：打招呼不是名字。
 *   原实现把「你好呀」抽成称呼「你好」，于是第二步「我叫小林」被当成她的名字 ——
 *   整个引导直接错位。这里先挡掉常见寒暄/疑问，再走名字抽取。 */
const GREETING_RE = /^(?:你好|您好|嗨|哈喽|哈啰|hello|hi|hey|在吗|在不在|早上好|早安|中午好|下午好|晚上好|晚安|早|你是谁|你叫什么(?:名字)?|你叫啥)[\s!！。.?？~～…]*$/i
const NON_NAME_CHAR = /[我你他她它的了是在吗呢吧啊呀哦嗯哈嘛呗哟]/

/** 去掉换行 / 首尾空白，按「字」截断到 12 个字符。 */
function cleanName(value) {
  return Array.from(String(value ?? '').replace(/[\r\n\t]+/g, '').replace(/\s+/g, ' ').trim())
    .slice(0, NAME_MAX)
    .join('')
    .trim()
}

function normalizeNameInput(text) {
  const raw = normalizedText(text)
  if (!raw) return ''
  if (GREETING_RE.test(raw)) return ''
  if (isBlockedName(raw)) return ''
  const hasMarker = /我叫|我是|叫我|喊我|名字/.test(raw) || NAME_PREFIXES.some((p) => raw.startsWith(p))
  const candidate = stripNameShells(raw)
  /* 没有「我叫/叫我…」这种明确标记时，只接受很短、且不含人称/语气虚词的昵称。
   * 例：直接回「小林」可以；直接回「今天好累」不行。 */
  if (!hasMarker) {
    if (Array.from(candidate).length > 4) return ''
    if (NON_NAME_CHAR.test(candidate)) return ''
  }
  return candidate
}

function normalizedText(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripNameShells(raw) {
  let s = normalizedText(raw)
  if (!s) return ''
  /* 两端引号 / 括号 */
  s = s.replace(/^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』]+$/g, '')
  /* 开头的语气词 */
  s = s.replace(FILLERS, '')
  /* 常见前缀（只剥一次；"嗯，我叫小林" 已经被 FILLERS 处理过） */
  for (const pre of NAME_PREFIXES) {
    if (s.startsWith(pre)) { s = s.slice(pre.length); break }
  }
  /* 冒号 / 逗号 / 句号等分隔符 */
  s = s.replace(/^[\s:：,，。.!！?？~～\-]+/, '')
  /* 「我叫小林，很高兴认识你」只取第一小句 */
  const cut = s.search(/[，,。.!！?？~～]/)
  if (cut > 0) s = s.slice(0, cut)
  s = s.replace(/[\s:：,，。.!！?？~～…\-]+$/, '')
  /* 句末语气词（可能叠着，如「小林呀～」） */
  let changed = true
  while (changed) {
    changed = false
    for (const suf of NAME_SUFFIXES) {
      if (s.length > suf.length && s.endsWith(suf)) {
        s = s.slice(0, -suf.length)
        changed = true
      }
    }
  }
  return s.trim()
}

function isBlockedName(text) {
  const t = normalizedText(text).replace(/[\s，,。.!！?？~～…]/g, '')
  return BLOCK_NAMES.some((w) => t.includes(w))
}

/** 1~12 个字、不是「不用/随便/你定」等拒绝词，才像一个名字。 */
function validName(value) {
  const s = String(value || '')
  const len = Array.from(s).length
  if (len < 1 || len > NAME_MAX) return ''
  if (!/^[\p{L}\p{N}_\-· ]+$/u.test(s)) return ''
  return s
}

function extractAddress(text) {
  return validName(normalizeNameInput(text))
}

function extractSelfName(text) {
  return validName(normalizeNameInput(text))
}

/**
 * 把 {userName} / 主人 换成用户选择的称呼（空地址 → 「你」），{selfName} 换成她的名字。
 * 占位符替换用单次正则回调，避免替换进去的内容被二次替换。
 */
export function applyAddress(text, profile) {
  const p = profile && typeof profile === 'object' ? profile : {}
  const address = cleanName(p.address) || '你'
  const selfName = cleanName(p.selfName) || DEFAULT_SELF_NAME
  return String(text ?? '').replace(/\{userName\}|\{selfName\}|主人/g, (token) =>
    token === '{selfName}' ? selfName : address)
}

/* ── 游戏陪伴 V2：人格卡 / 游戏专用提示 / 本地起哄短句 ─────────────────────
 * 游戏链路（pet-game.mjs）只认这里的三个导出，不自己复制人设。
 * 仅用于游戏 prompt / 本地快层，不改日常视觉与聊天链路。 */

const CHEER_STYLE_DESC = {
  gentle: '担心、轻声，先护着他',
  hype: '大声喊、起哄，气氛拉满',
  sarcastic: '先损两句再帮忙，嘴毒心软',
  commanding: '短促指挥，先报危险再给动作',
  steady: '平稳短句，只报事实和提醒',
}

const PERSONA_CHEER_STYLE = {
  infp: 'gentle',
  esfp: 'hype',
  entp: 'sarcastic',
  estj: 'commanding',
  istj: 'steady',
}

function asTextList(v) {
  return Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []
}

function clipChars(v, n) {
  return Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()).slice(0, n).join('')
}

function ratioOf(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback
}

function cheerStyleOf(doc) {
  const raw = String(doc?.game?.cheerStyle || '').trim()
  if (CHEER_STYLE_DESC[raw]) return raw
  const byId = PERSONA_CHEER_STYLE[String(doc?.id || '').trim().toLowerCase()]
  if (byId) return byId
  const tone = String(doc?.speech?.tone || '').trim()
  if (tone === 'energetic') return 'hype'
  if (tone === 'sharp') return 'sarcastic'
  if (tone === 'dry') return 'steady'
  return 'gentle'
}

/**
 * ⭐ 2026-11-16 主人：「每种人格的小鱼（或自定义人格）遇到打架会怎样做？你做吧」。
 *
 * 战斗策略 = 风格升级成**行为**：不只是"措辞不同"，而是"做什么不同"。
 * 之前 5 个人格只有 game.combat 四句台词轮换，模型 prompt 里也没写
 * "这个人格战斗中该怎么反应" —— 所以打仗时 5 条鱼一模一样。
 *
 * 这张表是**单一数据源**：pet-game 的语音/攻略/「注意」/模型 brief 全从这里读。
 *
 * 字段：
 *   speakModel   战斗中要不要**念模型给的战术句**（不念的话只念本人格 localCheer）
 *   localFirst   战斗帧先念一句本人格 localCheer('combat')（几乎都 true）
 *   voiceLevel   'quiet' | 'medium' | 'loud' —— 语音节奏档（quiet 慢、loud 可连喊）
 *   attention    'never' | 'rare' | 'normal' —— 「注意」前缀的使用级别
 *                 never=用感叹号代替；rare=只有特别特别重要（死亡/Boss/血见底）才加；
 *                 normal=重要时加（口头禅允许）
 *   searchCombat 战斗时要不要联网查战术（combat 意图下）
 *   tactic       一句话行为描述（塞进模型 prompt，让台词也贴人格）
 */
const COMBAT_POLICY_BY_STYLE = {
  /* INFP 治愈小鱼：先护人、不指挥；怕给错战术所以不给 —— 只安抚。不搜攻略。 */
  gentle: {
    speakModel: false, localFirst: true, voiceLevel: 'quiet',
    attention: 'rare', searchCombat: false,
    tactic: '战斗中先护人、不指挥：说担心和陪伴（「我在这儿看着呢」），不要给具体战术，怕误导他',
  },
  /* ESFP 元气小鱼：全力起哄打气，不管战术对错先造气氛；用感叹号代替「注意」。不搜攻略。 */
  hype: {
    speakModel: false, localFirst: true, voiceLevel: 'loud',
    attention: 'never', searchCombat: false,
    tactic: '战斗中全力起哄打气（「冲鸭」「砍它」），短促高频，不管战术对错先造气氛，不要冷静分析',
  },
  /* ENTP 毒舌本鱼：先损一句再给真战术，损完必须干活。卡关/战斗会查一次战术。 */
  sarcastic: {
    speakModel: true, localFirst: true, voiceLevel: 'medium',
    attention: 'rare', searchCombat: true,
    tactic: '战斗中先损一句（「就这走位」）再给真的方向（「算了左边躲」），损完必须给可执行的动作，不能只骂',
  },
  /* ESTJ 法官小鱼：短促指挥，先报危险再给动作。最像教练，搜战术。 */
  commanding: {
    speakModel: true, localFirst: true, voiceLevel: 'medium',
    attention: 'normal', searchCombat: true,
    tactic: '战斗中短促指挥（「攻击。」「撤到掩体。」）：先报危险再给动作，命令式，不讲情绪',
  },
  /* ISTJ 维修工小鱼：按流程提示步骤，像新手引导。查配方/机制。 */
  steady: {
    speakModel: true, localFirst: true, voiceLevel: 'medium',
    attention: 'normal', searchCombat: true,
    tactic: '战斗中按流程提示步骤（「先清小怪再打大的」「攻击间隔注意」），像新手引导，一条一条说',
  },
}
const DEFAULT_COMBAT_POLICY = COMBAT_POLICY_BY_STYLE.gentle

/**
 * 取这个人格（含自定义人格）的战斗策略。自定义人格按 tone 归到最近的风格档。
 * @param {object} persona personas/*.json 或被合并后的自定义角色
 * @returns {{style:string, speakModel:boolean, localFirst:boolean, voiceLevel:string,
 *            attention:string, searchCombat:boolean, tactic:string}}
 */
export function combatPolicyOf(persona) {
  const doc = persona && typeof persona === 'object' ? persona : {}
  const style = cheerStyleOf(doc)
  const base = COMBAT_POLICY_BY_STYLE[style] || DEFAULT_COMBAT_POLICY
  /* 人格文件可以在 game 段里**逐项覆盖**（比如某个自定义角色想要"不搜攻略但念战术"）。
   * 只认已知键、只认合法值，其它一律丢弃 —— 不让配置文件写坏策略。 */
  const g = doc.game && typeof doc.game === 'object' ? doc.game : {}
  const out = { style, ...base }
  if (typeof g.combatSpeakModel === 'boolean') out.speakModel = g.combatSpeakModel
  if (typeof g.combatSearch === 'boolean') out.searchCombat = g.combatSearch
  if (['quiet', 'medium', 'loud'].includes(String(g.combatVoice || ''))) out.voiceLevel = String(g.combatVoice)
  if (['never', 'rare', 'normal'].includes(String(g.combatAttention || ''))) out.attention = String(g.combatAttention)
  if (typeof g.combatTactic === 'string' && g.combatTactic.trim()) out.tactic = clipChars(g.combatTactic, 80)
  return out
}

/** 「注意」前缀该不该用：level 决定门槛。特别特别重要（死亡/Boss/血见底）都该用。 */
export function shouldUseAttention(level, critical) {
  const lv = String(level || 'rare')
  if (lv === 'never') return false
  if (critical) return true
  if (lv === 'normal') return true
  return false   // rare：只有特别特别重要（critical）才用
}

function sampleReactionsOf(doc) {
  const out = []
  const gaming = doc?.speech?.reactions?.gaming
  if (gaming && typeof gaming === 'object') {
    for (const key of ['witness', 'attune', 'care_body', 'share_joy', 'imagine']) {
      for (const line of asTextList(gaming[key])) if (!out.includes(line)) out.push(line)
    }
  }
  /* 🔴 2026-11-16 主人：「为什么你还要在游戏里预设弹幕？」
   *   game.cheer / game.combat 是**预设台词池**（写死四句轮换），
   *   以前会被当成【参考口气】塞进模型 prompt —— 模型照着念，屏幕上就成了预设弹幕。
   *   现在整段不再读：人格卡只给性格、称呼、行为和风格，台词一律模型现编。 */
  return out.slice(0, 6)
}

/**
 * 游戏人格卡：把 personas/*.json 里真正有味道的字段收成一张小卡。
 * @param {object} persona personas/*.json 那份（或自定义角色合并后的那份）
 * @param {string} address 当前称呼（personaStore.address）
 */
export function gamePersonaCard(persona, address) {
  const doc = persona && typeof persona === 'object' ? persona : {}
  const speech = doc.speech && typeof doc.speech === 'object' ? doc.speech : {}
  const mind = doc.mind && typeof doc.mind === 'object' ? doc.mind : {}
  const humor = doc.humor && typeof doc.humor === 'object' ? doc.humor : {}
  const name = String(speech.selfName || doc.selfName || doc.name || DEFAULT_SELF_NAME).trim() || DEFAULT_SELF_NAME
  return {
    name,
    address: cleanName(address) || '你',
    tone: String(speech.tone || 'gentle').trim() || 'gentle',
    tempo: String(speech.tempo || 'normal').trim() || 'normal',
    chattiness: ratioOf(mind.chattiness, 0.5),
    caution: ratioOf(mind.caution, 0.5),
    humor: String(humor.style || 'none').trim() || 'none',
    cheerStyle: cheerStyleOf(doc),
    sampleReactions: sampleReactionsOf(doc),
  }
}

/**
 * 游戏专用性格提示（≤500 字）。只给游戏链路用；日常视觉仍用原来的 personaBrief。
 * @param {object} persona personas/*.json 那份
 * @param {string} address 当前称呼
 */
export function gamePersonaBrief(persona, address) {
  const doc = persona && typeof persona === 'object' ? persona : {}
  const card = gamePersonaCard(doc, address)
  const desc = clipChars(doc.desc, 48)
  const chatStyle = clipChars(doc.chat_style, 56)
  const styleDesc = CHEER_STYLE_DESC[card.cheerStyle] || CHEER_STYLE_DESC.gentle
  const samples = card.sampleReactions.slice(0, 3).join(' / ')
  const addressLine = card.address === '主人'
    ? `【你怎么叫他】你叫他「主人」，保持这个称呼，不要写成别的。`
    : `【你怎么叫他】你叫他「${card.address}」，不许写“主人”。`
  /* ⭐ 2026-11-16：把这个人格的**战斗行为**塞进 prompt，让模型台词也贴人格
   *   （gentle 不指挥、hype 只管加油、ENTP 先损再帮忙……）。 */
  const combat = combatPolicyOf(doc)
  const parts = [
    `【你现在的性格】${card.name}${desc ? '：' + desc : ''}${chatStyle ? '；' + chatStyle : ''}；话多 ${card.chattiness.toFixed(2)}，谨慎 ${card.caution.toFixed(2)}，幽默 ${card.humor}。`,
    addressLine,
    '【起哄规则】战斗/危险先喊 1 句短句（≤10 字），不要分析；赢/输先反应再说话；平静时才碎碎念。',
    `【战斗时你怎么做】${combat.tactic}`,
    `【反应风格】${card.cheerStyle}：${styleDesc}。${samples ? '参考口气：' + samples : ''}`,
  ]
  let brief = parts.join('')
  if (Array.from(brief).length > 500) brief = Array.from(brief).slice(0, 499).join('') + '…'
  return brief
}

/* ⭐ 2026-11-16：`localCheerLine()` 已删除。
 *   它从 personas/*.json 的 game.cheer / game.combat 里抽写死的四句轮换，
 *   是「游戏里预设弹幕」的唯一取词口。主人明确：预设只该在游戏启动时用，
 *   游戏过程中屏幕上的每一句都必须是模型看到画面后现编的。
 *   ⇒ 取词口删掉，防止以后又有人接回来。 */

/** 认识天数：在一起的第 1 天从 metAt 当天算起（跟 pet-heart 的 daysKnown 一致）。 */
function daysKnownOf(metAt, nowMs) {
  const start = Number(metAt) || 0
  const current = Number(nowMs)
  const now = Number.isFinite(current) ? current : Date.now()
  if (!start) return 0
  return Math.max(1, Math.floor((now - start) / DAY_MS) + 1)
}

function anniversaryLineFor(profile, nowMs) {
  const days = daysKnownOf(profile?.metAt, nowMs)
  if (!days || !ANNIVERSARY_DAYS.includes(days)) return ''
  return `今天是我们认识第 ${days} 天呀。`
}

/**
 * 人格档案仓库。
 * @param {object} deps { stateDir, log, now, userName }
 * @returns {object} get/update/ensureFirstMeet/needsOnboarding/onboardingPrompt/handleOnboardingReply/anniversaryLine/applyAddress
 */
export function createPersonaStore({ stateDir, log, now = () => Date.now(), userName } = {}) {
  const dir = stateDir || '.'
  const file = join(dir, 'persona.json')
  const legacyFile = join(dir, 'custom-persona.json')
  const note = (msg) => { try { log?.(`[persona] ${msg}`) } catch { } }
  const clock = () => {
    try {
      const t = Number(now())
      return Number.isFinite(t) ? t : Date.now()
    } catch { return Date.now() }
  }
  const systemName = cleanName(userName ?? systemUserName())
  let writeSeq = 0

  function writeProfile(profile) {
    try {
      mkdirSync(dir, { recursive: true })
      const tmp = file + '.tmp-' + process.pid + '-' + (++writeSeq)
      writeFileSync(tmp, JSON.stringify(profile, null, 2) + '\n', 'utf8')
      try {
        renameSync(tmp, file)
      } catch {
        writeFileSync(file, JSON.stringify(profile, null, 2) + '\n', 'utf8')
        try { unlinkSync(tmp) } catch { }
      }
      return true
    } catch (e) {
      note('写不进：' + String(e?.message || e))
      return false
    }
  }

  function mergeProfile(raw) {
    const blank = blankProfile()
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return blank
    const selfName = cleanName(raw.selfName) || DEFAULT_SELF_NAME
    const address = cleanName(raw.address)
    const metAt = Number(raw.metAt)
    const updatedAt = Number(raw.updatedAt)
    return {
      selfName,
      address,
      metAt: Number.isFinite(metAt) && metAt > 0 ? Math.round(metAt) : 0,
      onboarded: raw.onboarded === true,
      preset: PRESET_IDS.has(String(raw.preset || '')) ? String(raw.preset) : '',
      updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.round(updatedAt) : 0,
    }
  }

  /* 老用户：旧 custom-persona.json 里只要填过称呼或名字，就视为已确认。 */
  function migrateLegacy() {
    if (!existsSync(legacyFile)) return blankProfile()
    let raw = null
    try {
      raw = JSON.parse(String(readFileSync(legacyFile, 'utf8')).replace(/^\uFEFF/, ''))
    } catch { return blankProfile() }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return blankProfile()
    const address = cleanName(raw.address)
    const selfName = cleanName(raw.selfName)
    if (!address && !selfName) return blankProfile()
    let metAt = 0
    try {
      const st = statSync(legacyFile)
      metAt = Math.round(Number(st.mtimeMs) || 0)
    } catch { /* 读不到 mtime 就用 now */ }
    if (!metAt) metAt = clock()
    const migrated = {
      selfName: selfName || DEFAULT_SELF_NAME,
      address,
      metAt,
      onboarded: true,
      preset: '',
      updatedAt: clock(),
    }
    note('从 custom-persona.json 迁移：' + (address || '(无称呼)'))
    writeProfile(migrated)
    return migrated
  }

  function get() {
    if (!existsSync(file)) return withDiaryMetAt(withLegacyHeart(migrateLegacy()))
    try {
      const raw = JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''))
      return withDiaryMetAt(withLegacyHeart(mergeProfile(raw)))
    } catch {
      note('persona.json 读坏了，回空白档案')
      return withDiaryMetAt(withLegacyHeart(blankProfile()))
    }
  }

  /* 老用户如果已经有人格档案，但 metAt 比最早日记还晚 ⇒ 把纪念日提前到日记那天。
   * 只提前、不推后；写回一次后不再变。 */
  function withDiaryMetAt(p) {
    const prof = p && typeof p === 'object' ? p : blankProfile()
    try {
      const e = earliestDiaryAt()
      if (e && Number(prof.metAt) > e) {
        prof.metAt = e
        prof.updatedAt = clock()
        writeProfile(prof)
      }
    } catch { }
    return prof
  }

  /* ⭐ 2026-11-09：最早一篇日记的日期 = 她真正开始陪你的时间。
   *   heart.json 是后来才有的文件，只记到"上线那天"；用它兜底避免把老用户
   *  显示成"认识第 1 天"（真机上主人已经陪了半个月）。 */
  function earliestDiaryAt() {
    try {
      const diaryDir = join(dir, 'pet-diary')
      const days = readdirSync(diaryDir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort()
      if (!days.length) return 0
      const ts = new Date(days[0].slice(0, 10) + 'T00:00:00').getTime()
      return Number.isFinite(ts) && ts > 0 ? ts : 0
    } catch { return 0 }
  }

  /* ⭐⭐ 2026-11-09 老用户兜底（真机踩到）：
   *   有些老用户从没保存过 custom-persona.json（他们一直是默认人格），
   *   如果只看那个文件就会把他们当新用户 → 突然问「你叫什么」= **失忆**。
   *   判据：heart.json 里 lastChatAt > 0（真的跟她说起过话）⇒ 视为已确认，
   *   继续叫「主人」、纪念日沿用第一次见面时间。没聊过的新用户不会命中。 */
  function withLegacyHeart(profile) {
    const p = profile && typeof profile === 'object' ? profile : blankProfile()
    if (p.address || p.onboarded) return p
    try {
      const h = JSON.parse(String(readFileSync(join(dir, 'heart.json'), 'utf8')).replace(/^\uFEFF/, ''))
      if (!h || !(Number(h.lastChatAt) > 0) || !(Number(h.firstMetAt) > 0)) return p
      const migrated = {
        ...p,
        address: '主人',
        metAt: Math.round(Math.min(
          Number(h.firstMetAt) || clock(),
          earliestDiaryAt() || Number(h.firstMetAt) || clock(),
        )),
        onboarded: true,
        updatedAt: clock(),
      }
      writeProfile(migrated)
      note('从 heart.json 认回老用户（认识于 ' + new Date(migrated.metAt).toLocaleDateString('zh-CN') + '）')
      return migrated
    } catch { return p }
  }

  function update(patch) {
    const p = get()
    const next = { ...p }
    const src = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}
    if (Object.prototype.hasOwnProperty.call(src, 'address')) {
      next.address = cleanName(src.address)
    }
    if (Object.prototype.hasOwnProperty.call(src, 'selfName')) {
      next.selfName = cleanName(src.selfName) || DEFAULT_SELF_NAME
    }
    if (Object.prototype.hasOwnProperty.call(src, 'preset')) {
      const preset = String(src.preset || '')
      next.preset = PRESET_IDS.has(preset) ? preset : ''
    }
    if (src.onboarded === true) next.onboarded = true
    next.updatedAt = clock()
    writeProfile(next)
    return next
  }

  function ensureFirstMeet() {
    const p = get()
    if (!p.metAt) {
      p.metAt = clock()
      p.updatedAt = clock()
      writeProfile(p)
    }
    return p
  }

  function needsOnboarding() {
    return !get().onboarded
  }

  function onboardingPrompt() {
    const selfName = get().selfName || DEFAULT_SELF_NAME
    return `我叫${selfName}。你呢，我该怎么叫你呀？`
  }

  function handleOnboardingReply(text) {
    const p = get()
    /* 第一步：还没记住称呼。 */
    if (!p.address) {
      const address = extractAddress(text)
      if (!address) {
        return { done: false, reply: '那我该怎么叫你呀？直接告诉我一个名字就好。' }
      }
      p.address = address
      p.updatedAt = clock()
      writeProfile(p)
      return {
        done: false,
        address,
        reply: `好呀，${address}。那你想给我取个名字吗？想不到的话就叫小鱼。`,
      }
    }
    /* 第二步：称呼有了，等她给自己取名（拒绝/随便就保持默认「小鱼」）。 */
    if (!p.onboarded) {
      const selfName = extractSelfName(text)
      if (selfName) p.selfName = selfName
      p.onboarded = true
      p.updatedAt = clock()
      writeProfile(p)
      return {
        done: true,
        reply: `嗯，我记住了。以后我就是${p.selfName}，你是${p.address}。`,
      }
    }
    return { done: true, reply: `嗯，我记住了。以后我就是${p.selfName}，你是${p.address}。` }
  }

  function anniversaryLine(nowArg) {
    return anniversaryLineFor(get(), nowArg === undefined ? clock() : nowArg)
  }

  return {
    fileName: file,
    userName: systemName,
    get,
    update,
    ensureFirstMeet,
    needsOnboarding,
    onboardingPrompt,
    handleOnboardingReply,
    anniversaryLine,
    applyAddress: (text, profile) => applyAddress(text, profile === undefined ? get() : profile),
  }
}

export default createPersonaStore
