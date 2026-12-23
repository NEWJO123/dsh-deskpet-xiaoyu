/**
 * dsh-deskpet-xiaoyu —— 自检
 * ============================================================================
 *
 * ⭐ 2026-10-25 深夜 拆分时**重写**的。
 *   原来这份是**从抖音插件整份复制过来的**（开头那行就写着「dsh-douyin-scroll 本地预检」，
 *   里面全是"人设分家 / 私信发送方判据 / 采集门槛 / 扫码登录"那些抖音的事）。
 *   复制来的自检有个更坏的后果：它检查的东西**跟本插件无关**，
 *   于是真正会坏的地方（窗口起不来、口型不动、配置被清空）一条都测不到。
 *
 * ## 这份自检守什么
 *   1. 包结构（package.json / cordis.patch / files 清单）
 *   2. 语法（node --check，全部 JS/mjs）
 *   3. 独立性 —— ⭐ 主人「宠物单独做一个模块」的验收标准
 *   4. 宿主进程（她的身体）：几何常量、命中区、UTF-8、排障通道
 *   5. 配置安全（空值不许清空设置 —— 踩过）
 *   6. 语音 + 嘴型（振幅驱动，不是随机）
 *   7. 弹幕循环 / 输入框位置 / 状态栏新结构
 *   8. 素材私货保护
 *   9. 面板渲染 + 离线单测
 *
 * 用法：node selfcheck.mjs
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const skip = (m) => { console.log(`  ⏭  ${m}`) }
/** 读文件，读不到给空串（断言自然失败，但不会把整段检查炸掉） */
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
/**
 * 去掉注释后再做断言。
 * 🔴 为什么要这个：好几条断言是"某段代码**不许**出现"（比如不许用 File.Move、
 *    页面不许调抖音接口）。而这些词在**解释性注释**里天然会出现
 *    （"不能用 File.Move，因为…"），全文件搜就会**把正确的代码判成错的**。
 *    这种假失败比漏测更糟：它逼人去删掉有价值的注释。
 */
const stripComments = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')     // 块注释
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ') // 行注释（避开 http:// 这种）

console.log('dsh-deskpet-xiaoyu 自检\n')

console.log('1. 包结构')
try {
  const pkg = JSON.parse(readIf(join(here, 'package.json')) || '{}')
  if (pkg.name === 'dsh-deskpet-xiaoyu') ok('包名 dsh-deskpet-xiaoyu')
  else bad(`包名不对：${pkg.name}`)
  if (pkg.dsh?.bundle?.patch) ok('声明了 bundle patch（能被 dsh plugin add 装进去）')
  else bad('没声明 dsh.bundle.patch')
  if (pkg.dsh?.client?.platform === 'web') ok('声明了浏览器半端（设置页才有「桌宠」）')
  else bad('没声明 dsh.client.platform')
  if (pkg.main && existsSync(join(here, pkg.main))) ok(`入口存在（${pkg.main}）`)
  else bad('入口文件不存在')
  const files = Array.isArray(pkg.files) ? pkg.files : []
  for (const [dir, why] of [['tools', '页面/宿主源码'], ['lib', '语音/日记模块'], ['personas', '人格档案']]) {
    if (files.some((f) => f.startsWith(dir))) ok(`files 含 ${dir}/（${why} 会随包发布）`)
    else bad(`files 不含 ${dir}/ —— 装完这块就没了`)
  }
} catch (e) { bad(`包结构检查跑不起来：${e.message}`) }

console.log('\n2. cordis.patch.yml')
try {
  const y = readIf(join(here, 'cordis.patch.yml'))
  if (/id:\s*deskpet\b/.test(y)) ok('patch 里的 id = deskpet（设置页写配置的前提）')
  else bad('patch 里没有 id: deskpet')
  if (/name:\s*dsh-deskpet-xiaoyu/.test(y)) ok('name = dsh-deskpet-xiaoyu')
  else bad('name 不对')
} catch (e) { bad(`patch 检查跑不起来：${e.message}`) }

console.log('\n3. JS / MJS 语法（node --check）')
try {
  const files = []
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (n === 'node_modules' || n === '.git' || n === 'assets') continue
      /* 🔴 2026-11-07：跳过**运行时产物**目录。
         *   tools/pet-host/pet-udf/ 里是 WebView2 的用户数据，PetHost 正在删里面的
         *   .tmp 文件 ⇒ 扫到一半文件没了 ⇒ ENOENT ⇒ 整个语法检查挂掉
         *   （实测过一次：'语法检查跑不起来：ENOENT … EBWebView….tmp'）。
         *   这些目录本来就 .gitignore 了，不该进语法扫描。 */
      if (/udf/i.test(n) || n === '.nuget-pkg' || n === 'deskpet' || n === '.dsh') continue
      const p = join(d, n)
      let st
      try { st = statSync(p) } catch { continue }   // 扫的过程中被删了，跳过
      if (st.isDirectory()) walk(p)
      else if (/\.(mjs|cjs|js)$/.test(n)) files.push(p)
    }
  }
  walk(here)
  let badN = 0
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' })
    if (r.status !== 0) { bad(`语法错：${f.replace(here, '.')} ${String(r.stderr || '').slice(0, 120)}`); badN++ }
  }
  if (!badN) ok(`${files.length} 个 JS/MJS 文件语法都过`)
} catch (e) { bad(`语法检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   4. 不许依赖别的插件（主人「宠物单独做一个模块」的验收标准）
   ──────────────────────────────────────────────────────────────────────
   这条是本次拆分的**核心**，必须硬守：
     · 宠物侧代码不许出现 `douyin-duty` / `bili-duty` 之类别的插件的家目录
     · 与外界唯一的接口是「状态源」（ctx.get('deskpetStateSource')），而且是只读的
     · 别的插件不在时，她自己要能活（有自算状态的分支）

   ⚠️ 为什么这么死守：2026-10-21 出过「一个插件的台词被抄进另一个插件的章程」，
     两个插件的话术串了。物理上读不到，才谈得上"分家"。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n4. 独立性（拆分的验收标准）')
try {
  const idx = readIf(join(here, 'index.js'))
  const petjs = readIf(join(here, 'tools', 'pet-page', 'pet.js'))
  // ⚠️ 断言看的是**去掉注释后的代码**：这些词在解释性注释里天然会出现
  //    （"原来叫 /api/douyin-duty，拆分后改成 /api/deskpet"），
  //    全文件搜会把正确的代码判成错的。
  const idxCode = stripComments(idx)
  const petjsCode = stripComments(petjs)

  const forbidden = /['"`][^'"`]*(douyin-duty|bili-duty)[^'"`]*['"`]/g
  const hit = [...idxCode.matchAll(forbidden)].map((m) => m[0])
  if (!hit.length) ok('index.js 不读任何别的插件的家目录（只认自己的 stateDir）')
  else bad(`index.js 里写死了别的插件的路径：${hit.slice(0, 3).join(' , ')}`)

  if (/deskpetStateSource/.test(idxCode)) ok('用 deskpetStateSource 作为唯一连接点')
  else bad('没有 deskpetStateSource —— 那联动是怎么做的？')
  // 契约：只认 read 字段（只读），不许让外人拿到写能力
  if (/typeof\s+s\.read\s*!==\s*'function'/.test(idxCode) || /typeof\s+s\.read\s*===\s*'function'/.test(idxCode)) {
    ok('状态源只要求 read()（只读契约，不让别人伸手改她）')
  } else bad('状态源契约不清楚')
  if (/needLink|linked:\s*false/.test(idxCode)) ok('没接上状态源时有"自己算"的分支，不假装')
  else bad('没有"没接上"的分支 —— 不装抖音她是不是就哑了？')
  if (!/api\/douyin-duty/.test(petjsCode)) ok('页面调的是 /api/deskpet（不是抖音的接口）')
  else bad('页面还在调 /api/douyin-duty')
  /* 🔴 2026-10-26：diary.html 漏改了（pet.js 改了、它没改）⇒
   *    日记页在宿主里打开**永远是空的**，而且不报错（404 被静默吞掉）。
   *    这种"一个页面改了、另一个忘了"最容易漏，所以单独钉一遍。 */
  const diaryHtmlCode = stripComments(readIf(join(here, 'tools', 'pet-page', 'diary.html')))
  if (!/api\/douyin-duty/.test(diaryHtmlCode)) ok('日记页也调的是 /api/deskpet（不漏改）')
  else bad('diary.html 还在调 /api/douyin-duty —— 日记页会永远是空的')
  if (/join\(pluginDir,\s*'personas'/.test(idxCode)) ok('人格档案只读自己包里的 personas/（人设分家）')
  else bad('人格档案来源不明 —— 会不会又读到外面去')
} catch (e) { bad(`独立性检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   5. 宿主进程（她的身体）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n5. 宿主进程（PetHost）')
try {
  const cs = readIf(join(here, 'tools', 'pet-host', 'PetHost.cs'))
  if (cs.length > 50_000) ok(`PetHost.cs 在（${Math.round(cs.length / 1024)}KB）`)
  else bad('PetHost.cs 缺失或过小')

  /* 🔴 2026-11-13：全屏弹幕窗必须用 `SystemParameters.WorkArea`（WPF 里已是 DIP）直接铺满。
   *   上一版误以为它是物理像素、又除了一次 PxPerDip ⇒ 1325×878 变成 735×487（半屏）。
   *   守：BuildDanmakuWindow 里不许再出现 waRaw / `wa.Width / k` 这种二次换算。 */
  {
    const i0 = cs.indexOf('static void BuildDanmakuWindow()')
    const block = i0 >= 0 ? cs.slice(i0, i0 + 2200) : ''
    if (/var wa = SystemParameters\.WorkArea;/.test(block) && !/waRaw|wa\.Width\s*\/\s*k/.test(block)) {
      ok('全屏弹幕窗按 WorkArea（DIP）铺满，没有重复做 DPI 换算')
    } else bad('全屏弹幕窗尺寸又混单位了 —— 会把整屏缩成半屏')
  }

  /* ⭐ 2026-11-25：原神登录页 topmost 修复必须保持“只认原神/米哈游启动器”的窄边界。
   *   这里钉住方法存在、两个进程白名单、以及 actTimer 里的调用，防止以后误扩成全局抢层。 */
  {
    const i0 = cs.indexOf('static IntPtr GenshinLoginCoverHwnd')
    const block = i0 >= 0 ? cs.slice(i0, i0 + 8000) : ''
    const hasCall = /try \{ KeepAboveGenshinLogin\(\); \} catch/.test(cs)
    if (block && /YuanShen/.test(block) && /HYP/.test(block)
      && /IsGenshinProcessName/.test(block) && /UnityWndClass/.test(block)
      && /SetWindowPos\(Hwnd,\s*\(IntPtr\)\(-1\)/.test(block) && hasCall) {
      ok('原神登录层 topmost 修复存在且只认 YuanShen/HYP')
    } else bad('原神登录层 topmost 修复缺失或边界被扩大')
  }

  // build 脚本必须纯 ASCII（PS 5.1 读 BOM-less .ps1 当 ANSI，含 emoji/中文会解析失败）
  const bp = join(here, 'tools', 'pet-host', 'build-host.ps1')
  if (existsSync(bp)) {
    const bytes = readFileSync(bp)
    const nonAscii = bytes.filter((x) => x > 127).length
    if (nonAscii === 0) ok('build-host.ps1 是纯 ASCII（PS 5.1 才不会解析失败）')
    else bad(`build-host.ps1 有 ${nonAscii} 个非 ASCII 字节 —— PS 5.1 会报 Unexpected token`)
    const bt = readFileSync(bp, 'utf8')
    if (/SHA256|Get-FileHash/.test(bt)) ok('build 脚本校验部署产物（Copy-Item 会静默失败，踩过）')
    else bad('build 脚本没校验 —— 会出现"编译成功但跑的还是旧 exe"')
  } else bad('没有 build-host.ps1')

  /* 🔴 2026-10-30：所有 .ps1 都必须能被 PS 5.1 **解析**。
   *   背景：hud-read-test.ps1 里中文提示语被 ANSI 解码成乱码，乱码吃掉了一个
   *   字符串终结符 ⇒ 整个脚本报 "Unexpected token"，压根跑不起来。
   *   ⚠️ 一开始想用"纯 ASCII 字节数"来判，但那是**假警报**：board-scan.ps1
   *   有 3 个非 ASCII 字节却能正常解析运行。真正该判的是"解析器报不报错" ⇒
   *   改用 tools/ps-parse-check.ps1（用 PS 自己的解析器逐个 parse）。 */
  {
    const checker = join(here, 'tools', 'ps-parse-check.ps1')
    if (!existsSync(checker)) {
      bad('没有 tools/ps-parse-check.ps1（.ps1 解析闸没了）')
    } else {
      const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', checker],
        { encoding: 'utf8', timeout: 120_000, windowsHide: true })
      const line = String(r.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => x.startsWith('{')).pop() || ''
      let j = null
      try { j = JSON.parse(line) } catch { }
      if (!j) {
        bad('.ps1 解析闸跑不起来：' + String(r.stderr || r.stdout || '').slice(0, 160))
      } else if (j.ok) {
        ok(`tools/ 下 ${j.files} 个 .ps1 全部能被 PS 5.1 解析`)
      } else {
        const detail = (j.errors || []).slice(0, 3).map((e) => `${e.file}: ${e.message}`).join(' | ')
        bad(`${(j.errors || []).length} 个 .ps1 解析失败：${detail}`)
      }
    }
  }

  /* 🔴 2026-11-10：170 → 290。
     旧值 170 时气泡底边在 y≈166，可用垂直空间只有 166px，而 CSS 写 max-height:78vh
     (468px) + overflow:hidden 且没有滚动条 ⇒ 超过约 200 字的回复**上半截永远看不见**。
     现在 290（窗口 520×720），配 JS 算的 --bubble-max-h + 超长自动分段兜住。
     ⚠️ 这里断言的是"够不够大"，不是死记 290 —— 主人可以用 pet-window-pos.json 调，
        但**不许**退回 170 以下（那会重新开始裁字）。 */
  /* 🔴 2026-11-11：主人要求缩短气泡带，290 → 170。
     170 仍配 JS 算的 --bubble-max-h + 超长自动分段 + 内部滚动，长回复不会裁；
     这里只守住“不要小于 170”。 */
  const band = Number((cs.match(/static\s+int\s+BubbleBand\s*=\s*(\d+)/) || [])[1])
  if (band >= 170) ok(`气泡带 ${band}（≥170：主人要求的短气泡带）`)
  else bad(`气泡带常量 ${band} 太小 —— 再加高窗口会顶到工作区`)
  const fg = (cs.match(/static\s+int\s+FootGap\s*=\s*(\d+)/) || [])[1]
  if (Number(fg) >= 172) ok(`FootGap=${fg}（够装 状态栏 44 + 间距 + 输入框最大高）`)
  else bad(`FootGap=${fg} 太小 —— 输入框长高会被窗口底边裁`)

  if (/IsPointOnPet/.test(cs) && /InsideBox/.test(cs)) ok('有命中判定（透明留白点击穿透）')
  else bad('没有命中判定 —— 整个方框会吃掉桌面点击')

  if (/DkValid\s*&&\s*InsideBox/.test(cs)) ok('命中区算进了 #dock（状态栏隐身时输入框还点得开）')
  else bad('命中区没算 #dock —— 状态栏隐身时输入框点不开')

  if (/HttpReadRequest/.test(cs)) ok('请求体按 UTF-8 解（中文不会变 ?）')
  else bad('请求体还是 ASCII 整包解 —— 中文会变问号')
  /* 🔴 2026-10-26 修正这条断言的含义：
   *   原来禁掉的是"**拿 File.Move 当认领手段**"——因为它在这台机上恒定失败，
   *   当认领用会导致同一个文件被反复执行（历史上堆过 149 条重复消息）。
   *   ⇒ 认领必须靠 **FileShare.None 独占句柄**（拿到就归我，别人打不开）。
   *   现在排障文件还多了一步"改名"（pet-test.txt ⇒ .done），但那是**认领之后**的
   *   清理动作（失败也无妨：内容已在手里，且 LastTestCmd 已记住，不会重复执行）。
   *   ⇒ 所以判据应该是"认领靠独占句柄"，而不是"整个文件里不许出现 File.Move"。 */
  const csCode5 = stripComments(cs)
  if (/FileShare\.None/.test(csCode5)) ok('排障文件用独占句柄认领（rename 当认领手段在本机不可用）')
  else bad('排障文件没有用独占句柄认领')
  // 认领必须发生在改名/删除**之前**（顺序反了就等于用 rename 当认领）
  const iClaim5 = csCode5.indexOf('FileShare.None')
  const iMove5 = csCode5.indexOf('File.Move(testFile')
  if (iClaim5 > 0 && iMove5 > 0 && iClaim5 < iMove5) {
    ok('认领（独占句柄）在改名清理**之前** ⇒ rename 没有被当认领手段')
  } else bad('排障文件认领/清理顺序不对 —— rename 不能当认领用')
  if (/StuckTestFileLogged/.test(csCode5)) ok('排障文件拿不走时会记住（不再每 500ms 刷一次日志）')
  else bad('排障文件会一直刷「防重放」日志，把真正的报错淹掉')
} catch (e) { bad(`宿主检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   6. 配置不许被空值清空（2026-10-25 事故）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n6. 配置安全（空值不许清空设置）')
try {
  const idx = readIf(join(here, 'index.js'))
  const bodyOf = (sig, endSig) => {
    const i = idx.indexOf(sig)
    if (i < 0) return ''
    const rest = idx.slice(i)
    const e = rest.indexOf(endSig)
    return e > 0 ? rest.slice(0, e) : rest.slice(0, 3000)
  }
  const saveBody = bodyOf('const saveCfg = (patch) =>', '/* ── 人格档案')
  if (/Object\.keys\(DEFAULTS\)/.test(saveBody)) ok('saveCfg 的空值保护是通用的（遍历所有字符串字段）')
  else bad('saveCfg 空值保护退化成写死键名了')
  if (/差点被空值覆盖/.test(saveBody)) ok('保住值会记日志')
  else bad('保住值不记日志 —— 出事查不出来')
  if (/\.lost-/.test(saveBody)) ok('真要丢值会先备份 .lost-<时间戳>')
  else bad('没有备份')
  const loadBody = bodyOf('const loadCfg = () =>', 'const cfg = loadCfg()')
  if (/cur\.trim\(\)/.test(loadBody) && /disk\.trim\(\)/.test(loadBody)) {
    ok('loadCfg 也有兜底（表单空、磁盘非空 ⇒ 用磁盘）')
  } else bad('loadCfg 没做空值兜底 —— 表单空会把磁盘值顶掉')
  /* ⭐ 2026-11-03：桌宠识图/聊天必须跟**当前 DSH 会话**的模型走。
     主人实测：聊天用 chat-model，识图却去用全局默认的
     chat-model-old（已下架）⇒ 报 UNKNOWN_MODEL。 */
  const routeBody = bodyOf('const pickSessionRoute = () =>', 'const pickRoute = () =>')
  if (/modelSelection/.test(routeBody) && /pending/.test(routeBody) && /lastUsed/.test(routeBody)) {
    ok('识图/聊天路由优先读当前会话的 modelSelection（不是只读全局默认）')
  } else bad('识图路由没读当前会话的 modelSelection —— 换模型后识图会跟聊天不一致')
} catch (e) { bad(`配置安全检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   7. 语音 + 嘴型（主人：「语音输出要跟嘴型对上」）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n7. 语音 + 嘴型同步')
try {
  const tts = readIf(join(here, 'lib', 'pet-tts.mjs'))
  const petjs = readIf(join(here, 'tools', 'pet-page', 'pet.js'))
  const idx = readIf(join(here, 'index.js'))

  for (const n of ['DEFAULT_VOICE', 'cleanForSpeech', 'synthesize', 'pickVoice', 'makeTtsCache']) {
    if (new RegExp(`export\\s+(const|function|async\\s+function)\\s+${n}\\b`).test(tts)) ok(`语音模块导出 ${n}`)
    else bad(`lib/pet-tts.mjs 缺导出 ${n}`)
  }
  if (/zh-CN-XiaoyiNeural/.test(tts)) ok('默认音色是中文女声')
  else bad('默认音色不是中文')

  if (/createAnalyser/.test(petjs)) ok('页面建了 AnalyserNode')
  else bad('没建 AnalyserNode —— 嘴型不可能对上声音')
  if (/getByteTimeDomainData/.test(petjs)) ok('用时域 RMS（频域峰值会让嘴乱抖）')
  else bad('没读时域数据')
  if (/src\.connect\(analyser\)/.test(petjs)) ok('音源先接 analyser 再出声（不接就恒为 0）')
  else bad('音源没接 analyser —— readRms 恒 0，嘴不动')
  if (/decodeAudioData/.test(petjs) && !/createMediaElementSource/.test(petjs)) {
    ok('走 decodeAudioData（<audio>+MediaElementSource 跨域会污染）')
  } else bad('音频路径有问题')
  if (/tgt\.mouthOpen\s*=\s*Math\.max\([^)]*envOpen/.test(petjs)) ok('包络真的并进 mouthOpen')
  else bad('算出的包络没并进 mouthOpen')
  if (!/System\.Speech|SpeechSynthesizer/i.test(idx + tts)) ok('没有 SAPI 兜底（本机只有英文音色）')
  else bad('出现 SAPI 了 —— 会用英文念中文')

  if (/audio\/mpeg/.test(idx)) ok('语音接口回 audio/mpeg 二进制')
  else bad('语音接口没回二进制')
  if (/ttsEnqueue/.test(idx)) ok('合成走统一入口（同句并发会归并）')
  else bad('没限并发')
  /* ⭐ 2026-10-28 09:54：三段播报的 ①②③ 要能同时合成 —— 串行排队是"回话慢"的大头 */
  if (/TTS_LANES\s*=\s*3/.test(idx)) ok('TTS 合成 3 路并发（①②③ 不再排队 6 秒）')
  else bad('TTS 还是串行 —— 三段播报会慢约 4 秒')
  if (/ttsInflight/.test(idx)) ok('同一句并发请求会归并（不会两个进程写同一个文件）')
  else bad('同句并发没归并 —— 可能写坏同一个 mp3')
} catch (e) { bad(`语音检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   8. 弹幕 + 底部停靠区
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n8. 弹幕循环 / 输入框位置 / 状态栏新结构')
try {
  const pjs = readIf(join(here, 'tools', 'pet-page', 'pet.js'))
  const css = readIf(join(here, 'tools', 'pet-page', 'pet.css'))
  const html = readIf(join(here, 'tools', 'pet-page', 'index.html'))
  const dhtml = readIf(join(here, 'tools', 'pet-page', 'danmaku.html'))

  if (/const\s+dmQueue\s*=\s*\[\]/.test(pjs) && /dmQueue\.push\(/.test(pjs) && /dmQueue\.shift\(\)/.test(pjs)) {
    ok('弹幕走统一队列（发不出去就留着，不丢）')
  } else bad('弹幕没有队列 —— 会丢字')
  if (/function\s+pumpDanmaku/.test(pjs)) ok('有统一泵（单一发射出口）')
  else bad('没有发射泵')
  if (/dmPhraseBag/.test(pjs)) ok('洗牌袋（一轮不重复 ⇒ 循环播放）')
  else bad('没有洗牌袋 —— 随机抽会复读')
  if (/danmakuPhrasePool/.test(pjs)) ok('语句池拼了各状态台词（不只有 6 句）')
  else bad('语句池太小')

  const iDisp = pjs.indexOf("el.style.display = 'block'")
  const iMeas = pjs.indexOf('const elW =')
  if (iDisp > 0 && iMeas > 0 && iDisp < iMeas) ok('先 display:block 再量宽度（不可见元素量出来是 0）')
  else bad('量宽度顺序错 —— 长句会卡在左边出不去')
  if (/getBoundingClientRect\(\)\.width|scrollWidth/.test(pjs)) ok('弹幕距离按自身宽度算')
  else bad('弹幕距离写死 —— 长句会留残字')
  /* ⚠️ 2026-10-26：全屏弹幕页**不再**读 getBoundingClientRect 量宽度 ——
   *    那是**强制同步 layout**（满屏 48 条时要重排整个层）⇒ 卡顿主因。
   *    现在改成 estimateWidth() 自己算（中文 1.0 / ASCII 0.62 字宽）。
   *    ⇒ 断言改为：要么读 layout，要么用 estimateWidth（不能两者都没有）。 */
  if (/getBoundingClientRect\(\)\.width/.test(dhtml)) ok('全屏弹幕页也按自身宽度算')
  else if (/estimateWidth/.test(dhtml) && /const dist = vw \+ elW/.test(dhtml)) {
    ok('全屏弹幕页用 estimateWidth 算宽度（没有强制 layout）')
  } else bad('全屏弹幕页还是写死距离')

  const iTool = html.indexOf('id="toolbar"')
  const iTalk = html.indexOf('id="talkbar"')
  if (iTool > 0 && iTalk > 0 && iTool < iTalk) ok('DOM 顺序：状态栏在输入框前面（页面上下才对）')
  else bad('DOM 顺序错了')
  const talkBlock = (css.match(/#talkbar\s*\{[\s\S]*?\}/) || [''])[0]
  if (talkBlock && !/\bbottom\s*:/.test(talkBlock)) ok('#talkbar 不自己写 bottom（不再两个 fixed 打架）')
  else bad('#talkbar 又写 bottom 了')
  if (/#toolbar\s*\.tb\s*\{[^}]*width:\s*30px/.test(css)) ok('状态栏按钮已加大到 30px')
  else bad('状态栏按钮还是小尺寸')
  if (!/setToolbarVisible|toolbar-toggle/.test(pjs)) ok('页面不再有「按钮条」开关（改为自动淡入淡出）')
  else bad('页面还留着「按钮条」开关')
  if (!/id="menu"/.test(html)) ok('旧的静态 #menu 已删除')
  else bad('旧的静态 #menu 还在 —— 会和动态右键菜单打架')
  const mh = (css.match(/#chat-input[\s\S]*?max-height:\s*(\d+)px/) || [])[1]
  if (Number(mh) >= 76) ok(`输入框 max-height=${mh}px（>=4 行，不再只能三行）`)
  else bad(`输入框 max-height=${mh}px —— 又只能三行了`)
} catch (e) { bad(`弹幕/布局检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   9. 素材私货
   ──────────────────────────────────────────────────────────────────────
   ⚠️ 2026-10-26 踩过：这一段原来无条件断言 `.gitignore` 里必须有 assets/pet/，
      而 `.gitignore` **根本不随 npm 包发布**（npm 只强制带 README/package.json/LICENSE）。
      ⇒ 别人 `npm i` 装完再跑自检，会看到两条红，
        以为"素材会被推上公开仓库"—— 实际是检查脚本自己搞错了对象。
      正确做法：**只有源码仓库里才断言 .gitignore**，装完的包里跳过并说明。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n9. 素材私货保护')
try {
  const giPath = join(here, '.gitignore')
  const inRepo = existsSync(giPath)
  if (inRepo) {
    const gi = readIf(giPath)
    if (/assets\/pet\/psd\//.test(gi)) ok('.gitignore 挡住 PSD 源文件（assets/pet/psd/ 不发布）')
    else bad('.gitignore 没挡 PSD 源文件 —— 私货会被推上公开仓库')
    if (/\.exe|pet-host/.test(gi)) ok('.gitignore 挡运行时产物（exe / udf）')
    else bad('.gitignore 没挡 exe')
  } else {
    skip('不在源码仓库里（没有 .gitignore）—— 素材保护由 GitHub 仓库那边保证，包内无从判断')
  }
  const spriteDir = join(here, 'assets', 'pet', 'sprite')
  const spriteOk = existsSync(join(spriteDir, 'manifest.json'))
  if (spriteOk) ok('内置小小鱼 sprite 在（assets/pet/sprite/manifest.json）')
  else if (inRepo) bad('内置小小鱼 sprite 缺失 —— 默认形象会变成空壳')
  else skip('本地没素材（旧版安装包正常如此）')
  if (existsSync(join(spriteDir, 'model.psd'))) ok('内置小小鱼 PSD 在（assets/pet/sprite/model.psd）')
  else if (inRepo) bad('内置小小鱼 PSD 缺失 —— 引擎没模型可载')
  try {
    const pkg = JSON.parse(readIf(join(here, 'package.json')) || '{}')
    if (Array.isArray(pkg.files) && pkg.files.includes('assets/pet/sprite')) ok('package.json files 带 assets/pet/sprite')
    else bad('package.json files 没带 assets/pet/sprite —— npm 包会缺默认形象')
  } catch (e) { bad('package.json 读不了：' + e.message) }
} catch (e) { bad(`素材检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   9b. 发布前的隐私审计（2026-10-26 加）
   ──────────────────────────────────────────────────────────────────────
   🔴 实测抓到：主人的本机绝对路径散落在 10 个会随包发布的文件里
      （PetHost.cs 的兜底家目录、pet-build.py 的素材根、launch32.cmd 的整条命令…）。
      一旦发布，就是把他的机器目录结构发给全世界。
   ⇒ 这条守的是"**会发出去的东西**里不许有本机痕迹"，不是"仓库里不许"（两者不一样）。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n9b. 发布前隐私审计（扫会随包发布的文件）')
try {
  const r = spawnSync(process.execPath, [join(here, 'tools', 'release-audit.mjs')], {
    encoding: 'utf8', timeout: 120_000, cwd: here,
  })
  const out = String(r.stdout || '')
  const leaked = out.split('\n').filter((l) => l.includes('⚠️')).slice(0, 4)
  if (r.status === 0) ok('隐私审计通过（本机路径 / 真实昵称 / sec_uid / 凭证字段都没漏）')
  else bad(`隐私审计没过，这些会随包发出去：${leaked.join(' | ') || String(r.stderr || '').slice(0, 160)}`)
} catch (e) { bad(`隐私审计跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   10b. 页面脚本能不能**真的跑起来**（2026-10-26 事故）
   ──────────────────────────────────────────────────────────────────────
   🔴 那天我改 pet.js 时把 `const state = {…}` 整段盖掉了。
      后果不是"少个字段"，而是：
        · 脚本一执行就 ReferenceError ⇒ 整个 pet.js 死掉
        · initModel 没被调用 ⇒ 画布停在默认 300×150 ⇒ **人物不渲染**
        · 主人看到的是「宠物不见了」
      而当时**所有检查都是绿的**：
        · `node --check` —— 语法合法（引用不存在的变量是运行时错误）
        · selfcheck 只 grep 关键字，不知道脚本能不能跑
        · 窗口活着、接口正常、日志还在写台词 ⇒ 从外面看完全"正常"

   ⇒ 这条守的是：**脚本必须能从头执行到尾**，不是"它的字看着对"。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n10b. 页面脚本可执行性（假 DOM 里真跑一遍）')
try {
  const r = spawnSync(process.execPath, [join(here, 'tools', 'pet-page-check.mjs')], {
    encoding: 'utf8', timeout: 90_000, cwd: here,
  })
  const out = String(r.stdout || '')
  const line = out.split('\n').filter((l) => l.includes('结果：')).pop() || ''
  if (r.status === 0) ok(`pet.js 能跑完（${line.replace('结果：', '').trim()}）`)
  else {
    const bads = out.split('\n').filter((l) => l.includes('❌')).slice(0, 2).join(' ')
    bad(`pet.js 跑不起来：${bads || String(r.stderr || '').slice(0, 200)}`)
    console.log('      ⚠️ 这就是「宠物不见了」的原因 —— 脚本死了，模型没加载。')
  }
} catch (e) { bad(`页面脚本检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   10. 面板
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n10. 面板渲染（离线 React 替身）')
try {
  const r = spawnSync(process.execPath, [join(here, 'tools', 'panel-render-check.mjs')], {
    encoding: 'utf8', timeout: 60_000,
  })
  const out = String(r.stdout || '')
  const line = out.split('\n').filter((l) => l.includes('渲染检查：')).pop() || ''
  if (r.status === 0) ok(`面板渲染检查通过（${line.replace('渲染检查：', '').trim()}）`)
  else {
    const bads = out.split('\n').filter((l) => l.includes('❌')).slice(0, 3).join(' ')
    bad(`面板渲染检查失败：${bads || String(r.stderr || '').slice(0, 200)}`)
  }
} catch (e) { bad(`面板检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   12. lib/ 里不许有孤儿模块（2026-10-26 事故）
   ──────────────────────────────────────────────────────────────────────
   🔴 这次拆分出了个**只在真机上才看得见**的退化：
      `lib/pet-brain.mjs`（她的脑子）、`lib/pet-observe.mjs`（她的眼睛）、
      `lib/pet-diary.mjs`（她的日记）**文件都搬过来了，但 index.js 一行没 import**。

      后果（主人一眼就能看出不对，但我们自己的检查全绿）：
        · 「现在几点了」「今天几号」「跳个舞」一律回「嗯嗯，鱼在听呢」
        · 她的「所思所想」只剩状态文件里那句陈旧 activity
        · 日记没去重，同一句话记 9 遍

   ⇒ 这条守的是一件根本的事：**文件在 ≠ 功能在**。
     lib/ 下每个 .mjs 都必须被真 import（不是注释里提一句）。
     ⚠️ 断言基于**去掉注释后的代码**，否则解释性注释会把孤儿"洗白"。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n12. lib/ 里不许有孤儿模块（文件在 ≠ 功能在）')
try {
  const idxCode12 = stripComments(readIf(join(here, 'index.js')))
  const libs = readdirSync(join(here, 'lib')).filter((f) => f.endsWith('.mjs'))
  const libCode12 = libs.map((f) => stripComments(readIf(join(here, 'lib', f)))).join('\n')
  // 有单测覆盖的模块（扫一遍 tools/ 下所有 *-test.mjs，别只认文件名）
  const testSrc = readdirSync(join(here, 'tools'))
    .filter((f) => /-test\.mjs$/.test(f))
    .map((f) => readIf(join(here, 'tools', f)))
    .join('\n')
  for (const f of libs) {
    const mod = f.replace(/\.mjs$/, '')
    // 被 index.js 直接 import，或被 lib/ 内另一个模块 import，都算"接上了"
    // （⭐ 2026-10-28：import 允许带 ?v= 缓存指纹后缀 —— ESM 缓存排障用的，见 index.js 头部）
    const re = new RegExp(`from\\s+['"][^'"]*${mod}\\.mjs(\\?[^'"]*)?['"]`)
    /* 2026-11-05：动态 import() 也是真接线（gomoku/preset 就是运行时按需加载的）。
     * 之前只认静态 from，导致两个真在用的模块被误标"备而未接"，
     * 真正没接的模块反而混在同一句里看不清。 */
    const reDyn = new RegExp(`import\\s*\\(\\s*['"][^'"]*${mod}\\.mjs(\\?[^'"]*)?['"]`)
    const importedDirect = re.test(idxCode12)
    const importedByLib = re.test(libCode12)
    const importedDynamic = reDyn.test(idxCode12) || reDyn.test(libCode12)
    const tested = new RegExp(`${mod}\\.mjs`).test(testSrc)
    if (importedDirect) ok(`lib/${f} 被 index.js 真 import`)
    else if (importedDynamic) ok(`lib/${f} 被动态 import() 真用（按需加载）`)
    else if (importedByLib) ok(`lib/${f} 被 lib/ 内的模块真 import`)
    else if (tested) skip(`lib/${f} 有单测覆盖，但运行时不加载（离线工具 / 按设计不接）`)
    else bad(`lib/${f} 是孤儿 —— 文件在包里但没人用，功能等于不存在`)
  }
  // 三条最容易退化的调用点，单独钉一遍（别人重构时最先断的就是它们）
  for (const [sig, why] of [
    [/matchLocalIntent\(/, '对话路由要调本地意图（不调 = 什么话都回一句兜底）'],
    [/translateEvents\(/, '她的眼睛要调事件翻译（不调 = 永远念那句旧 activity）'],
    [/diaryAddTo\(/, '日记要走 pet-diary（自己抄一份 = 没有去重）'],
    // 🔴 2026-10-28：maybeThought 调成了不存在的 thoughtAdd ⇒ 心事线静默全灭两天
    [/thoughtAddTo\(/, '心事要走 pet-thoughts（调错名字 = ReferenceError 被空 catch 吞掉）'],
  ]) {
    if (sig.test(idxCode12)) ok(why)
    else bad(why.replace('要调', '没调') + ' —— 刚修过的退化又回来了')
  }
} catch (e) { bad(`孤儿模块检查跑不起来：${e.message}`) }

/* ══════════════════════════════════════════════════════════════════════
   11. 离线单测
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n11. 离线单测')
for (const [name, file] of [
  ['弹幕池化/分轨', 'pet-danmaku-test.mjs'],
  ['语音合成', 'pet-tts-test.mjs'],
  /* ⭐⭐ 2026-11-08 语音提速（主人：「现在聊天的语音合成有点慢啊」）——
   *   这一批测试守的是"快 + 一个字都不丢"，四条分工：
   *     pet-tts-split-test      切分规则（只切不改：拼回原文必须一字不差）
   *     pet-tts-worker-proto    常驻 python worker 的**行协议**（真拉子进程，不联网）
   *     pet-tts-worker-test     worker 的 JS 半边（超时 kill / 崩溃重启 / 回退 spawn）
   *     pet-tts-pipeline-test   页面流水线（边播边合成 / 打断 / 不丢字，真跑）
   *   ⚠️ 这四条都是"静默坏"型故障：切分偷字 = 听到缺句的话；worker 卡死 = 没声音；
   *      没预取 = 段间空等。光看代码看不出来，必须真跑。 */
  ['语音切分只切不改', 'pet-tts-split-test.mjs'],
  ['常驻 TTS worker 协议', 'pet-tts-worker-proto-test.mjs'],
  ['常驻 TTS worker 接线', 'pet-tts-worker-test.mjs'],
  ['语音流水线（边播边合成）', 'pet-tts-pipeline-test.mjs'],
  ['首段失败自动重试', 'pet-tts-retry-test.mjs'],
  /* ⭐⭐⭐ 2026-11-08 真事故（主人：「鼠标跟键盘的键位全改了？打不了字」）：
   *   真因不是键位被改，而是 **左 Alt 被任务机卡在按下状态**。
   *   Alt 一直按着 ⇒ 字母变 Alt+字母、滚轮变缩放、Shift 切输入法 ⇒ 像"键位全改了"。
   *   守三层：只有修饰键的 Shortcut 打回 / 每个 Shortcut 后释放 / 任务收尾+插件加载释放。 */
  ['输入安全（防卡住 Alt）', 'pet-input-safety-test.mjs'],
  /* 🔴 2026-11-08 删除：`lib/pet-relay.mjs` + `tools/pet-relay-test.mjs`
   *   是**废弃设计**的残留（"把话投进主人的 DSH 会话"那条路，index.js 从头到尾
   *   没 import 过它），却还随包发布、每次 selfcheck 都跑一遍，
   *   让人以为这条路还活着。要留档就挪 docs/。
   *   —— 主人问"还有哪些设计得太笨的设计"时清掉的。 */
  ['她的脑子/眼睛/日记', 'pet-brain-test.mjs'],
  /* ⭐ 2026-11-09：windows-mcp 卸载，换成内置 agent-desktop（Rust 单文件）。
   *    只跑只读 smoke：version/status/Snapshot/显示器，不点鼠标、不开软件。 */
  ['agent-desktop 工具服务', 'pet-agentdesktop-test.mjs'],
  /* ⭐ 2026-11-09 真机验收：计算器 2+3=5 / headless 不抢焦点 / 无按键残留。
   *   会开一个计算器窗口并点四下 —— 只跑在真机上，selfcheck 里**不挂**（
   *   离线环境没有桌面会话，挂了会假红）。手动跑：node tools/pet-agentdesktop-live-test.mjs */
  ['弹钢琴谱面/批量', 'pet-piano-test.mjs'],
  /* ⭐ 鲸鱼任务机（2026-10-30 V1）：多步骤执行 / 中断 / 确认闸 / 主人占用等待。
   *    全部离线（假 MCP 服务 + 假 llm），不碰真电脑。 */
  ['鲸鱼任务机', 'pet-task-test.mjs'],
  /* ⭐ 2026-11-28：固定剧本层（「小鱼小鱼，帮我找个女朋友」）。
   *    验命中/不抢聊天/没环境退回聊天（graceful degradation），全离线。 */
  ['固定剧本（语音找女朋友）', 'pet-script-test.mjs'],
  /* ⭐ 她说的话不许被状态播报顶掉（主人：「回复有问题」）。
   *    ⚠️ 这个测试的第 0 步会先证明"真的写进去了"再谈覆盖 ——
   *       因为第一版探针假 req 缺 .on()、压根没写进去，被我误判成"被顶掉"，
   *       白改了两版代码。顺序不能颠倒。 */
  ['她刚说的话守得住', 'pet-say-test.mjs'],
  /* ⭐ 嘴型是不是真的跟着字走（主人：「嘴型对不上」）。
   *    量的是驱动量 tgt/talkV，不是引擎里的 T.mouthOpen ——
   *    假 DOM 里没有引擎，量 T 永远是 null（第一版就栽在这，测了个寂寞）。 */
  ['嘴型跟字同步', 'pet-mouth-test.mjs'],
  /* ⭐ 连打几句会不会只回第一句（主人：「我打字只回第一句吗？」）。
   *    旧版 chatSend 第一行 `if (chatBusy) return`，而输入框已经被清空
   *    ⇒ 第二句的字没了、后端也没收到、屏幕上没有任何提示。 */
  ['连打几句不丢话', 'pet-chat-queue-test.mjs'],
  /* ⭐ 窗口的开关能不能真的送到 DSH 手里（2026-10-26 修的真 bug）。
   *    原来窗口只能写 pet-cmd.json 递指令，而 **PetHost 对家目录没有写权限**
   *    （UnauthorizedAccessException hr=0x80070005）⇒ 弹幕/语音/按钮条/人格
   *    **全都存不住**，20 秒后被状态回灌顶回去（主人看着像"开了又自己关掉"）。 */
  ['窗口开关送得到 DSH', 'pet-cmd-delivery-test.mjs'],
  /* ⭐ 表情 / 弹幕聊天 / 心事（2026-10-26 主人四条要求）。
   *    ① 表情按官方 Anime2.5DRig 的 7 个预设补全 + 每人脲 6 个专属
   *    ② 弹幕聊天**内置**进弹幕模式（开着弹幕打字就有弹幕回应/吐槽）
   *    ③ 人格补全（expressions / chat_danmaku / thoughts / danmaku 四组）
   *    ④ 日记改「心事」+ 去掉系统那个大关闭按钮 */
  ['表情/弹幕聊天/心事', 'pet-persona-expr-test.mjs'],
  /* ⭐⭐ 2026-11-21 主人：「你确认做的表情都对了？我看着都不太对劲」——
   *   表情 P0/P5 验收台：单一数据源 / 只动脸 / FACS 方向 / 眉毛被挡时的替代信号 / 生命感。 */
  ['表情验收台（P0/P5）', 'pet-expression-audit.mjs'],
  /* ⭐ 2026-11-06 主人报「她的日记的时间，不对」：
   *   13 条心事全被 6 分钟间隔倒进凌晨，之后一整天空白。
   *   守：08:00–00:30 才记 / 45–90 分钟随机 / 每日上限 / 状态持久化 / 日期显示。 */
  ['她的日记：时间与记录节奏', 'pet-thoughts-schedule-test.mjs'],
  /* ⭐⭐ 2026-11-20 主人：「还有问题就是这两天日记怎么是空的？」
     真因不是没素材，是**根本没人按时叫她写**：maybeThought() 原来只挂在
     4 个"她说完话之后"的地方 ⇒ 她安静不说话就一条都不记。
     实测 11-18 零条、11-19 一条、11-20 两条（正好是她开口的时刻）。
     守：keeperTick 每 10 秒一拍也调它（心事是独立时间线）+
     三重闸还在（时段/每日上限/间隔）+ 真跑调度与抽签。 */
  ['心事按时记（日记不再空）', 'pet-thought-schedule-test.mjs'],
  /* ⭐ 2026-11-25：真实天气 + 日记时间线 + 事实/时间校验（凌晨不能写午后阳光）。 */
  ['真实天气（今天+历史）', 'pet-weather-test.mjs'],
  ['日记时间线与时刻校验', 'pet-diary-timeline-test.mjs'],
  ['日记事实校验（天气/家人/时间）', 'pet-diary-grounding-test.mjs'],
  ['日记事件会落盘（不只心事）', 'pet-diary-event-persist-test.mjs'],
  ['日记自动生成接线', 'pet-diary-auto-test.mjs'],
  /* ⭐ 气泡卡死（2026-10-26 体检时抓到的真 bug）。
   *    bubbleRaw 清掉逐字计时器却没复位 bubbleTyping ⇒ 她永远卡在"正在说话"
   *    ⇒ 之后每句都进队列、**一句都念不出来**、嘴型全程 0（看着像哑巴）。
   *    真机症状：气泡卡在「嗯…鱼在想」、speakQueue 满 4 条。 */
  ['气泡不会卡死', 'pet-bubble-freeze-test.mjs'],
  /* ⭐ 弹幕开关不许"盲循环"（2026-10-26 主人报「弹幕开了为什么会消失」）。
   *    真因：按钮条那枚 📺 是三态循环（off→局域→满屏→off）且看不出当前状态
   *    ⇒ 主人开了之后又碰一下 ⇒ 循环到 off ⇒ 看着像"弹幕自己消失"。
   *    （重放 trace 日志 100% 确认：每次变化都严丝合缝对上这个循环。） */
  ['弹幕开关不盲循环', 'pet-danmaku-switch-test.mjs'],
  /* ⭐ 2026-11-12 主人报「弹幕明明是关闭的，但是局域弹幕会弹出来」：
     守所有会推局域弹幕的入口对 off 都是硬闸，旧配置 chatViaDanmaku 也不能绕过。 */
  ['弹幕关闭不漏弹', 'pet-danmaku-off-leak-test.mjs'],
  /* ⭐ 2026-11-22：Edge 的「允许/阻止」权限弹窗盖在播放器上会挡画面、吃点击。
   *    守：只关弹窗、不关浏览器；播放器矩形必须传给脚本；危险按钮排除。 */
  ['浏览器权限弹窗处理', 'pet-browser-dialog-test.mjs'],
  /* ⭐ 2026-12-13：/api/deskpet 长前缀路由要先过 DSH 宿主准入，不能绕过 /api 的安全检查。 */
  ['HTTP 路由宿主准入', 'pet-http-trust-test.mjs'],
  /* ⭐ 2026-11-22 主人：「请你自己去网上调研…解决b站弹幕跟视频对不上的问题」
   *    守「画面事实对齐」：用**颜色硬基准**（每 10 秒换一种纯色，颜色是绝对标准答案）
   *    + 真机实测的数字留档（2026-11-22：30 格颜色 30 对 0 错）。 */
  ['画面事实对齐（颜色硬基准）', 'pet-align-color-test.mjs'],
  /* ⭐ 2026-11-22 通用站（腾讯/爱奇艺/盗版）：官方流和浏览器实际播的**时间轴会差**
   *   （广告段，实测 10 秒）⇒ 挂错时间码 ⇒ 弹幕对不上。
   *   ⇒ 守「当场校准」这条：拼图里要能找出正确的那一格，相似度太低不许校准。 */
  ['通用站时间轴能校准', 'pet-stream-offset-test.mjs'],
  /* ⭐ 2026-11-22 主人的核心不满：「弹幕是几秒之前的内容」。
   *   ⇒ 守「预标注优先标主人正在看的那段」：排序对 + 保住了原拼图下标。 */
  ['正在看的那段先被标', 'pet-label-priority-test.mjs'],
  /* ⭐ 多轮对话（2026-10-26 主人报「不能持续的多轮对话」）。
   *    真因：放进 history 的 assistant 消息**没有 source** ⇒ 适配器读
   *    message.source.replayState 直接抛 "Cannot read properties of undefined"
   *    ⇒ 第 2 句开始每句都"空回复"（第 1 句没事：那时 history 里还没有 assistant）。 */
  ['多轮对话接得上', 'pet-multiturn-test.mjs'],
  /* ⭐ 弹幕"在飞"却飞出了屏幕（2026-10-26 主人报「聊着聊着弹幕没了」）。
   *    真因：开场铺弹幕的起点在屏幕内（40%~100% 宽处）⇒ 只飞 0~0.6 屏宽就出界，
   *    可轨道记账按**完整时长**（7~11 秒）⇒ 7 条轨道全被"已出界"的占着
   *    ⇒ 新的挤不进来 ⇒ 屏幕看着像"弹幕没了"（实测 7/7 已出界）。 */
  ['弹幕在屏上飘着', 'pet-danmaku-visible-test.mjs'],
  /* ⭐ 2026-11-23 屏幕适配：B2 的 32×32 隐藏 WebView 不能拿 innerWidth 当屏幕；
   *   字号/安全边距/最大宽度/换行/轨道数必须按真实工作区算，且三端同一公式。 */
  ['弹幕屏幕适配', 'pet-danmaku-fit-test.mjs'],
  /* ⭐ 桌面点不了 + 她整个跑到屏幕外（2026-10-26 主人报「window桌面窗口点不了的bug」）。
   *    真因一：全屏弹幕层用 **WS_EX_TRANSPARENT** 冒充点击穿透
   *      （它只管绘制顺序，**不管命中测试**）⇒ 满屏 Topmost 吃掉所有点击。
   *    真因二：SetProcessDPIAware() 调得太晚（WPF 初始化之后）⇒ 进程 DPI-unaware
   *      ⇒ WPF 用 DIP、Win32 用物理像素（差 1.8 倍）⇒ 窗口被摆到 x=1657（屏宽 1325）
   *      ⇒ 整个在屏外 ⇒ 看不见也点不到。 */
  ['桌面能点 + 她在屏内', 'pet-host-click-test.mjs'],
  /* ⭐ 全屏弹幕点了要等 10 秒才出来（2026-10-26 主人报「点击全屏弹幕没有立刻出来」）。
   *    真凶：danmaku.html 的 stop() 清了池子但**没重置 laneFreeAt**
   *      ⇒ 上一轮的轨道到期时间还在（每条 7~11 秒）⇒ 新的全被挡掉
   *      ⇒ 要等 7~11 秒才有弹幕。
   *    另两个叠加：Chromium 对**隐藏**的 WebView 节流（原来用 Hide()）；
   *      reload 只重载主窗口（改了 danmaku.html 跑的还是旧代码）。 */
  ['全屏弹幕一点就出来', 'pet-danmaku-startup-test.mjs'],
  /* ⭐ 2026-11-11：全屏页是另一套实现，局域修了不等于全屏接了。
     守：她说的话要进全屏 + 全屏预设开关要跟 danmakuPresetOff 同步。 */
  ['全屏弹幕说话与预设', 'pet-danmaku-full-test.mjs'],
  /* ⭐ 连打好几句话，她就不动了（2026-10-26 主人问「连续快速输入会不会有问题」）。
   *    真因一：同源代理超时只有 **15 秒** ⇒ 首句一超时就 502 ⇒ **整个队列卡住**
   *      （模型正常 1.4 秒，但并发时上游要排队：实测 1648→3158→4600ms 阶梯递增）。
   *    真因二：后端 chatHistory 没有互斥 ⇒ 并发时历史交错。
   *    实测：连打 6 句，60 秒后只答了 3 句，剩 3 句卡着，气泡停在「嗯…鱼在想」。 */
  ['连打不会卡住', 'pet-rapid-input-test.mjs'],
  /* ⭐ 隐私红线（2026-10-26 主人问「这个鱼是监控我的屏幕吗」）：
   *    她"看着主人在干嘛"走的是 **DSH 会话日志**（sessionQuery.listEvents，
   *    只读），**不截屏、不读键盘、不 OCR**；
   *    而且观察结果**不进模型**（只用来生成她要说的一句话）。 */
  ['她不看你的屏幕', 'pet-privacy-test.mjs'],
  /* ⭐⭐ 直播弹幕/礼物接进桌宠（2026-10-26 主人加的）：
   *   「我现在想要的只是获取直播间的，评论跟礼物，然后转发到我们的文本框就行了，
   *    我们自己自带弹幕跟语音输入输出呀，**注意每次输入要等上一条语音说完**」
   *   两个测试分工：
   *     · pet-live-test.mjs       —— 接线规矩（走唯一入口、位点、节奏闸、不认插件名）
   *     · pet-live-voice-test.mjs —— **真跑一遍**语音队列（量"同一时刻最多一句在放"）
   *   ⚠️ 后者不能靠 grep 断言：反向验证时发现"去掉串行锁"那条 grep 断言**没红**
   *      （voiceBusy 这个词别处也有）⇒ 假摆设 ⇒ 改成真跑。 */
  ['直播弹幕接进她的气泡/语音', 'pet-live-test.mjs'],
  ['语音一次只念一句', 'pet-live-voice-test.mjs'],
  /* ⭐⭐ 直播话术（2026-10-26 内容重做）：
   *   主人：「重新设计弹幕，面对的对象是社会上形形色色的人，哥哥姐姐叔叔阿姨」
   *   守：洗敏感字 / 昵称也要洗 / 用户名+弹幕 / 礼物感谢 / 故事不重样 /
   *       不按金额区别对待 / 关心小鱼说谢谢 / 念完再取最新一条 / 不太长 /
   *       对观众不喊「主人」 / 不说网络黑话 */
  ['直播话术对谁都合适', 'pet-live-say-test.mjs'],
  /* ⭐⭐ 字幕模式（2026-10-26 主人：「现在是默认模式，直播间模式，这两个要有按钮，
   *   右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」）
   *   守：配置项 / 按钮 / 页面菜单二级 / **原生菜单二级**（主人真正用的那个）/
   *       普通模式下不念直播间的（最要紧）/ 跟弹幕三态是两个维度 / 静默期 */
  ['字幕模式：普通 / 直播间', 'pet-subtitle-mode-test.mjs'],
  /* ⭐ 弹幕**飘什么文字**跟字幕模式走（2026-10-26 主人当场抓到的）：
   *   「我说的直播间模式只是换个不同文字的弹幕模式，
   *     你我现在点了直播间模式，为什么还有主人的字眼」
   *   真因：弹幕池只装她自己那套话（全是"主人加油呀～"）⇒ 模式没接到池子上。
   *   守：直播话术库无"主人" / 局域池认模式 / **全屏窗（另一套实现）也认** /
   *       宿主把模式推给全屏窗 / 普通模式照旧有"主人" */
  ['弹幕飘的文字跟模式走', 'pet-danmaku-pool-test.mjs'],
  /* ⭐⭐ 切模式 ⇒ **实际飘出来的字**变了（2026-10-26 主人当场抓的）：
   *   「点了直播间模式，为什么还有主人的字眼」+「点击选项就能完全不见了」
   *   真因：换池子没换**洗牌袋** ⇒ 还在飘旧那袋 ⇒ 等它飘完才换新的（中间像"没了"）。
   *   ⚠️ 这份测试**模拟真实运行**（有袋子、有队列），并**复现 bug**
   *      —— 之前那版只静态验"池子对不对"，所以没抓到。 */
  ['切模式后飘的字立刻换了', 'pet-danmaku-mode-switch-test.mjs'],
  /* ⭐⭐ 切**人格** ⇒ 直播间弹幕跟着换人（2026-10-28 主人）：
   *   「切换人格了，直播间的弹幕，也要符合人设换，当前预设的是infp，
   *     你现在先弄毒舌模式的弹幕」
   *   真因：直播池只读共用库 personas/live/phrases.json（全员一套软话）⇒ 人格白切。
   *   ⚠️ 也是**真跑**：把弹幕池函数抠出来，换人格各跑一遍看飘出来的字。
   *   守：每个人格只飘自己的话 / 没有"主人" / ENTP 是毒舌本鱼不是小鱼软话 /
   *       换人格 + 倒袋子 ⇒ 下一条就是新人设的话 */
  ['切人格后直播间弹幕跟着换', 'pet-danmaku-persona-test.mjs'],
  /* ⭐⭐ 直播间模式的**管道**（2026-10-27 主人再报「弹幕放着放着还是变成主人的那套」）：
   *   上一版改了弹幕**池子**，但话根本没送到页面。
   *   ① /api/deskpet/state 没有 subtitleMode ⇒ 全屏窗永远当普通模式
   *   ② 状态文件没有 liveDoc ⇒ 局域页 liveDocCache() 恒 null ⇒ 只飘兜底 4 句
   *   ③ 宿主只信内存里的模式 ⇒ 宿主重启后全屏窗飘错的
   *   ④ 插件重载后字幕模式被表单旧值顶掉 ⇒ 又变回 normal
   *   守：这四条管道都得通（每条都**反向验证过**）。 */
  ['直播间模式的管道（话真送到页面）', 'pet-live-mode-plumbing-test.mjs'],
  /* ⭐⭐ 2026-10-28 主人：
   *   「碎碎念的内容也要切换成可以直播的，为什么我还能看到主人两个字，
   *     多点小鱼的兴趣爱好，喜欢吃大白饭，之类的」
   *   「怎么普通模式怎么关心的，照搬过来，把主人改成哥哥姐姐们」
   *   「收到礼物后小鱼的音调应该兴奋点，要像个真人一样，符合人格设定」
   *   守：直播碎碎念走 live.chatter、不再读主人会话、无「主人」、
   *       careAll 是普通模式关心句的镜像、礼物文案/音调/表情按人格走。 */
  ['直播碎碎念 / 关心句 / 礼物音调', 'pet-live-chatter-test.mjs'],
  /* ⭐⭐ 她得知道现在几点（2026-10-28 主人）：
   *   「文本问你在干嘛之类的时候，你得获取当前时间，不能晚上晒太阳之类的」
   *   真因：模型那条路的 system 里**一个字的时间都没有**（"你在干嘛"也不走本地意图）
   *        ⇒ 半夜答「本鱼在晒太阳」。
   *   守：五个时段的 system 都带「现在几点 + 时段铁律」/ 时段边界 / timeConflict 正反例 /
   *       index.js 两道后置检查（文本聊天重说一次、直播回应当空回复重试）/ 预设池无时段冲突句 */
  ['她知道现在几点', 'pet-time-context-test.mjs'],
  /* ⭐⭐ 画面冻住时宿主会自愈（2026-10-28 主人：「怎么现在卡住了」）：
   *   「我刚刚看见的是第一次卡住，弹幕跟画面都不动，只有语音正常」
   *   真因：trace 里 12 秒 106 条 UCEERR_RENDERTHREADFAILURE —— WPF 渲染线程死了，
   *        画面/弹幕不再刷新，但 WebView 里的 JS 照常跑（所以语音正常）。
   *   守：认得出这个 HRESULT / 攒够 5 次才动手 / 退出让 keeper 重拉 /
   *       10 分钟最多 3 次防抖 / 真的挂在 DispatcherUnhandledException 上。 */
  ['画面冻住宿主会自愈', 'pet-host-render-guard-test.mjs'],
  /* ⭐⭐ 观众评论「悬停回答」（2026-10-27 主人这一版的核心方案）：
   *   「首先保持现在的样子不变，单独加一个观众的评论处理的方式，
   *     可以满屏飘观众评论但是**要回的那句话要飘在小鱼的头上，然后停住，
   *     小鱼回答完才飘走**，小鱼对这个悬在头上的评论依旧要联动满屏弹幕」
   *   守：① 她原来的弹幕一行没改 ② 要回的悬在头顶并**停住**
   *       ③ **她这句说完**才放走（不是开始说、也不是谁说完都算）
   *       ④ 悬停期间满屏照飘（两件事互不等待）
   *       ⑤ 全屏窗真能收到观众评论（不是只进队列）
   *       ⑥ 不回的评论只飘不悬停 / 没内容的（666、纯表情）不飘
   *   ⚠️ 这 81 条**逐条反证过**（见 tools/pet-viewer-reply-reverse.mjs）。 */
  ['观众评论悬停在头顶、答完才走', 'pet-viewer-reply-test.mjs'],
  /* ⭐⭐ 悬停的**时序**（上面那份只管"代码在不在、顺序对不对"）：
   *   真正会出错的是时序 —— 停住那下位置跳不跳、一次能不能只停一条、
   *   第一条走了第二条上不上得来、她一直不说话会不会永远钉着。
   *   ⇒ 把 pet.js 里那 5 个函数**原样抠出来**，配最小 DOM 假件跑真时序。
   *   ⚠️ 34 条，其中 3 条致命点**逐条反证过**（弄坏 → 确认红 → 恢复）。 */
  ['悬停的时序（停住 / 答完才走 / 位置不跳）', 'pet-pin-timing-test.mjs'],
  /* ⭐⭐⭐ 三段播报 + 音色 + 礼物（2026-10-27 主人这一版的核心）：
   *   「有三个声音，系统音："张某蛋说"，随机音："小鱼你好胖"，小鱼：…」
   *   「方言可以加，国内的音色都可以」
   *   「系统音也要可以播放礼物，感谢xxx送来的xxx」
   *   「（按昵称猜），拿不准的用大人」「礼物故事：最高档 100% 讲」
   *   守：10 个国内音色一个都不许被拒（陕西话/粤语已按主人要求下架）/
   *       随机音不撞小鱼和系统音 /
   *       三段顺序（评论读完才轮到她）/ 她只在第③段动嘴 /
   *       称呼猜得对且不重复 / 最高档 100% 讲故事 / 一视同仁没被破坏 /
   *       TTS 真能合成方言和音调（不是"放行但合成不出来"）。
   *   ⚠️ 69 条，其中 10 条致命点**逐条反证过**
   *      （见 tools/pet-voice-3part-reverse.mjs）。 */
  ['三段播报 / 音色 / 礼物称呼', 'pet-voice-3part-test.mjs'],
  /* ⭐⭐⭐ 六项 P0 的回归闸（2026-10-30 架构评估后第一批修复）。
   *   它们共同的特征是"闸是假的"：隐私测试漏扫 .ps1/.py、token 明文当默认值、
   *   release-audit 正则抓不到双反斜杠路径、注释说封顶 0.75 代码返回 0.85、
   *   /pet/task 绕过开关、normalize 丢掉 number（五个数值配置三条路全改不了）。
   *   ⇒ 22 条断言，其中 P0-5/P0-6 是**真的 apply() 一次再发 HTTP 请求**验的。 */
  ['六项 P0 回归闸', 'pet-p0-fix-test.mjs'],
  /* ⭐⭐⭐ 真视觉链路（2026-10-30 开发第二阶段）。
   *   核心不是"能不能看图"，而是"该拒的时候必须明确拒"：
   *   路由不吃图 ⇒ route-no-image（不许静默降级成占位文本）、
   *   没开开关/没授权/超预算 ⇒ **一次抓屏进程都不许起**、
   *   成功 ⇒ 消息里必须是真 image 块 + 记账 + vision.log 留痕 + 临时帧即删、
   *   第二次看 ⇒ 必须带上上次摘要（连续理解，不是每帧从零）。61 条全离线。 */
  ['真视觉链路', 'pet-vision-test.mjs'],
  /* ⭐ 2026-11-06 桌宠动作与 Studio 对齐：裙摆/胸口弹动、手臂、刘海、碎碎念刷新。 */
  ['桌宠动作 / 碎碎念刷新一致性', 'pet-desktop-motion-test.mjs'],
  /* ⭐ 2026-11-05 页面文字/小说阅读：UIA 优先、本地 OCR 兜底、不编没读到的内容。 */
  ['页面文字 / 小说阅读', 'pet-reading-test.mjs'],
  /* ⭐ 2026-11-05 「看屏幕要能判断我现在在干嘛」：六种场景 activity + 面板展示。 */
  ['看屏幕：判断当前活动', 'pet-activity-test.mjs'],
  /* ⭐⭐⭐ 她"什么时候该看/该开口"（2026-10-30 开发第三/四阶段）。
   *   守的不是"能不能看图"，是**判断**：没变化不许花视觉调用；
   *   换场景/剧变/到点才看；置信度 <0.5 **一条弹幕都不发**（看错比闭嘴更糟）；
   *   每次决策都写 decision.log（为什么看/看到什么/说没说）。38 条全离线。 */
  ['她的判断力', 'pet-perceive-test.mjs'],
  /* ⭐⭐⭐ 三层地基（2026-10-30 第三/四阶段）：场景身份 / 适配器契约 / 出口仲裁。
   *   守的是"扩展性"本身：新增一种场景能不能只加一个文件？
   *   还有一条最重要的隐私断言 —— ide/doc/chat/meet 的适配器必须说
   *   needs.screen='never'（配置说能看也没用，适配器能拦住）。56 条。 */
  ['三层地基（场景/适配器/出口）', 'pet-scene-adapter-test.mjs'],
  /* ⭐⭐⭐ 场景适配器（2026-10-30 场景 A/B）：《饥荒》与影视。
   *   验的是**诚实边界**：HUD 只报比例不报"血量 62%"（没标定）、
   *   影视不用网上时间点（会错位）、两者都不装 mod 不模拟按键。41 条。 */
  ['场景适配器（饥荒/影视）', 'pet-scenario-test.mjs'],
  /* ⭐⭐⭐ 反馈学习（2026-10-30 第四阶段收尾）：根据主人反馈调整主动程度。
   *   负反馈 = 她开口 60 秒内主人点了她（不用主人多按任何按钮）；
   *   连续被嫌弃 ⇒ 间隔最高 2.5 倍 + 门槛 0.5→0.65（有上限，不会永久哑掉）；
   *   主人愿意聊 ⇒ 回基线。20 条。 */
  ['反馈学习', 'pet-feedback-test.mjs'],
  /* ⭐⭐ 统一记忆（2026-10-30 方向纠正）：连续上下文 / 跨会话 / 认识过的软件。
   *   之前 sessions/<天>.jsonl 是只写不读的日志 —— 记忆要**被用**才算记忆。
   *   28 条：滚动覆盖 / 跨会话回放 / 应用学习 / LRU+TTL / 接线。 */
  ['统一记忆', 'pet-memory-test.mjs'],
  /* ⭐⭐ 2026-11-08 长期记忆库：日记升级为可召回记忆（L1/L2/L3 + 召回缓存）。
   *   守：规则抽取 / 去重 / 冲突失效 / 召回缓存 / 聊天恢复 / 画像 / 日摘要 / 心事候选。 */
  ['长期记忆库（记忆/画像/缓存）', 'pet-memory-vault-test.mjs'],
  /* ⭐ 2026-11-08 记忆 P1：SQLite FTS5 索引，2 万条容量 / 中文查询 / JSONL 迁移。 */
  ['记忆 SQLite FTS5（2 万条/迁移）', 'pet-memory-db-test.mjs'],
  /* ⭐⭐ 2026-11-08 记忆 P2：topic_key 持续更新 / 记错了 / 2 字中文兜底 /
   *   极简索引（≤160 字注入）/ 三个记忆工具（mem_recall/mem_read/mem_save）。 */
  ['记忆升级（topic_key/记错了/极简索引/三个工具）', 'pet-memory-tools-test.mjs'],
  /* ⭐⭐ 2026-11-21 主人：「为什么会说『某市那边今天还顺利吗？』这种胡话」——
   *   记忆 P0~P5：正文只存 what / 问句不进记忆 / fact 不进碎碎念 / 现编过滤器 / 城市字段。 */
  ['记忆卫生（某市胡话/问句/fact 碎碎念）', 'pet-memory-hygiene-test.mjs'],
  /* ⭐⭐ 2026-11-08 第一阶段：她能帮你动手。
   *   守：内心独白映射（工具名不许进气泡）/ 危险命令分级 / 用她的话问 /
   *       按需创建 + 一定 dispose / 白名单没有 write·edit / 记忆工具能用。 */
  ['她能帮你动手（内心独白/问话/按需 agent）', 'pet-agent-test.mjs'],
  /* ⭐ 2026-11-08 回归：拆路由漏参数（path is not defined）—— 真人发一句话才暴露。
   *   必须用真实 POST /pet/chat 打通，静态 grep 不算数。 */
  ['聊天路由真的能回话（POST /pet/chat）', 'pet-chat-route-test.mjs'],
  /* ⭐ 2026-11-17：豆包通话音频路由（默认录音自动切 CABLE Output / 挂断还原）。 */
  ['豆包通话音频路由（自动切 CABLE / 还原）', 'pet-call-audio-test.mjs'],
  ['豆包通话不被自动接管（只在明确拨号时监听）', 'pet-call-auto-guard-test.mjs'],
  /* ⭐ 2026-11-21：挂断/复读/答上上段三件事的回归线。 */
  ['语音通话挂得掉 + 不复读 + 不答上上段', 'pet-call-hangup-test.mjs'],
  ['关系心脏（关系/照顾/主动闸门）', 'pet-heart-test.mjs'],
  ['陪伴感跨模块契约（聊天/任务/弹幕）', 'pet-love-scenarios-test.mjs'],
  ['拆出来的 handler 参数完整（path/url）', 'pet-route-signature-test.mjs'],
  /* ⭐ 2026-11-08 P0：动手只有一个开关，按任务形态自动分流（GUI → 任务机 / 其余 → agent）。 */
  ['她能动手（统一分流：GUI vs agent）', 'pet-dispatch-test.mjs'],
  ['轻量中文检索', 'pet-text-test.mjs'],
  /* ⭐⭐ 2026-11-01 阶段 1：游戏专区（档案 / 预设 / 搜索兜底 / 攻略 / 纠错）。 */
  ['游戏专区（档案/预设/搜索/攻略）', 'pet-game-test.mjs'],
  ['游戏弹幕密度（四档真的改句数）', 'pet-game-density-test.mjs'],
  /* ⭐ 2026-11-15 主人报「游戏模式弹幕跟没开一样」回归：
     连续帧都能出、重要信息固定停留 + 语音播报、攻略默认也出声。 */
  ['游戏陪伴强烈感（连续弹幕/重要播报）', 'pet-game-companion-feel-test.mjs'],
  /* ⭐ 2026-11-15 游戏陪伴 V2：弹幕水库节奏 / 意图 v2 / 攻略来源 / 快感知 / 人格式起哄。 */
  ['游戏陪伴 V2（水库/意图/来源/采集）', 'pet-game-v2-test.mjs'],
  /* ⭐ 2026-11-16 实机「弹幕帧数好低」根因闸：面板密度四档必须真的进 system prompt
   *   （快层写死 1~3 句 + 密度指令被跳过 ⇒ 四档从来没生效过）。 */
  ['游戏视觉密度（面板四档真的进 prompt）', 'pet-vision-density-test.mjs'],
  /* ⭐ 2026-11-16 攻略站直连：3DM 主源 + 必应/搜狗/360 兜底（离线解析，不联网）。 */
  ['攻略站直连（3DM 主源/搜索兜底/意图匹配）', 'pet-guide-sites-test.mjs'],
  /* ⭐ 2026-11-16 游戏陪伴 V3：分人格战斗策略 / 注意收敛 / 预设只登录（源码闸）。 */
  ['游戏陪伴 V3（分人格战斗策略/注意收敛/预设只登录）', 'pet-game-v3-test.mjs'],
  /* ⭐ 2026-11-03 通用游戏观察：GameObservation / 事件检测 / 基线评分公式。 */
  ['通用游戏观察基线（字段/事件/评分）', 'pet-game-baseline-test.mjs'],
  /* ⭐ 2026-11-03 本地游戏库：Steam 清单/安装目录 → 进程/标题指纹（不需要主人确认）。 */
  ['本地游戏库自动识别（Steam）', 'pet-game-library-test.mjs'],
  /* ⭐ 2026-11-25 游戏身份：Steam/Epic 安装路径优先，窗口候选交给屏幕确认。 */
  ['游戏身份（路径/候选/屏幕确认）', 'pet-game-identity-test.mjs'],
  /* ⭐ 2026-11-25 窗口候选：确认一次建档，第二次不再看图；视频不触发。 */
  ['游戏候选确认（建档/不重复看图）', 'pet-game-candidate-test.mjs'],
  /* ⭐ 2026-11-03 打法观察 + 说话节奏：画像 / 卡住 / 话题冷却 / 稳定局面安静。 */
  ['打法观察与说话节奏', 'pet-playstyle-test.mjs'],
  /* ⭐⭐ 2026-11-03 电影专区：认片 / 抽帧索引 / 提前知道 / 陪看 / 观影记忆。 */
  ['电影专区（抽帧索引/提前知道/陪看）', 'pet-movie-test.mjs'],
  /* ⭐⭐ 2026-11-03 电影专区 P1–P6：片源适配 / 拼图 / 浏览搜索 / 口味 / 浏览器桥 / 基准。 */
  ['电影片源适配（B站/YouTube/快照索引）', 'pet-movie-source-test.mjs'],
  ['常用视频网站适配与学习', 'pet-video-sites-test.mjs'],
  ['电影 hub 新能力（拼图/浏览/搜索/口味）', 'pet-movie-hub-test.mjs'],
  /* ⭐ 2026-12-12：退出/隐藏桌宠后电影后台必须停（窗口监听/三个定时器/自动认片）。 */
  ['电影后台生命周期（退出/隐藏）', 'pet-movie-lifecycle-test.mjs'],
  ['电影智能弹幕（事件记忆/T0/编排/T2 解析）', 'pet-movie-smart-test.mjs'],
  ['电影活人表演层（人格/预处理/队列）', 'pet-movie-performance-test.mjs'],
  ['电影弹幕密度四档（少/正常/多/满屏）', 'pet-movie-density-test.mjs'],
  ['电影看得见清单 + 多角度事实闸', 'pet-movie-facts-test.mjs'],
  ['电影画面指纹（画面/弹幕对齐最后一道闸）', 'pet-movie-visual-gate-test.mjs'],
  /* ⭐⭐ 2026-11-20 主人三连报：
   *   ①「说话为什么还会结巴？臭主人主人？」—— 页面称呼替换把「臭主人你…」撞成「臭主人主人…」
   *   ②「还有白饭？应该是大白饭！算力跟token也应该换成是白饭」
   *   ③ 游戏那条链路不能有视频的毛病（另一个测试文件）
   *   锁死：不结巴 / 口粮统一大白饭 / 所有人格都兜住。 */
  ['她的口粮与称呼（大白饭/不结巴）', 'pet-fish-voice-test.mjs'],
  /* ⭐⭐ 2026-11-20 主人：「还有游戏，请你确保没有视频的问题，请你尽量测试一下」
   *   视频那三个病（锚点过滤/建库焦点/没标注直接 return）不在游戏链路，
   *   但游戏自己有同款症状：模型说了却一句不上屏。
   *   锁死：话题键不被截断 / stale 阈值 20 秒 / 时间闸不整拍丢光 /
   *        手动档案不被清空 / 游戏出口也说大白饭。 */
  ['游戏链路没有视频的毛病', 'pet-game-no-video-bug-test.mjs'],
  /* ⭐⭐ 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
   *   真机换片实测：labeled=0 → 模型瞎说"普通画面" → verified=false
   *   → 被事实闸整批丢掉（dropped=65 / sent=0）⇒ 换片后一条弹幕都没有。
   *   锁死：没标注不产废话 / 单拍没标注仍照常生成 / 标注失败能重试 /
   *        暂停时后台照样干活 / 建库焦点用实时位置 / 恢复不涌旧货。 */
  ['换片与暂停（不空窗/不涌旧货）', 'pet-video-switch-pause-test.mjs'],
  /* ⭐⭐ 2026-11-20 主人：「我在b站看了30秒没有弹幕我才回来跟你说话的，
   *   你处理新视频跟弹幕的速度是不是太慢了？」
   *   锁死三件事：新视频第一屏就有弹幕 / 短评不被过滤器整批丢光 /
   *   建库从当前播放位置起而不是死从第 0 秒。 */
  ['新视频第一屏就有弹幕（不靠预生成库）', 'pet-newvideo-danmaku-test.mjs'],
  /* ⭐ 2026-11-23 首响：窗口心跳每 700ms 也触发认片，2 秒防重；30 秒只做兜底。 */
  ['电影首响（窗口心跳快速认片）', 'pet-movie-fastdetect-test.mjs'],
  /* ⭐ 2026-11-23：视频自动弹幕默认走局域 local，不抢 full；离开恢复原模式。 */
  ['视频自动弹幕（局域优先）', 'pet-movie-auto-local-test.mjs'],
  ['电影弹幕库（整场预生成/播放零调用/断点缓存）', 'pet-danmaku-bank-test.mjs'],
  /* ⭐ 2026-11-22 真机：220 拍只生成 143 拍却标 ready。
   *   锁死：缺拍自动补漏 / 永远失败必须 partial / 从 partial 能续建。 */
  ['弹幕库补全（缺拍不假 ready/可续建）', 'pet-danmaku-bank-repair-test.mjs'],
  /* ⭐ 2026-11-23 质量层：90% 达标且每拍有词 ⇒ usable（可播但不假 ready）；
   *   只有真实观众弹幕、没有视觉 label 的拍也能进库。 */
  ['弹幕库质量层（usable/audience-only）', 'pet-danmaku-bank-usable-test.mjs'],
  /* ⭐⭐ 2026-11-22 主人两条硬标准：①连续不中断 ②跟画面对得上。
   *   我上一版把「弹幕库」当播放前必须建好的准备（170 秒），
   *   主人一句「如果是短视频你让等20几秒？你怎么思考设计的」问穿了。
   *   ⇒ 真实弹幕流：1 次 API 拿全片、按秒吐、换片就换流、拖到哪都有。
   *   锁死：短视频不切段 / 1 秒级 / 30 秒≥27 条 / 只取当前秒 /
   *        不重复飘 / 换片不漏旧词 / 重看 0 网络 / 播放路径纯同步。 */
  ['真实弹幕流（点开就有/拖到哪都有/换片不漏）', 'pet-movie-stream-test.mjs'],
  /* ⭐⭐ 同一条链路的**集成**验证：真 createMovieHub + 假时钟推 30 秒播放，
   *   量"第一条多久""30 秒几条""最大空档""换片漏没漏"。 */
  ['真实弹幕流集成（hub 全链路/30秒密度/换片）', 'pet-movie-stream-integration-test.mjs'],
  /* ⭐ 2026-11-22 主人：「弹幕出现一会大概一分钟左右就没了」。
   *   锁死：真 hub + 真小鱼改写连续 90 秒不断 / 暂停恢复不涌旧词 / 当前秒续上。 */
  ['真实连续观看（90秒不断/暂停恢复）', 'pet-movie-continuity-test.mjs'],
  /* ⭐⭐ 2026-11-26 统一运行时：唯一时钟/会话/发送器/有界小鱼化 worker。 */
  ['电影运行时（时钟/会话/唯一发送器/小鱼化worker）', 'pet-movie-runtime-test.mjs'],
  ['电影运行时集成（默认worker连续90秒）', 'pet-movie-runtime-integration-test.mjs'],
  /* ⭐⭐ 2026-11-26 首帧快线：无库/无真实弹幕时，抓一帧先出一条；暂停不补发、换片不串词。 */
  ['电影首帧快线（无库先出一句）', 'pet-movie-first-frame-test.mjs'],
  /* ⭐⭐ 2026-11-26 局部库：全片 partial 但当前 30 秒连续有词，必须能播。 */
  ['电影局部库可用（partial 也能播当前段）', 'pet-movie-partial-bank-test.mjs'],
  /* 🔴 2026-11-27 建库顺序：**从当前播放位置向外建**，不是从片头爬。
   *   真机事故：488 拍的片子看到第 676 秒，银行只建到前 20 拍（约 60 秒）
   *   ⇒ 当前窗口永远没词 ⇒ 密度 0.19、最大空窗 28 秒。 */
  ['电影建库顺序（从播放位置向外建）', 'pet-movie-bank-order-test.mjs'],
  /* 🔴 2026-11-27 bangumi 链接认片：B站纪录片/番剧重定向到 bangumi/play/epXXX
   *   后地址栏只有 ep 号，旧版当"不是视频站"拦掉 ⇒ 永远 no-profile 没弹幕。 */
  ['电影bangumi认片（ep/ss号反查BV）', 'pet-movie-bangumi-test.mjs'],
  /* ⭐⭐ 2026-11-23 双泵回归：银行在等 280ms 节奏时，真实流不许用自己的计时抢跑。 */
  ['电影单泵节奏（银行+真实流不抢拍）', 'pet-movie-single-pump-test.mjs'],
  /* ⭐⭐ 小鱼化（加分项）：改写必须保住原句里的具体东西，跑题就丢弃；
   *   后台异步、并发一条、失败不阻塞 —— 没改好这一条就不说，绝不拿观众原话充数。 */
  ['小鱼化（保住具体东西/不阻塞/不串片）', 'pet-movie-voice-test.mjs'],
  ['电影智能弹幕基线（单帧 vs 事件链）', 'pet-movie-smart-bench.mjs'],
  ['电影 T2 三帧截图（临时帧清理）', 'pet-movie-capture-test.mjs'],
  ['电影弹幕分层渲染（四种形式/特效）', 'pet-host-danmaku-forms-test.mjs'],
  /* ⭐ 2026-11-06 离开视频后不许继续飘电影弹幕（清服务端+页面本地队列/还原全屏层）。 */
  ['离开视频后的弹幕清理', 'pet-movie-leave-test.mjs'],
  /* ⭐ 2026-11-05 局域/全屏弹幕不再只有右→左：scroll/top/bottom/pop。 */
  ['弹幕四种形式（局域+全屏）', 'pet-danmaku-forms-test.mjs'],
  /* ⭐ 2026-11-07 主人：「相声形象里的角色绑定是不是放错位置了」
   *   角色表收进「桌宠形象 → 绑定设置」；按表演形式只显示生效的行；
   *   说清"仅表演时生效"；底部按钮条卡在 2026-11-09 整改中删除。 */
  ['相声角色绑定的位置与生效行', 'pet-cast-roles-placement-test.mjs'],
  /* ⭐ 2026-11-07 主人：「形象卡下面的声音，使用上是不是有问题」
   *   内置小鱼的声音不再被忽略；「跟人格」≠「不绑定」；试听 = 实际发声。 */
  ['形象卡的声音（设了要用上）', 'pet-skin-voice-test.mjs'],
  /* ⭐ 2026-11-07 主人：「导入的卡显示不出形象」—— 缩略图必须用图层压平，
   *   不许再用 PSD 合成图（AI 拆图导出的 PSD 合成图全透明）。 */
  ['导入卡的缩略图（不许空白）', 'pet-skin-thumb-test.mjs'],
  /* ⭐ 2026-11-07 主人：「模拟不同用户会怎样使用，重点是安装启用的时候」
   *   真的起插件（apply + 临时家目录），模拟新装/升级/路径带空格/写盘失败/
   *   素材消失/家目录建不出来/没有 APPDATA 等 11 类场景。 */
  ['模拟不同用户安装与使用', 'pet-install-sim.mjs'],
  /* ⭐⭐ 2026-11-21 主人：「①ASR 模型 ②sherpa-onnx 包 ③麦克风，补上吧」
   *   这三项缺了会让语音输入**静默失效**（开麦没反应、体检还全绿）。
   *   锁死：三项都在体检里、检测函数判据对（虚拟回环不算麦克风）、面板有图标。 */
  ['环境体检覆盖语音输入三环', 'pet-env-check-test.mjs'],
  /* ⭐ 2026-11-07 主人：「形象卡下面的声音，第一眼看上去会不会困惑」—— 声音区的人话文案。 */
  ['形象卡声音区的第一眼文案', 'panel-voice-ux-test.mjs'],
  /* ⭐ 2026-11-07 安装/启用期硬化（主人令：「重点是安装启用的时候」）：
   *   day 路径穿越 / 写路由跨源闸 / 面板说清"为什么没在跑" / 宿主故障可见 /
   *   响应不泄露绝对路径 / 空页不进翻页列表。 */
  ['安装/启用期硬化（穿越/跨源/故障可见）', 'pet-install-hardening-test.mjs'],
  /* ⭐ 2026-11-07 主人要的「弹幕出现方式」按钮：飘过 / 突然出现 / 停一下 / 混合。
   *   配置三处齐全 + 面板四按钮 + 右键二级 + 两个页面都认 + 缓存版本。 */
  ['弹幕出现方式（飘过/突然出现/停一下/混合）', 'pet-danmaku-form-test.mjs'],
  /* ⭐ 2026-11-12：启动弹幕不是一句，而是火种/固定/滚动/pop/余温的时间轴；
     第一次后台查到的真实玩家内容要写 game-launch-cues.json。 */
  ['游戏启动弹幕计划与缓存', 'pet-launch-burst-test.mjs'],
  ['游戏启动弹幕执行节奏', 'pet-launch-burst-exec-test.mjs'],
  ['游戏启动检测（进程级）', 'pet-game-launch-detect-test.mjs'],
  ['电影通用视频探针（video element/rect/信任校验）', 'pet-video-probe-test.mjs'],
  ['浏览器只读桥（CDP）', 'pet-movie-bridge-test.mjs'],
  ['通用网页视频帧源（直链/浏览器/L0-L1）', 'pet-movie-generic-test.mjs'],
  /* ⭐ 2026-11-23 腾讯真机：DSH 前台 + 后台浏览器也要能自动认领；标签组标题不能当片名。 */
  ['腾讯视频自动认片（DSH 前台/后台浏览器）', 'pet-movie-tencent-test.mjs'],
  ['换片会话隔离（清场/切窗口/原生分类）', 'pet-movie-switch-isolation-test.mjs'],
  ['浏览器帧拼图（ffmpeg）', 'pet-movie-media-test.mjs'],
  ['常驻窗口监听（换片即时触发）', 'pet-window-watch-test.mjs'],
  /* ⭐ 2026-11-07 轻量活动理解：窗口/输入/URL/媒体 → 事实句，不搬录屏服务器。 */
  ['轻量活动理解（在看什么/在写什么）', 'pet-light-activity-test.mjs'],
  /* ⭐ 2026-11-07 表达层：同事实不同人格、沉默/去重，不再复读 activity。 */
  ['自然表达层（人格口吻/沉默/去重）', 'pet-speech-natural-test.mjs'],
  ['聊天上下文连着屏幕发言 / 右键菜单不出屏', 'pet-chat-context-test.mjs'],
  /* ⭐ 2026-11-08 碎碎念 v2：appraise 意义 / 9 意图 / INFP 矩阵 / 记忆 follow_up。 */
  ['碎碎念反应层 v2（意义/意图/记忆）', 'pet-reaction-test.mjs'],
  /* ⭐ 2026-11-07 ESTJ 法官小鱼：视频/游戏开庭 + 免责声明 + 触发闸。 */
  ['ESTJ 法官小鱼（开庭/免责声明）', 'pet-estj-judge-test.mjs'],
  /* ⭐ 2026-11-15：任务档案（落档/搜细节/归档会话）。 */
  ['任务档案（落档/细节/归档）', 'pet-task-archive-test.mjs'],
  /* ⭐ 2026-11-15：任务执行目录跟当前窗口走。 */
  ['任务执行目录（跟窗口走）', 'pet-window-cwd-test.mjs'],
  /* ⭐ 2026-11-07 自定义小鱼：字段清洗/底座合并/法官开关。 */
  ['自定义小鱼（人格字段/回退）', 'pet-custom-persona-test.mjs'],
  ['电影准确度基准', 'pet-movie-bench.mjs'],
  /* ⭐ 2026-11-02 状态桥：本地 1 秒轮询 / stale / 游戏后台不截图。 */
  ['状态桥本地读（轮询/过期/后台）', 'pet-screen-bridge-test.mjs'],
  /* ⭐ 2026-11-03 重要信息播报：ack 前不滚下一条 / 去重 / 优先级。 */
  ['重要信息播报队列', 'pet-speech-test.mjs'],
  /* ⭐ 2026-11-03 全屏弹幕时局域层漏字（主人真机反馈）。 */
  ['全屏时局域弹幕不漏字', 'pet-danmaku-local-leak-test.mjs'],
  /* ⭐ 2026-11-03 相声模式：日报解析 / 选材 / 段子 JSON / 生成链路。 */
  ['相声模式（素材/段子）', 'pet-crosstalk-test.mjs'],
  /* ⭐ 2026-11-01 主人要的「高级设置 → 拖动方式」：
   *   custom = 小鱼自己拖（默认，能出顶边）；native = Windows 原生（最顺但上不去）。
   *   守配置三处齐全 + 状态文件真送给宿主 + 宿主真分流 + 面板文案是人话。 */
  ['拖动方式（自绘/原生）', 'pet-drag-mode-test.mjs'],
  /* ⭐ 2026-11-05 桌宠形象库：.dshpet 解包 / 路径穿越 / 导入 / 切换 / 删除 / 绑定。 */
  ['桌宠形象库（导入/切换/删除/绑定）', 'pet-skin-test.mjs'],
  /* ⭐ 2026-12-15 创意工坊地基：打包侧（CRC/zip 结构/白名单/私有字段不外泄/往返）。 */
  ['形象打包与导出（.dshpet 往返）', 'pet-skin-pack-test.mjs'],
  /* ⭐ 2026-12-15 创意工坊：索引/缓存/列表/安装安全闸/离线兜底。 */
  ['创意工坊（索引/安装/导出）', 'pet-workshop-test.mjs'],
  /* ⭐⭐ 2026-12-15 创意工坊 2.0：发现/详情/安装/已安装/收藏/投稿 16 个界面状态离线渲染。 */
  ['创意工坊 2.0 界面（16 个状态）', 'pet-workshop-ui-test.mjs'],
  /* ⭐ 2026-11-05 语音档案库：pitch/rate 归一化 / 试听参数 / 落盘 / 坏文件回退。 */
  ['语音档案库（试听/音调/语速）', 'pet-voice-test.mjs'],
  ['语音输入（麦克风收包/自动收尾）', 'pet-voice-input-test.mjs'],
  ['小鱼通话卡（豆包式会话/打断/常驻 ASR）', 'pet-voice-call-test.mjs'],
  ['豆包通话音频隔离（悄悄话/物理麦/不串音）', 'pet-call-isolation-test.mjs'],
  /* ⭐ 2026-11-05 Pet Studio：表情库 / rig 设置校验 / 内置隔离 / 导入导出。 */
  ['Pet Studio 设置存储', 'pet-studio-test.mjs'],
  /* ⭐ 2026-11-07 主人：「设计表情可以移动层级关系但是保存不了」
   *   设计台补「保存调整」按钮；脏状态跟着改；图层顺序按 order 存读。 */
  ['设计台图层顺序能存住', 'pet-studio-rig-save-test.mjs'],
  /* ⭐ 2026-11-05 Studio 接线：静态页 / 引擎复用 / 路由 / 面板入口 / 场景绑定。 */
  ['Pet Studio 接线', 'pet-studio-api-test.mjs'],
  /* ⭐ 2026-11-05：这个测试之前一直游离在自检外（改坏了自检也发现不了），补进来。 */
  ['面板/右键/状态栏布局', 'pet-ui-layout-test.mjs'],
  /* ⭐ 2026-11-09 整改：右键菜单去重 / 二级菜单 / 状态栏 3 按钮 / 去休息 vs 退出。 */
  ['右键菜单与状态栏整改', 'pet-ctxmenu-test.mjs'],
  /* ⭐⭐ 2026-11-10 长气泡验收（主人：「很多字的时候的测试，确保无bug」）。
     这条守的是**字看得完**：气泡带高度、动态 max-height、超长自动分段、
     尾巴是独立元素、出现/消失时机。之前 max-height:78vh 但真实空间只有 166px，
     超过 200 字的回复上半截永远看不见 —— 那是真 bug。 */
  ['长气泡不被裁 / 自动分段', 'pet-bubble-long-test.mjs'],
  /* 🔴🔴 2026-11-10 事故防线：我用 PowerShell 的 Set-Content 改 index.html 的
     版本号，PS 5.1 按 GBK 读 UTF-8 ⇒ 中文全坏、`id="chat-input"` 节点被吃掉
     ⇒ pet.js 里 chatInput.addEventListener 抛 TypeError ⇒ **整份脚本从那行往后
     全不执行**（她还站着，但菜单点不开、说话没反应）。
     从外面看几乎无法诊断，trace 里只有 `act: "undefined"`。
     ⇒ 这条检查结构 + 中文完整性，任何"页面结构被写坏"都会当场变红。 */
  ['页面结构 / 中文完整性', 'verify-index.mjs'],
  /* ⭐ 2026-11-05 双桌宠：名册解析 + 宿主/后端/面板接线。 */
  ['双桌宠名册', 'pet-cast-test.mjs'],
  ['双桌宠实例接线', 'pet-cast-api-test.mjs'],
  /* ⭐ 2026-11-06 主人确认的形象卡结构：一张卡一个形象（可改名）+ 唯一绑定表。 */
  ['形象卡与统一绑定（改名/声音/动作/表情）', 'pet-skin-card-test.mjs'],
  ['形象卡称呼（全局默认/单卡覆盖）', 'pet-skin-call-test.mjs'],
  /* ⭐ 2026-11-07 八项全修：状态文件 EBUSY / 出声必有气泡 / 语音三来源 / 情绪余温。 */
  ['状态文件写入（EBUSY/原子写）', 'pet-state-write-test.mjs'],
  ['出声必有气泡（所有播报路径）', 'pet-speech-bubble-test.mjs'],
  ['语音来源重设计（微软/在线/本地+取模型）', 'pet-voice-source-test.mjs'],
  ['情绪余温（小说恐怖/音乐激情）', 'pet-mood-test.mjs'],
  /* ⭐ 2026-11-10 主人：「特殊符号要有中文译名，像这个摄氏度就没读出来」。
     真机实测发现 edge-tts **原生就能念对 23/28 个符号**，
     根因是 cleanForSpeech 的白名单把它们提前删掉了。
     这条守两件事：可念符号必须留下 + 真念不对的 4 个（~ × ÷ ¥）必须翻中文。 */
  ['特殊符号念得出来（℃ % ~ × ÷ ¥）', 'pet-speakable-test.mjs'],
  /* ⭐ 2026-11-10 主人：「语音的语速的**调节**要克制，我现在听着很怪」。
     旧实现用情绪**替换**主人的语音设定 ⇒ 同一句话 2.83s ↔ 6.19s（慢 2.2 倍）。
     这条守：基准永不被覆盖 + 情绪偏移 ≤6%/≤3Hz + 相邻不跳变。 */
  ['语速调节要克制（基准不被覆盖）', 'pet-tune-converge-test.mjs'],
  /* ⭐ 2026-11-10：情感双轨（慢情绪）+ 日记正文（总结/今天做的事）。 */
  ['情感双轨（PAD + 慢变量）', 'pet-emotion-test.mjs'],
  ['日记正文（总结/今天做的事）', 'pet-diary-summary-test.mjs'],
  /* ⭐ 2026-11-10 主人：「表情是通用的吗，我新导入也能用以上吗」
     「她的性格面板里的 mbti 是不是也要写出来」「五种人笑起来要不一样」
     这条守：情绪 → 9 参数向量、五个人格同一情绪下确实不一样、
     MBTI 的 F/T 真的改变外露幅度（但不改变"这是什么表情"）、
     缺图层时正确降级（新导入的形象不会"表情坏了"）。 */
  ['表情向量（人格/MBTI/能力降级）', 'pet-face-test.mjs'],
  /* ⭐⭐ 2026-11-20 主人：「你看下现在的表情对吗」——三层表情系统。
     实测抓到的四个真问题，一条一条钉住：
       ① 平静永远是害羞脸（closeness≥0.85 那条恒成立）
       ② 害羞被演成挑衅眨眼（ENTP 没 shy ⇒ 别名退到 wink）
       ③ 说话时 55% 概率随机表情盖掉情绪脸
       ④ 情绪→表情缺口靠"借一张别的脸"来补
     守：底色层 PAD 连续插值 / 别名不跨语义 / 反应层事件驱动 / 注意力层。 */
  ['三层表情（底色/注意力/反应）', 'pet-face-layers-test.mjs'],
  /* ⭐ 2026-11-10 主人：「自定义人格是不是也可以调节属性」「是不是可以自定义多个？」
     这条守：一角色一文件存储、16 字段清洗、上限拦截、导出导入、
     老单角色配置迁移（一个字都不丢）、每个字段真的有人读。 */
  ['自定义角色（多角色/属性）', 'pet-multi-persona-test.mjs'],
  /* ⭐ 2026-11-20 主人：「检查一下人格模式是否跟所有模式联动了」
     这条守：cast/skin/studio 都认 custom-*；自定义角色不继承 INFP 台词；
     页面礼物表情/聊天兜底/首帧人格识别；豆包通话开场白按人格说。 */
  ['人格模式全链路联动', 'pet-persona-linkage-test.mjs'],
  /* ⭐ 2026-11-10 主人：「点击桌宠预设碎碎念要重新设计，不是有记忆吗？不是有人格吗？
     该预设里有的应该是这种东西，并且会刷新」——这条守动态台词。 */
  ['她会说什么（记忆+人格+刷新）', 'pet-dynamic-lines-test.mjs'],
  /* ⭐ 2026-11-12 陪伴感 P0-2：回来那句话用真实素材现编（预写句降级为离线兜底）。
     这条守：素材只取真的、提示词有"不许编/不许天气/不许机器话"、
     洗句子绝不截半句、失败/超时/机器腔一律退回预写句（永远有话可说）。 */
  ['回来那句话用真实素材现编', 'pet-greeting-test.mjs'],
  /* ⭐ 2026-11-12 陪伴感 P0-1：她的作息 —— 深夜+主人真的走开 ⇒ 打盹（闭眼/头歪/
     呼吸 0.4 倍速），一有动静迷糊抬头。宿主只给事实（idleMs/night/playing），
     页面判睡；打盹不出声、醒来无台词；本地闸（气泡/拖动/说话/弹幕/输入）一个不少。 */
  ['她的作息（深夜打盹）', 'pet-doze-test.mjs'],
  /* ⭐ 2026-11-12 陪伴感 P1-5/P1-4：主动弹幕池逐句扫「系统播报腔」（红线绝对禁令
     —— istj 整池机器人话术已重写成人话的死板）+ 深夜档（23:00–05:00 夜话混进袋子，
     每个人格都有；白天原样）。加回一句机器腔这条就红。 */
  ['主动弹幕池人话 + 深夜档', 'pet-companion-pools-test.mjs'],
  /* ⭐ 2026-11-12 陪伴感 P2-6：摸她按人格分腔调（原来 3 句写死五人格共用）+
     连摸升级（base→more→shy，摸太多会害羞/躲）。逐句人话黑名单 + custom 回退 +
     后端 lines.pat 覆盖。 */
  ['摸她（人格腔调 + 连摸升级）', 'pet-pat-test.mjs'],
  /* ⭐ 2026-11-12 陪伴感 P2（研究依据 Comi）：见面亮相（只有有问候那场，挥小手一次）
     + 摸鱼时间（自己伸懒腰/看四周，真闲才演，3~7 分钟一次，不说话）。
     守：宿主 gate / sessionStorage 一次 / 全套让位条件 / 纯参数零素材。 */
  ['亮相 + 摸鱼时间', 'pet-presence-test.mjs'],
  /* ⭐ 2026-11-12 主人两个真机反馈：
     ① 「固定句式，就是主人在xxxxxx，我还记得呢，感觉不好」——守模板够多、语序多样、
        没有汇报式开头、不是每句都念记忆原文；顺手守钢琴音阶里没有播放器快捷键；
     ② 「看b站视频时按 u/j 会自动播放暂停」——根因是钢琴 keybd_event 向整个系统发键，
        而 j/k/l/u 是播放器快捷键（pet-piano-test 里也有一条）。 */
  ['碎碎念不许固定句式 + 钢琴不误触播放器', 'pet-voice-variety-test.mjs'],
  /* ⭐ 2026-11-12 主人两个问题一起守：
     ① 「玩游戏的时候自动联网查询的攻略，感觉你搜不准啊」——搜索词必须是
        人话（不再拼「原神 一个红色的怪站在左边 攻略」）、泛词不参与判分、
        通用攻略要被筛掉、没有线索时不硬凑攻略；
     ② 「我要的是每秒都有十几条新的弹幕」——两边的池子/泵速/轨道/队列都要够，
        而且局域页面要真的读 meta.density（原来完全没读）。 */
  ['攻略搜索精确度 + 弹幕密度参数', 'pet-search-accuracy-test.mjs'],
  ['游戏攻略 Wiki 优先（实体词条/正文/查不到）', 'pet-wiki-search-test.mjs'],
]) {
  try {
    const p = join(here, 'tools', file)
    if (!existsSync(p)) { skip(`${name}（没有 ${file}）`); continue }
    const r = spawnSync(process.execPath, [p], { encoding: 'utf8', timeout: 180_000 })
    const out = String(r.stdout || '')
    const line = out.split('\n').filter((l) => l.includes('结果：')).pop() || ''
    // 这个测试的"通过"是最后一行「结果：通过」，没有数字，单独认一下
    const passLine = line || (r.status === 0 && /结果：通过/.test(out) ? '通过' : '')
    /* 🔴 2026-11-08：**退出码为 0 但输出里有 ❌** 也必须算失败。
     *   真踩到过：pet-viewer-reply-test.mjs 结尾漏了 process.exit(1)，
     *   两条断言红了整整一天，selfcheck 一直显示"全过"（假绿比漏测更糟）。 */
    const outHasFail = /(^|\n)\s*❌/.test(out) || /失败：\s*[1-9]/.test(line)
    if (r.status === 0 && outHasFail) {
      const bads = out.split('\n').filter((l) => l.includes('❌')).slice(0, 2).join(' ')
      bad(`${name} 输出里有 ❌ 但退出码是 0（测试自己漏了 process.exit(1)）：${bads}`)
    } else if (r.status === 0) ok(`${name}：${passLine.replace('结果：', '').replace('✓', '').trim() || '通过'}`)
    else {
      const bads = out.split('\n').filter((l) => l.includes('FAIL') || l.includes('❌')).slice(0, 2).join(' ')
      bad(`${name} 失败：${bads || String(r.stderr || '').slice(0, 160)}`)
    }
  } catch (e) { bad(`${name} 跑不起来：${e.message}`) }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('预检通过。装法：dsh plugin --profile web add link:<本目录绝对路径>，然后重启 dsh。')
console.log('')
console.log('提示：桌宠是独立插件，刷抖音那边不用装、也不用开。')
console.log('      要联动：两个都装好就行 —— 桌宠默认「自动」接状态源（petLink=auto）。')
