/**
 * tools/pet-call-isolation-test.mjs —— 豆包通话音频隔离回归线
 * 只读源码，不启动宿主。用法：node tools/pet-call-isolation-test.mjs
 *
 * 2026-11-20 主人：「还有跟豆包打电话的功能……不要让我跟小鱼的语音打扰到跟豆包的语音」。
 * 守住四件事：
 *   ① 普通 TTS 永远不进 CABLE（只有 audience='doubao' 的通话台词才进）
 *   ② 豆包通话时小鱼用物理麦，不用被切到 CABLE 的系统默认设备
 *   ③ 豆包说话时小鱼麦克风硬关，避免把豆包的声音录进来
 *   ④ 通话卡上的悄悄话不会打断她正在对豆包说的那句话
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const idx = read('index.js')
const pet = read('tools/pet-page/pet.js')
const dmpage = read('tools/pet-page/danmaku.html')
const worker = read('tools/pet-tts-worker.py')
const watch = read('tools/pet-call-watch.ps1')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('豆包通话：宿主状态')
check(/callAuto\.lastState = 'DIALING'/.test(idx), '拨号开始就写 DIALING，页面能先停旧语音')
check(/phase = on \? \(callAuto\.lastState \|\| 'WAITING'\) : 'NONE'/.test(idx), 'call.phase 写进状态文件')
check(/const greet = on \?/.test(idx)
  && /writeWinState\(\{ call: \{ on: Boolean\(on\), at: Date\.now\(\), peer: callAuto\.peer, phase, greet, prewarm \} \}\)/.test(idx),
  'call 状态同时带 phase 和开场白')
check(/const callOn = callActive\(\) \|\| \['DIALING', 'WAITING', 'SPEAKING', 'LISTENING'\]/.test(idx),
  '拨号中改称呼不会把 call.on 写成 false')

console.log('豆包通话：播放隔离')
check(/let callPhase/.test(pet), '页面有 callPhase 状态')
check(/function setVoiceCallMode\(on, phase, greetText\)/.test(pet), 'setVoiceCallMode 接收 phase 和开场白')
check(/const audience = \(opt && opt\.audience === 'doubao'\) \? 'doubao' : 'user'/.test(pet),
  'speak 接受 audience，默认 user')
check(/voiceQueue\.push\(\{ text: c, tune: tune \|\| null, sessionId: sid, audience, lineId \}\)/.test(pet),
  '队列项携带 audience 和整句标记')
check(/if \(audience === 'doubao'\)[\s\S]{0,220}playVoiceToCable/.test(pet),
  '只有 doubao 的队列项才调用 playVoiceToCable')
check(/function playDecodedSegment\(audioBuf, audience\)/.test(pet),
  'playDecodedSegment 也按 audience 决定是否进 CABLE')
check(/if \(audience === 'doubao'\)[\s\S]{0,220}playVoiceToCable/.test(pet),
  '三段播报/试听等默认路径不进 CABLE')
check(/speakOpt\.audience = 'doubao'/.test(pet), 'callLine 传给 speak 时带 doubao')
check(/const callLine = callModeOn && actSrc === 'call'/.test(pet), '只有 source=call 才算通话台词')

console.log('豆包通话：物理麦与悄悄话')
check(/function rememberRealMicDevice\(\)/.test(pet), '会记住物理麦克风 deviceId')
check(/savedMic !== 'default' && savedMic !== 'communications'/.test(pet), '不把 default/communications 别名当成物理麦')
check(/id === 'default' \|\| id === 'communications'/.test(pet), '枚举时排除 Chromium 默认设备别名')
check(/audio\.deviceId = \{ exact: realMicDeviceId \}/.test(pet), '通话时锁定物理麦，不跟随 CABLE 默认')
check(/if \(voiceCallMode\)[\s\S]{0,260}callPhase === 'DIALING'/.test(pet),
  '拨号/等接通时也拒绝开麦')
check(/if \(voiceCallMode\)[\s\S]{0,300}callPhase === 'SPEAKING'/.test(pet),
  '豆包说话时拒绝开麦')
check(/function voiceCallPauseMic\(\)/.test(pet), '有强行暂停悄悄话麦克风的函数')
check(/voiceCallPauseMic\(\)/.test(pet), '__DUCK__ 会调用 pauseMic')
check(/const userLabel = voiceCallMode \? '你（悄悄话）：' : '你：'/.test(pet),
  '悄悄话文字有明确标识')
check(/小鱼 · 悄悄话（豆包听不见）/.test(pet), '通话卡抬头会标悄悄话')
check(/voiceCallMode && !\(opt && \(opt\.callLine \|\| opt\.private\)\)/.test(pet), '通话中普通台词不出声，悄悄话例外')
check(/function voiceIsDoubaoHint/.test(pet), '能识别“跟豆包说…”的递话')
check(/\/pet\/call\/whisper/.test(pet), '悄悄话有独立接口')
check(/sayIt\(reply, \{ private: true, interrupt: true \}\)/.test(pet), '悄悄话回复只对主人出声')
check(/computeWhisperReply/.test(idx) && /path === '\/api\/deskpet\/pet\/call\/whisper'/.test(idx), '宿主有悄悄话回复路由')
check(/voiceStats\.cableSent/.test(pet), '有 cableSent 计数可验收')
check(/function cableGainFor\(/.test(pet) && /g\.gain\.value = gain/.test(pet),
  '送进 CABLE 的那一路按峰值归一（豆包 VAD 才不会判成她没在说）')
check(/const CABLE_SILENCE_MS = 250/.test(pet) && /const CABLE_KEEP_SILENCE_MS = 80/.test(pet)
  && /function tightenForCable\(/.test(pet) && /const tight = tightenForCable\(audioBuf, ac\)/.test(pet)
  && /s\.buffer = tight/.test(pet) && /cable 压静音/.test(pet),
  '送豆包那一路压掉句内长静音（「，」不再空 1 秒，豆包不会判她说完了）')

console.log('豆包通话：起音与完整性回归')
check(/callAckUntil/.test(pet) && /brain === 'call'/.test(pet)
  && /sayIt\(reply, \{ private: true \}\)/.test(pet),
  '拨号/通话指令回执走本地 private 播报（不再只冒泡）')
check(/if \(Date\.now\(\) >= callAckUntil\)/.test(pet),
  '进入通话模式时不会暂停正在播的拨号确认句')
check(/keepCurrent/.test(pet) && /__petPauseVoice\(\{ keepCurrent: true \}\)/.test(pet),
  '通话开始只保留确认句，拨号前排队的话不会跟进电话')
check(/lastSelfPartial/.test(idx) && /callSelfEcho\(partial\)/.test(idx),
  '自回声会留证据给 duck 计时器，不再误杀小鱼自己的话')
check(/strict = false/.test(pet) && /strict: true/.test(pet) && /部分语音段合成失败/.test(pet),
  '通话长句分段并行合成且要求整句完整')
check(/const CALL_WHOLE_MAX = 120/.test(pet) && /function splitCallParts\(/.test(pet)
  && /s\.length <= CALL_WHOLE_MAX \? \[s\] : splitSpeechParts\(s\)/.test(pet)
  && /const src = given \|\| \(callModeOn \? splitCallParts\(t\) : splitSpeechParts\(t\)\)/.test(pet),
  '通话台词整句不切（≤120 字一整段合成播完，拆点不可能有空档）')
check(!/CALL_FIRST_TARGET/.test(pet) && !/callModeOn \? splitCallParts\(t\) : \(given/.test(pet),
  '切段那套（首块挑 14 字标点 / 按逗号切小块）已经拆掉')
check(/callDuckPending/.test(pet) && /__petPauseVoice\(inCall \? \{ soft: true \} : undefined\)/.test(pet)
  && /softDuck/.test(pet) && /__petPauseVoice\(softDuck \? \{ soft: true \} : undefined\)/.test(pet),
  '__DUCK__ 通话里软停（activity 和 voice_pause_at 两条路都软）')
check(/function pauseCallForDuck\(/.test(pet) && /这一句作废/.test(pet)
  && !/resumeBuf/.test(pet) && !/resumeAt/.test(pet) && !/记住没念完的/.test(pet),
  '豆包插话时立刻停 + 整句作废（不续播，不攒 backlog）')
check(/const CALL_DUCK_MAX_MS = 30_000/.test(pet) && /callDuckTimer/.test(pet),
  '软停有兜底寿命（30 秒，真机豆包一段话 12~20 秒），不会无限憋死')
check(/function acceptCallDuck\(/.test(pet) && /lastDuckTs/.test(pet) && /callListenAt/.test(pet)
  && /if \(!acceptCallDuck\(text\)\) return/.test(pet),
  '同一条 __DUCK__ 只认一次：轮询重放不会把她反复停住（真机每 2 秒抽一次）')
check(/lastAppliedStateTs/.test(pet) && /状态快照回退丢弃/.test(pet),
  '状态快照单调：旧的迟到快照不会把通话模式按回去')
check(/const CALL_PENDING_LINES_MAX = 1/.test(pet) && /callLine 积压丢弃最旧一句/.test(pet)
  && /lineId/.test(pet),
  '待播通话句只留最新一句（一次只回一句，不攒 backlog）')
check(/const CALL_PENDING_REPLIES_MAX = 1/.test(idx) && /一次只回一句/.test(idx),
  '宿主补说队列也只留最新一条（一次只回一句）')
check(/callLine 重排队/.test(pet) && /callAbortTick/.test(pet),
  '通话句不会被 session 变化静默丢掉')
check(/prewarmCallText/.test(pet) && /j\.call\.greet/.test(pet)
  && /for \(const p of splitCallParts\(t\)\)/.test(pet),
  '页面收到 call.greet 后提前预热开场白（切块规则和 speak 一致）')
check(/ENQ_DEDUPE_MS/.test(dmpage) && /lastEnqText/.test(dmpage)
  && /弹幕重复丢弃/.test(dmpage),
  '全屏弹幕入口按文本去重：同一句 3 秒内只飘一次（不再 18 遍）')

console.log('豆包通话：预合成 + TTS 连接池（2026-11-29）')
check(/lastCallPrewarm/.test(pet) && /j\.call\.prewarm/.test(pet) && /prewarmCallText\(warm\)/.test(pet),
  '页面收到 call.prewarm 就先合成好（同一句只预热一次）')
check(/window\.__petPrewarmCallLine/.test(pet), '有手动预热入口 __petPrewarmCallLine（排障用）')
check(/预合成好：/.test(pet), '预热成功会写一行证据（跟后面的「首声」对得上）')
check(/const pushCallPrewarm = /.test(idx) && /pushCallPrewarm\(reply\)/.test(idx)
  && /const prewarm = on \? String\(callAuto\.prewarm \|\| ''\) : ''/.test(idx),
  '宿主算好回复就推给页面预热（PARTIAL 阶段就合成，不等豆包说完）')
check(/const CALL_PENDING_REPLIES_MAX = 1/.test(idx) && /一次只回一句/.test(idx),
  '宿主补说队列也只留最新一条（一次只回一句）')
check(/const CABLE_SILENCE_MS = 250/.test(pet) && /const CABLE_KEEP_SILENCE_MS = 80/.test(pet)
  && /function tightenForCable\(/.test(pet) && /s\.buffer = tight/.test(pet),
  '送豆包那一路把句内长静音压到 80ms（逗号处不再空 1 秒，豆包不会判她说完了）')
check(/class _Conn/.test(worker) && /class _Pool/.test(worker) && /KEEPALIVE_S/.test(worker)
  && /_keepalive/.test(worker),
  'TTS worker 常驻连接池 + 15 秒 ping 保活（每句省掉 1.2~1.6 秒跨境建连）')
check(/_edge_synthesize\(text, voice, rate, pitch, mp3_path, srt_path, timeout_s\)/.test(worker)
  && /via = "fallback"/.test(worker),
  '连接池任何一步失败都回退老路（绝不让语音变哑）')

console.log('豆包通话：字幕监听（SPEAKING 判定）')
/* 🔴 2026-11-29 真机踩的坑：这一版豆包**没有「打断豆包」按钮**，
   原来靠它判 SPEAKING ⇒ 永远判不出说话 ⇒ 没有 PARTIAL ⇒ 预合成不生效。 */
check(/hasSpeak/.test(watch) && /hasListen/.test(watch) && /elseif \(\$first\) \{ \$state = 'SPEAKING' \}/.test(watch),
  '没有「打断豆包」按钮时按「没有正在听标记」判 SPEAKING')
/* 🔴 同一天踩的第二个坑：这个脚本必须**纯 ASCII**。
   PowerShell 5.1 读无 BOM 脚本按 ANSI/GBK 解，中文注释会变乱码、甚至把 <# #> 提前截断
   ⇒ 脚本只输出 READY 就再也不出 STATE（真机复现过）。 */
check(!/[^\x00-\x7F]/.test(watch),
  '监听脚本是纯 ASCII（PowerShell 5.1 无 BOM 读中文会乱码、直接不出 STATE）')

console.log('豆包通话：真的挂断')
/* 🔴 2026-11-29 真机：挂断只清了我们自己的状态，**豆包那通电话一直没挂**。
   通话窗口留在那儿 ⇒ 下一次拨号 1~2 秒就被豆包关掉，连着失败三次，必须重启豆包。
   ⇒ 挂断时和拨号前都要把这个窗口关掉。 */
check(/const closeCallWindow = /.test(idx) && /CALL_HANGUP_PS/.test(idx)
  && /closeCallWindow\('hangup'\)/.test(idx) && /closeCallWindow\('dial-preclean'\)/.test(idx),
  '挂断 / 拨号前真的关掉豆包通话窗口（不然下一次拨号必被关，得重启豆包）')
check(/WM_CLOSE/.test(read('tools/pet-call-hangup.ps1')),
  '挂断脚本用 WM_CLOSE 关窗口（UIA 里没有挂断按钮，只有图片）')
check(!/[^\x00-\x7F]/.test(read('tools/pet-call-hangup.ps1')),
  '挂断脚本也是纯 ASCII')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
