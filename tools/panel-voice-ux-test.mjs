/**
 * tools/panel-voice-ux-test.mjs —— 声音区第一眼看不懂的回归
 * ============================================================================
 * 2026-11-07 主人两次点题：
 *   ① 「形象卡里已经设置语音了，音色与档案有点多余，语音要重新设计」
 *   ② 「你的语音设置的入口还是让人困惑啊，普通用户能看懂吗？」
 *   ③ 「形象卡里要能设置绑定声音啊」
 *
 * 最终结构（本测试钉住）：
 *   语音区：开关 + 默认声音 + 试听默认；来源/地址/Key/模型全部收进「高级」
 *   形象卡：保留「绑定声音」下拉 + 一个试听/停止切换按钮，不再有第二套声音设置
 *   文案：不再出现「跟性格 / 全局语音 / 音色与档案 / 档案」这些内部词
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const client = readFileSync(join(root, 'client.js'), 'utf8')
const clean = client.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

console.log('声音区第一眼看不懂的回归\n')

/* ① 形象卡：绑定声音保留，且只有一个入口 */
console.log('1. 形象卡：绑定声音')
{
  is(/const voiceOptionsFor = \(s, voiceProfiles, catalog, ctx\)/.test(client), '有声音下拉构造器')
  is(/dp-skin-label': '' \}, '绑定声音'/.test(client), '形象卡写的是「绑定声音」')
  is(/voiceGroups\.loose\.map/.test(client) && !/voiceHuman\('', ctx, 'loose'\)/.test(client),
    '下拉只有一条「跟随默认声音」，不再有第二条同义选项')
  is(/跟随默认声音/.test(client), '选项说人话：跟随默认声音')
  is(!/跟性格（/.test(clean), '不再出现「跟性格（谁）」这种内部说法')
  is(!/全局语音（/.test(clean), '不再出现「全局语音」这种内部说法')
  is(/这张卡实际会用：/.test(client), '下拉下面写明这张卡实际会用哪个声音')
}

/* ② 语音区：默认声音 + 高级 */
console.log('\n2. 语音区')
{
  is(/dp-title': '' \}, '语音'/.test(client), '语音是独立标题')
  is(/默认声音/.test(client), '有「默认声音」')
  is(/没在形象卡里单独绑声音的，都用这个/.test(client), '说清默认声音和形象卡的关系')
  is(/高级：接入自己的语音服务/.test(client), '技术配置收进「高级」')
  is(/微软语音[\s\S]{0,100}第三方在线[\s\S]{0,100}本地服务/.test(client), '高级里三来源：微软 / 第三方在线 / 本地服务')
  is(/获取模型/.test(client), '第三方/本地有「获取模型」')
  is(!/音色与档案/.test(client), '「音色与档案」入口已删除')
}

/* ③ 按钮不重复 */
console.log('\n3. 按钮不重复')
{
  is(/previewing \? I\.stop\(\) : I\.speaker\(\)/.test(client), '形象卡试听/停止是同一个按钮的两态')
  is(!/onPreview\(s\) \}, '试听'\),\s*h\('button', \{ 'dp-btn': '', 'data-size': 'sm', onClick: \(e\) => \{ e\.stopPropagation\(\); onStop\(\) \}/.test(client),
    '形象卡不再同时放「试听」「停止」两个按钮')
  is(!/保存中…' : '保存'/.test(client), '语音区不再有重复的「保存」按钮')
  is(/保存接入配置/.test(client), '只有第三方/本地才出现「保存接入配置」')
  is(/isEdge\s*\n?\s*\?\s*null\s*\n?\s*:\s*field\('',[\s\S]{0,260}保存接入配置/.test(client), '微软语音分支不显示保存按钮')
}

/* ④ 音调/语速仍在高级，不再混在声音行 */
console.log('\n4. 音调/语速与试听台词')
{
  is(/高级：声音/.test(client), '音调/语速/试听台词收进「高级：声音」')
  const skinCardSrc = client.slice(client.indexOf('function SkinCard'), client.indexOf('function BuiltinSkinCard'))
  is(/dp-advanced-open/.test(skinCardSrc) && !/h\('details'/.test(skinCardSrc), '形象卡高级声音默认展开（不再折叠）')
  is(/voiceRate/.test(client) && /语速/.test(client), '高级声音有「语速」')
  is(/试听台词/.test(client), '高级里有「试听台词」可改')
  is(/voiceSample/.test(client), '试听台词按卡保存')
  /* 🔴 2026-11-10 主人：「为什么要加这些文字？」——「（用这个声音自带的）」
     已经删掉：滑块右边只留数值（+0Hz / +0%），一眼就知道当前是多少。
     谁把这行提示加回来，测试就红。 */
  is(!/用这个声音自带的/.test(client), '不再出现「（用这个声音自带的）」提示（主人点名删掉）')
  is(/dp-slider-value/.test(client), '滑块右边只显示当前数值')
  is(/恢复默认音调/.test(client), '有「恢复默认音调」按钮（图标按钮带 title）')
}

/* ⑤ 摘要行 */
console.log('\n5. 摘要行')
{
  is(/'brief'/.test(client), '摘要行用短版')
  is(/绑定声音：' \+ voiceHuman/.test(client), '摘要行显示「绑定声音」')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 声音区又变回“第一眼看不懂/重复按钮”了。')
  process.exit(1)
}
console.log('声音区第一眼文案全过 ✅')
