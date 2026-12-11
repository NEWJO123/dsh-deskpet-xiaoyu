/**
 * tools/pet-page/launch-burst.js —— 启动弹幕导演的页面执行器
 * ============================================================================
 * 只听宿主给的 LaunchPlan，不自己编内容、不自己决定出现方式。
 *
 * 为什么单独一个文件：
 *   · 主窗（局域弹幕）和全屏弹幕窗是**两套页面**，以前各写各的；
 *   · 启动弹幕要求逐条、分波、按时间轴出现，不能一边一个节奏；
 *   · 这份执行器只做三件事：排序、逐条发射、取消/收尾。
 *
 * 约定：
 *   plan = {
 *     burstId: '...',
 *     mode: 'local' | 'full',
 *     durationMs: 10000,
 *     items: [{ at, text, form, lane, fs, holdMs, color? }]
 *   }
 *   sink = {
 *     spawn(item) -> boolean,   // false = 这一拍没发出去，过几十毫秒再试
 *     clear?() -> void,
 *     onDone?() -> void
 *   }
 * ============================================================================
 */
(function (global) {
  'use strict'

  const state = {
    running: false,
    burstId: '',
    mode: '',
    startedAt: 0,
    spawned: 0,
    total: 0,
    phase: 'idle',
    cancelled: false,
    doneAt: 0,
    lastError: '',
  }

  let timer = null
  let items = []
  let planRef = null
  let sinkRef = null
  let startedAt = 0
  let lastSpawnAt = -1

  const nowMs = () => {
    try { return performance.now() } catch { return Date.now() }
  }

  function phaseOf(t) {
    if (t < 400) return '火种'
    if (t < 2800) return '涨潮'
    if (t < 5000) return '满潮'
    if (t < 8000) return '退潮'
    return '余温'
  }

  function clearTimer() {
    if (timer) { clearTimeout(timer); timer = null }
  }

  function finish(reason) {
    clearTimer()
    const wasRunning = state.running
    state.running = false
    state.phase = 'idle'
    state.doneAt = Date.now()
    state.lastError = String(reason || '')
    if (wasRunning && sinkRef && typeof sinkRef.onDone === 'function') {
      try { sinkRef.onDone(reason || 'done') } catch { }
    }
  }

  function tick() {
    timer = null
    if (!state.running || state.cancelled) return
    const t = nowMs() - startedAt
    state.phase = phaseOf(t)

    /* 一次最多发两条，且两条之间至少隔 60ms。
     * 轨道/槽位没空时 sink 返回 false —— 不丢，延后 80ms 再试。 */
    let spawnedThisTick = 0
    while (items.length && state.running && spawnedThisTick < 2) {
      const item = items[0]
      const at = Number(item.at) || 0
      if (at > t) break
      const since = lastSpawnAt < 0 ? 9999 : (nowMs() - lastSpawnAt)
      if (since < 60) break
      let ok = false
      try { ok = sinkRef.spawn(item) !== false } catch (e) {
        state.lastError = String(e && e.message || e)
        ok = false
      }
      if (!ok) {
        /* 这一次没挤进去：排到 80ms 后重试，后面的条目也不能越过它，
         * 否则“固定句/重点句”会被滚动句挤到很晚。 */
        item.at = t + 80
        break
      }
      items.shift()
      state.spawned++
      lastSpawnAt = nowMs()
      spawnedThisTick++
    }

    const endAt = Math.max(0, Number(planRef && planRef.durationMs) || 0)
    if (!items.length && t >= endAt) {
      finish('done')
      return
    }
    /* 即使队列已空，也留到 durationMs 再收尾，让画面有余温。 */
    timer = setTimeout(tick, 40)
  }

  /**
   * 开始一轮。已有轮次会被取消（不会两轮叠着）。
   * @param {object} plan
   * @param {object} sink
   * @returns {boolean}
   */
  function run(plan, sink) {
    if (!plan || !Array.isArray(plan.items) || !plan.items.length) return false
    if (!sink || typeof sink.spawn !== 'function') return false
    cancel('replaced')
    planRef = plan
    sinkRef = sink
    items = plan.items
      .map((x) => ({ ...x, at: Math.max(0, Number(x.at) || 0) }))
      .sort((a, b) => a.at - b.at)
    state.running = true
    state.cancelled = false
    state.burstId = String(plan.burstId || '')
    state.mode = String(plan.mode || '')
    state.startedAt = Date.now()
    state.spawned = 0
    state.total = items.length
    state.phase = '火种'
    state.doneAt = 0
    state.lastError = ''
    startedAt = nowMs()
    lastSpawnAt = -1
    /* 先把“火种”放出去，剩下的交给 40ms tick。 */
    timer = setTimeout(tick, 10)
    return true
  }

  function cancel(reason) {
    const wasRunning = state.running
    state.cancelled = true
    clearTimer()
    state.running = false
    state.phase = 'idle'
    state.lastError = String(reason || 'cancelled')
    if (wasRunning && sinkRef && typeof sinkRef.clear === 'function') {
      try { sinkRef.clear() } catch { }
    }
    items = []
    return wasRunning
  }

  function snapshot() {
    return { ...state, remaining: items.length }
  }

  global.LaunchBurst = { run, cancel, state: snapshot, phaseOf }
})(window)
