// lib/pet-agent.mjs —— 「她能帮你动手」：按需创建 agent，干完就散
// ============================================================================
// 2026-11-08 第一阶段（主人原话：「我让她干活都干不了，要等同于现在跟你聊天」）
//
// ## 为什么是"按需创建"而不是常驻
//   常驻 agent 有三笔账：① 一直占着上下文（几万 token 白烧）② 跨轮记忆会串
//   ③ 插件卸载时容易留孤儿。按需创建 + dispose 的代价只有一次 setup（毫秒级），
//   换来的是每一轮都是干净的，且**永远不会忘记 dispose**（finally 里）。
//
// ## 用户能感知到的只有一件事：气泡里冒出「我看看…」
//   工具名、文件名、命令、token 数**一个都不许出现**在气泡里。
//   技术细节全部映射成"她自己的内心独白"（见 INNER_VOICE）。
//
// ## 危险操作怎么办（主人定：一个开关就够，不要权限矩阵）
//   · 安全命令（dir/ls/type/git status/git log…）直接跑，不打扰
//   · 危险命令（rm/del/move/覆盖重定向/format…）她用**自己的话**问一句，
//     气泡上出两个按钮 [做吧] [算了]
//   · 没答就是不做（默认拒绝，不默认执行）
//
// ## 红线（跟 lib/pet-brain.mjs 一致，别自己放宽）
//   · 不碰 git push、不碰凭证、不写插件外的文件、不发任何社交内容
//   · 气泡里不出现技术词
//   · 用完必须 dispose
// ============================================================================

import { randomUUID } from 'node:crypto'
/* ⭐ 2026-11-08：去 HTML 标签**复用现成的**，不再自己写一份。
 *   原来 net_fetch 里内联了 8 行正则，而 lib/pet-websearch.mjs 的 stripHtml
 *   更完整（还处理 noscript / 注释 / 块级换行）。
 *   同一件事两个实现 = 以后一定有一个先坏（这是"设计得太笨"的典型）。 */
import { stripHtml } from './pet-websearch.mjs?v=5'

/* ══════════════════════════════════════════════════════════════════════════
   内心独白映射（最高性价比的一块：半小时工作量，陪伴感的根）
   ══════════════════════════════════════════════════════════════════════════ */
export const INNER_VOICE = {
  /* ⭐⭐ 2026-11-09 P4：原来每个池只有 2–3 句，而 seed 是"第几步"——
   *   步数一走，台词就按 3 取模复读（主人听到的就是「嗯…我想想…嗯…我想想」）。
   *   现在每个池 6–8 句 + innerVoiceOf 用 seed 做打乱，同一个任务里不会连续撞同一句。 */
  thinking: ['嗯…', '我想想', '等一下下…', '让我理一理', '这个我得琢磨一下', '唔…', '别急，我先看看', '我先想清楚再动'],
  read: ['翻一下…', '我看看…', '我读读看', '这里我瞧一眼', '稍等，我翻两页', '我看看里面写了什么'],
  grep: ['找找看…', '我搜搜…', '我找一下在哪儿', '我翻翻有没有', '嗯，我找找', '这个我搜一下'],
  glob: ['我看看都有什么…', '先看看目录', '我看看这边有哪些', '都有什么呢…', '我扫一眼'],
  search: ['我查查…', '我找找资料', '我去搜一下', '等我查证一下', '这个我查查看'],
  pwsh: ['稍等一下…', '我试试…', '我跑一下看看', '等我一下下', '我试一次', '这个我执行看看'],
  bash: ['稍等一下…', '我试试…', '我跑一下', '等我一下下', '我执行看看'],
  web_search: ['我查一下…', '等我问问…', '我上网看看', '我去找找', '稍等，我搜搜', '这个我查查'],
  web_fetch: ['我打开看看…', '我点开瞧瞧', '稍等，我打开这一页', '我看看这个网页', '我读一下'],
  write: ['我记一下…', '我写下来', '这个我存好', '我记到小本本上', '我写一写'],
  edit: ['我改一下…', '这里我动一下', '我修一修', '稍等，我改改', '我把这里改好'],
  todo_write: ['我理一下顺序…', '我先排排', '我把要做的事列一下', '我理理清楚'],
  error: ['诶，这个我打不开…', '哎呀，没弄成', '咦，这里卡住了', '唔…出了点小问题', '这次没成功'],
  done: ['好啦', '弄完了', '搞定啦', '好了好了', '完成～', '喏，弄好了'],
  empty: ['嗯…我没找到', '咦，什么都没有', '这边是空的', '我没翻到', '好像没有呢'],
}

/** 工具名 → 内心独白。未知工具给一句中性的，绝不暴露名字。
 *  ⭐ 2026-11-09：seed（第几步）先做一次 32 位散列再取模 —— 步数连着走时
 *  台词不再按顺序机械轮播，同一个任务里也不容易连着两次同一句。 */
export function innerVoiceOf(toolName, seed = 0) {
  const key = String(toolName || '').toLowerCase()
  const pool = INNER_VOICE[key] || INNER_VOICE.thinking
  let x = Math.abs(Number(seed) || 0) + 1
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0
  return pool[(x ^ (x >>> 16)) % pool.length]
}

/* ══════════════════════════════════════════════════════════════════════════
   危险命令分级（本地规则，不调模型、不问用户配置）
   ══════════════════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════════════════
   命令分级（2026-11-08 重写：原来"只认句首动词"，太笨）
   ══════════════════════════════════════════════════════════════════════════
   实测：她跑 `cmd /c dir "某个文件的路径"` 去看文件在不在 —— 这是**只读**，
   可原来的 SAFE_CMD 是 `/^(dir|ls|type|...)/`（只认**句首**），
   `cmd /c` 开头 ⇒ 判成"不认识" ⇒ **去问主人** ⇒ 60 秒没人答 ⇒ 拒绝
   ⇒ 她只好改用 fs_read，还跟主人解释"命令行那条没获准执行"。
   一个看文件大小的事被问一次，这就是"设计得太笨"。

   ⇒ 重写：
     ① 先**剥掉包装壳**（cmd /c、powershell -Command、& 调用运算符…）
     ② 危险判定收紧到真正会写盘的形态（原来 `\bformat\b` 把 `Format-List` 也误伤）
     ③ 只读命令名单扩到常用 PowerShell cmdlet + curl（不带 -o）
     ④ 剩下的才算 unknown（仍然问 —— 保守没错，但别把只读的也拦进去）
   ══════════════════════════════════════════════════════════════════════════ */

/** 剥掉 `cmd /c`、`powershell -Command`、`pwsh -c`、`&` 这类外层包装，
 *  以及 PowerShell 里常见的**赋值**和**括号**前缀：
 *    `$g = Get-ChildItem …`   → `Get-ChildItem …`
 *    `(Get-ChildItem …)`      → `Get-ChildItem …`
 *  实测这两个前缀会让只读命令被判成"不认识"⇒ 去问主人（一个看目录的事问两次）。 */
function unwrapCommand(cmd) {
  let s = String(cmd || '').trim()
  for (let i = 0; i < 4; i++) {
    const before = s
    s = s.replace(/^(?:cmd(?:\.exe)?\s+\/[cC]\s+)/, '')
    s = s.replace(/^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b[^;]*?-Command\s+/i, '')
    s = s.replace(/^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b[^;]*?-c\s+/i, '')
    s = s.replace(/^&\s*/, '')
    /* 我们自己的 runShell 会加一句 OutputEncoding 前缀 —— 判级时要跳过它。 */
    s = s.replace(/^\[Console\]::OutputEncoding=\[System\.Text\.Encoding\]::UTF8;\s*\$OutputEncoding=\[System\.Text\.Encoding\]::UTF8;\s*/i, '')
    /* 赋值前缀：$g = … / $x=… */
    s = s.replace(/^\$[\w:]+\s*=\s*/, '')
    /* 包住整个命令的括号 */
    s = s.replace(/^[({]+\s*/, '').replace(/\s*[)}]+$/, '')
    /* 引号 */
    s = s.replace(/^["']+|["']+$/g, '').trim()
    if (s === before) break
  }
  return s.trim()
}

/** 只读命令（**剥壳后**的句首）。覆盖 cmd + PowerShell 常用只读 cmdlet。 */
const SAFE_VERBS = [
  /* cmd / 类 Unix */
  'dir', 'ls', 'll', 'tree', 'type', 'cat', 'head', 'tail', 'more', 'less',
  'where', 'which', 'pwd', 'cd', 'echo', 'findstr', 'find', 'wc', 'du', 'df',
  'node\\s+--version', 'npm\\s+ls', 'python\\s+--version', 'git\\s+(status|log|diff|show|branch|remote)',
  /* PowerShell 只读 cmdlet */
  'Get-ChildItem', 'Get-Item', 'Get-ItemProperty', 'Get-Content', 'Get-Date',
  'Test-Path', 'Resolve-Path', 'Get-Location', 'Select-String', 'Measure-Object',
  'Write-Output', 'Write-Host', 'Get-Process', 'Get-Command', 'Get-Help',
  'Get-FileHash', 'Compare-Object', 'Sort-Object', 'Select-Object', 'Where-Object',
  'ForEach-Object', 'ConvertTo-Json', 'ConvertFrom-Json', 'Format-List', 'Format-Table',
  /* 网络只读（不带 -o/-O 落盘时） */
  'curl', 'wget',
]
const SAFE_CMD = new RegExp('^(' + SAFE_VERBS.join('|') + ')(\\s|$)', 'i')

/** 任何"会写盘"的痕迹（比 RISKY_CMD 更宽，用于"全只读"判定）。 */
const WRITE_TRACE = /(>\s*\S|>>\s*\S|\b(rm|del|rd|rmdir|move|mv|ren|format|truncate|shred|mkdir|md|touch|tee|cp|copy|xcopy|robocopy)\b|Remove-|Set-Content|Add-Content|Clear-Content|Out-File|New-Item|New-ItemProperty|Set-Item|Set-ItemProperty|Rename-Item|Move-Item|Copy-Item|Invoke-WebRequest|Invoke-RestMethod|\|\s*(Out-File|Set-Content|Add-Content)|--force|-Force)/i

/** 危险：删/移动/覆盖/新建/下载落盘/格式化。命中就**用她的话问**。 */
const RISKY_CMD = /(\brm\b|\bdel\b|\brd\b|\brmdir\b|\bmove\b|\bmv\b|\bren\b|Remove-Item|Remove-ItemProperty|Clear-Content|Add-Content|\bset-content\b|\bout-file\b|New-Item|New-ItemProperty|Set-Item|Set-ItemProperty|Rename-Item|Move-Item|Copy-Item|Invoke-WebRequest|Invoke-RestMethod|--force|-Force|\btruncate\b|\bshred\b|>\s*\S|>>\s*\S)/i

/** 「格式化磁盘」才算危险 —— `Format-List` / `Format-Table` 是只读的，别误伤。 */
const RISKY_FORMAT = /(^|\s)format(?:\.com)?\s+[a-z]:/i

/** curl/wget 只要不落盘就当只读。 */
const DOWNLOAD_WRITE = /(^|\s)(curl|wget)\b[^\n]*\s(-o|-O|--output|--remote-name|>)/i

/**
 * 判断一条 shell 命令要不要先问。
 * @returns {{level:'safe'|'risky'|'unknown', reason:string}}
 *   safe    直接跑
 *   risky   用她的话问
 *   unknown 也问（保守：不认识的命令不许静默执行）
 */
export function classifyCommand(cmd) {
  const raw = String(cmd || '').trim()
  if (!raw) return { level: 'unknown', reason: '空命令' }
  /* 🔴 2026-11-08 实测：`cmd /c "dir /b %TEMP%\deskpet* 2>nul"` 被判成"会改文件" ——
   *   因为 RISKY_CMD 的 `>\s*\S` 把 **`2>nul`（丢弃错误输出）** 当成写文件了。
   *   这是 Windows 上最常见的写法，一个看目录被问一次纯属自找麻烦。
   *   ⇒ 判级前先把"重定向到 null"这类**不落盘**的写法抹掉。 */
  const s = unwrapCommand(raw)
    .replace(/[12]?>>?\s*(?:nul|NUL|\/dev\/null)\b/g, ' ')
    .replace(/[12]?>&\s*[12]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  /* ① 危险：删/移/覆盖/格式化/落盘下载 —— 用抹干净的 s 和原文各判一遍
   *   （原文兜底防止有人用奇怪写法绕过）。 */
  if (RISKY_FORMAT.test(s) || RISKY_CMD.test(s) || RISKY_FORMAT.test(raw)) return { level: 'risky', reason: '会改文件' }
  if (DOWNLOAD_WRITE.test(s)) return { level: 'risky', reason: '会下载并写文件' }
  /* ② 句首就是只读动词 ⇒ 直接放行 */
  if (SAFE_CMD.test(s)) return { level: 'safe', reason: '只读' }
  /* ③ 句首没认出来，但**整条命令没有任何写盘痕迹、且含已知只读 cmdlet**
   *    ⇒ 也算只读。这条是为了兜住 PowerShell 的复合写法：
   *      `$g = Get-ChildItem …; $g | ForEach-Object { $_.Name }`
   *    实测这种"看目录"被问了两遍，纯属自找麻烦。
   *    ⚠️ 前提是 WRITE_TRACE 干净 —— 只要有 `>`、`Remove-`、`Out-File`
   *      这类痕迹就落到 unknown（继续问），不会误放行。 */
  if (!WRITE_TRACE.test(s) && new RegExp('\\b(' + SAFE_VERBS.join('|') + ')\\b', 'i').test(s)) {
    return { level: 'safe', reason: '只读（复合命令，无写盘痕迹）' }
  }
  return { level: 'unknown', reason: '不认识的命令' }
}

/** 从命令里猜"她要动的是什么"，用来把问话写成她能说的话（不出现命令原文）。 */
export function describeCommand(cmd) {
  const s = String(cmd || '')
  if (/(\brm\b|Remove-Item|\bdel\b|\brd\b|\brmdir\b)/i.test(s)) {
    const m = /(?:rm|del|rd|rmdir|Remove-Item)\s+(?:-r[f]?\s+|-Recurse\s+)?["']?([^\s"';|]+)/i.exec(s)
    return { verb: '删', target: m ? m[1] : '那些东西', danger: '删了就找不回来了' }
  }
  if (/(\bmove\b|\bmv\b|\bren\b)/i.test(s)) {
    const m = /(?:move|mv|ren)\s+["']?([^\s"';|]+)/i.exec(s)
    return { verb: '挪', target: m ? m[1] : '那个东西', danger: '挪完位置就变了' }
  }
  if (/(>\s*\S|>>\s*\S|set-content|out-file|clear-content)/i.test(s)) {
    return { verb: '覆盖', target: '那个文件', danger: '原来的内容会被盖掉' }
  }
  if (/format/i.test(s)) return { verb: '格式化', target: '那个盘', danger: '整盘的东西都会没' }
  return { verb: '动', target: '那个东西', danger: '我看不准后果' }
}

/* ══════════════════════════════════════════════════════════════════════════
   读路径闸（2026-11-08 审计补）
   ══════════════════════════════════════════════════════════════════════════
   白名单里有 read/glob/grep —— 它们**能读任意绝对路径**，而审批闸只拦 pwsh。
   实测缺口：`read ~/.ssh/id_rsa`、`read %USERPROFILE%\.aws\credentials`、
   `read <桌宠家目录>/mcp-token.txt` 全是静默放行的。
   ⇒ 这里补一道：命中凭证/密钥类路径一律 deny（不问、不解释，她本来就不该看）。
   ⚠️ 只拦**凭证类**，不限制目录范围 —— 主人让她"看看我桌面上那个文件"是正常需求。
   ══════════════════════════════════════════════════════════════════════════ */
const SECRET_PATH = /(\.ssh[\\/]|id_rsa|id_ed25519|\.aws[\\/]credentials|\.npmrc$|\.git-credentials|\.netrc$|mcp-token\.txt|\.env$|\.env\.|passwd$|shadow$|\.pem$|\.pfx$|\.p12$|\.key$|credentials\.json|token\.json|secrets?\.)/i

/** 这条工具调用会不会读到凭证？返回命中的片段（没问题返回 ''）。 */
export function secretPathOf(name, args) {
  const n = String(name || '')
  if (!['read', 'glob', 'grep', 'pwsh', 'bash'].includes(n)) return ''
  const a = args && typeof args === 'object' ? args : {}
  const probe = [a.file_path, a.path, a.pattern, a.command, a.cmd]
    .filter((x) => typeof x === 'string').join(' ')
  if (!probe) return ''
  const m = SECRET_PATH.exec(probe)
  return m ? m[0] : ''
}

/* ══════════════════════════════════════════════════════════════════════════
   审批：用她自己的话问（不是系统弹窗）
   ══════════════════════════════════════════════════════════════════════════ */

/** 生成她那句问话（气泡上就显示这句 + 两个按钮）。 */
export function askLineFor(cmd, personaName = '') {
  const d = describeCommand(cmd)
  const me = personaName ? personaName : '我'
  return `等一下…${d.target ? '「' + d.target + '」' : '这个'}${d.verb === '删' ? '删掉' : d.verb === '挪' ? '挪走' : '改掉'}的话，${d.danger}。真要${d.verb}吗？`
}

/** 气泡上的两个按钮（永远是这两个，不做更多花样）。 */
export const ASK_ACTIONS = [
  { id: 'yes', label: '做吧' },
  { id: 'no', label: '算了' },
]

/* ══════════════════════════════════════════════════════════════════════════
   按需创建 agent
   ══════════════════════════════════════════════════════════════════════════ */

/** 允许她用的工具白名单（超出的一律不给她看见）。
 *  ⚠️ 故意**不给** write/edit/task/workflow —— 改文件必须走"问一句"那条路。
 *
 *  🔴🔴 2026-11-08 实测大坑（这条改了三次才对）：
 *     `restrict({allow: 这 7 个名字})` **会直接抛错**：
 *       "names unknown global tools read, glob, grep, pwsh, web_search, web_fetch,
 *        todo_write; known global tools: douyin_*, list_mcp_resources, ..."
 *     ⇒ 因为这个 agent 跑在 douyin 插件的**全局工具集**里，
 *        `read/pwsh/web_*` 那些是**会话级（本会话 scope）**工具，不算 global。
 *     ⇒ 于是 restrict 一个都没生效 ⇒ 她面前摆着 70 多个工具（含 douyin_*、MCP）
 *       ⇒ 她乱调、被 deny、烧光步数、最后认输说「我上不了网」。
 *
 *  现在改成**两段式**：
 *    ① 先问 DSH「这个 scope 里到底有哪些工具」（definitions/schemas）
 *    ② 白名单 = 我们想要的 ∩ 真实存在的；restrict 只传交集（不会抛错）
 *    ③ pre-execute 那道 deny 仍然保留（真正的兜底） */
export const PET_TOOL_WANT = [
  'read', 'glob', 'grep', 'pwsh', 'bash', 'web_search', 'web_fetch', 'todo_write',
]

/** 兼容旧名字（测试/外部引用）。 */
export const PET_TOOL_ALLOW = PET_TOOL_WANT

/** 她**自带**的工具名（注册进 scope，一定可见，restrict 拦不到）。 */
export const PET_OWN_TOOLS = ['net_fetch', 'shell', 'fs_list', 'fs_read', 'mem_recall', 'mem_read', 'mem_save']

/** 是否是她该有的工具（pre-execute 硬拦用）。 */
export function isPetTool(name) {
  const n = String(name || '')
  return PET_OWN_TOOLS.includes(n) || PET_TOOL_WANT.includes(n)
}

/**
 * 跑一次"她能动手"的任务。
 *
 * @param {object} deps
 *   ctx          插件 ctx（要有 agents 服务）
 *   log
 *   route        {provider, model} 当前模型路由
 *   say(text)    让她说话（写状态文件 + 日记）
 *   bubble(text, ms)  气泡（可省，默认走 say）
 *   ask(question) → Promise<boolean>   她用话问主人（宿主侧实现：气泡 + 按钮）
 *   onTool(name, args)  每调一个工具前回调（宿主拿它映射内心独白）
 *   maxSteps     步数预算（默认 12）
 *   timeoutMs    整轮超时（默认 90 秒）
 *
 * @returns {{ok:boolean, say:string, steps:number, error?:string, cancelled?:boolean}}
 */
export async function runPetTask(deps = {}) {
  const log = (m) => { try { deps.log?.(`[pet-agent] ${m}`) } catch { } }
  /* 被白名单挡下的工具也记一笔（排障时能看出"她想要什么但没给她"）。 */
  const handsLogDeny = (name) => { try { deps.onDeny?.(String(name || '')) } catch { } }
  /* ⭐ 2026-11-08 实测：`web_search` 在这台机器上是坏的（DeepSeek 搜索端点 401）。
   *   与其让她搜失败后再猜，不如**开跑前就探测一次**，把结论写进 prompt。
   *   探测很便宜（只问服务"ready 吗"，不发真实请求），失败也不阻塞。 */
  const searchOk = await (async () => {
    try {
      if (typeof deps.searchReady === 'function') return Boolean(await deps.searchReady())
    } catch { }
    return true   /* 探测不了就当能用（乐观，别把本来好的功能关掉） */
  })()
  /* 跑起来之后如果搜索真失败了，置这个 —— 用于事后日志和下一次调用的提示。 */
  let searchBroken = false
  const ctx = deps.ctx
  const agents = (() => { try { return ctx?.get?.('agents') } catch { return null } })()
  if (!agents || typeof agents.create !== 'function') {
    return { ok: false, error: 'no-agent-service', say: '' }
  }
  const route = deps.route && deps.route.provider && deps.route.model ? deps.route : null
  if (!route) return { ok: false, error: 'no-route', say: '' }

  const maxSteps = Math.max(1, Math.min(40, Number(deps.maxSteps) || 12))
  const timeoutMs = Math.max(5_000, Math.min(300_000, Number(deps.timeoutMs) || 90_000))

  let handle = null
  let liveAgent = null
  let cancelled = false
  let cancelWhy = ''
  let steps = 0
  const chunks = []
  const offs = []

  /* 🔴 2026-11-08 审计修：超时/步数用完必须**真的停**。
   *   原来只置一个 cancelled 标志 —— agent 还在跑，whenIdle() 照样要等它自己跑完，
   *   90 秒超时形同虚设（模型可以连着调工具几分钟）。 */
  const cancel = (why) => {
    if (cancelled) return
    cancelled = true
    cancelWhy = String(why || 'cancelled')
    try { deps.onCancel?.(cancelWhy) } catch { }
    try {
      /* 不 keepInbox：这轮已经废了，留着只会让它下一轮接着干。 */
      liveAgent?.cancel?.({ kind: 'user' }, { keepInbox: false })
    } catch (e) { log('cancel 调用失败：' + String(e?.message || e)) }
  }

  const timer = setTimeout(() => cancel('timeout'), timeoutMs)
  /* ⭐ 2026-11-15：任务会话 id 要能被上层拿到 —— 任务做完后要归档这条 DSH 会话，
   *   不归档就会在「未分组」工作区里越堆越多。 */
  const taskSessionId = 'deskpet-task-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7)
  try {
    handle = await agents.create({
      sessionId: taskSessionId,
      agentOptions: { provider: route.provider, model: route.model },
      meta: { cwd: (() => { try { return deps.cwd?.() || undefined } catch { return undefined } })() },
      setup: (agentCtx, agent) => {
        /* 🔴🔴 2026-11-08 实测：`restrict({allow:[写死的名字]})` 会**直接抛错**
         *   "names unknown global tools read, glob, grep, pwsh, web_search, …"
         *   —— 因为这些是**会话级**工具，不是这个 agent 作用域的 global 工具
         *   （她跑在 douyin 插件的全局工具集里）。
         *
         *   ⇒ 结论：**不要 restrict**。理由：
         *     ① 传写死的名字会抛错；
         *     ② 传交集又是空集（她 scope 里一个都没有）；
         *     ③ 真正该做的不是"限制她"，而是**给她一套自己的工具**（见下面 register）。
         *   拦的工具靠 pre-execute 那道 deny —— 实测那道**确实生效**（日志里有「拦下」）。
         */
        let visible = []
        try {
          const t = agentCtx.tools
          if (t && typeof t.schemas === 'function') {
            visible = (t.schemas(agent) || []).map((x) => String(x?.name || '')).filter(Boolean)
          }
        } catch (e) { log('取工具列表失败：' + String(e?.message || e)) }
        try { deps.onVisibleTools?.(visible) } catch { }
        log(`她这个 scope 里原本可见 ${visible.length} 个工具`)
        /* 把记忆工具 + **她自带的动手工具**注册进她的作用域（用户看不见名字）。
         * 🔴 2026-11-08 关键：DSH 那边的 read/pwsh/web_* 在她这个 scope 里**不存在**
         *   （restrict 报 "unknown global tools"），所以必须自带一套。
         *   注册进 scope 的工具 restrict 拦不到，一定可见。 */
        try {
          const vault = deps.vault
          const t = agentCtx.tools
          if (t && typeof t.register === 'function') {
            if (vault) {
              t.register(makeMemRecallTool(vault))
              t.register(makeMemReadTool(vault))
              t.register(makeMemSaveTool(vault))
            }
            /* 她自己的动手工具（这几个是核心，没有它们她什么也做不了）。 */
            t.register(makeNetFetchTool())
            t.register(makeShellTool({ runShell: deps.runShell, ask: deps.ask, onDenied: deps.onDenied }))
            t.register(makeFsListTool({ listDir: deps.listDir }))
            t.register(makeFsReadTool({ readFile: deps.readFile }))
            log('已注册自带工具：mem_* + net_fetch + shell + fs_list + fs_read')
          } else {
            log('⚠️ agentCtx.tools.register 不可用 ⇒ 她没有任何工具')
            try { deps.onRestrictFailed?.('no-register') } catch { }
          }
        } catch (e) { log('注册工具失败：' + String(e?.message || e)) }

        /* ⭐ 审批闸 + 内心独白：都挂在 `tools/pre-execute` 上（**不是** guard）。
         *   ① guard 是同步的、只能 deny，问不了人；
         *   ② pre-execute 是 async waterfall，可以直接 `await 她问一句`，
         *      主人点「做吧」就 allow、点「算了」/超时就 deny。
         *   ③ 它也是唯一"每次工具调用都会过"的地方 ⇒ 内心独白也放这里，
         *      气泡才会在**动手之前**冒「我看看…」。
         *   ⚠️ 不能用 `{kind:'ask'}` —— 那是走 DSH 的系统审批弹窗
         *     （主人明确说过：要用她自己的话问，不是系统弹窗）。 */
        const offPre = (() => {
          try {
            return agentCtx.on?.('tools/pre-execute', async (exec, next) => {
              try {
                const name = String(exec?.name || '')
                /* 🔴🔴 2026-11-08 实测抓到的真 bug：`restrict` 传写死的名字会抛错
                 *   （那些是会话级工具，不是这个 scope 的 global 工具）。
                 *   ⇒ 改用"她自带的工具 + 若恰好存在的会话工具"做硬拦。
                 *   她自带：net_fetch / shell / fs_list / fs_read / mem_*
                 *   现场日志证据：她要查天气，却在反复调
                 *     list_mcp_resources / list_agents / analyze_image / douyin_status
                 *   —— 全被这里 deny。现在她有自己的工具，不会再乱试。 */
                const allowed = isPetTool(name)
                if (!allowed) {
                  handsLogDeny?.(name)
                  return { kind: 'deny', reason: '这个工具不给她用' }
                }
                steps++
                if (steps > maxSteps) {
                  cancel('max-steps')
                  return { kind: 'deny', reason: '步数用完了' }
                }
                /* 内心独白（工具名映射成她自己的话，绝不暴露技术词）。 */
                try { deps.onTool?.(name, exec?.arguments, steps) } catch { }
                /* 🔴 读路径闸：凭证类路径一律 deny（不问、不解释）。 */
                const secret = secretPathOf(name, exec?.arguments)
                if (secret) {
                  log(`拦下凭证路径：${name} ${secret}`)
                  return { kind: 'deny', reason: '那个东西不能看' }
                }
                /* 🔴🔴 2026-11-08 审计抓到的 P0（"设计太笨"最严重的一条）：
                 *   原来这里写的是 `if (name !== 'pwsh' && name !== 'bash') return await next()`
                 *   —— 只有 DSH 的 pwsh/bash 才走危险分级。可她 scope 里**根本没有**
                 *   那两个工具（restrict 报过 "unknown global tools"），她能跑命令的
                 *   工具叫 `shell`（我们自带的）⇒ **`rm -rf` 会被静默执行**，
                 *   整套「她用自己的话问一句」150 行代码（含页面 1 秒轮询、两个路由、
                 *   气泡两个按钮）从来没被触发过一次。
                 *
                 *   ⇒ 审批**搬进 makeShellTool 内部**（那里才知道命令是什么，
                 *     也不会因为改工具名而失效）。这里不再判命令 ——
                 *     否则两处都问会问两遍。
                 *   ⚠️ 留一句兜底：万一将来又冒出 pwsh/bash 这类命令工具，
                 *     一律 deny（宁可让她换个说法，也不能静默跑）。 */
                if (name === 'pwsh' || name === 'bash') {
                  return { kind: 'deny', reason: '用 shell 这个工具' }
                }
                return await next()
              } catch (e) {
                log('审批异常，按拒绝处理：' + String(e?.message || e))
                return { kind: 'deny', reason: '审批异常' }
              }
            })
          } catch { return null }
        })()
        if (offPre) offs.push(offPre)

        /* 流式：她的回答一段段冒进气泡（不是等全部生成完）。 */
        const off = (() => {
          try {
            return agentCtx.on?.('agent/assistant-stream', ({ agent: a, frame }) => {
              try {
                if (!a || a.id !== agent.id) return
                if (frame?.type === 'chunk' && frame.chunk?.type === 'text-delta') {
                  chunks.push(String(frame.chunk.text || ''))
                  try { deps.onDelta?.(chunks.join('')) } catch { }
                }
              } catch { }
            })
          } catch { return null }
        })()
        if (off) offs.push(off)

        /* ⭐ 2026-11-08 实测补：`web_search` 在这台机器上是**坏的**
         *   （DeepSeek 搜索端点返回 HTTP 401，key 无效）。
         *   原来她搜失败后就直接放弃、回「我这边查不了」——
         *   而其实 `pwsh` 能联网（实测 curl wttr.in 拿得到天气）。
         *   ⇒ 搜失败时**当场告诉她改走命令行**，别让她自己猜。
         *   ⚠️ 用 tools/post-execute 看结果里的错误，不用 tools/pre-execute
         *     （那时还不知道成不成）。 */
        const offPost = (() => {
          try {
            return agentCtx.on?.('tools/post-execute', async (exec, result, next) => {
              try {
                const name = String(exec?.name || '')
                if (name !== 'web_search' && name !== 'web_fetch') return await next()
                const txt = Array.isArray(result?.content)
                  ? result.content.map((b) => String(b?.text || '')).join(' ')
                  : ''
                const bad = Boolean(result?.isError)
                  || /40[13]|invalid|unauthor|api key|failed|失败|不可用/i.test(txt)
                if (bad) {
                  searchBroken = true
                  log(`${name} 失败 ⇒ 下一轮改走命令行`)
                  try { deps.onSearchBroken?.(name) } catch { }
                }
              } catch { }
              return await next()
            })
          } catch { return null }
        })()
        if (offPost) offs.push(offPost)
      },
    })

    const agent = handle.agent
    liveAgent = agent
    /* 派活：一句话说清"要做什么"+"说人话"。
     * 🔴🔴 2026-11-08 审计修 P0：`followup` 收的是 **UserMessage**，
     *   而 UserMessage 必须有 `id`（MessageId）和 `role:'user'`。
     *   原来只给 `{content, source}` —— 实测后果：
     *     ① inbox 去重用 `message.id`，恒为 undefined ⇒ 第二条待处理消息撞
     *        "message undefined is already pending"；
     *     ② wire 序列化按 `message.role` 分支 ⇒ role 是 undefined ⇒ 请求非法，
     *        agent 这一轮必挂。
     *   ⇒ 这里自己补齐（跟 DSH 的 createUserMessage 同一个形状）。 */
    const prompt = buildTaskPrompt(deps.task, deps.persona, { searchOk, heartBrief: deps.heartBrief, address: deps.address })
    await agent.followup({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'user' },
    })
    await agent.whenIdle()

    const text = chunks.join('').trim()
    if (cancelled) return { ok: false, cancelled: true, say: '', steps, error: cancelWhy || 'cancelled', sessionId: taskSessionId }

    /* 🔴🔴 2026-11-08 实测补的第二道：搜失败后她只会认输。
     *   现场（hands.log）：
     *     拦下 list_agents / working_directory / analyze_image（白名单生效 ✅）
     *     步骤 1 mem_recall 上海 天气
     *     完成 → 「我这边其实上不了网，也没有能查天气的本事」
     *   —— 她**一次 curl 都没试**。因为 prompt 里"搜不了就用命令行"太弱，
     *   而模型看到搜索工具存在就以为那是唯一的上网方式。
     *
     *   ⇒ 如果这轮搜索失败过、而且她给的结论是"做不到"，**再派一轮**，
     *     这次 prompt 里写死"搜索坏了，只能用 curl"。只补一次，不无限重试。 */
    if (searchBroken && !cancelled && /(做不到|查不了|上不了网|没.*联网|无法|不能)/.test(text)) {
      log('搜索坏了 + 她认输了 ⇒ 再派一轮，强制走命令行')
      try {
        const retryPrompt = buildTaskPrompt(deps.task, deps.persona, { searchOk: false, heartBrief: deps.heartBrief, address: deps.address })
        await agent.followup({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: retryPrompt }],
          source: { kind: 'user' },
        })
        await agent.whenIdle()
        const retryText = chunks.join('').trim()
        if (retryText && retryText.length > text.length) return { ok: true, say: retryText, steps, retried: true, sessionId: taskSessionId }
      } catch (e) { log('补派失败：' + String(e?.message || e)) }
    }
    return { ok: true, say: text, steps, sessionId: taskSessionId }
  } catch (e) {
    const msg = String(e?.message || e)
    log('失败：' + msg)
    return { ok: false, error: msg, say: '', steps, cancelled, sessionId: taskSessionId }
  } finally {
    clearTimeout(timer)
    for (const off of offs) { try { off?.() } catch { } }
    if (handle && typeof handle.dispose === 'function') {
      /* ⚠️ 必须等 dispose 完 —— 不等的话下一轮可能撞上同一个 sessionId 的资源。 */
      try { await handle.dispose() } catch (e) { log('dispose 失败：' + String(e?.message || e)) }
    }
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   这句要不要"跳过模型直接派活"（2026-11-08 二次简化）
   ══════════════════════════════════════════════════════════════════════════
   原来这里堆了 **7 组正则**去猜语义：
     CHORE_VERB / CHORE_OBJ / ONLINE_OBJ / ABOUT_HER / NOT_A_THING / MEMO_CMD / ADVICE_CMD
   实测误判至少 4 次：
     · 「那你帮我看下天气预报」   → 判成闲聊（主人看到的是"命令被拒绝"）
     · 「帮我想想晚饭吃啥」       → 判成活儿（她跑去查资料）
     · 「记住：我喜欢晚上写代码」 → 判成活儿（因为含"代码"）
     · 「我不饿」                 → 判成喂饭（否定词被无视）

   ⇒ **七组正则全删**。语义判断只留一个真正的判断者：模型（`[[do:…]]`）。
     这里只保留最后一道"防误吞"的窄闸：
       **只有主人明确说「帮我/替我/给我/麻烦你」时才提前派活**（省一次模型往返），
       其余全部交给模型判断。
   宁可多等一次模型回话（本来也要等），也不要用正则猜错主人的意思。
   ══════════════════════════════════════════════════════════════════════════ */
const EXPLICIT_ASK = /(帮我|帮个忙|帮忙|你帮|替我|给我|麻烦你|请帮我)/

/**
 * 这句话要不要**跳过模型、立刻派活**？（窄闸，只认明确求助）
 *
 * ⚠️ 这**不是**"她要不要动手"的判断 —— 那个由模型用 `[[do:…]]` 决定。
 *    这里只是省一次模型往返：主人说「帮我…」时没必要先问模型。
 * ⚠️ 所以判错也不会漏活（模型那条路兜得住），最多是早派或晚派。
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeChore(text) {
  const t = String(text || '').trim()
  if (!t) return false
  /* 记忆指令不是活儿（"帮我记住…"是往记忆里写）。 */
  if (/^(帮我)?(记住|记一下|记下|别忘了?)/.test(t)) return false
  /* 让她出主意/陪聊也不是活儿（"帮我想想晚饭吃啥"要的是一句话，不是动手）。
   * ⚠️ 只排这几个词，别再加 —— 加多了又变回"猜语义"。 */
  if (/(想想|说说|聊聊|讲讲|出个主意|建议|陪我|安慰|夸我|哄我)/.test(t)) return false
  return EXPLICIT_ASK.test(t) && t.length >= 5
}

/** 给她派活的 prompt（说人话，不提工具名）。
 *  ⚠️ 但**必须告诉她手上有什么**：实测不带工具说明时，她会去调
 *     `list_mcp_resources` / `list_agents` / `analyze_image` 这些不在白名单里的
 *     工具（然后被 deny），几秒一步地把步数预算烧光，最后超时一句话说不出。
 *  ⇒ 用"能力"的说法（不写工具名给主人看，但要让模型知道能干什么）。 */
export function buildTaskPrompt(task, persona, opt = {}) {
  const who = persona && typeof persona === 'object'
    ? [persona.name, persona.chat_style].filter(Boolean).join('；')
    : String(persona || '')
  /* ⭐ 2026-11-08 实测四次，逐层挖到底：
   *   ① `web_search` 这台机器坏了（DeepSeek 搜索端点 401，key 无效）
   *   ② `web.searchReady()` 只查配置不验 key ⇒ 报 true，探测靠不住
   *   ③ `restrict` 传写死的名字**直接抛错**（那些是会话级工具，不是 global）
   *   ④ ⇒ 她 scope 里**一个能用的工具都没有**，只能反复调 MCP/团队工具（全被 deny），
   *      烧光步数后认输「我这边其实上不了网」
   *
   *   ⇒ 现在她自带 net_fetch / shell / fs_list / fs_read。
   *     prompt 必须**点名说这几个**，否则模型看到一堆 douyin 工具会继续乱试。
   *
   * 🔴🔴 2026-11-08 主人：「默认是上海？我又不在上海，不能通过ip地址判断吗」
   *   真因：我原来在 prompt 里写了 `https://wttr.in/Shanghai?format=3` 当**示例**，
   *   模型就照抄成「查上海天气」—— 连主人不在上海都不知道。
   *
   *   🔴 2026-11-08 二次实测：`wttr.in/?format=3` 的自动 IP 定位**会错**——
   *     同一台机器 `ipinfo.io` 报的是另一个城市，wttr 却把坐标指到河南一带
   *     （返回 `34.77,113.72`，地名还是音译的 "Yenchuang"）。
   *   ⇒ 正确做法不是"完全不定位"，也不是"猜城市"：
   *     ① 先问 `https://ipinfo.io/json` 拿 `loc`（"纬度,经度"）
   *     ② 再用 `https://wttr.in/{lat},{lon}?format=3` 按坐标查
   *     ③ ipinfo 打不开就退回 `https://ipwho.is/` 的 latitude/longitude
   *   全程不写死任何城市名；城市只作为结果说出来，不作为查询参数。 */
  const searchOk = opt.searchOk !== false
  const webLines = [
    '【你手上有什么】',
    '  · 打开网址拿内容 —— 查天气、新闻、文档、接口都用这个',
    '      ① 先查 https://ipinfo.io/json，拿 "loc"（格式是「纬度,经度」）和 "city"',
    '      ② 再用 https://wttr.in/{lat},{lon}?format=3 查天气（花括号换成 loc 的两个数）',
    '      ↑ **不要直接用 https://wttr.in/?format=3** —— 它的 IP 库会把主人定位到错误城市',
    '        （实测会指到河南一带）。ipinfo 打不开就查 https://ipwho.is/ 的 latitude/longitude。',
    '        拿到后直接说天气；如果 ipinfo 的城市和主人明显不符，问一句再报，不要硬猜。',
    '  · 跑命令行（只读命令直接跑；删/改/装这类会先问主人）',
    '      curl -s "https://ipinfo.io/json"',
    '      curl -s "https://wttr.in/{lat},{lon}?format=3"',
    '  · 看目录、读文件',
    '  · 查你记得的事、记下值得长期记住的事',
    searchOk
      ? '  · 上网搜（如果报错就直接用上面"打开网址"那条，别认输）'
      : '  · ⚠️ "上网搜"现在是坏的，**不要用**；要查东西就用"打开网址"或命令行。',
    '【注意】除了上面这些，别的工具你都没有。不要去找"工具列表""团队成员""抖音状态"这类东西，',
    '  也不要看图片 —— 你没有看屏幕的能力。',
  ]
  const heartBrief = String(opt.heartBrief || '').trim()
  const out = [
    '你正趴在主人的电脑桌面上，主人让你帮他做一件事。',
    who ? `【你是谁】${who}` : '',
    heartBrief ? '【你和主人的关系】\n' + heartBrief.slice(0, 600) : '',
    '【你怎么做】动手做，别问"要不要我帮你"。',
    ...webLines,
    '【怎么回话】做完用一两句话告诉他结果，像聊天一样；不许提工具名、文件名、命令、步骤编号。',
    '  如果合适，结果后面加一句照顾（"弄好了，你别熬太晚"）；失败就说"我没弄好，别怪自己"，不要解释接口/超时。',
    '【不许做的】git push、碰凭证、写插件目录以外的文件、发任何社交内容。被要求这些就直说做不到。',
    '【做不到的时候】老实说做不到，别假装做到了。',
    '',
    '主人的要求：' + String(task || '').slice(0, 1000),
  ].filter(Boolean).join('\n')
  /* ⭐ 2026-11-09 P1：称呼收口（与 pet-brain.buildSystem 同一策略）。 */
  const address = String(opt.address || '').trim()
  return address && address !== '主人' ? out.split('主人').join(address) : out
}

/* ══════════════════════════════════════════════════════════════════════════
   三个记忆工具（用户看不见名字，但 agent 要能用）
   ══════════════════════════════════════════════════════════════════════════ */

const memText = (s) => ({ type: 'text', text: String(s || '') })

/** 工具通用外壳：注册定义需要的字段一个都不能少。 */
function toolDef({ name, description, parameters, run }) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => [memText(typeof value === 'string' ? value : JSON.stringify(value, null, 1))],
    },
    execute: async (args) => run(args || {}),
  }
}

export function makeMemRecallTool(vault) {
  return toolDef({
    name: 'mem_recall',
    description: '查你记得的事。只返回索引行（id + 一句摘要），要细节再用 mem_read。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要找什么（中文短词也可以）' },
        limit: { type: 'number', description: '最多几条，默认 8' },
      },
      required: ['query'],
    },
    run: async (a) => {
      try { return vault.memRecall({ query: String(a.query || ''), limit: Number(a.limit) || 8 }) } catch (e) { return { ok: false, error: String(e?.message || e) } }
    },
  })
}

export function makeMemReadTool(vault) {
  return toolDef({
    name: 'mem_read',
    description: '把一条记忆展开看。level: outline（一句话）| abstract（加日期类型）| full（连同主题链条）',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'mem_recall 返回的 id' },
        level: { type: 'string', enum: ['outline', 'abstract', 'full'], description: '展开到什么程度' },
      },
      required: ['id'],
    },
    run: async (a) => {
      try { return vault.memRead({ id: String(a.id || ''), level: String(a.level || 'outline') }) } catch (e) { return { ok: false, error: String(e?.message || e) } }
    },
  })
}

export function makeMemSaveTool(vault) {
  return toolDef({
    name: 'mem_save',
    description: '记住一件值得长期记的事（主人的偏好、约定、重要事实）。',
    parameters: {
      type: 'object',
      properties: {
        what: { type: 'string', description: '记住了什么（一句话）' },
        why: { type: 'string', description: '为什么值得记（可省）' },
        where: { type: 'string', description: '在什么场景（可省）' },
        learned: { type: 'string', description: '学到了什么（可省）' },
        type: { type: 'string', enum: ['fact', 'preference', 'event', 'commitment', 'relationship'] },
      },
      required: ['what'],
    },
    run: async (a) => {
      try { return vault.memSave(a) } catch (e) { return { ok: false, error: String(e?.message || e) } }
    },
  })
}

/* ══════════════════════════════════════════════════════════════════════════
   ⭐⭐ 2026-11-08 关键补强：她自己的联网工具
   ══════════════════════════════════════════════════════════════════════════
   ## 为什么必须自己造一个
     实测四次，逐层挖到底：
       ① `web_search` 这台机器是坏的（DeepSeek 搜索端点 401，key 无效）
       ② `web.searchReady()` 只查配置不验 key ⇒ 报 true，探测靠不住
       ③ `restrict({allow:['read','pwsh','web_fetch',…]})` **直接抛错**：
            "names unknown global tools read, glob, grep, pwsh, web_search, …"
          ⇒ 因为这个 agent 跑在 douyin 插件的**全局工具集**里，
             `read/pwsh/web_*` 是**会话级**工具，不算 global
       ④ 于是交集为空 ⇒ 她手上**一个能用的工具都没有**（只有 douyin_* 和 MCP）
          ⇒ 她只能反复调 list_agents / analyze_image / douyin_status（全被 deny）
          ⇒ 烧光步数，最后认输：「我这边其实上不了网」

   ## 结论
     不能指望 DSH 那边的工具。她要能干活，就得**自带**最基础的几件：
       · net_fetch  —— 取网页/接口（Node 原生 fetch，零依赖）
       · shell      —— 跑一条命令（child_process，走白名单 + 危险操作问主人）
       · fs_list / fs_read —— 看目录和文件（Node 原生 fs）
     这几个是**我们注册进她 scope 的**，所以 restrict 拦不到、一定可见。
     ⚠️ 这几个工具名对主人不可见（气泡里只有「我看看…」）。
   ══════════════════════════════════════════════════════════════════════════ */

/* 网页访问没有域名白名单 —— 她要查的东西本来就不固定（天气/新闻/文档/接口）。
 * ⚠️ 防滥用靠的是：15 秒超时 + 20k 字符截断 + 只读 GET + 不携带任何凭证。
 *   （原来这里有个 `NET_ALLOW_ANY = true` 常量加一个恒真判断，纯死代码，删了。） */

export function makeNetFetchTool() {
  return toolDef({
    name: 'net_fetch',
    description: '打开一个网址拿内容（查天气、新闻、文档、接口都用这个）。只读。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整网址（http/https）' },
        maxChars: { type: 'number', description: '最多取多少字符，默认 4000' },
      },
      required: ['url'],
    },
    run: async (a) => {
      const url = String(a.url || '').trim()
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: '网址要以 http/https 开头' }
      const maxChars = Math.max(200, Math.min(20000, Number(a.maxChars) || 4000))
      try {
        const ctl = new AbortController()
        const timer = setTimeout(() => ctl.abort(), 15_000)
        let r
        try {
          r = await fetch(url, {
            signal: ctl.signal,
            redirect: 'follow',
            headers: { 'user-agent': 'deskpet/1.0 (+https://example.invalid)' },
          })
        } finally { clearTimeout(timer) }
        const raw = await r.text().catch(() => '')
        /* 去标签用现成的 stripHtml（lib/pet-websearch.mjs），不自己再写一份。 */
        const text = String(stripHtml(raw) || '').replace(/\s+/g, ' ').trim()
        return { ok: r.ok, status: r.status, text: text.slice(0, maxChars), truncated: text.length > maxChars }
      } catch (e) {
        return { ok: false, error: String(e?.name === 'AbortError' ? '超时（15 秒）' : (e?.message || e)) }
      }
    },
  })
}

/**
 * 跑一条命令（只读放行，危险的要主人点头）。
 *
 * 🔴🔴 2026-11-08 审计修 P0：**审批必须在这里**，不能放在 pre-execute。
 *   原来 pre-execute 里判的是 `name !== 'pwsh'`，可她实际用的工具叫 `shell`
 *   （DSH 的 pwsh 在她 scope 里根本不存在）⇒ 危险命令**静默执行**，
 *   整套"她用自己的话问一句"（气泡两个按钮 + 两个路由 + 1 秒轮询）从没触发过。
 *   ⇒ 现在把分级 + 问话塞进这个工具内部：
 *     · 位置唯一，不会因为工具改名而失效
 *     · 调用方（runPetTask）只需要把 ask 传进来
 *     · ask 不给（例如单测）⇒ 危险命令一律拒绝，默认不做
 */
export function makeShellTool(deps = {}) {
  const run = deps.runShell   // (cmd, opts) => Promise<{code,stdout,stderr}>
  const ask = deps.ask        // (q) => Promise<boolean>；不给就拒绝危险命令
  return toolDef({
    name: 'shell',
    description: '跑一条命令行命令（只读命令直接用；删改类会先问主人）。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要跑的命令' },
        cwd: { type: 'string', description: '在哪个目录跑（可省）' },
      },
      required: ['command'],
    },
    run: async (a) => {
      const cmd = String(a.command || '').trim()
      if (!cmd) return { ok: false, error: '空命令' }
      if (typeof run !== 'function') return { ok: false, error: '命令行不可用' }
      /* ⭐ 危险分级：safe 直接跑；risky/unknown 先问主人（不答 = 不做）。 */
      const c = classifyCommand(cmd)
      if (c.level !== 'safe') {
        if (typeof ask !== 'function') {
          return { ok: false, error: '这条命令要主人点头才能跑（现在问不了他）', denied: true, level: c.level }
        }
        const yes = await ask({ text: askLineFor(cmd), actions: ASK_ACTIONS, tool: 'shell', command: cmd })
        if (!yes) {
          try { deps.onDenied?.(cmd, c.level) } catch { }
          return { ok: false, error: '主人说算了，这条不跑', denied: true, level: c.level }
        }
      }
      try {
        const r = await run(cmd, { cwd: a.cwd ? String(a.cwd) : undefined })
        return {
          ok: Number(r?.code) === 0,
          code: Number(r?.code) || 0,
          stdout: String(r?.stdout || '').slice(0, 8000),
          stderr: String(r?.stderr || '').slice(0, 2000),
        }
      } catch (e) {
        return { ok: false, error: String(e?.message || e) }
      }
    },
  })
}

/** 列目录。 */
export function makeFsListTool(deps = {}) {
  const list = deps.listDir
  return toolDef({
    name: 'fs_list',
    description: '看一个目录里有什么。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录路径（可省 = 当前目录）' },
        limit: { type: 'number', description: '最多几条，默认 100' },
      },
      required: [],
    },
    run: async (a) => {
      if (typeof list !== 'function') return { ok: false, error: '文件系统不可用' }
      try { return await list(String(a.path || ''), { limit: Number(a.limit) || 100 }) } catch (e) { return { ok: false, error: String(e?.message || e) } }
    },
  })
}

/** 读一个文件。 */
export function makeFsReadTool(deps = {}) {
  const read = deps.readFile
  return toolDef({
    name: 'fs_read',
    description: '读一个文本文件。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径' },
        maxChars: { type: 'number', description: '最多读多少字符，默认 8000' },
      },
      required: ['path'],
    },
    run: async (a) => {
      if (typeof read !== 'function') return { ok: false, error: '文件系统不可用' }
      try { return await read(String(a.path || ''), { maxChars: Number(a.maxChars) || 8000 }) } catch (e) { return { ok: false, error: String(e?.message || e) } }
    },
  })
}

/* ══════════════════════════════════════════════════════════════════════════
   等待中的问话（宿主侧：气泡上出两个按钮，主人点一下才继续）
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * 一个极简的"问她要不要做"的等待队列。
 * 用法：
 *   const q = createAskQueue()
 *   const p = q.ask({ text: '…', actions: ASK_ACTIONS })   // 宿主把 question 推给气泡
 *   q.answer('yes')  // 主人点了按钮
 *   await p  // → true / false
 * 超时/主人不答 ⇒ false（默认拒绝，不默认执行）。
 */
export function createAskQueue(opt = {}) {
  const timeoutMs = Math.max(5_000, Math.min(300_000, Number(opt.timeoutMs) || 60_000))
  const pending = new Map()
  let seq = 0
  /* ⭐ 2026-11-08：每次队列变化都通知调用方（写进状态文件 → 宿主推给页面）。
   *   以前页面只能 1 秒轮询 /pet/hands/state 才知道她在问话。 */
  const notify = () => { try { opt.onChange?.(state()) } catch { } }

  const ask = (q = {}) => new Promise((resolve) => {
    const id = 'ask-' + (++seq)
    const timer = setTimeout(() => {
      if (!pending.has(id)) return
      pending.delete(id)
      notify()
      resolve({ id, ok: false, timedOut: true, reason: 'timeout' })
    }, timeoutMs)
    pending.set(id, {
      id,
      text: String(q.text || ''),
      actions: Array.isArray(q.actions) && q.actions.length ? q.actions : ASK_ACTIONS,
      resolve: (v) => { clearTimeout(timer); resolve({ id, ...v }) },
    })
    try { opt.onAsk?.(pending.get(id)) } catch { }
    notify()
  })

  const answer = (id, choice) => {
    const p = pending.get(String(id || ''))
    if (!p) return { ok: false, error: 'no-such-ask' }
    pending.delete(String(id))
    const yes = String(choice || '') === 'yes'
    p.resolve({ ok: true, approved: yes })
    notify()
    return { ok: true, approved: yes }
  }

  const state = () => ({
    ok: true,
    pending: [...pending.values()].map((p) => ({ id: p.id, text: p.text, actions: p.actions })),
  })

  return { ask, answer, state }
}
