/**
 * dsh-deskpet-xiaoyu —— Pet Studio 存储
 * ============================================================================
 * 每个形象两份设置：expressions.json（表情库 + 绑定）、rig.json（锚点/图层/默认参数）。
 *
 * ⚠️ 内置小鱼在 assets/pet/sprite（插件目录，升级会被覆盖）⇒ 它的 Studio 设置
 *    单独放 stateDir/studio/builtin/；导入形象放自己的 skins/<id>/。
 * ⚠️ 一切来自页面的 JSON 都当不可信输入：校验 schema / 结构 / 大小 / 参数名，
 *    不合法一律抛人话错误，绝不把任意对象写进磁盘。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { BUILTIN_PERSONA_IDS, isPersonaId } from './pet-custom-persona.mjs'

export const EXPR_SCHEMA = 'deskpet-expressions/v1'
export const RIG_SCHEMA = 'deskpet-rig/v1'
export const SETTINGS_SCHEMA = 'deskpet-studio-settings/v1'

export const OFFICIAL_PRESET_NAMES = ['neutral', 'smile', 'usume', 'surprise', 'jito', 'winkL', 'winkR']
/* ⭐ 2026-11-20：和 skin/cast 同一套动态人格判断；custom-xxx 也能绑表情。 */
export const PERSONA_IDS = [...BUILTIN_PERSONA_IDS, 'custom']
export const MOOD_IDS = ['happy', 'shy', 'sleepy', 'worried', 'surprise', 'calm']
export const ACTION_IDS = ['click', 'pat', 'speak', 'crosstalk', 'idle']

/** 引擎参数全集（跟 pet.js 的 P_DEFAULTS 一致，Studio 滑块只认这些键）。 */
export const STUDIO_PARAMS = [
  'angleX', 'angleY', 'angleZ', 'eyeOpenL', 'eyeOpenR', 'eyeX', 'eyeY', 'brow',
  'mouthOpen', 'mouthForm', 'mouthCY', 'body', 'physAmp', 'soft',
  'browAngL', 'browAngR', 'browAngSym', 'bangL', 'bangC', 'bangR',
  'armY', 'armPos', 'bust', 'bustY', 'irisScale', 'mouthEase', 'eyeEase',
  'fhAmp', 'fhSoft', 'eyeCY', 'eyeCAng', 'mouthCAng', 'eyeScaleL', 'eyeScaleR',
  'mouthScale', 'accAmp',
]
const PARAM_SET = new Set(STUDIO_PARAMS)
export const ANCHOR_KEYS = ['face', 'eyeL', 'eyeR', 'eyeLClose', 'eyeRClose', 'mouth', 'neck', 'chest']
const MAX_JSON = 512 * 1024

const defaultParams = () => ({
  angleX: 0, angleY: 0, angleZ: 0, eyeOpenL: 1, eyeOpenR: 1, eyeX: 0, eyeY: 0, brow: 0,
  mouthOpen: 0, mouthForm: 0, mouthCY: 0, body: 0, physAmp: 2, soft: 2,
  browAngL: 0, browAngR: 0, browAngSym: 0, bangL: 0, bangC: 0, bangR: 0,
  armY: 0, armPos: 0, bust: 2.5, bustY: 1, irisScale: 1, mouthEase: 0.72, eyeEase: 0.3,
  fhAmp: 2, fhSoft: 0.4, eyeCY: 0, eyeCAng: 0, mouthCAng: 0, eyeScaleL: 1, eyeScaleR: 1,
  mouthScale: 1, accAmp: 1,
})

export const defaultRig = () => ({
  schema: RIG_SCHEMA,
  anchors: {},
  layers: [],          // [{ name, visible, opacity, depth, order }]
  params: defaultParams(),
})

export const defaultExpressions = () => ({
  schema: EXPR_SCHEMA,
  presets: [],         // 自定义表情；官方 7 预设由 Studio 页面内建，不必写进文件
})

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const str = (v, max = 120) => String(v ?? '').slice(0, max)
const num = (v, lo, hi, dflt) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt
}

/** 只保留认识的参数键、数值夹到合理范围 —— 防页面塞进任意对象。 */
export function cleanParams(p) {
  const out = {}
  if (!isObj(p)) return out
  for (const k of STUDIO_PARAMS) {
    if (p[k] === undefined) continue
    const n = Number(p[k])
    if (!Number.isFinite(n)) continue
    out[k] = Math.max(-100, Math.min(100, Math.round(n * 1000) / 1000))
  }
  return out
}

export function cleanBindings(b) {
  const out = { personas: [], moods: [], actions: [] }
  if (!isObj(b)) return out
  const pick = (v, allowed) => (Array.isArray(v) ? v.map(String).filter((x) => allowed.includes(x)) : [])
  const pickPersonas = (v) => (Array.isArray(v) ? v.map(String).filter((x) => isPersonaId(x)) : [])
  out.personas = pickPersonas(b.personas)
  out.moods = pick(b.moods, MOOD_IDS)
  out.actions = pick(b.actions, ACTION_IDS)
  return out
}

export function validateExpressions(doc) {
  if (!isObj(doc)) throw new Error('表情设置不是对象')
  if (str(doc.schema) !== EXPR_SCHEMA) throw new Error('表情设置 schema 不对')
  if (!Array.isArray(doc.presets)) throw new Error('表情设置缺 presets 数组')
  if (doc.presets.length > 200) throw new Error('表情太多了（上限 200）')
  const seen = new Set()
  const presets = doc.presets.map((p) => {
    if (!isObj(p)) throw new Error('有表情不是对象')
    const id = str(p.id, 60).trim()
    if (!/^[a-zA-Z0-9_-]{1,60}$/.test(id)) throw new Error('表情 id 只能是字母/数字/_/-：' + (id || '(空)'))
    if (seen.has(id)) throw new Error('表情 id 重复：' + id)
    seen.add(id)
    return {
      id,
      name: str(p.name, 60) || id,
      params: cleanParams(p.params),
      hold: num(p.hold, 100, 20000, 1800),
      bindings: cleanBindings(p.bindings),
    }
  })
  return { schema: EXPR_SCHEMA, presets }
}

export function validateRig(doc) {
  if (!isObj(doc)) throw new Error('rig 设置不是对象')
  if (str(doc.schema) !== RIG_SCHEMA) throw new Error('rig 设置 schema 不对')
  const anchors = {}
  if (isObj(doc.anchors)) {
    for (const k of ANCHOR_KEYS) {
      const a = doc.anchors[k]
      if (!isObj(a)) continue
      const rec = {}
      if (a.dx !== undefined) rec.dx = num(a.dx, -2000, 2000, 0)
      if (a.dy !== undefined) rec.dy = num(a.dy, -2000, 2000, 0)
      anchors[k] = rec
    }
  }
  const layers = (Array.isArray(doc.layers) ? doc.layers : []).slice(0, 200).map((L) => ({
    name: str(L && L.name, 120),
    visible: L && L.visible !== false,
    opacity: num(L && L.opacity, 0, 1, 1),
    depth: num(L && L.depth, -10, 10, 1),
    order: num(L && L.order, 0, 999, 0),
  }))
  return {
    schema: RIG_SCHEMA, anchors, layers,
    params: { ...defaultParams(), ...cleanParams(doc.params) },
  }
}

const readJson = (file, fallback) => {
  try {
    if (!existsSync(file)) return fallback()
    let txt = readFileSync(file, 'utf8')
    /* ⭐（B36）剥 UTF-8 BOM —— 别人编辑器存的合法设置带 BOM 时，
     *  不剥就会静默回默认，用户看到"我存的表情全没了"。 */
    if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1)
    if (txt.length > MAX_JSON) throw new Error('设置文件太大')
    return JSON.parse(txt)
  } catch (e) {
    if (e && /太大/.test(String(e.message))) throw e
    return fallback()
  }
}
const writeJson = (file, obj) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8')
}

export function createStudio({ stateDir, skins, log = () => { } } = {}) {
  const settingDir = (id) => {
    if (id === 'builtin') return join(stateDir, 'studio', 'builtin')
    /* 🔴 未知 skinId 一律拒绝（B4）：skins.dirOf 对不认识的 id 会兜底回内置目录，
     *   直接写就会把 expressions.json 写进插件 assets/，污染安装目录。 */
    let reg = null
    try { reg = skins.readRegistry ? skins.readRegistry() : null } catch { reg = null }
    if (!reg || !reg.skins || !reg.skins[id]) throw new Error('没有这个形象：' + (id || '(空)'))
    return skins.dirOf(id)
  }
  const exprFile = (id) => join(settingDir(id), 'expressions.json')
  const rigFile = (id) => join(settingDir(id), 'rig.json')

  const readExpressions = (id) => {
    try { return validateExpressions(readJson(exprFile(id), defaultExpressions)) }
    catch (e) { if (/schema|presets|表情|没有这个形象/.test(String(e.message))) throw e; return defaultExpressions() }
  }
  const readRig = (id) => {
    try { return validateRig(readJson(rigFile(id), defaultRig)) }
    catch (e) { if (/schema|rig|没有这个形象/.test(String(e.message))) throw e; return defaultRig() }
  }
  const writeExpressions = (id, doc) => {
    const clean = validateExpressions(doc)
    writeJson(exprFile(id), clean)
    log('studio expressions saved ' + id)
    return clean
  }
  const writeRig = (id, doc) => {
    const clean = validateRig(doc)
    writeJson(rigFile(id), clean)
    log('studio rig saved ' + id)
    return clean
  }
  /* ⭐（B34）损坏的设置文件不再把 Studio 锁死：读失败回默认 + warning 字段。
   *  下一次保存会用默认值整体覆盖坏文件 —— 自愈。
   *  例外：未知 skinId（没有这个形象）仍然硬失败，B4 的闸不放松。 */
  const state = (id) => {
    try {
      return { ok: true, skinId: id, expressions: readExpressions(id), rig: readRig(id) }
    } catch (e) {
      if (/没有这个形象/.test(String(e?.message))) throw e
      return {
        ok: true, skinId: id,
        expressions: defaultExpressions(), rig: defaultRig(),
        warning: String(e?.message || e),
      }
    }
  }

  /** 导出设置 JSON（换电脑可迁移）。 */
  const exportSettings = (id) => ({
    schema: SETTINGS_SCHEMA, skinId: id,
    expressions: readExpressions(id), rig: readRig(id),
  })
  /** 导入设置 JSON：整体校验通过才落盘，绝不留半份。 */
  const importSettings = (id, doc) => {
    if (!isObj(doc) || str(doc.schema) !== SETTINGS_SCHEMA) throw new Error('不是 Pet Studio 设置文件')
    const e = validateExpressions(doc.expressions)
    const r = validateRig(doc.rig)
    writeJson(exprFile(id), e)
    writeJson(rigFile(id), r)
    return state(id)
  }

  return {
    settingDir, exprFile, rigFile, readExpressions, readRig,
    writeExpressions, writeRig, state, exportSettings, importSettings,
    /*（B35）save 路由先校验两份再落盘 —— 用同一套校验器，保证原子性。 */
    validateExpressions, validateRig,
  }
}
