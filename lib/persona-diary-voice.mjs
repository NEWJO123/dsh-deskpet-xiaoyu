// lib/persona-diary-voice.mjs —— 日记「声线」映射：人格字段 → 写作指令
// ============================================================================
// 主人 2026-11-15 拍板的日记重设计（调研依据：Generative Agents arXiv 2304.03442
// 反思层——焦点问题 + 带证据的洞察；论文自曝人格失声是可信度最大失分项）。
//
// ## 设计原则
//   · 字段驱动、**全映射**：内置人格（infp.json 等，带 lines/speech/mind/humor）
//     和自定义角色（custom-personas/<id>.json，16 字段）都能算出声线，
//     任何字段缺失都有默认值 —— 不存在落空。
//   · 结构模板三层兜底：mbti 模板 → tone 推导 → 默认感受流。
//     自定义角色 mbti 可空，但 tone 必有（gentle/sharp/energetic/dry 四选一，
//     正好对应四种结构），所以永远有结果。
//   · few-shot 来源自动切换：内置人格用现成台词池（lines.idle/quip 等），
//     自定义角色用主人亲手写的 chatStyle + catchphrases。
// ============================================================================

/** 四种日记结构。键 = tone 的四档（也当 mbti 预设的目标）。 */
const STRUCTURES = {
  gentle: {
    name: '感受流',
    recipe: '开头用「今天/昨晚/刚过零点/早上/下午/晚上」+ 一个真实场景起笔 → 写一个具体的小瞬间（谁说了什么/做了什么）→ 这件事让你心里起了什么感受 → 软软的收尾（句尾可以带～），但别写「我一直都在」这类空话',
  },
  sharp: {
    name: '吐槽体',
    recipe: '开门见山甩出今天真实的一件事（引用原话/动作）→ 你的吐槽 → 一句嘴硬的收尾（「才不是为了你」这种）',
  },
  energetic: {
    name: '元气流水账',
    recipe: '短句连发、感叹号管够 → 今天最带劲的一件真实事写细一点 → 元气满满地收尾',
  },
  dry: {
    name: '条目观察',
    recipe: '按时间列 1~3 条今天真实发生的事 → 一句不带情绪的总结或想法',
  },
}

/** MBTI → 结构预设（自定义角色填了 mbti 就用它）。 */
const MBTI_PRESET = {
  INFP: 'gentle', INFJ: 'gentle', ISFP: 'gentle', ISFJ: 'gentle',
  ENFP: 'energetic', ENFJ: 'energetic', ESFP: 'energetic', ESFJ: 'energetic',
  INTP: 'dry', INTJ: 'dry', ISTP: 'dry', ISTJ: 'dry',
  ESTJ: 'dry', ENTP: 'sharp', ESTP: 'energetic', ENTJ: 'sharp',
}

/** tone → 结构（mbti 为空时的推导；tone 四档正好四结构）。 */
const TONE_STRUCTURE = { gentle: 'gentle', sharp: 'sharp', energetic: 'energetic', dry: 'dry' }

/** tone → 自动补货关注点（自定义角色没有 mind.focus 时用）。 */
const FOCUS_BY_TONE = {
  gentle: '主人的状态和感受（累不累、卡住了没、心情）',
  sharp: '今天哪里不对劲、值得吐槽的点',
  energetic: '今天最好玩、最带劲的瞬间',
  dry: '今天实际发生了什么、有什么变化',
}

/**
 * 人格字段 → 日记声线。
 * @param {object} persona loadPersona() 的结果（内置 JSON 或自定义 16 字段）。
 * @returns {object} voice：selfName / address / 结构模板 / focus / fewShot / taboo 等
 */
export function personaDiaryVoice(persona = {}) {
  const sp = persona.speech || {}
  const humor = persona.humor || {}
  const mind = persona.mind || {}

  const selfName = String(persona.selfName || sp.selfName || '小鱼').trim()
  const address = String(persona.address || sp.address || '主人').trim()
  const tone = String(persona.tone || sp.tone || 'gentle').toLowerCase()
  const mbti = String(persona.mbti || '').toUpperCase()
  const chatStyle = String(persona.chatStyle || persona.chat_style || '').trim()
  const taboo = String(persona.taboo || '').trim()
  const catchphrases = Array.isArray(persona.catchphrases) ? persona.catchphrases.filter(Boolean) : []

  /* few-shot 语气样例：内置用台词池，自定义用口头禅；去重后最多 5 条。 */
  const fewShot = []
  for (const src of [persona.lines && persona.lines.idle, persona.lines && persona.lines.quip, sp.care]) {
    if (Array.isArray(src)) for (const l of src.slice(0, 3)) { const s = String(l).trim(); if (s) fewShot.push(s) }
  }
  for (const c of catchphrases.slice(0, 3)) { const s = String(c).trim(); if (s) fewShot.push(s) }
  const fewShotUniq = [...new Set(fewShot)].slice(0, 5)

  /* 结构三层兜底：mbti 预设 → tone 推导 → 默认感受流。 */
  const structureKey = MBTI_PRESET[mbti] || TONE_STRUCTURE[tone] || 'gentle'
  const structure = STRUCTURES[structureKey] || STRUCTURES.gentle

  /* 焦点引导：内置人格有 mind.focus（INFP 原文就是「主人的状态和感受」）；
     自定义角色按 tone 推导。 */
  const focus = String(mind.focus || FOCUS_BY_TONE[tone] || FOCUS_BY_TONE.gentle).trim()
  const humorLens = String(humor.lens || '').trim()
  const signature = Array.isArray(humor.signature) ? humor.signature.filter(Boolean).slice(0, 2) : []

  return {
    selfName,
    address,
    tone,
    mbti,
    structureKey,
    structureName: structure.name,
    structureRecipe: structure.recipe,
    chatStyle,
    taboo,
    fewShot: fewShotUniq,
    focus,
    humorLens,
    signature,
  }
}
