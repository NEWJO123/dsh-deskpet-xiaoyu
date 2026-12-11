/**
 * tools/pet-call-auto-guard-test.mjs —— 「打豆包电话不要被小鱼自动接管」回归线
 * 只读源码，不启动宿主。用法：node tools/pet-call-auto-guard-test.mjs
 *
 * 2026-11-20 主人：「我打豆包电话，会被小鱼自动接管」。
 * 真因：插件启动时无条件 callWatchStart()，只要豆包通话窗出现，小鱼就自动听字幕、
 * 接话、甚至开场。现在监听只在「主人让小鱼去拨豆包」或显式 /pet/call/auto 时开，
 * 通话结束自动停；自己手动打豆包电话不会被她插进来。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const idx = read('index.js')
const client = read('client.js')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('豆包通话：只在明确要小鱼拨号时才接管')
check(/explicitWatch:\s*false/.test(idx), 'callAuto 有 explicitWatch 闸（默认关）')
check(/const startDialDoubao[\s\S]{0,1200}callWatchStart\(\)/.test(idx), '主人让小鱼拨号时启动监听')
check(/const callWatchStart[\s\S]{0,500}callAuto\.explicitWatch = true/.test(idx), '启动监听时记下这次是显式开的')
check(/log\('\[call\] 通话结束'\)[\s\S]{0,500}callWatchStop\(\)/.test(idx), '通话结束自动停监听')
check(!/try \{ callWatchStart\(\) \} catch \(e\)/.test(idx), '插件启动不再无条件启动监听')
check(/你自己手动打开豆包打电话，她不会插进来/.test(client), '面板说明：手动打豆包电话不会被接管')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
