/**
 * tools/pet-feedback-test.mjs —— 反馈学习的离线单测（第四阶段收尾）
 * ============================================================================
 * 主人指令第四阶段：「根据主人反馈调整主动程度」。
 *
 * 这里验证三件事：
 *   ① 负反馈只认"开口后 60 秒内"的点击（半小时后点她是因为别的事）
 *   ② 连续被嫌弃 ⇒ 看片间隔拉长 + 开口门槛提高（有上限，不会永久哑掉）
 *   ③ 主人愿意聊 ⇒ 回基线
 *
 * 全部离线。用法：node tools/pet-feedback-test.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

const F = await import(pathToFileURL(join(root, 'lib', 'pet-feedback.mjs')).href)

console.log('反馈学习（离线）\n')

/* 假时钟：精确控制"60 秒内/外" */
let T = 1_000_000
const mk = () => F.createFeedback({ stateDir: mkdtempSync(join(tmpdir(), 'deskpet-fb-')), log: () => {}, now: () => T })

console.log('1. 负反馈的窗口')
{
  const f = mk()
  f.markOpen('video:potplayer:x', '这段好吓人')
  T += 30_000                     // 30 秒后点她 ⇒ 算否掉这句
  f.markInterrupted()
  const st = f.state()
  eq(st.recent[0].verdict, 'bad', '开口 30 秒内被点 ⇒ 记为负反馈')
  eq([st.badCount, st.goodCount], [1, 0], '计数对得上')
}

{
  const f = mk()
  f.markOpen('video:potplayer:x', '这段好吓人')
  T += 30 * 60_000                // 半小时后点她 ⇒ 不能算这句的账
  f.markInterrupted()
  const st = f.state()
  eq(st.recent[0].verdict, 'none', '开口 30 分钟后才点她 ⇒ **不算**这句的账')
  eq(st.badCount, 0, '负反馈计数为 0（没有冤枉她）')
}

console.log('\n2. 连续被嫌弃 ⇒ 间隔拉长 + 门槛提高')
{
  const f = mk()
  eq(f.gapMultiplier(), 1, '没有反馈时是基线（1 倍）')
  eq(f.confidenceFloor(), 0.5, '门槛基线 0.5')

  /* 开口 → 被点，来三轮 */
  for (let i = 0; i < 3; i++) {
    f.markOpen('k', 't' + i)
    T += 10_000
    f.markInterrupted()
    T += 5_000
  }
  const mult = f.gapMultiplier()
  if (mult > 1) ok(`连续被嫌弃 ⇒ 间隔倍率升到 ${mult} 倍`)
  else bad('被嫌弃了间隔却没变')
  const floor = f.confidenceFloor()
  if (floor > 0.5) ok(`连续被嫌弃 ⇒ 开口门槛升到 ${floor}（宁可少说）`)
  else bad('被嫌弃了门槛却没升')
  if (floor <= 0.65 + 1e-9) ok(`门槛有上限（${floor} ≤ 0.65，不会把她永久哑掉）`)
  else bad('门槛没有上限：' + floor)
  if (mult <= 2.5 + 1e-9) ok(`倍率有上限（${mult} ≤ 2.5）`)
  else bad('倍率没有上限：' + mult)
}

console.log('\n3. 主人愿意聊 ⇒ 回基线')
{
  const f = mk()
  for (let i = 0; i < 3; i++) { f.markOpen('k', 't' + i); T += 10_000; f.markInterrupted(); T += 5_000 }
  if (f.gapMultiplier() > 1) ok('先制造被嫌弃状态（' + f.gapMultiplier() + ' 倍）')
  else bad('前置状态没造出来')
  f.markOpen('k', '最新一句')
  T += 20_000
  f.markEngaged()
  const st = f.state()
  eq(st.goodCount, 1, '正反馈记上了')
  if (f.gapMultiplier() < 2.5) ok(`主人愿意聊 ⇒ 倍率回落（${f.gapMultiplier()}）`)
  else bad('倍率没回落')
  if (f.confidenceFloor() <= 0.5 + 1e-9) ok('门槛回到基线（' + f.confidenceFloor() + '）')
  else bad('门槛没回落：' + f.confidenceFloor())
}

console.log('\n3. 样本太少不动手（一次误点不该把她哑掉）')
{
  const f = mk()
  f.markOpen('k', '唯一一句')
  T += 10_000
  f.markInterrupted()
  eq(f.gapMultiplier(), 1, '只有 1 次记录 ⇒ 倍率保持 1（证据不够不动手）')
  const st = f.state()
  eq(st.recent[0].verdict, 'bad', '（记录本身还是记着的，只是先不调整）')
}

console.log('\n4. 重载不丢记忆（从 feedback.jsonl 回放）')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-fb2-'))
  const a = F.createFeedback({ stateDir: dir, log: () => {}, now: () => T })
  for (let i = 0; i < 3; i++) {
    a.markOpen('k' + i, 't' + i)
    T += 10_000
    a.markInterrupted()
    T += 5_000
  }
  if (a.gapMultiplier() > 1) ok(`实例 A 记住了被嫌弃（${a.gapMultiplier()} 倍）`)
  else bad('前置状态没造出来')
  /* 新实例 = 插件热重载后的她：同一份 feedback.jsonl */
  const b = F.createFeedback({ stateDir: dir, log: () => {}, now: () => T })
  if (b.gapMultiplier() > 1) ok(`重载后从 jsonl 回放，学习没丢（${b.gapMultiplier()} 倍）`)
  else bad('重载后反馈记忆清零了 —— 主人点十次也白点')
  const sb = b.state()
  if (sb.recent.length >= 3) ok(`回放了 ${sb.recent.length} 次开口的结局`)
  else bad('回放不完整：' + sb.recent.length)
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
}

console.log('\n5. 接线（写好不用 = 白写）')
{
  const idx = (await import('node:fs')).readFileSync(join(root, 'index.js'), 'utf8')
  const per = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-perceive.mjs'), 'utf8')
  if (/createFeedback\(/.test(idx)) ok('index.js 创建了反馈模块')
  else bad('反馈模块没接进 index.js')
  if (/feedback\.markInterrupted\(\)/.test(idx)) ok('点她那条路调的是 markInterrupted()（真 API）')
  else bad('点击没有记负反馈（或调了不存在的方法名 —— 被 try/catch 吞掉的那种错）')
  /* 🔴 曾经踩过：想记负反馈却调了一个**不存在的方法名**，TypeError 被
   *    try/catch 吃掉，grep 测试照样绿。所以这里断言：源码里不许再出现
   *    对 feedback 对象调用"mark 开头 + 单引号"的形状（真 API 是 markInterrupted）。 */
  if (!/feedback\.mark\('/.test(idx)) ok('没有调用不存在的 feedback 方法（那种错会被 try/catch 吞掉）')
  else bad('存在对不存在方法的调用 —— 错误会被吞掉')
  if (/feedback\.markEngaged\(\)/.test(idx)) ok('聊天入口记了正反馈')
  else bad('聊天没有记正反馈')
  if (/deps\.feedback\.gapMultiplier\(\)/.test(per) || /feedback\.gapMultiplier\(\)/.test(per)) ok('perceiver 用倍率调整看片间隔')
  else bad('perceiver 没用倍率')
  if (/confFloor\(\)/.test(per)) ok('perceiver 的开口门槛是动态的（不再写死 0.5）')
  else bad('开口门槛还是写死的')
  if (/deps\.feedback\.markOpen/.test(per)) ok('每次开口都记了一笔（否则没有可调整的依据）')
  else bad('开口没有记录')
  /* ⭐ 互动画像：结局喂给记忆，按场景类型攒（可靠证据，不从截图猜） */
  if (/learnInteraction/.test(idx) && /onVerdict/.test(idx)) ok('点她/找她聊的结局喂给了记忆的互动画像（owner.traits）')
  else bad('互动画像没接上 —— 主人的偏好没法积累')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 反馈学习没守住。'); process.exit(1) }
console.log('反馈学习全过 ✅')
process.exit(0)
