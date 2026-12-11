// lib/pet-feedback.mjs —— 她的"被嫌弃记分板"（L4 反馈学习的最小实现）
// ============================================================================
// 主人 2026-10-30 指令第四阶段：
//   「根据主人反馈调整主动程度」
//
// ## 反馈从哪来（不用主人多按一个按钮）
//   · **负反馈**：她刚开口，主人就点了她 ⇒ tasks/interrupt 这条路上本来就有
//     点击信号（审计 P1-6 修好之后 companion.interrupt() 真的被调了），
//     顺手记一笔"刚才那句被否了"。
//   · **正反馈**：主人主动跟她说话 ⇒ /pet/chat 里记一笔"她想聊"。
//   不需要任何新 UI —— 这两种信号本来就是现成的行为。
//
// ## 调整什么（只有两个旋钮，别搞复杂）
//   ① `gapMultiplier()`：连续被嫌弃 ⇒ 看/说的间隔拉长（1.0 → 最高 2.5 倍）
//   ② `confidenceFloor()`：连续被嫌弃 ⇒ 开口门槛提高（0.50 → 0.65）
//   反过来，主人愿意聊 ⇒ 都回到基线。
//
// ## 铁律
//   · **负反馈只认"开口后 60 秒内"的点击** —— 半小时后点她是因为别的事，
//     不能算她刚才说错了。
//   · 所有原始记录落 `feedback.jsonl`（可查、可删），但**调整量有上限**，
//     不会因为一次误点就把她永久哑掉。
//   · 这不是玄学打分：每个数字都能在 state() 里看到来龙去脉。
// ============================================================================

import { writeFileSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const BASE_FLOOR = 0.5
const MAX_FLOOR = 0.65
const WINDOW_MS = 60_000        // 开口后多久内的点击算"否掉这句"
const LOOKBACK = 5              // 只看最近 5 次开口
const MAX_MULT = 2.5

export function createFeedback(deps = {}) {
  const log = (m) => { try { deps.log?.(`[feedback] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const file = join(deps.stateDir, 'feedback.jsonl')

  /* 内存态：最近 LOOKBACK 次开口的结局（true=被否，false=没被否/正反馈） */
  let recent = []          // [{ at, sceneKey, text, verdict: 'none'|'bad'|'good' }]
  let opened = 0
  let badCount = 0
  let goodCount = 0

  const append = (obj) => {
    try {
      /* 2026-11-05 审计：feedback.jsonl 只增不裁且被 replay 全量重读
       *   ⇒ 超 1MB 截尾保留最新 256KB（对齐行首），画像回放不会随年限变慢。 */
      try {
        const st = statSync(file)
        if (st.size > 1024 * 1024) {
          const buf = readFileSync(file)
          const tail = buf.subarray(buf.length - 256 * 1024)
          const nl = tail.indexOf(10)
          writeFileSync(file, nl >= 0 ? tail.subarray(nl + 1) : tail, 'utf8')
        }
      } catch { }
      writeFileSync(file, JSON.stringify(obj) + '\n', { encoding: 'utf8', flag: 'a' })
    } catch { }
  }

  /** 她开口了（perceiver 调） */
  const markOpen = (sceneKey, text, meta = {}) => {
    opened++
    const rec = { at: now(), kind: 'open', sceneKey: String(sceneKey || ''), text: String(text || '').slice(0, 60), verdict: 'none', ...meta }
    recent.push(rec)
    if (recent.length > LOOKBACK) recent = recent.slice(-LOOKBACK)
    append(rec)
    return rec
  }

  /** 主人点了她 ⇒ 最近 60 秒内那次开口算被否 */
  const markInterrupted = () => {
    const t = now()
    let hit = null
    for (let i = recent.length - 1; i >= 0; i--) {
      if (recent[i].verdict === 'none' && t - recent[i].at <= WINDOW_MS) { hit = recent[i]; break }
    }
    if (hit) {
      hit.verdict = 'bad'
      badCount++
      append({ at: t, kind: 'interrupted', refAt: hit.at, text: hit.text })
      log('负反馈：主人点了她（' + String(hit.text).slice(0, 24) + '）')
      try { deps.onVerdict?.('bad', hit) } catch { /* 画像记不上不影响主流程 */ }
    } else {
      append({ at: t, kind: 'interrupted', refAt: 0, text: '' })
    }
  }

  /** 主人主动找她说话 ⇒ 正反馈 */
  const markEngaged = () => {
    const t = now()
    let hit = null
    for (let i = recent.length - 1; i >= 0; i--) {
      if (recent[i].verdict === 'none' && t - recent[i].at <= WINDOW_MS) { hit = recent[i]; break }
    }
    if (hit) {
      hit.verdict = 'good'
      goodCount++
      try { deps.onVerdict?.('good', hit) } catch { }
    }
    append({ at: t, kind: 'engaged', refAt: hit ? hit.at : 0 })
  }

  /** 看片/说话间隔的倍率（基线的多少倍）。
   *  ⚠️ 样本太少不动手：只有 1 次记录就拉满，等于一次误点把她哑掉半天
   *     （真机踩到：第 1 次开口被点了一下，倍率直接 2.5）。 */
  const gapMultiplier = () => {
    const settled = recent.filter((r) => r.verdict !== 'none')
    if (settled.length < 2) return 1
    const lastN = settled.slice(-LOOKBACK)
    const badRatio = lastN.filter((r) => r.verdict === 'bad').length / lastN.length
    if (badRatio >= 0.8 && lastN.length >= 3) return 2.5
    if (badRatio >= 0.5) return 1.6
    return 1
  }

  /** 开口门槛（置信度低于它的不开口） */
  const confidenceFloor = () => {
    const lastN = recent.slice(-3)
    if (lastN.length >= 3 && lastN.every((r) => r.verdict === 'bad')) return MAX_FLOOR
    return BASE_FLOOR
  }

  const state = () => ({
    opened, badCount, goodCount,
    recent: recent.map((r) => ({ at: r.at, verdict: r.verdict, text: r.text, sceneKey: r.sceneKey })),
    gapMultiplier: gapMultiplier(),
    confidenceFloor: confidenceFloor(),
    file,
    windowMs: WINDOW_MS,
  })

  /* ⭐ 重载不丢记忆：启动时把 feedback.jsonl 里最近几条回放进内存。
   *   不然每次插件热重载，"被嫌弃记分板"清零 ⇒ 学习永远从零开始，
   *   主人点十次也白点（真机踩过：刚记上 bad，一重载又回 1 倍）。 */
  const replay = () => {
    try {
      const txt = String(readFileSync(file, 'utf8') || '')
      const lines = txt.split('\n').map((x) => x.trim()).filter(Boolean)
      const opens = []          // 重建"最近开口"的顺序
      let b = 0, g = 0
      for (const line of lines) {
        let j = null
        try { j = JSON.parse(line) } catch { continue }
        if (!j) continue
        if (j.kind === 'open') {
          opens.push({ at: Number(j.at) || 0, sceneKey: String(j.sceneKey || ''), text: String(j.text || ''), verdict: 'none' })
        } else if (j.kind === 'interrupted' && Number(j.refAt) > 0) {
          for (let i = opens.length - 1; i >= 0; i--) {
            if (opens[i].at === Number(j.refAt) && opens[i].verdict === 'none') { opens[i].verdict = 'bad'; b++; break }
          }
        } else if (j.kind === 'engaged' && Number(j.refAt) > 0) {
          for (let i = opens.length - 1; i >= 0; i--) {
            /* ⚠️ 回放只重建 verdict 记账，**不触发 onVerdict** —— 那是启动时重放历史，
             *   每次重载都回放一遍的话，正反馈画像（memory.good）会随重载次数无限膨胀。
             *   实时路径 markEngaged() 里才发 onVerdict。 */
            if (opens[i].at === Number(j.refAt) && opens[i].verdict === 'none') { opens[i].verdict = 'good'; g++; break }
          }
        }
      }
      recent = opens.slice(-LOOKBACK)
      badCount = b
      goodCount = g
      if (recent.length) log(`回放历史反馈：${recent.length} 次开口（坏 ${recent.filter((r) => r.verdict === 'bad').length}）`)
    } catch { /* 没有历史文件是正常情况 */ }
  }
  replay()

  return { markOpen, markInterrupted, markEngaged, gapMultiplier, confidenceFloor, state, replay }
}
