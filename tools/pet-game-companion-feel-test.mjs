// tools/pet-game-companion-feel-test.mjs
// 游戏陪伴「强烈感」回归：连续帧都要能出弹幕；重要信息固定停留 + 语音播报。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGameHub, gameHoldMsFor } from '../lib/pet-game.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('游戏陪伴（强烈感 / 重要信息播报）\n')

const dir = mkdtempSync(join(tmpdir(), 'pet-game-feel-'))
try {
  const fakeScene = {
    kind: 'game', label: '测试游戏', appId: 'game.test', title: '测试游戏 窗口',
    proc: 'Game.exe', confidence: 0.8, from: 'fingerprint',
  }
  let visionSayLines = ['初始观察']
  let visionEvent = 'none'
  let visionImportance = null
  let visionIntensity = 0.4
  let visionSummary = '一只红色史莱姆在左边'
  const heartCalls = []
  const dm = []
  const speech = []

  const fakeVision = {
    look: async () => ({
      ok: true,
      summary: visionSummary,
      details: ['史莱姆'],
      unsure: [],
      confidence: 0.82,
      scene: 'game',
      say: visionSayLines[0] || '',
      say_lines: visionSayLines.slice(),
      intensity: visionIntensity,
      mood: 'excited',
      event: visionEvent,
      importance: visionImportance,
      worth: null,
      state: {
        time: { phase: 'day', evidence: '右上角钟盘', confidence: 0.8 },
        danger: { level: 'none', evidence: '没有怪', confidence: 0.8 },
        vitals: { health: 'high', hunger: 'medium', sanity: 'high', evidence: '图标', confidence: 0.6 },
      },
    }),
  }

  const fakeWeb = {
    search: async () => ({
      ok: true,
      content: '史莱姆怕火，先用火把。',
      sources: [{ url: 'https://example.com/guide', title: '史莱姆攻略', snippet: '史莱姆怕火' }],
    }),
    fetch: async () => ({ url: '', statusCode: 200, body: { kind: 'html', content: '' }, truncated: false }),
  }

  /* ⭐ 2026-11-16 分人格：persona 可切换，测「不同人格战斗行为不同」。 */
  let curPersona = { id: 'infp', name: 'INFP · 治愈小鱼', chat_style: '柔软、关心人、句尾带～', game: { cheerStyle: 'gentle' } }
  /* ⭐ 2026-11-16 主人：「为什么你还要在游戏里预设弹幕？」——
   *   快感知事件以前会订阅 onEvent 并抽人格预设台词。现在必须**一个监听都不注册**，
   *   事件只作为视觉 prompt 的本地读数（fastPerceptLine 读 eventsSince），不生成文字。 */
  const fastListeners = []
  const fakeFast = {
    isRunning: () => false,
    start: () => ({ ok: true }),
    stop: () => { },
    state: () => ({ running: false }),
    latest: () => null,
    eventsSince: () => [],
    onEvent: (fn) => { fastListeners.push(fn); return () => { } },
  }

  const hub = createGameHub({    stateDir: dir,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*' }),
    perceiver: { observe: async () => ({ fg: { proc: 'Game.exe', title: '测试游戏 窗口' }, metrics: null, tops: [] }) },
    sceneResolver: { resolve: (fg) => (/Game\.exe/i.test(String(fg && fg.proc)) ? fakeScene : { kind: 'other', label: '其他', appId: 'unknown', confidence: 0.3, title: '', proc: '' }) },
    adapters: { pick: () => ({ adapter: { question: () => '请描述画面', brief: () => '游戏画面' } }) },
    vision: fakeVision,
    fast: fakeFast,
    screenBridge: {
      start: () => ({ ok: true }), stop: () => { },
      state: () => ({ status: 'idle', active: false, ageMs: null, intervalMs: 900, latest: null }),
      isRunning: () => false,
    },
    persona: () => curPersona,
    getWeb: () => fakeWeb,
    getLlm: () => ({}),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    askModel: async () => ({ say: '史莱姆怕火，先用火把打它 [网络1]' }),
    /* 仿真「关系心脏」：旧代码用 urgency 0.8 ⇒ 这里会按 4 分钟冷却拒绝；
       新代码必须用 ≥0.9 的紧急度，才能让游戏连续陪伴说下去。 */
    heart: {
      shouldSpeak: ({ kind, urgency } = {}) => {
        heartCalls.push({ kind, urgency: Number(urgency) || 0 })
        return Number(urgency) >= 0.9 ? { ok: true, reason: 'ok' } : { ok: false, reason: 'cooldown' }
      },
      markSpoke: () => { }, observe: () => { },
    },
    queueDm: (t, k, meta) => dm.push({ text: String(t), kind: k, meta: meta || null }),
    queueSpeech: (item) => speech.push(item),
    quiet: () => false,
  })

  await hub.state()   // 先刷新场景，下面 create 才能把档案绑定到这个测试游戏
  check(fastListeners.length === 0, '快感知不再注册任何 onEvent 监听（事件不生成预设台词）')
  check(typeof hub.speakLocalReaction === 'undefined', 'speakLocalReaction 已从 hub 移除（无处抽预设）')
  const created = await hub.create({ name: '测试游戏' })
  check(created.ok, '建立测试游戏档案')
  await hub.setGuide(false)
  await hub.setLive(true)
  for (let i = 0; i < 200 && (await hub.state()).live.busy; i++) await sleep(5)

  /* ① 连续两帧都必须能出弹幕（旧代码：第二帧被 observe 4 分钟冷却吞掉） */
  visionSayLines = ['史莱姆来啦！']
  visionIntensity = 0.55
  const before1 = dm.length
  await hub.understandNow()
  check(dm.length > before1, '第一帧游戏吐槽进弹幕队列')
  check(heartCalls.some((x) => x.urgency >= 0.9), '游戏说话用 ≥0.9 紧急度过心脏（不吃 4 分钟 observe 冷却）')
  visionSayLines = ['它跳过来了，快躲！']
  const before2 = dm.length
  await hub.understandNow()
  check(dm.length > before2, '紧接着的第二帧游戏吐槽也能出（不会被旧冷却整段吞掉）')

  /* ② 重要信息：走语音队列 + top 固定停留。
   * ⭐⭐ 2026-11-16 分人格战斗策略（主人：「每种人格的小鱼会怎样做」）：
   *   这一局是 INFP（gentle）—— 战斗时**不念模型的战术句**（怕误导），
   *   只念 1 句模型看到的陪伴话（不是预设！localCheer 已整段删除）；其余句子照常进弹幕。
   *   所以这里断言：Boss 帧语音里**有 1 条 gameInfo**，带 top/holdMs，
   *   且 INFP 下**不硬塞「注意」以外的战术长句**。
   *   （ESTJ 会念战术句的对照见 ②b） */
  visionSayLines = ['Boss 来了！', '快躲开！']
  visionEvent = 'boss'
  visionImportance = 0.9
  visionIntensity = 0.95
  const beforeSpeech = speech.length
  await hub.understandNow()
  await sleep(300)
  const info = speech.slice(beforeSpeech).filter((x) => x.kind === 'gameInfo')
  check(info.length >= 1, '重要战斗帧至少有语音进队列（不再哑巴）')
  check(info[0] && info[0].meta && info[0].meta.form === 'top' && Number(info[0].meta.holdMs) >= 3000, '第一条重要信息用 top 固定形态且 holdMs ≥ 3 秒')
  /* INFP 是 gentle：combat 不念模型战术句 ⇒ 语音条数 ≤ 2（至多 1 句陪伴话） */
  check(info.length <= 2, 'INFP（gentle）战斗时不念一串战术句（只本地配合）')

  /* ②b ⭐ 分人格对照：ESTJ（commanding）战斗时**会念模型的战术句** —— 她本来就是教练型。 */
  curPersona = {
    id: 'estj', name: 'ESTJ · 法官小鱼', chat_style: '结论先行、讲证据',
    game: { cheerStyle: 'commanding', combat: ['攻击，不要停。'] },
  }
  const beforeEstj = speech.length
  visionSayLines = ['Boss 来了！', '先清小怪再打大的。']
  visionEvent = 'boss'
  visionImportance = 0.9
  visionIntensity = 0.95
  await hub.understandNow()
  await sleep(300)
  const estjSpeech = speech.slice(beforeEstj).filter((x) => x.kind === 'gameInfo')
  check(estjSpeech.length >= 1, 'ESTJ（commanding）战斗时会念语音')
  /* ESTJ 允许念模型战术句（policy.speakModel=true），且 important 走 top */
  check(estjSpeech.some((x) => x.meta && x.meta.form === 'top'), 'ESTJ 战斗语音有 top 固定形态')
  /* 还原 INFP，别影响后面的用例 */
  curPersona = { id: 'infp', name: 'INFP · 治愈小鱼', chat_style: '柔软、关心人、句尾带～', game: { cheerStyle: 'gentle' } }

  /* ③ 自动攻略：默认 gameBubble=false 时也要有语音，且固定停留 */
  visionSayLines = ['旁边有个火堆']
  visionEvent = 'none'
  visionImportance = null
  visionIntensity = 0.4
  visionSummary = '史莱姆在左边'
  const beforeGuide = speech.length
  await hub.setGuide(true)
  /* setGuide(true) 会立刻看一眼并跑自动攻略；等它跑完再看队列。 */
  for (let i = 0; i < 300; i++) {
    const st = await hub.state()
    if (!st.live.busy && !st.guide.busy) break
    await sleep(10)
  }
  const guideLook = await hub.understandNow({ force: true }).catch(() => null)
  if (guideLook && guideLook.ok === false) console.log('  · guide look skipped:', guideLook.code || guideLook.error || '')
  for (let i = 0; i < 300; i++) {
    const st = await hub.state()
    if (!st.live.busy && !st.guide.busy) break
    await sleep(10)
  }
  await sleep(120)
  const guide = speech.slice(beforeGuide).filter((x) => x.kind === 'gameGuide')
  check(guide.length >= 1, '自动攻略走语音播报（不依赖 gameBubble）')
  check(guide.every((x) => x.meta && x.meta.form === 'top' && Number(x.meta.holdMs) >= 3000), '攻略弹幕固定停留 ≥3 秒')

  /* ④ holdMs 计算：短句 3 秒起，长句封顶 8 秒 */
  check(gameHoldMsFor('短') === 3000, '短句 holdMs 至少 3 秒')
  check(gameHoldMsFor('这是一条非常非常长的重要信息，需要主人慢慢看清楚每一个字，不能让它一眨眼就飞过去。') === 8000, '长句 holdMs 封顶 8 秒')
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
