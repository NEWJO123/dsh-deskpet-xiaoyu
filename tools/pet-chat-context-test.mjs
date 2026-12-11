// tools/pet-chat-context-test.mjs
// 守两件事（2026-11-12 主人报）：
//   ① 她看屏幕说的话必须进聊天上下文 —— 问「你上一句说了什么」要能答；
//   ② 右键主菜单/二级菜单必须按**真实屏幕可用区**夹，窗口有一截在屏幕外也不能超出屏幕。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const index = read('index.js')
const petjs = read('tools/pet-page/pet.js')

let pass = 0, fail = 0
const check = (v, m) => { v ? (pass++, console.log('  ✅ ' + m)) : (fail++, console.log('  ❌ ' + m)) }
console.log('聊天上下文 / 右键菜单屏幕边界（静态）\n')

/* ① 她说过的话进聊天上下文 */
check(/const recentSpoken = \[\]/.test(index), '有 recentSpoken 最近发言环')
check(/noteSpoken\(t, opt && opt\.source/.test(index), 'say() 出口会把每句话记进 recentSpoken')
check(/【你刚才真实说过的话/.test(index), '聊天 system 注入「你刚才真实说过的话」')
check(/const historyForModel = /.test(index) && /history: historyForModel/.test(index), '聊天 history 也插入她说过的 assistant 行')

/* ② 右键菜单按真实屏幕可用区夹 */
check(/function ctxSafeRect\(\)/.test(petjs), '有 ctxSafeRect（屏幕可用区）')
const showAt = petjs.indexOf('function showContextMenuAt')
const showBlock = showAt >= 0 ? petjs.slice(showAt, showAt + 5200) : ''
check(/ctxSafeRect\(\)/.test(showBlock) && /safe\.right - w/.test(showBlock) && /safe\.bottom - h/.test(showBlock), '主菜单定位用屏幕可用区夹')
const placeAt = petjs.indexOf('function placeCtxSub')
const placeBlock = placeAt >= 0 ? petjs.slice(placeAt, placeAt + 5200) : ''
check(/ctxSafeRect\(\)/.test(placeBlock) && /safe\.right - menuRight/.test(placeBlock), '二级菜单定位用屏幕可用区夹')
check(!/ctxMenuEl\.style\.(maxWidth|minWidth|left|top)\s*=/.test(placeBlock), '二级展开不写主菜单尺寸/位置（视觉一致）')
check(/fitsRight && fitsLeft/.test(placeBlock), '二级按左右实际空间选边')
check(/const maxLeft = Math\.max\(safe\.left, safe\.right - CTX_MENU_W - RESERVE\)/.test(showBlock) && /const minLeft = Math\.min\(safe\.right - w, safe\.left \+ RESERVE\)/.test(showBlock), '主菜单出现前就落进左右合法带')
check(/el\.style\.maxHeight = Math\.max\(120, safe\.bottom - safe\.top\)/.test(showBlock), '窗口可见高度不足时主菜单自动收高')
check(/function clampCtxMenu\(\)[\s\S]{0,500}ctxSafeRect\(\)/.test(petjs), 'clampCtxMenu 也按屏幕可用区夹')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
console.log('通过。')
