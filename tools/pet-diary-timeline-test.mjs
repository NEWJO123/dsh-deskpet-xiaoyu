/**
 * tools/pet-diary-timeline-test.mjs —— 日记时间线 / 选瞬间 / 时间与天气校验（纯函数）
 */
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const T = await import(pathToFileURL(join(root, 'lib', 'pet-diary-timeline.mjs')).href)
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))
const eq = (a, b, m) => (JSON.stringify(a) === JSON.stringify(b) ? ok(m) : bad(m + '：' + JSON.stringify(a) + ' != ' + JSON.stringify(b)))

const at = (h, m = 0) => new Date(2026, 10, 25, h, m, 0).getTime()

console.log('日记时间线\n')
{
  const m = {
    events: [{ text: '主人今天还在熬夜：都这个点了还在忙', atMs: at(0, 4), at: '00:04' }],
    manual: [{ text: '今天想给他煮一杯热牛奶', atMs: at(10, 0), at: '10:00' }],
    thoughts: [{ text: '我把想说的话排好队', atMs: at(0, 16), at: '00:16' }],
    chat: [{ role: 'user', text: '我咋输了', at: at(0, 35) }, { role: 'assistant', text: '哎…这局有点悬', at: at(0, 36) }],
    calls: [{ role: 'doubao', text: '今天天气怎么样', at: at(9, 0) }],
    tasks: ['完成 3 步 → 查好啦'],
  }
  const tl = T.buildTimeline(m)
  check(tl.length === 7, `时间线合并 ${tl.length} 条`)
  check(tl[0].kind === 'event' && tl[0].atText === '00:04', '事件排在最前')
  check(tl.some((x) => x.kind === 'chat' && x.role === 'user'), '主人聊天进时间线')
  check(tl.some((x) => x.kind === 'chat' && x.role === 'assistant'), '她的回话也保留（可标注非事实）')
  check(tl[tl.length - 1].kind === 'task', '没时刻的任务排最后')
  const moments = T.pickMoments(tl, 3)
  check(moments.length >= 1 && moments[0].kind === 'event', '优先选到真实事件')
  check(!moments.some((x) => x.kind === 'thought'), '心事不单独当瞬间（它是感受层）')
}

console.log('\n时间一致性')
{
  eq(T.timeWordConflicts('午后的光斜斜地照在键盘上，像一小块糖', at(0, 16)), ['午后'], '00:16 写「午后」→ 冲突')
  eq(T.timeWordConflicts('午后的光斜斜地照在键盘上，像一小块糖', at(14, 16)), [], '14:16 写「午后」→ 通过')
  eq(T.timeWordConflicts('昨天午后的光还留在心里', at(0, 16)), [], '明确「昨天」的回忆 → 放行')
  eq(T.timeWordConflicts('凌晨了，主人还在忙', at(0, 16)), [], '00:16 写「凌晨」→ 通过')
  eq(T.timeWordConflicts('早上好呀', at(0, 16)), ['早上'], '00:16 写「早上」→ 冲突')
}

console.log('\n天气校验')
{
  eq(T.weatherWordConflicts('现在窗外下雨了', null), ['雨'], '没有天气数据 ⇒ 不许写雨')
  eq(T.weatherWordConflicts('现在窗外下雨了', { ok: true, current: { text: '晴', code: 0 }, hourly: [] }, at(11, 37)), ['雨'], '实况晴 ⇒ 不许写雨')
  eq(T.weatherWordConflicts('现在窗外下雨了', { ok: true, current: { text: '小雨', code: 61 }, hourly: [{ hour: 11, text: '小雨', code: 61 }] }, at(11, 37)), [], '实况小雨 ⇒ 允许写雨')
  eq(T.weatherWordConflicts('阳光照进来', { ok: true, hourly: [{ hour: 0, text: '晴', code: 0 }] }, at(0, 30)), ['晴'], '凌晨的晴也不许写阳光')
  eq(T.weatherWordConflicts('阳光照进来', { ok: true, hourly: [{ hour: 12, text: '晴', code: 0 }] }, at(12, 30)), [], '中午的晴允许写阳光')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
