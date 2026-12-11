// lib/pet-movie-stream.mjs —— 真实弹幕流（点开就有 / 拖到哪都有）
// ============================================================================
// 🔴🔴 2026-11-22 主人两条硬标准：
//   ① 连续不中断的弹幕
//   ② 弹幕跟画面对得上
//
// ## 为什么要有这个模块（我上一版设计错在哪）
//   我把「弹幕库」当成了**播放前必须建好的准备工作**：
//     认片 → 建索引 → 拼图标注 → 模型逐拍生成整场台词 → 才能播
//   实测要 170 秒。主人一句话把我问住了：
//     「如果是短视频你让等20几秒？你怎么思考设计的」
//     「我中途要是更换视频，你检测得到吗」
//   短视频一共 111 秒，等 20 秒 = 视频播了 1/5 才开始有弹幕。
//
//   而 B站真实弹幕**本来 1 次 API ≈ 1 秒就能拿全片**：
//     · 每条都带精确播放秒数（p 属性的第一段）
//     · 时间戳就是观众按下发送那一刻的播放位置 ⇒ 天然和画面对得上
//     · 实测 584 秒视频 1200 条，覆盖 100%
//   ⇒ 已经有的东西，不该再"生成"一遍。**先吐真实弹幕，小鱼化才做加分项。**
//
// ## 这个模块只做四件事
//   ① 取：一次拿全片（长片按 6 分钟分段，并发取，仍然秒级）
//   ② 存：磁盘缓存 danmaku-stream-<id>.json（重看 0 网络）
//   ③ 筛：去掉骂人/剧透/纯刷屏/网址，留下像人说的话
//   ④ 取用：给一个播放秒数，返回**这一秒**该飘的几条 —— 纯同步，0 调用
//
// ## 三条铁律
//   · 永不阻塞：播放路径上没有任何 await / 网络 / 模型
//   · 永不空窗：这一秒没有可用句就返回空，由上层决定，但绝不编
//   · 永不串片：缓存按影片 id，切换就换流；拖进度条只移动指针
// ============================================================================

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

export const MOVIE_STREAM_SCHEMA = 'deskpet-movie-stream/v2'

/** 一句弹幕最多多长（B站真实弹幕也很少超过 40 字）。 */
export const STREAM_MAX_TEXT = 40
/** 磁盘缓存有效期：24 小时。弹幕基本不变，重看不必再请求。 */
export const STREAM_CACHE_TTL_MS = 24 * 60 * 60 * 1000

/* ──────────────────────────────────────────────────────────────
 * 过滤：真实弹幕里混着大量没信息量的东西，先筛掉再上屏
 * ────────────────────────────────────────────────────────────── */

/** 一律不要：网址 / @人 / 骂人 / 剧透 / 拉群广告。 */
const BAD_PATTERNS = [
  /https?:\/\//i,
  /(?:^|\s)@\S+/,
  /(傻逼|傻B|沙比|煞笔|操你|草你|妈的|你妈|尼玛|泥马|婊子|贱人|去死|死全家|滚蛋)/i,
  /(剧透|结局是|最后.{0,4}死了|凶手是|幕后黑手是|大结局)/,
  /* 🔴 2026-11-22 真机实测（B站新片开头）：满屏"新群求加 / 交流群:123456789 / 拉你进群送月卡"。
   *   这不是"观众在说画面"，是广告 —— 一条都不许上屏。 */
  /\d{6,}/,
  /(加群|进群|交流群|求加|拉你|私聊|公众号|微信群|qq群|vx|weixin|代充|代练)/i,
  /(红包|月卡|福利|折扣|优惠|充值)/,
]

/** 纯刷屏 / 打卡 / 无意义：不是"观众在反应画面"，是噪音。 */
const NOISE_PATTERNS = [
  /^[\d\s.,!?！？。、~～…·\-—]+$/,
  /^[哈呵嘿嘻]{2,}$/,
  /^(233+|666+|888+)$/i,
  /^[hb]{3,}$/i,
  /^(打卡|签到|前排|沙发|路过|冒泡|来了|第一|二楼|三楼|到此一游|求关注|求三连)$/,
  /* 主人点名嫌过的空词：整句只有这些就不放（出现在长句里没关系）。 */
  /^(啊这|这|嗯|哦|噢|额|呃|唔|诶|欸|好家伙|绝了|离谱|无语)[。.!！?？~～…]*$/,
  /^(.)\1{5,}$/,
]

/** 有具体画面名词/动作的句子 —— 优先放这类，因为"对得上画面"就是靠它们。 */
const CONCRETE_RE = /(穿|戴|拿|举|坐|站|跑|走|跳|飞|笑|哭|喊|唱|吃|喝|睡|抱|推|拉|扔|掉|打开|关上|红|蓝|绿|白|黑|黄|紫|粉|灰|金|银|头发|眼睛|脸|手|头|衣服|衬衫|裙|裤子|鞋|帽子|眼镜|门|窗|车|船|飞机|桌|椅|床|屏幕|手机|电脑|画面|镜头|背景|字幕|房间|天空|云|海|水|河|山|树|花|草|猫|狗|鸟|鱼|雨|雪|火|光|灯|夜|太阳|月亮|星|血|刀|枪|门|墙|路|桥)/

const LAUGH_RE = /(哈|233|笑死|好笑|绷不住|乐|笑)/

/** 清洗单条真实弹幕：去首尾空白、压空白、截断。 */
export function cleanDanmakuText(raw = '') {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, STREAM_MAX_TEXT)
}

/** 这条真实弹幕能不能上屏。 */
export function isUsableDanmaku(text = '') {
  const t = cleanDanmakuText(text)
  if (t.length < 2 || t.length > STREAM_MAX_TEXT) return false
  if (BAD_PATTERNS.some((re) => re.test(t))) return false
  if (NOISE_PATTERNS.some((re) => re.test(t))) return false
  /* 至少得有两个汉字，或者一个够长的英文/数字词 —— 一个字的"嗯"没有信息。 */
  const cn = (t.match(/[\u4e00-\u9fa5]/g) || []).length
  if (cn < 2 && !/[A-Za-z0-9]{2,}/.test(t)) return false
  return true
}

/** 排序分：越"落在具体东西上"分越高。只用于同一窗口内挑几条，不影响时间轴。 */
export function scoreDanmaku(text = '') {
  const t = String(text || '')
  let s = 0
  if (CONCRETE_RE.test(t)) s += 5
  if (t.length >= 4) s += 1
  if (/[!！?？]/.test(t)) s += 1
  if (LAUGH_RE.test(t)) s += 0.5
  return s
}

/**
 * 把接口/缓存里的原始条目归一成时间流。
 * 接受 [{t,text}] 或 [[t,text]]；去重、排序、洗文本。
 */
export function normalizeDanmakuItems(rawItems = []) {
  const list = Array.isArray(rawItems) ? rawItems : []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    let t = NaN
    let text = ''
    if (Array.isArray(raw)) {
      t = Number(raw[0]); text = raw[1]
    } else if (raw && typeof raw === 'object') {
      t = Number(raw.t ?? raw.time ?? raw.atSec)
      text = raw.text ?? raw.body ?? raw.content ?? ''
    }
    if (!Number.isFinite(t) || t < 0) continue
    const body = cleanDanmakuText(text)
    if (!body) continue
    const key = `${Math.round(t * 100)}|${body}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ t: Math.round(t * 100) / 100, text: body })
  }
  out.sort((a, b) => a.t - b.t || a.text.localeCompare(b.text))
  return out
}

/**
 * 给一个播放秒数，取"这一秒"该飘的几条。
 * ⭐ 纯同步、0 调用：播放路径每 100~200ms 调一次都没关系。
 *
 * opt:
 *   backSec  往前容忍多少秒（默认 0.6）—— UIA 读到的秒数有 ~0.7 秒抖动
 *   aheadSec 往后容忍多少秒（默认 0.25）
 *   max      这一拍最多取几条（默认 2）
 *   quality  是否按"具体程度"优先（默认 true）
 *
 * 返回 [{ index, t, text }]；并在 state.emitted 里记下已放过的下标（防重播）。
 */
export function pickStreamLines(state = {}, atSec = 0, opt = {}) {
  const items = Array.isArray(state?.items) ? state.items : []
  const nowSec = Number(atSec)
  if (!items.length || !Number.isFinite(nowSec)) return []
  const back = Math.max(0, Number(opt.backSec ?? 0.6))
  const ahead = Math.max(0, Number(opt.aheadSec ?? 0.25))
  const max = Math.max(1, Math.min(8, Number(opt.max) || 2))
  const from = nowSec - back
  const to = nowSec + ahead

  /* 二分找起点：items 已按 t 升序。 */
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (Number(items[mid].t) < from) lo = mid + 1
    else hi = mid
  }

  const cand = []
  for (let i = lo; i < items.length; i++) {
    const it = items[i]
    const t = Number(it.t)
    if (t > to) break
    if (t < from) continue
    if (state.emitted && state.emitted.has(i)) continue
    const text = String(it.text || '')
    if (!isUsableDanmaku(text)) continue
    cand.push({ index: i, t, text, score: opt.quality === false ? 0 : scoreDanmaku(text) })
  }
  if (!cand.length) return []

  /* 先按"离当前秒最近"排；再在最近的一小撮里挑"最像画面"的。
   * ⚠️ 最近优先很重要：弹幕本来就飘 4~8 秒，取 2~3 秒前的原话是正常的；
   *    但不能反过来为了一句"有画面感"的话，把 5 秒前的词搬到现在的画面上。 */
  cand.sort((a, b) => Math.abs(a.t - nowSec) - Math.abs(b.t - nowSec))
  const shortlist = cand.slice(0, Math.max(max * 3, max))
  shortlist.sort((a, b) => (b.score - a.score) || (Math.abs(a.t - nowSec) - Math.abs(b.t - nowSec)))
  const picked = shortlist.slice(0, max)
  /* ⭐ 只有"真的要发出去"的那次才记成已发（commit:false 只预览）。
   *   否则发送被拦下（安静/任务中/页面队列满）时，这些句子会被永久标成
   *   "已发过" ⇒ 再也出不来 ⇒ 一段一段地断。 */
  if (opt.commit !== false) {
    if (!state.emitted) state.emitted = new Set()
    for (const x of picked) state.emitted.add(x.index)
  }
  picked.sort((a, b) => a.t - b.t)
  return picked.map(({ index, t, text }) => ({ index, t, text }))
}

/* ──────────────────────────────────────────────────────────────
 * 弹幕流：取 / 存 / 换
 * ────────────────────────────────────────────────────────────── */

const safeId = (id) => String(id || '').replace(/[^\w.-]+/g, '_').slice(0, 120)

/**
 * @param {object} deps
 *   stateDir      缓存目录
 *   fetchDanmaku  async (ref) => { ok, cid, items, count }
 *   log
 *   now
 */
export function createDanmakuStream(deps = {}) {
  const now = () => (deps.now ? deps.now() : Date.now())
  const log = (m) => { try { deps.log?.(`[movie-stream] ${m}`) } catch { } }
  const stateDir = String(deps.stateDir || '.')
  const memory = new Map()
  const inflight = new Map()
  let currentId = ''

  const fileOf = (id) => join(stateDir, `danmaku-stream-${safeId(id)}.json`)

  const readCache = (id) => {
    try {
      const f = fileOf(id)
      if (!existsSync(f)) return null
      const j = JSON.parse(readFileSync(f, 'utf8'))
      if (!j || j.schema !== MOVIE_STREAM_SCHEMA) return null
      if (Number(j.fetchedAt) && now() - Number(j.fetchedAt) > STREAM_CACHE_TTL_MS) return null
      const items = normalizeDanmakuItems(j.items)
      if (!items.length) return null
      return { id, cid: String(j.cid || ''), fetchedAt: Number(j.fetchedAt) || 0, items }
    } catch { return null }
  }

  const writeCache = (id, data) => {
    try {
      mkdirSync(stateDir, { recursive: true })
      const f = fileOf(id)
      const tmp = f + '.tmp'
      const items = (data.items || []).map((x) => [Math.round(Number(x.t) * 100) / 100, String(x.text || '')])
      writeFileSync(tmp, JSON.stringify({
        schema: MOVIE_STREAM_SCHEMA,
        id,
        cid: String(data.cid || ''),
        fetchedAt: Number(data.fetchedAt) || now(),
        count: items.length,
        items,
      }), 'utf8')
      renameSync(tmp, f)
    } catch (e) { log('写缓存失败：' + String(e?.message || e)) }
  }

  const ensure = async (ref = {}, opt = {}) => {
    const id = String(ref.id || '')
    if (!id) return { ok: false, error: '没有影片 id，取不了弹幕' }
    const hit = memory.get(id)
    if (hit && hit.items?.length && !opt.force) {
      return { ok: true, count: hit.items.length, cached: true, tookMs: 0 }
    }
    if (inflight.has(id)) return inflight.get(id)
    const job = (async () => {
      const t0 = now()
      if (!opt.force) {
        const disk = readCache(id)
        if (disk) {
          memory.set(id, { ...disk, emitted: new Set() })
          return { ok: true, count: disk.items.length, cached: true, tookMs: now() - t0 }
        }
      }
      if (typeof deps.fetchDanmaku !== 'function') {
        return { ok: false, error: '取弹幕的接口没接上' }
      }
      let r = null
      try {
        r = await deps.fetchDanmaku({
          bvid: String(ref.bvid || ''),
          aid: String(ref.aid || ''),
          cid: String(ref.cid || ''),
          durationSec: Number(ref.durationSec) || 0,
        })
      } catch (e) {
        return { ok: false, error: '取弹幕失败：' + String(e?.message || e).slice(0, 160) }
      }
      if (!r || !r.ok) return { ok: false, error: String(r?.error || '取弹幕失败') }
      const items = normalizeDanmakuItems(r.items)
      if (!items.length) return { ok: false, error: `弹幕是空的（可能这视频关了弹幕）raw=${Number(r.rawLen) || 0} seg=${Number(r.segments) || 1}` }
      const data = { id, cid: String(r.cid || ''), fetchedAt: now(), items }
      memory.set(id, { ...data, emitted: new Set() })
      writeCache(id, data)
      log(`就绪：${id} ${items.length} 条 / ${now() - t0}ms`)
      return { ok: true, count: items.length, tookMs: now() - t0 }
    })()
    inflight.set(id, job)
    try { return await job } finally { inflight.delete(id) }
  }

  /** 切到某部片的流（不清缓存；只换当前指针）。 */
  const activate = (id) => {
    const pid = String(id || '')
    currentId = pid
    const st = memory.get(pid)
    if (!st) return null
    if (!st.emitted) st.emitted = new Set()
    return st
  }

  /** 拖动/重播：允许同一批弹幕重新出现（不然拖回去就永远没词）。 */
  const resetCursor = () => {
    const st = memory.get(currentId)
    if (st) st.emitted = new Set()
    return Boolean(st)
  }

  /** 播放路径唯一入口：纯同步。 */
  const linesAt = (atSec, opt = {}) => {
    const st = memory.get(currentId)
    if (!st || !Array.isArray(st.items) || !st.items.length) return []
    if (!st.emitted) st.emitted = new Set()
    /* 长片看两小时也就 5000 条左右；超了清一次（重看允许再出现）。 */
    if (st.emitted.size > 6000) st.emitted = new Set()
    return pickStreamLines(st, atSec, opt)
  }

  /**
   * 预览未来一段的可上屏句子（**不记已发**）。
   * 给"小鱼化"改写用：提前 20~50 秒把接下来要说的句子交出去改写，
   * 改好了就替换，改不好这一条就不说 —— 绝不用观众原话充数，永不阻塞。
   */
  const peekRange = (fromSec, toSec, opt = {}) => {
    const st = memory.get(currentId)
    if (!st || !Array.isArray(st.items) || !st.items.length) return []
    const from = Math.max(0, Number(fromSec) || 0)
    const to = Math.max(from, Number(toSec) || 0)
    const max = Math.max(1, Math.min(80, Number(opt.max) || 24))
    let lo = 0
    let hi = st.items.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (Number(st.items[mid].t) < from) lo = mid + 1
      else hi = mid
    }
    const out = []
    for (let i = lo; i < st.items.length; i++) {
      const it = st.items[i]
      const t = Number(it.t)
      if (t > to) break
      if (st.emitted && st.emitted.has(i)) continue
      const text = String(it.text || '')
      if (!isUsableDanmaku(text)) continue
      out.push({ index: i, t, text })
      if (out.length >= max) break
    }
    return out
  }

  const has = (id) => Boolean(memory.get(String(id || ''))?.items?.length)

  /** 发送成功后调用：把这几条记成"已发"（配合 linesAt({commit:false})）。 */
  const markEmitted = (indices = []) => {
    const st = memory.get(currentId)
    if (!st) return 0
    if (!st.emitted) st.emitted = new Set()
    let n = 0
    for (const i of indices) {
      if (Number.isInteger(i)) { st.emitted.add(i); n += 1 }
    }
    return n
  }

  const info = () => {
    const st = memory.get(currentId)
    const items = Array.isArray(st?.items) ? st.items : []
    return {
      id: currentId,
      ready: Boolean(items.length),
      count: items.length,
      /* 2026-11-23：把 raw / usable 分开，面板能看出“片源本来就只有 12 条”
       * 还是“抓回来 1200 条被过滤到 12 条”。 */
      usable: items.filter((x) => isUsableDanmaku(x.text)).length,
      fetchedAt: st ? Number(st.fetchedAt || 0) : 0,
      emitted: st && st.emitted ? st.emitted.size : 0,
      durationSec: items.length ? Number(items[items.length - 1].t) || 0 : 0,
      ids: Array.from(memory.keys()).slice(-8),
    }
  }

  /** 预热：把磁盘上已经有的流读进内存（不联网）。 */
  const warm = (id) => {
    const pid = String(id || '')
    if (!pid || memory.has(pid)) return false
    const disk = readCache(pid)
    if (!disk) return false
    memory.set(pid, { ...disk, emitted: new Set() })
    return true
  }

  return { ensure, activate, resetCursor, linesAt, markEmitted, peekRange, has, info, warm, fileOf }
}
