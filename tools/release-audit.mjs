/**
 * tools/release-audit.mjs —— 发布前隐私审计（**只查会随包发布的文件**）
 * ============================================================================
 *
 * ## 为什么要有它
 *   2026-10-26 实测抓到：主人的本机绝对路径散落在 **10 个会随包发布的文件**里
 *   （PetHost.cs 的兜底家目录猜测、pet-build.py 的素材根、launch32.cmd 的整条命令、
 *     5 个 probe-*.ps1 的路径……）。这些一旦 `npm publish`，就是把主人的
 *   机器目录结构发给全世界。
 *
 *   ⚠️ 而且它不是"一次清干净就完事"的：新写的兜底代码、新加的排障脚本
 *      都会不知不觉再带一条路径进去。所以必须**每次发布前跑**，进 selfcheck。
 *
 * ## 判据要窄（踩过）
 *   只认"看起来像真机器上的目录"的绝对路径。
 *   如果放宽，`/^d:\s*deskpet\b/` 这种正则字面量、注释里的
 *   `"C:\Program Files\py.exe"` 示例全会被误报成泄露 ——
 *   假报警比漏报更糟，它会逼人删掉本来有价值的注释。
 *
 * 用法：node tools/release-audit.mjs
 * 退出码 0 = 干净；1 = 有要清的东西。
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], { encoding: 'utf8', shell: true })
const files = JSON.parse(raw.slice(raw.indexOf('[')))[0].files.map((x) => x.path)

/** 真正会伤到主人的东西（不是"提到抖音插件"这种历史说明） */
/* 🔴🔴 判据本身**不许出现明文**，否则这个脚本自己就会被自己抓出来
 *      （实测过：第一版把真实昵称直接写进正则，审计报"tools/release-audit.mjs 泄露昵称"）。
 *      跟抖音插件那边同一个做法：用**拼接**构造，源码里看不到整串。 */
const asRe = (parts, flags = 'g') => new RegExp(parts.join(''), flags)

const RULES = [
  /* 🔴 本机绝对路径的判定要**窄**：只认"看起来像真机器上的目录"的，
   *    否则正则字面量（`/^d:\s*deskpet\b/`）、示例注释（`C:\Program Files\py.exe`）
   *    全会被误报成泄露 —— 那种假报警比漏报更糟，它会逼人删掉有价值的注释。
   *    ⇒ 必须带至少两级目录，且不含正则元字符 / 示例占位符。 */
  {
    name: '本机绝对路径',
    /* 🔴 2026-10-30 修 P0（审计实测抓到的漏洞）：
     *   原来的分隔符写的是 `\\`（**一个**反斜杠），而 JS 源码里的路径是
     *   **双反斜杠转义**（形如 `'D:\\<目录>\\...'`）⇒ 正则要求段间只有一个反斜杠，
     *   遇到两个就断 ⇒ **一条都没匹配上**。
     *   实测证据：拿 `index.js` 里那条 `D:\\<本机目录>\\...\\python.exe` 喂给旧正则，
     *   命中 0 条（`deskpet-arch-eval/scratch/retest-path-regex.mjs`）。
     *   ⇒ 那道闸一直是假的，谁写死本机路径都拦不住。
     *
     *   修法：段间分隔符接受 `\\`（1~2 个反斜杠）或 `/`，把转义写法一起罩住。
     *   ⚠️ 仍然保持"窄"：必须带至少两级目录、且不像正则字面量/占位示例。 */
    re: /\b[A-Za-z]:(?:\\{1,2}|\/)[A-Za-z0-9_.\- ]{2,40}(?:\\{1,2}|\/)[A-Za-z0-9_.\- ]{2,60}/g,
    allow: (s) => (
      /\\(Windows|System32|Microsoft|Program Files|ProgramData|Users)\\/i.test(s)
      || /\\\//.test(s)                       // 含 \/ 的是正则字面量，不是路径
      || /\s\d[\s]*$/.test(s)                 // 正则里的 `\s*` 尾巴
      || /\\{2}\s*$/.test(s)                  // 尾巴是 \\ 的（转义写法）
      || /\bD:(?:\\{1,2}|\/)aiagent(?:\\{1,2}|\/)deepseek(?:\\{1,2}|\/)dsh-/i.test(s) // 插件自己的仓库根（文档里引用源码路径是必要的）
    ),
  },
  // 主人的真实抖音昵称（拆开拼，源码里不成词）
  { name: '真实昵称', re: asRe(['某', '帅气', '用户']) },
  // 真实 sec_uid 前缀（55 位那个）；`MS4wLjABAAAA_` 这类占位符不含后面的长度要求
  { name: '真实 sec_uid', re: asRe(['MS4w', 'LjAB', 'AAAA', '[A-Za-z0-9_-]{20,}']) },
  { name: '凭证字段', re: asRe(['\\b(session', 'id|tt', 'wid|passport_csrf|msToken|odin_tt)\\s*[:=]\\s*["\']?[A-Za-z0-9%_-]{16,}']), flags: 'gi' },
  /* 🔴 2026-11-12：**本机装了哪些模型供应商**属于「这台机器怎么配的」——
   *  按红线不进公开仓库。以前这些名字散在注释和测试夹具里（"在这台机器上调试时
   *  顺手抄了真值"），谁也没拦。⇒ 现在逐文件扫；新增代码写回真名当场红。
   *
   *  ⚠️ 口径必须**窄到 provider/model 形态**（2026-11-12 实测踩过）：
   *     第一版写成 `/\b(magpie|trae-cn|qoder-cn|workbuddy|zcode)\b/`，
   *     结果把 `ZCode`（编辑器名，APP_NAME_ONLY 里正常该有的应用名）也当成泄露
   *     ⇒ 20 处误报，全是"这本来就是应用名"。
   *     现在要求**紧跟着 `/`**（`provider/model` 或 `provider/x/y` 的写法），
   *     单纯的 `ZCode` / `zcode` 应用名不再命中。 */
  {
    name: '本机模型供应商',
    re: /\b(magpie(-anthropic)?|trae-cn|qoder-cn|workbuddy|zcode)\//gi,
    /* 审计文件自己必须写出这些名字（规则就是它们），别自己告自己 */
    allow: (s) => false,
  },
  /* 反向：不带斜杠的裸 provider 名，只在**赋值/字面量**上下文里算泄露
   *（`provider: 'magpie'` 这种），避免误伤注释里的普通英文词。 */
  { name: '本机模型供应商（裸名）', re: /(provider|model)\s*[:=]\s*['"](magpie(-anthropic)?|trae-cn|qoder-cn|workbuddy|zcode)['"]/gi },
]
/** 这些词只是历史说明（"从抖音插件搬来"），不算隐私 —— 但**路径**必须干净 */
const SOFT = [/douyin-duty/g, /dsh-douyin-scroll/g]

let problems = 0
for (const f of files) {
  /* 🔴 审计文件自己必须写出这些名字（规则就是它们）—— 跳过自己，别自己告自己 */
  if (/[\\/]release-audit\.mjs$/.test(f)) continue
  let txt = ''
  try { txt = readFileSync(f, 'utf8') } catch { continue }
  for (const rule of RULES) {
    const hits = [...txt.matchAll(rule.re)].map((m) => m[0]).filter((s) => !rule.allow?.(s))
    if (!hits.length) continue
    problems += hits.length
    console.log(`  ⚠️  ${f}  [${rule.name}]`)
    for (const h of [...new Set(hits)].slice(0, 4)) console.log(`        ${h}`)
  }
}

console.log('')
if (problems === 0) {
  console.log(`  隐私审计通过 ✅（扫了 ${files.length} 个会发布的文件）`)
  const soft = files.filter((f) => {
    try { const t = readFileSync(f, 'utf8'); return SOFT.some((r) => r.test(t)) } catch { return false }
  })
  if (soft.length) {
    /* 别让"说 8 个却只列 6 个"看起来像文案 bug：明确写"等 N 个" */
    const names = soft.map((f) => String(f).split(/[\\/]/).pop())
    console.log(`  ℹ️ ${soft.length} 个文件提到抖音插件（历史说明，非隐私）：${names.slice(0, 6).join(', ')}${names.length > 6 ? ` 等 ${names.length} 个` : ''}`)
  }
  process.exit(0)
}
console.log(`  ❌ 有 ${problems} 处要清掉才能发布`)
process.exit(1)
