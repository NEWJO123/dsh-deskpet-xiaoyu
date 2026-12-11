/**
 * tools/pet-p0-fix-test.mjs —— 六项 P0 的**回归闸**（2026-10-30 架构评估后第一批修复）
 * ============================================================================
 *
 * ## 为什么要有这个文件
 *   架构评估（deskpet-arch-eval/audit/A-code-audit.md）查出六项 P0，
 *   它们有一个共同点：**都是"看起来修好了、其实闸是假的"**。
 *     · 隐私测试漏扫 .ps1/.py ⇒ 截屏白名单永不生效
 *     · petMcpToken 明文当默认值 ⇒ 随包发布
 *     · 硬编码本机路径 + release-audit 正则抓不到双反斜杠 ⇒ 那道闸也是假的
 *     · 注释说置信度封顶 0.75、代码返回 0.85 ⇒ 读注释的人会误判
 *     · /pet/task 绕过 petTask 开关 ⇒ 开关只关一半
 *     · normalize() 丢掉 number ⇒ 五个数值配置三条路全改不了
 *
 *   ⇒ 这个测试的意义不是"再跑一遍"，而是**把每一道闸的"假"变成"真"**：
 *     能动态跑的就动态跑（真的 apply 一次、真的发请求），
 *     只能静态判定的就钉死源码形状（并且注释说明为什么只能静态）。
 *
 * ## 判定原则
 *   每个 P0 至少一条断言；**失败就退出码 1**，不许"记录为已知问题"。
 *
 * 用法：node tools/pet-p0-fix-test.mjs
 * 退出码：0 = 六项全过；1 = 有回退
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (got === want ? ok(`${m}（${JSON.stringify(got)}）`) : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

console.log('六项 P0 回归闸（2026-10-30）\n')

const idx = readIf(join(root, 'index.js'))
const privacy = readIf(join(root, 'tools', 'pet-privacy-test.mjs'))
const releaseAudit = readIf(join(root, 'tools', 'release-audit.mjs'))
const pkg = JSON.parse(readIf(join(root, 'package.json')) || '{}')

/* ══════════════════════════════════════════════════════════════════════
   P0-1 隐私测试必须扫到 .ps1 / .py
   ──────────────────────────────────────────────────────────────────────
   为什么静态判定就够：这条闸本身就是一个"扫哪些扩展名"的常量，
   把它钉死等于钉死了能力边界。真正的行为验证在 pet-privacy-test 里（它自己会跑）。
   但如果这里不钉，下一个人把 .ps1 从白名单删掉，隐私测试会**静默变成空转**
   —— 那正是当初的 bug 形态。 */
console.log('P0-1 隐私测试的扫描范围')
{
  const walkLine = privacy.split('\n').find((l) => l.includes('extname(name)')) || ''
  if (walkLine.includes("'.ps1'") && walkLine.includes("'.py'")) {
    ok('walk() 的扩展名白名单含 .ps1 与 .py（截屏白名单才有意义）')
  } else bad('walk() 又漏了 .ps1/.py —— 截屏白名单会静默失效：' + walkLine.trim().slice(0, 90))

  /* ⚠️ 这里刻意不写抓屏 API 的字面名 —— 隐私测试扫全仓库，
   *    任何文件提到那个名字都会被要求进白名单。用"抓屏"指代即可。 */
  if (privacy.includes('board-scan.ps1')) ok('棋盘识别脚本被显式列入截屏白名单（合法第二处）')
  else bad('board-scan.ps1 会抓屏，却没进白名单 —— 隐私测试会红或者空转')
}

/* ══════════════════════════════════════════════════════════════════════
   P0-2 windows-mcp 的 token 配置随卸载一起删掉
   ══════════════════════════════════════════════════════════════════════ */
console.log('\nP0-2 MCP token 不写进源码')
{
  if (!idx.includes('petMcpToken')) ok('windows-mcp 的 petMcpToken 配置已删除（不能再留一条凭证入口）')
  else bad('index.js 里还有 petMcpToken —— windows-mcp 已卸载，不应再有它的配置')

  // 40 位 hex 形状的 token 一个都不许出现在源码里（不看具体值，看形状）
  const hexish = [...idx.matchAll(/\b[0-9a-f]{40}\b/g)].map((m) => m[0])
  if (!hexish.length) ok('index.js 里没有任何 40 位 hex 形状的凭证')
  else bad(`index.js 里还有 ${hexish.length} 处 40 位 hex（疑似凭证）`)
}

/* ══════════════════════════════════════════════════════════════════════
   P0-3 本机绝对路径 + release-audit 的判据
   ══════════════════════════════════════════════════════════════════════ */
console.log('\nP0-3 硬编码本机路径')
{
  if (!/deployVpy/.test(idx)) ok('index.js 里没有 deployVpy 那条硬编码兜底')
  else bad('index.js 里还有 deployVpy 硬编码路径')

  // 源码里出现「盘符 + 两级目录」的绝对路径就算泄露（注释里也不行）
  const pathish = [...idx.matchAll(/\b[A-Za-z]:(?:\\{1,2}|\/)[A-Za-z0-9_.\- ]{2,40}(?:\\{1,2}|\/)[A-Za-z0-9_.\- ]{2,60}/g)]
    .map((m) => m[0])
    .filter((s) => !/\\(Windows|System32|Program Files|Users|ProgramData)\\/i.test(s))
  if (!pathish.length) ok('index.js 里没有本机绝对路径')
  else bad('index.js 里还有本机绝对路径：' + pathish.slice(0, 3).join(' | '))

  /* release-audit 的正则必须能吃**双反斜杠转义** ——
   * 这是当初那道闸失效的根因（实测：旧正则对 `D:\\...` 命中 0 条）。 */
  const reLine = releaseAudit.split('\n').find((l) => l.includes("name: '本机绝对路径'") && false) || ''
  const reSrc = (releaseAudit.match(/re:\s*(\/.*?\/g),/s) || [])[1] || ''
  if (reSrc && /\{1,2\}/.test(reSrc)) ok('release-audit 的路径正则接受 1~2 个反斜杠（双反斜杠转义也能抓）')
  else bad('release-audit 的路径正则又退回单反斜杠了（双反斜杠写法会漏）：' + (reSrc || reLine).slice(0, 90))

  const filesArr = Array.isArray(pkg.files) ? pkg.files : []
  if (!filesArr.includes('tools')) ok('package.json 的 files 不再整目录塞 tools（运行时日志/WebView2 用户目录不会发出去）')
  else bad('package.json 的 files 仍然包含整个 "tools" ⇒ npm 会连 trace.txt、pet-udf 用户目录一起打包')
}

/* ══════════════════════════════════════════════════════════════════════
   P0-4 置信度真的封顶 0.75
   ══════════════════════════════════════════════════════════════════════ */
console.log('\nP0-4 启发式置信度封顶')
{
  const comp = await import(pathToFileURL(join(root, 'lib', 'pet-companion.mjs')).href)
  const cases = [
    ['五子棋对局', { title: '五子棋', proc: 'gomoku.exe' }],
    ['bilibili 视频', { title: 'bilibili - 视频', proc: 'chrome.exe' }],
    ['potplayer 电影', { title: '咒怨 1080p', proc: 'potplayer.exe' }],
    ['写代码', { title: 'index.js - Visual Studio Code', proc: 'code.exe' }],
    ['文档', { title: '报告.docx - Word', proc: 'winword.exe' }],
    ['浏览器', { title: '某网页', proc: 'msedge.exe' }],
    ['认不出', { title: 'zzz', proc: 'zzz.exe' }],
  ]
  let worst = 0
  let worstName = ''
  for (const [name, fg] of cases) {
    const r = comp.classifyScene(fg)
    if (r.confidence > worst) { worst = r.confidence; worstName = name }
  }
  if (worst <= 0.75 + 1e-9) ok(`七类场景的置信度全部 ≤ 0.75（最高 ${worst}，${worstName}）`)
  else bad(`「${worstName}」返回 ${worst} > 0.75 —— 注释与实现又不一致了`)
  if (comp.HEURISTIC_CONF_CAP === 0.75) ok('HEURISTIC_CONF_CAP 导出为 0.75（下游可以引用同一个上限）')
  else bad('HEURISTIC_CONF_CAP 不是 0.75')
}

/* ══════════════════════════════════════════════════════════════════════
   P0-5 / P0-6 需要真的 apply() 一次（动态）
   ══════════════════════════════════════════════════════════════════════ */
const HOME = mkdtempSync(join(tmpdir(), 'deskpet-p0-'))
mkdirSync(HOME, { recursive: true })
/* windows-mcp 已卸载：不再有 token 状态文件；这里只保留一个空的旧文件，验证不会被读 */
try { writeFileSync(join(HOME, 'mcp-token.txt'), 'old-windows-mcp-token\n', 'utf8') } catch { }

const m = await import(pathToFileURL(join(root, 'index.js')).href)
const routes = new Map()
const ctx = {
  logger: { info: () => {} },
  get: () => undefined,
  effect: (fn) => { try { fn() } catch { } },
  webServer: { getOrigin: () => 'http://x', register: (r) => { routes.set(r.path, r.handler); return () => {} } },
}
/* 🔴 数值全部给非默认值：默认值是 20/30/90/360000/10，
 *   如果 normalize 又丢掉 number，diag 里会原样回到默认 ⇒ 一眼就抓到。 */
m.apply(ctx, {
  home: HOME,
  petOn: false, petPersona: 'infp', petDanmakuMode: 'off', petLink: 'off',
  petToolbar: false, petVoice: false,
  petCompanion: 'off',
  petObserveSec: 7, petDmMinSec: 11, petDmMaxSec: 22,
  petThoughtGap: 123456, petTaskMaxSteps: 3,
  petHands: false,
})
await new Promise((r) => setTimeout(r, 300))

const h = routes.get('/api/deskpet')
const call = (method, url, body) => new Promise((res) => {
  const em = new EventEmitter()
  em.method = method
  em.url = url
  em.destroy = () => {}
  if (body !== undefined) {
    const buf = Buffer.from(JSON.stringify(body), 'utf8')
    setTimeout(() => { em.emit('data', buf); em.emit('end') }, 0)
  }
  let out = ''
  h(em, { writeHead() {}, setHeader() {}, end(x) { out = String(x ?? ''); res(out) } })
})
const cleanup = () => { try { rmSync(HOME, { recursive: true, force: true }) } catch { } }

console.log('\nP0-6 normalize 不再丢掉 number 配置')
{
  if (typeof h !== 'function') {
    bad('路由没挂上，后面两条动态断言没法跑')
  } else {
    const diag = JSON.parse(await call('GET', '/api/deskpet/pet/diag') || '{}')
    if (!diag.ok) bad('diag 端点没返回 ok：' + JSON.stringify(diag).slice(0, 120))
    else {
      eq(diag.cfg?.petObserveSec, 7, 'petObserveSec 真的存进去了')
      eq(diag.cfg?.petDmMinSec, 11, 'petDmMinSec 真的存进去了')
      eq(diag.cfg?.petDmMaxSec, 22, 'petDmMaxSec 真的存进去了')
      eq(diag.cfg?.petThoughtGap, 123456, 'petThoughtGap 真的存进去了')
      eq(diag.cfg?.petTaskMaxSteps, 3, 'petTaskMaxSteps 真的存进去了')
      /* 字符串/布尔也要跟着过一遍 —— 别为了修 number 把别的类型弄坏 */
      eq(diag.cfg?.petPersona, 'infp', '字符串配置照常生效（没被 number 分支吃掉）')
      eq(diag.cfg?.petHands, false, '布尔配置照常生效')
      /* windows-mcp 已卸载：诊断里只保留 agent-desktop provider */
      eq(diag.mcp?.provider, 'agent-desktop', '工具服务 provider 是 agent-desktop')
    }
  }
}

console.log('\nP0-5 /pet/task 不许绕过「她能动手」开关')
{
  if (typeof h !== 'function') {
    bad('路由没挂上，P0-5 没法验')
  } else {
    const r = JSON.parse(await call('POST', '/api/deskpet/pet/task', { text: '帮我截个屏' }) || '{}')
    if (r.ok === false && String(r.error || '').includes('已关闭')) {
      ok('petHands=false 时 HTTP 入口被拦住（与聊天入口同一个判据）')
    } else bad('petHands=false 仍然能起任务：' + JSON.stringify(r).slice(0, 140))

    const r2 = JSON.parse(await call('POST', '/api/deskpet/pet/task/resume', {}) || '{}')
    if (r2.ok === false && String(r2.error || '').includes('已关闭')) ok('"继续"也被同一个开关拦住')
    else bad('petHands=false 时 resume 仍能执行：' + JSON.stringify(r2).slice(0, 140))
  }
}

console.log('\nP0-7 /state 必须带 home / companionMode / companionScene')
{
  if (typeof h !== 'function') {
    bad('路由没挂上，P0-7 没法验')
  } else {
    const st = JSON.parse(await call('GET', '/api/deskpet/state') || '{}')
    if (st.ok !== true) bad('GET /state 没返回 ok：' + JSON.stringify(st).slice(0, 160))
    else {
      eq(st.home, HOME, 'state.home 是实际状态目录')
      if (Object.prototype.hasOwnProperty.call(st, 'companionMode')) ok('state 带 companionMode')
      else bad('state 缺 companionMode —— 面板陪伴标题会显示未知')
      if (Object.prototype.hasOwnProperty.call(st, 'companionScene')) ok('state 带 companionScene')
      else bad('state 缺 companionScene —— 面板陪伴场景显示不出来')
    }
  }
}

console.log('\nP0-8 movie identify 必须透传 reject / url')
{
  /* movieHub 是 index.js 闭包里的实例，没法从测试里换掉；这里只能静态钉死
   * 路由的形状。hub 层 reject 行为已有 pet-movie-hub-test.mjs:203 覆盖，
   * 两层合起来才是完整链路。 */
  const m = idx.match(/path === '\/api\/deskpet\/pet\/movie\/identify'[\s\S]{0,400}?movieHub\.identify\(([\s\S]{0,220}?)\)\)/)
  const args = m ? m[1] : ''
  if (/reject:\s*b\.reject\s*===\s*true/.test(args)) ok('identify 路由把 reject 透传了（面板「不是」按钮才有效）')
  else bad('identify 路由又丢了 reject —— 面板「不是」会变成再认一遍：' + args.slice(0, 120))
  if (/url:\s*b\.url/.test(args)) ok('identify 路由把主人手贴的 url 透传了')
  else bad('identify 路由又丢了 url —— 手贴网址会被静默忽略：' + args.slice(0, 120))
}

cleanup()
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有回退 —— 六项 P0 是地基，不许带着失败往下走'); process.exit(1) }
console.log('六项 P0 全部守住 ✅')
/* 🔴 apply() 里有常驻定时器，成功路径必须显式退出，否则测试挂住 */
process.exit(0)
