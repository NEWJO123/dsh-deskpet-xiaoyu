/**
 * tools/pet-browser-dialog-test.mjs —— 关掉盖在视频画面上的浏览器权限弹窗
 * ============================================================================
 * 真机实测（2026-11-22）：Edge 会弹一个模态的「允许/阻止」提示，它画在播放器上面：
 *   ① 它进截屏 ⇒ 桌宠看到的是弹窗不是画面（宠物就说「画面被遮挡，看不全」）；
 *   ② 它吃掉所有点击/按键 ⇒ 播放器控制栏根本不显形。
 * ⇒ 看到就关（UIA Invoke，优先「阻止」——拒绝权限最安全）。
 *
 * 守：
 *   ① 前台不是浏览器就不乱点；
 *   ② 关掉了如实回报；
 *   ③ 必须把播放器矩形传给脚本（否则可能点到 Edge 窗口自己的关闭按钮）；
 *   ④ 排除窗口装饰/标签页关闭按钮。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { parseDismissLine, runDismissDialog } from '../lib/pet-browser-dialog.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const check = (cond, m) => (cond ? ok(m) : bad(m))

console.log('浏览器权限弹窗要关掉（不挡画面、不被误当成播放器按钮）\n')

/* ① 解析脚本输出 */
{
  const p1 = parseDismissLine('noise\n{"ok":true,"found":true,"action":"dismissed","name":"X"}')
  check(p1.ok === true && p1.found === true && p1.action === 'dismissed', '解析关弹窗脚本的输出')
  const p2 = parseDismissLine('nope')
  check(p2.ok === false && p2.action === 'none', '没有 JSON 时如实失败')
}

/* ② 前台不是浏览器 ⇒ 拒绝动手 */
{
  const fakeSpawn = () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    setTimeout(() => {
      child.stdout.emit('data', JSON.stringify({ ok: false, found: false, action: 'none', reason: 'not-a-browser-window' }) + '\n')
      child.emit('close', 0)
    }, 1)
    return child
  }
  const r = await runDismissDialog({ pluginDir: '.', spawnImpl: fakeSpawn })
  check(r.ok === false && r.reason === 'not-a-browser-window', '前台不是浏览器就不乱点')
}

/* ③ 关掉了如实回报，且播放器矩形真的传进脚本参数 */
{
  let seenArgs = null
  const fakeSpawn = (cmd, args) => {
    seenArgs = args
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    setTimeout(() => {
      child.stdout.emit('data', JSON.stringify({ ok: true, found: true, action: 'dismissed', name: 'block' }) + '\n')
      child.emit('close', 0)
    }, 1)
    return child
  }
  const r = await runDismissDialog({
    pluginDir: '.',
    spawnImpl: fakeSpawn,
    videoRect: { x: 100, y: 300, w: 900, h: 610 },
  })
  check(r.ok === true && r.action === 'dismissed', '关掉弹窗后如实回报')
  check(seenArgs?.includes('-PlayerX') && seenArgs?.includes('100'), '播放器矩形真的传给了脚本（防点到浏览器关闭按钮）')
  check(seenArgs?.includes('-PlayerW') && seenArgs?.includes('900'), '播放器宽高真的传给了脚本')
}

/* ④ 接线：插件收到 blocker 才去关 */
{
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/dismissBlockingDialog/.test(src), '插件有「关掉盖在画面上的权限弹窗」这一步')
  check(/p\.blocker/.test(src), '收到 blocker 才会去关（不没事乱点）')
  check(/lastDismissAt/.test(src), '8 秒内不重复关（不打扰主人）')
  check(/videoRect: S\.playerClock\?\.videoRect/.test(src), '调用时把播放器矩形传进去')
  check(!/silenceSiteDanmaku|turnOffSiteDanmaku|turnOffGenericSiteDanmaku/.test(src), '看视频不再自动关站点弹幕')
  check(!/siteDanmaku: S\.lastSiteDanmaku/.test(src), 'state 里不再暴露站点弹幕开关状态')
}

/* ⑤ 脚本本身的危险按钮排除 */
{
  const ps = readFileSync(new URL('../tools/pet-dismiss-dialog.ps1', import.meta.url), 'utf8')
  const psCode = ps.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).join('\n')
  check(!/[\u4e00-\u9fff]/.test(psCode), 'pet-dismiss-dialog.ps1 的代码行是纯 ASCII')
  check(/0x963B/.test(ps) && /0x6B62/.test(ps), '「阻止」用码点拼（GBK 下不会乱码）')
  check(/InvokePattern/.test(ps), '用 UIA Invoke 关闭（不猜坐标）')
  check(/CaptionButton/.test(ps), '排除窗口装饰类（不会点到 Edge 的关闭按钮）')
  check(/\$PlayerW -gt 0 -and \$PlayerH -gt 0/.test(ps), '只认播放器矩形里面的按钮')
  check(/EdgeTabCloseButton|TabCloseButton/.test(ps), '排除标签页关闭按钮（不会关掉主人的标签）')
  check(/\^\(Edge\|Chrome/.test(ps), '排除所有浏览器外壳类（Edge/Chrome…）')
  check(/\$nm -match 'tab\|Tab\|window\|Window/.test(ps), '名字里带「标签/窗口」的一律不认')
}

/* ⑥ watcher 要报出 blocker */
{
  const ww = readFileSync(new URL('../tools/pet-window-watch.ps1', import.meta.url), 'utf8')
  check(/Find-BlockingDialog/.test(ww), '窗口监听能发现盖在画面上的弹窗')
  check(/blocker = \$blocker/.test(ww), 'blocker 随状态一起传上来')
}

/* ⑦ 窗口监听基础（原站点弹幕测试里顺带守的，迁移保留）：
 *   中文脚本清单 / window-watch 必须纯 ASCII / 视频矩形优先 video-area / SMTC 收集全部会话。 */
{
  const dir = new URL('../tools/', import.meta.url).pathname.replace(/^\//, '')
  const files = readdirSync(dir).filter((f) => f.endsWith('.ps1'))
  const cjkFiles = []
  for (const f of files) {
    const txt = readFileSync(join(dir, f), 'utf8')
    if (/[\u4e00-\u9fff]/.test(txt)) cjkFiles.push(f)
  }
  const known = ['pet-browser-url.ps1', 'pet-dial.ps1', 'pet-screen-capture.ps1', 'pet-window-cwd.ps1']
  const unexpected = cjkFiles.filter((f) => !known.includes(f))
  check(unexpected.length === 0, `没有新的脚本带中文（${unexpected.join(', ') || '无'}）`)
  const ww = readFileSync(new URL('../tools/pet-window-watch.ps1', import.meta.url), 'utf8')
  check(!/[\u4e00-\u9fff]/.test(ww), 'pet-window-watch.ps1 纯 ASCII（中文会让判断乱码）')
  check(/video-area\|video-perch/.test(ww), '视频矩形优先选 video-area（不是带侧栏的 primary-area）')
  check(/browserSessions/.test(ww), 'SMTC 收集全部浏览器会话（连播时不止一个）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 权限弹窗处理有问题。'); process.exit(1) }
console.log('✓ 浏览器权限弹窗处理正常，播放器不会被误关')
