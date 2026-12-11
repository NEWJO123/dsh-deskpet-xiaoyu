// tools/pet-danmaku-full-test.mjs
// 全屏弹幕两件事：①她日常说的话要能进全屏；②全屏预设开关要跟状态同步。
// 这是跨页面链路（pet.js → PetHost.cs → danmaku.html），静态断言先守住接线；
// 真机表现由启动后的 __dmState / 截图再验一遍。

import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

const petjs = strip(readIf(join(root, 'tools', 'pet-page', 'pet.js')))
const html = strip(readIf(join(root, 'tools', 'pet-page', 'danmaku.html')))
const host = strip(readIf(join(root, 'tools', 'pet-host', 'PetHost.cs')))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('全屏弹幕：说话通道 + 预设开关\n')

/* ① 主窗口：她说的话在 full 模式下不能直接丢 */
{
  if (/function speakViaDanmaku\(/.test(petjs) && /pet:saydm:/.test(petjs)) {
    ok('full 模式下她的话会走 pet:saydm 转发')
  } else {
    bad('full 模式下 speakViaDanmaku 还是直接 return，话丢了')
  }
  if (/danmakuMode === 'full'/.test(petjs) && /splitForDanmaku\(text,\s*30\)/.test(petjs)) {
    ok('全屏说话按 30 字切句，避免一条长句溢出')
  } else {
    bad('全屏说话没有按全屏长度切句')
  }
}

/* ② 宿主：收到 pet:saydm 要转发给全屏页，未 ready 要排队 */
{
  if (/pet:saydm:/.test(host) && /PushSayDm\(/.test(host)) ok('宿主收到 pet:saydm 会转发')
  else bad('宿主没有 pet:saydm 处理分支')
  if (/FlushPendingSayDm\(/.test(host) && /PendingSayDm/.test(host)) {
    ok('全屏页未 ready 时排队，导航完成后补发')
  } else {
    bad('全屏页未 ready 时说话会丢')
  }
  if (/window\.__dmSay/.test(host)) ok('宿主调用全屏页 __dmSay')
  else bad('宿主没调用全屏页 __dmSay')
}

/* ③ 全屏页：__dmSay 要进队，不受预设开关影响 */
{
  if (/window\.__dmSay\s*=/.test(html)) ok('全屏页有 __dmSay 入口')
  else bad('全屏页没有 __dmSay 入口')
  if (/companionEnqueue\(\{\s*text:\s*t,\s*kind:\s*'say'/.test(html)) {
    ok('__dmSay 单独进她的说话队列')
  } else {
    bad('__dmSay 没有进队列')
  }
}

/* ④ 预设开关：全屏页不能写死，宿主必须一起推 */
{
  if (/let presetOff = false/.test(html) && !/let presetOff = true/.test(html)) {
    ok('全屏页预设默认不再写死为关闭')
  } else {
    bad('全屏页还把 presetOff 写死为 true')
  }
  if (/j\.danmakuPresetOff/.test(html) && /nextPreset/.test(html)) {
    ok('全屏页会读状态里的 danmakuPresetOff')
  } else {
    bad('全屏页不读 danmakuPresetOff')
  }
  if (/window\.__dmSetPreset\s*=/.test(html)) ok('全屏页有 __dmSetPreset')
  else bad('全屏页没有 __dmSetPreset')
  if (/__dmSetPreset/.test(host) && /PresetDanmakuPreferred/.test(host)) {
    ok('宿主把预设开关即时推给全屏页')
  } else {
    bad('宿主没把预设开关推给全屏页')
  }
  if (/pet:danmaku-preset:/.test(petjs) && /pet:danmaku-preset:/.test(host)) {
    ok('右键点预设开关会走 pet:danmaku-preset 即时通知')
  } else {
    bad('右键预设开关没有即时通知链路')
  }
}

/* ⑤ 旧版 vision_on 拦截不能复活 */
{
  if (!/visionOn/.test(html)) ok('全屏页不再用 vision_on 拦预设')
  else bad('全屏页还有 vision_on 拦预设的旧逻辑')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
console.log('✓ 全屏弹幕说话与预设链路接线完整')
