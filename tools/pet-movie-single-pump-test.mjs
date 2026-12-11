/**
 * tools/pet-movie-single-pump-test.mjs
 * ============================================================================
 * 2026-11-23 单泵回归：
 *   旧版 `pumpPerformanceQueue()` 在等 280ms 节奏时返回 null，`pumpPerformance()`
 *   会把它当成“没词”继续调 `pumpStream()`；真实流另有一套 lastEmitAt 计时，
 *   于是出现「银行 0ms 一条、流 60ms 一条、再空 220ms」的一阵一阵。
 *
 * 这个测试同时打开：
 *   · 银行队列（每 1 秒一条，模拟稀疏银行）
 *   · 真实流（每 0.5 秒一条，且都有小鱼改写）
 * 断言任意相邻两条 >= 180ms、总条数合理、没有跨源抢跑。
 *
 * 用法：node tools/pet-movie-single-pump-test.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { createMovieHub } = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)
const { createDanmakuStream } = await import(pathToFileURL(join(root, 'lib', 'pet-movie-stream.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) } else { fail++; console.log('  ❌ ' + label) }
}

const T0 = 1_790_000_000_000
const makeItems = (seconds = 30) => {
  const out = []
  for (let i = 0; i < seconds * 2; i++) out.push({ t: i / 2, text: `真实流第${i}句画面里的橘猫` })
  return out
}

const h = await (async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-single-pump-'))
  let clock = T0
  const emitted = []
  const stream = createDanmakuStream({
    stateDir: dir,
    now: () => clock,
    log: () => {},
    fetchDanmaku: async () => ({ ok: true, cid: 1, items: makeItems() }),
  })
  const voice = {
    request: () => false,
    textFor: (id, index) => `流第${index}句，我有点好奇呀`,
    info: () => ({ calls: 0, ok: 0, failed: 0, rewritten: 0, retried: 0, rawCopies: 0, flat: 0, inFlight: false, pending: 0, dropped: 0, seen: 0, lastError: '' }),
    forget: () => {},
  }
  const hub = createMovieHub({
    stateDir: dir,
    now: () => clock,
    danmakuStream: stream,
    voiceRewriter: voice,
    persona: () => ({ name: '小鱼', chat_style: '软软的', chattiness: 0.5 }),
    getLlm: () => ({ fake: true }),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    source: { resolve: async () => ({ ok: false, error: '本测试不联网' }), getBilibiliDanmaku: async () => ({ ok: false, error: '本测试不联网' }) },
    queueDm: (text, kind, meta) => {
      emitted.push({ text, at: clock, meta })
      return true
    },
    log: () => {},
  })
  hub.setSetting('liveOn', true)
  hub.setSetting('smartOn', true)
  hub.setSetting('performanceOn', true)
  const c = hub.create('单泵测试片')
  const p = hub.store.get('movie', c.profile.id)
  p.movie = {
    source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV_SINGLE', cid: '1', url: 'https://www.bilibili.com/video/BV_SINGLE' },
    sourceUrl: 'https://www.bilibili.com/video/BV_SINGLE',
    durationSec: 30,
  }
  hub.store.save('movie', p)
  hub.select(p.id)
  hub._S.lastSource = { site: 'bilibili', bvid: 'BV_SINGLE' }
  hub._S.liveScene = 'video'
  await new Promise((r) => setTimeout(r, 30))
  stream.activate(p.id)
  hub._S.stream = { ...hub._S.stream, id: p.id, count: makeItems().length, loading: false, readyAt: clock }
  /* 银行只给稀疏的 1 条/秒；真实流负责补中间的 0.5 秒。 */
  const epoch = Number(hub._S.performance.epoch || 0)
  hub._S.performance.queue = Array.from({ length: 10 }, (_, i) => ({
    text: `银行第${i}句有画面依据`,
    beatId: 'bank-beat',
    beatT0: 0,
    beatT1: 30,
    kind: 'normal',
    importance: 0.5,
    tone: 'soft',
    intensity: 0.4,
    persona: '',
    verified: true,
    source: 'movie-primary',
    fromBank: true,
    validFrom: 0,
    validTo: 30,
    dueSec: i,
    atSec: 0,
    epoch,
    pid: p.id,
    expiresAt: clock + 120_000,
  }))
  return { dir, hub, emitted, get clock() { return clock }, advance(ms) { clock += ms } }
})()

try {
  for (let i = 0; i <= 100; i++) {
    h.advance(100)
    const sec = i / 10
    h.hub.onPlayerTime({ sec, duration: 30, paused: false, at: h.clock })
    h.hub.pumpPerformance()
    if (i % 5 === 0) await new Promise((r) => setTimeout(r, 0))
  }
  const list = h.emitted
  const gaps = []
  for (let i = 1; i < list.length; i++) gaps.push(Number(list[i].at) - Number(list[i - 1].at))
  const minGap = gaps.length ? Math.min(...gaps) : 0
  const maxGap = gaps.length ? Math.max(...gaps) : 0
  check(list.length >= 15, `10 秒内出了 ${list.length} 条（银行+流都供词）`)
  check(minGap >= 180, `任意相邻两条 >=180ms（实际最小 ${minGap}ms，不再两条贴脸）`)
  check(maxGap <= 1200, `最大空档 <=1.2s（实际 ${maxGap}ms）`)
  const texts = list.map((x) => x.text)
  check(new Set(texts).size === texts.length, '没有跨源重复句')
  check(list.some((x) => x.text.startsWith('银行第')), '银行有词时银行优先')
  check(list.some((x) => x.text.startsWith('流第')), '银行空档由真实流补位')
} finally {
  try { rmSync(h.dir, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
