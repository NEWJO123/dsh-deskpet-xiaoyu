/**
 * tools/pet-call-hangup-test.mjs —— 语音通话「挂得掉 / 不复读 / 不答上上段」回归线
 * 只读源码，不启动宿主。用法：node tools/pet-call-hangup-test.mjs
 *
 * 2026-11-21 主人连报三件：
 *   ①「我让她自己挂断，她挂断不了」
 *   ②「豆包，你还在吗？」刷了几分钟停不下来
 *   ③「聊天的时候她显示的是上上段聊天的问题」
 * 这份测试守住对应的根因，防止改回去。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const idx = read('index.js')
const pet = read('tools/pet-page/pet.js')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const section = (src, start, end) => {
  const a = src.indexOf(start)
  const b = end ? src.indexOf(end, a + start.length) : -1
  return a < 0 ? '' : src.slice(a, b > a ? b : a + 6000)
}

console.log('挂断：宿主必须有接口，而且真的清干净')
check(/path === '\/api\/deskpet\/pet\/call\/hangup'/.test(idx), '有 /pet/call/hangup 路由')
const hangupRoute = section(idx, "path === '/api/deskpet/pet/call/hangup'", 'path === \'/api/deskpet/pet/call/whisper\'')
check(/callWatchStop\(\)/.test(hangupRoute), '挂断会调 callWatchStop（杀监听 + 清状态）')
const stopFn = section(idx, 'const callWatchStop = () => {', 'const startDialDoubao')
check(/callAuto\.lastState = ''/.test(stopFn), 'callWatchStop 把 lastState 清空（不再残留 LISTENING）')
check(/callAuto\.nudgeCount = 0/.test(stopFn), 'callWatchStop 把 nudgeCount 归零')
check(/setCallState\(false\)/.test(stopFn), 'callWatchStop 会把 call.on 写成 false')
check(/globalThis\.__deskpetCallWatch = null/.test(idx), '插件加载时把上一任的监听令牌置空（旧 nudge 定时器立刻失效）')

console.log('复读：nudge 整通电话最多 3 次，而且不进对话历史')
const nudge = section(idx, 'const callNudgeTimer = setInterval', '}, 5000)')
check(!/callAuto\.history\.push/.test(nudge), 'nudge 不再写进 callAuto.history')
check(/nudgeCount \|\| 0\) >= 3/.test(nudge), '保留“最多 3 次”的硬上限')
check(!/豆包回应了 ⇒ 连喊计数清零/.test(idx), 'SPEAKING 时不再把 nudgeCount 清零（抖动不会变无限）')
check(!/豆包回话了 ⇒ 连喊计数清零/.test(idx), 'MSG 时不再把 nudgeCount 清零')
const resetCount = (idx.match(/callAuto\.nudgeCount = 0/g) || []).length
check(resetCount >= 2 && resetCount <= 4, `nudgeCount 只在开局/结束归零（实测 ${resetCount} 处）`)

console.log('上上段：同一句回复不许走两条通道')
check((idx.match(/noActivity: true/g) || []).length >= 8, '/pet/chat 的回复全部走 noActivity（不再写 activity 复读）')
const chatSend = section(pet, 'async function chatSend(text) {', '/* ⭐ 2026-11-08：原来这里是一段')
const aReply = chatSend.indexOf('lastReplyText = reply')
const aSay = chatSend.indexOf('sayIt(reply')
check(aReply > -1 && aSay > aReply, 'chatSend 先登记 lastReplyText，再开口（堵住状态轮询的抢跑）')
check(/t\.length >= 12 && normT === normSayText\(lastSayText\) && now - lastSayAt < 4000/.test(pet),
  'sayIt 长句去重窗口 4 秒（实测两条腿差 2 秒）')

console.log('挂断：页面点 🎤 / 语音说「挂了」都能挂')
const hangFn = section(pet, 'function voiceCallHangup() {', 'function voiceCallInterrupt')
check(/\/pet\/call\/hangup/.test(hangFn), '页面挂断会通知宿主 /pet/call/hangup')
check(/function voiceHangupIntent/.test(pet), '有 voiceHangupIntent（挂断意图）')
check(/voiceHangupIntent\(text\)/.test(pet), '语音识别结果会先判挂断意图')
check(/voiceHangupIntent\(t\)/.test(pet), '打字也会先判挂断意图')
check(/别\|不要\|不用\|先别\|不许/.test(pet), '「别挂 / 不要挂」不会被误判成挂断')

console.log('全双工：她说话时也能听，主人开口就抢话')
const afterSend = section(pet, 'async function voiceCallAfterSend(sent) {', 'function voiceCallAfterMiss')
check(/if \(voiceCallMode\) \{\s*await voiceCallWaitIdle\(my\)\s*\} else \{[\s\S]{0,300}voiceCallSleep\(400\)/.test(afterSend),
  '普通通话不再等她念完（只有豆包悄悄话才等）')
check(/voiceCallSleep\(400\)/.test(afterSend), '回包到 400ms 就重新开麦')
check(/function voiceLooksLikeSelfEcho/.test(pet) && /voiceLooksLikeSelfEcho\(text\)/.test(pet),
  '有自回声护栏（全双工不能把她自己的 TTS 当成主人说话）')
check(/interruptSpeech\(\)[\s\S]{0,200}speakQueue\.length = 0/.test(pet), '主人开口会打断她 + 清掉待播队列')

console.log('ASR：通话领域的词要认得')
check(/hotword = \[hotword, \.\.\.extra\]/.test(idx), '热词列表带领域词')
check(/界面.*通话.*挂断/.test(idx), '热词里有「界面/通话/挂断」')
check(/const fixAsrDomain = \(s\) =>/.test(idx) && /fixAsrDomain\(rawText\)/.test(idx),
  'SenseVoice 不吃热词 ⇒ 有领域纠错兜底（通话的见面 → 通话的界面）')
check(/通话\|电话\|聊天\|视频\|屏幕/.test(idx), '领域纠错只在明确语境生效，不误伤真的「见面」')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
