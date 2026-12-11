// lib/pet-movie-density.mjs —— 电影弹幕的唯一定量刻度（纯逻辑，可离线单测）
// ============================================================================
// 主人 2026-11-22 定的口径：
//   「少的这个挡位才能算是正常，你的弹幕好像有点多过头了」
// ⇒ 电影面板的四档就是整条电影链路的唯一总闸：
//     少   low    1.5–2 条/秒
//     正常 normal 3–4 条/秒
//     多   high   5–7 条/秒
//     满屏 shield 9–12 条/秒
// ⚠️ 桌宠设置里的 petDanmakuDensity 只管日常预设弹幕；电影句只认这一套。
// ============================================================================

export const MOVIE_DENSITY_SCHEMA = 'deskpet-movie-density/v1'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0))

export const MOVIE_DENSITY_PROFILE = {
  low: {
    id: 'low', label: '少',
    lpsMin: 1.5, lpsMax: 2,
    perBeatMin: 5, perBeatMax: 6,
    gapMs: 600, burst: 2, angles: 2,
  },
  normal: {
    id: 'normal', label: '正常',
    lpsMin: 3, lpsMax: 4,
    perBeatMin: 9, perBeatMax: 12,
    gapMs: 280, burst: 4, angles: 3,
  },
  high: {
    id: 'high', label: '多',
    lpsMin: 5, lpsMax: 7,
    perBeatMin: 15, perBeatMax: 21,
    gapMs: 160, burst: 6, angles: 4,
  },
  shield: {
    id: 'shield', label: '满屏',
    lpsMin: 9, lpsMax: 12,
    perBeatMin: 27, perBeatMax: 36,
    gapMs: 90, burst: 8, angles: 6,
  },
}

/** 只认四档；其它值一律按 normal，绝不悄悄变成高密度。 */
export function densityProfile(density = 'normal') {
  return MOVIE_DENSITY_PROFILE[String(density || '')] || MOVIE_DENSITY_PROFILE.normal
}

/**
 * 一个镜头/一拍该生成多少句。
 * @param {number} durationSec 镜头时长（秒）
 * @param {number} motionScore 画面变化强度 0–1（没有就 0.5）
 * @param {string} density low|normal|high|shield
 */
export function densityLineCount(durationSec = 3, motionScore = 0.5, density = 'normal') {
  const p = densityProfile(density)
  const dur = Math.max(0.25, Number(durationSec) || 3)
  const motion = clamp(motionScore, 0, 1)
  const lps = p.lpsMin + (p.lpsMax - p.lpsMin) * motion
  return Math.max(1, Math.min(80, Math.round(lps * dur)))
}

/** 一拍最多能说完几句：按档位 gap + 这一拍时长算，不再用固定 60。 */
export function densityMaxLines(durationSec = 3, density = 'normal') {
  const p = densityProfile(density)
  const dur = Math.max(0.25, Number(durationSec) || 3)
  return Math.max(1, Math.min(80, Math.floor((dur * 1000) / Math.max(40, p.gapMs)) + 1))
}

/** 生成侧每拍句数（跟 densityLineCount 同样的口径，但给旧调用保留名字）。 */
export function targetLineCountForDensity(durationSec = 3, motionScore = 0.5, density = 'normal') {
  return densityLineCount(durationSec, motionScore, density)
}

/** 90 秒理论总量，给验收/面板显示用。 */
export function ninetySecondRange(density = 'normal') {
  const p = densityProfile(density)
  return {
    min: Math.round(p.lpsMin * 90),
    max: Math.round(p.lpsMax * 90),
    lpsMin: p.lpsMin,
    lpsMax: p.lpsMax,
  }
}

/** 给 UI/状态用的轻量描述。 */
export function densityState(density = 'normal', actualLps = 0) {
  const p = densityProfile(density)
  return {
    id: p.id, label: p.label,
    lpsMin: p.lpsMin, lpsMax: p.lpsMax,
    gapMs: p.gapMs, burst: p.burst, angles: p.angles,
    actualLps: Math.round((Number(actualLps) || 0) * 100) / 100,
  }
}
