/**
 * tools/pet-voice-variety-test.mjs —— 碎碎念不许有「固定句式」（离线）
 * ============================================================================
 * 守（2026-11-12 主人：「还有固定句式，就是主人在xxxxxx，我还记得呢（后来怎么样了），
 *     感觉不好」）：
 *   ① follow_up 每种记忆类型的模板**够多**（≥5 句）—— 两句话抽几次就腻；
 *   ② 语序必须**多样**（不能全是「{memory}，后来怎么样了？」同一个模子）；
 *   ③ 不许出现「我还记得」「我还记着」这类**汇报式**开头（活人不这么说话）；
 *   ④ 不许每句都念记忆原文（{memory} 只出现在一部分句子里）；
 *   ⑤ 引擎仍然是**同步零模型**（不因为这次改动变成每句等几秒）。
 *
 * 用法：node tools/pet-voice-variety-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('碎碎念不许固定句式（离线）\n')

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'lib', 'pet-voice-line.mjs'), 'utf8')

/* 把两个模板表抠出来做静态检查 */
const blockOf = (name) => {
  const at = src.indexOf(name)
  if (at < 0) return ''
  let i = src.indexOf('{', at)
  let depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(at, i + 1) }
  }
  return ''
}
const followBlock = blockOf('const FOLLOW_UP_BY_TYPE')
const observedBlock = blockOf('const OBSERVED_FOLLOW_UP')

/* 抠某个类型下的句子数组 */
const linesOf = (block, type) => {
  const m = new RegExp(`${type}:\\s*\\[([\\s\\S]*?)\\]`).exec(block)
  if (!m) return []
  return m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
}

/* ① 每种类型模板够多 */
{
  const types = ['preference', 'commitment', 'event', 'relationship', 'fact']
  const thin = types.filter((t) => linesOf(followBlock, t).length < 5)
  check(thin.length === 0, `每种记忆类型都有 ≥5 句模板${thin.length ? ' —— 太少：' + thin.join(',') : ''}`)
  const obsTypes = ['event', 'fact', 'relationship', 'preference']
  const obsThin = obsTypes.filter((t) => linesOf(observedBlock, t).length < 2)
  check(obsThin.length === 0, `观察类记忆也有多句${obsThin.length ? ' —— 太少：' + obsThin.join(',') : ''}`)
}

/* ② 语序多样：不能每句都以 {memory} 开头 */
{
  const all = ['preference', 'commitment', 'event', 'relationship', 'fact']
    .flatMap((t) => linesOf(followBlock, t))
  /* 🔴 2026-11-12 第二次修：记忆原文**一句都不许塞进台词**。
   *   上一版只要求"不是每句都从 {memory} 起头"，结果 event 分支还是
   *   「{memory}，后来怎么样了？」⇒ 主人听到「你在看AI修桌宠插件，后来怎么样了？」。
   *   现在直接要求 0 句含 {memory}。 */
  const withMem = all.filter((s) => s.includes('{memory}'))
  check(withMem.length === 0, `没有一句把记忆原文塞进去（${withMem.length} 句违规：${withMem.join(' | ')}）`)
  /* ③ 不许汇报式开头 */
  const report = all.filter((s) => /^(我还记|我记得|嗯，我记得)/.test(s))
  check(report.length === 0, `没有「我还记得/我还记着」这类汇报式开头${report.length ? ' —— 违规：' + report.join(' | ') : ''}`)
  /* ④ 不是每句都念记忆原文 */
  const noMem = all.filter((s) => !s.includes('{memory}'))
  check(noMem.length >= 5, `有一批句子根本不提记忆原文（${noMem.length} 句）—— 那才像随口说的`)
  /* 不许出现「后来怎么样了」 */
  const later = all.filter((s) => /后来怎么样/.test(s))
  check(later.length === 0, `「后来怎么样了」一句都不留（实际 ${later.length}）`)
}

/* ⑤ 引擎仍是同步零模型 */
{
  check(!/askModel|await /.test(src), '表达层仍是同步零模型（不因这次改动变慢）')
  check(/function poolFor/.test(src), 'poolFor 模板池还在（模板保留作兜底）')
}

/* ⑥ 钢琴：播放器快捷键不在音阶里（问题 2 的防回潮，一起守） */
{
  const piano = readFileSync(join(here, '..', 'lib', 'pet-piano.mjs'), 'utf8')
  const keysLine = /export const NOTE_KEYS = \[([^\]]+)\]/.exec(piano)
  const keys = keysLine ? keysLine[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')) : []
  check(keys.length >= 12, `钢琴音阶还有 ${keys.length} 个键`)
  check(!['j', 'k', 'l', 'u'].some((k) => keys.includes(k)), '音阶里没有播放器快捷键 j/k/l/u')
  check(/RESERVED_KEYS/.test(piano), 'RESERVED_KEYS 写出来了（后来的人知道为什么不能用）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
