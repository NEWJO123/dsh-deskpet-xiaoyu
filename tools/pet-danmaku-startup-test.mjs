/**
 * tools/pet-danmaku-startup-test.mjs —— 全屏弹幕点了要等 10 秒才出来
 * ============================================================================
 * 主人原话：「点击全屏弹幕没有立刻出来，大约等了10秒」
 *
 * ## 真因（实测，三个叠加）
 *   ① **轨道没释放**（真凶）
 *      danmaku.html 的 stop() 清了池子，但**没有重置 laneFreeAt**
 *      ⇒ 上一轮的轨道到期时间还在（每条 7~11 秒）
 *      ⇒ start() 之后 spawn() 全被"轨道还占着"挡掉
 *      ⇒ 屏幕上要等 7~11 秒才有弹幕 ⇒ 主人的体感就是"等了 10 秒"。
 *      （局域弹幕那边有 laneFreeAt.fill(0)，**全屏这边漏了**。）
 *   ② **Chromium 节流**
 *      关弹幕走的是 DanmakuWin.Hide() ⇒ 隐藏的 WebView 被当后台标签页节流
 *      （setTimeout 压到 1 秒一次）⇒ 下次开要等它醒。
 *      ⇒ 改成"藏到屏幕外 + 全透明"，WebView 保持可见 ⇒ 不节流。
 *   ③ 起点在屏幕内（和局域那边一样的病，我上一轮只修了局域）
 *      spawn(vw - random*vw*0.95) ⇒ 只飞 0.05~0.95 屏宽就出界，
 *      可轨道记账按**完整 dur** ⇒ 轨道白占 ⇒ 新的挤不进来。
 *
 * ## 这个测试守什么
 *   ① stop() 必须释放 laneFreeAt（**这是真凶**）
 *   ② 隐藏弹幕层**不能**用 Hide()（会节流）
 *   ③ 起点在屏幕右边缘
 *   ④ 轨道按真实飞行时间记账
 *   ⑤ reload 必须**同时**重载全屏弹幕页
 *      （以前只重载主窗口 ⇒ 改了 danmaku.html 跑的还是旧代码 ⇒ 白查一轮）
 *   ⑥ 按钮条上不许再有"弹幕聊天"按钮（主人：「下方弹幕聊天按钮不要，因为有了」）
 *
 * 用法：node tools/pet-danmaku-startup-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const dm = readIf(join(root, 'tools', 'pet-page', 'danmaku.html'))
const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const html = readIf(join(root, 'tools', 'pet-page', 'index.html'))
const petjs = readIf(join(root, 'tools', 'pet-page', 'pet.js'))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('全屏弹幕点了立刻就出来 / 弹幕聊天按钮已删\n')

/* ① stop() 必须释放 laneFreeAt —— 真凶 */
{
  const i = dm.indexOf('function stop()')
  const body = i >= 0 ? dm.slice(i, i + 1200) : ''
  if (i < 0) bad('找不到 stop()')
  else if (/laneFreeAt\.fill\(0\)/.test(body)) {
    ok('stop() 释放了 laneFreeAt（**这是 10 秒延迟的真凶**）')
  } else {
    bad('stop() 没释放 laneFreeAt ⇒ 旧轨道还占着 ⇒ 要等 7~11 秒才有弹幕')
  }
}

/* ② 隐藏不能 Hide() */
{
  const i = host.indexOf('static void EnsureDanmakuWindow')
  const body = i >= 0 ? host.slice(i, i + 3000) : ''
  if (/DanmakuWin\.Hide\(\)/.test(body)) {
    bad('弹幕层还用 Hide() ⇒ 隐藏的 WebView 被 Chromium 节流 ⇒ 下次开要等它醒')
  } else {
    ok('弹幕层不用 Hide() 了（改成藏到屏幕外 + 全透明 ⇒ 不节流）')
  }
  if (/DanmakuWin\.Opacity = 0/.test(body) && /-32000/.test(body)) {
    ok('隐藏 = 透明 + 移到屏幕外')
  } else {
    bad('隐藏方式不对')
  }
}

/* ③ 起点在屏幕右边缘 */
{
  if (/spawn\(vw \+ Math\.random\(\) \* 60\)/.test(dm)) ok('开场弹幕起点在屏幕右边缘（走完整程）')
  else if (/spawn\(vw - Math\.random\(\) \* vw \* 0\.95\)/.test(dm)) {
    bad('开场弹幕起点在屏幕内 ⇒ 秒出界 ⇒ 轨道白占 7~11 秒')
  } else {
    bad('开场弹幕的起点写法认不出来')
  }
}

/* ④ 轨道按真实飞行时间 */
{
  if (/realDur/.test(dm)) ok('轨道按真实飞行时间记账（realDur）')
  else bad('轨道还是按理论时长记账 ⇒ 已出界的弹幕还占着轨道')
}

/* ⑤ reload 要一起重载全屏弹幕页 */
{
  const i = host.indexOf('reload dispatched')
  const body = i >= 0 ? host.slice(Math.max(0, i - 1500), i + 1500) : ''
  if (/DanmakuWv\.CoreWebView2\.Reload\(\)/.test(body)) {
    ok('reload 会一起重载全屏弹幕页（改了 danmaku.html 才会真的生效）')
  } else {
    bad('reload 只重载主窗口 ⇒ 改 danmaku.html 后跑的还是旧代码（白查过一轮）')
  }
}

/* ⑥ 弹幕聊天按钮已删 */
{
  if (!html.includes('data-act="chat-danmaku"')) ok('按钮条上没有"弹幕聊天"按钮了（主人：不要，因为有了）')
  else bad('按钮条上还有 chat-danmaku 按钮')
  if (!petjs.includes("act === 'chat-danmaku'")) ok('pet.js 里对应的死代码也撤了')
  else bad('pet.js 里还留着 chat-danmaku 分支（死代码）')
  // 弹幕聊天必须**内置**在弹幕模式里
  if (/chatDanmakuReact/.test(petjs)) ok('弹幕聊天仍内置在弹幕模式里（聊天时有弹幕回应）')
  else bad('弹幕聊天没有内置进弹幕模式 ⇒ 删按钮后就没弹幕回应了')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 弹幕还是慢。'); process.exit(1) }
console.log('✓ 全屏弹幕一点就出来')
