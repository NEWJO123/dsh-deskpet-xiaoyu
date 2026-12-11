/**
 * tools/pet-diary-grounding-test.mjs —— 日记事实/时间/天气校验 + 心事准入
 */
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const S = await import(pathToFileURL(join(root, 'lib', 'pet-diary-summary.mjs')).href)
const T = await import(pathToFileURL(join(root, 'lib', 'pet-thoughts.mjs')).href)
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))
const at = (h, m = 0) => new Date(2026, 10, 25, h, m, 0).getTime()

const base = {
  events: [{ text: '主人今天说了一件难过的事：我咋输了', at: '00:35', atMs: at(0, 35) }],
  manual: [],
  thoughts: [],
  chat: [{ role: 'user', text: '我咋输了', at: at(0, 35) }, { role: 'user', text: '问你话呢', at: at(0, 34) }],
  calls: [],
  tasks: [],
  timeline: [
    { kind: 'event', text: '主人今天说了一件难过的事：我咋输了', atMs: at(0, 35), atText: '00:35' },
    { kind: 'chat', role: 'user', text: '我咋输了', atMs: at(0, 35), atText: '00:35' },
  ],
}

console.log('日记事实/时间/天气校验\n')
check(S.summaryGrounded('凌晨主人说「我咋输了」，我替主人可惜。', base).ok === true, '真实素材 + 真实时刻 → 通过')
{
  const clock = S.summaryGrounded('00:08，主人说「我咋输了」。', base)
  check(clock.ok === false && clock.reason === 'clock-time', '正文出现具体钟点 → 拒绝（由页面时间线负责）')
}
{
  const badTime = S.summaryGrounded('午后的光斜斜地照在键盘上，像一小块糖。', base)
  check(badTime.ok === false && /time-conflict/.test(badTime.reason), '00:35 写「午后」→ 拒绝（时间穿越）')
}
{
  const badFamily = S.summaryGrounded('想到了我妈，她也是这样。', base)
  check(badFamily.ok === false && /invented-family/.test(badFamily.reason), '素材没有「我妈」→ 拒绝')
}
{
  const noWeather = S.summaryGrounded('现在窗外下雨了，雨声好轻。', { ...base, weather: { ok: false } })
  check(noWeather.ok === false && /weather-without-data|invented-sense/.test(noWeather.reason), '没有天气数据 → 拒绝天气/雨声')
}
{
  const rain = { ok: true, summary: '贵阳 11-25 小雨 8~14℃', hourly: [{ hour: 11, text: '小雨', code: 61 }] }
  const wrong = S.summaryGrounded('现在窗外下雨了，雨声好轻。', { ...base, weather: rain })
  check(wrong.ok === false && /invented-sense/.test(wrong.reason), '天气是雨也不许编「雨声」')
  const right = S.summaryGrounded('现在窗外下雨了。', { ...base, weather: rain })
  check(right.ok === true, '天气是雨，写「外面下雨」→ 通过')
}

console.log('\n心事准入')
{
  check(T.thoughtAllowed('午后的光斜斜地照在键盘上', { at: at(0, 16) }) === false, '00:16 的「午后」→ 拒绝')
  check(T.thoughtAllowed('凌晨了，主人还在忙', { at: at(0, 16) }) === true, '00:16 的「凌晨」→ 通过')
  check(T.thoughtAllowed('今天下雨了', { at: at(11, 0), weather: { ok: true, hourly: [{ hour: 11, text: '晴', code: 0 }] } }) === false, '实况晴 → 拒绝「下雨」')
  check(T.thoughtAllowed('今天下雨了', { at: at(11, 0), weather: { ok: true, hourly: [{ hour: 11, text: '小雨', code: 61 }] } }) === true, '实况小雨 → 允许「下雨」')
  check(T.thoughtAllowed('妈妈今天辛苦了', { at: at(11, 0) }) === false, '没来源的家人 → 拒绝')
  check(T.thoughtAllowed('雨声好轻', { at: at(11, 0), weather: { ok: true, hourly: [{ hour: 11, text: '小雨', code: 61 }] } }) === false, '有雨也不许编「雨声」')
}

console.log('\n长度随素材')
{
  const one = {
    ...base,
    timeline: [base.timeline[0]],
    thoughts: [],
    moments: [],
    events: [base.events[0]],
    chat: [],
  }
  const p1 = S.buildSummaryPrompt({ name: '小鱼' }, one, { nowTime: '20:00', isEvening: false })
  check(/50~110/.test(p1.system), '1 个瞬间 → 50~110 字')
  const many = {
    ...base,
    timeline: [0, 1, 2, 3].map((i) => ({ kind: 'event', text: '事件' + i, atMs: at(10 + i), atText: '10:00' })),
    events: [0, 1, 2, 3].map((i) => ({ text: '事件' + i, at: '10:00', atMs: at(10 + i) })),
    chat: [],
    thoughts: [],
  }
  const p3 = S.buildSummaryPrompt({ name: '小鱼' }, many, { nowTime: '20:00', isEvening: false })
  check(/150~250/.test(p3.system), '3 个以上瞬间 → 150~250 字')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
