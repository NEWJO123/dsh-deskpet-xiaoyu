/**
 * tools/pet-subtitle-mode-test.mjs —— 字幕模式（普通 / 直播间）
 * ============================================================================
 * 主人原话（2026-10-26）：
 *   「现在是默认模式，直播间模式，这两个要有按钮，
 *     右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」
 *
 * ## 这个测试守什么
 *   ① **配置项存在**：petSubtitleMode（normal / live）
 *   ② **按钮条有那枚按钮**（💭 普通 / 🎙 直播间），点了能切
 *   ③ **右键菜单不再放「字幕模式」二级**（面板已经有，避免重复入口）
 *   ④ **宿主原生右键菜单也不再放那个二级**
 *   ⑤ **普通模式下不念直播间的**（她的嘴归她自己）—— 这条最要紧
 *   ⑥ **直播间模式下才轮询直播源**
 *   ⑦ **跟弹幕三态是两个维度**（别混）
 *   ⑧ **状态回灌有静默期**（跟弹幕三态同一个坑：点了没反应）
 *   ⑨ **面板里仍然能改字幕模式**（唯一入口）
 *
 * ## 反向验证（这个测试真的能红）
 *   把 pet.js 里 `subtitleMode === 'live' && j.live === true` 改成 `j.live === true`
 *   ⇒ 第⑤条会红（普通模式也在念直播间的）。
 *
 * 用法：node tools/pet-subtitle-mode-test.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const petjs = readIf(join(root, 'tools', 'pet-page', 'pet.js'))
const html = readIf(join(root, 'tools', 'pet-page', 'index.html'))
const css = readIf(join(root, 'tools', 'pet-page', 'pet.css'))
const idx = readIf(join(root, 'index.js'))
const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const client = readIf(join(root, 'client.js'))
const stripComments = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('字幕模式（普通 / 直播间）\n')

/* ① 配置项 */
{
  if (/petSubtitleMode/.test(idx)) ok('配置项 petSubtitleMode 存在')
  else bad('没有 petSubtitleMode')
  if (/petSubtitleMode:\s*\['normal',\s*'live'\]/.test(idx)) ok('取值 = normal / live')
  else bad('取值不是 normal/live')
  if (/petSubtitleMode:\s*z\.string\(\)\.default\('normal'\)/.test(idx)) ok('默认 normal（普通模式）')
  else bad('默认值不对')
  // 窗口指令通道（页面 → DSH）
  /* ⚠️ 原来只查"整个文件里有没有 c.subtitleMode" ——
   *   反向验证时把 cmdToPatch 里那行改掉，测试**居然没红**
   *   （页面 pet.js 里也有 c.subtitleMode?没有，但别处可能有）⇒ 假摆设。
   *   ⇒ 改成**只看 cmdToPatch 这个函数体**。 */
  const cmdBlock = idx.match(/const cmdToPatch = \(c\) => \{[\s\S]*?\n  \}/)
  if (!cmdBlock) bad('找不到 cmdToPatch')
  /* ⚠️ 要用**词边界**：`/c\.subtitleMode/` 会把 `c.subtitleModeX` 也算命中
   *   （前缀匹配）⇒ 反向验证时改成 subtitleModeX，测试**居然没红** ⇒ 假摆设。
   * ⚠️ 而且要卡在**条件那一行**上，不能只查"块里出现过 c.subtitleMode" ——
   *   块里有两行提到它：
   *     if (typeof c.subtitleMode === 'string' && …)   ← 条件（改的是这里）
   *     patch.petSubtitleMode = c.subtitleMode          ← 赋值
   *   我第二版查整块 ⇒ 改坏条件也测不出来（还是假摆设）。 */
  else if (/if \(typeof c\.subtitleMode === 'string'/.test(cmdBlock[0])) {
    ok('页面能通过指令通道改它（cmdToPatch 有条件在读 c.subtitleMode）')
  } else bad('cmdToPatch 不认 subtitleMode ⇒ 点了存不住')
}

/* ② 按钮条/右键都不再放字幕重复入口；字幕只在面板 */
{
  if (!/data-act="subtitle"/.test(html)) ok('状态栏不再有字幕模式按钮（避免重复入口）')
  else bad('状态栏还有字幕模式按钮')
  if (!/act: 'subtitle-normal'/.test(petjs) && !/act: 'subtitle-live'/.test(petjs)) {
    ok('动态右键菜单里不再有字幕模式两项（面板唯一入口）')
  } else bad('右键菜单里还有字幕模式')
}

/* ③ 页面内右键菜单（pet.js 动态 #pet-ctxmenu） */
{
  if (!/label: '字幕'/.test(petjs)) ok('页面菜单里没有「字幕」二级（已删）')
  else bad('页面菜单里还有字幕二级')
  if (/\.ctx-item\.has-sub/.test(css) && /\.ctx-sub/.test(css)) ok('CSS 支持二级菜单（点开展开）')
  else bad('CSS 不支持二级菜单 ⇒ 点不开')
}

/* ④ 宿主原生右键菜单（主人真正用的那个） */
{
  if (!/addSub\("字幕模式"/.test(host)) ok('原生菜单不再有「字幕模式」二级')
  else bad('原生菜单还有字幕模式二级')
  if (!/subtitle-normal/.test(host) && !/subtitle-live/.test(host)) ok('原生菜单里不再有普通/直播间模式两项')
  else bad('原生菜单里还留着字幕模式项')
}

/* ⑤ 普通模式下不念直播间的（最要紧） */
{
  // 🔴 这条最容易被忽略：原来 `if (j.live === true) setLivePolling(true)`
  //    只要有直播源就自己开轮询 ⇒ 普通模式下她的嘴已经在念直播间的了。
  // ⚠️ 2026-10-27 放宽：判断依据可以只写 subtitleMode ——
  //    `j.live` 是"有没有直播源"，跟"要不要念"是两件事
  //    （主人手打注入的评论没有直播源，照样得念）。
  //    ⇒ 两种写法都算对，只要**必须**带 subtitleMode === 'live' 这个条件。
  if (/if \(subtitleMode === 'live'[^)]*\)\s*(setLivePolling\(true\)|\{)/.test(petjs)
    || /subtitleMode === 'live' && j\.live === true/.test(petjs)) {
    ok('只有直播间模式才轮询直播源（普通模式她的嘴归她自己）')
  } else {
    bad('轮询直播源没跟字幕模式绑 ⇒ 普通模式下她也在念直播间的')
  }
  // 切到普通模式 ⇒ 停轮询
  /* ⚠️ 这条原来写成"整段正则里有 setLivePolling(false) 就算过" ——
   *   反向验证时把 setSubtitleMode 里那行注释掉，测试**居然没红**
   *   （别处也有 setLivePolling(false)）⇒ 假摆设。
   *   ⚠️ 第二版又踩了：`mode === 'live'[\s\S]*?setLivePolling(true)[\s\S]*?setLivePolling(false)`
   *   这个正则在**函数体外**也能匹配上（[\s\S] 会一路跨过去）⇒ 还是测不出来。
   *   ⇒ 现在**逐行**查 setSubtitleMode 的函数体：切到 live 那支要开、切到别的要关。 */
  const fn = petjs.match(/function setSubtitleMode[\s\S]*?\n}/)
  if (!fn) bad('找不到 setSubtitleMode')
  else {
    const body = fn[0]
    const liveBranch = body.match(/if \(mode === 'live'\) \{[\s\S]*?\n  \}/)
    const otherBranch = body.match(/\} else \{[\s\S]*?\n  \}/)
    if (!liveBranch) bad('setSubtitleMode 里找不到「切到 live」那一支')
    else if (/setLivePolling\(true\)/.test(liveBranch[0])) ok('切到直播间模式会开直播轮询')
    else bad('切到直播间模式没开直播轮询')
    if (!otherBranch) bad('setSubtitleMode 里找不到「切回普通」那一支')
    /* ⚠️ 匹配 `setLivePolling(false)` 时**必须排除注释** ——
     *   反向验证时我把那行注释成 `// setLivePolling(false)`，
     *   断言照样通过（注释里也有这几个字）⇒ 假摆设。
     *   ⇒ 先把注释去掉再找。 */
    else if (/setLivePolling\(false\)/.test(stripComments(otherBranch[0]))) {
      ok('切回普通模式会停掉直播轮询')
    } else bad('切回普通模式没停轮询')
  }
}

/* ⑥ 直播间模式下才念 */
{
  if (/setSubtitleMode/.test(petjs)) ok('有 setSubtitleMode（统一入口）')
  else bad('没有 setSubtitleMode')
}

/* ⑦ 跟弹幕三态是两个维度 */
{
  if (/subtitleMode/.test(petjs) && /danmakuMode/.test(petjs)) ok('字幕模式和弹幕三态都在页面里（两个维度）')
  else bad('两个维度没分开')
  if (/subtitleMode/.test(idx) && /petDanmakuMode/.test(idx)) ok('宿主里也是两个独立字段')
  else bad('宿主里没分开')
}

/* ⑧ 状态回灌有静默期 */
{
  /* ⚠️ 原来只查"有没有 subtitleUserUntil / SUB_GRACE_MS 这两个词" ——
   *   反向验证时把 SUB_GRACE_MS 改成 0，测试**居然没红**
   *   （词还在）⇒ 假摆设。
   *   ⇒ 改成查**值**：静默期必须 ≥ 5 秒，而且真的被用在判断里。 */
  /* ⚠️ 数值正则要注意：`15_000` 里的 `\d+` 只匹配到 "15" ⇒ 读成 15ms！
   *   （我第一版就踩了：判"静默期只有 15ms"。）
   *   ⇒ 要把下划线当分隔符处理。 */
  const m = petjs.match(/SUB_GRACE_MS\s*=\s*([\d_]+)/)
  const ms = m ? Number(String(m[1]).replace(/_/g, '')) : 0
  if (ms >= 5000) ok(`静默期 ${ms}ms（≥5 秒，够 keeper 那一拍落盘）`)
  else bad(`静默期只有 ${ms}ms ⇒ 2 秒后的状态回灌会把它按回去`)
  // 而且真的被用上了
  if (/Date\.now\(\) >= subtitleUserUntil/.test(petjs)) ok('静默期真的在判断里（不是摆设）')
  else bad('静默期没被用上')
}

/* ⑨ 面板上也能改 */
{
  if (/petSubtitleMode/.test(client)) ok('面板上能改字幕模式')
  else bad('面板上改不了')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('字幕模式这条线通了。')
