// tools/pet-heart-test.mjs —— 关系心脏（陪伴感地基）
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHeart } from '../lib/pet-heart.mjs'

let ok = 0, bad = 0
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name + (extra ? '：' + extra : '')) }
}
const dir = mkdtempSync(join(tmpdir(), 'pet-heart-'))
const vault = {
  remembered: [],
  rememberMoment(x) { this.remembered.push(x) },
  relationshipBrief() { return '他喜欢晚上写代码；他养了一只猫' },
}
let nowMs = new Date('2026-11-08T21:00:00+08:00').getTime()
const heart = createHeart({
  stateDir: dir, vault, log: () => { }, now: () => nowMs,
  mood: () => ({ label: 'warm', style: {} }),
  activity: () => ({ kind: 'coding', text: '主人在写代码' }),
})

console.log('【一】关系状态')
t('创建后自动有 firstMetAt', heart.state().firstMetAt > 0)
t('认识天数至少 1', heart.state().daysKnown >= 1)
t('heart.json 真的落盘', readFileSync(join(dir, 'heart.json'), 'utf8').includes('deskpet-heart/v1'))

console.log('\n【二】上下文')
const ctx = heart.contextFor({ feature: 'chat', text: '我今天好累' })
t('上下文带关系', /认识第/.test(ctx.relationship))
t('上下文带 vault 的关系摘要', /写代码/.test(ctx.relationship))
t('上下文带当前活动', /写代码/.test(ctx.now))
t('上下文带她的情绪', /warm/.test(ctx.mood))
t('contextFor 是短文本', ctx.brief.length <= 1600)

console.log('\n【三】主动闸门')
const quietMs = new Date('2026-11-08T23:45:00+08:00').getTime()
const quietHeart = createHeart({
  stateDir: mkdtempSync(join(tmpdir(), 'pet-heart-q-')),
  vault, log: () => { }, now: () => quietMs,
})
t('安静时段拒绝主动消息', quietHeart.shouldSpeak({ kind: 'observe' }).ok === false)
/* ⭐ B3：安静时段 + 人真的在电脑前（idle 30 秒）⇒ 放行；离开了 ⇒ 仍然拒绝 */
const quietActive = createHeart({
  stateDir: mkdtempSync(join(tmpdir(), 'pet-heart-qa-')),
  vault, log: () => { }, now: () => quietMs,
  activity: () => ({ kind: 'coding', idleMs: 30_000 }),
})
t('B3 安静时段 + 人在（idle 30s）⇒ 可以开口', quietActive.shouldSpeak({ kind: 'observe', urgency: 0.8 }).ok === true)
t('B3 安静时段 + 人不在（idle 15min）⇒ 仍然闭嘴', createHeart({
  stateDir: mkdtempSync(join(tmpdir(), 'pet-heart-qb-')),
  vault, log: () => { }, now: () => quietMs,
  activity: () => ({ kind: 'away', idleMs: 15 * 60_000 }),
}).shouldSpeak({ kind: 'observe', urgency: 0.9 }).ok === false)
t('B3 安静时段 + 视频在放 ⇒ 可以开口（人不在了也算在看）', createHeart({
  stateDir: mkdtempSync(join(tmpdir(), 'pet-heart-qc-')),
  vault, log: () => { }, now: () => quietMs,
  activity: () => ({ kind: 'watching_video', idleMs: 15 * 60_000, player: { paused: false, duration: 3600 } }),
}).shouldSpeak({ kind: 'observe', urgency: 0.8 }).ok === true)
const dayHeart = createHeart({ stateDir: mkdtempSync(join(tmpdir(), 'pet-heart-d-')), vault, log: () => { }, now: () => nowMs })
t('正常时段允许关心', dayHeart.shouldSpeak({ kind: 'care', urgency: 1 }).ok === true)
/* ⭐ A4：normal 6 条/小时（原来 3）；同类冷却 4 分钟（原来 10） */
{
  let tick = new Date('2026-11-08T21:00:00+08:00').getTime()
  const h = createHeart({ stateDir: mkdtempSync(join(tmpdir(), 'pet-heart-a4-')), vault, log: () => { }, now: () => tick })
  for (let i = 0; i < 5; i++) { h.markSpoke('observe'); tick += 4 * 60_000 }
  t('A4 第 6 条仍可说话（原来 3 条就封顶）', h.shouldSpeak({ kind: 'share', urgency: 0.2 }).ok === true)
  h.markSpoke('observe')
  t('A4 第 7 条被小时上限拦下（6 条/小时）', h.shouldSpeak({ kind: 'share', urgency: 0.2 }).ok === false)
  const h2 = createHeart({ stateDir: mkdtempSync(join(tmpdir(), 'pet-heart-a4b-')), vault, log: () => { }, now: () => tick })
  h2.markSpoke('observe')
  tick += 3 * 60_000
  t('A4 同类冷却 3 分钟 ⇒ 还不能说', h2.shouldSpeak({ kind: 'observe', urgency: 0.2 }).ok === false)
  tick += 2 * 60_000
  t('A4 同类冷却 5 分钟 ⇒ 可以说了', h2.shouldSpeak({ kind: 'observe', urgency: 0.2 }).ok === true)
}

console.log('\n【四】照顾记录')
const r = heart.recordCare({ kind: 'care', text: '主人说今天头疼' })
t('recordCare 成功', r.ok === true)
t('careNotes 能读回', heart.state().careNotes.some((x) => /头疼/.test(x.text)))
t('同时写入 vault（rememberMoment）', vault.remembered.some((x) => /头疼/.test(x.text)))
heart.observe({ type: 'chat', text: '今天有点累' })
t('情绪型聊天自动进照顾记录', heart.state().careNotes.some((x) => /有点累/.test(x.text)))
heart.observe({ type: 'task', text: '帮主人整理了桌面' })
t('任务会进共同经历', heart.state().moments.some((x) => /桌面/.test(x.text)))

console.log('\n【五】面板摘要')
const panel = heart.briefForPanel()
t('面板带认识天数', panel.daysKnown >= 1)
t('面板带照顾次数', panel.careCount >= 2)
t('面板带心情', panel.mood === 'warm')

console.log('\n【六】坏文件不崩')
const badDir = mkdtempSync(join(tmpdir(), 'pet-heart-bad-'))
writeFileSync(join(badDir, 'heart.json'), '{ bad json', 'utf8')
const badHeart = createHeart({ stateDir: badDir, vault, log: () => { } })
t('坏 heart.json 自动降级', badHeart.state().daysKnown >= 1)

try { rmSync(dir, { recursive: true, force: true }) } catch { }
console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
process.exit(bad ? 1 : 0)
