// tools/pet-route-signature-test.mjs —— 拆路由的静态防回归
// 2026-11-08 的教训：handleChatRoute 从 handle() 拆出来时漏了 path 参数，
// 函数体第一行还在用 path ⇒ 每次聊天都 ReferenceError，而自检全绿。
// 这个测试只做一件最简单的事：拆出来的 handler，如果函数体里用了 path/url，
// 参数列表里就必须有它 —— 防止下一个拆分再漏。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'index.js'), 'utf8')
const lines = src.split(/\r?\n/)

let ok = 0, bad = 0
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name + (extra ? '：' + extra : '')) }
}

const handlers = []
for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/const (handle\w+(?:Routes|Route)) = async \(([^)]*)\) => \{/)
  if (!m) continue
  const params = m[2].split(',').map((x) => x.trim()).filter(Boolean)
  /* 只看函数开头 8 行：拆出来的 handler 第一行就是自己的路由条件 */
  const head = lines.slice(i + 1, i + 9).join('\n')
  handlers.push({ name: m[1], params, head })
}
t('找到拆出来的 handler（≥ 10 个）', handlers.length >= 10, '找到 ' + handlers.length)

for (const h of handlers) {
  const usesPath = /\bpath\b/.test(h.head) && !/\.path\b/.test(h.head)
  const usesUrl = /(^|[^.\w])url([\s,;)]|$)/.test(h.head) && !/req\.url/.test(h.head) && !/URL\(/.test(h.head) && !/url:/.test(h.head)
  if (usesPath) t(h.name + ' 用了 path 就声明了 path', h.params.includes('path'), 'params=' + h.params.join(','))
  if (usesUrl) t(h.name + ' 用了 url 就声明了 url', h.params.includes('url'), 'params=' + h.params.join(','))
}
t('handleChatRoute 的参数含 path', handlers.some((h) => h.name === 'handleChatRoute' && h.params.includes('path')))
t('handle 分发把 path 传给 handleChatRoute', /handleChatRoute\(req, res, path\)/.test(src))

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
if (bad) { console.log('拆路由又漏参数了 —— 请先看上面标红的那一行。'); process.exit(1) }
console.log('拆路由参数检查全过 ✅')
process.exit(0)
