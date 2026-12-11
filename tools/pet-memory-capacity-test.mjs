// tools/pet-memory-capacity-test.mjs —— 记忆上限改造（2026-11-15）的回归测试
// 覆盖五件事：
//   ① 抽取收紧：疑问/数量问句不记（实测漏网「我有几个窗口呀」）；关系/计划新信号
//   ② 视觉降采样：同场景 10 分钟内合并成一条（mergeCount / lastVisionAt）
//   ③ 冷归档：变冷且没人碰的视觉经历移入 SQLite 冷层（不进默认召回、可还原、访问加权续命）
//   ④ 溢出归档：热层超上限时被挤出的进冷层而不是凭空消失
//   ⑤ 召回留座：topK 默认 10；事件刷屏时稳定类（偏好等）保底 2 席
// 跑法：node tools/pet-memory-capacity-test.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-memory-vault.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const truthy = (v, m) => (v ? ok(m) : bad(m))

console.log('记忆上限（热层/冷层/留座）\n')

console.log('1. 抽取收紧（零 LLM 规则）')
{
  eq(M.extractMemoryCandidates('我有几个窗口呀').length, 0, '数量问句不记（实测漏网那句）')
  eq(M.extractMemoryCandidates('我是不是该早点睡').length, 0, '「是不是」问句不记')
  eq(M.extractMemoryCandidates('我今天赚了多少钱').length, 0, '「多少」问句不记')
  const rel = M.extractMemoryCandidates('我的猫叫团子')
  eq(rel.length, 1, '「我的猫…」抽出 1 条')
  eq(rel[0] && rel[0].type, 'relationship', '领属宠物 → 关系类')
  const todo = M.extractMemoryCandidates('我明天要去看牙')
  eq(todo.length, 1, '「我明天要…」抽出 1 条')
  eq(todo[0] && todo[0].type, 'commitment', '明天 + 要 → 约定类')
  const fact = M.extractMemoryCandidates('我养了一只橘猫')
  eq(fact.length && fact[0].type, 'fact', '「我养了…」仍是事实类')
  const pref = M.extractMemoryCandidates('我喜欢吃鱼')
  eq(pref.length && pref[0].type, 'preference', '「喜欢鱼」不会被误判成关系')
}

console.log('\n2. 视觉降采样（同场景 10 分钟合并）')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mc-merge-'))
  let clock = new Date('2026-11-15T10:00:00+08:00').getTime()
  const v = M.createMemoryVault({ stateDir: dir, log: () => { }, now: () => clock })
  const fakeScene = { recordLook: (k, look) => ({ facts: [{ text: look.activity }] }) }
  v.attachSceneStore(fakeScene)
  v.recordSceneLook('code', { activity: '在看着改弹幕样式', kind: 'coding', title: 'danmaku.html', appId: 'code' })
  clock += 60_000
  v.recordSceneLook('code', { activity: '在改 DanmakuOverlayB2', kind: 'coding', title: 'danmaku.html', appId: 'code' })
  clock += 60_000
  v.recordSceneLook('code', { activity: '在看着改弹幕样式', kind: 'coding', title: 'danmaku.html', appId: 'code' })
  eq(v.state().atoms, 1, '三次连续观察只落 1 条')
  const a = v.listAtoms({ limit: 5 })[0]
  eq(a.mergeCount, 3, 'mergeCount = 3（1 次创建 + 2 次合并）')
  eq(a.text, '在看着改弹幕样式', '正文 = 最新一句')
  truthy(Number(a.lastVisionAt) === clock, 'lastVisionAt = 最后一次观察时间')
  clock += 60_000
  v.recordSceneLook('code', { activity: '在写 pet.js', kind: 'coding', title: 'pet.js', appId: 'code' })
  eq(v.state().atoms, 2, '换个窗口（不同标题）→ 新的一条，不误合并')
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

const sqliteOn = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mc-probe-'))
  let on = false
  try {
    const v = M.createMemoryVault({ stateDir: dir, log: () => { }, now: () => Date.now() })
    on = v.state().store.backend === 'sqlite-fts5'
    v.close()
  } catch { on = false }
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
  return on
})()

if (!sqliteOn) {
  console.log('\n（当前 Node 没有 node:sqlite，冷归档相关用例跳过 —— 功能会自动退回 JSONL 老行为）')
}

console.log('\n3. 冷归档 / 访问加权 / 还原')
if (sqliteOn) {
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mc-arc-'))
  let clock = new Date('2026-11-15T12:00:00+08:00').getTime()
  const v = M.createMemoryVault({ stateDir: dir, log: () => { }, now: () => clock })
  const old = clock - 20 * 86_400_000
  for (let i = 0; i < 3; i++) {
    v.remember({ text: '旧观察事件' + i, type: 'event', source: 'vision', importance: 0.4, at: old })
  }
  /* 最近被召回过的旧事件：访问加权 ⇒ 续命，不归档 */
  v.remember({ text: '旧但刚被召回的事件', type: 'event', source: 'vision', importance: 0.4, at: old, lastUsedAt: clock - 60_000 })
  /* 稳定类（fact）再老也不按年龄归档 */
  v.remember({ text: '我住在杭州', type: 'fact', source: 'user', importance: 0.8, at: old })
  const arc = v.archiveStale({ force: true, days: 14 })
  eq(arc.archived, 3, '三条没人碰的旧事件被归档')
  eq(v.state().archived, 3, '冷层计数 = 3')
  eq(v.state().atoms, 2, '热层只剩召回续命的事件 + fact')
  const listed = v.listArchived({ limit: 10 })
  eq(listed.total, 3, 'listArchived 能翻到冷层')
  truthy(listed.items.some((x) => x.text === '旧观察事件0'), '冷层内容完整')
  const r = v.recall('旧观察事件0', { topK: 5 })
  truthy(!r.items.some((x) => x.text === '旧观察事件0'), '冷层不进默认召回')
  const rid = listed.items[0].id
  const rs = v.restoreAtom(rid)
  truthy(rs.ok && rs.restored, 'restoreAtom 搬回热层')
  eq(v.state().archived, 2, '还原后冷层 -1')
  truthy(v.listAtoms({ status: 'active', limit: 10 }).some((x) => x.text === listed.items[0].text), '还原的真的回来了')
  const arc2 = v.archiveStale({ force: true, days: 14 })
  eq(arc2.archived, 0, '节流后不重复归档（内容已是冷的）')
  v.close()
  rmSync(dir, { recursive: true, force: true })
} else {
  console.log('  ⏭ 跳过（无 node:sqlite）')
}

console.log('\n4. 溢出归档（上限只裁热层，挤出的进冷层）')
if (sqliteOn) {
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mc-cap-'))
  let clock = new Date('2026-11-15T13:00:00+08:00').getTime()
  const v = M.createMemoryVault({ stateDir: dir, log: () => { }, now: () => clock, maxAtoms: 12 })
  for (let i = 0; i < 14; i++) {
    v.remember({ text: '溢出观察事件' + i, type: 'event', source: 'vision', importance: 0.4, at: clock + i * 1000 })
  }
  /* 热层平时允许短暂超限（append-only），下一次落盘才裁 —— 手动触发一次。 */
  const anyId = v.listAtoms({ limit: 1 })[0].id
  v.markReviewed([anyId])
  eq(v.state().atoms, 12, '热层被裁回上限')
  eq(v.state().archived, 2, '挤出的 2 条进冷层，不是消失')
  truthy(!v.listAtoms({ status: 'all', limit: 50 }).some((x) => x.text === '溢出观察事件0'), '最老的被挤出热层')
  truthy(v.listArchived({ limit: 10 }).items.some((x) => x.text === '溢出观察事件0'), '被挤出的在冷层能找到')
  v.close()
  rmSync(dir, { recursive: true, force: true })
} else {
  console.log('  ⏭ 跳过（无 node:sqlite）')
}

console.log('\n5. 召回留座 + 默认 topK 10')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mc-seat-'))
  let clock = new Date('2026-11-15T14:00:00+08:00').getTime()
  const v = M.createMemoryVault({ stateDir: dir, log: () => { }, now: () => clock })
  /* 12 条彼此不同的新鲜事件（文案只差一个字会被 jaccard 去重正确合并，不能那么写） */
  const events = [
    '写代码卡在依赖安装', '写代码被编码问题坑了', '写代码重构弹幕渲染', '写代码修窗口重叠',
    '写代码调字体大小', '写代码查内存泄漏', '写代码压帧率', '写代码清聊天缓存',
    '写代码跑回归测试', '写代码补文档', '写代码改面板配置', '写代码整理提交记录',
  ]
  events.forEach((text, i) => {
    /* 全部落在过去（未来时间戳会被 validFrom 闸正确挡掉，那是另一个特性） */
    v.remember({ text, type: 'event', source: 'user', importance: 0.9, at: clock - (events.length - i) * 1000 })
  })
  /* 40 天前的旧偏好：分数必然排在 12 条新鲜事件后面 */
  v.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.8, at: clock - 40 * 86_400_000 })
  const r = v.recall('写代码', { maxChars: 4000 })
  truthy(r.items.length >= 10, `默认 topK 10（实际 ${r.items.length}）`)
  truthy(r.items.some((x) => x.type === 'preference'), '保底席位把老偏好捞回来了')
  truthy(r.text.includes('晚上写代码'), '召回卡里看得到那条偏好')
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过，${fail} 失败`)
process.exit(fail ? 1 : 0)
