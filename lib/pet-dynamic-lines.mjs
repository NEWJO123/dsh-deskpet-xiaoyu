// lib/pet-dynamic-lines.mjs —— 「她会说什么」：记忆 + 人格 + 此刻 → 台词，会刷新
// ============================================================================
// 主人 2026-11-10 原话：
//   「点击桌宠预设碎碎念要重新设计，不是有记忆吗？不是有人格吗？
//     该预设里有的应该是这种东西，并且会刷新，这是第 9 个问题的解法」
//   后续追问（也是这一版重写的直接原因）：
//   「为什么大晚上会说好想晒太阳？为什么说窗外下雨？今天的云像棉花糖？
//     默认又预设了什么内容？」
//
// ## 这一版砍掉了什么（都是假陪伴）
//   · personas/*.json 的 hobbies → 「好想晒太阳呀」「好想看云呀」：
//     爱好本来是"聊天时可以自然带到"的背景，不是她的实时愿望；而且没有时段概念，
//     深夜也会说"好想晒太阳"。
//   · personas/*.json 的 thoughts → 「窗外开始下雨了」「今天的云像棉花糖」：
//     这些是写死的内心独白，她并没有真的看天气；她住在屏幕里，也不该知道窗外。
//   · 所有"事实类"台词（天气/窗外/季节）一律不许从模板里编：
//     只有记忆里主人亲口说过的，才可以引用。
//
// ## 现在台词只从这五处来
//   ① 记忆原子：偏好/承诺/关系/自我/共鸣/重要事件（pet-memory-vault 的 atoms）
//   ② 整体印象：vault 里那段"她眼里的你"（从真实记忆提炼）
//   ③ 当天心事：由记忆生成的心事候选（vault.takeGeneratedThoughts，每天刷新）
//   ④ 此刻活动：activity_state / 视觉看到的"你正在做什么"（事实句）
//   ⑤ 时间：只用来判断"这句话现在成不成立"（timeConflict），以及最少量的时候问候
//
// ## 点击 vs 放着不动 —— 两套不同的东西
//   click（点她）：对"你碰了她一下"的即时反应。
//     · ≤18 字，一秒内说完；不引用长记忆、不说心事
//     · 来源：语气词（人格口吻）+ 此刻活动的一句短确认 + 很短的记忆引用
//   idle（放着不动）：她自己想起你 / 自言自语。
//     · ≤30 字，不提问、不索取回应
//     · 来源：记忆 + 印象 + 当天心事 + 此刻活动 + 时间问候
//
// ## 铁律
//   · 纯函数：不读盘、不调模型、不发网络请求。
//   · 不编事实：没有记忆/没有观察，就不说具体事；宁可少说，不假装记得。
//   · 不丢人：过长的、带技术黑话的、像监控记录的（"在对话里催AI…"）一律不用。
//   · 每条都短：点击 ≤18 字，碎碎念 ≤30 字 —— 她是在你桌边说话，不是发公告。
// ============================================================================

import { timeConflict, periodOf } from './pet-brain.mjs'

/** 每个池子给多少条（够她换一阵子，又不至于一次算太多）。 */
export const CLICK_POOL_SIZE = 14
export const IDLE_POOL_SIZE = 14

/** 刷新间隔：10 分钟。 */
export const REFRESH_MS = 10 * 60_000

/** 记忆里**不适合当情话**的词。命中的事件类整条丢掉；偏好/承诺类只挡最脏的。 */
const BAD_WORDS = [
  'AI', 'ai', '弹幕', '插件', 'bug', 'BUG', '报错', '故障', '崩溃', '异常',
  '清单', '方案', '自检', '接口', '日志', '配置', '重启', '编译', '部署',
  '监控', '截屏', '聊天记录', '问题', '错误', '失败',
]
/** 偏好/承诺/关系/自我/共鸣这些**关于你**的记忆，只挡这些（否则 3 条里 2 条被误杀）。 */
const HARD_BAD = ['弹幕', '插件', 'bug', 'BUG', '报错', '崩溃', '日志', '配置', '重启', '编译', '部署']

/** 她住在屏幕里：没有真实天气数据时，这些"窗外世界"的话一律不编。 */
const OUTSIDE_RE = /窗外|外面|户外|天气|下雨|雨声|雨天|雨夜|雨水|雨点|下雪|雪花|晴天|阳光|太阳|云|月亮|星星/

/** ⭐ 2026-11-21 记忆 P3：**fact 不再进碎碎念/点击池**。
 *  地点、职业、生日这类静态属性不是"今天可以聊的话题"；
 *  它只该在明确提问（问天气/问位置）时被召回，不该被拿来当闲聊素材。
 *  碎碎念只允许：偏好 / 约定 / 关系 —— 这三类才是"关于你、又适合随口说"的记忆。 */
const IDLE_MEMORY_TYPES = new Set(['preference', 'commitment', 'relationship'])

/** 静态画像词：出现这些词 = 数据库字段，不是情话。 */
export const STATIC_PROFILE_RE = /(所在地|住在|家住|城市|地方|定位|职业|工作是|上班地点|生日|年龄)/

/** 碎碎念/点击/人格池共用的一道闸：疑问句、地点播报、"那边/这边"一律不许进口。 */
export function idleLineAllowed(text, opt = {}) {
  const t = clampText(text, 40)
  if (!t || t.length < 4) return false
  if (/[？?]/.test(t)) return false
  /* 「聊得还顺利吗？」这种人格自带的寒暄也是问句 —— 会把她变成查岗的。 */
  if (/(吗|呢|吧|么)\s*[～~。.!！]?\s*$/.test(t)) return false
  if (/那边|这边/.test(t)) return false
  if (STATIC_PROFILE_RE.test(t)) return false
  const pf = opt.profileFields && typeof opt.profileFields === 'object' ? opt.profileFields : {}
  const vals = [pf.city, pf.job, pf.address].map((x) => String(x || '').trim()).filter((x) => x.length >= 2)
  if (vals.some((v) => t.includes(v))) return false
  return true
}

/** 模型现编的碎碎念闸：比普通池更严（不许数字、不许天气、不许复述最近说过的）。 */
export function freshLineAllowed(text, opt = {}) {
  const t = clampText(text, 40)
  if (!idleLineAllowed(t, opt)) return false
  if (t.length < 6 || t.length > 30) return false
  if (/[0-9０-９]/.test(t)) return false
  if (OUTSIDE_RE.test(t)) return false
  if (OLD_SCENE_RE.test(t)) return false
  if (BAD_WORDS.some((w) => t.includes(w))) return false
  const recent = Array.isArray(opt.recent) ? opt.recent : []
  for (const r of recent) {
    const s = String(r || '').trim()
    if (!s) continue
    if (t.includes(s.slice(0, 6)) || s.includes(t.slice(0, 6))) return false
  }
  return true
}

/** 旧场景的"日记回声"：夜里查键/修东西/排查报错 —— 不是陪伴，是工作日志。
 *  🔴 2026-11-17 主人：「夜里主人在查哪个键不对的台词」；这些句子主要来自
 *     diary 写下的 resonance 和 impression/thoughts，不能只筛 atoms。 */
const OLD_SCENE_RE = /(夜里|深夜|半夜|凌晨|熬夜|通宵|很晚|这么晚|修东西|修我|帮不上|排查|调试|报错|崩溃|查哪个键|查键)/

/** 旧版 self 记忆里反复出现的“自我检讨句式”。它曾经被原样当台词，
 *  现在即便旧 profile.impression 还没重建，也不许再漏进嘴里。 */
const SELF_TALK_RE = /(我好像|总想多说|多说了|变成打扰|成为打扰|怕打扰|安静地陪着)/

/** 语气 → 点击时的语气词（不是内容，不假装知道任何事）。 */
const TONE_CLICK = {
  gentle: ['嗯？', '在呢', '怎么啦', '我在这儿', '诶'],
  sharp: ['干嘛', '嗯？', '有事说事', '在', '说'],
  energetic: ['哇！', '在这儿！', '怎么啦', '来啦来啦', '嘿'],
  dry: ['嗯。', '在。', '怎么了', '说吧', '哦'],
}

/** 活动类型 → 一个动词（用来把"事实"说成人话）。 */
const ACTIVITY_VERB = {
  reading: '看',
  coding: '写',
  writing: '写',
  watching_video: '看',
  listening_music: '听',
  browsing: '刷',
  gaming: '玩',
  chatting: '聊',
  ai_work: '弄',
}
const ACTIVITY_FALLBACK = {
  reading: '你在看书',
  coding: '你在写代码',
  writing: '你在写东西',
  watching_video: '你在看视频',
  listening_music: '你在听歌',
  browsing: '你在上网',
  gaming: '你在玩游戏',
  chatting: '你在聊天',
  ai_work: '你在干活',
}

/** 最少量的时候问候：只有 idle 池不够时才用，且都是"当下时间成立"的话。 */
const TIME_SENSE = {
  dawn: ['天快亮了，你还没睡吗'],
  morning: ['早呀，今天也慢慢来'],
  noon: ['中午了，记得吃饭'],
  afternoon: ['下午了，起来动一动'],
  evening: ['天黑了，今天辛苦啦'],
  night: ['夜深了，我陪你一会儿'],
  lateNight: ['这么晚了，早点睡好不好'],
}

const clampText = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) : t
}

/**
 * 把记忆改写成能直接引用的说法。
 *
 * ⚠️ 两种记忆的"我"不是同一个人，不能一刀切：
 *   · 偏好/承诺/关系 —— 是**你说的**（"我喜欢晚上写代码"）⇒ 我→你
 *   · 自我/共鸣/事件 —— 是**她自己的**（"我一直安静地陪着"）⇒ "我"要保留
 *   两种都要把"他"改成"你"（她记忆里的"他"就是你）。
 *
 * @param {string} text
 * @param {'user'|'self'} [mode]
 */
export function toSecondPerson(text, mode = 'user') {
  let s = clampText(text, 60)
  if (!s) return ''
  if (mode === 'user') {
    s = s.replace(/^我(?=们)/, '你')
    s = s.replace(/^我/, '你')
    s = s.replace(/我的/g, '你的')
    s = s.replace(/^主人/, '你')
    s = s.replace(/主人/g, '你')
  }
  /* 她记忆里的"他"就是你 —— 两种模式都换。 */
  s = s.replace(/他(?!们)/g, '你')
  return s.trim()
}

/** 这条记忆能不能当情话说？
 *  ⭐ 2026-11-17 实机：下午 17:57 冒出「夜里你还在查哪个键不对」——
 *  这些是 diary 写下的**旧场景心事**，不是现在的事。时间不对就不许说；
 *  resonance（日记情绪回声）整类不再进碎碎念（见 buildDynamicLines）。
 */
export function usableAtom(a, now = Date.now()) {
  if (!a || typeof a !== 'object') return false
  if (String(a.status || 'active') !== 'active') return false
  const t = String(a.text || '').trim()
  if (t.length < 4 || t.length > 40) return false
  /* 旧日记里的工作场景（夜里查键/修东西/排查报错）永远不进碎碎念，
   * 不管现在几点 —— 它不是"此刻"的话。 */
  if (OLD_SCENE_RE.test(t)) return false
  /* 只有晚上/深夜才成立的旧场景词，白天一律不许出现。 */
  const period = periodOf(new Date(Number(now) || Date.now()))
  if (/(夜里|深夜|半夜|凌晨|熬夜|通宵|这么晚|很晚|早点睡|快睡)/.test(t)
    && !['晚上', '深夜'].includes(period)) return false
  if (timeConflict(t, new Date(Number(now) || Date.now()))) return false
  const type = String(a.type || '')
  /* 她自己的心事/共鸣/事件：可能是模型从记忆里编的，先把"窗外世界"挡掉。 */
  if (type === 'self' || type === 'resonance' || type === 'event') {
    if (OUTSIDE_RE.test(t)) return false
  }
  /* 关于"你"的记忆（偏好/承诺/关系/自我/共鸣）：只挡最脏的词 */
  if (type === 'preference' || type === 'commitment' || type === 'relationship' || type === 'self' || type === 'resonance') {
    return !HARD_BAD.some((w) => t.includes(w))
  }
  /* 事件类：只留重要的、不是"在…"的观察记录，且挡掉技术黑话 */
  if (type === 'event') {
    if (Number(a.importance || 0) < 0.55) return false
    if (/^在/.test(t)) return false
    return !BAD_WORDS.some((w) => t.includes(w))
  }
  return !BAD_WORDS.some((w) => t.includes(w))
}

/** 当天生成的心事能不能用？（模型写的，必须再查一遍"有没有编窗外世界"） */
function usableGeneratedThought(t, now) {
  const s = clampText(t, 40)
  if (s.length < 8 || s.length > 32) return false
  if (OUTSIDE_RE.test(s)) return false
  if (OLD_SCENE_RE.test(s)) return false
  if (BAD_WORDS.some((w) => s.includes(w))) return false
  if (/鼠标|键盘|打字|数着|屏幕/.test(s)) return false
  if (timeConflict(s, new Date(now))) return false
  return true
}

/** 取当前时段。 */
export function timeBucket(now = Date.now()) {
  const h = new Date(Number(now) || Date.now()).getHours()
  if (h >= 2 && h < 5) return 'dawn'
  if (h >= 5 && h < 9) return 'morning'
  if (h >= 9 && h < 12) return 'noon'
  if (h >= 12 && h < 14) return 'noon'
  if (h >= 14 && h < 18) return 'afternoon'
  if (h >= 18 && h < 22) return 'evening'
  if (h >= 22 || h < 2) return 'night'
  return 'evening'
}

/** 洗牌（用简单的确定性打散，同一个种子结果稳定，便于测试）。 */
function shuffle(arr, seed = 1) {
  const a = [...arr]
  let s = seed >>> 0 || 1
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0
    const j = s % (i + 1)
    const t = a[i]; a[i] = a[j]; a[j] = t
  }
  return a
}

/** 去重 + 截断。 */
function uniqueTake(list, n, maxLen) {
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const t = clampText(raw, maxLen)
    if (!t) continue
    if (seen.has(t)) continue
    seen.add(t)
    out.push(t)
    if (out.length >= n) break
  }
  return out
}

/** 常见的应用名：**不算"英文占比高"** —— 主人要的就是"在 DeepSeek 里"这种话。
 *  ⚠️ 2026-11-11 真机：`在DeepSeek里聊天` / `在写ZCode` 因为英文占比超 40% 被整句丢掉，
 *    结果"她看见我在干嘛"这件事反而看不见了。 */
const APP_WORDS_RE = /(deepseek\s*harness|deepseek|dsh|zcode|trae|vs\s*code|vscode|github|gitlab|steam|edge|chrome|firefox|word|excel|powerpoint|notion|figma|bilibili|youtube|spotify|qq|wechat|discord|telegram)/gi

/** 带域名/大量英文的"活动"不适合进她嘴里（"在刷chat.deepseek.com" 像日志，不像话）。 */
function humanActivityText(t) {
  let s = String(t || '').trim()
  if (!s) return ''
  if (/[a-z0-9-]+\.(com|cn|net|org|io|co|dev|ai|me|app)\b/i.test(s)) return ''
  /* 先把"应用名"从英文统计里剔掉：名字本身就该出现，不是技术噪音。 */
  const stripped = s.replace(APP_WORDS_RE, '')
  const ascii = (stripped.match(/[A-Za-z]/g) || []).length
  if (ascii > Math.max(2, s.length * 0.4)) return ''
  /* 技术词说成人话：SVG→图，浏览器→网上，去掉"AI生成的"。 */
  s = s.replace(/\bSVG\b/gi, '图').replace(/AI\s*生成的/gi, '').replace(/浏览器里/g, '网上').replace(/浏览器/g, '网上')
  return s
}

/** 从活动事实里造一句"你正在…"（只造事实句，不评价）。 */
function activityObservation(act) {
  if (!act || typeof act !== 'object') return ''
  const kind = String(act.kind || '')
  if (kind === 'away' || kind === 'idle') return ''
  if (kind === 'other' && !act.vision) return ''   // 认不出的窗口不乱说；视觉看到了才说
  const raw = humanActivityText(act.text)
  const text = clampText(raw, 30)
  if (text && !/^发呆|^离开|看不出来|不确定|不知道/.test(text)) {
    /* ⭐ 2026-11-11：视觉看到的那句是**观察**，不是"你在…"的报幕。
     *   "在DeepSeek里等桌宠自检跑完" → "还在DeepSeek里等桌宠自检跑完呀"，
     *   像趴旁边随口说的；"主人刚发完…" → "你刚发完…"，不拿第三人称称呼主人。 */
    if (act.vision) {
      let t = text.replace(/^主人/, '你')
      if (/^在/.test(t)) t = `还在${t.slice(1)}`
      if (!/[呀呢吧～~？?！!。…]$/.test(t)) t += '呀'
      return t
    }
    /* 非视觉的窗口事实：能直接接在"你"后面才加前缀；整句原样说。 */
    if (/^(在|正在)/.test(text)) return `你${text}`
    if (/^主人/.test(text) || /[，,]/.test(text)) return text
    return `你在${text}`
  }
  const detail = clampText(humanActivityText(act.detail), 12)
  const verb = ACTIVITY_VERB[kind] || ''
  if (detail && verb) return `你在${verb}${detail}`
  return ACTIVITY_FALLBACK[kind] || ''
}

/** 点击时的一句短确认（≤18 字）。 */
function activityClickLine(act) {
  if (!act || typeof act !== 'object') return ''
  const kind = String(act.kind || '')
  if (kind === 'away' || kind === 'idle') return ''
  if (kind === 'other' && !act.vision) return ''   // 认不出的窗口不乱说
  const text = clampText(humanActivityText(act.text), 12)
  /* 视觉给的长句（"在AI工具里问Switch..."）不适合点击时念；点击宁短勿长。 */
  if (act.vision) {
    return (text && /^在/.test(text) && text.length <= 10 && !/[A-Za-z]/.test(text)) ? `你${text}呀` : ''
  }
  /* 点击只接一句短的：太长/带英文就用类型标签（"你在上网呀"），不要截半截。 */
  if (text && /^在/.test(text) && text.length <= 10 && !/[A-Za-z]/.test(text)) return `你${text}呀`
  const label = clampText(act.label, 8)
  if (label && !/发呆|离开|看不出来/.test(label)) return `你在${label}呀`
  return ''
}

/**
 * 生成一批台词。
 *
 * @param {object} opt
 * @param {object} opt.persona  personas/*.json 那份（含 name/desc/speech/mind）
 * @param {Array}  [opt.atoms]  记忆原子（pet-memory-vault listAtoms 的形状）
 * @param {string} [opt.impression] 整体印象（vault.state().impression）
 * @param {Array}  [opt.generatedThoughts] 当天由记忆生成的心事（只做日记，不进嘴）
 * @param {Array}  [opt.freshLines] 刚刚由模型现编的候选台词（已经过二次过滤才进来）
 * @param {string} [opt.freshContext] 生成 freshLines 时的场景键（如 game:xxx / activity:ai_work）
 * @param {string} [opt.contextKey]   当前场景键；和 freshContext 不一致时整批 freshLines 不用
 * @param {object} [opt.activity] 当前活动（activityTracker.state() 或视觉 last）
 * @param {number} [opt.now]    现在（毫秒）
 * @returns {{version:string, at:number, click:string[], idle:string[], stats:object}}
 */
export function buildDynamicLines(opt = {}) {
  const P = opt.persona && typeof opt.persona === 'object' ? opt.persona : {}
  const atoms = Array.isArray(opt.atoms) ? opt.atoms : []
  const impression = String(opt.impression || '')
  const thoughts = Array.isArray(opt.generatedThoughts) ? opt.generatedThoughts : []
  const freshLines = Array.isArray(opt.freshLines) ? opt.freshLines : []
  const freshContext = String(opt.freshContext || '')
  const contextKey = String(opt.contextKey || '')
  const freshMatches = !freshContext || !contextKey || freshContext === contextKey
  const activity = opt.activity && typeof opt.activity === 'object' ? opt.activity : null
  const profileFields = opt.profileFields && typeof opt.profileFields === 'object' ? opt.profileFields : {}
  const now = Number(opt.now) || Date.now()
  /* ⭐ 2026-11-16 实机反馈：玩游戏时弹幕会冒出「夜里你还在查哪个键不对」这类旧桌面心事。
   *   游戏场景下不再把“查键/屏幕/代码/输入框”等桌面工作记忆当碎碎念素材；
   *   她此刻应该聊游戏，而不是复读几天前的桌面排查。
   * 🔴 2026-11-16 二次实机：只看 activity.kind 不够 —— 主人打游戏时手一停，
   *   活动状态机就把 kind 判成 idle（实测 idleMs=95s），gaming 变 false，
   *   旧桌面心事又漏回来。所以**游戏在前台就必须按 gaming 处理**，
   *   由调用方把 gameForeground() 作为 opt.gaming 显式传进来（不靠猜）。 */
  const gaming = opt.gaming === true || String(activity?.kind || '') === 'gaming'
  /* 游戏前台时不许进口的"旧桌面"素材，分三组（别合成一个大正则，不然漏一个词查不出来）：
   *   ① 桌面操作类：查键/屏幕/代码/输入框…
   *   ② 深夜催睡类：夜里/这么晚/熬夜…（主人正玩着，"早点睡"就是旧场景碎碎念）
   *   ③ 修插件/排查类：「你一直在修我，我在旁边看着」——实机确实漏了这句。
   * ⚠️ 用词组而不是单字：「修」会误伤游戏里的"修东西/工作台"，所以写「修我/帮不上/排查」。 */
  const GAME_UNRELATED_RES = [
    /(查|键|屏幕|桌面|输入框|代码|文档|窗口|鼠标|键盘|打字)/i,
    /(夜里|这么晚|那么晚|熬夜|通宵|早点睡|快睡|别熬)/i,
    /(修我|修你|帮我修|帮不上|排查|调试|日志|插件|面板|报错|崩溃)/i,
  ]
  const gameUnrelated = (text) => GAME_UNRELATED_RES.some((re) => re.test(String(text || '')))

  const tone = String(P.speech?.tone || 'gentle')
  const bucket = timeBucket(now)

  /* ── 记忆素材 ── */
  /* 🔴 2026-11-11 主人：「刚刚想起你说的今天好累，我说过吗」
   *   `event` 是观察/摘要，不是**你亲口说过的话**；不能再套「你说的」。
   *   event 仍然留在记忆库里供聊天召回，只是不拿来当碎碎念。
   * ⭐ 2026-11-19 主人：「预设感？？我要的是像活人。」
   *  记忆是证据，不是嘴：event 是观察、resonance 是旧情绪回声、self 是私人日记，
   *  这三类都不再直接念。只让 preference / commitment / relationship / fact
   *  这类“关于你的事实”进入台词素材。 */
  const usable = atoms.filter((a) => usableAtom(a, now))
    /* ⭐ 2026-11-21 P3：fact 也不进碎碎念/点击 —— 地点、职业这种静态事实
     *   只在明确提问时召回（问天气），不拿来当「某市那边今天还顺利吗」的素材。 */
    .filter((a) => IDLE_MEMORY_TYPES.has(String(a.type || '')))
  const scored = usable
    .map((a) => {
      const type = String(a.type || '')
      /* "我"归谁：偏好/承诺/关系是**你说的**；自我/共鸣/事件是**她自己的**。 */
      const mode = (type === 'preference' || type === 'commitment' || type === 'relationship') ? 'user' : 'self'
      const t = toSecondPerson(a.text, mode)
      const weight = (type === 'preference' ? 3 : type === 'commitment' ? 3 : type === 'relationship' ? 2.5
        : type === 'self' ? 2 : type === 'resonance' ? 1.5 : 1) + Number(a.importance || 0)
      return { text: t, type, weight }
    })
    .filter((x) => x.text)

  /* ⭐ 整体印象（vault 里那段 ≤150 字）也是记忆 —— 拆成短句当素材。
     只留**关于你**的短句（含"你"）；她自己的行为（"我一直安静地陪着"）不要。 */
  if (impression) {
    for (const part of impression.split(/[，。；,;、]/)) {
      const raw = String(part || '').trim()
      /* 片段（"又怕吵到他"）不能单独成句 —— 必须是个能独立说的短句。 */
      if (!raw || /^(又|还|也|但|可|而且|所以|因为|然后|于是)/.test(raw)) continue
      const t = toSecondPerson(raw, 'self')
      if (t.length >= 6 && t.length <= 30 && t.includes('你')
        && !BAD_WORDS.some((w) => t.includes(w)) && !OUTSIDE_RE.test(t)
        && !OLD_SCENE_RE.test(t) && !SELF_TALK_RE.test(t)
        && idleLineAllowed(t, { profileFields })) {
        scored.push({ text: t, type: 'impression', weight: 2.6 })
      }
    }
  }

  scored.sort((a, b) => b.weight - a.weight)

  /* 同一个说法只留一条（"在对话里…"这类同义重复很多）。 */
  const memSeen = new Set()
  const mem = []
  for (const x of scored) {
    const key = x.text.slice(0, 10)
    if (memSeen.has(key)) continue
    memSeen.add(key)
    mem.push(x)
  }

  /* ── 点击池：只回应"你碰了她一下"，不展开、不说心事 ── */
  const click = []
  click.push(...(TONE_CLICK[tone] || TONE_CLICK.gentle))
  /* ⭐ 2026-11-11 B2：点击不再陈述主人的状态（「你在看视频呀」也是报幕）。
   *   点她就是"嗯？/怎么啦"或一句短短的记忆，不拿她的嘴复述主人的活动。 */
  /* 很短的记忆引用（最多 3 条）：太长的不进点击池。 */
  for (const m of mem) {
    if (m.text.length > 14) continue
    if (m.type === 'preference') click.push(`${m.text}，我知道`)
    else if (m.type === 'commitment') click.push(`${m.text}，别忘了`)
    else if (m.type === 'relationship') click.push(m.text)
    else if (m.type === 'event' && Number(m.weight || 0) >= 1.65) click.push(`你${m.text.replace(/^你/, '')}，抱抱`)
    if (click.length >= 8) break
  }

  /* ── 碎碎念池：她自己想起你 / 自言自语 ── */
  const idle = []
  for (const m of mem.slice(0, 10)) {
    if (gaming && gameUnrelated(m.text)) continue
    if (m.type === 'preference') idle.push(`你${m.text.replace(/^你/, '')}，我知道呀`)
    else if (m.type === 'commitment') idle.push(`你${m.text.replace(/^你/, '')}——我帮你记着`)
    else if (m.type === 'impression') idle.push(m.text)
    else idle.push(m.text)
  }
  /* 🔴 2026-11-19：当天生成的心事只留在日记/记忆里，不再原样进口。
   *   她的“心事”是写给自己看的，不是待播台词；原样念出来就是预设感。 */
  /* 人格场景反应只提供“她这个人的口吻”，不是记忆原文；没有稳定记忆时当底色。 */
  const speech = P.speech && typeof P.speech === 'object' ? P.speech : {}
  const sceneKey = String((activity && activity.kind) || '') === 'ai_work'
    ? 'coding' : String((activity && activity.kind) || '')
  const scene = speech.reactions && speech.reactions[sceneKey] ? speech.reactions[sceneKey] : null
  const personaIdle = []
  const pushPersona = (list) => {
    if (!Array.isArray(list)) return
    for (const raw of list) {
      const t = String(raw || '').trim()
      if (t) personaIdle.push(t)
    }
  }
  for (const key of ['witness', 'attune', 'care_body', 'imagine', 'share_joy']) {
    if (scene) pushPersona(scene[key])
  }
  pushPersona(speech.idle)
  pushPersona(speech.other)
  for (const line of personaIdle) {
    if (gaming && gameUnrelated(line)) continue
    /* 人格自带的寒暄也要过同一道闸：问句/查岗句（「聊得还顺利吗？」）不许进口。 */
    if (!idleLineAllowed(line, { profileFields })) continue
    idle.push(line)
  }
  /* 模型刚刚现编的台词：这是唯一允许“新鲜生成”进入 idle 的路径。
   * 只收 6–30 字、无旧场景/窗外/技术词/自我检讨句；宁可这次不说。 */
  for (const raw of freshLines) {
    /* ⭐ 2026-11-24：现编台词只属于它生成时的场景。
     *   游戏期间编的「火快灭了就添点柴」在关游戏后不能继续念；
     *   换游戏 / 从 ai_work 换到别的活动，也整批不用（下次刷新自然重编）。 */
    if (!freshMatches) continue
    const t = clampText(raw, 30)
    if (!usableGeneratedThought(t, now)) continue
    if (!freshLineAllowed(t, { profileFields, recent: opt.recentSpoken })) continue
    if (gaming && gameUnrelated(t)) continue
    idle.push(t)
  }
  /* ⭐⭐ 2026-11-11 B2：碎碎念里**不许再出现"你在…"报幕**。
   *   以前这里会把 activityObservation(activity) 塞进 idle 池（除 ai_work 外），
   *   于是她每 2–3 分钟自己冒一句「你在看视频」「你在写代码」——
   *   那是复述主人的状态，不是点评，主人明确讨厌（「不是『你在聊天』这种报幕」）。
   *   ⇒ 主人的活动只用于**判断**（该不该说话、什么场景），不再用于**显示**；
   *      真要对他做的事发表意见，走 pet-voice-line 的人格场景池（witness/attune/care_body）。 */

  const seed = now % 100000
  const stats = {
    atoms: atoms.length,
    usable: usable.length,
    memory: mem.length,
    thoughts: thoughts.length,
    fresh: freshLines.length,
    activity: activity ? String(activity.kind || '') + (activity.text ? ':' + clampText(activity.text, 12) : '') : '',
    bucket,
  }
  /* 池子不够时才补一句"当下成立"的时间问候，不拿罐头话填满。
   * ⭐ 2026-11-16：游戏前台时**不许**补深夜催睡那类话 —— 主人正玩着，
   *   「这么晚了早点睡」正是他抱怨的"夜里还在查哪个键"同一类旧场景碎碎念。 */
  if (idle.length < 3 && !gaming) {
    const t = TIME_SENSE[bucket] || TIME_SENSE.evening
    if (t) idle.push(t)
  }
  /* 没有活动事实时，至少让“现在几点”成立；不是拿来填满池子的罐头，
   * 而是她真的知道此刻是深夜/中午。 */
  if (!gaming && !activity) {
    const t = TIME_SENSE[bucket] || TIME_SENSE.evening
    if (t && !idle.includes(t)) idle.unshift(t)
  }
  if (gaming && !idle.length) idle.push('这局我陪你看着～')
  if (!click.length) click.push('嗯？')

  /* version：记忆变了 / 过了时间桶 / 人格变了 / 活动变了 ⇒ 页面知道该换一批 */
  const latest = usable.reduce((mx, a) => Math.max(mx, Number(a.createdAt) || 0), 0)
  const actKey = activity ? `${activity.kind || ''}|${clampText(activity.text, 18)}` : ''
  const freshKey = freshLines.join('|').slice(0, 80)
  const profileKey = `${profileFields.city || ''}|${profileFields.job || ''}|${profileFields.address || ''}`
  const version = `${String(P.id || P.name || 'p')}:${usable.length}:${latest}:${bucket}:${thoughts.length}:${freshKey}:${profileKey}:${actKey}:${gaming ? 'game' : '-'}:${Math.floor(now / REFRESH_MS)}`

  return {
    version,
    at: now,
    click: uniqueTake(shuffle(click, seed), CLICK_POOL_SIZE, 18),
    idle: uniqueTake(shuffle(idle, seed + 7), IDLE_POOL_SIZE, 30),
    stats,
  }
}

/** 判断缓存是否过期：时间到 / 记忆变了 / 人格变了。 */
export function needsRefresh(cache, opt = {}) {
  if (!cache || !cache.version) return true
  const now = Number(opt.now) || Date.now()
  if (now - Number(cache.at || 0) >= REFRESH_MS) return true
  try {
    const fresh = buildDynamicLines({ ...opt, now })
    return fresh.version !== cache.version
  } catch { return true }
}

export default { buildDynamicLines, needsRefresh, timeBucket, toSecondPerson, usableAtom, REFRESH_MS }
