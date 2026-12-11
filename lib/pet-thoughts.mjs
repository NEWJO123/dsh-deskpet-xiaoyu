// lib/pet-thoughts.mjs —— 她的「心事」（2026-10-26 新做）
// ============================================================================
// 主人原话：「内容不是记录做了什么事，是**心事**啊！」
//
// ## 为什么原来的日记不对
//   原来日记记的是"她说了什么"（say() 每次播报都记一条）⇒
//   本质是**流水账**：做了什么、说了什么。按时间一列，完全没有"内心"。
//   主人要的是**她心里想什么** —— 不是对主人说的话，是她自己的独白。
//
// ## 两条线，分开存
//   · pet-diary/YYYY-MM-DD.jsonl   —— 她说的话（旧的，保留；不再作为日记本内容）
//   · pet-thoughts/YYYY-MM-DD.jsonl —— **她的心事**（日记本和面板显示这个）
//
// ## 记录节奏（2026-11-06 整改）
//   旧版 6 分钟一条 + 13 条池 + 内存冷却 ⇒ 一次启动就把 13 条倒进凌晨 73 分钟，
//   之后当天一片空白（主人看到的“时间不对”）。现在每天最多 8 条、45–90 分钟随机、
//   08:00–00:30 才记，并且把当天状态写 `_state-YYYY-MM-DD.json`，重启不重置。
//
// ## 心事从哪来
//   personas/*.json 的 `thoughts` 字段（每个人格一组自己的内心独白）。
//   她在「想事情」的时候抽一条记下来 —— 不是每次说话都记，是**偶尔**记。
//
// ## 为什么抽签而不是"每条都记"
//   ① 她要是每分钟记一条 ⇒ 一周几百条 ⇒ 看不动
//   ② 而且全是废话 ⇒ 主人想看的是"她心里那点事"，要**稀**才有味道
//   ⇒ 抽签 + 冷却（同一条不重复、间隔一段时间才记新的）
//
// 🔴 隐私：跟日记一样只存在 $DSH_HOME/deskpet/ 下，不进插件包、不上传。
// ============================================================================
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { todayKey } from './pet-day.mjs'
import { timeWordConflicts, weatherWordConflicts } from './pet-diary-timeline.mjs?v=1'

export { todayKey }

/* ── 记录节奏（2026-11-06 整改）──────────────────────────────────────────
 * 旧问题：`petThoughtGap` 只有 6 分钟，而每个人格只有 13 条心事 ⇒
 * 一次启动就把 13 条全部倒进凌晨 73 分钟，之后当天一片空白；主人打开日记
 * 只看到 00:00–01:13，以为“时间不对”。现在改成：
 *   · 每天最多 8 条
 *   · 间隔 45–90 分钟随机（不再固定 6 分钟）
 *   · 08:00–00:30 之外不记（避免凌晨倒豆子）
 *   · 当天状态写 `_state-YYYY-MM-DD.json`，插件重启不重置
 */
export const THOUGHT_MAX_PER_DAY = 17
export const THOUGHT_GAP_MIN_MINUTES = 45
export const THOUGHT_GAP_MAX_MINUTES = 90

/* 2026-11-25 主人：「心事数量按当天值得写的瞬间来，不限制，最多17条，
   有就写，没有就不写。」⇒ 上限 17；不拿静态池凑数。 */
const FAMILY_RE = /(我妈|我爸|我妈妈|我爸爸|妈妈|爸爸|小时候|童年|老家)/
const SENSE_RE = /(雨声|香味|闻到|音乐|歌声|反光|揉眼睛|眉头|眼睛红|光标)/

/**
 * 一条心事能不能进日记。纯函数，可单测。
 * @param {string} text
 * @param {{at?:number, weather?:object, allow?:string[], blockedTexts?:string[]|Set<string>}} [opt]
 *   allow: 素材里真实出现过的词（主人亲口说的天气/家人等）
 *   blockedTexts: 已知的旧静态池句子（精确匹配直接拒绝）
 */
export function thoughtAllowed(text, opt = {}) {
  const t = String(text || '').trim()
  if (!t) return false
  const blocked = opt.blockedTexts
  if (blocked && typeof blocked.has === 'function' ? blocked.has(t) : Array.isArray(blocked) && blocked.includes(t)) return false
  const allow = Array.isArray(opt.allow) ? opt.allow.map((x) => String(x || '').trim()).filter(Boolean) : []
  const allowText = allow.join('')
  const fm = FAMILY_RE.exec(t)
  if (fm && !allowText.includes(fm[0])) return false
  const sm = SENSE_RE.exec(t)
  if (sm && !allowText.includes(sm[0])) return false
  if (opt.at && timeWordConflicts(t, opt.at).length) return false
  if (weatherWordConflicts(t, opt.weather || null, opt.at || 0).length) return false
  return true
}

/** 是否在可记心事的时段内（本地时间；凌晨 00:30 后到早上 08:00 休息）。 */
export function thoughtIsActive(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
  return h >= 8 || h < 0.5
}

/** 随机间隔：45–90 分钟（可注入 rng 方便测试）。 */
export function thoughtGapMs(rng = Math.random) {
  const min = THOUGHT_GAP_MIN_MINUTES
  const max = THOUGHT_GAP_MAX_MINUTES
  const m = min + Math.max(0, Math.min(1, Number(rng()) || 0)) * (max - min)
  return Math.round(m * 60_000)
}

/** 心事目录（跟日记分开，这样"她说了什么"和"她想什么"不混） */
export function thoughtsDir(stateDir) {
  const d = join(stateDir, 'pet-thoughts')
  try { if (!existsSync(d)) mkdirSync(d, { recursive: true }) } catch { /* 建不了上层兜 */ }
  return d
}

function dayFile(stateDir, day) {
  return join(thoughtsDir(stateDir), `${day}.jsonl`)
}

/** 当天写入状态文件（独立于 .jsonl，不会被 thoughtDays 当成一天）。 */
function stateFile(stateDir, day) {
  return join(thoughtsDir(stateDir), `_state-${day}.json`)
}

/** 读当天状态；没有就返回 null（由 index.js 根据已有条目初始化）。 */
export function thoughtStateRead(stateDir, day = todayKey()) {
  const d = String(day || todayKey())
  /* 🔴 同款路径穿越防线：状态文件名也是拼出来的，day 必须是日期。 */
  if (!isValidDayKey(d)) return null
  const f = stateFile(stateDir, d)
  if (!existsSync(f)) return null
  try {
    /* 🔴 2026-11-20 排障时踩到的真坑：状态文件带 BOM 就整条读不出来。
     *   PowerShell 的 Set-Content -Encoding UTF8（PS 5.1）会写 BOM，
     *   而 `JSON.parse('\uFEFF{...}')` 直接抛 ⇒ 这里返回 null ⇒
     *   **当天的 count/nextAt 全被当成"没有状态"重置** ⇒
     *   要么一天倒豆子、要么一条都记不上。
     *   ⇒ 读之前先剥 BOM（跟 index.js 读 manifest / emotion.json 一个规矩）。 */
    let txt = readFileSync(f, 'utf8')
    if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1)
    const o = JSON.parse(txt)
    if (!o || o.day !== d) return null
    return {
      day: d,
      count: Math.max(0, Number(o.count) || 0),
      lastAt: Math.max(0, Number(o.lastAt) || 0),
      nextAt: Math.max(0, Number(o.nextAt) || 0),
    }
  } catch { return null }
}

/** 写当天状态；返回规整后的记录。 */
export function thoughtStateWrite(stateDir, state) {
  const day = String(state?.day || todayKey())
  const rec = {
    day,
    count: Math.max(0, Number(state?.count) || 0),
    lastAt: Math.max(0, Number(state?.lastAt) || 0),
    nextAt: Math.max(0, Number(state?.nextAt) || 0),
  }
  try { writeFileSync(stateFile(stateDir, day), JSON.stringify(rec), 'utf8') } catch { /* 写不了下次再算 */ }
  return rec
}

/** 当天 key（本地时区，不用 UTC —— 凌晨的心事该算今天）；统一实现见 ./pet-day.mjs */

/** 从一组心事里抽一条（洗牌袋 ⇒ 一轮不重复 ⇒ 循环用） */
export function pickThought(pool, bag = []) {
  const list = Array.isArray(pool) ? pool.filter((t) => t && (t.text || typeof t === 'string')) : []
  if (!list.length) return null
  let b = Array.isArray(bag) ? bag.slice() : []
  if (!b.length) {
    b = list.slice()
    for (let i = b.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const t = b[i]; b[i] = b[j]; b[j] = t
    }
  }
  const item = b.pop() || null
  return { item, bag: b }
}

/**
 * 记一条心事。
 * @param {string} stateDir 家目录
 * @param {object} thought  { text, mood?, star? }
 * @returns {{ok:boolean, dup?:boolean, error?:string}}
 */
export function thoughtAdd(stateDir, thought) {
  const t = String(thought?.text || '').trim()
  if (!t) return { ok: false, error: 'empty' }
  const wantedDay = String(thought?.day || '').trim()
  const day = isValidDayKey(wantedDay) ? wantedDay : todayKey()
  const f = dayFile(stateDir, day)
  try {
    // 去重：同一天同一句只记一次
    const seen = new Set()
    if (existsSync(f)) {
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try { const o = JSON.parse(line); if (o && o.text) seen.add(o.text) } catch { /* 坏行跳过 */ }
      }
    }
    if (seen.has(t)) return { ok: true, dup: true }
    const at = Number(thought?.at) > 0 ? Number(thought.at) : Date.now()
    const rec = {
      at,
      text: t,
      mood: String(thought?.mood || ''),
      star: thought?.star === true,
      anchor: String(thought?.anchor || ''),
      source: String(thought?.source || ''),
    }
    appendFileSync(f, JSON.stringify(rec) + '\n', 'utf8')
    return { ok: true, star: rec.star }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

/**
 * 🔴 2026-11-07 day 参数校验（**路径穿越防线**）。
 *   真 bug：`day` 原来直接拼进 `join(dir, day + '.jsonl')`，
 *   实测 `GET /pet/thoughts?day=../feedback` 能读出家目录里的
 *   feedback.jsonl 真实内容（../ 和 ..\ 都通）。
 *   ⇒ 现在只认 YYYY-MM-DD，其它一律当"没给"。
 */
export function isValidDayKey(d) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))
}

/** 读某天的心事（**新的在前**）。day 非法 ⇒ 当作没给（走今天）。 */
export function thoughtRead(stateDir, day) {
  const raw = String(day || '')
  const d = raw ? (isValidDayKey(raw) ? raw : '') : todayKey()
  if (!d) return { day: raw, items: [], stars: 0 }
  const f = dayFile(stateDir, d)
  if (!existsSync(f)) return { day: d, items: [], stars: 0 }
  const items = []
  try {
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const o = JSON.parse(line)
        if (o && o.text) items.push(o)
      } catch { /* 一行坏掉不影响整篇 */ }
    }
  } catch { /* 读不到就当空 */ }
  items.reverse()   // 新的在前
  return { day: d, items, stars: items.filter((x) => x.star).length }
}

/** 有心事的日子（新的在前）。
 *  ⭐ 2026-11-07：空文件**不进列表**。
 *   清过旧批次后会留下 0 字节的 .jsonl（那天确实一条都没有）⇒
 *   翻页翻过去是"本子还是空的"，像坏了。
 *   ⇒ 只列出真的有内容的日子。 */
export function thoughtDays(stateDir, limit = 60) {
  try {
    const dir = thoughtsDir(stateDir)
    const out = []
    for (const n of readdirSync(dir)) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)) continue
      try {
        const st = statSync(join(dir, n))
        if (!st.isFile() || st.size <= 0) continue      // 空文件不算一天
      } catch { continue }
      out.push(n.replace(/\.jsonl$/, ''))
    }
    return out.sort().reverse().slice(0, limit)
  } catch { return [] }
}
