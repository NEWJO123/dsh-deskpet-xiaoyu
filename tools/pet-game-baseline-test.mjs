/**
 * tools/pet-game-baseline-test.mjs —— 通用游戏观察 / 事件 / 基线评分（离线）
 * ============================================================================
 * 这份测试不碰真屏幕、不调视觉模型、不联网。
 * 它守三件事：
 *   ① GameObservation 的字段归一化：数字/文本/颜色/unknown 不混；
 *   ② 通用事件检测：场景变化 / 闪光 / 暗部 / 读数变化 / 模型事件 / 静止；
 *   ③ 基线评分公式：场景、菜单、数值、事件、unknown 都能算出可比较的数字。
 *
 * 末尾会打印一份**合成样例基线**。它是测试夹具，不是真实游戏精度；
 * 真实精度要拿录制帧跑同一套函数，见 formatBaselineReport 的输入格式。
 */
import { createSceneResolver } from '../lib/scene.mjs'
import {
  buildGameObservation, detectGameEvents, inferScreenKind, observationSummary, regionToField,
} from '../lib/pet-game-observation.mjs'
import {
  evaluateGameBaseline, formatBaselineReport, scoreEventCases, scoreNumericCases,
  scoreSceneCases, scoreScreenCases, scoreUnknownCases,
} from '../lib/pet-game-eval.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}（${JSON.stringify(a)}）`)

const liveOf = (proc, regions = {}) => ({
  status: 'active', active: true, ageMs: 400, intervalMs: 900, proc,
  latest: { ok: true, active: true, proc, title: proc, regions },
})

console.log('通用游戏观察基线（离线）\n')

/* 1. 字段归一化 */
{
  const n = regionToField('time', { label: '时钟', text: '第2天', digits: [2], colors: { yellow: 0.4 } })
  check(n.kind === 'number' && n.value === 2 && n.source === 'hud' && n.confidence > 0.8, '单个数字 → number/hud')
  const multi = regionToField('ammo', { text: '12/30', digits: [12, 30] })
  check(multi.kind === 'numbers' && Array.isArray(multi.value) && multi.value[0] === 12, '多个数字 → numbers')
  const color = regionToField('health', { label: '血量', colors: { red: 0.6, dark: 0.2 } })
  check(color.kind === 'color' && color.value === null && color.colors.red === 0.6, '只有颜色 → color（不假装是血量）')
  const unknown = regionToField('sanity', {})
  check(unknown.kind === 'unknown' && unknown.confidence === 0, '没有读数 → unknown，不硬编')
}

/* 2. GameObservation：桥 + 视觉合并 */
{
  const live = liveOf('Hades.exe', {
    time: { label: '时钟', text: '第2天', digits: [2], luma: 80 },
    ammo: { label: '弹药', text: '12/30', digits: [12, 30] },
    health: { label: '血量', colors: { red: 0.6, dark: 0.2 } },
  })
  const scene = { appId: 'game.hades', kind: 'game', label: 'Hades', proc: 'Hades.exe', title: 'Hades', confidence: 0.7 }
  const vision = {
    ok: true, summary: '战斗中，血条有点危险', event: 'combat', confidence: 0.8,
    state: {
      time: { phase: 'day', evidence: '右上角时钟', confidence: 0.9 },
      danger: { level: 'high', evidence: '怪很多', confidence: 0.8 },
      vitals: { health: 'medium', hunger: 'high', sanity: 'unknown', evidence: '图标', confidence: 0.7 },
    },
    unsure: ['饥饿看不清'],
  }
  const obs = buildGameObservation({ scene, live, vision, source: 'vision-calibration', at: 1000 })
  check(obs.ok && obs.schemaVersion === 1, 'observation 有版本号')
  check(obs.fresh === true, '活跃桥 → fresh=true')
  check(obs.game.appId === 'game.hades' && obs.game.label === 'Hades', 'GameObservation 带游戏身份')
  check(obs.fields.time.kind === 'number' && obs.fields.time.value === 2, '桥数字进入 fields.time')
  check(obs.fields.ammo.value.join('/') === '12/30', '多数字进入 fields.ammo')
  check(obs.fields.time_phase.value === 'day', '视觉 time.phase 进入同一份观察')
  check(obs.fields.danger.value === 'high', '视觉 danger 进入同一份观察')
  check(obs.fields.health.value === 'medium', '视觉 vitals 可覆盖未标定的颜色比例')
  check(obs.screen.type === 'combat', '视觉 event=combat → screen=combat')
  check(obs.unknown.includes('饥饿看不清'), '视觉 unsure 进 unknown')
  check(observationSummary(obs).includes('Hades') && observationSummary(obs).includes('unknown') === false, '观察摘要可读')
}

/* 3. 场景/菜单推断 */
{
  const menu = inferScreenKind({ vision: { ok: true, summary: '主菜单：开始游戏 / 继续游戏' } })
  check(menu.type === 'menu', '主菜单文字 → menu')
  const bag = inferScreenKind({ vision: { ok: true, summary: '打开了背包，物品栏里有木头' } })
  check(bag.type === 'menu', '背包/物品栏 → menu')
  const battle = inferScreenKind({ vision: { ok: true, summary: '怪物冲过来', event: 'combat' } })
  check(battle.type === 'combat', 'event=combat → combat')
  const cut = inferScreenKind({ vision: { ok: true, summary: '过场动画', event: 'cutscene' } })
  check(cut.type === 'cutscene', 'event=cutscene → cutscene')
  const playing = inferScreenKind({ live: { active: true } })
  check(playing.type === 'playing', '桥 active → playing')
  const unknown = inferScreenKind({})
  check(unknown.type === 'unknown' && unknown.confidence === 0, '没证据 → unknown')
}

/* 4. 事件检测 */
{
  const base = liveOf('Game.exe', { time: { label: '时钟', text: '1', digits: [1], luma: 50, colors: { dark: 0.1 } } })
  const sceneChange = detectGameEvents(base, liveOf('Other.exe', { time: { text: '1', digits: [1], luma: 50 } }))
  check(sceneChange.some((e) => e.type === 'scene_change'), '进程变化 → scene_change')
  const flash = detectGameEvents(base, liveOf('Game.exe', { time: { text: '1', digits: [1], luma: 90, colors: { dark: 0.1 } } }))
  check(flash.some((e) => e.type === 'flash'), '亮度跳变 → flash')
  const dark = detectGameEvents(base, liveOf('Game.exe', { time: { text: '1', digits: [1], luma: 50, colors: { dark: 0.5 } } }))
  check(dark.some((e) => e.type === 'darkness'), '暗部增加 → darkness')
  const hud = detectGameEvents(base, liveOf('Game.exe', { time: { text: '2', digits: [2], luma: 50, colors: { dark: 0.1 } } }))
  check(hud.some((e) => e.type === 'hud_change'), 'OCR 读数变化 → hud_change')
  const vision = detectGameEvents(base, base, { vision: { event: 'boss', confidence: 0.9 } })
  check(vision.some((e) => e.type === 'vision_event' && e.event === 'boss'), '模型事件 → vision_event')
  const still = detectGameEvents(base, base, { sinceChangeMs: 9000 })
  check(still.some((e) => e.type === 'static'), '长时间无变化 → static')
  check(detectGameEvents(base, base).length === 0, '没有变化就不造事件')
}

/* 5. 评分公式：用已知答案验算，不依赖真画面 */
{
  const scene = scoreSceneCases([
    { id: 'a', expected: { appId: 'game.a', kind: 'game' }, actual: { appId: 'game.a', kind: 'game' } },
    { id: 'b', expected: { appId: 'game.b', kind: 'game' }, actual: { appId: 'other', kind: 'other' } },
  ])
  eq([scene.total, scene.correct, scene.accuracy], [2, 1, 0.5], '场景评分：2 中 1')

  const screen = scoreScreenCases([
    { expected: { type: 'menu' }, actual: { type: 'menu' } },
    { expected: { type: 'combat' }, actual: { type: 'playing' } },
  ])
  eq([screen.total, screen.correct], [2, 1], '菜单评分：2 中 1')

  const numeric = scoreNumericCases([
    { expected: { time: 2 }, actual: { fields: { time: { kind: 'number', value: 2 } } } },
    { expected: { health: 100 }, actual: { fields: { health: { kind: 'unknown', value: null } } } },
  ])
  eq([numeric.total, numeric.correct, numeric.unknown], [2, 1, 1], '数值评分：未知不算对')

  const events = scoreEventCases([
    { expected: [{ type: 'flash' }, { type: 'hud_change' }], actual: [{ type: 'flash' }, { type: 'static' }] },
  ])
  eq([events.tp, events.fp, events.fn], [1, 1, 1], '事件评分：TP/FP/FN')
  check(Math.abs(events.precision - 0.5) < 1e-9 && Math.abs(events.recall - 0.5) < 1e-9, '事件 precision/recall 公式')

  const unknown = scoreUnknownCases([
    { expectedUnknown: ['health'], actual: { unknown: ['health'], fields: {} } },
    { expectedUnknown: ['hunger'], actual: { unknown: [], fields: {} } },
  ])
  eq([unknown.expected, unknown.found], [2, 1], 'unknown 评分：2 中 1')
}

/* 6. 当前实现的合成基线（不是真实游戏精度；真实数据用同一函数跑） */
{
  const resolver = createSceneResolver()
  const knownDefs = [
    ['donotstarve', { proc: 'dontstarve_steam', title: "Don't Starve" }, { appId: 'game.donotstarve', kind: 'game' }],
    ['minecraft', { proc: 'java', title: 'Minecraft 1.20' }, { appId: 'game.mine', kind: 'game' }],
    ['solitaire', { proc: 'ApplicationFrameHost', title: 'Solitaire & Casual Games' }, { appId: 'game.solitaire', kind: 'game' }],
  ]
  const unseenDefs = [
    ['hades', { proc: 'Hades.exe', title: 'Hades' }],
    ['elden-ring', { proc: 'eldenring.exe', title: 'ELDEN RING' }],
    ['stardew', { proc: 'stardewvalley.exe', title: 'Stardew Valley' }],
  ]
  const sceneCases = knownDefs.map(([id, fg, expected]) => ({ id, expected, actual: resolver.resolve(fg) }))
  const unseenCases = unseenDefs.map(([id, fg]) => ({ id, expected: { appId: 'game.unknown', kind: 'game' }, actual: resolver.resolve(fg) }))

  const screenCases = [
    { id: 'menu', expected: { type: 'menu' }, actual: inferScreenKind({ vision: { ok: true, summary: '主菜单：开始游戏' } }) },
    { id: 'combat', expected: { type: 'combat' }, actual: inferScreenKind({ vision: { ok: true, summary: '战斗中', event: 'combat' } }) },
    { id: 'cutscene', expected: { type: 'cutscene' }, actual: inferScreenKind({ vision: { ok: true, summary: '过场', event: 'cutscene' } }) },
    { id: 'result', expected: { type: 'result' }, actual: inferScreenKind({ vision: { ok: true, summary: '胜利', event: 'win' } }) },
    { id: 'playing', expected: { type: 'playing' }, actual: inferScreenKind({ live: { active: true } }) },
    { id: 'unknown', expected: { type: 'unknown' }, actual: inferScreenKind({}) },
  ]

  const live = liveOf('Hades.exe', {
    time: { label: '时钟', text: '第2天', digits: [2], luma: 80 },
    ammo: { label: '弹药', text: '12/30', digits: [12, 30] },
  })
  const obs = buildGameObservation({
    scene: { appId: 'game.hades', kind: 'game', label: 'Hades' }, live, source: 'vision-calibration', at: 1000,
    vision: { ok: true, summary: '战斗中', event: 'combat', confidence: 0.8, state: { time: { phase: 'day', confidence: 0.9 }, vitals: { health: 'medium', hunger: 'high', confidence: 0.7 } } },
  })
  const numericCases = [
    { id: 'obs', expected: { time: 2, ammo: [12, 30], time_phase: 'day', health: 'medium', hunger: 'high' }, actual: obs },
  ]

  const eventCases = [
    { id: 'scene', expected: [{ type: 'scene_change' }], actual: detectGameEvents(liveOf('A.exe', {}), liveOf('B.exe', {})) },
    { id: 'flash', expected: [{ type: 'flash' }], actual: detectGameEvents(liveOf('G.exe', { time: { luma: 10 } }), liveOf('G.exe', { time: { luma: 60 } })) },
    { id: 'dark', expected: [{ type: 'darkness' }], actual: detectGameEvents(liveOf('G.exe', { time: { colors: { dark: 0.1 } } }), liveOf('G.exe', { time: { colors: { dark: 0.5 } } })) },
    { id: 'hud', expected: [{ type: 'hud_change' }], actual: detectGameEvents(liveOf('G.exe', { time: { text: '1', digits: [1] } }), liveOf('G.exe', { time: { text: '2', digits: [2] } })) },
    { id: 'vision', expected: [{ type: 'vision_event', event: 'boss' }], actual: detectGameEvents(liveOf('G.exe', {}), liveOf('G.exe', {}), { vision: { event: 'boss', confidence: 0.9 } }) },
    { id: 'static', expected: [{ type: 'static' }], actual: detectGameEvents(liveOf('G.exe', {}), liveOf('G.exe', {}), { sinceChangeMs: 9000 }) },
  ]

  const unknownCases = [
    { id: 'missing', expectedUnknown: ['health'], actual: buildGameObservation({ live: liveOf('G.exe', { health: {} }) }) },
    { id: 'unsure', expectedUnknown: ['不确定'], actual: { unknown: ['不确定'], fields: {} } },
  ]

  const baseline = evaluateGameBaseline({
    scene: sceneCases, unseen: unseenCases, screen: screenCases,
    numeric: numericCases, events: eventCases, unknown: unknownCases,
  })
  check(baseline.scene.correct === 3 && baseline.scene.total === 3, '合成基线：已知游戏 3/3')
  check(baseline.unseen.correct === 0 && baseline.unseen.total === 3, '合成基线：未收录游戏 0/3（真实缺口）')
  check(baseline.screen.correct === 6 && baseline.screen.total === 6, '合成基线：菜单/场景 6/6')
  check(baseline.numeric.correct === 5 && baseline.numeric.total === 5, '合成基线：数值字段 5/5')
  check(baseline.events.tp === 6 && baseline.events.fp === 0 && baseline.events.fn === 0, '合成基线：事件 6/6 无漏报')
  check(baseline.unknown.found === 2 && baseline.unknown.expected === 2, '合成基线：unknown 2/2')
  console.log('\n合成样例基线：')
  console.log(formatBaselineReport(baseline))
  console.log('（注意：这是测试夹具，不是真实游戏精度；真实精度用同一组函数跑录制帧。）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
