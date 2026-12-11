// lib/pet-movie.mjs —— 电影专区（陪看）：认片 / 抽帧索引 / 提前知道 / 陪看互动 / 观影记忆
// ============================================================================
// 主人 2026-11-03：
//   「要可以抽帧，提前知道有什么东西」「尽量轻量化，不耗性能，不耗 token」
//   「游戏陪伴不一定只靠识别怪物跟查攻略」
//
// ## 这个 hub 管什么
//   ① 认片：窗口标题 / 文件元数据 / 主人手输 → 电影档案（type=movie）
//   ② 抽帧索引：**本地**算切点 + 采样帧亮度 + 音频包络 ⇒ 段落表（0 token）
//   ③ 提前知道：查索引"接下来 5 分钟" ⇒ 决定该提醒还是该闭嘴（0 token）
//   ④ 陪看互动：限量看图 → 吐槽/提醒 → 弹幕（默认安静）
//   ⑤ 观影记忆：只记**看到的**（notes / 人物 / 时间线）
//
// ## 三条铁律
//   ① 不剧透：网上的资料只取白名单字段（片名/年份/类型），检索正文**不落盘**；
//      索引只用来决定**提醒时机**，不用来描述剧情。
//   ② 只描述看到的：记忆只来自看画面。
//   ③ 默认安静：看电影时打扰成本高；没有值得提醒的事就不出声。
//
// ## 通用性
//   认片来源是 provider（窗口标题 / 文件元数据 / 手输）；不写死片库、不写死某个站。
// ============================================================================

import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createSubjectStore } from './pet-subject.mjs?v=3'
import {
  applyLabels, browseIndex, buildIndex as buildIndexFromSignals, buildSnapshotIndex,
  formatTimecode, indexStats, lookupAhead, mergeSamples, parseTimecode, pickSegmentsToLabel, planReminder,
  rebaseSampleTimes, searchSegments, segmentAt,
} from './pet-movie-index.mjs?v=9'
import {
  audioEnvelope, comparePrint, contactSheet, contactSheetPlan, contactSheets, cropSpriteRegion, decodeSpriteLuma, detectCuts,
  extractFrame, matchFrameInSheet, pickSheetOrder, printImage, printSheetCells, probeImageSize, probeMedia, probeStreamDuration, runBin, sampleFrames, shrinkImage, tileImages,
} from './pet-movie-media.mjs?v=16'
import { labelFrames, screenSheets } from './pet-movie-label.mjs?v=18'
import { BROWSER_PROCS, createMovieSource, detectSource, findUrl } from './pet-movie-source.mjs?v=9'
import { createBrowserBridge, detectBrowserFromTitle } from './pet-movie-bridge.mjs?v=4'
import { captureBurstFrames, captureScreenVideoFrames, captureVideoFrames } from './pet-movie-capture.mjs?v=6'
import { runDismissDialog, turnOffGenericSiteDanmaku, turnOffSiteDanmaku } from './pet-site-danmaku.mjs?v=5'
import { createBrowserUrlReader } from './pet-browser-url.mjs?v=1'
import {
  adapterForUrl, cleanAdapterTitle, isKnownVideoSite, learnedTitleSuffix,
  learningKey, mergeSiteObservation, siteLearningSummary, titleSuffixFrom,
} from './pet-video-sites.mjs?v=1'
import { emptyTaste, tasteAdvice, updateTaste } from './pet-movie-taste.mjs?v=1'
/* ⭐⭐ 2026-11-04 智能陪看：事件记忆 / T0 本地级联 / 动态说话 / ComVi 编排（纯逻辑可单测） */
import {
  compareTagPredictions, createEventMemory, eventsFromIndex, classifyT0Sample,
  formForEvent, isShieldEvent, nextSpeakAt, readingMs, selectDanmaku,
} from './pet-movie-smart.mjs?v=1'
/* T2：三帧上下文 + 事件边界理解 + 弹幕/特效候选 */
import { analyzeMovieFrames } from './pet-movie-t2.mjs?v=14'
/* ⭐ 2026-11-04 活人表演层：预处理知识 → 人格/情绪/冲动 → 台词（纯逻辑可单测） */
import {
  beatAt, buildFactPack, buildMovieKnowledge, buildPerformanceBatchQuestion, buildPerformanceQuestion, buildPerformanceSystem,
  buildShotBatchQuestion,
  filterPerformanceLines, isPerformanceItemCurrent, knowledgeNeedsRelabel, lineGapMs, maxLinesForBeat, nextPerformableBeat,
  parsePerformanceBatchJson, parsePerformanceJson, targetLineCount, updateMood,
} from './pet-movie-performance.mjs?v=26'
/* ⭐⭐ 2026-11-22 真实弹幕流：点开就有 / 拖到哪都有 / 换片就换流。
 *   主人两条硬标准（连续不中断 + 对得上画面）靠它兜底，不再靠"先建库再播"。 */
import { createDanmakuStream } from './pet-movie-stream.mjs?v=7'
/* ⭐ 2026-11-22 小鱼化：把接下来 20~50 秒的真实弹幕**后台**改写成小鱼的口吻。
 *   改好就替换，没改好这一条就不说 —— 绝不用观众原话充数，永不阻塞。 */
import { createVoiceRewriter } from './pet-movie-voice.mjs?v=6'
/* ⭐⭐ 2026-11-26 统一运行时三件套（各自单一职责，可单独测试）：
 *   · pickPlaybackClock —— 只负责"从现有只读信号里选一个最可信的播放头"；
 *   · deriveSessionState —— 只负责"这一拍到底能不能说话"；
 *   · createDanmakuScheduler —— 唯一的发送器（带账本，排障能看出被谁挡了）。 */
import { pickPlaybackClock, deriveSessionState } from './pet-movie-clock.mjs?v=1'
import { createDanmakuScheduler } from './pet-movie-scheduler.mjs?v=1'
/* ⭐ 2026-11-26 有界并发的小鱼化 worker（8 路、批 8、带 deadline）。
 *   旧的单路改写器喂不满 3–4 条/秒，实测只有 1.3。 */
import { createVoiceWorker } from './pet-movie-voice-worker.mjs?v=3'
/* 四档密度唯一定义：电影面板的四档从这里出发，生成/宿主/页面/渲染共用同一套数值。 */
import { densityProfile, densityState } from './pet-movie-density.mjs?v=1'

const TYPE = 'movie'
const DIRECT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

/** ⭐ 2026-11-10 共情层：把电影这一拍的 tone/kind 翻成「他看的这段让他…」事件。
 *  只认明确的词，不猜；importance 太低的日常过场不发，避免每两秒一次情绪。 */
function ownerEventOfBeat(beat = {}, parsed = {}) {
  const text = (String(parsed.tone || '') + ' ' + String(beat.tone || '') + ' ' + String(beat.kind || '')).toLowerCase()
  if (/\bhorror|scary|tense|fear|creep|dark/.test(text)) return 'movie.scare'
  if (/sad|sorrow|grief|tear|melanchol|lonely/.test(text)) return 'movie.sad'
  if (/funny|laugh|joy|happy|comedy|excite/.test(text)) return 'movie.fun'
  if (/warm|sweet|tender|soft|heal/.test(text)) return 'movie.warm'
  return ''
}
const DEFAULT_SETTINGS = {
  liveOn: false,          // 电影陪伴总开关（默认关）
  labelLimit: 40,         // 模型标注关键帧上限（0 = 完全不调模型）
  lookGapSec: 60,         // 陪看时两次看图的最短间隔
  quiet: false,           // 安静模式：只看不说
  horror: false,          // 恐怖护体（黑屏/巨响提前提醒）
  threshold: 0.08,        // 镜头切点阈值（可调）
  everySec: 15,           // 采样帧间隔
  anchorSec: 0,           // 进度锚点（秒）
  anchorAt: 0,            // 锚点设定时刻
  anchorFile: '',          // 锚点对应哪个文件
  anchorId: '',            // 锚点属于哪个电影档案（防跨片串进度）
  sourceUrl: '',           // 视频网址（B站/YouTube；浏览器只读桥拿不到网址时手贴）
  maxSheets: 12,           // 拼图识别最多几张（0 = 关）
  sheetEverySec: 10,       // 拼图采样间隔（秒）
  sheetCols: 5,            // 拼图列数
  sheetRows: 5,            // 拼图行数
  sheetMaxCells: 100,      // 每张最多标多少格（默认标满；只影响本地拼图，B站固定按图格数）
  tasteAuto: false,        // 按口味自动调（默认关，手动确认）
  browserCdpPort: 0,       // 浏览器调试端口（0 = 自动找 9222/9223/9333）
  autoDetect: true,        // 自动认片：浏览器随便点开视频，不用主人告诉
  autoIndex: true,         // 自动认片后自动建流媒体索引（0 token）
  /* ⭐⭐ 2026-11-04 智能弹幕（模型参与；liveOn 关着时完全不跑） */
  smartOn: true,           // 智能弹幕总开关：T0 事件 + T2 模型理解 + 动态编排
  knowledgeOn: true,       // 播前预处理：先把镜头标注成 beat，播放时不再逐段看图
  performanceOn: true,     // 活人表演层：人格 + 情绪 + 冲动 + 即兴台词
  performanceGapSec: 1,    // 两次表演生成之间的最短间隔（秒）——池子浅了就快补
  performanceBankOn: true, // 弹幕库：索引期预生成整场台词（默认开，播放 0 延迟）
  performanceQueueLow: 40, // 队列低于几条时补货（2026-11-12：4→40，池子要够厚才不断流）
  performanceBeatSec: 3,   // 每拍时长（秒）：2.5–3 秒，避免一条标签覆盖整段动作
  smartGapSec: 5,          // 两次 T2 看图最短间隔（秒；有预标注时几乎不走 T2，这条只是兜底）
  /* 🔴 2026-11-12 主人：「弹幕频率低数量少，没陪伴的感觉」。
   *   原来是 3 —— 每分钟最多 3 次看图，每次出 4~6 句，实际更少（去重后）。
   *   ⇒ 提到 12。有预标注（beats/cells）时这条**几乎不花 token**：
   *     弹幕是从预标注里按时间点直接取的，不走模型。 */
  smartPerMinute: 12,
  smartPerMovie: 120,      // 每场最多 T2 次数（防无限烧；只作为兜底）
  t0EverySec: 2,           // T0 本地信号最短采样间隔（秒）
  danmakuForm: 'mix',      // 弹幕形式：mix / scroll / top / bottom / pop
  danmakuDensity: 'normal',// 密度：low(少) / normal(正常) / high(多) / shield(满屏)。2026-11-15 默认从 shield 降到 normal（新装不再满屏），刻度跟全局统一
  shieldOn: true,          // 恐怖/高能段弹幕护体
  antiSpoiler: true,       // 防剧透（未来事件不提前显示、过滤剧透词）
  baselineCompare: false,  // 单帧基线对比（多花一次模型调用；默认关）
}

const PLAYER_SUFFIX = /\s*[-–—]\s*(PotPlayer.*|VLC media player.*|MPC-HC.*|mpv.*|Windows Media Player.*|电影和电视|Movies\s*&\s*TV|Movies.*|Kodi.*|MX Player.*|IINA.*|Nero ShowTime.*|SMPlayer.*|ffplay.*|MPlayer.*)$/i
const BROWSER_SUFFIX = /\s*[-–—]\s*(Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Opera|Vivaldi|Arc|360安全浏览器|360极速浏览器|QQ浏览器|搜狗高速浏览器|Safari)\s*$/i
const GENRE_WORDS = ['动作', '喜剧', '惊悚', '悬疑', '科幻', '爱情', '动画', '恐怖', '剧情', '战争', '西部', '音乐', '历史', '犯罪', '冒险', '奇幻', '家庭', '纪录片']
const TIME_IN_TITLE = /(?:^|[\s\[])(\d{1,2}:[0-5]\d:[0-5]\d)(?:[\s\]]|$)/

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, num(v, lo)))
const clean = (s, n = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

function readJson(file, fb) {
  try { return JSON.parse(String(readFileSync(file, 'utf8') || '').replace(/^\uFEFF/, '')) } catch { return fb }
}
function writeJson(file, obj) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = file + '.tmp-' + process.pid
    writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8')
    renameSync(tmp, file)
    return true
  } catch { return false }
}

/** 从窗口标题猜片名（去掉播放器后缀和扩展名） */
export function guessTitleFromWindow(title, proc) {
  let t = clean(title, 200)
  if (!t) return ''
  const byProc = {
    potplayer: /^\s*(.+?)\s*[-–—]\s*PotPlayer.*$/i,
    vlc: /^\s*(.+?)\s*[-–—]\s*VLC media player.*$/i,
    mpv: /^\s*(.+?)\s*[-–—]\s*mpv.*$/i,
    'video.ui': /^\s*(.+?)\s*$/i,
  }
  const p = String(proc || '').toLowerCase()
  for (const [key, re] of Object.entries(byProc)) {
    if (p === key || p.startsWith(key)) {
      const m = t.match(re)
      if (m && m[1]) t = m[1]
      break
    }
  }
  t = t.replace(PLAYER_SUFFIX, '').trim()
  t = t.replace(BROWSER_SUFFIX, '').trim()
  t = t.replace(/\.(mkv|mp4|mov|avi|webm|m4v|ts|flv|wmv|mpg|mpeg|rmvb)$/i, '').trim()
  t = t.replace(/\s*(?:[-–—]\s*)?(1080p|720p|2160p|4k|蓝光|BluRay|x264|x265|高清|HD)$/i, '').trim()
  return t.slice(0, 160)
}

/** 网上资料只取白名单字段（年份 + 类型词）；**正文一律不落盘** */
export function extractWhitelist(text) {
  const s = String(text || '')
  const year = (s.match(/(?:19|20)\d{2}/) || [''])[0]
  const genre = GENRE_WORDS.filter((g) => s.includes(g)).slice(0, 6)
  return { year: year || '', genre }
}

/** 标题里的时间码（播放器显示用） */
export function timecodeFromTitle(title) {
  const m = String(title || '').match(TIME_IN_TITLE)
  return m ? parseTimecode(m[1]) : null
}

export function createMovieHub(deps = {}) {
  const log = (m) => { try { deps.log?.(`[movie] ${m}`) } catch { } }
  const heart = deps.heart || null
  const now = () => (deps.now ? deps.now() : Date.now())
  const stateDir = deps.stateDir || '.'
  const store = deps.subjectStore || createSubjectStore({ stateDir, log, now })

  const settingsFile = join(stateDir, 'movie-settings.json')
  const storedSettings = readJson(settingsFile, {}) || {}
  const settings = { ...DEFAULT_SETTINGS, ...storedSettings }
  /* ⭐ 2026-11-15 密度刻度统一（跟全局 petDanmakuDensity 同一套 low/normal/high/shield）：
     旧值 'mid' 归一化成 'normal'（数量不变，各分支表已把 normal 对齐原 mid）；无效值默认 normal。 */
  {
    const rawD = String(settings.danmakuDensity || '')
    const normD = rawD === 'mid' ? 'normal' : rawD
    if (!['low', 'normal', 'high', 'shield'].includes(normD)) settings.danmakuDensity = 'normal'
    else if (normD !== rawD) { settings.danmakuDensity = normD; try { writeJson(settingsFile, settings); log('[movie] 弹幕密度 mid→normal（刻度统一迁移）') } catch { } }
  }
  /* 2026-11-05：旧默认 25 只标四分之一格，撑不起“具体画面”的 note；一次性迁到 100。
   * 主人自己改过的其它值（0/10/40 等）不动，只认恰好等于旧默认 25 的。 */
  if (!storedSettings.sheetMaxCellsV2 && Number(storedSettings.sheetMaxCells) === 25) {
    settings.sheetMaxCells = DEFAULT_SETTINGS.sheetMaxCells
    settings.sheetMaxCellsV2 = true
    try { writeJson(settingsFile, settings); log('[movie] sheetMaxCells 25→100（旧默认迁移）') } catch { }
  }
  const saveSettings = () => writeJson(settingsFile, settings)
  const tasteFile = join(stateDir, 'movie-taste.json')
  const tasteBook = (() => {
    const raw = readJson(tasteFile, {})
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  })()
  const saveTaste = () => writeJson(tasteFile, tasteBook)
  /* 站点学习表：只记 host/adapter/标题后缀/时长/成功次数，不记登录态、不记完整 URL。 */
  const sitesFile = join(stateDir, 'movie-sites.json')
  const siteBook = (() => {
    const raw = readJson(sitesFile, {})
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  })()
  const saveSites = () => writeJson(sitesFile, siteBook)
  const learnSite = (obs = {}) => {
    try {
      const next = mergeSiteObservation(siteBook, obs)
      for (const k of Object.keys(siteBook)) delete siteBook[k]
      Object.assign(siteBook, next)
      saveSites()
    } catch { }
  }
  const adapterWithLearning = (url) => {
    const base = adapterForUrl(url)
    const learned = learnedTitleSuffix(siteBook, url)
    return learned ? { ...base, titleSuffixes: [learned, ...(base.titleSuffixes || [])] } : base
  }
  const cleanWorkTitle = (title, url) => cleanAdapterTitle(title || '', adapterWithLearning(url))
  /* ffmpeg/模型标注都做成可注入（测试用假实现，真跑才是 ffmpeg） */
  const media = deps.media || {
    probeMedia, detectCuts, sampleFrames, audioEnvelope, extractFrame,
    contactSheet, contactSheetPlan, contactSheets, decodeSpriteLuma, tileImages,
    printImage, printSheetCells, comparePrint, probeImageSize, shrinkImage,
    /* ⚠️ 真实流时长（站点接口说的片长常常只是正片长度，实际给的是试看片段）。 */
    probeStreamDuration,
    /* 🔴 2026-11-20：切雪碧图用（默认对象里少了它 ⇒ "cropSpriteRegion is not a function"）。 */
    cropSpriteRegion,
  }
  const runLabelFrames = deps.labelFrames || labelFrames
  const runScreenSheets = deps.screenSheets || screenSheets
  /* T2 和截图都能注入；离线测试不碰真模型/真屏幕 */
  const runT2 = deps.analyzeMovieFrames || analyzeMovieFrames
  const captureFrames = typeof deps.captureFrames === 'function' ? deps.captureFrames : null
  const captureVideo = typeof deps.captureVideoFrames === 'function' ? deps.captureVideoFrames : null
  /* 🔴🔴 2026-11-22 真机实测（插件宿主里）：
   *   ① global fetch 返回 52 字符错误体 ⇒ 一条 `<d>` 都解析不到
   *   ② DSH web.fetch / nativeGetBuffer 把 XML 截到 ~53KB（真实 130KB+）
   *   ⇒ 走 PowerShell HttpWebRequest 下载到临时文件（窗口监听本来就用 PowerShell，稳）。
   *   只有 B站弹幕这一步用；其它接口照旧走 DSH web.fetch。 */
  const fetchBiliDmXml = async (url) => {
    const dir = String(deps.pluginDir || '')
    if (!dir) return { ok: false, error: '没有 pluginDir，没法下载弹幕' }
    const outFile = join(stateDir, `bili-dm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.xml`)
    try {
      const r = await runBin('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', join(dir, 'tools', 'pet-bili-danmaku.ps1'),
        '-Url', String(url), '-Out', outFile,
      ], { timeoutMs: 20_000 })
      let meta = null
      try {
        const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean)
        meta = JSON.parse(lines[lines.length - 1] || '{}')
      } catch { meta = null }
      if (!meta || !meta.ok) {
        return { ok: false, error: String(meta?.error || r.error || r.stderr || '下载弹幕失败').slice(0, 200) }
      }
      const text = readFileSync(outFile, 'utf8')
      return { ok: true, text }
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200) }
    } finally {
      try { if (existsSync(outFile)) unlinkSync(outFile) } catch { }
    }
  }

  const source = deps.source || createMovieSource({
    log,
    getWeb: deps.getWeb,
    fetchJson: deps.fetchJson,
    fetchText: deps.fetchText,
    fetchBytes: deps.fetchBytes,
    fetchXml: fetchBiliDmXml,
  })
  /* ⭐⭐ 真实弹幕流（2026-11-22 整改）：一次 API 拿全片，播放按秒吐。
   *   播放路径上**不做任何网络/模型调用** —— 这是"点开就有"的根本。 */
  const danmakuStream = deps.danmakuStream || createDanmakuStream({
    stateDir,
    log,
    fetchDanmaku: (ref) => source.getBilibiliDanmaku(ref),
  })
  /* ⭐⭐ 2026-11-26 小鱼化改用**有界并发的 worker**（8 路 × 批 8）。
   *   旧的 createVoiceRewriter 是单路串行，喂不满 3–4 条/秒（真机 1.3）。
   *   仍然保留 deps.voiceRewriter 注入口（测试用）。 */
  const voiceRewriter = deps.voiceRewriter || createVoiceWorker({
    log,
    persona: deps.persona,
    now,
  })
  /* ⭐⭐ 2026-11-26 唯一发送器：所有来源（首帧快线/银行/真实流）都从这里出去，
   *   带账本（offered/accepted/sent/duplicate/sendBlocked…），排障能一眼看出被谁挡了。 */
  const scheduler = deps.danmakuScheduler || createDanmakuScheduler({ now })
  const browserBridge = deps.browserBridge || createBrowserBridge({
    log,
    now,
    fetchJson: deps.fetchJson || ((url) => source.fetchJson(url)),
    timeoutMs: 1200,
    ports: Number(settings.browserCdpPort) > 0 ? [Number(settings.browserCdpPort)] : undefined,
  })
  const browserUrlReader = deps.browserUrlReader || createBrowserUrlReader({
    pluginDir: deps.pluginDir,
    timeoutMs: 3500,
  })
  /* 关站点自带弹幕（UIA，可读状态/可复核）。没注入就用模块自带那份。 */
  const siteDanmaku = deps.turnOffSiteDanmaku || turnOffSiteDanmaku
  /* 通用站（腾讯/爱奇艺/盗版）：控制栏是 WASM/canvas ⇒ 走「悬停 + 视觉找按钮 + 点击」。 */
  const genericSiteDanmaku = deps.turnOffGenericSiteDanmaku || turnOffGenericSiteDanmaku

  /**
   * 当前画面的统一采集入口：
   *   ① 首选：CDP 视频元素探针（同一 <video> + 进度证明）；
   *   ② 没有 CDP：UIA 视频矩形 + 前台屏幕拷贝（只在矩形可信时）。
   * 两路都不成立就明确失败，绝不退回“整窗固定 ROI”。
   */
  const captureCurrentVideo = async (opt = {}) => {
    const capFn = captureVideo || ((o) => captureVideoFrames({ bridge: browserBridge, ...o }))
    let cap = await capFn({
      ...opt,
      site: opt.site || S.lastSource?.site,
    })
    if (cap?.ok) return { ...cap, via: cap.via || 'cdp-video-element' }
    const fallbackCodes = new Set(['no-video-probe', 'no-video', 'bad-video', 'no-target', 'capture-error'])
    if (!fallbackCodes.has(String(cap?.code || '')) || !captureFrames) return cap
    const pc = S.playerClock
    const rectAgeMs = pc ? Math.max(0, now() - Number(pc.rectAt || pc.at || 0)) : Infinity
    if (!pc?.videoRect || rectAgeMs > 15_000) return cap
    const posSec = Number(opt.atSec)
    const baseSec = Number.isFinite(posSec)
      ? Math.max(0, posSec)
      : Math.max(0, Number(pc.sec) || 0) + (pc.paused ? 0 : Math.max(0, now() - Number(pc.at || 0)) / 1000)
    const fb = await captureScreenVideoFrames({
      captureFrames,
      /* 🔴 2026-11-22：连拍通道（一次进程抓多帧，间隔准、帧连续）。 */
      captureBurst: deps.captureBurstFrames
        ? (o) => deps.captureBurstFrames({ pluginDir: deps.pluginDir, stateDir: deps.stateDir, ...(o || {}) })
        : null,
      pluginDir: deps.pluginDir,
      stateDir: deps.stateDir,
      videoRect: pc.videoRect,
      proc: String(S.lastWindow?.proc || ''),
      handle: Number(pc.hwnd) || 0,
      count: opt.count,
      intervalMs: opt.intervalMs,
      atSec: baseSec,
      duration: pc.duration,
      playing: opt.playing !== false && (S.lastPos?.paused === false || !pc.paused),
      videoKey: `uia:${String(S.currentId || '')}:${String(S.lastWindow?.title || '').slice(0, 80)}`,
      /* 🔴🔴 2026-11-22（腾讯）：官方流和浏览器实际播的时间轴会差 ~10 秒
       *   （官方流有广告段）。⇒ 每帧的时间码必须用**浏览器那一刻的真实进度**，
       *   不能用「起始位置 + 拍了几张」推算（那会把误差算到最后一帧）。 */
      onFrameTime: () => {
        try {
          const p = position()
          const s = Number(p?.sec)
          return Number.isFinite(s) ? s : null
        } catch { return null }
      },
    })
    return fb?.ok ? { ...fb, via: 'uia-screen-rect' } : fb
  }

  const S = {
    currentId: '',
    job: null,             // 建索引的后台任务
    sheetJob: null,        // 拼图识别后台任务
    sheetAbort: null,      // 通用片源预扫的取消信号
    /* ⭐⭐ 2026-11-12 弹幕库：索引/选片期就把整场台词生成好并落盘。
     *   播放时直接读 danmaku-bank-<id>.json（0 延迟、0 模型调用），
     *   首看不再等 29 秒、也不会一次性倒几百条。 */
    bank: { job: null, loaded: null, lastError: '', queue: [], lastAutoKickAt: 0, lastAutoKickId: '' },
    /* ⭐⭐ 2026-11-22 真实弹幕流状态（诊断/面板用）：
     *   id/count/loading/error 看得见"这一片到底取到多少条真实弹幕"；
     *   sent/sentAt/firstLineAt 看得见"实际吐了多少条、第一条要多久"。 */
    stream: {
      id: '', count: 0, usable: 0, loading: false, error: '', tookMs: 0,
      readyAt: 0, firstLineAt: 0, lastEmitAt: 0, sent: 0, sentAt: [], sentTexts: [], lastSec: NaN,
      seeks: 0, switches: 0, lastSwitchAt: 0,
      voiceNextAt: 0, voiceUsed: 0,
      /* 小鱼化还没回来的真实弹幕先挂在这里，1.5 秒内改写好了仍按原时间轴发；
       * 过期才丢，别再像旧版那样“0.6 秒窗口一过就永远没了”。 */
      pending: [], skipped: 0,
      /* 冷启动首句专用：先请求眼前几条，模型回来就立刻发，不等正常时间窗。 */
      firstItems: [],
      /* 2026-11-27：首句抢跑窗口的起点 + 最近一次"为什么没发出去"（排障用）。 */
      firstLineStartedAt: 0,
      lastNull: null,
      nullHist: {},
    },
    /* ⭐⭐ 2026-11-26 统一运行时：唯一时钟 + 会话状态 + 发送器快照。
     *   clock 由 pickPlaybackClock 从现有只读信号里选，session 由
     *   deriveSessionState 判"这一拍能不能说话"，scheduler 是唯一发送器。 */
    runtime: {
      clock: { sec: null, durationSec: 0, paused: false, source: 'unknown', trusted: false, estimated: true, at: 0 },
      session: { mode: 'idle', canSend: false, reason: 'no-profile' },
      lastSampleAt: 0,
    },
    /* ⭐⭐ 2026-11-26 首帧快线：不等索引/弹幕库，先抓当前这一帧让模型说一条。
     *   这条和 bank/stream 是三条独立来源；只负责“点进视频先有一句”。
     *   只保存生成结果和证据，不把观众原话写进状态。 */
    firstLine: {
      id: '', atSec: NaN, text: '', evidence: '', source: '',
      startedAt: 0, readyAt: 0, sentAt: 0, busy: false,
      attempts: 0, nextTryAt: 0, lastError: '', timer: null,
    },
    /* ⭐ 2026-11-22 画面指纹时钟：这张截图属于哪个镜头、和当前播放头差多少。
     *   发送任何一句前都要看它；不匹配就清旧镜头队列。 */
    visual: {
      id: '', shotId: '', t0: 0, print: '', at: 0, sec: NaN,
      score: 0, margin: 0, busy: false, lastError: '', blocked: false,
      checks: 0, mismatches: 0, lastCheckAt: 0, lastDropAt: 0,
    },
    lastLook: null,
    lastPlan: null,
    lastForeground: null,  // 最近一次真正的前台窗口（不一定是浏览器视频窗口）
    lastWindow: null,      // 最近一次用于电影场景/识别的窗口（可能是后台浏览器视频）
    lastSource: null,      // 最近一次识别到的片源
    currentName: '',       // 当前档案名（发送热路径用，避免每 60ms 读 profile.json）
    currentProfileUrl: '', // 当前档案的片源 URL
    currentDurationSec: 0, // 当前档案的时长（判断"页面是不是换片了"的硬判据）
    browserUrl: null,      // 最近一次读到的浏览器地址栏
    lastAuto: null,        // 最近一次自动认片结果
    lastJobError: '',      // 最近一次建索引失败原因（任务对象清掉后仍能看）
    lastSheetError: '',    // 最近一次拼图识别失败原因
    bridge: null,          // 浏览器只读桥最近一次结果
    playerClock: null,     // 浏览器播放器时间（UIA 只读；比会话时钟准）
    smtc: null,            // Windows 媒体会话：真实播放头/标题/暂停（只读）
    smtcConflictAt: 0,     // 上一次“SMTC 片名和当前档案对不上”的处理时间
    lastPos: null,         // 最近一次读到的播放位置（秒）及来源
    lastSeek: null,        // 最近一次检测到的拖动/跳转
    /* ⭐⭐ 2026-11-22 换片快检：<video> 的时长变化/进度归零 = 第一手信号。
     *   原来换片只靠 30 秒一次的认片拍 ⇒ 最坏 30 秒还在说旧片的弹幕。 */
    switchSuspect: null,   // { at, reason, fromDur, toDur }
    switchHandling: false, // 正在按可疑信号重认片（防并发）
    lastPause: null,       // 最近一次进入暂停
    lastResume: null,      // 最近一次从暂停恢复    lastCapture: null,     // 最近一次视频元素采集（可信/拒绝原因）
    lastLiveCellWriteAt: 0, // 通用片源：现场画面写回索引的节流时刻
    lastSiteDanmaku: null,  // 站点自带弹幕开关的最后一次结果（关没关、什么状态）
    lastSiteDanmakuAt: 0,   // 上一次尝试关站点弹幕的时刻（30 秒内不重复动）
    lastEvent: null,       // 最近一次窗口事件（前台窗口/标题变化）
    lastTops: [],          // 最近一次窗口事件的可见窗口栈（找后台浏览器视频用）
    /* ⭐ 2026-11-23：窗口心跳的轻量认片节流。窗口监听每 700ms 都有一条状态，
     *   即使没有 changed 事件也能在这里发现「浏览器已经打开视频」，
     *   不用等 30 秒兜底拍。 */
    lastFastDetectAt: 0,
    tickBusy: false,       // 防止定时器和窗口事件同时跑
    pendingTick: null,     // 忙时把最新一次事件留到当前拍结束再补
    windowEventTimer: null,
    lastSpokeAt: 0,
    lastSpokeText: '',
    playStartAt: 0,         // 没有 CDP/时间码时的会话时钟（估算，明确标记 estimated）
    /* ⭐ 2026-11-20：模型一批台词的真实耗时（毫秒）——
     *   预生成按它往前推（换片**不清零**：这是"模型有多慢"，不是"这片怎么样"）。 */
    perfLatencyMs: 0,
    costs: { index: 0, look: 0, label: 0, search: 0, sheet: 0, smart: 0 },
    pending: null,         // 认片候选，等主人点头
    taste: {},             // 每部片的观影口味（说话次数 / 互动次数）
    liveScene: '',          // 当前前台场景类别：离开 video 时用来判断要不要清演出队列
    /* ⭐⭐ 智能弹幕：事件记忆固定预算，换片/换索引重置 */
    eventMemory: createEventMemory({ maxActive: 20, recentSec: 180, maxHistory: 40 }),
    indexCache: { id: '', mtime: 0, data: null },
    eventKey: '',
    t0: { lastSampleAt: 0, samples: 0, lastError: '', last: null },
    smart: {
      epoch: 0,
      t2Busy: false,
      t2Count: 0,
      t2Tokens: 0,
      t2Calls: [],
      lastT2At: 0,
      lastT2: null,
      lastT2Error: '',
      lastCompare: null,
      lastSpokeAt: 0,
      lastSpokeText: '',
      nextSpeakAt: 0,
      shownTexts: [],
      shieldEvents: {},
      lastEventId: '',
      lastTickAt: 0,
      tickCount: 0,
      lastSkip: '',
    },
    /* ⭐ 活人表演层：预处理知识 / 情绪余温 / 待发队列 / 生成状态。
     * 它不是“预设台词播放器”——队列里每一句都是当前 beat 现生成的。 */
    performance: {
      epoch: 0,
      blockedUntil: 0,
      lastInvalidation: null,
      lastDiscard: '',
      knowledge: null,
      knowledgeKey: '',
      knowledgeKickAt: 0,
      knowledgeKickTries: 0,
      queue: [],
      dropped: 0,
      inFlight: false,
      currentGen: null,
      genSeq: 0,
      lastGenAt: 0,
      lastBeatId: '',
      lastAttemptBeatId: '',
      lastAttemptAt: 0,
      mood: { arousal: 0, interest: 0.35 },
      recentLines: [],
      calls: 0,
      empty: 0,
      generated: 0,
      sent: 0,
      sentAt: [],
      sentTexts: [],
      /* ⭐ 2026-11-12 批量预生成：台词已经备到第几秒 + 上一批 key（防重复生成）。 */
      generatedUntil: 0,
      lastBatchKey: '',
      lastBatchAt: 0,
      nextLineAt: 0,
      lastLineAt: 0,
      lastError: '',
      lastFiltered: '',
      lastParsed: null,
      lastQuestion: '',
      jitBusy: false,
      currentJit: null,
      jitSeq: 0,
      lastJitBeatId: '',
      lastJitAt: 0,
    },
  }
  const tasteOf = (id) => {
    const k = String(id || '')
    if (!k) return emptyTaste()
    if (!tasteBook[k] || typeof tasteBook[k] !== 'object') tasteBook[k] = emptyTaste()
    return tasteBook[k]
  }
  const noteTaste = (id, type) => {
    const k = String(id || '')
    if (!k) return null
    tasteBook[k] = updateTaste(tasteBook[k], { type }, now())
    saveTaste()
    return tasteBook[k]
  }

  const indexFile = (id) => join(stateDir, `movie-index-${String(id || '')}.json`)
  const evidenceFile = (id) => join(stateDir, `movie-evidence-${String(id || '')}.json`)
  /* ⭐ 2026-11-08 P3：索引文件只增不删 —— 实测攒了 41 个 / 1.4MB，而且没有上限。
   *   策略：按 mtime 保留最近 MAX_INDEX_FILES 个（含 evidence 成对删），
   *   当前在看的那个永远保留（不能把她正在用的索引删掉）。 */
  const MAX_INDEX_FILES = 24
  const pruneIndexFiles = (keepId) => {
    try {
      const keep = String(keepId || S.currentId || '')
      const files = readdirSync(stateDir)
        .filter((n) => n.startsWith('movie-index-') && n.endsWith('.json'))
        .map((n) => {
          const f = join(stateDir, n)
          let mtime = 0
          try { mtime = statSync(f).mtimeMs } catch { }
          return { name: n, file: f, mtime, id: n.slice('movie-index-'.length, -'.json'.length) }
        })
        .sort((a, b) => b.mtime - a.mtime)
      let removed = 0
      for (const it of files.slice(MAX_INDEX_FILES)) {
        if (keep && it.id === keep) continue
        try { unlinkSync(it.file) } catch { continue }
        try { unlinkSync(evidenceFile(it.id)) } catch { }
        removed++
      }
      if (removed) log(`[movie] 索引清理：删了 ${removed} 个旧片索引（保留最近 ${MAX_INDEX_FILES} 个）`)
      return removed
    } catch { return 0 }
  }

  /* 写索引的唯一出口：写完顺手按上限清理旧片（见 pruneIndexFiles）。 */
  const writeIndex = (id, obj) => {
    const ok = writeJson(indexFile(id), obj)
    if (ok) pruneIndexFiles(id)
    return ok
  }

  /* ══════════════════════════════════════════════════════════════════
     ⭐⭐ 2026-11-12 弹幕库（danmaku-bank）
     ──────────────────────────────────────────────────────────────────
     主人原话：「隔了好像 30 秒才弹幕齐发」「我要的是每秒都有十几条新的弹幕」。
     根因不是渲染，是**生成太慢**：一次模型调用要 20–40 秒，回来时这一拍早播完了。
     做法：
       · 索引/选片一就绪，就把整场台词按批预生成，写 danmaku-bank-<id>.json；
       · 播放时只按视频时间轴从库里取，一条一条放（0 模型调用、0 等待）；
       · 库没生成完也能看：已生成的部分按时间轴用，没覆盖的段落才回落实时生成；
       · 支持断点续建：每批落盘，下次从缺的拍继续，不重复烧 token。
     ══════════════════════════════════════════════════════════════════ */
  const BANK_SCHEMA = 'deskpet-danmaku-bank/v1'
  const bankFile = (id) => join(stateDir, `danmaku-bank-${String(id || '')}.json`)
  const bankBeatHash = (beat = {}) => {
    const facts = (Array.isArray(beat.facts) ? beat.facts : []).map((f) => String(f?.text || f || '')).join(';')
    const src = `${beat.id}|${beat.kind || ''}|${beat.label || ''}|${beat.note || ''}|${beat.evidence || ''}|${facts}|${beat.importance ?? ''}`
    let h = 5381
    for (let i = 0; i < src.length; i++) h = ((h << 5) + h) ^ src.charCodeAt(i)
    return (h >>> 0).toString(36)
  }
  /** 可表演拍：有画面依据（facts/label/note/evidence）或真实观众弹幕，
   *  黑屏/空白拍不算。真实弹幕也是 B站时间轴上的事实线索：
   *  `buildMovieKnowledge` 已经把「这一刻观众在说」挂到 beat.audience。 */
  const performableBeatsOf = (knowledge = {}) => (Array.isArray(knowledge?.beats) ? knowledge.beats : [])
    .filter((b) => b && !b.lowValue && (
      (Array.isArray(b.facts) && b.facts.length > 0)
      || Boolean(String(b.label || b.note || b.evidence || '').trim())
      || (Array.isArray(b.audience) && b.audience.length > 0)
    ))
  /** 一拍按当前密度至少要有几句；库状态和补漏都以这个为准。
   *  2026-11-23：短于 1.5 秒的拍按整拍算太苛刻（1 秒拍硬要 3 句，
   *  模型只给 2 句就一直算缺），短拍按比例放宽 1 句；不跨档、不影响 3 秒主拍。 */
  const minBankLines = (beat = {}, density = 'normal') => {
    const p = densityProfile(density || 'normal')
    const len = Math.max(0.5, (Number(beat?.t1) || 0) - (Number(beat?.t0) || 0))
    const raw = Math.max(1, Math.round(p.perBeatMin * (len / 3)))
    return len < 1.5 ? Math.max(1, raw - 1) : raw
  }
  /** 库的实际质量层：ready（全达标）/ usable（≥90% 达标且每拍有词）/ partial。
   *  usable 只影响“还要不要后台重建”，不影响播放；已经有的句子照常按时间轴用。
   *  这样主人不会因为一两拍短句一直看“缺 9 拍”，后台也不会每 3 分钟白烧 token。 */
  /** 全片实际密度：主人要的是“整片 3~4 条/秒”，不是每一拍都刚好 9 句。
   *  真机重建 749 句 / 246 秒 = 3.04 条/秒，但 13 拍只有 8 句时旧逻辑仍判 partial。
   *  这里把「每拍最低句数」当质量目标，把「全片 lps ≥ 档位下限」当可用底线。 */
  const bankDensityInfo = (bank = null, beats = null) => {
    const arr = Array.isArray(beats) ? beats : (Array.isArray(bank?.beats) ? bank.beats : [])
    const duration = Number(bank?.durationSec) || arr.reduce((n, b) => n + Math.max(0, (Number(b?.t1) || 0) - (Number(b?.t0) || 0)), 0)
    const lines = arr.reduce((n, b) => n + (Array.isArray(b.lines) ? b.lines.length : 0), 0)
    const lps = duration > 0 ? lines / duration : 0
    const minLps = densityProfile(bank?.density || settings.danmakuDensity || 'normal').lpsMin
    return { duration, lines, lps: Math.round(lps * 1000) / 1000, minLps, ok: duration > 0 && lps >= minLps }
  }
  const bankTierOf = (bank = null) => {
    const beats = Array.isArray(bank?.beats) ? bank.beats : []
    const density = bank?.density || settings.danmakuDensity || 'normal'
    const total = Number(bank?.stats?.beatsTotal || beats.length || 0)
    const qualityDone = beats.filter((b) => Array.isArray(b.lines) && b.lines.length >= minBankLines(b, density)).length
    const beatsAny = beats.filter((b) => Array.isArray(b.lines) && b.lines.length > 0).length
    const coverage = total > 0 ? qualityDone / total : 0
    const complete = total > 0 && qualityDone >= total
    const densityInfo = bankDensityInfo(bank, beats)
    const usable = complete || (total > 0 && beatsAny >= total && densityInfo.ok)
    return {
      tier: complete ? 'ready' : (usable ? 'usable' : 'partial'),
      total, qualityDone, beatsAny, coverage: Math.round(coverage * 1000) / 1000,
      structuralMissing: Math.max(0, total - beatsAny),
      densityLps: densityInfo.lps, densityOk: densityInfo.ok,
      silent: Number(bank?.stats?.silent || 0),
    }
  }
  /** 库里还缺哪些拍：知识里有、但库没有或句数不够的。 */
  const bankMissingBeats = (bank = null, knowledge = null) => {
    if (!bank || !Array.isArray(bank.beats)) return performableBeatsOf(knowledge)
    const map = new Map(bank.beats.map((b) => [String(b.id || ''), b]))
    const density = bank.density || settings.danmakuDensity || 'normal'
    return performableBeatsOf(knowledge).filter((b) => {
      const x = map.get(String(b.id || ''))
      return !x || !Array.isArray(x.lines) || x.lines.length < minBankLines(b, density)
    })
  }
  /** 取这一拍时间窗内的真实 B 站弹幕，作为缺拍补漏的第二依据（不当原话上屏）。 */
  const audienceOfBeat = (beat = {}) => {
    try {
      const t0 = Math.max(0, Number(beat?.t0) || 0)
      const t1 = Math.max(t0 + 0.2, Number(beat?.t1) || (t0 + 3))
      return danmakuStream.peekRange(t0, t1, { max: 8 })
        .map((x) => String(x.text || '')).filter(Boolean)
    } catch { return [] }
  }
  const readBank = (id) => {
    try {
      const j = readJson(bankFile(id), null)
      if (!j || j.schema !== BANK_SCHEMA || !Array.isArray(j.beats)) return null
      return j
    } catch { return null }
  }
  const saveBank = (bank, ownerJob = null) => {
    try {
      /* 旧 job 晚回来的写盘必须作废：否则切回旧片时会被旧上下文覆盖。
       * ownerJob 只在建库任务内部传入；普通读取/缓存路径不传。 */
      if (ownerJob && (ownerJob.cancelled || S.bank.job !== ownerJob)) return false
      bank.updatedAt = now()
      const beats = Array.isArray(bank.beats) ? bank.beats : []
      const density = bank.density || settings.danmakuDensity || 'normal'
      const beatsTotal = Number(bank.stats?.beatsTotal || beats.length || 0)
      /* 2026-11-23：完成 = 这一拍达到该档最低句数；有词但只有 1 句不算完成。
       * 旧逻辑把「有词」当完成 ⇒ 65/100 拍只有 1~8 句却显示 ready，
       * 播放时每拍间隔被拉长，主人看到的就是「一阵一阵」。
       * beat 真正没有画面依据（lowValue）不会进 beatsTotal，不拿它凑数。 */
      const beatsAny = beats.filter((b) => Array.isArray(b.lines) && b.lines.length > 0).length
      const qualityDone = beats.filter((b) => Array.isArray(b.lines) && b.lines.length >= minBankLines(b, density)).length
      const beatsDone = qualityDone
      const qualityCoverage = beatsTotal > 0 ? qualityDone / beatsTotal : 0
      const densityInfo = bankDensityInfo(bank, beats)
      const qualityTier = beatsTotal > 0 && qualityDone >= beatsTotal
        ? 'ready'
        : (beatsTotal > 0 && beatsAny >= beatsTotal && densityInfo.ok ? 'usable' : 'partial')
      bank.stats = {
        ...(bank.stats || {}),
        beatsTotal,
        beatsDone,
        beatsAny,
        structuralMissing: Math.max(0, beatsTotal - beatsAny),
        qualityBeats: qualityDone,
        qualityMissing: Math.max(0, beatsTotal - qualityDone),
        qualityCoverage: Math.round(qualityCoverage * 1000) / 1000,
        qualityTier,
        usable: qualityTier !== 'partial',
        densityLps: densityInfo.lps,
        densityMinLps: densityInfo.minLps,
        densityOk: densityInfo.ok,
        /* missing 是“完全没词”的结构缺口；qualityMissing 才是“句数没到每拍 9 句”。
         * 主人看的是有没有空窗，不是每拍是否差一句。 */
        missing: Math.max(0, beatsTotal - beatsAny),
        coverage: beatsTotal > 0 ? Math.round((beatsDone / beatsTotal) * 1000) / 1000 : 0,
        lines: beats.reduce((n, b) => n + (Array.isArray(b.lines) ? b.lines.length : 0), 0),
      }
      return writeJson(bankFile(bank.id), bank)
    } catch { return false }
  }
  const blankBank = (id, knowledge) => ({
    schema: BANK_SCHEMA,
    v: 1,
    id: String(id || ''),
    builtAt: now(),
    updatedAt: now(),
    density: String(settings.danmakuDensity || 'normal'),
    beatSec: Number(settings.performanceBeatSec) || 3,
    durationSec: Number(knowledge?.durationSec) || 0,
    status: 'building',
    beats: [],
    stats: {
      beatsTotal: Number(knowledge?.count || 0), beatsDone: 0, missing: Number(knowledge?.count || 0),
      beatsAny: 0, structuralMissing: Number(knowledge?.count || 0), qualityBeats: 0, qualityMissing: Number(knowledge?.count || 0),
      qualityCoverage: 0, qualityTier: 'partial', usable: false, silent: 0,
      densityLps: 0, densityMinLps: 0, densityOk: false,
      coverage: 0, lines: 0, calls: 0, failed: 0, lastError: '',
    },
  })
  const bankJobView = (job) => job ? ({
    id: job.id, stage: job.stage, pct: job.pct, done: job.done, total: job.total,
    beatsTotal: Number(job.total || 0), beatsDone: Number(job.done || 0),
    missing: Number(job.missing || 0),
    lines: job.lines, calls: job.calls, failed: job.failed, error: job.error, focusSec: job.focusSec,
  }) : null
  /** 播放期：按需加载弹幕库到内存（按文件 mtime 失效）。 */
  const ensureBankLoaded = (id) => {
    const pid = String(id || S.currentId || '')
    if (!pid) return null
    const f = bankFile(pid)
    if (!existsSync(f)) return null
    try {
      const mt = statSync(f).mtimeMs
      if (S.bank.loaded && S.bank.loaded.id === pid && S.bank.loaded.mtime === mt) return S.bank.loaded.data
      const data = readBank(pid)
      /* 档位变了旧库不能继续冒充当前密度；让 warmPerformance 按新档重建。
       * 否则切到「多/满屏」只是改了参数，实际还在用正常档的 6 句/拍。 */
      if (data && String(data.density || '') !== String(settings.danmakuDensity || 'normal')) {
        S.bank.loaded = { id: pid, mtime: mt, data: null }
        return null
      }
      S.bank.loaded = { id: pid, mtime: mt, data }
      return data
    } catch { return null }
  }
  /** 当前影片的库覆盖到第几秒（连续覆盖；用于判断还要不要实时生成）。 */
  const bankRunwayEnd = (bank, atSec, knowledge = null) => {
    if (!bank || !Array.isArray(bank.beats)) return 0
    const kmap = knowledge && Array.isArray(knowledge.beats)
      ? new Map(knowledge.beats.map((b) => [String(b.id || ''), b]))
      : null
    const bs = bank.beats.slice().sort((a, b) => Number(a.t0) - Number(b.t0))
    let t = Math.max(0, Number(atSec) || 0)
    let covered = 0
    for (const b of bs) {
      const t0 = Number(b.t0), t1 = Number(b.t1)
      if (!Number.isFinite(t0) || !Number.isFinite(t1)) continue
      /* 旧库是按旧知识生成的：beat 已被合并/标签变了就不算覆盖，免得拿旧台词配新画面。 */
      const kb = kmap ? kmap.get(String(b.id || '')) : null
      if (kmap && (!kb || (b.hash && bankBeatHash(kb) !== b.hash))) continue
      /* 这一拍句数不够最低密度 ⇒ 不算连续覆盖，让 warmPerformance 继续补。 */
      if ((Array.isArray(b.lines) ? b.lines.length : 0) < minBankLines(b, bank.density || settings.danmakuDensity || 'normal')) continue
      if (t1 <= t + 0.2) continue
      if (t0 > t + 0.75) break
      if (t0 <= t + 0.75 && t1 > t) { covered = Math.max(covered, t1); t = Math.max(t, t1) }
    }
    return covered
  }
  /* 当前播放窗口是否有连续可用台词（不是整片 70/70 才算）。
   * 这是“局部可用”判定：当前 30 秒能连续覆盖 6 秒以上，就允许先发这一段。 */
  const bankWindowReady = (bank, atSec, windowSec = 30, knowledge = null) => {
    const from = Math.max(0, Number(atSec) || 0)
    const need = Math.min(10, Math.max(6, Number(windowSec) * 0.2))
    return bankRunwayEnd(bank, from, knowledge) >= need
  }
  /** 库里的 beat 是否全部对得上当前知识（换标注规则/合并拍后旧库不能直接复用）。
   *  ⚠️ 必须**双向**：库里多了旧拍不行，知识里有拍库里没生成也算不匹配 ——
   *  旧版只查前一个方向，143/220 的库靠"每条都能在知识里找到"蒙混成 ready。 */
  /** 库里已有条目都对得上当前知识（允许知识里新增了还没生成的拍）。
   *  usable 库会缺几拍，不能拿 `bankMatchesKnowledge`（它要求 missing=0）误杀。 */
  const bankEntriesMatchKnowledge = (bank, knowledge = null) => {
    if (!bank || !Array.isArray(bank.beats) || !knowledge || !Array.isArray(knowledge.beats)) return false
    const kmap = new Map(knowledge.beats.map((b) => [String(b.id || ''), b]))
    return bank.beats.every((b) => {
      const kb = kmap.get(String(b.id || ''))
      return Boolean(kb) && (!b.hash || bankBeatHash(kb) === b.hash)
    })
  }
  const bankMatchesKnowledge = (bank, knowledge = null) => {
    if (!bank || !Array.isArray(bank.beats) || !knowledge || !Array.isArray(knowledge.beats)) return false
    return bankEntriesMatchKnowledge(bank, knowledge) && bankMissingBeats(bank, knowledge).length === 0
  }
  /** 把库里 atSec 之后 horizon 秒内的台词按 dueSec 排进队列（每拍只取一次）。 */
  const refillFromBank = (atSec, horizonSec = 18, knowledge = null) => {
    const bank = ensureBankLoaded()
    if (!bank || !Array.isArray(bank.beats) || !bank.beats.length) return 0
    const pf = S.performance
    if (!pf) return 0
    const kmap = knowledge && Array.isArray(knowledge.beats)
      ? new Map(knowledge.beats.map((b) => [String(b.id || ''), b]))
      : null
    const epoch = Number(pf.epoch || 0)
    if (!pf.bankPulled || pf.bankEpoch !== epoch) { pf.bankPulled = new Set(); pf.bankEpoch = epoch }
    const from = Math.max(0, Number(atSec) - 1)
    const to = from + Math.max(2, Number(horizonSec) || 18)
    let added = 0
    const beats = bank.beats.slice().sort((a, b) => Number(a.t0) - Number(b.t0))
    for (const b of beats) {
      const t0 = Number(b.t0), t1 = Number(b.t1)
      if (!Number.isFinite(t0) || !Number.isFinite(t1)) continue
      if (t1 <= from || t0 > to) continue
      const key = String(b.id || `${t0}-${t1}`)
      const kb = kmap ? kmap.get(key) : null
      /* 🔴🔴 2026-11-27 真机根因（库里 1287 条台词一條都发不出去）：
       *   旧版 `if (kmap && (!kb || hash 不同)) continue` —— **kmap 里没有这一拍就跳过**。
       *   而 knowledge 会在建库过程中变化（标注任务一直在跑，segments 数量变）
       *   ⇒ beat id 对不上 ⇒ kmap.get(key) 大量落空
       *   ⇒ 库里已经改好的 1287 条台词**全部被跳过**，密度掉到 0（实测 bank.lines=1287 / sent=0）。
       *
       *   ⇒ 现在：**kmap 里没有这一拍 ⇒ 放行**（信任 bank 自己带的
       *     t0/t1/lines/label/note —— 那是建库当时的样子，本来就能用）；
       *     kmap 里**有**但 hash 不同 ⇒ 跳过（明确知道这一拍已经变了）。
       *     换片不会串：bank 是按 pid 存的，换片会换一个 bank 文件。 */
      if (kmap && kb && b.hash && bankBeatHash(kb) !== b.hash) continue
      if (pf.bankPulled.has(key)) continue
      const lines = Array.isArray(b.lines) ? b.lines.filter(Boolean) : []
      if (!lines.length) continue
      /* 实时生成已经覆盖过的拍不再从库里重复塞（首次观看边建边看时会发生）。 */
      if (pf.liveBeatIds && pf.liveBeatIds.has(key)) continue
      const span = Math.max(0.2, t1 - t0)
      lines.forEach((text, idx) => {
        const dueSec = t0 + span * ((idx + 0.5) / Math.max(1, lines.length))
        pf.queue.push({
          text, beatId: b.id, kind: b.kind || 'normal', importance: b.importance,
          tone: 'soft', intensity: 0.45, persona: '', verified: true,
          fromBank: true, source: 'movie-primary',
          validFrom: t0, validTo: t1,
          expiresAt: now() + 180_000,
          atSec: t0, dueSec, beatT0: t0, beatT1: t1,
          epoch, pid: String(S.currentId || ''), createdAt: now(),
        })
      })
      pf.bankPulled.add(key)
      added += lines.length
    }
    if (added) {
      pf.queue.sort((a, b) => (Number(a.dueSec ?? a.atSec) || 0) - (Number(b.dueSec ?? b.atSec) || 0))
      if (pf.queue.length > 900) pf.queue.splice(0, pf.queue.length - 900)
    }
    return added
  }

  /**
   * 建整场弹幕库（后台）。
   * opt: { id, focusSec, force, windowSec }
   *   focusSec 提供时，先备「当前播放位置前后 windowSec」的拍，再看其余 —— 边看边建也不空窗。
   */
  /* 建库不是等整片结束才交货：每落一小段就回灌当前播放窗口。
   * 只读当前 bank，不启动新 job；pumpPerformance 会按现有队列立即发。 */
  const refreshBankForPlayback = () => {
    try {
      const pid = String(S.currentId || '')
      if (!pid) return 0
      const pos = position()
      /* 不在播放时不抢跑：暂停/未知进度留给下一次 warmPerformance/恢复播放，
       * 避免把库标记成 already-pulled（旧测试清空队列后会因此补不回来）。 */
      if (!pos || !Number.isFinite(Number(pos.sec)) || pos.paused === true) return 0
      const sec = Math.max(0, Number(pos.sec))
      const k = ensurePerformanceKnowledge(indexOf(pid))
      const added = refillFromBank(sec, 30, k)
      if (added > 0) {
        try { pumpPerformance() } catch { }
      }
      return added
    } catch { return 0 }
  }

  /* 播放位置变了：把还没跑到的拍按新位置重排，不让建库永远从第 0 秒往前爬。 */
  const reprioritizeBankJob = (atSec) => {
    try {
      const job = S.bank.job
      if (!job || job.cancelled) return false
      const focus = Number(atSec)
      if (!Number.isFinite(focus)) return false
      const old = Number(job.focusSec)
      if (Number.isFinite(old) && Math.abs(focus - old) < 15) return false
      const list = Array.isArray(job.todo) ? job.todo : []
      if (!list.length) return false
      const cursor = Math.max(0, Math.min(list.length, Number(job.cursor || 0)))
      const head = list.slice(0, cursor)
      const rest = list.slice(cursor)
      const windowSec = 120
      rest.sort((a, b) => {
        const da = Math.max(0, Math.abs(Number(a.t0) - focus) - windowSec)
        const db = Math.max(0, Math.abs(Number(b.t0) - focus) - windowSec)
        return da - db || Number(a.t0) - Number(b.t0)
      })
      job.todo = [...head, ...rest]
      job.focusSec = focus
      job.reprioritizedAt = now()
      log('[movie] 弹幕库按当前播放位置重排：' + Math.round(focus) + 's')
      return true
    } catch { return false }
  }

  const startBankBuild = (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    if (!pid) return { ok: false, error: '先选一部片子' }
    if (!settings.performanceOn || !settings.smartOn) return { ok: false, error: '智能弹幕关着，不用建库' }
    if (!settings.performanceBankOn) return { ok: false, error: '弹幕库关着' }
    if (!deps.askModel) return { ok: false, error: '文本模型没接上' }
    const idx = indexOf(pid)
    if (!idx) return { ok: false, error: '还没有索引，先建索引' }
    const cur = S.bank.job
    if (cur && !cur.cancelled) {
      if (cur.id === pid) {
        if (Number.isFinite(Number(opt.focusSec))) cur.focusSec = Number(opt.focusSec)
        return { ok: true, already: true, job: bankJobView(cur) }
      }
      /* 旧片的建库任务已经不属于当前片：立刻中止，别让它占着唯一建库位。
       * abort 负责停正在跑的模型调用；cancelled 负责让晚返回的线程不再写盘。 */
      try { cur.cancelled = true } catch { }
      try { cur.abort?.abort?.() } catch { }
      S.bank.job = null
    }
    const k = ensurePerformanceKnowledge(idx)
    if (!k || !k.count) return { ok: false, error: '还没有可表演的镜头' }
    /* 可表演拍：不是黑屏/加载即可。没标注的拍也允许（用本地 kind 生成普通反应），
     * 否则第一次看新片时整片都没标注 ⇒ 一句都没有。 */
    /* 🔴🔴🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」「一直在乱说」。
     *   以前这里放行「有 kind 就行」⇒ **没有任何画面依据的拍也会生成台词**
     *   ⇒ 模型只能写「啊这」「唔」「好家伙」凑数 ⇒ 屏幕上全是敷衍的空词。
     *   ⇒ 现在只给**真的有依据**的拍生成台词：
     *     画面事实（label/note/evidence）或真实观众弹幕（audience）。
     *   ⇒ 没依据的拍**保持安静**（宁可少说，也不乱说）。 */
    const allBeats = performableBeatsOf(k)
    const silentCount = (Array.isArray(k.beats) ? k.beats : []).filter((b) => b?.lowValue).length
    const density = String(settings.danmakuDensity || 'normal')
    /* 每拍最低句数按档位算：normal 3 秒约 9 句，少档 5 句，多档 15 句，满屏 27 句。
     * 低于这个数的旧库不算完成，避免"模型给 2 句也算建好"把整片压成滴眼药水。 */
    const minLinesFor = (b) => minBankLines(b, density)
    const old = readBank(pid)
    const oldMap = new Map((old?.beats || []).map((b) => [String(b.id || ''), b]))
    const sameDensity = String(old?.density || '') === density
    const todo = []
    const keep = []
    /* 旧库里已经有几句、但不够最低句数的拍：不能整拍丢掉。
     * 保留旧句，下一轮生成再往上累加；否则每次都从 0 开始，永远补不满。 */
    const preserved = []
    for (const b of allBeats) {
      const h = bankBeatHash(b)
      const prev = oldMap.get(String(b.id || ''))
      /* 🔴🔴 2026-11-27 真机根因（银行 done 永远归零、10 分钟建不完）：
       *   keep/preserved 要求 `prev.hash === h`，而 **hash 依赖标注内容**
       *   （bankBeatHash 吃 knowledge 的 label/note/facts）。
       *   标注任务一直在跑 ⇒ 每隔几分钟 hash 就全变 ⇒ keep 为空
       *   ⇒ 已经建好几百拍的台词**全部作废重建** ⇒ done 反复归零
       *   （实测 done=7/1266 十分钟不涨、覆盖率卡在 0.278）。
       *
       *   ⇒ 现在：**标注还没完成时（k.ready === false）按拍 id 保留已有台词**，
       *     不因为 hash 变了就丢掉（hash 变了只说明标注更新了，台词本身仍然对得上这一拍）。
       *     标注完成（k.ready === true）后，下一轮再按新 hash 精确重建。
       *     这符合"宁可先用旧一点但已经改好的台词，也不要整场哑巴"。 */
      const hashSame = Boolean(prev && prev.hash === h)
      const trustExisting = hashSame || !k?.ready
      if (sameDensity && trustExisting && prev && Array.isArray(prev.lines) && prev.lines.length >= minLinesFor(b)) {
        keep.push({ ...prev, t0: b.t0, t1: b.t1, kind: b.kind, hash: h })
      } else {
        if (sameDensity && trustExisting && prev && Array.isArray(prev.lines) && prev.lines.length) {
          preserved.push({ ...prev, t0: b.t0, t1: b.t1, kind: b.kind, hash: h })
        }
        /* 知识里已有的观众线索 + 播放流里同拍的线索合并，不能把 knowledge.audience
         * 用一次空 peek 覆盖掉（否则只有真实弹幕的拍会整拍掉出可表演列表）。 */
        const liveAudience = audienceOfBeat(b)
        todo.push({
          ...b, hash: h,
          audience: [...new Set([...(Array.isArray(b.audience) ? b.audience : []), ...liveAudience])].slice(0, 8),
        })
      }
    }
    /* 🔴🔴 2026-11-27 真机根因（旧库 1287 条台词凭空消失、库里只剩 6 条）：
     *   上面 keep/preserved 是**遍历 allBeats** 挑的，而 allBeats =
     *   performableBeatsOf(k) —— 只含「有画面依据或观众弹幕」的拍。
     *   标注没做完时（labeled=5），大量拍被排除在 allBeats 之外
     *   ⇒ 旧库里那些拍**永远走不到 keep/preserved** ⇒ 被整片丢弃
     *   （实测：bank.lines 1287 → 6，done 从 7 归零）。
     *
     *   ⇒ 现在补一条兜底：**旧库里还有台词、但这一轮没被吸收的拍，全部保留**。
     *     那些台词已经改好了、还对得上那一拍，没理由因为「标注还没做」就扔掉。
     *     标注真做完了（k.ready）之后，下一轮再按新的 allBeats 精确补。 */
    if (!k?.ready) {
      const absorbed = new Set([...keep, ...preserved].map((x) => String(x.id || '')))
      for (const [id, prev] of oldMap.entries()) {
        if (absorbed.has(String(id || ''))) continue
        if (!Array.isArray(prev?.lines) || !prev.lines.length) continue
        preserved.push({ ...prev, id: String(id || ''), hash: String(prev.hash || '') })
      }
    }
    if (!todo.length) {
      const bank = old || blankBank(pid, k)
      bank.beats = keep.sort((a, b) => Number(a.t0) - Number(b.t0))
      bank.status = 'ready'
      bank.density = density
      bank.beatSec = Number(settings.performanceBeatSec) || 3
      bank.durationSec = Number(k.durationSec) || 0
      bank.stats = { ...(bank.stats || {}), beatsTotal: allBeats.length, silent: silentCount, failed: 0, lastError: '' }
      saveBank(bank)
      S.bank.loaded = null
      return { ok: true, cached: true, bank: { id: pid, status: 'ready', beats: bank.beats.length, lines: bank.stats.lines } }
    }
    /* 排序：先当前位置附近，再按时间顺序。 */
    /* 2026-11-27：初始排序统一成「从当前播放位置向外」。
     *   worker 每轮会自己按最新播放头重挑（pickNextBeats），这里排一次只是
     *   让 todo 的默认顺序也有意义（拿不到播放头时按时间顺序从头建）。 */
    const focus = Number(opt.focusSec)
    todo.sort((a, b) => {
      if (!Number.isFinite(focus)) return Number(a.t0) - Number(b.t0)
      const ma = (Number(a.t0) + Number(a.t1)) / 2
      const mb = (Number(b.t0) + Number(b.t1)) / 2
      const da = Math.abs((Number.isFinite(ma) ? ma : Number(a.t0) || 0) - focus)
      const db = Math.abs((Number.isFinite(mb) ? mb : Number(b.t0) || 0) - focus)
      return da - db || Number(a.t0) - Number(b.t0)
    })
    const bank = old || blankBank(pid, k)
    bank.status = 'building'
    bank.density = density
    bank.beatSec = Number(settings.performanceBeatSec) || 3
    bank.durationSec = Number(k.durationSec) || 0
    bank.stats = { ...(bank.stats || {}), beatsTotal: allBeats.length, silent: silentCount, failed: 0, lastError: '' }
    bank.beats = [...keep, ...preserved].sort((a, b) => Number(a.t0) - Number(b.t0))
    const jobAbort = typeof AbortController === 'function' ? new AbortController() : null
    const job = {
      id: pid, stage: 'generating', pct: 0,
      total: allBeats.length, done: keep.length,
      missing: 0, missingIds: new Set(),
      lines: keep.reduce((n, b) => n + (Array.isArray(b.lines) ? b.lines.length : 0), 0),
      calls: 0, failed: 0, error: '', cancelled: false,
      abort: jobAbort,
      focusSec: Number.isFinite(focus) ? focus : null,
      /* 建库期间可能被拖动/切回视频；todo/cursor 允许把“还没跑的拍”按新位置重排。 */
      todo,
      cursor: 0,
      startedAt: now(), finishedAt: 0,
      density,
      /* 2026-11-23：保持 1 拍 1 调用。试过 normal 2 拍一批，真机重建反而从
       * 83/92 掉到 78/92：模型面对两个镜头时每拍只给 8 句。单拍 + 3 轮差额补漏
       * 更稳；慢一点换质量，主人看到的是密度，不是调用次数。 */
      batchSize: 1,
    }
    S.bank.job = job
    saveBank(bank, job)
    S.bank.loaded = null
    ;(async () => {
      const llm = deps.getLlm?.()
      const route = deps.routeOf?.()
      const persona = deps.persona?.() || {}
      const system = buildPerformanceSystem(persona, { density, batch: true })
      /* 把“这一批自己的超时”和“整片任务被取消”合成同一个 signal：
       * 换片时 jobAbort.abort() 能立刻打断正在跑的模型调用，不让旧任务再烧 60 秒。 */
      const signalFor = (ac) => {
        const local = ac?.signal || null
        if (!jobAbort?.signal) return local || undefined
        try {
          if (local && typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
            return AbortSignal.any([jobAbort.signal, local])
          }
        } catch { }
        return jobAbort.signal
      }
      const questionFor = (list) => {
        const hasAudience = list.some((b) => Array.isArray(b.audience) && b.audience.length)
        /* 有观众线索时走 batch 问法：它会把「这一刻观众在说」也带进 prompt，
         * 缺拍补漏能多拿到一些有具体依据的句子。 */
        if (hasAudience) return buildPerformanceBatchQuestion(list, {
          persona, mood: S.performance.mood || {}, recentLines: [], density,
          work: workInfoOf(idx),
        })
        return list.every((b) => Array.isArray(b.facts) && b.facts.length)
          ? buildShotBatchQuestion(list, {
            persona, mood: S.performance.mood || {}, recentLines: [], density,
            work: workInfoOf(idx),
          })
          : buildPerformanceBatchQuestion(list, {
            persona, mood: S.performance.mood || {}, recentLines: [], density,
            work: workInfoOf(idx),
          })
      }
      /** 补漏轮的“只补差”说明：告诉模型已有几句、还差几句，别重新写整拍。 */
      const deficitNoteFor = (list = []) => {
        const parts = []
        for (const b of list) {
          const prior = (bank.beats || []).find((x) => String(x.id || '') === String(b.id || ''))
          const have = Array.isArray(prior?.lines) ? prior.lines.length : 0
          const need = Math.max(0, minLinesFor(b) - have)
          if (need > 0) parts.push(`#${b.id} 已有${have}句，还差${need}句，只补这${need}句`)
        }
        return parts.length ? `【本轮只补差】${parts.join('；')}。已有句子不要重复。` : ''
      }
      const laneCount = 6
      let bankDirty = false
      const flush = () => {
        if (!bankDirty) return
        bankDirty = false
        const map = new Map((bank.beats || []).map((b) => [String(b.id || ''), b]))
        for (const b of allBeats) {
          const x = map.get(String(b.id || ''))
          if (!x || !Array.isArray(x.lines) || x.lines.length < minLinesFor(b)) job.missingIds.add(String(b.id))
          else job.missingIds.delete(String(b.id))
        }
        job.missing = job.missingIds.size
        job.done = Math.max(0, allBeats.length - job.missing)
        /* 主轮跑完但还有缺拍时先保持 building，补漏轮结束再判 ready/partial。 */
        bank.status = job.cancelled ? 'partial' : (job.missing ? 'building' : 'ready')
        saveBank(bank, job)
        S.bank.loaded = null
        /* 这一小段已经落盘：不等到整片 ready，先把当前 30 秒可用的句子送进队列。 */
        if (!job.cancelled) setTimeout(() => { try { refreshBankForPlayback() } catch { } }, 0)
      }
      /* ⭐⭐ 2026-11-27 建库顺序改造（主人定的方案）：
       *   **从当前播放位置向外建**，不是从片头顺序爬。
       *
       * ## 为什么必须改（真机实测）
       *   488 拍的片子，主人看到第 676 秒时银行只建到前 20 拍（约 60 秒）
       *   ⇒ 当前窗口永远没词 ⇒ 密度 0.19、最大空窗 28 秒。
       *   旧实现的排序窗口是「当前±120 秒内按 t0 升序」，
       *   而 `reprioritizeBankJob` 只在 pumpPerformance 通过全部闸之后才调用
       *   （暂停/后台完全不重排），标注回来还会整库重建 ⇒ 进度反复归零。
       *
       * ## 现在的规则
       *   每一轮都重新挑「离**此刻**播放头最近、且还没建够」的拍：
       *     · 距离 = |拍中心 - 当前秒|
       *     · 同距离按 t0 升序（向前补，不跳跃）
       *   这样播放头一动，下一轮就自动跟上，不依赖任何预排序/重排调用。
       *   已建够的拍从 todo 移除，所以不会重复烧 token。 */
      const pickNextBeats = (n) => {
        const list = Array.isArray(job.todo) ? job.todo : []
        if (!list.length) return []
        let focus = NaN
        try {
          const c = S.runtime?.clock
          focus = Number(c?.sec)
          if (!Number.isFinite(focus)) focus = Number(position()?.sec)
        } catch { focus = NaN }
        if (!Number.isFinite(focus)) {
          /* 拿不到播放头（还没开播）：按时间顺序从头建。 */
          return list.slice(0, n)
        }
        const idx = []
        for (let i = 0; i < list.length; i++) {
          const b = list[i]
          const mid = (Number(b.t0) + Number(b.t1)) / 2
          idx.push({ i, d: Math.abs((Number.isFinite(mid) ? mid : Number(b.t0) || 0) - focus) })
        }
        idx.sort((a, b) => (a.d - b.d) || (Number(list[a.i].t0) - Number(list[b.i].t0)))
        const picked = idx.slice(0, n).map((x) => list[x.i])
        /* 从 todo 里摘掉（同一拍不会建两遍）。 */
        const pickedSet = new Set(picked.map((b) => String(b.id || '')))
        job.todo = list.filter((b) => !pickedSet.has(String(b.id || '')))
        job.focusSec = focus
        return picked
      }
      const worker = async () => {
        while (!job.cancelled) {
          const batch = pickNextBeats(Math.max(1, Number(job.batchSize) || 1))
          if (!batch.length) return
          job.stage = 'generating'
          job.pct = Math.min(95, Math.round((job.done / Math.max(1, job.total)) * 100))
          try {
            const question = questionFor(batch)
            const ac = new AbortController()
            const timer = setTimeout(() => { try { ac.abort() } catch { } }, 60_000)
            let r
            try {
              r = await deps.askModel({
                llm, route, text: question, history: [],
                maxTokens: density === 'shield' ? 9000 : 6000,
                system, signal: signalFor(ac),
              })
            } finally { clearTimeout(timer) }
            if (job.cancelled) return
            let parsed = parsePerformanceBatchJson(r?.say || '', { maxPerBeat: 80 })
            job.calls++
            /* 🔴🔴 2026-11-22 真机实测：**推理型模型空回**（输出预算全烧在思考上）
             *   ⇒ 原来直接 `continue` 跳过这一批 ⇒ **那几拍永远没有弹幕**
             *   （实测：弹幕库建到一半报「模型没回内容」，整场半数拍是空的）。
             *   ⇒ 空回就**用最省的问法再问一次**（照搬视觉层的老办法）：少几拍、
             *     明确说"不要思考"、给小的 maxTokens。多数情况第二次就出得来。 */
            if (!parsed.ok) {
              const slim = batch.slice(0, 2)
              const slimQuestion = questionFor(slim)
              const ac2 = new AbortController()
              const timer2 = setTimeout(() => { try { ac2.abort() } catch { } }, 45_000)
              try {
                const r2 = await deps.askModel({
                  llm, route, text: slimQuestion, history: [],
                  maxTokens: 2600,
                  system: `${system}\n只输出 JSON，不要思考、不要解释。`,
                  signal: signalFor(ac2),
                })
                const p2 = parsePerformanceBatchJson(r2?.say || '', { maxPerBeat: 80 })
                if (p2.ok) { parsed = p2; batch.splice(0, batch.length, ...slim) }
              } catch { /* 第二次也失败就照旧跳过 */ } finally { clearTimeout(timer2) }
            }
            if (!parsed.ok) {
              job.failed++
              job.error = String(parsed.error || '模型没给可用台词').slice(0, 160)
              bank.stats.failed = job.failed
              bank.stats.lastError = job.error
              for (const b of batch) job.missingIds.add(String(b.id))
              job.missing = job.missingIds.size
              continue
            }
            const byId = new Map(parsed.beats.map((g) => [String(g.id), g.items || g.lines]))
            for (const b of batch) {
              const src = byId.get(String(b.id)) || []
              if (!src.length) { job.missingIds.add(String(b.id)); job.missing = job.missingIds.size; continue }
              const max = Math.min(
                targetLineCount(b, persona, S.performance.mood || {}, { density }),
                maxLinesForBeat(b, persona, S.performance.mood || {}, { density }),
                80,
              )
              let fresh = filterPerformanceLines(src, {
                beat: b, factPack: buildFactPack(b), recentLines: [], max, density,
              })
              /* 旧库里已有的半拍句子先保留，再和新句子合并；多次补漏会越补越齐。 */
              const prior = bank.beats.find((x) => String(x.id || '') === String(b.id || ''))
              if (prior && Array.isArray(prior.lines) && prior.lines.length) {
                fresh = [...new Set([...prior.lines, ...fresh])].slice(0, Math.max(1, max))
              }
              /* 模型偶尔只给 2–5 句；低于这一拍的最低句数时**补一次**，
               * 不许拿“少一句也算建好”把整片压成滴眼药水。 */
              if (fresh.length < minLinesFor(b)) {
                try {
                  const retryQ = buildShotBatchQuestion([b], {
                    persona, mood: S.performance.mood || {}, recentLines: fresh, density,
                  })
                  const rr = await deps.askModel({
                    llm, route, text: retryQ, history: [], maxTokens: 5000,
                    system: `${system}\n只输出 JSON，不要思考、不要解释。`,
                    signal: jobAbort?.signal,
                  })
                  const pp = parsePerformanceBatchJson(rr?.say || '', { maxPerBeat: 80 })
                  if (pp.ok) {
                    const extraSrc = pp.beats[0]?.items || pp.beats[0]?.lines || []
                    const extra = filterPerformanceLines(extraSrc, {
                      beat: b, factPack: buildFactPack(b), recentLines: fresh, max: minLinesFor(b), density,
                    })
                    for (const x of extra) if (!fresh.includes(x)) fresh.push(x)
                  }
                } catch { /* 补句失败就保持现有；绝不用空词凑 */ }
              }
              if (!fresh.length) { job.missingIds.add(String(b.id)); job.missing = job.missingIds.size; continue }
              const entry = {
                id: b.id, t0: Number(b.t0) || 0, t1: Number(b.t1) || (Number(b.t0) || 0) + 3,
                kind: b.kind || 'normal', importance: b.importance, hash: b.hash,
                lines: fresh.slice(0, Math.max(1, max)),
              }
              const at = bank.beats.findIndex((x) => String(x.id) === String(entry.id))
              if (at >= 0) bank.beats[at] = entry
              else bank.beats.push(entry)
              /* 只有达到最低句数才算这一拍完成；1~8 句仍留在 missingIds，
               * 下一轮补漏继续补，不能把“有词”当“够密”。 */
              if (fresh.length >= minLinesFor(b)) job.missingIds.delete(String(b.id))
              else job.missingIds.add(String(b.id))
              job.missing = job.missingIds.size
              job.lines += entry.lines.length
              bankDirty = true
            }
            bank.beats.sort((a, b) => Number(a.t0) - Number(b.t0))
            bank.stats.calls = job.calls
            bank.stats.lines = job.lines
            flush()
          } catch (e) {
            job.failed++
            job.error = String(e?.message || e).slice(0, 160)
            bank.stats.failed = job.failed
            bank.stats.lastError = job.error
          }
        }
      }
      try {
        await Promise.all(Array.from({ length: laneCount }, () => worker().catch(() => { })))
        /* ⭐ 2026-11-22：主轮只保证"跑完"，不保证"跑全"。
         * 真机 143/220 拍、77 拍有 facts 却没生成，旧版直接标 ready。
         * 这里对 missingIds 再做一轮小批补漏（3 拍一批，6 路并行封顶），
         * 仍然补不出来的才保留 partial —— 绝不假 ready。 */
        let repairRound = 0
        /* 2026-11-23：主轮 + 2 轮补漏后仍有 8 拍 2~7 句；放宽到 3 轮。
         * 每轮只补 missingIds，且带“已有 X 句、还差 Y 句”的差额说明，不重跑全片。 */
        while (!job.cancelled && job.missingIds.size && repairRound < 3) {
          repairRound++
          job.stage = 'repairing'
          const repairLane = async (batch) => {
            if (job.cancelled || !batch.length) return
            try {
              const augBatch = batch.map((b) => ({ ...b, audience: audienceOfBeat(b) }))
              const q = [questionFor(augBatch), deficitNoteFor(augBatch)].filter(Boolean).join('\n')
              const rr = await deps.askModel({
                llm, route, text: q, history: [],
                maxTokens: 5000,
                system: `${system}\n只输出 JSON，不要思考、不要解释。`,
                signal: jobAbort?.signal,
              })
              if (job.cancelled) return
              job.calls++
              const pp = parsePerformanceBatchJson(rr?.say || '', { maxPerBeat: 80 })
              if (!pp.ok) {
                job.failed++
                job.error = String(pp.error || '补漏轮模型没给台词').slice(0, 160)
                bank.stats.failed = job.failed
                bank.stats.lastError = job.error
                return
              }
              const byId = new Map(pp.beats.map((g) => [String(g.id), g.items || g.lines]))
              for (const b of augBatch) {
                const src = byId.get(String(b.id)) || []
                if (!src.length) continue
                const max = Math.min(
                  targetLineCount(b, persona, S.performance.mood || {}, { density }),
                  maxLinesForBeat(b, persona, S.performance.mood || {}, { density }),
                  80,
                )
                let fresh = filterPerformanceLines(src, {
                  beat: b, factPack: buildFactPack(b), recentLines: [], max, density,
                })
                const prior = bank.beats.find((x) => String(x.id || '') === String(b.id || ''))
                if (prior && Array.isArray(prior.lines) && prior.lines.length) {
                  fresh = [...new Set([...prior.lines, ...fresh])].slice(0, Math.max(1, max))
                }
                if (!fresh.length) continue
                /* 即使还不够最低句数，也先把这批写回库；下一轮继续累加。 */
                const entry = {
                  id: b.id, t0: Number(b.t0) || 0, t1: Number(b.t1) || (Number(b.t0) || 0) + 3,
                  kind: b.kind || 'normal', importance: b.importance, hash: b.hash,
                  lines: fresh.slice(0, Math.max(1, max)),
                }
                const at = bank.beats.findIndex((x) => String(x.id) === String(entry.id))
                if (at >= 0) bank.beats[at] = entry
                else bank.beats.push(entry)
                if (fresh.length >= minLinesFor(b)) job.missingIds.delete(String(b.id))
                job.missing = job.missingIds.size
                job.lines += entry.lines.length
                bankDirty = true
              }
              /* 小批 prompt 仍写不出来的拍，再用单拍「事实包」问一次：
               * 单拍 prompt 会给出完整 factPack 和可回指细节，专门救最后几个硬骨头。 */
              for (const b of augBatch) {
                if (job.cancelled || !job.missingIds.has(String(b.id))) continue
                try {
                  const singleQ = [
                    buildPerformanceQuestion(b, {
                      persona, mood: S.performance.mood || {}, recentLines: [], density,
                      factPack: buildFactPack(b), work: workInfoOf(idx),
                    }),
                    deficitNoteFor([b]),
                  ].filter(Boolean).join('\n')
                  const sr = await deps.askModel({
                    llm, route, text: singleQ, history: [],
                    maxTokens: 2200,
                    system: `${system}\n只输出 JSON，不要思考、不要解释。`,
                    signal: jobAbort?.signal,
                  })
                  if (job.cancelled) return
                  job.calls++
                  const sp = parsePerformanceJson(sr?.say || '')
                  if (!sp.ok) continue
                  let sf = filterPerformanceLines(sp.lines, {
                    beat: b, factPack: buildFactPack(b), recentLines: [], max: minLinesFor(b) + 3, density,
                  })
                  const priorS = bank.beats.find((x) => String(x.id || '') === String(b.id || ''))
                  if (priorS && Array.isArray(priorS.lines) && priorS.lines.length) {
                    sf = [...new Set([...priorS.lines, ...sf])].slice(0, Math.min(80, minLinesFor(b) + 3))
                  }
                  if (!sf.length) continue
                  const se = {
                    id: b.id, t0: Number(b.t0) || 0, t1: Number(b.t1) || (Number(b.t0) || 0) + 3,
                    kind: b.kind || 'normal', importance: b.importance, hash: b.hash,
                    lines: sf.slice(0, Math.min(80, minLinesFor(b) + 3)),
                  }
                  const sat = bank.beats.findIndex((x) => String(x.id) === String(se.id))
                  if (sat >= 0) bank.beats[sat] = se
                  else bank.beats.push(se)
                  if (sf.length >= minLinesFor(b)) job.missingIds.delete(String(b.id))
                  job.missing = job.missingIds.size
                  job.lines += se.lines.length
                  bankDirty = true
                } catch { }
              }
              bank.beats.sort((a, b) => Number(a.t0) - Number(b.t0))
              bank.stats.calls = job.calls
              bank.stats.lines = job.lines
              flush()
            } catch (e) {
              job.failed++
              job.error = String(e?.message || e).slice(0, 160)
              bank.stats.failed = job.failed
              bank.stats.lastError = job.error
            }
          }
          const repairList = allBeats.filter((b) => job.missingIds.has(String(b.id)))
          const repairBatches = []
          for (let i = 0; i < repairList.length; i += 3) repairBatches.push(repairList.slice(i, i + 3))
          let ri = 0
          const repairWorker = async () => {
            while (!job.cancelled && ri < repairBatches.length) {
              const batch = repairBatches[ri++]
              job.pct = Math.min(99, 95 + Math.round((job.done / Math.max(1, allBeats.length)) * 4))
              await repairLane(batch)
            }
          }
          await Promise.all(Array.from({ length: laneCount }, () => repairWorker().catch(() => { })))
          flush()
        }
      } finally {
        flush()
        job.finishedAt = now()
        job.stage = job.cancelled ? 'cancelled' : 'done'
        job.pct = 100
        /* 最终状态只认实际覆盖：句数不够最低密度也算 partial，绝不假 ready。 */
        const finalMap = new Map((bank.beats || []).map((b) => [String(b.id || ''), b]))
        const finalMissing = allBeats.filter((b) => {
          const x = finalMap.get(String(b.id || ''))
          return !x || !Array.isArray(x.lines) || x.lines.length < minLinesFor(b)
        }).length
        job.missing = finalMissing
        const finalBeatsAny = (bank.beats || []).filter((b) => Array.isArray(b.lines) && b.lines.length > 0).length
        const finalDensity = bankDensityInfo(bank, bank.beats)
        /* 2026-11-23：9/92 拍短句不该把整库永远钉成 partial、每 3 分钟重建。
         * 每拍都有词且全片实际密度 ≥ 档位下限（normal 3 条/秒）⇒ usable：
         * 照常播放，后台不再自动重建；真正空窗才 partial。 */
        const finalTier = finalMissing === 0
          ? 'ready'
          : (finalBeatsAny >= allBeats.length && finalDensity.ok ? 'usable' : 'partial')
        bank.status = job.cancelled ? 'partial' : finalTier
        bank.stats.calls = job.calls
        saveBank(bank, job)
        S.bank.loaded = null
        if (S.bank.job === job) S.bank.job = null
        log(`[movie] 弹幕库${job.cancelled ? '已取消' : (finalMissing ? '部分完成' : '建好')}：${bank.stats?.beatsDone || bank.beats.length}/${allBeats.length} 拍 / ${bank.stats?.lines || job.lines} 条 / ${job.calls} 次调用${job.failed ? ` / 失败 ${job.failed}` : ''}${finalMissing ? ` / 缺 ${finalMissing} 拍` : ''}`)
        /* 建库完成：即使整片还没 ready，也要把当前窗口重新灌一次。 */
        if (!job.cancelled) setTimeout(() => { try { refreshBankForPlayback() } catch { } }, 0)
      }
    })().catch((e) => { S.bank.lastError = String(e?.message || e).slice(0, 200) })
    return { ok: true, started: true, job: bankJobView(job) }
  }
  const cancelBankBuild = () => {
    const job = S.bank.job
    if (!job) return { ok: false, error: '没有在建弹幕库' }
    job.cancelled = true
    try { job.abort?.abort?.() } catch { }
    S.bank.job = null
    return { ok: true }
  }

  const observeWindow = async () => {
    try {
      if (deps.perceiver && typeof deps.perceiver.observe === 'function') {
        const o = await deps.perceiver.observe({ noFrame: true })
        if (o && o.fg) return o
      }
      if (deps.companion && typeof deps.companion.observeOnce === 'function') {
        const o = await deps.companion.observeOnce()
        if (o && o.fg) return o
      }
    } catch (e) { log('看窗口失败：' + String(e?.message || e)) }
    return null
  }

  const resolveScene = (fg) => {
    try {
      if (!deps.sceneResolver) return null
      const f = { ...(fg || {}) }
      /* 标题指纹会漏：实测 B站页面标题可能是「视频名_演示 - 个人 - Microsoft Edge」，
       * 不含「哔哩哔哩」。地址栏是同一时刻读到的，按 URL 兜底更稳；只对浏览器窗口生效。 */
      const bu = S.browserUrl
      const isBrowser = /(msedge|chrome|firefox|brave|opera|vivaldi)/i.test(String(f.proc || ''))
      /* 🔴 2026-11-10：地址栏缓存必须跟**当前窗口标题**对得上才用。
       *   真机：退出视频回到 B 站首页，S.browserUrl 还是 2 分钟内的旧视频地址
       *   ⇒ resolveScene 一直判 video ⇒ 离开视频的清理永远不触发、旧片弹幕继续飘。
       *   现在标题对不上就不用旧 URL，宁可退回标题识别。 */
      const normTitle = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
      const bt = normTitle(bu && bu.title)
      const ft = normTitle(f.title)
      const titleMatches = !bt || !ft || bt === ft
        || (bt.length >= 6 && ft.includes(bt.slice(0, 6)))
        || (ft.length >= 6 && bt.includes(ft.slice(0, 6)))
      if (isBrowser && bu && bu.ok !== false && bu.url && titleMatches && now() - Number(bu.at || 0) < 120_000) {
        f.url = String(bu.url)
      }
      return deps.sceneResolver.resolve(f, null)
    } catch { return null }
  }

  /* 浏览器窗口的标题经常是标签组（「腾讯视频 和另外 2 个页面 - 个人 - Edge」），
   * 不是视频页自己的标题。地址栏 UIA 读到的 `bu.title` 才是当前页标题；
   * 只在这种情况下替换，避免把 B站/YouTube 的窗口标题误换掉。 */
  const SHELL_BROWSER_TITLE = /(?:和另外\s*\d+\s*个页面|\d+\s*个页面\s*[-–—]|Microsoft\s*[\s\u200b\u200c\u200d]*Edge|Google Chrome|Mozilla Firefox|新标签页|新建标签页|起始页|主页|首页)/i
  const SITE_ONLY_TITLE = /^(?:腾讯视频|爱奇艺|优酷|芒果tv|哔哩哔哩|bilibili|youtube)(?:\s*[-–—|].*)?$/i
  const isShellBrowserTitle = (s) => SHELL_BROWSER_TITLE.test(String(s || ''))
  /* 把 Edge 的标签组尾巴去掉：
   *   「《剑来》…_腾讯视频 和另外 2 个页面 - 个人 - Microsoft​ Edge」
   * ⇒ 「《剑来》…_腾讯视频」
   * 地址栏读到的 `bu.title` 在真机上就带这截尾巴，不能直接当片名。 */
  const cleanBrowserTitle = (s) => clean(
    String(s || '')
      .replace(/\s*(?:和另外\s*\d+\s*个页面|\d+\s*个页面)\s*(?:[-–—]\s*(?:个人|工作|学校|家庭))?\s*(?:[-–—]\s*(?:Microsoft\s*[\s\u200b\u200c\u200d]*Edge|Google Chrome|Mozilla Firefox|Brave|Opera|Vivaldi))?\s*$/i, '')
      .replace(/\s*[-–—]\s*(?:Microsoft\s*[\s\u200b\u200c\u200d]*Edge|Google Chrome|Mozilla Firefox|Brave|Opera|Vivaldi)\s*$/i, ''),
    200,
  )
  const pageTitleFor = (fg, bu = S.browserUrl) => {
    const ft = cleanBrowserTitle(fg?.title)
    const bt = cleanBrowserTitle(bu?.title)
    if (!bt) return ft
    if (!ft) return bt
    /* 只有「窗口标题是浏览器标签组/只剩站名」时才用地址栏页面标题。
     * 普通窗口标题（如「甲视频_哔哩哔哩_bilibili」）必须保留原样，
     * 否则会拿上一个视频的旧页面标题覆盖当前视频。 */
    if ((isShellBrowserTitle(ft) || SITE_ONLY_TITLE.test(ft)) && !isShellBrowserTitle(bt)) return bt
    return ft
  }
  const isBrowserWindow = (w) => {
    if (!w) return false
    const procLower = String(w.proc || '').toLowerCase()
    return BROWSER_PROCS.some((p) => procLower.includes(p)) || Boolean(detectBrowserFromTitle(w.title))
  }
  /* 桌宠自己的窗口不是“主人切走了”：点一下宠物不能把电影弹幕停掉。 */
  const isSelfWindow = (w) => {
    if (!w) return false
    const procLower = String(w.proc || '').toLowerCase().replace(/\.exe$/i, '')
    return /^(pethost|deskpet)$/.test(procLower) || /deskpet-webview/i.test(String(w.title || ''))
  }
  /* 真正离开视频：前台既不是浏览器，也不是桌宠自己。
   * 只认 700ms 心跳刷新的 lastForeground，不能用后台播放器时钟。 */
  const leftVideoForeground = () => {
    const fg = S.lastForeground
    return Boolean(fg && (fg.proc || fg.title) && !isBrowserWindow(fg) && !isSelfWindow(fg))
  }
  /* 前台是 DSH/宠物时，从 visible tops 里找浏览器视频窗口。
   * 优先窗口标题带视频站名的；找不到再退回第一个浏览器窗口。
   * 只用于电影 hub 的自识别，不改变主活动理解的“真正前台”。 */
  const browserWindowFor = (obs, preferred = null) => {
    const cands = []
    if (isBrowserWindow(preferred)) cands.push(preferred)
    if (isBrowserWindow(obs?.fg)) cands.push(obs.fg)
    for (const w of Array.isArray(obs?.tops) ? obs.tops : []) {
      if (isBrowserWindow(w)) cands.push(w)
    }
    const uniq = []
    const seen = new Set()
    for (const w of cands) {
      const key = `${String(w?.title || '')}|${String(w?.proc || '')}`
      if (seen.has(key)) continue
      seen.add(key)
      uniq.push(w)
    }
    return uniq.find((w) => /(哔哩哔哩|bilibili|youtube|腾讯视频|爱奇艺|iqiyi|优酷|youku|芒果tv|v\.qq\.com)/i.test(String(w?.title || '')))
      || uniq[0] || null
  }
  /* 给场景识别用的窗口：如果浏览器在后台，也把它的真实页面标题/URL 带上，
   * 这样 resolveScene 能按 v.qq.com/x/cover 这类地址认出视频页。 */
  const sceneWindowFor = (obs, preferred = null) => {
    const browser = browserWindowFor(obs, preferred)
    if (!browser) return null
    const bu = S.browserUrl
    const sameProc = !bu?.proc || !browser?.proc
      || String(bu.proc).toLowerCase() === String(browser.proc).toLowerCase()
    const useBu = sameProc && bu && bu.ok !== false && bu.url ? bu : null
    return {
      ...browser,
      title: pageTitleFor(browser, useBu) || String(browser.title || ''),
      proc: String(browser.proc || bu?.proc || ''),
      ...(useBu ? { url: String(useBu.url) } : {}),
    }
  }

  /* 切换影片时清掉上一部片的实时状态；否则换片后会拿旧片的提醒/弹幕继续说话。 */
  const resetFirstLine = () => {
    try { if (S.firstLine?.timer) clearTimeout(S.firstLine.timer) } catch { }
    S.firstLine = {
      id: '', atSec: NaN, text: '', evidence: '', source: '',
      startedAt: 0, readyAt: 0, sentAt: 0, busy: false,
      attempts: 0, nextTryAt: 0, lastError: '', timer: null,
    }
  }

  const resetLiveState = () => {
    resetFirstLine()
    S.lastPlan = null
    S.lastBrowse = null
    S.lastLook = null
    S.lastPos = null
    S.lastSeek = null
    S.lastPause = null
    S.lastResume = null
    S.lastCapture = null
    S.visual = {
      id: '', shotId: '', t0: 0, print: '', at: 0, sec: NaN,
      score: 0, margin: 0, busy: false, lastError: '', blocked: false,
      checks: 0, mismatches: 0, lastCheckAt: 0, lastDropAt: 0,
    }
    S.playerClock = null
    S.smtc = null
    S.lastSpokeAt = 0
    S.lastSpokeText = ''
    S.playStartAt = 0
    /* 离开/切换视频：把上一场没等到小鱼化的真实弹幕挂起项清掉，
     * 不能等回来时拿旧片的句子补发。 */
    if (S.stream) {
      S.stream.pending = []
      S.stream.firstItems = []
      S.stream.skipped = 0
      /* 2026-11-27：首句抢跑窗口 + 最近一次"为什么没发出去"也要清。 */
      S.stream.firstLineStartedAt = 0
      S.stream.lastNull = null
      S.stream.nullHist = {}
    }
    /* 2026-11-27：换片要清运行时快照 + 发送器账本，否则旧片的队列/账本会漏到新片。 */
    try { scheduler.clear('reset-live') } catch { }
    if (S.runtime) {
      S.runtime.clock = { sec: null, durationSec: 0, paused: false, source: 'unknown', trusted: false, estimated: true, at: 0 }
      S.runtime.session = { mode: 'idle', canSend: false, reason: 'no-profile' }
      S.runtime.lastSampleAt = 0
    }
    S.indexCache = { id: '', mtime: 0, data: null }
    S.eventKey = ''
    S.eventMemory.reset()
    S.t0 = { lastSampleAt: 0, samples: 0, lastError: '', last: null }
    S.smart = {
      epoch: Number(S.smart.epoch || 0) + 1,
      t2Busy: false,
      t2Count: 0,
      t2Tokens: 0,
      t2Calls: [],
      lastT2At: 0,
      lastT2: null,
      lastT2Error: '',
      lastCompare: null,
      lastSpokeAt: 0,
      lastSpokeText: '',
      nextSpeakAt: 0,
      shownTexts: [],
      shieldEvents: {},
      lastEventId: '',
      lastTickAt: 0,
      tickCount: 0,
      lastSkip: '',
    }
    const prevPerfEpoch = Number(S.performance?.epoch || 0)
    try { S.performance?.currentGen?.ac?.abort?.() } catch { }
    /* ⚠️ 2026-11-22：现场抽帧（jit）**不在这里取消** ——
     *   它看的是「屏幕上那一帧」，跟档案是哪一片无关；
     *   取消掉就等于「B站连播时她一句画面话都说不出来」（实测）。
     *   它自己的 current() 会按「播放头还在不在这一拍附近」来判定有效性。 */
    S.performance = {
      epoch: prevPerfEpoch + 1,
      blockedUntil: 0,
      lastInvalidation: { reason: 'switch', at: now(), epoch: prevPerfEpoch + 1 },
      lastDiscard: '',
      knowledge: null,
      knowledgeKey: '',
      knowledgeKickAt: 0,
      knowledgeKickTries: 0,
      queue: [],
      dropped: 0,
      inFlight: false,
      currentGen: null,
      genSeq: 0,
      lastGenAt: 0,
      lastBeatId: '',
      lastAttemptBeatId: '',
      lastAttemptAt: 0,
      mood: { arousal: 0, interest: 0.35 },
      recentLines: [],
      calls: 0,
      empty: 0,
      generated: 0,
      sent: 0,
      sentAt: [],
      sentTexts: [],
      /* ⭐ 2026-11-12 批量预生成：台词已经备到第几秒 + 上一批 key（防重复生成）。 */
      generatedUntil: 0,
      lastBatchKey: '',
      lastBatchAt: 0,
      nextLineAt: 0,
      lastLineAt: 0,
      lastError: '',
      lastFiltered: '',
      lastParsed: null,
      lastQuestion: '',
      jitBusy: false,
      currentJit: null,
      jitSeq: 0,
      lastJitBeatId: '',
      lastJitAt: 0,
    }
  }
  /**
   * 换片专用：把上一部片的真实弹幕会话彻底作废。
   * 不能只清 pending —— sentTexts / voiceUsed / 底层 danmakuStream.currentId
   * 如果还指向上一部片，新片的小鱼化请求会拿旧片句子当素材。
   * 离开视频（leave）不清这里，只在真的换片时用，避免切回来重复说同几句。
   */
  const resetStreamForSwitch = () => {
    resetFirstLine()
    const prevSwitches = Number(S.stream?.switches || 0)
    const prevLastSwitchAt = Number(S.stream?.lastSwitchAt || 0)
    S.stream = {
      id: '', count: 0, usable: 0, loading: false, error: '', tookMs: 0,
      readyAt: 0, firstLineAt: 0, lastEmitAt: 0, sent: 0, sentAt: [], sentTexts: [], lastSec: NaN,
      seeks: 0, switches: prevSwitches, lastSwitchAt: prevLastSwitchAt,
      voiceNextAt: 0, voiceUsed: 0, pending: [], skipped: 0, firstItems: [],
    }
    /* 底层流的 currentId 必须同时离开旧片；否则 ensure() 完成前
     * peekRange() 还会从旧片返回句子。 */
    try { danmakuStream.activate('') } catch { }
  }

  /**
   * ⭐⭐ 2026-11-22：把一部片的真实弹幕流拉起来（后台、不阻塞播放）。
   *   · 只对 B站：一次 API（长片按 6 分钟分段并发）≈ 1~2 秒拿全片
   *   · 已经取过就直接用磁盘缓存（重看 0 网络）
   *   · 换片时 S.stream.id 变了，旧的结果回来会被丢弃（不会串片）
   */
  const kickStream = (p = null, src = null) => {
    const pid = String(p?.id || S.currentId || '')
    if (!pid) return null
    const st = S.stream
    if (st.id === pid && (st.loading || st.count > 0)) return null
    /* 取失败不要每 60ms 重试：15 秒退避一次（网络抖一下能自愈，又不会打爆接口）。 */
    if (st.id === pid && st.error && now() - Number(st.lastTryAt || 0) < 15_000) return null
    /* ⚠️ 只认**这部片自己的**片源：绝不能用 S.lastSource 兜底 ——
     *   刚 create 出来的空档案会拿上一片的 BV 号去取弹幕 ⇒ 新片放着旧片的词
     *   （集成测试实测漏了 7 条）。档案里没有就退回从 sourceUrl 现解析。 */
    const own = src || p?.movie?.source || null
    const fromUrl = detectSource({ url: String(p?.movie?.sourceUrl || own?.url || '') })
    const site = String(own?.site || fromUrl.site || '')
    if (site !== 'bilibili') return null
    const bvid = String(own?.bvid || fromUrl.bvid || '')
    const aid = String(own?.aid || fromUrl.aid || '')
    const cid = String(own?.cid || '')
    if (!bvid && !aid && !cid) return null
    const sameStream = String(st.id || '') === pid
    S.stream = {
      ...st, id: pid, count: 0, usable: 0, loading: true, error: '', tookMs: 0, lastTryAt: now(),
      readyAt: 0, firstLineAt: 0, lastEmitAt: 0, sent: 0, sentAt: [],
      sentTexts: sameStream ? (Array.isArray(st.sentTexts) ? st.sentTexts : []) : [],
      lastSec: NaN, voiceNextAt: 0, voiceUsed: sameStream ? Number(st.voiceUsed || 0) : 0,
      pending: [], skipped: 0, firstItems: [],
    }
    danmakuStream.ensure({
      id: pid, bvid, aid, cid,
      durationSec: Number(own?.durationSec || p?.movie?.durationSec) || 0,
    })
      .then((r) => {
        if (S.stream.id !== pid) return
        S.stream.loading = false
        S.stream.tookMs = Number(r?.tookMs) || 0
        if (!r?.ok) {
          S.stream.error = String(r?.error || '取弹幕失败')
          log('[movie] 弹幕流失败：' + S.stream.error)
          return
        }
        S.stream.count = Number(r.count) || 0
        S.stream.readyAt = now()
        danmakuStream.activate(pid)
        try {
          const info = danmakuStream.info()
          S.stream.usable = Number(info?.usable) || 0
        } catch { S.stream.usable = 0 }
        /* ⭐ 2026-11-23：流一到就先把前 55 秒的小鱼化排上。
         * 旧版等第一次 performanceTick 才请求，首句会干等一轮模型。 */
        try {
          if (settings.liveOn && settings.smartOn) {
            const p = position()
            /* 页面刚打开/暂停时也先预热首句：B站多数情况先停着，等主人点播放时
             * 首句已经改好；真正播放后 pumpStream 还会补一次，不会空等。
             * 只在能读到播放位置时预热，读不到就等开播那一拍。 */
            if (p) {
              const sec = Number(p.sec ?? S.playerClock?.sec ?? 0)
              if (Number.isFinite(sec)) maybeRequestVoice(Math.max(0, sec), pid)
            }
          }
        } catch { }
        log('[movie] 弹幕流就绪：' + pid + ' ' + S.stream.count + ' 条（可用 ' + S.stream.usable + '） / ' + S.stream.tookMs + 'ms')
      })
      .catch((e) => {
        if (S.stream.id !== pid) return
        S.stream.loading = false
        S.stream.error = String(e?.message || e).slice(0, 160)
      })
    return S.stream
  }

  const activateProfile = (p, source = null) => {
    if (!p) return null
    const oldId = String(S.currentId || '')
    const switched = oldId !== String(p.id || '')
    S.currentId = p.id
    /* 已经有正式档案了：之前等待确认的候选不再有意义，别让它污染状态。 */
    S.pending = null
    S.currentName = String(p.name || p.movie?.title || '')
    S.currentProfileUrl = String(p.movie?.sourceUrl || '')
    /* 当前档案的时长：pageConflictsWithCurrent 用它做"是不是同一部片"的硬判据
     * （B站纪录片页会在总预告/正片/下一集之间自动跳，标题兜底会误判成同一部片）。
     * ⚠️ profile.movie.durationSec 常常是 0（建档时还没读到时长），
     *   所以再退一步从索引文件里读 meta.durationSec。
     * ⚠️ 不能用 indexOf()：它定义在下面（const 有 TDZ，这里调用会抛 ReferenceError），
     *   而且这是热路径，直接读一次 JSON 文件反而更简单。 */
    S.currentDurationSec = Number(p.movie?.durationSec) || Number(p.movie?.duration) || (() => {
      try {
        const j = readJson(indexFile(p.id), null)
        return Number(j?.meta?.durationSec) || 0
      } catch { return 0 }
    })()
    if (switched && oldId) {
      /* 旧片的小鱼化缓存没有保留价值；不清会一直攒在内存里。 */
      try { voiceRewriter.forget(oldId) } catch { }
    }
    if (switched) {
      /* 🔴🔴 2026-11-27 真机根因（标注永远做不完、银行 done 反复归零）：
       *   B站纪录片/番剧页面会在**预告片 / 正片 / 下一集**之间自动跳，
       *   每跳一次都是一个不同档案 ⇒ `switched=true` ⇒ 这里把 sheetJob 取消。
       *   实测后果：sheetJob 永远停在 preview 20%、cells=0、costs.sheet=0，
       *   而 `k.ready=false` 让 needBuild 恒真 ⇒ 银行每拍重建、done 永远 0/866，
       *   整场 0.45 条/秒。
       *
       *   ⇒ 同一个**播放上下文**里换集/换预告**不取消后台任务**：
       *     · 同一部剧（同 seasonTitle / 同 bvid 前缀 / 去掉集数后同名前缀）算同一上下文；
       *     · 只是不同 ep/预告片，后台继续标完，标完的格子对新片同样有用
       *       （同一部纪录片的画面风格、人物、场景高度重叠）。
       *   真换片（另一部剧/另一部电影）仍然照旧取消，不能拿旧片的东西污染新片。 */
      const samePlaybackContext = (() => {
        try {
          const prev = store.get(TYPE, oldId)
          if (!prev) return false
          const a = String(prev?.movie?.season?.title || prev?.movie?.seasonTitle || '').trim()
          const b = String(p?.movie?.season?.title || p?.movie?.seasonTitle || '').trim()
          if (a && b && a === b) return true
          /* 同 bvid 前缀（B站同一部剧的 BV 号通常只差最后一两位）。 */
          const av = String(prev?.movie?.source?.bvid || '')
          const bv = String(p?.movie?.source?.bvid || '')
          if (av && bv && av.length === bv.length && av.slice(0, 8) === bv.slice(0, 8)) return true
          /* 同剧集标题前缀（「人生一串 第四季」系列）。 */
          const strip = (s) => String(s || '')
            .replace(/第?\s*\d+\s*[集期话]|预告|花絮|PV|OP|ED|正片/g, '')
            .replace(/\s+/g, '').slice(0, 8)
          const as = strip(prev?.name), bs = strip(p?.name)
          return Boolean(as && bs && as === bs)
        } catch { return false }
      })()
      if (samePlaybackContext) {
        /* 同一上下文：不取消，后台任务继续跑完（省掉从头再来的一整轮）。 */
        log(`[movie] 同剧集内换集/换预告（${oldId} → ${p.id}），后台标注与建库任务保留`)
      }
      /* 切片时旧片的建索引/拼图任务已没有意义，取消掉，避免后台白跑还覆盖新片。 */
      if (!samePlaybackContext && S.job && String(S.job.id || '') !== String(p.id || '')) {
        S.job.cancelled = true
        S.job = null
        S.lastJobError = '切换影片，旧的建索引任务已取消'
      }
      if (!samePlaybackContext && S.sheetJob && String(S.sheetJob.id || '') !== String(p.id || '')) {
        S.sheetJob.cancelled = true
        S.sheetJob = null
        S.lastSheetError = '切换影片，旧的拼图任务已取消'
      }
      /* ⭐ 2026-11-25 换片必做：旧片弹幕库任务必须真正停掉。
       * 只置 cancelled 不够 —— 正在跑的 askModel 还会继续占 6 路；
       * 更糟的是旧 job 的 questionFor 会用 indexOf() 当前新片信息。 */
      const oldBankJob = S.bank.job
      if (!samePlaybackContext && oldBankJob && String(oldBankJob.id || '') !== String(p.id || '')) {
        try { oldBankJob.cancelled = true } catch { }
        try { oldBankJob.abort?.abort?.() } catch { }
        S.bank.job = null
        S.bank.lastError = ''
        S.bank.lastAutoKickId = ''
        S.bank.lastAutoKickAt = 0
      }
      S.bank.loaded = null
      S.bank.lastAutoKickId = ''
      S.bank.lastAutoKickAt = 0
      resetLiveState()
      /* 视频 A→B：旧片已经取到页面/还在飞的电影弹幕也要立刻作废。
       * 只清 movie 这一类，游戏/陪伴/聊天弹幕不动。 */
      try { deps.clearDanmaku?.('movie-switch', { kind: 'movie' }) } catch { }
      /* 换片专用：把真实弹幕会话和已发记录一起换掉。
       * 绝不能只清 pending —— 旧 sentTexts 会污染新片的小鱼化 recentLines。 */
      resetStreamForSwitch()
      /* ⭐⭐ 2026-11-22 真实弹幕流：换片**立刻**取新片的（1~2 秒级）。
       *   以前换片要重跑「认片→索引→标注→建库」⇒ 几十秒到几分钟空白；
       *   现在弹幕不依赖那条流水线，点到哪一秒就从哪一秒开始吐。 */
      try { kickStream(p, source) } catch { }
    }
    if (source) S.lastSource = source
    /* 同一部片重新认到（插件重启/刷新页面）：流没拉过也补一次。 */
    try { kickStream(p, source) } catch { }
    /* 选中/自动认出影片后先热一批台词（有索引才做；没有索引会自己等建好）。 */
    try { setTimeout(() => { try { warmPerformance() } catch { } }, 120) } catch { }
    /* 首帧快线与建库并行：不等索引/sheetJob，先把当前画面上的一句准备好。 */
    try { setTimeout(() => { primeFirstLine(String(p.id || ''), NaN).catch(() => { }) }, 180) } catch { }
    return p
  }

  /* 同一个视频的稳定身份（B站 BV/av、YouTube videoId）；用来防止换片后按标题串到旧档案。 */
  const videoKeyOf = (url) => {
    const s = detectSource({ url: String(url || '') })
    if (s.site === 'bilibili' && (s.bvid || s.aid)) return `bilibili:${s.bvid || s.aid}:p${Number(s.page) || 1}`
    if (s.site === 'youtube' && s.videoId) return `youtube:${s.videoId}`
    /* 🔴 2026-11-22 真机实测（爱奇艺/腾讯）：原来只认 B站/YouTube，
     *   其它站一律返回空 ⇒ 「地址栏是不是另一部片」这个判断**永远做不了**
     *   ⇒ 连播换片时误判成冲突 ⇒ 电影弹幕被反复停掉。
     *   ⇒ 通用站：**去掉查询参数后的路径**就是身份（同一集同一路径）。 */
    if (s.site === 'tencent' && s.vid) return `tencent:${s.vid}:${s.cid || ''}`
    if (s.site === 'iqiyi' && s.qid) return `iqiyi:${s.qid}`
    const clean = String(url || '').split('#')[0].split('?')[0].replace(/\/+$/, '')
    if (/^https?:\/\//i.test(clean)) return 'url:' + clean.toLowerCase()
    return ''
  }
  const isSameVideoUrl = (a, b) => {
    const ka = videoKeyOf(a)
    const kb = videoKeyOf(b)
    if (ka && kb) return ka === kb
    const cleanUrl = (x) => String(x || '').split('#')[0].replace(/\/+$/, '')
    return Boolean(cleanUrl(a)) && cleanUrl(a) === cleanUrl(b)
  }
  /* 🔴🔴 2026-11-27 真机根因（整场电影弹幕被永久静默）：
   *   B站**纪录片/番剧**从 `video/BVxxx` 打开后会自动跳到 `bangumi/play/epxxxx`。
   *   档案里存的是 BV 地址，地址栏变成 ep 地址 ⇒ videoKeyOf 一个给出
   *   `bilibili:BVxxx:p1`、另一个给出 `url:https://.../bangumi/play/epxxxx`
   *   ⇒ 永远不相等 ⇒ pageConflictsWithCurrent() 恒为 true
   *   ⇒ deriveSessionState 恒为 switching ⇒ **银行/真实流/首帧全部停掉**，
   *     面板上看着"在播"，实际一条弹幕都不发（实测密度 0）。
   *   修法：同一站点、且至少有一边认不出片源 id（番剧页）时，用标题兜底；
   *   标题能对上就认作同一部片，不让"跳转"被误判成"换片"。
   *   ⚠️ 但标题兜底**不能**用来判"预告片 vs 正片"（同一部剧的共同片段太像），
   *      那一层由**时长**来判（见 pageConflictsWithCurrent 的时长硬校验）。 */
  const isSameVideoUrlLoose = (a, b) => {
    if (isSameVideoUrl(a, b)) return true
    const sa = detectSource({ url: String(a || '') })
    const sb = detectSource({ url: String(b || '') })
    if (!sa?.site || sa.site !== sb?.site) return false
    /* 只有 B站需要这条兜底（video → bangumi 跳转）；别的站保持严格。 */
    if (sa.site !== 'bilibili') return false
    /* 🔴 只放过**番剧路径**的跳转，不能一概放行：
     *   B站纪录片/番剧从 video/BVxxx 打开会自动跳到 bangumi/play/epxxxx，
     *   这是同一部片。除此之外的地址变化都按"真的换片"处理。 */
    const isBangumi = (u) => /\/bangumi\/play\//i.test(String(u || ''))
    const oneIsBangumi = isBangumi(a) !== isBangumi(b)
    if (!oneIsBangumi) return false
    const ia = String(sa.bvid || sa.aid || '')
    const ib = String(sb.bvid || sb.aid || '')
    /* 两边都认得出 id 且不同 ⇒ 真的换了片，不许放行。 */
    if (ia && ib && ia !== ib) return false
    /* 一边是 BV 页、一边是番剧页：用标题确认是同一部片。 */
    const ta = String(S.currentName || '')
    const tb = String(S.browserUrl?.title || S.window?.title || '')
    if (ta && tb) return titleCompatible(ta, tb)
    /* 标题也拿不到：宁可不发（保持旧行为），也不要把别的片的词飘上去。 */
    return false
  }
  /* SMTC 是 Windows 的“正在播放”会话：只信浏览器来源，且标题要能对上当前档案。
   * 对不上时只暂停电影弹幕（不是清游戏/聊天），等 autoDetect 认到片再继续。 */
  const isBrowserSmtc = (s) => Boolean(s && /msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer/i.test(String(s.app || '')))
  const titleKey = (s) => String(s || '')
    .toLowerCase()
    .replace(/[\s\-—_·:：!！?？,，.。;；'"“”‘’《》「」【】（）()\[\]]/g, '')
  const titleCompatible = (a, b) => {
    const x = titleKey(a)
    const y = titleKey(b)
    if (!x || !y) return true
    if (x.includes(y) || y.includes(x)) return true
    /* 不要求完全一致：B站标题会带“_哔哩哔哩_bilibili”后缀；
     * 但至少要有一段 6 字以上的共同片段，才认作同一部片。 */
    const need = 6
    if (x.length < need || y.length < need) return false
    for (let i = 0; i + need <= x.length; i++) {
      if (y.includes(x.slice(i, i + need))) return true
    }
    return false
  }
  /* 浏览器已经切到另一页时，绝不能继续用旧档案的库/首帧。
   * 认片是异步的（地址栏 + B站解析），这段时间里的每个 60ms 发送拍都可能把旧片台词飘到新画面上。 */
  const pageConflictsWithCurrent = () => {
    try {
      if (!S.currentId) return false
      /* 热路径每 60ms 都会问一次：优先用 activateProfile 缓存的档案信息，
       * 不能在这里同步读 profile.json，否则会拖慢整个发送泵。 */
      const profileUrl = String(S.currentProfileUrl || '')
      const pageUrl = String(S.browserUrl?.url || '')
      /* 🔴🔴 2026-11-27 真机根因（正片在播、档案却停在预告片）：
       *   B站纪录片页会在「总预告 / 正片 / 下一集」之间自动跳。
       *   预告片档案（BV1Nrx76bEZ5）和正片页面（ep8009004）都是 bilibili、
       *   一边是 bangumi 一边不是 ⇒ isSameVideoUrlLoose 走标题兜底 ⇒
       *   「人生一串 第四季」6 字共同片段命中 ⇒ **判成同一部片、不认冲突**
       *   ⇒ 档案永远停在预告片 ⇒ 银行按 68 拍建（正片有 866 拍）
       *   ⇒ 正片整场只有 0.26 条/秒。
       *
       *   ⇒ 现在先用**时长**这个最硬的判据兜一层：
       *     页面/SMTC 报的时长和当前档案索引时长差得远 ⇒ 一定不是同一部片。
       *     时长一致（或拿不到）时才走原来的 URL/标题判定。 */
      const pageDur = Number(S.runtime?.clock?.durationSec) || Number(S.smtc?.duration) || 0
      const curDur = Number(S.currentDurationSec) || 0
      if (pageDur > 60 && curDur > 60) {
        const diff = Math.abs(pageDur - curDur)
        if (diff > Math.max(20, curDur * 0.15)) return true
      }
      /* 只认地址栏的片源身份。档案名是主人/自动认片取的名字，不等于页面标题
       * （例如「表演测试片」对「表演测试_哔哩哔哩」），拿标题判冲突会误杀正常播放。
       * 2026-11-27：用 loose 版，放过 B站 video→bangumi 的正常跳转。 */
      if (pageUrl && profileUrl) return !isSameVideoUrlLoose(profileUrl, pageUrl)
      return false
    } catch { return false }
  }
  const smtcConflictInfo = () => {
    const sm = S.smtc
    if (!isBrowserSmtc(sm) || !sm.title || now() - Number(sm.at || 0) > 8000) return null
    const p = S.currentId ? store.get(TYPE, S.currentId) : null
    const curName = String(p?.name || p?.movie?.title || '')
    if (!curName || titleCompatible(sm.title, curName)) return null
    /* 🔴🔴 2026-11-22 真机实测（B站连播）：**SMTC 的标题会滞后** ——
     *   Edge 已经切到下一片了，SMTC 还报上一片的标题（实测只有一个会话，
     *   标题是「异人之下游戏」，页面却是「不要这么对我们陆玲珑啊」）。
     *   原来只看标题 ⇒ 每次连播都判"冲突" ⇒ **把电影弹幕全停了**
     *   ⇒ 主人看着就是「弹幕跟视频对不上 / 弹幕不冒了」。
     *
     *   ⇒ 冲突判定改成：**时长对不上**才算冲突（同一时刻只播一部片，
     *     时长是最硬的判据）；标题只当辅助。
     *   实测这一例：会话 dur=115，档案 durationSec=115 ⇒ 一致 ⇒ 不是冲突。 */
    const idxDur = Number(indexOf(p?.id || S.currentId)?.meta?.durationSec) || 0
    const smDur = Number(sm.duration) || 0
    if (idxDur > 0 && smDur > 0) {
      const diff = Math.abs(smDur - idxDur)
      if (diff <= Math.max(3, idxDur * 0.05)) return null
      if (diff > Math.max(15, idxDur * 0.25)) {
        return { title: sm.title, profile: curName, durationMismatch: { smDur, idxDur } }
      }
      /* 时长接近但不完全一样（±5%~25%）：可能是同一片的不同版本，先不判冲突。 */
      return null
    }
    /* 拿不到时长时，退回用「地址栏是否已经指向别的片」来判断。
     * ⚠️ 2026-11-22 实机实测（爱奇艺）：档案里的 `movie.sourceUrl` 可能是空的
     *   （自动认片时没写进去）⇒ 只看它会误判成「冲突」⇒ 电影弹幕被反复停掉。
     *   ⇒ 地址栏的 URL 要跟**当前片**比：当前片的身份从「档案 / 索引 / 认片结果」
     *   三处任一能拿到就算。 */
    const url = String(S.browserUrl?.url || '')
    const urlKey = videoKeyOf(url)
    const curKey = videoKeyOf(
      String(p?.movie?.sourceUrl || '')
      || String(indexOf(p?.id || S.currentId)?.meta?.sourceUrl || '')
      || String(S.lastSource?.url || ''),
    )
    if (urlKey && curKey && urlKey !== curKey) return null
    if (urlKey && curKey && urlKey === curKey) {
      /* 地址栏还是这一片 ⇒ 会话标题多半只是滞后 ⇒ 不算冲突。 */
      return null
    }
    if (!curKey && url) {
      /* 拿不到当前片身份，但地址栏是有视频站地址 ⇒ 可能是刚换片，也可能只是会话滞后。
       * 保守：不算冲突（宁可继续陪看，也不要无谓地停弹幕）。 */
      return null
    }
    return { title: sm.title, profile: curName }
  }

  /**
   * 读当前浏览器地址栏。优先用 CDP 的新鲜结果（同一拍刚探测过），
   * 否则按「窗口标题+进程」缓存；标题变了才重新跑 UIA（换视频/换标签页会变标题）。
   * 这是自动换片的关键：不能把第一次读到的 URL 永久缓存。
   */
  const readBrowserUrl = async (fg, bridge = null) => {
    const title = String(fg?.title || '')
    const proc = String(fg?.proc || '')
    const freshBridge = bridge && bridge.ok && bridge.url && now() - Number(bridge.at || 0) < 15_000 ? bridge : null
    if (freshBridge) {
      S.browserUrl = { ok: true, url: String(freshBridge.url), title: String(freshBridge.title || title), proc, at: now(), via: 'bridge' }
      return String(freshBridge.url)
    }
    const cached = S.browserUrl
    if (cached?.ok && cached.url && cached.title === title && cached.proc === proc && now() - Number(cached.at || 0) < 120_000) {
      return String(cached.url)
    }
    try {
      const bu = await browserUrlReader({ allowBackground: true })
      if (bu?.ok && bu.url) {
        S.browserUrl = { ...bu, title: String(bu.title || title), proc: String(bu.proc || proc), at: now(), via: 'uia' }
        return String(bu.url)
      }
    } catch { /* 读不到地址栏就退回标题识别，不硬猜 */ }
    return ''
  }

  /* ── 认片（窗口标题 / 网址 / 浏览器只读桥） ── */
  const identify = async (opt = {}) => {
    const obs = opt.obs || await observeWindow()
    if (!obs || !obs.fg) return { ok: false, error: '没读到前台窗口' }
    /* UIA 偶尔给的是标签组标题（「腾讯视频 和另外 N 个页面」）；
     * 地址栏读到的当前页标题才带片名。先预取一次，读完地址栏后再校正。
     * 只对浏览器窗口做这件事，避免拿上一个浏览器的旧页标题污染 DSH 场景。 */
    const procLower = String(obs.fg.proc || '').toLowerCase()
    const isBrowserProc = BROWSER_PROCS.some((p) => procLower.includes(p)) || detectBrowserFromTitle(obs.fg.title)
    const preTitle = (isBrowserProc ? pageTitleFor(obs.fg, S.browserUrl) : String(obs.fg.title || ''))
      || String(obs.fg.title || '')
    S.lastWindow = { title: preTitle, proc: String(obs.fg.proc || ''), at: now() }

    /* 浏览器只读桥：只读当前标签页 URL / video.currentTime，不注入不点击 */
    let bridge = null
    try {
      if (isBrowserProc || S.lastSource?.kind === 'browser') {
        /* 🔴🔴 2026-11-22 主人：「如果是短视频你让等20几秒？」
         *   原来这里**无条件**再 probe 一次 CDP：没有调试端口时要等 1.2 秒超时，
         *   而 autoDetect 前一拍刚探过 ⇒ 认片活活多花 1.2 秒。
         *   ⇒ 5 秒内刚探过就直接复用，不再重复等超时。
         * ⭐ 2026-11-23：没有新鲜结果也不在这里等端口 —— 先走 UIA 地址栏认片，
         *   CDP 探活丢到后台，探到了下一拍自然用上。 */
        const fresh = S.bridge && now() - Number(S.bridge.at || 0) < 5000 ? S.bridge : null
        if (fresh?.ok) bridge = fresh
        else {
          try {
            const probe = browserBridge.probe({ site: S.lastSource?.site })
            if (probe && typeof probe.then === 'function') {
              /* 给 CDP 一个很短的机会（150ms），但绝不拿三个端口超时来挡认片。
               * 150ms 内回来的正常桥照旧用；没回来就后台继续探，下一拍补上。 */
              const raced = await Promise.race([
                Promise.resolve(probe).catch(() => null),
                new Promise((resolve) => setTimeout(() => resolve(null), 150)),
              ])
              if (raced) {
                bridge = raced
                S.bridge = { ...raced, at: now() }
              } else {
                void Promise.resolve(probe).then((b) => { if (b) S.bridge = { ...b, at: now() } }).catch(() => { })
              }
            } else if (probe) {
              bridge = probe
              S.bridge = { ...probe, at: now() }
            }
          } catch { }
        }
      }
    } catch { /* 桥挂了不影响认片 */ }

    /* CDP 没开时，退到 UI Automation 读地址栏（只读，不点击） */
    /* 🔴🔴 2026-11-22 主人：「如果是短视频你让等20几秒？」
     *   原来即使已经拿到了 URL（autoDetect 每次都传 url），这里还会**再读一遍地址栏**：
     *   没有 CDP 时走 UIA，实测要 0.5~3.5 秒 ⇒ 白等。
     *   ⇒ 有 opt.url 就直接用，不再读。 */
    const pageUrl = (isBrowserProc && !opt.url) ? await readBrowserUrl({ ...obs.fg, title: preTitle }, bridge) : ''
    const fg = {
      ...obs.fg,
      title: (isBrowserProc ? pageTitleFor(obs.fg, S.browserUrl) : String(obs.fg.title || '')) || preTitle,
      proc: String(isBrowserProc ? (S.browserUrl?.proc || obs.fg.proc || '') : (obs.fg.proc || '')),
    }
    S.lastWindow = { title: fg.title, proc: fg.proc, at: now() }
    const scene = resolveScene(fg)
    const rawUrl = String(opt.url || pageUrl || findUrl(fg.title) || '')
    let src = detectSource({ title: fg.title, proc: fg.proc, url: rawUrl })
    /* ⭐ 2026-11-29：B站季页面（/bangumi/play/ssXXXX）没有 BV/ep，旧版在这里
     * 只认 bvid/aid/epId，会把它当成“不是视频站”拦掉 ⇒ 永远 no-profile。
     * 通用场景识别已经确认这是视频；这里没有 B站 ID 就转成 generic 浏览器片源，
     * 让 startIndex 走「浏览器现场画面」兜底，不许静默 0 条弹幕。 */
    const biliNoId = src.site === 'bilibili' && !(src.bvid || src.aid || src.epId || src.seasonId)
    if (biliNoId) {
      src = {
        ...src,
        site: 'generic',
        kind: 'browser',
        adapter: 'bilibili',
        siteLabel: 'B站',
        fallbackFrom: 'bilibili',
        confidence: 'medium',
      }
    }
    const fromWindow = guessTitleFromWindow(fg.title, fg.proc)
    const guessed = (src.site === 'bilibili' || src.site === 'youtube')
      ? (String(src.title || '').trim() || fromWindow)
      : fromWindow
    S.lastSource = src

    /* B站标签页只有标题时，用搜索找 BV 号（不读登录态，失败就退回标题）。
     * ⚠️ 已经有 ep/ss 身份时不能再搜：季页面标题太泛，搜出来的 BV 可能不是当前集，
     *    会把 ss→ep 的正确链路提前覆盖掉。 */
    if (src.site === 'bilibili' && !src.bvid && !src.aid && !src.epId && !src.seasonId && guessed) {
      try {
        const sr = await source.searchBilibili(guessed, { limit: 1 })
        if (sr.ok && sr.items && sr.items[0] && sr.items[0].bvid) {
          src = { ...src, bvid: sr.items[0].bvid, url: `https://www.bilibili.com/video/${sr.items[0].bvid}`, title: sr.items[0].title || src.title, confidence: 'medium' }
          S.lastSource = src
        }
      } catch { }
    }

    const title = guessed || src.title || ''
    /* 🔴 2026-11-22：窗口标题读不出来时（UIA 偶尔只给「和另外 N 个页面」），
     *   只要地址栏有 B站 BV 号 / YouTube videoId，就还能解析出片名 —— 不能在这里就放弃。 */
    /* ⭐ 2026-11-27 bangumi 链接（ep 号）也算"有视频 id"：
     *   B站把纪录片/番剧重定向到 bangumi/play/epXXX 后地址栏没有 BV，
     *   旧版在这里把它当"不是视频站"拦掉 ⇒ 永远 no-profile（真机实锤）。
     *   epId 在 identify→resolve 里反查回 BV。 */
    const hasVideoId = (src.site === 'bilibili' && (src.bvid || src.aid || src.epId || src.seasonId)) || (src.site === 'youtube' && src.videoId)
    if (!title && !hasVideoId) return { ok: false, error: '看不出这是什么片子（标题里没片名）' }
    /* 先按片源身份找：同一个 BV/YouTube id 永远回到同一个档案（换片不会串到旧片）。
     * 🔴🔴 2026-11-27 真机根因（明明有档案却认不出 → 重复建档 → 615 段标注白扔）：
     *   档案里存的是 `video/BV1fFy6z6En1`，浏览器落在 `bangumi/play/ep8009004`
     *   —— 严格版 isSameVideoUrl 判 false ⇒ 有档案也认不出 ⇒ 新建一个空档案。
     *   ⇒ 改用 loose 版（放过 B站 video→bangumi 的正常跳转），
     *     但**必须再用时长核一次**：同一部剧的各集共用「人生一串 第四季」，
     *     标题兜底会把第 1 集的档案认给第 4 集（实测认成「1 同道中人」）。
     *     时长差超过 15% ⇒ 一定不是同一部片。 */
    const pageDurNow = Number(S.runtime?.clock?.durationSec) || Number(S.smtc?.duration) || 0
    if (rawUrl) {
      for (const entry of store.list(TYPE)) {
        const known = store.get(TYPE, entry.id)
        if (!known) continue
        if (!isSameVideoUrlLoose(known.movie?.sourceUrl, rawUrl)) continue
        const knownDur = Number(known.movie?.durationSec)
          || Number(readJson(indexFile(known.id), null)?.meta?.durationSec) || 0
        if (pageDurNow > 60 && knownDur > 60) {
          const diff = Math.abs(pageDurNow - knownDur)
          if (diff > Math.max(20, knownDur * 0.15)) {
            log(`[movie] 档案「${known.name}」时长对不上（档案 ${Math.round(knownDur)}s / 页面 ${Math.round(pageDurNow)}s），不是同一部片，继续找`)
            continue
          }
        }
        activateProfile(known, known.movie?.source || src)
        store.touch(TYPE, known.id, { title: fg.title, proc: fg.proc })
        return { ok: true, matched: true, profile: known, scene, title: known.name || title, source: known.movie?.source || src, bridge }
      }
    }
    /* 已知档案优先（不重新搜） */
    /* 只靠进程名（+3）不能算匹配：必须同时有片名（+2）才到 5，防同播放器串片 */
    const found = store.find(TYPE, { proc: fg.proc, title: fg.title }, { minScore: 5 })
    if (found.match) {
      const p = store.get(TYPE, found.match.id)
      /* 标题像但网址指向另一个视频时，不能算同一部片（否则换集会串旧档案）。
       * 🔴 2026-11-27：同样用 loose 版（B站 video→bangumi 跳转不算换片），
       *   并**用时长再核一次**（同一部剧各集标题太像，标题兜底会跨集误认）。 */
      const knownUrl = String(p?.movie?.sourceUrl || '')
      const differentVideo = Boolean(p && rawUrl && knownUrl && !isSameVideoUrlLoose(knownUrl, rawUrl))
      const knownDur2 = Number(p?.movie?.durationSec)
        || Number(readJson(indexFile(found.match.id), null)?.meta?.durationSec) || 0
      const durationMismatch = Boolean(pageDurNow > 60 && knownDur2 > 60
        && Math.abs(pageDurNow - knownDur2) > Math.max(20, knownDur2 * 0.15))
      if (p && !differentVideo && !durationMismatch) {
        activateProfile(p, p.movie?.source || src)
        store.touch(TYPE, p.id, { title: fg.title, proc: fg.proc })
        return { ok: true, matched: true, profile: p, scene, title, source: p.movie?.source || src, bridge }
      }
    }
    /* 能拿到 BV 号 / YouTube ID 就先解析片源身份（B站 0 token API） */
    let resolved = null
    if ((src.site === 'bilibili' && (src.bvid || src.aid || src.epId || src.seasonId)) || (src.site === 'youtube' && src.videoId)) {
      try { resolved = await source.resolve(src) } catch (e) { log('解析片源失败：' + String(e?.message || e)) }
    }
    const finalTitle = cleanWorkTitle(resolved?.ok && resolved.title ? resolved.title : title, rawUrl)
    const info = opt.auto ? { year: '', genre: [], source: 'none' } : await searchInfo(finalTitle)
    const candidate = {
      title: finalTitle,
      year: info.year,
      genre: info.genre,
      sourceInfo: info.source,
      source: resolved?.ok ? resolved.source : src,
      sourceUrl: rawUrl || (resolved?.ok ? resolved.source?.url || '' : ''),
      durationSec: resolved?.ok ? Number(resolved.durationSec) || 0 : 0,
      at: now(),
    }
    /* 面板上的「不是」= 主人否定这次猜测：只清候选，绝不建档 */
    if (opt.reject) {
      S.pending = null
      return { ok: true, skipped: true, message: '好，这次不建，等看清一点再说' }
    }
    if (opt.confirm === false) {
      /* confirm:false 只表示"先别问"，仍然不建档；建档必须显式 confirm */
      return { ok: true, needConfirm: true, candidate, scene, bridge }
    }
    S.pending = candidate
    return {
      ok: true, needConfirm: true, candidate, scene, bridge,
      message: '小鱼猜是《' + finalTitle + '》' + (resolved?.ok ? `（${resolved.source.site === 'bilibili' ? 'B站' : '视频站'}，${Math.round((resolved.durationSec || 0) / 60)} 分钟）` : '') + '，确认一下？',
    }
  }

  /** 网上查片：只取白名单字段；正文不落盘 */
  const searchInfo = async (title) => {
    const q = String(title || '').trim()
    if (!q) return { year: '', genre: [], source: 'none' }
    try {
      const search = deps.searchInfo
        ? await deps.searchInfo(q)
        : (deps.webSearch && typeof deps.webSearch.search === 'function'
          ? await deps.webSearch.search({ query: `《${q}》 电影 年份 类型` })
          : null)
      if (!search) return { year: '', genre: [], source: 'none' }
      const text = [search.content, ...(Array.isArray(search.sources) ? search.sources.map((s) => `${s.title || ''} ${s.snippet || ''}`) : [])].join(' ')
      const wl = extractWhitelist(text)
      S.costs.search++
      return { ...wl, source: search.content ? 'web' : 'none' }
    } catch (e) {
      log('查片失败：' + String(e?.message || e))
      return { year: '', genre: [], source: 'error' }
    }
  }

  const adoptCandidate = (candidate, obs) => {
    /* 🔴🔴 2026-11-27 真机根因（重复建档，旧档案 615 段标注白扔）：
     *   以前这里**无条件 store.create**。B站纪录片会 video/BV → bangumi/ep 跳转，
     *   标题也会变（「04 边城浪子」vs「4 边城浪子」），于是同一部片建出两个档案：
     *     旧 movie-纪录片-人生一串-第四季-04-边城浪子-1y5hmy（615 段、标注完整）
     *     新 movie-人生一串-第四季-4-边城浪子-13qq5v（从零开始、labeled=0）
     *   ⇒ 新档案没有标注 ⇒ k.ready 恒 false ⇒ 银行反复重建、done 永远 0/866
     *   ⇒ 整场 0.45 条/秒。
     *   ⇒ 现在先找**同一个视频/同一集**的已有档案，命中就复用（补上缺的 source 信息），
     *     绝不再建第二个。 */
    const candUrl = String(candidate.sourceUrl || '')
    const candBvid = String(candidate?.source?.bvid || '')
    const candEp = String(candidate?.source?.epId || '')
    const reuse = (() => {
      try {
        for (const entry of store.list(TYPE)) {
          const known = store.get(TYPE, entry.id)
          if (!known) continue
          const ku = String(known.movie?.sourceUrl || '')
          const kb = String(known.movie?.source?.bvid || '')
          const ke = String(known.movie?.source?.epId || '')
          /* ⚠️🔴 2026-11-27 复用**只认严格身份**（同 BV / 同 ep / 同 URL）。
           *   之前这里用了 isSameVideoUrlLoose —— 它会走标题兜底，
           *   而同一部剧的各集标题共用「人生一串 第四季」⇒
           *   **第 1 集的档案会被拿去复用给第 4 集**（实测认成了「1 同道中人」，
           *   面板名字错、samePlaybackContext 判断也错）。
           *   ⇒ 复用只认硬身份；"同一集但 URL 形式不同（video↔bangumi）"
           *     由下面的 epId 反查兜住，不需要标题兜底。 */
          /* ① 同一个 BV（最强身份）。 */
          if (candBvid && kb && candBvid === kb) return known
          /* ② 同一个 ep 号。 */
          if (candEp && ke && candEp === ke) return known
          /* ③ 完全相同的 URL。 */
          if (candUrl && ku && isSameVideoUrl(ku, candUrl)) return known
        }
      } catch { }
      return null
    })()
    if (reuse) {
      const p0 = reuse
      if (candidate.source || candidate.sourceUrl) {
        p0.movie = {
          ...(p0.movie || {}),
          /* 不覆盖已有的 sourceUrl（旧档案里是 canonical BV，比 bangumi 链接更稳）。 */
          sourceUrl: String(p0.movie?.sourceUrl || candidate.sourceUrl || ''),
          source: { ...(p0.movie?.source || {}), ...(candidate.source || {}) },
          durationSec: Number(p0.movie?.durationSec) || Number(candidate.durationSec) || 0,
        }
        store.save(TYPE, p0)
      }
      if (obs?.fg) store.bindMatch(TYPE, p0.id, { title: obs.fg.title, proc: obs.fg.proc })
      S.pending = null
      const fresh0 = store.get(TYPE, p0.id)
      activateProfile(fresh0, candidate.source || null)
      log(`[movie] 复用已有档案（不再重复建档）：${p0.id}`)
      return { ok: true, created: false, reused: true, profile: fresh0, source: candidate.source || null }
    }
    const c = store.create(TYPE, { name: candidate.title, aliases: [] })
    if (!c.ok) return { ok: false, error: c.error || '建档失败' }
    const p = c.profile
    if (candidate.year) store.upsertFact(TYPE, p.id, { text: `${candidate.title}（${candidate.year}）`, category: 'meta', source: 'web' })
    if (candidate.genre?.length) store.upsertFact(TYPE, p.id, { text: `类型：${candidate.genre.join(' / ')}`, category: 'meta', source: 'web' })
    if (candidate.source || candidate.sourceUrl) {
      p.movie = {
        ...(p.movie || {}),
        source: candidate.source || null,
        sourceUrl: String(candidate.sourceUrl || ''),
        durationSec: Number(candidate.durationSec) || Number(p.movie?.durationSec) || 0,
      }
      store.save(TYPE, p)
    }
    if (obs?.fg) store.bindMatch(TYPE, p.id, { title: obs.fg.title, proc: obs.fg.proc })
    S.pending = null
    const fresh = store.get(TYPE, p.id)
    activateProfile(fresh, candidate.source || null)
    try {
      const url = String(candidate.sourceUrl || candidate.source?.url || '')
      if (url) {
        const m = S.bridge?.metadata || {}
        learnSite({
          url, adapter: adapterForUrl(url), title: candidate.title,
          titleSuffix: titleSuffixFrom(m.pageTitle, m.ogTitle),
          durationSec: candidate.durationSec, ok: true, at: now(),
        })
      }
    } catch { }
    return { ok: true, created: c.created, profile: fresh, source: candidate.source || null }
  }

  const confirm = async (name) => {
    const cand = S.pending
    if (!cand) return { ok: false, error: '没有待确认的片子' }
    const c = store.create(TYPE, { name: String(name || cand.title || '').trim() })
    if (!c.ok) return { ok: false, error: c.error || '建档失败' }
    const p = c.profile
    if (cand.year) store.upsertFact(TYPE, p.id, { text: `${cand.title}（${cand.year}）`, category: 'meta', source: 'web' })
    if (cand.genre?.length) store.upsertFact(TYPE, p.id, { text: `类型：${cand.genre.join(' / ')}`, category: 'meta', source: 'web' })
    if (cand.source || cand.sourceUrl) {
      p.movie = {
        ...(p.movie || {}),
        source: cand.source || null,
        sourceUrl: String(cand.sourceUrl || ''),
        durationSec: Number(cand.durationSec) || 0,
      }
      store.save(TYPE, p)
    }
    /* 主人点头「就是它」：把当前窗口也绑上，否则下次同一部片仍会被问 */
    if (S.lastWindow?.title || S.lastWindow?.proc) {
      store.bindMatch(TYPE, p.id, { title: S.lastWindow.title, proc: S.lastWindow.proc })
    }
    try {
      const url = String(cand.sourceUrl || cand.source?.url || '')
      if (url) {
        const m = S.bridge?.metadata || {}
        learnSite({
          url, adapter: adapterForUrl(url), title: cand.title,
          titleSuffix: titleSuffixFrom(m.pageTitle, m.ogTitle),
          durationSec: cand.durationSec, ok: true, at: now(),
        })
      }
    } catch { }
    S.pending = null
    const fresh = store.get(TYPE, p.id)
    activateProfile(fresh, cand.source || null)
    return { ok: true, profile: fresh, source: cand.source || null }
  }

  const create = (name) => {
    const c = store.create(TYPE, { name: String(name || '').trim() })
    if (!c.ok) return c
    activateProfile(store.get(TYPE, c.entry.id), null)
    return { ok: true, created: c.created, profile: store.get(TYPE, c.entry.id) }
  }

  const select = (id) => {
    const p = store.get(TYPE, String(id || ''))
    if (!p) return { ok: false, error: '档案不存在' }
    activateProfile(p, p.movie?.source || null)
    return { ok: true, profile: p }
  }

  const remove = (id, confirmWord) => {
    if (String(confirmWord || '') !== 'DELETE') return { ok: false, error: '删除需要输入 DELETE 确认' }
    const pid = String(id || '')
    const r = store.removeSubject(TYPE, pid)
    if (r.ok && S.currentId === pid) { S.currentId = ''; S.currentName = ''; S.currentProfileUrl = ''; resetLiveState() }
    return r
  }

  /* ── 抽帧索引（0 token 的主体） ── */
  const indexOf = (id) => {
    const pid = String(id || S.currentId || '')
    if (!pid) return null
    const f = indexFile(pid)
    if (!existsSync(f)) {
      if (S.indexCache.id === pid) S.indexCache = { id: '', mtime: 0, data: null }
      return null
    }
    /* 智能弹幕 2 秒一拍会频繁查索引；用 mtime 缓存，别每次从磁盘重读/重解析。 */
    try {
      const mt = statSync(f).mtimeMs
      if (S.indexCache.id === pid && S.indexCache.mtime === mt) return S.indexCache.data
      const j = readJson(f, null)
      const data = j && j.schema ? j : null
      S.indexCache = { id: pid, mtime: mt, data }
      return data
    } catch {
      return null
    }
  }

  const setFile = (id, file) => {
    const pid = String(id || S.currentId || '')
    if (!pid) return { ok: false, error: '没有选中的片子' }
    const p = store.get(TYPE, pid)
    if (!p) return { ok: false, error: '档案不存在' }
    const raw = String(file || '').trim()
    /* 换片源 = 旧索引作废（否则新片会拿旧片的段/时间轴） */
    try { unlinkSync(indexFile(pid)) } catch { }
    try { unlinkSync(evidenceFile(pid)) } catch { }
    S.lastPlan = null
    S.lastBrowse = null
    S.lastPos = null
    S.lastSeek = null
    S.lastPause = null
    S.lastResume = null
    try { invalidatePerformance('switch', { blockMs: 0 }) } catch { }
    if (/^https?:\/\//i.test(raw)) {
      p.movie = { ...(p.movie || {}), file: '', sourceUrl: raw, source: detectSource({ url: raw }), setAt: now(), storyboard: null }
      store.save(TYPE, p)
      return { ok: true, sourceUrl: raw, source: p.movie.source }
    }
    p.movie = { ...(p.movie || {}), file: raw, sourceUrl: '', source: detectSource({ file: raw }), setAt: now(), storyboard: null }
    store.save(TYPE, p)
    return { ok: true, file: p.movie.file }
  }

  const startIndex = async (opt = {}) => {
    if (S.job) return { ok: false, code: 'busy', error: '正在建索引，等这次弄完' }
    const pid = String(opt.id || S.currentId || '')
    if (!pid) return { ok: false, error: '先选一部片子' }
    const p = store.get(TYPE, pid)
    if (!p) return { ok: false, error: '档案不存在' }
    const fileRaw = String(opt.file || p.movie?.file || '').trim()
    const file = /^https?:\/\//i.test(fileRaw) ? '' : fileRaw
    const rawUrl = String((/^https?:\/\//i.test(fileRaw) ? fileRaw : '') || opt.url || p.movie?.sourceUrl || '')
    let ref = opt.source || p.movie?.source || detectSource({ title: p.name, url: rawUrl })
    if (file && (!ref || ref.kind === 'unknown' || ref.kind === 'local')) ref = detectSource({ file })
    if (!file && rawUrl && (!ref || ref.kind === 'local' || ref.kind === 'unknown')) ref = detectSource({ url: rawUrl })
    let isGenericLive = Boolean(ref && ref.site === 'generic' && ref.kind !== 'local' && (ref.url || p.movie?.sourceUrl || rawUrl))
    const isCnStream = Boolean(ref && (ref.site === 'tencent' || ref.site === 'iqiyi') && ref.kind !== 'local')
    /* ⭐ 2026-11-29：B站季页面/未知 B站页可能连 BV/ep 都拿不到。
     * 先按 B站正常解析；解析失败时走下面的通用浏览器兜底，不能整条路直接失败。 */
    const isBiliNoId = Boolean(ref && ref.site === 'bilibili' && ref.kind !== 'local'
      && !ref.bvid && !ref.aid && !ref.epId
      && (ref.url || p.movie?.sourceUrl || rawUrl))
    const isStream = Boolean(ref && (ref.site === 'bilibili' || ref.site === 'youtube') && ref.kind !== 'local') || isGenericLive || isCnStream
    if (!file && !isStream) {
      return { ok: false, error: '这部片子没有片源：选本地文件，或贴 B站/腾讯/爱奇艺/其它视频页网址' }
    }
    const threshold = clamp(opt.threshold ?? settings.threshold, 0.01, 0.9)
    S.lastJobError = ''
    S.job = { id: pid, file, stage: file ? 'probe' : 'resolve', pct: 0, startedAt: now(), error: '', mode: file ? 'local' : 'stream', cancelled: false }
    const job = S.job
    ;(async () => {
      const ensureActive = () => { if (job.cancelled) throw new Error('已取消') }
      try {
        if (file) {
          job.stage = 'probe'; job.pct = 5
          const probe = await media.probeMedia(file, { timeoutMs: 30_000 })
          ensureActive()
          if (!probe.ok) throw new Error(probe.error || '读不了这个文件')

          job.stage = 'cuts'; job.pct = 20
          const cuts = await media.detectCuts(file, { threshold, timeoutMs: 180_000 })
          ensureActive()
          if (!cuts.ok) throw new Error(cuts.error || '切点抽不出来')

          job.stage = 'frames'; job.pct = 40
          const frames = await media.sampleFrames(file, { everySec: settings.everySec, timeoutMs: 180_000 })
          ensureActive()
          if (!frames.ok) throw new Error(frames.error || '帧抽不出来')

          job.stage = 'audio'; job.pct = 65
          const audio = probe.hasAudio ? await media.audioEnvelope(file, { windowSec: 1, timeoutMs: 180_000 }) : { ok: true, windows: [] }
          ensureActive()

          job.stage = 'index'; job.pct = 85
          const meta = {
            title: p.name || probe.title || '',
            year: probe.year || '',
            genre: probe.genre || [],
            durationSec: probe.durationSec,
            file,
            hasAudio: Boolean(probe.hasAudio),
            hasSubs: Boolean(probe.hasSubs),
            provider: 'local',
          }
          const index = buildIndexFromSignals({
            meta,
            cuts: cuts.cuts,
            frames: frames.frames,
            audio: audio.ok ? audio.windows : [],
            chapters: probe.chapters,
            threshold,
            builtAt: now(),
          })
          index.mode = 'local'
          index.meta.provider = 'local'
          const previewPlan = contactSheetPlan(probe.durationSec, {
            cols: settings.sheetCols, rows: settings.sheetRows,
            everySec: settings.sheetEverySec, maxSheets: settings.maxSheets,
          })
          index.preview = { ...previewPlan, count: previewPlan.frames }
          ensureActive()
          writeIndex(pid, index)
          writeJson(evidenceFile(pid), {
            at: now(), file, threshold, provider: 'local',
            probe: { durationSec: probe.durationSec, title: probe.title, year: probe.year, genre: probe.genre, hasAudio: probe.hasAudio, hasSubs: probe.hasSubs, chapters: probe.chapters },
            raw: { cuts: cuts.cuts, frameCount: frames.frames.length, audioWindows: audio.ok ? audio.windows.length : 0 },
            commands: {
              cuts: `ffmpeg -i <file> -vf "select='gt(scene,${threshold})',showinfo" -fps_mode vfr -f null -`,
              frames: `ffmpeg -i <file> -vf "fps=1/${settings.everySec},scale=32:32,format=gray" -f rawvideo -`,
              audio: 'ffmpeg -i <file> -af "aresample=1000,astats=metadata=1:reset=1000,ametadata=print:key=lavfi.astats.Overall.RMS_level" -f null -',
            },
          })
          p.movie = {
            ...(p.movie || {}), file, source: { schema: 'deskpet-movie-source/v1', kind: 'local', site: 'local', file },
            sourceUrl: '', durationSec: probe.durationSec, indexedAt: now(), threshold, mode: 'local',
          }
          store.save(TYPE, p)
          S.costs.index++
          job.stage = 'done'; job.pct = 100
          setTimeout(() => { try { warmPerformance() } catch { } }, 200)
          return
        }

        /* ── 流媒体：B站 / YouTube（只拿身份 + 预览图，不下载正片） ── */
        job.stage = 'resolve'; job.pct = 10
        const liveMeta = S.bridge?.metadata || {}
        const smtcDuration = isBrowserSmtc(S.smtc) ? Number(S.smtc?.duration) || 0 : 0
        const genericDuration = Number(S.playerClock?.duration) || Number(S.bridge?.duration) || smtcDuration || Number(p.movie?.durationSec) || 0
        let view = isGenericLive
          ? {
            ok: true,
            source: { schema: 'deskpet-movie-source/v1', kind: 'browser', site: 'generic', url: String(ref.url || rawUrl || ''), durationSec: genericDuration },
            title: String(liveMeta.ogTitle || liveMeta.pageTitle || p.name || '').slice(0, 160),
            durationSec: genericDuration,
            creatorName: String(liveMeta.author || '').slice(0, 80),
            description: String(liveMeta.ogDescription || liveMeta.description || '').slice(0, 400),
          }
          : await Promise.resolve().then(() => source.resolve(ref)).catch((e) => ({ ok: false, error: String(e?.message || e || '片源解析失败') }))
        /* 🔴 2026-11-23：腾讯/爱奇艺官方接口失败（无登录/地区/接口变动）时，
         * 不能整条路直接失败。只要浏览器里有视频矩形，就退回通用 UIA 屏幕连拍；
         * 这就是“没有 CDP 也能先陪看”的兜底，绝不假装官方流成功。 */
        if ((!view || !view.ok) && (isCnStream || isBiliNoId)) {
          const fallbackDur = Number(S.playerClock?.duration) || Number(S.bridge?.duration)
            || smtcDuration || Number(p.movie?.durationSec) || 0
          const hasRect = Boolean(S.playerClock?.videoRect)
          if (hasRect || fallbackDur > 0) {
            log('[movie] ' + String(ref.site || '通用站') + ' 片源解析失败，改用浏览器现场画面：' + String(view?.error || '').slice(0, 80))
            view = {
              ok: true,
              source: {
                schema: 'deskpet-movie-source/v1', kind: 'browser', site: 'generic',
                url: String(ref.url || rawUrl || ''), durationSec: fallbackDur,
              },
              title: String(S.browserUrl?.title || liveMeta.ogTitle || liveMeta.pageTitle || p.name || '').slice(0, 160),
              durationSec: fallbackDur,
              creatorName: String(liveMeta.author || '').slice(0, 80),
              description: String(liveMeta.ogDescription || liveMeta.description || '').slice(0, 400),
            }
            isGenericLive = true
          }
        }
        ensureActive()
        if (!view || !view.ok) throw new Error(view?.error || '片源解析失败')
        let src = { ...(view.source || ref), durationSec: Number(view.durationSec) || 0 }
        /* 🔴🔴 2026-11-22 真机实测（腾讯视频）：
         *   官方 playurl 接口给的是**试看片段**（实测 205.12 秒），
         *   而主人在浏览器里看的是**整集**（实测 SMTC dur=2751.2 秒）——
         *   **差 13 倍**！⇒ 按接口时长排的时间轴，和主人看到的画面完全对不上
         *   （他播到 10 分钟时，我们的索引才到 205 秒 ⇒ 全是错位的）。
         *
         *   ⇒ **浏览器实际时长优先**：浏览器才是主人正在看的那一条流。
         *   只有浏览器读不到时长时，才退回接口时长。 */
        const browserDuration = Number(S.playerClock?.duration) || Number(S.bridge?.duration) || smtcDuration || 0
        if ((isGenericLive || isCnStream) && browserDuration > 0) {
          const apiDuration = Number(src.durationSec) || 0
          if (!apiDuration || Math.abs(browserDuration - apiDuration) > Math.max(5, apiDuration * 0.05)) {
            log(`[movie] 片长以浏览器为准（接口 ${apiDuration}s -> 浏览器 ${browserDuration}s）`)
          }
          src = { ...src, durationSec: browserDuration, apiDurationSec: apiDuration }
        }
        job.stage = 'preview'; job.pct = 35

        /* 其它网站：先走官方公开接口拿真实播放地址（腾讯/爱奇艺/盗版直链），
         * 拿不到才退回浏览器帧源（需暂停），再拿不到就建“实时索引”。
         * 全程不碰主人的浏览器、不动他的播放器。 */
        if (isGenericLive || isCnStream) {
          /* 🔴 2026-11-22 真机实测（地址栏直链 = 盗版站形态）：
           *   Edge 内置播放器没有 UIA 控制栏 ⇒ 浏览器读不到时长 ⇒
           *   原来直接报错「还没读到播放器时长」⇒ 这条路完全走不通。
           *   ⇒ 先**自己探一次这条直链**（ffprobe）—— 直链自己就是媒体文件，
           *     探到的时长和抽帧用的是同一条流 ⇒ 时间轴天然一致。 */
          if (!(Number(view.durationSec) > 0)) {
            const probe = await resolvePlaybackStream(src).catch(() => null)
            if (probe?.ok && Number(probe.durationSec) > 0) {
              view.durationSec = probe.durationSec
              src = { ...src, durationSec: probe.durationSec }
              log(`[movie] 直链时长已探到：${Math.round(probe.durationSec)}s`)
            }
          }
          if (!(Number(view.durationSec) > 0)) {
            if (isCnStream) throw new Error('这个片子没读到时长，再点一次「建索引」试试')
            throw new Error('这个网页还没读到播放器时长：先让视频在前台播一下，再建索引')
          }
          const meta = {
            title: cleanWorkTitle(view.title || p.name || '', src.url || rawUrl),
            year: '', genre: [],
            durationSec: Number(view.durationSec) || 0,
            file: '', hasAudio: false, hasSubs: false,
            provider: isCnStream ? String(src.site) : 'generic',
            sourceUrl: String(src.url || rawUrl || ''),
            creator: String(view.creatorName || '').slice(0, 80),
            description: String(view.description || '').slice(0, 400),
          }
          job.stage = 'preview'; job.pct = 45
          let frameSheet = null
          let frameProvider = ''
          /* ① 官方接口拿流 → ffmpeg 抽全片粗图（不动浏览器，最通用）。
           *   ⚠️ 抽帧要按**真实流能覆盖的范围**来（腾讯的流只有 205 秒试看片段），
           *   否则会去 2751 秒处抽 ⇒ 抽不到 ⇒ 整片没有画面事实。
           *   ⇒ 先探一次真实流时长（probeStreamDuration），用它当抽帧上限。 */
          const stream = await resolvePlaybackStream(src)
          if (stream) {
            try {
              let streamDur = 0
              if (typeof media.probeStreamDuration === 'function' && stream.url) {
                try {
                  const pr = await media.probeStreamDuration(stream.url, {
                    headers: {
                      userAgent: String(stream.headers?.userAgent || ''),
                      referer: String(stream.headers?.referer || ''),
                    },
                    timeoutMs: 25_000,
                  })
                  if (pr?.ok) streamDur = Number(pr.durationSec) || 0
                } catch { }
              }
              /* 已知是试看片段（比浏览器时长短很多）⇒ 只按它抽，别去够整集。 */
              const apiDur = Number(src.apiDurationSec) || 0
              const looksFragment = apiDur > 0 && streamDur > 0
                && Math.abs(apiDur - streamDur) <= Math.max(3, apiDur * 0.05)
                && Number(meta.durationSec) > apiDur * 1.2
              const drawDur = streamDur > 0
                ? (looksFragment ? streamDur : Number(meta.durationSec) || streamDur)
                : (Number(meta.durationSec) || 0)
              frameSheet = await buildDirectFrameSheet(src, drawDur, 12, { stream })
              if (frameSheet?.ok) frameProvider = String(stream.site || 'direct')
            } catch { }
          }
          /* ② 拿不到流：UIA 屏幕连拍 / 浏览器帧源（只对通用网页有意义）。
           *   起点用当前播放位置：主人正在看中段时，别从片头截 90 秒。 */
          if (!frameSheet?.ok && isGenericLive) {
            try {
              const curSec = (() => {
                try {
                  const p = position()
                  const s = Number(p?.sec)
                  return Number.isFinite(s) ? Math.max(0, s) : 0
                } catch { return 0 }
              })()
              frameSheet = await buildGenericFrameSheet(src, meta.durationSec, 12, {
                /* 首建索引只截当前 18 秒；90 秒细扫留给 startSheetScan，
                 * 不然无 CDP 的站一开视频先被 20~60 秒的连拍拖住。 */
                startSec: curSec, windowSec: 18, everySec: 2,
              })
              if (frameSheet?.ok) frameProvider = String(frameSheet.provider || 'browser-frames')
            } catch { }
          }
          let samples = []
          if (frameSheet?.ok) {
            try { samples = await samplesFromFrameSheet(frameSheet, meta.durationSec, 'coarse') } catch { }
          }
          /* ⚠️ 索引的时长必须跟**真实流**一致：站点接口说的可能是正片长度，
           *   而我们拿到的流只是试看片段。时间轴按真实流排，弹幕才对得上画面。
           *
           * 🔴🔴 2026-11-22 真机实测（腾讯）：浏览器在播 **2751 秒**的整集，
           *   而官方接口只给 **205 秒**的试看片段。
           *   ⇒ 索引时长必须取**浏览器时长**（整集），否则主人在第 600 秒时，
           *     我们的时间轴还停在 205 秒 ⇒ 全错位。
           *   ⇒ 帧只覆盖真实流能覆盖的那一段（0~205 秒），
           *     **超出部分没有画面事实 ⇒ 那一段就安静**（绝不乱说）。 */
          const realStreamDur = Number(frameSheet?.durationSec) || 0
          if (realStreamDur > 0) {
            meta.claimedDurationSec = Number(frameSheet.claimedDurationSec) || meta.claimedDurationSec || 0
            meta.streamDurationSec = realStreamDur
            /* 只有「浏览器没给时长」时才用流时长（那已经是最好的了）。 */
            if (!(Number(meta.durationSec) > 0)) meta.durationSec = realStreamDur
            /* 抽帧覆盖到哪里要记下来 ⇒ 超出这段没有画面事实。 */
            meta.framesCoveredSec = realStreamDur
          }
          let index = null
          if (samples.length) {
            index = buildSnapshotIndex({
              meta, samples, cols: frameSheet.cols, rows: frameSheet.rows,
              provider: 'generic-frames', chapters: [], builtAt: now(),
            })
            index.mode = 'snapshot'
            index.meta.provider = 'generic-frames'
            index.meta.frameSource = String(frameSheet.provider || '')
            index.meta.streamProvider = frameProvider
            index.meta.framesVersion = 1
            index.meta.videoKey = String(frameSheet.videoKey || S.bridge?.videoKey || '').slice(0, 1200)
            index.meta.srcKey = String(frameSheet.srcKey || S.bridge?.srcKey || '').slice(0, 2000)
            index.meta.sourceUrl = String(src.url || rawUrl || '').slice(0, 400)
            index.meta.adRanges = frameSheet.streamMeta?.adRanges || []
            index.samples = samples
            index.preview = {
              ...(index.preview || {}),
              kind: String(frameSheet.provider || 'generic-frames'),
              cols: Number(frameSheet.cols) || 0,
              rows: Number(frameSheet.rows) || 0,
              count: samples.length,
              intervalSec: samples.length > 1 ? Math.round((meta.durationSec / (samples.length - 1)) * 1000) / 1000 : 0,
            }
          } else {
            index = buildSnapshotIndex({ meta, samples: [], provider: 'generic', chapters: [], builtAt: now() })
            index.mode = 'live'
            index.meta.provider = 'generic'
            index.meta.sourceUrl = String(src.url || rawUrl || '').slice(0, 400)
          }
          ensureActive()
          writeIndex(pid, index)
          writeJson(evidenceFile(pid), {
            at: now(), provider: index.meta.provider, source: src,
            raw: {
              samples: samples.length, mode: index.mode,
              frameSource: frameSheet?.provider || '', streamProvider: frameProvider,
            },
            commands: {
              progress: '浏览器视频元素探针 currentTime/duration',
              capture: frameProvider
                ? `官方播放地址（${frameProvider}）→ ffmpeg 直接抽帧，不碰浏览器`
                : (index.mode === 'snapshot' ? '浏览器 seek 截帧 / 直链 ffmpeg 抽帧' : '只截当前 <video> 矩形'),
            },
          })
          p.movie = {
            ...(p.movie || {}), file: '', source: src, sourceUrl: src.url || rawUrl,
            durationSec: Number(view.durationSec) || 0, indexedAt: now(), threshold: 0, mode: index.mode,
          }
          store.save(TYPE, p)
          try {
            learnSite({
              url: src.url || rawUrl, adapter: adapterForUrl(src.url || rawUrl),
              title: meta.title,
              titleSuffix: titleSuffixFrom(liveMeta.pageTitle, liveMeta.ogTitle),
              durationSec: meta.durationSec, ok: true, at: now(),
            })
          } catch { }
          S.costs.index++
          job.stage = 'done'; job.pct = 100
          setTimeout(() => { try { warmPerformance() } catch { } }, 200)
          return
        }

        let sheet = null
        let realFrames = false
        if (src.site === 'bilibili') {
          /* 🔴🔴 2026-11-22 真机实测：**索引必须和标注用同一套时间格子**。
           *   以前索引用官方 videoshot（5.84 秒一格）、标注用真实帧（2 秒一格）
           *   ⇒ 两套格子对不上 ⇒ 弹幕会在错误的时刻说画面里的话
           *   （实测：t=6 秒画面是船，弹幕在说「乌云压着公路」）。
           *   ⇒ 索引也用真实播放流抽帧；拿不到才退回官方雪碧图。 */
          const trueSheet = await buildBilibiliFrameSheet(src || {}, Number(src.durationSec) || Number(view.durationSec) || 0, 240)
          if (trueSheet?.ok) { sheet = trueSheet; realFrames = true }
          else sheet = await source.getBilibiliSheet({ ...src, cid: src.cid })
          if (!sheet?.ok) sheet = null
        } else if (src.site === 'youtube') {
          if (view.storyboard) sheet = view.storyboard
          /* 2026-11-23：YouTube 没有 storyboard 时，先用 UIA 现场连拍；
           * 不因为“官方没给预览图”就整片没有索引、没有弹幕。 */
          if (!sheet || sheet.ok === false || !Array.isArray(sheet.images) || !sheet.images.length) {
            const curSec = (() => {
              try {
                const p = position()
                const s = Number(p?.sec)
                return Number.isFinite(s) ? Math.max(0, s) : 0
              } catch { return 0 }
            })()
            const live = await buildLiveWindowSheet(src || {}, Number(src.durationSec) || Number(view.durationSec) || 0, {
              startSec: curSec, windowSec: 18, everySec: 2,
            })
            if (live?.ok) sheet = live
          }
        }

        let samples = []
        let previewInfo = null
        if (sheet && sheet.ok !== false && Array.isArray(sheet.images) && sheet.images.length) {
          job.stage = 'luma'; job.pct = 60
          try {
            const perImage = Math.max(1, num(sheet.cols, 10)) * Math.max(1, num(sheet.rows, 10))
            const times = Array.isArray(sheet.times) ? sheet.times : []
            const arr = []
            for (let si = 0; si < sheet.images.length; si++) {
              const item = sheet.images[si] || {}
              const bytes = item.bytes || (item.url ? await source.fetchBytes(item.url) : null)
              ensureActive()
              if (!bytes) continue
              const lum = await media.decodeSpriteLuma(bytes, { cols: sheet.cols, rows: sheet.rows })
              if (!lum.ok) continue
              const slice = times.slice(si * perImage, (si + 1) * perImage)
              const take = Math.min(slice.length, lum.samples.length)
              for (let j = 0; j < take; j++) {
                arr.push({
                  t: slice[j],
                  luma: lum.samples[j]?.luma ?? 0,
                  dark: lum.samples[j]?.dark ? 1 : 0,
                  flat: lum.samples[j]?.flat ? 1 : 0,
                })
              }
            }
            /* B站雪碧图有时尾部是纯色/全黑填充：成片空白（≥8% 且至少 3 格）就裁掉。
             * 纯黑填充不一定被标成 flat（JPEG 噪声），所以 luma<15 也算占位。 */
            let lastReal = arr.length - 1
            const isTailBlank = (x) => x.flat || (Number(x.luma) < 15 && x.dark)
            while (lastReal >= 0 && isTailBlank(arr[lastReal])) lastReal--
            const blankRun = arr.length - lastReal - 1
            samples = blankRun >= Math.max(3, Math.ceil(arr.length * 0.08)) ? arr.slice(0, lastReal + 1) : arr
            /* 官方雪碧图的有效帧只排在网格前部 ⇒ 按有效帧数重排到全片。
             * 真实帧没有这个问题（每个格子都是真画面），重排反而会错位 ⇒ 不重排。 */
            if (!realFrames) {
              samples = rebaseSampleTimes(samples, Number(src.durationSec) || Number(view.durationSec) || 0)
            }
          } catch (e) { log('预览图解码失败（不阻断建索引）：' + String(e?.message || e)) }
          const durForPreview = Number(src.durationSec) || Number(view.durationSec) || 0
          previewInfo = {
            kind: realFrames ? 'bilibili-frames' : src.site, cols: sheet.cols, rows: sheet.rows,
            count: samples.length || sheet.count,
            sourceCount: sheet.count,
            intervalSec: samples.length > 1 && durForPreview > 0
              ? Math.round((durForPreview / (samples.length - 1)) * 1000) / 1000
              : 0,
          }
        }

        if (!samples.length) throw new Error('这个片源没有预览图，暂时只能实时陪看（没法提前知道）')
        ensureActive()
        job.stage = 'index'; job.pct = 85
        const meta = {
          title: cleanWorkTitle(view.title || p.name || '', src.url || rawUrl),
          year: p.name ? '' : '',
          genre: [],
          durationSec: src.durationSec || view.durationSec || 0,
          file: '',
          hasAudio: false,
          hasSubs: false,
          provider: src.site,
          sourceUrl: src.url || rawUrl,
          creator: String(view.creatorName || src.creatorName || '').slice(0, 80),
          description: String(view.description || src.description || '').slice(0, 400),
        }
        const index = samples.length
          ? buildSnapshotIndex({ meta, samples, cols: sheet?.cols, rows: sheet?.rows, provider: src.site, chapters: [], builtAt: now() })
          : buildSnapshotIndex({ meta, samples: [], provider: src.site, builtAt: now() })
        index.meta.provider = src.site
        index.meta.sourceUrl = String(src.url || rawUrl || '').slice(0, 400)
        /* 真实帧：索引和标注同一套格子 ⇒ 弹幕和画面严丝合缝。 */
        if (realFrames) {
          index.meta.frameSource = 'bilibili-frames'
          index.meta.framesVersion = 1
          index.samples = samples
        }
        if (previewInfo) index.preview = { ...(index.preview || {}), ...previewInfo }
        /* 🔴🔴🔴 2026-11-22 B站：取**真实弹幕**当画面线索 ——
         *   弹幕带精确时间戳，等于「这一刻观众看到了什么」，覆盖 100%、免费、
         *   一次 HTTP 就拿到 ⇒ 比视觉模型逐帧标注可靠得多（后者覆盖率实测只有 39%）。
         *   ⚠️ 只当线索喂给表演层，提示词明确禁止照抄别人的原话。 */
        if (src.site === 'bilibili') {
          try {
            if (typeof source.getBilibiliDanmaku === 'function') {
              const dm = await source.getBilibiliDanmaku({ ...src, cid: src.cid || view.cid })
              if (dm?.ok && Array.isArray(dm.items) && dm.items.length) {
                index.audience = dm.items
                index.meta.audienceCount = dm.items.length
                index.meta.audienceSource = 'bilibili-real-danmaku'
                log('[movie] B站真实弹幕：' + dm.items.length + ' 条（当画面线索）')
              } else if (dm?.error) {
                index.meta.audienceError = String(dm.error).slice(0, 120)
              }
            }
          } catch { }
        }
        ensureActive()
        writeIndex(pid, index)
        writeJson(evidenceFile(pid), {
          at: now(), provider: src.site, source: src,
          preview: previewInfo,
          raw: { samples: samples.length, sheetCount: sheet?.images?.length || 0 },
          commands: {
            view: src.site === 'bilibili' ? 'GET https://api.bilibili.com/x/web-interface/view?bvid=<bvid>' : 'GET https://www.youtube.com/watch?v=<id>（页面内 playerResponse）',
            sheet: src.site === 'bilibili' ? 'GET https://api.bilibili.com/x/player/videoshot?bvid=<bvid>&cid=<cid>' : 'YouTube storyboard（尽力解析）',
            luma: 'ffmpeg -f image2pipe -i pipe:0 -vf scale=<cols>:<rows>:flags=area,format=gray -f rawvideo pipe:1',
          },
        })
        p.movie = {
          ...(p.movie || {}), file: '', source: src, sourceUrl: src.url || rawUrl,
          storyboard: view.storyboard || null,
          durationSec: src.durationSec || view.durationSec || 0, indexedAt: now(), threshold: 0, mode: 'snapshot',
        }
        store.save(TYPE, p)
        S.costs.index++
        job.stage = 'done'; job.pct = 100
        setTimeout(() => { try { warmPerformance() } catch { } }, 200)
      } catch (e) {
        job.error = String(e?.message || e)
        job.stage = 'failed'
        S.lastJobError = job.error
      } finally {
        setTimeout(() => { if (S.job === job) S.job = null }, 1500)
      }
    })()
    return { ok: true, started: true, job: { id: job.id, file: job.file, mode: job.mode, stage: job.stage } }
  }

  const cancelIndex = () => {
    if (!S.job) return { ok: false, error: '没有在建索引' }
    S.job.cancelled = true
    S.job.error = '已取消'
    S.job.stage = 'cancelled'
    S.job = null
    return { ok: true }
  }

  /* ── 模型标注关键帧（限量、可关） ── */
  const labelIndex = async (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    const idx = indexOf(pid)
    if (!idx) return { ok: false, error: '还没有索引' }
    const limit = clamp(opt.limit ?? settings.labelLimit, 0, 200)
    if (!limit) return { ok: true, labels: [], skipped: '模型标注已关' }
    const p = store.get(TYPE, pid)
    const file = String(p?.movie?.file || idx.meta?.file || '')
    if (!file) return { ok: false, error: '没有影片文件' }
    const targets = pickSegmentsToLabel(idx, limit)
    const frames = []
    for (const s of targets) {
      const f = await media.extractFrame(file, s.t0 + Math.min(1, s.len / 2), { width: 320 })
      if (f.ok) frames.push({ i: s.i, bytes: f.bytes })
      if (frames.length >= limit) break
    }
    const r = await runLabelFrames({
      frames,
      limit,
      getLlm: deps.getLlm,
      getAttachments: deps.getAttachments,
      routeOf: deps.routeOf,
    })
    if (!r.ok) return r
    applyLabels(idx, r.labels)
    idx.meta = { ...(idx.meta || {}), cellsVersion: 2 }
    writeIndex(pid, idx)
    S.costs.label += r.count || 0
    return { ok: true, count: r.count || 0, error: r.error || '' }
  }

  /** B站真实播放帧拼图（P1 抽帧预处理）：从 playurl 低清流按 2 秒抽样，
   *  不落盘、不下载正片；拿不到流就返回失败，让上层回退 videoshot。 */
  const buildBilibiliFrameSheet = async (src = {}, durationSec = 0, limit = 12) => {
    let stream = null
    try {
      if (typeof source.getBilibiliPlayurl === 'function') stream = await source.getBilibiliPlayurl(src)
    } catch { }
    if (!stream?.ok) return { ok: false, error: stream?.error || 'B站视频流不可用' }
    const duration = Number(durationSec) || Number(stream.durationSec) || 0
    if (!(duration > 0)) return { ok: false, error: '不知道片长，没法抽帧' }
    const cols = Math.max(5, Math.min(8, Number(settings.sheetCols) || 5))
    const rows = Math.max(5, Math.min(8, Number(settings.sheetRows) || 5))
    const ratio = Number(stream.width) > 0 && Number(stream.height) > 0
      ? Number(stream.height) / Number(stream.width) : 9 / 16
    const tileW = 320
    const tileH = Math.max(90, Math.round(tileW * ratio))
    /* 短片 0.5 秒一格、10 分钟内 1 秒、长片 2 秒；保证全片都有帧，不再只标前 10 分钟。 */
    const everySec = duration <= 60 ? 0.5 : (duration <= 600 ? 1 : 2)
    const needSheets = Math.ceil(duration / Math.max(1, cols * rows * everySec)) + 1
    const maxSheets = Math.max(1, Math.min(240, Math.max(Number(limit) || 12, needSheets)))
    /* 一条 ffmpeg 顺序解码整条流，tile 一次产出多张拼图；不用对 DASH 做无法生效的输入 seek。 */
    const gen = await media.contactSheets(stream.url, {
      cols, rows, everySec, maxSheets,
      tileWidth: tileW, durationSec: duration, headers: stream.headers, timeoutMs: 300_000,
    })
    if (!gen.ok) return { ok: false, error: gen.error || '真实帧拼图失败' }
    const images = gen.sheets.map((s) => ({ bytes: s.bytes, mediaType: 'image/png', width: cols * tileW, height: rows * tileH }))
    const times = gen.sheets.flatMap((s) => s.times || [])
    return {
      ok: true,
      provider: 'bilibili-frames',
      cols, rows,
      images, times: times.map((t) => Math.min(duration, Math.max(0, Number(t) || 0))),
      count: times.length, everySec,
      stream: { width: stream.width, height: stream.height, codecs: stream.codecs },
    }
  }

  /** 通用取流：按站点走官方公开接口拿真实播放地址（不需要浏览器开口、不碰播放器）。
   *  · 腾讯：h5vv getinfo ⇒ mp4 直链
   *  · 爱奇艺：页面（手机 UA）读 tvid/vid ⇒ cache.m.iqiyi.com 的 m3u8
   *  · 地址栏本身就是媒体文件（盗版站/直链页）⇒ 直接用那条地址
   *  拿不到就返回 null，让上层退回浏览器帧源或实时兜底。 */
  const resolvePlaybackStream = async (src = {}) => {
    const site = String(src.site || '')
    try {
      if (site === 'tencent' && typeof source.getTencentPlayurl === 'function') {
        const r = await source.getTencentPlayurl({ vid: src.vid, cid: src.cid, url: src.url })
        if (r?.ok) return { ...r, site: 'tencent' }
        S.lastStreamError = r?.error || '腾讯没给播放地址'
      } else if (site === 'iqiyi' && typeof source.getIqiyiPlayurl === 'function') {
        const r = await source.getIqiyiPlayurl({ url: src.url })
        if (r?.ok) return { ...r, site: 'iqiyi' }
        S.lastStreamError = r?.error || '爱奇艺没给播放地址'
      }
    } catch (e) {
      S.lastStreamError = '取播放流失败：' + String(e?.message || e).slice(0, 120)
    }
    /* 地址栏那条地址本身就是媒体文件（盗版站常见）⇒ 直接抽帧。 */
    const bar = String(S.browserUrl?.url || '')
    if (/^https?:\/\//i.test(bar) && /\.(mp4|m3u8|ts|flv|mkv|webm|mov|m4v)(\?|#|$)/i.test(bar)) {
      /* 🔴🔴 2026-11-22 真机实测（地址栏直链）：Edge 内置播放器**没有 UIA 控制栏**
       *   （playerClock 是空的），而 SMTC 可能指向另一个标签的视频
       *   ⇒ 浏览器这边拿不到时长 ⇒ 「还没读到播放器时长」⇒ 索引建不了。
       *   ⇒ 但**直链自己就是媒体文件** ⇒ ffprobe 一探就知道多长（而且和抽帧用的是同一条流）。
       *   ⇒ 这样「盗版站（地址栏就是媒体地址）」这条路的时长/时间轴都是准的。 */
      let dur = 0
      if (typeof media.probeStreamDuration === 'function') {
        try {
          const pr = await media.probeStreamDuration(bar, {
            headers: { userAgent: DIRECT_UA, referer: String(src.url || bar) },
            timeoutMs: 25_000,
          })
          if (pr?.ok) dur = Number(pr.durationSec) || 0
        } catch { }
      }
      return {
        ok: true, url: bar, site: 'direct',
        headers: { userAgent: DIRECT_UA, referer: String(src.url || bar) },
        width: 0, height: 0, durationSec: dur,
      }
    }
    return null
  }

  /**
   * 用「浏览器此刻的画面」在官方流拼图里找最像的那一格 ⇒ 得出时间轴偏移。
   *
   * ## 为什么
   *   腾讯/爱奇艺的官方流里有**广告段**，浏览器那边广告播不播、播哪段都可能不同
   *   ⇒ 同一部片子，官方流和浏览器实际播的**时间轴会差好几秒到几十秒**
   *   ⇒ 抽出来的帧挂到官方流的时间码上，主人看到的画面就是错位的。
   *
   * ## 怎么做
   *   ① 截浏览器此刻那一帧（探针）；
   *   ② 在**覆盖当前时间的那张拼图**里逐格比颜色分布（16×9 灰度网格 + 余弦相似度）；
   *   ③ 最像的那一格的时间码 - 浏览器当前时间 = 偏移量。
   *
   * @returns {Promise<{offsetSec:number, score:number}|null>}
   */
  const calibrateStreamOffset = async (sheet, cellTimes, idx) => {
    const cols = Math.max(1, Number(sheet?.cols) || 5)
    const rows = Math.max(1, Number(sheet?.rows) || 5)
    const every = Math.max(1, Number(sheet?.everySec) || 2)
    const perImage = cols * rows
    const span = perImage * every
    /* ⚠️🔴 2026-11-22 真机实测（腾讯）：**UIA 读不到播放器的控制栏**（WASM 播放器）
     *   ⇒ `playerClock.sec` 是空的 ⇒ 原来只认它 ⇒ 校准永远不触发。
     *   ⇒ 播放位置改用 `position()`（它会退到 Windows 媒体会话，实测能拿到秒数），
     *     而**画面矩形**用 UIA 的（`main-player-container` 是能读到的）—— 两边各取所长。 */
    let browserSec = Number.NaN
    try {
      const p = position()
      const s = Number(p?.sec)
      if (Number.isFinite(s) && s >= 0) browserSec = s
    } catch { }
    if (!Number.isFinite(browserSec)) browserSec = Number(S.playerClock?.sec)
    if (!Number.isFinite(browserSec) || browserSec < 0) {
      S.lastOffsetReason = 'no-browser-position'
      return null
    }
    /* ⚠️ 刚打开视频时进度还是 0（画面还在加载/黑屏）⇒ 那时候校准必然错
     *   （实测：浏览器在 0 秒时，校准器把 30 秒那格认成了"此刻"）。
     *   ⇒ 只在**明显已经在播**的时候校准。 */
    if (browserSec < 15) {
      S.lastOffsetReason = 'too-early-to-calibrate'
      return null
    }
    const images = Array.isArray(sheet?.images) ? sheet.images : []
    if (!images.length) {
      S.lastOffsetReason = 'no-sheet-images'
      return null
    }
    const k = Math.min(images.length - 1, Math.max(0, Math.floor(browserSec / span)))
    const img = images[k]
    if (!img?.bytes?.length) {
      S.lastOffsetReason = 'no-sheet-image-at-k'
      return null
    }
    /* 探针：截浏览器此刻那一帧（只截，不打断主人）。 */
    const cap = await captureCurrentVideo({ count: 1, intervalMs: 0, playing: false })
    const probe = cap?.frames?.[0]?.bytes
    if (!probe?.length) {
      S.lastOffsetReason = 'no-probe-frame:' + String(cap?.code || cap?.error || '').slice(0, 60)
      return null
    }
    const m = await matchFrameInSheet({
      sheetBytes: img.bytes,
      probeBytes: probe,
      cols, rows,
      cellWidth: Math.max(8, Math.round(Number(img.width) || 320)),
      cellHeight: Math.max(8, Math.round(Number(img.height) || 180)),
    })
    if (!m?.ok || m.index < 0) {
      S.lastOffsetReason = 'match-failed:' + String(m?.error || '').slice(0, 60)
      return null
    }
    /* 🔴🔴 2026-11-22 实测：光看最高分**不够** ——
     *   暗画面/广告之间会互认（实测：最高分 0.85、第二名 0.85，差 0.00）。
     *   真正的判据是**第一名比第二名好多少**（margin）：
     *   画面确实独一档时 margin 会明显大于 0；分不出就别乱改时间轴。
     *   ⇒ 宁可"偏移已知"，也不把时间码改错（那比偏移更糟）。 */
    const margin = Number(m.margin ?? 0)
    if (margin < 0.02) {
      S.lastOffsetReason = 'ambiguous-match:margin=' + margin
      return null
    }
    /* 相似度太低 ⇒ 大概率不是同一段画面（黑屏/广告/纯色）⇒ 别乱校准。
     * ⚠️ 分数 = 1 - 平均绝对差/255（实测同一条流的两帧约 0.85+）。 */
    if (Number(m.score) < 0.82) {
      S.lastOffsetReason = 'score-too-low:' + m.score
      return null
    }
    const cellTime = Number((cellTimes || [])[k * perImage + m.index])
    if (!Number.isFinite(cellTime)) {
      S.lastOffsetReason = 'no-cell-time'
      return null
    }
    const offset = Math.round((cellTime - browserSec) * 1000) / 1000
    /* 两条流是同一��内容，偏移只可能来自**广告段**（实测 105~136 秒那 31 秒）。
     *   ⇒ 偏移超过 2 分钟 ⇒ 一定是认错格子了 ⇒ 不采信。 */
    if (Math.abs(offset) > 120) {
      S.lastOffsetReason = 'offset-too-big:' + offset
      return null
    }
    /* 匹配到的格子若落在**已知广告段**里 ⇒ 那是广告不是正片 ⇒ 不采信。 */
    const ads = Array.isArray(idx?.meta?.adRanges) ? idx.meta.adRanges : []
    if (ads.some((a) => cellTime >= Number(a?.startSec) - 2 && cellTime <= Number(a?.endSec) + 2)) {
      S.lastOffsetReason = 'matched-into-ad-range:' + cellTime
      return null
    }
    S.lastOffsetReason = ''
    return { offsetSec: offset, score: Number(m.score), margin }
  }

  /** 通用直链：当前 <video> 的 currentSrc 是 http(s) 时，ffmpeg 一次抽全片粗图。
   *  不暂停、不下载正片；失败就交给浏览器 seek 或实时兜底。
   *  opt.stream：已经拿到的播放流（腾讯/爱奇艺/B站/盗版直链），优先用它。 */
  const buildDirectFrameSheet = async (src = {}, durationSec = 0, limit = 12, opt = {}) => {
    let stream = opt.stream || null
    let snap = S.bridge && S.bridge.ok && S.bridge.srcKey ? S.bridge : null
    if (!stream) {
      if (!snap) {
        try {
          const p = await browserBridge.probe({ site: src.site })
          if (p?.ok) { snap = { ...p, at: now() }; S.bridge = snap }
        } catch { }
      }
      const url = String(snap?.srcKey || snap?.videoKey || '')
      if (!/^https?:\/\//i.test(url)) return { ok: false, code: 'no-direct-url', error: '当前视频不是可直链的 http(s) 地址' }
      stream = {
        ok: true, url,
        headers: { userAgent: DIRECT_UA, referer: String(src.url || snap?.url || '') },
        width: Number(snap?.videoWidth) || 0,
        height: Number(snap?.videoHeight) || 0,
        durationSec: Number(snap?.duration) || 0,
        videoKey: String(snap?.videoKey || ''),
        srcKey: String(snap?.srcKey || ''),
      }
    }
    const url = String(stream?.url || '')
    if (!/^https?:\/\//i.test(url)) return { ok: false, code: 'no-direct-url', error: '没有可直链的 http(s) 地址' }
    const headers = {
      userAgent: String(stream?.headers?.userAgent || DIRECT_UA),
      referer: String(stream?.headers?.referer || src.url || ''),
    }
    /* ⚠️ 站点接口说的片长常常是「正片长度」，但给我们的流只是试看片段。
     *   时间码必须按**真实流**排 —— 否则弹幕说的时间和画面根本对不上。 */
    let duration = Number(durationSec) || Number(stream?.durationSec) || 0
    let realDurationSec = 0
    if (typeof media.probeStreamDuration === 'function') {
      try {
        const probe = await media.probeStreamDuration(url, { headers, timeoutMs: 30_000 })
        if (probe?.ok) realDurationSec = Number(probe.durationSec) || 0
      } catch { }
    }
    if (realDurationSec > 0) duration = realDurationSec
    if (!(duration > 0)) return { ok: false, code: 'no-duration', error: '不知道片长，没法抽帧' }
    const cols = 5, rows = 5, tileW = 320
    const ratio = Number(stream?.height) > 0 && Number(stream?.width) > 0
      ? Number(stream.height) / Number(stream.width) : 9 / 16
    const tileH = Math.max(90, Math.round(tileW * ratio))
    const plan = media.contactSheetPlan(duration, {
      cols, rows, everySec: 2, maxSheets: Math.max(1, Math.min(40, Number(limit) || 12)),
    })
    if (!plan.ok || !plan.sheets.length) return { ok: false, code: 'no-plan', error: '这部片没有可采样的时长' }
    /* 一次顺序解码出整片粗图（最快）：实测腾讯 mp4 2751 秒 3.4 秒、爱奇艺 m3u8 5727 秒 16.8 秒。
     * ⚠️ 逐张 seek 对 m3u8 反而慢（每次都要从头拉片），所以顺序解码优先。 */
    const gen = await media.contactSheets(url, {
      cols, rows, everySec: plan.everySec, maxSheets: plan.maxSheets,
      tileWidth: tileW, durationSec: duration, headers, timeoutMs: 300_000,
    })
    if (gen.ok) {
      return {
        ok: true, provider: 'direct-frames', cols, rows,
        images: gen.sheets.map((s) => ({ bytes: s.bytes, mediaType: 'image/png', width: tileW, height: tileH })),
        times: gen.sheets.flatMap((s) => s.times || []),
        count: gen.sheets.reduce((n, s) => n + (s.times?.length || 0), 0),
        everySec: plan.everySec,
        source: { kind: 'direct', url },
        videoKey: String(stream?.videoKey || snap?.videoKey || ''), srcKey: String(stream?.srcKey || snap?.srcKey || ''),
        durationSec: duration,
        claimedDurationSec: Number(durationSec) || Number(stream?.durationSec) || 0,
        streamMeta: { width: Number(stream?.width) || 0, height: Number(stream?.height) || 0, adRanges: stream?.adRanges || [] },
      }
    }
    /* 顺序解码也不行：退回逐张 seek（mp4 常走这条）。 */
    const seekImages = []
    const seekTimes = []
    for (const sd of plan.sheets) {
      const one = await media.contactSheet(url, {
        cols, rows, everySec: plan.everySec, count: sd.count, startSec: sd.startSec,
        tileWidth: tileW, headers, timeoutMs: 60_000,
      })
      if (!one.ok) break
      seekImages.push({ bytes: one.bytes, mediaType: 'image/png', width: tileW, height: tileH })
      for (const t of one.times || []) if (t <= duration) seekTimes.push(t)
    }
    if (!seekImages.length) return { ok: false, code: 'direct-sheet', error: gen.error || '直链抽帧失败' }
    return {
      ok: true, provider: 'direct-frames', cols, rows,
      images: seekImages, times: seekTimes, count: seekTimes.length, everySec: plan.everySec,
      source: { kind: 'direct', url },
      videoKey: String(stream?.videoKey || snap?.videoKey || ''), srcKey: String(stream?.srcKey || snap?.srcKey || ''),
      durationSec: duration,
      claimedDurationSec: Number(durationSec) || Number(stream?.durationSec) || 0,
      streamMeta: { width: Number(stream?.width) || 0, height: Number(stream?.height) || 0, adRanges: stream?.adRanges || [] },
    }
  }

  /** 通用直链的当前窗口细图：contactSheet 用输入 seek，只解当前 90 秒。 */
  const buildDirectWindowSheet = async (src = {}, durationSec = 0, opt = {}) => {
    let stream = opt.stream || null
    let snap = S.bridge && S.bridge.ok && S.bridge.srcKey ? S.bridge : null
    if (!stream) {
      if (!snap) {
        try {
          const p = await browserBridge.probe({ site: src.site })
          if (p?.ok) { snap = { ...p, at: now() }; S.bridge = snap }
        } catch { }
      }
      const raw = String(snap?.srcKey || snap?.videoKey || '')
      if (!/^https?:\/\//i.test(raw)) return { ok: false, code: 'no-direct-url', error: '当前视频不是可直链的 http(s) 地址' }
      stream = {
        ok: true, url: raw,
        headers: { userAgent: DIRECT_UA, referer: String(src.url || snap?.url || '') },
        width: Number(snap?.videoWidth) || 0, height: Number(snap?.videoHeight) || 0,
        durationSec: Number(snap?.duration) || 0,
      }
    }
    const url = String(stream?.url || '')
    if (!/^https?:\/\//i.test(url)) return { ok: false, code: 'no-direct-url', error: '当前视频不是可直链的 http(s) 地址' }
    const headers = {
      userAgent: String(stream?.headers?.userAgent || DIRECT_UA),
      referer: String(stream?.headers?.referer || src.url || snap?.url || ''),
    }
    /* 同样按**真实流**时长算（试看片段 ≠ 正片长度）。 */
    let duration = Number(durationSec) || Number(stream?.durationSec) || 0
    if (typeof media.probeStreamDuration === 'function') {
      try {
        const probe = await media.probeStreamDuration(url, { headers, timeoutMs: 30_000 })
        if (probe?.ok && Number(probe.durationSec) > 0) duration = Number(probe.durationSec)
      } catch { }
    }
    if (!(duration > 0)) return { ok: false, code: 'no-duration', error: '不知道片长，没法抽帧' }
    const start = Math.max(0, Math.min(duration - 1, Number(opt.startSec ?? snap?.currentTime) || 0))
    const every = Math.max(2, Math.min(6, Number(opt.everySec) || 3))
    const cols = 5, rows = 3, perSheet = cols * rows
    const count = Math.min(perSheet * 2, Math.max(1, Math.ceil(Math.max(60, Number(opt.windowSec) || 90) / every) + 1))
    const tileW = 320
    const ratio = Number(stream?.height) > 0 && Number(stream?.width) > 0
      ? Number(stream.height) / Number(stream.width) : 9 / 16
    const tileH = Math.max(90, Math.round(tileW * ratio))
    const images = []
    const times = []
    for (let base = 0; base < count; base += perSheet) {
      const n = Math.min(perSheet, count - base)
      const at = start + base * every
      if (at >= duration) break
      const gen = await media.contactSheet(url, {
        cols, rows, everySec: every, count: n, startSec: at, tileWidth: tileW,
        headers, timeoutMs: 60_000,
      })
      if (!gen.ok) return { ok: false, code: 'direct-window', error: gen.error || '直链窗口抽帧失败' }
      images.push({ bytes: gen.bytes, mediaType: 'image/png', width: tileW, height: tileH })
      for (const t of gen.times || []) if (t <= duration) times.push(t)
    }
    if (!images.length) return { ok: false, code: 'direct-window', error: '直链窗口没有抽到帧' }
    return {
      ok: true, provider: 'direct-frames', cols, rows, images, times, count: times.length, everySec: every,
      source: { kind: 'direct', url },
      videoKey: String(stream?.videoKey || snap?.videoKey || ''), srcKey: String(stream?.srcKey || snap?.srcKey || ''),
      durationSec: duration,
      claimedDurationSec: Number(durationSec) || Number(stream?.durationSec) || 0,
      streamMeta: { width: Number(stream?.width) || 0, height: Number(stream?.height) || 0, adRanges: stream?.adRanges || [] },
    }
  }

  /** 浏览器原生帧：暂停 → seek → 截视频矩形 → 拼图。
   *  scope='coarse'：全片铺开（默认 24 帧）⇒ 知道整片大概有什么；
   *  scope='window'：当前窗口 90 秒、3 秒一帧 ⇒ 发弹幕真正依据的细图。 */
  const buildBrowserFrameSheet = async (src = {}, durationSec = 0, opt = {}) => {
    let snap = S.bridge && S.bridge.ok ? S.bridge : null
    if (!snap || now() - Number(snap.at || 0) > 4000) {
      try {
        const p = await browserBridge.probe({ site: src.site })
        if (p?.ok) { snap = { ...p, at: now() }; S.bridge = snap }
      } catch { }
    }
    if (!snap?.ok || snap.hasVideo === false) return { ok: false, code: 'no-video', error: '浏览器没有读到视频元素' }
    if (typeof browserBridge.scanFrames !== 'function') return { ok: false, code: 'no-scan', error: '浏览器桥没有预扫能力' }
    if (snap.paused !== true && opt.allowPlaying !== true) return { ok: false, code: 'need-pause', error: '视频正在播放，先暂停再预扫' }
    if (snap.isLive) return { ok: false, code: 'live-stream', error: '直播流不能预扫' }
    if (snap.mediaKeys) return { ok: false, code: 'drm', error: '这个视频有 DRM，不能预扫' }
    if (!(Number(durationSec) > 0)) return { ok: false, code: 'no-duration', error: '不知道片长，没法预扫' }
    const scope = opt.scope === 'window' ? 'window' : 'coarse'
    const cols = 5, rows = 3, perSheet = cols * rows
    const times = []
    let every = 0
    if (scope === 'window') {
      const start = Math.max(0, Math.min(Number(durationSec) - 1, Number(opt.startSec ?? snap.currentTime) || 0))
      every = Math.max(2, Math.min(6, Number(opt.everySec) || 3))
      const count = Math.min(perSheet * 2, Math.max(1, Math.ceil(Math.max(60, Number(opt.windowSec) || 90) / every) + 1))
      for (let i = 0; i < count; i++) {
        const t = start + i * every
        if (t >= durationSec) break
        times.push(Math.round(t * 1000) / 1000)
      }
    } else {
      /* 全片粗图：帧数固定，间隔按片长摊开（片越长间隔越大，不烧钱）。 */
      const maxFrames = Math.max(6, Math.min(60, Number(opt.coarseFrames) || 24))
      const n = Math.min(maxFrames, Math.max(3, Math.floor(Number(durationSec) / 4) + 1))
      const stride = n > 1 ? Number(durationSec) / (n - 1) : 0
      every = Math.round(stride * 100) / 100
      for (let i = 0; i < n; i++) {
        const t = Math.min(Number(durationSec), i * stride)
        times.push(Math.round(t * 1000) / 1000)
      }
    }
    if (!times.length) return { ok: false, code: 'no-duration', error: '算不出要抽的时间点' }
    const scan = await browserBridge.scanFrames({
      times, site: src.site, expectVideoKey: snap.videoKey,
      quality: 78, seekTimeoutMs: 2600, shotTimeoutMs: 8000,
      signal: opt.signal,
    })
    if (!scan?.ok) return { ok: false, code: scan?.code || 'browser-scan', error: scan?.error || '浏览器预扫失败' }
    const tile = await media.tileImages(scan.frames.map((f) => ({
      bytes: f.bytes, time: f.snapshot?.currentTime, snapshot: f.snapshot,
    })), { cols, rows, maxSheets: 4, tileWidth: 320, tileHeight: Math.max(90, Math.round(320 * 9 / 16)), timeoutMs: 30_000 })
    if (!tile.ok) return { ok: false, code: 'browser-tile', error: tile.error || '浏览器帧拼图失败' }
    /* 黑屏/纯色帧不能当画面事实：整张拼图 ≥90% 黑/纯色就判失败，交给实时层。 */
    let dark = 0, flat = 0, total = 0
    for (const sh of tile.sheets) {
      const lum = await media.decodeSpriteLuma(sh.bytes, { cols, rows })
      if (!lum?.ok) continue
      for (const s of lum.samples || []) {
        total++
        if (s.dark) dark++
        if (s.flat) flat++
      }
    }
    if (total && (dark / total >= 0.9 || flat / total >= 0.9)) {
      return { ok: false, code: 'blank-frames', error: '浏览器截到的主要是黑屏/纯色（可能是 DRM 或 GPU 遮挡）' }
    }
    return {
      ok: true, provider: 'browser-frames', cols, rows,
      images: tile.sheets.map((sh) => ({ bytes: sh.bytes, mediaType: 'image/png', width: 320, height: Math.max(90, Math.round(320 * 9 / 16)) })),
      times: tile.sheets.flatMap((sh) => sh.times || []),
      count: tile.sheets.reduce((n, sh) => n + (sh.times?.length || 0), 0),
      everySec: every, source: { kind: 'browser', url: String(src.url || '') },
      videoKey: String(snap?.videoKey || ''), srcKey: String(snap?.srcKey || ''),
      proof: scan.proof,
    }
  }

  /** 通用帧源选择：直链优先（不暂停），其次 UIA 屏幕连拍（不依赖 CDP），
   *  最后才走浏览器 seek（需要 CDP + 暂停）。 */
  const buildGenericFrameSheet = async (src = {}, durationSec = 0, limit = 2, opt = {}) => {
    if (opt.window) {
      const win = await buildDirectWindowSheet(src, durationSec, opt)
      if (win.ok) return win
      const liveWin = await buildLiveWindowSheet(src, durationSec, opt)
      if (liveWin.ok) return liveWin
      return buildBrowserFrameSheet(src, durationSec, { ...opt, scope: 'window' })
    }
    const direct = await buildDirectFrameSheet(src, durationSec, limit, opt)
    if (direct.ok) return direct
    /* ⭐ 2026-11-23：没有 CDP 的腾讯/爱奇艺/普通网页，官方直链又拿不到时，
     *   先用 UIA 视频矩形截当前 90 秒；比“浏览器 seek 预扫”少一个 CDP 依赖。 */
    const live = await buildLiveWindowSheet(src, durationSec, {
      startSec: Math.max(0, Number(opt.startSec) || 0),
      windowSec: Math.max(20, Math.min(180, Number(opt.windowSec) || 90)),
      everySec: Math.max(2, Math.min(6, Number(opt.everySec) || 3)),
      signal: opt.signal,
    })
    if (live.ok) return live
    return buildBrowserFrameSheet(src, durationSec, { ...opt, scope: 'coarse' })
  }

  /**
   * 🔴🔴 2026-11-22 真机实测（腾讯）新增：**现场连拍**当前窗口的视频矩形。
   *
   * ## 为什么必须有它
   *   官方 playurl 流和**浏览器实际播的**时间轴会差 ~10 秒 ——
   *   官方流有广告段（实测 adRanges 105~136 秒），浏览器那边广告播不播、播哪段都可能不同。
   *   ⇒ 按官方流抽的帧挂到官方流的时间码上，主人看到的画面就是错位的。
   *   ⇒ **只有「屏幕上那一帧 + 浏览器那一刻的进度」才天然对齐**。
   *
   * ## 怎么做
   *   · 用 UIA 视频矩形（window-watch 已经读到了）裁前台屏幕拷贝；
   *   · 连拍 N 帧，每帧**当场读一次浏览器真实进度**（SMTC/UIA），
   *     于是每帧都带着「它对应视频里的第几秒」；
   *   · 不拖进度条、不暂停、不打断主人（只截屏）。
   *
   * ## 边界
   *   · 浏览器必须在前台且在播 ⇒ 否则明确失败，交给别的路径。
   *   · 帧数上限 24（一次 90 秒窗口够用了），间隔默认 3 秒。
   */
  const buildLiveWindowSheet = async (src = {}, durationSec = 0, opt = {}) => {
    const pc = S.playerClock
    const rectAgeMs = pc ? Math.max(0, now() - Number(pc.rectAt || pc.at || 0)) : Infinity
    if (!pc?.videoRect || rectAgeMs > 15_000) {
      return { ok: false, code: 'no-video-rect', error: '没有 UIA 视频矩形（浏览器不在前台？）' }
    }
    const every = Math.max(2, Math.min(6, Number(opt.everySec) || 3))
    const windowSec = Math.max(20, Math.min(180, Number(opt.windowSec) || 90))
    const want = Math.max(2, Math.min(24, Math.floor(windowSec / every) + 1))
    const cap = await captureCurrentVideo({
      count: want,
      intervalMs: every * 1000,
      site: S.lastSource?.site,
      atSec: Number(opt.startSec) || 0,
      decodeLuma: typeof media.decodeSpriteLuma === 'function'
        ? (bytes, o) => media.decodeSpriteLuma(bytes, o)
        : null,
    })
    if (!cap?.ok || !Array.isArray(cap.frames) || cap.frames.length < 2) {
      return { ok: false, code: cap?.code || 'live-capture-failed', error: cap?.error || '现场连拍失败' }
    }
    /* 每帧的时间码：captureScreenVideoFrames 已经按 atSec + i*interval 记了；
     * 但真实进度更准 ⇒ 用「拍照那一刻的浏览器进度」覆盖（能读到的话）。 */
    const times = []
    for (let i = 0; i < cap.frames.length; i++) {
      const f = cap.frames[i]
      let t = Number(f?.snapshot?.currentTime)
      if (!Number.isFinite(t)) t = (Number(opt.startSec) || 0) + i * every
      times.push(Math.round(t * 100) / 100)
    }
    /* 🔴 2026-11-22（爱奇艺）：爱奇艺**不暴露播放头**（SMTC pos 恒为 0、
     *   UIA 控制栏默认隐藏）⇒ 绝对时间码只能估算。
     *   ⇒ 但**帧与帧之间**的相对时间是准的（一次连拍，间隔固定）⇒
     *     起点用「开始连拍那一刻的估算位置」，之后按固定间隔走 ⇒
     *     帧间误差 < 0.5 秒，画面和弹幕仍然对得上。
     *   ⚠️ 这时索引里的时间码要标成 estimated，别当成精确值。 */
    const spread = times.length > 1 ? (times[times.length - 1] - times[0]) : 0
    const expected = (times.length - 1) * every
    const relativeOnly = Number.isFinite(spread) && expected > 0 && Math.abs(spread - expected) > Math.max(2, expected * 0.3)
    /* 拼图：交给 tileImages（每帧都是一张图）。 */
    const tile = await media.tileImages(
      cap.frames.map((f, i) => ({ bytes: f.bytes, time: times[i], snapshot: f.snapshot })),
      { cols: 5, rows: 5, maxSheets: 4, tileWidth: 320, tileHeight: 180, timeoutMs: 30_000 },
    )
    if (!tile.ok) return { ok: false, code: 'live-tile', error: tile.error || '现场帧拼图失败' }
    return {
      ok: true, provider: 'live-screen', cols: 5, rows: 5,
      images: tile.sheets.map((sh) => ({ bytes: sh.bytes, mediaType: 'image/png', width: 320, height: 180 })),
      times: tile.sheets.flatMap((sh) => sh.times || []),
      count: tile.sheets.reduce((n, sh) => n + (sh.times?.length || 0), 0),
      everySec: every,
      /* 播放头读不到时（爱奇艺）：时间码是估算的，要标出来。 */
      timeEstimated: relativeOnly,
      source: { kind: 'live-screen', url: String(src.url || '') },
      videoKey: String(cap.proof?.videoKey || ''),
      proof: cap.proof,
    }
  }

  /** 把一张预览拼图解成 samples（供两级索引和标注共用）。 */
  const samplesFromFrameSheet = async (sheet = {}, durationSec = 0, layer = 'coarse') => {
    const perImage = Math.max(1, Number(sheet.cols) || 1) * Math.max(1, Number(sheet.rows) || 1)
    const times = Array.isArray(sheet.times) ? sheet.times : []
    const out = []
    for (let si = 0; si < (sheet.images || []).length; si++) {
      const item = sheet.images[si] || {}
      let bytes = item.bytes
      if (!bytes && item.url) { try { bytes = await source.fetchBytes(item.url) } catch { } }
      if (!bytes?.length) continue
      const lum = await media.decodeSpriteLuma(bytes, { cols: sheet.cols, rows: sheet.rows })
      if (!lum?.ok) continue
      const slice = times.slice(si * perImage, (si + 1) * perImage)
      const take = Math.min(slice.length, lum.samples.length)
      for (let j = 0; j < take; j++) {
        out.push({
          t: Math.max(0, Number(slice[j]) || 0),
          luma: Number(lum.samples[j]?.luma) || 0,
          dark: lum.samples[j]?.dark ? 1 : 0,
          flat: lum.samples[j]?.flat ? 1 : 0,
          layer,
        })
      }
    }
    return out.filter((s) => !durationSec || s.t <= Number(durationSec) + 0.5)
  }

  /* ── P2：contact sheet 一次识图（多帧拼一张，token 大降） ── */
  const startSheetScan = async (opt = {}) => {
    if (S.sheetJob) return { ok: false, code: 'busy', error: '正在看拼图，等这次弄完' }
    const pid = String(opt.id || S.currentId || '')
    const idx = indexOf(pid)
    if (!idx) return { ok: false, error: '还没有索引，先建索引' }
    const limit = clamp(opt.limit ?? settings.maxSheets, 0, 240)
    if (!limit) return { ok: true, cells: 0, skipped: '拼图识别已关' }
    const p = store.get(TYPE, pid)
    if (!p) return { ok: false, error: '档案不存在' }
    const file = String(p.movie?.file || idx.meta?.file || '')
    const src = p.movie?.source || null
    const mode = file ? 'local'
      : (src?.site === 'bilibili' ? 'bilibili'
        : (src?.site === 'youtube' ? 'youtube'
          : (src?.site === 'tencent' || src?.site === 'iqiyi' || src?.site === 'generic' ? 'generic' : '')))
    if (!mode) return { ok: false, error: '这个片源没有可看的预览图' }
    S.lastSheetError = ''
    S.sheetJob = { id: pid, stage: 'preparing', pct: 0, done: 0, total: 0, error: '', mode, startedAt: now() }
    S.sheetAbort = typeof AbortController === 'function' ? new AbortController() : null
    const job = S.sheetJob
    ;(async () => {
      try {
        /* 🔴🔴 2026-11-22 B站：**老索引**（这版之前建的）没有真实弹幕 ⇒ 顺手补一次。
         *   弹幕是画面线索的主力（视觉标注实测只有 39% 覆盖）。
         *   ⚠️ 只补一次：成功/失败都记在 meta 上，不反复打接口。 */
        if (mode === 'bilibili' && idx && !Array.isArray(idx.audience) && !idx.meta?.audienceTriedAt) {
          try {
            if (typeof source.getBilibiliDanmaku === 'function') {
              const dm = await source.getBilibiliDanmaku({ ...(src || {}), cid: src?.cid })
              idx.meta = { ...(idx.meta || {}), audienceTriedAt: now() }
              if (dm?.ok && Array.isArray(dm.items) && dm.items.length) {
                idx.audience = dm.items
                idx.meta.audienceCount = dm.items.length
                idx.meta.audienceSource = 'bilibili-real-danmaku'
                log('[movie] B站真实弹幕补齐：' + dm.items.length + ' 条')
              } else if (dm?.error) {
                idx.meta.audienceError = String(dm.error).slice(0, 120)
              }
              try { writeIndex(pid, idx) } catch { }
              S.indexCache = { id: '', mtime: 0, data: null }
              S.performance.knowledgeKey = ''
            }
          } catch { }
        }
        const allCells = []
        if (mode === 'local') {
          const plan = media.contactSheetPlan(Number(idx.meta?.durationSec) || 0, {
            cols: settings.sheetCols, rows: settings.sheetRows,
            everySec: settings.sheetEverySec, maxSheets: limit,
          })
          if (!plan.ok || !plan.sheets.length) throw new Error('这部片子没有可采样的时长')
          job.total = plan.sheets.length
          for (const sd of plan.sheets) {
            if (job.cancelled) break
            job.stage = 'sheet'; job.pct = Math.round((job.done / job.total) * 90)
            const gen = await media.contactSheet(file, {
              cols: plan.cols, rows: plan.rows, everySec: plan.everySec,
              count: sd.count, startSec: sd.startSec, tileWidth: Number(opt.tileWidth) || 320,
              timeoutMs: 90_000,
            })
            if (!gen.ok) throw new Error(gen.error || '拼图生成失败')
            const times = gen.times.map((t) => Math.min(Number(idx.meta?.durationSec) || t, t))
            job.stage = 'screen'
            const r = await runScreenSheets({
              sheets: [{
                bytes: gen.bytes, times, cols: plan.cols, rows: plan.rows,
                startIndex: sd.i * plan.perSheet, maxCells: settings.sheetMaxCells,
              }],
              maxSheets: 1,
              getLlm: deps.getLlm, getAttachments: deps.getAttachments, routeOf: deps.routeOf,
              maxTokens: 7200,
            })
            if (r.error) throw new Error(r.error)
            /* 本地索引的段是"镜头切点段"，不是格子序号：按格子时间找所在段再贴标签 */
            const mapped = []
            for (const c of r.cells) {
              const localIdx = Number(c.i) - sd.i * plan.perSheet
              const t = times[localIdx]
              if (!Number.isFinite(t)) continue
              const seg = segmentAt(idx, t)
              if (seg) mapped.push({ ...c, i: seg.i })
            }
            allCells.push(...mapped)
            applyLabels(idx, mapped)
            idx.meta = { ...(idx.meta || {}), cellsVersion: 2 }
            writeIndex(pid, idx)
            S.indexCache = { id: '', mtime: 0, data: null }
            S.performance.knowledgeKey = ''
            job.done++
          }
        } else {
          job.stage = 'preview'; job.pct = 20
          let sheet = null
          let frameProvider = ''
          if (mode === 'bilibili') {
            /* ⭐ P1 抽帧预处理：优先用真实播放流的 2 秒帧拼图，
             * 拿不到流才回退 B站官方 videoshot（5.4 秒一张，容易错位）。 */
            const trueSheet = await buildBilibiliFrameSheet(src || {}, Number(idx.meta?.durationSec) || 0, limit)
            if (trueSheet.ok) sheet = trueSheet
            if (!sheet) sheet = await source.getBilibiliSheet({ ...(src || {}), durationSec: idx.meta?.durationSec })
          } else if (mode === 'youtube') {
            const startSec = Number(S.bridge?.currentTime) || Number(S.playerClock?.sec) || 0
            try {
              const liveSheet = await buildLiveWindowSheet(src || {}, Number(idx.meta?.durationSec) || 0, {
                startSec, windowSec: 90, everySec: 3, signal: S.sheetAbort?.signal,
              })
              if (liveSheet?.ok) { sheet = liveSheet; frameProvider = 'live-screen' }
            } catch { }
            if (!sheet?.ok) sheet = p.movie?.storyboard || src?.storyboard || null
          } else if (mode === 'generic') {
            /* 🔴🔴 2026-11-22 真机实测（腾讯）：
             *   官方流和**浏览器实际播的**时间轴会差 ~10 秒 —— 因为
             *   官方流在 105~136 秒有广告段（实测 adRanges），而浏览器那边
             *   广告播不播、播哪段都可能不同 ⇒ **两条流的时间轴对不上**
             *   ⇒ 抽出来的帧挂到官方流的时间码上，主人看到的画面就是错位的。
             *
             *   ⇒ 现在通用片源**优先用 UIA 连拍**（截主人屏幕上那个矩形）+
             *     **同步读浏览器真实进度** ⇒ 时刻和画面天然一致，没有广告偏移。
             *   ⚠️ 连拍不能拖进度条、不打断主人（只截屏）。
             *   ⚠️ 主人没在播/没在前台时拿不到 ⇒ 那时才退回官方流（并在索引里记下偏差）。 */
            const startSec = Number(S.bridge?.currentTime) || Number(S.playerClock?.sec) || 0
            /* 🔴🔴🔴 2026-11-22 主人：「弹幕看上去跟读不懂画面一样在乱说话」
             *   **真因**：官方流里有广告段（腾讯实测 adRanges 105~136 秒），
             *   而浏览器播的那条流广告插入不一样 ⇒ **两条流时间轴差 8~30 秒**
             *   ⇒ 帧挂在官方流时间码上，主人看到的画面就是错位的
             *   ⇒ 小鱼在描述**别的时刻**的画面 ⇒ 看起来就是"读不懂画面乱说话"。
             *
             *   ⇒ **顺序反过来：现场连拍优先**（直接从屏幕截 + 同步读浏览器真实进度
             *     ⇒ 时刻和画面天然一致，没有广告偏移）。
             *     官方流只在"主人没在播/拿不到屏幕"时兜底，并且**明确标记有偏差风险**，
             *     那些标注宁可不用，也不能拿错位的画面喂给表演层。 */
            try {
              const liveSheet = await buildLiveWindowSheet(src || {}, Number(idx.meta?.durationSec) || 0, {
                startSec, windowSec: 90, everySec: 3, signal: S.sheetAbort?.signal,
              })
              if (liveSheet?.ok) {
                sheet = liveSheet
                frameProvider = 'live-screen'
              }
            } catch { }
            /* ② 现场连拍拿不到 ⇒ 官方流（覆盖整集，但时间轴可能有广告偏移）。 */
            if (!sheet?.ok) {
              const stream = await resolvePlaybackStream(src || {})
              if (stream) {
                const directSheet = await buildDirectFrameSheet(src || {}, Number(idx.meta?.durationSec) || 0, 12, { stream })
                if (directSheet?.ok) {
                  sheet = directSheet
                  frameProvider = 'direct-stream'
                  /* ⚠️ 这条时间轴**可能有广告偏移** ⇒ 记下来；表演层必须知道这些标注不可靠。 */
                  idx.meta = { ...(idx.meta || {}), frameTimeOffsetRisk: true, frameTimeOffsetReason: 'official-stream-may-contain-ads' }
                }
              }
            }
            if (!sheet?.ok) {
              sheet = await buildGenericFrameSheet(src || {}, Number(idx.meta?.durationSec) || 0, 2, {
                window: true, startSec, windowSec: 90, everySec: 3,
                signal: S.sheetAbort?.signal,
              })
            }
            if (!sheet?.ok) {
              /* 播放器不让拖进度条（腾讯广告）：记下来，别每 45 秒重试一次。 */
              if (sheet?.code === 'seek-rejected' || sheet?.code === 'seek-limited') {
                try {
                  idx.meta = { ...(idx.meta || {}), seekRejected: true, seekRejectedAt: now() }
                  writeIndex(pid, idx)
                  S.indexCache = { id: '', mtime: 0, data: null }
                } catch { }
              }
              throw new Error(sheet?.error || '通用片源预扫失败')
            }
          } else if (p.movie?.storyboard) sheet = p.movie.storyboard
          else if (src?.storyboard) sheet = src.storyboard
          if (!sheet || sheet.ok === false || !sheet.images?.length) throw new Error('这个片源没有预览图')
          const perImage = Math.max(1, Number(sheet.cols) || 10) * Math.max(1, Number(sheet.rows) || 10)
          const maxImages = Math.min(limit, sheet.images.length)
          job.total = maxImages
          const fetched = []
          /* 🔴🔴🔴 2026-11-22 真机实测（主人的核心不满：「弹幕是几秒之前的内容」）：
           *   根因不是模型慢，而是**预标注还没跑到主人正在看的那一段** ——
           *   一场 48 张拼图要几分钟，标完的是片头，主人看到的是片尾。
           *   那一段没有画面事实 ⇒ 只能靠「现场 T2」⇒ 而现场 T2 要 15 秒
           *   ⇒ 弹幕说的画面比主人看到的**差 15 秒**。
           *
           *   ⇒ 现在**优先标主人正在看的那张**：把拼图按「离当前播放位置最近」重排，
           *     先标它 ⇒ 主人看的那一段十几秒内就有事实 ⇒ 弹幕**零延迟**。
           *   ⇒ 其余的照常往后排（整场还是全标完）。
           */
          const order = (() => {
            const n = sheet.images.length
            let curSec = Number.NaN
            try {
              const p = position()
              const s = Number(p?.sec)
              if (Number.isFinite(s) && s >= 0) curSec = s
            } catch { }
            if (!Number.isFinite(curSec)) return Array.from({ length: n }, (_, i) => i)
            return pickSheetOrder({
              count: n,
              curSec,
              perSheet: Math.max(1, Number(sheet.cols) || 5) * Math.max(1, Number(sheet.rows) || 5),
              everySec: Math.max(1, Number(sheet.everySec) || 2),
            })
          })()
          for (const si of order) {
            if (job.cancelled) break
            const item = sheet.images[si] || {}
            const bytes = item.bytes || await source.fetchBytes(item.url)
            if (bytes && bytes.length) fetched.push({ bytes, mediaType: item.mediaType || 'image/jpeg', sheetIndex: si })
          }
          /* B站雪碧图的有效帧只排在网格前部，其余纯黑填充；名义格时间会把标注压进片头。
           * 扫描时对已取回的图重新数一遍有效格（兼容旧索引），按有效格数重排到全片。 */
          let cellTimes = Array.isArray(sheet.times) ? sheet.times : []
          /* 🔴🔴 2026-11-22 真机实测（腾讯）：官方流和**浏览器实际播的**时间轴会差
           *   好几秒到几十秒 —— 官方流里有广告段（实测 adRanges 105~136 秒），
           *   浏览器那边广告播不播、播哪段都可能不同 ⇒ 抽出来的帧挂到官方流的时间码上，
           *   **主人看到的画面就是错位的**（实测偏了 10 秒）。
           *
           *   ⇒ 现在**当场校准**：拿浏览器此刻的画面当探针，在拼图里找最像的那一格
           *     ⇒ 那一格的时间码就是浏览器此刻对应的时间 ⇒ 偏移量 = 格时间 - 浏览器时间
           *     ⇒ 把所有时间码平移这个偏移 ⇒ 时间轴就和主人看到的一致了。
           *   ⚠️ 只在「浏览器在前台 + 正在播 + 拿到播放器矩形」时校准；
           *     校不准就保持原样（宁可偏移已知，也不要瞎猜）。 */
          if (mode === 'generic' && fetched.length && sheet.provider === 'direct-frames') {
            try {
              const cal = await calibrateStreamOffset(sheet, cellTimes, idx)
              if (cal && Number.isFinite(cal.offsetSec) && Math.abs(cal.offsetSec) >= 0.5) {
                const shifted = cellTimes.map((t) => Math.max(0, Math.round((Number(t) - cal.offsetSec) * 1000) / 1000))
                cellTimes = shifted
                /* ⚠️🔴 必须**写回 sheet.times** ——
                 *   后面 samples / segments / cells 全部从 sheet.times 取时间码
                 *   （只平移 cellTimes 的话，labels 和 segments 会对不上）。 */
                try { sheet.times = shifted } catch { }
                idx.meta = { ...(idx.meta || {}), streamTimeOffsetSec: cal.offsetSec, streamOffsetScore: cal.score, streamOffsetAt: now() }
                log(`[movie] 官方流时间轴校准：偏移 ${Math.round(cal.offsetSec)} 秒（相似度 ${cal.score}）`)
              } else if (cal) {
                idx.meta = { ...(idx.meta || {}), streamTimeOffsetSec: 0, streamOffsetScore: cal.score, streamOffsetAt: now() }
              } else {
                /* 校准不了也要**如实记下来**（面板/索引里能查为什么）。 */
                idx.meta = { ...(idx.meta || {}), streamOffsetReason: String(S.lastOffsetReason || 'unknown') }
              }
            } catch (e) {
              idx.meta = { ...(idx.meta || {}), streamOffsetReason: 'error:' + String(e?.message || e).slice(0, 80) }
            }
          }
          /* 真实播放帧拼图的时间就是 ffmpeg 抽帧时间，不能再按“有效格数”线性重排；
             只有官方 videoshot 的雪碧图需要重排。 */
          if (mode === 'bilibili' && fetched.length && sheet.provider !== 'bilibili-frames') {
            try {
              let lastReal = -1
              let decoded = 0
              for (let si = 0; si < fetched.length; si++) {
                const lum = await media.decodeSpriteLuma(fetched[si].bytes, { cols: sheet.cols, rows: sheet.rows })
                if (!lum?.ok || !Array.isArray(lum.samples)) continue
                decoded++
                for (let j = 0; j < lum.samples.length; j++) {
                  const s = lum.samples[j] || {}
                  const blank = (s.flat ? 1 : 0) || (Number(s.luma) < 15 && s.dark ? 1 : 0)
                  if (!blank) {
                    /* 重排后要用**原拼图下标**算全局格号。 */
                    const gi = Number.isFinite(Number(fetched[si].sheetIndex)) ? Number(fetched[si].sheetIndex) : si
                    lastReal = gi * perImage + j
                  }
                }
              }
              const validCount = lastReal + 1
              const dur = Number(idx.meta?.durationSec) || 0
              if (decoded && validCount > 0 && dur > 0) {
                cellTimes = Array.from({ length: perImage * fetched.length }, (_, i) => {
                  const k = Math.min(i, validCount - 1)
                  return validCount > 1 ? Math.round((dur * k / (validCount - 1)) * 1000) / 1000 : 0
                })
                /* 旧索引的 preview.count 记的是名义格数：顺手校正成有效格数 */
                if (idx.preview && Number(idx.preview.count) !== validCount) {
                  idx.preview = { ...idx.preview, count: validCount, intervalSec: validCount > 1 ? Math.round((dur / (validCount - 1)) * 1000) / 1000 : 0 }
                }
              }
            } catch { }
          }
          /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
           *   **B站雪碧图可能大到模型直接不认** ——
           *   实测：单格 480×270、整张 10×10 = **4800×2700**，
           *   送给模型 ⇒ 返回空（"模型没回内容"）⇒ 标注永远失败
           *   ⇒ 换片后 labeled=0 ⇒ 一条弹幕都没有（真机实测过）。
           *
           *   ⇒ 现在把每张雪碧图**切成 4×4 格一块**（1920×1080，模型能吃），
           *     一块标一次，标完把格子号映射回全局。
           *   · 单块 ≤16 格 ⇒ 输出量小 ⇒ 快、稳（原来一次要吐 100 格，很容易崩）
           *   · 任何一块失败都只丢 16 格，不是整张 100 格全废
           *   · 全程走 ffmpeg 管道，不落盘
           *   ⚠️ 整张图本来就小（≤1600×900）时不用切，直接送（省事）。 */
          /* 🔴🔴 2026-11-22 真机实测（B站）：格子尺寸**不能靠猜** ——
           *   原来取 `images[0].width`（各站的拼图尺寸/网格对不上）
           *   ⇒ 裁剪区域越界 ⇒ ffmpeg 报错 ⇒ **整块被跳过** ⇒ 48 块全废 ⇒ 一格没标出来。
           *   ⇒ 改成**按这张图的实际像素算**：宽/列数、高/行数。 */
          const gridCols = Math.max(1, Number(sheet.cols) || 10)
          const gridRows = Math.max(1, Number(sheet.rows) || 10)
          const cellW = Math.max(1, Number(sheet.images?.[0]?.width) || 160)
          const cellH = Math.max(1, Number(sheet.images?.[0]?.height) || 90)
          /* 🔴🔴 2026-11-22 真机实测（B站）：一次让模型标 25 格 ⇒ **输出被截断**
           *   ⇒ 报「模型输出不是 JSON」⇒ 整场没有画面依据 ⇒ 弹幕全靠瞎猜。
           *   ⇒ 不管像素多大，**格数超过 16 就切成 4×4 一块**（每块 ≤16 格，模型稳）。 */
          const bigSprite = perImage > 16
            || cellW * (Number(sheet.cols) || 10) > 2200
            || cellH * (Number(sheet.rows) || 10) > 1400
          /* 🔴🔴 2026-11-22 真机实测（B站）：块的**格数**才是关键 ——
           *   3×3（9 格，960×540）实测 48 块里 10 块直接失败（模型输出不是 JSON），
           *   成功块平均只标 3.6 格 ⇒ 覆盖率只有 59%。
           *   ⇒ 改成 **2×2（4 格）**：模型一次能标全 ⇒ 失败块几乎不剩。
           *   ⇒ 块数变多（293 格 ⇒ 74 块），靠**并发 6** 把时间压住。
           *   ⇒ 换来的是每个格子都有画面事实 ⇒ 弹幕跟画面对得上。 */
          const TILE_COLS = 2
          const TILE_ROWS = 2
          const inputs = []
          for (let si = 0; si < fetched.length; si++) {
            const f = fetched[si]
            /* ⚠️ 拼图是**按「主人正在看的」重排**后取回的 ⇒ 下标不再是原拼图下标
             *   ⇒ 全局格号必须用**原下标**（sheetIndex），否则时间码会整体错位。 */
            const globalBase = (Number.isFinite(Number(f.sheetIndex)) ? Number(f.sheetIndex) : si) * perImage
            if (!bigSprite) {
              inputs.push({
                ...f,
                times: cellTimes.slice(globalBase, globalBase + perImage),
                cols: sheet.cols, rows: sheet.rows, startIndex: globalBase,
                maxCells: Math.min(perImage, 100),
              })
              continue
            }
            /* 切成 3×3 一块 */
            const totalCols = gridCols
            const totalRows = gridRows
            /* 每张图按**实际像素**算格子大小（各站拼图尺寸不一致，猜会越界）。 */
            let cW = cellW, cH = cellH
            try {
              const sz = await media.probeImageSize(f.bytes, { timeoutMs: 8000 })
              if (sz?.ok && sz.width > 0 && sz.height > 0) {
                cW = Math.max(1, Math.floor(sz.width / totalCols))
                cH = Math.max(1, Math.floor(sz.height / totalRows))
              }
            } catch { /* 测不出来就用猜的（cropSpriteRegion 内部会钳位） */ }
            /* 🔴🔴 2026-11-22 真机实测（B站）：**块的像素大小才是关键，不是格数** ——
             *   腾讯单格 320×270 ⇒ 3×3 = 960×540 ⇒ 稳定；
             *   B站单格 480×270 ⇒ 3×3 = **1440×810** ⇒ 模型输出被截断
             *   ⇒ 48 块里 **31 块直接失败**（模型没回内容）⇒ 覆盖率只有 53%。
             *   ⇒ 改成**按像素预算切块**（≤960×540），不是按格数：
             *     腾讯自动 3×3、B站自动 2×2 ⇒ 两边都稳。 */
            const BUDGET_W = 960
            const BUDGET_H = 560
            for (let tr = 0; tr < totalRows; tr += TILE_ROWS) {
              for (let tc = 0; tc < totalCols; tc += TILE_COLS) {
                const tRows = Math.min(TILE_ROWS, totalRows - tr)
                const tCols = Math.min(TILE_COLS, totalCols - tc)
                /* 按像素预算收窄这一块的格数（单格越大，切得越少）。 */
                const fitCols = Math.max(1, Math.min(tCols, Math.floor(BUDGET_W / Math.max(1, cW))))
                const fitRows = Math.max(1, Math.min(tRows, Math.floor(BUDGET_H / Math.max(1, cH))))
                const crop = await media.cropSpriteRegion(f.bytes, {
                  x: tc * cW, y: tr * cH, w: fitCols * cW, h: fitRows * cH,
                })
                if (!crop.ok || !crop.bytes) continue
                /* 单格就超预算（B站 480×270 的 1×1 也超）⇒ 缩到预算内再送。 */
                let blockBytes = crop.bytes
                if (fitCols * cW > BUDGET_W || fitRows * cH > BUDGET_H) {
                  const small = await media.shrinkImage(crop.bytes, { maxW: BUDGET_W, maxH: BUDGET_H })
                  if (small?.ok && small.bytes) blockBytes = small.bytes
                }
                /* 块内序号（行优先）→ 全局格子号 */
                const indexMap = []
                const tileTimes = []
                for (let lr = 0; lr < fitRows; lr++) {
                  for (let lc = 0; lc < fitCols; lc++) {
                    const gi = (tr + lr) * totalCols + (tc + lc)
                    indexMap.push(globalBase + gi)
                    tileTimes.push(Number(cellTimes[globalBase + gi]) || 0)
                  }
                }
                inputs.push({
                  bytes: blockBytes,
                  /* ⚠️ cropSpriteRegion 出的是 **JPEG** 字节（-vcodec mjpeg）。
                   *   声明成 png 会被模型拒收："Declared image type does not match its bytes"。 */
                  mediaType: 'image/jpeg',
                  times: tileTimes,
                  cols: fitCols, rows: fitRows,
                  indexMap,
                  startIndex: 0,
                  maxCells: fitCols * fitRows,
                })
              }
            }
          }
          if (job.cancelled) throw new Error('已取消')
          if (!inputs.length) throw new Error('这个片源没有预览图')
          job.total = inputs.length
          job.stage = 'screen'; job.pct = 60
          const r = await runScreenSheets({
            sheets: inputs,
            maxSheets: inputs.length,
            getLlm: deps.getLlm, getAttachments: deps.getAttachments, routeOf: deps.routeOf,
            /* 单块只有 16 格 ⇒ 输出量小，maxTokens 不用那么大（快、稳） */
            /* 🔴🔴 2026-11-22 真机实测（B站/腾讯）：标注模型是**推理型** ——
             *   思考会把输出预算吃光，正文只剩一点 ⇒ 每块只标出 1 格（该 4 格）。
             *   ⇒ 预算给足（推理 + 9 格正文都够）。 */
            maxTokens: bigSprite ? 8000 : (perImage >= 100 ? 9000 : 6000),
          })
          /* 🔴 2026-11-20：**有格子就算成功** ——
           *   原来只要有一张失败就 throw ⇒ 整场白标 ⇒ labeled=0 ⇒ 没弹幕。
           *   现在：标到多少算多少，失败原因记下来（面板能查）。 */
          if (!r.cells || !r.cells.length) throw new Error(r.error || '一张都没标出来')
          if (r.error) log('[movie] 有 ' + (inputs.length - r.sheets) + ' 块没标出来：' + r.error)
          /* 🔴🔴 2026-11-22 真机实测（腾讯）：**覆盖率只有 38/103 格** ——
           *   ⇒ 92% 的拍没有画面依据 ⇒ 弹幕只能写「诶？好家伙」这种通用反应
           *   ⇒ 主人说的「弹幕跟视频对不上」的**真正来源**。
           *   失败原因原来只进了 DSH 日志（查不到）⇒ 现在写进索引，能复查。 */
          try {
            idx.meta = {
              ...(idx.meta || {}),
              sheetScan: {
                at: now(),
                blocks: inputs.length,
                cells: r.cells.length,
                failed: String(r.error || '').slice(0, 200),
                failedBlocks: Number(r.failedCount || 0),
                sample: String(r.sample || '').slice(0, 200),
                cellsPerBlock: Number(((r.cells.length) / Math.max(1, inputs.length)).toFixed(1)),
              },
            }
          } catch { }
          if (job.cancelled) throw new Error('已取消')
          /* B站雪碧图的 i 是“格子号”，不是 segment 序号。
           * 全部格子按 time 存进 idx.cells；只有能按时间落到段的格子才贴回 segment（兼容旧面板统计）。 */
          const times = cellTimes
          const cells = []
          for (const c of r.cells) {
            const i = Number(c?.i)
            const time = Number(times[i])
            if (!Number.isFinite(i) || !Number.isFinite(time)) continue
            cells.push({
              cellId: i,
              i,
              row: Math.floor((i % perImage) / (Number(sheet.cols) || 10)) + 1,
              col: (i % (Number(sheet.cols) || 10)) + 1,
              time: Math.round(time * 1000) / 1000,
              label: String(c.label || '').slice(0, 60),
              note: String(c.note || '').slice(0, 120),
              evidence: [c.label, c.note].filter(Boolean).join('；').slice(0, 160),
              facts: (Array.isArray(c.facts) ? c.facts : []).map((x, fi) => {
                const text = String(typeof x === 'string' ? x : (x?.text || '')).trim().slice(0, 60)
                if (!text) return null
                return { id: String((x && typeof x === 'object' && x.id) || `f${fi + 1}`).slice(0, 40), type: String((x && typeof x === 'object' && x.type) || 'fact').slice(0, 20), text }
              }).filter(Boolean).slice(0, 8),
              change: String(c.change || '').slice(0, 60),
              print: String(c.print || ''),
              kind: String(c.kind || '').slice(0, 20),
              source: sheet.provider === 'browser-frames' ? 'browser-sheet'
                : (sheet.provider === 'direct-frames' ? 'direct-sheet' : 'bili-sheet'),
              verified: true,
              captureMeta: {
                schema: 'deskpet-video-capture/v1',
                kind: sheet.provider === 'browser-frames' ? 'seek' : (sheet.provider === 'direct-frames' ? 'direct' : 'storyboard'),
                trust: sheet.provider === 'browser-frames' || sheet.provider === 'direct-frames' ? 'frame' : 'preview',
              },
            })
          }
          /* ⭐ 2026-11-22：给每个格子算 32×18 画面指纹。
           *   建索引时算一次，播放时只拿当前帧比，不再每格开 ffmpeg。 */
          try {
            const printMap = new Map()
            for (const f of fetched) {
              const si = Number(f.sheetIndex)
              if (!Number.isFinite(si) || printMap.has(si)) continue
              let iw = Number(sheet.images?.[si]?.width) || 0
              let ih = Number(sheet.images?.[si]?.height) || 0
              if (!(iw > 0 && ih > 0)) {
                const sz = await media.probeImageSize(f.bytes, { timeoutMs: 8000 })
                if (sz?.ok) { iw = sz.width; ih = sz.height }
              }
              if (!(iw > 0 && ih > 0)) continue
              const pr = await media.printSheetCells(f.bytes, {
                cols: sheet.cols, rows: sheet.rows,
                cellWidth: Math.floor(iw / Math.max(1, Number(sheet.cols) || 1)),
                cellHeight: Math.floor(ih / Math.max(1, Number(sheet.rows) || 1)),
              })
              if (pr?.ok) printMap.set(si, pr.prints)
            }
            for (const c of cells) {
              const si = Math.floor(Number(c.cellId) / Math.max(1, perImage))
              const local = Number(c.cellId) % Math.max(1, perImage)
              const arr = printMap.get(si)
              if (arr && arr[local]) c.print = arr[local]
            }
          } catch { /* 指纹失败不影响标注，只是少一道闸 */ }
          const oldCells = knowledgeNeedsRelabel(idx) ? [] : (Array.isArray(idx.cells) ? idx.cells : [])
          const byId = new Map(oldCells.map((c) => [Number(c.cellId ?? c.i), c]))
          for (const c of cells) byId.set(Number(c.cellId), c)
          idx.cells = [...byId.values()].sort((a, b) => Number(a.time) - Number(b.time))
          idx.meta = { ...(idx.meta || {}), cellsVersion: 2 }
          /* 通用片源：当前窗口细帧并入 samples，重建 segments（fine 覆盖 coarse）。 */
          if (mode === 'generic') {
            try {
              const fine = await samplesFromFrameSheet(sheet, Number(idx.meta?.durationSec) || 0, 'fine')
              const merged = mergeSamples(Array.isArray(idx.samples) ? idx.samples : [], fine)
              const rebuilt = buildSnapshotIndex({
                meta: idx.meta, samples: merged, cols: sheet.cols, rows: sheet.rows,
                provider: 'generic-frames', chapters: idx.chapters || [], builtAt: idx.builtAt || now(),
              })
              /* 重建 segments 时把旧粗图标签按 sampleT 领回来，避免一次细扫把全片粗标清空。 */
              const oldLabeled = new Map((idx.segments || [])
                .filter((s) => s.label || s.note)
                .map((s) => [Math.round((Number(s.sampleT ?? s.t0) || 0) * 10) / 10, s]))
              for (const seg of rebuilt.segments) {
                const old = oldLabeled.get(Math.round((Number(seg.sampleT ?? seg.t0) || 0) * 10) / 10)
                if (old) {
                  if (old.label) seg.label = old.label
                  if (old.note) seg.note = old.note
                  if (old.labelKind) seg.labelKind = old.labelKind
                }
              }
              idx.samples = merged
              idx.segments = rebuilt.segments
              idx.counts = { ...(idx.counts || {}), ...rebuilt.counts }
              idx.mode = 'snapshot'
              idx.meta = { ...idx.meta, ...rebuilt.meta, provider: 'generic-frames', framesVersion: 2, previewLevel: 'fine' }
              idx.windows = Array.isArray(idx.windows) ? idx.windows : []
              idx.windows.push({
                startSec: Math.max(0, Number(sheet.times?.[0]) || 0),
                endSec: Math.max(0, Number(sheet.times?.[sheet.times.length - 1]) || 0),
                everySec: Number(sheet.everySec) || 0,
                provider: String(sheet.provider || ''),
                count: fine.length,
                scannedAt: now(),
              })
              idx.windows = idx.windows.slice(-12)
              try {
                const pp = store.get(TYPE, pid)
                if (pp) {
                  pp.movie = { ...(pp.movie || {}), mode: 'snapshot', indexedAt: now() }
                  store.save(TYPE, pp)
                }
              } catch { }
            } catch { }
          }
          /* 真正从播放流抽过帧才打这个版本号；失败回退 videoshot 时保留 0，
           * 下次还会再试一次真实帧。 */
          if (sheet.provider === 'bilibili-frames' || sheet.provider === 'direct-frames') {
            idx.meta.framesVersion = Math.max(Number(idx.meta.framesVersion || 0), 1)
          }
          if (sheet.provider === 'browser-frames') idx.meta.framesVersion = 2
          const mapped = []
          const seenSeg = new Set()
          for (const c of cells) {
            const seg = segmentAt(idx, c.time)
            if (!seg || seenSeg.has(seg.i)) continue
            seenSeg.add(seg.i)
            mapped.push({ ...c, i: seg.i })
          }
          allCells.push(...r.cells)
          applyLabels(idx, mapped)
          writeIndex(pid, idx)
          S.indexCache = { id: '', mtime: 0, data: null }
          S.performance.knowledgeKey = ''
          job.done = inputs.length
        }
        if (job.cancelled) throw new Error('已取消')
        S.costs.sheet += job.done
        S.costs.label += allCells.length
        job.stage = 'done'; job.pct = 100
        job.cells = allCells.length
        /* ⭐ 2026-11-12：画面标注一完成，立刻把整场弹幕库建起来（后台）。
         *   这样主人真正点播放时，库已经在磁盘上 —— 0 等待、每秒十几条。 */
        try {
          if (settings.performanceOn && settings.smartOn && settings.liveOn && String(S.currentId || '') === pid) {
            S.performance.knowledgeKey = ''
            /* 🔴 2026-11-20：焦点要用**当前播放位置**。
             *   原来写死 S.lastPos（可能是几秒前的旧位置，甚至 0）⇒
             *   换片后你在中段看，库却从片头开始建，前 30 秒没词。
             *   （跟 warmPerformance 里那次修的是同一个坑。） */
            const focus = (() => {
              try {
                const p = position()
                const s = Number(p && p.sec)
                return Number.isFinite(s) ? Math.max(0, s) : 0
              } catch { return 0 }
            })()
            startBankBuild({ id: pid, focusSec: focus, windowSec: 120 })
          }
        } catch { }
      } catch (e) {
        job.error = String(e?.message || e)
        job.stage = 'failed'
        S.lastSheetError = job.error
      } finally {
        setTimeout(() => {
          if (S.sheetJob === job) { S.sheetJob = null; S.sheetAbort = null }
        }, 1500)
      }
    })()
    return { ok: true, started: true, job: { id: job.id, mode: job.mode, stage: job.stage } }
  }

  const cancelSheetScan = () => {
    if (!S.sheetJob) return { ok: false, error: '没有在扫拼图' }
    try { S.sheetAbort?.abort?.() } catch { }
    S.sheetJob.cancelled = true
    S.sheetJob.stage = 'cancelled'
    S.sheetJob = null
    S.sheetAbort = null
    return { ok: true }
  }

  /* ── P3：多粒度工具（全部先走本地，0 token） ── */
  const browse = (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    const idx = indexOf(pid)
    if (!idx) return { ok: false, error: '还没有索引' }
    const b = browseIndex(idx, { limit: opt.limit })
    S.lastBrowse = { at: now(), ...b }
    return { ok: true, ...b }
  }

  const search = (query, opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    const idx = indexOf(pid)
    if (!idx) return { ok: false, error: '还没有索引' }
    const items = searchSegments(idx, query, { limit: opt.limit })
    return { ok: true, query: String(query || ''), count: items.length, items }
  }

  /** 单帧复核：抽一帧 → 本机算亮度（0 token）；ask=true 才调一次模型 */
  const inspect = async (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    const idx = indexOf(pid)
    if (!idx) return { ok: false, error: '还没有索引' }
    const p = store.get(TYPE, pid)
    const file = String(p?.movie?.file || idx.meta?.file || '')
    const at = Math.max(0, Number(opt.atSec ?? opt.at ?? 0) || 0)
    const seg = segmentAt(idx, at)
    if (!file) return { ok: false, error: '这个片源只能看预览图，不能逐帧复核', at, segment: seg || null }
    const fr = await media.extractFrame(file, at, { width: 480, timeoutMs: 30_000 })
    if (!fr.ok) return { ok: false, error: fr.error || '这一帧抽不出来' }
    let luma = null
    try {
      const lum = await media.decodeSpriteLuma(fr.bytes, { cols: 1, rows: 1 })
      if (lum.ok && lum.samples?.[0]) luma = lum.samples[0].luma
    } catch { }
    let label = null
    if (opt.ask !== false) {
      const r = await runLabelFrames({
        frames: [{ i: 0, bytes: fr.bytes }], limit: 1,
        getLlm: deps.getLlm, getAttachments: deps.getAttachments, routeOf: deps.routeOf,
      })
      if (r.ok && r.labels?.[0]) label = r.labels[0]
      if (r.count) S.costs.label += r.count
    }
    return {
      ok: true, at, luma,
      segment: seg ? { i: seg.i, t0: seg.t0, t1: seg.t1, kind: seg.kind, label: seg.label } : null,
      label: label?.label || '', note: label?.note || '',
      source: 'frame', costs: { model: label ? 1 : 0 },
    }
  }

  /* ── 播放位置 ── */
  /**
   * 换画面/暂停/重播：旧台词和旧生成一律作废。
   * 只换一个 epoch，不重建 knowledge；mood/recentLines 保留，避免重播时“换皮重复”。
   */
  const invalidatePerformance = (reason, opt = {}) => {
    const pf = S.performance
    if (!pf) return null
    const at = now()
    pf.epoch = Number(pf.epoch || 0) + 1
    const droppedNow = Array.isArray(pf.queue) ? pf.queue.length : 0
    pf.queue = []
    pf.dropped = Number(pf.dropped || 0) + droppedNow
    pf.lastBeatId = ''
    pf.lastAttemptBeatId = ''
    pf.lastAttemptAt = 0
    pf.lastGenAt = 0
    /* 🔴 2026-11-12：批量预生成后，拖动/暂停/重播必须把"备到第几秒"一起作废，
     *   否则旧位置的 30 秒池子会把新位置挡在门外，永远不补货。 */
    pf.generatedUntil = 0
    pf.lastBatchKey = ''
    pf.lastBatchAt = 0
    pf.nextLineAt = 0
    pf.lastJitBeatId = ''
    pf.lastJitAt = 0
    pf.lastFiltered = ''
    pf.lastError = ''
    pf.blockedUntil = at + Math.max(0, Number(opt.blockMs) || 0)
    const gen = pf.currentGen
    pf.currentGen = null
    pf.inFlight = false
    if (gen) {
      gen.cancelled = true
      try { gen.ac?.abort?.() } catch { }
    }
    const jit = pf.currentJit
    pf.currentJit = null
    pf.jitBusy = false
    if (jit) jit.cancelled = true
    pf.lastInvalidation = {
      reason,
      at,
      epoch: pf.epoch,
      from: Number.isFinite(Number(opt.from)) ? Number(opt.from) : undefined,
      to: Number.isFinite(Number(opt.to)) ? Number(opt.to) : undefined,
      dropped: droppedNow,
    }
    pf.lastDiscard = 'invalidated:' + reason
    return pf.lastInvalidation
  }

  const setAnchor = (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    if (!pid) return { ok: false, error: '先选一部片子' }
    const sec = Number(opt.sec)
    if (!Number.isFinite(sec) || sec < 0) return { ok: false, error: '时间码不对' }
    settings.anchorSec = sec
    settings.anchorAt = now()
    settings.anchorFile = String(opt.file || '')
    settings.anchorId = pid
    saveSettings()
    const p = store.get(TYPE, pid)
    if (p) { p.progress = { ...(p.progress || {}), currentQuest: formatTimecode(sec), notes: '锚点 ' + formatTimecode(sec) }; store.save(TYPE, p) }
    return { ok: true, anchor: formatTimecode(sec), estimated: true }
  }

  const notePosition = (p) => {
    const at = now()
    const rawSec = p?.sec
    const sec = (rawSec === null || rawSec === undefined || rawSec === '') ? NaN : Number(rawSec)
    if (Number.isFinite(sec)) {
      const current = Math.max(0, sec)
      const prev = S.lastPos
      const nowPaused = Boolean(p?.paused)
      const wasPaused = Boolean(prev?.paused)
      /* 暂停/恢复是两次不同的“断点”：暂停立刻清空旧台词，恢复先等画面稳定再开口。 */
      if (nowPaused && !wasPaused) {
        S.lastPause = {
          at, from: Number.isFinite(Number(prev?.sec)) ? Number(prev.sec) : current,
          to: current, source: p?.source || '',
        }
        if (S.smart) {
          S.smart.epoch = Number(S.smart.epoch || 0) + 1
          S.smart.shownTexts = []
          S.smart.shieldEvents = {}
          S.smart.nextSpeakAt = 0
        }
        invalidatePerformance('pause', { from: prev?.sec, to: current, blockMs: 0 })
      } else if (!nowPaused && wasPaused) {
        S.lastResume = { at, from: Number(prev?.sec), to: current, source: p?.source || '' }
        if (S.performance) S.performance.blockedUntil = Math.max(Number(S.performance.blockedUntil || 0), at + 800)
      }
      if (prev && Number.isFinite(Number(prev.sec)) && (!nowPaused || (wasPaused && Math.abs(current - Number(prev.sec)) > 1.5))) {
        const elapsed = Math.max(0, at - Number(prev.at || at)) / 1000
        const delta = current - Number(prev.sec)
        /* 正常播放的 delta ≈ 经过时间；偏差很大才是拖动/跳转。
         * 2 倍速播放会故意放宽，避免把正常加速误判成 seek。
         * 小跨度回退也要算“重看这一小段”，不能等 >8 秒才反应。
         * 暂停中拖动进度条也要记下来；但“暂停那一拍”的旧位置不能当 seek。 */
        const pausedSeek = nowPaused && wasPaused && Math.abs(delta) > 1.5
        const bigJump = Math.abs(delta) > 8 && Math.abs(delta - elapsed) > Math.max(8, elapsed * 1.25)
        const rewound = delta < -1.5 && Math.abs(delta - elapsed) > Math.max(2.5, elapsed * 0.9)
        const skipped = delta > 1.5 && Math.abs(delta - elapsed) > Math.max(1.5, elapsed * 0.9)
        if (bigJump || rewound || skipped || pausedSeek) {
          const replayBack = delta < 0 && (current <= 3 || (Number(prev.sec) >= 60 && current <= 5))
          const reason = replayBack ? 'replay' : (bigJump ? 'seek' : (delta < 0 ? 'rewind' : 'skip'))
          const beforeEpoch = Number(S.performance?.epoch || 0)
          S.lastSeek = {
            from: Number(prev.sec), to: current, delta: Math.round(delta * 1000) / 1000,
            at, fromSource: prev.source || '', toSource: p.source || '', spoke: false,
            kind: reason, big: Boolean(bigJump), paused: Boolean(pausedSeek),
            generationEpoch: beforeEpoch + 1,
          }
          /* 跳到新位置：旧的弹幕/护体记录不能继续用。 */
          if (S.smart) {
            S.smart.epoch = Number(S.smart.epoch || 0) + 1
            S.smart.shownTexts = []
            S.smart.shieldEvents = {}
            S.smart.nextSpeakAt = 0
          }
          invalidatePerformance(reason, {
            from: prev.sec, to: current,
            blockMs: bigJump ? 1500 : 1000,
          })
          /* 首帧台词绑定抓帧时的播放位置：拖动/跳转后旧句必须作废，
           * 不能因为已经 sentAt 就再也不为新位置补首帧。 */
          try { resetFirstLine() } catch { }
        }
      }
      S.lastPos = {
        sec: current, source: p.source || '', estimated: Boolean(p.estimated), paused: nowPaused, at,
        videoKey: String(p.videoKey || ''), rect: p.rect || null,
      }
    }
    return p
  }

  /** 浏览器播放器时间（UIA 只读）→ 记一个精确时钟；页面不暴露控件时不会调用。 */
  const onPlayerTime = (p = {}) => {
    const sec = Number(p.sec)
    if (!Number.isFinite(sec)) return { ok: false, error: '播放器时间无效' }
    /* ⭐⭐ 2026-11-22 换片快检（主人：「我中途要是更换视频，你检测得到吗」）
     *   <video> 的**时长突变 / 进度归零**是最硬的第一手信号，700ms 就能看到。
     *   这里只举手"可疑"，真正的切流由 pumpStream 在 1 秒内完成 ——
     *   不再等 30 秒一次的认片拍，也不重跑建库流水线。 */
    try {
      const prev = S.playerClock || {}
      const prevDur = Number(prev.duration) || 0
      const newDur = Number(p.duration) || 0
      const prevSec = Number(prev.sec)
      const newSec = Number(p.sec)
      let reason = ''
      if (prevDur > 10 && newDur > 10 && Math.abs(newDur - prevDur) > Math.max(4, prevDur * 0.1)) reason = 'duration-changed'
      else if (Number.isFinite(prevSec) && prevSec > 8 && Number.isFinite(newSec) && newSec < 2) reason = 'time-reset'
      if (reason && S.currentId) S.switchSuspect = { at: now(), reason, fromDur: prevDur, toDur: newDur }
    } catch { }
    S.playerClock = {
      sec: Math.max(0, sec),
      duration: Math.max(0, Number(p.duration) || 0),
      paused: Boolean(p.paused),
      at: Number(p.at) || now(),
      hwnd: Number.isFinite(Number(p.hwnd)) ? Math.floor(Number(p.hwnd)) : 0,
      rectAt: p.videoRect ? now() : 0,
      videoRect: p.videoRect && Number(p.videoRect.w) >= 160 && Number(p.videoRect.h) >= 90
        ? {
            x: Math.round(Number(p.videoRect.x) || 0), y: Math.round(Number(p.videoRect.y) || 0),
            w: Math.round(Number(p.videoRect.w) || 0), h: Math.round(Number(p.videoRect.h) || 0),
          }
        : null,
    }
    try { position() } catch { }
    return { ok: true, playerClock: { ...S.playerClock } }
  }

  /** Windows 媒体会话（SMTC）：真实播放头 + 标题 + 暂停状态，只读。
   *  比 UIA 播放器控制栏可靠：控制栏会自动隐藏，SMTC 不会。 */
  const onSmtc = (p = {}) => {
    /* 🔴 2026-11-22 真机实测（B站连播推荐）：Edge 里**同时有多个媒体会话**
     *   （主视频 + 连播推荐的下一个 + 预载）⇒ 随便挑一个 = 播放头是另一片的
     *   ⇒ 时间轴整体错位（弹幕说的和画面不是一个片）。
     *   ⇒ 现在按**当前档案的片名**挑最匹配的那个；
     *   挑不到就退回「正在播放 + 时长最接近档案时长」的那个。 */
    const sessions = Array.isArray(p.smtcs) && p.smtcs.length
      ? p.smtcs
      : (Number.isFinite(Number(p.sec)) ? [p] : [])
    const norm = (s) => ({
      app: String(s?.app || '').slice(0, 120),
      title: String(s?.title || '').slice(0, 400),
      sec: Math.max(0, Number(s?.sec) || 0),
      duration: Math.max(0, Number(s?.duration) || 0),
      status: String(s?.status || ''),
      at: Number(s?.at) || now(),
      lastUpdatedAt: Number(s?.lastUpdatedAt) || 0,
    })
    const curProfile = S.currentId ? store.get(TYPE, S.currentId) : null
    const curName = String(curProfile?.name || curProfile?.movie?.title || '')
    const idxDur = Number(indexOf(curProfile?.id || S.currentId)?.meta?.durationSec) || 0
    /* 🔴🔴 2026-11-22 真机实测（B站连播，主人 Edge）：
     *   Edge 里同时有两个媒体会话 —— **屏幕上那一片**（UIA 读到的 16→175 单调递增）
     *   和 **另一个会话**（另一片，进度 3→49 独立递增）。
     *   标题/时长都可能判不出来（标题滞后、时长接近）⇒ 挑到哪个全看运气
     *   ⇒ 播放头在 87 秒和 18 秒之间来回跳 ⇒ 弹幕整体错位。
     *
     *   ⇒ 用**连续性**当硬判据：**屏幕上那一片的会话，进度必须从上次 UIA 读数接着走**
     *     （|s.sec - 上次UIA| 很小）；另一个片的进度跟它毫无关系。
     *   ⇒ 这比标题/时长都可靠：标题会滞后、时长会接近，但**进度是连续的**。 */
    const lastUiaSec = Number(S.lastUiaSec)
    const haveUia = Number.isFinite(lastUiaSec) && lastUiaSec >= 0
    let best = null
    let bestScore = -1
    for (const raw of sessions) {
      const s = norm(raw)
      if (!(s.sec >= 0)) continue
      /* ⚠️🔴 2026-11-22 真机实测：SMTC 的 `sec` 是**上次更新时的位置快照**，
       *   真实位置 = sec + (now - lastUpdatedAt)。
       *   连续性判据必须拿**外推后的**位置比，否则跟 UIA 读数差一大截
       *   ⇒ 把正确的会话判成"不连续" ⇒ 挑错会话（实测进度在 54 秒和 29 秒之间乱跳）。
       *   ⇒ 这里先外推，并把 lastUpdatedAt 对齐成 now（上层就不会再外推一次）。 */
      const playingS = String(s.status || 'Playing') === 'Playing'
      const baseAt = Number(s.lastUpdatedAt || s.at || 0)
      const liveSec = s.sec + (playingS && baseAt ? Math.max(0, now() - baseAt) / 1000 : 0)
      s.sec = liveSec
      s.lastUpdatedAt = now()
      let score = 0
      if (curName && titleCompatible(s.title, curName)) score += 100
      if (String(s.status) === 'Playing') score += 30
      /* 时长接近档案时长 ⇒ 更可能是同一部片（B站连播推荐的下一片时长不同）。
       * ⚠️ 实测：**SMTC 的标题会滞后**（Edge 已换片，标题还是上一片），
       *   但**时长是准的** ⇒ 时长匹配才是硬判据，标题只能加分。 */
      if (idxDur > 0 && s.duration > 0) {
        const diff = Math.abs(s.duration - idxDur)
        if (diff <= Math.max(3, idxDur * 0.05)) score += 120
        else if (diff <= Math.max(15, idxDur * 0.2)) score += 40
        else score -= 60
      }
      /* 进度连续性（最强的判据，见上）。 */
      if (haveUia) {
        const gap = Math.abs(s.sec - lastUiaSec)
        if (gap <= 6) score += 200
        else if (gap <= 20) score += 90
        else if (gap <= 60) score += 20
        else score -= 80
      }
      if (score > bestScore) { bestScore = score; best = s }
    }
    if (!best) return { ok: false, error: '没有可用的媒体会话' }
    S.smtc = best
    S.smtcSessions = sessions.map(norm)
    try { position() } catch { }
    return { ok: true, smtc: { ...S.smtc }, picked: bestScore }
  }

  /** UIA 只读到视频矩形（控制栏隐藏/时间没读到时也要更新，供画面采集用）。 */
  const onVideoRect = (p = {}) => {
    const r = p.videoRect || p
    const w = Number(r?.w), h = Number(r?.h)
    if (!(w >= 160) || !(h >= 90)) return { ok: false, error: '视频矩形无效' }
    const prev = S.playerClock && typeof S.playerClock === 'object' ? S.playerClock : {}
    S.playerClock = {
      sec: Number.isFinite(Number(prev.sec)) ? Number(prev.sec) : NaN,
      duration: Math.max(0, Number(prev.duration) || 0),
      paused: Boolean(prev.paused),
      at: Number(prev.at) || 0,
      hwnd: Number.isFinite(Number(p.hwnd)) ? Math.floor(Number(p.hwnd)) : Number(prev.hwnd) || 0,
      rectAt: now(),
      videoRect: {
        x: Math.round(Number(r.x) || 0), y: Math.round(Number(r.y) || 0),
        w: Math.round(w), h: Math.round(h),
      },
    }
    /* 🔴🔴 2026-11-22 真机实测（主人的 Edge）：浏览器会弹一个模态的**权限提示**
     *   （「允许/阻止」），它**画在播放器上面**：
     *     ① 它进截屏 ⇒ 桌宠看到的是弹窗不是画面（宠物就说「画面被遮挡，看不全」）；
     *     ② 它吃掉所有点击/按键 ⇒ 播放器控制栏根本不显形 ⇒ **站点的弹幕开关点不到**。
     *   ⇒ 看到它就赶紧关掉（优先「阻止」，最安全）。 */
    if (p.blocker) void dismissBlockingDialog()
    return { ok: true, videoRect: { ...S.playerClock.videoRect } }
  }

  /** 关掉盖在画面上的浏览器权限弹窗（UIA Invoke，不猜坐标）。 */
  const dismissBlockingDialog = async () => {
    const last = Number(S.lastDismissAt || 0)
    if (last && now() - last < 8000) return
    S.lastDismissAt = now()
    try {
      const r = await runDismissDialog({
        pluginDir: deps.pluginDir,
        /* 🔴 2026-11-22：必须给播放器矩形 —— 否则会点到 Edge 窗口自己的关闭按钮
         *   （实测：把主人的浏览器整个关掉了）。 */
        videoRect: S.playerClock?.videoRect || null,
      })
      if (r?.ok) {
        S.lastDismiss = { at: now(), action: r.action, name: r.name }
        log('关掉了盖在画面上的权限弹窗：' + String(r.name || ''))
      }
    } catch { /* 关不掉就算了，不影响陪看 */ }
  }

  const position = () => {
    /* 浏览器只读桥读到 video.currentTime 时最准（15 秒内有效） */
    const b = S.bridge
    if (b && b.ok && b.hasVideo !== false && Number.isFinite(Number(b.currentTime)) && now() - Number(b.at || 0) < 15_000) {
      return notePosition({
        sec: Math.max(0, Number(b.currentTime)), durationSec: Number(b.duration) || 0,
        paused: Boolean(b.paused), source: 'browser-cdp', estimated: false,
        videoKey: String(b.videoKey || ''), rect: b.rect || null,
      })
    }
    /* UIA 读到播放器控制栏的 current / duration：B站/YouTube 网页视频都能用，不需要 CDP。 */
    const pc = S.playerClock
    const srcSite = String(S.lastSource?.site || '')
    const browserProc = /(msedge|chrome|firefox|brave|opera|vivaldi)/i.test(String(S.lastWindow?.proc || ''))
    if (pc && Number.isFinite(Number(pc.sec)) && (srcSite === 'bilibili' || srcSite === 'youtube' || browserProc)) {
      const ageSec = Math.max(0, (now() - Number(pc.at || now())) / 1000)
      /* 暂停状态只在刚采样到的 8 秒内算数：播放器控制栏自动隐藏后 UIA 读不到时间，
       * 不能把最后一次"暂停"当成永久暂停。 */
      const pauseFresh = Boolean(pc.paused) && ageSec <= 8
      /* 🔴🔴 2026-11-12 主人：「你都能预加载抽帧看电影或视频了，你为什么还是语音说话，
       *   弹出来的弹幕还是几秒之前的内容呢？」
       *
       * ## 真因（这条就是"几秒之前"的来源之一）
       *   原来是 `ageSec <= 1800`（**30 分钟**都算有效），然后拿
       *   `pc.sec + ageSec` 当当前播放位置。
       *   可 UIA 读的是**播放器控制栏**，控制栏会自动隐藏 —— 一旦隐藏就再也读不到新值，
       *   代码却一直用"上次读数 + 流逝时间"往后外推。
       *   ⇒ 你拖动进度条 / 暂停过 / 切过窗口，外推出来的位置和你真实看到的位置
       *     能差几秒到几十秒。她以为你在第 N 秒，其实你已经在第 N+8 秒。
       *
       * ## 修法
       *   只信 **3 秒内**的读数（控制栏还在、读数还是新的）；
       *   更老的读数直接作废，走下一级来源（标题时间码 / anchor）或干脆不发。
       *   ⚠️ 宁可不发，也不发"几秒前的内容" —— 那是最伤陪伴感的。 */
      const UIA_FRESH_SEC = 3
      if (pauseFresh || ageSec <= UIA_FRESH_SEC) {
        const sec = pauseFresh ? pc.sec : pc.sec + ageSec
        const dur = Number(pc.duration) || 0
        /* 🔴 2026-11-22：记下这个读数 —— SMTC 挑会话时用它做**进度连续性**判据
         *   （Edge 里同时有多个媒体会话，标题会滞后、时长会接近，只有进度连续性可靠）。 */
        S.lastUiaSec = sec
        S.lastUiaAt = now()
        return notePosition({
          sec: dur > 0 ? Math.min(sec, dur) : sec,
          durationSec: dur,
          paused: pauseFresh,
          source: 'browser-uia',
          estimated: false,
        })
      }
    }
    /* Windows 媒体会话：UIA 控制栏读不到时用它补位（只读）。
     * ⚠️ SMTC 的 Position 可能是“上次更新时间点”的快照，必须配合 LastUpdatedTime 外推；
     *    不能直接把它当实时值。
     *
     * 🔴🔴 2026-11-22 真机实测（B站**连播**）：换片那一瞬间，
     *   浏览器已经在播新片，但**当前档案还是上一片** ⇒ SMTC 标题跟档案对不上
     *   ⇒ 这里直接 return null ⇒ **播放头读不到** ⇒ 弹幕全停（pos=—）。
     *   实测连播时连着几分钟 pos 全是空的。
     *
     *   ⇒ 现在：**标题对不上时，仍然信 SMTC 的播放头**（它就是浏览器正在播的那一个，
     *     无论我们认到的是哪一片），但**标记来源**让上层知道「档案可能过期了」，
     *     上层据此触发重新认片。
     *   ⚠️ 绝不能因为标题对不上就丢弃位置：宁可位置对、档案旧（会自动重认），
     *     也不要位置空（弹幕全停）。 */
    const sm = S.smtc
    if (isBrowserSmtc(sm) && sm.title && Number.isFinite(Number(sm.sec))
      && now() - Number(sm.at || 0) < 5000
      && String(sm.status || '') !== 'Stopped' && String(sm.status || '') !== 'Closed') {
      const curProfile = S.currentId ? store.get(TYPE, S.currentId) : null
      const curName = String(curProfile?.name || curProfile?.movie?.title || '')
      const matches = !curName || titleCompatible(sm.title, curName)
      const playing = String(sm.status || 'Playing') === 'Playing'
      const baseAt = Number(sm.lastUpdatedAt || sm.at || 0)
      const sec = Math.max(0, Number(sm.sec) + (playing ? Math.max(0, now() - baseAt) / 1000 : 0))
      const dur = Number(sm.duration) || 0
      /* 标题对不上 ⇒ 连播换片了：记下来，让自动认片尽快跟上。 */
      if (!matches) {
        S.smtcTitleMismatch = { at: now(), title: String(sm.title || '').slice(0, 120), profile: curName.slice(0, 120) }
      } else {
        S.smtcTitleMismatch = null
      }
      return notePosition({
        sec: dur > 0 ? Math.min(sec, dur) : sec,
        durationSec: dur,
        paused: !playing,
        source: matches ? 'windows-smtc' : 'windows-smtc-switching',
        estimated: false,
        videoTitle: String(sm.title || '').slice(0, 200),
      })
    }
    const t = timecodeFromTitle(S.lastWindow?.title || '')
    if (t !== null) return notePosition({ sec: t, source: 'player-title', estimated: false })
    if (settings.anchorSec > 0 && settings.anchorAt > 0 && settings.anchorId && settings.anchorId === S.currentId) {
      const curProfile = S.currentId ? store.get(TYPE, S.currentId) : null
      const curFile = String(curProfile?.movie?.file || S.lastWindow?.file || '')
      const sameFile = !settings.anchorFile || !curFile || settings.anchorFile === curFile
      if (sameFile) {
        return notePosition({
          sec: settings.anchorSec + (now() - settings.anchorAt) / 1000,
          source: 'anchor', estimated: true,
        })
      }
    }
    /* 没有 CDP / 播放器时间码时的兜底：从开始陪看起计时。
     * 这只能用于“从头开始看”的常见情况；暂停/拖动无法精确，面板会标 estimated。 */
    if (S.playStartAt > 0 && S.currentId) {
      const curProfile = S.currentId ? store.get(TYPE, S.currentId) : null
      const dur = Number(curProfile?.movie?.durationSec || S.lastSource?.durationSec || 0)
      const elapsed = Math.max(0, (now() - S.playStartAt) / 1000)
      /* 会话时钟已经超过片长：多半是上一场留下的旧时钟。清掉它，让 smartTick
       * 用一次“探针 T2”重新确认开播，而不是永远卡在影片结束之后。 */
      if (dur > 0 && elapsed > dur + 3) {
        S.playStartAt = 0
        S.lastPos = { sec: null, source: 'session-clock-expired', estimated: true, paused: false, at: now() }
        return { sec: null, source: 'session-clock-expired', estimated: true, paused: false }
      }
      return notePosition({ sec: elapsed, source: 'session-clock', estimated: true })
    }
    /* 🔴 2026-11-12：UIA 控制栏自动隐藏后读不到进度时，以前直接 unknown ⇒ 表演泵停，
     *   屏幕就断流。用"最后一次可信位置 + 流逝时间"外推，标 estimated。
     *   只在 3 分钟内、且确实在视频里时用；拖动/暂停会由 notePosition 的 delta 检测作废旧值。 */
    if (S.lastPos && Number.isFinite(Number(S.lastPos.sec))
      && String(S.lastPos.source || '') !== 'unknown'
      && now() - Number(S.lastPos.at || 0) < 180_000
      && (!S.liveScene || S.liveScene === 'video')) {
      const curProfile = S.currentId ? store.get(TYPE, S.currentId) : null
      const dur = Number(curProfile?.movie?.durationSec || S.lastSource?.durationSec || 0)
      const sec = Number(S.lastPos.sec) + (now() - Number(S.lastPos.at || now())) / 1000
      return notePosition({
        sec: dur > 0 ? Math.min(sec, dur) : sec,
        source: 'last-pos-clock', estimated: true, paused: false,
      })
    }
    return notePosition({ sec: null, source: 'unknown', estimated: true })
  }

  /* 首帧快线的位置：UIA 有时在换片第一拍读到 0/空，不能拿 0 去取片头那句，
   * 否则整句会被 pumpFirstLine 判定“漂移>8秒”作废，看起来就是新视频很久没弹幕。 */
  const firstLinePositionSec = () => {
    try {
      const p = position()
      let sec = Number(p?.sec)
      const source = String(p?.source || '')
      /* session-clock / unknown 是“估算”不是播放器真实时间；首帧拿它会在
       * 刚打开/续播时把 0 当成片头，随后真实播放头到 400 多秒就被漂移闸丢掉。 */
      const trusted = source === 'browser-cdp' || source === 'browser-uia' || source === 'windows-smtc'
      if (trusted && Number.isFinite(sec)) return Math.max(0, sec)
      const sm = Number(S.smtc?.sec)
      if (Number.isFinite(sm)) return Math.max(0, sm)
      const pc = Number(S.playerClock?.sec)
      if (Number.isFinite(pc) && Number(S.playerClock?.duration) > 0) return Math.max(0, pc)
      return NaN
    } catch { return NaN }
  }

  /* ══════════════════════════════════════════════════════════════════
     ⭐⭐ 2026-11-04 智能弹幕：事件记忆 + T0 本地级联 + T2 事件边界 + ComVi 编排
     ══════════════════════════════════════════════════════════════════ */

  /** 索引变了才重建事件；同一部片反复 tick 不重复算。 */
  const ensureEventMemory = (idx) => {
    if (!idx) return S.eventMemory
    const key = `${String(S.currentId || '')}:${idx.builtAt || idx.meta?.indexedAt || idx.counts?.segments || ''}`
    if (S.eventKey === key) return S.eventMemory
    S.eventKey = key
    S.eventMemory.reset()
    S.eventMemory.ingest(eventsFromIndex(idx), 0)
    return S.eventMemory
  }

  /** T0 本地级联：只读 metrics，做亮度/帧差/音量/切点判断，不调模型。 */
  const ingestT0Signal = (obs, atSec) => {
    if (!settings.liveOn || !settings.smartOn) return null
    if (!Number.isFinite(Number(atSec))) return null
    const t = now()
    if (t - Number(S.t0.lastSampleAt || 0) < Math.max(500, Number(settings.t0EverySec) * 1000)) return null
    S.t0.lastSampleAt = t
    const m = obs?.metrics && typeof obs.metrics === 'object' ? obs.metrics : (obs && typeof obs === 'object' ? obs : {})
    /* 画面有明显变化时，之前的低价值缓存尽快失效（黑屏→开始播放）。 */
    if (Number(m.delta) > 8) {
      try { S.eventMemory.clearLowValue() } catch { }
    }
    const c = classifyT0Sample({
      luma: m.luma, delta: m.delta, darkRatio: m.darkRatio,
      rms: m.rms, cutRate: m.cutRate, at: atSec,
    })
    S.t0.last = { ...c, at: t }
    if (!c.ok) return null
    S.t0.samples++
    /* 普通/高能画面出现 ⇒ 之前的“黑屏/加载”低价值缓存作废。
     * 但暗画面本身（黑屏、加载中）不算“开始播放”：不能每 2 秒把 lowValue 又清掉，
     * 否则黑屏会每隔 25 秒就烧一次 T2。 */
    if (c.type !== 'dark' || Number(m.delta) > 8) {
      try { S.eventMemory.clearLowValue() } catch { }
    }
    const near = S.eventMemory.all().some((e) => Math.abs(Number(e.t0) - atSec) < 3 && e.type === c.type)
    if (near) return null
    const ev = {
      id: `t0-live-${Math.round(atSec)}`,
      type: c.type,
      kind: c.type === 'action' ? 'dense' : (c.type === 'dark' ? 'dark' : 'loud'),
      t0: Math.max(0, atSec - 1),
      t1: atSec + 5,
      tags: c.tags,
      importance: c.importance,
      confidence: c.confidence,
      evidence: c.evidence,
      source: 't0-live',
      label: '',
      note: '',
      danmaku: [],
      effect: null,
    }
    S.eventMemory.ingest([ev], t)
    return ev
  }

  const canRunT2 = () => {
    if (!settings.liveOn || !settings.smartOn || settings.quiet) return false
    if (S.smart.t2Busy) return false
    if (S.smart.t2Count >= Math.max(0, Number(settings.smartPerMovie) || 0)) return false
    const t = now()
    S.smart.t2Calls = (Array.isArray(S.smart.t2Calls) ? S.smart.t2Calls : []).filter((x) => t - Number(x) < 60_000)
    if (S.smart.t2Calls.length >= Math.max(1, Number(settings.smartPerMinute) || 1)) return false
    if (t - Number(S.smart.lastT2At || 0) < Math.max(5, Number(settings.smartGapSec) || 20) * 1000) return false
    return true
  }

  /** 找当前/马上要开始的、值得 T2 看一眼的事件。 */
  const t2DueEvent = (atSec) => {
    const em = S.eventMemory.at(atSec)
    const ev = em.current || (em.next && Number(em.next.t0) - atSec <= 4 ? em.next : null)
    if (!ev) return null
    if (ev.type === 'quiet') return null
    if (ev.t2At && now() - Number(ev.t2At) < 25_000) return null
    /* 黑屏/加载/菜单这类低价值画面：别每 25 秒烧一次模型，等本地信号变化或 2 分钟后再看。 */
    if (ev.lowValue && now() - Number(ev.t2At) < 120_000) return null
    if (!canRunT2()) return null
    return ev
  }

  /** 这一拍有没有画面依据（label / note / evidence 任一有就算有）。
   *  ⭐ 2026-11-20：没有画面依据时，表演层走"陪看模式"（不许描述画面）。 */
  const hasVisualInfo = (beat = {}) => {
    if (!beat) return false
    return Boolean(String(beat.label || beat.note || beat.evidence || '').trim())
  }

  /* ══════════════════════════════════════════════════════════════════
     ⭐⭐ 2026-11-04 活人表演层
     ------------------------------------------------------------------
     预处理只把索引段标成 label/note（“她看过”），不生成台词。
     播放时：beat → 人格/情绪/冲动 → 文本模型即兴 → 队列按人的节奏发。
     这样既不是每段实时看图，也不是把提前写好的台词念出来。
     ══════════════════════════════════════════════════════════════════ */

  /** 作品级文字信息：用来校正 T2 对画面的理解，不拿来编画面。 */
  const workInfoOf = (idx) => {
    const meta = idx?.meta && typeof idx.meta === 'object' ? idx.meta : {}
    return {
      title: String(meta.title || '').slice(0, 160),
      creator: String(meta.creator || '').slice(0, 80),
      description: String(meta.description || '').slice(0, 260),
    }
  }

  const performanceKnowledgeKey = (idx) => {
    const labeledNow = (idx?.segments || []).filter((s) => Boolean(s.label || s.note)).length
    const noteChars = (idx?.cells || []).reduce((n, c) => n + String(c?.note || '').length, 0)
      + (idx?.segments || []).reduce((n, s) => n + String(s?.note || '').length, 0)
    const meta = S.bridge?.metadata || {}
    return `${String(S.currentId || '')}:${idx?.builtAt || idx?.meta?.indexedAt || ''}:${idx?.counts?.segments || 0}:${labeledNow}:${noteChars}:${Number(idx?.meta?.cellsVersion) || 0}:${meta.author || ''}:${meta.ogDescription || ''}:${Number(settings.performanceBeatSec) || 3}:${(idx?.audience || []).length}`
  }

  /** 由索引生成 beat 表；label/note 已经由拼图预处理写好。 */
  const ensurePerformanceKnowledge = (idx) => {
    if (!idx) return S.performance.knowledge
    const key = performanceKnowledgeKey(idx)
    if (S.performance.knowledgeKey === key && S.performance.knowledge) return S.performance.knowledge
    const liveMeta = S.bridge?.metadata ? {
      title: S.bridge.metadata.ogTitle || S.bridge.metadata.jsonLdName || S.bridge.metadata.pageTitle || '',
      creator: S.bridge.metadata.author || '',
      description: S.bridge.metadata.ogDescription || S.bridge.metadata.description || S.bridge.metadata.jsonLdDescription || '',
    } : null
    S.performance.knowledge = buildMovieKnowledge(idx, {
      maxBeatSec: Math.max(2.5, Math.min(3, Number(settings.performanceBeatSec) || 3)),
      liveMeta,
    })
    S.performance.knowledgeKey = key
    return S.performance.knowledge
  }

  /** 旧索引/只有粗图的索引需要补真实帧或当前窗口细图。 */
  const needsTrueFrameRefresh = (idx) => {
    if (!idx || idx.mode !== 'snapshot') return false
    const provider = String(idx.meta?.provider || '')
    if (provider === 'bilibili') return Number(idx.meta?.framesVersion || 0) < 1
    if (provider === 'generic' || provider === 'generic-frames' || provider === 'direct-frames' || provider === 'browser-frames') {
      const oldKey = String(idx.meta?.videoKey || '')
      const curKey = String(S.bridge?.videoKey || '')
      const switched = Boolean(oldKey && curKey && oldKey !== curKey)
      if (Number(idx.meta?.framesVersion || 0) < 2) {
        /* 已知这个播放器不让人 seek（腾讯广告就是这样）：别每 45 秒重试一次，
         * 只有换了视频（广告播完、正片开始）才值得再试。 */
        if (idx.meta?.seekRejected === true && !switched) return false
        return true
      }
      /* 🔴 广告播完、正片换人：<video> 的身份变了 ⇒ 旧帧说的不是现在这一段。 */
      return switched
    }
    return false
  }

  /** 通用片源预扫前置条件：直链随时可扫；浏览器帧必须暂停；
   *  2026-11-23：UIA 视频矩形新鲜时允许“边播边截屏”——live-screen 连拍
   *  不 seek、不暂停，正好解决腾讯/爱奇艺/普通网页没有 CDP 时永远排不上标注。 */
  const canGenericPreScan = (idx) => {
    const provider = String(idx?.meta?.provider || '')
    if (!(provider === 'generic' || provider === 'generic-frames' || provider === 'direct-frames' || provider === 'browser-frames')) return true
    /* ⭐ 2026-11-23：索引本来就是官方流抽帧（direct-frames）时，预扫不需要
     * 浏览器当前视频矩形 —— 它可以直接用同一条官方流重建拼图来标注。
     * 否则腾讯在后台/控制栏隐藏时永远不预扫，knowledge 永远 labeled=0，
     * 弹幕库会空着（真机：index ready 但 bank/bank beats=0）。 */
    const frameSource = String(idx?.meta?.frameSource || '')
    if (provider === 'generic-frames' && frameSource === 'direct-frames') return true
    const b = S.bridge || {}
    if (String(b.srcKind || '') === 'http' && b.srcKey) return true
    const pc = S.playerClock || {}
    const rectFresh = Boolean(pc.videoRect && now() - Number(pc.rectAt || pc.at || 0) < 15_000)
    return b.paused === true || pc.paused === true || rectFresh
  }

  /** 没有预处理标注、或旧索引只有 6–10 字标签时，自动补一次拼图识别。
   *  只在智能弹幕/电影陪伴开着时跑；主人不用点面板。 */
  const maybeKickKnowledgeScan = (idx) => {
    if (!settings.knowledgeOn || !settings.smartOn || !settings.liveOn) return null
    if (!deps.askModel || typeof deps.askModel !== 'function') return null
    /* 🔴 2026-11-12 主人：「你都能预加载抽帧看电影或视频了，为什么弹出来的弹幕还是几秒之前的内容？」
     *
     * ## 这里原来挡掉了 live 索引
     *   `if (!idx || S.sheetJob || idx.mode === 'live') return null`
     *   ⇒ 边看边建的临时索引（mode='live'）**永远走不到拼图标注**
     *   ⇒ 那部片就永远没有预标注 ⇒ 播放时只能靠实时 T2 看图
     *   ⇒ 实时看图要 3~6 秒，出来时画面已经过去 ⇒ **弹幕就是"几秒前的内容"**。
     *
     * ## 修法
     *   允许 live 索引也标注（标注结果照常写回索引；live 索引本来也会落盘）。
     *   这样第一次看可能来不及（边看边标），**第二次看就是完整预标注**，
     *   弹幕能按时间点精准铺开 —— 又准又多。
     *   ⚠️ 仍然受 `knowledgeKickTries`（最多 2 次/场）和 `maxSheets` 限制，不会烧爆。 */
    if (!idx || S.sheetJob) {
      /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
       *   **旧片的标注任务卡住，会把新片一起卡死** ——
       *   真机实测：一张拼图的标注调用挂了 10 分钟（没超时），
       *   sheetJob 一直被占着 ⇒ `if (S.sheetJob) return null`
       *   ⇒ 新片/重试永远排不上队 ⇒ labeled 永远 0 ⇒ 整场没弹幕。
       *
       *   ⇒ 现在加一道**看门狗**：标注任务超过 3 分钟还没动静，就当它死了，
       *      把它撤掉（后台那个调用有 100 秒硬超时，会自己收尾），
       *      这样新片能立刻排上队。
       *   ⚠️ 只在**它是别的片**的时候撤；自己片的标注让它好好跑完。 */
      if (S.sheetJob && String(S.sheetJob.id || '') !== String(idx && idx.id || S.currentId || '')) {
        const startedAt = Number(S.sheetJob.startedAt || 0)
        if (startedAt && now() - startedAt > 180_000) {
          try { S.sheetJob.cancelled = true } catch { }
          S.sheetJob = null
          S.lastSheetError = '上一部片的标注卡住了，已撤掉，重新排'
          log('[movie] ' + S.lastSheetError)
        }
        return null
      }
      return null
    }
    const k = ensurePerformanceKnowledge(idx)
    if (!k || !k.count) return null
    if (!canGenericPreScan(idx)) return null
    const stale = knowledgeNeedsRelabel(idx) || needsTrueFrameRefresh(idx)
    /* 旧版本索引（只有短标签）即使覆盖率够，也重标一次；新版就不再花钱重扫。 */
    if (k.ready && !stale) return null
    if (k.cellsCount > 0 && !stale) return null
    if (S.performance.knowledgeKickAt && now() - S.performance.knowledgeKickAt < 45_000) return null
    /* 自动重标最多试 4 次/场：模型/接口坏了就停，不整场反复烧钱；换片会重置。
     * 🔴 2026-11-20：原来只试 2 次 —— 实机换片时第一次就「模型没回内容」，
     *   第二次失败后整场再没有标注 ⇒ 换片后一条弹幕都没有（dropped=65/sent=0）。
     *   放宽到 4 次，并把退避从 90 秒缩到 45 秒。
     * 🔴🔴 2026-11-27 真机根因（标注永远做不完、整场 0.45 条/秒）：
     *   次数用光后**永久放弃**，而 `k.ready=false` 让 needBuild 恒真 ⇒
     *   银行每拍重建、done 永远 0/866。次数耗光不是"模型坏了"，
     *   常常只是被换片/取消打断（实测 sheetJob 反复被取消，costs.sheet=0）。
     *   ⇒ 现在改成**按时间窗自愈**：次数用光后静默 10 分钟，
     *     之后重新给 4 次机会（一部两小时的片子不该因为前 4 次被打断就整场哑巴）。 */
    const kickTries = Number(S.performance.knowledgeKickTries || 0)
    if (kickTries >= 4) {
      const since = Number(S.performance.knowledgeKickAt || 0)
      const cooldown = 10 * 60_000
      if (!since || now() - since < cooldown) return null
      S.performance.knowledgeKickTries = 0
      log('[movie] 标注重试额度已恢复（上次尝试在 ' + Math.round((now() - since) / 1000) + ' 秒前）')
    }
    S.performance.knowledgeKickAt = now()
    S.performance.knowledgeKickTries = Number(S.performance.knowledgeKickTries || 0) + 1
    try {
      const r = startSheetScan({ id: S.currentId, limit: 240, auto: true })
      if (r && r.ok) log('预处理：自动给镜头做标注（播放时就不再逐段看图）')
      return r
    } catch (e) {
      S.performance.lastError = '预处理启动失败：' + String(e?.message || e)
      return null
    }
  }

  /** 电影表演层的出现方式：按密度混排，不按场景 kind 全部变成 pop。
   *  正常弹幕的主形态是**滚动**（B站默认），固定/弹出只是少数强调；
   *  以前 dark 段全 pop，整段台词会像从格子里一起蹦出来 = 主人说的「齐发」。 */
  const pickPerformanceForm = (item = {}, density = 'normal') => {
    if (settings.danmakuForm && settings.danmakuForm !== 'mix') return settings.danmakuForm
    const r = Math.random()
    const mix = density === 'shield'
      ? [0.45, 0.57, 0.69]   // scroll / top / bottom, 其余 pop
      : density === 'high'
        ? [0.52, 0.64, 0.76]
        : [0.72, 0.82, 0.92]
    if (r < mix[0]) return 'scroll'
    if (r < mix[1]) return 'top'
    if (r < mix[2]) return 'bottom'
    return 'pop'
  }

  /** 发一条队列里的台词；不生成，只负责“人的节奏”。 */
  const pumpPerformanceQueue = (atSec, opt = {}) => {
    if (!settings.performanceOn || !settings.smartOn || !settings.liveOn || settings.quiet) return null
    const pf = S.performance
    if (!pf || now() < Number(pf.blockedUntil || 0)) return null
    const q = pf.queue
    if (!Array.isArray(q) || !q.length) return null
    /* 画面指纹没跟上：这一拍先不发，等下一次 0.7 秒检查。
     * ⚠️ 2026-11-27：画面指纹闸已**降级为只记录不阻断**（见 visualGate 的注释），
     *   这里只保留"指纹还没跟上第一帧"的兜底，绝不因为"对不上"就整段停发。 */
    if (Number(S.visual.checks || 0) > 0) {
      if (visualBlockedNow()) { pf.lastDiscard = 'visual-blocked'; return null }
      /* 抓帧本身要 1–2 秒；抓帧期间 `visual.sec` 是上一帧的时间，
       * 不能拿它把整段发送判成 stale（真机表现为“一顿一顿”）。 */
      if (!S.visual.busy && Number.isFinite(Number(S.visual.sec))
        && Math.abs(Number(S.visual.sec) - atSec) > 2.5) {
        pf.lastDiscard = 'visual-stale'
        return null
      }
    }
    const t = now()
    if (t < Number(pf.nextLineAt || 0)) return null
    /* ⭐⭐ 2026-11-12：队列是**预生成的未来 30 秒**，不能像以前那样从队头 shift。
     *   以前 shift 到未来条目时 `isPerformanceItemCurrent` 会判 before-beat 直接丢，
     *   等于把预生成白扔掉。现在：
     *     · 过期/换片/拖动后的旧条目 → 删
     *     · 未来条目（还没到它的 beat） → 留着
     *     · 找到第一条正好落在当前 beat 窗口里的 → 发
     */
    let item = null
    let pick = -1
    /* 🔴 2026-11-20：最近说过的原句（90 秒内）不再说第二遍 ——
     *   实测同一句飘了两遍。挡的是**一模一样**，不挡"意思相近但不同"的。 */
    const saidRecently = new Set(
      (Array.isArray(pf.sentTexts) ? pf.sentTexts : [])
        .filter((x) => t - Number(x.at || 0) < 90_000)
        .map((x) => String(x.text || '')),
    )
    for (let i = 0; i < q.length; i++) {
      const it = q[i]
      const lineText = String(it.text || '')
      /* 反应层的「诶？」「好家伙」「啊这」本来就是弹幕里会反复出现的短句；
       * 90 秒原句闸只该挡**长句复读**，不能把整片反应层也挡空。
       * 短反应（≤8 个汉字/字母，且没有具体画面名词）允许重复。 */
      const plainLen = lineText.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').length
      const shortReaction = plainLen <= 8 && !/(穿|戴|拿|举|坐|站|跑|走|转|抬|伸|挥|笑|哭|红|蓝|绿|白|黑|黄|紫|粉|衬衫|衣服|裙|头发|眼睛|手|脸|门|车|桌|屏幕|画面|镜头|背景|字幕|房间|天空|海|山|树|猫|狗|鸟|花)/.test(lineText)
      if (it.expiresAt && t > Number(it.expiresAt)) {
        pf.dropped = Number(pf.dropped || 0) + 1
        pf.lastDiscard = 'expired'
        q.splice(i, 1); i--
        continue
      }
      /* 过期硬闸：dueSec 已经过去 0.6 秒以上的句子直接丢，绝不补放旧画面的话。
       * 旧值 1.2 秒足够跨过半个镜头，是“上一句飘到下一镜头”的来源之一。 */
      if (Number.isFinite(Number(it.dueSec)) && atSec - Number(it.dueSec) > 0.6) {
        pf.dropped = Number(pf.dropped || 0) + 1
        pf.lastDiscard = 'late'
        q.splice(i, 1); i--
        continue
      }
      if (Number.isFinite(Number(it.validTo)) && atSec > Number(it.validTo) + 0.2) {
        pf.dropped = Number(pf.dropped || 0) + 1
        pf.lastDiscard = 'validity'
        q.splice(i, 1); i--
        continue
      }
      if (saidRecently.has(lineText) && !shortReaction) {
        pf.dropped = Number(pf.dropped || 0) + 1
        pf.lastDiscard = 'repeat'
        q.splice(i, 1); i--
        continue
      }
      const fresh = isPerformanceItemCurrent(it, atSec, {
        epoch: pf.epoch, pid: S.currentId, paused: opt.paused === true,
      })
      if (!fresh.ok) {
        if (fresh.reason === 'before-beat') continue // 未来条目：留着，播到再发
        pf.dropped = Number(pf.dropped || 0) + 1
        pf.lastDiscard = fresh.reason
        q.splice(i, 1); i--
        continue
      }
      /* 当前这一刻已有画面指纹：不是这个镜头的句子不许上屏。 */
      if (Number(S.visual.checks || 0) > 0 && S.visual.shotId && it.beatId
        && String(it.beatId) !== String(S.visual.shotId)) {
        const due = Number(it.dueSec)
        if (Number.isFinite(due) && due <= atSec + 0.2) {
          pf.dropped = Number(pf.dropped || 0) + 1
          pf.lastDiscard = 'visual-shot'
          q.splice(i, 1); i--
        }
        continue
      }
      /* ⭐ 时间轴：还没到 dueSec 的台词先留着，不能提前放。 */
      if (Number.isFinite(Number(it.dueSec)) && Number(it.dueSec) > atSec + 0.25) continue
      item = it
      pick = i
      break
    }
    if (!item || pick < 0) return null
    q.splice(pick, 1)
    try { deps.ensureDanmakuLayer?.() } catch { }
    try {
      const dueAt = Date.now() + Math.max(0, (Number(item.dueSec ?? item.atSec ?? atSec) - atSec) * 1000)
      const meta = {
        source: item.source || 'movie-performance',
        eventId: item.beatId || '',
        eventType: item.kind || '',
        form: pickPerformanceForm(item, settings.danmakuDensity),
        density: settings.danmakuDensity,
        importance: item.importance ?? null,
        persona: item.persona || '',
        tone: item.tone || 'soft',
        energy: item.intensity ?? null,
        dueAt,
        maxAgeMs: 1200,
      }
      const ok = deps.queueDm?.(item.text, 'movie', meta)
      if (ok === false) return null
    } catch (e) {
      pf.lastError = '发台词失败：' + String(e?.message || e)
      return null
    }
    pf.sent++
    pf.lastLineAt = t
    pf.nextLineAt = t + lineGapMs(deps.persona?.() || {}, pf.mood, { density: settings.danmakuDensity })
    pf.sentAt = [...(pf.sentAt || []), t].filter((x) => t - Number(x) < 60_000)
    /* 🔴🔴 2026-11-20 主人：「看得我云里雾里的这弹幕」——
     *   实测同一句在几秒内**飘了两遍**（"臭主人，全绿了，该给本鱼上大白饭了吧？"×2）。
     *   原因：批次之间互不知道对方说了什么（recent 只带最近 24~30 条，且陪看模式
     *   内容高度雷同 ⇒ 相似度闸也拦不住）。
     *   ⇒ 这里加一道**发出侧**的闸：最近 90 秒说过的原句，不再说第二遍。
     *   （只挡**一模一样**的句子，不挡"意思相近但不同"的 —— 后者是正常弹幕。） */
    try {
      const recentTexts = Array.isArray(pf.sentTexts) ? pf.sentTexts : []
      pf.sentTexts = [...recentTexts, { text: String(item.text || ''), at: t, source: 'bank' }]
        .filter((x) => t - Number(x.at || 0) < 90_000)
        .slice(-120)
    } catch { }
    pf.lastDiscard = ''
    S.lastSpokeAt = t
    S.lastSpokeText = item.text
    S.smart.lastSpokeAt = t
    S.smart.lastSpokeText = item.text
    S.smart.shownTexts.push({ text: item.text, at: Number(atSec) || 0 })
    if (S.smart.shownTexts.length > 80) S.smart.shownTexts.splice(0, S.smart.shownTexts.length - 80)
    try { noteTaste(S.currentId, 'spoke') } catch { }
    return { ok: true, text: item.text, beatId: item.beatId, tone: item.tone }
  }

  /** 生成一批台词；只吃文本模型，不再看图。
   *
   * 🔴🔴 2026-11-12 主人：「我要的是每秒都有十几条新的弹幕」
   *   → **按批预生成**：一次给 8–12 个连续 beat（约 30 秒），每拍 26–40 句。
   *   播放时只从池子里按 beat 时间窗取，**0 延迟、0 调用**。
   *   逐拍生成永远追不上播放（生成 3–6 秒 vs 一拍 3 秒），这是"弹幕滞后"的根。
   */
  const runPerformanceGeneration = async (batchInput, atSec, p = {}) => {
    const beats = (Array.isArray(batchInput) ? batchInput : (batchInput ? [batchInput] : []))
      .filter((b) => b && b.id)
    const pf = S.performance
    if (!beats.length || !pf || pf.inFlight) return null
    if (!deps.askModel || typeof deps.askModel !== 'function') return null
    const llm = deps.getLlm?.()
    const route = deps.routeOf?.()
    if (!llm || !route) { pf.lastError = '文本模型没接上'; return null }
    const epoch = Number(pf.epoch || 0)
    const pid = String(S.currentId || '')
    const persona = deps.persona?.() || {}
    const density = settings.danmakuDensity || 'normal'
    const batchMode = beats.length > 1
    const first = beats[0]
    const recentForGen = [...pf.recentLines].slice(-30)
    const question = batchMode
      ? (beats.every((b) => Array.isArray(b.facts) && b.facts.length)
        ? buildShotBatchQuestion(beats, { persona, mood: pf.mood, recentLines: recentForGen, density })
        : buildPerformanceBatchQuestion(beats, {
          persona, mood: pf.mood, recentLines: recentForGen, density,
          work: workInfoOf(indexOf()),
        }))
      : buildPerformanceQuestion(first, {
        persona,
        mood: pf.mood,
        recentLines: recentForGen,
        density,
        factPack: buildFactPack(first),
        work: workInfoOf(indexOf()),
        owner: {
          paused: Boolean(p?.paused),
          justSeeked: Boolean(S.lastSeek && now() - Number(S.lastSeek.at || 0) < 4000),
        },
      })
    const gen = {
      id: ++pf.genSeq, epoch, pid, beatId: first.id, atSec: Number(atSec) || 0,
      batchKey: beats.map((b) => b.id).join(','), ac: null, cancelled: false,
      startedAt: now(),
    }
    pf.currentGen = gen
    pf.inFlight = true
    pf.calls++
    pf.lastQuestion = question.slice(0, 800)
    const ac = new AbortController()
    gen.ac = ac
    const timer = setTimeout(() => { try { ac.abort() } catch { } }, batchMode ? 45_000 : 15_000)
    const current = () => S.performance === pf && pf.currentGen === gen && !gen.cancelled
      && Number(pf.epoch || 0) === epoch && String(S.currentId || '') === pid
    try {
      const r = await deps.askModel({
        llm, route, text: question, history: [],
        maxTokens: batchMode ? 9000 : 1600,
        system: buildPerformanceSystem(persona, { density, batch: batchMode }),
        signal: ac.signal,
      })
      if (!current()) {
        if (S.performance === pf) pf.lastDiscard = 'stale-generation'
        return null
      }
      let parsed
      if (batchMode) {
        parsed = parsePerformanceBatchJson(r?.say || '', { maxPerBeat: 80 })
      } else {
        parsed = parsePerformanceJson(r?.say || '')
        /* askModel 会把 [[dm]] 行摘成 chats；模型不按 JSON 时也能接住。 */
        if (!parsed.ok && Array.isArray(r?.chats) && r.chats.length) {
          parsed = {
            ok: true, lines: r.chats, tone: 'soft', intensity: 0.45,
            expression: 'none', evidence: '', confidence: 0.55,
          }
        }
      }
      if (!parsed.ok) {
        pf.empty++
        pf.lastError = parsed.error || '模型没给可用台词'
        pf.lastBatchKey = ''   // 允许下一拍重试同一批
        return null
      }
      const byId = new Map(batchMode ? parsed.beats.map((g) => [String(g.id), g.items || g.lines]) : [])
      const allFresh = []
      let lastBeat = first
      for (const beat of beats) {
        const sourceLines = batchMode ? (byId.get(String(beat.id)) || []) : parsed.lines
        if (!sourceLines.length) continue
        const max = Math.min(
          targetLineCount(beat, persona, pf.mood, { density }),
          maxLinesForBeat(beat, persona, pf.mood, { density }),
        )
        const fresh = filterPerformanceLines(sourceLines, {
          beat, factPack: buildFactPack(beat), recentLines: recentForGen, max, density,
        })
        if (!fresh.length) continue
        const expiresAt = now() + 120_000
        const b0 = Number(beat.t0) || 0
        const b1 = Number(beat.t1) || (b0 + 3)
        const span = Math.max(0.12, b1 - b0)
        /* ⭐ 2026-11-12：每条弹幕带 dueSec（视频时间轴上的应出现时刻），
         *   不是整批一起塞。播放泵按 dueSec 一条一条放，和 DFM 的 time 字段同一思路。 */
        fresh.forEach((text, idx) => {
          const dueSec = b0 + span * ((idx + 0.5) / Math.max(1, fresh.length))
          pf.queue.push({
            text, beatId: beat.id, kind: beat.kind, importance: beat.importance,
            tone: parsed.tone, intensity: parsed.intensity, persona: persona.name || '',
            /* 🔴🔴 2026-11-20：这一拍**没有画面信息**时，生成的是"陪看模式"的台词
             *   （prompt 里明确不许描述画面）。这种台词**不可能声称画面事实**，
             *   所以不该因为"这一拍没画面"被事实闸丢掉 ——
             *   原来 verified=false ⇒ 整批被丢（实测 dropped=65 / sent=0），
             *   换片后她一句话都说不出来。
             *   ⚠️ 事实闸本身没放松：剧透/身份/关系/脏颜色/读心 照旧全挡
             *     （checkPerformanceLine 照跑）。这里只放开"必须有画面依据"这一条。 */
            verified: beat.verified !== false || !hasVisualInfo(beat),
            source: 'movie-primary',
            validFrom: b0, validTo: b1,
            expiresAt, atSec: b0, dueSec,
            beatT0: b0, beatT1: b1,
            epoch, pid, createdAt: now(),
          })
        })
        allFresh.push(...fresh)
        lastBeat = beat
      }
      if (allFresh.length && pf) {
        if (!pf.liveBeatIds || pf.liveBeatEpoch !== epoch) { pf.liveBeatIds = new Set(); pf.liveBeatEpoch = epoch }
        for (const b of beats) pf.liveBeatIds.add(String(b.id))
        if (pf.liveBeatIds.size > 800) pf.liveBeatIds = new Set([...pf.liveBeatIds].slice(-400))
      }
      if (!current()) {
        if (S.performance === pf) pf.lastDiscard = 'stale-generation'
        return null
      }
      if (!allFresh.length) {
        pf.empty++
        pf.lastFiltered = '模型台词没有画面锚点/在重复/为空，已丢弃'
        pf.lastError = ''
        pf.lastBatchKey = ''
        /* 排障用：把模型原始分组留在状态里（不含用户隐私；只是台词/画面锚点）。 */
        pf.lastParsed = { ...parsed, lines: [], rawBeats: (parsed.beats || []).slice(0, 2) }
        return null
      }
      pf.mood = updateMood(pf.mood, lastBeat, parsed)
      /* ⭐ 2026-11-10：这一拍的情绪 → 全局情绪（共情层）。 */
      try {
        const evKind = ownerEventOfBeat(lastBeat, parsed)
        if (evKind && Number(lastBeat.importance ?? 0) >= 0.5) {
          deps.onOwnerEvent?.({
            kind: evKind, confidence: 0.65,
            evidence: String(parsed.evidence || lastBeat.label || lastBeat.summary || '').slice(0, 80),
            intensity: Number(parsed.intensity) || undefined,
          })
        }
      } catch { }
      pf.recentLines.push(...allFresh)
      if (pf.recentLines.length > 120) pf.recentLines.splice(0, pf.recentLines.length - 120)
      /* 按视频时间轴排序，播放泵每次取最早一条。 */
      pf.queue.sort((a, b) => (Number(a.dueSec ?? a.atSec) || 0) - (Number(b.dueSec ?? b.atSec) || 0))
      if (pf.queue.length > 600) pf.queue.splice(0, pf.queue.length - 600)
      pf.generated += allFresh.length
      pf.lastBeatId = lastBeat.id
      pf.generatedUntil = Math.max(Number(pf.generatedUntil || 0), ...beats.map((b) => Number(b.t1) || 0))
      pf.lastGenAt = now()
      pf.lastParsed = { ...parsed, lines: allFresh.slice(0, 200) }
      pf.lastError = ''
      pf.lastFiltered = ''
      pf.lastDiscard = ''
      S.smart.lastT2Error = ''
      return { ok: true, lines: allFresh, parsed }
    } catch (e) {
      if (current()) {
        pf.lastError = '表演生成失败：' + String(e?.message || e).slice(0, 200)
        pf.lastBatchKey = ''
      }
      return null
    } finally {
      clearTimeout(timer)
      /* ⭐ 2026-11-20：记下这一轮生成的**真实耗时** ——
       *   模型慢时，台词到达时视频位置已经往前走了好几秒 ⇒ 整批被判
       *   'after-beat' 丢掉（实测 dropped=49 / sent=0）。
       *   ⇒ 下一轮按这个耗时**往前预生成**，台词才到得准。 */
      if (gen.startedAt) {
        const ms = now() - gen.startedAt
        /* 同时记在 hub 级（S.perfLatencyMs）—— 换片不清零，
         *   这样每换一部新片，第一批就能按真实耗时预生成。 */
        S.perfLatencyMs = Math.max(0, Math.min(120_000, ms))
        pf.lastGenMs = S.perfLatencyMs
      }
      if (pf.currentGen === gen) {
        pf.currentGen = null
        pf.inFlight = false
      }
    }
  }

  /**
   * B站预览图有时只覆盖前几秒（后面是黑填充），这段没有预处理标注。
   * 这时候才做一次“现场补课”：抓三帧、让 T2 看懂，并把结果写回索引，
   * 下次重看就有预处理了。它是兜底，不是常态；本地片/有预览的段不会走这里。
   */
  const maybeJitBeat = (beat, atSec) => {
    const pf = S.performance
    if (!beat || !pf) return null
    const t = now()
    /* ⚠️ 换片后新片的 pf.jitBusy 是 false，但旧片的现场抽帧可能还在跑。
     *   jitBusy 只该挡**同一片**的重复，不是全局互斥 ⇒ 用「同一拍 12 秒内不重复」这道闸。 */
    if (pf.jitBusy && pf.lastJitBeatId === beat.id && t - Number(pf.lastJitAt || 0) < 12_000) return null
    if (pf.lastJitBeatId === beat.id && t - Number(pf.lastJitAt || 0) < 12_000) return null
    const epoch = Number(pf.epoch || 0)
    const pid = String(S.currentId || '')
    /* 🔴🔴 2026-11-22 真机实测：模型一批要 **19 秒**（lastGenMs=18904）。
     *   如果等「播到这一拍」才抽帧，结果回来时画面早变了 ⇒ 描述张冠李戴 ⇒ 不敢发。
     *   ⇒ **提前抓**：提前 JIT_AHEAD 秒就抽，台词 dueSec 落在抽帧那一刻。
     *   抽的是「屏幕上的画面」，提前抓到的就是**那一刻的画面**（UIA 截的是当前帧）。
     *   ⚠️ 提前量要略大于模型耗时 ⇒ 用实测的 lastGenMs（换片不清零）。 */
    const measuredMs = Number(pf.lastGenMs || S.perfLatencyMs || 0)
    const aheadSec = measuredMs > 0
      ? Math.max(2, Math.min(30, measuredMs / 1000 + 2))
      : 0
    const jit = { id: ++pf.jitSeq, epoch, pid, beatId: beat.id, atSec: Number(atSec) || 0, cancelled: false }
    pf.currentJit = jit
    pf.lastJitBeatId = beat.id
    pf.lastJitAt = t
    pf.jitBusy = true
    /* 🔴🔴 2026-11-22 真机实测（B站**连播**）：原来 `current()` 要求 epoch 与 pid 都不变，
     *   换片/epoch 一变 ⇒ **在途的现场抽帧结果全部作废** ⇒ 连播时她一句画面话都说不出来
     *   （实测：抓帧成功 via=uia-screen-rect，但 lastT2 永远空）。
     *
     *   ⇒ 现在放宽：**只要「现在还在播这一拍附近」就认**，
     *   不再因为 epoch/pid 变了就整个丢掉。
     *   理由：现场抽帧看的就是**屏幕上那一帧**，它跟「档案是哪一片」无关 ——
     *   只要播放头还没跑过这一拍，描述就还是对的。
     *   ⚠️ 但**换片后**画面内容变了 ⇒ 用「这一拍还在不在当前播放位置附近」来兜底。 */
    const current = () => {
      if (jit.cancelled) return false
      /* ⚠️ 不检查 `S.performance !== pf`：换片时 S.performance 会被整体替换，
       *   那样在途的现场抽帧就白抓了（B站连播时每片都这样 ⇒ 她一句画面话都没有）。
       *   有效性只看「播放头还在不在抽帧时刻附近」。 */
      /* 🔴🔴 2026-11-22 真机实测：模型一批要 **19 秒**（实测 lastGenMs=18904），
       *   而一拍只有 3 秒 ⇒ 原来按「这一拍」判有效性 ⇒ **结果回来时早就作废**
       *   （实测 lastDiscard='stale-jit'，sent 永远 0）。
       *
       *   ⇒ 改按**抽帧那一刻的时刻**判：模型看到的是 atSec 附近的画面，
       *     播放头还没跑过 atSec + 25 秒之前就都算数（超过就画面变了、描述会张冠李戴）。
       *   ⚠️ 这条容差就是模型实测耗时（19 秒）⇒ 宁可让台词稍微滞后，也不能一句不说。
       *     而且**帧会写回索引**（live-jit cell）⇒ 下一遍看这一段就有预标注了。 */
      const nowSec = Number(S.lastPos?.sec ?? NaN)
      const seenAt = Number(jit.atSec) || 0
      if (Number.isFinite(nowSec)) {
        if (nowSec >= seenAt - 3 && nowSec <= seenAt + 25) return true
        /* 已经跑过抽帧时刻太远 ⇒ 画面早变了，描述会张冠李戴 ⇒ 作废。 */
        return false
      }
      /* 读不到播放头：epoch 没变就认（原来的行为）。 */
      return Number(pf.epoch || 0) === epoch && String(S.currentId || '') === pid
    }
    ;(async () => {
      try {
        const cap = await captureCurrentVideo({
          /* dsh-douyin-agent 节奏：3 秒窗口，0 / 1.5 / 3 秒三帧；只截 video rect。 */
          count: 3, intervalMs: 1500,
          expectVideoKey: S.bridge?.videoKey || '',
          site: S.lastSource?.site,
          atSec: Number(atSec) || 0,
          decodeLuma: typeof media.decodeSpriteLuma === 'function'
            ? (bytes, opt) => media.decodeSpriteLuma(bytes, opt)
            : null,
        })
        if (!current()) return
        S.lastCapture = {
          at: now(), source: cap?.via || 'jit', ok: Boolean(cap?.ok), code: String(cap?.code || ''),
          error: String(cap?.error || ''), proof: cap?.proof || null,
        }
        if (!cap?.ok || !Array.isArray(cap.frames) || !cap.frames.length) {
          pf.lastError = cap?.error || '现场补课：没有可信的视频帧'
          return
        }
        const event = {
          id: beat.id, type: beat.kind, kind: beat.kind, t0: beat.t0, t1: beat.t1,
          label: beat.label || '', note: beat.note || '', tags: [], importance: beat.importance,
          evidence: beat.evidence || '',
        }
        const r = await runT2({
          frames: cap.frames.map((f, i) => ({
            ...f,
            at: Number.isFinite(Number(f?.snapshot?.currentTime))
              ? Number(f.snapshot.currentTime)
              : Number(atSec) + i * 1.5,
          })),
          event,
          work: workInfoOf(indexOf()),
          recentText: pf.recentLines.slice(-3).join('；'),
          persona: deps.persona?.() || null,
          personaBrief: String(deps.personaBrief?.() || ''),
          getLlm: deps.getLlm,
          getAttachments: deps.getAttachments,
          routeOf: deps.routeOf,
          antiSpoiler: settings.antiSpoiler !== false,
          density: settings.danmakuDensity,
        })
        if (!current()) {
          if (S.performance === pf) pf.lastDiscard = 'stale-jit'
          return
        }
        /* ⚠️ 换片后 S.performance 可能已被替换 ⇒ 台词要写进**当前活的那个**，
         *   否则新片收不到（旧片的对象没人读）。 */
        const livePf = S.performance || pf
        if (!r?.ok) { livePf.lastError = String(r?.error || '现场补课失败'); return }
        S.smart.t2Count++
        S.smart.lastT2At = now()
        S.smart.t2Calls = [...(S.smart.t2Calls || []), now()].filter((x) => now() - Number(x) < 60_000)
        S.smart.lastT2 = {
          at: now(), eventId: beat.id, scene: r.scene, action: r.action,
          tags: r.tags, importance: r.importance, confidence: r.confidence,
          evidence: r.evidence, danmaku: Array.isArray(r.danmaku) ? r.danmaku.length : 0,
          frames: cap.frames.length, ms: r.ms || 0, route: r.route || '',
        }
        const idx = indexOf()
        const enriched = {
          ...beat,
          label: r.scene || beat.label,
          note: r.action || beat.note,
          evidence: r.evidence || beat.evidence,
          importance: Number.isFinite(Number(r.importance)) ? Number(r.importance) : beat.importance,
          /* 这一拍的描述来自“同一视频元素、进度连续”的可信帧，才能进事实包。 */
          verified: true,
          source: 'live-jit',
          videoKey: cap.proof?.videoKey || '',
          captureMeta: cap.proof || null,
        }
        if (idx && current()) {
          /* 现场补课也按 beat 时间存进 cells，不能拿一个长 segment 的 sampleT 覆盖前面所有 beat。 */
          const cell = {
            cellId: `live-${Math.round(Number(atSec) * 1000)}`,
            time: Math.round(Number(atSec) * 100) / 100,
            label: String(r.scene || '').slice(0, 60),
            note: String(r.action || '').slice(0, 120),
            evidence: String(r.evidence || '').slice(0, 160),
            kind: beat.kind || 'normal',
            source: 'live-jit',
            verified: true,
            videoKey: cap.proof?.videoKey || '',
            captureMeta: cap.proof || null,
            people: Array.isArray(r.people) ? r.people : null,
            facts: [{ id: 'jit-1', type: 'fact', text: [r.scene, r.action].filter(Boolean).join('；').slice(0, 60) }].filter((f) => f.text),
          }
          const old = Array.isArray(idx.cells) ? idx.cells : []
          idx.cells = [...old.filter((c) => Number(c.cellId !== cell.cellId || Math.abs(Number(c.time) - Number(cell.time)) > 0.4)), cell]
            .sort((a, b) => Number(a.time) - Number(b.time))
          try { writeIndex(S.currentId, idx) } catch { }
          S.indexCache = { id: '', mtime: 0, data: null }
          pf.knowledgeKey = ''
        }
        const rawLines = Array.isArray(r.danmaku) ? r.danmaku.map((x) => x.text || x) : []
        const maxLines = Math.min(
          targetLineCount(enriched, deps.persona?.() || {}, pf.mood, { density: settings.danmakuDensity }),
          maxLinesForBeat(enriched, deps.persona?.() || {}, pf.mood, { density: settings.danmakuDensity }),
        )
        const factPack = buildFactPack(enriched)
        const lines = filterPerformanceLines(rawLines, {
          beat: enriched, factPack, recentLines: pf.recentLines, max: maxLines,
        })
        /* 模型 19 秒才回来：先确认“屏幕上还是刚才那帧”，不是就只写索引、不播旧词。 */
        try {
          const liveCap = await captureCurrentVideo({ count: 1, intervalMs: 0, playing: true })
          const before = await media.printImage(cap.frames[0].bytes)
          const after = liveCap?.frames?.[0]?.bytes ? await media.printImage(liveCap.frames[0].bytes) : null
          const cmp = before?.ok && after?.ok ? media.comparePrint(before.print, after.print) : null
          if (cmp?.ok && cmp.score < 0.78) {
            livePf.lastDiscard = 'jit-stale'
            return
          }
        } catch { /* 抓不到当前帧就不拦，交给画面指纹时钟 */ }
        if (!current()) return
        if (lines.length) {
          const expiresAt = now() + 30_000
          /* epoch 用**当前活的那个**的 —— 换片后老 epoch 的台词会被事实闸当过期丢掉。 */
          const liveEpoch = Number(livePf.epoch || epoch)
          const livePid = String(S.currentId || pid)
          /* 🔴 2026-11-22：现场抽帧的模型耗时 ~19 秒 ⇒ 台词到达时**播放头已经跑过这一拍**。
           *   用这一拍的窗口 ⇒ 事实闸判 after-beat ⇒ 整批丢掉（实测 dropped=36 / sent=0）。
           *   ⇒ 改成用「**当前播放头附近**」当窗口：她说的是此刻的话，
           *     内容来自她刚看到的那几帧（已写回索引，下次更准）。 */
          const curSec = Number(S.lastPos?.sec)
          const windowT0 = Number.isFinite(curSec) ? curSec : Number(atSec) || 0
          const windowT1 = windowT0 + 8
          for (const text of lines) {
            livePf.queue.push({
              text, beatId: beat.id, kind: beat.kind, importance: beat.importance,
              tone: 'soft', intensity: r.importance, persona: deps.persona?.()?.name || '',
              verified: true,
              source: 'movie-jit',
              validFrom: windowT0, validTo: windowT1,
              expiresAt, atSec: windowT0,
              beatT0: windowT0, beatT1: windowT1,
              epoch: liveEpoch, pid: livePid, createdAt: now(),
            })
          }
          livePf.mood = updateMood(livePf.mood, beat, {
            intensity: Number.isFinite(Number(r.importance)) ? Number(r.importance) : beat.importance,
          })
          try {
            const evKind = ownerEventOfBeat(beat, {})
            if (evKind && Number(beat.importance ?? 0) >= 0.5) {
              deps.onOwnerEvent?.({ kind: evKind, confidence: 0.6, evidence: String(beat.label || beat.summary || '').slice(0, 80), intensity: Number(r.importance) || undefined })
            }
          } catch { }
          livePf.generated += lines.length
          livePf.lastBeatId = beat.id
          livePf.lastGenAt = now()
          livePf.lastParsed = {
            ok: true, lines, tone: 'soft', intensity: Number(r.importance) || beat.importance,
            expression: 'none', evidence: r.evidence || '', confidence: Number(r.confidence) || 0,
          }
          S.smart.lastT2Error = ''
          /* T2 有时只给 1 条；再让表演层按同一 beat 即兴一批，避免"有证据但没话"。 */
          if (lines.length < Math.max(2, targetLineCount(enriched, deps.persona?.() || {}, livePf.mood, { density: settings.danmakuDensity }))) {
            await runPerformanceGeneration(enriched, atSec, { paused: false })
          }
        } else {
          /* T2 没给合格弹幕但给懂了画面：让表演层用这段描述再即兴一次。 */
          await runPerformanceGeneration(enriched, atSec, { paused: false })
        }
      } catch (e) {
        if (current()) (S.performance || pf).lastError = '现场补课异常：' + String(e?.message || e).slice(0, 160)
      } finally {
        /* 释放占用：不管 pf 是不是被换过，都要清掉 jitBusy，
         *   否则换片后新片永远排不上队（实测：连播时 jitBusy 一直 true）。 */
        if (pf.currentJit === jit) {
          pf.currentJit = null
          pf.jitBusy = false
        }
        try {
          const live = S.performance
          if (live && live.currentJit === jit) { live.currentJit = null; live.jitBusy = false }
        } catch { }
      }
    })()
    return { ok: true, started: true }
  }

  /** 播放期的一拍：先发队列，再按低水位补货；不调用视觉。 */
  const performanceTick = (atSec, p = {}) => {
    if (!settings.performanceOn || !settings.smartOn || !settings.liveOn || settings.quiet) {
      return { active: false, reason: 'off' }
    }
    if (!Number.isFinite(Number(atSec))) return { active: false, reason: 'no-position' }
    const pf = S.performance
    if (!pf) return { active: false, reason: 'no-performance' }
    if (p?.paused === true) {
      /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
       *   **暂停时后台照样把活干了** ——
       *   标注和建库都是后台任务，跟播不播没关系。
       *   原来暂停时这一拍直接 return ⇒ 换片后主人按了暂停，标注就永远排不上队，
       *   于是整场没弹幕（实测 labeled=0 / dropped=65 / sent=0）。
       *   ⇒ 暂停时也踢标注（maybeKickKnowledgeScan 自带退避，不会反复烧）。 */
      try {
        const idx0 = indexOf()
        if (idx0) {
          const k0 = ensurePerformanceKnowledge(idx0)
          if (k0 && k0.count && (!k0.ready || knowledgeNeedsRelabel(idx0))) maybeKickKnowledgeScan(idx0)
        }
      } catch { }
      return { active: true, paused: true, queue: pf.queue.length, inFlight: pf.inFlight, epoch: pf.epoch }
    }
    const idx = indexOf()
    if (!idx) return { active: false, reason: 'no-index' }
    const k = ensurePerformanceKnowledge(idx)
    if (!k || !k.count) return { active: false, reason: 'no-knowledge' }
    /* 刚拖动/重播/恢复：先让播放器时间稳定，别拿旧位置的新台词抢跑。 */
    if (now() < Number(pf.blockedUntil || 0)) {
      return {
        active: true, blocked: true, reason: 'settling',
        knowledge: { ready: k.ready, count: k.count, labeled: k.labeled, coverage: k.coverage },
        queue: pf.queue.length, inFlight: pf.inFlight, epoch: pf.epoch,
      }
    }
    /* 预热真实流的小鱼化：不等银行断供才开始，避免新片/切换后第一段没有改写句。 */
    try { maybeRequestVoice(atSec, String(S.currentId || '')) } catch { }
    const spoke = pumpPerformanceQueue(atSec, { paused: p?.paused === true })
    /* ⭐ 2026-11-12 弹幕库：播放时优先按时间轴从库里取——0 模型调用、0 等待。
     *   库覆盖到哪，generatedUntil 就到哪；库没覆盖的地方才回落实时生成。 */
    let bankEnd = 0
    let loadedBank = null
    try {
      loadedBank = ensureBankLoaded()
      refillFromBank(atSec, 24, k)
      bankEnd = bankRunwayEnd(loadedBank, atSec, k)
      if (bankEnd > 0) pf.generatedUntil = Math.max(Number(pf.generatedUntil || 0), bankEnd)
    } catch { }
    /* 🔴🔴 2026-11-22 真机实测（腾讯/爱奇艺/盗版站）：
     *   官方接口只给**试看片段**（腾讯 205 秒 / 爱奇艺 360 秒），
     *   而主人在浏览器里看的是**整集**（腾讯 2751 秒）。
     *   ⇒ 播放位置超出已覆盖范围时，beatAt 会返回**最后一个旧 beat**
     *   （205 秒那拍）⇒ 现场抽帧看到的是 600 秒的画面，却挂到 205 秒的 beat 上
     *   ⇒ **时间码错位** ⇒ 弹幕说的和画面不是一回事。
     *
     *   ⇒ 现在：**超出已覆盖范围时，用当前播放位置现造一个 beat**
     *   （时间窗就在当前播放位置附近），现场抽帧的结果自然落在正确的时间上。
     *   这个 beat 没有预标注 ⇒ 走现场抽帧 ⇒ 抽到的就是主人此刻看到的画面。 */
    const coveredTo = Number(k?.coveredToSec) || 0
    const beyondCoverage = coveredTo > 0 && atSec > coveredTo + 2
    const current = beyondCoverage
      ? {
          id: `live-${Math.round(Number(atSec) || 0)}`,
          kind: 'normal',
          t0: Math.max(0, Number(atSec) - 1),
          t1: Number(atSec) + 3,
          label: '', note: '', evidence: '', tags: [],
          importance: 0.5, verified: undefined, lowValue: false,
          source: 'live-window',
        }
      : beatAt(k, atSec)
    /* 当前这一拍在库里没有台词（主库缺拍/刚建到一半）：不空等，
     * 按这一拍的 facts 现场补一小批。走现有 runPerformanceGeneration，
     * 它自己会挡住并发；生成不出来就保持安静，绝不拿观众原话凑数。 */
    try {
      const bankBeat = loadedBank && Array.isArray(loadedBank.beats)
        ? loadedBank.beats.find((b) => String(b.id || '') === String(current?.id || ''))
        : null
      const hasBankLines = Boolean(bankBeat && Array.isArray(bankBeat.lines) && bankBeat.lines.length > 0)
      if (current && !current.lowValue && !hasBankLines && !pf.inFlight) {
        void runPerformanceGeneration([current], atSec, p).catch(() => { })
      }
    } catch { }
    /* 黑屏/加载/片头尾：不补课、不生成，安静陪看。 */
    if (current?.lowValue) {
      return {
        active: true, spoke: Boolean(spoke), text: spoke?.text || '',
        knowledge: { ready: k.ready, count: k.count, labeled: k.labeled, coverage: k.coverage },
        queue: pf.queue.length, inFlight: pf.inFlight, lowValue: true,
      }
    }
    /* B站预览图没覆盖到的段：先现场补一次课，补到的标注写回索引，下次重看就是预处理。
     * ⭐ 有弹幕库覆盖时不再现场补课（那要 3–6 秒，正是"弹幕滞后"的来源）。
     *
     * 🔴🔴 2026-11-20 主人：「看了 30 秒没有弹幕」——**第二处阻塞就在这个 return**。
     *   原来只要「这一拍没标注」且「库还没覆盖到」，这里就**直接 return**：
     *   既不表演、也不生成，只是去踢一次 JIT 补课（那要 3~6 秒，还可能失败）。
     *   实测（新视频、索引已建好、库没建）：
     *     60 秒内 queue 恒为 0、模型调用 3 次、inFlight 一直 true —— 一条弹幕都没有。
     *   ⇒ 现在改成：踢完补课**继续往下走**，让实时生成那一层照常出词。
     *     没标注的拍本来就能用（下面 batch 的过滤条件就是为此放开的），
     *     不该因为"还没补课"把整条路堵死。 */
    if (current && !current.label && !current.note && !current.evidence && bankEnd < Number(atSec) + 2) {
      /* 🔴🔴 2026-11-22 真机实测（B站连播）：原来这里写着 `if (!S.sheetJob)`，
       *   意思是「标注任务在跑就不做现场补课」。
       *   但 B站**连播** ⇒ 每 1~2 分钟换一部片 ⇒ 标注任务**永远占着**
       *   ⇒ 现场补课**永远不触发** ⇒ labeled 永远是 0
       *   ⇒ 桌宠一句「有画面依据」的话都没有 ⇒ 看着就是「弹幕跟视频对不上」。
       *
       *   ⇒ 改成：**只要这一拍没有画面依据就现场抽帧**，不管标注任务在不在。
       *   现场抽帧走的是另一条路（captureCurrentVideo → T2），不占 sheetJob。
       *   ⚠️ 补课之后**不再 return**：踢完补课继续往下走，让实时生成照常出词
       *   （没标注的拍本来就能用，见下面 batch 的过滤条件）。
       *   ⚠️ 同一拍 12 秒内不重复（pf.lastJitBeatId 那道闸本来就有）。 */
      maybeJitBeat(current, atSec)
    }    /* 整体覆盖不够时继续补预处理，但当前 beat 只要有证据就照常表演；
     * 不能因为“整片没 ready”把已经看懂的当前段也一起关掉。 */
    if (!k.ready || knowledgeNeedsRelabel(idx)) maybeKickKnowledgeScan(idx)
    /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
     *
     * ## 换片后的空窗 —— 实测（真机换片，42 帧的新片）
     *   索引建好（42 帧）→ 拼图标注跑了一次但「模型没回内容」失败 → labeled=0
     *   → 表演层照样实时生成 → 模型**没有画面依据**，只能瞎说
     *     （实测生成的内容全是"普通画面/看不到细节"这类废话）
     *   → beat.verified=false ⇒ 被事实闸整批丢掉
     *     （实测 dropped=65 / sent=0 / lastDiscard=unverified）
     *   ⇒ **换片后一条弹幕都没有**，还白烧了 65 句的 token。
     *
     * ## 现在的做法：换「陪看模式」，不是「不说话」
     *   · 整部片 labeled=0（换新片，标注一条都还没有）⇒ 模型**完全看不到画面**
     *     ⇒ 走**陪看模式**：prompt 明确不许描述画面，只说陪看的感觉
     *       （buildPerformanceBatchQuestion 里的 hasVisual 分支），
     *       产出的台词 verified 放行（它不可能声称画面事实）。
     *     ⇒ 她**不会缺席**，也不会满屏"普通画面"。
     *   · 整部片 labeled>0、只有当前这一拍没标注（B站预览图没覆盖到）
     *     ⇒ 模型有整体画面依据 ⇒ 照常生成（0.9.28 的行为，不动）。
     *   · 标注一到位（labeled>0）就自动切回画面弹幕。
     */
    if (Number(k.labeled || 0) <= 0) {
      /* 顺便把标注再踢一次（失败过就退避后重来，别一次失败就放弃整场）。 */
      try { maybeKickKnowledgeScan(idx) } catch { }
      /* ⚠️ 不 return —— 继续往下走，让"陪看模式"接管（下面 batch 的过滤条件
       *   本来就允许没标注的拍）。有画面依据时行为完全不变。 */
    }
    /* ⭐⭐ 2026-11-12 主人要「每秒十几条」+「不要几秒前的内容」：
     *   逐拍生成追不上播放，改成**按批预生成**——总是备好未来 30 秒的台词。
     *   触发条件不再看"队列剩几条"，而是看"台词备到第几秒"：
     *     generatedUntil < atSec + 12  ⇒ 补下一批
     *   这样播放时队列里永远有 10 秒以上的余量，不会断流，也不会滞后。 */
    /* 一批约 40 秒；模型实打实要 30–45 秒。所以"备货提前量"必须 ≥ 一批的生成时长，
     * 否则第一批播完第二批还没回来，中间就断档。 */
    const aheadSec = Math.max(10, Math.min(60, Number(settings.performanceAheadSec) || 16))
    const leadSec = Math.max(10, Math.min(60, Number(settings.performanceLeadSec) || 20))
    const runwayEnd = Number(pf.generatedUntil || 0)
    /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
     *   **模型慢 ⇒ 台词到达时视频位置已经过去了** ——
     *   真机实测：模型一批要 **17~45 秒**（实测 lastGenMs），生成完位置已经往前走了
     *   那么远 ⇒ 整批被判 'after-beat' 丢掉（实测 dropped=39/65、sent=0）。
     *   ⇒ 按**上一次生成的真实耗时**往前预生成：
     *     台词是"到点才放"的（dueSec），所以提前生成**不会剧透**，
     *     只是让模型在它到达的时候正好是当前这一拍。
     *   ⚠️ **这个耗时是"模型有多慢"，不是"这部电影怎么样"** ——
     *     所以存在**hub 级**（S.perfLatencyMs），换片不清零：
     *     否则每换一部新片，第一批又是按"现在"生成 ⇒ 又白等一轮。
     *   ⚠️ 从没测过（=0）时照旧为"现在"生成（不然她一开场就没词可播）。 */
    const measuredMs = Number(pf.lastGenMs || S.perfLatencyMs || 0)
    const latencySec = measuredMs > 0 ? Math.max(0, Math.min(30, measuredMs / 1000)) : 0
    if (!pf.inFlight && runwayEnd < atSec + leadSec) {
      const from = Math.max(0, Math.max(atSec + latencySec - 1, runwayEnd - 1))
      const batch = (k.beats || [])
        /* ⭐ 2026-11-12：没标注的拍也允许——本地 kind/时间就是依据。
         *   以前要求 label/note/evidence，第一次看新片（还没拼图标注）就整片没有台词。 */
        .filter((b) => b && !b.lowValue && (b.verified !== false || b.kind))
        .filter((b) => Number(b.t1) > from && Number(b.t0) < from + aheadSec)
        .sort((a, b) => Number(a.t0) - Number(b.t0))
        .slice(0, 5)
      const key = batch.map((b) => b.id).join(',')
      const t = now()
      if (batch.length && key !== pf.lastBatchKey
        && t - Number(pf.lastBatchAt || 0) >= Math.max(500, Number(settings.performanceGapSec) || 1) * 1000) {
        pf.lastBatchKey = key
        pf.lastBatchAt = t
        void runPerformanceGeneration(batch, atSec, p).catch((e) => {
          if (S.performance === pf) pf.lastError = '表演生成异常：' + String(e?.message || e).slice(0, 160)
        })
      }
    }
    return {
      active: true,
      spoke: Boolean(spoke),
      text: spoke?.text || '',
      knowledge: { ready: k.ready, count: k.count, labeled: k.labeled, coverage: k.coverage },
      queue: pf.queue.length,
      inFlight: pf.inFlight,
      epoch: pf.epoch,
    }
  }

  /**
   * ⭐⭐ 2026-11-22 换片快处理：只重认「地址栏现在是哪一片」，**不重建索引、不重标、不建库**。
   *   新片认到 → activateProfile → kickStream 立刻取新片弹幕（1~2 秒）。
   */
  const handleSwitchSuspect = async () => {
    const suspect = S.switchSuspect
    S.switchSuspect = null
    if (!suspect) return null
    let url = ''
    try { url = await readBrowserUrl(null, S.bridge) } catch { url = '' }
    if (!url) return null
    const src = detectSource({ url })
    if (src.site !== 'bilibili' || !(src.bvid || src.aid || src.epId)) return null
    const cur = S.currentId ? store.get(TYPE, S.currentId) : null
    const curUrl = String(cur?.movie?.sourceUrl || '')
    if (curUrl && isSameVideoUrl(curUrl, url)) return null
    /* ⚠️ 认片要用**浏览器窗口**的标题/进程，不能用 S.lastWindow ——
     *   换片的一瞬间主人可能正把焦点切到别处；拿错窗口会把这部片绑到别的窗口上。
     *   readBrowserUrl 顺手把浏览器窗口的 title/proc 记在 S.browserUrl 里。 */
    const bu = S.browserUrl || {}
    const fg = {
      title: String(bu.title || ''),
      proc: String(bu.proc || ''),
    }
    if (!fg.proc && !detectBrowserFromTitle(fg.title)) return null
    const r = await identify({ obs: { fg, tops: [] }, url, auto: true })
    if (r?.ok) {
      S.stream.switches = Number(S.stream.switches || 0) + 1
      S.stream.lastSwitchAt = now()
      log('[movie] 检测到换片（' + String(suspect.reason || '') + '）→ 已切到新片：' + String(r.profile?.name || ''))
    }
    return r
  }

  /**
   * ⭐⭐ 2026-11-22 小鱼化的一拍（后台，永不 await）：
   *   提前把"接下来 20~50 秒"的真实弹幕交给模型改写成小鱼的口吻。
   *   改好了：到点用改写的；没改好/改跑了：这一条不说，绝不拿观众原话充数。
   *   所以「小鱼化」永远不会阻塞播放，也不会把观众原话搬上屏。
   */
  const maybeRequestVoice = (atSec, pid) => {
    if (!settings.liveOn || !settings.smartOn || typeof deps.askModel !== 'function') return false
    /* 一场最多改 80 批（约 30 分钟素材）；再长就安静，不烧钱不打扰。 */
    let vinfo = null
    try { vinfo = voiceRewriter.info(pid) } catch { vinfo = null }
    /* 一场最多改多少批：旧值 80 批在 90 秒内就被烧光，之后整场静音（真机实测）。
     * 🔴🔴 2026-11-27 真机实测：**400 批在 4 分钟就烧光了**（calls 打顶），
     *   因为 pumpStream 每 60ms 就调一次 maybeRequestVoice，而 worker 8 路并发
     *   每路 8 条 —— 一分钟能吃掉 100+ 批。一部 50 分钟的纪录片要 3000+ 条台词，
     *   400 批根本不够，于是"前半场有词、后半场彻底哑巴"。
     *   ⇒ 上限提到 2000 批（≈16000 条），仍然有硬顶（不会无限烧），
     *     但足够覆盖两小时长片。真正的节流靠 voiceNextAt + 队列深度，不是这个数。 */
    if (vinfo && Number(vinfo.calls) >= 2000) return false
    /* 正在改写时别每 60ms 试一次，也不要因此写 5 秒退避：
     * 首句请求和后续大 batch 之间要无缝接上。 */
    if (vinfo && vinfo.inFlight) return false
    /* 池子里还有没补上的句子：不要等满 10 秒，下一拍就继续请求。
     * ⚠️ 但上一批整批失败（lastError 有值）时不能每 60ms 重试，否则 80 次额度
     *   几秒就被模型故障烧光；失败照旧走 5 秒退避。 */
    if (vinfo && Number(vinfo.pending || 0) > 0 && !vinfo.inFlight && !vinfo.lastError) {
      S.stream.voiceNextAt = 0
    }
    if (now() < Number(S.stream.voiceNextAt || 0)) return false
    /* 冷启动先抢首句：第一条还没出来时，只取眼前一小撮（最多 3 条，
     * 不是整批 28 条），模型回得快，才能让主人点开视频后先看到第一句。
     * 首句出来后再走大 batch。不拿观众原话、不预置台词——仍走同一条小鱼化改写链路。 */
    const firstLinePending = Number(S.stream.sent || 0) === 0 && Number(S.stream.voiceUsed || 0) === 0
    let items = []
    let firstItems = []
    if (firstLinePending) {
      try { firstItems = danmakuStream.peekRange(Math.max(0, atSec + 0.3), atSec + 12, { max: 3 }) } catch { firstItems = [] }
      /* 近处没词（长空镜/片头）才退一步找一小撮，不能因此空等整批。 */
      if (!firstItems.length) {
        try { firstItems = danmakuStream.peekRange(Math.max(0, atSec + 0.2), atSec + 55, { max: 3 }) } catch { firstItems = [] }
      }
      items = firstItems
    } else {
      try { items = danmakuStream.peekRange(Math.max(0, atSec - 1), atSec + 55, { max: 80 }) } catch { items = [] }
    }
    /* 最后只剩一条也要补；旧版 <3 会让片尾最后几句永远没机会。 */
    if (items.length < 1) return false
    let workTitle = ''
    try { workTitle = String(store.get(TYPE, pid)?.name || '') } catch { workTitle = '' }
    const recentLines = (Array.isArray(S.stream.sentTexts) ? S.stream.sentTexts : [])
      .slice(-10).map((x) => String(x?.text || '')).filter(Boolean)
    const ok = voiceRewriter.request({
      id: pid,
      items,
      llm: deps.getLlm?.(),
      route: deps.routeOf?.(),
      askModel: deps.askModel,
      workTitle,
      recentLines,
    })
    if (ok && firstLinePending && firstItems.length) {
      /* 首句候选单独留一份：模型回来时就算正常时间窗已经过去一点，
       * 也优先把这条发出去，别让第一句永远等下一轮。
       * 只留索引/时间，不在状态里保留观众原句。 */
      S.stream.firstItems = firstItems.slice(0, 3).map((x) => ({ index: x.index, t: x.t }))
    }
    /* 正常档要 3–4 条/秒：一批改写大约能出 20–30 句，
     * 10 秒补一批才跟得上；首句小批回来后要马上接大 batch，不能等 10 秒。 */
    if (ok) S.stream.voiceNextAt = firstLinePending ? 0 : now() + 10_000
    /* 没发起（句子太少/没有可改的）也别每 60ms 试一次：5 秒后再看。
     * 但首句还在等时不能退避：否则首句已经 done、下一句会被硬扣 5 秒。 */
    else S.stream.voiceNextAt = firstLinePending ? 0 : now() + 5_000
    return ok
  }

  /**
   * ⭐⭐ 真实弹幕流的一拍（60ms 发送泵里调用，纯同步）：
   *   播放到第几秒，就从已经取回来的全片弹幕里吐第几秒的。
   *   **没有网络、没有模型、没有 await** —— 这是"点开就有、拖到哪都有"的底线。
   *   ⚠️ 2026-11-23：这里不再有自己的 lastEmitAt 计时；银行和真实流共用
   *      performance.nextLineAt，避免两个泵一前一后各发一条。
   */
  /** ⭐⭐ 2026-11-26 真实弹幕流发送泵（与银行共用同一拍快照）。
   *  ⚠️ clockArg 由 pumpPerformance 传入：同一拍只读一次播放头，
   *     否则「窗口判定」和「实际发送」会用两个不同的秒数（实测错位 1–2 秒）。
   *  🔴 2026-11-27：加了 bail(why) 诊断 —— 以前一律 return null，
   *     面板上只看得到"没弹幕"，看不出是被谁挡的（实测 nullHist 一片空白）。 */
  const pumpStream = (clockArg = null) => {
    const bail = (why) => {
      S.stream.lastNull = { why, at: now(), atSec: Number(clockArg?.sec) || null }
      const h = S.stream.nullHist && typeof S.stream.nullHist === 'object' ? S.stream.nullHist : {}
      h[why] = Number(h[why] || 0) + 1
      S.stream.nullHist = h
      return null
    }
    if (!settings.liveOn || !settings.smartOn || settings.quiet) return bail('settings-off')
    /* 真正的“离开视频”只看前台进程：DSH/游戏/桌面在前台时直接停，不能拿
     * 后台播放器时钟兜底。lastForeground 由 700ms 窗口心跳刷新，比 2 秒的
     * liveScene 更新，切换窗口时先挡住，避免旧片弹幕漏出来。 */
    if (leftVideoForeground()) return bail('not-video-foreground')
    /* 场景识别偶尔比播放慢（B站标题不带站名/刚点开）：前台仍是浏览器时，
     * 用播放器时钟/CDP 新鲜度兜底，不能因此把视频弹幕误停 40 秒。 */
    const pcFresh = Boolean(
      S.playerClock
      && now() - Number(S.playerClock.at || 0) < 5000
      && Number(S.playerClock.duration) > 0,
    )
    const bridgeFresh = Boolean(
      S.bridge && S.bridge.ok && S.bridge.hasVideo !== false
      && Number(S.bridge.duration) > 0
      && now() - Number(S.bridge.at || 0) < 10_000,
    )
    if (S.liveScene && S.liveScene !== 'video' && !pcFresh && !bridgeFresh) return bail('scene-not-video')
    const pid = String(S.currentId || '')
    if (!pid) return bail('no-profile')
    const p = store.get(TYPE, pid)
    if (!p) return bail('no-profile-row')
    /* 只接管 B站（主人 2026-11-22：先把 B站搞好，别搞其它的）。 */
    const ownSrc = p?.movie?.source || null
    const ownFromUrl = ownSrc ? null : detectSource({ url: String(p?.movie?.sourceUrl || '') })
    const site = String(ownSrc?.site || ownFromUrl?.site || '')
    if (site !== 'bilibili') return bail('site-not-bilibili')
    /* 流还没拉起来：踢一次（后台），这一拍先不出声。 */
    if (S.stream.id !== pid || (!S.stream.count && !S.stream.loading)) {
      if (!S.stream.loading) kickStream(p, ownSrc)
      return bail('stream-loading')
    }
    if (!S.stream.count) return bail('stream-empty')
    /* 换片可疑：1 秒内立刻重认（不等 30 秒那拍）。 */
    if (S.switchSuspect && now() - Number(S.switchSuspect.at || 0) < 6000 && !S.switchHandling) {
      S.switchHandling = true
      void handleSwitchSuspect().catch(() => { }).finally(() => { S.switchHandling = false })
    }
    /* 2026-11-26：优先用 pumpPerformance 已经采好的那个快照，避免同一拍读两次
     * 播放头（两次读数不同会让「窗口判定」和「实际发送」错位）。 */
    const pos = clockArg && Number.isFinite(Number(clockArg.sec)) ? clockArg : position()
    if (!pos) return bail('no-clock')
    if (pos.paused === true) return bail('paused')
    if (Number(S.visual.checks || 0) > 0 && visualBlockedNow()) return bail('visual-blocked')
    const atSec = Number(pos.sec)
    if (!Number.isFinite(atSec)) return bail('no-clock')
    /* 拖动/跳转：指针归位（同一批词允许重新出现），**不重建流**。 */
    const lastSec = Number(S.stream.lastSec)
    if (Number.isFinite(lastSec) && Math.abs(atSec - lastSec) > 8) {
      try { danmakuStream.resetCursor() } catch { }
      S.stream.seeks = Number(S.stream.seeks || 0) + 1
    }
    S.stream.lastSec = atSec
    /* 后台排一条小鱼化改写（只是发起，不等结果）。 */
    try { maybeRequestVoice(atSec, pid) } catch { }
    const t = now()
    const pf = S.performance
    /* 与银行共用同一个下一句时间；pumpPerformance 也会先挡一次，这里再挡
     * 是为了直接调用 pumpStream 的测试/调试路径也不破坏节奏。 */
    if (pf && t < Number(pf.nextLineAt || 0)) return bail('next-line-wait')
    /* 节奏跟面板密度对齐：normal 的 lineGapMs ≈ 280ms。 */
    const gapMs = lineGapMs(deps.persona?.() || {}, pf?.mood || {}, { density: settings.danmakuDensity })
    /* 跨源去重：只挡「银行刚说过的原句」。 */
    const recentSaid = new Set(
      (Array.isArray(pf?.sentTexts) ? pf.sentTexts : [])
        .filter((x) => x?.source !== 'stream' && t - Number(x.at || 0) < 90_000)
        .map((x) => String(x.text || '')),
    )
    const pending = Array.isArray(S.stream.pending) ? S.stream.pending.filter(Boolean) : []
    const seen = new Set()
    const candidates = []
    /* 冷启动首句：模型回来时可能已经过了正常窗口，单独给 8 秒宽限；
     * 只发眼前这一小段（不把久远的旧句翻出来），首句出来后就清掉。 */
    const firstItemsAll = Array.isArray(S.stream.firstItems) ? S.stream.firstItems.filter(Boolean) : []
    const firstItems = []
    const staleFirst = []
    for (const item of firstItemsAll) {
      const diff = Number(item?.t) - atSec
      if (!Number.isFinite(diff)) continue
      if (diff < -8) { staleFirst.push(item.index); continue }
      firstItems.push(item)
      if (diff > 2) continue
      if (seen.has(item.index)) continue
      candidates.push({ ln: item, fromFirst: true })
      seen.add(item.index)
    }
    if (staleFirst.length) {
      /* 预热的句子已经过期：标成已发，下一拍从后面重新取，
       * 否则 peekRange 会一直把这几条 stale 候选送回来。 */
      try { danmakuStream.markEmitted(staleFirst) } catch { }
      S.stream.firstItems = firstItems
    }
    /* 按真实小鱼化耗时放宽挂起时间：模型实测常要 2.5–7.8 秒，
     * 固定 1.8 秒会把大部分还没来得及改写的句子标成已发并永久丢掉。 */
    let pendingTtlMs = 12000
    try {
      const vinfo = voiceRewriter.info(pid)
      const voiceLatency = Number(vinfo?.latencyMs) || 0
      if (voiceLatency > 0) pendingTtlMs = Math.max(12000, Math.min(30000, voiceLatency * 2.5))
    } catch { }
    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]
      if (!item?.ln) { pending.splice(i, 1); i--; continue }
      /* 时间轴已经走远 / 挂太久了：直接摘掉，**不 markEmitted**
       * （标了就等于"这条已经说过"，可它其实没发出去 ⇒ 永久丢句）。 */
      const dt = Number(item.ln.t) - atSec
      if (dt < -3 || dt > 8) { pending.splice(i, 1); i--; continue }
      if (t - Number(item.at || 0) > pendingTtlMs) {
        S.stream.skipped = Number(S.stream.skipped || 0) + 1
        pending.splice(i, 1)
        i--
        continue
      }
      candidates.push({ ln: item.ln, fromPending: true })
      seen.add(item.ln.index)
    }
    let lines = []
    try {
      /* ⭐⭐ 2026-11-26 密度根因之二：旧窗口 backSec=1.2 / aheadSec=0.5 = 1.7 秒，
       *   max=4。真实弹幕在 1.7 秒里常常只有 1–2 条可用 ⇒ 候选池天然就小，
       *   8 路改写再快也喂不满 3–4 条/秒（真机实测 1.35）。
       *   现在放宽到 backSec=3 / aheadSec=1（4 秒窗口）、max=8：
       *   弹幕本来就飘 4–8 秒，取 3 秒前的话仍在观众感知范围内，
       *   而候选池翻了一倍多，密度才可能上去。
       *
       * 🔴🔴 2026-11-27 真机根因（片头四句被重发 6–8 遍、正片却几乎没词）：
       *   `commit: false` ⇒ 永远不标记已发 ⇒ 片头 0–2 秒那几句，只要播放头
       *   因为 seek/抖动回到那个窗口（实测 seeks=51），就被反复取出来重发。
       *
       * ⚠️ 但**不能**直接改成 `commit: true`：那会把"取进候选"当成"已经上屏"，
       *   而发送被拦（安静/页面队列满/节奏闸）时这些句子会**永久丢失**
       *   （自检立刻抓到：`被拦下的句子没有被记成"已发"` 失败）。
       *   ⇒ 正确做法：仍用 commit:false，靠 **pending 占位**防重复取 ——
       *     下面 candidates 里 pending 的句子已经按 ln.index 去重（seen），
       *     所以只要句子进了 pending，本拍就不会再从 stream 里取第二遍。 */
      lines = danmakuStream.linesAt(atSec, { max: 8, backSec: 3, aheadSec: 1, commit: false })
    } catch { lines = [] }
    for (const ln of lines) {
      if (seen.has(ln.index)) continue
      candidates.push({ ln, fromPending: false })
      seen.add(ln.index)
    }
    S.stream.pending = pending.slice(-40)
    if (!candidates.length) return null
    let picked = null
    let pickedText = ''
    for (const cand of candidates) {
      /* 只发小鱼改写后的版本；没改好就挂起，绝不吐观众原话。 */
      let text = ''
      try {
        const v = voiceRewriter.textFor(pid, cand.ln.index)
        if (v) text = v
      } catch { }
      if (!text) {
        /* firstItems 自己会留到下一拍；不要重复塞进 1.5 秒就会过期的 pending。 */
        if (!cand.fromPending && !cand.fromFirst) pending.push({ ln: cand.ln, at: t })
        continue
      }
      if (recentSaid.has(text)) {
        try { danmakuStream.markEmitted([cand.ln.index]) } catch { }
        const at = pending.findIndex((x) => x?.ln?.index === cand.ln.index)
        if (at >= 0) pending.splice(at, 1)
        if (cand.fromFirst) {
          S.stream.firstItems = firstItems.filter((x) => x?.index !== cand.ln.index)
        }
        continue
      }
      picked = cand.ln
      pickedText = text
      break
    }
    S.stream.pending = pending.slice(-40)
    if (!picked) return null
    S.stream.pending = S.stream.pending.filter((x) => x?.ln?.index !== picked.index)
    S.stream.firstItems = (Array.isArray(S.stream.firstItems) ? S.stream.firstItems : [])
      .filter((x) => x?.index !== picked.index)
    let ok = false
    try {
      const dueAt = Date.now() + Math.max(0, (Number(picked.t) - atSec) * 1000)
      ok = deps.queueDm?.(pickedText, 'movie', {
        source: 'movie-danmaku-voice',
        eventType: 'danmaku',
        density: settings.danmakuDensity,
        form: settings.danmakuForm,
        tone: 'soft',
        energy: 0.4,
        dueAt,
        maxAgeMs: 1000,
      }) !== false
    } catch { ok = false }
    if (!ok) {
      /* 发送被拦（页面队列满等）：挂回去下一拍再试，不能直接吞掉。 */
      S.stream.pending = [...(S.stream.pending || []), { ln: picked, at: t }].slice(-40)
      return null
    }
    try { danmakuStream.markEmitted([picked.index]) } catch { }
    S.stream.voiceUsed = Number(S.stream.voiceUsed || 0) + 1
    S.stream.sent = Number(S.stream.sent || 0) + 1
    S.stream.sentAt = [...(S.stream.sentAt || []), t].filter((x) => t - Number(x) < 60_000)
    if (!S.stream.firstLineAt) S.stream.firstLineAt = t
    S.lastSpokeAt = t
    S.lastSpokeText = pickedText
    /* 让银行侧也知道这句已经说过，避免两边重复。 */
    try {
      if (pf) {
        pf.sentTexts = [...(Array.isArray(pf.sentTexts) ? pf.sentTexts : []), { text: pickedText, at: t, source: 'stream' }]
          .filter((x) => t - Number(x.at || 0) < 90_000).slice(-120)
      }
    } catch { }
    /* 排障用：最近 40 条实际发出的句子（含它对应的播放秒数、是不是小鱼改写）。 */
    try {
      S.stream.sentTexts = [...(S.stream.sentTexts || []), { text: pickedText, sec: Number(atSec) || 0, voice: pickedText !== picked.text }].slice(-40)
    } catch { }
    S.stream.lastEmitAt = t
    if (pf) pf.nextLineAt = t + gapMs
    return { ok: true, sent: 1 }
  }

  /** 给 60ms 快拍用的纯发送泵：只发队列，不生成、不看图。
   *  🔴 2026-11-12：原来定时器 600ms + 每次只发 1 条 ⇒ 物理上限 1.67 条/秒。
   *     现在定时器 60ms，`lineGapMs`（shield 60ms）控制节奏 ⇒ 最高约 16 条/秒。 */
  /** ⭐ 2026-11-22 画面指纹时钟：每 0.7–1 秒抓一帧，比对当前镜头。
   *  目的不是“识别内容”，而是确认“现在屏幕上还是不是这一拍”。 */
  /** 画面指纹现在是否真的在挡发送。
   *  🔴 2026-11-27：`blocked` 必须有**时效**。旧版一旦置真就永久生效，
   *  抓帧又是异步的（拿旧帧配新秒必然对不上）⇒ 整场弹幕永久静默（实测密度 0.12）。
   *  现在最多挡 2.5 秒；过期自动放行，下一拍重新判定。
   *  ⚠️ 更进一步：画面指纹闸已**降级为只记录不阻断**（见 visualGate 里的长注释），
   *  这里保留是为了兼容旧状态文件里残留的 blocked=true。 */
  const visualBlockedNow = () => {
    if (!S.visual.blocked) return false
    if (now() >= Number(S.visual.blockedUntil || 0)) {
      S.visual.blocked = false
      S.visual.blockedUntil = 0
      return false
    }
    return true
  }

  /** ⭐⭐ 2026-11-26 采样运行时时钟（同一拍只采一次，全流程共用）。
   *  所有闸（前台/场景/暂停/冲突）都基于**同一个快照**判断，
   *  否则「判定说能发」和「实际发送时的秒数」会错位。 */
  const sampleRuntimeClock = () => {
    let clock = null
    try {
      clock = pickPlaybackClock({
        now: now(),
        bridge: S.bridge,
        playerClock: S.playerClock,
        smtc: S.smtc,
        site: String(S.lastSource?.site || ''),
        windowProc: String(S.lastWindow?.proc || S.lastForeground?.proc || ''),
        titleSec: S.titleSec,
        anchor: S.anchor,
        playStartAt: S.playStartAt,
        currentId: String(S.currentId || ''),
        /* ⭐ 2026-11-29：播放器 UIA/SMTC 都可能刚过期，但 position() 刚记下的
           lastPos 还有效。以前这里没传 lastPos ⇒ runtime.clock.sec 变 null
           ⇒ pumpPerformance 在 runtimeCanSend() 就 return，真实弹幕流兜底也走不到。 */
        lastPos: S.lastPos,
        liveScene: S.liveScene,
        indexDurationSec: Number(S.currentDurationSec) || 0,
      })
    } catch { clock = null }
    if (!clock || !Number.isFinite(Number(clock.sec))) {
      clock = { sec: null, durationSec: 0, paused: false, source: 'unknown', trusted: false, estimated: true }
    }
    S.runtime.clock = { ...clock, at: now() }
    S.runtime.lastSampleAt = now()
    return S.runtime.clock
  }

  /** ⭐⭐ 2026-11-26 这一拍到底能不能说话（唯一判定，pumpPerformance 只问它）。
   *  返回 true 表示可以进发送流程；false 时 S.runtime.session 里写明原因。 */
  const runtimeCanSend = () => {
    const clock = S.runtime.clock || {}
    const pid = String(S.currentId || '')
    let pageMatches = true
    try { pageMatches = !pageConflictsWithCurrent() } catch { pageMatches = true }
    const state = deriveSessionState({
      clock,
      currentId: pid,
      pageMatches,
      foregroundVideo: !leftVideoForeground(),
      videoVisible: Boolean(S.liveScene === 'video' || S.playerClock || S.bridge?.ok),
      allowBackgroundVideo: Boolean(settings.movieBackgroundDanmaku),
    })
    S.runtime.session = state
    return Boolean(state.canSend)
  }

  /** ⭐ 2026-11-22 画面指纹时钟：每 0.7–1 秒抓一帧，比对当前镜头。
   *  目的不是“识别内容”，而是确认“现在屏幕上还是不是这一拍”。 */
  const visualGate = async () => {
    if (S.visual.busy) return null
    if (now() - Number(S.visual.lastCheckAt || 0) < 700) return null
    S.visual.busy = true
    S.visual.lastCheckAt = now()
    try {
      const cap = await captureCurrentVideo({ count: 1, intervalMs: 0, playing: true })
      if (!cap?.ok || !Array.isArray(cap.frames) || !cap.frames.length) {
        /* 抓不到画面（测试环境/浏览器没开）不算“画面错了”，先不拦；真实运行里有画面时再严格校验。 */
        S.visual.lastError = cap?.error || '画面抓不到'
        return null
      }
      const p = await media.printImage(cap.frames[0].bytes)
      if (!p?.ok) return null
      const pos = position()
      const sec = Number(pos?.sec)
      const beats = Array.isArray(S.performance?.knowledge?.beats) ? S.performance.knowledge.beats : []
      const withPrint = beats.filter((b) => b && b.print)
      /* 旧索引还没算指纹：先不拦，等下一次索引重建。 */
      if (!withPrint.length) {
        S.visual.checks = Number(S.visual.checks || 0) + 1
        S.visual.blocked = false
        return null
      }
      const near = Number.isFinite(sec)
        ? withPrint.filter((b) => Math.abs((Number(b.t0) + Number(b.t1)) / 2 - sec) <= 12)
        : withPrint
      const pool = near.length ? near : withPrint
      let best = null
      let second = null
      for (const b of pool) {
        const cmp = media.comparePrint(p.print, b.print)
        if (!cmp.ok) continue
        const penal = Number.isFinite(sec) ? Math.min(0.18, Math.abs((Number(b.t0) + Number(b.t1)) / 2 - sec) * 0.01) : 0
        const item = { id: String(b.id || ''), score: cmp.score - penal, raw: cmp.score, t0: Number(b.t0) || 0, t1: Number(b.t1) || 0 }
        if (!best || item.score > best.score) { second = best; best = item }
        else if (!second || item.score > second.score) second = item
      }
      if (!best || best.score < 0.78) {
        /* 🔴🔴 2026-11-27 结论：**画面指纹闸降级为「只记录、不阻断」**。
         *
         * 历史（这一版踩过的坑）：
         *   · 旧版置 blocked=true 后**没有时效** ⇒ 整场永久静默（密度 0.12）；
         *   · 加 2.5 秒时效后仍占掉 60% 的发送机会（实测 visual-blocked 1243 次）；
         *   · 抓帧要 1–2 秒、visualGate 每 700ms 才跑一次 ⇒ 2.5 秒里只有 3 次
         *     判定机会，一次误判就连续挡掉后面好几拍。
         *
         * 为什么可以降级：
         *   「张冠李戴」的真正防线已经**不在这里**了 ——
         *     · 页面换片：pageConflictsWithCurrent()（URL + **时长硬校验**）
         *     · 会话换片：smtcConflictInfo()（时长对不上才算冲突）
         *     · 认片身份：BV/ep/时长三重匹配（identify / adoptCandidate）
         *   这三道都过了，说明「档案就是这部片」。此时再拿"这一帧像不像第 N 拍"
         *   去挡台词，挡掉的是**已经改写好的、属于这部片的**句子 ——
         *   代价（整场哑巴）远大于收益（偶尔一句画面细节略微不准）。
         *
         * ⇒ 现在只累计 mismatches 供排障观察，**不置 blocked、不挡发送**。 */
        S.visual.mismatches = Number(S.visual.mismatches || 0) + 1
        S.visual.lastError = '当前画面和任何镜头都对不上（仅记录，不阻断发送）'
        S.visual.lastMismatchAt = now()
        S.visual.lastMismatchScore = best ? Number(best.score) || 0 : 0
        S.visual.blocked = false
        S.visual.blockedUntil = 0
        return null
      }
      const oldShot = String(S.visual.shotId || '')
      const oldT0 = Number(S.visual.t0 || 0)
      const changed = Boolean(oldShot && oldShot !== best.id && Math.abs(best.t0 - oldT0) > 10)
      S.visual = {
        ...S.visual,
        id: String(S.currentId || ''),
        shotId: best.id,
        t0: best.t0,
        print: p.print,
        at: now(),
        sec: Number.isFinite(sec) ? sec : NaN,
        score: Math.round(best.raw * 10000) / 10000,
        margin: Math.round(((best.score - (second?.score || 0))) * 10000) / 10000,
        blocked: false,
        checks: Number(S.visual.checks || 0) + 1,
        lastError: '',
      }
      /* 镜头切了：只作废旧镜头的排队台词，不能把整队都清空 ——
       * 整队清空会让下一句永远在等生成，真机就是「切一下静一段」。
       * 未来镜头的银行句保留；旧镜头句由 beatId/validTo 在发送前挡掉。 */
      if (changed) {
        S.visual.mismatches = Number(S.visual.mismatches || 0) + 1
        try {
          const oldId = String(oldShot || '')
          S.performance.queue = (Array.isArray(S.performance.queue) ? S.performance.queue : [])
            .filter((it) => !oldId || String(it?.beatId || '') !== oldId)
        } catch { }
        log('[movie] 画面指纹切镜头：' + oldShot + ' → ' + best.id)
      }
      return S.visual
    } catch (e) {
      S.visual.lastError = String(e?.message || e).slice(0, 160)
      return null
    } finally {
      S.visual.busy = false
    }
  }

  /* ── 首帧快线 ───────────────────────────────────────────────────────────
   * 这条线只负责“点进视频先有一句”，不依赖 danmaku-bank、原视频弹幕或 sheetJob。
   * 它先抓当前一块视频帧（一帧即可），让视觉模型按画面事实给 1 条候选；
   * 如果没有可抓的帧，才退回 index.cells / knowledge 的画面事实做文本生成。
   * 绝不发观众原话，也不塞预设句。 */
  const firstLineNearestBeat = (idx, atSec) => {
    const k = idx ? ensurePerformanceKnowledge(idx) : null
    const kBeat = k ? beatAt(k, atSec) : null
    if (kBeat && (kBeat.label || kBeat.note || kBeat.evidence || (Array.isArray(kBeat.facts) && kBeat.facts.length))) {
      return { ...kBeat, verified: kBeat.verified !== false, source: kBeat.source || 'index-beat' }
    }
    const cells = Array.isArray(idx?.cells) ? idx.cells : []
    if (cells.length) {
      let best = null
      for (const c of cells) {
        const t = Number(c?.time)
        if (!Number.isFinite(t)) continue
        if (!best || Math.abs(t - atSec) < Math.abs(Number(best.time) - atSec)) best = c
      }
      if (best && (best.label || best.note || best.evidence)) {
        const t0 = Math.max(0, Number(best.time) || 0)
        return {
          id: `first-cell-${Math.round(t0 * 10)}`,
          t0, t1: t0 + 3, kind: 'normal',
          label: String(best.label || ''), note: String(best.note || ''),
          evidence: String(best.evidence || best.note || best.label || ''),
          facts: Array.isArray(best.facts) ? best.facts : [],
          verified: true, source: 'index-cell',
        }
      }
    }
    return null
  }

  const firstLineFromText = async (beat, idx, atSec) => {
    if (!deps.askModel || !beat) return []
    const llm = deps.getLlm?.()
    const route = deps.routeOf?.()
    if (!llm || !route) return []
    const persona = deps.persona?.() || {}
    const density = settings.danmakuDensity || 'normal'
    const question = buildPerformanceQuestion(beat, {
      persona,
      mood: S.performance?.mood || {},
      recentLines: (S.performance?.recentLines || []).slice(-10),
      density,
      factPack: buildFactPack(beat),
      work: workInfoOf(idx),
      owner: { paused: Boolean(position()?.paused), justSeeked: false },
    })
    try {
      const r = await deps.askModel({
        llm, route, text: question, history: [],
        maxTokens: 400,
        reasoningEffort: 'low',
        system: buildPerformanceSystem(persona, { density, batch: false }),
      })
      const parsed = parsePerformanceJson(r?.say || '')
      if (parsed.ok && Array.isArray(parsed.lines)) return parsed.lines
      if (Array.isArray(r?.chats)) return r.chats
    } catch { }
    return []
  }

  const primeFirstLine = async (pidArg = '', atSecArg = NaN) => {
    if (!settings.liveOn || !settings.smartOn || settings.quiet) return null
    if (pageConflictsWithCurrent()) return null
    /* 场景识别偶尔比浏览器前台慢：只要真正前台还是浏览器，就允许先抓帧；
     * DSH/游戏在前台时仍不发，避免把桌面画面当成视频。 */
    const foreground = S.lastForeground || S.lastEvent || null
    if (S.liveScene && S.liveScene !== 'video' && !isBrowserWindow(foreground)) return null
    const pid = String(pidArg || S.currentId || '')
    if (!pid) return null
    const fl = S.firstLine
    if (!fl || fl.sentAt || fl.busy || fl.text) return null
    const nowMs = now()
    if (Number(fl.nextTryAt || 0) > nowMs) return null
    if (Number(fl.attempts || 0) >= 30) { fl.nextTryAt = nowMs + 60_000; return null }
    const hint = Number(atSecArg)
    const liveSec = firstLinePositionSec()
    /* 没有可信播放位置时，0 不能当片头用；等下一个心跳/播放拍再启动。 */
    if (!Number.isFinite(liveSec) && (!Number.isFinite(hint) || hint <= 0.5)) return null
    let atSec = Number.isFinite(hint) ? Math.max(0, hint) : NaN
    if (Number.isFinite(liveSec) && (!Number.isFinite(atSec) || (atSec <= 0.5 && liveSec > 5))) {
      atSec = liveSec
    }
    if (!Number.isFinite(atSec)) return null
    if (fl.id !== pid) resetFirstLine()
    const cur = S.firstLine
    cur.id = pid
    cur.atSec = atSec
    cur.startedAt = nowMs
    cur.busy = true
    cur.attempts = Number(cur.attempts || 0) + 1
    const idx = indexOf(pid)
    const baseBeat = firstLineNearestBeat(idx, atSec)
    const beat = baseBeat || {
      id: `first-live-${Math.round(atSec)}`,
      t0: Math.max(0, atSec - 1), t1: Math.max(2, atSec + 3), kind: 'normal',
      label: '', note: '', evidence: '', facts: [], verified: false, source: 'live-window',
    }
    let lines = []
    let enriched = beat
    let textTried = false
    /* ⭐ 有索引的已知视频先走文本事实，不等视觉 T2（视觉模型可能跑 20–40 秒）。
     * 画面事实来自 index.cells，仍有 evidence，不是拿标题硬编。 */
    if (baseBeat && deps.askModel) {
      textTried = true
      try { lines = await firstLineFromText(baseBeat, idx, atSec) } catch { }
      if (lines.length) enriched = baseBeat
    }
    if (String(S.currentId || '') !== pid) { cur.busy = false; return null }
    let frames = []
    if (!lines.length) {
      try {
        const cap = await captureCurrentVideo({ count: 1, intervalMs: 0, playing: false, site: S.lastSource?.site, atSec })
        if (cap?.ok && Array.isArray(cap.frames) && cap.frames.length) {
          frames = cap.frames.slice(0, 1)
          S.lastCapture = {
            at: now(), source: cap.via || 'first-line', ok: true,
            code: String(cap.code || ''), error: '', proof: cap.proof || null,
          }
        }
      } catch { }
      if (String(S.currentId || '') !== pid) { cur.busy = false; return null }
      if (frames.length) {
        try {
          const r = await runT2({
            frames: frames.map((f, i) => ({
              ...f,
              at: Number.isFinite(Number(f?.snapshot?.currentTime))
                ? Number(f.snapshot.currentTime)
                : atSec + i,
            })),
            event: {
              id: beat.id, type: beat.kind, kind: beat.kind,
              t0: beat.t0, t1: beat.t1, label: beat.label || '', note: beat.note || '',
              tags: [], importance: Number(beat.importance) || 0.45, evidence: beat.evidence || '',
            },
            work: workInfoOf(idx),
            recentText: (S.performance?.recentLines || []).slice(-3).join('；'),
            persona: deps.persona?.() || null,
            personaBrief: String(deps.personaBrief?.() || ''),
            getLlm: deps.getLlm,
            getAttachments: deps.getAttachments,
            routeOf: deps.routeOf,
            antiSpoiler: settings.antiSpoiler !== false,
            density: settings.danmakuDensity,
            maxTokens: 400,
            reasoningEffort: 'low',
          })
          if (r?.ok) {
            enriched = {
              ...beat,
              label: String(r.scene || beat.label || ''),
              note: String(r.action || beat.note || ''),
              evidence: String(r.evidence || beat.evidence || ''),
              verified: true, source: 'live-first-frame',
            }
            lines = Array.isArray(r.danmaku) ? r.danmaku.map((x) => String(x?.text || x || '')).filter(Boolean) : []
          }
        } catch { }
      }
    }
    if (!lines.length && !textTried && (enriched.label || enriched.note || enriched.evidence)) {
      lines = await firstLineFromText(enriched, idx, atSec)
    }
    if (String(S.currentId || '') !== pid) { cur.busy = false; return null }
    const fresh = lines.length
      ? filterPerformanceLines(lines, {
        beat: enriched,
        factPack: buildFactPack(enriched),
        recentLines: (S.performance?.recentLines || []).slice(-10),
        max: 1,
        density: settings.danmakuDensity || 'normal',
      })
      : []
    cur.busy = false
    if (fresh.length) {
      cur.text = String(fresh[0] || '')
      cur.evidence = String(enriched.evidence || enriched.note || enriched.label || '')
      cur.source = String(enriched.source || 'live-first-frame')
      cur.readyAt = now()
      cur.lastError = ''
      try { if (cur.timer) { clearTimeout(cur.timer); cur.timer = null } } catch { }
      try { deps.ensureDanmakuLayer?.() } catch { }
      return { ok: true, text: cur.text, source: cur.source }
    }
    cur.lastError = frames.length ? '首帧模型没有给出可用的画面台词' : '没有可抓的视频帧，等下一页'
    cur.nextTryAt = now() + 1200
    if (!cur.timer) {
      cur.timer = setTimeout(() => {
        cur.timer = null
        const p2 = position()
        const sec2 = Number.isFinite(Number(p2?.sec)) ? Number(p2.sec) : atSec
        primeFirstLine(pid, sec2).catch(() => { })
      }, 1400)
      /* 测试/短进程不要被这条重试定时器拖住事件循环；插件常驻进程仍会正常重试。 */
      try { cur.timer.unref?.() } catch { }
    }
    return null
  }

  const pumpFirstLine = (atSec) => {
    if (!settings.liveOn || !settings.smartOn || settings.quiet) return null
    if (S.liveScene && S.liveScene !== 'video') return null
    const fl = S.firstLine
    if (!fl?.text || fl.sentAt) return null
    if (String(fl.id || '') !== String(S.currentId || '')) return null
    if (!Number.isFinite(Number(atSec))) return null
    if (position()?.paused === true) return null
    /* 首帧台词只对应抓帧那一小段；跳太远就作废重来，不能把旧画面的词补到新画面。 */
    if (Math.abs(Number(atSec) - Number(fl.atSec)) > 8) {
      fl.text = ''
      fl.nextTryAt = 0
      return null
    }
    if (now() - Number(fl.readyAt || 0) > 15_000) {
      fl.text = ''
      fl.nextTryAt = 0
      return null
    }
    const pf = S.performance
    const text = String(fl.text || '')
    try {
      deps.ensureDanmakuLayer?.()
      const ok = deps.queueDm?.(text, 'movie', {
        source: 'movie-first-frame',
        eventId: 'first-frame',
        eventType: 'danmaku',
        density: settings.danmakuDensity,
        form: settings.danmakuForm,
        tone: 'soft',
        energy: 0.45,
        dueAt: Date.now(),
        maxAgeMs: 4000,
      })
      if (ok === false) return null
    } catch { return null }
    const t = now()
    fl.sentAt = t
    fl.text = ''
    try { if (fl.timer) { clearTimeout(fl.timer); fl.timer = null } } catch { }
    S.lastSpokeText = text
    if (pf) {
      pf.sent = Number(pf.sent || 0) + 1
      pf.lastLineAt = t
      pf.sentAt = [...(Array.isArray(pf.sentAt) ? pf.sentAt : []), t].filter((x) => t - Number(x) < 60_000)
      pf.sentTexts = [...(Array.isArray(pf.sentTexts) ? pf.sentTexts : []), { text, at: t, source: 'first-frame' }]
        .filter((x) => t - Number(x.at || 0) < 90_000).slice(-120)
    }
    try { S.stream.firstLineAt = S.stream.firstLineAt || t } catch { }
    return { ok: true, text, source: 'movie-first-frame' }
  }

  const pumpPerformance = () => {
    /* 真前台不是浏览器时，银行和真实流一起停：不能只挡真实流，
     * 否则 liveScene 还停在上一拍的 video 时，银行会继续吐旧片台词。 */
    if (leftVideoForeground()) return null
    /* ⭐⭐ 2026-11-27：**同一拍只采一次时钟**，全流程共用这个快照。
     *   旧版这里 position()、pumpStream 里又 position()，两次读数不同
     *   （UIA 采样要 1–2 秒）⇒「判定说能发」和「实际按第几秒发」错位，
     *   句子要么提前要么过期。 */
    const clock0 = sampleRuntimeClock()
    /* 浏览器标题/地址栏已经指向另一部片、但档案还没跟上：先静默，不能把旧片银行发到新画面。
     *
     * 🔴🔴 2026-11-27 真机根因（正片在播却整场 0.26 条/秒）：
     *   旧版这里只 `return null`，**不会重新认片** ⇒ 档案永远停在预告片
     *   ⇒ mode 恒 switching ⇒ 整场静默（面板看着"在播"，一条弹幕都不发）。
     *   ⇒ 现在冲突时主动踢一次 autoDetect（带 15 秒节流，别每 60ms 都踢）。 */
    if (pageConflictsWithCurrent()) {
      S.smart.lastSkip = 'page-switching'
      S.runtime.session = { mode: 'switching', canSend: false, reason: 'page-switching' }
      const lastKick = Number(S.lastConflictDetectAt || 0)
      if (now() - lastKick > 15_000) {
        S.lastConflictDetectAt = now()
        try { void autoDetect({ fg: S.lastWindow || null, tops: [] }).catch(() => { }) } catch { }
      }
      return null
    }
    /* ⭐⭐ 2026-11-26：会话状态统一判定（唯一一处"能不能说话"）。 */
    const canSend = runtimeCanSend()
    if (!canSend) {
      /* ⭐ 2026-11-29：bank 正在建库/会话时钟还没就绪时，真实弹幕流仍是兜底。
         以前这里直接 return null ⇒ pumpStream 永远走不到，bank 建到 4% 时整场哑巴。
         pumpStream 自己还会检查前台、站点、stream-ready、暂停等硬闸。 */
      try { pumpStream(clock0) } catch { }
      return null
    }
    /* 先更新画面指纹时钟（异步，不阻塞发送）。 */
    void visualGate().catch(() => { })
    /* ⭐⭐ 2026-11-26：首帧快线优先于银行/真实流；它只发一条，成功后不再抢。 */
    const pos0 = clock0
    const sec0 = Number(clock0.trusted && Number.isFinite(Number(clock0.sec)))
      ? Number(clock0.sec)
      : firstLinePositionSec()
    if (pos0 && pos0.paused !== true && Number.isFinite(sec0)) {
      /* 用户从片头拖到中段时，建库任务也要跟着改优先级。 */
      if (S.bank.job) reprioritizeBankJob(sec0)
      const first = pumpFirstLine(sec0)
      if (first) return first
      if (!S.firstLine?.text && !S.firstLine?.sentAt && !S.firstLine?.busy
        && now() >= Number(S.firstLine?.nextTryAt || 0)) {
        void primeFirstLine(String(S.currentId || ''), sec0)
      }
    }
    /* ⭐⭐ 2026-11-23：全片只有这一根发送泵。
     *   银行和真实流共用 performance.nextLineAt，任何一个源发过一条，
     *   另一个源都必须等同一段间隔。旧版银行在等 280ms 节奏时也返回 null，
     *   pumpStream 却有自己的 lastEmitAt 计时 ⇒ 两条挨着出来、再空一段。
     *   这里先统一挡住「还没到下一句时间」的情况，谁都不能抢跑。 */
    const pf = S.performance
    if (pf && now() < Number(pf.nextLineAt || 0)) return null
    /* ⭐ 2026-11-22：主方案（镜头弹幕银行）优先；主库没有可发句时，才让真实弹幕流补位。 */
    if (settings.performanceOn && settings.smartOn && settings.liveOn && !settings.quiet
      && (!S.liveScene || S.liveScene === 'video')) {
      /* 2026-11-27：复用同一拍的时钟快照，不再重新 position()。 */
      const pos = clock0 && Number.isFinite(Number(clock0.sec)) ? clock0 : position()
      if (pos && pos.paused !== true && Number.isFinite(Number(pos.sec))) {
        const atSec = Number(pos.sec)
        /* 银行在发的时候也要提前预热小鱼化，否则银行一断、真实流才开始改写，第一段就空很久。 */
        try { maybeRequestVoice(atSec, String(S.currentId || '')) } catch { }
        if ((S.performance.queue || []).length < 120) {
          try { refillFromBank(atSec, 30, ensurePerformanceKnowledge(indexOf())) } catch { }
        }
        const primary = pumpPerformanceQueue(atSec, { paused: false })
        if (primary) return primary
      }
    }
    /* 主库这一拍没词：真实弹幕流（只发小鱼改写后的版本）补位；没改写就跳过。
     * 2026-11-27：把同一拍的时钟快照传下去，避免 pumpStream 里再读一次（错位 1–2 秒）。 */
    try { pumpStream(clock0) } catch { }
    return null
  }

  /** ⭐ 2026-11-12：选中影片/索引就绪时**先备好整场弹幕库**。
   *   以前只备第一批（14 拍/约 40 秒），播放时头 10–20 秒还在等模型；
   *   现在索引期就把整场写进 danmaku-bank-<id>.json，重看 0 秒出弹幕。
   *   第一次看还没库：先把「当前播放位置」附近的拍优先建，边看边补。 */
  function warmPerformance() {
    try {
      const pf = S.performance
      if (!pf) return
      if (!settings.performanceOn || !settings.liveOn || settings.quiet) return
      /* 防御性兜底：即使某个入口漏了换片清理，也不能让旧片 job 挡住当前片。 */
      if (S.bank.job && String(S.bank.job.id || '') !== String(S.currentId || '')) {
        try { S.bank.job.cancelled = true } catch { }
        try { S.bank.job.abort?.abort?.() } catch { }
        S.bank.job = null
        S.bank.loaded = null
        S.bank.lastAutoKickId = ''
        S.bank.lastAutoKickAt = 0
      }
      const idx = indexOf()
      if (!idx) return
      const k = ensurePerformanceKnowledge(idx)
      if (!k || !k.count) return
      /* 先确认画面标注：没标注先启动拼图预处理（它完成后会自动触发建库）。
       * ⚠️ 标注还没完成时**先别建库**：否则先用未标注的拍生成一遍，
       *   等标注回来 hash 变了又要全部重生成，白烧一倍 token。 */
      const needLabels = !k.ready || knowledgeNeedsRelabel(idx) || needsTrueFrameRefresh(idx)
      if (needLabels) {
        try { maybeKickKnowledgeScan(idx) } catch { }
        /* 🔴🔴 2026-11-27 真机根因（银行永远不建、密度 0）：
         *   旧版这里 `if (S.sheetJob) return` —— **标注任务一在跑就完全不建库**。
         *   而标注本身会卡（实测 sheetJob 停在 preview 20%、costs.sheet=0 一次模型都没调），
         *   于是银行永远不建、主人对着一个哑巴视频（实测 done=7/1266 十分钟不涨）。
         *
         *   ⇒ 现在改成：**只有"当前播放窗口已经有词"才等标注**。
         *     当前窗口没词 ⇒ 照样按现有拍建库（宁可先用未标注的拍把话说起来），
         *     等标注回来再增量补（keep 机制会保住已建好的部分）。
         *     ⇒ 判据从"库里有没有拍"改成"**当前窗口**有没有拍"。 */
        const bankNow = ensureBankLoaded()
        const startForCheck = Math.max(0, Number((() => {
          try {
            const p = position()
            const s = Number(p?.sec ?? S.playerClock?.sec ?? 0)
            return Number.isFinite(s) ? s : 0
          } catch { return 0 }
        })()) || 0)
        const windowCovered = Boolean(bankNow && Array.isArray(bankNow.beats)
          && bankNow.beats.some((b) => Number(b.t1) > startForCheck && Number(b.t0) <= startForCheck + 3))
        if (S.sheetJob && windowCovered) return
      }
      /* 已有库：直接按**当前播放位置**准备好 30 秒，播放时不用等。
       * ⚠️ 旧版写死 0 ⇒ 从 DSH 切回视频/暂停恢复时补的是片头旧词，
       *   当前这一秒反而没弹幕。 */
      const bank = ensureBankLoaded()
      const startSec = Math.max(0, Number((() => {
        try {
          const p = position()
          const s = Number(p?.sec ?? S.playerClock?.sec ?? 0)
          return Number.isFinite(s) ? s : 0
        } catch { return 0 }
      })()) || 0)
      if (bank && Array.isArray(bank.beats) && bank.beats.length) {
        try { refillFromBank(startSec, 30, k) } catch { }
        pf.generatedUntil = Math.max(Number(pf.generatedUntil || 0), bankRunwayEnd(bank, startSec, k))
      }
      /* 没库 / 库真的不可用：后台建（有断点续建，不会重复烧 token）。
       * 2026-11-23：usable（≥90% 达标且每拍有词）不再触发自动重建；
       * 旧版只要 status !== ready 就每 3 分钟重跑，缺 9 拍的片会白烧 token。 */
      const bankTier = bankTierOf(bank)
      const needBuild = settings.performanceBankOn && (!bank
        || !bankEntriesMatchKnowledge(bank, k)
        || bankTier.tier === 'partial')
      if (needBuild && !S.bank.job) {
        /* 质量不足的库不能每 2 秒无脑重建：同一部片失败/补不满后冷却 3 分钟，
         * 避免模型不给足句数时把 token 烧光。手动 startBankBuild 不受此限。 */
        const nowMs = now()
        /* 🔴🔴 2026-11-27 真机根因（银行 done 永远归零、密度上不去）：
         *   旧版把「孤儿 building」（没有 job 但 bank.status==='building'）当成
         *   "必须立刻重建"，于是**绕过了 3 分钟冷却**。
         *   而 bank.status 在「覆盖率不足 90%」时会一直是 'building'
         *   （建库 job 跑完、missing 还在 ⇒ status 仍 building），
         *   ⇒ 每一拍都重建一次 ⇒ **每次都把 done 归零** ⇒ 永远建不完
         *   （实测 done=7/1266 十分钟不涨，bank 覆盖率卡在 0.278）。
         *
         *   ⇒ 现在：只有「**从来没为这部片起过 job**」才立刻建；
         *     已经建过 ⇒ 遵守冷却（3 分钟），让上一次建库的成果留住，
         *     补漏轮交给 worker 自己按 missing 续建。
         *     真·孤儿（换片留下的 building、且这个 id 从没建过）仍然立刻建。 */
        const neverBuilt = S.bank.lastAutoKickId !== String(S.currentId || '')
        const orphanBuilding = neverBuilt && !S.bank.job && String(bank?.status || '') === 'building'
        const sameRetry = !orphanBuilding
          && S.bank.lastAutoKickId === String(S.currentId || '')
          && nowMs - Number(S.bank.lastAutoKickAt || 0) < 45_000
        if (!sameRetry) {
          S.bank.lastAutoKickAt = nowMs
          S.bank.lastAutoKickId = String(S.currentId || '')
          /* 建库焦点必须是**当前播放位置**（不是 0）：新视频第一屏、切回视频、
           * 暂停恢复都靠它先建眼前这一段。 */
          const focus = (() => {
            try {
              const p = position()
              const s = Number(p && p.sec)
              return Number.isFinite(s) ? Math.max(0, s) : 0
            } catch { return 0 }
          })()
          const r = startBankBuild({ id: S.currentId, focusSec: focus, windowSec: 120 })
          if (r && r.ok) log('[movie] 弹幕库开始预生成（从 ' + Math.round(focus) + 's 起）：' + String(S.currentId || ''))
        }
      }
    } catch (e) { try { S.bank.lastError = String(e?.message || e) } catch { } }
  }

  /** T2：本地文件抽三帧；网页视频走 captureFrames；只做事件边界的一次。 */
  const runSmartT2 = async (ev, atSec) => {
    if (!ev || S.smart.t2Busy) return null
    const epoch = Number(S.smart.epoch || 0)
    const pid = String(S.currentId || '')
    S.smart.t2Busy = true
    S.smart.lastT2At = now()
    S.smart.t2Count++
    S.smart.t2Calls.push(now())
    try {
      const p = store.get(TYPE, pid)
      const file = String(p?.movie?.file || '')
      const frames = []
      if (file) {
        /* dsh-douyin-agent 节奏：3 秒窗口，0 / 1.5 / 3 秒三帧。 */
        for (const dt of [0, 1.5, 3]) {
          const at = Math.max(0, Number(atSec) + dt)
          const f = await media.extractFrame(file, at, { width: 640, timeoutMs: 20_000 })
          if (f?.ok && f.bytes?.length) frames.push({ bytes: f.bytes, mediaType: 'image/png', at })
        }
      } else {
        const cap = await captureCurrentVideo({
          /* 3 秒窗口三帧；只截当前 <video>，不截整窗 ROI。 */
          count: 3, intervalMs: 1500,
          expectVideoKey: S.bridge?.videoKey || '',
          site: S.lastSource?.site,
          atSec: Number(atSec) || 0,
          decodeLuma: typeof media.decodeSpriteLuma === 'function'
            ? (bytes, opt) => media.decodeSpriteLuma(bytes, opt)
            : null,
        })
        S.lastCapture = {
          at: now(), source: cap?.via || 't2', ok: Boolean(cap?.ok), code: String(cap?.code || ''),
          error: String(cap?.error || ''), proof: cap?.proof || null,
        }
        if (cap?.ok && Array.isArray(cap.frames)) {
          for (let i = 0; i < cap.frames.length; i++) {
            const f = cap.frames[i]
            frames.push({
              ...f,
              at: Number.isFinite(Number(f?.snapshot?.currentTime))
                ? Number(f.snapshot.currentTime)
                : Number(atSec) + i * 1.5,
            })
          }
        }
      }
      if (!frames.length) {
        S.smart.lastT2Error = file ? '抽帧失败（本地文件）' : '没有截图通道（浏览器未接上）'
        return null
      }
      const history = S.eventMemory.history().slice(-3)
        .map((h) => `${h.type}:${h.label || ''}`).filter(Boolean).join('；')
      const r = await runT2({
        frames,
        event: ev,
        work: workInfoOf(indexOf(pid)),
        recentText: history,
        persona: deps.persona?.() || null,
        personaBrief: String(deps.personaBrief?.() || ''),
        density: settings.danmakuDensity,
        getLlm: deps.getLlm,
        getAttachments: deps.getAttachments,
        routeOf: deps.routeOf,
        antiSpoiler: settings.antiSpoiler !== false,
      })
      if (Number(S.smart.epoch || 0) !== epoch || String(S.currentId || '') !== pid) return null
      /* 模型跑完时人已经退出视频 ⇒ 这批旧片弹幕不许进事件记忆（更不许上屏）。 */
      if (S.liveScene && S.liveScene !== 'video') return null
      if (!r?.ok) {
        S.smart.lastT2Error = String(r?.error || '模型没看懂')
        return null
      }
      /* 探针 T2 在“还没拿到播放器时间”时按 0 秒发起；如果模型跑了 4 秒，
       * UIA 可能已经把真实进度更新到几十秒。此时这批弹幕的 visibleFrom
       * 已经过期，绝不能入事件记忆（否则永远不会被选中）。 */
      const nowPos = position()
      const nowSec = Number(nowPos?.sec)
      if (Number.isFinite(nowSec) && Math.abs(nowSec - Number(atSec)) > 12) {
        S.smart.lastT2Error = `T2 结果过期（发起 ${Math.round(Number(atSec))}s，现 ${Math.round(nowSec)}s）`
        S.smart.lastT2At = 0
        return null
      }
      /* 黑屏/加载/暂停菜单/看不清：模型照实描述，但不要拿它生成弹幕/特效。
       * ⚠️ 只看“标签 quiet”不行：安静但真实的画面（人物静立、空镜）也会被标 quiet，
       * 那样整段慢镜头都会被判成低价值。必须同时是 unknown 或画面文字明确无内容。 */
      const sceneText = [r.scene, r.action, r.evidence].map((x) => String(x || '')).join(' ')
      const looksBlank = /(黑屏|加载中|加载|暂停|菜单|片头|片尾|纯字幕|看不清|空白|无画面|未播放|unknown)/i.test(sceneText)
      const descriptive = Boolean(r.scene && r.action && Number(r.confidence) >= 0.7 && r.evidence)
      const lowValue = Boolean((looksBlank || (Array.isArray(r.tags) && r.tags.includes('unknown') && !descriptive))
        && Number(r.importance) < 0.45)
      if (lowValue) {
        r.danmaku = []
        r.effect = { type: 'none', intensity: 0 }
        r.lowValue = true
        /* 片头黑屏/加载时别让“会话时钟”一直跑：从第一段起步的页面没播时，
         * 等真开播后重新从 0 计时；中段暗场不重置（ev.t0 不会 <= 1）。 */
        if (Number(ev.t0) <= 1 && Number(atSec) < 10) S.playStartAt = 0
      } else {
        r.lowValue = false
        /* 探针 T2 真的看到了画面 ⇒ 从这里开始会话时钟。
         * 只有“还没任何时钟”时才由 T2 起表，避免把中段画面的时间轴拉回 0。 */
        if (!S.playStartAt && Number(ev.t0) <= 1 && Number(atSec) < 10) S.playStartAt = now()
      }
      S.smart.lastT2Error = ''
      /* 🔴🔴 通用片源（腾讯/爱奇艺/盗版站）没有官方预览图：
       *   现场看到的画面必须**存回索引**，否则这部片第二次看还是从零开始，
       *   她永远只在“当前这几秒”有话说。
       *   ⇒ 把 T2 看到的画面写成 cell（带时间码 + 画面事实），
       *     索引越看越厚，重看时就是预标注。 */
      try {
        const idxNow = indexOf(pid)
        const providerNow = String(idxNow?.meta?.provider || '')
        /* 🔴🔴 2026-11-22 真机实测（腾讯/爱奇艺）：官方接口只给**试看片段**，
         *   整集是没有预标注的 ⇒ 只能靠**现场看到什么就记什么**。
         *   原来只认 provider==='generic'/'generic-frames'，
         *   腾讯（'tencent'）、爱奇艺（'iqiyi'）都不在内 ⇒ 现场画面**不写回索引**
         *   ⇒ 这部片看第二遍还是从零开始。
         *   ⇒ 改成：**只要索引是「画面事实型」的**就写回
         *   （provider 是 generic / generic-frames / tencent / iqiyi / direct-frames）。 */
        const isGenericLive = Boolean(idxNow) && (
          idxNow.mode === 'live'
          || providerNow === 'generic'
          || providerNow === 'generic-frames'
          || providerNow === 'tencent'
          || providerNow === 'iqiyi'
          || providerNow === 'direct-frames'
        )
        if (isGenericLive && !r.lowValue && now() - Number(S.lastLiveCellWriteAt || 0) > 2500) {
          const t = Number(atSec) || 0
          const label = String(r.scene || '').slice(0, 60)
          const note = String(r.action || r.evidence || '').slice(0, 120)
          if ((label || note) && Number.isFinite(t) && t >= 0) {
            const cells = Array.isArray(idxNow.cells) ? idxNow.cells.slice() : []
            const cellId = Math.round(t * 10)
            const cell = {
              cellId, i: cellId, time: Math.round(t * 100) / 100,
              label, note,
              evidence: String(r.evidence || note || label).slice(0, 160),
              kind: '', source: 'live-t2', verified: true,
              captureMeta: { schema: 'deskpet-video-capture/v1', kind: 't2', trust: 'live' },
            }
            const at = cells.findIndex((c) => Math.abs(Number(c?.time) - t) < 2.5)
            if (at >= 0) cells[at] = cell
            else cells.push(cell)
            cells.sort((a, b) => Number(a.time) - Number(b.time))
            idxNow.cells = cells.slice(-400)
            idxNow.meta = {
              ...(idxNow.meta || {}), cellsVersion: 2,
              liveSamples: Number(idxNow.meta?.liveSamples || 0) + 1,
            }
            writeIndex(pid, idxNow)
            S.indexCache = { id: '', mtime: 0, data: null }
            S.performance.knowledgeKey = ''
            S.lastLiveCellWriteAt = now()
          }
        }
      } catch { }
      S.costs.smart++
      const usage = r.usage && typeof r.usage === 'object' ? r.usage : null
      const tokens = Number(usage?.totalTokens ?? usage?.total ?? usage?.outputTokens ?? 0)
      if (Number.isFinite(tokens) && tokens > 0) S.smart.t2Tokens += tokens
      S.eventMemory.mergeT2(ev.id, { ...r, t2At: now() }, now())
      S.smart.lastT2 = {
        at: now(), eventId: ev.id, scene: r.scene, action: r.action, mood: r.mood,
        tags: r.tags, importance: r.importance, confidence: r.confidence,
        evidence: r.evidence, effect: r.effect, danmaku: Array.isArray(r.danmaku) ? r.danmaku.length : 0,
        lowValue: Boolean(r.lowValue),
        frames: r.frames || frames.length, ms: r.ms || 0, route: r.route || '',
      }
      /* 可选：同一事件再用中间一帧跑一次“游戏模式单帧基线”，用于人工对比。
       * 默认关；打开会多花一次模型调用（面板会显示对比结果）。 */
      if (settings.baselineCompare && frames.length) {
        const mid = frames[Math.min(1, frames.length - 1)]
        const b = await runT2({
          frames: [mid], event: ev, recentText: history,
          persona: deps.persona?.() || null,
          personaBrief: String(deps.personaBrief?.() || ''),
          density: settings.danmakuDensity,
          getLlm: deps.getLlm, getAttachments: deps.getAttachments, routeOf: deps.routeOf,
          antiSpoiler: settings.antiSpoiler !== false, baseline: true,
        })
        if (Number(S.smart.epoch || 0) === epoch && String(S.currentId || '') === pid && b?.ok) {
          S.smart.t2Count++
          S.smart.lastCompare = {
            at: now(), eventId: ev.id,
            smart: { scene: r.scene, tags: r.tags, confidence: r.confidence, evidence: r.evidence },
            baseline: { scene: b.scene, tags: b.tags, confidence: b.confidence, evidence: b.evidence },
            sameTags: JSON.stringify((r.tags || []).slice().sort()) === JSON.stringify((b.tags || []).slice().sort()),
          }
        }
      }
      return r
    } catch (e) {
      S.smart.lastT2Error = String(e?.message || e).slice(0, 200)
      return null
    } finally {
      S.smart.t2Busy = false
    }
  }

  /** ComVi 式编排：从当前/最近事件候选里挑一条，按动态时机发出去。 */
  const pumpSmartDanmaku = (atSec) => {
    if (!settings.liveOn || !settings.smartOn || settings.quiet) return null
    /* 已经离开视频（窗口事件可能先到）⇒ 旧片的事件记忆一条都不许再发。 */
    if (S.liveScene && S.liveScene !== 'video') return null
    if (!Number.isFinite(Number(atSec))) return null
    if (now() < Number(S.smart.nextSpeakAt || 0)) return null
    const em = S.eventMemory.at(atSec)
    const events = [em.current, ...(em.recent || [])].filter(Boolean)
    const candidates = []
    for (const ev of events) {
      for (const c of Array.isArray(ev.danmaku) ? ev.danmaku : []) {
        candidates.push({ ...c, eventId: c.eventId || ev.id, eventType: c.eventType || ev.type })
      }
    }
    const current = em.current
    const shieldNow = Boolean(current && !S.smart.shieldEvents[current.id] && isShieldEvent(current, { shieldOn: settings.shieldOn }))
      || Boolean(current && settings.danmakuDensity === 'shield' && Number(current.importance) >= 0.5 && !S.smart.shieldEvents[current.id])
    const highNow = settings.danmakuDensity === 'high'
    /* 高密度：一次把同事件候选里的前 5 条一起发；护体仍是最多 8 条。 */
    const limit = shieldNow ? Math.min(8, candidates.length) : highNow ? Math.min(5, candidates.length) : 1
    const picked = selectDanmaku(candidates, {
      at: atSec,
      currentEvent: em.current,
      recentEvents: em.recent,
      shownTexts: S.smart.shownTexts,
      taste: tasteOf(S.currentId),
      antiSpoiler: settings.antiSpoiler !== false,
    }, limit)
    if (!picked.length) return null

    /* 有真正要发的弹幕时才打开显示层：全屏弹幕关着时，生成了也看不见。 */
    try { deps.ensureDanmakuLayer?.() } catch (e) { S.smart.lastT2Error = '打开弹幕层失败：' + String(e?.message || e) }

    const t = now()
    let lastText = ''
    let first = null
    for (let i = 0; i < picked.length; i++) {
      const c = picked[i]
      const ev = events.find((x) => x.id === c.eventId) || em.current || null
      const meta = {
        source: 'movie-smart',
        eventId: c.eventId || '',
        eventType: ev?.type || '',
        form: c.form || formForEvent(ev, settings.danmakuForm),
        density: shieldNow ? 'shield' : (highNow ? 'high' : settings.danmakuDensity),
        importance: ev?.importance ?? null,
      }
      if (i === 0 && ev?.effect && ev.effect.type && ev.effect.type !== 'none' && !S.smart.shieldEvents['fx:' + ev.id]) {
        /* 模型给的具体特效优先（染血/洋流/攀登/沙尘），没有才退回护体。 */
        meta.effect = ev.effect.type
        meta.effectIntensity = Number(ev.effect.intensity) || 0.5
        S.smart.shieldEvents['fx:' + ev.id] = t
      } else if (i === 0 && shieldNow) {
        meta.effect = 'shield'
        meta.effectIntensity = Math.max(0.6, Number(current?.importance) || 0.6)
        S.smart.shieldEvents[current.id] = t
      }
      try {
        const ok = deps.queueDm?.(c.text, 'movie', meta)
        if (ok === false) break
      } catch (e) {
        S.smart.lastT2Error = '发弹幕失败：' + String(e?.message || e)
        break
      }
      if (!first) first = { c, meta }
      lastText = c.text
      S.smart.shownTexts.push({ text: c.text, at: Number(atSec) })
    }
    if (!first) return null
    if (S.smart.shownTexts.length > 60) S.smart.shownTexts.splice(0, S.smart.shownTexts.length - 60)
    S.lastSpokeAt = t
    S.lastSpokeText = lastText
    S.smart.lastSpokeAt = t
    S.smart.lastSpokeText = lastText
    S.smart.nextSpeakAt = nextSpeakAt({
      at: t, lastAt: t, lastText,
      event: current,
      baseGapSec: Number(settings.smartGapSec) || 20,
    }) + (shieldNow ? 4_000 : 0)
    noteTaste(S.currentId, 'spoke')
    return { ok: true, text: first.c.text, form: first.meta.form, effect: first.meta.effect || '', eventId: first.c.eventId || '', burst: picked.length }
  }

  const smartSnapshot = (atSec) => {
    const mem = S.eventMemory.snapshot(Number.isFinite(Number(atSec)) ? Number(atSec) : 0)
    return {
      on: Boolean(settings.smartOn),
      paused: Boolean(S.lastPos?.paused),
      epoch: Number(S.smart.epoch || 0),
      t2Busy: Boolean(S.smart.t2Busy),
      t2Count: Number(S.smart.t2Count || 0),
      t2Tokens: Number(S.smart.t2Tokens || 0),
      t2PerMinute: (S.smart.t2Calls || []).filter((x) => now() - Number(x) < 60_000).length,
      lastT2: S.smart.lastT2 || null,
      lastT2Error: S.smart.lastT2Error || '',
      lastCompare: S.smart.lastCompare || null,
      lastSpoke: S.smart.lastSpokeText || '',
      lastSpokeAt: S.smart.lastSpokeAt || 0,
      nextSpeakAt: S.smart.nextSpeakAt || 0,
      clockStartAt: S.playStartAt || 0,
      waitingPlayback: !S.playStartAt && !(S.playerClock && Number.isFinite(Number(S.playerClock.sec))),
      playerClock: S.playerClock ? { ...S.playerClock } : null,
      smtc: S.smtc ? { ...S.smtc } : null,
      t0: S.t0.last ? { ...S.t0.last } : null,
      t0Samples: Number(S.t0.samples || 0),
      t0Error: S.t0.lastError || '',
      lastTickAt: Number(S.smart.lastTickAt || 0),
      tickCount: Number(S.smart.tickCount || 0),
      lastSkip: S.smart.lastSkip || '',
      eventCount: mem.events.length,
      currentEvent: mem.current,
      recentEvents: mem.recent,
      nextEvent: mem.next,
      forms: settings.danmakuForm,
      density: settings.danmakuDensity,
      shieldOn: Boolean(settings.shieldOn),
      antiSpoiler: Boolean(settings.antiSpoiler),
      performance: {
        on: Boolean(settings.performanceOn && settings.smartOn),
        epoch: Number(S.performance.epoch || 0),
        blockedUntil: Number(S.performance.blockedUntil || 0),
        lastInvalidation: S.performance.lastInvalidation || null,
        lastDiscard: S.performance.lastDiscard || '',
        dropped: Number(S.performance.dropped || 0),
        ready: Boolean(S.performance.knowledge?.ready),
        beats: Number(S.performance.knowledge?.count || 0),
        labeled: Number(S.performance.knowledge?.labeled || 0),
        coverage: Number(S.performance.knowledge?.coverage || 0),
        timeCoverage: Number(S.performance.knowledge?.timeCoverage || 0),
        coveredSec: Number(S.performance.knowledge?.coveredSec || 0),
        cellsCount: Number(S.performance.knowledge?.cellsCount || 0),
        queue: Array.isArray(S.performance.queue) ? S.performance.queue.length : 0,
        inFlight: Boolean(S.performance.inFlight),
        calls: Number(S.performance.calls || 0),
        empty: Number(S.performance.empty || 0),
        generated: Number(S.performance.generated || 0),
        sent: Number(S.performance.sent || 0),
        /* 验收用：最近 60 秒实际发出去的台词时刻，能算最大空档。 */
        sentAt: (S.performance.sentAt || []).filter((x) => now() - Number(x) < 60_000).slice(-120),
        /* 🔴 2026-11-20：模型耗时（毫秒）——预生成按它往前推，主人报"弹幕跟不上"时先看这个。 */
        lastGenMs: Number(S.performance.lastGenMs || 0),
        /* 🔴 2026-11-20：模型耗时（换片也不清零）——预生成按它往前推。 */
        perfLatencyMs: Number(S.perfLatencyMs || 0),
        generatedUntil: Number(S.performance.generatedUntil || 0),
        linesPerMinute: (S.performance.sentAt || []).filter((x) => now() - Number(x) < 60_000).length,
        mood: { ...(S.performance.mood || {}) },
        lastError: S.performance.lastError || '',
        lastFiltered: S.performance.lastFiltered || '',
        lastBeatId: S.performance.lastBeatId || '',
        lastParsed: S.performance.lastParsed || null,
        lastCapture: S.lastCapture || null,
      },
    }
  }

  /* ── 提前知道：查索引，决定提醒还是闭嘴 ── */
  const plan = (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    const idx = indexOf(pid)
    if (!idx) return { ok: false, reason: 'no-index', message: '这部片子还没有索引（没法提前知道）' }
    ensureEventMemory(idx)
    const pos = position()
    const stats = indexStats(idx)
    /* 浏览器明确说暂停了就先不闲聊；暂停时的“接下来”留到恢复播放再算。 */
    if (pos.paused === true) {
      S.lastPlan = { at: now(), speak: false, reason: 'paused', ahead: [] }
      return { ok: true, speak: false, reason: 'paused', ahead: [], position: pos, stats }
    }
    /* 进度读不到时不拿 0 秒硬算：0 秒附近的黑段会变成假提醒。 */
    if (!Number.isFinite(pos.sec)) {
      S.lastPlan = { at: now(), speak: false, reason: 'position-unknown', ahead: [] }
      return { ok: true, speak: false, reason: 'position-unknown', ahead: [], position: pos, stats, message: '读不到当前播放进度，先不猜' }
    }
    const at = pos.sec
    const p = planReminder(idx, at, {
      enabled: true,
      quiet: Boolean(settings.quiet),
      windowSec: num(opt.windowSec, 300),
    })
    const ahead = lookupAhead(idx, at, num(opt.windowSec, 300)).slice(0, 5)
    /* 开关关着时**照样算得出**接下来有什么（面板要能看），只是不许出声 */
    const speak = settings.liveOn ? p.speak : false
    const reason = settings.liveOn ? p.reason : 'live-off'
    S.lastPlan = { at: now(), ...p, speak, reason, ahead }
    return { ok: true, ...p, speak, reason, ahead, position: pos, stats }
  }

  /* ── 陪看：看一帧（限量） ── */
  const look = async (opt = {}) => {
    if (!deps.vision || typeof deps.vision.look !== 'function') return { ok: false, error: '视觉没接上' }
    if (!settings.liveOn && !opt.force) return { ok: false, code: 'live-off', error: '电影陪伴没开' }
    const obs = await observeWindow()
    if (obs && obs.fg) S.lastWindow = { title: String(obs.fg.title || ''), proc: String(obs.fg.proc || ''), at: now() }
    const scene = resolveScene(obs?.fg || {})
    const question = [
      '这是主人在看的电影画面。请只说**此刻看到的**：',
      '· 这一段在演什么（人物、地点、动作）',
      '· 气氛怎么样（安静 / 紧张 / 诡异 / 激烈）',
      '· 如果是黑屏、字幕、片头片尾、暂停菜单，直接说出来',
      '· **不许猜后面会发生什么，不许提结局，不许编剧情**',
    ].join('\n')
    const r = await deps.vision.look({
      sceneKind: 'video',
      scene,
      question,
      brief: '主人在看电影。你可以陪看、吐槽，但**绝不剧透**；看不清就说不清楚。',
      personaBrief: String(deps.personaBrief?.() || ''),
      reason: 'movie-look',
      /* 面板「现在看一眼」是主人主动点的一次性读图：把 force 透传下去，
       * 否则视觉总开关没开时按钮会"点了没反应"。 */
      force: Boolean(opt.force),
      maxTokens: 900,
    })
    if (!r.ok) return r
    S.costs.look++
    S.lastLook = { at: now(), summary: r.summary, details: r.details || [], confidence: r.confidence }
    /* 只记**看到的**：观察进档案，来源标成 vision */
    const pid = String(opt.id || S.currentId || '')
    if (pid && store.get(TYPE, pid)) {
      store.addObservation(TYPE, pid, {
        summary: r.summary, details: r.details || [], confidence: r.confidence, unsure: r.unsure || [], channel: 'vision',
      })
    }
    return r
  }

  /* ── 整理记忆：把已记的观察整理成人物/时间线（主人点才做） ── */
  const organize = async (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    const p = store.get(TYPE, pid)
    if (!p) return { ok: false, error: '档案不存在' }
    const obs = Array.isArray(p.observations) ? p.observations : []
    if (!obs.length) return { ok: false, error: '还没有记下任何东西' }
    if (typeof deps.askModel !== 'function') return { ok: false, error: '模型没接上' }
    const brief = obs.slice(-24).map((o, i) => `${i + 1}. ${String(o.summary || '').slice(0, 60)}`).join('\n')
    const r = await deps.askModel({
      text: [
        '下面是一条条**在观看过程中看到的画面记录**（只包含她亲眼看到的，不含网上资料）。',
        '请整理成 JSON：{"characters":[{"name":"名字","role":"一句话","firstSeen":"第几条"}],"timeline":[{"at":"第几条","event":"发生了什么"}]}',
        '只许用下面这些记录里的信息；不许补剧情、不许猜、不许加没出现的人。',
        '',
        brief,
      ].join('\n'),
      system: '你只做整理，不做创作。只用给到的信息，输出严格 JSON。',
    })
    const text = String(r?.say || r?.text || '')
    const m = text.match(/\{[\s\S]*\}/)
    let j = null
    try { j = m ? JSON.parse(m[0]) : null } catch { j = null }
    if (!j) return { ok: false, error: '模型输出不是 JSON' }
    const chars = Array.isArray(j.characters) ? j.characters.slice(0, 20) : []
    const timeline = Array.isArray(j.timeline) ? j.timeline.slice(0, 30) : []
    for (const c of chars) {
      const name = String(c?.name || '').trim()
      if (!name) continue
      store.upsertFact(TYPE, pid, { text: `${name}：${String(c?.role || '').slice(0, 60)}`, category: 'characters', source: 'vision' })
    }
    for (const t of timeline) {
      const ev = String(t?.event || '').trim()
      if (!ev) continue
      store.upsertFact(TYPE, pid, { text: ev.slice(0, 120), category: 'timeline', source: 'vision' })
    }
    return { ok: true, characters: chars.length, timeline: timeline.length }
  }

  /* ── P6：观影口味（保守；默认只记录，不自动改设置） ── */
  const rateTaste = (event, opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    if (!pid) return { ok: false, error: '先选一部片子' }
    const type = String(event?.type || event || '')
    if (!['spoke', 'engaged', 'skipped', 'session', 'quiet', 'unquiet'].includes(type)) {
      return { ok: false, error: '不认识的口味事件' }
    }
    noteTaste(pid, type)
    return { ok: true, taste: tasteOf(pid), advice: tasteAdvice(tasteOf(pid)) }
  }

  const applyTaste = (opt = {}) => {
    const pid = String(opt.id || S.currentId || '')
    if (!pid) return { ok: false, error: '先选一部片子' }
    const adv = tasteAdvice(tasteOf(pid))
    if (!adv.ok) return { ok: false, reason: adv.reason, advice: adv, message: `样本还不够（${adv.sample} 场），先维持默认` }
    settings.lookGapSec = Number(adv.lookGapSec) || 60
    saveSettings()
    return { ok: true, applied: true, advice: adv }
  }

  /* ── 说一句（电影专区只留“重要提醒”，不再有预设陪看弹幕） ── */
  const REMIND_TEMPLATES = {
    dark: '这段可能要看不清了……',
    loud: '接下来好像有动静。',
  }
  const comment = async (text, kind = 'chatter') => {
    const t = clean(text, 60)
    if (!t) return { ok: false, error: '没内容' }
    /* 已经离开视频：任何旧片的台词都不许再入队。 */
    if (S.liveScene && S.liveScene !== 'video') return { ok: false, reason: 'left-video' }
    if (settings.quiet && kind === 'chatter') return { ok: false, reason: 'quiet-mode' }
    if (kind === 'chatter' && !settings.chatter) return { ok: false, reason: 'chatter-off' }
    try { deps.queueDm?.(t, 'movie') } catch (e) { log('发弹幕失败：' + String(e?.message || e)); return { ok: false, error: '发不出去' } }
    try { heart?.observe?.({ type: 'movie', text: t }) } catch { }
    S.lastSpokeAt = now()
    S.lastSpokeText = t
    noteTaste(S.currentId, 'spoke')
    return { ok: true, text: t }
  }

  /** T0 采样：每 t0EverySec 秒拿一次缩略图指标（亮度/帧差），不调用模型。
   *  优先走 companion.observeOnce（带上一帧差值和 tops）；没有就退回 perceiver。 */
  const sampleT0IfDue = async () => {
    if (!settings.liveOn || !settings.smartOn || settings.quiet) return null
    if (now() - Number(S.t0.lastSampleAt || 0) < Math.max(500, Number(settings.t0EverySec) || 2) * 1000) return null
    try {
      if (deps.perceiver && typeof deps.perceiver.observe === 'function') {
        return await deps.perceiver.observe({ noFrame: false })
      }
      if (deps.companion && typeof deps.companion.observeOnce === 'function') {
        const o = await deps.companion.observeOnce()
        if (o && o.fg) {
          const proc = String(o.fg.proc || '')
          const isBrowser = BROWSER_PROCS.some((p) => proc.toLowerCase().includes(p)) || detectBrowserFromTitle(o.fg.title)
          if (isBrowser || !S.lastWindow) S.lastWindow = { title: String(o.fg.title || ''), proc, at: now() }
        }
        return o
      }
    } catch (e) {
      S.t0.lastError = String(e?.message || e).slice(0, 120)
    }
    return null
  }

  /** 智能弹幕专用拍：每 2 秒一拍，只做事件/调度，不做自动认片/读地址栏。 */
  const smartTick = async (opt = {}) => {
    S.smart.lastTickAt = now()
    S.smart.tickCount = Number(S.smart.tickCount || 0) + 1
    if (!settings.liveOn || !settings.smartOn) {
      /* 电影陪伴关了：清掉上一场视频的队列/全屏层，别让旧弹幕继续飘。 */
      if (S.liveScene === 'video') {
        try { resetLiveState() } catch { }
        try { deps.clearDanmaku?.('movie-off', { kind: 'movie' }) } catch { }
        try { deps.stopDanmakuLayer?.('movie-off') } catch { }
      }
      S.smart.lastSkip = 'off'
      return { skipped: 'off' }
    }
    /* 前台场景只认**真正的前台窗口**：eventFg / lastForeground。
     * 后台浏览器视频只用于认片，不能拿来证明“还在视频里” —— 否则切到 DSH
     * 后仍会继续消费电影弹幕（2026-11-25 主人反馈）。 */
    const eventFg = (S.lastEvent && (S.lastEvent.title || S.lastEvent.proc)) ? S.lastEvent : null
    /* 事件可能比 tickOnce 采样旧：用时间戳取新者，避免回到视频后还被旧 DSH 事件
     * 钉成 other。 */
    const eventAt = Number(eventFg?.at || 0)
    const foregroundAt = Number(S.lastForeground?.at || 0)
    const preferredFg = eventFg && eventAt >= foregroundAt
      ? eventFg
      : (S.lastForeground || S.lastWindow || eventFg || {})
    const foregroundFg = isSelfWindow(preferredFg)
      ? (S.lastForeground || S.lastWindow || {})
      : preferredFg
    if (eventFg && !isSelfWindow(eventFg) && eventAt >= foregroundAt) {
      S.lastForeground = { title: String(eventFg.title || ''), proc: String(eventFg.proc || ''), at: now() }
    }
    const sc = resolveScene(foregroundFg)
    const scKind = sc?.kind || 'other'
    const wasVideo = S.liveScene === 'video'
    S.liveScene = scKind
    if (!sc || sc.kind !== 'video') {
      S.smart.lastSkip = 'not-video'
      /* ⭐ 2026-11-07 修：只有**真的从视频离开**才清弹幕。
       * 原来这里每次非视频拍都 clearDanmaku/stopDanmakuLayer ⇒
       * 主人开着全屏弹幕切个窗口，1 秒后 native 字就被清空（“出现一秒就消失”）。 */
      if (wasVideo) {
        try { resetLiveState() } catch { }
        try { deps.clearDanmaku?.('movie-leave', { kind: 'movie' }) } catch { }
        try { deps.stopDanmakuLayer?.('movie-leave') } catch { }
      }
      return { skipped: 'not-video' }
    }
    /* SMTC 片名和当前档案明显不是同一部片：只暂停电影弹幕，绝不拿旧片库硬配。 */
    const smtcMismatch = smtcConflictInfo()
    if (smtcMismatch) {
      if (now() - Number(S.smtcConflictAt || 0) > 5000) {
        S.smtcConflictAt = now()
        try { resetLiveState() } catch { }
        try { deps.clearDanmaku?.('movie-mismatch', { kind: 'movie' }) } catch { }
        try { deps.stopDanmakuLayer?.('movie-mismatch') } catch { }
        log('[movie] 媒体会话片名与当前档案不一致，暂停电影弹幕：' + smtcMismatch.title + ' ≠ ' + smtcMismatch.profile)
      }
      S.smart.lastSkip = 'smtc-mismatch'
      return { skipped: 'smtc-mismatch', smtcTitle: smtcMismatch.title, profile: smtcMismatch.profile }
    }
    const idx = indexOf()
    if (!idx) { S.smart.lastSkip = 'no-index'; return { skipped: 'no-index' } }
    ensureEventMemory(idx)
    /* 预处理标注即使暂停也补：主人可以先播着，她在后台把后面的镜头看完。 */
    if (settings.knowledgeOn) {
      const pk = ensurePerformanceKnowledge(idx)
      if (pk && (!pk.ready || knowledgeNeedsRelabel(idx))) maybeKickKnowledgeScan(idx)
    }

    const p = plan()
    if (!p.ok) { S.smart.lastSkip = 'no-plan'; return { skipped: 'no-plan', reason: p.reason } }
    if (p.reason === 'paused' || p.position?.paused === true) { S.smart.lastSkip = 'paused'; return { skipped: 'paused', position: p.position } }
    /* 本地 T0 信号：黑屏→播放的帧差会让低价值缓存立即失效。暂停时不采，省 CPU。 */
    const t0obs = await sampleT0IfDue()
    const rawSec = p.position?.sec
    const atSec = Number(rawSec)
    if (!S.playStartAt && !Number.isFinite(rawSec)) {
      /* 还没有可信进度：拿第一段事件做一次探针 T2。
       * 看到真实画面才起会话时钟；黑屏/加载会返回 lowValue，继续等。 */
      if (t0obs) ingestT0Signal(t0obs, 0)
      const em0 = S.eventMemory.at(0)
      const probe = em0.current || (em0.next && Number(em0.next.t0) <= 4 ? em0.next : null)
      if (probe && !probe.lowValue && t2DueEvent(0)) {
        void runSmartT2(probe, 0)
        S.smart.lastSkip = 'probe-t2'
        return { skipped: 'probe-t2', probe: true }
      }
      S.smart.lastSkip = 'waiting-playback'
      return { skipped: 'waiting-playback', probe: Boolean(probe), t0: S.t0.last || null }
    }
    if (!Number.isFinite(atSec)) { S.smart.lastSkip = 'position-unknown'; return { skipped: 'position-unknown' } }
    if (t0obs) ingestT0Signal(t0obs, atSec)
    /* UIA 明确说正在播放 ⇒ 画面不是黑屏/加载，之前的低价值缓存立即作废。
     * 这比等 T0 的帧差可靠（播放器控制栏 / 全屏视频时 T0 采样可能拿不到）。 */
    if (p.position?.paused === false) {
      try { S.eventMemory.clearLowValue() } catch { }
    }
    /* 活人表演层优先：预处理 ready 后，播放期不再跑视觉 T2。 */
    if (settings.performanceOn && deps.askModel) {
      const perf = performanceTick(atSec, p.position || {})
      if (perf.active) {
        S.smart.lastSkip = perf.spoke ? 'performance-spoke' : 'performance-idle'
        return perf.spoke
          ? { spoke: true, reason: 'performance', performance: perf, position: p.position }
          : { spoke: false, reason: 'performance-idle', performance: perf, position: p.position }
      }
    }
    const due = t2DueEvent(atSec)
    if (due) void runSmartT2(due, atSec)
    const spoke = pumpSmartDanmaku(atSec)
    S.smart.lastSkip = spoke ? 'spoke' : 'idle'
    return spoke ? { spoke: true, reason: 'smart', smart: spoke, position: p.position } : { spoke: false, reason: p.reason, position: p.position }
  }

  /** 自动认片：主人随便点开 B站/YouTube 视频，不用再告诉小鱼 */
  const autoDetect = async (obs) => {
    /* 🔴 2026-11-22 主人：「注意要关闭视频的默认弹幕！」
     *   认到片子后把**站点自带的弹幕**关掉：
     *     · 屏幕上只剩桌宠说的话 ⇒ 主人不会把别人弹幕当成我们说的
     *     · 抓帧是屏幕截图 ⇒ 别人的弹幕文字不会再被拍进画面，
     *       模型也就不会照着那些字编台词（这是「弹幕跟视频对不上」的一个真来源）。
     *   只在前台浏览器上做、读状态后再动、动完复核；找不到就如实说找不到。 */
    const silenceSiteDanmaku = async () => {
      if (!deps.pluginDir) return
      const last = Number(S.lastSiteDanmakuAt || 0)
      /* 30 秒内不重复动（换 P/换清晰度时也够用）。 */
      if (last && now() - last < 30_000) return
      S.lastSiteDanmakuAt = now()
      try {
        /* 🔴 2026-11-22 真机实测（腾讯/爱奇艺）：这两家的**控制栏是 WASM/canvas**，
         *   UIA 里整个控制栏 **0 个子元素** ⇒ 弹幕开关在 UIA 里根本不存在。
         *   ⇒ 通用站走「悬停显控制栏 → 视觉模型找『弹』字按钮 → 点它 → 复核」这条路。
         *   B站走 UIA TogglePattern（更稳，优先）。 */
        const site = String(S.lastSource?.site || '')
        const generic = site && site !== 'bilibili' && site !== 'youtube'
        const rect = S.playerClock?.videoRect
        if (generic && rect && typeof genericSiteDanmaku === 'function') {
          const pid = String(S.currentId || '')
          const tries = Number(S.siteDanmakuTries?.pid === pid ? S.siteDanmakuTries?.n : 0) || 0
          if (tries >= 5) {
            S.lastSiteDanmaku = { at: now(), site, ok: false, found: false, state: 'unknown', action: 'gave-up', reason: 'tried-5-times-no-button' }
            return
          }
          /* 先把盖在画面上的权限弹窗关掉（它会吃掉点击，控制栏因此不显形）。 */
          try { await dismissBlockingDialog() } catch { }
          const r = await genericSiteDanmaku({
            pluginDir: deps.pluginDir,
            stateDir: deps.stateDir,
            videoRect: rect,
            askVision: askVisionAboutBar,
            /* 悬停要浏览器在前台才有效（上面的置顶窗口会把 hover 吃掉）。 */
            focusProc: String(S.lastWindow?.proc || '').replace(/\.exe$/i, ''),
          })
          S.lastSiteDanmaku = { at: now(), site, ...(r || {}) }
          if (r?.action === 'toggled-off') log('已关掉站点自带弹幕（' + site + '）')
          else if (r?.action === 'already-off') log('站点弹幕本来就是关的（' + site + '）')
          else if (r?.reason) log('站点弹幕：' + String(r.reason).slice(0, 80))
          /* 没找到就记一次尝试，等下一轮再试（广告期可能就来了）。 */
          const done = r?.action === 'toggled-off' || r?.action === 'already-off'
          S.siteDanmakuTries = done ? { pid, n: 0 } : { pid, n: tries + 1 }
          return
        }
        const r = await siteDanmaku({ pluginDir: deps.pluginDir })
        S.lastSiteDanmaku = { at: now(), ...(r || {}) }
        if (r?.action === 'toggled-off') log('已关掉站点自带弹幕')
        else if (r?.found) log('站点弹幕状态：' + (r.state || '?'))
      } catch (e) {
        S.lastSiteDanmaku = { at: now(), ok: false, action: 'error', reason: String(e?.message || e).slice(0, 120) }
      }
    }

    /**
     * 问视觉模型一张图（控制栏条），要 JSON 答案。
     * 复用 T2 那套 llm/attachments/route（插件里只有一个视觉模型通道）。
     */
    const askVisionAboutBar = async ({ bytes, mediaType, prompt }) => {
      const llm = deps.getLlm?.()
      const route = deps.routeOf?.()
      if (!llm || typeof llm.stream !== 'function') throw new Error('模型服务没接上')
      if (!route || !route.model) throw new Error('没有可用的模型路由')
      const attachments = deps.getAttachments?.()
      if (!attachments || typeof attachments.saveImage !== 'function') throw new Error('附件服务没接上')
      const ref = await attachments.saveImage({
        data: new Uint8Array(bytes),
        mediaType: String(mediaType || 'image/png'),
        name: `site-dm-bar-${Date.now()}.png`,
      })
      const content = []
      if (ref) content.push({ type: 'image', attachment: ref })
      content.push({ type: 'text', text: String(prompt || '') })
      let text = ''
      const it = llm.stream({
        provider: route.provider,
        model: route.model,
        system: '你只输出 JSON，不要思考、不要解释。',
        messages: [{ role: 'user', content }],
        maxTokens: 400,
        temperature: 0,
        signal: deps.signal,
      })
      for await (const chunk of it) {
        if (chunk?.type === 'text-delta') text += chunk.text || ''
        else if (chunk?.type === 'finish') break
      }
      return { text }
    }
    const tops = Array.isArray(obs?.tops) ? obs.tops : []
    if (tops.length) S.lastTops = tops
    /* 前台不是浏览器时，从可见窗口里找浏览器：视频在副屏/宠物被点也能认。 */
    let fg = browserWindowFor(obs)
    if (!fg) return { skipped: 'not-browser' }
    if (/(加载中|正在加载|loading|載入中|请稍候)/i.test(String(fg.title || ''))) {
      return { skipped: 'loading' }
    }
    /* 每次都按当前窗口标题/桥刷新地址栏；不能把第一次读到的 URL 永久缓存。 */
    const url = await readBrowserUrl(fg, S.bridge)
    if (!url) return { skipped: 'no-url' }
    /* ⭐ 2026-11-29：旧 pending 只该在当前页还在等确认时存在。
     *   如果地址栏已经换到另一页（例如之前误认过 Studio 页面），先清掉；
     *   否则它会一直挂在 state 里，挡住后来的 B站页面认片。 */
    const pendingUrl = String(S.pending?.sourceUrl || S.pending?.source?.url || '')
    if (S.pending && (
      now() - Number(S.pending.at || 0) > 5 * 60_000
      || (pendingUrl && !isSameVideoUrl(pendingUrl, url))
    )) S.pending = null
    /* UIA 是在后台窗口里找地址栏的；它读到的页面标题才是真正在播的那个。
     * 标签组标题（「腾讯视频 和另外 2 个页面 - 个人 - Edge」）不能当片名。 */
    fg = {
      title: pageTitleFor(fg, S.browserUrl) || String(fg.title || ''),
      proc: String(S.browserUrl?.proc || fg.proc || ''),
    }
    S.lastWindow = { title: String(fg.title || ''), proc: String(fg.proc || ''), at: now() }
    const src = detectSource({ title: fg.title, proc: fg.proc, url })
    const isBili = src.site === 'bilibili'
    const isYt = src.site === 'youtube'
    /* 没人工确认的站点，只要浏览器真的报了一个带时长的 <video>，也允许自动试一次；
     * 成功后写进 movie-sites.json，下一次就按“学过的站”处理。 */
    const liveVideoSeen = Boolean(S.bridge?.ok && S.bridge?.hasVideo === true && Number(S.bridge.duration) > 0)
      || Number(S.playerClock?.duration) > 0
      /* 🔴 2026-11-22 真机实测（腾讯）：UIA 控制栏读不到时长时，
       *   只有 Windows 媒体会话（SMTC）知道整集有多长（实测 2751 秒）。
       *   原来不算「读到时长」⇒ 索引永远不自动补建 ⇒ 这部片一直 no-index。 */
      || (isBrowserSmtc(S.smtc) && Number(S.smtc?.duration) > 0)
    const learnedHere = !isBili && !isYt && (isKnownVideoSite(url, siteBook) || liveVideoSeen)
    /* ⭐ 2026-11-27 bangumi 链接（ep 号）也算"有视频 id"：
     *   B站把纪录片/番剧重定向到 bangumi/play/epXXX 后地址栏没有 BV，
     *   旧版在这里把它当"不是视频站"拦掉 ⇒ 永远 no-profile（真机实锤）。
     * ⭐ 2026-11-29：ss 季页面也一样，甚至可能连 ep 都没有。
     *   这里放行 ss/ep/BV；B站首页/搜索页仍要挡住，不能因为 liveVideoSeen
     *   被上一个视频污染就误建档案。没有 ID 的 B站视频页交给 identify 转通用兜底。 */
    const hasBiliVideo = Boolean(src.bvid || src.aid || src.epId || src.seasonId
      || /\/bangumi\/play\/(?:ss|ep)\d+/i.test(url))
    if (!url || (!isBili && !isYt && !learnedHere) || (isBili && !hasBiliVideo) || (isYt && !src.videoId)) {
      /* 记住上一次看到的来源；否则 state 里会一直显示更早的旧页面。 */
      S.lastSource = src
      return { skipped: 'not-video-site', source: src }
    }
    const cur = S.currentId ? store.get(TYPE, S.currentId) : null
    const curUrl = String(cur?.movie?.sourceUrl || '')
    if (curUrl && isSameVideoUrl(curUrl, url)) {
      /* 已经认过但索引没建成（比如第一次没读到时长）：读到时长后自动补建。 */
      if (settings.autoIndex && !S.job && cur && !indexOf(cur.id) && liveVideoSeen) {
        try { await startIndex({ id: cur.id }) } catch { }
      }
      /* 已经在陪这部片了：也顺手确认一下站点弹幕没被主人打开。 */
      void silenceSiteDanmaku()
      return { skipped: 'same' }
    }
    if (S.pending?.sourceUrl && isSameVideoUrl(S.pending.sourceUrl, url)) return { skipped: 'pending' }
    const obsForFg = { ...(obs || {}), fg }
    const r = await identify({ obs: obsForFg, url, auto: true })
    if (!r.ok) return { skipped: 'identify-failed', error: r.error }
    if (r.matched) {
      S.lastAuto = { at: now(), matched: true, title: r.profile?.name || '', url }
      /* 以前看过但索引被删了：自动补建，不用主人再点一次。 */
      if (settings.autoIndex && !S.job && !indexOf(r.profile?.id)) {
        try { await startIndex({ id: r.profile.id }) } catch { }
      }
      void silenceSiteDanmaku()
      return { matched: true, profile: r.profile, source: r.source }
    }
    /* 🔴🔴 2026-11-22 真机实测（腾讯/爱奇艺）：原来 `canAdopt` 只放行
     *   bilibili / youtube / generic ⇒ **腾讯、爱奇艺的新片永远停在
     *   「need-confirm」** ⇒ 不建档案 ⇒ 不建索引 ⇒ **也不会去关站点弹幕**。
     *   （实测：主人切到腾讯第 04 集，`auto` 为空、`current` 为空，
     *     插件根本没认这片，站点弹幕当然也不会去关。）
     *
     * 🔴🔴 2026-11-23 真机实测（腾讯）补丁：
     *   腾讯/爱奇艺的地址栏已经给出真实剧集身份（vid/qid），但浏览器后台时
     *   UIA 读不到控制栏/SMTC 时长 ⇒ `durationSec=0`、`liveVideoSeen=false`
     *   ⇒ 新片仍然停 pending。**真实剧集 URL + vid/qid 本身就是足够硬的认片证据**，
     *   不能把“读到时长”当自动认领的硬门槛；时长在 startIndex 里再补。
     *   `generic` 仍要求 liveVideoSeen，避免把首页/广告页当电影。 */
    const candSite = String(r.candidate?.source?.site || '')
    const candSrc = r.candidate?.source || {}
    const hasCnVideoId = (candSite === 'tencent' && Boolean(candSrc.vid))
      || (candSite === 'iqiyi' && Boolean(candSrc.qid))
    const canAdopt = candSite === 'bilibili'
      || candSite === 'youtube'
      || hasCnVideoId
      || (!!candSite && candSite !== 'generic' && liveVideoSeen)
      || (candSite === 'generic' && liveVideoSeen)
    if (r.needConfirm && canAdopt) {
      const ad = adoptCandidate(r.candidate, obsForFg)
      if (!ad.ok) return { skipped: 'adopt-failed', error: ad.error }
      S.lastAuto = { at: now(), created: Boolean(ad.created), title: ad.profile?.name || '', url }
      if (settings.autoIndex && !S.job) {
        try { await startIndex({ id: ad.profile.id }) } catch { }
      }
      void silenceSiteDanmaku()
      return { created: Boolean(ad.created), profile: ad.profile, source: ad.source }
    }
    return { skipped: 'need-confirm' }
  }

  /** 一拍：看情况决定说不说（不花钱的部分先做） */
  const tickOnce = async (opt = {}) => {
    if (!settings.liveOn && !settings.autoDetect) return { skipped: 'off' }
    const obs = opt.obs || (opt.fg
      ? { fg: opt.fg, tops: Array.isArray(opt.tops) ? opt.tops : [] }
      : await observeWindow())
    /* ⚠️ 2026-11-06：perceiver.observe 可能拿到旧的/后台窗口（实测视频退出后
     *   仍报 B 站），而 window-watch 的 onWindowEvent 才是前台切换的第一手信号。
     *   有 event 时以 event 为准，避免把已离开的视频继续当成当前场景。 */
    const obsTops = Array.isArray(obs?.tops) ? obs.tops : []
    if (obsTops.length) S.lastTops = obsTops
    const eventFg = S.lastEvent && (S.lastEvent.title || S.lastEvent.proc) ? S.lastEvent : null
    /* 前台可能是 DSH/宠物，但后面还开着浏览器视频：认片仍可用后台那个浏览器；
     * 但 liveScene（控制弹幕泵）只认真正前台。 */
    const eventBrowser = eventFg && isBrowserWindow(eventFg)
    /* autoDetect 仍可用后台浏览器视频（这是“知道主人在看哪部”的能力）；
     * 但 liveScene 必须用真正前台，不能拿后台窗口冒充“还在看”。 */
    const fgForScene = (eventBrowser ? eventFg : (sceneWindowFor({ ...(obs || {}), fg: obs?.fg || null }, eventBrowser ? eventFg : null)
      || eventFg || (obs && obs.fg) || null))
    const candidateLiveFg = (opt.fg && (opt.fg.title || opt.fg.proc))
      ? opt.fg
      : (eventFg || (obs?.fg && (obs.fg.title || obs.fg.proc) ? obs.fg : fgForScene) || null)
    /* 点桌宠自己的窗口不等于离开视频：沿用上一帧真正前台。 */
    const liveFg = isSelfWindow(candidateLiveFg)
      ? (S.lastForeground || fgForScene || candidateLiveFg)
      : candidateLiveFg
    if (liveFg) S.lastForeground = { title: String(liveFg.title || ''), proc: String(liveFg.proc || ''), at: now() }
    if (fgForScene) S.lastWindow = { title: String(fgForScene.title || ''), proc: String(fgForScene.proc || ''), at: now() }
    if (fgForScene && isBrowserWindow(fgForScene)) {
      /* ⭐ 2026-11-23：CDP 探测只作后台补充，不能挡认片。
       *   旧版这里 await 三个端口，每个 1.2 秒 ⇒ 浏览器没开调试端口时，
       *   每一拍先白等最多 3.6 秒，主人看到的就是“点开视频半天没反应”。
       *   UIA 地址栏是同一拍就能拿到的第一手信息；CDP 好了再补。 */
      try {
        const probe = browserBridge.probe({ site: S.lastSource?.site })
        if (probe && typeof probe.then === 'function') {
          void probe.then((b) => {
            if (b) S.bridge = { ...b, at: now() }
          }).catch(() => { })
        } else if (probe) {
          S.bridge = { ...probe, at: now() }
        }
      } catch { }
    }
    let auto = null
    if (settings.autoDetect) {
      try { auto = await autoDetect(fgForScene ? { ...(obs || {}), fg: fgForScene } : obs) } catch (e) { log('自动认片失败：' + String(e?.message || e)) }
    }
    /* autoDetect 会读地址栏（S.browserUrl）；场景判定放在它之后，
     * 否则 B站标题不带站名时第一拍会被判成 not-video，要白等 30 秒。
     * 同时再选一次浏览器窗口：第一拍时 S.browserUrl 可能刚被 autoDetect 填上。 */
    const sceneFg = sceneWindowFor({ ...(obs || {}), fg: fgForScene || obs?.fg || null }, eventBrowser ? fgForScene : null)
      || fgForScene || {}
    if (sceneFg) S.lastWindow = { title: String(sceneFg.title || ''), proc: String(sceneFg.proc || ''), at: now() }
    const scene = resolveScene(liveFg || {})
    if (!settings.liveOn) return { skipped: 'auto-only', auto }
    const sceneKind = scene?.kind || 'other'
    const wasVideo = S.liveScene === 'video'
    S.liveScene = sceneKind
    if (!scene || scene.kind !== 'video') {
      S.smart.lastSkip = 'not-video'
      /* ⭐ 2026-11-07 修：非视频拍不再重复清全屏弹幕；只有从视频离开才清。 */
      if (wasVideo) {
        try { resetLiveState() } catch { }
        try { deps.clearDanmaku?.('movie-leave', { kind: 'movie' }) } catch { }
        try { deps.stopDanmakuLayer?.('movie-leave') } catch { }
      }
      return { skipped: 'not-video', auto }
    }
    const smtcMismatch = smtcConflictInfo()
    if (smtcMismatch) {
      /* 🔴🔴 2026-11-22 真机实测（B站**连播**）：原来这里**直接把电影弹幕全停了**
       *   （return skipped:'smtc-mismatch'）。
       *   而 B站连播时，浏览器早就在播下一片了、我们的档案还没跟上 ⇒
       *   **连着几分钟一句弹幕都没有** —— 主人看着就是「弹幕跟视频对不上」。
       *
       *   ⇒ 现在改成：**不停弹幕，立刻重新认片**。
       *   · 认片走的是浏览器地址栏（第一手），认到就切档案、切时间轴；
       *   · 认片期间继续用 SMTC 的播放头（它就是浏览器正在播的那个）；
       *   · 只在**反复认不到**（>30 秒）时才降级为安静，避免对着旧片乱说话。 */
      if (now() - Number(S.smtcConflictAt || 0) > 3000) {
        S.smtcConflictAt = now()
        /* 触发一次立即认片（不等 30 秒的兜底拍）。 */
        try { await autoDetect({ fg: S.lastEvent || S.lastWindow || null, tops: [] }) } catch { }
        /* 认完还是对不上 ⇒ 只清一次旧的排队台词，别让它继续对着旧画面说话。 */
        try { resetLiveState() } catch { }
        try { deps.clearDanmaku?.('movie-mismatch', { kind: 'movie' }) } catch { }
        log('[movie] 浏览器在播另一部片（' + smtcMismatch.title + '），重新认片中')
      }
      /* 认片期间不表演（这一拍的画面事实属于旧片），但**不放弃整场**。 */
      const stillMismatch = smtcConflictInfo()
      if (stillMismatch) {
        return { skipped: 'smtc-switching', auto, smtcTitle: stillMismatch.title, profile: stillMismatch.profile }
      }
    }
    const idxForEvents = indexOf()
    if (idxForEvents) ensureEventMemory(idxForEvents)
    const p = plan()
    if (!p.ok) return { skipped: 'no-index' }
    /* 暂停：冻结事件、弹幕、特效和 T2；恢复后按 currentTime 重新对轴。 */
    if (p.reason === 'paused' || p.position?.paused === true) {
      return { spoke: false, reason: 'paused', position: p.position }
    }
    const atSec = Number(p.position?.sec)
    if (Number.isFinite(atSec)) {
      ingestT0Signal(obs, atSec)
      if (settings.performanceOn && deps.askModel) {
        const perf = performanceTick(atSec, p.position || {})
        if (perf.active) {
          return perf.spoke
            ? { spoke: true, reason: 'performance', performance: perf, position: p.position }
            : { spoke: false, reason: 'performance-idle', performance: perf, position: p.position }
        }
      }
      const due = t2DueEvent(atSec)
      if (due) void runSmartT2(due, atSec)
      const smartSpoke = pumpSmartDanmaku(atSec)
      if (smartSpoke) return { spoke: true, reason: 'smart', smart: smartSpoke, position: p.position }
    }
    /* 旧模板提醒只在智能弹幕关着时兜底；智能弹幕开着时不发预设句。 */
    if (p.speak && settings.horror && !settings.smartOn) {
      const key = p.segment?.kind || 'dark'
      const since = now() - S.lastSpokeAt
      if (since > num(settings.lookGapSec, 60) * 1000) {
        await comment(REMIND_TEMPLATES[key] || '好像有点什么。', 'remind')
        return { spoke: true, reason: p.reason }
      }
    }
    return { spoke: false, reason: p.reason, position: p.position }
  }

  /**
   * 窗口监听回调：前台窗口/标题一变就准备一拍（1.2 秒防抖）。
   * 不截图；只把监听器已经读到的窗口信息交给 tick。
   */
  const onWindowEvent = (evt = {}) => {
    const fg = evt?.fg || evt
    if (!fg || (!fg.title && !fg.proc)) return { ok: false, error: '空窗口事件' }
    if (isSelfWindow(fg)) return { ok: true, skipped: 'self-window' }
    const tops = Array.isArray(evt?.tops) ? evt.tops : []
    S.lastTops = tops
    S.lastEvent = { title: String(fg.title || ''), proc: String(fg.proc || ''), at: now() }
    S.lastForeground = { title: String(fg.title || ''), proc: String(fg.proc || ''), at: now() }
    /* 前台已经不是视频窗口时，弹幕泵要立刻停，不能拿旧标题继续飘。
     * ⚠️ 2026-11-06 真机：从视频切回 DSH 后全屏弹幕还在，是这里只更新了
     *    S.lastWindow，却没有清掉 companion 队列/页面本地队列。
     * 2026-11-25：场景只认真正前台；后台浏览器窗口只保留在 S.lastWindow 里
     * 供认片/截帧用，不能再冒充“还在看视频”。 */
    const sceneFg = isBrowserWindow(fg) ? fg : (sceneWindowFor({ fg, tops }, null) || fg)
    S.lastWindow = { title: String(sceneFg.title || ''), proc: String(sceneFg.proc || ''), at: now() }
    const evtScene = resolveScene(fg)
    const evtKind = evtScene?.kind || 'other'
    const wasVideo = S.liveScene === 'video'
    S.liveScene = evtKind
    if (evtKind !== 'video') {
      S.smart.lastSkip = 'not-video'
      /* ⭐ 2026-11-07 修：只有从视频切走才清弹幕；本来就在非视频窗口之间切换
       *   不清。否则全屏弹幕会被每次窗口事件清掉，表现为“出现一秒左右就消失”。
       * ⚠️ 不能加 `settings.liveOn &&`：主人关掉电影陪伴后，旧视频队列也必须清。 */
      if (wasVideo) {
        /* 离开视频：清演出队列/生成中结果，不能只停“下一条”。 */
        try { resetLiveState() } catch { }
        try { deps.clearDanmaku?.('movie-leave', { kind: 'movie' }) } catch { }
        try { deps.stopDanmakuLayer?.('movie-leave') } catch { }
      }
    } else if (!wasVideo) {
      /* 🔴 2026-11-22：从 DSH/别的窗口切回视频时，不能等 30 秒那一拍。
       * 立刻按当前播放位置把库里的 30 秒补回队列，并保证当前拍有词。 */
      S.smart.lastSkip = ''
      setTimeout(() => {
        try { warmPerformance() } catch { }
        try {
          const sec = firstLinePositionSec()
          if (!Number.isFinite(sec)) return
          refillFromBank(sec, 30, ensurePerformanceKnowledge(indexOf()))
          primeFirstLine(String(S.currentId || ''), sec).catch(() => { })
        } catch { }
      }, 0)
    }
    if (!settings.autoDetect && !settings.liveOn) return { ok: true, skipped: 'off' }
    if (S.windowEventTimer) clearTimeout(S.windowEventTimer)
    S.windowEventTimer = setTimeout(() => {
      S.windowEventTimer = null
      const pending = {
        fg: { title: String(fg.title || ''), proc: String(fg.proc || '') },
        tops,
      }
      tick(pending).catch((e) => log('窗口事件拍失败：' + String(e?.message || e)))
    }, 400)
    return { ok: true, armed: true }
  }

  /**
   * ⭐ 2026-11-23：窗口心跳（700ms）的轻量认片触发器。
   *   窗口事件只在 `changed=true` 时才来；Edge 从首页点进视频、标签页内切视频时
   *   不保证每次都变标题，30 秒兜底拍就会让主人干等。
   *   这里只做三件便宜事：看进程/标题是不是浏览器 → 看场景是不是视频 →
   *   没有档案/索引时 2 秒最多踢一次 tick；不截图、不读地址栏、不调模型。
   */
  const onWindowStatus = (evt = {}) => {
    try {
      if (!settings.liveOn && !settings.autoDetect) return { ok: false, skipped: 'off' }
      const rawFg = evt?.fg || evt
      if (!rawFg || (!rawFg.title && !rawFg.proc)) return { ok: false, skipped: 'empty' }
      /* 700ms 心跳是真正前台最及时的来源；必须持续刷新，不能只在 changed
       * 事件里更新，否则从 DSH 切回视频时 liveScene 会一直停在 other。 */
      if (!isSelfWindow(rawFg)) {
        S.lastForeground = { title: String(rawFg.title || ''), proc: String(rawFg.proc || ''), at: now() }
      }
      const tops = Array.isArray(evt?.tops) ? evt.tops : []
      S.lastTops = tops
      /* 窗口心跳同样要能从后台 tops 里找到浏览器视频。 */
      const fg = sceneWindowFor({ ...(evt || {}), fg: rawFg, tops }, null) || rawFg
      if (!isBrowserWindow(fg)) return { ok: false, skipped: 'not-browser' }
      /* 认片已 known 也要补首帧：700ms 心跳经常比 scene/tick 更早看到视频在前台。 */
      if (isBrowserWindow(rawFg) && S.currentId) {
        try {
          const scNow = resolveScene(rawFg)
          if (scNow && scNow.kind === 'video') {
            const secNow = firstLinePositionSec()
            if (Number.isFinite(secNow)) {
              setTimeout(() => { primeFirstLine(String(S.currentId || ''), secNow).catch(() => { }) }, 0)
            }
          }
        } catch { }
      }
      if (S.currentId && indexOf(S.currentId)) {
        /* 心跳比 30 秒兜底拍快得多：标题/地址栏已经换片时，立刻踢一次认片，
         * 不能因为“旧档案的索引还在”就返回 known 让旧片弹幕继续飘。 */
        if (pageConflictsWithCurrent()) {
          const nowMs = now()
          if (Number(S.lastFastDetectAt || 0) === 0 || nowMs - Number(S.lastFastDetectAt || 0) >= 2_000) {
            S.lastFastDetectAt = nowMs
            setTimeout(() => {
              try {
                tick({
                  fg: { title: String(rawFg.title || ''), proc: String(rawFg.proc || '') },
                  tops: Array.isArray(evt.tops) ? evt.tops : [],
                }).catch((e) => log('[movie] 换片心跳认片失败：' + String(e?.message || e)))
              } catch (e) { log('[movie] 换片心跳认片失败：' + String(e?.message || e)) }
            }, 0)
          }
          return { ok: true, armed: true, reason: 'page-changed' }
        }
        return { ok: false, skipped: 'known' }
      }
      const nowMs = now()
      if (Number(S.lastFastDetectAt || 0) > 0 && nowMs - Number(S.lastFastDetectAt || 0) < 2_000) {
        return { ok: false, skipped: 'throttle' }
      }
      const sc = resolveScene(fg)
      if (!sc || sc.kind !== 'video') return { ok: false, skipped: 'not-video' }
      if (S.tickBusy) return { ok: false, skipped: 'busy' }
      S.lastFastDetectAt = nowMs
      setTimeout(() => {
        try {
          tick({
            /* 传真正前台（可能是 DSH），让 tick 里的 autoDetect 从 tops 找后台视频；
             * 不要直接把后台浏览器 fg 传进去，否则 liveScene 会被当成 video。 */
            fg: { title: String(rawFg.title || ''), proc: String(rawFg.proc || '') },
            tops: Array.isArray(evt.tops) ? evt.tops : [],
          }).catch((e) => log('[movie] 心跳认片失败：' + String(e?.message || e)))
        } catch (e) { log('[movie] 心跳认片失败：' + String(e?.message || e)) }
      }, 0)
      return { ok: true, armed: true }
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 160) }
    }
  }

  /** 统一入口：串行执行，避免 30 秒定时器和窗口事件同时跑两拍。 */
  const tick = async (opt = {}) => {
    if (S.tickBusy) {
      S.pendingTick = opt
      return { skipped: 'busy' }
    }
    S.tickBusy = true
    try { return await tickOnce(opt) }
    finally {
      S.tickBusy = false
      const pending = S.pendingTick
      S.pendingTick = null
      if (pending) setTimeout(() => { tick(pending).catch((e) => log('补拍失败：' + String(e?.message || e))) }, 50)
    }
  }

  /* ── 状态接口 ── */
  const streamState = () => {
    const st = S.stream || {}
    const xs = (Array.isArray(st.sentAt) ? st.sentAt : []).filter((x) => now() - Number(x) < 30_000)
    const span = xs.length > 1 ? Math.max(1, (now() - Number(xs[0])) / 1000) : 0
    let info = null
    try { info = danmakuStream.info() } catch { info = null }
    return {
      ...st,
      sentAt: xs.slice(-30),
      ready: Boolean(Number(st.count) > 0),
      /* 2026-11-23：排障口径三列：片源原始条数 / 过滤后可用条数 / 实际发出条数。 */
      raw: Number(info?.count ?? st.count ?? 0),
      usable: Number(info?.usable ?? st.usable ?? 0),
      emitted: Number(info?.emitted ?? 0),
      /* 2026-11-27：emitted 要是"**真正发出去**"的条数，不是 danmakuStream
       *   处理过的条数（旧口径混了两个数，排障时看错方向）。 */
      sent: Number(st.sent || 0),
      /* 这一拍为什么没发出去 + 各原因累计次数（排障第一站）。 */
      lastNull: st.lastNull || null,
      nullHist: { ...(st.nullHist || {}) },
      pending: Array.isArray(st.pending) ? st.pending.length : 0,
      skipped: Number(st.skipped || 0),
      firstLineDelayMs: st.firstLineAt && st.readyAt ? Math.max(0, Number(st.firstLineAt) - Number(st.readyAt)) : 0,
      rate30: span ? Math.round((xs.length / span) * 10) / 10 : 0,
      voice: voiceRewriter.info(st.id || S.currentId),
      info,
    }
  }

  const state = () => {
    const pid = String(S.currentId || '')
    const p = pid ? store.get(TYPE, pid) : null
    const idx = indexOf(pid)
    const subjects = store.list(TYPE)
    let pk = null
    try { if (idx) pk = ensurePerformanceKnowledge(idx) } catch { }
    return {
      ok: true,
      current: p ? { id: p.id, name: p.name, version: p.version, counts: { facts: (p.facts || []).length, notes: (p.observations || []).length } } : null,
      subjects: subjects.map((s) => {
        const sp = store.get(TYPE, s.id)
        return { id: s.id, name: s.name, counts: { ...s.counts, notes: (sp?.observations || []).length } }
      }),
      pending: S.pending,
      source: p?.movie?.source || S.lastSource || null,
      sourceUrl: p?.movie?.sourceUrl || '',
      index: idx
        ? { ready: true, stats: indexStats(idx), file: idx.meta?.file || '', preview: idx.preview || null, mode: idx.mode || 'local' }
        : { ready: false, stats: indexStats(null), preview: null, mode: '' },
      plan: S.lastPlan,
      browse: S.lastBrowse,
      live: {
        on: Boolean(settings.liveOn),
        last: S.lastLook,
        lastSpoke: S.lastSpokeText,
        lastSpokeAt: S.lastSpokeAt,
        smart: smartSnapshot(S.lastPos?.sec),
      },
      smart: smartSnapshot(S.lastPos?.sec),
      knowledge: pk
        ? {
          schema: pk.schema, ready: Boolean(pk.ready), count: Number(pk.count || 0),
          labeled: Number(pk.labeled || 0), coverage: Number(pk.coverage || 0),
          timeCoverage: Number(pk.timeCoverage || 0), coveredSec: Number(pk.coveredSec || 0),
          cellsCount: Number(pk.cellsCount || 0), unverifiedCells: Number(pk.unverifiedCells || 0),
          cellsAll: Number(pk.cellsAll || 0),
          beats: (pk.beats || []).slice(0, 120).map((b) => ({
            id: b.id, t0: b.t0, t1: b.t1, kind: b.kind, label: b.label, note: b.note, importance: b.importance,
            source: b.source, verified: b.verified, cellSource: b.cellSource,
            audience: Array.isArray(b.audience) ? b.audience.slice(0, 5) : [],
          })),
        }
        : { schema: '', ready: false, count: 0, labeled: 0, coverage: 0, beats: [] },
      job: S.job ? { id: S.job.id, stage: S.job.stage, pct: S.job.pct, error: S.job.error, mode: S.job.mode } : null,
      lastJobError: S.lastJobError || '',
      /* ⭐ 2026-11-12 弹幕库状态：面板/排障用。 */
      bank: (() => {
        const b = ensureBankLoaded(pid)
        const beats = Array.isArray(b?.beats) ? b.beats : []
        const total = Number(b?.stats?.beatsTotal || beats.length || 0)
        const tier = bankTierOf(b)
        const qualityMissing = Math.max(0, total - tier.qualityDone)
        /* 以实际句数重新算，不盲信旧 stats；旧库 beatsDone=100 但 65 拍只有 1~8 句，
         * 必须在 state 里如实显示为未完成，warmPerformance 才不会把 1~8 句当完成。 */
        const localSec = Math.max(0, Number(S.lastPos?.sec ?? position()?.sec ?? 0) || 0)
        const windowCovered = b ? bankWindowReady(b, localSec, 30, pk) : false
        return {
          ready: Boolean(b && tier.tier === 'ready' && total > 0),
          /* 整片还是 partial 时，只要当前播放窗口连续有台词就能发，不再一票否决。 */
          playable: Boolean(b && total > 0 && (tier.tier !== 'partial' || windowCovered)),
          windowCovered,
          status: b ? (tier.tier === 'usable' && b.status !== 'building' ? 'usable' : b.status) : 'none',
          qualityTier: tier.tier,
          usable: Boolean(b && tier.tier === 'usable'),
          silent: tier.silent,
          beats: beats.length,
          beatsTotal: total,
          beatsDone: tier.qualityDone,
          beatsAny: tier.beatsAny,
          structuralMissing: tier.structuralMissing,
          /* missing = 完全没有词的拍（会真空窗）；qualityMissing = 没到每拍 9 句。 */
          missing: tier.structuralMissing,
          qualityMissing,
          qualityCoverage: tier.coverage,
          coverage: tier.coverage,
          densityLps: tier.densityLps,
          densityMinLps: Number(densityProfile(b?.density || settings.danmakuDensity || 'normal').lpsMin) || 0,
          densityOk: tier.densityOk,
          lines: b ? (b.beats || []).reduce((n, x) => n + (Array.isArray(x.lines) ? x.lines.length : 0), 0) : 0,
          builtAt: b ? Number(b.updatedAt || b.builtAt || 0) : 0,
          job: bankJobView(S.bank.job),
          lastError: S.bank.lastError || '',
        }
      })(),
      /* ⭐⭐ 2026-11-22 真实弹幕流状态：点开多久出第一条、30 秒多少条、换片几次。 */
      stream: streamState(),
      /* ⭐⭐ 2026-11-26 首帧快线状态：不依赖 bank/stream 的那一条。 */
      firstLine: {
        id: String(S.firstLine?.id || ''),
        atSec: Number.isFinite(Number(S.firstLine?.atSec)) ? Number(S.firstLine.atSec) : null,
        text: String(S.firstLine?.text || ''),
        evidence: String(S.firstLine?.evidence || ''),
        source: String(S.firstLine?.source || ''),
        readyAt: Number(S.firstLine?.readyAt || 0),
        sentAt: Number(S.firstLine?.sentAt || 0),
        attempts: Number(S.firstLine?.attempts || 0),
        busy: Boolean(S.firstLine?.busy),
        lastError: String(S.firstLine?.lastError || ''),
      },
      /* ⭐ 2026-11-22 画面指纹/密度状态：面板能看到“实际多少条/秒、队列多旧、哪句被指纹拦了”。 */
      visual: { ...S.visual },
      /* ⭐⭐ 2026-11-27 统一运行时快照：时钟/会话/发送器账本。
       *   排障第一站就是这里：mode=switching 说明页面换了片，
       *   nullHist 说明这一拍到底卡在哪个闸，scheduler 账本说明被谁挡了。 */
      runtime: {
        clock: { ...(S.runtime?.clock || {}) },
        session: { ...(S.runtime?.session || {}) },
        scheduler: (() => { try { return scheduler.snapshot() } catch { return {} } })(),
      },
      density: densityState(settings.danmakuDensity || 'normal', (() => {
        try {
          const arr = [...(S.performance.sentAt || []), ...(S.stream.sentAt || [])]
            .filter((x) => now() - Number(x) < 5000)
          return arr.length / 5
        } catch { return 0 }
      })()),
      sheetJob: S.sheetJob ? { id: S.sheetJob.id, stage: S.sheetJob.stage, pct: S.sheetJob.pct, done: S.sheetJob.done, total: S.sheetJob.total, cells: S.sheetJob.cells || 0, error: S.sheetJob.error } : null,
      lastSheetError: S.lastSheetError || '',
      siteDanmaku: S.lastSiteDanmaku ? { ...S.lastSiteDanmaku } : null,
      window: S.lastWindow,
      event: S.lastEvent,
      bridge: S.bridge,
      capture: S.lastCapture || null,
      browserUrl: S.browserUrl,
      auto: S.lastAuto,
      position: S.lastPos,
      seek: S.lastSeek,
      pause: S.lastPause,
      resume: S.lastResume,
      costs: { ...S.costs },
      taste: pid ? { ...tasteOf(pid), advice: tasteAdvice(tasteOf(pid)) } : null,
      sites: siteLearningSummary(siteBook),
      settings: {
        liveOn: Boolean(settings.liveOn),
        quiet: Boolean(settings.quiet),
        horror: Boolean(settings.horror),
        labelLimit: num(settings.labelLimit, 40),
        lookGapSec: num(settings.lookGapSec, 60),
        threshold: num(settings.threshold, 0.08),
        anchor: settings.anchorAt > 0 ? formatTimecode(settings.anchorSec) : '',
        sourceUrl: settings.sourceUrl || '',
        maxSheets: num(settings.maxSheets, 12),
        sheetEverySec: num(settings.sheetEverySec, 10),
        sheetCols: num(settings.sheetCols, 5),
        sheetRows: num(settings.sheetRows, 5),
        sheetMaxCells: num(settings.sheetMaxCells, 100),
        tasteAuto: Boolean(settings.tasteAuto),
        browserCdpPort: num(settings.browserCdpPort, 0),
        autoDetect: Boolean(settings.autoDetect),
        autoIndex: Boolean(settings.autoIndex),
        smartOn: Boolean(settings.smartOn),
        knowledgeOn: Boolean(settings.knowledgeOn),
        performanceOn: Boolean(settings.performanceOn),
        performanceGapSec: num(settings.performanceGapSec, 1),
        performanceQueueLow: num(settings.performanceQueueLow, 40),
        performanceBeatSec: num(settings.performanceBeatSec, 3),
        smartGapSec: num(settings.smartGapSec, 5),
        smartPerMinute: num(settings.smartPerMinute, 12),
        smartPerMovie: num(settings.smartPerMovie, 120),
        t0EverySec: num(settings.t0EverySec, 2),
        danmakuForm: settings.danmakuForm || 'mix',
        danmakuDensity: settings.danmakuDensity || 'normal',
        shieldOn: Boolean(settings.shieldOn),
        antiSpoiler: Boolean(settings.antiSpoiler),
        baselineCompare: Boolean(settings.baselineCompare),
      },
    }
  }

  const setSetting = (key, value) => {
    if (!(key in DEFAULT_SETTINGS)) return { ok: false, error: '没有这个设置项' }
    /* ⭐ 2026-11-12 面板四档：少/正常/多/满屏。只认这四个值。 */
    if (key === 'danmakuDensity') {
      const v = String(value || '')
      if (!['low', 'normal', 'high', 'shield'].includes(v)) return { ok: false, error: '没有这个密度档' }
      settings[key] = v
      saveSettings()
      /* 换了密度 = 换供料量：清掉旧池，按新档位重新备货。 */
      try {
        S.performance.queue = []
        S.performance.generatedUntil = 0
        S.performance.lastBatchKey = ''
        /* 弹幕库也要按新密度重建（不同档位每拍句数不同）。 */
        S.bank.loaded = null
        S.bank.lastAutoKickAt = 0
        S.bank.lastAutoKickId = ''
        if (S.bank.job) { S.bank.job.cancelled = true; try { S.bank.job.abort?.abort?.() } catch { } S.bank.job = null }
      } catch { }
      setTimeout(() => { try { warmPerformance() } catch { } }, 80)
      return { ok: true, settings: state().settings }
    }
    const before = settings[key]
    if (typeof DEFAULT_SETTINGS[key] === 'boolean') settings[key] = Boolean(value)
    else if (typeof DEFAULT_SETTINGS[key] === 'number') settings[key] = num(value, DEFAULT_SETTINGS[key])
    else settings[key] = String(value ?? '')
    saveSettings()
    if (key === 'performanceBeatSec') {
      try { S.performance.knowledgeKey = '' } catch { }
    }
    /* 电影陪伴从关到开 = 开始一场观影（口味样本 +1） */
    if (key === 'liveOn' && !before && settings.liveOn) {
      noteTaste(S.currentId, 'session')
      try {
        const idx = indexOf()
        if (idx) {
          ensurePerformanceKnowledge(idx)
          maybeKickKnowledgeScan(idx)
        }
      } catch (e) { log('启动预处理失败：' + String(e?.message || e)) }
    }
    /* ⭐ 2026-11-07：关掉电影陪伴也必须立刻收掉旧队列/全屏层。
     * 否则页面已经“关了”，电影弹幕还会按旧队列继续飘到结束。 */
    if (key === 'liveOn' && before && !settings.liveOn) {
      try { resetLiveState() } catch { }
      try { deps.clearDanmaku?.('movie-off') } catch { }
      try { deps.stopDanmakuLayer?.('movie-off') } catch { }
    }
    return { ok: true, settings: state().settings }
  }

  /** 面板「测一下浏览器桥」：主动探一次 CDP，结果写回 S.bridge 并如实返回。 */
  const probeBridge = async () => {
    try {
      const b = await browserBridge.probe({ site: S.lastSource?.site, force: true })
      if (b) S.bridge = { ...b, at: now() }
      return b || { ok: false, error: '没连上（没有可连的 CDP 端口）' }
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200) }
    }
  }

  return {
    store, state, tick, onWindowEvent, onWindowStatus,
    identify, confirm, create, select, remove,
    startIndex, cancelIndex, indexOf, setFile, labelIndex,
    /* ⭐ 2026-11-12：弹幕库（索引/选片期预生成，整场落盘）。 */
    startBankBuild, cancelBankBuild,
    /* ⭐ 2026-11-08 P3：索引文件上限（启动清一次历史遗留，之后每次写索引顺手清）。 */
    pruneIndexFiles,
    startSheetScan, cancelSheetScan, browse, search, inspect,
    rateTaste, applyTaste,
    setAnchor, position, plan, smartTick, performanceTick, pumpPerformance, pumpStream,
    primeFirstLine, pumpFirstLine,
    look, organize, comment, setSetting, onPlayerTime, onVideoRect, onSmtc,
    probeBridge, streamState,
    get settings() { return { ...settings } },
    _S: S,
  }
}
