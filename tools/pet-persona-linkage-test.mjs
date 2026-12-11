/**
 * tools/pet-persona-linkage-test.mjs —— 人格模式全链路联动（2026-11-20）
 * ============================================================================
 * 守这几件事：
 *   ① 多自定义人格在 cast / skin / studio 里都能被认（不再被写死六个人格挡住）
 *   ② 自定义角色不再继承 INFP 的台词池（弹幕/心事/短评/开场白按 tone 走）
 *   ③ 页面礼物表情 / 聊天兜底 / 首帧人格识别不把 custom-* 打回 infp
 *   ④ 豆包通话开场白按人格说
 *
 * 用法：node tools/pet-persona-linkage-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('人格模式全链路联动\n')

const cast = await import(pathToFileURL(join(root, 'lib', 'pet-cast.mjs')).href)
const skin = await import(pathToFileURL(join(root, 'lib', 'pet-skin.mjs')).href)
const CP = await import(pathToFileURL(join(root, 'lib', 'pet-custom-persona.mjs')).href)
const GREET = await import(pathToFileURL(join(root, 'lib', 'pet-call-greeting.mjs')).href)
const infp = JSON.parse(read('personas/infp.json'))
const entp = JSON.parse(read('personas/entp.json'))
const petjs = read('tools/pet-page/pet.js')

/* ── ① cast：自定义角色能进主/副人格 + 绑定表 ── */
console.log('1. 名册 cast')
{
  const tmp = mkdtempSync(join(tmpdir(), 'pet-cast-link-'))
  try {
    const skins = {
      list: () => [{ id: 's1' }, { id: 's2' }],
      effectiveSkinId: () => 'builtin',
      exists: () => true,
      voiceIdFor: () => '',
      voicePitchFor: () => '',
      voiceRateFor: () => '',
    }
    const voices = { list: () => [], get: () => null }
    const c = cast.createCast({ stateDir: tmp, skins, voices })
    const saved = c.write({
      cast: { main: { persona: 'custom-abc' }, partner: { persona: 'custom-xyz' } },
      bindings: { mode: 'custom', personas: { 'custom-abc': 's1', 'custom-xyz': 's2' } },
    })
    check(saved.cast.main.persona === 'custom-abc', '主宠人格 custom-abc 保留')
    check(saved.cast.partner.persona === 'custom-xyz', '搭档人格 custom-xyz 保留')
    check(saved.bindings.personas['custom-abc'] === 's1', '自定义人格的形象绑定读得回')
    check(saved.bindings.personas['custom-xyz'] === 's2', '第二个自定义人格的绑定也读得回')
    check(c.read().bindings.personas['custom-abc'] === 's1', '重开实例后自定义绑定还在')
    const badSave = c.write({ cast: { main: { persona: '乱写-人格' } } })
    check(badSave.cast.main.persona === '', '非法人格仍然回默认（不认脏值）')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

/* ── ② skin：use/bind/setPrimary/setPersonaVoice/conflicts 认自定义 ── */
console.log('\n2. 形象库 skin')
{
  const tmp = mkdtempSync(join(tmpdir(), 'pet-skin-link-'))
  try {
    const skinsRoot = join(tmp, 'skins')
    for (const id of ['alpha', 'beta']) {
      mkdirSync(join(skinsRoot, id), { recursive: true })
      writeFileSync(join(skinsRoot, id, 'manifest.json'), JSON.stringify({ name: id, psd: 'model.psd' }), 'utf8')
      // 合法 PSD 头（use() 会检查 8BPS）
      writeFileSync(join(skinsRoot, id, 'model.psd'), Buffer.from('8BPS' + '\0'.repeat(40)))
    }
    const s = skin.createSkins({ stateDir: tmp, pluginDir: root, log: () => { } })
    const reg = s.readRegistry()
    reg.skins = {
      alpha: { name: 'Alpha', boundPersonas: [], voiceId: '@persona', actions: [], expressionMode: 'custom' },
      beta: { name: 'Beta', boundPersonas: [], voiceId: '@persona', actions: [], expressionMode: 'custom' },
    }
    reg.current = 'alpha'
    s.writeRegistry(reg)

    check(s.bind('alpha', { personas: ['custom-abc', 'infp'] }).boundPersonas.includes('custom-abc'), '形象可以绑定 custom-abc')
    s.bind('beta', { personas: ['custom-abc'] })
    check(s.candidatesFor('custom-abc').length === 2, '自定义人格能看到两张候选形象')
    check(s.conflicts().some((x) => x.persona === 'custom-abc'), '自定义人格的冲突也能列出来')
    check(s.setPrimary('custom-abc', 'alpha')['custom-abc'] === 'alpha', 'setPrimary 接受 custom-abc')
    check(s.setPersonaVoice('custom-abc', 'voice-x')['custom-abc'] === 'voice-x', 'setPersonaVoice 接受 custom-abc')
    check(s.use('alpha', 'custom-abc') === 'alpha', 'use 接受 custom-abc 作为人格')
    check(s.readRegistry().primaryByPersona['custom-abc'] === 'alpha', 'use 把 custom-abc 的主形象记下来了')
    check(s.readRegistry().personaVoices['custom-abc'] === 'voice-x', '声音绑定落盘了')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

/* ── ③ custom persona 内容池：不继承 INFP 的台词 ── */
console.log('\n3. 自定义角色台词')
{
  const doc = CP.mergeCustomPersona(infp, {
    name: '小刀', tone: 'sharp',
  }, 'custom-abc')
  check(doc.id === 'custom-abc', 'id 保留')
  check(doc.chat_danmaku[0] !== infp.chat_danmaku[0], 'chat_danmaku 不再照抄 INFP')
  check(doc.thoughts[0].text !== infp.thoughts[0].text, 'thoughts 不再照抄 INFP')
  check(doc.danmaku[0] !== infp.danmaku[0], 'danmaku 不再照抄 INFP')
  check(doc.lines.chat_fallback[0] !== infp.lines.chat_fallback[0], 'chat_fallback 不照抄 INFP')
  check(Array.isArray(doc.lines.call_greet) && doc.lines.call_greet.length >= 1, '自定义角色有 call_greet')
  check(!JSON.stringify(doc.danmaku).includes('主人'), '自定义弹幕不硬写「主人」（称呼由角色自己定）')
  check(doc.expressions && doc.expressions[0].name === 'smirk', 'sharp 语气借 ENTP 的表情动作（不是 INFP）')
  check(!('binding' in doc), '人格不再带形象/声音绑定')
  const gentle = CP.mergeCustomPersona(infp, { name: '软软', tone: 'gentle' }, 'custom-soft')
  check(gentle.chat_danmaku[0] !== doc.chat_danmaku[0], '不同 tone 的台词不一样')
}

/* ── ④ 页面源码：礼物表情 / 聊天兜底 / 首帧都认 custom ── */
console.log('\n4. 页面兜底')
{
  check(!/const GIFT_EXPRESSION\s*=/.test(petjs), '静态 GIFT_EXPRESSION 已移除')
  check(/function giftExpressionName\(\)/.test(petjs), '有 giftExpressionName()')
  check(/GIFT_HAPPY_PRIORITY/.test(petjs), '礼物表情有优先级表')
  check(/CHAT_DM_FALLBACK\.neutral/.test(petjs), '弹幕聊天有 neutral 兜底')
  check(/isCustomPersonaId\(j\.persona\)/.test(petjs), '首帧认 custom-*（不会先打回 infp）')
  check(/isCustomPersonaId\(state\.persona\) \? PERSONAS\.custom/.test(petjs), '自定义角色页面兜底走 PERSONAS.custom')
  check(/personaExpressions\(\)\.map/.test(petjs), '礼物表情从当前人格表情表取')
}

/* ── ④b 面板绑定行按真实人格列表 ── */
console.log('\n4b. 面板绑定行')
{
  const client = read('client.js')
  check(/const personaRows = /.test(client), '绑定面板按人格列表生成行（personaRows）')
  check(!/\['infp', 'entp', 'esfp', 'istj', 'estj', 'custom'\]\.map\(\(p\) => h\('div', \{ 'dp-binding-row'/.test(client),
    '绑定面板不再写死六行')
  check(/deleted: true/.test(client) && /已删除人格/.test(client), '已删除人格的旧绑定会显示出来（不悄悄吞掉）')
  check(/actual\.length[\s\S]{0,120}infp', 'entp'/.test(client), '接口还没拉到人格列表时退回内置五个（不空白）')
  check(/personas: \(st && st\.personas\) \|\| \[\]/.test(client), '面板把人格列表传给绑定组件')
}

/* ── ⑤ 通话开场白 ── */
console.log('\n5. 豆包通话开场白')
{
  const infpLine = GREET.callGreetingFor(infp, '豆包', () => 0)
  const entpLine = GREET.callGreetingFor(entp, '豆包', () => 0)
  check(infpLine.startsWith('豆包，') && infpLine.includes('接通'), 'INFP 开场白带对方称呼 + 接通')
  check(entpLine.startsWith('豆包，') && entpLine !== infpLine, 'ENTP 开场白和 INFP 不一样')
  check(entpLine.includes('本鱼') || entpLine.includes('说吧') || entpLine.includes('时间'), 'ENTP 开场白有它的口气')
  const custom = CP.mergeCustomPersona(infp, { name: '小刀', tone: 'sharp' }, 'custom-abc')
  const customLine = GREET.callGreetingFor(custom, '豆包', () => 0)
  check(customLine.includes('接通') || customLine.includes('说吧') || customLine.includes('通了'), '自定义角色开场白按 tone 走')
  const fallback = GREET.callGreetingFor({ speech: { tone: 'dry' }, lines: {} }, '豆包', () => 0)
  check(fallback.includes('通了') || fallback.includes('说'), '没有 call_greet 时按 tone 兜底')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 人格联动还有一处没接上。'); process.exit(1) }
console.log('人格模式全链路联动全过 ✅')
