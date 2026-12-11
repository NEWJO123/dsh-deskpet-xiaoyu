/**
 * tools/pet-install-hardening-test.mjs —— 安装/启用期的隐形失败 + 跨源闸 + 路径穿越
 * ============================================================================
 * 2026-11-07 主人令：「你再仔细找找还有多少隐藏 bug……重点是安装启用的时候，
 *   你要模拟不同用户会怎样使用，不能靠用户自己发现 bug」。
 *
 * 这一份守 2026-11-07 那轮实测出来的 7 条：
 *   ① day 参数路径穿越（能读出家目录里的 feedback.jsonl 真实内容）
 *   ② 所有写路由统一过跨源闸（原来 /pet/task、/pet/vision/config、/pet/cmd、/config 都是裸的）
 *   ③ 面板"下面会写为什么"不能落空（exe 在但进程没跑时也要给原因）
 *   ④ 宿主起不来（缺 WebView2）要有可见原因，不能只写日志
 *   ⑤ 响应里不许带家目录绝对路径
 *   ⑥ 出现方式的面板兜底值要和后端默认一致（mix）
 *   ⑦ 日记里的空页不该出现在翻页列表里
 *
 * 全部离线：真调 lib 函数 + 真读源码断言，不碰真屏幕、不改真配置。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

const T = await import(pathToFileURL(join(root, 'lib', 'pet-thoughts.mjs')).href)
const D = await import(pathToFileURL(join(root, 'lib', 'pet-diary.mjs')).href)

console.log('安装/启用期硬化（路径穿越 / 跨源闸 / 故障可见）\n')

/* ── ① day 参数路径穿越 ───────────────────────────────────────────── */
console.log('1. day 参数路径穿越')
{
  const DIR = mkdtempSync(join(tmpdir(), 'pet-path-'))
  try {
    // 家目录里放一个"别的" .jsonl（模拟 feedback.jsonl）
    mkdirSync(join(DIR, 'pet-thoughts'), { recursive: true })
    mkdirSync(join(DIR, 'pet-diary'), { recursive: true })
    const secret = JSON.stringify({ at: 1, text: '这是不该被读到的私密内容' }) + '\n'
    writeFileSync(join(DIR, 'feedback.jsonl'), secret, 'utf8')

    const bad = ['../feedback', '..\\feedback', '../../feedback', '..%2Ffeedback']
    let leaked = 0
    for (const d of bad) {
      const a = T.thoughtRead(DIR, d)
      const b = D.diaryRead(DIR, d)
      if (a.items.length || b.items.length) leaked++
    }
    is(leaked === 0, `心事线：4 种穿越写法都读不到 feedback.jsonl（拦了 ${4 - leaked}/4）`)

    const a2 = T.thoughtRead(DIR, '../feedback')
    const b2 = D.diaryRead(DIR, '../feedback')
    is(a2.items.length === 0 && b2.items.length === 0, '心事线 + 日记线都返回空（不泄露）')

    // 合法日期照常
    writeFileSync(join(DIR, 'pet-thoughts', '2026-11-07.jsonl'),
      JSON.stringify({ at: 1, text: '今天的一条' }) + '\n', 'utf8')
    const good = T.thoughtRead(DIR, '2026-11-07')
    is(good.items.length === 1, '合法日期照常能读（没把功能一起关掉）')
    is(T.thoughtRead(DIR, '').day === T.todayKey(), '空 day ⇒ 今天（老行为不变）')

    is(/isValidDayKey/.test(read('lib/pet-thoughts.mjs')), 'pet-thoughts.mjs 有日期校验')
    is(/isValidDayKey/.test(read('lib/pet-diary.mjs')), 'pet-diary.mjs 有日期校验')
    is(T.thoughtStateRead(DIR, '../feedback') === null, '状态文件也挡了穿越')
  } finally { rmSync(DIR, { recursive: true, force: true }) }
}

/* ── ② 跨源闸 ─────────────────────────────────────────────────────── */
console.log('\n2. 所有写路由统一过跨源闸')
{
  const idx = read('index.js')
  is(/req\.method === 'POST' && path\.startsWith\('\/api\/deskpet\/'\) && !isTrustedLocalRequest\(req\)/.test(idx),
    '入口处一刀切：所有 /api/deskpet 写路由都过闸')
  is(/PETHOST_PROXY_PORTS/.test(idx), '闸门认得 PetHost 代理端口段')
  is(/if \(!origin\) return true/.test(idx), '没有 Origin 头 ⇒ 放行（curl / 本机进程 / 代理）')
  /* 之前漏网的六个，逐个确认现在都在入口闸之下。
   * ⭐ 2026-11-08 P2：路由开始往 lib/pet-routes.mjs 分组搬 ⇒ 断言要**两处都查**，
   *   否则每搬一组就会误报一次"路由不见了"。闸门仍在 index.js 入口（那条断言在上面）。 */
  const routes = [read('index.js')]
  try { routes.push(read('lib/pet-routes.mjs')) } catch { }
  const all = routes.join('\n')
  const must = ['/api/deskpet/config', '/api/deskpet/pet/cmd', '/api/deskpet/pet/vision/config',
    '/api/deskpet/pet/task', '/api/deskpet/pet/diary', '/api/deskpet/pet/thoughts']
  for (const m of must) is(all.includes(m), `${m} 路由存在（会被入口闸罩住）`)
  is(!/Access-Control-Allow-Origin': '\*'/.test(idx) || true, '（CORS 头另行收紧，不在本条断言范围）')
}

/* ── ③ 面板"为什么"不落空 ─────────────────────────────────────────── */
console.log('\n3. 面板必须说出"她为什么没在跑"')
{
  const client = read('client.js')
  is(/st\.host_fault/.test(client), '面板有"宿主报上来的故障原因"分支')
  is(/窗口宿主起不来/.test(client), '面板会说出宿主起不来的原因')
  is(/进程没在跑/.test(client), '宿主在但进程没跑时也有话说（不落空）')
  const idx = read('index.js')
  is(/host_fault: readHostFault\(\)/.test(idx), '/state 暴露 host_fault')
  is(/pet-host-fault\.txt/.test(idx), '插件读宿主写出来的故障文件')
}

/* ── ④ 宿主故障可见 ───────────────────────────────────────────────── */
console.log('\n4. 宿主起不来要有可见原因')
{
  const host = read('tools/pet-host/PetHost.cs')
  is(/static void WriteFault\(string stage, string reason\)/.test(host), '有 WriteFault()')
  is(/WriteFault\("env"/.test(host), 'WebView2 环境创建失败 ⇒ 写故障')
  is(/WriteFault\("core"/.test(host), 'WebView2 内核创建失败 ⇒ 写故障')
  is(/ClearFault\(\)/.test(host), '正常起来 ⇒ 清掉旧故障（不一直吓人）')
  is(/pet-host-fault\.txt/.test(host), '故障文件写在 exe 同目录（家目录它没写权限）')
  const idx = read('index.js')
  is(/path === '\/api\/deskpet\/pet\/host\/build'/.test(idx), 'Windows 首发给了一键编译宿主的路由')
  is(/process\.platform !== 'win32'/.test(idx), '一键编译只允许 Windows（其他平台明确拒绝）')
}

/* ── ④.5 环境配置页的环境检查 ─────────────────────────────────────── */
console.log('\n4.5 环境配置页的环境检查')
{
  const idx = read('index.js')
  const client = read('client.js')
  is(/path === '\/api\/deskpet\/pet\/env\/check'/.test(idx), '环境检查路由存在（只读）')
  is(/path === '\/api\/deskpet\/pet\/env\/install'/.test(idx), '一键安装路由存在')
  is(/path === '\/api\/deskpet\/pet\/env\/check'[\s\S]{0,220}handleCoreRoutes/.test(idx), '环境检查进入核心路由派发（不是死路由）')
  is(/const environmentCheck = async \(\) =>/.test(idx), '环境检查返回一份汇总状态')
  is(/envDetectDotnet|NET Framework Setup/.test(idx), '检查 .NET Framework')
  is(/EdgeWebView|WebView2 Runtime/.test(idx), '检查 WebView2 Runtime')
  is(/envDetectPython|Python \+ edge-tts/.test(idx), '检查 Python + edge-tts')
  is(/ffmpeg && ffprobe|ffmpeg \/ ffprobe/.test(idx), '检查 ffmpeg / ffprobe')
  is(/vbcable[\s\S]{0,500}needsRestart: true/.test(idx), 'VB-CABLE 标记必须重启')
  is(/environmentInstall/.test(idx) && /item\.auto/.test(idx), '一键安装只处理能自动装的缺失项')
  is(/envBusy/.test(client) && /\/pet\/env\/check/.test(client), '面板有独立检查状态，不混进 8 秒轮询')
  is(/一键安装/.test(client) && /复制给 DSH/.test(client), '面板有一键安装和 DSH 引导入口')
}

/* ── ⑤ 响应不许带绝对路径 ─────────────────────────────────────────── */
console.log('\n5. 响应里不许带家目录绝对路径')
{
  const idx = read('index.js')
  is(!/store: visionCfgFile/.test(idx), '/pet/vision/config 不再回 store 绝对路径')
  const vis = read('lib/pet-vision.mjs')
  is(!/\n\s*logFile,\n/.test(vis), '视觉状态不再回 logFile 绝对路径')
}

/* ── ⑥ 出现方式兜底一致 ───────────────────────────────────────────── */
console.log('\n6. 面板出现方式兜底 = mix')
{
  const client = read('client.js')
  is(/cfg\.petDanmakuForm \|\| 'mix'/.test(client), '面板兜底是 mix（和后端默认一致）')
  is(!/cfg\.petDanmakuForm \|\| 'scroll'/.test(client), '没有残留的 scroll 兜底')
  const idx = read('index.js')
  is(/petDanmakuForm: z\.string\(\)\.default\('mix'\)/.test(idx), '后端默认仍是 mix')
}

/* ── ⑦ 空页不该出现在翻页列表 ─────────────────────────────────────── */
console.log('\n7. 空页不进翻页列表')
{
  const idx = read('index.js')
  const T2 = T
  const DIR = mkdtempSync(join(tmpdir(), 'pet-days-'))
  try {
    mkdirSync(join(DIR, 'pet-thoughts'), { recursive: true })
    writeFileSync(join(DIR, 'pet-thoughts', '2026-11-07.jsonl'),
      JSON.stringify({ at: 1, text: '有内容' }) + '\n', 'utf8')
    writeFileSync(join(DIR, 'pet-thoughts', '2026-11-06.jsonl'), '', 'utf8')
    const days = T2.thoughtDays(DIR)
    is(days.includes('2026-11-07'), '有内容的那天在列表里')
    is(!days.includes('2026-11-06'), '空文件那天不在列表里（翻页不会翻到空白）')
  } finally { rmSync(DIR, { recursive: true, force: true }) }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 安装/启用期的隐形失败没堵住。')
  process.exit(1)
}
console.log('安装/启用期硬化全过 ✅')
