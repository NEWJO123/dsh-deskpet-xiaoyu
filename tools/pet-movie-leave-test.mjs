/**
 * tools/pet-movie-leave-test.mjs —— 离开视频后不许继续飘电影弹幕
 * ============================================================================
 * 主人 2026-11-06：
 *   「从看视频回到 DSH 的界面怎么还有弹幕？我明明都不看了」
 *
 * 根因是三层叠加：
 *   ① 电影智能弹幕会自动把 petDanmakuMode 打开成 full，离开后没还原；
 *   ② companion 服务端 dmQueue 里还有没取走的旧电影弹幕；
 *   ③ 全屏页已经取到本地 companionQ 的旧条目，服务端清队列也管不到它。
 *
 * 守：
 *   - companion.clearDm() 清服务端队列并给页面 clear token
 *   - movieHub.onWindowEvent 看到非视频窗口会清队列 + 还原电影自动打开的弹幕层
 *   - pet.js / danmaku.html 收到 clear token 会清本地队列
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const C = await import(pathToFileURL(join(root, 'lib', 'pet-companion.mjs')).href)
const M = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const is = (cond, m) => cond ? ok(m) : bad(m)

console.log('离开视频后的弹幕清理\n')

/* 1. companion 清队列 + clear token */
{
  const DIR = mkdtempSync(join(tmpdir(), 'deskpet-leave-'))
  try {
    const c = C.createCompanion({
      stateDir: DIR, pluginDir: DIR, log: () => {},
      mode: () => 'companion', tasksBusy: () => false,
      onDm: () => {}, now: () => Date.now(),
    })
    c.queueDmForce('电影弹幕一', 'movie')
    c.queueDmForce('电影弹幕二', 'movie')
    eq(c.state().queued, 2, '电影弹幕先进入服务端队列')
    const n = c.clearDm('movie-leave')
    eq(n, 2, 'clearDm 返回清掉的条数')
    eq(c.state().queued, 0, '服务端队列清空')
    const p = c.pollDm(0)
    is(p.clear && p.clear.why === 'movie-leave', 'pollDm 带回 clear token（页面才能清本地队列）')
  } finally { try { rmSync(DIR, { recursive: true, force: true }) } catch { } }
}

/* 1b. 换片只清 movie：游戏弹幕不能跟着被清 */
{
  const DIR = mkdtempSync(join(tmpdir(), 'deskpet-leave-kind-'))
  try {
    const c = C.createCompanion({
      stateDir: DIR, pluginDir: DIR, log: () => {},
      mode: () => 'companion', tasksBusy: () => false,
      onDm: () => {}, now: () => Date.now(),
    })
    c.queueDmForce('电影弹幕一', 'movie')
    c.queueDmForce('游戏弹幕一', 'game')
    c.queueDmForce('电影弹幕二', 'movie')
    const n = c.clearDm('movie-switch', { kind: 'movie' })
    eq(n, 2, '按 kind 清电影弹幕：只清 2 条 movie')
    eq(c.state().queued, 1, '游戏弹幕留在服务端队列')
    const p = c.pollDm(0)
    is(p.clear && p.clear.kind === 'movie', 'clear token 带 kind=movie，页面只清电影队列')
    eq(p.lines.map((x) => x.text), ['游戏弹幕一'], '游戏弹幕没被误清')
  } finally { try { rmSync(DIR, { recursive: true, force: true }) } catch { } }
}

/* 2. movieHub：非视频窗口会清队列并还原电影自动打开的全屏层 */
{
  const DIR = mkdtempSync(join(tmpdir(), 'deskpet-leave-movie-'))
  try {
    const calls = []
    const hub = M.createMovieHub({
      stateDir: DIR, log: () => {}, now: () => Date.now(),
      perceiver: { observe: async () => ({ fg: { title: 'DSH', proc: 'DeepSeek Harness' }, tops: [] }) },
      sceneResolver: { resolve: (fg) => (/DSH|DeepSeek/i.test(String(fg?.title || ''))
        ? { kind: 'other', appId: 'unknown', label: '其他', confidence: 0.3 }
        : { kind: 'video', appId: 'video.bilibili', label: 'B站', confidence: 0.75 }) },
      queueDm: () => {},
      clearDanmaku: (why) => { calls.push('clear:' + why) },
      stopDanmakuLayer: (why) => { calls.push('stop:' + why) },
      persona: () => '', askModel: async () => null,
    })
    hub.setSetting('liveOn', true)
    hub._S.liveScene = 'video'
    hub._S.performance.queue = [{ text: '旧片演出台词', beatId: 'old', expiresAt: Date.now() + 60000 }]
    hub.onWindowEvent({ fg: { title: 'DeepSeek Harness', proc: 'DeepSeek Harness' }, tops: [] })
    is(calls.includes('clear:movie-leave'), 'movieHub 离开视频时调用 clearDanmaku')
    is(calls.includes('stop:movie-leave'), 'movieHub 离开视频时调用 stopDanmakuLayer')
    eq(hub._S.lastWindow.proc, 'DeepSeek Harness', 'lastWindow 更新为 DSH（不是旧视频）')
    eq(hub._S.performance.queue.length, 0, '演出队列也清空（不留下一条旧片台词）')

    /* ⭐ 2026-11-07 回归：本来就不在视频里时，切窗口绝不能再清全屏弹幕。
     *   真 bug：onWindowEvent 每次 evtKind !== 'video' 都 clearDanmaku/stop，
     *   主人一开全屏弹幕，1 秒后窗口事件就把 native 层清空 ⇒ 字消失。 */
    calls.length = 0
    hub._S.liveScene = 'other'
    hub.onWindowEvent({ fg: { title: 'DeepSeek Harness', proc: 'DeepSeek Harness' }, tops: [] })
    is(!calls.includes('clear:movie-leave'), '非视频窗口之间切换不重复清全屏弹幕')
    is(!calls.includes('stop:movie-leave'), '非视频窗口之间切换不重复停弹幕层')

    /* 同一条规矩也要在 tick / smartTick 的“非视频拍”里成立：
     * 它们每 2/30 秒跑一次，不能在后台偷偷清屏。 */
    calls.length = 0
    hub._S.liveScene = 'other'
    await hub.tick({ fg: { title: 'DeepSeek Harness', proc: 'DeepSeek Harness' }, tops: [] })
    is(!calls.includes('clear:movie-leave'), 'tickOnce 非视频拍不重复清全屏弹幕')
    calls.length = 0
    hub._S.liveScene = 'other'
    await hub.smartTick()
    is(!calls.includes('clear:movie-leave'), 'smartTick 非视频拍不重复清全屏弹幕')
  } finally { try { rmSync(DIR, { recursive: true, force: true }) } catch { } }
}

/* 2.5 地址栏缓存不能把"退出视频"误判成"还在视频里"
 *   真机：回到 B 站首页后 S.browserUrl 还是 2 分钟内的旧视频地址；
 *   resolveScene 盲用旧 URL ⇒ 一直判 video ⇒ 永远不清旧片弹幕。 */
{
  const DIR = mkdtempSync(join(tmpdir(), 'deskpet-leave-url-'))
  try {
    const calls = []
    let seenUrl = ''
    const hub = M.createMovieHub({
      stateDir: DIR, log: () => {}, now: () => Date.now(),
      perceiver: { observe: async () => ({ fg: { title: '哔哩哔哩', proc: 'msedge' }, tops: [] }) },
      sceneResolver: {
        resolve: (fg) => {
          seenUrl = String(fg?.url || '')
          return /video\/BV1/.test(seenUrl) ? { kind: 'video', confidence: 0.9 } : { kind: 'other', confidence: 0.5 }
        },
      },
      queueDm: () => {},
      clearDanmaku: (why) => { calls.push('clear:' + why) },
      stopDanmakuLayer: () => {},
      persona: () => '', askModel: async () => null,
    })
    hub._S.liveScene = 'video'
    hub._S.browserUrl = { ok: true, url: 'https://www.bilibili.com/video/BV1old', title: '旧视频_哔哩哔哩_bilibili', proc: 'msedge', at: Date.now() }
    hub.onWindowEvent({ fg: { title: '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili', proc: 'msedge' }, tops: [] })
    is(!/video\/BV1/.test(seenUrl), '标题对不上 ⇒ 不把旧视频 URL 塞给场景判断')
    is(calls.includes('clear:movie-leave'), '退出视频能识别出来，并清旧片弹幕')
  } finally { try { rmSync(DIR, { recursive: true, force: true }) } catch { } }
}

/* 3. 页面本地队列也认 clear token；index 有自动全屏层还原逻辑 */
{
  const pet = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  const dm = readFileSync(join(root, 'tools', 'pet-page', 'danmaku.html'), 'utf8')
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  is(/j\.clear && j\.clear\.at/.test(pet), 'pet.js 处理 clear token')
  is(/companionDmQ\.length = 0/.test(pet), 'pet.js 清本地 companionDmQ')
  is(/function clearDanmakuNow/.test(pet), 'pet.js 有"清正在飞的电影弹幕"（不只是队列）')
  is(/const it = dmQueue\[i\]/.test(pet) && /it\.companion/.test(pet), 'pet.js 按来源只清电影弹幕（不动她自己的话）')
  is(/j\.clear && j\.clear\.at/.test(dm), 'danmaku.html 处理 clear token')
  is(/companionQ\.length = 0/.test(dm), 'danmaku.html 清本地 companionQ')
  is(/viewerQ\.length = 0/.test(dm) && /stop\(\);\s*if \(mode === 'full'\) start\(\)/.test(dm),
    'danmaku.html 连观众队列 + 正在飞的字一起清（退出视频不残留）')
  is(/movieDanmakuAutoOn/.test(idx) && /stopDanmakuLayer/.test(idx), 'index.js 记住/还原电影自动打开的全屏层')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 离开视频后的弹幕清理没接好。')
  process.exit(1)
}
console.log('离开视频后的弹幕清理全过 ✅')
