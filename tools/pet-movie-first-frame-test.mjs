/**
 * tools/pet-movie-first-frame-test.mjs
 * ============================================================================
 * 首帧快线验收：
 *   ① 没有弹幕库、没有真实弹幕流时，抓一帧就能生成一条画面台词，进入 queueDm；
 *   ② 生成时暂停不能发，恢复后同一句才发；
 *   ③ 模型给的“观众原话/空词”不能通过首帧快线；
 *   ④ 换片/离开后旧首帧作废。
 *
 * 全程 fake capture / fake T2 / fake queueDm，不联网、不碰真实屏幕。
 * 用法：node tools/pet-movie-first-frame-test.mjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const makeHub = async (opt = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-first-frame-'))
  let clock = 1_800_000_000_000
  const sent = []
  const info = { frameCalls: 0, t2Calls: 0, modelCalls: 0 }
  const hub = createMovieHub({
    stateDir: dir,
    now: () => clock,
    persona: () => ({ name: '小鱼', chat_style: '短句' }),
    getLlm: () => ({ stream: async function* () { } }),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    captureVideoFrames: async () => {
      if (opt.noFrame) return { ok: false, frames: [], error: 'test-no-frame' }
      info.frameCalls++
      return {
        ok: true, via: 'test-video',
        frames: [{ bytes: Buffer.from('fake-frame'), mediaType: 'image/jpeg', at: clock }],
      }
    },
    analyzeMovieFrames: async ({ frames, event }) => {
      info.t2Calls++
      if (opt.t2Reply) return opt.t2Reply({ frames, event })
      return {
        ok: true,
        scene: '桌面上的白色主机',
        action: '手柄放在主机旁边',
        evidence: '白色主机在桌面中央，旁边有手柄',
        danmaku: [{ text: '白色主机旁边还放着手柄，看着挺新～' }],
      }
    },
    askModel: opt.askModel,
    queueDm: (text, kind, meta) => {
      sent.push({ text, kind, meta, at: clock })
      return true
    },
    log: () => {},
  })
  const c = hub.create('首帧测试视频')
  const p = hub.store.get('movie', c.profile.id)
  p.movie = {
    source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV_FIRST', cid: '1', url: 'https://www.bilibili.com/video/BV_FIRST' },
    sourceUrl: 'https://www.bilibili.com/video/BV_FIRST',
    durationSec: 120,
  }
  hub.store.save('movie', p)
  if (opt.withIndex) {
    writeFileSync(join(dir, `movie-index-${p.id}.json`), JSON.stringify({
      schema: 'deskpet-movie-index/v1',
      cells: [{
        time: 0, label: '白色主机', note: '手柄放在白色主机旁边',
        evidence: '白色主机在桌面中央，旁边有手柄',
        facts: [{ id: 'f1', type: 'fact', text: '白色主机' }, { id: 'f2', type: 'fact', text: '手柄' }],
      }],
    }), 'utf8')
  }
  hub._S.currentId = p.id
  hub._S.lastSource = { site: 'bilibili', bvid: 'BV_FIRST' }
  hub._S.lastWindow = { title: '首帧测试视频_bilibili', proc: 'msedge', at: clock }
  hub._S.playerClock = { sec: 0, duration: 120, paused: false, at: clock }
  hub.setSetting('liveOn', true)
  hub.setSetting('smartOn', true)
  return { hub, pid: p.id, sent, info, dir, tick: (ms) => { clock += Number(ms) || 0 } }
}

console.log('首帧快线')
{
  const h = await makeHub()
  const r = await h.hub.primeFirstLine(h.pid, 0)
  check(Boolean(r?.ok), '抓一帧后生成了首帧台词')
  check(h.info.frameCalls >= 1, '首帧快线确实抓了当前视频帧')
  check(h.info.t2Calls === 1, '首帧快线确实走了视觉 T2')
  const before = h.sent.length
  const out = h.hub.pumpFirstLine(0)
  check(Boolean(out?.ok), '播放中 pumpFirstLine 发出了首条')
  check(h.sent.length === before + 1, 'queueDm 收到一条首帧弹幕')
  check(h.sent[0]?.meta?.source === 'movie-first-frame', '发送来源标成 movie-first-frame')
  check(/白色主机/.test(h.sent[0]?.text || ''), '首条内容来自当前画面事实')
  rmSync(h.dir, { recursive: true, force: true })
}

console.log('')
console.log('暂停 / 恢复')
{
  const h = await makeHub()
  h.hub._S.playerClock.paused = true
  const r = await h.hub.primeFirstLine(h.pid, 3)
  check(Boolean(r?.ok), '暂停时也能先把首帧台词准备好')
  const before = h.sent.length
  check(h.hub.pumpFirstLine(3) === null, '暂停时 pumpFirstLine 不发')
  check(h.sent.length === before, '暂停期间 queueDm 没收到首帧')
  h.hub._S.playerClock.paused = false
  const out = h.hub.pumpFirstLine(3)
  check(Boolean(out?.ok), '恢复播放后首帧补发')
  rmSync(h.dir, { recursive: true, force: true })
}

console.log('')
console.log('空回不伪造')
{
  const h = await makeHub({
    t2Reply: () => ({
      ok: true,
      scene: '画面里有一个男人',
      action: '他站在桌边',
      evidence: '男人站在桌边',
      danmaku: [],
    }),
  })
  const r = await h.hub.primeFirstLine(h.pid, 0)
  check(!r, '视觉模型没给弹幕时首帧快线不伪造')
  check(h.sent.length === 0, '没有把空回当成台词发出去')
  rmSync(h.dir, { recursive: true, force: true })
}

console.log('')
console.log('有索引不等视觉 T2')
{
  const h = await makeHub({
    withIndex: true,
    askModel: async () => ({
      say: JSON.stringify({
        lines: ['白色主机旁边那把手柄，看着挺新～'],
        tone: 'soft', intensity: 0.5, expression: 'none',
        evidence: '白色主机和手柄都在桌面上', confidence: 0.8,
      }),
    }),
  })
  const r = await h.hub.primeFirstLine(h.pid, 0)
  check(Boolean(r?.ok), '有索引时先走文本事实并生成首帧')
  check(h.info.t2Calls === 0, '有索引时没有白等视觉 T2')
  rmSync(h.dir, { recursive: true, force: true })
}

console.log('')
console.log('无视频帧时用索引事实兜底')
{
  const h = await makeHub({
    noFrame: true,
    withIndex: true,
    askModel: async () => ({
      say: JSON.stringify({
        lines: ['白色主机旁边那把手柄，看着挺新～'],
        tone: 'soft', intensity: 0.5, expression: 'none',
        evidence: '白色主机和手柄都在桌面上', confidence: 0.8,
      }),
    }),
  })
  const r = await h.hub.primeFirstLine(h.pid, 0)
  check(Boolean(r?.ok), '没有视频帧时用索引 cell 事实生成首帧')
  check(h.info.frameCalls === 0, '没有可抓帧时没有误报抓帧成功')
  rmSync(h.dir, { recursive: true, force: true })
}

console.log('')
console.log('换片清理')
{
  const h = await makeHub()
  const r = await h.hub.primeFirstLine(h.pid, 0)
  check(Boolean(r?.ok), '换片前先准备一条首帧')
  const another = h.hub.create('另一部片')
  h.hub._S.currentId = another.profile.id
  const before = h.sent.length
  check(h.hub.pumpFirstLine(0) === null, '换片后旧首帧不会被发到新片')
  check(h.sent.length === before, '换片后旧首帧没有进入 queueDm')
  rmSync(h.dir, { recursive: true, force: true })
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
