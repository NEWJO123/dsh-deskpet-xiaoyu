/**
 * tools/pet-desktop-motion-test.mjs —— 桌宠与 Studio 的动作一致性
 * ============================================================================
 * 主人 2026-11-06：
 *   「网页版裙子都会上下摆动的，怎么桌宠就不会了」
 *
 * 真因不是帧率（真机 __petFps 已能到 60），而是桌面 pet.js 的 deform()
 * 漏了 Studio 里已经有的几块：
 *   · topwear 的 bust jiggle（裙摆/胸口弹性）
 *   · handwear 的手臂动作
 *   · 刘海块 bang
 *
 * 这份测试守这些代码块不许再被漏掉；同时守「预设弹幕关闭」不能把
 * 气泡里的“所思所想”一起关掉（否则主人看到的是永远不刷新的旧句子）。
 *
 * 用法：node tools/pet-desktop-motion-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const pet = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
const studio = readFileSync(join(root, 'tools', 'pet-page', 'studio.js'), 'utf8')
const idx = readFileSync(join(root, 'index.js'), 'utf8')
const page = readFileSync(join(root, 'tools', 'pet-page', 'index.html'), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => cond ? ok(m) : bad(m)

console.log('桌宠动作 / 碎碎念刷新一致性\n')

/* 1. 桌宠 deform 必须有 Studio 的三块动作 */
{
  is(/if \(L\.bn === 'topwear'\)[\s\S]{0,240}bounce\.dy \* e\.bust/.test(pet),
    '桌面 deform 有 topwear 的 bust jiggle（裙子/胸口会跟着弹）')
  is(/if \(L\.bn === 'handwear'\)[\s\S]{0,300}e\.armY \* 30/.test(pet),
    '桌面 deform 有 handwear 手臂动作')
  is(/if \(L\.bw\)[\s\S]{0,240}e\.bangL/.test(pet), '桌面 deform 有刘海块 bang 参数')
  is(/bounce\.dy\s*\*\s*e\.bust/.test(studio), 'Studio 仍有同款 bust jiggle（两边对齐）')
  is(/if \(L\.bn === 'topwear'\)[\s\S]{0,300}CHEST\.cy \+ e\.bustY/.test(pet),
    '桌面使用 Studio 同一组 CHEST/bustY 参数')
}

/* 2. 渲染循环与呼吸 */
{
  is(/function frameLoop\(now\)/.test(pet) && /requestAnimationFrame\(frameLoop\)/.test(pet),
    '桌宠仍在 requestAnimationFrame 主循环')
  is(/MC\.breath\(breathWarp\)/.test(pet) && /e\.breath/.test(pet) && /breathWarp \+= dt/.test(pet),
    '桌宠呼吸参数来自共享 MotionCore（2026-11-12 起走 breathWarp 累计时钟：打盹时 0.4 倍速，相位连续）')
  is(/function deform\(L, e\)/.test(pet), '桌宠 deform 存在')
}

/* 3. 碎碎念刷新：预设弹幕关闭不能关掉气泡 */
{
  const think = (idx.match(/const thinkTick = async \(\) => \{[\s\S]*?\n  \}/) || [''])[0]
  is(think.length > 200, '找到 thinkTick')
  is(!/petDanmakuPresetOff\s*\|\|\s*readVisionStore\(\)\.petVisionOn/.test(think),
    'thinkTick 不再把 petDanmakuPresetOff 和“屏幕开着”一起 early return')
  is(/if \(readVisionStore\(\)\.petVisionOn\)[\s\S]{0,220}maybeThought\(\)/.test(think),
    '只有屏幕观察开着时才走 perceiver，其余时候仍更新气泡碎碎念')
  is(/lastThinkSaid/.test(think) && /said === lastThinkSaid/.test(think),
    '同一句观察结果不会让气泡永远停在一句话（会换人格空闲台词）')
  is(/if \(!said \|\| said === lastThinkSaid\) return/.test(think), '连续重复仍无新句时跳过，不刷同一句')
  is(/if \(!said \|\| said === lastThinkSaid\) return[\s\S]{0,80}lastSaidAt = Date\.now\(\)[\s\S]{0,80}say\(said\)/.test(think),
    'thinkTick 真的会 say()，不是只读不写')
  /* 🔴 2026-11-10 主人：「我不喜欢预设」——预设池删掉后，
     她说的话**永远**该飘到弹幕上（不再受 danmakuPresetOff 影响）。 */
  is(/sayIt\(text, \{ chatter: true, viaDanmaku: true \}\)/.test(pet),
    '碎碎念会飘到弹幕（不再被预设开关挡住）')
}

/* 4. 页面缓存版本要跟着抬，否则 WebView2 还跑旧 pet.js */
{
  is(/pet\.js\?v=(\d+)/.test(page) && Number(RegExp.$1) >= 29, 'index.html 的 pet.js 版本号 ≥29（避免旧脚本缓存）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 桌宠动作或碎碎念刷新还没对齐。')
  process.exit(1)
}
console.log('桌宠动作 / 碎碎念刷新一致性全过 ✅')
