/**
 * tools/pet-skin-voice-test.mjs —— 形象卡的声音到底有没有真的用上
 * ============================================================================
 * 2026-11-07 主人：「你再仔细检查下形象卡下面的声音，使用上是不是有问题」
 *
 * 实测坐实的毛病（不是猜的）：
 *   ① 🔴 内置小鱼的声音**被忽略**：lib/pet-skin.mjs 的 voiceIdFor 只查 `r.skins[skinId]`，
 *      而内置小鱼存在 `r.builtin` 里 ⇒ 卡上选什么声音都不生效。
 *      最坑的是**半生效**：同文件的 voicePitchFor / updateSettings 都认 builtin
 *      ⇒ 内置小鱼的「音调」生效、「声音」不生效。
 *      实测：同一个 voiceIdFor，导入形象返回 "default"，builtin 返回 ""。
 *   ② 🔴 「跟人格」≡「不绑定（用全局声音）」：personaVoices 永远为空，
 *      唯一能写它的 personaVoice() 从没被调用过 ⇒ 两个名字一个声音。
 *   ③ 🔴 形象卡的声音下拉只有档案、没有音色 ⇒ 新用户只有三个等价选项。
 *   ④ 🔴 试听 ≠ 实际发声：试听在前端自己找档案、运行时在后端解析，两套逻辑。
 *   ⑤ ⚠ /pet/skin/bind 不认内置小鱼（报"没有这个形象：builtin"）。
 *   ⑥ ⚠ 音调滑块只在 mouseUp 保存 ⇒ 拖到滑块外松手会丢。
 *
 * 这个测试守整改后的样子。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

console.log('形象卡的声音：设了到底用没用上\n')

/* ── ① 内置小鱼的声音不再被忽略 ───────────────────────────────────── */
console.log('1. 内置小鱼的声音')
{
  const { createSkins } = await import(pathToFileURL(join(root, 'lib', 'pet-skin.mjs')).href)
  const DIR = mkdtempSync(join(tmpdir(), 'pet-voice-'))
  try {
    const stateDir = join(DIR, 'state')
    const pluginDir = join(DIR, 'plugin')
    mkdirSync(join(stateDir, 'skins'), { recursive: true })
    mkdirSync(join(pluginDir, 'assets', 'pet', 'sprite'), { recursive: true })
    writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'manifest.json'), '{}', 'utf8')
    const skins = createSkins({ stateDir, pluginDir })

    /* 造一个导入形象 + 给内置小鱼设一个音色 */
    mkdirSync(join(stateDir, 'skins', 'skin-x'), { recursive: true })
    writeFileSync(join(stateDir, 'skins', 'skin-x', 'manifest.json'), '{"id":"skin-x","name":"测试鱼"}', 'utf8')
    const reg = skins.readRegistry()
    reg.skins['skin-x'] = { ...(reg.skins['skin-x'] || {}), id: 'skin-x', name: '测试鱼', voiceId: '@persona', voicePitch: '' }
    reg.builtin = { ...(reg.builtin || {}), id: 'builtin', name: '默认小鱼', voiceId: 'zh-CN-YunxiNeural', voicePitch: '+8Hz' }
    skins.writeRegistry(reg)

    const vBuiltin = skins.voiceIdFor({ persona: 'infp', skinId: 'builtin' })
    const vSkin = skins.voiceIdFor({ persona: 'infp', skinId: 'skin-x' })
    is(vBuiltin === 'zh-CN-YunxiNeural', `内置小鱼的声音被认出来了（${vBuiltin}）`)
    is(vSkin === '' , '导入形象「跟人格」⇒ 空（personaVoices 空）')

    /* 音调也要认 builtin（本来就没问题，守住别回退） */
    is(skins.voicePitchFor('builtin') === '+8Hz', '内置小鱼的音调照样生效（音调一直是好的）')
    skins.updateSettings('builtin', { voiceRate: '+15%' })
    is(skins.voiceRateFor('builtin') === '+15%', '内置小鱼的语速覆盖也能生效')

    /* 改内置小鱼的声音 ⇒ 立刻读得到 */
    skins.updateSettings('builtin', { voiceId: 'zh-CN-XiaoxiaoNeural' })
    is(skins.voiceIdFor({ persona: 'infp', skinId: 'builtin' }) === 'zh-CN-XiaoxiaoNeural',
      '改完内置小鱼的声音，解析结果跟着变（真生效了，不是存了不用）')

    /* 「跟人格」vs「不绑定」必须能分开
     * ⚠️ 先把内置小鱼的声音设回「跟人格」，否则它自己的声音会盖住人格的声音。 */
    skins.updateSettings('builtin', { voiceId: '@persona' })
    skins.setPersonaVoice('infp', 'zh-CN-YunyangNeural')
    const p1 = skins.voiceIdFor({ persona: 'infp', skinId: 'builtin' })
    const reg2 = skins.readRegistry()
    reg2.builtin.voiceId = ''
    skins.writeRegistry(reg2)
    const p2 = skins.voiceIdFor({ persona: 'infp', skinId: 'builtin' })
    is(p1 === 'zh-CN-YunyangNeural', `「跟人格」⇒ 拿到人格配的声音（${p1}）`)
    is(p2 === '', '「不绑定」⇒ 空（回落全局声音）')
    is(p1 !== p2, '「跟人格」和「不绑定」不再是同一个声音（原来永远相等）')
  } finally { rmSync(DIR, { recursive: true, force: true }) }
}

/* ── ② 音色可以直接用（不必先建档案） ─────────────────────────────── */
console.log('\n2. 音色目录')
{
  const { createVoiceProfiles } = await import(pathToFileURL(join(root, 'lib', 'pet-voice.mjs')).href)
  const DIR = mkdtempSync(join(tmpdir(), 'pet-cat-'))
  try {
    const catalog = [
      { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', tag: '女·温暖' },
      { id: 'zh-CN-YunxiNeural', name: '云希', tag: '男·阳光' },
    ]
    const voices = createVoiceProfiles({ stateDir: DIR, catalog })
    is(voices.list().length === 1, '没有档案文件时只有兜底的 default 档案')
    const p = voices.get('zh-CN-XiaoxiaoNeural')
    is(p && p.voice === 'zh-CN-XiaoxiaoNeural', '音色能直接当档案用（不用先建档案）')
    is(p && p.name.includes('晓晓'), '音色有中文名')
    is(voices.get('不存在的') === null, '不认识的 id 仍然是 null')
    is(voices.catalog().length === 2, '音色目录能取出来（面板下拉要用）')
  } finally { rmSync(DIR, { recursive: true, force: true }) }
}

/* ── ③④ 试听走的是后端解析（不可能和实际分叉） ───────────────────── */
console.log('\n3. 试听 = 实际发声')
{
  const idx = read('index.js')
  is(/pet\/skin\/voice\/resolve/.test(idx), '后端有"这张卡实际会用哪个声音"的接口')
  is(/skins\.voiceIdFor\(\{ persona, skinId: id \}\)/.test(idx), '接口用的是和运行时同一个 voiceIdFor')
  is(/skins\.voicePitchFor/.test(idx), '接口也取形象卡的音调覆盖')
  is(/skins\.voiceRateFor/.test(idx), '接口也取形象卡的语速覆盖')
  const client = read('client.js')
  is(/jget\('\/pet\/skin\/voice\/resolve\?id='/.test(client), '试听改成问后端（不再前端自己找档案）')
  is(!/profiles\.find\(\(v\) => v\.id === \(s\.voiceId \|\| ''\)\)/.test(client),
    '前端那套自己找档案的旧逻辑删了（两份逻辑就是分叉的根源）')
}

/* ── ② 面板：下拉列音色 + 「她是谁」下面不再有语音绑定 ──────────────── */
console.log('\n4. 面板')
{
  const client = read('client.js')
  is(/const voiceOptionsFor = \(s, voiceProfiles, catalog, ctx\)/.test(client), '有"音色 + 档案"下拉的构造器')
  is(/optgroup/.test(client), '下拉用了分组（音色 / 语音档案）')
  /* 🔴 2026-11-07 主人定夺：「她是谁下面的语音绑定，多余了」⇒ 必须已删。 */
  is(!/personaVoice\(id, e\.target\.value\)/.test(client), '「她是谁」下面的语音绑定已删（人格卡不再有声音下拉）')
  is(!/哪个性格用什么声音/.test(client), '那段标题文案也删干净了')
  is(/voiceCatalog: \(voiceCfg && voiceCfg\.voices\) \|\| \[\]/.test(client), '音色目录传给了形象卡和绑定表')
  is(/跟性格（/.test(client), '「跟性格」写清楚了它跟谁')
  /* ⑤ bind 认 builtin */
  const skin = read('lib/pet-skin.mjs')
  is(/const isBuiltin = id === BUILTIN_ID/.test(skin), 'bind() 认内置小鱼')
  /* ⑥ 音调兜底 */
  is(/onPointerUp: \(e\) => onPatch\(s\.id, \{ voicePitch/.test(client), '音调滑块加了 pointerup 兜底（拖到外面松手不丢）')
  is(/onPointerUp: \(e\) => onPatch\(s\.id, \{ voiceRate/.test(client), '语速滑块也加了 pointerup 兜底')
  const skinCardSrc = client.slice(client.indexOf('function SkinCard'), client.indexOf('function BuiltinSkinCard'))
  is(/dp-advanced-open/.test(skinCardSrc) && !/h\('details'/.test(skinCardSrc), '形象卡高级声音默认展开（不再 details 折叠）')
}

/* ── ⑤ 同族：兜底值三处必须一致（danmakuForm） ─────────────────────── */
console.log('\n5. 兜底值一致性')
{
  const idx = read('index.js')
  /* schema 默认 'mix'、DEFAULTS 'mix'、推给运行时的两处也得是 'mix'。
   * 原来那两处写的是 'scroll' ⇒ 新装（配置里还没这个键）时
   * 面板显示"混合"、实际在"飘过"。 */
  is(/petDanmakuForm: z\.string\(\)\.default\('mix'\)/.test(idx), 'schema 默认是 mix')
  const fallbacks = [...idx.matchAll(/danmakuForm: String\(cfg\.petDanmakuForm \|\| '(\w+)'\)/g)].map((m) => m[1])
  is(fallbacks.length === 2, '推给运行时的两处兜底都在（窗口状态 + /state）')
  is(fallbacks.every((f) => f === 'mix'), `两处兜底都是 mix（实际是 ${fallbacks.join(',')}）`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 形象卡的声音还是"设了不生效"。')
  process.exit(1)
}
console.log('形象卡的声音全过 ✅')
