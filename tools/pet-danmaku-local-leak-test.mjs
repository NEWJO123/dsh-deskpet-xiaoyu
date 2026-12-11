// tools/pet-danmaku-local-leak-test.mjs —— 全屏弹幕时局域层不许漏字
// 主人原话：「现在开着全局弹幕，关闭预设，时不时局域弹幕会冒出来一节字体」
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const src = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8').replace(/\r\n/g, '\n')
let ok = 0, bad = 0
const t = (name, cond) => { cond ? (ok++, console.log('  ✅ ' + name)) : (bad++, console.log('  ❌ ' + name)) }

const between = (a, b) => {
  const i = src.indexOf(a); const j = src.indexOf(b, i + a.length)
  return i >= 0 && j > i ? src.slice(i, j) : ''
}

console.log('全屏 / 局域分流检查\n')
const emit = between('function emitDanmaku(item)', 'function pumpDanmaku')
t('emitDanmaku 全屏模式直接拒绝本地绘制', /if \(danmakuMode === 'full'\) return false/.test(emit))

const speak = between('function speakViaDanmaku(text)', 'function resetDanmakuPhrases')
t('speakViaDanmaku 全屏模式不画局域、改发全屏页', /if \(danmakuMode === 'full'\) \{[\s\S]{0,300}pet:saydm:[\s\S]{0,120}return/.test(speak))

const react = between('function chatDanmakuReact', 'function splitForDanmaku')
t('chatDanmakuReact 全屏模式不补局域短评', /if \(danmakuMode === 'full'\) return 0/.test(react))

const push = between('function pushLiveDanmakuText', 'const pinEl')
t('pushLiveDanmakuText 全屏模式不进局域队列', /if \(danmakuMode === 'full'\) return/.test(push))

const poll = between('async function pollCompanionDm', '/* ══════════════════════════════════════════════════════════════════════\n   重要信息播报')
t('pollCompanionDm 只在 local 模式入本窗口队列', /const show = danmakuMode === 'local'/.test(poll))

const flush = between('function companionDmFlush', 'function companionDmEnqueue')
t('companionDmFlush 非 local 模式清队列', /if \(danmakuMode !== 'local'\) \{ companionDmQ\.length = 0/.test(flush))

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
process.exit(bad ? 1 : 0)
