/**
 * tools/pet-playstyle-test.mjs —— 她对「主人怎么玩」的观察 + 说话节奏（离线）
 * ============================================================================
 * 覆盖：
 *   P0 观察：动作画像 / 卡住判定 / 稳定局面 / 画面型摘要重复 / 落盘重载
 *   P1 节奏：同一话题冷却（重复越多冷却越长）/ 稳定局面安静 / 重要信息不吃安静策略
 * 不截图、不联网、不调模型。
 */
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPlaystyleStore, extractFeatures, topicKeyOf } from '../lib/pet-playstyle.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

const TMP = mkdtempSync(join(tmpdir(), 'deskpet-playstyle-'))
let clock = 1000
const now = () => clock

const rec = (o = {}) => ({
  ok: true, summary: '', say: '', say_lines: [], event: 'none', intensity: 0.4,
  importance: null, worth: null, confidence: 0.7,
  player_intent: { action: 'unknown', target: '', confidence: 0, evidence: '' },
  state: null, ...o,
})

console.log('打法观察 + 说话节奏（离线）\n')

/* 1. 特征抽取 */
{
  const f = extractFeatures(rec({
    player_intent: { action: 'combat' }, event: 'danger',
    state: { danger: { level: 'high' }, vitals: { health: 'low' } },
  }), 'combat')
  check(f.action === 'combat' && f.event === 'danger' && f.danger === 'high' && f.health === 'low', '特征抽取：动作/事件/危险/血量')
  check(f.calm === false, '危险局面不算 calm')
  const c = extractFeatures(rec({ event: 'none' }), 'playing')
  check(c.calm === true, '没事发生 + 无危险 = calm')
  const t = topicKeyOf('史莱姆冲过来了！  ')
  check(t.length > 0 && !/[！！\s]/.test(t), '话题键去掉标点空白')
  check(topicKeyOf('史莱姆冲过来了！') === topicKeyOf('史莱姆冲过来了'), '同一句话 → 同一个话题键')
}

/* 2. P0 观察：画像 */
{
  const store = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  for (let i = 0; i < 6; i++) {
    store.observe({
      gameId: 'g1', name: '测试游戏',
      rec: rec({ player_intent: { action: 'explore' }, event: 'none' }),
      screenType: 'playing',
    })
  }
  for (let i = 0; i < 4; i++) {
    store.observe({
      gameId: 'g1', name: '测试游戏',
      rec: rec({ player_intent: { action: 'combat' }, event: 'danger', state: { danger: { level: 'high' } } }),
      screenType: 'combat',
    })
  }
  const snap = store.snapshot('g1')
  check(snap && snap.frames === 10, '帧数被记下来了')
  check(snap.style.dominantAction === 'explore', '主导打法算出来了（探索）')
  check(snap.style.actionMix.length >= 2, '动作分布有明细')
  check(snap.style.dangerShare > 0, '危险占比算得出来')
  check(typeof snap.brief === 'string' && snap.brief.includes('打法'), '有一句人话摘要')
  check(store.snapshot('g2') === null, '没观察过的游戏没有画像（不瞎编）')
}

/* 3. P0 观察：卡住判定 */
{
  const store = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  const same = rec({ summary: '站在矿洞里挖矿，挖不动', player_intent: { action: 'collect' }, event: 'none' })
  store.observe({ gameId: 'g3', rec: same, screenType: 'playing' })
  check(store.snapshot('g3').style.stuck.active === false, '第一帧还不算卡住')
  store.observe({ gameId: 'g3', rec: same, screenType: 'playing' })
  store.observe({ gameId: 'g3', rec: same, screenType: 'playing' })
  check(store.snapshot('g3').style.stuck.active === true, '同一画面连着 3 帧 ⇒ 判定卡住')
  const other = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  other.observe({ gameId: 'g4', rec: rec({ summary: '走到河边', player_intent: { action: 'explore' } }), screenType: 'playing' })
  other.observe({ gameId: 'g4', rec: rec({ summary: '看见一只鸟', player_intent: { action: 'explore' } }), screenType: 'playing' })
  check(other.snapshot('g4').style.stuck.active === false, '画面在变 ⇒ 不算卡住')
}

/* 4. P1：同一话题冷却（重复越多冷却越长） */
{
  const store = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  store.markSpoke({ gameId: 'g5', topic: '小心左边', category: 'chatter' })
  const again = store.shouldSpeak({ gameId: 'g5', topic: '小心左边', category: 'chatter', worth: 0.9 })
  check(again.speak === false && again.reason === 'topic-cooldown', '刚说过的同一个话题 ⇒ 先安静')
  const other = store.shouldSpeak({ gameId: 'g5', topic: '史莱姆来了', category: 'chatter', worth: 0.9 })
  check(other.speak === true, '换了个话题照说')
  clock += 10 * 60 * 1000
  const later = store.shouldSpeak({ gameId: 'g5', topic: '小心左边', category: 'chatter', worth: 0.9 })
  check(later.speak === true, '过了冷却时间 ⇒ 同一话题可以说')
  /* 冷却随重复次数变长 */
  clock = 1000
  const s2 = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  s2.markSpoke({ gameId: 'g6', topic: '快躲', category: 'chatter' })
  const blocked = s2.shouldSpeak({ gameId: 'g6', topic: '快躲', category: 'chatter', worth: 0.9 })
  check(blocked.speak === false, '第二次被冷却挡下')
  const rep = (s2.snapshot('g6').policy.topics || []).find((x) => x.topic === '快躲')
  check(rep && rep.repeat >= 1, '被挡下的次数被记下来（下次冷却更长）')
}

/* 5. P1：稳定局面安静 */
{
  const store = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  for (let i = 0; i < 6; i++) {
    store.observe({ gameId: 'g7', rec: rec({ event: 'none' }), screenType: 'playing' })
  }
  check(store.snapshot('g7').style.stable >= 5, '连续平平安安被记下来了')
  const low = store.shouldSpeak({ gameId: 'g7', topic: '今天天气不错', category: 'chatter', worth: 0.3 })
  check(low.speak === true, '稳定局面 + 低 worth 也照说（游戏不再被 worth 卡）')
  const high = store.shouldSpeak({ gameId: 'g7', topic: '捡到好东西', category: 'chatter', worth: 0.8 })
  check(high.speak === true, '稳定局面但确实有事 ⇒ 照说')
  const unknown = store.shouldSpeak({ gameId: 'g7', topic: '不知道值不值', category: 'chatter', worth: null })
  check(unknown.speak === true, 'worth 未知 ≠ 不值得（不能当 0 处理）')
  const important = store.shouldSpeak({ gameId: 'g7', topic: '快躲', category: 'important', worth: 0.1, important: true })
  check(important.speak === true, '重要信息不吃安静策略')
}

/* 6. 落盘 + 重载不丢 */
{
  const store = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  store.observe({ gameId: 'g8', name: '存档游戏', rec: rec({ player_intent: { action: 'build' } }), screenType: 'playing' })
  store.markSpoke({ gameId: 'g8', topic: '这个位置不错', category: 'chatter' })
  check(existsSync(join(TMP, 'game-playstyle.json')), '画像落盘了')
  const again = createPlaystyleStore({ stateDir: TMP, now, log: () => {} })
  const snap = again.snapshot('g8')
  check(snap && snap.frames === 1, '重载后画像还在')
  check(snap.name === '存档游戏', '重载后游戏名还在')
  check(again.shouldSpeak({ gameId: 'g8', topic: '这个位置不错', category: 'chatter', worth: 0.9 }).speak === false, '重载后冷却也还在')
  const raw = String(readFileSync(join(TMP, 'game-playstyle.log'), 'utf8') || '')
  check(raw.includes('"gameId"'), '流水日志写下来了')
}

try { rmSync(TMP, { recursive: true, force: true }) } catch { }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
