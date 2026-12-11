/**
 * 桌宠形象库离线单测（全离线：临时目录 + 内存 zip，不碰真状态目录 / 不启宿主）。
 * 跑法：node tools/pet-skin-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deflateRawSync } from 'node:zlib'
import {
  unzip, validateManifest, createSkins, SKIN_SCHEMA, BUILTIN_ID,
  readPsdHeader, DEFAULT_SKIN_ACTIONS,
} from '../lib/pet-skin.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => c ? ok(m) : bad(m)
const throws = (fn, kw, m) => {
  try { fn(); bad(m + '（居然没报错）') } catch (e) {
    String(e && e.message).includes(kw) ? ok(m) : bad(m + '（报错内容不对：' + String(e && e.message) + '）')
  }
}

/** 最小 zip writer（测试用）：支持 store=0 / deflate=8，CRC 填 0（unzip 不校验 CRC）。 */
function makeZip(entries, deflate = false) {
  const locals = [], centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nb = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content)
    const comp = deflate ? deflateRawSync(data) : data
    const method = deflate ? 8 : 0
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(method, 8); lh.writeUInt32LE(0, 14)
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(nb.length, 26)
    locals.push(lh, nb, comp)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(method, 10); ch.writeUInt32LE(0, 16)
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42)
    centrals.push(ch, nb)
    offset += lh.length + nb.length + comp.length
  }
  const cd = Buffer.concat(centrals)
  const eo = Buffer.alloc(22)
  eo.writeUInt32LE(0x06054b50, 0)
  eo.writeUInt16LE(Object.keys(entries).length, 8)
  eo.writeUInt16LE(Object.keys(entries).length, 10)
  eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eo])
}

const manifest = (over = {}) => JSON.stringify({
  schema: SKIN_SCHEMA, id: 'infp-xiaoyu', name: 'INFP 小鱼', author: '主人',
  version: '1.0.0', canvas: 320, layers: ['face', 'eyewhite'],
  preview: 'preview.png', expressions: 'expressions.json', rig: 'rig.json',
  ...over,
})
const pkg = (over = {}) => makeZip({
  'manifest.json': manifest(over),
  'model.psd': Buffer.from('8BPS-FAKE-PSD-DATA'),
  'layers/face.png': Buffer.from('PNG-FACE'),
  'layers/eyewhite.png': Buffer.from('PNG-EYE'),
  'preview.png': Buffer.from('PNG-PREVIEW'),
  'rig.json': '{}',
  'expressions.json': '[]',
  'sfx-pop.wav': Buffer.from('RIFF-POP'),
}, false)

const tmp = mkdtempSync(join(tmpdir(), 'pet-skin-test-'))
const stateDir = join(tmp, 'state')
const pluginDir = join(tmp, 'plugin')
mkdirSync(join(pluginDir, 'assets', 'pet', 'sprite'), { recursive: true })
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'manifest.json'), '{"canvas":320}')
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', '_preview.png'), 'PNG-BUILTIN')
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'preview.png'), 'PNG-CARD')

try {
  console.log('形象库：zip 解包')
  const z1 = unzip(pkg())
  assert(z1.size === 8, 'store 包解出 8 个文件')
  assert(z1.get('model.psd').toString() === '8BPS-FAKE-PSD-DATA', 'PSD 内容完整')
  assert(z1.get('layers/face.png').toString() === 'PNG-FACE', '分层 PNG 内容完整')

  const zd = unzip(makeZip({ 'manifest.json': manifest(), 'model.psd': Buffer.from('PSD') }, true))
  assert(zd.get('manifest.json').toString().includes('infp-xiaoyu'), 'deflate 包也能解开')

  throws(() => unzip(Buffer.from('不是 zip')), '不是有效', '坏包有明确提示，不静默兜底')
  throws(() => unzip(makeZip({ '../evil.png': 'x' })), '不安全', '拒绝 ../ 路径穿越')
  throws(() => unzip(makeZip({ 'C:/evil.png': 'x' })), '不安全', '拒绝盘符绝对路径')
  throws(() => unzip(makeZip({ 'evil.exe': 'x' })), '不支持的文件类型', '拒绝非白名单扩展名')
  throws(() => unzip(pkg(), { maxSingle: 5 }), '包里有文件太大', '单文件解压大小封顶生效')
  throws(() => unzip(pkg(), { maxTotal: 5 }), '包太大', '压缩包体积上限生效')

  console.log('形象库：manifest 校验')
  throws(() => validateManifest(null), '没有 manifest', '空 manifest 被拒')
  throws(() => validateManifest({ schema: 'x' }), 'schema', '错 schema 被拒')
  throws(() => validateManifest({ schema: SKIN_SCHEMA, id: '../x', name: 'n', canvas: 320 }), 'id', '非法 id 被拒')
  throws(() => validateManifest({ schema: SKIN_SCHEMA, id: BUILTIN_ID, name: 'n', canvas: 320 }), 'builtin', '不许占用 builtin id')
  throws(() => validateManifest({ schema: SKIN_SCHEMA, id: 'ok', name: '', canvas: 320 }), 'name', '空名字被拒')
  throws(() => validateManifest({ schema: SKIN_SCHEMA, id: 'ok', name: 'n', canvas: '320x' }), 'canvas', '坏 canvas 被拒')
  const meta = validateManifest(JSON.parse(manifest()))
  assert(meta.id === 'infp-xiaoyu' && meta.psd === 'model.psd', '合法 manifest 归一化')

  console.log('形象库：导入 / 列表 / 切换 / 删除')
  const skins = createSkins({ stateDir, pluginDir })
  assert(skins.current() === BUILTIN_ID, '初始是内置小鱼')
  assert(skins.list().length === 1 && skins.list()[0].builtin, '列表默认只有内置小鱼')
  assert(skins.list()[0].preview === 'preview.png' && skins.list()[0].previewUrl.includes('/asset/sprite/preview.png'), '内置小鱼用单张 preview.png，不用展示条')
  assert(skins.dirOf('nope') === skins.builtinDir(), '不存在的形象退回内置，不让桌宠没身体')

  const one = skins.install(pkg())
  assert(one.id === 'infp-xiaoyu' && one.name === 'INFP 小鱼', '导入返回形象记录')
  assert(existsSync(join(stateDir, 'skins', 'infp-xiaoyu', 'model.psd')), 'PSD 落在状态目录，不进 assets/')
  assert(existsSync(join(stateDir, 'skins', 'infp-xiaoyu', 'layers', 'face.png')), '分层 PNG 落盘')
  assert(readFileSync(join(stateDir, 'skins', 'infp-xiaoyu', 'manifest.json'), 'utf8').includes('infp-xiaoyu'), 'manifest 落盘')
  assert(existsSync(join(pluginDir, 'assets', 'pet', 'sprite', 'manifest.json')), '内置小鱼素材没被动过')

  throws(() => skins.install(pkg()), '已经有这个形象', '同 id 重复导入默认拒绝（不偷偷覆盖）')
  skins.install(pkg({ name: 'INFP 小鱼 2' }), { force: true })
  assert(skins.list().find((s) => s.id === 'infp-xiaoyu').name === 'INFP 小鱼 2', 'force 覆盖生效')

  assert(skins.list().length === 2, '列表含内置 + 导入的一套')
  assert(skins.use('infp-xiaoyu') === 'infp-xiaoyu', '切换当前形象')
  assert(skins.dirOf(skins.current()).endsWith(join('skins', 'infp-xiaoyu')), '当前形象目录解析正确')
  throws(() => skins.use('ghost'), '没有这个形象', '切到不存在的形象有明确提示')

  skins.install(makeZip({
    'manifest.json': manifest({ id: 'entp-xiaoyu', name: 'ENTP 小鱼' }),
    'model.psd': '8BPS-PSD2', 'layers/face.png': 'F', 'preview.png': 'P',
  }))
  assert(skins.list().length === 3, '可以导入很多套 PSD（第三套也在）')

  assert(skins.assetPath('infp-xiaoyu', 'model.psd') !== null, '合法资源路径能取到')
  assert(skins.assetPath('infp-xiaoyu', '../registry.json') === null, '拒绝 ../ 越界读')
  assert(skins.assetPath('infp-xiaoyu', 'manifest.txt') === null, '拒绝非白名单后缀')
  assert(skins.previewUrl('infp-xiaoyu', 'preview.png').includes('/pet/skin/asset/'), '预览走 skin/asset 接口')

  throws(() => skins.remove(BUILTIN_ID), '内置', '内置小鱼不许删')
  skins.remove('entp-xiaoyu')
  assert(skins.list().length === 2, '删除一套后列表正确')
  assert(skins.current() === 'infp-xiaoyu', '删的不是当前形象时当前不变')
  skins.remove('infp-xiaoyu')
  assert(skins.current() === BUILTIN_ID, '删掉当前形象自动回内置，不让桌宠没身体')
  assert(existsSync(join(pluginDir, 'assets', 'pet', 'sprite', '_preview.png')), '删完内置素材还在')

  console.log('形象库：绑定（全部 / 指定 / 不绑定）')
  skins.install(pkg())
  skins.bind('infp-xiaoyu', { personas: ['*'] })
  assert(skins.candidatesFor('entp').length === 1, '绑定全部人格后，任意人格都匹配')
  skins.bind('infp-xiaoyu', { personas: ['infp'] })
  assert(skins.candidatesFor('infp').length === 1 && skins.candidatesFor('entp').length === 0, '只绑定 INFP 时别的人格不匹配')
  skins.bind('infp-xiaoyu', { personas: [] })
  assert(skins.candidatesFor('infp').length === 0, '不绑定时谁都不匹配')
  skins.bind('infp-xiaoyu', { voiceId: 'voice-a' })
  assert(skins.list().find((s) => s.id === 'infp-xiaoyu').voiceId === 'voice-a', '语音档案绑定写进 registry')
  throws(() => skins.bind('infp-xiaoyu', { personas: ['xxx'] }), '不认识', '未知人格被拒')

  console.log('形象库：坏包不崩')
  throws(() => skins.install(makeZip({ 'manifest.json': manifest(), 'layers/face.png': 'F' })), '没有 PSD', '缺 PSD 明确报错')
  throws(() => skins.install(makeZip({
    'manifest.json': manifest(), 'model.psd': '8BPS', 'extra.json': 'x',
  })), '多余', '包里多余文件被拒')
  assert(skins.current() === BUILTIN_ID, '坏包之后形象库状态没被破坏')

  console.log('形象库：人格绑定 / 冲突选主形象 / 语音解析')
  skins.install(pkg({ id: 'all-skin', name: '全部人格' }))
  skins.install(pkg({ id: 'infp-only', name: '只给 INFP' }))
  skins.bind('all-skin', { personas: ['*'] })
  skins.bind('infp-only', { personas: ['infp'] })
  const cf = skins.conflicts()
  assert(cf.length === 1 && cf[0].persona === 'infp' && cf[0].candidates.length === 2 && cf[0].needPick,
    'INFP 绑了两套形象时列冲突并要求选主形象')
  assert(cf.every((x) => x.persona !== 'entp'), 'ENTP 只有一套候选，不算冲突')
  skins.setPrimary('infp', 'infp-only')
  assert(skins.effectiveSkinId('infp') === 'infp-only', '选了主形象后切 INFP 自动用那套')
  assert(!skins.conflicts()[0].needPick, '选完主形象，冲突标成已解决')
  assert(skins.effectiveSkinId('entp') === 'all-skin', 'ENTP 只有一套候选就自动用它')
  skins.setPrimary('infp', '')
  assert(skins.effectiveSkinId('infp') === skins.current(), '多候选且没主形象时不偷用最后一个，退回当前形象')
  skins.use('all-skin', 'esfp')
  assert(skins.effectiveSkinId('esfp') === 'all-skin', '手动「使用」记为该人格的主形象')
  skins.setPersonaVoice('entp', 'voice-b')
  skins.bind('infp-only', { voiceId: 'voice-a' })
  assert(skins.voiceIdFor({ persona: 'infp', skinId: 'infp-only' }) === 'voice-a', '「指定档案」优先')
  assert(skins.voiceIdFor({ persona: 'entp', skinId: 'all-skin' }) === 'voice-b', '新形象默认「跟随人格」')
  assert(skins.voiceIdFor({ persona: 'esfp', skinId: BUILTIN_ID }) === '', '人格没绑档案时回空（用全局默认）')
  skins.bind('infp-only', { voiceId: '@persona' })
  assert(skins.voiceIdFor({ persona: 'entp', skinId: 'infp-only' }) === 'voice-b', '显式「跟随人格」用该人格的档案')
  skins.bind('infp-only', { voiceId: '' })
  assert(skins.voiceIdFor({ persona: 'entp', skinId: 'infp-only' }) === '', '「不绑定」不跟人格，回全局语音设置')
  throws(() => skins.setPrimary('xxx', 'all-skin'), '人格不认识', '未知人格设主形象被拒')
  throws(() => skins.setPrimary('infp', 'ghost'), '没有这个形象', '主形象指向不存在的形象被拒')
  skins.remove('all-skin')
  assert(!Object.values(skins.readRegistry().primaryByPersona).includes('all-skin'), '删形象时清掉指向它的主形象')

  console.log('形象库：坏 PSD / BOM / 自愈（B13/B15/B12）')
  throws(() => skins.install(makeZip({
    'manifest.json': manifest({ id: 'bad-psd', name: '坏 PSD' }),
    'model.psd': 'GARBAGE-NOT-PSD',
  })), '文件头不是 8BPS', 'PSD 头不对的包在导入就被拦（B15）')
  const bomRec = skins.install(makeZip({
    'manifest.json': Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(manifest({ id: 'bom-skin', name: 'BOM 包' }))]),
    'model.psd': '8BPS-OK',
  }))
  assert(bomRec.id === 'bom-skin', 'manifest 带 BOM 也能导入（B13）')
  skins.remove('bom-skin')

  /* use() 校验：把已导入形象的 PSD 换成垃圾 → 切换被拦，鱼留在原身体（B15） */
  writeFileSync(join(stateDir, 'skins', 'infp-xiaoyu', 'model.psd'), 'GARBAGE')
  throws(() => skins.use('infp-xiaoyu'), '文件头不是 8BPS', '切换到坏 PSD 的形象被拦')
  writeFileSync(join(stateDir, 'skins', 'infp-xiaoyu', 'model.psd'), '8BPS-FAKE-PSD-DATA')
  assert(skins.use('infp-xiaoyu') === 'infp-xiaoyu', 'PSD 修好后能正常切换')

  /* B2：全新用户（没有内置素材）导入第一套形象 ⇒ 自动设为当前，桌宠才起得来 */
  const pluginDir2 = join(tmp, 'plugin-fresh')
  mkdirSync(join(pluginDir2, 'assets', 'pet', 'sprite'), { recursive: true })   // 空目录：没有 manifest
  const skins2 = createSkins({ stateDir: join(tmp, 'state-fresh'), pluginDir: pluginDir2 })
  assert(skins2.current() === BUILTIN_ID, '全新用户初始也是内置 id')
  skins2.install(pkg())
  assert(skins2.current() === 'infp-xiaoyu', '没有内置素材时导入即自动启用（B2）')

  /* B12：registry 丢了 ⇒ 扫目录把带 manifest.json 的形象重新登记 */
  rmSync(join(stateDir, 'skins', 'registry.json'), { force: true })
  const skins3 = createSkins({ stateDir, pluginDir })
  const healed = skins3.list()
  assert(healed.some((s) => s.id === 'infp-xiaoyu') && healed.some((s) => s.id === 'infp-only'),
    'registry 删掉后从目录自愈重新登记（B12）')

  console.log('形象卡：原始 PSD 导入 / 改名 / 卡片设置 / 预览')
  const psdHead = (w = 480, h = 320) => {
    const b = Buffer.alloc(26)
    b.write('8BPS', 0, 'latin1'); b.writeUInt16BE(1, 4)
    b.writeUInt16BE(3, 12); b.writeUInt32BE(h, 14); b.writeUInt32BE(w, 18)
    b.writeUInt16BE(8, 22); b.writeUInt16BE(3, 24)
    return b
  }
  throws(() => readPsdHeader(Buffer.from('NOPE')), '太短', '坏 PSD 头有明确提示')
  throws(() => readPsdHeader(Buffer.concat([Buffer.from('NOPE'), Buffer.alloc(30)])), '8BPS', '非 PSD 被拒')
  assert(readPsdHeader(psdHead()).width === 480 && readPsdHeader(psdHead()).height === 320, 'PSD 头读出画布尺寸')
  const cardSkins = createSkins({ stateDir: join(tmp, 'state-card'), pluginDir })
  const zhang = cardSkins.installFromPsd(psdHead(), { name: '张三' })
  assert(zhang.name === '张三' && zhang.expressionMode === 'default', 'PSD 导入生成一张默认表情卡')
  assert(zhang.actionsMode === 'all' && zhang.actions.join(',') === DEFAULT_SKIN_ACTIONS.join(','), '新卡默认动作全开')
  assert(existsSync(join(tmp, 'state-card', 'skins', zhang.id, 'model.psd')), 'PSD 落在状态目录')
  assert(cardSkins.rename(zhang.id, '李四').name === '李四', '形象卡可以改名')
  assert(cardSkins.readRegistry().skins[zhang.id].name === '李四', '改名落盘')
  throws(() => cardSkins.rename(BUILTIN_ID, '新名字'), '不能改', '内置小鱼名字受保护')
  throws(() => cardSkins.rename(zhang.id, '   '), '不能为空', '空名字被拒')
  const changed = cardSkins.updateSettings(zhang.id, {
    voicePitch: '+12Hz', actions: ['click', 'speak'], actionsMode: 'custom', expressionMode: 'custom',
  })
  assert(changed.voicePitch === '+12Hz' && changed.actions.includes('speak') && changed.actions.length === 2, '卡片声音音调/动作设置保存')
  assert(changed.actionsMode === 'custom' && changed.expressionMode === 'custom', '自定义动作/自定义表情保存')
  throws(() => cardSkins.updateSettings(zhang.id, { voicePitch: '大声点' }), '音调格式', '坏音调被拒')
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('thumb')])
  assert(cardSkins.writePreview(zhang.id, png).includes('/pet/skin/asset/'), '预览图写入并返回地址')
  assert(existsSync(join(tmp, 'state-card', 'skins', zhang.id, 'preview.png')), '预览图落盘')
  throws(() => cardSkins.writePreview(zhang.id, Buffer.from('not png')), 'PNG', '非 PNG 预览被拒')
  assert(cardSkins.voicePitchFor(zhang.id) === '+12Hz', '音调覆盖按卡解析')
  const builtinSet = cardSkins.updateSettings(BUILTIN_ID, { voicePitch: '-5Hz', actions: ['idle'], actionsMode: 'custom', expressionMode: 'default' })
  assert(builtinSet.voicePitch === '-5Hz' && builtinSet.actionsMode === 'custom', '默认小鱼也能保存卡片设置')
  assert(cardSkins.list().find((s) => s.builtin).voicePitch === '-5Hz', '默认小鱼设置出现在形象列表')
  assert(cardSkins.voicePitchFor(BUILTIN_ID) === '-5Hz', '默认小鱼音调按卡解析')

  /* 真包验收（可选）：PET_SKIN_ACCEPT 指向 `python tools/pet-pack.py` 打出的 .dshpet。
   *  默认不依赖外部文件，所以离线单测在任何机器上都能跑。 */
  const accept = process.env.PET_SKIN_ACCEPT
  if (accept && existsSync(accept)) {
    const s2 = createSkins({ stateDir: join(tmp, 'state2'), pluginDir })
    const rec = s2.install(readFileSync(accept))
    assert(rec.id === 'infp-xiaoyu' && rec.name === 'INFP 小鱼', 'pet-pack.py 打出的真包能导入')
    assert(existsSync(join(tmp, 'state2', 'skins', 'infp-xiaoyu', 'model.psd')), '真包里的 PSD 落盘')
    assert(s2.use('infp-xiaoyu') === 'infp-xiaoyu', '真包能设为当前形象')
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
