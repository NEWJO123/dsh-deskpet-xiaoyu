/**
 * tools/pet-voice-source-test.mjs —— 语音重设计（微软 / 第三方在线 / 本地 + 获取模型）
 * ============================================================================
 * 2026-11-07 主人：
 *   「语音首先最重要是简洁易懂，其次才是功能；要有现在的微软语音、第三方接入入口
 *    （网站+本地）、可以获取模型」
 *
 * 守：
 *   ① 后端 provider 三选一（edge / openai-compatible / local）
 *   ② 本地服务可以没有 API Key
 *   ③ /pet/voice/models 真的存在，会试 /v1/models 和 /models
 *   ④ 面板三级来源按钮 + 获取模型 + 保存/试听
 *   ⑤ 形象卡的「音色与档案」概念真的删了（不再两套东西管同一件事）
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const is = (c, m) => (c ? ok(m) : bad(m))

console.log('语音来源重设计\n')

const idx = read('index.js')
is(/const VOICE_PROVIDERS = \['edge', 'openai-compatible', 'local'\]/.test(idx), '后端支持三种来源（含 local）')
is(/path === '\/api\/deskpet\/pet\/voice\/models'/.test(idx), '有获取模型接口')
is(/apiBase \+ '\/v1\/models'/.test(idx) && /apiBase \+ '\/models'/.test(idx), '获取模型会试两种常见路径')
is(/微软语音（免 Key，默认）/.test(idx) && /本地服务（GPT-SoVITS/.test(idx), '面板拿到的来源标签是人话')

const tts = read('lib/pet-tts.mjs')
is(/String\(o\.provider \|\| ''\) !== 'local'/.test(tts), '本地服务允许不填 API Key')
is(/tts\$\/i\.test\(baseRaw\)/.test(tts), '本地服务地址可以填到 /tts')

const client = read('client.js')
is(/'edge', label: '微软语音'/.test(client), '面板：微软语音')
is(/'openai-compatible', label: '第三方在线'/.test(client), '面板：第三方在线')
is(/'local', label: '本地服务'/.test(client), '面板：本地服务')
is(/fetchVoiceModels/.test(client) && /获取模型/.test(client), '有「获取模型」按钮和处理函数')
is(!/音色与档案/.test(client), '「音色与档案」入口已删除（语音只留一套）')
is(/高级：声音/.test(client), '音调/试听台词收进高级，不打扰主流程')
is(/voiceModels/.test(client), '拿到的模型列表真的用于下拉')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
