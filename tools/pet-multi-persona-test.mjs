/**
 * tools/pet-multi-persona-test.mjs —— 多自定义人格 / 属性字段 / 导出导入 的回归
 * ============================================================================
 * 主人 2026-11-10：
 *   「自定义人格是不是也可以除了设置也要有个入口或者方案来调节属性」
 *   「是不是可以自定义多个？」
 *
 * 这条测试守：
 *   ① 数据层：id 规则、字段清洗、上限、迁移兼容
 *   ② 存储层：一人格一文件、老文件迁移、删干净（不会"删了又回来"）
 *   ③ 接线：配置校验认自定义 id、状态文件带全部人格、页面/面板能切
 *   ④ 真的影响行为：人格字段里每一个都要有人读（不是摆设）
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-custom-persona.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('多自定义人格 / 属性调节\n')

const idx = read('index.js')
const client = read('client.js')
const pet = read('tools/pet-page/pet.js')
const brain = read('lib/pet-brain.mjs')

/* ── ① 数据层 ── */
console.log('1. 数据层')
{
  check(M.MAX_CUSTOM_PERSONAS >= 10, `上限 ${M.MAX_CUSTOM_PERSONAS} 个（够用且不会拖慢启动）`)
  check(M.MBTI_OPTIONS.includes('INFP') && M.MBTI_OPTIONS.includes('ESTJ'), 'MBTI 下拉有 16 型')
  check(M.MBTI_OPTIONS.includes(''), 'MBTI 可以「不指定」（不强迫主人选）')
  check(M.MBTI_OPTIONS.length === 17, `16 型 + 空 = ${M.MBTI_OPTIONS.length} 项`)

  /* id 规则 */
  check(M.isCustomPersonaId('custom'), "'custom' 是合法自定义 id（兼容老配置）")
  check(M.isCustomPersonaId('custom-2'), "'custom-2' 合法")
  check(M.isCustomPersonaId('custom-a1b2'), "'custom-a1b2' 合法")
  check(!M.isCustomPersonaId('infp'), '内置 id 不算自定义')
  check(!M.isCustomPersonaId('custom-'), "'custom-'（空后缀）非法")
  check(!M.isCustomPersonaId('../evil'), '路径穿越非法')
  check(!M.isCustomPersonaId('custom/../x'), '带斜杠非法')
  check(M.isPersonaId('infp') && M.isPersonaId('custom-3'), 'isPersonaId 两种都认')
  check(!M.isPersonaId('乱写'), '不认识的 id 不认')

  /* id 分配：第一个是 'custom'，之后递增且不撞 */
  check(M.newCustomPersonaId([]) === 'custom', '第一个自定义人格 id = custom（老配置不用改）')
  check(M.newCustomPersonaId(['custom']) === 'custom-2', '第二个 = custom-2')
  check(M.newCustomPersonaId(['custom', 'custom-2', 'custom-3']) === 'custom-4', '递增且跳过已用')
  const many = Array.from({ length: 25 }, (_, i) => (i === 0 ? 'custom' : 'custom-' + (i + 1)))
  const nid = M.newCustomPersonaId(many)
  check(M.isCustomPersonaId(nid) && !many.includes(nid), `id 全用满时仍能分配（得到 ${nid}）`)

  /* 字段清洗：脏数据一律丢掉 */
  const dirty = M.cleanCustomPersona({
    name: '  小美  ',
    mbti: 'enfp',
    tone: '乱写',
    tempo: '飞',
    chattiness: 99,
    questionRate: -5,
    emotionExposure: 2,
    smileTendency: -1,
    catchphrases: ['a', '', 'b', 'c', 'd'],
    taboo: 'x'.repeat(500),
    id: 'infp',                 // 脏字段：不许污染
    evil: '<script>',           // 未知键：丢掉
    judgeMode: 'yes',           // 不是 true 就是 false
  })
  check(dirty.name === '小美', '人格名去空格')
  check(dirty.mbti === 'ENFP', 'MBTI 大写归一')
  check(dirty.tone === 'gentle', '非法语气 → 默认（不崩）')
  check(dirty.tempo === 'normal', '非法节奏 → 默认')
  check(dirty.chattiness === 1, '主动程度钳在 0..1')
  check(dirty.questionRate === 0, '提问频率钳在 0..1')
  check(dirty.emotionExposure === 1, '情绪外露钳在 0..1')
  check(dirty.smileTendency === 0, '爱笑程度钳在 0..1')
  check(dirty.catchphrases.length === 3, '口头禅最多 3 个')
  check(dirty.taboo.length === 200, '禁区截断到 200 字')
  check(!('id' in dirty) && !('evil' in dirty), '未知键/外来 id 被丢掉（只留 schema 里的）')
  check(dirty.judgeMode === false, 'judgeMode 只认 true')

  /* 非法 MBTI 不猜 */
  check(M.cleanCustomPersona({ mbti: 'XXXX' }).mbti === '', '乱写的 MBTI → 空（不猜）')

  /* 13 个字段真的都在（自称/称呼/形象/声音已经不属于人格） */
  const KEYS = ['name', 'desc', 'mbti',
    'tone', 'tempo', 'chatStyle', 'catchphrases', 'questionRate',
    'emotionExposure', 'smileTendency', 'chattiness',
    'taboo', 'judgeMode']
  const missing = KEYS.filter((k) => !(k in M.CUSTOM_DEFAULTS))
  check(missing.length === 0, `13 个字段齐全（缺：${missing.join(',') || '无'}）`)
}

/* ── ② 落到人设里（不是摆设） ── */
console.log('\n2. 字段真的进人设')
{
  const doc = M.mergeCustomPersona({ speech: {}, mind: {} }, {
    name: '小美', mbti: 'ENFP',
    tone: 'energetic', tempo: 'fast', chatStyle: '短句', catchphrases: ['嘿嘿'],
    chattiness: 0.8, questionRate: 0.3,
    emotionExposure: 0.9, smileTendency: 0.8, taboo: '别说脏话',
    judgeMode: true,
  }, 'custom-2')
  check(doc.id === 'custom-2', 'id 用传入的（不是写死 custom）')
  check(doc.name === '小美' && doc.mbti === 'ENFP', '人格名/MBTI 落到人设')
  check(doc.speech.tone === 'energetic' && doc.speech.tempo === 'fast', '语气/节奏落到 speech')
  check(doc.speech.catchphrases[0] === '嘿嘿', '口头禅落到 speech')
  check(doc.mind.chattiness === 0.8, '主动程度落到 mind')
  check(doc.emotion.exposure === 0.9 && doc.emotion.smile === 0.8, '情绪外露/爱笑落到 emotion')
  check(doc.boundaries.taboo === '别说脏话', '禁区落到 boundaries')
  check(!('binding' in doc), '人格不再带形象/声音绑定')
  check(doc.court && doc.court.enabled === true, '法官模式开了就有 court')

  /* 三个新字段真的被提示词读（不然滑块等于没调） */
  check(/d\.emotion && typeof d\.emotion === 'object'/.test(brain), '提示词读 emotion（情绪外露/爱笑）')
  check(/d\.boundaries && d\.boundaries\.taboo/.test(brain), '提示词读 boundaries.taboo（禁区）')
  check(/【情绪分寸】/.test(brain) && /【绝对不说】/.test(brain), '提示词真的会写出「情绪分寸」「绝对不说」')
  check(/emotionExposure/.test(client) && /smileTendency/.test(client), '面板有情绪外露/爱笑滑块')
  check(/taboo/.test(client), '面板有「绝对不说」输入框')
}

/* ── ③ 存储层（一人格一文件） ── */
console.log('\n3. 存储层')
{
  check(/const customPersonaDir = join\(stateDir, 'custom-personas'\)/.test(idx),
    '自定义人格存在 custom-personas 目录（一人格一文件）')
  check(/customPersonaFileOf/.test(idx), '按 id 取文件（不是只有一个 custom-persona.json）')
  check(/legacyCustomPersonaFile/.test(idx), '保留老文件路径（迁移用）')
  check(/migrateLegacyCustomPersona/.test(idx), '有老单人格 → 新目录的迁移')
  check(/if \(existsSync\(target\)\) return/.test(idx), '迁移是幂等的（目标已存在就不动）')
  check(/listCustomPersonaIds/.test(idx), '能列出全部自定义人格')
  check(/deleteCustomPersonaById/.test(idx), '能删人格')
  /* 删 'custom' 时老文件也要删 —— 否则 listCustomPersonaIds 会把它认回来 */
  check(/if \(id === 'custom'\)[\s\S]{0,200}unlinkSync\(legacyCustomPersonaFile\)/.test(idx),
    "删 custom 时连老文件一起删（否则删了又回来）")
  /* 删的正是当前人格 ⇒ 切回 infp */
  check(/cfg\.petPersona === id[\s\S]{0,160}petPersona: 'infp'/.test(idx),
    '删掉当前人格时自动切回 infp（她不会变成一个不存在的人）')
}

/* ── ④ 接线：配置 / 状态 / 页面 / 面板 ── */
console.log('\n4. 接线')
{
  /* 配置校验：以前只认枚举里那一个 'custom'，多人格切不过去 */
  check(/isPersonaId\(c\.petPersona\)/.test(idx), '配置校验认任意自定义 id（不再是写死枚举）')
  check(!/ENUMS\.petPersona\.includes\(c\.petPersona\)/.test(idx), '不再用写死枚举挡自定义 id')
  check(/petPersona: \[\.\.\.BUILTIN_PERSONA_IDS\]/.test(idx), 'ENUMS.petPersona 只列内置（自定义走函数判）')
  /* 🔴 2026-11-10 真机抓到的 bug（不修就等于多人格完全不能用）：
   *   normalize() 里 `for (const [k, vals] of Object.entries(ENUMS)) if (!vals.includes(out[k]))`
   *   会把 'custom' / 'custom-2' 打回 infp —— 面板点了切人格、接口回 ok，
   *   但 persona 还是 infp（主人看到"点了没反应"）。
   *   修法是 petPersona 单独走 isPersonaId()。这条钉住它。 */
  check(/if \(k === 'petPersona'\)[\s\S]{0,200}isPersonaId\(out\[k\]\)/.test(idx),
    'normalize 对 petPersona 走 isPersonaId（否则自定义人格被打回 infp）')

  /* 状态文件：带全部人格 + MBTI */
  check(/\.\.\.listCustomPersonaIds\(\)/.test(idx), '状态文件列出全部自定义人格')
  check(/mbti: String\(doc\.mbti \|\| ''\)/.test(idx), '状态文件带每个人格的 MBTI')
  check(/personaCards/.test(idx), '状态文件带 personaCards（面板渲染用）')
  check(/mbtiOptions: MBTI_OPTIONS/.test(idx), '状态文件带 MBTI 下拉选项')

  /* 页面：认任意自定义 id */
  check(/\^custom\(\?:-\[a-z0-9\]/.test(pet), '页面认 custom-xxx 形状的 id')
  check(/rebuildPersonaSub/.test(pet), '右键人格二级菜单是动态的（自定义人格也能选）')
  check(/dynamic: 'personas'/.test(pet), '右键菜单声明了 dynamic personas')
  check(/persona-' \+ pid/.test(pet) || /data-act\^="persona-"/.test(pet), '勾选状态按实际菜单项算（不写死列表）')

  /* 面板：多人格 UI */
  check(/customList/.test(client) && /customMax/.test(client), '面板有人格列表 + 上限')
  check(/customEditId/.test(client), '面板能区分"新建"和"编辑"')
  check(/newCustomPersona/.test(client), '有「新建人格」')
  check(/copyCustomPersona/.test(client), '有「复制」（从已有人格起手）')
  check(/deleteCustomPersona/.test(client), '有「删除」')
  /* 🔴 2026-11-10 主人令：面板上删掉「导出」「导入」「从内置复制」「绑形象/绑声音」。
   *   后端接口保留（不影响数据），但**面板不许再有入口** —— 反向断言，加回来就红。
   *   ⚠️ 先剥注释再查：我自己在注释里写着"删掉从内置复制"，不剥会把注释当成按钮。 */
  const clientCode = client.replace(/\/\*[\s\S]*?\*\//g, ' ')
  check(!/exportCustomPersona/.test(clientCode), '面板没有「导出」入口（主人已删）')
  check(!/importCustomPersona/.test(clientCode), '面板没有「导入」入口（主人已删）')
  check(!/从内置复制/.test(clientCode), '面板没有「从内置复制」（主人已删）')
  check(!/customDraft\.skinId/.test(clientCode), '人格编辑器没有「绑形象」（已删）')
  check(!/customDraft\.voiceId/.test(clientCode), '人格编辑器没有「绑声音」（已删）')
  check(!/customDraft\.selfName/.test(clientCode) && !/customDraft\.address/.test(clientCode), '人格编辑器没有「自称/称呼你」（已删）')
  check(!/customDraft\.emotionExposure/.test(clientCode), '人格编辑器没有「情绪外露」滑块（已删）')
  check(/pet\/persona\/custom\/list/.test(client), '面板拉人格列表')
  check(/pet\/persona\/custom\/save/.test(client), '面板保存走多人格接口')
  check(/dp-custom-group/.test(client), '编辑器按四组分开（她是谁/怎么说话/她的情绪/她的边界）')

  /* 后端路由 */
  for (const p of ['list', 'save', 'delete', 'export', 'import']) {
    check(new RegExp(`/pet/persona/custom/${p}`).test(idx), `后端有 /pet/persona/custom/${p}`)
  }
  /* 上限真的会被拦 */
  check(/existing\.length >= MAX_CUSTOM_PERSONAS/.test(idx), '超过上限会被拦（说清"先删一个"）')

  /* 人格不该绑定形象/声音 */
  check(!/personaBinding/.test(idx), '后端不再传人格的形象/声音绑定')
  const castSrc = read('lib/pet-cast.mjs')
  check(!/ctx\.personaBinding/.test(castSrc), 'cast.resolve 不再认 personaBinding')
  check(!/personaSkin/.test(castSrc) && !/personaVoice/.test(castSrc), '人格不再有形象/声音绑定')
}

/* ── ⑤ 兼容：老配置一个字都不丢 ── */
console.log('\n5. 兼容')
{
  check(/mergeCustomPersona\([\s\S]{0,80}readCustomPersonaById\(pid\), pid\)/.test(idx), '老 id custom 仍然读得到（走同一个函数）')
  check(/existsSync\(legacyCustomPersonaFile\)/.test(idx), '老文件还在时会兜底读它')
  check(/out\.unshift\('custom'\)/.test(idx), '迁移失败时老人格仍出现在列表里')
  /* 老接口保留 */
  check(/req\.method === 'GET' && path === '\/api\/deskpet\/pet\/persona\/custom'/.test(idx), '老的 GET /persona/custom 还在')
  check(/req\.method === 'POST' && path === '\/api\/deskpet\/pet\/persona\/custom'/.test(idx), '老的 POST /persona/custom 还在')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 多人格/属性调节有一处没接上。')
  process.exit(1)
}
console.log('多自定义人格全过 ✅')
