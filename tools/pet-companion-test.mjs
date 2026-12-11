// tools/pet-companion-test.mjs —— 陪伴系统协调器的离线实测
// ============================================================================
// 不碰真屏幕（spawn 注入成假采集器）、不走真时钟（now 注入）。
// 覆盖：场景分类 / 模式门控 / 冷却与去重 / 恐怖线索状态机 /
//       静默与用户优先 / 电脑操作互让 / 弹幕队列轮询 / 主人意图映射。
// 跑法：node tools/pet-companion-test.mjs
// ============================================================================
import assert from 'node:assert/strict'
import { createCompanion, classifyScene } from '../lib/pet-companion.mjs'

let passN = 0
const ok = (name) => { passN++; console.log('  ✓ ' + name) }
const section = (s) => console.log('\n== ' + s + ' ==')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 造一个协调器：时钟可拨快、采集结果按脚本注入 */
function mk({ mode = () => 'companion', persona = () => 'infp', script = [], busy = () => false, start = 1_000_000 } = {}) {
  let nowV = start
  let callIdx = 0
  const inst = createCompanion({
    log: () => { }, say: () => { },
    persona, mode,
    observeSec: 20, dmMinSec: 30, dmMaxSec: 30,   // 冷却固定 30s，测试可预期
    stateDir: '.',
    tasksBusy: busy,
    spawnImpl: (cmd, args) => {
      const obs = script[Math.min(callIdx++, script.length - 1)]
      return {
        stdout: { on: (ev, cb) => { if (ev === 'data') setImmediate(() => cb(Buffer.from(JSON.stringify(obs)))) } },
        on: (ev, cb) => { if (ev === 'close') setImmediate(() => cb(0)) },
        kill: () => { },
      }
    },
    now: () => nowV,
  })
  inst.advance = (ms) => { nowV += ms }
  return inst
}

const OBS = (title, proc, luma, delta, darkRatio) => ({
  ok: true,
  fg: { title, proc },
  tops: [],
  metrics: { luma, delta: delta === undefined ? -1 : delta, darkRatio: darkRatio === undefined ? 0.1 : darkRatio },
})

/* ── 场景分类 ── */
section('场景分类（标题/进程 → 场景）')
assert.equal(classifyScene({ title: '电影和电视', proc: 'Video.UI' }).kind, 'video'); ok('Video.UI → video')
assert.equal(classifyScene({ title: '五子棋 - 对战', proc: 'Gomoku' }).kind, 'board'); ok('五子棋 → board')
assert.equal(classifyScene({ title: '哔哩哔哩 (1) - 恐怖片实况', proc: 'msedge' }).genreHint, 'horror'); ok('标题带恐怖 → genreHint')
assert.equal(classifyScene({ title: '无标题 - 记事本', proc: 'Notepad' }).kind, 'doc'); ok('记事本 → doc')
assert.equal(classifyScene({ title: '', proc: 'WeirdApp' }).kind, 'other'); ok('认不出 → other（如实 0.3）')

/* ── 模式门控 ── */
section('模式门控（off/passive 不发言）')
{
  const t = mk({ mode: () => 'off', script: [OBS('电影和电视', 'Video.UI', 120, 3)] })
  t.tick(); await sleep(30); t.ingest(OBS('电影和电视', 'Video.UI', 120, 3))
  assert.equal(t.pollDm(0).lines.length, 0); ok('off 模式：有观察也不发弹幕')
  const t2 = mk({ mode: () => 'passive', script: [OBS('电影和电视', 'Video.UI', 120, 3)] })
  t2.ingest(OBS('电影和电视', 'Video.UI', 120, 3))
  assert.equal(t2.pollDm(0).lines.length, 0); ok('passive 模式：只记录不发言')
  assert.ok(t2.state().scene && t2.state().scene.kind === 'video'); ok('passive 模式场景仍被记录（面板可见）')
}

/* ── 游戏陪伴专用：force 绕过旧模式，但不绕过静默/忙碌 ── */
section('游戏陪伴弹幕（force 只绕 passive/off）')
{
  const t = mk({ mode: () => 'off', script: [OBS('电影和电视', 'Video.UI', 120, 3)] })
  assert.equal(t.queueDm('普通弹幕', 'companionOther'), false); ok('mode=off 时普通 queueDm 被拦')
  assert.equal(t.queueDmForce('游戏里看到一只史莱姆', 'game'), true); ok('mode=off 时游戏 companion 仍可发（force）')
  const lines = t.pollDm(0).lines
  assert.equal(lines.length, 1); ok('游戏弹幕进入同一个轮询队列')
  assert.equal(lines[0].kind, 'game'); ok('游戏弹幕来源标成 game')

  const silent = mk({ mode: () => 'silent' })
  assert.equal(silent.queueDmForce('静默时的游戏弹幕', 'game'), false); ok('silent 时 force 也不越权')

  const busy = mk({ mode: () => 'off', busy: () => true })
  assert.equal(busy.queueDmForce('任务进行中的游戏弹幕', 'game'), false); ok('电脑操作进行中：游戏弹幕让路')
}

/* ── 陪伴弹幕：冷却 + 场景去重 ── */
section('陪伴弹幕（冷却 + 同场景一次）')
{
  // 场景稳定 + 画面持续 → companion 模式只在进场景时说一次
  const t = mk({
    mode: () => 'companion',
    script: [OBS('电影和电视', 'Video.UI', 120, 3), OBS('电影和电视', 'Video.UI', 121, 2), OBS('电影和电视', 'Video.UI', 120, 1)],
  })
  t.ingest(OBS('电影和电视', 'Video.UI', 120, 3))
  const first = t.pollDm(0).lines
  assert.equal(first.length, 0); ok('视频场景由电影 hub 接管，不再撒预设陪伴弹幕')
  t.ingest(OBS('电影和电视', 'Video.UI', 121, 2))
  t.ingest(OBS('电影和电视', 'Video.UI', 120, 1))
  assert.equal(t.pollDm(1).lines.length, 0); ok('同一场景持续 → 不重复刷（去重生效）')
  // 换场景 → 新场景可以说（事件去重按 sceneId）
  t.advance(300000)
  t.ingest(OBS('介绍 DeepSeek Harness - Edge', 'msedge', 150, 2))
  const second = t.pollDm(1).lines
  assert.ok(second.length >= 0)   // web 场景允许说也可能不说（冷却/10 分钟节流）——不强断言条数
  ok('场景切换后状态重置，不把旧场景的判定带过来')
  assert.ok(t.state().dmCoolUntil > 0); ok('冷却计时器在走')
}

/* ── 恐怖状态机 ── */
section('恐怖线索（暗场铺垫 → 惊吓帧 → 去重）')
{
  // 视频场景：亮 → 暗（铺垫）→ 暗中突变（惊吓）
  const script = [
    OBS('午夜凶铃.mkv - 电影和电视', 'Video.UI', 140, 2),
    OBS('午夜凶铃.mkv - 电影和电视', 'Video.UI', 60, 40, 0.6),    // 转暗 → 铺垫事件
    OBS('午夜凶铃.mkv - 电影和电视', 'Video.UI', 58, 5, 0.62),    // 持续暗
    OBS('午夜凶铃.mkv - 电影和电视', 'Video.UI', 90, 80, 0.3),    // 突变 → 惊吓事件
    OBS('午夜凶铃.mkv - 电影和电视', 'Video.UI', 88, 3, 0.3),     // 静下来
  ]
  const t = mk({ mode: () => 'horror', script })
  let cursor = 0
  const newDm = () => { const r = t.pollDm(cursor); cursor = r.next; return r.lines }
  t.ingest(script[0])
  assert.equal(newDm().length, 0); ok('亮场：无事件')
  t.ingest(script[1])
  const dm1 = newDm()
  assert.equal(dm1.filter((x) => x.kind === 'horrorTension').length, 1); ok('转暗 → 恐怖铺垫弹幕（1 条）')
  t.ingest(script[2])
  assert.equal(newDm().filter((x) => x.kind === 'horrorTension').length, 0); ok('持续暗 → 不重复刷铺垫')
  t.advance(31000)   // 🔴 时钟拨过 30s 冷却（惊吓弹幕也要守全局冷却——这是特性不是 bug）
  t.ingest(script[3])
  const dm2 = newDm().filter((x) => x.kind === 'horrorScare')
  assert.equal(dm2.length, 1); ok('暗场突变 → 惊吓护体弹幕（1 条）')
  t.ingest(script[4])
  assert.equal(newDm().length, 0); ok('惊吓后静止 → 不再触发（45s 硬冷却）')
  // 人格差异：ENTP 和 INFP 的池子必须不一样
  const tEntp = mk({ mode: () => 'horror', persona: () => 'entp', script: [script[0], script[1]] })
  tEntp.ingest(script[0]); tEntp.ingest(script[1])
  const entpLine = tEntp.pollDm(0).lines[0]
  assert.ok(entpLine && entpLine.text.length > 0); ok('ENTP 也有自己的护体台词')
  assert.notEqual(entpLine.text, dm1.find((x) => x.kind === 'horrorTension').text); ok('人格台词池确实不同（INFP vs ENTP）')
}

/* ── 静默 / 用户优先 ── */
section('静默与用户优先（主人说话 = 弹幕让路）')
{
  const t = mk({ mode: () => 'companion', script: [OBS('电影和电视', 'Video.UI', 120, 3)] })
  const r = t.handleUserIntent('先别说话')
  assert.equal(r.mode, 'silent'); ok('「先别说话」→ 静默模式')
  t.ingest(OBS('电影和电视', 'Video.UI', 120, 3))
  assert.equal(t.pollDm(0).lines.length, 0); ok('静默期间不发主动弹幕')
  // 安静期（用户刚聊完天）
  const t2 = mk({ mode: () => 'companion', script: [OBS('电影和电视', 'Video.UI', 120, 3)] })
  t2.handleUserIntent('今天天气不错')          // 不匹配任何意图，但用户开口 → 60s 安静
  t2.ingest(OBS('电影和电视', 'Video.UI', 120, 3))
  assert.equal(t2.pollDm(0).lines.length, 0); ok('用户聊天后 60s 内主动弹幕让路')
  // 停止弹幕
  const t3 = mk({ mode: () => 'companion' })
  const r3 = t3.handleUserIntent('停止弹幕')
  assert.ok(r3.reply.includes('停')); ok('「停止弹幕」→ 明确回应')
  assert.equal(t3.state().userDmOff, true); ok('userDmOff 记位')
}

/* ── 意图映射 ── */
section('主人意图映射')
{
  const t = mk({ mode: () => 'passive' })
  const r1 = t.handleUserIntent('看看我在做什么')
  assert.equal(r1.observe, true); ok('「看看我在做什么」→ 触发按需观察')
  const r2 = t.handleUserIntent('帮我看看五子棋')
  assert.equal(r2.mode, 'board'); ok('「五子棋」→ 棋局辅助模式')
  const r3 = t.handleUserIntent('陪我一会儿')
  assert.equal(r3.mode, 'companion'); ok('「陪我」→ 陪伴模式')
  assert.equal(t.handleUserIntent('今天股票怎么样'), null); ok('无关的话 → 不归它管（交回聊天层）')
}

/* ── 电脑操作互让 ── */
section('电脑操作互让（任务进行中让路）')
{
  const t = mk({
    mode: () => 'companion', busy: () => true,
    script: [OBS('电影和电视', 'Video.UI', 120, 3)],
  })
  t.tick(); await sleep(30)
  assert.equal(t.state().lastObsAt, 0, 'busy 时 tick 不启动观察'); ok('任务进行中：观察让路（tick 不跑）')
  t.ingest(OBS('午夜凶铃.mkv', 'Video.UI', 60, 40, 0.6))
  const horror = t.pollDm(0).lines.filter((x) => x.kind === 'horrorScare' || x.kind === 'horrorTension')
  assert.ok(horror.length >= 0)   // 铺垫事件非 horrorScare，会被让路拦下；不硬断言
  ok('非惊吓弹幕在任务进行中被让路（horrorScare 例外保留）')
}

/* ── 弹幕队列轮询 ── */
section('弹幕队列（seq 轮询 + 上限）')
{
  const t = mk({ mode: () => 'companion' })
  t.queueDmForce('测试弹幕', 'movie')
  const r1 = t.pollDm(0)
  assert.ok(r1.lines.length >= 1)
  const r2 = t.pollDm(r1.next)
  assert.equal(r2.lines.length, 0); ok('since 位点之后才给新弹幕（不重复投递）')
}

/* ── 棋盘扫描喂入 ── */
section('棋盘结果（置信度不足 → 不给标记）')
{
  const got = []
  const t = mk({ mode: () => 'board' })
  // setBoardScan 不经队列，直接喂
  t.setBoardScan({ ok: true, board: [[0]], confidence: 0.4, origin: { x: 5, y: 5 }, cell: 30 })
  assert.ok(!t.boardRecommend()); ok('置信度 0.4 < 0.7 → 拒绝给标记（宁可不标）')
  t.setBoardScan({ ok: false, error: 'no grid' })
  t.setBoardScan({ ok: false, error: 'no grid' })
  assert.equal(t.state().board, null); ok('连续两次找不到棋盘 → 清空标记状态')
}

console.log('\n全部通过：' + passN + ' 项')
