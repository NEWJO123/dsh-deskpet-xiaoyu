// tools/pet-movie-visual-gate-test.mjs —— 画面指纹纯逻辑
import { comparePrint } from '../lib/pet-movie-media.mjs'

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

console.log('电影画面指纹（离线）\n')
const a = Buffer.from([10, 20, 30, 40]).toString('base64')
const b = Buffer.from([10, 20, 30, 40]).toString('base64')
const c = Buffer.from([200, 200, 200, 200]).toString('base64')
const short = Buffer.from([1, 2]).toString('base64')
check(comparePrint(a, b).score === 1, '同一张图指纹 100%')
check(comparePrint(a, c).score < 0.5, '不同图指纹明显下降')
check(comparePrint(a, short).ok === false, '长度不一致如实失败（不硬比）')
check(comparePrint('', a).ok === false, '空指纹如实失败')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
