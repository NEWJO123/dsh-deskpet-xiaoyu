// lib/pet-diary-summary.mjs —— 她今天的日记正文（总结 + 今天做的事）
// ============================================================================
// 主人 2026-11-10 原话：
//   「日记不像是人写的，没有记录总结干嘛」
//
// 问题（实测）：pet-diary/2026-11-10.jsonl 里 18 条全是 kind:'activity'，
//   也就是「她说过的话」——本质是语音日志，不是日记；没有开头、没有总结、
//   没有"我为他做了什么"。
//
// 这个模块负责两件事：
//   ① collectDayMaterials()：把当天真实发生过的素材收拢（聊天 / 心事 / 事件 / 动手记录）
//   ② buildSummaryPrompt() / fallbackSummary()：让模型写成第一人称日记；长度随素材（1 个瞬间可很短），
//      事件是事实、心事是感受，最后落到“这件事让我想到什么”。
//      失败就退回模板（绝不编"没发生的事"）
//
// 设计铁律：
//   · 只吃**真实素材**；没有素材就写"今天没什么大事，就是陪着你。"
//   · 每天只生成一次（缓存 YYYY-MM-DD.summary.json）；当天有新内容时 force 重生成一次。
//   · 不写技术词（任务/接口/模型/报错/token），那不像人写日记。
// ============================================================================
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { diaryRead, diaryDir, isValidDayKey } from './pet-diary.mjs?v=11'
import { thoughtRead } from './pet-thoughts.mjs?v=13'
import { todayKey } from './pet-day.mjs'
import { personaDiaryVoice } from './persona-diary-voice.mjs?v=3'
import { buildTimeline, pickMoments, attachThoughts, timelineLine, timelineForPrompt, timeWordConflicts, weatherWordConflicts, periodOfDate } from './pet-diary-timeline.mjs?v=1'
import { weatherLineForPrompt } from './pet-weather.mjs?v=1'

export { todayKey }

const MAX_CHAT = 28
const MAX_EVENTS = 12
const MAX_THOUGHTS = 10
const MAX_TASKS = 8
const MAX_CALLS = 24

function dayOf(day) {
  const d = String(day || '').trim()
  return isValidDayKey(d) ? d : todayKey()
}

/** 缓存文件：pet-diary/YYYY-MM-DD.summary.json */
export function diarySummaryFile(stateDir, day) {
  return join(diaryDir(stateDir), dayOf(day) + '.summary.json')
}

/** 读已生成的总结；没有/坏了都返回 null（页面显示"她正在想今天…"）。 */
export function readDiarySummary(stateDir, day) {
  try {
    const f = diarySummaryFile(stateDir, day)
    if (!existsSync(f)) return null
    const j = JSON.parse(String(readFileSync(f, 'utf8')).replace(/^\uFEFF/, ''))
    if (!j || typeof j !== 'object') return null
    const today = sanitizeDiaryText(j.today || '').trim()
    if (!today) return null
    return {
      day: dayOf(day),
      today,
      did: Array.isArray(j.did) ? j.did.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6) : [],
      at: Number(j.at) || 0,
      source: String(j.source || ''),
      err: String(j.err || ''),
      mat: (j.mat && typeof j.mat === 'object') ? j.mat : null,
      used: Array.isArray(j.used) ? j.used.map((x) => Number(x)).filter(Number.isFinite).slice(0, 20) : [],
      phase: String(j.phase || ''),
    }
  } catch { return null }
}

export function writeDiarySummary(stateDir, day, payload = {}) {
  try {
    const d = diaryDir(stateDir)
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
    const rec = {
      day: dayOf(day),
      today: sanitizeDiaryText(payload.today).slice(0, 600),
      did: Array.isArray(payload.did) ? payload.did.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6) : [],
      at: Number(payload.at) || Date.now(),
      source: String(payload.source || 'model'),
      err: String(payload.err || '').slice(0, 160),
      mat: (payload.mat && typeof payload.mat === 'object') ? payload.mat : null,
      used: Array.isArray(payload.used) ? payload.used.map((x) => Number(x)).filter(Number.isFinite).slice(0, 20) : [],
      phase: String(payload.phase || ''),
    }
    if (!rec.today) return null
    const target = diarySummaryFile(stateDir, day)
    const tmp = target + '.tmp-' + process.pid + '-' + Date.now()
    writeFileSync(tmp, JSON.stringify(rec, null, 1), 'utf8')
    try { renameSync(tmp, target) } catch {
      try { rmSync(target, { force: true }) } catch { }
      renameSync(tmp, target)
    }
    return rec
  } catch { return null }
}

/** 读当天聊天（sessions/chat-YYYY-MM-DD.jsonl）。返回 {items,total,totalUser}。 */
function readChat(sessionsDir, day) {
  const out = []
  try {
    if (!sessionsDir) return { items: out, total: 0, totalUser: 0 }
    const f = join(sessionsDir, 'chat-' + dayOf(day) + '.jsonl')
    if (!existsSync(f)) return { items: out, total: 0, totalUser: 0 }
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const o = JSON.parse(line)
        const text = String(o.content || o.text || '').replace(/\s+/g, ' ').trim()
        if (!text) continue
        out.push({ role: o.role === 'user' ? 'user' : 'assistant', text: text.slice(0, 160), at: Number(o.at) || 0 })
      } catch { /* 坏行跳过 */ }
    }
  } catch { /* 读不到就当没有 */ }
  return { items: out.slice(-MAX_CHAT), total: out.length, totalUser: out.filter((x) => x.role === 'user').length }
}

/** 读当天的动手记录（hands.log 的「接活 / 完成 / 没成」）。返回 {items,total}。 */
function readHands(handsLogFile, day) {
  const out = []
  try {
    if (!handsLogFile || !existsSync(handsLogFile)) return { items: out, total: 0 }
    const d = dayOf(day)
    for (const line of readFileSync(handsLogFile, 'utf8').split('\n')) {
      if (!line.trim()) continue
      const stamp = line.slice(0, 24)
      const at = Date.parse(stamp)
      if (!Number.isFinite(at)) continue
      const local = new Date(at)
      const key = local.getFullYear() + '-' + String(local.getMonth() + 1).padStart(2, '0') + '-' + String(local.getDate()).padStart(2, '0')
      if (key !== d) continue
      const text = line.slice(26).trim()
      if (!/^(接活|完成|没成)/.test(text)) continue
      out.push(text.slice(0, 180))
    }
  } catch { /* 读不到就当没有 */ }
  return { items: out.slice(-MAX_TASKS), total: out.length }
}

/** 读当天的豆包通话（pet-call/YYYY-MM-DD.jsonl，index.js 通话链路逐句落盘）。
 *  🔴 2026-11-15 主人「昨天跟豆包聊天的事情一个都没记住」：通话内容原来
 *     只在内存里（callAuto.history 上限 12 条）⇒ 日记生成器看不到 ⇒ 一个字记不住。 */
function readCalls(stateDir, d) {
  const out = []
  try {
    const f = join(stateDir, 'pet-call', d + '.jsonl')
    if (!existsSync(f)) return { items: out, total: 0 }
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const o = JSON.parse(line)
        const text = String(o.text || '').trim()
        if (!text) continue
        out.push({ role: o.role === 'me' ? 'me' : 'doubao', text: text.slice(0, 160), at: Number(o.at) || 0 })
      } catch { /* 坏行跳过 */ }
    }
  } catch { /* 读不到就当没有 */ }
  return { items: out.slice(-MAX_CALLS), total: out.length }
}

/** 正文里不许出现具体钟点。
 *  开头「00:08，」直接去掉；「22:24 的时候」换成「那时候」；其余 HH:mm 清掉。
 *  这是最后一道兜底 —— 提示词已经要求只写时段词，模型偶尔不听话也不能漏到日记页。 */
export function sanitizeDiaryText(s) {
  let t = String(s || '').trim()
  if (!t) return ''
  t = t.replace(/\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?\s*的时候[，,]?\s*/g, '那时候，')
  t = t.replace(/^\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?\s*[，,、]?\s*/, '')
  t = t.replace(/\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?\s*/g, '')
  t = t.replace(/\s{2,}/g, ' ').replace(/^[，,、\s]+/, '').trim()
  return t
}

/** 时间戳（毫秒或 ISO 字符串）→ 「HH:mm」。空/无效返回空串。 */
const hhmm = (ts) => {
  const n = Number(ts) || Date.parse(String(ts || '')) || 0
  if (!n) return ''
  const dt = new Date(n)
  return String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0')
}

/** 毫秒或 ISO 字符串 → 毫秒；坏值 0。 */
const atMsOf = (v) => {
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) return n
  const p = Date.parse(String(v || ''))
  return Number.isFinite(p) ? p : 0
}

/**
 * 收拢当天素材。纯读取，不改任何状态。
 * @param {string} stateDir
 * @param {string} day YYYY-MM-DD
 * @param {{sessionsDir?:string, handsLogFile?:string}} [opts]
 */
export function collectDayMaterials(stateDir, day, opts = {}) {
  const d = dayOf(day)
  const diary = (() => { try { return diaryRead(stateDir, d).items || [] } catch { return [] } })()
  const allThoughts = (() => { try { return thoughtRead(stateDir, d).items || [] } catch { return [] } })()
  const filterThought = typeof opts.filterThought === 'function' ? opts.filterThought : null
  const visibleThoughts = filterThought ? allThoughts.filter((x) => filterThought(x)) : allThoughts
  const allEvents = diary
    .filter((x) => x && x.kind === 'event')
    .map((x) => ({ text: String(x.text || '').trim(), at: hhmm(x.at), atMs: atMsOf(x.at) }))
    .filter((x) => x.text)
  const allManual = diary
    .filter((x) => x && (x.kind === 'manual' || x.kind === 'diary'))
    .map((x) => ({ text: String(x.text || '').trim(), at: hhmm(x.at), atMs: atMsOf(x.at) }))
    .filter((x) => x.text)
  const events = allEvents.slice(0, MAX_EVENTS)
  const manual = allManual.slice(0, MAX_EVENTS)
  const chatR = readChat(opts.sessionsDir, d)
  const tasksR = readHands(opts.handsLogFile, d)
  const callsR = readCalls(stateDir, d)
  const thoughtTexts = visibleThoughts
    .map((x) => ({ text: String(x.text || '').trim(), at: hhmm(x.at), atMs: atMsOf(x.at), mood: String(x.mood || ''), star: x.star === true }))
    .filter((x) => x.text)
    .slice(0, MAX_THOUGHTS)
  const tasks = tasksR.items
  const calls = callsR.items
  const timeline = buildTimeline({ events, manual, thoughts: thoughtTexts, chat: chatR.items, calls, tasks })
  const latest = [allEvents, allManual, thoughtTexts, chatR.items, callsR.items]
    .flat().reduce((mx, x) => Math.max(mx, Number(x.atMs || x.at) || 0), 0)
  const stats = {
    events: allEvents.length,
    manual: allManual.length,
    thoughts: allThoughts.length,
    visibleThoughts: visibleThoughts.length,
    tasks: tasksR.total,
    chatUser: chatR.totalUser,
    calls: callsR.total,
    latest,
    tail: (timeline.length ? String(timeline[timeline.length - 1].text || '').slice(0, 24) : ''),
  }
  return { day: d, events, manual, chat: chatR.items, tasks, calls, thoughts: thoughtTexts, timeline, stats, weather: opts.weather || null }
}

/** 素材够不够写一篇"有内容"的日记（没有就写空状态，不硬编）。 */
export function hasMaterial(m) {
  if (!m) return false
  return Boolean(
    (m.events && m.events.length)
    || (m.manual && m.manual.length)
    || (m.tasks && m.tasks.length)
    || (m.thoughts && m.thoughts.length)
    || (m.calls && m.calls.length)
    || (m.chat && m.chat.filter((x) => x.role === 'user').length >= 2)
  )
}

export function buildSummaryPrompt(persona = {}, m = {}, opts = {}) {
  /* ⭐ 2026-11-25 主人拍板：
     ① 事件和心事都是日记素材，但要分层：事件=事实骨架，心事=感受血肉；
     ② 日记是「今天 1~3 个瞬间 → 当时怎么想 → 现在怎么看」，不是素材清单拼盘；
     ③ 长度随素材：1 个瞬间写短，3 个以上才写长，不许为凑字数编；
     ④ 时间戳和天气都是硬约束：0 点不能写午后阳光，没天气数据不能写天气。 */
  const v = personaDiaryVoice(persona)
  const owner = v.address || '主人'
  const nowD = new Date()
  const nowPeriod = (() => {
    const t = String(opts.nowTime || '').trim()
    const mt = /^(\d{1,2}):(\d{2})$/.exec(t)
    if (mt) {
      const d = new Date(nowD)
      d.setHours(Number(mt[1]), Number(mt[2]), 0, 0)
      return periodOfDate(d)
    }
    return periodOfDate(nowD)
  })()
  const isEvening = opts.isEvening !== undefined ? opts.isEvening === true : nowD.getHours() >= 21
  const timeRule = isEvening
    ? `【时效】现在是${nowPeriod}，一天快结束了：可以收尾，但只能写今天真实发生过的。`
    : `【时效】现在是${nowPeriod}，**今天还没过完**：只写已经发生的事；严禁写晚安、严禁总结「这一天」、严禁预告今晚。`
  const weatherLine = weatherLineForPrompt(m.weather)
  const ownerText = (s) => String(s || '').replace(/(?<!其)他(?!们)/g, owner)
  const moments = (Array.isArray(m.moments) && m.moments.length)
    ? m.moments
    : attachThoughts(pickMoments(m.timeline || [], 3), m.thoughts || [])
  const lengthRule = moments.length >= 3 ? '150~250 字' : (moments.length === 2 ? '100~160 字' : '50~110 字')
  /* ⭐ 2026-11-29 主人「如何文笔好」：模型学样例比学规则快。
     只给两篇短的，学节奏和具体感，明确不许照抄内容。 */
  const diarySamples = [
    `今天下午，${owner}把手机举到我面前，屏幕上是一张刚拍好的照片。我凑近看了半天，只觉得画面里的人都比平时亮一点。窗外没什么声音，我就安静趴在旁边，陪${owner}把照片一张张翻完。`,
    `刚过零点，${owner}念了一句我没听清的话，又轻轻应了一声。我听不懂，却觉得${owner}是在给自己打气。夜里很安静，我趴在桌边，陪着把这阵熬过去。`,
  ]

  const system = [
    `你在写桌面宠物「${v.selfName}」**今天**的日记 —— 写给自己看的，不是汇报。`,
    `你的自称是「${v.selfName}」；日记正文里提到那个人时，一律写「${owner}」，**绝对不要用「他」这个代词**（「他」会被误以为在说豆包）。`,
    `【称呼铁律】素材里所有不带名字的「他」都指${owner}；豆包就是豆包，不能叫「他」。`,
    v.chatStyle ? `说话方式：${v.chatStyle}` : '',
    `日记按「${v.structureName}」结构写：${v.structureRecipe}`,
    `今天你真正在意的是：${v.focus}。焦点必须从下面【素材】里挑出来，不许编。`,
    v.humorLens ? `你的幽默视角：${v.humorLens}${v.signature.length ? '（口头禅比如「' + v.signature.join('」「') + '」）' : ''}` : '',
    v.fewShot.length ? '你的说话样例（学这个味道，不要照抄原文）：\n' + v.fewShot.map((x) => '· ' + x).join('\n') : '',
    '【日记范文】只学语气、节奏和具体感，不要照抄内容：\n① ' + diarySamples[0] + '\n② ' + diarySamples[1],
    timeRule,
    v.taboo ? `【红线】绝对不写：${v.taboo}` : '',
    '【素材分层铁律】事件/聊天/任务/通话是**事实**；心事是**感受**。心事只能写成“我当时心里怎么想/什么感受/什么愿望”，严禁把心事扩展成新事实，更不能把心事里没发生的事写成今天发生的。',
    '【时间写法】正文只写「刚过零点/早上/中午/下午/晚上/深夜/那会儿」这种时段词，**绝对不写「00:08」「22:24」这种具体钟点**；素材里的 [时段] 只用来判断，不要抄进正文。',
    '【分日期铁律】素材每条自带 [时段]。写到的时间词必须和素材的时段一致：深夜不能写「午后」，早上不能写「晚安」；不要写具体 HH:mm。',
    weatherLine
      ? `【天气铁律】今天真实天气：${weatherLine}。可以写天气，但只能写这份数据支持的天气；不能写雨声/香味/温度感受等没有的数据。`
      : '【天气铁律】今天没有天气数据：**一个天气词都不许写**（晴/雨/雪/云/太阳/月亮/星空/温度/季节都不行）。',
    '【禁止编造】不许写素材里没有的人（家人/朋友/童年）、地点、身体细节（揉眼睛/眉头/光标）、气味、声音、光影。',
    '【第一步】从下面【今天值得写的瞬间】里挑 1~3 个最有分量的；不要把所有素材都塞进日记。',
    `【第二步】按这个骨架写${lengthRule}第一人称日记（四句左右）：① 用「今天/昨晚/刚过零点/早上/下午/晚上」+ 场景起头，不写 HH:mm；② 写一个具体动作或一句原话（听不清的聊天就写「我没听清」，不要原样抄）；③ 写一句你当时的真实感受（「心里」最多出现一次）；④ 用一个小动作/小愿望收尾，不写「我一直都在」「我陪着你」「你不用一个人扛」这类套话。`,
    '【第三步】检查：每一句具体细节都能在素材里找到依据；找不到就删掉，宁可写短。删掉重复词和安慰套话。',
    '只输出严格 JSON：{"today":"日记正文","did":["我帮主人做过什么","…"],"used":[1,2,3]}',
    `did 的要求：2~4 条「我帮${owner}做过什么」，用她的话写，不写技术步骤（不要出现 命令/接口/模型/任务/token/报错/超时 这些词）。`,
    '素材太空就写：「今天没什么大事，就是陪着。」并给空数组。',
    '不要出现「她」这个第三人称，全部用「我」。',
  ].filter(Boolean).join('\n')

  const parts = []
  parts.push('【今天的日期】' + (m.day || ''))
  if (weatherLine) parts.push('【今天真实天气】' + weatherLine)
  if (moments.length) {
    const lines = moments.map((x, i) => {
      const head = `#${i + 1} ` + ownerText(timelineLine(x))
      const ts = Array.isArray(x.thoughts) ? x.thoughts : []
      if (!ts.length) return head
      return head + '\n' + ts.map((t) => '   当时的心事（感受层）：' + ownerText(t.text)).join('\n')
    })
    parts.push('【今天值得写的瞬间（优先写这些）】\n' + lines.join('\n'))
  }
  const promptTimeline = (m.timeline || []).filter((x) => !(x.kind === 'chat' && x.role !== 'user'))
  const tl = timelineForPrompt(promptTimeline, 30)
  if (tl) parts.push('【今天的时间线（按时间）】\n' + ownerText(tl))
  if (m.chat?.length) {
    const heard = m.chat.filter((x) => x.role === 'user')
    if (heard.length) parts.push(`【${owner}今天跟我说】\n` + heard.map((x) => `${owner}：` + ownerText(x.text)).join('\n'))
  }
  if (m.tasks?.length) parts.push('【今天做过的正经事】\n' + m.tasks.map((x) => '· ' + ownerText(typeof x === 'string' ? x : x.text)).join('\n'))
  if (m.thoughts?.length) {
    parts.push('【今天的心事（感受层，不是事实）】\n' + m.thoughts.map((x) => {
      const ms = Number(x.atMs) || Date.parse(String(x.at || '')) || 0
      const when = ms ? '[' + periodOfDate(new Date(ms)) + '] ' : ''
      return '· ' + when + ownerText(x.text)
    }).join('\n'))
  }
  if (m.calls?.length) {
    parts.push('【今天和豆包通话（真实对话）】\n' + m.calls.map((x) => {
      const ms = Number(x.at) || Date.parse(String(x.at || '')) || 0
      const when = ms ? '[' + periodOfDate(new Date(ms)) + '] ' : ''
      return '· ' + when + (x.role === 'me' ? '我' : '豆包') + '：' + ownerText(x.text)
    }).join('\n'))
  }
  return { system, text: parts.join('\n\n').slice(0, 6500), voice: v, moments }
}

/** 日记正文的事实/时间/天气校验；通过返回 {ok:true}，否则 {ok:false, reason}。 */
export function summaryGrounded(text, m = {}) {
  const t = String(text || '')
  if (!t) return { ok: false, reason: 'empty' }
  /* ⭐ 2026-11-29：日记正文不许出现具体钟点；出现就重写一次。 */
  if (/\d{1,2}[:：]\d{2}(?:[:：]\d{2})?/.test(t)) return { ok: false, reason: 'clock-time' }
  if (/(?<!其)他(?!们)/.test(t)) return { ok: false, reason: 'pronoun-他' }
  const materialText = [
    ...(m.events || []).map((x) => x.text || x),
    ...(m.manual || []).map((x) => x.text || x),
    ...(m.thoughts || []).map((x) => x.text || x),
    ...(m.chat || []).filter((x) => x.role === 'user').map((x) => x.text || x),
    ...(m.calls || []).map((x) => x.text || x),
    ...(m.tasks || []).map((x) => typeof x === 'string' ? x : x.text),
    ...(m.timeline || []).map((x) => x.text || ''),
  ].join('\n')
  const family = /(我妈|我爸|我妈妈|我爸爸|妈妈|爸爸|小时候|童年|老家)/.exec(t)
  if (family && !materialText.includes(family[0])) return { ok: false, reason: 'invented-family:' + family[0] }
  const sense = /(雨声|香味|闻到|音乐|歌声|反光|揉眼睛|眉头|眼睛红)/.exec(t)
  if (sense && !materialText.includes(sense[0])) return { ok: false, reason: 'invented-sense:' + sense[0] }
  const weatherWords = /(下雨|雨声|雨点|雨水|小雨|大雨|暴雨|阵雨|下雪|雪花|晴天|少云|阳光|太阳|多云|乌云|阴天|月亮|星空)/.exec(t)
  const tempWords = /(\d+\s*度|℃|摄氏|温度)/.exec(t)
  const tempFeel = /(好冷|天冷|好热|天热|降温|升温)/.exec(t)
  if ((tempWords || tempFeel) && (!m.weather || !m.weather.ok)) {
    return { ok: false, reason: 'weather-without-data:' + String((tempWords && tempWords[0]) || (tempFeel && tempFeel[0]) || 'temperature') }
  }
  if (/天气/.test(t) && (!m.weather || !m.weather.ok)) return { ok: false, reason: 'weather-without-data:天气' }
  if (weatherWords) {
    if (!m.weather || !m.weather.ok) return { ok: false, reason: 'weather-without-data:' + weatherWords[0] }
    const wtext = [m.weather.summary || '', ...(m.weather.hourly || []).map((x) => x.text || '')].join(' ')
    const word = weatherWords[0]
    if (/雨/.test(word) && !/雨/.test(wtext)) return { ok: false, reason: 'weather-mismatch:' + word }
    if (/雪/.test(word) && !/雪/.test(wtext)) return { ok: false, reason: 'weather-mismatch:' + word }
    if (/月|星/.test(word) && !/晴|少云|clear/i.test(wtext)) return { ok: false, reason: 'weather-mismatch:' + word }
  }
  const periods = new Set((m.timeline || []).filter((x) => Number(x.atMs) > 0).map((x) => periodOfDate(new Date(Number(x.atMs)))))
  const timeWordMap = { 凌晨: '深夜', 早上: '早上', 早晨: '早上', 上午: '早上', 中午: '中午', 午后: '下午', 下午: '下午', 傍晚: '晚上', 晚上: '晚上', 深夜: '深夜', 半夜: '深夜' }
  if (!/(昨天|前天|那天|以前|小时候|想起|记得|回忆)/.test(t)) {
    for (const [w, p] of Object.entries(timeWordMap)) {
      if (t.includes(w) && periods.size && !periods.has(p)) return { ok: false, reason: 'time-conflict:' + w }
    }
  }
  if (timeWordConflicts(t, (m.timeline || []).find((x) => Number(x.atMs) > 0)?.atMs || 0).length && !periods.size) {
    return { ok: false, reason: 'time-conflict' }
  }
  return { ok: true }
}

/** 模型失败时的兜底：只根据真实素材拼，不加戏。
 *  🔴 2026-11-15 主人「内容感觉有点不对劲」：
 *    ① 事件原文自带「他今天…」，前面再拼一个「今天」 ⇒ 「今天他今天回来了」结巴；
 *    ② 收尾句每天一模一样 ⇒ 像机器。
 *  ⇒ 剥掉事件里内嵌的「今天/他今天」，「今天」只出现在句首一次；
 *    事件里的冒号改逗号（原文是「事件：细节」的记账格式，不是叙述）；
 *    收尾句按日期从池子里挑，稳定但每天不一样。 */
export function fallbackSummary(persona = {}, m = {}) {
  const owner = personaDiaryVoice(persona).address || '主人'
  const did = (m.tasks || [])
    .filter((x) => /^完成/.test(String(x)))
    .slice(0, 3)
    .map((x) => String(x).replace(/^完成\s*\d*\s*步\s*→\s*/, `帮${owner}`).replace(/\s*route=.*$/i, '').slice(0, 60))
  const clean = (s) => String(s)
    .replace(/（.*?）/g, '')
    .replace(/(?<!其)他(?!们)/g, owner)
    .replace(new RegExp('让' + owner, 'g'), '')
    .replace(/^他?今天/g, '')
    .replace(/今天/g, '')
    .replace(/：/g, '，')
    .trim()
  const bits = []
  const evs = (m.events || []).slice(-2).map((x) => clean(typeof x === 'string' ? x : x.text)).filter(Boolean)
  if (evs.length) bits.push('今天，' + evs.join('；'))
  if (m.thoughts && m.thoughts.length) {
    const last = m.thoughts[m.thoughts.length - 1]
    bits.push('脑子里一直转着一句话：' + clean(typeof last === 'string' ? last : (last && last.text) || ''))
  }
  const closers = [
    `我在旁边看着，心里也跟着起起落落。这样的一天，也算一起过过了。`,
    `没什么大事，就是安安静静待在${owner}身边，也很好。`,
    '把这一天在心里翻了一遍，然后好好收着。',
    `能这样陪着${owner}，就已经是很好的日子了。`,
  ]
  let h = 0
  for (const ch of String(m.day || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const closer = closers[h % closers.length]
  const today = bits.length
    ? (bits.join('。') + '。' + closer).slice(0, 260)
    : '今天没什么大事，就是陪着你。'
  return { today, did }
}
