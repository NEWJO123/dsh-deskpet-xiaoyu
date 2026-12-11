/**
 * tools/pet-movie-partial-bank-test.mjs
 * ============================================================================
 * 局部可用验收：
 *   ① bank 全片只有 10/70 拍达标、整体仍是 partial，但当前 0–30 秒够用；
 *   ② state.bank.playable 必须是 true（不能拿全片 70/70 一票否决）；
 *   ③ pumpPerformance 能真的从这段 bank 里发出当前窗口的台词。
 *
 * 用法：node tools/pet-movie-partial-bank-test.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { createMovieHub } = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

const dir = mkdtempSync(join(tmpdir(), 'pet-partial-bank-'))
const clock = 1_800_100_000_000
const sent = []
const hub = createMovieHub({
  stateDir: dir,
  now: () => clock,
  persona: () => ({ name: '小鱼', chat_style: '短句' }),
  captureVideoFrames: async () => ({ ok: false, frames: [], error: 'test-no-frame' }),
  analyzeMovieFrames: async () => ({ ok: false, error: 'test-no-t2' }),
  queueDm: (text, kind, meta) => { sent.push({ text, kind, meta, at: clock }); return true },
  log: () => {},
})
const c = hub.create('局部库测试')
const p = hub.store.get('movie', c.profile.id)
p.movie = {
  source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV_PART', cid: '1', url: 'https://www.bilibili.com/video/BV_PART' },
  sourceUrl: 'https://www.bilibili.com/video/BV_PART',
  durationSec: 210,
}
hub.store.save('movie', p)
hub._S.currentId = p.id
hub._S.currentName = p.name
hub._S.currentProfileUrl = p.movie.sourceUrl
hub._S.lastSource = { site: 'bilibili', bvid: 'BV_PART' }
hub._S.lastWindow = { title: '局部库测试_bilibili', proc: 'msedge', at: clock }
hub._S.playerClock = { sec: 0, duration: 210, paused: false, at: clock }
hub._S.liveScene = 'video'
hub.setSetting('liveOn', true)
hub.setSetting('smartOn', true)
hub.setSetting('performanceOn', true)
hub.setSetting('danmakuDensity', 'normal')

const beats = []
for (let i = 0; i < 10; i++) {
  beats.push({
    id: `beat-${i * 3}`,
    t0: i * 3,
    t1: (i + 1) * 3,
    kind: 'normal',
    importance: 0.4,
    hash: `h${i}`,
    lines: Array.from({ length: 10 }, (_, j) => `第${i}拍第${j}句画面台词～`),
  })
}
const bank = {
  schema: 'deskpet-danmaku-bank/v1', v: 1, id: p.id,
  builtAt: clock, updatedAt: clock, density: 'normal', beatSec: 3, durationSec: 210,
  status: 'partial',
  beats,
  stats: {
    beatsTotal: 70, beatsDone: 10, missing: 60, beatsAny: 10,
    structuralMissing: 60, qualityBeats: 10, qualityMissing: 60,
    qualityCoverage: 10 / 70, qualityTier: 'partial', usable: false,
    densityLps: 2.0, densityOk: false, coverage: 10 / 70, lines: 100,
  },
}
writeFileSync(join(dir, `danmaku-bank-${p.id}.json`), JSON.stringify(bank), 'utf8')
hub._S.bank.loaded = null

console.log('局部库可用')
check(hub.state().bank.qualityTier === 'partial', '全片确实仍是 partial')
check(hub.state().bank.playable === true, '当前 0–30 秒有连续台词 ⇒ playable=true')
const spoke = hub.pumpPerformance()
check(Boolean(spoke), 'pumpPerformance 从 partial 库的当前窗口发出了台词')
check(sent.length > 0, `queueDm 收到 ${sent.length} 条`)
check(sent.every((x) => x.meta?.source === 'movie-primary'), '发出的是 bank 的 movie-primary 台词')
check(hub.state().bank.windowCovered === true, 'state 记录当前窗口覆盖')

/* 浏览器已经切到另一部片、档案还没跟上：旧库一条都不许发。 */
const beforeSwitch = sent.length
hub._S.browserUrl = { ok: true, url: 'https://www.bilibili.com/video/BV_OTHER', title: '另一部片_bilibili', proc: 'msedge', at: clock }
hub._S.lastEvent = { title: '另一部片_bilibili', proc: 'msedge', at: clock }
check(hub.pumpPerformance() === null, '页面已换片时旧库不发送')
check(sent.length === beforeSwitch, '换片窗口没有旧片台词漏出')
check(hub.state().smart.lastSkip === 'page-switching', 'state 标记 page-switching')
rmSync(dir, { recursive: true, force: true })

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
