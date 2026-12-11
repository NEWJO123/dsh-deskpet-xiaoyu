/**
 * tools/pet-env-check-test.mjs
 * ============================================================================
 * 主人 2026-11-21：「①ASR 模型 ②sherpa-onnx 包 ③麦克风，补上吧」
 *
 * 补之前体检只有 9 项，**语音输入链路上最容易静默失效的三环一项都没查**：
 * 模型没了、包没装、麦克风没有 —— 开麦没反应，但体检全绿，根本查不出坏在哪。
 *
 * 这个测试锁死这三项：在 items 里、检测函数真的写了、而且判据是对的。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'index.js'), 'utf8')

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

console.log('── 体检必须有语音输入这三项 ──')
{
  check(/envItem\('asr_model',\s*'语音识别模型/.test(src), 'ASR 模型这一项在体检里')
  check(/envItem\('asr_pkg',\s*'语音识别引擎/.test(src), '识别引擎（sherpa-onnx）这一项在体检里')
  check(/envItem\('mic',\s*'麦克风'/.test(src), '麦克风这一项在体检里')

  /* 三项都要有"缺了会怎样"和"怎么修" —— 主人要的是能自己看懂 */
  for (const id of ['asr_model', 'asr_pkg', 'mic']) {
    const at = src.indexOf(`envItem('${id}'`)
    const block = src.slice(at, at + 1200)
    check(/affects:\s*'/.test(block), `${id}：写了"缺了会怎样"`)
    check(/guide:/.test(block), `${id}：有修复指引`)
  }
}

console.log('')
console.log('── 检测函数本身 ──')
{
  check(/const envDetectAsrModel = /.test(src), '有 envDetectAsrModel')
  check(/const envDetectAsrPkg = /.test(src), '有 envDetectAsrPkg')
  check(/const envDetectMic = /.test(src), '有 envDetectMic')

  /* ASR 模型：SenseVoice 优先，whisper 兜底 */
  const m = src.slice(src.indexOf('const envDetectAsrModel = '), src.indexOf('const envDetectAsrPkg = '))
  check(/sensevoice/i.test(m), '优先认 SenseVoice')
  check(/model\.int8\.onnx/.test(m) && /model\.onnx/.test(m), '认 int8 / 普通 onnx 两种文件名')
  check(/tokens\.txt/.test(m) || /whisper-models/.test(m), '有 whisper 兜底路径')
  check(/faster-whisper-base/.test(m), '认 faster-whisper base')

  /* 包：必须用 voice-venv 的 python，不是系统 python */
  const p = src.slice(src.indexOf('const envDetectAsrPkg = '), src.indexOf('const envDetectMic = '))
  check(/voiceModelInfo\(\)/.test(p), '包检测用的是 voiceModelInfo 给的 python（voice-venv）')
  check(/sherpa_onnx/.test(p) && /faster_whisper/.test(p), '两个引擎都探')

  /* 麦克风：虚拟回环不算，中文名要能匹配（UTF-8 输出） */
  const c = src.slice(src.indexOf('const envDetectMic = '), src.indexOf('const envItem = '))
  check(/CABLE\|VB-Audio\|Virtual\|Steam Streaming/.test(c), '排除虚拟回环（CABLE/VB-Audio/Steam Streaming）')
  check(/麦克风\|Microphone\|Mic/.test(c), '中英文设备名都认')
  check(/OutputEncoding=\[Text\.Encoding\]::UTF8/.test(c), 'PowerShell 强制 UTF-8 输出（中文设备名不乱码）')
}

console.log('')
console.log('── 面板图标 ──')
{
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  for (const id of ['asr_model', 'asr_pkg', 'mic']) {
    check(new RegExp(`${id}:\\s*I\\.`).test(client), `面板有 ${id} 的图标`)
  }
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
