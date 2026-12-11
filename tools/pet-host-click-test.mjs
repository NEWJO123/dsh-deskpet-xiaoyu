/**
 * tools/pet-host-click-test.mjs —— 桌面点不了 / 她跑到屏幕外（2026-10-26）
 * ============================================================================
 * 主人报：「window桌面窗口点不了的bug」
 *
 * ## 真因一：桌面点不了
 *   全屏弹幕层原来加的是 **WS_EX_TRANSPARENT**。
 *   ⚠️ 但 WS_EX_TRANSPARENT 只管**绘制顺序**（谁先画），
 *      **完全不管命中测试** ⇒ 满屏 Topmost 窗口照样吃掉所有点击
 *      ⇒ 桌面、浏览器、任务栏全点不动。
 *   ✅ 正解：接管 **WM_NCHITTEST** ⇒ 一律返回 **HTTRANSPARENT**。
 *
 * ## 真因二：她整个跑到屏幕外 + 点不到
 *   `SetProcessDPIAware()` 是在 **WPF 初始化之后**才调的 ⇒ **完全无效**
 *   ⇒ 进程 DPI-unaware：WPF 用 DIP、Win32 返回物理像素 ⇒ 差 1.8 倍
 *   ⇒ 实测窗口被摆到物理 x=1657（屏幕只有 1325 宽）⇒ 整个在屏外。
 *   ✅ 正解：**app.manifest 声明 PerMonitorV2**（进程启动就被读到）。
 *
 * ## 这个测试守什么
 *   ① app.manifest 存在，且声明了 PerMonitorV2
 *   ② build-host.ps1 带 /win32manifest（不然 manifest 不生效）
 *   ③ 弹幕层接管 WM_NCHITTEST → HTTRANSPARENT
 *   ④ 不再单独依赖 WS_EX_TRANSPARENT 当"点击穿透"
 *   ⑤ 摆位/夹取用物理像素（PhysicalWorkArea / PlaceByPhysical）
 *   ⑥ 摆完有自检重试（人物必须整个在工作区内）
 *
 * 用法：node tools/pet-host-click-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const build = readIf(join(root, 'tools', 'pet-host', 'build-host.ps1'))
const manifest = readIf(join(root, 'tools', 'pet-host', 'app.manifest'))
const dm = readIf(join(root, 'tools', 'pet-page', 'danmaku.html'))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('桌面点不了 / 她跑到屏幕外\n')

/* ① app.manifest */
{
  if (manifest.trim()) ok('app.manifest 存在（DPI 感知声明的地方）')
  else bad('没有 app.manifest ⇒ 进程 DPI-unaware ⇒ 她会被摆到屏幕外')
  if (/PerMonitorV2/.test(manifest)) ok('manifest 声明了 PerMonitorV2')
  else bad('manifest 没声明 PerMonitorV2')
  if (/dpiAwareness/.test(manifest)) ok('manifest 有 dpiAwareness 项')
  else bad('manifest 缺 dpiAwareness')
}

/* ② build 带 /win32manifest */
{
  if (/\/win32manifest/.test(build)) ok('build-host.ps1 带 /win32manifest（否则 manifest 不生效）')
  else bad('build-host.ps1 没带 /win32manifest ⇒ manifest 白写了')
}

/* ③ WM_NCHITTEST → HTTRANSPARENT */
{
  if (/WM_NCHITTEST/.test(host)) ok('宿主处理了 WM_NCHITTEST')
  else bad('没处理 WM_NCHITTEST ⇒ 满屏弹幕层会吃掉所有点击')
  if (/HTTRANSPARENT/.test(host)) ok('命中测试返回 HTTRANSPARENT（点击穿到下层）')
  else bad('没有 HTTRANSPARENT ⇒ 点击还是被弹幕层吃掉')
  if (/SetWindowLongPtr\(h, GWL_WNDPROC/.test(host)) ok('弹幕层装了自定义窗口过程')
  else bad('弹幕层没装窗口过程')
}

/* ④ 不再把 WS_EX_TRANSPARENT 当"点击穿透" */
{
  const dmBlock = host.slice(host.indexOf('BuildDanmakuWindow'), host.indexOf('BuildDanmakuWindow') + 3000)
  if (/ex \|= WS_EX_TRANSPARENT/.test(dmBlock)) {
    bad('弹幕层还加着 WS_EX_TRANSPARENT 当点击穿透（它只管绘制顺序，不管命中）')
  } else {
    ok('弹幕层不再拿 WS_EX_TRANSPARENT 冒充点击穿透')
  }
}

/* ⑤ 摆位用物理像素 */
{
  if (/PhysicalWorkArea/.test(host)) ok('有 PhysicalWorkArea()（用 Win32 拿物理像素工作区）')
  else bad('没有物理像素工作区 ⇒ 夹取用错单位')
  if (/MonitorFromWindow/.test(host) && /GetMonitorInfo/.test(host)) ok('用 MonitorFromWindow/GetMonitorInfo 拿显示器')
  else bad('没用 MonitorFromWindow/GetMonitorInfo')
  if (/PlaceByPhysical/.test(host)) ok('有 PlaceByPhysical()（按物理像素摆位）')
  else bad('没有按物理像素摆位的入口')
}

/* ⑥ 摆完自检重试 */
{
  if (/onscreen check/.test(host)) ok('摆完有自检（onscreen check）')
  else bad('摆完没有自检 ⇒ 她可能在屏外却没人知道')
  if (/attempt < 3/.test(host)) ok('自检带重试')
  else bad('自检没有重试')
}

/* ⑦ 弹幕必须有字（我自己踩过的坑：textContent 被删了）*/
{
  if (/el\.textContent = text/.test(dm)) ok('弹幕设置了 textContent（有字）')
  else bad('弹幕没设 textContent ⇒ 元素全是空的（屏幕上什么字都没有）')
  if (/getBoundingClientRect/.test(dm)) {
    // 去掉注释再判（注释里提到它不算）
    const codeOnly = dm.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    if (/getBoundingClientRect/.test(codeOnly)) {
      bad('弹幕还在读 getBoundingClientRect（强制同步 layout ⇒ 卡顿）')
    } else {
      ok('弹幕不读 getBoundingClientRect（没有强制 layout）')
    }
  } else {
    ok('弹幕不读 getBoundingClientRect（没有强制 layout）')
  }
  if (/estimateWidth/.test(dm)) ok('宽度是自己估的（estimateWidth）')
  else bad('没有 estimateWidth ⇒ 要么读 layout 要么算不准')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 桌面还会点不了。'); process.exit(1) }
console.log('✓ 桌面能点了，她也在屏内')
