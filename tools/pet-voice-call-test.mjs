/**
 * tools/pet-voice-call-test.mjs —— 小鱼通话卡（豆包式语音会话）回归线
 * 只读源码，不启动宿主。用法：node tools/pet-voice-call-test.mjs
 *
 * 2026-11-20 主人：「豆包打电话的模式我觉得很自然」「做呗」。
 * 守住：宠物身边的状态卡 + 双方回显 + 可打断 + 挂断 + VAD 自动轮次 +
 *       常驻 ASR worker（不再每句重载模型）。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const html = read('tools/pet-page/index.html')
const css = read('tools/pet-page/pet.css')
const pet = read('tools/pet-page/pet.js')
const idx = read('index.js')
const py = read('tools/voice-transcribe.py')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('通话卡：DOM / 样式')
for (const id of ['voice-hud', 'voice-hud-label', 'voice-hud-user', 'voice-hud-pet', 'voice-hud-interrupt', 'voice-hud-hangup', 'voice-echo']) {
  check(new RegExp(`id="${id}"`).test(html), `有 #${id}`)
}
check(/#voice-hud\b/.test(css) && /#voice-echo\b/.test(css), '通话卡/回执有样式')
check(/left:\s*calc\(100% \+ 6px\)/.test(css), '通话卡贴在小鱼右侧')

console.log('通话卡：状态与轮次')
for (const fn of ['voiceCallStart', 'voiceCallHangup', 'voiceCallInterrupt', 'voiceCallAfterSend', 'voiceCallWaitIdle', 'voiceCallAfterMiss']) {
  check(new RegExp(`function ${fn}\\s*\\(`).test(pet), `有 ${fn}()`)
}
check(/VOICE_AUTO_STOP_MS = 1000/.test(pet), '判停静音约 1s（正常换气不切句）')
check(/VOICE_NO_SPEECH_MS = 6000/.test(pet), '没人声 6s 收起')
check(/voiceHudLine\('user', userLabel \+ text\)/.test(pet), '用户原话显示在通话卡')
check(/voiceHudLine\('pet', '小鱼：'/.test(pet), '小鱼回复显示在通话卡')
check(/voiceEchoShow\(text, userLabel\)/.test(pet), '识别结果同步写输入框回执')
check(/voiceHudState\('listening'/.test(pet) && /voiceHudState\('thinking'/.test(pet), '有在听/思考状态')

console.log('通话卡：常驻 ASR')
check(/\/pet\/voice\/warm/.test(idx) && /voiceWorkerWarm/.test(idx), '有预热接口')
check(/voiceWorkerTranscribe/.test(idx) && /voiceWorkerStart/.test(idx), '有常驻 worker 客户端')
check(/--serve/.test(py) && /def serve\(/.test(py), 'Python 支持 --serve worker 模式')
check(/voiceWorkerStop/.test(idx), '插件卸载会停 worker')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
