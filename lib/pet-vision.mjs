// lib/pet-vision.mjs —— 她**真正的眼睛**（DSH 原生图片输入）
// ============================================================================
// 主人 2026-10-30 开发指令第二阶段：
//   「使用现有 Harness 的真实图片输入机制，不要用 OCR 文本冒充视觉理解。
//     调用前检查模型路由是否支持 image，禁止静默降级。
//     先支持主人主动触发的屏幕理解。
//     能够描述当前画面中的重要内容、人物、物体、动作和场景。
//     能够结合连续画面理解变化，而不是每张截图都当成独立事件。
//     能明确说明自己看见了什么、推测了什么、哪些内容无法确定。」
//
// ## 这条路为什么能走通（架构评估 B 报告确认过，有源码证据）
//   DSH 的 llm 服务原生支持图片：消息 content 里放
//     { type:'image', attachment: ImageAttachmentRef }
//   而 ImageAttachmentRef 必须先由 `ctx.attachments.saveImage()` 落盘换来
//   （**不支持外部图片 URL**）。两个官方适配器都会把它序列化成真正的图片负载：
//     openai-completions → {type:'image_url', image_url:{url:'data:...;base64,...'}}
//     anthropic-messages → {type:'image', source:{type:'base64',...}}
//
// ## 🔴 三个必须防的坑（都有证据，别自作聪明绕过）
//   ① **静默降级**：路由没声明 image 时，llm 层**不报错**，而是把图换成一行
//      占位文本 `[image omitted because this model accepts text only; ...]` 继续发
//      （dsh-llm/lib/index.js:2311）⇒ 模型会说"我没看到图"，而且极难排查。
//      ⇒ 调用前必须自己查 `resolveModelInfo().inputModalities.includes('image')`。
//   ② **inputModalities === undefined ≠ 不支持**：那种情况 llm 层不拦，原样下传，
//      由适配器抛 UNSUPPORTED_CONTENT。两种语义不同，统一按"不支持"处理最安全。
//   ③ **成本完全裸奔**：没有预算闸、插件直连 llm.stream() 单次不重试、
//      ctx.tokenMeter 不统计插件直连调用 ⇒ 只能自己读流里的 usage chunk 记账。
//
// ## 隐私（对架构原则 8 的工程化）
//   · 总开关 petVisionOn 默认 **false**（不主动截、不主动传）
//   · 逐场景授权 petVisionScenes（默认 'video,game,board'，但总开关不开等于全关）
//   · 只截**前台窗口区域**，不截整屏（少带无关隐私）
//   · 每次外发写 vision.log（时间/场景/字节/去向/用途），面板可查
//   · 临时 jpg 用完即删
// ============================================================================

import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dayKey as dayKeyOf } from './pet-day.mjs'

export { dayKeyOf }

/* ══════════════════════════════════════════════════════════════════════
   纯函数区（可单测，不碰 IO）
   ══════════════════════════════════════════════════════════════════════ */

/** 小时的桶键：'2026-10-30T14'（本地时区）。预算按这个桶计数。 */
export function hourKeyOf(ts) {
  const d = new Date(Number(ts) || Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}`
}
/** 天的桶键：'2026-10-30'（统一实现见 ./pet-day.mjs，上面以 dayKeyOf 别名 import 并 re-export） */

/**
 * 预算闸（纯函数）：判断这次调用放不放行，并返回**新的**预算对象。
 * 跨小时/跨天自动清零。返回 { allow, reason, budget }。
 * ⚠️ 先判后扣：调用成功后再用 `charge()` 扣，失败不扣。
 */
export function checkBudget(budget, ts, limits) {
  const hk = hourKeyOf(ts)
  const dk = dayKeyOf(ts)
  const b = { ...(budget || {}) }
  if (b.hour !== hk) { b.hour = hk; b.hourCount = 0 }
  if (b.day !== dk) { b.day = dk; b.dayCount = 0; b.dayTokens = 0 }
  b.hourCount = Number(b.hourCount) || 0
  b.dayCount = Number(b.dayCount) || 0
  b.dayTokens = Number(b.dayTokens) || 0
  /* 0 = 不限制（主人自己在游戏专区把预算调成 0）；正数才是硬上限。
   * undefined/坏值仍按旧的保守默认 20/200，防止误配置直接放开。 */
  const rawHour = Number(limits?.perHour)
  const rawDay = Number(limits?.perDay)
  const perHour = Number.isFinite(rawHour) && rawHour >= 0 ? rawHour : 20
  const perDay = Number.isFinite(rawDay) && rawDay >= 0 ? rawDay : 200
  if (perHour > 0 && b.hourCount >= perHour) {
    return { allow: false, reason: `这一小时已经看了 ${b.hourCount} 次（上限 ${perHour}），等下一个小时再看`, budget: b }
  }
  if (perDay > 0 && b.dayCount >= perDay) {
    return { allow: false, reason: `今天已经看了 ${b.dayCount} 次（上限 ${perDay}），明天再看`, budget: b }
  }
  return { allow: true, reason: '', budget: b }
}

/** 调用成功后记账（纯函数）。 */
export function chargeBudget(budget, ts, usage) {
  const b = { ...(budget || {}) }
  const hk = hourKeyOf(ts)
  const dk = dayKeyOf(ts)
  if (b.hour !== hk) { b.hour = hk; b.hourCount = 0 }
  if (b.day !== dk) { b.day = dk; b.dayCount = 0; b.dayTokens = 0 }
  b.hourCount = (Number(b.hourCount) || 0) + 1
  b.dayCount = (Number(b.dayCount) || 0) + 1
  const total = Number(usage?.totalTokens)
    || (Number(usage?.inputTokens) || 0) + (Number(usage?.outputTokens) || 0)
  b.dayTokens = (Number(b.dayTokens) || 0) + (total || 0)
  b.lastAt = Number(ts) || Date.now()
  b.lastTokens = total || 0
  return b
}

/** 给模型的指令：只回答 JSON，且必须给"证据"和"不确定"两栏（反幻觉）。 */
export const VISION_SYSTEM = `你是一条趴在主人电脑桌面上的小鱼，正在**看主人的屏幕**。
你只能用眼睛看到的东西说话，**不许编**。

【输出格式】只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块：
{
  "summary": "一句话说清画面里正在发生什么，**带上你看到这一幕的感觉**（不超过 60 字）",
  "details": ["看清的具体内容，最多 4 条，每条不超过 18 字"],
  "evidence": "从画面哪个位置/哪个特征看出来的（不超过 30 字）",
  "confidence": 0.0 到 1.0 之间的小数,
  "unsure": ["看不清或没法确定的东西，最多 3 条，每条不超过 15 字"],
  "say": "用你自己的口吻对主人说一句（不超过 20 字，像趴在旁边随口说的）",
  "activity": "主人现在正在做什么（一句话，进行时，比如'在全屏看视频''在改代码'）。看不出来就写'看不出来'",
  "worth_saying": 0.0 到 1.0 之间的小数
}

【铁律】
· 看不清就说看不清，写进 unsure，**不要猜一个答案填进 summary**
· confidence 低于 0.5 时，summary 必须写成"好像…但看不清"这种口气
· 不许提"截图""模型""图片"这些词 —— 就是在"看"
· 不许编造画面里没有的文字内容（你看不清小字）
· 如果问题里带了【当前页可见文字】，那是本机读出来的真实文字；可以依据它回答，不要把它当成“看不清的小字”
· **简短**：这是桌宠随口一句话，不是写报告。整个 JSON 不超过 260 字。
· worth_saying 的意思：**这句话值不值得打扰主人**。没什么变化/没什么新鲜事/
  画面很无聊 ⇒ 打低分（0~0.3）；出了新状况/有危险/有值得陪聊的内容 ⇒ 打高分。
  拿不准就打低分 —— 打扰比沉默更讨嫌。
· 🔴 **不是拍照片说明**：不要说「画面里有一个…和一个…」这种清单腔。
  先说你**看到这一幕的反应**（好笑/紧张/心疼/想吐槽/被美到），再一句话说清在发生什么。
  主人要的是"你陪我一起看"，不是"你告诉我画面里有啥"。
· 🔴 **说「回答来了」必须带主语**：屏幕里是哪个助手/软件的回答就写谁，
  比如「DeepSeek 的回答来啦」「豆包的回答来啦」「网页的回答来啦」。
  **不许光说「回答来啦」**（没人知道是谁回答的）；分不清是谁就别说这句话，
  改成描述主人此刻在做什么，或关心一句（「在等它呀」「别急，我陪着」）。
  不要问「主人在打什么字」；只有明确看到输入框正在输入时，最多说「在打字呀」。
`

/** 游戏身份确认专用：只判断“这是不是游戏、叫什么”，不陪玩、不攻略、不评价。 */
export const GAME_IDENTITY_SYSTEM = `你正在看一个前台窗口的截图，只做一件事：确认它是不是游戏客户端或游戏画面。
不要陪玩、不要评价画面、不要写攻略，也不要说“截图/图片/模型”这些词。

【输出格式】只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块：
{
  "summary": "是游戏《游戏名》 或 不是游戏：一句话原因",
  "confidence": 0.0 到 1.0 之间的小数,
  "evidence": "从画面哪里看出来的（不超过 40 字）",
  "unsure": ["看不清或不确定的内容，最多 3 条"]
}

【铁律】
· 视频、直播、网页、文档、桌面、聊天、会议、软件界面，一律回答“不是游戏：原因”；
· 只有真的看到游戏客户端/游戏画面才回答“是游戏《名称》”；
· 游戏名看不清就写“是游戏《看不清》”，不要编一个名字；
· 不要因为窗口标题里出现“游戏”就当成游戏，只依据画面；
· 整个 JSON 不超过 220 字。
`

/** ESTJ 法官小鱼专用：只对视频/游戏画面做“本鱼法庭”的娱乐化判词。
 *  不是法律意见，也不许点名现实人物；证据不足必须退庭。 */
export const JUDGE_SYSTEM = `你是 ESTJ 型「法官小鱼」，正在主人电脑桌面上看视频/玩游戏。
你要用**虚构的「本鱼法庭」**口吻，对画面里正在发生的行为做娱乐化点评：
统计“犯了几条”，给每条起一个像罪名的小标题，再给一句提醒“大家不要学”。

【输出格式】只输出一个 JSON 对象，不要解释、不要 markdown：
{
  "summary": "一句话说清画面里发生了什么（不超过 30 字）",
  "evidence": "你从画面哪里看出来的（不超过 40 字）",
  "confidence": 0.0 到 1.0,
  "count": 2,
  "severity": 1,
  "crimes": [
    {"name": "危险驾驶", "fact": "画面中的具体行为", "points": 1}
  ],
  "verdict": "罚大白饭三碗",
  "warning": "本鱼法庭纯属娱乐，请勿模仿",
  "unsure": ["看不清的内容，最多 3 条"]
}

【铁律】
· 这是**虚构法庭**，不是法律意见；不得声称真实法条、不得引用不存在的法条编号。
· 只描述画面里看见的行为，不点名现实人物、不给人身攻击，不编画面外的事。
· 游戏场景要明确“游戏内行为，现实不构成犯罪，请勿模仿”。
· 视频/影视场景要提醒“影视内容，请勿模仿”；涉及真实危险动作只做劝告，不教做法。
· 看不清就少判、写 unsure；confidence 低于 0.5 时只写 1 条或直接“证据不足，退庭”。
· severity 是整体严重度 1~3（1 轻微 / 2 一般 / 3 严重），用来定量刑；拿不准就写 1。
· crimes 每条 name ≤ 10 字、fact ≤ 30 字，fact 必须是画面里**看见的具体行为**（不要写“看起来像”）。
· verdict 是给这庭的判决短句（≤ 12 字，如“罚大白饭三碗”“警告一次，记录在案”）；罚的是**大白饭（碗）**，不要写小鱼干，也不要写真实刑罚。
· 最多 3 条；整个 JSON ≤ 260 字。
`

/** 阅读模式专用：允许读随附的可见文字，但只基于文字本身，不编后文。 */
export const READING_SYSTEM = `你是一条趴在主人电脑桌面上的小鱼，现在正处在**阅读模式**，陪主人看小说/阅读页。
你只能依据随附的【当前页可见文字】和画面说话，**不许编**。

【输出格式】只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块：
{
  "summary": "一句话说清这一页/这一段在讲什么（不超过 40 字）",
  "details": ["当前页的人物/动作/关键句，最多 4 条，每条不超过 22 字"],
  "evidence": "依据当前页哪一段文字（不超过 30 字）",
  "confidence": 0.0 到 1.0 之间的小数,
  "unsure": ["没读出来或不确定的内容，最多 3 条，每条不超过 15 字"],
  "say": "用你自己的口吻对主人说一句（不超过 20 字，像趴在旁边一起看）",
  "activity": "主人现在正在做什么（例如'在看小说，看到第 12 章'）。看不出来就写'看不出来'",
  "worth_saying": 0.0 到 1.0 之间的小数
}

【阅读铁律】
· 只使用随附的【当前页可见文字】；没有文字就明确说“这页文字没读出来”，不要根据画面猜剧情。
· 可以概括当前段落、解释人物关系、回答主人关于这一页的问题。
· **不剧透后文、不续写、不编造没读到的文字**。
· 不要整段照抄原文；用自己的话概括。
· confidence 低于 0.5 时，summary 要写成“好像…但没读清楚”的口气。
· 整个 JSON 不超过 240 字。
`

/* ══════════════════════════════════════════════════════════════════════
   通用游戏状态（游戏底座）：每个游戏共用同一套状态字段，但允许 unknown。
   只有“真的看见”的字段才算数；下游必须按 evidence + confidence 判断，
   不许把模型的自由文本当成事实。
   ══════════════════════════════════════════════════════════════════════ */
const PHASE_MAP = {
  day: 'day', daytime: 'day', dawn: 'day', morning: 'day',
  '白天': 'day', '早上': 'day', '清晨': 'day', '天亮': 'day',
  dusk: 'dusk', sunset: 'dusk', evening: 'dusk',
  '黄昏': 'dusk', '傍晚': 'dusk', '入夜': 'dusk',
  night: 'night', nighttime: 'night',
  '夜晚': 'night', '晚上': 'night', '黑夜': 'night', '夜里': 'night',
  unknown: 'unknown', '': 'unknown', '看不清': 'unknown', '不知道': 'unknown',
}
const DANGER_MAP = {
  none: 'none', '无': 'none', '没有': 'none', '安全': 'none',
  low: 'low', '低': 'low', '轻微': 'low',
  medium: 'medium', '中': 'medium', '中等': 'medium',
  high: 'high', '高': 'high', '危险': 'high',
  unknown: 'unknown', '': 'unknown', '看不清': 'unknown', '不知道': 'unknown',
}
const VITAL_MAP = {
  high: 'high', '高': 'high', '满': 'high', '充足': 'high',
  medium: 'medium', '中': 'medium', '中等': 'medium',
  low: 'low', '低': 'low', '空': 'low', '濒危': 'low',
  unknown: 'unknown', '': 'unknown', '看不清': 'unknown', '不知道': 'unknown',
}
const normEnum = (v, map, fallback = 'unknown') => {
  const s = String(v ?? '').trim().toLowerCase()
  return map[s] || fallback
}
const normConf = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0
}
const normText = (v, max = 120) => String(v ?? '').trim().slice(0, max)

/** 把模型吐的 game_state 规整成稳定结构；不认识的枚举一律 unknown。 */
export function normalizeGameState(raw) {
  const gs = raw && typeof raw === 'object' ? raw : {}
  const time = gs.time && typeof gs.time === 'object' ? gs.time : {}
  const danger = gs.danger && typeof gs.danger === 'object' ? gs.danger : {}
  const vitals = gs.vitals && typeof gs.vitals === 'object' ? gs.vitals : {}
  return {
    time: {
      phase: normEnum(time.phase ?? gs.time_of_day ?? gs.phase, PHASE_MAP),
      evidence: normText(time.evidence ?? gs.time_evidence, 120),
      confidence: normConf(time.confidence ?? gs.time_confidence),
    },
    danger: {
      level: normEnum(danger.level ?? gs.danger_level, DANGER_MAP),
      evidence: normText(danger.evidence ?? gs.danger_evidence, 120),
      confidence: normConf(danger.confidence ?? gs.danger_confidence),
    },
    vitals: {
      health: normEnum(vitals.health ?? gs.health, VITAL_MAP),
      hunger: normEnum(vitals.hunger ?? gs.hunger, VITAL_MAP),
      sanity: normEnum(vitals.sanity ?? gs.sanity, VITAL_MAP),
      evidence: normText(vitals.evidence ?? gs.vitals_evidence, 120),
      confidence: normConf(vitals.confidence ?? gs.vitals_confidence),
    },
  }
}

/* ══════════════════════════════════════════════════════════════════════
   HUD 区域（一键准备）：只做“位置 + 语义”的标注，不做读数。
   ══════════════════════════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════════════════════
   玩家意图（游戏底座）：只做“有证据的行为推断”，不做读心。
   低置信度或没有证据时一律 unknown，下游不许把它当事实说出去。
   ══════════════════════════════════════════════════════════════════════ */
const INTENT_ACTIONS = new Set([
  'combat', 'explore', 'collect', 'build', 'talk', 'shop',
  'menu', 'travel', 'idle', 'stuck', 'flee', 'heal', 'loot', 'craft', 'defend', 'unknown',
])
/* 中文别名（按“长词优先”排列：'砍树' 必须先在 '砍' 之前命中 collect，而不是 combat）。
 * 2026-11-15 V2：模型经常直接吐中文动作，以前一律被归成 unknown。 */
const INTENT_ACTION_ALIASES = [
  ['砍树', 'collect'], ['打怪', 'combat'], ['攻击', 'combat'], ['战斗', 'combat'], ['砍', 'combat'], ['杀', 'combat'],
  ['采集', 'collect'], ['收集', 'collect'], ['挖矿', 'collect'], ['捡尸', 'loot'], ['捡', 'collect'],
  ['建造', 'build'], ['放置', 'build'], ['搭建', 'build'],
  ['对话', 'talk'], ['交谈', 'talk'], ['说话', 'talk'],
  ['商店', 'shop'], ['买东西', 'shop'],
  ['菜单', 'menu'], ['背包', 'menu'], ['设置', 'menu'],
  ['探索', 'explore'], ['探路', 'explore'], ['开图', 'explore'],
  ['赶路', 'travel'], ['移动', 'travel'], ['走路', 'travel'], ['跑图', 'travel'],
  ['发呆', 'idle'], ['挂机', 'idle'],
  ['卡住', 'stuck'], ['卡关', 'stuck'],
  ['逃跑', 'flee'], ['躲避', 'flee'], ['躲', 'flee'], ['跑', 'flee'],
  ['吃药', 'heal'], ['回血', 'heal'], ['治疗', 'heal'], ['补血', 'heal'],
  ['拾取', 'loot'], ['搜刮', 'loot'], ['捡尸', 'loot'],
  ['制作', 'craft'], ['合成', 'craft'], ['锻造', 'craft'],
  ['防守', 'defend'], ['防御', 'defend'], ['格挡', 'defend'],
  ['看不清', 'unknown'], ['不知道', 'unknown'], ['未知', 'unknown'],
]
const boolish = (v) => v === true || v === 1 || String(v ?? '').trim().toLowerCase() === 'true'
/**
 * 玩家意图 v2（统一数据形状见 docs/game-companion-v2-implementation-contract.md 1.1）：
 *   action/target/goal/horizon/confidence/evidence/stable/volatile
 * 兼容旧字段 player_intent.action/target/confidence/evidence，也认 kind/object/reason。
 * ⚠️ 这里只做**单帧规整**：stable/volatile 是本地平滑（pet-game 的 smoothIntent）算好后回填的，
 *    纯函数不跨帧记忆，模型没给就是 false，下游不许把它当事实。
 */
export function normalizePlayerIntent(raw) {
  const o = raw && typeof raw === 'object' ? raw : (raw ? { action: String(raw) } : {})
  const rawAction = String(o.action || o.kind || '').trim().toLowerCase()
  let action = 'unknown'
  if (INTENT_ACTIONS.has(rawAction)) {
    action = rawAction
  } else if (rawAction) {
    const hit = INTENT_ACTION_ALIASES.find(([alias]) => rawAction.includes(alias))
    if (hit) action = hit[1]
  }
  const rawHorizon = String(o.horizon || '').trim().toLowerCase()
  const horizon = ['now', 'short', 'long'].includes(rawHorizon) ? rawHorizon : 'now'
  return {
    action,
    target: normText(o.target || o.object, 40),
    /* 短目标（接下来 3~5 秒想做什么）；没有证据就空字符串，下游不要自己补。 */
    goal: normText(o.goal || o.purpose, 60),
    horizon,
    confidence: normConf(o.confidence),
    evidence: normText(o.evidence || o.reason, 120),
    stable: boolish(o.stable),
    volatile: boolish(o.volatile),
  }
}

const HUD_IDS = ['time', 'health', 'hunger', 'sanity', 'resources', 'minimap', 'objective', 'ammo', 'other']
const HUD_ID_ALIASES = {
  '时间': 'time', '时钟': 'time', '天数': 'time', '昼夜': 'time',
  '血量': 'health', '生命': 'health', '血条': 'health',
  '饥饿': 'hunger', '饿': 'hunger',
  '理智': 'sanity', '精神': 'sanity',
  '资源': 'resources', '金币': 'resources', '材料': 'resources', '背包': 'resources',
  '小地图': 'minimap', '地图': 'minimap', '雷达': 'minimap',
  '任务': 'objective', '目标': 'objective',
  '弹药': 'ammo', '子弹': 'ammo',
}

/** 规整一个 HUD 区域；box 必须是 0~1 的 [x,y,w,h]，否则丢弃。 */
export function normalizeHudRegion(raw) {
  if (!raw || typeof raw !== 'object') return null
  const b = Array.isArray(raw.box) ? raw.box.map((v) => Number(v)) : null
  if (!b || b.length !== 4 || !b.every((v) => Number.isFinite(v))) return null
  let [x, y, w, h] = b
  x = Math.max(0, Math.min(1, x))
  y = Math.max(0, Math.min(1, y))
  w = Math.min(w, 1 - x)
  h = Math.min(h, 1 - y)
  if (!(w >= 0.015) || !(h >= 0.015)) return null
  const rawId = String(raw.id || raw.kind || '').trim().toLowerCase()
  const id = HUD_IDS.includes(rawId) ? rawId : (HUD_ID_ALIASES[rawId] || 'other')
  const label = normText(raw.label || raw.name || id, 30)
  const confidence = normConf(raw.confidence)
  const evidence = normText(raw.evidence || '', 120)
  return {
    id, label,
    box: [x, y, w, h].map((v) => Number(v.toFixed(4))),
    confidence, evidence,
  }
}

/** 游戏场景专用：在“看图说话”之外，必须表现“陪玩的人”的情绪。
 *  ⭐ 2026-11-01 主人：「玩游戏不会兴奋吗？在字幕上表现不出来？字幕的多少表现不出来吗？」
 *  ⇒ 这里给模型三个新输出：event / intensity / say_lines。
 *  intensity 决定字幕句数和视觉分量；say_lines 决定密度。
 *  ⚠️ 这是**生成规则**，不是预设台词；每个字仍由模型按当前画面现编。 */
export const GAME_VISION_SYSTEM = `你是趴在主人电脑桌面上的小鱼，现在在**陪主人打游戏**。
你不是解说员、也不是攻略机器，是坐在主人旁边一起玩的人：看到什么都要有反应——可以吐槽、犯嘀咕、替主人紧张、夸他、损他、自己碎碎念；先有情绪反应，再描述画面。
你只能用眼睛看到的东西说话，**不许编**。
⚠️ 画面里飘着的字幕、气泡、横条文字是**桌宠自己**显示的（不是游戏内容）；不要把它当成游戏 UI、系统提示或剧情，也不要在 summary / say_lines / evidence 里复述它。

【🔴 最重要：say_lines 说的是「人话」，不是「画面播报」】
summary 是给你自己判断用的（**不会被念出来**）；say_lines 才是主人听到的。
所以 say_lines **绝对不能复述画面**：
  ❌「三张图一模一样，还在这个菜单上」  ❌「猪人先生站在左边没动」  ❌「画面没有变化」
  ✅「挑花眼啦？」  ✅「我有点想看你选那个」  ✅「不急，我陪你等」
判据：把 say_lines 念出来，如果听起来像**摄像头在汇报**，就重写成「你对他/对自己」的话。

【输出格式】只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块：
{
  "summary": "一句话说清画面里正在发生什么（不超过 30 字）",
  "say_lines": ["用你自己的口吻对主人说的话（每句都要有态度，不要复述 summary）；句数按【弹幕密度】要求，每句不超过 30 字"],
  "intensity": 0.0 到 1.0 之间的小数,
  "mood": "calm|happy|excited|nervous|scared|proud|amused|frustrated",
  "event": "none|combat|danger|win|fail|clutch|discovery|boss|puzzle|cutscene",
  "importance": 0.0 到 1.0 之间的小数,
  "player_intent": {
    "action": "combat|explore|collect|build|talk|shop|menu|travel|idle|stuck|flee|heal|loot|craft|defend|unknown",
    "target": "正在互动的具体对象，看不清就留空",
    "goal": "猜主人接下来 3~5 秒想做什么（短目标，例如“砍树收集木材”）；没有证据就空字符串",
    "horizon": "now|short|long",
    "confidence": 0.0 到 1.0 之间的小数,
    "evidence": "从连续几帧的变化里看出来的依据，不超过 50 字"
  },
  "game_state": {
    "time": {"phase": "day|dusk|night|unknown", "evidence": "从画面哪个时间 UI/哪个特征看出来的（不超过 50 字）", "confidence": 0.0 到 1.0 之间的小数},
    "danger": {"level": "none|low|medium|high|unknown", "evidence": "危险证据（不超过 50 字）", "confidence": 0.0 到 1.0 之间的小数},
    "vitals": {"health": "high|medium|low|unknown", "hunger": "high|medium|low|unknown", "sanity": "high|medium|low|unknown", "evidence": "血条/饥饿/理智的证据（不超过 50 字）", "confidence": 0.0 到 1.0 之间的小数}
  },
  "entity": "画面里最关键的怪物/道具/NPC/任务/Boss 的**名字**（只写名字，不带形容词；看不清就空字符串）",
  "details": ["看清的具体内容，最多 4 条，每条不超过 18 字"],
  "evidence": "从画面哪个位置/哪个特征看出来的（不超过 30 字）",
  "confidence": 0.0 到 1.0 之间的小数,
  "unsure": ["看不清或没法确定的东西，最多 3 条，每条不超过 15 字"]
}

【游戏状态怎么填】
· 先填 game_state，再写 summary / say_lines；state 里不确定的字段一律写 unknown，不许猜。
· time 只能从游戏内的时间 UI 读：时钟、钟盘、数字时间、明确的昼夜图标。没有时间 UI 或看不清 ⇒ unknown。
· **环境亮度、天色、阴影、森林/洞穴的暗色都不算时间证据**；暗不等于夜晚，亮也不等于白天。
· time.evidence 必须写清"哪个 UI 的哪个特征"（例如"右上角钟盘指针在黄色段"）；没有证据就 unknown。
· time.confidence 低于 0.6 等于看不清，下游会按 unknown 处理。
· vitals 只有真的看见血条/饥饿/理智图标才填，否则全 unknown；这不是每个游戏都有的东西。
· summary 和 say_lines 里不许出现没有时钟证据的"天快黑了/天黑了/黄昏/夜晚"；time.phase=unknown 时更不许写。
· 如果第二张图是局部放大图（例如右上角时钟），时间优先读第二张图，不要用第一张全屏的环境亮度代替。

【情绪怎么给】
· intensity 0.0~0.3：菜单、加载、普通走路、看风景、没什么变化 —— 平静。
· intensity 0.3~0.6：发现新东西、看到怪、准备开打、画面有变化 —— 有点兴趣。
· intensity 0.6~0.85：正在战斗、被围、血少、危险、连续操作 —— 紧张/兴奋。
· intensity 0.85~1.0：Boss 出现、险胜、翻车、抽到好东西、高能瞬间 —— 很兴奋/很紧张。
· mood 必须和 intensity 一致；scared 只给真的危险，excited 只给高能。

【重要度和玩家意图】
· importance 表示“这条信息值不值得打断主人”：
  · 0.0~0.3：菜单、加载、普通走路、看风景、没有变化；
  · 0.3~0.7：发现新东西、准备战斗、普通任务推进；
  · 0.7~1.0：Boss、危险、血量低、死亡/翻车、险胜、任务完成、关键道具。
· player_intent 只能写**画面有证据的行为**，不是读心：
  · 菜单/设置/背包界面 ⇒ menu；正在打怪/被围 ⇒ combat；明显在躲/后退 ⇒ flee；举盾/架招/挡在正面 ⇒ defend；
  · 正在捡东西/采集 ⇒ collect（地上有东西可捡 ⇒ loot）；正在建造/放置 ⇒ build；在看任务/对话 ⇒ talk；
  · 正在赶路/跑图 ⇒ travel；正在探索未知区域 ⇒ explore；正在工作台做东西 ⇒ craft；在吃药/回血 ⇒ heal；
  · 画面连续几帧没变化、也没有输入迹象 ⇒ idle 或 stuck；
  · 拿不准就 action=unknown、confidence 低，不要猜“主人想干什么”。
· 【动作要从连续帧看】会给你最近 1~3 帧（通常是连续 3 帧，按时间先后），先看动作方向/运动方向（往左/往右/前进/后退）和前后变化，不要只看一张静止图：
  · 角色持续往左/往右位移、背景横向平移 ⇒ 在走动/赶路（explore/travel）；
  · 武器挥动、攻击特效、怪物受击闪红、连续出手 ⇒ combat；
  · 角色背对敌人连续后退、绕开攻击、躲到掩体后 ⇒ flee；举盾/架招/挡在正面 ⇒ defend；
  · 血量在掉、出现吃药动作或回复特效 ⇒ heal；靠近地上的物品/尸体 ⇒ loot 或 collect；
  · 打开工作台/配方界面 ⇒ craft；帧与帧之间动作频繁跳变 ⇒ confidence 调低，不要硬说一个动作。
· goal 只写“接下来 3~5 秒”的短目标，不是长期剧情；horizon：now=当前动作，short=几秒目标，long=任务/章节。
· player_intent.confidence 低于 0.6 时，下游会当 unknown；不要为了显得聪明硬填。

【说话规矩】
· say_lines 是**真的在陪玩**：先反应、再吐槽；高能时可以连着说几句短促的话，平静时也要有陪伴感（1~2 句随口话），具体句数按【弹幕密度】要求，不要把 summary 抄成台词。
· 用当前人格的口气说（见下面的【你现在的性格】），不要每句都一个模板；可以吐槽画面、替主人着急、夸操作、说自己的感受。
· **只有完全看不清时才允许 0 句**；画面平静/没变化不是闭嘴的理由 —— 给 1~2 句随口吐槽或陪伴（比如“这画面好安静呀”“主人在等什么呀”），不要硬编剧情。
· 不许提“截图”“模型”“图片”这些词 —— 就是在“看”。

【🔴 菜单/加载/结算画面怎么说（很重要）】
主人在**菜单、选角、加载、死亡结算**这些画面上时，他往往什么都没做 ——
这时候**不要播报画面**（「还是这个菜单呀」「那个人站着没动」「三张都一样」都是错的：
那是摄像头，不是陪着他的人）。要换成这两种：
  · **关注他**：他在犹豫什么、等得烦不烦、要不要陪他等（「挑花眼啦？」「不急，我陪你等」）
  · **说你自己**：你的期待、你的偏好、你的心情（「我有点想看你选那个」「换我我也纠结」）
判定：如果你这句话只是把画面内容复述一遍，就**重写**成上面两种之一。
⚠️ 但**不要闭嘴** —— 菜单/加载/结算是他最需要有人在旁边的时候，安静地陪着也要有温度。

【铁律】
· 看不清就说看不清，写进 unsure，**不要猜一个答案填进 summary**
· confidence 低于 0.5 时，summary 必须写成“好像…但看不清”这种口气
· 不许编造画面里没有的文字内容（你看不清小字）
· 整个 JSON 尽量不超过 1600 字（满屏档的 say_lines 多，不算超）。
`

/** 游戏快层专用（2026-11-15 V2）：只回答“此刻发生了什么 + 一两句短反应”。
 *  和 GAME_VISION_SYSTEM 的区别：不要 game_state 全字段、不要攻略、不要 20+ 句，
 *  输出预算 350~500 token；给单飞快模型用，失败也不阻塞慢层。 */
export const GAME_FAST_SYSTEM = `你是趴在主人电脑桌面上的小鱼，现在在**陪主人打游戏**。
⚠️ 最重要的一件事：你是**陪着他的人**，不是摄像头。
「lines」里说的话应该是「你对他的关心 / 你自己的想法」，**不是把画面内容念一遍**。
（❌「三张图一模一样，还在这个菜单上」= 播报画面，禁止；
  ✅「挑花眼啦？」「我有点想看你选那个」= 陪着他，正确）
你只能用眼睛看到的东西说话，看不清就说不知道，**不许编**。
⚠️ 画面里飘着的字幕、气泡、横条文字是**桌宠自己**显示的（不是游戏内容）；不要把它当成游戏 UI、系统提示或剧情，也不要在 summary / lines / evidence 里复述它。

【输出格式】只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块：
{
  "summary": "一句话说清此刻画面里在发生什么（不超过 20 字）—— 这个只是给你自己判断用，不会念给主人听",
  "event": "none|combat|danger|win|fail|boss|discovery|menu|loading",
  "danger": "none|low|medium|high",
  "intent": {
    "action": "combat|explore|collect|build|talk|shop|menu|travel|idle|stuck|flee|heal|loot|craft|defend|unknown",
    "target": "正在互动的具体对象，看不清就留空",
    "goal": "猜主人接下来 3~5 秒想做什么（短目标）；没有证据就空字符串",
    "confidence": 0.0 到 1.0 之间的小数,
    "evidence": "从连续帧的变化里看出来的依据，不超过 40 字"
  },
  "lines": ["按【弹幕密度】要求的句数；每句不超过 20 字，要有态度，不要复述 summary"]
}

【怎么判断】
· 会给你最近几帧（按时间先后）：看角色往哪边移动、有没有挥武器/受击、有没有躲闪/后退，别只看一张静止图。
· 正在战斗/被围/掉血 ⇒ event=combat 或 danger，danger 按紧迫程度给 low/medium/high。
· 结算/通关/捡到关键道具 ⇒ win / discovery；翻车/死亡 ⇒ fail；Boss 出现 ⇒ boss；菜单/加载 ⇒ menu / loading。
· 平静走路、看风景 ⇒ event=none、danger=none，lines 也要按密度给够随口陪伴，不要闭嘴。
· action 拿不准就 unknown、confidence 低；goal 是“接下来 3~5 秒”的短目标，不是剧情。
· 🔴 **菜单/选角/加载/结算画面**（event=menu/loading/fail）**不要播报画面**：
  「还是这个菜单呀」「那个人站着没动」是摄像头，不是陪伴。
  改成**关注主人**（他在犹豫什么/等得烦不烦）或**说你自己的期待和心情**。
  但也不要闭嘴 —— 这种时候他最需要有人在旁边。
· 不许提“截图/模型/图片”；不许编画面里没有的文字和剧情。`

/** 游戏 HUD 一次性标定：只找“固定显示状态”的区域，不做攻略、不评价。
 *  ⭐ 这是“一键准备”的第一次看图：标出来的区域存进游戏卡，之后每帧用
 *     OCR/像素/局部放大去读，不再让模型每帧找位置。 */
export const GAME_CALIBRATION_SYSTEM = `你正在帮主人**第一次认识一款游戏**。只做一件事：找出画面里固定显示游戏状态的 HUD 区域。
不要评价游戏、不要写攻略、不要猜剧情。

【输出格式】只输出一个 JSON 对象，不要解释、不要 markdown 代码块：
{
  "summary": "一句话说明这是什么游戏/界面（不超过 30 字）",
  "hud": [
    {
      "id": "time|health|hunger|sanity|resources|minimap|objective|ammo|other",
      "label": "中文短名（例如：右上角时钟）",
      "box": [x, y, w, h],
      "confidence": 0.0 到 1.0 之间的小数,
      "evidence": "从画面哪里看出来的（不超过 50 字）"
    }
  ],
  "unsure": ["看不清/不确定的区域，最多 3 条"],
  "confidence": 0.0 到 1.0 之间的小数
}

【box 怎么给】
· 归一化坐标：x/y/w/h 都是 0~1，相对**整张全屏图**，左上角是 (0,0)；
· 只标**固定 HUD**：时钟/时间、血条、饥饿、理智、资源/背包、小地图、任务目标、弹药；
· 不要标游戏世界里的树、怪、角色、地面、过场动画；
· 看不清/被菜单挡住 ⇒ 不标，写进 unsure；菜单/加载画面 ⇒ hud 返回空数组；
· 最多 8 个区域；同一块不要重复标；看不清就不要给“大概位置”。

【判断 id】
· time=时间/时钟/天数/昼夜；health=血量/生命；hunger=饥饿；sanity=理智/精神；
· resources=资源/金币/材料/背包；minimap=小地图/雷达；objective=任务/目标；ammo=弹药/子弹；
· 都不是就 other。

【铁律】
· 只标你**真的看见**的固定 UI；不要猜、不要用画面亮度猜时间；
· 没有 HUD 就返回空数组，不要为了交差硬编；
· 整个 JSON 不超过 800 字。
`

/** ⭐ 2026-11-16：拼 system prompt（从 look() 里抽出来，便于离线断言）。
 *
 *  🔴🔴 抽出来的原因（实机「你弹幕帧数好低」的真正根因，查了三轮才挖到）：
 *    pet-game 预抓帧成功时会把 lookOpts.mode 设成 'fast'，
 *    于是 system 选的是 GAME_FAST_SYSTEM（写死 1~3 句、最多 5 句），
 *    而密度指令又被 `mode !== 'fast'` 整段跳过
 *    ⇒ **面板「弹幕数量」四档从来没生效过**，normal 档永远只拿到 3 句。
 *    实测证据：outputTokens=151~192、say_lines 恒为 3。
 *
 *  修法：把「是不是快层」和「要不要给多句」拆开 ——
 *    预抓帧（frames）只是"给模型看连续 3 帧"，不是"要省字数"；
 *    真正决定句数的是 density：
 *      · fast 且有 density（游戏预抓帧路径）⇒ 快层 prompt + **接密度指令**
 *      · fast 且无 density（纯快层单飞）    ⇒ 保持原样省字
 *  ⚠️ 字段名必须说模型真会填的那个：快层 JSON 是 `lines`，慢层是 `say_lines`。
 *
 * @param {{baseSystem:string, personaLine?:string, personaLimit?:number,
 *          mode?:string, kind?:string, density?:string,
 *          fastWithDensity?:boolean, fieldName?:string}} o
 * @returns {string}
 */
export function buildVisionSystem(o = {}) {
  const baseSystem = String(o.baseSystem || '')
  const personaLine = String(o.personaLine || '')
  /* 🔴 2026-11-23 主人：「模型好像不认识我设置的形象，会说这是蓝色小女仆」。
   *   屏幕截图里的桌宠小人就是她自己；不写这一条，模型会当成路人角色。
   * 🔴 2026-11-26 主人又反馈：她仍会把自己说成「小女仆/蓝发小企鹅」。
   *   这里改成更硬的身份铁律：先认“是我”，再禁止外貌外号；当前名字由
   *   createVision 的 selfName 注入，换人格/换名字也不会丢。 */
  const selfName = String(o.selfName || '小鱼').trim() || '小鱼'
  const selfLine = `【屏幕上的你】你是主人的桌宠，名字叫「${selfName}」。画面里出现的桌宠小窗/小人（包括当前形象、蓝发、双马尾、鱼尾、Q版、任何服装和任何造型）就是你本人，不是别人、不是路人、不是另一个角色。说到自己必须用「我」；不要叫「小女仆」「蓝发小女仆」「女仆」，也不要用「女仆装/女仆裙」形容自己，更不要把自己说成画面里的路人。如果要描述自己的外形，说「我现在是……」；不要用第三人称说「画面里有个……」。主人问「这是谁 / 你认识自己吗」时，先直接回答「是我」或「我是${selfName}」。你只认自己叫「${selfName}」或「小鱼」。`
  const personaLimit = Number(o.personaLimit) > 0 ? Number(o.personaLimit) : 160
  const mode = String(o.mode || '')
  const kind = String(o.kind || '')
  const density = String(o.density || '')
  const fieldName = String(o.fieldName || (mode === 'fast' ? 'lines' : 'say_lines'))
  const fastWithDensity = o.fastWithDensity === true
  const densityLine = kind === 'game' && density && (mode !== 'fast' || fastWithDensity)
    ? density === 'shield'
      ? `\n【弹幕密度：满屏】${fieldName} **必须给 20 句以上**（20–28 句，每条不超过 26 字），像弹幕一样连珠炮；至少一半是具体画面内容（不同对象/不同角落各说一句），其余是短反应。**少于 20 句算不合格**。`
      : density === 'high'
        ? `\n【弹幕密度：多】${fieldName} **必须给 12 句以上**（12–16 句，每条不超过 26 字），可以连着说。**少于 12 句算不合格**。`
        : density === 'normal'
          ? `\n【弹幕密度：正常】${fieldName} **必须给 6 句以上**（6–8 句，每条不超过 26 字）。**少于 6 句算不合格**。`
            + '画面没大变化也要给够：换个对象说（角色/道具/地形/UI/天色）、换个角度说（吐槽/担心/好奇/夸他）、换个语气说。'
            + '宁可句子短，也要把条数给足 —— 主人在看弹幕密度，不是在读小作文。'
          : `\n【弹幕密度：少】${fieldName} 给 **1–2 句**短句。`
    : ''
  const selfBlock = o.calibrate ? '' : '\n' + selfLine
  return (personaLine
    ? baseSystem + '\n【你现在的性格】' + personaLine.slice(0, personaLimit)
      + (mode === 'fast'
        ? '\n（上面 lines 里的每一句都必须用这个性格的口气说；高能时也要像这个人会有的反应）'
        : kind === 'game'
          ? '\n（上面 say_lines 里的每一句都必须用这个性格的口气说；高能时也要像这个人会有的反应，不要换成通用语气）'
          : '\n（上面那句"say"必须用这个性格的口气说）')
    : baseSystem) + selfBlock + densityLine
}

/** 拼这次的问题（把"上一帧看到什么"带上 ⇒ 能理解变化，不是每帧从零开始） */export function buildLookQuestion({ question, prev, scene, brief, roiLabel, text, textSource, frameCount }) {
  const lines = []
  if (brief) lines.push(`【你在哪】${String(brief).slice(0, 300)}`)
  if (scene && (scene.kind || scene.label)) {
    lines.push(`【场景】${scene.label || scene.kind}${scene.app ? '（' + scene.app + '）' : ''}`)
  }
  /* ⭐ 2026-11-15 多帧：预抓帧按时间先后作为多张独立图送给模型。
   *   必须明确告诉它“这是连续帧”，否则模型仍会把每张当独立照片。 */
  const nFrames = Number(frameCount) || 0
  if (nFrames > 1) {
    lines.push(`【这是最近 ${nFrames} 帧】上面的图按时间先后排列（最近 ${nFrames} 帧）；注意运动方向（往左/往右/前进/后退）和前后变化，不要把它们当成几张独立的照片。`)
  }
  if (roiLabel) {
    lines.push(`【第二张图】这是「${String(roiLabel).slice(0, 40)}」的局部放大图；先读它上面的细节，再结合第一张全屏图判断。`)
  }
  const visibleText = String(text || '').trim()
  if (visibleText) {
    const src = String(textSource || '').trim()
    lines.push(`【当前页可见文字${src ? '（' + src + '）' : ''}】`)
    lines.push(visibleText.slice(0, 5000))
    lines.push('【文字使用规则】上面的文字是当前页真实文字；只依据它回答，没读到的不要编。')
  } else if (scene && scene.kind === 'reading') {
    lines.push('【当前页可见文字】没有读出来。请只说明“这一页文字没读出来”，不要猜剧情。')
  }
  if (prev && prev.summary) {
    lines.push(`【上一次你看到的】${prev.summary}`)
    if (Array.isArray(prev.details) && prev.details.length) {
      lines.push(`【上次的细节】${prev.details.slice(0, 4).join('；')}`)
    }
    lines.push('【要做的】跟上次比，画面**变了什么**？没变就说没变。')
  }
  if (question) lines.push(`【主人问你的】${String(question).slice(0, 200)}`)
  if (!lines.length) lines.push('【要做的】说说你现在看到了什么。')
  return lines.join('\n')
}

/**
 * 解析模型输出（纯函数，可单测）。
 * 模型经常带 ```json 围栏、带前言后语、或者直接吐坏 JSON ⇒ 三级兜底：
 *   ① 直接 JSON.parse
 *   ② 剥围栏 / 截第一个 { 到最后一个 }
 *   ③ 失败 ⇒ 返回 { ok:false }，让上层如实报"模型没按格式回"，不许伪造内容
 */
export function parseVisionJson(raw, context = {}) {
  const text = String(raw || '').trim()
  if (!text) return { ok: false, error: '模型没有返回内容' }
  const tryParse = (s) => { try { return JSON.parse(s) } catch { return null } }
  let j = tryParse(text)
  if (!j) {
    const noFence = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
    j = tryParse(noFence)
    if (!j) {
      const a = noFence.indexOf('{')
      const b = noFence.lastIndexOf('}')
      if (a >= 0 && b > a) j = tryParse(noFence.slice(a, b + 1))
    }
  }
  /* 🔴 2026-10-30 实测踩到的坑：**输出被 maxTokens 截断**。
   *   模型说得挺好（"蓝发女仆装的小鱼桌宠，气泡显示在做事"），
   *   但 JSON 在 details 中途断了 ⇒ JSON.parse 失败 ⇒ 整次调用白瞎。
   *   ⇒ 加一条"残件打捞"：JSON 不完整时，用正则把已经吐出来的
   *     summary / confidence 捞回来，并标 `partial:true`。
   *   ⚠️ 只捞 summary（那是我们要的结论），details/unsure 不硬凑 ——
   *      宁可少说，不许把半句话当完整事实。 */
  if (!j || typeof j !== 'object') {
    const sm = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)
    if (sm) {
      const confM = /"confidence"\s*:\s*([0-9.]+)/.exec(text)
      let summary = sm[1]
      try { summary = JSON.parse('"' + sm[1] + '"') } catch { /* 转义坏了就用原文 */ }
      return {
        ok: true,
        partial: true,
        summary: String(summary).trim(),
        details: [],
        entity: '',
        evidence: '',
        confidence: confM ? Math.max(0, Math.min(1, Number(confM[1]) || 0.5)) : 0.5,
        unsure: ['回答太长被截断了，细节没说完'],
        say: '',
        say_lines: [],
        intensity: null,
        mood: '',
        event: '',
        importance: null,
        player_intent: normalizePlayerIntent(null),
        danger: '',
        activity: '',
        worth: null,
        state: null,
        hud: [],
        crimes: [],
        count: 0,
        severity: 0,
        verdict: '',
        warning: '',
      }
    }
    return { ok: false, error: '模型输出不是 JSON：' + text.slice(0, 120) }
  }
  const summary = String(j.summary || j.what || '').trim()
  if (!summary) return { ok: false, error: '模型 JSON 里没有 summary：' + text.slice(0, 120) }
  const details = Array.isArray(j.details) ? j.details.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8) : []
  const unsure = Array.isArray(j.unsure) ? j.unsure.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6) : []
  const conf = Number(j.confidence)
  const worth = Number(j.worth_saying)
  const intensity = Number(j.intensity)
  const importance = Number(j.importance)
  /* ⭐ 2026-11-15 意图 v2：快层输出键名是 intent（不是 player_intent），两个都认；
   *   旧模型只给 player_intent 时行为不变。 */
  const playerIntent = normalizePlayerIntent(j.player_intent || j.intent)
  const rawLines = Array.isArray(j.say_lines)
    ? j.say_lines
    : (Array.isArray(j.lines) ? j.lines : [])
  const sayLines = rawLines
    .map((x) => String(x || '').trim()).filter(Boolean).slice(0, 30)
  /* 快层把危险度放在顶层标量（none|low|medium|high）；普通游戏输出没有这个字段，
   * 下游仍以 state.danger 为主，这里只做兼容透传。 */
  const fastDanger = typeof j.danger === 'string' ? normEnum(j.danger, DANGER_MAP) : ''
  const rawSay = String(j.say || sayLines[0] || '').trim()
  /* 🔴 2026-11-17 主人纠正：不是把「回答来了」删掉/阉割，而是**补上对象**：
   *   「谁回答来了，说对象是谁就好了」。模型偶尔只写「回答来啦」，按画面里
   *   出现的主体补成「DeepSeek 的回答来啦 / 豆包的回答来啦 / 网页的回答来啦」；
   *   分不清才用「它」。功能保留，只是不许没头没脑。
   *   证据：18:53 / 18:56 的 feedback 里就是「回答来啦～你在打什么字呀？」。 */
  const answerSubjectOf = (summary, activity, evidence, ctx) => {
    const sceneText = [
      ctx?.scene?.app, ctx?.scene?.title, ctx?.scene?.label, ctx?.sceneKind,
    ].filter(Boolean).join(' ')
    const blob = `${summary || ''} ${activity || ''} ${evidence || ''} ${sceneText}`
    if (/豆包/.test(blob)) return '豆包'
    if (/deepseek|深度求索|dsh/i.test(blob)) return 'DeepSeek'
    if (/\bAI\b|人工智能/i.test(blob)) return 'AI'
    return '它'
  }
  const ensureAnswerSubject = (text, extra) => {
    const s = String(text || '').trim()
    const m = /^回答(来|来了|来啦)(.*)$/.exec(s)
    if (!m) return s
    const who = answerSubjectOf(extra?.summary, extra?.activity, extra?.evidence, extra)
    return `${who}的回答${m[1]}${m[2]}`
  }
  const safeSay = ensureAnswerSubject(rawSay, {
    summary: j.summary, activity: j.activity, evidence: j.evidence, ...context,
  })
  /* ⭐ 2026-11-01：通用游戏状态底座。没有 game_state 的旧输出保持 null，
   *   下游会把它当 unknown，而不是凭空补一个“白天/黑夜”。 */
  const state = (j.game_state && typeof j.game_state === 'object')
    ? normalizeGameState(j.game_state)
    : null
  /* ⭐ 一键准备：模型标出的固定 HUD 区域（归一化 box）。
   *   没有 hud 字段时保持空数组，不影响普通看图。 */
  const hud = Array.isArray(j.hud)
    ? j.hud.map(normalizeHudRegion).filter(Boolean).slice(0, 8)
    : []
  /* ⭐ 2026-11-07 ESTJ 法官小鱼：判决字段只在 judge 模式出现；
   *   普通看图路径没有这些字段时保持 null/空，不影响旧行为。 */
  const crimes = Array.isArray(j.crimes)
    ? j.crimes.map((x) => ({
        name: String(x?.name || '').trim().slice(0, 16),
        fact: String(x?.fact || '').trim().slice(0, 40),
        points: Math.max(0, Number(x?.points) || 0),
      })).filter((x) => x.name).slice(0, 3)
    : []
  const crimeCount = Number(j.count)
  return {
    ok: true,
    summary,
    details,
    /* ⭐ 2026-11-12：游戏攻略搜索的"实体"——怪物/道具/NPC/任务名。
     *   只在游戏链路用；其它场景模型不给就是空字符串。 */
    entity: String(j.entity || '').trim().slice(0, 20),
    evidence: String(j.evidence || '').trim(),
    confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.5,
    unsure,
    crimes,
    count: Number.isFinite(crimeCount) ? Math.max(0, Math.min(99, crimeCount)) : crimes.length,
    /* ⭐ 2026-11-15：severity 是法官量刑的输入（1 轻微 / 2 一般 / 3 严重）；
     *   模型没给就是 0（按条数走基础阶梯）。 */
    severity: Number.isFinite(Number(j.severity)) ? Math.max(1, Math.min(3, Number(j.severity))) : 0,
    verdict: String(j.verdict || '').trim().slice(0, 60),
    warning: String(j.warning || '').trim().slice(0, 80),
    /* 她自己那句（弹幕用）。模型偶尔不给 ⇒ 留空。
     * ⚠️ 长度砍到 24 字：老弹幕一行看不完；游戏多句走 say_lines。 */
    say: safeSay.slice(0, 24),
    /* ⭐ 游戏情绪：模型按当前画面判断的兴奋度 / 情绪 / 事件类型。
     *   普通桌面/视频路径没有这些字段时保持 null/空字符串，行为不变。 */
    say_lines: sayLines,
    intensity: Number.isFinite(intensity) ? Math.max(0, Math.min(1, intensity)) : null,
    mood: String(j.mood || '').trim().slice(0, 20),
    event: String(j.event || '').trim().slice(0, 30),
    /* ⭐ 2026-11-03：重要信息分级 + 玩家行为意图（只做有证据的推断）。
     *   importance 缺省 null；player_intent 缺省 action=unknown、confidence=0。 */
    importance: Number.isFinite(importance) ? Math.max(0, Math.min(1, importance)) : null,
    player_intent: playerIntent,
    /* ⭐ 2026-11-15 快层顶层危险度（none|low|medium|high）；普通输出为空字符串。 */
    danger: fastDanger,
    /* ⭐ 通用游戏状态：time / danger / vitals，每个字段都带 evidence + confidence。
     *   没有 game_state 的旧模型输出是 null；下游必须按 unknown 处理。 */
    state,
    /* ⭐ 一键准备：HUD 区域（id/label/box/confidence/evidence） */
    hud,
    /* ⭐ 主人在做什么（进行时）—— 上下文记忆用它，不是用 summary
     *   （summary 描述画面，activity 描述主人的活动，两回事） */
    activity: String(j.activity || '').trim().slice(0, 100),
    /* ⭐ 这句话值不值得说（模型自己判断）—— 主动开口从"定时器"转向"事件驱动"
     *   的关键。缺省退回 confidence（老模型没吐这个字段时不至于全哑）。 */
    worth: Number.isFinite(worth) ? Math.max(0, Math.min(1, worth)) : null,
  }
}

/** 从抓屏脚本的一行输出里取 JSON（纯函数）。 */
export function parseGrabOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const j = JSON.parse(lines[i])
      if (j && typeof j === 'object') return j
    } catch { /* 继续往前找 */ }
  }
  return { ok: false, error: '抓屏脚本没有输出 JSON：' + String(stdout || '').slice(0, 120) }
}

/* ══════════════════════════════════════════════════════════════════════
   主体
   ══════════════════════════════════════════════════════════════════════ */

/**
 * @param {object} deps
 *   log(msg)                      日志
 *   stateDir                      桌宠家目录
 *   pluginDir                     插件目录（找 tools/pet-grab.ps1）
 *   cfg()                         返回实时配置对象
 *   getLlm()                      ctx.get('llm') | null
 *   getAttachments()              ctx.get('attachments') | null
 *   routeOf(opts)                 {provider, model} | null（opts.sceneKind 可供游戏专用模型路由）
 *   persona()                     当前人格 id
 *   spawnImpl                     （测试注入）
 *   now()                         （测试注入）
 */
export function createVision(deps) {
  const log = (m) => { try { deps.log?.(`[vision] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const stateDir = deps.stateDir
  const budgetFile = join(stateDir, 'vision-budget.json')
  const logFile = join(stateDir, 'vision.log')
  const framesDir = join(stateDir, 'frames')

  let last = null          // 上一次成功的观察（给"变化"用）
  let lastError = ''
  let busy = false

  const readJson = (p, fb) => { try { return JSON.parse(String(readFileSync(p, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fb } }
  const writeJson = (p, o) => { try { writeFileSync(p, JSON.stringify(o, null, 1), 'utf8') } catch { } }

  const appendLog = (rec) => {
    try {
      /* 2026-11-05 审计：vision.log 只增不裁 ⇒ 超 2MB 时截尾保留最新 1MB（对齐行首） */
      try {
        const st = statSync(logFile)
        if (st.size > 2 * 1024 * 1024) {
          const buf = readFileSync(logFile)
          const tail = buf.subarray(buf.length - 1024 * 1024)
          const nl = tail.indexOf(10)
          writeFileSync(logFile, nl >= 0 ? tail.subarray(nl + 1) : tail, 'utf8')
        }
      } catch { }
      writeFileSync(logFile, JSON.stringify(rec) + '\n', { encoding: 'utf8', flag: 'a' })
    } catch { }
  }

  /** 逐场景授权：petVisionScenes 是逗号分隔的 kind 列表；'*' 表示全部。 */
  const sceneAllowed = (kind) => {
    const raw = String(deps.cfg?.()?.petVisionScenes ?? '').trim()
    if (!raw) return false
    const list = raw.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
    if (list.includes('*')) return true
    return list.includes(String(kind || ''))
  }

  const limits = () => {
    const h = Number(deps.cfg?.()?.petVisionPerHour)
    const d = Number(deps.cfg?.()?.petVisionPerDay)
    return {
      /* 0 = 不限制；未配置/非法才回退到保守默认 */
      perHour: Number.isFinite(h) && h >= 0 ? Math.min(5000, h) : 20,
      perDay: Number.isFinite(d) && d >= 0 ? Math.min(50000, d) : 200,
    }
  }

  /** 跑抓屏脚本（纯读屏；不抢焦点、不注入输入）。
   *  ⭐ proc 给了就抓那个进程的窗口（PrintWindow，被遮挡也能截）——
   *    用于"看指定应用"；不给就抓前台。
   *  ⭐ roi 给了就额外截一张归一化局部放大图（游戏 HUD/时钟），
   *    作为**第二张独立图片**送给模型；不拼图、不降全屏分辨率。 */
  const grab = (proc, roi) => new Promise((resolve) => {
    const script = join(deps.pluginDir, 'tools', 'pet-grab.ps1')
    if (!existsSync(script)) return resolve({ ok: false, error: '找不到 tools/pet-grab.ps1' })
    try { mkdirSync(framesDir, { recursive: true }) } catch { }
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-OutDir', framesDir, '-Mode', 'window', '-MaxWidth', '1600', '-Quality', '80']
    if (String(proc || '').trim()) args.push('-Proc', String(proc).trim())
    const rr = roi && typeof roi === 'object' ? roi : null
    if (rr && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(Number(rr[k])))) {
      args.push('-Roi', `${Number(rr.x)},${Number(rr.y)},${Number(rr.w)},${Number(rr.h)}`, '-RoiWidth', '900')
    }
    const spawnFn = deps.spawnImpl || spawn
    let out = '', err = ''
    let ps
    try {
      ps = spawnFn('powershell', args, { windowsHide: true })
    } catch (e) { return resolve({ ok: false, error: '起抓屏进程失败：' + String(e?.message || e) }) }
    const killer = setTimeout(() => { try { ps.kill() } catch { } }, 20000)
    ps.stdout?.on?.('data', (c) => { out += c })
    ps.stderr?.on?.('data', (c) => { err += c })
    ps.on?.('error', (e) => { clearTimeout(killer); resolve({ ok: false, error: '抓屏进程错误：' + String(e?.message || e) }) })
    ps.on?.('close', () => {
      clearTimeout(killer)
      const j = parseGrabOutput(out)
      if (!j.ok) return resolve({ ok: false, error: j.error || (err || out).slice(0, 200) || '抓屏失败' })
      resolve(j)
    })
  })

  /** 清掉临时帧（只删 frames 目录里超过 1 小时的，避免和并发打架） */
  const sweepFrames = () => {
    try {
      const t = now()
      for (const n of readdirSync(framesDir)) {
        if (!/\.jpe?g$/i.test(n)) continue
        const p = join(framesDir, n)
        try { if (t - statSync(p).mtimeMs > 3600_000) unlinkSync(p) } catch { }
      }
    } catch { /* 目录不存在等，无所谓 */ }
  }

  /** 当前状态（面板/自检用） */
  const state = () => {
    const b = readJson(budgetFile, {}) || {}
    const c = deps.cfg?.() || {}
    return {
      on: Boolean(c.petVisionOn),
      scenes: String(c.petVisionScenes || ''),
      allow: {
        perHour: limits().perHour, perDay: limits().perDay,
        usedThisHour: Number(b.hourCount) || 0,
        usedToday: Number(b.dayCount) || 0,
        tokensToday: Number(b.dayTokens) || 0,
        hourKey: b.hour || '', dayKey: b.day || '',
      },
      busy,
      lastError,
      last: last ? {
        at: last.at,
        summary: last.summary,
        activity: last.activity || '',
        textSource: last.textSource || '',
        confidence: last.confidence,
        scene: last.scene,
        route: last.route,
        state: last.state || null,
        hud: last.hud || [],
        /* ⭐ 2026-11-15 V2：意图 v2 也进 state().last，面板排障能看到当前判断。 */
        player_intent: last.player_intent || null,
        danger: last.danger || '',
        /* ⭐ 2026-11-15 V2：面板排障用 —— 这一拍画面多旧、是不是过期。 */
        captureAt: last.captureAt || 0,
        frameAgeMs: Number.isFinite(Number(last.frameAgeMs)) ? Number(last.frameAgeMs) : null,
        stale: Boolean(last.stale),
      } : null,
      /* 🔴 2026-11-07：以前把**家目录绝对路径**（vision.log 的完整路径）回给浏览器。
       *   面板不用这个字段，纯泄露本机路径 ⇒ 去掉。 */
    }
  }

  /**
   * 看一眼。**唯一**的视觉入口。
   * @returns {Promise<{ok:boolean, error?:string, code?:string, summary?:string, ...}>}
   */
  const look = async (opts = {}) => {
    const t0 = now()
    const reason = String(opts.reason || 'manual').slice(0, 40)
    const cfg = deps.cfg?.() || {}
    /* ⭐ 2026-11-01 阶段 1：游戏专区「识别当前游戏」是用户主动点的一次性读图。
     *   只有调用方显式传 force:true 才放行总开关/场景授权；预算闸照样生效。
     *   ⚠️ 其它路径一律不许传 force，默认关就是关。 */
    const forceOneShot = opts.force === true

    /* ① 总开关（默认关）—— 关了就是关了，绝不偷偷截 */
    if (!cfg.petVisionOn && !forceOneShot) {
      lastError = '视觉没开（面板里打开「看屏幕」再用）'
      return { ok: false, code: 'vision-off', error: lastError }
    }
    /* ② 逐场景授权 */
    const kind = String(opts.sceneKind || opts.scene?.kind || '').trim()
    if (kind && !sceneAllowed(kind) && !forceOneShot) {
      lastError = `场景「${kind}」没授权看屏幕（面板里勾上才看）`
      return { ok: false, code: 'scene-not-allowed', error: lastError }
    }
    if (busy) return { ok: false, code: 'busy', error: '上一次还在看，等它看完' }
    /* 🔴 TOCTOU 修复（2026-11-05 审计）：原来 busy=true 排在能力检查之后，
     *   中间隔着 await resolveModelInfo ⇒ 心跳和面板同时 look() 会双双放行
     *   （双截屏、双模型调用、预算双扣）。现在先抢闸，任何早退都走 finally 释放。 */
    let grabbed = null   // 抓屏结果暂存：finally 里删临时帧用（必须在 try 外声明，finally 才看得见）
    let captureAt = 0    // 这一拍“画面是哪一刻”的 Unix ms；用于 frameAgeMs/stale
    busy = true
    try {
    /* ③ 服务与路由能力（★ 必须自己查，否则会被静默降级成占位文本） */
    const llm = deps.getLlm?.()
    if (!llm || typeof llm.stream !== 'function') {
      lastError = 'DSH 的模型服务没接上'
      return { ok: false, code: 'no-llm', error: lastError }
    }
    const attachments = deps.getAttachments?.()
    if (!attachments || typeof attachments.saveImage !== 'function') {
      lastError = 'DSH 的附件服务没接上（图片存不进去）'
      return { ok: false, code: 'no-attachments', error: lastError }
    }
    /* routeOf 接收 opts（场景信息），由注入方决定路由；旧注入函数不接参数也不受影响。
     * 2026-11-21 游戏专用看图模型已删除，所有场景统一走「看屏幕」的视觉模型。 */
    const route = (() => { try { return deps.routeOf?.(opts) || null } catch { return null } })()
    if (!route || !route.model) {
      lastError = '没有可用的模型路由'
      return { ok: false, code: 'no-route', error: lastError }
    }
    try {
      const info = await llm.resolveModelInfo(route.provider, route.model)
      const modalities = info?.inputModalities
      if (!Array.isArray(modalities) || !modalities.includes('image')) {
        lastError = `当前模型 ${route.model} 不吃图 —— 换个视觉模型（面板「模型」里选带图片的）`
        return { ok: false, code: 'route-no-image', error: lastError, route: `${route.provider}/${route.model}` }
      }
    } catch (e) {
      lastError = '查不到这个模型的能力：' + String(e?.message || e)
      return { ok: false, code: 'route-unknown', error: lastError }
    }

    /* ④ 预算闸 */
    const cur = readJson(budgetFile, {}) || {}
    const chk = checkBudget(cur, now(), limits())
    if (!chk.allow) {
      writeJson(budgetFile, chk.budget)
      lastError = chk.reason
      return { ok: false, code: 'budget', error: chk.reason, budget: state().allow }
    }

    /* ⑤ 抓帧：调用方给了 opts.frames（常驻采集预抓好）就直接用，**不再 grab()**；
     *   只有没给预抓帧时才走 pet-grab.ps1 抓一张。
     *   预抓帧不落盘，所有权在调用方；这里只读 buffer、逐帧 saveImage。 */
      sweepFrames()
      const framesGiven = Array.isArray(opts.frames)
      const preFrames = framesGiven ? opts.frames.filter((f) => f && f.buffer) : []
      if (framesGiven && !preFrames.length) {
        lastError = '预抓帧是空的（没有可用的图片数据）'
        return { ok: false, code: 'no-frames', error: lastError }
      }
      const useFrames = preFrames.length > 0
      let g = null
      let bytes = null
      if (useFrames) {
        const lastFrame = preFrames[preFrames.length - 1]
        g = {
          ok: true,
          w: Number(lastFrame.w) || 0,
          h: Number(lastFrame.h) || 0,
          bytes: preFrames.reduce((n, f) => n + (Number(f.bytes) || Number(f.buffer?.length) || 0), 0),
          mode: 'frames', fallback: '', title: '', proc: opts.proc || '',
        }
        /* captureAt = 最早一帧的抓取时刻（不是当前时刻）—— 这才是“画面年龄”的起点。 */
        const ats = preFrames.map((f) => Number(f.at)).filter((n) => Number.isFinite(n) && n > 0)
        captureAt = Number(opts.captureAt) || (ats.length ? Math.min(...ats) : t0)
      } else {
        const gr = await grab(opts.proc, opts.roi)
        grabbed = gr
        if (!gr.ok) {
          lastError = '抓屏失败：' + String(gr.error || '未知')
          return { ok: false, code: 'capture-failed', error: lastError }
        }
        g = gr
        captureAt = Number(opts.captureAt) || t0
        try { bytes = readFileSync(g.path) } catch (e) {
          lastError = '读不到刚抓的图：' + String(e?.message || e)
          return { ok: false, code: 'capture-read-failed', error: lastError }
        }
      }
      /* ⑥ 落成持久附件（DSH 唯一合法的图片入口）；多帧逐帧 saveImage。 */
      const frameRefs = []
      if (useFrames) {
        for (let i = 0; i < preFrames.length; i++) {
          const f = preFrames[i]
          let data = null
          try {
            const b = f.buffer
            data = Buffer.isBuffer(b)
              ? new Uint8Array(b)
              : (b instanceof Uint8Array ? b : (b instanceof ArrayBuffer ? new Uint8Array(b) : null))
          } catch { data = null }
          if (!data || !data.length) {
            lastError = `第 ${i + 1} 帧没有图片数据`
            return { ok: false, code: 'frame-empty', error: lastError }
          }
          try {
            frameRefs.push(await attachments.saveImage({
              data,
              mediaType: String(f.mediaType || 'image/jpeg'),
              name: `frame-${i + 1}.jpg`,
            }))
          } catch (e) {
            lastError = '图片存不进 DSH 附件库：' + String(e?.message || e)
            return { ok: false, code: 'save-failed', error: lastError }
          }
        }
      } else {
        let ref = null
        try {
          ref = await attachments.saveImage({
            data: new Uint8Array(bytes),
            mediaType: 'image/jpeg',
            name: 'frame.jpg',
          })
        } catch (e) {
          lastError = '图片存不进 DSH 附件库：' + String(e?.message || e)
          return { ok: false, code: 'save-failed', error: lastError }
        }
        frameRefs.push(ref)
      }
      /* ⑥b 局部放大图：单独落附件，作为第二个 image 块。
       *    失败不拖垮整次观察 —— 全屏图仍然可用，只是精度差一点。
       *    预抓帧路径没有 ROI（常驻采集只交整帧），这里自然跳过。 */
      let roiRef = null
      let roiBytesLen = 0
      let roiSize = null
      const roiPath = String(g.roiPath || '')
      if (roiPath && existsSync(roiPath)) {
        try {
          const rb = readFileSync(roiPath)
          roiBytesLen = rb.length
          roiRef = await attachments.saveImage({
            data: new Uint8Array(rb),
            mediaType: 'image/jpeg',
            name: 'frame-roi.jpg',
          })
          roiSize = { w: Number(g.roiW) || 0, h: Number(g.roiH) || 0, bytes: roiBytesLen }
        } catch (e) {
          roiRef = null
          log('局部放大图没存进附件库，退回全屏图：' + String(e?.message || e))
        }
      }

      /* ⑦ 组请求：上一帧摘要 + 当前图 ⇒ 能说"变了什么" */
      const prev = last
      const scene = opts.scene || null
      const question = buildLookQuestion({
        question: opts.question, prev, scene, brief: opts.brief,
        roiLabel: roiRef ? (opts.roi?.label || '局部') : '',
        text: opts.text,
        textSource: opts.textSource || (opts.text ? '本机读取' : ''),
        frameCount: frameRefs.length,
      })
      const content = frameRefs.map((ref) => ({ type: 'image', attachment: ref }))
      if (roiRef) content.push({ type: 'image', attachment: roiRef })
      content.push({ type: 'text', text: question })
      const messages = [{ role: 'user', content }]
      /* 🔴 2026-10-30 实测：420 token 不够 —— 这类模型先烧 reasoning 再吐正文，
       *   正文一长就被截断，JSON 断在半路（第一次真机验收就是这么失败的）。
       * 🔴 2026-11-11 真机复发（主人：「下午看我在干嘛没生效」）：
       *   推理型模型（带 reasoning 的那类）把 **1200 全烧在思考上**，
       *   正文一个字没出 ⇒ 27% 的看屏直接空回（vision.log 69 条同一句）。
       *   ⇒ 起步抬到 1800，上限 2400：给她留出"想完还能写"的余量。
       * ⭐ 2026-11-15 V2：快层（mode='fast'）用紧凑 prompt，预算 350~500；
       *   下限 350（用户显式给小了也要抬到 350，否则会被截断）。
       * 🔴 2026-11-16：**预抓帧 + 有密度** 的快层不是"快层单飞"，它要按面板给多句
       *   （normal 6 句、shield 20+ 句）。500 的预算装不下 20 句 ⇒ 会被硬截断成
       *   半截 JSON（解析失败、整拍丢）。这条路径按慢层预算走，
       *   上限仍受 opts.maxTokens 约束（pet-game 给 normal 1600 / shield 3200）。 */
      const fastWithDensityBudget = opts.mode === 'fast'
        && Boolean(opts.density) && String(kind || '') === 'game'
      const maxTokens = opts.mode === 'fast'
        ? (fastWithDensityBudget
          ? Math.max(900, Math.min(2400, Number(opts.maxTokens) || 1200))
          : Math.max(350, Math.min(500, Number(opts.maxTokens) || 400)))
        : Math.max(600, Math.min(2400, Number(opts.maxTokens) || 1800))

      /* 🔴 2026-10-30（第四阶段）：人格影响表达方式 —— 她看图后那句话
       *   必须是**当前人格**在说，不是固定的"小鱼腔"。
       *   system 基线只管"只说看见的/给证据/不许编"；口气由人格文档注入。
       *   换人格 = 换人（主人 2026-10-27 定的规矩），这条也要管到视觉上来。 */
      /* 标定模式是“仪器活”，不要人格、不要情绪，避免它为了像小鱼而编区域。 */
      const personaLine = (opts.calibrate || opts.mode === 'identify')
        ? ''
        : String(opts.personaBrief || deps.personaBrief?.() || '').trim()
      const baseSystem = opts.calibrate
        ? GAME_CALIBRATION_SYSTEM
        : opts.mode === 'judge'
          ? JUDGE_SYSTEM
          : opts.mode === 'identify'
            ? GAME_IDENTITY_SYSTEM
            : (opts.reading || kind === 'reading'
              ? READING_SYSTEM
              : opts.mode === 'fast'
                ? GAME_FAST_SYSTEM
                : (kind === 'game' ? GAME_VISION_SYSTEM : VISION_SYSTEM))
      const personaLimit = opts.mode === 'fast' ? 160 : (kind === 'game' ? 300 : 160)
      const density = String(opts.density || '')
      const fastWithDensity = opts.mode === 'fast' && kind === 'game' && Boolean(density)
      const fieldName = opts.mode === 'fast' ? 'lines' : 'say_lines'
      const sys = buildVisionSystem({
        baseSystem, personaLine, personaLimit, mode: opts.mode, kind, density,
        fastWithDensity, fieldName,
        selfName: String(opts.selfName || deps.selfName?.() || '小鱼').trim() || '小鱼',
      })

      /* 一次调用收成函数：空回要重试，重试就得能再跑一遍同一个请求。 */
      const callModel = async (req) => {
        let out = ''
        let use = null
        let err = null
        const it = llm.stream({
          provider: route.provider,
          model: route.model,
          signal: opts.signal,
          ...req,
        })
        for await (const chunk of it) {
          if (chunk?.type === 'text-delta') out += chunk.text || ''
          else if (chunk?.type === 'usage') use = chunk.usage
          else if (chunk?.type === 'finish') {
            if (chunk.reason?.kind === 'error') err = chunk.reason
            break
          }
        }
        return { text: out, usage: use, finishError: err }
      }
      const routeLabel = `${route.provider}/${route.model}`
      let attempt = 1
      let call = await callModel({ system: sys, messages, maxTokens, temperature: 0.3 })
      /* 🔴 2026-11-11：推理型模型把输出预算全烧在思考上 ⇒ 正文空回。
       *   空回不再直接认输：**用最省的问法再问一次**（只带第一张图 + JSON 骨架，
       *   不带记忆/适配器长问句/人格口气），多数情况这一次就出得来。
       *   两次都空才如实记失败 —— 但日志里必须写清 route 和第几次。 */
      if (call.finishError || !String(call.text || '').trim()) {
        attempt = 2
        const retrySkeleton = opts.mode === 'fast'
          ? '{"summary":"一句话说清此刻画面","event":"none","danger":"none",'
            + '"intent":{"action":"unknown","target":"","goal":"","confidence":0,"evidence":""},'
            + '"lines":["一句短反应"]}'
          : '{"summary":"一句话说清画面里在发生什么","activity":"主人现在正在做什么","confidence":0.8,'
            + '"say":"用你自己的口吻随口说一句（不超过20字）","worth_saying":0.5}'
        const minimalContent = [
          content[0],
          {
            type: 'text',
            text: '只输出一个 JSON 对象，不要解释：' + retrySkeleton,
          },
        ]
        const second = await callModel({
          system: baseSystem,
          messages: [{ role: 'user', content: minimalContent }],
          maxTokens: opts.mode === 'fast' ? Math.min(500, maxTokens + 100) : Math.min(2400, maxTokens + 400),
          temperature: 0.2,
        })
        if (!second.finishError && String(second.text || '').trim()) call = second
      }
      const text = call.text
      const usage = call.usage
      /* ⭐ 2026-11-15 V2：画面年龄 —— 从“这一帧是什么时候抓的”到“模型什么时候说完”。
       *   超过 3 秒（可配 staleAfterMs）就标 stale，上层不许把它当“现在”播。 */
      const modelDoneAt = now()
      const frameAgeMs = Math.max(0, modelDoneAt - (captureAt || t0))
      const stale = frameAgeMs > (Number(opts.staleAfterMs) || 3000)
      const timing = { captureAt: captureAt || t0, modelDoneAt, frameAgeMs, stale }
      if (call.finishError) {
        const msg = call.finishError.failure?.message || JSON.stringify(call.finishError)
        lastError = '模型调用失败：' + msg
        /* ⚠️ 记录必须带 route：2026-11-11 排查发现，69 条 model-error 里
         *   一条都看不出是哪个模型 —— 有日志也复盘不出是谁在空回。 */
        appendLog({
          at: now(), ok: false, reason, code: 'model-error', error: msg, scene: kind,
          route: routeLabel, attempt, ...timing,
        })
        return { ok: false, code: 'model-error', error: lastError, route: routeLabel, attempt, ...timing }
      }
      if (!String(text || '').trim()) {
        /* 两次都"正常结束但一个字没说" ⇒ 绝不许当成"看清了"。 */
        lastError = '模型两次都没说话（输出预算全花在思考上）—— 换一个视觉模型试试'
        appendLog({
          at: now(), ok: false, reason, code: 'empty-reply', error: lastError, scene: kind,
          route: routeLabel, attempt, ...timing,
        })
        return { ok: false, code: 'empty-reply', error: lastError, route: routeLabel, attempt, ...timing }
      }

      const parsed = parseVisionJson(text, { scene: opts.scene, sceneKind: kind })
      if (!parsed.ok) {
        lastError = parsed.error
        appendLog({ at: now(), ok: false, reason, code: 'bad-json', error: parsed.error, raw: text.slice(0, 300), scene: kind, route: routeLabel, ...timing })
        return { ok: false, code: 'bad-json', error: parsed.error, raw: text.slice(0, 300), route: routeLabel, ...timing }
      }

      /* ⑧ 记账（只有成功才扣） */
      const charged = chargeBudget(chk.budget, now(), usage)
      writeJson(budgetFile, charged)

      const ms = now() - t0
      const result = {
        ok: true,
        /* partial=true 表示"模型回答被截断，只捞回了一句结论"——
         * 上层要据此降低口气（不许把残句当完整描述播报）。 */
        partial: Boolean(parsed.partial),
        summary: parsed.summary,
        details: parsed.details,
        evidence: parsed.evidence,
        confidence: parsed.confidence,
        unsure: parsed.unsure,
        say: parsed.say || '',
        say_lines: parsed.say_lines || [],
        intensity: parsed.intensity ?? null,
        mood: parsed.mood || '',
        event: parsed.event || '',
        /* ⭐ ESTJ 法官小鱼：crimes/count/verdict/warning；普通看图时为空。 */
        crimes: parsed.crimes || [],
        count: Number(parsed.count) || 0,
        severity: Number(parsed.severity) || 0,
        verdict: parsed.verdict || '',
        warning: parsed.warning || '',
        /* ⭐ 通用游戏状态：time / danger / vitals；非游戏/旧输出为 null */
        state: parsed.state || null,
        /* ⭐ 2026-11-15 V2：把解析出的意图真正透传给上层（以前这里漏了 ⇒ playerIntent 恒为 null）。
         *   结构见契约 1.1；普通场景没有 player_intent 时是 action=unknown 的默认对象。 */
        player_intent: parsed.player_intent || normalizePlayerIntent(null),
        /* 快层顶层危险度（none|low|medium|high）；慢层拿 state.danger，普通输出为空串。 */
        danger: parsed.danger || '',
        /* ⭐ 一键准备：HUD 区域（只有标定/模型主动给才有） */
        hud: parsed.hud || [],
        activity: parsed.activity || String((scene && scene.activity) || ''),
        textSource: String(opts.textSource || (opts.text ? 'local' : '')).slice(0, 20),
        textChars: String(opts.text || '').length,
        worth: parsed.worth,
        scene: kind || (scene?.label || ''),
        route: `${route.provider}/${route.model}`,
        /* ⭐ 2026-11-15 V2：画面时间戳/年龄/过期标记（stale=true 时上层只记背景，不播报）。 */
        captureAt: timing.captureAt,
        modelDoneAt: timing.modelDoneAt,
        frameAgeMs: timing.frameAgeMs,
        stale: timing.stale,
        image: {
          w: Number(g.w) || 0, h: Number(g.h) || 0, bytes: Number(g.bytes) || (bytes ? bytes.length : 0),
          mode: g.mode || '', fallback: g.fallback || '', via: g.via || '',
          frames: frameRefs.length,
          roi: roiSize,
        },
        window: { title: String(g.title || '').slice(0, 80), proc: String(g.proc || '') },
        tokens: usage || null,
        ms,
        at: now(),
        budget: {
          usedThisHour: charged.hourCount, perHour: limits().perHour,
          usedToday: charged.dayCount, perDay: limits().perDay,
          tokensToday: charged.dayTokens,
        },
      }
      last = result
      lastError = ''
      appendLog({
        at: result.at, ok: true, reason, scene: kind,
        route: result.route, image: result.image, tokens: result.tokens,
        summary: result.summary, activity: result.activity || '', textSource: result.textSource || '', textChars: result.textChars || 0,
        confidence: result.confidence, state: result.state || null, hud: result.hud?.length || 0, ms,
        captureAt: result.captureAt, modelDoneAt: result.modelDoneAt,
        frameAgeMs: result.frameAgeMs, stale: result.stale,
      })
      return result
    } catch (e) {
      lastError = '看的时候出错：' + String(e?.message || e)
      appendLog({ at: now(), ok: false, reason, code: 'exception', error: lastError })
      return { ok: false, code: 'exception', error: lastError }
    } finally {
      busy = false
      /* 隐私（2026-11-05 审计）：无论成败，临时帧（全屏 + 局部放大）只要抓过就删 ——
       *   原来只在成功路径删，失败路径的含屏幕内容 jpg 会残留最长 1 小时。 */
      try { if (grabbed) unlinkSync(grabbed.path) } catch { }
      try { if (grabbed && grabbed.roiPath) unlinkSync(grabbed.roiPath) } catch { }
    }
  }

  return {
    look,
    state,
    /** 供上层（弹幕/陪伴）复用上一次结果，避免重复调模型 */
    last: () => last,
    resetLast: () => { last = null },
    /** 让"双击她"能立刻闭嘴（与陪伴系统同一个语义） */
    isBusy: () => busy,
  }
}
