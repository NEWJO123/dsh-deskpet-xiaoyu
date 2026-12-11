// lib/pet-greeting.mjs —— 「回来那句话」用真实素材现编
// ============================================================================
// ⭐ 2026-11-12 陪伴感研究第 1 轮的 P0-2：
//   回来问候原来三层全是**预写**——emotion.RECONNECT_LINES（短/中/长三档）、
//   heart.welcomeLine（固定 3 句）、纪念日一句（「今天是我们认识第 N 天呀。」）。
//   每次回来听到同一句 = 预设感，违反红线（「要有强烈被陪伴的感觉…以此为所有的
//   判断标准」）和主人「我不喜欢预设」。
//
// ## 做法
//   · 素材全是**真的**（关系心脏的 moments/careNotes、记忆 vault 的最新情节摘要、
//     离开时长、时段、心情、纪念日），只让模型把它们组织成**一句她的话**。
//   · 预写句降级为**离线兜底**：模型慢了 / 坏了 / 说出来像机器 ⇒ 原样退回旧链路。
//     插件永远有话可说，只是"有真素材时说真话"。
//   · 0 新配置、0 新词。触发频率低（>2h 没见才会问候），token 成本可忽略
//     （主人 2026-11-11：「不考虑 token，只考虑质量」）。
//
// ## 铁律
//   · 这个模块**永不抛错、永不返回机器腔**：任何失败都返回 ''，由调用方退回预写句。
//   · 洗出来的句子超过 44 字直接不要（超过 30 字很多 = 模型没听话），**不截断**
//     —— 半句话比预写句更伤陪伴感。
//   · 纯函数 + 注入 askModel，离线可单测。
// ============================================================================

import { askModel } from './pet-brain.mjs'

/** 时段叫法（跟 pet-heart.contextFor 同一套桶，别再造一份）。 */
export function daypartOf(nowMs = Date.now()) {
  const d = new Date(Number(nowMs) || Date.now())
  const h = d.getHours()
  if (h < 6) return '深夜'
  if (h < 11) return '早上'
  if (h < 13) return '中午'
  if (h < 18) return '下午'
  if (h < 23) return '晚上'
  return '深夜'
}

/** 离开时长的一句话（不精确到分钟 —— 人不会那样说话）。 */
export function hoursAwayText(hoursAway) {
  const h = Number(hoursAway)
  if (!Number.isFinite(h) || h <= 0) return ''
  if (h < 1) return '不到一小时'
  return `约 ${Math.round(h)} 小时`
}

/** 心脏里的「一起经历/照顾」条目 → 干净的短句数组。 */
function pickNotes(list, max, slice = 60) {
  return (Array.isArray(list) ? list : [])
    .map((x) => String(x && x.text ? x.text : '').replace(/\s+/g, ' ').trim().slice(0, slice))
    .filter(Boolean)
    .slice(-max)
}

/**
 * 收集素材。所有输入都允许缺 —— 缺了就少一段，不编。
 * @param {{hoursAway?:number, heartState?:object|null, episode?:string,
 *           moodLabel?:string, anniversaryLine?:string, now?:number}} input
 */
export function collectGreetingMaterials(input = {}) {
  const hs = input.heartState && typeof input.heartState === 'object' ? input.heartState : null
  return {
    hoursAwayText: hoursAwayText(input.hoursAway),
    daypart: daypartOf(input.now),
    daysKnown: Number(hs && hs.daysKnown) || 0,
    moodLabel: String(input.moodLabel || '').trim(),
    moments: pickNotes(hs && hs.moments, 3),
    care: pickNotes(hs && hs.careNotes, 2),
    episode: String(input.episode || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    anniversaryLine: String(input.anniversaryLine || '').trim(),
  }
}

/** 这些字一出现就当她没说人话（红线：不许像系统播报）。 */
const MACHINE_RE = /(已就位|检测到|运行正常|待命中|陪伴协议|系统运行|模块|已加载|加载完成|校验通过|错误码|服务已|已上线|协议已|system|module|online)/i

/**
 * 洗一句模型产出。不合规矩返回 ''（调用方退回预写句），**绝不截断半句话**。
 * @param {string} raw
 * @param {{maxLen?:number}} [opt]
 */
export function sanitizeGreetingLine(raw, opt = {}) {
  const maxLen = Number(opt.maxLen) > 0 ? Number(opt.maxLen) : 44
  let s = String(raw ?? '')
  /* 只取第一行非空内容 —— 模型爱在后面补解释，那些全丢。 */
  s = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || ''
  /* 去包裹引号和结尾句号后多余的空白 */
  s = s.replace(/^[\s「」『』"'“”]+|[\s「」『』"'“”]+$/g, '').trim()
  if (!s) return ''
  if (/^\s*[\[{]/.test(s)) return ''          // JSON / 列表
  if (/\[\[|\]\]/.test(s)) return ''          // 动作/弹幕标记漏出来了
  if (MACHINE_RE.test(s)) return ''
  if (s.length > maxLen) return ''
  return s
}

/**
 * 拼提示词。persona 是 personas/*.json 那份（name / chat_style）。
 * @param {{persona?:object, materials?:object}} input
 * @returns {{system:string, text:string}}
 */
export function buildGreetingPrompt(input = {}) {
  const p = input.persona && typeof input.persona === 'object' ? input.persona : {}
  const m = input.materials && typeof input.materials === 'object' ? input.materials : {}
  const name = String(p.name || '小鱼').trim() || '小鱼'
  const style = String(p.chat_style || '').trim()
  const system = [
    `你在写桌面宠物「${name}」见到主人回来时说的第一句话。`,
    style ? `说话方式（必须照做）：${style}` : '',
    '只输出这一句话本身：不要引号、不要解释、不要 JSON、不要列点。',
    '要求：',
    '· 一句话，不超过 30 个字',
    '· 像一直在这儿等着的人，看见他回来的那一刻自然说出口的话',
    '· 可以接住素材里真实的一件事（轻轻地提），但不许复述素材原文，更不许编没发生的事',
    '· 你看不到窗外：不许写天气、窗外、温度、季节 —— 除非素材里他亲口说过',
    '· 不许说「系统」「检测」「已就位」「运行」这类机器话；不许提「模型」「记忆库」',
    '· 第一人称；叫他「主人」',
    '· 没有合适的素材可提，就只说想念/陪着这种真话，别硬凑',
  ].filter(Boolean).join('\n')
  const mat = []
  if (m.hoursAwayText) mat.push(`他离开了：${m.hoursAwayText}`)
  mat.push(`现在时段：${m.daypart || '晚上'}`)
  if (m.daysKnown) mat.push(`你们认识第 ${m.daysKnown} 天`)
  if (m.moodLabel) mat.push(`她现在的状态：${m.moodLabel}`)
  if (m.anniversaryLine) mat.push(`今天是纪念日（可以提）：${m.anniversaryLine}`)
  if (m.moments.length) mat.push(`你们最近一起：${m.moments.join('；')}`)
  if (m.care.length) mat.push(`她记得他的近况：${m.care.join('；')}`)
  if (m.episode) mat.push(`最近的日记：${m.episode}`)
  return { system, text: mat.join('\n') }
}

/**
 * 现编一句问候。**任何失败都返回 ''**（含超时/抛错/产出像机器），由调用方退回预写句。
 * @param {{chat?:{llm:object,route:{provider:string,model:string}}|null,
 *           persona?:object, materials?:object, askModelImpl?:Function,
 *           timeoutMs?:number, log?:Function}} input
 *           —— `chat` 就是 index.js pickRoute() 的返回形状 {llm, route}。
 * @returns {Promise<string>}
 */
export async function generateGreeting(input = {}) {
  const chat = input.chat
  const ask = typeof input.askModelImpl === 'function' ? input.askModelImpl : askModel
  const timeoutMs = Number(input.timeoutMs) > 0 ? Number(input.timeoutMs) : 6500
  try {
    if (!chat || !chat.llm || typeof chat.llm.stream !== 'function' || !chat.route || !chat.route.model) return ''
    const { system, text } = buildGreetingPrompt({ persona: input.persona, materials: input.materials })
    if (!text) return ''
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    const timer = setTimeout(() => { try { ctl?.abort() } catch { } }, timeoutMs)
    let res = null
    try {
      const task = ask({
        llm: chat.llm, route: chat.route, text, history: [], maxTokens: 90, system,
        signal: ctl ? ctl.signal : undefined,
      })
      res = ctl ? await Promise.race([
        Promise.resolve(task),
        new Promise((_, rej) => setTimeout(() => rej(new Error('greeting-timeout')), timeoutMs + 500)),
      ]) : await task
    } finally {
      clearTimeout(timer)
    }
    const line = sanitizeGreetingLine(res && res.say)
    try { if (!line && input.log) input.log('[greeting] 现编没通过检查，退回预写句') } catch { }
    return line
  } catch {
    return ''
  }
}
