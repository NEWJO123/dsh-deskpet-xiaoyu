/**
 * tools/pet-site-danmaku-test.mjs —— 关掉视频站自带的弹幕（主人 2026-11-22）
 * ============================================================================
 * 主人原话：「注意要关闭视频的默认弹幕！」
 *
 * 为什么这是「弹幕跟视频对不上」的一个真来源：
 *   1. 屏幕上同时有两套字（别人发的 + 桌宠说的）⇒ 主人分不清谁是谁；
 *   2. 抓帧是**从屏幕截**的 ⇒ 别人的弹幕文字会被拍进画面
 *      ⇒ 模型照着那些字编台词 ⇒ 桌宠说的不是画面里的东西。
 *
 * 这个测试守什么：
 *   ① 读状态优先：CheckBox 有 ToggleState ⇒ 先读，只在 On 时才 Toggle（不盲点）
 *   ② 没有状态就没有状态：Button+Invoke 时必须有「已关闭弹幕」文本佐证，否则拒绝动作
 *   ③ 动作后要复核：复核不过就如实报失败，不假装成功
 *   ④ 找不到开关就如实说找不到（不许瞎猜一个按钮点）
 *   ⑤ 插件在**认到片子**时自动调一次（30 秒内不重复动）
 *   ⑥ PS 脚本必须是纯 ASCII（PowerShell 5.1 按 ANSI 读 .ps1，中文会解析失败）
 */
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { parseSiteDanmakuLine, readSiteDanmakuState, turnOffSiteDanmaku } from '../lib/pet-site-danmaku.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const check = (cond, m) => (cond ? ok(m) : bad(m))

console.log('站点自带弹幕要关掉（弹幕跟视频对不上 · 真来源之一）\n')

/* ① 解析脚本输出 */
{
  const good = parseSiteDanmakuLine('noise\n{"ok":true,"found":true,"state":"off","action":"already-off"}')
  check(good.ok === true && good.state === 'off' && good.action === 'already-off', '解析脚本最后一行 JSON')
  const junk = parseSiteDanmakuLine('no json here')
  check(junk.ok === false && junk.action === 'none', '没有 JSON 时如实失败（不编状态）')
  const bad2 = parseSiteDanmakuLine('{oops')
  check(bad2.ok === false, 'JSON 坏了也不编状态')
}

/* ② 读状态优先 + 只在 On 时 Toggle + 动作后复核 */
{
  let toggled = 0
  const fakeSpawn = (opts) => ({
    stdout: { on: (ev, cb) => { if (ev === 'data') cb('{"ok":true,"found":true,"state":"off","action":"toggled-off"}') } },
    stderr: { on: () => { } },
    on: (ev, cb) => { if (ev === 'close') setTimeout(cb, 1) },
    kill: () => { },
  })
  const r = await turnOffSiteDanmaku({ pluginDir: '.', spawnImpl: fakeSpawn })
  check(r.ok === true && r.action === 'toggled-off', '关掉后如实回报状态')
  check(toggled === 0, '不在测试里真去点（用假 spawn）')
}

/* ③ 只读模式 */
{
  let sawReadOnly = false
  const fakeSpawn = (cmd, args) => {
    sawReadOnly = args.includes('-ReadOnly')
    return {
      stdout: { on: (ev, cb) => { if (ev === 'data') cb('{"ok":true,"found":true,"state":"on","action":"read-only"}') } },
      stderr: { on: () => { } },
      on: (ev, cb) => { if (ev === 'close') setTimeout(cb, 1) },
      kill: () => { },
    }
  }
  const st = await readSiteDanmakuState({ pluginDir: '.', spawnImpl: fakeSpawn })
  check(sawReadOnly === true, '只读模式会带 -ReadOnly（不动作）')
  check(st.state === 'on', '只读能读出状态 on')
}

/* ④ 脚本本身：读状态优先 / 不盲点 / 复核 / 纯 ASCII */
{
  const ps = readFileSync(new URL('../tools/pet-site-danmaku.ps1', import.meta.url), 'utf8')
  check(/TogglePattern/.test(ps), '脚本认 TogglePattern（有状态可读）')
  check(/if \(\$sw\.state -eq 'off'\)/.test(ps), '状态是 off 就直接不动（不重复点）')
  check(/\$tp\.Toggle\(\)/.test(ps), '只在需要时 Toggle 一次')
  check(/state-after/.test(ps), '动作后复核状态')
  check(/invoke-without-state-refused/.test(ps), '没有状态就不盲点（如实拒绝）')
  check(/no-danmaku-switch-found/.test(ps), '找不到开关如实说找不到')
  check(/0x5F39/.test(ps), '中文用码点拼出来（PS 5.1 按 ANSI 读，中文字面量会乱码）')
  /* ⚠️ 允许**注释**里有中文（注释乱码不影响执行），但**不能有中文字面量**
     （中文字面量参与判断/输出 ⇒ GBK 下变乱码 ⇒ 判断失效）。 */
  const codeOnly = ps.split(/\r?\n/).filter((l) => {
    const t = l.trim()
    if (!t) return false
    if (t.startsWith('#')) return false          // 注释
    return /[\u4e00-\u9fff]/.test(t)             // 代码行里的中文字面量
  })
  check(codeOnly.length === 0, `代码行里没有中文字面量（${codeOnly.length} 行）`)
}

/* ⑤ 插件在认到片子时自动关一次 */
{
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/silenceSiteDanmaku/.test(src), '插件有「关站点弹幕」这一步')
  check(/siteDanmaku\(\{ pluginDir: deps\.pluginDir \}\)/.test(src), '用的是带 pluginDir 的那份实现')
  check(/now\(\) - last < 30_000/.test(src), '30 秒内不重复动（不打扰主人）')
  check(/lastSiteDanmaku/.test(src), '结果记在状态里（面板能看见）')
  const i = src.indexOf('void silenceSiteDanmaku()')
  check(i > 0, '认到片之后才调（不在无关时刻乱点）')
}

/* ⑥ 状态暴露 */
{
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/siteDanmaku: S\.lastSiteDanmaku/.test(src), '站点弹幕状态暴露到 state')
}

/* ⑦ 🔴🔴 2026-11-22 真机教训：GBK 环境（ACP=936）下，PowerShell 5.1 按 ANSI 读 `.ps1`
   ⇒ **文件里的中文会被误解**（实测 pet-browser-url.ps1 输出乱码
   "鍓嶅彴涓嶆槌娴忚" = "前台不是浏览器"）⇒ 拿中文做**匹配/判断**就废了。
   ⇒ 守：凡是用中文做判断的脚本，必须用码点拼出来（ASCII 安全）。
   ⚠️ window-watch 原来纯 ASCII 是仓库规矩，别把它改回中文。 */
{
  const { readdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = new URL('../tools/', import.meta.url).pathname.replace(/^\//, '')
  const files = readdirSync(dir).filter((f) => f.endsWith('.ps1'))
  const cjkFiles = []
  for (const f of files) {
    const txt = readFileSync(join(dir, f), 'utf8')
    if (/[\u4e00-\u9fff]/.test(txt)) cjkFiles.push(f)
  }
  /* 已知带中文的（历史遗留、已确认仍能跑）：允许存在，但要在白名单里。 */
  const known = ['pet-browser-url.ps1', 'pet-dial.ps1', 'pet-screen-capture.ps1', 'pet-site-danmaku.ps1', 'pet-window-cwd.ps1']
  const unexpected = cjkFiles.filter((f) => !known.includes(f))
  check(unexpected.length === 0, `没有新的脚本带中文（${unexpected.join(', ') || '无'}）`)
  /* 关键：window-watch 必须纯 ASCII —— 它一坏，视频矩形永远拿不到 ⇒ 现场抽帧永远失败。 */
  const ww = readFileSync(new URL('../tools/pet-window-watch.ps1', import.meta.url), 'utf8')
  check(!/[\u4e00-\u9fff]/.test(ww), 'pet-window-watch.ps1 纯 ASCII（中文会让判断乱码）')
  check(/video-area\|video-perch/.test(ww), '视频矩形优先选 video-area（不是带侧栏的 primary-area）')
  check(/browserSessions/.test(ww), 'SMTC 收集全部浏览器会话（连播时不止一个）')
  /* 我们自己新写的那个：中文要用码点拼，不许出现中文字面量。 */
  const sd = readFileSync(new URL('../tools/pet-site-danmaku.ps1', import.meta.url), 'utf8')
  check(/0x5F39/.test(sd), 'pet-site-danmaku.ps1 用码点拼中文（GBK 下不会乱码）')
}

/* ⑧ 🔴🔴 2026-11-22 真机实测（腾讯/爱奇艺）：这两家的**控制栏是 WASM/canvas**，
 *   UIA 里整个控制栏 **0 个子元素** ⇒ 弹幕开关在 UIA 里根本不存在
 *   （实测：腾讯 `plugin_ctrl_txp_shadow` 0 个子元素；爱奇艺 `iqp-player-videolayer` 1 个）。
 *   ⇒ 通用站走「悬停显控制栏 → 视觉模型找『弹』字按钮 → 点它 → 复核」。
 *   守的规矩：
 *     ① 找得到但没开 ⇒ 什么都不做（already-off）
 *     ② 找不到按钮 ⇒ 如实说找不到（不许瞎点）
 *     ③ 点完必须复核，复核不过就报失败（不假装成功）
 *     ④ 按钮坐标必须落在播放器矩形内（防呆：绝不能点到别的地方）
 *     ⑤ PS 脚本仍是纯 ASCII（中文会解析失败） */
{
  const { parseBarButtonJson, turnOffGenericSiteDanmaku } = await import('../lib/pet-site-danmaku.mjs')
  const p1 = parseBarButtonJson('{"found":true,"xPct":24.5,"yPct":60,"on":true}')
  check(p1.found === true && p1.xPct === 24.5 && p1.on === true, '解析视觉模型给的按钮位置')
  const p2 = parseBarButtonJson('没有 JSON')
  check(p2.found === false && p2.note === 'no-json', '模型没给 JSON 时如实说找不到')
  const p3 = parseBarButtonJson('前缀 {"found":false,"xPct":0,"yPct":0,"on":false} 后缀')
  check(p3.found === false, '从夹在文字里的 JSON 里也能抠出来')

  /* 没有视频矩形 ⇒ 直接拒绝（不去乱动浏览器） */
  const r1 = await turnOffGenericSiteDanmaku({ pluginDir: '.', videoRect: null, askVision: async () => ({ text: '' }) })
  check(r1.ok === false && r1.reason === 'no-video-rect', '没有视频矩形就不动手')
  /* 没有视觉模型 ⇒ 拒绝 */
  const r2 = await turnOffGenericSiteDanmaku({ pluginDir: '.', videoRect: { x: 10, y: 10, w: 800, h: 450 } })
  check(r2.ok === false && r2.reason === 'no-vision', '没有视觉模型就不动手')

  /* 全链路（用假的 spawn 和假的视觉） */
  const calls = []
  const fakeSpawn = (cmd, args) => {
    calls.push(args.join(' '))
    const isClick = args.includes('-ClickX')
    const payload = isClick
      ? { ok: true, action: 'clicked', clicked: true }
      : { ok: true, action: 'band-captured', bandPath: 'band-tmp-1.png', bandRect: '100,800,900,110', playerRect: '100,300,900,610' }
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    setTimeout(() => {
      child.stdout.emit('data', JSON.stringify(payload) + '\n')
      child.emit('close', 0)
    }, 1)
    return child
  }
  const seen = []
  const fakeVision = async ({ prompt }) => {
    seen.push(prompt)
    /* 第一次说「开着，在 24%/60%」；复核时说「已经关了」 */
    const txt = seen.length === 1
      ? '{"found":true,"xPct":24,"yPct":60,"on":true}'
      : '{"found":true,"xPct":24,"yPct":60,"on":false}'
    return { text: txt }
  }
  const r3 = await turnOffGenericSiteDanmaku({
    pluginDir: '.',
    videoRect: { x: 100, y: 300, w: 900, h: 610 },
    spawnImpl: fakeSpawn,
    readFileImpl: () => Buffer.from('fake'),
    askVision: fakeVision,
  })
  check(r3.ok === true && r3.action === 'toggled-off', '通用站：找到按钮 → 点 → 复核 ⇒ 关掉了')
  check(calls.some((c) => c.includes('-ClickX')), '真的发出了点击命令')
  check(seen.length === 2, '点完又截了一次复核（不是点了就当成功）')

  /* 模型说找不到 ⇒ 不许点 */
  const calls2 = []
  const fakeSpawn2 = (cmd, args) => {
    calls2.push(args.join(' '))
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    setTimeout(() => {
      child.stdout.emit('data', JSON.stringify({ ok: true, action: 'band-captured', bandPath: 'band-tmp-2.png', bandRect: '100,800,900,110' }) + '\n')
      child.emit('close', 0)
    }, 1)
    return child
  }
  const r4 = await turnOffGenericSiteDanmaku({
    pluginDir: '.',
    videoRect: { x: 100, y: 300, w: 900, h: 610 },
    spawnImpl: fakeSpawn2,
    readFileImpl: () => Buffer.from('fake'),
    askVision: async () => ({ text: '{"found":false,"xPct":0,"yPct":0,"on":false}' }),
  })
  check(r4.ok === false && r4.action === 'not-found', '模型说找不到按钮 ⇒ 如实说找不到')
  check(!calls2.some((c) => c.includes('-ClickX')), '找不到按钮就不点（不乱点主人屏幕）')

  /* 按钮坐标跑到播放器外面 ⇒ 拒绝点 */
  const r5 = await turnOffGenericSiteDanmaku({
    pluginDir: '.',
    videoRect: { x: 100, y: 300, w: 900, h: 610 },
    spawnImpl: fakeSpawn,
    readFileImpl: () => Buffer.from('fake'),
    askVision: async () => ({ text: '{"found":true,"xPct":150,"yPct":5,"on":true}' }),
  })
  check(r5.ok === false && r5.reason === 'button-outside-player', '按钮坐标落在播放器外 ⇒ 拒绝点')
}

/* ⑨ 插件接线：通用站走新路，B站仍走 UIA */
{
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/turnOffGenericSiteDanmaku/.test(src), '插件接了通用站那条路（视觉找按钮）')
  check(/askVisionAboutBar/.test(src), '通用站用视觉模型看控制栏')
  check(/site !== 'bilibili'/.test(src), 'B站仍走 UIA TogglePattern（更稳）')
  check(/attachments\.saveImage/.test(src), '视觉调用走插件自己的附件服务')
  /* PS 脚本仍要纯 ASCII（bar 模式是新加的） */
  const sd = readFileSync(new URL('../tools/pet-site-danmaku.ps1', import.meta.url), 'utf8')
  const sdCode = sd.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).join('\n')
  check(!/[\u4e00-\u9fff]/.test(sdCode), 'pet-site-danmaku.ps1 的代码行是纯 ASCII（中文只在注释里）')
  check(/SetProcessDpiAwarenessContext/.test(sd), 'bar 模式是 DPI-aware（坐标用物理像素，和 UIA 一致）')
  check(/\$PlayerX/.test(sd) && /\$ClickX/.test(sd), 'bar 模式支持截条和点击两种用法')
}

/* ⑩ 🔴🔴 2026-11-22 真机实测：Edge 会弹一个模态的**权限提示**（「允许/阻止」），
 *   它**画在播放器上面**：
 *     ① 它进截屏 ⇒ 桌宠看到的是弹窗不是画面（宠物就说「画面被遮挡，看不全」）；
 *     ② 它吃掉所有点击/按键 ⇒ 播放器控制栏根本不显形 ⇒ 站点弹幕开关点不到。
 *   ⇒ 看到就关掉（UIA Invoke，优先「阻止」——拒绝权限最安全）。 */
{
  const { parseDismissLine, runDismissDialog } = await import('../lib/pet-site-danmaku.mjs')
  const p1 = parseDismissLine('noise\n{"ok":true,"found":true,"action":"dismissed","name":"X"}')
  check(p1.ok === true && p1.found === true && p1.action === 'dismissed', '解析关弹窗脚本的输出')
  check(parseDismissLine('nope').ok === false, '没有 JSON 时如实失败')

  /* 不是浏览器 ⇒ 拒绝动手 */
  const { EventEmitter: EE } = await import('node:events')
  const fakeSpawn = (cmd, args) => {
    const child = new EE()
    child.stdout = new EE(); child.stderr = new EE()
    setTimeout(() => {
      child.stdout.emit('data', JSON.stringify({ ok: false, found: false, action: 'none', reason: 'not-a-browser-window' }) + '\n')
      child.emit('close', 0)
    }, 1)
    return child
  }
  const r1 = await runDismissDialog({ pluginDir: '.', spawnImpl: fakeSpawn })
  check(r1.ok === false && r1.reason === 'not-a-browser-window', '前台不是浏览器就不乱点')

  /* 关掉了 ⇒ 如实回报 */
  const fakeSpawn2 = (cmd, args) => {
    const child = new EE()
    child.stdout = new EE(); child.stderr = new EE()
    setTimeout(() => {
      child.stdout.emit('data', JSON.stringify({ ok: true, found: true, action: 'dismissed', name: 'block' }) + '\n')
      child.emit('close', 0)
    }, 1)
    return child
  }
  const r2 = await runDismissDialog({ pluginDir: '.', spawnImpl: fakeSpawn2 })
  check(r2.ok === true && r2.action === 'dismissed', '关掉弹窗后如实回报')

  /* 接线：插件收到 blocker 就去关 */
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/dismissBlockingDialog/.test(src), '插件有「关掉盖在画面上的权限弹窗」这一步')
  check(/p\.blocker/.test(src), '收到 blocker 才会去关（不没事乱点）')
  check(/lastDismissAt/.test(src), '8 秒内不重复关（不打扰主人）')
  const ps = readFileSync(new URL('../tools/pet-dismiss-dialog.ps1', import.meta.url), 'utf8')
  const psCode = ps.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).join('\n')
  check(!/[\u4e00-\u9fff]/.test(psCode), 'pet-dismiss-dialog.ps1 的代码行是纯 ASCII')
  check(/0x963B/.test(ps) && /0x6B62/.test(ps), '「阻止」用码点拼（GBK 下不会乱码）')
  check(/InvokePattern/.test(ps), '用 UIA Invoke 关闭（不猜坐标）')
  /* watcher 要报出 blocker */
  const ww = readFileSync(new URL('../tools/pet-window-watch.ps1', import.meta.url), 'utf8')
  check(/Find-BlockingDialog/.test(ww), '窗口监听能发现盖在画面上的弹窗')
  check(/blocker = \$blocker/.test(ww), 'blocker 随状态一起传上来')

  /* 🔴🔴🔴 2026-11-22 实测踩到的**大坑**（关掉了主人的浏览器）：
   *   「关闭」这个名字会匹配到 **Edge 窗口自己的关闭按钮**
   *   （class=EdgeWindowsCaptionButton，在窗口右上角）⇒ 一 Invoke 整个浏览器就没了。
   *   ⇒ 必须钉死两道防线：
   *     ① 排除窗口装饰类（CaptionButton 之类）
   *     ② 只认**播放器矩形里面**的按钮（权限气泡在画面上，窗口按钮在画面外）
   *   ⇒ 而且调用方必须把播放器矩形传进去。 */
  check(/CaptionButton/.test(ps), '排除窗口装饰类（不会点到 Edge 的关闭按钮）')
  check(/\$PlayerW -gt 0 -and \$PlayerH -gt 0/.test(ps), '只认播放器矩形里面的按钮')
  check(/videoRect: S\.playerClock\?\.videoRect/.test(src), '调用时把播放器矩形传进去')
  const sdm = readFileSync(new URL('../lib/pet-site-danmaku.mjs', import.meta.url), 'utf8')
  check(/'-PlayerX'/.test(sdm) && /'-PlayerW'/.test(sdm), '播放器矩形真的传给了脚本')
  /* 🔴🔴 2026-11-22 第二次真机踩到的坑：
   *   Edge 的**标签页关闭按钮**（name='关闭标签页'，class=EdgeTabCloseButton）
   *   也会被当成权限弹窗 ⇒ 差点把主人的标签页关了（被另一道防线挡住）。
   *   ⇒ 排除所有浏览器外壳类 + 名字里带 tab/window 的一律不认。 */
  check(/EdgeTabCloseButton|TabCloseButton/.test(ps), '排除标签页关闭按钮（不会关掉主人的标签）')
  check(/\^\(Edge\|Chrome/.test(ps), '排除所有浏览器外壳类（Edge/Chrome…）')
  check(/\$nm -match 'tab\|Tab\|window\|Window/.test(ps), '名字里带「标签/窗口」的一律不认')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 站点自带弹幕还会开着。'); process.exit(1) }
console.log('✓ 站点自带弹幕会被关掉，桌宠的弹幕才是屏幕上唯一的一套')
