/**
 * 「她叫你 / 她叫」全局默认 + 形象卡覆盖（2026-11-24）离线验收
 * ----------------------------------------------------------------------------
 * 主人要的结构：
 *   · 全局默认 = persona.json 的 address / selfName
 *   · 每张形象卡可选 callAddress / callSelfName；空 = 跟随全局
 *   · 两个字段各自判断：只改「她叫」时，「她叫你」仍跟全局
 *   · 面板、聊天提示词、页面直出台词、日记都拿到同一份生效叫法
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSkins } from '../lib/pet-skin.mjs'
import { cleanCallName, resolveCall, personaWithCall, applyCallText } from '../lib/pet-call.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => c ? ok(m) : bad(m)
const eq = (a, b, m) => assert(a === b, m + `（实际：${JSON.stringify(a)}）`)

const root = join(import.meta.dirname || '.', '..')
const tmp = mkdtempSync(join(tmpdir(), 'pet-skin-call-test-'))
const stateDir = join(tmp, 'state')
const pluginDir = join(tmp, 'plugin')
mkdirSync(join(pluginDir, 'assets', 'pet', 'sprite'), { recursive: true })
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'manifest.json'), '{"canvas":320}')
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'preview.png'), 'PNG')

const psd = (w = 320, h = 320) => {
  const b = Buffer.alloc(26)
  b.write('8BPS', 0, 'latin1'); b.writeUInt16BE(1, 4)
  b.writeUInt16BE(3, 12); b.writeUInt32BE(h, 14); b.writeUInt32BE(w, 18)
  b.writeUInt16BE(8, 22); b.writeUInt16BE(3, 24)
  return b
}

try {
  console.log('称呼规则：全局 + 形象卡逐项覆盖')
  const global = { address: '主人', selfName: '小鱼' }
  let c = resolveCall(global, null)
  eq(c.address, '主人', '没有形象卡时用全局称呼')
  eq(c.selfName, '小鱼', '没有形象卡时用全局名字')
  assert(c.addressSource === 'global' && c.selfNameSource === 'global', '来源标成全局')

  c = resolveCall(global, { callAddress: '少爷', callSelfName: '' })
  eq(c.address, '少爷', '只填「她叫你」时用卡的称呼')
  eq(c.selfName, '小鱼', '「她叫」没填仍跟全局')
  assert(c.addressSource === 'skin' && c.selfNameSource === 'global', '两个字段来源各自计算')

  c = resolveCall(global, { callAddress: '', callSelfName: '小美' })
  eq(c.address, '主人', '「她叫你」没填仍跟全局')
  eq(c.selfName, '小美', '只填「她叫」时用卡的名字')

  c = resolveCall(global, { callAddress: '少爷', callSelfName: '小美' })
  eq(c.address + '|' + c.selfName, '少爷|小美', '两个都填时都用卡的')

  c = resolveCall(global, { callAddress: '  ', callSelfName: '\r\n' })
  eq(c.address + '|' + c.selfName, '主人|小鱼', '空白 = 跟随全局（不是把名字改成空白）')

  eq(cleanCallName('一二三四五六七八九十十一十二十三'), '一二三四五六七八九十十一', '称呼最多 12 个字')
  eq(cleanCallName('  小\n美  '), '小美', '称呼去掉换行/首尾空白')

  console.log('人格文档：旧 selfName 不再抢名字')
  const doc = { name: 'ENTP · 毒舌本鱼', live: { selfName: '本鱼' }, speech: { selfName: '本鱼', address: '臭主人' } }
  const withCall = personaWithCall(doc, { address: '主人', selfName: '小美' })
  eq(withCall.selfName, '小美', '顶层 selfName 用生效名字')
  eq(withCall.live.selfName, '小美', 'live.selfName 也换成生效名字')
  eq(withCall.speech.selfName, '小美', 'speech.selfName 也换成生效名字')
  eq(withCall.speech.address, '主人', 'speech.address 用全局称呼')
  eq(withCall.name, 'ENTP · 毒舌本鱼', '人格标题不动（人格名不是她的名字）')

  console.log('出口文字：占位符和旧名字都换')
  eq(applyCallText('{userName}，{selfName}在呢', { address: '少爷', selfName: '小美' }), '少爷，小美在呢', '{userName}/{selfName} 占位符都换')
  eq(applyCallText('主人，小鱼在呢', { address: '少爷', selfName: '小美' }), '少爷，小美在呢', '主人/小鱼都换成生效叫法')
  eq(applyCallText('像小鱼群一样游过去', { address: '主人', selfName: '小美' }), '像小鱼群一样游过去', '普通名词「小鱼群」不乱换')
  eq(applyCallText('小鱼干真好吃', { address: '主人', selfName: '小美' }), '小鱼干真好吃', '普通名词「小鱼干」不乱换')

  console.log('形象卡存储：内置卡和普通卡都能存，删除不留孤儿')
  const skins = createSkins({ stateDir, pluginDir })
  skins.updateSettings('builtin', { callAddress: '少爷', callSelfName: '小美' })
  eq(skins.callFor('builtin').callAddress, '少爷', '内置小鱼的「她叫你」能存')
  eq(skins.callFor('builtin').callSelfName, '小美', '内置小鱼的「她叫」能存')

  const a = skins.installFromPsd(psd(), { name: '小美卡' })
  const b = skins.installFromPsd(psd(), { name: '小帅卡' })
  skins.updateSettings(a.id, { callAddress: '', callSelfName: '小美' })
  eq(skins.callFor(a.id).callAddress, '', '普通卡没填「她叫你」')
  eq(skins.callFor(a.id).callSelfName, '小美', '普通卡填了「她叫」')
  eq(skins.callFor(b.id).callSelfName, '', '另一张卡不受影响')
  const persisted = JSON.parse(readFileSync(join(stateDir, 'skins', 'registry.json'), 'utf8'))
  eq(persisted.builtin.callAddress, '少爷', '内置卡称呼已落盘')
  eq(persisted.skins[a.id].callSelfName, '小美', '普通卡称呼已落盘')

  skins.remove(a.id)
  eq(skins.callFor(a.id).callSelfName, '', '删卡后称呼一起消失（不留孤儿）')
  eq(skins.callFor(b.id).callSelfName, '', '删一张不影响另一张')

  console.log('接线：面板/接口/页面都有这条链')
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  const cli = readFileSync(join(root, 'client.js'), 'utf8')
  const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  const skinCode = readFileSync(join(root, 'lib', 'pet-skin.mjs'), 'utf8')
  assert(/callAddress/.test(skinCode) && /callSelfName/.test(skinCode), '形象卡存储有 callAddress/callSelfName')
  assert(/globalCall/.test(idx) && /activeCall/.test(idx), '后端 skinPayload 给面板全局/当前生效称呼')
  assert(/全局默认：她叫你/.test(cli), '面板把原来那行标成「全局默认」')
  assert(/单独设置/.test(cli) && /恢复跟随全局/.test(cli), '每张形象卡有单独设置/恢复跟随全局')
  assert(/persona_meta\.selfName/.test(petjs), '页面读 persona_meta.selfName')
  assert(/小鱼\(\?!群\|干\|儿\|虾\|苗\|缸\|塘\)/.test(petjs), '页面替换旧「小鱼」时避开普通名词')
  assert(/applyCallText\(/.test(idx), '后端出口用 applyCallText')
} catch (e) {
  bad('测试抛异常：' + String(e && e.stack || e))
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
