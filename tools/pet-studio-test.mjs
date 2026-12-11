/**
 * Pet Studio 存储离线单测（临时目录，不碰真状态目录 / 不启 WebGL）。
 * 跑法：node tools/pet-studio-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  cleanParams, cleanBindings, validateExpressions, validateRig, createStudio,
  EXPR_SCHEMA, RIG_SCHEMA, SETTINGS_SCHEMA, OFFICIAL_PRESET_NAMES,
} from '../lib/pet-studio.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => c ? ok(m) : bad(m)
const throws = (fn, kw, m) => {
  try { fn(); bad(m + '（居然没报错）') } catch (e) {
    String(e && e.message).includes(kw) ? ok(m) : bad(m + '（报错内容不对：' + String(e && e.message) + '）')
  }
}

console.log('Studio：参数与绑定清洗')
const cp = cleanParams({ eyeOpenL: 0.4, evilCmd: 'rm -rf', angleX: 9999, mouthForm: 'x' })
assert(cp.eyeOpenL === 0.4 && cp.angleX === 100, '只留认识的参数并把数值夹到范围')
assert(!('evilCmd' in cp) && !('mouthForm' in cp), '未知键 / 非数值被丢掉')
const cb = cleanBindings({ personas: ['infp', 'hacker'], moods: ['happy', 'xxx'], actions: ['click'] })
assert(cb.personas.length === 1 && cb.moods.length === 1 && cb.actions[0] === 'click', '绑定只留白名单里的人格/情绪/动作')

console.log('Studio：表情设置校验')
assert(OFFICIAL_PRESET_NAMES.length === 7, '官方 7 个表情预设名齐全')
const expr = {
  schema: EXPR_SCHEMA,
  presets: [{
    id: 'my-smile', name: '我的笑', params: { eyeOpenL: 0, brow: 0.4 }, hold: 2200,
    bindings: { personas: ['infp'], moods: ['happy'], actions: ['click'] },
  }],
}
const ve = validateExpressions(expr)
assert(ve.presets.length === 1 && ve.presets[0].id === 'my-smile', '合法表情设置通过')
assert(ve.presets[0].params.eyeOpenL === 0 && ve.presets[0].bindings.personas[0] === 'infp', '参数与绑定被保留')
throws(() => validateExpressions({ schema: 'x', presets: [] }), 'schema', '错 schema 被拒')
throws(() => validateExpressions({ schema: EXPR_SCHEMA, presets: [null] }), '不是对象', '坏条目被拒')
throws(() => validateExpressions({ schema: EXPR_SCHEMA, presets: [{ id: '../x' }] }), 'id', '非法表情 id 被拒')
throws(() => validateExpressions({
  schema: EXPR_SCHEMA, presets: [{ id: 'a' }, { id: 'a' }],
}), '重复', '重复表情 id 被拒')
throws(() => validateExpressions({ schema: EXPR_SCHEMA, presets: new Array(201).fill({ id: 'x' }) }), '太多', '表情数量封顶')

console.log('Studio：rig 设置校验')
const rig = {
  schema: RIG_SCHEMA,
  anchors: { face: { dx: 3, dy: -2, evil: 1 }, unknown: { dx: 1 } },
  layers: [{ name: 'front hair', visible: false, opacity: 0.5, depth: 2, order: 1 }],
  params: { angleZ: 0.3 },
}
const vr = validateRig(rig)
assert(vr.anchors.face.dx === 3 && !('evil' in vr.anchors.face) && !vr.anchors.unknown, '锚点只留认识的键与轴')
assert(vr.layers.length === 1 && vr.layers[0].visible === false && vr.layers[0].opacity === 0.5, '图层设置保留')
assert(vr.params.angleZ === 0.3 && vr.params.irisScale === 1, '参数与默认值合并')
throws(() => validateRig({ schema: 'x' }), 'schema', 'rig 错 schema 被拒')

console.log('Studio：落盘 / 内置隔离 / 导入导出')
const tmp = mkdtempSync(join(tmpdir(), 'pet-studio-test-'))
const stateDir = join(tmp, 'state')
const builtinDir = join(tmp, 'plugin', 'assets', 'pet', 'sprite')
const skinDir = join(tmp, 'state', 'skins', 'infp-xiaoyu')
mkdirSync(builtinDir, { recursive: true })
mkdirSync(skinDir, { recursive: true })
const skins = {
  dirOf: (id) => (id === 'builtin' ? builtinDir : skinDir),
  /*（B4）settingDir 会先查 registry，未知 skinId 直接拒绝 */
  readRegistry: () => ({ skins: { 'infp-xiaoyu': {} } }),
}
try {
  const st = createStudio({ stateDir, skins })
  assert(st.state('infp-xiaoyu').expressions.presets.length === 0, '默认表情库为空（官方预设由页面内建）')
  assert(st.state('infp-xiaoyu').rig.params.irisScale === 1, '默认 rig 参数齐全')

  st.writeExpressions('infp-xiaoyu', expr)
  st.writeRig('infp-xiaoyu', rig)
  assert(existsSync(join(skinDir, 'expressions.json')) && existsSync(join(skinDir, 'rig.json')), '设置写进形象自己的目录')
  assert(st.readExpressions('infp-xiaoyu').presets[0].name === '我的笑', '重读表情库一致')
  assert(st.readRig('infp-xiaoyu').anchors.face.dx === 3, '重读 rig 一致')

  /* 内置小鱼的设置绝不能写进插件目录（升级会覆盖私货） */
  st.writeExpressions('builtin', expr)
  assert(existsSync(join(stateDir, 'studio', 'builtin', 'expressions.json')), '内置小鱼设置放状态目录')
  assert(!existsSync(join(builtinDir, 'expressions.json')), '插件 assets 目录没被写入')

  const exported = st.exportSettings('infp-xiaoyu')
  assert(exported.schema === SETTINGS_SCHEMA && exported.expressions.presets.length === 1, '导出含表情与 rig')
  const fresh = { ...exported, expressions: { schema: EXPR_SCHEMA, presets: [{ id: 'new', name: '新表情', params: { brow: 0.2 } }] } }
  st.importSettings('builtin', fresh)
  assert(st.readExpressions('builtin').presets[0].id === 'new', '导入设置生效')
  throws(() => st.importSettings('builtin', { schema: 'wrong' }), '不是 Pet Studio', '非设置文件被拒')
  assert(st.readExpressions('builtin').presets[0].id === 'new', '导入失败后原设置没被破坏')

  console.log('Studio：未知 skinId 拒绝（B4）')
  throws(() => st.state('ghost'), '没有这个形象', '读未知 skinId 被拒（不许兜底读插件 assets）')
  throws(() => st.writeExpressions('ghost', expr), '没有这个形象', '写未知 skinId 被拒（不许写进插件 assets）')
  assert(!existsSync(join(builtinDir, 'expressions.json')) && !existsSync(join(builtinDir, 'rig.json')), '插件 assets 目录始终没被写入')

  console.log('Studio：坏文件不崩')
  writeFileSync(join(skinDir, 'expressions.json'), '{ broken')
  assert(st.readExpressions('infp-xiaoyu').presets.length === 0, '文件坏了回默认，不崩')
  writeFileSync(join(skinDir, 'expressions.json'), JSON.stringify({ schema: 'bad', presets: [] }))
  throws(() => st.readExpressions('infp-xiaoyu'), 'schema', '坏 schema 有明确提示，不静默吞掉')

  console.log('Studio：损坏文件不锁死入口（B34）')
  writeFileSync(join(skinDir, 'expressions.json'), JSON.stringify({ schema: 'bad', presets: [] }))
  const stBad = st.state('infp-xiaoyu')
  assert(stBad.ok === true && stBad.expressions.presets.length === 0, '坏文件时 state 返回默认 + 不抛')
  assert(String(stBad.warning || '').includes('schema'), 'state 带 warning 说明原因')
  assert(!existsSync(join(builtinDir, 'expressions.json')), '兜底路径也没被写脏')
  throws(() => st.state('ghost'), '没有这个形象', 'B4 的未知 skinId 硬闸不放松')

  console.log('Studio：BOM 合法设置不丢（B36）')
  writeFileSync(join(skinDir, 'expressions.json'),
    Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify(expr))]))
  const stBom = st.state('infp-xiaoyu')
  assert(stBom.expressions.presets.length === 1 && stBom.expressions.presets[0].id === 'my-smile',
    '带 BOM 的合法表情设置原样读回（B36）')
  assert(!stBom.warning, '合法 BOM 文件不产生 warning')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
