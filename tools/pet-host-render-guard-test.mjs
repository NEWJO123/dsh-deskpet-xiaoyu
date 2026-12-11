/**
 * tools/pet-host-render-guard-test.mjs —— 画面冻住时宿主会自愈
 * ============================================================================
 * 主人 2026-10-28：「怎么现在卡住了」→ 追问后补了关键信息：
 *   「我刚刚看见的是第一次卡住，弹幕跟画面都不动，只有语音正常」
 *
 * ## 真因（trace.txt 实测，17:05:36 第一次出现）
 *   12 秒内 106 条
 *     DISPATCHER EXC: COMException: UCEERR_RENDERTHREADFAILURE (0x88980406)
 *   ⇒ WPF **渲染线程**死了：画面/弹幕不再刷新，
 *     但 WebView 里的 JS 照常跑（语音、碎碎念日志都在动）——
 *     所以症状正是「画面冻住、只有声音正常」。
 *   进程内救不回来（渲染线程不会自愈）⇒ 只能退出让 keeper 重拉。
 *
 * ## 这个测试守什么（PetHost.cs 是 C#，只能静态守）
 *   ① 认得出这个 HRESULT（IsRenderThreadFailure）
 *   ② 5 次/5 秒才动手（偶发一条不折腾主人）
 *   ③ 自愈 = 退出让 keeper 拉（Environment.Exit），不是进程里硬撑
 *   ④ 防抖：10 分钟最多 3 次，超了只记日志（别无限重启）
 *   ⑤ 挂到 DispatcherUnhandledException 上了（不然永远不触发）
 *
 * 用法：node tools/pet-host-render-guard-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('画面冻住 ⇒ 宿主自愈\n')

const cs = readFileSync(join(root, 'tools', 'pet-host', 'PetHost.cs'), 'utf8')

/* ① 认得出渲染线程失败 */
if (/UCEERR_RENDERTHREADFAILURE/.test(cs) && /static bool IsRenderThreadFailure\(Exception ex\)/.test(cs)) {
  ok('PetHost 认得出 UCEERR_RENDERTHREADFAILURE（渲染线程挂了）')
} else bad('PetHost 没有识别 UCEERR_RENDERTHREADFAILURE')

/* ② 阈值：攒够 5 次才动手（偶发一条不折腾） */
if (/_renderFailCount\s*>=\s*5/.test(cs)) ok('攒够 5 次才自愈（偶发一两条不折腾主人）')
else bad('没找到 5 次阈值')

/* ③ 自愈 = 退出让 keeper 重拉 */
if (/Environment\.Exit\(0\)/.test(cs) && /keeper/.test(cs)) {
  ok('自愈办法是退出让 keeper 重拉（进程内救不回来）')
} else bad('没找到"退出让 keeper 重拉"')

/* ④ 防抖：10 分钟最多 3 次 */
if (/arr\.Count\s*>=\s*3/.test(cs) && /600000/.test(cs)) {
  ok('10 分钟内最多自愈 3 次（防无限重启）')
} else bad('没找到"10 分钟最多 3 次"的防抖')

/* ⑤ 挂到 DispatcherUnhandledException */
{
  // ⚠️ 按 "Log(\"DISPATCHER EXC" 定位真正的处理器 ——
  //    只搜 "DISPATCHER EXC" 会先命中上面说明注释里的那句，窗口就切错地方了
  const at = cs.indexOf('Log("DISPATCHER EXC')
  const seg = at >= 0 ? cs.slice(at, at + 700) : ''
  if (/IsRenderThreadFailure\(e\.Exception\)\)\s*NoteRenderThreadFailure\(\)/.test(seg)) {
    ok('挂在 DispatcherUnhandledException 上（真出事才会走到）')
  } else bad('异常处理器里没接自愈（永远不触发）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('画面再冻住，它会自己回来。')
