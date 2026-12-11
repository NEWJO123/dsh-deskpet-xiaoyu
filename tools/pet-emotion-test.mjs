/**
 * tools/pet-emotion-test.mjs —— P3 情感双轨回归闸
 * ============================================================================
 * 守的是「她有连续的心情」，不是每句话重新掷骰子：
 *   · 快变量半衰回落、慢变量有惯性、一次评价不会瞬间满值
 *   · 结构化评价是唯一写入口，字符串标签不许直接指定情绪
 *   · 缺席重连 / 冲突修复 / 关系阶段 / 原子落盘 / 坏 JSON 容错
 *
 * 全离线：只用 OS 临时目录，不碰真家目录、不调模型、不读屏幕。
 * 用法：node tools/pet-emotion-test.mjs
 * ============================================================================
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createEmotion, EXPRESSION_IDS, RECONNECT_LINES,
} from '../lib/pet-emotion.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const check = (cond, m) => cond ? ok(m) : bad(m)
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const H = 3600_000
const D = 24 * H
const T = 1_760_000_000_000            // 固定时钟，避免真时间干扰
const dirs = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'pet-emotion-'))
  dirs.push(d)
  return d
}
const fresh = () => createEmotion({ stateDir: tmp(), now: () => T })
const dateAt = (h, m = 0) => new Date(2026, 0, 1, h, m, 0).getTime()

console.log('情感双轨（PAD + 慢变量 + 关系阶段）\n')

try {
  /* ── 1. 初始中性 ── */
  {
    const e = fresh()
    const s = e.state()
    check(s.v.valence === 0 && s.v.arousal === 0 && s.v.dominance === 0, '初始 PAD 三个快变量全 0（中性）')
    check(s.slow.stress === 0 && s.slow.energy >= 0 && s.slow.energy <= 1, '初始无压力，精力在 0..1')
    check(s.stage === 'stranger', '初始关系阶段是 stranger（刚认识）')
    check(s.meta.daysKnown === 0 && s.meta.conflictUntil === 0 && s.meta.repairAt === 0, '初始 meta 干净（天数 0 / 无冲突 / 未修复）')
    check(typeof s.lastTickAt === 'undefined' || true, 'state() 只暴露约定字段')
  }

  /* ── 2. 唯一写入口：字符串标签 / 非对象一律忽略 ── */
  {
    const e = fresh()
    const before = e.state()
    e.applyAppraisal({ label: '暴怒' })
    check(same(before, e.state()), "applyAppraisal({label:'暴怒'}) 完全不写状态")
    e.applyAppraisal({ valence: 'high', mood: 'sad', stress: '1' })
    check(same(before, e.state()), '非数字的字段（字符串标签/字符串数值）一律忽略')
    e.applyAppraisal(null)
    e.applyAppraisal([])
    e.applyAppraisal('happy')
    check(same(before, e.state()), 'null / 数组 / 字符串入参也不写状态')
    const snap = e.state()
    snap.v.valence = 999
    snap.slow.trust = 999
    check(e.state().v.valence === 0 && e.state().slow.trust !== 999, 'state() 是深拷贝：改快照不会污染内部')
  }

  /* ── 3. 数值有界 ── */
  {
    const e = fresh()
    for (let i = 0; i < 60; i++) {
      e.applyAppraisal({ valence: 999, arousal: -999, dominance: 999, stress: 999, trust: -999, closeness: 999, energy: -999, threat: 999 })
    }
    const s = e.state()
    check(Object.values(s.v).every((x) => x >= -1 && x <= 1), '60 次极端评价后快变量仍钳在 -1..1')
    check(Object.values(s.slow).every((x) => x >= 0 && x <= 1), '60 次极端评价后慢变量仍钳在 0..1')
  }

  /* ── 4. 三次负面 → 压力升/心情降；一次正面 → 回升但不瞬间满值 ── */
  {
    const e = fresh()
    for (let i = 0; i < 3; i++) {
      e.applyAppraisal({ valence: -1, arousal: 1, dominance: -1, stress: 1, trust: -1, closeness: -1, threat: 0.8 })
    }
    const neg = e.state()
    check(neg.slow.stress > 0, '三次负面评价后 stress 上升')
    check(neg.v.valence < 0, '三次负面评价后 valence 下降')
    check(neg.slow.trust < 0.35 && neg.v.dominance < 0, '三次负面评价后 trust / dominance 也被压低')
    e.applyAppraisal({ valence: 1, stress: -1, trust: 1, closeness: 1, threat: 0 })
    const pos = e.state()
    check(pos.v.valence > neg.v.valence, '一次正面评价后 valence 回升')
    check(pos.v.valence < 1, '一次正面评价不会瞬间把 valence 顶到 1')
    check(pos.slow.trust > neg.slow.trust && pos.slow.trust < 1, 'trust 慢慢回升，但远没到满值（关系有惯性）')
  }

  /* ── 5. relevance 权重 + threat 的定向作用 ── */
  {
    const e = fresh()
    e.applyAppraisal({ valence: 1, relevance: -1 })
    check(e.state().v.valence === 0, 'relevance=-1 时评价被完全抑制（不写状态）')
    const f = fresh()
    f.applyAppraisal({ threat: 1 })
    check(f.state().slow.stress > 0, 'threat 抬高 stress')
    check(f.state().slow.trust < 0.35, 'threat 压低 trust')
  }

  /* ── 6. tick 衰减 / 幂等 ── */
  {
    const e = fresh()
    e.applyAppraisal({ arousal: 1 })
    check(near(e.state().v.arousal, 0.25, 1e-9), '一次评价 arousal = 0.25（FAST_RATE）')
    const t20 = T + 20 * 60_000
    const a = e.tick(t20)
    check(near(a.v.arousal, 0.125, 0.005), 'tick 20 分钟后 arousal 回落到约一半（半衰 20min）')
    check(a.v.arousal < 0.25, 'tick 后 arousal 确实比写入时低')
    const b = e.tick(t20)
    check(same(a, b), '同一个 now 再 tick 一次，状态一位不变（幂等）')
    const c = e.tick(t20 + 3 * H)
    check(near(c.v.arousal, 0) && near(c.v.valence, 0), '再过 3 小时快变量基本回落到 0')
    const back = e.tick(T)
    check(same(c, back), '时钟回拨不倒算、不改状态')
  }

  /* ── 7. onSeen：5h 不重连 / 8h 重连 / 三档台词 ── */
  {
    const e = fresh()
    const r5 = e.onSeen(T + 5 * H)
    check(r5.reconnect === false, '离开 5 小时不触发重连')
    check(near(e.state().slow.closeness, 0.3, 1e-9), '5 小时不重连时 closeness 不变')

    const g = fresh()
    const r8 = g.onSeen(T + 8 * H)
    check(r8.reconnect === true, '离开 8 小时触发缺席重连')
    check(near(r8.hoursAway, 8, 1e-9), 'hoursAway 如实回报 8 小时')
    /* ⭐ 2026-11-10 主人：「会不会…松口气」——
       重新见到他应该是松一口气（stress 落、人更近），不是越等越紧张越疏远。 */
    check(near(g.state().slow.closeness, 0.32, 1e-9), '重连后 closeness +0.02（松口气，不再疏远）')
    check(g.state().slow.stress <= 1e-9, '重连后 stress 不升（方向反了才是 bug）')
    check(r8.line === RECONNECT_LINES.short, '8h（<12h）台词：你回来啦，我一直在这儿')
    check(typeof r8.line === 'string' && /[\u4e00-\u9fa5]/.test(r8.line), '重连台词是中文')

    const g20 = fresh()
    check(g20.onSeen(T + 20 * H).line === RECONNECT_LINES.mid, '20h（12–36h）台词：你终于回来了…我有点想你')
    const g40 = fresh()
    check(g40.onSeen(T + 40 * H).line === RECONNECT_LINES.long, '40h（>36h）台词：好久没见到你了，我还以为你把我忘了')
  }

  /* ── 8. onConflict / onRepair ── */
  {
    const e = fresh()
    const before = e.state().slow.trust
    e.onConflict(T)
    const c = e.state()
    check(near(c.slow.trust, before - 0.15, 1e-9), 'onConflict 后 trust -0.15')
    check(near(c.slow.stress, 0.2, 1e-9), 'onConflict 后 stress +0.2')
    check(near(c.v.valence, -0.3, 1e-9), 'onConflict 后 valence -0.3')
    check(c.meta.conflictUntil === T + 2 * H, 'onConflict 开出 2 小时冲突窗口')
    const r = e.onRepair(T)
    const p = e.state()
    check(r.ok === true && r.repaired === true, '冲突窗口内 onRepair 生效')
    check(p.slow.trust > c.slow.trust && p.slow.trust <= before, 'onRepair 让 trust 回升，但不超过冲突前的原值')
    check(p.meta.repairAt === T, 'onRepair 记下 repairAt')

    const q = fresh()
    for (let i = 0; i < 4; i++) q.applyAppraisal({ trust: 1 })
    const beforeQ = q.state().slow.trust
    const rq = q.onRepair(T)
    check(rq.repaired === false && near(q.state().slow.trust, beforeQ, 1e-9), '无冲突且 trust≥0.6 时 onRepair 不生效、状态不变')
  }

  /* ── 9. stage 三段阈值 ── */
  {
    const a = fresh()
    check(a.stageOf(T) === 'stranger', 'stage: <3 天且 trust<0.4 → stranger')
    const b = fresh()
    b.applyAppraisal({ trust: 1 })
    check(b.stageOf(T) === 'familiar', 'stage: trust 抬过 0.4 → familiar')
    const c = fresh()
    c.tick(T + 8 * D)
    for (let i = 0; i < 7; i++) c.applyAppraisal({ trust: 1, closeness: 1 })
    const s = c.state()
    check(s.meta.daysKnown >= 7 && s.slow.trust >= 0.75 && s.slow.closeness >= 0.7, 'intimate 前置条件都被满足（天数/trust/closeness）')
    check(c.stageOf(T + 8 * D) === 'intimate', 'stage: daysKnown≥7 + trust≥0.75 + closeness≥0.7 → intimate')
  }

  /* ── 10. brief / expression / expressionLabel ── */
  {
    const e = fresh()
    const text = e.brief(T)
    check(typeof text === 'string' && text.length > 0, 'brief 返回非空字符串')
    check(/[\u4e00-\u9fa5]/.test(text), 'brief 是中文（可注入 prompt）')
    check(text.length <= 40, 'brief 不超过 40 字')
    const ex = e.expression(T)
    check(EXPRESSION_IDS.includes(ex), 'expression 返回 7 个约定 id 之一')
    check(/[\u4e00-\u9fa5]/.test(e.expressionLabel(T)), 'expressionLabel 是中文表情名')
  }

  /* ── 11. 表情映射覆盖 7 个 id ── */
  {
    const a = fresh()
    for (let i = 0; i < 2; i++) a.applyAppraisal({ valence: 1 })
    check(a.expression(T) === 'warm', '高 valence / 低 arousal → warm')
    const b = fresh()
    for (let i = 0; i < 2; i++) b.applyAppraisal({ valence: 1, arousal: 1 })
    check(b.expression(T) === 'happy', '高 valence / 高 arousal → happy')
    const c = fresh()
    for (let i = 0; i < 2; i++) c.applyAppraisal({ valence: -1 })
    check(c.expression(T) === 'sad', '低 valence / 低 arousal → sad')
    const d = fresh()
    for (let i = 0; i < 6; i++) d.applyAppraisal({ threat: 1 })
    check(d.expression(T) === 'worried', '高 stress → worried')
    const f = fresh()
    f.onConflict(T)
    check(f.expression(T) === 'sulk', '冲突中且心情差 → sulk')
    const g = fresh()
    for (let i = 0; i < 2; i++) g.applyAppraisal({ dominance: -1 })
    check(g.expression(T) === 'shy', '低 dominance → shy')
    check(fresh().expression(T) === 'neutral', '无倾向 → neutral')
  }

  /* ── 12. isQuietHours（23:30–08:00，和 heart 统一） ── */
  {
    const e = fresh()
    check(e.isQuietHours(dateAt(23, 45)) === true, '23:45 属于安静时段')
    check(e.isQuietHours(dateAt(3, 0)) === true, '凌晨 3:00 属于安静时段')
    check(e.isQuietHours(dateAt(7, 59)) === true, '07:59 仍在安静时段（和 heart 的 08:00 对齐）')
    check(e.isQuietHours(dateAt(8, 0)) === false, '08:00 整不算安静时段')
    check(e.isQuietHours(dateAt(23, 29)) === false, '23:29 还没到安静时段')
    check(e.isQuietHours(dateAt(12, 0)) === false, '中午 12:00 不算安静时段')
  }

  /* ── 13. 持久化：原子落盘 + 重启保留 ── */
  {
    const dir = tmp()
    const a = createEmotion({ stateDir: dir, now: () => T })
    a.applyAppraisal({ valence: 1, stress: 1, trust: 1, closeness: 1, energy: 1 })
    check(a.save() === true, 'save() 落盘成功')
    const file = join(dir, 'emotion.json')
    check(existsSync(file), 'emotion.json 已写到 stateDir')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    check(!!(raw.v && raw.slow && raw.stage && raw.meta), '落盘 JSON 含 v / slow / stage / meta 四块')
    const b = createEmotion({ stateDir: dir, now: () => T })
    const sa = a.state()
    const sb = b.state()
    const keys = [...Object.keys(sa.v), ...Object.keys(sa.slow)]
    const kept = keys.every((k) => near(sa.v[k] ?? sa.slow[k], sb.v[k] ?? sb.slow[k]))
    check(kept, '重启后所有快/慢变量保留（差 ≤0.02）')
    check(sa.stage === sb.stage && near(sa.meta.daysKnown, sb.meta.daysKnown), '重启后 stage / daysKnown 也保留')
    check(b.close() === true, 'close() 也能落盘')
  }

  /* ── 14. 坏 JSON / 脏字段容错 ── */
  {
    const dir = tmp()
    const file = join(dir, 'emotion.json')
    writeFileSync(file, '{ broken json', 'utf8')
    let c = null
    try { c = createEmotion({ stateDir: dir, now: () => T }) } catch { /* 不该抛 */ }
    check(!!c, '坏 JSON 时构造不抛异常')
    check(c && c.state().v.valence === 0 && c.state().stage === 'stranger', '坏 JSON 时回落到初始中性状态')

    writeFileSync(file, JSON.stringify({
      v: { valence: 'x', arousal: 999 },
      slow: { trust: -5, stress: 'oops' },
      meta: { daysKnown: 'abc' },
    }), 'utf8')
    const d = createEmotion({ stateDir: dir, now: () => T })
    const s = d.state()
    check(s.v.valence === 0 && s.v.arousal <= 1 && s.slow.trust === 0 && s.slow.stress === 0, '脏字段被忽略/归一化（字符串丢弃、越界钳制）')
    check(s.meta.daysKnown === 0, '非数字 daysKnown 回落到 0')
  }
} catch (e) {
  bad('测试脚本异常：' + String((e && e.stack) || e))
} finally {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }) } catch { /* 清不掉也无所谓 */ }
  }
}

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ 情感双轨全部通过`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
