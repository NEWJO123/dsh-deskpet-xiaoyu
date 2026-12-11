/**
 * tools/pet-danmaku-form-test.mjs —— 弹幕出现方式（飘过 / 突然出现 / 停一下 / 混合）
 * ============================================================================
 * 主人 2026-11-07：
 *   「出个字幕出现的方式的功能，按钮，流动，突然出现，混合之类的，我不懂专业名词」
 *
 * 守：
 *   ① 配置项存在且三处齐全（schema / DEFAULTS / ENUMS）—— 少一处就存不住
 *   ② 面板有四个按钮（飘过 / 突然出现 / 停一下 / 混合）
 *   ③ 右键原生菜单有「弹幕出现方式」二级，当前项打 ✔
 *   ④ 状态文件 + /state 都带 danmakuForm（页面两条路都读得到）
 *   ⑤ 局域页 pet.js：按全局方式选动画；混合才走内容自适应
 *   ⑥ 全屏页 danmaku.html：同一套映射；fixed 交替 top/bottom
 *   ⑦ 指令通道认 danmakuForm（右键点了要能落盘）
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

console.log('弹幕出现方式（飘过 / 突然出现 / 停一下 / 混合）\n')

const idx = read('index.js')
const client = read('client.js')
const pet = read('tools/pet-page/pet.js')
const dm = read('tools/pet-page/danmaku.html')
const host = read('tools/pet-host/PetHost.cs')

/* 1. 配置三处齐全 */
console.log('1. 配置项（少一处就存不住）')
{
  is(/petDanmakuForm:\s*z\.string\(\)\.default\('mix'\)/.test(idx), 'schema 有 petDanmakuForm，默认混合')
  is(/petDanmakuForm:\s*'mix'/.test(idx), 'DEFAULTS 有 petDanmakuForm（normalize 不会丢掉它）')
  is(/petDanmakuForm:\s*\['scroll',\s*'pop',\s*'fixed',\s*'mix'\]/.test(idx), 'ENUMS 认得四个值')
  is(/danmakuForm:\s*String\(cfg\.petDanmakuForm/.test(idx), '状态文件写出 danmakuForm（页面 2 秒轮询读得到）')
  is(/danmakuForm:\s*String\(cfg\.petDanmakuForm/.test(idx), '/state 也带 danmakuForm（页面轮询读得到）')
  is(/patch\.petDanmakuForm = c\.danmakuForm/.test(idx), '指令通道认 danmakuForm（右键能落盘）')
}

/* 2. 面板按钮 */
console.log('\n2. 面板按钮')
{
  is(/弹幕出现方式/.test(client), '面板有一行「弹幕出现方式」')
  is(/v:\s*'scroll',\s*label:\s*'飘过'/.test(client), '有「飘过」按钮')
  is(/v:\s*'pop',\s*label:\s*'突然出现'/.test(client), '有「突然出现」按钮')
  is(/v:\s*'fixed',\s*label:\s*'停一下'/.test(client), '有「停一下」按钮')
  is(/v:\s*'mix',\s*label:\s*'混合'/.test(client), '有「混合」按钮')
}

/* 3. 右键原生菜单 */
console.log('\n3. 右键菜单')
{
  is(/addSub\("弹幕出现方式"/.test(host), '原生菜单有「弹幕出现方式」二级')
  is(/danmaku-form-scroll/.test(host) && /danmaku-form-pop/.test(host)
    && /danmaku-form-fixed/.test(host) && /danmaku-form-mix/.test(host), '四项都在菜单里')
  is(/DanmakuFormFromState\(\)/.test(host), '菜单打开时现读当前值（✔ 标得对）')
  is(/DanmakuForm == "mix" \?/.test(host), '当前项打 ✔（按当前值拼标记）')
}

/* 4. 局域页 pet.js */
console.log('\n4. 局域弹幕（pet.js）')
{
  is(/let danmakuForm = 'mix'/.test(pet), '局域页有 danmakuForm 状态')
  is(/function setDanmakuForm\(/.test(pet), '有统一入口 setDanmakuForm()')
  is(/if \(globalForm !== 'mix'\)/.test(pet), '非混合时按主人选择强制形态')
  is(/dmFixedFlip = !dmFixedFlip/.test(pet), '「停一下」在顶部/底部之间交替')
  is(/localChangedAt\.danmakuForm/.test(pet), '刚点完有静默期（不被 2 秒回灌顶掉）')
  is(/danmaku-form-/.test(pet), 'doAction 认得 danmaku-form-* 动作')
  is(/cmdWrite\(\{ danmakuForm: m \}\)/.test(pet), '点了会写回配置')
}

/* 5. 全屏页 danmaku.html */
console.log('\n5. 全屏弹幕（danmaku.html）')
{
  is(/let danmakuForm = 'mix'/.test(dm), '全屏页有 danmakuForm 状态')
  is(/function resolveDanmakuForm\(/.test(dm), '有 resolveDanmakuForm()')
  is(/j\.danmakuForm/.test(dm), '全屏页从 /state 同步出现方式')
  is(/resolveDanmakuForm\(opt\)/.test(dm), 'spawn 真的用了它（不是摆设）')
}

/* 6. 立即生效 + 重载不被按回（2026-11-07 主人报「点了都是混合」） */
console.log('\n6. 立即生效 / 重载不被按回')
{
  is(/DISK_WINS = \[[^\]]*'petDanmakuForm'/.test(idx),
    'petDanmakuForm 在 DISK_WINS（插件重载时以磁盘为准，不会被表单旧值按回 mix）')
  is(/window\.__dmSetForm/.test(dm), '全屏页有 __dmSetForm 入口（宿主能直接推）')
  is(/window\.__dmSetForm = \(v\) => \{[\s\S]{0,400}if \(mode === 'full'\) start\((?:true)?\)/.test(dm),
    '推来后立刻重铺（不是只改个变量）')
  is(/window\.__dmSetForm && window\.__dmSetForm/.test(host), '宿主推模式时一起推出现方式')
  is(/PushDanmakuFormIfChanged\(\)/.test(host), 'PollOnce 里每拍检查出现方式（2 秒内生效）')
  is(/nextForm !== danmakuForm/.test(dm), '5 秒轮询只在真变了才重铺（不会把正在飘的字清掉）')
  is(/try \{ writeWinState\(\) \} catch \{[\s\S]{0,120}keeperTick\(\)/m.test(idx)
    || /writeWinState\(\)[\s\S]{0,200}keeperTick\(\)/.test(idx),
    '/config POST 立刻重写状态文件（不等 keeper 那 10 秒）')
}

/* 7. 页面缓存版本 */
console.log('\n7. 缓存版本')
{
  const page = read('tools/pet-page/index.html')
  is(/pet\.js\?v=(\d+)/.test(page) && Number(RegExp.$1) >= 120, 'index.html 的 pet.js 版本号 ≥120（不跑旧脚本）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 弹幕出现方式没接好。')
  process.exit(1)
}
console.log('弹幕出现方式全过 ✅')
