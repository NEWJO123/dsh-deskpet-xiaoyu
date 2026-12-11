/**
 * tools/pet-greeting-test.mjs —— 「回来那句话」用真实素材现编（离线）
 * ============================================================================
 * 守（2026-11-12 陪伴感 P0-2）：
 *   ① 素材收集是真的：heart 的 moments/careNotes + 情节摘要 + 离开时长/时段/心情；
 *   ② 提示词里带人格说话方式 + 「不许编/不许天气/不许机器话」的约束 + 真素材；
 *   ③ 洗句子：引号剥掉、机器腔/JSON/标记/超长一律退回 ''（绝不截半句话）；
 *   ④ 现编失败/超时/空产出 ⇒ 返回 ''（调用方原样退回预写句，永远有话可说）；
 *   ⑤ index.js 真的接了：keeper 问候走现编，预写句只当兜底。
 *
 * 用法：node tools/pet-greeting-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  daypartOf, hoursAwayText, collectGreetingMaterials,
  buildGreetingPrompt, sanitizeGreetingLine, generateGreeting,
} from '../lib/pet-greeting.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('回来那句话用真实素材现编（离线）\n')

const here = dirname(fileURLToPath(import.meta.url))

/* ① 素材收集 */
{
  const hs = {
    daysKnown: 30,
    /* ⚠️ heart 的 moments 是按时间**顺序追加**的 ⇒ 最后一条是最新；「只取最近 3 条」= 丢最老的 */
    moments: [
      { text: '这条不该出现（最老的一条）', kind: 'chat', at: 0 },
      { text: '一起打了elden ring，他死了 14 次', kind: 'game', at: 1 },
      { text: '看完了阿凡达', kind: 'movie', at: 2 },
      { text: '他说今天头疼', kind: 'care', at: 3 },
    ],
    careNotes: [
      { text: '主人最近在赶一个很急的东西', kind: 'care', at: 1 },
      { text: '他喜欢吃辣', kind: 'care', at: 2 },
      { text: '多出来的一条', kind: 'care', at: 3 },
    ],
  }
  const m = collectGreetingMaterials({
    hoursAway: 7.4, heartState: hs, episode: '今天他加班到很晚，她说要陪着他',
    moodLabel: 'warm', anniversaryLine: '', now: new Date('2026-11-12T02:00:00').getTime(),
  })
  check(m.hoursAwayText === '约 7 小时', `离开时长是人话（${m.hoursAwayText}）`)
  check(m.daypart === '深夜', `凌晨 2 点是深夜（${m.daypart}）`)
  check(m.daysKnown === 30, '认识天数带上了')
  check(m.moments.length === 3 && m.moments[0].includes('elden ring'), 'moments 只取最近 3 条（丢最老）')
  check(!m.moments.join('').includes('不该出现'), '最老的一条被丢掉')
  check(m.care.length === 2, 'care 只取最近 2 条')
  check(m.episode.includes('加班'), '情节摘要带上了')
  check(m.moodLabel === 'warm', '心情带上了')
  const empty = collectGreetingMaterials({})
  check(empty.hoursAwayText === '' && empty.moments.length === 0 && empty.daypart, '全空素材不炸，时段照常')
  check(hoursAwayText(0.4) === '不到一小时' && hoursAwayText(0) === '' && hoursAwayText(-2) === '', '时长边界（<1h / 0 / 负数）')
  check(daypartOf(new Date('2026-11-12T09:30:00').getTime()) === '早上'
    && daypartOf(new Date('2026-11-12T19:30:00').getTime()) === '晚上'
    && daypartOf(new Date('2026-11-12T12:30:00').getTime()) === '中午', '时段分桶（早上/晚上/中午）')
}

/* ② 提示词 */
{
  const m = collectGreetingMaterials({
    hoursAway: 9, heartState: { daysKnown: 7, moments: [{ text: '一起看了电影' }], careNotes: [] },
    episode: '他今天赢了一局', moodLabel: 'excited', anniversaryLine: '今天是我们认识第 7 天呀。',
  })
  const { system, text } = buildGreetingPrompt({
    persona: { name: '小鱼', chat_style: '软软的，句尾带「呀」' },
    materials: m,
  })
  check(system.includes('小鱼'), '提示词里有她的名字')
  check(system.includes('软软的'), '人格说话方式进了提示词')
  check(/不超过 30 个字/.test(system), '限一句 30 字')
  check(/不许编没发生的事/.test(system) && /不许写天气/.test(system), '不许编 / 不许天气')
  check(/机器话/.test(system), '不许机器话')
  check(text.includes('约 9 小时') && text.includes('一起看了电影') && text.includes('赢了一局'), '真素材进了 text')
  check(text.includes('认识第 7 天') && text.includes('纪念日'), '纪念日素材标了「可以提」')
}

/* ③ 洗句子 */
{
  check(sanitizeGreetingLine('你回来啦，我刚才还在想你') === '你回来啦，我刚才还在想你', '正常句子原样')
  check(sanitizeGreetingLine('「你回来啦」') === '你回来啦', '包裹引号剥掉')
  check(sanitizeGreetingLine('你回来啦！\n（这句话是模型补的解释）') === '你回来啦！', '只取第一行')
  check(sanitizeGreetingLine('{"line":"你回来啦"}') === '', 'JSON 拒收')
  check(sanitizeGreetingLine('陪伴协议已就位，主人') === '', '机器腔拒收')
  check(sanitizeGreetingLine('[[act:happy]]你回来啦') === '', '动作标记漏出来拒收')
  check(sanitizeGreetingLine('字'.repeat(50)) === '', '超过 44 字拒收（不截半句）')
  check(sanitizeGreetingLine('字'.repeat(40)) !== '', '40 字以内放行')
  check(sanitizeGreetingLine('   ') === '' && sanitizeGreetingLine('') === '', '空串拒收')
  check(sanitizeGreetingLine(null) === '' && sanitizeGreetingLine(undefined) === '', '空值不炸')
}

/* ④ 现编：成功 / 失败 / 超时 */
{
  const materials = collectGreetingMaterials({ hoursAway: 8, heartState: { daysKnown: 3, moments: [{ text: '一起下棋' }] } })
  const chat = { llm: { stream() { } }, route: { provider: 'p', model: 'm' } }
  const good = await generateGreeting({
    chat, persona: { name: '小鱼' }, materials,
    askModelImpl: async () => ({ say: '「你回来啦——今天棋还没下完呢」' }),
  })
  check(good === '你回来啦——今天棋还没下完呢', `成功路径洗出人话（${good}）`)

  const machine = await generateGreeting({
    chat, persona: {}, materials,
    askModelImpl: async () => ({ say: '检测到主人返回。陪伴模块已上线。' }),
  })
  check(machine === '', '机器腔产出 ⇒ 退回 \'\'（调用方用预写句）')

  const boom = await generateGreeting({
    chat, persona: {}, materials,
    askModelImpl: async () => { throw new Error('模型炸了') },
  })
  check(boom === '', '模型抛错 ⇒ \'\'，永不向上抛')

  const noRoute = await generateGreeting({
    chat: null, persona: {}, materials,
    askModelImpl: async () => ({ say: '你回来啦' }),
  })
  check(noRoute === '', '没有可用模型 ⇒ \'\'（离线走预写句）')

  const slow = await generateGreeting({
    chat, persona: {}, materials, timeoutMs: 30,
    askModelImpl: ({ signal }) => new Promise((_, rej) => {
      if (signal) signal.addEventListener('abort', () => rej(new Error('aborted')))
      else setTimeout(() => rej(new Error('aborted')), 200)
    }),
  })
  check(slow === '', '超时 ⇒ \'\'（宁可预写句，不让主人干等）')

  const empty = await generateGreeting({
    chat, persona: {}, materials: { ...materials, moments: [], hoursAwayText: '', care: [] },
    askModelImpl: async () => ({ say: '' }),
  })
  check(empty === '', '空产出 ⇒ \'\'')
}

/* ⑤ index.js 接线 */
{
  const idx = readFileSync(join(here, '..', 'index.js'), 'utf8')
  check(/import \{ collectGreetingMaterials, generateGreeting \} from '\.\/lib\/pet-greeting\.mjs\?v=1'/.test(idx), 'index.js 引入了现编模块')
  check(/回来那句话用真实素材现编/.test(idx) && /generateGreeting\(\{ chat, persona: P, materials, log \}\)/.test(idx), 'keeper 问候走了现编')
  check(/say\(line \|\| presetHello\)/.test(idx) && /say\(presetHello\)/.test(idx), '失败退回预写句（两条退路都在）')
  check(/if \(onboarding\) \{[\s\S]{0,120}第一次见面必须原话[\s\S]{0,60}不现编/.test(idx), '第一次见面仍走原话，不现编')
  check(/catch\(\(\) => \{ try \{ say\(presetHello\)/.test(idx.replace(/\n/g, ' ')) || /catch\(\(\) => \{ try \{ say\(presetHello\) \} catch \{ \} \}\)/.test(idx), '现编的 rejection 自己兜住（keeper 不是 async）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
