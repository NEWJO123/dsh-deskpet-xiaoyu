/**
 * tools/pet-companion-pools-test.mjs —— 主动弹幕池的人话检查 + 深夜档（离线）
 * ============================================================================
 * 守（2026-11-12 陪伴感 P1-5 / P1-4）：
 *   ① 红线绝对禁令：所有人格 × 所有池的**每一句**都必须是「在乎你的人」会说的话
 *      —— 「已就位/检测到/运行正常/陪伴协议」这类系统播报腔一律不许再出现
 *      （之前 istj 整个池子是机器人话术，entp 也有两句服务腔）；
 *   ② 深夜档：23:00–05:00 把夜话混进袋子（每个人格都有），白天一混不掺；
 *   ③ 深夜话本身也得是人话（istj 的死板 ≠ 机器腔）；
 *   ④ 池子没有因为重写而变空/变少（每个人格每个池都还有话可说）。
 *
 * 用法：node tools/pet-companion-pools-test.mjs
 */
import { POOLS, poolWithNight } from '../lib/pet-companion.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('主动弹幕池（人话 + 深夜档，离线）\n')

/* 系统播报腔黑名单：红线 contract.checks[0] —— 「在乎你的人」不会这样说 */
const MACHINE_RE = /(已就位|检测到|检测并|运行正常|待命中|陪伴协议|系统运行|系统检测|已加载|加载完成|校验|错误码|服务已|已上线|模块|恢复陪伴|监控中|监视中|辅助模式|已记录|已提高|关注等级|建议功能|模式就位|保持静默陪伴|异常)/

const PERSONAS = ['infp', 'entp', 'esfp', 'istj']
const POOL_NAMES = Object.keys(POOLS)

/* ① 每一句都是人话 */
{
  let machineLines = []
  let emptySlots = []
  for (const pool of POOL_NAMES) {
    for (const p of PERSONAS) {
      const lines = (POOLS[pool] && (POOLS[pool][p] || POOLS[pool].infp)) || []
      if (lines.length < 2) emptySlots.push(`${pool}/${p}`)
      for (const t of lines) {
        if (MACHINE_RE.test(t)) machineLines.push(`${pool}/${p}：${t}`)
      }
    }
  }
  check(machineLines.length === 0, `全部 ${POOL_NAMES.length * PERSONAS.length} 个池没有系统播报腔${machineLines.length ? ' —— 违规：' + machineLines.join(' | ') : ''}`)
  check(emptySlots.length === 0, `没有空池（重写后每格仍有话）${emptySlots.length ? ' —— 空：' + emptySlots.join(',') : ''}`)
  check(!/弹幕护体服务已上线/.test(JSON.stringify(POOLS)), 'entp「弹幕护体服务已上线」已改成人话')
  check(!/桌面陪伴服务运行中/.test(JSON.stringify(POOLS)), 'entp「桌面陪伴服务运行中」已改成人话')
  check(!/陪伴协议已就位/.test(JSON.stringify(POOLS)), 'istj「陪伴协议已就位」已改成人话')
}

/* ②③ 深夜档 */
{
  const noon = new Date('2026-11-12T14:00:00').getTime()
  const midnight = new Date('2026-11-12T02:00:00').getTime()
  const justBefore = new Date('2026-11-12T22:59:00').getTime()
  const justAfter = new Date('2026-11-12T23:01:00').getTime()

  const dayVideo = poolWithNight('companionVideo', 'infp', noon)
  const nightVideo = poolWithNight('companionVideo', 'infp', midnight)
  check(dayVideo.length === POOLS.companionVideo.infp.length, '白天：袋子原样（不掺夜话）')
  check(nightVideo.length > POOLS.companionVideo.infp.length, '深夜：夜话混进袋子')
  check(nightVideo.some((t) => /这么晚|夜/.test(t)), '深夜袋里真的有夜话')

  check(poolWithNight('companionVideo', 'infp', justBefore).length === POOLS.companionVideo.infp.length, '22:59 还不算深夜')
  check(poolWithNight('companionVideo', 'infp', justAfter).length > POOLS.companionVideo.infp.length, '23:01 起算深夜')

  /* 每个人格 × 每个夜池都有夜话，且夜话本身是人话 */
  const NIGHT_POOLS_CHECK = ['companionVideo', 'companionOther', 'horrorScare']
  let missing = []
  let machineNight = []
  for (const pool of NIGHT_POOLS_CHECK) {
    for (const p of PERSONAS) {
      const night = poolWithNight(pool, p, midnight)
      const base = POOLS[pool][p] || POOLS[pool].infp
      const extra = night.filter((t) => !base.includes(t))
      if (extra.length < 1) missing.push(`${pool}/${p}`)
      for (const t of extra) if (MACHINE_RE.test(t)) machineNight.push(`${pool}/${p}：${t}`)
    }
  }
  check(missing.length === 0, `4 人格 × 3 夜池都有夜话${missing.length ? ' —— 缺：' + missing.join(',') : ''}`)
  check(machineNight.length === 0, `夜话也全是人话（istj 的死板 ≠ 机器腔）${machineNight.length ? ' —— 违规：' + machineNight.join(' | ') : ''}`)

  /* 没有 NIGHT 池的名字（如 boardHint）白天黑夜都原样 */
  check(poolWithNight('boardHint', 'infp', midnight).length === POOLS.boardHint.infp.length, '没有夜档的池（boardHint）深夜也原样')
  /* 未知人格回退 infp */
  check(poolWithNight('companionVideo', 'xxxx', midnight).some((t) => /这么晚|夜/.test(t)), '未知人格回退 infp 夜话')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
