// lib/pet-game-observation.mjs —— 通用游戏观察（GameObservation）与本地事件检测
// ============================================================================
// 目标：**核心不认识任何具体游戏**。
//   状态桥（屏幕 OCR/颜色）和视觉模型给的东西，在这里统一成一份稳定结构：
//     game / screen / fields / vision / events / unknown / confidence
//
// 注意：这里不是“更聪明的识别”，也不是视觉模型本身：
//   · 它不截图、不读内存、不注入输入；
//   · 它只把已经读到的原始值规范化，并把“读不到”明确标成 unknown；
//   · 事件检测只基于前后两帧的本地读数（亮度/暗部/OCR 文本/模型 event），
//     不做语义猜测，也不把猜测当事实。
//
// 这份结构是通用层：没有 adapter / mod 的游戏也能用；有它们的游戏只是多填字段。
// ============================================================================

const MAX_TEXT = 200
const MAX_FIELDS = 32
const COLOR_KEYS = ['yellow', 'orange', 'blue', 'red', 'green', 'white', 'dark']
const SCREEN_MENU_RE = /主菜单|标题界面|标题画面|开始游戏|继续游戏|设置|选项|背包|物品栏|装备|地图|商店|对话框|任务(?:界面|列表)?|选角|角色选择|暂停|菜单/i

const clamp01 = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}
const finiteOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const textOf = (v, max = MAX_TEXT) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const idOf = (v) => String(v ?? '').trim().slice(0, 30)

function colorsOf(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  let any = false
  for (const key of COLOR_KEYS) {
    const n = finiteOrNull(raw[key])
    if (n !== null) { out[key] = n; any = true }
  }
  return any ? out : null
}

/**
 * 把一个 HUD 原始区域规范成字段。
 * 优先级：单个数字 > 多个数字 > OCR 文本 > 颜色比例 > unknown。
 * 数值置信度高于文本，是因为“数字是 OCR 直接读到的”；颜色只是比例，不翻译成血量。
 */
export function regionToField(id, raw) {
  const rid = idOf(id) || 'other'
  const r = raw && typeof raw === 'object' ? raw : {}
  const label = textOf(r.label || rid, 40)
  const text = textOf(r.text || '', MAX_TEXT)
  const digits = Array.isArray(r.digits)
    ? r.digits.map((x) => finiteOrNull(x)).filter((x) => x !== null).slice(0, 12)
    : []
  const colors = colorsOf(r.colors)
  if (digits.length === 1) {
    return {
      id: rid, label, value: digits[0], text, kind: 'number', source: 'hud',
      confidence: 0.85, evidence: '状态桥 OCR 数字',
    }
  }
  if (digits.length > 1) {
    return {
      id: rid, label, value: digits.slice(), text, kind: 'numbers', source: 'hud',
      confidence: 0.7, evidence: '状态桥 OCR 多个数字',
    }
  }
  if (text) {
    return {
      id: rid, label, value: text, text, kind: 'text', source: 'ocr',
      confidence: 0.55, evidence: '状态桥 OCR 文本',
    }
  }
  if (colors) {
    return {
      id: rid, label, value: null, text: '', kind: 'color', source: 'hud',
      confidence: 0.35, evidence: '状态桥颜色比例', colors,
    }
  }
  return {
    id: rid, label, value: null, text: '', kind: 'unknown', source: 'none',
    confidence: 0, evidence: '没有可解析读数',
  }
}

/** 从视觉模型输出里提取可放进同一份观察的字段。只填 unknown/缺失的槽位，不覆盖精确 HUD 数字。 */
function addVisionFields(fields, vision) {
  const st = vision && vision.state && typeof vision.state === 'object' ? vision.state : null
  if (!st) return
  const put = (id, value, confidence, evidence) => {
    const v = textOf(value, 40)
    if (!v || v === 'unknown') return
    const cur = fields[id]
    /* 颜色比例不是语义读数（没标定），视觉给出的 vitals 可以覆盖它；
     * 但精确的 OCR 数字/文本优先，不能被模型的粗略判断盖掉。 */
    if (cur && ['number', 'numbers', 'text'].includes(cur.kind)) return
    fields[id] = {
      id, label: id, value: v, text: v, kind: 'text', source: 'vision',
      confidence: clamp01(confidence), evidence: textOf(evidence, 120),
    }
  }
  const t = st.time && typeof st.time === 'object' ? st.time : {}
  put('time_phase', t.phase, t.confidence, t.evidence)
  const d = st.danger && typeof st.danger === 'object' ? st.danger : {}
  put('danger', d.level, d.confidence, d.evidence)
  const v = st.vitals && typeof st.vitals === 'object' ? st.vitals : {}
  put('health', v.health, v.confidence, v.evidence)
  put('hunger', v.hunger, v.confidence, v.evidence)
  put('sanity', v.sanity, v.confidence, v.evidence)
}

/** 通用“当前是什么界面”判断。只是弱启发式，证据不足一律 unknown。 */
export function inferScreenKind({ vision, live } = {}) {
  const v = vision && typeof vision === 'object' ? vision : {}
  const text = [v.summary, ...(Array.isArray(v.details) ? v.details : []), ...(Array.isArray(v.unsure) ? v.unsure : [])].join(' ')
  if (SCREEN_MENU_RE.test(text)) {
    return { type: 'menu', confidence: 0.65, evidence: '画面文字出现菜单/界面词' }
  }
  const ev = String(v.event || '').trim().toLowerCase()
  if (ev === 'cutscene') return { type: 'cutscene', confidence: 0.8, evidence: '模型 event=cutscene' }
  if (['combat', 'boss', 'danger', 'clutch'].includes(ev)) {
    return { type: 'combat', confidence: 0.7, evidence: '模型 event=' + ev }
  }
  if (['win', 'fail'].includes(ev)) return { type: 'result', confidence: 0.75, evidence: '模型 event=' + ev }
  if (live && live.active) return { type: 'playing', confidence: 0.5, evidence: '状态桥 active' }
  if (v.ok) return { type: 'playing', confidence: 0.4, evidence: '视觉有结果但没给界面类型' }
  return { type: 'unknown', confidence: 0, evidence: '没有足够证据' }
}

/**
 * 前后两帧桥状态的本地事件检测。
 * 只产出可解释的事件；没有变化就不硬造。`sinceChangeMs` 用于 static（可选）。
 */
export function detectGameEvents(prevLive, currLive, opts = {}) {
  const out = []
  if (!prevLive || !currLive) return out
  const at = finiteOrNull(opts.at) ?? 0
  const add = (type, confidence, evidence, extra = {}) => {
    if (!type || out.some((e) => e.type === type)) return
    out.push({
      type, at, confidence: clamp01(confidence),
      evidence: textOf(evidence, 120), ...extra,
    })
  }
  const p = prevLive.latest && prevLive.latest.regions && typeof prevLive.latest.regions === 'object'
    ? prevLive.latest.regions : {}
  const c = currLive.latest && currLive.latest.regions && typeof currLive.latest.regions === 'object'
    ? currLive.latest.regions : {}

  /* 进程变了 = 换游戏/换窗口；标题变化单独不报，标题可能随关卡名抖动。 */
  const pp = textOf(prevLive.proc || prevLive.latest?.proc, 60)
  const cp = textOf(currLive.proc || currLive.latest?.proc, 60)
  if (pp && cp && pp !== cp) add('scene_change', 0.85, `进程变化：${pp} → ${cp}`)

  const flashThreshold = Number.isFinite(Number(opts.flashLuma)) ? Number(opts.flashLuma) : 25
  const darkThreshold = Number.isFinite(Number(opts.darkRatio)) ? Number(opts.darkRatio) : 0.25
  const hudFields = []
  for (const [id, cr] of Object.entries(c)) {
    if (!cr || typeof cr !== 'object') continue
    const pr = p[id]
    if (!pr || typeof pr !== 'object') continue
    const dl = Math.abs((finiteOrNull(cr.luma) ?? 0) - (finiteOrNull(pr.luma) ?? 0))
    if (dl >= flashThreshold) add('flash', Math.min(0.95, 0.5 + dl / 100), `${id} 亮度差 ${dl.toFixed(1)}`)
    const pd = finiteOrNull(pr.colors && pr.colors.dark)
    const cd = finiteOrNull(cr.colors && cr.colors.dark)
    if (pd !== null && cd !== null && cd - pd >= darkThreshold) {
      add('darkness', Math.min(0.9, 0.5 + (cd - pd)), `${id} 暗部增加 ${(cd - pd).toFixed(2)}`)
    }
    const pt = textOf(pr.text || '', 120)
    const ct = textOf(cr.text || '', 120)
    const pdigits = JSON.stringify(Array.isArray(pr.digits) ? pr.digits : [])
    const cdigits = JSON.stringify(Array.isArray(cr.digits) ? cr.digits : [])
    if ((pt && ct && pt !== ct) || (pdigits !== '[]' && cdigits !== '[]' && pdigits !== cdigits)) {
      hudFields.push(id)
    }
  }
  if (hudFields.length) add('hud_change', 0.8, '读数变化：' + hudFields.join(','), { fields: hudFields })

  const ve = textOf(opts.vision && opts.vision.event, 30).toLowerCase()
  if (ve && ve !== 'none' && ve !== 'unknown') {
    add('vision_event', clamp01(opts.vision?.confidence ?? 0.6), '模型事件：' + ve, { event: ve })
  }

  if (!out.length && Number(opts.sinceChangeMs) >= (Number(opts.staticMs) || 8000)) {
    add('static', 0.6, `画面 ${Math.round(Number(opts.sinceChangeMs))}ms 没变化`)
  }
  return out
}

/**
 * 把“桥 + 视觉 + 场景”合成通用观察。
 * @param {object} input
 *   scene          场景身份 { appId, kind, label, proc, title, confidence }
 *   live           screenBridge.state() 的返回
 *   vision         pet-vision 解析后的 rec
 *   source         vision-calibration | adapter | mod | none
 *   at             时间
 *   events         已算好的事件；不传则用 previousLive + live 计算
 *   previousLive   上一帧桥状态
 */
export function buildGameObservation(input = {}) {
  const scene = input.scene && typeof input.scene === 'object' ? input.scene : {}
  const live = input.live && typeof input.live === 'object' ? input.live : {}
  const vision = input.vision && typeof input.vision === 'object' ? input.vision : null
  const at = finiteOrNull(input.at) ?? 0
  const regions = live.latest && live.latest.regions && typeof live.latest.regions === 'object'
    ? live.latest.regions : {}

  const fields = {}
  for (const [id, raw] of Object.entries(regions).slice(0, MAX_FIELDS)) {
    const rid = idOf(id) || 'other'
    fields[rid] = regionToField(rid, raw)
  }
  if (vision) addVisionFields(fields, vision)

  const unknownFields = Object.values(fields).filter((f) => f.kind === 'unknown').map((f) => f.id)
  const unknown = [...new Set([
    ...unknownFields,
    ...(vision && Array.isArray(vision.unsure) ? vision.unsure.map((x) => textOf(x, 80)).filter(Boolean) : []),
  ])]
  const known = Object.values(fields).filter((f) => f.kind !== 'unknown')
  const knownConf = known.map((f) => Number(f.confidence)).filter(Number.isFinite)
  const confidence = knownConf.length
    ? Math.round((knownConf.reduce((a, b) => a + b, 0) / knownConf.length) * 1000) / 1000
    : (vision ? clamp01(vision.confidence) : null)

  const intervalMs = finiteOrNull(live.intervalMs)
  const ageMs = finiteOrNull(live.ageMs)
  const fresh = Boolean(live.active && live.status === 'active'
    && (ageMs === null || ageMs <= Math.max((intervalMs || 1000) * 3, 2500)))

  const events = Array.isArray(input.events)
    ? input.events
    : detectGameEvents(input.previousLive, live, {
      at, vision,
      sinceChangeMs: input.sinceChangeMs,
      staticMs: input.staticMs,
    })

  return {
    ok: true,
    schemaVersion: 1,
    at,
    game: {
      appId: textOf(scene.appId, 80),
      label: textOf(scene.label || '游戏', 40),
      proc: textOf(scene.proc || live.proc || live.latest?.proc, 80),
      title: textOf(scene.title || live.latest?.title, 120),
      confidence: finiteOrNull(scene.confidence),
    },
    source: textOf(input.source || 'none', 30),
    bridge: {
      status: textOf(live.status || 'idle', 30),
      active: Boolean(live.active),
      ageMs,
      intervalMs,
      proc: textOf(live.proc || '', 80),
      hasRegions: Object.keys(regions).length > 0,
    },
    fresh,
    screen: inferScreenKind({ vision, live }),
    fields,
    vision: vision ? {
      ok: Boolean(vision.ok),
      summary: textOf(vision.summary, 400),
      event: textOf(vision.event, 30),
      intensity: finiteOrNull(vision.intensity),
      importance: finiteOrNull(vision.importance),
      confidence: finiteOrNull(vision.confidence),
      playerIntent: vision.player_intent || null,
      state: vision.state || null,
      unsure: Array.isArray(vision.unsure) ? vision.unsure.map((x) => textOf(x, 80)).filter(Boolean).slice(0, 8) : [],
    } : null,
    events,
    unknown,
    confidence,
  }
}

/** 给日志/面板用的一行摘要；不编没有的值。 */
export function observationSummary(obs) {
  if (!obs || !obs.ok) return ''
  const bits = []
  if (obs.game && obs.game.label) bits.push(obs.game.label)
  if (obs.screen && obs.screen.type && obs.screen.type !== 'unknown') bits.push(obs.screen.type)
  const known = Object.values(obs.fields || {}).filter((f) => f && f.kind !== 'unknown' && f.value !== null && f.value !== '')
  for (const f of known.slice(0, 4)) bits.push(`${f.label || f.id}=${Array.isArray(f.value) ? f.value.join('/') : f.value}`)
  if (obs.unknown && obs.unknown.length) bits.push(`未知${obs.unknown.length}项`)
  return bits.join(' · ').slice(0, 300)
}
