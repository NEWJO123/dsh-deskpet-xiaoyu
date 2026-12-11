// tools/pet-game-v2-test.mjs
// 游戏陪伴 V2 回归：弹幕水库 / 意图 v2 / 攻略来源 / 快感知 / 人格式起哄
// 只覆盖纯逻辑和离线 fake hub，不联网、不截屏、不调模型。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGameHub, PLAYOUT, playoutFor, looksLikeEntity, LIVE_HARD_MS } from '../lib/pet-game.mjs'
import { normalizePlayerIntent } from '../lib/pet-vision.mjs'
import { isWikiContent } from '../lib/pet-websearch.mjs'
import { gamePersonaBrief } from '../lib/pet-persona.mjs'
import { hammingHex, createGameFast } from '../lib/pet-game-fast.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (got, want, m) => check(JSON.stringify(got) === JSON.stringify(want), `${m}（${JSON.stringify(got)}）`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('游戏陪伴 V2（离线）\n')

/* 1. 弹幕水库播放参数 */
{
  /* 🔴 2026-11-16 实机「弹幕帧数好低」：normal 从 1200 → 800。
   *   原因：1200ms 是硬上限 0.83 条/秒，而供给端每 4 秒产 6~8 句（≈1.5 条/秒）
   *   ⇒ 队列只涨不消（实测积压 109 条），屏幕密度被播放节奏锁死。 */
  eq(PLAYOUT.normal, { gapMs: 800, maxAgeMs: 5000, maxLines: 12 }, 'normal 档播放参数')
  eq(PLAYOUT.shield, { gapMs: 380, maxAgeMs: 3000, maxLines: 30 }, 'shield 档播放参数')
  check(playoutFor('不存在') === PLAYOUT.normal, '未知密度回退 normal')
}

/* 2. 实体校验：整句画面描述不能当词条 */
{
  check(looksLikeEntity('史莱姆') === true, '史莱姆是合法实体')
  check(looksLikeEntity('火把') === true, '火把是合法实体')
  check(looksLikeEntity('角色 红土上没动') === false, '整句画面描述不是实体')
  check(looksLikeEntity('左下角写着文字') === false, '方位/动作描述不是实体')
  check(looksLikeEntity('一个') === false, '量词不是实体')
  check(looksLikeEntity('') === false, '空字符串不是实体')
}

/* 3. 意图 v2：中文别名 / goal / horizon */
{
  const a = normalizePlayerIntent({ action: '砍树', target: '树', goal: '收集木材', horizon: 'short', confidence: 0.8, evidence: '连续两帧靠近树' })
  eq([a.action, a.target, a.goal, a.horizon], ['collect', '树', '收集木材', 'short'], '砍树→collect，goal/horizon 保留')
  eq(normalizePlayerIntent({ action: '逃跑' }).action, 'flee', '逃跑→flee')
  eq(normalizePlayerIntent({ action: '吃药' }).action, 'heal', '吃药→heal')
  eq(normalizePlayerIntent({ action: '乱写' }).action, 'unknown', '未知动作→unknown')
  eq(normalizePlayerIntent(null).action, 'unknown', '空意图→unknown')
}

/* 4. Wiki 空壳页判定 */
{
  check(isWikiContent('本页面目前没有内容。您可以在本页面搜索…') === false, '空壳 Wiki 页判空')
  check(isWikiContent('史莱姆是饥荒里常见的怪物，怕火，掉落怪物肉。') === true, '正常 Wiki 正文判有效')
  check(isWikiContent('123') === false, '太短的文本判空')
}

/* 5. 人格卡 / 本地起哄 */
{
  const doc = JSON.parse(readFileSync(new URL('../personas/infp.json', import.meta.url), 'utf8'))
  const brief = gamePersonaBrief(doc, '哥哥')
  check(brief.includes('哥哥') && brief.includes('起哄规则'), '人格卡包含称呼和起哄规则')
  check(brief.length <= 500, `人格卡 ≤500 字（实际 ${brief.length}）`)
  /* 🔴 2026-11-16 主人：「为什么你还要在游戏里预设弹幕？」
   *   人格卡只给性格/称呼/行为/风格，绝不再把 game.cheer 的预设台词当「参考口气」塞给模型
   *   —— 模型会照着念，屏幕上就变成预设弹幕。 */
  const synthetic = gamePersonaBrief({ id: 'x', game: { cheerStyle: 'gentle', cheer: ['罐头甲', '罐头乙'] } }, '主人')
  check(!synthetic.includes('罐头甲') && !synthetic.includes('罐头乙'), '人格卡不再带 game.cheer 预设台词（不喂模型罐头句）')
}

/* 6. dHash 汉明距离 */
{
  eq(hammingHex('0000000000000000', '0000000000000001'), 1, 'dHash 汉明距离 = 1')
  eq(hammingHex('ffffffffffffffff', '0000000000000000'), 64, 'dHash 最大距离 = 64')
  eq(hammingHex('bad', '0000000000000000'), 64, '坏 dHash 返回 64')
}

/* 7. 快感知：连续高 diff 产生 motion_burst/flash 事件 */
{
  let t = 1_000_000
  const fakeCapture = {
    start: () => ({ ok: true }),
    stop: () => { },
    isRunning: () => true,
    captureMetrics: async () => ({
      ok: true, at: (t += 60), w: 320, h: 180,
      metrics: { brightness: 0.5, diff: 0.3, motion: 0.3, flash: 0.3, dhash: 'aaaaaaaaaaaaaaaa', blocks: [], hud: [] },
    }),
  }
  const fast = createGameFast({ capture: fakeCapture, now: () => t })
  const events = []
  fast.onEvent((e) => events.push(e.type))
  fast.start({ proc: 'FakeGame', fps: 20 })
  await sleep(280)
  fast.stop()
  check(events.includes('motion_burst'), '高运动 ⇒ motion_burst')
  check(events.includes('flash'), '高亮度变化 ⇒ flash')
  check(fast.state().frames >= 2, '快感知至少跑了两帧')
}

/* 8. 宿主弹幕水库：第一条同步，后续按 1.2s 放；过期不播 */
{
  const dir = mkdtempSync(join(tmpdir(), 'pet-game-v2-'))
  try {
    const scene = { kind: 'game', label: '测试游戏', appId: 'game.test', title: '测试游戏 窗口', proc: 'Game.exe', confidence: 0.9, from: 'fingerprint' }
    const dm = []
    let stale = false
    let variant = 0
    const fakeVision = {
      look: async () => ({
        ok: true, summary: variant ? '史莱姆在右边' : '史莱姆在左边', details: ['史莱姆'], unsure: [], confidence: 0.82, scene: 'game',
        say_lines: variant ? ['四', '五', '六'] : ['一', '二', '三'], say: variant ? '四' : '一', intensity: 0.5, mood: 'calm', event: 'none',
        importance: null, worth: null, player_intent: { action: 'combat', target: '史莱姆', goal: '打它', confidence: 0.8, evidence: '连续两帧' },
        state: {
          time: { phase: 'day', evidence: '右上角时钟', confidence: 0.8 },
          danger: { level: 'none', evidence: '没有怪', confidence: 0.7 },
          vitals: { health: 'high', hunger: 'medium', sanity: 'high', evidence: '图标', confidence: 0.6 },
        },
        frameAgeMs: stale ? 12000 : 500, stale,
      }),
    }
    const hub = createGameHub({
      stateDir: dir,
      cfg: () => ({ petVisionOn: true, petVisionScenes: '*' }),
      perceiver: { observe: async () => ({ fg: { proc: 'Game.exe', title: '测试游戏 窗口' }, metrics: null, tops: [] }) },
      sceneResolver: { resolve: () => scene },
      adapters: { pick: () => ({ adapter: { question: () => '', brief: () => '' } }) },
      vision: fakeVision,
      screenBridge: { start: () => ({ ok: true }), stop: () => { }, state: () => ({ status: 'idle' }), isRunning: () => false },
      persona: () => ({ id: 'infp', name: '小鱼', chat_style: '', game: { cheer: ['小心！'], combat: [], win: [], lose: [] } }),
      getWeb: () => ({}),
      getLlm: () => ({}),
      routeOf: () => ({ provider: 'fake', model: 'fake' }),
      askModel: async () => ({ say: '' }),
      quiet: () => false,
      queueDm: (text, kind, meta) => dm.push({ text, kind, meta: meta || null }),
    })
    await hub.state()
    await hub.create({ name: '测试游戏' })
    await hub.setGuide(false)
    await hub.setChatter(true)
    await hub.setSetting('danmakuDensity', 'normal')
    /* setLive(true) 会异步看第一眼；先等它和水库排空，再清空记录做可重复的节奏断言。 */
    await hub.setLive(true)
    for (let i = 0; i < 200; i++) {
      const s = await hub.state()
      if (!s.live.busy) break
      await sleep(5)
    }
    await sleep(3000)
    dm.length = 0
    variant = 1
    const before = dm.length
    const r = await hub.understandNow({ force: true })
    check(r.ok, '手动理解成功')
    check(dm.length === before + 1, '水库第一条同步上屏')
    /* ⭐ 2026-11-16：normal 节奏 1200 → 800ms，按新值等（留 250ms 余量给 setTimeout）。 */
    await sleep(1050)
    check(dm.length === before + 2, '第二条按 normal 0.8s 节奏上屏')
    await sleep(1100)
    check(dm.length === before + 3, '第三条按节奏上屏')
    const st = await hub.state()
    check(st.understanding && st.understanding.playerIntent && st.understanding.playerIntent.action === 'combat', 'state 返回平滑后的意图')
    check(st.understanding && st.understanding.frameAgeMs === 500, 'state 返回画面年龄')
    /* 过期画面：只记录、不播 */
    stale = true
    const beforeStale = dm.length
    const rs = await hub.understandNow({ force: true })
    check(rs.ok && rs.stale === true, '过期画面仍返回 ok+stale（供背景记录）')
    await sleep(50)
    check(dm.length === beforeStale, '过期画面不播报')
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }
}

/* 9. ⭐ 2026-11-16 看门狗：视觉调用挂住时 liveBusy 必须被强制释放
 *    实机症状：一次 look() 不返回 ⇒ tick 永远 busy ⇒ 画面不再更新、弹幕断供、
 *    队列里全是几分钟前的旧话（主人三条抱怨其实是同一个死锁）。 */
{
  const dir = mkdtempSync(join(tmpdir(), 'pet-game-wd-'))
  try {
    const scene = { kind: 'game', label: '测试游戏', appId: 'game.test', title: '测试游戏 窗口', proc: 'Game.exe', confidence: 0.9, from: 'fingerprint' }
    let hangFirst = true
    let lookCalls = 0
    const fakeVision = {
      look: async () => {
        lookCalls++
        if (hangFirst) {
          /* 模拟 stream 永不结束：永远不 resolve 的 Promise */
          hangFirst = false
          await new Promise(() => { })
        }
        return {
          ok: true, summary: '第二帧正常', details: [], unsure: [], confidence: 0.8, scene: 'game',
          say_lines: ['第二帧'], say: '第二帧', intensity: 0.4, mood: 'calm', event: 'none',
          importance: null, worth: null,
          player_intent: { action: 'idle', target: '', goal: '', confidence: 0.5, evidence: '帧没动' },
          state: { time: { phase: 'day', evidence: '时钟', confidence: 0.8 }, danger: { level: 'none', evidence: '-', confidence: 0.5 }, vitals: { health: 'unknown', hunger: 'unknown', sanity: 'unknown', evidence: '-', confidence: 0 } },
          frameAgeMs: 500, stale: false,
        }
      },
    }
    const hub = createGameHub({
      stateDir: dir,
      log: () => { },
      cfg: () => ({ petVisionOn: true, petVisionScenes: '*' }),
      perceiver: { observe: async () => ({ fg: { proc: 'Game.exe', title: '测试游戏 窗口' }, metrics: null, tops: [] }) },
      sceneResolver: { resolve: () => scene },
      adapters: { pick: () => ({ adapter: { question: () => '', brief: () => '' } }) },
      vision: fakeVision,
      screenBridge: { start: () => ({ ok: true }), stop: () => { }, state: () => ({ status: 'idle' }), isRunning: () => false },
      persona: () => ({ id: 'infp', name: '小鱼', game: { cheer: ['小心！'], combat: [], win: [], lose: [] } }),
      getWeb: () => ({}), getLlm: () => ({}), routeOf: () => ({ provider: 'fake', model: 'fake' }),
      askModel: async () => ({ say: '' }), quiet: () => false, queueDm: () => { },
    })
    await hub.state()
    await hub.create({ name: '测试游戏' })
    await hub.setGuide(false)
    await hub.setLive(true)
    /* 等第一轮（会挂住）占住锁 */
    for (let i = 0; i < 100; i++) {
      const s = await hub.state()
      if (s.live.busy) break
      await sleep(5)
    }
    check((await hub.state()).live.busy === true, '挂住的调用占住了 liveBusy')
    /* 未超时前：仍然 busy，不重复抓图 */
    const busyAgain = await hub.understandNow({ force: true })
    check(busyAgain.code === 'busy', '未超时前第二拍直接 busy 返回')
    check(lookCalls === 1, '未超时前不会重复调视觉')
    /* 把时钟推进超过看门狗阈值 —— 用真实时间等不起，直接改 S 的占用起点 */
    const st = await hub.state()
    check(Number(LIVE_HARD_MS) > 0, '看门狗阈值已导出（' + LIVE_HARD_MS + 'ms）')
    /* 手工把 busySince 往回拨，模拟"已经卡了很久" */
    hub._S.liveBusySince = Date.now() - (LIVE_HARD_MS + 5000)
    const afterWd = await hub.understandNow({ force: true })
    check(afterWd.ok === true, '超过看门狗阈值后锁被强制释放、重新看成功')
    check(lookCalls >= 2, '看门狗放开后确实又调了一次视觉')
    check((await hub.state()).live.busy === false, '正常返回后锁已释放')
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
console.log('游戏陪伴 V2 回归通过 ✅')
