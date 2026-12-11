/**
 * dsh-deskpet-xiaoyu —— 双桌宠名册（cast）
 * ============================================================================
 * 两只桌宠 = 两个 PetHost 进程，各自一份 pet-window-state[-partner].json。
 * 这里只管「谁用哪套形象 / 哪个人格 / 哪个语音档案」的解析，不碰进程、不碰 HTTP。
 *
 * 语音解析顺序（2026-11-06 收口后）：
 *   ① 相声角色绑定（dou/peng/talk，形象 + 声音同一张表，仅表演时使用）
 *   ② 形象卡 / 人格绑定的语音档案（pet-skin）
 *   ③ 空 = 全局语音设置
 * 旧版的 cast.main/partner.voiceId 与 crosstalk.roleVoices 只在 normalize 时迁移一次。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { BUILTIN_PERSONA_IDS, isPersonaId } from './pet-custom-persona.mjs'

export const CAST_SCHEMA = 'deskpet-cast/v1'
/* ⭐ 2026-11-20 多自定义角色：PERSONAS 只保留「内置 5 + 老 custom」作为默认键。
 *   真正能不能用一律走 isPersonaId()（custom-xxx 也认）——别再拿这个数组挡人。 */
export const PERSONAS = [...BUILTIN_PERSONA_IDS, 'custom']
const INSTANCES = ['main', 'partner']
const STYLES = ['solo', 'duo']
const PARTNER_MODES = ['always', 'performance']
const BINDING_MODES = ['global', 'custom']

/** 一份 personas 绑定表里出现过的合法人格键（内置基础键 + 所有 custom-*）。 */
const personaKeysOf = (src) => {
  const out = new Set(PERSONAS)
  if (isObj(src)) for (const k of Object.keys(src)) if (isPersonaId(k)) out.add(k)
  return [...out]
}

export const defaultBindings = () => ({
  mode: 'global',                    // global = 所有模式都用默认卡；custom = 下面按模式单独设
  defaultSkinId: '',                 // 空 = 交给旧版当前形象/内置小鱼兜底
  personas: Object.fromEntries(PERSONAS.map((p) => [p, ''])),
  /* 相声角色：一个角色 = 形象 + 声音，成对绑定。
   * 旧版的 roles.dou/peng/talk 字符串和 crosstalk.roleVoices 在 normalize 时迁移到这里。 */
  roles: {
    dou: { skinId: '', voiceId: '' },
    peng: { skinId: '', voiceId: '' },
    talk: { skinId: '', voiceId: '' },
  },
})

export const defaultCast = () => ({
  schema: CAST_SCHEMA,
  partnerMode: 'performance', // performance = 平时只有一只；always = 两只常驻（默认不突然改桌面）
  cast: {
    main: { skinId: '', persona: '', voiceId: '' },   // persona 空 = 跟主配置 cfg.petPersona
    partner: { skinId: '', persona: 'entp', voiceId: '' },
  },
  crosstalk: {
    style: 'solo',              // solo = 脱口秀（一只小鱼说话）；duo = 双口相声
  },
  bindings: defaultBindings(),
})

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const str = (v, max = 80) => String(v ?? '').slice(0, max)

/** 归一化一份名册配置；不认识的值一律回默认，绝不把任意对象写盘。 */
export function normalizeCast(raw, { skins = [], voices = [] } = {}) {
  const d = defaultCast()
  if (!isObj(raw)) return d
  const skinIds = new Set(skins.map((s) => String(s.id)))
  const voiceIds = new Set(voices.map((v) => String(v.id)))
  const okSkin = (v) => { const s = str(v); return s && skinIds.has(s) ? s : '' }
  const okVoice = (v) => { const s = str(v); return s && voiceIds.has(s) ? s : '' }
  const okPersona = (v, fallback) => { const s = str(v); return isPersonaId(s) ? s : fallback }
  const out = d
  if (PARTNER_MODES.includes(str(raw.partnerMode))) out.partnerMode = str(raw.partnerMode)
  if (isObj(raw.cast)) {
    for (const id of INSTANCES) {
      const c = raw.cast[id]
      if (!isObj(c)) continue
      out.cast[id] = {
        skinId: okSkin(c.skinId),
        persona: id === 'main' ? (str(c.persona) ? okPersona(c.persona, '') : '') : okPersona(c.persona, 'entp'),
        voiceId: okVoice(c.voiceId),
      }
    }
  }
  if (isObj(raw.crosstalk)) {
    if (STYLES.includes(str(raw.crosstalk.style))) out.crosstalk.style = str(raw.crosstalk.style)
  }
  /* 2026-11-06 形象卡：一张统一的绑定表。老配置没有这段，默认 global + 空。 */
  const legacyRoleVoices = isObj(raw.crosstalk && raw.crosstalk.roleVoices) ? raw.crosstalk.roleVoices : {}
  if (isObj(raw.bindings)) {
    const b = raw.bindings
    if (BINDING_MODES.includes(str(b.mode))) out.bindings.mode = str(b.mode)
    out.bindings.defaultSkinId = okSkin(b.defaultSkinId)
    if (isObj(b.personas)) for (const p of personaKeysOf(b.personas)) out.bindings.personas[p] = okSkin(b.personas[p])
    if (isObj(b.roles)) {
      for (const k of ['dou', 'peng', 'talk']) {
        if (b.roles[k] === undefined) continue
        const val = b.roles[k]
        const rec = isObj(val) ? val : { skinId: val }
        /* 新对象以自己显式的 voiceId 为准；老字符串优先接旧版 crosstalk.roleVoices。 */
        out.bindings.roles[k] = {
          skinId: okSkin(rec.skinId),
          voiceId: okVoice(rec.voiceId !== undefined ? rec.voiceId : legacyRoleVoices[k]),
        }
      }
    }
  }
  /* 老字段迁移：旧版两只桌宠各自的 skinId/voiceId 不再参与运行，
   * 只在新角色表对应项为空时补进去，避免旧配置丢绑定。 */
  for (const k of ['dou', 'peng', 'talk']) {
    if (!out.bindings.roles[k].voiceId) out.bindings.roles[k].voiceId = okVoice(legacyRoleVoices[k])
  }
  if (isObj(raw.cast)) {
    for (const inst of INSTANCES) {
      const c = raw.cast[inst]
      if (!isObj(c)) continue
      const legacySkin = okSkin(c.skinId)
      const legacyVoice = okVoice(c.voiceId)
      const roles = inst === 'main' ? ['dou', 'talk'] : ['peng']
      for (const k of roles) {
        if (!out.bindings.roles[k].skinId && legacySkin) out.bindings.roles[k].skinId = legacySkin
        if (!out.bindings.roles[k].voiceId && legacyVoice) out.bindings.roles[k].voiceId = legacyVoice
      }
    }
  }
  return out
}

export function createCast({ stateDir, skins, voices, log = () => { } } = {}) {
  const file = () => join(stateDir, 'pet-instances.json')
  const skinList = () => { try { return skins.list() } catch { return [] } }
  const voiceList = () => { try { return voices.list() } catch { return [] } }

  const read = () => {
    let raw = null
    try { if (existsSync(file())) raw = JSON.parse(readFileSync(file(), 'utf8')) } catch { /* 坏了就回默认 */ }
    return normalizeCast(raw, { skins: skinList(), voices: voiceList() })
  }
  const write = (patch) => {
    const merged = read()
    if (isObj(patch)) {
      if (patch.partnerMode !== undefined) merged.partnerMode = PARTNER_MODES.includes(String(patch.partnerMode)) ? String(patch.partnerMode) : merged.partnerMode
      if (isObj(patch.cast)) for (const id of INSTANCES) if (isObj(patch.cast[id])) Object.assign(merged.cast[id], patch.cast[id])
      if (isObj(patch.crosstalk)) {
        if (patch.crosstalk.style !== undefined) merged.crosstalk.style = STYLES.includes(String(patch.crosstalk.style)) ? String(patch.crosstalk.style) : merged.crosstalk.style
        /* 兼容旧调用：roleVoices 写入新角色表的声音字段，不再保留第二套存储。 */
        if (isObj(patch.crosstalk.roleVoices)) {
          for (const k of ['dou', 'peng', 'talk']) {
            if (patch.crosstalk.roleVoices[k] !== undefined) {
              merged.bindings.roles[k].voiceId = String(patch.crosstalk.roleVoices[k] || '')
            }
          }
        }
      }
      if (isObj(patch.bindings)) {
        const b = patch.bindings
        if (b.mode !== undefined) merged.bindings.mode = BINDING_MODES.includes(String(b.mode)) ? String(b.mode) : merged.bindings.mode
        if (b.defaultSkinId !== undefined) merged.bindings.defaultSkinId = String(b.defaultSkinId || '')
        if (isObj(b.personas)) for (const p of personaKeysOf(b.personas)) if (b.personas[p] !== undefined) merged.bindings.personas[p] = String(b.personas[p] || '')
        if (isObj(b.roles)) {
          for (const k of ['dou', 'peng', 'talk']) {
            if (b.roles[k] === undefined) continue
            const val = b.roles[k]
            if (isObj(val)) {
              if (val.skinId !== undefined) merged.bindings.roles[k].skinId = String(val.skinId || '')
              if (val.voiceId !== undefined) merged.bindings.roles[k].voiceId = String(val.voiceId || '')
            } else {
              merged.bindings.roles[k].skinId = String(val || '')
            }
          }
        }
      }
    }
    const clean = normalizeCast(merged, { skins: skinList(), voices: voiceList() })
    mkdirSync(dirname(file()), { recursive: true })
    writeFileSync(file(), JSON.stringify(clean, null, 2) + '\n', 'utf8')
    log('cast saved')
    return clean
  }

  /** 解析一只桌宠该用什么：形象 / 人格 / 语音档案。ctx.persona 是主配置人格。
   *  ctx.performing = 当前是否正在表演（决定用逗哏/捧哏/脱口秀绑定）。 */
  const resolve = (id, ctx = {}) => {
    const c = read()
    const inst = INSTANCES.includes(id) ? id : 'main'
    const conf = c.cast[inst]
    const persona = (inst === 'main' && !conf.persona) ? String(ctx.persona || 'infp') : (conf.persona || 'entp')
    const role = c.crosstalk.style === 'duo' ? (inst === 'main' ? 'dou' : 'peng') : 'talk'
    const b = c.bindings || defaultBindings()
    /* 2026-11-06 统一绑定表：
     *   表演中 → 逗哏/捧哏/脱口秀角色卡（形象和声音都在同一行）
     *   平时   → 该人格绑的卡（仅「按模式设置」时）；没单独选就用默认卡
     *   最后才兼容旧版 main/partner 显式 skinId 与旧的人格主形象。 */
    const roleCfg = b.roles[role] || { skinId: '', voiceId: '' }
    const picked = ctx.performing
      ? (roleCfg.skinId || '')
      : (b.mode === 'custom' ? (b.personas[persona] || '') : '')
    const skinId = picked || b.defaultSkinId || conf.skinId || skins.effectiveSkinId(persona)
    /* 🔴 2026-11-07（真 bug，实测）：绑定表 / registry 可能指着**素材目录已经没了**的卡
     *   （换机器只拷了 registry.json / 手工清理 / 杀软隔离）。
     *   以前照样用那个 id ⇒ 素材回退成内置小鱼 ⇒ 主人看到"我那张卡不见了，她变回默认小鱼了"，
     *   面板里又没有这张卡，也没有任何解释。
     *   ⇒ 现在：只用**真在**的卡；不在了就回内置小鱼（她至少有身体）。 */
    const skinOk = skinId && (skins.exists ? skins.exists(skinId) : true)
    const finalSkin = skinOk ? skinId : (skins.effectiveSkinId ? skins.effectiveSkinId(persona) : 'builtin')
    if (skinOk !== finalSkin) {
      log(`形象「${skinId}」的素材没了 ⇒ 改用「${finalSkin}」`)
    }
    /* 声音解析：表演中的角色卡 > 形象卡绑定 > 人格绑定。 */
    const voiceId = (ctx.performing ? roleCfg.voiceId : '')
      || skins.voiceIdFor({ persona, skinId: finalSkin })
    const p = voiceId ? voices.get(voiceId) : null
    const pitchOverride = skins.voicePitchFor ? skins.voicePitchFor(finalSkin) : ''
    const rateOverride = skins.voiceRateFor ? skins.voiceRateFor(finalSkin) : ''
    return {
      instance: inst,
      persona,
      skinId: finalSkin,
      voiceId,
      voiceProfile: p ? {
        id: p.id, voice: p.voice, provider: p.provider,
        pitch: pitchOverride || p.pitch, rate: rateOverride || p.rate,
      } : ((pitchOverride || rateOverride) ? { pitch: pitchOverride || '+0Hz', rate: rateOverride || '+0%' } : null),
    }
  }

  /** 该不该显示第二只：常驻 / 只在双口相声表演时。 */
  const partnerVisible = (performing = false) => {
    const c = read()
    if (c.partnerMode === 'always') return true
    return Boolean(performing) && c.crosstalk.style === 'duo'
  }

  const state = () => ({ ok: true, cast: read(), instances: INSTANCES })

  return { read, write, resolve, partnerVisible, state, file }
}
