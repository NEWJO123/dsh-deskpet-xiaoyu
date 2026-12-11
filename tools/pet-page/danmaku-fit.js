/* danmaku-fit.js —— 弹幕屏幕适配的唯一公式源（浏览器 + Node 测试共用）
 *
 * 只做“排版几何”：字号、安全边距、最大文字宽度、换行/拆段、轨道数。
 * 不碰弹幕出现形式、节奏、密度、文案。
 *
 * 用法：
 *   <script src="danmaku-fit.js"></script>
 *   DanmakuFit.fitText('很长的弹幕…', { vw: 1325, vh: 878, form: 'scroll' })
 *
 * 浏览器里会自动用 canvas measureText 量宽；Node 里用字符宽度估算，
 * 测试矩阵不依赖 DOM。
 */
;(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.DanmakuFit = factory()
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const DEFAULTS = {
    baseFont: 25,
    baseW: 1280,
    baseH: 720,
    minFont: 16,
    maxFont: 34,
    minLanes: 6,
    maxLanes: 48,
    maxLines: 3,
  }

  function num(v, fallback) {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : fallback
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v))
  }

  /** 字号 = baseFont × sqrt(min(vw/baseW, vh/baseH))，再夹到 [minFont, maxFont]。 */
  function fontSizeFor(vw, vh, opt) {
    const o = Object.assign({}, DEFAULTS, opt || {})
    const w = Math.max(1, num(vw, 1))
    const h = Math.max(1, num(vh, 1))
    const scale = Math.min(w / o.baseW, h / o.baseH)
    const size = Math.round(o.baseFont * Math.sqrt(Math.max(0.01, scale)))
    return clamp(size, o.minFont, o.maxFont)
  }

  /** 安全区：左右/上下都留出与字号成比例的边距，屏幕再小也不贴边。 */
  function safeInsets(vw, vh, fontSize) {
    const fs = num(fontSize, 16)
    const lr = Math.max(8, Math.round(fs * 0.55))
    const tb = Math.max(6, Math.round(fs * 0.3))
    const w = Math.max(1, num(vw, 1))
    const h = Math.max(1, num(vh, 1))
    return {
      left: lr,
      right: lr,
      top: tb,
      bottom: tb,
      width: Math.max(1, w - lr * 2),
      height: Math.max(1, h - tb * 2),
    }
  }

  /** 兼容不支持 canvas 的环境（Node 测试）：按字宽估算。 */
  function estimateByChars(text, fontSize) {
    const s = String(text == null ? '' : text)
    let units = 0
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      if (c === 32) units += 0.35
      else if (c > 0x2e80) units += 1.0
      else units += 0.62
    }
    return Math.max(1, Math.ceil(units * fontSize * 1.06))
  }

  let _canvasCtx = null
  function _getCanvasCtx() {
    if (_canvasCtx) return _canvasCtx
    try {
      if (typeof document === 'undefined') return null
      const c = document.createElement('canvas')
      _canvasCtx = c.getContext('2d')
      return _canvasCtx
    } catch (e) { return null }
  }

  /** 量文字宽度：有 measure 回调优先；浏览器用 canvas；否则按字宽估算。 */
  function measureText(text, fontSize, measure) {
    const s = String(text == null ? '' : text)
    const fs = num(fontSize, 16)
    if (typeof measure === 'function') {
      try {
        const v = Number(measure(s, fs))
        if (Number.isFinite(v) && v > 0) return Math.ceil(v)
      } catch (e) { }
    }
    const ctx = _getCanvasCtx()
    if (ctx) {
      try {
        ctx.font = '700 ' + fs + 'px "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif'
        return Math.max(1, Math.ceil(ctx.measureText(s).width + s.length * 0.5 + 8))
      } catch (e) { }
    }
    return estimateByChars(s, fs)
  }

  const BREAK_CHARS = '，。！？；：、,.!?;:）》】」』）)]}～~ '
  function _lastBreak(s) {
    for (let i = s.length - 1; i >= 0; i--) if (BREAK_CHARS.indexOf(s[i]) >= 0) return i
    return -1
  }

  /** 按最大宽度换行；优先在标点/空格处断，实在没有才逐字断。 */
  function wrapText(text, maxWidth, fontSize, measure) {
    const s = String(text == null ? '' : text).replace(/\r/g, '').replace(/\n+/g, ' ').trim()
    if (!s) return ['']
    const lines = []
    let line = ''
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      const next = line + ch
      if (!line || measureText(next, fontSize, measure) <= maxWidth) {
        line = next
        continue
      }
      const at = _lastBreak(line)
      if (at >= 0) {
        const head = line.slice(0, at + 1).trim()
        const tail = line.slice(at + 1) + ch
        if (head) lines.push(head)
        line = tail
      } else {
        lines.push(line.trim())
        line = ch
      }
      while (line && measureText(line, fontSize, measure) > maxWidth && line.length > 1) {
        let cut = line.length - 1
        while (cut > 1 && measureText(line.slice(0, cut), fontSize, measure) > maxWidth) cut--
        lines.push(line.slice(0, cut).trim())
        line = line.slice(cut)
      }
    }
    if (line.trim()) lines.push(line.trim())
    return lines.length ? lines : ['']
  }

  /**
   * 核心：把一条文字塞进给定视口。
   *
   * @param {string} text
   * @param {object} opt
   *   vw/vh            视口宽高（CSS px / DIP）
   *   preferredFont    调用方原本想用的字号（会先夹到该视口的合理范围）
   *   form             scroll | top | bottom | pop（只影响是否需要单行拆段）
   *   maxLines         固定形态最多几行（默认 3）
   *   baseFont/baseW/baseH/minFont/maxFont  字号公式参数
   *   measure          可选量宽函数 (text, fontSize) => width
   * @returns {{
   *   fontSize:number, maxWidth:number, lines:string[], parts:string[],
   *   width:number, height:number, overflow:boolean, split:boolean
   * }}
   */
  function fitText(text, opt) {
    const o = Object.assign({}, DEFAULTS, opt || {})
    const vw = Math.max(1, num(o.vw, 1))
    const vh = Math.max(1, num(o.vh, 1))
    const base = fontSizeFor(vw, vh, o)
    let fs
    if (Number.isFinite(Number(o.preferredFont)) && Number(o.preferredFont) > 0) {
      const cap = Math.max(o.minFont, Math.round(base * 1.15))
      fs = clamp(Math.round(Number(o.preferredFont)), o.minFont, Math.min(o.maxFont, cap))
    } else {
      fs = base
    }

    const insets = safeInsets(vw, vh, fs)
    const maxWidth = Math.max(16, Math.round(num(o.maxWidth, insets.width)))
    const raw = String(text == null ? '' : text)

    /* 先缩字号，尽量保持单行 / 少行；缩到下限还不行才换行。 */
    while (fs > o.minFont && measureText(raw, fs, o.measure) > maxWidth) fs--
    const singleWidth = measureText(raw, fs, o.measure)
    if (singleWidth <= maxWidth) {
      return {
        fontSize: fs, maxWidth: maxWidth, lines: [raw], parts: [raw],
        width: singleWidth, height: Math.ceil(fs * 1.22),
        overflow: false, split: false,
      }
    }

    const lines = wrapText(raw, maxWidth, fs, o.measure)
    const maxLines = Math.max(1, Math.round(num(o.maxLines, DEFAULTS.maxLines)))
    const form = String(o.form || '').toLowerCase()
    /* 滚动弹幕：拆成多条单行（每条都完整在屏内），而不是叠成多行挡住上下轨。 */
    if (form === 'scroll' && maxLines === 1) {
      return {
        fontSize: fs, maxWidth: maxWidth, lines: lines, parts: lines,
        width: Math.max.apply(null, lines.map(function (x) { return measureText(x, fs, o.measure) })),
        height: Math.ceil(fs * 1.22),
        overflow: false, split: lines.length > 1,
      }
    }

    /* 不截断文字：宁可多占几行，也不让用户丢半句话。
     * overflow 只是“超过建议行数”的可观测标记，调用方据此再缩字号/换槽。 */
    const visible = lines
    return {
      fontSize: fs,
      maxWidth: maxWidth,
      lines: visible,
      parts: [visible.join('\n')],
      width: Math.max.apply(null, visible.map(function (x) { return measureText(x, fs, o.measure) })),
      height: Math.ceil(fs * 1.22 * Math.max(1, visible.length)),
      overflow: lines.length > maxLines,
      split: lines.length > maxLines,
    }
  }

  /** 轨道数 = 可用高度 / 单行最小行高，夹 [minLanes, maxLanes]。 */
  function laneCountFor(availH, fontSize, opt) {
    const o = Object.assign({}, DEFAULTS, opt || {})
    const h = Math.max(1, num(availH, 1))
    const fs = num(fontSize, o.baseFont)
    const laneMinH = Math.max(14, Math.ceil(fs * 1.35 + 4))
    return clamp(Math.floor(h / laneMinH), o.minLanes, o.maxLanes)
  }

  return {
    DEFAULTS: DEFAULTS,
    clamp: clamp,
    fontSizeFor: fontSizeFor,
    safeInsets: safeInsets,
    measureText: measureText,
    estimateByChars: estimateByChars,
    wrapText: wrapText,
    fitText: fitText,
    laneCountFor: laneCountFor,
  }
})
