/**
 * tools/pet-tune-converge-test.mjs —— 「语速调节要克制」回归
 * ============================================================================
 * 主人 2026-11-10：「语音的语速的**调节**要克制，我现在听着很怪」
 *
 * ## 这条测试守的是什么
 *   旧实现里情绪是**替换**主人的语音设定（voiceOptOf 里 `o.rate = tune.rate`）。
 *   真机实测同一句话：
 *     主人的设定 +100%/+50Hz → 2.83s / 406.8Hz
 *     心情平静   -10%/+0Hz   → 6.19s / 303.8Hz     ← 慢 2.2 倍、低 4.8 个半音
 *   ⇒ 两个不同的人在交替说话，当然"很怪"。
 *
 *   现在断言：
 *     ① 基准（主人的设定）**永远不被覆盖**
 *     ② 情绪偏移**双向**，幅度 ≤6% / ≤3Hz（2026-11-10 第二轮：基准是 0，
 *        只许往慢等于永远表达不了兴奋；正向顶格时服务端截断，不失真）
 *     ③ 平静 / 中性 = 0（完全不动）
 *     ④ 相邻两句偏移差过大时平滑（不跳变）
 *     ⑤ 后端不再自己算 TTS rate（否则和页面叠加会重复）
 *
 * ⚠️ 这是**纯逻辑测试**：把 pet.js 里的 voiceOptOf 逻辑等价复制过来跑，
 *    并断言源码形状一致（防止逻辑漂移）。不启动浏览器。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-mood.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('语速调节收敛\n')

const pet = read('tools/pet-page/pet.js')
const idx = read('index.js')

/* ── ① 源码形状：基准 + 偏移，不是替换 ── */
check(/baseRate \+ dRate/.test(pet), 'voiceOptOf 是「基准 + 偏移」（不是替换）')
check(/basePitch \+ dPitch/.test(pet), 'pitch 也是「基准 + 偏移」')
/* ⚠️ 只看**真代码行**，不看注释 —— pet.js 里保留了一行旧实现的注释做历史说明
   （"旧实现 voiceOptOf() 里是替换：if (tune && tune.rate) o.rate = tune.rate"），
   用纯字符串匹配会误判成"没删掉"。所以这里剥掉注释再查。 */
const petCode = pet
  .replace(/\/\*[\s\S]*?\*\//g, '')   // 块注释
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1') // 行注释（避开 http:// 那种）
check(!/if \(tune && tune\.rate\) o\.rate = tune\.rate/.test(petCode),
  '旧的"情绪直接覆盖 rate"已经删掉（真代码里没有）')
check(/MOOD_TUNE_MAX_RATE = 6/.test(pet), '语速偏移上限 ±6%')
check(/MOOD_TUNE_MAX_PITCH = 3/.test(pet), '音调偏移上限 ±3Hz')
/* ⚠️ 阈值是**内联在 voiceOptOf 里**的（自检会把该函数单独抠出来 eval，
   外部符号会 ReferenceError）⇒ 匹配内联后的写法。 */
check(/const JUMP_MAX = 2/.test(pet), '相邻跳变阈值 2（超过就平滑）')
check(/function moodTuneOffset\(\)/.test(pet), '情绪给的是偏移量（moodTuneOffset）')

/* ── ② 后端不再自己算 TTS rate ── */
check(!/PERSONA_VOICE_BASE/.test(idx), '后端不再有 PERSONA_VOICE_BASE（那组数是编的）')
check(!/m\.style\.voiceRate =/.test(idx), '后端不再改写 style.voiceRate（那是主人的设定）')
check(/PERSONA_SPEED_BASE/.test(idx), '后端只缩放气泡逐字速度（PERSONA_SPEED_BASE）')

/* ── ③ MOOD_STYLE 只给偏移，且都在上限内（双向） ── */
const LIMIT_R = 6
const LIMIT_P = 3
let over = []
for (const [k, v] of Object.entries(M.MOOD_STYLE)) {
  const r = Number(v.rateOffset)
  const p = Number(v.pitchOffset)
  if (!Number.isFinite(r) || !Number.isFinite(p)) { over.push(k + '(缺字段)'); continue }
  if (Math.abs(r) > LIMIT_R) over.push(k + '(语速超幅)')
  if (Math.abs(p) > LIMIT_P) over.push(k + '(音调超幅)')
}
check(over.length === 0, '所有情绪偏移都在 ±6%/±3Hz 内' + (over.length ? '：' + over.join(',') : ''))

check(M.MOOD_STYLE.calm.rateOffset === 0 && M.MOOD_STYLE.calm.pitchOffset === 0, '平静 = 0（完全不动主人的设定）')
check(M.MOOD_STYLE.neutral.rateOffset === 0 && M.MOOD_STYLE.neutral.pitchOffset === 0, '中性 = 0')
/* ⭐ 2026-11-10 第二轮：主人纠正「我默认语速跟音调是0没有调整过」⇒ 基准不是顶格，
   兴奋**必须**能加快，否则"只许往慢"让她永远无法表达兴奋。 */
check(M.MOOD_STYLE.excited.rateOffset > 0, '兴奋是加快（正偏移）—— 基准是 0，不是顶格')
check(M.MOOD_STYLE.excited.pitchOffset > 0, '兴奋音调抬高（正偏移）')

/* ── ④ 等价模拟：主人的设定 + 各情绪 → 最终值 ── */
function simulate(baseRate, basePitch, label, last = { r: 0, p: 0 }) {
  const st = M.MOOD_STYLE[label] || M.MOOD_STYLE.neutral
  let dR = Math.max(-LIMIT_R, Math.min(LIMIT_R, Number(st.rateOffset) || 0))
  let dP = Math.max(-LIMIT_P, Math.min(LIMIT_P, Number(st.pitchOffset) || 0))
  if (Math.abs(dR - last.r) > 2) dR = (dR + last.r) / 2
  if (Math.abs(dP - last.p) > 2) dP = (dP + last.p) / 2
  return { rate: baseRate + dR, pitch: basePitch + dP, dR, dP }
}

/* 主人当前的**真实**设定：registry 里 voicePitch:"" / voiceRate:"" ⇒ 0 / 0 */
const BASE_RATE = 0
const BASE_PITCH = 0

const calm = simulate(BASE_RATE, BASE_PITCH, 'calm')
check(calm.rate === BASE_RATE && calm.pitch === BASE_PITCH,
  `平静时完全用主人的设定（${calm.rate}% / ${calm.pitch}Hz）`)

const scared = simulate(BASE_RATE, BASE_PITCH, 'scared', { r: 0, p: 0 })
check(scared.rate >= BASE_RATE - LIMIT_R && scared.pitch >= BASE_PITCH - LIMIT_P,
  `害怕时最多慢 6%、低 3Hz（实际 ${scared.rate}% / ${scared.pitch}Hz）`)
check(scared.rate <= BASE_RATE && scared.pitch <= BASE_PITCH,
  '害怕是往慢/低走（绷住，不是亢奋）')

const excited = simulate(BASE_RATE, BASE_PITCH, 'excited', { r: 0, p: 0 })
check(excited.rate > BASE_RATE && excited.pitch > BASE_PITCH,
  `兴奋能听出加快抬高（${excited.rate}% / ${excited.pitch}Hz，基准 0）`)
check(excited.rate <= BASE_RATE + LIMIT_R && excited.pitch <= BASE_PITCH + LIMIT_P,
  '兴奋也不超过 +6% / +3Hz')

/* 所有情绪两两之间的最大落差 */
let maxR = 0, maxP = 0
const labels = Object.keys(M.MOOD_STYLE)
for (const a of labels) {
  for (const b of labels) {
    const x = simulate(BASE_RATE, BASE_PITCH, a)
    const y = simulate(BASE_RATE, BASE_PITCH, b)
    maxR = Math.max(maxR, Math.abs(x.rate - y.rate))
    maxP = Math.max(maxP, Math.abs(x.pitch - y.pitch))
  }
}
check(maxR <= LIMIT_R * 2, `任意两种情绪之间语速差 ≤ ${LIMIT_R * 2}%（实际 ${maxR}%）`)
check(maxP <= LIMIT_P * 2, `任意两种情绪之间音调差 ≤ ${LIMIT_P * 2}Hz（实际 ${maxP}Hz）`)

/* ── ⑤ 平滑：从害怕突然切到兴奋，第一句不会直接跳满 ── */
const after = simulate(BASE_RATE, BASE_PITCH, 'excited', { r: -6, p: -3 })
check(after.dR > -6 && after.dR < 4, `害怕→兴奋 第一句只走一半（偏移 ${after.dR}%，不是直接 +4）`)

/* ── ⑥ 对比：旧实现"离主人的设定有多远" vs 新实现 ──
 *  ⚠️ 这里量的是**偏离基准的绝对值**，不是"两种情绪之间的落差"。
 *     旧实现是替换绝对值（害怕时 -12%、平静时 -10%），离基准最远 12%；
 *     新实现是基准 + 有界偏移，离基准最远 6% ⇒ 至少收紧 2 倍。
 *     （2026-11-10 第二轮：偏移改成双向后，"两种情绪之间的落差"从 6% 变成 10%，
 *       但那不是退步 —— 那是"能表达兴奋了"，而且每一句都仍在自己基准附近。） */
let maxDevR = 0, maxDevP = 0
for (const a of labels) {
  const x = simulate(BASE_RATE, BASE_PITCH, a, { r: 0, p: 0 })
  maxDevR = Math.max(maxDevR, Math.abs(x.rate - BASE_RATE))
  maxDevP = Math.max(maxDevP, Math.abs(x.pitch - BASE_PITCH))
}
const OLD_DEV_R = 12   // 旧实现：害怕 -12% 直接替换基准
console.log(`\n  📊 旧实现：离主人的设定最远 ${OLD_DEV_R}%（绝对值替换）`)
console.log(`  📊 新实现：离主人的设定最远 ${maxDevR}%（基准 + 有界偏移）`)
console.log(`  📊 收紧：${(OLD_DEV_R / Math.max(1, maxDevR)).toFixed(1)} 倍`)
check(maxDevR <= LIMIT_R, `任何情绪离主人的设定都不超过 ${LIMIT_R}%（实际 ${maxDevR}%）`)
check(maxDevP <= LIMIT_P, `音调同理不超过 ${LIMIT_P}Hz（实际 ${maxDevP}Hz）`)
check(maxDevR <= OLD_DEV_R / 2, `比旧实现至少收紧 2 倍（${OLD_DEV_R}% → ${maxDevR}%）`)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) console.log('有失败项 —— 语速调节还是太猛，或者基准被覆盖了。')
process.exit(fail > 0 ? 1 : 0)
