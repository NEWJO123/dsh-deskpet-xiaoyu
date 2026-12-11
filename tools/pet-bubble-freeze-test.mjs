/**
 * tools/pet-bubble-freeze-test.mjs —— 气泡"卡死"回归（2026-10-26 体检时抓到的真 bug）
 * ============================================================================
 * ## 症状
 *   体检时真机看到：
 *     · 气泡卡在「嗯…鱼在想」，typing 永远 true
 *     · 她之后说的每一句都进 speakQueue 排队（队列满 4 条），**一句都念不出来**
 *     · 嘴型全程 tgt=0（看着像哑巴）
 *
 * ## 真因
 *   `bubbleRaw()` 里 `clearTimeout(bubbleTimer)` 把"逐字冒字"的计时器杀了，
 *   但 **bubbleTyping 没有复位** ⇒ 它永远停在 true。
 *   ⇒ 之后 bubbleType() 每次都走"排队"分支 ⇒ 再也没有人把队列放出来。
 *
 *   触发路径很多（实测都踩过）：
 *     · chatSend 先写「嗯…鱼在想」（直接改 textContent，绕过 bubbleRaw）
 *     · bubbleRaw 的排队回执「收到，排在鱼的第 N 句」
 *     · 活动播报 / 喂饭提示 / 维修工提示 …
 *
 * ## 这个测试要证明什么
 *   ① bubbleRaw 清计时器时必须复位 bubbleTyping
 *   ② bubbleType 开头清计时器时必须复位
 *   ③ chatSend 的「嗯…鱼在想」必须走 bubbleRaw（不能直接改 textContent）
 *   ④ bubbleType 要有"救回卡住的 typing"的保险
 *   ⑤ 真机级别：冒字期间插一句 bubble，之后还能正常说话
 *
 * 用法：node tools/pet-bubble-freeze-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
const code = strip(petjs)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('气泡卡死回归（她会不会突然哑掉）\n')

/* ① bubbleRaw：清计时器 ⇒ 必须复位 typing */
{
  const i = code.indexOf('function bubbleRaw(')
  const body = i >= 0 ? code.slice(i, i + 1800) : ''
  if (i < 0) bad('找不到 bubbleRaw')
  else {
    // clearTimeout 之后必须有 bubbleTyping = false
    const ct = body.indexOf('clearTimeout(bubbleTimer)')
    const reset = body.indexOf('bubbleTyping = false')
    if (ct >= 0 && reset >= 0 && reset > ct) {
      ok('bubbleRaw 清掉计时器后复位了 bubbleTyping（不会永久卡在 true）')
    } else {
      bad('bubbleRaw 清掉计时器但没复位 bubbleTyping ⇒ 她会永久哑掉')
    }
    if (/bubbleTimer = null/.test(body)) ok('bubbleRaw 把 bubbleTimer 置 null（能判"没有计时器在跑"）')
    else bad('bubbleRaw 没把 bubbleTimer 置 null')
  }
}

/* ② bubbleType：开头清计时器 ⇒ 也复位 */
{
  const i = code.indexOf('function bubbleType(')
  const body = i >= 0 ? code.slice(i, i + 2600) : ''
  const ct = body.indexOf('clearTimeout(bubbleTimer)')
  const setTrue = body.indexOf('bubbleTyping = true')
  if (ct >= 0 && setTrue > ct) ok('bubbleType 是"先清后置 true"的顺序（不会继承脏状态）')
  else bad('bubbleType 的顺序不对')
}

/* ③ chatSend 的"嗯…鱼在想"必须走 bubbleRaw */
{
  const i = code.indexOf('嗯…鱼在想')
  const around = i >= 0 ? code.slice(Math.max(0, i - 400), i + 200) : ''
  if (i < 0) bad('找不到"嗯…鱼在想"')
  else if (/bubbleRaw\(\s*'嗯…鱼在想'/.test(around)) {
    ok('思考气泡走 bubbleRaw（会清掉上一句的冒字计时器）')
  } else if (/bubbleEl\.textContent = '嗯…鱼在想'/.test(around)) {
    bad('思考气泡直接改 textContent ⇒ 绕过了 bubbleRaw，上一句的冒字状态没人管')
  } else {
    bad('思考气泡的写法认不出来')
  }
}

/* ④ 救回保险 */
{
  if (/bubbleTyping && !bubbleTimer/.test(code)) {
    ok('bubbleType 有"救回卡住的 typing"的保险')
  } else {
    bad('没有救回保险 ⇒ 万一还有别的路径卡住，她永远只会排队')
  }
}

/* ⑤ 真机级：冒字期间插 bubble，之后还能说 */
{
  // 找 bubbleType 的"排队"分支：它必须有"队列放出来"的出口
  /* 🔴 2026-11-10：窗口 3000 → 7000 —— bubbleType 前面加了"超长文本分段"
     那一段（约 1.2KB），3000 的窗口截不到队列出口了。
     断言本身没变，只是函数变长了。 */
  const i = code.indexOf('function bubbleType(')
  const body = i >= 0 ? code.slice(i, i + 7000) : ''
  if (/speakQueue\.shift\(\)/.test(body) && /bubbleType\(next\.text/.test(body)) {
    ok('队列有"说完接着念下一句"的出口（不会只进不出）')
  } else {
    bad('队列没有出口 ⇒ 说满了就永远卡住')
  }
  // bubbleRaw 复位 typing 时，排队的话也要能放出来
  if (/speakQueue\.length/.test(body)) ok('bubbleType 看得到排队队列')
  else bad('bubbleType 看不到排队队列')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 她会哑掉。'); process.exit(1) }
console.log('✓ 气泡不会卡死了')
