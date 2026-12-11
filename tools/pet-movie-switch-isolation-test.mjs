/**
 * tools/pet-movie-switch-isolation-test.mjs —— 换片会话隔离 / 切窗口停泵
 * ============================================================================
 * 2026-11-25 主人两个现场问题：
 *   ① 从别的视频突然切到 GTA6：旧片残留 + 新片弹幕逐渐变少
 *   ② 切到 DSH/别的窗口：旧片弹幕还在继续播
 *
 * 守：
 *   - 换片时旧 bank job 要取消 + abort，新片才能建库
 *   - 换片时真实弹幕流指针 / sentTexts / pending 要一起换掉，不能污染新片
 *   - 真正前台不是 video 时，smartTick 要停电影泵并清 movie
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { createMovieHub } = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

const dir = mkdtempSync(join(tmpdir(), 'dp-switch-isolation-'))
try {
  /* 1. 换片：旧 bank job + stream 状态必须被清掉 */
  const calls = []
  const hub = createMovieHub({
    stateDir: dir,
    log: () => {},
    sceneResolver: { resolve: (fg) => (/DeepSeek Harness|DSH/i.test(String(fg?.title || ''))
      ? { kind: 'other', label: '其他' }
      : { kind: 'video', label: '视频' }) },
    clearDanmaku: (why, opt) => { calls.push({ why, kind: opt?.kind || '' }) },
    stopDanmakuLayer: (why) => { calls.push({ stop: why }) },
    persona: () => ({ name: '小鱼' }),
    askModel: async () => ({ say: '{}' }),
  })
  hub.setSetting('liveOn', true)
  hub.setSetting('smartOn', true)

  const a = hub.create('A片').profile
  const b = hub.create('B片').profile
  is(hub._S.currentId === b.id, '先切到 B 片')

  let aborted = 0
  hub._S.bank.job = {
    id: b.id,
    cancelled: false,
    abort: { abort: () => { aborted++ } },
  }
  hub._S.bank.lastAutoKickId = b.id
  hub._S.stream.sentTexts = [{ text: '旧片的话', sec: 1, voice: false }]
  hub._S.stream.pending = [{ ln: { index: 1, text: '旧片 pending' }, at: Date.now() }]

  hub.select(a.id)

  is(aborted === 1, '换片时旧 bank job 被 abort')
  is(hub._S.bank.job === null, '换片时旧 bank job 从状态里移除')
  is(hub._S.bank.lastAutoKickId === '', '换片时清除旧片建库冷却 id')
  is(hub._S.stream.sentTexts.length === 0, '换片时清空旧片已发记录')
  is(hub._S.stream.pending.length === 0 && hub._S.stream.id === '', '换片时清空旧片弹幕流指针和 pending')
  is(calls.some((x) => x.why === 'movie-switch' && x.kind === 'movie'), '换片时发出 movie 分类清屏')

  /* 2. 切到 DSH/别的窗口：真正前台不是 video，smartTick 必须清电影层 */
  calls.length = 0
  hub._S.liveScene = 'video'
  hub._S.lastEvent = { title: 'DeepSeek Harness', proc: 'DeepSeek Harness', at: Date.now() }
  hub._S.lastTops = [{ title: 'GTA6 视频 - 哔哩哔哩', proc: 'msedge' }]
  const r = await hub.smartTick()
  is(r?.skipped === 'not-video', '切到 DSH 后 smartTick 返回 not-video')
  is(hub._S.liveScene === 'other', '切到 DSH 后 liveScene 变为 other')
  is(calls.some((x) => x.why === 'movie-leave' && x.kind === 'movie'), '切到 DSH 后发出 movie 分类清屏')
  is(calls.some((x) => x.stop === 'movie-leave'), '切到 DSH 后停电影弹幕层')

  /* 3. 前台是后台浏览器视频 + DSH 在 tops 时，不再被当成 liveScene=video */
  hub._S.liveScene = 'video'
  hub._S.lastEvent = { title: 'DeepSeek Harness', proc: 'DeepSeek Harness', at: Date.now() }
  hub._S.lastTops = [{ title: 'DeepSeek Harness', proc: 'DeepSeek Harness' }, { title: 'GTA6 视频 - 哔哩哔哩', proc: 'msedge' }]
  calls.length = 0
  const r2 = await hub.smartTick()
  is(r2?.skipped === 'not-video' && hub._S.liveScene === 'other', 'DSH 前台 + 后台浏览器视频也不会再冒充 liveScene=video')

  /* 3b. 700ms 心跳把真正前台刷回浏览器后，下一拍必须能恢复 video。 */
  await new Promise((r) => setTimeout(r, 5))
  hub.onWindowStatus({ fg: { title: 'GTA6 视频 - 哔哩哔哩', proc: 'msedge' }, tops: [] })
  is(hub._S.lastForeground?.proc === 'msedge', '心跳把真正前台刷新成浏览器')
  const r3 = await hub.smartTick()
  is(hub._S.liveScene === 'video', `回到视频后 liveScene 恢复 video（${r3?.skipped || 'ok'}）`)

  /* 4. 原生层协议静态闸：dm:clear:kind 必须精确走分类清，不能前缀误伤全清 */
  const host = readFileSync(join(root, 'tools', 'pet-host', 'PetHost.cs'), 'utf8')
  is(/dm\.StartsWith\("dm:clear:", StringComparison\.Ordinal\)/.test(host), '宿主有 dm:clear:kind 分类协议')
  is(/DanmakuOverlayB2\.ClearKind\(/.test(host), '宿主接上 B2 ClearKind')
  const page = readFileSync(join(root, 'tools', 'pet-page', 'danmaku.html'), 'utf8')
  is(/postMessage\('dm:clear:' \+ k\)/.test(page), '页面清电影时发 dm:clear:movie')
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
