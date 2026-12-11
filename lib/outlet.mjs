// lib/outlet.mjs —— L5 出口仲裁：她"用什么方式"说话，只走这一个门
// ============================================================================
// 主人 2026-10-30 指令第四阶段：
//   「保留现有弹幕、语音、桌宠动画等出口，通过统一仲裁机制决定使用哪种方式。」
//
// ## 现在的问题
//   弹幕和气泡是两条独立通道，谁都能直接往里塞：
//     · say()            → 状态文件 → 气泡 + 语音 + 日记
//     · companion.queueDm → seq 文件 → 页面 emitDanmaku
//   两套没有仲裁 ⇒ 语音还在播、气泡又弹一句；或者弹幕刷屏没人管。
//
// ## 这个模块做的事
//   所有"她要说话"都走 `emit({priority, ...})`，由这里决定：
//     ① 该不该说（静默 / 忙 / 太低优先级）
//     ② 用哪个通道（语音 / 弹幕 / 气泡）
//     ③ 能不能打断（只有 danger 能打断正在播的语音）
//   每次 emit 都记一行（为什么说 / 走了哪个通道 / 被谁拦了）。
//
// ## 优先级表（数字大的赢）
//   100 danger   危险警告（唯一能打断语音的）
//    90 answer   回答主人（他在问，必须答）
//    60 comment  对内容评论（看片/游戏的主动搭话）
//    40 chatter  碎碎念
//    20 status   状态播报（"主人在看 index.js"）
// ============================================================================

export const PRIORITY = {
  danger: 100,
  answer: 90,
  comment: 60,
  chatter: 40,
  status: 20,
}

/** 纯函数：优先级名字 → 数字（传数字就用数字） */
export function priorityOf(p) {
  if (typeof p === 'number' && Number.isFinite(p)) return p
  return PRIORITY[String(p)] ?? PRIORITY.status
}

/**
 * 纯函数：仲裁。**不碰 IO，方便单测**。
 * @param {object} input
 *   {priority, channel, quiet, voiceBusy, danmakuOn}
 *   channel: 'voice' | 'danmaku' | 'bubble' | 'both' | 'auto'
 *     · 'both' = **两样都要**（气泡为主，弹幕开着再飘一份）
 * @returns {{deliver:boolean, channel:'voice'|'danmaku'|'bubble'|'none', mirror?:'danmaku', reason:string}}
 */
export function arbitrate(input) {
  const prio = priorityOf(input?.priority)
  const want = String(input?.channel || 'auto')
  const quiet = Boolean(input?.quiet)
  const voiceBusy = Boolean(input?.voiceBusy)
  const danmakuOn = Boolean(input?.danmakuOn)

  /* ① 静默：主人说了别吵（点她一下 / 静音模式）⇒ 只有危险能过 */
  if (quiet && prio < PRIORITY.danger) {
    return { deliver: false, channel: 'none', reason: 'quiet' }
  }
  /* ② 想用语音，但语音正在播：低优先级的**降级成弹幕**（不打断，也不丢话） */
  if (want === 'voice' && voiceBusy) {
    if (prio >= PRIORITY.danger) return { deliver: true, channel: 'voice', reason: 'interrupt' }
    return danmakuOn
      ? { deliver: true, channel: 'danmaku', reason: 'voice-busy-downgrade' }
      : { deliver: false, channel: 'none', reason: 'voice-busy-drop' }
  }
  /* ③ 指定了通道就照办 */
  if (want === 'voice') return { deliver: true, channel: 'voice', reason: 'voice' }
  /* ⭐⭐ 2026-11-11 主人：「开弹幕的时候，她头上有气泡，屏幕上也得要有弹幕」——
   *   气泡是**主路**（他低头干活就能看见，不会错过），弹幕是**加映**。
   *   ⚠️ 为什么气泡必须是主路：气泡走 say() → 状态文件 → 页面直接显示，
   *     不经过 companion 队列；弹幕那条路会被"陪伴模式=关"拦掉。
   *     真机踩过：只判给弹幕 ⇒ 队列拒收 ⇒ 一句话都没上屏，日志却记了 said。 */
  if (want === 'both') {
    return {
      deliver: true,
      channel: 'bubble',
      ...(danmakuOn ? { mirror: 'danmaku' } : {}),
      reason: danmakuOn ? 'both' : 'both-no-danmaku',
    }
  }
  if (want === 'danmaku') {
    return danmakuOn
      ? { deliver: true, channel: 'danmaku', reason: 'danmaku' }
      : { deliver: true, channel: 'bubble', reason: 'danmaku-off-bubble' }
  }
  if (want === 'bubble') return { deliver: true, channel: 'bubble', reason: 'bubble' }
  /* ④ auto：弹幕开着走弹幕（不抢语音），关着走气泡 */
  return danmakuOn
    ? { deliver: true, channel: 'danmaku', reason: 'auto-danmaku' }
    : { deliver: true, channel: 'bubble', reason: 'auto-bubble' }
}

/**
 * @param {object} deps
 *   log
 *   say(text)            气泡+语音+日记（已有通道）
 *   queueDm(text, kind)  弹幕队列（已有通道）—— **必须返回 boolean**（false = 被拦下）
 *   danmakuOn() -> bool
 *   voiceBusy() -> bool
 *   quiet() -> bool      主人点了"别吵"
 *   now()
 */
export function createOutlet(deps = {}) {
  const log = (m) => { try { deps.log?.(`[outlet] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  let last = null
  const counts = { delivered: 0, dropped: 0, mirrored: 0, byChannel: { voice: 0, danmaku: 0, bubble: 0 } }

  const emit = (msg = {}) => {
    const text = String(msg.text || '').trim()
    if (!text) return { ok: false, channel: 'none', reason: 'empty' }
    const d = arbitrate({
      priority: msg.priority,
      channel: msg.channel,
      quiet: deps.quiet ? deps.quiet() : false,
      voiceBusy: deps.voiceBusy ? deps.voiceBusy() : false,
      danmakuOn: deps.danmakuOn ? deps.danmakuOn() : false,
    })
    last = { at: now(), text: text.slice(0, 60), priority: priorityOf(msg.priority), want: msg.channel || 'auto', ...d, why: msg.reason || '' }
    if (!d.deliver) {
      counts.dropped++
      log(`没说（${d.reason}）：${text.slice(0, 30)}`)
      return { ok: false, ...d }
    }
    /* 🔴 2026-11-11 真机被骗过：queueDm 被 companion 拦下（陪伴模式=off）时
     *   这里照样返回 ok=true ⇒ decision.log 记 said=这句话，屏幕上却一个字没有。
     *   整整 19 条"说过的话"其实一句都没上屏，复盘时完全看不出来。
     *   ⇒ 出口必须**如实汇报**：主路投成功才算 ok；加映（弹幕）失败只记账，不算失败。 */
    let mainOk = false
    try {
      if (d.channel === 'danmaku') {
        const r = deps.queueDm?.(text, msg.kind || 'outlet')
        mainOk = r !== false
        if (!mainOk) {
          counts.dropped++
          log(`弹幕没收（被拦）：${text.slice(0, 30)}`)
          return { ok: false, channel: 'danmaku', reason: 'dm-refused' }
        }
      } else {
        deps.say?.(text)
        mainOk = true
      }
    } catch (e) {
      log('投递失败：' + String(e?.message || e))
      return { ok: false, channel: d.channel, reason: 'deliver-error' }
    }
    /* 加映：气泡已经上了，弹幕开着就再飘一份。**失败不影响主路**。 */
    let mirrored = false
    if (mainOk && d.mirror === 'danmaku') {
      try {
        mirrored = deps.queueDm?.(text, msg.kind || 'outlet') !== false
        if (mirrored) counts.mirrored++
      } catch { /* 加映失败就当没飘 */ }
    }
    counts.delivered++
    counts.byChannel[d.channel] = (counts.byChannel[d.channel] || 0) + 1
    return { ok: true, ...d, ...(d.mirror ? { mirrored } : {}) }
  }

  return {
    emit,
    state: () => ({ ...counts, last }),
    PRIORITY,
  }
}
