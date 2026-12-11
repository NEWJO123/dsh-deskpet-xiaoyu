/**
 * tools/pet-speech-natural-test.mjs —— 「像活人，不是复读机」离线回归
 * 守：
 *   ① activity_state 是事实，不再由 writeWinState 直出气泡；
 *   ② 同一事实不同 MBTI 人格，说话不一样；
 *   ③ 场景变化/久坐/回来有意图，允许沉默；
 *   ④ 同一句不会无限重复。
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

const V = await import(pathToFileURL(join(root, 'lib', 'pet-voice-line.mjs')).href)
const personas = Object.fromEntries(['infp', 'entp', 'esfp', 'istj', 'estj'].map((id) => [
  id, JSON.parse(readFileSync(join(root, 'personas', id + '.json'), 'utf8')),
]))

console.log('表达层（离线）\n')

console.log('1. 同一事实 × 不同人格')
{
  const lines = {}
  for (const id of ['infp', 'entp', 'esfp', 'istj', 'estj']) {
    const e = V.createSpeechEngine({ now: () => 1000, random: () => 0 })
    const r = e.evaluate({
      activity: { kind: 'watching_video', detail: '一个视频', title: '一个视频' },
      persona: personas[id],
      now: 1000,
    })
    lines[id] = r.line
    check(r.speak && r.line && r.line.length <= 46, `${id} 说出了短句：${r.line}`)
  }
  check(new Set(Object.values(lines)).size >= 4, '五种人格没有长成同一副腔调')
  check(!/^在看视频$/.test(lines.infp) && !/^在看视频$/.test(lines.estj), '不再原样复读「在看视频」')
}

console.log('\n2. 场景变化 / 回来 / 发呆')
{
  let clock = 1000
  const e = V.createSpeechEngine({ now: () => clock, random: () => 0 })
  const act1 = { kind: 'coding', detail: 'index.js', title: 'index.js - VS Code' }
  const r1 = e.evaluate({ activity: act1, persona: personas.infp, now: clock })
  check(r1.speak && r1.intent === 'witness', '第一次进入场景 ⇒ witness')
  clock += 20_000
  const silent = e.evaluate({ activity: { ...act1 }, persona: personas.infp, now: clock })
  check(!silent.speak, '同一场景 20 秒内不重复播报')
  clock += 70_000
  const away = e.evaluate({ activity: { kind: 'away', detail: '' }, persona: personas.infp, now: clock })
  check(!away.speak, '离开不打扰')
  clock += 10_000
  const back = e.evaluate({ activity: act1, persona: personas.infp, now: clock })
  check(back.speak && back.intent === 'return', '从离开回来 ⇒ return')
  const idle = e.evaluate({ activity: { kind: 'idle', detail: '' }, persona: personas.infp, now: clock + 1 })
  check(!idle.speak, '发呆不把“发呆中…”当台词念')
  /* 读长文 60 秒没输入是正常阅读，不是“卡住了”。 */
  clock += 120_000
  const reading = e.evaluate({
    activity: { kind: 'reading', detail: '第 12 章', idleMs: 60_000, since: 120_000 },
    persona: personas.infp, now: clock,
  })
  check(!reading.speak || !/卡住/.test(reading.line), `读长文不会误报“卡住了”（${reading.speak ? reading.line : '沉默'}）`)
}

console.log('\n2.5 同一句不能因为池子小就复读')
{
  let clock = 1000
  const e = V.createSpeechEngine({ now: () => clock, random: () => 0 })
  const first = e.evaluate({ activity: { kind: 'browsing', detail: '知乎' }, persona: personas.infp, now: clock })
  clock += 120_000
  const second = e.evaluate({ activity: { kind: 'browsing', detail: '知乎' }, persona: personas.infp, now: clock })
  check(!second.speak || second.line !== first.line, `池子只有一条时也不复读（第一次「${first.line}」，第二次 ${second.speak ? '「' + second.line + '」' : '沉默'}）`)
}

console.log('\n3. 不重复最近说过的句子')
{
  let clock = 1000
  const e = V.createSpeechEngine({ now: () => clock, random: () => 0 })
  const p = personas.entp
  const seen = []
  /* 真实的下午不是在同一个窗口干坐：每 2 分钟换一个文件/窗口。
   * （2026-11-11 起"说不说"由开口机会决定：场景一直不变时她会安静，那是设计。） */
  for (let i = 0; i < 5; i++) {
    clock += 120_000
    const r = e.evaluate({ activity: { kind: 'coding', detail: `file-${i}.js` }, persona: p, now: clock })
    if (r.speak) seen.push(r.line)
  }
  check(seen.length >= 2 && new Set(seen).size >= 2
    && seen.every((x, i) => i === 0 || x !== seen[i - 1]), '连续说话时不重复上一句')
}

console.log('\n3.5 开口机会：等 AI 该说，敲键盘不该说（不是固定频率）')
{
  const T = new Date('2026-11-11T15:00:00+08:00').getTime()
  const p = V.profileOf(personas.infp)
  const waitAct = { kind: 'ai_work', detail: 'DeepSeek', since: T - 600_000, idleMs: 60_000 }
  const wait = V.opportunityOf({
    activity: waitAct,
    appraisal: V.appraiseActivity({ activity: waitAct, now: T }),
    profile: p, now: T, changedAt: T - 600_000,
  })
  const typeAct = { kind: 'coding', detail: 'index.js', since: T - 600_000, idleMs: 800, lastInputKind: 'keyboard' }
  const typing = V.opportunityOf({
    activity: typeAct,
    appraisal: V.appraiseActivity({ activity: typeAct, now: T }),
    profile: p, now: T, changedAt: T - 600_000,
  })
  check(wait.score > typing.score, `等 AI 的机会分高于敲键盘（${wait.score} > ${typing.score}）`)
  check(wait.enough === true, '等 AI 够格开口（' + wait.score + ' ≥ ' + wait.threshold + '）')
  check(typing.enough === false, '一直敲键盘不够格开口（' + typing.score + ' < ' + typing.threshold + '）')
  /* 视觉说"这里有值得说的" ⇒ 机会分要跟着涨（不是写死的） */
  const worthLow = V.opportunityOf({
    activity: typeAct, appraisal: { meaning: 'focused' }, profile: p, now: T, changedAt: T - 600_000,
    vision: { worth: 0.1, at: T },
  })
  const worthHigh = V.opportunityOf({
    activity: typeAct, appraisal: { meaning: 'focused' }, profile: p, now: T, changedAt: T - 600_000,
    vision: { worth: 0.95, at: T },
  })
  check(worthHigh.score > worthLow.score + 0.1, `视觉说值得说时机会分明显上升（${worthLow.score} → ${worthHigh.score}）`)
  check(worthHigh.enough === true, '真正要紧的时刻，连着敲键盘也能开口')
  /* 人格差异：ENTP 门槛比 ISTJ 低（爱说 vs 沉得住气） */
  const entp = V.opportunityOf({ activity: typeAct, appraisal: { meaning: 'focused' }, profile: V.profileOf(personas.entp), now: T, changedAt: T - 600_000 })
  const istj = V.opportunityOf({ activity: typeAct, appraisal: { meaning: 'focused' }, profile: V.profileOf(personas.istj), now: T, changedAt: T - 600_000 })
  check(entp.threshold < istj.threshold, `门槛随人格浮动（ENTP ${entp.threshold} < ISTJ ${istj.threshold}）`)
  /* 说出来的话要带 urgency：上层拿它当"要不要破预算"的依据 */
  let clock = T
  const e = V.createSpeechEngine({ now: () => clock, random: () => 0 })
  const r = e.evaluate({
    activity: { kind: 'ai_work', detail: 'DeepSeek', since: clock - 600_000, idleMs: 60_000 },
    persona: personas.infp, now: clock,
  })
  check(r.speak && Number.isFinite(r.urgency) && r.urgency > 0.5, '说出来的那句带机会分（喂给关系心脏）')
  /* 同一个"在等 AI"，机会大时冷却更短：40 秒后就能再说一句 */
  clock += 40_000
  const again = e.evaluate({
    activity: { kind: 'ai_work', detail: 'DeepSeek', since: clock - 640_000, idleMs: 90_000 },
    persona: personas.infp, now: clock,
  })
  check(again.speak || again.reason !== 'low-opportunity', `高机会时冷却缩短（40 秒后 ${again.speak ? '已能再说' : 'reason=' + again.reason}）`)

  /* ⭐ 2026-11-11 真机：ai_work 的 detail 就是 'DeepSeek'，
   *   结果连"手停一下，先喝口水"都被 echo-guard 拦成哑巴。
   *   应用名不算复读 —— 她说"在 DeepSeek 里忙"是人话，不是报幕。 */
  let c2 = T
  const e2 = V.createSpeechEngine({ now: () => c2, random: () => 0 })
  const aiSay = e2.evaluate({
    activity: { kind: 'ai_work', detail: 'DeepSeek', text: '在DeepSeek里干活', since: c2 - 600_000, idleMs: 60_000 },
    persona: personas.infp, now: c2,
  })
  check(aiSay.speak && aiSay.reason !== 'echo-guard', `应用名不会被当成复读（${aiSay.speak ? aiSay.line : aiSay.reason}）`)
  /* 但整句照抄活动原话仍然要拦（不许变成报幕机） */
  let c3 = T
  const e3 = V.createSpeechEngine({ now: () => c3, random: () => 0 })
  const echo = e3.evaluate({
    activity: { kind: 'coding', detail: 'PROJECT-XYZZY-机密文件', text: '在写PROJECT-XYZZY-机密文件' },
    persona: personas.infp, now: c3,
  })
  check(!echo.speak || !String(echo.line).includes('PROJECT-XYZZY'), '长的活动原文仍然不许照抄（复读防线还在）')

  /* ⭐ 2026-11-11 假记忆：她自己看到的（source=vision）不是"你说过的"。
   *   真机冒出过「上次你说在DeepSeek对话里等日志排查跑完」—— 那是画面，不是主人说的。 */
  let c4 = T
  const e4 = V.createSpeechEngine({ now: () => c4, random: () => 0 })
  const obsMem = e4.evaluate({
    activity: { kind: 'browsing', detail: '知乎', since: c4 - 120_000, idleMs: 20_000 },
    persona: personas.infp, now: c4,
    memory: { items: [{ id: 'v1', type: 'event', source: 'vision', text: '在 DeepSeek 里看 AI 检查测试日志' }] },
  })
  check(obsMem.speak && /还在弄|折腾|快弄完|有结果|别急|后来呢/.test(obsMem.line) && !/你说|我还记得|我还记着/.test(obsMem.line),
    `她看到的记忆不说成"你说"，也不报台账（${obsMem.speak ? obsMem.line : obsMem.reason}）`)
  let c5 = T
  const e5 = V.createSpeechEngine({ now: () => c5, random: () => 0 })
  const saidMem = e5.evaluate({
    activity: { kind: 'browsing', detail: '知乎', since: c5 - 120_000, idleMs: 20_000 },
    persona: personas.infp, now: c5,
    memory: { items: [{ id: 'u1', type: 'event', source: 'chat', text: '那个 bug 卡了很久' }] },
  })
  check(saidMem.speak && /还在弄|折腾|快弄完|有结果|别急|后来呢/.test(saidMem.line) && !/bug|我还记得|我还记着/.test(saidMem.line),
    `主人亲口说的记忆照常能接话，但不逐字复读（${saidMem.speak ? saidMem.line : saidMem.reason}）`)
  /* ⭐ 2026-11-11：认不出的窗口（other）不许用"我在这儿呢，你忙你的"顶掉记忆 follow_up */
  let c6 = T
  const e6 = V.createSpeechEngine({ now: () => c6, random: () => 0 })
  const otherMem = e6.evaluate({
    activity: { kind: 'other', detail: 'someapp', since: c6 - 120_000, idleMs: 20_000 },
    persona: personas.infp, now: c6,
    memory: { items: [{ id: 'v2', type: 'event', source: 'vision', text: '在 DeepSeek 里看自检报告' }] },
  })
  check(otherMem.speak && !/我在这儿呢/.test(otherMem.line) && /还在弄|折腾|快弄完|有结果|别急|后来呢/.test(otherMem.line),
    `认不出的窗口也照样能接记忆（${otherMem.speak ? otherMem.line : otherMem.reason}）`)
}

console.log('\n4. 接线：事实不再直接进 activity')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  check(/createSpeechEngine/.test(idx), 'index 引入表达层')
  check(/speechEngine\.evaluate/.test(idx), 'activity 变化会走 speechEngine')
  check(!/next\.activity\s*=\s*actText/.test(idx), 'writeWinState 不再把 activity_state.text 直出')
  check(/personaDoc\.court\?\.enabled/.test(idx), '法官场景会把表达让给 judgeTick')
  check(/queueDmForce\(r\.line, 'activity'\)/.test(idx), '平时的活动台词也会进弹幕队列')
  /* ⭐ 2026-11-10 Phase 0：恢复“像活人”的关键 —— 长场景也有慢心跳，不只切窗口才说话。 */
  check(/activitySpeechTimer/.test(idx) && /speakActivity\(a\)/.test(idx),
    'index 有 25 秒活动说话慢心跳（同一场景待久了也会开口）')
  const page = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  check(/function pollActivityFromState/.test(page) && !/sayIt\(human/.test(page),
    '页面不再自己造「你在…」这句话（不绕过 speechEngine）')
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  check(/法官小鱼/.test(client) && /自定义小鱼/.test(client), '面板有法官/自定义入口')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
