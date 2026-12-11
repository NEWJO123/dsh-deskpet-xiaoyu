/**
 * tools/pet-cast-roles-placement-test.mjs —— 脱口秀角色绑定的位置与生效行
 * ============================================================================
 * 2026-11-07 主人后续定夺：
 *   「相声模式隐藏入口，只留下脱口秀模式」
 *   「注意不要有重复多余的按钮」
 *
 * 最终结构（本测试钉住）：
 *   - 设置页没有「相声模式」分组、没有「双口相声」、没有「第二只桌宠」
 *   - 设置页只有「脱口秀」卡片
 *   - 角色表仍在「桌宠形象 → 绑定设置」里，但只留一行「脱口秀角色」
 *   - 底部按钮条回到自己的分组，排在脱口秀之前
 *   - withMissing 仍在工厂作用域（BindingPanel 够得着）
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const stripComments = (s) => String(s || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

console.log('脱口秀角色绑定的位置与生效行\n')

const client = read('client.js')
const clean = stripComments(client)

/* ── ① 位置：角色表在绑定卡里 ─────────────────────────────────────── */
console.log('1. 位置')
{
  const bindingStart = client.indexOf('function BindingPanel')
  const panelStart = client.indexOf('function Panel')
  const bindingBody = client.slice(bindingStart, panelStart)
  is(bindingStart >= 0 && panelStart > bindingStart, '找得到 BindingPanel')
  is(/脱口秀角色/.test(bindingBody), '角色表在 BindingPanel（绑定卡）里')
  is(!/相声·逗哏|相声·捧哏/.test(clean), '不再显示逗哏/捧哏')
  is(/都在下面的「绑定设置」里选/.test(client), '桌宠形象区说明指向唯一绑定表')
}

/* ── ② 只留脱口秀 ─────────────────────────────────────────────────── */
console.log('\n2. 只留脱口秀')
{
  is(/const roleRows = \[\['talk', '脱口秀角色'\]\]/.test(client), '角色行只有脱口秀一行')
  is(/脱口秀角色（只影响讲脱口秀那一下/.test(client), '写清脱口秀角色什么时候生效')
  is(/角色里的声音优先于这张卡自带的声音/.test(client), '写清声音优先级')
  is(/平时用上面的卡/.test(client), '写清平时走绑定设置里的卡')
  is(!/双口相声/.test(clean), '源码里没有双口相声入口')
  is(!/第二只桌宠/.test(clean), '源码里没有第二只桌宠设置')
}

/* ── ③ 2026-11-09：底部按钮条整组删除 ─────────────────────────── */
console.log('\n3. 版式（按钮条去重）')
{
  const toolbarIdx = client.indexOf("'底部按钮条'")
  const talkIdx = client.indexOf("'脱口秀'")
  is(toolbarIdx < 0, '面板不再有「底部按钮条」旧卡')
  is(talkIdx > 0, '脱口秀分组仍在')
  is(!/h\('div', \{ 'dp-group': '' \}, '按钮条'\)/.test(client), '没有「按钮条」分组')
}

/* ── ④ withMissing 作用域 ────────────────────────────────────────── */
console.log('\n4. withMissing 的作用域')
{
  const panelStart = client.indexOf('function Panel')
  const factoryTop = client.slice(0, panelStart)
  const panelBody = client.slice(panelStart)
  is(/const withMissing = \(val, pairs\)/.test(factoryTop), 'withMissing 定义在工厂作用域（BindingPanel 够得着）')
  is(!/const withMissing = \(val, pairs\)/.test(panelBody), 'Panel 内部没有重复定义')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 脱口秀入口/角色绑定没整改到位。')
  process.exit(1)
}
console.log('脱口秀角色绑定的位置与生效行全过 ✅')
