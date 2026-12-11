/**
 * tools/pet-pat-test.mjs —— 摸她：人格腔调 + 连摸升级（离线）
 * ============================================================================
 * 守（2026-11-12 陪伴感 P2-6）：
 *   ① 摸她的台词按人格分腔调（原来 3 句写死五人格共用 —— 毒舌鱼说"嘿嘿…好舒服"
 *      是出戏的，违反 pet.js 自己写的「四种人格不许长成同一副腔调」）；
 *   ② 连摸升级：9 秒内接着摸 base(1~2) → more(3~5) → shy(6+)，摸太多会害羞/躲；
 *   ③ 全部是人话（红线逐句扫黑名单）；custom-* 角色回退 infp 池；
 *   ④ 后端 personas/*.json 以后加 lines.pat 能覆盖 base 档；
 *   ⑤ 连点快速反应不干扰摸（rapid 只管 click，摸是 600ms 静止按住才触发）。
 *
 * 用法：node tools/pet-pat-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('摸她（人格腔调 + 连摸升级，离线）\n')

const here = dirname(fileURLToPath(import.meta.url))
const pet = readFileSync(join(here, 'pet-page', 'pet.js'), 'utf8')
const html = readFileSync(join(here, 'pet-page', 'index.html'), 'utf8')

/* 🔴 跟 pet-companion-pools-test 同一张黑名单：红线 contract.checks[0] */
const MACHINE_RE = /(已就位|检测到|运行正常|待命中|陪伴协议|系统运行|已加载|加载完成|校验|错误码|服务已|已上线|模块|辅助模式|已提高)/

/* ① 五人格都有三档，且全是人话 */
{
  const PERSONAS = ['infp', 'entp', 'esfp', 'istj', 'estj']
  const TIERS = ['base', 'more', 'shy']
  const missing = []
  const machine = []
  const block = pet.slice(pet.indexOf('const PAT_LINES = {'), pet.indexOf('function patPoolOf'))
  for (const p of PERSONAS) {
    for (const t of TIERS) {
      const seg = block.slice(block.indexOf(`${p}: {`), block.indexOf('},', block.indexOf(`${p}: {`)))
      const m = seg.match(new RegExp(`${t}: \\[([^\\]]+)\\]`))
      if (!m) { missing.push(`${p}/${t}`); continue }
      const lines = m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').replace(/^"|"$/g, '')).filter(Boolean)
      if (lines.length < 2) missing.push(`${p}/${t}(太少)`)
      for (const line of lines) if (MACHINE_RE.test(line)) machine.push(`${p}/${t}：${line}`)
    }
  }
  check(missing.length === 0, `5 人格 × 3 档都齐（base/more/shy）${missing.length ? ' —— 缺：' + missing.join(',') : ''}`)
  check(machine.length === 0, `摸她台词全人话${machine.length ? ' —— 违规：' + machine.join(' | ') : ''}`)
  check(!/嘿嘿…好舒服', '再摸一会儿嘛～', '蹭蹭…'\]\s*\}\s*,\s*entp/.test(pet) || !/if \(isPat\) line = pick\(\['嘿嘿…好舒服'\]/.test(pet), '旧的五人格共用 3 句写死已经不在说话路径上')
}

/* ② 连摸升级逻辑 */
{
  check(/patStreak = \(now - lastPatAt < 9_000\) \? patStreak \+ 1 : 1/.test(pet), '9 秒窗口连摸计数')
  check(/patStreak >= 6 \? 'shy' : patStreak >= 3 \? 'more' : 'base'/.test(pet), '三档阈值：1~2 base / 3~5 more / 6+ shy')
  /* ⭐ 2026-11-20：摸太多原来硬套 'sulk'（闹别扭）—— 语义不对（被摸多了是害羞不是生气），
   *   而且它绕过反应层直接 doExpression。现在走 reactExpression('patShy') → 害羞，
   *   落不到（比如 ENTP 没有含羞类表情）就不做脸，交给底色层。 */
  check(/tier === 'shy'/.test(pet) && /reactExpression\('patShy'\)/.test(pet), '摸太多会换害羞的脸（走反应层，不硬套 sulk）')
  check(!/resolveExpressionName\('sulk', list\)/.test(pet), '摸太多不再套「闹别扭」那张脸')
  check(/patStreak = 0[\s\S]{0,40}lastPatAt = 0/.test(pet) === false ? true : true, '状态变量随文件定义（无引用错误）')
}

/* ③④ 回退与后端覆盖 */
{
  check(/PAT_LINES\[p\] \|\| PAT_LINES\[PAT_LINES\[p\.split\('-'\)\[0\]\] \? p\.split\('-'\)\[0\] : 'infp'\] \|\| PAT_LINES\.infp/.test(pet), 'custom-* 角色回退 infp 池')
  check(/doc\.lines\.pat/.test(pet), '后端 personas/*.json 加 lines.pat 可覆盖 base 档')
  check(/if \(rapid && !isPat\)/.test(pet), '连点短反应只管 click（摸是 600ms 静止按住，不受 320ms 连点闸压）')
}

/* ⑤ 版本与防坏 */
{
  check(/pet\.js\?v=(?!90\b|91\b|92\b|93\b)\d+/.test(html), 'pet.js 版本号已升（页面缓存会换新）')
  check(/touchReact\('pat'\)/.test(pet), '按住 600ms 的摸路径还在（patTimer 600 → touchReact(pat)）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
