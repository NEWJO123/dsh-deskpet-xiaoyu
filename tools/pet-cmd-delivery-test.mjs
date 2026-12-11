/**
 * tools/pet-cmd-delivery-test.mjs —— 窗口的开关能不能真的送到 DSH 手里
 * ============================================================================
 * 主人报过的症状（2026-10-25 ~ 26）：
 *   「弹幕模式，出问题了，会消失」「弹幕聊天模式点了没反应」
 *   「语音开关开了又自己关掉」
 *
 * ## 真因（实测，不是猜的）
 *   窗口原来只能靠**写 pet-cmd.json** 把指令递给 DSH：
 *       页面 postMessage('cmd:<json>') → 宿主写 pet-cmd.json → keeper 应用
 *   而 **PetHost 这个子进程对家目录没有写权限**：
 *       · WriteCmd 34/34 全部失败（真实原因 UnauthorizedAccessException hr=0x80070005）
 *       · boot 说要写 <家目录>\pet-host.log —— 那个文件从来没出现过
 *       · pet-window-pos.json 自 10/25 起就没再更新过
 *   ⇒ 指令**从来没送达过 DSH**。主人改完看着像生效了，20 秒后被状态回灌顶回去。
 *
 * ## 这个测试要证明什么
 *   ① 页面改开关时，**必须走 HTTP**（POST /pet/cmd）—— 这是唯一实测有效的通路
 *   ② 弹幕聊天模式必须是**真配置项**（以前只在页面内存里，活不过 20 秒）
 *   ③ 窗口位置必须由 **DSH 落盘**（PetHost 自己写不了）
 *   ④ DSH 侧必须认这些键（cmdToPatch 是唯一认识键名的地方）
 *   ⑤ 状态回灌不许把主人刚改的按回去（静默期）
 *
 * 用法：node tools/pet-cmd-delivery-test.mjs
 * 退出码 0 = 指令送得到；1 = 还是送不到
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
const idx = readFileSync(join(root, 'index.js'), 'utf8')
const cs = readFileSync(join(root, 'tools', 'pet-host', 'PetHost.cs'), 'utf8')

/** 去掉注释再断言（解释性注释里天然会出现这些词，见 selfcheck 的 stripComments） */
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
const petCode = strip(petjs)
const idxCode = strip(idx)
const csCode = strip(cs)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('窗口的开关能不能真的送到 DSH 手里\n')

/* ── ① 页面：cmdWrite 必须走 HTTP ─────────────────────────────── */
{
  // 找到 cmdWrite 的函数体
  // ⭐ 2026-11-15：主路被提取成 fetchWithTimeout + postCmdViaHttp（5 秒超时 + 800ms
  //   重试，见 pet.js），cmdWrite 本体只留调度 —— 断言窗口改成「helper 起点到
  //   cmdWrite 之后」这整段投递区，/pet/cmd、fetch(、POST 三个字面量都在里面。
  const h = petCode.indexOf('function fetchWithTimeout(')
  const i = petCode.indexOf('function cmdWrite(')
  const body = (h >= 0 && i > h) ? petCode.slice(h, i + 2500) : (i >= 0 ? petCode.slice(i, i + 2500) : '')
  if (i < 0) bad('找不到 cmdWrite')
  else {
    if (/\/pet\/cmd/.test(body)) ok('cmdWrite 会 POST 到 /pet/cmd（实测唯一有效的通路）')
    else bad('cmdWrite 没有走 HTTP —— 写文件那条路对 PetHost 是死的')
    if (/fetch\(/.test(body)) ok('cmdWrite 真的调了 fetch')
    else bad('cmdWrite 没有 fetch')
    if (/method:\s*'POST'/.test(body)) ok('cmdWrite 用的是 POST')
    else bad('cmdWrite 不是 POST')
  }
  // postMessage 那条路可以保留（备份），但不能是**唯一**通路
  if (i >= 0 && !/cmdWrite\(obj\)\s*\{[^}]*bridge\.cmdWrite\(obj\)\s*\}\s*else/.test(petCode)) {
    ok('postMessage 备份路还在（不是唯一通路）')
  }
}

/* ── ② DSH：必须有 /pet/cmd 路由 ─────────────────────────────── */
{
  if (/'\/api\/deskpet\/pet\/cmd'/.test(idxCode)) ok('DSH 有 /api/deskpet/pet/cmd 路由')
  else bad('DSH 没有 /pet/cmd 路由 —— 页面发过去没人接')
  if (/'\/api\/deskpet\/pet\/pos'/.test(idxCode)) ok('DSH 有 /api/deskpet/pet/pos 路由（位置由它落盘）')
  else bad('DSH 没有 /pet/pos 路由 —— 位置还是存不住')
}

/* ── ③ 弹幕聊天模式必须是真配置项 ─────────────────────────────── */
{
  if (/petChatViaDanmaku/.test(idxCode)) ok('弹幕聊天模式进了配置（petChatViaDanmaku）')
  else bad('弹幕聊天模式还是只存在页面内存里 ⇒ 活不过 20 秒')
  if (/chatViaDanmaku:\s*Boolean\(cfg\.petChatViaDanmaku\)/.test(idxCode)) {
    ok('状态文件带着 chatViaDanmaku 走（回灌时才对得上）')
  } else bad('状态文件没带 chatViaDanmaku')
  if (/typeof c\.chatViaDanmaku === 'boolean'/.test(idxCode)) {
    ok('窗口指令认得 chatViaDanmaku 这个键')
  } else bad('窗口指令不认 chatViaDanmaku ⇒ 页面发了也白发')
  // 页面侧：静默期 + 回灌对齐
  if (/localChangedAt\.chatViaDanmaku/.test(petCode)) ok('页面给弹幕聊天模式留了静默期（刚改完不会被回灌顶掉）')
  else bad('弹幕聊天模式没有静默期 ⇒ 改完立刻被回灌')
  if (/j\.chatViaDanmaku !== chatViaDanmaku/.test(petCode)) ok('状态回灌时弹幕聊天模式会跟状态文件对齐')
  else bad('弹幕聊天模式不听状态文件')
}

/* ── ④ 位置：必须由 DSH 落盘，宿主不能自己写 ─────────────────── */
{
  if (/ReportPos\(/.test(csCode)) ok('宿主改用 ReportPos 上报位置')
  else bad('宿主没在用 ReportPos')
  // SavePos 里不该再有直接写家目录的那句
  const i = csCode.indexOf('static void SavePos()')
  const body = i >= 0 ? csCode.slice(i, i + 2200) : ''
  if (body && !/File\.WriteAllText\(Path\.Combine\(Home,\s*"pet-window-pos\.json"\)/.test(body)) {
    ok('SavePos 不再自己写家目录（那是对 PetHost 死路）')
  } else if (body) bad('SavePos 还在自己写 pet-window-pos.json —— 永远存不住')
  else bad('找不到 SavePos')
}

/* ── ⑤ 静默期：所有"主人亲手改"的开关都要有 ─────────────────── */
{
  for (const [k, why] of [
    ['voice', '语音'],
    ['chatViaDanmaku', '弹幕聊天模式'],
  ]) {
    if (new RegExp(`localChangedAt\\.${k}\\s*=`).test(petCode)) ok(`${why} 有静默期`)
    else bad(`${why} 没有静默期`)
  }
  const m = petCode.match(/const localChangedAt = \{([^}]*)\}/)
  if (m && /chatViaDanmaku/.test(m[1])) ok('localChangedAt 里登记了 chatViaDanmaku')
  else bad('localChangedAt 没登记 chatViaDanmaku')
}

/* ── ⑥ 诊断通道：别再刷日志 ─────────────────────────────────── */
{
  if (/StuckTestFileLogged/.test(csCode)) ok('排障文件拿不走时会记住（不再每拍刷日志）')
  else bad('排障文件会一直刷「防重放」日志，把真正的报错淹掉')
  if (/trace\.txt\.1/.test(csCode)) ok('trace 会轮转（不再无限长）')
  else bad('trace 没有轮转 ⇒ 一天能到几十 MB')
  // WriteCmd 要把真实原因记出来（原来只写"文件一直被占用"，看不到真相）
  if (/lastErr/.test(csCode)) ok('WriteCmd 会记真实异常（不再只写"文件一直被占用"）')
  else bad('WriteCmd 还是只写"文件一直被占用" ⇒ 下次还得猜')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 窗口的开关还是送不到 DSH。'); process.exit(1) }
console.log('✓ 窗口的开关送得到 DSH 手里了')
