/**
 * tools/pet-reaction-test.mjs —— 碎碎念反应层 v2 离线回归
 * 守：
 *   ① activity 先变“意义”，不是直接播报事实；
 *   ② 先读人（stuck/tired/sad/social），再决定说 or 沉默；
 *   ③ INFP 矩阵不出现 activity.detail 复读；
 *   ④ 记忆 follow_up 只在对的场景、30 分钟一次；
 *   ⑤ 五种人格仍然各自有腔调。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}（${JSON.stringify(a)}）`)

const V = await import(pathToFileURL(join(root, 'lib', 'pet-voice-line.mjs')).href)
const personas = Object.fromEntries(['infp', 'entp', 'esfp', 'istj', 'estj'].map((id) => [
  id, JSON.parse(readFileSync(join(root, 'personas', id + '.json'), 'utf8')),
]))
const T = new Date('2026-11-08T10:00:00+08:00').getTime()

console.log('碎碎念反应层 v2\n')

console.log('1. 意义判断')
{
  const stuck = V.appraiseActivity({
    activity: { kind: 'coding', detail: 'index.js', since: 120_000, idleMs: 50_000 },
    now: T,
  })
  eq(stuck.meaning, 'stuck', '写代码 50 秒没输入 ⇒ stuck')
  check(stuck.signals.some((x) => x.startsWith('no_input')), '带 no_input 证据')

  const focused = V.appraiseActivity({
    activity: { kind: 'coding', detail: 'index.js', since: 120_000, idleMs: 1000 },
    now: T,
  })
  eq(focused.meaning, 'focused', '连续敲键盘 ⇒ focused')

  const social = V.appraiseActivity({ activity: { kind: 'chatting', detail: '' }, now: T })
  eq(social.meaning, 'social', '聊天 ⇒ social')

  const sad = V.appraiseActivity({ activity: { kind: 'coding', detail: '' }, mood: { label: 'sad' }, now: T })
  eq(sad.meaning, 'sad', '情绪 sad 优先于场景')

  /* ⭐ 2026-11-11 真机 bug：活动状态机给的是**绝对时刻**，以前被当成"坐了多久"，
   *   于是 `long_sit:29906100min`（49 年）恒成立 ⇒ 意义永远是 tired。
   *   下面两条就是把它钉住：刚坐下 13 秒不许算"久坐"。 */
  const epoch = V.appraiseActivity({
    activity: { kind: 'browsing', detail: '知乎', since: T - 13_000, idleMs: 1000 },
    now: T,
  })
  check(epoch.meaning !== 'tired', 'since 传绝对时刻时不许算成久坐（' + epoch.meaning + '）')
  check(!epoch.signals.some((x) => /^long_sit/.test(x)), '绝对时刻不许被当成时长（不再出 long_sit）')
  const epochLong = V.appraiseActivity({
    activity: { kind: 'browsing', detail: '知乎', since: T - 3 * 3600_000, idleMs: 1000 },
    now: T,
  })
  eq(epochLong.meaning, 'tired', '真的坐了 3 小时 ⇒ 才判 tired')

  /* ⭐ 2026-11-11：和 AI 一起干活 ≠ 跟人聊天。
   *   停下来等它算，是最该陪一句的时刻（主人：下午看我在干嘛）。 */
  const waiting = V.appraiseActivity({
    activity: { kind: 'ai_work', detail: 'DeepSeek', since: T - 120_000, idleMs: 60_000 },
    now: T,
  })
  eq(waiting.meaning, 'waiting', 'DSH 里停下来等 AI ⇒ waiting（陪伴窗口）')
  const aiTyping = V.appraiseActivity({
    activity: { kind: 'ai_work', detail: 'DeepSeek', since: T - 180_000, idleMs: 1000 },
    now: T,
  })
  eq(aiTyping.meaning, 'focused', 'DSH 里连续打字 ⇒ focused（不打断）')
}

console.log('\n2. 意图选择')
{
  const profile = V.profileOf(personas.infp)
  eq(V.selectIntent({ activity: { kind: 'coding' }, appraisal: { meaning: 'tired' }, profile }).intent, 'care_body', 'tired ⇒ care_body')
  eq(V.selectIntent({ activity: { kind: 'chatting' }, appraisal: { meaning: 'social' }, profile }).intent, 'respect_silence', 'chatting ⇒ respect_silence')
  eq(V.selectIntent({ activity: { kind: 'coding' }, appraisal: { meaning: 'stuck' }, profile }).intent, 'attune', 'stuck ⇒ attune')
  /* ⭐ 2026-11-11：等 AI 不是"社交中"，不许静音。等的时候该照顾人（喝口水那种）。 */
  eq(V.selectIntent({ activity: { kind: 'ai_work' }, appraisal: { meaning: 'waiting' }, profile }).intent, 'care_body', '等 AI ⇒ care_body（陪着等，不是闭嘴）')
  eq(V.selectIntent({ activity: { kind: 'coding' }, appraisal: { meaning: 'neutral' }, profile, changed: true }).intent, 'witness', '场景变化 ⇒ witness')
  eq(V.selectIntent({
    activity: { kind: 'coding' }, appraisal: { meaning: 'neutral' }, profile,
    memory: [{ id: 'm1', text: '昨天那个 bug 卡了很久' }], memoryReady: true,
  }).intent, 'follow_up', '有相关记忆 ⇒ follow_up')
}

console.log('\n3. 不复读事实')
{
  const e = V.createSpeechEngine({ now: () => T, random: () => 0 })
  const detail = 'PROJECT-XYZZY-机密文件'
  const r = e.evaluate({
    activity: { kind: 'coding', detail, title: detail + ' - VS Code' },
    persona: personas.infp,
    now: T,
  })
  check(r.speak && r.intent === 'witness', '第一次进入场景 ⇒ witness 且说话')
  check(!r.line.includes(detail), '台词没有复读 activity.detail')
  check(r.line.length <= 46, '短句 ≤46 字')
  check(Boolean(r.expression), '带表情名：' + r.expression)

  const silent = e.evaluate({ activity: { kind: 'coding', detail }, persona: personas.infp, now: T + 20_000 })
  check(!silent.speak, '同一场景 20 秒内不重复')
}

console.log('\n4. 回来 / 发呆 / 沉默')
{
  let clock = T
  const e = V.createSpeechEngine({ now: () => clock, random: () => 0 })
  const act = { kind: 'coding', detail: 'index.js' }
  e.evaluate({ activity: act, persona: personas.infp, now: clock })
  clock += 10_000
  const away = e.evaluate({ activity: { kind: 'away', detail: '' }, persona: personas.infp, now: clock })
  check(!away.speak, '离开不打扰')
  clock += 50_000
  const back = e.evaluate({ activity: act, persona: personas.infp, now: clock })
  check(back.speak && back.intent === 'return', '从离开回来 ⇒ return')
  const idle = e.evaluate({ activity: { kind: 'idle', detail: '' }, persona: personas.infp, now: clock + 1 })
  check(!idle.speak, '发呆不把“发呆中…”当台词')
  const chat = e.evaluate({ activity: { kind: 'chatting', detail: '' }, persona: personas.infp, now: clock + 2 })
  check(!chat.speak && chat.intent === 'respect_silence', '聊天中默认 respect_silence')

  /* ⭐ 2026-11-11：DSH（ai_work）是**工作**，不是聊天 ⇒ 不许一进 DSH 就彻底闭嘴。
   *   16:00 那批"就等你点头呢"就是这类时刻说的。 */
  let clock2 = T
  const e2 = V.createSpeechEngine({ now: () => clock2, random: () => 0 })
  const aiWait = e2.evaluate({
    activity: { kind: 'ai_work', detail: 'DeepSeek', since: clock2 - 120_000, idleMs: 60_000 },
    persona: personas.infp, now: clock2,
  })
  check(aiWait.intent !== 'respect_silence' || aiWait.speak, 'DSH 里等 AI 不许判成 respect_silence（' + aiWait.intent + '）')
  check(aiWait.speak || aiWait.reason !== 'social', 'DSH 不许被当成"社交中"而静音（reason=' + aiWait.reason + '）')
}

console.log('\n5. 记忆 follow_up')
{
  let clock = T
  const e = V.createSpeechEngine({ now: () => clock, random: () => 0 })
  const memory = { items: [{ id: 'm1', text: '昨天那个 bug 卡了很久' }] }
  const first = e.evaluate({ activity: { kind: 'coding', detail: 'index.js' }, persona: personas.infp, now: clock })
  check(first.speak, '先正常进入场景')
  clock += 60_000
  const follow = e.evaluate({
    activity: { kind: 'coding', detail: 'index.js', since: 60_000, idleMs: 1000 },
    persona: personas.infp,
    memory,
    now: clock,
  })
  check(follow.speak && follow.intent === 'follow_up', '同场景 + 相关记忆 ⇒ follow_up')
  check(!/bug/.test(follow.line) && /还在弄|折腾|快弄完|有结果|别急|后来呢/.test(follow.line), 'follow_up 不念记忆原文，自然接话：' + follow.line)
  check(Array.isArray(follow.memoryIds) && follow.memoryIds.includes('m1'), '返回 memoryIds 供面板/排障')

  clock += 10 * 60_000
  const again = e.evaluate({
    activity: { kind: 'coding', detail: 'index.js', since: 11 * 60_000, idleMs: 1000 },
    persona: personas.infp,
    memory,
    now: clock,
  })
  check(!again.speak || again.intent !== 'follow_up', '30 分钟内不重复 follow_up')
}

console.log('\n6. follow_up 按记忆类型说话')
{
  const mk = (type, text) => {
    const e = V.createSpeechEngine({ now: () => T, random: () => 0 })
    return e.evaluate({
      activity: { kind: 'coding', detail: 'index.js', since: 90_000, idleMs: 1000 },
      persona: personas.infp,
      memory: { items: [{ id: 'm1', type, text }] },
      now: T,
    })
  }
  const pref = mk('preference', '我喜欢晚上写代码')
  check(pref.intent === 'follow_up' && /老习惯|照旧|最懂|这样|规矩|陪着/.test(pref.line), '偏好 ⇒ 自然接话、不报台账：' + pref.line)
  check(!/后来怎么样了/.test(pref.line), '偏好不许套"后来怎么样了"（那不是待办）')

  const ev = mk('event', '那个 bug 卡了很久')
  check(/还在弄|折腾|快弄完|有结果|别急|后来呢/.test(ev.line), '事件 ⇒ 自然问进展：' + ev.line)
  check(!/我还记着|后来怎么样了/.test(ev.line), '事件也不许台账句：' + ev.line)

  const cm = mk('commitment', '下次记得备份')
  check(/别忘了|说好的|别拖|提醒|弄完/.test(cm.line), '约定 ⇒ 提醒语气：' + cm.line)
}

console.log('\n7. 五种人格仍有腔调')
{
  const lines = {}
  for (const id of ['infp', 'entp', 'esfp', 'istj', 'estj']) {
    const e = V.createSpeechEngine({ now: () => T, random: () => 0 })
    const r = e.evaluate({ activity: { kind: 'watching_video', detail: '一个视频' }, persona: personas[id], now: T })
    lines[id] = r.line
    check(r.speak && r.line, id + ' 说出了短句：' + r.line)
    check(!r.line.includes('一个视频'), id + ' 没有复读视频标题')
  }
  check(new Set(Object.values(lines)).size >= 4, '五种人格没有长成同一副腔调')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
