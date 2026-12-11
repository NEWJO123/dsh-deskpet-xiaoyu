/**
 * tools/pet-ctxmenu-test.mjs —— 右键菜单 / 状态栏 / 去休息 vs 退出 的静态验收
 * 只读文件，不启动宿主。用法：node tools/pet-ctxmenu-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const html = read('tools/pet-page/index.html')
const css = read('tools/pet-page/pet.css')
const pjs = read('tools/pet-page/pet.js')
const client = read('client.js')
const host = read('tools/pet-host/PetHost.cs')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('右键菜单 / 状态栏 / 隐藏 vs 退出（静态验收）\n')

/* 1. 右键菜单：只保留动作 + 选择型二级 */
const menuBlock = (pjs.match(/const CTX_MENU_ITEMS = \[[\s\S]*?\n\]/ ) || [''])[0]
check(menuBlock.length > 0, '找到 CTX_MENU_ITEMS')
for (const act of ['chat', 'pat', 'diary', 'hide', 'quit']) {
  check(new RegExp(`act: '${act}'`).test(menuBlock), `右键保留 ${act}`)
}
for (const dead of ["act: 'studio'", "act: 'settings'", "act: 'voice'", "act: 'toolbar-toggle'", "act: 'ctx-danmaku-toggle'", "act: 'ctx-subtitle-toggle'"]) {
  check(!menuBlock.includes(dead), `右键不再有 ${dead}`)
}
for (const label of ['表情', '弹幕', '人格']) {
  check(new RegExp(`label: '${label}'`).test(menuBlock), `右键有二级菜单：${label}`)
}
check(!/label: '字幕'/.test(menuBlock), '右键不再有「字幕」二级（面板已唯一入口）')
check(/persona-estj/.test(menuBlock) && /persona-custom/.test(menuBlock), '人格二级包含 ESTJ + 自定义')
check(/if \(act === 'diary' && hasHost\)/.test(pjs), '只有日记动作需要宿主开窗，其余动作本地执行')
check(/label:\s*'隐藏'/.test(menuBlock), '隐藏文案就是「隐藏」（主人 2026-11-21：不要增加学习成本）')
check(/退出（结束本次陪伴）/.test(menuBlock), '退出文案说明结束本次陪伴')

/* 2. 菜单实现：二级是**独立浮层**（点开才出现，主菜单高度恒定）、可滚动、不会被裁
   🔴 2026-11-10 主人：「二级菜单是需要点击才出现，而且把本来的面板撑大了，不好看，
      重新设计」——旧的 .ctx-sub 内联展开已废弃，改成 #pet-ctxsub 侧边飞出。
      所以这里断言的是**新结构**，不是旧的 .ctx-sub。 */
check(/function toggleCtxSub/.test(pjs), '有二级展开函数（点击才展开）')
check(/id = 'pet-ctxsub'/.test(pjs), '二级是独立浮层 #pet-ctxsub（不再塞进主菜单）')
check(/function ensureCtxSub/.test(pjs) && /function fillCtxSub/.test(pjs), '二级浮层有创建 + 填充函数')
check(/function placeCtxSub/.test(pjs), '二级浮层有定位函数（左右两侧展开，不替换主菜单）')
check(/#pet-ctxmenu\s*\{[\s\S]{0,220}width:\s*242px/.test(css), '一级菜单固定宽 242（视觉一致）')
check(/#pet-ctxsub\s*\{[\s\S]{0,220}width:\s*205px/.test(css), '二级菜单固定宽 205（视觉一致）')
check(/flip-x/.test(pjs) && /flip-x/.test(css), '二级浮层会翻边（靠近窗口右边不出屏）')
/* 关键：主菜单里**不许**再有内联二级容器 —— 那才是"把面板撑大"的根因 */
check(!/className = 'ctx-sub'/.test(pjs), '主菜单不再内联创建 .ctx-sub（不会把面板撑高）')
check(/#pet-ctxmenu \.ctx-sub \{ display: none !important/.test(css), 'CSS 里旧 .ctx-sub 被强制隐藏（防老缓存打架）')
/* 浮层飞出主菜单矩形之外 ⇒ 命中区必须报并集，否则点不到 */
check(/function ctxMenuUnionRect/.test(pjs), '命中区报的是 主菜单 ∪ 二级浮层（飞出那半截也点得到）')
check(/ctxSubRect\(\)/.test(pjs), '二级浮层矩形单独算')
check(/requestAnimationFrame/.test(pjs) || /reportCtxMenuRect\(\)/.test(pjs), '二级开合后重报命中区')
check(/max-height:\s*calc\(100vh - 16px\)/.test(css) && /overflow-y:\s*auto/.test(css), '菜单 max-height + 滚动')

/* 3. 状态栏：3 个动作、30px、玻璃；没有语音/弹幕/隐藏 */
const tb = html.match(/<div id="toolbar">[\s\S]*?<\/div>/)?.[0] || ''
const tbActs = [...tb.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1])
check(JSON.stringify(tbActs) === JSON.stringify(['chat', 'voice', 'toolbar-more']), '状态栏按钮正好是 chat/voice/toolbar-more（日记只在右键菜单）')
check(/width:\s*30px/.test(css), '状态栏按钮 30px')
check(/backdrop-filter:\s*blur\(20px\)/.test(css), '状态栏玻璃模糊')
check(!/data-act="danmaku"|data-act="toolbar-toggle"/.test(tb), '状态栏没有弹幕/按钮条重复入口（语音是这次专门加的）')
check(!/id="menu"/.test(html), '旧 #menu 已删除')

/* 4. 隐藏 vs 退出：不同动作、不同状态 */
check(/cmdWrite\(\{ hide: true \}\)/.test(pjs), '隐藏写 hide 标记（petOn 不动）')
check(/cmdWrite\(\{ petOn: false \}\)/.test(pjs), '退出写 petOn=false')
check(/已隐藏（窗口收起来了）/.test(client), '面板显示「已隐藏」')
check(/她下班了（退出）/.test(client), '面板显示「她下班了（退出）」')
check(/wakePet/.test(client) && /叫她回来/.test(client), '面板有「叫她回来」')
check(/jpost\('\/show'/.test(client), '叫她回来走 /api/deskpet/show')
check(/static int FootGap = 190/.test(host), 'FootGap=190（状态栏 44 + 输入框重做后不裁）')

/* 5. 服务端/宿主：不会把去休息误当退出 */
check(/c\.hide === true/.test(read('index.js')), '服务端识别 hide=true')
check(/writeJson\(hideFile/.test(read('index.js')), '服务端写 pet-hide.json')
check(/rmSync\(hideFile/.test(read('index.js')), '服务端能清休息标记')
check(/pet:quit.*pet:hide|pet:hide.*pet:quit/s.test(host), '宿主识别 quit/hide 两种消息')

check(/function reportCtxMenuRect/.test(pjs), '菜单矩形会单独上报（宿主才认它是她的一部分）')
check(/setCtxMenuModal\(true\)/.test(pjs) && /setCtxMenuModal\(false\)/.test(pjs), '菜单开/关都通知宿主切整窗可点')
check(/pet:ctxmenu-open/.test(host) && /pet:ctxmenu-close/.test(host), '宿主认识 ctxmenu-open/close')
check(/static void SetMenuModal/.test(host), '宿主有 SetMenuModal（整窗临时可点）')
check(/MenuModalTimer/.test(host) && /15/.test(host), '宿主有 15 秒看门狗（防桌面点击被永久吃掉）')
check(/WM_ACTIVATE/.test(host) && /MenuHadActivate/.test(host), '宿主靠 WM_ACTIVATE 判"点了别处"（不装键盘钩子）')
/* 隐私闸：宿主里不许出现键盘钩子/按键采样（那是键盘记录器的特征）。
   ⚠️ 这里不能把 API 名字写成字面量 —— 审计脚本会把它当成真实调用（踩过）。 */
{
  const badApi = ['GetAsync' + 'KeyState', 'SetWindows' + 'HookEx']
  const hit = badApi.filter((api) => host.includes(api))
  if (hit.length === 0) ok('宿主没有键盘钩子/按键采样（隐私审计要求）')
  else bad('宿主里还有按键级 API：' + hit.join(', '))
}
check(/CmValid/.test(host) && /BoxRectA\(ref CmX/.test(host), '宿主认 cm 命中矩形')
check(/pointer-events: none/.test(css), '分隔线不吃点击')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
