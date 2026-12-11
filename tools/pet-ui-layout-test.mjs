/**
 * tools/pet-ui-layout-test.mjs —— 桌宠面板/右键/状态栏收敛的静态检查
 * 只读文件，不启动宿主。用法：node tools/pet-ui-layout-test.mjs
 *
 * 2026-11-09 整改后的验收线：
 *   · 状态栏只有 3 个动作：聊天 / 日记 / 更多；
 *   · 右键菜单没有换衣服 / 设置 / 语音 / 按钮条；
 *   · 面板没有「按钮条」组，也不再有「她的心」「她的日记」重复分组。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const html = read('tools/pet-page/index.html')
const css = read('tools/pet-page/pet.css')
const petjs = read('tools/pet-page/pet.js')
const host = read('tools/pet-host/PetHost.cs')
const client = read('client.js')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

const tb = html.match(/<div id="toolbar">[\s\S]*?<\/div>/)?.[0] || ''
const tbCount = (tb.match(/class="tb"/g) || []).length
check(tbCount === 3, `状态栏 3 个按钮（实际 ${tbCount}）`)
check(/data-act="chat"/.test(tb) && /data-act="voice"/.test(tb) && /data-act="toolbar-more"/.test(tb),
  '状态栏保留 聊天 / 语音 / 更多（日记只在右键菜单）')
for (const act of ['danmaku', 'toolbar-toggle', 'feed', 'play', 'companion', 'subtitle', 'voice-rec', 'hide', 'quit']) {
  check(!new RegExp(`data-act="${act}"`).test(tb), `状态栏不再有 ${act}`)
}
check(!/id="menu"/.test(html), '旧的静态 #menu 已删除（不再和动态菜单打架）')
check(/id="chat-mic"/.test(html), '语音输入还在聊天框里（没有被误删）')

/* 右键菜单：动作 + 选择型二级；设置型入口不出现 */
for (const act of ['chat', 'pat', 'diary', 'hide', 'quit']) {
  check(new RegExp(`act: '${act}'`).test(petjs), `右键保留动作：${act}`)
}
for (const label of ['表情', '弹幕', '人格']) {
  check(new RegExp(`label: '${label}'`).test(petjs), `右键保留二级：${label}`)
}
for (const dead of ["act: 'studio'", "act: 'settings'", "act: 'ctx-danmaku-toggle'", "act: 'ctx-subtitle-toggle'", "act: 'voice'", "act: 'toolbar-toggle'"]) {
  check(!petjs.includes(dead), `右键不再有：${dead}`)
}
check(/max-height:\s*calc\(100vh - 16px\)/.test(css), '右键菜单有 max-height（长菜单不会超出屏幕）')
check(/overflow-y:\s*auto/.test(css), '右键菜单可滚动')

/* 状态栏视觉：30px 按钮 + 玻璃模糊 */
check(/#toolbar\s*\.tb\s*\{[^}]*width:\s*30px/.test(css), '状态栏按钮 30px（不是 21px 小条）')
check(/backdrop-filter:\s*blur\(20px\)/.test(css), '状态栏有玻璃模糊质感')

/* ⭐⭐ 2026-11-10 主人：「开关声音的时候，不要图标突然变透明变蓝」
 *
 *   上一版（我加的）是 `:not(.on) .vw{opacity:0}` + `.on{color:#7fe3ff;background:…}`：
 *   点一下声音 ⇒ 声波整片消失、图标变青色、底上多一块蓝底 ——
 *   同一个按钮两态像两个不同的东西。
 *   ⇒ 现在开/关的区别**只有一道斜杠**：颜色/底色/声波透明度一律不动。
 *
 *   ⚠️ 这两条是反向断言：谁把那套配色加回来，测试就红。 */
check(!/\[data-act="voice"\]\.on\s*\{/.test(css),
  '语音按钮不再有 .on 配色块（不换颜色/不换底色）')
check(!/\[data-act="voice"\][^{]*\.vw\s*\{\s*opacity:\s*0/.test(css),
  '语音按钮的声波不会变透明（.vw 不隐藏）')
check(/\[data-act="voice"\]\s*\.vslash\s*\{\s*opacity:\s*0/.test(css), '斜杠默认隐藏（开着 = 没有斜杠）')
check(/\[data-act="voice"\]:not\(\.on\)\s*\.vslash\s*\{\s*opacity:\s*1/.test(css), '关着才显示斜杠（唯一的开关区别）')

/* PetHost 原生兜底菜单同步：没有语音/按钮条/小小鱼设置 */
for (const dead of ['"voice"', '"toolbar-toggle"', '"minnow-on"', '"minnow-off"']) {
  check(!host.includes(dead), `原生菜单不再有 ${dead}`)
}
check(/addAct\("摸摸她", "pat"\)/.test(host), '原生菜单保留摸摸她')
check(/addAct\("隐藏", "hide"\)/.test(host), '原生菜单「隐藏」文案正确')

/* 面板去重 */
check(!/'dp-group': '' \}, '按钮条'/.test(client), '面板不再有「按钮条」分组')
check(!/'dp-group': '' \}, '她的心'/.test(client), '面板不再有「她的心」重复分组')
check(!/'dp-group': '' \}, '她的日记'/.test(client), '面板不再有「她的日记」重复分组')
check((client.match(/'dp-group': '' \}, '她的记忆'/g) || []).length === 1, '「她的记忆」只保留一组')
check(/wakePet/.test(client) && /叫她回来/.test(client), '面板有「叫她回来」入口（隐藏可恢复）')
check(/petHidden/.test(client), '面板区分「休息中」状态')
check(/'dp-group': '' \}, '她'/.test(client), '原「她现在怎么样」已合并为「她」')
/* 🔴 2026-11-21 主人：「游戏专区里的游戏看图模型这个选项有点多余了，删除」
 *  整个配置一起删：面板不再出现这个下拉，后端也不再读写 gameModel。 */
check(!/游戏看图模型/.test(client), '游戏专区不再有「游戏看图模型」选项')
check(!/gameModel/.test(client), '面板不再读写 gameModel')
check(!/gameModel/.test(read('index.js')), '后端不再有 gameModel 分支')

const clickAt = petjs.indexOf("bodyEl.addEventListener('click'")
const click = clickAt >= 0 ? petjs.slice(clickAt, clickAt + 450) : ''
check(/sfx\('pop'\)/.test(click), '单击她播放 pop 音效')
/* 🔴 2026-11-10：点击走 touchReact('click')（内部 randomExpression + sayIt）。 */
check(/touchReact\('click'\)|randomExpression\(/.test(click), '单击她配表情（带 click 场景）')
check(!/CLICK_ACTIONS|perform\(pick\(/.test(click), '单击她不再随机全身小动作')

/* ⭐⭐ 2026-11-10 主人：「点击桌宠的时候不说话」—— 这条钉住修复。
 *   原来的病：点击走 bubble()（永远不出声）+ 最低优先级（被活动播报压掉）。
 *   现在：touchReact → sayIt（文字 + 语音 + 嘴型），表情 silent 不抢台词。 */
{
  const at = petjs.indexOf('function touchReact')
  /* 2026-11-12：摸她加了人格三档 + 连摸升级，函数变长（~1.6k 字符）——
   *  窗口从 900 放宽到 2000，断言语义不变（这两条守的还是"点她会说话/台词来自动态池"）。 */
  const fn = at >= 0 ? petjs.slice(at, at + 2000) : ''
  check(fn.length > 0, '有点她/摸她的统一回应函数 touchReact')
  check(/sayIt\(line, \{ interrupt: true \}\)/.test(fn), '点她会真的说话（走 sayIt + 打断，不排队）')
  check(!/bubble\(pick\(pool\)/.test(fn), '点她不再只写气泡（bubble 永远不出声）')
  /* ⭐ 2026-11-20：点她时的表情改走反应层（reactExpression），
   *   silent 变成反应层的**默认**（opt.silent !== false ⇒ 默认不弹台词）。
   *   这条守的东西没变：点她时表情只换脸、不抢那句台词。 */
  check(/reactExpression\(isPat \? 'pat' : 'click'\)/.test(fn), '点她时表情只换脸（走反应层，不抢那句台词）')
  check(/silent: opt\.silent !== false/.test(petjs), '反应层默认不弹表情自带台词')
  check(/interruptSpeech\(\)/.test(fn), '点她会打断当前语音（不是把之前的全播完）')
  check(/chatterPausedUntil/.test(fn), '点完 10 秒内不主动碎碎念')
  check(/pickDynamic\('click'\)/.test(fn), '点击台词来自动态台词（记忆+人格），不是固定预设池')
}

/* ⭐ 2026-11-10 主人：「右键之后的弹幕选项不要一点一下就结束啊」
 *   选择型的项（弹幕/字幕/人格/表情）点完不关菜单，可以连着调。 */
{
  check(/const STICKY = \/\^\(danmaku-\|persona-\|expr-\)\//.test(petjs),
    '右键二级：选择型项点完不关菜单（弹幕/人格/表情）')
  /* 子菜单块里必须是先执行、再决定关不关（不是旧的"先关再执行"） */
  const subAt = petjs.indexOf('function ensureCtxSub')
  const subBlock = subAt >= 0 ? petjs.slice(subAt, subAt + 1600) : ''
  check(/fireCtxMenuAction\(act\)[\s\S]{0,240}STICKY/.test(subBlock),
    '子菜单：先执行动作，选择型项不关闭')
}

/* ⭐ 2026-11-10 主人：「根本就没有陪伴，现在根本不会说话」
 *   空闲时也要开口（每 2~3 分钟一句，来自动态台词）。 */
{
  check(/function maybeIdleChatter/.test(petjs), '有空闲碎碎念（她闲下来会主动说话）')
  check(/nextIdleChatAt = now \+ \(120 \+ Math\.random\(\) \* 90\) \* 1000/.test(petjs),
    '空闲碎碎念有预算（2~3 分钟一句，不烦人）')
  check(/pickDynamic\('idle'\)/.test(petjs), '空闲碎碎念来自动态台词（记忆+人格），不是固定池')
}

const pbLayout = client.match(/PANEL_BUILD\s*=\s*(\d+)/)
check(pbLayout && Number(pbLayout[1]) >= 44, '面板构建号已升到 ' + (pbLayout ? pbLayout[1] : '?'))

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
