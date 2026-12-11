// tools/pet-speech-test.mjs —— 重要信息播报队列：顺序 / ack / 去重 / 租约
import { createSpeechQueue } from '../lib/pet-speech.mjs'

let ok = 0, bad = 0
const t = (name, cond) => { if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name) } }
const eq = (a, b, name) => t(name + `（${JSON.stringify(a)} === ${JSON.stringify(b)}）`, a === b)

let clock = 1000
const q = createSpeechQueue({ now: () => clock, dedupeMs: 5000, leaseMs: 10_000 })

console.log('\n【1】入队 / 取 / ack / 弹幕放行')
eq(q.enqueue({ kind: 'gameInfo', text: '血量很低，先退一下', segments: [{ role: 'system', text: '注意' }, { role: 'main', text: '血量很低，先退一下' }] }).ok, true, '入队成功')
const n1 = q.next()
eq(n1.item.text, '血量很低，先退一下', '取到第一条')
t('系统提示段被保留', n1.item.segments[0].role === 'system')
eq(q.next().item, null, '没 ack 前不会重复取同一条')
q.ack(n1.item.id)
const dm = q.pollDm(0)
eq(dm.lines.length, 1, 'ack 后才放行弹幕')
eq(dm.lines[0].text, '血量很低，先退一下', '弹幕文本正确')
eq(q.pollDm(dm.next).lines.length, 0, '位点推进后不重发')

/* 🔴 2026-11-17：攻略弹幕要折两行才不被屏幕裁 —— 展示文本保留 \n，语音段不读。 */
const qml = createSpeechQueue({ now: () => clock, dedupeMs: 0 })
qml.enqueue({
  kind: 'gameGuide', text: '第一行内容\n第二行内容【联网搜索】',
  segments: [{ role: 'main', text: '第一行内容 第二行内容' }],
})
const ml = qml.next().item
t('攻略展示文本保留换行（原生弹幕能折两行）', String(ml.text).includes('\n'))
t('攻略语音段不带换行（TTS 不读）', !String(ml.segments[0].text).includes('\n'))
qml.ack(ml.id)
t('ack 后的弹幕也保留换行', String(qml.pollDm(0).lines[0].text).includes('\n'))

console.log('\n【2】去重 / 优先级')
eq(q.enqueue({ kind: 'gameInfo', text: '同一句', segments: [] }).ok, true, '第一次入队')
eq(q.enqueue({ kind: 'gameInfo', text: '同一句', segments: [] }).duplicate, true, '短时间重复被吞')
q.enqueue({ kind: 'gameInfo', text: '低优先', priority: 10, segments: [] })
q.enqueue({ kind: 'gameInfo', text: '高优先', priority: 90, segments: [] })
const n2 = q.next()
eq(n2.item.text, '高优先', '高优先级先出')

console.log('\n【3】租约恢复 / 停止某类')
clock += 20_000
const n3 = q.next()
eq(n3.item.text, '高优先', 'dispatched 超时后重新可取')
q.ack(n3.item.id)
q.enqueue({ kind: 'crosstalk', text: '段子一', segments: [] })
q.enqueue({ kind: 'gameInfo', text: '重要一', priority: 90, segments: [] })
eq(q.clearKind('crosstalk').removed, 1, 'clearKind 清掉指定类')

/* ⭐⭐ 2026-11-16 实机反馈「气泡语音是几分钟之前的」的三条回归断言。
 *   这三个洞当时是同时存在的，任何一条回来都会重新出现"说旧闻"。 */
console.log('\n【4】超龄语音必须丢（不许念几分钟前的话）')
const q2 = createSpeechQueue({ now: () => clock, dedupeMs: 0, leaseMs: 60_000 })
/* meta.maxAgeMs=5000 ⇒ 语音侧上限 max(10s, min(20s, 15s)) = 15s */
q2.enqueue({ kind: 'gameInfo', text: '刚发生的事', priority: 90, meta: { maxAgeMs: 5000 } })
eq(q2.next().item.text, '刚发生的事', '新鲜的一条照常取')
clock += 16_000
q2.enqueue({ kind: 'gameInfo', text: '三分钟前的旧闻', priority: 90, meta: { maxAgeMs: 5000 } })
clock += 16_000
const stale = q2.next()
eq(stale.item, null, '超龄条目不会被取出来播')
eq(q2.state().queued, 0, '超龄条目已被清出队列')
/* important 在语音侧也不豁免：宁可不说，不念旧闻 */
q2.enqueue({ kind: 'gameInfo', text: '重要但过期', priority: 90, meta: { maxAgeMs: 5000, important: true } })
clock += 16_000
eq(q2.next().item, null, 'important 也不豁免（语音侧宁可不说）')
/* 没声明 maxAgeMs 的（相声拍/聊天/日常气泡）完全不受影响 */
q2.enqueue({ kind: 'crosstalk', text: '段子不许被年龄闸杀掉', priority: 90 })
clock += 120_000
eq(q2.next().item.text, '段子不许被年龄闸杀掉', '没有 maxAgeMs 的条目不受年龄闸影响')

console.log('\n【5】队列深度闸：不许攒成旧闻，最新的必须留住')
const q3 = createSpeechQueue({ now: () => clock, dedupeMs: 0, leaseMs: 60_000 })
/* ⭐ 2026-11-16 二次实测：语音每条要占 3.7~7.7 秒（important 还带 holdMs），
 *   供给端每 4 秒进 6~8 条 ⇒ 只靠"年龄闸"会一直杀刚进来的，队列看着乱。
 *   所以加了深度闸：queued 超过 6 条就丢最旧的**非 important**。
 *   注意这些条目都没带 meta.maxAgeMs（不判龄），所以这里量的是**纯深度闸**。 */
for (let i = 1; i <= 25; i++) q3.enqueue({ kind: 'gameInfo', text: '第' + i + '句', priority: 90 })
const kept = []
for (let i = 0; i < 25; i++) { const x = q3.next(); if (x.item) { kept.push(x.item.text); q3.ack(x.item.id) } }
eq(kept[kept.length - 1], '第25句', '最新那条还在（没被挤掉）')
eq(kept[0], '第20句', '队列被压到 6 条：留下的是最新 6 句')
eq(kept.length, 6, '深度闸把队列压到 6 条（不会攒成几分钟旧闻）')
t('新台词没被丢弃', kept.includes('第25句') && !kept.includes('第1句'))

/* important 在深度闸里不被丢（那是主人真该听的那一句） */
const q3b = createSpeechQueue({ now: () => clock, dedupeMs: 0, leaseMs: 60_000 })
q3b.enqueue({ kind: 'gameInfo', text: '重要的那句', priority: 95, meta: { important: true } })
for (let i = 1; i <= 12; i++) q3b.enqueue({ kind: 'gameInfo', text: '普通' + i, priority: 90 })
const keptB = []
for (let i = 0; i < 15; i++) { const x = q3b.next(); if (x.item) { keptB.push(x.item.text); q3b.ack(x.item.id) } }
t('important 被深度闸保住', keptB.includes('重要的那句'))

console.log('\n【6】页面侧判龄要靠 createdAt（宿主必须带出来）')
const q4 = createSpeechQueue({ now: () => clock, dedupeMs: 0, leaseMs: 60_000 })
const beforeEnqueue = clock
q4.enqueue({ kind: 'gameInfo', text: '带时间戳', priority: 90, meta: { maxAgeMs: 5000 } })
const got = q4.next().item
eq(got.createdAt, beforeEnqueue, 'next() 把入队时刻带给页面')
t('createdAt 是数字', Number.isFinite(Number(got.createdAt)))

console.log('\n【7】drop-ack：页面丢掉过期条目时不许放行弹幕')
const q5 = createSpeechQueue({ now: () => clock, dedupeMs: 0, leaseMs: 60_000 })
q5.enqueue({ kind: 'gameInfo', text: '要丢掉的', priority: 90, meta: { maxAgeMs: 5000 } })
const d1 = q5.next().item
const ackDrop = q5.ack(d1.id, { drop: true })
eq(ackDrop.ok, true, 'drop-ack 成功')
eq(ackDrop.dropped, true, '返回 dropped 标记')
eq(q5.pollDm(0).lines.length, 0, '丢掉的条目不放行弹幕')
eq(q5.state().queued, 0, '丢掉的条目已出队（不会 60 秒后重播）')

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
process.exit(bad ? 1 : 0)
