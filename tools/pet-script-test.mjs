/**
 * tools/pet-script-test.mjs —— 固定剧本层（离线）
 * ============================================================================
 * 验证：
 *   ① 命中「小鱼小鱼，帮我找个女朋友」等固定话术；
 *   ② 不相干的话不命中（不抢普通聊天）；
 *   ③ 没装脚本 / 心跳过期 ⇒ available()=false、run() 返回 no-env（保证退回聊天）；
 *   ④ 默认配置关闭时整层不启用（由 index.js 判断，这里只验模块契约）。
 *
 * 不碰屏幕、不联网、不执行真实脚本。
 */
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { matchScript, createScriptBridge, SCRIPT_TABLE } from '../lib/pet-script.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (a, b, m) => check(String(a) === String(b), `${m}（${a}）`)

const TMP = mkdtempSync(join(tmpdir(), 'deskpet-script-'))
try {
  console.log('\n== 1. 剧本匹配 ==')
  const hit1 = matchScript('小鱼小鱼，帮我找个女朋友')
  check(hit1 && hit1.id === 'find-girlfriend', '「小鱼小鱼，帮我找个女朋友」命中 find-girlfriend')
  eq(hit1 && hit1.send, 'cpdd', '剧本内容是 cpdd')

  const hit2 = matchScript('帮我找个女朋友吧')
  check(hit2 && hit2.id === 'find-girlfriend', '「帮我找个女朋友吧」命中')

  const hit3 = matchScript('给我捞个对象')
  check(hit3 && hit3.id === 'find-girlfriend', '「给我捞个对象」命中')

  const hit4 = matchScript('小鱼小鱼帮我蹲一个妹子')
  check(hit4 && hit4.id === 'find-girlfriend', '「小鱼小鱼帮我蹲一个妹子」命中')

  console.log('\n== 2. 不抢普通聊天 ==')
  check(matchScript('今天天气不错') === null, '闲聊不命中')
  check(matchScript('帮我找个工作') === null, '「找工作」不命中')
  check(matchScript('帮我找个男朋友') === null, '「男朋友」不命中')
  check(matchScript('') === null, '空文本不命中')
  check(matchScript(null) === null, 'null 不命中')

  console.log('\n== 3. 环境探测（graceful degradation）==')
  const scriptPath = join(TMP, '_ad_do.ps1')
  const aliveFile = join(TMP, '_ad_alive.txt')

  const noScript = createScriptBridge({ scriptPath: join(TMP, 'nope.ps1') })
  check(noScript.available() === false, '脚本不存在 → available=false')
  const r0 = await noScript.run(SCRIPT_TABLE[0])
  check(r0.ok === false && r0.reason === 'no-env', 'run() 返回 no-env（不抛异常）')

  writeFileSync(scriptPath, '# fake script for test', 'utf8')
  const noAlive = createScriptBridge({ scriptPath })
  check(noAlive.available() === false, '心跳文件不存在 → available=false')

  writeFileSync(aliveFile, '1', 'utf8')
  const fresh = createScriptBridge({ scriptPath })
  check(fresh.available() === true, '脚本+新鲜心跳 → available=true')

  const old = (Date.now() - 60000) / 1000
  utimesSync(aliveFile, old, old)
  check(fresh.available() === false, '心跳过期 60s → available=false')

  writeFileSync(aliveFile, '1', 'utf8')
  const now = Date.now() / 1000
  utimesSync(aliveFile, now, now)
  const again = createScriptBridge({ scriptPath })
  check(again.available() === true, '心跳刷新后恢复 available=true')

  console.log('\n== 4. 空脚本兜底 ==')
  const r1 = await again.run(null)
  check(r1.ok === false && r1.reason === 'no-script', '空剧本 → no-script')
} finally {
  try { rmSync(TMP, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
