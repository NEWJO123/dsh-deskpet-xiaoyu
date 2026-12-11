/**
 * tools/verify-index.mjs —— 检查 index.html 的结构与中文完整性
 *
 * 为什么单独一个文件：PowerShell 内联中文（`node -e "..."`）会被控制台代码页
 * 转码破坏，查出来的结论不可信。这个脚本里所有中文都是 UTF-8 文件内容，
 * 不经过任何 shell 传输。
 *
 * 用法：node tools/verify-index.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const s = readFileSync(join(root, 'tools', 'pet-page', 'index.html'), 'utf8')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('index.html 结构与中文完整性\n')

/* ① 中文没被写坏（这几句是页面上的固定文案，缺一句就说明编码坏了） */
const WORDS = ['跟她说话', '开关声音', '跟小鱼说句话', '更多']
for (const w of WORDS) check(s.includes(w), `中文完好：「${w}」`)

/* ② 乱码特征：连续的 U+FFFD 或典型 GBK 误读（"璺"、"鐨"、"锛" 这些） */
check(!s.includes('\uFFFD'), '没有 U+FFFD 替换字符')
check(!/[璺鐨锛鍜娴]/.test(s), '没有 GBK 误读出来的乱码字')

/* ③ 关键节点一个都不能少（少一个 pet.js 就会死在半路） */
const IDS = ['gl', 'danmaku', 'reply-pin', 'pet', 'pet-ask', 'pet-bubble-tail',
  'pet-bubble', 'pet-body', 'voice-hud', 'voice-hud-label', 'voice-hud-user',
  'voice-hud-pet', 'voice-hud-interrupt', 'voice-hud-hangup', 'voice-echo',
  'dock', 'toolbar', 'talkbar', 'talk-wrap',
  'chat-hint', 'chat-dot', 'chat-input', 'chat-mic', 'chat-send', 'chat-queue-badge']
for (const id of IDS) check(s.includes('id="' + id + '"'), `节点 #${id}`)

/* ④ 状态栏必须正好 3 个按钮 */
const tb = (s.match(/<div id="toolbar">[\s\S]*?<\/div>/) || [''])[0]
const acts = [...tb.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1])
check(JSON.stringify(acts) === JSON.stringify(['chat', 'voice', 'toolbar-more']),
  `状态栏 3 个按钮：${acts.join(' / ')}`)

/* ⑤ 版本号（缓存） */
const cssV = Number((s.match(/pet\.css\?v=(\d+)/) || [])[1] || 0)
const jsV = Number((s.match(/pet\.js\?v=(\d+)/) || [])[1] || 0)
check(cssV >= 41, `pet.css?v=${cssV}`)
check(jsV >= 57, `pet.js?v=${jsV}`)

/* ⑥ 没有 BOM（PowerShell 写出来的会带，HTML 不需要） */
check(s.charCodeAt(0) !== 0xfeff, '没有 BOM')

/* ⑦ 尾巴在气泡**之前**（DOM 顺序：先尾巴后气泡，z-index 才压得对） */
const tailAt = s.indexOf('id="pet-bubble-tail"')
const bubAt = s.indexOf('id="pet-bubble"')
check(tailAt > 0 && bubAt > tailAt, '尾巴在气泡之前（DOM 顺序正确）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('🔴 页面结构有问题 —— pet.js 可能死在半路，菜单/说话全都会失效。')
  process.exit(1)
}
