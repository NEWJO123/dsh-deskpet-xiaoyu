// lib/pet-movie-clock.mjs —— 播放时钟与观影会话的唯一纯选择器
// ============================================================================
// 解决旧版 position() 被多个泵反复调用、每处都可能改 S.lastPos 的问题：
//   · 这里只做“从现有只读信号里选一个最可信的播放头”的纯计算；
//   · 暂停/seek 的副作用仍由 pet-movie.mjs 的 notePosition 统一记录一次；
//   · 测试可以完全用假时间驱动，不碰屏幕/模型。
// ============================================================================

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const isBrowserApp = (s) => /msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer/i.test(String(s || ''))

/** 从输入快照选一个播放头。返回对象与旧 position() 的字段兼容。 */
export function pickPlaybackClock(input = {}) {
  const now = num(input.now, Date.now())
  const b = input.bridge
  if (b && b.ok && b.hasVideo !== false && Number.isFinite(Number(b.currentTime))
    && now - num(b.at, 0) < 15_000) {
    return {
      sec: Math.max(0, num(b.currentTime)),
      duration: Math.max(0, num(b.duration)),
      paused: Boolean(b.paused),
      source: 'browser-cdp',
      trusted: true,
      estimated: false,
      videoKey: String(b.videoKey || ''),
      rect: b.rect || null,
    }
  }

  const pc = input.playerClock
  const site = String(input.site || '')
  const browserProc = /(msedge|chrome|firefox|brave|opera|vivaldi)/i.test(String(input.windowProc || ''))
  /* 🔴🔴 2026-11-27 真机根因（弹幕密度 0.58、片头四句重发 6–8 遍、seeks=51）：
   *   UIA 的 playerClock 是**唯一能读到真实播放头**的来源（实测 1953 秒），
   *   但旧版只给 `ageSec <= 3` 的机会。真机里 UIA 采样间隔经常 4–8 秒
   *   （读控制栏本身要 1–2 秒），于是这一支被跳过 ⇒ 落到 SMTC 分支
   *   ⇒ SMTC 报的是页面上**另一个 video 元素**（广告/预告）的 0.007 秒
   *   ⇒ clock.sec 在 1953 和 0 之间反复跳 ⇒ seeks 暴涨
   *   ⇒ 片头 0–2 秒的弹幕被反复取出来重发，而当前画面的词挤不进来。
   *   ⇒ 现在：① UIA 新鲜度放宽到 8 秒（估算补偿仍在下面做）；
   *           ② 只要 UIA 给了**有效时长**（>60 秒，说明真的读到了主播放器），
   *              它的优先级就高于 SMTC —— SMTC 分不清页面上哪个 video。 */
  const pcDur = Math.max(0, num(pc?.duration))
  const pcLooksReal = Boolean(pc && Number.isFinite(Number(pc.sec)) && pcDur > 60)
  if (pc && Number.isFinite(Number(pc.sec)) && (site === 'bilibili' || site === 'youtube' || browserProc)) {
    const ageSec = Math.max(0, (now - num(pc.at, now)) / 1000)
    const pauseFresh = Boolean(pc.paused) && ageSec <= 8
    /* 读到真实时长的播放器，给到 8 秒新鲜度；没时长的仍要求 3 秒（怕读到假元素）。 */
    const maxAge = pcLooksReal ? 8 : 3
    if (pauseFresh || ageSec <= maxAge) {
      const sec = pauseFresh ? num(pc.sec) : num(pc.sec) + ageSec
      const dur = pcDur
      return {
        sec: dur > 0 ? Math.min(sec, dur) : sec,
        duration: dur,
        paused: pauseFresh,
        source: 'browser-uia',
        trusted: true,
        estimated: false,
        videoKey: '',
      }
    }
  }

  const sm = input.smtc
  if (sm && isBrowserApp(sm.app) && sm.title && Number.isFinite(Number(sm.sec))
    && now - num(sm.at, 0) < 5_000
    && String(sm.status || '') !== 'Stopped' && String(sm.status || '') !== 'Closed') {
    const playing = String(sm.status || 'Playing') === 'Playing'
    const baseAt = num(sm.lastUpdatedAt || sm.at, now)
    const sec = Math.max(0, num(sm.sec) + (playing ? Math.max(0, now - baseAt) / 1000 : 0))
    const dur = Math.max(0, num(sm.duration))
    /* 🔴🔴 2026-11-27 真机根因：SMTC 分不清页面上**哪个 video** 是主播放器。
     *   实测 B站纪录片页：SMTC 报 sec=0.007 / duration=0（它盯的是广告或预告元素），
     *   而 UIA 明明读到 sec=1953 / duration=3085。
     *   旧版无条件信 SMTC ⇒ 播放头在 1953 和 0 之间反复跳 ⇒ seeks=51
     *   ⇒ 片头弹幕被反复重发、当前画面的词挤不进来。
     *   ⇒ 现在：**SMTC 没有时长（duration<=0）而 UIA 有真实时长时，不信 SMTC**；
     *     另外 SMTC 秒数和 UIA 差 >30 秒也算它读错了元素。 */
    const smtcHasDur = dur > 60
    const disagreeWithUia = pcLooksReal && Math.abs(sec - num(pc.sec)) > 30
    if (!smtcHasDur && pcLooksReal) {
      /* 落到后面的 anchor / session-clock 分支，不要用这个 0 秒。 */
    } else if (disagreeWithUia) {
      /* 同上：它读的是别的元素。 */
    } else {
      return {
        sec: dur > 0 ? Math.min(sec, dur) : sec,
        duration: dur,
        paused: !playing,
        source: 'windows-smtc',
        trusted: true,
        estimated: false,
        videoKey: '',
      }
    }
  }

  const titleSec = Number(input.titleSec)
  if (Number.isFinite(titleSec)) {
    return { sec: Math.max(0, titleSec), duration: 0, paused: false, source: 'player-title', trusted: false, estimated: false }
  }

  const anchor = input.anchor || {}
  if (num(anchor.sec) > 0 && num(anchor.at) > 0 && String(anchor.id || '') === String(input.currentId || '')) {
    return { sec: Math.max(0, num(anchor.sec) + Math.max(0, now - num(anchor.at)) / 1000), duration: 0, paused: false, source: 'anchor', trusted: false, estimated: true }
  }

  if (num(input.playStartAt) > 0 && input.currentId) {
    const elapsed = Math.max(0, (now - num(input.playStartAt)) / 1000)
    const dur = Math.max(0, num(input.indexDurationSec))
    if (dur > 0 && elapsed > dur + 3) {
      return { sec: null, duration: dur, paused: false, source: 'session-clock-expired', trusted: false, estimated: true }
    }
    return { sec: elapsed, duration: dur, paused: false, source: 'session-clock', trusted: false, estimated: true }
  }

  const lp = input.lastPos
  if (lp && Number.isFinite(Number(lp.sec)) && String(lp.source || '') !== 'unknown'
    && now - num(lp.at, 0) < 180_000
    && (!input.liveScene || input.liveScene === 'video')) {
    const dur = Math.max(0, num(input.indexDurationSec))
    const sec = Math.max(0, num(lp.sec) + Math.max(0, now - num(lp.at, now)) / 1000)
    return {
      sec: dur > 0 ? Math.min(sec, dur) : sec,
      duration: dur,
      paused: false,
      source: 'last-pos-clock',
      trusted: false,
      estimated: true,
    }
  }

  return { sec: null, duration: 0, paused: false, source: 'unknown', trusted: false, estimated: true }
}

/**
 * 观影会话：只描述“现在能不能发”，不关心具体是银行/真实流/首帧。
 * allowBackgroundVideo 默认 false，保持旧版“DSH 在前台时不发电影弹幕”的行为；
 * 需要“聊天时继续陪看”时由设置打开。
 */
export function deriveSessionState(input = {}) {
  const clock = input.clock || {}
  const currentId = String(input.currentId || '')
  if (!currentId) return { mode: 'idle', canSend: false, reason: 'no-profile' }
  if (!clock || !Number.isFinite(Number(clock.sec))) return { mode: 'loading', canSend: false, reason: 'no-clock' }
  if (clock.paused === true) return { mode: 'paused', canSend: false, reason: 'paused' }
  if (input.pageMatches === false) return { mode: 'switching', canSend: false, reason: 'page-switching' }
  const foregroundVideo = input.foregroundVideo !== false
  const backgroundAllowed = input.allowBackgroundVideo === true && input.videoVisible !== false
  if (!foregroundVideo && !backgroundAllowed) return { mode: 'background', canSend: false, reason: 'not-video-foreground' }
  return { mode: 'playing', canSend: true, reason: '' }
}
