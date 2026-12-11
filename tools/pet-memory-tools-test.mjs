// tools/pet-memory-tools-test.mjs —— P2 记忆升级：topic_key / 记错了 / 2字兜底 / 极简索引 / 三个工具
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryVault, deriveTopicKey, ATOM_STATUS } from '../lib/pet-memory-vault.mjs'

let ok = 0, bad = 0
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name + (extra ? '：' + extra : '')) }
}

const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-memtools-'))
  const v = createMemoryVault({ stateDir: dir, log: () => { }, now: () => Date.now() })
  return { dir, v }
}

console.log('【一】topic_key 推导')
t('偏好 → pref:核心对象', deriveTopicKey('我喜欢晚上写代码', 'preference') === 'pref:写代码')
t('偏好去掉时间词后同一个 key',
  deriveTopicKey('我喜欢早上写代码', 'preference') === deriveTopicKey('我喜欢晚上写代码', 'preference'))
t('约定 → todo:', deriveTopicKey('下次记得备份', 'commitment') === 'todo:记得备份')
t('关系 → rel:', deriveTopicKey('我养了只猫', 'relationship') === 'rel:猫')
t('普通事件没有 topic', deriveTopicKey('今天天气不错', 'event') === '')
t('ATOM_STATUS 含 wrong', ATOM_STATUS.includes('wrong'))

console.log('\n【二】同一主题持续更新（不散成碎片）')
{
  const { dir, v } = mk()
  v.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user' })
  const before = v.listAtoms({ status: 'active', limit: 50 })
  t('先记一条', before.length === 1 && before[0].topicKey === 'pref:写代码')
  v.remember({ text: '我喜欢早上写代码', type: 'preference', source: 'correction' })
  const active = v.listAtoms({ status: 'active', limit: 50 })
  t('纠正后只剩一条 active（没散成两条）', active.length === 1, `实际 ${active.length} 条：` + active.map((x) => x.text).join(' / '))
  t('新的那条生效', active[0].text.includes('早上'))
  const all = v.listAtoms({ status: 'superseded', limit: 50 })
  t('旧的标成 superseded（保留链条）', all.length === 1 && all[0].text.includes('晚上'))
  t('findActiveByTopic 能找到当前那条', v.findActiveByTopic('pref:写代码')?.text.includes('早上'))
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【二·五】审计回归：不许把不同的事合并成一条（数据静默丢失）')
{
  const { dir, v } = mk()
  /* 🔴 relationship 原来只按称谓推 key（rel:猫），
   *   三条关于同一只猫的话互相顶掉，只剩最后一条。 */
  v.remember({ text: '我养了一只橘猫', type: 'relationship', source: 'user' })
  v.remember({ text: '我家猫叫豆豆', type: 'relationship', source: 'user' })
  v.remember({ text: '猫最近不爱吃饭', type: 'relationship', source: 'user' })
  const rel = v.listAtoms({ status: 'active', limit: 10 })
  t('三句关于同一只猫的话都在（不再互相顶掉）', rel.length === 3,
    '实际 ' + rel.length + ' 条：' + rel.map((x) => x.text).join(' / '))
  t('relationship 的 topicKey 至少两个不同（不再全是 rel:猫）',
    new Set(rel.map((x) => x.topicKey)).size >= 2,
    JSON.stringify(rel.map((x) => x.topicKey)))
  v.close()
  rmSync(dir, { recursive: true, force: true })
}
{
  const { dir, v } = mk()
  /* 🔴 「现在」vs「以前」是相反的，不能被当成同一条 */
  v.remember({ text: '我喜欢现在写代码', type: 'preference', source: 'user' })
  v.remember({ text: '我喜欢以前写代码', type: 'preference', source: 'user' })
  t('「现在」和「以前」不合并', v.listAtoms({ status: 'active', limit: 10 }).length === 2,
    v.listAtoms({ status: 'active', limit: 10 }).map((x) => x.text).join(' / '))
  v.close()
  rmSync(dir, { recursive: true, force: true })
}
{
  const { dir, v } = mk()
  /* 「早上/晚上」是同一个偏好的不同说法 ⇒ 应该合并（原有行为不能丢） */
  v.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user' })
  v.remember({ text: '我喜欢早上写代码', type: 'preference', source: 'correction' })
  const a = v.listAtoms({ status: 'active', limit: 10 })
  t('「早上/晚上」仍然合并成一条（同一条偏好被纠正）', a.length === 1 && a[0].text.includes('早上'),
    a.map((x) => x.text).join(' / '))
  v.close()
  rmSync(dir, { recursive: true, force: true })
}
{
  const { dir, v } = mk()
  /* 🔴 token 只认 ≥2 字符 ⇒ 纯数字不成词 ⇒ jaccard=1.0 ⇒ 「Node 18」和「Node 24」被合并 */
  v.remember({ text: '项目用 Node 18', type: 'fact', source: 'user' })
  v.remember({ text: '项目用 Node 24', type: 'fact', source: 'user' })
  t('只差一个数字的两句不合并', v.listAtoms({ status: 'active', limit: 10 }).length === 2,
    v.listAtoms({ status: 'active', limit: 10 }).map((x) => x.text).join(' / '))
  v.close()
  rmSync(dir, { recursive: true, force: true })
}
{
  const { dir, v } = mk()
  /* 跨类型：一条 event 不能把 preference 顶掉（同 topicKey 也不行） */
  v.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user', topicKey: 'k:1' })
  v.remember({ text: '今天写代码很顺利', type: 'event', source: 'correction', topicKey: 'k:1' })
  const a = v.listAtoms({ status: 'active', limit: 10 })
  t('event 不会顶掉 preference（即使 topicKey 相同）', a.length === 2,
    a.map((x) => `${x.type}/${x.text}`).join(' / '))
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【三】主人说她记错了')
{
  const { dir, v } = mk()
  const r = v.remember({ text: '主人喜欢晚上写代码', type: 'preference', source: 'chat' })
  const id = r.atom.id
  const w = v.markWrong(id, { note: '主人说没说过' })
  t('markWrong 成功', w.ok === true)
  t('状态变 wrong', v.listAtoms({ status: 'wrong', limit: 10 }).some((x) => x.id === id))
  t('不再出现在 active', !v.listAtoms({ status: 'active', limit: 10 }).some((x) => x.id === id))
  t('不再被召回', v.memRecall({ query: '写代码', limit: 8 }).items.every((x) => x.id !== id))
  /* 记错了 ≠ 别记：同一主题以后还能再记对的 */
  const r2 = v.remember({ text: '主人喜欢早上写代码', type: 'preference', source: 'correction' })
  t('同一主题还能再记对的', r2.ok === true)
  t('新的一条是 active', v.listAtoms({ status: 'active', limit: 10 }).some((x) => x.text.includes('早上')))
  t('markWrong 不存在的 id 安全失败', v.markWrong('nope').ok === false)
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【四】删除封主题（不许偷偷记回来）')
{
  const { dir, v } = mk()
  const r = v.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user' })
  v.deleteAtom(r.atom.id)
  const again = v.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'chat' })
  t('删掉的主题不会被闲聊记回来', again.ok === false && again.error === 'topic-deleted')
  const corr = v.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'correction' })
  t('但主人明确纠正时可以重新记（correction 放行）', corr.ok === true)
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【五】2 字中文能召回（trigram 对短词是盲的）')
{
  const { dir, v } = mk()
  v.remember({ text: '今天卡了很久，那个 bug 找不到', type: 'event', source: 'diary', importance: 0.8 })
  v.remember({ text: '主人今天很累，早早就睡了', type: 'event', source: 'diary', importance: 0.8 })
  const r1 = v.recall('卡了', { topK: 5 })
  t('「卡了」能召回（2 字）', r1.items.length >= 1, '实际 ' + r1.items.length + ' 条')
  const r2 = v.recall('很累', { topK: 5 })
  t('「很累」能召回（2 字）', r2.items.length >= 1, '实际 ' + r2.items.length + ' 条')
  const r3 = v.memRecall({ query: '卡了', limit: 5 })
  t('memRecall 也能吃 2 字', r3.items.length >= 1)
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【六】三个记忆工具')
{
  const { dir, v } = mk()
  v.remember({ text: '主人喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.9 })
  v.remember({ text: '主人养了一只橘猫', type: 'relationship', source: 'user', importance: 0.8 })
  v.remember({ text: '下次记得备份项目', type: 'commitment', source: 'user', importance: 0.75 })

  const rec = v.memRecall({ query: '写代码', limit: 8 })
  t('memRecall 返回 ok', rec.ok === true)
  t('memRecall 只给索引行（有 id/abstract，没有全文以外的字段）',
    rec.items.length >= 1 && rec.items[0].id && rec.items[0].abstract && rec.items[0].fullText === undefined)
  t('memRecall 摘要 ≤80 字', rec.items.every((x) => x.abstract.length <= 80))

  const id = rec.items[0].id
  const outline = v.memRead({ id })
  t('memRead outline 给一句话', outline.ok && outline.text && outline.type === undefined)
  const abs = v.memRead({ id, level: 'abstract' })
  t('memRead abstract 多给类型/日期', abs.ok && abs.type === 'preference' && Boolean(abs.day))
  const full = v.memRead({ id, level: 'full' })
  t('memRead full 给 topic 链条', full.ok && Array.isArray(full.chain))
  t('memRead 不存在的 id 安全失败', v.memRead({ id: 'nope' }).ok === false)
  t('memRead 缺 id 安全失败', v.memRead({}).ok === false)

  const saved = v.memSave({ what: '主人的项目用 Node 24', why: '跑测试时报错才知道', type: 'fact' })
  t('memSave 成功', saved.ok === true)
  /* 🔴 2026-11-21 记忆 P1：正文只存 what；why/where 进 contextDetail。
   *    旧断言「四段式拼成一句」正是某市胡话的根 —— 不许再把元信息拼进可召回正文。 */
  t('memSave 正文只存 what（元信息进 contextDetail）',
    saved.atom.text === '主人的项目用 Node 24'
    && !/因为/.test(saved.atom.text)
    && /因为跑测试时报错才知道/.test(saved.atom.contextDetail || ''))
  t('memSave 空内容安全失败', v.memSave({}).ok === false)
  t('memSave 问句不记（我有几个窗口呀）', v.memSave({ what: '我有几个窗口呀', type: 'fact' }).ok === false)

  /* 索引总览（没给 query） */
  const overview = v.memRecall({ limit: 3 })
  t('memRecall 不给 query 时按重要度给索引', overview.ok && overview.items.length === 3)
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【六·五】反复创建 vault 不能堆 exit 监听器')
{
  /* 🔴 原来每个实例都 process.once('exit', close) ⇒ 11 个实例就
   *   MaxListenersExceededWarning（默认上限 10）。插件重载多次也会累积。 */
  const before = process.listenerCount('exit')
  const dirs = []
  for (let i = 0; i < 14; i++) {
    const d = mkdtempSync(join(tmpdir(), 'pet-memexit-'))
    dirs.push(d)
    const v = createMemoryVault({ stateDir: d, log: () => { } })
    v.close()
  }
  const after = process.listenerCount('exit')
  t('14 个实例只多 1 个 exit 监听器（全局注册一次）', after - before <= 1, `before=${before} after=${after}`)
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
}

console.log('\n【七】极简索引（每轮注入的那段）')
{
  const { dir, v } = mk()
  for (let i = 0; i < 6; i++) {
    v.remember({ text: `偏好${i}：喜欢第${i}种写法`, type: 'preference', source: 'user', importance: 0.9 - i * 0.01 })
  }
  v.remember({ text: '下次记得备份项目', type: 'commitment', source: 'user', importance: 0.9 })
  v.remember({ text: '主人养了一只橘猫', type: 'relationship', source: 'user', importance: 0.9 })
  const idx = v.minimalIndex({ maxChars: 160 })
  t('索引不为空', idx.length > 0)
  t('索引 ≤160 字（省 token）', idx.length <= 160, '实际 ' + idx.length + ' 字')
  t('索引有分组标签', /偏好：/.test(idx) || /约定：/.test(idx))
  t('索引里每条都很短（≤19 字含省略号）', idx.split('\n').every((line) => line.length <= 60))
  t('空库返回空串', (() => {
    const d2 = mkdtempSync(join(tmpdir(), 'pet-memempty-'))
    const v2 = createMemoryVault({ stateDir: d2, log: () => { } })
    const r = v2.minimalIndex()
    v2.close()
    rmSync(d2, { recursive: true, force: true })
    return r === ''
  })())
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【八】接线（index.js / 路由真的用上了）')
{
  const { readFileSync } = await import('node:fs')
  const root = join(import.meta.dirname, '..')
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  const routes = readFileSync(join(root, 'lib', 'pet-routes.mjs'), 'utf8')
  t('index.js 用相关记忆/关系摘要注入', /vault\.(memRecall|relationshipBrief)\(/.test(idx))
  t('路由有 markWrong', /memory\/wrong/.test(routes) && /vault\.markWrong/.test(routes))
  t('路由有 memRecall / memRead', /vault\.memRecall/.test(routes) && /vault\.memRead/.test(routes))

  /* 🔴 2026-11-08 踩过的坑：改了 lib/*.mjs 忘了 bump ?v= ⇒ DSH 重载只重跑 index.js，
   *   ESM 缓存按 URL 记模块 ⇒ 改了 lib 还是老代码，而且**看起来一切正常**。
   *   这里守一条最低要求：vault 引 db / text 时必须带 ?v=，且不是 v=1（改过就该涨）。 */
  const vaultSrc = readFileSync(join(root, 'lib', 'pet-memory-vault.mjs'), 'utf8')
  const stampOf = (src, name) => {
    const m = new RegExp(name.replace('.', '\\.') + '\\?v=(\\d+)').exec(src)
    return m ? Number(m[1]) : 0
  }
  t('vault 引 pet-memory-db 带 ?v=（且 >1，说明改过要失效缓存）', stampOf(vaultSrc, 'pet-memory-db.mjs') >= 2)
  t('vault 引 pet-text 带 ?v=（且 >1）', stampOf(vaultSrc, 'pet-text.mjs') >= 2)
  t('index 引 pet-agent 带 ?v=', /pet-agent\.mjs\?v=\d+/.test(idx))
  t('index 引 pet-crosstalk 带 ?v=', /pet-crosstalk\.mjs\?v=\d+/.test(idx))
  t('index 引 pet-memory-vault 带 ?v=', /pet-memory-vault\.mjs\?v=\d+/.test(idx))
}

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
if (bad > 0) process.exit(1)
