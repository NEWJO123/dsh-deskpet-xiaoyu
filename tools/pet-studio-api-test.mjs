/**
 * Pet Studio 接线离线单测：表情动作设计器 / 保存 / 后端路由 / 面板入口。
 * 跑法：node tools/pet-studio-api-test.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => { try { return readFileSync(join(root, p), 'utf8') } catch { return '' } }
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const has = (s, re, m) => re.test(s) ? ok(m) : bad(m)
const hasNo = (s, re, m) => !re.test(s) ? ok(m) : bad(m)

console.log('Studio：文件与发布白名单')
const files = [
  'tools/pet-page/studio.html', 'tools/pet-page/studio.js', 'tools/pet-page/studio.css',
  'tools/pet-page/engine/ag-psd.min.js', 'tools/pet-page/engine/rigger.js',
  'tools/pet-page/engine/renderer.js', 'tools/pet-page/engine/runtime.js',
  'tools/pet-page/engine/genericparts.js', 'tools/pet-page/engine/motion-core.js',
  'tools/pet-page/engine/psd-worker.js',
  'lib/pet-studio.mjs',
]
for (const f of files) has(existsSync(join(root, f)) ? 'x' : '', /x/, `存在 ${f}`)
for (const f of ['face-features.js', 'devices.js', 'recorder.js', 'obs-sync.js']) {
  has(existsSync(join(root, 'tools/pet-page/engine', f)) ? 'x' : '', /^$/, `已移除 ${f}`)
}
has(existsSync(join(root, 'tools/pet-page/engine/vendor')) ? 'x' : '', /^$/, '已移除 FaceMesh vendor')
const pkg = read('package.json')
for (const f of ['studio.html', 'studio.js', 'studio.css']) {
  has(pkg, new RegExp('tools/pet-page/' + f), `package.json files 含 ${f}（不然发布即丢）`)
}

console.log('Studio：最终主界面')
const html = read('tools/pet-page/studio.html')
for (const [re, m] of [
  [/id="cv"/, 'WebGL 预览画布'],
  [/id="overlay"/, '锚点覆盖层'],
  [/id="drop"/, '载入状态遮罩'],
  [/id="btnUndo"/, '撤销'],
  [/id="btnRedo"/, '重做'],
  [/id="btnReadme"/, '使用说明'],
  [/id="modelName"/, '当前形象显示'],
  [/id="exprSkinName"/, '表情保存位置显示'],
  [/id="exprName"/, '表情动作名称'],
  [/id="exprAction"/, '表情动作用途'],
  [/id="exprList"/, '表情动作列表'],
  [/id="btnSaveExpr"/, '保存表情动作'],
  [/id="pEyeL"/, '眼睛参数'],
  [/id="pMouthOpen"/, '嘴巴参数'],
  [/id="pFhAmp"/, '头发参数'],
  [/id="pBody"/, '身体参数'],
  [/id="layers"/, '图层'],
  [/id="btnAnchorMode2"/, '锚点编辑'],
  [/id="advancedTools"/, '高级工具折叠区'],
  [/id="btnExportSettings"/, '导出设置 JSON'],
  [/id="btnImportSettings"/, '导入设置 JSON'],
  [/id="btnSavePsd"/, '保存轻量 PSD'],
  [/data-sec="exprlib"/, '我的表情动作分区'],
  [/\/api\/deskpet\/pet\/studio\/engine\/rigger\.js/, '引擎脚本用同源绝对路径'],
]) has(html, re, m)
for (const re of [/btnPng/, /btnRecord/, /btnPause/, /btnShortcuts/, /prefObsSync/, /prefExportBg/, /prefRecFormat/, /camPreview/, /btnFile/, /btnOpen/]) {
  hasNo(html, re, `主界面不出现 ${re.source}`)
}
hasNo(html, /[\u3040-\u30ff]/, 'Studio 页面没有日文')

console.log('Studio：表情动作编辑能力')
const js = read('tools/pet-page/studio.js')
for (const [re, m] of [
  [/const presets=\{/, '7 个基础表情'],
  [/function prepareLayers/, '自动 rig 后的图层准备'],
  [/function deform/, '参数变形（跟 pet.js 同源）'],
  [/function render\(/, 'WebGL 渲染'],
  [/function bindRange/, '参数滑块'],
  [/number\.type='number'/, '参数可直接输入数字'],
  [/addEventListener\('dblclick'/, '双击恢复默认值'],
  [/function saveExpression/, '保存表情动作'],
  [/function beginRename/, '重命名表情动作'],
  [/function deleteExpression/, '删除表情动作'],
  [/EXPR_ACTION_LABELS/, '保存时选择用途'],
  [/function renderLayerList/, '图层显示/隐藏/顺序'],
  [/function moveLayer/, '图层拖动排序'],
  [/function renderOverlay/, '锚点覆盖层'],
  [/function startAnchorDrag/, '锚点拖动'],
  [/function fit\(/, '预览自适应'],
  [/function zoomAt/, '滚轮缩放'],
  [/function openReadme/, '使用说明'],
  [/serverRigToSettings/, '后端 rig 恢复'],
  [/siteToServerRig/, 'Studio 设置转 rig.json'],
  [/persistStudio/, '保存到后端'],
  [/function tick\(/, '持续动画循环'],
  [/auto\.idle/, '待机动态'],
  [/auto\.blink/, '自动眨眼'],
  [/auto\.mouse/, '鼠标跟随'],
 ]) has(js, re, m)
for (const re of [/RigDevices/, /FaceFeatures/, /RigRecorder/, /ObsSync/, /OBS_MODE/, /CAMERA_MODE/, /createCamera/, /createMic/, /toggleRecording/, /capturePng/, /SHORTCUTS/]) {
  hasNo(js, re, `Studio 脚本不含已删除功能 ${re.source}`)
}
hasNo(js, /[\u3040-\u30ff]/, 'Studio 脚本没有日文')
hasNo(read('tools/pet-page/studio.css'), /[\u3040-\u30ff]/, 'Studio 样式没有日文')

console.log('Studio：高级工具与后端路由')
const idx = read('index.js')
for (const [re, m] of [
  [/createStudio\(/, '初始化 Studio 存储'],
  [/\/pet\/studio\/open/, 'POST 独立窗口打开'],
  [/\/pet\/studio\/state/, 'GET state'],
  [/\/pet\/studio\/save/, 'POST save'],
  [/\/pet\/studio\/import/, 'POST import'],
  [/\/pet\/studio\/export/, 'GET export'],
  [/serveStudio/, '静态页服务'],
  [/STUDIO_STATIC/, '静态文件白名单'],
  [/STUDIO_ENGINE/, 'engine 脚本白名单'],
  [/r === 'index\.html' \? 'studio\.html' : r/, '首页别名指向 studio.html'],
  [/studio\.validateExpressions\(b\?\.expressions\)/, '保存先校验两份再落盘'],
  [/const psd = s\.id === BUILTIN_ID/, '形象列表带 PSD 文件名'],
]) has(idx, re, m)
hasNo(idx, /studio\/relay|STUDIO_VENDOR|face-features|devices\.js|recorder\.js|obs-sync/, '后端没有 OBS/摄像头中继')
const store = read('lib/pet-studio.mjs')
hasNo(store, /AUTO_IDS|background: 'checker'|auto: \{ idle/, 'rig 只存参数/锚点/图层')

console.log('Studio：面板入口与桌宠场景绑定')
const cli = read('client.js')
has(cli, /\/pet\/studio\/\?skin=/, '形象卡有「设计表情」入口')
has(cli, /\/pet\/studio\/open/, '设计表情走独立窗口打开接口')
has(cli, /openStudioWindow/, '形象卡调用独立窗口打开函数')
hasNo(cli, /renderStudioOverlay|dp-studio-overlay|dp-studio-frame|<iframe/, 'Studio 不再嵌在设置页 iframe 里')
has(cli, /window\.open\s*\(/, '打开失败时用浏览器新窗口兜底')
const pet = read('tools/pet-page/pet.js')
for (const [re, m] of [
  [/let skinExpressions/, '页面收皮肤表情库'],
  [/function boundExpression/, '按 bindings 找绑定表情'],
  /* ⭐ 2026-11-20 三层表情：点击/说话都改走反应层（不再随机抽表情）。
   *   「说话场景绑定」那条整个删了 —— 她说话时脸就是底色层那张，
   *   不再随机配表情（真机抓到「关心你的话配困脸」就是这个随机）。 */
  [/reactExpression\(isPat \? 'pat' : 'click'\)/, '点击场景绑定（走反应层）'],
  [/const REACTION_EXPRESSION = \{/, '事件→表情表'],
  [/function reactExpression\(/, '反应层入口'],
  [/typeof nameOrExpr === 'object'/, 'doExpression 支持自定义表情对象'],
  [/Array\.isArray\(j\.skin_expressions\)/, '状态轮询刷新表情库'],
  [/const skinKey = j\.psd_url/, '形象热切换'],
]) has(pet, re, m)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
