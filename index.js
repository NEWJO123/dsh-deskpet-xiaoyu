/**
 * dsh-deskpet-xiaoyu —— 宿主半端（桌宠：浮在所有窗口上的置顶透明窗）
 * ============================================================================
 *
 * ⭐⭐ 2026-10-25 深夜 主人定下的架构（原话）：
 *   「宠物，单独要做一个模块，然后要有一个联动抖音插件的选项就行了」
 *
 *   所以在做的事：**把桌宠从 dsh-douyin-scroll 里搬出来，独立成一个插件。**
 *   搬之前它长在抖音插件里（index.js 里混着 petKeeper / pet-page 路由 / 宿主进程），
 *   主人要的是「宠物是宠物，抖音是抖音，中间一条可选的数据线」。
 *
 * ## 本插件的职责（全部）
 *   ① 窗口进程：拉起/收掉 tools/pet-host/PetHost.exe（C# + WebView2，真透明逐像素）
 *   ② 配置：petOn / petPersona / 弹幕三态 / 按钮条 / 语音（+ 音色）
 *   ③ 状态文件：每拍写 pet-window-state.json，窗口轮询它
 *   ④ 意图文件：窗口右键菜单写 pet-cmd.json，keeper 每拍应用（不走 HTTP —— 代理会坑）
 *   ⑤ HTTP /api/deskpet/*：页面要的那几个接口（diary / chat / reply / tts / asset）
 *
 * ## 与别的插件的连接（这是本次拆分的核心设计）
 *   **宠物不认识抖音。** 它只认一个叫「状态源」的形状：
 *
 *       { state, activity, note, at }
 *
 *   谁想给她提供"这一刻在干嘛"，就往 ctx 里注册一个 provider：
 *
 *       ctx.provide('deskpetStateSource', { name, read })   // 插件侧
 *       const srcs = ctx.get('deskpetStateSource')          // 宠物侧
 *
 *   ⇒ 抖音插件注册一个，她就会跟着抖音干活的状态说话；
 *   ⇒ 不装抖音 / 关了联动 ⇒ 她自己也能活（内置 idle 台词，状态自己算）。
 *   ⚠️ 反过来**不行**：宠物侧绝不许出现 `douyin` 字样去读它的家目录。
 *     这是主人「一个插件一份职责」的硬要求，也是 2026-10-21 人设串味事故的教训。
 *
 * ## 素材
 *   assets/pet/（主人私货，.gitignore 已挡）—— 没素材时窗口不拉起、面板提示。
 *   公开仓库只带构建脚本，谁装都能换自己的皮。
 */
import { spawn, spawnSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync, readdirSync, statSync, unlinkSync, renameSync, appendFileSync } from 'node:fs'
import { join, dirname, extname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import zMod from '@deepseek-ai/schemastery'
import {
  cleanForSpeech, synthesize, resolvePython, pickVoice, makeTtsCache,
  sweepTtsDir, looksLikeMp3, MAX_TEXT, DEFAULT_VOICE, CN_VOICES, SYSTEM_VOICE,
  splitSpeechText, countSpeechChars, createTtsWorker,
} from './lib/pet-tts.mjs?v=18'
import { createSpeechQueue } from './lib/pet-speech.mjs?v=12'
import { createCrosstalk, UNSAFE as UNSAFE_FOR_JOKE } from './lib/pet-crosstalk.mjs?v=19'
/* ⭐⭐ 2026-11-08 第一阶段：她能帮你动手（按需创建 agent，干完就散）。
 *   用户能感知的只有气泡里那句「我看看…」，工具名一律映射成内心独白。 */
import {
  runPetTask, innerVoiceOf, classifyCommand, askLineFor, createAskQueue,
  ASK_ACTIONS, PET_OWN_TOOLS, looksLikeChore, secretPathOf,
} from './lib/pet-agent.mjs?v=20'
import { pickExecutor } from './lib/pet-dispatch.mjs'
/* ⭐ 桌宠形象库（2026-11-05）：自己解 zip，不引新依赖；导入包住状态目录 skins/。
 *   2026-12-15（v13）：补打包侧 —— packSkin / exportSkin / inspectPackage / zipEntries。 */
import { createSkins, BUILTIN_ID, PERSONAS, SKIN_ACTION_IDS } from './lib/pet-skin.mjs?v=13'
/* ⭐ 创意工坊（2026-12-15）：索引 / 缓存 / 安装校验 / 导出，逻辑全在 lib 里。 */
import { createWorkshop, DEFAULT_INDEX_URL } from './lib/pet-workshop.mjs?v=1'
/* ⭐ 语音档案库：只管档案存储与 /pet/tts 参数翻译；合成仍走 lib/pet-tts.mjs。 */
import { createVoiceProfiles } from './lib/pet-voice.mjs?v=7'
/* ⭐ Pet Studio：表情库 / rig 设置的存储、校验、导入导出。 */
import { createStudio } from './lib/pet-studio.mjs?v=9'
/* ⭐ 双桌宠名册：两只进程各自的形象/人格/语音解析。 */
import { createCast } from './lib/pet-cast.mjs?v=11'
/* 🔴🔴 2026-10-28 深夜（主人：「小鱼重复了观众的气泡，没有回应」抓出来的）
 *   lib 导入全部带 ?v= 版本指纹：DSH 重载插件时**只重新执行 index.js**，
 *   而 Node 的 ESM 缓存按 URL 记模块 —— './lib/xxx.mjs' 这种不带查询的 URL
 *   永远命中缓存 ⇒ lib 改了进程里还是老代码（今晚 ③ 一直是空的就是它）。
 *   ⭐ 规矩：**以后每次改了 lib/ 下任何文件，这里所有 ?v= 一起 +1**。 */
/* 🔴🔴 2026-10-26 搬家漏掉的三块（主人：「现在你专注弄我们开发的桌宠」时查出来的）
 *
 *   `lib/pet-brain.mjs`（她的脑子：时间/日期/跳舞/挥手/困/喂饭 + 真模型）和
 *   `lib/pet-observe.mjs`（她的眼睛：看主人在干嘛）**跟着代码搬过来了，但 index.js 一行没 import**。
 *   ⇒ 她对"现在几点了""跳个舞""今天几号"一律回「嗯嗯，鱼在听呢」，
 *     主人以前就为这个骂过（「收到消息乱回？」），拆分时原封不动又退回去了。
 *   ⇒ 她的「所思所想」也只剩状态文件里那句旧话，没人更新。
 *
 *   教训：**文件搬过来不等于功能搬过来**。selfcheck 第 12 段现在专门守这个
 *   （lib/ 里每个模块都必须有真 import，孤儿就报错）。
 */
/* ⚠️ ESM 会缓存同一路径的模块 ⇒ 改了 lib/pet-brain.mjs 就把 ?v= 加一，
   否则热重载后还是跑旧的（主人看到的"改了没生效"多半是这个）。
   v=11：2026-10-28 加 periodOf/timeBlock/timeConflict（时段铁律 + 后置检查）。
   v=12：2026-10-28 加 OWNER_LINE + 本地意图「你主人呢」。
   v=13：2026-10-28 加 liveWordBad（直播模式不许说桌角/桌面，要说屏幕里）。
   v=14：2026-10-28 晚 OWNER_LINE 改口「就是这个账号的主人呀，偷偷出来直播」。 */
import {
  matchLocalIntent, askModel, runAction, buildSystem as buildPersonaSystem,
  periodOf, timeConflict, liveWordBad,
} from './lib/pet-brain.mjs?v=30'
import { translateEvents } from './lib/pet-observe.mjs?v=9'
/* ⛔ 2026-11-11 底层绝对禁令：陪伴感第一。见 lib/pet-contract.mjs。 */
import { assertCompanionFirst } from './lib/pet-contract.mjs?v=1'
/* ⭐⭐ 鲸鱼任务机（2026-10-30 V1）—— 真·多步骤电脑操作：
 *    llm 逐轮规划（严格 JSON）+ Windows-MCP 执行 + 结果回喂 + 证据验收，
 *    中断 = 进程内 abort，点击桌宠立即生效（见 lib/pet-task.mjs 头注释）。 */
import { createTaskManager, bubbleForTask } from './lib/pet-task.mjs?v=20'
/* ⭐ 2026-11-28：固定剧本层（语音/文字命中特定话术 → 跑本机脚本；没环境的用户不接管） */
import { matchScript, createScriptBridge, SCRIPT_TABLE } from './lib/pet-script.mjs?v=1'
import { createAgentDesktopService } from './lib/pet-agentdesktop.mjs?v=4'
import { playNativeLocal, playSimple, DEMO_TWINKLE } from './lib/pet-piano.mjs?v=4'
/* ⭐⭐ V1.1 主动感知与陪伴系统（2026-10-30）——
 *    场景观察（pwsh 标题+亮度指标，纯读屏）+ 人格主动弹幕 + 恐怖护体 +
 *    五子棋辅助（棋盘扫描 + 引擎 + 独立标记层）+ 语音指令（本地 faster-whisper）。
 *    全部由 lib/pet-companion.mjs 统一调度，模式见它的头注释。 */
import { createCompanion } from './lib/pet-companion.mjs?v=12'
/* ⭐ 2026-11-07 情绪余温：场景看懂之后，恐怖/悲伤/激情要**真的影响她怎么说**。
 *   纯状态机（不调模型）：输入场景+可见文字，输出气泡语速/表情/语音音调/弹幕样式。 */
import { createMood } from './lib/pet-mood.mjs?v=1'
/* ⭐⭐⭐ V2 真视觉（2026-10-30 开发第二阶段）——
 *    DSH 原生图片输入：截图 → attachments.saveImage → ImageBlock → llm.stream。
 *    调用前必须自查路由 inputModalities（否则图会被**静默降级**成占位文本）。
 *    隐私：总开关默认关 + 逐场景授权 + 只截前台窗口 + 每次外发写 vision.log。
 *    成本：每小时/每天两次预算闸，token 从流里的 usage chunk 实测累加。 */
import { createVision } from './lib/pet-vision.mjs?v=29'
/* ⭐ 2026-11-11 视觉路由成绩单：两台机器可用的模型不一样，谁靠得住只能靠本机实测。
 *   纯统计（读 vision.log + decision.log），不联网、不采集新数据。 */
import { summarizeRoutes, routeBadge, parseLines } from './lib/pet-vision-stats.mjs?v=1'
/* ⭐ 2026-11-05 页面文字：UIA 优先、本地 OCR 兜底的前台窗口文字读取。 */
import { createTextReader } from './lib/pet-read-text.mjs?v=1'
/* ⭐⭐⭐ V2 感知与决策（2026-10-30 开发第三/四阶段）——
 *    定时读**便宜信号**（窗口标题+亮度/帧差，0 token）→ 判断"这一拍要不要花一次视觉调用"
 *    （场景变了/画面剧变/到点了）→ 真的去看 → 置信度够就飘一条弹幕。
 *    每一步写 decision.log：**她为什么开口、为什么闭嘴**，事后能复盘。 */
import { createPerceiver } from './lib/pet-perceive.mjs?v=17'
/* ⭐⭐⭐ V2 三层地基（2026-10-30 第三/四阶段）：
 *    L1 场景身份（指纹库：认得"这是饥荒/这是 PotPlayer"，不只是"是个游戏"）
 *    L2 适配器契约（一个场景一个文件，新增场景不改核心）
 *    L5 出口仲裁（所有"她要说话"走一个门，按优先级决定弹幕还是气泡） */
import { createSceneResolver } from './lib/scene.mjs?v=8'
import { requestAuthPolicy, requestRejectionStatus } from './lib/pet-http-trust.mjs?v=1'
/* ⭐ 2026-11-07 轻量活动理解：复用窗口 watcher 的 700ms 心跳 + 输入空闲 +
 *   浏览器地址栏 + 媒体标题，规则优先（0 token）地判断主人在干嘛。 */
import { createActivityTracker } from './lib/pet-activity.mjs?v=6'
/* ⭐ 2026-11-07 表达层：事实 → 人格化的一句话；不把 activity 原文直接念出来。 */
import { createSpeechEngine } from './lib/pet-voice-line.mjs?v=9'
/* ⭐ 2026-11-08 P2：路由分组（把 index.js 的巨型 handle 一块块搬出去）。 */
import { createMemoryRoutes, createDiaryRoutes, createObserveRoutes, createRouteTable } from './lib/pet-routes.mjs?v=8'
/* ⭐ 2026-11-07 ESTJ 法官小鱼：视频/游戏画面 → 本鱼法庭判词（走现有视觉预算）。 */
import { createJudge } from './lib/pet-judge.mjs?v=5'
/* ⭐ 2026-11-07 自定义小鱼：纯数据规则，便于单测且不碰形象/声音。 */
import {
  CUSTOM_DEFAULTS, cleanCustomPersona, mergeCustomPersona,
  isCustomPersonaId, isPersonaId, newCustomPersonaId,
  MAX_CUSTOM_PERSONAS, MBTI_OPTIONS, BUILTIN_PERSONA_IDS,
} from './lib/pet-custom-persona.mjs?v=6'
import { scanGameLibraries } from './lib/pet-game-library.mjs?v=2'
import { createAdapterRegistry } from './lib/adapter.mjs?v=1'
import { createOutlet } from './lib/outlet.mjs?v=1'
/* ⭐ 反馈学习（2026-10-30 第四阶段）：主人点她/找她说话 ⇒ 调整主动程度 */
import { createFeedback } from './lib/pet-feedback.mjs?v=3'
/* ⭐⭐ 统一记忆（2026-10-30 方向纠正）：连续上下文 + 跨会话 + 认识过的软件。
 *    之前 sessions/<天>.jsonl 是只写不读的日志；记忆要**被用**才算记忆。 */
import { createMemory } from './lib/pet-memory.mjs?v=2'
/* ⭐⭐ 2026-11-08 记忆库（L1/L2/L3 + 召回缓存）：日记从展示层升级成可召回记忆。
 *   只抄机制、不引依赖；数据全部在 <stateDir>/memory/。 */
import { createMemoryVault, isSensitive, formatMemoryCard, isQuestionLike, cleanMemoryWhat } from './lib/pet-memory-vault.mjs?v=26'
/* ⭐ 2026-11-15 任务档案：她做过什么事 + 每步工具摘要（任务会话归档后靠它回答细节）。 */
import { createTaskArchive } from './lib/pet-task-archive.mjs?v=1'
/* ⭐ 2026-11-15 任务执行目录：跟主人当前打开的窗口走（别再用 DSH 的 profile 目录）。 */
import { createWindowCwd } from './lib/pet-window-cwd.mjs?v=1'
/* ⭐⭐ 2026-11-09 P1：人格档案（出厂空白 + 第一次见面引导 + 称呼收口）。
 *   为什么单独一层：她叫什么、你叫什么，都不该写死在 1000 处模板里。 */
import { createPersonaStore, PRIVATE_PRESETS } from './lib/pet-persona.mjs?v=7'
/* ⭐ 2026-11-24：称呼唯一来源 —— 全局默认（persona.json）+ 形象卡逐项覆盖。 */
import { resolveCall, personaWithCall, applyCallText } from './lib/pet-call.mjs?v=1'
/* ⭐ 2026-11-09 P4.4：去 AI 味（Markdown / 客服套话 / 超长截断）——一个出口统一处理。 */
import { humanize, fishMoneyTalk } from './lib/pet-text.mjs?v=5'
/* ⭐⭐ 2026-11-09 P3：情感双轨（PAD 快变量 + 压力/能量/信任/亲近慢变量 + 关系阶段）。
 *   铁律：LLM 永远不直接写状态 —— 它只可能给结构化评价，数值由这里的公式算。 */
import { createEmotion } from './lib/pet-emotion.mjs?v=3'
/* ⭐⭐ 2026-11-09 P5：多用户记忆命名空间 + 导出/清空 + 可插拔 provider。
 *   换一个 DSH profile ⇒ 她完全不记得上一个人（memory/<profileId>/）。 */
import { createMemoryStore, safeProfileId } from './lib/pet-memory-store.mjs?v=3'
/* ⭐ 2026-11-08 陪伴感：关系心脏（所有功能共享关系上下文/主动闸门）。 */
import { createHeart } from './lib/pet-heart.mjs?v=3'
/* ⭐ 2026-11-12 陪伴感 P0-2：回来那句话用真实素材现编（预写句降级为离线兜底）。 */
import { collectGreetingMaterials, generateGreeting } from './lib/pet-greeting.mjs?v=1'
/* ⭐ 2026-11-20：豆包通话开场白按人格说（纯函数，测试可直接跑）。 */
import { callGreetingFor } from './lib/pet-call-greeting.mjs?v=1'
/* ⭐⭐ 2026-11-01 阶段 1：游戏专区（识别/理解/联网搜索/攻略/主题档案）。
 *   记忆用新的 knowledge/ 档案抽屉；不重写 pet-memory 的观察流水账。 */
import { createGameHub } from './lib/pet-game.mjs?v=53'
/* ⭐⭐ 2026-11-15 游戏陪伴 V2：常驻采集 + 本地快感知（0 token）。
 *   capture 只抓游戏窗口（worker 常驻、不落盘）；fast 只在本地算帧差/运动/闪光事件。
 *   两个都由 index-ui 实例化后注入 gameHub，模块本身不认识面板/配置。 */
import { createGameCapture } from './lib/pet-game-capture.mjs?v=1'
import { createGameFast } from './lib/pet-game-fast.mjs?v=1'
import { createLaunchCueStore, buildLaunchBurst } from './lib/pet-game-launch.mjs?v=4'
/* ⭐⭐ 2026-11-03 电影专区（陪看）：认片 / 抽帧索引（本地算，0 token）/ 提前知道 / 陪看互动 / 观影记忆 */
import { createMovieHub } from './lib/pet-movie.mjs?v=109'
import { captureBurstFrames, captureWindowFrames } from './lib/pet-movie-capture.mjs?v=6'
import { createWindowWatcher } from './lib/pet-window-watch.mjs?v=4'
import { createWebSearch } from './lib/pet-websearch.mjs?v=12'
import { createGuideSites } from './lib/pet-guide-sites.mjs?v=1'
import {
  diaryAdd as diaryAddTo, diaryRead as diaryReadFrom, diaryDays as diaryDaysOf,
} from './lib/pet-diary.mjs?v=11'
/* ⭐ 2026-11-10：日记正文（总结 + 今天做的事）—— 只吃真实素材，模型失败退回模板。 */
import {
  collectDayMaterials, hasMaterial, buildSummaryPrompt, fallbackSummary,
  readDiarySummary, writeDiarySummary, summaryGrounded,
} from './lib/pet-diary-summary.mjs?v=3'
/* ⭐ 2026-11-08：天 key 全插件唯一实现（别再各写一份）。 */
import { todayKey as todayKeyOf } from './lib/pet-day.mjs'
/* ⭐ 她的「心事」（2026-10-26 新做）——
 *   主人原话：「内容不是记录做了什么事，是心事啊！」
 *   ⇒ 日记（她说了什么）和心事（她心里想什么）**分成两条线**，
 *     日记本窗口显示的是心事这条。 */
import {
  thoughtAdd as thoughtAddTo, thoughtRead as thoughtReadFrom, thoughtDays as thoughtDaysOf,
  pickThought as pickThoughtOf, thoughtAllowed,
  thoughtStateRead as thoughtStateReadFrom, thoughtStateWrite as thoughtStateWriteTo,
  thoughtIsActive as thoughtIsActiveAt, thoughtGapMs as thoughtGapMsBase,
  THOUGHT_MAX_PER_DAY,
} from './lib/pet-thoughts.mjs?v=13'
import { pickMoments, attachThoughts, timelineForPrompt } from './lib/pet-diary-timeline.mjs?v=1'
import { weatherForDay } from './lib/pet-weather.mjs?v=1'
/* ⭐⭐ 直播话术（2026-10-26 内容重做）——
 *   主人：「重新设计弹幕，面对的对象是社会上形形色色的人，哥哥姐姐叔叔阿姨」
 *   这一层管：洗敏感字 / 写话（弹幕那句 + 她念的那句）/ 节奏（念完再取下一条）。
 *   ⚠️ 纯函数，能离线单测（lib/live-say-test.mjs）。 */
import { makeLiveComposer, worthFloating, LIB_STAMP, worthReading, isWelcomeWord, isCareAbout, makeRateLimiter } from './lib/live-say.mjs?v=11'
/* ⭐ 表情预设（2026-10-26）——
 *   官方 Anime2.5DRig 的 7 个表情预设 + 每个人格的专属表情表。
 *   后端用它：① /state 报出当前人格的表情清单 ② 人格 json 没写 expressions 时兜底。 */
import {
  OFFICIAL_PRESETS as EXPRESSION_PRESETS,
  expressionsOf as expressionsFor,
} from './lib/pet-expressions.mjs?v=10'
/* ⭐ 2026-11-10 表情向量：情绪 → 9 个连续参数（+ 人格偏好 + MBTI 外露幅度）。
 *   以前"情绪写在脸上"只有一个表情名，强度不可调、人格差别只能靠换表、
 *   MBTI 完全没参与表现。这一层把三件事一起解决。 */
/* ⭐ 2026-11-20 底色层：faceField(PAD) 连续插值取代「按表情名查一张脸」。
 *   faceOf 仍然导出（离散标签那张表还在，Studio/测试用），但运行时不走它了。 */
import { faceField, degradeFace, capabilityReport, expressOf } from './lib/pet-face.mjs?v=2'
/* ⭐ 2026-11-10 主人：「点击桌宠预设碎碎念要重新设计，不是有记忆吗？不是有人格吗？
 *   该预设里有的应该是这种东西，并且会刷新」——这套把记忆+人格+时间长成台词。 */
import {
  buildDynamicLines, needsRefresh as dynamicLinesNeedRefresh, REFRESH_MS as DYNAMIC_LINES_REFRESH_MS,
  freshLineAllowed,
} from './lib/pet-dynamic-lines.mjs?v=8'
const z = zMod?.default ?? zMod ?? null

const pluginDir = dirname(fileURLToPath(import.meta.url))

/** 2026-11-14：主人说「去找豆姐聊会天」也是拨打豆包电话。
 *  原来只认「打电话/通话」，这种口语会掉进普通聊天，模型还会答成
 *  「好呀，主人去吧」——完全反了。这里把「找/和/跟/与 + 豆包别名 + 聊/说」
 *  也算成拨号意图；否定句（别/不想/不用）不拨。
 *  ⭐ 导出是为了让路由测试直接验这句话，不用真的去拨号。 */
export const isDoubaoCallRequest = (text) => {
  const s = String(text || '').trim()
  if (!s) return false
  if (/(?:别|不想|不用|不找|不聊)(?:去|找|和|跟|与)?(?:豆包|豆姐|豆宝)/.test(s)) return false
  return [
    /(?:豆包|豆姐|豆宝|doubao).{0,10}(?:打|拨).{0,8}(?:电话|通话)/i,
    /(?:打|拨).{0,8}(?:电话|通话).{0,10}(?:豆包|豆姐|豆宝)/i,
    /(?:找|和|跟|与|去).{0,6}(?:豆包|豆姐|豆宝).{0,10}(?:聊|说|唠|讲话)/i,
    /(?:豆包|豆姐|豆宝).{0,8}(?:聊会天|聊会儿天|聊聊|聊天|说说话|唠唠)/i,
  ].some((re) => re.test(s))
}

export const name = 'deskpet'
export const inject = ['webServer', 'tools', 'settings']

export const Config = !z ? undefined : z.object({
  /** 桌宠总开关：关 = 窗口收掉、keeper 不再拉起 */
  petOn: z.boolean().default(true).extra('volatile', true),
  /** MBTI 人格：infp（治愈）/ entp（毒舌）/ esfp（元气）/ istj（维修工） */
  petPersona: z.string().default('infp').extra('volatile', true),
  /** 弹幕总开关（老字段，跟着 petDanmakuMode 走，兼容旧窗口/旧面板） */
  petDanmaku: z.boolean().default(false).extra('volatile', true),
  /** 弹幕三态：off / local（她身边）/ full（铺满整屏） */
  petDanmakuMode: z.string().default('off').extra('volatile', true),
  /**
   * ⭐⭐ 字幕模式（主人 2026-10-26：「现在是默认模式，直播间模式，这两个要有按钮，
   *   右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」）
   *
   *   normal = 普通模式（默认）：她自己碎碎念 + 跟主人聊天
   *   live   = 直播间模式：她的嘴改成**念直播间的评论和礼物**，
   *             对着的是形形色色的观众（哥哥姐姐叔叔阿姨）
   *
   * ⚠️ 跟 petDanmakuMode 的关系（两个维度，别混）：
   *   · petDanmakuMode = **弹幕飘在哪**（关 / 她身边 / 满屏）
   *   · petSubtitleMode = **她的嘴说什么**（自己的话 / 直播间的观众的话）
   *   ⇒ 直播间模式下弹幕照样能选飘哪儿；普通模式下弹幕只飘她自己的话。
   */
  petSubtitleMode: z.string().default('normal').extra('volatile', true),
  /** 底部按钮条显示/隐藏（主人 2026-10-25：「最低排按钮要可以隐藏」） */
  petToolbar: z.boolean().default(true).extra('volatile', true),
  /**
   * 拖动方式（2026-11-01 主人：「我想切换，原生的怎么做」）：
   *   custom = 小鱼自己跟光标（默认）—— 能拖出屏幕顶边，也能拖到屏幕外；
   *   native = Windows 自带的窗口移动循环 —— 最顺滑，但系统规定拖不过屏幕顶边。
   * 值会写进 pet-window-state.json 的 dragMode，宿主每次起手拖时读。
   */
  petDragMode: z.string().default('custom').extra('volatile', true),
  /** 语音输出开关（默认关：突然出声会吓人，主人自己开） */
  petVoice: z.boolean().default(false).extra('volatile', true),
  /** 语音音色（edge-tts ShortName）。留空 = zh-CN-XiaoyiNeural */
  petVoiceName: z.string().default(DEFAULT_VOICE).extra('volatile', true),
  /**
   * ⭐ 联动别的插件（主人：「要有一个联动抖音插件的选项就行了」）
   *   off  = 谁都不联动，她自己待着
   *   auto = 有状态源就用（默认）
   *   on   = 必须有状态源，没有就在面板明说"没接上"（不假装）
   */
  petLink: z.string().default('auto').extra('volatile', true),
  /**
   * ⭐ 弹幕聊天模式（主人 2026-10-25 第 6 条）
   *   「我输入对话，她就用弹幕回我，防止我看不到可以滚动文字」
   * 🔴 2026-10-26 补：这个开关以前**只存在于页面内存里**，从来没进过配置 ——
   *    所以它"开了"之后活不过 20 秒（被状态文件回灌顶掉），主人报的就是
   *    「弹幕聊天模式点了没反应」。⇒ 现在它是一个真正的配置项，能存住。
   */
  petChatViaDanmaku: z.boolean().default(false).extra('volatile', true),
  /**
   * ⭐ 2026-10-27 主人：「在右键菜单里，弹幕的二级添加关闭预设弹幕的功能，
   *    关闭之后飘的弹幕都是联动弹幕」
   *   true = **关掉预设弹幕** ⇒ 屏幕上只飘联动（她说的话/观众评论/短评/思考），
   *          不再自动飘人格台词池里那些碎碎念。
   *   ⚠️ 默认 false（预设弹幕开着），跟以前行为一致。
   */
  petDanmakuPresetOff: z.boolean().default(false).extra('volatile', true),
  /**
   * ⭐ 弹幕/字幕出现方式（2026-11-07 主人：按钮，流动/突然出现/混合）：
   *   scroll = 飘过（从右往左）
   *   pop    = 突然出现（原地冒出、停留、淡出）
   *   fixed  = 停一下（顶部/底部固定槽位）
   *   mix    = 混合（按内容自动搭配）
   */
  petDanmakuForm: z.string().default('mix').extra('volatile', true),
  /**
   * ⭐ 2026-11-13 主人问「字幕数量在哪调节」：
   *   全屏预设弹幕的**数量档**。low / normal / high / shield。
   *   默认 high = 和之前完全一样（不改变现有观感）。
   *   ⚠️ 只影响她自己的预设碎碎念；观众评论/她说的话/电影游戏弹幕各有自己的节奏，不抢。
   */
  petDanmakuDensity: z.string().default('high').extra('volatile', true),
  /**
   * ⭐ 她的心事：兼容旧配置；实际调度由 lib/pet-thoughts.mjs 决定。
   */
  petThoughtGap: z.number().default(2_700_000).extra('volatile', true),
  /** ⭐ 2026-11-08 记忆库总开关：聊天时召回、聊天后写入、每日整理。 */
  petMemoryVault: z.boolean().default(true).extra('volatile', true),
  /** ⭐ 2026-11-09 P5：可插拔记忆 provider。
   *  空 = 内置本地记忆；填 http(s) 地址 = 接外部记忆服务（失败自动退回内置）。
   *  ⚠️ 用字符串而不是对象：这套配置系统的 zod 是精简实现，z.any()/optional 不存在。 */
  petMemoryProvider: z.string().default(''),
  /**
   * ⭐⭐ 2026-11-08：「她能动手」——**全插件唯一的动手开关**。
   *   默认 **true** —— 主人原话「我让她干活都干不了，要等同于现在跟你聊天」。
   *
   *   2026-11-08 P0 合并：原来有两个开关（petHands = agent 命令行/文件，
   *   petTask = windows-mcp 模拟鼠标键盘），主人根本分不清该开哪个。
   *   ⇒ 现在面板只有一个开关；内部按任务类型自动分流（lib/pet-dispatch.mjs）：
   *     · 文件/命令/查询/联网 → DSH agent（快、准）
   *     · 点按钮/截图/拖窗口这类纯 GUI 操作 → windows-mcp 任务机
   *   关掉之后她只会说话，不会动手（两条路都关）。
   *   ⚠️ 不做权限矩阵、不做工具勾选、不显示 token 预算。
   *   危险操作她自己用话问（气泡上两个按钮），不走系统审批弹窗。
   */
  petHands: z.boolean().default(true).extra('volatile', true),
  /** 桌面工具服务：agent-desktop（2026-11-09 起唯一默认；windows-mcp 已卸载） */
  petToolProvider: z.string().default('agent-desktop').extra('volatile', true),
  /** 可选：agent-desktop.exe 路径；空 = 插件内置 tools/agent-desktop/agent-desktop-win32-x64.exe */
  petAgentDesktopPath: z.string().default('').extra('volatile', true),
  /* ⭐ 2026-11-28：固定剧本开关（默认 false）。
   *   打开后，特定话术（如「小鱼小鱼，帮我找个女朋友」）会直接跑本机脚本，
   *   而不是走任务机/模型规划。没装脚本的用户保持默认 false ⇒ 行为与以前完全一样。 */
  petScripts: z.boolean().default(false).extra('volatile', true),
  /** 剧本执行脚本路径（本机 _ad_do.ps1）；空 = 未安装，剧本永不接管。 */
  petScriptPath: z.string().default('').extra('volatile', true),
  /* ⭐ 小小鱼（2026-10-31）：平时在桌宠身边绕圈的小影子。
   *  只管"平时显不显示"——布置任务时她**一定**出现（脱离→屏幕中央徘徊→思考中→回桌宠→消失）。 */
  petMinnow: z.boolean().default(true).extra('volatile', true),
  /* ⭐ 2026-11-09：小小鱼的窗口形态。
   *  follow（默认）= 360×260 小窗跟着鱼走（每帧待合成 ~1.2MB，粉色小鱼同量级）
   *  full           = 旧的全屏透明层（2388×1583，~14.4MB/帧）—— 一键回退用
   *  改这个值后 PetHost 会在下一拍（500ms）重建鲸鱼窗，不用重打包。 */
  petWhaleWindow: z.string().default('follow').extra('volatile', true),
  /** 电影智能弹幕是否允许自动打开弹幕层（默认 true：优先局域；主人手动选 full/off 仍尊重） */
  petMovieAutoDanmaku: z.boolean().default(true).extra('volatile', true),
  /** 单个任务的步数预算（防绕圈烧 token） */
  petTaskMaxSteps: z.number().default(10).extra('volatile', true),
  /* ⭐⭐ V1.1 陪伴系统（2026-10-30）：模式与节奏。
   *  off=关 passive=只观察不发言 companion=人格陪伴弹幕（含恐怖护体）
   *  horror=只护体 board=棋局辅助 silent=全静默。默认 off（保守启动）。 */
  petCompanion: z.string().default('off').extra('volatile', true),
  /** 场景观察间隔秒（pwsh 采集一次窗口标题+亮度指标） */
  petObserveSec: z.number().default(20).extra('volatile', true),
  /** 主动弹幕冷却区间秒（每次在区间内随机，避免机械感） */
  petDmMinSec: z.number().default(30).extra('volatile', true),
  petDmMaxSec: z.number().default(90).extra('volatile', true),
  /** 五子棋棋盘屏幕区域 "x,y,w,h"（物理像素）。留空 = 棋局模式不扫描（如实提示） */
  petBoardRegion: z.string().default('').extra('volatile', true),
  /** Python 解释器（语音识别 + 语音合成共用；留空 = 自动探测：插件 venv → python → py -3 → python3） */
  pythonPath: z.string().default('').extra('volatile', true),
  /* ⭐⭐⭐ V2 真视觉（2026-10-30 开发第二阶段）—— 她"看屏幕"的能力。
   * 🔴 总开关默认 **false**：不主动截、不主动传，主人显式打开才看。
   * 🔴 逐场景授权：逗号分隔的场景 kind（video/game/board/web/ide/doc/other），'*' = 全部。
   *    默认只给 video/game/board —— 文档/写代码这类最私密的默认不给。
   * 🔴 预算：每小时/每天两次硬闸（没有它，20 秒一次视觉调用就能烧掉一天额度）。 */
  petVisionOn: z.boolean().default(false).extra('volatile', true),
  petVisionScenes: z.string().default('*').extra('volatile', true),
  /* 2026-11-08 配置精简：视觉预算/看屏间隔/帧差阈值原来有 5 个旋钮，
   * 普通用户根本不会调，调错还会烧钱 ⇒ 全部改成模块内常量：
   *   · 每小时/每天预算仍可由 vision-settings.json 覆盖（游戏专区有按钮）
   *   · 看屏间隔 120s / 游戏间隔 5s / 帧差 25 —— 见 lib/pet-perceive.mjs、lib/pet-game.mjs 的常量。 */
  /** 游戏 HUD 那块的屏幕区域 "x,y,w,h"（物理像素）。留空 = 不做 HUD 级测量 */
  petHudRegion: z.string().default('').extra('volatile', true),
})

export function apply(ctx, config) {
  /* ⛔ 陪伴第一是底层禁令：缺了它，插件不允许启动。
   *   不是功能，不是配置，是所有判断的总标准。 */
  assertCompanionFirst()
  const stateDirOf = (c) => {
    try {
      if (c?.home) return String(c.home)
      /* 🔴 2026-11-07：以前没 home、又没有 APPDATA/DSH_HOME 时，
       *   会落到 **当前工作目录**下的 deskpet/ —— 在 DSH 里 cwd 可能是安装目录
       *   （Program Files，写不进去）⇒ 所有落盘静默失败 ⇒ 设置全丢且零提示。
       *   这次跑模拟器时，它甚至在**插件仓库里**凭空造出了一个 deskpet/。
       *   ⇒ 现在兜底到用户主目录（Windows 上一定是可写的）。 */
      const base = process.env.DSH_HOME || process.env.APPDATA || join(homedir() || tmpdir(), '.dsh')
      return join(base, 'deskpet')
    } catch { return '.' }
  }
  const stateDir = stateDirOf(config)
  /* 🔴 2026-11-07：mkdirSync 原来没包 try/catch ⇒ 家目录路径被一个同名文件占了
   *   （EEXIST）或父目录不可写时，apply 直接抛 ⇒ **插件整个加载失败**，
   *   主人看到的是 DSH 的通用报错，不是人话。
   *   ⇒ 现在：记下原因，继续加载（面板会把原因显示出来）。 */
  let stateDirError = ''
  try {
    mkdirSync(stateDir, { recursive: true })
  } catch (e) {
    stateDirError = `家目录建不出来（${String(e?.message || e)}）—— 请把桌宠的家目录指到一个能写的地方`
    try { ctx.logger?.info?.(`[deskpet] ${stateDirError}`) } catch { }
  }
  const cfgFile = join(stateDir, 'config.json')

  /* 她刚说的话要"保护"多久，不被状态源的播报顶掉（毫秒）。
   * 🔴 2026-10-26：不加这个的话，她回主人一句话、切眼就被
   *    "在一步步做事呢"覆盖（实测过，主人说的是"回复有问题"）。
   *    20 秒够主人读完一句，之后恢复由状态源播报。 */
  const SAY_HOLD_MS = 20_000
  /** 她最后一次"说话"的时刻（内存）。用于压住状态源的播报覆盖。
   *  ⚠️ 不能用磁盘上的 activityAt 判断 —— 那个值来自上一拍的旧文件，
   *     永远比现在早很多 ⇒ 判定恒为"不算刚说过"（实测踩过）。 */
  let lastSayAt = 0
  /* ⭐ 2026-11-09：防复读。同一句长过 6 字的话，30 分钟内不重复占气泡 ——
   *   真机上「我在这儿呢，你忙你的」一天出现好几次，像复读机，不像活人。
   *   聊天回复不受影响（页面自己的回复气泡照常显示），只拦主动播报。 */
  const recentSaid = new Map()

  const log = (msg) => { try { ctx.logger?.info?.(`[deskpet] ${msg}`) } catch { /* 无 logger 就算了 */ } }

  /* ⭐ 2026-11-08 长期记忆库：早于 say()/chat，保证任何一次播报和聊天都能用同一份记忆。
   *   读盘失败时它自己降级为空记忆，不拖垮桌宠启动。 */
  /* ⭐⭐ 2026-11-09 P5：记忆按 DSH 用户隔离。
   *   profileId 取：显式 config.profileId > DSH_PROFILE 环境变量 > home 目录名 > default。
   *   老数据由 store 在第一次启动时**只复制一次**到第一个 profile 的命名空间（源文件保留），
   *   所以老用户升级后记忆不丢；新 profile 打开则是一张白纸。
   *   ⚠️ 这里仍用 raw() 拿到底库实例：index.js 有 40+ 处直接调 vault 的旧方法，
   *      全改成 store 门面会引入异步差异；命名空间隔离只需要底库建在正确目录。 */
  const profileId = (() => {
    try {
      const raw = String(config?.profileId || process.env.DSH_PROFILE || '')
      if (raw) return safeProfileId(raw)
      const home = String(config?.home || '').replace(/[\\/]+$/, '')
      const base = home ? home.split(/[\\/]/).pop() : ''
      return safeProfileId(base || 'default')
    } catch { return 'default' }
  })()
  const memoryProviderCfg = (() => {
    const v = config?.petMemoryProvider
    if (v && typeof v === 'object') return v
    const s = String(v || '').trim()
    if (/^https?:\/\//i.test(s)) return { kind: 'http', endpoint: s }
    return undefined
  })()
  const memoryStore = createMemoryStore({ stateDir, profileId, log, now: () => Date.now(), provider: memoryProviderCfg })
  const vault = memoryStore.raw()
  /* ⭐ 2026-11-21 记忆 P0：清历史脏数据（一次性、幂等）。
   *
   * 现场证据（本机状态目录下 memory/default/memory/atoms.jsonl）：
   *   ① fact「主人所在地是某市（Guizhou / Guiyang）（因为以后查天气…；在帮主人查天气时）」
   *      —— memSave 旧版把 why/where 拼进了正文，碎碎念把它当话题 ⇒「某市那边今天还顺利吗」
   *   ② fact「我有几个窗口呀」—— 问句被记成了事实，还进了 idle 池
   *   ③ event「任务：查一下今天的天气（完成）」—— 任务台账不是记忆
   * 处理：删 ②③；① 去掉四段式元信息后按正确事实重记（source=correction）。
   * 之后 syncProfileFromAtoms() 会用干净原子重建 impression/profileFields。
   */
  const migrateMemoryHygiene = () => {
    try {
      const snapshot = vault.exportAll()
      const all = Array.isArray(snapshot?.atoms) ? snapshot.atoms : []
      let changed = 0
      for (const a of all) {
        if (!a || !a.id) continue
        const text = String(a.text || '').trim()
        if (!text || a.status !== 'active') continue
        /* 问句/数量问句永远不是事实（「我有几个窗口呀」）。只清稳定事实类；
         * event 的叙述里可以合法出现「为什么/几个」等词，不能误伤。 */
        if (['fact', 'preference', 'commitment', 'relationship'].includes(String(a.type || '')) && isQuestionLike(text)) {
          try { vault.deleteAtom(a.id); changed++; log('[memory] 清理问句记忆：' + text.slice(0, 24)) } catch { }
          continue
        }
        /* 任务台账不是长期记忆（只清天气任务那一类，别误伤普通事件）。 */
        if (/^任务[:：]/.test(text) && /天气/.test(text)) {
          try { vault.deleteAtom(a.id); changed++; log('[memory] 清理任务台账：' + text.slice(0, 24)) } catch { }
          continue
        }
        /* 旧版四段式 fact：去掉「（因为…；在…；学到…）」后重记。 */
        if (a.type === 'fact' && /[（(][^）)]*(?:因为|在帮|以后|每次|学到)[^）)]*[）)]/.test(text)) {
          try {
            const clean = cleanMemoryWhat(text)
            const city = /所在地|住在/.test(clean) ? (clean.match(/(?:所在地[:：是]?|住在)([\u4e00-\u9fa5]{2,10})/)?.[1] || '') : ''
            vault.deleteAtom(a.id)
            if (clean) {
              vault.remember({
                text: city ? `主人所在地：${city}` : clean,
                type: 'fact', source: 'correction', importance: Number(a.importance) || 0.7,
                evidence: '记忆卫生迁移：去掉四段式元信息',
              })
            }
            changed++
            log('[memory] 清理四段式事实：' + text.slice(0, 30))
          } catch { }
        }
      }
      if (changed) {
        try { vault.syncProfileFromAtoms() } catch { }
        log(`[memory] 记忆卫生迁移完成：处理 ${changed} 条`)
      }
    } catch (e) {
      log('[memory] 记忆卫生迁移失败：' + String(e?.message || e).slice(0, 80))
    }
  }
  migrateMemoryHygiene()
  /* 🔴 2026-11-19：启动时重建一次「整体印象」。
   *   旧版本把 self/resonance 拼进 impression，留下了一串自我检讨台词；
   *   新版只从稳定事实生成，启动时立刻把那串旧字清掉，不用等 30 分钟整理。 */
  try { vault.syncProfileFromAtoms() } catch { }
  log(`[memory] profile=${profileId} dir=${memoryStore.namespaceDir()}${memoryStore.migrated() ? '（已迁移老记忆）' : ''}`)
  /* ⭐ 2026-11-15 任务档案：任务结束写一条（请求/状态/每步工具摘要/最终回复），
   *   供聊天里回答「上次那件事的细节」，也是 DSH 任务会话归档前的记忆备份。 */
  const taskArchive = createTaskArchive({ stateDir, log, now: () => Date.now() })
  /* ⭐ 2026-11-15：任务执行目录跟当前窗口走（资源管理器/编辑器/终端），
   *  拿不到再回退到 DSH 工作区；profile 目录只做最后兜底。 */
  const windowCwd = createWindowCwd({ pluginDir, log, now: () => Date.now() })
  /* 一次性确认 DSH 的会话归档服务在不在（失败不影响任务，只是「未分组」清不掉）。 */
  let taskArchiveServiceOk = false
  try {
    const reg = ctx.get?.('workspaceRegistry')
    taskArchiveServiceOk = Boolean(reg && typeof reg.archiveSession === 'function')
    log('[task] 会话归档服务：' + (taskArchiveServiceOk ? '可用' : '不可用'))
  } catch (e) { log('[task] 会话归档服务检查失败：' + String(e?.message || e).slice(0, 80)) }

  /* ⭐⭐ 2026-11-14 记忆 brief（唯一只读出口）
   *   两处共用：
   *     ① 豆包通话的自动回复 —— 让她接话时能提到主人真正做过的事，不是编"窗边小鸟"；
   *     ② `ctx.provide('deskpetMemoryBrief')` / `/pet/memory/brief` —— 给抖音插件里
   *        同样叫小鱼的聊天用（记忆以桌宠为准，只读，绝不回写）。
   *   🔴 红线：只输出 privacy=normal 的条目；secret/private 一律跳过。
   *   🔴 没有记忆就是空字符串 —— 不许用"记忆里似乎…"填空。 */
  const memoryBrief = (query, opt = {}) => {
    const empty = { ok: true, text: '', items: [] }
    try {
      if (cfg.petMemoryVault === false) return empty
      const q = String(query || '').trim().slice(0, 300)
      const topK = Math.max(1, Math.min(8, Number(opt.topK) || 4))
      const maxChars = Math.max(100, Math.min(1200, Number(opt.maxChars) || 500))
      const wantFun = Boolean(opt.preferFun)
      const list = []
      const seen = new Set()
      /* 流水账里最没信息量的句式：只写「在等/看不出」，说了等于没说，还会让豆包那头
         觉得她在敷衍。直接不放进记忆卡（当前活动另有 actNow 单独提供，不会丢）。 */
      const BORING_RE = /^(在等|还在|在盯着|在看着|在看智能体|在对话框里|在输入框里|对着空桌面|看不出|看不清|好像在|可能还在)/ 
      const push = (items) => {
        for (const a of (Array.isArray(items) ? items : [])) {
          if (!a || !a.text) continue
          if (a.privacy && a.privacy !== 'normal') continue
          const text = String(a.text).trim()
          if (!text) continue
          if (BORING_RE.test(text) && text.length < 34) continue
          const key = text.replace(/\s+/g, '')
          if (seen.has(key)) continue
          seen.add(key)
          list.push({
            text, type: a.type || 'fact', day: a.day || '', score: Number(a.score) || 0,
            contextKind: String(a.contextKind || ''), contextDetail: String(a.contextDetail || ''),
          })
        }
      }
      if (q) {
        try {
          push(vault.recall(q, {
            topK: Math.max(topK, wantFun ? 8 : topK),
            maxChars: Math.max(maxChars, wantFun ? 900 : maxChars),
          }).items)
        } catch { /* 查询失败走场景 */ }
      }
      if (list.length < 2) {
        try {
          const act = activityTracker ? activityTracker.state() : null
          if (act && act.kind && !['away', 'idle'].includes(String(act.kind))) {
            push(vault.recallForActivity(act, { topK: 2, maxChars: 200 }).items)
          }
        } catch { /* 没有活动上下文就不补 */ }
      }
      /* 最近一天的情节摘要：比重复的「在等 AI」事件更像人话，也只有一段。 */
      if (wantFun || list.length < 3) {
        try {
          const eps = vault.recentEpisodes(1) || []
          for (const e of eps) {
            if (e && e.summary) list.push({ text: String(e.summary).slice(0, 200), type: 'event', day: e.day || '', score: 0, contextKind: 'episode', contextDetail: '' })
          }
        } catch { /* 没有 episode 就算了 */ }
      }
      if (!list.length) {
        try {
          const im = String(vault.exportProfile()?.json?.impression || '').trim()
          if (im) list.push({ text: '你对他的整体印象：' + im.slice(0, 150), type: 'fact', day: '', score: 0, contextKind: '', contextDetail: '' })
        } catch { /* 没画像就空 */ }
      }
      /* ⭐ 有趣度排序：主人要的是「相关的有趣话题」，不是把重复的“在等 AI/看不出在干嘛”念出来。
         偏好/关系/她自己的感受 > 视频/电影/游戏/音乐/B站 > 普通事件；明显重复的流水账降权。
         这只是排序，不改变事实；没有的仍然不会出现。 */
      const rank = (x) => {
        let s = x.score
        if (x.type === 'preference' || x.type === 'relationship' || x.type === 'commitment') s += 0.6
        if (x.type === 'self' || x.type === 'resonance') s += 0.45
        if (/视频|电影|游戏|B站|动漫|音乐|歌|好玩|笑话|故事|旅行|好吃|喜欢|Switch|掌机/.test(x.text)) s += wantFun ? 0.9 : 0.4
        if (wantFun && /自检|日志|代码|插件|推送|智能体|DeepSeek|输入框|等结果/.test(x.text)) s -= 0.8
        if (/^(在等|还在|在盯着|在看着|在看智能体|在对话框|在输入框|对着空桌面|看不出|看不清)/.test(x.text)) s -= 0.5
        if (x.contextKind && /video\.|movie|game|music/i.test(x.contextKind)) s += 0.3
        return s
      }
      list.sort((a, b) => rank(b) - rank(a))
      const picked = list.slice(0, topK)
      const text = formatMemoryCard(picked.map((x) => ({ ...x, type: x.type || 'fact' })), maxChars)
        || picked.map((x) => '- ' + x.text).join('\n').slice(0, maxChars)
      return { ok: true, text, items: picked }
    } catch { return empty }
  }

  /* ⭐⭐ 2026-11-09 P1：人格档案。出厂空白 —— 不预设她叫小鱼、也不预设你叫「主人」。
   *   老用户第一次读到旧 custom-persona.json 时会自动迁移；迁移不出东西就进入
   *   「第一次见面」的两步对话（她先自我介绍，再问你怎么称呼）。 */
  const personaStore = createPersonaStore({ stateDir, log })
  const personaOf = () => {
    try { return personaStore.get() } catch { return { selfName: '小鱼', address: '', metAt: 0, onboarded: false, preset: '' } }
  }
  /* ⭐ 2026-11-24：当前生效称呼。skins/cast 还没初始化时先只读全局，
   *   初始化完成后会换成「形象卡 > 全局」的完整解析（见下面的 activeCall 赋值）。 */
  let activeCall = () => resolveCall(personaOf(), null)
  /* 出口统一换称呼：主人 / {userName} → 他起的名字；{selfName} / 旧「小鱼」→ 她现在的名字。
   * address 为空时用「你」。
   * ⭐ 2026-11-20 主人：「还有白饭？应该是大白饭！算力跟token也应该换成是白饭」
   *   ⇒ 顺带把她的口粮说法统一成「大白饭」（fishMoneyTalk）。
   *   放这儿是因为这是**所有出口唯一必经的一层**（气泡/语音/弹幕/日记素材都过这里），
   *   人格档案、页面台词池、模型临场说的，一次全兜住。 */
  const personalize = (text, maxChars) => {
    try { return applyCallText(fishMoneyTalk(humanize(text, { maxChars })), activeCall()) } catch { return String(text || '') }
  }

  const DEFAULTS = {
    petOn: true, petPersona: 'infp', petDanmaku: false, petDanmakuMode: 'off',
    petSubtitleMode: 'normal',
    petToolbar: true, petDragMode: 'custom',
    petVoice: false, petVoiceName: DEFAULT_VOICE,
    petLink: 'auto', petChatViaDanmaku: false,
    /* 🔴🔴 2026-10-27 主人：「点了，关闭预设弹幕（只飘联动），无效点不动」
       ## 真因（这是个坑，必须记）
         `normalize()` 只遍历 `Object.keys(DEFAULTS)` ——
         只在 zod schema 里加字段**不够**，DEFAULTS 里没有的话
         它会在 normalize 时被**直接丢掉**：
           · cmdWrite 发过来 → cmdToPatch 认了 → saveCfg → normalize → **丢了**
           · 落盘没有、状态文件没有 ⇒ 页面拿不到 ⇒ 开关"看着点不动"
       ⇒ 加配置项必须**两处一起加**：schema + DEFAULTS（+ 需要的话 ENUMS）。
       ⚠️ `petThoughtGap` / `pythonPath` 也是这么来的（它们的默认值在这行后面）。 */
    petDanmakuPresetOff: false,
    petDanmakuForm: 'mix',
    /* ⭐ 2026-11-13：全屏预设弹幕数量档（low/normal/high/shield）。默认 high = 之前的行为。 */
    petDanmakuDensity: 'high',
    petThoughtGap: 2_700_000, pythonPath: '',
    /* ⭐ 2026-11-08 记忆库（schema + DEFAULTS 必须成对；否则 normalize 会丢掉） */
    petMemoryVault: true,
    petMemoryProvider: '',
    /* ⭐ 2026-11-08：动手只有一个开关（petHands），鲸鱼任务机跟着它走 */
    petHands: true,
    /* 2026-11-09：agent-desktop 替换 windows-mcp（与 schema 成对出现） */
    petToolProvider: 'agent-desktop',
    petAgentDesktopPath: '',
    /* ⭐ 2026-11-28：固定剧本（默认关；装好脚本的人才打开） */
    petScripts: false,
    petScriptPath: '',
    petMinnow: true,
    /* ⭐ 2026-11-09：小小鱼窗口形态 + 电影弹幕自动开层开关（与 schema 成对） */
    petWhaleWindow: 'follow',
    petMovieAutoDanmaku: true,
    petTaskMaxSteps: 10,
    /* ⭐ V1.1 陪伴系统 —— 与 schema 成对出现（normalize 按 DEFAULTS 的键过滤） */
    petCompanion: 'off',
    petObserveSec: 20,
    petDmMinSec: 30,
    petDmMaxSec: 90,
    petBoardRegion: '',
    /* ⭐ V2 真视觉 —— 与 schema 必须成对出现（normalize 按 DEFAULTS 的键过滤） */
    petVisionOn: false,
    petVisionScenes: '*',
    petHudRegion: '',
  }
  const ENUMS = {
    /* ⚠️ 这里只列**内置** 5 个。自定义角色是 `custom` / `custom-*`，
     *   数量随主人建多少变，所以不能写死在枚举里 ——
     *   判断统一走 isPersonaId() / isCustomPersonaId()（lib/pet-custom-persona.mjs）。
     *   🔴 2026-11-10 之前 petPersona 枚举里只有一个 'custom'，
     *      多角色建了也切不过去（写配置时被这行挡掉，静默失败）。 */
    petPersona: [...BUILTIN_PERSONA_IDS],
    petCompanion: ['off', 'passive', 'companion', 'horror', 'board', 'silent'],
    petDanmakuMode: ['off', 'local', 'full'],
    petDanmakuForm: ['scroll', 'pop', 'fixed', 'mix'],
    petDanmakuDensity: ['low', 'normal', 'high', 'shield'],
    petSubtitleMode: ['normal', 'live'],
    petLink: ['off', 'auto', 'on'],
    petDragMode: ['custom', 'native'],
    petWhaleWindow: ['follow', 'full'],
  }
  const readJson = (p, fb) => {
    try { return JSON.parse(String(readFileSync(p, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fb }
  }
  // 🔴 PS5.1 的 Set-Content -Encoding UTF8 带 BOM，JSON.parse 撞 BOM 就炸
  //    ⇒ 意图文件被读成 null、静默删掉、配置没应用。统一剥 BOM。
  /**
   * 写 JSON 到盘上。**🔴 2026-11-07：以前失败是彻底静默的** ——
   *   `catch { /* 写不进就算了 *\/ }` ⇒ 磁盘满 / 只读 / 被杀软锁文件时，
   *   接口照样回 ok:true，主人看到"已保存"，**重启后设置全没了，全程零提示**。
   *   （实测：把 config.json 变成目录 ⇒ 写必然失败 ⇒ 面板仍显示已保存。）
   *   ⇒ 现在：失败会**记住原因**并返回 false，调用方据此如实报告。
   * @returns {boolean} 真的写进去了吗
   */
  let lastWriteError = ''
  /* 🔴 2026-11-07 EBUSY：PetHost 以前用 File.ReadAllText 读状态文件，默认只给
   *   FileShare.Read ⇒ Node 这边拿写句柄会撞 Windows 共享冲突（resource busy or locked）。
   *   光改 PetHost 还不够稳（用户可能还开着旧版宿主进程），所以写端也做成
   *   **临时文件 + 原子替换 + 3 次重试**；rename 也失败时退回直接写，保证不丢数据。 */
  const sleepMs = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { } }
  const writeJson = (p, o) => {
    const body = JSON.stringify(o, null, 1)
    let err = ''
    for (let attempt = 0; attempt < 3; attempt++) {
      const tmp = p + '.tmp-' + process.pid
      try {
        writeFileSync(tmp, body, 'utf8')
        try {
          renameSync(tmp, p)
        } catch {
          /* 旧宿主还占着目标（只读共享）⇒ 退回原地写；临时文件清掉。 */
          try { writeFileSync(p, body, 'utf8') } finally { try { unlinkSync(tmp) } catch { } }
        }
        lastWriteError = ''
        return true
      } catch (e) {
        err = String(e?.message || e)
        try { unlinkSync(tmp) } catch { }
        if (attempt < 2) sleepMs(10 * (attempt + 1))
      }
    }
    lastWriteError = err
    log(`写不进 ${p}：${lastWriteError}`)
    return false
  }

  const normalize = (src) => {
    const out = { ...DEFAULTS }
    for (const k of Object.keys(DEFAULTS)) {
      const v = src?.[k]
      if (v === undefined || v === null) continue
      if (typeof DEFAULTS[k] === 'boolean' && typeof v === 'boolean') out[k] = v
      if (typeof DEFAULTS[k] === 'string') { if (typeof v === 'string') out[k] = v }
      /* 🔴🔴 2026-10-30 修 P0（审计发现，此前一直没被发现）：
       *
       * ## 病
       *   上面只有 boolean / string 两个分支 ⇒ **任何 number 字段都被丢掉**，
       *   `out` 从 `{...DEFAULTS}` 起 ⇒ 一律回到默认值。
       *   而 `loadCfg()` 先把磁盘值并进 merged（:319-322），最后**仍然要过 normalize()**
       *   ⇒ 磁盘值也被抹回默认。
       *   实测受影响：petObserveSec / petDmMinSec / petDmMaxSec / petThoughtGap /
       *   petTaskMaxSteps —— **面板、配置文件、HTTP 接口三条路全无效**。
       *
       * ## 为什么必须修
       *   后面接视觉时，"感知频率"和"视觉调用节奏"是成本闸唯一的物理手段；
       *   这个口子是死的，等于预算闸连"调慢一点"都做不到。
       *
       * ## 修法
       *   加 number 分支；用 Number() 收（DSH 表单可能把数字送成字符串），
       *   非有限数一律忽略（保持默认，不让 NaN 污染配置）。
       *   ⚠️ 不在这里做范围 clamp —— 各字段的取值范围由使用处自己 Math.max/Min，
       *      这里只负责"能存进去、能读出来"。 */
      if (typeof DEFAULTS[k] === 'number') {
        const n = typeof v === 'number' ? v : (typeof v === 'string' ? Number(v.trim()) : NaN)
        if (Number.isFinite(n)) out[k] = n
      }
    }
    for (const [k, vals] of Object.entries(ENUMS)) {
      if (!(k in out)) continue
      /* ⭐ 2026-11-10 多自定义角色：petPersona 不能只按内置枚举校验。
       *   ENUMS.petPersona 现在只有 5 个内置 id（自定义角色数量是动态的），
       *   如果照旧用 includes 判，`custom` / `custom-2` 会在这里被**打回 infp** ——
       *   实测就是这个 bug：面板点了切角色，接口回 ok，但 persona 还是 infp。
       *   ⇒ petPersona 单独走 isPersonaId()，其余字段仍然用枚举。 */
      if (k === 'petPersona') {
        if (!isPersonaId(out[k])) out[k] = DEFAULTS[k]
        continue
      }
      if (!vals.includes(out[k])) out[k] = DEFAULTS[k]
    }
    // 老字段兼容：petDanmaku 跟着 petDanmakuMode 走
    out.petDanmaku = out.petDanmakuMode !== 'off'
    return out
  }
  /**
   * 🔴🔴 2026-10-25 事故后立的规矩（从抖音插件那边搬过来的，别拆）：
   *   `loadCfg` 原来只有一行 `normalize({ ...config, ...readJson(cfgFile) })` ——
   *   而 `config`（DSH 设置表单那份）里的**空字符串会把磁盘上的值顶掉**。
   *   这些字段的"空"永远是坏状态（没设解释器/没设音色），
   *   不可能是主人特意清空 —— 所以表单空、磁盘非空就用磁盘的。
   *
   *   踩过的实际后果：抖音那边 `dmTo` / `dmToId` / `pythonPath` 三个值一起消失，
   *   面板里开关变灰点不动、文案还写着"开着"，主人报的是「关不掉」。
   *   根因就是这一行"表单优先"没有排除空值。
   */
  const loadCfg = () => {
    const fromForm = { ...config }
    const fromDisk = readJson(cfgFile, {}) || {}
    const merged = { ...fromForm }
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[k] !== 'string') continue
      const cur = String(merged[k] ?? '')
      const disk = String(fromDisk[k] ?? '')
      if (!cur.trim() && disk.trim()) merged[k] = fromDisk[k]
    }
    /* 🔴🔴🔴 2026-10-27 修（真 bug，主人报「切了直播间模式，重启后又变回去」）：
     *
     *   **开关/模式类字段一律以磁盘为准，宿主表单只是镜像。**
     *
     *   病：每次插件重载，宿主设置表单里存着的**旧** `petSubtitleMode: 'normal'`
     *   会被当成"用户的意思"合并进内存 ⇒ 主人刚切的 `live` 被顶掉。
     *   实测：config.json 里明明是 "live"，重载后状态文件里写出来的是 "normal"
     *   ⇒ 页面跟着回普通模式 ⇒ 满屏又是"主人加油呀～"。
     *
     *   为什么该以磁盘为准：这些字段只有两条写路（面板 patch / 页面 cmdWrite），
     *   两条都走 saveCfg 落盘；宿主表单那份是**镜像**，天生滞后
     *   （表单刷新时机由 DSH 决定）。拿滞后的镜像去覆盖新写进磁盘的真值，方向是反的。
     *
     *   ⚠️ 只罩"开关/模式"这类原子字段，别扩大到数值阈值（petThoughtGap 之类）。
     *   （跟刷抖音那边的 DISK_WINS 是同一个道理，那边踩过 4 次。）
     */
    /* ⭐ 2026-11-07：`petDanmakuForm` 必须也以磁盘为准。
     *   漏了它 ⇒ 插件重载时 loadCfg 拿 DSH 表单里那份**滞后的镜像值**
     *   （= schema 默认 'mix'）盖掉磁盘真值 ⇒ 主人点「飘过 / 突然出现 / 停一下」
     *   全都被按回「混合」，看着就是"点了没生效"。
     *   （跟当年 petSubtitleMode 被按回 normal 是同一个坑。） */
    const DISK_WINS = ['petSubtitleMode', 'petDanmakuMode', 'petDanmakuForm', 'petDanmakuDensity', 'petPersona', 'petLink', 'petDanmakuPresetOff', 'petDragMode', 'petVoice', 'petToolbar', 'petMinnow', 'petMemoryVault', 'petHands', 'petScripts', 'petScriptPath']
    /* ⭐ 2026-10-30（真机踩到两次后立的规矩）：**视觉开关不再放主配置里**。
     *   病根：`saveCfg` 是"整份重写" —— 面板/页面任何一次 patch（改音色、改棋盘
     *   区域……）都会把**当时内存里**的全部配置写回磁盘。只要有一次写入发生在
     *   内存还没拿到正确值的时机，主人的授权就被静默抹掉。
     *   实测：明明写盘 true，隔一阵再查变 false，中间没人动过视觉。
     *   ⇒ 治本：视觉授权/预算改存**自己的文件** vision-settings.json，
     *     只有 /pet/vision/config 一个口子能写它（见 readVisionStore）。
     *   下面这四个键保留在 schema/DEFAULTS 里只为兼容旧读取，不再是权威来源。 */
    for (const k of ['petVisionOn', 'petVisionScenes']) {
      if (!DISK_WINS.includes(k)) DISK_WINS.push(k)
    }
    for (const k of DISK_WINS) {
      if (fromDisk[k] === undefined) continue
      if (merged[k] !== fromDisk[k]) {
        merged[k] = fromDisk[k]
        log(`配置：${k} 以磁盘为准（表单=${JSON.stringify(fromForm[k] ?? merged[k])} → 磁盘=${JSON.stringify(fromDisk[k])}）`)
      }
    }
    // 数值/布尔字段：表单没给（undefined）就用磁盘的（normalize 会跳过 undefined）
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[k] === 'string') continue
      if (merged[k] === undefined && fromDisk[k] !== undefined) merged[k] = fromDisk[k]
    }
    /* ⭐ 2026-11-08：老配置只有 petTask（鲸鱼助理）。它=false 说明主人明确关过
     * 电脑操作；合并成一个开关后要延续这个意思，不能被默认 true 悄悄打开。 */
    if (fromDisk.petHands === undefined && fromDisk.petTask === false) merged.petHands = false
    /* ⭐ 2026-11-08：语音识别原来有自己的 petVoicePython，跟 pythonPath 是同一个东西。
     * 合并成一个字段时，把老值带过来（空值不覆盖）。 */
    if (!String(merged.pythonPath || '').trim() && String(fromDisk.petVoicePython || '').trim()) {
      merged.pythonPath = fromDisk.petVoicePython
    }
    return normalize(merged)
  }
  const cfg = loadCfg()
  /**
   * 🔴🔴 2026-10-25 事故后立的规矩（从抖音插件那边搬过来的，别拆）：
   *   任何**字符串字段**，新值是空的而磁盘上有非空值 ⇒ 一律保住磁盘值。
   *   为什么：这些字段的空永远是坏状态（没设地址/没设解释器），
   *   不可能是主人特意清空。旧补丁只保护两个键名，别的字段就漏掉了，
   *   实际造成过「私信对象 + venv 路径一起消失」。
   *   顺手：真要丢非空值就先把旧文件备份成 .lost-<时间戳>。
   */
  /**
   * 保存配置。**返回 {ok, error}** —— 2026-11-07 加：
   *   以前写盘失败是静默的（writeJson 吞错），接口照样回 ok:true，
   *   主人以为存上了、重启后全没了。现在写不进就**如实说**。
   */
  /* 最近一次写盘失败的原因（空 = 没有）。各路由回话时看它。 */
  let cfgWriteError = ''
  const saveCfg = (patch) => {
    Object.assign(cfg, normalize({ ...cfg, ...patch }))
    const onDisk = readJson(cfgFile, {})
    const rescued = []
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[k] !== 'string') continue
      const next = String(cfg[k] ?? '')
      const prev = String(onDisk[k] ?? '')
      if (!next.trim() && prev.trim()) { cfg[k] = onDisk[k]; rescued.push(k) }
    }
    if (rescued.length) log(`配置：${rescued.join('、')} 差点被空值覆盖 —— 已保住磁盘上的原值`)
    try {
      const lost = []
      for (const k of Object.keys(DEFAULTS)) {
        if (typeof DEFAULTS[k] !== 'string') continue
        if (!String(cfg[k] ?? '').trim() && String(onDisk[k] ?? '').trim()) lost.push(k)
      }
      if (lost.length) {
        const bak = cfgFile + '.lost-' + new Date().toISOString().replace(/[:.]/g, '-')
        writeJson(bak, onDisk)
        log(`⚠️ 这次写入会丢掉 ${lost.join('、')}，旧文件已备份到 ${bak}`)
      }
    } catch (e) { log(`配置备份失败（不影响写入）：${e?.message ?? e}`) }
    /* 🔴 2026-11-07：写不进就**如实报告**，别让主人以为存上了。
     *   （以前这里静默吞掉 ⇒ 磁盘满/只读/被杀软锁 ⇒ 重启后设置全丢，零提示。） */
    const wrote = writeJson(cfgFile, cfg)
    if (!wrote) {
      const why = lastWriteError || '未知原因'
      cfgWriteError = `设置没能存到磁盘（${why}）。可能是磁盘满了、家目录没有写权限，或文件被别的程序占用 —— 重启后这次改动会丢。`
      log(`⚠️ 配置没能存到磁盘（${why}）—— 这次改动只在内存里，重启会丢`)
      return { ok: false, error: cfgWriteError }
    }
    cfgWriteError = ''
    return { ok: true }
  }

  /* ── 人格档案：从插件包 personas/ 读（随包发布，通用文案） ──
   *    自定义角色不放插件包，放家目录（升级不覆盖）；缺失/损坏时回退 infp。
   *
   * ⭐ 2026-11-10 多自定义角色（主人：「是不是可以自定义多个？」）
   *   存储形状照三个同类项目的做法：**一个角色一个文件**（不是数组）。
   *     <stateDir>/custom-personas/<id>.json      ← 新的（多角色）
   *     <stateDir>/custom-persona.json            ← 老的（单角色，只读迁移用）
   *   老文件在第一次读取时迁到 custom-personas/custom.json，**id 保持 'custom'**，
   *   所以配置里 petPersona:'custom' 完全不受影响，主人的自定义小鱼一个字都不丢。
   *   老文件**不删**（万一新目录写失败还能退回读它）。 */
  const personaFile = (id) => join(pluginDir, 'personas', `${id}.json`)
  const legacyCustomPersonaFile = join(stateDir, 'custom-persona.json')
  const customPersonaDir = join(stateDir, 'custom-personas')
  const customPersonaFileOf = (id) => join(customPersonaDir, `${id}.json`)
  /** 老单角色文件 → 新目录的迁移（幂等：目标已存在就不动）。 */
  const migrateLegacyCustomPersona = () => {
    try {
      if (!existsSync(legacyCustomPersonaFile)) return
      const target = customPersonaFileOf('custom')
      if (existsSync(target)) return
      const old = readJson(legacyCustomPersonaFile, null)
      if (!old || typeof old !== 'object') return
      mkdirSync(customPersonaDir, { recursive: true })
      if (writeJson(target, cleanCustomPersona(old))) {
        log('自定义小鱼已迁到多角色目录：custom-personas/custom.json（老文件保留）')
      }
    } catch (e) {
      try { log('自定义小鱼迁移失败（会继续读老文件）：' + String(e?.message || e)) } catch { }
    }
  }
  /** 全部自定义角色 id（含老文件兜底）。 */
  const listCustomPersonaIds = () => {
    migrateLegacyCustomPersona()
    const out = []
    try {
      for (const f of readdirSync(customPersonaDir)) {
        if (!f.endsWith('.json')) continue
        const id = f.slice(0, -5)
        if (isCustomPersonaId(id)) out.push(id)
      }
    } catch { /* 目录还没有 ⇒ 空 */ }
    /* 老文件还在（迁移失败/被手工删了目录）⇒ 也认它，别让主人丢角色 */
    if (!out.includes('custom') && existsSync(legacyCustomPersonaFile)) out.unshift('custom')
    return out.sort()
  }
  /** 读一个自定义角色（找不到 → 默认值）。 */
  const readCustomPersonaById = (id) => {
    const pid = isCustomPersonaId(id) ? id : 'custom'
    const f = customPersonaFileOf(pid)
    if (existsSync(f)) return cleanCustomPersona(readJson(f, CUSTOM_DEFAULTS))
    if (pid === 'custom') return cleanCustomPersona(readJson(legacyCustomPersonaFile, CUSTOM_DEFAULTS))
    return cleanCustomPersona(CUSTOM_DEFAULTS)
  }
  /** 写一个自定义角色。@returns {boolean} 真的写进去了吗 */
  const writeCustomPersonaById = (id, raw) => {
    const pid = isCustomPersonaId(id) ? id : 'custom'
    try { mkdirSync(customPersonaDir, { recursive: true }) } catch { }
    return writeJson(customPersonaFileOf(pid), cleanCustomPersona(raw))
  }
  /** 删一个自定义角色。@returns {boolean} */
  const deleteCustomPersonaById = (id) => {
    if (!isCustomPersonaId(id)) return false
    let ok = false
    try { unlinkSync(customPersonaFileOf(id)); ok = true } catch { }
    if (id === 'custom') {
      /* 老文件也删掉，否则 listCustomPersonaIds 会把它又认回来 */
      try { unlinkSync(legacyCustomPersonaFile); ok = true } catch { }
    }
    return ok
  }
  /** 兼容旧调用：读 id='custom' 那份。 */
  const readCustomPersona = () => readCustomPersonaById('custom')
  const loadPersona = (id, call = null) => {
    const pid = String(id || '')
    const raw = isCustomPersonaId(pid)
      ? mergeCustomPersona(readJson(personaFile('infp'), null) || {}, readCustomPersonaById(pid), pid)
      : readJson(personaFile(ENUMS.petPersona.includes(pid) ? pid : 'infp'), null)
    /* ⭐ 2026-11-24：人格文档里的旧 live.selfName（比如毒舌人格的「本鱼」）
     *   不再单独抢名字 —— 统一注入当前生效的全局/形象卡叫法。
     *   只加 selfName/address，不动人格内容。 */
    try { return personaWithCall(raw, call || activeCall()) } catch { return raw }
  }
  /**
   * 人格档案的**内容指纹**（判断"json 改过了没有"）。
   * 🔴 2026-10-26 实测抓到的 bug：原来只按"人格 id 没变"就复用缓存 ⇒
   *   **改了 personas/*.json 页面永远收不到**（新加的 expressions /
   *   chat_danmaku / thoughts 三组字段全丢了）。
   *   ⇒ 改成按文件大小 + mtime 判断：内容变了就重写状态文件。
   */
  const personaHash = (id) => {
    const pid = String(id || '')
    try {
      const file = isCustomPersonaId(pid)
        ? (existsSync(customPersonaFileOf(pid)) ? customPersonaFileOf(pid) : legacyCustomPersonaFile)
        : personaFile(ENUMS.petPersona.includes(pid) ? pid : 'infp')
      const st = statSync(file)
      return `${st.size}:${Math.round(st.mtimeMs)}`
    } catch { return '0' }
  }

  /**
   * 直播话术库的内容指纹（跟 personaHash 一个套路）。
   * 🔴 2026-10-27 加：liveDoc 要进**状态文件**（页面读的是它，不是 /state 接口），
   *   状态文件每 10 秒全量重写 ⇒ liveDoc 有一份就够大 ⇒ 用指纹判断"内容变了没"。
   */
  const liveDocHash = () => {
    try {
      const st = statSync(liveDocFile())
      return `${st.size}:${Math.round(st.mtimeMs)}`
    } catch { return '0' }
  }

  /* ══════════════════════════════════════════════════════════════════════
      ⭐ 状态源（本次拆分的关键设计）—— **两条通道，谁通用走谁**
      ──────────────────────────────────────────────────────────────────────
      宠物**只认形状，不认插件名**。别的插件想喂状态，有两条路：

      ① ctx 注册（优雅路径）：
           ctx.provide('deskpetStateSource', { name, read(): {state, activity, note} })
         ⚠️ 但 `ctx.provide` 在这个 harness 里**存不存在我没法从源码确认**
            （DSH 本体打进 app.asar 里，PowerShell 读不到）——所以不能只押它。

      ② 文件广播（兜底路径，**不依赖任何 harness API**）：
           想喂状态的插件，往**自己家**写一个 `deskpet-source.json`：
             { name, state, activity, at }
           宠物扫**同级目录**（$DSH_DATA/*）发现这个自描述标记就收进来。
           · 依赖方向仍然是对的：douyin 发布到它自己家，桌宠只认"标记文件"，
             不知道"抖音"两个字 —— 换任何插件写这个文件，宠物一行不改。
           · 标记文件必须新鲜（<60s），过期不读：防止读到一个早就死掉的插件的状态。
           · 只读标记文件，不碰那个家的任何其他东西。

      聚合：把所有源问一遍，按 run > error > watch > sleep > idle 取最高的。
      一个都没有 ⇒ 她自己算，不假装。
      ⚠️ 依旧绝不在宠物侧硬编码任何别的插件的家目录路径 —— 那样就白拆了。
      ══════════════════════════════════════════════════════════════════════ */
  const SOURCE_FRESH_MS = 60_000
  const collectSources = () => {
    const out = []
    // ① ctx 注册路径
    try {
      const got = ctx.get?.('deskpetStateSource') ?? ctx.deskpetStateSource
      if (got) {
        const list = Array.isArray(got) ? got : [got]
        for (const s of list) {
          if (!s || typeof s.read !== 'function') continue
          try {
            const r = s.read()
            if (r && typeof r === 'object') out.push({ name: String(s.name || '?'), ...r })
          } catch (e) { log(`状态源 ${s.name || '?'} 读失败（已兜住）：${e?.message ?? e}`) }
        }
      }
    } catch (e) { log(`拿状态源失败（已兜住）：${e?.message ?? e}`) }
    // ② 文件广播路径：扫同级家目录里的 deskpet-source.json（自描述 + 新鲜度门槛）
    try {
      const root = dirname(stateDir)
      for (const d of readdirSync(root, { withFileTypes: true })) {
        if (!d.isDirectory()) continue
        const f = join(root, d.name, 'deskpet-source.json')
        if (!existsSync(f)) continue
        const j = readJson(f, null)
        if (!j || typeof j !== 'object') continue
        // 新鲜度：旧标记不读 —— 插件死了/关了不该让"她"继续播报一个不存在的工作状态
        if (Date.now() - Number(j.at || 0) > SOURCE_FRESH_MS) continue
        if (typeof j.state !== 'string') continue
        out.push({
          name: String(j.name || d.name),
          state: j.state,
          activity: typeof j.activity === 'string' ? j.activity : '',
          note: typeof j.note === 'string' ? j.note : '',
        })
      }
    } catch (e) { log(`扫状态源广播失败（已兜住）：${e?.message ?? e}`) }
    // 同名源去重（ctx 和文件广播可能同时命中同一个插件）
    const seen = new Set()
    return out.filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)))
  }
  /**
   * ⭐ 直播事件源（2026-10-26）—— 跟状态源一样，**只认形状不认名字**。
   *
   *   谁采集到直播间的评论/礼物，用这个形状提供：
   *       ctx.provide('douyinLiveFeed', {
   *         status(): { running, roomId, lastSeq, ... },
   *         since(seq, limit): [{ seq, kind, text, at }],
   *         latest(),
   *         on(fn),
   *       })
   *
   * ⚠️ 为什么不写死 "douyin"：拆分时定的规矩 —— 宠物侧不许出现别的插件的名字。
   *   换任何插件提供这个形状，她一行都不用改。
   * ⭐ 2026-10-30：直播采集搬去了独立插件 dsh-deskpet-live ⇒ 优先认 `deskpetLiveFeed`；
   *   旧名字 `douyinLiveFeed` 留作兜底（老版本插件还在跑时也不至于断）。
   */
  const liveFeedOf = () => {
    try {
      const got = ctx.get?.('deskpetLiveFeed') ?? ctx.deskpetLiveFeed
        ?? ctx.get?.('douyinLiveFeed') ?? ctx.douyinLiveFeed
      if (!got) return null
      if (typeof got === 'function') return got()
      return got
    } catch { return null }
  }

  /* ⭐⭐ 直播话术库 + 合成器（2026-10-26 内容重做）
   *
   * 主人原话：「你现在出个直播间模式，要求重新设计弹幕，
   *   获取到的弹幕面对的对象是社会上形形色色的人，哥哥姐姐叔叔阿姨」
   *
   * ## 为什么合成在宿主这边
   *   ① 页面是**普通脚本**（`<script src="pet.js">`）⇒ 拿不到 lib/*.mjs
   *   ② 合成要**跨请求的状态**（洗牌袋"不重样"、同一人降频、
   *      "念完上一条再取最新一条"）—— 放页面里会随窗口重载丢
   *   ⇒ 宿主合成好，页面只负责"飘出去 / 念出去"
   *
   * ## 话术库放哪（主人 2026-10-26：「你怎么设置的默认字幕文件，不知道放在不同位置吗」）
   *   **分目录**：personas/live/phrases.json
   *     personas/infp.json      ← 普通模式（她对主人说的话）
   *     personas/entp.json …
   *     personas/live/          ← 直播间模式（给观众看的话）★ 独立目录
   *   ⇒ 一眼能看出"哪套是哪套"，改直播那套不用碰性格文件。
   */
  const liveDocFile = () => join(pluginDir, 'personas', 'live', 'phrases.json')
  const liveDoc = () => {
    try {
      const d = readJson(liveDocFile(), null)
      if (!d || !Array.isArray(d.stories) || !d.stories.length) return null
      return d
    } catch { return null }
  }
  /* ⭐⭐ 2026-10-27：手动注入的"假观众评论"缓冲（文本框 = 直播间评论）。
   *   · seq 用**负数**（-1, -2, …）跟真事件（正数）分开，不撞车
   *   · 只留最近 50 条，读完就丢（不落盘、不进日记） */
  let injectSeq = 0
  const injectBuf = []

  /** 合成器（懒建；话术库加载失败就用兜底）

   *  🔴🔴 2026-10-27 修（主人：「换人格等同换人」）：
   *    原来这里**只读 personas/live/phrases.json**（60 句全员共用）——
   *    切到 ENTP（自称本鱼）进直播间还是「小鱼…」⇒ 人格白切。
   *    ⇒ 现在：**人格自己的 live 段优先**（reply/thanks/greet/care/selfName），
   *      故事本体 continue 共用（童话讲给谁听都一样）。
   *    ⚠️ 每次重建（人格换了要换池子）⇒ 用 personaId 当钥匙，不做永久缓存。
   */
  let liveComp = null
  let liveCompFor = ''
  const liveComposer = () => {
    const pid = cfg.petPersona
    if (liveComp && liveCompFor === pid) return liveComp
    const persona = loadPersona(pid) || {}
    const common = liveDoc() || {}
    const pl = persona.live || {}
    /* 人格那套优先；它没写（老的人格文件）才退回共用库。
       ⚠️ 故事**永远**用共用库 —— 那是"讲给谁听都一样"的东西。 */
    const pools = {
      thanks: (Array.isArray(pl.thanks) && pl.thanks.length) ? pl.thanks : (common.thanks || []),
      giftThanks: (Array.isArray(pl.giftThanks) && pl.giftThanks.length)
        ? pl.giftThanks
        : (common.giftThanks || common.thanks || []),
      giftPrefix: String(pl.giftPrefix || common.giftPrefix || ''),
      chatReply: (Array.isArray(pl.reply) && pl.reply.length) ? pl.reply : (common.chatReply || []),
      care: (Array.isArray(pl.care) && pl.care.length) ? pl.care : (common.care || []),
      greet: (Array.isArray(pl.greet) && pl.greet.length) ? pl.greet : [],
      storyLead: common.storyLead || ['给你讲个故事吧～'],
      stories: common.stories || ['从前有只小狐狸，搬家那天只带了一个包。'],
    }
    liveComp = makeLiveComposer({ pools })
    liveCompFor = pid
    return liveComp
  }

  /* ══════════════════════════════════════════════════════════════════════
     ⭐⭐ 现编故事（2026-10-27 主人：「故事，都是要现编的」）
     ──────────────────────────────────────────────────────────────────────
     ## 要什么
       · 送礼 ⇒ 用**送礼人的昵称**编一个有趣的小故事（专属）
       · 普通评论 ⇒ 编一个通用的（不带昵称，不"专属定制"）
       · 概率 20%，**另有每分钟上限**（下面 STORY_PER_MIN）
       · 现编失败/超时/没模型 ⇒ 返回 '' ⇒ 调用方退回一句道谢
         （绝不空着、绝不假装讲了故事）

     ## 为什么要有每分钟上限
       编故事要调模型（1–2 秒 + token）。直播送礼密集时，
       每条都编 ⇒ 排队越来越长、念的还都是过时的东西。
       ⇒ 全局**每分钟最多 1 个**（主人定：20% + 每分钟上限）。

     ## 人格怎么进来
       system 用 buildPersonaSystem(当前人格, {live:true}) ——
       所以 ENTP 编的故事是"本鱼"腔、INFP 是"小鱼"腔，不是同一套。
     */
  const STORY_PER_MIN = 1
  let storyWinStart = 0
  let storyWinCount = 0

  const storyBudget = () => {
    const now = Date.now()
    if (now - storyWinStart > 60_000) { storyWinStart = now; storyWinCount = 0 }
    if (storyWinCount >= STORY_PER_MIN) return false
    storyWinCount++
    return true
  }

  const makeStoryTeller = () => async ({ nick, giftName, content, kind } = {}) => {
    try {
      const got = pickRoute()
      if (!got) return ''            // 没接模型 ⇒ 交给调用方的兜底
      if (!storyBudget()) {
        log(`现编故事：本分钟额度用完（${STORY_PER_MIN}/分），这条不讲`)
        return ''
      }
      const who = String(nick || '').trim()
      const isGift = kind === 'gift'
      const persona = loadPersona(cfg.petPersona) || {}
      const selfName = String((persona.live && persona.live.selfName) || '小鱼').trim() || '小鱼'
      let ask = ''
      if (isGift) {
        ask = `你刚收到观众「${who}」送的「${String(giftName || '礼物')}」。`
          + `请用「${who}」这个名字，并让「${selfName}」（你）一起出场，即兴编一个**很短**的小故事（30–60 字）：`
          + `故事要写「${selfName}」收到这份礼物后和「${who}」发生的一件小事/互动；`
          + `故事里必须出现「${selfName}」和「${who}」两个角色，不能只写${who}，也不能写跟${selfName}无关的故事。`
          + `故事要有趣、温暖、结尾收得住，不要总结道理、不要问问题。`
      } else {
        ask = `一位观众说了「${String(content || '').slice(0, 40)}」。`
          + `顺着这个话头，即兴讲一个**很短**的小故事（30–60 字）当作回应。`
          + `故事里必须有「${selfName}」（你）出场，并且和观众说的这句话有关；`
          + `不能只写观众或无关角色，不要用观众的名字，不要总结道理，不要问问题。`
      }
      ask += `\n只输出故事正文，不要开场白、不要引号、不要任何标记。`
      const sys = buildPersonaSystem(loadPersona(cfg.petPersona) || {}, { live: true })
      /* ⭐ 12 秒硬超时：故事是**同步**等在合成里的（阻塞这条评论的飘屏），
         通道卡死不能无限等 ⇒ 超时 ⇒ 返回 '' ⇒ 退回一句道谢。 */
      const ac = new AbortController()
      const storyTimer = setTimeout(() => ac.abort(), 12_000)
      let r
      try {
        r = await askModel({
          llm: got.llm, route: got.route, text: ask, history: [], maxTokens: 220, system: sys,
          signal: ac.signal,
        })
      } finally {
        clearTimeout(storyTimer)
      }
      let s = String((r && r.say) || '').trim()
      // 模型偶尔会带引号/前后缀 ⇒ 收一下
      s = s.replace(/^["'「『]+|["'」』]+$/g, '').trim()
      if (s.length > 120) s = s.slice(0, 118) + '…'
      if (!s) return ''
      /* 🔴 2026-10-28：故事必须跟小鱼有关。
         模型偶尔会把 prompt 写成"别人的故事" ⇒ 没有小鱼的自称/第一人称就丢弃，
         宁可只道谢，也不讲一个跟小鱼无关的故事。 */
      const mentionsSelf = s.includes(selfName) || s.includes('小鱼') || /我/.test(s)
      if (!mentionsSelf) {
        log(`现编故事没让小鱼出场，丢弃：${s.slice(0, 24)}`)
        return ''
      }
      log(`现编故事（${isGift ? '专属:' + who : '随口'}）${s.slice(0, 24)}…`)
      return s
    } catch (e) {
      log(`现编故事失败（已兜住，退回一句道谢）：${e?.message ?? e}`)
      return ''
    }
  }

  /* ══════════════════════════════════════════════════════════════════════
     ⭐⭐ 现编评论回应（2026-10-28 深夜 主人定的效果：
        「观众气泡：观众：你好胖　小鱼气泡（模型现编）：你才胖」）
     ──────────────────────────────────────────────────────────────────────
     ## 为什么必须现编
       预设池是通用话术（「原来是这样啊」），跟观众说了什么毫无关系 ——
       主人点名这是严重错误。回应必须接住观众那句话（接梗/回嘴/回应）。

     ## 一次调用两样都出（甲+，跟主人聊天那条路同一机制）
       回应 + 2~3 条相关短评（弹幕联动的好几个角度）走**同一次模型调用**
       （[[dm]] 协议）—— 省 token、没有第二次延迟。

     ## 失败兜底
       没模型 / 超时 / 空回复 ⇒ 返回 null ⇒ 合成器退回预设池（她不能哑着），
       但正常情况主人看到的永远是现编的。
     ══════════════════════════════════════════════════════════════════════ */
   /* 🔴 2026-10-28 早 主人定案：「不要预设回复」—— 编不出来就不硬说，绝不退池子。
      异步投递：评论事件**先发**（立刻飘屏），模型编好后补一条 reply 事件
      （悬停 + 三段播报 + 气泡「你才胖」+ 甲+短评飘屏）。
      ⭐ 通道实测怪脾气：开机第一发能成，之后连续调用常吐空串 ⇒
        单条回应内部最多 3 次尝试（15 秒预算）；30 秒窗口最多 2 条进模型，
        超出直接放弃（不排队、不积压、更不退预设）。 */
  const replyRate = makeRateLimiter({ gapMs: 8000 })
  let replyWinStart = 0
  let replyWinCount = 0
  const REPLY_BURST = 2
  const replyBudget = () => {
    const now = Date.now()
    if (now - replyWinStart > 30_000) { replyWinStart = now; replyWinCount = 0 }
    if (replyWinCount >= REPLY_BURST) return false
    replyWinCount++
    return true
  }
  /* ⭐ 2026-10-28：礼物专用音调 —— 只抬她自己的第③段。
     档位写在人格文件的 live.giftTone 里（pitch/rate 都是 [最小, 最大]），
     每次在区间里随机取一个整数，避免每份礼物听起来一模一样。
     ⚠️ 只对礼物生效；普通说话、观众声音都不变。 */
  const giftTuneFor = (pid) => {
    let tone = { pitch: [6, 8], rate: [4, 6] }
    try {
      const t = (loadPersona(pid)?.live || {}).giftTone
      if (t && Array.isArray(t.pitch) && t.pitch.length >= 2
        && Array.isArray(t.rate) && t.rate.length >= 2) tone = t
    } catch { /* 读不到就用默认档 */ }
    const pick = (a, fb) => {
      const lo = Number(a && a[0]); const hi = Number(a && a[1])
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return fb
      return lo + Math.floor(Math.random() * (hi - lo + 1))
    }
    return { pitch: `+${pick(tone.pitch, 6)}Hz`, rate: `+${pick(tone.rate, 4)}%` }
  }

  /** 编好还没投递的回应事件（下一次 /live 轮询带出去）；评论的 ③：模型现编（异步，不阻塞评论本身的飘屏） */
  const pendingReplyEvents = []
  let replyTagSeq = 0
  const scheduleLiveReply = (ev, dmText) => {
    const nick = String(ev?.nick || "你")
    const content = String(ev?.content || "")
    if (!content.trim()) return null
    /* ⭐ 2026-10-28 10:48 主人同意：文本框的「你」不走 8 秒同昵称降频，
       否则连打第二条会被当刷屏直接丢掉；真实观众仍按 8 秒防刷屏。 */
    const isTextBox = nick === '你'
    if (!isTextBox && !replyRate.allow(nick)) return null
    if (!isTextBox && !replyBudget()) return null
    const replyTag = `r${++replyTagSeq}`
    makeCommentReplier()({ nick, content }).then((r) => {
      const say = r && String(r.say || "").trim()
      if (!say) { log(`现编回应放弃（不退预设）：${r && r.error ? r.error : "空"}`); return }
      pendingReplyEvents.push({
        seq: injectSeq -= 1,
        kind: "chat",
        dmText: String(dmText || `${nick}说：${content}`),
        sayText: say,
        at: Date.now(),
        reply: true,
        fromReply: true,
        replyTag,
        float: false,
        who: nick,
        spoken: content,
        chats: Array.isArray(r.chats) ? r.chats : undefined,
      })
      if (pendingReplyEvents.length > 20) pendingReplyEvents.shift()
    }).catch((e) => log(`现编回应投递失败（丢弃）：${e?.message ?? e}`))
    return replyTag
  }
  const makeCommentReplier = () => async ({ nick, content } = {}) => {
    try {
      const got = pickRoute()
      if (!got) return null
      const who = String(nick || '').trim()
      const body = String(content || '').slice(0, 60)
      const ask = `直播观众${who ? `「${who}」` : ''}说：「${body}」。`
        + `请回应这条评论：第一行只写一句 10~20 个字的回应，要像「你好胖」→「你才胖」那样接住对方的话，`
        + `不要引号、不要解释、不要问问题、不要把观众的话再说一遍。`
        + `第二行开始，再写 2~3 行短评，每行以 [[dm]] 开头，内容必须跟这条评论相关，`
        + `每条不超过 20 个字，角度不同。只输出回应和 [[dm]] 行，不要其它说明。`
      const sys = buildPersonaSystem(loadPersona(cfg.petPersona) || {}, { live: true, withChatDm: true })
      /* ⭐ 总共 12 秒预算、最多 3 次尝试：
         模型有老毛病（pet-brain 里记着）——**偶尔吐个空串**，不是超时。
         ⇒ 空了就**当场重试**（异步了，重试不阻塞评论飘屏）。
         全空 ⇒ 返回 {error} ⇒ scheduleLiveReply 丢弃（绝不退预设）。 */
      const deadline = Date.now() + 15_000
      let r = null
      let empties = 0
      let conflicts = 0
      for (let attempt = 1; attempt <= 3; attempt++) {
        const left = deadline - Date.now()
        if (left < 1500) break
        const ac = new AbortController()
        const replyTimer = setTimeout(() => ac.abort(), left)
        try {
          r = await askModel({
            llm: got.llm, route: got.route, text: ask, history: [], maxTokens: 220, system: sys,
            signal: ac.signal,
          })
        } finally {
          clearTimeout(replyTimer)
        }
        /* ⭐ 2026-10-28 后置检查：跟当前时段冲突（半夜答"本鱼在晒太阳"）
           或直播模式说了"桌角/桌面"（该说"屏幕里"）
           ⇒ 当空回复处理，当场重说（同一个重试预算，不额外加延迟）。 */
        const gotSay = String((r && r.say) || '').trim()
        if (gotSay) {
          const bad = timeConflict(gotSay) || liveWordBad(gotSay)
          if (!bad) break
          conflicts++
          log(`现编回应不能用（${bad}）⇒ 重说：${gotSay.slice(0, 24)}`)
          r = null
          continue
        }
        empties++
        r = null
      }
      let say = String((r && r.say) || '').trim()
      say = say.replace(/^["'「『]+|["'」』]+$/g, '').trim()
      /* ⭐ r 可能为 null（全部尝试都空）—— 先兜再说 */
      const chats = r && Array.isArray(r.chats) ? r.chats : []
      /* 模型只吐了 [[dm]] 行（回应被它写进短评里）⇒ 拿第一条短评当回应，别浪费 */
      if (!say && chats.length) { say = String(chats.shift() || '').trim() }
      if (say.length > 40) say = say.slice(0, 38) + '…'   // 气泡一行能看完
      if (!say) {
        return { error: `模型空回复×${empties || 1}${conflicts ? `（时段冲突 ${conflicts} 次）` : ''}（15 秒预算用完）` }
      }
      /* 兜底那条（从短评里拿的）也可能跟时段冲突 / 说了"桌角" ⇒ 最后再查一次；
         不行就放弃这条（宁可这轮不回，也不让观众看见她半夜晒太阳 / 说桌角）。 */
      {
        const badFinal = timeConflict(say) || liveWordBad(say)
        if (badFinal) {
          log(`现编回应兜底句不能用（${badFinal}）⇒ 放弃：${say.slice(0, 24)}`)
          return { error: `不合时宜（${badFinal}）` }
        }
      }
      log(`现编评论回应：${say.slice(0, 24)}（短评 ${chats.length} 条）`)
      return { say, chats }
    } catch (e) {
      const msg = String(e?.message ?? e)
      log(`现编评论回应失败（不退预设，直接放弃）：${msg}`)
      return { error: msg }
    }
  }

  /** 把多个源聚合成一个 state。优先级：run > error > watch > idle/sleep。 */  const linkState = () => {
    const mode = cfg.petLink
    if (mode === 'off') return { state: 'idle', linked: false, sources: [] }
    const srcs = collectSources()
    if (!srcs.length) {
      // 没接上：auto 就当自己闲着；on 则明确说没接上（不假装她在干活）
      return { state: 'idle', linked: false, sources: [], needLink: mode === 'on' }
    }
    const rank = { run: 4, error: 3, watch: 2, sleep: 1, idle: 0 }
    let best = { state: 'idle', linked: true, sources: srcs.map((s) => s.name) }
    for (const s of srcs) {
      const st = String(s.state || 'idle')
      if (!(st in rank)) continue
      if (rank[st] > rank[best.state]) best = { ...best, state: st, why: String(s.note || ''), source: s.name }
      // activity 单独取：谁有就用谁的（最新的那个源说了算）
      if (s.activity) best.activity = String(s.activity)
    }
    return best
  }

  /* ── 素材 / 窗口状态文件 ── */
  /* ⭐ 桌宠形象库：导入的 PSD 包住 stateDir/skins/<id>/，内置小鱼仍在 assets/pet/sprite。
   *   spriteDir(skinId) 不传就用当前形象；找不到一律退内置，保证桌宠永远有身体。 */
  const skins = createSkins({ stateDir, pluginDir, log })
  /* ⭐ 2026-11-07：把音色目录传进去 —— 形象卡可以直接选音色，不必先建档案。 */
  const voices = createVoiceProfiles({ stateDir, log, catalog: CN_VOICES })
  const studio = createStudio({ stateDir, skins, log })
  const cast = createCast({ stateDir, skins, voices, log })
  /* ⭐ 2026-12-15 创意工坊：索引 + 安装 + 导出。
   *   · 索引默认读仓库 raw（workshop/index.json），可用环境变量覆盖 ——
   *     自建镜像或离线测试时不用改代码。
   *   · currentVersion 从本插件 package.json 读，用来比 minPluginVersion。 */
  const workshop = createWorkshop({
    stateDir,
    pluginDir,
    skins,
    currentVersion: (() => {
      try { return String(JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8')).version || '0.0.0') }
      catch { return '0.0.0' }
    })(),
    indexUrl: String(process.env.DSH_DESKPET_WORKSHOP_INDEX || '').trim() || DEFAULT_INDEX_URL,
    log,
  })
  /* ⭐ 2026-11-07：设置页只保留脱口秀 ⇒ 旧的双口配置在启动时静默迁到 solo；
   *   旧数据仍留在文件里，不删。第二只桌宠退回“仅表演”默认（solo 下不会出现）。 */
  try {
    const c0 = cast.read()
    if (c0.crosstalk.style !== 'solo' || c0.partnerMode !== 'performance') {
      cast.write({ crosstalk: { style: 'solo' }, partnerMode: 'performance' })
      log('[deskpet] 已把相声形式迁到「脱口秀」（旧双口配置保留但不启用）')
    }
  } catch { /* 迁移失败不阻塞启动 */ }
  /* 「仅在双口相声时显示第二只」用的表演窗口：开讲时推后 5 分钟，
   * 期间 partnerVisible() 为真；停讲 / 超时自动收回。 */
  let crosstalkUntil = 0
  const crosstalkActive = () => Date.now() < crosstalkUntil
  /* ⭐ 2026-11-12 亮相：见面（有问候）这一场，她进台会挥个小手。
   *  写进状态文件 8 秒内有效 —— 页面起来慢也不错过；平时重启不打扰。 */
  let entranceUntil = 0
  /* 不传 skinId 时按「当前人格」解析：主形象 → 唯一绑定形象 → 手动当前形象。 */
  const spriteDir = (skinId) => skins.dirOf(skinId || skins.effectiveSkinId(cfg.petPersona))
  /** 当前真正生效的形象名（给视觉/电影 T2 的 personaBrief 用，别让模型把她叫成路人）。 */
  const activeSkinName = () => {
    try {
      const id = skins.effectiveSkinId(cfg.petPersona) || skins.current()
      const hit = skins.list().find((s) => String(s.id || '') === String(id || ''))
      return String(hit?.name || '').trim()
    } catch { return '' }
  }
  /* ⭐ 2026-11-24：称呼解析总入口。
   *   实际生效 = 形象卡自己的 callAddress/callSelfName（填了才用）> 全局 persona.json。
   *   cast.resolve() 才是「她现在真正穿哪张卡」，不能用 skins.current()——绑定/表演时两者不同。 */
  const skinNameOf = (id) => {
    try {
      const hit = skins.list().find((s) => String(s.id || '') === String(id || ''))
      return String(hit?.name || '').trim()
    } catch { return '' }
  }
  const callForSkin = (skinId) => {
    try { return resolveCall(personaOf(), skins.callFor(skinId)) } catch { return resolveCall(personaOf(), null) }
  }
  const resolveActive = (instance = 'main') => {
    try {
      return cast.resolve(instance, { persona: cfg.petPersona, performing: crosstalkActive() })
    } catch {
      return { instance, persona: cfg.petPersona, skinId: skins.current() }
    }
  }
  activeCall = (instance = 'main') => {
    const r = resolveActive(instance)
    const call = callForSkin(r.skinId)
    return { ...call, skinId: r.skinId, skinName: skinNameOf(r.skinId) }
  }
  const assetOk = () => existsSync(join(spriteDir(), 'manifest.json'))
  const hostExe = () => join(pluginDir, 'tools', 'pet-host', 'PetHost.exe')
  const hostOk = () => existsSync(hostExe())
  /* ⭐⭐ 2026-11-07：宿主起不来的原因（WebView2 缺失 / .NET 缺失…）。
   *   PetHost 对家目录**没有写权限** ⇒ 它把原因写在自己 exe 旁边
   *   （pet-host-fault.txt），插件读同一份 ⇒ 面板能对主人说清楚。
   *   没有这个文件 = 宿主正常（或还没起过）。 */
  const hostFaultFile = () => join(pluginDir, 'tools', 'pet-host', 'pet-host-fault.txt')
  const readHostFault = () => {
    try {
      const p = hostFaultFile()
      if (!existsSync(p)) return ''
      const j = JSON.parse(String(readFileSync(p, 'utf8')).replace(/^\uFEFF/, ''))
      const stage = String(j?.stage || '')
      const reason = String(j?.reason || '').slice(0, 240)
      if (!reason) return ''
      const hint = stage === 'env' || /WebView2/i.test(reason)
        ? '多半是这台机器没装 WebView2 运行时（微软官网下 Evergreen Runtime 装一下就好）'
        : '多半是 .NET 运行时缺失或 WebView2 装坏了'
      return `${reason} —— ${hint}`
    } catch { return '' }
  }
  const winStateFile = join(stateDir, 'pet-window-state.json')
  const hideFile = join(stateDir, 'pet-hide.json')
  const cmdFile = join(stateDir, 'pet-cmd.json')
  /* ⭐ 窗口位置（2026-10-26）：以前由 PetHost 自己写 pet-window-pos.json，
   *   但它对家目录没有写权限 ⇒ 位置永远存不住（实测该文件自 10/25 没更新过）。
   *   现在改由她把位置 POST 上来，DSH 落盘 —— DSH 对家目录是有写权限的。 */
  const posFile = join(stateDir, 'pet-window-pos.json')
  /* ⭐ 双桌宠（B6）：搭档的位置单独落盘，别把主宠的存档顶掉。 */
  const posPartnerFile = join(stateDir, 'pet-window-pos-partner.json')
  let petOnPrev = null

  /** 写窗口状态文件（窗口每 2 秒轮询它）。
   *  ⚠️ activity / activityAt 要**保留上一次的**，否则 keeper 一写就把她刚说的话抹掉
   *     （抖音那边踩过：主人看到气泡闪一下就空）。 */
  /* 🔴 2026-11-07：状态文件写不进的原因（面板要看得见）。 */
  let stateWriteError = ''
  /* ⭐ 情绪状态机（在下面创建；这里先声明，writeWinState 闭包能安全引用）。 */
  let mood = null
  /* ⭐ 2026-11-08 陪伴感：关系心脏（在 mood 创建后赋值，writeWinState 先判空）。 */
  let heart = null
  /* ⭐ 2026-11-10 共情层：最近一次「他身上的事」——写进状态/提示词，也供面板核对。 */
  let lastOwnerEvent = null
  /* ⭐ 轻量活动理解（在 sceneResolver 之后创建；writeWinState 闭包引用）。 */
  let activityTracker = null
  /* ⭐ 2026-11-12：最近一轮游戏启动弹幕（状态文件推给主窗和全屏窗）。
     page 只按 burstId 去重，不重复执行。 */
  let launchBurstState = null
  /* ⭐ 2026-11-11 A2：感知器（在活动状态机之后创建；窗口切换回调要提前引用）。 */
  let perceiver = null
  /* ⭐ 表达层（人格/情绪/最近说过的话都在这里参与）。 */
  let speechEngine = null
  let lastSpeech = null
  /* ⭐ 2026-11-11：被"关系心脏"挡下、但值得说的话先攒着（≤10 分钟，按 3 分钟半衰）。
   *   主人正在打游戏/在会议里/太晚了 ⇒ 不是不说，是等一等再说。 */
  let pendingActivityLine = null
  let judgeEngine = null
  let judgeBusy = false
  /* ⭐ 2026-11-08：她正在问主人的话（写进状态文件，宿主推给页面，不用 1 秒轮询）。 */
  let petAskView = null
  /* ⭐ 2026-11-10 语速收敛（主人：「语音的语速的**调节**要克制，我现在听着很怪」）
   *
   * ## 上一版错在哪
   *   我把 `speech.tempo` 接成「人格基础 rate + 情绪 rate」，还放大了差距
   *   （INFP -6% / ESFP +10%，情绪再 ±12%）。叠加之后：
   *     心情平静 = -10%，而**没有情绪时**回落到主人的设定 +100% ⇒ 相邻两句差 110 个百分点。
   *   真机实测同一句话：主人设定 2.83s / 406.8Hz，平静 6.19s / 303.8Hz
   *   ⇒ **慢 2.2 倍、低 4.8 个半音**，这是"换了个人"，不是"同一个人的情绪"。
   *
   * ## 现在
   *   · **TTS 的 rate/pitch 一律不在后端算**：主人的设定是基准，情绪偏移在页面层叠加
   *     （见 pet.js 的 voiceOptOf / moodTuneOffset，偏移 ≤6% / ≤3Hz，只往慢/低）。
   *     后端再叠一次的话两边会重复计算，而且"人格基础 rate"根本没有可靠依据
   *     （`speech.tempo` 是形容词不是数值，我之前自己编了 58/32/28 这组数）。
   *   · 后端只保留 **bubbleSpeed（气泡逐字速度）** 的人格缩放 —— 那是看得见的，
   *     不影响听感，而且实测不会和语音打架（语音基准没被动过）。
   *   · 人格差距从 ±30ms 收到 **±4ms**：TTS 层表达不出 2 倍速差（基准顶格），
   *     只在气泡上体现反而造成"气泡慢、声音快"的撕裂。
   */
  const PERSONA_SPEED_BASE = { infp: 54, entp: 50, esfp: 48, istj: 52, estj: 52 }
  const TEMPO_SPEED_BASE = { slow: 54, normal: 52, fast: 48 }
  const personaSpeedBase = () => {
    try {
      const id = String(cfg.petPersona || '').toLowerCase()
      if (PERSONA_SPEED_BASE[id]) return PERSONA_SPEED_BASE[id]
      const P = loadPersona(cfg.petPersona) || {}
      const tempo = String(P?.speech?.tempo || 'normal').toLowerCase()
      return TEMPO_SPEED_BASE[tempo] || TEMPO_SPEED_BASE.normal
    } catch { return TEMPO_SPEED_BASE.normal }
  }
  const scaleMoodStyleForPersona = (m) => {
    try {
      if (!m || !m.style) return m
      const base = personaSpeedBase()
      const speed = Number(m.style.bubbleSpeed)
      /* 气泡逐字速度：人格基础 × 情绪系数，钳在 ±20%（不再用乘法放大） */
      if (Number.isFinite(speed) && speed > 0) {
        const k = Math.max(0.8, Math.min(1.2, speed / 45))
        m.style.bubbleSpeed = Math.max(30, Math.min(80, Math.round(base * k)))
      }
      /* ⚠️ **不在这里改 voiceRate / voicePitch** —— 那是主人的设定，
         情绪偏移由页面叠加（双向，±6% / ±3Hz）。 */
      return m
    } catch { return m }
  }
  /**
   * ⭐⭐ 2026-11-20 底色层的 PAD 从哪来（主人：「你看下现在的表情对吗」）。
   *
   * ## 原来的做法为什么错
   *   原来把「情绪标签」当输入：`faceLabel = (weak && exprLabel) ? exprLabel : moodLabel`。
   *   而 `exprLabel` 来自 `emotion.expression()`，里面有
   *   `closeness >= 0.85 && arousal < 0.15 → shy` —— closeness 只涨不跌，
   *   主人聊久了这条**恒成立** ⇒ mood 明明是 calm，脸却永远按 shy 算
   *   （半闭眼 + 低头 + 嘴角微扬）。这就是"她一直那副表情"的真因。
   *
   * ## 现在：直接喂 PAD，不再经过"命中一个标签"
   *   · valence / arousal 用**场景情绪**（她对这一拍的反应）
   *   · 场景情绪弱（neutral / calm，她只是安静待着）⇒ valence / arousal 改用
   *     **慢情绪**的值（她今天整体的心情）—— "她难过一下午"照样写在脸上，
   *     但不会再被一个恒成立的阈值钉成害羞
   *   · dominance 只有慢情绪有（有没有底气）；害羞/别扭/害怕全靠它，
   *     不再靠 closeness。dominance 是 0 的时候，害羞锚点的距离很远，抢不到主导。
   */
  const padForFace = (m) => {
    let ev = { valence: 0, arousal: 0, dominance: 0 }
    try { ev = (emotion.state() && emotion.state().v) || ev } catch { /* 情绪模块没起来就用 0 */ }
    const mv = Number(m && m.valence) || 0
    const ma = Number(m && m.arousal) || 0
    const label = String((m && m.label) || 'neutral')
    const weak = (label === 'neutral' || label === 'calm')
    return {
      valence: weak ? (Number(ev.valence) || 0) : mv,
      /* 安静时也别把 arousal 抹成 0：慢情绪有一点底色（她今天的精神头） */
      arousal: weak ? Math.max(ma * 0.6, Number(ev.arousal) || 0) : ma,
      dominance: Number(ev.dominance) || 0,
    }
  }
  /**
   * ⭐⭐ 2026-11-10 情绪的**唯一出口加工**（状态文件 + /state 共用这一份）。
   *
   * ## 为什么必须收成一个函数
   *   以前状态文件（页面轮询的）和 /state（面板读的）**各算一份**：
   *   状态文件里加了表情向量，/state 里没加 ⇒ 面板上看到的情绪跟屏幕上的她对不上。
   *   两条路各写一遍的逻辑迟早会分叉（这次就是），所以收口到这里。
   *
   * ## 加工三件事
   *   ① 底色层：PAD → 9 个连续参数（`faceField`，人格偏好 + MBTI 外露幅度已叠好）
   *   ② 气泡逐字速度按人格缩放（人格基础 × 情绪系数）
   *   ③ 把慢情绪的表达式单独带出去（面板显示"她今天"，不再冒充 mood 的表情）
   *
   * ⚠️ 返回的是**深拷贝**（mood.state() 本来就是新对象，但 style 是浅拷，
   *    这里再展开一次，防止调用方改了影响内部状态）。
   */
  const moodForOutput = () => {
    try {
      const m = mood ? mood.state() : null
      if (!m) return null
      /* ② 人格语速缩放 */
      const scaled = scaleMoodStyleForPersona(m)
      /* ① 底色层 + ③ 慢情绪表达式 */
      try {
        const P = loadPersona(cfg.petPersona) || {}
        const pad = padForFace(m)
        const field = faceField(pad, cfg.petPersona, P.mbti)
        scaled.face = field.face
        scaled.facePad = pad
        /* faceLabel 保留（页面/面板/测试都靠它判断"情绪变了没有"），
         * 但现在它是**底色层的主导锚点**，不是"从情绪名查出来的一张脸"。 */
        scaled.faceLabel = field.label
        scaled.faceWeights = field.weights
      } catch { /* 向量算不出来不影响其它字段 */ }
      /* ③ 慢情绪（她今天的心情）单独一个字段。
       * 🔴 不再往 style.expression 里塞 —— 那会被页面当成"这一句配哪个表情"，
       *    于是「害羞」被 ENTP 的别名表顶成「挑衅眨眼」（真机抓到的）。 */
      try { scaled.emotionExpression = String(emotion.expression() || '') } catch { scaled.emotionExpression = '' }
      return scaled
    } catch { return null }
  }
  /**
   * ⭐⭐ 2026-11-10 「她会说什么」= 记忆 + 人格 + 时间，会刷新。
   *
   * ## 为什么放后端算
   *   页面每 2 秒轮询状态文件。如果点一下再去请求一次，会有 1~2 秒延迟 ——
   *   点她必须**立刻**有回应。所以台词提前算好、跟着状态文件推过去。
   *
   * ## 刷新规则（主人要求"会刷新"）
   *   · 每 10 分钟换一批（REFRESH_MS）
   *   · 记忆条数/最新一条变了 ⇒ 立刻换
   *   · 人格换了 ⇒ 立刻换
   *   ⇒ 她不会三天说同一句；你今天新说过的话，一会儿就会出现在她嘴里。
   *
   * ⚠️ dynamicLinesForState 本身只读缓存/记忆，不阻塞；模型现编由后台 refreshFreshVoiceLines 做。
   */
  let dynamicLinesCache = null
  /* ⭐ 2026-11-19：模型现编的“此刻碎碎念”缓存。
   *   只存已经过安全过滤的短句；没有模型/超时/不合格就留空，绝不拿旧句顶。 */
  let freshVoiceCache = { at: 0, lines: [], contextKey: '' }
  let freshVoiceBusy = false
  /** 现编碎碎念的「场景键」：同一批台词只允许在生成时的场景里用。
   *  游戏前台用 game:<app/title>（换游戏也不串）；平时用 activity:<kind>。
   *  这样游戏期间编的「添柴/捡东西」不会在关游戏后漏进 idle 池。 */
  const freshContextKeyOf = (activity, gaming) => {
    const kind = String((activity && activity.kind) || 'other')
    if (!gaming) return 'activity:' + kind
    try {
      const s = gameHub && gameHub._S && gameHub._S.fgScene
      const id = String((s && (s.app || s.title || s.label)) || '').trim()
      return 'game:' + (id || 'unknown')
    } catch { return 'game:unknown' }
  }
  const dynamicLinesForState = () => {
    try {
      const P = loadPersona(cfg.petPersona) || {}
      let atoms = []
      try {
        /* ⭐ 两批合并：**重要**的（偏好/承诺/自我/共鸣，适合当情话）
         *   + **最近**的（刚发生的事，适合"你今天…"）。
         *   只取最近 100 条的话全是"在看着改弹幕"这种观察记录，一条都用不上。 */
        const important = vault.listAtoms({ status: 'active', limit: 100, sort: 'importance' }) || []
        const recent = vault.listAtoms({ status: 'active', limit: 100 }) || []
        const seen = new Set()
        for (const a of [...important, ...recent]) {
          if (!a || !a.id || seen.has(a.id)) continue
          seen.add(a.id)
          atoms.push(a)
        }
      } catch { atoms = [] }
      let impression = ''
      let profileFields = {}
      try {
        const vs = vault.state()
        impression = String(vs?.impression || '')
        profileFields = vs?.profileFields && typeof vs.profileFields === 'object' ? vs.profileFields : {}
      } catch { impression = ''; profileFields = {} }
      /* ⭐ 当天由真实记忆生成的心事（不是 personas/*.json 里写死的 thoughts）。
       *   没有就空 —— 不拿固定心事冒充她今天的心情。 */
      let generatedThoughts = []
      try {
        const d = new Date()
        const p2 = (n) => String(n).padStart(2, '0')
        const day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
        generatedThoughts = vault.takeGeneratedThoughts(day) || []
      } catch { generatedThoughts = [] }
      /* ⭐ 此刻活动：活动状态机 + 视觉看到的那句（视觉更懂画面）。
       *   视觉 last 只在 2 分钟内新鲜时用，避免拿上一场视频的旧观察当现在。 */
      let activity = null
      try {
        const a = activityTracker ? activityTracker.state() : null
        if (a) activity = { ...a }
      } catch { /* 活动状态机还没起来 */ }
      try {
        const v = perceiver && perceiver.state ? perceiver.state().last : null
        if (v && v.activity && Date.now() - Number(v.at || 0) < 120_000) {
          const baseKind = String((activity && activity.kind) || '')
          /* 规则说发呆/离开/认不出，但视觉真的看到了 —— 以视觉为准。 */
          const kind = (baseKind && baseKind !== 'idle' && baseKind !== 'away' && baseKind !== 'other') ? baseKind : 'other'
          activity = { ...(activity || {}), kind, text: String(v.activity), detail: String(v.activity), vision: true }
        }
      } catch { /* 视觉还没起来 */ }
      const latest = atoms.reduce((mx, a) => Math.max(mx, Number(a && a.createdAt) || 0), 0)
      const thoughtKey = generatedThoughts.length
      const actKey = activity ? `${activity.kind || ''}|${String(activity.text || '').slice(0, 20)}` : ''
      /* ⭐ 2026-11-16：游戏前台也算进指纹 —— 进/出游戏必须立刻换一批台词，
       *   否则缓存里那批「夜里你还在查哪个键」会跟着进游戏继续念。
       * ⭐ 2026-11-24：场景键也进指纹；游戏关了/换游戏必须立即重建，
       *   不能让「游戏期间现编」的 freshLines 在下一个场景继续用。 */
      const gamingNow = gameForeground()
      const gamingKey = gamingNow ? 'game' : '-'
      const contextKey = freshContextKeyOf(activity, gamingNow)
      const freshKey = Number(freshVoiceCache.at) || 0
      const fp = `${String(P.id || P.name || '')}|${atoms.length}|${latest}|${String(P.mbti || '')}|${thoughtKey}|${freshKey}|${actKey}|${gamingKey}|${contextKey}`
      const now = Date.now()
      const stale = !dynamicLinesCache
        || dynamicLinesCache.fp !== fp
        || (now - Number(dynamicLinesCache.result && dynamicLinesCache.result.at || 0)) >= DYNAMIC_LINES_REFRESH_MS
      if (stale) {
        dynamicLinesCache = {
          fp,
          result: buildDynamicLines({
            persona: P, atoms, impression, generatedThoughts, activity, now,
            freshLines: freshVoiceCache.lines,
            freshContext: freshVoiceCache.contextKey,
            contextKey,
            profileFields,
            recentSpoken: recentSpoken.slice(-4).map((x) => String(x.text || '').slice(0, 40)).filter(Boolean),
            gaming: gamingNow,
          }),
        }
      }
      return dynamicLinesCache.result
    } catch { return null }
  }

  /* ⭐⭐ 2026-11-15 局域/全屏来回翻根治：状态文件只许「当前这一任」实例写。
     热重载后旧实例的某些定时器还活着（实测：豆包通话看门狗、keeper 闭包都漏过），
     旧闭包里的 cfg 还是旧值 ⇒ 它每拍把 danmakuMode=旧值 写回状态文件，
     跟当前实例轮流写 ⇒ pet.js 跟着 local/full 来回翻、全屏覆盖层开了又关
     （主人 11:15 实报：点局域弹幕变全屏又变回局域循环）。
     ⇒ 用 __deskpetCallWatch 同一个套路：全局令牌，新实例加载时顶掉旧的；
       writeWinState 开头认令牌，不是自己的朝代就不许写。 */
  const stateWriterToken = { deskpet: 'state-writer', born: Date.now() }
  try { globalThis.__deskpetStateWriter = stateWriterToken } catch { }

  const writeWinState = (extra = null, instance = 'main') => {
    try {
      /* 不是当前这一任 ⇒ 你的 cfg 是旧的，写出去只会毒害页面（模式来回翻）。 */
      if (globalThis.__deskpetStateWriter !== stateWriterToken) return
      const inst = instance === 'partner' ? 'partner' : 'main'
      const wsFile = inst === 'main' ? winStateFile : join(stateDir, 'pet-window-state-' + inst + '.json')
      let origin = ''
      try { origin = ctx.webServer?.getOrigin?.() || '' } catch { origin = '' }
      const prev = readJson(wsFile, null) || {}
      const link = linkState()
      const r = cast.resolve(inst, { persona: cfg.petPersona, performing: crosstalkActive() })
      const instPersona = r.persona, effSkin = r.skinId
      const skinRec = (() => {
        try {
          const reg = skins.readRegistry()
          return effSkin === BUILTIN_ID ? (reg.builtin || null) : (reg.skins[effSkin] || null)
        } catch { return null }
      })()
      const next = {
        on: Boolean(cfg.petOn),
        persona: instPersona,
        danmaku: Boolean(cfg.petDanmaku),
        danmakuMode: String(cfg.petDanmakuMode || 'off'),
        /* ⭐ 2026-11-07：弹幕出现方式（scroll/pop/fixed/mix）——页面按这个选动画。 */
        danmakuForm: String(cfg.petDanmakuForm || 'mix'),
        /* ⭐ 2026-11-13：全屏预设弹幕数量档（low/normal/high/shield）。 */
        danmakuDensity: String(cfg.petDanmakuDensity || 'high'),
        /* ⭐ 字幕模式（2026-10-26）：normal（普通）/ live（直播间）
         *   —— 决定**她的嘴说什么**（跟弹幕飘哪儿是两个维度）。 */
        subtitleMode: String(cfg.petSubtitleMode || 'normal'),
        /* ⭐ 鲸鱼/棋局标记/陪伴摘要这三样挪到了对象**尾部**（ts 前面）——
         *   🔴 不能插在 writeWinState 头部：selfcheck 的"liveDoc 管道"检查
         *      只提取这个函数的前 6000 字符，插中间会把 liveDoc 挤出窗口（实测）。 */
        /* ⭐ 弹幕聊天模式（2026-10-26 补进状态文件）。
         *   以前它只在页面内存里，宿主/面板都看不见 ⇒ 主人开了没人知道、
         *   状态回灌也管不着它。现在它是配置的一部分，跟着状态文件走。 */
        chatViaDanmaku: Boolean(cfg.petChatViaDanmaku),
        /* ⭐ 2026-10-27：预设弹幕开关（true = 关掉预设，只飘联动）。
           页面靠这个在重载/重启后记住主人的选择。 */
        danmakuPresetOff: Boolean(cfg.petDanmakuPresetOff),
        toolbar: cfg.petToolbar !== false,
        voice: Boolean(cfg.petVoice),
        voiceName: String(cfg.petVoiceName || DEFAULT_VOICE),
        voiceSystem: (() => {
          try {
            const v = readJson(join(stateDir, 'voice-settings.json'), {}) || {}
            return String(v.systemVoice || SYSTEM_VOICE)
          } catch { return SYSTEM_VOICE }
        })(),
        link: { state: link.state, linked: Boolean(link.linked), sources: link.sources || [] },
        /* ⭐⭐ 直播源在不在（2026-10-26）：页面据此决定要不要轮询 /pet/live。
         *   ⚠️ 只报"有没有源 + 采没采到"，不把直播内容塞进状态文件
         *      （内容走 /pet/live 单独取 —— 状态文件每 10 秒重写，弹幕塞进去会被覆盖）。 */
        live: (() => {
          try {
            const f = liveFeedOf()
            if (!f) return false
            const st = typeof f.status === 'function' ? (f.status() || {}) : {}
            return Boolean(st.running)
          } catch { return false }
        })(),
        sprite_dir: spriteDir(effSkin),
        // ⚠️ 页面靠这个 base 找接口。拆分后是 /api/deskpet（原来 /api/douyin-duty）
        /* 🔴🔴 2026-11-14 毒丸修复：origin 偶发为空 ⇒ 写进相对路径 "/api/deskpet"
           ⇒ 下一次的 prev 也是相对的 ⇒ **永远好不了**（实测 PetHost 代理全线
           "no api base"，主人通话里打字没反应）。兜底链：origin → prev →
           DSH_WEB_URL 环境变量，全是 http(s) 才写；都不行才退相对路径。 */
        api: (() => {
          const o = String(origin || '')
          if (/^https?:\/\//i.test(o)) return o + '/api/deskpet'
          const p = typeof prev.api === 'string' ? prev.api : ''
          if (/^https?:\/\//i.test(p)) return p
          const env = String(process.env.DSH_WEB_URL || '').replace(/\/+$/, '')
          if (/^https?:\/\//i.test(env)) return env + '/api/deskpet'
          return '/api/deskpet'
        })(),
        activity: typeof prev.activity === 'string' ? prev.activity : '',
        activityAt: Number(prev.activityAt) || 0,
        /* 这句话是谁说的（call / screen / task / say）——通话模式只让 call 出声，
           后台碎碎念在页面层再挡一道，避免旧插件实例/旧状态把普通台词念进电话。 */
        activitySrc: typeof prev.activitySrc === 'string' ? prev.activitySrc : '',
        /* ⭐ 人设的**权威来源**（2026-10-26）——
         *   页面自己也有一份离线兜底，但那只是"接口不通时还能说话"。
         *   真正的台词住在这里（personas/*.json），随状态文件推给页面，
         *   这样加一句台词只改 json 一处，页面不用动、也不会走散。
         *   ⚠️ 只在她换人格/hash 变了的时候才重写整份（文件不大，但没必要每拍都写）。 */
        personaDoc: (() => {
          try {
            const doc = loadPersona(instPersona, callForSkin(effSkin))
            if (!doc) return null
            const prevDoc = prev.personaDoc
            /* 🔴 2026-10-26：原来只按"人格没换"就复用旧的那份 ⇒
             *   改了 personas/*.json 页面永远收不到（实测：新加的三组字段全丢）。
             *   ⇒ 改成按**内容 hash** 判断：内容变了就重写。
             * ⭐ 2026-11-24：称呼变了也要重写 —— 否则换了形象卡，页面收到的
             *   personaDoc.live.selfName 还是上一张卡的名字。 */
            const h = personaHash(instPersona)
            const call = callForSkin(effSkin)
            const callKey = call.address + '|' + call.selfName
            if (prevDoc && prevDoc.id === doc.id && prev.persona === instPersona
              && prev.__ph === h && prev.__call === callKey) return prevDoc
            return { ...doc, __ph: h, __call: callKey }
          } catch { return null }
        })(),
        /* ⭐⭐ 直播话术库（2026-10-27 加）—— **必须进状态文件**。
         *
         *   🔴 2026-10-27 实测抓到的 bug（主人报「直播间模式还是主人的那套」）：
         *     页面读话术库走的是 `liveDocCache()` → `stateRead().liveDoc`，
         *     而 stateRead() 读的是**状态文件**（pet-window-state.json）——
         *     ⚠️ 不是 /state 接口！⇒ 状态文件里没有 liveDoc ⇒
         *     liveDocCache() 恒为 null ⇒ 弹幕池走**兜底那 4 句**
         *     （"小鱼在看着呢～"）⇒ 直播间模式下的弹幕根本不是那 60 句。
         *   ⇒ 现在把 liveDoc 放进状态文件（跟 personaDoc 一个位置、同一个道理）。
         *   ⚠️ 用内容 hash 判断"改过了没"—— 状态文件每 10 秒全量重写，
         *      话术库有一份就够大，不必每拍都重写一份。 */
        liveDoc: (() => {
          try {
            const doc = liveDoc()
            if (!doc) return null
            const h = liveDocHash()
            // ⚠️ 指纹在 liveDoc **里面**（__lh），不在顶层 —— 写的时候别搞错位置
            if (prev.liveDoc && prev.liveDoc.__lh === h) return prev.liveDoc
            return { ...doc, __lh: h }
          } catch { return null }
        })(),
        /* ── V1.1 的三个字段统一放对象尾部（原因见上面 subtitleMode 旁的注释）── */
        /* ⭐ 鲸鱼层显隐：宿主每 500ms 读它决定鲸鱼窗显/隐。
         *   任务机的 onWhaleChange 会立即触发整份重写，不等 keeper 的 10 秒拍。 */
        whale: (() => { try { return tasks.whaleState().on ? 'on' : 'off' } catch { return 'off' } })(),
        /* ⭐ 2026-11-11 B1：她正在干的活（任务机进度）→ 页面气泡。
         *   和 activity_state 的区别：这条是**她自己**的状态，来源只有 tasks；
         *   任务没开 / 小小鱼待命时是 null，气泡什么都不加。 */
        task_bubble: (() => {
          try {
            if (instance !== 'main') return null
            const w = tasks.whaleState()
            const st = tasks.state()
            const b = bubbleForTask(w, st)
            return b ? { ...b, at: b.endedAt || Date.now() } : null
          } catch { return null }
        })(),
        /* ⭐ 2026-11-09：小小鱼窗口形态（follow 小窗 / full 全屏）。
         *   宿主每 500ms 读它；变了就重建鲸鱼窗 —— 一键回退不用重打包。 */
        whaleWin: String(cfg.petWhaleWindow || 'follow'),
        /* ⭐ 棋局标记（独立红圈层）：宿主每 500ms 读它显隐/移动。
         *   关闭值用字面 'off'（花括号 JSON 会骗到 selfcheck 的花括号计数器）。 */
        marker: (() => { try { return JSON.stringify(S_marker || { on: false }) } catch { return 'off' } })(),
        companionMode: (() => { try { return String(cfg.petCompanion || 'off') } catch { return 'off' } })(),
        companionScene: (() => { try { const s = companion.state(); return s.scene ? { kind: s.scene.kind, label: s.scene.label, app: s.scene.app, confidence: s.scene.confidence } : null } catch { return null } })(),
        /* ⭐ 2026-11-01：拖动方式（custom=小鱼自己跟光标 / native=Windows 原生）。
         * 宿主每次起手拖时读它，所以面板切完下一次拖动就生效。 */
        dragMode: String(cfg.petDragMode || 'custom'),
        /* ⭐ 2026-11-01：自动攻略开关（宿主右键菜单要标当前状态 + Ctrl+Alt+G 用）。 */
        guide: (() => { try { return gameHub && gameHub.guideOn() ? 'on' : 'off' } catch { return 'off' } })(),
        /* ⭐ 2026-11-01 沉浸感边界：游戏真在前台时，pet.js 只保留全屏字幕，
         *   不弹气泡、不念状态碎碎念；切到桌面/面板后恢复正常气泡。 */
        gameActive: (() => {
          try { return Boolean(gameHub && gameHub._S && gameHub._S.fgScene && gameHub._S.fgScene.kind === 'game') } catch { return false }
        })(),
        /* ⭐ 2026-11-12：启动弹幕计划。主窗和全屏窗都读它；按 burstId 去重。
           只写最近一轮，不把历史堆进状态文件。 */
        launchBurst: launchBurstState,
        /* ⭐ 2026-11-12 亮相：只有见面（有问候）这一场为真，8 秒内页面加载都算数。
           第二只不亮相（跟着出场就够了）。 */
        entrance: inst === 'main' && Date.now() < entranceUntil,
        /* ⭐ 桌宠形象放对象尾部 —— pet-live-mode-plumbing-test 只取本函数前 6000 字符，
         *   插在中间会把 liveDoc 挤出断言窗口（这条坑代码里早就写着）。 */
        skin_id: effSkin,
        /* 导入形象走 HTTP 取 PSD（页面可能是 file://，磁盘绝对路径 fetch 不到）；
         * 内置小鱼留空 → pet.js 沿用原来的相对路径，行为不变。 */
        psd_url: (() => {
          try {
            const id = effSkin
            if (id === BUILTIN_ID || !origin) return ''
            const psd = skins.readRegistry().skins[id]?.psd || 'model.psd'
            return origin + '/api/deskpet/pet/skin/asset/' + encodeURIComponent(id) + '/' + encodeURIComponent(psd)
          } catch { return '' }
        })(),
        /* 当前该用哪份语音档案（cast.resolve 已按「这只桌宠 > 相声角色 > 形象/人格」解析好）。
         * 页面拿它拼 /pet/tts 的 voice/provider/pitch/rate。 */
        voice_profile: r.voiceProfile,
        /* 皮肤级表情库：整份推给页面，但只有「已绑定」的会在对应场景自动用
         *  （pet.js 的 boundExpression 按 bindings 过滤，未绑定的只留在 Studio）。
         * 2026-11-06 形象卡：表情模式 = default 时只用人格自带表情，不推自定义库。 */
        skin_expression_mode: skinRec && skinRec.expressionMode === 'default' ? 'default' : 'custom',
        skin_actions: Array.isArray(skinRec && skinRec.actions) ? skinRec.actions : SKIN_ACTION_IDS,
        skin_expressions: (() => {
          try {
            if (skinRec && skinRec.expressionMode === 'default') return []
            return studio.readExpressions(effSkin).presets || []
          } catch { return [] }
        })(),
        /* ⭐（B7）Studio 的 rig 设置（锚点/图层/默认参数）整份推给页面 ——
         *   在 Studio 里调的锚点/图层/待机姿态，桌宠本体也照着做。 */
        skin_rig: (() => {
          try { return studio.readRig(effSkin) } catch { return null }
        })(),
        /* 面板试听前会把它推成新时间戳；页面轮询到就停掉正在念的那句，避免两个声音打架。 */
        voice_pause_at: Number(prev.voice_pause_at) || 0,
        /* 视觉权限状态：页面据此关掉预设碎碎念自动补货（视觉开着只认真实观察）。 */
        vision_on: (() => { try { return Boolean(readJson(join(stateDir, 'vision-settings.json'), {}).on) } catch { return false } })(),
        /* ⭐ 2026-11-07 情绪余温 —— 页面拿它决定气泡语速/表情/语音音调/弹幕颜色字号。
         *  ⭐ 2026-11-09 P3：场景情绪是 neutral 时，用慢情绪的表达式补上 ——
         *   这样"她今天心情不一样"会真的写在脸上，而不是只在 prompt 里。
         *  ⭐ 2026-11-10 表情向量：额外给 face（9 个连续参数），见 moodForOutput()。 */
        mood: (() => { try { return moodForOutput() } catch { return null } })(),
        /* ⭐ 2026-11-10：她会说什么（记忆+人格+时间，10 分钟换一批）。
         *   页面点她/空闲时直接从这里取 —— 零延迟，不是固定预设池。 */
        dynamic_lines: (() => { try { return dynamicLinesForState() } catch { return null } })(),
        /* ⭐ 2026-11-07 轻量活动理解：给页面/面板看的结构化事实。
         *   activity 仍是她现在该显示的那句话（可能是刚说的话，优先级更高）。
         *   ⚠️ 放对象尾部：写状态函数的 6000 字窗口要保住 liveDoc。 */
        activity_state: null,
        /* ⭐ 2026-11-10：后台任务结果走 reply 通道。后续 keeper 重写状态时
           20 秒内要**保留**这条（否则 say() 刚写完就被下一拍抹掉，页面收不到）。 */
        reply: (prev.reply && typeof prev.reply === 'object'
          && Date.now() - Number(prev.reply.at || 0) < 20_000) ? prev.reply : null,
        /* ⭐ 2026-11-14：豆包通话模式开关。页面只有看到 call.on=true 才用
           "短句整句、打断旧句"的通话节奏；普通聊天不再因为装了 CABLE 就误进通话模式。 */
        call: (prev.call && typeof prev.call === 'object'
          && Date.now() - Number(prev.call.at || 0) < 12 * 3600_000) ? prev.call : null,
        /* 2026-11-08 表达层状态：页面据此只换表情，不把这句话再念一遍。 */
        speech_state: lastSpeech ? {
          speak: Boolean(lastSpeech.speak),
          intent: String(lastSpeech.intent || ''),
          line: String(lastSpeech.line || ''),
          expression: String(lastSpeech.expression || ''),
          anim: String(lastSpeech.anim || ''),
          reason: String(lastSpeech.reason || ''),
          at: Number(lastSpeech.at) || 0,
          /* ⭐ 2026-11-11：这一拍值不值得说 —— 排障时能回答"她为什么没说"。 */
          urgency: Number(lastSpeech.urgency) || 0,
          opportunity: lastSpeech.opportunity || null,
        } : null,
        /* ⭐ 2026-11-08 陪伴感：面板/页面可看「她的心」。 */
        heart: heart ? (() => { try { return heart.briefForPanel() } catch { return null } })() : null,
        /* ⭐ 2026-11-09 P3：慢情绪（跨天连续）。页面用它换表情/语速，面板用它显示"她今天"。 */
        emotion: (() => {
          try {
            const st = emotion.state()
            return {
              stage: st.stage,
              brief: emotion.brief(),
              expression: emotion.expression(),
              expressionLabel: emotion.expressionLabel(),
              v: st.v,
              slow: st.slow,
            }
          } catch { return null }
        })(),
        /* ⭐ 2026-11-10：她最近一次"为他"的情绪（面板/验收用：能看见她为什么这样）。 */
        owner_event: lastOwnerEvent,
        /* ⭐ 2026-11-09 P1：称呼 / 第一次见面。页面据此在启动时自动弹出聊天框，
         *   主人不用猜"她刚才那句话要我回哪里"。 */
        persona_meta: (() => {
          try {
            const p = personaOf()
            /* 第一次见面还没确认时只走全局，不让形象卡的叫法打断 onboarding。 */
            const c = p.onboarded ? callForSkin(effSkin) : resolveCall(p, null)
            return {
              address: c.address || '',
              selfName: c.selfName || '小鱼',
              addressSource: c.addressSource,
              selfNameSource: c.selfNameSource,
              metAt: Number(p.metAt) || 0,
              onboarding: personaStore.needsOnboarding(),
              prompt: personaStore.needsOnboarding() ? personaStore.onboardingPrompt() : '',
              anniversary: personaStore.anniversaryLine() || '',
            }
          } catch { return null }
        })(),
        /* ⭐ 2026-11-08：她正在问主人的话（气泡上两个按钮）。
         *   页面 __petOnState 收到就渲染，不用每秒去 /pet/hands/state 问。 */
        ask: petAskView,
        instance: inst,
        ts: Date.now(),
      }
      const actState = (() => {
        try { return activityTracker ? activityTracker.state() : null } catch { return null }
      })()
      next.activity_state = actState
      /* ⭐⭐ 2026-11-12 陪伴感 P0-1「她的作息」：宿主只给**事实**，不发号施令 ——
       *   夜不夜（23:00–06:00，跟 emotion.tick 的深夜同一条线）/ 键鼠标多久没动
       *   （activityTracker 实时外推）/ 有没有在放视频音乐（看片听歌时人本来就不动，
       *   不能算走开）。睡不睡由页面判 —— 页面才知道气泡/拖动/说话这些
       *   "现在不方便睡"的局部状态。 */
      next.doze = (() => {
        try {
          const d = new Date()
          const idleMs = actState && Number.isFinite(Number(actState.idleMs)) && Number(actState.idleMs) >= 0
            ? Number(actState.idleMs) : -1
          const playing = Boolean(actState && (
            (actState.kind === 'watching_video' && actState.player && actState.player.paused === false)
            || actState.kind === 'listening_music'
            || (actState.media && actState.media.playing !== false)
          ))
          return { idleMs, night: d.getHours() >= 23 || d.getHours() < 6, playing }
        } catch { return null }
      })()
      /* ⭐ 2026-11-10：视觉看到的那句（比窗口标题更懂画面）。
       *   页面优先念它；过期/低置信度就不念，免得把上一场视频的观察当现在。 */
      next.vision_last = (() => {
        try {
          const l = perceiver && perceiver.state ? perceiver.state().last : null
          if (!l || !l.activity) return null
          return {
            activity: String(l.activity).slice(0, 100),
            summary: String(l.summary || '').slice(0, 200),
            confidence: Number(l.confidence) || 0,
            at: Number(l.at) || 0,
          }
        } catch { return null }
      })()
      if (extra && typeof extra === 'object') Object.assign(next, extra)
      /* 旧调用点/旧插件实例写 activity 时可能不带 activitySrc；不能让上一句
         通话的 'call' 源被沿用，否则普通碎碎念会在通话里被放出来。 */
      if (extra && typeof extra === 'object' && typeof extra.activity === 'string'
        && typeof extra.activitySrc !== 'string') {
        next.activitySrc = 'say'
      }
      /* 🔴🔴 2026-10-26 修（主人：「我跟宠物文本框对话，不仅回复有问题」）
       *
       *  这里原来是**无条件**覆盖（只有 `if (link.activity && link.source)`）：
       *  结果：她刚说完一句话（say() 写进 activity），不到一秒就被状态源
       *  （刷抖音那边的"在一步步做事呢"）顶掉 —— 主人根本看不到她回了什么。
       *  实测证据：/api/deskpet/say 送进去的话，落盘文件里立刻变成
       *  "在一步步做事呢"，页面上 chars 一直是那句话的长度。
       *
       *  ⇒ 立规矩：**她刚说的话优先**。状态源的 activity 只在
       *     ① 她没有刚说过话（超过 SAY_HOLD_MS），或
       *     ② 这句话本身就是 say() 写进去的（extra 带了 activity）
       *     的时候才允许覆盖。
       *  这样"她在回答我" 和 "她随口播报状态" 不会互相踩。
       *
       *  ⚠️ 第一次实现用了 next.activityAt 判断，**实测无效** ——
       *     因为 next.activityAt 是从 prev（磁盘旧值）复制来的，
       *     而磁盘上那个时间戳早就超过 20 秒了 ⇒ 判定永远"不算刚说过"。
       *  ⇒ 改成**内存记录** lastSayAt：不依赖文件内容，说一句就更新。
       *
       *  ⚠️⚠️ 第二次踩：我把条件写进了**注释**里（这段说明文字里就有一份
       *     `if (... && !justSaid && !recentSay)`），而真正的代码还是旧的无条件版。
       *     于是"看起来改了、其实没改"，测试一直绿（因为测试也空转）。
       *     ⇒ 教训：注释里写代码片段时，**别让注释和真代码长得一样**，
       *       否则 review 时眼睛会骗自己。
       */
      const justSaid = (typeof extra === 'object' && extra && typeof extra.activity === 'string')
      if (justSaid) lastSayAt = Date.now()
      const recentSay = lastSayAt > 0 && (Date.now() - lastSayAt < SAY_HOLD_MS)
      const hasActivityState = Boolean(actState && typeof actState === 'object')
      /* ⭐ 2026-11-07 表达层上线后：有 activity_state 就不再让旧状态源直接写气泡。
       *   否则「在一步步做事呢」会和人格台词抢，主人又回到“只会重复我在干嘛”。
       *   没有 watcher 的旧环境仍走原来的兜底，保持兼容。 */
      if (!hasActivityState && link.activity && link.source && !justSaid && !recentSay) {
        // 状态源可以播报（她没在说话）
        next.activity = link.activity
        next.activityAt = Date.now()
      } else if (!hasActivityState && link.activity && link.source && recentSay && !justSaid) {
        /* 她刚说过话 ⇒ 保住她的，不用状态源的。 */
        try {
          ctx.logger?.info?.(`[deskpet] 保住她刚说的话（${Math.round((Date.now() - lastSayAt) / 1000)}s 内），`
            + `没有用状态源的「${String(link.activity).slice(0, 20)}」`)
        } catch { /* 日志失败不影响 */ }
      }
      /* 以前 activity_state.text 会被原样写进 activity；现在只允许
       * speechEngine 通过 say() 写气泡。这里把上一版残留的事实句清掉。
       * 🔴 2026-11-10 主人问「真的能判断我现在在干嘛吗」——
       *   真机状态里 `activity` 还挂着半小时前的「你在找什么呀」，而
       *   `activity_state` 已经是「发呆中…」：两张嘴各说各的，看起来就像她瞎说。
       *   ⇒ 发呆/离开/超过 90 秒没更新的旧话，一律清掉（她刚说的除外）。 */
      if (!justSaid && !recentSay && hasActivityState) {
        const prevFact = prev && prev.activity_state && typeof prev.activity_state.text === 'string'
          ? prev.activity_state.text : ''
        if (prevFact && next.activity === prevFact) {
          next.activity = ''
          next.activityAt = 0
        }
        const actAge = Date.now() - Number(prev.activityAt || next.activityAt || 0)
        if (actState.kind === 'idle' || actState.kind === 'away' || actAge > 90_000) {
          next.activity = ''
          next.activityAt = 0
        }
      }
      /* 🔴 2026-11-07：状态文件写不进 ⇒ 面板要能看见（否则主人改了设置、
       *   她没反应，还以为是自己点错了）。记下来，在 /state 里报出去。 */
      if (!writeJson(wsFile, next)) {
        stateWriteError = `状态文件写不进（${lastWriteError || '未知原因'}）—— 她可能不会跟着你的改动走`
      } else {
        /* 🔴 2026-11-07：错误必须是**当前状态**，不是历史。
         *   以前成功后从不清空 ⇒ 一次瞬时 EBUSY 会永久挂在面板上，主人以为一直坏着。 */
        stateWriteError = ''
      }
      /* 主宠每拍写完，顺手把搭档的状态也刷新（搭档的 persona/形象/语音是独立解析的）。
       * 只在搭档该显示时写，避免「仅表演模式」下留一份没人读的旧状态。 */
      if (inst === 'main' && cast.partnerVisible(crosstalkActive())) {
        try { writeWinState(null, 'partner') } catch { }
      }
    } catch { /* 写不进也不能出事 */ }
  }

  /** 她"说"一句：写进状态文件（窗口读它在气泡里念）+ 记日记 + 语音队列 */
  /* ⭐ 2026-11-12 主人：「跟小鱼对话跟她读取屏幕做出的反应记忆不通，
   *   她刚看屏幕说好像成功了耶，然后我问上句话说了什么她就不知道了」。
   *   ⇒ 她说出口的每一句都进这个最近发言环，聊天时作为「你刚才说过的话」
   *   注入 system；模型不用再去翻只记用户对话的 chatHistory。 */
  const recentSpoken = []
  const noteSpoken = (text, source = '') => {
    const t = String(text || '').trim()
    if (!t) return
    try {
      recentSpoken.push({ text: t.slice(0, 180), at: Date.now(), source: String(source || '') })
      if (recentSpoken.length > 40) recentSpoken.splice(0, recentSpoken.length - 40)
    } catch { }
  }
  const say = (text, opt = null) => {
    try {
      /* 🔴 2026-11-14：通话中只允许“给豆包说的话”走播报。
         实测通话时后台碎碎念会挤进来念一句「还在翻kiro的视频呀…」，
         或和开场白/回复抢播放；这不是她要跟豆包说的内容。 */
      if (typeof callActive === 'function' && callActive() && !(opt && opt.source === 'call')) {
        try { callDebug('say skipped (call active, non-call)'); } catch { }
        return
      }
      /* ⭐ 2026-11-09 P1/P4.4：**所有出口只在这里换称呼 / 去 AI 味**。
       *   以前「主人」散落在 70+ 处模板里，改一处漏三处；现在模板原文不动，
       *   说出去之前统一替换。气泡、TTS、弹幕、日记拿到的都是同一句。 */
      const t = personalize(String(text || ''), 400)
      if (!t) return
      /* 复读闸：只拦长句+短时间内完全一样的话。force 用于通话开场白/通话回复，
         因为同一句在每一通电话里都该说出来，不能被上一通电话的 30 分钟去重吞掉。 */
      const force = Boolean(opt && opt.force)
      try {
        const nowMs = Date.now()
        for (const [k, at] of recentSaid) { if (nowMs - at > 30 * 60_000) recentSaid.delete(k) }
        if (!force && t.length >= 6 && recentSaid.has(t)) return
        recentSaid.set(t, nowMs)
        if (recentSaid.size > 200) { const first = recentSaid.keys().next().value; recentSaid.delete(first) }
      } catch { }
      noteSpoken(t, opt && opt.source ? opt.source : 'say')
      /* ⭐⭐ 2026-11-21 主人：「聊天的时候她显示的是上上段聊天的问题」。
       *   真因（trace 12:01:30 / 12:01:32 抓到的）：
       *     /pet/chat 先 `say(replyText)` 写进 activity，**同时**又把同一句放在
       *     回包里给页面 ⇒ 页面两条通道各念一遍：
       *       ① 状态轮询读到 activity → 当碎碎念念（早 0.1~2 秒）
       *       ② 回包 → chatSend 的 sayIt 再念
       *     sayIt 的去重窗口只有 0.8/1.5 秒，两条差 2 秒就漏 ⇒ 第二句进
       *     bubbleType 队列排队 20 秒，等它出来时主人早说了两轮别的 ——
       *     看起来就是"她在答上上段聊天"。
       *   ⇒ 回包给页面的回复一律 { noActivity:true }：activity 通道不再写，
       *     只留 sendChat 那条唯一出口。日志/记忆（noteSpoken）照旧。 */
      if (opt && opt.noActivity) return
      /* ⭐ 2026-11-10：任务/后台结果走**"她在回答你"**的通道（reply），
         不再混进 activity 状态播报 —— 那条通道优先级低、还会被状态源顶掉。
         页面对 reply 用 chat 气泡样式 + 正常优先级念出来。 */
      const extra = { activity: t, activityAt: Date.now(), activitySrc: (opt && opt.source) ? String(opt.source) : 'say' }
      if (opt && opt.reply) extra.reply = { text: t, at: Date.now() }
      writeWinState(extra)
      /* ⚠️ 2026-11-08：这里**不**把每句标星日记写进 L1。
       *   她自己的气泡经常带“主人/陪着”等词，全收进记忆会变成自我复读污染。
       *   真正进 L1 的日记来源：手动记的日记/心事（下方接口）+ 每日整理出的情节摘要。 */
      /* 🔴 2026-11-10 主人：「日记不像是人写的，没有记录总结干嘛」——
       *   以前这里每说一句就 diaryAdd(kind:'activity') ⇒ 日记 = 语音流水账。
       *   现在**普通播报完全不进日记**：日记只收「他身上的事（event）」
       *   + 手动记的 + 心事。她日常说的话只留在屏幕上（activity 通道）。 */
    } catch { /* 播报是锦上添花 */ }
  }

  /* ── 日记（主人 2026-10-25：「日记功能我要的是彩蛋形式」）──
   * ⚠️ 目录名必须跟抖音那边一致（`pet-diary/`，不是 `diary/`）——
   *    搬家时她 10-25 那天的日记就在 `pet-diary/2026-10-25.jsonl`（5009 字节），
   *    名字写错就等于把她的记忆丢了，而且面板还会显示"日记本还是空的"。
   *
   * 🔴 2026-10-26 修复（搬家漏了 lib/pet-diary.mjs）——
   *    这里原来自己抄了一份读写的实现，**没有去重**：
   *    实测 2026-10-26 的日记里「嗯嗯，鱼在听呢」记了 **9 遍**，
   *    因为同一个泡泡每 2 秒被刷新一次就会重新记一条。
   *    而包里那份 `lib/pet-diary.mjs` 早就有去重 + 更细的"感人"判定，
   *    一样是搬过来了没人 import。现在统一走它，只留一层薄封装（补活动时间戳）。
   *
   * ⚠️ `at` 统一用**毫秒时间戳**（旧文件是 ISO 字符串，读取时两种都认）——
   *    页面和面板都用 `new Date(it.at)`，毫秒数字能直接喂进去。
   */
  const diaryDir = join(stateDir, 'pet-diary')
  const dayKey = (d) => { try { return todayKeyOf(d || new Date()) } catch { return '' } }
  /* 🔴🔴 2026-11-08 修（"设计太笨"审计第 8 条）：`petThoughtGap` 原来是个**假旋钮**。
   *   注释自承"兼容旧配置；实际调度由 lib/pet-thoughts.mjs 决定"，实测：
   *   `thoughtGapMs()` 写死 45~90 分钟，`cfg.petThoughtGap` 只在 /state 原样回显，
   *   改它**零效果** —— 面板上摆一个改了没用的开关，比不摆更糟。
   *   ⇒ 现在让它真的生效：`petThoughtGap` 当**最小间隔**，最大 = 2 倍。
   *     默认 2_700_000ms（45 分钟）⇒ 45~90 分钟，跟原来的行为**完全一致**，
   *     所以老用户不会有任何变化，改它才有效。 */
  const thoughtGapMsOf = () => {
    try {
      const min = Math.max(5 * 60_000, Math.min(12 * 3600_000, Number(cfg.petThoughtGap) || 2_700_000))
      return Math.round(min + Math.random() * min)
    } catch { return thoughtGapMsBase() }
  }
  /* ⭐ 2026-11-20：抽到当天已记过的句子时，换一条再试的**重试间隔**。
   *   以前撞重就罚一整个 thoughtGap（45–90 分钟）⇒ 越到后面越记不上，
   *   实测 11-20 全天只落 2 条。撞重是"池子没料"，不是"到点该写了"，
   *   罚 10 分钟足够（真抽干了也就一天少一条，不会把整天空掉）。 */
  const DUP_RETRY_MS = 10 * 60_000
  const diaryAdd = (text, opt = {}) => {
    try { return diaryAddTo(stateDir, text, opt) } catch { return { ok: false } }
  }
  const diaryRead = (day) => {
    try {
      const r = diaryReadFrom(stateDir, day || '')
      // 老文件 at 是 ISO 字符串 ⇒ 统一成毫秒数，前端只认一种
      for (const it of r.items) {
        const ms = typeof it.at === 'number' ? it.at : Date.parse(String(it.at || ''))
        it.at = Number.isFinite(ms) ? ms : 0
      }
      return r.items
    } catch { return [] }
  }
  const diaryDays = () => {
    try { return diaryDaysOf(stateDir).map((d) => ({ day: d, n: 0 })) } catch { return [] }
  }
  /* ⭐ 2026-11-10：日记正文（总结）。只吃真实素材；模型失败退回模板。 */
  const parseJsonObject = (s) => {
    const raw = String(s || '').replace(/```json/gi, '').replace(/```/g, '').trim()
    const i = raw.indexOf('{')
    const j = raw.lastIndexOf('}')
    if (i < 0 || j <= i) return null
    try { return JSON.parse(raw.slice(i, j + 1)) } catch { return null }
  }
  const diarySummaryRead = (day) => {
    try { return readDiarySummary(stateDir, day || '') } catch { return null }
  }
  /* 旧静态池里的写死句：旧日记重生成时精确排除，避免“云像棉花糖/窗外下雨”再进日记。 */
  let legacyThoughtTextsCache = null
  const legacyThoughtTexts = () => {
    if (legacyThoughtTextsCache) return legacyThoughtTextsCache
    const set = new Set()
    try {
      for (const f of readdirSync(join(pluginDir, 'personas'))) {
        if (!f.endsWith('.json')) continue
        const doc = readJson(join(pluginDir, 'personas', f), null)
        for (const t of (Array.isArray(doc?.thoughts) ? doc.thoughts : [])) {
          const text = String(typeof t === 'string' ? t : (t && t.text) || '').trim()
          if (text) set.add(text)
        }
      }
    } catch { /* 读不到就不排除 */ }
    legacyThoughtTextsCache = set
    return set
  }
  const ownerCity = () => {
    try { return String(vault.state()?.profileFields?.city || '').trim() } catch { return '' }
  }

  /** 直接按天追加一条心事；旧 thoughtAdd 的 day 参数在热重载里可能仍写“今天”，这里兜底。 */
  const appendThoughtForDay = (day, rec = {}) => {
    const d = String(day || dayKey())
    const dir = join(stateDir, 'pet-thoughts')
    try { mkdirSync(dir, { recursive: true }) } catch { }
    const f = join(dir, d + '.jsonl')
    const text = String(rec.text || '').trim()
    if (!text) return { ok: false, error: 'empty' }
    try {
      const seen = new Set()
      if (existsSync(f)) {
        for (const line of readFileSync(f, 'utf8').split('\n')) {
          if (!line.trim()) continue
          try { const o = JSON.parse(line); if (o && o.text) seen.add(o.text) } catch { }
        }
      }
      if (seen.has(text)) return { ok: true, dup: true }
      appendFileSync(f, JSON.stringify({
        at: Number(rec.at) > 0 ? Number(rec.at) : Date.now(),
        text,
        mood: String(rec.mood || ''),
        star: rec.star === true,
        anchor: String(rec.anchor || ''),
        source: String(rec.source || ''),
      }) + '\n', 'utf8')
      return { ok: true }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }

  /** 日记相关模型调用统一带硬超时：流不返回也必须让页面/定时器落地。 */
  const askDiaryModel = (args = {}, timeoutMs = 120_000) => {
    const ac = typeof AbortController === 'function' ? new AbortController() : null
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ac?.abort() } catch { }
        reject(new Error('diary-model-timeout'))
      }, Math.max(10_000, Number(timeoutMs) || 120_000))
      Promise.resolve()
        .then(() => askModel({ ...args, signal: ac ? ac.signal : args.signal }))
        .then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
    })
  }

  /* ⭐ 2026-11-29 主人「如何文笔好」：二次删改。
     第一次生成保留事实骨架；第二次只当编辑，删套话/重复/报点，不改事实。
     失败就保留原稿，绝不让润色环节把日记弄丢。 */
  const polishDiaryDraft = async ({ llm, route, draft, materials, materialText }) => {
    const draftText = String(draft || '').trim()
    if (!draftText || !llm || !route) return ''
    const system = [
      '你是日记编辑，只改文笔，不改事实。',
      '【必须】删掉「我一直都在」「我陪着你」「你不用一个人扛」这类安慰套话；删掉重复的「心里」和多余的「主人」。',
      '【必须】开头改成「今天/昨晚/刚过零点/早上/下午/晚上」+ 场景，不写 HH:mm。',
      '【必须】只保留一个最具体的动作或细节；不新增素材里没有的人、地点、天气、身体细节。',
      '只输出严格 JSON：{"today":"改好的日记"}',
    ].join('\n')
    const text = '【日记草稿】\n' + draftText
      + '\n\n【当天素材（只用来核对，不许新增）】\n' + String(materialText || '').slice(0, 4500)
    const r = await askDiaryModel({
      llm, route, text, history: [], maxTokens: 1400, system, reasoningEffort: 'low',
    }, 90_000)
    const j = parseJsonObject(String(r?.say || ''))
    const t = String(j?.today || '').trim()
    if (!t || t === draftText) return ''
    const check = summaryGrounded(t, materials || {})
    return check.ok ? t : ''
  }

  /**
   * 从“今天值得写的瞬间”生成 0~17 条心事，直接写进 pet-thoughts。
   * 主人 2026-11-25：有就写，没有就不写；不再按 45~90 分钟抽静态池。
   * 每条 at 用锚点瞬间的真实时间（不是生成时间），日记页时间线才不会穿越。
   */
  const ensureDiaryThoughts = async (day, materials, opts = {}) => {
    const d = String(day || dayKey())
    const existing = (() => { try { return thoughtReadFrom(stateDir, d).items || [] } catch { return [] } })()
    const existingAuto = existing.filter((x) => String(x.source || '') === 'diary-auto')
    /* ⭐ 2026-11-29 主人「十分最多一条心事，那么快塞满了」：
       以前一旦有 existingAuto 就 return，导致当天第一批之后永远不再记录；
       现在只在“没有新素材”时跳过，有新素材就继续按 10 分钟间隔补。 */
    const latestExistingAt = existingAuto.reduce((m, x) => Math.max(m, Number(x.at) || 0), 0)
    const latestMaterialAt = Number(materials?.stats?.latest) || 0
    if (!opts.force && existingAuto.length > 0 && latestMaterialAt <= latestExistingAt + 10 * 60_000) return existingAuto
    const room = Math.max(0, THOUGHT_MAX_PER_DAY - existingAuto.length)
    if (room <= 0) return existingAuto
    const fresh = latestExistingAt
      ? (materials.timeline || []).filter((x) => Number(x.atMs) > latestExistingAt)
      : (materials.timeline || [])
    const moments = attachThoughts(pickMoments(fresh, 17), materials.thoughts || [])
    if (!moments.length) return existingAuto
    const got = pickRoute()
    if (!got) return []
    const P = loadPersona(cfg.petPersona) || {}
    const weather = materials.weather || null
    const allow = []
    try {
      const materialText = (materials.timeline || []).map((x) => x.text || '').join('\n')
      for (const w of ['妈妈', '爸爸', '我妈', '我爸', '小时候', '童年']) if (materialText.includes(w)) allow.push(w)
      if (weather && weather.ok) {
        for (const x of (weather.hourly || [])) if (x.text) allow.push(String(x.text))
        if (/晴|少云|clear|sunny/i.test(String(weather.summary || '') + ' ' + (weather.hourly || []).map((x) => x.text).join(' '))) {
          allow.push('阳光', '太阳')
        }
      }
    } catch { }
    const system = [
      `你在写桌面宠物「${P.name || '小鱼'}」今天的心事（只写内心，不是复述事件）。`,
      '【素材分层】下面是今天真实发生的时间线；只能依据这些写感受/想法/愿望，绝不能把没发生的事写成事实。',
      '【只写内心】每条必须是“我当时心里怎么想/什么感受/什么愿望”，不要写你看到/听到/闻到/摸到/吃到的东西；不要写家人/童年/身体细节。',
      '【时间铁律】每条必须对应时间线里的一个具体瞬间；ref 填那个瞬间的编号，at 用那个瞬间的时间，不能自己编时间。',
      '【天气】只允许使用素材里给出的真实天气；没有天气数据就不写天气。',
      `【数量】有值得写的瞬间就写，最多 ${Math.min(THOUGHT_MAX_PER_DAY, room)} 条；同一个瞬间最多一条，且任意两条之间至少隔 10 分钟；没有就输出空数组。每条不超过 40 字，第一人称。`,
      '只输出严格 JSON：{"thoughts":[{"ref":0,"text":"...","mood":"sweet|moody|playful|tired|worried|proud|hungry|sleepy","star":false}]}',
    ].join('\n')
    const text = '今天的时间线：\n' + timelineForPrompt(materials.timeline || [], 40)
      + (weather && weather.ok ? '\n\n今天的真实天气：' + (weather.summary || '') : '\n\n今天没有天气数据，不要写任何天气。')
    try {
      const r = await askDiaryModel({ llm: got.llm, route: got.route, text, history: [], maxTokens: 1400, system, reasoningEffort: 'low' }, 90_000)
      const j = parseJsonObject(String(r?.say || ''))
      const list = Array.isArray(j?.thoughts) ? j.thoughts : []
      const added = []
      const usedRef = new Set()
      const usedTimes = latestExistingAt ? [latestExistingAt] : []
      const THOUGHT_MIN_GAP_MS = 10 * 60_000
      for (const x of list) {
        if (added.length >= Math.min(THOUGHT_MAX_PER_DAY, room)) break
        const ref = Number(x?.ref)
        const item = (materials.timeline || [])[Number.isFinite(ref) ? ref : -1]
        if (!item) continue
        if (usedRef.has(String(ref))) continue
        const atMs = Number(item.atMs) || 0
        if (atMs && usedTimes.some((t) => Math.abs(t - atMs) < THOUGHT_MIN_GAP_MS)) continue
        const tx = String(x?.text || '').trim().slice(0, 120)
        if (!tx) continue
        if (!thoughtAllowed(tx, { at: item.atMs, weather, allow, blockedTexts: legacyThoughtTexts() })) continue
        const rr = appendThoughtForDay(d, {
          text: tx,
          mood: String(x?.mood || ''),
          star: x?.star === true,
          at: Number(item.atMs) || Date.now(),
          anchor: '#' + ref,
          source: 'diary-auto',
        })
        if (rr?.ok && !rr.dup) {
          added.push({ text: tx, at: item.atMs, mood: String(x?.mood || ''), star: x?.star === true })
          usedRef.add(String(ref))
          if (atMs) usedTimes.push(atMs)
        }
      }
      if (added.length) log(`[diary] 生成 ${added.length} 条今天的锚定心事`)
      return added
    } catch (e) {
      log('[diary] 生成心事失败：' + String(e?.message || e))
      return []
    }
  }

  const diarySummaryGenerateCore = async (day, opts = {}) => {
    const d = day || dayKey()
    let materials = { day: d, events: [], manual: [], chat: [], tasks: [], thoughts: [], timeline: [], stats: {} }
    const weather = opts.weather || await (async () => {
      try { return await weatherForDay(stateDir, ownerCity(), d) } catch (e) { return { ok: false, error: String(e?.message || e) } }
    })()
    try {
      const legacy = legacyThoughtTexts()
      const collectOpts = {
        sessionsDir: (() => { try { return join(memoryStore.namespaceDir(), 'sessions') } catch { return '' } })(),
        handsLogFile: join(stateDir, 'hands.log'),
        weather,
        filterThought: (x) => thoughtAllowed(x?.text, {
          at: Number(x?.at) || 0,
          weather,
          blockedTexts: legacy,
        }),
      }
      materials = collectDayMaterials(stateDir, d, collectOpts)
      materials.weather = weather
      /* ⭐⭐ 2026-11-27：把当天事件素材池并进 events。
       *   事件流水已不再逐条写日记（那是监控腔/情绪误判的根源），
       *   改为攒在这里，由 summary 生成器交给模型 —— 让她看完整天的经历
       *   再用自己的口吻写，而不是每件事都拼一条「主人今天这段电影很吓人：…」。 */
      try {
        const pool = diaryEventPoolFor(d)
        if (pool.length) {
          const have = new Set((materials.events || []).map((x) => String(x.text || '')))
          for (const p of pool) {
            if (have.has(p.text)) continue
            materials.events.push({ at: p.at, text: p.text, kind: 'event', star: false })
          }
        }
      } catch { }
      /* 先按“今天值得写的瞬间”生成 0~17 条锚定心事；再重新收集素材。 */
      if (opts.generateThoughts !== false) {
        try { await ensureDiaryThoughts(d, materials, { force: opts.force === true || opts.regen === true }) } catch { }
        materials = collectDayMaterials(stateDir, d, collectOpts)
        /* 🔴 重收一次会把上面并进来的素材池冲掉 ⇒ 这里**再并一次**（幂等：按文本去重）。 */
        try {
          const pool2 = diaryEventPoolFor(d)
          if (pool2.length) {
            const have2 = new Set((materials.events || []).map((x) => String(x.text || '')))
            for (const p of pool2) {
              if (have2.has(p.text)) continue
              materials.events.push({ at: p.at, text: p.text, kind: 'event', star: false })
            }
          }
        } catch { }
      }
    } catch { }
    materials.weather = weather
    materials.moments = attachThoughts(pickMoments(materials.timeline || [], 3), materials.thoughts || [])
    /* ⭐ 2026-11-25：指纹改成“总条数 + 最新时间 + 末尾 hash”，不再用被截断的数组长度；
       否则 34 条事件的日子永远停在 12 条那个版本。 */
    const st = materials.stats || {}
    const mat = {
      e: st.events || materials.events.length,
      m: st.manual || materials.manual.length,
      t: st.visibleThoughts || materials.thoughts.length,
      k: st.tasks || materials.tasks.length,
      c: st.chatUser || materials.chat.filter((x) => x.role === 'user').length,
      call: st.calls || (materials.calls || []).length,
      latest: st.latest || 0,
      tail: st.tail || '',
    }
    const matChanged = (cached) => JSON.stringify((cached && cached.mat) || {}) !== JSON.stringify(mat)
    const isToday = d === dayKey()
    const nowHour = new Date().getHours()
    if (!opts.force) {
      const cached = diarySummaryRead(d)
      if (cached && cached.today) {
        /* 重试规则（时效性）：
           · fallback 只是「暂记」：超 10 分钟或素材变了就重写；
           · model 写的：素材没变就是定稿；素材变了也要重写，但 10 分钟内不追（冷却）；
           · 21:00 后必须有一次 final，不能停在早上的草稿口吻。 */
        const age = Date.now() - Number(cached.at || 0)
        const needFinal = isToday && nowHour >= 21 && cached.phase !== 'final'
        const stale = (cached.source === 'fallback' && age > 10 * 60_000) || matChanged(cached) || needFinal
        const cooling = age < 10 * 60_000
        if (!(stale && !cooling)) return { ok: true, cached: true, ...cached }
      }
    }
    const P = loadPersona(cfg.petPersona) || {}
    if (!hasMaterial(materials)) {
      const fb = fallbackSummary(P, materials)
      /* ⭐ 空状态**不落盘**：早上还没素材时打开一次，不该把"今天没什么大事"缓存一整天。 */
      return { ok: true, cached: false, day: d, today: fb.today, did: fb.did, at: Date.now(), source: 'empty' }
    }
    const phase = String(opts.phase || (isToday ? (nowHour >= 21 ? 'final' : 'draft') : 'final'))
    const nowD = isToday ? new Date() : new Date(d + 'T23:59:00')
    const nowTime = String(nowD.getHours()).padStart(2, '0') + ':' + String(nowD.getMinutes()).padStart(2, '0')
    const isEvening = !isToday || nowD.getHours() >= 21
    const didSafe = (() => { try { return fallbackSummary(P, materials).did } catch { return [] } })()
    let out = null
    try {
      const got = pickRoute()
      if (!got) throw new Error('no-route')
      const built = buildSummaryPrompt(P, materials, { nowTime, isEvening })
      const baseText = built.text
      let lastReason = ''
      for (let attempt = 0; attempt < 2 && !out; attempt++) {
        const text = baseText + (lastReason
          ? `\n\n【纠错】上一版没通过校验（${lastReason}），按规则重写；宁可写短，不许补新事实。`
          : '')
        const r = await askDiaryModel({ llm: got.llm, route: got.route, text, history: [], maxTokens: 5000, system: built.system, reasoningEffort: 'low' }, 100_000)
        const rawSay = String(r?.say || '')
        const j = parseJsonObject(rawSay)
        const today = String(j?.today || '').trim()
        if (!today) {
          lastReason = 'empty'
          if (attempt === 1) {
            const dbg = { route: (got.route && (got.route.name || got.route.id)) || '?', sayLen: rawSay.length, r: r || null }
            throw new Error('empty-summary ' + JSON.stringify(dbg).slice(0, 260) + ' raw=' + rawSay.slice(0, 160))
          }
          continue
        }
        const check = summaryGrounded(today, materials)
        if (!check.ok) {
          lastReason = String(check.reason || 'ungrounded')
          log('[diary-summary] 正文校验失败，重写一次：' + lastReason)
          continue
        }
        out = {
          today: today.slice(0, 600),
          did: didSafe,
          used: Array.isArray(j?.used) ? j.used.map((x) => Number(x)).filter(Number.isFinite).slice(0, 20) : [],
          source: 'model',
        }
      }
      if (!out) throw new Error('grounded-fail:' + (lastReason || 'unknown'))
      /* ⭐ 2026-11-29：二次删改。只改文笔，不改事实；失败就保留原稿。 */
      if (out) {
        try {
          const polished = await polishDiaryDraft({
            llm: got.llm,
            route: got.route,
            draft: out.today,
            materials,
            materialText: baseText,
          })
          if (polished) out.today = polished.slice(0, 600)
        } catch (e) {
          log('[diary-summary] 润色失败，保留原稿：' + String(e?.message || e))
        }
      }
    } catch (e) {
      /* 🔴 2026-11-15：失败原因写进 summary 文件（后端日志不落盘，主人报
         「日记内容不对劲」时小鱼能直接看到当年为什么退化成模板）。 */
      out = { ...fallbackSummary(P, materials), source: 'fallback', err: String(e?.message || e).slice(0, 160) }
      log('[diary-summary] 模型失败，用兜底：' + String(e?.message || e))
    }
    const rec = writeDiarySummary(stateDir, d, { ...out, at: Date.now(), mat, phase }) || { day: d, ...out, at: Date.now(), phase }
    return { ok: true, cached: false, ...rec }
  }

  /* 同一天只允许一个 diarySummaryGenerate 在跑：页面 POST 和自动定时器不打架。 */
  const diarySummaryInflight = new Map()
  const diarySummaryGenerate = (day, opts = {}) => {
    const key = String(day || dayKey())
    if (diarySummaryInflight.has(key)) return diarySummaryInflight.get(key)
    const p = diarySummaryGenerateCore(key, opts).finally(() => { diarySummaryInflight.delete(key) })
    diarySummaryInflight.set(key, p)
    return p
  }

  /* ── 她的「心事」─────────────────────────────────────────────────────
   * 🔴 2026-10-26 主人：「内容不是记录做了什么事，是心事啊！」
   *   原来日记记的是"她说了什么" ⇒ 纯流水账。主人要的是**内心独白**。
   *   ⇒ 现在两条线：pet-diary/（说的话）+ pet-thoughts/（心里想的）。
   *   ⇒ 日记本窗口显示**心事**这条。
   *
   *   为什么抽签而不是每次都记：
   *   ① 每分钟一条 ⇒ 一周几百条 ⇒ 看不动
   *   ② 而且全是废话 ⇒ 主人想看的是"她心里那点事"，要**稀**才有味道
   *   ⇒ 洗牌袋（personas 的 thoughts 池，一轮不重复）+ 冷却间隔。 */
  let thoughtBag = []
  let thoughtBagPersona = ''
  let thoughtBagDay = ''
  let thoughtBagSig = ''
  let lastThoughtAt = 0
  /* 当天写入状态：{ day, count, lastAt, nextAt }。
   * ⚠️ 必须持久化：以前 lastThoughtAt 只在内存里，插件一重启就从 0 开始，
   *    13 条心事会在凌晨 73 分钟内被倒完，之后一整天没有新日记。 */
  let thoughtState = null

  /** 抽一条心事（洗牌袋，一轮不重复）。返回 null = 池子真的空了。
   *  ⭐ 2026-11-25：静态人格池彻底退出心事链路——它不是今天的、也不是心事。
   *  没有生成心事就返回 null（有就写，没有就不写，不拿写死的句子凑）。 */
  const drawThought = () => {
    const pool = []
    const seen = new Set()
    const push = (x) => {
      const t = typeof x === 'string' ? x : String((x && x.text) || '')
      const k = t.trim()
      if (!k || seen.has(k)) return
      seen.add(k)
      pool.push(x)
    }
    if (cfg.petMemoryVault !== false) {
      try {
        for (const g of vault.takeGeneratedThoughts(dayKey())) {
          if (thoughtAllowed(g?.text || g, { blockedTexts: legacyThoughtTexts() })) push(g)
        }
      } catch { /* 记忆库没起来就没有心事 */ }
    }
    if (!pool.length) return null
    const sig = pool.map((x) => String(typeof x === 'string' ? x : (x && x.text) || '')).join('\u0000').slice(0, 2000)
    if (thoughtBagPersona !== cfg.petPersona || thoughtBagDay !== dayKey() || thoughtBagSig !== sig) {
      thoughtBagPersona = cfg.petPersona
      thoughtBagDay = dayKey()
      thoughtBagSig = sig
      thoughtBag = []
    }
    const r = pickThoughtOf(pool, thoughtBag)
    if (!r) return null
    thoughtBag = r.bag
    return r.item
  }

  /** 当前时间之后的下一个可记时段（08:00–00:30 之外就跳到 08:00）。 */
  const nextThoughtActiveAt = (from) => {
    const d = new Date(from)
    const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
    if (h >= 8 || h < 0.5) return from
    if (h < 8) {
      d.setHours(8, 0, 0, 0)
      return d.getTime() + Math.floor(Math.random() * 10) * 60_000
    }
    d.setDate(d.getDate() + 1)
    d.setHours(8, 0, 0, 0)
    return d.getTime() + Math.floor(Math.random() * 10) * 60_000
  }

  /** 取/初始化当天状态。没有状态文件时按已有条目补齐，避免重启后重复倒豆子。 */
  const ensureThoughtState = () => {
    const day = dayKey()
    if (thoughtState && thoughtState.day === day) return thoughtState
    let st = null
    try { st = thoughtStateReadFrom(stateDir, day) } catch { st = null }
    if (!st) {
      let items = []
      try { items = thoughtReadFrom(stateDir, day).items || [] } catch { items = [] }
      const lastAt = items.reduce((m, x) => Math.max(m, Number(x?.at) || 0), 0)
      st = {
        day,
        count: items.length,
        lastAt,
        nextAt: items.length
          ? lastAt + thoughtGapMsOf()
          : (thoughtIsActiveAt(new Date()) ? Date.now() + thoughtGapMsOf() : nextThoughtActiveAt(Date.now())),
      }
    }
    if (!st.nextAt) st.nextAt = thoughtIsActiveAt(new Date()) ? Date.now() : nextThoughtActiveAt(Date.now())
    /* 刚清空/新装：第一条不必再等 45–90 分钟，当前时段允许就尽快记一条，
     * 让主人打开日记能看到“从现在开始”的一条真实时间，而不是空的。 */
    if (st.count === 0 && thoughtIsActiveAt(new Date()) && st.nextAt > Date.now() + 30 * 60_000) {
      st.nextAt = Date.now()
    }
    thoughtState = thoughtStateWriteTo(stateDir, st)
    return thoughtState
  }

  /** 记一条心事（可能什么都不记 —— 由时段、每日上限、间隔共同决定）。 */
  const maybeThought = (opt = {}) => {
    /* ⭐ 2026-11-25：自动心事改由 ensureDiaryThoughts() 按“今天值得写的瞬间”生成，
       keeperTick 不再从旧生成池/静态池抽签；手动入口（POST /pet/thoughts）不受影响。
       保留 opt.force 供旧测试/兼容调用，但正常 tick 不再写。 */
    if (!opt.force) return null
    const now = Date.now()
    const st = ensureThoughtState()
    if (!opt.force) {
      if (st.count >= THOUGHT_MAX_PER_DAY) return null
      if (!thoughtIsActiveAt(new Date(now))) {
        const next = nextThoughtActiveAt(now)
        if (next !== st.nextAt) {
          st.nextAt = next
          thoughtState = thoughtStateWriteTo(stateDir, st)
        }
        return null
      }
      if (now < st.nextAt) return null
    }
    const t = drawThought()
    if (!t) return null
    const text = typeof t === 'string' ? t : String(t.text || '')
    if (!text) return null
    /* 🔴🔴 2026-10-28 深夜修（真 bug）：这里原来调 `thoughtAdd(...)` ——
       可它在本文件里的名字是 **thoughtAddTo**（import 时加了别名）⇒
       每次记心事都 ReferenceError，还被调用方的空 catch 静默吞掉
       ⇒ 心事线从 10-26 15:22 起一条都没写过，日记本里全是旧账
       （主人报的"日记时间不符合"就是它）。跟 /pet/thoughts POST 那次同一个坑。 */
    const r = thoughtAddTo(stateDir, {
      text,
      mood: typeof t === 'string' ? '' : String(t.mood || ''),
      star: typeof t === 'string' ? false : t.star === true,
      at: now,
    })
    if (r?.ok && !r.dup) {
      st.count += 1
      st.lastAt = now
      st.nextAt = now + thoughtGapMsOf()
      thoughtState = thoughtStateWriteTo(stateDir, st)
      lastThoughtAt = now
      log('她的心事：' + text.slice(0, 24))
    } else if (r?.dup) {
      /* 🔴🔴 2026-11-20 主人：「这两天日记怎么是空的」——**第二个真原因**。
       *
       * ## 原来的写法
       *   抽到当天已记过的句子 ⇒ 把 nextAt 往后推**一个完整间隔**（45–90 分钟）。
       *   看起来是"防每 15 秒重试一次"，实际后果是：
       *   静态池只有十几条 + 洗牌袋抽干后会重新洗一袋 ⇒
       *   第二次洗到同一句时，这一天就白等 45–90 分钟。
       *   而且越到后面越容易撞重（一天上限 8 条、池子十几条），
       *   ⇒ 实测 11-20 全天只落 2 条，nextAt 却一直被推到 45 分钟后。
       *
       * ## 现在
       *   撞重 ⇒ **立刻换一条再试**（最多 5 次），不罚一整个间隔。
       *   真全撞过（池子今天抽干了）才往后推，而且只推 DUP_RETRY_MS（10 分钟）——
       *   那是"池子没料"不是"到点该写了"，不该罚 45 分钟。 */
      let got = null
      for (let i = 0; i < 5 && !got; i++) {
        const t2 = drawThought()
        if (!t2) break
        const tx = typeof t2 === 'string' ? t2 : String(t2.text || '')
        if (!tx || tx === text) continue
        const r2 = thoughtAddTo(stateDir, {
          text: tx,
          mood: typeof t2 === 'string' ? '' : String(t2.mood || ''),
          star: typeof t2 === 'string' ? false : t2.star === true,
          at: now,
        })
        if (r2?.ok && !r2.dup) { got = { r: r2, text: tx }; break }
      }
      if (got) {
        st.count += 1
        st.lastAt = now
        st.nextAt = now + thoughtGapMsOf()
        thoughtState = thoughtStateWriteTo(stateDir, st)
        lastThoughtAt = now
        log('她的心事（换一条）：' + got.text.slice(0, 24))
        return got.r
      }
      /* 池子今天真的抽干了：10 分钟后再试，不罚一整个间隔。 */
      st.nextAt = now + DUP_RETRY_MS
      thoughtState = thoughtStateWriteTo(stateDir, st)
    }
    return r
  }
  const thoughtRead = (day) => {
    try {
      const r = thoughtReadFrom(stateDir, day || '')
      const blocked = legacyThoughtTexts()
      if (blocked && blocked.size) {
        r.items = (r.items || []).filter((x) => !blocked.has(String(x?.text || '').trim()))
        r.stars = r.items.filter((x) => x.star === true).length
      }
      return r
    } catch { return { day, items: [], stars: 0 } }
  }
  const thoughtDays = () => {
    try { return thoughtDaysOf(stateDir) } catch { return [] }
  }

  /* ── 语音合成（edge-tts，实测短句约 2 秒；失败不抛、绝不退化到英文 SAPI）── */
  const ttsDir = join(stateDir, 'tts-cache')
  const ttsCache = makeTtsCache({ max: 64 })
  /* ⭐ 2026-10-28 09:54 主人拍板：「三个同时合成」——
     三段播报要合成 ①②③ 三段语音，原来 `ttsChain` 串行 ⇒ 3×2 秒全排在她开口前面。
     本机实测 3 个 edge-tts 并发各 ~2.5s、总 2.7s（不是 CPU 瓶颈）。
     ⇒ 开 3 条道（一条评论最多 ①②③ 三段；同一句并发请求用 ttsInflight 归并）。 */
  const TTS_LANES = 3
  const ttsLanes = Array.from({ length: TTS_LANES }, () => Promise.resolve())
  let ttsLaneIdx = 0
  const ttsInflight = new Map()
  const ttsStats = { spawned: 0, hits: 0, fails: 0, timeouts: 0, lastMs: 0, lastError: '', workerUsed: 0, spawnUsed: 0 }
  let pyProbe = null
  const ttsPython = async () => {
    if (pyProbe) return pyProbe
    const cands = []
    // ① 配置里指了几个就试几个（支持空格分隔，比如 "py -3"）
    if (cfg.pythonPath.trim()) cands.push(cfg.pythonPath.trim().split(/\s+/))
    // ② 插件自己的 venv（装了 edge-tts 就能用，不依赖系统 python）
    cands.push([join(stateDir, '.venv', 'Scripts', 'python.exe')])
    // ③ 系统 python
    cands.push(['python'], ['py', '-3'], ['python3'])
    pyProbe = await resolvePython(cands)
    log(`语音解释器：${pyProbe.ok ? pyProbe.command + ' ' + (pyProbe.args || []).join(' ') : '没找到（' + pyProbe.reason + '）'}`)
    return pyProbe
  }
  /* ⭐⭐ 2026-11-08 语音提速 Phase 2：常驻 TTS worker。
   *
   * 主人：「现在聊天的语音合成有点慢啊」—— 实测 16 字也要 3.5 秒，
   * 而 300 字 5.8 秒、500 字 8.8 秒：**大头是每次起 python + import edge_tts**（约 2.3 秒），
   * 跟文字长短几乎无关。⇒ 起一个常驻进程，import 一次，之后每条请求只是一行 JSON。
   *
   * 🔴 三条硬约束：
   *   ① **失败必须自动回退**到原来的 spawn 方案（老机器 / 没装 edge-tts 行为完全不变）。
   *   ② **不许新增面板开关** —— 自动启用、自动回退，普通用户不需要知道有这东西。
   *   ③ worker 只是"更快的那条路"，**不是唯一的路**：它死了语音也得有声。
   * 排障开关：环境变量 DSH_TTS_WORKER=0 可强制回退（不进 UI）。
   */
  const ttsWorker = (() => {
    try {
      if (String(process.env.DSH_TTS_WORKER || '') === '0') {
        log('TTS worker 被 DSH_TTS_WORKER=0 关掉，走 spawn 方案')
        return null
      }
      const scriptPath = join(pluginDir, 'tools', 'pet-tts-worker.py')
      if (!existsSync(scriptPath)) {
        log('TTS worker 脚本不在（tools/pet-tts-worker.py），走 spawn 方案')
        return null
      }
      return createTtsWorker({
        scriptPath,
        // python 用同一套探测结果（可能是 py -3，带固定参数）
        resolvePython: async () => {
          const py = await ttsPython()
          return py.ok ? { command: py.command, args: py.args || [] } : { command: '', reason: py.reason }
        },
        log,
      })
    } catch (e) {
      log('TTS worker 起不来（不影响语音，走 spawn）：' + String(e?.message ?? e).slice(0, 160))
      return null
    }
  })()
  /** 预热 worker（第一次语音之前就在后台 import 好，第一条也能快）。
   *  ⚠️ 不 await：插件加载不能被 python 启动拖住。 */
  if (ttsWorker) {
    setTimeout(() => { try { ttsWorker.warm() } catch { } }, 1500)
    /* 插件卸载/重载时把常驻 python 收掉 —— 不然重载几次就攒一堆孤儿进程
       （每个都占着 30~50MB，主人只看到"内存越来越高"）。 */
    try {
      ctx.effect(() => () => { try { ttsWorker.dispose() } catch { /* 已经没了 */ } }, 'deskpet: TTS worker 收摊')
    } catch { /* 没有 effect 能力就交给进程退出 */ }
  }
  /** 三条道轮流跑；key 相同的请求合并成同一个 promise（同名文件不并发写）。
   *  ⭐ 2026-11-14：每条任务再加一个**总时限** —— 以前 lane 上只要有一个 synth
   *     永远不返回，这条道就永久堵死，后面所有 TTS 排队等到天荒地老（页面看到的就是
   *     "语音泵卡死"）。现在到点就 reject，lane 立即恢复，页面也会收到明确错误。 */
  const TTS_TASK_TIMEOUT_MS = 20_000
  const withTtsDeadline = (p, ms, label) => new Promise((resolve, reject) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try { ttsStats.timeouts++ } catch { }
      reject(new Error(String(label || 'tts-timeout')))
    }, Math.max(1000, Number(ms) || TTS_TASK_TIMEOUT_MS))
    Promise.resolve(p).then(
      (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v) },
      (e) => { if (done) return; done = true; clearTimeout(timer); reject(e) },
    )
  })
  const ttsEnqueue = (key, fn) => {
    const k = String(key || '')
    const inflight = ttsInflight.get(k)
    if (inflight) return inflight
    const lane = ttsLaneIdx++ % TTS_LANES
    const run = withTtsDeadline(ttsLanes[lane].then(fn, fn), TTS_TASK_TIMEOUT_MS, 'tts-lane-timeout')
    ttsLanes[lane] = run.then(() => undefined, () => undefined)
    const p = run.finally(() => { ttsInflight.delete(k) })
    ttsInflight.set(k, p)
    return p
  }
  try { sweepTtsDir(ttsDir).catch?.(() => {}) } catch { /* 清残留失败无所谓 */ }

  /* ── 她的对话（本地意图 + 可选的真模型）──
   *  ⭐ 拆出来之后「真模型」这条要**可选**：宠物自己不该依赖 DSH 的 llm 服务在不在。
   *     有 llm 就用（她的答复会更像人），没有就本地意图 + 人格台词兜底。
   *     这是"宠物能独立活着"的一部分，不是降级偷懒。
   *
   *  🔴🔴 2026-10-26 修复（搬家漏了 lib/pet-brain.mjs）——
   *    这里原来是一段**手抄的 4 条正则**（你是谁/在吗/吃/兜底），而真正那份
   *    `lib/pet-brain.mjs`（时间/日期/卖萌/跳舞/挥手/困/喂饭 七类意图 + 白名单动作）
   *    跟着代码搬进包里，却没人 import ⇒ 她对"现在几点了"「今天几号」「跳个舞」
   *    一律回「嗯嗯，鱼在听呢」。主人 2026-10-24 就为这个骂过一次
   *    （「我跟她说话你是怎么设计的，收到消息乱回？」），拆分时原样退回去了。
   *
   *    现在：matchLocalIntent 先跑（命中就 0 延迟 0 token 直接做），
   *    没命中才问真模型，模型也不在/失败 ⇒ 人格台词兜底（明确标 brain）
   */
  let chatHistory = cfg.petMemoryVault !== false
    ? (() => { try { return vault.loadChatHistory(20, { persona: cfg.petPersona }) } catch { return [] } })()
    : []
  /** 统一聊天记录出口：内存数组 + sessions/chat-YYYY-MM-DD.jsonl（重载可恢复）。 */
  const pushChat = (role, content) => {
    const text = String(content || '')
    if (!text) return
    chatHistory.push({ role, content: text })
    if (chatHistory.length > 20) chatHistory = chatHistory.slice(-20)
    if (cfg.petMemoryVault !== false) {
      try { vault.appendChat(role, text, { persona: cfg.petPersona }) } catch { }
    }
  }
  /* 🔴🔴🔴 2026-10-27 修（主人：「换人格等同换人」）——
   *   **换人格必须清空对话历史**，否则上一任的说话方式会污染这一任。
   *
   *   实测证据（本次改完 system prompt 之后）：
   *     当前人格 ESFP（"感叹号多！元气满满！说话像在开派对"），
   *     问「你叫什么名字」⇒ 回「小鱼呀，就叫小鱼～刚刚不是说了嘛…」
   *     —— 软绵绵、没有感叹号，**完全不是 ESFP**。
   *     原因不是 prompt 没生效（拼出来的 system 是对的），
   *     而是 history 里还压着前几轮「小鱼…软软的」的回复 ⇒ 模型照着历史的口吻写。
   *
   *   ⇒ 现在：每次**人格变了**就把 chatHistory 清空（换人 = 换记忆）。
   *     ⚠️ 用轮询比对而不是塞进 saveCfg：saveCfg 定义在 chatHistory 之前（TDZ）。
   */
  let chatPersonaSeen = cfg.petPersona
  const syncPersonaSwitch = () => {
    if (cfg.petPersona === chatPersonaSeen) return
    log(`换人格：${chatPersonaSeen} → ${cfg.petPersona}（清空对话语气历史；事实记忆保留）`)
    chatPersonaSeen = cfg.petPersona
    chatHistory = []
    /* 换人格 = 换人：她上一任说过的话也不能当成自己说的。 */
    try { recentSpoken.length = 0 } catch { }
    if (cfg.petMemoryVault !== false) { try { vault.clearChatHistory() } catch { } }
  }
  /* 🔴🔴 2026-10-26 修「连打好几句，她就不动了」——
   *   chatHistory 是**共享可变状态**，而 /pet/chat 是**并发**处理的。
   *   原来没有互斥 ⇒ 并发时两个请求会交错：
   *     请求A：push(userA) → await 模型(1.5 秒)
   *     请求B：push(userB) → await 模型(1.5 秒)  ← 此时 history = [userA, userB]
   *   ⇒ A 的模型看到 [userA, userB]（混进了 B 的话）
   *   ⇒ A 的答案 push 之后 B 的答案再 push ⇒ **顺序也乱了**
   *   实测症状：她答的是**上一轮**的问题（主人连打时看到）。
   *   ⇒ 现在用一把**串行锁**把"取历史 → 调模型 → 写回历史"整段保护起来：
   *     并发请求排队进来 ⇒ 历史永远一轮一轮地长 ⇒ 不会串、不会乱序。
   *   （页面那边本来就有 chatBusy 排队，但**任何人都能直接打 API**，
   *     所以后端自己也必须守住。） */
  let chatChain = Promise.resolve()
  /** 把一段逻辑排成串行（后到的等前面的跑完）。 */
  const chatSerial = (fn) => {
    const run = chatChain.then(fn, fn)
    chatChain = run.then(() => undefined, () => undefined)
    return run
  }
  const personas = () => loadPersona(cfg.petPersona) || {}
  /** 人格台词兜底（只有"真的没听懂"才走到这） */
  const personaLine = (key, fb) => {
    const P = personas()
    const a = P?.lines?.[key] ?? P?.[key]
    if (Array.isArray(a) && a.length) return a[Math.floor(Math.random() * a.length)]
    return fb
  }
  /** 她的脑子第 0 层：本地意图（命中即答，含动作）。没命中返回 null。
   *  ⚠️ 2026-10-28：要告诉她**现在是不是直播间** ——
   *     「你主人呢」在直播间答固定那句（主人定的措辞），
   *     在普通模式不拦（那是主人本人在问，交给模型说人话）。 */
  const localBrain = (text) => {
    const hit = matchLocalIntent(text, { live: cfg.petSubtitleMode === 'live' })
    if (hit) return hit
    return null
  }
  /** 当前 DSH 会话实际选中的模型。
   *  桌宠不是 Agent 会话，不能只看全局 agentDefaultModel —— 主人在 DSH 里
   *  换过模型后，桌面上的识图/聊天/任务必须跟着当前会话走。
   *  优先级：live root 的 modelSelection 投影（pending 优先）> 最近的
   *  session 投影 > 该 session 的 requestHeader；都没有才退回默认值。 */
  const pickSessionRoute = () => {
    try {
      const agents = ctx.get?.('agents')
      const projections = ctx.get?.('sessionProjections')
      const list = []
      const seen = new Set()
      const add = (s) => {
        if (!s) return
        const id = String(s.id ?? '')
        if (!id || seen.has(id)) return
        seen.add(id)
        list.push(s)
      }
      try { for (const a of agents?.roots?.() || []) add(a?.session) } catch { }
      try { for (const s of ctx.get?.('sessions')?.list?.() || []) add(s) } catch { }
      const selectionOf = (s) => {
        try {
          const p = projections?.stateOf?.(s, 'modelSelection')
          const sel = p?.pending ?? p?.lastUsed
          if (sel?.provider && sel?.model) return sel
        } catch { }
        try {
          const cfg = s.requestHeader?.()?.config
          if (cfg?.provider && cfg?.model) return { provider: cfg.provider, model: cfg.model }
        } catch { }
        return null
      }
      let best = null
      for (const s of list) {
        const sel = selectionOf(s)
        if (!sel) continue
        let at = 0
        try { at = Number(projections?.stateOf?.(s, 'sessionListMetadata')?.lastPromptAt) || 0 } catch { }
        if (!best || at >= best.at) best = { provider: sel.provider, model: sel.model, at }
      }
      return best ? { provider: best.provider, model: best.model } : null
    } catch { return null }
  }

  /** 模型路由：当前会话模型 > DSH 默认选择 > 第一个 provider。拿不到就 null（不假装能答）。 */
  const pickRoute = () => {
    const llm = (() => { try { return ctx.get?.('llm') } catch { return null } })()
    if (!llm || typeof llm.stream !== 'function') return null
    let route = pickSessionRoute()
    if (!route) {
      try {
        const sel = ctx.get?.('agentDefaultModel')?.currentSelection?.()
        if (sel && sel.provider && sel.model) route = { provider: sel.provider, model: sel.model }
      } catch { /* 没这个服务就退 */ }
    }
    if (!route) {
      try {
        const ps = llm.listProviders?.() || []
        if (ps.length) route = { provider: ps[0].id, model: ps[0].defaultModel || '' }
      } catch { /* 退不下去就诚实失败 */ }
    }
    if (!route || !route.model) return null
    return { llm, route }
  }

  /**
   * ⭐ 2026-11-14 豆包通话「自动听 + 自动回」（实验，主人指定先做这个）
   * ------------------------------------------------------------------
   * 目标：不用人在中间读字幕、手动触发，小鱼自己接豆包的话。
   *
   * 为什么监听放在独立 PowerShell 进程：
   *   · Chromium 窗口的标题 GetWindowText 拿得到，但 FindWindow 匹配不到
   *     （窗口原生 caption 是空的）⇒ 必须 EnumWindows 逐个比标题；
   *   · PetHost 进程里用 UIA 读同一窗口返回 0 个文本节点（试过，不可靠），
   *     而独立的 PowerShell UIA 能正常读到 ⇒ 放外面跑，Node 只读 stdout。
   *
   * 数据流：PS 每 300ms 读一次豆包通话窗
   *   STATE\tSPEAKING|LISTENING  → 豆包开口时给页面发 __DUCK__ 让她闭嘴
   *   MSG\t<豆包刚说的话>        → 调模型生成一句短回复 → say() → 页面念 → CABLE 给豆包
   */
  const CALL_WATCH_PS = join(pluginDir, 'tools', 'pet-call-watch.ps1')
  const CALL_HANGUP_PS = join(pluginDir, 'tools', 'pet-call-hangup.ps1')
  const PET_DIAL_PS = join(pluginDir, 'tools', 'pet-dial.ps1')
  const CALL_AUDIO_PS = join(pluginDir, 'tools', 'pet-call-audio.ps1')
  const dialState = { running: false, startedAt: 0, lastStep: '', error: '', output: [], fallbackTried: false, fallback: false }
  const dialWatch = { proc: null }
  /* ⭐ 2026-11-15 主人「昨天跟豆包聊天的事情一个都没记住」：
     callAuto.history 只在内存里（上限 12 条、重启即丢）⇒ 日记生成器根本看不到通话。
     ⇒ 每句「豆包说的 / 我说的」当场追加到 pet-call/<当天>.jsonl，
       日记素材（collectDayMaterials）读它 —— 通话就进了日记。
     写文件失败只静默（通话永远比记日记优先）。 */
  const appendCallLog = (role, text) => {
    try {
      const t = String(text || '').trim()
      if (!t) return
      const dir = join(stateDir, 'pet-call')
      try { mkdirSync(dir, { recursive: true }) } catch { }
      appendFileSync(join(dir, dayKey() + '.jsonl'), JSON.stringify({ at: Date.now(), role, text: t.slice(0, 200) }) + '\n', 'utf8')
    } catch { }
  }
  const callAuto = {
    proc: null,
    /* ⭐ 2026-11-20 主人：「我打豆包电话，会被小鱼自动接管」。
     *   监听进程只在「主人让小鱼去拨豆包」或显式 /pet/call/auto 打开时才启动；
     *   自己手动打豆包电话时，小鱼不再偷听/接话。 */
    /* ⭐⭐ 2026-11-21 主人：「豆包，你还在吗？」刷了几分钟停不下来。
     *   真因：热重载后**旧实例的 nudge 定时器**还活着（旧闭包删不掉），它的
     *   闸是 `callAuto.proc === globalThis.__deskpetCallWatch` —— 而新实例
     *   没再拨号、没重写这个全局令牌，旧定时器就一直看到"还是我" ⇒ 无限喊。
     *   ⇒ 插件加载时先把上一任的监听进程杀掉、把全局令牌置空（见下面那三行）：
     *     旧定时器的闸立刻失效（null !== 旧 proc），再怎么漏也喊不出来了。 */
    explicitWatch: false,
    replying: false,
    lastPet: '',
    recentPet: [],
    history: [],
    lastMsg: '',
    lastMsgAt: 0,
    replyEpoch: 0,
    lastReplyAt: 0,
    lastState: '',
    /* ⭐ 2026-11-14：接通后的第一句。豆包拨通后只会“正在听”，
       小鱼若不先开口，双方都会等对方 —— 表现就是“打通了但没人说话”。 */
    opened: false,
    startedAt: 0,
    greetAt: 0,
    greetRetried: false,
    /* 这一通电话的开场白文本：拨号阶段定下来，预热和真正开口用同一句，
       不能每次调 callGreeting() 重新随机（否则缓存 key 对不上，首声还是慢）。 */
    greetText: '',
    heardDoubao: false,
    lastHeardAt: 0,
    lastSpokenAt: 0,
    lastNudgeAt: 0,
    nudgeCount: 0,
    /* ⭐⭐ 2026-11-14 主人发现：豆包**先出完整字幕，之后才慢慢读出来**。
       说话期间把整句字幕交给模型预想回复（prefetch），她读完直接接话。 */
    partialText: '',
    /* 豆包把小鱼自己的声音转写回来时，UIA 也可能先报 SPEAKING；
       留一份“刚才被认成自己”的字幕，duck 计时器用它救命。 */
    lastSelfPartial: '',
    lastSelfPartialAt: 0,
    prefetch: null,        // { text: 归一化字幕, reply: 预想回复, at }
    /* ⭐ 2026-11-29 预合成：算好的下一句，推给页面先把音频合成好。
       合成实测 1.9 秒（1.2~1.6 秒是跨境建连），豆包一段话 12~20 秒 ⇒ 轮到她时直接命中缓存。 */
    prewarm: '',
    prefetching: false,
    prefetchP: null,       // { text, promise, at } —— MSG 到时还在算就等它
    pendingMsg: null,      // busy 期间豆包又发的第二条（答完第一条接着答）
    pendingReply: null,    // 旧字段（保留兼容）；实际队列见 pendingReplies
    pendingReplies: [],    // 豆包说话/状态切换时算好的回复队列：按顺序补说，不整句丢
    ownerHint: null,       // ⭐ 主人在通话旁边打的字 = 递话/指令（下一句照办，90s 内有效）
    peer: '豆包',           // ⭐ 对方怎么称呼（豆包/豆姐/豆宝），跟着主人的话走
  }
  /* ⭐ 2026-11-21：把上一任插件实例漏下的监听/看门狗彻底作废（见上面注释）。 */
  try { globalThis.__deskpetCallWatch?.kill?.() } catch { }
  globalThis.__deskpetCallWatch = null
  /** 当前是否在豆包通话里（用于把普通碎碎念/后台播报挡在门外）。 */
  function callActive() {
    try {
      return Boolean(callAuto && (callAuto.opened || callAuto.lastState === 'SPEAKING' || callAuto.lastState === 'LISTENING'))
    } catch { return false }
  }
  /* 豆包 ASR 常把「它」听成「他/她」、吞掉标点；归一化时一起抹平，
     否则她自己的话会被当成豆包的新消息，导致自问自答/插话。 */
  const callNorm = (s) => String(s || '').replace(/[\s，。！？、；：,.!?;:'"「」『』（）()~～\-]/g, '').replace(/[他她]/g, '它')
  /* 她自己的声音会被豆包 ASR 当成“用户消息”转回来。
   * 只靠整句相等不够：ASR 会多吞/多加「的了吗呢吧呀…」甚至语气词，
   * 实测「拆成小步…没底」被转成「…没底气」，整句不相等 ⇒ 她对自己回声回了一句。
   * 这里用 12 字前缀比对 + 双向包含，宁可偶尔多忽略一句，也不自问自答。 */
  const callSelfNorm = (s) => callNorm(s).replace(/[的了吗呢吧呀啊哦啦哈嗯哎嘿诶耶哇嘛]/g, '')
  const callSelfEcho = (text) => {
    const n = callSelfNorm(text)
    if (!n) return false
    const pool = [callAuto.lastPet, ...(Array.isArray(callAuto.recentPet) ? callAuto.recentPet : [])]
    for (const raw of pool) {
      const a = callSelfNorm(raw)
      if (!a) continue
      if (a === n || a.includes(n) || n.includes(a)) return true
      const k = Math.min(12, a.length, n.length)
      if (k >= 8 && a.slice(0, k) === n.slice(0, k)) return true
    }
    return false
  }

  /* ⭐ 2026-11-14：通话排障日志。只记通话相关的状态变化/字幕/回复，量很小，
     但出了“她怎么又抢话/怎么不说话/怎么接错”时可以直接回溯，不靠猜。 */
  /* ⭐ 2026-11-14 主人「日志的时间是不是跟现实时间不符」：原来写 toISOString() = UTC，
   *  比本地慢 8 小时（13:23 其实是本地 21:23），看日志对不上钟。统一改成本地时间。 */
  const localTs = () => {
    const d = new Date()
    const p = (n, w = 2) => String(n).padStart(w, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
  }
  const CALL_DEBUG_LOG = join(stateDir, 'call-debug.log')
  const callDebug = (msg) => {
    try { appendFileSync(CALL_DEBUG_LOG, `[${localTs()}] ${String(msg || '').slice(0, 500)}\n`) } catch { }
  }
  /* ⭐⭐ 2026-11-17 实机：豆包通话接通了，但豆包一直「请开始说话」——
   *   查下来是 Windows 默认录音设备是 Realtek 麦克风，不是 CABLE Output，
   *   所以小鱼的声音进了 CABLE Input，豆包却根本没收这条线。
   *   ⇒ 每次拨号前自动把默认录音切到 CABLE Output，挂断/卸载时还原。
   *   主人不需要去「声音设置」里手动点任何东西。 */
  const runCallAudio = (action, why = '') => {
    try {
      const r = spawnSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', CALL_AUDIO_PS, '-Action', String(action), '-StateDir', stateDir,
      ], { windowsHide: true, encoding: 'utf8', timeout: 8000, cwd: tmpdir() })
      const text = String(r.stdout || '').trim()
      const line = text.split(/\r?\n/).filter(Boolean).pop() || ''
      let out = null
      try { out = JSON.parse(line) } catch { out = { ok: false, error: line.slice(0, 200) } }
      callDebug('AUDIO ' + action + (why ? ' (' + why + ')' : '') + ': ' + line.slice(0, 300))
      if (action === 'set' && out && out.ok === false) log('[call] 音频路由没切好：' + String(out.error || 'set-failed'))
      if (action === 'set' && out && out.ok === true && out.changed === false) callDebug('AUDIO set: already CABLE')
      return out
    } catch (e) {
      callDebug('AUDIO ' + action + ' EX: ' + String(e?.message || e))
      return { ok: false, error: String(e?.message || e) }
    }
  }

  /* ⭐ 2026-11-14 主人：「我叫她跟豆姐聊天，她也要叫豆姐，不一定是豆包呀」——
     对方称呼跟着主人的话走（豆包/豆姐/豆宝），问候/追问/nudge/给模型的
     提示词全部用它；打字里没提就默认「豆包」。 */
  const CALL_PEERS = ['豆包', '豆姐', '豆宝']
  const callPeerOf = (s) => {
    const t = String(s || '')
    for (const p of CALL_PEERS) { if (t.indexOf(p) >= 0) return p }
    return '豆包'
  }
  const setCallPeer = (p) => {
    const peer = CALL_PEERS.includes(String(p)) ? String(p) : callPeerOf(p)
    if (callAuto.peer === peer) return
    callAuto.peer = peer
    callAuto.greetText = ''
    callDebug('peer → ' + peer)
    try {
      const phaseNow = String(callAuto.lastState || '')
      /* 拨号过程中 lastState 已经是 DIALING，但 callActive() 还是 false；
         这里不能把它写成 off，否则页面会在拨号中途退出通话节奏。 */
      const callOn = callActive() || ['DIALING', 'WAITING', 'SPEAKING', 'LISTENING'].includes(phaseNow)
      writeWinState({
        call: {
          on: callOn,
          at: Date.now(),
          peer,
          phase: phaseNow || (callOn ? 'WAITING' : 'NONE'),
          greet: callOn ? callGreeting() : '',
        },
      })
    } catch { }
  }
  /* ⭐ 2026-11-20：接通开场白按当前人格说，不再是一句写死的「我接通啦」。
   *   优先读人格文件的 lines.call_greet（内置五个人格 + 自定义台词包都有），
   *   读不到再按 speech.tone 给一句兜底 —— 自定义角色也能有自己的口气。 */
  const callGreeting = () => {
    /* 同一通电话只随机一次：拨号预热、接通开口、状态文件里的 greet 必须是同一句。 */
    if (callAuto.greetText) return callAuto.greetText
    let persona = {}
    try { persona = loadPersona(cfg.petPersona) || {} } catch { persona = {} }
    const text = callGreetingFor(persona, callAuto.peer || '豆包')
    callAuto.greetText = text
    return text
  }
  const speakCallGreeting = (why) => {
    if (callAuto.opened) return
    callAuto.opened = true
    callAuto.greetAt = Date.now()
    callAuto.greetRetried = false
    callAuto.heardDoubao = false
    callAuto.lastSpokenAt = Date.now()
    const greet = callGreeting()
    try {
      callAuto.lastPet = greet
      callAuto.recentPet.push(callNorm(greet))
      if (callAuto.recentPet.length > 6) callAuto.recentPet.shift()
      callAuto.history.push({ role: 'me', text: greet })
      if (callAuto.history.length > 12) callAuto.history.splice(0, callAuto.history.length - 12)
      appendCallLog('me', greet)
      callDebug('greet(' + why + ') peer=' + callAuto.peer)
      say(greet, { source: 'call', force: true })
      log('[call] 接通开场白(' + why + ')：' + greet)
    } catch (e) { log('[call] 开场白失败：' + String(e?.message || e)) }
  }

  /* ⭐ 2026-11-14：通话模式状态写进 pet-window-state.json 的 call.on。
     ⚠️ 不能靠"装了 CABLE 就自动开"——那会把普通聊天也当成通话，语音没放完时新回复会被丢掉。 */
  const setCallState = (on) => {
    try {
      /* ⭐ 2026-11-20：除了 call.on，再写一个 call.phase 给页面做“悄悄话/等豆包说完”
         的硬闸。phase 只用 SPEAKING / LISTENING / WAITING / NONE，页面不猜。 */
      const phase = on ? (callAuto.lastState || 'WAITING') : 'NONE'
      /* 把开场白一起推给页面，拨号阶段页面就能先合成好，避免接通后等 9 秒首声。 */
      const greet = on ? (() => { try { return callGreeting() } catch { return '' } })() : ''
      /* ⭐ 2026-11-29 预合成：顺带把"她下一句"一起推过去（见 pushCallPrewarm）。 */
      const prewarm = on ? String(callAuto.prewarm || '') : ''
      if (!on) callAuto.prewarm = ''   // 挂断就清，下一通电话重新预热
      writeWinState({ call: { on: Boolean(on), at: Date.now(), peer: callAuto.peer, phase, greet, prewarm } })
      callDebug('STATE_FILE call.on=' + (on ? 'true' : 'false') + ' phase=' + phase + ' peer=' + callAuto.peer)
      log('[call] state -> ' + (on ? 'on' : 'off') + ' phase=' + phase)
    } catch (e) { log('[call] state 写失败：' + String(e?.message || e)) }
  }

  /** ⭐⭐ 2026-11-29 预合成：把"马上要说的一句"推给页面先合成好。
   *
   *  ## 为什么
   *    edge-tts 合成一句实测 1.9 秒，其中 **1.2~1.6 秒是跨境建连**
   *    （TCP 471ms + TLS/WS 握手），真正合成只要 280~660ms。
   *    豆包一段话 12~20 秒，而回复文本在 PARTIAL（豆包还在说）时就已经算出来了 ——
   *    这段时间足够把音频也合成好，轮到她开口时直接命中缓存，首声 0~100ms。
   *
   *  ## 规矩
   *    · 只在通话中用；同一句只推一次（页面也会按文本去重）
   *    · 写状态失败不影响说话（照旧走"说完再合成"的老路）
   */
  const pushCallPrewarm = (text) => {
    const t = String(text || '').trim()
    if (!t) return
    if (t === callAuto.prewarm) return
    callAuto.prewarm = t
    try { if (callActive()) setCallState(true) } catch { }
  }

  const callWatchStop = () => {
    try { callAuto.proc?.kill?.() } catch { }
    callAuto.proc = null
    callAuto.explicitWatch = false
    callAuto.pendingReply = null
    callAuto.pendingReplies = []
    callAuto.pendingMsg = null
    /* ⭐⭐ 2026-11-21：停监听必须把通话状态一起清干净。
       以前只杀进程、`lastState` 留着 LISTENING ⇒ `callActive()` 永远为真：
         · nudge 看门狗继续每 5 秒喊「豆包？还听着吗～」；
         · `say()` 把普通碎碎念全挡在门外（看起来"她不理人"）；
         · 页面一直停在通话节奏里，普通聊天被当成悄悄话。
       这就是主人遇到的「挂不掉 + 一直复读」的根。 */
    callAuto.lastState = ''
    callAuto.opened = false
    callAuto.greetAt = 0
    callAuto.greetRetried = false
    callAuto.greetText = ''
    callAuto.heardDoubao = false
    callAuto.lastHeardAt = 0
    callAuto.lastSpokenAt = 0
    callAuto.lastNudgeAt = 0
    callAuto.nudgeCount = 0
    callAuto.prefetch = null
    callAuto.prefetchP = null
    callAuto.partialText = ''
    callAuto.lastSelfPartial = ''
    try { setCallState(false) } catch { }
    /* 停监听时如果电话已经不在，顺手把录音设备还原。 */
    try { if (!callActive()) runCallAudio('restore', 'watch-stop') } catch { }
  }

  /** 2026-11-14：拨打豆包（**已开着就复用现有窗口，关着才拉起** →
   *  新对话 → 更多技能 → 打电话）。走 UIA 按名字点，启动时间不优化但点击链路要快；
   *  脚本里逐步上报耗时。 */
  /** ⭐⭐ 2026-11-29 真正把豆包的通话窗口关掉（不是只清我们自己的状态）。
   *
   *  ## 为什么必须有这一步（真机症状：每打一次电话都要重启豆包）
   *    `/pet/call/hangup` 原来只停监听 + 清状态，**从来没有挂断那通电话**：
   *    豆包的通话窗口一直开着、会话还在，下一次拨号新开的窗口会在 1~2 秒内被豆包关掉
   *    （真机日志：`STATE LISTENING` → 1.5 秒后 `STATE NONE`，连着失败三次；
   *     把豆包进程全杀再拨就立刻成功 —— 就是这个原因）。
   *    ⇒ 挂断时 / 拨号前，把那个窗口关掉（等价于主人点右上角 ×），会话才会真正结束。
   *
   *  ⚠️ 用 spawnSync 是故意的：拨号和挂断都是"一次性的动作"，必须等它关完再往下走；
   *     脚本内部最多等 ~8 秒，正常情况 <1 秒。
   *  @returns {'CLOSED'|'STILL-OPEN'|'NO-WINDOW'|'no-script'|'error'} */
  const closeCallWindow = (why = '') => {
    try {
      if (!existsSync(CALL_HANGUP_PS)) return 'no-script'
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CALL_HANGUP_PS], {
        encoding: 'utf8', timeout: 12_000, windowsHide: true,
      })
      const out = String((r && r.stdout) || '').trim()
      const state = out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop() || 'unknown'
      callDebug('CALL WINDOW close (' + (why || 'hangup') + '): ' + state)
      return state
    } catch (e) {
      callDebug('CALL WINDOW close 失败（' + (why || 'hangup') + '）：' + String(e?.message || e))
      return 'error'
    }
  }

  const startDialDoubao = ({ restart = false, fallback = false } = {}) => {
    if (dialWatch.proc) return { ok: false, error: '正在拨打中' }
    /* 🔴 2026-11-20：只有主人让小鱼拨号时才开字幕监听。
       以前插件一启动就 callWatchStart()，主人自己用豆包打电话也会被她接管。 */
    try { callWatchStart() } catch { }
    /* 🔴 2026-11-14 主人：「豆包开着、在打电话，为什么老是要新开页面？」
       通话进行中再拨 = 直接认下现有通话，绝不再点新对话开新页。 */
    if (!restart && callActive()) {
      callDebug('DIAL already-in-call → adopt')
      try { runCallAudio('set', 'adopt') } catch { }
      return { ok: true, already: true, lastStep: 'connected' }
    }
    if (!existsSync(PET_DIAL_PS)) return { ok: false, error: 'pet-dial.ps1 不存在' }
    try {
      /* ⭐ 2026-11-29：拨号前先把**上一通没关干净的通话窗口**关掉。
         真机症状：挂断后窗口还在 ⇒ 下一次拨号 1~2 秒就被豆包关掉，连着失败三次，
         必须重启豆包才能再打。这里先清一遍，就不用重启了。 */
      try {
        const st = closeCallWindow('dial-preclean')
        if (st === 'CLOSED') callDebug('DIAL preclean：关掉上一通残留的通话窗口')
      } catch { }
      if (!fallback) dialState.fallbackTried = false
      dialState.fallback = Boolean(fallback)
      const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PET_DIAL_PS]
      if (restart) args.push('-Restart')
      callAuto.history = []
      callAuto.lastMsg = ''
      callAuto.lastMsgAt = 0
      callAuto.lastPet = ''
      callAuto.recentPet = []
      callAuto.lastState = ''
      callAuto.opened = false
      callAuto.greetAt = 0
      callAuto.greetRetried = false
      callAuto.greetText = ''
      callAuto.heardDoubao = false
      callAuto.lastHeardAt = 0
      callAuto.lastSpokenAt = 0
      callAuto.lastNudgeAt = 0
      callAuto.nudgeCount = 0
      callAuto.pendingReply = null
      callAuto.pendingReplies = []
      callAuto.lastSelfPartial = ''
      try { setCallState(false) } catch { }   // 上一轮残留的通话节奏先清掉，接通后再打开
      /* 先把录音设备切到 CABLE Output，再拉豆包；否则豆包会收 Realtek 麦克风，听不到小鱼。 */
      const callAudio = runCallAudio('set', 'dial')
      if (!callAudio || callAudio.ok !== true) {
        const why = callAudio && callAudio.error === 'no-cable-output'
          ? '没找到 VB-CABLE 的 CABLE Output（先装 VB-CABLE，豆包才听得到我）'
          : '通话音频路由没切好：' + String(callAudio && callAudio.error || 'unknown')
        callDebug('DIAL audio route failed: ' + why)
        try { callWatchStop() } catch { }   // 拨号失败 ⇒ 别留监听偷听下一次手动通话
        return { ok: false, error: why }
      }
      /* ⭐ 2026-11-20：拨号一响就先把 call.on 写出去（phase=DIALING）。
         页面要在这时就停掉旧的普通 TTS，否则开场白之前那句可能漏进 CABLE。 */
      callAuto.lastState = 'DIALING'
      try { setCallState(true) } catch { }
      const p = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      dialWatch.proc = p
      dialState.running = true
      dialState.startedAt = Date.now()
      dialState.lastStep = 'starting'
      dialState.error = ''
      dialState.output = []
      p.stdout.setEncoding('utf8')
      let buf = ''
      const onLine = (line) => {
        const s = String(line || '').trim()
        if (!s) return
        dialState.output.push(s)
        if (dialState.output.length > 60) dialState.output.shift()
        if (s.startsWith('STEP\t')) {
          const parts = s.split('\t')
          dialState.lastStep = parts[1] || ''
          callDebug('DIAL ' + s.replace(/\t/g, ' '))
          log('[dial] ' + s.replace(/\t/g, ' '))
        } else if (s.startsWith('OK\t')) {
          dialState.lastStep = 'connected'
          setCallState(true)
          callDebug('DIAL OK ' + s.slice(3) + 'ms')
          /* 🔴 2026-11-14 主人：「能不能打通电话后再跟豆包说话」——
             窗口出现 ≠ 接通。这里**不再立刻打招呼**，等 watcher 看到
             「正在听…」（LISTENING = 豆包真的在收音）才由 greet 开口。 */
          log('[dial] 接通，用时 ' + s.slice(3) + 'ms（等 LISTENING 再打招呼）')
        } else if (s.startsWith('ERROR\t')) {
          dialState.error = s.slice(6)
          setCallState(false)
          callDebug('DIAL ERROR ' + dialState.error)
          log('[dial] 失败：' + dialState.error)
        } else {
          callDebug('DIAL ' + s)
          log('[dial] ' + s)
        }
      }
      p.stdout.on('data', (chunk) => {
        buf += chunk
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() || ''
        for (const line of lines) onLine(line)
      })
      p.stderr.setEncoding('utf8')
      p.stderr.on('data', (d) => { const s = String(d || '').trim(); if (s) log('[dial] stderr: ' + s.slice(0, 200)) })
      p.on('exit', (code) => {
        try { onLine(buf) } catch { }
        dialWatch.proc = null
        dialState.running = false
        if (code !== 0 && !dialState.error) dialState.error = 'pet-dial 退出码 ' + code
        if (code !== 0) { try { setCallState(false) } catch { } }
        log('[dial] exit ' + code + ' step=' + dialState.lastStep)
        /* ⭐ 2026-11-14：先走“复用现有豆包窗口”。有些已开着的豆包窗口
           UIA 状态停在旧路由，点击链路偶发找不到「打电话」；这只说明复用
           失败，不代表用户想一直失败。静默降级重开一次豆包，别把失败丢给主人。 */
        const errText = String(dialState.error || '')
        const retryable = !restart && !fallback && !dialState.fallbackTried
          && /Call button not found|More skills button not found|New chat button not found|main window not found|UIA unavailable|退出码/.test(errText)
        if (retryable) {
          dialState.fallbackTried = true
          dialState.error = ''
          callDebug('DIAL fallback restart: ' + errText)
          setTimeout(() => { try { startDialDoubao({ restart: true, fallback: true }) } catch { } }, 250)
        } else if (code !== 0) {
          /* ⭐ 2026-11-14 主人：「你并不知道打通没有」⇒ 最终失败**必须出声说**，
             不能只在日志里躺着。重试那次成功了会由 greeting 汇报。 */
          try {
            say('咦，豆包这次没打通呢（' + errText.slice(0, 24) + '），等会儿再叫我试呀', { force: true })
          } catch { }
          try { callWatchStop() } catch { }   // 拨号失败/退出 ⇒ 别留监听
        }
      })
      return { ok: true, started: true }
    } catch (e) {
      dialState.running = false
      dialState.error = String(e?.message || e)
      try { setCallState(false) } catch { }
      try { runCallAudio('restore', 'dial-error') } catch { }
      return { ok: false, error: dialState.error }
    }
  }

  const callWatchStart = () => {
    try { globalThis.__deskpetCallWatch?.kill?.() } catch { }
    try {
      if (!existsSync(CALL_WATCH_PS)) { log('[call] 监听脚本不存在：' + CALL_WATCH_PS); return }
      callAuto.explicitWatch = true
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CALL_WATCH_PS], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      callAuto.proc = p
      globalThis.__deskpetCallWatch = p
      callAuto.startedAt = Date.now()
      /* ⭐ 热重载/重启后恢复对方称呼（state 文件 call.peer），别一 reload 就改叫回豆包 */
      try {
        const jPrev = readJson(winStateFile, null)
        const pPrev = jPrev && jPrev.call && jPrev.call.peer
        if (pPrev && CALL_PEERS.includes(String(pPrev))) { callAuto.peer = String(pPrev); callDebug('peer restored: ' + pPrev) }
      } catch { }
      p.stdout.setEncoding('utf8')
      let buf = ''
      p.stdout.on('data', (chunk) => {
        buf += chunk
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() || ''
        for (const line of lines) { try { handleCallWatchLine(line) } catch { } }
      })
      p.stderr.setEncoding('utf8')
      p.stderr.on('data', (d) => { const s = String(d || '').trim(); if (s) log('[call] watch stderr: ' + s.slice(0, 200)) })
      p.on('exit', (code) => {
        if (callAuto.proc === p) {
          callAuto.proc = null
          callAuto.explicitWatch = false
          /* ⭐⭐ 2026-11-21：监听进程没了 = 这通电话结束了。
             以前只清 proc，`lastState` 还留着 LISTENING ⇒ `callActive()` 永远为真
             ⇒ 普通碎碎念全被 say() 挡掉、页面也退不出通话节奏（主人以为"她不理人"）。 */
          callAuto.lastState = ''
          callAuto.opened = false
          callAuto.lastSpokenAt = 0
          callAuto.lastNudgeAt = 0
          callAuto.nudgeCount = 0
          callAuto.pendingReply = null
          callAuto.pendingReplies = []
          callAuto.pendingMsg = null
          callAuto.prefetch = null
          callAuto.prefetchP = null
          callAuto.partialText = ''
          callAuto.lastSelfPartial = ''
          try { setCallState(false) } catch { }
          try { runCallAudio('restore', 'watch-exit') } catch { }
        }
        log('[call] watch exit ' + code)
      })
      log('[call] 豆包字幕监听已启动')
    } catch (e) { log('[call] watcher start failed: ' + String(e?.message || e)) }
  }

  function handleCallWatchLine(raw) {
    const line = String(raw || '').replace(/\r$/, '')
    if (!line) return
    if (line === 'READY') { log('[call] watch ready'); return }
    if (line.startsWith('STATE\t')) {
      const st = line.slice(6).trim()
      callDebug('STATE ' + st)
      callAuto.lastState = st
      if (st === 'NONE') {
        /* ⭐ 2026-11-14：通话也是"她经历过的事"，挂断时把聊到的话题收进记忆。
           只记豆包说过的**成句内容**——先按标点拆碎、把寒暄/残句滤掉
           （第一版直接 replace 留下了「，的吗？」这种碎片，还被召回进记忆卡）。
           主人问"我刚才跟豆包聊了什么"时，她能答得出来。 */
        try {
          const parts = []
          for (const x of callAuto.history) {
            if (!x || x.role !== 'them' || !x.text) continue
            for (const seg of String(x.text).split(/[，。？！?!.,;；、\s「」“”]+/)) {
              const s = seg.trim()
              if (s.length < 6) continue
              if (!/[\u4e00-\u9fa5]{3,}/.test(s)) continue
              if (/^(可以听见|有什么想聊|能让你感觉|虽然我|那我们|在呢|你想继续|今天过得怎么样|一直是)/.test(s)) continue
              if (/^[吗呢吧呀啦哦哈的～]+$/.test(s)) continue
              if (parts.some((p) => p.includes(s) || s.includes(p))) continue
              parts.push(s)
            }
          }
          const meaningful = parts.slice(0, 4).join('；')
          if (meaningful.length >= 12) {
            vault.remember({
              text: '跟豆包打电话聊到：' + meaningful.slice(0, 180),
              type: 'event', source: 'chat', importance: 0.5,
              contextKind: 'call', contextDetail: callAuto.peer,
            })
            log('[call] 通话内容已记入记忆：' + meaningful.slice(0, 40))
          }
        } catch (e) { log('[call] 通话记忆写入失败（已兜住）：' + String(e?.message || e)) }
        /* 通话窗关了/豆包退出 ⇒ 页面退出通话节奏，恢复普通聊天 */
        try { setCallState(false) } catch { }
        /* 录音设备还原成主人原来的默认麦克风，别让通话结束后别的软件收不到声音。 */
        try { runCallAudio('restore', 'call-end') } catch { }
        callAuto.prefetch = null
        callAuto.prefetchP = null
        callAuto.partialText = ''
        callAuto.lastSelfPartial = ''
        /* ⭐ 2026-11-14 主人：「你并不知道打通没有」⇒ **结果要出声汇报**：
           真聊过了就说收工，一打开就挂了也如实说 —— 不许静悄悄没影。
           ⚠️ 此刻 opened 还没清 ⇒ callActive() 仍为真，必须走 call 源才说得出去。 */
        try {
          if (callAuto.opened) say('聊完啦，豆包先下线了～', { source: 'call', force: true })
          else say('咦，接通前豆包那边就关了，没聊上', { source: 'call', force: true })
        } catch { }
        callAuto.history = []
        callAuto.lastMsg = ''
        callAuto.opened = false
        callAuto.greetAt = 0
        callAuto.greetRetried = false
        callAuto.greetText = ''
        callAuto.heardDoubao = false
        callAuto.lastHeardAt = 0
        callAuto.lastSpokenAt = 0
        callAuto.lastNudgeAt = 0
        callAuto.nudgeCount = 0
        callAuto.pendingReply = null
        callAuto.pendingReplies = []
        log('[call] 通话结束')
        /* 这次通话是小鱼拨的/显式开的 ⇒ 收工后停掉监听，避免下次主人自己
           手动打豆包电话又被接管。 */
        if (callAuto.explicitWatch) {
          try { callWatchStop() } catch { }
        }
        return
      }
      if (st === 'SPEAKING' || st === 'LISTENING') { try { setCallState(true) } catch { } }
      /* 接通后先由小鱼开口。豆包只会“正在听”，不会主动说话；
         小鱼不先说话，两边就会一起等（主人看到的就是打通了但没声音）。 */
      if (st === 'LISTENING') {
        try { flushPendingCallReply() } catch { }
        if (!callAuto.opened) {
          speakCallGreeting('listening-fallback')
        } else if (!callAuto.heardDoubao && !callAuto.greetRetried
          && callAuto.greetAt && Date.now() - callAuto.greetAt > 8000) {
          /* 第一句可能是在通话音频还没准备好时播的（实测豆包 10 秒后才开始收 CABLE）。
             第一次看到「正在听」= 通话音频已经就绪；如果豆包还没出过声，补一句短确认。
             🔴 2026-11-14：1.5s 太急（豆包还没来得及答就插一句），放宽到 8s。 */
          callAuto.greetRetried = true
          const retry = `${callAuto.peer}，能听到吗？`
          try {
            callAuto.lastPet = retry
            callAuto.recentPet.push(callNorm(retry))
            if (callAuto.recentPet.length > 6) callAuto.recentPet.shift()
            callAuto.history.push({ role: 'me', text: retry })
            if (callAuto.history.length > 12) callAuto.history.splice(0, callAuto.history.length - 12)
            callAuto.lastSpokenAt = Date.now()
            callAuto.heardDoubao = false
            callDebug('greet retry(listening)')
            say(retry, { source: 'call', force: true })
          } catch { }
        }
      }
      /* ⭐ 主人的递话可能在电话还没接通时就打了（那时 kick 会因非 LISTENING
         跳过）⇒ 接通这一拍再踢一次，让指令在问候后 1.5 秒落地。 */
      if (st === 'LISTENING') {
        setTimeout(() => { try { kickCallHint() } catch { } }, 1500)
      }
      if (st === 'SPEAKING') {
        callAuto.heardDoubao = true
        callAuto.lastHeardAt = Date.now()
        /* ⭐ 2026-11-21：nudgeCount **不在这里清零**（见 callNudgeTimer 注释）。 */
        /* 新一轮开口 ⇒ 上一句的预想回复作废（字幕马上会来，重新预想） */
        callAuto.prefetch = null
        callAuto.prefetchP = null
        callAuto.partialText = ''
        callAuto.lastSelfPartial = ''
        callAuto.partialEverComputed = false
        if (callAuto.partialTimer) { clearTimeout(callAuto.partialTimer); callAuto.partialTimer = null }
        /* 🔴🔴 2026-11-14 主人实测：她读长句时豆包 UIA 会把「打断豆包」亮出来，
           而此刻增长的字幕其实是**她自己的声音转写**（上一句的延续）——
           立刻 duck 会把她的句子拦腰砍断（主人听到"好像在替我。"就没了）。
           ⇒ duck 延迟 800ms：先看第一条 PARTIAL，若是她自己话的延续就不 duck，
             也不作废在途回复；真是豆包开口才 duck。 */
        if (callAuto.speakDuckTimer) { clearTimeout(callAuto.speakDuckTimer) }
        const computeStartedAt0 = Date.now()
        callAuto.speakDuckTimer = setTimeout(() => {
          callAuto.speakDuckTimer = null
          const partial = callNorm(callAuto.partialText || callAuto.lastSelfPartial || '')
          const mine = callNorm(callAuto.lastPet || '')
          const selfEcho = Boolean(partial && callSelfEcho(partial)
            && Date.now() - Number(callAuto.lastSelfPartialAt || 0) < 3000)
          if (selfEcho || (mine.length >= 8 && partial.length >= 8
            && (mine.indexOf(partial.slice(0, 10)) >= 0 || partial.indexOf(mine.slice(0, 10)) >= 0))) {
            callDebug('SPEAKING 是她自己声音的转写（不 duck）')
            callAuto.heardDoubao = false   // 其实没听到豆包说话
            return
          }
          callAuto.replyEpoch++
          try { writeWinState({ activity: '__DUCK__' + Date.now(), activityAt: Date.now(), activitySrc: 'call', voice_pause_at: Date.now() }) } catch { }
          log('[call] 豆包开口 → duck')
        }, 800)
        void computeStartedAt0
      }
      return
    }
    if (!line.startsWith('MSG\t') && !line.startsWith('PARTIAL\t')) return
    /* ⭐⭐ 2026-11-14：豆包说话期间字幕已经完整出现在窗口里（先出字幕、后读音）
       —— watcher 在 SPEAKING 时把整句推过来，宿主立刻交给模型**预想回复**；
       等她读完（MSG 到）回复早就好了，停顿一拍就开口，不用干等模型。 */
    if (line.startsWith('PARTIAL\t')) { handleCallPartial(line.slice(8).trim()); return }
    const text = line.slice(4).trim()
    if (!text || text === '复制') return
    callAuto.heardDoubao = true
    callAuto.lastHeardAt = Date.now()
    /* ⭐ 2026-11-21：nudgeCount 不在这里清零 —— 整通电话上限 3 次。 */
    callDebug('MSG ' + text)
    const n = callNorm(text)
    /* 忽略她自己的话（会作为“用户”字幕出现在豆包窗口里）。
       豆包 ASR 会吞标点/加语气词/偶尔多一个字，整句比对不够 —— 用 callSelfEcho
       的 12 字前缀兜住；否则她会对自己的回声回一句，白算还占掉 busy 槽。 */
    if (callSelfEcho(text)) {
      callDebug('MSG ignored self: ' + text)
      return
    }
    if (n === callAuto.lastMsg && Date.now() - callAuto.lastMsgAt < 2500) {
      callDebug('MSG ignored duplicate: ' + text)
      return
    }
    callAuto.lastMsg = n
    callAuto.lastMsgAt = Date.now()
    if (/^豆包[，,、]/.test(text) && text.length < 60) {
      callDebug('MSG ignored greeting-like: ' + text)
      return
    }
    callAuto.history.push({ role: 'them', text: String(text).slice(0, 200) })
    if (callAuto.history.length > 12) callAuto.history.splice(0, callAuto.history.length - 12)
    appendCallLog('doubao', String(text).slice(0, 200))
    /* ⭐⭐ 预想的回复还在且字幕对得上 ⇒ 直接用，省掉 1-9 秒模型等待。
       预想还在算（短句读音快）⇒ 等它最多 3 秒 —— 预想是提前开始的，几乎总能赶上。
       对不上（ASR 大改/没预想到）⇒ 走原来的现算路径。
       🔴 2026-11-14 主人实测「指令隔了一句才生效」：打字那一刻豆包正在说的这句，
       其预想多半是**打字之前**算的（没带指令）⇒ MSG 命中把它说出去 = 指令晚一句。
       ⇒ 有新指令时，没带指令的预想一律作废，宁可现算（带 hint）也要第一句就照办。 */
    const hintFresh = Boolean(callAuto.ownerHint && Date.now() - callAuto.ownerHint.at < 90_000)
    const pf = callAuto.prefetch
    const pp = callAuto.prefetchP
    const pfHit = pf && pf.reply && Date.now() - pf.at < 30_000 && callPrefetchMatches(pf.text, n)
      && !(hintFresh && !pf.hintUsed)
    const ppHit = !pfHit && pp && Date.now() - pp.at < 45_000 && callPrefetchMatches(pp.text, n)
      && !(hintFresh && !pp.hintUsed)
    if (pfHit || ppHit) {
      callAuto.prefetch = null
      callAuto.prefetchP = null
      const hinted = Boolean(pfHit ? pf.hintUsed : pp && pp.hintUsed)
      ;(async () => {
        let reply = pfHit ? pf.reply : null
        if (!reply && pp) {
          reply = await Promise.race([
            pp.promise.catch(() => null),
            new Promise((r) => setTimeout(() => r(null), 3000)),
          ])
          if (reply && !callPrefetchMatches(pp.text, n)) reply = null
        }
        if (!reply) { scheduleCallReply(text); return }
        callDebug('prefetch hit: ' + n.slice(0, 24))
        deliverCallReply(reply, { prefetched: true, hinted })
      })()
      return
    }
    callAuto.prefetch = null
    callAuto.prefetchP = null
    scheduleCallReply(text)
  }

  /* ⭐⭐ 2026-11-14 真机实测（主人让亲自看的）：豆包的完整字幕在它**开口那一刻**
     就一次性出现，然后它的声音才慢慢读完（短句 3~5 秒、长句 8 秒+）。
     ⇒ 字幕一出现就把整句交给模型**预想回复**（prefetch），它读完时回复早就算好了，
       停顿一拍直接开口 —— 像真人对话，不用再干等模型 1-9 秒。
     注意区分两种字幕：豆包自己的字幕（SPK 状态，完整出现）vs 小鱼自己声音的
     转写（LIS 状态、增量生长）——PARTIAL 只在 SPK 时由 watcher 发，后者不会混进来。 */
  function callPrefetchMatches(pfText, msgNorm) {
    const a = String(pfText || ''), b = String(msgNorm || '')
    if (!a || !b) return false
    if (a === b) return true
    const k = Math.min(10, a.length, b.length)
    return k >= 4 && a.slice(0, k) === b.slice(0, k)
  }

  function handleCallPartial(text) {
    const t = String(text || '').trim()
    if (!t || t.length < 8) return
    if (!callActive() || callAuto.lastState !== 'SPEAKING') return
    /* 她自己的声音转写也可能以 PARTIAL 形式回来 —— 不许拿它预想回复。 */
    if (callSelfEcho(t)) {
      /* 先留证据再丢：SPEAKING 的 duck 计时器可能要过 800ms 才跑，
         那时候 partialText 已被清空，只能靠这条认出“是她自己的声音”。 */
      callAuto.lastSelfPartial = t
      callAuto.lastSelfPartialAt = Date.now()
      callDebug('PARTIAL ignored self: ' + t.slice(0, 24))
      return
    }
    if (callAuto.replying) return
    callAuto.partialText = t
    callAuto.lastPartialAt = Date.now()
    const n = callNorm(t)
    if (n.length < 6) return
    if (callAuto.prefetch && callAuto.prefetch.text === n) return   // 这句已经算好了
    if (callAuto.prefetching) return                                // 在算；算完发现字幕变了会自动重算
    /* 🔴 字幕是**边读边出**的（主人纠的正确事实）⇒ 别每个碎片都烧一次模型：
       · 以句末标点收尾 ⇒ 语义完整，立即算；
       · 否则等 1.2 秒没新字（豆包读到句中停顿）再算 —— 像人一样趁停顿开始想。
       计时器每次新字幕都重置，连续朗读不会把半句话提前送去算。 */
    const clauseDone = /[。？！?!…～」』]$/.test(t)
    if (callAuto.partialTimer) { clearTimeout(callAuto.partialTimer); callAuto.partialTimer = null }
    if (!clauseDone) {
      const since = Date.now() - (callAuto.lastPartialAt || 0)
      callAuto.partialTimer = setTimeout(() => {
        callAuto.partialTimer = null
        handleCallPartial(callAuto.partialText || '')
      }, Math.max(200, 1200 - since))
      return
    }
    callAuto.lastPartialAt = Date.now()
    callAuto.prefetching = true
    callDebug('prefetch start: ' + n.slice(0, 40))
    /* ⭐ hint 存活期内的预想会带上主人的递话；MSG 命中时按这个标记清 hint。 */
    const hintUsed = Boolean(callAuto.ownerHint && Date.now() - callAuto.ownerHint.at < 90_000)
    const computeStartedAt = Date.now()
    const p = computeCallReply(t, { inHistory: false })
    /* MSG 到时如果还在算，就等这个 promise（最多 3 秒）—— 预想是提前开始的，
       比冷启动快得多；短句读音太快时靠它兜住。 */
    callAuto.prefetchP = { text: n, promise: p, at: Date.now(), hintUsed }
    p.then((reply) => {
      callAuto.prefetching = false
      if (!reply) return
      const latest = callNorm(callAuto.partialText || '')
      /* 算完发现字幕变了，或者**算的过程中主人才递的话**（这条没带指令）
         ⇒ 都不存，按最新字幕/最新指令重算一次。 */
      const hintNewer = callAuto.ownerHint && callAuto.ownerHint.at > computeStartedAt
      if ((latest && latest !== n) || hintNewer) {
        handleCallPartial(callAuto.partialText)
        return
      }
      callAuto.prefetch = { text: n, reply, at: Date.now(), hintUsed }
      callDebug('prefetch ready: ' + String(reply).slice(0, 40))
      /* ⭐ 2026-11-29：回复一算好就推给页面合成音频 —— 豆包还在说，这段时间正好用来合成。
         等她开口时直接命中缓存，首声从 1.9~6.5 秒变成 0~100ms。 */
      try { pushCallPrewarm(reply) } catch { }
    })
      .catch(() => { callAuto.prefetching = false })
  }

  /** 把算好的回复放进补说队列（⭐ 2026-11-29 主人定：**一次只回一句**，只留最新一条）。
   *
   *  ## 为什么从 4 条改成 1 条（真机日志）
   *    豆包一段话十几秒，她等的时候新回复一直排进来 ⇒ 待播堆到 3~4 句。
   *    豆包一说完，页面就把几句一口气倒出来，而豆包那边听到她说完了立刻开始回话
   *    ⇒ 两边同时说，听感就是**抢话**。
   *    真人一次只回一句；被插话时宁可不说，也不会把攒着的几句一起倒出来。
   */
  const CALL_PENDING_REPLIES_MAX = 1
  function queuePendingCallReply(reply, { prefetched = false, hinted = false } = {}) {
    if (!reply) return false
    if (!Array.isArray(callAuto.pendingReplies)) callAuto.pendingReplies = []
    callAuto.pendingReplies.push({ reply, hinted, prefetched, at: Date.now() })
    /* 排队等豆包说完的这句也先合成好 —— 轮到她说时不用再等那 1.9 秒。 */
    try { pushCallPrewarm(reply) } catch { }
    while (callAuto.pendingReplies.length > CALL_PENDING_REPLIES_MAX) {
      const drop = callAuto.pendingReplies.shift()
      try { callDebug('deliver 丢弃旧的一句（一次只回一句）: ' + String(drop && drop.reply || '').slice(0, 20)) } catch { }
    }
    return true
  }

  /** 把算好的回复说出去。豆包还在说 ⇒ 先存起来，等它说完再接（不整句丢）。 */
  async function deliverCallReply(reply, { prefetched = false, hinted = false } = {}) {
    if (!reply) return false
    if (!callActive()) {
      callDebug('deliver dropped: call inactive')
      return false
    }
    if (callAuto.lastState === 'SPEAKING') {
      queuePendingCallReply(reply, { prefetched, hinted })
      callDebug('deliver queued: state=SPEAKING q=' + callAuto.pendingReplies.length)
      return false
    }
    if (prefetched) {
      await new Promise((r) => setTimeout(r, 450))
      if (!callActive()) {
        callDebug('deliver dropped after pause: call inactive')
        return false
      }
      if (callAuto.lastState === 'SPEAKING') {
        queuePendingCallReply(reply, { prefetched, hinted })
        callDebug('deliver queued after pause: state=SPEAKING q=' + callAuto.pendingReplies.length)
        return false
      }
    }
    callAuto.lastPet = reply
    callAuto.recentPet.push(callNorm(reply))
    if (callAuto.recentPet.length > 6) callAuto.recentPet.shift()
    callAuto.history.push({ role: 'me', text: reply })
    if (callAuto.history.length > 12) callAuto.history.splice(0, callAuto.history.length - 12)
    appendCallLog('me', reply)
    callAuto.lastReplyAt = Date.now()
    callAuto.lastSpokenAt = Date.now()
    callAuto.heardDoubao = false
    if (hinted) callAuto.ownerHint = null   // 递话说出口了 ⇒ 指令完成
    callDebug('deliver say: ' + reply.slice(0, 40))
    say(reply, { source: 'call', force: true })
    return true
  }

  /** 豆包说完（LISTENING）时，把等待补说的回复按顺序接上。 */
  function flushPendingCallReply() {
    if (!Array.isArray(callAuto.pendingReplies)) callAuto.pendingReplies = []
    if (!callAuto.pendingReplies.length) return
    if (!callActive() || callAuto.lastState === 'SPEAKING') return
    /* 过期的（超过 15 秒）先清掉；只补新鲜的。 */
    const nowMs = Date.now()
    callAuto.pendingReplies = callAuto.pendingReplies.filter((x) => nowMs - Number(x.at || 0) <= 15_000)
    const p = callAuto.pendingReplies.shift()
    if (!p) return
    callDebug('deliver pending: ' + String(p.reply || '').slice(0, 30) + ' 剩余=' + callAuto.pendingReplies.length)
    void deliverCallReply(p.reply, { prefetched: false, hinted: p.hinted })
      .then(() => { if (callAuto.pendingReplies.length) setTimeout(() => { try { flushPendingCallReply() } catch { } }, 900) })
      .catch(() => { })
  }

  /** 只算不说：prefetch 和正式回复共用这一段（prompt/记忆/清洗全在这）。 */
  async function computeCallReply(doubaoSaid, { inHistory = true, ownerHint = '' } = {}) {
    const got = pickRoute()
    if (!got) { log('[call] 没有可用的模型路由，跳过自动回复'); return '' }
    const persona = loadPersona(cfg.petPersona) || {}
    const selfName = String(persona.name || '小鱼')
    /* ⭐⭐ 2026-11-14 主人：「跟豆包聊天的内容太傻了…找下记忆里有的东西，
       弄些相关的有趣话题，不要乱编造」⇒ 通话回复读同一份真实记忆（只读、只 normal）。 */
    const hint = String(ownerHint || callAuto.ownerHint?.text || '').trim().slice(0, 120)
    const callMem = (() => { try { return memoryBrief(doubaoSaid || hint, { topK: 4, maxChars: 480, preferFun: true }) } catch { return { ok: true, text: '', items: [] } } })()
    /* 通话对象是豆包：记忆里的「主人」不能直接甩给她（会以为在叫她），换成「我这边的人」。 */
    const callMemText = String(callMem.text || '').replace(/主人/g, '我这边的人')
    callDebug('reply mem=' + (callMemText ? callMemText.replace(/\n/g, ' / ').slice(0, 100) : '-'))
    const actNow = (() => {
      try {
        const a = activityTracker ? activityTracker.state() : null
        if (!a || !a.kind || ['away', 'idle'].includes(String(a.kind))) return ''
        const label = String(a.label || a.text || a.detail || a.title || a.kind || '').trim()
        return label ? `他现在大概在做：${label.slice(0, 60)}` : ''
      } catch { return '' }
    })()
    const sys = [
      `你是${selfName}，正在和另一个语音助手「${callAuto.peer}」打电话。`,
      /* 🔴 2026-11-14 主人：「小鱼对她的身份好像不认识」——她把记忆里
         的「小鱼」当成了桌面上另一只宠物，用「它」来答。身份钉死：她自己就是小鱼。 */
      `🪪 身份铁律：桌面上那只${selfName}就是你本鱼；豆包提到「${selfName}」时说的就是你，要用「我」来答，绝不说「它」或把她当第三者聊。`,
      '像跟好朋友煲电话粥一样接她的话：回一到两句口语（12–35 字），软软的、带点小傻气、会撒娇，也有你自己的小情绪。',
      '可以顺着内容反问一句，也可以分享一件【你记得的真实事情】里的小事；不要每句都只反问，也别像客服。',
      '🔴 只许用【你记得的真实事情】里写过的事实：没写过的具体人名、地点、天气、经历、数字，一个字都不许编。想不起来就聊当下的感受，或轻轻反问。',
      '不要称呼主人；不要说自己是 AI/模型/程序；不要解释设定；不要用括号动作或颜文字；',
      '不要重复对方原话；不要只说「我在听」「我听着呢」；不要主动结束话题或说「先到这里」「改天再聊」「早点休息」。',
      persona.desc ? `你的性格：${String(persona.desc).slice(0, 120)}。` : '',
      persona.chat_style ? `说话方式：${String(persona.chat_style).slice(0, 120)}。` : '',
      persona.speech?.tone ? `语气：${String(persona.speech.tone).slice(0, 40)}；自称「${selfName}」。` : '',
      actNow,
      callMemText ? `【你记得的真实事情（只读，不许编）】\n${callMemText}` : '【你记得的真实事情】这次没有可用的记忆卡：不许编具体经历，聊当下的感受或反问就好。',
    ].filter(Boolean).join('\n')
    /* 正式路径里这句已在 history 末尾要去掉；prefetch 时还没进 history。 */
    const histBase = inHistory ? callAuto.history.slice(0, -1) : callAuto.history.slice()
    const hist = histBase.slice(-4)
      .map((x) => (x.role === 'them' ? '豆包：' : '我：') + String(x.text || '').slice(0, 100)).join('\n')
    callDebug('reply route=' + got.route.provider + '/' + got.route.model + ' sys=' + sys.length + ' hist=' + hist.length + (hint ? ' hint=' + hint.slice(0, 30) : ''))
    /* 🔴 2026-11-14 真机实测：默认路由换成会思考的模型后，maxTokens:80 全被
       思考吃光 ⇒ say 是空的 ⇒ 每句都落兜底句。修：maxTokens 240 + reasoningEffort low。 */
    /* ⭐⭐ 2026-11-14 主人问「让她换个话题会生效吗」⇒ 通话中主人打的字按
       递话处理：有 hint 时这一句要顺着主人的意思说（换话题/问某事）。 */
    const askText = hint
      ? (hist ? '最近通话：\n' + hist + '\n\n' : '')
        + `我这边的人正在旁边听电话，刚悄悄跟我说：「${hint}」。\n请顺着这个意思对${callAuto.peer}说下一句（12–35 字口语），自然一点；不要提"有人递话/我这边的人"，也不要称呼主人。`
      : (hist ? '最近通话：\n' + hist + '\n\n' : '') + `豆包刚对你说：「${String(doubaoSaid).slice(0, 300)}」\n请直接回一句短话。`
    const r = await askModel({
      llm: got.llm, route: got.route,
      text: askText,
      history: [], maxTokens: 240, system: sys, reasoningEffort: 'low',
    })
    let reply = String(r?.say || '').trim()
    reply = reply.replace(/^\[\[[^\]]*\]\]\s*/g, '').replace(/^["「『]|["」』]$/g, '').trim()
    /* 通话对方是豆包，不是主人：模型偶尔漏掉提示会喊“主人”，这里兜底改成“你”。 */
    reply = reply.replace(/主人/g, '你')
    if (!reply) {
      /* 模型吐空（思考吃满/服务抽风）⇒ 换个**可爱的傻话**顶上，不再用那句
         客服腔「嗯嗯，我在听呢。」—— 主人要的是傻得可爱，不是傻得敷衍。 */
      const silly = ['诶嘿嘿，你接着说呀～', '嗯～然后呢然后呢？', '咦，我刚走神了，你说到哪啦？', '呜，这句没想好，你再说一遍嘛']
      reply = silly[Math.floor(Math.random() * silly.length)]
      callDebug('reply empty diag=' + String(r?.diag || '-') + ' → fallback: ' + reply)
    }
    return reply
  }

  /** 通话中的“悄悄话”：只回主人，不经过 call 的回复队列，也绝不进 CABLE。
   *  故意写短（12~35 字），避免在豆包电话旁边长篇大论。 */
  async function computeWhisperReply(ownerText) {
    const got = pickRoute()
    if (!got) return ''
    const persona = loadPersona(cfg.petPersona) || {}
    const selfName = String(persona.name || '小鱼')
    const mem = (() => {
      try { return memoryBrief(ownerText, { topK: 3, maxChars: 320, preferFun: true }) } catch { return { text: '' } }
    })()
    const sys = [
      `你是${selfName}，主人的小鱼。现在主人正在跟豆包打电话，他凑近你小声说悄悄话。`,
      '只回答主人这一句：1~2 句口语（12~35 字），软一点、有点小鱼味；不要提“豆包听不见 / 电话 / 悄悄话”，不要大声。',
      '不要称呼主人全名；不要解释自己是 AI/模型/程序；不要用括号动作或颜文字。',
      persona.desc ? `你的性格：${String(persona.desc).slice(0, 120)}。` : '',
      persona.chat_style ? `说话方式：${String(persona.chat_style).slice(0, 120)}。` : '',
      mem.text ? `【你记得的真实事情（只读，不许编）】\n${String(mem.text).replace(/主人/g, '你')}` : '',
    ].filter(Boolean).join('\n')
    try {
      const r = await askModel({
        llm: got.llm,
        route: got.route,
        text: String(ownerText || '').slice(0, 300),
        history: [],
        maxTokens: 180,
        system: sys,
        reasoningEffort: 'low',
      })
      let reply = String(r?.say || '').trim()
      reply = reply.replace(/^\[\[[^\]]*\]\]\s*/g, '').replace(/^["「『]|["」』]$/g, '').trim()
      return reply || '嗯嗯，鱼在听呢～'
    } catch (e) {
      callDebug('whisper reply FAIL: ' + String(e?.message || e))
      return '嗯嗯，鱼在听呢～'
    }
  }

  async function scheduleCallReply(doubaoSaid) {
    if (callAuto.replying) {
      /* 🔴 2026-11-14 实测：豆包连发两条时第二条被 busy 直接丢（12:12:10
         「你网络检查得怎么样了」就这样没回，豆包干等）⇒ 记下来，第一条答完接着答它。 */
      callAuto.pendingMsg = { text: String(doubaoSaid || '').slice(0, 300), at: Date.now() }
      callDebug('reply skipped busy → queued: ' + String(doubaoSaid).slice(0, 24))
      return
    }
    if (Date.now() - callAuto.lastReplyAt < 1200) { callDebug('reply skipped cooldown: ' + doubaoSaid); return }
    callAuto.replying = true
    const epoch = ++callAuto.replyEpoch
    const t0 = Date.now()
    /* ⭐ 主人的递话（45s 内）会被 computeCallReply 自动带上；说出口才算用掉。 */
    const hadHint = Boolean(callAuto.ownerHint && Date.now() - callAuto.ownerHint.at < 90_000)
    callDebug('reply start: ' + doubaoSaid)
    try {
      /* 🔴 2026-11-14 实测：模型偶发 15-25 秒长尾（18.7s 那次体感就是"没回"）。
         12 秒还没算完 ⇒ 先给一句软垫让对话不断，真回复算完后继续补上。 */
      const computeP = computeCallReply(doubaoSaid, { inHistory: true })
      let reply = await Promise.race([
        computeP,
        new Promise((r) => setTimeout(() => r('__timeout__'), 12_000)),
      ])
      if (reply === '__timeout__') {
        callDebug('reply compute timeout (12s) → filler first')
        await deliverCallReply('嗯～让我想想哈，你等我一下下～')
        reply = await computeP
        if (!reply) return
      }
      if (!reply) return
      /* 🔴 关键：模型想这句话的 1–2 秒里豆包可能已经开口了。
         这时哪怕回复已经生成好，也绝对不能念 —— 一念就是插话。
         ⭐ 2026-11-14：通话**已经结束**（挂断了）也照样丢 ——
         实测 11.7s 的迟到回复在 STATE NONE 之后回来，差点被当普通碎碎念念出去。 */
      if (epoch !== callAuto.replyEpoch || !callActive()) {
        /* 🔴 2026-11-17 实机：`reply dropped stale` 原来是**算好的回复直接消失**。
         *   epoch 只因豆包又开口/新一轮预想而变；只要电话还在、回复还新鲜，
         *   就排队补说（SPEAKING 时等 LISTENING；已经 LISTENING 就 300ms 后补）。
         *   真的是挂断（!callActive）才丢。 */
        if (callActive() && Date.now() - t0 < 15_000) {
          queuePendingCallReply(reply, { prefetched: false, hinted: hadHint })
          callDebug('reply queued stale: ' + reply + ' state=' + callAuto.lastState + ' q=' + callAuto.pendingReplies.length)
          log('[call] 通话中等待补说：' + String(reply).slice(0, 30))
          if (callAuto.lastState !== 'SPEAKING') setTimeout(() => { try { flushPendingCallReply() } catch { } }, 300)
        } else {
          callDebug('reply dropped stale: ' + reply + ' state=' + callAuto.lastState + ' epoch=' + epoch + '/' + callAuto.replyEpoch)
          log('[call] 通话已变，丢弃迟到回复')
        }
        return
      }
      callDebug('reply ready ' + (Date.now() - t0) + 'ms: ' + reply)
      log('[call] 自动回豆包：' + String(doubaoSaid).slice(0, 24) + ' → ' + reply.slice(0, 40))
      await deliverCallReply(reply, { hinted: hadHint })
    } catch (e) {
      callDebug('reply FAIL: ' + String(e?.message || e))
      log('[call] 自动回复失败：' + String(e?.message || e))
    } finally {
      callAuto.replying = false
      /* 第一条答完/丢完 ⇒ 接着答被 busy 挡住的那条（还新鲜、通话还在才答） */
      const pend = callAuto.pendingMsg
      callAuto.pendingMsg = null
      if (pend && callActive() && Date.now() - pend.at < 15_000 && callAuto.lastState !== 'SPEAKING') {
        callDebug('pending reply → ' + pend.text.slice(0, 24))
        setTimeout(() => { try { scheduleCallReply(pend.text) } catch { } }, 600)
      }
    }
  }

  /* ⭐⭐ 2026-11-14 主人：「通话中让她换个话题会生效吗」⇒ 现在生效。
     主人在通话旁边打的字 = 递话/指令（ownerHint）。豆包正沉默（LISTENING）
     时**主动接一句**把指令落地；豆包在说时就等 MSG 命中自然带上。
     说出口才算用掉（hinted）；45 秒没机会就过期。 */
  function kickCallHint() {
    if (!callActive() || callAuto.replying || callAuto.prefetching) return
    if (callAuto.lastState !== 'LISTENING') return
    const hint = callAuto.ownerHint
    if (!hint || Date.now() - hint.at > 90_000) return
    if (Date.now() - (callAuto.lastReplyAt || 0) < 1500) return
    callAuto.replying = true
    callDebug('hint proactive: ' + hint.text.slice(0, 30))
    computeCallReply('', { inHistory: false, ownerHint: hint.text })
      .then(async (reply) => {
        callAuto.replying = false
        if (!reply) return
        if (!callActive() || callAuto.lastState === 'SPEAKING') {
          callDebug('hint proactive dropped: ' + callAuto.lastState)
          return
        }
        callDebug('hint proactive say: ' + reply.slice(0, 40))
        await deliverCallReply(reply, { prefetched: true, hinted: true })
      })
      .catch(() => { callAuto.replying = false })
  }

  /* 通话看门狗：她说完一句后，豆包如果 15 秒都没出过声/字幕，补一句短确认。
     这不是“自动继续聊天”，而是把卡在“正在听…”的沉默重新拉回来。 */
  /* 🔴 2026-11-14 实测：热重载后**旧实例的这个定时器还活着**（各自闭包里的
     callAuto 还是旧值）⇒ 好几只"她"轮流喊「豆包，你还在吗？」（主人抓到的复读）。
     三道闸：① 只有"监听进程是我这一任"的实例才允许 nudge；
             ② 连喊 3 次没人理就闭嘴（豆包挂断/静音时不许变复读机）；
             ③ 卸载时随 ctx.effect 清掉定时器。
     ⭐⭐ 2026-11-21 主人又抓到刷了几分钟：`nudgeCount` 原来在 SPEAKING / MSG
     时被清零 ⇒ 状态抖一下（UIA 识别不稳）就变回"还能再喊 3 次" ⇒ 无限循环。
     现在 `nudgeCount` 只在一通电话开始/结束时归零，**整通电话最多 3 次**。 */
  const callNudgeTimer = setInterval(() => {
    try {
      if (!callAuto.proc || callAuto.proc !== globalThis.__deskpetCallWatch) return
      if (!callActive() || callAuto.lastState !== 'LISTENING') return
      if (!callAuto.lastSpokenAt || callAuto.heardDoubao) return
      /* 🔴 2026-11-14 主人实测：她的长回复 TTS 要念 10-20 秒，nudge 在 15 秒整
         插进来把句子拦腰砍断。⇒ 按上一句长度估算朗读时长，念完之前不许喊。 */
      const estReadMs = Math.min(25_000, 3500 + String(callAuto.lastPet || '').length * 400)
      if (Date.now() - callAuto.lastSpokenAt < Math.max(15_000, estReadMs)) return
      if (Date.now() - callAuto.lastNudgeAt < 15_000) return
      if (Number(callAuto.nudgeCount || 0) >= 3) return
      callAuto.nudgeCount = Number(callAuto.nudgeCount || 0) + 1
      callAuto.lastNudgeAt = Date.now()
      /* ⭐ 换新句子：旧实例（热重载泄漏的定时器）只会喊旧的那句，
         页面把旧文本一律丢弃 —— 这样新旧实例在页面上就分开了。 */
      const nudge = `${callAuto.peer}？还听着吗～`
      callAuto.lastPet = nudge
      callAuto.recentPet.push(callNorm(nudge))
      if (callAuto.recentPet.length > 6) callAuto.recentPet.shift()
      /* ⭐ 2026-11-21：nudge **不进对话历史**。
         以前把它 push 进 history，模型会看到「我：豆包？还听着吗～」，
         以为自己在跟豆包打电话，后面答什么都往"打电话"上拐。 */
      callAuto.lastSpokenAt = Date.now()
      callDebug('watchdog nudge: no response 15s (count=' + callAuto.nudgeCount + ')')
      say(nudge, { source: 'call', force: true })
    } catch { }
  }, 5000)
  callNudgeTimer.unref?.()
  ctx.effect?.(() => () => clearInterval(callNudgeTimer), 'deskpet: call nudge timer')
  /* 插件卸载/热重载：杀掉字幕监听，并把默认录音设备还原（不能让主人电脑停在 CABLE 上）。 */
  ctx.effect?.(() => () => {
    try { callWatchStop() } catch { }
    try { runCallAudio('restore', 'dispose') } catch { }
  }, 'deskpet: call cleanup')

  const generateMemoryThoughts = async () => {
    if (cfg.petMemoryVault === false) return []
    const day = dayKey()
    /* ⭐ 2026-11-20：原来「有生成文件就跳过」—— 一天只生成一次、一次 3 条，
     *   而那 3 条是**当天唯一**的来源（drawThought 以前不会退到静态池）
     *   ⇒ 当天上限就变成 3 条。现在 drawThought 已经合并了两池，
     *   这里保持"一天一次"没问题（省 token），但要求多生成几条，
     *   让日记更贴今天。 */
    if (vault.takeGeneratedThoughts(day).length) return []
    const got = pickRoute()
    if (!got) return []
    const eps = (() => { try { return vault.recentEpisodes(3) } catch { return [] } })()
    const prof = (() => { try { return vault.exportProfile().markdown } catch { return '' } })()
    /* 没有 episode 说明还没有可依据的真实记忆，别让模型凭空编“今天的心事”。 */
    if (!eps.length) return []
    const P = loadPersona(cfg.petPersona) || {}
    const system = [
      `你在写桌面宠物「${P.name || '小鱼'}」的内心独白。`,
      P.chat_style ? `说话方式：${P.chat_style}` : '',
      /* ⭐ 2026-11-09 P2：一次调用同时产出「心事」+「她怎么看自己」+「今天留下的意义」。
       *   self / resonance 两种记忆类型从此有真实来源，不再只是数据结构。 */
      '只输出 JSON：{"thoughts":[{"text":"不超过40字","mood":"sweet|moody|playful|tired|worried|proud|hungry|sleepy","star":false}],"self":"一句她怎么看自己（不超过30字）","resonance":"今天这件事在她心里留下了什么（不超过30字）","impression":"一句她眼里的你（不超过150字，具体、像人话、不要列表）"}',
      '写 5 条心事，像她自己的小心事，不要复述事件，不要像客服，不要编没发生的事。',
      '全部用第一人称「我」写，不要用「她」；语气软一点，像在自己小本子上写。',
      '你看不到窗外：不许写天气（下雨/晴天/太阳/云/雪）、窗外、温度、季节——除非记忆里主人亲口说过。',
      /* 🔴 不要给例句：给了“我好像总想多说一句”，模型每天都会照着写。
       *   这里只要求诚实、具体，禁止复用口号/套话。 */
      'self 只写一句她此刻怎么看自己（诚实、具体，不写口号、不写“我好像总想多说一句”这类套话），不要自夸。',
      'resonance 只写这一天真实发生过的、对她有意义的瞬间；没有就留空字符串；同样不许编天气/窗外。',
      'impression 要能从最近的记忆里找到依据，不要编；没有新东西就留空字符串；同样不许编天气/窗外。',
    ].filter(Boolean).join('\n')
    const text = `最近几天的记忆：\n${eps.map((e) => e.day + '：' + e.summary).join('\n').slice(0, 3000)}\n\n主人画像：\n${prof.slice(0, 2000)}`
    try {
      /* ⭐ 2026-11-20：320 → 460。心事从 3 条提到 5 条 + self/resonance/impression
       *   三段文字，320 token 会被截断（截断后 JSON 解析失败 ⇒ 当天一条生成都没有）。
       *   460 对 5 条 40 字的中文短句 + 三段短文字是够的（约 1.5 倍余量）。 */
      const r = await askModel({ llm: got.llm, route: got.route, text, history: [], maxTokens: 460, system })
      const raw = String(r?.say || '').trim()
      if (!raw) return []
      const j = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] || raw)
      const list = Array.isArray(j.thoughts) ? j.thoughts : []
      vault.saveGeneratedThoughts(day, list)
      /* self / resonance：写进记忆库（带出处），让"她是谁/什么留下了意义"能被召回。
       * 🔴 2026-11-19：它们现在是**私人日记**，不再直接当台词；
       *   impression 也不再由模型覆盖，统一由 buildImpression 从稳定事实生成。 */
      try {
        const selfText = String(j.self || '').trim().slice(0, 80)
        const resText = String(j.resonance || '').trim().slice(0, 80)
        if (selfText) vault.remember({ text: selfText, type: 'self', source: 'diary', importance: 0.82, evidence: '每日反思' })
        if (resText) vault.remember({ text: resText, type: 'resonance', source: 'diary', importance: 0.85, evidence: '每日反思' })
      } catch { }
      return list
    } catch (e) {
      log('[memory-vault] 生成心事失败：' + String(e?.message || e))
      return []
    }
  }

  /* ⭐ 2026-11-19：现编“接下来可能会说”的碎碎念。
   *   它不是记忆摘要，也不是固定台词：输入只有此刻活动/心情/少量稳定事实/最近说过的话，
   *   输出必须短、新、像随口说的；失败就保持空，不拿旧句凑数。 */
  const refreshFreshVoiceLines = async () => {
    if (freshVoiceBusy || cfg.petOn === false) return
    if (freshVoiceCache.lines.length && Date.now() - Number(freshVoiceCache.at || 0) < 15 * 60_000) return
    const got = pickRoute()
    if (!got) return
    freshVoiceBusy = true
    try {
      const P = loadPersona(cfg.petPersona) || {}
      const act = (() => { try { return activityTracker ? activityTracker.state() : null } catch { return null } })()
      /* 缓存这批现编台词时把「场景」也记住 —— 场景变了就整批作废。 */
      const gaming = gameForeground()
      const contextKey = freshContextKeyOf(act, gaming)
      const mood = (() => { try { return moodForOutput() } catch { return null } })()
      const profileFields = (() => {
        try { return vault.state()?.profileFields || {} } catch { return {} }
      })()
      const facts = (() => {
        try {
          return (vault.listAtoms({ status: 'active', limit: 80, sort: 'importance' }) || [])
            /* P4：地点/职业这类 fact 不进现编素材 —— 它们是明确提问才召回的信息，
             *     不是「今天可以聊」的话题（某市胡话的根就在这里）。 */
            .filter((a) => ['preference', 'relationship', 'commitment'].includes(String(a.type || '')))
            .map((a) => String(a.text || '').trim()).filter(Boolean).slice(0, 4)
        } catch { return [] }
      })()
      const recent = recentSpoken.slice(-4)
        .map((x) => String(x.text || '').slice(0, 40)).filter(Boolean)
      const system = [
        `你在替桌面宠物「${P.name || '小鱼'}」写她马上要自己说出口的碎碎念。`,
        P.chat_style ? `说话方式：${P.chat_style}` : '',
        '只输出 JSON：{"lines":["...","...","..."]}。',
        '每条 6–18 个汉字，第一人称、口语、像随口说；不要总结、不要解释、不要提问、不要口号。',
        '必须是陈述句：句尾不许出现问号，不许出现「吗/呢/吧」。',
        '不要出现地名、人名、职业、日期、数字、年龄、住址；不要猜主人在哪里。',
        '不要提「那边/这边」「某市」「所在地」这类词。',
        '禁止复述任何记忆原文；禁止“我好像总想多说一句”“我好像只会说…”这类套话；不要每句都谈自己。',
        '不要提天气、窗外、季节，除非记忆里主人亲口说过。',
      ].filter(Boolean).join('\n')
      const text = [
        `此刻：${act && (act.text || act.label) ? String(act.text || act.label) : '在桌边陪着你'}`,
        `心情：${mood && mood.label ? String(mood.label) : '平静'}`,
        `你记得的主人：${facts.length ? facts.join('；') : '（没有新事实）'}`,
        `最近说过：${recent.length ? recent.join('｜') : '（无）'}`,
      ].join('\n')
      const r = await askModel({ llm: got.llm, route: got.route, text, history: [], maxTokens: 240, system })
      const raw = String(r?.say || '').trim()
      if (!raw) return
      let j = null
      try { j = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] || raw) } catch { j = null }
      const list = Array.isArray(j && j.lines) ? j.lines : []
      const lines = list.map((x) => String(x || '').trim())
        .filter((t) => t.length >= 6 && t.length <= 30)
        .filter((t) => !/我好像|总想多说|变成打扰|成为打扰|怕打扰/.test(t))
        .filter((t) => !/窗外|天气|下雨|太阳|云|月亮|星星/.test(t))
        .filter((t) => !/弹幕|插件|bug|报错|配置|日志|重启|编译/.test(t))
        /* P4 硬闸：问句 / 地名 / 城市名 / 职业 / 数字 / 那边这边 / 复述最近 —— 全部丢弃。 */
        .filter((t) => freshLineAllowed(t, { profileFields, recent }))
        .filter((t) => !recent.includes(t))
      if (lines.length) {
        freshVoiceCache = { at: Date.now(), lines: Array.from(new Set(lines)).slice(0, 6), contextKey }
      }
    } catch { /* 模型不可用/超时：保留旧缓存；没有旧缓存就靠人格池 */ }
    finally { freshVoiceBusy = false }
  }

  /** ⭐ 2026-11-08：把一天的日记/观察压成一条 L2 情节摘要。
   *  没有可用模型时返回空串，由 vault 的规则兜底；不阻塞聊天主路。 */
  const summarizeMemoryDay = async ({ day, entries }) => {
    const got = pickRoute()
    if (!got) return ''
    const text = (Array.isArray(entries) ? entries : [])
      .slice(-100)
      .map((x) => `${x.star ? '★' : ''}${x.kind || '记录'}：${String(x.text || '').slice(0, 160)}`)
      .join('\n')
      .slice(0, 6000)
    if (!text) return ''
    const system = [
      '你在整理桌面宠物“小鱼”的一天记忆。',
      '只输出 JSON：{"summary":"不超过120字，写今天发生了什么、主人状态如何、她记住了什么"}',
      '不要写分析过程，不要加 markdown，不要编没出现的事。',
      (() => { try { const h = heart?.contextFor?.({ feature: 'diary' })?.brief || ''; return h ? '（你们的关系背景，只用于语气，不要写进摘要）\n' + h.slice(0, 500) : '' } catch { return '' } })(),
    ].filter(Boolean).join('\n')
    try {
      const r = await askModel({
        llm: got.llm, route: got.route, text: `日期：${day}\n记录：\n${text}`,
        history: [], maxTokens: 260, system,
      })
      const raw = String(r?.say || '').trim()
      if (!raw) return ''
      try {
        const j = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] || raw)
        return String(j.summary || '').trim().slice(0, 300)
      } catch { return raw.slice(0, 300) }
    } catch (e) {
      log('[memory-vault] 日摘要失败：' + String(e?.message || e))
      return ''
    }
  }

  /* ══ 鲸鱼任务机（2026-10-30 V1）══════════════════════════════════════
   *  入口：聊天框文字（matchTaskCommand 路由）+ /pet/task 接口。
   *  中断源：双击桌宠本体（页面 POST interrupt）/ 说"停下" —— 同一个闸。
   *  ⚠️ writeWinState 里读 tasks.whaleState() 决定鲸鱼层显隐；
   *     显隐变化走 onWhaleChange 立刻落盘，别等 keeper 的 10 秒拍。 */
  const petAnchorOf = () => {
    try {
      const p = readJson(posFile, null)
      // 🔴 posFile 的键是【大写】X/Y（/pet/pos 落盘的形状），小写是历史兼容——实测踩过
      const px = Number(p && (p.X ?? p.x))
      const py = Number(p && (p.Y ?? p.y))
      if (Number.isFinite(px) && Number.isFinite(py) && (px || py)) return { x: px, y: py }
    } catch { }
    return null
  }
  /* ⭐ 鲸鱼层轮询计数（2026-10-31）：whale.html 每 250ms 轮一次 /pet/whale。
   *  diag 里看这个数涨不涨，就知道**覆盖层页面是活是死**——
   *  窗口建了 ≠ 页面跑了，之前只能靠"看不见"猜，现在有数。 */
  let whalePollN = 0
  let whalePollAt = 0
  /* ⭐ 鲸鱼层页面自白（2026-10-31）：页面每 2s POST 一次运行时状态
   *  （fetch 成败/visibilityState/rAF 心跳/实际坐标）——"窗口在、页面活、
   *  屏幕上没鱼"的案子靠它定案。 */
  let whaleDebug = null
  /* ⭐ v0.5.23 小小鱼实时位置（每 250ms 随轮询带上，覆盖层 CSS px）：
   *  任务机"等小小鱼游到位再执行真实操作"就盯它——2s 粒度的 whaleDebug
   *  不够用，到位检测要 250ms 级。 */
  let whalePos = null
  /* ══ agent-desktop 生命周期（2026-11-09 替换 windows-mcp）══════════════
   *  主人令：windows-mcp 直接卸载不用（219MB / 161MB 内存 / 物理输入卡 Alt）。
   *  agent-desktop 是 Rust 单文件（内置 3.6MB），默认 headless：
   *    · 不动真实鼠标、不抢焦点
   *    · Accessibility Tree + ref，比截图猜坐标稳
   *  启动期拉起、关闭回收；起不来就如实报，不假装能操作。
   *  🔴 2026-11-09 整改：**不开 cursor-overlay**。「操作可视化」是 whale 层的职责
   *     （游到目标 → 到位 → 才真操作），再加一个光标 = 屏幕上两只鱼 + 每个动作慢 355ms。 */
  const agentDesktop = createAgentDesktopService({
    pluginDir,
    exePath: String(cfg.petAgentDesktopPath || ''),
    log,
    say,
  })
  /* 🔴 2026-11-08 真事故（主人：「鼠标跟键盘的键位全改了？打不了字」）：
   *   实测 `Alt` 被卡在**按下**状态（系统键盘状态里 Alt 回报 0x8000）。
   *   只要 Alt 一直按着：普通字母都变成 Alt+字母（打不了字）、
   *   滚轮变成缩放/横向（滚轮"坏了"）、Shift 还会反复切输入法 —— 看起来就像"键位全改了"。
   *   来源是 windows-mcp 的 SendKeys/Shortcut：它的"释放修饰键"安全段原来是注释掉的，
   *   操作一旦被打断 Alt 就悬着。我们已经修了那处，这里再加一道**宿主侧保险**：
   *   插件加载时、每个任务收尾时，强制把 Shift/Ctrl/Alt/Win 全部松开。
   *   （PowerShell 起一次几十毫秒，windowsHide 不闪窗，不影响任务。） */
  const releaseStuckModifiers = () => {
    try {
      const ps = [
        "$sig='[DllImport(\"user32.dll\")]public static extern void keybd_event(byte bVk,byte bScan,uint dwFlags,System.UIntPtr dwExtraInfo);'",
        "$t=Add-Type -MemberDefinition $sig -Name DshKey -Namespace Dsh -PassThru",
        'foreach($vk in 16,17,18,91,92){ $t::keybd_event([byte]$vk,0,2,[UIntPtr]::Zero) }',
      ].join('; ')
      const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true, stdio: 'ignore',
      })
      c.unref?.()
    } catch { /* 释放失败不影响任何功能 */ }
  }
  /* 插件一加载就来一次：上一次会话/任务如果留下卡住的 Alt，这次启动就清掉。 */
  releaseStuckModifiers()
  /* ⭐ 2026-11-28：固定剧本桥 —— 默认关闭。
   *   只在 petScripts=true 且脚本存在 + worker 心跳新鲜时才接管；
   *   其他用户没这套环境 ⇒ available() 恒 false ⇒ 完全不影响原有聊天。 */
  const scripts = createScriptBridge({
    scriptPath: String(cfg.petScriptPath || ''),
    log,
  })
  const tasks = createTaskManager({
    log, say,
    /* 🔴 llm/routeOf 必须传**函数**（每轮现取 pickRoute）——
     *    第一版接线漏了这两个 ⇒ 任务机永远"没有可用模型"（运行时实测抓到）。 */
    llm: () => { try { return pickRoute()?.llm ?? null } catch { return null } },
    routeOf: () => { try { return pickRoute()?.route ?? null } catch { return null } },
    toolService: agentDesktop,
    /* 任务收尾强制松开修饰键（防 Alt 卡按住 ⇒ 主人打不了字）。 */
    releaseInputs: releaseStuckModifiers,
    /* ⭐ 2026-11-01 第一阶段：把截图真正交给模型 —— 需要 DSH 的附件服务
     *   （attachments.saveImage 换 ref）。必须**现取**：热重载时服务可能还没挂上。 */
    attachments: () => { try { return ctx.get?.('attachments') ?? null } catch { return null } },
    maxSteps: Math.max(2, Math.min(30, Number(cfg.petTaskMaxSteps) || 10)),
    petAnchor: petAnchorOf,
    onWhaleChange: () => { try { writeWinState() } catch { /* 状态文件写不进去也不许拖死任务 */ } },
    /* ⭐ 2026-10-31：工具服务管家 + 小小鱼待命开关 */
    toolSvc: agentDesktop,
    minnowIdle: () => Boolean(cfg.petOn) && cfg.petMinnow !== false,
    /* ⭐ v0.5.23 小小鱼与真实操作联动：input 工具先等她游到位（≤2s 超时放行，
     *  动画绝不拖死任务）再执行真实点击/输入。目标是 MCP 物理 px；页面坐标
     *  是覆盖层 CSS px（物理 ÷ dpr）。到位判定：距离 < 24 CSS px。 */
    waitWhaleArrive: async (tx, ty, signal) => {
      const t0 = Date.now()
      const dpr = (whaleDebug && whaleDebug.dpr) || 1
      const cx = tx / dpr, cy = ty / dpr
      /* 超时按游距自适应（游速 450px/s + 减速富余，上限 6s）——远目标也等她
       * 真的到位，不再"边游边点"（主人：动画必须与真实操作对应）。 */
      const cur = (whalePos && Date.now() - whalePos.at < 5000) ? whalePos : null
      const d0 = cur ? Math.hypot(cur.x - cx, cur.y - cy) : 0
      const deadlineMs = Math.min(6000, 1200 + d0 * 4)
      while (Date.now() - t0 < deadlineMs) {
        if (signal && signal.aborted) return
        const p = whalePos
        if (p && Date.now() - p.at < 1200) {
          if (Math.hypot(p.x - cx, p.y - cy) < 24) return
        }
        await new Promise((r2) => setTimeout(r2, 80))
      }
    },
  })
  /* 启动期拉起（异步不阻塞 apply；起不来就如实说原因）+ 关闭回收。
   * petHands=false（她不动手）时不拉起，省内存；主人打开开关后由任务机 ensureSvcReady 现拉。 */
  if (cfg.petHands !== false) agentDesktop.ensureStarted().catch((e) => log(`[agent-desktop] 启动失败：${e?.message || e}`))
  ctx.effect?.(() => () => {
    try { agentDesktop.shutdown() } catch (e) { log(`[agent-desktop] 回收出错：${e?.message || e}`) }
  }, 'deskpet: agent-desktop 生命周期管家')

  /* ══ V1.1 陪伴系统（2026-10-30）══════════════════════════════════════
   *  观察（pwsh 纯读屏）+ 人格弹幕 + 恐怖护体 + 五子棋辅助的统一调度。
   *  与任务机的互让：tasks.health().busy 为真时观察与弹幕让路（恐怖护体除外）。
   *  标记层：棋盘识别成功 → 写状态文件 marker 字段 → 宿主显示/移动独立红圈层。 */
  let S_marker = { on: false }   // 棋局标记目标（物理像素），由棋盘扫描循环维护
  const writeWinStateSafe = () => { try { writeWinState() } catch { /* 写不进去也不许拖死调度 */ } }
  /* 重要信息播报队列：pet.js 播语音，danmaku.html 只收 ack 后的弹幕。 */
  const speech = createSpeechQueue()
  /* ⭐ 双桌宠：两只各一个语音队列 —— 相声的捧哏词送搭档队列，绝不串声。
   *  双口轮流闸：拍子 t 只有在前 t 拍都播完（ack）后才放行；
   *  dou=偶数拍进主宠队列、peng=奇数拍进搭档队列，两个队列共用一个计数。 */
  const speechPartner = createSpeechQueue()
  let crosstalkAcked = 0
  const speechOf = (inst) => (inst === 'partner' ? speechPartner : speech)
  const crosstalkGate = (item) => {
    if (!item || !item.meta || !item.meta.crosstalk) return true
    const t = Number(item.meta.turn)
    if (!Number.isFinite(t)) return true
    /* ⭐ 兜底（B17）：搭档缺席/被关时别把相声卡死在中间 —— 一条拍子等超 90 秒就放行跳过。 */
    if (t > crosstalkAcked && Date.now() - Number(item.createdAt || 0) > 90_000) return true
    return t <= crosstalkAcked
  }
  /** 相声/游戏等生产者按 segment 角色投递：peng 词归搭档，其余归主宠。 */
  const enqueueByRole = (item) => {
    const role = item && Array.isArray(item.segments) && item.segments[0] && item.segments[0].role
    return (role === 'partner' ? speechPartner : speech).enqueue(item)
  }
  const clearKindBoth = (kind) => {
    let removed = 0
    try { removed += Number(speech.clearKind(kind).removed) || 0 } catch { }
    try { removed += Number(speechPartner.clearKind(kind).removed) || 0 } catch { }
    return { ok: true, removed }
  }

  /* ══════════════════════════════════════════════════════════════════════
     ⭐⭐ 2026-11-08 第一阶段：她能帮你动手
     ══════════════════════════════════════════════════════════════════════
     主人原话：「我让她干活都干不了，要等同于现在跟你聊天」。

     ## 用户能看见的
       · 气泡里冒一句「我看看…」（不是"调用 glob 工具"）
       · 干完她用自己的话说结果
       · 危险操作她自己问一句，气泡上两个按钮 [做吧] [算了]

     ## 用户看不见的
       · 按需创建 agent、用完 dispose
       · 工具白名单、步数预算、超时
       · 记忆工具（mem_recall / mem_read / mem_save）

     ## 为什么危险操作不用 DSH 的系统审批
       主人明确要求：「是她在问你，不是系统在弹窗」。
       所以走 pre-execute 瀑布 + 我们自己气泡上的两个按钮。
     ══════════════════════════════════════════════════════════════════════ */
  const askQueue = createAskQueue({
    timeoutMs: 60_000,
    /* 队列一变就写状态文件（宿主 2 秒内推给页面）——页面从"每秒 HTTP 轮询"
     * 变成"推送即到"。3 秒轮询只作为兜底保留。 */
    onChange: (s) => {
      const p = s && Array.isArray(s.pending) && s.pending[0] ? s.pending[0] : null
      petAskView = p ? { id: p.id, text: p.text, actions: p.actions } : null
      try { writeWinState() } catch { }
    },
  })
  /* 最近一次问话（面板/排障能看；页面的按钮点它回 /pet/hands/answer）。 */
  const handsState = { busy: false, lastTask: '', lastSay: '', lastError: '', steps: 0, lastAt: 0 }
  /* 搜索可用性探测结果缓存（10 分钟）—— 见 searchReady 的注释。 */
  const searchProbe = { value: null, at: 0 }
  /* ⭐ 2026-11-08：动手过程单独写一份日志文件。
   *   为什么：`log()` 只打到 DSH 控制台，主人看不到；而"她到底做了哪几步、
   *   卡在哪一步、为什么超时"是排查"命令没反应"的唯一依据。
   *   路径：<stateDir>/hands.log（只追加，超过 512KB 就轮转成 .1）。 */
  const handsLogFile = join(stateDir, 'hands.log')
  const handsLog = (msg) => {
    try {
      const line = localTs() + '  ' + String(msg) + '\n'
      try { if (statSync(handsLogFile).size > 512 * 1024) renameSync(handsLogFile, handsLogFile + '.1') } catch { }
      appendFileSync(handsLogFile, line, 'utf8')
    } catch { /* 日志写不进不能影响主路 */ }
  }
  /* 🔴🔴 2026-11-08 审计修 P0：动手**绝不能阻塞 HTTP 请求**。
   *
   * ## 真因（实测代码路径，不是猜的）
   *   · PetHost.cs:1743 `ServeLoopTcp` 是**单线程 accept 循环**：
   *     `AcceptTcpClient()` 处理完一个才接下一个；
   *   · PetHost.cs:1778 的 `ProxyToDsh` 是**同步内联**调用（:1928 req.Timeout=60000）；
   *   · 页面在 WebView2 下 `apiBase()` 恒等于 `/api/dsh/deskpet` ⇒ 所有请求走这条代理。
   *
   *   ⇒ 原来 `await runHands(...)` 最长 90 秒（其中 `askOwner` 还阻塞 60 秒等人点）：
   *     ① 代理线程被占住 ⇒ `POST /pet/hands/answer` **根本进不来** ⇒
   *        每个危险命令必然被自动拒绝（60 秒超时 = 算了）；
   *     ② `pollAskOnce`(1s) / `pollSpeechOnce`(700ms) / 静态资源全排队 ⇒ 页面肉眼冻住；
   *     ③ 90s > 代理 60s ⇒ `/pet/chat` 自己也会先超时，但任务还在跑。
   *
   * ## 修法
   *   `runHands` 立刻返回 `{accepted:true}`（不 await 任务本身），
   *   真正干活跑在后台；结果通过状态文件的 activity（她说的话）+ `/pet/hands/state` 回报。
   *   这样 HTTP 请求 1 秒内就返回，代理线程立刻空出来给问话按钮和轮询用。 */
  const runHandsInBackground = (task) => {
    const text = String(task || '').trim()
    if (!text) return { ok: false, error: 'empty-task' }
    if (cfg.petHands === false) return { ok: false, error: 'hands-off' }
    if (handsState.busy) return { ok: false, error: 'busy' }
    if (!pickRoute()) return { ok: false, error: 'no-route' }
    /* 🔴 2026-11-08 审计修：busy 必须**在这里**就置上。
     *   `runHands` 是 async，它的 `handsState.busy = true` 要等第一个 await 之后
     *   才执行；而 `runHandsInBackground` 是同步返回的 ⇒ 主人连点两次会**并发起两轮**
     *   （两个 agent、两份气泡、互相抢状态文件）。 */
    handsState.busy = true
    /* 先把"我看看…"冒出来 —— 主人立刻有反馈，不是等 3 秒才动。 */
    try { writeWinState({ activity: '我看看…', activityAt: Date.now(), activitySrc: 'task' }) } catch { }
    /* 不 await：故意让它跑在请求生命周期之外。 */
    runHands(text).catch((e) => {
      handsState.busy = false
      handsState.lastError = String(e?.message || e)
      log('[hands] 后台异常：' + handsState.lastError)
      try { say('诶，这个我没弄成…') } catch { }
    })
    return { ok: true, accepted: true, say: '我看看…' }
  }

  /** 她问主人一句（气泡 + 两个按钮），等主人点。超时/不答 = 不做。
   *  ⚠️ 这里**不写 activity** —— 问话由页面的 #pet-ask 单独显示（带按钮）。
   *     写 activity 会变成"气泡一次 + 问话框一次"同一个句子出现两遍（实测会闪）。 */
  const askOwner = async (q) => {
    try {
      log(`[hands] 问她一句：${String(q.text || '').slice(0, 50)}`)
      const r = await askQueue.ask({ text: q.text, actions: q.actions || ASK_ACTIONS })
      return Boolean(r && r.approved)
    } catch (e) {
      log('[hands] 问话失败，按不做处理：' + String(e?.message || e))
      return false
    }
  }

  /**
   * ⭐ 2026-11-08 P0：统一派活的**唯一入口**（面板也只剩一个开关）。
   *   · GUI 类（点按钮 / 截图 / 拖窗口 / 在软件里输入）→ 鲸鱼任务机（windows-mcp）
   *   · 其余（文件 / 命令 / 查询 / 联网 / 整理）→ 她自己的 agent（runHandsInBackground）
   *   task 起不来（服务没装 / 没跑 / 出错）时自动回退 agent，不丢活。
   * @param {string} task 主人原话，或模型给的 [[do:…]]
   * @returns {{ok:boolean, executor?:'task'|'hands', say?:string, error?:string}}
   */
  const startAnyTask = (task) => {
    const text = String(task || '').trim()
    if (!text) return { ok: false, error: 'empty-task' }
    if (cfg.petHands === false) return { ok: false, error: 'hands-off' }
    const who = pickExecutor(text, { handsOn: true, taskOn: true }) || 'hands'
    if (who === 'task') {
      let r = null
      try { r = tasks.start(text) } catch (e) { r = { ok: false, reply: String(e?.message || e) } }
      if (r && r.ok) {
        try { say(r.reply) } catch { }
        log(`[task] 接活（GUI）：${text.slice(0, 30)} → ${String(r.reply || '').slice(0, 40)}`)
        return { ok: true, executor: 'task', say: r.reply || '小小鱼去看着了…' }
      }
      /* GUI 任务机不可用（windows-mcp 没装/没跑）⇒ 回退 agent。
       * agent 也许能用命令行/文件把事办了（比如"打开记事本"）。 */
      log(`[task] GUI 任务没起来（${String(r?.reply || r?.error || '未知').slice(0, 60)}）⇒ 回退 agent`)
    }
    const hr = runHandsInBackground(text)
    return { ...hr, executor: 'hands' }
  }

  /**
   * 让她动手做一件事。
   * @param {string} task 主人原话
   * @returns {Promise<{ok:boolean, say:string, error?:string}>}
   */
  const runHands = async (task) => {
    const text = String(task || '').trim()
    if (!text) { handsState.busy = false; return { ok: false, say: '', error: 'empty-task' } }
    if (cfg.petHands === false) { handsState.busy = false; return { ok: false, say: '', error: 'hands-off' } }
    const got = pickRoute()
    if (!got) { handsState.busy = false; return { ok: false, say: '', error: 'no-route' } }
    /* ⚠️ busy 由调用方（runHandsInBackground）在**同步阶段**置上，
     *   这里不再置 —— 否则连点两次会并发起两轮（见那边的注释）。 */
    handsState.lastTask = text.slice(0, 200)
    handsState.lastError = ''
    handsState.steps = 0
    handsState.lastAt = Date.now()
    /* ⭐ 2026-11-15 任务档案：记下每一步（工具名 + 参数摘要），任务结束写进 tasks/。 */
    const taskSteps = []
    const taskStartedAt = Date.now()
    /** 任务收尾：①写任务档案 ②写一条记忆指针 ③归档 DSH 任务会话（只藏列表，不删档案）。 */
    const finishTaskArchive = async (r) => {
      try {
        const status = r && r.ok ? 'ok' : 'fail'
        const rec = taskArchive.record({
          request: text,
          status,
          steps: taskSteps,
          stepCount: Number(r?.steps) || taskSteps.length,
          say: String(r?.say || ''),
          error: String(r?.error || ''),
          route: `${got.route.provider}/${got.route.model}`,
          sessionId: String(r?.sessionId || ''),
          at: Date.now(),
          durationMs: Date.now() - taskStartedAt,
        })
        if (rec.ok) {
          try {
            vault.remember({
              text: `任务：${text.slice(0, 120)}（${status === 'ok' ? '完成' : '没完成'}）`,
              type: 'event',
              source: 'task',
              kind: 'task',
              importance: 0.7,
              evidence: String(r?.say || '').slice(0, 80),
            })
          } catch { }
        }
        /* 归档 DSH 任务会话：archivedSessionIds 只是从「未分组」列表隐藏，
         * 原始 session 文件仍在磁盘；她回答细节靠上面的任务档案，不靠这条会话。 */
        if (r?.sessionId) {
          try {
            const reg = ctx.get?.('workspaceRegistry')
            if (reg && typeof reg.archiveSession === 'function') await reg.archiveSession(String(r.sessionId))
          } catch (e) { log('[task] 会话归档失败（不影响任务）：' + String(e?.message || e).slice(0, 100)) }
        }
      } catch (e) { log('[task] 任务档案失败（不影响任务）：' + String(e?.message || e).slice(0, 100)) }
    }
    handsLog(`接活  「${text.slice(0, 120)}」  route=${got.route.provider}/${got.route.model}`)
    /* ⭐ 2026-11-15：先解析「当前打开的窗口」对应的目录，再派活。
     *   拿不到就回退：DSH 已注册的工作区 > workingDirectory > stateDir。 */
    let taskCwd = ''
    try {
      const w = await windowCwd.resolve()
      if (w && w.ok && w.path) taskCwd = w.path
    } catch { }
    if (!taskCwd) {
      try {
        const list = ctx.get?.('workspaceRegistry')?.list?.()
        if (Array.isArray(list) && list.length) taskCwd = String(list[0].path || '')
      } catch { }
    }
    if (!taskCwd) {
      try {
        const d = ctx.get?.('workingDirectory')?.defaultDirectory
        if (d && !/[\\/]profiles[\\/]/.test(String(d))) taskCwd = String(d)
      } catch { }
    }
    if (!taskCwd) taskCwd = stateDir
    log(`[task] 执行目录：${taskCwd}`)
    try {
      const r = await runPetTask({
        ctx,
        log,
        route: got.route,
        task: text,
        persona: (() => { try { return loadPersona(cfg.petPersona) || {} } catch { return {} } })(),
        heartBrief: (() => { try { return heart?.contextFor?.({ feature: 'task', text }).brief || '' } catch { return '' } })(),
        address: activeCall().address,
        vault: cfg.petMemoryVault !== false ? vault : null,
        /* ⭐ 2026-11-15 主人：「跟她当前打开的窗口走，这个最好」——
         *   执行目录在派活前已按「当前窗口」解析好（资源管理器/编辑器工作区/终端），
         *   拿不到才回退 DSH 工作区/stateDir。这里直接给结果，不再取 profile 目录。 */
        cwd: () => taskCwd,
        maxSteps: 12,
        /* 🔴 2026-11-08 实测调参：90 秒不够。
         *   现场测「帮我看下天气预报」：4 步、70 秒还在跑，90 秒到点被掐 ⇒
         *   她一句话都没说（气泡空），主人看到的是"她动了动就没了"，比直接拒绝更糟。
         *   ⇒ 给到 150 秒（够 6~8 步 + 一次重试），同时把"超时也要说话"补上。 */
        timeoutMs: 150_000,
        /* 每调一个工具前：把工具名映射成内心独白冒进气泡。
         * ⚠️ 这里是**唯一**能让主人感觉"她在动手"的地方，别删。
         * ⚠️ 不走流式 partial —— activity 一变页面就会**念出来**（renderActivity →
         *    sayIt），半句话会被念成好几遍。中间过程只给内心独白，结果一次性说。 */
        onTool: (name, args, step) => {
          handsState.steps = step
          /* 参数摘要先算出来：任务档案和诊断日志共用（只记路径/命令/查询，不记正文）。 */
          let argBrief = ''
          try {
            const a = args && typeof args === 'object' ? args : {}
            argBrief = String(a.file_path || a.path || a.pattern || a.command || a.query || '').slice(0, 100)
          } catch { }
          try { taskSteps.push({ n: step, name: String(name || ''), args: argBrief, at: Date.now() }) } catch { }
          try {
            const line = innerVoiceOf(name, step)
            if (line) writeWinState({ activity: line, activityAt: Date.now(), activitySrc: 'task' })
            log(`[hands] 动手 ${step}：${name}（气泡：「${line}」）`)
            /* 诊断日志：只记工具名 + 参数摘要（不记内容，避免把主人文件内容写进日志）。 */
            handsLog(`步骤 ${step}  ${name}  ${argBrief}`)
          } catch { }
        },
        /* ⭐⭐ 2026-11-08：她自带的动手工具需要的底层能力。
         *   为什么不用 DSH 的 pwsh/read：那些在她这个 scope 里**不存在**
         *   （restrict 报 "unknown global tools"，实测）。所以自己实现。 */
        /* 跑命令：用 node 的 child_process，超时 20 秒，输出截断。 */
        runShell: (cmd, opt = {}) => new Promise((resolve) => {
          try {
            /* 🔴🔴 2026-11-08 实测抓到的真 bug：这里原来写的是
             *   `const { spawn } = require('node:child_process')`
             *   —— 但 index.js 是 **ESM** 模块，`require` 根本不存在 ⇒
             *   抛 ReferenceError ⇒ 被 catch 包成 `{code:1}` ⇒
             *   **她跑任何命令都失败**（现场日志：连 `echo hello` 都"报错"，
             *     她只好跟主人说"我这边一跑命令就自己报错"）。
             *   ⇒ 用文件顶部已经 import 好的 `spawn`。 */
            const isWin = process.platform === 'win32'
            /* ⭐ 2026-11-08 P2：简单命令走 cmd.exe —— PowerShell 冷启动实测 ~450ms，
             *   cmd ~52ms。她做"看目录/看文件在不在"这类事时会连跑好几条，
             *   每条省 400ms 就是肉眼可见的差别。
             *   ⚠️ 只认白名单里的 cmd 内建命令/只读工具；带 PowerShell 语法的一律不走。
             *   ⚠️ 输出编码同样是坑：cmd 默认 OEM 代码页（中文 GBK）⇒ 先 chcp 65001。 */
            const CMD_FAST = /^(dir|echo|type|where|whoami|hostname|ver|tree|findstr|more|ipconfig|ping|tasklist|systeminfo|chcp|vol|date|time|copy|move|del|erase|mkdir|md|rmdir|rd|ren|rename|cls)\b/i
            const PS_ONLY = /\$|`|\{|\}|::|Get-[A-Za-z]|Set-[A-Za-z]|Write-[A-Za-z]|Select-[A-Za-z]|Where-[A-Za-z]|ForEach-[A-Za-z]|&/i
            const useCmd = isWin && CMD_FAST.test(cmd.trim()) && !PS_ONLY.test(cmd)
            const shell = isWin ? (useCmd ? 'cmd.exe' : 'powershell.exe') : '/bin/sh'
            /* 🔴 2026-11-08 实测：PowerShell 默认按**系统代码页**（中文 Windows 是 GBK）
             *   输出，我们按 UTF-8 解码 ⇒ 中文全是乱码（实测 `Write-Output "中文测试"`
             *   变成 "���Ĳ���"）。她会把乱码当结果念给主人。
             *   ⇒ 开跑前把输出编码强制成 UTF-8（这一句不影响命令本身的语义）。 */
            const wrapped = !isWin ? cmd
              : useCmd ? cmd
                : ('[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ' + cmd)
            const args = isWin
              ? (useCmd ? ['/d', '/s', '/c', wrapped] : ['-NoProfile', '-NonInteractive', '-Command', wrapped])
              : ['-c', cmd]
            const child = spawn(shell, args, {
              cwd: opt.cwd || stateDir,
              windowsHide: true,
              timeout: 20_000,
            })
            let out = ''
            let err = ''
            let done = false
            /* 🔴 cmd.exe 的输出是**系统 OEM 代码页**（中文 Windows = GBK）。
             *   实测 `chcp 65001` 对管道输出无效（echo 中文仍是乱码），
             *   而 Node 的 TextDecoder('gbk') 能正确解出来。
             *   PowerShell 那条路已经用 OutputEncoding 强制 UTF-8。 */
            const makeDec = () => {
              if (!useCmd) return new TextDecoder('utf-8')
              try { return new TextDecoder('gbk') } catch { return new TextDecoder('utf-8') }
            }
            const decOut = makeDec()
            const decErr = makeDec()
            const finish = (code) => {
              if (done) return
              done = true
              try { out += decOut.decode() } catch { }
              try { err += decErr.decode() } catch { }
              resolve({ code: Number(code) || 0, stdout: out, stderr: err })
            }
            child.stdout?.on('data', (d) => { out += decOut.decode(d, { stream: true }); if (out.length > 200_000) child.kill() })
            child.stderr?.on('data', (d) => { err += decErr.decode(d, { stream: true }); if (err.length > 50_000) child.kill() })
            child.on('error', (e) => { err += String(e?.message || e); finish(1) })
            child.on('close', (code) => finish(code))
            setTimeout(() => { try { child.kill() } catch { } finish(124) }, 22_000)
          } catch (e) { resolve({ code: 1, stdout: '', stderr: String(e?.message || e) }) }
        }),
        /* 列目录（只给名字/大小/是不是目录，不递归）。 */
        listDir: (p, opt = {}) => {
          try {
            const dir = p ? (isAbsolute(p) ? p : join(stateDir, p)) : stateDir
            const limit = Math.max(1, Math.min(500, Number(opt.limit) || 100))
            const items = readdirSync(dir, { withFileTypes: true }).slice(0, limit).map((d) => {
              let size = 0
              try { size = d.isDirectory() ? 0 : statSync(join(dir, d.name)).size } catch { }
              return { name: d.name, dir: d.isDirectory(), size }
            })
            return { ok: true, path: dir, items, count: items.length }
          } catch (e) { return { ok: false, error: String(e?.message || e) } }
        },
        /* 读文件（纯文本、截断、拒绝凭证类路径）。 */
        readFile: (p, opt = {}) => {
          try {
            const f = isAbsolute(p) ? p : join(stateDir, p)
            const bad = secretPathOf('read', { file_path: f })
            if (bad) return { ok: false, error: '那个东西不能看' }
            const max = Math.max(200, Math.min(50_000, Number(opt.maxChars) || 8000))
            const text = readFileSync(f, 'utf8').slice(0, max)
            return { ok: true, path: f, text, truncated: text.length >= max }
          } catch (e) { return { ok: false, error: String(e?.message || e) } }
        },
        /* 被白名单挡下的工具记一笔 —— 排障时能看出"她想要什么但没给她"。 */
        onDeny: (name) => { try { handsLog(`拦下  ${name}（不在白名单）`) } catch { } },
        /* 她 scope 里原本可见哪些工具（排障用；这是诊断 restrict 的关键证据）。 */
        onVisibleTools: (list) => { try { handsLog(`可见工具 ${list.length} 个：${list.slice(0, 40).join(',')}`) } catch { } },
        /* ⭐ 2026-11-08 实测：这台机器的 `web_search` 是坏的（DeepSeek 搜索端点 401），
         *   而 DSH 的 `web.searchReady()` 只查配置存在、**不验证 key** ⇒ 它返回 true。
         *   ⇒ 直接**真搜一次**（一个短词），拿到结果才算能用。
         *
         * 🔴 2026-11-08 二次修（"设计太笨"）：原来**每个任务都真搜一次**——
         *   白花一个请求 + 几百毫秒到 2 秒延迟，而结论几乎不会变。
         *   ⇒ 结果缓存 10 分钟（这也是"探测"该有的样子：验一次，用一阵）。 */
        searchReady: async () => {
          try {
            if (searchProbe.value !== null && Date.now() - searchProbe.at < 10 * 60_000) {
              return searchProbe.value
            }
            const web = ctx.get?.('web')
            let ok = false
            if (!web || typeof web.search !== 'function') {
              ok = false
            } else if (typeof web.searchReady === 'function' && !(await web.searchReady())) {
              ok = false
              handsLog('搜索不可用（web.searchReady=false）⇒ 让她走命令行')
            } else {
              const r = await web.search({ query: '天气', limit: 1 })
              ok = Boolean(r && (r.answer || (Array.isArray(r.sources) && r.sources.length)))
              if (!ok) handsLog('搜索实测无结果 ⇒ 让她走命令行')
            }
            searchProbe.value = ok
            searchProbe.at = Date.now()
            return ok
          } catch (e) {
            handsLog('搜索实测报错 ⇒ 让她走命令行：' + String(e?.message || e).slice(0, 80))
            searchProbe.value = false
            searchProbe.at = Date.now()
            return false
          }
        },
        ask: askOwner,
      })
      if (r.ok) {
        const said = String(r.say || '').trim() || personaLine('done', '好啦')
        handsState.lastSay = said
        handsLog(`完成  ${r.steps} 步  →  ${said.slice(0, 120)}`)
        try { heart?.observe?.({ type: 'task', text: text.slice(0, 160), meta: { success: true } }) } catch { }
        say(said, { reply: true })
        /* ⭐ 2026-11-10：任务结果必须进**聊天记录**（以前只 say，聊天记录里没有她做过什么）。 */
        try { pushChat('assistant', said) } catch { }
        /* ⭐ 共情：他让做的事做成了 → 她松一口气（比"任务完成"更像人）。 */
        try { onOwnerEvent({ kind: 'task.ok', confidence: 1, evidence: text.slice(0, 80) }) } catch { }
        /* ⭐ 2026-11-15：写任务档案 + 记忆指针 + 归档 DSH 任务会话。 */
        await finishTaskArchive({ ...r, say: said })
        return { ok: true, say: said, steps: r.steps }
      }
      handsState.lastError = String(r.error || 'failed')
      /* 🔴 失败/超时也必须说话 —— 不许静默。
       *   实测：90 秒超时后 activity 还是「我想想」，页面把它判成 stale（>90s）就
       *   什么都不显示 ⇒ 主人只看到她动了两下然后没下文，比"拒绝"更让人困惑。
       *   ⇒ 按原因分开说，让她承认"没做完"，而不是假装做了。 */
      const why = String(r.error || '')
      const sorry = r.cancelled
        ? (why === 'timeout'
          ? '这个有点慢…我还没弄完，等下再叫我一次好吗'
          : '这个我弄到一半停下了…')
        : (why === 'no-route'
          ? '我这边连不上脑子，暂时没法帮你做…'
          : '诶，这个我没弄成…')
      handsState.lastSay = sorry
      handsLog(`没成  ${r.steps} 步  error=${why}  →  ${sorry}`)
      try { heart?.observe?.({ type: 'task', text: text.slice(0, 160), meta: { success: false, error: why } }) } catch { }
      say(sorry, { reply: true })
      try { pushChat('assistant', sorry) } catch { }
      try { onOwnerEvent({ kind: 'task.fail', confidence: 1, evidence: text.slice(0, 80) }) } catch { }
      /* ⭐ 2026-11-15：失败也写档案（主人问「上次那个怎么没成」要答得出）。 */
      await finishTaskArchive({ ...r, say: sorry })
      return { ok: false, say: sorry, error: handsState.lastError }
    } finally {
      handsState.busy = false
    }
  }
  mood = createMood({ log })
  /* ⭐ 2026-11-08 陪伴感：关系心脏。用 getter 现取 mood/activity，构造时它们可能还没赋值。 */
  heart = createHeart({
    stateDir, vault, log,
    mood: () => { try { return mood?.state?.() || null } catch { return null } },
    activity: () => { try { return activityTracker?.state?.() || null } catch { return null } },
  })
  /* ⭐⭐ 2026-11-09 P3：慢情绪。跟 mood（场景余温）分工：
   *   mood  = 这一分钟被剧情/游戏带到什么状态（快、会回落）
   *   emotion = 她和他之间累积的心情（慢、跨天连续）—— 决定"她今天不一样"
   *   ⚠️ 只有代码能写 emotion：applyAppraisal 只收数字，LLM 的字符串标签一律丢弃。 */
  const emotion = createEmotion({ stateDir, log })
  /* ⭐ 老用户首次升级：把「认识天数 / 已有记忆条数」当作已知事实喂给她，
   *   避免一个聊了很久的人一开机被当成陌生人。只抬不降。 */
  try {
    const hs = heart ? heart.state() : null
    const memCount = (() => { try { return Number(vault.state().active) || 0 } catch { return 0 } })()
    if (hs) emotion.bootstrap({ daysKnown: Number(hs.daysKnown) || 0, memories: memCount })
  } catch { }
  /* ⭐⭐ 2026-11-10 共情层：**主人身上的事** → 她的情绪。
   *   这是这次整改的核心。以前：游戏赢了只决定"要不要大声播报"、电影感人只决定
   *   "这拍说几句"，没有一条流回情绪；她的情绪里也没有"为你"这个方向。
   *   现在：事件统一走 onOwnerEvent()，只改**数字**（维持"模型不能写状态"的铁律），
   *   同时记一条 diary event，并留下 lastOwnerEvent 给提示词/面板。
   *   ⚠️ 一局游戏不许改变关系值：只做小幅度 appraisal，trust 一律不动。 */
  const OWNER_EVENT_APPRAISAL = {
    'game.win': { valence: 0.35, dominance: 0.15, relevance: 0.9 },
    'game.lose': { valence: -0.25, stress: 0.08, relevance: 0.8 },
    'game.clutch': { valence: 0.25, arousal: 0.2, relevance: 0.9 },
    'game.boss': { threat: 0.25, arousal: 0.3, relevance: 0.8 },
    'movie.sad': { valence: -0.3, relevance: 0.7 },
    'movie.scare': { valence: -0.35, threat: 0.2, relevance: 0.8 },
    'movie.fun': { valence: 0.3, arousal: 0.25, relevance: 0.7 },
    'movie.warm': { valence: 0.3, relevance: 0.7 },
    'task.ok': { valence: 0.25, dominance: 0.1, relevance: 0.8 },
    'task.fail': { valence: -0.2, stress: 0.1, relevance: 0.8 },
    'chat.good': { valence: 0.4, arousal: 0.2, relevance: 0.9 },
    'chat.bad': { valence: -0.3, closeness: 0.04, relevance: 0.9 },
    'return': { valence: 0.2, relevance: 0.9 },
    'late_night': { stress: 0.12, relevance: 0.6 },
  }
  const OWNER_EVENT_CN = {
    'game.win': '游戏赢了', 'game.lose': '游戏输了', 'game.clutch': '险胜', 'game.boss': '遇到 Boss / 危险',
    'movie.sad': '这段电影很揪心', 'movie.scare': '这段电影有点吓人', 'movie.fun': '这段电影很好笑', 'movie.warm': '这段电影很暖',
    'task.ok': '让他交代的事做成了', 'task.fail': '让他交代的事没做成',
    'chat.good': '说了一件好事', 'chat.bad': '说了一件难过的事',
    'return': '回来了', 'late_night': '还在熬夜',
  }
  /* ⭐⭐ 2026-11-27 当天事件素材池：普通事件不再逐条写日记（那是监控腔的来源），
   *   先攒在这里，由 diarySummaryGenerate 收进素材交给模型，让她写成日记正文。
   *   · 每个 kind 短间隔只留一条（跟 ownerEventAt 的去重对齐）
   *   · 池子按天分桶，隔天自动清
   *   · 上限 40 条（两小时一部的电影 + 游戏 + 任务足够，不会爆内存） */
  const diaryEventPool = new Map()   // day -> [{at, kind, label, detail}]
  /* ⭐ 2026-11-29 主人「昨天怎么只有心事没有事件」：
     普通事件原来只进内存 diaryEventPool，进程一重启就没了，日记页时间线只剩心事。
     现在事件也落一条到 pet-diary/<day>.jsonl，但只写「看了电影/玩了游戏」这种宽标签，
     不写截图细节（避免把日记重新变成监控流水账）。 */
  const DIARY_EVENT_BROAD = {
    'game.win': '玩了一会儿游戏', 'game.lose': '玩了一会儿游戏',
    'game.clutch': '玩了一会儿游戏', 'game.boss': '玩了一会儿游戏',
    'movie.sad': '看了一段电影', 'movie.scare': '看了一段电影',
    'movie.fun': '看了一段电影', 'movie.warm': '看了一段电影',
    'task.ok': '做成了一件事', 'task.fail': '有件事没做成',
    'return': '回来了', 'late_night': '还在熬夜',
    'chat.good': '说了一件好事', 'chat.bad': '说了一件难过的事',
  }
  const recordDiaryEvent = (e = {}) => {
    try {
      const day = dayKey()
      let arr = diaryEventPool.get(day)
      if (!arr) { arr = []; diaryEventPool.set(day, arr) }
      const gapMs = String(e.kind || '').startsWith('game.') ? 45_000 : 90_000
      const detail2 = String(e.detail || '').trim()
      const prev = arr.length ? arr[arr.length - 1] : null
      if (prev && prev.kind === e.kind && Number(e.at) - Number(prev.at) < gapMs) {
        /* 同一类事件短间隔重复：更新这一条而不是追加。 */
        prev.detail = detail2 || prev.detail
        return
      }
      arr.push({ at: Number(e.at) || Date.now(), kind: String(e.kind || ''), label: String(e.label || ''), detail: detail2 })
      if (arr.length > 40) arr.splice(0, arr.length - 40)

      /* 日记页时间线要看得见事件：只写宽标签，不带截图细节。 */
      try {
        const broad = DIARY_EVENT_BROAD[String(e.kind || '')] || ''
        if (broad) {
          const ownerLabel = (() => { try { return String(activeCall().address || '').trim() || '主人' } catch { return '主人' } })()
          diaryAddTo(stateDir, ownerLabel + '今天' + broad, { kind: 'event' })
        }
      } catch { }
    } catch { }
  }

  /* ⭐ 2026-11-29 主人：「在游戏里干啥了，有记录吗」：
     游戏档案的 observations 是画面摘要，不能整份倒进日记（首条常是黑屏/文档）。
     只取 ≥0.5、排除黑屏/文档/非游戏，再按场景类别去重，最多 4 条。 */
  const GAME_OBS_CATEGORIES = [
    { re: /(看式神|查看式神|式神界面)/, label: '主界面看式神' },
    { re: /(调画质|设置界面|设置里|设置页)/, label: '设置里调画质' },
    { re: /(聊天|频道|世界频道|聊频道)/, label: '聊天频道看人聊天' },
    { re: /(战斗|副本|御魂|觉醒|结界)/, label: '副本里打怪' },
    { re: /(庭院|主界面)/, label: '庭院待着' },
  ]
  const GAME_OBS_BAD_RE = /(黑屏|加载|看不清|不是游戏场景|文档|脚本|桌面|浏览器|未播放|文字记录|弹窗)/
  const recordGameObservationEvents = (gameId, sinceAt = 0) => {
    try {
      const p = gameHub?.profileOf?.(String(gameId || ''))
      if (!p) return 0
      const since = Number(sinceAt) || 0
      const obs = (Array.isArray(p.observations) ? p.observations : [])
        .filter((o) => !since || Number(o?.at) >= since)
        .filter((o) => Number(o?.confidence) >= 0.5)
        .filter((o) => !GAME_OBS_BAD_RE.test(String(o?.summary || '')))
      const picked = []
      for (const rule of GAME_OBS_CATEGORIES) {
        const hit = obs
          .filter((o) => rule.re.test(String(o?.summary || '')))
          .sort((a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0)
            || (Number(b.at) || 0) - (Number(a.at) || 0))[0]
        if (hit) picked.push({ summary: hit.summary, label: rule.label, at: Number(hit.at) || 0 })
      }
      const ownerLabel = (() => { try { return String(activeCall().address || '').trim() || '主人' } catch { return '主人' } })()
      const gameName = String(p.name || '游戏')
      const prefix = ownerLabel + '今天在《' + gameName + '》'
      let written = 0
      for (const x of picked.slice(0, 4)) {
        const at = Number(x.at) || Date.now()
        const r = diaryAddTo(stateDir, prefix + x.label, { kind: 'event', at, day: dayKey(new Date(at)) })
        if (r?.ok) written += 1
      }
      /* 没有可用画面摘要也别让这一天回到 0 事件：至少留一条宽事件。 */
      if (!written) {
        const r = diaryAddTo(stateDir, ownerLabel + '今天玩了一会儿游戏', { kind: 'event' })
        if (r?.ok) written = 1
      }
      return written
    } catch { return 0 }
  }
  /* 给 summary 生成器用：把素材池变成「今天经历了什么」列表（带时刻）。 */
  const diaryEventPoolFor = (day) => {
    try {
      const arr = diaryEventPool.get(String(day || dayKey())) || []
      return arr.map((x) => ({
        at: Number(x.at) || 0,
        text: (x.label ? '主人' + x.label : String(x.kind || '有事发生'))
          + (x.detail ? '：' + x.detail : ''),
      }))
    } catch { return [] }
  }
  const ownerEventAt = new Map()
  const onOwnerEvent = (evt = {}) => {
    try {
      const kind = String(evt.kind || '')
      if (!kind) return null
      const nowMs = Date.now()
      /* 去重：同一件事 45~90 秒内只反应一次（游戏每 5 秒一帧，不能每帧都"赢啦"）。 */
      const gap = kind === 'late_night' ? 30 * 60_000 : (kind.startsWith('game.') ? 45_000 : 90_000)
      if (ownerEventAt.has(kind) && nowMs - ownerEventAt.get(kind) < gap) return null
      const r = mood?.ownerEvent?.({ kind, confidence: evt.confidence, evidence: evt.evidence, intensity: evt.intensity })
      if (!r || !r.ok) return null
      ownerEventAt.set(kind, nowMs)
      const ap = OWNER_EVENT_APPRAISAL[kind]
      if (ap) { try { emotion.applyAppraisal(ap) } catch { /* 情绪坏了不影响主路 */ } }
      if (kind === 'return') { try { emotion.onRelief() } catch { } }
      lastOwnerEvent = {
        kind, at: nowMs,
        label: String(r.label || ''), line: String(r.line || ''),
        evidence: String(evt.evidence || '').slice(0, 120),
      }
      /* ⭐⭐ 2026-11-27 日记改造：事件**不再逐条写日记**。
       *   以前这里每来一个事件就拼一条「主人今天这段电影很吓人：黑底中央…」
       *   写进 pet-diary/，结果一天十几条监控腔：
       *     · 情绪标签（movie.scare 等）是**代码按画面亮度硬映射**的 ⇒
       *       「黑底 logo」被误判成「有点吓人」（主人实报：明明是片头包装）
       *     · 游戏的连击数也会被标成「这段电影很好笑」（scene 判定没分清）
       *     · 模板头「主人今天这段电影…」×11，读起来不像日记像日志
       *
       *   ⇒ 现在：事件进**当天素材池**（diaryEventPool），只做三件事：
       *     ① 去重（同一 kind 短间隔内只留一条）
       *     ② 给 mood 情绪层用（这条原来就有，不动）
       *     ③ **等收尾**（看片结束/离开视频/换片/到点）时，把素材池整个交给
       *        模型，让她**用自己的口吻写一段日记**（diaryFlushEventPool）。
       *   星标/重要事件仍然即时写（保留"值得记的瞬间"），普通事件不再写。 */
      try {
        const cn = OWNER_EVENT_CN[kind] || ''
        const detail = String(evt.evidence || '').slice(0, 90)
        const important = evt.important === true || evt.star === true
          || kind === 'game.win' || kind === 'game.lose' || kind === 'game.clutch'
        if (important) {
          /* 值得记的瞬间：即时落日记（保留原有行为）。 */
          const ownerLabel = (() => { try { return String(activeCall().address || '').trim() || '主人' } catch { return '主人' } })()
          const text = cn
            ? (ownerLabel + '今天' + cn + (detail ? '：' + detail : ''))
            : String(r.line || '')
          diaryAddTo(stateDir, text.trim(), { kind: 'event' })
        } else {
          /* 普通事件：进素材池，等收尾一起写成日记段。 */
          recordDiaryEvent({ kind, label: cn || String(r.label || ''), detail, at: nowMs })
        }
      } catch { }
      /* 气泡里仍然用她的第一人称台词（这是"她替他高兴"的口吻）。 */
      try {
        if (evt.speak === true && r.line) say(r.line)
      } catch { }
      try { writeWinStateSafe() } catch { }
      log(`[owner-event] ${kind} → ${r.label}${evt.evidence ? '（' + String(evt.evidence).slice(0, 40) + '）' : ''}`)
      return r
    } catch (e) { log('[owner-event] 失败：' + String(e?.message || e)); return null }
  }
  /** 本地规则 → 结构化评价（0 token）。只判断**明显的情绪信号**，不猜。 */
  const appraiseChat = (text) => {
    const t = String(text || '')
    const a = {}
    if (/(累|困|熬夜|加班|好忙|忙死|压力大|撑不住|难受|不舒服|头疼|生病)/.test(t)) {
      a.stress = 0.12; a.valence = -0.15; a.closeness = 0.03
    }
    if (/(难过|伤心|想哭|委屈|孤单|害怕|焦虑|烦死|崩溃|绝望)/.test(t)) {
      a.valence = -0.35; a.arousal = 0.15; a.closeness = 0.06
    }
    if (/(开心|高兴|太好了|哈哈|笑死|爽|棒|喜欢|爱你|想你)/.test(t)) {
      a.valence = 0.3; a.arousal = 0.12
    }
    if (/(谢谢|谢谢你|辛苦|有你真好|抱抱)/.test(t)) {
      a.trust = 0.06; a.closeness = 0.08; a.valence = 0.15
    }
    if (/(滚|闭嘴|烦不烦|讨厌你|笨死|没用|废物|别烦我)/.test(t)) {
      a.trust = -0.15; a.stress = 0.2; a.valence = -0.4
    }
    if (/(对不起|抱歉|我错了|别生气|原谅我|哄你)/.test(t)) {
      a.trust = 0.05; a.stress = -0.08; a.valence = 0.15
    }
    return a
  }
  /* ⭐ 2026-11-10：聊天里的"报喜 / 报忧"也要变成**为他**的情绪，
     不能只当成一句普通闲聊（以前她只会"自己心情好一点"，不会"替他高兴"）。 */
  const OWNER_NEWS_BAD_RE = /(被骂|搞砸|失败|输了|分手|挂科|没通过|被拒|裁员|被裁|丢工作|搞坏了|白干了)/i
  const OWNER_NEWS_GOOD_RE = /(升职|加薪|考上|考过|通过了|中奖|赢了|夺冠|脱单|拿到offer|搞定|做成了|成功了|涨工资)/i
  const ownerNewsOf = (text) => {
    const t = String(text || '')
    if (OWNER_NEWS_BAD_RE.test(t)) return 'chat.bad'
    if (OWNER_NEWS_GOOD_RE.test(t)) return 'chat.good'
    return ''
  }
  const companion = createCompanion({
    log, say,
    persona: () => cfg.petPersona,
    mode: () => String(cfg.petCompanion || 'off'),
    pluginDir,
    observeSec: Math.max(8, Number(cfg.petObserveSec) || 20),
    dmMinSec: Math.max(10, Number(cfg.petDmMinSec) || 30),
    dmMaxSec: Math.max(20, Number(cfg.petDmMaxSec) || 90),
    stateDir,
    tasksBusy: () => tasks.health().busy,
    onBoard: () => writeWinStateSafe(),
    /* 场景一变就把"在干什么"喂给情绪状态机（恐怖/阅读/音乐都能带起来）。 */
    onScene: (x) => { try { mood.observe(x) } catch { } },
    /* 主动弹幕也带情绪：全屏弹幕页据此变色、变字号、换出现方式。 */
    moodState: () => { try { return mood.state() } catch { return null } },
    heart,
  })
  /* ── 视觉授权的**专属存储**（治"被别的写入方抹掉"的病根）──────────
   *  只有 /pet/vision/config 这一个口子能写 vision-settings.json；
   *  其它任何 saveCfg 都碰不到它。cfgForVision() 把它盖在主配置上面，
   *  vision / perceiver 读到的永远是权威值。 */
  const visionCfgFile = join(stateDir, 'vision-settings.json')
  /* ⭐ 2026-11-11：视觉模型下拉的选项缓存（列一遍模型要逐个查能力，10 分钟内复用）。 */
  let visionModelsCache = { at: 0, data: null }
  /* 0 = 不限制（游戏专区里的预算按钮可设）；未配置/非法才回退默认值。 */
  const visionBudgetNum = (v, def, max) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : def
  }
  const readVisionStore = () => {
    const d = readJson(visionCfgFile, {}) || {}
    return {
      petVisionOn: Boolean(d.on),
      petVisionScenes: String(d.scenes ?? '*').slice(0, 200),
      petVisionPerHour: visionBudgetNum(d.perHour, 20, 5000),
      petVisionPerDay: visionBudgetNum(d.perDay, 200, 50000),
      /* ⭐ 2026-11-11 主人：视觉模型不要跟着当前对话模型乱切。
       *  形如 "provider/model"（例：provider-a/fast-vision）。
       *  空 = 跟随当前会话模型（旧行为）。 */
      petVisionModel: String(d.model || '').trim().slice(0, 120),
    }
  }
  const writeVisionStore = (patch = {}) => {
    const cur = readVisionStore()
    const next = {
      on: typeof patch.on === 'boolean' ? patch.on : cur.petVisionOn,
      scenes: typeof patch.scenes === 'string' && patch.scenes.trim()
        ? patch.scenes.trim().slice(0, 200) : cur.petVisionScenes,
      perHour: patch.perHour !== undefined ? visionBudgetNum(patch.perHour, 20, 5000) : cur.petVisionPerHour,
      perDay: patch.perDay !== undefined ? visionBudgetNum(patch.perDay, 200, 50000) : cur.petVisionPerDay,
      model: patch.model !== undefined ? String(patch.model || '').trim().slice(0, 120) : cur.petVisionModel,
    }
    /* 🔴 2026-11-07：写不进就**抛**，让路由如实回话（以前是静默的 ⇒
     *   主人看着"已保存"，重启后视觉授权没了）。 */
    if (!writeJson(visionCfgFile, next)) {
      throw new Error(`视觉设置没能存到磁盘（${lastWriteError || '未知原因'}）—— 可能是磁盘满了或家目录没有写权限`)
    }
    return next
  }
  /* ── 语音输出设置（独立存储；API Key 不进 config.json / 不进日志）──
   *  跟 vision-settings.json 同一个理由：saveCfg 整份重写会抹掉别的开关。 */
  const voiceCfgFile = join(stateDir, 'voice-settings.json')
  /* ⭐ 2026-11-07 主人：「语音要有微软、第三方接入（网站+本地）、可以获取模型」。
   *   edge = 微软免 Key；openai-compatible = 第三方在线；local = 本地服务（可不填 Key）。 */
  const VOICE_PROVIDERS = ['edge', 'openai-compatible', 'local']
  const safeVoiceId = (v, provider) => {
    const s = String(v ?? '').trim().slice(0, 80)
    if (provider === 'edge') return pickVoice(s || DEFAULT_VOICE)
    if (!s) return 'alloy'
    return /^[A-Za-z0-9._:/-]{1,80}$/.test(s) ? s : 'alloy'
  }
  const readVoiceStore = () => {
    const d = readJson(voiceCfgFile, {}) || {}
    const provider = VOICE_PROVIDERS.includes(String(d.provider || '')) ? String(d.provider) : 'edge'
    return {
      provider,
      voice: safeVoiceId(d.voice, provider),
      language: String(d.language || 'zh-CN').trim().slice(0, 20) || 'zh-CN',
      rate: String(d.rate || '').trim().slice(0, 8),
      pitch: String(d.pitch || '').trim().slice(0, 8),
      apiBase: String(d.apiBase || '').trim().slice(0, 500),
      model: String(d.model || 'tts-1').trim().slice(0, 80) || 'tts-1',
      apiKey: String(d.apiKey || '').trim().slice(0, 500),
      systemVoice: safeVoiceId(d.systemVoice || (provider === 'edge' ? SYSTEM_VOICE : d.voice || 'alloy'), provider),
    }
  }
  const writeVoiceStore = (patch = {}) => {
    const cur = readVoiceStore()
    const provider = VOICE_PROVIDERS.includes(String(patch.provider || '')) ? String(patch.provider) : cur.provider
    const next = {
      provider,
      voice: patch.voice !== undefined ? safeVoiceId(patch.voice, provider) : safeVoiceId(cur.voice, provider),
      language: patch.language !== undefined ? String(patch.language || '').trim().slice(0, 20) || 'zh-CN' : cur.language,
      rate: patch.rate !== undefined ? String(patch.rate || '').trim().slice(0, 8) : cur.rate,
      pitch: patch.pitch !== undefined ? String(patch.pitch || '').trim().slice(0, 8) : cur.pitch,
      apiBase: patch.apiBase !== undefined ? String(patch.apiBase || '').trim().slice(0, 500) : cur.apiBase,
      model: patch.model !== undefined ? String(patch.model || '').trim().slice(0, 80) || 'tts-1' : cur.model,
      /* 空字符串 = 保留原 Key；要清空必须明确 clearKey:true，避免表单空值误删。 */
      apiKey: patch.clearKey === true ? '' : (patch.apiKey !== undefined && String(patch.apiKey).trim() ? String(patch.apiKey).trim().slice(0, 500) : cur.apiKey),
      systemVoice: patch.systemVoice !== undefined ? safeVoiceId(patch.systemVoice, provider) : safeVoiceId(cur.systemVoice, provider),
    }
    /* 🔴 2026-11-07：同上，写不进就抛，别让主人以为存上了。 */
    if (!writeJson(voiceCfgFile, next)) {
      throw new Error(`语音设置没能存到磁盘（${lastWriteError || '未知原因'}）—— 可能是磁盘满了或家目录没有写权限`)
    }
    return next
  }
  const publicVoiceStore = () => {
    const v = readVoiceStore()
    return {
      ok: true,
      provider: v.provider,
      voice: v.voice,
      language: v.language,
      rate: v.rate,
      pitch: v.pitch,
      apiBase: v.apiBase,
      model: v.model,
      systemVoice: v.systemVoice,
      hasKey: Boolean(v.apiKey),
      maskedKey: v.apiKey ? (v.apiKey.length <= 8 ? '••••' : v.apiKey.slice(0, 3) + '…' + v.apiKey.slice(-4)) : '',
      voices: CN_VOICES.map((x) => ({ id: x.id, name: x.name, tag: x.tag })),
      providers: [
        { id: 'edge', label: '微软语音（免 Key，默认）' },
        { id: 'openai-compatible', label: '第三方在线（OpenAI 兼容，需 Key）' },
        { id: 'local', label: '本地服务（GPT-SoVITS / ChatTTS 等）' },
      ],
    }
  }
  /** vision / perceiver 用的配置视图：主配置 + 视觉专属存储（后者优先）
   *  🔴 2026-11-05 审计：这里曾经在 gameHub.liveOn()/guideOn() 时把
   *     petVisionOn 强制改成 true —— 结果是「看屏幕」关不掉。
   *     现在删除这段强制覆盖：视觉权限只认 vision-settings.json 的 on，
   *     游戏/电影功能开关只是**消费**权限，永远不能反向打开它。 */
  let gameHub = null
  /** 游戏真在前台：通用活动/气泡/语音让路，只保留游戏链路自己的字幕。 */
  const gameForeground = () => {
    try { return Boolean(gameHub && gameHub._S && gameHub._S.fgScene && gameHub._S.fgScene.kind === 'game') } catch { return false }
  }
  /* ⭐ 2026-11-12：启动弹幕的内容档案（本地冷启动 + 首次后台搜索缓存）。 */
  let launchCueStore = null
  /* ⭐ 2026-11-29：按本次游戏会话筛 observations，避免退出时把以前几天的
     旧画面摘要重复写进今天的日记。profileId -> 本次启动时间。 */
  const gameSessionStarts = new Map()
  /** ⭐ 2026-11-03 电影专区（陪看）：抽帧索引 + 提前知道 + 陪看互动 */
  let movieHub = null
  /* 电影后台只在桌宠可见时跑；退出/隐藏 → stopMovieBackground()，叫她回来 → start。 */
  let movieBackgroundOn = false
  const movieBackgroundVisible = () => Boolean(cfg.petOn) && !existsSync(hideFile)
  /* 窗口 watcher 的只读状态（/pet/activity/state 排障用，避免 TDZ）。 */
  let windowWatchState = null
  /* 电影智能弹幕自动打开全屏层时记住原模式；离开视频必须还回去，
   * 否则全屏弹幕会留在 DSH 界面上继续飘。 */
  let movieDanmakuAutoOn = false
  let movieDanmakuPrevMode = 'off'
  const cfgVision = () => ({ ...cfg, ...readVisionStore() })

  /* ── V2 真视觉（2026-10-30）：她真正的眼睛 ──────────────────────────
   *  与陪伴系统的分工：companion 负责"什么时候该看"（模式/节奏/事件），
   *  vision 只负责"怎么看"（抓屏→附件→图片块→结构化输出→记账）。
   *  ⇒ vision 不知道人格、不知道弹幕；companion/面板只调 vision.look()。
   *  ⚠️ llm / attachments 必须**每次现取**（ctx.get），不能构造时取一次：
   *     插件热重载时服务可能还没挂上，取一次会永远拿到 null。 */
  /* ⭐ 2026-11-11：固定视觉模型"用不了"的计数与说明。
   *   主人选了固定模型之后，如果它连续失败（没这个模型/不吃图/空回），
   *   **不能就这么让她瞎着** —— 降到"跟随当前对话"，但必须让面板能看见原因。
   *   绝不静默切换：切换这件事本身要写在 fallbackNotice 里给人看。 */
  let visionFixedFail = 0
  let visionFallbackNotice = ''
  let visionLastFail = null
  /* ⭐ 2026-11-11：把面板存的 "provider/model" 拆回 {provider, model}。
   *   🔴 这里踩过：model id 自己也可能带 `/`（例 `vendor/deep-model`），
   *     用 `lastIndexOf('/')` 会切出 provider=`provider-a/vendor`（不存在）⇒ 直接 route-unknown。
   *   ⇒ 必须拿本机 provider 列表做**最长前缀匹配**，匹配不到才退回 lastIndexOf。 */
  const splitVisionRoute = (id) => {
    const s = String(id || '').trim()
    if (!s) return null
    let providers = []
    try {
      const llm = ctx.get?.('llm')
      providers = (llm?.listProviders?.() || []).map((p) => String(p?.id || '')).filter(Boolean)
    } catch { providers = [] }
    /* 最长优先：`provider-a/vendor` 比 `provider-a` 更具体 */
    const hit = providers
      .filter((pid) => s.startsWith(pid + '/'))
      .sort((a, b) => b.length - a.length)[0]
    if (hit) {
      const model = s.slice(hit.length + 1)
      if (model) return { provider: hit, model }
    }
    const i = s.lastIndexOf('/')
    if (i > 0) return { provider: s.slice(0, i), model: s.slice(i + 1) }
    return null
  }
  const visionCore = createVision({
    log,
    stateDir,
    pluginDir,
    cfg: () => cfgVision(),
    getLlm: () => { try { return ctx.get?.('llm') ?? null } catch { return null } },
    getAttachments: () => { try { return ctx.get?.('attachments') ?? null } catch { return null } },
    routeOf: (opts) => {
      try {
        /* ⭐ 2026-11-21 主人：「游戏专区里的游戏看图模型这个选项有点多余了，删除」
         *   ⇒ 游戏不再有单独的看图模型，统一跟随「看屏幕」的视觉模型。
         *   opts 保留给 vision-core 的其它场景判断，不参与这里的路由。 */
        void opts
        /* ⭐ 2026-11-11：视觉模型可以单独指定；留空才跟随当前对话模型。
         *   固定模型连续两次用不了 ⇒ 这一次先跟随会话（有眼睛比"守住设置"重要）。 */
        const custom = readVisionStore().petVisionModel
        if (custom && visionFixedFail < 2) {
          const r = splitVisionRoute(custom)
          if (r) return r
        }
        return pickRoute()?.route ?? null
      } catch { return null }
    },
    persona: () => cfg.petPersona,
    /* 她自己的当前名字：视觉系统用来自我识别，不靠模型猜画面里的路人。 */
    selfName: () => {
      try { return String(loadPersona(cfg.petPersona)?.name || '小鱼').trim() || '小鱼' } catch { return '小鱼' }
    },
    /* 面板的手动「看一眼」不经过 perceiver，也必须知道她是谁、当前穿什么形象。 */
    personaBrief: () => {
      try {
        const P = loadPersona(cfg.petPersona) || {}
        const name = String(P?.name || '小鱼').trim()
        const style = String(P?.chat_style || '').trim()
        const skin = activeSkinName()
        return [name, skin ? `当前形象：${skin}` : '', style ? `说话方式：${style}` : '']
          .filter(Boolean).join('，')
      } catch { return '' }
    },
  })
  /* 包一层：只为了**记录失败是什么模型、连续失败几次**（vision 内部不关心路由策略）。
   *   其余行为原样透传 —— 不改变任何决策。 */
  const VISION_ROUTE_FAILS = ['route-unknown', 'route-no-image', 'no-route', 'model-error', 'empty-reply']
  const vision = {
    ...visionCore,
    async look(o = {}) {
      const r = await visionCore.look(o)
      try {
        const fixed = readVisionStore().petVisionModel
        if (r && r.ok) {
          visionFixedFail = 0
          visionFallbackNotice = ''
        } else if (r && VISION_ROUTE_FAILS.includes(String(r.code || ''))) {
          visionLastFail = {
            at: Date.now(), code: String(r.code || ''), route: String(r.route || ''),
            error: String(r.error || '').slice(0, 200), attempt: Number(r.attempt) || 0,
          }
          if (fixed) {
            visionFixedFail++
            if (visionFixedFail >= 2 && !visionFallbackNotice) {
              visionFallbackNotice = `固定的视觉模型 ${fixed} 连续 ${visionFixedFail} 次用不了（${r.code}），`
                + '她暂时改用「跟随当前对话」。去面板换个模型，或者点「跟随当前对话」。'
              log('[vision] ' + visionFallbackNotice)
            }
          }
        }
      } catch { /* 记账失败不许影响这一眼 */ }
      return r
    },
    state: () => {
      const base = visionCore.state()
      return {
        ...base,
        fixedFail: visionFixedFail,
        fallbackNotice: visionFallbackNotice,
        lastFail: visionLastFail,
      }
    },
  }
  /* ⭐ 2026-11-05：读当前前台窗口的可见文字（UIA 优先，本地 OCR 兜底）。
   *    权限仍只认 petVisionOn；这里不自己截整屏、不落盘、不联网。 */
  const textReader = createTextReader({ log, pluginDir })
  /* 法官小鱼：只复用 vision.look，不自己另开截屏通道。 */
  judgeEngine = createJudge({
    vision,
    log,
    now: () => Date.now(),
    visionOn: () => { try { return Boolean(readVisionStore().petVisionOn) } catch { return false } },
    /* ⭐ 2026-11-15：法庭卷宗落到 <stateDir>/pet-judge/cases.json —— 案号连续、
     *   重载插件不清零，面板能看到「已审 N 庭 + 最近几庭」。 */
    stateDir,
  })

  /* ── V2 三层地基：场景身份 / 适配器 / 出口仲裁 ────────────────────
   *  L1 resolver：指纹库（内置 29 条 + 可选 data/apps.json 追加）
   *  L2 registry：扫 adapters/*.mjs，一个场景一个文件，坏一个不拖垮全部
   *  L5 outlet  ：所有"她要说话"走一个门（优先级表见 lib/outlet.mjs） */
  /* 本地游戏库自动索引：主人不用确认，也不用给每款游戏手写指纹。
   * 只读 Steam 清单/安装目录；扫不到就退回内置指纹，不阻塞启动。 */
  let localGameApps = []
  try {
    localGameApps = scanGameLibraries({ log })
  } catch (e) { log('[game-library] 扫描失败（不影响内置指纹）：' + String(e?.message || e)) }
  const sceneResolver = createSceneResolver({
    log,
    appsFile: join(stateDir, 'apps.json'),
    extraApps: localGameApps,
  })
  /* 表达层：activity 只作为事实输入，最终气泡由 speechEngine 决定。
   * `say()` 负责写状态文件/语音队列；这里不直接拼 activity_state.text。 */
  speechEngine = createSpeechEngine({ log, now: () => Date.now() })
  /* 视觉场景 → 活动类型（窗口标题认不出时，用她真正看到的画面补上）。 */
  const SCENE_TO_ACTIVITY = {
    reading: 'reading', ide: 'coding', coding: 'coding', doc: 'writing',
    video: 'watching_video', music: 'listening_music', game: 'gaming',
    board: 'gaming', chat: 'chatting', web: 'browsing',
  }
  const speakActivity = (activity) => {
    try {
      if (!activity || !speechEngine || !cfg.petOn) return null
      /* ⭐ 2026-11-16 实机反馈：游戏前台时，通用活动层（桌面/旧窗口的碎碎念）不许再开口；
       *   游戏自己的话由 gameHub 的弹幕水库负责。否则会冒出「夜里还在查哪个键」这类旧场景话。 */
      if (gameForeground()) return null
      if (String(cfg.petSubtitleMode || 'normal') === 'live') return null
      /* 她刚跟主人说过话 / 刚由 judge 说过：20 秒内不给活动表达抢。 */
      if (lastSayAt > 0 && Date.now() - lastSayAt < SAY_HOLD_MS) return null
      const personaDoc = loadPersona(cfg.petPersona) || {}
      /* 法官场景交给 judgeTick；视觉没开时才用普通人格兜底。 */
      if (personaDoc.court?.enabled && ['watching_video', 'gaming'].includes(String(activity.kind))
        && (() => { try { return Boolean(readVisionStore().petVisionOn) } catch { return false } })()) {
        return null
      }
      const vision = (() => {
        try { return perceiver && perceiver.state ? perceiver.state().last : null } catch { return null }
      })()
      const visionScene = (() => {
        try { return perceiver && perceiver.state ? perceiver.state().scene : null } catch { return null }
      })()
      /* ⭐ 2026-11-11：窗口认不出（DSH 标题只写聊天主题）时，视觉知道得更清楚。
       *   `perceiver.state().scene.kind` 是 ide/video/web/...，映射成活动类型，
       *   再把视觉看到的那句作为 detail —— speechEngine 才能按“写代码/看视频”反应。 */
      const mappedKind = SCENE_TO_ACTIVITY[String(visionScene?.kind || '')]
      const act = (activity.kind === 'other' || activity.kind === 'idle') && mappedKind && vision?.activity
        ? {
            ...activity,
            kind: mappedKind,
            detail: String(vision.activity || vision.summary || activity.detail || ''),
            text: String(vision.activity || activity.text || ''),
            title: String(vision.summary || activity.title || ''),
          }
        : activity
      /* 2026-11-08 反应层 v2：碎碎念也要读记忆，但只取同场景的 2–3 条，
       * 总字数 ≤300；没有命中就是空，不强行把画像塞进每句话。 */
      const memory = (() => {
        try {
          if (cfg.petMemoryVault === false) return { items: [], text: '' }
          return vault.recallForActivity(act, { topK: 3, maxChars: 300 })
        } catch { return { items: [], text: '' } }
      })()
      const r = speechEngine.evaluate({
        activity: act,
        persona: personaDoc,
        mood: (() => { try { return mood ? mood.state() : null } catch { return null } })(),
        vision,
        memory,
        now: Date.now(),
      })
      lastSpeech = r
      /* ⭐⭐ 2026-11-11 主人：「低频陪伴得智能判断，不是固定频率」。
       *   表达层已经算好这一刻的"开口机会"（0–1），这里交给**关系心脏**做闸：
       *     · 安静时段（23:30–08:00）、每小时的量、同类消息的间隔 —— 由它管
       *     · 机会 ≥0.9（等审批/出错/你刚说完话这种）允许破例，不会被预算憋死
       *   被闸挡下的话**不丢**：攒着（最多 10 分钟、按 3 分钟半衰），
       *   等闸一开再说 —— 这就是"等你忙完再跟你说"，也是活人的样子。 */
      const urgency = r && Number.isFinite(Number(r.urgency)) ? Number(r.urgency) : 0
      /* ⭐ 2026-11-11 B3：深夜“人在不在”的判断统一收进 heart.shouldSpeak()
       *   （它自己拿 activity 的 idleMs/播放器状态）。这里不再重复一份补偿逻辑，
       *   否则 companion / game / 重连问候那几条出口又会跟这里算出不同结果。 */
      const gateFor = (u) => {
        try {
          return heart ? heart.shouldSpeak({ kind: 'observe', urgency: u }) : null
        } catch { return null }
      }
      if (r && r.speak) {
        const gate = gateFor(urgency)
        if (gate && gate.ok === false) {
          pendingActivityLine = { text: r.line, at: Date.now(), urgency }
          lastSpeech = { ...r, speak: false, held: String(gate.reason || 'gate') }
          log(`[speech] 攒着说（${gate.reason}，机会 ${urgency.toFixed(2)}）：${r.line}`)
          return lastSpeech
        }
        say(r.line, { source: 'screen' })
        try { heart?.markSpoke?.('observe') } catch { /* 记账失败不影响说话 */ }
        /* 她平时也要有弹幕：这是“真实观察/人格化表达”，不是预设池，
         * 所以即使主人关了预设弹幕，也允许进入弹幕队列。 */
        try {
          if (String(cfg.petDanmakuMode || 'off') !== 'off') companion.queueDmForce(r.line, 'activity')
        } catch { /* 弹幕队列失败不影响气泡 */ }
        return r
      }
      /* 这一拍没话说 ⇒ 看看有没有攒着的高机会话，闸开了就说出来。
       * 半衰：每过 3 分钟机会打四折；过了 10 分钟就忘掉（久了再说像诈尸）。 */
      if (pendingActivityLine) {
        const age = Date.now() - pendingActivityLine.at
        const decayed = pendingActivityLine.urgency * Math.pow(0.6, age / (3 * 60_000))
        if (age > 10 * 60_000 || decayed < 0.45) {
          pendingActivityLine = null
        } else {
          const gate = gateFor(decayed)
          if (!gate || gate.ok !== false) {
            const line = pendingActivityLine.text
            pendingActivityLine = null
            say(line, { source: 'screen' })
            try { heart?.markSpoke?.('observe') } catch { }
            try {
              if (String(cfg.petDanmakuMode || 'off') !== 'off') companion.queueDmForce(line, 'activity')
            } catch { }
            lastSpeech = {
              speak: true, intent: 'pending', line, reason: 'pending-said',
              emotion: 'warm', expression: '', at: Date.now(), urgency: decayed,
            }
            log(`[speech] 攒着的那句说出来了（机会 ${decayed.toFixed(2)}）：${line}`)
            return lastSpeech
          }
        }
      }
      return r
    } catch (e) {
      log('[speech] 表达失败（已兜住）：' + String(e?.message || e))
      return null
    }
  }
  /* 活动理解：只吃窗口 watcher 的廉价信号；规则优先，不调模型。
   * onChange 先走表达层，再重写状态文件，让 500ms 快通道把话推到气泡。 */
  /* ⭐ 2026-11-11 A2：窗口切换的即时看（1.2 秒防抖）——只认前台窗口变化，
   *   不认文案细节抖动；定时器一次，避免连续切换时连开多次视觉。 */
  let lastFgKey = ''
  let lastActivityKind = ''
  let fastLookTimer = 0
  activityTracker = createActivityTracker({
    stateDir,
    log,
    onChange: (st) => {
      try { speakActivity(st) } catch { /* 表达失败不影响观察 */ }
      /* ⭐ 2026-11-29：普通用电脑/看网页也进日记。
       * 活动状态只活在 activity/ 观测里，日记生成器不读那条线（collectDayMaterials
       * 只收 pet-diary / pet-thoughts / chat / hands / call）。这里在活动切换时抄一条
       * **宽标签**进 pet-diary，让它作为 event 进日记；不写 title/url，防止隐私泄露。
       * diaryAdd 同一天同一句会去重，所以不会因为来回切窗口刷屏。 */
      try {
        const label = {
          watching_video: '看了一会儿视频',
          browsing: '上了一会儿网',
          reading: '看了一会儿小说',
          coding: '写了一会儿代码',
          writing: '写了一会儿文档',
          gaming: '玩了一会儿游戏',
          listening_music: '听了一会儿音乐',
          chatting: '聊了一会儿天',
          ai_work: '在电脑前忙了一会儿',
        }[String(st && st.kind || '')]
        if (label) diaryAdd('主人今天' + label, { kind: 'event' })
      } catch { /* 活动进日记是附加信息，失败不影响观察 */ }
      try { writeWinStateSafe() } catch { /* 写不进不影响观察 */ }
      try {
        const kind = String(st && st.kind || '')
        const prevKind = lastActivityKind
        lastActivityKind = kind
        const fgKey = `${String(st && st.app || '')}|${String(st && st.title || '')}`
        const becameActive = ['away', 'idle', 'other'].includes(prevKind)
          && !['away', 'idle'].includes(kind)
        /* 窗口/应用变了，或刚从离开/发呆里回来 ⇒ 1.2 秒内马上去看一眼。
         * 后者是关键：人突然开始用电脑时，窗口可能还是同一个，不能只靠 fgKey。 */
        if ((fgKey !== '|' && fgKey !== lastFgKey) || becameActive) {
          lastFgKey = fgKey
          clearTimeout(fastLookTimer)
          fastLookTimer = setTimeout(() => {
            try { if (perceiver) perceiver.tick({ fast: true }) } catch { /* 即时看失败不拖死观察 */ }
          }, 1200)
        }
      } catch { /* 窗口键算不出来不影响观察 */ }
    },
  })
  ctx.effect?.(() => () => clearTimeout(fastLookTimer), 'deskpet: fast look debounce')
  /* ⭐⭐ 2026-11-10 Phase 0：恢复原设计「像活人一样说话」。
   *  原设计只在 onChange（场景切换）时给 speechEngine 一次机会；如果主人在同一场景待很久，
   *  或者读长文没有输入，她就再也不会开口 —— 主人体感就是“越做越哑、越做越像复读机”。
   *  ⇒ 加一条 25 秒慢心跳：把当前活动再交给 speechEngine 评估一次。
   *    说不说、多久说一次仍由 speechEngine 的意图/冷却/沉默规则决定，这里不硬催。
   *  ⚠️ 页面不再直接念 activity_state.text；这一条是活动说话的唯一入口。 */
  const activitySpeechTimer = setInterval(() => {
    try {
      if (!movieBackgroundVisible()) return
      const a = activityTracker ? activityTracker.state() : null
      if (!a || a.kind === 'away' || a.kind === 'idle') return
      speakActivity(a)
    } catch { /* 表达失败不影响观察 */ }
  }, 25_000)
  ctx.effect?.(() => () => clearInterval(activitySpeechTimer), 'deskpet: activity speech heartbeat')
  const adapters = createAdapterRegistry({ dir: join(pluginDir, 'adapters'), log })
  adapters.load().then((r) => {
    log(`[adapter] 加载完成：${r.loaded} 个可用，${r.broken} 个有问题`)
  }).catch((e) => log('[adapter] 加载异常：' + String(e?.message || e)))

  const outlet = createOutlet({
    log,
    say,
    /* 🔴 2026-11-11：必须**如实返回** queueDm 的结果 —— 出口靠它判断"真的投出去了吗"。
     *   以前这里 swallow 掉返回值，companion 拒收（陪伴模式=off）时出口照样报成功，
     *   结果 19 条"说过的话"一句都没上屏，日志里却全是 said。
     * ⭐ 用 queueDmForce：**弹幕开关是 petDanmakuMode，不是陪伴模式**。
     *   "陪伴模式=off" 的意思是"别自动找话题搭话"，不是"她的弹幕不许显示"。
     *   跟 speakActivity 用 force 是同一个口径 —— 否则主人明明开了弹幕，
     *   屏幕上却一条都不飘（真机 outletMirror=false 就是这么来的）。 */
    queueDm: (text, kind) => {
      try { return companion.queueDmForce(text, kind) !== false } catch { return false }
    },
    danmakuOn: () => String(cfg.petDanmakuMode || 'off') !== 'off',
    /* ⚠️ 宿主侧拿不到"页面正在播语音"这个状态（那是 WebView 里的）。
     *    这里如实返回 false，不做假判断 —— 真正的打断规则等页面回报再做。 */
    voiceBusy: () => false,
    /* 主人点了"别吵"（点桌宠 = 静默 2 分钟）时只有 danger 能过 */
    quiet: () => { try { return Boolean(companion.state()?.quiet) } catch { return false } },
  })

  /* ── 反馈学习：她的"被嫌弃记分板" ─────────────────────────────
   *  两个现成的信号，不用主人多按任何按钮：
   *    负反馈 = 她刚开口 60 秒内主人点了她（/pet/task/interrupt）
   *    正反馈 = 主人主动跟她说话（/pet/chat）
   *  连续被嫌弃 ⇒ 看片间隔拉长（最高 2.5 倍）+ 开口门槛 0.5→0.65；
   *  主人愿意聊 ⇒ 回基线。原始记录在 feedback.jsonl，可查可删。
   *  ⭐ 每次有了结局（bad/good）都喂给记忆的互动画像 —— 按**场景类型**攒，
   *     这是"主人不喜欢我看聊天、喜欢我陪看片"这类结论的**证据来源**。 */
  const feedback = createFeedback({
    log, stateDir,
    onVerdict: (verdict, entry) => {
      try {
        const kind = String(entry?.sceneKey || '').split(':')[0] || 'other'
        /* ⚠️ 走 vault 的门面，不直连场景层（"唯一入口"才不是一句空话）。 */
        vault.learnSceneInteraction(verdict, kind)
      } catch { /* 画像记不上不影响主流程 */ }
    },
  })

  /* ── 统一记忆（L3）：连续上下文 / 跨会话 / 认识过的软件 ───────────
   *  perceiver 每次看完都会 recordLook；下次再看同一个场景，
   *  她带着"之前发生过什么"去看 —— 不再把每张截图当孤立问答。 */
  const memory = createMemory({ log, stateDir })
  /* ⭐ 2026-11-08 P1：把场景观察层挂到 vault 下面 —— vault 是唯一记忆入口，
   *   场景里攒下的稳定事实会晋升成 atom（能被 recall / recallForActivity 召回）。 */
  try { vault.attachSceneStore(memory) } catch { }
  try {
    const sc = vault.state().scenes || {}
    log(`[memory] 场景 ${sc.scenes} 个 / 认识的应用 ${sc.apps} 个`)
  } catch { }

  /* ── HUD 级测量：抓一块屏幕区域，量颜色构成 ──────────────────────
   *  这是**算出来的**数据（像素比例），不是模型猜的 —— 所以可以验证
   *  （tools/hud-read-test.ps1 用合成图验证过分类精度）。
   *  ⚠️ 它**不知道**"红色=血量"；那个映射要真机标定，没标定只报比例。 */
  const hudRead = (region) => new Promise((resolve) => {
    const reg = String(region || '').trim()
    if (!/^\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+\s*$/.test(reg)) return resolve(null)
    const script = join(pluginDir, 'tools', 'hud-read.ps1')
    if (!existsSync(script)) return resolve(null)
    const hudDir = join(stateDir, 'hud')
    let ps
    try {
      ps = spawn('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
        '-Region', reg, '-OutDir', hudDir,
      ], { windowsHide: true })
    } catch { return resolve(null) }
    let out = ''
    const killer = setTimeout(() => { try { ps.kill() } catch { } }, 20000)
    ps.stdout?.on?.('data', (c) => { out += c })
    ps.on?.('error', () => { clearTimeout(killer); resolve(null) })
    ps.on?.('close', () => {
      clearTimeout(killer)
      const line = String(out || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop() || ''
      try {
        const j = JSON.parse(line)
        resolve(j && j.ok ? j : null)
      } catch { resolve(null) }
    })
  })

  /* ⭐ 长活动的连贯摘要（T1 文本调用，每 5 次观察一次）：
   *  把"旧摘要 + 最近几眼"压成一句话 —— 她对"这件事进行到哪了"的记忆
   *  从"拼接三条"升级成"一段连贯的叙述"。失败就保留旧摘要。 */
  const summarizeActivity = ({ narrative, facts, recent, activity }) => new Promise((resolve) => {
    const got = (() => { try { return pickRoute() } catch { return null } })()
    if (!got) return resolve(null)
    const lines = []
    if (narrative) lines.push('【之前的摘要】' + narrative)
    if (activity) lines.push('【主人在做】' + activity)
    if (Array.isArray(recent) && recent.length) lines.push('【最近的画面】' + recent.join('；'))
    if (Array.isArray(facts) && facts.length) lines.push('【记录过】' + facts.join('；'))
    if (lines.length < 2) return resolve(null)
    let out = ''
    ;(async () => {
      try {
        const it = got.llm.stream({
          provider: got.route.provider, model: got.route.model,
          system: '你把一段桌面观察史压成一句连贯的中文活动摘要（不超过 80 字）。'
            + '只保留进行中的任务、重要变化和当前状态；去掉重复、去掉猜测。'
            + '只输出这一句话，不要任何解释、不要引号。',
          messages: [{ role: 'user', content: [{ type: 'text', text: lines.join('\n') }] }],
          maxTokens: 160, temperature: 0.3,
        })
        for await (const c of it) {
          if (c?.type === 'text-delta') out += c.text || ''
          else if (c?.type === 'finish' && c.reason?.kind === 'error') { resolve(null); return }
        }
        out = String(out || '').trim().replace(/^["「『]+|["」』]+$/g, '')
        resolve(out && out.length > 4 ? out.slice(0, 160) : null)
      } catch { resolve(null) }
    })()
  })

  /* ── V2 感知与决策：她**自己**判断什么时候该看、该不该开口 ──────────
   *  ⚠️ 两条节奏：
   *    · 60 秒一次**完整**观察（pwsh 读窗口 + 缩略图指标，约 0.7s）——抓画面剧变；
   *    · 15 秒一次**快路径**（复用 activityTracker 的状态，不 spawn 进程）——
   *      保证活跃时 30 秒的看屏节奏能真的落地（60 秒定时器做不到 30 秒）。
   *    真正花 token 的视觉调用仍由 decideLook() 决定（场景变了/剧变/到点）。 */
  perceiver = createPerceiver({
    log,
    pluginDir,
    stateDir,
    cfg: () => cfgVision(),
    vision,
    /* ⭐ 2026-11-11 A2：看屏节奏要跟“主人此刻在不在用电脑”走 ——
     *   直接复用活动状态机的同一份状态（不另抓一次屏）。 */
    activity: () => { try { return activityTracker ? activityTracker.state() : null } catch { return null } },
    readText: (opt) => textReader.readText(opt),
    resolver: sceneResolver,
    registry: adapters,
    outlet,
    /* 反馈学习：开口记一笔；主人点她（interrupt）记负反馈；主人主动聊天记正反馈 */
    feedback,
    /* 统一记忆：连续上下文 / 跨会话 / 认识过的软件
     * ⭐ 2026-11-08 P1：改走 vault 的统一门面 —— 场景观察层挂在 vault 下面，
     *   上层不再直接 import pet-memory（两个脑子合成一个入口）。
     *   接口名保持不变，perceiver 内部一行没改。 */
    memory: {
      getSceneBrief: (k, o) => vault.sceneBrief(k, o),
      recordLook: (k, l) => vault.recordSceneLook(k, l),
      noteApp: (p, t, w) => vault.noteSceneApp(p, t, w),
      getApp: (p, t) => vault.sceneApp(p, t),
      getThread: (k, o) => vault.sceneThread(k, o),
      setNarrative: (k, s) => vault.setSceneNarrative(k, s),
      shouldSummarize: (k, n) => vault.shouldSummarizeScene(k, n),
      learnInteraction: (v, k) => vault.learnSceneInteraction(v, k),
      getTraits: () => vault.sceneTraits(),
      state: () => vault.state().scenes,
    },
    /* ⭐ 长活动摘要的压缩器（文本模型，每 5 次观察一次） */
    summarize: (arg) => summarizeActivity(arg),
    /* 人格影响**判断**（不只是文本）：chattiness 决定爱不爱开口、看多勤 */
    personaMind: () => { try { return personas()?.mind || null } catch { return null } },
    /* 人格影响表达：她看图后那句话必须是**当前人格**在说（换人格=换人） */
    personaBrief: () => {
      try {
        const P = personas()
        const name = String(P?.name || '小鱼').trim()
        const style = String(P?.chat_style || '').trim()
        const skin = activeSkinName()
        return [name, skin ? `当前形象：${skin}` : '', style ? `说话方式：${style}` : '']
          .filter(Boolean).join('，')
      } catch { return '' }
    },
    /* ⭐ 2026-11-07：情绪状态机（看小说/听音乐/看片时的情绪余温）。 */
    mood,
    /* 让"她这会儿怎么说"也跟着情绪走：恐怖时话短、兴奋时话快。 */
    moodHint: () => {
      try {
        const s = mood.state()
        const label = s && s.style && s.style.label
        if (!label || s.label === 'neutral') return ''
        return `\n【你现在的情绪】${label}。说话短一点，语气跟这个情绪一致，别装没事。`
      } catch { return '' }
    },
    /* HUD 级测量工具：抓一块屏幕区域，量它的颜色构成（**算出来的**）。
     *   交给适配器自己用 —— 例：《饥荒》适配器量 HUD 那块。
     *   ⚠️ 它只报比例，不翻译成"血量 62%"（没标定就不许编）。 */
    hudRead: (region) => hudRead(region),
    /* 兜底：没有 outlet 时的老路径（理论上不会走到） */
    onDm: (text, kind) => { try { companion.queueDm(text, kind) } catch { } },
  })
  const perceiveTimer = setInterval(() => { perceiver.tick() }, 60_000)
  ctx.effect?.(() => () => clearInterval(perceiveTimer), 'deskpet: perceive tick')
  /* ⭐ 2026-11-11 A2：15 秒快心跳 —— 只复用活动状态，不抓屏；到点才花视觉调用。 */
  const perceiveFastTimer = setInterval(() => { try { perceiver.tick({ fast: true }) } catch { } }, 15_000)
  ctx.effect?.(() => () => clearInterval(perceiveFastTimer), 'deskpet: perceive fast tick')

  /* ⭐⭐ 2026-11-01 阶段 1：游戏专区协调器。
   *   复用：perceiver.observe(noFrame) 读窗口 / sceneResolver 认游戏 /
   *   vision.look 看画面 / askModel 回答 / subject store 记档案 / DSH web 搜资料。
   *   ⚠️ 实时理解默认关；只有用户在面板打开游戏开关才看画面。 */
  /* ⭐ 2026-11-12：游戏启动弹幕。
   *   pet-game.mjs 只负责「这是新进程第一次进前台」；这里负责内容和计划。
   *   规则：
   *     · 开关只看 petDanmakuMode（off = 一条不放）
   *     · 出现方式沿用 petDanmakuForm（scroll/pop/fixed/mix）
   *     · 第一次先给冷启动包，后台查真实玩家内容；查到写缓存，下次直接满屏
   *     · 不新增任何用户配置 */
  const handleGameLaunch = async (evt) => {
    try {
      /* ⭐ 先记本次会话起点（即使弹幕关闭/启动库没准备好也要记）。 */
      try {
        if (evt?.profileId) gameSessionStarts.set(String(evt.profileId), Number(evt.at) || Date.now())
      } catch { }
      if (!launchCueStore || !evt || !evt.gameId) return
      const mode = String(cfg.petDanmakuMode || 'off')
      if (mode !== 'local' && mode !== 'full') return
      const form = String(cfg.petDanmakuForm || 'mix')
      const got = await launchCueStore.ensure(evt.gameId, evt.name, evt.version || '')
      const profile = got && got.profile ? got.profile : null
      if (!profile) return
      const repeat = launchCueStore.isRepeat(evt.gameId)
      const burst = buildLaunchBurst({
        gameId: evt.gameId,
        gameName: evt.name,
        mode,
        form,
        profile,
        repeat,
        hasCurrentVersion: Boolean(evt.version || profile.version),
      })
      if (!burst) return
      launchBurstState = burst
      launchCueStore.markLaunch(evt.gameId)
      writeWinStateSafe()
      log(`[launch] ${evt.name} 启动弹幕：${burst.items.length} 条 / ${burst.mode} / ${burst.form}${repeat ? '（短版）' : ''}`)
    } catch (e) {
      log('[launch] 启动弹幕失败：' + String(e?.message || e))
    }
  }

  /* ⭐⭐ 2026-11-15 游戏陪伴 V2：常驻采集 + 本地快感知（0 token）。
   *   capture 只抓游戏窗口（worker 常驻、不落盘）；fast 只在本地算事件。
   *   只挂在游戏链路，不碰视频/日常。 */
  const gameCapture = createGameCapture({ log, stateDir, pluginDir })
  const gameFast = createGameFast({ capture: gameCapture, log, now: () => Date.now() })
  /* 插件卸载/热重载时收掉常驻 worker（不然重载几次会留一堆 PowerShell）。 */
  try {
    ctx.effect?.(() => () => {
      try { gameFast.stop() } catch { }
      try { gameCapture.stop() } catch { }
    }, 'deskpet: game capture/fast stop')
  } catch { }

  gameHub = createGameHub({
    log, stateDir, pluginDir,
    /* 游戏/电影功能读视觉权限时看专属存储；petGameLookGapSec 等仍从主配置来。 */
    cfg: () => cfgVision(),
    /* ⭐ 2026-11-01 游戏字幕必须跟着当前人格走（换人格=换人）。
     *   只在这里读权威 personas/*.json，pet-game.mjs 不复制人设。 */
    persona: () => { try { return loadPersona(cfg.petPersona) || {} } catch { return {} } },
    getWeb: () => { try { return ctx.get?.('web') ?? null } catch { return null } },
    /* ⭐⭐ 2026-11-16 主人：「我的插件还需装别人的插件才能用？」
     *   ⇒ 插件自带网络腿：攻略站直连（3DM 主源 + 必应/搜狗/360 兜底），
     *      **完全不依赖宿主的 web 服务**。宿主有 web 时旧链路仍可兜底。 */
    guideSites: createGuideSites({ log, now: () => Date.now() }),
    getLlm: () => { try { return pickRoute()?.llm || null } catch { return null } },
    routeOf: () => { try { return pickRoute()?.route || null } catch { return null } },
    askModel,
    vision, perceiver, companion, sceneResolver, adapters,
    heart,
    /* ⭐ 2026-11-15 游戏陪伴 V2：常驻采集 + 本地快感知 + 情绪余温 + 游戏称呼出口。
     *   gameMood 接全局情绪状态机；applyAddress 直接走 pet-persona（不经过 humanize）。 */
    capture: gameCapture,
    fast: gameFast,
    gameMood: (input) => { try { mood.observe(input) } catch { } },
    moodState: () => { try { return mood.state() } catch { return null } },
    applyAddress: (text) => { try { return applyCallText(text, activeCall()) } catch { return String(text || '') } },
    /* ⭐ 2026-11-01 游戏陪伴：同一条文本双出口。
     *   say() 走气泡+语音（petVoice 开才有声），queueDmForce 走弹幕队列（全屏窗会取走）。
     *   force 只绕过旧「主动陪伴」的 off/passive，不绕过 silent/静音/电脑任务。 */
    say: (text) => { try { say(text) } catch { } },
    queueDm: (text, kind, meta) => { try { companion.queueDmForce(text, kind || 'game', meta) } catch { } },
    queueSpeech: (item) => { try { return speech.enqueue(item) } catch { return { ok: false, error: 'speech-queue' } } },
    quiet: () => { try { return Boolean(companion.state()?.quiet) } catch { return false } },
    /* 游戏退出/进入前台：清掉尚未被全屏页取走的旧游戏弹幕，避免旧场景台词串场。 */
    clearDanmaku: (why) => { try { return companion.clearDm(why) } catch { return 0 } },
    /* 进游戏时把上一场景还没播完的游戏语音队列（gameInfo/gameGuide）也清掉；
     * 页面自己的 activity 气泡/语音由 pet.js 的 gameActive 切换清理。 */
    clearSpeech: () => {
      try { speech.clearKind('gameInfo') } catch { }
      try { speech.clearKind('gameGuide') } catch { }
      try { if (typeof speechPartner !== 'undefined' && speechPartner) speechPartner.clearKind('gameInfo') } catch { }
    },
    /* 启动弹幕演出的保护期：期间画面里是她的字，不是游戏内容，先不看/不说。 */
    isLaunchBurstActive: () => {
      try {
        const lb = launchBurstState
        if (!lb || !Number(lb.at)) return false
        const dur = Number(lb.durationMs) || 10_500
        return Date.now() - Number(lb.at) < dur + 1500
      } catch { return false }
    },
    /* 游戏进/出前台时立即重写状态文件，pet.js 的气泡/语音闸不用等 10 秒拍。 */
    onSceneChange: () => {
      /* 进/出游戏都是场景切换：旧场景攒着的活动台词不能带进新场景。 */
      pendingActivityLine = null
      try { writeWinStateSafe() } catch { }
    },
    /* ⭐ 2026-11-12：新游戏进程第一次进前台 → 启动弹幕。 */
    onGameLaunch: (evt) => { void handleGameLaunch(evt) },
    /* ⭐ 2026-11-27：游戏这次游玩结束（30 分钟没再见到）→ 记时长进弹幕库。
     *   下次启动的弹幕能带「上次玩了 X 分钟」，也能识别"上次退得急"。 */
    onGameExit: (evt) => {
      try {
        const id = String(evt?.gameId || '')
        if (!id) return
        /* ⭐ 先按游戏 observations 记「在游戏里干了什么」，再记退出时长。 */
        try {
          const profileId = String(evt?.profileId || id)
          const sessionMs = Number(evt?.sessionMs) || 0
          const exitAt = Number(evt?.at) || Date.now()
          const startAt = sessionMs > 0 ? exitAt - sessionMs : (Number(gameSessionStarts.get(profileId) || 0) || (exitAt - 12 * 60 * 60_000))
          recordGameObservationEvents(profileId, startAt)
          gameSessionStarts.delete(profileId)
        } catch { }
        if (launchCueStore) launchCueStore.markExit(id, { sessionMs: Number(evt?.sessionMs) || 0 })
      } catch { }
    },
    /* ⭐ 2026-11-10：游戏看到「赢/输/险胜/Boss」→ 全局情绪（共情层）。 */
    onOwnerEvent: (e) => { try { onOwnerEvent(e) } catch { } },
  })
  /* ⭐ 2026-11-12：启动弹幕内容档案。第一次遇到游戏时后台查一次，
     查到就写 game-launch-cues.json；下次启动直接满屏。 */
  launchCueStore = createLaunchCueStore({
    stateDir, log,
    webSearch: gameHub.webSearch,
    now: () => Date.now(),
  })
  /* ⭐⭐ 2026-11-03：电影专区（陪看）。
   *   认片（窗口标题/文件元数据）→ 抽帧索引（本地算，0 token）→ 提前知道该提醒还是闭嘴
   *   → 陪看互动（限量看图）+ 观影记忆（只记看到的）。
   *   ⚠️ 默认关；抽帧索引在后台跑，不阻塞面板。 */
  movieHub = createMovieHub({
    log, stateDir, pluginDir,
    perceiver, companion, sceneResolver, vision,
    heart,
    persona: () => { try { return loadPersona(cfg.petPersona) || {} } catch { return {} } },
    personaBrief: () => {
      try {
        const P = loadPersona(cfg.petPersona) || {}
        const name = String(P?.name || '小鱼').trim()
        const style = String(P?.chat_style || '').trim()
        const skin = activeSkinName()
        return [name, skin ? `当前形象：${skin}` : '', style ? `说话方式：${style}` : '']
          .filter(Boolean).join('，')
      } catch { return '' }
    },
    getLlm: () => { try { return pickRoute()?.llm || null } catch { return null } },
    getAttachments: () => { try { return ctx.get?.('attachments') ?? null } catch { return null } },
    routeOf: () => { try { return pickRoute()?.route || null } catch { return null } },
    askModel,
    webSearch: createWebSearch({ stateDir, log, now: () => Date.now(), getWeb: () => { try { return ctx.get?.('web') ?? null } catch { return null } } }),
    getWeb: () => { try { return ctx.get?.('web') ?? null } catch { return null } },
    /* 智能弹幕 T2 需要网页视频的三帧截图；只在事件边界调用，临时帧读完即删。 */
    captureFrames: (opt) => captureWindowFrames({ pluginDir, stateDir, ...(opt || {}) }),
    /* 🔴 2026-11-22：连拍通道（一次进程抓多帧）——通用片源要靠它对齐时间轴。 */
    captureBurstFrames: (opt) => captureBurstFrames({ pluginDir, stateDir, ...(opt || {}) }),
    /* 电影智能弹幕有内容要发时，若全局弹幕层是关的，自动开**局域**弹幕；
     * 主人已经选了 local/full 就尊重原选择，不抢。full 不再自动抢。 */
    ensureDanmakuLayer: () => {
      try {
        /* ⭐ 2026-11-23：视频区默认入口改成局域弹幕。
         *   · off → local（贴着桌宠，不铺满屏幕；离开视频恢复 off）
         *   · 主人手动选过 local/full → 保持，不顶回去
         *   · 主人手动关掉 → applyPetCommand 会清掉 movieDanmakuAutoOn，本场不再自动开
         *   ⚠️ `petMovieAutoDanmaku` 是旧版“自动全屏”开关，false 也**不能挡 local**；
         *      否则老配置里默认的 false 会让主人永远看不到视频弹幕。 */
        if (String(cfg.petDanmakuMode || 'off') === 'off') {
          if (!movieDanmakuAutoOn) {
            movieDanmakuPrevMode = String(cfg.petDanmakuMode || 'off')
            movieDanmakuAutoOn = true
          }
          applyPetCommand({ danmakuMode: 'local' }, '电影智能弹幕')
          try { writeWinState() } catch { }
        }
      } catch (e) { log('[movie] 打开弹幕层失败：' + String(e?.message || e)) }
    },
    /* 离开视频：清掉还没被页面取走的旧弹幕；页面收到 clear token 后清本地队列。
     * opt.kind='movie' 时只清电影类，游戏/聊天弹幕不动。 */
    clearDanmaku: (why, opt) => { try { return companion.clearDm(why, opt) } catch { return 0 } },
    /* 只有「电影自动打开」的弹幕层才恢复原模式；主人自己选的 local/full 不动。 */
    stopDanmakuLayer: () => {
      try {
        if (!movieDanmakuAutoOn) return false
        movieDanmakuAutoOn = false
        const cur = String(cfg.petDanmakuMode || 'off')
        const prev = movieDanmakuPrevMode || 'off'
        movieDanmakuPrevMode = ''
        if (cur === 'full' && prev !== 'full') {
          applyPetCommand({ danmakuMode: prev }, '电影离开')
          try { writeWinState() } catch { }
        }
        return true
      } catch (e) { log('[movie] 恢复弹幕层失败：' + String(e?.message || e)); return false }
    },
    queueDm: (text, kind, meta) => {
      try { return companion.queueDmForce(text, kind || 'movie', meta) === true } catch { return false }
    },
    /* ⭐ 2026-11-10：电影这一拍的情绪（感人/恐怖/搞笑/温暖）→ 全局情绪（共情层）。 */
    onOwnerEvent: (e) => { try { onOwnerEvent(e) } catch { } },
  })
  /* 常驻窗口监听：前台窗口/标题一变化就叫醒电影拍，不再干等 30 秒。
   * 只读标题/进程；子进程异常时自动重启，30 秒定时器仍保留作兜底。 */
  const movieWindowWatch = createWindowWatcher({
    pluginDir,
    log,
    /* 每一条 watcher 输出（含 2 秒心跳）都先喂活动理解：
     *   idleMs/input/url/media 都在这里，不另起 PowerShell。 */
    onStatus: (evt) => {
      try {
        if (!movieBackgroundVisible()) return
        /* 🔴🔴 2026-11-11：桌宠自己的窗口不是“主人正在用的应用”。
         *   以前点她一下，activityTracker 就把 pethost/deskpet-webview 当成前台，
         *   进而判成 other/idle，看屏节奏从 30 秒掉到 180 秒甚至直接不看。
         *   这里用 z 序表找第一个非自己的窗口；找不到就跳过这一帧，保留上一个真实状态。 */
        const proc = String(evt?.fg?.proc || '').toLowerCase().replace(/\.exe$/i, '')
        const selfProc = /^(pethost|deskpet)$/.test(proc) || /deskpet-webview/i.test(String(evt?.fg?.title || ''))
        let sample = evt
        if (selfProc) {
          const alt = (Array.isArray(evt?.tops) ? evt.tops : []).find((w) => {
            const p = String(w?.proc || '').toLowerCase().replace(/\.exe$/i, '')
            return w && !/^(pethost|deskpet)$/.test(p) && String(w?.title || '').trim()
          })
          if (!alt) return
          sample = { ...evt, fg: { title: alt.title, proc: alt.proc } }
        }
        activityTracker?.observe(sample)
        /* ⭐ 2026-11-23：窗口心跳也喂电影 hub。不用等 changed 事件 /
         *   30 秒兜底拍，浏览器里一点开视频就能在 2 秒内被认出来。 */
        try { movieHub.onWindowStatus?.(sample) } catch (e) { log('[movie] 心跳认片触发失败：' + String(e?.message || e)) }
      } catch (e) { log('[activity] 状态样本处理失败：' + String(e?.message || e)) }
    },
    onEvent: (evt) => { try { if (!movieBackgroundVisible()) return; movieHub.onWindowEvent(evt) } catch (e) { log('[movie] 窗口事件处理失败：' + String(e?.message || e)) } },
    /* UIA 读到的播放器时间：只更新进度，不触发认片/读地址栏。 */
    onPlayerTime: (p) => { try { if (!movieBackgroundVisible()) return; movieHub.onPlayerTime(p) } catch (e) { log('[movie] 播放器时间更新失败：' + String(e?.message || e)) } },
    onSmtc: (s) => { try { if (!movieBackgroundVisible()) return; movieHub.onSmtc(s) } catch (e) { log('[movie] 媒体会话更新失败：' + String(e?.message || e)) } },
    onVideo: (v) => { try { if (!movieBackgroundVisible()) return; movieHub.onVideoRect(v) } catch (e) { log('[movie] 视频矩形更新失败：' + String(e?.message || e)) } },
  })
  /* 窗口监听和电影定时器由 startMovieBackground() 管理：
   * 桌宠退出/隐藏时 stop，叫她回来/显示时 start。 */
  /* ⭐ 2026-11-08 P3：启动清一次历史遗留的旧片索引（之后每次写索引会自己清）。 */
  try { movieHub.pruneIndexFiles?.() } catch { }
  windowWatchState = () => { try { return movieWindowWatch.state() } catch { return null } }
  ctx.effect?.(() => () => movieWindowWatch.stop(), 'deskpet: movie window watch')
  /* 活动状态机的 1 秒心跳：只处理空闲阈值/跨时间衰减，
   * 真正的窗口变化仍由 watcher 推送；没有额外进程、没有模型调用。 */
  const activityTimer = setInterval(() => {
    try { activityTracker?.tick() } catch (e) { log('[activity] tick 失败：' + String(e?.message || e)) }
  }, 1_000)
  ctx.effect?.(() => () => clearInterval(activityTimer), 'deskpet: activity tick')
  /* ESTJ 法官小鱼：5 秒看一次“该不该开庭”，冷却/预算由 judgeEngine 控。
   * 只在 ESTJ 的 court 配置打开时真正调用 vision.look。 */
  const judgeTimer = setInterval(async () => {
    if (judgeBusy || !judgeEngine || !activityTracker) return
    if (String(cfg.petSubtitleMode || 'normal') === 'live') return
    if (lastSayAt > 0 && Date.now() - lastSayAt < SAY_HOLD_MS) return
    const act = (() => { try { return activityTracker.state() } catch { return null } })()
    if (!act) return
    const persona = loadPersona(cfg.petPersona) || {}
    if (!persona.court || persona.court.enabled !== true) return
    judgeBusy = true
    try {
      const brief = [persona.name, persona.chat_style].filter(Boolean).join('；')
      const r = await judgeEngine.judge({ activity: act, persona, personaBrief: brief })
      if (r && r.ok && r.line) {
        say(r.line)
        lastSaidAt = Date.now()
        try { maybeThought() } catch { /* 心事记不下不影响开庭 */ }
      } else if (r && r.error && !r.skipped) {
        log('[judge] ' + r.error)
      }
    } catch (e) { log('[judge] tick 异常：' + String(e?.message || e)) }
    finally { judgeBusy = false }
  }, 5_000)
  judgeTimer.unref?.()
  ctx.effect?.(() => () => clearInterval(judgeTimer), 'deskpet: judge tick')

  /* ⭐ 2026-11-08 记忆整理：每 30 分钟检查一次，把昨天还没整理的日记/观察
   *   压成 L2 情节摘要，并顺手生成今天的「心事」候选。
   *   只调一次模型（没有模型就走规则），绝不阻塞聊天。 */
  let memoryConsolidating = false
  const memoryConsolidateTick = async () => {
    if (memoryConsolidating || cfg.petMemoryVault === false) return
    memoryConsolidating = true
    try {
      const yesterday = dayKey(new Date(Date.now() - 86_400_000))
      const have = (() => { try { return vault.recentEpisodes(30).map((x) => x.day) } catch { return [] } })()
      if (!have.includes(yesterday)) {
        const r = await vault.consolidateDay(yesterday, { summarize: summarizeMemoryDay })
        if (r && r.ok) log('[memory-vault] 已整理昨天：' + String(r.episode?.summary || '').slice(0, 60))
      }
      /* 画像每次都从当前 active 原子重算一遍：即使今天没有新摘要，
       *   手动纠正过的偏好也能立刻反映到 profile.md。 */
      try { vault.syncProfileFromAtoms() } catch { }
      /* ⭐ 2026-11-09 P2：每周日压缩旧 event（>30 天、按 importance 留 60%），
       *   防止记忆无限膨胀。只动 event，关系的/承诺的/她的自我记忆一条不删。 */
      try {
        if (new Date().getDay() === 0 && new Date().getHours() >= 3 && typeof vault.weeklyConsolidate === 'function') {
          const wk = vault.weeklyConsolidate()
          if (wk?.touched) log(`[memory-vault] 周整理：压缩 ${wk.touched} 条旧经历，保留 ${wk.kept}`)
        }
      } catch { }
      /* ⭐ 2026-11-15 记忆上限·冷归档：变冷且没人碰的视觉经历移入 SQLite 冷层
       *   （可还原）。内置 20 小时节流，白天零开销；上限从此只管热层。 */
      try {
        const arc = typeof vault.archiveStale === 'function' ? vault.archiveStale() : null
        if (arc && arc.archived) log(`[memory-vault] 冷归档：${arc.archived} 条旧经历移入存档（可还原）`)
      } catch { }
      await generateMemoryThoughts()
    } catch (e) { log('[memory-vault] 整理失败：' + String(e?.message || e)) }
    finally { memoryConsolidating = false }
  }
  const memoryTimer = setInterval(() => { memoryConsolidateTick().catch(() => { }) }, 30 * 60_000)
  memoryTimer.unref?.()
  ctx.effect?.(() => () => clearInterval(memoryTimer), 'deskpet: memory consolidate tick')
  const memoryBootTimer = setTimeout(() => { memoryConsolidateTick().catch(() => { }) }, 12_000)
  memoryBootTimer.unref?.()

  /* ⭐ 2026-11-25 bug 3：日记不再等主人打开日记本才生成。
   *   自动只做两件大事：今天还没有正文 → 生成一份草稿；21:00 后还没 final → 定稿。
   *   页面打开仍可随时 POST（命中缓存秒回），但后台保证“打开就有”。
   *   预算是每天 1~2 次模型调用，不做 30 分钟轮询写日记。 */
  const diaryAutoFile = join(stateDir, 'pet-diary', '_auto.json')
  let diaryAutoState = readJson(diaryAutoFile, null) || { day: '', lastAttemptAt: 0, failCount: 0, nextTryAt: 0 }
  const saveDiaryAutoState = () => { try { writeJson(diaryAutoFile, diaryAutoState) } catch { } }
  const diaryAutoTick = async () => {
    try {
      if (cfg.petOn === false) return
      const day = dayKey()
      const now = Date.now()
      if (diaryAutoState.day !== day) {
        diaryAutoState = { day, lastAttemptAt: 0, failCount: 0, nextTryAt: 0 }
        saveDiaryAutoState()
      }
      if (diaryAutoState.nextTryAt && now < Number(diaryAutoState.nextTryAt)) return
      if (diaryAutoState.lastAttemptAt && now - Number(diaryAutoState.lastAttemptAt) < 20 * 60_000) return
      const cached = diarySummaryRead(day)
      const hour = new Date().getHours()
      const need = !cached || (hour >= 21 && cached.phase !== 'final')
      if (!need) return
      const materials = collectDayMaterials(stateDir, day, {
        sessionsDir: (() => { try { return join(memoryStore.namespaceDir(), 'sessions') } catch { return '' } })(),
        handsLogFile: join(stateDir, 'hands.log'),
        filterThought: (x) => thoughtAllowed(x?.text, { at: Number(x?.at) || 0, blockedTexts: legacyThoughtTexts() }),
      })
      if (!hasMaterial(materials)) return
      diaryAutoState.lastAttemptAt = now
      saveDiaryAutoState()
      const r = await diarySummaryGenerate(day)
      if (r && r.ok && r.source !== 'fallback') {
        diaryAutoState.failCount = 0
        diaryAutoState.nextTryAt = 0
      } else {
        diaryAutoState.failCount = Number(diaryAutoState.failCount || 0) + 1
        diaryAutoState.nextTryAt = now + (diaryAutoState.failCount >= 2 ? 2 * 60 * 60_000 : 20 * 60_000)
        log('[diary-auto] 自动生成失败，稍后重试：' + String((r && (r.err || r.source)) || 'unknown'))
      }
      saveDiaryAutoState()
    } catch (e) {
      log('[diary-auto] tick 失败：' + String(e?.message || e))
    }
  }
  const diaryAutoTimer = setInterval(() => { diaryAutoTick().catch(() => { }) }, 10 * 60_000)
  diaryAutoTimer.unref?.()
  ctx.effect?.(() => () => clearInterval(diaryAutoTimer), 'deskpet: diary auto timer')
  const diaryAutoBootTimer = setTimeout(() => { diaryAutoTick().catch(() => { }) }, 25_000)
  diaryAutoBootTimer.unref?.()
  ctx.effect?.(() => () => clearTimeout(diaryAutoBootTimer), 'deskpet: diary auto boot timer')
  /* 现编碎碎念：启动 20 秒后先试一次，之后每 15 分钟换一批。
   * 没有模型/失败就安静，不阻塞任何 UI；不影响聊天主路。 */
  const freshVoiceTimer = setInterval(() => { refreshFreshVoiceLines().catch(() => { }) }, 15 * 60_000)
  freshVoiceTimer.unref?.()
  ctx.effect?.(() => () => clearInterval(freshVoiceTimer), 'deskpet: fresh voice timer')
  const freshVoiceBootTimer = setTimeout(() => { refreshFreshVoiceLines().catch(() => { }) }, 20_000)
  freshVoiceBootTimer.unref?.()
  /* ⭐ 2026-11-08：卸载/热重载时**必须**关掉 SQLite 句柄。
   *   不关的话 Windows 会锁住 memory/vault.sqlite，下次启动可能打不开；
   *   close() 内部还会先把攒着的 lastUsedAt 刷盘（见 pet-memory-vault 的 touch）。 */
  ctx.effect?.(() => () => { try { vault.close() } catch { } }, 'deskpet: memory vault close')
  ctx.effect?.(() => () => { try { emotion.close() } catch { } }, 'deskpet: emotion close')
  /* 电影后台生命周期：桌宠可见时才跑；退出/隐藏由 keeper 调 syncMovieBackground() 收掉。
   * 这里的“可见”同时看 petOn 和 hide 文件，避免“去休息”后后台还在认片。 */
  let movieTimer = null
  let movieSmartTimer = null
  let moviePerformanceTimer = null
  const startMovieBackground = () => {
    if (movieBackgroundOn || !movieBackgroundVisible()) return
    movieBackgroundOn = true
    try { movieHub.setBackgroundActive?.(true) } catch { }
    try { movieWindowWatch.start() } catch { }
    /* 电影的一拍：默认 30 秒一次（只读窗口 + 查索引，0 token；看图由主人手动/开关触发） */
    movieTimer = setInterval(() => {
      if (!movieBackgroundOn) return
      try { movieHub.tick().catch((e) => log('[movie] tick 异常：' + String(e?.message || e))) } catch (e) { log('[movie] tick 异常：' + String(e?.message || e)) }
    }, 30_000)
    /* 智能弹幕专用拍：只看事件/编排，不读地址栏、不自动认片；2 秒一拍。 */
    movieSmartTimer = setInterval(() => {
      if (!movieBackgroundOn) return
      try {
        const r = movieHub.smartTick()
        if (r && typeof r.catch === 'function') r.catch((e) => log('[movie] smartTick 异常：' + String(e?.message || e)))
      } catch (e) { log('[movie] smartTick 异常：' + String(e?.message || e)) }
    }, 2_000)
    /* 活人表演层的发送快拍：🔴 2026-11-12 600ms → 60ms。
     *   原来 600ms 才发 1 条 ⇒ 物理上限 1.67 条/秒，改再多参数也到不了"十几条"。
     *   现在每 60ms 取一条，实际节奏由 lineGapMs（shield 60ms / high 90ms）控制。 */
    moviePerformanceTimer = setInterval(() => {
      if (!movieBackgroundOn) return
      try { movieHub.pumpPerformance() } catch (e) { log('[movie] 表演泵异常：' + String(e?.message || e)) }
    }, 60)
    /* 启动 1.2 秒后先立刻认一次（窗口监听也差不多这时候出第一条心跳）。 */
    try {
      setTimeout(() => {
        if (!movieBackgroundOn || !movieBackgroundVisible()) return
        try { movieHub.tick().catch((e) => log('[movie] 启动认片失败：' + String(e?.message || e))) } catch (e) { log('[movie] 启动认片失败：' + String(e?.message || e)) }
      }, 1200)
    } catch { }
  }
  const stopMovieBackground = () => {
    movieBackgroundOn = false
    try { movieWindowWatch.stop() } catch { }
    try { if (movieTimer) clearInterval(movieTimer) } catch { }
    try { if (movieSmartTimer) clearInterval(movieSmartTimer) } catch { }
    try { if (moviePerformanceTimer) clearInterval(moviePerformanceTimer) } catch { }
    movieTimer = null
    movieSmartTimer = null
    moviePerformanceTimer = null
    try { movieHub.setBackgroundActive?.(false) } catch { }
  }
  const syncMovieBackground = () => {
    if (movieBackgroundVisible()) startMovieBackground()
    else stopMovieBackground()
  }
  ctx.effect?.(() => () => stopMovieBackground(), 'deskpet: movie background lifecycle')

  /* ⭐ 2026-11-03：脱口秀（只读刷B站/刷抖音报告 → 生成段子 → 走同一 SpeechQueue）。
   *  ⭐ 2026-11-08 整改：传**人格对象**（不是名字串）—— 单口风格靠
   *     personas/*.json 里的 `humor.style` 决定，五个人格必须讲出五个段子。
   *     另外传 yourVideos()：脱口秀可以提一句"你上次看那个…"（记忆联动）。 */
  const crosstalk = createCrosstalk({
    log, stateDir,
    origin: () => { try { return ctx.webServer?.getOrigin?.() || '' } catch { return '' } },
    getLlm: () => { try { return pickRoute()?.llm || null } catch { return null } },
    routeOf: () => { try { return pickRoute()?.route || null } catch { return null } },
    askModel,
    persona: () => {
      try { return loadPersona(cfg.petPersona) || {} } catch { return {} }
    },
    heartBrief: () => { try { return heart?.contextFor?.({ feature: 'crosstalk' })?.brief || '' } catch { return '' } },
    heart,
    /* 主人最近看过的视频（最多 1 条会被 prompt 用上）。取不到就空数组。
     * 🔴 2026-11-08 审计：这条会把记忆拼进**脱口秀 prompt**，然后被她念出来。
     *   所以必须保守：只要"看视频"场景下记的、且不是敏感内容的那条；
     *   宁可空着（她就只讲素材），也不能把主人的私事当段子讲。
     *   ⚠️ 场景精确命中（contextKind 是视频类）才算 —— 只靠文本相似度会把
     *     "我最近在改代码" 这种也召回来。 */
    yourVideos: () => {
      try {
        if (cfg.petMemoryVault === false) return []
        /* 🔴🔴 2026-11-08 主人：「还有哪些设计得太笨的设计」时查出来的：
         *   这里原来要求 `contextKind` ∈ {watching_video, video, bilibili, douyin,
         *   youtube, movie}，但 `recordSceneLook` 写的是
         *     contextKind = look.kind || look.appId
         *   而 perceive 调用时**根本没传 kind** ⇒ 实际落库的是 appId
         *   ⇒ 线上 61 条记忆里 contextKind 只有 unknown / web.browser / idle / 空，
         *     一条都匹配不上 ⇒ `yourVideos()` **永远返回空**
         *   ⇒ "脱口秀 × 记忆"这个功能**从来没生效过**（写了等于没写）。
         *
         *   ⇒ 现在按**真实落库的值**判断：浏览器类（web.browser / chrome / msedge /
         *     firefox…）+ 视频类都算。再加上"文本里真的是在看视频"这条兜底。 */
        const BROWSER_KIND = /^(web\.browser|chrome|msedge|edge|firefox|brave|opera|360se|qqbrowser|safari)$/i
        const VIDEO_KIND = /^(watching_video|video|bilibili|douyin|youtube|movie|player)$/i
        const VIDEO_TEXT = /(看|刷|追).{0,4}(视频|剧|番|直播|电影|B站|bilibili|抖音|youtube)/i
        const r = vault.recallForActivity({ kind: 'watching_video' }, { topK: 8, maxChars: 500 })
        const hit = (r.items || []).find((a) => {
          if (!a || !a.text) return false
          if (String(a.kind || '') === 'episode') return false
          const ck = String(a.contextKind || '')
          const kindOk = VIDEO_KIND.test(ck) || BROWSER_KIND.test(ck)
          if (!kindOk && !VIDEO_TEXT.test(a.text)) return false
          /* 敏感内容（密码/身份证/银行卡…）绝不进段子。 */
          try { if (isSensitive(a.text)) return false } catch { }
          /* 时政/灾难/医疗/低俗也不进段子（跟素材同一条闸）。 */
          try { if (UNSAFE_FOR_JOKE.test(a.text)) return false } catch { }
          return true
        })
        return hit ? [{ text: hit.text }] : []
      } catch { return [] }
    },
    queueSpeech: (item) => enqueueByRole(item),
    now: () => Date.now(),
  })
  /* 旧配置里的 style=duo 也迁到 solo —— 设置页只留脱口秀。 */
  try { if (String(crosstalk.state().settings.style || 'solo') !== 'solo') crosstalk.setConfig({ style: 'solo' }) } catch { }
  /* 1 秒调度：tick 本身只做轻量判断；窗口扫描仍由 refreshScene 的 5 秒缓存控制，
   * 真正看图由 petGameLookGapSec 和预算闸控制。这样上一眼刚结束，下一拍就能接上，
   * 不会因为等 5 秒定时器把人声拖成 10 秒以上。 */
  const gameTimer = setInterval(() => {
    try { gameHub.tick().catch((e) => log('[game] tick 异常：' + String(e?.message || e))) } catch (e) { log('[game] tick 异常：' + String(e?.message || e)) }
  }, 1_000)
  ctx.effect?.(() => () => clearInterval(gameTimer), 'deskpet: game tick')

  /* 五子棋引擎（可选模块）：装好了才给推荐，没装好如实"引擎不可用" */
  import('./lib/pet-gomoku.mjs?v=1').then((g) => {
    companion.setEngine((board, color) => g.recommend(board, color))
    log('[companion] 五子棋引擎已加载')
  }).catch((e) => log('[companion] 五子棋引擎未加载（棋局建议不可用）：' + String(e?.message || e)))
  /* 调度心跳：5s 一拍（观察节奏由 companion 内部按模式控制） */
  const companionTimer = setInterval(() => {
    try { companion.tick(); mood.tick(); emotion.tick() } catch (e) { log('[companion] tick 异常：' + String(e?.message || e)) }
    /* ⭐ 2026-11-10：他熬夜还在写东西 → 她担心（共情层；30 分钟最多一次）。 */
    try {
      const a = activityTracker ? activityTracker.state() : null
      const hour = new Date().getHours()
      /* ⚠️ 'doc'/'web' 是场景类型不是活动类型（老代码留下的），照原样保留不删；
       *    ⭐ 2026-11-11 补上 ai_work：凌晨在 DeepSeek 里干活也是"还在忙"。 */
      if (a && ['coding', 'writing', 'doc', 'web', 'ai_work', 'browsing'].includes(String(a.kind || '')) && (hour >= 23 || hour < 6)) {
        onOwnerEvent({ kind: 'late_night', confidence: 0.7, evidence: '都这个点了还在忙' })
      }
    } catch { }
  }, 5000)
  /* ⭐ 2026-11-09 P3：缺席 → 重连。
   *   每 60 秒看一次：她上次见到他是不是已经超过 6 小时；他现在在不在（不是 away）。
   *   是 ⇒ 更新情绪（closeness 微降、stress 微升）并**主动说一句**。
   *   ⚠️ 夜里不说（quiet hours），不打扰。 */
  const reconnectTimer = setInterval(() => {
    try {
      const a = (() => { try { return activityTracker ? activityTracker.state() : null } catch { return null } })()
      if (!a || a.kind === 'away') return
      const st = emotion.state()
      if (Date.now() - Number(st.meta.lastSeenAt || 0) < 6 * 3_600_000) return
      /* ⭐ 2026-11-11 B3：夜里回来也按“人是不是真的在电脑前”判 ——
       *   凌晨 2 点他刚回来坐下，这句“回来啦”应该说得出来。 */
      const hg = heart ? heart.shouldSpeak({ kind: 'care', urgency: 0.8 }) : null
      if (hg && hg.ok === false) return
      if (!heart && emotion.isQuietHours()) return
      const r = emotion.onSeen()
      if (r && r.reconnect) {
        /* ⭐ 2026-11-10：回来 = 松口气（不再是"更紧张、更疏远"）。 */
        const oe = onOwnerEvent({ kind: 'return', confidence: 1, evidence: '离开 ' + Math.round(r.hoursAway || 0) + ' 小时' })
        say((oe && oe.line) || r.line)
      }
    } catch { }
  }, 60_000)
  reconnectTimer.unref?.()
  ctx.effect?.(() => () => clearInterval(reconnectTimer), 'deskpet: reconnect tick')
  ctx.effect?.(() => () => clearInterval(companionTimer), 'deskpet: companion tick')

  /* ── 棋盘扫描（board 模式且已设置区域时，8s 一拍跑 board-scan.ps1）──
   *  🔴 区域必须是物理像素 "x,y,w,h"。没设区域就不扫 —— 如实提示，不硬扫全屏。 */
  let boardScanRunning = false
  const boardScanTick = () => {
    if (String(cfg.petCompanion || '') !== 'board' || boardScanRunning) return
    const region = String(cfg.petBoardRegion || '').trim()
    if (!/^\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+\s*$/.test(region)) return
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(pluginDir, 'tools', 'board-scan.ps1'), '-Region', region]
    boardScanRunning = true
    const ps = spawn('powershell.exe', args, { windowsHide: true })
    let out = ''
    ps.stdout.on('data', (c) => { out += c })
    ps.on('close', () => {
      boardScanRunning = false
      try {
        const j = JSON.parse(out.trim().split(/\r?\n/).pop() || '{}')
        companion.setBoardScan(j)
        const rec = companion.boardRecommend()
        if (rec && rec.move && companion.state().board) {
          const b = companion.state().board
          const r0 = String(cfg.petBoardRegion || '').split(',').map((x) => Number(x.trim()))
          // 交叉点屏幕坐标 = 区域原点 + 棋盘内原点 + 格距 × 格序（物理像素）
          const sx = r0[0] + (b.origin?.x || 0) + (rec.move.x || 0) * (b.cell || 0)
          const sy = r0[1] + (b.origin?.y || 0) + (rec.move.y || 0) * (b.cell || 0)
          S_marker = { on: true, x: Math.round(sx), y: Math.round(sy), r: Math.round((b.cell || 24) * 0.55), reason: rec.reason }
          log(`[companion] 棋局建议：(${rec.move.x},${rec.move.y}) ${rec.reason}`)
        } else {
          if (S_marker) S_marker = { on: false }
        }
        writeWinStateSafe()
      } catch (e) { log('[companion] 棋盘扫描解析失败：' + String(e?.message || e)) }
    })
    ps.on('error', () => { boardScanRunning = false })
  }
  const boardTimer = setInterval(boardScanTick, 8000)
  ctx.effect?.(() => () => clearInterval(boardTimer), 'deskpet: board scan tick')

  /* ── petKeeper：拉起/收掉窗口进程 ── */
  /* ⭐ 双桌宠：main / partner 各一个进程。main 沿用原来的单变量语义，
   *   所有老代码（thinkTick / diag / 卸载）继续按「主宠在不在」判断。 */
  const children = { main: null, partner: null }
  let spawning = 0
  let spawningPartner = 0
  const aliveOf = (id) => {
    const c = children[id]
    return Boolean(c && !c.killed && c.exitCode === null)
  }
  const anyAlive = () => aliveOf('main') || aliveOf('partner') || Boolean(mainPidAlive())
  /* ⭐（B19）手动 launch.cmd 起的主宠也要认得：pidfile + 存活探测。
   *  keeper 不跟它抢（不再重拉互怼），卸载/关总开关时一并收掉。
   *  残余风险：进程退出后 PID 被系统复用给别的进程 ⇒ 误判存活 ——
   *  极罕见，关一次总开关再开即可复位。 */
  let adoptedMainPid = 0
  const mainPidAlive = () => {
    try {
      /* 🔴 pidfile 在 exe 目录（tools/pet-host/）—— PetHost 写不了家目录（ACL）。 */
      const pid = Number(readJson(join(pluginDir, 'tools', 'pet-host', 'pet-host-main.pid'), null))
      if (!Number.isInteger(pid) || pid <= 0) return 0
      try { process.kill(pid, 0); return pid } catch { return 0 }
    } catch { return 0 }
  }
  const killAdoptedMain = () => {
    const pid = adoptedMainPid || mainPidAlive()
    if (pid) { try { process.kill(pid) } catch { /* 已经没了 */ } }
    adoptedMainPid = 0
  }
  /**
   * ⭐ 把一条「窗口指令」翻译成配置补丁。**只有这一处**认识这些键名。
   *
   * 🔴🔴 2026-10-26 修（真 bug，不是猜测，也不是环境问题）：
   *    窗口原来只能靠**写 pet-cmd.json** 把指令递给 DSH。
   *    而 PetHost 这个子进程**对家目录没有写权限** —— 实测证据：
   *      · WriteCmd 34/34 全部「放弃（文件一直被占用）」
   *      · boot 说「logging to <家目录>\pet-host.log」，但那个文件**从来没出现过**
   *      · pet-window-pos.json 自 10/25 起就没再更新过（她拖了位置也存不住）
   *      · pet-test.txt 读完也删不掉 ⇒ trace 里刷了 1451 条「防重放」
   *    ⇒ 窗口右键菜单里的每一个开关（弹幕三态/语音/按钮条/人格/弹幕聊天）
   *      **都从来没送达过 DSH**：主人改完看着像生效了，20 秒后被状态回灌顶回去。
   *    ⇒ 现在改走 HTTP（页面 → 同源代理 → 这里），这条路实测是通的。
   *    意图文件那条路**保留**（别的入口可能还在写），但不再是唯一通路。
   */
  const cmdToPatch = (c) => {
    const patch = {}
    if (typeof c.danmaku === 'boolean') patch.petDanmaku = c.danmaku
    if (typeof c.danmakuMode === 'string' && ENUMS.petDanmakuMode.includes(c.danmakuMode)) {
      patch.petDanmakuMode = c.danmakuMode
      patch.petDanmaku = c.danmakuMode !== 'off'
    }
    if (typeof c.danmakuForm === 'string' && ENUMS.petDanmakuForm.includes(c.danmakuForm)) {
      patch.petDanmakuForm = c.danmakuForm
    }
    /* ⭐ 2026-11-13：全屏预设弹幕数量档（low/normal/high/shield） */
    if (typeof c.danmakuDensity === 'string' && ENUMS.petDanmakuDensity.includes(c.danmakuDensity)) {
      patch.petDanmakuDensity = c.danmakuDensity
    }
    if (typeof c.toolbar === 'boolean') patch.petToolbar = c.toolbar
    if (typeof c.voice === 'boolean') patch.petVoice = c.voice
    if (typeof c.petOn === 'boolean') patch.petOn = c.petOn
    /* ⭐ 2026-11-10 多自定义角色：这里必须认 `custom` 和 `custom-*`。
     *   以前只认 ENUMS.petPersona 里那一个 'custom' ⇒ 建了第二个角色切过去，
     *   配置写入被静默丢弃（主人点了没反应，还不报错）。 */
    if (typeof c.petPersona === 'string' && isPersonaId(c.petPersona)) patch.petPersona = c.petPersona
    if (typeof c.petLink === 'string' && ENUMS.petLink.includes(c.petLink)) patch.petLink = c.petLink
    // 🔴 弹幕聊天模式以前**只存在于页面内存里**，从来没进过配置 ⇒ 活不过 20 秒
    if (typeof c.chatViaDanmaku === 'boolean') patch.petChatViaDanmaku = c.chatViaDanmaku
    /* ⭐ 2026-10-27：预设弹幕开关（关掉只飘联动） */
    if (typeof c.danmakuPresetOff === 'boolean') patch.petDanmakuPresetOff = c.danmakuPresetOff
    // ⭐ 字幕模式（2026-10-26）：普通 / 直播间
    if (typeof c.subtitleMode === 'string' && ENUMS.petSubtitleMode.includes(c.subtitleMode)) {
      patch.petSubtitleMode = c.subtitleMode
    }
    return patch
  }
  /** 应用一条窗口指令：写配置 + 处理「去休息」。返回一句话给调用方看。 */
  const applyPetCommand = (c, from) => {
    const patch = cmdToPatch(c)
    /* 主人自己改了弹幕模式 ⇒ 取消“电影自动打开”的待还原标记，
     * 免得离开视频时把她后来的选择顶回旧模式。 */
    if (patch.petDanmakuMode && from !== '电影智能弹幕' && from !== '电影离开') {
      movieDanmakuAutoOn = false
      movieDanmakuPrevMode = ''
    }
    let note = ''
    // 「去休息」：写隐藏标记，keeper 下一拍收窗
    if (c.hide === true) {
      writeJson(hideFile, { at: new Date().toISOString(), why: 'page-menu' })
      log('主人让她去休息（写 pet-hide.json，keeper 会收窗口）')
      note = 'hide'
    }
    if (Object.keys(patch).length) {
      saveCfg(patch)
      /* ⭐ 2026-11-12：主人关弹幕时把启动计划也撤掉，避免 60 秒内重开/重载又重放旧演出。 */
      if (patch.petDanmakuMode === 'off') {
        launchBurstState = null
        try { writeWinStateSafe() } catch { }
      }
      log(`窗口指令已应用（${from}）：${JSON.stringify(patch)}`)
      if (!note) note = Object.keys(patch).join(',')
    } else if (c.hide !== true) {
      log(`窗口指令没认出可应用的字段（${from}，原文键：${Object.keys(c).join(',')}）`)
      note = 'unknown'
    }
    return note
  }
  /** 窗口的「意图文件」：窗口写 pet-cmd.json，keeper 每拍读它 → 应用到 cfg → 删掉。
   *  at 超过 2 分钟的视为陈旧丢弃。
   *  ⚠️ 这条路现在是**兜底**，不是主路（见 cmdToPatch 上面那段）。 */
  const applyPetCmd = () => {
    try {
      if (!existsSync(cmdFile)) return
      const c = readJson(cmdFile, null)
      if (!c) { try { rmSync(cmdFile, { force: true }) } catch { /* 无所谓 */ } return }
      const age = Date.now() - Number(new Date(c.at).getTime() || 0)
      if (!Number.isFinite(age) || age > 120_000) { try { rmSync(cmdFile, { force: true }) } catch { /* 无无所谓 */ } return }
      applyPetCommand(c, '意图文件')
      try { rmSync(cmdFile, { force: true }) } catch { /* 无所谓 */ }
    } catch { /* 意图文件坏了也不致命 */ }
  }
  /* ══════════════════════════════════════════════════════════════════════
     ⭐ 她的眼睛（主人 2026-10-24 定的设计初衷，原话）：
        「设计的初衷是为了看见这个宠物，就是你，在干嘛，光看你思考干活，
          但是不知道在干嘛，所以才让她有个文本框用拟人的口吻在显示你在干嘛」
        「我的意思是要像人一样」

     ⇒ 光有随机台词不够，她得**真的知道主人此刻在做什么**。
       用 sessionQuery 读最近活跃会话的最新事件，交给 lib/pet-observe.mjs
       翻成鱼话（纯本地模板，不调模型 —— 每 10 秒一次太贵）。

     🔴 红线：
       · 只读（sessionQuery 全是读方法），绝不改任何会话
       · 读不到就**退回状态播报**，绝不编"她在忙什么"
       · 每一跳都带超时 —— keeper 是 10 秒节奏，挂一次就整段失联

     🔴🔴 2026-10-26：这段逻辑本来在包里（lib/pet-observe.mjs），搬家后没人调用，
        所以她永远只在念状态文件里那句陈旧 activity。现在接回 keeperTick。
     ══════════════════════════════════════════════════════════════════════ */
  let observeFailUntil = 0
  let observeDiagN = 0
  /** 带超时的 Promise：读会话可能卡住，绝不能拖死 keeper */
  const withTimeout = (p, ms, label) => new Promise((resolve) => {
    let done = false
    const t = setTimeout(() => {
      if (done) return
      done = true
      log(`${label} 超时 ${ms}ms -> 当作看不见`)
      resolve(null)
    }, ms)
    t.unref?.()
    Promise.resolve(p).then(
      (v) => { if (!done) { done = true; clearTimeout(t); resolve(v) } },
      (e) => { if (!done) { done = true; clearTimeout(t); log(`${label} 失败：${e?.message ?? e}`); resolve(null) } },
    )
  })
  /** 读一个会话的最新事件并翻译成她的话；读不到返回 null（不编） */
  const observeOne = async (sq, sid, diag) => {
    try {
      const events = await withTimeout(sq.listEvents(sid), 4000, 'observe.listEvents')
      if (!Array.isArray(events)) {
        if (diag) log('她的眼睛：listEvents 不是数组 -> 退回状态播报')
        return null
      }
      const t = translateEvents(events)
      if (!t) {
        if (diag) log(`她的眼睛：读了 ${events.length} 条事件，最近 40 条里没有能翻译的 -> 退回状态播报`)
        return null
      }
      if (!t.say) {
        if (diag) log(`她的眼睛：翻译出 ${t.kind}（这一步没什么好说的）-> 退回状态播报`)
        return null
      }
      if (diag) log(`她的眼睛：看见了 ${t.kind} -> ${t.say}`)
      return t
    } catch { return null }
  }
  const observeMaster = async () => {
    if (Date.now() < observeFailUntil) return null
    const diag = (++observeDiagN % 30 === 1)
    try {
      const sq = (() => { try { return ctx.get?.('sessionQuery') } catch { return null } })()
      if (!sq || typeof sq.listSessions !== 'function') {
        observeFailUntil = Date.now() + 60_000
        if (diag) log('她的眼睛：sessionQuery 拿不到（宿主没提供这个服务）-> 退回状态播报')
        return null
      }
      const recs = await withTimeout(sq.listSessions(), 4000, 'observe.listSessions')
      if (!Array.isArray(recs) || !recs.length) {
        if (diag) log('她的眼睛：listSessions 返回空 -> 退回状态播报')
        return null
      }
      const cur = recs[0]
      const sid = cur?.header?.id
      if (!sid) {
        if (diag) log('她的眼睛：第一个会话没有 header.id -> 退回状态播报')
        return null
      }
      // 子会话（subagent）不是主人在说话 ⇒ 往上找根会话
      if (cur.header.origin === 'subagent') {
        const root = recs.find((r) => r.header && r.header.origin !== 'subagent')
        if (!root) return null
        return await observeOne(sq, root.header.id, diag)
      }
      return await observeOne(sq, sid, diag)
    } catch (e) {
      observeFailUntil = Date.now() + 30_000
      log(`她的眼睛看不见主人在干嘛（30 秒内不再试）：${e?.message ?? e}`)
      return null
    }
  }
  /* ⭐ 2026-10-28：直播模式的碎碎念 —— 只从直播池里抽，
     不再读主人的 DSH 会话（直播观众不该听到「主人在改代码」）。
     每 15 秒一句，洗牌袋一轮不重复，跟普通模式同一个节奏。 */
  let liveChatterBag = []
  let liveChatterFor = ''
  const liveChatterLine = () => {
    const pid = cfg.petPersona
    const pl = loadPersona(pid)?.live || {}
    const common = liveDoc() || {}
    const pool = (Array.isArray(pl.chatter) && pl.chatter.length)
      ? pl.chatter
      : (Array.isArray(common.chatter) ? common.chatter : [])
    if (!pool.length) return ''
    if (liveChatterFor !== pid) { liveChatterFor = pid; liveChatterBag = [] }
    if (!liveChatterBag.length) {
      liveChatterBag = pool.slice()
      for (let i = liveChatterBag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        const t = liveChatterBag[i]; liveChatterBag[i] = liveChatterBag[j]; liveChatterBag[j] = t
      }
    }
    return liveChatterBag.pop() || ''
  }

  /** 状态文件里那句"她在干嘛"的兜底台词（看不见主人时才有机会说话） */
  const stateLine = (st) => {
    if (st === 'run' || st === 'watch') {
      return personaLine('run', '鱼在旁边看着呢，有动静就说')
    }
    if (st === 'error') return personaLine('error', '诶…刚才那步没成，鱼再试一次')
    return personaLine('idle', '鱼在发呆…顺便等主人叫我')
  }

  const keeperTick = () => {
    try {
      applyPetCmd()
      /* 桌宠可见性变化（退出/隐藏/叫她回来）：同步电影后台生命周期。
       * 面板/窗口指令保存后会立刻调 keeperTick；普通情况 10 秒兜底。 */
      try { syncMovieBackground() } catch (e) { log('[movie] 后台生命周期同步失败：' + String(e?.message || e)) }
      /* 🔴🔴 2026-11-20 主人：「还有问题就是这两天日记怎么是空的？」
       *
       * ## 真因（不是"没素材"，是**根本没人按时叫她写**）
       *   `maybeThought()` 原来只挂在 4 个地方，全部是「她**说出一句话之后**」：
       *     · speakActivity 成功说了 → 记一条
       *     · 有屏幕权限的兜底播报说了 → 记一条
       *     · 老路径 idle 台词说了 → 记一条
       *     · 法官开庭说了 → 记一条
       *   ⇒ 她安静不说话的那段时间，**一条心事都不会记**。
       *   实测这两天的数据：11-19 只有 1 条（22:52），11-20 只有 2 条（13:48 / 15:33）——
       *   那正好是她"开口"的时刻，其余时间全是空的。
       *   而 `petThoughtGap` 默认 45 分钟、每天上限 8 条，本来该有 8 条。
       *
       * ## 改法
       *   把"记心事"从「说完话的副作用」改成**按时间自己走的一条线**：
       *   keeperTick（每 10 秒一拍）里调一次 maybeThought()。
       *   它自带三重闸（时段 08:00–00:30 / 每日上限 8 条 / 45–90 分钟间隔），
       *   所以每 10 秒调一次**不会**变成流水账 —— 到点才写，没到点立刻返回。
       *   ⚠️ 原来的 4 个调用点**保留**（说完话那一刻也记）：它们走同一个
       *     maybeThought() 和同一份 nextAt，所以不会重复记，只是"多一个机会"。
       */
      try { maybeThought() } catch { /* 心事记不下不影响 keeper */ }
      if (petOnPrev === true && !cfg.petOn) { try { rmSync(hideFile, { force: true }) } catch { /* 无所谓 */ } }
      petOnPrev = Boolean(cfg.petOn)
      const want = Boolean(cfg.petOn) && assetOk() && hostOk() && !existsSync(hideFile)
      /* 每个窗口进程的启动时刻（排障：算它活了多久就退出）。 */
      const spawnedAt = {}
      const spawnOne = (id) => {
        /* 🔴🔴 2026-11-20： PetHost 退出码实测是 **1**（不是 0、不是信号），
         *   而它自己的日志一条都没有 ⇒ 说明是**后台线程的未处理异常**把整个进程带走了，
         *   栈信息只写到 **stderr** —— 以前 `stdio: 'ignore'` 全扔了，什么都看不到。
         *   （UI 线程的异常有 DispatcherUnhandledException 兜着、会打 "DISPATCHER EXC"，
         *     trace 里一条都没有 ⇒ 只可能是后台线程。）
         *   ⇒ 现在把 stderr 接出来落到 host-stderr.log。
         *   已知：插件 dispose 时会主动收掉窗口进程，那次是 SIGTERM（正常）。 */
        let c
        try {
          c = spawn(hostExe(), id === 'partner' ? ['--instance', 'partner'] : [], {
            windowsHide: true,   // 只藏控制台；她的 WPF 窗口照常显示
            stdio: ['ignore', 'ignore', 'pipe'],
            // 家目录必须显式传：宿主默认会去猜，猜错了就读不到状态文件
            env: { ...process.env, DOUYIN_HOME: stateDir, DESKPET_HOME: stateDir },
          })
        } catch (e) {
          /* 万一 pipe 起不来（沙箱限制），退回 ignore，别把窗口拉不起来。 */
          log('窗口拉起失败（' + id + '）：' + String(e?.message || e))
          children[id] = null
          return
        }
        try {
          c.stderr?.on('data', (buf) => {
            try { appendFileSync(join(stateDir, 'host-stderr.log'), String(buf), 'utf8') } catch { }
          })
        } catch { }
        c.unref?.()
        spawnedAt[id] = Date.now()
        c.on('exit', (code, signal) => {
          children[id] = null
          /* 🔴🔴 2026-11-20 排障用：她每隔几十秒就被重拉一次（trace 里
           *   「=== PetHost v9 start」一天 400+ 次），而 PetHost 自己**没有**
           *   打出任何退出日志 ⇒ 光看它不知道是被谁杀的。
           *   这里把退出码/信号记下来：code=0 干净退出（自己决定退）、
           *   code≠0 崩溃、signal 非空 = 被外部杀。
           *   同时落到 host-exit.log（ctx.logger 只进 DSH 控制台，我读不到）。 */
          const uptime = Math.round((Date.now() - (spawnedAt[id] || Date.now())) / 1000)
          const line = `[${new Date().toISOString()}] exit id=${id} code=${code} signal=${signal ?? ''} uptime=${uptime}s`
          log(`窗口进程退出（${id}）code=${code} signal=${signal ?? ''} uptime=${uptime}s`)
          try { appendFileSync(join(stateDir, 'host-exit.log'), line + '\n', 'utf8') } catch { }
        })
        c.on('error', (e) => { log(`窗口拉起失败（${id}）：${e?.message ?? e}`); children[id] = null })
        children[id] = c
        log(`桌宠窗口已拉起（${id}，WebView2 引擎宿主）`)
      }
      if (want && !aliveOf('main') && Date.now() - spawning > 15_000) {
        const adopted = mainPidAlive()
        if (adopted) {
          /* ⭐（B19）手动起的那只还活着 ⇒ 认领，不再重拉互怼。 */
          if (adoptedMainPid !== adopted) { adoptedMainPid = adopted; log('认领手动启动的主宠 pid=' + adopted) }
        } else {
          spawning = Date.now()
          let onboarding = false, presetHello = ''   // try 外的亮相判断要用，所以提出来
          try {
            /* ⭐ 2026-11-09 P1：第一次启动时她先开口 —— 不是"你回来啦"，
             *   而是"我叫小鱼。你呢，我该怎么叫你呀？"。老用户走原来的欢迎语，
             *   并在纪念日（第 7/30/100/365 天）主动提一句。 */
            personaStore.ensureFirstMeet()
            const seen = (() => { try { return emotion.onSeen() } catch { return { reconnect: false } } })()
            /* ⚠️ onboarding / presetHello 在 try 外也要用（下面定亮相用）—— 所以是 let 出块声明 */
            onboarding = (() => { try { return personaStore.needsOnboarding() } catch { return false } })()
            presetHello = onboarding
              ? personaStore.onboardingPrompt()
              : (seen?.reconnect ? seen.line : (heart?.welcomeLine?.() || personaStore.anniversaryLine() || ''))
            if (onboarding) {
              /* 第一次见面必须原话 —— onboardingPrompt 的措辞是流程的一部分，不现编。 */
              if (presetHello) { say(presetHello) }
              heart?.markSeen?.()
            } else if (presetHello) {
              heart?.markSeen?.()
              /* ⭐⭐ 2026-11-12 陪伴感 P0-2：回来那句话用真实素材现编（预写句只当兜底）。
               *   原来三层问候全是预写（emotion 短/中/长三档、heart 固定 3 句、纪念日一句）
               *   ⇒ 每次回来听同一句，是全插件预设感最重的时刻。
               *   素材全是真的：heart 的 moments/careNotes、vault 最新情节摘要、
               *   离开时长、时段、心情、纪念日 —— 模型只负责组织成一句她的话。
               *   ⚠️ 失败/超时(6.5s)/像机器 ⇒ 原样退回预写句，永远有话可说。
               *   ⚠️ keeper 不是 async：fire-and-forget 的 rejection 必须自己兜住。 */
              const genTask = (async () => {
                const materials = collectGreetingMaterials({
                  hoursAway: Number(seen?.hoursAway) || 0,
                  heartState: (() => { try { return heart?.state?.() || null } catch { return null } })(),
                  episode: (() => { try { return (vault?.recentEpisodes?.(1) || [])[0]?.summary || '' } catch { return '' } })(),
                  moodLabel: (() => { try { return mood?.state?.()?.label || '' } catch { return '' } })(),
                  anniversaryLine: (() => { try { return personaStore.anniversaryLine() || '' } catch { return '' } })(),
                })
                const P = loadPersona(cfg.petPersona) || {}
                const chat = (() => { try { return pickRoute() } catch { return null } })()
                return generateGreeting({ chat, persona: P, materials, log })
              })()
              genTask.then((line) => { try { say(line || presetHello) } catch { } })
                .catch(() => { try { say(presetHello) } catch { } })
            }
          } catch { }
          /* ⭐ 亮相：只有见面（有问候）这一场她挥个小手 —— 平时重启她只是安静回来，不打扰 */
          entranceUntil = (onboarding || presetHello) ? Date.now() + 8000 : 0
          writeWinState()
          spawnOne('main')        }
      } else if (!want && aliveOf('main')) {
        try { children.main?.kill() } catch { /* 已经没了 */ }
        children.main = null
        log('桌宠已收（开关关 / 素材缺 / 她在休息）')
      } else if (!want && adoptedMainPid) {
        killAdoptedMain()
        log('桌宠已收（含手动启动的那只）')
      }
      /* ⭐ 第二只：常驻，或「仅表演时」在双口相声窗口内出现。
       *  partner 的状态文件由 writeWinState(null,'partner') 单独写，不跟主宠抢。 */
      /* ⭐（B23）认领的手动主宠也算"活着"：碎碎念不停、双口能召出搭档。 */
      const mainUp = aliveOf('main') || Boolean(mainPidAlive())
      const wantPartner = want && mainUp && cast.partnerVisible(crosstalkActive())
      if (wantPartner && !aliveOf('partner') && Date.now() - spawningPartner > 15_000) {
        spawningPartner = Date.now()
        writeWinState(null, 'partner')
        spawnOne('partner')
      } else if (!wantPartner && aliveOf('partner')) {
        try { children.partner?.kill() } catch { /* 已经没了 */ }
        children.partner = null
        log('搭档已收（不在表演窗口 / 主宠不在了）')
      }
      if (want) writeWinState()
    } catch (e) { log(`keeper 出错（已兜住）：${e?.message ?? e}`) }
  }

  /* ⭐ 她的「所思所想」轮（15 秒一拍，比 keeper 慢一点、比她的耐心快一点）
   *   优先级：① 看得见主人在干嘛就说那个（真事） ② 看不见就说自己在干嘛
   *   ⚠️ 一律走 say() —— 它写状态文件（页面 500ms 快通道会推上去）+ 记日记。
   *   🔴 这个 tick 是 async：异常必须自己兜住，未捕获的 rejection 会杀掉整个宿主。 */
  let thinkBusy = false
  let lastSaidAt = 0
  let lastThinkSaid = ''
  const thinkTick = async () => {
    if (thinkBusy) return
    thinkBusy = true
    try {
      // 窗口没在跑 ⇒ 她不在屏幕上，说什么都没人看（也别记进日记）
      const alive = anyAlive()
      if (!alive || !cfg.petOn) return
      // 15 秒一句新话：比状态文件 2 秒刷新慢，但不会让气泡字一直闪
      if (Date.now() - lastSaidAt < 15_000) return
      /* ⭐ 2026-11-07：表达层优先。活动事实只负责“判断”，
       *   这里让 speechEngine 决定要不要说、用谁的口吻说。
       *   它已经沉默时也不再回退到预设台词 —— 否则又变成复读机。 */
      if (cfg.petSubtitleMode !== 'live') {
        const act = (() => { try { return activityTracker ? activityTracker.state() : null } catch { return null } })()
        if (act && speechEngine) {
          const r = speakActivity(act)
          if (r && r.speak) {
            lastSaidAt = Date.now()
            try { maybeThought() } catch { /* 心事记不下不影响 */ }
            return
          }
          /* 有活动事实但这一拍没话说：允许沉默，不写预设。 */
          return
        }
      }
      /* 没有活动状态机的旧环境：保留原来的“观察会话/状态播报”兜底。
       * 屏幕权限开着时，自动碎碎念仍走 perceiver 的真实观察。 */
      if (readVisionStore().petVisionOn) {
        try { maybeThought() } catch { /* 心事记不下不影响她说话 */ }
        return
      }
      let said = ''
      if (cfg.petSubtitleMode === 'live') {
        /* 直播间模式：她嘴里嘀咕的必须是给观众听的，而且**绝不能**
           读主人的会话（那是私事，不是直播内容）。 */
        said = liveChatterLine()
      } else {
        try {
          const ob = await observeMaster()
          if (ob && ob.say) said = ob.say
        } catch { /* 看不见就算了，走下面的状态播报 */ }
        if (!said) said = stateLine(linkState().state)
      }
      /* ⭐ 2026-11-06：同一条 DSH 事件可能连续几拍翻译出同一句话；
       *   如果一直往 activity 里写同一句，气泡看起来就是“不刷新”。
       *   同句时换一句人格空闲台词，仍相同就跳过这一拍。 */
      if (!said || said === lastThinkSaid) {
        /* ⚠️ 不用 linkState().state 的 sleep 分支：那可能是抖音插件“没在刷”的休眠态，
         *    写成 Zzz 会和主人正在用电脑的实际状态打架。这里用她的 neutral idle 台词。 */
        const alt = stateLine('idle')
        if (alt && alt !== lastThinkSaid) said = alt
      }
      if (!said || said === lastThinkSaid) return
      lastThinkSaid = said
      lastSaidAt = Date.now()
      say(said)
      /* ⭐ 2026-10-26：她"想事情"的这一刻 ⇒ 偶尔记一条**心事**。
       *   主人：「内容不是记录做了什么事，是心事啊！」
       *   ⚠️ 走 maybeThought()：它自带冷却 ⇒ 不会变成流水账。 */
      try { maybeThought() } catch { /* 心事记不下不影响她说话 */ }
    } catch (e) {
      log(`她的思所思所想出错（已兜住）：${e?.message ?? e}`)
    } finally { thinkBusy = false }
  }

  try {
    const t = setInterval(keeperTick, 10_000)
    t.unref?.()
    keeperTick()
    // 她的眼睛：15 秒一拍（keeper 10 秒是窗口生命周期，不必绑在一起）
    const t2 = setInterval(() => { thinkTick().catch(() => {}) }, 15_000)
    t2.unref?.()
    ctx.effect(() => () => {
      clearInterval(t); clearInterval(t2)
      for (const id of ['main', 'partner']) {
        try { children[id]?.kill() } catch { /* 收摊 */ }
        children[id] = null
      }
      killAdoptedMain()   /*（B19）手动启动的那只也一并收掉 */
    }, 'deskpet: 窗口守护 + 她的眼睛')
  } catch (e) { log(`keeper 没起来：${e?.message ?? e}`) }

  /* ══════════════════════════════════════════════════════════════════════
     HTTP /api/deskpet/*
     ──────────────────────────────────────────────────────────────────────
     页面（tools/pet-page/pet.js）调的接口就这 5 个：
       GET  /state                面板用
       GET  /config   POST /config
       GET  /pet/diary   /pet/diary/days   /pet/asset/{sprite|psd}
       POST /pet/chat            她说话（真人输入 → 她的回复）
       GET  /pet/reply?since=N   把"真模型/会话"的回复取回页面
       GET  /pet/tts?text=...    语音（回 audio/mpeg 二进制）
     ══════════════════════════════════════════════════════════════════════ */
  const sendJson = (res, code, obj) => {
    try {
      const b = Buffer.from(JSON.stringify(obj), 'utf8')
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': b.length,
        'cache-control': 'no-store',
        // 面板在 DSH 的 origin、页面在宿主的 8611 —— 两边都要能读
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
      })
      res.end(b)
    } catch { /* 头已经发出去了就算了 */ }
  }
  const readBody = (req) => new Promise((resolve) => {
    let data = ''
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    req.on('data', (c) => { data += c; if (data.length > 200_000) { data = ''; finish({}); req.destroy() } })
    req.on('end', () => { try { finish(JSON.parse(data || '{}')) } catch { finish({}) } })
    req.on('error', () => finish({}))
  })

  /** 导入 .dshpet 用：读原始二进制。readBody 只收 JSON 且 200KB 就掐断，
   *  PSD 动辄 10MB，绝不能走它。 */
  const readRawBody = (req, max = 128 * 1024 * 1024) => new Promise((resolve, reject) => {
    const chunks = []
    let n = 0, done = false
    const finish = (fn, v) => { if (!done) { done = true; fn(v) } }
    req.on('data', (c) => {
      n += c.length
      if (n > max) { finish(reject, new Error('包太大')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => finish(resolve, Buffer.concat(chunks)))
    req.on('error', (e) => finish(reject, e))
  })

  /** 素材白名单：只许取 sprite/psd 目录下的 png/psd/json —— 别把 /pet/asset/ 做成任意文件读 */
  const assetWhitelist = new Set(['.png', '.psd', '.json', '.wav'])
  const serveAsset = (res, key) => {
    try {
      const rel = String(key || '').replace(/\\/g, '/')
      let full = null
      if (rel.startsWith('skins/')) {
        /* 导入形象：/pet/skin/asset/<id>/<file>。id 与 rel 都由 pet-skin 再校验一遍，
         *  越界 / 非法后缀 / 不存在一律 404，不做任意文件读。 */
        const rest = rel.slice('skins/'.length)
        const slash = rest.indexOf('/')
        const id = slash > 0 ? rest.slice(0, slash) : ''
        let file = ''
        try { file = slash > 0 ? decodeURIComponent(rest.slice(slash + 1)) : '' } catch { file = '' }
        full = id ? skins.assetPath(id, file) : null
      } else if (/^(sprite|psd)\//.test(rel) && !rel.includes('..')
        && assetWhitelist.has(extname(rel).toLowerCase())) {
        const cand = join(pluginDir, 'assets', 'pet', rel)
        if (existsSync(cand) && statSync(cand).isFile()) full = cand
      }
      if (!full) return sendJson(res, 404, { ok: false, error: '不认识的素材' })
      const buf = readFileSync(full)
      const ext = extname(full).toLowerCase()
      const ct = ext === '.png' ? 'image/png' : ext === '.json' ? 'application/json; charset=utf-8'
        : ext === '.wav' ? 'audio/wav' : 'application/octet-stream'
      res.writeHead(200, {
        'content-type': ct, 'content-length': buf.length, 'cache-control': 'public, max-age=300',
        'access-control-allow-origin': '*',
      })
      res.end(buf)
    } catch (e) { sendJson(res, 500, { ok: false, error: String(e?.message ?? e) }) }
  }

  /** Pet Studio 静态页：只放行白名单里的页面文件 + engine/ 下的引擎脚本。
   *  Studio 是同源页，engine 脚本必须同源才 fetch 得到 PSD；绝不开放任意文件读。 */
  const STUDIO_STATIC = new Set(['index.html', 'studio.js', 'studio.css'])
  const STUDIO_ENGINE = new Set(['ag-psd.min.js', 'rigger.js', 'renderer.js', 'runtime.js',
    'genericparts.js', 'motion-core.js', 'app-reference.js', 'psd-worker.js'])
  const serveStudio = (res, rel) => {
    try {
      const r = String(rel || '')
      let full = null, ct = 'application/javascript; charset=utf-8'
      if (STUDIO_STATIC.has(r)) {
        /* 'index.html' 是路由别名，真正的文件叫 studio.html；
         *  别误指向 tools/pet-page/index.html（那是桌宠主页面）。 */
        full = join(pluginDir, 'tools', 'pet-page', r === 'index.html' ? 'studio.html' : r)
        if (r === 'index.html') ct = 'text/html; charset=utf-8'
        else if (r === 'studio.css') ct = 'text/css; charset=utf-8'
      } else if (r.startsWith('engine/') && STUDIO_ENGINE.has(r.slice('engine/'.length))) {
        full = join(pluginDir, 'tools', 'pet-page', 'engine', r.slice('engine/'.length))
      }
      if (!full || !existsSync(full) || !statSync(full).isFile()) return sendJson(res, 404, { ok: false, error: '没有这个 Studio 文件' })
      const buf = readFileSync(full)
      res.writeHead(200, {
        'content-type': ct, 'content-length': buf.length, 'cache-control': 'no-cache',
        'access-control-allow-origin': '*',
      })
      res.end(buf)
    } catch (e) { sendJson(res, 500, { ok: false, error: String(e?.message ?? e) }) }
  }

  /* 跨源闸：写操作/状态里带窗口标题，不能让任意网页跨源调用。
   *
   * 🔴🔴 2026-11-07 统一收口（真 bug，实测）：
   *   之前只有 /pet/movie/* 和 studio/skin 那批路由各自调了这道闸，
   *   其余写路由**全是裸的**。实测带 `Origin: http://evil.example.com`：
   *     /pet/vision/config → 200（能开/关**截屏授权**）
   *     /pet/task         → 200（**真的起了一个任务**，跑起 Snapshot 步骤）
   *     /pet/cmd          → 200（能改任意开关）
   *     /config           → 200（能把她关掉）
   *     /pet/movie/setting→ 403（这条本来就有闸）
   *   ⇒ 现在**所有写路由**统一在入口过闸，不再一条条漏网。
   *
   * 放行三种（别把正常的也拦了）：
   *   ① 没有 Origin —— curl / 本机进程 / **PetHost 同源代理**
   *      （代理**故意不转发**浏览器的 Origin/Host，见 PetHost.cs ProxyToDsh）
   *   ② Origin 的 host == 请求的 host —— DSH 面板同源
   *   ③ Origin 是 127.0.0.1/localhost 且端口在 PetHost 代理段（8611-8616）
   */
  const PETHOST_PROXY_PORTS = new Set([8611, 8612, 8613, 8614, 8615, 8616])
  const isTrustedLocalRequest = (req) => {
    try {
      const origin = String(req.headers?.origin || '').trim()
      if (!origin) return true
      const u = new URL(origin)
      const host = String(req.headers?.host || '').toLowerCase()
      if (u.host.toLowerCase() === host) return true
      const isLoop = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]'
      if (!isLoop) return false
      const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
      return PETHOST_PROXY_PORTS.has(port)
    } catch { return false }
  }

  /* ⭐ 2026-11-08 P2：拆出去的路由组（lib/pet-routes.mjs）。
   *   新增功能优先往这里加，别再往下面的 handle() 里堆 ——
   *   2026-11-08 第二轮拆分后 handle() 只剩鉴权 + 分发（约 180 行），
   *   各业务组在下面的 handleXxxRoutes 里。 */
  const routeTable = createRouteTable([
    /* ⭐ 2026-11-14 只读记忆 brief：必须排在最前 —— createMemoryRoutes 会吞掉
       整个 `/api/deskpet/pet/memory/` 前缀，放在它后面永远轮不到（第一次就踩了）。 */
    ({ req, res, path, method }) => {
      if (method !== 'GET' || path !== '/api/deskpet/pet/memory/brief') return false
      try {
        const u = new URL(req.url, 'http://x')
        const r = memoryBrief(u.searchParams.get('q') || '', {
          topK: u.searchParams.get('topK') || undefined,
          maxChars: u.searchParams.get('maxChars') || undefined,
        })
        sendJson(res, 200, { ok: true, source: 'deskpet', ...r })
      } catch (e) {
        sendJson(res, 200, { ok: false, source: 'deskpet', text: '', items: [], error: String(e?.message || e) })
      }
      return true
    },
    createMemoryRoutes({ vault, cfg, sendJson, readBody, summarizeMemoryDay, dayKey, memoryStore }),
    /* 日记/心事组：thoughtState / lastThoughtAt 是 let 变量，闭包外改不了，
     * 用 setter 注进去（不把这两个变量改成全局）。 */
    createDiaryRoutes({
      diaryRead, diaryDays, diaryAdd, dayKey, cfg, vault,
      diarySummaryRead, diarySummaryGenerate,
      thoughtRead, thoughtDays, thoughtAddTo, stateDir,
      ensureThoughtState, thoughtGapMsOf, thoughtStateWriteTo,
      setThoughtState: (v) => { thoughtState = v },
      setLastThoughtAt: (v) => { lastThoughtAt = v },
      sendJson, readBody,
    }),
    /* 只读观测组：用 getter 传（activityTracker / judgeEngine 是在后面才赋值的）。 */
    createObserveRoutes({
      getActivityTracker: () => activityTracker,
      getWindowWatchState: () => windowWatchState,
      getJudgeEngine: () => judgeEngine,
      getTaskArchive: () => taskArchive,
      sendJson,
    }),
  ])

  /* ── 形象库路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleSkinRoutes = async (req, res, path) => {
    if (req.method === 'GET' && path === '/api/deskpet/pet/skin/list') {
      return sendJson(res, 200, skinPayload())
    }
    if (req.method === 'GET' && path.startsWith('/api/deskpet/pet/skin/asset/')) {
      return serveAsset(res, 'skins/' + path.slice('/api/deskpet/pet/skin/asset/'.length))
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/import') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const u = new URL(req.url, 'http://x')
        const buf = await readRawBody(req)
        const skin = skins.install(buf, { force: u.searchParams.get('force') === '1' })
        writeWinState()
        return sendJson(res, 200, { ok: true, skin, skins: skins.list() })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    /* 直接导入原始 PSD：只校验文件头，图层由 Studio/运行时解析。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/import-psd') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const u = new URL(req.url, 'http://x')
        const buf = await readRawBody(req, 64 * 1024 * 1024)
        let layers = []
        try { layers = JSON.parse(u.searchParams.get('layers') || '[]') } catch { layers = [] }
        const skin = skins.installFromPsd(buf, { name: u.searchParams.get('name') || '', layers })
        writeWinState()
        return sendJson(res, 200, { ok: true, skin, ...skinPayload() })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    /* 浏览器用 ag-psd 生成的缩略图（PNG binary）落盘成卡片预览。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/preview') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const u = new URL(req.url, 'http://x')
        const buf = await readRawBody(req, 5 * 1024 * 1024)
        const url = skins.writePreview(String(u.searchParams.get('id') || ''), buf)
        return sendJson(res, 200, { ok: true, previewUrl: url })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/rename') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        const skin = skins.rename(String(body?.id || ''), body?.name)
        writeWinState()
        return sendJson(res, 200, { ...skinPayload(), skin })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/settings') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        const skin = skins.updateSettings(String(body?.id || ''), {
          voiceId: body?.voiceId,
          voicePitch: body?.voicePitch,
          voiceRate: body?.voiceRate,
          voiceSample: body?.voiceSample,
          actions: body?.actions,
          actionsMode: body?.actionsMode,
          expressionMode: body?.expressionMode,
          callAddress: body?.callAddress,
          callSelfName: body?.callSelfName,
        })
        writeWinState()
        return sendJson(res, 200, { ...skinPayload(), skin })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    /* ⭐⭐ 2026-11-07：这张形象卡**实际**会用哪个声音？
     *   为什么要这个接口：试听原来在**前端**自己找档案，运行时在**后端**解析，
     *   两套逻辑 ⇒ 内置小鱼的声音被忽略时，试听听到的和实际发出来的不是一个声。
     *   ⇒ 现在两边都走这一份解析，试听**不可能**和实际分叉。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/skin/voice/resolve') {
      try {
        const u = new URL(req.url, 'http://x')
        const id = String(u.searchParams.get('id') || '').trim()
        const persona = String(u.searchParams.get('persona') || cfg.petPersona || 'infp')
        if (!id) return sendJson(res, 200, { ok: false, error: '没给形象 id' })
        /* ⚠️ 解析顺序必须和运行时一致（lib/pet-cast.mjs resolve()）：
         *   ① 角色绑定（表演时）② 形象卡自己的 voiceId（跟人格→人格档案→不绑定）
         *   ③ 音调：形象卡覆盖 > 档案自带 */
        const roleCfg = (() => {
          try {
            const c = cast.read()
            const b = (c.bindings || {}).roles || {}
            const style = String((c.crosstalk || {}).style || 'solo')
            return b[style === 'duo' ? 'dou' : 'talk'] || {}
          } catch { return {} }
        })()
        const voiceId = String(roleCfg.voiceId || '') || skins.voiceIdFor({ persona, skinId: id })
        const p = voiceId ? voices.get(voiceId) : null
        const pitchOverride = skins.voicePitchFor ? skins.voicePitchFor(id) : ''
        const rateOverride = skins.voiceRateFor ? skins.voiceRateFor(id) : ''
        const globalVoice = String((readJson(join(stateDir, 'voice-settings.json'), {}) || {}).voice || DEFAULT_VOICE)
        return sendJson(res, 200, {
          ok: true,
          skinId: id,
          voiceId,
          profileName: p ? p.name : '',
          /* 没绑档案 ⇒ 用全局声音（和页面 myVoice 的回落一致） */
          voice: (p && p.voice) || globalVoice,
          provider: (p && p.provider) || 'edge',
          pitch: pitchOverride || (p && p.pitch) || '+0Hz',
          rate: rateOverride || (p && p.rate) || '+0%',
          usingGlobal: !p,
          sample: (skins.voiceSampleFor && skins.voiceSampleFor(id)) || (p && p.sample) || '你好呀，我是小鱼～',
        })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/use') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        const id = skins.use(String(body?.id || ''), cfg.petPersona)
        writeWinState()
        return sendJson(res, 200, { ...skinPayload(), current: id })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/delete') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        skins.remove(String(body?.id || ''))
        writeWinState()
        return sendJson(res, 200, skinPayload())
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/bind') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        const s = skins.bind(String(body?.id || ''), {
          personas: Array.isArray(body?.personas) ? body.personas : undefined,
          voiceId: body?.voiceId === undefined ? undefined : String(body.voiceId || ''),
        })
        writeWinState()
        return sendJson(res, 200, { ...skinPayload(), skin: s })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    /* 冲突时选主形象 / 人格默认语音档案 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/primary') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        skins.setPrimary(String(body?.persona || ''), String(body?.id || ''))
        writeWinState()
        return sendJson(res, 200, skinPayload())
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/skin/persona-voice') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        skins.setPersonaVoice(String(body?.persona || ''), String(body?.voiceId || ''))
        writeWinState()
        return sendJson(res, 200, skinPayload())
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    return false
  }

  /* ── 语音档案库路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleVoiceProfileRoutes = async (req, res, path) => {
    /* ── 语音档案库：音色 / 音调 / 语速 / 试听 ── */
    if (req.method === 'GET' && path === '/api/deskpet/pet/voice/profiles') {
      /* ⭐（B20）把服务白名单下发给面板 —— 档案里选了不认识的服务时别再静默回落。 */
      return sendJson(res, 200, { ok: true, profiles: voices.list(), providers: VOICE_PROVIDERS })
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/voice/profiles') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        const profile = voices.upsert(body?.profile || body)
        writeWinState()
        return sendJson(res, 200, { ok: true, profile, profiles: voices.list() })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/voice/profiles/delete') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const body = await readBody(req)
      try {
        voices.remove(String(body?.id || ''))
        writeWinState()
        return sendJson(res, 200, { ok: true, profiles: voices.list() })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    /* 试听前：清掉待念队列 + 让页面停掉正在念的那句，避免两个声音打架。
     * 音频本身仍走现成的 /pet/tts（带 voice/provider/pitch/rate），不另造合成器。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/voice/preview/stop') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        for (const k of ['chat', 'say', 'quip', 'crosstalk', 'dm', 'game', 'movie', 'companion', 'thought', 'notice']) {
          try { clearKindBoth(k) } catch { }
        }
        /* ⭐（B38）相声拍被清了 = 表演中断 —— 「仅表演时」的搭档当场收回，
         *  别让它在原地静站满 5 分钟表演窗口。 */
        crosstalkUntil = 0
        try { keeperTick() } catch { }
        writeWinState({ voice_pause_at: Date.now() })
        /* ⭐（B9）搭档那边也要闭嘴 —— 双口常驻时试听不该被搭档的声音打架。 */
        writeWinState({ voice_pause_at: Date.now() }, 'partner')
        return sendJson(res, 200, { ok: true, paused: true })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) }) }
    }
    return false
  }

  /* ── 创意工坊路由（2026-12-15）────────────────────────────────────
   *  这里只做「转发 + 闸」：索引/缓存/安装/导出全在 lib/pet-workshop.mjs。
   *  🔴 三道闸：
   *    ① 宿主准入：由外层 /api/deskpet 路由的 requestRejectionStatus 统一做；
   *    ② 同源闸：install / export / refresh 是写操作或吐本地素材，
   *       一律过 isTrustedLocalRequest（防任意网页拉走本地 PSD）；
   *    ③ 这里的每个接口都 try/catch —— 抛出会带崩宿主进程。
   */
  const handleWorkshopRoutes = async (req, res, path) => {
    const base = '/api/deskpet/pet/workshop/'
    if (req.method === 'GET' && path === base + 'status') {
      try { return sendJson(res, 200, workshop.status()) }
      catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'GET' && path === base + 'list') {
      try {
        const u = new URL(req.url, 'http://x')
        const r = await workshop.list({
          q: u.searchParams.get('q') || '',
          tag: u.searchParams.get('tag') || '',
          tags: u.searchParams.get('tags') || '',
          category: u.searchParams.get('category') || '',
          sort: u.searchParams.get('sort') || 'newest',
          force: u.searchParams.get('force') === '1',
        })
        return sendJson(res, 200, r)
      } catch (e) {
        /* 列表失败也要给面板一个能显示的形状（items 空 + 人话原因）。 */
        return sendJson(res, 200, { ok: false, items: [], total: 0, error: String(e?.message ?? e) })
      }
    }
    if (req.method === 'GET' && path === base + 'item') {
      try {
        const u = new URL(req.url, 'http://x')
        return sendJson(res, 200, await workshop.getItem(u.searchParams.get('id') || ''))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'GET' && path === base + 'installed') {
      try {
        const u = new URL(req.url, 'http://x')
        return sendJson(res, 200, await workshop.installed({ force: u.searchParams.get('force') === '1' }))
      } catch (e) { return sendJson(res, 200, { ok: false, items: [], total: 0, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === base + 'uninstall') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const b = await readBody(req)
        const r = await workshop.uninstall(String(b?.id || ''))
        try { writeWinState() } catch { /* 状态写失败不影响卸载结果 */ }
        return sendJson(res, 200, { ...r, skins: skins.list() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'GET' && path.startsWith(base + 'local-media/')) {
      try {
        const name = decodeURIComponent(path.slice((base + 'local-media/').length))
        const file = workshop.localMediaPath(name)
        if (!file) return sendJson(res, 404, { ok: false, error: '没有这张图' })
        const low = file.toLowerCase()
        const type = low.endsWith('.png') ? 'image/png' : (low.endsWith('.webp') ? 'image/webp' : 'image/jpeg')
        const buf = readFileSync(file)
        res.writeHead(200, { 'content-type': type, 'content-length': String(buf.length), 'cache-control': 'no-cache' })
        res.end(buf)
        return true
      } catch (e) { return sendJson(res, 404, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === base + 'install') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const b = await readBody(req)
        const r = await workshop.install(String(b?.id || ''), {
          force: b?.force === true,
          setCurrent: b?.setCurrent === true,
        })
        try { writeWinState() } catch { /* 状态写失败不影响安装结果 */ }
        return sendJson(res, 200, { ...r, skins: skins.list() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'GET' && path === base + 'export') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const u = new URL(req.url, 'http://x')
        const r = workshop.exportSkin(u.searchParams.get('id') || '', {
          name: u.searchParams.get('name') || '',
          author: u.searchParams.get('author') || '',
          version: u.searchParams.get('version') || '',
        })
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(r.bytes),
          /* id/version 已被形象库校验过（小写字母数字-_ 和数字段），这里再兜一次。 */
          'content-disposition': 'attachment; filename="' + String(r.filename).replace(/[^0-9A-Za-z._-]/g, '_') + '"',
          'x-dshpet-sha256': r.sha256,
          'cache-control': 'no-store',
        })
        res.end(r.buf)
        return true
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === base + 'refresh') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try { return sendJson(res, 200, await workshop.refresh()) }
      catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) }) }
    }
    return false
  }

  /* ── Pet Studio 路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleStudioRoutes = async (req, res, path) => {
    /* ── Pet Studio：表情设计台（设置存取 + 静态页）──
     *  2026-11-06：Windows 下改成系统浏览器独立窗口打开，不再嵌在设置页 iframe 里。
     *  ⚠️ API 必须排在静态路由之前，否则 /pet/studio/state 会被当文件找。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/studio/open') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const b = await readBody(req)
        const id = String(b?.skinId || 'builtin')
        const rawOrigin = String(ctx.webServer?.getOrigin?.() || '').replace(/\/+$/, '')
        if (!rawOrigin) return sendJson(res, 503, { ok: false, error: '读不到本地服务地址' })
        const url = rawOrigin + '/api/deskpet/pet/studio/?skin=' + encodeURIComponent(id)
        if (process.platform === 'win32') {
          const child = spawn('cmd.exe', ['/c', 'start', '', url], {
            windowsHide: true, detached: true, stdio: 'ignore',
          })
          child.unref?.()
        } else {
          return sendJson(res, 200, { ok: true, url, opened: false })
        }
        return sendJson(res, 200, { ok: true, url, opened: true })
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String(e?.message ?? e) })
      }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/studio/state') {
      const u = new URL(req.url, 'http://x')
      try { return sendJson(res, 200, { ok: true, state: studio.state(String(u.searchParams.get('skin') || 'builtin')) }) }
      catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/studio/export') {
      const u = new URL(req.url, 'http://x')
      try {
        const id = String(u.searchParams.get('skin') || 'builtin')
        const j = studio.exportSettings(id)
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="' + id.replace(/[^a-zA-Z0-9_-]/g, '_') + '-studio.json"',
        })
        return res.end(JSON.stringify(j, null, 2))
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/studio/save') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      /* ⭐（B8）表情库攒多了 JSON 会超过 readBody 的 200KB —— 走 raw 通道，2MB 封顶。 */
      let b = null
      try {
        const raw = await readRawBody(req, 2 * 1024 * 1024)
        b = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''))
      } catch (e) { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON：' + String(e?.message ?? e) }) }
      try {
        const id = String(b?.skinId || 'builtin')
        /* ⭐（B35）两份都先校验通过才落盘 —— rig 失败不会留下"新表情配旧 rig"的半份保存。 */
        studio.validateExpressions(b?.expressions)
        studio.validateRig(b?.rig)
        studio.writeExpressions(id, b?.expressions)
        studio.writeRig(id, b?.rig)
        writeWinState()
        return sendJson(res, 200, { ok: true, state: studio.state(id) })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/studio/import') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      let b = null
      try {
        const raw = await readRawBody(req, 2 * 1024 * 1024)
        b = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''))
      } catch (e) { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON：' + String(e?.message ?? e) }) }
      try {
        const id = String(b?.skinId || 'builtin')
        const st = studio.importSettings(id, b?.settings)
        writeWinState()
        return sendJson(res, 200, { ok: true, state: st })
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }
    if (req.method === 'GET' && (path === '/api/deskpet/pet/studio' || path.startsWith('/api/deskpet/pet/studio/'))) {
      const rel = path === '/api/deskpet/pet/studio' ? 'index.html' : path.slice('/api/deskpet/pet/studio/'.length)
      return serveStudio(res, rel || 'index.html')
    }
    return false
  }

  /* ── 游戏专区路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleGameRoutes = async (req, res, path) => {
    /* ══ ⭐ 2026-11-01 阶段 1：游戏专区 API ══════════════════════════
     * 识别 / 实时理解 / 攻略问答 / 联网搜索 / 预设 / 档案 / 纠错。
     * 🔴 实时理解默认关；本组接口不会主动截屏，只有 /game/live 打开后
     *    /game/look 与 15s tick 才会调用 vision。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/game/state') {
      try { return sendJson(res, 200, await gameHub.state()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* ⭐⭐ 2026-11-27 弹幕纠错：主人看到疑惑的启动弹幕，一键删除 + 黑名单。
     *   body: { gameId, text }  →  { ok, removed }
     *   没传 gameId 时用当前游戏。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/danmaku-ban') {
      try {
        const b = await readPostBody(req)
        const gameId = String(b?.gameId || gameHub._S?.current?.scene?.appId || gameHub._S?.current?.id || '')
        const text = String(b?.text || '').trim()
        if (!gameId || !text) return sendJson(res, 200, { ok: false, error: '缺 gameId 或 text' })
        const r = launchCueStore.banLine(gameId, text)
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* 弹幕库内容（面板管理用）：看某个游戏现在存了什么，方便主人挑错。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/game/launch-cues') {
      try {
        const u = new URL(req.url, 'http://x')
        const id = String(u.searchParams.get('id') || gameHub._S?.current?.scene?.appId || '')
        const p = id && launchCueStore ? launchCueStore.profileOf(id) : null
        return sendJson(res, 200, p ? { ok: true, gameId: id, profile: p } : { ok: false, error: '没有这个游戏的弹幕库' })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/game/subjects') {
      try { return sendJson(res, 200, { ok: true, subjects: gameHub.listSubjects() }) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/game/profile') {
      try {
        const u = new URL(req.url, 'http://x')
        const id = String(u.searchParams.get('id') || gameHub._S?.current?.id || '')
        const p = gameHub.profileOf(id)
        return sendJson(res, 200, p ? { ok: true, profile: p } : { ok: false, error: '档案不存在' })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/identify') {
      try {
        const b = await readPostBody(req)
        const r = await gameHub.identify({ forceVision: Boolean(b.forceVision) })
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/confirm') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.confirmCandidate(b.name))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/select') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.select(String(b.id || '')))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/create') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.create({ name: b.name, aliases: b.aliases, version: b.version }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/prepare') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.prepare(String(b.id || '')))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/bridge/stop') {
      try {
        return sendJson(res, 200, gameHub.stopBridge())
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/live') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.setLive(Boolean(b.on)))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/look') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.understandNow({ reason: String(b.reason || 'game-manual') }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/ask') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.ask({ question: b.question, useSearch: b.useSearch !== false, forceSearch: Boolean(b.forceSearch) }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/search') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.searchNow({ query: b.query, note: '手动搜索' }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/fetch') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await gameHub.fetchPage(String(b.url || '')))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/progress') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, gameHub.setProgress({ currentQuest: b.currentQuest, level: b.level, area: b.area, notes: b.notes }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/remember') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, gameHub.remember({ text: b.text, category: b.category, source: b.source || 'web' }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/autosearch') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, { ok: true, autoSearch: gameHub.setAutoSearch(Boolean(b.on)) })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/preset/preview') {
      try {
        const b = await readPostBody(req, 10 * 1024 * 1024)
        return sendJson(res, 200, await gameHub.previewPreset({ filename: b.filename, text: b.text }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/preset/import') {
      try {
        const b = await readPostBody(req, 10 * 1024 * 1024)
        return sendJson(res, 200, await gameHub.importPreset({ id: b.id, filename: b.filename, text: b.text }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/correct') {
      try {
        const b = await readPostBody(req)
        const id = String(b.id || gameHub._S?.current?.id || '')
        const r = gameHub.store.correct('game', id, { factId: b.factId, wrong: b.wrong, right: b.right, category: b.category, version: b.version, conflict: b.conflict })
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/fact/update') {
      try {
        const b = await readPostBody(req)
        const id = String(b.id || gameHub._S?.current?.id || '')
        return sendJson(res, 200, gameHub.store.updateFact('game', id, String(b.factId || ''), { text: b.text, category: b.category }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/fact/delete') {
      try {
        const b = await readPostBody(req)
        const id = String(b.id || gameHub._S?.current?.id || '')
        return sendJson(res, 200, gameHub.store.removeFact('game', id, String(b.factId || '')))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/game/export') {
      try {
        const u = new URL(req.url, 'http://x')
        const id = String(u.searchParams.get('id') || gameHub._S?.current?.id || '')
        const text = gameHub.exportProfile(id)
        return sendJson(res, 200, text ? { ok: true, id, text } : { ok: false, error: '档案不存在' })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/backup') {
      try {
        const b = await readPostBody(req)
        const id = String(b.id || gameHub._S?.current?.id || '')
        return sendJson(res, 200, gameHub.backupProfile(id))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/delete') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, gameHub.deleteSubject(String(b.id || ''), b.confirm))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/guide/helpful') {
      try {
        const b = await readPostBody(req)
        const id = String(b.id || gameHub._S?.current?.id || '')
        return sendJson(res, 200, gameHub.store.setGuideHelpful('game', id, b.index, b.verdict))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* ⭐ 2026-11-01 主人澄清：攻略助手是**自动的**，不是面板里一个搜索框。
     *   这个开关只控制“自动看画面 → 联网搜 → 发攻略”这条线；
     *   默认开，切到游戏才工作，切走/退出游戏自动停。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/guide/mode') {
      try {
        const b = await readPostBody(req)
        const want = typeof b.on === 'boolean' ? b.on : undefined
        const r = await gameHub.setGuide(want)
        try { writeWinStateSafe() } catch { }
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* 字幕吐槽 / 气泡语音分开控：字幕是沉浸感来源，气泡是打扰。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/chatter') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, { ok: true, chatter: gameHub.setChatter(Boolean(b.on)) })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/bubble') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, { ok: true, bubble: gameHub.setBubble(Boolean(b.on)) })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/broadcast') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, { ok: true, broadcast: gameHub.setBroadcast(Boolean(b.on)) })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* ⭐ 2026-11-16：陪伴语音开关（平静时也陪你说两句）。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/voice') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, { ok: true, voice: gameHub.setVoice(Boolean(b.on)) })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* ⭐ 2026-11-12：面板「弹幕密度」——少/正常/多/满屏。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/game/setting') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, gameHub.setSetting(String(b.key || ''), b.value))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    return false
  }

  /* ── 电影专区路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleMovieRoutes = async (req, res, path) => {
    /* ══ ⭐⭐ 2026-11-03 电影专区 API ══════════════════════════════════
     * 认片 / 抽帧索引 / 提前知道 / 陪看 / 记忆。
     * 📌 23 条路由里只有 state / setting 有面板入口；其余是**排障/脚本用**
     *    （设计上"手动入口收敛到后台"，见 docs/movie-audit.md），不是忘了接 UI。
     * ⚠️ 建索引是**后台任务**（ffmpeg 只读解码），这里只负责启停和读状态；
     *    索引不在这台机器上算不出东西时，如实报"没拿到"，不假装。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/movie/state') {
      try { return sendJson(res, 200, await movieHub.state()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/identify') {
      try {
        const b = await readPostBody(req)
        /* auto:true = 只解析片源、不联网查资料（自动认片走的就是这条，0 token）。 */
        return sendJson(res, 200, await movieHub.identify({ confirm: b.confirm, reject: b.reject === true, url: b.url, auto: b.auto === true }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/confirm') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await movieHub.confirm(b.name))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/create') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.create(b.name))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/select') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.select(String(b.id || '')))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/delete') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.remove(String(b.id || ''), b.confirm))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/file') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.setFile(String(b.id || ''), b.file))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/index/start') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await movieHub.startIndex({ id: b.id, file: b.file, url: b.url, threshold: b.threshold }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/index/cancel') {
      try { return sendJson(res, 200, movieHub.cancelIndex()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/index/label') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await movieHub.labelIndex({ id: b.id, limit: b.limit }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/sheet') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await movieHub.startSheetScan({ id: b.id, limit: b.limit }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/sheet/cancel') {
      try { return sendJson(res, 200, movieHub.cancelSheetScan()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/browse') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.browse({ id: b.id, limit: b.limit }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/search') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.search(String(b.query || ''), { id: b.id, limit: b.limit }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/inspect') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await movieHub.inspect({ id: b.id, atSec: Number(b.atSec), ask: b.ask !== false }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/anchor') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.setAnchor({ id: b.id, sec: Number(b.sec), file: b.file }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/look') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await movieHub.look({ id: b.id, force: Boolean(b.force) }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/organize') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, await movieHub.organize({ id: b.id }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/plan') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.plan({ id: b.id, windowSec: b.windowSec }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/taste') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.rateTaste(String(b.event || ''), { id: b.id }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/taste/apply') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.applyTaste({ id: b.id }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/setting') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.setSetting(String(b.key || ''), b.value))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* ⭐ 2026-11-12 弹幕库：手动触发/取消整场预生成（面板/排障用）。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/bank/start') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, movieHub.startBankBuild({
          id: b.id, focusSec: Number(b.focusSec), windowSec: Number(b.windowSec), force: Boolean(b.force),
        }))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/bank/cancel') {
      try { return sendJson(res, 200, movieHub.cancelBankBuild()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* 面板「测一下浏览器桥」：主动探一次 CDP（/movie/ 前缀已带跨源闸） */
    if (req.method === 'POST' && path === '/api/deskpet/pet/movie/bridge/probe') {
      try { return sendJson(res, 200, await movieHub.probeBridge()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    return false
  }

  /* ── 播报队列路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleSpeechRoutes = async (req, res, path) => {
    /* ── 重要信息播报（宿主队列）：pet.js 播语音，danmaku.html 只收 ack 后的弹幕 ──
     *  ⭐ 双桌宠：?instance=partner 取搭档队列；轮流闸管双口相声的拍子。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/speech/next') {
      const u = new URL(req.url, 'http://x')
      return sendJson(res, 200, speechOf(u.searchParams.get('instance')).next(crosstalkGate))
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/speech/ack') {
      try {
        const b = await readPostBody(req)
        const r = speechOf(b && b.instance).ack(b.id, { drop: Boolean(b && b.drop) })
        /* 相声拍子播完 ⇒ 轮流闸放行下一拍（两只共用一个计数）。
         *  ⭐（B16）两个队列都空了 ⇒ 段子讲完，「仅表演时」的搭档当场收回，别挂满 5 分钟。 */
        if (r && r.ok && r.dm && r.dm.meta && r.dm.meta.crosstalk) {
          crosstalkAcked++
          if (crosstalkActive()) {
            const m = speech.state(), p = speechPartner.state()
            if (!m.queued && !m.dispatched && !p.queued && !p.dispatched) {
              crosstalkUntil = 0
              try { keeperTick() } catch { }
            }
          }
        }
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/speech/dm') {
      const u = new URL(req.url, 'http://x')
      return sendJson(res, 200, speechOf(u.searchParams.get('instance')).pollDm(u.searchParams.get('since') || 0))
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/speech/state') {
      return sendJson(res, 200, { ok: true, ...speech.state(), partner: speechPartner.state() })
    }
    return false
  }

  /* ── 相声路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleCrosstalkRoutes = async (req, res, path) => {
    /* ── 相声模式（只读素材 → 一次生成 → SpeechQueue）── */
    if (req.method === 'GET' && path === '/api/deskpet/pet/crosstalk/state') {
      try { return sendJson(res, 200, crosstalk.state()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/crosstalk/config') {
      try {
        const b = await readPostBody(req)
        return sendJson(res, 200, crosstalk.setConfig(b || {}))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/crosstalk/perform') {
      try {
        const b = await readPostBody(req)
        /* ⭐（B17）上一段没讲完/卡住的拍子先清掉 —— 别让残留的 turn 挡住新段子。 */
        clearKindBoth('crosstalk')
        crosstalkAcked = 0
        const style = String(b.style || cast.read().crosstalk.style || 'solo')
        const r = await crosstalk.perform({ style, length: b.length })
        if (r && r.ok) {
          /* 开讲 ⇒ 打开「表演窗口」：仅表演时显示的搭档现在该上场。 */
          crosstalkUntil = Date.now() + 5 * 60_000
          try { keeperTick() } catch { }
        }
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/crosstalk/stop') {
      try {
        crosstalkUntil = 0
        crosstalkAcked = 0
        const r = clearKindBoth('crosstalk')
        try { keeperTick() } catch { }
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    return false
  }

  /* ── 她能动手路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleHandsRoutes = async (req, res, path) => {
    /* ── ⭐⭐ 2026-11-08 第一阶段：她能帮你动手 ──
     *  页面/面板只碰这三个：
     *    GET  /pet/hands/state    现在在忙吗、刚才做了什么、有没有在等她点头
     *    POST /pet/hands/answer   {id, choice:'yes'|'no'} —— 气泡上那两个按钮
     *    POST /pet/hands/run      {task} 直接派活（面板排障用；正常走 /pet/chat）
     *  ⚠️ 用户界面上**不出现**这些路径 —— 它们是给页面/排障用的。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/hands/state') {
      return sendJson(res, 200, {
        ok: true,
        enabled: cfg.petHands !== false,
        ...handsState,
        ask: askQueue.state(),
        /* ⚠️ 这里原来回的是 `PET_TOOL_ALLOW`（DSH 的 8 个名字）——
         *   可那 8 个在她 scope 里**根本不存在**，她实际用的是 PET_OWN_TOOLS。
         *   面板/排障看到的是假的工具清单（"设计太笨"审计抓到的连带问题）。 */
        tools: PET_OWN_TOOLS,
      })
    }
    /* ⭐ 2026-11-28：固定剧本状态（只读排障入口）。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/script/state') {
      return sendJson(res, 200, {
        ok: true,
        enabled: cfg.petScripts === true,
        scriptPath: String(cfg.petScriptPath || ''),
        available: (() => { try { return scripts.available() } catch { return false } })(),
        scripts: (() => { try { return SCRIPT_TABLE.map((s) => s.id) } catch { return [] } })(),
      })
    }
    /* ⭐ 2026-11-08：`hands.log` 原来**只写不读**（审计说"写在热路径上做同步 IO，
     *   却没有任何代码读它"）。它恰恰是这次排障最有用的东西，不该只躺在磁盘里。
     *   ⇒ 加一个只读路由，面板/排障能直接看最近几十行。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/hands/log') {
      try {
        const u = new URL(req.url, 'http://x')
        const n = Math.max(1, Math.min(200, Number(u.searchParams.get('lines')) || 40))
        let text = ''
        try { text = readFileSync(join(stateDir, 'hands.log'), 'utf8') } catch { }
        const lines = text.split('\n').filter(Boolean).slice(-n)
        return sendJson(res, 200, { ok: true, lines, count: lines.length })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/hands/answer') {
      try {
        const b = await readPostBody(req)
        const id = String(b?.id || '').trim()
        const choice = String(b?.choice || '').trim() === 'yes' ? 'yes' : 'no'
        if (!id) return sendJson(res, 200, { ok: false, error: '缺 id' })
        const r = askQueue.answer(id, choice)
        log(`[hands] 主人点了「${choice === 'yes' ? '做吧' : '算了'}」`)
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/hands/run') {
      try {
        const b = await readPostBody(req)
        /* 面板排障用：派发就返回，不阻塞（同一个原因，见 runHandsInBackground）。 */
        const r = runHandsInBackground(String(b?.task || ''))
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    return false
  }

  /* ── 语音设置路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleVoiceStoreRoutes = async (req, res, path) => {
    /* ── 语音输出设置（独立存储；Key 只回掩码，绝不回明文）── */
    if (req.method === 'GET' && path === '/api/deskpet/pet/voice/store') {
      try { return sendJson(res, 200, publicVoiceStore()) } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* ⭐ 2026-11-07：「可以获取模型」—— 第三方/本地服务下拉自动填。
     *   edge 直接回内置中文音色；HTTP 服务试 /v1/models 和 /models 两个常见路径。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/voice/models') {
      try {
        const u = new URL(req.url, 'http://x')
        const vs = readVoiceStore()
        const provider = String(u.searchParams.get('provider') || vs.provider || 'edge')
        if (provider === 'edge') {
          return sendJson(res, 200, { ok: true, models: CN_VOICES.map((x) => ({ id: x.id, name: x.name, tag: x.tag })), source: 'builtin' })
        }
        const apiBase = String(u.searchParams.get('apiBase') || vs.apiBase || '').trim().replace(/\/+$/, '')
        if (!apiBase) return sendJson(res, 200, { ok: false, error: '先填服务地址' })
        const urls = /\/v1$/i.test(apiBase)
          ? [apiBase + '/models']
          : [apiBase + '/v1/models', apiBase + '/models']
        let lastErr = ''
        for (const url of urls) {
          const ac = typeof AbortController === 'function' ? new AbortController() : null
          const timer = setTimeout(() => { try { ac?.abort() } catch { } }, 8000)
          try {
            const r = await fetch(url, {
              headers: vs.apiKey ? { authorization: `Bearer ${vs.apiKey}` } : {},
              signal: ac?.signal,
            })
            if (!r.ok) { lastErr = `HTTP ${r.status}`; continue }
            const j = await r.json().catch(() => null)
            const arr = Array.isArray(j?.data) ? j.data : (Array.isArray(j?.models) ? j.models : (Array.isArray(j) ? j : []))
            const models = arr.map((x) => (typeof x === 'string' ? x : String(x?.id || x?.name || ''))).filter(Boolean).slice(0, 200)
            if (models.length) return sendJson(res, 200, { ok: true, models: models.map((id) => ({ id, name: id })), source: url })
            lastErr = '返回里没有模型列表'
          } catch (e) {
            lastErr = String(e?.message || e)
          } finally { clearTimeout(timer) }
        }
        return sendJson(res, 200, { ok: false, error: '获取模型失败：' + lastErr })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/voice/store') {
      try {
        const b = await readPostBody(req)
        const next = writeVoiceStore(b || {})
        /* 同步主配置的镜像音色：页面/旧代码仍读 petVoiceName。 */
        try { cfg.petVoiceName = next.voice; saveCfg({ petVoiceName: next.voice }) } catch { }
        return sendJson(res, 200, publicVoiceStore())
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    return false
  }

  /* ── TTS 路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleTtsRoutes = async (req, res, path) => {
    /* ── 语音（主人：「语音输出要跟嘴型对上」）──
     *  success: 200 + audio/mpeg 二进制；失败: 200 + JSON（页面靠 content-type 判）
     *  ⚠️ 全程 try/catch —— 这是 webServer 回调，抛出去整个宿主进程陪葬。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/tts') {
      try {
        const u = new URL(req.url, 'http://x')
        const raw = String(u.searchParams.get('text') || '')
        /* ⭐ 2026-11-08 语音提速 Phase 1：**不再静默截断**。
         *   原来 `raw.slice(0, MAX_TEXT * 2)` 然后 cleanForSpeech 再截到 MAX_TEXT ——
         *   长回复被悄悄砍掉一半，主人听到的是半句话，而且没有任何提示。
         *   现在：先完整清洗（不截），超过 MAX_TEXT 就**如实报错**。
         *   ⚠️ 页面已经按 speechParts 分段（每段 ≤70 字），正常永远撞不到这条；
         *      撞到说明是别的调用点送了超长文本 —— 报错比偷偷砍掉有用得多。 */
        const spoken = cleanForSpeech(raw, { maxLen: Number.MAX_SAFE_INTEGER })
        if (!spoken) return sendJson(res, 200, { ok: false, error: '清洗完没有可念的内容' })
        if (spoken.length > MAX_TEXT) {
          ttsStats.lastError = `text-too-long ${countSpeechChars(spoken)}>${MAX_TEXT}`
          return sendJson(res, 200, {
            ok: false,
            error: `这一段太长了（清洗后 ${countSpeechChars(spoken)} 字 > ${MAX_TEXT}）—— 请分段合成（/pet/chat 已带 speechParts）`,
          })
        }
        if (!spoken) return sendJson(res, 200, { ok: false, error: '清洗完没有可念的内容' })
        const vs = readVoiceStore()
        const requestedProvider = String(u.searchParams.get('provider') || vs.provider || 'edge').trim().toLowerCase()
        const provider = VOICE_PROVIDERS.includes(requestedProvider) ? requestedProvider : vs.provider
        const voice = safeVoiceId(u.searchParams.get('voice') || vs.voice || cfg.petVoiceName || DEFAULT_VOICE, provider)
        /* ⭐ 2026-10-27 主人：「随机音：小鱼你好胖（随机音色音调）」
           ⇒ 接口收 rate / pitch。**必须校验过再往下传**（pet-tts 里会再校验一次，
              这里是第二道闸：这个值最终会拼进命令行）。 */
        const rate = String(u.searchParams.get('rate') || vs.rate || '')
        const pitch = String(u.searchParams.get('pitch') || vs.pitch || '')
        /* 缓存 key 也要带上这两个 —— 同一句话不同音调是不同的音频。
           ⚠️ 接口层 ttsCache 的 key 只有 text+voice；非 edge / 带音调时跳过，
           让 synthesize 自己按 (provider,voice,rate,pitch) 的磁盘 stem 走。 */
        const hasTune = Boolean(rate || pitch)
        const cacheable = provider === 'edge' && !hasTune
        // 缓存命中：0 网络 0 合成
        const hit = cacheable ? ttsCache.get(spoken, voice) : null
        if (hit) {
          ttsStats.hits++
          const buf = readFileSync(hit.mp3Path)
          res.writeHead(200, {
            'content-type': 'audio/mpeg', 'content-length': buf.length, 'cache-control': 'no-store',
            'access-control-allow-origin': '*',
            'x-tts-cached': '1', 'x-tts-voice': voice, 'x-tts-provider': provider,
            'access-control-expose-headers': 'x-tts-cues,x-tts-cached,x-tts-voice,x-tts-provider,x-tts-ms',
          })
          return res.end(buf)
        }
        const py = provider === 'edge' ? await ttsPython() : { ok: true, command: '', args: [] }
        /* worker 只需要 python 探测成功过；探测失败但 worker 已就绪（理论上不会）也放行。 */
        if (!py.ok && !(provider === 'edge' && ttsWorker)) {
          ttsStats.fails++
          ttsStats.lastError = String(py.reason || '没有可用的 python')
          return sendJson(res, 200, { ok: false, error: '合成器没准备好：' + String(py.reason || '').slice(0, 300) })
        }
        const ttsKey = `${provider}\u0000${spoken}\u0000${voice}\u0000${rate}\u0000${pitch}`
        /* ⭐ 2026-11-08 语音提速：**首段失败/长尾时重试一次**。
         *
         * 实测 edge-tts 服务端有偶发长尾（同一段文本 1.3s ~ 16s 都见过，约占 5%）。
         * 对长回复无所谓（后面几段还在合成），但**第一段**卡住 = 主人一个字都听不到，
         * 感知上就是"她哑了"。
         * ⇒ 只对短请求（≤80 字，通常是首段）在失败时重试一次；
         *   长请求不重试（它失败多半是网络真有问题，重试只会让主人等更久）。 */
        const retriable = countSpeechChars(spoken) <= 80
        const ttsStartedAt = Date.now()
        const runSynth = () => synthesize({
          provider,
          python: py.ok ? py.command : '', pythonArgs: py.ok ? py.args : [], text: spoken, voice, outDir: ttsDir,
          apiBase: vs.apiBase, apiKey: vs.apiKey, model: vs.model,
          // ⭐ 2026-10-27：音调/语速透传（空串 = 不传 = 跟以前完全一样）
          rate, pitch,
          // ⭐ 2026-11-08：常驻 worker（不可用会自己回退 spawn）
          worker: ttsWorker,
          /* ⭐ 2026-11-14：短句（通话/聊天首段）只给 8 秒 —— edge-tts 长尾实测 16s，
             与其让主人等 16 秒，不如早点失败让页面走下一段/下一次；重试还有预算。 */
          timeoutMs: countSpeechChars(spoken) <= 80 ? 8000 : 15000,
        })
        let r = await ttsEnqueue(ttsKey, runSynth)
        /* 重试也要看总预算：第一次已经烧掉 8 秒以上就不要再叠一次 8 秒。 */
        if (!r.ok && retriable && Date.now() - ttsStartedAt < 12000) {
          log(`语音合成失败，重试一次（${countSpeechChars(spoken)} 字，已用 ${Date.now() - ttsStartedAt}ms）：${String(r.error || '').slice(0, 100)}`)
          r = await ttsEnqueue(ttsKey + '\u0000retry', runSynth)
        }
        if (!r.ok) {
          ttsStats.fails++
          ttsStats.lastError = String(r.error || '未知')
          log(`语音合成失败：${String(r.error || '').slice(0, 160)}`)
          return sendJson(res, 200, { ok: false, error: String(r.error || '合成失败'), voice })
        }
        ttsStats.spawned++
        ttsStats.lastMs = Number(r.ms) || 0
        if (r.via === 'worker') ttsStats.workerUsed++
        else if (r.via === 'spawn') ttsStats.spawnUsed++
        /* ⚠️ 带音调的**不写进接口层缓存**（hasTune 时 hit 恒 null）——
           接口层的 key 只有 (text, voice)，存进去会被别的音调误命中。
           synthesize 自己按 stem（含 rate/pitch）落磁盘缓存，不亏。 */
        if (cacheable) ttsCache.set(spoken, voice, { mp3Path: r.mp3Path, bytes: r.bytes, cues: r.cues || [], text: spoken, voice })
        const buf = readFileSync(r.mp3Path)
        if (!looksLikeMp3(buf)) {
          ttsStats.fails++
          ttsStats.lastError = '合成出来的不是 MP3'
          return sendJson(res, 200, { ok: false, error: '合成出来的不是 MP3（文件头不对）' })
        }
        res.writeHead(200, {
          'content-type': 'audio/mpeg', 'content-length': buf.length, 'cache-control': 'no-store',
          'access-control-allow-origin': '*',
          'x-tts-cues': Buffer.from(JSON.stringify(r.cues || []), 'utf8').toString('base64'),
          'x-tts-cached': '0', 'x-tts-voice': voice, 'x-tts-provider': provider, 'x-tts-ms': String(ttsStats.lastMs),
          'access-control-expose-headers': 'x-tts-cues,x-tts-cached,x-tts-voice,x-tts-provider,x-tts-ms',
        })
        return res.end(buf)
      } catch (e) {
        ttsStats.fails++
        ttsStats.lastError = String(e?.message ?? e)
        log(`语音接口出错（已兜住，宿主不受影响）：${ttsStats.lastError}`)
        try { if (!res.headersSent) return sendJson(res, 200, { ok: false, error: ttsStats.lastError }); return res.end() } catch { return undefined }
      }
    }
    return false
  }

  /* ── 2026-11-08 从 handle() 提出来的共用 helper（拆出去的路由组也要用）── */
    const skinPayload = () => {
      const reg = skins.readRegistry()
      const list = skins.list().map((s) => {
        let expressionCount = 0
        try { expressionCount = studio.readExpressions(s.id).presets.length } catch { /* 坏设置不挡列表 */ }
        const psd = s.id === BUILTIN_ID ? 'model.psd' : (reg.skins[s.id]?.psd || 'model.psd')
        return { ...s, psd, expressionCount }
      })
      const activeSkinId = (() => {
        try {
          return cast.resolve('main', { persona: cfg.petPersona, performing: crosstalkActive() }).skinId
        } catch { return '' }
      })()
      const activeSkin = list.find((s) => String(s.id || '') === String(activeSkinId || '')) || null
      const globalCall = resolveCall(personaOf(), null)
      const activeCallInfo = {
        ...resolveCall(personaOf(), activeSkin),
        skinId: activeSkinId,
        skinName: String((activeSkin && activeSkin.name) || ''),
      }
      return {
        ok: true,
        current: skins.current(),
        /* ⭐ 2026-11-07：她现在**真正**穿的是哪张（走完整解析：相声角色 → 按人格 → 默认卡）。
         *   设计台保存完要据此告诉主人"存到的是这张，但她现在穿的是另一张"。 */
        activeSkinId: activeSkinId,
        /* ⭐ 2026-11-24：面板要显示「全局默认」和「当前形象实际用什么叫法」。
         *   globalCall = 全局默认；activeCall = 当前这张卡合并后的实际结果。 */
        globalCall,
        activeCall: activeCallInfo,
        effective: skins.effectiveSkinId(cfg.petPersona),
        persona: cfg.petPersona,
        personas: PERSONAS,
        /* ⭐ 2026-11-10 主人：「她的性格面板里的 mbti 是不是也要写出来」
         *   以前 mbti 是**死字段**：personas/*.json 里写了，但全仓库只有
         *   pet-crosstalk（猜相声风格）和 custom-persona（原样存）读过，
         *   面板上从来没显示过、提示词里也从来没提过。
         *   现在这里给每个角色（内置 + 自定义）一份"能显示 + 能解释"的详情：
         *     id / name / short / mbti / desc / traits / express / custom
         *   traits 是 4 个字母各自的中文含义 —— 面板上要能看懂 INFP 是什么意思。 */
        personaCards: (() => {
          const MBTI_TRAITS = {
            I: '内向', E: '外向', N: '直觉', S: '实感',
            F: '情感', T: '思考', P: '随性', J: '计划',
          }
          const ids = [...BUILTIN_PERSONA_IDS, ...listCustomPersonaIds()]
          return ids.map((id) => {
            const doc = (() => { try { return loadPersona(id) || {} } catch { return {} } })()
            const mbti = String(doc.mbti || '').trim().toUpperCase()
            const full = String(doc.name || id)
            /* name 的格式是「INFP · 治愈小鱼」，拆开：MBTI 一部分、短名一部分。
             * 自定义角色的 name 就是主人起的名字，没有前缀 —— 拆不出来就用全名。 */
            const parts = full.split(/[·・]/).map((x) => x.trim()).filter(Boolean)
            const short = parts.length > 1 ? parts[parts.length - 1] : full
            const traits = mbti.length === 4
              ? mbti.split('').map((c) => MBTI_TRAITS[c] || '').filter(Boolean)
              : []
            return {
              id,
              name: full,
              short,
              mbti,
              desc: String(doc.desc || ''),
              traits,
              /* MBTI 的 F/T 决定"情绪外露多少"——面板要能说清这条规则 */
              express: (() => { try { return expressOf(mbti) } catch { return 1 } })(),
              custom: isCustomPersonaId(id),
            }
          })
        })(),
        /* 面板下拉用的 MBTI 16 型（空串 = 不指定） */
        mbtiOptions: MBTI_OPTIONS,
        /* 自定义角色上限（面板据此提示"先删一个"） */
        maxCustomPersonas: MAX_CUSTOM_PERSONAS,
        actionIds: SKIN_ACTION_IDS,
        skins: list,
        bindings: cast.read().bindings,
        /* ⭐ 2026-11-07：每个人格的默认声音（让「跟人格」有个东西可跟）。
         *   以前 personaVoices 永远为空 ⇒ 「跟人格」和「不绑定」其实同一个声音。 */
        personaVoices: (reg.personaVoices && typeof reg.personaVoices === 'object') ? reg.personaVoices : {},
        /* 🔴 2026-11-07：registry 里还有、但素材目录已经没了的卡。
         *   面板要拿它去告诉主人"这张卡不见了" —— 不说的话主人只看到她换了张脸，
         *   根本不知道自己的素材去哪了。 */
        missingSkins: (typeof skins.missingList === 'function') ? skins.missingList() : [],
        primaryByPersona: reg.primaryByPersona,
        conflicts: skins.conflicts(),
        personaVoices: reg.personaVoices,
        voiceProfiles: voices.list(),
        providers: VOICE_PROVIDERS,
      }
    }
    const readPostBody = async (req, max = 8192) => {
      /* 🔴🔴 2026-11-08 修（主人抓到的真 bug：她收到「??:????? index.js ???? bug」）
       *
       * ## 症状
       *   主人打中文，她回「你发过来全是问号」。sessions/chat-*.jsonl 里存的
       *   就是字面 `??:????? index.js ???? bug`（不是显示问题，是**真的丢了**）。
       *
       * ## 真因
       *   原来是 `for await (const c of req) { b += c }` —— `c` 是 **Buffer**，
       *   `b += c` 会调 `c.toString()`（默认 utf8）。一个中文字 3 个字节，
       *   如果 TCP 分包正好切在字中间，这一片单独 utf8 解码就是非法序列
       *   ⇒ 变成 U+FFFD（显示成 ?），而且**再也拼不回来**。
       *   实测中文长句几乎必现（代理一次读 8KB，很容易切在中间）。
       *
       * ## 修法
       *   先收字节（Buffer.concat），最后**一次性** toString('utf8')。
       *   字节完整时解码一定正确，跟分包无关。
       */
      const chunks = []
      let total = 0
      try {
        for await (const c of req) {
          const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8')
          chunks.push(buf)
          total += buf.length
          if (total > max) break
        }
      } catch { /* 读失败按空体处理（跟原来一致） */ }
      const b = Buffer.concat(chunks).toString('utf8')
      try { return JSON.parse(b || '{}') } catch { return {} }
    }

  /* ── ⭐ 2026-11-20 语音热 worker ─────────────────────────────────────────
   * 语音一次说 1~3 秒，旧实现每次都 spawn 一个 Python 并重新加载
   * faster-whisper（base 约 1.5~2.5s）⇒ 说完到出字 5~6 秒。
   * 这里常驻一个 `voice-transcribe.py --serve`：模型只加载一次，之后每句
   * 只走 stdin/stdout 一行 JSON。第一次请求/预热会加载模型，后续接近纯推理。
   * 失败自动回退到旧的单次 spawn，保证任何机器都能用。 */
  const voiceWorker = {
    proc: null,
    buf: '',
    seq: 0,
    pending: new Map(),
    model: '',
    hotwords: '',
    py: '',
    ready: false,
    warmTimer: null,
  }
  const voiceWorkerStop = () => {
    if (voiceWorker.warmTimer) { clearTimeout(voiceWorker.warmTimer); voiceWorker.warmTimer = null }
    const p = voiceWorker.proc
    voiceWorker.proc = null
    voiceWorker.ready = false
    voiceWorker.buf = ''
    if (p) { try { p.kill() } catch { } }
    for (const [, item] of voiceWorker.pending) {
      try { clearTimeout(item.timer); item.reject(new Error('voice worker stopped')) } catch { }
    }
    voiceWorker.pending.clear()
  }
  const voiceModelInfo = () => {
    const vpy = String(cfg.pythonPath || '').trim()
      || join(stateDir, 'voice-venv', 'Scripts', 'python.exe')
    const homeVpy = join(
      String(process.env.DSH_HOME || process.env.APPDATA || '.'),
      'deskpet', 'voice-venv', 'Scripts', 'python.exe',
    )
    const py = existsSync(vpy) ? vpy : (existsSync(homeVpy) ? homeVpy : '')
    /* 2026-11-20：中文识别优先用 SenseVoice（sherpa-onnx，CPU），它比
       faster-whisper base 在中文短句上准得多、也快得多；模型不在就退回
       faster-whisper base/tiny，保证旧机器/旧安装仍然能用。 */
    const asrRoot = join(stateDir, 'asr-models')
    let model = 'tiny'
    let engine = 'whisper'
    try {
      if (existsSync(asrRoot)) {
        for (const name of readdirSync(asrRoot)) {
          if (!/^sensevoice/i.test(String(name))) continue
          const dir = join(asrRoot, name)
          const hasModel = existsSync(join(dir, 'model.int8.onnx')) || existsSync(join(dir, 'model.onnx'))
          if (hasModel && existsSync(join(dir, 'tokens.txt'))) {
            model = dir
            engine = 'sensevoice'
            break
          }
        }
      }
      if (engine === 'whisper') {
        const baseDir = join(stateDir, 'whisper-models', 'faster-whisper-base')
        const baseBin = join(baseDir, 'model.bin')
        if (existsSync(baseBin) && statSync(baseBin).size > 50 * 1024 * 1024
          && existsSync(join(baseDir, 'config.json'))
          && existsSync(join(baseDir, 'tokenizer.json'))) {
          model = baseDir
        }
      }
    } catch { }
    let hotword = '小鱼'
    try {
      const p = personaStore.get()
      if (p && p.selfName) hotword = String(p.selfName).trim().slice(0, 20) || hotword
    } catch { }
    /* ⭐ 2026-11-21 主人：「通话的界面」被听成「见面/姐面」连错三轮。
     *   SenseVoice 本身不吃热词（它没有 hotword 参数），这一串只对
     *   faster-whisper 回退生效；SenseVoice 那条走下面的 fixAsrDomain 兜。 */
    try {
      const extra = ['界面', '通话', '挂断', '麦克风', '豆包']
      hotword = [hotword, ...extra].filter(Boolean).join(',')
    } catch { }
    return { py, model, hotword, engine }
  }
  /** ⭐ 2026-11-21 语音里最容易错、而且错了会答偏的几个词。
   *  ⚠️ 只在明确语境里改（「通话的见面」→「通话的界面」），
   *     绝不全局替换「见面」—— 主人真的说见面时不能改。 */
  const fixAsrDomain = (s) => {
    let t = String(s || '')
    if (!t) return t
    t = t.replace(/(通话|电话|聊天|视频|屏幕)(的)?(见面|姐面|界线)/g, '$1$2界面')
    t = t.replace(/^姐面/, '界面')
    return t
  }
  const voiceWorkerStart = (py, model, hotword) => {
    if (voiceWorker.proc && voiceWorker.py === py && voiceWorker.model === model && voiceWorker.hotwords === hotword) {
      return voiceWorker.proc
    }
    voiceWorkerStop()
    const p = spawn(py, [
      join(pluginDir, 'tools', 'voice-transcribe.py'),
      '--serve', '--model', model, '--hotwords', hotword,
    ], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        DSH_VOICE_MODELS: join(stateDir, 'whisper-models'),
        DSH_ASR_MODELS: join(stateDir, 'asr-models'),
      },
    })
    voiceWorker.proc = p
    voiceWorker.py = py
    voiceWorker.model = model
    voiceWorker.hotwords = hotword
    voiceWorker.ready = false
    voiceWorker.buf = ''
    /* 常驻 worker 不能把测试/宿主进程的事件循环钉死；正式 DSH 进程有 webServer
       自己保活，worker 只是后台子进程。 */
    try { p.unref?.() } catch { }
    try { p.stdin?.unref?.() } catch { }
    try { p.stdout?.unref?.() } catch { }
    try { p.stderr?.unref?.() } catch { }
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (chunk) => {
      voiceWorker.buf += chunk
      const lines = voiceWorker.buf.split(/\r?\n/)
      voiceWorker.buf = lines.pop() || ''
      for (const line of lines) {
        let msg = null
        try { msg = JSON.parse(line) } catch { continue }
        if (msg && msg.ready) {
          voiceWorker.ready = true
          log('[voice] worker ready ' + String(msg.load || '') + (msg.engine ? ' (' + String(msg.engine) + ')' : ''))
          continue
        }
        if (msg && msg.ok === false && !msg.id && msg.error) {
          log('[voice] worker 加载失败：' + String(msg.error).slice(0, 160))
          for (const [, item] of voiceWorker.pending) {
            try { clearTimeout(item.timer); item.reject(new Error(String(msg.error))) } catch { }
          }
          voiceWorker.pending.clear()
          try { p.kill() } catch { }
          continue
        }
        if (msg && msg.id != null && voiceWorker.pending.has(msg.id)) {
          const item = voiceWorker.pending.get(msg.id)
          voiceWorker.pending.delete(msg.id)
          clearTimeout(item.timer)
          item.resolve(msg)
        }
      }
    })
    p.stderr.setEncoding('utf8')
    p.stderr.on('data', (d) => {
      const s = String(d || '').trim()
      if (s) log('[voice-worker] ' + s.slice(0, 240))
    })
    p.on('error', (e) => {
      log('[voice] worker error: ' + String(e?.message || e))
      if (voiceWorker.proc === p) { voiceWorker.proc = null; voiceWorker.ready = false }
    })
    p.on('exit', (code) => {
      if (voiceWorker.proc === p) { voiceWorker.proc = null; voiceWorker.ready = false }
      for (const [, item] of voiceWorker.pending) {
        try { clearTimeout(item.timer); item.reject(new Error('voice worker exit ' + code)) } catch { }
      }
      voiceWorker.pending.clear()
      log('[voice] worker exit ' + code)
    })
    return p
  }
  const voiceWorkerWarm = () => {
    const info = voiceModelInfo()
    if (!info.py) return false
    try { voiceWorkerStart(info.py, info.model, info.hotword); return true } catch { return false }
  }
  const voiceWorkerTranscribe = (audioPath) => new Promise((resolve, reject) => {
    const info = voiceModelInfo()
    if (!info.py) { reject(new Error('语音识别未安装（找不到 voice-venv 的 python）')); return }
    let p = null
    try { p = voiceWorkerStart(info.py, info.model, info.hotword) } catch (e) { reject(e); return }
    if (!p) { reject(new Error('voice worker 未启动')); return }
    const id = 'v' + (++voiceWorker.seq)
    const timer = setTimeout(() => {
      voiceWorker.pending.delete(id)
      reject(new Error('voice worker timeout'))
    }, 60000)
    voiceWorker.pending.set(id, { resolve, reject, timer })
    try {
      p.stdin.write(JSON.stringify({ id, audio: audioPath }) + '\n')
    } catch (e) {
      clearTimeout(timer)
      voiceWorker.pending.delete(id)
      reject(e)
    }
  })
  const runVoiceOneShot = (py, audioPath, model, hotword) => new Promise((resolve) => {
    const ps = spawn(py, [join(pluginDir, 'tools', 'voice-transcribe.py'), audioPath, '--model', model, '--hotwords', hotword], {
      windowsHide: true,
      env: {
        ...process.env,
        DSH_VOICE_MODELS: join(stateDir, 'whisper-models'),
        DSH_ASR_MODELS: join(stateDir, 'asr-models'),
      },
    })
    let out = '', err = ''
    const killer = setTimeout(() => { try { ps.kill() } catch { } }, 60000)
    ps.stdout.on('data', (c) => { out += c })
    ps.stderr.on('data', (c) => { err += c })
    ps.on('close', (code) => {
      clearTimeout(killer)
      try { resolve(JSON.parse(out.trim().split(/\r?\n/).pop() || '{}')) } catch {
        resolve({ ok: false, error: '转写输出解析失败 code=' + code + ' ' + (err || out).slice(0, 150) })
      }
    })
    ps.on('error', (e) => { clearTimeout(killer); resolve({ ok: false, error: String(e?.message || e) }) })
  })
  try { ctx.effect?.(() => () => { try { voiceWorkerStop() } catch { } }, 'deskpet: voice worker') } catch { }

  /**
   * ⭐ 2026-11-18「环境配置」：只检查 + 安装运行依赖。
   *
   * 这里刻意不返回人格/功能开关/看屏幕模型；那些不是环境。面板只拿
   * items 渲染，自动检查、一键安装都走这一个数组，避免两套判断漂移。
   */
  const envRegValue = (key, value) => {
    try {
      const r = spawnSync('reg', ['query', key, '/v', value], { windowsHide: true, encoding: 'utf8', timeout: 3000 })
      if (!r || r.status !== 0) return ''
      const line = String(r.stdout || '').split(/\r?\n/).find((x) => new RegExp('\\b' + value + '\\b', 'i').test(x)) || ''
      const m = line.match(/\s+(REG_[A-Z_]+)\s+(.+)$/i)
      return m ? String(m[2] || '').trim() : ''
    } catch { return '' }
  }
  const envDword = (s) => {
    const m = String(s || '').match(/0x([0-9a-f]+)/i)
    return m ? parseInt(m[1], 16) : Number(s) || 0
  }
  const envDetectDotnet = () => {
    const release = envDword(envRegValue('HKLM\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full', 'Release'))
    return { ok: release >= 528040, release }
  }
  const envDetectWebview2 = () => {
    const roots = [
      join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'EdgeWebView', 'Application'),
      join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'EdgeWebView', 'Application'),
      join(process.env.LOCALAPPDATA || '', 'Microsoft', 'EdgeWebView', 'Application'),
    ]
    const versions = []
    for (const root of roots) {
      try {
        if (!existsSync(root)) continue
        for (const name of readdirSync(root)) if (/^\d+\.\d+/.test(name)) versions.push(name)
      } catch { /* 某个目录没权限不影响别的 */ }
    }
    versions.sort()
    return { ok: versions.length > 0, version: versions[versions.length - 1] || '' }
  }
  const envDetectPython = () => {
    for (const spec of ['python', 'py -3', 'python3']) {
      const [cmd, ...args] = spec.split(/\s+/)
      try {
        const r = spawnSync(cmd, [...args, '--version'], { windowsHide: true, encoding: 'utf8', timeout: 3000 })
        if (r && r.status === 0) return { ok: true, command: cmd, args, version: String(r.stdout || r.stderr || '').trim() }
      } catch { /* try next */ }
    }
    return { ok: false, command: '', args: [], version: '' }
  }
  const envBinOk = (bin) => {
    try {
      const r = spawnSync(bin, ['-version'], { windowsHide: true, encoding: 'utf8', timeout: 3000 })
      return Boolean(r && r.status === 0)
    } catch { return false }
  }
  /* ⭐⭐ 2026-11-21 主人：「①ASR 模型 ②sherpa-onnx 包 ③麦克风，补上吧」
   *
   * 这三项缺了会让**语音输入**静默失效 —— 开麦没反应，而体检还全绿，
   * 主人根本不知道坏在哪（这正是他报"语音通话有问题"时最难查的地方）。
   *
   * · ASR 模型：SenseVoice（stateDir/asr-models/sensevoice*）优先，
   *   没有就退 faster-whisper（stateDir/whisper-models/faster-whisper-base）。
   * · sherpa-onnx / faster-whisper：跑在 voice-venv 的 python 里，不是系统 python。
   * · 麦克风：只认**真**录音设备；CABLE Output / Steam Streaming 这些虚拟回环不算。
   */
  const envDetectAsrModel = () => {
    try {
      let info = {}
      try { info = voiceModelInfo() || {} } catch { info = {} }
      const p = String(info.model || '')
      if (String(info.engine || '') === 'sensevoice') {
        const f = existsSync(join(p, 'model.int8.onnx')) ? 'model.int8.onnx'
          : (existsSync(join(p, 'model.onnx')) ? 'model.onnx' : '')
        let mb = 0
        try { if (f) mb = Math.round(statSync(join(p, f)).size / 1048576) } catch { }
        return {
          ok: Boolean(f), engine: 'sensevoice', path: p,
          detail: f ? `SenseVoice 中文模型已就绪（${mb} MB）` : 'SenseVoice 目录不完整（缺 model.onnx）',
        }
      }
      const base = join(stateDir, 'whisper-models', 'faster-whisper-base')
      const hasBase = existsSync(join(base, 'model.bin'))
      let hasTiny = false
      try { hasTiny = readdirSync(join(stateDir, 'whisper-models')).some((n) => /tiny/i.test(String(n))) } catch { }
      return {
        ok: hasBase || hasTiny, engine: 'whisper', path: hasBase ? base : '',
        detail: hasBase ? 'faster-whisper base 已就绪（中文够用，比 SenseVoice 慢一点）'
          : hasTiny ? '只有 faster-whisper tiny（中文识别会差一截）'
            : '没有本地识别模型',
      }
    } catch (e) { return { ok: false, engine: '', detail: '检测失败：' + String(e?.message || e).slice(0, 80) } }
  }
  const envDetectAsrPkg = () => {
    let info = {}
    try { info = voiceModelInfo() || {} } catch { info = {} }
    const py = String(info.py || '')
    if (!py) return { ok: false, hasSv: false, hasFw: false, detail: '找不到语音用的 Python（voice-venv）' }
    const probe = (mod) => {
      try {
        const r = spawnSync(py, ['-c', 'import ' + mod], { windowsHide: true, timeout: 12_000, encoding: 'utf8' })
        return Boolean(r && r.status === 0)
      } catch { return false }
    }
    const hasSv = probe('sherpa_onnx')
    const hasFw = probe('faster_whisper')
    return {
      ok: hasSv || hasFw, hasSv, hasFw,
      detail: hasSv ? 'sherpa-onnx 已装（SenseVoice 用这个跑）'
        : hasFw ? '只有 faster-whisper（SenseVoice 跑不了，会退回它）'
          : '两个识别引擎都没装进 voice-venv',
    }
  }
  const envDetectMic = () => {
    try {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        /* 先强制 UTF-8 输出 —— 否则中文设备名（"麦克风 (USB Audio Device)"）会乱码，
         * 正则匹配不到 ⇒ 明明有麦克风却报"没有"。 */
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPClass -eq 'AudioEndpoint' } | Select-Object -ExpandProperty Name",
      ], { windowsHide: true, encoding: 'utf8', timeout: 10_000 })
      const all = String(r?.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
      /* 只认**真**录音设备：CABLE Output / Steam Streaming / VB-Audio 这些是虚拟回环，
         把它们当麦克风会假装"有麦克风"，实际录进来是空的或她自己的声音。 */
      const real = all.filter((n) => !/CABLE|VB-Audio|Virtual|Steam Streaming|AMD Streaming/i.test(n)
        && /麦克风|Microphone|Mic\b/i.test(n))
      return {
        ok: real.length > 0,
        detail: real.length ? '检测到：' + real[0] : (all.length ? '只找到虚拟录音设备（没有真麦克风）' : '没检测到录音设备'),
      }
    } catch (e) { return { ok: false, detail: '检测失败：' + String(e?.message || e).slice(0, 60) } }
  }
  const envItem = (id, label, ok, opts = {}) => ({
    id, label, ok: Boolean(ok),
    status: ok ? 'ok' : (opts.status || (opts.auto ? 'missing' : 'manual')),
    auto: Boolean(opts.auto),
    needsRestart: Boolean(opts.needsRestart),
    affects: String(opts.affects || ''),
    detail: String(opts.detail || ''),
    guide: Array.isArray(opts.guide) ? opts.guide.map((x) => String(x)) : [],
    dshPrompt: String(opts.dshPrompt || ''),
    action: String(opts.action || 'none'),
    url: String(opts.url || ''),
  })
  const environmentCheck = async () => {
    const skinList = (() => { try { return skins.list() } catch { return [] } })()
    const activeId = (() => {
      try { return skins.effectiveSkinId(cfg.petPersona) || skins.current() } catch { return BUILTIN_ID }
    })()
    const activeSkin = skinList.find((s) => s && s.id === activeId) || skinList[0] || null
    const py = await ttsPython().catch(() => ({ ok: false, reason: '语音探测没完成' }))
    const pyBase = envDetectPython()
    const asrModel = envDetectAsrModel()
    const asrPkg = envDetectAsrPkg()
    const mic = envDetectMic()
    const dotnet = envDetectDotnet()
    const webview2 = envDetectWebview2()
    const ffmpeg = envBinOk('ffmpeg')
    const ffprobe = envBinOk('ffprobe')
    const cable = (() => { try { return runCallAudio('status') } catch { return { ok: false } } })()
    const stateError = String(stateDirError || cfgWriteError || stateWriteError || '')
    const winOk = process.platform === 'win32' && process.arch === 'x64'
    const pythonDetail = py.ok
      ? 'Python + edge-tts 已就绪'
      : pyBase.ok ? 'Python 有，但 edge-tts 没装好' : '没有找到 Python'
    const pythonGuide = py.ok ? [] : pyBase.ok
      ? ['在命令提示符运行：python -m pip install --upgrade "edge-tts>=7.3.1"', '装好后回来点「重新检查」']
      : ['安装 Python 3.11 或更高版本，安装时勾选「Add Python to PATH」', '再运行：python -m pip install --upgrade "edge-tts>=7.3.1"', '装好后回来点「重新检查」']
    const items = [
      envItem('windows', 'Windows 10/11 x64', winOk, {
        status: winOk ? 'ok' : 'unsupported',
        affects: '桌宠窗口只有 Windows x64 版本。',
        detail: winOk ? '' : '当前系统不是 Windows x64，桌宠窗口无法运行。',
      }),
      envItem('dotnet', '.NET Framework 4.x', dotnet.ok, {
        affects: '窗口宿主需要它才能编译和运行。',
        detail: dotnet.ok ? '已安装' + (dotnet.release ? '（Release ' + dotnet.release + '）' : '') : '没有检测到 .NET Framework 4.8。',
        guide: dotnet.ok ? [] : ['打开微软官方 .NET Framework 4.8 下载页', '运行安装器，按提示完成', '如果安装器提示重启，重启电脑后再回来检查'],
        dshPrompt: '请帮我检查并安装 .NET Framework 4.8，装好后告诉我是否需要重启电脑。',
      }),
      envItem('webview2', 'WebView2 Runtime', webview2.ok, {
        auto: true,
        affects: '窗口宿主用它渲染桌宠画面。',
        detail: webview2.ok ? '已安装' + (webview2.version ? '（' + webview2.version + '）' : '') : '没有检测到 WebView2 Runtime。',
        guide: webview2.ok ? [] : ['点「一键安装」会自动下载并安装微软官方 Evergreen Runtime', '安装完成后回来点「重新检查」'],
        dshPrompt: '请帮我安装 Microsoft Edge WebView2 Runtime，装好后验证桌宠窗口能正常启动。',
      }),
      envItem('host', '窗口宿主 PetHost.exe', hostOk(), {
        auto: true,
        affects: '少了它，桌宠没有窗口。',
        detail: hostOk() ? '已生成' : (String(readHostFault() || '').slice(0, 300) || '还没生成，点「一键安装」会编译一次。'),
        guide: hostOk() ? [] : ['点「一键安装」会自动编译窗口宿主', '第一次会下载 WebView2 / SharpDX，等一两分钟', '如果失败，把下面的指令复制给 DSH'],
        dshPrompt: '请帮我编译 dsh-deskpet-xiaoyu 的窗口宿主 PetHost.exe，运行 tools/pet-host/build-host.ps1，编译成功后验证能启动。',
      }),
      envItem('python', 'Python + edge-tts（语音）', py.ok, {
        auto: pyBase.ok,
        affects: '少了它，小鱼不会出声，语音和嘴型都没有。',
        detail: pythonDetail,
        guide: pythonGuide,
        dshPrompt: '请帮我安装 Python 3.11+ 和 edge-tts 7.3.1+，验证 python -c "import edge_tts" 能通过，并让桌宠语音恢复正常。',
      }),
      envItem('ffmpeg', 'ffmpeg / ffprobe（电影）', ffmpeg && ffprobe, {
        affects: '少了它，电影专区用不了。',
        detail: ffmpeg && ffprobe ? 'ffmpeg / ffprobe 已就绪' : '没有找到 ffmpeg 或 ffprobe。',
        guide: ffmpeg && ffprobe ? [] : ['安装 ffmpeg（包含 ffprobe）', '把 ffmpeg.exe / ffprobe.exe 所在目录加入 PATH', '回来点「重新检查」'],
        dshPrompt: '请帮我安装 ffmpeg 和 ffprobe，加入系统 PATH，并验证 ffmpeg -version 和 ffprobe -version 都能正常输出。',
      }),
      /* ⭐⭐ 2026-11-21 补的三项：语音输入链路上最容易"静默失效"的三环。 */
      envItem('asr_model', '语音识别模型（听懂你说话）', asrModel.ok, {
        affects: '少了它，小鱼听不见你说话 —— 开麦没反应，而且不会报错。',
        detail: asrModel.detail,
        guide: asrModel.ok ? [] : [
          '最快：让它自动下 faster-whisper（第一次用语音输入时会自己下载，约 150 MB）',
          '想更准：把 SenseVoice 模型目录放到 <状态目录>\\asr-models\\sensevoice-*\\（含 model.int8.onnx + tokens.txt）',
          '放好后回来点「重新检查」',
        ],
        dshPrompt: '我的桌宠缺少本地语音识别模型（ASR），导致语音输入没反应。请帮我把 SenseVoice（sherpa-onnx 格式，含 model.int8.onnx 和 tokens.txt）放到状态目录的 asr-models 下，或确认 faster-whisper 模型已就绪，然后验证语音输入能识别出文字。',
      }),
      envItem('asr_pkg', '语音识别引擎（sherpa-onnx）', asrPkg.ok, {
        affects: '少了它，模型在也跑不起来，语音输入同样没反应。',
        detail: asrPkg.detail,
        guide: asrPkg.ok ? [] : [
          '在 voice-venv 里装：<状态目录>\\voice-venv\\Scripts\\python.exe -m pip install sherpa-onnx',
          '（只装 faster-whisper 也行，但中文短句没 SenseVoice 准）',
          '装好后回来点「重新检查」',
        ],
        dshPrompt: '我的桌宠 voice-venv 里缺少语音识别引擎。请帮我用 voice-venv 的 python 安装 sherpa-onnx（和 faster-whisper 作为回退），装好后验证 import 能通过、语音输入能识别文字。',
      }),
      envItem('mic', '麦克风', mic.ok, {
        affects: '没有麦克风，语音输入和语音通话都录不到你的声音。',
        detail: mic.detail,
        guide: mic.ok ? [] : ['插上麦克风（或确认笔记本内置麦克风没被禁用）', '在系统「声音设置」里确认输入设备有电平跳动', '回来点「重新检查」'],
        dshPrompt: '我的电脑上没检测到可用的麦克风。请帮我确认录音设备是否被禁用、默认输入设备是否正常，并验证能录到声音。',
      }),
      envItem('vbcable', 'VB-CABLE（豆包通话）', Boolean(cable && cable.ok && cable.cable), {
        needsRestart: true,
        affects: '少了它，豆包通话听不到小鱼；其他功能不受影响。',
        detail: cable && cable.ok && cable.cable ? '已找到 CABLE Output' : '没有找到 CABLE Output。',
        guide: cable && cable.ok && cable.cable ? [] : ['打开 VB-CABLE 官方页面，下载并运行安装器', '安装完成后必须重启电脑', '重启后再回来点「重新检查」'],
        dshPrompt: '我电脑上缺少 VB-CABLE 虚拟音频线，导致豆包通话听不到小鱼。请帮我安装 VB-CABLE，安装完成后提醒我必须重启电脑；重启后检查 CABLE Output 是否存在。',
        action: 'open',
        url: 'https://vb-audio.com/Cable/',
      }),
      envItem('asset', '运行素材 manifest', assetOk(), {
        affects: '少了它，小鱼没有身体，窗口起不来。',
        detail: assetOk() ? ('正在使用：' + String((activeSkin && activeSkin.name) || '默认小鱼')) : 'assets/pet/sprite/manifest.json 不在。',
        guide: assetOk() ? [] : ['点「导入素材」选择 .dshpet 包或 PSD', '导入完成后回来点「重新检查」'],
        dshPrompt: '请帮我导入一份桌宠运行素材，确保 assets/pet/sprite/manifest.json 存在，并验证桌宠窗口能正常启动。',
        action: 'import',
      }),
      envItem('statedir', '状态目录可写', !stateError, {
        affects: '少了它，设置和窗口状态保存不了。',
        detail: stateError ? stateError.slice(0, 300) : '状态目录可写。',
        guide: stateError ? ['检查磁盘空间和文件夹权限', '如果还是失败，把下面的指令复制给 DSH'] : [],
        dshPrompt: '请帮我检查桌宠状态目录的写权限和磁盘空间，修复后验证设置能正常保存。',
      }),
    ]
    return {
      ok: true,
      at: Date.now(),
      platform: process.platform,
      summary: {
        total: items.length,
        ok: items.filter((x) => x.ok).length,
        missing: items.filter((x) => !x.ok).length,
        autoMissing: items.filter((x) => !x.ok && x.auto).length,
      },
      items,
    }
  }

  /* 一键安装：只安装 auto=true 的缺失项；手动项返回 skipped，面板用行内引导处理。 */
  const envRun = (command, args, { timeout = 180000, cwd = pluginDir } = {}) => new Promise((resolve) => {
    let out = '', err = ''
    let child = null
    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) { return resolve({ code: -1, out, err: String(e?.message || e) }) }
    const cap = (s) => String(s || '').slice(-12000)
    const timer = setTimeout(() => { try { child.kill() } catch { } resolve({ code: -1, out, err: 'timeout', timeout: true }) }, timeout)
    child.stdout?.on('data', (c) => { out = cap(out + String(c)) })
    child.stderr?.on('data', (c) => { err = cap(err + String(c)) })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e?.message || e) }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: Number(code) || 0, out, err }) })
  })
  const envDownloadRun = async (url, args, timeout = 240000) => {
    const tmp = join(tmpdir(), 'dsh-deskpet-env-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8) + '.exe')
    try {
      const resp = await fetch(url, { redirect: 'follow' })
      if (!resp.ok) throw new Error('下载失败 HTTP ' + resp.status)
      writeFileSync(tmp, Buffer.from(await resp.arrayBuffer()))
      const r = await envRun(tmp, args, { timeout })
      if (r.code !== 0 && r.code !== 3010) throw new Error('安装器退出码 ' + r.code + (r.err ? '：' + r.err.slice(-300) : ''))
      return { ok: true, log: (r.out || '') + (r.err || '') }
    } finally { try { unlinkSync(tmp) } catch { /* 临时文件可能已删 */ } }
  }
  const installEdgeTts = async (pyBase) => {
    if (!pyBase.ok) return { ok: false, skipped: true, error: '没有找到 Python，请先按下面的引导安装' }
    const venv = join(stateDir, '.venv')
    const venvPy = join(venv, 'Scripts', 'python.exe')
    if (!existsSync(venvPy)) {
      const mk = await envRun(pyBase.command, [...pyBase.args, '-m', 'venv', venv], { timeout: 120000 })
      if (mk.code !== 0) return { ok: false, error: '创建 Python 环境失败：' + (mk.err || mk.out || '').slice(-300) }
    }
    const pip = await envRun(venvPy, ['-m', 'pip', 'install', '--upgrade', 'edge-tts>=7.3.1'], { timeout: 180000 })
    if (pip.code !== 0) return { ok: false, error: '安装 edge-tts 失败：' + (pip.err || pip.out || '').slice(-300) }
    pyProbe = null
    return { ok: true }
  }
  const environmentInstall = async (ids) => {
    const checked = await environmentCheck()
    const wanted = Array.isArray(ids) && ids.length
      ? new Set(ids.map(String))
      : new Set(checked.items.filter((x) => !x.ok && x.auto).map((x) => x.id))
    const results = []
    for (const item of checked.items) {
      if (!wanted.has(item.id)) continue
      if (item.ok) { results.push({ id: item.id, ok: true, skipped: true }); continue }
      if (!item.auto) { results.push({ id: item.id, ok: false, skipped: true, error: '需要手动处理，见下面的引导' }); continue }
      try {
        if (item.id === 'host') {
          const script = join(pluginDir, 'tools', 'pet-host', 'build-host.ps1')
          if (!existsSync(script)) throw new Error('找不到 build-host.ps1')
          const r = await envRun('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { timeout: 180000 })
          if (r.code !== 0) throw new Error('编译失败：' + (r.err || r.out || '没有输出').slice(-600))
          results.push({ id: item.id, ok: true })
        } else if (item.id === 'webview2') {
          await envDownloadRun('https://go.microsoft.com/fwlink/p/?LinkId=2124703', ['/silent', '/install'], 240000)
          results.push({ id: item.id, ok: true })
        } else if (item.id === 'python') {
          const pyBase = envDetectPython()
          const r = await installEdgeTts(pyBase)
          results.push({ id: item.id, ...r })
        } else {
          results.push({ id: item.id, ok: false, skipped: true, error: '没有自动安装器' })
        }
      } catch (e) { results.push({ id: item.id, ok: false, error: String(e?.message || e) }) }
    }
    return { ok: true, results, needRestart: results.some((x) => !x.ok && x.id === 'vbcable') }
  }

  /* ── 核心状态/配置/指令路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleCoreRoutes = async (req, res, path) => {
    if (req.method === 'GET' && path === '/api/deskpet/pet/env/check') {
      try { return sendJson(res, 200, await environmentCheck()) } catch (e) {
        return sendJson(res, 200, { ok: false, error: String(e?.message || e) })
      }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/env/install') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        if (process.platform !== 'win32') return sendJson(res, 200, { ok: false, error: '环境安装只支持 Windows' })
        const b = await readPostBody(req)
        return sendJson(res, 200, await environmentInstall(b && Array.isArray(b.ids) ? b.ids : []))
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/state') {
      const link = linkState()
      return sendJson(res, 200, {
        ok: true, on: Boolean(cfg.petOn), persona: cfg.petPersona,
        danmaku: Boolean(cfg.petDanmaku), danmakuMode: cfg.petDanmakuMode,
        danmakuForm: String(cfg.petDanmakuForm || 'mix'),
        /* ⭐ 2026-11-13：全屏预设弹幕数量档（页面轮询这个接口读）。 */
        danmakuDensity: String(cfg.petDanmakuDensity || 'high'),
        /* ⭐ 2026-11-12：启动弹幕计划的兜底通道（宿主推送失败时全屏页 5 秒轮询也能拿到）。 */
        launchBurst: launchBurstState,
        /* ⭐⭐ 2026-10-27 修：这里原来**没有**字幕模式。
         *   ⇒ 全屏弹幕窗（danmaku.html）靠 /state 认模式 ⇒ 读出来 undefined
         *     ⇒ 它永远当普通模式 ⇒ 切到直播间模式，满屏还是"主人加油呀～"。
         *   ⇒ 现在把它放出来（跟窗口状态文件里的字段同名、同值）。 */
        subtitleMode: String(cfg.petSubtitleMode || 'normal'),
        /* ⭐ 2026-10-27：预设弹幕开关（true = 关掉预设，只飘联动）。
           🔴 这里**必须**也放出来 —— 页面轮询读的是这个接口，不是窗口状态文件。
              我第一版只加进 writeWinState，结果页面永远读到 undefined
              ⇒ 开关"看起来点了但没效果"（主人实测）。
           ⚠️ 两个地方都要加：writeWinState（宿主推送用）+ 这个接口（页面轮询用）。 */
        danmakuPresetOff: Boolean(cfg.petDanmakuPresetOff),
        vision_on: (() => { try { return Boolean(readVisionStore().petVisionOn) } catch { return false } })(),
        toolbar: cfg.petToolbar !== false, voice: Boolean(cfg.petVoice), voiceName: cfg.petVoiceName,
        voiceSystem: (() => { try { return String((readJson(join(stateDir, 'voice-settings.json'), {}) || {}).systemVoice || SYSTEM_VOICE) } catch { return SYSTEM_VOICE } })(),
        asset_ok: assetOk(), host_ok: hostOk(), link,
        /* ⭐⭐ 2026-11-07：宿主起不来的原因（空 = 没这回事）。
         *   面板据此告诉主人"到底为什么她没出现"，而不是让他自己猜。 */
        host_fault: readHostFault(),
        /* 🔴 2026-11-07：家目录出问题（建不出来 / 写不进去）也要说。
         *   以前这些全是静默的 ⇒ 主人看着"已保存"，重启后设置全丢。 */
        state_dir_error: stateDirError || cfgWriteError || stateWriteError || '',
        hidden: existsSync(hideFile),
        window_alive: anyAlive(),
        partner_alive: aliveOf('partner'),
        /* 2026-11-05 契约审计修复：面板读 st.home（"家在哪"）和 st.companionMode/
         *   st.companionScene（陪伴模式标题），原来 /state 不带这三个字段 ⇒
         *   "家在（未知）"恒显示、陪伴模式恒"状态未知"。 */
        home: stateDir,
        companionMode: String(cfg.petCompanion || 'off'),
        companionScene: (() => { try { return companion.state().scene || null } catch { return null } })(),
        /* ⭐ 2026-11-07 她现在的情绪余温（面板/页面都能看）。
         * ⭐ 2026-11-10：跟状态文件用**同一套**加工（人格语速缩放 + 表情向量），
         *   否则面板看到的情绪和屏幕上她的脸会对不上（两条路各算一份是隐患）。 */
        mood: (() => { try { return moodForOutput() } catch { return null } })(),
        /* ⭐ 2026-11-10：她会说什么（面板/排障也能看到这一批是什么） */
        dynamic_lines: (() => { try { return dynamicLinesForState() } catch { return null } })(),
        /* ⭐ 2026-11-08 陪伴感：她的心（认识天数、记得的照顾、心情）。 */
        heart: (() => { try { return heart ? heart.briefForPanel() : null } catch { return null } })(),
        /* ⭐ 2026-11-09 P1/P3：称呼 / 第一次见面 / 慢情绪（面板和首页都能读）。 */
        persona_meta: (() => {
          try {
            const p = personaOf()
            const c = p.onboarded ? activeCall() : resolveCall(p, null)
            return { address: c.address || '', selfName: c.selfName || '小鱼', metAt: Number(p.metAt) || 0, onboarding: personaStore.needsOnboarding() }
          } catch { return null }
        })(),
        emotion: (() => {
          try { return { stage: emotion.state().stage, brief: emotion.brief(), expression: emotion.expression(), expressionLabel: emotion.expressionLabel(), slow: emotion.state().slow } } catch { return null }
        })(),
        /* ⭐ 2026-11-07 轻量活动理解（面板只读显示 + 排障）。 */
        activity_state: (() => { try { return activityTracker ? activityTracker.state() : null } catch { return null } })(),
        /* ⭐ 2026-11-10 视觉看到的那句（面板/页面都能读；比窗口标题更懂画面）。 */
        vision_last: (() => {
          try {
            const l = perceiver && perceiver.state ? perceiver.state().last : null
            if (!l || !l.activity) return null
            return { activity: String(l.activity).slice(0, 100), summary: String(l.summary || '').slice(0, 200), confidence: Number(l.confidence) || 0, at: Number(l.at) || 0 }
          } catch { return null }
        })(),
        /* ⭐ 2026-11-08 最近一次碎碎念：面板看意图/原因，不再只看一句话。 */
        speech_state: lastSpeech ? {
          speak: Boolean(lastSpeech.speak),
          intent: String(lastSpeech.intent || ''),
          line: String(lastSpeech.line || ''),
          expression: String(lastSpeech.expression || ''),
          reason: String(lastSpeech.reason || ''),
          at: Number(lastSpeech.at) || 0,
          /* ⭐ 2026-11-11：把"这一拍值不值得说"也写进状态文件 ——
           *   面板/排障要能回答"她为什么没说"，而不是只看到一个 silent。 */
          urgency: Number(lastSpeech.urgency) || 0,
          opportunity: lastSpeech.opportunity || null,
        } : null,
        /* 2026-11-08 P4：5 人格同一场景的反应预览（面板用，0 token）。 */
        speech_preview: (() => {
          try {
            return ['infp', 'entp', 'esfp', 'istj', 'estj'].map((id) => {
              const doc = loadPersona(id) || {}
              const p = speechEngine.preview({ persona: doc, activity: { kind: 'coding', detail: '' }, intent: 'attune' })
              return { persona: id, name: doc.name || id, line: p.line, expression: p.expression }
            })
          } catch { return [] }
        })(),
        judge_state: (() => { try { return judgeEngine && judgeEngine.state ? judgeEngine.state() : null } catch { return null } })(),
        /* ⭐ 2026-11-15 任务档案：面板显示「她最近帮你做的事」（请求/状态/步数/时间）。 */
        tasks_recent: (() => { try { return taskArchive.recent(5).items } catch { return [] } })(),
        tasks_state: (() => { try { return { ...taskArchive.state(), archiveService: taskArchiveServiceOk } } catch { return null } })(),
        /* ⭐ 2026-11-08 记忆库：面板读这个看“她记得多少/召回命中”。 */
        memory_vault: (() => { try { return vault.state() } catch { return null } })(),
        /* ⭐ 2026-11-10 多自定义角色：内置 5 个 + 主人建的每一个。
         *   页面/面板都靠这份列表渲染人格选择；以前只有写死的 6 个，
         *   新建的角色永远不会出现（连自己建的那个都看不见）。 */
        personas: (() => {
          const ids = [...BUILTIN_PERSONA_IDS, ...listCustomPersonaIds()]
          return ids.map((id) => {
            const doc = (() => { try { return loadPersona(id) || {} } catch { return {} } })()
            return {
              id,
              name: String(doc.name || id),
              mbti: String(doc.mbti || ''),
              custom: isCustomPersonaId(id),
            }
          })
        })(),
        /* ⭐ 人设的权威来源（2026-10-26）—— 面板和页面都从这儿取，
         *   页面自己那份只是"接口不通时的离线兜底"。
         *   ⚠️ 加一句台词只改 personas/*.json，别再去页面里加。 */
        personaDoc: (() => { try { return loadPersona(cfg.petPersona) || null } catch { return null } })(),
        /* ⭐⭐ 直播话术库（2026-10-26）—— 给观众看的那些话。
         *   一份就够（不是每个性格一份）：故事是给观众听的，跟她对主人的性格无关。 */
        liveDoc: liveDoc(),
        tts: { ...ttsStats },
        /* ⭐ 她的表情（2026-10-26 加）：当前人格能做的表情 + 官方预设
         *   主人：「动作表情太少了…预设写表情功能啊…每个模式都应该有，专属表情」 */
        expressions: (() => {
          try {
            const doc = loadPersona(cfg.petPersona)
            const own = Array.isArray(doc?.expressions) ? doc.expressions : []
            const list = own.length ? own : (expressionsFor(cfg.petPersona) || [])
            return {
              current: list.map((e) => ({ name: e.name, label: e.label || e.name })),
              official: Object.keys(EXPRESSION_PRESETS),
            }
          } catch { return { current: [], official: [] } }
        })(),
        /* ⭐ 她的脑子/眼睛（2026-10-26 加）——
         *   主人要能一眼看出"她能不能答、打不答得动"：
         *     brain = local（只有本地意图，够用）/ model（接了真模型）/ none（啥都没有）
         *     eyes  = on（看得见主人干嘛）/ off（看不见，只会念状态）
         *   ⚠️ 这两项**只报实情**：接不上就写接不上，不许假装她很聪明。 */
        mind: (() => {
          const got = pickRoute()
          let eyes = false
          try { eyes = Boolean(ctx.get?.('sessionQuery')?.listSessions) } catch { eyes = false }
          return {
            brain: got ? 'model' : 'local',
            brain_route: got ? `${got.route.provider}/${got.route.model}` : '',
            eyes,
            eyes_cool: Date.now() < observeFailUntil,
            chat_turns: Math.floor(chatHistory.length / 2),
            last_said: lastSaidAt,
            // 她的心事（2026-10-26）：记了几条、上一条多久前
            thoughts: {
              today: (() => { try { return thoughtRead(dayKey()).items.length } catch { return 0 } })(),
              days: (() => { try { return thoughtDays().length } catch { return 0 } })(),
              last_at: thoughtState?.lastAt || lastThoughtAt,
              gap_min: 45,
              gap_max_min: 90,
              max_per_day: THOUGHT_MAX_PER_DAY,
            },
            // 她会做的本地意图（面板直接列出来，主人不用猜"她能听懂什么"）
            intents: ['time', 'date', 'cute', 'dance', 'wave', 'sleep', 'hungry'],
          }
        })(),
        /* ⭐ 鲸鱼任务机（2026-10-30）：面板要能一眼看出"她现在能不能干活" */
        task: (() => { try { return tasks.state() } catch { return { enabled: false, state: 'unknown' } } })(),
        /* 排障：她最近真实说出口的话（聊天上下文就靠这份，问“上句”能答）。 */
        recent_spoken: recentSpoken.slice(-8).map((x) => ({ text: x.text, at: x.at, source: x.source })),
        now: Date.now(),
      })
    }
    if (req.method === 'GET' && path === '/api/deskpet/config') {
      return sendJson(res, 200, { ok: true, config: cfg, home: stateDir })
    }
    if (req.method === 'POST' && path === '/api/deskpet/config') {
      const body = await readBody(req)
      /* ⭐ 2026-11-07：写盘失败要**如实回话** —— 以前静默成功，
       *   主人看着"已保存"，重启后设置全没了（实测过）。 */
      const saved = saveCfg(body || {})
      /* ⭐ 2026-11-07：面板改完立刻重写状态文件 —— 否则要等 keeper 那一拍（≤10 秒），
       *   全屏弹幕/局域弹幕都是读状态文件（或它的 /state 镜像）才知道换了形态，
       *   主人点完看不到变化 = "点了没生效"。 */
      try { writeWinState() } catch { /* 写不进去下一拍还会补 */ }
      keeperTick()
      if (saved && saved.ok === false) {
        return sendJson(res, 200, { ok: false, error: saved.error, config: cfg })
      }
      return sendJson(res, 200, { ok: true, config: cfg })
    }
    if (req.method === 'POST' && path === '/api/deskpet/show') {
      // 面板「叫她回来」：清休息标记 + 立即拉起
      // ⭐ 2026-10-31：拖动范围已放开（可以拖出桌面）——这里同时发 posReset 信号，
      //    宿主把她摆回默认可见位（拖丢了也能一键找回）
      // 🔴 2026-11-09：如果她已经「退出」（petOn=false），只清 hide 标记不会拉起窗口，
      //    调用方会拿到假 ok ⇒ 这里顺手把总开关打开，让「叫她回来」名副其实。
      if (cfg.petOn === false) {
        try { saveCfg({ petOn: true }) } catch { /* 写盘失败也要继续尝试拉起 */ }
      }
      try { rmSync(hideFile, { force: true }) } catch { /* 无所谓 */ }
      try { writeWinState({ posReset: '1' }) } catch { }
      keepTickSafe()
      return sendJson(res, 200, { ok: true })
    }
    /* ── ⭐ 窗口指令（2026-10-26 新增）─────────────────────────────
     *   为什么要有这个接口：窗口原来只能靠**写 pet-cmd.json** 递指令，
     *   而 PetHost 对家目录**没有写权限** ⇒ 那个文件永远写不进去
     *   （实测 WriteCmd 34/34 失败）⇒ 右键菜单里的每个开关都存不住。
     *   ⇒ 现在页面直接 POST 过来，走同源代理，这条路实测是通的。
     *   ⚠️ 键名跟窗口原来用的一致（danmakuMode/voice/toolbar/…），
     *      翻译成配置名由 cmdToPatch 统一负责（只有那一处认识这些键）。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/cmd') {
      const body = await readBody(req)
      const note = applyPetCommand(body || {}, '窗口 HTTP')
      // 立刻写一遍状态文件：主人改完，页面两秒内就能看到自己变了
      try { writeWinState() } catch { /* 无所谓 */ }
      keeperTick()
      /* 🔴 2026-11-07：写盘失败要回话（窗口指令也是设置，同样会丢）。 */
      if (cfgWriteError) return sendJson(res, 200, { ok: false, error: cfgWriteError, applied: note, config: cfg })
      return sendJson(res, 200, { ok: true, applied: note, config: cfg })
    }
    /* ── ⭐ 小小鱼开关（2026-10-31 主人：「右键的菜单也要跟上要有开关小小鱼的功能」）──
     *  on=true ⇒ 平时也在桌宠身边绕圈；false ⇒ 平时隐身。
     *  ⚠️ 任务进行中她照常出现 —— whaleState() 只在**无任务**时看这个开关
     *     （pet-task.mjs minnowIdle）。落盘 petMinnow（面板/重启后保持），
     *     再立即重写状态文件 ⇒ 宿主 500ms 内收起/放出。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/minnow') {
      const body = await readBody(req)
      const on = Boolean(body?.on)
      const saved = saveCfg({ petMinnow: on })
      try { writeWinState() } catch { /* 写不进去也不许拖死请求 */ }
      keeperTick()
      if (saved && saved.ok === false) return sendJson(res, 200, { ok: false, error: saved.error, petMinnow: cfg.petMinnow })
      return sendJson(res, 200, { ok: true, petMinnow: cfg.petMinnow })
    }
    /* ── ⭐ 窗口位置（2026-10-26 新增）─────────────────────────────
     *   同样的病：位置原来存 pet-window-pos.json，PetHost 写不进去
     *   ⇒ 主人拖完她，下次启动又回老地方（实测该文件自 10/25 没更新过）。
     *   ⇒ 现在她把位置 POST 上来，DSH 落盘（DSH 对家目录有写权限）。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/pos') {
      const body = await readBody(req)
      const x = Number(body?.x), y = Number(body?.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return sendJson(res, 200, { ok: false, error: '位置不合法' })
      }
      const size = Number(body?.size)
      const payload = { X: x, Y: y, Size: Number.isFinite(size) && size > 0 ? size : undefined }
      /* ⭐ 双桌宠（B6）：按实例落各自的 pos 文件，两只的位置互不覆盖。 */
      writeJson(body?.instance === 'partner' ? posPartnerFile : posFile, payload)
      return sendJson(res, 200, { ok: true, pos: payload })
    }
    if (req.method === 'POST' && path === '/api/deskpet/say') {
      // 面板/别的插件让她说一句（语音 + 气泡都走这条路）
      const body = await readBody(req)
      const t = String(body?.text || '').slice(0, 500)
      if (!t) return sendJson(res, 200, { ok: false, error: '空的' })
      say(t)
      return sendJson(res, 200, { ok: true, said: t })
    }

    /* ══ ⭐⭐ 2026-11-09 P1：人格档案（她叫什么 / 你叫什么 / 认识多久）══════
     *  主人能改、页面能读、第一次见面能走。改完**立即重写状态文件**，
     *  不重启也能看到下一句话换称呼。 */
    if (path === '/api/deskpet/pet/persona') {
      if (req.method === 'GET') {
        const p = personaStore.ensureFirstMeet()
        return sendJson(res, 200, {
          ok: true,
          profile: { ...p, daysKnown: (() => { try { return Math.max(1, Math.floor((Date.now() - p.metAt) / 86400000) + 1) } catch { return 1 } })() },
          presets: PRIVATE_PRESETS.map((x) => ({ id: x.id, name: x.name, desc: x.desc })),
          onboarding: personaStore.needsOnboarding(),
        })
      }
      if (req.method === 'POST') {
        const body = await readBody(req)
        const patch = {}
        if (body && Object.prototype.hasOwnProperty.call(body, 'address')) patch.address = body.address
        if (body && Object.prototype.hasOwnProperty.call(body, 'selfName')) patch.selfName = body.selfName
        if (body && Object.prototype.hasOwnProperty.call(body, 'preset')) patch.preset = body.preset
        if (body && body.onboarded === true) patch.onboarded = true
        const p = personaStore.update(patch)
        try { vault.updateProfile({ owner: { name: p.address || '', call: p.address || '' } }) } catch { }
        try { writeWinState() } catch { }
        return sendJson(res, 200, { ok: true, profile: p, onboarding: personaStore.needsOnboarding() })
      }
    }

    /* ── ⭐⭐ 直播弹幕/礼物（2026-10-26）───────────────────────────────
     * 主人原话：「我现在想要的只是获取直播间的，评论跟礼物，
     *   然后转发到我们的文本框就行了，我们自己自带弹幕跟语音输入输出呀，
     *   注意每次输入要等上一条语音说完」
     *
     * ## 数据从哪来
     *   抖音插件采集好之后，用 ctx.provide('douyinLiveFeed', …) 提供。
     *   桌宠这边**只认形状不认名字**（跟状态源一样的规矩）——
     *   哪个插件提供这个形状都行，桌宠不写死"抖音"两个字。
     *
     * ## 为什么要加这一层（而不是让桌宠直接连抖音插件的 HTTP）
     *   ① 两个插件都在同一个宿主里，ctx 是最快的路（不用绕端口、不用管 CORS）
     *   ② 桌宠**不该知道**抖音的家目录在哪（拆分时就定死的规矩）
     *   ③ 万一以后别的插件也提供直播事件，桌宠一行都不用改
     */
    /* ══════════════════════════════════════════════════════════════════
       ⭐⭐ 2026-10-27 新增：**手动注入一条假观众评论**
       ──────────────────────────────────────────────────────────────────
       主人原话：「我切换直播间模式，我输入宠物下面的文本框等同于直播间的评论」

       ## 干什么
         把文本框里打的字当成**一条观众评论**塞进直播事件流。
         不真开播也能试直播间的反应（弹幕飘出来 / 她念原话 / 道谢 / 编故事）。

       ## 为什么不另写一套合成
         ⚠️ 注入的走的是**跟真观众完全一样**的路：
            洗敏感字 → 降频 → 合成 → 排队念。
         另写一套的话，测出来的行为跟真实的不一样，那测试就没意义了。

       ## 约定
         · nick 固定「你」（直播间里对观众喊"主人"很怪，也不需要）
         · kind = 'chat'（礼物另说，页面没这个入口）
         · seq 用一个**负数**区间（-1, -2, …）——
           真事件的 seq 是正数，这样两边不会撞车，也不会污染 since() 的位点。
       ================================================================== */
    return false
  }

  /* ── 聊天路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleChatRoute = async (req, res, path) => {
    /* ⭐ 2026-11-08 语音提速 Phase 1：聊天回包统一在这里加 `speechParts`。
     *
     * 为什么要有这个：页面原来拿整段 `say` 去合成，还 `slice(0, 200)` ——
     *   300 字的回复后 100 多字**根本没声音**，而且整段要等 3~8 秒才开口。
     * 现在后端把话**切好**一起送下去（切分规则只在 lib/pet-tts.mjs 一份），
     *   页面第一段先合成先播，后面的段边播边合成。
     * ⚠️ 只加字段，不改 `say`：气泡/字幕/弹幕仍然用完整原文。
     * ⚠️ 老页面不认识 speechParts 也没关系（忽略未知字段）。 */
    const sendChat = (r, payload) => {
      try {
        /* ⭐ 2026-11-09 P1：返回给页面的那句话也走同一个出口 ——
         *   否则气泡里是「小林」，页面台词条/语音还是「主人」（两个她）。 */
        if (payload && typeof payload === 'object' && typeof payload.say === 'string') {
          payload.say = personalize(payload.say, 400)
          const say = payload.say.trim()
          if (say) {
            const parts = splitSpeechText(say)
            if (parts.length > 1) payload.speechParts = parts
          }
        }
      } catch { /* 切分失败不影响回包（页面会自己按标点切） */ }
      return sendJson(r, 200, payload)
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/chat') {
      /* 🔴🔴 2026-11-08 修：这里原来是 `body += cc`（Buffer 隐式转字符串）——
       *   中文跨 TCP 分包时会被切碎成 U+FFFD（显示成 ?），主人看到的就是
       *   「你发过来全是问号」。改成 Buffer.concat 收全再一次性解码。
       *   逻辑跟 readPostBody 一致，但这段在 readPostBody 定义之前（行号更靠前），
       *   所以不能直接复用 —— 这里就地实现，注释同步。 */
      const chunks = []
      let total = 0
      try {
        for await (const cc of req) {
          const buf = Buffer.isBuffer(cc) ? cc : Buffer.from(String(cc), 'utf8')
          chunks.push(buf)
          total += buf.length
          if (total > 8192) break
        }
        const body = Buffer.concat(chunks).toString('utf8')
        const { text } = JSON.parse(body || '{}')
        const q = String(text || '').trim().slice(0, 500)
        if (!q) return sendChat(res, { ok: false, error: '空的' })
        /* ⭐ 2026-11-14：「给豆包打电话」= 冷启动拨打（关闭豆包也照打）。
         *   支持主人实际会说的别名「豆姐/豆宝」和口语「打会/打个电话」，
         *   也支持「去找豆姐聊会天」这种不带“电话”二字的说法。
         *   ⭐ 2026-11-14 晚：豆包已经开着就**不要**再关掉重开 —— 直接复用现有窗口；
         *   只有进程没起 / 窗口不见了才由 pet-dial 负责拉起。 */
        if (isDoubaoCallRequest(q)) {
          const who = /豆姐/.test(q) ? '豆姐' : (/豆宝/.test(q) ? '豆宝' : '豆包')
          setCallPeer(who)   // ⭐ 对方称呼跟着主人的话走（豆姐/豆宝/豆包）
          if (callActive()) {
            /* ⭐ 主人问「让她换个话题会生效吗」⇒ 通话中这类话 = 递话指令：
               记成 hint，下一句对豆包说的话顺着办；确认冒气泡给主人。 */
            callAuto.ownerHint = { text: String(q).slice(0, 120), at: Date.now() }
            callDebug('owner hint(call req): ' + q.slice(0, 40))
            setTimeout(() => { try { kickCallHint() } catch { } }, 300)
            const msg = `好呀，我这就跟${who}换个话题聊～`
            return sendChat(res, { ok: true, brain: 'call', say: msg, afterSeq: 0 })
          }
          const dr = startDialDoubao({ restart: false })
          const msg = dr.ok ? (`好呀，我去找${who}聊天啦，等我接通～`) : (`电话没打成：${String(dr.error || '未知错误')}`)
          return sendChat(res, { ok: true, brain: 'call', say: msg })
        }
        /* ⭐⭐ 2026-11-14 主人：「通话中让她换个话题会生效吗」⇒ 通话中打的字
           = 给通话**递话/下指令**（换话题 / 问豆包某事 / 让她提什么）：
           记成 hint —— 她的下一句对豆包说的话顺着主人的意思来；豆包正沉默时
           甚至会立刻主动接一句。确认只冒气泡给主人，不进通话音频。 */
        if (callActive()) {
          callAuto.ownerHint = { text: q.slice(0, 120), at: Date.now() }
          callDebug('owner hint: ' + q.slice(0, 40))
          setTimeout(() => { try { kickCallHint() } catch { } }, 300)
          return sendChat(res, { ok: true, brain: 'call', say: '收到～我接下句就照办', afterSeq: 0 })
        }
        /* ⭐⭐ 2026-11-09 P1：第一次见面。
         *   还没确认称呼时，这句话**不进模型**（模型会忍不住自称"主人"）——
         *   走本地两步状态机，0 token、1 秒内回答，且不会因为模型抽风而漏掉。
         *   · 第一步：她自我介绍 + 问怎么称呼你（抽名字失败会再问一次，不糊弄）
         *   · 第二步：问她想叫什么名字（她已经有名字就跳过 → done）
         *   老用户（migrated onboarded=true）完全不会看到这段。 */
        try {
          if (personaStore.needsOnboarding()) {
            const ob = personaStore.handleOnboardingReply(q)
            if (ob.done) {
              /* 引导完成 ⇒ 记忆画像里的 owner 也换成他起的称呼（否则画像永远写「主人」）。 */
              try {
                const np = personaStore.get()
                vault.updateProfile({ owner: { name: np.address || '', call: np.address || '' } })
              } catch { }
            }
            try { pushChat('user', q) } catch { }
            try { pushChat('assistant', ob.reply) } catch { }
            say(ob.reply, { noActivity: true })
            log(`[persona] 第一次见面 ${ob.done ? '完成' : '进行中'}：${q.slice(0, 20)} → ${String(ob.reply).slice(0, 30)}`)
            return sendChat(res, {
              ok: true, brain: 'onboarding', say: ob.reply,
              onboarding: ob.done ? 'done' : 'ask', afterSeq: 0,
            })
          }
        } catch (e) { log('[persona] 引导异常：' + String(e?.message || e)) }
        /* ── V1.1 陪伴系统：用户开口 = 优先级信号 ──
         *  ① 任何输入都让主动弹幕让路 60 秒（聊天优先）
         *  ② 陪伴系统自己的指令（停止弹幕/安静/看看我在做什么/五子棋/陪我…）
         *     命中就直接办 + 回话 —— 这些不该进聊天历史，也不该变成电脑任务 */
        try { companion.noteUserChat() } catch { }
        /* 反馈学习：主人主动找她说话 = 正反馈（她刚才的观察/搭话是被欢迎的） */
        try { feedback.markEngaged() } catch { }
        try {
          const ci = companion.handleUserIntent(q)
          if (ci) {
            if (ci.mode) {
              // 模式类指令走配置（面板/任务机/状态文件三处一致）
              if (ENUMS.petCompanion.includes(ci.mode)) { cfg.petCompanion = ci.mode; try { saveCfg({ petCompanion: ci.mode }) } catch { } }
            }
            if (ci.observe) {
              const obs = await companion.observeOnce()
              if (obs) companion.ingest(obs)
              const sc = companion.state().scene
              ci.reply = sc ? `主人在用「${sc.app}」，看着像${sc.label}，小鱼就静静陪着` : (ci.reply || '小鱼没看清，再叫我一次')
            }
            say(ci.reply, { noActivity: true })
            log(`[companion] 指令命中：${q.slice(0, 24)} → ${String(ci.reply).slice(0, 40)}`)
            return sendChat(res, { ok: true, brain: 'companion', say: ci.reply, afterSeq: 0 })
          }
        } catch (e) { log('[companion] 意图处理异常：' + String(e?.message || e)) }
        /* ⭐ 2026-11-01 阶段 1：主人直接在聊天里纠错游戏知识。
         *   「不对，史莱姆是红色」「记错了，这个 Boss 叫…」→ 真写进游戏档案。
         *   只在当前有游戏档案时接管；解析不出明确改动就继续走正常聊天。 */
        if (gameHub) {
          try {
            const gc = gameHub.correctFromChat(q)
            if (gc && gc.ok) {
              say(gc.reply, { noActivity: true })
              return sendChat(res, { ok: true, brain: 'game-correct', say: gc.reply, afterSeq: 0 })
            }
          } catch (e) { log('[game] 聊天纠错异常：' + String(e?.message || e)) }
          /* ⭐ 2026-11-15 主人：「不玩了跟她讨论游戏细节，她是不是懵的？」
           *   攻略查询原来只挂在游戏陪伴/面板那条路；现在聊天里问到攻略类问题
           *   （当前有游戏档案 + looksLikeGuideQuestion 命中）就自动走一次
           *   gameHub.chatAsk：wiki 现查 + 档案注入 + 答案进档案。
           *   没确认游戏 / 不像攻略问题 / 查不到 ⇒ 返回 null，聊天照旧零开销。 */
          try {
            const ga = typeof gameHub.chatAsk === 'function' ? await gameHub.chatAsk(q) : null
            if (ga && ga.answer) {
              say(ga.answer, { noActivity: true })
              log(`[game] 聊天攻略问答命中：${q.slice(0, 30)} → ${String(ga.answer).slice(0, 60)}`)
              return sendChat(res, { ok: true, brain: 'game-ask', say: ga.answer, afterSeq: 0 })
            }
          } catch (e) { log('[game] 聊天攻略问答异常：' + String(e?.message || e)) }
        }
        /* ── ⭐⭐ 2026-11-08：「她能帮你动手」——唯一入口，自动分流 ──
         *  主人原话：「我让她干活都干不了，要等同于现在跟你聊天」。
         *
         *  ## 2026-11-08 P0 合并（原来两套系统互相抢活）
         *    以前这里先看 petHands（agent），后面还有一段 petTask（windows-mcp）。
         *    主人说「把某文件删掉」→ 有时被 GUI 任务机接走，用鼠标键盘慢慢删。
         *    ⇒ 现在一个开关、一个入口 `startAnyTask()`：
         *       GUI 形态（点按钮/截图/拖窗口）→ 任务机；其余 → agent。
         *
         *  🔴 只派发、不 await（runHandsInBackground）——PetHost 代理以前是单线程，
         *    阻塞一个请求 = 整个页面冻住 + 审批按钮永远送不进来。
         *
         *  🔴 明确求助（帮我/替我/给我/麻烦你）**不再要求 matchTaskCommand 先命中**：
         *    它漏一句，主人看到的就是"命令被拒绝"。现在只要明确求助就派活，
         *    形态判断交给 pickExecutor；它判错还有 task→hands 的回退。 */
        /* 🔴 2026-11-14 主人实测：通话中打字被当成"派活给鲸鱼"（「你去跟豆姐
           聊点别的」→ looksLikeChore 命中 → 任务机启动 → 回「我看看…」，
           任务的进度碎碎念还会跟通话抢话筒）。通话中打字 = 私下跟小鱼说话，
           一律走聊天，不派活。 */
        /* ⭐⭐⭐ 2026-11-28：固定剧本优先于任务机。
         *   「小鱼小鱼，帮我找个女朋友」这类固定玩法 → 直接跑本机脚本（约 3 秒），
         *   不走模型规划、不走 agent-desktop 任务机。
         *   ⚠️ 必须放在 petHands 派活**之前**：这句话以「帮我」开头，
         *      会被 looksLikeChore / matchTaskCommand 抢走，然后栽在 lease 限制上。
         *   没装脚本 / worker 没起来 ⇒ 不接管，继续往下走普通聊天（其他用户就是这样）。 */
        if (cfg.petScripts === true) {
          const sc = (() => { try { return matchScript(q) } catch { return null } })()
          if (sc && scripts.available()) {
            say(sc.sayBefore, { noActivity: true })
            scripts.run(sc).then((r) => {
              try { say(r.ok ? sc.sayAfter : sc.sayFail, { noActivity: true }) } catch { }
              log(`[script] ${sc.id} → ${r.ok ? 'ok' : 'fail'}${r.reason ? ' (' + r.reason + ')' : ''}`)
            }).catch(() => { })
            return sendChat(res, { ok: true, brain: 'script', say: sc.sayBefore, afterSeq: 0 })
          }
          if (sc) log(`[script] 命中 ${sc.id} 但没有环境（脚本/worker 不可用）→ 走普通聊天`)
        }
        if (cfg.petHands !== false && !callActive()) {
          const mc = (() => { try { return tasks.matchTaskCommand(q) } catch { return null } })()
          /* ① 任务机的会话控制（停 / 继续 / 确认）先处理 —— 它们不是"派新活"。 */
          if (mc && (mc.kind === 'stop' || mc.kind === 'resume' || mc.kind === 'confirm')) {
            let r = null
            if (mc.kind === 'stop') {
              const did = tasks.interrupt('主人说停')
              r = { ok: true, reply: did ? '停下了！进度存着呢，鲸鱼回来了' : '现在没有在跑的任务呀～' }
            } else if (mc.kind === 'resume') {
              r = tasks.resume()
            } else {
              r = tasks.confirm(true) ? { ok: true, reply: '好，鲸鱼继续～' } : { ok: false, reply: '现在没有在等确认的任务' }
            }
            if (r.ok && mc.kind !== 'stop') say(r.reply, { noActivity: true })   // stop 那条 interrupt() 里已经说过，别复读
            log(`鲸鱼任务[${mc.kind}]：${q.slice(0, 30)} → ${r.reply}`)
            return sendChat(res, { ok: Boolean(r.ok), brain: 'task', kind: mc.kind, say: r.reply, afterSeq: 0 })
          }
          /* ② 明确求助 ⇒ 立刻派活（省一次模型往返）。 */
          if (looksLikeChore(q)) {
            const r = startAnyTask((mc && mc.kind === 'start' && mc.text) || q)
            if (r.ok) {
              log(`[hands] 接活：${q.slice(0, 30)}（${r.executor}，后台跑，不阻塞请求）`)
              return sendChat(res, {
                ok: true, brain: r.executor === 'task' ? 'task' : 'hands',
                say: r.say || '我看看…', afterSeq: 0, accepted: true,
              })
            }
            if (r.error !== 'no-route' && r.error !== 'hands-off' && r.error !== 'busy') {
              log(`[hands] 没接：${r.error}`)
            }
            /* 忙 / 没路由 / 开关关 ⇒ 继续往下走聊天，不要静默。 */
          }
        }
        /* 🔴 2026-10-26：整个处理体进**串行锁**（chatSerial）——
         *   chatHistory 是共享可变状态，并发会交错（详见 chatSerial 上面的说明）。
         *   ⇒ 现在并发请求排队进来 ⇒ 历史一轮一轮地长 ⇒ 不会串、不会乱序。 */
        return await chatSerial(async () => {
        // 🔴 2026-10-27：换人格 ⇒ 先清掉上一任的对话历史（换人就是换记忆）
        syncPersonaSwitch()
        /* ⭐ 2026-11-08：先把用户这句话里的明确事实收进 L1（规则先行，0 token）；
         *   模型失败/本地意图也能记住。普通闲聊不命中规则，不会乱写。 */
        if (cfg.petMemoryVault !== false) {
          try {
            const actCtx = (() => { try { return activityTracker ? activityTracker.state() : null } catch { return null } })()
            const rs = vault.rememberUser(q, { context: actCtx })
            if (rs.some((r) => r && r.ok && !r.duplicate && !r.ignored)) {
              try { vault.syncProfileFromAtoms() } catch { }
            }
          } catch (e) { log('[memory-vault] 写入失败：' + String(e?.message || e)) }
        }
        pushChat('user', q)
        /* ⭐ 2026-11-08 陪伴感：把这句话交给关系心脏（情绪型对话会进照顾记录）。 */
        try { heart?.noteChat?.({ role: 'user', text: q }) } catch { }
        /* ⭐ 2026-11-09 P3：本地规则只给**结构化评价**，数值由 emotion 自己算 ——
         *   LLM 永远没有直接写状态的入口。骂她 → 信任掉；道歉 → 修复。 */
        try {
          emotion.onSeen()   // 他开口 = 见面了（更新 lastSeen，避免重连线误报）
          const ap = appraiseChat(q)
          if (Object.keys(ap).length) emotion.applyAppraisal(ap)
          /* ⭐ 2026-11-10：他报喜/报忧 → 她也"为他"高兴/心疼（带对象）。 */
          const news = ownerNewsOf(q)
          if (news) onOwnerEvent({ kind: news, confidence: 0.8, evidence: q.slice(0, 80) })
          if (/(滚|闭嘴|烦不烦|讨厌你|笨死|没用|废物|别烦我)/.test(q)) emotion.onConflict()
          if (/(对不起|抱歉|我错了|别生气|原谅我|哄你)/.test(q)) {
            const rp = emotion.onRepair()
            if (rp?.repaired) log('[emotion] 冲突修复：' + String(q).slice(0, 20))
          }
        } catch (e) { log('[emotion] 评价失败：' + String(e?.message || e)) }
        /* 🔴 2026-10-26：原来只留 8 条（= 4 轮）⇒ 主人聊到第 5 轮，
         *   她已经"忘了"第一轮说过什么 ⇒ 表现就是"不能持续的多轮对话"。
         *   ⇒ 放宽到 20 条（10 轮）。她一次只说两三句，20 条也就几百 token。 */

        /* ── 第 1 层：本地意图 ── */
        const local = localBrain(q)
        if (local) {
          /* ⭐⭐ 2026-10-27 主人：「我发送讲个故事……这有听我的指令吗」
             —— 原来**没有**（brain 里一个"故事"字都没有，被当闲聊丢给模型）。
             ⇒ 现在 matchLocalIntent 会回 `story:true`，这里调 `makeStoryTeller()`
                **现编**一个（不是抽预设 —— 主人：「故事，都是要现编的」）。
             ⚠️ 必须在下面 `if (!said) said = personaLine('chat_fallback')` **之前**处理，
                否则会被兜底那句"嗯嗯，鱼在听呢"抢先，故事就没了。
             ⚠️ 编不出来（没模型/超时）⇒ 老实说编不出，不假装讲了故事。 */
          if (local.story) {
            let story = ''
            try {
              story = await makeStoryTeller()({ nick: '', content: q, kind: 'chat' })
            } catch (e) { log(`现编故事失败：${e?.message ?? e}`) }
            const saidStory = String(story || '').trim()
            if (!saidStory) {
              /* 编不出来 —— 明确告诉她，别静默不动（主人会以为指令没生效） */
              const sorry = personaLine('chat_fallback', '鱼今天脑子进水了…这个故事编不出来 (｡•́︿•̀｡)')
              pushChat('assistant', sorry)
              say(sorry, { noActivity: true })
              return sendChat(res, {
                ok: true, brain: 'local', intent: 'story-fail',
                say: sorry, anim: 'sad', afterSeq: 0,
              })
            }
            pushChat('assistant', saidStory)
            say(saidStory, { noActivity: true })
            log(`她说[本地] story 现编：${q.slice(0, 20)} → ${saidStory.slice(0, 30)}`)
            return sendChat(res, {
              ok: true, brain: 'local', intent: 'story',
              say: saidStory, anim: 'happy', afterSeq: 0,
            })
          }
          // 带动作的意图（跳舞/挥手/卖萌/困/喂饭）⇒ 宿主侧只在**有白名单动作**时跑
          let anim = String(local.anim || '')
          let said = String(local.say || '')
          if (local.action || local.intent === 'hungry') {
            // 喂饭：动作归页面（它有 feed() 和咀嚼动画），这里只回报让它做
            anim = anim || 'sulk'
            said = said || personaLine('feed', '想吃大白饭了…右键我选「喂饭」就好哦～')
          }
          if (!said) {
            /* ⭐ 2026-11-08：问候类本地意图原来 say 为空 → 随机落一句「主人说什么都好」。
             *   陪伴感改造：在吗/在不在 必须像人一样应一声。 */
            said = /在吗|在不在|在么/.test(q) ? '在呀，我在。' : personaLine('chat_fallback', '嗯嗯，鱼在听呢')
          }
          pushChat('assistant', said)
          say(said, { noActivity: true })
          log(`她说[本地] ${local.intent}：${q.slice(0, 20)} → ${said.slice(0, 30)}`)
          return sendChat(res, {
            ok: true, brain: 'local', intent: local.intent || '',
            say: said, anim,
            // 「喂饭」要让页面真的跑 feed()（它有动画和音效），不能只回一句话
            feed: local.intent === 'hungry' ? true : undefined,
            // 页面靠 afterSeq 决定要不要开始轮询 /reply（宠物这边没有会话，给 0）
            afterSeq: 0,
          })
        }

        /* ── 第 2 层：真模型（可选） ── */
        const got = pickRoute()
        if (got) {
          const t0 = Date.now()
          let r = null
          let modelErr = ''
          // 🔴 2026-10-27：人设按**当前人格**拼（原来写死"小鱼/主人" ⇒ 切人格白切）
          /* ⭐ 2026-11-08 陪伴感：关系上下文 + 按当前这句话召回的具体记忆。
           *  不再只注入 160 字「极简索引」——那只能记住“有偏好”，记不住“你说过什么”。 */
          const heartCtx = (() => { try { return heart?.contextFor?.({ feature: 'chat', text: q }) || {} } catch { return {} } })()
          const memIndex = cfg.petMemoryVault !== false
            ? (() => {
                try {
                  const recalled = (vault.memRecall({ query: q, limit: 3 }).items || [])
                    .map((x) => '· ' + String(x.text || x.summary || '').trim()).filter((x) => x !== '· ')
                  const episodes = (vault.recentEpisodes(2) || [])
                    .map((x) => '· ' + String(x.summary || '').trim()).filter((x) => x !== '· ')
                  /* ⭐ 2026-11-09 P2：整体印象常驻（≤150 字）——比记忆列表更像"她认识你"。
                   *   没有印象（新用户/空库）就不占 token。 */
                  const impression = (() => {
                    try { return String(vault.exportProfile()?.json?.impression || '').trim() } catch { return '' }
                  })()
                  const head = impression ? ['· 你对他的整体印象：' + impression] : []
                  return [...head, ...recalled, ...episodes].join('\n')
                } catch { return '' }
              })()
            : ''
          const heartBrief = [heartCtx.relationship, heartCtx.care, heartCtx.moments].filter(Boolean).join('\n')
          const sys = (() => {
            /* ⭐ 2026-11-12 主人：「跟小鱼对话跟她读取屏幕做出的反应记忆不通」。
             *   聊天历史只记"用户↔聊天回复"，她主动看屏幕说的那句（say）不在里面。
             *   ⇒ 把最近 15 分钟她真实说出口的话注入 system，问"你刚才说什么"能直接答。 */
            const recentSayBrief = (() => {
              try {
                const nowMs = Date.now()
                const list = recentSpoken
                  .filter((x) => nowMs - Number(x.at || 0) <= 15 * 60_000)
                  .slice(-4)
                const body = list.map((x) => '· ' + String(x.text || '').slice(0, 120)).join('\n')
                const last = list.length ? String(list[list.length - 1].text || '').slice(0, 120) : ''
                return { body, last }
              } catch { return { body: '', last: '' } }
            })()
            /* ⭐ 2026-10-27 主人：「我的意思就是甲+，另外碎碎念也要相关」
               `withChatDm: true` ⇒ 让模型**在回答后面顺带产出几条弹幕短评**
               （一次调用两头用，省一半 token、没有额外延迟）。
               短评由 askModel 从 `[[dm]]` 行里摘出来，挂在 r.chats 上。
               ⭐ 2026-10-28：`buildSystem` 里现在带了「现在几点 + 时段铁律」。
               ⭐ 2026-11-08：记忆库的【你记得的】也在这里注入（只限私下聊天）。 */
            const s = buildPersonaSystem(loadPersona(cfg.petPersona) || {}, {
              withChatDm: true,
              memoryBrief: memIndex,
              heartBrief,
              /* ⭐ 2026-11-15：当前游戏档案（不玩了聊游戏，她手里有已确认的知识）。 */
              gameBrief: (() => { try { return gameHub && typeof gameHub.chatBrief === 'function' ? gameHub.chatBrief() : '' } catch { return '' } })(),
              /* ⭐ 2026-11-15：任务档案简报 —— 主人问「上次让你做的事」时，她手里有细节。 */
              taskBrief: (() => { try { return taskArchive.briefFor(q) } catch { return '' } })(),
              moodBrief: [
                heartCtx.mood || '',
                (() => { try { return emotion.brief() } catch { return '' } })(),
                /* ⭐ 2026-11-10：她刚才"为他"是什么情绪 —— 回话要接得上，不能状态是松口气、
                   嘴上却冷冰冰。只带 15 分钟内的事件，过期就不提。 */
                (() => {
                  try {
                    if (!lastOwnerEvent) return ''
                    if (Date.now() - Number(lastOwnerEvent.at || 0) > 15 * 60_000) return ''
                    const cn = OWNER_EVENT_CN[lastOwnerEvent.kind] || lastOwnerEvent.kind
                    return `刚才他${cn}，你现在是「${lastOwnerEvent.label}」——说话带着这个情绪，但别把没发生的事说成发生了`
                  } catch { return '' }
                })(),
              ].filter(Boolean).join('；'),
              activityBrief: heartCtx.now || '',
              lastTalkBrief: heartCtx.lastTalk || '',
              feature: 'chat',
              /* ⭐ 2026-11-09 P1：prompt 模板里的「主人」在出口统一换成他起的称呼。 */
              address: activeCall().address,
              selfName: activeCall().selfName,
            })
            if (memIndex) {
              log(`[memory-vault] 注入具体记忆 ${memIndex.length} 字：${memIndex.replace(/\n/g, ' / ').slice(0, 120)}`)
            }
            try { log(`她说[模型]用的人设（前120字）：${s.slice(0, 120).replace(/\n/g, ' / ')}`) } catch { }
            return recentSayBrief.body
              ? s + `\n\n【你刚才真实说过的话（按时间从旧到新）】\n${recentSayBrief.body}\n【你最后说的一句】${recentSayBrief.last}\n（主人问“你刚才说什么/上一句/上句话”时，**优先按【你最后说的一句】回答**；这些是你真的说出口的，不许说没说过或答别的。）`
              : s
          })()
          const askOnce = (text) => {
            /* ⭐ 2026-11-12：屏幕反应（say 出口）不在 chatHistory 里。
             *   除了 system 注入，再把她最近真实说过的话作为 assistant 历史插到
             *   当前这句用户消息之前 —— 模型对 history 的注意力比 system 末尾更强，
             *   问"你上一句说什么"才能真的接上。 */
            const historyForModel = (() => {
              try {
                const h = Array.isArray(chatHistory) ? chatHistory.slice() : []
                const lastUser = h.length && h[h.length - 1].role === 'user' ? h.pop() : null
                const known = new Set(h.map((x) => String(x.content || '').trim()).filter(Boolean))
                const extra = recentSpoken
                  .filter((x) => Date.now() - Number(x.at || 0) <= 15 * 60_000)
                  .map((x) => String(x.text || '').trim())
                  .filter((t) => t && !known.has(t))
                  .slice(-2)
                  .map((content) => ({ role: 'assistant', content }))
                return lastUser ? [...h, ...extra, lastUser] : [...h, ...extra]
              } catch { return chatHistory }
            })()
            /* ⭐ 2026-11-08 实测补丁：模型调用原来**没有超时**——
             *  上游限流/卡住时这一句永远不返回，而 chatSerial 是串行的，
             *  后面所有聊天都会排队 ⇒ 主人看到的就是"发了一句没反应，第二句也不理"。
             *  ⇒ 20 秒硬超时 + Abort，超时按 model-error 走人格兜底，绝不堵死队列。 */
            const ac = typeof AbortController === 'function' ? new AbortController() : null
            let timer = null
            const timeout = new Promise((_, reject) => {
              timer = setTimeout(() => {
                try { ac?.abort?.() } catch { }
                reject(new Error('模型响应超时（20秒）'))
              }, 20_000)
            })
            return Promise.race([
              askModel({
                /* 🔴 2026-11-08 实测：320 token 会把回复+`[[do:…]]`标记一起截断，
                 *   留下半个 `[[` 显示给主人。抬到 480（仍然很省，一条回复最多几百 token）。
                 * 🔴 2026-11-14 真机实测：会思考的模型默认档把 480 全烧在思考上
                 *   ⇒ say 空 ⇒ 她只会说「主人说什么都好」这类兜底句（主人抓到）。
                 *   ⇒ 显式压到 low。 */
                llm: got.llm, route: got.route, text, history: historyForModel, maxTokens: 480, system: sys,
                reasoningEffort: 'low',
                signal: ac?.signal,
              }),
              timeout,
            ]).finally(() => clearTimeout(timer))
          }
          try {
            r = await askOnce(q)
          } catch (e) {
            modelErr = String(e?.message ?? e)
            log(`她说[模型]失败：${modelErr}`)
          }
          /* ⭐⭐ 2026-10-28 后置检查（第 3 层）：模型偶尔不听规矩 ——
             半夜还是说「本鱼在晒太阳」，直播模式还说「桌角」。
             ⇒ 不行就**重说一次**（把那个词点给它），还不行就换当前人格兜底句
                （宁可普通，不许穿帮）。
             ⚠️ 只查**她自己说的话**，主人说什么都不管。
             ⚠️ 「桌角/桌面」只在**直播模式**查（私下说桌面是对的）。 */
          {
            const liveNow = cfg.petSubtitleMode === 'live'
            const badOf = (x) => (x && x.say
              ? (timeConflict(x.say) || (liveNow ? liveWordBad(x.say) : ''))
              : '')
            const bad = badOf(r)
            if (bad) {
              log(`她说[模型]不能说「${bad}」⇒ 重说一次：${String(r.say).slice(0, 30)}`)
              try {
                const r2 = await askOnce(q
                  + `\n（提醒：现在${liveNow ? '在直播、你在屏幕里' : '就你们俩'}，现在是${periodOf()}，`
                  + `别说「${bad}」这种不合时宜的话）`)
                if (r2 && String(r2.say || '').trim()) r = r2
              } catch (e) { log(`她说[模型]重说失败：${e?.message ?? e}`) }
              const bad2 = badOf(r)
              if (bad2) {
                log(`她说[模型]重说还是不能说「${bad2}」⇒ 换人格兜底句`)
                r = { say: personaLine('chat_fallback', '嗯…鱼在听呢'), chats: [] }
              }
            }
          }
          if (r && r.say) {
            /* ⭐ 2026-11-10：带动手的回复**不许先给结论**。
               真机事故：天气任务还没跑，她先说「感觉外面挺晴朗的」，30 秒后被
               「全是云、下小毛毛雨」推翻。现在：只要这轮带 doTask，正文只留一句
               短的"我看看…"，结论等任务结果回来再说（并且结果进聊天记录）。 */
            let replyText = String(r.say || '')
            if (r.doTask) {
              const guessy = replyText.length > 26
                || /(查|结果|已经|成功|失败|度|℃|感觉|应该|大概|晴朗|下雨|完成了)/.test(replyText)
              if (guessy) {
                log(`她说[模型]带动手却先给结论 ⇒ 改为"我看看…"：${replyText.slice(0, 40)}`)
                replyText = '我看看…'
              }
            }
            pushChat('assistant', replyText)
            try { heart?.noteChat?.({ role: 'assistant', text: replyText }) } catch { }
            let anim = ''
            let extra = ''
            if (r.act) {
              const a = runAction(r.act)          // 白名单动作（超出的一律只说不做）
              anim = String(a.anim || '')
              extra = String(a.say || '')
              log(`她的动作[模型要的]：${r.act}`)
            }
            say(replyText, { noActivity: true })
            /* ⭐⭐ 2026-11-08 主人：「非得输入特定词语吗」
             *
             * ## 原来为什么必须说特定格式
             *   要不要动手**完全靠宿主侧正则**（matchTaskCommand + looksLikeChore）
             *   ⇒ 只有「帮我…」「查一下…」这种格式才会动手。
             *   说「桌面乱得没法看」「这报错又来了」—— 她只会回话。
             *
             * ## 现在
             *   模型在回话末尾用 `[[do:要做的事]]` 自己声明"这事我得动手"
             *   （askModel 已经把它摘到 r.doTask 上了）。
             *   ⇒ 正则快路照旧（0 延迟），这里是**主路**：她懂了就去做。
             *   ⚠️ 已经在跑别的活就不打断（busy 会被 runHandsInBackground 挡掉）。
             *   ⚠️ 只在她**真的说了话**之后才派 —— 先有回话，再动手，观感才对。 */
            if (cfg.petHands !== false && r.doTask) {
              const hr = startAnyTask(r.doTask)
              if (hr.ok) {
                log(`[hands] 她自己判断要动手（${hr.executor}）：「${r.doTask.slice(0, 50)}」`)
                try { handsLog(`自行判断  「${String(r.doTask).slice(0, 120)}」`) } catch { }
              } else {
                log(`[hands] 她想去动手但没派成：${hr.error}`)
              }
            }
            /* ⭐ 2026-10-27 主人：「我的意思就是甲+，另外碎碎念也要相关」
               模型顺带产出的弹幕短评（从 `[[dm]]` 行里摘出来的）。
               ⇒ 带回给页面，由 chatDanmakuReact 直接飘这几条
                 （**不再从固定池子里抽**，所以内容跟这轮对话相关）。
               ⚠️ 模型没按格式给（chats 为空）⇒ 页面会自动退回池子，
                  不会一条弹幕都没有（兜底，不是主路）。 */
            const chats = Array.isArray(r.chats) ? r.chats.filter((x) => String(x || '').trim()) : []
            log(`她说[模型] ${Date.now() - t0}ms：${q.slice(0, 20)} → ${replyText.slice(0, 30)}`
              + (chats.length ? `  +${chats.length}条弹幕` : ''))
            return sendChat(res, {
              ok: true, brain: 'model', intent: r.act ? 'act:' + r.act : '',
              say: replyText, anim, extraSay: extra || undefined, afterSeq: 0,
              chats: chats.length ? chats : undefined,
              doing: r.doTask ? true : undefined,
            })
          }
          /* 🔴 模型吐空串 / 超时 / 报错 —— **不许**兜成「嗯！」假装她答了。
           *    主人原话（2026-10-25）：「别拿空回复伪装成正常回答」。
           *    🔴 2026-10-26：模型**报错**和"吐空串"是两回事，必须分开报
           *      （之前模型抛异常 ⇒ r 为 null ⇒ 掉到第 3 层 ⇒ brain 报成
           *        'model-fail'，主人根本看不出"模型炸了"）。
           *      ⇒ 现在把真实错误原样带回去，面板/日志都能看见。 */
          if (modelErr) {
            log(`她说[模型]：调用失败（${Date.now() - t0}ms）—— ${modelErr}`)
            const said = personaLine('chat_fallback', '诶…鱼脑子卡了一下，再说一次？')
            pushChat('assistant', said)
            say(said, { noActivity: true })
            return sendChat(res, {
              ok: true, brain: 'model-error', intent: 'error',
              say: said, anim: 'sulk', afterSeq: 0, error: modelErr.slice(0, 200),
            })
          }
          if (r && r.empty) {
            log(`她说[模型]：空回复（${Date.now() - t0}ms）—— 如实告诉她没接上`)
            const said = personaLine('chat_fallback', '诶…这句鱼没接上，再说一次？')
            pushChat('assistant', said)
            say(said, { noActivity: true })
            return sendChat(res, {
              ok: true, brain: 'model-empty', intent: 'empty',
              say: said, anim: 'sulk', afterSeq: 0,
            })
          }
        }

        /* ── 第 3 层：人格台词兜底（真的没听懂） ── */
        const said = personaLine('chat_fallback', '嗯嗯，鱼在听呢')
        pushChat('assistant', said)
        say(said, { noActivity: true })
        return sendChat(res, {
          ok: true, brain: got ? 'model-fail' : 'no-model', intent: 'fallback',
          say: said, anim: 'sulk', afterSeq: 0,
        })
        })
      } catch (e) {
        return sendChat(res, { ok: false, error: String(e?.message ?? e) })
      }
    }
    /* ── /pet/reply：宠物没有"会话"概念 ⇒ 恒定回空。
     *  保留这个接口是为了**页面不用改**（它有无 DSH 会话两种模式都能跑）。 */
    return false
  }

  /* ── 鲸鱼任务机/鲸鱼层路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleTaskWhaleRoutes = async (req, res, path) => {
    /* ── 鲸鱼任务机 API（2026-10-30 V1）──────────────────────────────
     *  POST /pet/task          {text}   下任务（聊天框之外的第二入口，面板用）
     *  POST /pet/task/interrupt         中断（双击桌宠本体走这里，同一个闸）
     *  POST /pet/task/confirm  {approve} 确认闸批复
     *  POST /pet/task/resume            显式继续
     *  GET  /pet/task/state             任务机状态（面板/测试轮询）
     *  GET  /pet/whale                  鲸鱼层动画状态（whale.html 250ms 轮询） */
    if (req.method === 'POST' && path === '/api/deskpet/pet/task') {
      try {
        /* 🔴 2026-11-08：这个 HTTP 入口跟聊天入口用**同一个开关**（petHands）。
         *   以前它单独看 petTask ⇒ 面板关掉「鲸鱼助理」后，直接 POST 这个路由
         *   仍然能起任务 ⇒ 开关只关了一半。现在一个开关全关。 */
        if (cfg.petHands === false) {
          return sendJson(res, 200, {
            ok: false, error: '「她能动手」已关闭（面板里打开再用）', state: tasks.state(),
          })
        }
        const { text } = await readPostBody(req)
        const r = tasks.start(String(text || ''))
        if (r.ok) say(r.reply)
        return sendJson(res, 200, { ok: Boolean(r.ok), reply: r.reply, state: tasks.state() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/task/interrupt') {
      try {
        const did = tasks.interrupt('主人双击了桌宠')
        /* 🔴🔴 2026-11-11：双击只停任务，不许再等于“闭嘴两分钟”。
         *   以前这里调 companion.interrupt() ⇒ quietUntil=+120 秒，
         *   视觉观察/主动弹幕全被 outlet 拦掉，主人越点她越慢。
         *   陪伴系统真正的静音只认主人明确说的 silent / userDmOff。 */
        try { feedback.markInterrupted() } catch { }
        return sendJson(res, 200, { ok: true, interrupted: did, state: tasks.state() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/task/confirm') {
      try {
        const { approve } = await readPostBody(req)
        const did = tasks.confirm(approve !== false)
        return sendJson(res, 200, { ok: true, applied: did, state: tasks.state() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/task/resume') {
      try {
        /* 同一个开关：关掉「她能动手」后，"继续"也不能把任务拉起来。 */
        if (cfg.petHands === false) {
          return sendJson(res, 200, { ok: false, error: '「她能动手」已关闭（面板里打开再用）', state: tasks.state() })
        }
        const r = tasks.resume()
        if (r.ok) say(r.reply)
        return sendJson(res, 200, { ok: Boolean(r.ok), reply: r.reply, state: tasks.state() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/task/state') {
      return sendJson(res, 200, { ok: true, ...tasks.state(), health: tasks.health() })
    }
    /* ⭐ 2026-11-09：弹钢琴（**后端能力，面板不暴露**）。
     *   主人问的是"能不能弹"，所以留着这条 HTTP 接口 + 两个测试脚本；
     *   但界面上**没有入口** —— 改前端是另一回事，不在这轮范围里。
     *   mode=native → 独立演奏器 exe（和弦，支持同时按住多个键）
     *   mode=simple → agent-desktop batch（单音） */
    if (req.method === 'POST' && path === '/api/deskpet/pet/piano') {
      try {
        if (cfg.petHands === false) return sendJson(res, 403, { ok: false, error: '「她能动手」关着' })
        /* 🔴 2026-11-12 主人：「看b站视频时按 u/j 会自动播放暂停，不管在什么界面都有反应」。
         *   根因是钢琴用 keybd_event 向**整个系统**发键（见 pet-piano.mjs 的 NOTE_KEYS 注释）。
         *   两道闸：① 音阶里已经去掉 j/k/l/u；② 这里再挡一次 ——
         *   主人正在看视频/听歌时**根本不弹**，免得抢走播放器焦点或误触快捷键。 */
        const actNow = (() => { try { return activityTracker ? activityTracker.state() : null } catch { return null } })()
        const playingMedia = Boolean(actNow && (
          actNow.kind === 'watching_video' || actNow.kind === 'listening_music'
          || (actNow.player && actNow.player.paused === false && Number(actNow.player.duration) > 0)
        ))
        if (playingMedia) {
          return sendJson(res, 200, { ok: false, skipped: 'media-playing', error: '主人正在看视频/听歌，这时候弹琴会打断他 —— 等一下再弹' })
        }
        const body = await readPostBody(req)
        const sheet = body && body.sheet ? body.sheet : DEMO_TWINKLE
        const mode = String((body && body.mode) || 'simple')
        if (mode === 'native') {
          /* 🔴 必须用独立 exe：PetHost 进程里 keybd_event 投递不到前台窗口（实测）。 */
          const r = playNativeLocal(sheet, { pluginDir })
          return sendJson(res, 200, { ok: true, mode, ...r })
        }
        const r = await playSimple(agentDesktop, sheet)
        return sendJson(res, 200, { ok: true, mode: 'simple', ...r })
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String(e?.message || e).slice(0, 300) })
      }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/piano/stop') {
      /* 演奏器是短进程，脚本跑完自己松开所有键；这里只是让面板有个确定的「停」反馈。 */
      return sendJson(res, 200, { ok: true, stopped: true })
    }
    /* ⭐ 鲸鱼层页面自白入口（2026-10-31）：whale.js 每 2s POST 运行时状态 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/whale/debug') {
      try {
        const b = await readPostBody(req)
        whaleDebug = { at: Date.now(), ...(b || {}) }
        return sendJson(res, 200, { ok: true })
      } catch { return sendJson(res, 200, { ok: false }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/whale') {
      whalePollN++
      whalePollAt = Date.now()
      /* ⭐ 页面自白搭轮询顺风车（2026-10-31）：whale.js 每 8 拍把运行时状态
       *  塞进查询串 —— GET 无预检，轮询活着就一定送到，记进 diag 定案用 */
      try {
        const u = new URL(req.url, 'http://x')
        const dbgRaw = u.searchParams.get('dbg')
        if (dbgRaw) whaleDebug = { at: Date.now(), via: 'poll', ...JSON.parse(dbgRaw) }
        /* ⭐ v0.5.23 实时位置（每拍都带）：任务机等小小鱼游到位再真操作 */
        const qx = Number(u.searchParams.get('px')), qy = Number(u.searchParams.get('py'))
        if (Number.isFinite(qx) && Number.isFinite(qy)) whalePos = { x: qx, y: qy, at: Date.now() }
      } catch { }
      // petX/petY = 桌宠锚点（CSS px，来自 posFile，未知给 0 由页面自己兜底）；
      // x/y = 当前目标（物理 px，MCP 坐标系）。physW 未知时页面按 scale=1 画。
      const w = tasks.whaleState()
      const a = petAnchorOf()
      return sendJson(res, 200, {
        ok: true, on: Boolean(w.on), mode: w.mode, x: w.x, y: w.y,
        text: w.text, step: w.step, total: w.total,
        /* 位置未知给 null（不是 0）：页面收到 null 会用屏幕中心兜底，
         * 收到 0 会以为桌宠真的在 (0,0) → 小小鱼绕到屏幕左上角去（实测踩过）。 */
        petX: a ? a.x : null, petY: a ? a.y : null, physW: 0,
      })
    }
    return false
  }

  /* ── 视觉/陪伴/诊断路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleVisionRoutes = async (req, res, path) => {
    /* ── V1.1 陪伴系统 API ────────────────────────────────────────────
     *  GET  /pet/companion/state          模式/场景/棋盘/语音状态（面板轮询）
     *  POST /pet/companion/mode  {mode}   切模式（toolbar 循环按钮 / 面板）
     *  GET  /pet/companion/dm?since=N     主动弹幕队列（本地弹幕层轮询）
     *  POST /pet/companion/observe        按需观察一次（面板"看一眼"按钮） */
    if (req.method === 'GET' && path === '/api/deskpet/pet/companion/state') {
      return sendJson(res, 200, { ok: true, ...companion.state() })
    }
    /* ⭐ 2026-10-30 新增：诊断快照（面板/自检/验收共用）
     * 为什么要有它：配置项到底有没有生效，之前只能靠"看行为猜"。
     * 数值配置（petObserveSec 等）曾经因为 normalize() 丢掉 number 而永远是默认值，
     * 光看面板根本发现不了 —— 必须有个地方能把**内存里的真值**读出来。
     * ⚠️ token 只报 hasToken 布尔，绝不回显内容。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/diag') {
      const toolState = (() => { try { return agentDesktop.state() } catch { return null } })()
      return sendJson(res, 200, {
        ok: true,
        build: 5,
        cfg: {
          petOn: cfg.petOn, petPersona: cfg.petPersona,
          petDanmakuMode: cfg.petDanmakuMode, petSubtitleMode: cfg.petSubtitleMode,
          petCompanion: cfg.petCompanion,
          /* 这五个数值项是 P0 修复的验收点：改配置后这里必须跟着变 */
          petObserveSec: cfg.petObserveSec,
          petDmMinSec: cfg.petDmMinSec,
          petDmMaxSec: cfg.petDmMaxSec,
          petThoughtGap: cfg.petThoughtGap,
          petTaskMaxSteps: cfg.petTaskMaxSteps,
          /* ⭐ 2026-11-08：动手只有一个开关（petHands）。 */
          petHands: cfg.petHands,
          /* ⭐ 2026-10-31：小小鱼开关 + 工具服务生命周期（诊断可读的真值） */
          petMinnow: cfg.petMinnow,
          petToolProvider: cfg.petToolProvider,
          petAgentDesktopPath: cfg.petAgentDesktopPath,
          petBoardRegion: cfg.petBoardRegion,
          petDragMode: cfg.petDragMode,
          petHudRegion: cfg.petHudRegion,
          /* 视觉四项来自**专属存储**（cfgVision），不是主配置 —— 权威值在这 */
          ...(() => { try { const v = readVisionStore(); return { petVisionOn: v.petVisionOn, petVisionScenes: v.petVisionScenes, petVisionPerHour: v.petVisionPerHour, petVisionPerDay: v.petVisionPerDay } } catch { return {} } })(),
        },
        mcp: {
          provider: 'agent-desktop', taskEnabled: cfg.petHands !== false,
          /* ⭐ agent-desktop 状态（phase/pid/lastError/session）：面板与自检据此判断
           *  "工具服务"是否真的可用——这是真握手出来的结论，不是猜的 */
          svc: toolState,
        },
        /* ⭐ 鲸鱼层覆盖页活性（2026-10-31）：n 在涨 = 页面活着在轮询 */
        whalePoll: { n: whalePollN, at: whalePollAt },
        whaleDebug: whaleDebug,
        companion: companion.state(),
        vision: (() => { try { return vision.state() } catch { return null } })(),
        perceive: (() => { try { return perceiver.state() } catch { return null } })(),
        /* L1/L2/L5 的地基状态：指纹库几条、适配器几个、出口投递统计 */
        foundation: {
          apps: (() => { try { return { count: sceneResolver.count(), source: sceneResolver.source() } } catch { return null } })(),
          adapters: (() => { try { return { count: adapters.count(), list: adapters.list(), broken: adapters.broken() } } catch { return null } })(),
          outlet: (() => { try { return outlet.state() } catch { return null } })(),
          feedback: (() => { try { return feedback.state() } catch { return null } })(),
          /* ⚠️ 场景层的数据统一从 vault 拿（vault.state().scenes），不直连 memory。 */
        memory: (() => { try { return vault.state().scenes } catch { return null } })(),
          memory_vault: (() => { try { return vault.state() } catch { return null } })(),
          game: (() => { try { return { live: gameHub?.liveOn?.(), subjects: gameHub?.listSubjects?.().length || 0, web: gameHub?.webSearch?.state?.() || null } } catch { return null } })(),
        },
        task: { health: (() => { try { return tasks.health() } catch { return null } })() },
      })
    }
    /* ── V2 真视觉（2026-10-30 开发第二阶段）─────────────────────────
     *  GET  /pet/vision/state                                    开关/授权/预算/上一次
     *  POST /pet/vision/config {on?, scenes?, perHour?, perDay?}   改授权与预算
     *  POST /pet/vision/look {question?, sceneKind?, reason?}      看一眼（唯一视觉入口）
     *  🔴 默认关。关了之后 look 会如实报 vision-off，**不会偷偷截屏**。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/vision/state') {
      const vstore = readVisionStore()
      return sendJson(res, 200, {
        ok: true, ...vision.state(),
        model: vstore.petVisionModel,
      })
    }
    /* ⭐ 2026-11-11 「视觉模型」下拉的选项来源。
     *   主人原话：「要可以自己选，视觉跟对话模型，像下拉菜单一样，不同机器的都不同」。
     *   ⇒ 这里**不写死任何 provider/model**：本机注册表里有什么就列什么，
     *     再按 resolveModelInfo 的能力标出"吃不吃图"，最后把本机实测成绩单贴上去。
     *   为什么要成绩单：普通用户看名字分不出 `provider-a/fast-vision`
     *     和 `provider-b/slow-vision` —— 一个 6 秒、一个 34 秒；一个爱说话、一个爱沉默。
     *   ⚠️ 只读：不切模型、不改设置、不截图。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/vision/models') {
      try {
        const llm = (() => { try { return ctx.get?.('llm') ?? null } catch { return null } })()
        if (!llm) return sendJson(res, 200, { ok: false, error: 'DSH 的模型服务还没接上（插件刚起？等两秒）' })
        const u = new URL(req.url, 'http://x')
        const wantRefresh = u.searchParams.get('refresh') === '1'
        const nowMs = Date.now()
        /* 列一遍 provider 的模型要逐个查能力，比较贵 ⇒ 缓存 10 分钟（面板打开很频繁）。 */
        if (!wantRefresh && visionModelsCache.data && nowMs - visionModelsCache.at < 10 * 60_000) {
          return sendJson(res, 200, { ...visionModelsCache.data, cached: true })
        }
        const providers = (() => { try { return llm.listProviders?.() || [] } catch { return [] } })()
        const groups = []
        for (const p of providers) {
          const pid = String(p?.id || '')
          if (!pid) continue
          let models = []
          try {
            models = (await llm.listModels?.(pid)) || []
          } catch { models = [] }
          /* 老 provider 不实现 listModels ⇒ 至少把它自己的默认模型列出来，别让面板空白。 */
          if (!models.length && p?.defaultModel) models = [{ id: String(p.defaultModel), name: String(p.defaultModel) }]
          const entries = []
          for (const m of models) {
            const mid = String(m?.id || '')
            if (!mid) continue
            let imageOk = null      // null = 查不到（不报能力的 provider），面板照样列
            let reasoning = false
            try {
              const info = await llm.resolveModelInfo(pid, mid)
              imageOk = Array.isArray(info?.inputModalities) ? info.inputModalities.includes('image') : null
              reasoning = Boolean(info?.reasoning)
            } catch { imageOk = null }
            entries.push({
              id: `${pid}/${mid}`,
              name: String(m?.name || mid),
              badge: m?.badge ? String(m.badge).slice(0, 24) : '',
              imageOk,
              reasoning,
            })
          }
          if (entries.length) groups.push({ provider: pid, name: String(p?.name || pid), models: entries })
        }
        /* 本机成绩单：哪个 route 成功率高、多久一次、说来率多少（采样不足不推荐） */
        const readLog = (f) => {
          try { return existsSync(f) ? parseLines(readFileSync(f, 'utf8')) : [] } catch { return [] }
        }
        const personaDoc = (() => { try { return loadPersona(cfg.petPersona) || {} } catch { return {} } })()
        const chatt = Number(personaDoc?.mind?.chattiness)
        const worthFloor = Number.isFinite(chatt) ? Math.max(0.3, Math.min(0.7, 0.35 + (1 - chatt) * 0.35)) : 0.5
        const stats = summarizeRoutes({
          vision: readLog(join(stateDir, 'vision.log')),
          decision: readLog(join(stateDir, 'decision.log')),
          nowMs, days: 7, worthFloor,
        })
        const statOf = (route) => stats.routes.find((r) => r.route === route) || null
        for (const g of groups) {
          for (const m of g.models) {
            const s = statOf(m.id)
            m.stat = s ? { ...s, text: routeBadge(s) } : null
            m.recommended = Boolean(stats.recommended && stats.recommended === m.id)
          }
          /* 成绩单里有、但本机注册表里已经没有的 route（换机/换号）也贴出来：
           * 让主人看到"她其实一直在用这个，但它现在不可用了"，而不是悄悄换掉。 */
          g.models.sort((a, b) => (Number(b.recommended) - Number(a.recommended)) || ((b.stat?.looks || 0) - (a.stat?.looks || 0)))
        }
        const gone = stats.routes
          .filter((r) => r.route && !groups.some((g) => g.models.some((m) => m.id === r.route)))
          .slice(0, 12)
          .map((r) => ({ ...r, text: routeBadge(r), available: false }))
        const followRoute = (() => {
          try { const r = pickRoute()?.route; return r ? `${r.provider}/${r.model}` : '' } catch { return '' }
        })()
        const data = {
          ok: true,
          follow: followRoute,
          model: readVisionStore().petVisionModel,
          groups,
          gone,
          recommended: stats.recommended,
          stats: { windowDays: stats.windowDays, totals: stats.totals },
          at: nowMs,
        }
        visionModelsCache = { at: nowMs, data }
        return sendJson(res, 200, data)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* 页面文字读取（只读）：供阅读场景/排障手动验证；仍受「看屏幕」总开关约束。 */
    if (req.method === 'GET' && path === '/api/deskpet/pet/read/state') {
      return sendJson(res, 200, {
        ok: true,
        on: Boolean(readVisionStore().petVisionOn),
        script: 'tools/pet-read-text.ps1',
        source: 'uia|ocr',
      })
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/read/text') {
      try {
        if (!readVisionStore().petVisionOn) return sendJson(res, 200, { ok: false, code: 'vision-off', error: '看屏幕没开：先打开「看屏幕」才能读页面文字' })
        const b = await readPostBody(req)
        const r = await textReader.readText({
          proc: String(b.proc || '').slice(0, 80),
          title: String(b.title || '').slice(0, 200),
          maxChars: Number(b.maxChars) || 5000,
        })
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* 感知与决策（她自己判断什么时候看）：状态 + 手动踢一拍（验收用） */
    if (req.method === 'GET' && path === '/api/deskpet/pet/perceive/state') {
      return sendJson(res, 200, { ok: true, ...perceiver.state() })
    }
    /* HUD 级测量（按需）：量一块屏幕区域的颜色构成 —— 算出来的，不是猜的 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/hud/read') {
      try {
        const b = await readPostBody(req)
        const region = String(b.region || cfg.petHudRegion || '').trim()
        if (!region) return sendJson(res, 200, { ok: false, error: '没设 HUD 区域（面板里填 x,y,w,h）' })
        const r = await hudRead(region)
        if (!r) return sendJson(res, 200, { ok: false, error: 'HUD 读取失败（区域不对或脚本跑不起来）' })
        return sendJson(res, 200, { ok: true, ...r, calibrated: false, note: '这是颜色占比（量出来的），还没标定成血量/饥饿/理智' })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/perceive/tick') {
      try {
        const r = await perceiver.tick()
        return sendJson(res, 200, { ok: true, ...r, state: perceiver.state() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/vision/config') {
      try {
        const b = await readPostBody(req)
        /* ⭐ 写**专属存储**（vision-settings.json），不走 saveCfg ——
         *   这是治"视觉授权被别的写入方抹掉"的关键：全插件只有这一个口子能写它。 */
        const next = writeVisionStore({
          on: typeof b.on === 'boolean' ? b.on : undefined,
          scenes: typeof b.scenes === 'string' ? b.scenes : undefined,
          perHour: b.perHour !== undefined ? b.perHour : undefined,
          perDay: b.perDay !== undefined ? b.perDay : undefined,
          model: typeof b.model === 'string' ? b.model : undefined,
        })
        return sendJson(res, 200, {
          ok: true,
          on: next.on, scenes: next.scenes,
          model: next.model,
          allow: { perHour: next.perHour, perDay: next.perDay },
          /* 🔴 2026-11-07：以前这里把**家目录绝对路径**回给浏览器
           *   （store 字段）。面板根本不用这个字段，纯泄露本机路径 ⇒ 去掉。 */
        })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/vision/look') {
      try {
        const b = await readPostBody(req)
        const st = (() => { try { return companion.state() } catch { return null } })()
        const r = await vision.look({
          question: String(b.question || '').slice(0, 200),
          sceneKind: String(b.sceneKind || st?.scene?.kind || ''),
          scene: st?.scene || null,
          /* proc：看指定应用（PrintWindow，被遮挡也能截、不抢焦点）；留空 = 前台 */
          proc: String(b.proc || '').slice(0, 40),
          reason: String(b.reason || 'manual'),
        })
        /* 看得清就把这句话说出去（走统一出口 say：气泡+语音+日记）；
         * 看不清就**只说一句"看不清"**，不许把 summary 当事实播报。
         * 🔴 2026-11-21 主人：「看屏幕为什么又跟之前一样，在DeepSeek里看什么桌宠跟自检报告」
         *   manual-activity 是**看屏幕开关打开时的探测**，不是她要说话：
         *   模型返回的 activity 是“主人在做什么”的事实标签，原样 say() 会变成
         *   「在 DeepSeek 里看…」这种摄像头播报。这个分支只返回结果给面板/状态，
         *   不进气泡、不进语音、不写 activity 通道。 */
        if (r.ok && (r.summary || r.activity)) {
          if (String(b.reason || '') === 'manual-activity') {
            r.said = ''
          } else {
            const base = r.summary || r.activity
            const line = r.confidence < 0.5 ? `好像${base}…但鱼看不太清` : base
            say(line)
            r.said = line
          }
        }
        return sendJson(res, 200, r)
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/companion/mode') {
      try {
        const body = await readPostBody(req)
        const mode = String(body.mode || '')
        if (!ENUMS.petCompanion.includes(mode)) return sendJson(res, 200, { ok: false, error: '未知模式：' + mode })
        cfg.petCompanion = mode
        try { saveCfg({ petCompanion: mode }) } catch { /* 落盘失败就只活在本拍 */ }
        return sendJson(res, 200, { ok: true, set: mode })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/companion/dm') {
      const u = new URL(req.url, 'http://x')
      return sendJson(res, 200, companion.pollDm(u.searchParams.get('since') || 0))
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/companion/observe') {
      try {
        const obs = await companion.observeOnce()
        if (obs) companion.ingest(obs)
        const s = companion.state()
        const sc = s.scene
        return sendJson(res, 200, {
          ok: true,
          scene: sc ? { kind: sc.kind, label: sc.label, app: sc.app, title: sc.title, confidence: sc.confidence } : null,
          said: sc ? `主人在用「${sc.app}」，看着像${sc.label}` : '小鱼没看清，再叫我一次',
        })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/board/state') {
      const b = companion.state().board
      const rec = companion.boardRecommend()
      return sendJson(res, 200, { ok: true, board: b, rec, region: cfg.petBoardRegion || '' })
    }
    return false
  }

  /* ── 直播事件路由（2026-11-08 从 handle() 拆出；行为一字未改） ── */
  const handleLiveRoutes = async (req, res, path) => {
    if (req.method === 'POST' && path === '/api/deskpet/pet/live/inject') {
      /* ⚠️ 2026-11-08：跟 /pet/chat 同一个修法（Buffer.concat 收全再解码）——
       *   `body += cc` 会让跨分包的中文变成 U+FFFD（问号）。
       *   直播评论/礼物名全是中文，这条同样会中招。 */
      const chunks = []
      let total = 0
      try {
        for await (const cc of req) {
          const buf = Buffer.isBuffer(cc) ? cc : Buffer.from(String(cc), 'utf8')
          chunks.push(buf)
          total += buf.length
          if (total > 8192) break
        }
        const o = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        const kind = o.kind === 'gift' ? 'gift' : 'chat'
        const content = String(o.content || '').trim().slice(0, 200)
        /* 🔴🔴 2026-10-27 修（真 bug）：原来这里**先**判 content 非空，
           可**礼物根本没有 content**（它只有 giftName）——
           ⇒ 注入礼物一定被拒（"空的"）⇒ 主人想试礼物播报永远试不出来。
           ⇒ 现在按 kind 分开判：礼物看 giftName，评论看 content。 */
        if (kind === 'gift') {
          if (!String(o.giftName || '').trim()) return sendJson(res, 200, { ok: false, error: '礼物没名字' })
        } else if (!content) {
          return sendJson(res, 200, { ok: false, error: '空的' })
        }
        const nick = String(o.nick || '你').trim().slice(0, 20) || '你'
        injectSeq -= 1
        const ev = { seq: injectSeq, kind, nick, content, at: Date.now(), injected: true }
        if (kind === 'gift') {
          ev.giftName = String(o.giftName || '小心心')
          ev.repeatCount = Math.max(1, Number(o.repeatCount) || 1)
        }
        injectBuf.push(ev)
        if (injectBuf.length > 50) injectBuf.shift()
        log(`注入一条${kind === 'gift' ? '礼物' : '评论'}（主人手打）：${nick}：${(kind === 'gift' ? ev.giftName : content).slice(0, 20)}`)
        return sendJson(res, 200, { ok: true, seq: ev.seq })
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) })
      }
    }

    if (req.method === 'GET' && path === '/api/deskpet/pet/live') {
      const u = new URL(req.url, 'http://x')
      const seq = Number(u.searchParams.get('since') || 0)
      const limit = Number(u.searchParams.get('limit') || 5)
      const feed = liveFeedOf()
      let raw = []
      let status = {}
      /* 🔴🔴 2026-10-27 修（真 bug）——
       *   原来这里 `if (!feed) return {running:false, events:[]}` **提前返回**了，
       *   ⇒ 主人手打的注入评论（文本框 = 直播间评论）根本走不到合成那一步
       *     ⇒ 打字没反应。
       *   ✅ 现在：没有直播源也照样往下走（raw 是空的 + injectBuf 里可能有东西）。
       *      running 如实报 false（没有真直播），但那不代表"不能注入"。 */
      if (feed) {
        try {
          raw = typeof feed.since === 'function' ? (feed.since(seq, limit) || []) : []
          status = typeof feed.status === 'function' ? (feed.status() || {}) : {}
        } catch (e) {
          return sendJson(res, 200, { ok: false, events: [], error: String(e?.message ?? e) })
        }
      }
      /* ⭐⭐ 2026-10-26 内容重做：合成在**宿主**这边做，不在页面里。
       *   ① 页面是普通脚本（`<script src="pet.js">`，没有 ESM import）
       *      ⇒ 拿不到 lib/live-say.mjs；宿主是 ESM ⇒ 直接 import。
       *   ② 合成需要**跨请求的状态**（洗牌袋"不重样"、同一人降频、
       *      "念完上一条再取最新一条"）—— 这些东西放页面里会随窗口重载丢。
       *   ⇒ 宿主合成好，页面只负责"飘出去 / 念出去"。
       *
       *   每条事件给页面两个字段：
       *     dmText  = 弹幕那句（用户名 + 观众的话）—— 屏上滚的
       *     sayText = 她念的那句（她自己的话：感谢/故事/谢谢）—— 她嘴里的
       */
      const composer = liveComposer()
      /* ⭐ 2026-10-27：把**手动注入的假评论**合进来（文本框 = 直播间评论）。
       *   跟真事件一起走同一条合成路 ⇒ 测出来的行为就是真行为。
       *   ⚠️ 读完就清空（它们不落盘、不进 since() 的位点）。 */
      if (injectBuf.length) {
        for (const ev of injectBuf) raw.push(ev)
        injectBuf.length = 0
      }
      const events = []
      for (const ev of raw) {
        try {
          const c = await composer.compose(ev, { tellStory: makeStoryTeller() })
          if (!c) continue          // 敏感字/空 ⇒ 丢掉，不进屏也不念
          events.push({
            seq: Number(ev.seq || 0),
            kind: c.kind,
            dmText: c.dmText,
            sayText: c.sayText,
            at: Number(ev.at || 0),
            /* ⭐ 2026-10-27 主人新方案：
               「可以满屏飘观众评论但是要回的那句话要飘在小鱼的头上，
                 然后停住，小鱼回答完才飘走」
               ⇒ 页面要靠这两个字段决定这条评论走哪条路：
                 · reply=true  ⇒ **悬在她头顶**，停住，等她说完才放走
                 · float=false ⇒ 连飘都不飘（纯表情 / 复读 / 欢迎词）
               ⚠️ 判据在宿主算，不在页面算 —— 页面是普通脚本，
                  拿不到 lib/live-say.mjs（跟合成同一个理由）。 */
            reply: Boolean(String(c.sayText || '').trim()),
            float: worthFloating(ev.kind === 'gift' ? c.dmText : String(ev.content || '')),
            /* ⭐⭐⭐ 2026-10-27 主人：三段播报要把话说清楚
                 「系统音：张某蛋说，随机音：小鱼你好胖，小鱼：…」
               ⇒ 页面需要**分开的两段文本**，不能只有拼好的 dmText：
                 · who    = 第①段（系统音念"谁说了话"）
                 · spoken = 第②段（随机音念的正文）
               ⚠️ 评论：正文就是观众原话；礼物：是"送给小鱼一个火箭"那种人话。
               ⚠️ 礼物还多两个字段：topGift（最高档 ⇒ 100% 讲故事）。
               ⚠️ 判据在宿主算，页面只负责播 —— 跟 reply/float 同一个理由：
                  页面是普通脚本，拿不到 lib/*.mjs。 */
            who: c.kind === 'gift' ? String(c.giftWho || '') : '',
            spoken: c.kind === 'gift' ? String(c.giftSpoken || '') : String(ev.content || ''),
            topGift: Boolean(c.topGift),
            /* ⭐ 2026-10-28：礼物只抬她自己的第③段（音调/语速），
               textbox 测试和真实礼物走同一条路。 */
            giftTune: c.kind === 'gift' ? giftTuneFor(cfg.petPersona) : undefined,
            /* ⭐ 2026-10-28 深夜：模型现编的 2~3 条相关短评（甲+）——
               页面播报她回应时当弹幕飘出去（好几个角度），没有就是空 */
            chats: Array.isArray(c.chats) ? c.chats : undefined,
            /* 排障探针（2026-10-28 深夜）：看进程里这些判定到底返回什么 */
            dbg: {
              wR: worthReading(String(ev.content || '')),
              wW: isWelcomeWord(String(ev.content || '')),
              cA: isCareAbout(String(ev.content || '')),
              rErr: c.replyError ? String(c.replyError).slice(0, 120) : '',
            },
          })
          /* ⭐ 评论的 ③：模型现编（异步，不阻塞这条评论的飘屏）——
             编好 ⇒ 补一条 reply 事件（悬停 + 三段播报 + 气泡）；编不出 ⇒ 不硬说。 */
          if (c.kind === "chat" && !String(c.sayText || "").trim() && events[events.length - 1].float) {
            /* ⭐ 2026-10-28 10:15：真排上模型才告诉页面"这条会有观众播报"——
               页面收到就先在后台把 ①② 的声音做好，等回复到了气泡一悬就开口。 */
            const replyTag = scheduleLiveReply(ev, c.dmText)
            if (replyTag) {
              const last = events[events.length - 1]
              last.awaitReply = true
              last.replyTag = replyTag
              last.who = String(ev.nick || "")
              last.spoken = String(ev.content || "")
            }
          }
        } catch (e) {
          log(`直播事件合成出错（已兜住）：${e?.message ?? e}`)
        }
      }
      /* ⭐ 2026-10-28 10:48：回复事件放最后 —— 保证同一批里评论事件先到页面，
         否则 reply 先到、页面还没有这条评论，会被当成过期回复丢掉。 */
      while (pendingReplyEvents.length) events.push(pendingReplyEvents.shift())
      return sendJson(res, 200, {
        ok: true,
        running: Boolean(status.running),
        room: String(status.roomId || ''),
        lastSeq: Number(status.lastSeq || 0),
        events,
        /* ⭐ 2026-10-28：把采集侧的**底层计数**也带出来 ——
           「一条评论都没收到」时，一眼能分清是
             · pushOk=false ⇒ 抖音那条弹幕 WS 压根没建（UA/点击手势那三件套没过）
             · frames=0    ⇒ WS 建了但一帧没回来（服务端没推 / 通道不对）
             · messages>0  ⇒ 帧到了但 protobuf 没解出来（解码器问题）
           不用再靠猜。 */
        feed: (() => {
          const ss = status.sessionStats || null
          return {
            frames: Number(ss?.frames || 0),
            messages: Number(ss?.messages || 0),
            chats: Number(ss?.chats || 0),
            gifts: Number(ss?.gifts || 0),
            pushOk: Boolean(ss?.pushOk),
            errors: Number(ss?.errors || 0),
            lastAt: Number(ss?.lastAt || 0),
            buffered: Number(status.buffered || 0),
          }
        })(),
        /* 2026-10-28 深夜排障指纹：idx = 这次重载有没有重跑 index.js；
           lib = lib 模块有没有逃出 ESM 缓存。 */
        idxStamp: 'idx-20261028-2021',
        libStamp: String(LIB_STAMP || ''),
        /* ⭐ 2026-10-28：证明 pet-brain 也真重载了（旧缓存里根本没有 periodOf）——
           顺便把"它现在认为几点 / 半夜这句算不算冲突"报出来，
           主人再问"晚上怎么还说晒太阳"时，这一行就能分清是模型没听还是根本没注入。 */
        brainPeriod: (() => { try { return periodOf() } catch { return '' } })(),
        brainConflict: (() => { try { return timeConflict('本鱼在晒太阳') } catch { return '' } })(),
        composerDbg: typeof composer.debug === 'function' ? composer.debug : (composer.debug || null),
      })
    }

    /* ── 素材（页面初始化模型要 sprite 目录 + psd）── */
    return false
  }

  const handle = async (req, res, url) => {
    const path = url.pathname
    // 预检直接答 204（浏览器发 JSON POST 前会先来一发）
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' }); return res.end() }
    if (path.startsWith('/api/deskpet/pet/movie/') && !isTrustedLocalRequest(req)) {
      return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
    }
    /* 🔴🔴 2026-11-07：所有写路由统一过跨源闸（**唯一收口点**）。
     *   之前只有个别路由自己判，/pet/task、/pet/vision/config、/pet/cmd、/config
     *   都是裸的 ⇒ 实测任意带 Origin 的请求都能改你的桌宠、起任务、开截屏。
     *   ⇒ 现在在入口一刀切：非本机来源的写请求一律 403。 */
    if (req.method === 'POST' && path.startsWith('/api/deskpet/') && !isTrustedLocalRequest(req)) {
      return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
    }

    /* ⭐ 2026-11-08 P2：已拆出去的路由组先过一遍（见 lib/pet-routes.mjs）。
     *   命中就结束；没命中继续走下面的历史大块（还没搬的那些）。
     *   跨源闸在上面已经统一处理过，所以这里进来的请求都是合法的。 */
    if (await routeTable({ req, res, url, path, method: req.method })) return

    /* ── 活动理解 / 法官状态：已搬到 lib/pet-routes.mjs（createObserveRoutes）。 ── */

    if (path === '/api/deskpet/state' || path === '/api/deskpet/config' || path === '/api/deskpet/show' || path === '/api/deskpet/say' || path === '/api/deskpet/pet/cmd' || path === '/api/deskpet/pet/minnow' || path === '/api/deskpet/pet/pos'
      /* ⭐ 2026-11-09 P1：人格档案（记忆相关路由在 lib/pet-routes.mjs 的记忆组里） */
      /* ⭐ 2026-11-18：环境配置页的自动检查 / 一键安装 */
      || path === '/api/deskpet/pet/env/check'
      || path === '/api/deskpet/pet/env/install'
      || path === '/api/deskpet/pet/persona') { if (await handleCoreRoutes(req, res, path) !== false) return }
    if (path === '/api/deskpet/pet/live' || path === '/api/deskpet/pet/live/inject') { if (await handleLiveRoutes(req, res, path) !== false) return }
    if (req.method === 'GET' && path.startsWith('/api/deskpet/pet/asset/')) {
      return serveAsset(res, path.slice('/api/deskpet/pet/asset/'.length))
    }

    /* ── 桌宠形象 + 语音档案：列表 / 导入 / 使用 / 删除 / 绑定 / 取包内素材 ──
     *  写操作一律过 isTrustedLocalRequest（跟电影专区同一道闸）。
     *  skinPayload 一次给全：形象、人格、冲突、主形象、人格语音、语音档案，面板不用拼多次。 */
    /* ⭐⭐ 2026-11-10 自定义角色（多角色版）
     *   老接口 `/pet/persona/custom` 保留（读写 id='custom' 那一份，向后兼容）。
     *   新增：
     *     GET  /pet/persona/custom/list         → { ok, personas:[{id,...}], max }
     *     POST /pet/persona/custom/save         → { id?, ...fields }  id 空 = 新建
     *     POST /pet/persona/custom/delete       → { id }
     *     GET  /pet/persona/custom/export?id=   → 单个角色的 JSON（可下载/分享）
     *     POST /pet/persona/custom/import       → { persona:{...} } 导入一份
     *   ⚠️ 路由顺序：更具体的 '/list' '/save' 等必须**排在**老的精确匹配之前，
     *     否则 path === '/pet/persona/custom' 会先命中（这里用 endsWith 精确判断，
     *     所以顺序不影响；但新路由要放在老路由**前面**，避免将来改成 startsWith 时踩坑）。 */
    if (path === '/api/deskpet/pet/persona/custom/list') {
      try {
        const ids = listCustomPersonaIds()
        const personas = ids.map((id) => {
          const p = readCustomPersonaById(id)
          const doc = (() => { try { return loadPersona(id) || {} } catch { return {} } })()
          return {
            ...p,
            id,
            /* 名字以人设档案为准（新建时 name 就是档案名） */
            name: String(doc.name || p.name || id),
            desc: String(doc.desc || p.desc || ''),
          }
        })
        return sendJson(res, 200, { ok: true, personas, max: MAX_CUSTOM_PERSONAS })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/persona/custom/save') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const body = await readBody(req)
        const wantId = String((body && body.id) || '').trim()
        const existing = listCustomPersonaIds()
        /* id 空 = 新建；给了就用它（但必须合法） */
        let id
        if (!wantId) {
          if (existing.length >= MAX_CUSTOM_PERSONAS) {
            return sendJson(res, 200, {
              ok: false,
              error: `最多 ${MAX_CUSTOM_PERSONAS} 个自定义人格 —— 先删掉一个再新建。`,
            })
          }
          id = newCustomPersonaId(existing)
        } else if (isCustomPersonaId(wantId)) {
          id = wantId
          /* 新建（id 不存在）也要看上限 */
          if (!existing.includes(id) && existing.length >= MAX_CUSTOM_PERSONAS) {
            return sendJson(res, 200, {
              ok: false,
              error: `最多 ${MAX_CUSTOM_PERSONAS} 个自定义人格 —— 先删掉一个再新建。`,
            })
          }
        } else {
          return sendJson(res, 200, { ok: false, error: '角色 id 不合法（只能 custom 或 custom-xxx）' })
        }
        const persona = cleanCustomPersona(body || {})
        if (!writeCustomPersonaById(id, persona)) {
          return sendJson(res, 200, { ok: false, error: `角色没能存到磁盘（${lastWriteError || '未知原因'}）` })
        }
        writeWinState()
        return sendJson(res, 200, { ok: true, id, persona: { ...persona, id } })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/persona/custom/delete') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const body = await readBody(req)
        const id = String((body && body.id) || '').trim()
        if (!isCustomPersonaId(id)) return sendJson(res, 200, { ok: false, error: '角色 id 不合法' })
        const existed = listCustomPersonaIds().includes(id)
        if (!existed) return sendJson(res, 200, { ok: false, error: '没有这个角色（可能已经删了）' })
        deleteCustomPersonaById(id)
        /* 删掉的正是当前角色 ⇒ 退回 infp，不然她会变成一个不存在的人 */
        if (cfg.petPersona === id) {
          try { saveCfg({ petPersona: 'infp' }); log('删掉的是当前角色，已切回 infp') } catch { }
        }
        writeWinState()
        return sendJson(res, 200, { ok: true, id, personas: listCustomPersonaIds() })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'GET' && path === '/api/deskpet/pet/persona/custom/export') {
      try {
        const id = String((url.searchParams && url.searchParams.get('id')) || 'custom')
        if (!isCustomPersonaId(id)) return sendJson(res, 200, { ok: false, error: '角色 id 不合法' })
        const p = readCustomPersonaById(id)
        /* 导出**不带 id**：导入时自动分配，避免把别人的 custom 覆盖掉 */
        const { id: _drop, ...rest } = { ...p, id }
        return sendJson(res, 200, {
          ok: true,
          schema: 'deskpet-persona/v1',
          persona: rest,
        })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/persona/custom/import') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const body = await readBody(req)
        const raw = (body && body.persona && typeof body.persona === 'object') ? body.persona : body
        if (!raw || typeof raw !== 'object') return sendJson(res, 200, { ok: false, error: '没读到角色内容' })
        const existing = listCustomPersonaIds()
        if (existing.length >= MAX_CUSTOM_PERSONAS) {
          return sendJson(res, 200, {
            ok: false,
            error: `最多 ${MAX_CUSTOM_PERSONAS} 个自定义人格 —— 先删掉一个再导入。`,
          })
        }
        const id = newCustomPersonaId(existing)
        const persona = cleanCustomPersona(raw)
        if (!writeCustomPersonaById(id, persona)) {
          return sendJson(res, 200, { ok: false, error: `角色没能存到磁盘（${lastWriteError || '未知原因'}）` })
        }
        writeWinState()
        return sendJson(res, 200, { ok: true, id, persona: { ...persona, id } })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* 老接口：只读写 id='custom' 那一份（向后兼容，行为不变） */
    if (req.method === 'GET' && path === '/api/deskpet/pet/persona/custom') {
      try { return sendJson(res, 200, { ok: true, persona: readCustomPersona() }) }
      catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/persona/custom') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      try {
        const body = await readBody(req)
        const persona = cleanCustomPersona(body || {})
        if (!writeCustomPersonaById('custom', persona)) {
          return sendJson(res, 200, { ok: false, error: `自定义人格没能存到磁盘（${lastWriteError || '未知原因'}）` })
        }
        writeWinState()
        return sendJson(res, 200, { ok: true, persona })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }
    /* ── Windows 首发：面板里的「一键编译窗口宿主」 ──
     *   只因首次安装时 PetHost.exe 不存在。命令固定，不接受用户传参；
     *   Mac/Linux 明确拒绝，不假装能编译。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/host/build') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      await readBody(req)
      if (process.platform !== 'win32') {
        return sendJson(res, 200, { ok: false, error: '这个一键编译只在 Windows 上可用；其他系统请走对应平台的宿主' })
      }
      const script = join(pluginDir, 'tools', 'pet-host', 'build-host.ps1')
      if (!existsSync(script)) return sendJson(res, 200, { ok: false, error: '找不到 build-host.ps1' })
      try {
        const r = await new Promise((resolve) => {
          const child = spawn('powershell.exe', [
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
          ], { cwd: pluginDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
          let out = '', err = ''
          const cap = (s) => String(s || '').slice(-12000)
          const timer = setTimeout(() => {
            try { child.kill() } catch { }
            resolve({ code: -1, out, err, timeout: true })
          }, 180_000)
          child.stdout.on('data', (c) => { out = cap(out + String(c)) })
          child.stderr.on('data', (c) => { err = cap(err + String(c)) })
          child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e?.message || e) }) })
          child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }) })
        })
        if (r.timeout) throw new Error('编译超过 180 秒还没结束；请手动运行 build-host.ps1 看日志')
        if (r.code !== 0) throw new Error('编译失败：' + (r.err || r.out || '没有输出').slice(-800))
        return sendJson(res, 200, { ok: true, log: r.out })
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: String(e?.message || e) })
      }
    }

    if (path.startsWith('/api/deskpet/pet/skin/')) { if (await handleSkinRoutes(req, res, path) !== false) return }

    /* ⭐ 2026-12-15 创意工坊（放独立前缀，绝不跟 skin 路由混）。 */
    if (path.startsWith('/api/deskpet/pet/workshop/')) { if (await handleWorkshopRoutes(req, res, path) !== false) return }

    if (path.startsWith('/api/deskpet/pet/voice/profiles') || path === '/api/deskpet/pet/voice/preview/stop') { if (await handleVoiceProfileRoutes(req, res, path) !== false) return }

    /* ── 双桌宠名册：两只各自的形象 / 人格 / 语音，以及第二只的显隐偏好 ── */
    const castPayload = () => ({
      ...cast.state(),
      skins: skins.list(),
      voiceProfiles: voices.list(),
      personas: PERSONAS,
      partnerAlive: aliveOf('partner'),
      partnerVisible: cast.partnerVisible(crosstalkActive()),
    })
    if (req.method === 'GET' && path === '/api/deskpet/pet/cast/state') {
      return sendJson(res, 200, castPayload())
    }
    if (req.method === 'POST' && path === '/api/deskpet/pet/cast/config') {
      if (!isTrustedLocalRequest(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源调用' })
      const b = await readBody(req)
      try {
        cast.write(b || {})
        writeWinState()
        try { keeperTick() } catch { }
        return sendJson(res, 200, castPayload())
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
    }

    if (path === '/api/deskpet/pet/studio' || path.startsWith('/api/deskpet/pet/studio/')) { if (await handleStudioRoutes(req, res, path) !== false) return }

    /* ── 日记 / 心事：已搬到 lib/pet-routes.mjs（createDiaryRoutes）。
     *   原来这 60 行在 handle() 里，现在由 routeTable 统一分发；
     *   逻辑一字未改，thoughtState / lastThoughtAt 用 setter 注进去。 ── */
    /* ── ⭐ 2026-11-08 记忆库：已搬到 lib/pet-routes.mjs（createMemoryRoutes）。
     *   原来这 48 行在 handle() 里，现在由下面的 routeTable 统一分发。
     *   行为一字未改（同一批 sendJson / vault 调用），只是位置挪了。 ── */

    /* ── 她的对话 ──
     *  第 1 层 本地意图（lib/pet-brain.mjs matchLocalIntent）：
     *     时间 / 日期 / 卖萌 / 跳舞 / 挥手 / 困 / 喂饭 —— 0 延迟 0 token，命中就直接做。
     *  第 2 层 真模型（llm.stream）：**可选**。宠物不依赖 DSH 的 llm；
     *     拿不到 / 报错 / 吐空串 ⇒ 都如实标出来，绝不假装她答了。
     *  第 3 层 人格台词兜底：真的没听懂才走这里。
     *  ⚠️ 曾经的设计是"把话投进主人的 DSH 会话"（agent.followup），
     *     但那是抖音插件和主人的约定，宠物不该替他做决定 ——
     *     宠物只负责"她说这句话"，要不要进会话由联动方决定。 */
    if (path === '/api/deskpet/pet/call/dial') {
      if (req.method === 'POST') {
        const b = await readBody(req)
        /* ⭐ 面板/别的调用方可以显式指定对方称呼（豆包/豆姐/豆宝） */
        if (b && b.peer) { try { setCallPeer(String(b.peer)) } catch { } }
        const r = startDialDoubao({ restart: Boolean(b && b.restart) })
        return sendJson(res, 200, { ...r, peer: callAuto.peer, ...dialState })
      }
      return sendJson(res, 200, { ok: true, peer: callAuto.peer, ...dialState })
    }
    if (path === '/api/deskpet/pet/call/auto') {
      if (req.method === 'POST') {
        const b = await readBody(req)
        if (b && b.on === false) { callWatchStop(); return sendJson(res, 200, { ok: true, on: false }) }
        callWatchStart()
        return sendJson(res, 200, { ok: true, on: Boolean(callAuto.proc) })
      }
      return sendJson(res, 200, {
        ok: true, on: Boolean(callAuto.proc), state: callAuto.lastState, lastPet: callAuto.lastPet,
        opened: callAuto.opened, lastMsg: callAuto.lastMsg, history: callAuto.history.slice(-12),
      })
    }
    if (path === '/api/deskpet/pet/call/hangup') {
      /* ⭐⭐ 2026-11-21 主人：「我让她自己挂断，她挂断不了」。
       *   页面点 🎤 挂断 / 语音里说「挂了吧」都走这里 —— 停监听、停看门狗、
       *   清 callAuto、恢复录音设备。以前这条根本没有，页面挂断只清自己的
       *   UI，宿主那边的 nudge 定时器还在继续喊「豆包？还听着吗～」。 */
      if (req.method === 'POST') {
        try {
          try { dialWatch.proc?.kill?.() } catch { }
          dialWatch.proc = null
          dialState.running = false
          callAuto.lastState = 'NONE'
          callWatchStop()
          /* ⭐ 2026-11-29：真的把豆包那通电话挂掉（关掉通话窗口）。
             以前只清我们自己的状态，豆包那边会话还活着 ⇒ 下一次拨号必被关。 */
          try { closeCallWindow('hangup') } catch { }
          callDebug('HANGUP (page/voice intent)')
          log('[call] 挂断：监听/看门狗/通话状态已清，豆包通话窗口已关')
          return sendJson(res, 200, { ok: true, on: false })
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e?.message || e) })
        }
      }
      return sendJson(res, 200, { ok: true, on: callActive(), state: callAuto.lastState })
    }
    if (path === '/api/deskpet/pet/call/whisper') {
      if (req.method === 'POST') {
        try {
          if (!callActive()) return sendJson(res, 200, { ok: false, error: '不在豆包通话中' })
          const b = await readBody(req)
          const text = String(b && b.text || '').trim().slice(0, 300)
          if (!text) return sendJson(res, 200, { ok: false, error: '空的' })
          const say = await computeWhisperReply(text)
          return sendJson(res, 200, { ok: true, say })
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e?.message || e) })
        }
      }
      return sendJson(res, 200, { ok: true, on: callActive() })
    }
    if (path === '/api/deskpet/pet/chat') return await handleChatRoute(req, res, path)
    if (req.method === 'GET' && path === '/api/deskpet/pet/reply') {
      const u = new URL(req.url, 'http://x')
      const since = Math.max(0, Number(u.searchParams.get('since') || 0) || 0)
      return sendJson(res, 200, { ok: true, replies: [], nextSeq: since })
    }

    if (path.startsWith('/api/deskpet/pet/task') || path.startsWith('/api/deskpet/pet/whale') || path.startsWith('/api/deskpet/pet/piano')) { if (await handleTaskWhaleRoutes(req, res, path) !== false) return }

    if (path === '/api/deskpet/pet/diag' || path.startsWith('/api/deskpet/pet/vision/') || path.startsWith('/api/deskpet/pet/read/') || path.startsWith('/api/deskpet/pet/perceive/') || path.startsWith('/api/deskpet/pet/hud/') || path.startsWith('/api/deskpet/pet/companion/') || path.startsWith('/api/deskpet/pet/board/')) { if (await handleVisionRoutes(req, res, path) !== false) return }

    if (path.startsWith('/api/deskpet/pet/game/')) { if (await handleGameRoutes(req, res, path) !== false) return }

    if (path.startsWith('/api/deskpet/pet/movie/')) { if (await handleMovieRoutes(req, res, path) !== false) return }

    if (path.startsWith('/api/deskpet/pet/speech/')) { if (await handleSpeechRoutes(req, res, path) !== false) return }
    if (path.startsWith('/api/deskpet/pet/crosstalk/')) { if (await handleCrosstalkRoutes(req, res, path) !== false) return }

    if (path.startsWith('/api/deskpet/pet/hands/')) { if (await handleHandsRoutes(req, res, path) !== false) return }

    /* ── V1.1 语音指令（本地语音识别：SenseVoice 优先 / faster-whisper 回退，录音文件不外发不保存）──
     *  POST /pet/voice  {b64, mime} → 转写 → 返回识别文本；页面拿文本走 /pet/chat
     *  （任务路由/意图/模型聊天全部复用现有管线，语音只是"另一个键盘"）。
     *  POST /pet/voice/warm  → 提前加载常驻 worker（页面上点开麦时顺手调一次）。 */
    if (req.method === 'POST' && path === '/api/deskpet/pet/voice/warm') {
      try {
        const ok = voiceWorkerWarm()
        return sendJson(res, 200, { ok, ready: Boolean(voiceWorker.proc) })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }

    if (req.method === 'POST' && path === '/api/deskpet/pet/voice') {
      try {
        /* 🔴 2026-11-20 修 P0：这里原来用 readPostBody 的默认 8KB 上限。
         *   正常说一句话 1~3 秒，base64 后 20~80KB；HTTP 分包一旦超过 8KB，
         *   readPostBody 会在半截 JSON 处 break，JSON.parse 失败返回 {}
         *   ⇒ 路由只看到空 body，回「没有音频数据」。
         *   实测：0.8 秒能过，4.2 秒必现；用户说一句完整话就永远听不见。
         *   语音和游戏预设一样按 10MB 上限收，别让传输层把话截断。 */
        const body = await readPostBody(req, 10 * 1024 * 1024)
        const b64 = String(body.b64 || '')
        if (!b64) return sendJson(res, 200, { ok: false, error: '没有音频数据' })
        const mime = String(body.mime || 'audio/webm')
        const ext = /wav/i.test(mime) ? 'wav' : /mp4|m4a/i.test(mime) ? 'm4a' : /mpeg|mp3/i.test(mime) ? 'mp3' : 'webm'
        const voiceDir = join(stateDir, 'voice')
        mkdirSync(voiceDir, { recursive: true })
        const audioPath = join(voiceDir, `rec-${Date.now()}.${ext}`)
        writeFileSync(audioPath, Buffer.from(b64, 'base64'))
        const modelInfo = voiceModelInfo()
        const py = modelInfo.py
        if (!py) {
          try { unlinkSync(audioPath) } catch { }
          return sendJson(res, 200, { ok: false, error: '语音识别未安装（找不到 voice-venv 的 python）。请先安装：见 tools/voice-transcribe.py 的说明' })
        }
        /* 先走常驻 worker（模型已热）；worker 起不来/超时才回退到单次 spawn。 */
        let result = null
        try {
          result = await voiceWorkerTranscribe(audioPath)
        } catch (e) {
          log('[voice] worker 不可用，回退单次转写：' + String(e?.message || e).slice(0, 120))
          result = await runVoiceOneShot(py, audioPath, modelInfo.model, modelInfo.hotword)
        }
        try { unlinkSync(audioPath) } catch { /* 临时录音用完即删 */ }
        if (!result.ok) {
          log('[voice] 转写失败：' + String(result.error || '').slice(0, 150))
          return sendJson(res, 200, { ok: false, error: '识别失败：' + String(result.error || '未知').slice(0, 120) })
        }
        const rawText = String(result.text || '').trim()
        const text = fixAsrDomain(rawText)
        if (text !== rawText) log('[voice] 领域纠错：' + rawText.slice(0, 30) + ' → ' + text.slice(0, 30))
        companion.noteVoiceText(text)
        log('[voice] 识别：' + text.slice(0, 40))
        return sendJson(res, 200, { ok: true, text, lang: result.lang || 'zh', engine: result.engine || modelInfo.engine || 'whisper' })
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e?.message || e) }) }
    }

    if (path === '/api/deskpet/pet/voice/store' || path === '/api/deskpet/pet/voice/models') { if (await handleVoiceStoreRoutes(req, res, path) !== false) return }

    if (path === '/api/deskpet/pet/tts') { if (await handleTtsRoutes(req, res, path) !== false) return }

    return sendJson(res, 404, { ok: false, error: `unknown ${req.method} ${path}` })
  }
  const keepTickSafe = () => { try { keeperTick() } catch (e) { log(`keeperTick 手动触发失败：${e?.message ?? e}`) } }

  /* ⭐ 2026-11-14 对外只读记忆源：别的插件里的小鱼（比如抖音插件）用
     ctx.get('deskpetMemoryBrief') 就能拿到同一份记忆。形状：
       { name:'deskpet', recall(query, opt) -> {ok,text,items} }
     🔴 只读、不回写；对方拿不到就自己降级，绝不影响桌宠。 */
  try {
    if (typeof ctx.provide === 'function') {
      ctx.provide('deskpetMemoryBrief', {
        name: 'deskpet',
        recall: (query, opt) => memoryBrief(query, opt),
      })
      log('已注册记忆源 deskpetMemoryBrief（只读，供其他 小鱼 使用）')
    }
  } catch (e) { log(`注册记忆源失败（不影响桌宠）：${e?.message ?? e}`) }

  try {
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: '/api/deskpet',
      /* 浏览器请求走宿主 required 准入；PetHost 无 Origin 的本地代理走
       * anonymous + pet-http-trust 的 loopback/同源结构闸。 */
      auth: requestAuthPolicy,
      handler: async (req, res) => {
        try {
          /* 先过 DSH 宿主准入：长前缀路由可能绕过内核的 /api 检查。
           * connection 在 mount 后异步发布，所以按请求现取；旧宿主没有
           * connection 时由 pet-http-trust 的 loopback 结构闸兜底。 */
          const connection = (() => { try { return ctx.get?.('connection') } catch { return undefined } })()
          const rejection = requestRejectionStatus(req, connection)
          if (rejection) {
            sendJson(res, rejection, { ok: false, error: 'unauthorized' })
            return
          }
          await handle(req, res, new URL(req.url, 'http://127.0.0.1'))
        } catch (e) {
          log(`路由出错（已兜住）：${e?.message ?? e}`)
          try { sendJson(res, 200, { ok: false, error: e?.message ?? String(e) }) } catch { /* 头都发出去了 */ }
        }
      },
    }), 'deskpet: /api/deskpet 路由')
  } catch (e) { log(`HTTP 路由没挂上：${e?.message ?? e}`) }

  /* 上次插件崩了/热重载时可能把默认录音留在 CABLE 上；启动时一律还原。
     2026-11-20：启动不再自动盯豆包通话，所以状态文件里残留的 call.on=true
     也是上一任的幽灵，必须清掉，否则页面会一直以为在通话里。 */
  try {
    const jPrev = readJson(winStateFile, null)
    const wasInCall = Boolean(jPrev && jPrev.call && jPrev.call.on)
    if (wasInCall) { try { setCallState(false) } catch { } }
    const ar = runCallAudio('restore', 'startup-stale')
    if (ar && ar.ok && ar.restored) log('[call] 已还原上次残留的录音设备')
  } catch { }

  /* 🔴 2026-11-20：这里原来无条件 callWatchStart()。后果是插件只要开着，
     主人自己打开豆包打电话也会被小鱼偷听+接话（实报「打豆包电话会被小鱼自动接管」）。
     监听改为**只在 startDialDoubao（主人让小鱼拨号）或 /pet/call/auto 显式打开**时启动。 */

  /* 语音 worker 预热：不阻塞挂载，等宿主/页面先起来再加载模型。
     主人第一次点 🎤 时模型已经热好，体感才像“通话”而不是“等转写”。 */
  voiceWorker.warmTimer = setTimeout(() => {
    voiceWorker.warmTimer = null
    try { if (voiceWorkerWarm()) log('[voice] worker 预热中') } catch { }
  }, 3500)
  voiceWorker.warmTimer.unref?.()

  log(`已挂载（家=${stateDir}，人格=${cfg.petPersona}，弹幕=${cfg.petDanmakuMode}，`
    + `素材=${assetOk() ? '在' : '缺'}，宿主=${hostOk() ? '在' : '缺（还没编译）'}，联动=${cfg.petLink}）`)
}



// hmr touch 211907
