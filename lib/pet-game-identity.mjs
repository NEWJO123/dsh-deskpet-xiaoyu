// lib/pet-game-identity.mjs —— 窗口候选 + 屏幕确认（纯函数）
// ============================================================================
// 分工：
//   · 窗口层只负责“像不像游戏候选”，不直接判成 game；
//   · 屏幕层确认“这是游戏客户端/游戏画面”后，才提升成正式游戏场景；
//   · 这里只做纯函数，不抓屏、不调模型、不写盘，方便离线测试。
// ============================================================================

const clean = (s, n = 120) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n)
const lower = (s) => clean(s).toLowerCase()

const SELF_PROC_RE = /^(pethost|deskpet|explorer|dsh|deepseek\s*harness|powershell|pwsh|cmd|conhost|shellhost)$/i
const DESKTOP_TITLE_RE = /^(program manager|桌面|desktop)$/i
const NON_GAME_KIND = new Set(['video', 'reading', 'ide', 'doc', 'web', 'chat', 'meet', 'music', 'board'])

/** 这个场景值不值得花一次屏幕确认。
 *  只对“未知前台窗口”返回值 true；浏览器/视频/文档/已知应用全部拒绝。
 *  注意：本函数不改变 scene.kind —— 候选仍是 other，避免确认前误走游戏适配器。 */
export function isGameCandidate(scene) {
  if (!scene || typeof scene !== 'object') return false
  const kind = String(scene.kind || '')
  const appId = String(scene.appId || '')
  const proc = String(scene.proc || '')
  const title = String(scene.title || '').trim()
  if (NON_GAME_KIND.has(kind)) return false
  if (appId && appId !== 'unknown') return false
  if (kind && kind !== 'other' && kind !== 'game') return false
  if (!title && !scene.exePath && !proc) return false
  if (SELF_PROC_RE.test(proc) || DESKTOP_TITLE_RE.test(title)) return false
  return true
}

/** 从视觉回答的 summary 里判断“是不是游戏”，并尽量取出游戏名。
 *  先处理否定，再找书名号/游戏名；拿不准就返回 isGame=false，绝不硬猜。 */
export function parseVisionIdentity(summary) {
  const text = clean(summary, 300)
  if (!text) return { isGame: false, name: '', confidence: 0, reason: 'empty' }

  const explicitNo = /(不是|并非|不像|不算)(游戏|游戏画面|游戏客户端)/i.test(text)
  const mediaNo = /(视频|直播|影视|网页|文档|桌面|聊天|会议|软件|工具|播放器|浏览器)/i.test(text)
  const positive = /(是游戏|游戏画面|游戏客户端|游戏名|像游戏|《[^》]{1,40}》)/i.test(text)
  if (explicitNo) return { isGame: false, name: '', confidence: 0.85, reason: 'explicit-no' }
  if (mediaNo && !positive) return { isGame: false, name: '', confidence: 0.7, reason: 'media' }
  if (!positive) return { isGame: false, name: '', confidence: 0.2, reason: 'unclear' }

  let name = ''
  const book = /《([^》]{1,40})》/.exec(text)
  if (book) name = clean(book[1], 40)
  if (!name) {
    const named = /游戏名\s*[：:]\s*([^，。；;、\n]{1,40})/i.exec(text)
    if (named) name = clean(named[1], 40).replace(/^《|》$/g, '')
  }
  if (/^(看不清|不知道|无法|未知)$/.test(name)) name = ''
  return { isGame: true, name, confidence: name ? 0.85 : 0.65, reason: 'game' }
}

/** 固定字符串哈希（FNV-1a，双轮 16 位十六进制）；不依赖随机数。 */
function fnv1a(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export function windowGameId(scene) {
  const exePath = String(scene?.exePath || '').replace(/\//g, '\\').trim().toLowerCase()
  const key = exePath || [scene?.proc, scene?.title].map((x) => clean(x).toLowerCase()).filter(Boolean).join('|')
  const base = key || 'unknown-window'
  return 'window.' + fnv1a(base) + fnv1a(base + '|v2')
}

/** 把候选提升为正式游戏场景；名称优先视觉回答，其次窗口标题/proc。 */
export function promoteGameScene(scene, name = '') {
  const label = clean(name, 80) || clean(scene?.title, 80) || clean(scene?.proc, 80) || '未命名游戏'
  return {
    ...(scene || {}),
    kind: 'game',
    label,
    appId: windowGameId(scene || {}),
    confidence: Math.max(0.55, Math.min(0.75, Number(scene?.confidence) || 0.55)),
    from: 'vision-confirmed',
    gameCandidate: false,
  }
}
