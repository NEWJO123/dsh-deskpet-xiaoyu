/**
 * tools/pet-custom-persona-test.mjs —— 自定义人格（离线）
 * 守：字段清洗/长度上限/回退底座/法官开关/不写插件 personas。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanCustomPersona, mergeCustomPersona, CUSTOM_DEFAULTS } from '../lib/pet-custom-persona.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (got, want, m) => JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)

console.log('自定义人格（离线）\n')
{
  const c = cleanCustomPersona({
    name: '  我的小鱼  ', desc: '嘴硬心软', chatStyle: '短句、偶尔毒舌',
    tone: 'sharp', tempo: 'fast',
    chattiness: 2, questionRate: -1, catchphrases: ['哼', '行吧', '再说', '第四个'],
    selfName: '本鱼', address: '你', skinId: 'skin-a', voiceId: 'voice-b',
  })
  eq(c.name, '我的小鱼', '人格名去空格')
  eq(c.tone, 'sharp', '合法语气保留')
  eq(c.chattiness, 1, '主动程度夹到 1')
  eq(c.questionRate, 0, '提问率夹到 0')
  eq(c.catchphrases, ['哼', '行吧', '再说'], '口头禅最多 3 个')
  check(!('selfName' in c) && !('address' in c) && !('skinId' in c) && !('voiceId' in c), '人格不再带自称/称呼/形象/声音字段')
}
{
  const base = JSON.parse(readFileSync(join(root, 'personas', 'infp.json'), 'utf8'))
  const p = mergeCustomPersona(base, { name: '阿鱼', desc: '自定义', tone: 'dry', judgeMode: true })
  check(p.id === 'custom' && p.name === '阿鱼' && p.chat_style === CUSTOM_DEFAULTS.chatStyle, '自定义覆盖基础字段')
  check(p.lines && p.lines.idle && p.expressions && p.expressions.length, '保留底座 lines/expressions')
  check(p.court && p.court.enabled === true && p.court.scenes.includes('watching_video'), '法官模式生成 court 配置')
  const plain = mergeCustomPersona(base, { name: '阿鱼', judgeMode: false })
  check(!plain.court, '法官模式关闭时 court=null')
}
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  check(/\/pet\/persona\/custom/.test(idx), '有自定义人格 GET/POST 接口')
  /* ⭐ 2026-11-10 多人格：主存储改成一人格一文件（custom-personas/<id>.json），
     老文件 custom-persona.json 保留做迁移/兜底 —— 两个都要在。 */
  check(/custom-personas/.test(idx), '自定义人格存到 custom-personas/ 目录（一人格一文件）')
  check(/legacyCustomPersonaFile[\s\S]{0,60}custom-persona\.json/.test(idx), '老文件 custom-persona.json 仍保留（迁移兼容）')
  const cli = readFileSync(join(root, 'client.js'), 'utf8')
  /* 按钮文案从「保存自定义小鱼」改成「保存这个人格 / 保存改动」（多人格，不再只有一个） */
  check(/保存这个人格/.test(cli) && /保存改动/.test(cli), '面板有保存按钮（新建/编辑两种文案）')
  check(/法官模式/.test(cli), '面板有法官模式字段')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
