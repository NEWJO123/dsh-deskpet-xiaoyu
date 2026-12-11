// lib/scene.mjs —— L1 场景身份：从"窗口标题"到"我认得这是什么"
// ============================================================================
// 主人 2026-10-30 指令第三阶段：
//   「自动发现当前前台应用」「建立应用指纹和场景身份识别」
//   「新增一种场景时，尽可能只需要新增适配器文件，不要反复修改核心系统」
//
// ## 为什么要有这一层（现在的问题）
//   `lib/pet-companion.mjs` 里的 `classifyScene()` 是 7 条正则，输出
//   `{kind:'video'}` 这种**类别**。但"是个视频"不够用：
//     · B 站和 PotPlayer 都是 video，可一个要读网页、一个要读进度条
//     · 《饥荒》和扫雷都是 game，可一个要读 HUD、一个什么都不用
//   ⇒ 必须再往前一步：给出**场景身份**（appId），而不只是类别。
//
// ## 设计：指纹库 + 两级解析
//   ① 指纹库（默认内置，可用 `data/apps.json` 覆盖/追加，**不用改代码**）
//      每条指纹：{ id, kind, label, proc: 正则, title: 正则, confidence }
//   ② 解析：先按指纹库匹配（置信度高的先），一个都不中才退回旧的 classifyScene
//   ③ 输出 Scene：
//        { key, appId, kind, label, title, proc, confidence, evidence, genreHint }
//      `key` 是**记忆的主键**（跨会话记住"上次看这部片看到哪"就靠它）
//
// ## 铁律
//   · 置信度封顶 0.75（跟 classifyScene 同一个上限，别自己另立一套）
//   · 认不出就是 `other/0.3`，**不许猜**一个 appId 出来
//   · 指纹只吃**窗口标题 + 进程名**（0 token、0 截图），不碰画面
// ============================================================================

import { existsSync, readFileSync } from 'node:fs'
import { classifyScene, HEURISTIC_CONF_CAP, activityForScene } from './pet-companion.mjs?v=8'
import { isGameCandidate } from './pet-game-identity.mjs?v=1'

const capConf = (x) => {
  const n = Number(x)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(HEURISTIC_CONF_CAP, n))
}

/**
 * 内置指纹库。
 * ⚠️ 这里的正则**只匹配标题/进程名**，不要往画面内容上想 —— 那是适配器的事。
 * ⚠️ 顺序无关（按 confidence 降序排），但同一 kind 里越具体的写越高分。
 */
export const DEFAULT_APPS = [
  /* ── 阅读 / 小说 ─────────────────────────────────────────────── */
  /* ⭐ 2026-11-05：浏览器里的阅读页必须比泛浏览器指纹先命中；
   *    置信度 0.7~0.74 高于 web.browser 的 0.55，低于具体视频站 0.7+ 不会抢。 */
  { id: 'reading.qidian', kind: 'reading', label: '起点小说', proc: '^(chrome|msedge|firefox|brave)$', title: '起点中文网|qidian\\.com|起点读书', confidence: 0.74 },
  { id: 'reading.jjwxc', kind: 'reading', label: '晋江小说', proc: '^(chrome|msedge|firefox|brave)$', title: '晋江文学城|jjwxc', confidence: 0.74 },
  { id: 'reading.fanqie', kind: 'reading', label: '番茄小说', proc: '^(chrome|msedge|firefox|brave)$', title: '番茄小说|fanqienovel', confidence: 0.74 },
  { id: 'reading.weread', kind: 'reading', label: '微信读书', proc: '^(chrome|msedge|firefox|brave)$', title: '微信读书|weread\\.qq\\.com', confidence: 0.74 },
  { id: 'reading.kindle', kind: 'reading', label: 'Kindle', proc: '^(kindle|amazon)', title: '', confidence: 0.74 },
  { id: 'reading.calibre', kind: 'reading', label: 'Calibre', proc: '^calibre', title: '', confidence: 0.74 },
  { id: 'reading.generic', kind: 'reading', label: '阅读', proc: '^(chrome|msedge|firefox|brave|sumatrapdf|acrobat|acrord32|foxitreader)$', title: '小说|阅读|书城|章节|epub|chapter\\s*\\d', confidence: 0.68 },

  /* ── 视频 / 影视 ─────────────────────────────────────────────── */
  { id: 'video.bilibili', kind: 'video', label: 'B站', proc: '^(chrome|msedge|firefox|brave)$', title: '哔哩哔哩|bilibili|b站', confidence: 0.72 },
  { id: 'video.youtube', kind: 'video', label: 'YouTube', proc: '^(chrome|msedge|firefox|brave)$', title: 'youtube', confidence: 0.72 },
  { id: 'video.douyin', kind: 'video', label: '抖音', proc: '^(chrome|msedge|firefox|brave|douyin)$', title: '抖音|douyin', confidence: 0.7 },
  { id: 'video.iqiyi', kind: 'video', label: '爱奇艺', proc: '^(chrome|msedge|firefox|brave)$', title: '爱奇艺|iqiyi', confidence: 0.7 },
  { id: 'video.tencent', kind: 'video', label: '腾讯视频', proc: '^(chrome|msedge|firefox|brave)$', title: '腾讯视频|v\\.qq\\.com', confidence: 0.7 },
  { id: 'video.youku', kind: 'video', label: '优酷', proc: '^(chrome|msedge|firefox|brave)$', title: '优酷|youku', confidence: 0.7 },
  { id: 'video.potplayer', kind: 'video', label: '本地视频', proc: '^potplayer', title: '', confidence: 0.75 },
  { id: 'video.vlc', kind: 'video', label: '本地视频', proc: '^vlc', title: '', confidence: 0.75 },
  { id: 'video.mpv', kind: 'video', label: '本地视频', proc: '^(mpv|mpc-hc|mpc-be)', title: '', confidence: 0.75 },
  { id: 'video.movies', kind: 'video', label: '电影和电视', proc: '^(video\\.ui|films|zunevideo)', title: '', confidence: 0.72 },

  /* ── 游戏 ───────────────────────────────────────────────────── */
  { id: 'game.donotstarve', kind: 'game', label: '饥荒', proc: '^dontstarve', title: '饥荒|don\'?t starve', confidence: 0.75 },
  /* ⭐ 2026-11-12：PC 端启动弹幕的常用游戏指纹。
     ⚠️ 只认 PC 客户端；王者/和平/明日方舟这类手游不在这里。 */
  { id: 'game.genshin', kind: 'game', label: '原神', proc: '^(yuanshen|genshinimpact|genshinimpact_steam)$', title: '原神|genshin impact', confidence: 0.78 },
  { id: 'game.starrail', kind: 'game', label: '崩坏：星穹铁道', proc: '^(starrail|starrailbase|starrail_steam)$', title: '星穹铁道|honkai:?\\s*star\\s*rail', confidence: 0.78 },
  { id: 'game.zzz', kind: 'game', label: '绝区零', proc: '^(zenlesszonezero|zzz|zenlesszonezero_steam)$', title: '绝区零|zenless\\s*zone\\s*zero', confidence: 0.78 },
  { id: 'game.wuthering', kind: 'game', label: '鸣潮', proc: '^(wutheringwaves|wutheringwaves_steam|client-win64-shipping)$', title: '鸣潮|wuthering\\s*waves', confidence: 0.78 },
  { id: 'game.blackmyth', kind: 'game', label: '黑神话：悟空', proc: '^(b1-winged|blackmythwukong|blackmythwukong_steam)$', title: '黑神话|black\\s*myth', confidence: 0.78 },
  { id: 'game.eldenring', kind: 'game', label: '艾尔登法环', proc: '^eldenring$', title: 'elden\\s*ring|艾尔登法环', confidence: 0.78 },
  { id: 'game.cyberpunk', kind: 'game', label: '赛博朋克2077', proc: '^cyberpunk2077$', title: '赛博朋克|cyberpunk\\s*2077', confidence: 0.78 },
  { id: 'game.bg3', kind: 'game', label: '博德之门3', proc: '^(bg3|bg3_dx11|bg3_dx11_steam)$', title: '博德之门|baldur\'?s\\s*gate', confidence: 0.78 },
  /* Steam 是商店/启动器，不是正在玩的游戏。误判成 game 会让游戏陪伴去抓
   * Steam 商店窗口（PrintWindow 常返回空白），所以必须归到 other。 */
  { id: 'app.steam', kind: 'other', label: 'Steam 商店', proc: '^steam', title: '', confidence: 0.6 },
  { id: 'game.mine', kind: 'game', label: 'Minecraft', proc: '^java', title: 'minecraft|我的世界', confidence: 0.72 },
  /* UWP 纸牌：进程是 ApplicationFrameHost，靠标题限定，避免把别的 UWP 应用认成游戏 */
  { id: 'game.solitaire', kind: 'game', label: 'Solitaire', proc: '^applicationframehost$', title: 'solitaire|纸牌', confidence: 0.72 },

  /* ── 棋类（走已有的棋盘识别） ───────────────────────────────── */
  { id: 'board.gomoku', kind: 'board', label: '五子棋', proc: '', title: '五子棋|gomoku|gobang|连珠', confidence: 0.75 },

  /* ── 写代码 / 文档 ──────────────────────────────────────────── */
  { id: 'ide.vscode', kind: 'ide', label: 'VS Code', proc: '^(code|code-insiders|cursor|windsurf)', title: '', confidence: 0.75 },
  { id: 'ide.jetbrains', kind: 'ide', label: 'JetBrains', proc: '^(idea|pycharm|webstorm|goland|clion|rider)', title: '', confidence: 0.75 },
  { id: 'ide.vs', kind: 'ide', label: 'Visual Studio', proc: '^devenv', title: '', confidence: 0.75 },
  { id: 'ide.terminal', kind: 'ide', label: '终端', proc: '^(windowsterminal|wt|powershell|pwsh|cmd|conhost)', title: '', confidence: 0.65 },
  { id: 'doc.word', kind: 'doc', label: 'Word', proc: '^winword', title: '', confidence: 0.75 },
  { id: 'doc.excel', kind: 'doc', label: 'Excel', proc: '^excel', title: '', confidence: 0.75 },
  { id: 'doc.ppt', kind: 'doc', label: 'PowerPoint', proc: '^powerpnt', title: '', confidence: 0.75 },
  { id: 'doc.wps', kind: 'doc', label: 'WPS', proc: '^(wps|et|wpp)', title: '', confidence: 0.72 },
  { id: 'doc.pdf', kind: 'doc', label: 'PDF', proc: '^(acrobat|acrord32|sumatrapdf|foxitreader)', title: '', confidence: 0.72 },

  /* ── 网页 / 聊天 / 会议 ─────────────────────────────────────── */
  { id: 'web.browser', kind: 'web', label: '浏览器', proc: '^(chrome|msedge|firefox|brave|opera|vivaldi)', title: '', confidence: 0.55 },
  { id: 'chat.wechat', kind: 'chat', label: '微信', proc: '^(wechat|weixin)', title: '', confidence: 0.72 },
  { id: 'chat.qq', kind: 'chat', label: 'QQ', proc: '^qq', title: '', confidence: 0.7 },
  { id: 'meet.tencent', kind: 'meet', label: '腾讯会议', proc: '^(wemeetapp|tencentmeeting)', title: '', confidence: 0.75 },
  { id: 'meet.zoom', kind: 'meet', label: 'Zoom', proc: '^zoom', title: '', confidence: 0.75 },
]

/**
 * 地址栏兜底：有些视频站页面标题不带站名（实测 B站页面标题可能是
 * 「视频名_演示 - 个人 - Microsoft Edge」），标题指纹会漏，泛浏览器指纹
 * 又会把整页归成 web。URL 是同一时刻读到的，只认明确的视频页路径。
 */
export const READING_URL_RULES = [
  { id: 'reading.qidian', kind: 'reading', label: '起点小说', re: /(^|\.)qidian\.com\/(chapter|book|info|read)/i, confidence: 0.75 },
  { id: 'reading.jjwxc', kind: 'reading', label: '晋江小说', re: /(^|\.)jjwxc\.net\/(book|chapter|novel)/i, confidence: 0.75 },
  { id: 'reading.fanqie', kind: 'reading', label: '番茄小说', re: /(^|\.)fanqienovel\.com\/(reader|page|book)/i, confidence: 0.75 },
  { id: 'reading.weread', kind: 'reading', label: '微信读书', re: /(^|\.)weread\.qq\.com\//i, confidence: 0.75 },
]

export const VIDEO_URL_RULES = [
  { id: 'video.bilibili', kind: 'video', label: 'B站', re: /(^|\.)bilibili\.com\/(video|bangumi|cheese|medialist)/i, confidence: 0.75 },
  { id: 'video.youtube', kind: 'video', label: 'YouTube', re: /(^|\.)youtube\.com\/(watch|shorts)|(^|\.)youtu\.be\//i, confidence: 0.75 },
  { id: 'video.douyin', kind: 'video', label: '抖音', re: /(^|\.)douyin\.com\/(video|note)/i, confidence: 0.75 },
  { id: 'video.iqiyi', kind: 'video', label: '爱奇艺', re: /(^|\.)iqiyi\.com\/(v_|a_)/i, confidence: 0.75 },
  { id: 'video.tencent', kind: 'video', label: '腾讯视频', re: /(^|\.)v\.qq\.com\/x\/cover/i, confidence: 0.75 },
  { id: 'video.youku', kind: 'video', label: '优酷', re: /(^|\.)youku\.com\/v_/i, confidence: 0.75 },
]

/** 把指纹库编译成可匹配的形态（正则编译失败的那条直接丢掉，不让它炸整个库）。 */
export function compileApps(list) {
  const out = []
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || !a.id || !a.kind) continue
    try {
      out.push({
        id: String(a.id),
        kind: String(a.kind),
        label: String(a.label || a.id),
        proc: a.proc ? new RegExp(String(a.proc), 'i') : null,
        title: a.title ? new RegExp(String(a.title), 'i') : null,
        confidence: capConf(a.confidence ?? 0.6),
        source: String(a.source || ''),
        installDir: String(a.installDir || '').trim(),
        exeNames: Array.isArray(a.exeNames)
          ? a.exeNames.map((x) => String(x || '').replace(/\.exe$/i, '').toLowerCase().trim()).filter(Boolean)
          : [],
      })
    } catch { /* 单条坏指纹不影响其它条 */ }
  }
  /* 置信度高的先匹配 —— 具体指纹（potplayer 0.75）要压过泛指纹（browser 0.55） */
  out.sort((x, y) => y.confidence - x.confidence)
  return out
}

/** 纯函数：进程名归一化。
 *  🔴 2026-10-30 踩到：指纹写 `^potplayer(mini)?$`，而真实进程名是
 *     `PotPlayerMini64` / `Code.exe` / `dontstarve_steam.exe` —— 大小写、位数后缀、
 *     `.exe` 后缀全不一样 ⇒ 一条都匹配不上，整个指纹库形同虚设。
 *  ⇒ 统一：小写 + 去掉结尾的 `.exe`。指纹正则按这个形态写。 */
export function normProc(p) {
  return String(p || '').toLowerCase().replace(/\.exe$/, '').trim()
}

/** 纯函数：路径归一化（Windows 大小写/斜杠/`\\?\` 前缀都统一）。 */
function normPath(p) {
  return String(p || '')
    .replace(/^\\\\\?\\/, '')
    .replace(/\//g, '\\')
    .replace(/\\+/g, '\\')
    .replace(/\\+$/, '')
    .trim()
    .toLowerCase()
}

/** 纯函数：前台 exe 是否真的在本地库条目的安装目录里。
 *  这是 Steam/Epic 窗口化的身份主键：路径命中时**不再要求标题精确匹配**，
 *  因为很多游戏窗口标题和商店官方名并不一样（以撒就是典型）。 */
export function pathMatches(app, exePath) {
  const ep = normPath(exePath)
  const dir = normPath(app?.installDir)
  if (!ep || !dir) return false
  if (!(ep === dir || ep.startsWith(dir + '\\'))) return false
  const names = Array.isArray(app?.exeNames)
    ? app.exeNames.map((x) => String(x || '').replace(/\.exe$/i, '').toLowerCase().trim()).filter(Boolean)
    : []
  if (!names.length) return true
  const base = ep.slice(ep.lastIndexOf('\\') + 1).replace(/\.exe$/i, '')
  return names.includes(base)
}

/** 纯函数：一条指纹命中吗 */
export function matchApp(app, { proc, title, exePath } = {}) {
  if (!app) return false
  /* 本地游戏库的安装路径优先：exe 真在安装目录里，标题漂移不能否决它。 */
  if (pathMatches(app, exePath)) return true
  const pRaw = String(proc || '').toLowerCase().trim()
  const pNorm = normProc(proc)
  const t = String(title || '')
  /* 进程名两种形态都试：归一化后的（'code'）和原始小写（'code.exe'）。
   * 为什么：外部 apps.json 是手写的，人会顺手写 `^chrome\.exe$`；
   * 内置指纹按归一化写。两种都认，才不会出现"明明写了却一条不中"。 */
  if (app.proc && !(app.proc.test(pNorm) || app.proc.test(pRaw))) return false
  if (app.title && !app.title.test(t)) return false
  /* 两个都空 = 这条指纹没有约束力，不许命中（否则它会吞掉一切） */
  if (!app.proc && !app.title) return false
  return true
}

/** 纯函数：场景键。记忆的主键 —— 同一部片/同一个游戏必须稳定。 */
export function sceneKeyOf(scene) {
  const kind = String(scene?.kind || 'other')
  const appId = String(scene?.appId || 'unknown')
  const title = String(scene?.title || '').replace(/\s+/g, ' ').trim().slice(0, 24)
  return `${kind}:${appId}:${title}`
}

/**
 * @param {object} deps
 *   log(msg)
 *   appsFile   可选：覆盖/追加指纹库的 json 路径（数组）
 */
export function createSceneResolver(deps = {}) {
  const log = (m) => { try { deps.log?.(`[scene] ${m}`) } catch { } }
  /* 🔴 2026-10-30 踩到：合并外部指纹库时把**已编译**的条目又 compileApps 了一遍，
   *    而 `String(/^potplayer/)` = `"/^potplayer/"` ⇒ 编成匹配字面斜杠的正则 ⇒
   *    一条都不中。⇒ 必须保留**原始 JSON 形态**再统一编译。 */
  /* 本地游戏库（Steam 等）从外部注入；核心仍不认识具体游戏。 */
  const extraApps = Array.isArray(deps.extraApps) ? deps.extraApps.filter(Boolean) : []
  let rawApps = [...DEFAULT_APPS, ...extraApps]
  let apps = compileApps(rawApps)
  let source = extraApps.length ? `builtin+${extraApps.length} local games` : 'builtin'

  /** 加载外部指纹库（存在就**追加**，同 id 覆盖内置那条） */
  const loadApps = (file) => {
    if (!file || !existsSync(file)) return apps.length
    try {
      const raw = JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''))
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.apps) ? raw.apps : [])
      if (!list.length) return apps.length
      const byId = new Map(rawApps.map((a) => [a.id, a]))
      for (const a of list) if (a && a.id) byId.set(String(a.id), a)
      rawApps = [...byId.values()]
      apps = compileApps(rawApps)
      source = 'builtin+' + (extraApps.length ? extraApps.length + '-local-games+' : '') + file
      log(`指纹库已加载：${apps.length} 条（${source}）`)
    } catch (e) { log('外部指纹库读不了（不影响内置）：' + String(e?.message || e)) }
    return apps.length
  }
  if (deps.appsFile) loadApps(deps.appsFile)

  /**
   * 解析当前场景。
   * @param {{title?:string, proc?:string, exePath?:string}} fg  前台窗口（pet-screen-capture.ps1 的 fg）
   * @param {{delta?:number, luma?:number, darkRatio?:number}} [metrics]
   * @returns {object} Scene
   */
  const resolve = (fg, metrics) => {
    const proc = String(fg?.proc || '')
    const title = String(fg?.title || '')
    const exePath = String(fg?.exePath || '')
    const url = String(fg?.url || '')
    /* 地址栏命中阅读页/视频页：URL 比标题可靠，优先于泛浏览器指纹。 */
    if (url) {
      for (const r of READING_URL_RULES) {
        if (!r.re.test(url)) continue
        const s = {
          appId: r.id, kind: r.kind, label: r.label,
          title: title.slice(0, 120), proc, exePath,
          confidence: r.confidence,
          evidence: `进程 ${proc || '?'} + 地址「${url.slice(0, 90)}」命中 ${r.id}`,
          genreHint: '',
          activity: activityForScene(r.kind, r.label, title),
          from: 'url',
        }
        s.key = sceneKeyOf(s)
        return s
      }
      for (const r of VIDEO_URL_RULES) {
        if (!r.re.test(url)) continue
        const s = {
          appId: r.id, kind: r.kind, label: r.label,
          title: title.slice(0, 120), proc, exePath,
          confidence: r.confidence,
          evidence: `进程 ${proc || '?'} + 地址「${url.slice(0, 90)}」命中 ${r.id}`,
          genreHint: '',
          activity: activityForScene(r.kind, r.label, title),
          from: 'url',
        }
        s.key = sceneKeyOf(s)
        return s
      }
    }
    for (const a of apps) {
      if (!matchApp(a, { proc, title, exePath })) continue
      const s = {
        appId: a.id, kind: a.kind, label: a.label,
        title: title.slice(0, 120), proc, exePath,
        confidence: a.confidence,
        evidence: pathMatches(a, exePath)
          ? `进程 ${proc || '?'} + 安装路径命中指纹 ${a.id}`
          : `进程 ${proc || '?'} + 标题「${title.slice(0, 40) || '空'}」命中指纹 ${a.id}`,
        genreHint: /恐怖|惊悚|horror|灵异|丧尸|咒怨/i.test(title) ? 'horror' : '',
        activity: a.activity || activityForScene(a.kind, a.label, title),
        from: a.source || 'fingerprint',
      }
      s.key = sceneKeyOf(s)
      return s
    }
    /* 指纹库一个都没中 ⇒ 退回旧的 7 类正则（**如实**标 from:'legacy'） */
    const legacy = classifyScene(fg)
    const s = {
      appId: 'unknown', kind: legacy.kind, label: legacy.label,
      title: title.slice(0, 120), proc, exePath,
      confidence: legacy.confidence,
      evidence: `没命中任何指纹，按标题正则归为 ${legacy.kind}（置信度低是正常的）`,
      genreHint: legacy.genreHint || '',
      activity: legacy.activity || activityForScene(legacy.kind, legacy.label, title),
      from: 'legacy',
    }
    /* 未知窗口只打“游戏候选”标记，kind 仍是 other；
     * 真正的确认由 pet-game 调屏幕看一次完成，确认前绝不走游戏适配器。 */
    if (isGameCandidate(s)) s.gameCandidate = true
    s.key = sceneKeyOf(s)
    return s
  }

  return {
    resolve,
    loadApps,
    apps: () => apps.map((a) => ({ id: a.id, kind: a.kind, label: a.label, confidence: a.confidence })),
    count: () => apps.length,
    source: () => source,
  }
}
