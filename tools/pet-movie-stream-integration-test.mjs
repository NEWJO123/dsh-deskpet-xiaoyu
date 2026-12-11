/**
 * tools/pet-movie-stream-integration-test.mjs
 * ============================================================================
 * 🔴🔴 2026-11-22 主人两条硬标准（整条链路验证，不是只测单函数）：
 *   ① 点开视频 → 第一条 ≤ 1.5 秒
 *   ② 连续 30 秒 ≥ 27 条
 *   ③ 弹幕跟画面对得上（只取当前秒的）
 *   ④ 换片 1 秒内发现，旧片一条都不许漏到新片
 *   ⑤ 拖进度条 → 从新位置接着有
 *
 * 做法：真的 createMovieHub（假 source/假时钟/假弹幕接口），
 *   用 onPlayerTime 驱动播放头，用 pumpPerformance（60ms 泵）驱动发送。
 *   时间轴用假时钟推进 —— 30 秒的播放几百毫秒就能跑完。
 *
 * 用法：node tools/pet-movie-stream-integration-test.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { createMovieHub } = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)
const { createDanmakuStream } = await import(pathToFileURL(join(root, 'lib', 'pet-movie-stream.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

const T0 = 1_790_000_000_000

/** 造一条"真实密度"的弹幕流：每秒 2 条，每 5 秒一条带具体画面。 */
const makeItems = (tag, seconds = 200) => {
  const out = []
  for (let i = 0; i < seconds * 2; i++) {
    const t = Math.round((i / 2) * 100) / 100
    out.push({
      t,
      text: i % 10 === 0 ? `${tag}第${Math.round(t)}秒有一只橘猫趴在窗台上` : `${tag}这一段还挺好看的${i % 7}`,
    })
  }
  return out
}

async function makeHarness(opt = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-stream-int-'))
  let clock = T0
  const emitted = []
  let fetchCalls = 0
  let currentTag = 'A片'
  let hubRef = null
  const gate = { resumeAt: opt.blockForMs ? T0 + Number(opt.blockForMs) : 0 }
  const voiceGate = opt.voiceGate || { ready: true }
  const stream = createDanmakuStream({
    stateDir: dir,
    now: () => clock,
    log: () => {},
    fetchDanmaku: async (ref) => {
      fetchCalls++
      const tag = ref.bvid === 'BV_B' ? 'B片' : 'A片'
      return { ok: true, cid: ref.bvid === 'BV_B' ? 2 : 1, items: makeItems(tag, 200) }
    },
  })
  const hub = createMovieHub({
    stateDir: dir,
    now: () => clock,
    danmakuStream: stream,
    persona: () => ({ name: '小鱼', chat_style: '短句' }),
    /* 测试里的真实弹幕流必须走“已小鱼化”的出口；这里给一个最简 fake：
     * 原文 + 前缀，既保留原句里的具体东西，又证明原话不会裸奔。 */
    voiceRewriter: {
      request: () => false,
      textFor: (id, index) => {
        if (!voiceGate.ready) return ''
        const tag = hubRef?.store?.get?.('movie', id)?.name || currentTag
        return '小鱼改写：' + (makeItems(tag, 200)[index]?.text || ('第' + index + '秒'))
      },
      info: () => ({ calls: 1, ok: 1, failed: 0, rewritten: 1, inFlight: false, lastError: '' }),
      forget: () => {},
      stateOf: () => new Map(),
    },
    askModel: opt.askModel,
    getLlm: () => ({ fake: true }),
    routeOf: () => ({ model: 'fake' }),
    source: {
      resolve: async () => ({ ok: false, error: '本测试不联网' }),
      getBilibiliDanmaku: async () => ({ ok: false, error: '应该走注入的 stream' }),
    },
    queueDm: (text, kind, meta) => {
      /* 在 blockForMs 之前模拟"发送被拦下"（安静模式/任务中/页面队列满）。 */
      if (gate.resumeAt && clock < gate.resumeAt) return false
      emitted.push({ text, kind, meta, at: clock })
      return true
    },
    log: () => {},
  })
  hubRef = hub
  const mk = (name, bvid) => {
    currentTag = name
    const c = hub.create(name)
    const p = hub.store.get('movie', c.profile.id)
    p.movie = {
      source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid, cid: bvid === 'BV_B' ? '2' : '1', url: `https://www.bilibili.com/video/${bvid}` },
      sourceUrl: `https://www.bilibili.com/video/${bvid}`,
      durationSec: 200,
    }
    hub.store.save('movie', p)
    return p
  }
  hub.setSetting('liveOn', true)
  hub.setSetting('smartOn', true)
  const pa = mk('A片', 'BV_A')
  hub.select(pa.id)
  hub._S.lastSource = { site: 'bilibili', bvid: 'BV_A' }
  hub._S.liveScene = 'video'
  /* 等弹幕流取回来（假接口，一个微任务）。 */
  await new Promise((r) => setTimeout(r, 20))
  return {
    dir, hub, stream,
    emitted, gate, voiceGate,
    advance(ms) { clock += ms },
    get clock() { return clock },
    get fetchCalls() { return fetchCalls },
    play(fromSec, seconds, opt = {}) {
      const stepMs = Number(opt.stepMs) || 100
      const n = Math.round((seconds * 1000) / stepMs)
      for (let i = 0; i <= n; i++) {
        clock += stepMs
        const sec = fromSec + (i * stepMs) / 1000
        hub.onPlayerTime({ sec, duration: Number(opt.durationSec) || 200, paused: false, at: clock })
        hub.pumpPerformance()
      }
    },
  }
}

/* ══════════════════════════════════════════════════════════════════
   ① 点开 → 第一条 ≤ 1.5 秒
   ══════════════════════════════════════════════════════════════════ */
console.log('── ① 点开就有：第一条 ≤ 1.5 秒 ──')
{
  const h = await makeHarness()
  try {
    const openedAt = h.clock
    h.play(0, 1.5)
    const first = h.emitted[0]
    check(Boolean(first), '1.5 秒内真的吐出了第一条')
    if (first) {
      const delay = (first.at - openedAt) / 1000
      check(delay <= 1.5, `第一条在 ${delay.toFixed(2)} 秒（要求 ≤1.5）`)
      check(/橘猫|好看/.test(first.text), '第一条是弹幕流里的话（不是空词）')
    }
    const st = h.hub.streamState()
    check(st.ready && st.count >= 400, `弹幕流已就绪（${st.count} 条）`)
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ①-b 场景识别慢：前台还是视频，不能让真实流被 liveScene 卡死
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ①-b 场景识别慢：真前台还是视频，不许卡住弹幕 ──')
{
  const h = await makeHarness()
  try {
    /* 模拟刚点开视频：播放器时钟已经新鲜，但 2 秒场景拍还没认出 video。 */
    h.hub._S.liveScene = 'other'
    h.hub._S.lastForeground = { title: 'GTA6 视频 - 哔哩哔哩', proc: 'msedge', at: h.clock }
    const t0 = h.clock
    h.play(0, 2)
    const first = h.emitted[0]
    check(Boolean(first), 'liveScene=other 但前台是视频时仍然出词')
    if (first) {
      check((first.at - t0) / 1000 <= 1.5, `首条 ${((first.at - t0) / 1000).toFixed(2)} 秒（要求 ≤1.5）`)
    }
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ①-c 真正离开视频：DSH 前台时，播放器时钟再新鲜也不许出电影弹幕
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ①-c 真正离开视频：DSH 前台 0 条电影弹幕 ──')
{
  const h = await makeHarness()
  try {
    h.hub.setSetting('performanceOn', false)
    /* 故意让 liveScene 还停在旧值 video：真正的前台硬闸必须自己挡住。 */
    h.hub._S.liveScene = 'video'
    h.hub._S.lastForeground = { title: 'DeepSeek Harness', proc: 'DeepSeek Harness', at: h.clock }
    h.play(0, 2)
    check(h.emitted.length === 0, `DSH 前台 2 秒 0 条（实际 ${h.emitted.length} 条）`)
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ② 连续 30 秒 ≥ 27 条
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ② 连续不中断：30 秒 ≥ 27 条 ──')
{
  const h = await makeHarness()
  try {
    h.play(0, 30)
    if (process.env.DEBUG_RT) console.log('DEBUG', JSON.stringify({ rt: h.hub._S.runtime.scheduler.snapshot(), pf: { next: h.hub._S.performance.nextLineAt, sent: h.hub._S.performance.sent }, stream: h.hub.streamState() }))
    const n = h.emitted.length
    check(n >= 27, `30 秒吐出 ${n} 条（要求 ≥27）`)
    check(n <= 90, `没有失控（${n} 条 ≤ 90）`)
    /* 断流检测：任意相邻两条的间隔不能超过 3 秒（否则就是"断了"）。 */
    let maxGap = 0
    for (let i = 1; i < h.emitted.length; i++) maxGap = Math.max(maxGap, h.emitted[i].at - h.emitted[i - 1].at)
    check(maxGap <= 3000, `最大空档 ${(maxGap / 1000).toFixed(1)} 秒（要求 ≤3 秒，不中断）`)
    const st = h.hub.streamState()
    check(st.rate30 >= 0.9, `实测密度 ${st.rate30} 条/秒（要求 ≥0.9）`)
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ③ 对得上：第 40 秒只说第 40 秒的
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ③ 对得上：第 40 秒只说第 40 秒的 ──')
{
  const h = await makeHarness()
  try {
    h.play(0, 3)
    h.emitted.length = 0
    h.play(40, 2)
    check(h.emitted.length > 0, '第 40 秒有弹幕')
    const bad = h.emitted.filter((x) => {
      const m = x.text.match(/第(\d+)秒/)
      return m && Math.abs(Number(m[1]) - 40) > 2
    })
    check(bad.length === 0, '没有把别的时间点的画面词拿到第 40 秒来')
    check(h.emitted.some((x) => /橘猫|好看/.test(x.text)), '说的话落在弹幕流里（有依据）')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ④ 拖进度条：从新位置接着有
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ④ 拖进度条：拖到哪，哪就有 ──')
{
  const h = await makeHarness()
  try {
    h.play(0, 5)
    h.emitted.length = 0
    const before = h.hub.streamState().seeks
    /* 直接跳到 120 秒。 */
    h.play(120, 2)
    check(h.emitted.length > 0, '拖到 120 秒后 2 秒内有弹幕')
    check(h.hub.streamState().seeks > before, '识别成"拖动"，只移动指针不重建流')
    check(h.fetchCalls === 1, '拖动没有重新取弹幕（仍然只有 1 次请求）')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ⑤ 换片：1 秒内发现，旧片一条都不许漏到新片
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑤ 换片：旧片不漏、新片立刻接上 ──')
{
  const h = await makeHarness()
  try {
    h.play(0, 5)
    h.emitted.length = 0
    /* 切到 B 片（模拟主人点了另一个视频）。 */
    const c = h.hub.create('B片')
    const pb = h.hub.store.get('movie', c.profile.id)
    pb.movie = {
      source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV_B', cid: '2', url: 'https://www.bilibili.com/video/BV_B' },
      sourceUrl: 'https://www.bilibili.com/video/BV_B',
      durationSec: 200,
    }
    h.hub.store.save('movie', pb)
    h.hub.select(pb.id)
    const switchAt = h.clock
    h.hub._S.lastSource = { site: 'bilibili', bvid: 'BV_B' }
    h.hub._S.liveScene = 'video'
    await new Promise((r) => setTimeout(r, 20))
    h.advance(300)
    h.play(0, 3)
    check(h.emitted.length > 0, '换片后 3 秒内新片有弹幕')
    const switchDelay = h.emitted.length ? (h.emitted[0].at - switchAt) / 1000 : -1
    check(switchDelay >= 0 && switchDelay <= 2, `换片后第一条 ${switchDelay.toFixed(2)} 秒（要求 ≤2）`)
    const leak = h.emitted.filter((x) => x.text.includes('A片'))
    check(leak.length === 0, `旧片一条都没漏过来（漏了 ${leak.length} 条）`)
    check(h.emitted.every((x) => x.text.includes('B片')), '吐的全是 B 片的词')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ⑥ 换片快检：时长突变/进度归零 = 可疑信号（源码闸 + 行为）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑥ 换片快检：不是等 30 秒，是 0.7 秒看到就举手 ──')
{
  const h = await makeHarness()
  try {
    h.hub.onPlayerTime({ sec: 100, duration: 600, paused: false, at: h.clock })
    h.advance(700)
    h.hub.onPlayerTime({ sec: 0.5, duration: 120, paused: false, at: h.clock })
    check(Boolean(h.hub._S.switchSuspect), '时长 600→120 + 进度归零 → 立刻记成换片可疑')
    check(h.hub._S.switchSuspect.reason === 'duration-changed', '信号原因正确（duration-changed）')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ⑦ 发送被拦下时不许丢句
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑦ 发送被拦下：句子不许被误标成"已发"而永久丢失 ──')
{
  const h = await makeHarness({ blockForMs: 7000 })
  try {
    h.play(0, 6)
    check(h.emitted.length === 0, '被拦下的那 6 秒一条都没上屏（符合预期）')
    const before = h.hub.streamState().info?.emitted || 0
    check(before === 0, `被拦下的句子没有被记成"已发"（emitted=${before}）`)
    h.play(6, 6)
    check(h.emitted.length > 0, '解除拦截后立刻恢复出词')
    check(h.emitted.some((x) => /A片/.test(x.text)), '恢复后说的还是这部片自己的弹幕（没丢流）')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ⑧ 小鱼化：后台改写接上了就用，接不上这一条不说
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑧ 小鱼化：改好了用小鱼语气，改不好这一条不说 ──')
{
  const h = await makeHarness({
    askModel: async ({ text }) => {
      const asked = [...String(text || '').matchAll(/^(\d+)\. (.+)$/gm)].map((m) => ({ i: Number(m[1]), text: m[2] }))
      return { say: JSON.stringify({ lines: asked.map((x) => ({ i: x.i, text: '小鱼改写：' + x.text })) }) }
    },
  })
  try {
    const t0 = h.clock
    h.play(0, 20)
    await new Promise((r) => setTimeout(r, 20))
    h.play(20, 50)
    const vs = h.hub.streamState().voice
    check(vs.rewritten > 0, `后台改写了 ${vs.rewritten} 条（真的接上了）`)
    const after = h.emitted.filter((x) => (x.at - t0) / 1000 >= 21)
    check(after.some((x) => x.text.startsWith('小鱼改写：')), '21 秒之后用上了小鱼的改写')
    check(after.every((x) => x.text.startsWith('小鱼改写：')), '没改写到的绝不吐观众原话（跳过）')
    const in30 = h.emitted.filter((x) => (x.at - t0) / 1000 <= 30)
    check(in30.length >= 27, `小鱼化开着也不掉密度（30 秒 ${in30.length} 条）`)
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ⑨ 模型不返回：绝不阻塞（原话继续、密度不掉）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑨ 模型卡住：小鱼化绝不阻塞播放 ──')
{
  const h = await makeHarness({ askModel: () => new Promise(() => {}) })
  try {
    const t0 = h.clock
    h.play(0, 30)
    const n = h.emitted.filter((x) => (x.at - t0) / 1000 <= 30).length
    check(n >= 27, `模型卡住时照样 30 秒 ${n} 条（不阻塞）`)
    check(h.emitted.every((x) => x.text.startsWith('小鱼改写：')), '没有改写就不发原话（只发小鱼自己的话）')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

/* ══════════════════════════════════════════════════════════════════
   ⑩ 小鱼化慢 1 秒：真实弹幕先挂起，改好仍要发（不再 0.6 秒就丢）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑩ 小鱼化慢：真实弹幕挂起后还能补发 ──')
{
  const h = await makeHarness({ voiceGate: { ready: false } })
  try {
    h.play(0, 1.0)
    check(h.emitted.length === 0, '改写没回来时先不发原话')
    const pendingBefore = h.hub.streamState().pending
    check(pendingBefore > 0, `真实弹幕已挂起（pending=${pendingBefore}）`)
    h.voiceGate.ready = true
    h.play(1.0, 1.2)
    check(h.emitted.length > 0, '改写回来后补发成功（不是永久丢掉）')
    check(h.emitted.some((x) => /小鱼改写：/.test(x.text)), '补发的是小鱼改写版，不是观众原话')
    const st = h.hub.streamState()
    check(st.raw >= 400 && st.usable > 0 && st.emitted > 0, `原始/可用/已发三列都在（${st.raw}/${st.usable}/${st.emitted}）`)
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
