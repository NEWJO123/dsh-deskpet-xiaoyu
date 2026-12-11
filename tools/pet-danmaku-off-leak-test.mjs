/**
 * tools/pet-danmaku-off-leak-test.mjs —— 弹幕总开关 off 的硬闸
 * ============================================================================
 * 主人 2026-11-12 报：「现在弹幕明明是关闭的，但是局域弹幕会弹出来」
 *
 * 真因不是开关没写进配置，而是页面里几条“她的话必须看得见”的旧兜底：
 *   · speakViaDanmaku 看到 display:none 就临时把局域层点亮；
 *   · chatDanmakuReact / pushLiveDanmakuText 只挡 full，不挡 off；
 *   · danmakuChatEnabled 还会被旧配置 chatViaDanmaku 绕过。
 *
 * 这份测试守：
 *   ① off 时 speakViaDanmaku 第一行就 return；
 *   ② off 时 pushLiveDanmakuText / chatDanmakuReact / emitDanmaku 都不发；
 *   ③ off 时任何旧配置都不能让 danmakuChatEnabled 返回 true；
 *   ④ off 时泵不会启动。
 *
 * 用法：node tools/pet-danmaku-off-leak-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8').replace(/\r\n/g, '\n')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

const grab = (re, name) => {
  const m = petjs.match(re)
  if (!m) { console.log(`抠不出 ${name}`); process.exit(1) }
  return m[0]
}

console.log('弹幕 off 硬闸（主人：关了就不许弹）\n')

const speak = grab(/function speakViaDanmaku\(text\) \{[\s\S]*?\n\}/, 'speakViaDanmaku')
const pushLive = grab(/function pushLiveDanmakuText\(text\) \{[\s\S]*?\n\}/, 'pushLiveDanmakuText')
const chatReact = grab(/function chatDanmakuReact\(reply, userText, chats\) \{[\s\S]*?\n\}/, 'chatDanmakuReact')
const chatEnabled = grab(/function danmakuChatEnabled\(\) \{[\s\S]*?\n\}/, 'danmakuChatEnabled')
const emit = grab(/function emitDanmaku\(item\) \{[\s\S]*?\n\}/, 'emitDanmaku')
const pump = grab(/function pumpDanmaku\(\) \{[\s\S]*?\n\}/, 'pumpDanmaku')
const startPump = grab(/function startDanmakuPump\(\) \{[\s\S]*?\n\}/, 'startDanmakuPump')
const setChat = grab(/function setChatViaDanmaku\(on\) \{[\s\S]*?\n\}/, 'setChatViaDanmaku')

/* ① speakViaDanmaku：必须在 full 分支之前判 off */
{
  const offAt = speak.indexOf("danmakuMode === 'off'")
  const fullAt = speak.indexOf("danmakuMode === 'full'")
  if (offAt >= 0 && fullAt >= 0 && offAt < fullAt) ok('speakViaDanmaku 先判 off，再判 full')
  else bad('speakViaDanmaku 没有把 off 放在 full 前面 ⇒ off 还会走局域亮屏兜底')
  if (/if \(danmakuMode === 'off'\) return/.test(speak)) ok('speakViaDanmaku off 直接 return')
  else bad('speakViaDanmaku off 没有直接 return')
}

/* ② 其他出口都要挡 off */
{
  if (/if \(danmakuMode === 'off'\) return/.test(pushLive)) ok('pushLiveDanmakuText 挡 off')
  else bad('pushLiveDanmakuText 没挡 off')
  if (/if \(danmakuMode === 'off'\) return 0/.test(chatReact)) ok('chatDanmakuReact 挡 off')
  else bad('chatDanmakuReact 没挡 off')
  if (/if \(danmakuMode === 'off'\) return false/.test(emit)) ok('emitDanmaku 挡 off')
  else bad('emitDanmaku 没挡 off')
  if (/if \(danmakuMode === 'off'\) return/.test(pump)) ok('pumpDanmaku 挡 off')
  else bad('pumpDanmaku 没挡 off')
  if (/if \(danmakuMode === 'off'\) return/.test(startPump)) ok('startDanmakuPump 挡 off')
  else bad('startDanmakuPump 没挡 off')
}

/* ③ 旧配置 chatViaDanmaku 不能绕过 off —— 真跑这个函数 */
{
  const sandbox = { danmakuMode: 'off', chatViaDanmaku: true }
  const ctx = vm.createContext(sandbox)
  vm.runInContext(chatEnabled, ctx)
  const offWithLegacy = vm.runInContext('danmakuChatEnabled()', ctx)
  if (offWithLegacy === false) ok('off + chatViaDanmaku=true 仍返回 false')
  else bad('旧配置 chatViaDanmaku 还能绕过 off')

  sandbox.danmakuMode = 'local'
  if (vm.runInContext('danmakuChatEnabled()', ctx) === true) ok('local 时聊天弹幕开启')
  else bad('local 时聊天弹幕被误关')

  sandbox.danmakuMode = 'full'
  if (vm.runInContext('danmakuChatEnabled()', ctx) === true) ok('full 时聊天弹幕开启')
  else bad('full 时聊天弹幕被误关')
}

/* ④ 旧按钮也不能把局域层点亮 */
{
  if (/chatViaDanmaku && danmakuMode !== 'off' && danmakuEl\.style\.display === 'none'/.test(setChat)) {
    ok('setChatViaDanmaku 不会在 off 时点亮局域层')
  } else {
    bad('setChatViaDanmaku 仍可能在 off 时点亮局域层')
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
