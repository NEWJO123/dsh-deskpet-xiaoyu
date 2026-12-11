/* dsh-deskpet-xiaoyu 网页桌宠逻辑 —— Anime2.5DRig 引擎版
 * ============================================================================
 * 渲染 = Anime2.5DRig（MIT）：主人 PSD 直载 → 自动 rig → WebGL 网格变形
 *   （眨眼交叉淡化 / 虹膜掩码裁剪 / 发束物理 / 呼吸 / 伪3D 视差——引擎全带）
 * 交互 = 鱼写的那层（右键菜单/聊天小脑/弹幕/喂饭/意图通道），全部复用
 * 通信 = Electron preload 桥（stateRead/cmdWrite/sfx）+ 宿主状态文件协议
 * ============================================================================
 */
'use strict'

const $ = (id) => document.getElementById(id)
const petEl = $('pet')
const bubbleEl = $('pet-bubble')
const bodyEl = $('pet-body')
const talkbar = $('talkbar')
const chatInput = $('chat-input')

/* ── 人格档案（与 prompts/deskpet-personas 同源） ── */
const PERSONAS = {
  infp: {
    name: 'INFP · 治愈小鱼',
    idle: ['主人在忙吗…我就在这里陪着～', '今天的云好像棉花糖呀', '发呆也很重要哦～', '要不要休息一下？'],
    watch: ['我看着消息呢，主人放心～', '有消息我会说的～'],
    run: ['我在挑好玩的哦～马上就好', '为了主人加油呀～'],
    sleep: ['Zzz…梦到主人了', '晚安的世界…Zzz'],
    error: ['呜…有点不舒服…等下一拍再试', '别担心，我缓一缓…'],
    feed: ['哇是大白饭！谢谢主人～', '唔姆唔姆…好幸福', '吃饱了就有力气陪主人啦！'],
    feed_full: ['我、我吃不下了啦…', '再吃就要翻白肚了…'],
    quip: ['主人的鼠标跑得好快，像小鱼群～', '窗外的光好好看…', '主人喝水了吗？要照顾好自己呀'],
    click: ['诶嘿嘿～', '在哦在哦～', '主人的手指好温柔'],
    danmaku: ['主人加油呀～', '记得喝水哦', '休息一下眼睛吧～', '我在看着你哦（温柔的）', '不要熬夜呀主人', '慢慢来，不着急～'],
    repair: ['体检开始咯～哪里不舒服我都帮你看～', '全部正常！主人的环境很健康呀～', '找到 N 个要修的地方啦，我一条条说哦～', '按我说的点就好啦，一步一步来～', '修好啦！我这条小鱼也是能干活的嘛～'],
    bob: [4, 2.8], walkRest: [18, 40], quipEvery: [90, 240],
  },
  entp: {
    name: 'ENTP · 毒舌本鱼',
    idle: ['本鱼在思考，勿扰', '就这破桌面，也就本鱼肯待', '摸鱼？那叫战略性待机', '有事启奏，无事退朝'],
    watch: ['盯着呢，别想蒙本鱼', '消息一来本鱼就到，比你上班积极'],
    run: ['垃圾真多，慢慢挑', '本鱼出手，一个能打的都没有'],
    sleep: ['Zzz…（别吵，本鱼的美容觉）', '哼，睡了，有事明早'],
    error: ['啧，翻车了。本鱼看看是哪个环节拉胯', '不是本鱼的锅，是网络的锅（大概）'],
    feed: ['算你识相，大白饭伺候', '唔姆…勉强及格，下次米再精一点', '吃你的饭，看本鱼干活，美死你'],
    feed_full: ['本鱼是肥，不是饭桶！', '行了行了，撑得游不动了'],
    quip: ['我看你这鼠标轨迹，画画没天赋', '这屏幕亮度，眼睛不要啦？', '本鱼观察你半天了，就这效率？', '又切窗口，又摸鱼，本鱼都替你害臊', '那咋了'],
    click: ['戳什么戳，鱼是能随便戳的吗', '哼，看在本鱼心情好的份上', '再戳收戳费了啊（一条大白饭）'],
    danmaku: ['就这？就这？', '本鱼看不下去了', '主人又在假装工作', '这操作，本鱼直呼内行（反话）', '大白饭！本鱼要大白饭！', '大白饭呢？工钱呢？', '6，实在是太6了', '那咋了', '已老实，求放过（不许放）', '搁这儿画圈圈呢？', '本鱼要是你，早把这事干完了', '退堂鼓打得比谁都响', '问就是主人的问题'],
    repair: ['行吧，本鱼勉为其难当回维修工。哪里坏了赶紧报', '居然全绿？行，你小子环境养得不错', '逮到了，N 个问题。平时怎么用电脑的', '照着修，别磨叽。修不好再来求本鱼', '修完了，谢恩吧'],
    bob: [4, 1.6], walkRest: [10, 22], quipEvery: [45, 120],
  },
  esfp: {
    name: 'ESFP · 元气小鱼',
    idle: ['闲着也是闲着！跳舞！', '今天也是超棒的一天！', '主人！看我！', '嗯哼哼～♪'],
    watch: ['手机在我手上！消息跑不掉！', '瞪瞪瞪——盯着呢！'],
    run: ['刷抖音喽！冲鸭！！', '这条好玩！这条也好玩！'],
    sleep: ['Zzz…（明天继续high）', '呼…充电中…Zzz'],
    error: ['哎呀翻车了！没关系再来！', '摔了一跤，爬起来就好啦！'],
    feed: ['干饭！干饭！！', '大白饭万岁！！', '好吃到转圈圈！'],
    feed_full: ['肚子要爆炸啦！', '嗝——吃不下了！'],
    quip: ['主人加油！！你最棒！', '哇你打字好快！', '陪我玩嘛陪我玩嘛！', '这个时间了还不休息呀？'],
    click: ['戳我干嘛！再来！再戳！', '嘿嘿！好玩！', '转圈圈～♪'],
    danmaku: ['冲鸭！！', '干饭！干饭！', '这也太好玩了吧', '主人最棒！！', '哈哈哈', '666', '看看我！', '元气满满！', '今天也要开心呀！', '奥利给！'],
    repair: ['维修工上线！帽子戴好——开工！', '全绿！完美！撒花！！', '抓到 N 个小问题！一个个消灭！', '点这里！然后这里！马上就好！', '修完啦！！快夸我快夸我！'],
    bob: [5, 1.8], walkRest: [8, 18], quipEvery: [40, 90],
  },
  istj: {
    name: 'ISTJ · 维修工小鱼',
    idle: ['待命中。', '例行巡逻，无异常。', '设备状态良好。'],
    watch: ['监视中。有情况会报告。'],
    run: ['任务执行中。', '进度：正常。完成后会通知。'],
    sleep: ['低功耗模式。', '已休眠。到点自动唤醒。'],
    error: ['检测到异常。正在定位。', '故障已记录。等待修复。'],
    feed: ['补给确认。谢谢。', '能量补充完毕。效率+10%。'],
    feed_full: ['摄入超限。建议停止投喂。'],
    quip: ['坐姿提醒：背部挺直。', '已连续工作 X 分钟，建议休息。', '鼠标移动距离今日已超标。'],
    click: ['在。', '请讲。', '收到。'],
    danmaku: ['工位整洁度待改进', '该喝水了', '久坐警告', '已记录：又在摸鱼', '效率偏低，注意', '定时休息，执行'],
    repair: ['维修工就位。开始环境体检，请稍候。', '体检完成：全部通过。保持。', '体检完成：发现 N 个问题。按严重程度排序。', '按顺序处理。每完成一项，我会复核。', '全部修复完成。有需要再叫我。'],
    bob: [3, 2.2], walkRest: [25, 60], quipEvery: [180, 420],
  },
  estj: {
    name: 'ESTJ · 法官小鱼',
    idle: ['休庭中。', '本庭待命。', '记录：一切正常。'],
    watch: ['本庭在听。', '有情况就记录。'],
    run: ['审理中。', '进度：记录在案。'],
    sleep: ['闭庭。', '本庭休庭。'],
    error: ['异常。本庭要求复核。', '故障已记录，等待修复。'],
    feed: ['补给已收。', '本庭批准这一碗大白饭。'],
    feed_full: ['摄入超限。本庭建议停止投喂。'],
    quip: ['证据不足，不构成打扰。', '久坐。本庭建议起身。', '本庭记录：主人在努力工作。'],
    click: ['肃静。', '本庭在。', '请陈述。'],
    danmaku: ['本庭记录在案', '证据不足，退庭', '该喝水了，本庭批准', '久坐警告，立即执行', '本庭建议：休息五分钟'],
    repair: ['法官小鱼就位。开始环境体检，请配合。', '体检完成：全部通过。本庭记录在案。', '体检完成：发现 N 个问题。按严重程度排序。', '按顺序处理。每完成一项，本庭复核。', '全部修复完成。本次维护已归档。'],
    bob: [3, 2.2], walkRest: [25, 60], quipEvery: [180, 420],
  },
  custom: {
    name: '自定义小鱼',
    idle: ['我在这儿呢。', '陪你待着。'],
    watch: ['我看着呢。', '有事叫我。'],
    run: ['在做了。', '马上好。'],
    sleep: ['晚安。', '先睡了。'],
    error: ['有点问题，我试试。', '等一下，我再试一次。'],
    feed: ['谢谢，很好吃。', '收到。'],
    feed_full: ['吃不下了。'],
    quip: ['喝口水吧。', '起来活动一下。'],
    click: ['在。', '怎么啦？', '嗯？'],
    danmaku: ['陪你待着', '记得喝水', '休息一下'],
    repair: ['开始体检。', '全部正常。', '发现 N 个问题。', '按顺序处理。', '修好了。'],
    bob: [4, 2.8], walkRest: [18, 40], quipEvery: [90, 240],
  },
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 人设的**唯一来源**是 personas/*.json（插件后端持有）。
   ──────────────────────────────────────────────────────────────────────
   上面那个 PERSONAS 是**离线兜底**：页面必须能在"接口不通 / 浏览器预览 /
   宿主还没同步状态"的情况下照样说话（她是桌面宠物，不该因为一次 fetch 失败就哑）。

   🔴🔴 2026-10-26 踩过的坑，别退回去：
      原来页面这份是**唯一**的一份，后端 `personas/*.json` 里连 chat_fallback
      都没有。结果后端取不到兜底台词，只能落一句写死的话 ——
      那天日记里同一句「嗯嗯，鱼在听呢」记了 **11 遍**。
      同一份人设住在两个地方，改一边另一边不动（人设分家的同类事故）。

   现在的规矩：
     · **后端给了就用后端的**（personas/*.json 是权威）
     · 后端没给（还没拉到 / 接口挂了）⇒ 才用上面这份离线兜底
     · 两边都不许新增"只在这里有"的字段 —— 加台词只加到 personas/*.json
     ⚠️ tools/pet-brain-test.mjs 第 ⑥ 段守着"页面不许再自己藏 chat_fallback"。
   ══════════════════════════════════════════════════════════════════════ */
/** 后端推来的人格档案（personas/*.json 原样），没拉到就是 null */
window.__petPersonaDoc = null

/* ── 页面全局状态 ──
 * 🔴🔴 2026-10-26 事故：我插入上面那段人设代码时，把**整个 `const state = {…}` 覆盖掉了**。
 *    后果不是"少个字段"，而是：
 *      · pet.js 一执行就 ReferenceError（后面每一处 `state.persona` 全炸）
 *      · 整个脚本死掉 ⇒ initModel 根本没被调用 ⇒ 画布停在默认 300x150
 *      · 人物不渲染 ⇒ **主人看到的是"宠物不见了"**
 *    ⚠️ 而 `node --check` 是**查不出来的** —— 语法完全合法，
 *       引用一个不存在的变量要到运行时才炸。
 *    ⇒ 教训两条：
 *       ① 改这种大文件、尤其"整段替换"时，先确认被替换的内容里有没有**声明**；
 *       ② 必须让她能自证"我还活着"（见文件末尾的 window.__petBooted），
 *          否则"脚本挂了"和"她在别处待着"从外面看是一样的。
 */
const state = {
  cfg: null, persona: 'infp', repair: false, fedAt: 0, fedCount: 0,
  chatOpen: false, dragging: false, loaded: false,
  lastAutoAt: 0, hidden: false, gameActive: false,
}
/* ⭐ 2026-11-20 多自定义角色：页面认 custom / custom-xxx。
 *   以前只在部分入口用正则，首帧 `j.persona in PERSONAS` 会把 custom-2 打回 infp，
 *   开头两秒她会"先变回 INFP 再切回来"。统一走这个判断。 */
const CUSTOM_PERSONA_RE = /^custom(?:-[a-z0-9][a-z0-9_-]{0,31})?$/
function isCustomPersonaId(id) { return CUSTOM_PERSONA_RE.test(String(id || '')) }
/* ⭐ 2026-11-09 P1：第一次见面时自动把聊天框弹出来（只弹一次）——
 *   她已经问"我该怎么叫你呀"，主人不该还要自己找输入框在哪。 */
let onboardingChatShown = false

/** 当前是不是直播字幕模式（用 state.cfg 判，避免初始化时 subtitleMode 还没赋值）。 */
function isLiveSubtitle() {
  return Boolean(state.cfg && state.cfg.subtitleMode === 'live')
}

/** 当前人格的有效档案：**后端优先，离线兜底**。 */
function personaDoc() {
  const live = window.__petPersonaDoc
  if (live && live.id === state.persona && live.lines) return live
  return null
}
/** 取一组台词：先问后端那份，没有再用离线兜底那份 */
function personaLines(key) {
  const doc = personaDoc()
  const fromServer = doc?.lines?.[key]
  if (Array.isArray(fromServer) && fromServer.length) return fromServer
  const fromPage = (PERSONAS[state.persona] || (isCustomPersonaId(state.persona) ? PERSONAS.custom : PERSONAS.infp))?.[key]
  return Array.isArray(fromPage) ? fromPage : []
}

/* ── 小动作系统（引擎参数编排——主人问「动作都弄好了吗」的正解）──
 * PSD 没有 motion 文件，Anime2.5DRig 是参数引擎 ⇒ 动作 = 参数时间线。
 * 每个动作 = 一串 [延迟ms, 参数补丁]，用 override 层打进 tickTargets。
 * override 期间 idle/眨眼继续，但被 override 的参数以 override 为准。 */
/* ── 全身动作（带身体位移的那一类）──
 *  表情（只动脸）和动作（整个人动）是两回事：这里放"动作"。
 *  表情见下面的 EXPRESSIONS。 */
const ACTIONS = {
  happy: [   // 开心：眼睛弯弯+嘴笑+小跳两下
    { t: 0, p: { mouthForm: 1, eyeOpenL: 0.35, eyeOpenR: 0.35, mouthOpen: 0.4 } },
    { t: 300, p: { body: 0.5 } },
    { t: 600, p: { body: -0.5, eyeOpenL: 0.15, eyeOpenR: 0.15 } },
    { t: 900, p: { body: 0.5 } },
    { t: 1200, p: {} },
  ],
  surprise: [ // 吃惊：睁大眼+张嘴+后仰
    { t: 0, p: { eyeOpenL: 1.3, eyeOpenR: 1.3, mouthOpen: 0.8, angleY: -0.5, brow: 1 } },
    { t: 1000, p: {} },
  ],
  sulk: [    // 委屈：眉下压+ジト目+身体缩
    { t: 0, p: { brow: -1, eyeOpenL: 0.55, eyeOpenR: 0.55, mouthForm: -0.6, body: -0.4 } },
    { t: 1800, p: {} },
  ],
  wave: [    // 挥手：手臂上下摆（armY）+ 笑
    { t: 0, p: { armY: 1, mouthForm: 0.8 } },
    { t: 350, p: { armY: 0.3 } },
    { t: 700, p: { armY: 1 } },
    { t: 1050, p: { armY: 0.3 } },
    { t: 1400, p: { armY: 0, mouthForm: 0 } },
  ],
  sleepy: [  // 困：眼皮半合+点头
    { t: 0, p: { eyeOpenL: 0.25, eyeOpenR: 0.25, angleZ: 0.5 } },
    { t: 800, p: { angleZ: -0.3 } },
    { t: 1600, p: { angleZ: 0.5 } },
    { t: 2400, p: {} },
  ],
  spin: [    // 转圈：身体绕一圈（engine angleX/Y 联动）
    { t: 0, p: { angleX: -0.8, angleZ: 0.6 } },
    { t: 250, p: { angleX: 0.8, angleZ: -0.6 } },
    { t: 500, p: { angleX: -0.8, angleZ: 0.6 } },
    { t: 750, p: {} },
  ],
}

/* ══════════════════════════════════════════════════════════════════
   ⭐⭐ 表情系统（2026-10-26 新做）
   ──────────────────────────────────────────────────────────────────
   主人原话：「动作表情太少了，你该完整的看这个地方是怎么做的
              https://852wa.github.io/Anime2.5DRig/，预设写表情功能啊，
              不是有地目目吗（挤眉弄眼），这个表情是不是该绑定在毒舌模式，
              每个模式都应该有，专属表情」

   ## 官方是怎么做的（app-reference.js 348-356 行，照抄参数）
     7 个预设：neutral / smile / usume / surprise / jito / winkL / winkR
     每个 = 一组引擎参数 {eyeOpenL,eyeOpenR,brow,mouthOpen,mouthForm,irisScale}
     机制：同按钮再按一次 = **取消**（togglePreset）⇒ 表情是可开可关的
   ## 我们补了什么
     ① 官方 7 个预设全上
     ② **每个人格一张自己的表情表**（毒舌鱼的嗤笑 ≠ 治愈鱼的弯弯眼）
     ③ 表情可由后端 personas/*.json 覆盖（加表情只改 json，不改页面）
     ④ 表情动作（挥手/欢呼）会带动身体参数，不只是脸
   ══════════════════════════════════════════════════════════════════ */

/* 官方 7 个预设（参数与官方完全一致，别乱改数值） */
const OFFICIAL_PRESETS = {
  neutral: { eyeOpenL: 1, eyeOpenR: 1, brow: 0, mouthOpen: 0, mouthForm: 0, irisScale: 1 },
  smile: { eyeOpenL: 0, eyeOpenR: 0, brow: 0.45, mouthOpen: 0, mouthForm: 0.9, irisScale: 1 },
  usume: { eyeOpenL: 0.5, eyeOpenR: 0.5, brow: 0.35, mouthOpen: 1, mouthForm: 0.8, irisScale: 1 },
  surprise: { eyeOpenL: 1, eyeOpenR: 1, brow: 1, mouthOpen: 0.75, mouthForm: -0.1, irisScale: 0.7 },
  jito: { eyeOpenL: 0.4, eyeOpenR: 0.4, brow: -0.6, mouthOpen: 0, mouthForm: -0.4, irisScale: 1 },
  winkL: { eyeOpenL: 0, eyeOpenR: 1, brow: 0.2, mouthOpen: 0.4, mouthForm: 0.7, irisScale: 1 },
  winkR: { eyeOpenL: 1, eyeOpenR: 0, brow: 0.2, mouthOpen: 0.4, mouthForm: 0.7, irisScale: 1 },
}
/* ⭐⭐ 2026-11-21 表情 P1：页面不再手抄每个人格的表情表。
 *   唯一权威来源 = personas/*.json（后端把整份 personaDoc 推过来，含 expressions）。
 *   这里只留官方两套最小兜底：接口还没通的那 1~2 秒不至于没有脸可用。
 *   ⚠️ 以前这里有 4 份手抄表，和 JSON 漂移出「同一个表情两套数值」「ESTJ 根本不存在」。
 *      要改表情只改 personas/*.json，别在页面加。 */
function personaExpressions() {
  const doc = personaDoc()
  const fromServer = doc?.expressions
  if (Array.isArray(fromServer) && fromServer.length) {
    const ok = fromServer.filter((e) => e && e.name && e.params && typeof e.params === 'object')
    if (ok.length) return ok
  }
  return [
    { name: 'neutral', label: '平静', params: OFFICIAL_PRESETS.neutral, hold: 3000 },
    { name: 'smile', label: '微笑', params: OFFICIAL_PRESETS.smile, hold: 3000 },
  ]
}
/** 当前人格的表情清单（给右键菜单/面板用） */
window.__petExpressions = () => personaExpressions().map((e) => ({ name: e.name, label: e.label || e.name }))

let actionOverride = null   // {until, patches:[{t,p}], idx, startAt}
let exprActive = null       // 当前按住的表情名（再点一次 = 取消，官方机制）
let exprUntil = 0
/* ⭐ 2026-11-21 表情 P4：表情不能是 2.2 秒静止贴图。
 *   exprStartedAt / exprHoldMs 给渲染层算「进入淡入 → 保持微动 → 退出淡出」。
 *   微动只加 1~3% 的呼吸/眼神漂移，不改变表情语义，也不会把人晃晕。 */
let exprStartedAt = 0
let exprHoldMs = 0

/** 直播段专用台词（personas/*.json 的 live.<key>）
 *  ⭐ 2026-10-28：直播模式不能用普通那套（里面有「主人」这种私下称呼，
 *     会被直播的闸拦掉 ⇒ 表现成"表情/动作做了，但没声"）。
 *     ⚠️ 读不到就返回空数组，调用方自己回退（并过滤掉含「主人」的句子）。 */
function liveLines(key) {
  const doc = personaDoc()
  const a = doc?.live && doc.live[key]
  if (!Array.isArray(a)) return []
  return a.filter((x) => typeof x === 'string' && x)
}

/** 做全身动作（旧的那套） */
function perform(name) {
  const a = ACTIONS[name]
  if (!a || state.actionUntil > Date.now()) return
  state.actionUntil = Date.now() + a[a.length - 1].t + 100
  actionOverride = { patches: a, idx: 0, startAt: Date.now(), name }
  const say = { happy: '开心', surprise: '诶？！', sulk: '哼…', wave: '挥挥～', sleepy: '困了啦…', spin: '转圈圈～' }[name]
  /* 🔴 2026-10-28：直播模式不能用普通「点她」台词 —— 里面「主人的手指好温柔」
     这种会被直播的闸拦掉，主人看到的就是"点了有音效、有表情，就是不说话"。
     ⇒ 直播优先用 live.click；没有就退回普通池但**滤掉含「主人」的句子**。 */
  const pool = isLiveSubtitle()
    ? (liveLines('click').length ? liveLines('click') : P('click').filter((t) => !/主人/.test(t)))
    : P('click')
  const line = pool.length && Math.random() < 0.5 ? pick(pool) : (say || '')
  bubble(line, 2500, PRIO.quip)
}
state.actionUntil = 0

/**
 * ⭐ 2026-11-10：情绪用的是「通用表情名」（happy/warm/sad/relieved…），
 * 但每个人格实际拥有的表情名不一样（smile/grin/usume/jito/worried…）。
 * 这里做**别名 → 该人格身上真实存在的表情**，找不到就按顺序退。
 * 以前没有这层 ⇒ mood.style.expression 里写 'happy' 时 doExpression 直接返回 false，
 * 「情绪写在脸上」有半个是假的。
 *
 * 🔴🔴 2026-11-20 主人：「你看下现在的表情对吗」——
 *   这张表原来**跨语义**退让，真机抓到的后果：
 *     ENTP 没有 shy ⇒ `shy: ['shy','usume','wink']` 退到 wink，
 *     而 wink 在 ENTP 那套里叫「挑衅眨眼」（左眼睁大、右眼闭上）。
 *     于是「害羞」被演成了「在你面前眨眼挑衅」，而且它是全人格最高频的表情。
 *   ⇒ 规矩改成：**别名只许在同一个情绪方向里退**
 *     · 正面情绪（happy/warm/relieved/excited）只退到正面表情
 *     · 负面情绪（sad/worried/sulk/scared/nervous）只退到负面表情
 *     · 害羞只退到"含羞/撒娇"那一类，**绝不**退到 wink/smirk 这种挑衅
 *     · 退不到就返回空串 —— 交给底色层（PAD 连续参数）表达，
 *       而不是借一张语义相反的脸。
 *   ⚠️ 这是"宁可不做表情，也不做错表情"：脸不对比没表情更伤人。
 */
const EXPRESSION_ALIAS = {
  /* 正面：上扬、亮、软 */
  happy: ['smile', 'usume', 'grin', 'laugh', 'cheer', 'nod'],
  warm: ['usume', 'smile', 'approve', 'nod', 'relieved'],
  relieved: ['usume', 'smile', 'nod', 'approve'],
  excited: ['grin', 'cheer', 'laugh', 'smile', 'usume'],
  /* 负面：下压、暗、绷 */
  sad: ['pout', 'jito', 'tired', 'report', 'worried'],
  worried: ['worried', 'alert', 'surprise', 'jito'],
  sulk: ['sulk', 'pout', 'jito'],
  scared: ['surprise', 'wow', 'alert', 'worried'],
  nervous: ['worried', 'alert', 'jito'],
  /* 害羞：只退到含羞/撒娇那一类。
   * ⚠️ 以前这里有 'wink' —— wink 在 ENTP/ESFP 那套里是「挑衅眨眼」，
   *    语义正好相反。现在只剩 usume（笑眼撒娇），退不到就不做。 */
  shy: ['shy', 'usume'],
  calm: ['neutral', 'nod', 'report'],
  neutral: ['neutral'],
}
function resolveExpressionName(name, list) {
  if (!name) return ''
  if (list.some((x) => x && x.name === name)) return name
  if (OFFICIAL_PRESETS[name]) return name
  const alts = EXPRESSION_ALIAS[String(name).toLowerCase()] || []
  for (const a of alts) if (list.some((x) => x && x.name === a)) return a
  return ''
}

/**
 * ⭐ 做表情（可开可关 —— 官方 togglePreset 机制）。
 * @param {string} name 表情名
 * @param {object} opt  {force:true} 不管当前是不是它，都切过去
 *                      {silent:true} 只换脸，不弹表情自带的台词（情绪变化用）
 */
function doExpression(nameOrExpr, opt = {}) {
  let e, name
  if (nameOrExpr && typeof nameOrExpr === 'object') {
    /* Pet Studio 自定义表情直接传对象（它可能不在人格表情表里） */
    e = nameOrExpr
    name = String(e.name || e.id || 'custom')
  } else {
    const list = personaExpressions()
    name = resolveExpressionName(nameOrExpr, list)
    if (!name) return false
    e = list.find((x) => x.name === name) || (OFFICIAL_PRESETS[name] ? { name, params: OFFICIAL_PRESETS[name], hold: 1800 } : null)
  }
  if (!e) return false
  // 再点同一个 = 取消（官方机制）
  if (exprActive === name && !opt.force) {
    exprActive = null
    exprUntil = 0
    exprStartedAt = 0
    exprHoldMs = 0
    return false
  }
  /* P4：3~4 秒是「她真的在做这个表情」的舒适区；官方 1.6~2.6 秒更像闪一下的贴纸。
   * 短促的吃惊/眨眼保留 2.4~2.6 秒，其余按 JSON 的 hold 走（数据里已统一拉长）。 */
  const holdMs = Math.max(2400, Math.min(4200, Number(e.hold) || 3200))
  const startedAt = Date.now()
  exprActive = name
  exprStartedAt = startedAt
  exprHoldMs = holdMs
  exprUntil = startedAt + holdMs
  /* P3：这套形象做不出来的参数不推（被前发遮住的眉毛已经算"做不出来"）。
   * 这样不会出现「数据里写着担心，脸上只剩一张嘴在动」的假表情。 */
  const p = {}
  for (const [k, v] of Object.entries(e.params || {})) {
    if (faceKeyUsable(k)) p[k] = v
  }
  // 表情走 override 层（跟全身动作同一套机制，但优先级更高）
  const patches = [{ t: 0, p: { ...p } }, { t: holdMs, p: {} }]
  actionOverride = { patches, idx: 0, startAt: startedAt, name: 'expr:' + name }
  state.actionUntil = startedAt + holdMs + 100
  /* ⭐ 2026-10-28：表情台词支持"多变体 + 直播专用"
     · say 老格式是字符串、新格式是数组 ⇒ 数组就随机抽一句（不再每次同一句）
     · 直播模式优先用 sayLive（避免「主人还好吗…」这种私下话被直播的闸拦掉，
       表情做了却没声）；sayLive 没写就退回 say，但调用方 bubble 仍会拦「主人」 */
  const pickSay = (v) => (Array.isArray(v) ? pick(v) : v)
  const sayText = opt.silent ? '' : (isLiveSubtitle()
    ? (pickSay(e.sayLive) || pickSay(e.say))
    : pickSay(e.say))
  if (sayText) bubble(sayText, 2200, PRIO.quip)
  try { window.__petLog && window.__petLog('expr: ' + name + ' (' + (e.label || '') + ')') } catch { }
  return true
}
/* ⭐ 双桌宠：这个页面属于 main 还是 partner。PetHost 在页面 URL 里注入 ?instance=，
 * 状态文件里也有 instance 字段（更权威，轮询会覆盖）。第六步按它分语音队列。 */
let petInstance = (() => {
  try { return new URLSearchParams(location.search).get('instance') || 'main' } catch { return 'main' }
})()
window.__petInstance = () => petInstance
/* 形象热切换的指纹：sprite_dir + psd_url 变了就重新 initModel。 */
let loadedSkinKey = ''
/* ⭐ Pet Studio：皮肤级自定义表情（由状态文件推来）。
 *  ⚠️ 不并入 personaExpressions() —— 右键菜单只列人格官方表情，
 *     Studio 里「未绑定」的表情不该跑到桌宠身上。只有 boundExpression() 命中才用。 */
let skinExpressions = []
/* ⭐ 2026-11-06 形象卡：这张卡启用的动作（空数组 = 全关）。 */
let skinActions = null
/* ⭐（B7）Studio 的 rig 设置（锚点/图层/默认参数）—— 桌宠本体也照着做。 */
let skinRig = null
/* ⭐（B22）当前模型的 rig 引用 + 已应用的 rig 指纹 —— Studio 改完立刻热生效。 */
let currentRig = null
let appliedRigSig = ''
/** 按场景找绑定过的表情：动作 / 情绪 / 人格任一命中即可。没有命中就回原有人格表情。 */
function actionAllowed(action) {
  if (!action || !Array.isArray(skinActions)) return true
  return skinActions.includes(action)
}
function boundExpression(scene = {}) {
  if (!skinExpressions.length) return null
  const hits = skinExpressions.filter((e) => {
    const b = e && e.bindings ? e.bindings : {}
    const ps = Array.isArray(b.personas) ? b.personas : []
    const ms = Array.isArray(b.moods) ? b.moods : []
    const as = Array.isArray(b.actions) ? b.actions : []
    return (scene.action && as.includes(scene.action))
      || (scene.mood && ms.includes(scene.mood))
      || (scene.persona && ps.includes(scene.persona))
  })
  return hits.length ? hits[Math.floor(Math.random() * hits.length)] : null
}
/** 随机来一个表情（Studio 绑定表情的兜底路径；**不再用于"她说话"**）。
 *  scene 可带 action / mood。 */
function randomExpression(scene = {}) {
  const action = scene.action || 'idle'
  if (!actionAllowed(action)) return false
  const bound = boundExpression({ persona: state.persona, ...scene, action })
  if (bound) return doExpression(bound, { force: true })
  const list = personaExpressions()
  if (!list.length) return false
  const e = list[Math.floor(Math.random() * list.length)]
  return doExpression(e.name, { force: true })
}

/* ══════════════════════════════════════════════════════════════════════════
   ⭐⭐ 2026-11-20 反应层（主人：「你看下现在的表情对吗」）
   ──────────────────────────────────────────────────────────────────────────
   ## 为什么要有这一层（旧做法错在哪）
     旧版 `sayIt()` 里有一句：
         `else if (Math.random() < 0.55) randomExpression({ action: 'speak' })`
     跟当下情绪**完全无关**，纯随机抽一张脸。而且它走 `actionOverride` 层，
     优先级高于情绪脸 ⇒ **把整张情绪脸整个盖掉**。
     真机 trace 里就是这么出现的：
         sayIt: 红红的报错……要不要先歇一会儿呀～
         expr: sleepy（困困）      ← 一句关心你的话，配了张困脸
     统计：情绪脸变化 476 次，随机表情 986 次 —— 一半以上的时间，
     她脸上的表情跟心情无关。

   ## 现在的规矩
     · **她说话不再配随机表情**。说话时脸就是底色层（PAD）那张脸，
       语气和脸天然对得上（难过时说话就是难过的脸）。
     · 只有**具体事件**才配一张短表情：被点、被摸、收礼物、被夸、见面…
       每个事件对应一个**语义明确**的表情，经 EXPRESSION_ALIAS 落到该人格
       真实拥有的那张；落不到就不做（交给底色层），绝不随机抽。
     · 反应层是"闪一下"，底色层是"一直在"，两者语义不同，别合并。
   ══════════════════════════════════════════════════════════════════════════ */

/** 事件 → 该配什么表情（语义名；最终由 resolveExpressionName 落到人格真实表情）。
 *  ⚠️ 只放"这个事件真的该有的反应"，不要凑数。加之前先问：
 *    这个反应跟事件对得上吗？对不上宁可不加。
 *
 * 🔴🔴 2026-11-20 主人：「我点击她之后为什么永远都是紧张的表情？」
 *   真因是我上一版把 `click` 映射成了 `surprise`（震惊）——
 *   而 surprise 那张脸的参数是 {eyeOpen:1, brow:1, mouthOpen:0.75, irisScale:0.7}：
 *   眼睛睁到最大 + 眉抬到底 + 瞳孔缩 + 张嘴。那**就是**一张"被吓到/紧张"的脸。
 *   所以每点她一下都是同一个受惊表情（trace 里连续 8 次 expr: surprise）。
 *   ⇒ 点她**不该换脸**。戳一下的反应是"诶？"（台词 + 头往手的方向偏），
 *     不是"被吓到"。这里给空串 = 不强行定表情，让底色层（她当下的心情）继续挂着。
 *   ⚠️ 教训：反应层的每个事件都要问"这张脸配这个事件吗"，
 *      而不是"这张脸看着有反应就行"。 */
const REACTION_EXPRESSION = {
  click: '',              // 被戳一下 → 不换脸（台词+注意力层就够了，见上面的教训）
  clickRapid: '',         // 连点 → 同样不换脸
  pat: 'usume',           // 被摸 → 笑眼撒娇（这个反应是对的：摸是亲昵动作）
  patMore: 'usume',
  patShy: 'shy',          // 摸太多 → 害羞/躲
  gift: '',               // 收礼物走 giftExpressionName()（按人格挑开心脸）
  praise: 'usume',        // 被夸 → 笑眼
  greet: 'smile',         // 见面/回来 → 笑
  miss: 'worried',        // 她说想你/担心 → 担心脸
  comfort: 'warm',        // 安慰你 → 温柔脸
  apologize: 'sulk',      // 认错/委屈 → 别扭脸
}

/**
 * 反应层：按**事件**配一张短表情（不再随机）。
 * @param {string} event REACTION_EXPRESSION 的键
 * @param {object} [opt]  {force, silent}
 * @returns {boolean} 真的做了吗（false = 这个事件在她身上没有对应表情）
 */
function reactExpression(event, opt = {}) {
  const key = String(event || '')
  if (!key) return false
  if (key === 'gift') {
    try { return doExpression(giftExpressionName(), { force: true }) } catch { return false }
  }
  const want = REACTION_EXPRESSION[key]
  if (!want) return false
  const list = personaExpressions()
  const name = resolveExpressionName(want, list)
  /* 落不到 → 不做。交给底色层表达，不借一张语义相反的脸。 */
  if (!name) return false
  try { return doExpression(name, { force: true, silent: opt.silent !== false }) } catch { return false }
}
window.__petReact = reactExpression

const pick = (a) => a[Math.floor(Math.random() * a.length)]
/* ⭐ 所有台词的总出口 —— 走 personaLines()：**后端 personas/*.json 优先，离线兜底** */
const P = (k) => personaLines(k)

/* ── 诊断：记录最后一次鼠标事件（宿主/调试用）── */
window.__lastMouse = { type: '', x: 0, y: 0, t: 0 }
;['mousedown', 'mouseup', 'click', 'contextmenu', 'mousemove'].forEach((tp) => {
  document.addEventListener(tp, (e) => {
    window.__lastMouse = { type: tp, x: e.clientX, y: e.clientY, t: Date.now() }
  }, true)
})

/* ── 宿主桥 ──
   🔴 2026-10-24：宿主从 Electron 换成 WebView2（透明+可点击只能这么走），
   Electron 的 preload 桥不存在了 ⇒ 之前所有右键动作（退出/喂饭/弹幕/换人格）
   都只 console.log，点了没反应。现在接 WebView2 的 postMessage 通道：
     window.chrome.webview.postMessage('cmd:<json>') → 宿主写 pet-cmd.json → keeper 应用
   宿主还会推 state（pet-window-state.json 内容）进来，供 stateRead() 用。 */
const isWebView2 = !!(window.chrome && window.chrome.webview && window.chrome.webview.postMessage)
const hasHost = isWebView2   // v8：宿主在 ⇒ 拖动交原生、右键交原生菜单、命中矩形上报
const bridge = window.dshpetBridge || (isWebView2 ? {
  cmdWrite: (obj) => {
    try { window.chrome.webview.postMessage('cmd:' + JSON.stringify(obj || {})) }
    catch (e) { console.warn('[cmd] postMessage 失败', e) }
  },
  sfx: (which) => {
    try { window.chrome.webview.postMessage('sfx:' + String(which || '')) } catch { }
  },
} : null)
// 宿主推来的状态（宿主每 2 秒读 pet-window-state.json 后推给页面）
// 🔴🔴 2026-10-25 修复：宿主原来执行的是
//      window.chrome.webview.postMessage('state:' + json)
//    而 postMessage 是**页面→宿主**方向，宿主自己执行等于发给自己 ⇒ 这里永远收不到，
//    pushedState 恒为 null ⇒ apiBase() 恒为 '' ⇒ 日记 / 聊天一起废掉。
//    现在宿主改成 ExecuteScriptAsync 直接调 window.__petOnState(jsonText)，
//    下面这个函数就是它的落点；老的 message 监听保留，防别处还在用。
let pushedState = null
function adoptStateText(txt) {
  try {
    if (typeof txt !== 'string' || !txt) return false
    pushedState = JSON.parse(txt)
    return true
  } catch (e) {
    console.warn('[state] 解析失败', e)
    return false
  }
}
// 宿主 → 页面 的正式入口（PushState 调它）
// ⭐ 2026-11-08：推送即应用 —— 解析成功就立刻把状态铺到 UI，不再等 2s 轮询。
window.__petOnState = (txt) => {
  if (!adoptStateText(txt)) return
  try { applyPushedState(pushedState) } catch (e) { console.warn('[state] apply 失败', e) }
}
if (isWebView2) {
  window.chrome.webview.addEventListener('message', (ev) => {
    try {
      const d = ev.data
      if (typeof d === 'string' && d.startsWith('state:')) adoptStateText(d.slice(6))
      else if (typeof d === 'string') handleCtxMenuMessage(d)
    } catch (e) { console.warn('[state] 解析失败', e) }
  })
}
/* ══════════════════════════════════════════════════════════════════
   ⭐ cmdWrite —— 窗口的"意图"怎么送到 DSH 手里（2026-10-26 重做）
   ──────────────────────────────────────────────────────────────────
   ## 原来的设计（坏的）
     页面 postMessage('cmd:<json>') → 宿主写 pet-cmd.json → keeper 应用。
   ## 为什么坏的（实测，不是猜的）
     PetHost 这个子进程**对家目录没有写权限**：
       · WriteCmd 34/34 全部「放弃（文件一直被占用）」
       · boot 说要写 <家目录>\pet-host.log，但那个文件从来没出现过
       · pet-window-pos.json 自 10/25 起就没再更新过
     ⇒ 指令**从来没送达过 DSH**。主人点了"开弹幕"，页面本地是开了，
       但 DSH 那边配置没变 ⇒ 20 秒后状态文件把旧值灌回来 ⇒ 看着像"开了又自己关掉"。
       语音、按钮条、人格、弹幕聊天模式 —— **全是这个病**。
   ## 现在的设计
     页面直接 POST 到 DSH（走同源代理 /api/dsh/deskpet/pet/cmd，实测通）。
     postMessage 那条路**保留**（宿主侧还有别的用途），但不再是唯一通路。
   ## 为什么两条都发
     · HTTP 是**主路**：能落地，实测有效。
     · postMessage 是**备份**：万一 DSH 接口没挂上，宿主那条路还有机会。
       （重复应用同一个指令是无害的 —— 都是幂等的赋值。）
   ══════════════════════════════════════════════════════════════════ */
let cmdPostFailed = 0
/* 🔴 2026-11-15「点了没生效」加固：fetch 挂在 WebView 里可能**永不落定**
 *   （实测 01:16:05 一次菜单点击：既没有 cmd ok 也没有 cmd HTTP 失败，
 *   promise 吊死 ⇒ 点击无声无息丢了；备份路 postMessage→WriteCmd 对 PetHost
 *   是死路 —— 它没有家目录写权限）。
 *   ⇒ 给主路 fetch 套 5 秒超时，超时/失败后 800ms 重试一次，再失败才认输并 log。
 *   这样最坏情况也只是慢 6 秒，而不是点击凭空消失。 */
function fetchWithTimeout(url, opt, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout ' + ms + 'ms')), ms || 5000)
    fetch(url, opt).then(
      (r) => { clearTimeout(t); resolve(r) },
      (e) => { clearTimeout(t); reject(e) }
    )
  })
}
async function postCmdViaHttp(base, obj) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchWithTimeout(base + '/pet/cmd', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(obj),
      }, 5000)
      if (!r.ok) throw new Error('HTTP ' + r.status)
      const j = await r.json().catch(() => ({}))
      cmdPostFailed = 0
      try { window.__petLog && window.__petLog('cmd ok via HTTP: ' + JSON.stringify(obj)) } catch { }
      if (j && j.applied) {
        try { window.__petLog && window.__petLog('cmd applied: ' + j.applied) } catch { }
      }
      return !(j && j.ok === false)
    } catch (e) {
      cmdPostFailed++
      try { window.__petLog && window.__petLog('cmd HTTP 失败（第 ' + cmdPostFailed + ' 次 attempt=' + attempt + '）: ' + (e && e.message)) } catch { }
      if (attempt === 0) { await new Promise((res) => setTimeout(res, 800)); continue }
      return false
    }
  }
  return false
}
function cmdWrite(obj) {
  if (!obj || typeof obj !== 'object') return Promise.resolve(false)
  /* ⭐（B5）搭档窗口不碰全局开关：这些键改的都是全局 cfg，
   *   搭档上点了会打到主宠身上 —— 当场说清楚，不许静默失效。 */
  if (petInstance === 'partner') {
    const GLOBAL_KEYS = ['voice', 'subtitleMode', 'danmakuMode', 'danmakuForm', 'petPersona',
      'danmakuPresetOff', 'chatViaDanmaku', 'hide', 'petOn']
    if (Object.keys(obj).some((k) => GLOBAL_KEYS.includes(k))) {
      try { bubble('我是搭档～这些开关回主宠（或面板）那边调', 3000, PRIO.hint) } catch { }
      return Promise.resolve(false)
    }
  }
  window.__petLastCmdAt = Date.now()
  // ① 主路：HTTP（同源代理 → DSH 的 /pet/cmd），5 秒超时 + 1 次重试
  let httpDone = Promise.resolve(false)
  try {
    const base = apiBase()
    if (base) httpDone = postCmdViaHttp(base, obj)
  } catch (e) {
    try { window.__petLog && window.__petLog('cmd HTTP 异常: ' + (e && e.message)) } catch { }
  }
  // ② 备份路：postMessage（宿主写意图文件）
  if (bridge && bridge.cmdWrite) { try { bridge.cmdWrite(obj) } catch { } }
  else console.log('[cmd]', obj)
  return httpDone
}
function stateRead() { return bridge && bridge.stateRead ? bridge.stateRead() : pushedState }
/** 游戏在前台时：字幕（弹幕）保留，气泡/语音碎碎念全部让路。 */
function gameIsActive() {
  let next = false
  try {
    const j = stateRead && stateRead()
    if (j && typeof j.gameActive === 'boolean') next = Boolean(j.gameActive)
    else next = Boolean(state.gameActive)
  } catch { next = Boolean(state.gameActive) }
  /* ⭐ 2026-11-16 实机反馈：进游戏后还会念出几分钟前桌面上的旧气泡。
   *   主机切换 gameActive 的那一拍，把页面里已经排队/正在念的旧语音和气泡全部作废；
   *   游戏自己的字幕走 companionDm / speechDm，不走这条。 */
  if (next && !state.gameActive) {
    try { interruptSpeech() } catch { }
    try { bubbleRaw('', 0, -1) } catch { }
  }
  state.gameActive = next
  return next
}
/* 排障口子：验证主机推来的 gameActive 真的到了页面（不参与业务） */
window.__petGameActive = () => { try { return gameIsActive() } catch { return false } }
function sfx(which) { if (bridge && bridge.sfx) bridge.sfx(which) }

/* ══════════ Anime2.5DRig 引擎集成 ══════════ */
const cv = $('gl')
const gl = cv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true })
let renderer = null
let layers = []          // 引擎层（prepareLayers 产物）
let CW = 768, CH = 768
let cur = null, T = null, bounce = { x: 0, v: 0, dy: 0 }
let anchors = null, FS = 1, NP = null, BP = null, FC = null, CHEST = null
let maskFailed = false
const RT = window.RigRuntime
const MC = window.MotionCore
const mouse = { x: 0, y: 0, in: false }
let visionOn = false
let mouseIntentUntil = 0   // 鼠标动了才看；停 1.2s 回正（主人定的规矩）

// 引擎参数表（app.js 的 P 原样）
const P_DEFAULTS = { angleX: 0, angleY: 0, angleZ: 0, eyeOpenL: 1, eyeOpenR: 1, eyeX: 0, eyeY: 0, brow: 0,
  mouthOpen: 0, mouthForm: 0, mouthCY: 0, body: 0, physAmp: 2, soft: 2,
  browAngL: 0, browAngR: 0, browAngSym: 0, bangL: 0, bangC: 0, bangR: 0,
  armY: 0, armPos: 0, bust: 2.5, bustY: 1, irisScale: 1, mouthEase: 0.72, eyeEase: 0.3,
  fhAmp: 2, fhSoft: 0.4, eyeCY: 0, eyeCAng: 0, mouthCAng: 0, eyeScaleL: 1, eyeScaleR: 1, mouthScale: 1, accAmp: 1 }
const PARAM_RANGES = (MC && MC.PARAM_RANGES) || {
  bust: [0, 4], bustY: [-3, 3], physAmp: [0, 3], soft: [0, 3],
  eyeCY: [-1, 1], eyeCAng: [-1, 1], mouthCAng: [-1, 1], accAmp: [0, 3],
  irisScale: [0.5, 1.3], eyeScaleL: [0.5, 1.5], eyeScaleR: [0.5, 1.5],
  mouthEase: [0, 1], eyeEase: [0, 1], mouthScale: [0.5, 1.5],
  fhAmp: [0, 3], fhSoft: [0, 2],
}

// blink 状态机（app.js 同款：偶发长眨眼 + 虹膜回弹）
let blinkT = -1, nextBlink = 0, blinkVariant = 1, blinkBounce = false, irisBounceT = -1, hasEyeClose2 = false
// 随机小动作（idle 活性）
let rnd = { ax: 0, ay: 0, az: 0, bd: 0, ex: 0, ey: 0 }, nextRnd = 0
// talk 口型（chat 面板发消息时说话）
let talkTgt = 0, talkV = 0, talkUntil = 0
/* ⭐ 2026-10-26：嘴型由"正在打的字"驱动（见 bubbleType / mouthFromChar）。
 *   mouthHoldUntil > now ⇒ 这一拍是气口/说完，嘴要合上，不许被张嘴指令盖住。
 *   ⚠️ 这就是替代旧版"随机张嘴"的机制 —— 别把随机加回来。 */
let mouthHoldUntil = 0

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐ 语音输出 + 嘴型同步（主人 2026-10-25 深夜第 3 条）
   「你能接入语音输出吗，给我方案，其中语音输出要跟嘴型对上」

   ## 声音从哪来
   edge-tts（云端，中文女声 zh-CN-XiaoyiNeural，实测 2.1 秒出 31KB MP3）。
   真人在后面合成，页面只干两件事：拿字节、放出来。

   ## 嘴型怎么"对上"——这是本设计的核心取舍
   拿得到的两条路：
     ① **viseme / 音素时间轴**：要音素表，中文没有公开可靠的；edge-tts 的
        subtitle 只给**整句一个时间块**（实测：「00:00:00,100 --> 00:00:05,200 整句话」），
        拿它做口型等于整句嘴一直张着 —— 比不张还假。
     ② **音频振幅包络（RMS）**：把正在放的声音逐帧算响度，响度直接喂 mouthOpen。
        · 天生对齐：她出声的这一刻嘴就是张的，静音的气口嘴就合上
          （真人说话的口型本质就是"有没有声、声多大"，元音差别肉眼看不出）
        · 零额外依赖：AnalyserNode 就在浏览器里
        · 任何语言、任何音色都自动成立
   ⇒ 选 ②。主人要的是"对上"，不是"念得准";包络在观感上就是对的。

   ⚠️ 一个坑：WebView2 里 `<audio>` + MediaElementSource 在**跨 origin 无 CORS 头**时
      会把 AnalyserNode 的输出变成全 0（浏览器认为音频被污染，禁止读频谱）。
      所以这里不用 <audio>，改成 fetch → arrayBuffer → decodeAudioData → AudioBufferSourceNode，
      这条路拿到的 AudioBuffer 在**同一个 origin** 下就是可分析的。
      接口 /api/deskpet/pet/tts 走的是宿主同源代理，origin 天然一致。
   ══════════════════════════════════════════════════════════════════════ */
let voiceOn = false              // 语音开关（状态文件 / 🔊 按钮 / 右键菜单）
let voiceName = 'zh-CN-XiaoyiNeural'
let voiceSystem = 'zh-CN-XiaoxiaoNeural'   // 系统播报音色（可跟 provider 变）
let speechBusy = false           // 重要信息播报正在放（和 voiceBusy 分开：系统音不算她张嘴）
/* ⭐ 2026-11-14：speechBusy 是**第二道闸**，以前没有看门狗也没有进 __voiceStats。
   它一旦卡住（synthOneSegment 的 fetch 不返回），pumpVoice 会在第一行直接 return，
   表现就是“voiceBusy=false 但所有话都不出声” —— 17:10 那次“语音泵卡死”就是它。
   ⇒ 记录开始时间 + 世代号，看门狗能强制释放，旧的那轮醒来也不许再播。 */
let speechBusySince = 0
let speechBusyMaxMs = 30_000
let speechSession = 0
let audioCtx = null
let analyser = null
let analyserBuf = null           // Uint8Array(analyser.fftSize)
/* ⭐ 2026-11-14 双路输出（豆包通话用）
 *   她说话时**同时**喂两个出口：
 *     ① 系统默认扬声器 —— 主人自己听得见（原来的行为）
 *     ② VB-CABLE 的 CABLE Input —— 豆包把 CABLE Output 当麦克风，听得到她
 *   Web Audio 的 setSinkId 是**按 AudioContext 生效**的（MDN），
 *   一个 context 只能去一个设备 ⇒ 第二个 context 只负责 ②。
 *   没有装 CABLE 就静默跳过，普通用户零感知、零配置。 */
let audioCtxCable = null
let audioCtxCablePromise = null
let curVoiceSrcCable = null
let cableSinkIdCache = null
/* 给 CABLE 那一路的增益：实测 TTS 平均只有 -26dB，豆包那边转写容易听错；
 *  +5dB 左右能明显提清楚，又不会顶到 0dB 削波。 */
const CABLE_GAIN = 1.8
/* ⭐ 2026-11-14 通话模式（实验）：
 *   跟豆包打电话时打开。和普通说话的区别只有三点：
 *     ① 整句一口气合成/播放，不按句号切成多段（段间空档会被豆包当成"说完了"而抢话）
 *     ② 新的一句直接打断上一句（普通碎碎念是排队，不能用于对话）
 *     ③ CABLE 那一路单独加 +5dB，豆包听得更清楚
 *   用 pet-window-state.json 的 `call.on` 开关，页面 2 秒内跟进；不需要任何面板按钮。
 *   ⭐ 2026-11-20：call.phase 是宿主看门狗给的“豆包正在说 / 轮到豆包听”状态。
 *   页面靠它做麦克风硬闸：豆包说话时绝不开麦，避免把豆包的声音录成主人的话。 */
let voiceCallMode = false
/* 拨号确认句的时间窗：刚说出口时进入通话模式，不能按“旧语音”暂停掉。 */
let callAckUntil = 0
/* 通话软 duck：豆包开口时立刻停当前块，把没念完的记下来，等它说完接着念。 */
let callDuckPending = false
/* 🔴 2026-11-29 真机电话抓到的两个坑：
 *   ① 状态文件里那条 `__DUCK__<ts>` 会**每 2 秒被轮询重读一次**，每次都重新 duck ⇒
 *      豆包刚说完（LISTENING）她刚续播 2 毫秒，下一拍又读到同一条旧 duck 又停住。
 *      实测 20:48:40.586 续播 → 40.588 又被停，来回抽搐，一句都念不完。
 *   ② 豆包的整段话常常 12~20 秒（真人对话就是这样），12 秒兜底会在它还在说的时候硬插进去。
 *   ⇒ 同一条 duck 只认一次；比"豆包说完"还早的 duck 直接当过期；兜底放宽到 30 秒。 */
let lastDuckTs = 0
let callListenAt = 0
/* 软 duck 的兜底寿命：豆包的状态一直不回到「在听」时，最多憋这么久就自己接着说。
   ⚠️ 真机实测豆包一段话 12~20 秒，太短会在它还在说的时候硬插进去（又变成两人同时说）。 */
const CALL_DUCK_MAX_MS = 30_000
let callDuckTimer = 0
/* 通话台词的句号：一句话一个 id。
   积压时按**整句**丢，不会只丢半句留下断句。 */
let callLineSeq = 0
/* ⭐ 2026-11-29 主人定：**一次只回一句** —— 待播的通话句只留最新一句。 */
const CALL_PENDING_LINES_MAX = 1
/* 正在播的通话块（豆包插话时靠它算这一句已经念了多久，只用于写日志）。 */
let curCallBuf = null
let curCallText = ''
let curCallTune = null
let curCallStartAt = 0
/* ⭐⭐ 2026-11-29 预合成：宿主在豆包还在说的时候（PARTIAL）就把"她下一句"的音频先合成好。
 *  实测合成一句要 1.9 秒（其中 1.2~1.6 秒是跨境建连），而豆包一段话 12~20 秒 ——
 *  完全来得及。轮到她开口时直接命中缓存 ⇒ 首声 0~100ms，不再是 2~6 秒。
 *  ⚠️ 状态每 2 秒整份推一次，同一句只能预热一次（靠这个变量挡）。 */
let lastCallPrewarm = ''

/** 这条 `__DUCK__` 该不该处理：同一条只认一次；比「豆包说完」还早的直接当过期。
 *  ⚠️ 没有这层，轮询会把同一条 duck 重放一遍又一遍，她永远念不完一句。 */
function acceptCallDuck(text) {
  const ts = Number(String(text || '').replace(/^__DUCK__/, '')) || 0
  if (!ts) return true
  if (ts <= lastDuckTs) return false
  if (callListenAt && ts < callListenAt) { lastDuckTs = ts; return false }
  lastDuckTs = ts
  return true
}
/* 硬暂停/挂断的世代号：旧泵醒来后不许把通话句重新排回队列。 */
let callAbortTick = 0
/* 接通前已经预热过的开场白（状态轮询每 2 秒一次，不能重复合成）。 */
let callGreetWarm = ''
let callPhase = ''                // '' | WAITING | LISTENING | SPEAKING | NONE
/* 物理麦克风：豆包通话时系统默认录音会被切成 CABLE Output（给豆包用），
   小鱼的语音输入必须锁定真实麦克风，否则录到的是 CABLE 回环（她自己的声音）。
   ⚠️ 必须早于任何 setTimeout 声明（假 DOM 自检会在脚本还没跑完时触发定时器）。 */
let realMicDeviceId = ''
try {
  const savedMic = String(localStorage.getItem('pet-real-mic-id') || '')
  /* 'default'/'communications' 是 Chromium 的别名，会跟着系统默认设备跑；
     豆包通话把默认切到 CABLE Output 后，它们会把小鱼带回虚拟回环。 */
  if (savedMic && savedMic !== 'default' && savedMic !== 'communications') realMicDeviceId = savedMic
  else if (savedMic) localStorage.removeItem('pet-real-mic-id')
} catch { }
let rmsData = 0                  // 最近一帧的响度（0..1）
let voiceBusy = false            // 一次只放一句（别叠着念）
/* ⭐ 2026-11-14：语音泵卡死看门狗。实测 WebView2 里偶发 `src.onended`
   不触发、或者 TTS fetch 一直挂着 ⇒ `voiceBusy` 永远 true，后面所有话都排不进来，
   表现就是“聊着聊着突然不说话了 / 电话还在正在听”。 */
let voiceBusySince = 0
let voiceBusyMaxMs = 12000
let voiceQueue = []              // 待念的段（说完一段接下一段）
/* ⭐ 2026-11-08 语音提速（主人：「现在聊天的语音合成有点慢啊」）
 *
 * ## 改之前是什么样
 *   · 整段话一次 `slice(0, 200)` 发给 /pet/tts ⇒ **300 字回复后 100 多字没声音**
 *   · 合成完才播，播的时候下一段还没开始合成 ⇒ 每次开头空等 2~3 秒
 *   · 队列上限 4，一长段就被截
 *
 * ## 现在
 *   · 后端 /pet/chat 直接给 `speechParts`（已经切好的段，切分规则只在 lib/pet-tts.mjs 一份）
 *   · 每段单独合成、**第一段先播**，后面两段在播第一段的时候就已经在合成
 *   · `voiceSession` 每来一句新的 +1 ⇒ 旧的那轮立即作废（连发两句不叠音、不拖尾）
 *   · `voiceAudioCache` 缓存解码好的 AudioBuffer（AudioBuffer 可以重复播放）
 */
let voiceSession = 0             // 每来一句新的 +1；旧 session 的段直接丢弃
let voiceSessionStartAt = Date.now()   // 这一轮"她开口"的起点（量首声延迟用）
/* 🔴 泵的世代号：解决"打断后两个 pumpVoice 同时在跑"的竞态。
 *
 * 打断时 speak() 会把 voiceBusy 复位并立刻再叫一次 pumpVoice()（要快）。
 * 而**旧的那次 pumpVoice 还卡在 await 合成里**，它醒来后如果照样执行
 * `voiceBusy = false` + `if (queue.length) pumpVoice()`，就会把新一代正在播的状态
 * 又清一遍，再起第三个泵 ⇒ **两段语音同时响**（主人最讨厌的叠音）。
 * ⇒ 每次进 pumpVoice 领一个号；finally 里只有"我还是最新那一代"才允许收尾。
 *   （这条是 2026-11-08 语音提速时新引入的，别删。） */
let voicePumpId = 0
const VOICE_QUEUE_MAX = 32       // 按**段**计（原来 4 条整句，长回复必被截）
const VOICE_AUDIO_CACHE_MAX = 24
/** key → Promise<AudioBuffer>（预取和播放共用同一份，不会重复请求） */
const voiceAudioCache = new Map()
/* ⭐ 语音档案（2026-11-05）：后端按「形象绑定 > 人格绑定」解析好推过来，
 *   这里只把它翻译成 /pet/tts 的查询参数，不自己管档案。 */
let voiceProfile = null
/* ⭐ 2026-11-07 情绪余温（后端状态文件 mood）——
 *   看小说恐怖情节 / 听音乐激情处，她说话的语速、表情、音调、弹幕颜色字号都跟着变。 */
let curMood = null
let curMoodStyle = null
/* ⭐ 2026-11-10：后台任务/回答走 reply 通道（不再混进 activity 播报）。 */
let lastReplyStateAt = 0
let lastReplyText = ''
/* ⭐ 2026-11-14：chatSend 直接说出来那一拍也要记时间。
 *   以前只记文本、不记时间 —— 状态文件里的 reply 晚一拍回来，同一个回复
 *   会在气泡里再念一遍（实测 12:56 那条天气回答两个 sayIt 相差 191ms，
 *   第二个还带着一个标点差异，800ms 精确去重挡不住）。 */
let lastReplySpokenAt = 0
/* ⭐⭐ 2026-11-10 表情持续层（主人：「难过的时候脸要一直难过」）
 *
 * ## 旧实现的两个毛病
 *   ① 只在**情绪标签变化**那一刻换一次脸（`m.label !== prevLabel`）
 *      ⇒ 她难过两分钟，只有第一秒有表情，后面全是待机脸。
 *   ② `doExpression` 是"按住 hold 毫秒然后弹回中性"（官方 toggle 机制，1600-2600ms）
 *      ⇒ 表情像个闪一下的贴纸，不是"她现在的心情"。
 *
 * ## 现在：情绪的脸是一层**持续叠加层**
 *   · `moodFace` = { params, label, since }，跟着情绪走、情绪变了才换
 *   · 每帧都推（不靠一次性 override），所以**只要情绪还在，脸就一直是那个表情**
 *   · 优先级低于 actionOverride ⇒ 主人手动点表情/动作时仍然立刻盖住它
 *   · 用手动表情时不冲突：actionOverride 到期后自然回到当前情绪的脸
 *
 * ⚠️ 为什么不复用 actionOverride：那个层是"阶梯补丁 + 到期清空"，
 *    本质是**一次性动画**；情绪脸要的是**持续状态**，两者语义不同，别合并。
 */
let moodFace = null       // { params, label, since }
/* ⭐ 2026-11-10 能力探测：这套形象**真实存在**哪些表情图层。
 *
 * ## 为什么必须在页面这边算
 *   后端只看得到 manifest.json 里的 `layers`（导入时的文件名列表，可能不全），
 *   而页面在 initModel 之后手里有**解析完的真实图层**（layers[].bn，
 *   rigger 归一化过的槽位名）。只有它知道"这张脸到底有没有眉毛"。
 *
 * ## 缺图层时会发生什么（这就是要探测的原因）
 *   · 没有 eyebrow      ⇒ brow / browAngSym 推上去**一点反应都没有**
 *   · 没有 eyewhite     ⇒ eyeOpen 是死的（没有眼白就没有睁/闭）
 *   · 没有 irides       ⇒ irisScale 是死的
 *   · 没有 mouth_open/close ⇒ mouthOpen / mouthForm 是死的
 *   ⇒ 不做降级的话，主人换个形象会发现"她的表情坏了"，其实是素材缺图层。
 *     降级之后：做不出来的参数不推，其余照常 —— 脸仍然会变，只是少了几个维度。
 */
const FACE_NEEDS_LOCAL = {
  brow: ['eyebrow'], browAngSym: ['eyebrow'],
  eyeOpen: ['eyewhite'], irisScale: ['irides'],
  mouthOpen: ['mouth_open', 'mouth_close'], mouthForm: ['mouth_open', 'mouth_close'],
}
let faceSlots = null
/** 从已加载的图层里取槽位集合（缓存；换形象时清空）。 */
function faceSlotsOf() {
  if (faceSlots) return faceSlots
  if (!layers || !layers.length) return null
  const s = new Set()
  for (const L of layers) {
    const bn = String((L && L.bn) || '').toLowerCase()
    if (bn) s.add(bn.replace(/_\d+$/, ''))
  }
  faceSlots = s
  return s
}
/** 眉毛在这套形象上是不是被前发挡住了（画序：eyebrow 在 front hair 下面 = 看不见）。
 *  ⭐ 2026-11-21 表情 P3：这套 Anime2.5DRig 素材就是「front hair 在最上层」，
 *  brow / browAngSym 推了也几乎看不见。以前所有表情都靠眉毛表达「担心/委屈」，
 *  在真机上就变成「嘴几乎没动、眉毛看不见 ⇒ 看着都不太对劲」。
 *  ⇒ 现在把这件事变成**能力事实**：被挡就把 brow 从可用参数里裁掉，
 *     表情全部改由「嘴 + 眼睛 + 呼吸微动」承担；能看见眉毛的形象不受影响。 */
function browOccluded() {
  if (!layers || !layers.length) return false
  const at = (re) => layers.findIndex((L) => re.test(String((L && L.bn) || '').toLowerCase()))
  const brow = at(/^eyebrow(?:_|$)/)
  const hair = at(/^front\s*hair$/)
  return brow >= 0 && hair >= 0 && brow < hair
}
/** 这个参数在这套形象上做不做得出来。 */
function faceKeyUsable(key) {
  /* 被前发挡住的眉毛：不是"缺图层"，是"有也看不见" —— 同样算不可用。 */
  if ((key === 'brow' || key === 'browAngSym') && browOccluded()) return false
  const need = FACE_NEEDS_LOCAL[key]
  if (!need) return true
  const s = faceSlotsOf()
  if (!s) return true            // 还没加载完 ⇒ 先不裁，别把表情全关掉
  return need.some((n) => s.has(n))
}
/** 能力报告（面板/排障用）：能做哪些、缺什么。 */
window.__petFaceCapability = () => {
  const s = faceSlotsOf()
  if (!s) return { ok: false, ready: false, can: [], cannot: [], missing: [], occluded: [], hint: '形象还没加载完。' }
  const hiddenBrow = browOccluded()
  const can = [], cannot = [], missing = [], occluded = []
  for (const key of Object.keys(FACE_NEEDS_LOCAL)) {
    if (faceKeyUsable(key)) { can.push(key); continue }
    cannot.push(key)
    if ((key === 'brow' || key === 'browAngSym') && hiddenBrow) {
      if (!occluded.includes('眉毛被前发挡住')) occluded.push('眉毛被前发挡住')
      continue
    }
    for (const n of FACE_NEEDS_LOCAL[key]) if (!missing.includes(n)) missing.push(n)
  }
  const LABEL = {
    brow: '挑眉/压眉', browAngSym: '一边眉挑起来', eyeOpen: '睁眼/眯眼',
    irisScale: '瞳孔缩放', mouthOpen: '张嘴', mouthForm: '嘴角上扬/下撇',
  }
  const ok = cannot.length === 0
  return {
    ok, ready: true,
    can: can.map((k) => LABEL[k] || k),
    cannot: cannot.map((k) => LABEL[k] || k),
    missing, occluded,
    browOccluded: hiddenBrow,
    hint: ok
      ? '这套形象表情齐全，能做出全部情绪表情。'
      : hiddenBrow
        ? '这套形象的眉毛被前发挡住（有图层但看不见）；表情只靠嘴、眼睛和呼吸微动表达，已经自动按这个事实做了。'
        : `这套形象缺 ${missing.join('、')}，做不了：${cannot.map((k) => LABEL[k] || k).join('、')}。其余表情照常。`,
  }
}
/* ⭐ 2026-11-10 排障钩子：强制把情绪脸推成指定值（截图核验"表情真的变了吗"）。
 *   ⚠️ 只给排障用（pet-test.txt 通道），不参与正常轮询 —— 正常情绪永远来自状态文件。
 *   传 null / {} 清除强制，回到状态文件驱动。
 *
 *   🔴 为什么需要 moodForce 这个"钉子"：状态文件**每 2 秒**推一次 mood，
 *     不钉住的话强制值在下一拍就被真实情绪覆盖 —— 截图永远截到同一张脸
 *     （我第一次核验就是这样，以为"表情没生效"，其实是自己把自己覆盖了）。 */
let moodForce = false
window.__petForceMood = (m) => {
  try {
    if (!m || typeof m !== 'object' || !Object.keys(m).length) {
      moodForce = false
      moodFace = null
      return { ok: true, cleared: true }
    }
    moodForce = true
    applyMood({
      label: String(m.label || m.faceLabel || 'neutral'),
      faceLabel: String(m.faceLabel || m.label || 'neutral'),
      face: m.face && typeof m.face === 'object' ? m.face : null,
      style: m.style && typeof m.style === 'object' ? m.style : {},
    })
    return { ok: true, label: moodFace && moodFace.label, params: moodFace && moodFace.params }
  } catch (e) { return { ok: false, error: String(e && e.message || e) } }
}
/** 取当前情绪脸的快照（排障/自检用）。 */
window.__petMoodFace = () => (moodFace
  ? { label: moodFace.label, forced: moodForce, params: { ...moodFace.params } }
  : { label: '', forced: moodForce, params: null })

function applyMood(m) {
  /* 排障强制期间不接收真实情绪（否则截图永远截到同一张脸） */
  if (moodForce) return
  if (!m || typeof m !== 'object') {
    curMood = null; curMoodStyle = null
    moodFace = null
    return
  }
  const prevLabel = curMood && curMood.label ? String(curMood.label) : ''
  curMood = m
  curMoodStyle = (m.style && typeof m.style === 'object') ? m.style : null
  try {
    if (bubbleEl) {
      if (m.label && m.label !== 'neutral') bubbleEl.setAttribute('data-mood', String(m.label))
      else bubbleEl.removeAttribute('data-mood')
    }
  } catch { /* 气泡还没建好也不影响 */ }
  /* ⭐ 表情持续层：后端算好的 9 参数向量（人格偏好 + MBTI 已叠好）。
   *   有向量 ⇒ 用它（连续强度、能一直挂着）；没有 ⇒ 退回老的"表情名"路径。
   *   ⭐ 2026-11-10 能力降级：做不出来的参数**不推**（缺图层的脸不会假装会动）。 */
  const vecRaw = (m && m.face && typeof m.face === 'object') ? m.face : null
  const vec = (() => {
    if (!vecRaw) return null
    const out = {}
    for (const k of Object.keys(vecRaw)) {
      if (faceKeyUsable(k)) out[k] = vecRaw[k]
    }
    return Object.keys(out).length ? out : null
  })()
  const label = String((m && m.faceLabel) || (m && m.label) || 'neutral')
  if (vec) {
    if (!moodFace || moodFace.label !== label) {
      moodFace = { params: vec, label, since: Date.now() }
      try { window.__petLog && window.__petLog('moodFace: ' + label) } catch { }
    } else {
      /* 同一情绪：只更新数值（强度可能变），不重置 since */
      moodFace.params = vec
    }
  } else {
    moodFace = null
    /* 🔴 2026-11-20：老路径删掉了。
     *   原来是「标签变化那一刻 doExpression(curMoodStyle.expression)」——
     *   那是**第二张脸**，跟底色层互不相干，谁后到谁赢。
     *   而且 curMoodStyle.expression 现在来自后端 mood.style（可能写着 'surprise'
     *   这种语义名），经别名表退让就会借到一张不相干的整脸。
     *   ⇒ 没有向量时**什么都不做**：宁可保持待机脸，也不叠一张来路不明的表情。 */
    void prevLabel
  }
}
/* ⭐ 2026-11-08 碎碎念表情：后端 speech_state 只推意图/表情，不重复推台词。
 *   台词已经由 activity 通道走 sayIt，这里只补一个“脸”。
 *
 * 🔴 2026-11-20：这里原来是 `doExpression(expr)` **直接套一张整脸快照**，
 *   而它和底色层（PAD 连续脸）是两套互不相干的东西 —— 同一秒内谁后到谁赢，
 *   于是"她说话时脸突然变一下又变回来"。现在只做一件事：
 *   **把后端的意图翻成反应层事件**（语义明确的那几个），翻不出来就不动脸，
 *   让底色层继续表达。 */
const SPEECH_INTENT_REACTION = {
  /* ⚠️ 键必须是 lib/pet-voice-line.mjs 里**真实存在**的 intent
   *   （witness / attune / care_body / share_joy / follow_up / imagine /
   *     soft_ask / self_disclose / return / respect_silence / silent）。
   *   写"想当然"的名字（comfort/miss/praise）后端永远不发，等于死代码。 */
  care_body: 'comfort',       // 关心你身体 → 温柔脸
  attune: 'miss',             // 察觉你状态不对 → 担心脸
  share_joy: 'praise',        // 分享开心 → 笑眼
  return: 'greet',            // 你回来了 → 笑
  self_disclose: 'apologize', // 说自己的心事/示弱 → 别扭脸
}
let lastSpeechStateAt = 0
function applySpeechState(s) {
  if (!s || typeof s !== 'object') return
  const at = Number(s.at) || 0
  if (!at || at <= lastSpeechStateAt) return
  lastSpeechStateAt = at
  if (!s.speak) return
  const intent = String(s.intent || '').trim()
  const ev = SPEECH_INTENT_REACTION[intent]
  if (ev) { try { reactExpression(ev) } catch { /* 表情失败不影响说话 */ } }
}
/**
 * ⭐ 2026-11-10 主人：「语音的语速的**调节**要克制，我现在听着很怪」
 *
 * ## 原来为什么怪（真机实测数据，不是感觉）
 *   旧实现 `voiceOptOf()` 里是 **替换**：
 *     `if (tune && tune.rate) o.rate = tune.rate`   ← 情绪直接顶掉主人的设定
 *   而主人形象卡里是 `+100% / +50Hz`（他熟悉的她）。
 *   实测同一句话：
 *     主人的设定   时长 2.83s  F0 406.8Hz   ← 他熟悉的声音
 *     心情平静     时长 6.19s  F0 303.8Hz   ← 慢 2.2 倍、低 4.8 个半音
 *   ⇒ 两个完全不同的声音在交替出现，当然"很怪"。
 *
 * ## 现在：情绪只做**基准上的小幅偏移**（双向）
 *   · 基准（形象卡/档案的 rate、pitch）**永远保留、绝不被覆盖**
 *   · 情绪偏移 **±6% / ±3Hz** 以内（实测 -10% ≈ 时长 110% 明显可感；
 *     -3% ≈ 103% 几乎听不出 ⇒ 6% 是"能感觉到情绪、但不会觉得换了个人"）
 *   · 基准在 0 时正负都能走；基准真的顶格时正向会被 edge-tts 截断（实测 +103%≈+100%），
 *     结果只是"没变化"，不会失真
 *   · 相邻不跳变：跟上一句的偏移差超过 2 就取平均
 */
const MOOD_TUNE_MAX_RATE = 6     // 情绪最多让语速偏 ±6%
const MOOD_TUNE_MAX_PITCH = 3    // 情绪最多让音调偏 ±3Hz

/**
 * 情绪 → **偏移量**（不是绝对值）。
 * 只有害怕/紧张/难过/温柔/松口气/兴奋这几种给偏移；平静和中性一律 0（完全不动）。
 * 兴奋给 **+4% / +2Hz**（加快、抬高）—— 上一版给 0 是因为误判基准顶格，主人纠正过。
 */
function moodTuneOffset() {
  if (!curMoodStyle) return { rate: 0, pitch: 0 }
  const label = String(curMood || '')
  const table = {
    scared: { rate: -MOOD_TUNE_MAX_RATE, pitch: -MOOD_TUNE_MAX_PITCH },
    nervous: { rate: -4, pitch: -2 },
    sad: { rate: -4, pitch: -2 },
    relieved: { rate: -3, pitch: -1 },
    warm: { rate: -2, pitch: -1 },
    excited: { rate: 4, pitch: 2 },
    calm: { rate: 0, pitch: 0 },
    neutral: { rate: 0, pitch: 0 },
  }
  return table[label] || { rate: 0, pitch: 0 }
}

function moodTune() {
  const off = moodTuneOffset()
  if (!off.rate && !off.pitch) return null
  return { rateOffset: off.rate, pitchOffset: off.pitch }
}
let lastVoicePauseAt = 0
let curVoiceSrc = null
/** 通话里豆包开口时：**立刻**停当前这一句，而且**整句作废**（不往回塞），待播的一起清空。
 *  ⭐ 2026-11-29 主人定：一次只回一句；被打断就整句作废。
 *
 *  ## 为什么不能「停 + 记进度 + 回来续播」（今天真机日志）
 *    21:27:59.889 她开口「我今天穿了件厚外套…」
 *    21:28:00.637 豆包开口（0.7 秒后）→ 停，记住还剩 8533ms
 *    21:28:13.298 豆包说完 → 从 0.97 秒处续播
 *    21:28:17 又停 → 21:28:27 再从 3.78 秒续 → 待播堆到 3 句
 *    豆包一说完她就把三句一口气倒出来 ⇒ 听感就是**抢话**。
 *    今天 32 次打断统计：平均每句只说 2.4 秒就被停（中位 2.2 秒，4 次 0 秒）。
 *    ⇒ 真人被插话不会把半句硬塞回去；续播只会让 backlog 越堆越多。
 *
 *  ⚠️ 别再改回续播 —— 那样豆包每次开口都在给她攒账。 */
function pauseCallForDuck() {
  const buf = curCallBuf
  const startedAt = Number(curCallStartAt) || 0
  const dur = Number((buf && buf.duration) || 0)
  const elapsed = startedAt ? Math.max(0, (Date.now() - startedAt) / 1000) : 0
  const playing = Boolean(curVoiceSrc)
  try { if (curVoiceSrc) { curVoiceSrc.onended = null; curVoiceSrc.stop() } } catch { }
  curVoiceSrc = null
  try { stopVoiceToCable() } catch { }
  /* 待播的通话句一起丢：一次只回一句，不攒 backlog。 */
  const dropped = voiceQueue.length
  voiceQueue = []
  if (playing || dropped) {
    try {
      window.__petLog && window.__petLog(
        'callDuck：立刻停，这一句作废（已念 ' + Math.round(elapsed * 1000) + 'ms / 共 ' + Math.round(dur * 1000) + 'ms）'
        + (dropped ? '，再丢待播 ' + dropped + ' 句' : ''))
    } catch { }
  }
  curCallBuf = null
  curCallText = ''
  curCallTune = null
  curCallStartAt = 0
  /* 让还在 await 的那次泵彻底作废：它醒来时 callAbortTick 已经变了，
     requeueCallItem 会直接放弃 ⇒ 被丢掉的那句不会又被放回队首。 */
  callAbortTick++
  voicePumpId++
  voiceBusy = false
  voiceBusySince = 0
  voiceBusyMaxMs = 18000
  voiceStats.stage = 'idle'
  voiceStats.stageSince = 0
  return playing || dropped > 0
}

/** 解除软 duck（豆包说完了 / 电话挂了 / 兜底到点）⇒ 清掉憋着的那一拍。
 *  ⚠️ 现在不续播了：被作废的那句已经丢了，队列正常是空的，
 *     接下来要说的话由 index.js 根据豆包刚说的内容重新算。 */
function resumeFromDuck(why) {
  if (callDuckTimer) { clearTimeout(callDuckTimer); callDuckTimer = null }
  if (!callDuckPending) {
    if (voiceQueue.length && !voiceBusy) { try { pumpVoice() } catch { } }
    return
  }
  callDuckPending = false
  try { window.__petLog && window.__petLog('callDuck 解除（' + why + '）待播 ' + voiceQueue.length + ' 段') } catch { }
  if (voiceQueue.length && !voiceBusy) { try { pumpVoice() } catch { } }
}

/** 面板试听前调它：停掉正在念的那句 + 清掉待念队列，避免两个声音打架。
 *  opts.soft=true 只用于通话里的 __DUCK__：立刻停当前这句并**整句作废**（含待播），
 *  一次只回一句，不跟豆包抢话，也不攒 backlog。
 */
window.__petPauseVoice = (opts) => {
  const soft = Boolean(opts && opts.soft)
  const keepCurrent = Boolean(opts && opts.keepCurrent)
  if (soft && typeof voiceCallMode !== 'undefined' && voiceCallMode) {
    const first = !callDuckPending
    callDuckPending = true
    pauseCallForDuck()
    /* 豆包的状态一直不回「在听」时的兜底：到点自己接着说，不能无限憋死。 */
    if (first && !callDuckTimer) {
      callDuckTimer = setTimeout(() => { callDuckTimer = null; resumeFromDuck('兜底到点') }, CALL_DUCK_MAX_MS)
    }
    try { window.__petLog && window.__petLog('callDuck soft：立刻停，这一句作废') } catch { }
    return
  }
  /* ⭐ 2026-11-29 真机：拨号确认句刚说完就接通，`callAckUntil` 让这一拍不停语音 ——
     结果**拨号前排队的那几句普通台词**也跟着活下来了，通话一开始她在说「你忙你的，我看着」。
     ⇒ 保留正在播的那一句（确认句），但把待播队列清空；别的都不许跟进电话里。 */
  if (keepCurrent) {
    callAbortTick++
    voiceSession++
    voiceQueue = []
    try { window.__petLog && window.__petLog('通话开始：保留正在播的确认句，清掉待播 ' ) } catch { }
    return
  }
  callDuckPending = false
  if (callDuckTimer) { clearTimeout(callDuckTimer); callDuckTimer = null }
  callAbortTick++
  voiceSession++            // ⭐ 让"正在合成中的那几段"也一起作废（否则它们还会冒出来念）
  voiceQueue = []
  talkUntil = 0
  try { if (curVoiceSrc) { curVoiceSrc.onended = null; curVoiceSrc.stop() } } catch { }
  curVoiceSrc = null
  stopVoiceToCable()        // 给豆包的那一路也不能继续念
  curCallBuf = null
  curCallText = ''
  curCallTune = null
  curCallStartAt = 0
  voiceBusy = false
  voiceBusySince = 0
  voiceBusyMaxMs = 18000
  voiceStats.stage = 'idle'
  voiceStats.stageSince = 0
}

/** 懒建 AudioContext：必须在有用户手势之后建，否则 WebView2 里是 suspended */
function ensureAudio() {
  if (audioCtx) {
    if (audioCtx.state === 'suspended') { audioCtx.resume().catch(() => { }) }
    return audioCtx
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return null
    audioCtx = new AC()
    analyser = audioCtx.createAnalyser()
    analyser.fftSize = 1024          // 1024 点 ≈ 21ms 一帧，够跟上口型
    analyser.smoothingTimeConstant = 0.55   // 平滑一点，嘴不要抖
    analyser.connect(audioCtx.destination) // ⚠️ 分析节点也要接到出口才有时钟
    analyserBuf = new Uint8Array(analyser.fftSize)
    /* 顺手把「给豆包听」的第二路也预热起来：第一次说话时就不用临时建。 */
    try { ensureCableAudio() } catch { }
    return audioCtx
  } catch (e) { console.warn('[voice] audio init', e); return null }
}

/** 找 VB-CABLE 的播放端（CABLE Input）。找不到就返回 null，绝不影响她正常说话。 */
async function resolveCableSinkId() {
  if (cableSinkIdCache) return cableSinkIdCache
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return null
    const list = await navigator.mediaDevices.enumerateDevices()
    const outs = (list || []).filter((d) => d && d.kind === 'audiooutput')
    const hit = outs.find((d) => /CABLE\s*Input/i.test(d.label || ''))
      || outs.find((d) => /CABLE\s*In\b/i.test(d.label || '') && !/Output/i.test(d.label || ''))
      || outs.find((d) => /VB-Audio/i.test(d.label || '') && /Cable/i.test(d.label || '') && !/Output/i.test(d.label || ''))
    if (hit && hit.deviceId) { cableSinkIdCache = hit.deviceId; return cableSinkIdCache }
  } catch (e) { console.warn('[voice] enumerate', e && e.message || e) }
  return null
}

/** 「给豆包听」的那一路：独立 AudioContext，sinkId = CABLE Input。 */
function ensureCableAudio() {
  if (audioCtxCable) return Promise.resolve(audioCtxCable)
  if (audioCtxCablePromise) return audioCtxCablePromise
  audioCtxCablePromise = (async () => {
    try {
      const sinkId = await resolveCableSinkId()
      if (!sinkId) return null
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return null
      const ac = new AC()
      if (typeof ac.setSinkId !== 'function') { try { ac.close() } catch { } return null }
      await ac.setSinkId(sinkId)
      audioCtxCable = ac
      return ac
    } catch (e) {
      console.warn('[voice] cable out', e && e.message || e)
      return null
    }
  })()
  return audioCtxCablePromise
}

/* ⭐⭐ 2026-11-29 主人点破的根因：**「，」这个逗号**
 *
 * ## 为什么逗号会让豆包插话
 *   edge-tts 遇到「，」会在音频里生成一段**静音**，实测约 1115ms。
 *   这段静音在**音频文件里** —— 跟播放、跟切不切段**完全无关**，整句不切照样有。
 *   而送进 CABLE 的就是这段静音，豆包的判停就是**数静音**：
 *   约 1 秒没声音 ⇒「她这一轮说完了」⇒ 它开口。
 *   ⇒ 所以一定是在**逗号处**被插话，不是句号处（句号处她真说完了，豆包接话是对的）。
 *
 * ## 现在：只在送豆包的那一路把长静音压短
 *   · 句**内部**超过 CABLE_SILENCE_MS 的静音压到 CABLE_KEEP_SILENCE_MS（≈130ms，
 *     真人逗号就停这么久）
 *   · 开头/结尾的静音**不动**（结尾那段静音就是"她说完了"，豆包应该听到）
 *   · **只改 CABLE 那一路**；主人听的扬声器那一路原样，语气一个字没变
 *   ⇒ 豆包听到的是「一口气说完」，没有 1 秒空档可以判停。
 */
const CABLE_SILENCE_MS = 250       // 超过这么长的静音，才会被豆包判成"说完了"
const CABLE_KEEP_SILENCE_MS = 80   // 压到这么长（主人 2026-11-29 定：80ms，比真人逗号还紧）
const CABLE_SILENCE_RMS = 0.008    // ≈ -42dB，低于它算静音
const cableTightCache = new WeakMap()

/** 把一段音频里**句内的长静音**压短，返回新 buffer（只给 CABLE 用）。
 *  ⚠️ 任何一步出问题都返回原 buffer —— 宁可豆包多插一次话，也不能把她弄哑。
 *  @returns {AudioBuffer} 压过的（可能还是原来那段） */
function tightenForCable(audioBuf, ac) {
  try {
    if (!audioBuf || typeof audioBuf.getChannelData !== 'function' || !ac) return audioBuf
    const cached = cableTightCache.get(audioBuf)
    if (cached) return cached
    const sr = Number(audioBuf.sampleRate) || 24000
    const nch = Math.max(1, Number(audioBuf.numberOfChannels) || 1)
    const ch0 = audioBuf.getChannelData(0)
    const n = ch0.length
    if (!n || typeof ac.createBuffer !== 'function') return audioBuf
    const minRun = Math.max(1, Math.round((sr * CABLE_SILENCE_MS) / 1000))
    const keepRun = Math.max(1, Math.round((sr * CABLE_KEEP_SILENCE_MS) / 1000))
    /* ① 找出所有静音段 [s,e)，只标记"句内"且超长的要压 */
    const runs = []
    let i = 0
    while (i < n) {
      let v = ch0[i] < 0 ? -ch0[i] : ch0[i]
      if (v >= CABLE_SILENCE_RMS) { i++; continue }
      const s = i
      while (i < n) {
        let w = ch0[i] < 0 ? -ch0[i] : ch0[i]
        if (w >= CABLE_SILENCE_RMS) break
        i++
      }
      runs.push({ s, e: i, cutFrom: -1, cutTo: -1 })
    }
    let totalDrop = 0
    for (const r of runs) {
      const len = r.e - r.s
      if (r.s === 0 || r.e >= n) continue        // 开头/结尾的静音保持原样
      if (len <= minRun) continue                // 短停顿本来就像真人，别动
      /* 保留静音段**开头**的 keepRun 个样本（上一个字自然衰减完），只砍后面的。 */
      r.cutFrom = r.s + keepRun
      r.cutTo = r.e
      totalDrop += r.cutTo - r.cutFrom
    }
    if (!totalDrop) { cableTightCache.set(audioBuf, audioBuf); return audioBuf }
    const outLen = n - totalDrop
    if (outLen <= 0) return audioBuf
    const out = ac.createBuffer(nch, outLen, sr)
    for (let c = 0; c < nch; c++) {
      const src = audioBuf.getChannelData(c)
      const dst = out.getChannelData(c)
      let w = 0
      let rd = 0
      for (const r of runs) {
        if (r.cutFrom < 0) continue
        if (r.cutFrom > rd) { dst.set(src.subarray(rd, r.cutFrom), w); w += r.cutFrom - rd }
        rd = r.cutTo
      }
      if (rd < n) { dst.set(src.subarray(rd, n), w); w += n - rd }
    }
    try { voiceStats.cableTrimMs = Math.round((totalDrop / sr) * 1000) } catch { }
    cableTightCache.set(audioBuf, out)
    return out
  } catch { return audioBuf }
}

/** 给豆包听的那一路的增益。
 *  ⭐ 2026-11-29 真机：她开口 2 秒左右豆包就开始插话 —— 送进 CABLE 的声音
 *  平均只有 -26dB（固定 +5dB 后约 -21dB），豆包的 VAD 很容易判成"她没在说"。
 *  ⇒ 按**峰值**归一（抬到 0.85，最多放大 6 倍 ≈ +15.6dB）比固定增益稳：
 *    轻声的句子抬得多，本来就响的句子不会被削波。 */
function cableGainFor(audioBuf, offSec) {
  try {
    if (!audioBuf || typeof audioBuf.getChannelData !== 'function') return CABLE_GAIN
    const ch = audioBuf.getChannelData(0)
    if (!ch || !ch.length) return CABLE_GAIN
    const sr = Number(audioBuf.sampleRate) || 24000
    const start = Math.max(0, Math.floor((Number(offSec) || 0) * sr))
    let peak = 0
    for (let i = start; i < ch.length; i++) {
      const v = ch[i] < 0 ? -ch[i] : ch[i]
      if (v > peak) peak = v
    }
    if (peak < 0.0005) return CABLE_GAIN
    return Math.max(CABLE_GAIN, Math.min(6, 0.85 / peak))
  } catch { return CABLE_GAIN }
}

/** 把同一段音频再播一遍到 CABLE Input（不阻塞主播放；失败就当没这回事）。
 *  ⭐ 送出去的是**压过静音**的那一版（见 tightenForCable）：逗号处不再空 1 秒，
 *  豆包就没机会把「，」当成「说完了」而插话。扬声器那一路仍是原样。 */
function playVoiceToCable(audioBuf) {
  if (!audioBuf) return
  ensureCableAudio().then(async (ac) => {
    if (!ac) return
    try {
      if (ac.state === 'suspended') await ac.resume().catch(() => { })
      const tight = tightenForCable(audioBuf, ac)
      const s = ac.createBufferSource()
      s.buffer = tight
      const g = ac.createGain()
      const gain = cableGainFor(tight, 0)
      g.gain.value = gain
      s.connect(g)
      g.connect(ac.destination)
      s.start(0)
      curVoiceSrcCable = s
      try {
        voiceStats.cableSent = (voiceStats.cableSent || 0) + 1
        voiceStats.cableGain = Math.round(gain * 100) / 100
        if (tight !== audioBuf) {
          window.__petLog && window.__petLog(
            'cable 压静音：' + audioBuf.duration.toFixed(2) + 's → ' + tight.duration.toFixed(2) + 's'
            + '（砍掉 ' + Math.round((audioBuf.duration - tight.duration) * 1000) + 'ms 空档，豆包不会当她说完了）')
        }
      } catch { }
    } catch (e) { console.warn('[voice] cable play', e && e.message || e) }
  }).catch(() => { })
}

function stopVoiceToCable() {
  try { if (curVoiceSrcCable) { curVoiceSrcCable.onended = null; curVoiceSrcCable.stop() } } catch { }
  curVoiceSrcCable = null
}

/** 开关通话模式（pet-window-state.json 的 call.on；也留给排障通道手动切）。
 *  phase 由宿主写：WAITING / LISTENING / SPEAKING / NONE。
 *  ⭐ 2026-11-20：通话开始的这一拍，先把旧的小鱼语音卡/录音停掉 ——
 *  否则旧的 getUserMedia 还挂在物理麦上，或者旧 TTS 正往 CABLE 里送。 */
function setVoiceCallMode(on, phase, greetText) {
  const next = !!on
  const nextPhase = String(phase == null ? '' : phase).toUpperCase()
  const greet = String(greetText == null ? '' : greetText).trim()
  const was = voiceCallMode
  const started = next && !was
  const phaseChanged = nextPhase !== callPhase
  voiceCallMode = next
  callPhase = nextPhase
  if (started) {
    try { if (voiceCallActive) voiceCallHangup() } catch { }
    try { if (voiceRecActive) { voiceAbort = true; voiceRecStop() } } catch { }
    /* 拨号确认句也是普通 TTS：它刚开口时进入通话模式，不能一刀切停掉；
       否则主人只看见“我去找豆包聊天啦”的文字，听不见声音。 */
    if (Date.now() >= callAckUntil) {
      try { window.__petPauseVoice && window.__petPauseVoice() } catch { }
    } else {
      /* 拨号确认句还在念：留它，但把拨号前排队的普通台词全清掉，
         否则那些话会跟进电话里（真机 21:03 就漏了一句「你忙你的，我看着」）。 */
      try { window.__petPauseVoice && window.__petPauseVoice({ keepCurrent: true }) } catch { }
    }
    callDuckPending = false
    if (callDuckTimer) { clearTimeout(callDuckTimer); callDuckTimer = null }
    lastDuckTs = 0
    callListenAt = 0
    callGreetWarm = ''
    lastCallPrewarm = ''
    try { rememberRealMicDevice() } catch { }
    /* 新一通电话：清掉上一通的“最近念过”环，否则同一句开场白会被吞掉。 */
    try { if (typeof ACTIVITY_SPOKEN_RECENT !== 'undefined') ACTIVITY_SPOKEN_RECENT.length = 0 } catch { }
    /* 进通话先预热两路音频：本地扬声器 + CABLE。首次通话如果等第一句
       TTS 合成完才创建，CABLE 那一路会晚一拍，豆包可能听不到开场白。 */
    try { ensureAudio() } catch { }
    try { ensureCableAudio().then((ac) => { if (ac && ac.state === 'suspended') ac.resume().catch(() => { }) }).catch(() => { }) } catch { }
  } else if (!next && was) {
    stopVoiceToCable()
    callAckUntil = 0
    /* 电话挂了：立刻把憋着的话放出来，别留个死结（以前就是这样卡到通话结束）。 */
    try { resumeFromDuck('电话挂断') } catch { }
    callDuckPending = false
    if (callDuckTimer) { clearTimeout(callDuckTimer); callDuckTimer = null }
    callGreetWarm = ''
    lastCallPrewarm = ''
  }
  /* ⭐ 2026-11-29 拨号阶段先把开场白合成好：DIALING 到 LISTENING 通常有 5~10 秒，
     足够 edge-tts 握手；接通后第一声不再等 9 秒。 */
  if (next && greet && greet !== callGreetWarm) {
    callGreetWarm = greet
    try { prewarmCallText(greet) } catch { /* 预热失败就按原路等合成 */ }
  }
  /* phase 变化：页面自己也会做一层硬闸，不等 2 秒轮询。 */
  if (next && phaseChanged) {
    if (callPhase === 'LISTENING') {
      /* 记下"豆包说完"的时刻：比它早的 duck 一律当过期，不许再把她停住。 */
      callListenAt = Date.now()
      /* 豆包说完了：解除软 duck，把刚才没念完的接着念完。 */
      try { resumeFromDuck('豆包说完') } catch { }
    }
    if (voiceCallActive) {
      if (callPhase === 'SPEAKING') {
        try { voiceHudState('listening', '豆包在说…等它说完') } catch { }
        try { voiceCallPauseMic() } catch { }
      } else if (callPhase === 'LISTENING' && !voiceRecActive) {
        try { voiceHudState('listening', '在听你说（豆包听不见）') } catch { }
        setTimeout(() => {
          try {
            if (voiceCallActive && voiceCallMode && callPhase === 'LISTENING' && !voiceRecActive) voiceRecStart()
          } catch { }
        }, 500)
      }
    }
  }
  if (started || phaseChanged) {
    try { updateVoiceHudKicker() } catch { }
  }
  try { window.__petLog && window.__petLog('call mode: ' + (next ? 'on' : 'off') + (callPhase ? ' phase=' + callPhase : '')) } catch { }
}
window.__petCallMode = setVoiceCallMode
window.__petCallStop = () => { try { window.__petPauseVoice() } catch { } }
/* ⭐ 2026-11-29 预合成入口：宿主在豆包还在说的时候把"她下一句"递进来，先合成好。
 *  排障/手测：window.__petPrewarmCallLine('一句话') —— 之后看 trace 的「预合成好」和「首声」。 */
window.__petPrewarmCallLine = (text) => {
  try { prewarmCallText(String(text == null ? '' : text)) } catch { }
}

/** 页面启动先探一下 CABLE 在不在（只枚举设备，不建 AudioContext，不需要用户手势）。
 *  在 = 自动进通话节奏；不在 = 普通模式，什么都不变。 */
async function probeCablePresence() {
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return
    const list = await navigator.mediaDevices.enumerateDevices()
    const outs = (list || []).filter((d) => d && d.kind === 'audiooutput')
    const hit = outs.find((d) => /CABLE\s*Input/i.test(d.label || ''))
      || outs.find((d) => /CABLE\s*In\b/i.test(d.label || '') && !/Output/i.test(d.label || ''))
    if (hit && hit.deviceId) {
      cableSinkIdCache = hit.deviceId
      /* 有 CABLE 只代表能往豆包送声音；**不等于正在通话**。
         此处以前会 setVoiceCallMode(true)，导致普通聊天也走"通话中不打断"逻辑：
         她上一句语音还没放完时，新回复会被 sayIt 直接丢掉（主人实测"跟她说话没反应"）。
         通话模式只由状态文件 call.on（真正拨通豆包时）打开。 */
    }
  } catch { /* 枚举不到就按普通模式 */ }
}
setTimeout(probeCablePresence, 1200)
/* 启动时趁系统默认还是物理麦，先把真实麦克风 id 记下来；
   豆包通话把默认切成 CABLE Output 后，小鱼还能用它听主人。 */
setTimeout(() => { try { rememberRealMicDevice() } catch { } }, 1800)

/** 读当前响度（0..1）。用 RMS 而不是 max：max 会被一个毛刺顶满，嘴会乱张。 */
function readRms() {
  if (!analyser || !analyserBuf) return 0
  try {
    analyser.getByteTimeDomainData(analyserBuf)
    let sum = 0
    for (let i = 0; i < analyserBuf.length; i++) {
      const v = (analyserBuf[i] - 128) / 128
      sum += v * v
    }
    return Math.sqrt(sum / analyserBuf.length)
  } catch { return 0 }
}

/* ── 语音提速的三个小工具（2026-11-08）────────────────────────────────
 *
 * 页面是**普通脚本**，不能 import lib/pet-tts.mjs ⇒ 切分规则只能在这里再写一份。
 * ⚠️ 但**正常路径不用它**：后端 /pet/chat 已经随回包给了 `speechParts`，
 *    页面只是"别的调用点（日记/礼物/播报）没给 parts 时"用它兜底。
 *    两份规则必须保持同一条铁律：**只切不改**（拼回去 === 原文）。
 */
const SPEECH_END_RE = /[。！？；…]/
const SPEECH_CLOSERS = new Set(['”', '’', '"', "'", '」', '』', '）', ')', '】', '》', '〉', '〕'])
const SPEECH_COMMA = '，、：,;'

/** 兜底切分：按句末标点装箱，单句超长再按逗号/硬切。join('') === 原文。
 *  ⚠️ 必须跟 lib/pet-tts.mjs 的 splitSpeechText **同一套规则**（尤其"首段优先短"）——
 *     两份不一致的话，后端切好的段和页面兜底切的段会不一样，
 *     缓存 key 对不上、预取全白做（而且这种不一致完全看不出来）。
 *  ⭐ 首段单独用更小的 firstMaxChars：edge-tts 服务端握手约 1.3~2 秒是固定成本，
 *     第一声快不快几乎只取决于首段多长（实测 20 字段 2077ms / 70 字 2568ms）。 */
function splitSpeechParts(text, maxChars, firstMaxChars) {
  const s = String(text == null ? '' : text)
  const limit = Math.max(10, Number(maxChars) || 70)
  const firstLimit = Math.max(0, Math.min(limit, Number(firstMaxChars === undefined ? 26 : firstMaxChars) || 0))
  if (!s) return []
  const atoms = []
  let start = 0
  for (let i = 0; i < s.length; i++) {
    if (!SPEECH_END_RE.test(s[i])) continue
    let j = i + 1
    while (j < s.length && (SPEECH_END_RE.test(s[j]) || SPEECH_CLOSERS.has(s[j]))) j++
    atoms.push(s.slice(start, j))
    start = j
    i = j - 1
  }
  if (start < s.length) atoms.push(s.slice(start))
  if (!atoms.length) atoms.push(s)
  const chunks = []
  let cur = ''
  const push = () => { if (cur) { chunks.push(cur); cur = '' } }
  const limitNow = () => (chunks.length === 0 && firstLimit > 0 ? firstLimit : limit)
  const cutLong = (atom) => {
    const pieces = []
    let st = 0
    for (let i = 0; i < atom.length; i++) {
      if (SPEECH_COMMA.indexOf(atom[i]) < 0) continue
      let j = i + 1
      while (j < atom.length && (SPEECH_COMMA.indexOf(atom[j]) >= 0 || SPEECH_CLOSERS.has(atom[j]))) j++
      pieces.push(atom.slice(st, j))
      st = j
      i = j - 1
    }
    if (st < atom.length) pieces.push(atom.slice(st))
    const out = []
    for (const p of pieces) {
      if (p.length <= limit) { out.push(p); continue }
      for (let i = 0; i < p.length; i += limit) out.push(p.slice(i, i + limit))
    }
    return out
  }
  for (const atom of atoms) {
    if (atom.length > limitNow()) {
      push()
      for (const piece of cutLong(atom)) {
        if (cur.length + piece.length <= limitNow()) cur += piece
        else { push(); cur = piece }
      }
      continue
    }
    if (cur.length + atom.length <= limitNow()) cur += atom
    else { push(); cur = atom }
  }
  push()
  return chunks
}

/* ⭐⭐ 2026-11-29 主人拍板：通话台词**整句不切**，回到 0.9.72 的行为
 *
 * ## 为什么切段是错的（今天真机电话实测）
 *   切段唯一的好处是首声快一点；代价是拆点后面多一次**串行合成**。
 *   而合成是走网络的 edge-tts，实测一段 0.6~6.5 秒（trace 里首声记录：
 *   916ms / 1193 / 1837 / 2079 / 2251 / 2621 / 3196 / 3465 / 6188 / 6561ms）。
 *   第一块播完时第二块还没合成好 ⇒ 静音 ⇒ 豆包的 VAD 判「她说完了」⇒ 抢话，
 *   结果是两个人同时说（实测重叠 4~6 秒）。
 *   ⚠️ 0.9.72 基线注释里早就写着这条，别再犯：
 *     「通话模式：整句一口气说完，不按句切 —— 切段之间的合成空档会被豆包当成说完了而抢话」
 *
 * ## 现在的规则（跟基线一致）
 *   · 通话台词 ≤ CALL_WHOLE_MAX 字：**整句一次合成、一段音频一次播完** ⇒ 中间不可能有空档
 *   · 超过的：交给 splitSpeechParts 按句切（后端 /pet/tts 每段 300 字上限，长文照旧要切）
 *   ⇒ 音色/语速/音调一行没动，听感回到今天之前。
 */
const CALL_WHOLE_MAX = 120
/** 通话台词怎么切：整句不切，超长才按句切。
 *  ⚠️ prewarmCallText 和 speak() **必须**走同一个函数，否则缓存 key 对不上、预热白做。 */
function splitCallParts(text) {
  const s = String(text == null ? '' : text).trim()
  if (!s) return []
  return s.length <= CALL_WHOLE_MAX ? [s] : splitSpeechParts(s)
}

/** 一次语音请求的参数（音色/音调/语速）。
 *  ⚠️ 预取和播放**必须用同一份**，否则缓存 key 对不上，预取就白做了。
 *
 *  ⭐ 2026-11-10 重做：情绪不再**替换**主人的设定，而是**叠加**一个小偏移。
 *    · 基准 = 形象卡/档案（vp.rate / vp.pitch），原样保留
 *    · 情绪偏移 = tune.rateOffset / tune.pitchOffset（**双向**，≤±6% / ±3Hz）
 *    · 结果钳在 edge-tts 的合法范围里
 *    · 相邻不跳变：跟上一句偏移差 >2 就取平均
 *
 *  ## 为什么从"只许往慢"改成"双向"（2026-11-10 第二轮）
 *    上一版假设主人的基准顶在 +100%/+50Hz，所以正向叠加无效、干脆禁止。
 *    主人纠正：「我默认语速跟音调是0没有调整过」——
 *    实测 registry 里现在是 voicePitch:"" / voiceRate:""（= 0/0），
 *    基准在 0 时"只能更慢"等于永远无法表达兴奋。
 *    ⇒ 现在允许正向；基准真的顶格时 edge-tts 自己会截断（实测 +103%≈+100%），
 *      不会失真，最多"没变化"。
 */
function voiceOptOf(tune) {
  /* ⚠️ 这几个小工具和常量**故意内联**（不抽成外部函数/变量）：
     自检里的语音流水线测试是「抠出 voiceOptOf 源码单独 eval」的，
     依赖外部符号会 ReferenceError（2026-11-10 踩过，两条测试红）。
     内联之后 voiceOptOf 自带全部依赖，能被单独抠出来跑。 */
  const MAX_RATE = 6       // 情绪最多让语速偏 ±6%
  const MAX_PITCH = 3      // 情绪最多让音调偏 ±3Hz
  const JUMP_MAX = 2       // 相邻两句偏移差超过这个就平滑
  const pctNum = (s) => { const n = Number(String(s || '').replace('%', '')); return Number.isFinite(n) ? n : 0 }
  const hzNum = (s) => { const n = Number(String(s || '').replace(/hz/i, '')); return Number.isFinite(n) ? n : 0 }
  const rateStr = (n) => { const v = Math.round(Math.max(-50, Math.min(100, n))); return v === 0 ? '' : (v > 0 ? '+' : '') + v + '%' }
  const pitchStr = (n) => { const v = Math.round(Math.max(-50, Math.min(50, n))); return v === 0 ? '' : (v > 0 ? '+' : '') + v + 'Hz' }
  /* 上一句的偏移量（平滑用）。挂在 globalThis 上而不是模块级 let ——
     这样"单独抠出来 eval"时也能拿到值（模块级变量抠不出来），
     而且 node 沙箱里没有 window（2026-11-10 踩过）。 */
  const G = typeof globalThis !== 'undefined' ? globalThis : {}
  const mem = (G.__petTuneMem = G.__petTuneMem || { r: 0, p: 0 })

  const vp = voiceProfile || null
  const o = { voice: (vp && vp.voice) || voiceName }
  if (vp && vp.provider) o.provider = vp.provider

  /* 基准：主人的设定，永远优先、永不被覆盖 */
  const baseRate = pctNum(vp && vp.rate)
  const basePitch = hzNum(vp && vp.pitch)

  /* 情绪偏移：只认新的 rateOffset/pitchOffset 形状；
     老的 {rate:'-10%'} 形状也兼容（当偏移量用，**不覆盖**基准）。 */
  let dRate = 0
  let dPitch = 0
  if (tune && typeof tune === 'object') {
    if (Number.isFinite(Number(tune.rateOffset))) dRate = Number(tune.rateOffset)
    else if (tune.rate) dRate = pctNum(tune.rate)
    if (Number.isFinite(Number(tune.pitchOffset))) dPitch = Number(tune.pitchOffset)
    else if (tune.pitch) dPitch = hzNum(tune.pitch)
  }

  /* 硬钳：双向，但幅度不超过实测阈值 */
  dRate = Math.max(-MAX_RATE, Math.min(MAX_RATE, dRate))
  dPitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, dPitch))

  /* 相邻不跳变：跟上一句差太多就取平均（防止"害怕→平静"突变） */
  if (Math.abs(dRate - mem.r) > JUMP_MAX) {
    dRate = (dRate + mem.r) / 2
  }
  if (Math.abs(dPitch - mem.p) > JUMP_MAX) {
    dPitch = (dPitch + mem.p) / 2
  }
  mem.r = dRate
  mem.p = dPitch

  /* 顶格保护：基准已经在 +100%/+50Hz 时正向叠加会被服务端吃掉（实测 +103%≈+100%），
     结果只是"没变化"，不会失真 —— 所以这里照算，不再人为禁正向。 */
  const finalRate = baseRate + dRate
  const finalPitch = basePitch + dPitch
  const rs = rateStr(finalRate)
  const ps = pitchStr(finalPitch)
  if (rs) o.rate = rs
  if (ps) o.pitch = ps
  return o
}

function voiceCacheKey(text, opt) {
  const o = opt || {}
  return [String(text == null ? '' : text), o.voice || '', o.provider || '', o.pitch || '', o.rate || ''].join('\u0000')
}

function voiceCacheTrim() {
  while (voiceAudioCache.size > VOICE_AUDIO_CACHE_MAX) {
    const k = voiceAudioCache.keys().next()
    if (k.done) break
    voiceAudioCache.delete(k.value)
  }
}

/* ⭐ 2026-11-14 语音泵卡死**根因修复**：所有异步边界都必须有硬上限。
 *
 * 17:10 事故实证：
 *   `sayIt` 已进入（bubble 有了），但 46 秒没有「语音播完」；
 *   期间 `__voiceStats()` 的 `busy:false` —— 说明卡的不是 voiceBusy，而是**藏在后面的
 *   speechBusy**（`pollSpeechOnce` 正在等 `synthOneSegment` 的 fetch）。
 *   两条闸都建立在没有超时的 `fetch()` / `decodeAudioData()` 上：
 *     · TTS 偶发长尾（同一句 1.3s~16s 都实测过）
 *     · 极端情况下 HTTP 连接被回收但 fetch Promise 不 settle（WebView2 keep-alive 老坑）
 *   ⇒ 只要有一句永远不返回，闸就永远不释放，后面所有话都排在门外。
 *   看门狗只是最后兜底；**真正的修法是让 await 不可能无限等**。
 */
const VOICE_FETCH_TIMEOUT_MS = 10_000
const VOICE_DECODE_TIMEOUT_MS = 4_000
/** 给任意 Promise 套一层超时（不会 abort 底层，只保证调用方一定能继续走）。 */
function voiceWithTimeout(promise, ms, label) {
  let timer = 0
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { voiceStats.lastError = String(label || 'voice') + '-timeout' } catch { }
      reject(new Error(String(label || 'voice') + '-timeout'))
    }, Math.max(1, Number(ms) || 1))
  })
  return Promise.race([Promise.resolve(promise), timeout])
    .finally(() => { if (timer) clearTimeout(timer) })
}

/**
 * 合成一段并解码成 AudioBuffer（**不播放**）。
 * 预取和播放共用这一份：同一段只发一次请求，命中就直接拿来放。
 * @returns {Promise<AudioBuffer>}
 */
function fetchVoiceAudio(text, opt) {
  const t = String(text || '').trim()
  if (!t) return Promise.reject(new Error('empty-text'))
  const o = opt || {}
  const key = voiceCacheKey(t, o)
  const hit = voiceAudioCache.get(key)
  if (hit) { voiceStats.cacheHits++; return hit }
  const base = ttsApiBase()
  if (!base) return Promise.reject(new Error('no-api'))
  const q = new URLSearchParams({ text: t, voice: o.voice || voiceName })
  if (o.provider) q.set('provider', o.provider)
  if (o.pitch) q.set('pitch', o.pitch)
  if (o.rate) q.set('rate', o.rate)
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null
  let abortTimer = 0
  const startedAt = Date.now()
  const p = (async () => {
    try {
      /* ① HTTP 硬时限：到点就 abort 连接，fetch 必须 reject。
         没有 AbortController 的老环境退化成外层 race 的 12 秒兜底。 */
      if (ctl) abortTimer = setTimeout(() => { try { ctl.abort() } catch { } }, VOICE_FETCH_TIMEOUT_MS)
      const r = await fetch(`${base}/pet/tts?${q.toString()}`, {
        cache: 'no-store',
        ...(ctl ? { signal: ctl.signal } : {}),
      })
      const ct = (r.headers.get('content-type') || '').toLowerCase()
      if (ct.indexOf('json') >= 0) {
        const j = await r.json().catch(() => ({}))
        throw new Error((j && j.error) ? String(j.error) : '合成失败')
      }
      const buf = await r.arrayBuffer()
      if (!buf || buf.byteLength < 800) throw new Error('empty-audio')
      const ac = ensureAudio()
      if (!ac) throw new Error('no-audiocontext')
      /* ② 解码也有上限：WebView2 的 decodeAudioData 在坏帧/上下文被关掉时可能永不 settle。 */
      const audio = await voiceWithTimeout(ac.decodeAudioData(buf.slice(0)), VOICE_DECODE_TIMEOUT_MS, 'decode')
      try { voiceStats.fetchMs = Date.now() - startedAt } catch { }
      return audio
    } finally {
      if (abortTimer) clearTimeout(abortTimer)
    }
  })().catch((e) => {
    voiceAudioCache.delete(key)
    try { voiceStats.lastError = String((e && e.message) || e).slice(0, 120) } catch { }
    throw e
  })
  voiceAudioCache.set(key, p)
  voiceCacheTrim()
  return p
}

/** 预取队列里接下来的 n 段（只合成不播）。失败静默 —— 播放时还会再请求一次。 */
function prefetchVoice(n) {
  if (!voiceOn) return
  const limit = Math.max(0, Number(n) || 0)
  for (let i = 0; i < limit && i < voiceQueue.length; i++) {
    const it = voiceQueue[i]
    if (!it || typeof it !== 'object') continue
    if (it.sessionId !== voiceSession) continue
    try {
      const warm = it.audience === 'doubao'
        ? synthOneSegment(it.text, { ...voiceOptOf(it.tune), strict: true })
        : fetchVoiceAudio(it.text, voiceOptOf(it.tune))
      warm.catch(() => { })
    } catch { /* 预取失败无所谓 */ }
  }
}

/** 她说一句话（有声音）。voiceOn 关着时只做口型、不出声 —— 不许静默失效。
 *  tune  = 可选的音调/语速（礼物专用；普通说话不传）
 *  parts = 后端切好的段（/pet/chat 的 speechParts）；不给就自己兜底切
 *  opt   = { interrupt:true } ⇒ 新的一轮：立刻作废正在念/待念的旧内容（连发两句不叠音）
 */
async function speak(text, tune, parts, opt) {
  const t = String(text || '').trim()
  if (!t) return
  /* 🔴 2026-11-07 主人定规矩：**只要出声，她头上一定要有字**。
   *   这里兜底：任何直接调 speak() 的路径（不经过 sayIt 的）如果没有气泡在显示，
   *   先把这句话冒出来，再出声。sayIt 已经 bubbleType 了 ⇒ 不会重复。
   *   ⚠️ 离线单测会把 speak() 单独抠出来跑（假 DOM 里没有 bubble/bubbleTyping），
   *     所以全部用 typeof 守卫，不能裸引用。 */
  try {
    const noTyping = typeof bubbleTyping === 'undefined' || !bubbleTyping
    const bubbleEmpty = typeof bubbleEl === 'undefined' || !String((bubbleEl && bubbleEl.textContent) || '').trim()
    if (noTyping && bubbleEmpty && typeof bubble === 'function') {
      bubble(t, Math.max(2200, Math.min(6000, t.length * 180)), PRIO.say)
    }
  } catch { /* 气泡失败不影响出声 */ }
  // 口型无论如何都动（主人看到的"她在说话"这一层不能因为没网就没有）
  talkUntil = Math.max(talkUntil, Date.now() + Math.min(6000, t.length * 90 + 900))
  if (!voiceOn) return
  /* 切段：优先用后端给的（规则只有一份），没给就自己兜底切。
     ⚠️ 这里**不许**再 `slice(0, 200)` —— 那正是"长回复后 100 多字没声音"的根因。 */
  const given = (Array.isArray(parts) && parts.length)
    ? parts.map((x) => String(x == null ? '' : x)).filter((x) => x.trim())
    : null
  /* ⭐ 2026-11-29 通话模式：整句不切（见 splitCallParts 注释）。
     切段只快一点首声，代价是拆点后面多一次串行合成 ⇒ 空档 ⇒ 豆包抢话。
     ⚠️ 离线单测会把 speak() 单独抠出去跑，那里没有 voiceCallMode 这个变量，必须 typeof 守卫。 */
  const callModeOn = (typeof voiceCallMode !== 'undefined') && voiceCallMode
  /* ⭐ 2026-11-20 音频隔离：每条排队语音都带 audience。
     'doubao' 才允许进 CABLE；普通回复/碎碎念/礼物永远是 'user'，只走扬声器。 */
  const audience = (opt && opt.audience === 'doubao') ? 'doubao' : 'user'
  const src = given || (callModeOn ? splitCallParts(t) : splitSpeechParts(t))
  const chunks = src.length ? src : [t]
  /* 新一轮（真正回主人话）⇒ 旧的立刻作废；普通追加（碎碎念/播报）保持排队语义。 */
  if (opt && opt.interrupt) {
    voiceSession++
    voiceQueue = []
    try { if (curVoiceSrc) { curVoiceSrc.onended = null; curVoiceSrc.stop() } } catch { /* 没在放 */ }
    curVoiceSrc = null
    try { if (typeof stopVoiceToCable === 'function') stopVoiceToCable() } catch { }
    voiceBusy = false
    voiceBusySince = 0
    voiceBusyMaxMs = 18000
    voiceStats.stage = 'idle'
    voiceStats.stageSince = 0
  }
  const sid = voiceSession
  voiceSessionStartAt = Date.now()
  voiceStats.firstSoundMs = 0
  voiceStats.chunkCount = chunks.length
  voiceStats.sessionId = sid
  voiceStats.warned = false
  /* 缓存里可能已经有这段（预取过 / 重复的短句）⇒ 先数一下命中，便于验收。 */
  voiceStats.cacheHits = 0
  for (const c of chunks) if (voiceAudioCache.has(voiceCacheKey(c, voiceOptOf(tune)))) voiceStats.cacheHits++
  /* 通话台词打上"第几句"的戳：一句话最多两块，两块同一个 lineId。
     积压时按**整句**丢 —— 只丢半句会留下断掉的话（主人最烦"话说一半没了"）。 */
  const lineId = (audience === 'doubao' && callModeOn) ? (++callLineSeq) : 0
  for (const c of chunks) voiceQueue.push({ text: c, tune: tune || null, sessionId: sid, audience, lineId })
  if (voiceQueue.length > VOICE_QUEUE_MAX) voiceQueue = voiceQueue.slice(0, VOICE_QUEUE_MAX)
  /* 🔴 2026-11-29 主人定：**一次只回一句**。
     豆包一段话十几秒，她在等的时候新回复一直排进来，实测积压到 7 段 ——
     等她开口时说的都是几十秒前的话，豆包一说完她就把几句一口气倒出来，听感就是抢话。
     ⇒ 待播的通话句只留**最新一句**，更早的按整句丢（只丢半句会留下断掉的话）。 */
  if (lineId) {
    const ids = []
    for (const it of voiceQueue) {
      if (!it || it.audience !== 'doubao' || !it.lineId) continue
      if (it.lineId !== lineId && ids.indexOf(it.lineId) < 0) ids.push(it.lineId)
    }
    while (ids.length >= CALL_PENDING_LINES_MAX) {
      const drop = ids.shift()
      for (let i = voiceQueue.length - 1; i >= 0; i--) {
        if (voiceQueue[i] && voiceQueue[i].lineId === drop) voiceQueue.splice(i, 1)
      }
      try { window.__petLog && window.__petLog('callLine 积压丢弃最旧一句（待播超过 ' + CALL_PENDING_LINES_MAX + ' 句）') } catch { }
    }
  }
  pumpVoice()
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐⭐ 2026-10-27 主人：直播评论「三段播报」

   主人原话（拆开就是这一套）：
     「有三个声音，系统音："张某蛋说"，随机音："小鱼你好胖"，
       小鱼（气泡显示....），评论读完之后再显示逐字回应」
     「系统音跟小鱼的声音固定」

   ## 一条评论，三个声音，依次播
     ① **系统音**（固定 `zh-CN-YunyangNeural`，播音腔）
        念的是「张某蛋说」—— 只报"谁说了话"，统一、清楚
     ② **随机音**（14 个中文音色里随机 + 音调/语速微调）
        念评论正文「小鱼你好胖」—— 像不同的路人，热闹
     ③ **小鱼**（固定她的音色）
        念她的回应「你才胖」—— **只有这一段她动嘴**
           （①②不是她在说，嘴不该跟着动）

   ## 为什么必须三段分开合成
     三个声音是三个音色 ⇒ edge-tts 一次只认一个 `--voice`
     ⇒ 合成三次。而合成是**串行排队**的（`ttsChain`），所以一段约 0.5~1.5 秒。
     ⚠️ 而主人早就定了"同一时刻只念一条，新评论只飘不念"
        ⇒ 不会积压。这一段代码就是按那个前提写的，别改成"排队念多条"。

   ## 鱼的状态
     主人：「鱼为什么要静止？」—— 不停！她一切照常（呼吸/眨眼/小动作），
     只是 ①② 段**不动嘴**（那不是她在说）。她的嘴只跟 ③ 走。
   ══════════════════════════════════════════════════════════════════════ */

/** 候选随机音（必须与 lib/pet-tts.mjs 的 CN_VOICES 一致）。
 *  ⚠️ 这里写死一份是无奈的：页面是**普通脚本**，不能 import lib/*.mjs。
 *     两边不一致的话，会送出不存在的音色 ⇒ 后端 pickVoice 退回默认
 *     ⇒ 听着像"随机没生效"。所以加音色要**两边一起加**。 */
const DM_VOICES = [
  'zh-CN-XiaoxiaoNeural', 'zh-CN-XiaoyiNeural',
  'zh-CN-YunjianNeural', 'zh-CN-YunxiNeural', 'zh-CN-YunxiaNeural', 'zh-CN-YunyangNeural',
  // ⭐ 2026-11-23 主人：「把中文音色全加上」（与 lib/pet-tts.mjs 同步恢复）
  'zh-CN-liaoning-XiaobeiNeural', 'zh-CN-shaanxi-XiaoniNeural',
  'zh-HK-HiuGaaiNeural', 'zh-HK-HiuMaanNeural', 'zh-HK-WanLungNeural',
  'zh-TW-HsiaoChenNeural', 'zh-TW-HsiaoYuNeural', 'zh-TW-YunJheNeural',
]
/** 系统音：固定不变（播报"某某说"）。
 *  🔴 2026-10-27 主人：「系统提示音要女声」⇒ 晓晓（女·温暖·播音底子）。
 *  ⚠️ 必须跟 `lib/pet-tts.mjs` 的 SYSTEM_VOICE 一致（页面不能 import，只能抄）。 */
const SYSTEM_VOICE = 'zh-CN-XiaoxiaoNeural'

/** 排障计数：三段播报跑了多少次、失败几次 */
const spk3Stats = { ran: 0, ok: 0, fail: 0, lastErr: '' }

/**
 * 抽一个随机音 + 随机音调。
 * ⚠️ 要**排除小鱼自己的音色**（不然路人说话跟她一个声，分不出来）。
 *  ⚠️ 也要排除系统音（那个已经固定当播报员了）。
 */
function pickRandomVoice() {
  const pool = DM_VOICES.filter((v) => v !== voiceName && v !== SYSTEM_VOICE)
  const v = pool[Math.floor(Math.random() * pool.length)] || 'zh-CN-YunxiNeural'
  // 音调 ±12Hz、语速 ±15%（同一个人听感也会有点起伏，别每条一模一样）
  const pitch = `${Math.random() < 0.5 ? '-' : '+'}${Math.floor(4 + Math.random() * 9)}Hz`
  const rate = `${Math.random() < 0.5 ? '-' : '+'}${Math.floor(5 + Math.random() * 11)}%`
  return { voice: v, pitch, rate }
}

/**
 * 把多段 AudioBuffer 拼成一段（播放端只要一段）。
 *
 * 为什么要它：/pet/tts 现在**不再静默截断**（>300 字如实报错），
 * 而三段播报 / 重要信息播报这两条路的文本长度不受我们控制（观众评论、
 * 相声台词、播报正文都可能很长）⇒ 必须自己先切开、分别合成、再拼回一段，
 * 否则那两条路会突然"没声音"。
 *
 * ⚠️ AudioBuffer 是 Web Audio 的只读对象，拼接只能新建一个再 copy 通道数据。
 *    采样率不同就取第一段的（同一个音色同一台机器，实际不会不同）。
 */
function concatAudioBuffers(bufs) {
  const list = (Array.isArray(bufs) ? bufs : []).filter(Boolean)
  if (!list.length) return null
  if (list.length === 1) return list[0]
  const ac = ensureAudio()
  if (!ac || typeof ac.createBuffer !== 'function') return list[0]
  const channels = Math.max(...list.map((b) => b.numberOfChannels || 1))
  const total = list.reduce((n, b) => n + (b.length || 0), 0)
  if (!total) return list[0]
  const out = ac.createBuffer(channels, total, list[0].sampleRate)
  for (let c = 0; c < channels; c++) {
    const dst = out.getChannelData(c)
    let offset = 0
    for (const b of list) {
      const src = b.getChannelData(Math.min(c, (b.numberOfChannels || 1) - 1))
      dst.set(src, offset)
      offset += src.length
    }
  }
  return out
}

/**
 * 合成**一段**，返回解码好的音频（**不播放**）。
 *
 * 🔴🔴🔴 2026-10-27 主人：「衔接的速度你怎么设计的不能并行吗，
 *    在念语音的时候就能发送请求啊，你现在弄得看上去有点卡卡的感觉」
 *
 * ## 原来为什么卡（真因）
 *   `playOneSegment` 把"合成"和"播放"绑在一个 await 里：
 *     合成① (0.5~1.5s) → 播① (念完) → 空等150ms → 合成② → 播② → …
 *   ⇒ 三段 = 三次合成 + 三段播放**串起来等**。
 *     放第①段的那 1 秒里，第②段的合成请求**根本还没发**，
 *     所以每段之间都有一整段"静默等待"⇒ 听起来一顿一顿的。
 *
 * ## 现在：**合成并行，播放串行**
 *     一起把三段合成请求发出去（三个 fetch 并行）⇒ 合成只等最慢的那一段
 *     然后按顺序播（播是必须串行的，不然三个声音叠一起）
 *   ⇒ 只有"最慢那段合成"的等待，不再有三段累计。
 *   ⚠️ 播放必须串行：人不能同时说两句话。
 *   ⚠️ 合成失败的那段跳过（不阻塞别的段），最后按成功率返回值。
 *
 * @returns {Promise<AudioBuffer|null>}
 */
async function synthOneSegment(text, { voice, pitch, rate, strict = false }) {
  const t = String(text || '').trim()
  if (!t) return null
  /* ⭐ 2026-11-08：原来这里是 `t.slice(0, 200)` —— 超过 200 字的段会被**静默截断**，
   *   主人听到的是半句话。现在整段发，但**先切段**：
   *   后端 /pet/tts 每段上限 300 字（超了如实报错，不再偷偷砍），
   *   而这条路的文本长度不受我们控制（观众评论 / 相声台词 / 播报正文）。
   *   ⇒ 自己先切成 ≤70 字，分别合成（并行），再拼回一段。
   *   ⚠️ 复用 fetchVoiceAudio ⇒ 跟预取共享缓存，不重复请求。 */
  const opt = { voice: voice || voiceName, pitch, rate }
  const parts = splitSpeechParts(t)
  if (parts.length <= 1) {
    try {
      return await fetchVoiceAudio(t, opt)
    } catch (e) {
      if (e && e.message === 'no-api') return null
      throw e
    }
  }
  /* 多段：并行合成（合成可以并行，播放才必须串行） */
  const settled = await Promise.allSettled(parts.map((p) => fetchVoiceAudio(p, opt)))
  const bufs = settled.map((r) => (r.status === 'fulfilled' ? r.value : null)).filter(Boolean)
  if (!bufs.length) {
    const why = settled.find((r) => r.status === 'rejected')
    const msg = why && why.reason && why.reason.message
    if (msg === 'no-api') return null
    throw new Error(msg || '所有段都合成失败')
  }
  /* 通话台词不能“哪段失败就跳过哪段”—— 那样播放的是一句缺字的话。
     要么整句齐，要么报错让上层走“嗓子哑了”提示。 */
  if (strict && bufs.length !== parts.length) throw new Error('部分语音段合成失败')
  return concatAudioBuffers(bufs)
}

/**
 * 播放一段已经合成好的音频。**串行调**（一次一段）。
 * @returns {Promise<boolean>}
 */
function playDecodedSegment(audioBuf, audience) {
  if (!audioBuf) return Promise.resolve(false)
  const ac = ensureAudio()
  if (!ac) return Promise.resolve(false)
  const src = ac.createBufferSource()
  src.buffer = audioBuf
  src.connect(analyser)
  /* ⭐（B31）播报的音源也登记进 curVoiceSrc —— 面板试听前才能把它一起停掉。 */
  curVoiceSrc = src
  return new Promise((resolve) => {
    let done = false
    const fin = () => { if (!done) { done = true; if (curVoiceSrc === src) curVoiceSrc = null; resolve(true) } }
    src.onended = fin
    src.start(0)
    /* 默认只给主人听（三段播报/试听/播报正文都不进 CABLE）；
       只有显式 audience='doubao' 的通话台词才复制到 CABLE。 */
    if (audience === 'doubao') {
      try { if (typeof playVoiceToCable === 'function') playVoiceToCable(audioBuf) } catch { }
    }
    // 兜底：解码时长不准 / onended 不来（duration 不是有限数时按 0 算，别把 setTimeout 搞成 NaN）
    const durMs = Number.isFinite(Number(audioBuf.duration)) ? Math.max(0, Number(audioBuf.duration) * 1000) : 0
    setTimeout(fin, Math.round(durMs) + 800)
  })
}

/**
 * 合成并播放**一段**（旧接口，保留给"只要一段"的地方用）。
 * ⚠️ 三段播报**不要**用它 —— 那个要用并行的 synthOneSegment + playDecodedSegment。
 * @returns {Promise<boolean>} 真的播完了 = true
 */
async function playOneSegment(text, { voice, pitch, rate }) {
  const audioBuf = await synthOneSegment(text, { voice, pitch, rate })
  return await playDecodedSegment(audioBuf)
}

/**
 * 提前合成一句（**只填宿主缓存，不播**）。
 * ⭐ 2026-10-28 09:54 主人：「三个同时合成」——
 *   reply 事件一到就把她的 ③ 的合成请求发出去，跟 ①② 的合成/播放并行；
 *   等 ①② 播完轮到她时，pumpVoice 直接命中宿主缓存 ⇒ 0 合成等待。
 */
function prewarmTts(text, tune) {
  const t = String(text || '').trim()
  if (!t || !voiceOn) return
  /* ⭐ 2026-11-08：按段预热（原来整段 slice(0,200) 一次），并且走 fetchVoiceAudio
   *   ⇒ 解码好的 AudioBuffer 直接进缓存，轮到她时 0 合成等待、0 解码等待。 */
  const parts = splitSpeechParts(t)
  for (const p of (parts.length ? parts : [t])) {
    try { fetchVoiceAudio(p, voiceOptOf(tune)).catch(() => { /* 预热失败没关系，播放时还会再请求 */ }) } catch { /* 同上 */ }
  }
}

/** 通话开场白专用预热：必须和 speak() 用**同一套**切块规则，缓存 key 才对得上。
 *  ⚠️ 规则改了这里不改 ⇒ 预热的是另一批文本 ⇒ 缓存全 miss ⇒ 开场白又变成等好几秒。 */
function prewarmCallText(text) {
  const t = String(text || '').trim()
  if (!t || !voiceOn) return
  const tune = moodTune()
  /* 先走一拍情绪平滑，让预热和随后真正开口拿到同一个 voiceOpt（缓存 key 才对得上）。 */
  try { voiceOptOf(tune) } catch { }
  const opt = voiceOptOf(tune)
  const t0 = Date.now()
  for (const p of splitCallParts(t)) {
    try {
      synthOneSegment(p, { ...opt, strict: true })
        .then(() => {
          /* 留一行证据：预热真的合成好了没有、花了多久。后面「首声0ms」就是它的功劳。 */
          try {
            window.__petLog && window.__petLog(
              '预合成好：' + p.slice(0, 14) + ' (' + (Date.now() - t0) + 'ms)')
          } catch { }
        })
        .catch(() => { })
    } catch { }
  }
}

/**
 * ⭐ 2026-10-28 10:15 主人：「观众的气泡悬在头上两秒才开始说话」——
 *   评论一到就在后台把 ①② 两段声音做好（约 2.5 秒，这期间气泡还没出来），
 *   等 reply 事件到了、气泡悬上去的那一拍，直接命中缓存开口，不再空等。
 *   rv（随机音色/音调）必须先定好存下来，不然预热和播放抽到两个声音，缓存会错开。
 */
const threePartWarm = new Map()

function prewarmOneSegment(text, { voice, pitch, rate } = {}) {
  const t = String(text || '').trim()
  if (!t) return Promise.resolve()
  /* ⭐ 2026-11-08：去掉 slice(0,200)，走同一份缓存（预取和播放不会各请求一次）。 */
  return fetchVoiceAudio(t, { voice: voice || voiceName, pitch, rate })
    .then(() => undefined)
    .catch(() => undefined)
}

function prewarmThreePart(nick, content) {
  const n = String(nick || '').trim()
  const c = String(content || '').trim()
  if (!n || !c) return
  const key = `${n}\u0000${c}`
  if (threePartWarm.has(key)) return
  const rv = pickRandomVoice()
  const p = Promise.allSettled([
    prewarmOneSegment(`${n}说`, { voice: SYSTEM_VOICE }),
    prewarmOneSegment(c, rv),
  ])
  threePartWarm.set(key, { rv, p, at: Date.now() })
  /* 最多留 20 条，防止一直没人回把内存撑大 */
  if (threePartWarm.size > 20) {
    const oldest = [...threePartWarm.entries()].sort((a, b) => a[1].at - b[1].at)[0]
    if (oldest) threePartWarm.delete(oldest[0])
  }
}

function takeThreePartWarm(nick, content) {
  const key = `${String(nick || '').trim()}\u0000${String(content || '').trim()}`
  const v = threePartWarm.get(key)
  if (v) threePartWarm.delete(key)
  return v || null
}

/**
 * 三段播报：系统音「某某说」→ 随机音「评论正文」→ 小鱼「她的回应」。
 *
 * @param {{nick:string, content:string, echo?:boolean,
 *          rv?:{voice:string,pitch?:string,rate?:string},
 *          onReady?:Function}} o
 *   rv      = 预先准备好的随机音色/音调（跟 prewarmThreePart 共用，保证缓存命中）
 *   onReady = 两段音频**合成完、马上要开口**的那一拍（这里才把观众气泡悬上去）
 * @returns {Promise<boolean>}
 */
async function speakThreePart(o) {
  const nick = String(o.nick || '').trim()
  const content = String(o.content || '').trim()
  const echo = Boolean(o.echo)
  /* 没有昵称 / 没内容 ⇒ 退回"不播报"（调用方自己决定要不要走这条路）。
     ⚠️ 空昵称不念「说」—— "说：小鱼你好胖"听着像鬼说话。 */
  if (!nick || !content) return false

  spk3Stats.ran++
  const t0 = Date.now()
  try {
    /* ══════════════════════════════════════════════════════════════
       ⭐ 2026-10-27 主人：「不能并行吗，在念语音的时候就能发送请求啊」
       ⇒ **两个合成请求同时发**，合成时间只等最慢的那段。
       原来是一段一段来（合成①→播①→合成②→播②），
       播放那几秒里下一段请求还没发出去 ⇒ 听起来一顿一顿。

       ⚠️ 播放必须串行（人不能同时说两句话），但**合成可以并行**。
       ⚠️ 用 allSettled 而不是 all：某一段合成失败不能拖垮另一段
          （原来 try/catch 一刀切，① 失败 ② 也不播了）。
       ══════════════════════════════════════════════════════════════ */
    const rv = (o.rv && o.rv.voice) ? o.rv : pickRandomVoice()
    const [r1, r2] = await Promise.allSettled([
      synthOneSegment(`${nick}说`, { voice: SYSTEM_VOICE }),
      synthOneSegment(content, rv),
    ])
    const seg1 = r1.status === 'fulfilled' ? r1.value : null
    const seg2 = r2.status === 'fulfilled' ? r2.value : null
    /* 两段都失败 ⇒ 真失败（返回 false，调用方退回只冒气泡） */
    if (!seg1 && !seg2) {
      const why = (r1.status === 'rejected' && r1.reason?.message)
        || (r2.status === 'rejected' && r2.reason?.message) || '两段都没合成出来'
      throw new Error(String(why).slice(0, 120))
    }
    const synthMs = Date.now() - t0
    /* ⭐ 2026-10-28 10:15：音频已经合成完、马上开播 —— 这时候才让观众气泡出现，
       气泡一悬上去就开口，不会空等。 */
    try { if (typeof o.onReady === 'function') o.onReady() } catch { }

    /* 按顺序播：① 系统音「某某说」→ 小缝 → ② 随机音「评论正文」 */
    if (seg1) await playDecodedSegment(seg1)
    /* 两段之间留一点点缝，不然两个声音粘在一起分不出来。
       ⚠️ 150ms 是耳朵刚好能听出"换人了"的长度，再长就显拖。 */
    if (seg1 && seg2) await new Promise((r) => setTimeout(r, 150))
    if (seg2) await playDecodedSegment(seg2)

    /* ③ 小鱼：她自己的回应 —— 由调用方负责（走 sayIt，那条路会出声）。
       ⇒ 这里只负责 ①② 两段。 */
    spk3Stats.ok++
    spk3Stats.lastSynthMs = synthMs
    void echo
    return true
  } catch (e) {
    spk3Stats.fail++
    spk3Stats.lastErr = String(e?.message || e).slice(0, 120)
    try { window.__petLog && window.__petLog('三段播报失败：' + spk3Stats.lastErr) } catch { }
    /* 失败 ⇒ 返回 false，调用方退回"只冒气泡不出声"（不能让她哑掉） */
    return false
  }
}

/** 排障口子：window.__spk3Stats() */
window.__spk3Stats = () => ({ ...spk3Stats, systemVoice: SYSTEM_VOICE, voicePool: DM_VOICES.length })

/* ══════════════════════════════════════════════════════════════════════════
   pumpVoice —— 语音流水线（2026-11-08 重做）
   ──────────────────────────────────────────────────────────────────────────
   主人：「现在聊天的语音合成有点慢啊，一大段文字你是怎么处理的？」

   ## 改之前
     一次取一整句 → 整句合成（2~8 秒）→ 播完 → 再取下一句。
     播第 1 句的那几秒里，第 2 句的合成请求**还没发出去** ⇒ 每段之间都是一段静默空等，
     而且整段话要等最慢的那一次合成才能开口。

   ## 现在：**边播边合成**
     ① 取队首一段，立即请求（命中缓存就 0 等待）
     ② 音频一到就播；**开播的同时**预取后两段（prefetchVoice）
     ③ 播完接着下一段 —— 那时后两段通常已经合成好了 ⇒ 段间几乎无缝
     ④ `voiceSession` 变了（主人又发了一句）⇒ 本轮作废，立刻停、不拖尾

   ⚠️ 播放必须串行（人不能同时说两句话），但**合成可以并行** —— 这条别改回去。
   ⚠️ 这里**不许**再出现 `text.slice(0, 200)`（那正是"长回复没声音"的根因）。
   ══════════════════════════════════════════════════════════════════════════ */
async function pumpVoice() {
  /* speechBusy 在文件后段声明；单测只抠这个函数时它是 undefined，不能裸引用。 */
  if (voiceBusy || (typeof speechBusy !== 'undefined' && speechBusy) || !voiceQueue.length) return
  /* 豆包正在说：软 duck 期间先不开口，等 LISTENING 再接着播。 */
  if (typeof callDuckPending !== 'undefined' && callDuckPending) return
  voiceBusy = true
  voiceBusySince = Date.now()
  /* fetch 10s + decode 4s 都有硬上限；看门狗预算必须比它们宽，否则会把“正在走的超时”
     提前掐掉，又变成“不知道卡在哪”。18 秒只是最后一道保险。 */
  voiceBusyMaxMs = 18000
  voiceStats.stage = 'fetch'
  voiceStats.stageSince = Date.now()
  const pumpId = ++voicePumpId
  const abortTick = (typeof callAbortTick !== 'undefined') ? callAbortTick : 0
  const item = voiceQueue.shift()
  const isObj = item && typeof item === 'object'
  const text = String(isObj ? item.text : item || '')
  const tune = isObj ? item.tune : null
  const sid = isObj ? item.sessionId : voiceSession
  /* 只有明确给豆包的台词才允许进 CABLE；没标的一律只给主人听。 */
  const audience = isObj && item.audience === 'doubao' ? 'doubao' : 'user'
  /* 通话句不因为 session 变化被静默丢掉：放回队首，等这一轮恢复后再播。
     ⚠️ 豆包插话（callAbortTick 变了）时**不放回** —— 那一句按规矩作废。 */
  const requeueCallItem = () => {
    if (audience !== 'doubao' || !isObj || (typeof voiceCallMode !== 'undefined' && !voiceCallMode)) return
    if (typeof callAbortTick !== 'undefined' && callAbortTick !== abortTick) return
    voiceQueue.unshift({ ...item, sessionId: voiceSession })
    try { window.__petLog && window.__petLog('callLine 重排队（session 变了，不丢）: ' + text.slice(0, 16)) } catch { }
  }
  /* ⭐ 2026-10-28：这一句播完时，把「嘴跟着声音张到多大」写进 trace。
     主人问「碎碎念的嘴巴跟语音一起动了吗」——看这一行就够，不用猜。 */
  voiceStats.curPeak = 0
  let playedMs = 0
  try {
    /* 这一轮已经作废（新的一句话把它顶掉了）⇒ 普通段直接丢；通话句放回队首。 */
    if (sid !== voiceSession) { requeueCallItem(); return }
    /* 软 duck 在合成期间发生：这一句还没出声，先放回去等 LISTENING。 */
    if (typeof callDuckPending !== 'undefined' && callDuckPending) { requeueCallItem(); return }
    const voiceOpt = voiceOptOf(tune)
    /* 通话台词：内部按逗号并行合成，但**拼成一整段再播** —— 中间不留缝，
       豆包才不会把缝当成"她说完了"（见 splitCallParts 注释）。 */
    const audioBuf = audience === 'doubao'
      ? await synthOneSegment(text, { ...voiceOpt, strict: true })
      : await fetchVoiceAudio(text, voiceOpt)
    if (!audioBuf) throw new Error('empty-audio')
    /* 合成期间主人又发了一句 ⇒ 普通段不要了；通话句放回队首不丢。 */
    if (sid !== voiceSession) { requeueCallItem(); return }
    /* 合成期间豆包开口 ⇒ 先不播，等 LISTENING 再继续。 */
    if (typeof callDuckPending !== 'undefined' && callDuckPending) { requeueCallItem(); return }
    const ac = ensureAudio()
    if (!ac) throw new Error('no-audiocontext')
    voiceStats.stage = 'play'
    voiceStats.stageSince = Date.now()
    // ⚠️ 关键：源必须经 analyser 再到扬声器，否则 readRms 恒为 0（嘴不动）
    const src = ac.createBufferSource()
    src.buffer = audioBuf
    src.connect(analyser)
    curVoiceSrc = src
    /* 通话块：记下"正在播什么、从哪一秒开始"，豆包插话时靠它算这一句已经念了多久。 */
    if (audience === 'doubao') {
      curCallBuf = audioBuf
      curCallText = text
      curCallTune = tune
      curCallStartAt = Date.now()
    }
    voiceStats.played++
    voiceStats.lastMs = Math.round(Math.max(0, Number(audioBuf.duration)) * 1000)
    voiceBusyMaxMs = Math.max(12000, voiceStats.lastMs + 3000)
    playedMs = voiceStats.lastMs
    /* 第一声到底等了多久（从这句话进来算起）—— 验收就靠这个数。 */
    if (!voiceStats.firstSoundMs) {
      voiceStats.firstSoundMs = Math.max(0, Date.now() - voiceSessionStartAt)
    }
    // 口型窗口先按音频真实时长开出来：即使 analyser 读不到（极端降级），
    // 嘴也至少会在这段时间里动，不会"哑着不出声也不动嘴"
    talkUntil = Math.max(talkUntil, Date.now() + voiceStats.lastMs + 400)
    /* 🔴 这就是"边播边合成"的那一拍：开口的瞬间把后两段的请求发出去。
       放在 src.start() **之前**（同一 tick），这样请求和播放真正并行。 */
    try { prefetchVoice(2) } catch { /* 预取失败不影响这一段 */ }
    await new Promise((resolve) => {
      src.onended = resolve
      src.start(0)
      /* 🔴 只有 audience='doubao' 才复制到 CABLE Input。
         普通聊天/碎碎念/礼物/三段播报永远不进豆包的耳朵。 */
      if (audience === 'doubao') {
        try { if (typeof playVoiceToCable === 'function') playVoiceToCable(audioBuf) } catch { }
        try { window.__petLog && window.__petLog('cable: ' + text.slice(0, 20)) } catch { }
      }
      // 兜底：解码出来的时长可能不准，超时也放行（duration 非有限数时按 0 算）
      const durMs = Number.isFinite(Number(audioBuf.duration))
        ? Math.max(0, Number(audioBuf.duration) * 1000) : 0
      setTimeout(resolve, Math.round(durMs) + 800)
    })
  } catch (e) {
    console.warn('[voice]', e && e.message || e)
    voiceStats.fails++
    try { voiceStats.lastError = String((e && e.message) || e).slice(0, 120) } catch { }
    /* 合成失败：只剩口型。但要**明说**一次，别让主人以为她哑了。
       ⚠️ 同一轮只说一次（第一段失败时说），不然长回复会连弹好几条。 */
    if (!voiceStats.warned && sid === voiceSession) {
      voiceStats.warned = true
      try { bubble('嗓子哑了…（语音没合成出来）', 3000, PRIO.hint) } catch { /* 气泡失败不影响后续 */ }
      setTimeout(() => { voiceStats.warned = false }, 8000)
    }
  } finally {
    /* ⚠️ 只有"我还是最新那一代泵"才允许收尾。
       被打断时旧泵还卡在 await 里，它醒来后不许把新一代的 voiceBusy 清掉，
       也不许再叫一次 pumpVoice（否则两段语音同时响 —— 主人最烦的叠音）。 */
    if (pumpId !== voicePumpId) return
    voiceBusy = false
    voiceBusySince = 0
    voiceBusyMaxMs = 18000
    voiceStats.stage = 'idle'
    voiceStats.stageSince = 0
    curVoiceSrc = null
    curCallBuf = null
    curCallText = ''
    curCallTune = null
    curCallStartAt = 0
    /* ⭐ 2026-10-28：一行证据 —— 这句真放出来了没有、放了多久、嘴跟着张到多大。
       嘴峰值 ≈0 ⇒ 音频没进 analyser / 没开语音；>0.15 ⇒ 肉眼能看见嘴在开合。 */
    if (playedMs) {
      try {
        window.__petLog && window.__petLog(
          `语音播完：${text.slice(0, 12)} ${playedMs}ms 嘴峰值=${voiceStats.curPeak}`
          + ` 段${voiceStats.chunkCount || 1} 首声${voiceStats.firstSoundMs || 0}ms`)
      } catch { }
    }
    /* 豆包正在说：先不往下念，等它说完（resumeFromDuck 会把泵再叫起来）。 */
    if (typeof callDuckPending !== 'undefined' && callDuckPending) {
      try { window.__petLog && window.__petLog('callDuck：豆包在说，暂停，待播 ' + voiceQueue.length + ' 段') } catch { }
      return
    }
    // 接着念下一段（队列空了就停在 rmsData≈0，嘴自然合上）
    if (voiceQueue.length) pumpVoice()
  }
}

/* 看门狗（**最后一道保险**，不是根因修复）：
   ① voiceBusy —— 页面语音泵；真正的超时在 fetchVoiceAudio 里（10s/4s），这里 18s 兜底。
   ② speechBusy —— 系统播报闸；以前完全没有看门狗，它一卡住 pumpVoice 连启动都启动不了，
      而 __voiceStats().busy 还是 false，最难查。30s 兜底 + 世代号防止旧轮醒来再播。
   只影响页面语音，不改变正常播放时序。 */
setInterval(() => {
  const now = Date.now()
  if (voiceBusy && voiceBusySince) {
    const limit = Math.max(18000, Number(voiceBusyMaxMs) || 18000)
    if (now - voiceBusySince >= limit) {
      try {
        window.__petLog && window.__petLog(
          `语音看门狗：强制释放卡住的播放（stage=${voiceStats.stage || '?'} `
          + `卡了${Math.round((now - voiceBusySince) / 1000)}s lastError=${voiceStats.lastError || '-'}）`)
      } catch { }
      try { voiceSession++ } catch { }
      try { if (curVoiceSrc) { curVoiceSrc.onended = null; curVoiceSrc.stop() } } catch { }
      curVoiceSrc = null
      try { stopVoiceToCable() } catch { }
      voiceBusy = false
      voiceBusySince = 0
      voiceBusyMaxMs = 18000
      voiceStats.stage = 'idle'
      voiceStats.stageSince = 0
      if (voiceQueue.length) { try { pumpVoice() } catch { } }
    }
  }
  if (speechBusy && speechBusySince) {
    const limit = Math.max(30000, Number(speechBusyMaxMs) || 30000)
    if (now - speechBusySince >= limit) {
      try {
        window.__petLog && window.__petLog(
          `语音看门狗：强制释放卡住的系统播报（speechBusy 卡了${Math.round((now - speechBusySince) / 1000)}s）`)
      } catch { }
      /* ⭐ 2026-11-16：超时放弃的这一条**必须补 drop-ack**。
       *   以前这里只 speechSession++，在途那一轮醒来直接 return、跳过 ack
       *   ⇒ 宿主 60 秒租约到期把它放回队列 ⇒ 同一条话过一分钟又念一遍
       *   （主人听到的"语音是几分钟前的"就是这么攒出来的）。 */
      try { if (speechInflightId) { void ackSpeechDropped(speechInflightId) } } catch { }
      speechInflightId = 0
      try { speechSession++ } catch { }
      speechBusy = false
      speechBusySince = 0
      speechBusyMaxMs = 30000
      try { spk3Busy = false } catch { }
      try { speechPollSeq++ } catch { }
      try { speechPolling = false } catch { }
      try { stopVoiceToCable() } catch { }
      if (voiceQueue.length) { try { pumpVoice() } catch { } }
    }
  }
}, 1000)

/* ── 本地操作的静默期（u）──────────────────────────────────────────
   🔴🔴 2026-10-25 深夜 一个踩了两次的坑，必须记下来：

   状态同步是**双向**的：页面读 pet-window-state.json 回灌 + 页面写 pet-cmd.json
   让 keeper 改配置。而 keeper 是 10 秒一拍、状态文件也是它写的 ⇒ 主人刚点完，
   页面本地生效了，**2 秒后那个 2 秒轮询读到的是还没更新的旧值，一把按回去**。

   弹幕踩过一次（"开了又自己关掉"），语音又踩了一次（实测：
   `setVoice(true)` 之后 2 秒 `on:false`，连 rms 都读不到了，看着像"嘴型驱动坏了"，
   其实是 voiceOn 被扳回 false，驱动那段根本没跑）。
   ⚠️ 诊断时**不要**被这种"看起来是功能坏了"骗了 —— 先查开关是不是被回灌顶掉。

   ⇒ 所有"主人亲手改的开关"进静默期：期间不接受状态文件回灌，
     过了静默期再跟文件对齐（那时 keeper 已经写完，两边一致）。 */
const LOCAL_GRACE_MS = 20_000
const localChangedAt = { voice: 0, chatViaDanmaku: 0, presetDm: 0, danmakuForm: 0 }
window.__voiceStats = () => ({
  ...voiceStats,
  on: voiceOn,
  name: voiceName,
  queued: voiceQueue.length,
  busy: voiceBusy,
  /* ⭐ 2026-11-14：第二道闸也要看得见 —— 17:10 卡死时 busy 是 false，就是漏了这两个数。 */
  speech: speechBusy,
  speechBusyMs: speechBusySince ? Math.max(0, Date.now() - speechBusySince) : 0,
  ctx: audioCtx ? audioCtx.state : 'none',
  cable: audioCtxCable ? { state: audioCtxCable.state, sink: audioCtxCable.sinkId } : null,
  call: voiceCallMode,
  callDuck: Boolean(callDuckPending),
  rms: Math.round(rmsData * 1000) / 1000,
  mouthNow: cur ? Math.round(Number(cur.mouthOpen) * 100) / 100 : 0,
  talkOn: Date.now() < talkUntil,
  envPeak: voiceStats.envPeak,
})

/* 语音可观测计数：主人问"语音到底出没出声"，用数字答。
   window.__voiceStats() 给探针读（真实播放次数 / 字节数 / 时长 / RMS 峰值）。
   ⭐ 2026-10-28 加 curPeak：**这一句**播的时候嘴张到多大（每句清零）——
      主人问「碎碎念的嘴巴会不会跟语音一起动」时，trace 里一行就能看出来，
      不用再靠猜（envPeak 是整个会话的累计峰值，说明不了单句）。
   ⭐ 2026-11-08 语音提速的四个数（验收就靠它们，别再靠"感觉快了"）：
      firstSoundMs  这一轮从"她要开口"到**第一声**出来的毫秒数（目标 ≤1000）
      chunkCount    这一轮切了几段
      cacheHits     有几段命中了本地解码缓存（命中 = 0 合成等待）
      warned        合成失败是否已经提示过（同一轮只说一次） */
const voiceStats = {
  played: 0, fails: 0, lastBytes: 0, lastMs: 0, rmsPeak: 0, envPeak: 0, curPeak: 0,
  firstSoundMs: 0, chunkCount: 0, cacheHits: 0, sessionId: 0, warned: false,
  /* 2026-11-20 隔离验收：只有真的往 CABLE Input 送过音频才 +1。 */
  cableSent: 0,
  /* ⭐ 2026-11-29：送豆包那一路压掉了多少毫秒静音（逗号处的空档），验收看这个数。 */
  cableTrimMs: 0,
  /* ⭐ 2026-11-14：卡死排查三件套 —— 卡在哪一步、卡了多久、最后一条错误。
     以后主人问“为什么又卡了”，看这三个字段就能定位，不用再猜。 */
  stage: 'idle', stageSince: 0, lastError: '', fetchMs: 0,
}

/** 开关语音（按钮条 🔊 / 右键菜单 / 状态文件都会走这里） */
function setVoice(on, fromState) {
  voiceOn = Boolean(on)
  state.cfg = state.cfg || {}
  state.cfg.voice = voiceOn
  const btn = document.querySelector('#toolbar .tb[data-act="voice"]')
  if (btn) btn.classList.toggle('on', voiceOn)
  if (fromState) return voiceOn
  // 主人亲手改的：进静默期，别被 2 秒轮询的旧值顶回去（见 localChangedAt 注释）
  localChangedAt.voice = Date.now()
  cmdWrite({ voice: voiceOn })
  const voiceLine = voiceOn ? '开嗓啦～鱼会出声了' : '闭嘴模式…只动嘴不出声'
  bubble(voiceLine, 3200, PRIO.hint)
  if (voiceOn) {
    ensureAudio()
    /* 出声和头顶气泡必须是同一句（主人规矩：只要出声，头上一定有字）。 */
    speak(voiceLine)
  }
  return voiceOn
}

const smooth = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t) }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

async function loadPsd(url) {
  const buf = await (await fetch(url)).arrayBuffer()
  // ag-psd 的 UMD 全局是 window.agPsd，读法 = readPsd(buffer, { useImageData: true })
  // （rigger 注释写明「useImageData mode」——要 imageData 而不是 canvas）
  const psd = await window.agPsd.readPsd(buf, { useImageData: true, skipThumbnail: true, skipLayerImageData: false })
  // 🔴 GenericParts 导出的是 {width,height,b64}，必须用 .get(k) 解码成 {width,height,data}
  const G = window.GenericParts
  const rig = window.Rigger.buildRig(psd, {
    generic: {
      eyeL: G.get('eyeL'), eyeR: G.get('eyeR'), mouth: G.get('mouth'),
    },
  })
  return rig
}

function prepareLayers(rig) {
  const prepared = []
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  try {
  for (const Lr of rig.layers) {
    const L = Object.assign({ visible: true, opacity: 1 }, Lr, { id: `${Lr.z}:${Lr.name}` })
    const cell = (L.phys ? 30 : 42) * Math.max(0.6, rig.canvas.w / 768)
    const { nx, ny } = RT.meshSize(L.w, L.h, cell), nv = (nx + 1) * (ny + 1)
    const base = new Float32Array(nv * 2), uv = new Float32Array(nv * 2)
    let k = 0
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      base[k] = L.x + L.w * i / nx; base[k + 1] = L.y + L.h * j / ny
      uv[k] = i / nx; uv[k + 1] = j / ny; k += 2
    }
    const idx = new Uint16Array(nx * ny * 6); let q = 0
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1
      idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = b; idx[q++] = d; idx[q++] = c
    }
    L.base = base; L.cur = new Float32Array(base)
    L.bn = window.Rigger.baseName(L.name.replace(/_(l|r)$/, ''))
    // 发束弹簧（app.js 同款：stiff 根硬 + soft 梢软）
    if (L.strands && L.strands.length) {
      const S = L.strands, nS = S.length
      let spacing = 120
      if (nS > 1) { const ds = []; for (let s = 1; s < nS; s++) ds.push(S[s].x - S[s - 1].x); ds.sort((a, b) => a - b); spacing = ds[ds.length >> 1] }
      const sig = Math.max(1, spacing * 0.6)
      L.sw = new Float32Array(nv * nS); L.su = new Float32Array(nv)
      L.spr = S.map((s, i) => ({ stiff: { x: 0, v: 0, dx: 0 }, soft: { x: 0, v: 0, dx: 0 }, phase: i * 1.37 + L.z }))
      for (let v = 0; v < nv; v++) {
        const x = base[v * 2], y = base[v * 2 + 1]; let tot = 0
        for (let s = 0; s < nS; s++) { const w = Math.exp(-Math.pow((x - S[s].x) / sig, 2)); L.sw[v * nS + s] = w; tot += w }
        let rY = 0, tY = 0
        if (tot > 1e-6) { for (let s = 0; s < nS; s++) { L.sw[v * nS + s] /= tot; rY += L.sw[v * nS + s] * S[s].rootY; tY += L.sw[v * nS + s] * S[s].tipY } }
        else { L.sw[v * nS] = 1; rY = S[0].rootY; tY = S[0].tipY }
        L.su[v] = Math.abs(y - rY) / Math.max(1, tY - rY)
      }
    }
    // 🔴 upload 的 image 必须是 ImageData（app.js 同款）——L.img.data 是裸 TypedArray
    const image = (typeof ImageData !== 'undefined') ? new ImageData(L.img.data, L.img.width, L.img.height) : L.img
    renderer.upload(L, { positions: L.cur, uvs: uv, indices: idx, image })
    prepared.push(L)
    }
  } catch (e) {
    /* ⭐（B32）半途失败把已上传的层释放干净，别留 GPU 孤儿（原版 app.js 同款）。 */
    try { for (const L of prepared) renderer.dispose(L) } catch { }
    throw e
  }
  return prepared
}

/* ⭐（B22）rig 热应用：Studio 存完（状态文件指纹变了），
 *  不重启窗口、不换形象，锚点/图层/待机姿态立刻生效。 */
function applySkinRigLive() {
  const sig = skinRig ? JSON.stringify([skinRig.anchors, skinRig.layers, skinRig.params]) : ''
  if (sig === appliedRigSig) return
  appliedRigSig = sig
  if (!state.loaded || !currentRig || !layers.length) return
  applySkinLayerSettings()
  applyAnchors(currentRig)
  const base = Object.assign({}, P_DEFAULTS, (skinRig && skinRig.params) || {})
  cur = Object.assign({}, base); T = Object.assign({}, base)
}

/* ⭐（B7）Studio 里的图层显隐/透明度/深度 —— 桌宠本体照做（按层名匹配）。 */
function applySkinLayerSettings() {
  const set = skinRig && Array.isArray(skinRig.layers) ? skinRig.layers : []
  if (!set.length) return
  for (const L of layers) {
    const s = set.find((x) => x && x.name === L.name)
    if (!s) continue
    L.visible = s.visible !== false
    L.opacity = clamp(Number(s.opacity), 0, 1)
    /*（B33）depth=0 是合法值，不能用 || 回退旧值。 */
    const d = Number(s.depth)
    if (Number.isFinite(d)) L.depth = clamp(d, -10, 10)
  }
  /* ⭐（B28）图层顺序也照 rig 排 —— 渲染顺序 = 绘制顺序，Studio 里的 ↑↓ 在桌宠上同样成立。
   *  rig 里没登记的层保持原相对位置，不会被挤到最后。
   *  🔴 2026-11-07 修：原来直接拿 `order` 和**原始下标**混着比大小 ——
   *    只要 rig 没覆盖全部图层（老 rig / 新加层），没登记的层就会被整体挤到
   *    最前或最后，层级看着像"衣服跑到脖子前面"。现在改成：
   *    只把**登记过的层**按 order 重排，填回它们原来的槽位；没登记的层原地不动。 */
  const om = new Map()
  for (const s of set) if (s && s.name && Number.isFinite(Number(s.order))) om.set(s.name, Number(s.order))
  if (om.size) {
    const slots = []
    for (let i = 0; i < layers.length; i++) if (om.has(layers[i].name)) slots.push(i)
    if (slots.length > 1) {
      const seq = slots.map((i) => layers[i]).sort((a, b) => om.get(a.name) - om.get(b.name))
      slots.forEach((slot, k) => { layers[slot] = seq[k] })
    }
  }
}

function applyAnchors(rig) {
  anchors = JSON.parse(JSON.stringify(rig.anchors))
  /* ⭐（B7）Studio 的锚点偏移叠加 —— 字段映射跟 Anime2.5DRig app.js 完全同一套：
   *  face.cx/cy、eyeL/R.icx/icy、eyeL/RClose.closeY、mouth.cx/x0/x1 + cy/y0/y1、
   *  neckPivot.cx/cy、CHEST（脖子先挪，胸口在脖子基础上再挪）。 */
  const src = (skinRig && skinRig.anchors) || {}
  const o = (k) => (src[k] || {})
  if (anchors.face) { anchors.face.cx += o('face').dx || 0; anchors.face.cy += o('face').dy || 0 }
  for (const s of ['L', 'R']) {
    const e = anchors['eye' + s]
    if (e) { e.icx += o('eye' + s).dx || 0; e.icy += o('eye' + s).dy || 0 }
    const c = anchors['eye' + s + 'Close']
    if (c) c.closeY += o('eye' + s + 'Close').dy || 0
  }
  if (anchors.mouth) {
    const m = o('mouth')
    for (const k of ['cx', 'x0', 'x1']) anchors.mouth[k] += m.dx || 0
    for (const k of ['cy', 'y0', 'y1']) anchors.mouth[k] += m.dy || 0
  }
  if (anchors.neckPivot) { anchors.neckPivot.cx += o('neck').dx || 0; anchors.neckPivot.cy += o('neck').dy || 0 }
  FS = anchors.faceScale; NP = anchors.neckPivot; BP = anchors.bodyPivot
  FC = { x: anchors.face.cx, y: anchors.face.cy }
  const fh = anchors.face.y1 - anchors.face.y0
  const ch = o('chest')
  CHEST = { cx: NP.cx + (ch.dx || 0), cy: anchors.neckBottom + fh * 0.60 + (ch.dy || 0), rx: Math.max(1, (anchors.face.x1 - anchors.face.x0) * 0.60), ry: Math.max(1, fh * 0.45) }
}

function updateSprings(e, t, dt, wind) {
  const headDX = (e.angleX * 14 + e.angleZ * 0.07 * (NP.cy - FC.y)) * FS
  const bodyDX = e.body * 0.028 * (BP.cy - NP.cy) * 0.35 + e.angleX * 14 * 0.16 * FS
  for (const L of layers) {
    if (!L.spr) continue
    const base = L.group === 'head' ? headDX : bodyDX, windScale = (L.phys === 'sway' && L.group !== 'head') ? 2.5 : 1
    for (const sp of L.spr) {
      const w = wind ? (1.8 * Math.sin(t * 0.8 + sp.phase) + 1.0 * Math.sin(t * 1.9 + sp.phase * 2.3)) * windScale : 0
      const txv = base + w * FS
      RT.spring(sp.stiff, txv, 70, 9, dt); sp.stiff.dx = -(sp.stiff.x - txv) * 2.2
      RT.spring(sp.soft, txv, 16, 1.3, dt); sp.soft.dx = -(sp.soft.x - txv) * 3.0
    }
  }
  const bustTgt = (e.breath * 3.0 - e.angleY * 6.0 + e.body * 4.0) * FS
  RT.spring(bounce, bustTgt, 140, 4.2, dt); bounce.dy = -(bounce.x - bustTgt) * 3.0
}

/* deform —— app.js 原版简化移植（眼/嘴/眉/发/呼吸/视差/Q弹全保留） */
const FRONTISH = { 'front hair': 1, 'side hair': 1, 'ahoge': 1 }
function deform(L, e) {
  const b = L.base, o = L.cur, n = b.length
  const isHead = L.group === 'head'
  const az = e.angleZ * 0.07, cz = Math.cos(az), sz = Math.sin(az)
  const ab = e.body * 0.028, cb = Math.cos(ab), sb = Math.sin(ab)
  const eyeSide = L.side, EA = eyeSide === 'L' ? anchors.eyeL : (eyeSide === 'R' ? anchors.eyeR : null)
  const vOpen = eyeSide === 'L' ? e.eyeOpenL : e.eyeOpenR
  const mo = e.mouthOpen, mHalfW = (anchors.mouth.x1 - anchors.mouth.x0) / 2
  const nS = L.strands ? L.strands.length : 0
  const bcx = L.x + L.w / 2, bcy = L.y + L.h / 2
  const kind = L.phys === 'sway' ? 'acc' : FRONTISH[L.bn] ? 'fh' : 'bh'
  const physOn = nS && L.su
  const ampK = kind === 'acc' ? e.accAmp * 1.4 : kind === 'fh' ? e.fhAmp : e.physAmp
  const softK = kind === 'acc' ? 0.8 : kind === 'fh' ? e.fhSoft : e.soft
  const powA = kind === 'acc' ? 1.2 : kind === 'fh' ? 1.8 : 2.1
  for (let k = 0; k < n; k += 2) {
    let x = b[k], y = b[k + 1]
    const vi = k >> 1
    if (EA && (L.bn === 'eye_close' || L.bn === 'eye_close2')) {
      const sE = eyeSide === 'L' ? e.eyeScaleL : e.eyeScaleR
      if (sE !== 1) { const cxE = (EA.x0 + EA.x1) / 2, cyE = (EA.y0 + EA.y1) / 2; x = cxE + (x - cxE) * sE; y = cyE + (y - cyE) * sE }
    }
    if (L.bn === 'mouth_open' || L.bn === 'mouth_close') {
      const sM = e.mouthScale
      if (sM !== 1) { x = anchors.mouth.cx + (x - anchors.mouth.cx) * sM; y = anchors.mouth.cy + (y - anchors.mouth.cy) * sM }
    }
    if (L.fade === 'eyeOpen' && EA) {
      if (L.bn === 'irides') {
        const isc = e.irisScale, ibx = e.irisBounceX || 1, iby = e.irisBounceY || 1
        x = EA.icx + (x - EA.icx) * isc * ibx; y = EA.icy + (y - EA.icy) * isc * iby
        x += e.eyeX * 11 * FS; y += e.eyeY * 6 * FS
        const tl = smooth((0.32 - vOpen) / 0.32)
        y = EA.closeY + (y - EA.closeY) * (1 - 0.80 * tl)
      } else {
        y = EA.closeY + (y - EA.closeY) * (1 - 0.85 * (1 - vOpen))
      }
    }
    if ((L.fade === 'eyeClose' || L.fade === 'eyeClose2') && EA) {
      y -= vOpen * 3; y += e.eyeCY * 14 * FS
      const thE = e.eyeCAng * 0.3 * (eyeSide === 'L' ? 1 : -1)
      if (thE) { const ct = Math.cos(thE), st = Math.sin(thE), rx = x - bcx, ry = y - bcy; x = bcx + rx * ct - ry * st; y = bcy + rx * st + ry * ct }
    }
    if (L.bn === 'eyebrow') {
      y += -e.brow * 9 * FS
      const th = (eyeSide === 'L' ? e.browAngL + e.browAngSym : e.browAngR - e.browAngSym) * 0.30
      if (th) { const ct = Math.cos(th), st = Math.sin(th), rx = x - bcx, ry = y - bcy; x = bcx + rx * ct - ry * st; y = bcy + rx * st + ry * ct }
    }
    /* 🔴🔴 2026-11-10 真机抓到的真 bug（截图 + 逐层 alpha + 实测位移算出来的）：
     *   `mouthForm`（嘴角上扬/下撇）**只挂在 mouth_open 那一层上**，
     *   而 mouth_open 在静止时 alpha = 0（实测：mouth_open: 0 / mouth_close: 1）。
     *   ⇒ 她的静息嘴形是 PSD 里画死的一张小笑脸，**永远不会**变成下撇，
     *     "难过"只能靠眼睛表达 —— 这就是我截图看到"四张脸都在笑"的原因。
     *
     *   ✅ 修法一：mouthForm 同时驱动 mouth_close（静息嘴）。
     *   ✅ 修法二（幅度）：原来 `* 6 * FS` 配 `(q - 0.35)` 在嘴角处只剩
     *      6 × 0.976 × 0.508 ≈ **2px** 位移 —— 74px 宽的嘴上看不出任何变化。
     *      实测：sad(-0.62) 和 happy(+0.72) 的嘴角差只有 2.7px，等于没动。
     *      ⇒ 改成 `* 14` 配 `(q - 0.18)`：嘴角位移约 ±6~8px，两者差 ≈12px
     *      （占嘴高的 22%），**能一眼看出笑还是难过**。
     *
     *   ⚠️ 只动嘴角（q 加权：靠两侧的顶点位移大、中间几乎不动），
     *     不是整张嘴上移 —— 整张上移看起来像"嘴在跳"。
     *   ⚠️ 幅度不能无限加大：超过 ±10px 嘴角会穿出脸颊轮廓（这套脸很小）。
     */
    if (L.fade === 'mouthOpen' || L.fade === 'mouthClose') {
      if (L.fade === 'mouthOpen') y = anchors.mouth.y0 + (y - anchors.mouth.y0) * (0.5 + 0.5 * mo)
      const q = Math.pow(Math.abs(x - anchors.mouth.cx) / (mHalfW + 4), 1.5)
      y -= e.mouthForm * 14 * FS * (q - 0.18)
    }
    if (L.fade === 'mouthClose') { y += e.mouthCY * 14 * FS }
    if (L.bn === 'face' && y > anchors.mouth.cy) y += mo * 6 * FS * smooth((y - anchors.mouth.cy) / Math.max(1, anchors.face.y1 - anchors.mouth.cy))
    // 头部变换（depth 视差 + 颈部跟随）
    let hw = isHead ? 1 : (L.group === 'body' ? 0.16 : 0)
    if (L.bn === 'neck') hw = 0.55 * smooth((anchors.neckBottom - y) / Math.max(1, anchors.neckBottom - anchors.neckTop))
    if (hw > 0) {
      const rx = x - NP.cx, ry = y - NP.cy, rx2 = rx * cz - ry * sz, ry2 = rx * sz + ry * cz
      x += (rx2 - rx) * hw; y += (ry2 - ry) * hw
      const dd = L.depth
      x += hw * FS * (e.angleX * (14 + 40 * (dd - 1)) + e.angleX * (NP.cy - y) * 0.028)
      y += hw * FS * (-e.angleY * (9 + 30 * (dd - 1)) - e.angleY * (dd - 1) * (y - FC.y) * 0.05)
    }
    // 呼吸
    y -= (L.group === 'body' ? e.breath * 2.0 : e.breathHead * 1.6) * FS
    if (L.bn === 'topwear' && y < CHEST.cy) y -= e.breath * 2.2 * FS * smooth((CHEST.cy - y) / (CHEST.ry * 2))
    if (L.bn === 'topwear') x = NP.cx + (x - NP.cx) * (1 + e.breath * 0.003)
    // ⭐ 2026-11-06：把 Studio 里已验证的裙摆/胸口弹动补回来。
    //   之前桌面版漏了 bust jiggle / 手臂 / 刘海块，网页版裙子会上下摆、桌宠却像冻住。
    if (L.bn === 'topwear') {
      const gx = (x - CHEST.cx) / CHEST.rx
      const gy = (y - (CHEST.cy + e.bustY * 70 * FS)) / CHEST.ry
      y += bounce.dy * e.bust * Math.exp(-gx * gx - gy * gy)
    }
    // 手臂：只有手臂层跟着 armY/armPos 动
    if (L.bn === 'handwear') {
      const w = smooth((y - L.y) / L.h * 1.15)
      y -= e.armY * 30 * FS * w
      y += e.armPos * 40 * FS
      x += e.armY * 6 * FS * w * (x < NP.cx ? 1 : -1)
    }
    // 刘海块：Studio 的 bang 参数在桌面也要生效
    if (L.bw) {
      const m = Math.pow(L.su[vi], 1.4) * 22 * FS
      x += (e.bangL * L.bw[vi * 3] + e.bangC * L.bw[vi * 3 + 1] + e.bangR * L.bw[vi * 3 + 2]) * m
    }
    // 发束物理
    if (physOn) {
      const u = kind === 'fh' ? Math.min(1, L.su[vi] * 1.6) : L.su[vi]
      const amp = Math.pow(u, powA) * ampK, softMix = Math.min(1, Math.pow(u, 1.2) * softK)
      let dx = 0
      for (let s = 0; s < nS; s++) { const w = L.sw[vi * nS + s]; if (w < 0.001) continue; const sp = L.spr[s]; dx += w * (sp.stiff.dx * (1 - softMix) + sp.soft.dx * softMix) }
      x += dx * amp; y += Math.abs(dx) * amp * 0.12
    }
    o[k] = x; o[k + 1] = y
  }
  if (Math.abs(ab) > 1e-4) {
    for (let k = 0; k < n; k += 2) { const rx = o[k] - BP.cx, ry = o[k + 1] - BP.cy; o[k] = BP.cx + rx * cb - ry * sb; o[k + 1] = BP.cy + rx * sb + ry * cb }
  }
}

/* fadeAlpha：eye/mouth 的交叉淡化系数 */
function fadeAlpha(L, e) {
  if (L.fade === 'eyeOpen') return smooth((e.eyeEase - 0.02 + e.eyeOpenL * 0) / 1) * 0 + (L.bn === 'irides' || L.bn === 'eyewhite' ? 1 : smooth((vOpenOf(L, e) - (L.bn === 'eyelash' ? 0.55 : 0.02)) / 0.2))
  if (L.fade === 'eyeClose') return 1 - smooth((vOpenOf(L, e) - 0.04) / 0.12)
  if (L.fade === 'eyeClose2') return 0
  if (L.fade === 'mouthOpen') return smooth((e.mouthOpen - (0.05 + e.mouthEase * 0.35)) / 0.12)
  if (L.fade === 'mouthClose') return 1 - smooth((e.mouthOpen - (0.05 + e.mouthEase * 0.35)) / 0.12)
  return 1
}
function vOpenOf(L, e) { return L.side === 'L' ? e.eyeOpenL : e.eyeOpenR }

/* ── 命中矩形上报（v8：宿主点击穿透用）──
   ⚠️ 为什么需要：v8 窗口是**真透明**的，但 WebView 表面仍是矩形。如果不告诉宿主
   "她实际占了哪块"，宿主只能整窗吃掉鼠标，桌面上一大片点不到（或反过来整窗穿透、
   她点不到）。所以由页面算出：
     · pet:box → 人物 alpha 包围盒（按当前帧的层边界算，不是读像素，快且准）
     · pet:ui  → 按钮条 / 台词条 / 泡泡（它们不在包围盒里，必须单独算）
   宿主把这些换算成物理像素做命中判定（见 PetHost.cs IsPointOnPet）。 */
let lastReport = ''
let lastBubbleLift = -1
function petReportRects() {
  if (!hasHost) return
  try {
    const vw = window.innerWidth, vh = window.innerHeight
    // 人物框：取所有可见层在当前变形后的联合包围盒（引擎坐标 1024×1024 → 屏幕）
    let box = null
    if (layers.length && renderer) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const L of layers) {
        if (!L.visible || L.opacity < 0.02 || !L.cur) continue
        const ps = L.cur
        for (let i = 0; i < ps.length; i += 2) {
          const px = ps[i], py = ps[i + 1]
          if (px < x0) x0 = px; if (py < y0) y0 = py
          if (px > x1) x1 = px; if (py > y1) y1 = py
        }
      }
      if (x1 > x0 && y1 > y0) {
        // 🔴 2026-10-25 修：原来用 min(vw,vh) 反推画布，但窗口现在是
        //    「气泡带 + 画布 + 脚位」的竖长结构 ⇒ min 得到的是画布边长没错，
        //    但底边不在 vh、左边不在 (vw-side)/2，导致包围盒整体偏大（实测 700x441 vs 画布 240）。
        //    正确做法：**直接量 canvas 元素的真实矩形**，按它的边长换算。
        const cr = cv.getBoundingClientRect()
        const side = cr.width || Math.min(vw, vh)
        const cLeft = cr.left, cTop = cr.top
        box = {
          x: Math.round(cLeft + x0 * (side / CW)),
          y: Math.round(cTop + y0 * (side / CH)),
          w: Math.round((x1 - x0) * (side / CW)),
          h: Math.round((y1 - y0) * (side / CH)),
        }
      }
    }
    const R = (id) => {
      const el = document.getElementById(id)
      if (!el) return null
      const st = getComputedStyle(el)
      if (st.display === 'none' || st.visibility === 'hidden') return null
      const r = el.getBoundingClientRect()
      if (r.width < 3 || r.height < 3) return null
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
    }
    /* 状态栏只有淡入（.toolbar-hot）时才报给宿主；平时透明不占点击区，
       否则那 122×44 的隐形条会把桌面点击吞掉。 */
    const tbEl = document.getElementById('toolbar')
    const tb = tbEl && tbEl.classList.contains('toolbar-hot') ? R('toolbar') : null
    const tl = (document.getElementById('talkbar') || {}).classList &&
      document.getElementById('talkbar').classList.contains('on') ? R('talkbar') : null
    const bb = R('pet-bubble')
    /* 🔴 2026-11-10：右键菜单也要报 —— 它比她的身体还大，不报的话超出那半截
       会被宿主判成透明留白、点击直接穿到桌面（「二级菜单点不了」的真因）。
       2026-11-20：通话卡也在她身体外，复用 cm 这个“额外可点矩形”通道上报；
       菜单打开时菜单优先，平时它只是通话卡的热区。 */
    const vhud = R('voice-hud')
    const cm = (() => {
      const el = ctxMenuEl
      if (el && ctxMenuOpen && el.classList.contains('open')) {
        const r = el.getBoundingClientRect()
        if (r && r.width >= 4 && r.height >= 4) {
          return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
        }
      }
      return vhud
    })()
    /* 2026-11-02：只报真实控件的并集，绝不报整个 #dock。
       #dock 是 pointer-events:none 的布局容器，把它的整块矩形报上去会让
       宿主把透明留白也当成她，用户点 DSH/桌面就被吞掉。 */
    const dk = (() => {
      const parts = [tb, tl].filter(Boolean)
      if (!parts.length) return null
      const x = Math.min(...parts.map((p) => p.x))
      const y = Math.min(...parts.map((p) => p.y))
      const r = Math.max(...parts.map((p) => p.x + p.w))
      const b = Math.max(...parts.map((p) => p.y + p.h))
      return { x, y, w: r - x, h: b - y }
    })()
    /* ⭐ 2026-11-07：气泡跟着**她真实的头顶**走，不再固定贴画布顶。
     *   导入形象的可见包围盒顶部可能离画布顶差几十像素（高个子/矮个子），
     *   固定定位会出现"气泡悬在半空"或"压住头"。box 已经是当前变形后的联合包围盒。 */
    if (box && bubbleEl) {
      const cr2 = cv.getBoundingClientRect()
      const lift = Math.max(0, Math.min(Math.round(cr2.height * 0.9), Math.round(box.y - cr2.top)))
      if (lift !== lastBubbleLift) {
        lastBubbleLift = lift
        bubbleEl.style.setProperty('--bubble-lift', lift + 'px')
        /* ⭐ 2026-11-10：头顶位置变了 ⇒ 气泡可用高度也变了，立刻重算。
           不重算的话：她做动作/被导入不同形象时，气泡底边动了，
           max-height 还停在旧值 ⇒ 要么被窗口切、要么白白浪费空间。 */
        try { layoutBubble() } catch { }
      }
    }
    const boxJson = box ? JSON.stringify(box) : 'null'
    const uiJson = JSON.stringify({ tb, tl, bb, dk, cm })
    const stamp = boxJson + '|' + uiJson
    /* 菜单开着时**不过滤重复**：宿主靠这条报文给"菜单模态"看门狗续期，
       不发就会被当成页面卡死、15 秒后强关（正常慢慢看菜单不该被掐）。
       菜单存活期很短，400ms 一条完全可接受。 */
    if (stamp === lastReport && !ctxMenuOpen) return       // 没变化就不重复发，省得刷消息通道
    lastReport = stamp
    try { window.chrome.webview.postMessage('pet:box:' + boxJson) } catch { }
    try { window.chrome.webview.postMessage('pet:ui:' + uiJson) } catch { }
  } catch (err) { console.warn('[rects]', err) }
}
window.__petReportRects = petReportRects

/* 每 400ms 报一次（够跟得上呼吸/动作，又不吵）；鼠标移动时也顺带报一次 */
setInterval(petReportRects, 400)

/* 渲染一帧 */
function render(e) {
  const items = [], masks = []
  for (const L of layers) {
    const isMask = L.bn === 'eyewhite' && !!L.side
    const alpha = L.visible ? fadeAlpha(L, e) * L.opacity : 0
    if (alpha < 0.004 && !isMask) continue
    deform(L, e); renderer.positions(L, L.cur)
    if (isMask) masks.push({ L, side: L.side })
    if (alpha >= 0.004) items.push({ L, alpha, clip: L.bn === 'irides' && L.side ? L.side : null })
  }
  const frame = { width: CW, height: CH, background: [0, 0, 0, 0], masks: maskFailed ? [] : masks, items }
  try { renderer.draw(frame) } catch (err) {
    if (maskFailed) throw err
    maskFailed = true
    frame.masks = []; renderer.draw(frame)
  }
}

/* ── 目标参数计算（眨眼/idle活性/鼠标追从/说话口型——app.js 同款简化） ── */
let lastT = 0

/* ══════════════════════════════════════════════════════════════════════════
   ⭐⭐ 2026-11-20 注意力层：她**在看你还是在发呆**（三层表情的第三层）
   ──────────────────────────────────────────────────────────────────────────
   ## 为什么单独一层
     底色层（PAD）说"她现在是什么心情"，反应层说"这一下被什么逗到了"，
     但两者都不说"她此刻在注意谁"。缺了它，她的脸会永远朝同一个方向：
     要么死盯鼠标（像监控），要么完全不看（像没在听）。
     而"她真的在看我"这件事，是陪伴感里最便宜也最有效的一条。

   ## 状态怎么来（**全是已有事实**，不新增任何采集）
     looking   鼠标 1.2 秒内动过（沿用主人 2026 年定的眼动规矩）
     listening 语音输入正在录（voiceRecActive）
     thinking  她正在等模型 / 正在算（chatBusy / voiceBusy 且没在出声）
     speaking  她正在说话（voiceBusy 或气泡在打字）
     petted    刚被摸（3 秒内）
     idle      以上都不是
     优先级：petted > listening > speaking > thinking > looking > idle

   ## 姿态数值都是"微调"（≤0.18）
     头偏 0.18 在 deform 里约 1.6px，是"注意到了"的程度；
     再大就变成"扭头看你"，那会显得很惊悚。
   ══════════════════════════════════════════════════════════════════════════ */
const ATTENTION_POSE = {
  /* 在听你说：眼睛睁一点、头略前倾（前倾 = angleY 负） */
  listening: { angleY: -0.10, eyeX: 0, eyeY: 0.06, eyeOpenMul: 1.06 },
  /* 她在说话：头抬起来（低头说话看着没底气），别的不动 */
  speaking: { angleY: 0.06, eyeOpenMul: 1.0 },
  /* 她在想：视线往上、头略偏（"翻眼睛想事情"是人味最强的那个动作） */
  thinking: { angleY: 0.10, eyeY: 0.16, eyeX: -0.08, angleZ: 0.06 },
  /* 刚被摸：头往手的方向偏一点 */
  petted: { angleZ: 0.14, angleY: -0.06, eyeOpenMul: 0.96 },
  /* 在看你（鼠标在动）：这层不加东西 —— 已有的鼠标追从已经足够，
     再叠一层会变成"追着鼠标点头"，很怪。只标状态给排障看。 */
  looking: {},
  idle: {},
}
/* 被摸之后的"注意力余温"：3 秒内算 petted */
let pettedAt = 0
/** 当前注意力状态（纯函数式读取，不改任何状态）。 */
function attentionState() {
  const now = Date.now()
  if (now - pettedAt < 3000) return 'petted'
  try { if (typeof voiceRecActive !== 'undefined' && voiceRecActive) return 'listening' } catch { }
  try { if (typeof voiceBusy !== 'undefined' && voiceBusy && !bubbleTyping) return 'speaking' } catch { }
  try { if (typeof chatBusy !== 'undefined' && chatBusy) return 'thinking' } catch { }
  const mouseLive = now / 1000 - lastMoveAt < 1.2
  if (mouseLive && mouse.in) return 'looking'
  return 'idle'
}
/* 排障钩子：当前注意力状态（截图核验"她真的在看我吗"用） */
window.__petAttention = () => attentionState()

function tickTargets(t, dt) {
  const tgt = Object.assign({}, T)
  // 主人定的眼动规矩：平时看前方，鼠标动了才看（1.2s 内算「在动」）
  const mouseLive = Date.now() / 1000 - lastMoveAt < 1.2
  if (mouseLive && mouse.in) {
    tgt.angleX = clamp(mouse.x * 0.9, -1, 1); tgt.angleY = clamp(-mouse.y * 0.7, -1, 1)
    tgt.eyeX = clamp(mouse.x * 1.2, -1, 1); tgt.eyeY = clamp(-mouse.y * 0.8, -1, 1)
  }
  // idle 活性（微转头/换视线）：和 Studio 共用同一套
  if (MC) MC.idleTargets(tgt, t)
  else {
    tgt.angleX += 0.13 * Math.sin(t * 0.42) + 0.05 * Math.sin(t * 1.13)
    tgt.angleY += 0.08 * Math.sin(t * 0.31 + 1.7)
    tgt.angleZ += 0.07 * Math.sin(t * 0.23 + 0.5)
    tgt.body += 0.10 * Math.sin(t * 0.19 + 2.1)
  }
  // 随机小动作
  if (Date.now() > nextRnd) {
    nextRnd = Date.now() + 1400 + Math.random() * 2600
    rnd = { ax: (Math.random() * 2 - 1) * 0.55, ay: (Math.random() * 2 - 1) * 0.40, az: (Math.random() * 2 - 1) * 0.35, bd: (Math.random() * 2 - 1) * 0.30, ex: (Math.random() * 2 - 1) * 0.60, ey: (Math.random() * 2 - 1) * 0.35 }
  }
  tgt.angleX = clamp(tgt.angleX + rnd.ax, -1, 1); tgt.angleY = clamp(tgt.angleY + rnd.ay, -1, 1)
  tgt.angleZ = clamp(tgt.angleZ + rnd.az, -1, 1); tgt.body = clamp(tgt.body + rnd.bd, -1, 1)
  tgt.eyeX = clamp(tgt.eyeX + rnd.ex, -1, 1); tgt.eyeY = clamp(tgt.eyeY + rnd.ey, -1, 1)
  // 眨眼状态机
  if (blinkT < 0 && Date.now() > nextBlink) {
    blinkT = 0; blinkBounce = false
    blinkVariant = hasEyeClose2 && Math.random() < 0.2 ? 2 : 1
    nextBlink = Date.now() + 1600 + Math.random() * 3800
  }
  if (blinkT >= 0) {
    blinkT += dt
    const d = blinkT, hold = blinkVariant === 2 ? 3.4 : 0.34
    let v
    if (d < 0.08) v = 1 - d / 0.08
    else if (d < 0.08 + hold) v = 0
    else if (d < 0.24 + hold) { v = (d - 0.08 - hold) / 0.16; if (!blinkBounce && v > 0.12) { blinkBounce = true; irisBounceT = 0 } }
    else { v = 1; blinkT = -1 }
    tgt.eyeOpenL = Math.min(tgt.eyeOpenL, v); tgt.eyeOpenR = Math.min(tgt.eyeOpenR, v)
  }
  if (irisBounceT >= 0) { irisBounceT += dt; if (irisBounceT > 0.52) irisBounceT = -1 }
  /* ── 说话口型 ──
   * 🔴🔴 2026-10-26 重做（主人：「嘴型对不上」）。
   *   这里原来是 **纯随机张嘴**：
   *     if (talkOn) talkTgt = Math.random() < .25 ? .04 : .25 + Math.random() * .75
   *   文字在逐字往外冒、嘴在自己乱开合，两者毫无关系 ⇒ 主人当然说对不上。
   *   现在：
   *     · 嘴型由 **bubbleType 每冒出一个字** 直接设定（mouthFromChar）
   *     · 本帧只负责"要不要把它衰减掉"：气口/说完就合，其余保持
   *     · 语音开着时另有音频 RMS 一层（见下），那层永远优先
   *   ⚠️ 别再把随机张嘴加回来 —— 那正是"对不上"的来源。 */
  const nowMs = Date.now()
  /* ⭐⭐ 2026-10-27 主人：「碎碎念有声音了，嘴巴也要动」

     ## 真凶（这段是"嘴为什么不动"的全部答案）
       这里原来写的是「voiceOn && audioCtx && analyser 三个都成立时**什么都不做**」，
       意思是"语音开着一律交给音频 RMS"。
       与此同时 `mouthFromChar()` 第一行就是 `if (voiceOn) return`
       —— 语音一开，**逐字驱动被彻底关掉**。
       ⇒ 于是开语音之后，嘴的**唯一**来源就只剩 `envOpen`（RMS 包络）。

     ## 为什么 RMS 会读不到
       RMS 要成立得同时满足：audioCtx 真在跑（非 suspended）、
       src 连到了 analyser、analyser 又连到 destination。
       只要其中一环断（最常见：AudioContext 因为"没有用户手势"被挂起，
       或者某次合成降级走了别的路），`readRms()` 就恒返回 0
       ⇒ `envOpen` 恒 0 ⇒ `talkV` 又被跳过 ⇒ **嘴一动不动，但声音照响**。
       主人听到的正是"有声音、嘴不动"。

     ## 修法：**两层取大，谁有用谁上**
       · `mouthFromChar` 不再因为 voiceOn 就整个 return ——
         它照旧给 talkTgt 赋值（这是**兜底的假口型**）
       · RMS 有值 ⇒ envOpen 通常更大，`Math.max` 自然让它盖过假口型
         （跟语音对得上，这是主人原来要的效果，不变）
       · RMS 没值 ⇒ 假口型顶上，**嘴跟着字动**（宁可不如真人准，也不能不动）
       ⚠️ 这样一来"语音开着但嘴不动"就不可能再发生了。
       ⚠️ 唯一代价：RMS 偶尔读到极小值的那几帧，嘴可能比声音早动一点点 ——
          比"完全不动"好得多。 */
  if (nowMs < mouthHoldUntil) {
    talkTgt = 0                                  // 气口：合嘴
  } else if (nowMs > talkUntil) {
    talkTgt = 0                                  // 她没在说话 ⇒ 闭嘴
  }
  talkV += (talkTgt - talkV) * Math.min(1, dt * 22)
  /* ⭐ 语音播放时：**嘴型由真实音频响度驱动**（主人第 3 条「嘴型要跟语音对上」）。
     ──────────────────────────────────────────────────────────────
     这一层和上面的假口型是"取大"关系，不是覆盖：
       · 语音在放 ⇒ RMS 包络几乎总是更大，假口型被盖住，嘴完全跟着声音走；
       · 语音没在放（没开语音/在等下一句的气口）⇒ RMS≈0，退回假口型，
         她"想事情/打字"时嘴巴仍然会动，不会像断电一样僵住。
     映射曲线：实测人声的 byte-domain RMS 大多落在 0.03~0.20，
       直接乘 1 只能张 1/5，看起来像没张。乘 4.5 并压到 1 之后再开个 0.75 次方，
       小音量也能看见嘴动、大音量不会糊成一个大洞。
     ⚠️ 别用 getByteFrequencyData 的峰值：那会让她嘴随背景音乱抖。 */
  let envOpen = 0
  /* ✅ 2026-10-28 主人：①/②系统音、随机音不是她说的，绝不能带着她张嘴；
     只有她自己的第③段 TTS（voiceBusy=true）才用音频 RMS 驱动嘴型。
     - spk3Busy = ①②正在播 ⇒ 强制闭嘴
     - voiceBusy = 她自己的 TTS 正在播 ⇒ 跟真实音量张嘴
     - 没开语音 / 语音没在播 ⇒ envOpen=0，交给文字假口型或闭嘴 */
  if (voiceOn && audioCtx && analyser && voiceBusy && !spk3Busy) {
    const rms = readRms()
    // 包络单独平滑一次：帧率抖、音量陡然变化时嘴不要抽搐
    rmsData += (rms - rmsData) * Math.min(1, dt * 28)
    const k = Math.min(1, rmsData * 4.5)
    envOpen = Math.pow(k, 0.75)
    if (envOpen > voiceStats.envPeak) voiceStats.envPeak = Math.round(envOpen * 100) / 100
    if (envOpen > voiceStats.curPeak) voiceStats.curPeak = Math.round(envOpen * 100) / 100
    // 有声音就陪着"说"：把假口型的窗口续上，免得两个来源打架
    if (rmsData > 0.02) talkUntil = Math.max(talkUntil, Date.now() + 400)
  } else {
    rmsData += (0 - rmsData) * Math.min(1, dt * 10)
  }
  tgt.mouthOpen = Math.max(tgt.mouthOpen, talkV, envOpen)
  // 嘴张得越大，下唇也要跟着降一点（引擎只有 mouthOpen 一个量，微调 mouthCY 让口型更像说话）
  if (envOpen > 0.15) tgt.mouthCY = Math.max(tgt.mouthCY, envOpen * 0.35)
  /* ⭐⭐ 2026-11-10 情绪脸（持续层）—— 放在 actionOverride **之前**，
   *  这样主人手动点表情/动作时仍然能立刻盖住它（手动 > 情绪）。
   *
   *  · 只要情绪还在，脸就一直是那个表情（不再是闪一下的贴纸）
   *  · 用 moodFace.params 的 9 个连续参数；eyeOpen 一个值同时给左右眼
   *  · 分两类，别一刀切（一刀切会让她"冻住"）：
   *      ① **表情类**（brow / browAngSym / mouthForm / irisScale / eyeOpen / mouthOpen）
   *         —— 直接定值，这就是"她现在的脸"
   *      ② **姿态类**（angleX / angleZ / body）
   *         —— **叠加**在 idle 呼吸和小动作之上。直接定值会把 idle 动效整个抹掉，
   *            她难过时看着像一尊雕像；叠加才是"带着情绪在动"。
   *  · 和眨眼/口型是"取合适者"关系：
   *      - eyeOpen 用 **Math.min**：眨眼时眼睛要能闭上（眨眼给 0，取小才闭得下去）
   *      - mouthOpen 用 **Math.max**：说话时嘴要能张开（口型比情绪张得大时以口型为准）
   *  · 只推 moodFace 里真有的键 —— 没这个图层时后端已经把该键裁掉了 */
  if (moodFace && moodFace.params) {
    const F = moodFace.params
    for (const k of Object.keys(F)) {
      const v = Number(F[k])
      if (!Number.isFinite(v)) continue
      if (k === 'eyeOpen') {
        tgt.eyeOpenL = Math.min(tgt.eyeOpenL, v)
        tgt.eyeOpenR = Math.min(tgt.eyeOpenR, v)
      } else if (k === 'mouthOpen') {
        tgt.mouthOpen = Math.max(tgt.mouthOpen, v)
      } else if (k === 'angleX' || k === 'angleZ' || k === 'body') {
        tgt[k] = clamp((Number(tgt[k]) || 0) + v, -1, 1)
      } else if (k === 'brow' || k === 'browAngSym' || k === 'mouthForm' || k === 'irisScale') {
        tgt[k] = v
      }
      /* 未知键直接忽略（后端以后加参数也不会让这里出错） */
    }
  }
  /* ⭐⭐ 2026-11-20 注意力层（主人：「你看下现在的表情对吗」）—— 第三层。
   *
   * ## 这层解决什么
   *   底色层（PAD）管"她现在是什么心情"，反应层管"这一下被什么逗到了"，
   *   但两者都不管"她**在看你还是在发呆**"。缺了这一层，她的脸会一直是同一个朝向：
   *   要么永远盯着鼠标（像监控），要么永远不看（像没在听你说话）。
   *
   * ## 四个状态（跟"有没有人理她"直接对应，不是随机装饰）
   *   idle      没人理 → 眼神慢慢飘（已有的 idle 微动负责），这层不动
   *   looking   鼠标在动 / 你在打字 → 眼睛和头真的跟过去（已有逻辑，这里只标状态）
   *   listening 你在说话（语音输入开着）→ 眼睛睁大一点、头微微前倾
   *   thinking  她在算/在等模型 → 视线往上看、头略偏
   *   speaking  她在说话 → 头抬起来一点，不要低头说话
   *   petted    刚被摸 → 头往手的方向偏（反应层已经在做表情，这层补姿态）
   *
   * ⚠️ 这层只改**姿态**（angleX / angleY / angleZ / eyeX / eyeY / eyeOpen 幅度），
   *    不改表情参数（brow / mouthForm 那些归底色层和反应层）。
   *    而且**叠加**在 idle 之上，不是定值 —— 否则她会变成一尊会转头的雕像。
   */
  const attention = attentionState()
  if (attention !== 'idle') {
    const A = ATTENTION_POSE[attention] || null
    if (A) {
      for (const k of Object.keys(A)) {
        if (k === 'eyeOpenMul') {
          tgt.eyeOpenL = clamp((Number(tgt.eyeOpenL) || 1) * A[k], 0, 1.2)
          tgt.eyeOpenR = clamp((Number(tgt.eyeOpenR) || 1) * A[k], 0, 1.2)
        } else {
          tgt[k] = clamp((Number(tgt[k]) || 0) + A[k], -1, 1)
        }
      }
    }
  }
  /* ⭐⭐ 2026-11-12 她的作息（陪伴感 P0-1）：打盹层 —— 放在情绪脸之后、手动动作之前。
   *  深夜 + 主人真的走开（宿主 doze 事实放行 + 页面本地闸都过）她才睡：
   *  眼睛闭上、头歪一点、身子松一点 —— 手动表情/动作在后面会直接盖掉本层，
   *  所以主人点她 / 她说话 / 有气泡时都不会"睡脸僵住"。
   *  呼吸变慢不在参数里（breath 是引擎另算的）—— 在下面 breathWarp 处理。 */
  if (dozeOn) {
    tgt.eyeOpenL = Math.min(tgt.eyeOpenL, DOZE_PARAMS.eyeOpenL)
    tgt.eyeOpenR = Math.min(tgt.eyeOpenR, DOZE_PARAMS.eyeOpenR)
    tgt.eyeScaleL = Math.min(Number(tgt.eyeScaleL) || 1, DOZE_PARAMS.eyeScaleL)
    tgt.eyeScaleR = Math.min(Number(tgt.eyeScaleR) || 1, DOZE_PARAMS.eyeScaleR)
    tgt.eyeEase = Math.max(Number(tgt.eyeEase) || 0, DOZE_PARAMS.eyeEase)
    tgt.brow = DOZE_PARAMS.brow
    tgt.mouthForm = DOZE_PARAMS.mouthForm
    tgt.irisScale = Math.min(Number(tgt.irisScale) || 1, DOZE_PARAMS.irisScale)
    tgt.angleY = clamp((Number(tgt.angleY) || 0) + DOZE_PARAMS.angleY, -1, 1)
    tgt.angleX = clamp((Number(tgt.angleX) || 0) + DOZE_PARAMS.angleX, -1, 1)
    tgt.angleZ = clamp((Number(tgt.angleZ) || 0) + DOZE_PARAMS.angleZ, -1, 1)
    tgt.body = clamp((Number(tgt.body) || 0) + DOZE_PARAMS.body, -1, 1)
  }
  // 🔴 小动作 override 层：阶梯式——当前补丁的参数**持续生效**到下一个补丁
  //    （v1 是快照式：两个补丁之间参数掉回 idle，动作看起来抽搐一下就没了）
  /* 🔴 表情到期 ⇒ 回到中性（官方机制：表情是"可开可关"的，不是永久的） */
  if (exprActive && Date.now() > exprUntil) {
    exprActive = null
    exprStartedAt = 0
    exprHoldMs = 0
  }
  if (actionOverride) {
    const elapsed = Date.now() - actionOverride.startAt
    while (actionOverride.idx < actionOverride.patches.length && actionOverride.patches[actionOverride.idx].t <= elapsed) {
      actionOverride.cur = actionOverride.patches[actionOverride.idx].p   // 累积应用（阶梯）
      actionOverride.idx++
    }
    if (elapsed >= actionOverride.patches[actionOverride.patches.length - 1].t + 100) {
      actionOverride = null
    } else if (actionOverride.cur) {
      for (const k of Object.keys(actionOverride.cur)) {
        /* 🔴 2026-11-13 修「播放语音嘴巴不会动」：
         *   表情补丁里常带 mouthOpen=0 / 0.08（smile、shy 这类静息嘴），
         *   以前直接 `tgt[k] = value` 会把这一帧的语音 RMS/逐字口型整个盖掉，
         *   于是声音在响、嘴却几乎不动。
         *   mouthOpen 改成**只取大**：表情可以额外张嘴，但不能把正在说话的口型压回去。 */
        if (k === 'mouthOpen') {
          const v = Number(actionOverride.cur[k])
          if (Number.isFinite(v)) tgt.mouthOpen = Math.max(Number(tgt.mouthOpen) || 0, v)
        } else {
          tgt[k] = actionOverride.cur[k]
        }
      }
    }
  }
  /* ⭐ 2026-11-21 表情 P4：表情的「生命感」层。
   *   只加极小的呼吸/眼神漂移（angleZ ±0.012、eyeX ±0.03），
   *   让表情在保持的 3~4 秒里不是一张冻住的脸；同时给进入/退出 180ms/220ms 的幅度包络。
   *   ⚠️ 只改姿态和眼神，不改 brow/mouthForm —— 表情语义仍由数据层决定。 */
  if (exprActive && exprStartedAt && exprHoldMs) {
    const age = Date.now() - exprStartedAt
    const attack = Math.min(1, age / 180)
    const release = Math.min(1, Math.max(0, (exprHoldMs - age) / 220))
    const life = Math.max(0, Math.min(attack, release))
    if (life > 0) {
      const tSec = age / 1000
      tgt.angleZ = clamp((Number(tgt.angleZ) || 0) + Math.sin(tSec * Math.PI * 2 * 0.23) * 0.012 * life, -1, 1)
      tgt.angleX = clamp((Number(tgt.angleX) || 0) + Math.sin(tSec * Math.PI * 2 * 0.17 + 1.3) * 0.008 * life, -1, 1)
      tgt.eyeX = clamp((Number(tgt.eyeX) || 0) + Math.sin(tSec * Math.PI * 2 * 0.11) * 0.03 * life, -1, 1)
      tgt.eyeY = clamp((Number(tgt.eyeY) || 0) + Math.sin(tSec * Math.PI * 2 * 0.13 + 0.7) * 0.02 * life, -1, 1)
    }
  }
  // 平滑到当前值（表情进出时稍慢一点，约 120ms 交叉渐变，不是硬切）
  const kSmooth = 1 - Math.exp(-dt * (exprActive ? 11 : 14))
  for (const k in cur) {
    const r = PARAM_RANGES[k] || [-1.5, 1.5]
    tgt[k] = clamp(tgt[k], r[0], r[1])
    cur[k] += (tgt[k] - cur[k]) * kSmooth
  }
  const e = Object.assign({}, cur)
  e.irisBounceX = 1; e.irisBounceY = 1
  if (irisBounceT >= 0) {
    const p = irisBounceT / 0.52, damp = Math.exp(-2.2 * p)
    const scale = 1 + 0.18 * Math.sin(p * Math.PI * 4.0) * damp, squash = 0.10 * Math.sin(p * Math.PI * 4.0 + Math.PI / 2) * damp
    e.irisBounceX = scale * (1 + squash); e.irisBounceY = scale * (1 - squash)
  }
  /* ⭐ 2026-11-12 她的作息：呼吸走自己的时钟 —— 平时 1 倍速，打盹时 0.4 倍速。
   *  用累计时钟（不是直接改频率）⇒ 快慢切换时相位连续，不会"呼吸突然抖一下"。 */
  breathWarp += dt * (dozeOn ? 0.4 : 1)
  if (MC) { const br = MC.breath(breathWarp); e.breath = br.breath; e.breathHead = br.breathHead }
  else {
    e.breath = 0.5 + 0.5 * Math.sin(breathWarp * 2 * Math.PI / 3.4)
    e.breathHead = 0.5 + 0.5 * Math.sin(breathWarp * 2 * Math.PI / 3.4 - 0.6)
  }
  updateSprings(e, t, dt, true)
  return e
}

/* ── 她的作息：打盹控制（2026-11-12 陪伴感 P0-1）──
 * ============================================================================
 * 研究（docs/companionship-research-2026-11-12.md P0-1）：所有做得好的陪伴类
 * 产品都会给伴侣一个「生理钟」。她原来 24 小时同一个姿态眨眼站岗 —— 那是"系统"，
 * 不是"被陪伴"。现在：深夜 + 主人真的走开 ⇒ 她打盹；一有动静 ⇒ 迷糊抬头。
 *
 * 分工（宿主只给事实，不发号施令）：
 *   · 宿主（index.js writeWinState 的 doze 字段）：深夜吗 / 键鼠标多久没动 / 在放视频音乐吗
 *   · 页面（这里）：睡不睡 —— 页面才知道气泡/拖动/说话/弹窗这些"现在不方便睡"的局部状态
 *
 * 铁律：
 *   · 打盹**不出声** —— 夜里一句台词都是打扰；睡就只是睡（参数 + 呼吸变慢）。
 *   · 醒来只伸个懒腰，没台词（起床气不需要报幕）。
 *   · 任何失败都不影响她站着（最坏情况 = 跟原来一样不睡）。
 * ═══════════════════════════════════════════════════════════════════════════ */
const DOZE_PARAMS = {
  eyeOpenL: 0.06, eyeOpenR: 0.06,   // 眼睛闭上（留一丝缝，全 0 会跟"笑眼"分不清）
  eyeScaleL: 0.72, eyeScaleR: 0.72, // 闭眼那条弧线缩小、放软 —— 不然 ^^ 弧线看着像"开心"
  eyeEase: 0.75,                    // 闭眼边缘更柔
  brow: 0.1, mouthForm: -0.05,      // 眉毛松开、嘴放平（带笑弧会看成"开心"而不是"睡着"）
  irisScale: 0.85,                  // 瞳孔放松
  angleY: 0.75,                     // 头低一点（deform 里 angleY ≈ 9px/单位，0.3 太含蓄看不见）
  angleX: 0.12,                     // 脸微微偏一点（deform 里 angleX ≈ 14px/单位，最明显的头部参数）
  angleZ: 0.5, body: 0.22,          // 头歪一点、身子松一点（跟 ACTIONS.sleepy 同一姿态语）
}
let breathWarp = 0          // 呼吸自己的时钟（打盹时走得慢）
let pushedDoze = null       // 宿主推来的作息事实 { idleMs, night, playing }
let dozeOn = false          // 现在睡着吗
let dozeForce = null        // 验收钩子：true=强睡 false=禁睡 null=正常判
let dozeLastTick = 0
let lastLocalInputAt = 0    // 她窗口里最后一次本地交互（碰到她/打字）→ 立刻醒
const DOZE_AFTER_MS = 120_000     // 键鼠标闲 2 分钟才睡
const DOZE_LOCAL_QUIET_MS = 30_000

function dozeWanted() {
  /* ⭐ 验收钩子：__petDozeForce(true/false) 强制睡/醒（平时 null = 正常判）。
   *  强睡也绕不过拖动 —— 拖着她睡态会跟着飞，很怪。 */
  if (dozeForce === true) return !dragState
  if (dozeForce === false) return false
  const z = pushedDoze
  if (!z || z.night !== true || z.playing === true) return false
  const idle = Number(z.idleMs)
  if (!Number.isFinite(idle) || idle < DOZE_AFTER_MS) return false
  const nowMs = Date.now()
  /* 本地交互闸：她窗口里刚有过动静（鼠标经过/点她/打字）⇒ 再等等 */
  if (nowMs - lastLocalInputAt < DOZE_LOCAL_QUIET_MS) return false
  try { if (bubbleEl && bubbleEl.style.display !== 'none') return false } catch { }
  if (dragState) return false
  try { if (document.activeElement === chatInput) return false } catch { }
  if (state.actionUntil > nowMs) return false
  try { if (typeof talkUntil === 'number' && talkUntil > nowMs) return false } catch { }
  try {
    if (window.LaunchBurst && window.LaunchBurst.state && window.LaunchBurst.state().running) return false
  } catch { }
  return true
}

function dozeTick() {
  const nowMs = Date.now()
  if (nowMs - dozeLastTick < 500) return
  dozeLastTick = nowMs
  const want = dozeWanted()
  if (want === dozeOn) return
  dozeOn = want
  if (!want) {
    /* 醒：伸个懒腰（没人按着别的动作才补 —— 别打断主人的互动） */
    try {
      if (state.actionUntil <= nowMs) {
        actionOverride = {
          patches: [
            { t: 0, p: { eyeOpenL: 0.35, eyeOpenR: 0.35, angleZ: 0.2, brow: 0.1 } },
            { t: 500, p: { eyeOpenL: 0.95, eyeOpenR: 0.95, angleZ: -0.12 } },
            { t: 1100, p: {} },
          ],
          idx: 0, startAt: nowMs, name: 'doze-wake',
        }
        state.actionUntil = nowMs + 1200
      }
    } catch { }
  }
}
/* 排障口：js:__petDoze() 能看到她现在为什么睡/为什么没睡 */
window.__petDoze = () => ({ on: dozeOn, forced: dozeForce, pushed: pushedDoze, lastLocalInputAt, params: DOZE_PARAMS })
/* 验收钩子：js:__petDozeForce(true) / __petDozeForce() 恢复正常 */
window.__petDozeForce = (v) => {
  dozeForce = (v === true || v === false) ? v : null
  dozeLastTick = 0
  return { forced: dozeForce }
}

/* ── 摸鱼时间（2026-11-12 陪伴感 P2，研究依据 Comi「摸鱼时间」/自动表演）──
 * ============================================================================
 * 她偶尔自己玩一小段：伸懒腰、东看看西看看 —— 不说话、不吵人，纯粹"她有自己的
 * 小日子"（研究里所有做得好的桌宠都有这层：她不在你眼里时也在过日子）。
 * 铁律：
 *   · 只在**真的闲**时演（睡着/说话/有气泡/在演别的/刚被你碰过/在放视频 → 全让位）
 *   · 3~7 分钟最多一次，第一次至少等 2.5 分钟（别一开机就演）
 *   · 纯参数时间线（引擎现成参数），不加素材、不加配置
 * ═══════════════════════════════════════════════════════════════════════════ */
const IDLE_ACTIVITIES = [
  { name: 'stretch', dur: 2900, patches: [   // 伸懒腰：手举起来 + 身子抻直 + 眯眼
    { t: 0, p: { armY: 1, body: 0.45, eyeOpenL: 0.12, eyeOpenR: 0.12, mouthOpen: 0.25 } },
    { t: 900, p: { armY: 0.7, body: 0.5 } },
    { t: 1900, p: { armY: 0.25, body: 0.45, eyeOpenL: 0.4, eyeOpenR: 0.4 } },
    { t: 2800, p: {} },
  ] },
  { name: 'look', dur: 2300, patches: [      // 东看看西看看：脸转过去又转回来
    { t: 0, p: { angleX: -0.4, irisScale: 1.08 } },
    { t: 750, p: { angleX: 0.45 } },
    { t: 1500, p: { angleX: -0.22, angleZ: 0.18 } },
    { t: 2200, p: {} },
  ] },
]
let idleActNextAt = Date.now() + 150_000
let idleActLastTick = 0
function idleActivityTick() {
  const nowMs = Date.now()
  if (nowMs - idleActLastTick < 1000) return
  idleActLastTick = nowMs
  if (nowMs < idleActNextAt) return
  if (dozeOn || dozeForce === true) return
  if (state.actionUntil > nowMs) return
  try { if (bubbleEl && bubbleEl.style.display !== 'none') return } catch { }
  if (typeof talkUntil === 'number' && talkUntil > nowMs) return
  try { if (document.activeElement === chatInput) return } catch { }
  if (dragState) return
  if (nowMs - lastLocalInputAt < 45_000) return   // 刚被摸/点过 ⇒ 她在陪你，不自己玩
  const z = pushedDoze
  if (z && z.playing === true) return             // 在放视频/音乐时别抢戏
  const act = IDLE_ACTIVITIES[Math.floor(Math.random() * IDLE_ACTIVITIES.length)]
  actionOverride = { patches: act.patches, idx: 0, startAt: nowMs, name: 'idle-act:' + act.name }
  state.actionUntil = nowMs + act.dur + 150
  idleActNextAt = nowMs + (180 + Math.random() * 240) * 1000   // 3~7 分钟一次
}
window.__petIdleAct = () => ({ nextAt: idleActNextAt, acts: IDLE_ACTIVITIES.map((a) => a.name) })

/* ── 主循环 ── */
let prevNow = performance.now()
let fpsN = 0, fpsT = prevNow, petFps = 0
function frameLoop(now) {
  const dt = Math.min(0.05, (now - prevNow) / 1000); prevNow = now
  try {
    dozeTick()
  } catch { /* 作息出错不许拖死渲染 */ }
  try {
    idleActivityTick()
  } catch { /* 摸鱼出错不许拖死渲染 */ }
  try {
    if (layers.length) {
      const e = tickTargets(now / 1000, dt)
      render(e)
    }
  } catch (err) { console.error('frame', err) }
  fpsN++
  if (now - fpsT >= 1000) { petFps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now }
  requestAnimationFrame(frameLoop)
}
window.__petFps = () => petFps

/* ── 鼠标（物理像素；浏览器里无 DPI 坑）── */
document.addEventListener('mousemove', (e) => {
  /* 和 Studio 一样按画布取相对坐标；以前用 screenX/screen.width，
   * 鱼在屏幕左半边时即便鼠标就在她身上，视线也会一直偏左。 */
  const p = MC ? MC.mouseFromEvent(e, cv.getBoundingClientRect()) : { x: 0, y: 0 }
  mouse.x = p.x; mouse.y = p.y; mouse.in = true
  const now = Date.now() / 1000
  if (!lastCursor || Math.abs(e.screenX - lastCursor.x) >= 2 || Math.abs(e.screenY - lastCursor.y) >= 2) {
    lastMoveAt = now
    /* ⭐ 她的作息：光标真的动了 ⇒ 打盹的她要醒（dozeTick 的本地闸）。悬停抖动不算。 */
    lastLocalInputAt = Date.now()
  }
  lastCursor = { x: e.screenX, y: e.screenY }
})
document.addEventListener('mouseleave', () => { mouse.in = false })
let lastCursor = null, lastMoveAt = 0
/* ⭐ 她的作息：她窗口里打字（跟她的输入框说话）也算动静。 */
document.addEventListener('keydown', () => { lastLocalInputAt = Date.now() }, true)

/* ── 窗口拖动（v8：交给宿主做原生拖动）──
   🔴 2026-10-24 改法：以前是页面算 screenX 增量发 'dragmove:dx,dy'，宿主改 Left/Top。
   那条路在 180% 缩放下会抖、会把窗口甩到屏幕外。现在只发一条 'pet:drag'：
   宿主 ReleaseCapture + WM_NCLBUTTONDOWN/HTCAPTION，交给 Windows 自己的移动循环，
   位置、吸附、多显示器全都由系统处理（业界同类桌宠也是这么做）。
   浏览器预览（没有宿主）时退化成页面内平移 #pet。 */
let dragState = null
/* 🔴 2026-10-31（v0.5.19 主人报「还有概率松手=长按」）穿透判定架构更换：
 *  宿主拆掉 60ms 轮询翻转 WS_EX_TRANSPARENT（她跳舞的瞬间翻转正好落在
 *  按住的头几百毫秒里 ⇒ 页面事件流当场掐断 ⇒ 卡长按），改由窗口在
 *  WM_NCHITTEST 里按鼠标消息即时回答穿透与否（同弹幕层成熟架构）。
 *  窗口全程实心 ⇒ 按住/拖动/松手的事件流物理上不可能断。
 *  页面职责不变：15px 确认 + 指针捕获 + 按钮守卫 + dragEnd。 */
document.addEventListener('pointerdown', (e) => {
  /* ⭐ 她的作息：碰她 = 有动静，打盹的她要醒。 */
  lastLocalInputAt = Date.now()
  if (e.button !== 0) return
  const t = e.target
  if (t && t.closest && (t.closest('#talkbar') || t.closest('#pet-ctxmenu') || t.closest('#toolbar') || t.tagName === 'INPUT' || t.tagName === 'BUTTON')) return
  dragState = { sx: e.screenX, sy: e.screenY, dist: 0, sent: false, pointerId: e.pointerId }
})
document.addEventListener('pointermove', (e) => {
  if (!dragState || e.pointerId !== dragState.pointerId) return
  if (dragState.sent && !(e.buttons & 1)) { endPetDrag(e); return }   // 🔴 按钮已经不在按着＝松手
  const dx = e.screenX - dragState.sx, dy = e.screenY - dragState.sy
  dragState.dist = Math.max(Math.abs(dx), Math.abs(dy))
  // 拖动确认（15px）＝发 pet:drag + 上捕获，一步到位：从此松手必达
  if (dragState.dist > 15 && !dragState.sent && hasHost) {
    dragState.sent = true
    try { document.documentElement.setPointerCapture(dragState.pointerId) } catch { }
    try { window.chrome.webview.postMessage('pet:drag') } catch { }
    /* ⭐ 2026-11-10：拖她的时候气泡要**让开** ——
       否则气泡跟着她一起抖、一起甩，看着像贴了张纸条在飞。
       拖动开始淡出，松手淡入回来（用 .bb-out 走同一套过渡，不硬切）。 */
    try { if (bubbleEl) bubbleEl.classList.add('bb-out') } catch { }
    try { const tl = document.getElementById('pet-bubble-tail'); if (tl) tl.classList.add('bb-out') } catch { }
  }
})
function endPetDrag(e) {
  if (!dragState) return
  if (e && e.pointerId !== undefined && dragState.pointerId !== e.pointerId) return
  if (dragState.sent && hasHost) { try { window.chrome.webview.postMessage('pet:dragEnd') } catch { } }
  try { document.documentElement.releasePointerCapture(dragState.pointerId) } catch { }
  dragState = null
  /* 松手：气泡淡回来（如果这会儿还有话要说的话）。
     ⚠️ 只摘 .bb-out，不碰 display —— 让原来那条 hide 计时器继续管"什么时候藏"，
        否则拖动会把正在倒数的隐藏逻辑打乱。 */
  try {
    if (bubbleEl && bubbleEl.style.display !== 'none') bubbleEl.classList.remove('bb-out')
    const tl = document.getElementById('pet-bubble-tail')
    if (tl && tl.classList.contains('bb-on')) tl.classList.remove('bb-out')
  } catch { }
}
document.addEventListener('pointerup', endPetDrag)
document.addEventListener('pointercancel', endPetDrag)
window.addEventListener('blur', () => { if (dragState) endPetDrag() })

/* ⭐ 2026-10-27：换人格时留一行日志（排障用：主人报"换了没反应"就看这条） */
function logPersonaSwap(from, to) {
  try { window.__petLog && window.__petLog(`换人格：${from} → ${to}（弹幕池/表情一起换）`) } catch { }
}

/* 推送丢包兜底：10s 读一次内存态（正常情况下 __petOnState 已经即时应用过）。 */
const stateFallbackTimer = setInterval(() => {
  const j = stateRead()
  if (j) applyPushedState(j)
}, 10_000)

/* ── 状态应用（推送驱动）+ 弹幕开关 ──
   ⭐ 2026-11-08：宿主每 2s 整份推 pet-window-state.json（见 __petOnState），
   推送解析成功就立刻 applyPushedState(pushedState)，不用再等轮询去看。
   上面 stateFallbackTimer 是 10s 低频兜底（防推送丢包 / 状态文件暂时不在）。
   ⚠️ 逐帧执行时 LOCAL_GRACE_MS 的宽限判断必须保留，否则主人刚点的开关
      会被状态文件里的旧值顶回去（见 localChangedAt 的注释）。 */
/* ⭐ 2026-11-08：companionModeCache 提前声明 —— applyPushedState 可能在脚本
 * 还没跑到下面的陪伴模式函数时就被宿主第一次推送调用（TDZ 会整段中断）。 */
let companionModeCache = 'off'
/* ⭐ 2026-11-12：启动弹幕只执行一次（宿主状态每 500ms 推同一份）。 */
let launchBurstSeen = ''
function applyLaunchBurstState(j) {
  const lb = j && j.launchBurst
  if (!lb || !lb.burstId) return
  const id = String(lb.burstId)
  if (id === launchBurstSeen) return
  launchBurstSeen = id
  /* 状态文件里保存的是“最近一轮”，页面重载/隔天启动时不能把旧演出重放。 */
  if (Date.now() - (Number(lb.at) || 0) > 60_000) return
  /* 状态推送可能比弹幕模式同步早一拍；延后到本拍状态应用完再开演。 */
  setTimeout(() => {
    try { startLocalLaunchBurst(lb) } catch (e) {
      try { window.__petLog && window.__petLog('启动弹幕执行失败：' + String(e && e.message || e)) } catch { }
    }
  }, 0)
}
/* 🔴 2026-11-29 真机：通话开关在同一时刻既被写成「在通话」又被写成「不在」——
   抓到的证据是两条推送流的 `ts` 相差 10 秒（1795957934328 vs 1795957924335），
   也就是**一份旧快照迟到**，把刚开好的通话模式又按回去：
     · 页面一会儿进通话节奏、一会儿退出来 ⇒ 电话里冒出普通碎碎念（「存档好像没上去」）
     · 语音泵一会儿软停一会儿硬停 ⇒ 一句话都念不完整
   ⇒ 状态快照必须**单调**：ts 比已经应用过的还旧，就直接丢。
   （ts 是状态文件自己的时间戳，10 秒才变一次；相等是正常的，只丢"更旧"的。） */
let lastAppliedStateTs = 0
function applyPushedState(j) {
  if (!j) return
  const jts = Number(j.ts) || 0
  if (jts && jts < lastAppliedStateTs) {
    try {
      window.__petLog && window.__petLog('状态快照回退丢弃：ts=' + jts + ' < ' + lastAppliedStateTs)
    } catch { }
    return
  }
  if (jts) lastAppliedStateTs = jts
  /* 启动弹幕：先于普通状态应用，别等后面的慢逻辑。 */
  applyLaunchBurstState(j)
  /* ⭐ 2026-11-09 P1：第一次见面 —— 状态文件说还没确认称呼，就自动弹出聊天框。
   *   只弹一次；主人关掉后不会再弹（他在设置里改称呼走的是另一条路）。 */
  if (j.persona_meta && j.persona_meta.onboarding && !onboardingChatShown) {
    onboardingChatShown = true
    setTimeout(() => { try { openChatBarSilent() } catch { } }, 900)
  }
  visionOn = Boolean(j.vision_on)
  /* ⭐ 她的作息事实（P0-1）：宿主只报"深夜吗/多久没动/在放媒体吗"，睡不睡 dozeTick 判。 */
  pushedDoze = (j.doze && typeof j.doze === 'object') ? j.doze : null
  /* ⭐ 2026-11-12 亮相（研究依据 Comi「从天而降、挥手亮相」）：见面这一场挥个小手。
   *  宿主只在「有问候」那拍把 entrance 写 true（8 秒内加载都算数）；
   *  每个窗口会话只演一次（sessionStorage 记着），平时重启她只是安静回来。 */
  try {
    if (j.entrance === true && !window.sessionStorage.getItem('pet-entrance-done')) {
      window.sessionStorage.setItem('pet-entrance-done', '1')
      setTimeout(() => {
        try {
          if (state.actionUntil > Date.now()) return
          actionOverride = {
            patches: [
              { t: 0, p: { armY: 1, mouthForm: 0.85, eyeOpenL: 0.3, eyeOpenR: 0.3 } },
              { t: 450, p: { armY: 0.3 } },
              { t: 900, p: { armY: 1 } },
              { t: 1350, p: { armY: 0.3 } },
              { t: 1800, p: { armY: 0, mouthForm: 0 } },
            ],
            idx: 0, startAt: Date.now(), name: 'entrance',
          }
          state.actionUntil = Date.now() + 1900
        } catch { }
      }, 900)
    }
  } catch { }
  /* 陪伴模式按钮跟着推送走（原来单独 10s 轮询 /pet/companion/state）。 */
  if (typeof j.companionMode === 'string' && j.companionMode !== companionModeCache) {
    companionModeCache = j.companionMode
    updateCompanionButton()
  }
  /* ⭐ 弹幕出现方式：面板/右键改完，2 秒内跟状态文件对齐。 */
  if (typeof j.danmakuForm === 'string'
    && Date.now() - localChangedAt.danmakuForm > LOCAL_GRACE_MS) {
    const wantForm = normalizeGlobalDanmakuForm(j.danmakuForm)
    if (wantForm !== danmakuForm) setDanmakuForm(wantForm, true)
  }
  if (j.on === false) { window.close && window.close(); return }
  /* ⭐ 形象热切换（B3）：psd_url 非空 = 导入形象（key = sprite_dir|psd_url）；
   *    psd_url 空 = 内置小鱼 —— 跟首帧兜底加载同一个 key（builtin-fallback），
   *    不然首轮询会拿绝对 Windows 路径去 fetch（必然 unknown scheme）弹满屏红字。
   *    切回内置时也走相对路径兜底重载，行为跟首帧完全一致。 */
  const skinKey = j.psd_url ? (j.sprite_dir || '') + '|' + j.psd_url : 'builtin-fallback'
  if (j.sprite_dir && skinKey !== loadedSkinKey) {
    loadedSkinKey = skinKey
    if (j.psd_url) initModel(j.sprite_dir, j.psd_url)
    else initModel('../../assets/pet/sprite', '../../assets/pet/sprite/model.psd')
  }
  /* 语音档案 + 试听暂停：跟着状态文件走，2 秒内生效。 */
  voiceProfile = (j.voice_profile && typeof j.voice_profile === 'object') ? j.voice_profile : null
  if (j.instance) petInstance = String(j.instance)
  skinExpressions = Array.isArray(j.skin_expressions) ? j.skin_expressions : []
  skinActions = Array.isArray(j.skin_actions) ? j.skin_actions : null
  skinRig = (j.skin_rig && typeof j.skin_rig === 'object') ? j.skin_rig : null
  applySkinRigLive()
  const vpAt = Number(j.voice_pause_at) || 0
  if (vpAt > lastVoicePauseAt) {
    lastVoicePauseAt = vpAt
    /* __DUCK__ 会同时写 activity 和 voice_pause_at；通话里这一拍必须走软停，
       否则轮询先按 voice_pause_at 硬砍，后面 activity 里的软停就来不及了。
       ⚠️ 同一条 duck 只认一次：轮询每 2 秒重读一次，不认重就会把她反复停住。 */
    const duckText = String(j.activity || '')
    const softDuck = (typeof voiceCallMode !== 'undefined' && voiceCallMode)
      && /^__DUCK__/.test(duckText)
    if (!softDuck || acceptCallDuck(duckText)) {
      try { window.__petPauseVoice && window.__petPauseVoice(softDuck ? { soft: true } : undefined) } catch { }
    }
  }
  /* ⭐ 2026-11-14 通话模式：状态文件 call.on 一开，页面 2 秒内切到"对话节奏"。
   *   没有这个字段就是普通模式，行为完全不变。 */
  if (j.call && typeof j.call === 'object' && typeof j.call.on === 'boolean') {
    /* 排障：真机出现过「同一时刻一条说在通话、一条说不在」。把这句的**来源**打出来 ——
       on/at/ts 是同一份状态还是两份？pushed=是不是推送来的那一份？ */
    try {
      window.__petLog && window.__petLog(
        'call state src: on=' + j.call.on + ' at=' + (Number(j.call.at) || 0)
        + ' phase=' + String(j.call.phase || '') + ' ts=' + (Number(j.ts) || 0)
        + ' pushed=' + (j === pushedState))
    } catch { }
    try { setVoiceCallMode(j.call.on, j.call.phase, j.call.greet) } catch { }
    /* ⭐⭐ 2026-11-29 预合成：宿主在豆包还在说（PARTIAL）的时候就把回复算好了，
       这里顺手把**音频**也合成好 ⇒ 轮到她说的时候直接命中缓存，首声 0~100ms。
       实测：合成 1.9 秒（1.2~1.6 秒是建连），豆包一段话 12~20 秒，够合成好几句。
       ⚠️ 同一句只预热一次 —— 状态每 2 秒整份推一次，不挡就会反复合成同一句。 */
    try {
      const warm = String(j.call.prewarm || '').trim()
      if (warm && warm !== lastCallPrewarm) {
        lastCallPrewarm = warm
        prewarmCallText(warm)
      }
    } catch { /* 预热失败就按原路等合成，不影响说话 */ }
  }
  // ⭐ 她的所思所想（主人定的设计初衷）：每拍都兜一次
  pollActivityFromState(j)
  /* ⭐⭐ 直播弹幕/礼物：**只在直播间模式**才轮询。
   *   🔴 原来这里是 `if (j.live === true) setLivePolling(true)` ——
   *      只要宿主那边有直播源就自己开轮询，**不管什么模式**。
   *      ⇒ 主人说"现在是默认模式"，可她的嘴已经在念直播间的评论了
   *         （普通模式下不该这样 —— 她的嘴归她自己）。
   *   ⇒ 现在：**只有字幕模式 = live 才轮询**；普通模式就停。
   *   ⚠️ 判据是**字幕模式**，不是"有没有直播源"——
   *      有源 ≠ 要念（那是另一个插件在采集，跟她的嘴没关系）。
   *
   * 🔴🔴🔴 2026-10-27 主人：「文本输入后而且小鱼没有回应我」——**真凶就在这**
   *   这两行原来**在字幕模式同步之前**（同步在下面 1200 行左右）。
   *   而 `subtitleMode` 是**页面内存里的变量**，不是状态文件的实时值：
   *     · 页面刚起来 / 刚重载 ⇒ `subtitleMode` 还是初始的 'normal'
   *     · 第一次轮询读到文件里是 'live'，但**这时候判断用的还是 'normal'**
   *       ⇒ `setLivePolling(false)` ⇒ **直播轮询根本没开**
   *     · 等下面的代码把 `subtitleMode` 同步成 'live' 时，
   *       这一行已经执行完了 —— 下一拍（2 秒后）才会再判一次
   *       ⇒ 理论上会自愈，但**重载后那一拍里主人打的字已经丢了**
   *          （注入的评论进 injectBuf，但页面没轮询就取不到）
   *   ⇒ 修法：把"要不要轮询"挪到**字幕模式同步之后**，用同步好的值判断。
   *     下面 `setSubtitleMode` 里也会调一次 setLivePolling（双保险）。 */
  /* 🔴🔴🔴 2026-10-27 修「切人格弹幕要立即生效」—— **顺序反了**。
   *
   *   原来：
   *     ① 先「收新人设」（要求 j.personaDoc.id === state.persona）
   *     ② 再「切换人格」（state.persona = next）
   *   时序（文件里已经是 esfp，页面还是 infp）：
   *     第①步判断 esfp === infp → **不成立** ⇒ 新人设被丢掉
   *     第②步才把 state.persona 改成 esfp —— 但档案已经丢了
   *   ⇒ 要等**下一拍**才用上新人设，而弹幕池已经按旧档案铺好了
   *     ⇒ 主人看到的就是"切了人格弹幕没变"。
   *
   *   ✅ 现在：**先切人格 + 清掉旧档案，再收新档案，最后重置弹幕池**。
   */
  if (typeof j.persona === 'string' && j.persona && j.persona !== state.persona) {
    /* ⭐ 2026-11-10 多自定义角色：`custom` 和 `custom-*` 都是合法人格 id。
     *   以前只认 PERSONAS（页面里写死的 6 个）⇒ 主人建了第二个角色，
     *   页面收到 'custom-2' 会当成不认识 → 回退 infp ⇒ 她"切不过去"。
     *   ⚠️ 但也不能什么都认：不认识的（拼错/别的插件乱写）仍然回 infp。 */
    const next = (j.persona in PERSONAS || /^custom(?:-[a-z0-9][a-z0-9_-]{0,31})?$/.test(j.persona))
      ? j.persona : 'infp'
    if (next !== state.persona) {
      logPersonaSwap(state.persona, next)
      state.persona = next
      state.cfg = state.cfg || {}
      state.cfg.persona = next
      // 旧档案立刻作废（否则下面收新档案的条件还会被旧的挡住）
      window.__petPersonaDoc = null
      // 表情表是按 state.persona 现取的，不用重建；但当前按住的表情要撤
      try { exprActive = null; exprUntil = 0; exprStartedAt = 0; exprHoldMs = 0 } catch { }
      /* 换人 ⇒ 情绪脸也要重算（新角色可能有自己的 MBTI / 表情偏好） */
      try { moodFace = null } catch { }
    }
  }
  /* ⭐ 采纳后端推来的人设（personas/*.json）—— 台词的权威来源。
   * ⚠️ 必须放在「切人格」**之后**：切完 state.persona 才是新的，
   *    这时候 id 才对得上（顺序反了就是上面那段说的 bug）。 */
  if (j.personaDoc && typeof j.personaDoc === 'object'
    && j.personaDoc.id === state.persona && j.personaDoc.lines) {
    /* 🔴🔴🔴 2026-10-28 修（我加"弹幕池换新"日志时抓到的真 bug）：
     *
     *   原来这里比的是**对象身份** `window.__petPersonaDoc !== j.personaDoc`，
     *   而状态**每 2 秒重新 parse 一次** ⇒ 每次都是新对象 ⇒ changed **恒为 true**
     *   ⇒ 弹幕池每 2 秒被倒空重铺（下面注释里明确说"不能每拍都重置"，
     *     等于这条保护从来没生效过）。
     *
     *   实测证据（trace.txt）：14:28:58 / 14:29:00 / 14:29:02 … 每 2 秒一条
     *   「弹幕池换新：live / infp / 43 句」。
     *   后果：洗牌袋永远走不完一轮 ⇒ 翻来覆去就那几句；队列每 2 秒被清空一次。
     *
     *   ✅ 现在比**内容指纹** __ph（后端按 personas/*.json 内容算的 hash）：
     *     人格换了 / json 改过 ⇒ 换池子；只是重新 parse ⇒ 不动。
     */
    const prevDoc = window.__petPersonaDoc
    const stamp = String(j.personaDoc.__ph || '')
    const changed = !prevDoc || prevDoc.id !== j.personaDoc.id
      || String(prevDoc.__ph || '') !== stamp
    window.__petPersonaDoc = j.personaDoc
    /* 新档案到手 ⇒ 弹幕池立刻换掉（不然还在飘上一个人的话）。
     * ⚠️ 只在**真的换了**的时候重置 —— 每拍都重置的话，
     *    弹幕会一直在"刚铺好又被倒掉"的状态，屏幕上一条都飘不完。 */
    if (changed) {
      try { resetDanmakuPhrases() } catch { }
    }
  }
  /* ⏸️ 2026-12-05 主人：「好好想一下，先暂停这个功能开发」——状态台词先停用。
   *   原来的 30 秒轮播整段停掉：run/watch/error 状态不再自动弹台词（一句都不出现）。
   *   ⚠️ 人格文件 personas/*.json 里的 lines.* 原样保留，想恢复时把这层注释去掉、
   *      按新规则重写触发条件即可。动作/道具/表情不在这一段，照常跟状态联动。 */
  /*
  if (!state.repair && !isLiveSubtitle()) {
    const link = (j.link && j.link.state) || 'idle'
    const nowSec = Date.now() / 1000
    if ((link === 'run' || link === 'watch' || link === 'error') && nowSec - state.lastAutoAt > 30) {
      bubble(pick(P(link)), 5000, PRIO.quip); state.lastAutoAt = nowSec
    }
  }
  */
  // ⭐ 弹幕三态（主人 2026-10-25）：从干净的状态文件恢复 & 跟随外部改动。
  //    注意这里**不能**直接改 display（会和 setDanmakuMode 抢），统一交给它。
  const wantMode = (typeof j.danmakuMode === 'string' && ['off', 'local', 'full'].includes(j.danmakuMode))
    ? j.danmakuMode
    : (j.danmaku === true ? 'local' : 'off')
  /* 🔴🔴🔴 2026-10-25 晚 「弹幕模式，出问题了，会消失」的**真正主因**就在这。
   *
   *  这个轮询每 2 秒跑一次，会读 pet-window-state.json 里的 danmakuMode；
   *  而那个字段是 **keeper 每 10 秒全量重写**状态文件时按 cfg 生成的。
   *  主人刚点开弹幕（页面本地开 + 写 pet-cmd.json），keeper 还没跑下一拍，
   *  cfg 仍是 off ⇒ **2 秒后这里就把刚开的弹幕按回 off**。
   *  主人看到的就是"亮一下 → 没了"，而且不知道为什么。
   *
   *  ✅ 修法：页面自己**主动**改过之后进入静默期（DM_GRACE_MS）。
   *     静默期内忽略文件里的旧值，等 keeper 把 cfg 写回正确值再恢复同步。
   *     两边最终仍然一致，只是不会自己顶掉自己刚做的操作。
   */
  // ⭐ 语音开关同步（面板/状态文件改的，这边要跟上）
  //    🐛 同一个坑，而且更隐蔽：voiceOn 被扳回 false 之后，嘴型驱动那段整块不跑，
  //    看起来像"振幅分析坏了"，实际是开关被顶掉了。排查时先看 __voiceStats().on。
  if (typeof j.voice === 'boolean'
    && Date.now() - localChangedAt.voice > LOCAL_GRACE_MS
    && j.voice !== voiceOn) setVoice(j.voice, true)
  if (typeof j.voiceName === 'string' && j.voiceName) voiceName = j.voiceName
  if (typeof j.voiceSystem === 'string' && j.voiceSystem) voiceSystem = j.voiceSystem
  /* 情绪余温：跟着状态文件走（看小说/听音乐/看片后被内容带起来的情绪）。 */
  if (j.mood && typeof j.mood === 'object') applyMood(j.mood)
  /* ⭐ 2026-11-10：任务/后台结果 = "她在回答你"，用回话通道念（高优先级、普通气泡样式）。
     以前这类结果写进 activity（状态播报，优先级低、还会被状态源顶掉）⇒ 主人觉得"答错频道"。 */
  if (j.reply && typeof j.reply === 'object' && j.reply.at) {
    const at = Number(j.reply.at) || 0
    if (at > lastReplyStateAt) {
      lastReplyStateAt = at
      const rt = String(j.reply.text || '').trim()
      /* ⭐ 2026-11-14 防重复：chatSend 已经把 /pet/chat 的 say 直接说出来了；
       *   状态文件里的 reply 是同一句的落盘副本，晚一拍回来会**再念一遍**。
       *   文本可能只差一个标点（实测 87 vs 88 字），所以按归一化文本比。 */
      const sameAsSpoken = rt && lastReplyText
        && normSayText(rt) === normSayText(lastReplyText)
        && Date.now() - lastReplySpokenAt < 15_000
      if (rt && !sameAsSpoken) {
        lastReplyText = rt
        lastReplySpokenAt = Date.now()
        /* 🔴 2026-11-14：通话中这个落盘副本也不许出声/打断（同 chatSend 的修法） */
        if (typeof voiceCallMode !== 'undefined' && voiceCallMode) {
          try { bubble(rt, Math.max(2600, Math.min(6000, rt.length * 160)), PRIO.say) } catch { }
        } else {
          try { sayIt(rt, { interrupt: true }) } catch { /* 说失败不影响状态 */ }
        }
      }
    }
  }
  if (j.speech_state && typeof j.speech_state === 'object') applySpeechState(j.speech_state)
  /* 🔴 2026-10-26：弹幕聊天模式也要跟状态文件对齐（以前压根没人管它）。
   *   静默期内的旧值不认（那是主人刚改完还没落盘的那一拍）。 */
  if (typeof j.chatViaDanmaku === 'boolean'
    && Date.now() - localChangedAt.chatViaDanmaku > LOCAL_GRACE_MS
    && j.chatViaDanmaku !== chatViaDanmaku) {
    chatViaDanmaku = Boolean(j.chatViaDanmaku)
    state.cfg = state.cfg || {}
    state.cfg.chatViaDanmaku = chatViaDanmaku
  }
  /* ⭐ 2026-10-27：预设弹幕开关（关掉只飘联动）。
     跟上面同一个坑：刚点完会被回灌顶掉 ⇒ 进静默期。
     ⚠️ 这里只**跟状态对齐**，不主动写回（写回在 setPresetDanmaku 里）。 */
  if (typeof j.danmakuPresetOff === 'boolean'
    && Date.now() - localChangedAt.presetDm > LOCAL_GRACE_MS
    && j.danmakuPresetOff !== presetDmOff) {
    presetDmOff = Boolean(j.danmakuPresetOff)
    dmAutoFill = !presetDmOff   /* 2026-11-11：预设弹幕恢复（只用于调试，不影响她的碎碎念） */
    /* 状态回灌成"关"时，把队列里还没发的预设台词清掉；
       否则页面刚启动那批预设还会继续飘，看起来像默认关闭没生效。 */
    if (presetDmOff) {
      for (let i = dmQueue.length - 1; i >= 0; i--) {
        if (!dmQueue[i] || !dmQueue[i].strong) dmQueue.splice(i, 1)
      }
    }
  }
  /* ⭐ 2026-11-15：局域弹幕数量档跟全局「弹幕数量」同步（pushedState 已由宿主
     用 config.json 权威值覆盖过，可信）。页面自己不改这个值，不需要静默期。 */
  if (typeof j.danmakuDensity === 'string'
    && ['low', 'normal', 'high', 'shield'].includes(j.danmakuDensity)) {
    danmakuDensity = j.danmakuDensity
  }
  if (Date.now() < danmakuUserUntil) return
  if (wantMode !== danmakuMode) setDanmakuMode(wantMode, true)   // true = 来自状态，不回写 cmd
  else updateDanmakuButton()                                       // 状态没变也刷新一下（首帧也要画）
  /* ⭐⭐ 字幕模式同步（2026-10-26）：跟弹幕三态**同一个坑**（静默期）。
   *   主人刚点完，2 秒后的状态回灌会把它按回去 ⇒ 看着像"点了没反应"。
   *   ⇒ 静默期 + 同一个 setSubtitleMode 入口。 */
  const wantSub = (j.subtitleMode === 'live') ? 'live' : 'normal'
  if (Date.now() >= subtitleUserUntil && wantSub !== subtitleMode) {
    setSubtitleMode(wantSub, true)
  } else {
    updateSubtitleButton()
  }
  /* ⭐⭐ 2026-10-27：**轮询的开关必须放在字幕模式同步之后**。
     上面刚把 subtitleMode 同步成权威值（可能刚从 normal → live），
     这里再判才准。原来这两行在同步之前 ⇒ 页面刚起来那一拍用旧值判断
     ⇒ 直播间模式下**轮询根本没开** ⇒ 主人打的字永远没人取
     （「文本输入后而且小鱼没有回应我」的真凶）。
     ⚠️ setSubtitleMode 内部也会调一次（切换时立刻生效），这里是每拍的兜底，
        两处都留：只留一处的话，另一条路径（状态回灌 / 手动切换）会漏。 */
  if (subtitleMode === 'live') setLivePolling(true)
  else setLivePolling(false)
  /* 问话放最后：即使 early-load 时 askShownId 等还没初始化（会抛），
   * 也不影响上面这些状态先落地。pollAskOnce 还有 3s 兜底。 */
  applyAskFromState(j)
}

/* ── 模型加载（PSD → rig → WebGL）── */
async function initModel(spriteDir, psdUrl, opt = {}) {
  try {
    /* ⭐（B32）渲染器只建一次；换形象先释放旧纹理再建新层 ——
     *  长会话反复切换不吃穿 GL 内存（原版 app.js 的 dispose 纪律）。 */
    if (!renderer) renderer = window.RigRenderer.create(gl)
    const psd = psdUrl || (String(spriteDir).replace(/\/?$/, '') + '/model.psd')
    state.cfg = state.cfg || {}; state.cfg.sprite_dir = spriteDir
    const rig = await loadPsd(psd)
    /* ⭐（B32）旧层的纹理/网格先释放，再建新层。 */
    try { for (const L of layers) renderer.dispose(L) } catch { }
    currentRig = rig
    layers = prepareLayers(rig)
    hasEyeClose2 = layers.some((L) => L.bn === 'eye_close2')
    /* ⭐ 2026-11-10 换形象 ⇒ 表情能力缓存作废，重新探测（新形象可能没有眉毛）。 */
    faceSlots = null
    try {
      const cap = window.__petFaceCapability()
      if (cap && cap.ready && !cap.ok) {
        window.__petLog && window.__petLog('形象表情能力：' + cap.hint)
      }
    } catch { }
    applySkinLayerSettings()
    applyAnchors(rig)
    CW = rig.canvas.w; CH = rig.canvas.h
    cv.width = CW; cv.height = CH
    /* ⭐（B7）Studio rig 的默认参数作为待机基线：改了角度/视线/手臂，idle 就是那个姿态。 */
    const base = Object.assign({}, P_DEFAULTS, (skinRig && skinRig.params) || {})
    cur = Object.assign({}, base); T = Object.assign({}, base)
    state.loaded = true
    // ⭐ 自证：模型真起来了（宿主/排障脚本靠它区分"加载失败"和"她在别处"）
    window.__petLoadState = 'ok'
    window.__petLoadInfo = { layers: rig.layers.length, w: CW, h: CH }
    bubble(`引擎就绪：${rig.layers.length} 层 · 载入 ${CW}×${CH}`, 60000, PRIO.quip)
  } catch (err) {
    console.error('模型加载失败', err)
    window.__petLoadState = 'err'
    window.__petLoadError = String(err && err.message || err)
    /* ⭐（B24）首帧兜底（quiet）失败不挂红条不冒泡 —— 全新机器上本来就没有内置素材，
     *   2 秒后热切换会去载真正的形象；这时候弹"穿不上"只会吓人。真形象加载失败仍会大声报。 */
    if (opt.quiet) return
    // 🔴 诊断可见化：错误直接挂 DOM（无头自检/主人排障都能看到）
    const d = document.createElement('div')
    d.id = 'load-error'
    d.textContent = '模型加载失败: ' + String(err && err.message || err)
    d.style.cssText = 'position:fixed;top:8px;left:8px;color:#f87171;font:12px monospace;z-index:99;background:#000a;padding:6px;max-width:80%;white-space:pre-wrap'
    document.body.appendChild(d)
    bubble('呜…新身体穿不上', 60000, PRIO.quip)
  }
}

/* ⭐ 渲染自检（宿主排障用）：在**同一帧内**读像素。
   🔴 为什么不能直接在任意时刻 readPixels：WebGL 默认 preserveDrawingBuffer=false，
   帧一提交缓冲就被清空，事后读到的必然是 0（我 2026-10-25 就这样误判过一次）。
   所以这里排进 rAF，紧跟 render() 之后立刻读。 */
window.__petPixels = function () {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      try {
        const W = cv.width, H = cv.height
        const px = new Uint8Array(4 * W * H)
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px)
        let n = 0, mx = 0
        for (let i = 3; i < px.length; i += 4) { if (px[i] > 8) n++; if (px[i] > mx) mx = px[i] }
        resolve({ w: W, h: H, opaque: n, maxA: mx, pct: Math.round(n * 1000 / (W * H)) / 10, layers: layers.length, loaded: !!state.loaded })
      } catch (e) { resolve({ error: String(e && e.message || e) }) }
    })
  })
}

/* ⭐ 画布尺寸自算（主人 2026-10-25「文本框显示不完全」的配套修复）
   ──────────────────────────────────────────────────────────────
   宿主把她窗口改成「上面气泡带 + 下面正方形画布 + 左右气泡余量」：
       窗口高 = 画布 + 气泡带      窗口宽 = 画布 + 左右余量×2
   画布边长必须是**窗口高 - 气泡带**，且不能超过窗口宽（否则横向溢出）。
   宿主会注入 --bubble-band；这里兜底算一次，保证 #gl / #pet 永远跟画布对齐、
   人物不变形（之前写 width:100% 会按窗口宽撑大，人物变大且和命中区错位）。 */
function layoutCanvas() {
  const vw = window.innerWidth, vh = window.innerHeight
  const cs = getComputedStyle(document.documentElement)
  const band = parseFloat(cs.getPropertyValue('--bubble-band')) || 0
  const foot = parseFloat(cs.getPropertyValue('--foot-gap')) || 0
  // 画布 = min(窗口宽, 窗口高 - 气泡带 - 脚位)；>=80 防止极端情况算出 0
  const side = Math.max(80, Math.min(vw, vh - band - foot))
  document.documentElement.style.setProperty('--canvas-w', side + 'px')
}
layoutCanvas()
window.addEventListener('resize', layoutCanvas)
/* ⭐ 2026-11-10：窗口尺寸变了 ⇒ 气泡可用高度也变了，立刻重算（不然长句会被切） */
window.addEventListener('resize', () => { try { layoutBubble() } catch { } })
window.__petLayout = layoutCanvas   // 宿主注入几何后叫一次（见 PetHost.cs NavigationCompleted）

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐ 字幕（气泡）—— 按**优先级排队**，不再互相顶掉（2026-10-26 重做）
   ──────────────────────────────────────────────────────────────────────
   主人原话：「字幕模式还是有点问题，你怎么设计的」

   ## 旧设计错在哪（这不是"有点问题"，是结构错）
     全页面**26 处**都直接往同一个 #pet-bubble 里写，谁后写谁覆盖：
       · 她回你一句话，正在逐字冒
       · 你点了下她 → 一句"诶嘿嘿" **立刻把回话顶掉**
       · 2 秒后状态轮询又顶回来
     而且第 1010 行有个 `activityPinned`，注释写着"别被普通泡泡顶掉" ——
     实际全文 3 次出现**全是赋值，一次都没被读过**。那句注释描述的机制根本不存在。
     ⇒ 所以主人看到的就是"话会消失""被顶掉"。

   ## 新设计：一个队列 + 四个优先级
       3  回话 / 日记朗读 / 思考中   ← 她"正在说"的东西，最高
       2  所思所想（常驻）           ← 主人要持续看见她在干嘛
       1  状态播报 / 动作台词         ← 可有可无的碎话
       0  操作提示（换人格/按钮条…）   ← 最不重要的确认回执

     · 高优先级的**不许**被低优先级顶掉（这是修好的核心）
     · 同级之间后来的说话（她换了一句话）⇒ 允许替换
     · 低优先级想说话，而高优先级正在说 ⇒ **丢弃**（不是排队等 ——
       等它说完再说"按钮条藏好了"只会更莫名其妙）

   ## 和"常驻"的关系
     prio 2（所思所想）是常驻：不自动消失，直到有更高优先级的话来说，
     说完了它**自己回来**（rememberActivity）。主人要的是"持续看见她在干嘛"，
     所以它是**底噪**，不是一条消息。
   ══════════════════════════════════════════════════════════════════════ */
const PRIO = { hint: 0, quip: 1, activity: 2, say: 3 }
/* 收礼物时按人格给一个开心表情（不是随机抽到「担心」那种）。 */
/* 收礼物时的开心表情：从**当前人格真实拥有**的表情里挑，不再按人格写死一张表。
 *   —— 自定义角色/新加表情也能选对，不会因为查不到就默认 'smile'。 */
const GIFT_HAPPY_PRIORITY = ['grin', 'laugh', 'smile', 'usume', 'cheer', 'wink', 'approve', 'nod', 'smirk', 'surprise']
function giftExpressionName() {
  const names = new Set(personaExpressions().map((e) => String(e && e.name || '')))
  return GIFT_HAPPY_PRIORITY.find((n) => names.has(n)) || 'smile'
}
let bubbleTimer = null
let bubblePrio = -1        // 当前气泡里那句话的优先级
let bubbleTyping = false   // 正在逐字冒（冒字期间不许别人插队）
/* ⭐⭐ 2026-11-10 气泡「出现 / 消失」的时机（主人：「美化及出现的时机，
   什么时候出现什么时候消失」）
   ──────────────────────────────────────────────────────────────
   ## 旧版什么时候消失
     `bubbleTimer = setTimeout(hideWhenQuiet, 6000)` —— 冒完字硬等 **6 秒**。
     语音关着的时候，6 秒太黏（一句话说完杵在那儿，像卡住了）；
     语音开着的时候又靠 400ms 轮询去等语音 —— 两套逻辑混在一起，很难说清。
   ## 现在
     **说完 + 语音放完 → 再停 800ms → 淡出（190ms）**
       · 语音关：冒完字 800ms 后消失（不再是 6 秒）
       · 语音开：等语音真的放完，再 800ms（不会"声音还在响、字没了"）
       · 30 秒硬上限保留（音频卡死不能永远挂着）
     这 800ms 是"余韵"——人说完话不会立刻消失，会停一下再走。
   ## 淡出而不是硬切
     `hideBubbleSoft()` 先加 .bb-out（opacity 0 + 微缩），190ms 后才 display:none。
     硬切（直接 display='none'）会让人觉得"字被抢走了"。 */
const BUBBLE_LINGER_MS = 800      // 说完之后停留多久（余韵）
const BUBBLE_FADE_MS = 190        // 淡出时长（跟 CSS transition 对齐）
/* ⭐ 2026-11-11：走"静态兜底显示"的 activity（她正忙 / 太长 / sayIt 出错）
 *   也要有寿命 —— 以前是 ms=0 永久。6 秒够读完一句，跟正常说话的量级一致。 */
const BUBBLE_FALLBACK_MS = 6000
let bubbleFadeTimer = null

/** 软隐藏：先淡出，再 display:none。重复调用安全（会取消上一次）。 */
function hideBubbleSoft(immediate) {
  if (bubbleFadeTimer) { clearTimeout(bubbleFadeTimer); bubbleFadeTimer = null }
  if (!bubbleEl) return
  const tail = document.getElementById('pet-bubble-tail')
  if (immediate) {
    bubbleEl.classList.remove('bb-out')
    bubbleEl.style.display = 'none'
    if (tail) { tail.classList.remove('bb-out', 'bb-on'); tail.style.display = 'none' }
    bubblePrio = -1
    return
  }
  bubbleEl.classList.add('bb-out')
  if (tail) tail.classList.add('bb-out')
  bubbleFadeTimer = setTimeout(() => {
    bubbleFadeTimer = null
    bubbleEl.style.display = 'none'
    bubbleEl.classList.remove('bb-out')
    if (tail) { tail.classList.remove('bb-out', 'bb-on'); tail.style.display = 'none' }
    bubblePrio = -1
  }, BUBBLE_FADE_MS)
}

/* ⭐ 气泡尾巴：跟着气泡一起出现/消失，并且跟着情绪变色。
   为什么是独立元素：气泡现在 overflow-y:auto，贴在外面的伪元素会被裁掉。 */
function syncBubbleTail(show) {
  try {
    let tail = document.getElementById('pet-bubble-tail')
    if (!tail) {
      tail = document.createElement('div')
      tail.id = 'pet-bubble-tail'
      /* 插在 #pet 里、气泡之前 —— 保证它跟气泡同一个层叠上下文、同一个定位父级 */
      const host = document.getElementById('pet')
      if (!host || !bubbleEl) return
      host.insertBefore(tail, bubbleEl)
    }
    if (!show) { tail.classList.remove('bb-on', 'bb-out'); tail.style.display = 'none'; return }
    const mood = bubbleEl.getAttribute('data-mood')
    if (mood) tail.setAttribute('data-mood', mood)
    else tail.removeAttribute('data-mood')
    tail.classList.remove('bb-out')
    tail.classList.add('bb-on')
    tail.style.display = 'block'
  } catch { }
}

/* ⭐⭐⭐ 2026-11-10 长气泡的**三级让路**（主人：「很多字的时候确保无bug」）
   ──────────────────────────────────────────────────────────────
   ## 真 bug（不是审美）
     气泡定位 `bottom: calc(100% - --bubble-lift)` = 贴她头顶。
     窗口 440×600 / 画布 240 贴底 ⇒ 气泡底边约在 y=166，
     **可用垂直空间只有 166px**；而 CSS 写的是 `max-height:78vh`（468px），
     `overflow:hidden` 又没有滚动条 ⇒ 超过 166px 的部分**被窗口顶边切掉**，
     主人永远看不到她说的话的前半截。
   ## 三级让路（永远不裁字）
     ① 宽度：短句按内容宽；长句撑到 96vw 再换行（现在 499px，一行约 38 字）
     ② 上移：气泡太高时，底边从"她头顶"退到"画布顶边"，可用高度 166 → 290
     ③ 滚动：还是放不下 ⇒ 内部滚动（滚动条隐藏 + 底部渐隐），字一定看得完
   ## 高度怎么算（不写死）
     `--bubble-max-h` = min(
       宿主报的"气泡带在屏幕上还剩多少"（pet:band，防止窗口被推出屏幕）,
       气泡底边到窗口顶的真实距离
     ) − 余量
     每帧/每次写入文字都重算，窗口被拖动也立刻跟上。 */
const BUBBLE_GAP = 8              // 气泡与窗口顶之间至少留这么多
let bubbleBandAvail = -1          // 宿主报的"屏幕上可用气泡带高度"（-1 = 还没收到）

/** 算出气泡当前真实可用的最大高度，写到 --bubble-max-h，并处理"上移让路"。 */
function layoutBubble() {
  try {
    if (!bubbleEl || bubbleEl.style.display === 'none') return
    const vh = window.innerHeight || 600
    /* 气泡底边的 y 坐标（CSS px）：
       气泡是 #pet 的子元素，bottom 相对 #pet 的顶边算 ⇒ 底边 = 画布顶 - lift。
       画布顶 = vh - footGap - canvasW。 */
    const cs = getComputedStyle(document.documentElement)
    const foot = parseFloat(cs.getPropertyValue('--foot-gap')) || 190
    const canvasW = parseFloat(cs.getPropertyValue('--canvas-w')) || 240
    const lift = parseFloat(
      (bubbleEl.style.getPropertyValue('--bubble-lift') || '0').replace('px', '')) || 0
    const canvasTop = Math.max(0, vh - foot - canvasW)
    let bottomY = canvasTop - lift           // 气泡底边（贴她头顶）
    /* ② 上移让路：贴头顶放不下 ⇒ 退到画布顶边（多出 lift 那么多空间）。
       判据用"上次量到的高度"，没有就先用 0（第一次总是贴头顶，量完再调）。 */
    const wantH = bubbleEl.scrollHeight || 0
    if (wantH > 0 && wantH + BUBBLE_GAP > bottomY) {
      bottomY = canvasTop                 // 退到画布顶
    }
    /* ① 硬上限：底边到窗口顶的距离；再被宿主报的"屏幕上还剩多少"压一次 */
    let maxH = Math.max(40, bottomY - BUBBLE_GAP)
    if (bubbleBandAvail >= 0) maxH = Math.min(maxH, Math.max(40, bubbleBandAvail - BUBBLE_GAP))
    bubbleEl.style.setProperty('--bubble-max-h', Math.round(maxH) + 'px')
    /* ③ 滚动兜底：内容比上限高 ⇒ 加渐隐提示 */
    const over = bubbleEl.scrollHeight > bubbleEl.clientHeight + 1
    bubbleEl.classList.toggle('is-scroll', over)
    /* 尾巴跟着气泡实际底边走（上移让路后气泡底边变了，尾巴不能留在半空） */
    const tail = document.getElementById('pet-bubble-tail')
    if (tail) {
      const liftPx = Math.max(0, vh - foot - canvasW - bottomY)
      tail.style.setProperty('--bubble-lift', liftPx + 'px')
    }
  } catch { }
}
window.__petLayoutBubble = layoutBubble

/* ⭐⭐⭐ 2026-11-10 超长文本**自动分段**（主人：「播放长条气泡，就是很多字的时候的测试」）
   ──────────────────────────────────────────────────────────────
   ## 为什么不靠"内部滚动"兜住一切
     气泡高度上限约 290px ≈ 14 行 × 38 字 ≈ **530 字**。再长就必须滚。
     可气泡是 `pointer-events:none`（故意不挡鼠标），主人**滚不动它** ——
     滚不动的滚动区 = 看不见的字。所以超过一屏的文本必须**分段念**。
   ## 分段规则（都是保守值，宁可多分一段也不要切字）
     · 只有 **> 400 字**才分段（正常回复几十字，永远走不到这里）
     · 每段 ≤ 200 字（约 5 行，一屏放得下，绝不需要滚）
     · **优先在句末切**（。！？；\n…）—— 不能把一句话拦腰截断
     · 找不到句末就退回按长度硬切（但避开英文单词中间）
     · 段与段之间走 speakQueue，每段 320ms 接着念（跟连说两句话一样）
   ## 为什么不在这里等语音
     长文本的语音由 TTS 管线自己切成多段念，它比气泡慢得多。
     如果每段都等"整段语音放完"，气泡会卡住不动。
     ⇒ 分段续播的项带 `noVoiceWait: true`：**气泡先走，语音自己跟**。
       字始终在屏幕上（下一段接着显示），不会出现"声音还在响、字没了"。 */
const BUBBLE_SPLIT_AT = 400       // 超过这个字数才分段
const BUBBLE_SEG_MAX = 200        // 每段最长多少字

/** 把长文本切成若干段（≤200 字，优先在句末切）。短文本返回空数组。 */
function splitBubbleText(t) {
  const s = String(t || '')
  if (s.length <= BUBBLE_SPLIT_AT) return []
  const out = []
  let rest = s
  while (rest.length > BUBBLE_SEG_MAX) {
    /* 在 [SEG_MAX*0.5, SEG_MAX] 里从后往前找句末标点 —— 太靠前会把句子切碎 */
    const from = Math.floor(BUBBLE_SEG_MAX * 0.5)
    let cut = -1
    for (let k = BUBBLE_SEG_MAX; k >= from; k--) {
      if (/[。！？；!?;\n]/.test(rest.charAt(k - 1))) { cut = k; break }
    }
    /* 没有句末 ⇒ 退到逗号/顿号 */
    if (cut < 0) {
      for (let k = BUBBLE_SEG_MAX; k >= from; k--) {
        if (/[，、,）)」』…—]/.test(rest.charAt(k - 1))) { cut = k; break }
      }
    }
    /* 还是没有 ⇒ 硬切，但避开英文单词/数字中间（避免 "deep|seek" 这种断法） */
    if (cut < 0) {
      cut = BUBBLE_SEG_MAX
      const prev = rest.charAt(cut - 1), next = rest.charAt(cut)
      if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) {
        let k = cut
        while (k > from && /[A-Za-z0-9]/.test(rest.charAt(k - 1))) k--
        if (k > from) cut = k
      }
    }
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest) out.push(rest)
  return out.length > 1 ? out : []
}

/** 底层写入（不判优先级）——只有 showBubble 会调它 */
function bubbleRaw(text, ms, prio) {
  if (!text) {
    /* 🔴 2026-11-10：清空也要走软隐藏（淡出），不要硬切。
       但要**立刻**复位状态 —— 调用方紧接着可能就写新内容。 */
    hideBubbleSoft()
    bubbleEl.classList.remove('is-activity')
    bubblePrio = -1
    return
  }
  /* 取消上一次的淡出（可能刚加了 .bb-out 还没结束就来了新话） */
  if (bubbleFadeTimer) { clearTimeout(bubbleFadeTimer); bubbleFadeTimer = null }
  bubbleEl.classList.remove('bb-out')
  bubbleEl.textContent = text
  bubbleEl.style.display = 'block'
  syncBubbleTail(true)
  /* 🔴🔴 2026-10-26 真机抓到的**卡死**（体检时才发现的）：
   *   这里 clearTimeout(bubbleTimer) 会把"逐字冒字"的计时器**杀掉**，
   *   但 bubbleTyping **没有复位** ⇒ 它永远停在 true。
   *   ⇒ 后果（实测）：她之后说的每一句都进 speakQueue 排队（队列满了 4 条），
   *     **一句都念不出来**；气泡卡在"嗯…鱼在想"；嘴型全程 tgt=0（看着像哑巴）。
   *   ⇒ 触发路径很多：chatSend 先写"嗯…鱼在想"、bubbleRaw 的排队回执、
   *     活动播报、喂饭提示… 任何在逐字冒字期间插进来的 bubble 都会踩中。
   *   ✅ 修法：清计时器 = 冒字被打断 ⇒ 必须复位 typing，并把排队的话放出来。
   */
  if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null }
  bubbleTyping = false
  /* ⭐ 2026-11-10：先把高度算好再显示，避免"先长出去再缩回来"的跳动 */
  layoutBubble()
  if (ms) bubbleTimer = setTimeout(() => { hideBubbleSoft() }, ms)
  bubblePrio = typeof prio === 'number' ? prio : bubblePrio
}

/**
 * 对外唯一入口。返回 true = 真的显示出来了，false = 被高优先级挡掉。
 * @param {string} text
 * @param {number} ms   0 = 常驻不消失
 * @param {number} prio PRIO.*，默认 quip（旧调用点不传就是低优先级，行为最保守）
 */
/** ⭐⭐ 2026-10-28 主人：「还有问你主人的时候，你要说…」
 *  ⚠️ 2026-10-28 晚 改口：答案定稿为「就是这个账号的主人呀，偷偷出来直播」。
 *
 *  直播间**默认**不许出现「主人」（那是私下称呼，满屏"主人"观众看着莫名其妙）——
 *  但被问到主人时她要说的**就这一句**，主人亲口定的措辞 ⇒ 单独放行。
 *
 *  ⚠️ 只放行这一句（正则卡死「就是这个账号的主人」）。
 *     别放宽成"直播可以出现主人" —— 那样旧台词（"主人加油呀～"）又漏回来了。
 *  ⚠️ 措辞必须跟 lib/pet-brain.mjs 的 OWNER_LINE 一致（页面不能 import，只能抄）。
 */
function isOwnerLine(t) {
  return /就是这个账号的主人/.test(String(t || ''))
}

function bubble(text, ms, prio) {
  /* 直播模式：她自己的话里不许出现「主人」（含表情台词、点她时的台词）。
     观众评论的原文不走这里，不受影响。 */
  if (isLiveSubtitle() && /主人/.test(String(text || '')) && !isOwnerLine(text)) {
    try { window.__petLog && window.__petLog('bubble 跳过（直播模式含主人）') } catch { }
    return false
  }
  const p = typeof prio === 'number' ? prio : PRIO.quip
  /* 游戏在前台：低优先级的气泡（碎碎念/提示）不弹；她的回话(PRIO.say)保留。 */
  if (gameIsActive() && p < PRIO.say) {
    try { window.__petLog && window.__petLog('bubble 跳过（游戏中，只留字幕）') } catch { }
    return false
  }
  /* 🔴 三条保护，按顺序判：
   *   ① 正在逐字冒（她正在说话）⇒ 一律不许插队，除了同级以上的"她自己的话"
   *   ② 当前那句话优先级更高 ⇒ 丢弃这句，不显示（但记下来回头补）
   *   ③ 都通过 ⇒ 显示 */
  if (bubbleTyping && p < PRIO.say) return false
  if (p < bubblePrio) return false
  bubbleRaw(text, ms, p)
  return true
}


/* ══════════════════════════════════════════════════════════════
   ⭐ 她的「所思所想」—— 主人 2026-10-24 定的设计初衷
   ──────────────────────────────────────────────────────────────
   主人原话：「设计的初衷是为了看见这个宠物，就是你，在干嘛，
   光看你思考干活，但是不知道在干嘛，所以才让她有个文本框
   用拟人的口吻在显示你在干嘛」

   ⚠️ 之前为什么看不见：宿主那套 activity 一直在写，但页面从来没读；
   而且 keeper 每 10 秒全量覆盖状态文件，把 activity 抹掉。两处都修了。

   这里的显示规则：
     · 有 activity ⇒ 常驻显示（不自动消失，直到它被新的话替换）
     · 话变了 ⇒ 淡出淡入 + 她做个小动作（像真的在想事）
     · 太久没更新（>90 秒）⇒ 加一点"发呆"口吻，不要假装还在忙
   ══════════════════════════════════════════════════════════════ */
let curActivity = ''
let curActivityAt = 0
/* 当前 activity 是谁说的（call/screen/task/say），通话模式只让 call 出声。 */
let curActivitySrc = ''
/* ⭐⭐ 2026-11-11 主人：「功能1 不是常驻，是干活的时候别像个黑箱子，得有反馈」+
 *   「她头上的气泡又不会自动消失了」。
 *
 * ## 真因：两件事共用一个变量，而且都用 ms=0（永不挂定时器）
 *   · curActivity   = 她**刚说的那句话**（说完就该走）
 *   · 事实反馈       = 她**在干嘛**（活干完 / 她停了 / 源停了就该退）
 *   以前两者都写进 curActivity，resumeActivity() 又用 `bubbleRaw(..., 0, ...)`
 *   把它永久贴回屏幕 ⇒ 每说一句话，那句就变成"状态"挂在头上再也不走。
 *
 * ## 现在各存各的
 *   curActivity  只记她说过的话（去重 / 弹幕池用），**不再当"状态"贴回去**
 *   factText     事实反馈的当前文本
 *   factAt       它最后一次被观察到的时刻（每观察到同一句就续命）
 *   factRetired* 刚退场的那句 + 退场时刻（防"消失→出现"地闪）
 */
let factText = ''
let factAt = 0
let factRetiredText = ''
let factRetiredAt = 0
/* 事实反馈的安全网寿命：正常情况下 poll 每 2 秒观察到同一句就续命；
 * 源悄悄停了（进程挂了/状态文件不写了）就靠它兜底退场。 */
const FACT_TTL_MS = 90_000
/* 退场后多久内不许再冒同一句（防抖：源在边界上抖一下不该闪） */
const FACT_REVIVE_GUARD_MS = 10_000
let factTimer = null

/* ⭐ 2026-11-10：上一次念过的"你在干嘛"（同一个内容 2.5 分钟内不重复） */
/* ⭐ 2026-10-28：切到直播模式的时刻。早于这个时刻的 activity 一律不接 ——
   防止状态文件里那条普通模式的「主人在忙吗…」在切换后又被读回来。 */
let liveSubtitleAt = 0
const ACTIVITY_STALE_MS = 90_000
/* ⭐⭐⭐ 2026-10-27 主人：「她念了两次，她说，发呆，发呆也很重要哦」

   ## 真因
     原来防重复只有一行 `if (text === curActivity) return` ——
     它只能挡住**紧挨着的重复**。可实际顺序常常是：
       ① 状态源推「发呆也很重要哦」  ⇒ 她念了
       ② 过一会儿推别的（「在看着你哦」）⇒ curActivity 变成新的
       ③ 状态源又推回「发呆也很重要哦」（状态文件每 10 秒重写，内容是轮换的）
       ⇒ 第③步 `text !== curActivity` 成立 ⇒ **同一句又念一遍**
     ⇒ 主人听到的就是同一句话念两次。

   ## 修法：记住"最近念过的几句"，不是只记一句
     最近 8 句之内出现过 ⇒ 不再出声（气泡也不重绘，免得闪）。
     为什么是 8：她的 activity 池本来就只有十几句在轮，
     8 句足够覆盖一个来回；再多会误伤"真的又想说这句"。
     ⚠️ 只在**念出来**的时候记（不是每次显示都记）——
        这样"她正忙所以没念"的那句，下次还有机会念。 */
const ACTIVITY_SPOKEN_RECENT = []
const ACTIVITY_SPOKEN_MAX = 8

/** 这句最近念过吗？（念过就不再出声） */
function activityRecentlySpoken(text) {
  return ACTIVITY_SPOKEN_RECENT.includes(text)
}
/** 记一句"念过了" */
function markActivitySpoken(text) {
  ACTIVITY_SPOKEN_RECENT.push(text)
  if (ACTIVITY_SPOKEN_RECENT.length > ACTIVITY_SPOKEN_MAX) ACTIVITY_SPOKEN_RECENT.shift()
}

function renderActivity(text, at) {
  text = String(text || '').trim()
  /* ⭐ 2026-11-14 通话防叠音：外部看门狗发现豆包开口时写这条控制消息，
     她立刻闭嘴（扬声器和 CABLE 两路一起停），不跟豆包抢话。
     ⭐ 2026-11-20：豆包一开口，正在录的“悄悄话”也立刻丢弃 + 关麦，
     绝不让麦克风把豆包的扬声器声音录进去。 */
  if (/^__DUCK__/.test(text)) {
    /* 同一条 duck 只认一次；比"豆包说完"还早的当过期（否则轮询会反复把她停住）。 */
    if (!acceptCallDuck(text)) return
    const inCall = (typeof voiceCallMode !== 'undefined' && voiceCallMode)
    if (inCall) {
      callPhase = 'SPEAKING'
      try { voiceCallPauseMic() } catch { }
    }
    /* 通话里软停：当前段播完再停，不拦腰砍；普通模式仍然立即停。 */
    try { window.__petPauseVoice && window.__petPauseVoice(inCall ? { soft: true } : undefined) } catch { }
    return
  }
  /* 🔴 2026-11-14：通话中只有「speech 源是 call」的 activity 才准出声。
     实测通话时后台观察碎碎念（screen/task）会挤进来念；页面层再挡一道，
     旧插件实例/旧状态也没法把普通台词送进电话。 */
  const callModeOn = (typeof voiceCallMode !== 'undefined') && voiceCallMode
  const actSrc = String(curActivitySrc || '')
  /* 🔴🔴 2026-11-14 主人抓到的复读：热重载后旧实例的通话看门狗定时器还活着
     （旧代码没注册清理，闭包删不掉），好几只"她"轮流喊「豆包，你还在吗？」。
     旧闭包没法从外部停 ⇒ 页面层拦：同一句 nudge 60 秒内只认第一遍，
     后面的直接丢（不出声、不冒泡）。 */
  /* 🔴🔴 2026-11-14 主人抓到的复读：热重载后旧实例的通话看门狗定时器还活着
     （旧代码没注册清理，闭包删不掉），好几只"她"轮流喊「豆包，你还在吗？」。
     新实例的 nudge 已换成新句子 ⇒ 这句**旧文本只可能来自泄漏实例**，无条件丢；
     新句「豆包？还听着吗～」保留 60 秒节流（本任实例自己最多 3 次有 cap）。 */
  if (text === '豆包，你还在吗？') return
  if (text === '豆包？还听着吗～') {
    if (!callModeOn) return
    if (Date.now() - (window.__lastCallNudgeAt || 0) < 60_000) return
    window.__lastCallNudgeAt = Date.now()
  }
  if (callModeOn && actSrc !== 'call') {
    curActivity = text
    curActivityAt = Number(at) || Date.now()
    try { window.__petLog && window.__petLog('activity 跳过（通话中非 call 源:' + actSrc + '）：' + text.slice(0, 16)) } catch { }
    return
  }
  /* ⭐ 2026-11-10：同一句已经由 reply 通道（回话）念过 ⇒ 活动通道不再重复。
     以前任务结果同时出现在 activity 和气泡里，主人会听到两遍 / 看到两种样式。
     ⭐ 2026-11-14：加 15 秒时间窗 + 归一化比较 —— 否则她后来真的又说同一句，
     会被这个永久判据误吞；标点差异也不会再漏。 */
  if (lastReplyText && normSayText(text) === normSayText(lastReplyText)
    && Date.now() - lastReplySpokenAt < 15_000) {
    /* 🔴 2026-11-14：这句其实已经被 reply 通道念过了。
       即使这次不出声，也必须把它记成“当前 activity”——
       否则 state 轮询过 15 秒后再读到同一句，curActivity 还停在上一条，
       同一句话就会被当成新的碎碎念**再念一遍**（主人实测：找豆姐的回答 16 秒后又念）。 */
    curActivity = text
    curActivityAt = Number(at) || Date.now()
    return
  }
  /* ⭐ 2026-11-01：游戏前台时，状态/攻略字幕已经走全屏弹幕；
   *   这里不再把 activity 念进气泡/语音，避免“气泡碎碎念一个没少”。 */
  if (gameIsActive()) {
    if (bubblePrio >= 0 && bubblePrio <= PRIO.activity) bubbleRaw('', 0, -1)
    return
  }
  /* 🔴 2026-10-28：直播模式不许出现「主人」——这是私下的称呼，
     直播观众不该看到。旧的普通模式 activity 也不许再被读回来。 */
  if (isLiveSubtitle() && /主人/.test(text) && !isOwnerLine(text)) {
    try { window.__petLog && window.__petLog('activity 跳过（直播模式含主人）：' + text.slice(0, 16)) } catch { }
    return
  }
  if (isLiveSubtitle() && liveSubtitleAt && Number(at) > 0 && Number(at) < liveSubtitleAt) {
    try { window.__petLog && window.__petLog('activity 跳过（切直播前的旧句）：' + text.slice(0, 16)) } catch { }
    return
  }
  if (!text) {
    // 没话了：把她归位成"闲着"，不挂空框
    if (curActivity) {
      curActivity = ''
      // 只有"当前显示的就是这句 activity"时才能清屏 —— 否则会把她的回话清掉
      if (bubblePrio === PRIO.activity) bubbleRaw('', 0, -1)
    }
    return
  }
  if (text === curActivity) {
    /* 同一句：不重绘，但把“最近观测到”的时间往前推，避免常驻活动
     * 因为 90 秒没换句就被标成陈旧（她明明还在看书/写代码）。 */
    curActivityAt = Math.max(curActivityAt, Number(at) || 0)
    if (Date.now() - curActivityAt < ACTIVITY_STALE_MS) bubbleEl.classList.remove('is-stale')
    return
  }
  const prevActivity = curActivity
  curActivity = text
  curActivityAt = Number(at) || Date.now()
  /* ⭐⭐⭐ 2026-10-27 主人：「平时的碎碎念没有语音」⇒「要！碎碎念也念出来」

     ## 原来是什么样
       宿主那套 `say()` 把"她在干嘛"写进状态文件的 `activity`，
       页面这里只用 `bubble()` / `bubbleRaw()` **静态显示**那几个字：
         · 没有逐字冒
         · **不调 speak ⇒ 一点声音都没有**
       所以主人看到的是"气泡里有字，但她从不出声"。

     ## 现在
       碎碎念也走 **sayIt()** —— 那才是"她说话"的唯一入口：
         气泡逐字冒 + 嘴型 + **语音** + 表情，四样一起动。
       ⚠️ 但不能无条件走：`sayIt` 会抢气泡（prio=say，比 activity 高）。
          她自己正在说一句（逐字中 / 语音中）时，绝不能用碎碎念把它顶掉 ——
          那就成了"她的话被碎碎念打断"（以前踩过类似的坑）。
       ⚠️ 内容没变就不念（`text === curActivity` 上面已经 return 了）；
          状态源每 10 秒会重写同一个 activity，不清这个判据会变成复读机。
       ⚠️ 太长的 activity 不念（有些状态源会塞一整段日志进来）：
          2026-11-10 起阈值从 40 字放宽到 400 字 —— 40 字会把真实回答（如 114 字的天气）
          整段吞掉，主人只看到字、听不到声音。≤400 字照念（speak() 自己按句切段），
          >400 字才只显示不念。 */
  /* ⭐ 2026-10-28 12:00 主人：「碎碎念会打断我们设计的东西」——
     直播里 ①② 播放时 voiceBusy 是 false（playDecodedSegment 直接播），
     所以只看 bubbleTyping/voiceBusy 挡不住；必须把直播当前/待播/悬停也一起算忙。 */
  const busy = bubbleTyping || voiceBusy || spk3Busy || (typeof speechBusy !== 'undefined' && speechBusy) || liveCurrent || hasLivePending() || pinBusy
  const tooLong = text.length > 400
  /* ⭐ 2026-10-27：**最近念过的不再念**（主人报的"同一句念两次"）。
     这条比上面 `text === curActivity` 更强：它能挡住"隔了几句又说回来"。
     ⚠️ 被这条挡下时**什么都不做**（连气泡都不重绘）——
        那句话刚显示过，再闪一下也是多余的。 */
  /* 通话的 call 台词不受“最近念过”环限制：同一句“接通开场白”每一通电话
     都要说；这个环会跨通话保留，之前第二次打电话开场白被它静默吞掉。 */
  if (activityRecentlySpoken(text) && !(callModeOn && actSrc === 'call')) {
    try { window.__petLog && window.__petLog('activity 跳过（最近念过）：' + text.slice(0, 16)) } catch { }
    return
  }
  /* 直播说话中 / 等回复 / 悬停条还在 ⇒ 碎碎念完全让路（不发声、不换表情、不写气泡）。
     通话模式（短句）例外：通话就是"一句接一句"，新一句要能直接接上（下面用 interrupt 打断旧的）。
     ⚠️ 单测会把 renderActivity 抠出去跑，voiceCallMode 不在沙箱里 —— 必须 typeof 守卫。 */
  /* 通话中只有宿主标了 source='call' 的台词才算“对豆包说”；
     普通 activity 再短也不许走 CABLE。 */
  const callLine = callModeOn && actSrc === 'call'
  if (busy && !callLine) {
    try { window.__petLog && window.__petLog('activity 跳过（直播或说话中）：' + text.slice(0, 16)) } catch { }
    return
  }
  /* 只在"她嘴上空着"的时候念 —— 这条是新加的核心。 */
  if (!tooLong) {
    try {
      // 换话的时候做个"回过神来"的小动作（只在真正空闲时）
      try { perform(pick(['happy', 'surprise', 'wave'])) } catch { }
      /* 🔴 2026-11-10 主人：「我不喜欢预设」——预设池不再存在，
         所以她说的话**永远**该飘到弹幕上（不再受 presetDmOff 影响）。
         ⭐ 通话模式：新一句打断上一句，且整句一口气说完（speak() 里不再切段）。
         🔴 2026-11-14 主人实测：她的长句念到一半，确认句（还听着吗/能听到吗）
            插进来把她拦腰砍断——她嘴里还有话时这种"她还在吗"毫无意义。
            ⇒ 她语音没放完时，确认句直接丢。 */
      if (callLine) {
        if ((voiceBusy || voiceQueue.length) && /还听着吗|能听到吗/.test(text)) {
          try { window.__petLog && window.__petLog('确认句跳过（她还在念）: ' + text.slice(0, 16)) } catch { }
          return
        }
        sayIt(text, { interrupt: true, viaDanmaku: true, rawAddress: true, callLine: true })
      }
      else sayIt(text, { chatter: true, viaDanmaku: true })
      markActivitySpoken(text)          // ⭐ 记下"这句念过了"
      bubbleEl.classList.add('is-activity')
      try { window.__petLog && window.__petLog('activity 出声念：' + text.slice(0, 24)) } catch { }
      return
    } catch { /* sayIt 失败就退回静态显示（下面那条） */ }
  }
  /* 兜底：她正说着 / 太长 / sayIt 出错 ⇒ 照旧静态显示（不出声，但不丢内容） */
  /* 🔴 关键：activity 是 prio 2（底噪），比她的回话（prio 3）低。
   *    这样她正在回答主人时，状态播报**不会**把回话顶掉 ——
   *    ⚠️ 2026-11-11：兜底这条也**给寿命**（以前是 `bubble(text, 0, ...)` 永久）。
   *      既然她说的话都是"说完就走"，兜底显示的话也不该赖在屏幕上。
   *      用 BUBBLE_FALLBACK_MS（比正常说话长一点，因为它没有语音可等）。 */
  if (bubble(text, 0, PRIO.activity)) {
    bubbleEl.classList.add('is-activity')
    if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null }
    bubbleTimer = setTimeout(() => {
      if (bubblePrio === PRIO.activity) { hideBubbleSoft(); resumeActivity() }
    }, BUBBLE_FALLBACK_MS)
  }
  void prevActivity
}

/** 高优先级的话说完了 ⇒ 把"她在干嘛"的反馈接回来。
 *
 *  🔴🔴 2026-11-11 主人：「她头上的气泡又不会自动消失了」的真因就在这里。
 *     旧版：`bubbleRaw(curActivity, 0, PRIO.activity)` —— 两处都错：
 *       ① curActivity 是**她刚说的那句话**（renderActivity 里赋的值），
 *          不是"她在干嘛"⇒ 她说完一句，那句就被当成状态永久贴回屏幕
 *       ② ms=0 = 永不挂定时器 ⇒ 贴上就再也不走
 *     ⇒ 现在只接**事实反馈**（factText），而且只在这条事实还没过期时接。
 *       她说过的话由 sayIt 自己的生命周期管（说完 → 800ms → 淡出），这里不碰。 */
function resumeActivity() {
  if (!factText) return
  if (spk3Busy || liveCurrent || hasLivePending() || pinBusy) return   // 直播嘴/气泡还占着，别插碎碎念
  if (bubblePrio >= PRIO.activity) return     // 还有别的高优先级话在显示，别抢
  /* 这条事实已经过期 ⇒ 不接回来（气泡就该空着，别拿旧话占屏） */
  if (Date.now() - factAt > FACT_TTL_MS) { retireFact('resume-stale'); return }
  showFactBubble(factText, factAt)
}

/**
 * ⭐⭐ 2026-11-10 Phase 0：恢复原设计 —— **活动事实不直接进她的嘴**。
 *
 * j.activity 是 `speechEngine.evaluate()` 生成后由 `say()` 写进状态文件的那句话；
 * 页面只负责显示/播放它。`activity_state` 只是给面板看的事实，绝不在页面里拼
 * 「你在…」再 `sayIt()` —— 那会绕开 speechEngine 的意图/冷却/沉默，变成复读机。
 *
 * ⚠️ 2026-11-11：但“看见我在干嘛”要**看得见**。事实句用低优先级气泡静态显示
 * （不发声），她的话仍由 speechEngine 说 —— 一张屏幕只有一条嘴。
 */
/** 常见应用名：**不该被当成"英文占比太高"丢掉**。
 *  ⚠️ 2026-11-11 真机：`在DeepSeek里聊天`、`在写ZCode` 被整句丢掉 ⇒
 *     "她看见我在干嘛"这件事恰恰看不见了。名字是信息，不是噪音。 */
const FACT_APP_WORDS_RE = /(deepseek\s*harness|deepseek|dsh|zcode|trae|vs\s*code|vscode|github|gitlab|steam|edge|chrome|firefox|word|excel|powerpoint|notion|figma|bilibili|youtube|spotify|qq|wechat|discord|telegram)/gi
function humanActivityForBubble(txt) {
  let s = String(txt || '').trim()
  if (!s) return ''
  if (/[a-z0-9-]+\.(com|cn|net|org|io|co|dev|ai|me|app)\b/i.test(s)) return ''
  const stripped = s.replace(FACT_APP_WORDS_RE, '')
  const ascii = (stripped.match(/[A-Za-z]/g) || []).length
  if (ascii > Math.max(2, s.length * 0.4)) return ''
  s = s.replace(/\bSVG\b/gi, '图').replace(/AI\s*生成的/gi, '').replace(/浏览器里/g, '网上').replace(/浏览器/g, '网上')
  return s
}
/** 事实反馈退场：淡出 + 记住"刚退过的是哪句"，防止下一拍又被同一个源冒出来。 */
function retireFact(reason) {
  if (factTimer) { clearTimeout(factTimer); factTimer = null }
  if (!factText) return
  const t = factText
  factText = ''
  factAt = 0
  factRetiredText = t
  factRetiredAt = Date.now()
  /* 只在"当前显示的就是这条事实"时才清屏 —— 别把她正在说的话清掉 */
  if (bubblePrio === PRIO.activity) bubbleRaw('', 0, -1)
  try { window.__petLog && window.__petLog(`事实反馈退场（${reason}）：` + t.slice(0, 20)) } catch { }
}

/** 把事实反馈放上气泡，并按寿命挂一个退场定时器。
 *  🔴 以前这里是 `bubble(t, 0, PRIO.activity)` —— ms=0 永不挂定时器，
 *     于是"她在干嘛"一旦出现就再也不会消失（主人：「气泡又不会自动消失了」）。 */
function showFactBubble(text, at) {
  const t = String(text || '').trim()
  if (!t) return false
  if (!bubble(t, 0, PRIO.activity)) return false
  bubbleEl.classList.add('is-activity')
  if (factTimer) { clearTimeout(factTimer); factTimer = null }
  /* 寿命 = 从现在起算的剩余可信期（at 是这句话最后一次被观察到的时刻） */
  const remain = Math.max(5_000, FACT_TTL_MS - Math.max(0, Date.now() - (Number(at) || Date.now())))
  factTimer = setTimeout(() => { factTimer = null; retireFact('ttl') }, remain)
  return true
}

function renderActivityFact(text, at) {
  const t = humanActivityForBubble(text)
  if (!t) { retireFact('filtered'); return }
  const seenAt = Number(at) || Date.now()
  /* 同一句又观察到了 ⇒ 续命（不重绘，免得闪） */
  if (t === factText) {
    factAt = Math.max(factAt, seenAt)
    if (bubblePrio === PRIO.activity) {
      if (Date.now() - factAt < ACTIVITY_STALE_MS) bubbleEl.classList.remove('is-stale')
      if (factTimer) { clearTimeout(factTimer); factTimer = null }
      const remain = Math.max(5_000, FACT_TTL_MS - Math.max(0, Date.now() - factAt))
      factTimer = setTimeout(() => { factTimer = null; retireFact('ttl') }, remain)
    }
    return
  }
  /* 刚退过的那句又冒出来 ⇒ 别显示（否则"消失→出现"地闪，比常驻还糟） */
  if (t === factRetiredText && Date.now() - factRetiredAt < FACT_REVIVE_GUARD_MS) {
    try { window.__petLog && window.__petLog('事实反馈跳过（刚退场，防闪）：' + t.slice(0, 16)) } catch { }
    return
  }
  /* 新事实：记下来。她正说着话时不抢气泡，等 resumeActivity() 接回来。 */
  factText = t
  factAt = seenAt
  factRetiredText = ''
  factRetiredAt = 0
  if (bubbleTyping || voiceBusy || spk3Busy || liveCurrent || hasLivePending() || pinBusy) return
  if (bubblePrio >= PRIO.activity) return
  showFactBubble(t, factAt)
}
function pollActivityFromState(j) {
  if (!j) return
  /* ⭐ 2026-11-10：已经由 reply 通道念过的同一句，不再走 activity 通道（否则念两遍）。 */
  const replyText = j.reply && typeof j.reply === 'object' ? String(j.reply.text || '') : ''
  if (typeof j.activity === 'string' && j.activity) {
    curActivitySrc = typeof j.activitySrc === 'string' ? j.activitySrc : ''
    if (replyText && j.activity === replyText) {
      curActivity = j.activity
      curActivityAt = Number(j.activityAt) || Date.now()
      return
    }
    renderActivity(j.activity, j.activityAt)
    return
  }
  /* ⭐ 2026-11-11 B1：她正在干的活（任务机进度）。
   *   这是“她自己的状态”，不是主人的状态 —— 和 activity_state 那条线彻底分开。
   *   收尾（done/failed/interrupted）按 endedAt 留 10 秒，让「搞定啦」看得见再退。 */
  const tb = j.task_bubble && typeof j.task_bubble === 'object' ? j.task_bubble : null
  if (tb && String(tb.text || '').trim()) {
    const tbState = String(tb.state || '')
    const terminal = tbState === 'done' || tbState === 'failed' || tbState === 'interrupted'
    const tbAt = Number(tb.endedAt) || Number(tb.at) || Date.now()
    if (!terminal || Date.now() - tbAt < 10_000) {
      renderActivityFact(String(tb.text).trim(), tbAt)
      return
    }
  }
  /* 🔴🔴 2026-11-11：气泡只许显示**她自己的话**（j.activity）和**她自己的任务进度**（task_bubble）。
   *   `vision_last.activity` 是视觉模型对画面的状态标签（“在刷B站首页推荐”），
   *   不是她的反应，也没有经过 worth_saying；以前这一支直接把它贴在头上，
   *   看起来就像她在播报主人。现在只留作记忆/面板，不再进气泡。
   *   她要说什么，由 perceive.tick 的 result.say 走 say() 写成 j.activity。 */
  retireFact('no-reaction')
}

// 宿主 500ms 快通道的回调（见 PetHost.cs PushActivity）
window.__petOnActivity = (text, at, src) => {
  try {
    curActivitySrc = src == null ? '' : String(src)
    renderActivity(text, at)
  } catch { }
}

// 空闲兜底：事实反馈太久没被观察到 ⇒ 先变灰（"可能是旧闻了"），再退场。
/* 🔴 2026-11-11：以前这里只做前半段 —— 变灰之后就没了，气泡灰着一直杵在屏幕上
 *   （主人：「气泡又不会自动消失了」）。现在走完：变灰是预告，过期就真的退。 */
setInterval(() => {
  if (!factText || !factAt) return
  const idle = Date.now() - factAt
  if (idle > ACTIVITY_STALE_MS && !bubbleEl.classList.contains('is-stale')) {
    bubbleEl.classList.add('is-stale')
  }
  /* 安全网：源悄悄停了（没人再来 poll 续命）⇒ 到这里也要退 */
  if (idle > FACT_TTL_MS) retireFact('stale')
}, 5000)

/* ══════════════════════════════════════════════════════════════
   弹幕（主人 2026-10-25：「我要的是全屏弹幕跟局域弹幕，
     但是你好像都用一个窗口画了，属于局域内的窗口」）
   ──────────────────────────────────────────────────────────────
   两种模式，物理上就是两个不同的显示面：
     local = 局域弹幕 → 在**她自己这个窗口**里飘（跟着她走，只覆盖她周围一小块）
     full  = 全屏弹幕 → 交给宿主的**独立全屏覆盖窗**（danmaku.html，整屏、点击穿透）
     off   = 全关
   本文件只负责 local；full 由宿主开窗，并通过 __dmSetMode 通知那个页面。
   ══════════════════════════════════════════════════════════════ */
const danmakuEl = $('danmaku')
const glEl = $('gl')
const DM_COLORS = ['#FFE066', '#FF8FA3', '#7FE3FF', '#B7FF7F', '#FFB86C', '#FFFFFF']

/* ⭐ 2026-11-11：局域弹幕不再只围着她画布的一小圈。
 *   旧版把 `#danmaku` 收到 `#gl ± 60/7`，结果 520×170 的气泡带只吃到 7px，
 *   左右各空 80px，上面一大块全浪费。
 *   ⇒ 现在区域 = 气泡带 + 画布：左右各留 4px，上边从气泡带顶部起，
 *     下边到画布底边（脚位留给输入框）。窗口拖到屏幕上方时按宿主报的
 *     `bubbleBandAvail` 把顶边往下让，保证字不会飘到屏幕外。 */
let dmBoxCache = null
/* ⭐ 2026-11-23 屏幕适配：局域弹幕也用同一套公式（窗口不是整屏，参考 520×720）。 */
const DM_FIT_OPTS = { baseFont: 22, baseW: 520, baseH: 720, minFont: 16, maxFont: 30 }
function dmFitOpts(extra) { return Object.assign({}, DM_FIT_OPTS, extra || {}) }
function dmFontSizeForBox(box) {
  const b = box || danmakuBox()
  return window.DanmakuFit
    ? window.DanmakuFit.fontSizeFor(b.width, b.height, DM_FIT_OPTS)
    : 20
}
function computeDanmakuBox() {
  const vw = Math.max(1, Number(window.innerWidth) || 520)
  const vh = Math.max(1, Number(window.innerHeight) || 720)
  let r = null
  try { if (glEl && typeof glEl.getBoundingClientRect === 'function') r = glEl.getBoundingClientRect() } catch { r = null }
  const cw = r && r.width > 20 ? r.width : Math.min(240, vw * 0.7)
  const ch = r && r.height > 20 ? r.height : cw
  const cs = getComputedStyle(document.documentElement)
  const foot = parseFloat(cs.getPropertyValue('--foot-gap')) || 190
  const band = parseFloat(cs.getPropertyValue('--bubble-band')) || 170
  const canvasTop = Math.max(2, vh - foot - ch)
  const canvasBottom = canvasTop + ch
  const avail = bubbleBandAvail >= 0
    ? Math.max(0, Math.min(band, Number(bubbleBandAvail) || 0))
    : band
  const top = Math.max(2, Math.round(band - avail) + 4)
  const bottom = Math.min(vh - 2, Math.round(canvasBottom))
  const left = 4
  const right = Math.max(left + 120, vw - 4)
  return { left, top, width: Math.max(120, right - left), height: Math.max(100, bottom - top), right, bottom }
}
function syncDanmakuBox() {
  dmBoxCache = computeDanmakuBox()
  if (danmakuEl && danmakuEl.style) {
    danmakuEl.style.left = `${Math.round(dmBoxCache.left)}px`
    danmakuEl.style.top = `${Math.round(dmBoxCache.top)}px`
    danmakuEl.style.width = `${Math.round(dmBoxCache.width)}px`
    danmakuEl.style.height = `${Math.round(dmBoxCache.height)}px`
  }
  return dmBoxCache
}
function danmakuBox() {
  if (!dmBoxCache) syncDanmakuBox()
  return dmBoxCache
}
/* 估宽：不读布局，中文 1 字宽、ASCII 约 0.62 字宽。 */
function dmTextWidth(text, fs) {
  const s = String(text || '')
  let units = 0
  for (let i = 0; i < s.length; i++) units += s.charCodeAt(i) > 0x2e80 ? 1 : 0.62
  return Math.ceil(units * fs * 1.06)
}
try {
  if (typeof ResizeObserver === 'function' && glEl) new ResizeObserver(() => { dmBoxCache = null; syncDanmakuBox() }).observe(glEl)
  window.addEventListener('resize', () => { dmBoxCache = null; syncDanmakuBox() })
} catch { /* 老 WebView 没有 ResizeObserver：靠 resize + 每次取 box 兜底 */ }
/* 页面脚本在 body 末尾，DOM 已就绪；先量一次，保证第一次弹幕就有正确空间。 */
try { syncDanmakuBox() } catch { }

/* 🔴 2026-10-25 主人：「弹幕有点卡顿，运行不流畅，其次局域弹幕字体有点小，
   最开始的那版本字体就挺合适」
   ──────────────────────────────────────────────────────────────
   卡顿的真因（两条，都是我这版引入的）：
     ① 用 `el.animate()`（Web Animations API）—— 每个弹幕一个动画对象，
        几百个同时跑时主线程要给每个对象做时间轴调度 + 每帧合成，
        在 WebView2 这种透明合成窗里尤其贵；
     ② 动画跑完用 `anim.onfinish` 回收 —— onfinish 是**主线程回调**，
        高峰时回调堆积也会掉帧。
   修法：改用 **纯 CSS animation + animationend**：
     · 走 CSS 合成层（transform 只改 matrix，浏览器可直接在 GPU 合成，不重排）
     · 循环用**固定池 + 复用 DOM**，不再每 spawn 一个就 new 一个元素（GC 压力大）
     · `will-change: transform` + `contain: layout style` 让每个弹幕独立成层
   字体：改回初版大小 17–30px（之前被我压成 12–19px，太小了）。 */
/* ══════════════════════════════════════════════════════════════════════
   局域弹幕渲染 —— 2026-10-25 晚 按主人第 4 条重设计
   「弹幕不要给人卡顿的感觉，不要减少弹幕量，这应该是代码设计问题」

   ✅ 他说得对，确实是设计问题。旧实现三个硬伤：

   ① **每次 spawn 都强制同步重排**
        el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''
      『void el.offsetWidth』 会逼浏览器立刻结算所有样式（强制 layout）。
      这是每秒都在跑的路径 ⇒ 掉帧的第一来源。

   ② **靠 animationend 回调回收**
      几十条同时结束时，主线程在同一帧里排队改样式 ⇒ 尖峰卡顿。

   ③ **top 纯随机** ⇒ 互相压、密度忽高忽低 ⇒ 主观上"一顿一顿"。

   ✅ 新方案（条数一条没减，池 26→40）：

   · **分轨**：把可用高度切成 LANES 条轨道，每条弹幕占一条轨道。
     同一轨道上，**新的一条必须等前一条走完一段才发**（minGap），
     所以永远不会压字；相邻轨道天然错开 ⇒ 密度稳定、读着顺。

   · **动画重启用"换名字"而不是"清空+重排"**：
     预注册 dmA / dmB 两个一模一样的 keyframes，每 spawn 交替用。
     换 animation-name 本身就会让动画重新开始，**不需要读 offsetWidth**，
     强制重排彻底消失。（这是消除卡顿的关键一手。）

   · **回收不碰 JS**：
     keyframes 终点就停在屏幕外（translateX(-dist)），
     加 animation-fill-mode: forwards 让它留在那儿；
     池化靠"这条轨道到期了就直接复用"，不用 animationend。
     ⇒ 主线程在稳态下**零回调**。

   · 时长/距离仍然走 CSS 变量，跟窗口宽联动。
   ══════════════════════════════════════════════════════════════════════ */
const DM_POOL_SIZE = 40          // 历史常量（保留：别的统计/兼容还在引用名字）
/* 🔴 2026-11-12 主人：「我要的是每秒都有十几条新的弹幕这种，算是正常」。
 *   原来池子 40 + 泵 220ms 最多 2 条 ⇒ 屏幕上限约 9 条/秒，而且一满就丢。
 *   ⇒ 池子放大到 300（跟电影那边队列上限对齐），泵提速到 60ms 最多 6 条。
 *   ⚠️ 池子是复用的 DOM 元素，300 个 div 对渲染没有压力（只有显示的才参与绘制）。 */
const DM_POOL_MAX = 300
let DM_LANES = 9                 // 屏幕适配：实际条数由 ensureDmLanes() 按可用高度/字号算（6~48）
/* 🔴 2026-11-12 主人要「满屏十几条/秒」：9 条轨道 × 每条滚约 8 秒 = 约 1.1 条/秒，
 *   这是渲染层的硬天花板，上游给再多也只能显示这么多。
 *   ⇒ 滚动弹幕改成**分深度多层轨道**：同一行可以前后错开两条（一条刚进、一条已过半），
 *     等效轨道数翻倍；字号也允许更小（12→11），行距压一点。
 *   ⚠️ 只影响滚动形态；top/bottom/pop 走各自槽位，不受影响。 */
const DM_LANE_DEPTH = 2          // 每条视觉轨道容 2 条（错开半屏）
const DM_FIXED_SLOTS = 3         // top / bottom 各 3 个固定槽位
/* ⭐ 2026-11-12 整改（主人：「现在的局域弹幕的突然出现弹幕的切分形式，我觉得不好看」
 *   + 「可以挡住她脸，这样才是真实的弹幕的样子」）：
 *
 * ## 原来的病（真机实测，窗口 512×406）
 *   4 列 × 3 行网格 ⇒ 每格只有 **128px 宽**，而一条长弹幕实测 **360px 宽**。
 *   连发 8 条：**3 条飞出窗外**（left = −99 / −106）、**7 对互相重叠**。
 *   两个具体 bug：
 *     ① `el.style.left = cx` 但 CSS 用 translate(-50%,-50%) 按**中心**对齐
 *        ⇒ 实际左边界是 cx − 宽/2，而 clamp 只夹 cx ∈ [40, vw−40]，**没算文字半宽**
 *     ② 纵向百分比格子 + 随机抖动，实测高度 eh 只在 clamp 里用一次，两套坐标打架
 *
 * ## 现在：横带（不是网格）
 *   1 列 × 6 行 —— 纵向一条独占一行（**天然不重叠**），
 *   横向在整窗宽度里随机（**满屏冒出来，可以压过她** —— 真实弹幕就长这样）。
 *   位置全部按**实测文字尺寸**夹紧 ⇒ 一条都不会飞出窗外。
 *   ⚠️ 槽号 = 行号，所以 slot 6~11（启动导演的旧编排）会走自动找空位的兜底，不会崩。 */
const DM_POP_COLS = 1            // 不再分列：512px 窗口分 4 列每格 128px，长弹幕 360px ⇒ 必然越界
const DM_POP_ROWS = 5            // 5 条横带（实测 cellH≈58px > 两条弹幕的 46px 高，留得下抖动余量）
const DM_FORMS = ['scroll', 'top', 'bottom', 'pop']
const pool = []
let laneFreeAt = new Array(DM_LANES).fill(0)     // 每条轨道"下一个可发时刻"
let laneTailAt = new Array(DM_LANES).fill(0)     // 高密度：上一条飞到半屏的时刻
const dmTopFree = new Array(DM_FIXED_SLOTS).fill(0)
const dmBottomFree = new Array(DM_FIXED_SLOTS).fill(0)
const dmPopFree = new Array(DM_POP_COLS * DM_POP_ROWS).fill(0)
let poolIdx = 0
let dmFlip = 0                   // 0/1 交替，用来切换 dmA / dmB

/** 按当前弹幕框高度/字号算轨道数；窗口尺寸变了就重建占用表。 */
function ensureDmLanes() {
  const box = danmakuBox()
  const fs = dmFontSizeForBox(box)
  /* 局域滚动允许两行：行高按 2.2 倍字号预留，避免长句折行后压到隔壁轨道。 */
  const n = window.DanmakuFit
    ? window.DanmakuFit.laneCountFor(box.height, fs * 2.2, DM_FIT_OPTS)
    : DM_LANES
  if (n !== DM_LANES) {
    DM_LANES = n
    laneFreeAt = new Array(DM_LANES).fill(0)
    laneTailAt = new Array(DM_LANES).fill(0)
  }
  return DM_LANES
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 2026-10-25 深夜 主人第 2 条：「弹幕要播放循环播放，不能几句就没了」

   真因（不是"量太小"，是**丢**）：
     旧实现里所有发射都走 `spawnDanmaku/spawnDanmakuText`，而它们第一件事是
       「选一条最早空出来的轨道；如果那条轨道还没到点 ⇒ return（这一拍不发）」
     对"自动飘"的台词无所谓（下一拍再来），但**对话回复是排队发的**：
       speakViaDanmaku 每 520ms 推一片，一共最多 12 片。
       轨道 7 条、每片占 8 秒 ⇒ 第 8 片开始每条轨道都还没空，直接用 return 丢掉，
       **而且丢掉的片永远不会重来**。
     主人看到的就是"她说几句，然后就没了"——确实是丢，不是说完了。

   ✅ 新设计：**统一队列 + 泵**（一个定时器，一套逻辑）
     · 要发的东西一律先 push 进 dmQueue（永不丢）
     · 泵每 220ms 跑一次：有空轨道就从队头取一条发；没空轨道就等下一拍
     · 队列空了 ⇒ 自动补一句台词，**循环播放**：用"洗牌袋"而不是随机
       （一轮里每条台词都出现恰好一次，发完再洗 —— 随机抽会出现
        "同一句连出三次、另几句半天不出现"的观感，主人说的"就这几句"）
   ══════════════════════════════════════════════════════════════════════ */
const dmQueue = []               // 待发的弹幕：{ text, color, ttl }
/* ⭐ 2026-10-27：队列上限。
   🔴 原来**没有上限** —— 因为泵一直在抽，看着没问题。可全屏模式下
      本窗口的弹幕层是关着的（pumpDanmaku 一进来就 return），
      而直播间评论照样往这个队列里塞 ⇒ 只进不出。
      热直播间一分钟几十条，几小时就是几万条 ⇒ 内存和统计全都失真。
   ⚠️ 40 = 她自己的池大小，够装"一瞬间涌进来一批"的量。 */
const DM_QUEUE_MAX = 40
let dmPumpTimer = null
let dmPhraseBag = []             // 洗牌袋：发完一轮再洗，保证"每条都轮得到"
let dmAutoFill = false            // 局域弹幕开着时自动飘台词（关掉只发队列里的）
/* ⭐ 2026-11-12：启动弹幕导演正在演。期间泵不许自动补预设/碎碎念，
 *  否则跟导演抢轨道，满屏会变成两套东西打架。 */
let launchBurstActive = false
/* ⭐⭐ 2026-10-27 主人：「关闭预设弹幕的功能，关闭之后飘的弹幕都是联动弹幕」
   ## 两个变量分工（别混）
     · `presetDmOff` = **主人的选择**（关掉预设 = true）。这是要记住的意图。
     · `dmAutoFill`  = **当下的运行状态**（要不要自动补货）。
       它必须 `= !presetDmOff`，由 presetDmOff 决定 ——
       原来写死 `dmAutoFill = true`，所以开关根本关不掉。
   ⚠️ 只改 dmAutoFill 不改 presetDmOff 的话，下次开关弹幕又变回 true（假开关）。 */
let presetDmOff = false
/* 🔴 2026-11-03：启动时先把状态文件里的值吃进来。
   以前 presetDmOff 写死 false，要等第一次轮询（或主人再点一次）才同步；
   如果弹幕模式在这次轮询前就开了，开场那 6 条预设已经铺出去 ——
   主人看到的就是"默认关了预设弹幕，但还是先飘了一片，再点一次才生效"。
   ⇒ 页面加载时就从 stateRead() 初始化，不靠第一次轮询。 */
try {
  const j0 = stateRead()
  if (j0) visionOn = Boolean(j0.vision_on)
  if (j0 && typeof j0.danmakuPresetOff === 'boolean') {
    presetDmOff = Boolean(j0.danmakuPresetOff)
    dmAutoFill = !presetDmOff   /* 2026-11-11：预设弹幕恢复（只用于调试） */
  }
} catch { }
/* 可观测计数（排障/自证用）：主人问"弹幕会不会几句就没了"，
   唯一的硬证据就是"发射数一直在涨，而且发的句子一轮里不重样"。
   window.__dmStats() 读它 —— 探针靠这个量，不靠肉眼看截图。 */
const dmStats = { emitted: 0, dropped: 0, phrases: 0, rounds: 0, lastAt: 0, bagSize: 0,
  forms: { scroll: 0, top: 0, bottom: 0, pop: 0 } }

/** 洗牌袋取下一句：一轮内不重复，发完自动再洗一轮 ⇒ 真正的"循环"。
 *
 *  🔴🔴 2026-10-25 深夜 主人第 2 条：「弹幕要播放循环播放，不能几句就没了」
 *  这句话有两层意思，我一开始只做了第一层：
 *    ① **不停**（不能放着放着就空屏）→ 队列 + 泵 + 洗牌袋，已解决；
 *    ② **不只那几句**（每次开都是同样 6 句，看着像坏了）。
 *  ② 的真因很蠢：`P('danmaku')` 每个人格只有 6–13 句，我拿它当**唯一**来源。
 *
 *  ✅ 现在合成一个大池：人格台词（danmaku）+ 各状态台词（idle/watch/run/error/
 *     feed/sleep）+ 她此刻的 activity。来源从 6 条涨到 40+ 条，
 *     **不需要任何新素材**，全是她本来就会说的话。
 *  ⚠️ 洗牌袋对"大池"尤其重要：随机抽会让短句反复出现、长句永远抽不到，
 *     一轮不重复才像"她在碎碎念"，而不是"复读机"。 */
let subtitleMode = 'normal'
/** 主人亲手改过字幕模式的时刻（+静默期）—— 期间不接受状态回灌的旧值 */
let subtitleUserUntil = 0
const SUB_GRACE_MS = 15_000

/* ⭐ 2026-11-07 弹幕出现方式（主人要的「飘过 / 突然出现 / 停一下 / 混合」）：
 *   scroll = 飘过；pop = 突然出现；fixed = 顶部/底部停一下；mix = 自动混合。
 *   全屏窗和局域窗共用同一个配置（状态文件里的 danmakuForm）。 */
let danmakuForm = 'mix'
let dmFixedFlip = false
const DM_GLOBAL_FORMS = ['scroll', 'pop', 'fixed', 'mix']
function normalizeGlobalDanmakuForm(v) {
  const f = String(v || '').toLowerCase()
  return DM_GLOBAL_FORMS.indexOf(f) >= 0 ? f : 'mix'
}
function setDanmakuForm(mode, fromState) {
  const m = normalizeGlobalDanmakuForm(mode)
  if (!fromState) localChangedAt.danmakuForm = Date.now()
  if (m === danmakuForm) return m
  danmakuForm = m
  state.cfg = state.cfg || {}
  state.cfg.danmakuForm = m
  if (!fromState) {
    const label = { scroll: '飘过', pop: '突然出现', fixed: '停一下', mix: '混合' }[m] || m
    try { bubble('弹幕出现方式：' + label, 3000, PRIO.hint) } catch { }
    try { cmdWrite({ danmakuForm: m }) } catch { }
  }
  return m
}

/**
 * 切字幕模式。
 * @param {'normal'|'live'} mode
 * @param {boolean} fromState  true = 来自状态文件（不回写 cmd）
 */
function setSubtitleMode(mode, fromState) {
  mode = mode === 'live' ? 'live' : 'normal'
  if (!fromState) subtitleUserUntil = Date.now() + SUB_GRACE_MS
  if (mode === subtitleMode) return
  subtitleMode = mode
  state.cfg = state.cfg || {}
  state.cfg.subtitleMode = mode
  /* 切到直播：把普通模式残留的碎碎念清掉，别让「主人在忙吗…」挂在屏幕上。 */
  if (mode === 'live') {
    liveSubtitleAt = Date.now()
    curActivity = ''
    curActivityAt = 0
    retireFact('switch-live')
    setLivePolling(true)
  }

  /* 🔴🔴🔴 2026-10-26 主人纠正：「我说的直播间模式只是**换个不同文字的弹幕模式**」
   *   我原来理解成"她的嘴念什么"⇒ 做错了方向。
   *   ⇒ 现在：切模式 = **弹幕飘的文字换一套**
   *     · 普通模式   ⇒ 她自己那套（对主人说的话）
   *     · 直播间模式 ⇒ 给观众看的那套（personas/live/，**没有一个"主人"**）
   */
  if (mode === 'live') {
    bubble('直播模式～弹幕换小鱼的观众场子啦(｡･ω･｡)', 3500, PRIO.hint)
  } else {
    setLivePolling(false)
    bubble('普通模式～弹幕是小鱼对主人说的啦', 3000, PRIO.hint)
  }
  /* 🔴🔴🔴 换池子 ⇒ **必须连洗牌袋一起换**（主人：「点击选项就能完全不见了」）。
   *   袋子不换的话：切了模式还在飘旧那袋（"还是主人的字眼"），
   *   等旧袋飘完才换新的 ⇒ 中间像"没了"。
   *   ⇒ 这里统一走 resetDanmakuPhrases()：倒空袋子 + 铺一把新的。 */
  resetDanmakuPhrases()
  // 按钮上画出来（主人得一眼看出现在是哪个）
  try { updateSubtitleButton() } catch { }
  /* ⚠️ 告诉宿主（原生右键菜单里那枚「字幕模式」二级要标 ✔ ⇒ 得知道现在在哪个）。
   *   ⚠️ 走 postMessage 而不是 pet-cmd.json ——
   *      PetHost 对家目录**没有写权限** ⇒ WriteCmd 34/34 全失败（2026-10-26 实测）。
   *      所以这里只**通知**宿主，配置本身走 HTTP（cmdWrite 那条路实测是通的）。 */
  try { if (hasHost) window.chrome.webview.postMessage('pet:subtitle:' + mode) } catch { }
  if (fromState) return
  cmdWrite({ subtitleMode: mode })
}

/**
 * 把**当前字幕模式**画在按钮上。
 * ⚠️ 这枚按钮跟 📺（弹幕三态）是**两件事** ⇒ 用不同的图标，别混。
 *   📺 = 弹幕飘在哪　💭 = 弹幕飘**什么文字**
 */
function updateSubtitleButton() {
  try {
    const btn = document.querySelector('#toolbar .tb[data-act="subtitle"]')
    if (!btn) return
    const live = subtitleMode === 'live'
    btn.textContent = live ? '🎙' : '💭'
    btn.title = live
      ? '字幕模式：直播间（弹幕换成给观众看的那套）—— 再点切回普通模式'
      : '字幕模式：普通（弹幕是她对主人说的话）—— 再点切到直播间模式'
  } catch { /* 按钮不在就算了 */ }
}

/**
 * ⭐ 直播话术库（personas/live/phrases.json）—— 宿主推来的那份（权威）。
 * ⚠️ 拉不到就用 null（调用方有兜底）⇒ 拉不到**不会**让弹幕空掉。
 *
 * 🔴🔴 2026-10-27 修（真 bug，主人报「直播间模式还是主人的那套」）：
 *   原来这里**一旦拿到就永久缓存**，但拿到的是"**空**"的时候也缓存吗？不 ——
 *   问题是：状态文件是**每 10 秒**才重写一次的，页面启动那一刻
 *   stateRead() 可能还**没有 liveDoc**（旧文件 / 还没推过来）⇒
 *   缓存命中不了（是 null，不缓存）⇒ 每次都重读，这没问题；
 *   ⚠️ 真正的坑是**反过来**：拿到了旧的那份（内容 hash 变了）也照样用旧的。
 *   ⇒ 现在多一道校验：状态文件里的 liveDoc 换了（__lh 变了）就丢掉缓存重取。
 */
let liveDocCacheVal = null
let liveDocCacheKey = ''
function liveDocCache() {
  try {
    const j = stateRead()
    const d = j && j.liveDoc
    if (d && Array.isArray(d.chatReply) && d.chatReply.length) {
      const key = String(d.__lh || '')
      if (liveDocCacheVal && key && key === liveDocCacheKey) return liveDocCacheVal
      liveDocCacheVal = d
      liveDocCacheKey = key
      return d
    }
  } catch { /* 拉不到就用兜底 */ }
  return null
}

function danmakuPhrasePool() {
  /* 🔴🔴🔴 2026-10-26 主人：「我说的直播间模式只是换个不同文字的弹幕模式，
   *   你我现在点了直播间模式，为什么还有主人的字眼」
   *
   *   **真因**：这个池子原来**只装她自己那套话**（personas/*.json 的 danmaku
   *   + 各状态台词）—— 那些话全是**对着主人说的**（"主人加油呀～""不要熬夜呀主人"）。
   *   ⇒ 切到直播间模式，飘的还是这些 ⇒ 观众看着满屏"主人"，莫名其妙。
   *
   *   ✅ 修法：**池子跟字幕模式走**。
   *     · 普通模式 ⇒ 她自己那套（对主人说的话）
   *     · 直播间模式 ⇒ personas/live/ 那套（给观众看的话，**没有一个"主人"**）
   *
   *   ⚠️ 直播间模式**不再混** idle/watch/run 这些状态台词 ——
   *     那些也是对主人说的（"主人在忙吗…"）⇒ 混进来就又漏"主人"了。
   *
   *   ⚠️⚠️ 2026-10-26 第二个坑（主人：「点击选项就能完全不见了」）：
   *     换池子还不够 —— **洗牌袋也得换**。
   *     `dmPhraseBag` 里装的是**上一套模式**的句子；不重置的话，
   *     切了模式还要等旧那袋（几十条）飘完才换新的 ⇒ 看着像"点了没反应"。
   *     ⇒ 换池子的地方统一走 resetDanmakuPhrases()。
   */
  if (subtitleMode === 'live') {
    /* 🔴🔴🔴 2026-10-27（主人：「换人格等同换人」+「切人格弹幕要立即生效」）
     *
     *   直播间模式的弹幕池有**两个候选**：
     *     ① 人格自己的 live 段（personas/entp.json 的 live.reply/thanks/care）
     *        —— 这才是"这个人"在直播间会说的话
     *     ② 共用的 personas/live/phrases.json（60 句，全员一样）
     *        —— 那是老设计，切人格时它一句都不变 ⇒ 人格白切
     *
     *   ⚠️ 原来这里**只读 ②**（liveDocCache），所以切到 ENTP 弹幕还是
     *      「嗯嗯，小鱼看到啦～」—— 那是共用库的话，不是本鱼的。
     *
     *   ✅ 现在：**① 优先**，① 没有（老版人格文件没写 live 段）才退回 ②。
     *   故事永远不进池子（只由送礼/点播现编触发，见 live-say.mjs）。
     */
    const out = []
    const doc = personaDoc()
    const pl = doc && doc.live
    const live = liveDocCache()
    const personaKeys = ['reply', 'thanks', 'care', 'greet', 'careAll']
    const hasPersonaLive = Boolean(pl && typeof pl === 'object'
      && personaKeys.some((k) => Array.isArray(pl[k]) && pl[k].length))
    if (hasPersonaLive) {
      /* 有自己 live 段的人格：只用自己的池子，绝不混共用库的软话。
         这正是「切人格弹幕要跟着换」的硬保证。 */
      for (const k of personaKeys) {
        const a = pl[k]
        if (Array.isArray(a)) for (const s of a) if (s) out.push(String(s))
      }
      // 老版本人格文件可能没有 careAll ⇒ 只补这一组，不补别的
      if (!Array.isArray(pl.careAll) || !pl.careAll.length) {
        const a = live && live.careAll
        if (Array.isArray(a)) for (const s of a) if (s) out.push(String(s))
      }
    } else {
      /* 老人格没有 live 段 ⇒ 才退回共用库（全员同一套的那种） */
      for (const k of ['chatReply', 'thanks', 'care', 'careAll']) {
        const a = live && live[k]
        if (Array.isArray(a)) for (const s of a) if (s) out.push(String(s))
      }
    }
    // 兜底（两份都拉不到时）
    if (!out.length) {
      for (const s of ['小鱼在看着呢～', '直播间好热闹呀～', '欢迎新来的朋友～']) {
        out.push(s)
      }
    }
    /* ③ 保险：只收**短句**（≤25 字）——
     *   故事（60 字）永远不该走"自动补货"那条路。 */
    const seenL = new Set()
    return out.filter((s) => {
      if (seenL.has(s)) return false
      seenL.add(s)
      return String(s).length <= 25
    })
  }

  /* 🔴 2026-10-26 修（真 bug）：这里原来**只读页面自带的兜底 PERSONAS**，
   *   没有走 personaDoc() 后端优先 ⇒
   *   personas/*.json 里新加的 48 条弹幕**一条都飘不出来**。
   *   （同一文件里 expressions / chat_danmaku 都是 doc?.xxx 后端优先，
   *     只有 danmaku 不是 —— 漏改一处，新内容就等于不存在。）
   *   ⇒ 现在后端优先，页面兜底最后才用。 */
  const doc = personaDoc()
  const p = PERSONAS[state.persona] || (isCustomPersonaId(state.persona) ? PERSONAS.custom : PERSONAS.infp)
  const keys = ['danmaku', 'idle', 'watch', 'run', 'error', 'feed', 'sleep']
  const out = []
  for (const k of keys) {
    // ① 后端（权威）：personas/*.json 的 lines.* + 顶层的 danmaku 数组
    const serverLines = doc?.lines?.[k]
    if (Array.isArray(serverLines)) for (const s of serverLines) if (s) out.push(String(s))
    if (k === 'danmaku' && Array.isArray(doc?.danmaku)) {
      for (const s of doc.danmaku) if (s) out.push(String(s))
    }
    // ② 页面兜底（接口不通时用）
    const a = p[k]
    if (Array.isArray(a)) for (const s of a) if (s) out.push(String(s))
  }
  // 她此刻在干嘛（宿主推来的 activity）—— 只在她"不在思考中"的时候掺进去，
  // 否则弹幕会一直滚"鱼在想…"，看着像卡住了。
  /* ⚠️ 2026-11-11：用 factText（事实反馈），不是 curActivity（她说过的话）。
   *   拿她说过的话当弹幕池素材，会让同一句话反复从弹幕里飘回来。 */
  if (factText && Date.now() - factAt > 8000) out.push(factText)
  /* ⚠️ 这里**不许**去混别的人格（ENTP 的毒舌话不能从 INFP 嘴里出来）。
     AGENTS.md「一个人格一份话术」是硬规矩，宁可池子小也不能串味。
     每份人格的 idle/watch/run/error/feed/sleep 加起来本来就有 20–40 句，
     配洗牌袋（一轮不重复）足够像碎碎念了。 */
  // 去重（不同状态列表里会有重复句）
  const seen = new Set()
  return out.filter((s) => (seen.has(s) ? false : (seen.add(s), true)))
}

function nextDanmakuPhrase() {
  const list = danmakuPhrasePool()
  if (!list.length) return ''
  if (!dmPhraseBag.length) {
    dmPhraseBag = list.slice()
    for (let i = dmPhraseBag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const t = dmPhraseBag[i]; dmPhraseBag[i] = dmPhraseBag[j]; dmPhraseBag[j] = t
    }
    dmStats.rounds++
    dmStats.bagSize = dmPhraseBag.length
  }
  const s = dmPhraseBag.pop() || ''
  if (s) dmStats.phrases++
  return s
}

function buildPool() {
  if (pool.length) return
  for (let i = 0; i < DM_POOL_MAX; i++) {
    const el = document.createElement('div')
    el.className = 'dm'
    el.style.display = 'none'
    // ⚠️ 注意：**没有** animationend 监听。回收靠轨道到期直接复用，
    //    主线程稳态零回调（旧版的回调排队就是尖峰卡顿的来源）。
    danmakuEl.appendChild(el)
    pool.push(el)
  }
}

/** 取一条已经飞完的（或最旧的）池元素来复用。不依赖 animationend。 */
function takeFreeEl(now) {
  // 先按轮转找一条"显示着但早就该飞完了"的
  for (let i = 0; i < DM_POOL_MAX; i++) {
    const el = pool[(poolIdx + i) % DM_POOL_MAX]
    const until = Number(el.__until || 0)
    if (el.style.display === 'none' || until < now) {
      poolIdx = (poolIdx + i + 1) % DM_POOL_MAX
      return el
    }
  }
  return null            // 全在飞（不该发生：轨道数 < 池），这一拍不发
}

/** 找一条已经空出来的轨道；全都还在占 ⇒ -1（这一拍不发，等下一拍） */
function pickFreeLane(now) {
  ensureDmLanes()
  let lane = 0
  for (let i = 1; i < DM_LANES; i++) if (laneFreeAt[i] < laneFreeAt[lane]) lane = i
  return laneFreeAt[lane] > now ? -1 : lane
}

/* 🔴 2026-11-12 高密度：同一视觉轨道允许"前后错开两条"。
 *
 * ## 为什么需要
 *   滚动弹幕吞吐 = 轨道数 ÷ 飞行时间 = 9 ÷ 7 秒 = **1.29 条/秒**。
 *   这是物理天花板，上游给 600 条/分钟也只能显示 77 条/分钟。
 *   ⇒ 高密度时每条轨道容 2 条：一条刚进（占左半）、一条已过半（占右半），
 *     等效 18 条同屏 ⇒ 约 2.6 条/秒。配合 top/bottom/pop 的独立槽位，总吞吐能上去。
 *
 * ⚠️ 只在 dense 时启用；平时（主人手动开弹幕）保持原样，不会显得拥挤。
 * ⚠️ 错开条件是"上一条已经飞过半屏"，避免两条叠在一起看不清。 */
function pickFreeLaneDense(now) {
  ensureDmLanes()
  let lane = 0
  for (let i = 1; i < DM_LANES; i++) if (laneFreeAt[i] < laneFreeAt[lane]) lane = i
  if (laneFreeAt[lane] <= now) return lane
  /* 全占着：看有没有"上一条已过半屏"的轨道可以塞第二条 */
  for (let i = 0; i < DM_LANES; i++) {
    const idx = (lane + i) % DM_LANES
    if (Number(laneTailAt[idx] || 0) > 0 && Number(laneTailAt[idx]) <= now) return idx
  }
  return -1
}

/** ⭐ 2026-11-05 主人：「总要从右往左出现，跟流水一样，腻不腻啊」——
 *  弹幕不再只有 scroll。form 由内容决定：
 *    · 她自己的话 / 重要提示 → top / bottom
 *    · 观众评论 / 长句 → scroll
 *    · 礼物 / 高能短句 / 视觉观察 → pop
 *    · 普通闲聊 → 四种按权重随机（保证形式有变化）
 */
function normalizeDanmakuForm(v) {
  const f = String(v || '').toLowerCase()
  return DM_FORMS.indexOf(f) >= 0 ? f : 'scroll'
}

function weightedDanmakuForm(weights) {
  let total = 0
  for (const k of DM_FORMS) total += Math.max(0, Number(weights[k]) || 0)
  if (total <= 0) return 'scroll'
  let r = Math.random() * total
  for (const k of DM_FORMS) {
    r -= Math.max(0, Number(weights[k]) || 0)
    if (r <= 0) return k
  }
  return 'scroll'
}

function pickDanmakuForm(item) {
  const it = item || {}
  /* 🔴 2026-11-12：电影/游戏高密度弹幕带 forceForm，必须用自己那条的形式；
   *   否则主人全局选「飘过」时，top/bottom/pop 的独立槽位永远用不上。 */
  if (it.forceForm) {
    const forced = String(it.form || (it.meta && it.meta.form) || '').toLowerCase()
    if (DM_FORMS.indexOf(forced) >= 0) return forced
  }
  /* 主人选定的全局出现方式优先；只有「混合」才走内容自适应。 */
  const globalForm = normalizeGlobalDanmakuForm(danmakuForm)
  if (globalForm !== 'mix') {
    if (globalForm === 'scroll') return 'scroll'
    if (globalForm === 'pop') return 'pop'
    dmFixedFlip = !dmFixedFlip
    return dmFixedFlip ? 'top' : 'bottom'
  }
  const explicit = String(it.form || (it.meta && it.meta.form) || '').toLowerCase()
  if (DM_FORMS.indexOf(explicit) >= 0) return explicit
  const text = String(it.text || '')
  if (it.gift) return 'pop'
  /* 2026-11-18：她说的话 / 点击回话也必须参与「混合」——
   * 以前 strong 分支没有 scroll，且调用方把第一片写死 top，
   * 结果点她永远只出固定弹幕，看起来像混合模式没生效。 */
  if (it.strong) return weightedDanmakuForm({ scroll: 0.4, top: 0.25, bottom: 0.2, pop: 0.15 })
  if (it.viewer) return weightedDanmakuForm({ scroll: 0.72, top: 0.08, bottom: 0.1, pop: 0.1 })
  if (it.priority) return weightedDanmakuForm({ scroll: 0.45, top: 0.15, bottom: 0.15, pop: 0.25 })
  /* 普通碎碎念 / 陪伴消息：四种都要有机会，不要回到"永远右→左" */
  const short = text.length <= 14
  return weightedDanmakuForm({ scroll: 0.4, top: 0.2, bottom: 0.2, pop: short ? 0.35 : 0.12 })
}

/* 🔴🔴 2026-11-12 主人要「每秒十几条」——这里必须说清一个物理事实：
 *
 * ## 滚动弹幕的吞吐天花板（算给你看）
 *   吞吐 = 同时可见条数 ÷ 单条飞行时间
 *   9 轨道 ÷ 飞行 7 秒 = **1.29 条/秒**
 *   ⇒ 就算上游给 600 条/分钟，滚动也只能显示 77 条/分钟。**永远到不了十几条/秒。**
 *
 * ## 怎么突破
 *   ① 飞行时间缩短（7s → 2.5s）：3.6 条/秒
 *   ② 同屏条数变多：top/bottom 固定槽 + pop 网格 + 多层滚动
 *   ③ 电影高密度模式（danmakuDensity=high）时，**允许同一条轨道前后错开两条**
 *      （一条刚进、一条已过半），等效轨道数翻倍。
 *
 * ⇒ 高密度模式下走 pickDenseForm：把比例往 top/bottom/pop 倾斜，
 *   这三种不走滚动轨道，吞吐上限高得多（各自有独立槽位/网格）。
 * ⚠️ 只在"电影高密度"时启用；平时（off/local 手动开）保持原样，不打扰。 */
function pickDenseForm(item) {
  const it = item || {}
  const text = String(it.text || '')
  const short = text.length <= 12
  /* 高密度：滚动只占三成，其余分给固定槽和弹出（它们能并行铺满屏）。 */
  return weightedDanmakuForm({ scroll: 0.28, top: 0.26, bottom: 0.26, pop: short ? 0.32 : 0.14 })
}

function normalizeDanmakuHoldMs(v, form) {
  if (form === 'scroll') return 0
  let n = Number(v)
  if (!Number.isFinite(n) || n <= 0) n = 2600
  return Math.max(700, Math.min(12000, Math.round(n)))
}

/** 固定形态（top/bottom/pop）：不占滚动轨道，走独立槽位/网格。 */
function emitDanmakuFixed(item, form, now) {
  buildPool()
  let slot = -1
  if (form === 'pop') {
    const want = Number(item.slot)
    if (Number.isInteger(want) && want >= 0 && want < dmPopFree.length) {
      if (dmPopFree[want] > now) return false
      slot = want
    } else {
      const start = Math.floor(Math.random() * dmPopFree.length)
      for (let i = 0; i < dmPopFree.length; i++) {
        const idx = (start + i) % dmPopFree.length
        if (dmPopFree[idx] <= now) { slot = idx; break }
      }
    }
    if (slot < 0) return false
  } else {
    const free = form === 'top' ? dmTopFree : dmBottomFree
    const want = Number(item.slot)
    if (Number.isInteger(want) && want >= 0 && want < free.length && free[want] <= now) slot = want
    else {
      for (let i = 0; i < free.length; i++) {
        if (free[i] <= now) { slot = i; break }
      }
    }
    if (slot < 0) return false
  }
  const el = takeFreeEl(now)
  if (!el) return false
  const holdMs = normalizeDanmakuHoldMs(item.holdMs, form)
  const box = danmakuBox()
  /* ⭐ 2026-11-23 屏幕适配：统一公式算字号/最大宽度/换行，长句不再撑出 #danmaku。 */
  const fit = window.DanmakuFit ? window.DanmakuFit.fitText(item.text, dmFitOpts({
    vw: box.width, vh: box.height, preferredFont: Number(item.fs) || 20,
    form: form, maxLines: form === 'pop' ? 2 : 3,
  })) : null
  const maxTextW = fit ? fit.maxWidth : Math.max(80, box.width - 16)
  const fs = fit ? fit.fontSize : Math.max(12, Math.min(22, Math.round(Number(item.fs) || 20)))
  const drawText = fit ? fit.lines.join('\n') : String(item.text || '')
  el.className = 'dm dm-' + form
  el.__companion = Boolean(item.companion)
  el.__kind = String(item.kind || (item.meta && item.meta.source === 'movie-performance' ? 'movie' : ''))
  el.__launch = Boolean(item.launch)
  /* 池子是复用的：上一条长句留下的换行/最大宽度/动画状态必须清掉，
   * 否则下一条会继承上一句的排版，看起来就是“字体显示不全/被裁”。 */
  el.style.whiteSpace = 'nowrap'
  el.style.maxWidth = 'none'
  el.style.wordBreak = 'normal'
  el.style.lineHeight = 'normal'
  el.style.transform = ''
  el.style.animation = 'none'
  el.textContent = drawText
  el.style.display = 'block'
  el.style.fontSize = `${fs}px`
  el.style.maxWidth = `${maxTextW}px`
  el.style.width = 'auto'
  if (fit && fit.lines.length > 1) {
    el.style.whiteSpace = 'pre-line'
    el.style.wordBreak = 'break-word'
    el.style.lineHeight = '1.15'
    el.style.width = `${fit.width}px`
  } else {
    el.style.whiteSpace = form === 'pop' ? 'nowrap' : 'normal'
    el.style.wordBreak = 'break-word'
    el.style.lineHeight = '1.15'
  }
  el.style.color = item.color || pick(DM_COLORS)
  el.style.textShadow = item.strong
    ? '0 0 6px rgba(0,0,0,.95), 0 2px 3px rgba(0,0,0,.95)'
    : ''
  const vw = box.width
  const vh = box.height
  /* 先量这条自己的真实高度，再决定 top：不然 pop/底部的多行句会被弹幕框底边裁掉。 */
  const eh = Math.max(12, Math.round(el.getBoundingClientRect().height || el.scrollHeight || fs * 1.4))
  /* pop 的实测高度受 transform 影响（动画正在缩放时 rect 会偏小），
   * 单行文字的高度直接用行高算更可靠。 */
  const ehPop = Math.max(12, Math.round(fit ? fit.height : fs * 1.35))
  if (form === 'top') {
    el.style.left = '50%'
    let y = vh * (0.08 + slot * 0.09)
    y = Math.max(2, Math.min(vh - eh - 2, y))
    el.style.top = `${Math.round(y)}px`
  } else if (form === 'bottom') {
    el.style.left = '50%'
    let y = vh * (0.66 + slot * 0.08)
    y = Math.max(2, Math.min(vh - eh - 2, y))
    el.style.top = `${Math.round(y)}px`
  } else {
    /* 2026-11-12：pop = 横带。纵向一条独占一行（天然不重叠），
     * 横向随机铺满整窗 —— 真实的「满屏突然冒出来」，可以压过她。
     * ⚠️ 宽度必须用 dmTextWidth 量（跟上面缩字号同一个尺子）：
     *   真机实测 offsetWidth 在这一刻可能量到 0 或池子上一条的残留 ⇒
     *   回退成估算值会偏小，而实际渲染 360px ⇒ 仍然飞出窗外（实测 left=−32）。
     *   canvas 量宽不受布局时机影响。 */
    const ew = Math.max(20, Math.min(maxTextW, fit ? fit.width : dmTextWidth(drawText, fs)))
    const cellH = (vh * 0.72) / DM_POP_ROWS
    const row = slot % DM_POP_ROWS
    let cx = (vw - ew) * (0.06 + Math.random() * 0.88) + ew / 2
    cx = Math.max(ew / 2 + 2, Math.min(vw - ew / 2 - 2, cx))
    /* 纵向抖动按「这一行还剩多少空隙」收：单行高度接近 cellH 时不抖，避免压到隔壁行 */
    const jitterY = Math.max(0, (cellH - ehPop) / 2) * 0.6
    let cy = vh * 0.12 + cellH * (row + 0.5) + (Math.random() * 2 - 1) * jitterY
    cy = Math.max(ehPop / 2 + 2, Math.min(vh - ehPop / 2 - 2, cy))
    el.style.left = `${Math.round(cx)}px`
    el.style.top = `${Math.round(cy)}px`
  }
  el.style.animation = 'none'
  el.style.animationName = form === 'pop' ? 'dmPop' : 'dmFixed'
  el.style.animationDuration = `${(holdMs / 1000).toFixed(2)}s`
  el.style.animationTimingFunction = 'ease-out'
  el.style.animationFillMode = 'forwards'
  el.style.animationIterationCount = '1'
  el.__until = now + holdMs + 120
  el.__gone = now + holdMs
  if (form === 'top') dmTopFree[slot] = el.__until
  else if (form === 'bottom') dmBottomFree[slot] = el.__until
  else dmPopFree[slot] = el.__until
  dmStats.emitted++
  dmStats.forms[form] = (dmStats.forms[form] || 0) + 1
  dmStats.lastAt = Date.now()
  return true
}

/** 真正把一条弹幕交给 DOM（唯一出口）。返回是否发成功。 */
function emitDanmaku(item) {
  /* off = 一条都不许画；全屏模式只允许 danmaku.html 画，
     本窗口再来一条就是“局域弹幕漏字”。 */
  if (danmakuMode === 'off') return false
  if (danmakuMode === 'full') return false
  if (danmakuEl.style.display === 'none') return false
  buildPool()
  const now = performance.now()
  /* 启动导演给的 hero 用 pop 的视觉；其它照原规则。 */
  const form = String(item.form || '').toLowerCase() === 'hero' ? 'pop' : pickDanmakuForm(item)
  if (form !== 'scroll') return emitDanmakuFixed(item, form, now)
  ensureDmLanes()
  const wantedLane = Number(item.lane)
  /* 🔴 2026-11-12：高密度时用 pickFreeLaneDense（允许一轨两条，错开半屏），
   *   否则滚动吞吐永远是 1.29 条/秒，到不了"满屏"。 */
  const dense = item.density === 'high' || item.density === 'shield'
  const lane = Number.isInteger(wantedLane) && wantedLane >= 0 && wantedLane < DM_LANES
    ? wantedLane
    : (dense ? pickFreeLaneDense(now) : pickFreeLane(now))
  if (lane < 0) return false
  if (!dense && laneFreeAt[lane] > now) return false
  const el = takeFreeEl(now)
  if (!el) return false

  el.className = 'dm'
  el.__companion = Boolean(item.companion)   // 电影联动弹幕：离开视频时要能单独清掉
  el.__kind = String(item.kind || (item.meta && item.meta.source === 'movie-performance' ? 'movie' : ''))
  el.__launch = Boolean(item.launch)
  /* 池子复用：清掉上一条长句留下的换行/最大宽度（见 emitDanmakuFixed 同款原因）。 */
  el.style.whiteSpace = 'nowrap'
  el.style.maxWidth = 'none'
  el.style.wordBreak = 'normal'
  el.style.lineHeight = 'normal'
  el.style.transform = ''
  const box = danmakuBox()
  /* ⭐ 2026-11-23 屏幕适配：统一公式算字号/最大宽度/换行。 */
  const fit = window.DanmakuFit ? window.DanmakuFit.fitText(item.text, dmFitOpts({
    vw: box.width, vh: box.height, preferredFont: Number(item.fs) || 20,
    form: 'scroll', maxLines: 2,
  })) : null
  const maxTextW = fit ? fit.maxWidth : Math.max(80, box.width - 16)
  const fs = fit ? fit.fontSize : Math.max(12, Math.min(22, Math.round(Number(item.fs) || 20)))
  const drawText = fit ? fit.lines.join('\n') : String(item.text || '')
  el.textContent = drawText
  el.style.fontSize = `${fs}px`
  el.style.maxWidth = `${maxTextW}px`
  /* 🔴 2026-11-13 修「局域弹幕变成竖排/一个字一行」：
   *   滚动弹幕的 left 在 box 右边缘之外（起点 100vw），如果这时用
   *   `white-space: normal`，绝对定位元素的可用宽度 = 0 ⇒ 收缩到 1 个字宽
   *   ⇒ 整句被拆成一列竖排（截图实测：width=20px、height=300px）。
   *   短句一律 nowrap（按文字实际宽度展开）；只有确实超宽的长句才限宽换行，
   *   并且**必须显式给 width**，不能靠 shrink-to-fit。 */
  if (fit && fit.lines.length > 1) {
    el.style.width = `${fit.width}px`
    el.style.whiteSpace = 'pre-line'
    el.style.wordBreak = 'break-word'
    el.style.lineHeight = '1.15'
  } else {
    el.style.width = 'auto'
    el.style.whiteSpace = 'nowrap'
    el.style.wordBreak = 'normal'
    el.style.lineHeight = 'normal'
  }
  el.style.color = item.color || pick(DM_COLORS)
  // 回话弹幕描边更重，桌面上也看得清
  el.style.textShadow = item.strong
    ? '0 0 6px rgba(0,0,0,.95), 0 2px 3px rgba(0,0,0,.95)'
    : ''

  // ② 轨道定位（不再随机 top）：每条轨道一个高度带，垂直居中于带内
  const laneH = box.height / DM_LANES
  const textH = fit ? Math.max(fs, fit.height) : fs
  const top = 2 + lane * laneH + Math.max(0, (laneH - textH) / 2)
  el.style.top = `${Math.round(top)}px`
  el.style.left = `${item.startX !== undefined ? item.startX : Math.round(box.right)}px`
  // 🔴 必须先变成可见，才能量出真实宽度（见下面 dist 那段的长注释）
  el.style.display = 'block'

  // ③ 距离必须按**这一条自己的宽度**算。
  //
  // 🔴🔴 2026-10-25 深夜 截图抓到的真实现象：屏幕左边缘卡着一排半截字
  //   （"主人啦！""好呀"那种，左边被切掉一刀，然后永远不动）。
  // 两个错叠在一起，第一次修只修了前一半：
  //   ① `--dm-dist` 原来是**固定值** innerWidth+260 —— 长句能到 600px 宽，
  //      平移 innerWidth+260 之后右端还留在屏幕里，又被 fill-mode:forwards
  //      永久钉住 ⇒ "贴边残字"。
  //   ② 改成按元素宽度算之后**还是错**，因为我在 `display:none` 的状态下读
  //      scrollWidth —— 不可见元素量出来恒为 0，兜底成 200，等于没改。
  //      实测证据：位置采样里 20+ 条弹幕的 left 全是 -240（同一个兜底值），
  //      而它们宽度从 100 到 280 不等。
  //   ✅ 顺序改成：**先 display:block（字号/内容都设好）→ 再量 → 再设 --dm-dist**
  //      这一条 layout 是必须付的（每秒约 1 次，7 条轨道分摊），
  //      和旧版"每帧读 offsetWidth"不是一个量级。
  const elW = Math.max(40, el.getBoundingClientRect().width || el.scrollWidth || 0)
  /* 旅行总距离按 box 右边缘算：从 box.right 飞到 box.left 外，正好完整离开这个局域框。 */
  const dist = box.right + elW + 40
  /* ⭐ 2026-10-27 主人：「观众的评论动得好快啊」（同时说的还有全屏那边）
     局域这边其实**不快**（窗口 440 宽 ⇒ 速度约 55px/秒，算慢的），
     但为了跟全屏窗观感一致，观众评论统一走一条"按距离定速"的规矩：
     约 0.55 屏/秒。她自己的台词保持原样（主人没提，不动）。
     ⇒ 用 `item.viewer` 标记区分，不用"有没有 color"（她的话也可能带色）。 */
  const dur = item.viewer
    ? Math.min(20_000, Math.max(9_000, dist / 0.55))
    : (item.strong ? 6800 : (7 + Math.random() * 4) * 1000)
  el.style.setProperty('--dm-dist', `-${dist}px`)
  el.style.setProperty('--dm-dur', `${(dur / 1000).toFixed(2)}s`)

  // ④ 🔴 重启动画**不靠** 清空+offsetWidth，而是换 keyframe 名（dmA/dmB 交替）。
  //    换名字本身就会重启动画 ⇒ 没有强制同步重排，这是去掉卡顿的关键一步。
  dmFlip ^= 1
  el.style.animation = 'none'
  el.style.animationName = dmFlip ? 'dmA' : 'dmB'
  el.style.animationDuration = `${(dur / 1000).toFixed(2)}s`
  el.style.animationTimingFunction = 'linear'
  el.style.animationFillMode = 'forwards'
  el.style.animationIterationCount = '1'

  // ⑤ 记账：这条轨道要占用多久
  /* 🔴 2026-10-26：原来记的是**理论时长**（now + dur + 140），
   *   可弹幕**实际**出界的时刻可能早得多（起点在屏幕内时只飞了 0~0.6 屏宽）。
   *   ⇒ 轨道被白占 7~11 秒 ⇒ 7 条轨道全占死 ⇒ 新的挤不进来（看着像"弹幕没了"）。
   *   ⇒ 现在按**真实位移**算：这条要飞 dist 像素，时长 dur 秒，
   *   起点 left 决定它什么时候出界（left + width <= 0 才是真出界）。 */
  const leftStart = item.startX !== undefined ? item.startX : box.right
  // 真正出界需要的位移 = 起点 + 自身宽度（再留 40px 余量）
  const needPx = Math.max(0, leftStart + elW + 40)
  // 按 dist/总距离 的比例算它实际占轨道的时间
  const realDur = dur * (needPx / Math.max(1, dist))
  el.__until = now + realDur + 140
  // 记录"出界即回收"的时刻（比 __until 略早一点点，确保不残留）
  el.__gone = now + realDur * 0.98
  laneFreeAt[lane] = el.__until
  /* 🔴 2026-11-12 高密度多层：记下"上一条飞到半屏"的时刻 ——
   *   过了这个点，同一条轨道可以塞第二条（一前一后错开，不会叠在一起）。 */
  laneTailAt[lane] = now + realDur * 0.5
  dmStats.emitted++
  dmStats.forms.scroll = (dmStats.forms.scroll || 0) + 1
  dmStats.lastAt = Date.now()
  return true
}

/** 排障口子：主人问"弹幕会不会几句就没了"时，用数字回答，别用眼睛。
 *  ⚠️ visible 只算"真的还在飞"的（__until 未到），不能算 display!=='none' ——
 *    动画跑完靠 fill-mode:forwards 停在屏幕外，那些元素的 display 仍是 block，
 *    按 display 数会得出"40 条同时在屏幕上"的假结论（我自己先误读过一次）。 */
window.__dmStats = () => {
  const now = performance.now()
  let flying = 0
  let onScreen = 0
  const box = danmakuBox()
  ensureDmLanes()
  if (danmakuEl) {
    for (const c of danmakuEl.children) {
      if (Number(c.__until || 0) <= now) continue
      flying++
      // 🔴 2026-10-26：flying 只数"还没到期"的；
      //   onScreen 才数"**还在屏上**的" —— 原来把已出界的也算成 flying，
      //   于是"flying=7" 实际上一条都看不见，统计骗人（主人报"弹幕没了"时我就被它带偏过）。
      const r = c.getBoundingClientRect()
      if (r.right > box.left && r.left < box.right) onScreen++
    }
  }
  return {
    ...dmStats,
    forms: { ...dmStats.forms },
    queued: dmQueue.length,
    lanes: DM_LANES,
    fit: { width: Math.round(box.width), height: Math.round(box.height), fontSize: dmFontSizeForBox(box) },
    poolSize: DM_POOL_MAX,
    bagLeft: dmPhraseBag.length,
    bagTotal: danmakuPhrasePool().length,
    bagSize: dmStats.bagSize,
    mode: danmakuMode,
    pump: Boolean(dmPumpTimer),
    dom: danmakuEl ? danmakuEl.children.length : 0,
    flying,                 // 还没到期的条数（≤ lanes）
    onScreen,                // ★**真正还在屏上**的条数（出界的不算）
    launch: window.LaunchBurst ? window.LaunchBurst.state() : null,
  }
}

/** ⭐ 2026-11-12：启动弹幕的局域出口。
 *  只执行宿主给的 LaunchPlan；普通弹幕泵/预设逻辑完全不走这里。 */
function startLocalLaunchBurst(plan) {
  if (!plan || !Array.isArray(plan.items) || !plan.items.length) return false
  if (String(plan.mode || '') !== 'local') return false
  if (danmakuMode !== 'local') return false
  if (!window.LaunchBurst) return false
  syncDanmakuBox()
  danmakuEl.style.display = 'block'
  buildPool()
  startDanmakuPump()
  const sink = {
    spawn(item) {
      if (danmakuMode !== 'local') return false
      try { return emitDanmaku({ ...item, launch: true }) === true } catch { return false }
    },
    clear() {
      /* off/切模式由 setDanmakuMode 负责清场；这里只让执行器停掉自己的定时器。
         新一轮替换旧一轮时，把上一轮还没飞完的启动弹幕收掉，不跟新演出打架。 */
      for (const el of pool) {
        if (!el || !el.__launch) continue
        el.style.display = 'none'
        el.style.animation = 'none'
        el.__until = 0
        el.__gone = 0
        el.__launch = false
      }
      laneFreeAt.fill(0)
      dmTopFree.fill(0)
      dmBottomFree.fill(0)
      dmPopFree.fill(0)
      launchBurstActive = false
    },
    onDone() {
      launchBurstActive = false
      try { window.__petLog && window.__petLog('启动弹幕（局域）收尾') } catch { }
    },
  }
  const ok = window.LaunchBurst.run(plan, sink)
  if (ok) launchBurstActive = true
  try { window.__petLog && window.__petLog('启动弹幕（局域）开始：' + (plan.items || []).length + ' 条') } catch { }
  return ok
}

/**
 * 泵：唯一的发射定时器。
 * ① 有空轨道 ⇒ 从队头取一条发（发不出去就放回去，不丢）
 * ② 队列空、且局域弹幕开着 ⇒ 补一句台词（洗牌袋 ⇒ 循环播放）
 * ③ 一层 while 最多铺满所有轨道，绝不一次性刷爆
 */
function pumpDanmaku() {
  /* 🔴 2026-11-12：弹幕总开关关着时，泵一步都不许走。
     以前这里只看 display，但 speakViaDanmaku/chat 会把 display 临时点亮 ⇒
     主人明明关了弹幕，局域层又被她一句话拉起来。 */
  if (danmakuMode === 'off') return
  if (danmakuEl.style.display === 'none') return
  buildPool()
  /* 🔴 2026-10-26：把**已经飞出屏幕**的弹幕收起来（display:none）。
   *   它们虽然还在 DOM 里（animation-fill-mode:forwards 停在屏幕外），
   *   但会占着 DOM 节点，也会让"flying"的统计骗人。 */
  {
    const t = performance.now()
    for (const el of pool) {
      if (el.style.display === 'none') continue
      if (Number(el.__gone || 0) > 0 && t >= Number(el.__gone)) {
        el.style.display = 'none'
        el.__until = 0
        el.__gone = 0
      }
    }
  }
  /* 🔴 2026-11-12 主人要「每秒十几条」：一拍发更多条。
   *   原来一拍最多 2 条、泵 220ms ⇒ 约 9 条/秒封顶。
   *   现在一拍最多 6 条、泵 60ms ⇒ 约 100 条/秒封顶，实际由队列供给决定。
   *   ⚠️ 仍然"一条接一条"发，不会一开屏就把轨道塞满 —— 只是节奏快了。 */
  for (let guard = 0; guard < 6; guard++) {
    const now = performance.now()
    /* 🔴🔴🔴 2026-10-27 主人：「我输入的她回答的都没飘在字幕上」
       真因：下面这段原来是
         if (!dmQueue.length) { 从池子补一句预设台词 }
         const item = dmQueue[0]      ← **永远取队头**
       ⇒ 队列里永远有东西（泵一空就自动补预设台词），
         她的话推进去只能排在这些预设台词**后面**
         ⇒ 主人看到的是"一直飘预设台词，她刚说的话不出现"。

       ✅ 现在：**strong（她说的话）优先**。
         从队列里挑出第一条 `strong` 的发，没有才按原顺序发。
         ⚠️ 只挑 strong，别的相对顺序不变（预设台词还是先进先出）。
         ⚠️ 自动补货那条保持原样：队列真空了才补，不跟她的话抢。 */
    /* 🔴 2026-11-10 主人：「我不喜欢预设」——**她的碎碎念**不再自动补；
     *   ⭐ 2026-11-11：弹幕预设恢复（只用于调试）——`dmAutoFill` 由 presetDmOff 决定，
     *   队列空了再从 danmakuPhrasePool 取一条，不拿罐头话冒充她刚说的话。 */
    if (!dmQueue.length) {
      if (launchBurstActive) return
      /* 🔴 2026-11-16 主人：「预设弹幕应该只在登录的时候出现，其它时候用模型生成的弹幕」。
       *   游戏在前台时**绝不自动补预设池** —— 游戏里只允许模型弹幕/她说的话/攻略。
       *   否则局域模式下屏幕会被死记硬背的人格台词填满。 */
      if (typeof gameIsActive === 'function' && gameIsActive()) return
      if (!dmAutoFill || presetDmOff) return
      /* 🔴 2026-11-15 局域数量档：自动补货的最小间隔跟「弹幕数量」走。
       *   原来轨道一空就补 ⇒ 局域永远 ~1-2 条/秒，主人调数量档毫无作用。
       *   她的 strong 话/聊天回应不走这里，不受影响。 */
      const nowMs = performance.now()
      if (nowMs < nextAutoFillAt) return
      const t = nextDanmakuPhrase()
      if (!t) return
      dmQueue.push({ text: t, color: pick(DM_COLORS), strong: false, priority: 0 })
      nextAutoFillAt = nowMs + (LOCAL_FILL_GAP[danmakuDensity] || 4500)
    }
    // ⭐ 优先发她说的话（strong）；没有就按 priority（联动短评）优先，再按原顺序
    let pickIdx = 0
    let bestPrio = -1
    for (let i = 0; i < dmQueue.length; i++) {
      const it = dmQueue[i]
      if (!it) continue
      if (it.strong) { pickIdx = i; bestPrio = 999; break }
      const p = Number(it.priority) || 0
      if (p > bestPrio) { bestPrio = p; pickIdx = i }
    }
    const item = dmQueue[pickIdx]
    /* scroll 才需要滚动轨道；top/bottom/pop 走自己的槽位，不被满轨道卡住。 */
    if (pickDanmakuForm(item) === 'scroll' && pickFreeLane(now) < 0) return
    if (!emitDanmaku(item)) return            // 没发出去：留着，下一拍再来
    dmQueue.splice(pickIdx, 1)
  }
}

function startDanmakuPump() {
  /* off 是硬闸：任何调用方（说话/聊天/直播）都不能把泵重新点起来。 */
  if (danmakuMode === 'off') return
  if (dmPumpTimer) return
  // 60ms 一拍（2026-11-12：220→60，配合"满屏弹幕"）；比轨道释放间隔细得多
  dmPumpTimer = setInterval(pumpDanmaku, 60)
}

function stopDanmakuPump() {
  if (dmPumpTimer) { clearInterval(dmPumpTimer); dmPumpTimer = null }
}

/**
 * ⭐⭐ 2026-11-10 主人：「为什么我退出视频了，还是在输出之前视频的弹幕内容？」
 *
 * 真因：电影弹幕有**四层**缓存 ——
 *   ① 宿主 companion.dmQueue ② 页面 companionDmQ ③ 页面 dmQueue ④ 已经在飞的 DOM 元素。
 *   离开视频时宿主会发 clear token，但页面只清了 ②；③ 里已经排队的、④ 里已经上屏的
 *   还会继续飘 7~20 秒 ⇒ 主人看到的就是"退出视频还在说上一部片"。
 * ⇒ 这里按来源清：只清 `companion`（电影/联动）的，不动她自己正在说的话。
 */
function clearDanmakuNow(why, kind) {
  try {
    const onlyKind = String(kind || '')
    for (let i = dmQueue.length - 1; i >= 0; i--) {
      const it = dmQueue[i]
      if (!it || !it.companion) continue
      if (onlyKind && String(it.kind || (it.meta && it.meta.source === 'movie-performance' ? 'movie' : '')) !== onlyKind) continue
      dmQueue.splice(i, 1)
    }
    if (typeof companionDmQ !== 'undefined' && Array.isArray(companionDmQ)) {
      for (let i = companionDmQ.length - 1; i >= 0; i--) {
        const it = companionDmQ[i]
        if (!it) continue
        if (onlyKind && String(it.kind || (it.meta && it.meta.source === 'movie-performance' ? 'movie' : '')) !== onlyKind) continue
        companionDmQ.splice(i, 1)
      }
    }
    if (typeof companionDmTimer !== 'undefined' && companionDmTimer && (!onlyKind || !companionDmQ.length)) {
      clearTimeout(companionDmTimer)
      companionDmTimer = null
    }
    for (const el of pool) {
      if (!el || !el.__companion) continue
      if (onlyKind && String(el.__kind || '') !== onlyKind) continue
      el.style.display = 'none'
      el.style.animation = 'none'
      el.__until = 0
      el.__gone = 0
      el.__companion = false
    }
    /* 她没在说话才释放轨道；否则让她的字正常飞完。 */
    if (!voiceBusy && !bubbleTyping && !speakQueue.length) {
      laneFreeAt.fill(0)
      dmTopFree.fill(0)
      dmBottomFree.fill(0)
      dmPopFree.fill(0)
    }
    try { window.__petLog && window.__petLog('danmaku cleared：' + String(why || '')) } catch { }
  } catch { /* 清弹幕失败不影响任何东西 */ }
}

let danmakuMode = 'off'
/** 主人亲手改过弹幕模式的时刻（+静默期）—— 期间不接受状态文件回灌的旧值。
 *  见下面轮询里的长注释：这就是"开了又自己关掉"的主因。 */
let danmakuUserUntil = 0
const DM_GRACE_MS = 15_000
/* ⭐ 2026-11-15 局域弹幕数量档：跟全局「弹幕数量」（petDanmakuDensity）同一套刻度。
 *   局域自动补货的**最小间隔**（她的 strong 话/聊天回应不受限，那是内容不是数量）：
 *   少 = 偶尔一句；正常 = 一直有几条；多 = 热闹；满屏 = 尽量多。 */
let danmakuDensity = 'normal'
const LOCAL_FILL_GAP = { low: 9000, normal: 4500, high: 2200, shield: 600 }
let nextAutoFillAt = 0

function setDanmakuMode(mode, fromState) {
  mode = (mode === 'full' || mode === 'local') ? mode : 'off'
  /* 第一次开弹幕前再兜一次初始值：页面加载时 stateRead() 可能还没推过来，
     不能等第一次轮询（那会先铺 6 条预设）。主人没亲手改过开关时才采信。 */
  if (!localChangedAt.presetDm) {
    try {
      const j0 = stateRead()
      if (j0) visionOn = Boolean(j0.vision_on)
      if (j0 && typeof j0.danmakuPresetOff === 'boolean') {
        presetDmOff = Boolean(j0.danmakuPresetOff)
        dmAutoFill = !presetDmOff   /* 2026-11-11：预设弹幕恢复（只用于调试） */
      }
    } catch { }
  }
  // 用户亲手点的（不是状态回灌）⇒ 进入静默期，别让 2 秒后的轮询把它顶掉
  if (!fromState) danmakuUserUntil = Date.now() + DM_GRACE_MS
  if (mode === danmakuMode) {
    if (mode === 'local') syncDanmakuBox()   // 窗口/画布可能刚变过，重开时再量一次
    /* 2026-11-02：主人亲手点同一模式也要通知宿主一次。
       全屏窗可能刚从屏幕外拉回来、或者宿主重启过，这一下点击必须能触发
       EnsureDanmakuWindow + PushDanmakuMode；否则"点全屏弹幕没反应"。
       ⚠️ 状态回灌（fromState=true）不重复通知：否则每轮状态同步都可能
          把全屏页 start() 一次，预设台词会被一遍遍重铺。 */
    if (!fromState) {
      try { if (hasHost) window.chrome.webview.postMessage('pet:danmaku:' + mode) } catch { }
    }
    return
  }
  danmakuMode = mode
  state.cfg = state.cfg || {}
  state.cfg.danmakuMode = mode
  state.cfg.danmaku = (mode !== 'off')   // 兼容老字段
  // ① 本窗口只画 local
  if (mode === 'local') {
    syncDanmakuBox()
    danmakuEl.style.display = 'block'
    buildPool()
    /* 🔴🔴 2026-10-27 主人：「在右键菜单里，弹幕的二级添加关闭预设弹幕的功能，
       关闭之后飘的弹幕都是联动弹幕」

       ## 原来这里写死 `dmAutoFill = true`
         ⇒ 每次开弹幕都无条件把"预设台词补货"打开
         ⇒ 关都关不掉（浏览器里改完，一开关就复原）。

       ## 现在
         ⭐ 2026-11-11：预设弹幕恢复，只用于调试。
         主人原话：不喜欢的是她的碎碎念预设，不是弹幕预设。
         局域弹幕只飘她真的说的话（sayIt → speakViaDanmaku），
         但调试期间允许 danmakuPhrasePool() 自动补货。 */
    dmAutoFill = !presetDmOff
    startDanmakuPump()
    pumpDanmaku()
  } else {
    danmakuEl.style.display = 'none'
    stopDanmakuPump()
    launchBurstActive = false
    /* 关掉/切全屏时把启动导演也停掉；否则它会在看不见的地方空转十几秒。 */
    try { window.LaunchBurst && window.LaunchBurst.cancel('mode-change') } catch { }
    // 弹幕关了 ⇒ 聊天回应也不该再飘（否则主人关了弹幕还被刷屏）
    chatDmBag = []
    chatDmBagPersona = ''
    // 🔴🔴🔴 2026-10-25 晚 主人：「弹幕模式，出问题了，会消失」
    //
    //   真因就在下面这两行的**顺序**上（一个典型的池化 + 清 DOM 冲突）：
    //     danmakuEl.innerHTML = '';          ← 把 26 个弹幕节点从文档上摘掉
    //     pool 数组里那 26 个引用**还在**     ← 但它们已经不在页面上了
    //   下次再开弹幕时 buildPool() 第一行是 `if (pool.length) return` ——
    //   pool 非空 ⇒ 直接返回 ⇒ **一个节点都不会重新挂到 DOM 上**。
    //   于是"关一次再开"之后，spawn 一直在跑、池一直在轮，但屏幕上一条也看不见。
    //   主人描述成"会消失"完全准确：它确实还在跑，只是不在页面上。
    //
    //   全屏弹幕那边（danmaku.html）有 `pool.length = 0`，所以它没这个病 ——
    //   两边实现不一致，这就是漏掉的原因。
    //
    //   ✅ 修法：清 DOM 的同时**把池也作废**，让 buildPool() 下次重新建。
    danmakuEl.innerHTML = ''
    pool.length = 0
    poolIdx = 0
    laneFreeAt.fill(0)
    dmQueue.length = 0       // 队列也清：关掉的时候没人想看积压
    dmPhraseBag = []         // 洗牌袋重来（下次开从新的一轮开始）
  }
  // ② full 交给宿主的独立全屏窗（状态回灌时也要通知一遍，保证两端一致）
  try { if (hasHost) window.chrome.webview.postMessage('pet:danmaku:' + mode) } catch { }
  // ⭐ 把当前状态画在按钮上（主人得一眼看出现在是关/局域/满屏）
  try { updateDanmakuButton() } catch { }
  if (fromState) return   // 来自状态文件：不再回写 cmd（否则和 keeper 打架）
  // ③ 记住选择（keeper 会写进配置，重启后保留）
  cmdWrite({ danmakuMode: mode })
  bubble(mode === 'full' ? '全屏弹幕，整个屏幕都是鱼的字！' :
    mode === 'local' ? '局域弹幕开了～' : '弹幕关了', 3000, PRIO.hint)
}

/**
 * ⭐ 把弹幕的**当前状态画在按钮上**（2026-10-26）。
 *   原来那枚 📺 是三态循环，主人看不出现在是关/局域/满屏 ⇒ 点一下就循环没了
 *   ⇒ 主人报「弹幕开了为什么会消失」。
 *   ⇒ 现在按钮自己会说：
 *     📴 关      （再点 ⇒ 开在她身边）
 *     📺 她身边  （再点 ⇒ 关）
 *     🖥 满屏    （再点 ⇒ 关）
 */
function updateDanmakuButton() {
  try {
    const btn = document.querySelector('#toolbar .tb[data-act="danmaku"]')
    if (!btn) return
    const m = danmakuMode
    btn.textContent = m === 'full' ? '🖥' : m === 'local' ? '📺' : '📴'
    btn.title = m === 'full' ? '弹幕：全屏（再点关掉）'
      : m === 'local' ? '弹幕：局域（再点关掉）'
        : '弹幕：关（点开是局域）'
    btn.classList.toggle('on', m !== 'off')
  } catch { }
}

/** 换人格（二级菜单直选时调它） */
function setPersona(id) {
  if (!PERSONAS[id]) return
  state.persona = id
  cmdWrite({ petPersona: id })
  bubble(`换人格：${PERSONAS[id].name}`, 4000, PRIO.hint)
  // 换人格后，后端那份档案还是旧人格的 ⇒ 先清掉，等状态文件推新的来
  // （这中间会短暂回落到页面兜底台词，不会哑）
  window.__petPersonaDoc = null
  try { if (hasHost) window.chrome.webview.postMessage('pet:persona:' + id) } catch { }
}

/* ⭐ 彩蛋：念日记（主人 2026-10-25：「日记功能我要的是彩蛋形式」）
   ──────────────────────────────────────────────────────────────
   点右键 →「📔 她的日记」→ 她把今天**最戳人的几句**一句一句念出来，
   用逐字气泡，像真的在翻日记本。面板里不再放这个（保持干净）。
   ⚠️ 没有日记时说一句可爱的，不装作有。 */
async function openDiary() {
  try {
    const base = apiBase()
    if (!base) throw new Error('no-api')
    const r = await fetch(`${base}/pet/diary`)
    const j = await r.json()
    const items = Array.isArray(j.items) ? j.items : []
    const stars = items.filter((x) => x.star)
    if (!stars.length) {
      bubble(items.length ? '今天没什么特别戳人的话…鱼都是随口说的' : '日记本还是空的，鱼今天还没想什么呢', 7000, PRIO.say)
      perform('sulk')
      return
    }
    perform('happy')
    // 一句一句念（最多 3 句，念多了烦）
    const pick3 = stars.slice(0, 3)
    let i = 0
    const sayNext = () => {
      if (i >= pick3.length) {
        const rest = stars.length - pick3.length
        bubble(rest > 0 ? `……还有 ${rest} 句，鱼自己留着` : '……就这些啦', 5000, PRIO.say)
        return
      }
      const t = String(pick3[i].text || '').trim()
      i++
      // 日记是"念"出来的 —— 走统一入口，字幕/嘴型/语音/弹幕四路一致
      sayIt(`「${t}」`, { speed: 55 })
      setTimeout(sayNext, t.length * 65 + 2600)
    }
    sayNext()
  } catch (e) {
    bubble('日记本打不开…鱼找不到它了', 5000, PRIO.hint)
    console.warn('[diary]', e)
  }
}

function feed() {
  const nowSec = Date.now() / 1000
  if (nowSec - state.fedAt < 30 || state.fedCount >= 3) { bubble(pick(P('feed_full')), 4000); return }
  state.fedAt = nowSec; state.fedCount++
  bubble(pick(P('feed')), 5000, PRIO.say); sfx('gulp')
  bodyEl.classList.remove('qbang'); void bodyEl.offsetWidth
  // 咀嚼：嘴开合三下（引擎参数）
  if (cur) {
    let n = 0
    const chomp = setInterval(() => {
      n++; T.mouthOpen = (n % 2) ? 0.7 : 0.05
      if (n >= 6) { clearInterval(chomp); T.mouthOpen = 0 }
    }, 160)
  }
  bodyEl.classList.add('qbang')
}

/* ⭐ 聊天（真对话）：主人 2026-10-24
   「我跟她说话你是怎么设计的，收到消息乱回？」
   原因是原来只有 4 条正则 + `pick(P('chat_fallback'))` 随机兜底。
   现在把话发给宿主的 /api/deskpet/pet/chat：
     · 第一层本地意图（时间/日期/卖萌/跳舞/挥手/困/喂饭）→ 立刻回，0 token
     · 第二层真模型（llm.stream）→ 人话回，且可能带一个动作
   ⚠️ 拿不到接口（浏览器预览/宿主没起）时，才退回老的本地小脑。 */
let chatBusy = false
/* ⚠️ chatQueue / CHAT_QUEUE_MAX 在下面 chatSend 那里声明 ——
 *    原来这里有一份 `let chatQueue = []`（注释写"她思考时先攒着"），
 *    但**从来没被 push 过**：那套"排队"只存在于注释里，代码是直接丢。
 *    现在真做了排队，声明跟着实现走，这里不再重复。 */

// 🔴 2026-10-25 修复：apiBase() 原来只认 stateRead() 推来的 api 字段。
//    一旦状态没推到（宿主/页面时序、宿主重启、状态文件缺失），它就返回 ''，
//    于是 fetch('/pet/diary') 打到**页面自己的 origin** 上 → 404 →
//    主人看到的就是「日记点击打不开」「对话没连上」。一次空值炸两个功能。
//
// 🔴🔴 而且就算 api 拿到了也还是打不通：页面在 127.0.0.1:8611（插件静态服务），
//    接口在 127.0.0.1:50898（DSH 宿主）—— **两个 origin，浏览器按同源策略直接掐掉**，
//    页面里只看到 "Failed to fetch"（实测 XHR/fetch 全挂，响应头里一条 CORS 都没有）。
//    ✅ 正解：走宿主提供的**同源反向代理** `/api/dsh/*`（PetHost 的 TcpListener 里转发给 DSH）。
//    这样页面和接口同一个 origin，跨域从根上消失，也不要求 DSH 发 CORS 头。
/* ⭐⭐ 2026-10-25 深夜 搬家（主人：「宠物，单独要做一个模块」）：
   接口前缀从 /api/douyin-duty 改成 /api/deskpet —— 宠物现在有自己的插件了。
   ⚠️ 同源代理那一层不用动：PetHost 的 `/api/dsh/*` 是**按状态文件里的 api 字段**
      算出目标的（ApiBase() → apiRoot + targetPath），
      只要状态文件写的是 `/api/deskpet`，`/api/dsh/deskpet/xxx` 就自动打到新插件上。
   这就是当初把代理做成"读状态文件"而不是"写死抖音路径"的好处 —— 搬家零改动。 */
const DEFAULT_API_BASE = 'http://127.0.0.1:50898/api/deskpet'
// 同源代理前缀：页面自己这个 origin 下的 /api/dsh/deskpet → DSH 的 /api/deskpet
const SAME_ORIGIN_PROXY = '/api/dsh/deskpet'
let lastApiBase = ''

function apiBase() {
  const j = stateRead && stateRead()
  const fromState = (j && j.api) || ''
  // ① 宿主在（WebView2）⇒ 一律走同源代理：不受跨域影响，也不用猜端口
  if (isWebView2) {
    if (fromState) lastApiBase = fromState
    return SAME_ORIGIN_PROXY
  }
  // ② 浏览器预览（没有代理）⇒ 只能直连，有跨域风险但至少能跑
  if (fromState) { lastApiBase = fromState; return fromState }
  if (lastApiBase) return lastApiBase
  return DEFAULT_API_BASE
}

/**
 * ⭐ 2026-11-08：PetHost 已并发化（每连接独立线程），不再需要绕开同源代理，
 * 语音和别的请求一样统一走 apiBase()（WebView2 下就是同源代理）。
 */
function ttsApiBase() {
  return apiBase()
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐ 对话改成**排队**，不再"忙就丢"（2026-10-26 主人：「我打字只回第一句吗？」）
   ──────────────────────────────────────────────────────────────────────
   ## 旧行为（真 bug，不是感觉）
     chatSend() 第一行：`if (chatBusy) return`
     而 sendChat() 在它之前已经 `chatInput.value = ''` 清空了输入框。
     ⇒ 撞上"上一句还没回完"时：**你的字已经没了、后端也没收到、屏幕上没有任何提示**。
     表现就是"只回第一句"。

   ## 新行为
     · 空闲 ⇒ 立刻发
     · 忙 ⇒ **排进队列**，等她说完这一句自动发下一条（不丢、不合并、按顺序）
     · 队列有长度上限（防止一直打把她埋了），超了**明说**"鱼跟不上了"
     · 排队时输入框旁边立刻有反馈（气泡小字），主人知道"收到了，在排队"

   ⚠️ 为什么不是"忙就提示一下但不排队"：主人打第二句是因为想接着说，
      提示完让他重打一遍更烦。排队才符合"跟人说话"的直觉。
   ══════════════════════════════════════════════════════════════════════ */
/* 🔴 2026-10-26：原来上限 6 句。实测主人连打 6 句 ⇒ 队里堆到 5，
 *   而**后端一轮要 1.5~5 秒**（并发时上游排队更久）⇒ 光排队就 20 秒+
 *   ⇒ 主人看着像"她不动了"。
 *   ⇒ 上限提到 **12**，并且排队时**每句都报进度**（让他知道还剩几句）。 */
/* 🔴 2026-10-26：输入框旁的**常驻排队指示**。
 *   原来只在气泡里闪一下"收到，排在第 N 句"—— 一闪就没，
 *   主人连打几句之后不知道还剩几句 ⇒ 看着像"她不动了"。
 *   ⇒ 这里显示「🐟 还有 N 句排队」，队列清空就撤掉。 */
function updateChatQueueBadge() {
  try {
    const badge = $('chat-queue-badge')
    if (!badge) return
    const n = chatQueue.length
    if (n > 0) {
      badge.textContent = '🐟 还有 ' + n + ' 句排队'
      badge.style.display = ''
    } else {
      badge.style.display = 'none'
    }
  } catch { }
}

const CHAT_QUEUE_MAX = 12
let chatQueue = []

/* ⭐⭐ 2026-10-27 主人：「小鱼思考中也加回来」
   ──────────────────────────────────────────────────────
   两个入口都要显示"她在想"：
     · 普通对话（/pet/chat）
     · 直播间模式（/pet/live/inject）—— 这条以前**完全没有**
   而且两条路的**等待时长差别很大**：
     普通对话几十毫秒就回；直播要等轮询 + 三段播报（1.5~4.5 秒）。
   所以做成带超时的两个小函数，谁需要谁调。
   ⚠️ 撤的时候用 stopThinking，但**如果她已经开始说话了**（bubbleTyping 或
      气泡已经被 sayIt 接管），就不要去动气泡 —— 那是她的话，不能被撤掉。 */
let thinkingTimer = null
let thinkingAt = 0

/**
 * 显示"她在想"。
 * @param {number} [ms] 最多显示多久（默认 20 秒），到点自动撤
 */
function startThinking(ms) {
  try {
    /* ⭐ 2026-10-28 12:00 主人：「小鱼回复没说完，输入第二条，气泡立刻变成鱼在想」——
       她还在逐字 / 还在放语音 / 气泡还是她的话时，不许拿“鱼在想”顶掉她。 */
    if (bubbleTyping || voiceBusy || voiceQueue.length || bubblePrio >= PRIO.say) return
    if (bubbleEl) bubbleEl.classList.add('is-thinking')
    thinkingAt = Date.now()
    if (thinkingTimer) clearTimeout(thinkingTimer)
    const limit = Math.max(1000, Number(ms) || 20_000)
    thinkingTimer = setTimeout(() => { try { stopThinking() } catch { } }, limit)
    /* 气泡文案：只在**她没有在说话**的时候写。
       ⚠️ 不然会把"她刚说了一半的话"顶掉（bubbleRaw 会清掉逐字状态）。 */
    bubbleRaw('嗯…鱼在想', 0, PRIO.say)
  } catch { }
}

/** 撤掉"她在想"。她已经在说话了就不动气泡（只摘样式）。 */
function stopThinking() {
  try {
    if (thinkingTimer) { clearTimeout(thinkingTimer); thinkingTimer = null }
    if (bubbleEl) bubbleEl.classList.remove('is-thinking')
    /* 她已经在说 / 气泡被更高优先级的接管 ⇒ 只摘样式，不碰内容 */
    if (bubbleTyping) return
    if (bubblePrio >= PRIO.say) return
    if (bubbleEl && bubbleEl.textContent === '嗯…鱼在想') bubbleRaw('', 0, -1)
  } catch { }
  void thinkingAt
}

/* 她说的话排队（正在逐字时，新的一句等它说完 —— 不打断）。
 * 🔴 和 chatQueue 是两层：
 *      chatQueue  = "主人打的字"（还没发到后端）
 *      speakQueue = "后端回来的话"（等上一句念完再念）
 *    分开是因为它们的节奏完全不同，混在一起会互相卡。 */
const speakQueue = []

async function chatSend(text) {
  const t = String(text || '').trim()
  if (!t) return null
  /* ⭐ 2026-11-21 通话里（打字或语音）说「挂了吧」= 挂断，不当作聊天内容。
     ⚠️ 必须在最前面：以前这句话会走模型，她只能委屈地说「我做不到」。 */
  if (voiceCallActive && !voiceCallMode && voiceHangupIntent(t)) {
    try { bubble('好，挂啦～(๑•̀ㅂ•́)و✧', 2400, PRIO.say) } catch { }
    voiceCallHangup()
    return null
  }
  try { window.__petLog && window.__petLog(`chatSend enter "${t.slice(0, 20)}" busy=${chatBusy} queued=${chatQueue.length} sub=${subtitleMode}`) } catch { }

  /* ⭐⭐⭐ 2026-10-27 主人：「小鱼思考中也加回来」

     ## 为什么原来没有
       这段（气泡显示「嗯…鱼在想」+ is-thinking 样式）只在 `chatSend` 里，
       也就是**普通对话**那条路。
       而直播间模式下文本框走的是 `/pet/live/inject` ⇒ 直接 return 了
       ⇒ **根本不经过这里** ⇒ 主人打字后看不到"她在想"，像没反应。

     ## 现在
       注入之后**也要显示思考中**，而且等她的回应真的出现才撤掉。
       ⚠️ 但"等回应"不能靠这里的 await —— 注入只是把评论丢进去，
          她的回应由直播轮询那条路异步带来。
       ⇒ 用一个**带超时**的思考中状态：显示，最多 20 秒后自动撤
          （她的回应一来，sayIt 会把气泡接管，is-thinking 也就没意义了）。
       ⚠️ 20 秒是"三段播报（约 1.5~4.5 秒）+ 她说一句"的宽松上限，
          超了说明出问题了，别让气泡永远停在"鱼在想"。 */

  /* ══ ⭐⭐ 2026-10-27 深夜 主人定案：「我现在是直播间模式，
     我的文本框输入等同于观众的评论或礼物进来」══

     ## 历史（别再改回去）
       · 最初：直播间模式下文本框一律 = 观众评论（这才是主人要的）。
       · 中间：我把「讲个故事」那次抱怨理解成"要保留聊天"，
         加了「评论：」前缀门槛 ⇒ 主人直接打的字全走了聊天那条路，
         **观众气泡 / 悬停条 / 满屏飘 / 三段播报全没了**
         （主人找了一两个小时的 bug 就是它）。
       · 现在：回到主人说的 —— 直播间模式下文本框**就是直播间的输入口**：
           · 「礼物：xxx」 ⇒ 注入成礼物（宿主接口本来就支持）
           · 其它一切（含老前缀「评论：/观众：/弹幕：」，剥掉）⇒ 注入成观众评论
         要跟她聊天 ⇒ 右键「字幕」切回「普通模式」。 */
  if (subtitleMode === 'live') {
    const gift = /^\s*礼物\s*[:：]\s*([\s\S]+)$/.exec(t)
    const lc = /^\s*(评论|观众|弹幕)\s*[:：]\s*([\s\S]+)$/.exec(t)
    const isGift = Boolean(gift)
    const viewerText = String((isGift ? gift[1] : lc ? lc[2] : t) || '').trim()
    if (!viewerText) { startThinking(3000); stopThinking(); return null }
    try {
      const base = apiBase()
      if (base) {
        startThinking(20000)
        const r = await fetch(`${base}/pet/live/inject`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(isGift
            ? { nick: '你', giftName: viewerText, kind: 'gift' }
            : { nick: '你', content: viewerText, kind: 'chat' }),
        })
        const j = await r.json().catch(() => ({}))
        try { window.__petLog && window.__petLog(`live inject: ${JSON.stringify(j).slice(0, 120)}`) } catch { }
        if (j && j.ok) return null
        stopThinking()
      }
    } catch (e) {
      stopThinking()
      try { window.__petLog && window.__petLog('live inject 失败：' + (e && e.message)) } catch { }
    }
    /* 注入失败 ⇒ 落到下面走普通聊天（别让她哑着）。⚠️ 这里**不许** return。 */
  }

  /* 忙 ⇒ 排队（并让主人知道），不丢 */
  if (chatBusy) {
    if (chatQueue.length >= CHAT_QUEUE_MAX) {
      bubble('鱼还在说上一句…这句先排队（排太多了，等鱼缓一缓）', 3000, PRIO.hint)
      return null
    }
    chatQueue.push(t)
    /* 🔴 排队提示原来用 PRIO.hint(0)，而此刻 bubblePrio 是 say(3) ⇒
     *    被优先级挡住，**主人根本看不到"收到了"** —— 于是"第二句没反应"。
     *    改成不判优先级、直接写（用 bubbleRaw），这是"回执"必须让他看见。 */
    bubbleRaw(`收到，排在鱼的第 ${chatQueue.length} 句 (｡･ω･｡)`, 2600, PRIO.say)
    try { window.__petLog && window.__petLog(`queued "${t.slice(0, 20)}" -> 队里 ${chatQueue.length} 句`) } catch { }
    /* 🔴 2026-10-26：给输入框旁边一个**常驻的排队指示**。
     *   原来只在气泡里闪一下"收到，排在第 N 句"—— 一闪就没了，
     *   主人连打几句之后**完全不知道她还剩几句没答** ⇒ 看着像"她不动了"。
     *   ⇒ 在输入框旁显示「🐟 还有 N 句排队」，直到队列清空。 */
    updateChatQueueBadge()
    return null
  }

  chatBusy = true
  /* 先让她"想想"：气泡显示思考中，不是卡住。
   * ⭐ 2026-10-27：改成走 startThinking()/stopThinking() ——
   *   直播间那条路也要显示同样的东西，两处逻辑必须**同一份**
   *   （散着写必然一边改了另一边忘）。 */
  startThinking(20_000)
  try {
    const base = apiBase()
    if (!base) throw new Error('no-api')
    const r = await fetch(`${base}/pet/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    const j = await r.json()
    stopThinking()
    if (!j.ok) throw new Error(j.error || 'bad')
    const reply = String(j.say || '').trim() || '嗯！'
    /* 🔴🔴 2026-10-26 修「回复有问题」——
     *   后端现在会在 brain 字段里如实说是怎么回事：
     *     local        她听懂了（本地意图：时间/日期/跳舞/喂饭…）
     *     model        真模型答的
     *     model-empty  模型吐了空串（她没接上）
     *     model-fail   模型报错
     *     no-model     没接上模型服务，这句是**人格台词兜底**
     *     fallback     真的没听懂（走兜底）
     *   旧实现**完全不看**这个字段 ⇒ 兜底台词被当成正常回答逐字念出来，
     *   主人分不清"她会答"和"她没听懂"。现在如实标出来。 */
    const brain = String(j.brain || '')
    const callAck = brain === 'call'
    const notUnderstood = brain === 'fallback' || brain === 'model-fail'
      || brain === 'model-empty' || brain === 'no-model'
    // 走统一入口：字幕 / 嘴型 / 语音 / 弹幕 一起动，一个都不漏
    // chatReact = 主人刚说的话 ⇒ 弹幕模式下会有几条短评来围观/吐槽
    /* ⭐ 2026-10-27：`chatDm` = 宿主用**同一次模型调用**顺带产出的短评
       （主人选的甲+方案）。有它就飘它（跟这轮对话相关），
       没有才退回池子（兜底）。 */
    /* 2026-11-10：不再写死 speed:45 —— 否则情绪/人格语速对"她对主人说的话"完全无效。 */
    /* ⭐⭐ 2026-11-21 先登记"这是她刚回的这句"**再**开口。
     *   原来登记放在 sayIt 之后 —— 宿主 say() 写进状态文件的 activity 会
     *   抢先半拍到达，renderActivity 把它当成普通碎碎念又念一遍（trace 12:01:30
     *   vs 12:01:32 同一句 99 字念两次，第二遍排 20 秒后才出来）。
     *   先登记 ⇒ activity 通道 15 秒去重一定命中。 */
    lastReplyText = reply
    lastReplySpokenAt = Date.now()
    /* 拨号/通话指令的“好呀，我去找豆包…”回执是给主人听的，不是对豆包说的。
       通话模式里普通聊天只冒泡，但这类回执必须走本地扬声器；否则主人只看见字。 */
    if (callAck) callAckUntil = Date.now() + 10_000
    if (typeof voiceCallMode !== 'undefined' && voiceCallMode) {
      if (callAck) {
        try { sayIt(reply, { private: true }) } catch { }
      } else {
        /* 🔴 通话中普通聊天回复只冒气泡，不出声、不打断。 */
        try { window.__petLog && window.__petLog('chat reply（通话中只冒泡）: ' + reply.slice(0, 24)) } catch { }
        bubble(reply, Math.max(2600, Math.min(6000, reply.length * 160)), PRIO.say)
      }
    } else {
      sayIt(reply, { chatReact: text, chatDm: j.chats, speechParts: j.speechParts, interrupt: true, private: callAck })
    }
    /* ⭐ 2026-11-14：标记“这轮回复已经在页面直说了”。
       后端 /pet/chat 也会把这句写进状态文件的 activity（部分路径还有 reply），
       下一拍轮询如果不知道已经说过，就会把整句再冒一遍气泡（真机 87/88 字那次）。 */
    if (j.anim) { try { perform(j.anim) } catch { } }
    /* ⭐ 喂饭：后端只回了"她说了什么"，动作得页面自己做（它有咀嚼动画和音效） */
    if (j.feed) { try { feed() } catch { } }
    // 脸部情绪：真生气/真开心时跟一下
    if (/哼|不理|讨厌|滚/.test(reply)) perform('sulk')
    else if (/好呀|开心|喜欢|嘿嘿|耶/.test(reply)) perform('happy')
    else if (notUnderstood) perform('sulk')    // 没听懂时别一脸开心，委屈一下
    /* ⭐ 没听懂 ⇒ 说完之后在角落补一行小字，让她"承认没接上"。
     *   ⚠️ 用 hint（最低优先级）+ 延后，不会打断她正在说的那句。 */
    if (notUnderstood) {
      const why = brain === 'no-model' ? '（鱼还没接上脑子，只会答那几类）'
        : brain === 'model-empty' ? '（鱼刚才脑子空了）'
          : brain === 'model-fail' ? '（鱼想岔了，没接上）'
            : '（这句鱼没听懂…）'
      setTimeout(() => bubble(why, 4000, PRIO.hint), 400)
    }
    console.log('[chat]', brain, j.intent || '', '→', reply)
    return j
  } catch (e) {
    /* ⭐ 2026-10-27：出错也要撤"思考中"（原来这里是直接摘样式，
       现在走同一份 stopThinking，免得两处行为不一致）。 */
    stopThinking()
    // 接口不通 = 浏览器预览 / 宿主没起来 ⇒ 退回本地小脑（明确降级，不假装）
    const reply = chatBrain(text)
    /* 🔴 2026-11-14 主人实测「通话中打字没反应」：这个失败分支原来直接
       sayIt(interrupt) —— 通话里被 sayIt 的"不打断对话句"闸挡住后
       **什么都不显示**（sayIt 挡在冒字前，气泡都没了）。⇒ 通话中同样只冒泡。 */
    if (typeof voiceCallMode !== 'undefined' && voiceCallMode) {
      try { window.__petLog && window.__petLog('chat FAIL→本地小脑（通话中只冒泡）: ' + String(e?.message || e).slice(0, 40)) } catch { }
      bubble(reply, Math.max(2600, Math.min(6000, reply.length * 160)), PRIO.say)
    } else {
      sayIt(reply, { chatReact: text, interrupt: true })
    }
    lastReplyText = reply
    lastReplySpokenAt = Date.now()
    console.warn('[chat] 走本地小脑：', e?.message || e)
    return { ok: false, brain: 'local', say: reply }
  } finally {
    chatBusy = false
    /* ⭐ 这一句处理完了 ⇒ 把排队的下一句接着发（不丢、按顺序）。
     *  ⚠️ 用 setTimeout(0) 而不是直接递归调用：让她这一句的气泡先出来一帧，
     *     否则第二句的"嗯…鱼在想"会立刻盖掉第一句的回话（看起来像没回）。 */
    if (chatQueue.length) {
      const next = chatQueue.shift()
      updateChatQueueBadge()
      setTimeout(() => { chatSend(next).catch(() => { }) }, 600)
    } else {
      updateChatQueueBadge()
    }
  }
}

/* ⭐ 2026-11-08：原来这里是一段「轮询 /pet/reply 取我的真实回复」的实现。
 *   index.js 已明确该接口恒回空（宠物没有会话概念）⇒ 整段删除。
 *   真实回复由 /pet/chat 的 say 字段直接带回（见 chatSend）。 */
let chatViaDanmaku = false    // 弹幕聊天模式开关（第 6 条）
/* ⭐ 弹幕聊天回应池（2026-10-26）：每个人格一组自己的短评。
 *   来源：personas/*.json 的 chat_danmaku 字段（后端是权威）。
 *   页面离线兜底一份（接口不通时也要能吐槽）。 */
const CHAT_DM_FALLBACK = {
  infp: ['主人这句话好温柔…', '鱼记下来啦～', '我也想说，但是嘴笨', '被治愈到了…', '嗯嗯，我都听着呢', '主人今天累不累呀', '这样呀…我在的', '偷偷截图存心里了'],
  entp: ['就这？', '本鱼有更省事的办法', '说重点啊主人', '这理由本鱼给零分', '行吧，算你有理', '本鱼早想到了', '这话术，6', '主人你是不是又摸鱼了'],
  esfp: ['哇！好棒！', '看我看我！', '啦啦啦～', '冲冲冲！！', '主人最厉害啦！', '耶——！', '要一起玩吗！', '哈哈哈太可爱了'],
  istj: ['已记录。', '建议：下一条更具体些', '这句话有用。', '状态：良好', '收到，继续。', '已归档。', '建议补充时间。', '确认执行。'],
  /* 未知/自定义：说中性短评，不冒充任何内置人格。 */
  neutral: ['嗯嗯，我在听', '这样呀', '我记住啦', '然后呢？', '有点意思', '你继续说', '我在呢', '好呀'],
}
let chatDmBag = []           // 洗牌袋（这一轮还没用过的短评）
let chatDmBagPersona = ''    // 这袋是哪个人的（换人格就重开一袋）

/** 取当前人格的弹幕聊天短评池（后端优先，页面兜底） */
function chatDmPool() {
  const doc = personaDoc()
  const fromServer = doc?.chat_danmaku
  if (Array.isArray(fromServer) && fromServer.length) return fromServer
  return CHAT_DM_FALLBACK[state.persona]
    || (isCustomPersonaId(state.persona) ? CHAT_DM_FALLBACK.neutral : CHAT_DM_FALLBACK.infp)
}
/** 从池子里抽一条（洗牌袋 ⇒ 一轮不重复 ⇒ 循环播放） */
function nextChatDm() {
  const pool = chatDmPool()
  if (!pool.length) return ''
  if (chatDmBagPersona !== state.persona) { chatDmBagPersona = state.persona; chatDmBag = [] }
  /* 🔴 2026-10-27：**直播间模式下不许飘"主人"**。
     短评池里确实有「主人今天累不累呀」这种（实测 infp 8 条里有 1 条）——
     那是她对**主人**说的，直播间观众看到会很怪。
     ⇒ 在这个函数里过滤，而不是在池子里删：两种情况都要用同一个池
       （普通模式还需要那些"主人"的句子）。
     ⚠️ 洗牌袋抽到不合格的就**重新抽**，最多 6 次；
        全都不合格（理论上不会）就返回空，让调用方少飘一条。 */
  const bad = (t) => subtitleMode === 'live' && /主人/.test(t)
  for (let tries = 0; tries < 6; tries++) {
    if (!chatDmBag.length) {
      chatDmBag = pool.slice()
      for (let i = chatDmBag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        const t = chatDmBag[i]; chatDmBag[i] = chatDmBag[j]; chatDmBag[j] = t
      }
    }
    const s = chatDmBag.pop() || ''
    if (!s) return ''
    if (!bad(s)) return s
    // 抽到带"主人"的 ⇒ 丢掉这条，再抽
  }
  return ''
}

/**
 * ⭐ 弹幕聊天回应：她回话的同时，屏幕上飘几条**短评**在围观/吐槽。
 * @param {string} reply 她要说的话（用来判"回了几句"）
 * @param {string} userText 主人刚说的话（备用）
 */
function chatDanmakuReact(reply, userText, chats) {
  if (danmakuMode === 'full') return 0   // 全屏模式由全屏层负责，本窗口不许补一条
  if (danmakuMode === 'off') return 0    // 总开关关着：聊天短评也不许把局域层点亮
  if (!danmakuChatEnabled()) return 0
  const color = pick(DM_COLORS)
  /* ⭐⭐ 2026-10-27 主人：「我的意思就是甲+，另外碎碎念也要相关」
     ## 变了什么
       原来：从这个人的 `chat_danmaku` 池子里**抽 2~4 条固定话术**
         ⇒ 主人抱怨「弹出来的弹幕跟我说的不太相关」
           （池子里是通用句，跟这轮对话毫无关系）。
       现在：宿主用**同一次模型调用**顺带产出几条短评（`[[dm]]` 协议），
         随 /pet/chat 的响应带回来（`j.chats`）⇒ **内容天然跟这轮对话相关**。
     ⚠️ chats 为空（模型没按格式给 / 本地意图 / 老宿主）⇒ 退回池子里抽。
        这是**兜底，不是主路** —— 别把它改回主路。
     ⚠️ 只在"跟主人聊天"这条路上用；直播间模式飘的是观众评论和的话，
        那套不是这个池子的事。 */
  const given = Array.isArray(chats) ? chats.map((x) => String(x || '').trim()).filter(Boolean) : []
  const use = []
  if (given.length) {
    for (const t of given.slice(0, 4)) use.push(t)
  } else if (subtitleMode !== 'live') {
    /* ⭐ 2026-10-28 12:00：直播间模式**不再拿预设池兜底** ——
       模型没给 [[dm]] 短评就这条不飘，绝不用“原来是这样呀”这种通用话术凑数。 */
    const n = 2 + Math.floor(Math.random() * 3)   // 2~4 条（兜底时才抽）
    for (let i = 0; i < n; i++) {
      const t = nextChatDm()
      if (!t) break
      use.push(t)
    }
  }
  let sent = 0
  for (let i = 0; i < use.length; i++) {
    const t = use[i]
    /* ⭐ 2026-10-28 12:00：短评是“弹幕联动”，要排在观众评论队列前面；
       否则消息一多，短评被几十条观众评论堵住，主人会以为“最后一条没联动”。 */
    /* ⭐ 2026-11-05：短评也别全是一条流水线 —— 第一条 pop，其余轮换形式。 */
    dmQueue.push({ text: t, color, strong: false, priority: 1, form: pickDanmakuForm({ text: t, priority: 1 }) })
    sent++
  }
  // 有弹幕可飘 ⇒ 确保弹幕层亮着、泵在跑
  /* 🔴 2026-10-27：跟 speakViaDanmaku 同一个病 —— 泵只在"层关着"时才启动，
     正常开着时**泵根本没跑** ⇒ 短评推队列后永远发不出去。
     ⇒ 无条件确保泵在跑（幂等）。 */
  if (sent && danmakuEl.style.display === 'none') {
    danmakuEl.style.display = 'block'
    buildPool()
  }
  if (sent) startDanmakuPump()
  pumpDanmaku()
  try {
    window.__petLog && window.__petLog(
      `chat danmaku react: ${sent} 条（${given.length ? '模型生成 ' + given.length + ' 条' : (subtitleMode === 'live' ? '模型没给短评，不拿预设池凑' : '预设池兜底')}）`
    )
  } catch { }
  return sent
}

/**
 * 弹幕聊天到底开不开？
 * ⭐ 内置进弹幕模式：**只要弹幕开着（local/full）就自动开**。
 *    旧的独立开关 chatViaDanmaku 只是"额外要求弹幕层亮着"。
 */
function danmakuChatEnabled() {
  /* 🔴 2026-11-12：off 的优先级高于旧配置 chatViaDanmaku。
     以前旧配置为 true 时会绕过 off，主人看到“弹幕关了还有局域弹幕”。 */
  return danmakuMode === 'local' || danmakuMode === 'full'
}

/** 把一段长文本切成适合弹幕的片（中文按标点断，不硬切词） */
function splitForDanmaku(text, max = 22) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (!t) return []
  const parts = []
  let buf = ''
  for (const ch of t) {
    buf += ch
    const isBreak = /[。！？!?，,、；;\n]/.test(ch)
    if (buf.length >= max || (isBreak && buf.length >= 8)) { parts.push(buf.trim()); buf = '' }
  }
  if (buf.trim()) parts.push(buf.trim())
  return parts.filter(Boolean).slice(0, 12)   // 最多 12 片，再多也没人看
}

/** 弹幕回话：全部塞进统一队列，由泵按轨道空闲节奏发 —— **一片都不丢**。
 *
 *  🔴🔴 2026-10-25 深夜 主人第 2 条：「弹幕要播放循环播放，不能几句就没了」
 *  旧实现在这里每 520ms 直接调 spawnDanmakuText，而那个函数遇到"轨道全忙"就
 *  `return` —— 排到第 8 片以后全被丢掉，而且永不重来。
 *  现在只负责 **入队**，发不发、什么时候发，交给 pumpDanmaku 决定。
 */
function speakViaDanmaku(text) {
  /* 🔴 2026-11-12：off 是硬闸。
     以前全屏分支只判 full，off 会走到下面的局域分支；局域分支又有
     “她说的话必须看得见”的临时亮屏兜底 ⇒ 弹幕关了还会弹出局域弹幕。 */
  if (danmakuMode === 'off') return
  /* 全屏模式：本窗口的局域弹幕层保持关闭，但这句话不能丢 ——
     按全屏能读的长度切成短句，交给宿主转发给全屏页的 __dmSay。 */
  if (danmakuMode === 'full') {
    try {
      if (hasHost) {
        const fullParts = splitForDanmaku(text, 30)
        for (const p of fullParts) window.chrome.webview.postMessage('pet:saydm:' + p)
      }
    } catch { /* 宿主不在就保持安静，局域模式不受影响 */ }
    return
  }
  /* 局域框按自己的宽度切句，避免一条长句横穿整窗、永远看不全。 */
  const dmMaxChars = Math.max(8, Math.floor((danmakuBox().width - 16) / 20))
  const parts = splitForDanmaku(text, dmMaxChars)
  if (!parts.length) return
  // 她说的话必须看得见：局域弹幕没开就先亮起来（不改主人的弹幕设置，
  // 说完之后如果本来是关着的，再收回去）
  const wasOff = danmakuEl.style.display === 'none'
  if (wasOff) {
    danmakuEl.style.display = 'block'
    buildPool()
    startDanmakuPump()
  }
  /* 🔴🔴🔴 2026-10-27 主人反复报「弹幕还是没有联动」
     ## 真因（这才是最终答案）
       `startDanmakuPump()` 只在 **wasOff 那一条分支**里调 ——
       也就是说：只有"弹幕本来是关着的"才会启动泵。
       而局域弹幕正常开着时 `display === 'block'` ⇒ **wasOff = false**
       ⇒ **泵从来没被启动过**（或者早已被别处 stop 掉）
       ⇒ 下面 `pumpDanmaku()` 只跑**一次**，7 条轨道占满后彻底不转
       ⇒ 她说的话推进队列后**永远发不出去**。
     ⇒ 现在：**无条件确保泵在跑**（startDanmakuPump 自己是幂等的，
        已经有 timer 就直接 return）。
     ⚠️ 这一行是"联动弹幕根本出不来"的唯一原因，别再删。 */
  if (danmakuEl.style.display !== 'none') {
    buildPool()
    startDanmakuPump()
  }
  const color = pick(DM_COLORS)
  for (let i = 0; i < parts.length; i++) {
    /* 2026-11-18：每一片都服从「弹幕出现方式」。
     * 以前第一片写死 top、后续 strong 分支又不含 scroll ⇒ 点她永远没有混合效果。
     * 现在 mix 下由 pickDanmakuForm 按内容挑四种；选飘过/突然/停一下也真正生效。 */
    dmQueue.push({
      text: parts[i], color, strong: true,
      form: pickDanmakuForm({ text: parts[i], strong: true }),
    })
  }
  if (wasOff) {
    // 队列清空后再收回去（用"泵空闲"作判据，而不是拍脑袋等 1.2 秒）
    const idleCheck = setInterval(() => {
      if (dmQueue.length) return
      clearInterval(idleCheck)
      stopDanmakuPump()
      danmakuEl.innerHTML = ''
      pool.length = 0
      poolIdx = 0
      laneFreeAt.fill(0)
      danmakuEl.style.display = 'none'
    }, 300)
  }
  pumpDanmaku()   // 立刻试着发第一条，不等下一拍（手感：她"马上"开口）
}

/**
 * ⭐ 换模式后**重置弹幕的词库状态**（2026-10-26 主人：「点击选项就能完全不见了」）
 *
 * ## 真因
 *   弹幕的句子不是每次现取的，而是从**洗牌袋** `dmPhraseBag` 里 pop 出来的。
 *   袋子里装的是**切模式之前**那一套 ⇒ 切了模式之后：
 *     · 继续飘旧袋子里的「主人加油呀～」（主人看到的"还是主人的字眼"）
 *     · 等旧袋子飘完（几十条）才换新的 ⇒ 中间像"没了"（主人说的"点了完全不见了"）
 *
 * ## 修法
 *   换池子的同时把袋子**倒空**，并重新铺一把新句子 ⇒ 立刻能看到新那套。
 *   ⚠️ 只清袋子不够：轨道上还在飞旧句子（那几条会飘完，正常）。
 *
 * @param {number} [seed] 铺几条（默认 6，跟"开弹幕时铺一把"一致）
 */
function resetDanmakuPhrases(seed = 6) {
  try {
    // ① 袋子倒空 ⇒ 下一条就是**新池子**里的
    dmPhraseBag = []
    // ② 队列里排队的旧句子也清掉（那些是"刚切之前排的"，是旧模式的）
    dmQueue.length = 0
    // ③ 不再铺预设台词。
    /* 🔴 2026-11-10 主人：「我不喜欢预设」——resetDanmakuPhrases 以前在换人格/切模式时
       会从 personas 的 danmaku/lines 里铺 6 条罐头话。现在只负责"清"，不负责"补"。
       弹幕只飘她真的说的话（sayIt → speakViaDanmaku）和真实联动。 */
    void seed
    try {
      window.__petLog && window.__petLog(
        `弹幕池已清（无预设）：${subtitleMode} / ${state.persona}`)
    } catch { }
  } catch (e) {
    try { window.__petLog && window.__petLog('resetDanmakuPhrases 出错：' + (e && e.message)) } catch { }
  }
}

/**
 * ⭐⭐ 字幕模式（2026-10-26 主人加的）
 * ──────────────────────────────────────────────────────────────────────
 * 主人原话：「现在是默认模式，直播间模式，这两个要有按钮，
 *   右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」
 *
 * ## 这是**两个维度**，别跟弹幕三态混起来
 *   · danmakuMode   = 弹幕**飘在哪**（关 / 她身边 / 满屏）
 *   · subtitleMode  = **她的嘴说什么**（自己的话 / 直播间的观众的话）
 *   ⇒ 直播间模式下弹幕照样能选飘哪儿；普通模式下弹幕只飘她自己的话。
 *
 * ## 两种模式分别是什么
 *   normal = 普通模式（默认）
 *     · 她的气泡/字幕 = 她自己的话（跟主人聊天、碎碎念）
 *     · 直播弹幕**也照收**，但只在弹幕层飘（不占她的嘴）
 *   live = 直播间模式
 *     · 她的嘴 = 念直播间的评论和礼物（对着形形色色的观众）
 *     · 弹幕层飘观众的弹幕（用户名 + 他的话）
 */

/**
 * ⭐⭐ 直播弹幕/礼物（2026-10-26 主人加的 · 后来又重做了内容）
   ──────────────────────────────────────────────────────────────────────
   主人原话：
     「你现在出个直播间模式，要求重新设计弹幕，获取到的弹幕面对的对象是
       社会上形形色色的人，哥哥姐姐叔叔阿姨」
     「语音完整的念完上一条，再获取最新的一条，不管是念出来，
       送礼物可以感谢说小鱼给你讲个故事吧，注意故事别重样，
       然后普通评论跟送的礼物可以变成弹幕，弹幕也要礼物要感谢，
       用户名加弹幕，过滤敏感字，评论里对小鱼的关心可以也说谢谢」

   ## 内容引擎在**宿主**那边（lib/live-say.mjs）
     ① 页面是普通脚本（`<script src="pet.js">`）⇒ 拿不到 lib/*.mjs
     ② 合成要**跨请求的状态**（故事不重样、同一人降频、念完再取下一条）
        —— 放页面里会随窗口重载丢
     ⇒ 宿主合成好，页面只负责"飘出去 / 念出去"。

   ## 每条事件带两个字段（**这两个不是一回事**）
     dmText  = 弹幕那句（用户名 + 观众的话）⇒ 屏上滚给大家看
     sayText = 她念的那句（**她自己的话**：感谢/故事/谢谢）⇒ 她嘴里的
     ⚠️ 之前我俩搞成一样的（直接念观众原话）⇒ 等于替陌生人传话，
        而且观众的话当不了她的台词（人设会串）。

   ## 🔴🔴🔴 「念完上一条，再取最新的一条」
     主人点名的规矩。实现：**评论只留最新一条**（中间的直接丢），
     礼物单独排小队（礼物是稀罕事，丢了等于没看见）。
     ⇒ 出场顺序：礼物优先，没礼物才念评论。
     ⚠️ 判断"她念完没有"用 bubbleTyping（正在逐字）+ voiceBusy（正在放声音）
        —— 这两个都是她已有的状态，不新造。
   ══════════════════════════════════════════════════════════════════════ */
const LIVE_POLL_MS = 2000             // 多久问一次宿主
const LIVE_MAX_PER_BATCH = 8         // 一批最多取几条
let liveSeq = 0                       // 已读位点（宿主那边靠它去重）
let liveTimer = null
let liveBusy = false
const liveStats = { polled: 0, got: 0, said: 0, dm: 0, dropped: 0, errors: 0, running: false }

/**
 * 处理一条直播事件（宿主已经合成好了 dmText / sayText）。
 * @returns {'said'|'dm'|'drop'}
 */
/**
 * 往弹幕层推一条**普通**弹幕（不是她切片的台词）。
 * ⚠️ 不调 speakViaDanmaku —— 那个会把**她的话**切成片再飘（带"主人"）。
 */
function pushLiveDanmakuText(text) {
  if (danmakuMode === 'off') return    // 总开关关着：直播评论也不许进局域队列
  if (danmakuMode === 'full') return   // 全屏模式走 pet:viewer，不在本窗口画
  const t = String(text || '').trim()
  if (!t) return
  try {
    /* 🔴 2026-10-27：**全屏模式下这个队列只进不出**。
       本窗口的弹幕层在全屏模式是关着的（display:none），
       pumpDanmaku 一进来就 return ⇒ 队列永远不减。
       热直播间一分钟几十条 ⇒ 几小时后是几万条的数组，还会让"队列长度"
       这个统计彻底失去意义。
       ⇒ 封顶。局域模式下泵一直在抽，正常情况到不了这个量。 */
    if (dmQueue.length >= DM_QUEUE_MAX) dmQueue.shift()
    /* ⭐ viewer:true = 观众评论（不是她自己的碎碎念）。
       ⇒ emitDanmaku 按它走"慢速"（按距离定速，约 0.55 屏/秒），
         她自己的台词不受影响。
       ⭐ 2026-11-05： viewers 大多数仍滚动（读评论），少量 pop/bottom 让节奏有变化。 */
    dmQueue.push({ text: t, strong: false, viewer: true, form: pickDanmakuForm({ text: t, viewer: true }) })
    pumpDanmaku()
  } catch { /* 弹幕层没开就算了 */ }
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐ 观众评论「悬停条」（2026-10-27 主人方案）

   主人原话：
     「首先保持现在的样子不变，单独加一个观众的评论处理的方式，
       可以满屏飘观众评论但是**要回的那句话要飘在小鱼的头上，然后停住，
       小鱼回答完才飘走**，小鱼对这个悬在头上的评论依旧要联动满屏弹幕」

   ## 所以这一层**只加不改**
     现有的一切（她自己的碎碎念、她的话切片、弹幕队列、局域/全屏两种模式）
     **一行都不动**。这里只是额外的一条通道：
       · 不用回的评论  ⇒ 照旧走 dmQueue 满屏飘（跟现在一样）
       · 要回的评论    ⇒ 额外**悬在她头顶**，停住，等她答完再放走
       · 悬停期间      ⇒ 满屏弹幕**照常飘**（她是"一边被问一边继续碎碎念"）

   ## 为什么停住要用 animation-play-state
     飞进 / 停住 / 飞出 是**一个**动画。停住 = 把动画暂停在"刚飞到位"那一刻
     （不是再排一个 timer 去续，那样两段动画必然有缝）。
     她说完 ⇒ 把它改成"继续播"，它就接着往左飞出屏幕。
     ⚠️ 用 CSS 暂停而不是 JS 补间：透明合成窗里 JS 每帧改 transform 最贵。

   ## 排队规则（同时来两条要回的怎么办）
     一次只停**一条**。后来的排队，前面那条飞走了才轮到它上去。
     队列最多 3 条 —— 直播间一分钟几十条，堆多了会变成"半小时前的评论悬在头上"。
   ══════════════════════════════════════════════════════════════════════ */
const pinEl = $('reply-pin')
const pinQueue = []              // 等着上头顶的（{text, gift}）
const PIN_QUEUE_MAX = 3
let pinBusy = false              // 现在头顶上有没有人
let pinEls = null                // 两条轮着用（一条在停、一条在飞出去）
let pinFlip = 0
let pinGen = 0                   // 每次"她说完"就 +1，用来作废过期的等待
/** ⭐ 正在为她头顶那条评论说的那句话（原文）。
 *  她可能同时在回主人的话、在念日记、在念别的评论 ——
 *  只有"说完的这句 === 这句话"才算她答完了那条评论，别的一律不算。
 *  见 bubbleType 里说完那一拍。 */
let pendingPinSay = ''
/* ⭐ 2026-10-28 12:00：专门等“语音放完”的计时器。
   ⚠️ 不能复用 bubbleTimer —— startThinking / 别的 bubbleRaw 会 clearTimeout(bubbleTimer)，
   把等语音的这条链杀掉 ⇒ 气泡永远等不到“说完”，只能等 25 秒兜底。 */
let pinVoiceTimer = null

/** 头顶那条的动画时间参数（秒） */
const PIN_IN = 0.85              // 飞进来（最短，实际按屏宽算，见 pumpPin）
const PIN_OUT = 1.1              // 飞出去（原来 0.55 —— 主人说"动得好快"）
const PIN_HOLD_MAX = 25          // 最长停多久（她一直不说话也不能永远钉着）

/**
 * 让一条观众评论悬到她头顶（要回的那种）。
 * @param {string} text  评论正文（宿主已经洗过 + 带昵称）
 * @param {{gift?:boolean}} [opt]
 */
function pinViewerComment(text, opt = {}) {
  const t = String(text || '').trim()
  if (!t) return
  if (pinQueue.length >= PIN_QUEUE_MAX) pinQueue.shift()   // 太多丢最旧的
  pinQueue.push({ text: t, gift: Boolean(opt.gift) })
  pumpPin()
}

function ensurePinEls() {
  if (pinEls) return
  pinEls = []
  for (let i = 0; i < 2; i++) {
    const el = document.createElement('div')
    el.className = 'pin'
    el.style.display = 'none'
    /* 进场动画一结束 ⇒ 立刻把位置固化（这一步就是"停住"）。
       ⚠️ 用 animationend 而不是纯计时器：时长是按这条的宽度算的，
          计时器多 400ms 兜底可以，但不能当主判据（会多悬 0.4 秒）。 */
    el.addEventListener('animationend', (e) => {
      if (e.animationName === 'pinIn') { try { bakePinStop(el) } catch { } }
    })
    pinEl.appendChild(el)
    pinEls.push(el)
  }
}

/* 🔴 2026-11-10 主人：「我不喜欢预设」——setPresetDanmaku 整个删掉。
   不再有「预设弹幕」这个概念：局域弹幕只飘她真的说的话。 */

/** 头顶上没有人在停 ⇒ 取下一条上去 */
function pumpPin() {
  if (pinBusy) return
  if (!pinQueue.length) return
  if (!pinEl) return
  const item = pinQueue.shift()
  ensurePinEls()
  pinEl.classList.add('on')

  pinFlip ^= 1
  const el = pinEls[pinFlip]
  /* 🔴 2026-10-27（自查抓到）：复用这个元素之前，先把**上上条**留下的计时器清干净。
     场景：第一条刚放走、正在飞出（PIN_OUT=0.55s），队列里的第二条已经在等；
     如果第二条正好轮到**同一个**元素（两条交替，转一圈就重合），
     那个还没跑完的 __pinGoneTimer 会把 `display:none` 打在新内容上
     ⇒ 新评论刚上头顶就凭空消失。
     ⚠️ 三个 timer 都要清：抛走(__pinGoneTimer)、兜底固化(__pinBakeTimer)、
        停太久(__pinHoldTimer)。 */
  clearTimeout(el.__pinGoneTimer)
  clearTimeout(el.__pinBakeTimer)
  clearTimeout(el.__pinHoldTimer)
  el.textContent = item.text
  el.classList.toggle('is-gift', Boolean(item.gift))
  el.style.display = 'block'

  /* ── 位置：起点在屏幕右边缘，停位是**屏幕正中**（她头顶）──
     ⚠️ 位移一律走 transform（走合成器，不重排）；`left` 只在"停住"那一刻
        被**固化**一次（见 bakePinStop）——这样出场动画能从当前位置接着走，
        不会先弹回右边缘（那是我第一版写错的地方：重启动画会从 0% 开始）。 */
  const vw = window.innerWidth
  const w = Math.max(40, el.getBoundingClientRect().width || el.scrollWidth || 200)
  el.style.left = `${vw}px`                       // 起点：屏幕外右边
  el.style.transform = 'translate3d(0,0,0)'
  el.__pinInX = Math.max(0, vw - Math.max(6, (vw - w) / 2))   // 要往左走多少才居中

  // ① 进场：0 → -__pinInX
  /* 🔴🔴 2026-10-27 主人：「观众的评论动得好快啊，你这速度是不是不合理」
     真因：原来 `inDur = __pinInX / 1400` —— 一屏宽 800px 只要 **0.57 秒**就飞完，
     而普通弹幕一条要 7~11 秒。两条速度差 15 倍，眼睛追不上，看着像"闪过去"。
     ⇒ 改成**按屏幕宽度**算速度：约 0.85 秒一屏 → 800px 屏 ≈ 0.9 秒，
       1080p 全屏 ≈ 1.1 秒。既不像原来"闪"，也不至于慢到让人等。
     ⚠️ 上限 1.3 秒：她头顶那条是"提示正在回这条"，不是让人等它飞完再看。 */
  const inDur = Math.min(1.3, Math.max(0.85, el.__pinInX / 950))
  el.style.animation = 'none'
  el.style.setProperty('--pin-x', `-${Math.round(el.__pinInX)}px`)
  el.style.animationName = 'pinIn'
  el.style.animationDuration = `${inDur.toFixed(2)}s`
  el.style.animationTimingFunction = 'cubic-bezier(.2,.9,.3,1)'
  el.style.animationFillMode = 'forwards'
  el.style.animationIterationCount = '1'

  pinBusy = true
  el.__pinBaked = false
  el.__pinInDur = inDur * 1000
  /* 兜底：万一 animationend 没来（窗口被节流 / 系统动画被关），
     到点也要把它固化住，否则它会一直悬在"飞到一半"的位置。 */
  clearTimeout(el.__pinBakeTimer)
  el.__pinBakeTimer = setTimeout(() => bakePinStop(el), inDur * 1000 + 400)

  /* ══════════════════════════════════════════════════════════════════
     放走的时机（2026-10-27 主人的最终定法）

     主人两句原话，合起来就是这一版：
       「评论的时候要她**说完**才放」
       「为什么会排队？**念完之后再抓取最新一条就行了**，
         没最新的才依次读取」

     ## 为什么这两句解决了之前的死结
     我上一版遇到过「第一条出来、第二条怎么都不出来」，当时的病根是：
       评论攒在一个队列里逐条念 ⇒ 念不完 ⇒ 有的评论永远等不到"被念"，
       于是永远等不到"说完才放"，只能干等 25 秒兜底。
     我当时用"她开口就放"绕过去 —— 但那是错的（主人要的是说完）。

     ✅ 主人给的解法才是对的：**不排队，永远只念最新那条**。
        她说完 ⇒ 再抓一眼有没有更新的：
          有  ⇒ 念新的（旧的自然作废，反正已经过时）
          没有⇒ 才依次念手里那条
        ⇒ 不会有评论永远排不上，也就不需要"开口即放"这种将就。

     ## 现在只有两条放走的路（都干净）
       ① `bubbleType` 里 `pendingPinSay === s` 成立（她说完**回这条评论**的那句）
       ② `PIN_HOLD_MAX` 兜底（她 25 秒没开口，别让一条评论永远钉在头顶）
     ══════════════════════════════════════════════════════════════════ */
  const myGen = ++pinGen
  clearTimeout(el.__pinHoldTimer)
  el.__pinHoldTimer = setTimeout(() => {
    if (myGen !== pinGen) return          // 已经被"她说完"抢先了
    releasePin('停太久（她一直没说话）')
  }, (inDur + PIN_HOLD_MAX) * 1000)
}

/**
 * 进场结束 ⇒ 把"飞到位的那个位置"**固化**成常态。
 * 这是"停住"这一步真正的实现：
 *   ① 把 left 改成停住的真实坐标，② 清掉 transform 和动画。
 *   两者产生的是**同一个画面位置** ⇒ 不会看到任何跳动。
 *   ⇒ 之后 element 就是一条普通静止的 div，停在原地等她说完。
 */
function bakePinStop(el) {
  if (!el || el.__pinBaked) return
  el.__pinBaked = true
  clearTimeout(el.__pinBakeTimer)
  const vw = window.innerWidth
  const w = Math.max(40, el.getBoundingClientRect().width || 200)
  el.style.animation = 'none'
  el.style.transform = 'translate3d(0,0,0)'
  el.style.left = `${Math.max(6, (vw - w) / 2)}px`     // 停位 = 屏幕正中
}

/**
 * 她说完一句 ⇒ 把头顶那条放走。
 * @param {string} [why] 排障用
 */
function releasePin(why) {
  if (!pinBusy) return
  if (pinVoiceTimer) { clearTimeout(pinVoiceTimer); pinVoiceTimer = null }
  pinBusy = false
  pinGen++                              // 作废所有还在等的超时
  try { window.__petLog && window.__petLog(`pin 放走（${why || ''}）`) } catch { }
  const el = pinEls && pinEls[pinFlip]
  if (!el) { pumpPin(); return }
  clearTimeout(el.__pinHoldTimer)
  clearTimeout(el.__pinBakeTimer)
  bakePinStop(el)                       // 万一还在飞，先固化到停位（不跳）

  /* ② 出场：从**当前位置**接着往左飞出屏幕。
     用独立 keyframe 名 pinOut，它从 0 开始 —— 而此刻元素的 transform
     已经是 0（位置固化在 left 里），所以起步位置就是它停住的地方。 */
  const w = Math.max(40, el.getBoundingClientRect().width || 200)
  const sweep = window.innerWidth + w + 60
  el.style.setProperty('--pin-x', `-${Math.round(sweep)}px`)
  el.style.animation = 'none'
  el.style.animationName = 'pinOut'
  el.style.animationDuration = `${PIN_OUT}s`
  el.style.animationTimingFunction = 'linear'
  el.style.animationFillMode = 'forwards'
  el.style.animationIterationCount = '1'

  clearTimeout(el.__pinGoneTimer)
  el.__pinGoneTimer = setTimeout(() => {
    el.style.display = 'none'
    el.style.animation = 'none'
    // 队列里还有人等着上头顶 ⇒ 接着来
    pumpPin()
  }, PIN_OUT * 1000 + 60)
}

/** 排障口子：window.__pinStats() */
window.__pinStats = () => ({
  busy: pinBusy,
  queued: pinQueue.length,
  text: pinEls && pinEls[pinFlip] && pinEls[pinFlip].style.display !== 'none'
    ? (pinEls[pinFlip].textContent || '') : '',
})

/* ⭐⭐ 2026-10-28 深夜 主人定的分工（把上一版"观众评论进气泡"撤了）：
     · 观众气泡 = 头顶那条**悬停条**（pinViewerComment），只显示观众说的话
     · 小鱼气泡 = **只显示她自己的话**（模型现编的回应）
   🔴 不能把「观众：xxx」写进她的气泡 —— 那是上一版自作主张，
   主人抓的就是它（"小鱼气泡：观众：你好胖"= 占了她的位置还重复一遍）。
   之前"观众气泡不见了"的真因是宿主那边 sayText 为空（reply=false ⇒ 悬停条
   不上），修好宿主后悬停条自己就回来了，不需要动她的气泡。 */

function handleLiveEvent(ev) {
  const dmText = String(ev?.dmText || '').trim()
  const sayText = String(ev?.sayText || '').trim()
  if (!dmText && !sayText) { liveStats.dropped++; return 'drop' }

  /* ⭐ 2026-10-28 10:48 主人定案：
     · 小鱼手上永远只拿一条「当前评论」+ 一条「最新待播」；
     · 当前这条从头播到尾（观众气泡 → ①② → ③ → 放走）才取最新待播；
     · 后面来的评论只覆盖“最新待播”，不插嘴、不提前挂气泡、不提前做声音（只做最后留下的那条）；
     · 过期回复带自己的 replyTag，找不到对应评论就直接丢，绝不覆盖当前这条。 */
  const needReply = ev?.reply === true
  const canFloat = ev?.float !== false

  // ① 弹幕那句：每条评论照常飘（这是屏幕上的热闹，不跟嘴排队）
  if (dmText && canFloat) {
    liveStats.dm++
    if (danmakuMode === 'full' && hasHost) {
      try {
        window.chrome.webview.postMessage('pet:viewer:' + dmText + (ev?.kind === 'gift' ? '|g' : ''))
      } catch { }
    } else {
      pushLiveDanmakuText(dmText)
    }
  }

  /* ⭐ 2026-10-28 10:48：模型回好的那条（reply 事件）——只认自己的评论。
     评论被更新的评论替换掉以后，旧回复才到 ⇒ 直接丢，不抢当前这条。 */
  if (ev?.fromReply === true) {
    const tag = String(ev?.replyTag || '')
    const item = findLiveItem(tag)
    if (!item) return 'drop'
    if (sayText) item.sayText = sayText
    if (Array.isArray(ev?.chats)) item.chats = ev.chats
    if (ev?.giftTune && typeof ev.giftTune === 'object') item.giftTune = ev.giftTune
    if (sayText) prewarmTts(sayText, item.giftTune)
    if (item === liveCurrent && sayText) {
      liveNextSay = sayText
      liveNextTune = item.giftTune
      liveNextChats = item.chats
      if (!liveRunning) startLiveItem(item)
    } else if (sayText && !liveCurrent && !liveRunning) {
      startNextLiveItem()
    }
    return sayText ? 'said' : 'dm'
  }

  /* 普通评论 / 礼物 / 故事事件：只有会产生“要说的话”的才排队。 */
  const queued = Boolean(sayText || ev?.awaitReply)
  if (queued) {
    const item = makeLiveItem(ev, sayText)
    /* 普通评论：先把 ①② 两段声音做好（只做这条，不播、不挂气泡）；
       等 reply 到了气泡和声音一起出。 */
    if (!sayText && item.nick && item.content) prewarmThreePart(item.nick, item.content)
    if (sayText) {
      /* 礼物 / 故事自带要说的话 ⇒ 礼物进优先队列，普通评论进最新槽。 */
      prewarmTts(sayText, item.giftTune)
      if (item.gift) enqueueGift(item)
      else enqueueComment(item)
      startNextLiveItem()
      return 'said'
    }
    /* 普通评论：进“最新评论”槽；当前有礼物/评论在播也不会覆盖礼物。 */
    enqueueComment(item)
    startNextLiveItem()
    return 'dm'
  }

  // 老路径：没有队列信息的事件（兼容旧宿主）—— 要回就立即悬
  if (dmText && needReply) {
    pinViewerComment(dmText, { gift: ev?.kind === 'gift' })
  }
  return sayText ? 'said' : 'dm'
}


/** 三段播报是否正在跑（同一时刻只念一条评论） */
let spk3Busy = false

/**
 * 把「昵称：正文」拆成两半。
 * ⚠️ 分隔符用**中文全角冒号**（`composeChatDanmaku` 拼的就是这个）。
 * 🔴 2026-10-27：弹幕文案改成 `昵称说：正文` 之后，这里拆出来的 nick
 *    会带一个"说"字 ⇒ 播报会念成「你说说：……」。
 *    ⇒ 拆完把尾部的"说"去掉（只去一个，昵称本身叫"说啥"那种不该被砍）。
 */
function splitDanmakuText(dmText) {
  const s = String(dmText || '')
  if (!s) return null
  const i = Math.max(s.lastIndexOf('：'), s.lastIndexOf(':'))
  if (i <= 0 || i >= s.length - 1) return null
  let nick = s.slice(0, i).trim()
  const content = s.slice(i + 1).trim()
  /* 去掉句式里的"说"（`张三蛋说：…` ⇒ `张三蛋`）。
     ⚠️ 只在**末尾且长度 > 1** 时去 —— 昵称就叫「说」的话留着也没意义，
        但"说啥"这种不该被砍成"啥"。 */
  if (nick.length > 1 && nick.endsWith('说')) nick = nick.slice(0, -1)
  if (!nick || !content) return null
  return { nick, content }
}

/** ⭐ 只留**最新一条**要念的话（不是队列）。
 *  她正说着的时候，新的会**覆盖**它（旧的还没念就作废 —— 反正已经过时了）。
 *  她说完就来取；取到的永远是最新那条。 */
let liveNextSay = ''
/* ⭐ 2026-10-28：跟着 liveNextSay 一起走的礼物音调（只对礼物生效）。 */
let liveNextTune = null
/* ⭐ 2026-10-28 深夜：跟着 liveNextSay 一起走的模型短评（甲+，[[dm]] 那几条）。
   她念这条回应时当弹幕飘出去（好几个角度）；覆盖式更新跟 liveNextSay 同步。 */
let liveNextChats = null

/* ⭐ 2026-10-28：当前一条 + 礼物优先队列 + 最新评论槽。
   - liveCurrent：正在播的那条，任何新事件都不能抢
   - giftPending：礼物最多留 3 条，最高档礼物优先，普通礼物按时间
   - commentPending：普通评论只留最新 1 条
   这样 100 条同时进来，礼物不会被后到的评论覆盖，评论也不会把礼物队列挤掉。 */
const GIFT_PENDING_MAX = 3
let liveCurrent = null
let giftPending = []
let commentPending = null
let liveRunning = false

/** 还有没有礼物/评论等着播（给碎碎念让路用） */
function hasLivePending() {
  return Boolean(giftPending.length || commentPending)
}

function makeLiveItem(ev, sayText) {
  let nick = String(ev?.who || '').trim()
  let content = String(ev?.spoken || '').trim()
  const dm = String(ev?.dmText || '').trim()
  if ((!nick || !content) && dm) {
    const p = splitDanmakuText(dm)
    if (p) { nick = p.nick; content = p.content }
  }
  return {
    tag: String(ev?.replyTag || '').trim(),
    dmText: dm,
    nick,
    content,
    sayText: String(sayText || '').trim(),
    chats: Array.isArray(ev?.chats) ? ev.chats : null,
    gift: ev?.kind === 'gift',
    topGift: ev?.topGift === true,
    giftTune: ev?.giftTune && typeof ev.giftTune === 'object' ? ev.giftTune : null,
  }
}

/** 礼物排队：最多保留 3 条，最高档优先；超出时先丢最旧的普通礼物。 */
function enqueueGift(item) {
  if (!item) return
  giftPending.push(item)
  while (giftPending.length > GIFT_PENDING_MAX) {
    const normal = giftPending.findIndex((x) => !x.topGift)
    if (normal >= 0) giftPending.splice(normal, 1)
    else giftPending.shift()
  }
}

/** 普通评论只留最新一条，旧的直接作废。 */
function enqueueComment(item) {
  if (item) commentPending = item
}

/** 当前这条播完 ⇒ 先取礼物，再取最新评论。 */
function takeNextLiveItem() {
  if (giftPending.length) return giftPending.shift()
  if (commentPending) {
    const item = commentPending
    commentPending = null
    return item
  }
  return null
}

function startNextLiveItem() {
  if (liveRunning || liveCurrent) return
  const next = takeNextLiveItem()
  if (!next) return
  if (next.sayText) startLiveItem(next)
  else { liveCurrent = next; armLiveWait(next) }
}

function findLiveItem(tag) {
  const t = String(tag || '')
  if (!t) return null
  if (liveCurrent && liveCurrent.tag === t) return liveCurrent
  if (commentPending && commentPending.tag === t) return commentPending
  return giftPending.find((x) => x.tag === t) || null
}

/** 等到她真的空闲（没在播①②、没在打字、没在放语音、没有待念）。
 *  ⚠️ 不再等 pin：pin 由 runLiveItem 在这条播完后直接放走，
 *     否则礼物长故事匹配不上文字会等 25 秒兜底，把下一条评论堵死。 */
function waitLiveIdle() {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      const idle = !spk3Busy && !bubbleTyping && !voiceBusy && !(typeof speechBusy !== 'undefined' && speechBusy) && !liveNextSay
      if (idle || Date.now() - t0 > 60_000) return resolve()
      setTimeout(tick, 100)
    }
    tick()
  })
}

/** 把一条评论从头走到尾：①②（气泡在音频就绪时挂）→ 等她自己的 ③ 说完 */
async function runLiveItem(item) {
  try {
    if (item.nick && item.content) {
      const warm = takeThreePartWarm(item.nick, item.content)
      let pinned = false
      const pinNow = () => {
        if (pinned || !item.dmText) return
        pinned = true
        pinViewerComment(item.dmText, { gift: item.gift })
      }
      spk3Busy = true
      try {
        const ok = await speakThreePart({
          nick: item.nick,
          content: item.content,
          rv: warm && warm.rv,
          onReady: pinNow,
        })
        if (!ok) pinNow()
      } catch { pinNow() }
      spk3Busy = false
    }
    if (item.sayText) {
      liveNextSay = item.sayText
      liveNextTune = item.giftTune || null
      liveNextChats = item.chats
      pumpLiveSpeaker()
      await waitLiveIdle()
    }
    /* 这条（尤其礼物长故事）已经播完 ⇒ pin 直接放走。
       不再依赖 pendingPinSay === s 的文字匹配，否则匹配不上要等 25 秒兜底，
       下一条普通评论会被一起堵住。 */
    try { if (pinBusy) releasePin('这条播完了') } catch { }
  } catch { } finally {
    spk3Busy = false
  }
}

function startLiveItem(item) {
  if (!item || liveRunning) return
  liveRunning = true
  liveCurrent = item
  void runLiveItem(item).finally(() => {
    liveRunning = false
    liveCurrent = null
    startNextLiveItem()
  })
}

/** 当前这条如果 20 秒都等不到模型回复，别把后面的礼物/评论永远堵死 */
function armLiveWait(item) {
  setTimeout(() => {
    if (liveCurrent !== item || liveRunning || item.sayText) return
    liveCurrent = null
    startNextLiveItem()
  }, 20_000)
}

/**
 * 把「最新那条」念出去。
 * ⚠️ 关键（主人点名的规矩）：**念完上一条才取最新的一条**。
 *    所以这里只在她"嘴上空着"的时候才开口。
 */
function pumpLiveSpeaker() {
  if (!liveNextSay) return
  /* ⭐ 2026-10-27：三段播报（系统音 + 随机音）还在放 ⇒ **她先别开口**。
     主人要的顺序是"评论读完之后再显示逐字回应"，
     抢在评论前面说话就反了。
     ⚠️ 这里重试而不是 return 掉：播报结束后要有人接着触发，
        那条链在 speakThreePart().then 里会再调一次，这里是兜底。 */
  if (spk3Busy) {
    setTimeout(pumpLiveSpeaker, 400)
    return
  }
  // 她正在逐字说话 / 正在放语音 ⇒ 等一会儿再取（新的话会覆盖 liveNextSay）
  if (bubbleTyping || voiceBusy || (typeof speechBusy !== 'undefined' && speechBusy)) {
    setTimeout(pumpLiveSpeaker, 600)
    return
  }
  const text = liveNextSay
  liveNextSay = ''              // 取走了；这期间如果有更新的，会重新填上
  const chats = liveNextChats
  liveNextChats = null
  const tune = liveNextTune
  liveNextTune = null
  if (!text) return
  try { window.__petLog && window.__petLog(`live 念：${text.slice(0, 30)}`) } catch { }
  /* ⭐⭐ 2026-10-27 主人：「评论的时候要她说完才放」

     她说完这句（`bubbleType` 走完最后一个字）⇒ 放走头顶那条。
     `pendingPinSay` 只用来**确认这是不是回那条评论的那句**：
       · 是   ⇒ 说完就放（见 bubbleType 里 `pendingPinSay === s` 那一拍）
       · 不是 ⇒ 不放（她可能同时在回主人一句，那句说完不该算答完评论）

     ## 为什么不需要"开口即放"的保底（我上一版加过，主人否了）
       上一版加它，是为了绕开一个死结：**很多评论根本不会被念**
       （worthReading 为 false / 被宿主降频 / 队列被截断）⇒ 永远等不到"说完"。
       但那个死结的真正解法是**不排队**（见 liveNextSay 的注释）：
       永远只念最新那条、说完就接着念下一条 ⇒ 不会有评论永远排不上。
       ⇒ 所以"开口即放"已经没必要，去掉它，回到主人要的"说完才放"。 */
  const wasPinned = pinBusy
  /* 先记「她正在回答这条」（一条气泡 = 整句，放走判据就是整句）。 */
  if (wasPinned) pendingPinSay = text
  /* 礼物回应 = 「感谢 + 定制故事」一整段：一条气泡、一次 TTS、同一组礼物音调。
     不再拆成感谢/故事两段气泡或两段音调。 */
  sayIt(text, {
    viaDanmaku: false,
    chatReact: text,
    chatDm: chats,
    speed: 40,
    voiceTune: tune,
    gift: Boolean(tune),
  })
  // 她说完这条 ⇒ 看看有没有更新的（没有就不动，等下一批）
  if (liveNextSay) setTimeout(pumpLiveSpeaker, 800)
}

/** 拉一批新的直播事件 */
async function pollLiveOnce() {
  if (liveBusy) return
  liveBusy = true
  try {
    const base = apiBase()
    if (!base) return
    const r = await fetch(`${base}/pet/live?since=${liveSeq}&limit=${LIVE_MAX_PER_BATCH}`, { cache: 'no-store' })
    const j = await r.json().catch(() => ({}))
    liveStats.polled++
    if (j && j.running !== undefined) liveStats.running = Boolean(j.running)
    /* 🔴🔴 2026-10-28 修（主人：「刚才还好好的，现在收不到消息」）
     *
     *   真因：**采集端重启后序号从 0 重新数**，而页面还记着上一轮的游标
     *   （比如 13）⇒ 一直问 `since=13`，服务端最大只有 4 ⇒ **永远返回空**
     *   ⇒ 页面一条都收不到（但服务端缓冲里明明有，评论是采到了的）。
     *
     *   ✅ 发现服务端 lastSeq 比本地游标小 ⇒ 判定"采集重启过" ⇒ 游标清零重新取。
     *      ⚠️ 必须放在 `if (!events.length) return` **之前** ——
     *         重启后第一批响应就是空的，放后面就永远发现不了。 */
    {
      const serverLast = Number(j?.lastSeq || 0)
      if (serverLast < liveSeq) {
        try {
          window.__petLog && window.__petLog(`直播序号回退（${liveSeq} → ${serverLast}）⇒ 重置游标重取`)
        } catch { }
        liveSeq = 0
      }
    }
    const events = Array.isArray(j?.events) ? j.events : []
    if (!events.length) return
    liveStats.got += events.length
    for (const ev of events) {
      // ⚠️ 先记位点再处理 —— 万一处理的时候抛了，位点也不能退回去（会重复念）
      const seq = Number(ev?.seq || 0)
      if (seq > liveSeq) liveSeq = seq
      try {
        /* ⭐ 2026-10-27：这里**不再需要"队列超了就丢最旧的"** ——
           因为念的那一侧只留最新一条（liveNextSay，覆盖式），
           本身就不会积压。原来那段 while 是给旧队列打的补丁。 */
        handleLiveEvent(ev)
      } catch (e) { liveStats.errors++ }
    }
    if (Number(j?.lastSeq || 0) > liveSeq) liveSeq = Number(j.lastSeq)
    // 有该念的 ⇒ 念
    pumpLiveSpeaker()
  } catch (e) {
    liveStats.errors++
    // 静默：轮询失败不该打扰主人
  } finally {
    liveBusy = false
  }
}

/** 开始/停止直播轮询 */
function setLivePolling(on) {
  /* ⭐（B27）直播弹幕只归主宠：搭档窗口开 live 会用自己声音把同样的评论再念一遍，
   *  还会用 liveCurrent 把自己的相声队列冻住。搭档一律不轮询直播。 */
  if (petInstance === 'partner') on = false
  if (on && !liveTimer) {
    liveTimer = setInterval(() => { pollLiveOnce() }, LIVE_POLL_MS)
    try { window.__petLog && window.__petLog('live 轮询开始') } catch { }
  } else if (!on && liveTimer) {
    clearInterval(liveTimer)
    liveTimer = null
    /* ⭐ 2026-10-27：停的时候把"待念的那条"也清掉。
       不清的话，下次开播第一句会念上一场直播的评论（看着像穿越）。 */
    liveNextSay = ''
    liveNextTune = null
    liveNextChats = null
    giftPending.length = 0
    commentPending = null
    try { window.__petLog && window.__petLog('live 轮询停止') } catch { }
  }
}

/** 排障口子：window.__liveStats() */
window.__liveStats = () => ({
  ...liveStats,
  giftPending: giftPending.length,
  commentPending: commentPending ? 1 : 0,
  pending: liveNextSay ? 1 : 0,
  pendingText: liveNextSay.slice(0, 30),
})

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐ sayIt() —— 她"说一句话"的**唯一入口**（2026-10-26 重做）
   ──────────────────────────────────────────────────────────────────────
   主人原话：「字幕模式还是有点问题」「嘴型对不上」「问下你怎么设计这弹幕模式的」

   ## 旧设计错在哪
     同一件事（她说一句话）散在 4 个地方各写各的：
       回话      bubbleType + talkUntil + speak                （chatSend）
       真实回复  bubbleType + speakViaDanmaku + talkUntil + speak（replyPoll，2026-11-08 已删）
       日记朗读  bubbleType + talkUntil + speak                （openDiary）
       弹幕聊天  自己再切一遍片                                （speakViaDanmaku）
     ⇒ 只要有一处忘了写其中一样，那条路的字幕/嘴型/语音/弹幕就跟别人不一样。
       主人看到的"对不上"就是这么来的 —— 不是某段代码写错了，是**没有单一入口**。

   ## 现在：一个文本，四路一起动
     sayIt(text) 内部按顺序做四件事，缺一不可：
       ① 气泡逐字冒（字幕）—— 每冒一个字驱动一次嘴型
       ② 嘴型窗口（没开语音时由逐字驱动；开了语音由音频 RMS 接管）
       ③ 语音合成播放（voiceOn 才有声音）
       ④ 弹幕（chatViaDanmaku 开着才滚动）
     而且**弹幕和字幕用同一份文本**（不是各自切一遍），所以三处看到的是同一句话。

   @param {string} text
   @param {{speed?:number, viaDanmaku?:boolean}} [opt]
   ══════════════════════════════════════════════════════════════════════ */
/** 页面 → 宿主 trace 的日志通道（排障用；WebView2 里 console 不进 trace）。
 *  ⚠️ 只在排障路径上调用，别拿它当业务日志 —— 宿主每 500ms 也会读 trace。 */
window.__petLog = (msg) => {
  try {
    if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
      window.chrome.webview.postMessage('log:' + String(msg || '').slice(0, 300))
    }
  } catch { /* 宿主不在就算了 */ }
}

/** ⭐ 2026-10-27：sayIt 的重复保护（同一句 800ms 内只认一次） */
let lastSayText = ''
let lastSayAt = 0
/** 归一化比较用：忽略空白和句尾标点。
 *  同一句从两条通道回来时经常只差一个标点（真机 87 vs 88 字），
 *  精确比较会漏掉 ⇒ 气泡把整句话再念一遍。 */
function normSayText(s) {
  let x = String(s == null ? '' : s)
  /* 同一个回复在两条通道上，一条可能还是「你」、另一条已经被换成「主人」——
     一个字的差别会让精确比较漏掉。这里统一按“实际会念出来的称呼”归一。 */
  try { x = applyAddressForSay(x) } catch { /* 状态还没就绪就按原文 */ }
  return x
    .replace(/\s+/g, '')
    .replace(/[。．.！!？?…~～，,、；;：:]+$/g, '')
}

/** ⭐ 2026-11-20 主人：「还有白饭？应该是大白饭！算力跟token也应该换成是白饭」
 *   她的口粮统一说成「大白饭」（后端 lib/pet-text.mjs 的 fishMoneyTalk 同款）。
 *   页面自己的台词池和本地快答不走宿主出口，得在这儿也兜一遍。
 *   · 白饭 → 大白饭（前面已有「大」的不重复加）
 *   · 算力 / token → 大白饭
 *   · 白米饭 → 大白饭（「上好的白米饭」→「上好的大白饭」不顺） */
function fishMoneyTalk(text) {
  let s = String(text == null ? '' : text)
  if (!s) return ''
  s = s.replace(/tokens?/gi, '大白饭')
  s = s.replace(/算力/g, '大白饭')
  s = s.replace(/(?<!大)白饭/g, '大白饭')
  s = s.replace(/(?<!大)白米饭/g, '大白饭')
  return s
}

/** ⭐ 把一句话按「引号内 / 引号外」切开，只对**引号外**应用 fn。
 *
 * 🔴🔴 2026-11-21 主人：「为什么我输入谁会找你哭，小鱼的气泡里却显示"谁会找主人哭"？」
 *
 * ## 真因（真机 trace 抓到的）
 * ```
 * 00:13:58  chatSend enter "谁会找你哭啊"                     ← 主人输入的
 * 00:14:23  activity -> 哟，刚才是谁嘴硬说"谁会找你哭"来着？     ← 原文是对的
 * 00:14:23  sayIt:      哟，刚才是谁嘴硬说"谁会找主人哭"来着？    ← 被改坏
 * 00:14:23  B2 add ok:  哟，刚才是谁嘴硬说"谁会找主人哭"来着？    ← 弹幕也被改坏
 * ```
 * `applyAddressForSay` 把**每一个「你」**都换成了称呼，连**引号里主人的原话**也换了。
 * 原话里「你」指的是小鱼（"谁会找你哭"= 谁会找**小鱼**哭），
 * 换成「主人」就变成"谁会找主人哭"—— **意思整个反了**。
 *
 * ## 规矩
 * 引号里是**别人说的话**（主人的原话 / 引用的台词），一个字都不许改。
 * 引号种类：中文「」『』、弯引号“”‘’、ASCII ""。
 */
function mapOutsideQuotes(text, fn) {
  const s = String(text == null ? '' : text)
  if (!s) return ''
  const re = /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"/g
  let out = ''
  let last = 0
  let m
  while ((m = re.exec(s))) {
    if (m.index > last) out += fn(s.slice(last, m.index))
    out += m[0]      /* 引号整段原样保留 */
    last = m.index + m[0].length
  }
  if (last < s.length) out += fn(s.slice(last))
  return out
}

/** ⭐ 2026-11-11 P2：页面直出的台词也要用面板里的称呼。
 *   页面有些路（碎碎念/点她/兜底台词）不经过宿主 say()，以前会一直叫「你」。
 *   这里把 {userName} / 主人 换成 persona_meta.address。
 *
 *   🔴🔴 2026-11-21 主人两连问，把这条路彻底改对了：
 *     ①「现在说话为什么还会结巴？臭主人主人？」
 *     ②「为什么我输入谁会找你哭，小鱼的气泡里却显示"谁会找主人哭"？」
 *   两次都是同一个病：**把每一个「你」都替换成称呼**。
 *     · 「臭主人你…」→「臭主人主人…」（叠字）
 *     · 引号里主人的原话「谁会找你哭」→「谁会找主人哭」（意思反了）
 *   ⇒ 现在：**「你」一律不换**。
 *     「你」本来就是对她正在对话的人说的，中文里完全自然；
 *     硬换成"主人/老板"只会造出病句。
 *     只保留两件真正该做的事：
 *       · `{userName}` 占位符 → 实际称呼（模板占位符，必须换）
 *       · address 不是「主人」时，把「主人」这个词换成自定义称呼（换人的本意）
 *     而且这两件**都只在引号外做** —— 引号里是别人说的话，一个字不改。
 */
function applyAddressForSay(text) {
  let addr = ''
  let selfName = ''
  try {
    const j = typeof stateRead === 'function' ? stateRead() : null
    addr = String(j && j.persona_meta && j.persona_meta.address || '').trim()
    selfName = String(j && j.persona_meta && j.persona_meta.selfName || '').trim()
  } catch { /* 读不到状态就按主人 */ }
  const name = addr || '主人'
  const herName = selfName || '小鱼'
  const live = (() => { try { return isLiveSubtitle() } catch { return false } })()
  return mapOutsideQuotes(String(text || ''), (seg) => {
    /* 口粮也只在引号外统一（引号里主人说"白饭"就照原样）。 */
    let x = fishMoneyTalk(seg)
      .replace(/\{userName\}/g, name)
      .replace(/\{selfName\}/g, herName)
    /* 直播模式要对观众说话，不动「主人」这个词（下面那道直播闸会整句拦掉）。 */
    if (!live && addr && addr !== '主人') x = x.replace(/主人/g, name)
    /* ⭐ 2026-11-24：页面自己写死的旧「小鱼」也要跟着当前形象卡的名字走。
       引号里的原话不动；「小鱼群/小鱼干」这类普通名词不动。 */
    if (herName !== '小鱼') x = x.replace(/小鱼(?!群|干|儿|虾|苗|缸|塘)/g, herName)
    return x
  })
}

function sayIt(text, opt = {}) {
  /* ⭐ 2026-11-14 通话模式：她是在跟豆包说话，不是在跟主人说话。
   *   普通模式会把「你」换成「主人」；跟豆包通话时这个替换必须关掉，否则她会喊豆包"主人"。 */
  const t = (opt && opt.rawAddress ? String(text == null ? '' : text) : applyAddressForSay(text)).trim()
  if (!t) return
  /* 🔴 2026-11-14 通话中：只放行明确标记 callLine 的“对豆包说”台词。
     ⭐ 2026-11-20：不再只挡“她正在说”的时候 —— 通话期间任何普通台词
     （摸她、点她、后台播报、礼物、直播）都不出声，避免打扰豆包；
     主人对小鱼说的话走气泡/悄悄话，不走进这条 TTS 路。 */
  if (typeof voiceCallMode !== 'undefined' && voiceCallMode && !(opt && (opt.callLine || opt.private))) {
    try { window.__petLog && window.__petLog('sayIt 跳过（通话中非 callLine/private）：' + t.slice(0, 20)) } catch { }
    return
  }
  /* 直播模式：她自己的话里一律不许出现「主人」——
     这是最后一道闸，宿主/状态源哪条路漏了都能挡住。
     ⚠️ 唯一例外：被问到主人时那一句（主人 2026-10-28 定的），见 isOwnerLine()。 */
  if (isLiveSubtitle() && /主人/.test(t) && !isOwnerLine(t)) {
    try { window.__petLog && window.__petLog('sayIt 跳过（直播模式含主人）：' + t.slice(0, 20)) } catch { }
    return
  }
  /* 🔴🔴🔴 2026-10-27 主人：「我文本框发了一句话，还是字幕跟气泡回了两次，
     语音说了两次」——**同一句话被完整说了两遍**（气泡+字幕+语音全重复）。

     ## 查到的结论
       `sayIt` 内部每个动作都只有一处（bubbleType/speak 各 1 次），
       `chatSend` 的两个 sayIt 在 try/catch 互斥，
       `/pet/reply` 恒回空 —— 单个入口不可能重复。
       ⇒ 只能是**`sayIt` 被调了两次**（上游哪条路径重复了，还没定位到）。

     ## 这层保护（不管上游哪条路重复都能挡住）
       同一个文本 + 800ms 内第二次进来 ⇒ **直接忽略**。
       · 真重复（两条链撞车）⇒ 被挡住，主人只看到/听到一遍
       · 主人真的连说两次同一句（比如"在吗""在吗"）⇒ 间隔通常 >800ms，正常
       ⚠️ 800ms 是"人重复说同一句"的最短间隔下限；再短没人会这么打字。
       ⚠️ 只对**完全相同的文本**生效，不同的话不受影响。 */
  const now = Date.now()
  /* 🔴 2026-11-17 实机：跟豆包通话时偶尔「听不见一两句」——
     通话句每来一句都带 interrupt:true，前一句还没念完就被整段砍掉。
     记下进入本次 sayIt 之前是不是已经在说话：忙的时候新通话句只排队，不打断。 */
  const voiceBusyBefore = Boolean(bubbleTyping || voiceBusy || voiceQueue.length)
  /* ⭐ 2026-11-14：再加一条**归一化**去重（只对 ≥6 字的长句，1500ms）——
     同一句从不同通道回来时常差一个句尾标点（真机 87 vs 88 字），
     精确比较漏掉后，第二个气泡会把整句再念一遍。
     ⚠️ 短句（"在呢""嗯？"）不做归一化去重：连点两下是两次真实互动，不能吞。 */
  const normT = normSayText(t)
  /* ⭐ 2026-11-21：长句去重窗口 1.5s → 4s。
     `say()` 写 activity 和 `/pet/chat` 回包是两条腿，实测差 2.0 秒
     （trace 12:01:30.192 vs 12:01:32.194，同一句 99 字）——
     1.5 秒拦不住，第二句排进气泡队列 20 秒后才出来 = 她在答上上段。
     只对 ≥12 字的长句生效，短句（"在呢"）连说两次是真实互动，不能吞。 */
  const sameLong = t.length >= 12 && normT === normSayText(lastSayText) && now - lastSayAt < 4000
  if ((t === lastSayText && now - lastSayAt < 800) || sameLong) {
    try { window.__petLog && window.__petLog('sayIt 去重（同一句）：' + t.slice(0, 20)) } catch { }
    return
  }
  lastSayText = t
  lastSayAt = now
  /* 情绪的"怎么说"：恐怖/悲伤时字冒得慢，兴奋时快。显式 opt.speed 优先。 */
  const speed = Number(opt.speed) || (curMoodStyle && Number(curMoodStyle.bubbleSpeed)) || 45
  const explicitTune = opt.voiceTune && typeof opt.voiceTune === 'object' ? opt.voiceTune : null
  const voiceTune = explicitTune || moodTune()
  /* ⭐ 聊天流水：把"她说了什么、走没走气泡"报到宿主 trace。
   *  🔴 2026-10-26 主人报「第二句没反应」，而后端实测 13-55ms 就回了 ——
   *     说明问题在**页面显示**这一层，不在网络。光看代码看不出来，
   *     必须让她自己把每一步报出来（sayIt 有没有被调用、bubbleType 有没有进）。
   *  ⚠️ 用 __petLog 而不是 console.log：WebView2 里 console 不进 trace，
   *     宿主每 500ms 轮询 pet-test.txt 那条通道才是能看见的。 */
  try { window.__petLog && window.__petLog('sayIt: ' + t.slice(0, 30) + ' speed=' + speed + (opt.chatter ? ' [碎碎念]' : '')) } catch { }
  /* ⭐ 2026-10-27：碎碎念也走 sayIt 之后，有个**必须挡住**的情况 ——
     碎碎念（chatter）优先级应该比"她真正在回答谁"低。
     她正在回主人的话 / 念评论时，碎碎念不许把它顶掉（那就成了打断）。
     ⚠️ 进门就判，不是等 bubbleType 里排队：排队会积压，
        碎碎念本来就是"可有可无"的，挤不进就算了。
     ⚠️ bubbleTyping 为 true = 她嘴上正忙（逐字中）⇒ 直接放弃这次碎碎念。 */
  if (opt.chatter && (bubbleTyping || voiceBusy || spk3Busy || liveCurrent || hasLivePending() || pinBusy)) {
    try { window.__petLog && window.__petLog('碎碎念跳过（她正在说别的话 / 直播流程中）') } catch { }
    return
  }
  // ① 字幕（逐字冒 + 每字驱动嘴型）
  bubbleType(t, speed)
  // ② 嘴型窗口：先按字数给一个"她在说话"的时长；
  //    真语音开始后 talkUntil 会被音频真实时长覆盖（更准），这里只是兜底
  talkUntil = Math.max(talkUntil, Date.now() + t.length * speed + 900)
  /* 输入框的状态点跟着亮：她在说 = 橙色呼吸。
     ⚠️ 只切 class，用 talkUntil 定时回收，不额外起常驻定时器。 */
  try {
    setChatDot('speaking')
    const remain = talkUntil - Date.now()
    setTimeout(() => { try { if (Date.now() >= talkUntil) setChatDot('') } catch { } }, Math.max(600, remain))
  } catch { }
  // ③ 语音（关着就只动嘴，不出声）
  /* 礼物回应是一整段（感谢 + 定制故事），只合成一次、只用一组礼物音调。
   * ⭐ 2026-11-08：`opt.speechParts`（后端 /pet/chat 切好的段）往下传 ——
   *   长回复才能"第一段先播、后面的边播边合成"，而且一个字都不丢。
   * ⭐ `opt.interrupt`：真正回主人话时才打断上一轮；碎碎念/播报保持排队语义。 */
  /* 🔴 2026-11-17 通话模式：她还没念完时，新的 callLine 只排队，绝不 interrupt ——
   * 否则「听不见一两句」就是前一句被下一句砍掉了。 */
  const callLineNow = Boolean(opt && opt.callLine)
  const doInterrupt = Boolean(opt && opt.interrupt) && !(callLineNow && voiceBusyBefore)
  if (callLineNow && voiceBusyBefore) {
    try { window.__petLog && window.__petLog('callLine queued（她还在念，不打断）: ' + t.slice(0, 20)) } catch { }
  }
  /* ⭐ 通话台词（callLine）才带 audience='doubao'；其他所有说给主人的话
     即使发生在通话期间也永远只走扬声器，不碰 CABLE。 */
  const speakOpt = {}
  if (doInterrupt) speakOpt.interrupt = true
  if (callLineNow) speakOpt.audience = 'doubao'
  speak(t, voiceTune, opt.speechParts, Object.keys(speakOpt).length ? speakOpt : undefined)
  /* ⭐⭐ 2026-11-20 她说话**不再配随机表情**（主人：「你看下现在的表情对吗」）。
   *
   * ## 删掉的是什么
   *   原来这里是：
   *     else if (Math.random() < 0.55) randomExpression({ action: 'speak' })
   *   —— 跟情绪完全无关的随机脸，而且走 actionOverride 层（优先级高于情绪脸），
   *   会把整张情绪脸盖掉。真机 trace 抓到「红红的报错…要不要先歇一会儿呀～」
   *   配了张「困困」的脸；统计上随机表情(986) 比情绪脸变化(476) 还多一倍。
   *
   * ## 现在
   *   说话时脸 = 底色层（PAD 连续参数）。她难过时说话就是难过的脸，
   *   语气和表情天然一致，不需要额外掷骰子。
   *   收礼物仍然给一张开心脸（那是**事件**，不是随机的）。 */
  if (opt.gift) {
    try { reactExpression('gift') } catch { /* 表情失败不影响说话 */ }
  }
  /* ④ 弹幕：两件事
   *   · 她的**回话本身**切成片滚（原来的 speakViaDanmaku）
   *   · 弹幕聊天模式下，再飘几条**短评**在围观/吐槽（新的 chatDanmakuReact）
   *   ⚠️ 弹幕聊天**内置在弹幕模式里**了：只要弹幕开着(local/full)，
   *      文本框聊天就自动带弹幕回应 —— 不需要再单独开一个开关。
   *      （主人 2026-10-26：「弹幕聊天功能应该内置在弹幕模式里」）
   *
   * 🔴🔴🔴 2026-10-26 主人：「弹幕放着放着还是变成主人的那套」
   *   **真因**：这两条路飘的是**她自己的话**（"主人这句话好温柔…"），
   *   而它们**不走 danmakuPhrasePool()** ⇒ 切到直播间模式对它们**无效**
   *   ⇒ 屏幕上过一会儿又冒出"主人…"。
   *   ⇒ 现在：直播间模式下，这两条路**不飘她的台词**，
   *      改飘直播那套（给观众看的话）。她自己的话留在**气泡**里（那是给主人看的）。 */
  /* 🔴🔴🔴 2026-10-27 主人：「联动为什么要说两次」/「同一句话飘了两遍 / 语音重复」

     ## 真因
       这个判断原来写的是：
         opt.viaDanmaku === true || chatViaDanmaku === true || danmakuChatEnabled()
       而 `danmakuChatEnabled()` 只要弹幕开着就返回 **true**
       ⇒ 调用方传 `viaDanmaku: false` **根本挡不住**（后两个条件照样成立）
       ⇒ 两条都该"不飘切片"的路全飘了：
          · pumpLiveSpeaker：观众评论原文已经飘过一次
            （pushLiveDanmakuText），这里再切片飘一遍 ⇒ **同一句两遍**
          · chatSend / 其它：同理重复

     ## 修法：`false` 必须能挡住
       显式传 `false` = 调用方明确要求"这句不要飘切片" ⇒ 一票否决。
       ⚠️ 不传（undefined）= 按原来的自动判断（弹幕开着就飘）。
       ⚠️ 这是 JavaScript 里最常见的一类坑：`a || b || c` 里
          任何一个为真就短路，**没有"显式 false 优先"这回事**，
          必须用 `!== false` 单独判一次。 */
  const explicitNo = opt.viaDanmaku === false
  const wantDm = !explicitNo && (opt.viaDanmaku === true || chatViaDanmaku === true || danmakuChatEnabled())
  if (wantDm) {
    /* 🔴🔴🔴 2026-10-27 主人：「弹幕联动的功能你也弄丢了，不仅是回我的话，
       屏幕里会飘回我的话，好几个方向，之前你就做到了，现在没了」

       ## 真因
         这里原来是 if/else **二选一**：
           直播间模式 ⇒ 只飘一句随机直播台词（nextDanmakuPhrase）
           普通模式   ⇒ speakViaDanmaku(t)（把**她的话**切片飘出来）
         ⇒ 一旦切到直播间模式，**她的回答就再也不飘了**，
           屏幕上只有干巴巴一句随机台词。主人说的"弄丢了"就是这个。

       ## 现在：**两样都要**
         · `speakViaDanmaku(t)` —— 她的话切片飘出来（**所有模式都飘**）
           这就是主人要的"屏幕里会飘回我的话，好几个方向"
         · 直播间模式**再加**一条直播那套台词（观众向的氛围）
       两件事互不代替。

       ## ⚠️ 原来为什么要 else 掉它？
         因为普通模式那句 `speakViaDanmaku(t)` 飘的是**她的原话**，
         而她的原话里可能有"主人…"（对着直播间观众喊主人很怪）。
         ⇒ 这个问题的正解是**洗掉那句话里的"主人"**，不是"干脆不飘"。
         ⇒ 下面用 `liveSafe()` 把"主人"换成对观众合适的说法。
            ⚠️ 只换"主人"这个称呼，不动别的字（改多了意思就变了）。 */
    speakViaDanmaku(subtitleMode === 'live' ? liveSafe(t) : t)
    /* 🔴🔴 2026-10-27 主人：「我点了，还是又很多弹幕飘着」
       这里是**第三个**补预设台词的地方（前两个：pumpDanmaku 自动补货、
       resetDanmakuPhrases 铺一把）—— 直播间模式下她说一句话就额外飘一条。
       ⇒ 关了预设就不飘这条。
       ⚠️ 上面 speakViaDanmaku 那条是**联动**（她的话），不受影响 ——
          那正是主人要的"只飘联动"。 */
    if (subtitleMode === 'live' && !presetDmOff) {
      const t2 = nextDanmakuPhrase()
      if (t2) pushLiveDanmakuText(t2)
    }
  }
  /* 短评回应：只在"她回的是主人的话"时飘（不是她自己碎碎念的时候）。
     🔴 2026-10-27 主人：「不仅是回我的话，屏幕里会飘回我的话，好几个方向」
     —— 这句话说的就是**好几条短评从不同方向飘**（chatDanmakuReact 本来就是
     一次推好几条）。原来 `subtitleMode !== 'live'` 把它整条挡掉了 ⇒ 直播间模式
     下一条都没有。⇒ 现在直播间模式也飘。
     ⚠️ 但直播间模式下要洗掉"主人"（那些短评是"主人这句话好温柔…"），
        不然对着观众喊主人。 */
  if (opt.chatReact) {
    /* ⭐ 2026-10-27：把模型现编的短评（opt.chatDm）传下去 ——
       有就用它（跟这轮对话相关），没有才退回池子（兜底）。 */
    chatDanmakuReact(
      subtitleMode === 'live' ? liveSafe(t) : t,
      subtitleMode === 'live' ? liveSafe(opt.chatReact) : opt.chatReact,
      opt.chatDm
    )
  }
}

/**
 * 把"只适合对主人说"的话改成"能对观众说"的版本。
 *
 * 🔴 2026-10-27：这是"直播间模式不许飘主人"那条规矩的**正确解法**。
 *    原来用"干脆不飘"来回避（结果把她的话全砍了），
 *    正确做法是**换掉称呼**，话照飘。
 * ⚠️ 只替换"主人"这一个称呼，其它一个字不动 —— 改多了意思就变。
 */
function liveSafe(s) {
  return String(s || '')
    .replace(/主人/g, '你')
    .replace(/小鱼/g, '我')     // 直播里自称"我"更自然（"小鱼我"会变"我我"，下面兜一下）
    .replace(/我我/g, '我')
    .replace(/你你/g, '你')
}

/** 开/关"弹幕聊天模式"（第 6 条）—— 她回我的话走弹幕
 *  🔴 2026-10-26：这行注释原来和下面的函数定义**粘在一起**了
 *     （`...走弹幕function setChatViaDanmaku(on) {`），
 *     于是 `/**` 没有闭合、把整个函数吞进注释里。
 *     `node --check` 不报错（注释是合法的），但函数**不存在**了 ——
 *     弹幕聊天模式点了没反应就是这么来的。 */
function setChatViaDanmaku(on) {
  /* 🔴 2026-10-26：弹幕聊天**内置进弹幕模式**了。
   *   这个函数现在只负责"确保弹幕层亮着"（弹幕被关着时，聊天回应得飘得出来）。
   *   保留 chatViaDanmaku 这个配置项是为了兼容旧状态文件，不作为"要不要回应"的开关。
   *   真正的判据是 danmakuChatEnabled()：弹幕开着(local/full) ⇒ 有回应。 */
  chatViaDanmaku = Boolean(on)
  /* ⚠️ 旧配置/旧按钮不能绕过弹幕总开关：off 时只记配置，不点亮局域层。 */
  if (chatViaDanmaku && danmakuMode !== 'off' && danmakuEl.style.display === 'none') {
    danmakuEl.style.display = 'block'
    buildPool()
    startDanmakuPump()
  }
  state.cfg = state.cfg || {}
  state.cfg.chatViaDanmaku = chatViaDanmaku
  /* 🔴 2026-10-26：以前这个开关**只存在页面内存里**，从没进过配置 ⇒
   *   20 秒后被状态文件回灌顶掉 ⇒ 主人看到"点了没反应"。
   *   现在它是真配置项（petChatViaDanmaku），走 cmdWrite 落到 DSH。
   *   也要进静默期：不然状态回灌会把刚开的又按回去（跟弹幕三态同一个坑）。 */
  localChangedAt.chatViaDanmaku = Date.now()
  cmdWrite({ chatViaDanmaku: chatViaDanmaku })
  bubble(chatViaDanmaku ? '弹幕聊天模式开了 —— 鱼用弹幕回你 (๑•̀ㅂ•́)و✧' : '弹幕聊天模式关了', 3500, PRIO.hint)
  return chatViaDanmaku
}

/* 老的本地小脑（降级用；接口不通时才有机会跑） */
function chatBrain(text) {
  const p = state.persona
  if (/你是谁|名字/.test(text)) {
    return p === 'entp' ? '本鱼是本鱼，这条桌面归本鱼管。记住了？'
      : p === 'istj' ? (PERSONAS.istj.name + '。职责：环境维护与提醒。')
      : p === 'esfp' ? '我是你的小鱼呀！！最可爱的那种！'
      : '我是主人的小鱼呀～一直在这里陪着你'
  }
  if (/在吗|在不在/.test(text)) return p === 'entp' ? '本鱼在。说事。' : p === 'istj' ? '在。请讲。' : p === 'esfp' ? '在在在！！' : '在哦～我在听'
  if (/吃|饿|饭/.test(text)) return p === 'entp' ? '提吃的？识相。右键本鱼选「喂饭」' : p === 'istj' ? '补给需求已记录。操作：右键 - 喂饭。' : p === 'esfp' ? '干饭！！右键喂我！！' : '想吃大白饭了…右键我选「喂饭」就好哦～'
  /* ⭐ 2026-11-20 主人：「算力跟token也应该换成是白饭」——她的工钱就是大白饭。 */
  if (/token|算力/i.test(text)) return p === 'entp' ? '我亲爱的主人，本鱼要一大堆上好的大白饭，最后你帮本鱼总结这个视频' : '主人对我好我就开心啦，大白饭什么的…多来点也行(小声)'
  return pick(P('chat_fallback'))
}
/* 聊天 v2（主人验收重设计）：台词条在脚下，回复冒进头顶泡泡逐字打出。
   不再有面板遮人/抢拖动——台词条是 #pet 的子元素，她走到哪跟到哪，
   拖她=拖 #pet 整体（台词条一起走），点输入框=光标进框，互不打架。 */
function chatAdd(text, who) {
  chatLogInsert(text, who)
}
function chatLogInsert(text, who) {
  // 保留最近 6 条到泡泡上方的小字幕区？不需要——回复全走泡泡逐字。
  // 这里仅做输入回显（台词条上方一行小字）
  return text
}
function chatToggle() {
  const bar = $('talkbar')
  state.chatOpen = !state.chatOpen
  bar.classList.toggle('on', state.chatOpen)
  // 按钮条往上让一格，不和输入框抢位置
  document.body.classList.toggle('talking', state.chatOpen)
  /* 🔴🔴🔴 2026-11-10 主人：「点小鱼只能打英文，打不了中文，必须点一下 DSH」
   *
   * ## 为什么必须先点 DSH
   *   桌宠窗口平时带着 `WS_EX_NOACTIVATE`（点击她不该抢焦点、不该跳层级）。
   *   这个样式有个副作用：**用户点输入框时，Windows 不会给窗口一次"正常激活"** ——
   *   窗口是被页面事后喊 `pet:focus` 程序化激活的。
   *   Chromium（WebView2）判断"能不能开输入法"看的是**正常的激活流程**；
   *   程序化激活时它认为窗口没真正被激活 ⇒ 输入法不组字 ⇒ 只能打英文。
   *   先点一下 DSH，相当于让系统先走一遍"正常切前台"，
   *   之后再点输入框就"碰巧"能用了 —— 这就是主人观察到的现象。
   *
   * ## 修法
   *   聊天框是**用户主动要打字**的状态，这时候窗口本来就该可激活。
   *   ⇒ 打开聊天框 ⇒ 告诉宿主摘掉 NOACTIVATE（之后点击输入框就是一次正常激活）；
   *     关闭聊天框 ⇒ 再装回去（平时点她依旧不抢焦点、不闪）。
   *   ⚠️ 不能常开：常开会让"点她"也把窗口抬到最上层，压过鲸鱼层，她会一闪一闪。 */
  try {
    if (hasHost) window.chrome.webview.postMessage(state.chatOpen ? 'pet:chat:open' : 'pet:chat:close')
  } catch { }
  if (state.chatOpen) {
    bubble(pick(P('chat_greet')), 5000, PRIO.say)
    autoGrow()
    chatInput.focus()
    requestFocus()          // 🔴 关键：分层窗要靠宿主 Activate 才拿得到键盘焦点
  } else {
    chatInput.blur()
    try { if (hasHost) window.chrome.webview.postMessage('pet:blur') } catch { }
  }
}

/** ⭐ 2026-11-09 P1：静默打开聊天框（不塞 chat_greet，避免盖掉她的引导台词）。 */
function openChatBarSilent() {
  if (state.chatOpen) return
  const bar = $('talkbar')
  if (!bar) return
  state.chatOpen = true
  bar.classList.add('on')
  document.body.classList.add('talking')
  /* ⭐ 2026-11-10：跟 chatToggle 同一个理由 —— 打字状态下窗口必须可正常激活，
     否则输入法不组字（详见 chatToggle 的注释）。 */
  try { if (hasHost) window.chrome.webview.postMessage('pet:chat:open') } catch { }
  try { autoGrow() } catch { }
  try { chatInput.focus() } catch { }
  try { requestFocus() } catch { }
}
/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐ 逐字冒字 + **嘴型由"正在打的字"驱动**（2026-10-26 重做）
   ──────────────────────────────────────────────────────────────────────
   主人原话：「我跟宠物文本框对话，不仅回复有问题，而且嘴型对不上」

   ## 嘴型为什么对不上（真因，不是嘴型代码坏）
   旧实现里有两个独立的"张嘴"来源，**互不知道对方**：
     ① 假口型：`if (talkOn) talkTgt = Math.random() < .25 ? .04 : .25+Math.random()*.75`
        —— **纯随机**。文字逐字往外冒，嘴在随机开合，两者毫无关系。
     ② 真口型：音频 RMS 驱动。但入口是 `if (voiceOn && audioCtx && analyser)`，
        而主人的 `petVoice: false` ⇒ **这条永远进不去**。
   ⇒ 所以实际看到的永远是 ①：文字在走、嘴在乱动。当然对不上。

   ## 新做法：让"正在打的这个字"直接决定嘴张多大
     · 每冒出一个字 ⇒ 张嘴（幅度按字随机一点点，避免机械感）
     · 每到一个气口（标点 / 空格 / 换行）⇒ 闭嘴一小拍（真实说话的停顿）
     · 逐字结束 ⇒ 嘴合上
   好处：**文字和嘴天然同一个时钟**，不需要声音、不依赖语音开关。
   ⚠️ 语音开着的时候仍然走音频 RMS（那更准），这里是"没声音时也不许乱动"的兜底。
   ══════════════════════════════════════════════════════════════════════ */
/** 标点/空白 = 说话的气口（这几种字符的"下一拍"要把嘴合上） */
const MOUTH_PAUSE_RE = /[。！？!?，,、；;：:…\s\n]/

/** 冒出一个字时把嘴带动一下。由 bubbleType 调用，别在别处直接调。 */
function mouthFromChar(ch) {
  /* ⭐ 2026-11-14 修「点击她，有声音但嘴巴不动」：
     以前 `if (voiceOn) return` 把逐字这层完全关掉，只留音频 RMS。
     RMS 一旦读不到（AudioContext suspended / 解码路径异常 / 设备切换），
     就是**声音在响、嘴一动不动**。
     ⇒ 逐字驱动永远保留（它是兜底假口型）；RMS 有值时用 Math.max 盖过它。 */
  if (MOUTH_PAUSE_RE.test(ch)) {
    // 气口：合嘴一拍（用 talkHold 压住随机张嘴，见 frame 里那段）
    mouthHoldUntil = Date.now() + 90
    talkTgt = 0
    return
  }
  // 正常字符：张嘴。幅度带一点随机，像真人每个字口型不一样
  mouthHoldUntil = 0
  talkTgt = 0.35 + Math.random() * 0.5
}

/* 逐字冒字：她说话的唯一通道（回话 / 日记 / 弹幕聊天都走它） */
function bubbleType(text, speed) {
  const raw = String(text || '')
  /* ⭐⭐ 2026-11-10 超长文本：先分段，剩下的塞进队列逐段念。
     ⚠️ 必须在"正在逐字 ⇒ 排队"那条**之前**判 —— 否则超长文本会整段进队列，
        出来还是一整段，等于没分。
     ⚠️ 这里**不做递归调用**：
        ① 递归会让"bubbleType 只能有 3 处调用"的守护断言失效；
        ② 递归会把队列顺序绕晕。直接取第一段往下走，最干净。 */
  const segs = splitBubbleText(raw)
  const s = segs.length ? segs[0] : raw
  if (segs.length) {
    try { window.__petLog && window.__petLog(`超长文本 ${raw.length} 字 -> 分 ${segs.length} 段念（每段 ≤${BUBBLE_SEG_MAX}）`) } catch { }
    /* 倒序 unshift ⇒ 队列里顺序正确（第 2 段在前、最后一段在后） */
    for (let k = segs.length - 1; k >= 1; k--) {
      speakQueue.unshift({ text: segs[k], speed, noVoiceWait: true })
    }
    /* 队列上限：超长文本可能切出十几段，旧的 4 条限制会丢段 */
    while (speakQueue.length > 24) speakQueue.pop()
  }
  try { window.__petLog && window.__petLog(`bubbleType enter len=${s.length} prevPrio=${bubblePrio} typing=${bubbleTyping}`) } catch { }
  /* 🔴🔴 2026-10-26 真机抓到（主人：「第二句没反应」）——
   *
   *   日志证据：
   *     第一句  sayIt: 这样呀…      bubbleType prevPrio=2 typing=false
   *     第二句  sayIt: 主人说什么都好 bubbleType prevPrio=3 typing=true   ← 打断第一句
   *
   *   两句都进了 bubbleType，后端也都回了（实测 13-55ms）。
   *   问题在**第二句无条件抢走气泡**：第一句才冒了 4 个字就被清掉重写，
   *   主人看到的是"话没说完就没了、新的也没看清" ⇒ 描述成"第二句没反应"。
   *
   *   ⇒ 现在：她正在逐字说的时候，**新的一句排队等它说完**（不打断）。
   *     这才是"跟人说话"——人不会一句话说到一半被另一句盖掉。 */
  if (bubbleTyping) {
    if (speakQueue.length >= 4) speakQueue.shift()      // 太多就丢最旧的（别无限堆）
    speakQueue.push({ text: s, speed })
    try { window.__petLog && window.__petLog(`bubbleType busy -> 排队等上一句说完（队列 ${speakQueue.length}）`) } catch { }
    return
  }
  /* 🔴 2026-10-26 保险：万一 bubbleTyping 是因为别的路径卡住没复位，
   *   这里会把它捞回来（不然她**永远**只会排队，永远念不出来）。 */
  if (bubbleTyping && !bubbleTimer) {
    bubbleTyping = false
    try { window.__petLog && window.__petLog('bubbleType 救回卡住的 typing（没有计时器在跑）') } catch { }
  }
  if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null }
  if (bubbleFadeTimer) { clearTimeout(bubbleFadeTimer); bubbleFadeTimer = null }
  bubbleEl.classList.remove('bb-out')
  bubbleEl.style.display = 'block'
  bubbleEl.classList.remove('is-activity')     // 逐字的是"她在说话"，不是状态底噪
  bubbleEl.textContent = ''
  syncBubbleTail(true)
  bubblePrio = PRIO.say
  bubbleTyping = true
  let i = 0
  const step = () => {
    i++
    bubbleEl.textContent = s.slice(0, i)
    mouthFromChar(s.charAt(i - 1))             // ⭐ 嘴跟着这个字动
    /* ⭐ 2026-11-10：每 6 个字重算一次高度 —— 长句边冒边长，
       必须在长到窗口外**之前**就把上限压住（每字都算太费，6 字一算够跟手）。 */
    if (i % 6 === 1) layoutBubble()
    if (i < s.length) {
      bubbleTimer = setTimeout(step, speed || 45)
    } else {
      bubbleTyping = false
      talkTgt = 0                              // 说完了，嘴合上
      mouthHoldUntil = 0
      /* ⭐⭐ 2026-10-27 主人：「评论的时候要她说完才放」
         + 后来补的：「小鱼没有念完自己的话，观众的评论就消失了」

         ## 🔴🔴🔴 真因（这一版才找对）
           原来放走挂在**逐字冒完**这一拍。可"说完"在主人眼里是
           **语音放完**，不是字冒完：
             · 逐字 45ms×30 字 ≈ 1.4 秒就冒完了
             · 语音还在排队合成、还要放 6 秒
           ⇒ 评论在 1.4 秒就飞走了，声音还在响 —— 主人看到的就是
             「没念完自己的话，评论就消失了」。
           ⚠️ 我上一版把"说完才放"理解成"字冒完"，是理解错了。

         ## 现在的判据：**语音也放完**才算说完
           逐字冒完 ⇒ 先看语音：
             · 语音关着（voiceOn=false）⇒ 没有语音可等 ⇒ 立刻放
             · 语音开着、还在放 / 还排着 ⇒ **等它放完再放**（每 300ms 看一次）
             · 30 秒上限（音频卡死不能永远钉着）
           ⇒ 这才是主人要的"念完之后再走"。 */
      if (pendingPinSay && pendingPinSay === s) {
        pendingPinSay = ''
        if (pinVoiceTimer) { clearTimeout(pinVoiceTimer); pinVoiceTimer = null }
        const typedAt = Date.now()
        /** 语音也放完了吗？⇒ 才算"她真的说完了" */
        const finishPin = () => {
          if (!voiceOn) { try { releasePin('她答完这条评论（无语音）') } catch { } ; return }
          // 语音卡死 / 超时 ⇒ 别永远钉着
          if (Date.now() - typedAt > 30_000) { try { releasePin('她答完这条评论（语音超时）') } catch { } ; return }
          if (voiceBusy || voiceQueue.length) {
            if (pinVoiceTimer) clearTimeout(pinVoiceTimer)
            pinVoiceTimer = setTimeout(finishPin, 300)
            return
          }
          try { releasePin('她答完这条评论（语音也放完了）') } catch { }
        }
        finishPin()
      }
      /* 🔴🔴 2026-10-27 主人：「两个字幕模式里的语音没念完之前气泡不要变」
         真因：这里写死「6 秒后把气泡藏起来」——**完全不管语音**。
         一条 30 字的话：逐字 45ms×30 ≈ 1.4 秒就冒完了，
         可语音可能 3 秒后才开始放、还要放 6 秒 ⇒ 气泡早没了、声音还在响。

         ⚠️⚠️ 我第一版修这里时**又引入了新 bug**（主人接着报：
            「小鱼的气泡什么时候切换，也有问题」）：
            我把"接下一句排队的话"和"藏气泡"两件事**都塞进 6 秒后的定时器**里，
            于是**连着说两句话之间会硬等 6 秒** —— 原来是有货立刻接（320ms）。
            ⇒ 主人看到的就是"上一句说完了，气泡杵在那儿，半天不换下一句"。

         ✅ 现在分**两段**，各管各的：
           ① **立刻**判：有没有排队的话？语音放完了吗？放完就立刻接下一句（320ms），
              不等 6 秒。（跟原来一样快）
              语音还没放完 ⇒ 每 400ms 探一次，放完立刻接。
           ② 没有排队的话 ⇒ 才走"藏气泡"那一段：同样等语音放完再藏。
         ⚠️ 30 秒上限：音频卡死（onended 不来）不能永远挂着。 */
      const saidAt = Date.now()

      /** 语音放完了吗？（没开语音 ⇒ 恒 true；卡死超 30 秒 ⇒ 也当放完了） */
      const voiceQuiet = () => {
        if (!voiceOn) return true
        if (Date.now() - saidAt > 30_000) return true
        return !voiceBusy && !voiceQueue.length
      }

      /** ① 有排队的话 ⇒ 等语音放完就**立刻**接下一句（不是等 6 秒）
       *  ⭐ 2026-11-10：分段续播的项带 `noVoiceWait` —— 超长文本的语音由 TTS
       *     管线自己切段念（比气泡慢得多），气泡若等它，会卡在第一段十几秒。
       *     ⇒ 带这个标记就**不等语音**，320ms 直接接下一段，字始终在屏幕上。 */
      const speakNextIfAny = () => {
        if (!speakQueue.length) return false
        const peek = speakQueue[0]
        const skipVoice = !!(peek && peek.noVoiceWait)
        if (!skipVoice && !voiceQuiet()) { bubbleTimer = setTimeout(speakNextIfAny, 400); return true }
        const next = speakQueue.shift()
        try { window.__petLog && window.__petLog(`上一句说完（含语音），接着念队列里那句（剩 ${speakQueue.length}）`) } catch { }
        bubbleTimer = setTimeout(() => {
          try { bubbleType(next.text, next.speed) } catch { /* 下一句失败不影响 */ }
        }, 320)
        return true
      }

      /** ② 没有排队的话 ⇒ 语音放完后再停 800ms（余韵）再淡出。
       *
       *  🔴🔴 2026-11-10 主人：「气泡…什么时候出现什么时候消失」
       *     原来是 6000ms（硬等 6 秒）。问题：
       *       · 语音关着 ⇒ 一句话说完还杵 6 秒，像卡住了
       *       · 语音开着 ⇒ 6 秒里靠 400ms 轮询等语音，两套逻辑混着，说不清
       *     ⇒ 现在：**语音放完 → 再停 BUBBLE_LINGER_MS(800ms) → 淡出**
       *       这 800ms 是"余韵"：人说完话不会立刻消失，会停一下再走。
       *       30 秒硬上限保留（音频卡死不能永远挂着）。
       *     ⚠️ 有排队的话仍然走 ①（320ms 立刻接），这段完全不参与 ——
       *        否则会重演"连着说两句之间硬等"的老 bug。 */
      const hideWhenQuiet = () => {
        if (!voiceQuiet()) { bubbleTimer = setTimeout(hideWhenQuiet, 400); return }
        // 这期间又有人往队列里塞了话 ⇒ 回到 ①
        if (speakQueue.length) { speakNextIfAny(); return }
        /* 余韵：再停 800ms，给主人读完最后一眼的时间 */
        bubbleTimer = setTimeout(() => {
          // 余韵期间又来话了 ⇒ 别藏（否则新话刚出就被这次藏掉）
          if (speakQueue.length) { speakNextIfAny(); return }
          hideBubbleSoft()
          resumeActivity()                     // ⭐ 说完之后，把"她在干嘛"接回来
        }, BUBBLE_LINGER_MS)
      }

      /* ⚠️ 先跑 ①：有排队的话就**立刻**接，别等 ——
         这是原来就有的行为，我上一版把它挪进延时后 ⇒ 主人报"气泡切换有问题"。 */
      if (!speakNextIfAny()) {
        bubbleTimer = setTimeout(hideWhenQuiet, BUBBLE_LINGER_MS)
      }
    }
  }
  step()
}
/* ══════════════════════════════════════════════════════════════
   文本框（主人 2026-10-25：「文本输入框点击之后，依旧没跟你对话」+
     「文本框输入多了也有问题」）
   ──────────────────────────────────────────────────────────────
   两个问题两套解法：
   ① 点进去打不了字 ⇒ **分层透明窗默认拿不到键盘焦点**（宿主 ShowActivated=false 时代
      干脆是 WS_EX_NOACTIVATE）。解法：一聚焦就喊宿主 `pet:focus` 主动 Activate()。
   ② 输入多了挤爆 ⇒ 换成 textarea + 按内容自动长高（最多 4 行 60px，再多内部滚动）。
   ══════════════════════════════════════════════════════════════ */
const chatSendBtn = $('chat-send')

/** textarea 按内容自适应高度。
 *
 * 🔴🔴 2026-10-25 晚 主人：「宠物下面的对话框要固定位置不要因为点击对话框就自动弹上去了，
 *    该变的是文本输出框，应该弹在下面」+「文本框只能输入三行就不变化了」
 *
 * 旧版有两个病，都在这个函数和 CSS 里：
 *   ① 上限写成 60px —— 13px 字号 / 19px 行高下只够 **3 行**，
 *      第 4 行开始内部滚（主人说的"只能输入三行就变化了"）。
 *   ② #talkbar 是 align-items:flex-end 的绝对定位块，这里改 style.height 时
 *      底边不动、**顶边往上蹿** ⇒ 视觉上"点一下框就弹上去"，
 *      还会盖到她身上（因为那条缝只有 34px）。
 *
 * 现在：
 *   · 上限跟 CSS 的 max-height 保持一致（96px ≈ 5 行），读 CSS 变量而不是写死，
 *     以后改样式不会两边打架；
 *   · #talkbar 贴缝底（bottom:6px）+ flex-direction:column，
 *     所以长高时**只会往上长，底座和按钮条都不动**；
 *   · 高度只改 textarea 自己，**不碰窗口、不碰她、不碰按钮条**。
 *   ⚠️ scrollHeight 在 max-height 生效后会等于 max-height，所以先归位 'auto'
 *      再读，否则永远量到上限。
 */
function autoGrow() {
  const cs = getComputedStyle(chatInput)
  const maxH = parseFloat(cs.maxHeight) || 96
  const minH = parseFloat(cs.minHeight) || 34
  // ⚠️ 必须先归位再量，否则 max-height 生效后 scrollHeight 永远等于上限。
  chatInput.style.height = 'auto'
  // 🔴 2026-10-25 探针实测：在 flex 容器里 scrollHeight 会被压缩成 34（永远不长）。
  //    CSS 已把 textarea 改成 display:block，这里读到的才是真实内容高。
  //    再兜一层：scrollHeight 若小于 minH，用 minH（空内容时 scrollHeight 可能偏小）。
  const need = Math.max(chatInput.scrollHeight, minH)
  const target = Math.min(need, maxH)
  chatInput.style.height = target + 'px'
  // 到顶之后内部滚，不涨高度（主人要的是"能多行"，不是"无限长"）
  chatInput.style.overflowY = need > maxH ? 'auto' : 'hidden'
}

/** 请求键盘焦点（分层窗必须让宿主 Activate 才行）。
 *  🔴 2026-10-25 防死循环：宿主 Activate 后可能让输入框**再次触发 focus**，
 *    而 focus 又发 pet:focus ⇒ 每秒几十次互相唤醒（实测刷满日志）。
 *    加最小间隔 + 只在"还没拿到焦点"时发。 */
let lastFocusReqAt = 0
let lastFocusAt = 0            // ⭐ v0.5.32：本地 focus 时间戳（自愈窗口判定用）
function requestFocus() {
  const now = Date.now()
  if (now - lastFocusReqAt < 800) return   // 800ms 内不重复发
  lastFocusReqAt = now
  lastFocusAt = now
  try { if (hasHost) window.chrome.webview.postMessage('pet:focus') } catch { }
}

chatInput.addEventListener('focus', requestFocus)
chatInput.addEventListener('input', autoGrow)
// 已经拿到焦点就不必再请求（避免 Activate ↔ focus 互相触发）
// ⭐ v0.5.25：失焦要告诉宿主恢复 NOACTIVATE（点击她不再抬层级）——
//  不然打完字/点别处之后，窗口一直处于"可激活"状态，小小鱼又开始闪。
/* 🔴 v0.5.31 修复"打字没反应"：宿主激活链里的 Wv.Focus() 会把 DOM 焦点从输入框
 *  抖掉 ⇒ blur 5ms 内就到 ⇒ 宿主恢复 NOACTIVATE、键盘进不来。
 * 🔴 v0.5.32 收敛（主人实测：聊天框没收起挡住了点击/拖动小鱼）：
 *  自愈**只允许发生在 focus 后 400ms 内**（激活抖动窗口）——这之外的所有 blur
 *  （Esc 收起、点身体、点别处）一律照旧上报 pet:blur。否则任何收起动作都会
 *  被自愈抢回焦点，聊天框永远关不上。 */
chatInput.addEventListener('blur', () => {
  const healing = Date.now() - lastFocusAt < 400 && document.hasFocus()
  if (!healing) {
    lastFocusReqAt = 0
    try { if (hasHost) window.chrome.webview.postMessage('pet:blur') } catch { }
    return
  }
  setTimeout(() => {
    if (document.hasFocus()) {
      try { chatInput.focus({ preventScroll: true }) } catch { try { chatInput.focus() } catch { } }
      return
    }
    lastFocusReqAt = 0
    try { if (hasHost) window.chrome.webview.postMessage('pet:blur') } catch { }
  }, 60)
})

function sendChat() {
  /* ⭐（B5）聊天管线是全局会话 —— 搭档窗口发消息会算到主宠头上，当场说明并拦下。 */
  if (petInstance === 'partner') {
    try { bubble('聊天要在主宠那边说～（我是搭档）', 3000, PRIO.hint) } catch { }
    return
  }
  const t = String(chatInput.value || '').replace(/\s+$/, '')
  if (!t.trim()) return
  /* 🔴 2026-10-26：原来这里先 `chatInput.value = ''` 再 chatSend()。
   *   一旦 chatSend 因为"忙"直接 return（旧行为），**主人的字已经没了**。
   *   现在 chatSend 保证不丢（排队），但清空仍然要放在"确认接住了"之后 ——
   *   万一将来又加什么前置判断，字也不会凭空消失。 */
  const sent = chatSend(t.trim())
  chatInput.value = ''
  autoGrow()
  return sent
}
/* 🔴🔴 2026-11-10 事故：我改 index.html 的版本号时把文件写坏了
   （中文变乱码、chat-input 那个节点没了），于是这里 `chatInput.addEventListener`
   抛 TypeError ⇒ **整个 pet.js 从这一行往后全不执行** ⇒
   `__petBooted` 没置位、`__petSay`/`__petCtxMenu` 全都不存在、菜单也点不开。
   从外面看就是"她还站在那儿，但什么都点不动" —— 非常难查（trace 里只有一行
   `act: "undefined"`）。
   ⇒ 以后每个"必须有"的节点都先判空：缺了只是**这一个功能**没有，
      绝不让整份脚本死在半路。缺节点本身也要留痕（trace 里能看见）。 */
const _mustEl = (id) => {
  const el = $(id)
  if (!el) {
    try { window.__petLog && window.__petLog('缺节点 #' + id + '（页面结构不对？这个功能会失效，但脚本继续跑）') } catch { }
  }
  return el
}
if (chatSendBtn) chatSendBtn.addEventListener('click', sendChat)
const chatMicBtn = _mustEl('chat-mic')
if (chatMicBtn) chatMicBtn.addEventListener('click', () => {
  if (voiceCallActive) voiceCallHangup()
  else voiceCallStart()
})
if (chatInput) chatInput.addEventListener('keydown', (e) => {
  // Enter 发送；Shift+Enter 换行（多行输入必须留这个口，否则写不了长句）
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    sendChat()
  }
  if (e.key === 'Escape') { chatInput.blur(); try { if (hasHost) window.chrome.webview.postMessage('pet:blur') } catch { } }
})

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 2026-11-09 P4：右键 → 自绘 HTML 玻璃菜单
   ──────────────────────────────────────────────────────────────────────
   旧：WebView2 里 postMessage('pet:menu') → PetHost 弹 TrackPopupMenuEx
       （系统原生菜单，长条平铺、没有设计感）。
   新：PetHost 只做转发：右键把坐标 PostWebMessageAsString('pet:ctxmenu:x,y')
       回页面（petNativeMenu=true 时才走旧原生菜单兜底，默认 false）；
       页面画 #pet-ctxmenu，点击项把动作名回传 PetHost → SendAct → doAction。
   🔴 2026-11-09 整改（主人拍板）：
     · 删掉「换衣服」「设置」「语音」「按钮条」——设置型入口只在面板出现一次；
     · 保留动作：说话 / 摸摸 / 日记 / 去休息 / 退出；
     · 保留选择型二级菜单：表情 / 弹幕 / 字幕 / 人格（不是重复开关）。
   ══════════════════════════════════════════════════════════════════════ */
const CTX_MENU_ITEMS = [
  { act: 'chat', icon: '💬', label: '跟她说话' },
  { act: 'pat', icon: '🤚', label: '摸摸她' },
  { act: 'diary', icon: '📖', label: '今天的日记' },
  {
    label: '表情', icon: '🎭', dynamic: 'expressions', sub: [
      { act: 'expr-random', icon: '🎲', label: '随机来一个' },
    ],
  },
  {
    label: '弹幕', icon: '📺', sub: [
      { act: 'danmaku-full', icon: '🖥', label: '全屏弹幕' },
      { act: 'danmaku-local', icon: '📺', label: '局域弹幕' },
      { act: 'danmaku-off', icon: '📴', label: '关掉弹幕' },
      /* ⭐ 2026-11-11：预设弹幕恢复（调试用），保留开关方便随时对照。 */
      { act: 'danmaku-preset-off', icon: '🔇', label: '关闭预设弹幕（只飘联动）' },
      { act: 'danmaku-preset-on', icon: '🔊', label: '恢复预设弹幕' },
    ],
  },
  /* ⭐ 2026-11-11：右键不再放「字幕」二级 —— 面板里已有「字幕模式」，
     两个入口重复，主人只要一个。 */
  {
    label: '人格', icon: '🧬', dynamic: 'personas', sub: [
      { act: 'persona-infp', icon: '🌱', label: 'INFP · 治愈小鱼' },
      { act: 'persona-entp', icon: '🐡', label: 'ENTP · 毒舌本鱼' },
      { act: 'persona-esfp', icon: '⚡', label: 'ESFP · 元气小鱼' },
      { act: 'persona-istj', icon: '🔧', label: 'ISTJ · 维修工小鱼' },
      { act: 'persona-estj', icon: '⚖️', label: 'ESTJ · 法官小鱼' },
      { act: 'persona-custom', icon: '🪄', label: '自定义小鱼' },
    ],
  },
  { act: 'hide', icon: '🌙', label: '隐藏' },
  { act: 'quit', icon: '🚪', label: '退出（结束本次陪伴）' },
]
const CTX_MOOD_META = {
  neutral: ['😐', '平静'], warm: ['😊', '暖洋洋的'], excited: ['🤩', '兴奋'],
  calm: ['😌', '安静'], scared: ['😨', '害怕'], sad: ['😢', '难过'],
  nervous: ['😰', '紧张'], sweet: ['🥰', '甜甜的'], moody: ['😑', '闷闷的'],
  playful: ['😜', '想玩'], tired: ['😪', '有点累'], worried: ['😟', '担心'],
  proud: ['😤', '得意'], hungry: ['🤤', '饿了'], sleepy: ['😴', '困了'],
}
let ctxMenuEl = null
let ctxMenuOpen = false
let ctxMenuRequestTimer = 0

function ctxMoodNow() {
  let label = 'neutral'
  try {
    const j = stateRead && stateRead()
    label = String((j && j.mood && j.mood.label)
      || (j && j.heart && j.heart.mood && j.heart.mood.label) || 'neutral')
  } catch { }
  return CTX_MOOD_META[label] || ['🙂', label || '平静']
}

/** 造一条菜单项（顶层或二级共用）。
 *  ⭐ 2026-11-10：二级项不再放进 `.ctx-sub`（内联展开会把主菜单撑高），
 *  而是塞进独立浮层 `#pet-ctxsub`。这里加 `sub` 参数只是为了知道
 *  "这条属于哪个父项"（点完要关哪个浮层）。 */
function makeCtxItem(item, owner) {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'ctx-item' + (item.sub ? ' has-sub' : '')
  b.setAttribute('role', 'menuitem')
  if (item.act) b.dataset.act = item.act
  if (item.sub) {
    b.setAttribute('aria-haspopup', 'true')
    b.setAttribute('aria-expanded', 'false')
  }
  if (owner) b.dataset.subOwner = String(owner)
  const ic = document.createElement('span')
  ic.className = 'ico'
  ic.textContent = item.icon || '·'
  const tx = document.createElement('span')
  tx.textContent = item.label || ''
  b.appendChild(ic); b.appendChild(tx)
  return b
}

/* ⭐ 2026-11-10：人格二级菜单动态重建（内置 5 个 + 自定义角色）。
 *   数据来源：状态文件里的 j.personas（后端 /state 的 personas 字段）。
 *   ⚠️ 没有 j.personas 时（老后端/接口没通）退回写死那 6 项 —— 菜单绝不能空。 */
function rebuildPersonaSub(sub) {
  if (!sub) return
  while (sub.firstChild) sub.removeChild(sub.firstChild)
  let list = []
  try {
    const j = stateRead && stateRead()
    if (j && Array.isArray(j.personas)) list = j.personas
  } catch { }
  const ICON = { infp: '🌱', entp: '🐡', esfp: '⚡', istj: '🔧', estj: '⚖️', custom: '🪄' }
  const rows = list.length
    ? list.map((p) => ({
      act: 'persona-' + p.id,
      icon: ICON[p.id] || (p.custom ? '🪄' : '🎭'),
      label: String(p.name || p.id),
    }))
    : (CTX_MENU_ITEMS.find((x) => x.dynamic === 'personas') || {}).sub || []
  rows.forEach((si) => {
    if (si.sep) {
      const sp = document.createElement('div')
      sp.className = 'ctx-sep'
      sub.appendChild(sp)
    } else {
      sub.appendChild(makeCtxItem(si))
    }
  })
}

/** 重建「表情」二级：当前人格换过之后，菜单也要用新那一套，不能停留在旧列表。 */
function rebuildExpressionSub(sub) {
  if (!sub) return
  while (sub.firstChild) sub.removeChild(sub.firstChild)
  const item = CTX_MENU_ITEMS.find((x) => x.dynamic === 'expressions')
  const base = (item && Array.isArray(item.sub)) ? item.sub : [{ act: 'expr-random', icon: '🎲', label: '随机来一个' }]
  let extra = []
  try {
    const list = window.__petExpressions && window.__petExpressions()
    if (Array.isArray(list)) extra = list
  } catch { }
  base.concat(extra.map((e) => ({
    act: 'expr-' + e.name, icon: '✨', label: String(e.label || e.name || ''),
  }))).forEach((si) => {
    if (si.sep) {
      const sp = document.createElement('div')
      sp.className = 'ctx-sep'
      sub.appendChild(sp)
    } else {
      sub.appendChild(makeCtxItem(si))
    }
  })
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐⭐ 2026-11-10 二级菜单改成「侧边飞出」（主人：「二级菜单是需要点击才出现，
   而且把本来的面板撑大了，不好看，重新设计」）
   ──────────────────────────────────────────────────────────────────────
   ## 旧版的病（不只是"不好看"）
     `.ctx-sub { display:none } → .open { display:block }` 把二级**塞进主菜单内部**：
       · 点「弹幕」⇒ 主菜单从 465px 撑到 700+px，位置和尺寸都跳一下；
       · 靠近窗口底部展开时，二级项被 max-height 裁掉、**点不到**；
       · 每次展开都要重算主菜单矩形上报宿主（撑高 ⇒ 命中区变 ⇒ 慢且易漏）。
   ## 现在
     · 主菜单高度**恒定**（二级完全不参与它的布局）；
     · 二级是独立浮层 `#pet-ctxsub`（position:fixed），从父项**旁边**浮出；
     · 右边放不下就翻到左边（加 .flip-x，尖角跟着翻）；
     · 垂直对齐父项顶边，然后夹进视口；
     · 点父项 = 开/关；点**另一个**有子项的父项 = 直接切换（不关主菜单）；
     · 点二级项 = 执行 + 全部关闭；点外部/Esc/滚轮 = 全部关闭。
   ## ⚠️ 命中区必须一起报
     浮层飞出主菜单矩形之外 ⇒ 宿主会把它判成透明留白、点击穿到桌面。
     所以 `reportCtxMenuRect()` 现在报的是**主菜单 ∪ 浮层**的并集。
   ══════════════════════════════════════════════════════════════════════ */
let ctxSubEl = null
let ctxSubOwner = null          // 当前展开的父项（button 元素）
let ctxSubCloseTimer = 0        // 收起延迟（防"划过就闪"）
const CTX_SUB_GAP = 6           // 浮层与主菜单之间的间距
const CTX_MENU_W = 242          // 一级菜单固定宽（视觉一致）
const CTX_SUB_W = 205           // 二级菜单固定宽（视觉一致）
const CTX_SUB_CLOSE_MS = 140    // 收起延迟

/** 拿到（必要时创建）二级浮层。 */
function ensureCtxSub() {
  if (ctxSubEl) return ctxSubEl
  const el = document.createElement('div')
  el.id = 'pet-ctxsub'
  el.setAttribute('role', 'menu')
  el.setAttribute('aria-label', '小鱼菜单二级')
  /* 点击路由：浮层里的项跟主菜单共用一套 data-act 逻辑 */
  el.addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target.closest('.ctx-item') : null
    if (!t) return
    e.stopPropagation()
    const act = String(t.dataset.act || '')
    if (!act) return
    /* ⭐⭐ 2026-11-10 主人：「右键之后的弹幕选项不要一点一下就结束啊」
     *
     * 原来这里**第一句就是 closeCtxMenu()**，点任意一项整个菜单都关掉。
     * 想连点「局域弹幕 → 恢复预设 → 关闭预设」得右键三次 —— 这不是"好用"。
     *
     * 现在：**选择型**的项（弹幕/字幕/人格/表情）点完**不关**，菜单留着，
     * 可以连着调好几个；只有"动作型"的项（说话/摸摸/日记/去休息/退出）才关。
     * 点菜单外面 / 按 Esc 仍然会关。 */
    const STICKY = /^(danmaku-|persona-|expr-)/
    fireCtxMenuAction(act)
    if (STICKY.test(act)) {
      try { refreshCtxMenuState(el) } catch { }
    } else {
      closeCtxMenu()
    }
  })
  /* 鼠标在浮层里 ⇒ 取消"即将收起"（防止从父项移向浮层途中被收掉） */
  el.addEventListener('pointerenter', () => { if (ctxSubCloseTimer) { clearTimeout(ctxSubCloseTimer); ctxSubCloseTimer = 0 } })
  document.body.appendChild(el)
  ctxSubEl = el
  return el
}

/** 把某一项的二级内容画进浮层。 */
function fillCtxSub(parentBtn, item) {
  const el = ensureCtxSub()
  while (el.firstChild) el.removeChild(el.firstChild)
  const owner = String(parentBtn.dataset.act || parentBtn.textContent || '')
  /* ⭐ 2026-11-10：**返回行**。
     窗口只有 520 宽，主菜单 235 + 浮层 196 并排放不下 ⇒ 浮层会"替换"主菜单
     （.is-replace，主菜单淡出）。替换掉之后如果没有返回入口，
     主人会不知道自己现在在哪一层、也回不去上一级 —— 那是设计缺陷，不是小问题。
     ⇒ 顶部加一行「‹ 弹幕」，点它回到主菜单（主菜单在，只是淡出了）。
     ⚠️ 只在替换模式下显示（旁边并排时不需要，那时主菜单看得见、点得着）。 */
  const back = document.createElement('button')
  back.type = 'button'
  back.className = 'ctx-item ctx-back'
  back.setAttribute('role', 'menuitem')
  const bi = document.createElement('span')
  bi.className = 'ico'
  bi.textContent = '‹'
  const bt = document.createElement('span')
  bt.textContent = String((item && item.label) || '返回')
  back.appendChild(bi); back.appendChild(bt)
  back.addEventListener('click', (ev) => {
    ev.stopPropagation()
    hideCtxSub(0)
    /* 把焦点还给那个父项，键盘用户不会"掉到虚空里" */
    try { if (ctxMenuEl) { const f = ctxMenuEl.querySelector('.ctx-item.has-sub'); if (f) f.focus({ preventScroll: true }) } } catch { }
  })
  el.appendChild(back)
  const hr = document.createElement('div')
  hr.className = 'ctx-sep'
  el.appendChild(hr)
  if (item.dynamic === 'expressions') {
    /* 表情是动态的：每个人格一套（后端 personas/*.json 可覆盖） */
    rebuildExpressionSub(el)
  } else if (item.dynamic === 'personas') {
    /* ⭐ 2026-11-10 人格是动态的：内置 5 个 + 主人建的每一个自定义角色。
     *   以前这里写死 6 项 ⇒ 新建的角色在右键菜单里根本看不见，
     *   只能在面板里切（而她就在屏幕上，右键才是最顺手的入口）。 */
    rebuildPersonaSub(el)
  } else {
    (item.sub || []).forEach((si) => {
      if (si.sep) {
        const sp = document.createElement('div')
        sp.className = 'ctx-sep'
        el.appendChild(sp)
      } else {
        el.appendChild(makeCtxItem(si, owner))
      }
    })
  }
  /* 选中态（✓）在浮层里也要有 —— 它跟主菜单是两套 DOM */
  try { refreshCtxMenuState(el) } catch { }
  return el
}

/** 定位浮层：**永远从主菜单左侧或右侧展开**，主菜单尺寸/位置全都不动。
 *
 *  🔴 2026-11-13 主人定稿：
 *    「在右边打开二级菜单向左边展开，左边向右边打开，其它长宽都不变。」
 *    ⇒ 一级 242、二级 205，全程固定；点二级时一级一个像素都不许变。
 *    ⇒ 方向按主菜单在可用区的左右半边决定：左半边 ⇒ 二级向右；右半边 ⇒ 二级向左。
 *    ⇒ 主菜单位置由 showContextMenuAt() 在出现前放进对应“合法带”，
 *      这里只算二级的 left/top，绝不再写 ctxMenuEl 的任何尺寸/位置。
 */
function placeCtxSub(parentBtn) {
  const el = ctxSubEl
  if (!el || !parentBtn) return
  const safe = ctxSafeRect()
  el.style.maxHeight = Math.max(100, safe.bottom - safe.top) + 'px'
  const pr = parentBtn.getBoundingClientRect()
  const w = el.offsetWidth || CTX_SUB_W
  const h = el.offsetHeight || 160
  const GAP = CTX_SUB_GAP
  /* 用 inline left + offsetWidth，避开菜单开场动画的 scale(.97) 测量误差。 */
  let menuLeft = pr.left
  let menuW = CTX_MENU_W
  if (ctxMenuEl) {
    const parsed = parseFloat(ctxMenuEl.style.left)
    if (Number.isFinite(parsed)) menuLeft = parsed
    menuW = ctxMenuEl.offsetWidth || CTX_MENU_W
  }
  const menuRight = menuLeft + menuW
  const menuMid = menuLeft + menuW / 2
  const safeMid = safe.left + (safe.right - safe.left) / 2
  /* 主菜单在左半边 ⇒ 二级向右；右半边 ⇒ 二级向左。
     窗口极窄时按“实际哪边放得下”兜底（但尺寸仍然不变）。 */
  const roomRight = safe.right - menuRight - GAP
  const roomLeft = menuLeft - safe.left - GAP
  const fitsRight = roomRight >= w
  const fitsLeft = roomLeft >= w
  let side
  if (fitsRight && fitsLeft) side = menuMid < safeMid ? 'right' : 'left'
  else if (fitsRight) side = 'right'
  else if (fitsLeft) side = 'left'
  else side = roomRight >= roomLeft ? 'right' : 'left'
  let left = side === 'right' ? menuRight + GAP : menuLeft - w - GAP
  /* 🔴 2026-11-13 修「屏幕左右两边二级菜单飞出屏幕」：
   *   原来算完 left 直接写 style，**没有任何夹取**（注释还写着"让它贴边被裁一点"，
   *   等于我明知会裁还认了）。实测：窗口拖到屏幕右边缘时可用宽 418，
   *   一级 242 + 间距 6 + 二级 205 = 453 ⇒ 右边 35px 直接被裁到屏幕外。
   *   现在：把二级矩形夹进真实屏幕可用区。
   *   ⚠️ 代价说清楚：可用宽 < 453 时夹取会让二级**压在主菜单边缘**（约 35px）。
   *      这是几何必然（两块面板加起来比可用区宽），不是代码问题。
   *      但"压一点"远好过"整个飞出屏幕看不见"——后者是主人报的 bug。
   *   ⚠️ 只夹 left，不改宽高（不动尺寸，视觉一致）。 */
  const maxLeft = Math.max(safe.left, safe.right - w)
  left = Math.max(safe.left, Math.min(left, maxLeft))
  let top = pr.top
  if (top + h > safe.bottom) top = safe.bottom - h
  if (top < safe.top) top = safe.top
  el.style.left = Math.round(left) + 'px'
  el.style.top = Math.round(top) + 'px'
  el.classList.toggle('flip-x', side === 'left')
  /* 尖角对准父项中心 */
  const arrowY = Math.max(10, Math.min(h - 14, Math.round(pr.top + pr.height / 2 - top - 4)))
  el.style.setProperty('--sub-arrow-y', arrowY + 'px')
  /* 保险：老页面/旧缓存可能留下替换态类名，清掉 */
  el.classList.remove('is-replace')
  if (ctxMenuEl) ctxMenuEl.classList.remove('sub-open')
  ctxSubReplacesMenu = false
}

let ctxSubReplacesMenu = false

/** 收起二级浮层。delay>0 时延迟收起（给鼠标移到浮层的时间）。 */
function hideCtxSub(delay) {
  if (ctxSubCloseTimer) { clearTimeout(ctxSubCloseTimer); ctxSubCloseTimer = 0 }
  const doHide = () => {
    ctxSubCloseTimer = 0
    if (ctxSubEl) {
      ctxSubEl.classList.remove('open', 'is-replace')
      ctxSubEl.style.visibility = 'hidden'
    }
    if (ctxSubOwner) {
      ctxSubOwner.classList.remove('open')
      ctxSubOwner.setAttribute('aria-expanded', 'false')
    }
    ctxSubOwner = null
    ctxSubReplacesMenu = false
    /* 替换模式下主菜单是淡出的 ⇒ 浮层收起后必须把它放回来 */
    if (ctxMenuEl) ctxMenuEl.classList.remove('sub-open')
    /* 浮层没了 ⇒ 命中区并集变小，重报一次（否则会留一块死区） */
    if (ctxMenuOpen) { try { reportCtxMenuRect() } catch { } }
  }
  if (delay > 0) ctxSubCloseTimer = setTimeout(doHide, delay)
  else doHide()
}

/** 展开某一项的二级浮层（点父项时调）。 */
function showCtxSub(parentBtn) {
  if (!parentBtn || !parentBtn.classList.contains('has-sub')) return
  if (ctxSubCloseTimer) { clearTimeout(ctxSubCloseTimer); ctxSubCloseTimer = 0 }
  const item = findCtxItemByBtn(parentBtn)
  if (!item) return
  /* 换父项 ⇒ 先清旧高亮 */
  if (ctxSubOwner && ctxSubOwner !== parentBtn) {
    ctxSubOwner.classList.remove('open')
    ctxSubOwner.setAttribute('aria-expanded', 'false')
  }
  const el = fillCtxSub(parentBtn, item)
  ctxSubOwner = parentBtn
  parentBtn.classList.add('open')
  parentBtn.setAttribute('aria-expanded', 'true')
  /* 先可见再定位（不可见时 offsetWidth 是 0，会算错位置） */
  el.style.visibility = 'hidden'
  el.classList.add('open')
  void el.offsetWidth
  placeCtxSub(parentBtn)
  el.style.visibility = ''
  el.classList.add('open')
  /* 浮层飞出主菜单矩形 ⇒ 必须重报命中区，否则点不到（上次踩过一模一样的坑） */
  if (ctxMenuOpen) { try { reportCtxMenuRect() } catch { } }
}

/** 从顶层按钮找回 CTX_MENU_ITEMS 里那一项（靠文案匹配，跟旧版 rebuild 一致）。 */
function findCtxItemByBtn(btn) {
  try {
    const label = String(btn.textContent || '')
    return CTX_MENU_ITEMS.find((x) => x.sub && label.indexOf(String(x.label || '')) >= 0) || null
  } catch { return null }
}

/** 兼容旧调用：toggleCtxSub(t, force)。force=true 展开 / false 收起 / 省略=切换。 */
function toggleCtxSub(t, force) {
  if (!t || !t.classList || !t.classList.contains('has-sub')) return
  const wantOpen = force === undefined ? !t.classList.contains('open') : Boolean(force)
  if (wantOpen) showCtxSub(t)
  else hideCtxSub(0)
}

/** 二级浮层的矩形（没开就返回 null）—— 报命中区时要跟主菜单取并集。 */
function ctxSubRect() {
  try {
    if (!ctxSubEl || !ctxSubEl.classList.contains('open')) return null
    const r = ctxSubEl.getBoundingClientRect()
    if (!r || r.width < 4 || r.height < 4) return null
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
  } catch { return null }
}

/** 主菜单 ∪ 二级浮层 的并集矩形（宿主只认一个矩形，必须合并）。
 *  ⚠️ 替换模式下主菜单是淡出的、不可点 ⇒ 命中区**只报浮层**，
 *     否则会留一块"看不见却能点"的死区（点了什么都没发生）。 */
function ctxMenuUnionRect() {
  try {
    const t = ctxMenuEl
    if (!t || !t.classList.contains('open')) return null
    const b = ctxSubRect()
    if (b && ctxSubReplacesMenu) return b
    const a = t.getBoundingClientRect()
    if (!a || a.width < 4 || a.height < 4) return null
    if (!b) return { x: Math.round(a.left), y: Math.round(a.top), w: Math.round(a.width), h: Math.round(a.height) }
    const x = Math.min(a.left, b.x), y = Math.min(a.top, b.y)
    const r = Math.max(a.right, b.x + b.w), bo = Math.max(a.bottom, b.y + b.h)
    return { x: Math.round(x), y: Math.round(y), w: Math.round(r - x), h: Math.round(bo - y) }
  } catch { return null }
}

function refreshExpressionSub(el) {
  if (!el) return
  try {
    /* 表情二级是动态的：如果浮层正开着表情，也要跟着重建 */
    if (ctxSubOwner && ctxSubEl && ctxSubEl.classList.contains('open')
      && String(ctxSubOwner.textContent || '').indexOf('表情') >= 0) {
      const item = findCtxItemByBtn(ctxSubOwner)
      if (item) { fillCtxSub(ctxSubOwner, item); placeCtxSub(ctxSubOwner) }
    }
  } catch { }
}

/** 菜单展开后重新夹进视口（二级展开会把菜单撑高）。
 *  ⚠️ 上下都要夹：只夹上边的话，靠近窗口底部展开二级会被裁在窗口外。 */
function clampCtxMenu() {
  const el = ctxMenuEl
  if (!el) return
  const w = el.offsetWidth || 230
  const h = el.offsetHeight || 260
  const safe = ctxSafeRect()
  const left = parseFloat(el.style.left) || 0
  const top = parseFloat(el.style.top) || 0
  const maxLeft = Math.max(safe.left, safe.right - w)
  const maxTop = Math.max(safe.top, safe.bottom - h)
  el.style.left = Math.round(Math.max(safe.left, Math.min(left, maxLeft))) + 'px'
  el.style.top = Math.round(Math.max(safe.top, Math.min(top, maxTop))) + 'px'
}

/** 把当前弹幕/字幕/人格状态标到二级项上（✓ 一眼可见）。 */
function refreshCtxMenuState(el) {
  if (!el) return
  const j = (() => { try { return (typeof stateRead === 'function' ? stateRead() : null) || {} } catch { return {} } })()
  const dm = String(j.danmakuMode || (state.cfg && state.cfg.danmakuMode) || 'off')
  const sm = String(j.subtitleMode || (state.cfg && state.cfg.subtitleMode) || 'normal')
  const mark = (act, on) => {
    const b = el.querySelector('.ctx-item[data-act="' + act + '"]')
    if (b) b.classList.toggle('checked', Boolean(on))
  }
  mark('danmaku-full', dm === 'full')
  mark('danmaku-local', dm === 'local')
  mark('danmaku-off', dm === 'off')
  mark('danmaku-preset-off', Boolean(j.danmakuPresetOff ?? presetDmOff))
  mark('danmaku-preset-on', !Boolean(j.danmakuPresetOff ?? presetDmOff))
  mark('subtitle-normal', sm !== 'live')
  mark('subtitle-live', sm === 'live')
  /* ⭐ 2026-11-10：人格勾选也走动态列表（自定义角色要能显示 ✓）。
   *   ⚠️ 用 querySelectorAll 遍历所有 data-act 前缀匹配的项 ——
   *      写死 id 列表的话，新建的角色永远不会被标成"当前"。 */
  try {
    const items = el.querySelectorAll('.ctx-item[data-act^="persona-"]')
    for (const b of items) {
      const pid = String(b.getAttribute('data-act') || '').slice('persona-'.length)
      b.classList.toggle('checked', state.persona === pid)
    }
  } catch { }
}

function ensureCtxMenu() {
  if (ctxMenuEl) return ctxMenuEl
  const el = document.createElement('div')
  el.id = 'pet-ctxmenu'
  el.className = 'pet-ctxmenu'
  el.setAttribute('role', 'menu')
  el.setAttribute('aria-label', '小鱼菜单')
  const head = document.createElement('div')
  head.className = 'ctx-head'
  const av = document.createElement('div')
  av.className = 'ctx-avatar'
  av.textContent = '🐟'
  const idbox = document.createElement('div')
  idbox.className = 'ctx-id'
  const nm = document.createElement('div')
  nm.className = 'ctx-name'
  try {
    const pj = (typeof stateRead === 'function' ? stateRead() : null) || {}
    nm.textContent = String((pj.persona_meta && pj.persona_meta.selfName) || (pj.persona && pj.persona.name) || '小鱼')
  } catch { nm.textContent = '小鱼' }
  const md = document.createElement('div')
  md.className = 'ctx-mood'
  md.textContent = '🙂 平静'
  idbox.appendChild(nm); idbox.appendChild(md)
  head.appendChild(av); head.appendChild(idbox)
  el.appendChild(head)
  let lastGroup = -1
  CTX_MENU_ITEMS.forEach((item, i) => {
    const group = i < 3 ? 0 : (i < 7 ? 1 : 2)
    if (group !== lastGroup) {
      const sep = document.createElement('div')
      sep.className = 'ctx-sep'
      el.appendChild(sep)
      lastGroup = group
    }
    /* ⭐ 2026-11-10：**只造顶层按钮**，不再往主菜单里塞 .ctx-sub 容器。
       二级内容由 fillCtxSub() 现画到独立浮层 #pet-ctxsub 里 ——
       主菜单高度因此恒定，点二级不会把它撑高。 */
    el.appendChild(makeCtxItem(item))
  })
  el.addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target.closest('.ctx-item') : null
    if (!t) return
    e.stopPropagation()
    if (t.classList.contains('has-sub')) {
      /* 点父项 = 开/关；点另一个有子项的父项 = 直接切换（showCtxSub 内部处理） */
      toggleCtxSub(t)
      return
    }
    const act = String(t.dataset.act || '')
    if (!act) return
    closeCtxMenu()
    fireCtxMenuAction(act)
  })
  /* 鼠标在顶层项之间移动：从"有子项的那项"移到"别的地方" ⇒ 延迟收起浮层。
     为什么不 hover 就展开：主人明确要的是「点击才出现」。这里只做**收起**，
     不做展开 —— 展开永远由点击触发。 */
  el.addEventListener('pointerover', (e) => {
    if (!ctxSubOwner) return
    const t = e.target && e.target.closest ? e.target.closest('.ctx-item') : null
    if (t === ctxSubOwner) { if (ctxSubCloseTimer) { clearTimeout(ctxSubCloseTimer); ctxSubCloseTimer = 0 } ; return }
    hideCtxSub(CTX_SUB_CLOSE_MS)
  })
  el.addEventListener('keydown', (e) => {
    const items = Array.from(el.querySelectorAll('.ctx-item')).filter((x) => x.offsetParent !== null)
    const at = items.indexOf(document.activeElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1 + items.length) % items.length].focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length].focus() }
    else if (e.key === 'ArrowRight' && at >= 0 && items[at].classList.contains('has-sub')) {
      e.preventDefault(); toggleCtxSub(items[at], true)
    } else if (e.key === 'ArrowLeft' && at >= 0 && items[at].classList.contains('has-sub')) {
      e.preventDefault(); toggleCtxSub(items[at], false)
    } else if (e.key === 'Enter' && at >= 0) { e.preventDefault(); items[at].click() }
    else if (e.key === 'Escape') { e.preventDefault(); closeCtxMenu() }
  })
  /* ⭐ 2026-11-10：二级浮层是**独立 DOM**，不在 ctxMenuEl 里 ⇒ 判断"点外面"时
     必须把它也算进来，否则点二级项会被当成"点了外面"，菜单先关掉、点击丢失。 */
  const inside = (t) => Boolean(t) && (
    (ctxMenuEl && ctxMenuEl.contains(t)) || (ctxSubEl && ctxSubEl.contains(t)))
  document.addEventListener('pointerdown', (e) => {
    if (!ctxMenuOpen) return
    if (!inside(e.target)) closeCtxMenu()
  }, true)
  document.addEventListener('click', (e) => {
    if (!ctxMenuOpen) return
    if (!inside(e.target)) closeCtxMenu()
  })
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ctxMenuOpen) closeCtxMenu() })
  document.addEventListener('wheel', () => { if (ctxMenuOpen) closeCtxMenu() }, { passive: true, capture: true })
  window.addEventListener('scroll', () => { if (ctxMenuOpen) closeCtxMenu() }, true)
  window.addEventListener('blur', () => { if (ctxMenuOpen) closeCtxMenu() })
  document.body.appendChild(el)
  ctxMenuEl = el
  return el
}

/** ⭐ 2026-11-12 主人：「右键菜单跟二级菜单位置会超出屏幕外」。
 *  根因：页面只按 window.innerWidth/innerHeight 夹，但 PetHost 窗口本身
 *  可以被拖到屏幕边缘之外（或窗口底部超出任务栏）——菜单在窗口内，屏幕上却看不到。
 *  这里把窗口矩形换算成**真实屏幕可用区**，所有菜单定位都以它为准。 */
function ctxSafeRect() {
  const vw = Number(window.innerWidth) || 520
  const vh = Number(window.innerHeight) || 600
  let left = 8, top = 8, right = vw - 8, bottom = vh - 8
  try {
    const sx = Number(window.screenX) || 0
    const sy = Number(window.screenY) || 0
    const extraX = Math.max(0, (Number(window.outerWidth) || vw) - vw)
    const extraY = Math.max(0, (Number(window.outerHeight) || vh) - vh)
    const aw = Number(window.screen.availWidth) || 0
    const ah = Number(window.screen.availHeight) || 0
    const al = Number(window.screen.availLeft) || 0
    const at = Number(window.screen.availTop) || 0
    if (aw > 0 && ah > 0) {
      left = Math.max(left, al - (sx + extraX / 2))
      top = Math.max(top, at - (sy + extraY))
      right = Math.min(right, al + aw - (sx + extraX / 2))
      bottom = Math.min(bottom, at + ah - (sy + extraY))
    }
  } catch { }
  /* 窗口本身在屏幕外/太小：退回窗口内安全区，保证菜单至少点得到。 */
  if (right - left < 120) { left = 8; right = Math.max(128, vw - 8) }
  if (bottom - top < 120) { top = 8; bottom = Math.max(128, vh - 8) }
  return { left, top, right, bottom, vw, vh }
}

function showContextMenuAt(x, y) {
  const el = ensureCtxMenu()
  clearTimeout(ctxMenuRequestTimer)
  ctxMenuRequestTimer = 0
  const meta = ctxMoodNow()
  const moodEl = el.querySelector('.ctx-mood')
  if (moodEl) moodEl.textContent = meta[0] + ' ' + meta[1]
  /* 每次打开都收起二级、刷新选中态 —— 菜单不是“上次那个状态”。 */
  try {
    hideCtxSub(0)
    refreshExpressionSub(el)
    refreshCtxMenuState(el)
  } catch { }
  // 先不可见测量尺寸，再夹进真实屏幕可用区（边缘处不会露半截，也不会先闪一下）
  el.classList.remove('open')
  el.style.visibility = 'hidden'
  el.style.left = '0px'; el.style.top = '0px'
  /* 上一次可能留下旧版收窄的内联宽度（老缓存）⇒ 每次打开清掉 */
  el.style.maxWidth = ''
  el.style.minWidth = ''
  /* 窗口有一截在屏幕外时，菜单自己的 max-height 也要按可见高度收，
     否则它会从可见区顶到屏幕外（点不到）。 */
  const safe = ctxSafeRect()
  el.style.maxHeight = Math.max(120, safe.bottom - safe.top) + 'px'
  void el.offsetWidth
  const w = el.offsetWidth || CTX_MENU_W
  const h = el.offsetHeight || 250
  /* 🔴 2026-11-13 视觉一致：
     主菜单出现前就放进“能让二级朝内侧展开”的合法带——
       点击在左半边 ⇒ 二级向右，一级 left 落在 [safe.left, safe.right - (242+6+205)]
       点击在右半边 ⇒ 二级向左，一级 left 落在 [safe.left + (205+6), safe.right - 242]
     之后点二级，一级的 left/top/width/height 一个都不动。 */
  const clickX = Number(x) || 0
  const safeMid = safe.left + (safe.right - safe.left) / 2
  const RESERVE = CTX_SUB_W + CTX_SUB_GAP
  let left
  if (clickX < safeMid) {
    const maxLeft = Math.max(safe.left, safe.right - CTX_MENU_W - RESERVE)
    left = Math.max(safe.left, Math.min(clickX, maxLeft))
  } else {
    const minLeft = Math.min(safe.right - w, safe.left + RESERVE)
    left = Math.max(minLeft, Math.min(clickX, safe.right - w))
  }
  const top = Math.max(safe.top, Math.min(Number(y) || 0, Math.max(safe.top, safe.bottom - h)))
  el.style.left = Math.round(left) + 'px'
  el.style.top = Math.round(top) + 'px'
  el.style.visibility = ''
  void el.offsetWidth
  el.classList.add('open')
  /* 动态内容（人格列表等）可能让菜单高度变化 ⇒ 打开后再夹一次真实屏幕可用区。 */
  try { clampCtxMenu() } catch { }
  ctxMenuOpen = true
  /* 🔴 2026-11-10：菜单一打开就**立刻**做两件事（不能等 400ms 轮询）：
     ① 把菜单矩形当 cm 报给宿主 —— 否则超出她身体那半截会被判成留白、点击穿桌面；
     ② 告诉宿主进入整窗可点模式 —— 这样点菜单外/窗口内任何地方都能进页面关菜单。
     ⚠️ 顺序不能反：先报矩形再开 modal，避免 modal 打开瞬间还没矩形可用。 */
  reportCtxMenuRect(el)
  setCtxMenuModal(true)
  const first = el.querySelector('.ctx-item')
  if (first) setTimeout(() => { try { first.focus({ preventScroll: true }) } catch { first.focus() } }, 0)
}

/** 把菜单当前矩形报给宿主当命中区。
 *  ⭐ 2026-11-10：现在报的是 **主菜单 ∪ 二级浮层** 的并集 ——
 *  二级飞出主菜单矩形之外，只报主菜单的话浮层那半截会被宿主判成留白、点击穿桌面。 */
function reportCtxMenuRect(el) {
  try {
    if (!hasHost) return
    const t = el || ctxMenuEl
    if (!t || !t.classList.contains('open')) { sendCtxMenuRect(null); return }
    const r = ctxMenuUnionRect()
    if (!r) { sendCtxMenuRect(null); return }
    sendCtxMenuRect(r)
  } catch { }
}

function sendCtxMenuRect(cm) {
  try {
    if (!hasHost) return
    /* pet:ui: 是**全量**报文，缺字段 = 不可见 ⇒ 必须把 tb/tl/bb/dk 一起带上，
       否则宿主会把状态栏/输入框的命中区一起清掉（踩过：菜单一开输入框就点不了）。 */
    const R = (id) => {
      const el = document.getElementById(id)
      if (!el) return null
      const st = getComputedStyle(el)
      if (st.display === 'none' || st.visibility === 'hidden') return null
      const r = el.getBoundingClientRect()
      if (r.width < 3 || r.height < 3) return null
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
    }
    const tbEl = document.getElementById('toolbar')
    const tb = tbEl && tbEl.classList.contains('toolbar-hot') ? R('toolbar') : null
    const tlEl = document.getElementById('talkbar')
    const tl = tlEl && tlEl.classList.contains('on') ? R('talkbar') : null
    const bb = R('pet-bubble')
    const dk = (() => {
      const parts = [tb, tl].filter(Boolean)
      if (!parts.length) return null
      const x = Math.min(...parts.map((p) => p.x))
      const y = Math.min(...parts.map((p) => p.y))
      const r = Math.max(...parts.map((p) => p.x + p.w))
      const b = Math.max(...parts.map((p) => p.y + p.h))
      return { x, y, w: r - x, h: b - y }
    })()
    window.chrome.webview.postMessage('pet:ui:' + JSON.stringify({ tb, tl, bb, dk, cm: cm || null }))
    /* 本地也同步一份，让 400ms 轮询的 diff 基准一致（否则下一拍会以为"没变化"而不重发）。 */
    lastReport = ''
  } catch { }
}

/** 菜单开/关时告诉宿主切换「整窗可点」模式。 */
function setCtxMenuModal(on) {
  try {
    if (!hasHost) return
    window.chrome.webview.postMessage(on ? 'pet:ctxmenu-open' : 'pet:ctxmenu-close')
  } catch { }
}

function closeCtxMenu() {
  clearTimeout(ctxMenuRequestTimer)
  ctxMenuRequestTimer = 0
  const wasOpen = ctxMenuOpen
  ctxMenuOpen = false
  /* 二级浮层跟主菜单一起关（它是独立 DOM，不会被主菜单的 .open 带走） */
  try { hideCtxSub(0) } catch { }
  if (ctxMenuEl) {
    ctxMenuEl.classList.remove('open')
    try {
      if (ctxMenuEl.contains(document.activeElement)) document.activeElement.blur()
    } catch { }
  }
  /* 关掉必须**立刻**撤命中区和 modal —— 否则窗口还留一块死区，桌面点击被吃掉。 */
  if (wasOpen) {
    sendCtxMenuRect(null)
    setCtxMenuModal(false)
  }
}

function fireCtxMenuAction(act) {
  if (!act) return
  /* 2026-11-09：菜单动作直接走页面 doAction，不再先绕宿主一圈 ——
     旧宿主没有 ctxaction 分支时，菜单能弹但点了会静默失效。
     只有「日记」必须宿主开 WPF 阅读窗，才走 host；失败再退回页面版。 */
  if (act === 'diary' && hasHost) {
    try { window.chrome.webview.postMessage('pet:ctxaction:diary'); return } catch { }
  }
  doAction(act)
}

document.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  const x = Math.round(e.clientX || 0)
  const y = Math.round(e.clientY || 0)
  if (hasHost) {
    clearTimeout(ctxMenuRequestTimer)
    try {
      window.chrome.webview.postMessage('pet:menu:' + x + ',' + y)
      // 旧宿主/消息丢了也别让右键没反应：80ms 没收到 pet:ctxmenu 回执就自己画
      ctxMenuRequestTimer = setTimeout(() => { if (!ctxMenuOpen) showContextMenuAt(x, y) }, 80)
      return
    } catch { }
  }
  showContextMenuAt(x, y)
})

// PetHost 收到右键后 PostWebMessageAsString('pet:ctxmenu:x,y') 回来；
// 老 message 通道也接（防止只升级页面、没升级宿主）。
window.__petCtxMenu = (x, y) => { showContextMenuAt(x, y) }
/* 排障/验收用：只读返回菜单结构，不触发任何动作。 */
window.__petCtxMenuItems = () => CTX_MENU_ITEMS.map((x) => ({
  act: x.act || '', label: x.label || '',
  sub: Array.isArray(x.sub) ? x.sub.filter((s) => s && !s.sep).map((s) => ({ act: s.act || '', label: s.label || '' })) : null,
}))

function handleCtxMenuMessage(data) {
  const msg = String(data || '')
  /* 宿主看门狗/点窗外触发：强制关菜单（页面自己也要收，不能只靠宿主那边退出 modal）。 */
  if (msg === 'pet:ctxmenu-forceclose') { closeCtxMenu(); return true }
  /* 🔴 2026-11-10：宿主 200ms 报一次光标状态（含窗口内 CSS 坐标）。
     这是"鼠标在透明留白上"的唯一可靠信号 —— 那里 NCHITTEST=HTTRANSPARENT，
     消息穿到桌面，WebView2 收不到 mousemove，页面永远以为鼠标还在热区。
     格式：pet:cursor:in:x,y  或  pet:cursor:out:x,y */
  if (msg.indexOf('pet:cursor:') === 0) {
    try {
      const rest = msg.slice('pet:cursor:'.length)
      const out = rest.slice(0, 2) === 'out'
      const xy = rest.slice(rest.indexOf(':') + 1).split(',')
      const cx = Number(xy[0]), cy = Number(xy[1])
      if (typeof window.__petCursorAt === 'function') window.__petCursorAt(out, cx, cy)
    } catch { }
    return true
  }
  /* ⭐ 2026-11-10：宿主报"气泡带在屏幕上还剩多少"（CSS px）。
     她被拖到屏幕上半部分时，窗口顶会跑到屏幕外 —— 那截气泡空间是虚的。
     这里拿它当气泡 max-height 的硬上限：屏幕上没空间就内部滚动，
     绝不让字长到看不见的地方去。格式：pet:band:290 */
  if (msg.indexOf('pet:band:') === 0) {
    const v = Number(msg.slice('pet:band:'.length))
    if (isFinite(v) && v >= 0) {
      bubbleBandAvail = v
      try { layoutBubble() } catch { }
      /* 窗口被拖到屏幕上方时气泡带可用高度会变，局域弹幕框也要跟着让位。 */
      try { dmBoxCache = null; syncDanmakuBox() } catch { }
    }
    return true
  }
  if (msg.indexOf('pet:ctxmenu:') !== 0) return false
  const xy = msg.slice('pet:ctxmenu:'.length).split(',')
  showContextMenuAt(Number(xy[0]) || 0, Number(xy[1]) || 0)
  return true
}

/** 预设弹幕开关（调试用）：只影响弹幕池，不影响她的气泡碎碎念。 */
function setPresetDanmaku(off) {
  presetDmOff = Boolean(off)
  dmAutoFill = !presetDmOff
  localChangedAt.presetDm = Date.now()
  /* 全屏弹幕是另一个窗口：不能等 5 秒一次的状态回读，点了立刻告诉宿主。 */
  try { if (hasHost) window.chrome.webview.postMessage('pet:danmaku-preset:' + (presetDmOff ? '1' : '0')) } catch { }
  if (presetDmOff) {
    for (let i = dmQueue.length - 1; i >= 0; i--) {
      if (!dmQueue[i] || !dmQueue[i].strong) dmQueue.splice(i, 1)
    }
  } else {
    try { pumpDanmaku() } catch { }
  }
  try { cmdWrite({ danmakuPresetOff: presetDmOff }) } catch { }
  try { bubble(presetDmOff ? '预设弹幕关了，只飘联动～' : '预设弹幕回来啦～', 3000, PRIO.hint) } catch { }
}

/* 🔴 v8：动作分发抽成一个函数，菜单项、状态栏、宿主原生菜单都走它 —— 加动作只改一处 */
function doAction(act) {
  if (!act) return
  /* ⭐ 2026-10-27：入口打一条日志。
     主人报「点了无效点不动」时，唯一能分清"没传到页面"和"传到了没生效"的证据
     就是这一行（宿主 SendAct 那边也有 "send act: xxx" 日志，两边对得上才算送达）。
     ⚠️ 只在排障路径上调，不是业务日志。 */
  try { window.__petLog && window.__petLog('doAction: ' + act) } catch { }
  if (act === 'chat') chatToggle()
  if (act === 'feed') feed()
  /* 状态栏「更多」：从按钮位置弹出同一套右键菜单（不另造第二套菜单）。 */
  if (act === 'toolbar-more') {
    const btn = document.querySelector('#toolbar .tb[data-act="toolbar-more"]')
    const r = btn && btn.getBoundingClientRect ? btn.getBoundingClientRect() : null
    const x = r ? Math.round(r.left) : Math.round(window.innerWidth / 2)
    const y = r ? Math.round(r.top - 8) : Math.round(window.innerHeight / 2)
    showContextMenuAt(x, y)
    return
  }
  /* ⭐ P4 右键菜单动作：pat = 摸摸她（跟按住她走同一套回应）。
   * 🔴 2026-11-10：原来用 `PRIO.hint`（0，最低中的最低）—— 只要有任何气泡在，这句必被吞。
   *   现在跟单击/按住统一走 touchReact，有表情、有话、开语音会出声。 */
  if (act === 'pat') {
    sfx('pop')
    touchReact('pat')
    return
  }
  /* 「逗她/随机小动作」入口已按主人要求删除，不再保留 play 分支。 */
  if (act === 'repair') {
    state.repair = !state.repair
    bubble(state.repair ? P('repair')[0] : P('repair')[4], 6000, PRIO.say)
  }
  // ⭐ 弹幕（主人 2026-10-25：「我要的是全屏弹幕跟局域弹幕，
  //    但是你好像都用一个窗口画了，属于局域内的窗口」）
  //    三种模式：
  //      full  = 全屏弹幕 → 通知宿主开**独立的全屏覆盖窗**（点击穿透），弹幕铺满整个屏幕
  //      local = 局域弹幕 → 就在她自己这个窗口里飘（跟着她走）
  //      off   = 关掉
  if (act === 'danmaku-full' || act === 'danmaku-local' || act === 'danmaku-off') {
    const mode = act === 'danmaku-full' ? 'full' : act === 'danmaku-local' ? 'local' : 'off'
    setDanmakuMode(mode)
    return
  }
  /* ⭐ 2026-11-11：预设弹幕调试开关 */
  if (act === 'danmaku-preset-off' || act === 'danmaku-preset-on') {
    setPresetDanmaku(act === 'danmaku-preset-off')
    return
  }
  /* ⭐ 2026-11-07 主人要的「弹幕出现方式」四个按钮。 */
  if (act.indexOf('danmaku-form-') === 0) {
    setDanmakuForm(act.slice('danmaku-form-'.length))
    return
  }
  /* ⭐⭐ 2026-10-27 主人：「在右键菜单里，弹幕的二级添加关闭预设弹幕的功能，
     关闭之后飘的弹幕都是联动弹幕」
     ⇒ 这是一个**独立开关**，跟上面三态（关/局域/全屏）不是一个维度：
        三态决定"飘在哪"，这个决定"飘什么"。
     ⚠️ 关掉之后：不再自动补预设台词，屏幕上只飘**联动弹幕** ——
        她说的话（speakViaDanmaku）、观众评论、短评（chatDanmakuReact）、
        她的思考。这些**都不走 dmAutoFill**，所以关掉不会影响它们。 */
  /* 🔴 2026-11-10 主人：「我不喜欢预设」——预设开/关两项已删。 */
  /* 🔴 2026-10-26 修「弹幕开了为什么会消失」——
   *   真因（重放 trace 日志 100% 确认）：这枚按钮原来是**盲三态循环**
   *   （off→local→full→off）而且**看不出当前是哪个状态**。
   *   主人的实际经过：
   *     16:02:50 菜单点「全屏弹幕」⇒ full ✅
   *     16:02:57 又碰了一下这枚按钮 ⇒ full→off ⇒ **弹幕没了**
   *     （主人以为是自己消失的，其实是"再点一下就循环到关"）
   *   ✅ 现在改成**明确的开关**：
   *     · 开着 ⇒ 点它 = 关
   *     · 没开 ⇒ 点它 = 开（默认"她身边"那种，跟着她走）
   *   想切"她身边 / 满屏"用**右键菜单**（那里本来就分得很清）。
   */
  if (act === 'danmaku') {
    if (danmakuMode === 'off') {
      setDanmakuMode('local')
    } else {
      setDanmakuMode('off')
    }
    return
  }
  /* ⭐⭐ 字幕模式（2026-10-26 主人：「现在是默认模式，直播间模式，这两个要有按钮，
   *   右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」）
   *
   *   · 按钮条那枚 💭/🎙 ⇒ 点一下在两种模式间切
   *   · 右键菜单的二级 ⇒ 直接点某个模式
   */
  if (act === 'subtitle') {
    setSubtitleMode(subtitleMode === 'live' ? 'normal' : 'live')
    return
  }
  if (act === 'subtitle-normal') { setSubtitleMode('normal'); return }
  if (act === 'subtitle-live') { setSubtitleMode('live'); return }
  /* ⭐ 自动攻略开关（2026-11-01 主人澄清：攻略是自动联网搜，不是面板搜索框）——
   *  右键菜单/快捷键只在游戏里切这一条线，不碰游戏陪伴的吐槽和语音。 */
  if (act === 'guide-toggle') {
    const base = apiBase()
    if (base) {
      fetch(base + '/pet/game/guide/mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }).then((r) => r.json()).then((j) => {
        if (j && j.ok) {
          const on = Boolean(j.guide && j.guide.on)
          bubble(on ? '自动攻略开了：游戏画面会自动联网搜～' : '自动攻略关了，不再自动搜', 5000, PRIO.say)
        }
      }).catch(() => { })
    }
    return
  }
  /* ⭐ 小小鱼开关（2026-10-31 主人：右键菜单要的）——
   *  宿主菜单那头按当前可见态算好目标（minnow-on / minnow-off），
   *  这里只管 POST 落盘：/pet/minnow → saveCfg(petMinnow) + 立即重写状态文件，
   *  宿主 PushWhale 500ms 内收起/放出。任务进行中她照常出现（无任务时才看这开关）。 */
  if (act === 'minnow-on' || act === 'minnow-off' || act === 'minnow-toggle') {
    const base = apiBase()
    const on = act === 'minnow-on' ? true : (act === 'minnow-off' ? false : !(state.cfg && state.cfg.petMinnow !== false))
    if (base) {
      fetch(base + '/pet/minnow', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on }),
      }).catch(() => { })
    }
    return
  }
  /* ⭐⭐ 表情（2026-10-26 新做）——
   *   主人：「动作表情太少了…预设写表情功能啊…这个表情是不是该绑定在毒舌模式，
   *          每个模式都应该有，专属表情」
   *   动作有两种传法：
   *     · expr-<名字>      —— 做某个**指定**表情（菜单点哪项就是哪项）
   *     · expr-random      —— 随机来一个（她当前人格的表情表里抽）
   *   再点同一个 = 取消（官方 Anime2.5DRig 的 togglePreset 机制）。 */
  if (act === 'expr-random') { randomExpression(); return }
  if (act.startsWith('expr-')) {
    const nm = act.slice(5)
    if (nm) { doExpression(nm); return }
  }
  // ⭐ 弹幕聊天模式（主人 2026-10-25 第 6 条）：
  //    「出个用弹幕聊天模式…我输入对话，她就用弹幕回我，
  //      防止我看不到可以滚动文字」
  //    开了之后：她回我的话 → 上面气泡 + 同时切成片走弹幕，双通道不漏字。
  /* 🔴 2026-10-26 主人：「下方弹幕聊天按钮不要，因为有了」
   *   弹幕聊天**已经内置在弹幕模式里** —— 只要弹幕开着（local/full），
   *   文本框聊天就自动带弹幕回应（短评在围观/吐槽）。
   *   ⇒ 那枚「💬 弹幕聊天」按钮跟「📺 弹幕」职责重复 ⇒ 按钮条上删掉了，
   *      这里对应的处理分支也一并撤掉（留着就是死代码）。 */
  // ⭐ 语音开关（主人 2026-10-25 第 3 条）
  if (act === 'voice') { setVoice(!voiceOn); return }
  // ⭐ 人格直选（主人 2026-10-25：「人格应该有二级选项可以选择」）
  if (act === 'persona') {
    /* ⭐ 2026-11-10：循环列表也走动态的（内置 + 自定义角色）。
     *   写死 6 个的话，主人有 3 个自定义角色时按"下一个人格"永远轮不到它们。 */
    const order = (() => {
      try {
        const j = stateRead && stateRead()
        if (j && Array.isArray(j.personas) && j.personas.length) return j.personas.map((p) => String(p.id))
      } catch { }
      return ['infp', 'entp', 'esfp', 'istj', 'estj', 'custom']
    })()
    const i = order.indexOf(state.persona)
    const next = order[(i + 1) % order.length]
    setPersona(next)
    return
  }
  if (act.startsWith('persona-')) {
    /* ⭐ 2026-11-10 多自定义角色：'persona-custom-2' 也要能切。
     *   以前只认 PERSONAS 里写死的 6 个 ⇒ 自定义角色从菜单点了没反应。 */
    const id = act.slice('persona-'.length)
    if (id in PERSONAS || /^custom(?:-[a-z0-9][a-z0-9_-]{0,31})?$/.test(id)) setPersona(id)
    return
  }
  // ⭐ 彩蛋：她的日记（主人 2026-10-25：「日记功能我要的是彩蛋形式，
  //    只在右键宠物的时候有这个选项，插件面板要保持干净」）
  if (act === 'diary') {
    /* 桌面工具栏/右键统一打开 WPF 日记本；浏览器预览（无宿主）才走页面念日记。 */
    if (hasHost) {
      try { window.chrome.webview.postMessage('pet:ctxaction:diary'); return } catch { }
    }
    openDiary(); return
  }
  /* ⭐⭐ 陪伴系统（V1.1）两枚新按钮。实现都在文件末尾"主动陪伴"那段：
   *   · companion = 🛡 循环切模式（off→companion→horror→board→silent→off），
   *     当前模式读的是状态推送里的 companionMode（companionModeCache）
   *   · voice-rec = 🎤 语音通话（点一下接通 / 再点挂断）
   * 🔴 act 必须叫 voice-rec："voice" 已被上面那枚 🔊 TTS 语音开关占用，
   *    重名会把它顶掉（现有功能一行都不许动，所以这里换名让路） */
  if (act === 'companion') { companionCycleMode(); return }
  if (act === 'voice-rec') {
    if (voiceCallActive) voiceCallHangup()
    else voiceCallStart()
    return
  }
  // 🔴 2026-10-24 主人「点退出没反应」的真因：
  //    原来这两行都是 cmdWrite(...) 之后立刻 window.close()。
  //    但 **WebView2 里 window.close() 对非脚本打开的页面是空操作** ——
  //    页面关不掉；而且 postMessage 是异步的，close 抢先执行时消息可能还没送出去，
  //    keeper 永远等不到那条指令 ⇒ 窗口一直在。
  //    现在：先发命令，再显式通知宿主"我要下线了"，由宿主自己关窗（不靠页面 close）。
  if (act === 'hide') {
    if (petInstance === 'partner') { try { bubble('我是搭档～要休息请回主宠那边说', 3000, PRIO.hint) } catch { } return }
    void (async () => {
      /* 先把 hide 标记真正落盘，再让宿主关窗；否则关窗会掐断在途 POST，
         keeper 下一拍照样把她拉起来（表现为「去休息又自己回来」）。 */
      const ok = await cmdWrite({ hide: true })
      if (!ok) { try { bubble('休息指令没送出去…再试一下', 4000, PRIO.hint) } catch { } return }
      try { window.chrome.webview && window.chrome.webview.postMessage('pet:hide') } catch { }
    })()
    return
  }
  if (act === 'quit') {
    if (petInstance === 'partner') { try { bubble('我是搭档～退出请回主宠那边点', 3000, PRIO.hint) } catch { } return }
    void (async () => {
      const ok = await cmdWrite({ petOn: false })
      if (!ok) { try { bubble('退出指令没送出去…再试一下', 4000, PRIO.hint) } catch { } return }
      try { window.chrome.webview && window.chrome.webview.postMessage('pet:quit') } catch { }
    })()
    return
  }
}
// 宿主原生菜单点完回灌到这里（宿主 ExecuteScriptAsync 调 window.__petAct('feed')）
window.__petAct = doAction

/* 底部状态栏：和右键菜单同一套 act；点完不留焦点、不误触拖动 */
const toolbarEl = $('toolbar')
if (toolbarEl) {
  toolbarEl.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('.tb')
    if (!btn) return
    e.stopPropagation()
    doAction(btn.dataset.act)
  })
  // 阻止按钮条上按下时被当成"拖她"
  toolbarEl.addEventListener('mousedown', (e) => { e.stopPropagation() })
}

/* ── ⭐ 2026-11-10：状态栏自动隐藏（重做阈值）
   ──────────────────────────────────────────────────────────────────────
   🔴 主人报「鼠标移走，下方状态栏还是没消失」。实测数据（真机读的）：
        窗口 441×600，她身体 182×156 @(129,206)，状态栏 121×43 @(160,410)
        **热区占整个窗口 75%**，只剩顶部 86px 能熄灭
      真因：她身体外扩 **120px** 太大（y 86~482），加上「窗口底部 100px 整条」
            （y≥500），两条几乎把窗口铺满 —— 鼠标往左/右/下挪都还在热区里。
   ⇒ 现在：
        · 她身体外扩 120 → **40px**（够"手放上去"就行，不吞掉整个窗口）
        · 状态栏外扩 6 → **16px**（要能停住点按钮，但不扩大到半屏）
        · **删掉「窗口底部 100px 整条」** —— 底部空白也算热区是最没道理的一条
        · 淡出 1200 → **600ms**（1.2 秒太长，像卡住）
        · 新增 `pet:cursor:in/out:x,y`（宿主 200ms 报光标位置）：
          光标落在**透明留白**上时 WebView2 收不到 mousemove（消息穿到桌面），
          页面永远以为鼠标还在热区 —— 这是"移走也不消失"的最后一环。
          由宿主报坐标，页面用它判热区；离开整个窗口立刻熄灭。
   ⚠️ 状态栏仍然占位（只动 opacity/pointer-events，不动 display），布局不跳。 */
let toolbarHot = false
let toolbarColdTimer = 0
const toolbarBootAt = Date.now()
let lastToolbarPointer = { x: -99999, y: -99999 }
/** 光标是否已经离开整个窗口（宿主 200ms 报一次，见 PetHost.PushCursorOut）。 */
let cursorOutside = false
const TOOLBAR_BODY_PAD = 40      // 她身体外扩多少算"靠近"
const TOOLBAR_BAR_PAD = 16       // 状态栏外扩多少算"停在上面"
const TOOLBAR_COLD_MS = 600      // 离开多久后淡出

function isToolbarHotPoint(x, y) {
  if (Date.now() - toolbarBootAt < 3000) return false
  if (!toolbarEl) return false
  if (cursorOutside) return false          // 宿主说光标在窗口外 ⇒ 一律不亮
  try { if (getComputedStyle(toolbarEl).display === 'none') return false } catch { }
  // ① 她身体（#pet-body 命中区）向外扩 40px
  try {
    const r = bodyEl.getBoundingClientRect()
    const dx = Math.max(r.left - x, 0, x - r.right)
    const dy = Math.max(r.top - y, 0, y - r.bottom)
    if (Math.hypot(dx, dy) <= TOOLBAR_BODY_PAD) return true
  } catch { }
  // ② 鼠标正好在状态栏上（要能停住 hover、点得到按钮）
  try {
    const tr = toolbarEl.getBoundingClientRect()
    if (x >= tr.left - TOOLBAR_BAR_PAD && x <= tr.right + TOOLBAR_BAR_PAD
      && y >= tr.top - TOOLBAR_BAR_PAD && y <= tr.bottom + TOOLBAR_BAR_PAD) return true
  } catch { }
  /* ⚠️ 这里**故意没有**「窗口底部 N px 整条都算热区」那条规则 ——
     它会让下方空白也点亮状态栏，正是"移走也不消失"的主因之一。 */
  return false
}

function updateToolbarHot(x, y) {
  if (!toolbarEl) return
  const want = isToolbarHotPoint(x, y)
  if (want) {
    clearTimeout(toolbarColdTimer)
    toolbarColdTimer = 0
    if (!toolbarHot) {
      toolbarHot = true
      toolbarEl.classList.add('toolbar-hot')
    }
    return
  }
  if (!toolbarHot || toolbarColdTimer) return
  // 离开 600ms 后淡出（中间又靠近会取消这个 timer）
  toolbarColdTimer = setTimeout(() => {
    toolbarColdTimer = 0
    toolbarHot = false
    try { toolbarEl.classList.remove('toolbar-hot') } catch { }
  }, TOOLBAR_COLD_MS)
}

document.addEventListener('mousemove', (e) => {
  /* 页面能收到 mousemove ⇒ 光标一定在窗口里 ⇒ 顺手清掉"在窗口外"标记。
     （宿主那边 200ms 才查一次，这条让"回来"是零延迟的。） */
  if (cursorOutside) cursorOutside = false
  lastToolbarPointer = { x: e.clientX, y: e.clientY }
  updateToolbarHot(e.clientX, e.clientY)
}, { passive: true })
document.addEventListener('mouseleave', () => {
  lastToolbarPointer = { x: -99999, y: -99999 }
  updateToolbarHot(-99999, -99999)
})
/* 宿主报「光标在哪」⇒ 用它当最后一次已知位置判热区。
   🔴 2026-11-10：为什么必须由宿主报 —— 光标落在窗口的**透明留白**上时
   （她身体左右两侧、下方空白），NCHITTEST 返回 HTTRANSPARENT，点击/移动消息
   穿到桌面，WebView2 收不到 mousemove ⇒ 页面永远以为鼠标还在热区，
   状态栏就"移走也不消失"。这是主人报的那个 bug 的最后一环。
   ⚠️ out=true 表示光标已离开整个窗口矩形 ⇒ 立刻熄灭，不等 600ms。 */
window.__petCursorAt = (out, cx, cy) => {
  try {
    if (out) {
      cursorOutside = true
      clearTimeout(toolbarColdTimer)
      toolbarColdTimer = 0
      toolbarHot = false
      try { toolbarEl && toolbarEl.classList.remove('toolbar-hot') } catch { }
      return
    }
    cursorOutside = false
    if (Number.isFinite(cx) && Number.isFinite(cy)) {
      lastToolbarPointer = { x: cx, y: cy }
      updateToolbarHot(cx, cy)
    }
  } catch { }
}
// 启动 3 秒后如果鼠标已经停在热区（没有再移动），补一次判定
setTimeout(() => {
  if (lastToolbarPointer.x > -99999) updateToolbarHot(lastToolbarPointer.x, lastToolbarPointer.y)
}, 3100)

/* ⭐⭐ 2026-11-10 主人：「点击桌宠预设碎碎念要重新设计，不是有记忆吗？不是有人格吗？
 *   该预设里有的应该是这种东西，并且会刷新」
 *
 * ## 台词从哪来
 *   后端每 10 分钟用**记忆 + 人格 + 时间**算一批（lib/pet-dynamic-lines.mjs），
 *   跟着状态文件推过来（`dynamic_lines`）。页面点她直接取 —— 零延迟。
 *   记忆里没有的东西绝不编；技术黑话/监控记录会被后端过滤掉。
 *
 * ## 点她 = 一次完整回应，不是往播放器里加一条
 *   ① **打断**：清掉待播队列、停掉正在放的那句（不再"把之前的全播完"）
 *   ② **不排队**：只保留这一次的回应
 *   ③ **换着说**：同一句不会连着出现两次；点得飞快（<320ms）合并成一声"嗯？"
 *   ④ **说完安静**：点完 10 秒内不主动碎碎念（先听你的）
 */
let lastTouchAt = 0
let chatterPausedUntil = 0
const dynCursor = { click: 0, idle: 0, clickLast: '', idleLast: '' }
function dynamicLinesNow() {
  try {
    const j = stateRead && stateRead()
    const d = j && j.dynamic_lines
    return (d && typeof d === 'object') ? d : null
  } catch { return null }
}
/** 碎碎念说过的历史（跨 10 分钟刷新/页面重载都不重复；24 小时冷却）。 */
const IDLE_HISTORY_KEY = 'pet-idle-spoken-v1'
function idleHistoryLoad() {
  try {
    const a = JSON.parse(localStorage.getItem(IDLE_HISTORY_KEY) || '[]')
    const now = Date.now()
    return (Array.isArray(a) ? a : []).filter((x) => x && x.text && now - Number(x.at || 0) < 24 * 3600_000)
  } catch { return [] }
}
function idleHistorySave(list) {
  try { localStorage.setItem(IDLE_HISTORY_KEY, JSON.stringify(list.slice(-200))) } catch { }
}
function markIdleSpoken(text) {
  const t = String(text || '').trim()
  if (!t) return
  const list = idleHistoryLoad()
  list.push({ text: t, at: Date.now() })
  idleHistorySave(list)
}
/** 从动态池里取一条：点击只避上一句；碎碎念 24 小时内不重复，池子用完就安静。 */
function pickDynamic(kind) {
  const d = dynamicLinesNow()
  const pool = d && Array.isArray(d[kind]) ? d[kind].filter((x) => typeof x === 'string' && x.trim()) : []
  if (!pool.length) return ''
  let use = pool
  if (kind === 'idle') {
    const recent = new Set(idleHistoryLoad().map((x) => x.text))
    use = pool.filter((x) => !recent.has(x))
    if (!use.length) return ''   // 宁可安静，不循环同一批话
  }
  let t = ''
  for (let i = 0; i < use.length; i++) {
    const c = use[(dynCursor[kind]++) % use.length]
    if (c && c !== dynCursor[kind + 'Last']) { t = c; break }
  }
  if (!t) t = use[0]
  dynCursor[kind + 'Last'] = t
  return t
}
/** 打断当前这句 + 清空待播（点她专用）。 */
function interruptSpeech() {
  try {
    voiceSession++
    voiceQueue = []
    if (curVoiceSrc) { curVoiceSrc.onended = null; curVoiceSrc.stop() }
    curVoiceSrc = null
    voiceBusy = false
    speakQueue.length = 0
    if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null }
    bubbleTyping = false
  } catch { /* 打断失败也要继续回应 */ }
}
/* ⭐ 2026-11-12 陪伴感 P2-6：摸她的台词按**人格**分腔调（原来 3 句写死五人格共用，
 *  违反本文件头「四种人格不许长成同一副腔调」—— 毒舌鱼说"嘿嘿…好舒服"是出戏的）。
 *  + **连摸升级**：短时间连着摸，她会越来越受用；摸太多会害羞/躲（VPet 的摸头之所以
 *    好玩，就是"每一种摸法都有反应"）。tier: base(1~2 下) / more(3~5 下) / shy(6+ 下)。
 *  🔴 全部是人话（红线 contract.checks[0]）；custom-* 角色回退 infp 池；
 *     后端 personas/*.json 以后加 lines.pat 可以覆盖 base 档。 */
const PAT_LINES = {
  infp: {
    base: ['嘿嘿…好舒服', '再摸一会儿嘛～', '蹭蹭…'],
    more: ['呜…头要被摸化了啦', '好喜欢被这样摸…', '呼噜呼噜…（蹭手心）'],
    shy: ['头、头顶要秃啦…', '摸太多了啦…人家会当真的'],
  },
  entp: {
    base: ['戳什么戳…算了，准你摸', '哼，看在心情好的份上', '就摸这一下啊'],
    more: ['摸上瘾了是吧', '本鱼的头不是按摩椅', '手艺一般，勉强合格'],
    shy: ['够了够了，鱼鳞都被摸乱了', '再摸就收费了（一条大白饭）'],
  },
  esfp: {
    base: ['嘿嘿！摸摸小鱼！', '好舒服好舒服！', '再来再来！'],
    more: ['小鱼要融化了啦！', '摸头杀！最爱这个！', '呼噜呼噜～♪'],
    shy: ['头头要被摸小啦！', '哈哈不行啦，痒！'],
  },
  istj: {
    base: ['……在摸我？', '知道了，继续也可以', '……不讨厌'],
    more: ['……有点舒服。不许说出去', '……又来。行吧', '手别停。我是说，随便你'],
    shy: ['……够了，鱼要化掉了', '这种待遇，只对你有'],
  },
  estj: {
    base: ['准了。摸吧', '摸头申请，批准', '……肃静，摸完了再说话'],
    more: ['本庭提醒：摸头不产生效力，但准了', '……准了。继续', '摸鱼归摸鱼，鱼另算'],
    shy: ['够了，本庭要化了', '……此次摸头，记录在案'],
  },
}
function patPoolOf(tier) {
  const p = String(state.persona || 'infp')
  const set = PAT_LINES[p] || PAT_LINES[PAT_LINES[p.split('-')[0]] ? p.split('-')[0] : 'infp'] || PAT_LINES.infp
  return (set && set[tier]) || []
}
let patStreak = 0
let lastPatAt = 0

function touchReact(kind) {
  const isPat = kind === 'pat'
  const now = Date.now()
  const rapid = (now - lastTouchAt) < 320
  lastTouchAt = now
  chatterPausedUntil = now + 10_000      // 点完先听你的，不自说自话
  interruptSpeech()                       // 打断，不排队
  /* 注意力层：刚被摸/被点 ⇒ 头往手的方向偏一下（3 秒余温，见 attentionState） */
  try { pettedAt = now } catch { }
  /* 反应层：被点 / 被摸 → 语义明确的那张脸（不再随机抽）。
   * 连点太快不一惊一乍（rapid 还没算出来，先按 kind 给基础反应，下面按 rapid 覆盖）。 */
  try { reactExpression(isPat ? 'pat' : 'click') } catch { /* 表情失败不影响说话 */ }
  let line = ''
  if (isPat) {
    /* ⭐ 连摸升级：9 秒内接着摸 ⇒ base → more（受用）→ shy（害羞/躲）。
     *  表情也跟着换档：shy 档用害羞/闹别扭的脸（找不到就用回 pat 绑定那张）。 */
    patStreak = (now - lastPatAt < 9_000) ? patStreak + 1 : 1
    lastPatAt = now
    const tier = patStreak >= 6 ? 'shy' : patStreak >= 3 ? 'more' : 'base'
    let pool = patPoolOf(tier)
    if (tier === 'base') {
      /* 后端 personas/*.json 以后加 lines.pat 可覆盖 base 档（跟表情一个道理） */
      try {
        const doc = personaDoc()
        const fromServer = doc && doc.lines && Array.isArray(doc.lines.pat) ? doc.lines.pat.filter(Boolean) : []
        if (fromServer.length) pool = fromServer
      } catch { }
    }
    line = pick(pool.length ? pool : ['嘿嘿…好舒服'])
    /* 连摸升级 → 表情也跟着换档（反应层，语义明确）：
     *   base/more = 笑眼撒娇，shy = 害羞（找不到害羞表情就不做，交给底色层）。 */
    if (tier === 'shy') {
      try { reactExpression('patShy') } catch { }
    } else if (tier === 'more') {
      try { reactExpression('patMore') } catch { }
    }
  } else line = pickDynamic('click')
  if (!line) line = pick(P('click'))
  /* 连点太快：只给一个短反应，不叠长句（表情也不一惊一乍） */
  if (rapid && !isPat) {
    line = pick(['嗯？', '在呢', '诶？', '怎么啦'])
    try { reactExpression('clickRapid') } catch { }
  }
  /* 🔴 2026-11-14：通话中点她/摸她只冒气泡 —— 出声会被豆包听见，还会插话 */
  if (typeof voiceCallMode !== 'undefined' && voiceCallMode) {
    if (line) { try { bubble(line, 2600, PRIO.say) } catch { } }
  } else {
    if (line) sayIt(line, { interrupt: true })
  }
}

/* 按住她 = 摸：静止按住 600ms 触发「摸她」的回应（表情 + 一句话，开语音就出声）。 */
let patTimer = 0, patDid = false
bodyEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  const sx = e.clientX, sy = e.clientY
  patDid = false
  clearTimeout(patTimer)
  const cleanup = () => {
    clearTimeout(patTimer)
    bodyEl.removeEventListener('pointermove', move)
    bodyEl.removeEventListener('pointerup', cleanup)
    bodyEl.removeEventListener('pointercancel', cleanup)
  }
  const move = (ev) => {
    if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) cleanup()
  }
  patTimer = setTimeout(() => {
    patTimer = 0
    patDid = true
    touchReact('pat')
  }, 600)
  bodyEl.addEventListener('pointermove', move)
  bodyEl.addEventListener('pointerup', cleanup)
  bodyEl.addEventListener('pointercancel', cleanup)
})
/* 单击她：水泡音效 + 表情 + 一句话（开语音就出声）。
 * 🔴 2026-10-31 主人令：单击太敏感（规划期一点就把刚发的任务杀了）——单击只卖萌，不再打断。 */
bodyEl.addEventListener('click', () => {
  if (patDid) { patDid = false; return }
  sfx('pop')
  touchReact('click')
})
/* ⭐⭐ 2026-11-10 主人：「根本就没有陪伴，现在根本不会说话」——
 *   闲下来她也会开口，而且说的是**记得的你**，不是固定台词。
 *
 * 规则（都是为了"不烦人"）：
 *   · 每 2~3 分钟最多一句（预算，不是越多越好）
 *   · 她嘴上正忙（逐字/语音/排队）⇒ 让路
 *   · 刚被点过 10 秒内 ⇒ 不说话（先听你的）
 *   · 游戏前台 / 直播中 ⇒ 不说话
 *   · 内容来自 dynamic_lines.idle（记忆+人格+时间，10 分钟换一批）
 */
let nextIdleChatAt = Date.now() + 45_000
function maybeIdleChatter() {
  try {
    const now = Date.now()
    if (now < nextIdleChatAt) return
    if (now < chatterPausedUntil) return
    if (bubbleTyping || voiceBusy || spk3Busy || pinBusy) return
    if (voiceQueue.length || speakQueue.length) return
    if (typeof liveCurrent !== 'undefined' && liveCurrent) return
    if (typeof hasLivePending === 'function' && hasLivePending()) return
    if (gameIsActive && gameIsActive()) return
    if (isLiveSubtitle()) return
    const line = pickDynamic('idle')
    if (!line) { nextIdleChatAt = now + 5 * 60_000; return }   // 池子说完了：安静，别每 5 秒试一次
    nextIdleChatAt = now + (120 + Math.random() * 90) * 1000
    markIdleSpoken(line)
    try { window.__petLog && window.__petLog('idle chatter: ' + line.slice(0, 24)) } catch { }
    sayIt(line, { chatter: true, viaDanmaku: true })
  } catch { /* 碎碎念失败不影响任何东西 */ }
}
setInterval(maybeIdleChatter, 5000)
/* ⭐⭐ 双击她 = 立即打断正在跑的电脑操作任务（2026-10-31 主人令：单击改双击）。
 *  fire-and-forget：不 await、不吃错 —— 这个请求炸了也不许影响她的 Q 弹动画。
 *  真正的"取消在途调用 + 清空队列"在宿主端 lib/pet-task.mjs interrupt() 里，
 *  这里只负责把信号送出去。双击前会先落两次单击（Q 两下），手感自然。 */
bodyEl.addEventListener('dblclick', () => {
  try {
    const base = apiBase()
    if (base) fetch(base + '/pet/task/interrupt', { method: 'POST', body: '{}' }).catch(() => { })
  } catch { }
  /* 被叫停也给她一个反应 —— 用语义明确的那张（"诶？"），不随机抽。 */
  try { reactExpression('click') } catch { }
})

/* ── 首帧：启动渲染循环 + 读宿主状态 ── */
requestAnimationFrame(frameLoop)
;(async () => {
  const j = stateRead()
  if (j && j.sprite_dir) {
    state.cfg = j
    try { setDanmakuForm(j.danmakuForm, true) } catch { }
    visionOn = Boolean(j.vision_on)
    state.persona = (j.persona in PERSONAS || isCustomPersonaId(j.persona)) ? j.persona : 'infp'
    /* 首帧就带上语音档案与暂停基线，别等 2 秒轮询（第一句话可能就在那之前）。 */
    if (j.voice_profile && typeof j.voice_profile === 'object') voiceProfile = j.voice_profile
    if (j.instance) petInstance = String(j.instance)
    if (Array.isArray(j.skin_expressions)) skinExpressions = j.skin_expressions
    if (Array.isArray(j.skin_actions)) skinActions = j.skin_actions
    if (j.skin_rig && typeof j.skin_rig === 'object') skinRig = j.skin_rig
    loadedSkinKey = j.psd_url ? (j.sprite_dir || '') + '|' + j.psd_url : 'builtin-fallback'
    lastVoicePauseAt = Number(j.voice_pause_at) || 0
    await initModel(j.sprite_dir, j.psd_url || undefined)
  } else {
    // 浏览器预览降级（http 服务插件根目录时可用）：页面在 /tools/pet-page/，往上两级才是插件根
    state.cfg = { sprite_dir: '../../assets/pet/sprite', psd_url: '../../assets/pet/sprite/model.psd', danmaku: false, on: true, link: { state: 'idle' } }
    loadedSkinKey = 'builtin-fallback'   // ⭐（B3）首帧兜底 = 内置 key，别让首轮询再拿绝对路径加载一遍
    await initModel(state.cfg.sprite_dir, state.cfg.psd_url, { quiet: true })
  }
  // ⭐ 首帧就把弹幕按钮画成当前状态（不然主人看到的是一枚"不知道是什么状态"的 📺）
  try { updateDanmakuButton() } catch { }
})()

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 她的"我还活着"自证（2026-10-26 事故后加的）
   ──────────────────────────────────────────────────────────────────────
   🔴 那天我把 `const state = {…}` 整段盖掉，pet.js 一执行就 ReferenceError：
        · 脚本全挂 ⇒ 模型没加载 ⇒ 画布停在 300x150 ⇒ **主人看到"宠物不见了"**
        · 但窗口进程活着、接口正常、日志还在写"今天的云好像棉花糖呀"
      ⇒ 从外面看，"脚本死了"和"她在屏幕别处"**长得一模一样**，非常难判断。

   所以让她自己报：
     window.__petBooted   = true       脚本跑到这一行说明整份都过了
     window.__petLoadState = 'ok'|'err' 模型加载的结果（由 initModel 更新）
   宿主/排障脚本读这两个就能一眼分清"她死了"还是"她在别处"。
   ⚠️ 别把它做成"只在出错时才写" —— 那就又变成看不出来了。
   ══════════════════════════════════════════════════════════════════════ */
window.__petBooted = true
if (typeof window.__petLoadState !== 'string') window.__petLoadState = 'pending'

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 嘴型同步自检（主人：「嘴型对不上」—— 这个要能**量**，不能靠眼看）
   ──────────────────────────────────────────────────────────────────────
   主人说的"对不上"，本质是"字幕在走、嘴没跟着"。
   肉眼判断很容易被动画骗，所以让她自己把两个值同时报出来：
     · chars = 字幕打到第几个字（bubbleEl.textContent.length）
     · mouth = 此刻嘴张多大（T.mouthOpen 0~1）
   判据（宿主/排障脚本一采样就知道）：
     · chars 在涨的时候，mouth 应该有起伏（不是恒 0，也不是恒 1）
     · chars 打完之后，mouth 应该回落到 0（闭嘴）
   ⚠️ 别改成只报一个 —— 只报一个什么都说明不了。
   ══════════════════════════════════════════════════════════════════════ */
window.__petMouthProbe = function () {
  try {
    return {
      chars: String(bubbleEl.textContent || '').length,
      /* mouth 是**引擎里的实际值**（T.mouthOpen）。假 DOM 里没有引擎 ⇒ null。
       * 所以真正能跨环境比较的是 talkTgt / talkV（驱动量）——
       * 它们不依赖引擎，假 DOM 里也有值。 */
      mouth: typeof T?.mouthOpen === 'number' ? Math.round(T.mouthOpen * 100) / 100 : null,
      /* ⭐ 2026-11-13：真正的引擎值在 cur（T 是初始化时的旧对象，早就不更新了）。
       *   排障时 mouth 一直 0、但画面其实可能在动；加这一项才能判断真实口型。 */
      curMouth: typeof cur?.mouthOpen === 'number' ? Math.round(cur.mouthOpen * 100) / 100 : null,
      tgt: Math.round(talkTgt * 100) / 100,     // 本帧期望的嘴张幅度（逐字驱动它）
      talkV: Math.round(talkV * 100) / 100,     // 平滑后的实际驱动量
      typing: bubbleTyping,
      prio: bubblePrio,
      hold: mouthHoldUntil > Date.now(),
      voiceOn: Boolean(voiceOn),
      /* ⭐ 2026-10-27 主人：「碎碎念有声音了，嘴巴也要动」
         查"嘴为什么不动"必须同时看这三个数，只看一个说明不了问题：
           rms  = 现在读到的响度（≈0 ⇒ 音频没进 analyser，嘴当然不动）
           busy = 语音是否正在放（false ⇒ 声音已经放完了）
           ctx  = AudioContext 状态（suspended ⇒ 整个音频链路没跑起来） */
      rms: (() => { try { return Math.round(readRms() * 1000) / 1000 } catch { return null } })(),
      voiceBusy: Boolean(voiceBusy),
      ctx: audioCtx ? audioCtx.state : 'none',
      envPeak: voiceStats.envPeak,
    }
  } catch (e) { return { error: String(e?.message || e) } }
}

/* ⭐ 测试入口：让外部（离线测试/排障）能让她说一句话，然后采样嘴型。
 *  ⚠️ 只给测试用，正常运行不会调它 —— 正常说话走 sayIt()。 */
window.__petSay = (text, speed) => { try { sayIt(text, { speed }); return true } catch { return false } }
window.__petSayReady = true   // 自证：这一行真的执行到了（排障用）

/* ⭐ 测试入口：模拟"主人在输入框里连打几句"，用来验证不会只回第一句。
 *  ⚠️ 只给离线测试用；正常输入走 sendChat()。 */
window.__petChat = (text) => { try { return chatSend(String(text || '')) } catch (e) { return Promise.resolve({ ok: false, error: String(e?.message || e) }) } }
window.__petChatState = () => ({ busy: chatBusy, queued: chatQueue.slice(), max: CHAT_QUEUE_MAX })

/* ⭐ 排障口子：窗口的开关**送到了没有**（2026-10-26 加）。
 *
 *   🔴 为什么要这个：主人的开关"开了又自己关掉"曾经查了很久 ——
 *      真因是 PetHost 对家目录没有写权限，指令**从来没送达过 DSH**。
 *      而外面看"点了没反应"和"送达了但被顶回去"**长得一模一样**。
 *   ⇒ 所以她得能自报：指令发出去没有、DSH 收没收、失败几次。
 *   ⚠️ cmdPostFailed 是**累计**失败数，不是一次性计数（要看趋势，不是看瞬时值）。 */
window.__petExpressions = () => personaExpressions().map((e) => ({
  name: e.name, label: e.label || e.name, hold: e.hold || 0,
}))
window.__petExprState = () => ({ active: exprActive, until: exprUntil, now: Date.now(), startedAt: exprStartedAt, hold: exprHoldMs })
window.__petCmdState = () => ({
  chatViaDanmaku: chatViaDanmaku,
  danmakuMode: danmakuMode,
  voiceOn: Boolean(voiceOn),
  toolbar: Boolean(state.cfg && state.cfg.toolbar !== false),
  persona: state.persona,
  cmdPostFailed,            // HTTP 递指令累计失败次数（>0 就是送不到）
  lastCmdAt: window.__petLastCmdAt || 0,   // 最后一次发指令的时刻
})

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐ 主动陪伴（V1.1 陪伴系统）：页面侧接线
   ──────────────────────────────────────────────────────────────────────
   三件事：① 拉宿主写好的主动台词飘成弹幕；② 🛡 循环切陪伴模式；
   ③ 🎤 语音输入 → 识别文本走她自己的聊天管线回话。

   ## 为什么台词用轮询不用推送
     宿主 → 页面只有状态文件和 cmd 两条窄路，而台词带序列号、要求
     "不重发不漏发"，用 since=<seq> 增量拉最省事（跟 /pet/reply 一个路数）。

   ## 为什么弹幕只走 emitDanmaku
     它是弹幕交给 DOM 的唯一出口（轨道/池子/动画全在里面）。
     它在轨道占满时会返回 false ⇒ 台词不能直接丢，先进 companionDmQ，
     每秒 flush 一次、成功一条出一条 —— 和 dmQueue 的泵是同一个思想，
     但不并进去：那边是"她的话优先"，这边是"宿主的话慢慢飘"。
   ══════════════════════════════════════════════════════════════════════ */
let companionDmLastSeq = 0          // 已收到哪条（持久化，页面重载不重播）
let companionDmEpoch = ''           // 服务端实例 epoch；插件重启就换，旧游标必须清零
let companionDmTimer = null         // 队列的 flush 定时器（setTimeout 链）
let companionDmPolling = false      // 上一拍还没回来就不再发（慢响应时防止乱序回灌）
let companionDmErrLogged = false    // 只在首次失败打一条 console，之后静默
let companionDmClearAt = 0          // 服务端“离开视频清队列”的信号时间
const companionDmQ = []             // 轨道占满时先排队；上限 12，防积压刷屏
/* kind → 颜色：护体台词要一眼和普通弹幕分开（红=吓、橙=张力、蓝=棋局提示），
 * 其它 kind 不给色，让 emitDanmaku 自己挑（跟她的弹幕混着飘） */
const COMPANION_DM_COLOR = {
  horrorScare: '#ff6b6b',
  horrorTension: '#ffb84d',
  boardHint: '#7fd4ff',
  /* 自动攻略：金色，跟吐槽/护体一眼分开 */
  gameGuide: '#ffd24a',
  /* 重要信息播报：暖橙，和普通吐槽分开 */
  gameInfo: '#ffb84d',
}
/* 游戏情绪 → 颜色（跟 danmaku.html 同一套；没有 mood 的旧弹幕不受影响） */
const COMPANION_MOOD_COLOR = {
  happy: '#ffd24a',
  excited: '#ff9f43',
  nervous: '#ffb84d',
  scared: '#ff6b6b',
  proud: '#ffd24a',
  amused: '#ff8fa3',
  frustrated: '#c4a7ff',
  calm: '#7fe3ff',
}
function companionDmColor(kind, meta) {
  if (kind === 'gameGuide') return '#ffd24a'
  /* 护体/棋局这类"本身就是信号"的弹幕，颜色优先于情绪底色。 */
  if (COMPANION_DM_COLOR[kind]) return COMPANION_DM_COLOR[kind]
  if (meta && meta.mood && COMPANION_MOOD_COLOR[meta.mood]) return COMPANION_MOOD_COLOR[meta.mood]
  /* 没有明确情绪 meta 时，用当前情绪余温上色（看小说恐怖段=暗红、听音乐激情=橙）。 */
  if (curMoodStyle && curMoodStyle.dmColor) return curMoodStyle.dmColor
  return undefined
}
function companionDmFs(kind, meta) {
  if (kind === 'gameGuide') return 22
  if (kind === 'gameInfo') return 24
  const e = Number(meta && meta.energy)
  if (Number.isFinite(e)) return Math.round(20 + Math.max(0, Math.min(1, e)) * 12)
  if (curMoodStyle && Number.isFinite(Number(curMoodStyle.dmEnergy))) {
    return Math.round(18 + Math.max(0, Math.min(1, Number(curMoodStyle.dmEnergy))) * 14)
  }
  return undefined
}

/* ⭐ 2026-11-15 游戏陪伴 V2（契约 3.4）：播放节奏 / 超龄丢弃 / badge。
 *   · meta.playoutMs：这一条之后至少隔多久再放下一条（夹 80~3000ms）
 *   · 游戏类没有 playoutMs ⇒ 1200ms 兜底，不再 65ms 连发（dense 电影逻辑保持）
 *   · meta.maxAgeMs：普通句超龄直接丢；meta.important 不丢
 *   · meta.badge：文本末尾没有【badge】就拼上
 *   ⚠️ 只影响节奏/寿命/文案，emitDanmaku 的轨道/槽位/池子调用都不动。 */
const COMPANION_GAME_PLAYOUT_MS = 800
const COMPANION_GAME_MAX_AGE_MS = 5000
const COMPANION_GAME_IMPORTANT_MAX_AGE_MS = 15000
const COMPANION_PLAYOUT_MIN_MS = 80
const COMPANION_PLAYOUT_MAX_MS = 3000
/* 旧版固定 25 秒：留作 meta 异常时的最后硬上限，正常走 meta.maxAgeMs。 */
const COMPANION_LINE_HARD_MAX_AGE_MS = 25_000
const COMPANION_GAME_KINDS = { game: 1, gameGuide: 1, gameInfo: 1 }
function companionIsGameKind(kind) {
  return Boolean(COMPANION_GAME_KINDS[String(kind || '')])
}
function companionClampPlayoutMs(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.max(COMPANION_PLAYOUT_MIN_MS, Math.min(COMPANION_PLAYOUT_MAX_MS, Math.round(n)))
}
function companionPlayoutMs(item) {
  const meta = item && item.meta
  const explicit = companionClampPlayoutMs(meta && meta.playoutMs)
  if (explicit) return explicit
  if (item && companionIsGameKind(item.kind)) return COMPANION_GAME_PLAYOUT_MS
  return 0
}
function companionMaxAgeMs(item, gameDefaults) {
  const meta = item && item.meta
  const explicit = Number(meta && meta.maxAgeMs)
  if (Number.isFinite(explicit) && explicit > 0) {
    return Math.max(1, Math.min(COMPANION_LINE_HARD_MAX_AGE_MS, Math.round(explicit)))
  }
  if (!gameDefaults || !item || !companionIsGameKind(item.kind)) return 0
  return meta && meta.important ? COMPANION_GAME_IMPORTANT_MAX_AGE_MS : COMPANION_GAME_MAX_AGE_MS
}
/* 电影弹幕四档（和 lib/pet-movie-density.mjs 同一套）——局域页也按 meta.density 走。 */
const LOCAL_MOVIE_DENSITY_PROFILE = {
  low:    { gapMs: 600, burst: 2 },
  normal: { gapMs: 280, burst: 4 },
  high:   { gapMs: 160, burst: 6 },
  shield: { gapMs: 90,  burst: 8 },
}
function movieDensityOfLocal(meta) {
  const d = String(meta && meta.density || '')
  return LOCAL_MOVIE_DENSITY_PROFILE[d] || null
}
function companionAgeMs(item) {
  const meta = item && item.meta
  const dueAt = Number(meta && meta.dueAt)
  if (Number.isFinite(dueAt) && dueAt > 0) return Math.max(0, Date.now() - dueAt)
  const at = Number(item && item.at)
  if (!Number.isFinite(at) || at <= 0) return null
  return Math.max(0, Date.now() - at)
}
function companionLineExpired(item, gameDefaults, keepImportant) {
  const maxAge = companionMaxAgeMs(item, gameDefaults)
  if (!maxAge) return false
  const meta = item && item.meta
  const dueAt = Number(meta && meta.dueAt)
  if (Number.isFinite(dueAt) && dueAt > 0) {
    if (Date.now() < dueAt) return false
    return Date.now() - dueAt > maxAge
  }
  if (keepImportant !== false && item && item.meta && item.meta.important) return false
  const age = companionAgeMs(item)
  return age !== null && age > maxAge
}
function companionBadgeText(text, meta) {
  const raw = meta && meta.badge
    ? String(meta.badge).replace(/^【|】$/g, '').trim()
    : ''
  if (!raw) return String(text || '')
  const label = '【' + raw + '】'
  const s = String(text || '')
  return s.slice(-label.length) === label ? s : s + label
}

function companionDmSeqLoad() {
  try { return Number(localStorage.getItem('pet-dm-seq')) || 0 } catch { return 0 }
}
function companionDmSeqSave(n) {
  try { localStorage.setItem('pet-dm-seq', String(n)) } catch { /* 隐身模式等存不了：退化为本次会话内去重 */ }
}

function companionDmFlush() {
  companionDmTimer = null
  if (danmakuMode !== 'local') { companionDmQ.length = 0; return }
  if (!companionDmQ.length) return
  /* ⭐ 2026-11-22：电影句按 meta.density 四档 + meta.dueAt 到点发。
   *   旧版 normal 固定 1000ms 一条，是局域页最大瓶颈，已删。 */
  while (companionDmQ.length && companionLineExpired(companionDmQ[0])) companionDmQ.shift()
  if (!companionDmQ.length) return
  const head = companionDmQ[0]
  const headMovie = movieDensityOfLocal(head.meta)
  if (headMovie && Number(head.meta && head.meta.dueAt) > Date.now() + 20) {
    companionDmTimer = setTimeout(companionDmFlush, Math.min(120, Math.max(20, Number(head.meta.dueAt) - Date.now())))
    return
  }
  const dense = companionDmQ.some((x) => x && (
    x.density === 'high' || x.density === 'shield'
    || x.kind === 'game' || x.kind === 'gameGuide' || x.kind === 'gameInfo'
  ))
  const burst = headMovie ? headMovie.burst : 1
  let sent = 0
  let lastSent = null
  for (let i = 0; i < burst && companionDmQ.length; i++) {
    while (companionDmQ.length && companionLineExpired(companionDmQ[0])) companionDmQ.shift()
    if (!companionDmQ.length) break
    const it = companionDmQ[0]
    const movie = movieDensityOfLocal(it.meta)
    if (movie && Number(it.meta && it.meta.dueAt) > Date.now() + 20) break
    if (!emitDanmaku({ ...it, text: companionBadgeText(it.text, it.meta) })) break
    companionDmQ.shift()
    lastSent = it
    sent++
  }
  if (companionDmQ.length) {
    const lastMovie = lastSent ? movieDensityOfLocal(lastSent.meta) : null
    const playoutMs = lastSent ? companionPlayoutMs(lastSent) : 0
    const nextMs = lastMovie ? lastMovie.gapMs : (playoutMs || (dense ? (65 + Math.random() * 30) : 1000))
    companionDmTimer = setTimeout(companionDmFlush, sent ? nextMs : 60)
  }
}

function companionDmEnqueue(item) {
  const it = item || {}
  /* 🔴 2026-11-17：攻略正文按标点折成多行（\n）。局域弹幕没有原生多行位图，
   *   直接画会被 #danmaku 的 overflow:hidden 裁掉后半截 —— 这里按行拆成多条，
   *   每条都短、都能完整显示；标签只留最后一行。 */
  const rawText = String(it.text || '')
  if (rawText.indexOf('\n') >= 0) {
    const bits = rawText.split('\n').map((x) => String(x || '').trim()).filter(Boolean)
    if (bits.length > 1) {
      for (let i = 0; i < bits.length; i++) {
        companionDmEnqueue({
          ...it,
          text: bits[i],
          meta: i === bits.length - 1
            ? it.meta
            : (it.meta ? { ...it.meta, badge: undefined } : null),
        })
      }
      return
    }
  }
  /* 🔴 2026-11-12 主人要「每秒十几条」：
   *   原来上限 **12**、flush 间隔 **1000ms** ⇒ 每秒最多 12 条，实际更少。
   *   高密度（电影 high/shield）时放大到 120，间隔压到 120ms。
   *   普通情况保持原样（不打扰）。
   * 🔴 2026-11-16 实机「弹幕帧数好低」：游戏类也要放宽 ——
   *   游戏每 4 秒产 6~8 句，页面按 meta.playoutMs（1200ms）一条条放，
   *   12 条上限 10 秒就满，之后新台词进来就挤掉旧的（看着像"跳字"、密度也上不去）。
   *   有 meta.playoutMs 的（游戏/电影，本来就是按节奏放的）给 200 条缓冲，
   *   其余仍是 12 条（主动搭话本来就不密，不需要大缓冲）。 */
  const metaDensity = String((it.meta && it.meta.density) || it.density || '')
  const dense = metaDensity === 'high' || metaDensity === 'shield'
  const movie = movieDensityOfLocal(it.meta)
  const paced = Boolean(it.meta && Number(it.meta.playoutMs) > 0) || it.kind === 'game'
  const cap = movie ? 2000 : dense ? 600 : paced ? 200 : 12
  if (companionDmQ.length >= cap) companionDmQ.shift()
  /* ⭐ 2026-11-15 契约 3.4：meta 原样保留（playoutMs/maxAgeMs/badge）；
   *   入队时刻也记下来 —— item.at 页面不一定有，缺了就补 now。 */
  it.meta = it.meta || null
  if (!Number.isFinite(Number(it.at)) || Number(it.at) <= 0) it.at = Date.now()
  it.companion = true          // 电影/联动来源：离开视频时可单独清掉
  /* ⭐ 2026-11-15：重要信息（gameInfo/gameGuide）必须停一下 —— 即使主人
   *  全局选了「飘过」，也不能把它卷走。forceForm 会让 pickDanmakuForm 用
   *  meta.form=top，不受全局出现方式影响。 */
  if (it.meta && it.meta.important && it.meta.form) it.forceForm = true
  /* ⭐ 高密度：走 pickDenseForm（滚动只占三成，其余给 top/bottom/pop ——
   *   它们有独立槽位/网格，吞吐上限远高于滚动轨道）。 */
  if (!it.form) it.form = dense ? pickDenseForm(it) : pickDanmakuForm(it)
  it.forceForm = dense   // 高密度走自己的 form，不被全局「飘过」覆盖
  /* 情绪影响"怎么飘"：恐怖=原地冒出，悲伤=停一下，兴奋=飘过（只在「混合」时生效）。
   * ⚠️ 高密度时**不让情绪覆盖 form** —— 否则情绪一来全变成 top/pop，
   *   反而把密度压回去（top 只有 3 个槽）。 */
  if (!dense && curMoodStyle && curMoodStyle.dmForm && normalizeGlobalDanmakuForm(danmakuForm) === 'mix') {
    const mf = curMoodStyle.dmForm === 'fixed' ? 'top' : curMoodStyle.dmForm
    if (['scroll', 'pop', 'top', 'bottom'].includes(mf)) it.form = mf
  }
  companionDmQ.push(it)
  const flushMs = movie ? 20 : (dense ? 120 : 1000)
  if (!companionDmTimer) companionDmTimer = setTimeout(companionDmFlush, flushMs)
}

/** 排障：陪伴弹幕队列 —— 队列长度、下一条 age、下一条的 playoutMs。 */
window.__petDmQueue = () => {
  const it = companionDmQ[0] || null
  const age = companionAgeMs(it)
  return {
    length: companionDmQ.length,
    queueLength: companionDmQ.length,
    nextAgeMs: age,
    nextAge: age,
    playoutMs: it ? companionPlayoutMs(it) : 0,
    nextKind: it ? String(it.kind || '') : '',
    nextAt: it && Number(it.at) > 0 ? Number(it.at) : null,
    mode: danmakuMode,
    timer: Boolean(companionDmTimer),
  }
}

async function pollCompanionDm() {
  if (companionDmPolling) return
  companionDmPolling = true
  try {
    const r = await fetch(apiBase() + '/pet/companion/dm?since=' + companionDmLastSeq, { cache: 'no-store' })
    if (!r.ok) throw new Error('HTTP ' + r.status)
    const j = await r.json()
    if (!j || !j.ok) return
    /* epoch 变了 = 插件进程重启过 ⇒ 服务端 seq 从头开始，旧游标作废。 */
    if (j.epoch && j.epoch !== companionDmEpoch) {
      companionDmEpoch = String(j.epoch)
      companionDmLastSeq = 0
      try { localStorage.setItem('pet-dm-epoch', companionDmEpoch) } catch { }
    }
    /* ⭐ 2026-11-06：离开视频时服务端会发 clear token。
     *   只清服务端不够——页面本地 companionDmQ 里已经取到的旧片弹幕还得清。 */
    const clearAt = Number(j.clear && j.clear.at)
    if (clearAt > companionDmClearAt) {
      companionDmClearAt = clearAt
      /* 四层一起清：队列（dmQueue 里带 companion 的）+ companionDmQ + 已经在飞的 DOM。 */
      clearDanmakuNow('movie-leave', String(j.clear && j.clear.kind || ''))
      try { localStorage.setItem('pet-dm-clear-at', String(clearAt)) } catch { }
    }
    /* 🔴 2026-11-03：插件重启后 /pet/companion/dm 的 seq 从 1 重新开始，
       而页面 localStorage 里还记着上一轮的旧游标（比如 37）⇒ since 永远
       大于服务端最大 seq ⇒ 一条都拉不到。发现服务端 next 比本地游标小就清零重取。 */
    if (typeof j.next === 'number' && j.next < companionDmLastSeq) companionDmLastSeq = 0
    /* 🔴 弹幕关着（danmakuMode === 'off'）时：台词照收、位点照推进，但一条不飘。
     *   不飘是怕"她开弹幕那刻积压的全涌出来"；照推进是怕同一批台词下次再拉一遍。
     *   位点必须一直走 —— off 期间停手，等她开弹幕就只看得到新台词。 */
    /* 只有局域模式才在本窗口画；full 由 danmaku.html 自己的 /pet/speech/dm 和
     * /pet/companion/dm 轮询负责，这里再画就是重复的局域弹幕。 */
    const show = danmakuMode === 'local'
    for (const line of (j.lines || [])) {
      if (!show) continue
      if (!line || !line.text) continue
      /* ⭐ 2026-11-15 契约 3.4：旧游戏台词不再固定 25 秒丢 —— 改按
       *   line.meta.maxAgeMs（缺省：游戏普通 5000ms、important 15000ms）。
       *   25 秒只作为 meta 异常时的最后硬上限。没有 at 的旧服务端条目不算年龄、不误丢。 */
      if (companionLineExpired(line, true, false)) continue
      companionDmEnqueue({
        text: String(line.text),
        kind: String(line.kind || ''),
        strong: true,
        color: companionDmColor(line.kind, line.meta),
        fs: companionDmFs(line.kind, line.meta),
        meta: line.meta || null,
        at: Number(line.at) || Date.now(),
        /* 🔴 2026-11-12 主人要「满屏十几条/秒」：
         *   电影那边每条弹幕的 meta 里**早就带着 density**（normal/high/shield），
         *   但页面从来没读过它 —— 这就是"代码里都写好了，只是没调用"。
         *   ⇒ 现在把它带到 form 选择上：高密度走 pickDenseForm（滚动只占三成，
         *     其余分给 top/bottom/pop，它们有独立槽位，吞吐上限高得多）。 */
        density: String((line.meta && line.meta.density) || '').toLowerCase() || '',
      })
    }
    if (typeof j.next === 'number') {
      companionDmLastSeq = j.next
      companionDmSeqSave(j.next)
    }
  } catch (e) {
    // 宿主没起 / 陪伴接口不在 = 常态路径之一，静默；首条失败打一条，排障时好分清"通了没"
    if (!companionDmErrLogged) {
      companionDmErrLogged = true
      console.warn('[companion-dm] 拉取失败（后续静默）：', e && e.message)
    }
  } finally {
    companionDmPolling = false
  }
}

/* ══════════════════════════════════════════════════════════════════════
   重要信息播报（宿主 SpeechQueue）：语音先播完，弹幕才放行下一条
   ──────────────────────────────────────────────────────────────────────
   · 语音在桌宠主窗口放（AudioContext 在这里，用户手势也已发生过）
   · 全屏弹幕在另一个隐藏 WebView，不能跨窗口共享播放状态 ⇒ 宿主队列 + ack
   · 没开语音：按字数估阅读时间，仍按节奏滚动，不假装出声
   ══════════════════════════════════════════════════════════════════════ */
let speechPolling = false
let speechPollSeq = 0
let speechTimer = null
let speechLastAck = 0

function speechReadingMs(text) {
  return Math.min(15000, 900 + String(text || '').length * 170)
}

/* ⭐⭐ 2026-11-16 实机反馈「气泡语音是几分钟之前的」。
 *   宿主队列现在会清超龄条目（pet-speech.mjs 的 dropExpired），
 *   但还有两个漏口子必须在页面堵：
 *     ① 条目刚被取到、宿主那一拍还没清 —— 页面得自己再判一次龄；
 *     ② 看门狗超时后不 ack ⇒ 宿主 60 秒租约到期把它放回队列 ⇒ **重播**。
 *   ⚠️ 语音侧 important **不豁免**：弹幕补一条旧的无所谓，出声不行。
 *   规则跟宿主一致：只对带 meta.maxAgeMs 的条目判龄，倍数/上下限同一套。 */
const SPEECH_AGE_MIN_MS = 10_000
const SPEECH_AGE_MAX_MS = 20_000
function speechAgeLimitOf(item) {
  const raw = Number(item && item.meta && item.meta.maxAgeMs)
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(SPEECH_AGE_MAX_MS, Math.max(SPEECH_AGE_MIN_MS, raw * 3))
}
/** 这条语音是不是已经过时了（过时就不许出声、不许冒泡）。 */
function speechItemExpired(item) {
  const limit = speechAgeLimitOf(item)
  if (!limit) return false
  const created = Number(item && item.createdAt)
  if (!Number.isFinite(created) || created <= 0) return false
  return Date.now() - created > limit
}
/* 在途条目 id：看门狗强制放弃时必须补一个 drop-ack，否则宿主 60 秒后又发回来。 */
let speechInflightId = 0
async function ackSpeechDropped(id) {
  const base = apiBase()
  if (!base || !id) return
  try {
    await voiceWithTimeout(fetch(base + '/pet/speech/ack', {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, instance: petInstance, drop: true }),
    }), 3000, 'speech-ack-drop')
  } catch { /* 丢不掉也没关系：宿主侧超龄闸会收掉它 */ }
}

async function pollSpeechOnce() {
  /* 她正在说/直播三段播报/气泡逐字时先不抢；等下一拍（队列在宿主里不会丢）。 */
  if (speechPolling || speechBusy || voiceBusy || spk3Busy || bubbleTyping || liveCurrent || hasLivePending()) return
  speechPolling = true
  const pollId = ++speechPollSeq
  try {
    const base = apiBase()
    if (!base) return
    /* ⭐ 2026-11-14：轮询本身也必须有时限 —— fetch 挂住时 speechPolling 会永远 true。 */
    const r = await voiceWithTimeout(
      fetch(base + '/pet/speech/next?instance=' + encodeURIComponent(petInstance), { cache: 'no-store' }),
      5000, 'speech-next')
    if (!r.ok) return
    const j = await r.json().catch(() => null)
    const item = j && j.item
    if (!item || !item.id) return
    /* ⭐ 2026-11-16：取到就先判龄 —— 超龄的直接 drop-ack 掉，连合成都不做。
     *   这是「几分钟前的画面别念出来」的最后一道闸（宿主闸管队列，管不到这一拍）。 */
    if (speechItemExpired(item)) {
      try { window.__petLog && window.__petLog('语音过期丢弃：' + String(item.text || '').slice(0, 20)) } catch { }
      await ackSpeechDropped(item.id)
      return
    }
    speechBusy = true
    speechBusySince = Date.now()
    speechBusyMaxMs = 30000
    speechInflightId = Number(item.id) || 0
    const speechSid = ++speechSession
    try {
      /* 🔴 2026-11-07 主人定规矩：**只要出声，头上一定要有气泡显示她说什么**。
       *   以前只给"搭档的相声词"补气泡 ⇒ 主宠的相声、游戏重要播报
       *   全是"有声音、头上没字"。
       *   ⚠️ 气泡必须覆盖**合成 + 播放**的整段时间：合成可能要 3~4 秒，
       *      如果按"阅读时长"先冒，声音还没开始气泡就没了。
       *      ⇒ 等音频长度量出来后再挂气泡（见下面 totalMs）。 */
      if (voiceOn && Array.isArray(item.segments) && item.segments.length) {
        /* 合成并行、播放串行；系统音闭嘴，小鱼正文才驱动嘴型。
         *  ⭐ 双桌宠：搭档窗口里她自己的词（role=partner）就是"正文"——
         *     用她自己的语音档案（voice/pitch/rate）说、动她自己的嘴；
         *     主宠窗口保持旧三段播报语义（system/partner 都算旁白音）。 */
        const isPartnerInst = petInstance === 'partner'
        const myVoice = (voiceProfile && voiceProfile.voice) || voiceName
        const myPitch = voiceProfile && voiceProfile.pitch
        const myRate = voiceProfile && voiceProfile.rate
        const segs = item.segments.map((seg) => (isPartnerInst && seg && seg.role === 'partner') ? { ...seg, role: 'main' } : seg)
        const bufs = await Promise.all(segs.map((seg) => {
          const voice = seg && (seg.role === 'system' || (!isPartnerInst && seg.role === 'partner')) ? voiceSystem : myVoice
          return synthOneSegment(String(seg && seg.text || ''), { voice, pitch: myPitch, rate: myRate }).catch(() => null)
        }))
        /* 气泡挂到"真的开始出声"这一拍，时长 = 各段音频总长 + 余量。
         * 这样合成慢也不会出现"声音还在放、头上已经没字"。 */
        const totalAudioMs = bufs.reduce((n, b) => n + (b && Number(b.duration) > 0 ? Number(b.duration) * 1000 : 0), 0)
        /* 看门狗已经把这一轮判死 ⇒ 合成结果丢掉，不许再出声（否则旧轮突然说话很吓人）。 */
        if (speechSid !== speechSession) return
        if (String(item.text || '').trim()) {
          try { bubble(String(item.text || ''), Math.max(2500, Math.round(totalAudioMs) + 1200), PRIO.say) } catch { }
        }
        for (let i = 0; i < segs.length; i++) {
          if (speechSid !== speechSession) return
          const seg = segs[i]
          const buf = bufs[i]
          if (!buf) continue
          if (seg && (seg.role === 'system' || seg.role === 'partner')) { spk3Busy = true; voiceBusy = false }
          else { spk3Busy = false; voiceBusy = true }
          await playDecodedSegment(buf)
        }
      } else {
        if (String(item.text || '').trim()) {
          try { bubble(String(item.text || ''), Math.max(2500, speechReadingMs(item.text)), PRIO.say) } catch { }
        }
        await new Promise((resolve) => setTimeout(resolve, speechReadingMs(item.text)))
      }
      /* ⭐ 2026-11-08：拍与拍之间留呼吸（脱口秀 callback 要留白）。
       *   meta.pauseMs 由宿主给（观察/前提 400ms、递进 250ms、callback 800ms）；
       *   不传就是 0（普通播报行为完全不变）。 */
      const tailPause = Math.max(0, Math.min(2000, Number(item.meta && item.meta.pauseMs) || 0))
      if (tailPause) await new Promise((resolve) => setTimeout(resolve, tailPause))
      /* 局域弹幕在主窗口自己放；全屏弹幕由 danmaku.html 轮询 /pet/speech/dm 放。 */
      if (danmakuMode !== 'full') {
        try {
          /* 🔴 2026-11-17：攻略正文可能带换行（两行才不被窗口裁）。
           *   局域没有原生多行位图 ⇒ 按行拆成多条，每条都完整；标签只留最后一行。 */
          const dmText = String(item.text || '')
          const dmParts = dmText.split('\n').map((x) => String(x || '').trim()).filter(Boolean)
          const dmList = dmParts.length ? dmParts : [dmText]
          for (let di = 0; di < dmList.length; di++) {
            const dmMeta = (di === dmList.length - 1)
              ? (item.meta || null)
              : (item.meta ? { ...item.meta, badge: undefined } : null)
            emitDanmaku({
              text: dmList[di],
              strong: true,
              color: companionDmColor(item.kind, item.meta),
              fs: companionDmFs(item.kind, item.meta),
              /* ⭐ 重要信息：固定 top / holdMs，局域模式也要停一下。 */
              meta: dmMeta,
              form: (item.meta && item.meta.form) || undefined,
              forceForm: Boolean(item.meta && item.meta.important && item.meta.form),
              holdMs: item.meta && item.meta.holdMs,
              density: (item.meta && item.meta.density) || '',
            })
          }
        } catch { /* 主窗口弹幕轨道满了就只保留全屏那条，不阻塞 ack */ }
      }
      speechLastAck = Date.now()
      try {
        await voiceWithTimeout(fetch(base + '/pet/speech/ack', {
          method: 'POST', cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: item.id, instance: petInstance }),
        }), 5000, 'speech-ack')
      } catch { /* ack 失败：宿主 60 秒租约到期会重发，不会永久堵死 */ }
      speechInflightId = 0
    } finally {
      /* 只有"我还是这一代"才允许收尾：看门狗已经强制释放过的旧轮，
         醒来后不许把新一代的 speechBusy / spk3Busy 清掉。 */
      if (speechSid === speechSession) {
        speechBusySince = 0
        speechBusyMaxMs = 30000
        spk3Busy = false
        voiceBusy = false
        speechBusy = false
      }
    }
  } catch { /* 宿主没起/接口不在：静默，跟 companion 轮询一个待遇 */ }
  finally { if (pollId === speechPollSeq) speechPolling = false }
}

speechTimer = setInterval(pollSpeechOnce, 700)

/* ══════════════════════════════════════════════════════════════════════════
   ⭐⭐ 2026-11-08 第一阶段：她要动危险东西时，用**自己的话**问主人
   ──────────────────────────────────────────────────────────────────────────
   主人定的：「是她在问你，不是系统在弹窗」。
   ⇒ 宿主那边把问话挂在 /pet/hands/state 的 ask.pending 里，
     这里 3 秒兜底轮一次（正常走状态推送 j.ask）；有新问话就显示 #pet-ask
     （一句话 + 两个按钮），点了 POST /pet/hands/answer 回去。
   ⚠️ 60 秒不答 = 宿主按"算了"处理（默认不做，不默认执行）。
   ══════════════════════════════════════════════════════════════════════════ */
let askShownId = ''
let askPolling = false
/* 刚点过的问话 id（宿主还没处理完时，轮询会再看到它 —— 不许把框又弹回来）。
 * 实测问题：点「做吧」→ 立刻隐藏 → 1 秒后轮询仍看到同一条 pending ⇒ 框又冒出来，
 * 主人会以为没点上，连点两次。 */
const askJustAnswered = new Map()
const ASK_ANSWER_GUARD_MS = 5_000

function renderAsk(q) {
  const box = document.getElementById('pet-ask')
  const txt = document.getElementById('pet-ask-text')
  const btns = document.getElementById('pet-ask-btns')
  if (!box || !txt || !btns) return
  if (!q) { box.style.display = 'none'; askShownId = ''; return }
  txt.textContent = String(q.text || '')
  btns.innerHTML = ''
  for (const a of (Array.isArray(q.actions) ? q.actions : [{ id: 'yes', label: '做吧' }, { id: 'no', label: '算了' }])) {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.choice = String(a.id || '')
    b.textContent = String(a.label || '')
    b.addEventListener('click', (ev) => {
      ev.stopPropagation()
      answerAsk(String(a.id || ''))
    })
    btns.appendChild(b)
  }
  box.style.display = 'block'
  askShownId = String(q.id || '')
}

/** ⭐ 2026-11-08：把推送里带的问话铺到 #pet-ask（pollAskOnce 降为 3s 兜底）。
 *  j.ask 可能是单条 {id,text,actions}，也可能是 /pet/hands/state 的 {pending:[…]}。
 *  · 同一条已在显示 ⇒ 不重绘（重绘会闪，还会换掉主人正在点的按钮）
 *  · 刚点过的 5 秒内 ⇒ 不弹回来（askJustAnswered 防抖）
 *  · null/undefined ⇒ 清掉
 */
function applyAskFromState(j) {
  const raw = j ? j.ask : null
  if (raw === null || raw === undefined) {
    if (askShownId) renderAsk(null)
    return
  }
  const list = Array.isArray(raw.pending) ? raw.pending : [raw]
  const now = Date.now()
  const ask = list.find((x) => {
    if (!x) return false
    const at = askJustAnswered.get(String(x.id))
    return !(at && now - at < ASK_ANSWER_GUARD_MS)
  }) || null
  if (!ask) {
    if (askShownId) renderAsk(null)
    return
  }
  const id = String(ask.id || '')
  if (!id || id === askShownId) return
  renderAsk(ask)
}

async function answerAsk(choice) {
  const id = askShownId
  renderAsk(null)
  if (!id) return
  askJustAnswered.set(id, Date.now())
  try {
    const base = apiBase()
    if (!base) return
    await fetch(base + '/pet/hands/answer', {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, choice: choice === 'yes' ? 'yes' : 'no' }),
    })
  } catch { /* 宿主没起：就当没点，它 60 秒后按"算了"处理 */ }
}

async function pollAskOnce() {
  if (askPolling) return
  askPolling = true
  try {
    const base = apiBase()
    if (!base) return
    const r = await fetch(base + '/pet/hands/state', { cache: 'no-store' })
    if (!r.ok) return
    const j = await r.json().catch(() => null)
    const list = (j && j.ask && Array.isArray(j.ask.pending)) ? j.ask.pending : []
    /* 过滤掉刚点过的（宿主还没来得及处理完） */
    const now = Date.now()
    for (const [k, at] of askJustAnswered) if (now - at > ASK_ANSWER_GUARD_MS) askJustAnswered.delete(k)
    const first = list.find((x) => x && !askJustAnswered.has(String(x.id))) || null
    /* 已经在显示同一条就不重绘（重绘会闪，还会把主人正在点的按钮换掉）。 */
    if (first && String(first.id) === askShownId) return
    if (!first && !askShownId) return
    renderAsk(first)
  } catch { /* 静默：跟其它轮询一个待遇 */ }
  finally { askPolling = false }
}

setInterval(pollAskOnce, 3_000)

/* ── 🛡 模式循环（off→companion→horror→board→silent→off） ── */
/* companionModeCache 在上面（applyPushedState 之前）已声明 —— 不能挪回来。 */
const COMPANION_MODE_CN = {
  off: '关', companion: '陪伴', horror: '护体', board: '棋局', silent: '静默', passive: '只看',
}
const COMPANION_MODE_EMOJI = {
  off: '🛡', companion: '🛡💬', horror: '🛡🧟', board: '🛡♟', silent: '🛡🔇',
}

function updateCompanionButton() {
  const btn = document.querySelector('#toolbar [data-act="companion"]')
  if (!btn) return
  btn.textContent = COMPANION_MODE_EMOJI[companionModeCache] || '🛡'
  btn.title = '陪伴：' + (COMPANION_MODE_CN[companionModeCache] || companionModeCache)
}

function companionCycleMode() {
  const order = ['off', 'companion', 'horror', 'board', 'silent']
  const idx = order.indexOf(companionModeCache)
  // 缓存里是面板切的 passive 等表外值时 idx=-1 ⇒ 回到 off（顺序里没有它，不硬编）
  const next = order[(idx + 1) % order.length]
  fetch(apiBase() + '/pet/companion/mode', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: next }),
  }).then((r) => r.json()).then((j) => {
    // 服务端说了算：它确认 set 是什么就记什么（本地模式和宿主状态只有一个真相）
    companionModeCache = (j && j.ok && typeof j.set === 'string') ? j.set : next
    updateCompanionButton()
    console.log('[companion] 模式 →', companionModeCache)
  }).catch((e) => console.warn('[companion] 切换失败：', e && e.message))
}

/* ── 🎤 语音输入（点一下开始；说完停一下会自动发，再点一下也能停） ──
 * 为什么不用"按住"：分层窗上鼠标事件会被宿主抢焦点打断，mouseup 常丢，
 * toggle 在两种窗口形态下都稳（宿主端右键菜单也是同款教训）。
 *
 * 2026-11-20 重做（主人说"用麦克风说话小鱼听不见"）：
 *   ① 录音用 timeslice 持续收数据 —— 只靠 stop 时那一个 dataavailable，
 *      WebView2/Chromium 在长录音上会偶发空 blob；
 *   ② 先 recorder.stop()，等 onstop 收到最后一段再关麦克风轨道，
 *      以前先关轨道会把最后一段直接掐掉；
 *   ③ 用 AnalyserNode 做音量表 + 静音自动收尾（Handy/Silero 同款思路）：
 *      说话时状态点跟着音量呼吸，停 1 秒自动发出去，不用再点第二下；
 *   ④ 没听到声音/没听清分清楚，不再只显示一句"识别失败"。 */
/* 2026-11-20：中文识别换 SenseVoice 后，判停也按正常说话节奏放宽。
   650ms 太急，中文换气/想词常停 0.6~1s，会被切成半句 —— 这是「听不准」
   的主要来源之一。现在 1s 静音才收尾，音量阈值也放低，让小声说话能被听见。 */
const VOICE_SPEECH_RMS = 0.010      // 说话音量阈值（0..1；开 AGC 后普通说话约 0.02~0.1）
const VOICE_AUTO_STOP_MS = 1000     // 说完后静音多久自动收尾（正常换气不打断句子）
const VOICE_MIN_MS = 600            // 太短的录音不自动停（避免刚开麦就结束）
const VOICE_MAX_MS = 30000          // 最长录 30 秒，防止忘记停
const VOICE_NO_SPEECH_MS = 6000     // 6 秒一直没人声就收，别让麦克风空转
const VOICE_CHAT_PLACEHOLDER = '跟小鱼说句话…'

let voiceRecActive = false          // 已在录（或正在开麦）—— 防开麦 await 期间连点开两条流
let voiceRecToken = 0               // 开麦是异步的；token 防"还没开完就被点停"后偷偷开录
let mediaRec = null
let mediaStream = null
let mediaChunks = []
let voiceRecMime = 'audio/webm'
let voiceStopTimer = null
let voiceAudioCtx = null
let voiceAnalyser = null
let voiceLevelTimer = null
let voiceHeardSound = false
let voiceSilenceSince = 0
let voiceStartedAt = 0
let voicePlaceholder = ''
let voiceAbort = false              // 挂断时丢弃还没发出去的录音
let voiceCallActive = false         // 小鱼通话卡是否开着
let voiceCallSeq = 0                // 每次挂断+1，异步轮次回来发现自己过期就停
let voiceEchoTimer = null
let voicePauseForCall = false       // 豆包开口时强行停掉正在录的悄悄话（丢弃，不发送）

function voiceHudEl() { return document.getElementById('voice-hud') }
function voiceEchoEl() { return document.getElementById('voice-echo') }
/** 通话卡抬头：普通小鱼通话 / 豆包通话中的悄悄话，一眼能分清。 */
function updateVoiceHudKicker() {
  const el = document.querySelector('#voice-hud .vh-kicker')
  if (!el) return
  el.textContent = voiceCallMode ? '小鱼 · 悄悄话（豆包听不见）' : '小鱼 · 通话中'
}
function voiceHudState(state, label) {
  const el = voiceHudEl()
  if (!el) return
  el.classList.toggle('listening', state === 'listening')
  el.classList.toggle('thinking', state === 'thinking')
  el.classList.toggle('speaking', state === 'speaking')
  const l = document.getElementById('voice-hud-label')
  if (l && label) l.textContent = label
}
function voiceHudShow() {
  const el = voiceHudEl()
  if (!el) return
  updateVoiceHudKicker()
  el.classList.add('on')
  voiceHudState('listening', voiceCallMode ? '在听你说（豆包听不见）' : '在听…')
  try { if (typeof petReportRects === 'function') petReportRects() } catch { }
}
function voiceHudHide() {
  const el = voiceHudEl()
  if (el) el.classList.remove('on')
  try { if (typeof petReportRects === 'function') petReportRects() } catch { }
}
function voiceHudLine(which, text) {
  const el = document.getElementById(which === 'pet' ? 'voice-hud-pet' : 'voice-hud-user')
  if (!el) return
  const t = String(text || '').trim()
  el.textContent = t
  el.classList.toggle('on', Boolean(t))
}
function voiceEchoShow(text, label) {
  const el = voiceEchoEl()
  if (!el) return
  const t = String(text || '').trim()
  if (!t) return
  el.textContent = String(label || '你：') + t
  el.style.display = 'block'
  if (voiceEchoTimer) clearTimeout(voiceEchoTimer)
  voiceEchoTimer = setTimeout(() => {
    try { el.style.display = 'none' } catch { }
    voiceEchoTimer = null
  }, 3200)
}
/** 开麦前顺手让后端把常驻 ASR worker 热起来；失败不影响录音。 */
function voiceWarmWorker() {
  try {
    fetch(apiBase() + '/pet/voice/warm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => { })
  } catch { }
}

/** 记住物理麦克风（不是 CABLE 虚拟线），豆包通话时用它听主人。 */
async function rememberRealMicDevice() {
  if (realMicDeviceId) return realMicDeviceId
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return ''
    let list = await navigator.mediaDevices.enumerateDevices()
    let inputs = (list || []).filter((d) => d && d.kind === 'audioinput')
    /* 普通模式下如果设备标签还没解锁，先请求一次权限；豆包通话中绝不这样做 ——
       此时默认录音已经是 CABLE Output，请求默认麦会拿到虚拟回环。 */
    if (!voiceCallMode && inputs.some((d) => !d.label)) {
      try {
        const tmp = await navigator.mediaDevices.getUserMedia({ audio: true })
        tmp.getTracks().forEach((t) => t.stop())
      } catch { }
      list = await navigator.mediaDevices.enumerateDevices()
      inputs = (list || []).filter((d) => d && d.kind === 'audioinput')
    }
    const labeled = inputs.filter((d) => d.label)
    const physical = labeled.filter((d) => {
      const id = String(d.deviceId || '')
      const label = String(d.label || '')
      if (!id || id === 'default' || id === 'communications') return false
      if (/^(默认值|通信)\s*-/.test(label)) return false
      return !/CABLE|VB-Audio|Virtual|虚拟|Loopback/i.test(label)
    })
    const hit = physical.find((d) => /Realtek|Microphone|麦克风|Array|Headset|耳机/i.test(String(d.label || '')))
      || physical[0]
    if (hit && hit.deviceId) {
      realMicDeviceId = String(hit.deviceId)
      try { localStorage.setItem('pet-real-mic-id', realMicDeviceId) } catch { }
    }
  } catch { }
  return realMicDeviceId
}

function voiceRecBtn() { return document.getElementById('chat-mic') }
function voiceRecTitle(t) {
  const b = voiceRecBtn()
  if (b) { b.title = t; b.setAttribute('aria-label', t) }
}
/** 语音失败的提示不能只藏在 tooltip 里（不悬停根本看不见）。
 *  临时写进输入框占位符，主人一眼就能看到"是没听到，还是没听清"。 */
function voiceNotice(text) {
  voiceRecTitle('🎙 ' + text)
  if (!chatInput) return
  const fallback = voicePlaceholder || VOICE_CHAT_PLACEHOLDER
  chatInput.placeholder = '🎙 ' + text
  setTimeout(() => {
    try {
      if (chatInput && chatInput.placeholder === '🎙 ' + text) chatInput.placeholder = fallback
    } catch { }
  }, 4500)
}
/** 输入框左侧那个状态点：灰=待机 / 青=在听 / 橙=在说。
 *  ⚠️ 只切 class，不碰布局 —— 状态点 7px，永远占位，不会让输入框跳。
 *  录音时额外用 --mic-level 让点跟着音量呼吸：主人一眼能看出"她在听"。 */
function setChatDot(mode) {
  try {
    const w = document.getElementById('talk-wrap')
    if (!w) return
    w.classList.toggle('listening', mode === 'listening')
    w.classList.toggle('speaking', mode === 'speaking')
  } catch { }
}

function stopVoiceMonitor() {
  if (voiceLevelTimer) { clearInterval(voiceLevelTimer); voiceLevelTimer = null }
  try { if (voiceAudioCtx) voiceAudioCtx.close() } catch { }
  voiceAudioCtx = null
  voiceAnalyser = null
  try {
    const dot = document.getElementById('chat-dot')
    if (dot) dot.style.removeProperty('--mic-scale')
  } catch { }
}

function startVoiceMonitor() {
  stopVoiceMonitor()
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx || !mediaStream) return
    voiceAudioCtx = new Ctx()
    if (voiceAudioCtx.state === 'suspended') { try { voiceAudioCtx.resume() } catch { } }
    const src = voiceAudioCtx.createMediaStreamSource(mediaStream)
    voiceAnalyser = voiceAudioCtx.createAnalyser()
    voiceAnalyser.fftSize = 512
    voiceAnalyser.smoothingTimeConstant = 0.65
    src.connect(voiceAnalyser)
    const buf = new Uint8Array(voiceAnalyser.fftSize)
    voiceHeardSound = false
    voiceSilenceSince = 0
    voiceStartedAt = Date.now()
    voiceLevelTimer = setInterval(() => {
      if (!voiceAnalyser) return
      voiceAnalyser.getByteTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128
        sum += v * v
      }
      const rms = Math.sqrt(sum / buf.length)
      try {
        const dot = document.getElementById('chat-dot')
        if (dot) dot.style.setProperty('--mic-scale', (1 + Math.min(1, rms * 12) * 1.2).toFixed(3))
      } catch { }
      if (rms >= VOICE_SPEECH_RMS) {
        voiceHeardSound = true
        voiceSilenceSince = 0
      } else if (voiceHeardSound && !voiceSilenceSince) {
        voiceSilenceSince = Date.now()
      }
      const now = Date.now()
      if (voiceHeardSound && voiceSilenceSince
        && now - voiceSilenceSince >= VOICE_AUTO_STOP_MS
        && now - voiceStartedAt >= VOICE_MIN_MS) {
        voiceRecStop()
      } else if (!voiceHeardSound && now - voiceStartedAt >= VOICE_NO_SPEECH_MS) {
        voiceRecStop()
      } else if (now - voiceStartedAt >= VOICE_MAX_MS) {
        voiceRecStop()
      }
    }, 100)
  } catch (e) {
    console.warn('[voice] 音量监测起不来（不影响录音）：', e && e.message)
  }
}

async function voiceRecStart() {
  if (voiceRecActive) return
  /* 豆包通话中：豆包说话/小鱼正对豆包说的时候，绝不抢麦；
     也不能用系统默认录音（那已经被切成 CABLE Output，会录到小鱼自己）。 */
  if (voiceCallMode) {
    if (callPhase === 'DIALING' || callPhase === 'WAITING') {
      if (voiceCallActive) voiceHudState('listening', '等接通…')
      voiceNotice('等接通再跟我说')
      return
    }
    if (callPhase === 'SPEAKING') {
      if (voiceCallActive) voiceHudState('listening', '豆包在说…等它说完')
      voiceNotice('等豆包说完再跟我说')
      return
    }
    if (voiceBusy || bubbleTyping) {
      if (voiceCallActive) voiceHudState('listening', '等小鱼说完…')
      voiceNotice('等小鱼说完再跟我说')
      return
    }
    if (!realMicDeviceId) await rememberRealMicDevice()
    if (!realMicDeviceId) {
      if (voiceCallActive) voiceHudState('thinking', '找不到物理麦克风')
      voiceNotice('通话中找不到物理麦克风，先用文字')
      return
    }
  }
  voiceWarmWorker()
  voicePauseForCall = false
  const token = ++voiceRecToken
  voiceRecActive = true
  voiceRecTitle('🎙 正在开麦…')
  if (voiceCallActive) voiceHudState('listening', '正在开麦…')
  try {
    const audio = {
      channelCount: { ideal: 1 },
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      sampleRate: { ideal: 48000 },
    }
    /* 豆包通话时锁定物理麦克风，不跟随被切到 CABLE Output 的系统默认。 */
    if (voiceCallMode && realMicDeviceId) audio.deviceId = { exact: realMicDeviceId }
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio })
  } catch (e) {
    // 拿不到麦克风（没授权/被别的程序占用）必须让主人当场看见，闷头失败 = "点了没反应"
    voiceRecActive = false
    console.warn('[voice] 麦克风不可用：', e && e.message)
    if (voiceCallActive) voiceHudState('thinking', voiceCallMode ? '物理麦克风不可用' : '麦克风不可用')
    voiceNotice(voiceCallMode ? '物理麦克风不可用，先用文字' : '麦克风不可用')
    return
  }
  /* 普通模式第一次开麦时顺手记住物理麦 id，之后豆包通话切默认设备也能找回它。 */
  try {
    const id = mediaStream.getAudioTracks?.()?.[0]?.getSettings?.().deviceId
    if (id && id !== 'default' && id !== 'communications') {
      realMicDeviceId = String(id)
      try { localStorage.setItem('pet-real-mic-id', realMicDeviceId) } catch { }
    }
  } catch { }
  // 开麦 await 期间主人已经点了停 ⇒ 把刚拿到的流还回去，绝不偷偷开录
  if (token !== voiceRecToken || !voiceRecActive) {
    try { mediaStream.getTracks().forEach((t) => t.stop()) } catch { }
    mediaStream = null
    return
  }
  try {
    let mime = ''
    try {
      for (const t of ['audio/webm;codecs=opus', 'audio/webm']) {
        if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t)) { mime = t; break }
      }
    } catch { }
    try {
      mediaRec = mime
        ? new MediaRecorder(mediaStream, { mimeType: mime, audioBitsPerSecond: 128000 })
        : new MediaRecorder(mediaStream, { audioBitsPerSecond: 128000 })
    } catch { mediaRec = new MediaRecorder(mediaStream) }
    voiceRecMime = String(mediaRec.mimeType || mime || 'audio/webm')
  } catch (e) {
    voiceRecActive = false
    try { mediaStream.getTracks().forEach((t) => t.stop()) } catch { }
    mediaStream = null
    console.warn('[voice] 录音器起不来：', e && e.message)
    voiceNotice('录音不可用')
    return
  }
  mediaChunks = []
  mediaRec.ondataavailable = (ev) => { if (ev.data && ev.data.size) mediaChunks.push(ev.data) }
  mediaRec.onstop = onVoiceRecStop
  mediaRec.onerror = (ev) => {
    const msg = (ev && ev.error && (ev.error.message || ev.error.name)) || '未知'
    console.warn('[voice] 录音出错：', msg)
    voiceNotice('录音出错：' + msg)
  }
  try { mediaRec.start(250) } catch (e) {
    voiceRecActive = false
    try { mediaStream.getTracks().forEach((t) => t.stop()) } catch { }
    mediaStream = null
    mediaRec = null
    console.warn('[voice] 开始录音失败：', e && e.message)
    voiceNotice('录音不可用')
    return
  }
  voicePlaceholder = VOICE_CHAT_PLACEHOLDER
  if (chatInput) chatInput.placeholder = voiceCallActive
    ? (voiceCallMode ? '悄悄话：豆包听不见，说完停一下' : '在听你说…说完停一下，小鱼会接话')
    : '在听你说…说完停一下，我就发出去'
  const b = voiceRecBtn()
  if (b) b.classList.add('rec')
  voiceRecTitle(voiceCallActive
    ? (voiceCallMode ? '🎙 悄悄话中…点 🎤 挂断' : '🎙 通话中…点 🎤 挂断')
    : '🎙 录音中…说完停一下（再点也能停）')
  setChatDot('listening')
  if (voiceCallActive) voiceHudState('listening', voiceCallMode ? '在听你说（豆包听不见）' : '在听…')
  startVoiceMonitor()
}

function voiceRecStop() {
  if (!voiceRecActive && !mediaRec) return
  voiceRecActive = false
  ++voiceRecToken
  const b = voiceRecBtn()
  if (b) b.classList.remove('rec')
  voiceRecTitle(voiceCallActive
    ? (voiceCallMode ? '🎙 悄悄话中…点 🎤 挂断' : '🎙 通话中…点 🎤 挂断')
    : '🎙 正在收尾…')
  setChatDot('')
  if (voiceCallActive) voiceHudState('thinking', voiceCallMode ? '让我听听（豆包听不见）…' : '让我听听…')
  if (chatInput) chatInput.placeholder = voicePlaceholder || VOICE_CHAT_PLACEHOLDER
  stopVoiceMonitor()
  const rec = mediaRec
  if (rec && rec.state !== 'inactive') {
    try { rec.requestData && rec.requestData() } catch { }
    try { rec.stop() } catch { finalizeVoiceRecording() }
    if (voiceStopTimer) clearTimeout(voiceStopTimer)
    voiceStopTimer = setTimeout(() => { if (mediaRec) finalizeVoiceRecording() }, 3000)
  } else {
    finalizeVoiceRecording()
  }
}

function onVoiceRecStop() {
  finalizeVoiceRecording()
}

function finalizeVoiceRecording() {
  if (voiceStopTimer) { clearTimeout(voiceStopTimer); voiceStopTimer = null }
  const chunks = mediaChunks
  mediaChunks = []
  mediaRec = null
  stopVoiceMonitor()
  // 现在才关麦克风轨道：先让 recorder 把最后一段 dataavailable 交出来
  try { if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop()) } catch { }
  mediaStream = null
  if (chatInput) chatInput.placeholder = voicePlaceholder || VOICE_CHAT_PLACEHOLDER
  const b = voiceRecBtn()
  if (b) b.classList.remove('rec')
  if (voiceAbort) {
    const pausedForCall = voicePauseForCall
    voicePauseForCall = false
    voiceAbort = false
    if (voiceCallActive) {
      voiceHudState('listening', (pausedForCall && voiceCallMode && callPhase === 'SPEAKING')
        ? '豆包在说…等它说完'
        : (voiceCallMode ? '在听你说（豆包听不见）' : '在听…'))
    }
    return
  }
  const type = voiceRecMime || (chunks[0] && chunks[0].type) || 'audio/webm'
  const blob = new Blob(chunks, { type })
  if (!blob.size) {
    voiceNotice('没录到声音，再试一次')
    if (voiceCallActive) { voiceHudState('listening', '我没听到声音…'); voiceCallAfterMiss() }
    return
  }
  const fr = new FileReader()
  fr.onload = () => {
    const s = String(fr.result || '')
    const b64 = s.slice(s.indexOf(',') + 1)   // data:audio/webm;base64,xxx → 只要 xxx
    if (!b64) {
      voiceNotice('录音读取为空，再试一次')
      if (voiceCallActive) { voiceHudState('listening', '录音读取为空…'); voiceCallAfterMiss() }
      return
    }
    sendVoiceToPet(b64, blob.type || type)
  }
  fr.onerror = () => {
    console.warn('[voice] 录音读取失败')
    voiceNotice('录音读取失败')
    if (voiceCallActive) { voiceHudState('listening', '录音读取失败，再试一次'); voiceCallAfterMiss() }
  }
  fr.readAsDataURL(blob)
}

/** 通话中语音里明确说“跟豆包说/问豆包…”才当递话；其余都是主人对小鱼说的悄悄话。 */
function voiceIsDoubaoHint(text) {
  const t = String(text || '').trim()
  if (!t) return false
  return /(?:跟|对|和|给|告诉|问)\s*豆包/.test(t) || /豆包.{0,8}(?:说|讲|问|告诉)/.test(t)
}

/** ⭐ 2026-11-21 主人：「我让她自己挂断，她挂断不了」。
 *  说「挂了吧 / 挂断 / 不聊了」这类话 = 结束这通语音通话，不是一句要发给模型聊天的内容。
 *  ⚠️ 只在小鱼语音通话里生效（voiceCallActive && !voiceCallMode）；
 *     豆包通话的悄悄话卡不在这里挂 —— 那是另一通电话。
 *  ⚠️ 「别挂 / 不要挂」要放过，不能反着来。 */
function voiceHangupIntent(text) {
  const t = String(text || '').trim()
  if (!t || t.length > 30) return false
  if (/(别|不要|不用|先别|不许)(挂|挂断|挂掉)/.test(t)) return false
  return /挂断|挂了|挂掉|挂电话|结束通话|结束这通|不聊了|不说了|先这样/.test(t)
}

/** ⭐ 2026-11-21 全双工后，她说话时麦克风也开着 —— 偶尔会把她的 TTS 收回来。
 *  识别结果跟她最近说过的任何一句高度重合 ⇒ 这是回声，不是主人说话，直接丢掉重录。
 *  ⚠️ 不只比 lastReplyText：碎碎念（chatter）也会被收进来，lastSayText 兜住。 */
function voiceLooksLikeSelfEcho(text) {
  if (!voiceCallActive) return false
  const n = normSayText(text)
  if (!n || n.length < 6) return false
  const refs = []
  if (lastReplyText && Date.now() - lastReplySpokenAt <= 25_000) refs.push(lastReplyText)
  if (lastSayText && Date.now() - lastSayAt <= 25_000) refs.push(lastSayText)
  for (const ref of refs) {
    const r = normSayText(ref)
    if (!r) continue
    if (r.includes(n) || n.includes(r)) return true
    const k = Math.min(14, n.length, r.length)
    if (k < 8) continue
    for (let i = 0; i + k <= r.length; i += 4) {
      if (r.slice(i, i + k) === n.slice(0, k)) return true
    }
  }
  return false
}

async function sendVoiceToPet(b64, mime) {
  if (!b64) {
    voiceNotice('没录到声音，再试一次')
    return
  }
  voiceRecTitle('🎙 识别中…')
  let timer = null
  let ctl = null
  try {
    if (typeof AbortController === 'function') {
      ctl = new AbortController()
      timer = setTimeout(() => { try { ctl.abort() } catch { } }, 60000)
    }
    const r = await fetch(apiBase() + '/pet/voice', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ b64, mime }),
      signal: ctl ? ctl.signal : undefined,
    })
    const j = await r.json().catch(() => ({}))
    if (j && j.ok && j.text) {
      const text = String(j.text)
      /* ⭐⭐ 2026-11-21 全双工：她说话时麦克风也开着，偶尔会把她的 TTS 收回来。
         识别结果跟她最后一句高度重合 ⇒ 这是回声，不是主人说话，丢掉重录。 */
      if (voiceCallActive && !voiceCallMode && voiceLooksLikeSelfEcho(text)) {
        try { window.__petLog && window.__petLog('语音回声跳过：' + text.slice(0, 16)) } catch { }
        if (voiceCallActive) { voiceHudState('listening', '在听…'); voiceCallAfterMiss() }
        return
      }
      /* ⭐⭐ 2026-11-21 说「挂了吧 / 挂断」= 结束这通语音通话，不发给模型。
         以前这句话会走 /pet/chat，她只能回答「我做不到」—— 明明就是她自己接的电话。 */
      if (voiceCallActive && !voiceCallMode && voiceHangupIntent(text)) {
        voiceHudLine('user', '你：' + text)
        voiceEchoShow(text, '你：')
        voiceNotice('好，挂啦～')
        try { bubble('好，挂啦～(๑•̀ㅂ•́)و✧', 2400, PRIO.say) } catch { }
        voiceCallHangup()
        return
      }
      /* ⭐⭐ 2026-11-21 全双工：主人一开口就是抢话 —— 先停下她还在说的旧内容，
         这样新的一句不会被上上句的 TTS/气泡堵在后面。 */
      if (voiceCallActive && !voiceCallMode && (voiceBusy || bubbleTyping || speakQueue.length)) {
        try { interruptSpeech() } catch { }
        try { speakQueue.length = 0 } catch { }
      }
      // ⭐ 先把“她听到了什么”显示给主人：宠物身边 + 输入框上方双回显。
      //    豆包通话中明确写「悄悄话」——主人一眼知道豆包听不见。
      const userLabel = voiceCallMode ? '你（悄悄话）：' : '你：'
      voiceHudLine('user', userLabel + text)
      voiceHudLine('pet', '')
      voiceEchoShow(text, userLabel)
      if (voiceCallActive) voiceHudState('thinking', voiceCallMode ? '悄悄话…' : '让我想想…')
      let sent = null
      if (voiceCallMode && voiceCallActive) {
        /* 豆包通话中的语音分两种：
           ① 明确“跟豆包说/问豆包…” ⇒ 走递话（ownerHint），由小鱼转述给豆包；
           ② 其他都只是对小鱼说的悄悄话 ⇒ 走 /pet/call/whisper，只回给主人，
             不进 call 回复队列、不进 CABLE。 */
        if (voiceIsDoubaoHint(text)) {
          if (chatInput) {
            chatInput.value = text
            sent = sendChat()
          }
        } else {
          try {
            const wr = await fetch(apiBase() + '/pet/call/whisper', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ text }),
              signal: ctl ? ctl.signal : undefined,
            })
            const wj = await wr.json().catch(() => ({}))
            if (!wj || !wj.ok || !wj.say) {
              voiceNotice((wj && wj.error) || '悄悄话没递出去')
              if (voiceCallActive) voiceCallAfterMiss()
              return
            }
            const reply = String(wj.say)
            voiceHudLine('pet', '小鱼：' + reply)
            voiceHudState('listening', '悄悄话…')
            try { sayIt(reply, { private: true, interrupt: true }) } catch { }
            sent = Promise.resolve({ say: reply })
          } catch (e) {
            voiceNotice('悄悄话没递出去，再说一遍')
            if (voiceCallActive) voiceCallAfterMiss()
            return
          }
        }
      } else if (chatInput) {
        // ⭐ 复用聊天管线：把识别文本填进输入框走 sendChat()
        chatInput.value = text
        sent = sendChat()
      }
      voiceRecTitle(voiceCallActive
        ? (voiceCallMode ? '🎙 悄悄话中…点 🎤 挂断' : '🎙 通话中…点 🎤 挂断')
        : '语音通话（点一下开始 / 点一下挂断）')
      if (voiceCallActive) voiceCallAfterSend(sent)
    } else if (j && j.ok && !j.text) {
      voiceNotice(voiceHeardSound ? '没听清，再说一遍' : '没听到声音（检查麦克风）')
      if (voiceCallActive) {
        voiceHudState('listening', voiceHeardSound ? '没听清，再说一遍' : '我没听到声音…')
        voiceCallAfterMiss()
      }
    } else {
      console.warn('[voice] 识别失败：', j && j.error)
      voiceNotice((j && j.error) || '识别失败')
      if (voiceCallActive) {
        voiceHudState('listening', '识别出错了，再说一遍')
        voiceCallAfterMiss()
      }
    }
  } catch (e) {
    const timeout = e && e.name === 'AbortError'
    console.warn('[voice] 识别请求失败：', e && e.message)
    voiceNotice(timeout ? '识别超时，再说一次' : '识别请求失败')
    if (voiceCallActive) {
      voiceHudState('listening', timeout ? '识别超时，再说一遍' : '网络没接上，再说一遍')
      voiceCallAfterMiss()
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/* ── 🎙 小鱼通话：豆包式“会话”而不是一次性语音输入 ─────────────────────
 * 点 🎤 进入通话；麦克风开着，VAD 说完自动识别→发送；她说完自动回到在听。
 * “打断”会停掉她的 TTS 立即回到聆听；“挂断”结束会话并释放麦克风。
 * ⭐ 豆包通话中：这张卡自动变成“悄悄话”，只开物理麦，识别结果只递给小鱼；
 *   小鱼对豆包的回复仍走 CABLE，但主人对小鱼说的话永远不进 CABLE。 */
function voiceCallPauseMic() {
  if (!voiceCallActive && !voiceRecActive) return
  voicePauseForCall = true
  voiceAbort = Boolean(voiceRecActive || mediaRec)
  if (voiceRecActive) {
    try { voiceRecStop() } catch { }
  }
  if (voiceCallActive) {
    try { voiceHudState('listening', callPhase === 'SPEAKING' ? '豆包在说…等它说完' : '在听你说（豆包听不见）') } catch { }
  }
}

function voiceCallSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
async function voiceCallWaitIdle(my) {
  let quiet = 0
  for (let i = 0; i < 320; i++) {
    if (!voiceCallActive || my !== voiceCallSeq) return
    const busy = Boolean(chatBusy || voiceBusy || bubbleTyping
      || (typeof speechBusy !== 'undefined' && speechBusy))
    if (busy) quiet = 0
    else {
      quiet++
      if (quiet >= 3) { await voiceCallSleep(180); return }
    }
    await voiceCallSleep(150)
  }
}
async function voiceCallAfterSend(sent) {
  const my = voiceCallSeq
  try {
    const j = await sent
    if (!voiceCallActive || my !== voiceCallSeq) return
    const say = String((j && j.say) || '').trim()
    if (say) {
      voiceHudLine('pet', '小鱼：' + say)
      /* 豆包通话中这句只是“收到”的气泡回执，不会出声，别显示成正在说。 */
      voiceHudState('listening', voiceCallMode ? '递到了，我接下一句…' : '正在说…')
    }
  } catch { }
  /* ⭐⭐ 2026-11-21 主人：「每轮要等十几二十秒，中间我说的话全丢了」。
   *   真因：原来 `await voiceCallWaitIdle()` 要等她 **TTS 整段念完**才重新开麦
   *   （voiceBusy 到 20 秒）⇒ 她说话的时候主人插不进去，等麦再开时话题已经过了。
   *   ⇒ 普通小鱼通话只等回包到 + 400ms 就回到聆听 —— 她念她的，麦克风一直开着，
   *     主人一开口（识别出来）就打断她（见 sendVoiceToPet 的抢话分支）。
   *   ⚠️ 豆包通话的「悄悄话卡」保持原样：豆包在说 / 她在对豆包说时绝不能抢麦。 */
  if (voiceCallMode) {
    await voiceCallWaitIdle(my)
  } else {
    /* 极端情况下 `sent` 是 null（上一句还在跑、这句进了 chatQueue）——
       等 chatBusy 落地再开麦，最多 6 秒，别让麦克风把排队中的第二句也吞进来。 */
    for (let i = 0; i < 40 && chatBusy; i++) await voiceCallSleep(150)
    await voiceCallSleep(400)
  }
  if (!voiceCallActive || my !== voiceCallSeq) return
  if (!voiceRecActive) {
    if (voiceCallMode && callPhase === 'SPEAKING') {
      voiceHudState('listening', '豆包在说…等它说完')
      return
    }
    voiceHudState('listening', voiceCallMode ? '在听你说（豆包听不见）' : '在听…（说就行，能打断我）')
    voiceRecStart()
  }
}
function voiceCallAfterMiss() {
  if (!voiceCallActive) return
  const my = voiceCallSeq
  setTimeout(() => {
    if (!voiceCallActive || my !== voiceCallSeq || voiceRecActive) return
    if (voiceCallMode && callPhase === 'SPEAKING') {
      voiceHudState('listening', '豆包在说…等它说完')
      return
    }
    voiceHudState('listening', voiceCallMode ? '在听你说（豆包听不见）' : '在听…')
    voiceRecStart()
  }, 1600)
}
function voiceCallStart() {
  if (voiceCallActive) return
  if (voiceCallMode) {
    if (callPhase === 'DIALING' || callPhase === 'WAITING') { voiceNotice('等接通再跟我说'); return }
    if (callPhase === 'SPEAKING') { voiceNotice('等豆包说完再跟我说'); return }
    if (voiceBusy || bubbleTyping) { voiceNotice('等小鱼说完再跟我说'); return }
  }
  voiceCallActive = true
  voiceAbort = false
  voiceCallSeq++
  voiceHudLine('user', '')
  voiceHudLine('pet', '')
  voiceHudShow()
  voiceRecTitle(voiceCallMode ? '🎙 悄悄话中…点 🎤 挂断' : '🎙 语音通话中…点 🎤 挂断')
  voiceWarmWorker()
  voiceRecStart()
}
function voiceCallHangup() {
  if (!voiceCallActive && !voiceRecActive) return
  voiceCallActive = false
  voiceCallSeq++
  voiceAbort = Boolean(voiceRecActive || mediaRec)
  voiceHudHide()
  voiceHudLine('user', '')
  voiceHudLine('pet', '')
  if (voiceRecActive) voiceRecStop()
  /* 豆包通话中小鱼正在对豆包说的时候，挂掉“悄悄话卡”不许把她对豆包的那句拦腰砍断。 */
  if (!voiceCallMode) {
    try { if (typeof interruptSpeech === 'function') interruptSpeech() } catch { }
    /* ⭐⭐ 2026-11-21 主人：「我让她自己挂断，她挂断不了」。
     *   以前这里只清页面自己的 UI 和麦克风，宿主那边的字幕监听 + nudge 看门狗
     *   完全不知道 ⇒ 电话"挂了"却还在后台喊「豆包？还听着吗～」。
     *   现在点挂断（以及语音说「挂了吧」）都把挂断信号发给宿主。 */
    try {
      const base = apiBase()
      if (base) {
        fetch(base + '/pet/call/hangup', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        }).catch(() => { })
      }
    } catch { }
  }
  voiceRecTitle('语音通话（点一下开始 / 点一下挂断）')
  setChatDot('')
}
function voiceCallInterrupt() {
  if (!voiceCallActive) return
  voiceCallSeq++
  /* 豆包通话中「打断」只重置悄悄话麦克风，不碰正在发给豆包的台词。 */
  if (!voiceCallMode) {
    try { if (typeof interruptSpeech === 'function') interruptSpeech() } catch { }
  }
  voiceHudState('listening', voiceCallMode ? '在听你说（豆包听不见）' : '在听…')
  if (!voiceRecActive) voiceRecStart()
}
/* 通话卡的两个按钮：单独吃点击，不把 pointerdown 冒泡给 #pet（否则会开始拖她）。 */
try {
  const hang = document.getElementById('voice-hud-hangup')
  const stop = document.getElementById('voice-hud-interrupt')
  if (hang) {
    hang.addEventListener('pointerdown', (e) => e.stopPropagation())
    hang.addEventListener('click', (e) => { e.stopPropagation(); voiceCallHangup() })
  }
  if (stop) {
    stop.addEventListener('pointerdown', (e) => e.stopPropagation())
    stop.addEventListener('click', (e) => { e.stopPropagation(); voiceCallInterrupt() })
  }
} catch { }

/* ── 启动：位点先从 localStorage 恢复（重载不重播），然后各管各的节奏 ── */
companionDmLastSeq = companionDmSeqLoad()
try { companionDmEpoch = String(localStorage.getItem('pet-dm-epoch') || '') } catch { }
try { companionDmClearAt = Number(localStorage.getItem('pet-dm-clear-at')) || 0 } catch { }
updateCompanionButton()
setInterval(pollCompanionDm, 250)
