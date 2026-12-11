/*!
 * 桌宠动效共享核心（Studio / 桌面共用）
 * ============================================================================
 * 这里只放两边必须完全一致、且与嘴型无关的运动学常量和小函数。
 * - 默认参数 / 参数范围
 * - 鼠标坐标换算（画布相对坐标，不使用整块屏幕坐标）
 * - idle 微动 / 呼吸
 * - 参数夹取
 *
 * 嘴型由各自页面单独驱动：
 *   Studio 预览 = 预览用自动张嘴；桌面 = 文字逐字 + TTS RMS。
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory()
  else root.MotionCore = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const PARAM_DEFAULTS = {
    angleX: 0, angleY: 0, angleZ: 0,
    eyeOpenL: 1, eyeOpenR: 1, eyeX: 0, eyeY: 0, brow: 0,
    mouthOpen: 0, mouthForm: 0, mouthCY: 0, body: 0,
    physAmp: 2, soft: 2,
    browAngL: 0, browAngR: 0, browAngSym: 0,
    bangL: 0, bangC: 0, bangR: 0,
    armY: 0, armPos: 0, bust: 2.5, bustY: 1,
    irisScale: 1, mouthEase: 0.72, eyeEase: 0.3,
    fhAmp: 2, fhSoft: 0.4,
    eyeCY: 0, eyeCAng: 0, mouthCAng: 0,
    eyeScaleL: 1, eyeScaleR: 1, mouthScale: 1, accAmp: 1,
  }

  /* 与 Studio 滑杆/兜底范围一致；桌面端以前统一夹到 -1.5~1.5，
   * 会把 bust=2.5、physAmp=2、fhAmp=2 砍掉，直接造成“桌面不够活”。 */
  const PARAM_RANGES = {
    angleX: [-1, 1], angleY: [-1, 1], angleZ: [-1, 1],
    eyeOpenL: [0, 1], eyeOpenR: [0, 1],
    eyeX: [-1, 1], eyeY: [-1, 1], brow: [-1, 1],
    mouthOpen: [0, 1], mouthForm: [-1, 1], mouthCY: [-1, 1], body: [-1, 1],
    physAmp: [0, 3], soft: [0, 3],
    browAngL: [-1, 1], browAngR: [-1, 1], browAngSym: [-1, 1],
    bangL: [-1, 1], bangC: [-1, 1], bangR: [-1, 1],
    armY: [-1, 1], armPos: [-1, 1],
    bust: [0, 4], bustY: [-3, 3],
    irisScale: [0.5, 1.3], mouthEase: [0, 1], eyeEase: [0, 1],
    fhAmp: [0, 3], fhSoft: [0, 2],
    eyeCY: [-1, 1], eyeCAng: [-1, 1], mouthCAng: [-1, 1],
    eyeScaleL: [0.5, 1.5], eyeScaleR: [0.5, 1.5],
    mouthScale: [0.5, 1.5], accAmp: [0, 3],
  }

  const clamp = (v, a, b) => (v < a ? a : (v > b ? b : v))
  const clampParam = (key, value) => {
    const r = PARAM_RANGES[key] || [-1, 1]
    return clamp(Number(value) || 0, r[0], r[1])
  }

  /** 鼠标事件 → 画布相对 [-1.5, 1.5]；Studio/桌面都用这一套。 */
  function mouseFromEvent(e, rect) {
    const w = Number(rect && rect.width) || 0
    const h = Number(rect && rect.height) || 0
    if (!w || !h) return { x: 0, y: 0 }
    return {
      x: clamp(((Number(e.clientX) - rect.left) / w) * 2 - 1, -1.5, 1.5),
      y: clamp(((Number(e.clientY) - rect.top) / h) * 2 - 1, -1.5, 1.5),
    }
  }

  /** 待机微转头；两边共用，避免一处改了另一处没改。 */
  function idleTargets(tgt, t) {
    tgt.angleX += 0.13 * Math.sin(t * 0.42) + 0.05 * Math.sin(t * 1.13)
    tgt.angleY += 0.08 * Math.sin(t * 0.31 + 1.7)
    tgt.angleZ += 0.07 * Math.sin(t * 0.23 + 0.5)
    tgt.body += 0.10 * Math.sin(t * 0.19 + 2.1)
    return tgt
  }

  function breath(t) {
    return {
      breath: 0.5 + 0.5 * Math.sin(t * 2 * Math.PI / 3.4),
      breathHead: 0.5 + 0.5 * Math.sin(t * 2 * Math.PI / 3.4 - 0.6),
    }
  }

  return { PARAM_DEFAULTS, PARAM_RANGES, clampParam, mouseFromEvent, idleTargets, breath }
})
