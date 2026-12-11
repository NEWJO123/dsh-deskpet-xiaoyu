/**
 * 形象卡 + 统一绑定设置（2026-11-06）离线验收
 * ----------------------------------------------------------------------------
 * 守的是主人确认的结构：
 *   一张形象卡 = 一个形象（名字可改）；声音/动作/表情只属于这张卡；
 *   绑定只有下面一份可收起的表，不能又散回每张卡里。
 *
 * 同时验证改名后绑定不断（内部用 id，不用显示名）。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSkins } from '../lib/pet-skin.mjs'
import { createCast } from '../lib/pet-cast.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => c ? ok(m) : bad(m)
const src = (p) => { try { return requireRead(p) } catch { return '' } }
import { readFileSync } from 'node:fs'
function requireRead(p) { return readFileSync(p, 'utf8') }

const root = join(import.meta.dirname || '.', '..')
const tmp = mkdtempSync(join(tmpdir(), 'pet-skin-card-test-'))
const stateDir = join(tmp, 'state')
const pluginDir = join(tmp, 'plugin')
mkdirSync(join(pluginDir, 'assets', 'pet', 'sprite'), { recursive: true })
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'manifest.json'), '{"canvas":320}')
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', '_preview.png'), 'PNG-BUILTIN')
writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'preview.png'), 'PNG-CARD')

const psd = (w = 480, h = 320) => {
  const b = Buffer.alloc(26)
  b.write('8BPS', 0, 'latin1'); b.writeUInt16BE(1, 4)
  b.writeUInt16BE(3, 12); b.writeUInt32BE(h, 14); b.writeUInt32BE(w, 18)
  b.writeUInt16BE(8, 22); b.writeUInt16BE(3, 24)
  return b
}

try {
  console.log('形象卡：两张卡、各自设置、改名不丢绑定')
  const skins = createSkins({ stateDir, pluginDir })
  const zhang = skins.installFromPsd(psd(), { name: '张三' })
  const li = skins.installFromPsd(psd(320, 480), { name: '李四' })
  assert(zhang.name === '张三' && li.name === '李四', '两张卡默认按导入名字命名')
  assert(zhang.id !== li.id, '两张卡有各自稳定 id')

  skins.updateSettings(zhang.id, { voiceId: '@persona', voicePitch: '+10Hz', voiceRate: '+20%', voiceSample: '张三试听台词', actions: ['idle', 'click'], actionsMode: 'custom', expressionMode: 'custom' })
  const z2 = skins.list().find((s) => s.id === zhang.id)
  const l2 = skins.list().find((s) => s.id === li.id)
  assert(z2.voicePitch === '+10Hz' && z2.voiceRate === '+20%' && z2.actions.length === 2, '张三的声音/语速/动作只改到张三')
  assert(z2.voiceSample === '张三试听台词' && l2.voiceSample === '', '试听台词也只属于张三')
  assert(l2.voicePitch === '' && l2.voiceRate === '' && l2.actions.length === 5, '李四的设置不受张三影响')
  assert(z2.expressionMode === 'custom' && l2.expressionMode === 'default', '两张卡表情模式各自独立')

  const cast = createCast({ stateDir, skins, voices: { list: () => [], get: () => null } })
  cast.write({
    crosstalk: { style: 'duo' },
    bindings: {
      mode: 'custom', defaultSkinId: zhang.id,
      personas: { entp: li.id },
      roles: { dou: li.id, peng: zhang.id, talk: zhang.id },
    },
  })
  assert(cast.resolve('main', { persona: 'infp' }).skinId === zhang.id, '默认卡解析到张三')
  assert(cast.resolve('main', { persona: 'infp' }).voiceProfile.pitch === '+10Hz'
    && cast.resolve('main', { persona: 'infp' }).voiceProfile.rate === '+20%', '卡片音调/语速在没有语音档案时也生效')
  assert(cast.resolve('main', { persona: 'entp' }).skinId === li.id, 'ENTP 单独解析到李四')
  assert(cast.resolve('main', { persona: 'infp', performing: true }).skinId === li.id, '双口逗哏（主宠）解析到李四')
  assert(cast.resolve('partner', { persona: 'entp', performing: true }).skinId === zhang.id, '双口捧哏（搭档）解析到张三')

  skins.rename(zhang.id, '王五')
  assert(skins.list().find((s) => s.id === zhang.id).name === '王五', '张三可以改名成王五')
  assert(cast.resolve('main', { persona: 'infp' }).skinId === zhang.id, '改名后绑定仍指向同一个 id（不丢）')
  assert(cast.resolve('main', { persona: 'infp', performing: true }).skinId === li.id, '改名后双口绑定仍然对')

  console.log('形象卡：界面与接口')
  const cli = src(join(root, 'client.js'))
  for (const [re, m] of [
    [/function SkinCard\(/, '有形象卡组件'],
    [/function BuiltinSkinCard\(/, '默认小鱼也是形象卡'],
    [/function SkinLibrary\(/, '有形象库收纳组件（总区/最近/全部）'],
    [/dp-skin-library-toggle/, '形象库总区可收起'],
    [/查看全部 ' \+ all\.length \+ ' 张/, '形象多时有「查看全部」入口'],
    [/dp-skin-grid/, '全部形象有缩略图网格'],
    [/dp-skin-search/, '全部形象可按名字搜索'],
    [/open: openId === s\.id/, '单卡一次只开一张'],
    [/aria-expanded/, '形象卡有展开状态给读屏'],
    [/function BindingPanel\(/, '有唯一绑定设置组件'],
    [/还没有导入形象。点右上角「导入桌宠」选 PSD/, '空状态引导导入 PSD'],
    [/名字可以改成「张三」「李四」/, '界面明确说明可以改名'],
    [/绑定声音只属于这张卡/, '界面明确每卡设置互不影响'],
    [/按模式设置/, '绑定表有按模式设置'],
    [/脱口秀角色/, '绑定表有脱口秀角色'],
    [/INFP|ENTP|ESFP|ISTJ/, '绑定表有四个人格'],
    [/voicePitch/, '卡片有音调字段'],
    [/voiceRate/, '卡片有语速字段'],
    [/import-psd/, '界面走原始 PSD 导入'],
    [/\/pet\/skin\/preview/, '界面会保存 PSD 缩略图'],
    [/\/pet\/skin\/rename/, '界面走改名接口'],
    [/\/pet\/skin\/settings/, '界面走卡片设置接口'],
    [/\/pet\/skin\/use/, '界面走形象使用接口'],
  ]) assert(re.test(cli), m)
  assert(!/音色与档案/.test(cli), '语音档案概念已删除（形象卡只选音色）')
  assert(!/相声·捧哏|相声·逗哏/.test(cli), '双口相声的逗哏/捧哏入口已隐藏')
  assert(!/适用人格（全不选/.test(cli), '每张卡里不再重复「适用人格」绑定')
  assert(!/s\.name \+ \(\(skins && skins\.effective === s\.id\)/.test(cli), '旧版每卡「正在用」按钮已移除')
  assert(!/语音档案：音色 \/ 音调 \/ 语速/.test(cli), '不再有独立的「语音档案」分组')
  assert(!/两只桌宠各自绑形象/.test(cli), '不再有两套形象绑定入口')
  /* 🔴 2026-11-10 主人令：形象卡删掉「动作」「表情」两个下拉。反向断言 —— 加回来就红。
   *   ⚠️ 先剥注释（注释里写着"删掉自定义表情"）。 */
  const cliCode = String(cli).replace(/\/\*[\s\S]*?\*\//g, ' ')
  assert(!/'dp-skin-label': '' \}, '动作'/.test(cliCode), '形象卡没有「动作」下拉（主人已删）')
  assert(!/'dp-skin-label': '' \}, '表情'/.test(cliCode), '形象卡没有「表情」下拉（主人已删）')
  assert(!/默认表情|自定义表情/.test(cliCode), '形象卡不再出现「默认表情/自定义表情」')

  const idx = src(join(root, 'index.js'))
  for (const [re, m] of [
    [/createSkins, BUILTIN_ID, PERSONAS, SKIN_ACTION_IDS/, '后端引入动作常量'],
    [/installFromPsd\(buf/, '后端支持原始 PSD'],
    [/skins\.rename\(/, '后端有改名路由'],
    [/skins\.updateSettings\(/, '后端有卡片设置路由'],
    [/skin_actions:/, '状态文件携带动作设置'],
    [/skin_expression_mode:/, '状态文件携带表情模式'],
    [/bindings: cast\.read\(\)\.bindings/, '形象列表携带绑定表'],
  ]) assert(re.test(idx), m)

  const pet = src(join(root, 'tools', 'pet-page', 'pet.js'))
  assert(/let skinActions/.test(pet), '桌宠页面读取卡片动作设置')
  assert(/function actionAllowed/.test(pet), '桌宠页面按动作设置过滤自定义表情')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
