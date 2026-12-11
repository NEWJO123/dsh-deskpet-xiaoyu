// lib/pet-diary-timeline.mjs —— 日记素材：今天的时间线 + 选瞬间 + 时间/天气校验
// ============================================================================
// 主人 2026-11-25 指出两件事：
//   ① 心事和事件都是日记素材，不该互相排斥；
//   ② 「凌晨写午后的阳光」是时间穿越；天气也不能一刀切禁，要看真实天气。
//
// 这个模块只做纯函数（不读盘、不联网）：
//   · buildTimeline() 把事件/聊天/通话/心事按时间排成一条线
//   · pickMoments() 从时间线里选出 1~3 个值得写的瞬间
//   · timeWordConflicts() / weatherWordConflicts() 做“时刻 + 天气”校验
// ============================================================================

const TECH_RE = /(报错|接口|token|API|日志|配置|重启|编译|部署|自检|任务栏|窗口句柄|进程|端口|插件|bug|BUG|崩溃|异常)/
const EMO_RE = /(难过|伤心|想哭|委屈|孤单|害怕|焦虑|烦|崩溃|开心|高兴|太好了|哈哈|笑死|爽|棒|喜欢|爱你|想你|累|困|熬夜|加班|压力|不舒服|生病|谢谢|辛苦|抱抱|生气|气死|吓|暖|温柔|可爱)/

const PERIOD_WORDS = [
  { re: /凌晨/, periods: ['深夜'] },
  { re: /清晨|早晨|早上/, periods: ['早上'] },
  { re: /上午/, periods: ['早上'] },
  { re: /中午|正午/, periods: ['中午'] },
  { re: /午后|下午/, periods: ['下午'] },
  { re: /傍晚|黄昏/, periods: ['晚上'] },
  { re: /晚上|夜里|夜晚/, periods: ['晚上', '深夜'] },
  { re: /深夜|半夜|午夜/, periods: ['深夜'] },
]
const MEMORY_RE = /(昨天|前天|那天|以前|小时候|想起|记得|回忆|上次|那会儿)/

/** 日记用的时段（五档，跟 pet-brain.periodOf 对齐）。 */
export function periodOfDate(d0 = new Date()) {
  const d = d0 instanceof Date ? d0 : new Date(d0)
  const h = d.getHours()
  if (h >= 5 && h < 11) return '早上'
  if (h >= 11 && h < 13) return '中午'
  if (h >= 13 && h < 18) return '下午'
  if (h >= 18 && h < 23) return '晚上'
  return '深夜'
}

/** 时间词跟 at 冲突时返回命中的词，不冲突返回 []。回忆句（昨天/想起…）放行。 */
export function timeWordConflicts(text, at) {
  const t = String(text || '')
  if (!t || !at) return []
  if (MEMORY_RE.test(t)) return []
  const d = at instanceof Date ? at : new Date(Number(at))
  if (!Number.isFinite(d.getTime())) return []
  const period = periodOfDate(d)
  const out = []
  for (const x of PERIOD_WORDS) {
    if (!x.re.test(t)) continue
    if (!x.periods.includes(period)) out.push(t.match(x.re)?.[0] || '')
  }
  return [...new Set(out.filter(Boolean))]
}

const WEATHER_WORDS = [
  { name: '雨', re: /下雨|雨声|雨点|雨水|小雨|大雨|暴雨|毛毛雨|阵雨|雨夜|雨天/ },
  { name: '雪', re: /下雪|雪花|雪地|小雪|大雪|阵雪/ },
  { name: '晴', re: /晴朗|晴天|阳光|太阳|晒太阳|晴天/ },
  { name: '云', re: /多云|少云|乌云|云朵|云层|阴天|阴云/ },
  { name: '雾', re: /大雾|雾气|雾霾|霾/ },
  { name: '月', re: /月亮|月光|星星|星空|夜空|月色/ },
  { name: '天气', re: /天气/ },
]

function weatherKind(entry) {
  const code = Number(entry && entry.code)
  const text = String((entry && entry.text) || '')
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code) || /雨|rain|drizzle|shower/i.test(text)) return '雨'
  if ([71, 73, 75, 77, 85, 86].includes(code) || /雪|snow/i.test(text)) return '雪'
  if ([45, 48].includes(code) || /雾|霾|fog|haze|smog/i.test(text)) return '雾'
  if ([2, 3].includes(code) || /多云|阴|云|cloud|overcast/i.test(text)) return '云'
  if ([0, 1].includes(code) || /晴|clear|sunny|少云/i.test(text)) return '晴'
  return ''
}

/** 天气词跟实际天气冲突时返回命中的词。没有天气数据时任何天气词都冲突。 */
export function weatherWordConflicts(text, weather, at) {
  const t = String(text || '')
  if (!t) return []
  const hit = WEATHER_WORDS.filter((x) => x.re.test(t)).map((x) => x.name)
  if (!hit.length) return []
  if (!weather || !weather.ok) return hit
  const hour = at ? new Date(Number(at)).getHours() : (Number(weather.current && weather.current.hour) || 12)
  const arr = Array.isArray(weather.hourly) ? weather.hourly : []
  let entry = weather.current || null
  if (arr.length) {
    let best = arr[0], bestD = Infinity
    for (const x of arr) {
      const d = Math.abs(Number(x.hour) - hour)
      if (d < bestD) { bestD = d; best = x }
    }
    entry = best
  }
  const kind = weatherKind(entry)
  const textNow = String((entry && entry.text) || '').toLowerCase()
  const period = at ? periodOfDate(new Date(Number(at))) : '中午'
  const out = []
  for (const w of hit) {
    if (w === '天气') continue
    if (w === '雨' && kind !== '雨') out.push(w)
    if (w === '雪' && kind !== '雪') out.push(w)
    if (w === '雾' && kind !== '雾') out.push(w)
    if (w === '云' && !['云', '雨', '雪', '雾'].includes(kind) && !/少云|多云|云|cloud|overcast/i.test(textNow)) out.push(w)
    if (w === '晴') {
      if (kind !== '晴') out.push(w)
      // 阳光/太阳只能白天
      if (/阳光|太阳|晒太阳/.test(t) && !['早上', '中午', '下午'].includes(period)) out.push(w)
    }
    if (w === '月' && period !== '晚上' && period !== '深夜') out.push(w)
  }
  return [...new Set(out)]
}

function msOf(x) {
  if (!x) return null
  if (Number.isFinite(Number(x.atMs))) return Number(x.atMs)
  if (Number.isFinite(Number(x.at))) return Number(x.at)
  return null
}

function hhmm(ms) {
  if (ms === null || ms === undefined || ms === '') return ''
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return ''
  const d = new Date(n)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

/**
 * 把 collectDayMaterials 的素材合并成一条时间线。
 * 输入字段：events/manual/thoughts（含 at/atMs）、chat/calls（含 at）、tasks（字符串）。
 */
export function buildTimeline(m = {}) {
  const out = []
  const add = (kind, source, text, at, extra = {}) => {
    const t = String(text || '').trim()
    if (!t) return
    const ms = (at !== null && at !== undefined && Number.isFinite(Number(at))) ? Number(at) : null
    out.push({ kind, source, text: t, atMs: ms, atText: hhmm(ms), ...extra })
  }
  for (const x of (m.events || [])) add('event', 'diary', x.text || x, msOf(x), { star: x.star === true })
  for (const x of (m.manual || [])) add('manual', 'diary', x.text || x, msOf(x))
  for (const x of (m.thoughts || [])) add('thought', 'thoughts', x.text || x, msOf(x), { mood: x.mood || '', star: x.star === true })
  for (const x of (m.chat || [])) add('chat', 'chat', x.text || x, Number(x.at) || null, { role: x.role === 'user' ? 'user' : 'assistant' })
  for (const x of (m.calls || [])) add('call', 'call', x.text || x, Number(x.at) || null, { role: x.role === 'me' ? 'me' : 'doubao' })
  for (const x of (m.tasks || [])) add('task', 'task', typeof x === 'string' ? x : x.text, msOf(x))
  out.sort((a, b) => {
    if (a.atMs == null && b.atMs == null) return 0
    if (a.atMs == null) return 1
    if (b.atMs == null) return -1
    return a.atMs - b.atMs
  })
  return out
}

/** 给单条时间线一句可读文本（给 prompt / fallback 用）。 */
export function timelineLine(x) {
  /* ⭐ 2026-11-29 主人「为什么又出现时间了」：
     日记正文不要报点，但也不能没有时间落点。
     给模型的素材只显示「[深夜]/[早上]/[下午]/[晚上]」这种时段词，
     具体 HH:mm 留给日记页左边的时间线，不喂给正文生成器。 */
  const ms = Number(x && x.atMs)
  const when = Number.isFinite(ms) && ms > 0
    ? '[' + periodOfDate(new Date(ms)) + '] '
    : (x && x.atText ? '[' + x.atText + '] ' : '')
  if (x.kind === 'chat') return when + (x.role === 'user' ? '主人说：' : '她回：') + x.text
  if (x.kind === 'call') return when + (x.role === 'me' ? '我：' : '豆包：') + x.text
  if (x.kind === 'thought') return when + '心事：' + x.text
  if (x.kind === 'task') return when + '她做过：' + x.text
  if (x.kind === 'manual') return when + '手动记：' + x.text
  return when + '事件：' + x.text
}

function scoreItem(x) {
  let s = 0
  if (x.kind === 'event') s += 4
  if (x.kind === 'manual') s += 4
  if (x.kind === 'task') s += 3
  if (x.kind === 'call') s += 2
  if (x.kind === 'chat' && x.role === 'user') s += 3
  if (x.kind === 'chat' && x.role !== 'user') return -100
  if (x.kind === 'thought') return -100
  if (x.star === true) s += 3
  if (/[「『"]/.test(x.text)) s += 2
  if (EMO_RE.test(x.text)) s += 3
  if (x.text.length >= 6 && x.text.length <= 120) s += 1
  if (TECH_RE.test(x.text)) s -= 3
  return s
}

/**
 * 选 1~3 个值得写的瞬间。返回时间线里的原对象（带 idx）。
 * 规则优先：有情绪/原话/完成的事优先，纯技术流水账靠后。
 */
export function pickMoments(timeline, max = 3) {
  const list = Array.isArray(timeline) ? timeline : []
  const scored = list.map((x, idx) => ({ x, idx, s: scoreItem(x) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || (Number(a.x.atMs || 0) - Number(b.x.atMs || 0)))
  const out = []
  const seen = new Set()
  for (const r of scored) {
    const key = String(r.x.text || '').trim()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ ...r.x, idx: r.idx })
    if (out.length >= Math.max(1, Number(max) || 3)) break
  }
  // 一件值得写的都没有时，退回最近的 1 条事件；不拿 assistant 的自言自语凑。
  if (!out.length) {
    const fallback = [...list].reverse().find((x) => x.kind !== 'chat' || x.role === 'user')
    if (fallback) out.push({ ...fallback, idx: list.indexOf(fallback) })
  }
  return out.sort((a, b) => {
    if (a.atMs == null && b.atMs == null) return 0
    if (a.atMs == null) return 1
    if (b.atMs == null) return -1
    return a.atMs - b.atMs
  })
}

/** 把心事挂到最近的瞬间上（±30 分钟，优先之后）。 */
export function attachThoughts(moments, thoughts) {
  const ms = Array.isArray(moments) ? moments : []
  const ts = Array.isArray(thoughts) ? thoughts : []
  return ms.map((m) => {
    const at = Number(m.atMs)
    const near = ts.filter((t) => {
      const ta = Number(t.atMs)
      if (!Number.isFinite(at) || !Number.isFinite(ta)) return false
      return ta >= at - 5 * 60_000 && ta <= at + 30 * 60_000
    }).slice(0, 2)
    return { ...m, thoughts: near }
  })
}

/** 给 prompt 的时间线（最多 limit 条，带序号）。 */
export function timelineForPrompt(timeline, limit = 30) {
  const list = Array.isArray(timeline) ? timeline.slice(0, Math.max(1, Number(limit) || 30)) : []
  return list.map((x, i) => `#${i} ${timelineLine(x)}`).join('\n')
}

/** 判断一个时刻是否在“深夜”（用于 0 点不能写午后阳光的额外提示）。 */
export function isLateNight(at) {
  const p = periodOfDate(at)
  return p === '深夜'
}
