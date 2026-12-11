/**
 * 表情预设 —— **唯一权威来源是 personas/*.json**
 * ============================================================================
 * 2026-11-21 表情 P1：消灭三份手抄表。
 *   旧版同时存在三份表情数据：
 *     ① personas/*.json（真正推给页面的那份）
 *     ② lib/pet-expressions.mjs（自定义角色借语气用）
 *     ③ tools/pet-page/pet.js 的 PERSONA_EXPRESSIONS（离线兜底）
 *   三份值互相漂移：ENTP「震惊」的 irisScale 一份 1.3、一份 0.6；
 *   ISTJ「认可」的 eyeOpen 一份 0.2、一份 0.6；ESTJ 在页面兜底表里根本不存在。
 *   ⇒ 现在 ② 直接从 ① 读，页面只保留 OFFICIAL_PRESETS 的最小兜底。
 *     要改表情只改 personas/*.json 一处。
 *
 * 官方 Anime2.5DRig 的 7 个预设（app-reference.js 348-356 行）原样保留，
 * 只用来对照；人格表情一律在官方参数基础上做语义明确的小幅偏移。
 *
 * 表情只许动脸：angleX / angleY / angleZ / body / armY 属于动作层（ACTIONS），
 * 混进表情会变成「举着手定住」「歪着头定住」——看着就是不对劲。
 * ============================================================================
 */
import { readFileSync } from 'node:fs'

/** 官方 7 个表情预设（键名与官方完全一致，便于对照） */
export const OFFICIAL_PRESETS = {
  neutral: { eyeOpenL: 1, eyeOpenR: 1, brow: 0, mouthOpen: 0, mouthForm: 0, irisScale: 1 },
  smile: { eyeOpenL: 0, eyeOpenR: 0, brow: 0.45, mouthOpen: 0, mouthForm: 0.9, irisScale: 1 },
  /* ⚠️ usume 官方原意是「薄目」（半睁眼），不是「笑眼撒娇」。
   *    官方参数 eyeOpen 0.5 + mouthOpen 1.0 是打哈欠脸；我们只在自定义表情里
   *    借用「半眯」这个语义，不再把它当笑眼卖。 */
  usume: { eyeOpenL: 0.5, eyeOpenR: 0.5, brow: 0.35, mouthOpen: 1, mouthForm: 0.8, irisScale: 1 },
  surprise: { eyeOpenL: 1, eyeOpenR: 1, brow: 1, mouthOpen: 0.75, mouthForm: -0.1, irisScale: 0.7 },
  jito: { eyeOpenL: 0.4, eyeOpenR: 0.4, brow: -0.6, mouthOpen: 0, mouthForm: -0.4, irisScale: 1 },
  winkL: { eyeOpenL: 0, eyeOpenR: 1, brow: 0.2, mouthOpen: 0.4, mouthForm: 0.7, irisScale: 1 },
  winkR: { eyeOpenL: 1, eyeOpenR: 0, brow: 0.2, mouthOpen: 0.4, mouthForm: 0.7, irisScale: 1 },
}

export const PRESET_ORDER = ['neutral', 'smile', 'usume', 'surprise', 'jito', 'winkL', 'winkR']

/** 表情的中文名（面板/日志用）—— 官方原意，不再乱翻译。 */
export const PRESET_LABEL = {
  neutral: '平静', smile: '笑', usume: '薄目', surprise: '吃惊',
  jito: 'ジト目', winkL: '眨左眼', winkR: '眨右眼',
}

/** 表情允许的参数键（全部是脸部参数；动作键一个都不在里面）。 */
export const EXPRESSION_FACE_KEYS = [
  'eyeOpenL', 'eyeOpenR', 'eyeOpen', 'eyeX', 'eyeY',
  'brow', 'browAngSym', 'browAngL', 'browAngR',
  'mouthOpen', 'mouthForm', 'mouthCAng', 'mouthCY',
  'irisScale', 'eyeScaleL', 'eyeScaleR', 'eyeEase', 'mouthEase', 'mouthScale',
]
/** 动作/姿态键：绝不允许出现在表情里（P3 起有测试硬拦）。 */
export const EXPRESSION_POSTURE_KEYS = ['angleX', 'angleY', 'angleZ', 'body', 'armY', 'bust', 'bustY']

/** 内置人格（和 personas/*.json 一一对应）。 */
export const PERSONA_IDS = ['infp', 'entp', 'esfp', 'istj', 'estj']

function loadExpressions(id) {
  try {
    const file = new URL(`../personas/${id}.json`, import.meta.url)
    const doc = JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''))
    const list = Array.isArray(doc.expressions) ? doc.expressions : []
    return list
      .filter((e) => e && e.name && e.params && typeof e.params === 'object')
      .map((e) => ({ ...e, params: { ...e.params } }))
  } catch {
    return []
  }
}

/**
 * 每个人格的表情表 —— 从 personas/*.json 读，不再手抄。
 * 这样自定义角色借语气用的那套，和页面拿到的那套**必然是同一套**。
 */
export const PERSONA_EXPRESSIONS = Object.fromEntries(
  PERSONA_IDS.map((id) => [id, loadExpressions(id)]),
)

/** 取某个人格的表情表（未知人格回 infp） */
export function expressionsOf(personaId) {
  return PERSONA_EXPRESSIONS[personaId] || PERSONA_EXPRESSIONS.infp || []
}

/** 按名字取某个表情（找不到返回 null） */
export function findExpression(personaId, name) {
  return expressionsOf(personaId).find((e) => e.name === name) || null
}
