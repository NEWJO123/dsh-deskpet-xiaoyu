/**
 * tools/pet-live-mode-plumbing-test.mjs —— 直播间模式的**管道**通不通
 * ============================================================================
 * 主人 2026-10-27 报：「弹幕放着放着还是变成主人的那套」——
 *   我上一版改了弹幕**池子**，但没发现**话根本送不到页面**。
 *
 * ## 这一版查的四个真 bug（都是"改了也没生效"）
 *
 *   ① `/api/deskpet/state` **没有 subtitleMode 字段**
 *      ⇒ 全屏弹幕窗（danmaku.html）靠 /state 认模式 ⇒ 读出 undefined
 *      ⇒ 它永远当普通模式 ⇒ 满屏还是"主人加油呀～"。
 *
 *   ② 状态文件 `pet-window-state.json` **没有 liveDoc**
 *      ⇒ 局域页面读话术库走 `liveDocCache()` → `stateRead().liveDoc`
 *      ⇒ 而 stateRead() 读的是**状态文件**（不是 /state 接口！）
 *      ⇒ liveDocCache() 恒为 null ⇒ 弹幕池走**兜底那 4 句**
 *      ⇒ 直播间模式下飘的根本不是那 60 句。
 *
 *   ③ 宿主 `PushDanmakuMode()` 只信**内存**里的 SubtitleMode
 *      ⇒ 宿主重启后是 "normal" ⇒ 全屏窗按错的模式飘。
 *      ⇒ 现在改成从**状态文件**读（那儿是权威）。
 *
 *   ④ 插件重载后字幕模式**被重置**成 normal
 *      ⇒ 宿主设置表单里存着旧的 'normal'，重载时把它当"用户的意思"合并进内存
 *      ⇒ 主人刚切的 'live' 被顶掉 ⇒ 状态文件写出来又是 normal。
 *      ⇒ 修法跟刷抖音那边的 DISK_WINS 一样：**模式类字段以磁盘为准**。
 *
 * ## 反向验证
 *   每条断言都**单独**破坏过（改代码 → 确认变红 → 改回来）。
 *   ⚠️ 断言都**卡在具体那几行/那个函数体**上，去掉注释再查 ——
 *      全文件 grep 会命中注释、别的调用点 ⇒ 假摆设。
 *
 * 用法：node tools/pet-live-mode-plumbing-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const idx = readIf(join(root, 'index.js'))
const petjs = readIf(join(root, 'tools', 'pet-page', 'pet.js'))
const dmhtml = readIf(join(root, 'tools', 'pet-page', 'danmaku.html'))
const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))

/** 去掉注释 —— 断言必须查**代码**，不是查注释里的话 */
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

/** 取某个函数体 —— **扫描器**找配平的结尾。
 *  ⚠️ 踩过的坑（都是**假摆设的来源**）：
 *   ① 靠缩进截：C# 里 `try { ... }` 的结尾和方法自己的结尾缩进一样 ⇒ 截早/截晚。
 *   ② 靠"下一行是 }"：`catch { }` 单行块会骗人。
 *   ③ 先用正则把字符串替换成 `""`：**会吃掉代码** ——
 *      `"...(" + JsString(mode) + "," + ...` 里第一个字符串到下一个引号之间
 *      全被当成一个字符串 ⇒ 中间的代码被抹掉 ⇒ 配平点错位。
 *   ④ 找函数头时命中**注释里**的同名字样 ⇒ 抽出来的是注释。
 *  ⇒ 正确做法：**一个字符一个字符扫**，同时识别注释和字符串，只数"真正的"花括号。
 */
function bodyOf(src, sig) {
  // ① 找函数头：先在"抹掉注释"的副本上找（避免命中注释里的字样）
  const noCmt = String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(Math.max(0, m.length - p1.length)))
  const i = noCmt.indexOf(sig)
  if (i < 0) return ''
  const rest = src.slice(i)
  const open = rest.indexOf('{')
  if (open < 0) return ''

  // ② 从 open 开始逐字符扫，跳过注释和字符串，只数真花括号
  let depth = 0
  let end = -1
  let inLine = false
  let inBlock = false
  let inStr = null   // '"' 或 "'"
  for (let k = open; k < rest.length; k++) {
    const c = rest[k]
    const n = rest[k + 1]
    if (inLine) { if (c === '\n') inLine = false; continue }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; k++ } continue }
    if (inStr) {
      if (c === '\\') { k++; continue }
      if (c === inStr) inStr = null
      continue
    }
    // 不在注释/字符串里
    if (c === '/' && n === '/') { inLine = true; k++; continue }
    if (c === '/' && n === '*') { inBlock = true; k++; continue }
    if (c === '"' || c === "'") { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) { end = k; break }
    }
  }
  if (end < 0) return ''
  return rest.slice(open, end + 1)
}

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('直播间模式的管道（话有没有真的送到页面）\n')

/* ══════════════════════════════════════════════════════════════════════
   ① /state 要有 subtitleMode（全屏弹幕窗靠它认模式）
   ══════════════════════════════════════════════════════════════════════ */
{
  // /state 的返回体（handle 里那个 sendJson）
  const i = idx.indexOf("path === '/api/deskpet/state'")
  if (i < 0) bad("找不到 /api/deskpet/state 的处理")
  else {
    const seg = idx.slice(i, i + 1200)
    const code = strip(seg)
    if (/subtitleMode:\s*String\(cfg\.petSubtitleMode/.test(code)) {
      ok('① /api/deskpet/state 带上了 subtitleMode（全屏窗靠它认模式）')
    } else bad('① /api/deskpet/state 没有 subtitleMode ⇒ 全屏窗永远当普通模式')
  }
}

/* ══════════════════════════════════════════════════════════════════════
   ② 状态文件要带 liveDoc（局域页面靠它拿真话术）
   ══════════════════════════════════════════════════════════════════════ */
{
  // writeWinState 里那个 next 对象
  /* ⭐ 2026-11-05 双桌宠：writeWinState 多了 instance 参数，按前缀找别写死签名。 */
  const i = idx.indexOf('const writeWinState = (extra = null')
  if (i < 0) bad('找不到 writeWinState')
  else {
    /* ⭐ 2026-11-05：writeWinState 因双桌宠（按实例选状态文件/解析名册）变长到 9000+ 字符，
     *   原来的 4000 窗口会把 liveDoc 挤出断言范围。6000 仍稳稳落在同一个函数体内。
     * ⭐ 2026-11-15：writeWinState 又加了 stateWriterToken 门控（防热重载泄漏实例
     *   抢写状态文件），liveDoc 被推到 12000 字符之外 —— 窗口再放宽到 16000。 */
    const seg = idx.slice(i, i + 16000)
    const code = strip(seg)
    if (/liveDoc:\s*\(\(\)\s*=>/.test(code)) {
      ok('② 状态文件带上了 liveDoc（局域页面靠它拿那 60 句）')
    } else bad('② 状态文件没有 liveDoc ⇒ liveDocCache() 恒为 null ⇒ 只飘兜底 4 句')
    // liveDoc 得是"liveDoc()" 读出来的，不能是写死的
    if (/liveDoc\(\)/.test(code)) ok('② 状态文件的 liveDoc 来自 liveDoc()（真文件，不是写死的）')
    else bad('② 状态文件的 liveDoc 不是从 liveDoc() 读的')
  }
  // 页面那侧：liveDocCache 必须读 stateRead().liveDoc
  const cache = bodyOf(petjs, 'function liveDocCache()')
  const cc = strip(cache)
  if (/stateRead\(\)/.test(cc) && /liveDoc/.test(cc)) {
    ok('② 页面 liveDocCache() 读的是 stateRead().liveDoc（跟状态文件对得上）')
  } else bad('② 页面 liveDocCache() 没读 stateRead().liveDoc')
}

/* ══════════════════════════════════════════════════════════════════════
   ③ 宿主推给全屏窗的模式要取自状态文件（不是只信内存）
   ══════════════════════════════════════════════════════════════════════ */
{
  const push = bodyOf(host, 'static void PushDanmakuMode()')
  if (!push) bad('找不到 PushDanmakuMode')
  else {
    const code = strip(push)
    if (/SubtitleModeFromState\(\)/.test(code)) {
      ok('③ 宿主推字幕模式时先问状态文件（宿主重启后也不会推错）')
    } else bad('③ 宿主只信内存里的 SubtitleMode ⇒ 宿主重启后全屏窗飘错的')
    if (/DanmakuModeFromState\(\)/.test(code) && /DanmakuPersonaFromState\(\)/.test(code)) {
      ok('③ 弹幕三态和人格也取自状态文件（同一个坑，一起堵）')
    } else bad('③ 弹幕三态/人格还是只信内存 ⇒ 宿主重启后全屏窗飘错的')
  }
  // 状态文件读法要能取到三个字段
  const ss = bodyOf(host, 'static string StateStr(string key)')
  if (!ss) bad('找不到 StateStr')
  else {
    const code = strip(ss)
    if (/StateFile/.test(code) && /Deserialize/.test(code)) {
      ok('③ StateStr 从状态文件里取字段')
    } else bad('③ StateStr 没读状态文件')
  }
  for (const [fn, key] of [['static string SubtitleModeFromState()', 'subtitleMode'],
  ['static string DanmakuModeFromState()', 'danmakuMode'],
  ['static string DanmakuPersonaFromState()', 'persona']]) {
    const b = bodyOf(host, fn)
    const c = strip(b)
    if (!b) { bad(`找不到 ${fn}`); continue }
    if (c.includes(key) || c.includes('StateStr(')) ok(`③ ${fn.replace('static string ', '')} 取的是 ${key}`)
    else bad(`③ ${fn.replace('static string ', '')} 取的不是 ${key}`)
  }
}

/* ══════════════════════════════════════════════════════════════════════
   ④ 重载不能把字幕模式重置（磁盘优先）
   ══════════════════════════════════════════════════════════════════════ */
{
  const lc = bodyOf(idx, 'const loadCfg = ()')
  if (!lc) bad('找不到 loadCfg')
  else {
    const code = strip(lc)
    const m = code.match(/DISK_WINS\s*=\s*\[([^\]]*)\]/)
    if (!m) bad('④ loadCfg 里没有 DISK_WINS（模式类字段没"磁盘优先"）')
    else {
      const keys = m[1]
      if (/petSubtitleMode/.test(keys)) {
        ok('④ 字幕模式在 DISK_WINS 里（重载后不会被表单的旧值顶掉）')
      } else bad('④ petSubtitleMode 不在 DISK_WINS 里 ⇒ 重载后模式被重置')
    }
    /* ⚠️ 实现那一行必须**卡在 DISK_WINS 的那个循环里** ——
     *   上面还有一段 "空值兜底" 的循环也写着 `merged[k] = fromDisk[k]`，
     *   全函数搜会命中它 ⇒ 把 DISK_WINS 的实现删掉测试照样绿（假摆设）。
     *   ⇒ 从 `for (const k of DISK_WINS)` 往后 400 字内必须找到赋值。 */
    if (/for \(const k of DISK_WINS\) \{[\s\S]{0,400}?merged\[k\]\s*=\s*fromDisk\[k\]/.test(code)) {
      ok('④ DISK_WINS 真的把磁盘的值写进内存')
    } else bad('④ DISK_WINS 只声明了、没实现')
  }
  // config.json 里确实是 live（现场状态）
  /* 🔴 2026-10-30：这里原来硬编码了一条本机数据目录当兜底 ——
   *   本机目录结构会进发布包（release-audit 的路径正则修好之后当场抓到了它）。
   *   改成从环境变量推导；推导不出来就读不到，走下面那条"跳过值检查"。 */
  const cfgFile = join(process.env.DSH_HOME || join(process.env.APPDATA || '.', 'dsh-data'), 'deskpet', 'config.json')
  const disk = readIf(cfgFile)
  if (disk) {
    const j = JSON.parse(disk.replace(/^\uFEFF/, ''))
    if (j.petSubtitleMode === 'live' || j.petSubtitleMode === 'normal') {
      ok(`④ 磁盘上的 petSubtitleMode = "${j.petSubtitleMode}"（值本身合法）`)
    } else bad(`④ 磁盘上的 petSubtitleMode 非法：${j.petSubtitleMode}`)
  } else ok('④ （这台机器上没读到 config.json，跳过值检查）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑤ 全屏窗自己也要认模式（不能只靠宿主推）
   ══════════════════════════════════════════════════════════════════════ */
{
  // __dmSetMode：宿主推来的要优先，不能被 /state 的旧值盖掉
  const dm = bodyOf(dmhtml, 'window.__dmSetMode = (m, p, sub)')
  if (!dm) bad('找不到 __dmSetMode')
  else {
    const code = strip(dm)
    if (/pushedSub/.test(code) && /loadServerLines\(pushedSub\)/.test(code)) {
      ok('⑤ 全屏窗：宿主推来的模式优先（不会被 /state 的旧值盖掉）')
    } else bad('⑤ 全屏窗：宿主推来的模式会被 /state 盖掉 ⇒ 推了也不生效')
  }
  // loadServerLines 要认 keepSub
  const ls = bodyOf(dmhtml, 'async function loadServerLines')
  if (!ls) bad('找不到 loadServerLines')
  else {
    const code = strip(ls)
    if (/keepSub/.test(code)) ok('⑤ loadServerLines 认 keepSub（推来的模式优先）')
    else bad('⑤ loadServerLines 不认 keepSub')
  }
  // 启动时 + 定期兜底拉一次
  const tail = strip(dmhtml.slice(dmhtml.length - 1500))
  if (/loadServerLines\(\)/.test(tail) && /setInterval/.test(tail)) {
    ok('⑤ 全屏窗启动时拉一次 + 定期兜底（宿主没推也能自愈）')
  } else bad('⑤ 全屏窗没有定期兜底拉取 ⇒ 宿主那次推送丢了就一直是错的')
  // 模式变了要重开（换池子）
  const lsCode = strip(ls)
  if (/subtitleMode\s*=\s*next/.test(lsCode) && /start\((?:true)?\)/.test(lsCode)) {
    ok('⑤ 模式变了就重开弹幕（换掉手上那套话）')
  } else bad('⑤ 模式变了没重开 ⇒ 手上飘的还是旧那套')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑥ 直播话术库本身干净（管道通了，内容也得对）
   ══════════════════════════════════════════════════════════════════════ */
{
  const f = join(root, 'personas', 'live', 'phrases.json')
  const doc = JSON.parse(readFileSync(f, 'utf8'))
  const all = []
  for (const k of ['chatReply', 'thanks', 'stories', 'care', 'storyLead']) {
    for (const t of (doc[k] || [])) all.push(String(t))
  }
  const hits = all.filter((t) => t.includes('主人'))
  if (!hits.length) ok(`⑥ 直播话术库 ${all.length} 条，一个"主人"都没有`)
  else bad(`⑥ 直播话术库有 ${hits.length} 条带"主人"`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('话真的送到页面了。')
