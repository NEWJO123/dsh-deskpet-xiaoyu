// lib/pet-dispatch.mjs —— 「她能动手」的唯一分流入口（2026-11-08 P0）
// ============================================================================
// ## 病
//   桌宠里曾有两套并行能力，面板也是两个开关：
//     · petHands —— DSH agent：命令行 / 读文件 / 联网 / 记忆（快、准、1 秒级）
//     · petTask  —— windows-mcp：截图 / 读 UI 树 / 模拟鼠标键盘（慢、几十秒）
//   主人根本分不清哪个是哪个。实测「把某文件删掉」被路由到 GUI 任务机，
//   用鼠标键盘去删文件 —— 又慢又容易点错。
//
// ## 修法
//   面板只留一个开关（petHands）。这里按**任务本身的形态**分流：
//     · 需要看屏幕/点按钮/拖窗口/敲键盘  ⇒ 'task'（GUI 自动化）
//     · 其他（文件、命令、查询、联网、整理）⇒ 'hands'（agent）
//
// ⚠️ 只做"形态判断"，不做"要不要动手"的语义判断 —— 后者归模型（[[do:…]]）。
//    这里判错也不会丢活：调用方在 task 起不来时会回退到 hands。
// ============================================================================

/** 只有 GUI 才能做的动作（agent 没有屏幕坐标/鼠标键盘）。 */
const GUI_VERB = /(点击|双击|单击|右键|左键|三击|点一下|点开|点掉|点到|点(按钮|图标|菜单|这个|那个)|拖动|拖到|拖一下|拖过去|滑动|滚轮|滚一下|打字|敲键盘|按(一下)?(回车|空格|tab|esc|f\d{1,2}|[a-z]键))/i

/** GUI 对象：出现这些词 + 一个操作动词，基本就是"在界面上操作"。 */
const GUI_OBJECT = /(按钮|菜单栏|菜单里|下拉框|选项卡|输入框|搜索框|图标|托盘|任务栏|窗口|弹窗|对话框|屏幕|全屏|截图|截屏|截个图|录屏)/i

/** 「在 <某个应用> 里 …」——必须是操作动作，不是"打开某应用"。 */
const GUI_SCENE = /在\s*(游戏|软件|应用|浏览器|网页|微信|qq|钉钉|excel|word|ppt|wps|steam)\s*(里|中|上面)[^。！!]{0,20}(点|拖|输入|选|开|关|切|按)/i

const GUI_ACTION = /(打开|关掉|关闭|切换|切到|最小化|最大化|还原|移动|调整|看|读|截)/i

/**
 * 这句话是不是必须走 GUI 自动化？
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeGuiTask(text) {
  const t = String(text || '').trim()
  if (!t) return false
  if (GUI_VERB.test(t)) return true
  if (GUI_SCENE.test(t)) return true
  /* 有 GUI 对象还要有操作动词 —— 防止「桌面上的文件整理一下」（其实是文件活儿）
   * 被「桌面」两个字骗到 GUI。 */
  if (GUI_OBJECT.test(t) && GUI_ACTION.test(t)) return true
  return false
}

/**
 * 选执行器。
 * @param {string} text 主人原话 / 模型给的 [[do:…]]
 * @param {{handsOn?:boolean, taskOn?:boolean}} opt
 * @returns {'hands'|'task'|null} null = 两套都关了
 */
export function pickExecutor(text, opt = {}) {
  const t = String(text || '').trim()
  if (!t) return null
  const handsOn = opt.handsOn !== false
  const taskOn = opt.taskOn !== false
  if (!handsOn && !taskOn) return null
  if (!handsOn) return 'task'
  if (!taskOn) return 'hands'
  return looksLikeGuiTask(t) ? 'task' : 'hands'
}
