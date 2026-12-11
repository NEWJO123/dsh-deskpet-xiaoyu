/**
 * tools/pet-doze-test.mjs —— 她的作息：深夜打盹（离线结构 + 策略检查）
 * ============================================================================
 * 守（2026-11-12 陪伴感 P0-1，研究依据 docs/companionship-research-2026-11-12.md）：
 *   ① 宿主只给**事实**：doze = { idleMs, night, playing }，来自 activityTracker，
 *      夜的定义跟 emotion.tick 同一条线（23:00–06:00）；
 *   ② 页面策略齐：深夜 + 不在放媒体 + 闲够 2 分钟才睡；本地闸一个不少
 *      （气泡/拖动/输入框/说话中/启动弹幕/本地 30 秒内有动静）；
 *   ③ 睡态 = 参数层（闭眼/头歪/身子松）+ 呼吸 0.4 倍速（相位连续的累计时钟）；
 *   ④ 打盹**不出声**：入睡/醒来都没有台词（夜里说话 = 打扰）；
 *   ⑤ 醒来只伸个懒腰，且不打断正在做的手动动作；
 *   ⑥ 任何局部失败都不拖死渲染主循环。
 *
 * 用法：node tools/pet-doze-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('她的作息：深夜打盹（离线）\n')

const here = dirname(fileURLToPath(import.meta.url))
const idx = readFileSync(join(here, '..', 'index.js'), 'utf8')
const pet = readFileSync(join(here, 'pet-page', 'pet.js'), 'utf8')
const html = readFileSync(join(here, 'pet-page', 'index.html'), 'utf8')

/* ① 宿主：只给事实 */
{
  check(/next\.doze = \(\(\) => \{/.test(idx), '宿主状态文件带 doze 字段')
  check(/night: d\.getHours\(\) >= 23 \|\| d\.getHours\(\) < 6/.test(idx), '夜的定义 = 23:00–06:00（跟 emotion 同线）')
  check(/actState\.kind === 'watching_video' && actState\.player && actState\.player\.paused === false/.test(idx), '放视频（没暂停）= 不算走开')
  check(/actState\.kind === 'listening_music'/.test(idx) || /listening_music/.test(idx), '听音乐 = 不算走开')
  check(/睡不睡由页面判/.test(idx), '注释写明分工：宿主给事实，页面判睡')
}

/* ② 页面策略 */
{
  check(/const DOZE_AFTER_MS = 120_000/.test(pet), '闲 2 分钟才睡')
  check(/if \(!z \|\| z\.night !== true \|\| z\.playing === true\) return false/.test(pet), '不深夜 / 在放媒体 ⇒ 不睡')
  check(/if \(!Number\.isFinite\(idle\) \|\| idle < DOZE_AFTER_MS\) return false/.test(pet), '没闲够 ⇒ 不睡')
  check(/nowMs - lastLocalInputAt < DOZE_LOCAL_QUIET_MS\) return false/.test(pet), '本地 30 秒内有动静 ⇒ 不睡')
  check(/bubbleEl\.style\.display !== 'none'\) return false/.test(pet), '气泡挂着 ⇒ 不睡')
  check(/if \(dragState\) return false/.test(pet), '拖着她 ⇒ 不睡')
  check(/document\.activeElement === chatInput\) return false/.test(pet), '输入框焦点在 ⇒ 不睡')
  check(/state\.actionUntil > nowMs\) return false/.test(pet), '动作/表情还没完 ⇒ 不睡')
  check(/typeof talkUntil === 'number' && talkUntil > nowMs\) return false/.test(pet), '她正在说话 ⇒ 不睡')
  check(/window\.LaunchBurst && window\.LaunchBurst\.state && window\.LaunchBurst\.state\(\)\.running\) return false/.test(pet), '启动弹幕在跑 ⇒ 不睡')
}

/* ③ 睡态：参数 + 呼吸 */
{
  check(/const DOZE_PARAMS = \{[\s\S]{0,200}eyeOpenL: 0\.06/.test(pet), '闭眼参数（留一丝缝，不跟笑眼混淆）')
  check(/tgt\.eyeOpenL = Math\.min\(tgt\.eyeOpenL, DOZE_PARAMS\.eyeOpenL\)/.test(pet), '眼皮用 min（眨眼仍能闭死）')
  check(/tgt\.angleY = clamp\(\(Number\(tgt\.angleY\) \|\| 0\) \+ DOZE_PARAMS\.angleY, -1, 1\)/.test(pet), '低头是叠加（跟 shy 表情同一个参数语言）')
  check(/tgt\.angleZ = clamp\(\(Number\(tgt\.angleZ\) \|\| 0\) \+ DOZE_PARAMS\.angleZ, -1, 1\)/.test(pet), '头歪是叠加（不抹掉 idle 呼吸动效）')
  check(/breathWarp \+= dt \* \(dozeOn \? 0\.4 : 1\)/.test(pet), '呼吸打盹时 0.4 倍速')
  check(/MC\.breath\(breathWarp\)/.test(pet), '呼吸走累计时钟（相位连续，不跳变）')
  check(/if \(dozeOn\) \{[\s\S]{0,300}情绪脸之后|放在情绪脸之后/.test(pet), '打盹层在情绪脸之后（情绪脸让位）')
}

/* ④⑤ 打盹不出声 + 醒来只伸懒腰 */
{
  const dozeBlock = pet.slice(pet.indexOf('/* ── 她的作息：打盹控制'), pet.indexOf('/* ── 主循环 ── */'))
  check(dozeBlock.includes('dozeTick') && !dozeBlock.includes('bubble('), '打盹控制器里没有任何 bubble( 调用（夜里不出声）')
  check(/name: 'doze-wake'/.test(pet), '醒来补一个伸懒腰动作')
  check(/state\.actionUntil <= nowMs/.test(pet.split('/* 醒：伸个懒腰')[1] || ''), '只在没别的动作在演时才补懒腰（不打断互动）')
  const wakePatch = pet.slice(pet.indexOf("name: 'doze-wake'") - 700, pet.indexOf("name: 'doze-wake'"))
  check(!wakePatch.includes('bubble('), '醒来那段也没有台词')
}

/* ⑥ 接线与兜底 */
{
  check(/try \{\s*dozeTick\(\)\s*\} catch \{/.test(pet), 'dozeTick 自己兜错（不许拖死渲染主循环）')
  check(/pushedDoze = \(j\.doze && typeof j\.doze === 'object'\) \? j\.doze : null/.test(pet), 'applyPushedState 收宿主的 doze 事实')
  check(/window\.__petDoze = /.test(pet) && /window\.__petDozeForce = /.test(pet), '排障/验收钩子在（__petDoze / __petDozeForce）')
  check(/lastLocalInputAt = Date\.now\(\)/.test(pet), '本地动静会刷新（鼠标/点她/打字都会唤醒）')
  const hooks = (pet.match(/lastLocalInputAt = Date\.now\(\)/g) || []).length
  check(hooks >= 3, `本地唤醒钩子至少 3 处（鼠标/pointerdown/keydown），实际 ${hooks}`)
  check(/pet\.js\?v=(?!90\b|91\b|92\b)\d+/.test(html), 'pet.js 版本号已升（页面缓存会换新）')
  /* 宿主每 10 秒 keeper 重写状态文件 ⇒ idleMs 新鲜度够打盹这种慢状态；
   * 醒的即时性靠本地钩子 —— 结构上确认两条路都在 */
  check(/if \(want\) writeWinState\(\)/.test(idx), 'keeper 每 10 秒重写状态（doze 事实跟着新鲜）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
