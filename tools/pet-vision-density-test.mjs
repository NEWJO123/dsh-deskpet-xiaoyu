// tools/pet-vision-density-test.mjs
// ⭐ 2026-11-16 实机「你弹幕帧数好低」的**真正根因回归闸**。
//
// 症状：原生弹幕层渲染实测 59fps 满帧，但屏幕上就是稀稀拉拉 ——
//       因为面板「弹幕数量」四档**从来没生效过**。
//
// 链条（三个环节同时错，任何一个回来都会重新变稀）：
//   ① pet-game 预抓帧成功 ⇒ lookOpts.mode = 'fast'
//   ② pet-vision 的 mode==='fast' ⇒ 用 GAME_FAST_SYSTEM（写死 1~3 句、最多 5 句）
//   ③ 密度指令被 `opts.mode !== 'fast'` 整段跳过
//   ⇒ normal 档永远只拿到 3 句（实测 outputTokens=151~192、say_lines 恒为 3）
//
// 这个测试不联网、不截图、不调模型：只读 prompt 常量 + 直接调 buildVisionSystem，
// 断言"密度要求真的进了 system prompt、且字段名是模型真会填的那个"。
import {
  GAME_FAST_SYSTEM, GAME_VISION_SYSTEM, buildVisionSystem,
} from '../lib/pet-vision.mjs'

let pass = 0, fail = 0
const check = (v, m) => { v ? (pass++, console.log('  ✅ ' + m)) : (fail++, console.log('  ❌ ' + m)) }
console.log('游戏视觉密度（离线）\n')

/* ── 1. 快层 system 不许再写死句数 ── */
console.log('1. 快层 prompt 不许写死 1~3 句')
check(!/1~3 句短反应/.test(GAME_FAST_SYSTEM), '快层开头不再写死「1~3 句」')
check(!/最多 5 句/.test(GAME_FAST_SYSTEM), '快层不再写死「最多 5 句」')
check(!/lines 也要给 1~2 句/.test(GAME_FAST_SYSTEM), '平静场景不再写死「1~2 句」')
check(/【弹幕密度】/.test(GAME_FAST_SYSTEM), '快层改成引用【弹幕密度】')
check(/"lines"/.test(GAME_FAST_SYSTEM), '快层输出字段仍然是 lines（解析层认这个）')

/* ── 2. 慢层 prompt 保持原样（别为了修快层改坏慢层） ── */
console.log('\n2. 慢层 prompt 没被改坏')
check(/"say_lines"/.test(GAME_VISION_SYSTEM), '慢层输出字段仍是 say_lines')
check(/【弹幕密度】/.test(GAME_VISION_SYSTEM), '慢层仍然引用【弹幕密度】')

/* ── 3. 真跑 buildVisionSystem：按 mode × density 交叉验证 ── */
console.log('\n3. 密度要求真的进了 system（mode × density 交叉）')

/** 复刻 look() 里选 baseSystem / fieldName / fastWithDensity 的那几行。 */
function sysFor({ mode = '', density = '', kind = 'game', persona = '' }) {
  const baseSystem = mode === 'fast' ? GAME_FAST_SYSTEM : GAME_VISION_SYSTEM
  const fastWithDensity = mode === 'fast' && kind === 'game' && Boolean(density)
  const fieldName = mode === 'fast' ? 'lines' : 'say_lines'
  return buildVisionSystem({
    baseSystem, personaLine: persona, personaLimit: mode === 'fast' ? 160 : 300,
    mode, kind, density, fastWithDensity, fieldName,
  })
}

for (const [mode, density, must, forbid] of [
  ['fast', 'normal', '必须给 6 句以上', '1~3 句'],
  ['fast', 'high', '必须给 12 句以上', '最多 5 句'],
  ['fast', 'shield', '必须给 20 句以上', '1~2 句'],
  ['fast', 'low', '1–2 句', '必须给 20 句以上'],
  ['', 'normal', '必须给 6 句以上', '1~3 句'],
  ['', 'shield', '必须给 20 句以上', '1–2 句'],
]) {
  const sys = sysFor({ mode, density })
  const tag = `mode=${mode || 'slow'} density=${density}`
  check(sys.includes(must), `${tag}：system 里有「${must}」`)
  check(!sys.includes(forbid), `${tag}：system 里没有冲突的「${forbid}」`)
}

/* ── 4. 字段名必须对得上：快层说 lines，慢层说 say_lines ── */
console.log('\n4. 密度指令用的是模型真会填的字段名')
{
  const fastSys = sysFor({ mode: 'fast', density: 'normal' })
  const slowSys = sysFor({ mode: '', density: 'normal' })
  check(/lines \*\*必须给 6 句以上/.test(fastSys), '快层密度指令说 lines（不是 say_lines）')
  check(!/say_lines \*\*必须给/.test(fastSys), '快层密度指令没有误用 say_lines')
  check(/say_lines \*\*必须给 6 句以上/.test(slowSys), '慢层密度指令说 say_lines')
}

/* ── 5. 纯快层单飞（没有 density）保持省字模式 ── */
console.log('\n5. 没有 density 的快层仍然省字（别把快层拖慢）')
{
  const sys = sysFor({ mode: 'fast', density: '' })
  check(!/必须给 6 句以上/.test(sys), '无 density 时不强求多句（保持原快层语义）')
  check(!/【弹幕密度】/.test(sys.replace(GAME_FAST_SYSTEM, '')), '无 density 时不追加密度段')
}

/* ── 6. 非游戏场景不受影响 ── */
console.log('\n6. 非游戏场景不追加密度段（别串到看片/看文档）')
{
  const sys = buildVisionSystem({
    baseSystem: 'BASE', mode: '', kind: 'video', density: 'shield', fieldName: 'say_lines',
  })
  check(!/【弹幕密度】/.test(sys), 'video 场景不追加密度段')
}

/* ── 7. 人格段仍然接在后面（别把人格挤掉） ── */
console.log('\n7. 人格段没被密度段挤掉')
{
  const sys = sysFor({ mode: 'fast', density: 'normal', persona: '你是话很多的元气小鱼' })
  check(sys.includes('【你现在的性格】'), '有人格时仍然拼人格段')
  check(sys.includes('元气小鱼'), '人格内容在 prompt 里')
  /* ⚠️ 不能拿「【弹幕密度」的 indexOf 比 —— GAME_FAST_SYSTEM 自己的正文里
   *   就引用了【弹幕密度】（第 66 字符处），那样比出来的顺序没有意义。
   *   要拿**真正追加的那句密度要求**比。 */
  const densityRuleIdx = sys.indexOf('**必须给 6 句以上**')
  check(densityRuleIdx > sys.indexOf('【你现在的性格】'), '密度指令排在人格段之后')
  check(densityRuleIdx > 0, '密度指令确实在 prompt 里')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
console.log('通过。')
