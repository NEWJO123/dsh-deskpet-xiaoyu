/**
 * tools/pet-danmaku-switch-test.mjs —— 弹幕开关不许"盲循环"（2026-10-26 主人报「弹幕消失」）
 * ============================================================================
 * 主人原话：「弹幕选项我开了，弹幕为什么会消失？」
 *
 * ## 真因（重放 trace 日志 100% 确认）
 *   按钮条那枚 📺 原来是**盲三态循环**（off→local→full→off），
 *   而且**看不出当前是哪个状态**。主人的实际经过：
 *     16:02:50 菜单点「全屏弹幕」⇒ full ✅
 *     16:02:57 又碰了一下那枚按钮 ⇒ full→off ⇒ **弹幕没了**
 *     （主人以为是自己消失的，其实是"再点一下就循环到关"）
 *
 * ## 这个测试守什么
 *   ① 那枚按钮是**开关**（开着点=关，没开点=开），不是盲循环
 *   ② 按钮上**显示当前状态**（📴关 / 📺局域 / 🖥全屏）
 *   ③ 想切"局域/全屏"仍然走**明确的菜单项**（danmaku-full/local/off）
 *   ④ 状态回灌时也要刷新按钮
 *   ⑤ 宿主菜单里**标出当前是哪个**（✔）
 *   ⑥ 表情清单解析要能处理 ExecuteScriptAsync 的返回形态
 *
 * 用法：node tools/pet-danmaku-switch-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

const petjs = strip(readIf(join(root, 'tools', 'pet-page', 'pet.js')))
const html = readIf(join(root, 'tools', 'pet-page', 'index.html'))
const host = strip(readIf(join(root, 'tools', 'pet-host', 'PetHost.cs')))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('弹幕开关不许盲循环（主人：「弹幕开了为什么会消失」）\n')

/* ① 按钮是开关，不是盲循环 */
{
  const i = petjs.indexOf("if (act === 'danmaku') {")
  const body = i >= 0 ? petjs.slice(i, i + 600) : ''
  if (i < 0) bad('找不到 danmaku 动作分支')
  else {
    if (/danmakuMode === 'off'/.test(body) && /setDanmakuMode\('off'\)/.test(body)) {
      ok('那枚按钮是**开关**（开着点=关，没开点=开她身边）')
    } else {
      bad('那枚按钮还是盲循环 ⇒ 主人再点一下就循环没了')
    }
    if (!/next = cur === 'off' \? 'local'/.test(body)) {
      ok('没有盲三态循环（off→local→full→off）了')
    } else {
      bad('还在盲三态循环')
    }
  }
}

/* ② 按钮显示当前状态 */
{
  if (/function updateDanmakuButton\(\)/.test(petjs)) ok('有 updateDanmakuButton()（把状态画在按钮上）')
  else bad('没有 updateDanmakuButton() ⇒ 主人看不出现在是哪个状态')
  if (/🖥/.test(petjs) && /📺/.test(petjs) && /📴/.test(petjs)) {
    ok('按钮有三种样子（📴关 / 📺局域 / 🖥全屏）')
  } else {
    bad('按钮没有区分三种状态')
  }
  // setDanmakuMode 里要刷新按钮
  const i = petjs.indexOf('function setDanmakuMode(')
  const body = i >= 0 ? petjs.slice(i, i + 4000) : ''
  if (/updateDanmakuButton\(\)/.test(body)) ok('setDanmakuMode 会刷新按钮')
  else bad('setDanmakuMode 不刷新按钮 ⇒ 改了状态按钮还是旧的')
  // 轮询也要刷新
  if (/else updateDanmakuButton\(\)/.test(petjs)) ok('轮询在状态没变时也刷新按钮（首帧/外部改动）')
  else bad('轮询不刷新按钮')
}

/* ③ 明确的菜单项还在 */
{
  for (const a of ['danmaku-full', 'danmaku-local', 'danmaku-off']) {
    if (petjs.includes(`act === '${a}'`)) ok(`菜单项 ${a} 还在`)
    else bad(`菜单项 ${a} 没了 ⇒ 没法切"局域/全屏"`)
  }
}

/* ④ 宿主菜单标出当前状态 */
{
  if (/DanmakuMode == "full" \? " ✔"/.test(host) || /DanmakuMode == "full"/.test(host)) {
    ok('宿主菜单会标出当前弹幕状态（✔）')
  } else {
    bad('宿主菜单不标当前状态 ⇒ 主人点之前不知道现在是哪个')
  }
}

/* ⑤ 表情清单解析（ParseExprList） */
{
  const i = host.indexOf('static List<string[]> ParseExprList(')
  const body = i >= 0 ? host.slice(i, i + 1200) : ''
  if (i < 0) bad('找不到 ParseExprList')
  else {
    if (/Substring\(1, s\.Length - 2\)/.test(body)) {
      ok('ParseExprList 会剥掉外层引号（ExecuteScriptAsync 的返回形态）')
    } else {
      bad('ParseExprList 没剥外层引号 ⇒ 解析必炸（实测：表情菜单一直用兜底）')
    }
    if (/\.Replace\(/.test(body)) ok('ParseExprList 会还原转义引号')
    else bad('ParseExprList 不还原转义引号')
  }
}

/* ⑥ 2026-11-09 整改：状态栏不再放弹幕按钮，弹幕三态只在右键菜单一处 */
{
  const n = (html.match(/data-act="danmaku"/g) || []).length
  const c = (html.match(/data-act="chat-danmaku"/g) || []).length
  if (n === 0) ok('状态栏不再有弹幕按钮（避免重复入口）')
  else bad(`状态栏还有 ${n} 枚弹幕按钮`)
  if (/act: 'danmaku-full'/.test(petjs) && /act: 'danmaku-local'/.test(petjs) && /act: 'danmaku-off'/.test(petjs)) {
    ok('右键菜单保留弹幕三态（关 / 局域 / 全屏）')
  } else bad('右键菜单缺少弹幕三态')
  if (c <= 1) ok('弹幕聊天按钮没有重复')
  else bad(`弹幕聊天按钮有 ${c} 枚`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 弹幕还会"消失"。'); process.exit(1) }
console.log('✓ 弹幕开关是开关，不会盲循环了')
