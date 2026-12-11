/**
 * tools/pet-memory-vault-test.mjs —— 长期记忆库（L1/L2/L3 + 召回缓存）
 * ============================================================================
 * 守：
 *   ① 规则抽取：明确事实才写，疑问句/敏感词/二进制不写
 *   ② 去重：同一句不重复；相似冲突走 superseded + validTo
 *   ③ 召回：中文能命中；不返回失效记忆；topK/字数上限；缓存命中
 *   ④ 聊天记录：写盘、重载恢复、换人格过滤、清空
 *   ⑤ 画像/日摘要/心事候选/删除
 *
 * 全部离线。用法：node tools/pet-memory-vault-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-memory-vault.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const truthy = (v, m) => (v ? ok(m) : bad(m))

console.log('长期记忆库（离线）\n')

console.log('1. 规则抽取')
{
  const a = M.extractMemoryCandidates('记住：我喜欢晚上写代码，别忘')
  eq(a.length, 1, '明确事实抽 1 条')
  eq(a[0] && a[0].type, 'preference', '类型 = 偏好')
  eq(M.extractMemoryCandidates('你记得我喜欢什么吗？').length, 0, '疑问句不写')
  eq(M.extractMemoryCandidates('我的密码是 abc123').length, 0, '敏感词不写')
  eq(M.extractMemoryCandidates('今天天气不错').length, 0, '没有明确信号不写')
  eq(M.extractMemoryCandidates('data:image/png;base64,xxxx').length, 0, '二进制不写')
}

console.log('\n2. 写入 / 去重 / 冲突')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mv-'))
  let clock = 1000
  const v = M.createMemoryVault({ stateDir: dir, log: () => {}, now: () => clock })
  const r1 = v.remember({ text: '主人喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.8 })
  truthy(r1.ok, '第一次写入成功')
  const r2 = v.remember({ text: '主人喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.8 })
  truthy(r2.duplicate, '同一句被识别为重复')
  eq(v.state().atoms, 1, '重复不增加条数')

  clock = 2000
  const r3 = v.remember({ text: '主人喜欢早上写代码', type: 'preference', source: 'user', importance: 0.8 })
  truthy(r3.ok && r3.atom.status === 'active', '新偏好写入 active')
  const all = v.listAtoms({ status: 'all', limit: 20 })
  const old = all.find((x) => x.text.includes('晚上'))
  const cur = all.find((x) => x.text.includes('早上'))
  eq(old && old.status, 'superseded', '旧偏好标 superseded')
  truthy(old && old.validTo === 2000 && old.supersededBy === cur.id, '旧偏好有 validTo 且指向新 id')
  eq(cur && cur.status, 'active', '新偏好仍 active')

  const rec = v.recall('我喜欢什么时候写代码', { topK: 6 })
  truthy(rec.text.includes('早上') && !rec.text.includes('晚上'), '召回只返回新偏好')
  const rec2 = v.recall('我喜欢什么时候写代码', { topK: 6 })
  truthy(rec2.stats.hits >= 1, '同一 query 第二次命中缓存')

  const badBinary = v.remember({ text: 'data:image/png;base64,abcdef', type: 'fact', source: 'user' })
  truthy(!badBinary.ok, '二进制记忆被拒绝')

  const atomsFile = join(dir, 'memory', 'atoms.jsonl')
  const raw = readFileSync(atomsFile, 'utf8')
  truthy(/^\{"id"/.test(raw.trim()), 'atoms.jsonl 是一行一条 JSON')
  truthy(!/data:image|base64/i.test(raw), '落盘没有二进制')

  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n3. 聊天记录 / 画像 / 摘要 / 心事')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mv-chat-'))
  let clock = new Date('2026-11-08T10:00:00+08:00').getTime()
  const v = M.createMemoryVault({ stateDir: dir, log: () => {}, now: () => clock })
  v.appendChat('user', '你好', { persona: 'infp' })
  v.appendChat('assistant', '在呢', { persona: 'infp' })
  v.appendChat('assistant', '本鱼在此', { persona: 'entp' })
  const hist = v.loadChatHistory(20, { persona: 'infp' })
  eq(hist.map((x) => x.content), ['你好', '在呢'], '重载只恢复当前人格的助手消息')
  v.clearChatHistory()
  eq(v.loadChatHistory(20, { persona: 'infp' }), [], '清空后聊天记录为空')

  v.remember({ text: '主人喜欢早上写代码', type: 'preference', source: 'user', importance: 0.8, at: clock })
  v.syncProfileFromAtoms()
  truthy(v.exportProfile().markdown.includes('## 偏好'), '画像 Markdown 有偏好段')

  mkdirSync(join(dir, 'pet-diary'), { recursive: true })
  writeFileSync(join(dir, 'pet-diary', '2026-11-08.jsonl'), [
    JSON.stringify({ at: clock, text: '主人今天很累', star: true }),
    JSON.stringify({ at: clock, text: '她说陪着就好', star: false }),
  ].join('\n') + '\n', 'utf8')
  const ep = await v.consolidateDay('2026-11-08', { remember: true })
  truthy(ep.ok && ep.episode.summary.includes('今天她记了 2 条'), '规则兜底日摘要')
  truthy(existsSync(join(dir, 'memory', 'episodes', '2026-11-08.json')), '日摘要落盘')
  writeFileSync(join(dir, 'pet-diary', '2026-11-08.jsonl'), [
    JSON.stringify({ at: clock, text: '主人今天很累', star: true }),
    JSON.stringify({ at: clock, text: '她换了一句晚一点的记录', star: false }),
  ].join('\n') + '\n', 'utf8')
  await v.consolidateDay('2026-11-08', { remember: true })
  const eps = v.listAtoms({ status: 'active', limit: 50 }).filter((x) => x.kind === 'episode' && x.day === '2026-11-08')
  eq(eps.length, 1, '同一天只保留一条 active 情节摘要')
  eq((await v.consolidateDay('../x')).ok, false, '非法 day 被拒')
  eq(v.recentEpisodes(7).length, 1, '最近摘要可读')

  v.saveGeneratedThoughts('2026-11-08', [{ text: '今天想安静一点', mood: 'moody' }, { text: '他累了我也少说话', mood: 'sweet' }])
  eq(v.takeGeneratedThoughts('2026-11-08').length, 2, '生成心事可读')

  const atoms = v.listAtoms({ status: 'active', limit: 50 })
  truthy(atoms.length >= 1, '画像写入不破坏原子记忆')
  if (atoms[0]) {
    const del = v.deleteAtom(atoms[0].id)
    truthy(del.ok, '删除单条成功')
    truthy(!v.listAtoms({ status: 'active', limit: 50 }).some((x) => x.id === atoms[0].id), '删除后不在 active 列表')
  }

  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n4. 接线（记忆要真的被用）')
{
  const B = await import(pathToFileURL(join(root, 'lib', 'pet-brain.mjs')).href)
  const sys = B.buildSystem({ name: '小鱼', desc: '', chat_style: '' }, {
    memoryBrief: '- 偏好：主人喜欢早上写代码',
  })
  truthy(sys.includes('【你记得的') && sys.includes('主人喜欢早上写代码'), 'buildSystem 把记忆卡拼进 system')

  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  truthy(/createMemory(Store|Vault)\(/.test(idx), 'index.js 创建了记忆库')
  /* ⭐ 2026-11-08 P2：注入从「recall 全文卡」改成「极简索引」。
   *   理由：每轮注入 600–1000 字符 = 每轮烧几百 token，而且模型当背景噪音；
   *   细节改成让她自己调 mem_recall/mem_read。
   *   ⇒ 断言跟着改：要的是"每轮都注入记忆"，不是"注入哪个函数的结果"。 */
  truthy(/vault\.(memRecall|relationshipBrief)\(/.test(idx), '聊天前真的取相关记忆')
  truthy(/memoryBrief:\s*memIndex/.test(idx), '记忆索引传给 buildPersonaSystem')
  truthy(/vault\.recallForActivity\(/.test(idx), '碎碎念真的按场景召回')
  truthy(/vault\.rememberUser\(/.test(idx), '聊天后真的写用户事实')
  truthy(/vault\.consolidateDay\(/.test(idx), '有每日整理接线')
  truthy(/pushChat\(/.test(idx) && /vault\.appendChat\(/.test(idx), '聊天记录走 pushChat + 落盘')
}

console.log('\n5. P2 记忆升级：新类型 / evidence / 印象 / 8 栏 / BM25 / 核对 / 周整理')
{
  /* ── 5.1 两种新类型 + evidence 往返 ── */
  eq(M.MEMORY_TYPES.includes('self'), true, 'MEMORY_TYPES 含 self（她怎么看自己）')
  eq(M.MEMORY_TYPES.includes('resonance'), true, 'MEMORY_TYPES 含 resonance（留下的意义）')
  const n1 = M.normalizeAtom({ text: '她觉得自己有点笨', type: 'self', evidence: '主人说"你是不是傻"' })
  eq(n1.type, 'self', 'normalizeAtom 保留 self 类型')
  eq(n1.evidence, '主人说"你是不是傻"', 'normalizeAtom 保留 evidence')
  eq(n1.privacy, 'normal', 'privacy 默认 normal')
  const roundTrip = M.normalizeAtom(JSON.parse(JSON.stringify(n1)))
  eq(roundTrip.evidence, n1.evidence, 'evidence 序列化往返不丢')
  eq(roundTrip.type, 'self', 'self 类型序列化往返不丢')
  eq(M.normalizeAtom({ text: 'x', type: 'resonance' }).type, 'resonance', 'resonance 类型被接受')
  eq(M.normalizeAtom({ text: 'x', privacy: 'secret' }).privacy, 'secret', 'privacy 三档可设')
  eq(M.normalizeAtom({ text: 'x', privacy: '乱写' }).privacy, 'normal', '非法 privacy 退回 normal')
  eq(M.normalizeAtom({ text: 'x', pinned: true }).pinned, true, 'pinned 往返保留')

  /* ── 5.2 空库 / 空 atoms 的印象 ── */
  eq(M.buildImpression([]), '', '空记忆 → 印象是空串')
  eq(M.buildImpression([{ id: 'x', type: 'event', text: '', status: 'active' }]), '', '没有正文 → 印象是空串')
  const impAtoms = [
    { id: '1', type: 'relationship', text: '主人养了一只橘猫叫豆豆', status: 'active', importance: 0.9, createdAt: 1000 },
    { id: '2', type: 'self', text: '她觉得自己有点笨', status: 'active', importance: 0.8, createdAt: 1000 },
    { id: '3', type: 'preference', text: '主人喜欢晚上写代码', status: 'active', importance: 0.8, createdAt: 1000 },
    { id: '4', type: 'fact', text: '主人住在杭州', status: 'active', importance: 0.7, createdAt: 1000 },
    { id: '5', type: 'event', text: '今天天气不错', status: 'active', importance: 0.3, createdAt: 1000 },
    { id: '6', type: 'preference', text: '主人喜欢晚上写代码', status: 'active', importance: 0.8, createdAt: 1000 },
  ]
  const imp = M.buildImpression(impAtoms, { now: 2000 })
  truthy(imp.length > 0, '有记忆 → 印象不为空')
  truthy(imp.length <= 150, `印象 ≤150 字（实际 ${imp.length}）`)
  truthy(!/^[-*·\d]/.test(imp), '印象不是列表（开头不是符号/序号）')
  truthy((imp.match(/。/g) || []).length <= 1, '印象是一句话（≤1 个句号）')
  truthy(!/主人喜欢晚上写代码，.*主人喜欢晚上写代码/.test(imp), '印象里没有重复的句子')
  truthy(!imp.includes('今天天气不错') || imp.indexOf('养了一只橘猫') < imp.indexOf('今天天气不错'),
    '关系/自我/偏好排在纯事件前面')
  /* 只有事件也应该能出印象（不能返回空） */
  truthy(M.buildImpression([{ id: 'e', type: 'event', text: '今天修好了插件', status: 'active', importance: 0.5, createdAt: 1000 }], { now: 2000 }).length > 0,
    '只有事件时印象也能生成')

  /* ── 5.3 profileFields 抽 city / job / 其余 6 栏 ── */
  const pf = M.profileFieldsFromAtoms([
    { id: '1', type: 'fact', text: '我住在杭州', status: 'active', createdAt: 1 },
    { id: '2', type: 'fact', text: '我是一名程序员', status: 'active', createdAt: 2 },
    { id: '3', type: 'fact', text: '我经常熬夜到两点', status: 'active', createdAt: 3 },
    { id: '4', type: 'preference', text: '我喜欢喝咖啡', status: 'active', createdAt: 4 },
    { id: '5', type: 'preference', text: '我讨厌香菜', status: 'active', createdAt: 5 },
    { id: '6', type: 'relationship', text: '我养了一只橘猫', status: 'active', createdAt: 6 },
    { id: '7', type: 'fact', text: '我在做桌宠项目', status: 'active', createdAt: 7 },
  ], { owner: { call: '小明' } })
  eq(pf.city, '杭州', 'profileFields.city 从「我住在杭州」抽出')
  eq(pf.job, '程序员', 'profileFields.job 从「我是一名程序员」抽出')
  eq(pf.address, '小明', 'profileFields.address = owner.call')
  truthy(/熬夜/.test(pf.schedule), 'profileFields.schedule 抓到作息')
  truthy(pf.hobbies.some((x) => /咖啡/.test(x)), 'profileFields.hobbies 收了爱好')
  truthy(!pf.hobbies.some((x) => /香菜/.test(x)), '忌讳不会混进爱好')
  truthy(pf.taboos.some((x) => /香菜/.test(x)), 'profileFields.taboos 收了忌讳')
  truthy(pf.importantPeople.length >= 1, 'profileFields.importantPeople 收了关系')
  truthy(pf.projects.some((x) => /桌宠/.test(x)), 'profileFields.projects 收了在做的事')
  eq(Object.keys(pf).length, 8, 'profileFields 正好 8 栏')

  /* ── 5.4 新类型能落盘、能召回、默认 profile 不再写死主人 ── */
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mv-p2-'))
  const v = M.createMemoryVault({ stateDir: dir, log: () => { } })
  eq(v.exportProfile().json.owner, { name: '', call: '' }, 'defaultProfile 的 owner 不再写死「主人」')
  eq(Object.keys(v.exportProfile().json.profileFields).length, 8, 'defaultProfile 带 8 栏 profileFields')
  eq(v.exportProfile().json.impression, '', '空库 impression 是空串')
  const rs = v.remember({ text: '她觉得自己有点笨', type: 'self', source: 'user', evidence: '主人说"你是不是傻"' })
  truthy(rs.ok && rs.atom.type === 'self', 'self 类型能写入')
  const rr = v.remember({ text: '那件事让她明白要早点睡', type: 'resonance', source: 'user', importance: 0.8 })
  truthy(rr.ok && rr.atom.type === 'resonance', 'resonance 类型能写入')
  eq(v.listAtoms({ status: 'active', limit: 20 }).filter((x) => x.type === 'self' || x.type === 'resonance').length, 2,
    '两种新类型都留在 active 里（没被互相顶掉）')
  truthy(v.recall('笨', { topK: 5 }).items.some((x) => x.type === 'self'), 'self 能被召回')
  truthy(v.recall('早点睡', { topK: 5 }).items.some((x) => x.type === 'resonance'), 'resonance 能被召回')
  eq(v.state().self, 1, 'state().self 计数')
  eq(v.state().resonance, 1, 'state().resonance 计数')
  eq(v.state().impression, v.exportProfile().json.impression, 'state().impression 跟 profile 一致')

  /* ── 5.5 BM25：字面不同也能召回 ── */
  const dirB = mkdtempSync(join(tmpdir(), 'deskpet-mv-bm25-'))
  const vb = M.createMemoryVault({ stateDir: dirB, log: () => { } })
  vb.remember({ text: '主人喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.8 })
  vb.remember({ text: '主人作息很乱，经常熬夜到两点', type: 'fact', source: 'user', importance: 0.7 })
  vb.remember({ text: '主人养了一只橘猫', type: 'relationship', source: 'user', importance: 0.8 })
  truthy(vb.recall('写代码', { topK: 5 }).items.some((x) => x.text.includes('写代码')), 'BM25：query「写代码」召回「晚上写代码」')
  truthy(vb.recall('作息', { topK: 5 }).items.some((x) => x.text.includes('作息')), 'BM25：query「作息」召回「作息很乱」')
  truthy(vb.recall('熬夜', { topK: 5 }).items.some((x) => x.text.includes('熬夜')), 'BM25：query「熬夜」召回「经常熬夜」')
  truthy(vb.recall('晚上写代码', { topK: 5 }).items.some((x) => x.text.includes('写代码')), 'BM25：整句也能召回')
  eq(vb.recall('量子力学', { topK: 5 }).items.length, 0, 'BM25 不把无关记忆拉进来（分数为 0 不进）')
  const bm = M.bm25Score('写代码', vb.listAtoms({ status: 'active', limit: 50 }))
  truthy(Array.isArray(bm) && bm.length >= 1 && bm[0].id && typeof bm[0].score === 'number', 'bm25Score 可单独调用并返回 {id,score}')
  truthy(M.segmentText('我喜欢晚上写代码').includes('代码'), 'segmentText 用 Intl.Segmenter 切出「代码」')
  const fused = M.fuseRrf([{ id: 'a', score: 1 }, { id: 'b', score: 0.5 }], [{ id: 'b', score: 2 }])
  truthy(fused.get('b') >= fused.get('a'), 'RRF：两路都命中的 id 融合分不低于只命中一路的')
  truthy(fused.get('a') <= 1 && fused.get('b') <= 1, 'RRF 归一到 0~1')
  /* recall 结果字段契约 */
  const it0 = vb.recall('写代码', { topK: 3 }).items[0]
  truthy(it0 && it0.id && it0.type && it0.text, 'recall items 带 id/type/text')
  truthy(typeof it0.score === 'number', 'recall items 带 score')
  truthy('evidence' in it0, 'recall items 带 evidence')
  truthy(typeof it0.importance === 'number', 'recall items 带 importance')
  truthy(vb.recall('写代码', { topK: 3 }).text.length > 0, 'recall 仍返回 text（formatMemoryCard 兼容）')

  /* ── 5.6 memoryReview / markReviewed ── */
  const dirR = mkdtempSync(join(tmpdir(), 'deskpet-mv-review-'))
  const vr = M.createMemoryVault({ stateDir: dirR, log: () => { } })
  vr.remember({ text: '我养了一只橘猫', type: 'relationship', source: 'user', evidence: '主人发的照片' })
  vr.remember({ text: '下次记得备份项目', type: 'commitment', source: 'user' })
  vr.remember({ text: '主人不喜欢被催', type: 'preference', source: 'user', privacy: 'private' })
  vr.remember({ text: '今天天气不错', type: 'event', source: 'user' })
  vr.remember({ text: '我喜欢猫', type: 'preference', source: 'user' })
  const rev = vr.memoryReview()
  truthy(rev.ok === true, 'memoryReview 返回 ok')
  eq(rev.day, M.dayKey(Date.now()), 'memoryReview 默认今天')
  eq(rev.items.length, 3, 'memoryReview 只挑关系/承诺/私密三类（普通偏好和事件不收）')
  truthy(rev.items.every((x) => ['关系类', '承诺类', '私密'].includes(x.reason)), 'memoryReview 的 reason 是中文三类')
  truthy(rev.items.every((x) => x.id && x.text), 'memoryReview items 带 id/text')
  truthy(rev.items.some((x) => x.evidence === '主人发的照片'), 'memoryReview items 带 evidence')
  truthy(rev.items.length <= 10, 'memoryReview 最多 10 条')
  eq(vr.state().pendingReview, 3, 'state().pendingReview 跟 memoryReview 口径一致')
  const revIds = rev.items.map((x) => x.id)
  const mr = vr.markReviewed(revIds)
  truthy(mr.ok === true && mr.count === 3, 'markReviewed 返回 {ok,count}')
  eq(vr.state().pendingReview, 0, '核对后 pendingReview 归零')
  eq(vr.listAtoms({ status: 'active', limit: 20 }).filter((x) => x.reviewedAt).length, 3, 'markReviewed 写上 reviewedAt')
  eq(vr.listAtoms({ status: 'active', limit: 20 }).length, 5, 'markReviewed 不改 status（5 条仍 active）')
  eq(vr.memoryReview().items.length, 0, '核对过的不再重复问')
  eq(vr.markReviewed([]).count, 0, 'markReviewed([]) 安全返回 0')
  eq(vr.markReviewed('nope').count, 0, 'markReviewed 不存在的 id 安全返回 0')
  eq(vr.memoryReview('2020-01-01').items.length, 0, 'memoryReview 指定没记忆的日期返回空')

  /* ── 5.7 weeklyConsolidate ── */
  const dirW = mkdtempSync(join(tmpdir(), 'deskpet-mv-weekly-'))
  const vw = M.createMemoryVault({ stateDir: dirW, log: () => { } })
  const oldAt = Date.now() - 40 * 86400000
  for (let i = 0; i < 10; i++) {
    vw.remember({ text: `老事件${i}号，${'甲乙丙丁戊己庚辛壬癸'[i]}那天的事`, type: 'event', source: 'diary', importance: 0.1 + i * 0.05, at: oldAt })
  }
  vw.remember({ text: '我养了一只橘猫', type: 'relationship', source: 'user', at: oldAt })
  vw.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user', at: oldAt })
  vw.remember({ text: '下次记得备份', type: 'commitment', source: 'user', at: oldAt })
  vw.remember({ text: '她觉得自己有点笨', type: 'self', source: 'user', at: oldAt })
  vw.remember({ text: '那件事让她明白要早点睡', type: 'resonance', source: 'user', at: oldAt })
  vw.remember({ text: '主人住在杭州', type: 'fact', source: 'user', at: oldAt })
  vw.remember({ text: '今天刚发生的新事件', type: 'event', source: 'diary', importance: 0.9 })
  const wc = vw.weeklyConsolidate()
  truthy(wc.ok === true && typeof wc.touched === 'number' && typeof wc.kept === 'number', 'weeklyConsolidate 返回 {ok,touched,kept}')
  truthy(wc.touched > 0, 'weeklyConsolidate 确实裁掉了老 event')
  const wAll = vw.listAtoms({ status: 'all', limit: 100 })
  truthy(['relationship', 'preference', 'commitment', 'self', 'resonance', 'fact']
    .every((tp) => wAll.filter((x) => x.type === tp && x.status === 'active').length === 1),
  'weeklyConsolidate 不动 关系/偏好/约定/self/resonance/fact')
  truthy(wAll.some((x) => x.text.includes('今天刚发生') && x.status === 'active'), 'weeklyConsolidate 不动 30 天内的新 event')
  truthy(wAll.filter((x) => x.status === 'superseded').every((x) => x.supersededBy === 'weekly'), '被裁的标 supersededBy=weekly')
  eq(wAll.filter((x) => x.type === 'event' && x.status === 'active').length, 7, '老 event 保留前 60%（6 条）＋新 event（1 条）')
  /* dryRun 只是"预演"：会算出会裁几条，但一条都不改。
   * ⚠️ 不能断言 touched===0 —— 剩下的 6 条老 event 仍然超过 30 天，
   *   预演当然还能算出"还能再裁 2 条"。要断言的是**数据没变**。 */
  const beforeDry = JSON.stringify(vw.listAtoms({ status: 'all', limit: 100 }))
  const dry = vw.weeklyConsolidate({ dryRun: true })
  const afterDry = JSON.stringify(vw.listAtoms({ status: 'all', limit: 100 }))
  truthy(dry.ok === true && typeof dry.touched === 'number', 'dryRun 返回预演数字')
  eq(afterDry, beforeDry, 'dryRun 一条数据都不改')

  /* ── 5.8 exportAll ── */
  const ex = vw.exportAll()
  truthy(ex.ok === true, 'exportAll 返回 ok')
  eq(ex.schema, M.MEMORY_SCHEMA, 'exportAll 带 schema')
  truthy(typeof ex.exportedAt === 'number' && ex.exportedAt > 0, 'exportAll 带 exportedAt')
  truthy(Array.isArray(ex.atoms) && ex.atoms.length === vw.state().atoms, 'exportAll 的 atoms 是全量（含 superseded）')
  truthy(ex.profile && typeof ex.profile === 'object', 'exportAll 带 profile')
  truthy(Object.keys(ex.profile.profileFields || {}).length === 8, 'exportAll 的 profile 含 8 栏')

  /* ── 5.9 性能：2000 条 recall < 50ms ── */
  const dirP = mkdtempSync(join(tmpdir(), 'deskpet-mv-perf-'))
  const vp = M.createMemoryVault({ stateDir: dirP, log: () => { } })
  const pool = ['写代码', '熬夜', '作息', '咖啡', '猫', '地铁', '火锅', '游戏', '耳机', '加班', '下雨', '阳台', '快递', '项目', '修bug']
  for (let i = 0; i < 2000; i++) {
    vp.remember({
      text: `记忆第${i}号：${pool[i % pool.length]}和${pool[(i * 7) % pool.length]}的事`,
      type: 'event', source: 'diary', importance: 0.3 + (i % 10) * 0.05,
    })
  }
  eq(vp.state().active, 2000, '造出 2000 条 active')
  const times = []
  for (const q of ['写代码', '熬夜', '作息', '咖啡和地铁', '修bug', '晚上写代码']) {
    const t0 = performance.now()
    vp.recall(q, { topK: 6 })
    times.push(performance.now() - t0)
  }
  const worst = Math.max(...times)
  const avg = times.reduce((a, b) => a + b, 0) / times.length
  console.log(`     2000 条 recall：最慢 ${worst.toFixed(2)}ms / 平均 ${avg.toFixed(2)}ms（目标 <20ms，断言 <50ms）`)
  truthy(worst < 50, `2000 条单次 recall < 50ms（实测最慢 ${worst.toFixed(2)}ms）`)
  truthy(vp.recall('写代码', { topK: 6 }).items.length > 0, '2000 条时仍能召回')

  for (const d of [dir, dirB, dirR, dirW, dirP]) {
    try { rmSync(d, { recursive: true, force: true }) } catch { }
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 记忆库没守住。'); process.exit(1) }
console.log('长期记忆库全过 ✅')
process.exit(0)
