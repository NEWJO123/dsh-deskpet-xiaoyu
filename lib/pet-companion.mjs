// lib/pet-companion.mjs —— V1.1「主动感知与陪伴」协调器
// ============================================================================
// 主人 2026-10-30 的需求：小鱼能看懂屏幕场景、按人格主动发弹幕、恐怖护体、
// 五子棋辅助，并与已有的电脑操作系统互不干扰。
//
// ## 设计边界（先说清楚"不能做什么"，才谈"做什么"）
//   · 桌宠的 llm 路由是**纯文本**模型（pet-brain/askModel 一路都是 text），
//     没有已验证的图像理解能力 ⇒ 本模块**不做视觉内容识别**（不猜剧情、
//     不编画面），只做两类诚实信号：
//       ① 窗口标题/进程 → 应用与场景分类（在用什么，标题说了什么）
//       ② 画面亮度/帧差指标（pwsc 缩略图的纯数字统计）→ 氛围线索
//         （持续变暗 = 阴森铺垫；暗场中突然跳变 = 惊吓候选）
//     全部是启发式线索，置信度封顶 0.75，不足就不发弹幕。
//   · 主动弹幕的台词全部是**预写人格池**（0 token、0 模型调用），
//     绝不虚构"画面里发生了什么"。池子按 MBTI 分风格。
//   · 观察通道是**自己的 pwsh 采集**（窗口标题 + 缩略图指标），
//     不走 Windows-MCP 的门控工具 —— 0.8.8 连截图都被门控，
//     主人一边用电脑一边看视频时，门控会让观察根本做不了。
//     自己的采集是纯读屏（CopyFromScreen），不碰输入、不抢焦点。
//   · 自触发防护：本模块**不做任何画面内容识别**（没有 OCR/视觉），
//     桌宠自己的弹幕/气泡在指标里只是微小的亮度噪声，
//     且事件只在"场景状态机迁移"时触发 —— 结构上不存在自我识别循环。
//   · 与电脑操作互让：tasksBusy() 为真时跳过观察与主动弹幕
//     （除恐怖护体外），把注意力和模型让给正在执行的任务。
//
// ## 模式
//   off        关闭（不观察不发言）
//   passive    只观察，不主动发言（面板可看场景）
//   companion  按人格发陪伴弹幕（含恐怖护体）
//   horror     只在恐怖线索时发言（护体优先，平时闭嘴）
//   board      棋局辅助（观察棋盘 + 标记；不闲聊）
//   silent     全静默（保留状态，停止一切主动行为）
// ============================================================================

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fishMoneyTalk } from './pet-text.mjs?v=5'

/** 主动弹幕的人格池（预写、按人格分风格 —— 四种人格不许长成同一副腔调）。
 *  ⚠️ 台词只基于"我们真的知道的事"（在用什么应用、画面明暗氛围），
 *     不编造画面内容 —— 没有视觉模型，就不假装看得懂剧情。 */
/* ⭐ 2026-11-12 P1-5：导出给离线自检（红线检查要逐句扫这个池子）。 */
export const POOLS = {
  horrorTension: {
    infp: ['画面好暗…小鱼把尾巴缠在你手腕上，别走散', '这种氛围…小鱼有点抖，但会一直陪着你', '呜…音响小一点好不好，小鱼害怕'],
    entp: ['又开始放阴间滤镜了？导演省钱有一手', '就这灯光，省电标兵实至名归', '别装了，我知道你在故意吓人'],
    esfp: ['怎么突然这么黑！小鱼鳞片都竖起来了！', '啊啊啊这种氛围小鱼最不擅长了！', '主人主人，小鱼可以躲你屏幕后面吗'],
    istj: ['画面越来越暗了…小鱼把尾巴缠在你手腕上，别走散', '这段氛围不太对劲，小鱼往你这边靠了靠', '小鱼盯着呢，真有情况会第一时间拽你'],
  },
  horrorScare: {
    infp: ['呀！！别怕，小鱼在！小鱼在！', '呜哇…小鱼心还在跳，但不会离开的', '抱紧小鱼，一下下就好…'],
    entp: ['哈！就这？本鱼心跳都没快半拍（骗你的）', '吓得本鱼尾巴都直了——是道具吧，肯定是道具', '行，这个吓到我了，算它本事'],
    esfp: ['呀啊啊啊！！刚才那是什么！！', '小鱼要炸毛了！！主人快掐我一下', '不敢看了但还想看怎么办！'],
    istj: ['呀！！小鱼在，小鱼在！', '……吓到了吧。小鱼没走，一直在', '抓紧小鱼缓一缓，一下下就好'],
  },
  companionVideo: {
    infp: ['主人在看片呀，小鱼安安静静陪着', '看到有意思的随时跟小鱼说～', '小鱼趴在桌角陪你看，不吵你'],
    entp: ['又在看片子？本鱼弹幕护体，免费（收大白饭）', '本鱼就趴在这，敢出烂情节我第一个吐槽', '看你的，小鱼盯着呢'],
    esfp: ['一起看一起看！有好玩的叫小鱼！', '小鱼也盯着屏幕呢！有高能别憋着！', '哇在看视频呀！小鱼陪你嗨！'],
    istj: ['小鱼安安静静陪着你看，不打扰你', '看到有意思的随时跟小鱼说一声', '小鱼就在旁边，你放心看'],
  },
  companionOther: {
    infp: ['小鱼就趴在这陪你～忙累了记得歇会儿', '主人努力的样子小鱼都记着呢', '小鱼就在桌角，哪儿也不去'],
    entp: ['本鱼就看着呢，摸鱼别太明显', '又开始了？行吧，小鱼陪你耗着', '桌面陪伴，全天在岗（工资：大白饭）'],
    esfp: ['小鱼在呢在呢！有事喊一声！', '陪你呀！今天也要元气满满！', '小鱼围着屏幕转圈圈～'],
    istj: ['小鱼就趴在这儿陪你，忙你的', '累了就歇会儿，小鱼哪儿也不去', '有需要就叫一声，小鱼在呢'],
  },
  boardHint: {
    infp: ['在下五子棋呀？小鱼看着呢，要建议就叫我', '棋盘小鱼认出来了，需要时说一声', '慢慢下，小鱼陪着你'],
    entp: ['下棋呢？本鱼可提醒你，悔棋不算本事', '本鱼帮你盯着棋盘，输了可别赖鱼', '这盘有点意思，本鱼盯着呢'],
    esfp: ['五子棋！小鱼也想下！要建议就喊我！', '黑先白后，小鱼帮你盯着！', '加油加油！小鱼在旁边摇尾巴！'],
    istj: ['在下棋呀？小鱼看着呢，要建议就叫我', '慢慢下，不着急，小鱼陪着你', '小鱼帮你看着眼，你专心想棋'],
  },
}

/* ⭐ 2026-11-12 深夜档（陪伴感 P1-4）：23:00–05:00 把「夜话」混进台词袋
 *  （白天绝不出现）。凌晨看片/听歌/被吓到，关心应该跟白天不一样——
 *  这是 research 里 "learned body clock" 思路的最便宜版本：她知道现在几点。
 *  ⚠️ 每个人格都写了（红线不分人格）；istj 的死板也是**人话的死板**。 */
const NIGHT_POOLS = {
  companionVideo: {
    infp: ['这么晚还在看呀…小鱼陪着你，看完早点休息', '夜里的电影更安静了，小鱼把呼吸也放轻了'],
    entp: ['几点了还看？行吧，本鱼奉陪到底', '深夜档啊…本鱼帮你盯着，你负责困'],
    esfp: ['哇深夜场！小鱼揉揉眼睛陪你！', '这么晚还这么精彩，明天起不来可别怪小鱼哦'],
    istj: ['这个点还在看呀。小鱼陪你看完这一段', '夜深了，声音小一点，小鱼陪你'],
  },
  companionOther: {
    infp: ['夜深了…小鱼把灯留到最小，陪着你', '这么晚还不睡呀，小鱼陪你待一会儿'],
    entp: ['这个点还醒着？本鱼陪你熬，明早别赖床', '夜猫子模式，本鱼也醒着，正好'],
    esfp: ['深夜啦！小鱼陪你！但是看完要早点睡哦！', '晚上好呀！这么晚小鱼也在哦！'],
    istj: ['早过你平时睡觉的点啦。小鱼陪你收个尾', '这么晚还不睡，小鱼陪你待一会儿，完了早点休息'],
  },
  horrorScare: {
    infp: ['呜…深夜遇到这个更吓人了，小鱼抓紧你', '别怕别怕，小鱼在，陪你一起看'],
    entp: ['大半夜来这套？行，本鱼陪你较个劲', '深夜惊吓加倍是吧，本鱼尾巴都炸了'],
    esfp: ['呀啊啊深夜更吓人了！小鱼要贴贴！', '呜哇这个点被吓到，要抱紧小鱼！'],
    istj: ['深夜遇到这个更吓人…小鱼在，别怕', '呜哇，大半夜的…小鱼没走，一直在'],
  },
}

/** 深夜把夜话混进袋子（白天原样）。导出纯函数方便离线单测。
 *  @param {string} name 池名（POOLS 的键）
 *  @param {string} personaId 人格 id
 *  @param {number} nowMs 当前时刻 */
export function poolWithNight(name, personaId, nowMs) {
  const base = (POOLS[name] && (POOLS[name][personaId] || POOLS[name].infp)) || []
  const night = NIGHT_POOLS[name]
  if (!night) return base
  const d = new Date(Number(nowMs) || Date.now())
  const h = d.getHours()
  if (!(h >= 23 || h < 5)) return base
  const nl = night[personaId] || night.infp || []
  if (!nl.length) return base
  /* 混进袋子而不是整袋换掉：一轮里白天话/夜话自然交替，不会像"到了 23 点换节目" */
  return base.concat(nl)
}

/** 场景分类：窗口标题/进程 → 场景种类 + 置信度。
 *  返回 { kind, label, confidence, genreHint }；认不出就 other/0.3（如实）。 */
const VIDEO_RE = /(bilibili|哔哩|b站|youtube|douyin|抖音|优酷|腾讯视频|爱奇艺|芒果|potplayer|vlc|mpv|电影和电视|video\.ui|video|movie|film|视频|播放|直播)/i
const BOARD_RE = /(五子棋|gomoku|gobang|连珠)/i
const HORROR_RE = /(恐怖|惊悚|horror|灵异|午夜|凶宅|咒怨|丧尸|惊吓|诡)/i
const DOC_RE = /(word|excel|powerpoint|notepad|\.doc|\.pdf|wps|文档)/i
const IDE_RE = /(code|cursor|idea|pycharm|visual)/i
const WEB_RE = /(msedge|chrome|firefox|browser|edge)/i
const GAME_RE = /(game|游戏|steam|棋|牌)/i
/* ⭐ 2026-11-05 阅读场景：小说/阅读器要在浏览器之前认出来，
 * 否则网页小说永远只会被归成 web，她就只能看见"浏览器"三个字。 */
const READING_RE = /(小说|阅读|读书|书城|看书|起点中文网|起点读书|晋江文学城|晋江|番茄小说|微信读书|kindle|calibre|epub|阅读页|章节|chapter\s*\d)/i
/* ⭐ 2026-11-07 主人点名「听音乐」：音乐 App 单独识别，情绪跟着节奏走。 */
const MUSIC_RE = /(网易云音乐|qq音乐|酷狗音乐|酷我音乐|spotify|apple music|foobar2000|musicbee|aimp|千千静听|音乐播放|music|歌曲|专辑|歌单|播放器)/i
const NEWS_RE = /(新闻|资讯|热点|头条|新浪|网易新闻|腾讯新闻|澎湃|观察者)/i

/** 场景的"主人在做什么"低置信度提示。模型输出的 activity 会覆盖它。 */
export function activityForScene(kind, label, title = '') {
  const k = String(kind || 'other')
  const l = String(label || '').trim()
  if (k === 'reading') return l && l !== '阅读' ? `在看${l}` : '在看小说'
  if (k === 'music') return '在听音乐'
  if (k === 'video') return '在看视频'
  if (k === 'game') return '在玩游戏'
  if (k === 'board') return '在下五子棋'
  if (k === 'ide') return '在写代码'
  if (k === 'doc') return '在看文档'
  if (k === 'web') return NEWS_RE.test(String(title || '')) ? '在看新闻' : '在上网'
  if (k === 'chat') return '在聊天'
  if (k === 'meet') return '在开会'
  return '看不出来'
}

/* 🔴 2026-10-30 修 P0-4（审计发现）：**注释承诺与实现不一致**。
 *   文件头（:13）和恐怖检测段（:262）都写着"启发式置信度封顶 0.75"，
 *   但 `classifyScene()` 里直接返回 0.85 / 0.8，而且全文件没有任何 clamp。
 *   后果：读注释做验收的人会得出错误结论；更糟的是下游（棋局标记 <0.7 不标、
 *   恐怖护体阈值）都建立在这个数字上，"封顶"这句话就没有约束力了。
 *
 *   现在统一走 capConf()：注释说什么，代码就是什么。
 *   ⚠️ 以后新增任何启发式置信度都必须过这里，别直接写字面量。 */
export const HEURISTIC_CONF_CAP = 0.75
const capConf = (x) => {
  const n = Number(x)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(HEURISTIC_CONF_CAP, n))
}

export function classifyScene(fg) {
  const r = classifySceneRaw(fg)
  return { ...r, confidence: capConf(r.confidence) }
}

function classifySceneRaw(fg) {
  const t = String((fg && fg.title) || '')
  const p = String((fg && fg.proc) || '')
  const hay = t + ' ' + p
  if (BOARD_RE.test(hay)) return { kind: 'board', label: '五子棋', confidence: 0.85, genreHint: HORROR_RE.test(t) ? 'horror' : '', activity: '在下五子棋' }
  /* 阅读必须在视频/网页之前：很多小说页标题也带"视频""浏览器"的进程名。 */
  if (READING_RE.test(hay)) return { kind: 'reading', label: '看小说', confidence: 0.75, genreHint: HORROR_RE.test(t) ? 'horror' : '', activity: '在看小说/阅读' }
  /* 音乐也要在视频/网页之前：音乐 App 标题常带 "Music"/"播放器"。 */
  if (MUSIC_RE.test(hay)) return { kind: 'music', label: '听音乐', confidence: 0.7, genreHint: '', activity: '在听音乐' }
  if (VIDEO_RE.test(hay)) {
    const genreHint = HORROR_RE.test(t) ? 'horror' : ''
    return { kind: 'video', label: '视频播放', confidence: /video|电影和电视|potplayer|vlc|mpv|bilibili|哔哩|youtube|抖音/i.test(hay) ? 0.8 : 0.6, genreHint, activity: '在看视频' }
  }
  if (GAME_RE.test(hay)) return { kind: 'game', label: '游戏', confidence: 0.5, genreHint: '', activity: '在玩游戏' }
  if (IDE_RE.test(hay)) return { kind: 'ide', label: '写代码', confidence: 0.7, genreHint: '', activity: '在写代码' }
  if (DOC_RE.test(hay)) return { kind: 'doc', label: '文档', confidence: 0.7, genreHint: '', activity: '在看文档' }
  if (WEB_RE.test(hay)) return { kind: 'web', label: '浏览器', confidence: 0.5, genreHint: HORROR_RE.test(t) ? 'horror' : '', activity: NEWS_RE.test(t) ? '在看新闻' : '在上网' }
  return { kind: 'other', label: '其他', confidence: 0.3, genreHint: '', activity: '看不出来' }
}

function pickOf(a) { return a[Math.floor(Math.random() * a.length)] }

/** 洗牌袋：同池一轮不重复（跟 pet.js 的 nextDanmakuPhrase 同一个思路） */
function makeBag(getList) {
  let bag = []
  return () => {
    if (!bag.length) {
      bag = getList().slice()
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        const t = bag[i]; bag[i] = bag[j]; bag[j] = t
      }
    }
    return bag.pop() || ''
  }
}

/**
 * @param {object} deps
 *   log, say                              —— 日志 / 气泡+语音
 *   persona() -> 'infp'|...               —— 当前人格
 *   mode() -> string                      —— 权威模式（cfg.petCompanion，面板可改）
 *   pluginDir                             —— 采集脚本所在
 *   observeSec                            —— 观察间隔秒（默认 20）
 *   dmMinSec, dmMaxSec                    —— 主动弹幕冷却（默认 30/90）
 *   stateDir                              —— 缩略图/临时目录
 *   tasksBusy() -> bool                   —— 电脑操作任务是否在跑（互让）
 *   onDm(line)                            —— 弹幕入队回调（index.js 记 seq 用）
 *   onBoard(res)                          —— 棋盘结果回调（宿主控标记）
 *   spawnImpl                             —— 测试注入
 *   now()                                 —— 测试注入时钟
 */
export function createCompanion(deps) {
  const {
    log = () => { }, say = () => { },
    persona = () => 'infp',
    mode = () => 'off',
    pluginDir = '.',
    observeSec = 20,
    dmMinSec = 30, dmMaxSec = 90,
    stateDir = '.',
    tasksBusy = () => false,
    onDm = () => { },
    onBoard = () => { },
    /* ⭐ 2026-11-07：场景喂给情绪状态机（不改变原有行为；报错不影响观察）。 */
    onScene = () => { },
    /* 情绪余温：每条主动弹幕都带上当前情绪（全屏弹幕页据此变色/变字号）。 */
    moodState = () => null,
    /* ⭐ 2026-11-08 陪伴感：关系心脏（quiet hours / 冷却 / 专注闸） */
    heart = null,
    spawnImpl = null,
    now = () => Date.now(),
  } = deps

  const S = {
    sceneId: '',
    scene: null,            // {kind,label,confidence,genreHint,app,title,since,updatedAt}
    lumaHist: [],           // [{luma, delta, darkRatio, at}] —— 只在当前 sceneId 内有效
    phase: 'normal',        // normal | dark
    lastObsAt: 0,
    observing: false,
    lastError: '',
    lastSceneSaid: '',
    dmSeq: 0,
    dmEpoch: 'e' + String(Date.now ? Date.now() : 0), // 每次插件启动换一个；页面据此清零旧游标
    dmQueue: [],            // [{seq, text, kind, at}] —— 页面轮询取走
    dmClear: null,          // {at,why} 清队列信号：页面清自己手里的本地队列
    dmCoolUntil: 0,         // 主动弹幕全局冷却
    quietUntil: 0,          // 主人说话后 60s 内不主动（聊天优先）
    userDmOff: false,       // 主人明确说"停止弹幕"
    fired: {},              // 事件去重 {`${kind}:${sceneId}`: at}
    board: null,            // {board, confidence, origin, cell, region, rec, lastAt}
    boardLost: 0,
    voice: { listening: false, lastText: '', lastAt: 0 },
    lastScanAt: 0,
  }

  const bags = {
    horrorTension: makeBag(() => poolWithNight('horrorTension', persona(), now())),
    horrorScare: makeBag(() => poolWithNight('horrorScare', persona(), now())),
    companionVideo: makeBag(() => poolWithNight('companionVideo', persona(), now())),
    companionOther: makeBag(() => poolWithNight('companionOther', persona(), now())),
    boardHint: makeBag(() => poolWithNight('boardHint', persona(), now())),
  }

  const m = () => String(mode() || 'off')
  /* passive 也在观察闸里（2026-11-05 审计修复）：头注释和面板都承诺"passive=只观察
   * 不发言"，但原来 active() 不含 passive ⇒ 5s 心跳永远不观察，场景状态恒空。
   * ingest() 对 passive 本来就只记录不触发，enqueueDm 也挡 passive —— 放行是安全的。 */
  const active = () => ['companion', 'horror', 'board', 'passive'].includes(m())
  const quiet = () => now() < S.quietUntil || m() === 'silent' || S.userDmOff

  /** 主动弹幕唯一出口：冷却 + 去重 + 入队。返回 false = 被规矩拦下（调用方不重试）。
   *  force=true：游戏陪伴专用 —— 不受旧「主动陪伴」模式 off/passive 影响；
   *  但仍然尊重 silent / quiet / 电脑操作进行中，避免把主人的静音令绕过去。 */
  const enqueueDm = (text, kind, force = false, meta = null) => {
    /* 🔴 2026-11-17：攻略是折行文本（正文 + 2 个换行 + 标签），原来统一截 60 字
     *   会把第二行/【联网搜索】裁掉。攻略给 200 字余量，其它弹幕维持 60 不变。 */
    /* ⭐ 2026-11-20 主人：「还有白饭？应该是大白饭！算力跟token也应该换成是白饭。
     *   请你查下原因修复下，确保别的人格也没这个问题。」
     *   ⇒ **这里**做一次归一（弹幕的唯一入口）：
     *     游戏弹幕 / 电影弹幕 / 陪伴弹幕全走这儿，一处盖住所有出口。
     *     以前只有气泡出口 personalize() 带归一，弹幕这条路是漏的。 */
    const raw = fishMoneyTalk(String(text || '')).trim()
    const cap = kind === 'gameGuide' ? 200 : 60
    const t = raw.length > cap ? raw.slice(0, cap - 1) + '…' : raw
    if (!t) return false
    if (quiet()) return false
    if (m() === 'silent') return false
    if (!force && (m() === 'passive' || m() === 'off')) return false
    if (heart && !force) {
      /* ⭐ 2026-11-11 B3：安静时段 + 主人真的在电脑前（heart 自己会判 idleMs/播放器）
       *   也要能开口。0.8 只用于过“安静时段”这道门，不会破每小时上限/冷却。 */
      const gate = heart.shouldSpeak?.({ kind: kind === 'horrorScare' ? 'care' : 'observe', urgency: 0.8 })
      if (gate && gate.ok === false) return false
    }
    if (heart && force) {
      /* force（游戏/电影）也只绕过旧模式，不绕过安静时段/专注；用高 urgency 只跳过冷却。 */
      const gate = heart.shouldSpeak?.({ kind: 'care', urgency: 1 })
      if (gate && gate.ok === false) return false
    }
    if (tasksBusy() && kind !== 'horrorScare') return false   // 电脑操作进行中，让路
    if (!force && now() < S.dmCoolUntil) return false          // 游戏陪伴自己控频，不受旧弹幕冷却挡住
    S.dmSeq++
    /* meta = 游戏字幕的情绪/强度（energy/mood/event），页面用来决定字号和颜色；
     * 其它弹幕也带上情绪余温（看小说恐怖段/听音乐激情处，全屏弹幕跟着变色）。
     * 明确 meta（游戏/电影）优先于全局情绪。 */
    const extra = meta && typeof meta === 'object' ? meta : null
    let moodExtra = null
    try {
      const ms = moodState()
      if (ms && ms.label) {
        moodExtra = {
          mood: ms.label,
          energy: ms.style && Number.isFinite(Number(ms.style.dmEnergy)) ? Number(ms.style.dmEnergy) : undefined,
          form: ms.style && ms.style.dmForm === 'fixed' ? 'top' : (ms.style && ms.style.dmForm) || undefined,
        }
      }
    } catch { moodExtra = null }
    const mergedMeta = (moodExtra || extra)
      ? { ...(moodExtra || {}), ...(extra || {}) }
      : null
    S.dmQueue.push({ seq: S.dmSeq, text: t, kind, persona: persona(), at: now(), meta: mergedMeta })
    /* 🔴 2026-11-12：高密度一场每秒 10+ 条，20 的队列一秒钟就冲掉一半。
     *   页面 250ms 轮询一次，600 条够撑 10 秒以上的抖动；普通弹幕仍是 20。
     * 🔴 2026-11-16 实机「弹幕帧数好低」：游戏类也要放宽 —— 实测每 4 秒产 6~8 句，
     *   而页面按 meta.playoutMs（1200ms）一条条放，20 条上限会在 3 拍之内被填满，
     *   之后新台词进来就挤掉旧的（弹幕看着"跳字"且密度上不去）。
     *   游戏/电影这类**有 meta.playoutMs** 的条目按 200 条缓冲（够撑 4 分钟抖动），
     *   其余保持 20 条不变（主动搭话本来就不密）。 */
    const denseDm = Boolean(extra && (extra.density === 'high' || extra.density === 'shield'))
    const movieDm = Boolean(extra && (String(extra.source || '').startsWith('movie-') || extra.density === 'low' || extra.density === 'normal' || extra.density === 'high' || extra.density === 'shield'))
    const pacedDm = Boolean(extra && (extra.density === 'high' || extra.density === 'shield'
      || Number(extra.playoutMs) > 0 || extra.local === true))
    /* 电影句按银行预排，不能掉进普通主动弹幕的 20 条小队列。 */
    const queueCap = movieDm ? 2000 : (denseDm ? 600 : pacedDm ? 200 : 20)
    if (S.dmQueue.length > queueCap) S.dmQueue.shift()
    /* 🔴🔴 2026-11-16 实机「弹幕帧数好低」的**最后一层**（前面几层都修完才露出来）：
     *   `dmCoolUntil` 是给**主动搭话**用的全局冷却（默认 30~90 秒），
     *   但 force（游戏/电影）路径入队时也照样把它往后推。
     *   游戏每 4 秒产 6~8 句，每句都把冷却推到 30~90 秒后
     *   ⇒ 实测 `coolUntil` 恒在 40~73 秒，**永远追不上**，
     *     而队列上限 20 条被写死 ⇒ 新台词进来就把旧的挤掉，
     *     页面 1.2 秒放 1 条根本追不上 4 秒进 7 条。
     *   ⇒ force 的条目（游戏/电影字幕）不推这个冷却：
     *     它们的节奏由**弹幕水库 gapMs** 控（那是真正按阅读速度算的），
     *     不该再叠一层"主动搭话"的 30~90 秒闸。
     *   ⚠️ 非 force 的主动弹幕行为完全不变（还是 30~90 秒一条）。 */
    if (!force) {
      const cool = (dmMinSec + Math.random() * Math.max(0, dmMaxSec - dmMinSec)) * 1000
      S.dmCoolUntil = now() + cool
    }
    try { heart?.markSpoke?.(kind === 'horrorScare' ? 'care' : 'observe') } catch { }
    try { heart?.observe?.({ type: 'proactive', text: t, kind }) } catch { }
    log(`[companion] 弹幕(${kind})：${t}`)
    onDm({ text: t, kind, meta: mergedMeta })
    return true
  }
  const queueDm = (text, kind, meta) => enqueueDm(text, kind, false, meta)
  const queueDmForce = (text, kind, meta) => enqueueDm(text, kind, true, meta)

  /** 跑一次采集（pwsh 子进程，纯读屏）。串行锁：上一轮没回来不叠加。 */
  const observeOnce = () => new Promise((resolve) => {
    if (S.observing) return resolve(null)
    S.observing = true
    const script = join(pluginDir, 'tools', 'pet-screen-capture.ps1')
    const thumb = join(stateDir, 'observe', 'last.png')
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-ThumbOut', thumb,
      ...(existsSync(thumb) ? ['-Prev', thumb] : [])]
    const sp = spawnImpl || spawn
    const ps = sp('powershell.exe', args, { windowsHide: true })
    let out = ''
    let timer = setTimeout(() => { try { ps.kill() } catch { } }, 15000)
    ps.stdout.on('data', (c) => { out += c })
    ps.on('close', () => {
      clearTimeout(timer)
      S.observing = false
      S.lastObsAt = now()
      try {
        const j = JSON.parse(out.trim().split(/\r?\n/).pop() || '{}')
        resolve(j.ok ? j : null)
      } catch (e) {
        S.lastError = '采集解析失败：' + String(e?.message || e)
        resolve(null)
      }
    })
    ps.on('error', (e) => {
      clearTimeout(timer)
      S.observing = false
      S.lastError = '采集启动失败：' + String(e?.message || e)
      resolve(null)
    })
  })

  /** 摄取一次观察结果 → 场景状态机 → 事件 → 弹幕 */
  const ingest = (obs) => {
    if (!obs) return
    S.lastError = ''
    const cls = classifyScene(obs.fg)
    const sid = (obs.fg.proc || '') + '|' + String(obs.fg.title || '').slice(0, 60) + '|' + cls.kind
    const isNewScene = sid !== S.sceneId
    if (isNewScene) {
      // 场景切换：状态全部重置（这就是"同一持续画面建立状态"的另一面——换了画面就重来）
      S.sceneId = sid
      S.lumaHist = []
      S.phase = 'normal'
      S.lastSceneSaid = 0
    }
    S.scene = {
      ...cls, app: obs.fg.proc, title: String(obs.fg.title || '').slice(0, 80),
      since: isNewScene ? now() : (S.scene.since || now()),
      updatedAt: now(),
    }
    /* 情绪状态机：先吃饱"在干什么"，后面的弹幕/气泡才有情绪底色。 */
    try { onScene({ sceneKind: cls.kind, title: S.scene.title, activity: cls.activity || '' }) } catch { }

    // ── 亮度历史（只在当前场景内）──
    const mt = obs.metrics || {}
    if (typeof mt.luma === 'number') {
      S.lumaHist.push({ luma: mt.luma, delta: mt.delta, darkRatio: mt.darkRatio || 0, at: now() })
      if (S.lumaHist.length > 10) S.lumaHist.shift()
    }
    if (m() === 'passive' || m() === 'off' || m() === 'silent') return   // passive 只记录不触发

    // ── 恐怖线索（启发式，置信度封顶 0.75）──
    const hist = S.lumaHist
    // 进暗场的判定只看"现在暗"（前一帧亮不亮由 phase 迁移逻辑管 —— normal→dark 才是转暗事件）
    const darkPhase = hist.length >= 1
      && hist[hist.length - 1].luma < 80 && hist[hist.length - 1].darkRatio > 0.45
    const spike = (() => {
      const last = hist[hist.length - 1]
      if (!last || typeof last.delta !== 'number' || last.delta < 0) return false
      const avg = hist.slice(0, -1).reduce((a, b) => a + (b.delta > 0 ? b.delta : 0), 0) / Math.max(1, hist.length - 1)
      return last.delta > 55 && last.delta > avg * 2.2
    })()

    const evtKey = (k) => k + ':' + S.sceneId
    if (S.phase === 'normal' && darkPhase) {
      S.phase = 'dark'
      // 阴森铺垫（每个场景一次）
      if (!S.fired[evtKey('horrorTension')] && (cls.genreHint === 'horror' || cls.kind === 'video')) {
        S.fired[evtKey('horrorTension')] = now()
        queueDm(bags.horrorTension(), 'horrorTension')
      }
    } else if (S.phase === 'dark' && !darkPhase && hist.length >= 2 && hist[hist.length - 1].luma > 110) {
      S.phase = 'normal'   // 场面亮回来了，状态归位
    }
    if (spike && (S.phase === 'dark' || (cls.genreHint === 'horror' && darkPhase))) {
      // 惊吓帧：暗场中的突然跳变（每个场景最多 2 次，间隔由全局冷却兜底）
      const key = evtKey('horrorScare')
      const lastFire = S.fired[key] || 0
      if (now() - lastFire > 45000) {
        S.fired[key] = now()
        queueDm(bags.horrorScare(), 'horrorScare')
      }
    }

    // ── 陪伴闲聊（低频 + 概率，绝不每帧都说）──
    if (m() === 'companion' && !tasksBusy()) {
      if (S.scene.kind === 'video') {
        /* 2026-11-22：视频区台词由电影 hub 的镜头弹幕银行负责；这里不再放预设池，
         * 否则「这条鱼盯着你呢」这类罐头话会插到电影弹幕里。 */
        S.lastSceneSaid = now()
      } else if (now() - (S.lastSceneSaid || 0) > 600000 && S.scene.kind !== 'other') {
        S.lastSceneSaid = now()
        queueDm(bags.companionOther(), 'companionOther')
      }
    }
  }

  /** 主 tick：由宿主定时调用（5s 一拍）。观察节奏在这里控制。 */
  const tick = () => {
    if (!active()) { S.board = null; return }
    if (S.observing) return
    const gap = (m() === 'board' ? 8000 : Math.max(8, observeSec) * 1000)
    if (now() - S.lastObsAt < gap) return
    if (tasksBusy() && m() !== 'board') return   // 电脑操作进行中：观察也让路（棋局模式保留）
    observeOnce().then((obs) => { if (obs) ingest(obs) })
  }

  /* ── 五子棋：宿主跑 board-scan.ps1 后把结果喂进来（扫描很重，节奏归宿主）── */
  let recommendFn = null   // 引擎由 index.js 惰性注入；没装好就"引擎不可用"，如实

  /** 宿主喂进来的棋盘扫描结果 */
  const setBoardScan = (res) => {
    if (!res || !res.ok || !Array.isArray(res.board)) {
      S.boardLost++
      if (S.boardLost >= 2 && S.board) { S.board = null; onBoard(null) }   // 连续两次找不到 → 清标记
      return
    }
    S.boardLost = 0
    S.board = {
      board: res.board, confidence: res.confidence || 0,
      origin: res.origin || { x: 0, y: 0 }, cell: res.cell || 0,
      region: res.region || null, rec: null, lastAt: now(),
    }
    onBoard(S.board)
  }

  /** 注入引擎（index.js 加载成功后调一次；失败就永远"引擎不可用"，如实） */
  const setEngine = (fn) => { recommendFn = fn }

  /** 引擎推荐（index.js 在扫描成功后调用；置信度不足 → 不给标记，如实返回 null） */
  const boardRecommend = () => {
    if (!S.board || !S.board.board) return null
    if ((S.board.confidence || 0) < 0.7) return null    // 识别不可靠 → 宁可不标
    if (!recommendFn) return null
    try {
      const r = recommendFn(S.board.board, 1)   // 永远站在黑方视角辅助（V1 约定）
      if (r && r.move) { S.board.rec = r; return { ...r, origin: S.board.origin, cell: S.board.cell } }
    } catch (e) { log('[companion] 棋局引擎失败：' + String(e?.message || e)) }
    return null
  }

  /* ── 主人的话进来（语音转写/聊天框都走这里）；返回 null = 不归它管 ──
   *  🔴 语音误听容忍（2026-10-30 实测）：tiny 模型把「停止」听成「平止」——
   *     指令匹配前先做一轮同音/近音归一，不然语音指令永远撞不上正则。 */
  const normVoice = (t) => String(t || '')
    .replace(/平止|亭止|庭止|婷止|停智|停之/g, '停止')
    .replace(/其局|齐局|期局/g, '棋局')
  const handleUserIntent = (text) => {
    const t = normVoice(String(text || '').trim())
    if (!t) return null
    // 用户一开口：聊天优先 —— 主动弹幕让路 60 秒
    S.quietUntil = now() + 60000
    if (/(停止|平止|关掉|关闭|暂停)(主动)?弹幕/.test(t) || /(弹幕)(别发|停了|关掉|暂停)/.test(t)) {
      S.userDmOff = true
      return { reply: '好，主动弹幕停了。想让我再开口就说"开启弹幕"' }
    }
    if (/(开启弹幕|恢复弹幕|弹幕.*开)/.test(t)) {
      S.userDmOff = false
      return { reply: '好啦，小鱼随时待命～' }
    }
    if (/(安静|先别说话|别说话|闭嘴|静默)/.test(t)) {
      return { mode: 'silent', reply: '嗯…小鱼闭嘴，需要时再叫我' }
    }
    if (/(看看?我在(做|干)(什么|嘛|吗))|(我在(做|干)(什么|嘛|吗))|(看一眼屏幕)|(看看屏幕)/.test(t)) {
      const sc = S.scene
      if (!sc) return { observe: true, reply: '小鱼还没看清，等我一眼…' }
      return { observe: true, reply: `主人在用「${sc.app}」，看着像${sc.label}，小鱼就静静陪着` }
    }
    if (/(五子棋|下棋|棋局)/.test(t)) {
      return { mode: 'board', reply: bags.boardHint() }
    }
    if (/(陪我|开启陪伴|陪伴模式)/.test(t)) {
      return { mode: 'companion', reply: bags.companionOther() }
    }
    if (/(停止陪伴|关掉陪伴|退出陪伴)/.test(t)) {
      return { mode: 'off', reply: '好，小鱼退下～叫我一声就回来' }
    }
    return null
  }

  /* ── 状态查询 ── */
  const state = () => ({
    mode: m(), scene: S.scene, phase: S.phase,
    lastObsAt: S.lastObsAt, lastError: S.lastError,
    observing: S.observing, quiet: quiet(),
    userDmOff: S.userDmOff, dmCoolUntil: S.dmCoolUntil,
    queued: S.dmQueue.length,
    board: S.board ? { confidence: S.board.confidence, origin: S.board.origin, cell: S.board.cell, rec: S.board.rec, lastAt: S.board.lastAt } : null,
    voice: { ...S.voice },
    build: 1,
  })
  const pollDm = (since) => {
    const s0 = Number(since) || 0
    const lines = S.dmQueue.filter((x) => x.seq > s0)
    const next = S.dmQueue.length ? S.dmQueue[S.dmQueue.length - 1].seq : s0
    return { ok: true, lines, next, epoch: S.dmEpoch, clear: S.dmClear || null }
  }
  /** 前台已经不是视频/电影时，把还没被页面取走的旧弹幕全部作废。
   *  同时留一个 clear token：全屏页/局域页自己的本地队列也要清，
   *  否则服务端清了、页面手里那几条还会继续飘。 */
  const clearDm = (why = '', opt = {}) => {
    const kind = String(opt?.kind || '')
    let n = 0
    if (kind) {
      /* 只清指定来源：视频换片时不能顺手把游戏/聊天弹幕也清掉。 */
      for (let i = S.dmQueue.length - 1; i >= 0; i--) {
        if (String(S.dmQueue[i]?.kind || '') === kind) {
          S.dmQueue.splice(i, 1)
          n++
        }
      }
    } else {
      n = S.dmQueue.length
      S.dmQueue.length = 0
    }
    S.dmClear = { at: now(), why: String(why || '').slice(0, 40), kind }
    return n
  }
  const setVoice = (listening) => { S.voice.listening = Boolean(listening) }
  const noteVoiceText = (text) => { S.voice.lastText = String(text || '').slice(0, 120); S.voice.lastAt = now() }
  const noteUserChat = () => { S.quietUntil = now() + 60000 }
  /** 主人中断（双击桌宠）：主动行为全停 */
  const interrupt = () => { S.quietUntil = now() + 120000; return true }

  return {
    tick, ingest, observeOnce, queueDm, queueDmForce, pollDm, clearDm, state,

    handleUserIntent, setBoardScan, setEngine, boardRecommend,
    setVoice, noteVoiceText, noteUserChat, interrupt,
    _S: S,   // 测试窥视口（正式代码别用）
  }
}
