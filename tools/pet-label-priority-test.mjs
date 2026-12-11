/**
 * tools/pet-label-priority-test.mjs —— 预标注优先标「主人正在看的那段」
 * ============================================================================
 * 主人的核心不满：「弹幕是几秒之前的内容」。
 *
 * ## 根因
 *   预标注要跑几十张拼图（腾讯 8 张 / B站 48 张），每张问一次模型（十几秒）
 *   ⇒ 全部标完要几分钟。
 *   如果按 0→N 的顺序标，主人此刻在看的**中间某一段**要等好久才有画面事实
 *   ⇒ 只能靠「现场 T2」⇒ 而现场 T2 实测要 15 秒 ⇒ 画面差 15 秒。
 *
 * ## 守什么
 *   ① 排序函数：主人正在看的那张**排第一**
 *   ② 前后交替覆盖（不能只标前面）
 *   ③ 不知道当前位置时保持原顺序（别乱动）
 *   ④ 插件真的用了这个顺序，且**保留原拼图下标**（时间码不能因此错位）
 */
import { readFileSync } from 'node:fs'
import { pickSheetOrder } from '../lib/pet-movie-media.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const check = (cond, m) => (cond ? ok(m) : bad(m))

console.log('预标注优先标主人正在看的那段\n')

/* ① 主人正在看的那张排第一 */
{
  /* 8 张拼图，每张 25 格、每格 2 秒 ⇒ 每张覆盖 50 秒 */
  const order = pickSheetOrder({ count: 8, curSec: 260, perSheet: 25, everySec: 2 })
  check(order[0] === 5, `主人看的第 260 秒落在第 5 张 ⇒ 排第一（拿到 ${order[0]}）`)
  check(order.length === 8, '所有拼图都还在（一张都不丢）')
  check(new Set(order).size === 8, '没有重复')
}

/* ② 前后交替 */
{
  const order = pickSheetOrder({ count: 8, curSec: 260, perSheet: 25, everySec: 2 })
  check(order[1] === 4 && order[2] === 6, '往前一张、往后一张交替（两边都要覆盖）')
}

/* ③ 开头/结尾也不越界 */
{
  const a = pickSheetOrder({ count: 8, curSec: 0, perSheet: 25, everySec: 2 })
  check(a[0] === 0, '在片头 ⇒ 第一张排第一')
  check(a.every((v) => v >= 0 && v < 8), '不出界')
  const b = pickSheetOrder({ count: 8, curSec: 100000, perSheet: 25, everySec: 2 })
  check(b.every((v) => v >= 0 && v < 8), '超出片长也不越界')
}

/* ④ 不知道位置时保持原顺序 */
{
  const o = pickSheetOrder({ count: 5, curSec: -1, perSheet: 25, everySec: 2 })
  check(JSON.stringify(o) === JSON.stringify([0, 1, 2, 3, 4]), '不知道当前位置 ⇒ 原顺序（不乱动）')
  const o2 = pickSheetOrder({ count: 5, curSec: Number.NaN, perSheet: 25, everySec: 2 })
  check(JSON.stringify(o2) === JSON.stringify([0, 1, 2, 3, 4]), '位置是 NaN ⇒ 原顺序')
  const o3 = pickSheetOrder({ count: 0 })
  check(Array.isArray(o3) && o3.length === 0, '没有拼图也不炸')
}

/* ⑤ 插件接线：用了这个排序，而且保住了原下标 */
{
  const src = readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(/pickSheetOrder\(/.test(src), '插件用了「按当前位置排序」')
  check(/sheetIndex/.test(src), '取回时记住**原拼图下标**（时间码不能错位）')
  check(/Number\.isFinite\(Number\(f\.sheetIndex\)\)/.test(src), '全局格号按原下标算')
  /* ⚠️ 反向断言：不能把 sheetIndex 写成 si */
  const bad = /const globalBase = si \* perImage/.test(src)
  check(!bad, '没有退回用「取回顺序」当全局下标（那会让时间码整体错位）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 主人正在看的那段还是最后才被标。'); process.exit(1) }
console.log('✓ 主人正在看的那段会被第一个标出来（弹幕不再慢半拍）')
