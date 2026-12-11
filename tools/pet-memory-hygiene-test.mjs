/**
 * tools/pet-memory-hygiene-test.mjs —— 记忆卫生 P0~P5
 * ============================================================================
 * 2026-11-21 主人：「为什么会说『某市那边今天还顺利吗？』这种胡话」
 *
 * 真因（已用现场数据确认）：
 *   ① memSave 旧版把 why/where 拼进正文：
 *      「主人所在地是某市（Guizhou / Guiyang）（因为以后查天气…；在帮主人查天气时）」
 *   ② 碎碎念把 fact 当话题，模型把地点编成问句
 *   ③ 过滤器只挡天气词，不挡问句/地名/「那边」
 *   ④ 提问「我有几个窗口呀」被当成 fact 记下来
 *
 * 这个测试守：
 *   P1 正文只存 what（why/where 进 contextDetail）
 *   P2 问句/数量句不进记忆
 *   P3 fact 不进碎碎念/点击池
 *   P4 现编台词挡问句/地名/城市名/数字/那边这边/复述
 *   P5 结构化城市字段能从「主人所在地：某市」抽出来
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const V = await import(pathToFileURL(join(root, 'lib', 'pet-memory-vault.mjs')).href)
const M = await import(pathToFileURL(join(root, 'lib', 'pet-dynamic-lines.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-memhyg-'))
  const v = V.createMemoryVault({ stateDir: dir, log: () => { }, now: () => Date.now() })
  return { dir, v }
}

const persona = JSON.parse((await import('node:fs')).readFileSync(join(root, 'personas', 'infp.json'), 'utf8'))
const T0 = new Date('2026-11-21T13:30:00+08:00').getTime()

console.log('记忆卫生（某市胡话 / 问句记忆 / fact 碎碎念）\n')

/* ── P1：memSave 正文只存 what ── */
console.log('P1 memSave：正文只存事实，元信息进 contextDetail')
{
  const { dir, v } = mk()
  const saved = v.memSave({ what: '主人所在地是某市', why: '以后查天气可以直接用', where: '在帮主人查天气时', type: 'fact' })
  check(saved.ok === true, 'memSave 成功')
  check(saved.atom.text === '主人所在地是某市', '正文只有 what（没有「因为/在帮」括号）')
  check(!/因为|在帮|以后/.test(saved.atom.text), '正文里没有四段式元信息')
  check(/因为以后查天气可以直接用/.test(saved.atom.contextDetail || '') && /在帮主人查天气时/.test(saved.atom.contextDetail || ''), 'why/where 保存在 contextDetail（可追溯，不进正文）')
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

/* ── P2：问句/数量句不进记忆 ── */
console.log('\nP2 问句不是事实')
{
  const { dir, v } = mk()
  check(V.isQuestionLike('我有几个窗口呀') === true, 'isQuestionLike 认出「我有几个窗口呀」')
  check(V.isQuestionLike('你记得我喜欢什么吗') === true, 'isQuestionLike 认出「你记得…吗」')
  check(V.isQuestionLike('我喜欢晚上写代码') === false, '正常偏好不会被误判成问句')
  const junk = v.rememberUser('我有几个窗口呀')
  check(junk.length === 0, 'rememberUser 拒绝「我有几个窗口呀」')
  const asked = v.rememberUser('你记得我喜欢什么吗')
  check(asked.length === 0, 'rememberUser 拒绝「你记得…吗」')
  const home = v.rememberUser('我住在杭州')
  check(home.length === 1 && home[0].ok === true && home[0].atom?.type === 'fact' && /杭州/.test(home[0].atom?.text || ''), '正常事实照常记（我住在杭州）')
  const direct = v.memSave({ what: '我有几个窗口呀', type: 'fact' })
  check(direct.ok === false && direct.error === 'question-not-fact', 'memSave 也拒绝问句（error=question-not-fact）')
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

/* ── P3：fact 不进碎碎念/点击池 ── */
console.log('\nP3 fact 不再当碎碎念素材')
{
  const atoms = [
    { id: 'f1', type: 'fact', text: '主人所在地是某市', status: 'active', importance: 0.9, createdAt: 1 },
    { id: 'f2', type: 'fact', text: '我有几个窗口呀', status: 'active', importance: 0.9, createdAt: 2 },
    { id: 'p1', type: 'preference', text: '我喜欢晚上写代码', status: 'active', importance: 0.8, createdAt: 3 },
  ]
  const r = M.buildDynamicLines({ persona, atoms, now: T0, profileFields: { city: '某市' } })
  const all = r.click.concat(r.idle).join('｜')
  check(!/某市/.test(all), '地点 fact 不出现在点击/碎碎念')
  check(!/几个窗口/.test(all), '问句 fact 不出现在点击/碎碎念')
  check(/晚上写代码/.test(all), '正常偏好仍然能进（没把功能堵死）')
  const imp = M.buildDynamicLines({ persona, atoms: [], impression: '你所在地是某市，你喜欢晚上写代码', now: T0, profileFields: { city: '某市' } })
  check(!/某市|所在地/.test(imp.idle.join('｜')), '整体印象里的地点句也被过滤')
  check(/晚上写代码/.test(imp.idle.join('｜')), '整体印象里的正常偏好保留')
  /* 人格自带的寒暄「聊得还顺利吗？」是问句，不许进口 */
  check(!/顺利吗/.test(all), '人格池里的「聊得还顺利吗？」被问句闸挡住')
}

/* ── P4：现编台词过滤器 ── */
console.log('\nP4 现编碎碎念：问句/地名/数字/那边全部挡')
{
  const pf = { city: '某市', job: '程序员', address: '主人' }
  check(M.freshLineAllowed('某市那边今天还顺利吗～', { profileFields: pf }) === false, '拒绝「某市那边今天还顺利吗～」')
  check(M.freshLineAllowed('你在某市吗', { profileFields: pf }) === false, '拒绝含城市名的句子')
  check(M.freshLineAllowed('主人今天开会开到几点呢', { profileFields: pf }) === false, '拒绝「几点呢」问句')
  check(M.freshLineAllowed('今天写了 3 小时代码', { profileFields: pf }) === false, '拒绝带数字的句子')
  check(M.freshLineAllowed('我在这边陪着你', { profileFields: pf }) === false, '拒绝「这边」')
  check(M.freshLineAllowed('我就在桌边陪着你呀', { profileFields: pf }) === true, '安全陈述句通过')
  check(M.freshLineAllowed('我真的想你了', { profileFields: pf }) === true, '短陈述句通过')
  const r = M.buildDynamicLines({ persona, atoms: [], freshLines: ['某市那边今天还顺利吗～', '我就在桌边陪着你呀'], now: T0, profileFields: pf })
  check(!/某市|顺利吗/.test(r.idle.join('｜')), 'buildDynamicLines 里现编问句被丢弃')
  check(/桌边陪着你/.test(r.idle.join('｜')), '安全现编句进入 idle')
}

/* ── P5：结构化城市字段 ── */
console.log('\nP5 画像：城市字段')
{
  const pf = V.profileFieldsFromAtoms([
    { id: 'a1', type: 'fact', text: '主人所在地：某市', status: 'active', importance: 0.7 },
  ], {}, T0)
  check(pf.city === '某市', `「主人所在地：某市」→ city=${pf.city}`)
}

/* ── P5b：老的四段式脏句子清掉后是干净事实 ── */
console.log('\nP5b 历史脏数据可清洗')
{
  const dirty = '主人所在地是某市（Guizhou / Guiyang）（因为以后查天气可以直接用某市，不用每次都重新定位；在帮主人查天气时）'
  const clean = V.cleanMemoryWhat(dirty)
  check(!/因为|在帮|以后查天气/.test(clean), 'cleanMemoryWhat 去掉四段式括号：' + clean)
  check(/某市/.test(clean), '城市信息保留')
}

/* ── P4b：后端现编 prompt/过滤器接线 ── */
console.log('\nP4b 后端接线')
{
  const idx = (await import('node:fs')).readFileSync(join(root, 'index.js'), 'utf8')
  check(/必须是陈述句：句尾不许出现问号/.test(idx), 'prompt 明确「陈述句 / 不许问号」')
  check(/不要出现地名、人名、职业、日期、数字/.test(idx), 'prompt 明确禁止地名/人名/职业/数字')
  check(/freshLineAllowed\(t, \{ profileFields, recent \}\)/.test(idx), '代码硬闸接的是 freshLineAllowed（不只靠 prompt）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('记忆卫生有失败项 —— 别上线。')
  process.exit(1)
}
console.log('记忆卫生全过 ✅')
