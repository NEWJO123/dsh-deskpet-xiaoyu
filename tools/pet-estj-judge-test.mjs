/**
 * tools/pet-estj-judge-test.mjs —— ESTJ 法官小鱼（离线）
 * 守：
 *   ① 只有 ESTJ 的 court 配置才开庭；
 *   ② 视频/游戏才触发，视觉关着不判；
 *   ③ 判词包含“案号 + 几条 + 罪名 + 判决 + 勿学”，不冒充真实法律；
 *   ④ 冷却/证据不足不硬判；
 *   ⑤ 2026-11-15 判词内容升级：三套模板轮换、案号连续、累犯加罚、卷宗落盘。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { judgeLineOf, judgeCaseOf, penaltyOf, createJudge } from '../lib/pet-judge.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

const estj = JSON.parse(readFileSync(join(root, 'personas', 'estj.json'), 'utf8'))
console.log('ESTJ 法官小鱼（离线）\n')

console.log('1. 判词格式（含案号/条数/罪名/判决/提醒）')
{
  const line = judgeLineOf({
    count: 3,
    crimes: [{ name: '危险驾驶', fact: '闯红灯' }, { name: '扰乱秩序' }, { name: '教坏小鱼' }],
    verdict: '罚大白饭三碗',
    warning: '本鱼法庭纯属娱乐，请勿模仿',
  }, 'video')
  check(line.includes('第1庭') && line.includes('3条') && line.includes('危险驾驶') && line.includes('罚大白饭三碗'), `包含案号/条数/罪名/判决：${line}`)
  check(/看个乐子|不照此办理/.test(line), '包含退庭口头禅式的提醒')
  check(line.length <= 118, '判词不超过 118 字（能进气泡）')
  check(line.includes('闯红灯'), '第一条罪状带上画面事实（闯红灯）')
  const game = judgeLineOf({ count: 1, crimes: [{ name: '游戏内飙车' }], verdict: '罚大白饭一碗' }, 'game')
  check(game.includes('游戏里的事') && game.includes('现实不照此办理') && !game.includes('现实判刑'), '游戏场景明确是游戏内、不冒充现实判刑')
}

console.log('\n2. 三套模板轮换 + 量刑阶梯')
{
  const base = { count: 2, crimes: [{ name: '扰乱秩序' }], verdict: '', severity: 1 }
  const l1 = judgeCaseOf(base, 'video', { caseNo: 1 }).line
  const l2 = judgeCaseOf(base, 'video', { caseNo: 2 }).line
  const l3 = judgeCaseOf(base, 'video', { caseNo: 3 }).line
  check(/^第1庭开庭/.test(l1), '第 1 庭用「开庭」模板：' + l1)
  check(/^本庭受理第2号案/.test(l2), '第 2 庭用「受理」模板：' + l2)
  check(/^第3庭。被告所犯/.test(l3), '第 3 庭用「训诫」模板：' + l3)
  check(penaltyOf(1) === '警告一次，记录在案', '1 条 → 警告记录')
  check(penaltyOf(2) === '罚大白饭两碗', '2 条 → 罚两条')
  check(penaltyOf(3) === '罚大白饭五碗，闭庭思过', '3 条 → 罚五条闭庭')
  check(penaltyOf(2, { repeat: true }) === '罚大白饭五碗，闭庭思过', '累犯加罚一档')
  check(penaltyOf(1, { severity: 3 }) === '罚大白饭两碗', '严重度 3 加罚一档')
  const rep = judgeCaseOf(base, 'video', { caseNo: 4, repeatNames: ['扰乱秩序'] }).line
  check(rep.includes('累犯加罚'), '同名罪状在最近几庭出现过 → 标累犯：' + rep)
  /* 🔴 2026-11-15 内容 bug：累犯时模型给「罚两条」不能原样采用（标了加罚却没加）。 */
  const repWithVerdict = judgeCaseOf({ ...base, verdict: '罚大白饭两碗' }, 'video', { caseNo: 5, repeatNames: ['扰乱秩序'] }).line
  check(repWithVerdict.includes('罚大白饭五碗') && !repWithVerdict.includes('罚大白饭两碗'), '累犯时真的加罚（模型短句被量刑阶梯覆盖）：' + repWithVerdict)
}

console.log('\n3. 触发闸 + 案号连续 + 卷宗')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-judge-'))
  const calls = []
  const vision = {
    async look(opts) {
      calls.push(opts)
      return {
        ok: true, summary: '画面里一辆车闯红灯', count: 2, severity: 2,
        crimes: [{ name: '危险驾驶', fact: '闯红灯' }, { name: '扰乱秩序', fact: '按喇叭' }],
        verdict: '罚大白饭两碗', warning: '本鱼法庭纯属娱乐，请勿模仿',
      }
    },
  }
  let clock = 1_800_000_000_000
  const j = createJudge({ vision, now: () => clock, cooldownMs: 180_000, stateDir: dir })
  const activity = { kind: 'watching_video', title: '测试视频', detail: '测试视频' }
  const r = await j.judge({ activity, persona: estj, personaBrief: '法官小鱼' })
  check(r.ok && r.line.includes('2条'), '视频场景能开庭')
  check(r.caseNo === 1, '第一庭案号 = 1')
  check(calls.length === 1 && calls[0].mode === 'judge' && calls[0].sceneKind === 'video', '走的是 vision.look({mode:judge})')
  clock += 1000
  const again = await j.judge({ activity, persona: estj })
  check(!again.ok && again.skipped === 'cooldown', '1 秒内不会重复开庭')
  const nonJudge = { ...estj, court: { ...estj.court, enabled: false } }
  const no = await j.judge({ activity, persona: nonJudge, force: true })
  check(!no.ok && no.skipped === 'not-judge-persona', '非法官人格不开庭')
  const off = createJudge({ vision, visionOn: () => false, now: () => clock })
  const offR = await off.judge({ activity, persona: estj })
  check(!offR.ok && offR.skipped === 'vision-off', '看屏幕关着不开庭')
  /* 第二庭：同一罪状 ⇒ 累犯；案号连续 */
  clock += 181_000
  const r2 = await j.judge({ activity, persona: estj })
  check(r2.ok && r2.caseNo === 2, '第二庭案号 = 2（连续）')
  check(r2.line.includes('累犯加罚'), '第二庭同名罪状标累犯：' + r2.line)
  check(j.state().caseNo === 2 && j.state().recent.length === 2, 'state 带案号与最近卷宗')
  /* 重载（新实例指向同一 stateDir）⇒ 案号从卷宗接着走 */
  const j2 = createJudge({ vision, now: () => clock + 181_000, cooldownMs: 180_000, stateDir: dir })
  check(j2.state().caseNo === 2, '卷宗落盘后重载案号不清零')
  const r3 = await j2.judge({ activity, persona: estj })
  check(r3.ok && r3.caseNo === 3, '重载后继续第 3 庭')
  const file = join(dir, 'pet-judge', 'cases.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  check(saved.caseNo === 3 && saved.recent.length === 3, 'cases.json 落了 3 庭卷宗')
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n4. 证据不足')
{
  const vision = { async look() { return { ok: true, summary: '看不清', count: 0, crimes: [] } } }
  const j = createJudge({ vision, now: () => 1_800_000_000_000 })
  const r = await j.judge({ activity: { kind: 'gaming', title: '游戏' }, persona: estj, force: true })
  check(!r.ok && r.empty, '没有罪状 => 证据不足退庭')
}

console.log('\n5. 接线')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  check(/createJudge/.test(idx), 'index 引入 createJudge')
  check(/judgeTimer/.test(idx), '有独立开庭 timer')
  check(/stateDir,\s*\n\s*\}\)/.test(idx) || /stateDir/.test(idx), 'createJudge 传入 stateDir（卷宗落盘）')
  const vision = readFileSync(join(root, 'lib', 'pet-vision.mjs'), 'utf8')
  check(/JUDGE_SYSTEM/.test(vision) && /mode === 'judge'/.test(vision), 'vision 支持 judge 模式')
  check(/severity/.test(vision), 'JUDGE_SYSTEM 要求 severity（量刑用）')
  const panel = readFileSync(join(root, 'client.js'), 'utf8')
  check(/法官小鱼/.test(panel), '面板有法官小鱼卡片')
  check(/本鱼法庭/.test(panel) && /卷宗编号/.test(panel), '面板有本鱼法庭卷宗展示')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
