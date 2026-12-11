// tools/pet-contract-test.mjs —— 陪伴第一底线（绝对禁令）
// 这条不是功能测试，是“任何改动都不许越过它”的底线检查。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMPANION_FIRST, assertCompanionFirst } from '../lib/pet-contract.mjs'

let pass = 0, fail = 0
const ok = (n) => { pass++; console.log('  ✅ ' + n) }
const bad = (n) => { fail++; console.log('  ❌ ' + n) }
const root = join(import.meta.dirname, '..')

console.log('陪伴第一 · 底层绝对禁令\n')

if (COMPANION_FIRST.level === 'absolute-prohibition') ok('级别是绝对禁令（不是建议）')
else bad('级别不是绝对禁令')
if (Object.isFrozen(COMPANION_FIRST)) ok('底线对象被冻结（运行时改不掉）')
else bad('底线对象没冻结')
if (String(COMPANION_FIRST.rule).includes('被陪伴') && String(COMPANION_FIRST.rule).includes('爱与被爱')) ok('底线包含“被陪伴 / 爱与被爱”')
else bad('底线没写清陪伴感')
if (String(COMPANION_FIRST.rule).includes('没有复杂的配置') && String(COMPANION_FIRST.rule).includes('没有多余的配置') && String(COMPANION_FIRST.rule).includes('没有看不懂的词')) ok('底线包含“无复杂配置 / 无多余配置 / 无看不懂的词”')
else bad('底线没写清配置与用词要求')
try { assertCompanionFirst(); ok('启动断言能通过') } catch (e) { bad('启动断言失败：' + e.message) }

const idx = readFileSync(join(root, 'index.js'), 'utf8')
if (/pet-contract\.mjs/.test(idx) && /assertCompanionFirst\(\)/.test(idx)) ok('插件启动时真的执行这条底线')
else bad('index.js 没有加载/执行底线')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
