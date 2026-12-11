/**
 * 双桌宠名册离线单测（临时目录 + 假形象库/语音库，不启进程）。
 * 跑法：node tools/pet-cast-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { normalizeCast, createCast, defaultCast, defaultBindings, CAST_SCHEMA } from '../lib/pet-cast.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => c ? ok(m) : bad(m)

const SKINS = [{ id: 'builtin' }, { id: 'infp-xiaoyu' }, { id: 'entp-xiaoyu' }]
const VOICES = [
  { id: 'default', voice: 'zh-CN-XiaoyiNeural', provider: 'edge', pitch: '+0Hz', rate: '+0%' },
  { id: 'soft', voice: 'zh-CN-XiaoxiaoNeural', provider: 'edge', pitch: '+8Hz', rate: '-5%' },
  { id: 'loud', voice: 'zh-CN-YunyangNeural', provider: 'edge', pitch: '-4Hz', rate: '+6%' },
]

console.log('名册：配置归一化')
const d = defaultCast()
assert(d.schema === CAST_SCHEMA && d.crosstalk.style === 'solo', '默认名册是脱口秀（单口）')
assert(d.cast.main.persona === '' && d.cast.partner.persona === 'entp', '主宠跟主配置人格，搭档默认 ENTP')
assert(normalizeCast(null).partnerMode === 'performance', '空配置回默认（默认不突然多一只桌宠）')
assert(defaultBindings().mode === 'global' && defaultBindings().defaultSkinId === '', '绑定表默认全局 + 空默认卡')
const n = normalizeCast({
  partnerMode: 'performance',
  cast: {
    main: { skinId: 'infp-xiaoyu', persona: 'esfp', voiceId: 'soft' },
    partner: { skinId: '../evil', persona: 'hacker', voiceId: 'nope' },
  },
  crosstalk: { style: 'duo', roleVoices: { dou: 'loud', peng: 'nope', talk: 'soft' } },
}, { skins: SKINS, voices: VOICES })
assert(n.partnerMode === 'performance' && n.crosstalk.style === 'duo', '合法枚举保留')
assert(n.cast.main.skinId === 'infp-xiaoyu' && n.cast.main.voiceId === 'soft', '合法形象/语音保留')
assert(n.cast.partner.skinId === '' && n.cast.partner.voiceId === '', '不存在的形象/语音被清空')
assert(n.cast.partner.persona === 'entp' && n.cast.main.persona === 'esfp', '非法人格回默认 / 合法人格保留')
assert(n.bindings.roles.dou.voiceId === 'loud' && n.bindings.roles.peng.voiceId === '' && n.bindings.roles.talk.voiceId === 'soft', '旧角色语音迁移到统一角色表，只留存在的档案')

console.log('名册：解析每只桌宠')
const tmp = mkdtempSync(join(tmpdir(), 'pet-cast-test-'))
const stateDir = join(tmp, 'state')
mkdirSync(stateDir, { recursive: true })
const skins = {
  list: () => SKINS,
  effectiveSkinId: (p) => (p === 'entp' ? 'entp-xiaoyu' : 'infp-xiaoyu'),
  voiceIdFor: () => 'default',
}
const voices = {
  list: () => VOICES,
  get: (id) => VOICES.find((v) => v.id === id) || null,
}
try {
  const cast = createCast({ stateDir, skins, voices })
  const main = cast.resolve('main', { persona: 'infp' })
  assert(main.instance === 'main' && main.persona === 'infp', '主宠跟主配置人格')
  assert(main.skinId === 'infp-xiaoyu', '主宠形象按人格解析')
  const partner = cast.resolve('partner', { persona: 'infp' })
  assert(partner.instance === 'partner' && partner.persona === 'entp', '搭档用自己的人格（不跟主宠串）')
  assert(partner.skinId === 'entp-xiaoyu', '搭档形象独立解析')
  assert(main.voiceId === 'default' && main.voiceProfile.voice === 'zh-CN-XiaoyiNeural', '语音档案解析出来（带音色/音调/语速）')

  console.log('名册：显式绑定 / 角色绑定 / 显隐偏好')
  cast.write({
    cast: { main: { skinId: 'entp-xiaoyu', voiceId: 'soft' } },
    crosstalk: { style: 'duo', roleVoices: { dou: 'loud', peng: '' } },
  })
  const m2 = cast.resolve('main', { persona: 'infp' })
  assert(m2.skinId === 'entp-xiaoyu', '旧版显式形象迁移后仍能解析到')
  assert(m2.voiceId === 'default', '非表演状态走形象/人格语音，不拿角色语音顶替')
  const p2 = cast.resolve('partner', { persona: 'infp' })
  assert(p2.voiceId === 'default', '搭档没显式绑定 → 回落到形象/人格/全局')

  const m3 = cast.resolve('main', { persona: 'infp', performing: true })
  assert(m3.voiceId === 'loud', '双口表演时逗哏用 dou 角色语音')
  cast.write({ crosstalk: { style: 'solo', roleVoices: { talk: 'soft' } } })
  const m4 = cast.resolve('main', { persona: 'infp', performing: true })
  assert(m4.voiceId === 'soft', '脱口秀表演时用 talk 角色语音（一只小鱼一个声音）')
  assert(cast.read().crosstalk.style === 'solo', '风格改成脱口秀已落盘')

  console.log('形象卡：统一绑定表解析')
  const castB = createCast({ stateDir: join(tmp, 'state-bindings'), skins, voices })
  castB.write({
    crosstalk: { style: 'duo' },
    bindings: {
      mode: 'custom',
      defaultSkinId: 'infp-xiaoyu',
      personas: { entp: 'entp-xiaoyu' },
      roles: { dou: 'entp-xiaoyu', peng: 'infp-xiaoyu', talk: 'infp-xiaoyu' },
    },
  })
  assert(castB.read().bindings.mode === 'custom', '自定义绑定模式落盘')
  assert(castB.resolve('main', { persona: 'infp' }).skinId === 'infp-xiaoyu', '人格没单独选 → 用默认卡')
  assert(castB.resolve('main', { persona: 'entp' }).skinId === 'entp-xiaoyu', '人格单独选 → 用该人格卡')
  assert(castB.resolve('main', { persona: 'infp', performing: true }).skinId === 'entp-xiaoyu', '双口表演中 → 逗哏卡')
  assert(castB.resolve('partner', { persona: 'entp', performing: true }).skinId === 'infp-xiaoyu', '双口表演中 → 捧哏卡')
  castB.write({ crosstalk: { style: 'solo' } })
  assert(castB.resolve('main', { persona: 'entp', performing: true }).skinId === 'infp-xiaoyu', '脱口秀 → 脱口秀卡')
  castB.write({ bindings: { mode: 'global', defaultSkinId: 'builtin' } })
  assert(castB.resolve('main', { persona: 'entp' }).skinId === 'builtin', '全局模式 → 所有模式都用默认卡')
  castB.write({ bindings: { mode: 'custom', defaultSkinId: 'ghost', personas: { infp: 'ghost' } } })
  assert(castB.read().bindings.defaultSkinId === '' && castB.read().bindings.personas.infp === '', '不存在/已删除的卡被清空，不写坏绑定')
  castB.write({ bindings: { mode: 'custom', defaultSkinId: 'infp-xiaoyu' } })
  assert(castB.resolve('main', { persona: 'infp' }).skinId === 'infp-xiaoyu', '清空后的回退默认卡')
  castB.write({ bindings: { roles: { dou: { skinId: 'entp-xiaoyu', voiceId: 'soft' } } } })
  const roleObj = castB.read().bindings.roles.dou
  assert(roleObj.skinId === 'entp-xiaoyu' && roleObj.voiceId === 'soft', '角色行同时保存形象和声音（不再分两套）')

  assert(cast.partnerVisible() === false, '默认「仅表演时」：平时只有一只')
  cast.write({ partnerMode: 'always' })
  assert(cast.partnerVisible() === true, '常驻模式：平时两只都显示')
  cast.write({ partnerMode: 'performance' })
  assert(cast.partnerVisible(false) === false, '仅表演模式：平时不显示第二只')
  assert(cast.partnerVisible(true) === false, '仅表演模式 + 脱口秀：仍不显示第二只')
  cast.write({ crosstalk: { style: 'duo' } })
  assert(cast.partnerVisible(true) === true, '仅表演模式 + 双口相声表演中：显示第二只')

  assert(existsSync(join(stateDir, 'pet-instances.json')), '名册写在状态目录')
  const cast2 = createCast({ stateDir, skins, voices })
  assert(cast2.read().partnerMode === 'performance', '重开实例后名册还在')
  writeFileSync(join(stateDir, 'pet-instances.json'), '{ broken')
  assert(cast2.read().partnerMode === 'performance', '名册文件坏了回默认，不崩')

  console.log('双口轮流闸：两只队列交替放行（行为级）')
  /* 与 index.js 的 crosstalkGate 同一套判据：拍子 t 只有前 t 拍都 ack 才放行。
   * 这里直接驱动 lib/pet-speech 的 next(gate)，验证真排队行为而不是只看代码长啥样。 */
  const { createSpeechQueue } = await import('../lib/pet-speech.mjs')
  const qMain = createSpeechQueue(), qPartner = createSpeechQueue()
  let acked = 0
  const gate = (item) => {
    if (!item || !item.meta || !item.meta.crosstalk) return true
    const t = Number(item.meta.turn)
    return !Number.isFinite(t) || t <= acked
  }
  const beats = [
    { role: 'main', text: '逗1' }, { role: 'partner', text: '捧1' },
    { role: 'main', text: '逗2' }, { role: 'partner', text: '捧2' },
  ]
  beats.forEach((b, i) => {
    const item = { kind: 'crosstalk', text: b.text, segments: [{ role: b.role, text: b.text }], meta: { crosstalk: true, turn: i } }
    ;(b.role === 'partner' ? qPartner : qMain).enqueue(item)
  })
  const r0m = qMain.next(gate), r0p = qPartner.next(gate)
  assert(r0m.item && r0m.item.text === '逗1', '第 0 拍（逗哏）立刻放行')
  assert(r0p.item === null && r0p.waiting === true, '第 1 拍（捧哏）没轮到 → 搭档窗口空手而回')
  qMain.ack(r0m.item.id); acked++
  const r1p = qPartner.next(gate)
  assert(r1p.item && r1p.item.text === '捧1', '逗1 播完 ack 后，捧1 才放行')
  const r1mBlocked = qMain.next(gate)
  assert(r1mBlocked.item === null, '逗2 还没轮到（捧1 没播完）')
  qPartner.ack(r1p.item.id); acked++
  const r2m = qMain.next(gate)
  assert(r2m.item && r2m.item.text === '逗2', '捧1 播完后逗2 放行')
  qMain.ack(r2m.item.id); acked++
  const r3p = qPartner.next(gate)
  assert(r3p.item && r3p.item.text === '捧2', '最后一拍捧2 放行')
  qPartner.ack(r3p.item.id); acked++
  assert(acked === 4 && qMain.state().queued === 0 && qPartner.state().queued === 0, '四拍全部播完，两只队列都清空')

  console.log('播报上限挤压不丢相声拍（B37）')
  const q3 = createSpeechQueue()
  for (let i = 0; i < 25; i++) q3.enqueue({ kind: 'chat', text: '聊' + i, priority: 50 })
  for (let t = 0; t < 5; t++) {
    q3.enqueue({ kind: 'crosstalk', text: '拍' + t, priority: 40, meta: { crosstalk: true, turn: t } })
  }
  let kept = 0, drained = 0
  for (;;) {
    const r = q3.next()
    if (!r.item) break
    drained++
    if (r.item.kind === 'crosstalk') kept++
  }
  assert(kept === 5, '上限挤压后 5 个相声拍全都在（B37）')
  /* ⭐ 2026-11-16：语音队列加了**深度闸**（queued 最多 6 条，防"几分钟前的旧闻"）。
   *   所以这里不再是 20 条，而是 6 条 —— 5 个相声拍 + 1 条普通聊天。
   *   ⚠️ 关键语义没变：**相声拍一条都不许丢**（kept === 5 那条才是 B37 的本体）。 */
  assert(drained === 6, '深度闸生效：队列压到 6 条（5 拍相声 + 1 条普通）')
  assert(kept === 5, '深度闸不会为了压长度丢掉相声拍（B37 语义保住）')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
