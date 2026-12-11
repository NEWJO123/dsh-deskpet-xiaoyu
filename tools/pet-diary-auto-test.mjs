/**
 * tools/pet-diary-auto-test.mjs —— bug 3：日记自动生成接线
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const idx = readFileSync(join(root, 'index.js'), 'utf8')
const html = readFileSync(join(root, 'tools', 'pet-page', 'diary.html'), 'utf8')
const summary = readFileSync(join(root, 'lib', 'pet-diary-summary.mjs'), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('日记自动生成接线\n')
check(/const diaryAutoTick = async \(\) =>/.test(idx), '有独立的 diaryAutoTick')
check(/setInterval\(\(\) => \{ diaryAutoTick\(\)\.catch/.test(idx), '自动 tick 已接定时器')
check(/clearInterval\(diaryAutoTimer\)/.test(idx), 'timer 有 ctx.effect 清理（热重载不泄漏）')
check(/const diarySummaryInflight = new Map\(\)/.test(idx), 'diarySummaryGenerate 有按天 single-flight')
check(/mkdirSync\(dir, \{ recursive: true \}\)/.test(idx) && /appendThoughtForDay/.test(idx), '锚定心事按天落盘')
check(/source: 'diary-auto'/.test(idx), '自动心事带来源标记')
check(/THOUGHT_MIN_GAP_MS = 10 \* 60_000/.test(idx), '心事最少间隔 10 分钟')
check(/usedRef\.has\(String\(ref\)\)/.test(idx), '同一个瞬间最多一条心事')
check(/latestMaterialAt <= latestExistingAt \+ 10 \* 60_000/.test(idx), '当天新增素材后仍会继续补心事（不是首批之后永久停）')
check(/if \(state\.summaryAuto\) requestSummary\(state\.day\)/.test(html), '日记页今天总是请求最新正文')
check(/writeFileSync\(tmp/.test(summary) && /renameSync\(tmp, target\)/.test(summary), '摘要文件原子写（临时文件 + rename）')
check(/phase: String\(payload\.phase/.test(summary), '摘要记录保留 draft/final 阶段')
check(/used:/.test(summary), '摘要记录保留 used 证据')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
