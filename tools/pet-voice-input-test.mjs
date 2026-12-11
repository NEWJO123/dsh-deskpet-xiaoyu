/**
 * tools/pet-voice-input-test.mjs —— 语音输入（麦克风 → 本地转写）回归线
 * 只读源码，不启动宿主。用法：node tools/pet-voice-input-test.mjs
 *
 * 2026-11-20 主人：「用麦克风说话但是小鱼好像听不见也识别不了我说什么」。
 * 真因是 /pet/voice 用 readPostBody 默认 8KB 上限，正常一句话的 base64
 * 超过 8KB 就被截断成空 body。这里把关键修复钉死，防止回退。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const idx = read('index.js')
const pet = read('tools/pet-page/pet.js')
const css = read('tools/pet-page/pet.css')
const py = read('tools/voice-transcribe.py')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('语音输入：服务端收包')
check(/path === '\/api\/deskpet\/pet\/voice'[\s\S]{0,600}readPostBody\(req,\s*10 \* 1024 \* 1024\)/.test(idx),
  '/pet/voice 用 10MB 上限（不是默认 8KB）')
check(!/path === '\/api\/deskpet\/pet\/voice'[\s\S]{0,300}readPostBody\(req\)/.test(idx),
  '/pet/voice 不再用默认 8KB')

console.log('语音输入：前端录音')
check(/mediaRec\.start\(250\)/.test(pet), 'MediaRecorder 用 250ms timeslice 持续收块')
check(/requestData/.test(pet), 'stop 前 requestData 补最后一块')
check(/finalizeVoiceRecording/.test(pet), '统一在 onstop 里收尾')
check(/VOICE_AUTO_STOP_MS/.test(pet) && /voiceSilenceSince/.test(pet), '静音自动收尾')
check(/getByteTimeDomainData/.test(pet), 'AnalyserNode 真实音量')
check(/voiceHeardSound/.test(pet), '区分「没听到声音」和「没听清」')
check(/mediaStream\.getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\)/.test(pet), '麦克风轨道最终会释放')
check(/--mic-scale/.test(css), '状态点跟着音量呼吸')

console.log('语音输入：本地转写')
check(/min_silence_duration_ms=500/.test(py), 'faster-whisper 回退保留 500ms VAD')
check(/condition_on_previous_text=False/.test(py), '单条指令关闭跨段上下文')
check(/hotwords=/.test(py), '支持名字热词（小鱼不再听成小雨）')
check(/asr-models/.test(idx) && /sensevoice/i.test(idx), '有 SenseVoice 模型时自动优先')
check(/faster-whisper-base/.test(idx), '没有 SenseVoice 时回退 base 模型')
check(/from_sense_voice/.test(py) && /sherpa_onnx/.test(py), 'SenseVoice 中文专模接入（sherpa-onnx）')
check(/language=language/.test(py), 'SenseVoice 固定中文，不靠自动猜语言')
check(/zhconv|to_simplified/.test(py), '识别结果统一转简体中文')
check(/initial_prompt=.*简体中文/.test(py), 'whisper 回退也要求简体中文')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
