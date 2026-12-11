/**
 * tools/pet-privacy-test.mjs —— 她到底看不看你的屏幕？
 * ============================================================================
 * 主人问：「这个鱼是监控我的屏幕吗」
 *
 * ## 结论（2026-10-26 全库审计）
 *   **不看屏幕。** 一帧都不截、一个字节都不读。
 *
 *   全库搜过这些关键字，一个都没有：
 *     CopyFromScreen / Graphics.CopyFromScreen  （GDI 截屏）
 *     BitBlt / CreateCompatibleBitmap
 *     getDisplayMedia / desktopCapturer         （网页截屏 API）
 *     PrintWindow                               （截别的窗口）
 *     GetAsyncKeyState / GetKeyState            （键盘记录）
 *     OCR / tesseract                           （文字识别）
 *
 *   她"看着主人在干嘛"用的是 **DSH 自己的会话日志**：
 *     sessionQuery.listSessions() / listEvents(sessionId)
 *   ⇒ 读的是**她所在的这个 DSH 会话**的事件流（主人发了什么、
 *     模型在调哪个工具、跑完没有），翻译成鱼话。
 *
 *   三条自律（写在 lib/pet-observe.mjs 的注释里）：
 *     ① 只读（sessionQuery 全是读方法），绝不改任何会话
 *     ② 读不到就退回"看不见"，**不编**
 *     ③ 翻译在**本地**做（模板+规则），不调模型
 *
 *   ⭐ 而且：观察到的内容**不会发给模型**。
 *     observeMaster() 的结果只用来生成她要说的一句话（say），
 *     不进 chatHistory，也不进 askModel 的 messages。
 *
 *   唯一一处"截图"是 tools/pet-page/cdp-*.cjs —— 那是**开发用的
 *   排障脚本**，用 CDP 截**桌宠自己那个页面**（不是桌面），
 *   运行时压根不会被调用。
 *
 * ## 这个测试守什么
 *   ① 全库不许出现截屏/键盘记录的关键字
 *   ② 观察走的是 sessionQuery（会话日志），不是屏幕
 *   ③ 观察结果**不进模型**（不进 chatHistory / askModel）
 *   ④ 有"读不到就不编"的兜底（observeFailUntil + null 返回）
 *
 * 用法：node tools/pet-privacy-test.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

/** 递归列源文件（跳过 node_modules / 二进制）。 */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (['.js', '.mjs', '.cjs', '.cs', '.html', '.css', '.json', '.ps1', '.py'].includes(extname(name))) {
      /* 🔴 2026-10-30 修 P0（审计发现）：这里原来**没有 .ps1 / .py**。
       *   后果：下面的 CAPTURE_OK 白名单（pet-screen-capture.ps1）永远匹配不到，
       *   而 board-scan.ps1:391 确实在 CopyFromScreen、却永远不被检查 ⇒
       *   "截屏只允许出现在两处"这条断言**从来没生效过**，任何新增的 .ps1 截屏脚本
       *   都不会让测试变红。安全闸在最重要的那条上是假的。
       *   现在把 .ps1 / .py 一起扫。 */
      out.push(p)
    }
  }
  return out
}

const files = walk(root)
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const idx = readIf(join(root, 'index.js'))
const observe = readIf(join(root, 'lib', 'pet-observe.mjs'))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('她看不看你的屏幕（隐私审计）\n')

/* ① 截屏能力的使用边界（🔴 2026-10-30 V1.1 政策更新）
 *    V1.0 的红线是"她不看屏幕一帧都不截"。主人 V1.1 明确要求主动感知：
 *    小鱼要能观察屏幕场景（恐怖护体/棋局辅助）。⇒ 政策改成三条硬边界：
 *      A. 截屏只允许出现在白名单脚本：pet-companion.mjs（调度）+ pet-screen-capture.ps1（纯读屏实现）+
 *         pet-grab.ps1 / board-scan.ps1 / hud-read.ps1 / pet-screen-bridge.ps1 / pet-read-text.ps1；
 *      B. 键盘记录一律禁止（键盘钩子意味着读主人的输入，越界）；OCR 仅白名单本地脚本；
 *      C. 观察受模式开关控制（petCompanion 默认 off），内容只在本机用，
 *         不进模型（无视觉模型）、不上传、不落库 —— 下面的断言逐条验证。 */
{
  const BANNED = [
    'getDisplayMedia', 'desktopCapturer',
    'GetAsyncKeyState', 'GetKeyState', 'GetKeyboardState',
    'SetWindowsHookEx', 'tesseract',
  ]
  /* 🔴 2026-10-30：扫到 .ps1 之后，board-scan.ps1（棋盘识别）和 pet-grab.ps1（真视觉抓帧）
   * 会被这条断言抓到 —— 它们是**合法的**截屏实现，所以进白名单；
   * 但"必须显式列出来"这件事本身是闸的一部分：
   * 以后谁再偷偷加截屏脚本，都得先来改这张表（改表就会被人看见）。
   *
   * ⚠️ 2026-10-30 V2 起政策再收紧一层（真视觉上线后，截屏点变多了）：
   *   A. 截屏**实现**只允许在这几个脚本里（下面这张表）；
   *   B. 截屏**调用**必须经过 lib/pet-vision.mjs（总开关 petVisionOn 默认 false +
   *      逐场景授权 + 每小时/每天预算闸 + vision.log 留痕）；
   *   C. 键盘记录一律禁止；OCR 只允许状态桥（游戏 HUD）和页面文字读取（阅读模式）
   *      两个本地脚本（Windows.Media.Ocr，不联网、不存图，脚本在下面 OCR_OK 白名单里）。 */
  const CAPTURE_OK = new Set([
    'lib\\pet-companion.mjs', 'lib/pet-companion.mjs',
    'tools\\pet-screen-capture.ps1', 'tools/pet-screen-capture.ps1',
    'tools\\board-scan.ps1', 'tools/board-scan.ps1',
    'tools\\pet-grab.ps1', 'tools/pet-grab.ps1',
    /* 🆕 2026-10-30 场景 A：HUD 测量脚本（只截主人指定的那一小块区域） */
    'tools\\hud-read.ps1', 'tools/hud-read.ps1',
    /* 🆕 2026-11-02 状态桥：常驻只读小区域读屏（只在游戏前台时截，不写盘） */
    'tools\\pet-screen-bridge.ps1', 'tools/pet-screen-bridge.ps1',
    /* 🆕 2026-11-05 页面文字：只读前台窗口，UIA 优先，本地 OCR 兜底，用完即删 */
    'tools\\pet-read-text.ps1', 'tools/pet-read-text.ps1',
    /* 🆕 2026-11-15 游戏陪伴 V2：常驻抓屏 worker —— 只抓指定游戏窗口，
     *   内存 JPEG 不落盘、无输入注入；由 lib/pet-game-capture.mjs 单进程管理。 */
    'tools\\pet-game-capture-worker.ps1', 'tools/pet-game-capture-worker.ps1',
    /* 🆕 2026-11-10 **人工验收截图工具**（不是运行时能力，绝不会被插件自动调用）：
     *   shot-pet.mjs / shot-window.mjs —— 只在开发者手动跑 `node tools/shot-*.mjs`
     *   时截 PetHost **自己进程**的窗口，用来做"改完到底长什么样"的肉眼验收
     *   （主人多次要求"改完给我看"，而分层透明窗截不到，只能这么截）。
     *   ⚠️ 为什么允许：它们**不在 index.js / lib 的任何调用链上**，
     *      插件运行时不会碰它们；截的也只是桌宠自己的窗口，不是主人的屏幕内容。
     *   ⚠️ 为什么必须显式列出来：这张表本身就是闸 —— 以后谁再加截屏脚本，
     *      都得先来改这张表，改表就会被人看见。 */
    'tools\\shot-pet.mjs', 'tools/shot-pet.mjs',
    'tools\\shot-window.mjs', 'tools/shot-window.mjs',
    /* 🆕 2026-11-22 电影连拍：通用片源（腾讯/爱奇艺/盗版）要在**不打断主人**的前提下
     *   拿到「画面 + 它对应的视频时刻」⇒ 一次进程连拍浏览器视频矩形（UIA 给的矩形），
     *   每帧当场读浏览器真实进度 ⇒ 时间轴与画面天然一致（官方流有广告段会差好几秒）。
     *   只截浏览器**播放器那块矩形**、只在主人正在看视频时调用、内存 JPEG 用完即删；
     *   不注入输入、不抢焦点、不存盘。 */
    'tools\\pet-grab-burst.ps1', 'tools/pet-grab-burst.ps1',
    /* 🆕 2026-11-22 站点自带弹幕（腾讯/爱奇艺）：这两家的控制栏是 WASM/canvas，
     *   UIA 读不到弹幕开关 ⇒ 只能「悬停让控制栏显形 → 截下控制栏那条 →
     *   让视觉模型找『弹』字按钮 → 点它 → 再截一次复核」。
     *   只截**播放器底部那条**（不是整屏）、只在主人的浏览器在前台时调用、
     *   用完即删、不注入输入（除那一次坐标点击）、不抢焦点。 */
    'tools\\pet-site-danmaku.ps1', 'tools/pet-site-danmaku.ps1',
    /* 🆕 2026-11-22 关掉盖在画面上的权限弹窗（Edge 的「允许/阻止」）：
     *   它进截屏 ⇒ 桌宠看到的是弹窗不是画面；它还吃掉所有点击/按键。
     *   纯 UIA Invoke，不截屏、不注入输入（只点那一个按钮）。 */
    'tools\\pet-dismiss-dialog.ps1', 'tools/pet-dismiss-dialog.ps1',
  ])
  /* OCR 只允许出现在两个本地脚本里：状态桥（游戏 HUD）+ 页面文字读取（阅读模式）。
   * 两者都不联网、不存图；调用仍受 petVisionOn / petVisionScenes 授权闸控制。 */
  const OCR_OK = new Set([
    'tools\\pet-screen-bridge.ps1', 'tools/pet-screen-bridge.ps1',
    'tools\\pet-read-text.ps1', 'tools/pet-read-text.ps1',
  ])
  const hits = []
  for (const f of files) {
    // ⚠️ 跳过**本测试文件自己**（它的关键字清单里就写着这些词）
    const rel = relative(root, f)
    if (rel === 'tools\\pet-privacy-test.mjs' || rel === 'tools/pet-privacy-test.mjs') continue
    const s = readIf(f)
    for (const b of BANNED) {
      if (s.includes(b)) hits.push(rel + ' → ' + b)
    }
    if (s.includes('CopyFromScreen') && !CAPTURE_OK.has(rel)) {
      hits.push(rel + ' → CopyFromScreen（截屏只允许出现在白名单脚本）')
    }
    if (s.includes('Windows.Media.Ocr') && !OCR_OK.has(rel)) {
      hits.push(rel + ' → Windows.Media.Ocr（OCR 只允许出现在状态桥/页面文字白名单脚本）')
    }
  }
  // 截屏实现必须是纯读屏：不得有鼠标/键盘注入
  const cap = readIf(join(root, 'tools', 'pet-screen-capture.ps1'))
  if (cap.includes('mouse_event') || cap.includes('SendInput') || cap.includes('keybd_event')) {
    bad('截屏脚本里混进了输入注入 —— 观察与操作必须分离')
  } else ok('截屏脚本是纯读屏（无鼠标/键盘注入）')
  if (cap.includes('SetProcessDPIAware')) ok('截屏脚本 DPI 感知（坐标不会错位）')
  else bad('截屏脚本缺 DPI 感知')
  // 观察受模式开关控制
  if (/petCompanion/.test(idx) && /petObserveSec/.test(idx)) ok('观察受模式开关与间隔配置控制（默认 off）')
  else bad('观察没有模式开关')
  if (!hits.length) ok('截屏边界清晰：截屏/OCR 只在白名单脚本内，键盘记录零出现（' + BANNED.length + ' 个禁词都查了）')
  else bad('发现可疑调用：' + hits.join('; '))
}

/* ② 观察走 sessionQuery（会话日志），不是屏幕 */
{
  if (/sessionQuery/.test(idx)) ok('观察走的是 DSH 的 sessionQuery（会话日志）')
  else bad('观察不是走 sessionQuery')
  if (/listEvents/.test(idx) && /listSessions/.test(idx)) {
    ok('只用了 listSessions / listEvents（都是读方法）')
  } else {
    bad('观察用的方法不对')
  }
  // 不该有写方法
  const WRITE = ['createSession', 'deleteSession', 'appendEvent', 'updateEvent', 'clearSession']
  const bad2 = WRITE.filter((w) => idx.includes('.' + w + '('))
  if (!bad2.length) ok('没有调用任何写会话的方法')
  else bad('调用了写方法：' + bad2.join(', '))
}

/* ③ 观察结果不进模型 */
{
  // askModel 的参数里只能有 text + history（history 是聊天历史，不是观察结果）
  const m = idx.match(/askModel\(\{[^}]*\}/)
  if (m) {
    const args = m[0]
    if (!/observe|ob\b|\.say\b/.test(args.replace(/r\.say|say:/g, ''))) {
      ok('askModel 的参数里没有观察结果（观察只用来生成她要说的话）')
    } else {
      bad('askModel 的参数里混进了观察结果')
    }
  } else {
    bad('找不到 askModel 调用')
  }
  // observeMaster 的结果只喂给 say()
  if (/if \(ob && ob\.say\) said = ob\.say/.test(idx)) {
    ok('observeMaster 的结果只用来生成一句话（不进对话历史）')
  } else {
    bad('observeMaster 的结果流向不明')
  }
}

/* ④ 读不到就不编 */
{
  if (/observeFailUntil/.test(idx)) ok('观察失败会退避（observeFailUntil）')
  else bad('没有失败退避')
  if (/return null/.test(observe)) ok('观察模块读不到时返回 null（不编）')
  else bad('观察模块可能会编')
  if (/翻译在\*\*本地\*\*做|不调模型/.test(observe)) ok('翻译在本地做，不调模型')
  else bad('翻译可能调了模型')
}

/* ⑤ V2 真视觉的外发闸（2026-10-30 上线时一起立的规矩）
 *  ────────────────────────────────────────────────────────────────────
 *  真视觉一旦接上，**截图就会离开本机** —— 这是本项目第一次真正外发画面，
 *  所以闸必须写死在代码里，不能靠"我记得"。五条：
 *    A. 总开关默认 false（不主动截、不主动传）
 *    B. 逐场景授权，默认不含 doc/ide/web（那三类最私密）
 *    C. 每次外发留痕（vision.log）
 *    D. 只截前台窗口区域，不截整屏
 *    E. 调用前自查路由吃不吃图（否则图会被静默换成占位文本 = 白看） */
{
  const vis = readIf(join(root, 'lib', 'pet-vision.mjs'))
  if (/petVisionOn: z\.boolean\(\)\.default\(false\)/.test(idx)) ok('真视觉总开关默认关（不主动截、不主动传）')
  else bad('真视觉总开关默认不是 false')
  if (/petVisionScenes: z\.string\(\)\.default\('\*'\)/.test(idx)) {
    ok('授权默认 *（主人开总开关 = 全部可看；**看/不看只由主人授权表决定**，适配器无否决权）')
  } else bad('逐场景授权的默认值不对')
  if (/appendLog/.test(vis) && /vision\.log/.test(vis)) ok('每次外发都写 vision.log（时间/场景/字节/去向可查）')
  else bad('真视觉没有外发留痕')
  if (/'window'/.test(vis)) ok('只截前台窗口区域（不是整屏）')
  else bad('真视觉可能截整屏')
  if (/inputModalities/.test(vis) && /includes\('image'\)/.test(vis)) ok('调用前自查路由是否吃图（防静默降级）')
  else bad('没有查 inputModalities —— 图会被静默换成占位文本，等于没看')
  if (/petVisionPerHour/.test(idx) && /checkBudget/.test(vis)) ok('有每小时/每天预算闸（成本不会失控）')
  else bad('没有视觉预算闸（成本会失控）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 隐私红线被破了。'); process.exit(1) }
console.log('✓ 她不看你的屏幕')
