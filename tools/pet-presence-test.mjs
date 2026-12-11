/**
 * tools/pet-presence-test.mjs —— 亮相 + 摸鱼时间（离线）
 * ============================================================================
 * 守（2026-11-12 陪伴感 P2，研究依据 Comi「开场亮相 / 摸鱼时间 / 自动表演」）：
 *  ① 亮相只在「见面有问候」那一场（宿主 gate：onboarding || presetHello），
 *     平时重启她只是安静回来 —— 不打扰；8 秒窗口（页面起来慢也不错过）；
 *  ② 页面每个窗口会话只演一次（sessionStorage 记着），有动作在演时让位；
 *  ③ 摸鱼小动作：自己伸懒腰/看四周，铁律是「真的闲才演」——
 *     睡着 / 说话 / 有气泡 / 在演别的 / 拖动 / 刚被碰过(45s) / 在放媒体 / 输入框焦点 ⇒ 全让位；
 *  ④ 3~7 分钟最多一次，首次至少 2.5 分钟（别一开机就演）；
 *  ⑤ 全部纯参数时间线（不加素材不加配置）；渲染主循环兜错。
 *
 * 用法：node tools/pet-presence-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('亮相 + 摸鱼时间（离线）\n')

const here = dirname(fileURLToPath(import.meta.url))
const idx = readFileSync(join(here, '..', 'index.js'), 'utf8')
const pet = readFileSync(join(here, 'pet-page', 'pet.js'), 'utf8')
const html = readFileSync(join(here, 'pet-page', 'index.html'), 'utf8')

/* ① 宿主：亮相的 gate */
{
  check(/entranceUntil = \(onboarding \|\| presetHello\) \? Date\.now\(\) \+ 8000 : 0/.test(idx), '只有见面（有问候）那场亮相，平时重启不演')
  check(/entrance: inst === 'main' && Date\.now\(\) < entranceUntil/.test(idx), 'entrance 只写主宠、8 秒窗口内为真')
  check(/let onboarding = false, presetHello = ''/.test(idx), 'onboarding/presetHello 提到 try 外（作用域 bug 防线）')
}

/* ② 页面：亮相只演一次 + 让位 */
{
  check(/sessionStorage\.getItem\('pet-entrance-done'\)/.test(pet) && /setItem\('pet-entrance-done'/.test(pet), '每个窗口会话只演一次')
  check(/if \(state\.actionUntil > Date\.now\(\)\) return/.test(pet.split("name: 'entrance'")[0].slice(-600)), '有动作在演时不抢')
}

/* ③ 摸鱼小动作 */
{
  const block = pet.slice(pet.indexOf('const IDLE_ACTIVITIES'), pet.indexOf('window.__petIdleAct'))
  check((block.match(/name: '(stretch|look)'/g) || []).length >= 2, '至少两组小动作（伸懒腰/看四周）')
  check(/if \(dozeOn \|\| dozeForce === true\) return/.test(block), '睡着不演')
  check(/state\.actionUntil > nowMs\) return/.test(block), '在演别的动作不演')
  check(/bubbleEl\.style\.display !== 'none'\) return/.test(block), '有气泡不演')
  check(/typeof talkUntil === 'number' && talkUntil > nowMs\) return/.test(block), '她正在说话不演')
  check(/nowMs - lastLocalInputAt < 45_000\) return/.test(block), '刚被摸/点过（45s 内）不演 —— 她在陪你，不自己玩')
  check(/z && z\.playing === true\) return/.test(block), '在放视频/音乐不抢戏')
  check(/document\.activeElement === chatInput\) return/.test(block), '输入框焦点在时不演')
  check(/idleActNextAt = nowMs \+ \(180 \+ Math\.random\(\) \* 240\) \* 1000/.test(block), '3~7 分钟最多一次')
  check(/idleActNextAt = Date\.now\(\) \+ 150_000/.test(pet), '首次至少等 2.5 分钟（别一开机就演）')
  check(!/bubble\(/.test(block) && !/sayIt\(/.test(block), '摸鱼时间不说话（纯存在感，不是播报）')
}

/* ④ 接线与防坏 */
{
  check(/idleActivityTick\(\)/.test(pet.split('function frameLoop')[1] || ''), '摸鱼 tick 挂进渲染主循环')
  check(/\} catch \{ \/\* 摸鱼出错不许拖死渲染 \*\/ \}/.test(pet), '摸鱼 tick 自己兜错')
  check(/pet\.js\?v=(?!9[0-4]\b)\d+/.test(html), 'pet.js 版本号已升（页面缓存会换新）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
