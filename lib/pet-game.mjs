// lib/pet-game.mjs —— 游戏专区（阶段 1）：识别 / 实时理解 / 联网搜索 / 攻略 / 档案
// ============================================================================
// 2026-11-01 阶段 1
//
// 设计原则（别偏离）：
//   · 复用现有底座：pet-screen-capture / scene.mjs / pet-vision / adapter / outlet
//   · 不重复造记忆：长期知识全部进 lib/pet-subject.mjs 的主题档案
//   · 搜索只发关键词，不发截图；搜索失败不影响本地记忆
//   · 模型回答必须区分：用户确认/预设/网络/画面/推测
//   · 识别不确定就停下来让用户选；绝不自动加载另一款游戏的记忆
// ============================================================================

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
/* ⭐ 2026-11-15 游戏陪伴 V2：人格卡 / 本地起哄短句由 pet-persona.mjs 提供。
 *   这里用命名空间导入（而不是具名导入），是为了在人格模块升级的间隙也不让整个游戏链路
 *   因为缺少某个新导出而加载失败；调用处做能力检测，缺了就回退旧 personaBrief。 */
import { gamePersonaBrief, combatPolicyOf, shouldUseAttention } from './pet-persona.mjs?v=7'
import { createSubjectStore, briefFor, sectionLabel } from './pet-subject.mjs?v=3'
import { createWebSearch, buildSearchQueries, buildGuideQueries, buildPortalQueries, guessEntityFromQuestion } from './pet-websearch.mjs?v=12'
import { createScreenBridge } from './pet-screen-bridge.mjs?v=1'
import { buildGameObservation, detectGameEvents } from './pet-game-observation.mjs?v=1'
import { createPlaystyleStore, topicKeyOf } from './pet-playstyle.mjs?v=4'
import { isGameCandidate, parseVisionIdentity, promoteGameScene, windowGameId } from './pet-game-identity.mjs?v=1'

/* 已认识的游戏指纹 → 默认档案名。不是写死玩法，只是省一次手动确认。
 * 以后加游戏：在 scene.mjs 指纹库加一条，或让用户手动选一次。 */
const KNOWN_GAMES = {
  'game.donotstarve': { name: '饥荒', aliases: ["Don't Starve", 'DST', '饥荒联机版'] },
  'game.mine': { name: 'Minecraft', aliases: ['我的世界'] },
  'game.solitaire': { name: 'Solitaire 纸牌', aliases: ['Solitaire', '纸牌'] },
  /* ⭐ 2026-11-12：PC 端启动弹幕常用游戏。手游不在这里。 */
  'game.genshin': { name: '原神', aliases: ['Genshin Impact'] },
  'game.starrail': { name: '崩坏：星穹铁道', aliases: ['崩铁', 'Honkai: Star Rail'] },
  'game.zzz': { name: '绝区零', aliases: ['Zenless Zone Zero'] },
  'game.wuthering': { name: '鸣潮', aliases: ['Wuthering Waves'] },
  'game.blackmyth': { name: '黑神话：悟空', aliases: ['Black Myth: Wukong'] },
  'game.eldenring': { name: '艾尔登法环', aliases: ['ELDEN RING'] },
  'game.cyberpunk': { name: '赛博朋克2077', aliases: ['Cyberpunk 2077'] },
  'game.bg3': { name: '博德之门3', aliases: ["Baldur's Gate 3"] },
}

/* 2026-11-08 配置精简：游戏实时理解的最短间隔改成模块常量（原 petGameLookGapSec）。
 * 5 秒是"不撞视觉预算"的经验值。 */
export const GAME_LOOK_GAP_SEC = 5

/* ⭐ 2026-11-15 游戏陪伴 V2（P0）：弹幕按阅读节奏出水。
 *   gapMs    = 两条之间至少间隔多久（宿主 pump + 页面 meta.playoutMs 双保险）
 *   maxAgeMs = 普通句超过这个年龄直接丢（重要句保留）
 *   maxLines = 这一档一拍最多准备多少句（供料上限，最终仍受 gameMaxLinesFor 缩放）
 *
 * 🔴 2026-11-16 实机「你弹幕帧数好低」：原来 normal 的 gapMs=1200 是**硬上限 0.83 条/秒**，
 *   而供给端每 4 秒产 6~8 句（≈1.5 条/秒）⇒ 队列只涨不消（实测积压 109 条），
 *   屏幕上的密度被播放节奏锁死在 0.8 条/秒。这不是"弹幕少"，是**放不出来**。
 *   ⇒ normal 从 1200 收到 800ms（≈1.25 条/秒，跟供给对齐，不会积压也不刷屏）；
 *     low 保持 1800（省 token 的档就该稀）；
 *     high/shield 本来就是给"每秒十几条"用的，不动。
 *   ⚠️ 800ms 仍然够看清一行字（实测一条 20 字弹幕滚动约 8 秒，同屏会有 8~10 条）。 */
export const PLAYOUT = {
  low:    { gapMs: 1800, maxAgeMs: 6000, maxLines: 3 },
  normal: { gapMs: 800,  maxAgeMs: 5000, maxLines: 12 },
  high:   { gapMs: 700,  maxAgeMs: 4000, maxLines: 20 },
  shield: { gapMs: 380,  maxAgeMs: 3000, maxLines: 30 },
}

export function playoutFor(density = 'normal') {
  const d = String(density || 'normal')
  return PLAYOUT[d] || PLAYOUT.normal
}

/* ⭐⭐ 2026-11-16 实机反馈「弹幕帧数好低 / 语音是几分钟前的」同一个死锁的看门狗阈值。
 *   视觉模型 P50 8 秒、P95 17 秒；超过 30 秒还没回来的一定是挂住了（stream 不结束 /
 *   fetch 不返回），这时候必须强制放锁让下一拍重新看 —— 否则 tick 永远 busy，
 *   画面再也不更新，弹幕断供、队列里全是几分钟前的旧话。
 *   取 30 秒：比正常 P95 宽一倍，不会误杀慢但正常的调用。 */
export const LIVE_HARD_MS = 30_000

/* ⭐ 2026-11-16 实机「弹幕帧数好低」：看画面节奏 = 供料速率。
 *   实测 normal 档 5 秒一拍 × 每拍 3~4 句 ⇒ 只有 0.5 条/秒，观感就是"弹幕稀"。
 *   模型本身 3~6 秒就回来，5 秒间隔里一半时间在空等。
 *   ⇒ normal 收到 4 秒、high/shield 3 秒，low 保持 5 秒省 token。
 *   测试钉住这张表（tools/pet-game-density-test.mjs），谁改回去都会红。 */
export const LOOK_GAP_BY_DENSITY = { shield: 3, high: 3, normal: 4, low: 5 }
export function gameLookGapSecFor(density = 'normal') {
  const d = String(density || 'normal')
  const n = Number(LOOK_GAP_BY_DENSITY[d])
  return Number.isFinite(n) && n > 0 ? n : GAME_LOOK_GAP_SEC
}

/* ⭐ 2026-11-16：慢层画面年龄上限。
 *   之前放 20 秒是为了"别把正常慢模型的结果整拍丢掉"，但代价是**允许播 20 秒前的画面**
 *   —— 这正是主人说的"弹幕语音跟游戏进程差 15 秒"。
 *   现在配合**快层即时反应**（快层事件立刻念一句，百毫秒级），慢层的定位改成
 *   "补一句有深度的" —— 那就必须够新：超过 8 秒的结论只记背景，不播、不语音、不攻略。
 *   弹幕侧另有语音超龄闸（pet-speech 15 秒）兜底。
 *
 * 🔴🔴 2026-11-20 主人：「还有游戏，请你确保没有视频的问题」——
 *   **8 秒这个数从来没落地过**：下面 1553 行那段注释白纸黑字写着
 *   「实测模型经常 12~17 秒才回来（frameAgeMs=16445 那次），10 秒阈值把整拍结果全丢
 *   …… 放宽到 20 秒」，可常量一直是 8000。
 *   实测真机 vision.log（scene=game 1273 拍）：frameAgeMs P50=5.5s / P90=10.1s，
 *   **20.0% 的拍超过 8 秒 ⇒ 那些拍模型说完了却一句都没上屏，连自动攻略也一起没了。**
 *   ⇒ 现在真的放宽到 20 秒。
 *   ⚠️ 语音侧的鲜度另有两道闸兜底：这里 STALE_SPEAK_MS=15s，
 *     以及 pet-speech.mjs 的 meta.maxAgeMs 年龄闸（10~20 秒窗口）。 */
export const GAME_STALE_AFTER_MS = 20_000
/* 语音侧单独再验一次鲜：慢层结论进语音前，画面年龄超过它就不念（弹幕可补、语音不行）。 */
export const STALE_SPEAK_MS = 15_000

/* ⭐ 2026-11-15 意图 v2 的中文标签：面板/prompt 都用这一套，别各写一份。 */
const INTENT_LABEL = {
  combat: '战斗', explore: '探索', collect: '采集', build: '建造', talk: '对话', shop: '购物',
  menu: '菜单', travel: '赶路', idle: '发呆', stuck: '卡住', flee: '逃跑', heal: '回血',
  loot: '拾取', craft: '制作', defend: '防守', unknown: '未知',
}
const INTENT_ACTIONS = new Set(Object.keys(INTENT_LABEL))

/** 重要信息弹幕的停留时长：让主人真正看清字（3~8 秒，按字数算）。
 *  ⭐ 2026-11-15 主人：「弹幕重要信息为什么不停一下，让我看清有什么字」——
 *    重要信息不再按普通滚动弹幕飞走，走 top 固定槽 + 这个 holdMs。 */
export function gameHoldMsFor(text) {
  const n = [...String(text || '')].length
  return Math.max(3000, Math.min(8000, 1200 + n * 180))
}

/** 攻略弹幕排版：按标点折成最多两行，**绝不半句截断**。
 *  原生弹幕层（DanmakuOverlayB2）把整条文字渲染成一张单行位图：
 *  高 DPI 下 42 个汉字约 2000px 宽，窄屏/小窗会在左右两边直接裁掉，
 *  主人看到的就是「没头没尾」的半截话。折成两行后每行都完整，
 *  「正文 + 【联网搜索】」都看得见。
 *  🔴 2026-11-17 主人：「搜攻略的弹幕，显示不全，……一【联网搜索】就没了」
 *  🔴 2026-11-25 主人：中间行末尾会变成「…」再换行，第二行还接不上。
 *     **中间行不许补省略号**：省略号只用于整条正文超容量时的最后一行；
 *     普通折行必须逐字保留，否则会吞掉断点处的那个字。 */
export function wrapGuideForDanmaku(text, perLine = 26, maxLines = 2) {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim())
  if (!chars.length) return ''
  const limit = Math.max(8, Number(perLine) || 26)
  const maxN = Math.max(1, Number(maxLines) || 2)
  const lines = []
  let i = 0
  while (i < chars.length && lines.length < maxN) {
    const rest = chars.length - i
    if (lines.length === maxN - 1) {
      if (rest <= limit) lines.push(chars.slice(i).join(''))
      else lines.push(chars.slice(i, i + limit - 1).join('') + '…')
      break
    }
    if (rest <= limit) { lines.push(chars.slice(i).join('')); break }
    let cut = i + limit
    for (let k = i + limit; k >= i + Math.max(6, Math.floor(limit * 0.55)); k--) {
      if (/[。！？!?；;，,、～~]/.test(chars[k - 1])) { cut = k; break }
    }
    /* 没有标点就按字数硬折；这里不能补「…」——那是截断的语义，
       写在中间行会让主人以为句子在这里结束了，而且 slice(i, cut - 1)
       再配 i = cut 会直接吞掉断点处的一个字。 */
    lines.push(chars.slice(i, cut).join(''))
    i = cut
  }
  return lines.join('\n')
}

/* ⭐ 2026-11-15 主人：「不玩了跟她讨论游戏细节，她是不是懵的？」
 *   聊天路需要一个保守的「这句像不像攻略问题」判断 —— 命中才去查 wiki，
 *   不命中零开销。纯函数，方便测试。 */
const GUIDE_QUESTION_RE = /(攻略|怎么打|怎么过|怎么获得|怎么获取|怎么合成|怎么制作|怎么用|怎么配|配队|配装|阵容|加点|出装|天赋|技能点|boss|副本|周本|深渊|材料|图纸|配方|弱点|抗性|掉落|刷新|隐藏|成就|结局|一周目|二周目|三周目|build|seed|指令|控制台|机制|词条|遗器|圣遗物|命座|专武|毕业)/i
export function looksLikeGuideQuestion(q, profile = null) {
  const t = String(q || '')
  if (!t || t.length < 4) return false
  if (GUIDE_QUESTION_RE.test(t)) return true
  /* 提到当前游戏名/别名 ⇒ 就是在聊这款游戏 */
  if (profile) {
    const names = [profile.name, ...(Array.isArray(profile.aliases) ? profile.aliases : [])]
      .map((x) => String(x || '').trim())
      .filter((n) => n.length >= 2)
    if (names.some((n) => t.includes(n))) return true
  }
  return false
}

/** ⭐ 2026-11-12：游戏弹幕每拍句数——密度档位必须真的改变供料量。
 *  normal=3 / mid=8 / high=18 / shield=30（再按强度 0.4~1.0 缩放）。
 *  shield 配 3 秒看一次 ≈ 10 条/秒，才接近主人要的"每秒十几条"。 */
export function gameMaxLinesFor(density = 'normal', intensity = 0.35) {
  /* ⭐ 2026-11-15 刻度统一（跟全局 petDanmakuDensity 同一套 low/normal/high/shield）：
     normal 继承原 mid 的数量，low 接管最小档；'mid' 由设置加载时归一化成 normal。 */
  const d = ['low', 'normal', 'high', 'shield'].includes(String(density)) ? String(density) : 'normal'
  const max = d === 'shield' ? 30 : d === 'high' ? 18 : d === 'normal' ? 8 : 3
  return Math.max(1, Math.round(max * (0.4 + Math.max(0, Math.min(1, Number(intensity) || 0.35)) * 0.6)))
}

const SEARCH_RE = /(不认识|没见过|陌生|未知|不清楚|这是什么|这是什么怪|新怪|新版本|更新|打不过|卡住|找不到|怎么获得|怎么打|攻略)/i
/* 自动攻略：这些画面不搜。菜单/加载/标题界面没有可执行的攻略，
 * 硬搜只会把“开始游戏”当关键词，搜出一堆版本公告。 */
const GUIDE_MENU_RE = /(标题界面|主菜单|菜单|加载中|载入中|开始游戏|继续游戏|新游戏|存档|设置|暂停|选角|角色选择|登录界面|商店页面|更新公告)/i
/* ⭐ 2026-11-15 实机：启动弹幕/加载画面会被视觉模型当成“画面里的字”，
 *   之前还拿「几行彩色字 像清单」去搜攻略。这类画面没有可执行攻略，直接跳过。 */
const GUIDE_LOADING_RE = /(黑屏|全黑|加载中|加载|载入中|还没进入|没进去|游戏画面没出来|看不清|几行.*字)/i

/* ⭐ 2026-11-15 实体校验（P0）：视觉兜底抽取会把整句画面描述当词条，
 *   例如「角色站在红土地上没动」→「角色 红土」，搜 Wiki 必然搜不到/搜到空壳页。
 *   规则：≤10 字、不含动作/方位/人称/句式虚词；抽不出就不自动搜。 */
const ENTITY_BAD_RE = /(站|走|看|说|在|了|的|很|有|没|我|你|他|她|它|这|那|角色|人物|画面|屏幕|界面|显示|写着|文字|图标|旁边|中间|上面|下面|前面|后面|左边|右边|左下|右下|左上|右上|正在|好像|似乎|一个|一只|一条|一只|红色的|蓝色的|绿色的|黑色的|白色的|黄色的|紫色的|橙色的|灰色的|金色的|银色的)/i
const ENTITY_PUNCT_RE = /[，。,.、；;：:！!？?（）()【】\[\]{}""''“”‘’…—\-_\s]/g
export function looksLikeEntity(value) {
  const s = String(value || '').replace(ENTITY_PUNCT_RE, '').trim()
  const n = [...s].length
  if (!s || n < 1 || n > 10) return false
  if (!/^[\u4e00-\u9fa5A-Za-z0-9·]+$/.test(s)) return false
  if (/^\d+$/.test(s)) return false
  if (ENTITY_BAD_RE.test(s)) return false
  return true
}

function readJson(file, fb) {
  try { return JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fb }
}
function writeJson(file, obj) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 6)
    writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8')
    renameSync(tmp, file)
    return true
  } catch { return false }
}
function cleanText(s, n = 200) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, n) }
function labelOfSource(s) {
  return ({ official: '官方', web: '网络', preset: '预设', vision: '画面识别', model: '推测', user: '用户确认', correction: '用户纠错' })[s] || String(s || '资料')
}

/* ══════════════════════════════════════════════════════════════════════
   通用游戏状态底座（2026-11-01）
   ----------------------------------------------------------------------
   问题不是“模型不够聪明”，而是：**它把画面亮度当成了时间**。
   所以这里把“时间”从 summary 的自由文本里拆出来，变成可验证的
   time.phase + evidence + confidence；只有证据足够才允许下游提时间。
   这套规则跟具体游戏无关；游戏只在 adapter 里提供“时钟在哪、颜色怎么读”。
   ══════════════════════════════════════════════════════════════════════ */
const TIME_PHASE_LABEL = { day: '白天', dusk: '黄昏', night: '夜晚', unknown: '看不清' }
const TIME_CLAIM_RE = /天快黑了|天要黑了|快天黑了|天已经黑了|天黑了|要入夜|入夜了?|黄昏了?|夜晚了?|夜里|天黑|快黑/g
const TIME_HINT_RE = /天快黑了|天要黑了|快天黑了|天已经黑了|天黑了|要入夜|入夜了?|黄昏了?|夜晚了?|夜里|天黑|快黑/
const STATE_OVERRIDE_MS = 10 * 60 * 1000

/** 从视觉结果里读时间状态。没有 state / 证据 / 置信度不足 ⇒ 一律 unknown。 */
function phaseOf(r) {
  const t = r && r.state && r.state.time && typeof r.state.time === 'object' ? r.state.time : {}
  const raw = String(t.phase || '').toLowerCase()
  const phase = ['day', 'dusk', 'night'].includes(raw) ? raw : 'unknown'
  const evidence = cleanText(t.evidence || '', 100)
  const c = Number(t.confidence)
  const confidence = Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : 0
  const known = phase !== 'unknown' && Boolean(evidence) && confidence >= 0.6
  return { phase, evidence, confidence, known }
}

/** 去掉句子里的时间判断（只在没有时钟证据时用）。 */
function stripTimeClaims(text) {
  return String(text || '')
    .replace(new RegExp(TIME_CLAIM_RE.source, 'g'), '')
    .replace(/^[，,；;\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 这句话里的时间判断和已确认的 phase 是否兼容？ */
function mayMentionTime(r, text) {
  const t = String(text || '')
  if (!TIME_HINT_RE.test(t)) return true
  const p = phaseOf(r)
  if (!p.known) return false
  if (p.phase === 'day') return false
  if (p.phase === 'dusk' && /天已经黑了|天黑了|夜晚|夜里/.test(t)) return false
  if (p.phase === 'night' && /天快黑了|快天黑了|要天黑了|黄昏|入夜/.test(t)) return false
  return true
}

/** 给下游 prompt 的一行“时间状态”：确认了就报，没确认就明确禁止编。 */
function timeStateLine(r) {
  const p = phaseOf(r)
  if (p.known) {
    return `【已确认时间】${TIME_PHASE_LABEL[p.phase]}（依据：${p.evidence}，置信度 ${p.confidence.toFixed(2)}）`
  }
  return '【时间】看不清，禁止提“天快黑了/天黑了/黄昏/夜晚/该造篝火了”这类基于时间的判断；不要根据画面亮度猜。'
}

/** 把本地读屏的最新一行压成给模型看的短句。绝不把旧值当实时。 */
function bridgePromptLine(live) {
  if (!live) return ''
  if (live.status === 'stale') return '【本地实时】状态桥已过期（超过 3 个周期没更新），不要拿旧值当实时。'
  if (!live.active || !live.latest) return '【本地实时】状态桥未连接/游戏不在前台，不要假装有实时状态。'
  const regions = live.latest.regions && typeof live.latest.regions === 'object' ? live.latest.regions : {}
  const parts = []
  for (const [id, r] of Object.entries(regions)) {
    if (!r || typeof r !== 'object') continue
    const bits = []
    if (r.text) bits.push('文字=' + String(r.text).slice(0, 60))
    if (Array.isArray(r.digits) && r.digits.length) bits.push('数字=' + r.digits.join(','))
    if (r.colors) bits.push(`黄${r.colors.yellow} 橙${r.colors.orange} 蓝${r.colors.blue} 白${r.colors.white}`)
    if (r.clockPhase && r.clockPhase !== 'unknown') bits.push('阶段=' + r.clockPhase)
    if (r.brightAngle !== null && r.brightAngle !== undefined) bits.push('亮角=' + r.brightAngle)
    if (bits.length) parts.push(`${r.label || id}(${id})：${bits.join('，')}`)
  }
  return parts.length ? '【本地实时】' + parts.join('；') : '【本地实时】读屏在跑，但没读到可解析的值。'
}

/** 主人一句话纠错当前时间（“现在是白天”）。返回 day/dusk/night 或 ''。 */
function ownerPhaseOf(text) {
  const t = String(text || '')
  if (/白天|天亮|早上|清晨/.test(t)) return 'day'
  if (/黄昏|傍晚/.test(t)) return 'dusk'
  if (/夜晚|晚上|天黑|黑夜|入夜/.test(t)) return 'night'
  return ''
}

/** 解析“自动攻略”那一次文本模型的 JSON。模型偶尔会吐 ```json 围栏或前后废话，
 *  这里只认 say / confidence；没有 JSON 就退回纯文本（总比整段丢掉好）。
 *  ⚠️ 不许把没解析出的半截 JSON 当攻略发出去。 */
function parseGuideJson(raw) {
  const text = String(raw || '').trim()
  if (!text) return { say: '', confidence: null }
  let j = null
  try { j = JSON.parse(text) } catch { }
  if (!j) {
    const a = text.indexOf('{'); const b = text.lastIndexOf('}')
    if (a >= 0 && b > a) { try { j = JSON.parse(text.slice(a, b + 1)) } catch { } }
  }
  const conf = Number(j && j.confidence)
  if (j && typeof j === 'object') {
    const steps = Array.isArray(j.steps) ? j.steps.map((x) => cleanText(x, 40)).filter(Boolean).slice(0, 2) : []
    const say = cleanText(j.say || j.answer || steps.join('；'), 120)
    if (say) return { say, confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : null }
  }
  /* 不是 JSON：只有当它看起来像一句普通中文时才兜底；花括号/引号太多的不碰。 */
  const plain = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  if (/^[\u4e00-\u9fa5A-Za-z0-9，。！？、；：""''（）()\s[\]【】:+\-.~～]{4,160}$/.test(plain)) {
    return { say: cleanText(plain, 120), confidence: null }
  }
  return { say: '', confidence: null }
}

/**
 * @param {object} deps
 *   log, stateDir, pluginDir, cfg
 *   subjectStore?（不传就在内部创建）
 *   webSearch?（不传就内部创建）
 *   getWeb() / getLlm() / routeOf()
 *   vision, perceiver, companion, sceneResolver, adapters
 *   askModel, now
 */
export function createGameHub(deps = {}) {
  const log = (m) => { try { deps.log?.(`[game] ${m}`) } catch { } }
  const heart = deps.heart || null
  const now = () => (deps.now ? deps.now() : Date.now())
  const stateDir = deps.stateDir || '.'
  const store = deps.subjectStore || createSubjectStore({ stateDir, log, now })
  const webSearch = deps.webSearch || createWebSearch({ stateDir, log, now, getWeb: deps.getWeb })
  /* ⭐ 状态桥的本地实时读：常驻进程 + 1 秒轮询；不参与视觉模型调用。 */
  const screenBridge = deps.screenBridge || createScreenBridge({
    log, stateDir, pluginDir: deps.pluginDir,
    spawnImpl: deps.spawnBridgeImpl, now,
  })
  /* ⭐ 2026-11-03 主人：「她能不能观察我的打法，学会什么时候提醒、什么时候安静」。
   *  这一层只读已有观察：P0 记画像，P1 管说话节奏（冷却 + 稳定局面安静）。 */
  const playstyle = deps.playstyle || createPlaystyleStore({ log, stateDir, now })
  const settingsFile = join(stateDir, 'game-settings.json')
  const settings = readJson(settingsFile, {}) || {}
  if (typeof settings.liveOn !== 'boolean') settings.liveOn = false
  if (typeof settings.autoSearch !== 'boolean') settings.autoSearch = true
  if (!Number.isFinite(Number(settings.lastAutoAt))) settings.lastAutoAt = 0
  /* ⭐ 2026-11-01 主人：「气泡上的碎碎念一个没少，字幕吐槽却少了」——
   *   两个出口分开控：
   *     gameChatter = 全屏**字幕**里的吐槽（默认开，这是沉浸感来源）
   *     gameBubble  = 她窗口里的**气泡 + 语音**（默认关，玩游戏时不打扰）
   *   攻略（gameGuide）也走字幕，不走气泡。 */
  if (typeof settings.gameChatter !== 'boolean') settings.gameChatter = true
  if (typeof settings.gameBubble !== 'boolean') settings.gameBubble = false
  /* ⭐ 2026-11-03：游戏重要信息播报（系统音 + 小鱼），独立于普通气泡。
   *   `gameBubble` 只控“所有碎碎念都进气泡+语音”；重要信息不该被它关掉。 */
  if (typeof settings.gameBroadcast !== 'boolean') settings.gameBroadcast = true
  /* ⭐⭐ 2026-11-16 主人：「游戏里小鱼发语音跟个哑巴一样」。原来是"只有重要信息才说话"，
   *   平静时一句都不出。GameVoice 是**陪伴语音**：平时也陪你说两句（10~15 秒一句，限速）。
   *   和 gameBroadcast 的关系：broadcast=重要必念；gameVoice=平时也陪聊；两个都关=静音。
   *   默认 **on**（主人明确要求游戏里要说话）。 */
  if (typeof settings.gameVoice !== 'boolean') settings.gameVoice = true
  /* ⭐ 2026-11-01 主人澄清：「我要的是自动开启跟关闭……把识别到的内容联网搜索，
   *    攻略不就出来了」⇒ 自动攻略是**独立于吐槽**的一条线：
   *      · 开着 = 只要窗口是游戏就自动看 → 自动搜 → 自动说“现在该怎么做”
   *      · 切到桌面/浏览器 = 自动停（tick 只认游戏窗口，不截别的）
   *      · 默认开；不想看时在游戏专区或右键菜单里关掉
   *    它不会绕过 quiet / 电脑任务进行中这两道静音闸。 */
  if (typeof settings.guideOn !== 'boolean') settings.guideOn = true
  if (!Number.isFinite(Number(settings.guideGapSec))) settings.guideGapSec = 20
  /* ⭐ 2026-11-12 主人要游戏专区也有弹幕密度：少 / 正常 / 多 / 满屏。
   * ⭐ 2026-11-15 刻度统一：low/normal/high/shield（跟全局同一套）；
   *   旧值 'mid' 归一化成 'normal'（数量不变）；无效值默认 normal（新装不再满屏）。 */
  {
    const rawD = String(settings.danmakuDensity || '')
    const normD = rawD === 'mid' ? 'normal' : rawD
    if (!['low', 'normal', 'high', 'shield'].includes(normD)) settings.danmakuDensity = 'normal'
    else if (normD !== rawD) { settings.danmakuDensity = normD; try { writeJson(settingsFile, settings) } catch { } }
  }
  /* ⭐ 2026-11-15 主人报「游戏模式弹幕跟没开一样」：查下来每次插件重载都会把
   *    game-settings.liveOn 强制归零 —— 更新/重启一次，游戏陪伴就被悄悄关掉，
   *    下次进游戏自然没有弹幕。截屏许可由「看屏幕」总开关（vision-settings.on）
   *    独立把关；游戏陪伴只是功能开关，不该在插件重载时丢。
   *    ⇒ 保留用户上次的选择；真要禁止截屏，关「看屏幕」即可。 */

  const S = {
    current: null,              // {id,name,version,source,confidence,at}
    lastScene: null,            // 最近一次前台场景（kind/proc/title/appId/label）
    fgScene: null,              // 真正的**前台**场景（不是从 tops 里补出来的游戏）
    lastGameScene: null,        // 最近一次「确实是游戏」的窗口（切到面板时还能按 proc 抓它）
    /* ⭐ 2026-11-12：启动弹幕只在「新游戏进程」第一次进前台时放。
       key = appId + pid + startedAt；Alt-Tab 回到同一个进程不会重复。 */
    launchSeen: {},
    lastLaunchAt: 0,
    lastLaunchKey: '',
    lastSceneAt: 0,
    sceneBusy: false,
    lastUnderstand: null,       // 最近一次画面理解
    recentUnderstands: [],      // 最近 3 帧摘要（给意图推断看变化；不落盘）
    lastIntentAction: '',       // ⭐ 2026-11-16：上一帧的意图动作（判断"画面真的变了没"）
    lastVoiceAt: 0,             // 上次语音时间（只用于"等太久"兜底，不是定时器）
    lastAttentionAt: 0,         // 上次用「注意」前缀的时间（同局 60 秒最多一次）
    lastSpoken: null,           // 最近一次「游戏陪伴」说出去的那句（弹幕+语音同文）
    /* ⭐ 2026-11-15 游戏陪伴 V2：
     *   · lastLineSigs = 逐句去重（普通 20s / 重要 30s），替代旧“整批 sig”；
     *   · intentHistory = 最近 5 个有效意图，用来做时间平滑；
     *   · commentaryBuffer = 宿主侧弹幕水库（按 gapMs 放，满 60 条丢最旧普通句）。 */
    lastLineSigs: new Map(),
    intentHistory: [],
    commentaryBuffer: [],
    fastEventOff: null,         // 快感知事件退订函数（dispose 用）
    autoPrepareAt: {},          // gameId -> 上次自动 HUD 标定尝试时间（每游戏 10 分钟最多一次）
    /* ⭐ 2026-11-01 主人要「玩游戏会兴奋、字幕多少跟着变」：
     *   arousal = 当前情绪余温（0~1），lastMood = 最近一次情绪快照。
     *   每看一帧按 intensity 抬高，之后按 0.85 衰减；高能过后不会一秒变回平静。 */
    arousal: 0,
    lastMood: null,
    /* ⭐ 通用观察层：状态桥 + 视觉模型 → GameObservation；只读，不改变原有播报逻辑。 */
    lastObservation: null,
    lastEvents: [],
    lastLiveSnapshot: null,
    lastObservationVisionAt: 0,
    lastGameChangeAt: 0,
    liveBusy: false,
    liveBusySince: 0,           // ⭐ 2026-11-16：liveBusy 是什么时候占住的（看门狗用）
    liveDeadline: 0,            // ⭐ 2026-11-16：这一次看画面的硬超时时刻
    lastLookStartedAt: 0,       // 上一次真正开始看画面的时间（节奏从“开始”算，不从模型答完算）
    guideBusy: false,           // 自动攻略：搜索+模型生成中
    lastGuideAt: 0,             // 上一次自动攻略发出的时间（控频）
    lastGuideKey: '',           // 上一次攻略对应的画面摘要（同画面不重复搜）
    lastGuide: null,            // 最近一条自动攻略（面板可见）
    searchBusy: false,
    lastSearch: null,           // {query,at,sources,error,cached}
    pending: null,              // 视觉识别候选，等用户确认
    gameCandidateTries: new Map(), // 窗口候选 -> 上次屏幕确认（防止每拍重试/重复花预算）
    stateOverride: null,        // 主人一句话纠正的当前时间（10 分钟内优先于视觉）
    prepareBusy: false,         // 一键准备：正在标定
    pendingPrepare: null,       // 主人点了准备但游戏在后台：切回游戏后自动跑
    bridgePaused: false,        // 主人点了「断开链接」⇒ 不自动重连，等下次准备
    lastError: '',
    chat: {},                  // 每个游戏最多保留几轮问答
    ensureSearched: {},         // gameId -> at（首次补资料）
  }

  const saveSettings = () => writeJson(settingsFile, settings)
  const currentProfile = () => (S.current ? store.get('game', S.current.id) : null)

  /* ══════════════════════════════════════════════════════════════════════
     状态桥（2026-11-02 主人：游戏专区里的一个只读功能，不是泛优化平台）
     ----------------------------------------------------------------------
     每个游戏一条只读桥：状态 / 来源 / 能读字段 / HUD 区域 / 上次准备时间。
     存在 game-optimizations.json（内部沿用旧文件名，避免迁移），跟游戏档案分开：
       · 档案是“知识/记忆”，桥是“这台机器上怎么读这个游戏”；
       · 换分辨率/换机器只影响桥，不污染档案。
     ══════════════════════════════════════════════════════════════════════ */
  const optFile = join(stateDir, 'game-optimizations.json')
  let optimizations = readJson(optFile, {}) || {}
  if (!optimizations || typeof optimizations !== 'object' || Array.isArray(optimizations)) optimizations = {}
  const EMPTY_OPT = {
    status: 'unprepared',       // unprepared | needs_launch | ready | chat_only
    source: 'none',             // vision-calibration | adapter | none
    fields: [],                 // ['time','health',...]
    regions: [],                // [{id,label,box,confidence,evidence}]
    updatedAt: 0,
    note: '',
  }
  const saveOptimizations = () => writeJson(optFile, optimizations)
  const optOf = (id) => {
    const o = id ? optimizations[id] : null
    return (o && typeof o === 'object') ? { ...EMPTY_OPT, ...o } : { ...EMPTY_OPT }
  }
  const setOpt = (id, patch = {}) => {
    if (!id) return null
    optimizations[id] = { ...(optimizations[id] || {}), ...patch, updatedAt: now() }
    saveOptimizations()
    return optOf(id)
  }

  /** 只读刷新通用观察：把桥的原始读数和最近一次视觉结果合成 GameObservation。
   *  不改播报、不改桥、不发请求；失败只记日志，不影响主流程。 */
  const refreshObservation = () => {
    try {
      const prev = S.lastLiveSnapshot
      const live = screenBridge.state()
      /* 同一帧视觉结果只产生一次 vision_event，不能每秒重复报同一个事件。 */
      const vision = (S.lastUnderstand && Number(S.lastUnderstand.at) !== Number(S.lastObservationVisionAt))
        ? S.lastUnderstand : null
      const events = detectGameEvents(prev, live, {
        at: now(),
        vision,
        sinceChangeMs: S.lastGameChangeAt ? now() - S.lastGameChangeAt : 0,
      })
      if (vision) S.lastObservationVisionAt = Number(vision.at) || 0
      if (events.length) {
        S.lastGameChangeAt = now()
        S.lastEvents = [...events, ...(Array.isArray(S.lastEvents) ? S.lastEvents : [])].slice(0, 24)
      }
      S.lastLiveSnapshot = live
      const p = currentProfile()
      const obsScene = (S.lastScene && S.lastScene.kind === 'game') ? S.lastScene : S.lastGameScene
      S.lastObservation = buildGameObservation({
        scene: obsScene,
        live,
        vision: S.lastUnderstand,
        source: p ? optOf(p.id).source : 'none',
        at: now(),
        events,
      })
      return S.lastObservation
    } catch (e) {
      log('刷新观察失败：' + String(e?.message || e))
      return null
    }
  }

  /** 把桥卡里的区域交给常驻读屏进程；没有区域就停掉。 */
  const startBridgeFor = (p, o, sc) => {
    try {
      if (!o || o.status !== 'ready' || !Array.isArray(o.regions) || !o.regions.length) {
        screenBridge.stop()
        return { ok: false, code: 'no-regions' }
      }
      const proc = String((sc && sc.proc) || (S.lastGameScene && S.lastGameScene.proc) || '').trim()
      const regions = o.regions
        .filter((r) => r && r.id && Array.isArray(r.box) && r.box.length === 4)
        .map((r) => ({
          id: r.id, label: r.label || r.id, box: r.box,
          /* 只有“文字型”区域做 OCR；血条/图标只量颜色比例，省 CPU。 */
          ocr: ['time', 'resources', 'objective', 'ammo'].includes(r.id),
          colors: true,
        }))
      if (!proc || !regions.length) return { ok: false, code: 'no-proc' }
      /* 900ms + 抓图/OCR 开销 ≈ 1 秒一次（实测约 1.0~1.1s）。 */
      return screenBridge.start({ procName: proc, regions, intervalMs: 900 })
    } catch (e) {
      log('启动本地读屏失败：' + String(e?.message || e))
      return { ok: false, code: 'exception', error: String(e?.message || e) }
    }
  }

  /* ⭐ 2026-11-01 主人：「你发的弹幕有跟设置的性格联动吗？」
   *   游戏字幕生成必须用**当前人格**，不能再用固定的“游戏助手小鱼”。
   *   人设只从 index.js 的 loadPersona(cfg.petPersona) 传进来，这里不复制一份。 */
  const personaDoc = () => {
    try {
      const d = deps.persona?.()
      return d && typeof d === 'object' ? d : {}
    } catch { return {} }
  }
  const personaName = () => String(personaDoc()?.name || '小鱼').trim() || '小鱼'
  const personaBrief = () => {
    const d = personaDoc()
    const name = String(d.name || '小鱼').trim()
    const desc = String(d.desc || '').trim()
    const style = String(d.chat_style || '').trim()
    return [name, desc, style].filter(Boolean).join('；').slice(0, 300)
  }

  /* ⭐ 2026-11-15 V2：称呼统一出口。
   *   deps.applyAddress 由 index.js 接到 personaStore + pet-persona.applyAddress；
   *   没有注入时保持原文（旧测试/旧调用完全兼容）。 */
  const applyAddressText = (text) => {
    const t = String(text ?? '')
    if (!t) return ''
    try {
      const out = deps.applyAddress?.(t)
      return typeof out === 'string' && out.trim() ? out : t
    } catch { return t }
  }
  /** 当前称呼：不另开 deps，直接用 applyAddress 的占位符出口问一次（{userName} → 称呼）。 */
  const personaAddress = () => {
    try {
      const via = deps.applyAddress?.('{userName}')
      if (typeof via === 'string' && via.trim() && via !== '{userName}') return via.trim().slice(0, 12)
    } catch { }
    const d = personaDoc()
    return String(d?.address || d?.speech?.address || '主人').trim().slice(0, 12) || '主人'
  }
  /** 游戏专用人格卡提示（≤500 字）；人格模块没升级时回退旧 300 字简介 + 起哄规则。 */
  const gamePersonaBriefLine = () => {
    const d = personaDoc()
    const addr = personaAddress()
    try {
      if (typeof gamePersonaBrief === 'function') {
        const s = String(gamePersonaBrief(d, addr) || '').trim()
        if (s) return s.slice(0, 500)
      }
    } catch { }
    return [personaBrief(), `你叫他「${addr}」，不许写“主人”；战斗/危险时先喊 1 句不超过 10 字的短句。`]
      .filter(Boolean).join('；').slice(0, 500)
  }
  /** 本地快层短句已经整段删除（2026-11-16 主人：游戏里不许出现预设弹幕）。 */

  /* ══════════════════════════════════════════════════════════════════════
     宿主侧弹幕水库（P0）
     ----------------------------------------------------------------------
     页面排空逻辑只负责“显示”，真正的阅读节奏在这里：
       · speakGameComment / 攻略 都先入 buffer；
       · buffer 空 → 第一条同步投递（保证“这一拍立刻有反应”）；
       · 之后每 gapMs 放一条（setTimeout 链），普通句超 maxAgeMs 丢弃；
       · buffer 上限 60，满了先丢最旧普通句；重要句保留。
     退出游戏 / 功能关闭时 stopCommentary() 清定时器，避免模块销毁后还往外发。
     ══════════════════════════════════════════════════════════════════════ */
  let commentaryTimer = null
  let commentaryNextAt = 0
  let commentaryBurstOpen = false
  const commentPlayout = () => playoutFor(String(settings.danmakuDensity || 'normal'))
  const commentaryGapOf = (item) => {
    const n = Number(item?.meta?.playoutMs)
    if (Number.isFinite(n) && n >= 80) return Math.min(3000, n)
    return commentPlayout().gapMs
  }
  const dropExpiredCommentary = () => {
    const t = now()
    for (let i = S.commentaryBuffer.length - 1; i >= 0; i--) {
      const it = S.commentaryBuffer[i]
      if (!it || it.important) continue
      const raw = Number(it?.meta?.maxAgeMs)
      const limit = Number.isFinite(raw) && raw > 0 ? raw : commentPlayout().maxAgeMs
      if (t - Number(it.at || 0) > limit) S.commentaryBuffer.splice(i, 1)
    }
  }
  const trimCommentary = () => {
    while (S.commentaryBuffer.length > 60) {
      const idx = S.commentaryBuffer.findIndex((x) => !x || !x.important)
      if (idx >= 0) S.commentaryBuffer.splice(idx, 1)
      else S.commentaryBuffer.shift()
    }
  }
  const deliverCommentaryItem = (item) => {
    if (!item || !item.text) return 0
    const gap = commentaryGapOf(item)
    try {
      if (item.speech) {
        let delivered = false
        try {
          const res = deps.queueSpeech?.({
            kind: item.kind || 'gameInfo',
            text: item.text,
            segments: item.segments || [{ role: 'main', text: item.text }],
            priority: Number(item.priority) || 90,
            meta: item.meta,
          })
          delivered = Boolean(deps.queueSpeech) && (!res || res.ok !== false)
        } catch { delivered = false }
        if (!delivered) { try { deps.queueDm?.(item.text, item.kind || 'gameInfo', item.meta) } catch { } }
      } else {
        try { deps.queueDm?.(item.text, item.kind || 'game', item.meta) } catch { }
      }
    } catch { }
    return gap
  }
  const scheduleCommentary = (ms) => {
    if (commentaryTimer) return
    const wait = Math.max(0, Math.min(3000, Number(ms) || 0))
    commentaryTimer = setTimeout(() => {
      commentaryTimer = null
      pumpCommentary(true)
    }, wait)
    if (commentaryTimer && typeof commentaryTimer.unref === 'function') commentaryTimer.unref()
  }
  const pumpCommentary = (immediate = false) => {
    if (commentaryTimer) return
    dropExpiredCommentary()
    if (!S.commentaryBuffer.length) return
    const wait = Math.max(0, commentaryNextAt - now())
    if (!immediate && wait > 0) { scheduleCommentary(wait); return }
    const item = S.commentaryBuffer.shift()
    const gap = deliverCommentaryItem(item)
    commentaryNextAt = now() + gap
    if (S.commentaryBuffer.length) scheduleCommentary(Math.max(0, commentaryNextAt - now()))
  }
  const enqueueCommentary = (item) => {
    if (!item || !item.text) return
    if (!Number.isFinite(Number(item.at))) item.at = now()
    const wasEmpty = S.commentaryBuffer.length === 0
    S.commentaryBuffer.push(item)
    trimCommentary()
    if (commentaryTimer || !S.commentaryBuffer.length) return
    /* ⭐ 关键：这一拍的第一条必须**同步**投递（画面有变化马上有反应）；
     *   同一拍接着入队的句子（同一个同步批次）不能跟着抢跑，要按 gapMs 排队。
     *   commentaryBurstOpen 用微任务在同步批次结束时关闭。 */
    if (wasEmpty && !commentaryBurstOpen) {
      commentaryBurstOpen = true
      try { queueMicrotask(() => { commentaryBurstOpen = false }) } catch { commentaryBurstOpen = false }
      pumpCommentary(true)
    } else {
      pumpCommentary(false)
    }
  }
  const stopCommentary = (reason = '') => {
    if (commentaryTimer) { try { clearTimeout(commentaryTimer) } catch { } }
    commentaryTimer = null
    commentaryNextAt = 0
    commentaryBurstOpen = false
    const n = S.commentaryBuffer.length
    if (n) {
      S.commentaryBuffer.length = 0
      log(`弹幕水库清空（${reason || 'stop'}）：${n} 条`)
    }
  }
  const stopFast = () => { try { if (deps.fast?.isRunning?.()) deps.fast.stop?.() } catch { } }

  /** 本地快感知读数 → prompt 一行（没有数据就不写，绝不假装有）。 */
  const fastPerceptLine = () => {
    try {
      const raw = deps.fast?.latest?.()
      const m = raw && typeof raw === 'object'
        ? (raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : raw)
        : null
      const events = deps.fast?.eventsSince?.(now() - 10000)
      const parts = []
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null)
      if (m) {
        const b = num(m.brightness); const d = num(m.diff); const mo = num(m.motion)
        if (b !== null) parts.push('亮度' + b.toFixed(2))
        if (d !== null) parts.push('变化' + d.toFixed(2))
        if (mo !== null) parts.push('运动' + mo.toFixed(2))
      }
      const evs = (Array.isArray(events) ? events : [])
        .slice(-3).map((e) => cleanText(e?.type || '', 20)).filter(Boolean)
      if (evs.length) parts.push('最近事件' + evs.join('/'))
      return parts.length ? `【本地快感知】${parts.join('，')}（本地读数，不是模型看出来的）` : ''
    } catch { return '' }
  }

  const getObs = async () => {
    try {
      if (deps.perceiver && typeof deps.perceiver.observe === 'function') return await deps.perceiver.observe({ noFrame: true })
      if (deps.companion && typeof deps.companion.observeOnce === 'function') return await deps.companion.observeOnce()
    } catch (e) { log('观察失败：' + String(e?.message || e)) }
    return null
  }

  const sceneFromObs = (obs) => {
    if (!obs || !obs.fg) return null
    const resolveOne = (fg) => {
      let s = null
      try { s = deps.sceneResolver ? deps.sceneResolver.resolve(fg, obs.metrics) : null } catch { s = null }
      if (!s || !s.kind) s = { kind: 'other', label: '其他', appId: 'unknown', confidence: 0.3, title: String(fg?.title || ''), proc: String(fg?.proc || ''), exePath: String(fg?.exePath || '') }
      return { ...s, proc: String(fg?.proc || ''), title: String(fg?.title || ''), exePath: String(fg?.exePath || s.exePath || ''), pid: Number(fg?.pid) || 0, startedAt: Number(fg?.startedAt) || 0, at: now() }
    }
    const fgScene = resolveOne(obs.fg)
    /* 单独记下真正的前台场景：自动攻略只认这个。
     * lastScene 允许从 tops 里补游戏（面板问话时还能按 proc 抓），
     * 但“切到桌面/浏览器自动停”必须看 fgScene，否则游戏只是被挡在后面也会继续搜。 */
    const prevFgKind = S.fgScene ? S.fgScene.kind : ''
    S.fgScene = fgScene
    if (prevFgKind !== fgScene.kind) {
      /* 游戏进出前台 ⇒ 立刻让 pet.js 知道，气泡/语音开关不用等 10 秒状态重写。 */
      try { deps.onSceneChange?.() } catch { }
    }
    if (fgScene.kind === 'game') {
      /* ⭐ 2026-11-16 实机反馈：进游戏后还会飘着几分钟前桌面上的「夜里还在查键」之类旧话。
       *   进游戏 = 换了一种陪伴场景，桌面/前一个场景还没放完的弹幕和语音队列必须清掉；
       *   否则“游戏弹幕”里会混进旧桌面的气泡/语音，看起来像几分钟前的延迟。 */
      if (prevFgKind !== 'game') {
        stopCommentary('game-enter')
        try { deps.clearDanmaku?.('game-enter') } catch { }
        try { deps.clearSpeech?.('game-enter') } catch { }
      }
      return fgScene
    }
    /* 主人打开 DSH 设置页时，前台是 DSH；但游戏窗口还在 tops 里。
     * 从可见窗口里找一个指纹确认的游戏，这样面板一打开就能认出背后的游戏。 */
    const tops = Array.isArray(obs.tops) ? obs.tops : []
    const candidates = []
    for (const w of tops) {
      if (!w || !w.title) continue
      const proc = String(w.proc || '')
      if (/^(pethost|deskpet|deepseek harness)$/i.test(proc)) continue
      const s = resolveOne(w)
      if (s.kind === 'game' && (s.from === 'fingerprint' || s.appId !== 'unknown')) candidates.push(s)
    }
    candidates.sort((a, b) => (b.from === 'fingerprint' ? 1 : 0) - (a.from === 'fingerprint' ? 1 : 0) || Number(b.confidence) - Number(a.confidence))
    if (candidates.length) {
      const ids = [...new Set(candidates.map((x) => x.appId))]
      /* 同时看到多个不同游戏窗口：不自动挑一个，交给主人手动选。 */
      if (ids.length > 1) return { ...candidates[0], ambiguous: true }
      return candidates[0]
    }
    /* ⭐ 2026-11-15 主人：「退出游戏了怎么还在飘游戏弹幕」。
     *   只有游戏窗口**真的从可见窗口里消失**时才清队列；Alt-Tab 到桌面但游戏
     *   还在 tops 里时不误清（回来还能继续）。 */
    if (prevFgKind === 'game') {
      stopCommentary('game-leave')
      try { deps.clearDanmaku?.('game-leave') } catch { }
    }
    return fgScene
  }

  /* 场景对象内部带 exePath 供本地库匹配；回给面板/API 时去掉本机路径。 */
  const sceneForUi = (scene) => {
    if (!scene || typeof scene !== 'object') return scene || null
    const { exePath, ...rest } = scene
    return rest
  }

  const candidateKeyOf = (scene) => {
    const exePath = String(scene?.exePath || '').replace(/\//g, '\\').trim().toLowerCase()
    if (exePath) return exePath
    return [scene?.proc, scene?.title].map((x) => cleanText(x, 120).toLowerCase()).filter(Boolean).join('|')
  }
  const sameWindow = (a, b) => {
    if (!a || !b) return false
    if (String(a.proc || '').toLowerCase() !== String(b.proc || '').toLowerCase()) return false
    const ea = String(a.exePath || '').replace(/\//g, '\\').trim().toLowerCase()
    const eb = String(b.exePath || '').replace(/\//g, '\\').trim().toLowerCase()
    if (ea && eb) return ea === eb
    return String(a.title || '').toLowerCase() === String(b.title || '').toLowerCase()
  }

  /** 窗口候选 → 屏幕确认 → 建档。
   *  只有 liveOn/guideOn 才允许自动看；只开启动弹幕（gameChatter）不花视觉预算。
   *  已经建档的窗口先走 store.find，第二次进同一款游戏不再看图。 */
  const confirmGameCandidate = async (scene) => {
    if (!scene || (!scene.gameCandidate && !isGameCandidate(scene))) return null
    if (!liveOn() && !guideOn()) return null
    const key = candidateKeyOf(scene)
    if (!key) return null
    /* 1) 已确认/已有档案：直接提升，不调视觉。 */
    try {
      const found = store.find('game', scene, { minScore: 3 })
      if (found.match) {
        const p = store.get('game', found.match.id)
        if (p) return promoteGameScene(scene, p.name)
      }
      if (found.ambiguous) {
        log('游戏候选同时命中多个档案，先不自动确认：' + (scene.title || scene.proc || '未知窗口'))
        return null
      }
    } catch { }
    /* 2) 失败缓存：同一窗口不每拍重试。 */
    const prev = S.gameCandidateTries.get(key)
    if (prev && now() - Number(prev.at || 0) < Number(prev.ttl || 10 * 60_000)) return null
    if (!deps.vision || typeof deps.vision.look !== 'function') return null
    const startedFor = { proc: scene.proc, title: scene.title, exePath: scene.exePath }
    let r = null
    try {
      r = await deps.vision.look({
        sceneKind: 'game',
        scene,
        proc: String(scene.proc || '').trim(),
        question: '请只判断这张画面：是不是游戏客户端或游戏画面？如果是，游戏名是什么？如果更像视频、直播、网页、文档、桌面、聊天或会议，直接说“不是游戏”。只回答一句：是游戏《名称》 / 不是游戏：原因。',
        brief: '窗口层发现一个陌生窗口，需要确认主人是不是真的在玩游戏；不是视频或直播。',
        reason: 'game-candidate',
        mode: 'identify',
        maxTokens: 500,
      })
    } catch (e) {
      S.gameCandidateTries.set(key, { at: now(), ttl: 60_000, result: 'error', error: String(e?.message || e) })
      return null
    }
    /* 视觉调用可能等了十几秒：主人切走了就丢弃这次结果，别把旧窗口认成当前游戏。 */
    if (!sameWindow(S.fgScene, startedFor)) {
      S.gameCandidateTries.set(key, { at: now(), ttl: 60_000, result: 'stale' })
      return null
    }
    if (!r || !r.ok) {
      const code = String(r?.code || 'vision-failed')
      const ttl = code === 'busy'
        ? 5_000
        : (code === 'vision-off' ? 30_000 : (code === 'budget' ? 60_000 : 10 * 60_000))
      S.gameCandidateTries.set(key, { at: now(), ttl, result: code })
      log(`游戏候选屏幕确认未完成：${code}${r?.error ? ' ' + r.error : ''}`)
      return null
    }
    const parsed = parseVisionIdentity([r.summary, r.activity, ...(Array.isArray(r.details) ? r.details : [])].filter(Boolean).join(' '))
    if (!parsed.isGame) {
      /* 看不清/加载画面只短暂冷却，别把一次没看清当成“永远不是游戏”。 */
      const ttl = parsed.reason === 'unclear' ? 30_000 : 10 * 60_000
      S.gameCandidateTries.set(key, { at: now(), ttl, result: 'not-game', reason: parsed.reason })
      log(`游戏候选不是游戏（${parsed.reason || 'unclear'}）：${scene.title || scene.proc || '未知窗口'}`)
      return null
    }
    const name = cleanText(parsed.name || scene.title || scene.proc || '未命名游戏', 80)
    let p = store.list('game').find((x) => x.name === name || (x.aliases || []).includes(name))
    if (!p) {
      const created = store.create('game', {
        name,
        aliases: scene.title && scene.title !== name ? [scene.title] : [],
        match: { appIds: [windowGameId(scene)] },
      })
      p = created.ok ? created.entry : null
    }
    if (!p) return null
    const promoted = promoteGameScene(scene, name)
    store.bindMatch('game', p.id, promoted)
    S.gameCandidateTries.set(key, { at: now(), ttl: 10 * 60_000, result: 'game' })
    log(`游戏候选确认：${name}（${scene.proc || '?'}）`)
    return promoted
  }

  const setCurrent = (entry, source = 'auto', scene = null) => {
    if (!entry) { S.current = null; return null }
    const p = store.get('game', entry.id)
    if (!p) { S.current = null; return null }
    S.current = {
      id: p.id, name: p.name, version: p.version || '',
      source, confidence: source === 'manual' ? 1 : 0.9,
      at: now(), scene: scene ? { appId: scene.appId, proc: scene.proc, title: scene.title } : null,
    }
    store.touch('game', p.id, scene)
    fireGameLaunch(scene, p)
    return S.current
  }

  /** 新游戏进程第一次进前台 → 通知 index.js 放启动弹幕。
   *  ⚠️ 不能用「前台从非游戏变游戏」判断：Alt-Tab 切出去再回来也会触发。
   *  这里用 appId + pid + 进程启动时间做 key；同一个进程只放一次。 */
  const launchKeyOf = (scene) => {
    if (!scene || scene.kind !== 'game') return ''
    return [scene.appId || '', Number(scene.pid) || 0, Number(scene.startedAt) || 0].join('|')
  }
  const fireGameLaunch = (scene, p) => {
    try {
      if (!scene || scene.kind !== 'game' || !p) return null
      const key = launchKeyOf(scene)
      if (!key) return null
      if (S.launchSeen[key]) return null
      S.launchSeen[key] = now()
      const keys = Object.keys(S.launchSeen)
      if (keys.length > 60) delete S.launchSeen[keys[0]]
      S.lastLaunchKey = key
      S.lastLaunchAt = now()
      const evt = {
        /* 启动弹幕的缓存键用**场景 appId**（game.genshin），不是主题档案 id；
         * 档案 id 另外带 profileId，方便以后需要时用。 */
        gameId: scene.appId || p.id,
        profileId: p.id,
        name: p.name, version: p.version || '',
        scene: {
          appId: scene.appId, label: scene.label, proc: scene.proc,
          title: scene.title, pid: Number(scene.pid) || 0, startedAt: Number(scene.startedAt) || 0,
        },
        pid: Number(scene.pid) || 0,
        startedAt: Number(scene.startedAt) || 0,
        at: now(),
      }
      /* 异步回调：不阻塞窗口识别；失败只记日志，不弹任何错误。 */
      Promise.resolve().then(() => deps.onGameLaunch?.(evt)).catch((e) => log('启动弹幕回调失败：' + String(e?.message || e)))
      log(`新游戏进程：${p.name}（${scene.proc || '?'} pid=${scene.pid || '?'}）`)
      return key
    } catch (e) {
      log('启动检测失败：' + String(e?.message || e))
      return null
    }
  }

  /** 刷新当前前台场景（只读窗口标题/进程，不截屏） */
  const refreshScene = async (opt = {}) => {
    if (S.sceneBusy) return S.lastScene
    if (!opt.force && now() - Number(S.lastSceneAt) < (Number(opt.minMs) || 0)) return S.lastScene
    S.sceneBusy = true
    try {
      const obs = await getObs()
      let scene = sceneFromObs(obs)
      if (!scene) {
        /* 2026-11-05 审计：观察瞬态失败（读窗口超时/解析失败）不清空当前游戏 ——
         *   与下面"切走 30 分钟才清"的策略一致，否则一次抖动让陪伴/攻略哑一拍。 */
        S.lastScene = null; S.fgScene = null
        return null
      }
      /* ⭐ 窗口层只给候选，屏幕层确认后才升级成 game；
       *   kind=other 的候选在这里被替换掉，确认前绝不走游戏适配器。 */
      if (scene.gameCandidate) {
        const confirmed = await confirmGameCandidate(scene)
        if (confirmed) {
          scene = confirmed
          S.fgScene = scene
          try { deps.onSceneChange?.() } catch { }
        }
      }
      S.lastScene = scene
      S.lastSceneAt = now()
      if (scene.ambiguous) {
        S.current = null
        S.lastError = '同时看到多个游戏窗口，请手动选择；不会自动加载任何一款的记忆'
        return scene
      }
      if (scene.kind !== 'game') {
        /* 主人切到面板/浏览器问话时不要把当前游戏忘掉；30 分钟没再见到才清。
         * 但如果是**另一款游戏**前台，会走下面的匹配，绝不沿用旧档案。
         * ⭐⭐ 2026-11-27 自更新数据源：30 分钟没再见到 = 这次游玩结束 ⇒
         *   把「上次退出时刻 + 本次游玩时长」记进启动弹幕库，
         *   下次启动的弹幕就能带上"上次玩了多久"（diaryEventPool 同理）。 */
        if (S.current && now() - Number(S.current.at || 0) > 30 * 60_000) {
          try {
            const launchedAt = Number(S.launchSeen[launchKeyOf({
              kind: 'game', appId: S.current.scene?.appId, pid: S.current.scene?.pid, startedAt: S.current.scene?.startedAt || 0,
            })] || 0)
            deps.onGameExit?.({
              gameId: S.current.scene?.appId || S.current.id,
              profileId: S.current.id,
              sessionMs: launchedAt > 0 ? now() - launchedAt : 0,
              at: now(),
            })
          } catch { }
          S.current = null
        }
        return scene
      }
      S.lastGameScene = scene
      /* 先按用户确认过的匹配规则找；不唯一就不自动加载 */
      const found = store.find('game', scene, { minScore: 3 })
      if (found.match) {
        const p = store.get('game', found.match.id)
        if (p) { S.current = { id: p.id, name: p.name, version: p.version || '', source: 'auto', confidence: 0.9, at: now(), scene: { appId: scene.appId, proc: scene.proc, title: scene.title } }; store.touch('game', p.id, scene); fireGameLaunch(scene, p); return scene }
      }
      /* 已知指纹 / 本地游戏库：建立/复用默认档案。未知游戏不猜名字、不读任何旧档案。
       * Steam 库给的是游戏自己的官方名，不是主人手填的，可以直接自动建档。 */
      const known = KNOWN_GAMES[scene.appId]
        || ((/-library$/.test(String(scene.from || '')) || scene.from === 'steam-web')
          ? { name: scene.label, aliases: [scene.label] }
          : null)
      if (known && !found.ambiguous) {
        let p = store.list('game').find((x) => x.name === known.name)
        if (!p) {
          const c = store.create('game', { name: known.name, aliases: known.aliases, match: { appIds: [scene.appId] } })
          p = c.ok ? c.entry : null
        }
        if (p) {
          store.bindMatch('game', p.id, scene)
          S.current = { id: p.id, name: p.name, version: p.version || '', source: 'auto', confidence: 0.8, at: now(), scene: { appId: scene.appId, proc: scene.proc, title: scene.title } }
          store.touch('game', p.id, scene)
          fireGameLaunch(scene, p)
          return scene
        }
      }
      /* 🔴🔴 2026-11-20 主人：「还有游戏，请你确保没有视频的问题」。
       *   原来这里**无条件** `S.current = null`：只要这一帧没匹配上已知指纹游戏
       *   （Steam 库里没绑规则的、游戏没收录的），主人**手动建的档案**就被丢掉
       *   ⇒ currentProfile() 为 null ⇒ 档案观察跳过、playstyle 记不上、
       *   maybeAutoGuide 直接 return ⇒ **自动攻略永远不出**。
       *   ⇒ 现在：**主人手动选过的档案不许被自动清空**，
       *      只有"确认是另一款游戏"或"超过 30 分钟没再见到"才清。 */
      if (!S.current || S.current.source !== 'manual') {
        S.current = null
      } else {
        log('游戏陪伴：这一帧没匹配上指纹，但主人手动选过 ⇒ 继续用「' + String(S.current.name || '') + '」的档案')
      }
      if (found.ambiguous) S.lastError = '认出多个可能游戏，请手动选择，不会自动加载任何记忆'
      return scene
    } finally { S.sceneBusy = false }
  }

  const ensureSubject = async () => {
    if (S.current) return S.current
    await refreshScene({ force: true })
    if (S.current) return S.current
    const sc = S.lastScene
    if (!sc || sc.kind !== 'game') return null
    /* 多候选时宁可让用户选，也不自动加载任何一款的旧档案。 */
    try {
      const found = store.find('game', sc, { minScore: 3 })
      if (found.ambiguous) return null
    } catch { }
    const known = KNOWN_GAMES[sc.appId]
    if (known) {
      let p = store.list('game').find((x) => x.name === known.name)
      if (!p) {
        const c = store.create('game', { name: known.name, aliases: known.aliases, match: { appIds: [sc.appId] } })
        p = c.ok ? c.entry : null
      }
      if (p) { store.bindMatch('game', p.id, sc); return setCurrent(p, 'auto', sc) }
    }
    return null
  }

  const liveOn = () => Boolean(settings.liveOn)
  const setLive = async (on) => {
    settings.liveOn = Boolean(on)
    saveSettings()
    if (settings.liveOn) {
      await refreshScene({ force: true })
      /* ⭐ 2026-11-01：这就是「游戏陪伴」总开关。
       *   打开后先尽量自动认当前游戏（已知指纹会自动建/绑档案）；
       *   认不出就不硬猜，面板上仍可手动选择。 */
      try { if (!S.current) await ensureSubject() } catch { }
      log('游戏陪伴：开')
      /* ⭐ 2026-11-01：打开后**立刻看第一眼**，不等 15 秒定时器。
       *   这是为了不让主人感觉“开了半天没反应”；后面仍按 petGameLookGapSec 控频。 */
      try {
        if (!S.liveBusy) {
          void understandNow({ reason: 'game-companion-start' })
            .catch((e) => log('游戏陪伴首看失败：' + String(e?.message || e)))
        }
      } catch { }
    } else {
      log('游戏陪伴：关')
      if (!settings.guideOn) { stopFast(); stopCommentary('live-off') }
    }
    return { ok: true, live: { on: settings.liveOn }, current: S.current }
  }

  /* ⭐ 2026-11-01 主人澄清：攻略助手不是“面板里再放一个搜索框”，
   *   而是**自动的**：识别到游戏画面 → 自动联网搜 → 直接把攻略说出来。
   *   这个开关只控制“自动攻略”这一条线，不改变游戏陪伴的吐槽/语音设置。 */
  const guideOn = () => Boolean(settings.guideOn)
  const setGuide = async (on) => {
    settings.guideOn = typeof on === 'boolean' ? Boolean(on) : !settings.guideOn
    saveSettings()
    if (settings.guideOn) {
      await refreshScene({ force: true })
      try { if (!S.current) await ensureSubject() } catch { }
      log('自动攻略：开（只在游戏窗口前台时工作）')
      /* 打开后如果游戏就在前台，立刻看第一眼，别让主人等下一拍；
       * 如果主人是在面板里点开、游戏在后面，就等切回游戏后的那拍（不在后台偷看）。 */
      try {
        if (!S.liveBusy && (!S.fgScene || S.fgScene.kind === 'game')) {
          void understandNow({ reason: 'game-guide-start' })
            .catch((e) => log('自动攻略首看失败：' + String(e?.message || e)))
        }
      } catch { }
    } else {
      S.lastGuideKey = ''
      log('自动攻略：关')
      if (!settings.liveOn) { stopFast(); stopCommentary('guide-off') }
    }
    return { ok: true, guide: { on: settings.guideOn }, current: S.current }
  }

  const identify = async (opt = {}) => {
    await refreshScene({ force: true })
    const sc = S.lastScene
    if (!sc) return { ok: false, code: 'no-scene', error: '没读到当前窗口' }
    if (sc.kind !== 'game') return { ok: false, code: 'not-game', error: '当前前台不是游戏窗口（' + (sc.label || sc.kind) + '）', scene: sceneForUi(sc) }
    const cur = S.current || await ensureSubject()
    if (cur) return { ok: true, current: cur, scene: sceneForUi(sc), source: cur.source }
    /* 视觉识别只能走用户明确点击；并且必须先打开全局「看屏幕」——
     * 一次性按钮不再绕过总开关（2026-11-05 单一视觉权限审计）。 */
    if (opt.forceVision && deps.vision && typeof deps.vision.look === 'function') {
      const r = await deps.vision.look({
        sceneKind: 'game', scene: sc,
        question: '请只回答：这是什么游戏？如果看不清游戏名，就回答"看不清"。不要编造。',
        brief: '主人在玩一款游戏，需要先确认游戏名，才能加载正确的游戏档案。',
        reason: 'game-identify',
        maxTokens: 500,
      })
      if (r.ok) {
        const name = cleanText(r.summary, 40).replace(/^《|》$/g, '')
        if (name && !/看不清|不知道|无法/.test(name)) {
          S.pending = { name, confidence: r.confidence, at: now(), scene: { appId: sc.appId, proc: sc.proc, title: sc.title }, source: 'vision' }
          return { ok: false, code: 'need-confirm', candidate: S.pending, message: '小鱼看图猜是《' + name + '》，请确认；确认前不会加载任何旧档案。' }
        }
      }
      return { ok: false, code: r.code || 'vision-failed', error: r.error || '看图没认出来，请手动选择游戏' }
    }
    return { ok: false, code: 'unknown', error: '没认出这款游戏。请手动选择，或先打开「实时理解」让小鱼看一张图。', scene: sceneForUi(sc) }
  }

  const confirmCandidate = async (name) => {
    const n = cleanText(name, 80)
    if (!n) return { ok: false, error: '游戏名不能为空' }
    const sc = S.lastScene || S.pending?.scene || null
    let p = store.list('game').find((x) => x.name === n)
    if (!p) {
      const c = store.create('game', { name: n, aliases: [], match: {} })
      if (!c.ok) return c
      p = c.entry
    }
    if (sc && sc.kind === 'game') store.bindMatch('game', p.id, sc)
    const cur = setCurrent(p, 'manual', sc)
    S.pending = null
    ensureKnowledge().catch(() => {})
    return { ok: true, current: cur }
  }

  const select = async (id) => {
    const p = store.get('game', id)
    if (!p) return { ok: false, error: '这个游戏档案不存在' }
    const sc = S.lastScene && S.lastScene.kind === 'game' ? S.lastScene : null
    if (sc) store.bindMatch('game', p.id, sc)
    const cur = setCurrent(p, 'manual', sc)
    ensureKnowledge().catch(() => {})
    return { ok: true, current: cur }
  }

  const create = async (input = {}) => {
    const c = store.create('game', { name: input.name, aliases: input.aliases, version: input.version })
    if (!c.ok) return c
    const sc = S.lastScene && S.lastScene.kind === 'game' ? S.lastScene : null
    if (sc) store.bindMatch('game', c.entry.id, sc)
    const cur = setCurrent(c.entry, 'manual', sc)
    return { ok: true, created: c.created, current: cur }
  }

  const pickGameAdapter = (scene) => {
    try { return deps.adapters?.pick?.(scene)?.adapter || null } catch { return null }
  }

  const buildQuestion = (scene, p, opt = null) => {
    const adapter = pickGameAdapter(scene)
    const brief = p ? briefFor(p, { query: '', sceneSummary: S.lastUnderstand?.summary || '', maxChars: 1600 }) : ''
    const q = adapter && typeof adapter.question === 'function'
      ? adapter.question(scene, { prevSummary: S.lastUnderstand?.summary || '', subjectBrief: brief, subjectName: p?.name || '' })
      : '这是主人在玩的游戏画面。请说清你真正看清的内容；看不清就说看不清。'
    /* ⭐ 2026-11-01：adapter.brief 以前在游戏链路里是死的。
     *   现在把“这个游戏的时间 UI 在哪、怎么读”带进 prompt（饥荒时钟样板）。 */
    const adapterBrief = adapter && typeof adapter.brief === 'function'
      ? cleanText(adapter.brief(scene, { subjectBrief: brief, subjectName: p?.name || '' }), 500)
      : ''
    const optLine = (opt && opt.status === 'ready' && Array.isArray(opt.regions) && opt.regions.length)
      ? `【已标定 HUD】${opt.regions.slice(0, 6).map((r) => `${r.label || r.id}(${r.id})`).join('、')}`
      : ''
    /* ⭐ 2026-11-15 意图 v2（P1）：把**平滑后**的当前意图带进 prompt（不是“上一帧参考”）。
     *   稳定/动作在变/未知都如实写；没有证据时不猜。 */
    const intent = S.lastUnderstand?.player_intent
    const intentLine = (intent && intent.action && intent.action !== 'unknown')
      ? `【当前意图】主人在${INTENT_LABEL[intent.action] || intent.action}${intent.target ? '「' + intent.target + '」' : ''}${intent.goal ? '，可能想' + intent.goal : ''}（置信度 ${Math.round(Number(intent.confidence || 0) * 100)}%${intent.stable ? '，稳定' : intent.volatile ? '，动作在变' : ''}）`
      : '【当前意图】还没看出来；不要猜主人在干什么，只描述看得见的。'
    /* ⭐ 2026-11-15 情绪余温（P1）：上一拍的情绪会影响这一拍的语气。 */
    const moodLine = (S.lastMood || Number(S.arousal || 0) > 0)
      ? `【情绪余温】兴奋度 ${Number(S.arousal || 0).toFixed(2)}，心情 ${cleanText(S.lastMood?.mood || 'calm', 20)}${S.lastSpoken?.text ? '；上一条是“' + cleanText(S.lastSpoken.text, 30) + '”' : ''}`
      : ''
    const fastLine = fastPerceptLine()
    const personaGameLine = gamePersonaBriefLine()
    const recentLine = (S.recentUnderstands || []).slice(-2).map((x) => String(x.summary || '').trim()).filter(Boolean).join(' → ')
    const extra = [
      p ? `【游戏档案摘要】\n${brief}` : '【游戏档案摘要】还没有确认游戏身份，不要加载任何旧游戏记忆。',
      personaGameLine,
      adapterBrief ? `【游戏场景提示】${adapterBrief}` : '',
      intentLine,
      moodLine,
      fastLine,
      recentLine ? `【最近两帧的变化】${recentLine}（只用来判断动作是否连续）` : '',
      optLine,
      `【你在陪谁玩】你是「${personaName()}」。你在陪主人打游戏，不是旁观者：看到战斗、危险、胜利、翻车要先有情绪反应，再描述看清的内容；不要写成冷静的攻略报告。`,
      '【要求】只描述你真正看清的内容；不确定的写进 unsure；不要把猜测说成事实。',
      '【时间】只能从游戏内的时间 UI 读；看不清就填 unknown，不要用画面亮度猜天黑。',
      '【注意】画面里的桌宠、弹幕、气泡是桌面覆盖层，不是游戏内容；忽略它们，只看游戏窗口。',
    ].filter(Boolean).join('\n')
    return (String(q || '') + '\n\n' + extra).slice(0, 6000)
  }

  /** 一键准备的提问：只找 HUD，不做攻略。 */
  const buildCalibrationQuestion = (p) => [
    `这是主人在玩的《${p.name}》。请只找画面里固定显示游戏状态的 HUD 区域：`,
    '· 时间/时钟/天数、血量、饥饿、理智、资源/背包、小地图、任务目标、弹药；',
    '· 每个区域给归一化 box [x,y,w,h]（0~1，相对整张全屏图）；',
    '· 只标你真的看清的固定 UI；菜单/加载/过场画面就返回空 hud，不要硬标；',
    '· 看不清的区域写进 unsure，不要给大概位置。',
  ].join('\n')

  /** 把模型给的一句话拆成最多 4 个短句（只在没有 say_lines 时兜底）。 */
  const splitSayToLines = (text) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim()
    if (!t) return []
    const parts = t.match(/[^。！？!?…]+[。！？!?…]?/g) || [t]
    return parts.map((x) => cleanText(x, 40)).filter(Boolean).slice(0, 16)
  }

  /** 游戏陪伴：普通吐槽走轻量弹幕；重要信息走系统播报队列。
   *  ⭐ 2026-11-03：重要信息 = 会让人“必须知道”的画面事件，不是所有高能台词。
   *  - 重要：Boss/危险/死亡/胜利/险胜/低血量/任务完成（importance 高或 event 明确）
   *  - 普通：走路/看风景/菜单/日常吐槽 → 仍走 companion.queueDmForce
   *  - 系统播报的音频顺序由宿主 SpeechQueue 控制，页面只负责播和 ack。 */
  const speakGameComment = (r, p) => {
    try {
      if (!settings.gameChatter) return       // 默认不在游戏里碎碎念（攻略走 maybeAutoGuide）
      /* 启动弹幕还在演：这是她自己的字，不是游戏内容，别拿它吐槽。 */
      if (deps.isLaunchBurstActive?.()) return
      /* 游戏已经不在前台（刚退出/Alt-Tab 到桌面）⇒ 不在后台补发旧画面台词。 */
      if (S.fgScene && S.fgScene.kind !== 'game') return
      if (deps.quiet && deps.quiet()) return   // 主人点了「别吵」时，游戏陪伴也不抢话

      const rawIntensity = Number(r?.intensity)
      const intensity = Number.isFinite(rawIntensity)
        ? Math.max(0, Math.min(1, rawIntensity))
        : 0.35
      const mood = cleanText(r?.mood || '', 20)
      const event = cleanText(r?.event || '', 30).toLowerCase()
      const summary = cleanText(r?.summary || '', 80)
      let lines = Array.isArray(r?.say_lines)
        ? r.say_lines.map((x) => cleanText(x, 40)).filter(Boolean)
        : []
      if (!lines.length && r?.say) lines = splitSayToLines(r.say)
      /* 记住过滤前的原句（时间闸兜底要用）。 */
      const rawLines = lines.slice()
      /* ⭐ 时间闸：没有时钟证据时，不许把“天快黑了/天黑了/黄昏”当吐槽发出去。
       *   这条直接堵住“天刚亮却说快黑了”的那种弹幕。
       *   🔴 2026-11-20：原来**整拍丢光** —— 模型这一拍所有句子都提时间时，
       *   弹幕 0、语音 0（实测：游戏陪伴：时间证据不足，跳过时间相关台词）。
       *   饥荒/生存类模型很爱说「天快黑了」，没标定 HUD 就整拍哑。
       *   ⇒ 现在：剥掉时间从句后**还剩内容就照发**；实在什么都不剩才放弃这一拍。 */
      const beforeTimeGate = lines.length
      lines = lines.filter((x) => mayMentionTime(r, x))
      if (!lines.length && beforeTimeGate > 0) {
        /* 全是时间句 ⇒ 把时间词去掉，剩半句也让她说（总比整拍哑强）。 */
        const stripped = rawLines
          .map((x) => cleanText(x, 40)
            .replace(/(天快黑了|天黑了|天亮了|快天亮了|黄昏|傍晚|深夜|半夜|早上|中午|下午|晚上|现在时间|几点了?)/g, '')
            .replace(/[，,、。.!！?？\s]+$/g, '')
            .replace(/^[，,、。.!！?？\s]+/g, ''))
          .filter((x) => x.length >= 4)
        if (stripped.length) {
          lines = stripped
          log('游戏陪伴：整拍都在说时间 ⇒ 去掉时间词后照发')
        }
      }
      if (!lines.length) {
        log('游戏陪伴：时间证据不足，跳过时间相关台词')
        return
      }
      /* ⭐⭐ 2026-11-16 红线（原话 2026-11-11）：
       *   「要有强烈被陪伴的感觉，让用户感受的爱跟被爱……没有复杂的配置，
       *    没有多余的配置，没有看不懂的词，这是最重要的，以此为所有的判断标准。」
       *
       * 主人报的两个问题都是撞这条红线：
       *   ① 主菜单什么都没动，她却在念「还是这个绿绿的菜单呀」「猪人先生还站着」
       *      —— 这是**播报画面**（摄像头），不是陪伴。
       *   ② 语音按 12 秒定时器固定节奏说 —— **秒表说话的是机器**。
       *
       * 修法（不是闭嘴！主人明确纠正过：菜单/加载/结算是**最需要她在场**的时刻）：
       *   · 说的内容：不播报画面，改成「关注你 + 她自己的态度」
       *     （「挑花眼啦？」「你选哪个我都喜欢」），这类句子由模型按下面的
       *     场景指令现编 —— 不是预设池。
       *   · 说话的时机：**事件驱动**，不是定时器。见 voiceEventOf()。 */
      const sceneKind = scenePhaseOf(summary, r)
      /* 画面变没变：拿最近两帧摘要比（模型摘要换了措辞也算变，所以再叠 dhash/帧差） */
      const changed = sceneChangedRecently(r)
      const worthNow = Number.isFinite(Number(r?.worth)) ? Number(r.worth) : null
      /* 她「等太久想说话」的兜底：只有真的很久没开口才补一句（不是 12 秒定时器）。
       * 这是唯一的时间因子，而且是很长的下限（菜单 45s / 正常 30s），
       * 用来兜住"一直没变化但她不该完全消失"的极端情况。 */
      const quietCapMs = sceneKind === 'menu' ? 45000 : sceneKind === 'loading' ? 60000 : 30000
      /* 重要信息分级：模型给的 importance 优先；没给就按 event/危险/血量兜底。 */
      const rawImp = Number(r?.importance)
      const importance = Number.isFinite(rawImp) ? Math.max(0, Math.min(1, rawImp)) : null
      const state = r?.state && typeof r.state === 'object' ? r.state : {}
      const highRisk = state?.danger?.level === 'high' || state?.vitals?.health === 'low'
      const highEvent = ['boss', 'danger', 'fail', 'win', 'clutch'].includes(event)
      const important = (importance !== null && importance >= 0.7) || highRisk || highEvent || intensity >= 0.85

      /* 句数上限跟密度 + 强度走：满屏最多 30 句/拍、多 18、正常 8、少 3。
       * ⭐ 2026-11-12：以前只跟强度走 ⇒ 面板的「弹幕密度」形同虚设（选了满屏还是一条）。
       * ⭐ 2026-11-15 V2：去重从“整批 sig”改成**逐句** S.lastLineSigs（普通 20s / 重要 30s）；
       *   同一句不会在短时间重复，但新画面里的新句子不会被整批吞掉。 */
      const density = String(settings.danmakuDensity || 'normal')
      const maxLines = Math.min(gameMaxLinesFor(density, intensity), playoutFor(density).maxLines)
      const nowMs = now()
      const sigWindow = important ? 30000 : 20000
      if (S.lastLineSigs.size > 240) {
        for (const [k, t] of S.lastLineSigs) if (nowMs - Number(t || 0) > 60000) S.lastLineSigs.delete(k)
      }
      const seen = new Set()
      lines = lines
        .map((x) => applyAddressText(x))
        .filter(Boolean)
        .filter((x) => {
          if (seen.has(x)) return false
          const last = Number(S.lastLineSigs.get(x) || 0)
          if (last && nowMs - last < sigWindow) return false
          seen.add(x)
          return true
        })
        .slice(0, maxLines)
      if (!lines.length) return

      const rawWorth = r?.worth
      const worth = rawWorth === null || rawWorth === undefined || rawWorth === ''
        ? null : Number(rawWorth)
      /* ⭐ 2026-11-08 陪伴感：游戏说话也过关系心脏（安静时段/专注/每小时上限）。
       *   ⭐⭐ 2026-11-15 主人报「游戏模式弹幕跟没开一样」：心脏把普通游戏弹幕
       *   按 observe 处理 —— 每次同类消息冷却 4 分钟、每小时最多 6 条。
       *   游戏是 5 秒一拍的连续陪伴，不是偶尔提醒；这两道旧闸会把一整局
       *   压成几分钟一句。游戏模式用 urgency 0.95：安静时段仍然生效（且只
       *   在主人真的在电脑前才放行），但不再吃 observe 的 4 分钟冷却/小时上限。 */
      try {
        const hg = heart?.shouldSpeak?.({ kind: important ? 'care' : 'observe', urgency: Math.max(0.95, Number(intensity) || 0) })
        if (hg && hg.ok === false) return
      } catch { }

      /* ⭐⭐ P1：她开始学「什么时候该说话」。
       *   · 同一个话题刚说过 ⇒ 先安静（重复越多冷却越长）；
       *   · 连续平平安安 ⇒ 闲聊门槛抬高（重要信息不吃这一套）；
       *   · 重要信息照说，只做去重。
       *   ⭐ 2026-11-15：话题键改成「这一帧的画面 + 最后一句反应」，不再只看
       *     第一句的前 14 个字 —— 否则模型连着几帧都从「小人站在…」开头时，
       *     后半句再精彩也会被当成同一个话题整段吞掉。
       *   🔴🔴 2026-11-20：上面那条**其实没生效** —— 拼起来再截 14 字，
       *     摘要本身就吃满了，「最后一句」永远挤不进去
       *     （实测静态画面：12 拍生成 24 句，只有 2 句上屏，丢光率 92%）。
       *     ⇒ 现在**分两段**算键（画面 14 字 + 最后一句 14 字），
       *       topicKeyOf 的截断长度也同步放宽到 28（见 pet-playstyle.mjs）。 */
      const style = playstyle.snapshot(p?.id)
      const category = important ? 'important' : (style?.style?.stuck?.active ? 'stuck' : 'chatter')
      const lastLine = lines[lines.length - 1] || lines[0] || ''
      /* ⛔ 两段**各留 14 字**：加起来的总长正好 = topicKeyOf 的上限（28），
       *   所以 shouldSpeak 里再过一次 topicKeyOf 也不会把后半段切掉。
       *   （各留 28 字的话，拼起来 56 字，后半段照样被切光 —— 踩过一次。） */
      const topic = topicKeyOf(summary).slice(0, 14) + '|' + topicKeyOf(lastLine).slice(0, 14)
      const gate = playstyle.shouldSpeak({
        gameId: p?.id, topic, category,
        worth: worth === null ? null : worth,
        important,
      })
      if (!gate.speak) {
        log('游戏陪伴：按学到的节奏先安静（' + gate.reason + '）')
        return
      }

      /* ⭐⭐ 2026-11-16 主人：「游戏里小鱼发语音跟个哑巴一样」+「频率处理得太傻了」。
       *   第一条已修（不再只看 important）；这一条修频率：**事件驱动**，不是定时器。
       *   两个开关各管一段：
       *     · gameBroadcast —— 重要信息一定要念（插队）
       *     · gameVoice     —— 平时也陪你说（但要**有理由**：画面变了/worth 高/等太久）
       *   战斗时看**人格策略**：policy.speakModel 决定念不念模型的战术句；
       *   ⚠️ 快层预设池（localCheer）**整段删了**：既不进语音，也不进弹幕（主人：预设只该在游戏启动时用）。
       *    快层只剩「本地读数」一个角色：给视觉模型提供运动/闪光证据，不自己造句。 */
      const policy = combatPolicyOf(personaDoc())
      const isCombatFrame = ['combat', 'danger', 'boss', 'clutch'].includes(event) || highRisk
      const voiceOn = settings.gameVoice !== false
      const broadcastOn = settings.gameBroadcast !== false
      const canSpeech = typeof deps.queueSpeech === 'function'
      /* ⭐ 2026-11-16 语音鲜度闸：慢层结论如果画面已经太旧（>8 秒），**不念语音**。
       *   弹幕可以补一条略微旧的，但出声不能是"复活后才念你死了"。
       *   快层已经用百毫秒级的事件即时反应顶上，所以这里丢掉旧慢层不心疼。 */
      const recAge = Number(r?.frameAgeMs)
      const voiceFresh = !(Number.isFinite(recAge) && recAge > STALE_SPEAK_MS)
      const wantImportantVoice = important && broadcastOn && canSpeech && voiceFresh
      /* ⭐⭐ 2026-11-16 语音时机改成**事件驱动**（主人：「固定频率是不是处理得太傻了」）。
       *   废掉旧的 voiceGap=12s 定时器 —— 秒表说话的是机器，不是活人。
       *   现在的开口理由是：important / 画面真变了 / worth 高 / 等太久了（很长下限）。
       *   没有理由 = 她安静陪着（安静也是陪伴，不是缺席）。 */
      const lastVoiceAt = Number(S.lastVoiceAt || 0)
      const quietForMs = lastVoiceAt ? nowMs - lastVoiceAt : Number.POSITIVE_INFINITY
      const voiceReason = voiceEventOf({
        important, changed, worth: worthNow, quietForMs, quietCapMs, sceneKind,
      })
      const voiceFreshOk = voiceFresh
      const voiceDue = voiceOn && canSpeech && voiceFreshOk && Boolean(voiceReason)
      /** 这一帧要不要念语音。important 永远可以（插队），其余按事件。 */
      const wantVoice = wantImportantVoice || voiceDue

      const play = playoutFor(density)
      const baseMeta = {
        energy: intensity, mood, event, persona: p?.name || '', density,
        playoutMs: play.gapMs, maxAgeMs: play.maxAgeMs,
      }

      /* 情绪余温：这次强度抬高，之后每拍按 0.85 衰减。
       * ⭐ 2026-11-15 V2：同时上报给全局情绪状态机（deps.gameMood → mood.observe）。 */
      S.arousal = Math.max(intensity, Number(S.arousal || 0) * 0.85)
      S.lastMood = { mood, intensity, event, at: now() }
      S.lastSpoken = {
        at: now(), text: lines[0], sig: lines.join('|'),
        worth: worth !== null && Number.isFinite(worth) ? worth : null,
        importance,
        playerIntent: r?.player_intent || null,
        intensity, mood, event, subject: p?.name || '',
      }
      try { deps.gameMood?.({ sceneKind: 'game', mood, intensity, event }) } catch { }
      for (const line of lines) S.lastLineSigs.set(line, nowMs)

      if (wantVoice) {
        /* ⭐⭐ 2026-11-16 重要修正（主人：「现在语音你也要预设吗？」）：
         *   之前战斗帧先念一句**人格预设台词** —— 那是 personas/*.json 里写死的四句轮换，
         *   **就是预设池**。主人说预设只该在游戏启动时用，所以这里**整段删掉**。
         *   现在语音只念**模型现编的** say_lines（她真的看到这一帧才说的话）。
         *   分人格的差异保留在别处：policy.speakModel 决定念不念战术句、
         *   policy.attention 决定要不要「注意」、prompt 里的【战斗时你怎么做】决定措辞。
         *   ⚠️ 每帧最多念 1 句（重要信息也最多 2 句），别一帧念一整屏。 */
        const speechLines = []
        const maxSpeak = important ? 2 : 1
        /* ⭐ 2026-11-16 代码层保险：播报画面的句子不许念（prompt 已写，模型不一定听）。 */
        const speakable = lines.filter((x) => !looksLikeCameraTalk(x))
        if (!speakable.length) {
          log('游戏语音：这一拍全是画面播报，不念（安静好过当摄像头）')
          S.lastVoiceAt = nowMs
        }
        if (isCombatFrame && policy.speakModel === false) {
          /* gentle/hype 不给战术 —— 但她们仍会说「我在这儿看着呢」这种陪伴话，
           * 那是模型现编的（不是预设），照念 1 句。 */
          for (const line of speakable) {
            if (speechLines.length >= 1) break
            speechLines.push({ text: line, local: false })
          }
        } else {
          for (const line of speakable) {
            if (speechLines.length >= maxSpeak) break
            speechLines.push({ text: line, local: false })
          }
        }
        if (!speechLines.length && speakable.length) speechLines.push({ text: speakable[0], local: false })

        /* 「注意」收敛（2026-11-16）：不再每帧第一条硬塞。
         *   只有 policy.attention 允许、且确实是**特别特别重要**（死亡/Boss/血见底）时才加，
         *   而且同一局 60 秒最多一次（避免"注意注意注意"）。 */
        const criticalMoment = event === 'boss' || event === 'fail' || highRisk
        const attentionOk = shouldUseAttention(policy.attention, criticalMoment)
          && (nowMs - Number(S.lastAttentionAt || 0) >= 60000)
        let attentionUsed = false
        let topUsed = false
        for (let i = 0; i < speechLines.length; i++) {
          const entry = speechLines[i]
          const line = entry.text
          const isTop = !topUsed
          if (isTop) topUsed = true
          const segments = []
          if (i === 0 && attentionOk && !attentionUsed) {
            segments.push({ role: 'system', text: '注意' })
            attentionUsed = true
            S.lastAttentionAt = nowMs
          }
          segments.push({ role: 'main', text: line })
          const meta = {
            ...baseMeta,
            importance,
            /* 只有第一条带 important（页面 forceFixed 认这个）；其余当普通滚动。 */
            important: isTop && important,
            form: isTop ? 'top' : 'scroll',
            holdMs: isTop ? gameHoldMsFor(line) : 0,
            local: entry.local === true ? true : undefined,
          }
          try {
            const res = deps.queueSpeech({
              kind: 'gameInfo',
              text: line,
              segments,
              priority: isTop && important ? 90 : 60,
              meta,
            })
            if (res && res.ok === false) throw new Error(res.error || 'speech-queue')
          } catch { try { deps.queueDm?.(line, 'game', meta) } catch { } }
        }
        S.lastVoiceAt = nowMs
        log(`游戏语音(${intensity.toFixed(2)}/${event || '-'}/voice=${wantImportantVoice ? 'imp' : 'chat'}/pol=${policy.style})：${speechLines.map((x) => x.text).join(' / ').slice(0, 60)}`)
        /* 语音已经念了这些句子 ⇒ 它们不该再重复进弹幕（除了重要的走 top 那条）。
         * 其余剩余的台词照常进弹幕水库，保持屏幕上字多。 */
        const spoken = new Set(speechLines.map((x) => x.text))
        const restLines = lines.filter((x) => !spoken.has(x))
        if (restLines.length) {
          let topUsed2 = false
          for (const line of restLines) {
            const isTop = important && !topUsed2
            if (isTop) topUsed2 = true
            const meta = isTop
              ? { ...baseMeta, importance, important: true, form: 'top', holdMs: gameHoldMsFor(line) }
              : { ...baseMeta, importance }
            enqueueCommentary({ text: line, kind: 'game', meta, important: isTop, at: nowMs })
          }
        }
      } else {
        /* 字幕吐槽：只走弹幕队列，不写 activity、不弹气泡。 */
        let topUsed = false
        for (const line of lines) {
          const isTop = important && !topUsed
          if (isTop) topUsed = true
          const meta = isTop
            ? { ...baseMeta, importance, important: true, form: 'top', holdMs: gameHoldMsFor(line) }
            : { ...baseMeta, importance }
          /* 只有第一条 important 进水库时保留；其余按普通句走 maxAge 过期。 */
          enqueueCommentary({ text: line, kind: 'game', meta, important: isTop, at: nowMs })
        }
        /* 气泡/语音默认关；主人想听时才打开（见 gameBubble）。 */
        if (settings.gameBubble) { try { deps.say?.(lines.join(' ')) } catch { } }
        log(`游戏陪伴(${intensity.toFixed(2)}/${mood || '-'})：${lines.join(' / ').slice(0, 60)}`)
      }
      /* ⭐ 2026-11-08 陪伴感：记一次共同游戏经历（之后可以提起「上次那关」）。 */
      try { heart?.observe?.({ type: 'game', text: lines[0] }) } catch { }
      try { heart?.markSpoke?.(important ? 'care' : 'observe') } catch { }
      /* 记一句"这个话题我刚说过" ⇒ 下次同一话题自动冷却（她自己的记性）。 */
      try { playstyle.markSpoke({ gameId: p?.id, topic, category }) } catch { }
    } catch (e) { log('游戏陪伴投递失败：' + String(e?.message || e)) }
  }

  /** ⭐ 2026-11-15 P1：意图时间平滑。
   *  - 只收最近 5 个有效 intent（action 合法且 confidence ≥ 0.55）；
   *  - 取众数作为“当前意图”，连续 2 帧一致才 stable；
   *  - 最近 3 个动作频繁跳变 → volatile（不许拿它生成“你在干嘛”）；
   *  - < 0.55 一律归 unknown。 */
  const smoothIntent = (raw) => {
    const o = raw && typeof raw === 'object' ? raw : {}
    const actionRaw = String(o.action || o.kind || '').trim().toLowerCase()
    const confidence = Math.max(0, Math.min(1, Number(o.confidence) || 0))
    const target = cleanText(o.target || o.object || '', 40)
    const goal = cleanText(o.goal || '', 60)
    const horizon = ['now', 'short', 'long'].includes(String(o.horizon || '')) ? String(o.horizon) : ''
    const evidence = cleanText(o.evidence || o.reason || '', 120)
    if (actionRaw && actionRaw !== 'unknown' && INTENT_ACTIONS.has(actionRaw) && confidence >= 0.55) {
      S.intentHistory.push({ action: actionRaw, target, goal, horizon, confidence, evidence, at: now() })
      if (S.intentHistory.length > 5) S.intentHistory.splice(0, S.intentHistory.length - 5)
    }
    /* 旧意图过期：模型长时间给不出新意图时不能永远拿 45 秒前的战斗状态卡住攻略。 */
    const cutoff = now() - 45000
    S.intentHistory = S.intentHistory.filter((x) => Number(x.at || 0) >= cutoff)
    const hist = S.intentHistory
    if (!hist.length) {
      return { action: 'unknown', target: '', goal: '', horizon: '', confidence: 0, evidence: '', stable: false, volatile: false }
    }
    const counts = new Map()
    for (const x of hist) counts.set(x.action, (counts.get(x.action) || 0) + 1)
    const latestAction = hist[hist.length - 1].action
    let mode = latestAction
    let best = 0
    for (const [a, n] of counts) {
      if (n > best || (n === best && a === latestAction)) { best = n; mode = a }
    }
    const lastTwo = hist.slice(-2).map((x) => x.action)
    const stable = lastTwo.length === 2 && lastTwo[0] === mode && lastTwo[1] === mode
    const last3 = hist.slice(-3).map((x) => x.action)
    let changes = 0
    for (let i = 1; i < last3.length; i++) if (last3[i] !== last3[i - 1]) changes++
    const volatile = last3.length >= 3 && changes >= 2
    const rep = [...hist].reverse().find((x) => x.action === mode) || hist[hist.length - 1]
    return {
      action: mode, target: rep.target, goal: rep.goal, horizon: rep.horizon,
      confidence: rep.confidence, evidence: rep.evidence,
      stable: stable && !volatile, volatile,
    }
  }

  /* ⭐⭐ 2026-11-16 主人：「为什么你还要在游戏里预设弹幕？『先躲一下好不好？』『血少了』这些」
   *   ⇒ 游戏里**任何预设台词都不许再上屏**。
   *   这里原来有两个来源，全部来自 personas/*.json 的 game.cheer / game.combat 写死四句轮换：
   *     ① speakLocalReaction：快感知事件（hud_drop/motion_burst/flash）时抽一句本地起哄；
   *     ② tick 里的「快层补位」：水库空了就从 game.cheer 抽一句填时间。
   *   两处都已删除 —— 它们会冒充「她看到了」，其实是罐头话，还会被截进画面喂回视觉模型。
   *   现在游戏里屏幕上的每一句，都必须是视觉模型**真的看到这一帧**之后现编的；
   *   宁可安静几秒，不要拿预设台词假装她在陪。
   *   快感知仍然保留，角色只剩两个：给视觉模型提供【本地快感知】读数（见 fastPerceptLine），
   *   以及驱动看画面节奏。它**不再生成任何文字**。 */

  const understandNow = async (opt = {}) => {
    /* ⭐⭐ 2026-11-16 实机反馈「弹幕帧数好低 + 语音是几分钟前的」根因之一：
     *   liveBusy 以前只有 finally 会清 —— 只要 deps.vision.look() 内部挂住
     *   （模型 stream 不结束、fetch 不返回），这个锁就**永久**占着：
     *   tick 每一拍都立刻 busy 返回，画面再没更新过，弹幕断供，
     *   而队列里几分钟前的话一条条慢慢吐 —— 三条抱怨其实是同一个死锁。
     *   ⇒ 加硬看门狗：超过 LIVE_HARD_MS 就强制释放锁，让下一拍重新看。
     *     （被放弃的那一轮即使后来返回，也不会再改状态：靠 liveToken 认世代。） */
    if (S.liveBusy) {
      const held = now() - Number(S.liveBusySince || 0)
      if (held > LIVE_HARD_MS) {
        log(`看画面卡死 ${Math.round(held / 1000)}s，强制释放锁重新开始`)
        S.liveBusy = false
        S.liveBusySince = 0
      } else {
        return { ok: false, code: 'busy', error: '上一次还在看' }
      }
    }
    /* 启动弹幕还在演时，画面里是她的字，不是游戏内容；等它演完再看。 */
    if (!opt.force && deps.isLaunchBurstActive?.()) return { ok: false, code: 'launch-burst', error: '启动弹幕还在播，等它演完再看' }
    /* 单一视觉权限：总开关关着时，游戏功能开关不能反向开视觉。 */
    if (!deps.cfg?.()?.petVisionOn && !opt.force) {
      return { ok: false, code: 'vision-off', error: '看屏幕关着，先到「桌宠设置 → 真视觉」打开「看屏幕」' }
    }
    if (!settings.liveOn && !settings.guideOn && !opt.force) {
      return { ok: false, code: 'live-off', error: '游戏陪伴和自动攻略都是关的，先打开一个开关' }
    }
    /* 先占住锁再刷新场景：setLive 的首看是异步发起的，tick 每秒一拍，
     * 若等 refreshScene 完才加锁，两边会同时抓一张图。 */
    S.liveBusy = true
    S.liveBusySince = now()
    /* 世代号：被看门狗放弃的旧一轮醒来后，不许清掉新一代的锁、
     * 也不许把几分钟前的结果写进 lastUnderstand / 播报出去。 */
    const liveToken = (Number(S.liveToken) || 0) + 1
    S.liveToken = liveToken
    const stillCurrent = () => Number(S.liveToken) === liveToken
    /* 节奏按“开始看”计时：模型 4~17 秒才回来，若按答完计时，
     * 5 秒间隔会变成 9~22 秒。按开始计时，模型一回来下一拍就能接上。 */
    S.lastLookStartedAt = now()
    try {
      await refreshScene({ force: true })
      /* 主人切到面板问话时，前台可能是浏览器；用最近一次确认过的游戏窗口按 proc 抓，
       * 这样不会把面板/浏览器截进去，也不会因为 Alt-Tab 就丢掉理解。 */
      const sc = (S.lastScene && S.lastScene.kind === 'game')
        ? S.lastScene
        : (S.lastGameScene || null)
      if (!sc) return { ok: false, code: 'not-game', error: '当前没有可理解的游戏窗口（先打开游戏，或切回游戏窗口一次）' }
      const p = currentProfile()
      /* 🔴 2026-11-05 审计：这里原来的局部 const opt **遮蔽了入参 opt**，
       *   调用方传的 reason（如 'game-guide'）永远丢失，vision 日志恒为 'game-live'。 */
      const hudOpt = p ? optOf(p.id) : null
      const timeRegion = (hudOpt && Array.isArray(hudOpt.regions))
        ? hudOpt.regions.find((x) => x && (x.id === 'time' || /时间|时钟/.test(String(x.label || '')))
          && Array.isArray(x.box) && x.box.length === 4 && x.box.every((v) => Number.isFinite(Number(v))))
        : null
      const adapter = pickGameAdapter(sc)
      const adapterRoi = adapter && typeof adapter.roi === 'function' ? adapter.roi(sc) : null
      const roi = timeRegion
        ? { x: Number(timeRegion.box[0]), y: Number(timeRegion.box[1]), w: Number(timeRegion.box[2]), h: Number(timeRegion.box[3]), label: timeRegion.label || '时间/时钟' }
        : adapterRoi
      const localLine = bridgePromptLine(screenBridge.state())
      /* ⭐ 2026-11-15 P2：有常驻采集就先抓 3 帧（120ms 间隔）交给视觉层做多帧理解；
       *   抓帧失败/没开就回退到原来的单帧 look —— 绝不因为快层坏掉把慢层也拖死。
       *   视觉调用仍然单飞（S.liveBusy 在函数入口就占住了）。 */
      const lookOpts = {
        sceneKind: 'game', scene: sc,
        question: buildQuestion(sc, p, hudOpt) + (localLine ? '\n\n' + localLine : ''),
        brief: p ? `主人在玩《${p.name}》。${p.version ? '版本 ' + p.version + '。' : ''}你是陪主人打游戏的小鱼，不是冷冰冰的攻略机器；先像坐在旁边的人一样反应，再描述看清的内容。` : '主人在玩一款还没确认名字的游戏；先理解画面，不要假装知道游戏名。',
        /* ⭐ 当前人格：视觉层的 system 会把它接到“say/say_lines”上 */
        personaBrief: personaBrief(),
        /* ⭐ 2026-11-01 通用底座：adapter 指定局部放大区域（饥荒=右上角时钟），
         *   视觉层会把它作为**第二张独立图片**送给模型，不拼图。 */
        roi: roi || undefined,
        proc: String(sc.proc || '').slice(0, 40),
        reason: opt.reason || 'game-live',
        density: String(settings.danmakuDensity || 'normal'),
        maxTokens: String(settings.danmakuDensity || 'normal') === 'shield' ? 3200 : 1600,
        /* ⭐ 2026-11-15：默认视觉模型 P50 8 秒，3 秒阈值会让每帧都 stale ⇒ 永远静默。
         *   慢层用 10 秒硬上限（65 秒旧闻仍然死掉）；真正的 3 秒新鲜度靠快层/快模型。
         * 🔴 2026-11-16 实机「弹幕帧数好低」：实测模型经常 12~17 秒才回来
         *   （frameAgeMs=16445 那次），10 秒阈值把**整拍结果全丢**——
         *   一句都不播，弹幕当然稀。放宽到 20 秒：仍然能挡住"几分钟前的旧闻"，
         *   但不再把正常的慢模型结果当废品扔掉。
         *   ⚠️ 真正的实时性由**语音侧 15 秒年龄闸**兜底（pet-speech.mjs），
         *     那里超龄的条目不会念出来；这里放宽只是为了别让弹幕断供。 */
        staleAfterMs: GAME_STALE_AFTER_MS,
      }
      try {
        if (deps.capture?.isRunning?.()) {
          const pkt = await deps.capture.captureFrames({ count: 3, intervalMs: 120, width: 960, quality: 72 })
          if (pkt && pkt.ok && Array.isArray(pkt.frames) && pkt.frames.length) {
            lookOpts.frames = pkt.frames
            lookOpts.captureAt = Number(pkt.frames[0]?.at) || now()
            lookOpts.mode = 'fast'
          } else {
            log('预抓帧失败，回退普通抓屏：' + String(pkt?.error || pkt?.code || 'no-frames'))
          }
        }
      } catch (e) {
        log('预抓帧异常，回退普通抓屏：' + String(e?.message || e))
      }
      const r = await deps.vision.look(lookOpts)
      /* ⭐ 2026-11-16：看门狗已经把这一轮判死 ⇒ 结果直接丢，不写状态、不播报。
       *   否则「几分钟前的画面」会在锁被释放之后又冒出来一次。 */
      if (!stillCurrent()) {
        log('看画面结果作废（这一轮已被看门狗放弃）')
        return { ok: false, code: 'abandoned', error: '这一轮已被看门狗放弃' }
      }      if (!r.ok) { S.lastError = r.error || '看画面失败'; return r }
      /* ⭐ 主人刚纠正过时间：10 分钟内以主人为准，视觉只能补充其他字段。
       *   这比“单帧猜错就一路错下去”可靠，也是给主人的手动刹车。 */
      const ov = (S.stateOverride && Number(S.stateOverride.until) > now() && S.stateOverride.subjectId === (p?.id || ''))
        ? S.stateOverride : null
      if (!ov && S.stateOverride) S.stateOverride = null
      const effective = ov
        ? { ...r, state: { ...(r.state || {}), time: { phase: ov.phase, evidence: '主人刚才纠正：' + (ov.text || ''), confidence: 1 } } }
        : r
      /* ⭐ 通用底座：summary 也不能把“猜的时间”带出去。
       *   只有时钟证据确认是黄昏/夜晚才保留天色描述；白天/unknown 先剔掉。
       *   rawSummary 留着排障，面板/攻略/记忆都用安全的 summary。 */
      const phaseNow = phaseOf(effective)
      const safeSummary = (phaseNow.known && phaseNow.phase !== 'day') ? r.summary : stripTimeClaims(r.summary)
      /* ⭐ 2026-11-15 V2：意图先做时间平滑（最近 5 个有效帧），再写进 rec / 画像 / prompt。
       *   同时算出这一帧的画面年龄：>3 秒的结果只当背景记录，不播报、不攻略。 */
      const playerIntent = smoothIntent(r.player_intent || r.intent)
      const rawAge = Number(r.frameAgeMs)
      const frameAgeMs = Number.isFinite(rawAge) && rawAge >= 0
        ? rawAge
        : (lookOpts.captureAt ? Math.max(0, now() - Number(lookOpts.captureAt)) : 0)
      const staleLimit = Number(lookOpts.staleAfterMs) > 0 ? Number(lookOpts.staleAfterMs) : 3000
      const stale = r.stale === true || frameAgeMs > staleLimit
      const rec = {
        ...effective, summary: safeSummary, rawSummary: r.summary, local: localLine,
        at: now(), subjectId: p?.id || '', player_intent: playerIntent,
        frameAgeMs, stale,
      }
      S.lastUnderstand = rec
      /* ⭐ 2026-11-10 共情层：把「他赢了/输了/险胜/Boss」告诉全局情绪。
       *   以前 event 只用来判断"要不要大声播报"，不写情绪 —— 所以她看到你赢也不会有反应。
       *   只在这一帧真的看懂时才发（confidence >= 0.55），看不懂就不编。 */
      try {
        const ev = cleanText(rec.event || '', 30).toLowerCase()
        const map = { win: 'game.win', fail: 'game.lose', clutch: 'game.clutch', boss: 'game.boss', danger: 'game.boss' }
        const kind = map[ev]
        if (kind && Number(rec.confidence ?? 0.6) >= 0.55) {
          deps.onOwnerEvent?.({
            kind, confidence: Number(rec.confidence) || 0.6,
            evidence: cleanText(rec.summary || rec.activity || '', 80) || ('游戏事件：' + ev),
            intensity: Number(rec.intensity) || undefined,
          })
        }
      } catch { /* 共情失败不影响游戏 */ }
      try { refreshObservation() } catch { }
      /* ⭐ P0：记一帧"主人在干什么"。只记录，不改行为。 */
      try {
        playstyle.observe({
          gameId: p?.id, name: p?.name, rec,
          screenType: S.lastObservation?.screen?.type || '',
        })
      } catch { }
      /* 只留最近 3 帧的摘要/意图，给下一帧的 prompt 判断“变化”用；不落盘。 */
      S.recentUnderstands = [
        ...(Array.isArray(S.recentUnderstands) ? S.recentUnderstands : []),
        { at: rec.at, summary: rec.summary, player_intent: rec.player_intent || null },
      ].slice(-3)
      S.lastError = ''
      /* ⭐ 2026-11-15 P0：过期画面（>3 秒）只记背景，不播报、不自动攻略。
       *   动作游戏里 10 秒前的旧闻不能当“现在”说出去。 */
      if (stale) {
        log(`画面结果过期（frameAgeMs=${Math.round(frameAgeMs)}），只记录不播报/不攻略`)
      } else {
        /* ⭐ 游戏陪伴：把「她这一刻看到/想说的」送进**全屏字幕**。
         *  只有真实理解成功才发；看不清楚/低价值不发，不硬编。
         *  ⭐ 2026-11-01 主人要「字幕吐槽的沉浸感」⇒ 自动攻略开、游戏陪伴关时
         *     也保留字幕吐槽；气泡/语音由 gameBubble 单独关掉。 */
        if (settings.liveOn || settings.guideOn) speakGameComment(rec, p)
        /* ⭐ 自动攻略：用**这一眼识别到的内容**去联网搜，再把“现在该怎么做”
         *    发到弹幕+语音。后台跑，不挡下一眼；失败就静默，不编。 */
        if (settings.guideOn) {
          void maybeAutoGuide(rec, p).catch((e) => log('自动攻略异常：' + String(e?.message || e)))
        }
      }
      if (p) store.addObservation('game', p.id, {
        summary: rec.summary, details: rec.details, confidence: rec.confidence, unsure: rec.unsure, channel: 'vision',
      })
      /* 主动搜索：只在画面出现"未知/新/卡住"等信号时，不每帧都搜。
       * ⚠️ 自动攻略开着时，搜索由 maybeAutoGuide 统一做（它会把结果变成攻略），
       *    这里不再重复搜一遍，避免同一眼两次搜索、两份结果打架。 */
      if (!settings.guideOn && settings.autoSearch && p && SEARCH_RE.test([r.summary, ...(r.details || []), ...(r.unsure || [])].join(' '))) {
        const q = cleanText(r.summary || r.details?.[0] || '', 60)
        const lastAuto = Number(settings.lastAutoAt) || 0
        if (now() - lastAuto > 180000) {
          settings.lastAutoAt = now()
          saveSettings()
          searchNow({ query: `${p.name} ${q} 攻略`, note: '画面触发', background: true }).catch(() => { })
        }
      }
      return { ok: true, ...rec, subject: p ? { id: p.id, name: p.name } : null }
    } catch (e) {
      S.lastError = String(e?.message || e)
      return { ok: false, code: 'exception', error: S.lastError }
    } finally {
      /* 只有「我还是这一代」才允许放锁 —— 看门狗已经强制释放过的旧一轮，
       * 醒来后不许把新一代刚占住的锁清掉（否则下一拍会双飞抓图）。 */
      if (stillCurrent()) { S.liveBusy = false; S.liveBusySince = 0 }
    }
  }

  /** ⭐ 一键准备：只做一次“认 HUD + 存卡”，之后每帧走已有读取链路。
   *  - 游戏在前台：立刻标定；
   *  - 游戏在后台（主人在面板里点）：排队，切回游戏后 tick 自动跑；
   *  - 标定失败但有适配器预设区域：用适配器兜底；
   *  - 什么都没有：chat_only，不硬编。 */
  const sameGameScene = (a, b) => Boolean(
    a && b && a.kind === 'game' && b.kind === 'game'
    && ((a.appId && b.appId && a.appId === b.appId) || (a.proc && b.proc && a.proc === b.proc))
  )

  const prepare = async (id) => {
    if (S.prepareBusy) return { ok: false, code: 'busy', error: '正在准备，等这次标定完' }
    const pid = String(id || S.current?.id || '')
    const p = pid ? store.get('game', pid) : currentProfile()
    if (!p) return { ok: false, code: 'no-game', error: '先选一个游戏，再点准备' }
    if (!S.current || S.current.id !== p.id) {
      return { ok: false, code: 'not-current', error: '先切到这个游戏（或手动选中它），再点准备' }
    }
    S.bridgePaused = false
    S.prepareBusy = true
    try {
      await refreshScene({ force: true })
      const sc = (S.lastScene && S.lastScene.kind === 'game') ? S.lastScene : (S.lastGameScene || null)
      if (!sc) {
        const o = setOpt(p.id, { status: 'needs_launch', source: 'none', note: '先打开游戏，切到游戏画面再点准备' })
        return { ok: true, status: 'needs_launch', optimization: o, bridge: o }
      }
      const adapter = pickGameAdapter(sc)
      const fallbackRoi = adapter && typeof adapter.roi === 'function' ? adapter.roi(sc) : null
      const fallbackBox = fallbackRoi && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(Number(fallbackRoi[k])))
        ? [Number(fallbackRoi.x), Number(fallbackRoi.y), Number(fallbackRoi.w), Number(fallbackRoi.h)]
        : null
      const fgIsGame = sameGameScene(S.fgScene, sc)
      if (!fgIsGame) {
        S.pendingPrepare = { id: p.id, at: now(), until: now() + 120000 }
        /* 已知游戏（适配器有预设区域）可以先给一张“已就绪”的卡，
         * 切回游戏后 tick 再自动用视觉细化；这样主人点一次就能看到结果。 */
        if (fallbackBox) {
          const reg = {
            id: 'time', label: fallbackRoi.label || '时间/时钟', box: fallbackBox,
            confidence: 0.6, evidence: '预设桥区域',
          }
          const o = setOpt(p.id, {
            status: 'ready', source: 'adapter', fields: ['time'], regions: [reg],
            note: '已用预设桥；切回游戏后自动细化',
          })
          startBridgeFor(p, o, sc)
          return { ok: true, status: 'ready', queued: true, optimization: o, bridge: o, message: '已用预设桥；切回游戏后自动细化' }
        }
        const o = setOpt(p.id, { status: 'needs_launch', source: 'none', note: '已排队：切回游戏后自动准备状态桥' })
        return { ok: true, status: 'needs_launch', queued: true, optimization: o, bridge: o, message: '切回游戏后自动准备状态桥' }
      }
      S.pendingPrepare = null
      let r = null
      try {
        r = await deps.vision.look({
          sceneKind: 'game', scene: sc,
          question: buildCalibrationQuestion(p),
          brief: `主人在玩《${p.name}》。这是第一次准备：只找固定 HUD 区域，不做攻略。`,
          calibrate: true,
          /* 准备状态桥也要先打开全局「看屏幕」；不再用一次性的 force 绕开授权。 */
          proc: String(sc.proc || '').slice(0, 40),
          reason: 'game-prepare',
          maxTokens: 1400,
        })
      } catch (e) {
        r = { ok: false, error: String(e?.message || e) }
      }
      const regions = (r && r.ok && Array.isArray(r.hud))
        ? r.hud.filter((x) => x && Number(x.confidence) >= 0.35)
        : []
      /* 已知游戏适配器给了预设区域时，time 区域优先用预设（真机量过，比模型框稳）；
       * 模型标出的其他区域（血量/资源）保留。 */
      if (fallbackBox) {
        const preset = {
          id: 'time', label: fallbackRoi.label || '时间/时钟', box: fallbackBox,
          confidence: 0.7, evidence: '预设桥区域',
        }
        const i = regions.findIndex((x) => x && (x.id === 'time' || /时间|时钟/.test(String(x.label || ''))))
        if (i >= 0) regions[i] = preset
        else regions.push(preset)
      }
      if (regions.length) {
        const fields = [...new Set(regions.map((x) => x.id).filter(Boolean))]
        const o = setOpt(p.id, {
          status: 'ready', source: 'vision-calibration', fields, regions,
          note: `自动标定 ${regions.length} 个区域`,
        })
        startBridgeFor(p, o, sc)
        return { ok: true, status: 'ready', optimization: o, bridge: o, vision: { ok: true, ms: Number(r.ms) || 0 } }
      }
      if (fallbackBox) {
        const reg = {
          id: 'time', label: fallbackRoi.label || '时间/时钟', box: fallbackBox,
          confidence: 0.6, evidence: '预设桥区域',
        }
        const o = setOpt(p.id, {
          status: 'ready', source: 'adapter', fields: ['time'], regions: [reg],
          note: '视觉标定没成功，使用预设桥区域',
        })
        startBridgeFor(p, o, sc)
        return { ok: true, status: 'ready', optimization: o, bridge: o, vision: { ok: Boolean(r?.ok), error: r?.error || '' } }
      }
      const o = setOpt(p.id, {
        status: 'chat_only', source: 'none', fields: [], regions: [],
        note: (r && r.error) ? '没找到可读状态：' + String(r.error).slice(0, 80) : '没找到可读状态，先陪聊',
      })
      screenBridge.stop()
      return { ok: true, status: 'chat_only', optimization: o, bridge: o, vision: { ok: Boolean(r?.ok), error: r?.error || '' } }
    } catch (e) {
      const o = setOpt(p.id, { status: 'chat_only', source: 'none', note: '准备失败：' + String(e?.message || e).slice(0, 100) })
      screenBridge.stop()
      return { ok: false, code: 'exception', error: String(e?.message || e), optimization: o, bridge: o }
    } finally { S.prepareBusy = false }
  }

  const stopBridge = () => {
    S.bridgePaused = true
    screenBridge.stop()
    return { ok: true, paused: true }
  }

  const searchNow = async ({ query, note = '', background = false, strict = false } = {}) => {
    /* 后台建档搜索可能正在跑：用户主动问攻略时等它一会儿，不直接报 busy。 */
    if (S.searchBusy && !background) {
      const t0 = now()
      while (S.searchBusy && now() - t0 < 20000) {
        await new Promise((r) => setTimeout(r, 200))
      }
    }
    if (S.searchBusy) return { ok: false, code: 'busy', error: '上一次搜索还没结束' }
    const q = cleanText(query, 180)
    if (!q) return { ok: false, code: 'empty', error: '搜索词是空的' }
    S.searchBusy = true
    try {
      const r = await webSearch.search({ query: q, maxResults: 5, strict })
      S.lastSearch = { query: q, at: now(), sources: r.sources || [], content: r.content || '', cached: Boolean(r.cached), fallback: r.fallback || '', error: r.ok ? '' : r.error, note }
      const p = currentProfile()
      if (p) store.addSearchHistory('game', p.id, { query: q, sources: r.sources || [], note })
      if (!r.ok) S.lastError = r.error || '搜索失败'
      return { ...r, query: q, note }
    } finally { S.searchBusy = false }
  }

  /* ⭐ 2026-11-12：这款游戏的 Wiki 只找一次，之后所有攻略都先查它。
   *   找到了就把 api/直连前缀 挂在 profile 对象上（写回档案由 store 下次保存时带上）。
   *   ⭐ 2026-11-15 扩源：discoverWiki 现在也认 fextralife/百度百科这类直连 wiki
   *   （没有 api.php）—— 缓存成 {api, prefix} 一起存。 */
  const wikiApiCache = new Map()
  const ensureWiki = async (p) => {
    if (!p || !p.name) return { api: '', prefix: '' }
    if (p.wikiApi || p.wikiPrefix) return { api: String(p.wikiApi || ''), prefix: String(p.wikiPrefix || '') }
    if (wikiApiCache.has(p.id)) return wikiApiCache.get(p.id)
    try {
      const d = await webSearch.discoverWiki(p.name)
      const wk = d && d.ok ? { api: String(d.api || ''), prefix: String(d.prefix || '') } : { api: '', prefix: '' }
      if (wk.api || wk.prefix) {
        wikiApiCache.set(p.id, wk)
        try {
          if (wk.api) p.wikiApi = wk.api
          if (wk.prefix) p.wikiPrefix = wk.prefix
        } catch { }
        log(`攻略 Wiki：${p.name} → ${wk.api || wk.prefix}（${wk.api ? 'mediawiki' : 'direct'}）`)
      } else {
        /* 找不到也缓存，避免每次自动攻略都重新搜一遍（20 秒一次会烧搜索额度）。 */
        wikiApiCache.set(p.id, wk)
      }
      return wk
    } catch { return { api: '', prefix: '' } }
  }

  /** ⭐ 2026-11-12：游戏攻略搜索（Wiki 优先）。
   *  返回和 searchNow 一样的形状，上层 searchBlockOf / 模型 prompt 不用改。
   *  顺序：Wiki 词条 → 通用搜索（实体+游戏名严格过滤）。
   *  Wiki 查不到就如实失败，**不拿通用攻略凑**。 */
  const guideSearch = async ({ p, entity = '', question = '', note = '自动攻略' } = {}) => {
    const g = String(p?.name || '').trim()
    if (!g) return { ok: false, code: 'no-game', error: '没有游戏名' }
    /* ⭐ 2026-11-12：主人问「火把怎么做」时，词条是**火把**，不是整句话。
     *   视觉给的 entity 优先，没有就从问题里保守抽一个名词。 */
    const ent = cleanText(entity || guessEntityFromQuestion(question, g, p?.aliases || []), 20)
    const wk = await ensureWiki(p)
    if (wk.api || wk.prefix) {
      const w = await webSearch.wikiSearch({ api: wk.api, prefix: wk.prefix, entity: ent, gameName: g })
      if (w && w.ok) {
        const source = {
          url: w.url, title: 'Wiki：' + w.title,
          snippet: String(w.text || '').slice(0, 300), publishedAt: '', kind: 'Wiki',
        }
        return {
          ok: true, via: 'wiki', query: `${g} ${ent || w.title}`.trim(),
          content: String(w.text || '').slice(0, 6000),
          sources: [source], wiki: { title: w.title, url: w.url, text: w.text }, note,
        }
      }
      log(`攻略 Wiki 没查到「${ent || g}」：${w?.error || w?.code || ''}`)
    }
    /* 通用搜索兜底：查询词是人话，且 strict 过滤（实体+游戏名）。 */
    const queries = buildGuideQueries({ gameName: g, aliases: p?.aliases || [], entity: ent, question })
    for (const q of queries) {
      const r = await searchNow({ query: q, note, strict: true })
      if (r && r.ok && (r.sources || []).length) return { ...r, via: 'web', note }
    }
    /* ⭐ 2026-11-15 第三兜底（主人点名的 3DM/游民）：wiki 没建库的新游，用 site: 限定
     *   直攻攻略门户。实测连通快（3DM 557ms / 游民 1.5s）；site: 已是强约束，仍走
     *   strict 过滤标题/摘要，不拿门户水稿凑数。 */
    const portalQueries = buildPortalQueries(g, ent)
    for (const q of portalQueries) {
      const r = await searchNow({ query: q, note, strict: true })
      if (r && r.ok && (r.sources || []).length) return { ...r, via: 'portal', note }
    }
    return { ok: false, code: 'guide-miss', error: '没有找到与当前画面实体直接相关的攻略' }
  }

  /** 游戏首次识别/手动选定后，后台补一次官方/Wiki 资料（不阻塞 UI） */
  const ensureKnowledge = async () => {
    const p = currentProfile()
    if (!p) return
    const last = Number(S.ensureSearched[p.id]) || 0
    if (now() - last < 6 * 3600 * 1000) return
    S.ensureSearched[p.id] = now()
    const qs = buildSearchQueries({ gameName: p.name, version: p.version, question: '', sceneSummary: '' })
    for (const q of qs.slice(0, 2)) {
      try { await searchNow({ query: q, note: '首次建档', background: true }) } catch { }
    }
  }

  const searchBlockOf = (results, fetched = []) => {
    const lines = []
    let n = 0
    for (const r of results) {
      if (!r || !r.ok) continue
      /* ⭐ 2026-11-16：攻略站直连的内容标成「攻略站正文」，让模型知道这是真攻略全文，
       *   不是搜索引擎摘要 —— 这样它可以引用具体配方/数值（旧 prompt 只信 Wiki 正文）。 */
      if (r.via === 'site' && r.content) {
        lines.push(`【攻略站正文${r.siteZone ? '｜' + r.siteZone : ''}】${String(r.content).slice(0, 6000)}`)
      } else if (r.content) {
        lines.push(`【搜索摘要】${r.content.slice(0, 2400)}`)
      }
      for (const s of (r.sources || [])) {
        n++
        lines.push(`【来源 ${n}｜${s.kind || '网页'}${s.publishedAt ? '｜' + s.publishedAt : ''}】${s.title || '（无标题）'}\n${s.url}\n${s.snippet || ''}`.slice(0, 1200))
      }
    }
    for (const p of fetched) {
      if (!p || !p.text) continue
      lines.push(`【网页正文摘录｜${p.url}】\n${String(p.text).slice(0, 4000)}`)
    }
    return { text: lines.join('\n\n').slice(0, 16000), count: n, results, fetched: fetched.length }
  }

  /** ⭐ 2026-11-16：这一帧属于哪种场景（菜单/加载/结算/游玩）。
   *  用途：决定**说什么内容**（菜单里不播报画面、改关心主人）和**多久没开口才补一句**。
   *  ⚠️ 这里**不是**用来闭嘴的 —— 主人明确纠正过：菜单/加载/结算最需要她在场。 */
  const scenePhaseOf = (summary, r) => {
    const s = String(summary || '')
    const intent = String(r?.player_intent?.action || '').toLowerCase()
    const ev = String(r?.event || '').toLowerCase()
    if (/(死亡|你死了|游戏结束|结算|存活\s*\d+\s*天|game over)/i.test(s) || ev === 'fail') return 'dead'
    if (/(主菜单|标题界面|开始游戏|继续游戏|选角|角色选择|存档|设置界面|暂停|菜单)/i.test(s) || intent === 'menu') return 'menu'
    if (/(加载|载入|读盘|loading|正在生成|生成世界)/i.test(s)) return 'loading'
    return 'play'
  }

  /** ⭐ 2026-11-16：画面这一拍有没有真的变（事件驱动的判断依据之一）。
   *  ⚠️ 只比「摘要文本」是不够的 —— 模型每拍措辞都不同
   *     （「还是主菜单」→「还停在主菜单」→「还停在哈姆雷特主菜单」），
   *     文本永远不相等 ⇒ 菜单里会被判成"一直在变" ⇒ 一直说话（实测 90 秒 14 句）。
   *  ⇒ 真正的"变"只认**结构化信号**：intent 动作变了 / event 变了 / dhash 距离大。
   *    菜单这种"画面几乎静止"的场景，这几样都不会变 ⇒ 她自然安静下来（但仍在场）。 */
  const sceneChangedRecently = (r) => {
    try {
      const ev = String(r?.event || '').toLowerCase()
      /* 高能事件本身就算变化（不必等摘要不同） */
      if (['combat', 'boss', 'danger', 'win', 'fail', 'clutch', 'discovery'].includes(ev)) return true
      /* 意图动作真的换了（menu → play、idle → travel 这种）才算变 */
      const act = String(r?.player_intent?.action || '').toLowerCase()
      const prevAct = String(S.lastIntentAction || '').toLowerCase()
      if (act && act !== 'unknown' && prevAct && act !== prevAct) {
        S.lastIntentAction = act
        return true
      }
      if (act && act !== 'unknown') S.lastIntentAction = act
      /* 快层 dhash：真的画面变了（>=10 是明显变化，不是噪点） */
      const d = Number(r?.dhashDist ?? r?.dHashDist)
      if (Number.isFinite(d) && d >= 10) return true
      return false
    } catch { return false }
  }

  /** ⭐⭐ 2026-11-16 语音时机：**事件驱动，不是定时器**（主人：「固定频率太傻」）。
   *
   *  一个「事件」= 值得她开口的理由。按优先级：
   *    ① important（危险/死亡/Boss/胜利）—— 必须说，插队
   *    ② 画面真的变了（changed）—— 这是最主要的开口理由
   *    ③ worth 高（模型说“这句值得打扰”）—— 画面没大变化但有内容
   *    ④ 她等太久了（quietCapMs）—— 唯一的兜底时间因子，且很长（30~60s）
   *
   *  返回 '' 表示这次没有开口理由（她安静陪着 —— 安静也是陪伴）。
   *  返回字符串表示开口理由（日志/面板可读）。
   */
  const voiceEventOf = ({ important, changed, worth, quietForMs, quietCapMs, sceneKind }) => {
    if (important) return 'important'
    if (changed) return 'scene-changed'
    /* worth 门槛按场景分：菜单/加载这种"静止画面"要求更高 ——
     * 模型常给 0.5~0.6 的"有点意思"，但主人什么都没做，不值得为它开口。
     * 游玩中 0.55 就够（画面本来在动，值得说）。 */
    const worthGate = (sceneKind === 'menu' || sceneKind === 'loading') ? 0.75 : 0.55
    if (Number.isFinite(worth) && worth >= worthGate) return 'worth'
    /* 她等太久：菜单/加载本来就安静，下限拉长；游玩中 30 秒也该说句话陪陪 */
    if (quietForMs >= quietCapMs) return 'quiet-cap'
    return ''
  }

  /** ⭐⭐ 2026-11-16：代码层保险 —— 拦住「播报画面」的句子。
   *  主人报的现象：「三张图一模一样，还在这个菜单上」「猪人先生站着没动」——
   *  这是摄像头在汇报，不是陪着他的人。
   *  prompt 里已经写清楚了，但模型不一定每次都听 ⇒ 这里**再拦一道**。
   *  ⚠️ 只拦"明显是播报画面"的句式，不误伤正常的陪伴/吐槽。
   *     命中就丢弃这一句（剩下的句子照常；全丢了她这拍就安静 —— 安静好过当摄像头）。 */
  const CAMERA_TALK_RE = /(三张(图|照片|画面)|帧.{0,4}(一样|没变|相同)|画面.{0,4}(没变|不变|一样|没有变化)|一模一样|还是(这个|那个)?.{0,6}(菜单|界面|画面|标题)|停在.{0,8}(菜单|界面|画面)|(没|没有|看不出).{0,4}(变化|动)|站着没动|站着没变|一直站着|还是原样|和刚才一样|跟上次一样)/i
  const looksLikeCameraTalk = (text) => CAMERA_TALK_RE.test(String(text || ''))

  /** ⭐ 2026-11-16：这一帧算不算“战斗/危险”（自动攻略用来决定要不要按人格搜战术）。 */
  const highRiskForGuide = (r) => {
    try {
      const st = r?.state && typeof r.state === 'object' ? r.state : {}
      const ev = String(r?.event || '').toLowerCase()
      return st?.danger?.level === 'high' || st?.vitals?.health === 'low'
        || ['combat', 'boss', 'danger', 'clutch'].includes(ev)
    } catch { return false }
  }

  /** ⭐ 自动攻略：把这一眼**识别到的内容**当成搜索词，联网搜完再让模型压成
   *  “现在最该做什么”。输出同时走弹幕（kind=gameGuide，金色）和语音。
   *  规矩：
   *    · 只在 guideOn 且当前有游戏档案时跑；
   *    · 菜单/标题/加载画面不搜（没有可执行攻略）；
   *    · 同一画面摘要 3 分钟内不重复搜；两次攻略之间至少 guideGapSec；
   *    · 搜索无结果 / 模型说没查到 ⇒ 静默跳过，**不编、不硬发**。 */
  const maybeAutoGuide = async (r, p) => {
    if (!settings.guideOn || !p || !r || !r.ok) return { ok: false, skipped: 'off' }
    if (deps.isLaunchBurstActive?.()) return { ok: false, skipped: 'launch-burst' }
    /* 游戏退出后，正在飞的攻略/看图结果不许再补发。 */
    if (S.fgScene && S.fgScene.kind !== 'game') return { ok: false, skipped: 'not-foreground' }
    /* 看一眼要 3~6 秒；回来时主人可能已经换游戏了 ⇒ 绝不能用旧画面给新游戏发攻略。 */
    if (!S.current || S.current.id !== p.id) return { ok: false, skipped: 'game-changed' }
    if (S.guideBusy) return { ok: false, skipped: 'busy' }
    try { if (deps.quiet && deps.quiet()) return { ok: false, skipped: 'quiet' } } catch { }
    const details = Array.isArray(r.details) ? r.details : []
    const phase = phaseOf(r)
    /* ⭐ 时间闸：只有时钟证据确认是黄昏/夜晚才保留 summary 里的天色描述；
     *   白天/看不清时把“天快黑了/天黑了”从攻略输入里剔掉，避免把猜测变成指令。 */
    const rawSceneText = [r.summary, ...details].filter(Boolean).join(' ')
    const sceneText = (phase.known && phase.phase !== 'day') ? rawSceneText : stripTimeClaims(rawSceneText)
    if (!sceneText) return { ok: false, skipped: 'empty' }
    if (GUIDE_MENU_RE.test(sceneText)) return { ok: false, skipped: 'menu' }
    if (GUIDE_LOADING_RE.test(sceneText)) return { ok: false, skipped: 'loading' }
    if (Number(r.confidence) < 0.5) return { ok: false, skipped: 'low-confidence' }
    /* ⭐⭐ 2026-11-16 主人第三次强调：「联网的自动攻略跟没有一样，我要用意图判断结合意图自动搜攻略」。
     *
     *   老逻辑是**白名单**：只认 stuck/idle/explore/build/collect，其它一律跳过。
     *   实测铁证：guide.on=true 但 lastAt=0 —— 一次都没成功过，因为：
     *     · 画面意图经常是 menu（菜单/结算）、combat、travel ⇒ 全在白名单外被跳过；
     *     · 实体抽不出（entity 空）⇒ 又一层跳过。
     *   等于它在**自动跳过自己**。
     *
     *   改成**意图 → 搜什么**的映射（不是否决权）：、
     *     · combat   → 不搜长攻略；改为「这个怪怎么打/弱点」战术提示（搜不搜看人格 policy）
     *     · stuck    → 「怎么过 / 怎么办」（最高优先）
     *     · idle     → 只在有实体时轻量搜，否则看画面
     *     · explore/travel → 「去哪 / 路线 / 这个区域」
     *     · build/craft    → 「怎么造 / 材料」
     *     · collect/loot   → 「有什么用」
     *     · menu     → 不搜（菜单没有可执行攻略）；
     *     · unknown  → 保留旧“有实体才搜”
     *   真正的“要不要搜”还叠加**人格 policy.searchCombat**（INFP/ESFP 打架不搜，ENTP/ESTJ/ISTJ 搜）。 */
    const guideIntent = r.player_intent && typeof r.player_intent === 'object' ? r.player_intent : {}
    const guideAction = String(guideIntent.action || '').toLowerCase()
    const policyNow = combatPolicyOf(personaDoc())
    const INTENT_QUESTION = {
      stuck: '卡住了怎么过',
      idle: '',
      explore: '这个区域怎么探索 去哪',
      travel: '怎么走 路线',
      build: '怎么建造 需要什么材料',
      craft: '怎么制作 配方 材料',
      collect: '这个东西有什么用 怎么获得',
      loot: '怎么获得',
      heal: '怎么回血 怎么治疗',
      defend: '怎么防守',
      combat: '怎么打 弱点',
      boss: '怎么打 弱点 机制',
      menu: '',
      shop: '卖什么 有什么用',
      talk: '怎么交互',
      unknown: '',
    }
    /* menu 真的是菜单/结算页 ⇒ 没有可执行攻略，跳过（这个保留）。
     * 其它意图都**放行**，用不同的问题词去搜 —— 不再一刀切跳过。 */
    if (guideAction === 'menu') return { ok: false, skipped: 'menu-intent' }
    /* combat 时要看人格要不要搜（gentle/hype 不搜，只喊加油）。 */
    const combatAction = ['combat', 'boss', 'defend'].includes(guideAction) || highRiskForGuide(r)
    if (combatAction && policyNow.searchCombat === false) {
      return { ok: false, skipped: 'combat-no-search' }
    }
    const intentQuestion = INTENT_QUESTION[guideAction] !== undefined
      ? INTENT_QUESTION[guideAction]
      : ''   // 未知意图：空问题词，走“有实体才搜”
    const safeDetails = details.map((x) => stripTimeClaims(x)).filter(Boolean)
    /* 用「摘要 + 细节」做去重键：同一幕不重复搜，但画面里多了一只怪/换了道具
     * （摘要可能没变、细节变了）要算新画面。 */
    const key = cleanText([sceneText, ...safeDetails].join('|'), 160)
    if (S.lastGuideKey === key && now() - Number(S.lastGuideAt || 0) < 180000) return { ok: false, skipped: 'same-scene' }
    const gap = Math.max(8, Math.min(120, Number(settings.guideGapSec) || 20)) * 1000
    if (S.lastGuideAt && now() - S.lastGuideAt < gap) return { ok: false, skipped: 'gap' }
    S.guideBusy = true
    try {
      /* 🔴 2026-11-12：攻略搜索**只认实体**（怪名/道具/NPC/任务），不拿整句画面描述当 query。
       *   真实错误案例：「饥荒 左下角写着正在加载 小人背对着站在土坡上 攻略」→ 0 条。
       *   实体来源优先级：视觉模型新字段 entity → 档案已知实体 → 细节里最像名词的短词。 */
      const useful = safeDetails.filter((x) => x && !/看不清|不确定|未知|没有/.test(String(x))).slice(0, 3)
      let entity = cleanText(r.entity || '', 20)
      if (!entity) {
        const known = []
        const secs = (p.preset && p.preset.sections) || {}
        for (const v of Object.values(secs)) {
          if (!Array.isArray(v)) continue
          for (const x of v) {
            const n = String(x && (x.name || x.title) || '').trim()
            if (n) known.push(n)
          }
        }
        const hit = known.find((n) => useful.some((d) => String(d).includes(n)))
        if (hit) entity = hit
      }
      if (!entity && useful.length) {
        const cand = String(useful[0])
          /* ⚠️ 量词只在**开头**剥（「一个火把」→「火把」）；不能全局删「把/只/张」，
           *   否则「火把」会被削成「火」。 */
          .replace(/^(?:[一两这那哪几][个只条种件把张位名]?|一个|一只|一条|一把|一件|一张|一位|一名|这种|那种|这个|那个|几个)\s*/, '')
          .replace(/(红色的|蓝色的|绿色的|黑色的|白色的|黄色的|紫色的|橙色的|灰色的|金色的|银色的)/g, ' ')
          .replace(/(站在|坐在|趴在|躺在|落在|出现|正在|旁边|左边|右边|上面|下面|前面|后面|中间|地面)/g, ' ')
          .replace(/[，。,.、；;：:！!？?]/g, ' ')
          .replace(/\s+/g, ' ').trim().slice(0, 16)
        if (looksLikeEntity(cand)) entity = cand
      }
      /* ⭐⭐ 2026-11-16：实体抽不出**不再直接放弃**（实测 entity 常为空 ⇒ 老逻辑整条沉默）。
       *   改成三级 query 兜底：
       *     ① 一级：可信实体（怪名/道具/NPC）
       *     ② 二级：游戏名 + 细节里最像名词的两三个词
       *     ③ 三级：游戏名 + 意图问题词 + 摘要（去掉时间词）
       *   只有三级都“空到没有任何可搜内容”时才 skip。 */
      let queryText = ''
      if (entity && looksLikeEntity(entity)) {
        queryText = `${p.name} ${entity}${intentQuestion ? ' ' + intentQuestion : ''}`.trim()
      } else if (useful.length) {
        const cand = useful.map((x) => String(x).replace(/[，。,.、；;：:！!？?]/g, ' ').replace(/\s+/g, ' ').trim()).join(' ').slice(0, 40)
        if (cand) queryText = `${p.name} ${cand}${intentQuestion ? ' ' + intentQuestion : ''}`.trim()
      }
      if (!queryText) {
        const summClean = String(sceneText).replace(/[，。,.、；;：:！!？?]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
        if (summClean) queryText = `${p.name} ${intentQuestion || ''} ${summClean}`.replace(/\s+/g, ' ').trim()
      }
      if (!queryText) {
        log('自动攻略：画面没有任何可搜内容，跳过')
        return { ok: false, skipped: 'no-content' }
      }
      log('自动攻略：意图=' + (guideAction || 'unknown') + ' query=' + queryText.slice(0, 50))
      /* ⭐⭐ 2026-11-16 主人：「固定几个好用的攻略站网址，国内能用的就行了」。
       *   顺序：① 攻略站直连（3DM 三环，最快最稳）→ ② 旧搜索链路（宿主 web / 必应兜底）
       *   攻略站通了就不碰搜索引擎；站点没覆盖的游戏才降级。
       *   ⚠️ 攻略站是插件自带的网络腿（lib/pet-guide-sites.mjs），**不依赖宿主 web 服务**。 */
      let sr = null
      let guideVia = ''
      try {
        if (deps.guideSites && typeof deps.guideSites.guideFor === 'function') {
          const gs = await deps.guideSites.guideFor({
            gameName: p.name, intent: guideAction || 'unknown',
            entity: entity && looksLikeEntity(entity) ? entity : '',
            sceneText: String(sceneText || '').slice(0, 60),
            wantBody: true,
          })
          if (gs && gs.ok) {
            guideVia = String(gs.via || '')
            log(`自动攻略：攻略站命中（${guideVia}），${gs.items ? gs.items.length : 0} 篇`)
            sr = {
              ok: true,
              via: guideVia.startsWith('search:') ? 'web' : 'site',
              query: queryText,
              content: gs.body ? String(gs.body).slice(0, 6000) : '',
              sources: (gs.sources || []).slice(0, 6),
              siteZone: gs.zone || '',
              siteTitle: (gs.items && gs.items[0] && gs.items[0].title) || '',
            }
          } else {
            log('自动攻略：攻略站没拿到（' + String(gs?.error || '').slice(0, 60) + '），走搜索兜底')
          }
        }
      } catch (e) {
        log('自动攻略：攻略站异常，走搜索兜底 — ' + String(e?.message || e).slice(0, 80))
      }
      if (!sr) {
        sr = await guideSearch({ p, entity: entity && looksLikeEntity(entity) ? entity : '', question: queryText, note: '自动攻略' })
      }
      const usedQuery = String(sr.query || queryText).trim()
      if (!sr || !sr.ok) {
        log('自动攻略：没有与该画面直接相关的攻略，跳过 — ' + String(sr?.error || '空').slice(0, 80))
        return { ok: false, skipped: 'search' }
      }
      const sb = searchBlockOf([sr], [])
      if (!sb.count) {
        log('自动攻略：没有可引用来源，跳过')
        return { ok: false, skipped: 'no-source' }
      }
      const route = deps.routeOf?.()
      if (!route) return { ok: false, skipped: 'no-route' }
      const pb = gamePersonaBriefLine()
      const system = [
        pb ? `【你的性格】${pb}` : '',
        '你是主人正在玩的游戏里的攻略助手小鱼。',
        '攻略要清楚、可执行；口吻用你的性格，但不要为了性格牺牲准确性。',
        '只根据【当前画面】和【联网资料】回答，不许编造机制、数值、链接、来源。',
        '【时间】只按【已确认时间】判断；时间看不清时，禁止提“天快黑了/天黑了/黄昏/夜晚/该造篝火了”这类基于时间的建议。',
        '先回答“现在这个画面该怎么做”，给 1~2 条马上能照做的操作提示；不要复制长篇攻略。',
        '每条提示不超过 30 字；有来源就在句尾标 [网络1]/[网络2]。没可靠资料就说“这条没查到可靠攻略”。',
        '【攻略站正文优先】如果【联网资料】里有「攻略站正文」开头的内容，那是**攻略站的攻略全文**，',
        '  可以直接引用里面的配方/数值/材料/打法（它是真攻略，不是搜索摘要）；',
        '【Wiki 优先】如果【联网资料】里有「Wiki：」开头或 wiki 来源，必须以它的正文为准；',
        '既没有攻略站正文、也没有 Wiki 正文时，**禁止**说具体配方/数值/耐久/概率/位置——只能说画面里看到的事，或直说没查到。',
        `【实体】${entity && looksLikeEntity(entity)
          ? `答案里尽量出现当前实体「${entity}」的名字；说不出这个名字就说明你没查到，别拿通用攻略凑。`
          : '这一眼没确认到具体实体，**不要因此拒答**：攻略站正文里有什么就用什么（通用攻略/新手提示都可以），只要别编画面里没有的东西。'}`,
        '只输出一个 JSON 对象：{"say":"给主人看的一条攻略提示（不超过 50 字，一句完整的话，别用省略号结尾）","confidence":0.0}',
      ].filter(Boolean).join('\n')
      const text = [
        `【当前游戏】${p.name}${p.version ? '（版本 ' + p.version + '）' : ''}`,
        `【当前画面】${sceneText}`,
        `【当前实体】${entity && looksLikeEntity(entity) ? entity : '（未确认，可用攻略站的通用内容）'}`,
        r.local ? r.local : '',
        timeStateLine(r),
        `【联网资料】\n${sb.text}`,
        '【问题】结合当前画面，主人现在最该做什么？',
      ].join('\n\n').slice(0, 12000)
      const out = await deps.askModel({
        llm: deps.getLlm?.(), route, text, system,
        history: [], maxTokens: 500,
      })
      const g = parseGuideJson(out?.say || '')
      if (!g.say || /没查到|没有可靠|看不清|不知道/.test(g.say)) {
        log('自动攻略：模型没有给出可靠提示，跳过')
        return { ok: false, skipped: 'no-answer' }
      }
      /* ⭐ 2026-11-15 P0/P1：攻略来源结构化 + 称呼出口 + 语音不读标签。
       *   segments 用干净正文（TTS 不读标签）。
       * ⭐⭐ 2026-11-16 主人（第二次强调）：「网络搜索的要有明确的标识！！！」
       *   标签统一成 **【联网搜索】**。
       * 🔴 2026-11-16 修：新加的攻略站路径 via='site'（还有 '3dm' / '3dm-fallback'）
       *   **原来不在 netSource 白名单里** ⇒ 攻略站拿到的内容上屏时没有【联网搜索】标识。
       *   现在把所有"从网络拿到的内容"都算 netSource —— 只要不是游戏档案/profile，就必须打标签。 */
      const source = String(sr.via || '').toLowerCase() || 'web'
      const NET_SOURCES = ['wiki', 'web', 'portal', 'site', '3dm', '3dm-fallback', 'search', 'bing', 'sogou', '360']
      const netSource = NET_SOURCES.includes(source)
        || source.startsWith('search:')
        || source.startsWith('3dm')
      const sourceLabel = netSource ? '联网搜索' : (source === 'profile' ? '游戏档案' : '')
      const sourceUrl = String((sr.sources && sr.sources[0] && sr.sources[0].url) || '').trim()
      const rawSay = String(g.say || '').trim()
      const cleanSay = applyAddressText(rawSay.replace(/\[[^\]]{1,12}\]/g, '').trim() || rawSay)
      /* 🔴 2026-11-17 主人报「搜攻略的弹幕显示不全，……一【联网搜索】就没了」：
       *   原代码把正文硬切成 42 个字符再拼标签（`Array.from(...).slice(0, 42)`），
       *   模型写了 60 字时就被拦腰砍断 —— 屏幕上自然“没头没尾”。
       *   现在：正文完整保留，按标点折成最多两行（每行 26 字），
       *   原生弹幕层的单行位图不会再被屏幕左右裁掉；语音仍然只读完整正文。 */
      if (!cleanSay) return { ok: false, skipped: 'no-answer' }
      const body = wrapGuideForDanmaku(cleanSay)
      const displayLine = netSource ? body + '【联网搜索】' : body
      const rec = {
        at: now(), query: usedQuery, summary: sceneText, say: rawSay,
        text: displayLine, confidence: g.confidence,
        sources: (sr.sources || []).slice(0, 6), usedSearch: true,
        state: r.state || null, source, sourceLabel, sourceUrl,
      }
      S.lastGuide = rec
      S.lastGuideAt = rec.at
      S.lastGuideKey = key
      /* ⭐ 2026-11-15 主人：「重要信息最好小鱼的语音也要播报一下」。
       *   攻略提示就是游戏里最该被听清的重要信息：走「重要信息播报」同一条
       *   语音队列（gameBroadcast 控制），并固定停在顶部 3~8 秒。
       *   以前只有 gameBubble 开才出声，而 gameBubble 默认关 ⇒ 攻略永远静音。 */
      /* 语音读完整正文（不能带换行/标签）；弹幕走 body（可能折行）。 */
      const guideText = cleanSay
      const gPlay = playoutFor(String(settings.danmakuDensity || 'normal'))
      const guideMeta = {
        energy: 0.25, mood: 'focused', event: 'guide', important: true,
        form: 'top', holdMs: gameHoldMsFor(guideText), density: settings.danmakuDensity,
        playoutMs: gPlay.gapMs, maxAgeMs: gPlay.maxAgeMs,
        badge: sourceLabel || undefined, source, sourceLabel, sourceUrl, text: guideText,
      }
      const guideSpeak = settings.gameBroadcast !== false && typeof deps.queueSpeech === 'function'
      if (guideSpeak) {
        try {
          deps.queueSpeech({
            kind: 'gameGuide', text: displayLine,
            segments: [{ role: 'main', text: guideText }],
            priority: 80, meta: guideMeta,
          })
        } catch { try { deps.queueDm?.(displayLine, 'gameGuide', guideMeta) } catch { } }
      } else {
        try { deps.queueDm?.(displayLine, 'gameGuide', guideMeta) } catch { }
      }
      /* 气泡不重复：gameBroadcast 已把攻略送进语音队列；只有关掉播报、又想要
       * 气泡语音时才走 deps.say。 */
      if (!guideSpeak && settings.gameBubble) { try { deps.say?.(displayLine) } catch { } }
      try {
        store.addGuide('game', p.id, {
          question: '自动攻略：' + (entity || sceneText), answer: guideText,
          sources: rec.sources, usedSearch: true,
        })
      } catch { }
      log(`自动攻略：${displayLine.replace(/\n/g, ' / ').slice(0, 80)}`)
      return { ok: true, guide: rec }
    } catch (e) {
      log('自动攻略异常：' + String(e?.message || e))
      return { ok: false, error: String(e?.message || e) }
    } finally { S.guideBusy = false }
  }

  /** 主人直接在聊天框里纠错：「不对，X 是 Y」「你记错了，应该是 Y」。
   *  只在当前有游戏档案时接管；解析不出明确“改什么”就返回 null，绝不乱改。 */
  const correctFromChat = (text) => {
    const t = cleanText(text, 300)
    if (!t || !S.current) return null
    const p = currentProfile()
    if (!p) return null
    /* ⭐ 主人一句话纠正当前时间：视觉读不准时，这局先按主人说的来。
     *   只认明确的纠错口气，避免把“天黑了怎么办”这种问题当成状态纠正。 */
    if (/(现在是|现在就是|其实是|不对|你错了|记错|说错)/.test(t)) {
      /* 2026-11-05 审计：纠错口气和时间词必须在**同一小句**里 ——
       *   「晚上是不是有 debuff，我装备是不是不对」这种把"不对"和"晚上"
       *   拆在两处的普通疑问，不再被当成状态纠正强改 10 分钟。 */
      const clause = t.split(/[。？！?!，,]/)
        .find((c) => /(现在是|现在就是|其实是|不对|你错了|记错|说错)/.test(c) && ownerPhaseOf(c))
      const phase = clause ? ownerPhaseOf(clause) : null
      if (phase) {
        S.stateOverride = { phase, at: now(), until: now() + STATE_OVERRIDE_MS, text: t.slice(0, 80), subjectId: p.id }
        log(`时间状态由主人纠正为：${TIME_PHASE_LABEL[phase]}（10 分钟内优先）`)
        return {
          ok: true,
          reply: `记住了：现在是${TIME_PHASE_LABEL[phase]}。这局先按主人说的来，不再被单帧带跑～`,
          stateOverride: S.stateOverride,
        }
      }
    }
    let wrong = '', right = '', category = 'other'
    let m = /不是(.{1,60}?)[，, ]*是(.{1,200})$/.exec(t)
    if (m) { wrong = m[1].trim(); right = m[2].trim() }
    if (!m) {
      m = /(?:记错|错了|不对)[，, ]*(?:应该|其实|正确)?(?:是|叫)?(.{1,200})$/.exec(t)
      if (m) right = m[1].trim()
    }
    if (!m) {
      m = /这个(人物|角色|怪物|道具|装备|技能|任务)叫(.{1,60})$/.exec(t)
      if (m) {
        const map = { 人物: 'characters', 角色: 'characters', 怪物: 'monsters', 道具: 'items', 装备: 'equipment', 技能: 'skills', 任务: 'quests' }
        category = map[m[1]] || 'other'
        right = m[2].trim()
      }
    }
    if (!right) return null
    const r = store.correct('game', p.id, { wrong, right, category })
    if (!r.ok) return null
    return { ok: true, reply: `记住了：${wrong ? '「' + wrong + '」→' : ''}「${right}」。以后这条以你为准。`, fact: r.fact }
  }

  const ask = async ({ question, useSearch = true, forceSearch = false, refresh = true } = {}) => {
    const q = cleanText(question, 500)
    if (!q) return { ok: false, error: '问题不能为空' }
    /* 面板里问话时前台往往是浏览器：当前游戏已经确认过就直接用，不强制重新识别。
     * ⭐ 2026-11-15：聊天路传 refresh:false —— 聊天里问攻略不该为识别游戏抓一次屏
     *   （没确认过游戏就老实 no-game，聊天照旧）。 */
    if (!S.current && refresh !== false) await refreshScene({ force: true })
    const p = currentProfile()
    if (!p) return { ok: false, code: 'no-game', error: '还没确认当前游戏。先在「当前游戏」里选一下，再问攻略。' }
    const freshU = (S.lastUnderstand && now() - Number(S.lastUnderstand.at || 0) < 60_000) ? S.lastUnderstand : null
    const brief = briefFor(p, { query: q, sceneSummary: freshU?.summary || '', maxChars: 2400 })
    const searchResults = []
    let searchError = ''
    if (useSearch && webSearch.available()) {
      /* ⭐ 2026-11-12：先查 Wiki（实体词条），查不到才走严格通用搜索。
       *   绝对不拿「游戏名 攻略」这种通用页给模型当依据——那就是"搜不准"的来源。 */
      const entity = cleanText(freshU?.entity || '', 20)
      const gr = await guideSearch({ p, entity, question: q, note: '攻略问答' })
      if (gr && gr.ok) searchResults.push(gr)
      else searchError = gr?.error || '没有找到可靠攻略'
    } else if (useSearch && !webSearch.available()) {
      searchError = webSearch.state().available ? '' : 'DSH 的联网搜索服务没接上'
    }
    /* 只抓 1 篇最可能是 Wiki/攻略站的正文，避免每次问答都拖很久。
     * 搜索结果的标题/摘要仍然全部保留；正文用来补足细节。 */
    const fetchedPages = []
    if (searchResults.length) {
      const candidates = []
      for (const r of searchResults) for (const s of (r.sources || [])) candidates.push(s)
      const best = candidates.find((s) => /Wiki|攻略站|官方/.test(String(s.kind || ''))) || candidates[0]
      if (best && /^https?:\/\//i.test(best.url)) {
        const page = await webSearch.fetchPage({ url: best.url })
        if (page.ok && page.text) fetchedPages.push({ url: best.url, title: best.title || '', text: page.text })
      }
    }
    const sb = searchBlockOf(searchResults, fetchedPages)
    /* ⭐ 2026-11-12：只认 60 秒内的画面理解。更老的画面（甚至上次开游戏时的退出确认框）
     *   拿来回答案会答非所问 —— 主人问"火把怎么做"，她却在说"你要退出游戏吗"。 */
    const lastU = freshU
    const viewPhase = lastU ? phaseOf(lastU) : { known: false, phase: 'unknown' }
    const rawView = lastU
      ? `${lastU.summary || ''}${lastU.details?.length ? '；' + lastU.details.join('；') : ''}${lastU.unsure?.length ? '；看不清：' + lastU.unsure.join('；') : ''}`
      : ''
    const viewText = (viewPhase.known && viewPhase.phase !== 'day') ? rawView : stripTimeClaims(rawView)
    const currentView = lastU
      ? `【当前画面】${viewText}\n${timeStateLine(lastU)}`
      : '【当前画面】这次没有画面理解结果（实时理解可能没开）'
    const system = [
      personaBrief() ? `【你的性格】${personaBrief()}` : '',
      '你是主人桌面上的游戏助手小鱼。你要结合主人的实际情况回答问题，不是复制整篇攻略。',
      '【最高优先级】用户确认/用户纠错 > 游戏 Wiki 正文 > 预设资料 > 网络搜索结果 > 画面识别 > 模型自己的推测。',
      '【Wiki 优先】如果【联网搜索结果】里有 Wiki 正文，具体配方/数值/机制只能来自它；没有 Wiki 正文时不许编具体数值。',
      '【必须标来源】每条关键结论后面用方括号标： [用户确认] [预设] [网络1] [画面] [推测]。',
      '【不许编】没有可靠资料就说“没找到可靠资料”；不许编造攻略、来源、链接、数值、机制。',
      '【冲突】多个来源说法不一致时，明确列出不同说法，并说明版本/时间差异；不要擅自合并成一个确定结论。',
      '【时间】只按【已确认时间】判断；时间看不清时，禁止提“天快黑了/天黑了/黄昏/夜晚/该造篝火了”这类基于时间的建议。',
      '【结合画面】先回答“你现在这个情况该怎么做”，再给依据；不要粘贴通用攻略。',
      '【不知道】自己的通用知识如果没被搜索结果/档案支持，必须标 [推测] 并提醒主人核实。',
    ].filter(Boolean).join('\n')
    const text = [
      `【当前游戏】${p.name}${p.version ? '（版本：' + p.version + '）' : ''}`,
      currentView,
      `【游戏档案（只挑相关）】\n${brief || '（空）'}`,
      sb.text ? `【联网搜索结果】\n${sb.text}` : `【联网搜索结果】${searchError ? searchError : '这次没有联网搜索'}`,
      `【主人的问题】${q}`,
    ].join('\n\n').slice(0, 18000)

    let answer = ''
    try {
      const route = deps.routeOf?.()
      if (!route) return { ok: false, code: 'no-route', error: '没有可用的模型路由' }
      const r = await deps.askModel({
        llm: deps.getLlm?.(), route, text, system,
        history: S.chat[p.id] || [], maxTokens: 1000,
      })
      answer = String(r?.say || '').trim()
      if (!answer) return { ok: false, code: 'empty', error: '模型没有返回内容' }
    } catch (e) {
      return { ok: false, code: 'model-error', error: '模型调用失败：' + String(e?.message || e).slice(0, 200) }
    }
    const hist = S.chat[p.id] || []
    hist.push({ role: 'user', content: q }, { role: 'assistant', content: answer })
    S.chat[p.id] = hist.slice(-8)
    const sources = []
    for (const r of searchResults) for (const s of (r.sources || [])) sources.push(s)
    const guide = store.addGuide('game', p.id, { question: q, answer, sources, usedSearch: searchResults.length > 0 })
    return {
      ok: true, answer, sources: sources.slice(0, 12),
      usedSearch: searchResults.length > 0, searchError,
      searchQueries: searchResults.map((r) => r.query),
      fetchedPages: fetchedPages.length,
      fetchedChars: fetchedPages.reduce((n, x) => n + String(x.text || '').length, 0),
      guideIndex: guide ? (store.get('game', p.id)?.guides?.length || 1) - 1 : -1,
      subject: { id: p.id, name: p.name, version: p.version },
    }
  }

  const state = async () => {
    /* 面板每 8 秒拉一次；超过 30 秒没刷新才重新读窗口标题，避免频繁起进程。
     * 实时理解单独由 15s tick 管，不靠面板轮询。 */
    if (now() - Number(S.lastSceneAt) > 30000) {
      try { await refreshScene({ force: true }) } catch { }
    }
    const p = currentProfile()
    const subjectList = store.list('game')
    const optimizationMap = Object.fromEntries(subjectList.map((s) => [s.id, optOf(s.id)]))
    const bridgeLiveRaw = screenBridge.state()
    const bridgeLive = (bridgeLiveRaw.status === 'idle' || bridgeLiveRaw.status === 'stopped') ? null : bridgeLiveRaw
    if (S.current && bridgeLive && optimizationMap[S.current.id]) {
      optimizationMap[S.current.id] = { ...optimizationMap[S.current.id], live: bridgeLive }
    }
    /* 通用观察：只读地把桥读数 + 最近视觉结果装进稳定结构；没有值就明确 unknown。 */
    const obsScene = (S.lastScene && S.lastScene.kind === 'game') ? S.lastScene : S.lastGameScene
    const observation = buildGameObservation({
      scene: obsScene,
      live: bridgeLiveRaw,
      vision: S.lastUnderstand,
      source: S.current ? optOf(S.current.id).source : 'none',
      at: now(),
      events: S.lastEvents,
    })
    /* ⭐ 2026-11-15 P2：采集层/快感知状态只读上报（面板排障用；没有就 null）。 */
    let captureState = null
    try { captureState = deps.capture?.state?.() || null } catch { captureState = null }
    let fastState = null
    try { fastState = deps.fast?.state?.() || null } catch { fastState = null }
    return {
      ok: true,
      current: S.current,
      scene: sceneForUi(S.lastScene),
      observation,
      events: Array.isArray(S.lastEvents) ? S.lastEvents.slice(0, 8) : [],
      /* ⭐ 她对主人的打法观察（P0 画像 + P1 说话节奏），面板可看。 */
      playstyle: playstyle.state(S.current?.id),
      recognition: S.current ? {
        subject: S.current.name, id: S.current.id,
        source: S.current.source, confidence: S.current.confidence,
        scene: sceneForUi(S.current.scene || S.lastScene),
      } : null,
      understanding: S.lastUnderstand ? {
        at: S.lastUnderstand.at, summary: S.lastUnderstand.summary,
        details: S.lastUnderstand.details || [], confidence: S.lastUnderstand.confidence,
        unsure: S.lastUnderstand.unsure || [],
        /* ⭐ 通用游戏状态（time/danger/vitals），面板可显示，也可被下游校验 */
        state: S.lastUnderstand.state || null,
        importance: S.lastUnderstand.importance ?? null,
        /* ⭐ 2026-11-15：playerIntent 保留旧 key；intent 是平滑后的 v2。 */
        playerIntent: S.lastUnderstand.player_intent || null,
        intent: S.lastUnderstand.player_intent || null,
        frameAgeMs: Number(S.lastUnderstand.frameAgeMs) || 0,
        stale: Boolean(S.lastUnderstand.stale),
      } : null,
      live: {
        on: Boolean(settings.liveOn), busy: S.liveBusy, last: S.lastUnderstand, lastSpoken: S.lastSpoken,
        emotion: { arousal: Number(S.arousal || 0), mood: S.lastMood?.mood || '', intensity: S.lastMood?.intensity ?? null },
        state: S.lastUnderstand?.state || null,
        capture: captureState,
        fast: fastState,
        stateOverride: (S.stateOverride && Number(S.stateOverride.until) > now()
          && S.stateOverride.subjectId === (S.current?.id || ''))
          ? { phase: S.stateOverride.phase, until: S.stateOverride.until, text: S.stateOverride.text || '' }
          : null,
        error: S.lastError,
      },
      /* ⭐ 2026-11-15 P2：顶层也放一份，client 里 game.capture / game.fast 都能读。 */
      capture: captureState,
      fast: fastState,
      /* ⭐ 自动攻略（2026-11-01 主人澄清）：这是**独立于吐槽**的一条线。
       *   面板只报“开没开 / 有没有在搜 / 上一条攻略是什么”，主人不用在这里查攻略。 */
      guide: {
        on: Boolean(settings.guideOn),
        busy: S.guideBusy,
        gapSec: Math.max(8, Math.min(120, Number(settings.guideGapSec) || 20)),
        lastAt: Number(S.lastGuide?.at || 0),
        last: S.lastGuide,
      },
      /* 气泡/语音是否允许——默认关；字幕吐槽走 gameChatter，不受它影响。 */
      bubble: Boolean(settings.gameBubble),
      /* 游戏陪伴的两个出口当前开没开：面板要说人话，不让主人猜 */
      outputs: (() => {
        try {
          const c = deps.cfg?.() || {}
          return {
            danmakuMode: String(c.petDanmakuMode || 'off'),
            /* 面板把两个出口分开报：普通游戏气泡/语音看 gameBubble，
             * 重要信息看 gameBroadcast；否则“语音 ✅”会骗人。 */
            voice: Boolean(c.petVoice) && Boolean(settings.gameBubble),
            broadcast: Boolean(c.petVoice) && Boolean(settings.gameBroadcast),
            bubble: Boolean(settings.gameBubble),
          }
        } catch { return { danmakuMode: 'off', voice: false } }
      })(),
      settings: {
        autoSearch: Boolean(settings.autoSearch),
        chatter: Boolean(settings.gameChatter),
        bubble: Boolean(settings.gameBubble),
        broadcast: Boolean(settings.gameBroadcast),
        /* ⭐ 2026-11-16：陪伴语音（平时也陪你说两句，10~15 秒一句）。 */
        voice: Boolean(settings.gameVoice),
        danmakuDensity: String(settings.danmakuDensity || 'shield'),
        lookGapSec: GAME_LOOK_GAP_SEC,
        guideGapSec: Math.max(8, Math.min(120, Number(settings.guideGapSec) || 20)),
      },
      subjects: subjectList.map((s) => ({
        ...s,
        /* 状态桥：只读地把游戏状态翻译给小鱼；旧字段 optimization 保留兼容 */
        bridge: optimizationMap[s.id] || optOf(s.id),
        optimization: optimizationMap[s.id] || optOf(s.id),
      })),
      /* ⭐ 状态桥：每游戏一张桥卡（状态/来源/字段/HUD 区域） */
      bridges: optimizationMap,
      optimizations: optimizationMap,
      /* 本地实时读的原始状态：状态/最后更新时间/各区域 OCR+颜色 */
      bridgeLive,
      prepare: {
        busy: Boolean(S.prepareBusy),
        paused: Boolean(S.bridgePaused),
        pending: (S.pendingPrepare && Number(S.pendingPrepare.until) > now())
          ? { id: S.pendingPrepare.id, until: S.pendingPrepare.until }
          : null,
      },
      profile: p ? {
        id: p.id, name: p.name, version: p.version, aliases: p.aliases,
        counts: { facts: p.facts.length, guides: p.guides.length, corrections: p.corrections.length, observations: p.observations.length },
        preset: { name: p.preset?.name || '', version: p.preset?.version || '', importedAt: p.preset?.importedAt || 0, sections: Object.keys(p.preset?.sections || {}).length },
        progress: p.progress,
      } : null,
      search: { busy: S.searchBusy, last: S.lastSearch },
      web: webSearch.state(),
      pending: S.pending,
      lastError: S.lastError,
    }
  }

  const listSubjects = () => store.list('game')
  const profileOf = (id) => store.get('game', id)
  const setAutoSearch = (on) => { settings.autoSearch = Boolean(on); saveSettings(); return settings.autoSearch }
  const setChatter = (on) => { settings.gameChatter = Boolean(on); saveSettings(); return settings.gameChatter }
  const setBubble = (on) => { settings.gameBubble = Boolean(on); saveSettings(); return settings.gameBubble }
  const setBroadcast = (on) => { settings.gameBroadcast = Boolean(on); saveSettings(); return settings.gameBroadcast }
  /* ⭐ 2026-11-16：陪伴语音开关（平静时也说话）。 */
  const setVoice = (on) => { settings.gameVoice = Boolean(on); saveSettings(); return settings.gameVoice }
  /* ⭐ 2026-11-12：游戏专区面板的「弹幕密度」。只认这四档，别的值不写。 */
  const setSetting = (key, value) => {
    if (key === 'danmakuDensity') {
      const v = String(value || '')
      if (!['low', 'normal', 'high', 'shield'].includes(v)) return { ok: false, error: '没有这个密度档' }
      settings.danmakuDensity = v
      saveSettings()
      return { ok: true, settings: state().settings }
    }
    return { ok: false, error: '没有这个设置项' }
  }
  const setProgress = (patch = {}) => {
    const p = currentProfile()
    if (!p) return { ok: false, error: '先确认游戏，再记进度' }
    return store.setProgress('game', p.id, patch)
  }
  const remember = ({ text, category = 'strategy', source = 'web' } = {}) => {
    const p = currentProfile()
    if (!p) return { ok: false, error: '先确认游戏，再记知识' }
    return store.upsertFact('game', p.id, {
      text: String(text || '').slice(0, 500), category, source,
      status: source === 'user' ? 'confirmed' : 'reference',
      confidence: source === 'user' ? 1 : 0.6, note: '从攻略回答/搜索保存',
    })
  }
  const previewPreset = (arg) => {
    // lazy import to keep this module's import graph small; preset parser is pure
    return import('./pet-preset.mjs?v=2').then((m) => m.parsePreset({ ...arg, typeHint: 'game' }))
  }
  const importPreset = async ({ id, filename, text } = {}) => {
    const m = await import('./pet-preset.mjs?v=2')
    const r = m.parsePreset({ filename, text, typeHint: 'game' })
    if (!r.ok) return r
    let pid = String(id || S.current?.id || '')
    if (!pid) {
      /* 主人可以先导入资料、以后再玩；用预设里的名字建一个游戏档案。 */
      const c = store.create('game', {
        name: r.preset.name, aliases: r.preset.aliases,
        version: r.preset.version,
        match: r.preset.match,
      })
      if (!c.ok) return c
      pid = c.entry.id
    }
    const p = store.get('game', pid)
    if (!p) return { ok: false, error: '游戏档案不存在' }
    store.setPreset('game', pid, r.preset)
    /* 预设里的匹配规则也写进档案，下次开游戏能自动认 */
    if (r.preset.match) {
      const q = store.get('game', pid)
      q.match.appIds = [...new Set([...(q.match.appIds || []), ...(r.preset.match.appIds || [])])]
      q.match.procs = [...new Set([...(q.match.procs || []), ...(r.preset.match.procs || [])])]
      q.match.titles = [...new Set([...(q.match.titles || []), ...(r.preset.match.titles || [])])]
      if (r.preset.aliases?.length) q.aliases = [...new Set([...(q.aliases || []), ...r.preset.aliases])]
      store.save('game', q)
    }
    return { ok: true, id: pid, preset: r.preset, preview: m.previewOf(r.preset) }
  }
  const exportProfile = (id) => store.exportProfile('game', id || S.current?.id || '')
  const backupProfile = (id) => store.backupProfile('game', id || S.current?.id || '')
  const deleteSubject = (id, confirm) => {
    if (String(confirm || '') !== 'DELETE') return { ok: false, error: '删除前请在确认框里输入 DELETE' }
    const r = store.removeSubject('game', id)
    if (r.ok && S.current?.id === id) {
      S.current = null
      /* 2026-11-05 审计：删的是当前游戏 ⇒ 它的常驻读屏桥也要停，
       *   不然 PowerShell 子进程还在每秒对前台窗口做 OCR/取色。 */
      try { screenBridge.stop() } catch { }
      stopCommentary('subject-deleted')
    }
    if (r.ok && id) { delete optimizations[id]; saveOptimizations() }
    return r
  }

  const tick = async () => {
    /* 自动攻略独立于「游戏陪伴」：只开攻略、不开吐槽时，也要自动看画面。
     * 两者都关才彻底停；但 gameChatter 单独开着时只做**启动检测**，不调用视觉。 */
    if (!settings.liveOn && !settings.guideOn && !settings.gameChatter) {
      stopFast()
      stopCommentary('off')
      return { skipped: 'off' }
    }
    /* 窗口扫描 5 秒一次即可；tick 本身 1 秒一拍，只做轻量判断。 */
    await refreshScene({ minMs: 5000 })
    const sc = S.lastScene
    if (!sc || sc.kind !== 'game') {
      stopFast()
      stopCommentary('not-game')
      return { skipped: 'not-game' }
    }
    /* 只有 gameChatter 开着时：refreshScene 已经完成了启动检测，不继续看图。 */
    if (!settings.liveOn && !settings.guideOn) {
      stopFast()
      stopCommentary('chatter-only')
      return { skipped: 'chatter-only' }
    }
    /* 只读刷新观察：让面板/后续事件检测拿到当前桥的通用结构；不影响看画面节奏。 */
    try { refreshObservation() } catch { }
    /* ⭐ 一键准备排队：主人在面板里点了准备，但游戏在后台 ⇒ 切回游戏后这一拍自动跑。
     *   只跑一次；过期就丢掉，不在后台偷截。 */
    if (S.pendingPrepare) {
      if (Number(S.pendingPrepare.until) <= now()) {
        S.pendingPrepare = null
      } else if (sameGameScene(S.fgScene, sc) && S.current?.id === S.pendingPrepare.id) {
        const pid = S.pendingPrepare.id
        S.pendingPrepare = null
        if (!S.prepareBusy) {
          void prepare(pid).catch((e) => log('一键准备异常：' + String(e?.message || e)))
        }
        return { started: 'prepare' }
      }
    }
    /* 自动攻略开着时，只有**游戏真在前台**才继续看/搜。主人切到桌面、浏览器或
     * 面板（游戏只是被挡在后面）⇒ 这一拍直接停，不抓、不搜、不发。 */
    if (settings.guideOn && S.fgScene && S.fgScene.kind !== 'game') {
      stopFast()
      stopCommentary('not-foreground')
      return { skipped: 'not-foreground' }
    }
    /* ⭐ 2026-11-15 P1：游戏前台且 live/guide 开着 ⇒ 快感知常驻跑（10fps）。
     *   退出前台/关闭时立刻停，别在后台空转抓屏。 */
    try {
      const fgIsGame = !S.fgScene || S.fgScene.kind === 'game'
      if (deps.fast && fgIsGame && (settings.liveOn || settings.guideOn)) {
        if (!deps.fast.isRunning?.()) deps.fast.start?.({ proc: String(sc.proc || ''), fps: 10 })
      } else if (deps.fast?.isRunning?.()) {
        deps.fast.stop?.()
      }
    } catch (e) { log('快感知启停失败：' + String(e?.message || e)) }
    /* 状态桥已就绪但读屏进程没在跑（插件重载/进程退出）⇒ 在前台游戏上重新拉起。 */
    try {
      const curOpt = S.current ? optOf(S.current.id) : null
      if (!S.bridgePaused && curOpt && curOpt.status === 'ready' && !screenBridge.isRunning()) {
        startBridgeFor(currentProfile(), curOpt, sc)
      }
    } catch { }
    /* ⭐⭐ 2026-11-16 主人：「为什么你还要在游戏里预设弹幕？」
     *   这里原来有一段「快层补位」：水库空了就从人格 game.cheer 抽一句罐头话填空窗。
     *   已整段删除 —— 游戏里只允许模型真的看到这一帧之后现编的台词。
     *   空窗期就安静等下一拍，不拿预设冒充她。 */
    /* ⭐ 2026-11-15 P1：自动 HUD 标定 —— 当前游戏还没 ready、真在前台、视觉空闲，
     *   每游戏 10 分钟最多尝试一次（用户不用再点“一键准备”）。 */
    try {
      if (S.current && sameGameScene(S.fgScene, sc) && !S.liveBusy && !S.prepareBusy && !S.bridgePaused) {
        const curOpt = optOf(S.current.id)
        if (curOpt.status !== 'ready') {
          const gid = S.current.id
          const lastTry = Number(S.autoPrepareAt[gid] || 0)
          if (now() - lastTry > 10 * 60 * 1000) {
            S.autoPrepareAt[gid] = now()
            log(`自动 HUD 标定：${S.current.name}（当前 ${curOpt.status}）`)
            void prepare(gid).catch((e) => log('自动标定异常：' + String(e?.message || e)))
            return { started: 'auto-prepare' }
          }
        }
      }
    } catch { }
    /* ⭐ 2026-11-12：看画面节奏也跟弹幕密度走 —— 满屏档 3 秒看一次，才能持续供弹幕；
     *   普通档保持 5 秒（省 token）。
     * 🔴 2026-11-16 实机「弹幕帧数好低」：实测渲染 59fps 满帧，缺的是**供料**。
     *   normal 档 5 秒一拍 × 每拍 3~4 句 ⇒ 实测只有 0.5 条/秒，观感就是"弹幕稀"。
     *   而模型本身只要 3~6 秒就回来，5 秒间隔里有一半时间在空等。
     *   ⇒ normal 收到 4 秒（≈1.2 条/秒），low 保持 5 秒省 token。
     *   ⚠️ 这只是**节奏**，不改每拍句数上限；真正的密度仍由「弹幕数量」档位决定。 */
    if (S.prepareBusy) return { skipped: 'prepare' }
    const density = String(settings.danmakuDensity || 'normal')
    const gapSec = gameLookGapSecFor(density)
    const gap = gapSec * 1000
    const lastStart = Number(S.lastLookStartedAt || 0)
    if (lastStart && now() - lastStart < gap) return { skipped: 'not-due' }
    return await understandNow({ reason: settings.liveOn ? 'game-live' : 'game-guide' })
  }

  /* ══ ⭐ 2026-11-15 聊天路的游戏攻略问答（主人：不玩了聊游戏她懵不懵）══
     chatAsk(q)  —— 「当前有游戏档案 + 问题像攻略问题」才真查一次 wiki；
                    否则返回 null，聊天照旧零开销。查不到也不编。
     chatBrief() —— 给聊天 system 的游戏档案简介（≤700 字），让"讨论"至少
                    站在已确认的知识上，而不是空口聊。 */
  const chatAsk = async (question) => {
    const t = String(question || '')
    const p = currentProfile()
    if (!p || !looksLikeGuideQuestion(t, p)) return null
    try {
      const r = await ask({ question: t, useSearch: true, refresh: false })
      return r && r.ok && r.answer ? { ok: true, answer: r.answer, sources: r.sources || [] } : null
    } catch { return null }
  }
  const chatBrief = () => {
    const p = currentProfile()
    if (!p) return ''
    const facts = (Array.isArray(p.facts) ? p.facts : [])
      .filter((f) => f && f.text && (f.status === 'confirmed' || f.source === 'user'))
      .slice(0, 6)
      .map((f) => '- ' + String(f.text).slice(0, 80))
    return [
      `当前游戏：${p.name}${p.version ? '（版本：' + p.version + '）' : ''}`,
      facts.length ? '主人确认过的知识（跟这个游戏有关的话优先按这些答）：\n' + facts.join('\n') : '',
    ].filter(Boolean).join('\n')
  }

  return {
    store, webSearch, state, tick, playstyle,
    refreshScene, identify, confirmCandidate, select, create,
    liveOn, setLive, guideOn, setGuide, understandNow, prepare, stopBridge, ask, correctFromChat, searchNow, guideSearch, fetchPage: (url) => webSearch.fetchPage({ url }), setAutoSearch, setChatter, setBubble, setBroadcast, setVoice, setSetting, setProgress, remember,
    chatAsk, chatBrief,
    /* ⭐ 2026-11-15：弹幕水库定时器必须能被模块销毁/游戏退出清掉。 */
    stopCommentary,
    dispose: () => { stopCommentary('dispose'); stopFast(); try { S.fastEventOff?.() } catch { } return true },
    listSubjects, profileOf, previewPreset, importPreset,
    exportProfile, backupProfile, deleteSubject,
    _S: S,
  }
}
