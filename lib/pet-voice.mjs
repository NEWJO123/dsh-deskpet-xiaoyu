/**
 * dsh-deskpet-xiaoyu —— 语音档案库
 * ============================================================================
 * 一份档案 = 音色 + 音调 pitch + 语速 rate + 试听文本。
 *
 * ⚠️ 不重新造 TTS：底层 lib/pet-tts.mjs 早就支持 rate/pitch，
 *    /pet/tts 也早就收这两个参数。这里只管「档案存哪、怎么校验、
 *    怎么把档案翻译成 /pet/tts 的查询参数」。
 * ⚠️ 两个值最终会拼进命令行，必须在这里先夹一遍（pet-tts 里还有第二道闸）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join, dirname } from 'node:path'

export const VOICE_SCHEMA = 'deskpet-voice-profiles/v1'
export const DEFAULT_PROFILE_ID = 'default'
export const DEFAULT_SAMPLE = '你好呀，我是小鱼，今天也陪着你～'

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const VOICE_RE = /^[A-Za-z0-9_-]{1,64}$/
const PROVIDER_RE = /^[a-z0-9_-]{1,32}$/
const PITCH_RE = /^([+-]?\d{1,3})Hz$/i
const RATE_RE = /^([+-]?\d{1,3})%$/

export function normalizePitch(v) {
  const s = String(v ?? '').trim() || '+0Hz'
  const m = PITCH_RE.exec(s)
  if (!m) throw new Error('音调格式不对（要 +10Hz / -5Hz 这种）')
  const n = Math.max(-50, Math.min(50, Number(m[1])))
  return (n >= 0 ? '+' : '') + n + 'Hz'
}

export function normalizeRate(v) {
  const s = String(v ?? '').trim() || '+0%'
  const m = RATE_RE.exec(s)
  if (!m) throw new Error('语速格式不对（要 +10% / -5% 这种）')
  const n = Math.max(-50, Math.min(100, Number(m[1])))
  return (n >= 0 ? '+' : '') + n + '%'
}

/** 归一化一份档案；坏字段一律抛人话错误，不静默兜底。 */
export function normalizeProfile(p, { generateId = false } = {}) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('档案内容是空的')
  const id = String(p.id || '').trim()
    || (generateId ? 'voice-' + Date.now().toString(36) + randomBytes(3).toString('hex') : '')   /*（B30）同毫秒连加也不撞 id */
  if (!ID_RE.test(id)) throw new Error('档案 id 只能是小写字母/数字/_/-')
  const name = String(p.name || '').trim()
  if (!name) throw new Error('档案名字不能为空')
  const voice = String(p.voice || '').trim()
  if (!VOICE_RE.test(voice)) throw new Error('音色只能是字母/数字/_/-（' + (voice || '(空)') + '）')
  const provider = String(p.provider || 'edge').trim().toLowerCase()
  if (!PROVIDER_RE.test(provider)) throw new Error('语音服务名字不合法')
  return {
    id, name, voice, provider,
    pitch: normalizePitch(p.pitch),
    rate: normalizeRate(p.rate),
    sample: String(p.sample || DEFAULT_SAMPLE).slice(0, 100),
    readonly: Boolean(p.readonly),
  }
}

/** 档案 → /pet/tts 的查询参数（试听和桌宠说话都走这一份翻译）。 */
export function previewParams(profile, text) {
  const p = profile || {}
  return {
    text: String(text || p.sample || DEFAULT_SAMPLE).slice(0, 200),
    voice: String(p.voice || ''),
    provider: String(p.provider || 'edge'),
    pitch: normalizePitch(p.pitch),
    rate: normalizeRate(p.rate),
  }
}

export function createVoiceProfiles({ stateDir, log = () => { }, catalog = [] } = {}) {
  const file = () => join(stateDir, 'voice-profiles.json')
  const settingsFile = () => join(stateDir, 'voice-settings.json')
  /* ⭐ 2026-11-07：音色目录（那 10 个国内音色）。
   *   以前形象卡的「声音」下拉只有**语音档案**，而档案要先去「管理声音」建
   *   ⇒ 新用户看到的是"跟人格 / 不绑定 / 默认"三个**其实同一个声音**的选项。
   *   ⇒ 现在音色也能直接选：把音色 id 存进 voiceId，
   *      voices.get() 认得它 ⇒ 运行时就用那个音色（不必先建档案）。 */
  const catalogList = () => (Array.isArray(catalog) ? catalog : []).map((v) => ({
    id: String(v?.id || ''), name: String(v?.name || ''), tag: String(v?.tag || ''),
  })).filter((v) => v.id)

  const fallback = () => {
    let v = {}
    try { v = JSON.parse(readFileSync(settingsFile(), 'utf8')) || {} } catch { /* 没有就用内置默认 */ }
    return {
      schema: VOICE_SCHEMA,
      profiles: [{
        id: DEFAULT_PROFILE_ID, name: '默认（跟随全局语音设置）',
        voice: String(v.voice || 'zh-CN-XiaoyiNeural'),
        provider: String(v.provider || 'edge'),
        pitch: normalizePitch(v.pitch || '+0Hz'),
        rate: normalizeRate(v.rate || '+0%'),
        sample: DEFAULT_SAMPLE, readonly: true,
      }],
    }
  }

  const read = () => {
    try {
      const raw = JSON.parse(readFileSync(file(), 'utf8'))
      if (raw && raw.schema === VOICE_SCHEMA && Array.isArray(raw.profiles) && raw.profiles.length) return raw
    } catch { /* 没有/坏了就回默认 */ }
    return fallback()
  }
  const write = (r) => {
    mkdirSync(dirname(file()), { recursive: true })
    writeFileSync(file(), JSON.stringify(r, null, 2) + '\n', 'utf8')
  }

  const list = () => read().profiles
  /* ⭐ 2026-11-07：档案里没有、但它是目录里的一个**音色** ⇒ 现算一份档案。
   *   这样"形象卡直接选音色"不用先建档案也能在运行时生效。 */
  const get = (id) => {
    const key = String(id || '')
    if (!key) return null
    const hit = read().profiles.find((p) => p.id === key)
    if (hit) return hit
    const v = catalogList().find((x) => x.id === key)
    if (!v) return null
    return {
      id: v.id, name: v.name + (v.tag ? '（' + v.tag + '）' : ''), voice: v.id,
      provider: 'edge', pitch: '+0Hz', rate: '+0%', sample: DEFAULT_SAMPLE, readonly: false,
      fromCatalog: true,
    }
  }

  const upsert = (p) => {
    const r = read()
    const clean = normalizeProfile(p, { generateId: true })
    const i = r.profiles.findIndex((x) => x.id === clean.id)
    if (i >= 0) {
      // readonly 只锁 id 与「不许删」，内容（音调/音色）仍然可以改
      clean.readonly = Boolean(r.profiles[i].readonly)
      r.profiles[i] = clean
    } else {
      clean.readonly = false
      r.profiles.push(clean)
    }
    write(r)
    log('voice profile saved ' + clean.id)
    return clean
  }

  const remove = (id) => {
    if (id === DEFAULT_PROFILE_ID) throw new Error('默认档案不能删（它是全局语音设置的兜底）')
    const r = read()
    if (!r.profiles.some((p) => p.id === id)) throw new Error('没有这个语音档案：' + id)
    r.profiles = r.profiles.filter((p) => p.id !== id)
    write(r)
    return r.profiles
  }

  return { list, get, upsert, remove, read, previewParams, catalog: catalogList }
}
