/**
 * tools/pet-input-safety-test.mjs —— 「主人的键盘鼠标不许被任务卡住」回归闸
 * ============================================================================
 * 2026-11-08 真实事故：主人发来「你把我鼠标跟键盘的键位全改了？怎么现在都打不了字，
 * 滚轮有问题键盘有问题？」。
 *
 * 查出来的真因不是"键位被改"，而是 **左 Alt 被卡在按下状态**
 * （系统键盘状态里 Alt 回报 0x8000）。Alt 一直按着时：
 *   · 普通字母 → Alt+字母（打不了字）
 *   · 滚轮 → 缩放/横向（"滚轮坏了"）
 *   · Shift → 反复切输入法（"键位全改了"）
 *
 * 来源：windows-mcp 的 SendKeys/Shortcut —— 它的"释放修饰键"安全段原来是
 * **整段注释掉的**，任务一旦被打断 Alt 就悬着。
 *
 * 本测试守三层防线（全部是静态 + 真跑纯函数，不碰真键盘）：
 *   ① pet-task：只有修饰键的 Shortcut 必须被打回（不许只按 alt 不松）
 *   ② pet-task：每个 Shortcut 之后 + 任务收尾 finally 都要调 releaseInputs
 *   ③ index.js：插件加载时 + 任务机都接上 releaseStuckModifiers（真发 key-up）
 *
 * 用法：node tools/pet-input-safety-test.mjs
 * ============================================================================
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

const taskSrc = readFileSync(join(root, 'lib', 'pet-task.mjs'), 'utf8')
const idxSrc = readFileSync(join(root, 'index.js'), 'utf8')

console.log('输入安全（防卡住 Alt / 键位被改）\n')

/* ── 1. 只有修饰键的 Shortcut 必须被打回 ── */
{
  if (/const MOD_ONLY = new Set\(\['alt', 'ctrl', 'control', 'shift', 'win', 'meta', 'cmd', 'option', 'lalt', 'ralt'\]\)/.test(taskSrc)
    && /comboParts\.every\(\(x\) => MOD_ONLY\.has\(x\)\)/.test(taskSrc)) {
    ok('只有修饰键的 Shortcut 会被打回（不会只按 alt 不松）')
  } else bad('缺少"只有修饰键"的拦截 —— 一个 alt 就能把主人键盘卡死')
  if (/按键组合不能只有修饰键/.test(taskSrc)) ok('打回时给了人话提示（模型能改）')
  else bad('打回时没有可读提示')
  /* 正常的 alt+tab 不许被误伤 */
  const combo = 'alt+tab'.split('+').map((x) => x.trim())
  const MOD_ONLY = new Set(['alt', 'ctrl', 'control', 'shift', 'win', 'meta', 'cmd', 'option', 'lalt', 'ralt'])
  if (!combo.every((x) => MOD_ONLY.has(x))) ok('正常组合 alt+tab 不被误伤（有目标键）')
  else bad('alt+tab 被误判成只有修饰键')
}

/* ── 2. 每个 Shortcut 之后 + 任务收尾都要释放 ── */
{
  if (/if \(tool === 'Shortcut'\) \{ try \{ deps\.releaseInputs\?\.\(\) \}/.test(taskSrc)) {
    ok('每个 Shortcut 执行后立刻释放修饰键（不等任务结束）')
  } else bad('Shortcut 后没有立即释放 —— 任务中途卡 Alt 主人就没法打字')
  if (/finally \{[\s\S]{0,700}?deps\.releaseInputs\?\.\(\)/.test(taskSrc)) {
    ok('任务收尾 finally 也会释放（成功/失败/中断全覆盖）')
  } else bad('任务收尾没有释放 —— 中断/失败会留下卡住的键')
  if (/releaseInputs/.test(taskSrc)) ok('releaseInputs 是显式依赖（不是靠注释保证）')
  else bad('没有 releaseInputs 依赖')
}

/* ── 3. index.js：插件加载 + 任务机都要接上真正的 key-up ── */
{
  if (/const releaseStuckModifiers = \(\) => \{/.test(idxSrc)) ok('index.js 有 releaseStuckModifiers 实现')
  else bad('index.js 没有释放修饰键的实现')
  if (/keybd_event\(\[byte\]\$vk,0,2,\[UIntPtr\]::Zero\)/.test(idxSrc)) {
    ok('释放用的是 Win32 keybd_event + KEYUP（真松开，不是假装）')
  } else bad('释放没有真的调 keybd_event')
  const iRelease = idxSrc.indexOf('releaseStuckModifiers()')
  const iTasks = idxSrc.indexOf('const tasks = createTaskManager')
  if (iRelease > 0 && iTasks > iRelease) {
    ok('插件加载时先释放一次（上次会话卡住的键，这次启动就清掉）')
  } else bad('插件加载时没有释放 —— 重启也救不回卡住的 Alt')
  if (/releaseInputs: releaseStuckModifiers/.test(idxSrc)) {
    ok('任务机接上了 releaseInputs（每个任务收尾自动清）')
  } else bad('任务机没接 releaseInputs')
  /* 释放范围要覆盖 Shift/Ctrl/Alt/左右 Win —— 少一个都可能继续"键位不对" */
  const vkBlock = /foreach\(\$vk in 16,17,18,91,92\)/.exec(idxSrc)
  if (vkBlock) ok('释放覆盖 Shift(16)/Ctrl(17)/Alt(18)/LWin(91)/RWin(92)')
  else bad('释放范围不全（至少漏了 Alt 之外的一个修饰键）')
}

/* ── 4. 不许出现"把 Alt 当普通键按下去"的写法（事故根因） ── */
{
  /* pet-task 里如果有 SendKeys 直调且没有 release，就危险；我们走 windows-mcp，
     这里只守"别自己拼 keydown 不 keyup"。 */
  if (!/keybd_event\([^)]*KeyDown/.test(taskSrc)) ok('pet-task 不自己发 keydown（避免只按不松）')
  else bad('pet-task 自己发了 keydown —— 很可能又卡键')
}

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ 输入安全三层防线都在`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
