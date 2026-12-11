// lib/pet-movie-index.mjs —— 电影索引：本地算出来的"接下来有什么"（0 token）
// ============================================================================
// 主人 2026-11-03：
//   「最重要的是，要可以抽帧，提前知道有什么东西」
//   「尽量要轻量化，不要耗性能，不要耗token」
//
// ## 这一层只做本地算术，不调模型、不联网、不截图
//   输入：ffprobe 元数据 + 镜头切点 + 采样帧的本机统计 + 音频 RMS 包络 + 章节/字幕
//   输出：一份"段落表"，每段带上 dark / loud / dense / quiet 之类的**规则标签**
//
// ## 为什么这样就够"提前知道"
//   · 切点密度高 ⇒ 快打段（她该闭嘴）
//   · 画面暗 ⇒ 可能是黑屏/夜戏
//   · 音量突然高 ⇒ 可能是一声巨响（jump scare 的前兆）
//   · 长镜头 + 安静 ⇒ 平静段（不打扰）
//   ⇒ 这些**全是本地规则算出来的**，所以"提前知道"这件事本身不花钱。
//     模型只用来把"这里大概是什么"讲得像人话，而且**限量、可关**。
//
// ## 边界
//   · 索引只是"现象"，不是剧情；她只能用它决定**提醒时机**，不能用来剧透。
//   · 阈值必须可调：写死的阈值在真实电影上会翻车（TransNetV2 的 F1 只有 77~96）。
// ============================================================================

export const INDEX_SCHEMA = 'deskpet-movie-index/v1'
export const DEFAULT_CUT_THRESHOLD = 0.08

/** 段落标签的优先级：越靠前越"值得提醒"。 */
export const KIND_PRIORITY = ['dark', 'loud', 'dense', 'quiet', 'normal']

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const clamp01 = (v) => Math.max(0, Math.min(1, num(v, 0)))
const round2 = (v) => Math.round(num(v, 0) * 100) / 100

/** "01:23:45" / "23:45" / "1:02:03.5" → 秒 */
export function parseTimecode(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const m = raw.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/)
  if (!m) {
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }
  const h = m[1] ? Number(m[1]) : 0
  const min = Number(m[2])
  const sec = Number(m[3])
  const frac = m[4] ? Number('0.' + m[4]) : 0
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec)) return null
  return h * 3600 + min * 60 + sec + frac
}

/** 秒 → "01:23:45" */
export function formatTimecode(sec) {
  const s = Math.max(0, Math.floor(num(sec, 0)))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const p = (x) => String(x).padStart(2, '0')
  return `${p(h)}:${p(m)}:${p(ss)}`
}

/**
 * 从原始信号算索引。
 * @param {object} input
 *   meta      { title, year, genre[], durationSec, file, hasAudio, hasSubs }
 *   cuts      镜头切点秒数（已排序）
 *   frames    [{ t, luma, dark }]  采样帧的本机统计
 *   audio     [{ t, rms }]         音频窗口（dB）
 *   chapters  [{ t, title }]
 *   threshold 切点阈值（记进索引，方便日后调）
 */
export function buildIndex(input = {}) {
  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {}
  const durationSec = Math.max(0, num(meta.durationSec, 0))
  const threshold = num(input.threshold, DEFAULT_CUT_THRESHOLD)

  /* ① 段落边界：切点 + 首尾 */
  const rawCuts = Array.isArray(input.cuts) ? input.cuts.map((x) => num(x, NaN)).filter((x) => Number.isFinite(x)) : []
  const cuts = rawCuts
    .filter((t) => t >= 0.4 && (!durationSec || t <= durationSec - 0.4))
    .sort((a, b) => a - b)
    .filter((t, i, arr) => i === 0 || Math.abs(t - arr[i - 1]) > 0.2)

  const bounds = [0, ...cuts]
  if (durationSec > 0) bounds.push(durationSec)

  /* ② 每段的统计（全在本地算） */
  const frames = Array.isArray(input.frames) ? input.frames : []
  const audio = Array.isArray(input.audio) ? input.audio : []
  const chapters = Array.isArray(input.chapters) ? input.chapters : []

  const segments = []
  for (let i = 0; i < bounds.length - 1; i++) {
    const t0 = bounds[i]
    const t1 = bounds[i + 1]
    const len = Math.max(0.1, t1 - t0)
    const fs = frames.filter((f) => num(f.t, -1) >= t0 && num(f.t, -1) < t1)
    const as = audio.filter((a) => num(a.t, -1) >= t0 && num(a.t, -1) < t1)
    const lumas = fs.map((f) => num(f.luma, 0))
    const rmss = as.map((a) => num(a.rms, -70))
    const meanLuma = lumas.length ? lumas.reduce((a, b) => a + b, 0) / lumas.length : null
    const darkRatio = fs.length ? fs.filter((f) => num(f.luma, 255) < 45).length / fs.length : null
    const meanRms = rmss.length ? rmss.reduce((a, b) => a + b, 0) / rmss.length : null
    const maxRms = rmss.length ? Math.max(...rmss) : null
    const cutCount = cuts.filter((t) => t > t0 && t <= t1).length
    const cutsPerSec = cutCount / len

    /* ③ 规则标签（0 token 的"知道有什么"） */
    const flags = []
    if (meanLuma !== null && meanLuma < 45) flags.push('dark')
    if (maxRms !== null && maxRms > -18) flags.push('loud')
    if (cutsPerSec >= 0.35) flags.push('dense')
    if (len >= 20 && (meanRms === null || meanRms < -38) && (meanLuma === null || meanLuma > 60)) flags.push('quiet')
    const kind = KIND_PRIORITY.find((k) => flags.includes(k)) || 'normal'

    segments.push({
      i,
      t0: round2(t0),
      t1: round2(t1),
      len: round2(len),
      luma: meanLuma === null ? null : round2(meanLuma),
      darkRatio: darkRatio === null ? null : round2(darkRatio),
      rms: meanRms === null ? null : round2(meanRms),
      maxRms: maxRms === null ? null : round2(maxRms),
      cuts: cutCount,
      cutsPerSec: round2(cutsPerSec),
      kind,
      flags,
      label: '',   // 模型标注（可选、限量）
      note: '',
    })
  }

  return {
    schema: INDEX_SCHEMA,
    builtAt: num(input.builtAt, 0),
    threshold,
    meta: {
      title: String(meta.title || '').slice(0, 160),
      year: meta.year ? String(meta.year).slice(0, 12) : '',
      genre: Array.isArray(meta.genre) ? meta.genre.map((g) => String(g).slice(0, 24)).slice(0, 8) : [],
      durationSec: round2(durationSec),
      file: String(meta.file || '').slice(0, 400),
      hasAudio: Boolean(meta.hasAudio),
      hasSubs: Boolean(meta.hasSubs),
      creator: String(meta.creator || '').slice(0, 80),
      description: String(meta.description || '').slice(0, 400),
    },
    counts: { cuts: cuts.length, segments: segments.length, frames: frames.length, audio: audio.length, chapters: chapters.length },
    chapters: chapters.map((c) => ({ t: round2(num(c.t, 0)), title: String(c.title || '').slice(0, 120) })),
    segments,
  }
}

/**
 * 快照索引：给"只能拿到等间隔预览图"的来源用（B站 videoshot / YouTube storyboard）。
 * 每张缩略图代表它前后半个间隔的一段；没有音频就不瞎判 loud/quiet。
 * @param {object} input { meta, samples:[{t,luma,dark}], cols, rows, provider, builtAt }
 */
export function buildSnapshotIndex(input = {}) {
  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {}
  const durationSec = Math.max(0, num(meta.durationSec, 0))
  const raw = Array.isArray(input.samples) ? input.samples : []
  const samples = raw
    .map((s) => ({
      t: num(s?.t, NaN), luma: num(s?.luma, 0), dark: num(s?.dark, 0),
      flat: num(s?.flat, 0), layer: String(s?.layer || ''),
    }))
    .filter((s) => Number.isFinite(s.t) && s.t >= 0)
    .sort((a, b) => a.t - b.t)
  const n = samples.length
  const segments = []
  for (let i = 0; i < n; i++) {
    const t0 = i === 0 ? 0 : (samples[i - 1].t + samples[i].t) / 2
    const t1 = i === n - 1 ? Math.max(durationSec, samples[i].t) : (samples[i].t + samples[i + 1].t) / 2
    const len = Math.max(0.1, t1 - t0)
    const luma = samples[i].luma
    const flags = []
    if (luma < 45) flags.push('dark')
    const kind = KIND_PRIORITY.find((k) => flags.includes(k)) || 'normal'
    segments.push({
      i,
      t0: round2(t0), t1: round2(t1), len: round2(len),
      luma: round2(luma),
      darkRatio: round2(samples[i].dark),
      rms: null, maxRms: null,
      cuts: 0, cutsPerSec: 0,
      kind, flags, label: '', note: '',
      sampleT: round2(samples[i].t),
      layer: String(samples[i].layer || ''),
    })
  }
  if (!segments.length) {
    segments.push({
      i: 0, t0: 0, t1: round2(durationSec), len: round2(durationSec),
      luma: null, darkRatio: null, rms: null, maxRms: null,
      cuts: 0, cutsPerSec: 0, kind: 'normal', flags: [], label: '', note: '',
    })
  }
  return {
    schema: INDEX_SCHEMA,
    mode: 'snapshot',
    builtAt: num(input.builtAt, 0),
    threshold: 0,
    meta: {
      title: String(meta.title || '').slice(0, 160),
      year: meta.year ? String(meta.year).slice(0, 12) : '',
      genre: Array.isArray(meta.genre) ? meta.genre.map((g) => String(g).slice(0, 24)).slice(0, 8) : [],
      durationSec: round2(durationSec),
      file: String(meta.file || '').slice(0, 400),
      hasAudio: Boolean(meta.hasAudio),
      hasSubs: Boolean(meta.hasSubs),
      provider: String(input.provider || meta.provider || 'snapshot').slice(0, 40),
      sourceUrl: String(meta.sourceUrl || '').slice(0, 400),
      creator: String(meta.creator || '').slice(0, 80),
      description: String(meta.description || '').slice(0, 400),
    },
    counts: { cuts: 0, segments: segments.length, frames: samples.length, audio: 0, chapters: Array.isArray(input.chapters) ? input.chapters.length : 0 },
    preview: {
      kind: String(input.provider || 'snapshot'),
      cols: num(input.cols, 0), rows: num(input.rows, 0), count: n,
      intervalSec: n > 1 ? round2(durationSec / (n - 1)) : 0,
    },
    chapters: Array.isArray(input.chapters) ? input.chapters.map((c) => ({ t: round2(num(c.t, 0)), title: String(c.title || '').slice(0, 120) })) : [],
    segments,
  }
}

/**
 * B站雪碧图只把有效帧排在网格前部、其余纯黑填充（实测：95s 片 11/100、71s 片 14/100、
 * 879s 片 166/200），名义格时间会把有效帧全部压进片头。
 * 裁掉黑格后按**有效帧数**重排到全片：t_i = duration × i / (n − 1)，单帧 t=0。
 * 只改 t，不动 luma/dark/flat；duration 无效时原样返回（没法重排就别乱排）。
 */
export function rebaseSampleTimes(samples, durationSec = 0) {
  const list = (Array.isArray(samples) ? samples : []).filter(Boolean)
  const dur = Math.max(0, num(durationSec, 0))
  const n = list.length
  if (!n || !(dur > 0)) return list
  if (n === 1) return [{ ...list[0], t: 0 }]
  return list.map((s, i) => ({ ...s, t: round2((dur * i) / (n - 1)) }))
}

/**
 * 合并两级采样：coarse（全片粗图）和 fine（当前窗口细图）。
 * 同一时间点 fine 覆盖 coarse；fine 窗口内没有覆盖到的 coarse 保留。
 */
export function mergeSamples(base = [], add = [], opt = {}) {
  const map = new Map()
  const keyOf = (s) => Math.round(num(s?.t, 0) * 10) / 10
  const put = (s) => {
    const t = num(s?.t, NaN)
    if (!Number.isFinite(t) || t < 0) return
    const item = {
      t: round2(t),
      luma: round2(num(s?.luma, 0)),
      dark: num(s?.dark, 0) ? 1 : 0,
      flat: num(s?.flat, 0) ? 1 : 0,
      layer: String(s?.layer || 'coarse'),
    }
    const key = keyOf(item)
    const prev = map.get(key)
    if (!prev || item.layer === 'fine' || prev.layer !== 'fine') map.set(key, item)
  }
  for (const s of Array.isArray(base) ? base : []) put(s)
  for (const s of Array.isArray(add) ? add : []) put(s)
  return [...map.values()].sort((a, b) => a.t - b.t)
}

/** 某一时刻落在哪一段 */
export function segmentAt(index, t) {
  const segs = index?.segments || []
  const x = num(t, 0)
  for (const s of segs) if (x >= s.t0 && x < s.t1) return s
  return segs.length && x >= segs[segs.length - 1].t1 ? segs[segs.length - 1] : (segs[0] || null)
}

/** 接下来 window 秒里有什么（只列"有内容"的段） */
export function lookupAhead(index, t, windowSec = 300) {
  const segs = index?.segments || []
  const x = num(t, 0)
  const w = Math.max(0, num(windowSec, 300))
  const out = []
  for (const s of segs) {
    if (s.t1 <= x) continue
    if (s.t0 > x + w) break
    if (s.kind === 'normal' && !s.label) continue
    out.push({ ...s, leadSec: round2(Math.max(0, s.t0 - x)) })
  }
  return out
}

/**
 * 该不该现在说话（提醒时机）。
 * 规则全部来自索引的**现象**，不涉及剧情。
 */
export function planReminder(index, t, opt = {}) {
  const enabled = opt.enabled !== false
  const quiet = Boolean(opt.quiet)
  const windowSec = Math.max(0, num(opt.windowSec, 300))
  if (!enabled) return { speak: false, reason: 'off', at: null }
  if (quiet) return { speak: false, reason: 'quiet-mode', at: null }
  const cur = segmentAt(index, t)
  if (cur && cur.kind === 'dense') return { speak: false, reason: 'dense-cut-quiet', at: null }
  if (cur && cur.kind === 'quiet') return { speak: false, reason: 'quiet-segment', at: null }
  const x = num(t, 0)
  /* 候选 = **还没开始**、且在窗口内的段（已经开始的段不重复提醒） */
  const ahead = (index?.segments || []).filter((s) => s.t0 > x && s.t0 <= x + windowSec)
  const notable = ahead.find((s) => s.kind === 'dark') || ahead.find((s) => s.kind === 'loud') || null
  if (notable) {
    return {
      speak: true,
      reason: 'upcoming-' + notable.kind,
      at: notable.t0,
      leadSec: round2(notable.t0 - x),
      segment: notable,
      /* 只给"现象"，不给内容：黑屏就是黑屏，响就是响 */
      hint: notable.kind === 'dark' ? '这段可能要看不清' : '这里可能声音会突然大',
    }
  }
  return { speak: false, reason: cur ? ('cur-' + cur.kind) : 'no-segment', at: null }
}

/** 面板用的一眼统计 */
export function indexStats(index) {
  const segs = index?.segments || []
  const count = (k) => segs.filter((s) => s.kind === k).length
  return {
    ok: Boolean(index),
    title: index?.meta?.title || '',
    durationSec: num(index?.meta?.durationSec, 0),
    mode: index?.mode || 'local',
    provider: index?.meta?.provider || (index?.mode === 'snapshot' ? 'snapshot' : 'local'),
    frameSource: index?.meta?.frameSource || '',
    framesVersion: num(index?.meta?.framesVersion, 0),
    previewLevel: index?.meta?.previewLevel || '',
    sheets: num(index?.preview?.count, 0),
    segments: segs.length,
    cuts: num(index?.counts?.cuts, 0),
    frames: num(index?.counts?.frames, 0),
    audio: num(index?.counts?.audio, 0),
    chapters: num(index?.counts?.chapters, 0),
    labeled: segs.filter((s) => s.label).length,
    dark: count('dark'),
    loud: count('loud'),
    dense: count('dense'),
    quiet: count('quiet'),
    normal: count('normal'),
    builtAt: num(index?.builtAt, 0),
  }
}

/** 整片浏览：0 token，返回章节 + 值得注意的段（全局视角） */
export function browseIndex(index, opt = {}) {
  const segs = index?.segments || []
  const limit = Math.max(1, Math.min(100, num(opt.limit, 20)))
  const pick = (kind) => segs.filter((s) => s.kind === kind).slice(0, limit)
  const labeled = segs.filter((s) => s.label).slice(0, limit)
  return {
    ok: Boolean(index),
    stats: indexStats(index),
    chapters: Array.isArray(index?.chapters) ? index.chapters.slice(0, 40) : [],
    notable: {
      dark: pick('dark'), loud: pick('loud'), dense: pick('dense'), quiet: pick('quiet'),
    },
    labeled,
  }
}

const KIND_WORDS = [
  { kind: 'dark', words: ['黑', '暗', '黑屏', '夜'] },
  { kind: 'loud', words: ['响', '大声', '巨响', '吵', '爆'] },
  { kind: 'dense', words: ['快切', '打斗', '动作', '激烈', '快'] },
  { kind: 'quiet', words: ['安静', '静', '平静', '慢'] },
]

/** 本地搜片段：0 token。支持标签/备注/类型词/时间码。 */
export function searchSegments(index, query, opt = {}) {
  const q = String(query || '').trim().toLowerCase()
  const limit = Math.max(1, Math.min(50, num(opt.limit, 10)))
  const segs = index?.segments || []
  if (!q) return []
  const wantedKinds = new Set()
  for (const k of KIND_WORDS) if (k.words.some((w) => q.includes(w))) wantedKinds.add(k.kind)
  let at = null
  const tm = q.match(/(?:(?:(\d{1,2}):)?(\d{1,2}):)?(\d{1,2})(?:\.(\d{1,3}))?/)
  if (tm && q.includes(':')) {
    const parts = tm[0].split(':').map(Number)
    if (parts.length === 3) at = parts[0] * 3600 + parts[1] * 60 + parts[2]
    else if (parts.length === 2) at = parts[0] * 60 + parts[1]
  }
  const scored = []
  for (const s of segs) {
    let score = 0
    const label = String(s.label || '').toLowerCase()
    const note = String(s.note || '').toLowerCase()
    if (label && label.includes(q)) score += 6
    if (note && note.includes(q)) score += 4
    if (wantedKinds.has(s.kind)) score += 5
    if (q && String(s.kind).toLowerCase().includes(q)) score += 3
    if (at !== null && at >= s.t0 && at < s.t1) score += 8
    if (!score) {
      for (const w of q.split(/\s+/).filter((x) => x.length >= 2)) {
        if (label.includes(w) || note.includes(w)) score += 2
      }
    }
    if (score > 0) scored.push({ ...s, score })
  }
  scored.sort((a, b) => b.score - a.score || a.t0 - b.t0)
  return scored.slice(0, limit)
}

/** 把模型标注贴回索引（限量、可关；贴不上也不影响规则判断） */
export function applyLabels(index, labels = []) {
  if (!index || !Array.isArray(labels)) return index
  const byIndex = new Map()
  for (const l of labels) {
    const i = Number(l && l.i)
    if (!Number.isFinite(i)) continue
    byIndex.set(i, {
      label: String(l.label || '').slice(0, 60),
      note: String(l.note || '').slice(0, 120),
      labelKind: KIND_PRIORITY.includes(String(l.kind || '')) ? String(l.kind) : '',
    })
  }
  for (const s of index.segments || []) {
    const l = byIndex.get(s.i)
    if (!l) continue
    if (l.label) s.label = l.label
    if (l.note) s.note = l.note
    if (l.labelKind) s.labelKind = l.labelKind
  }
  /* 让 counts 跟着标签更新：预处理缓存 key、面板统计都靠它判断“有没有标过”。 */
  if (index.counts && typeof index.counts === 'object') {
    index.counts = {
      ...index.counts,
      labeled: (index.segments || []).filter((s) => Boolean(s.label || s.note)).length,
    }
  }
  return index
}

/** 索引里"值得标给模型看"的段：先挑最黑/最响/切点最密的，限量 */
export function pickSegmentsToLabel(index, limit = 40) {
  const segs = index?.segments || []
  const max = Math.max(0, Math.min(200, num(limit, 40)))
  if (!max) return []
  const scored = segs.map((s) => {
    let score = 0
    if (s.kind === 'dark') score += 3
    if (s.kind === 'loud') score += 3
    if (s.kind === 'dense') score += 2
    if (s.kind === 'quiet') score += 0.2
    if (s.len < 1.5) score -= 2
    return { s, score }
  })
  scored.sort((a, b) => b.score - a.score || a.s.t0 - b.s.t0)
  return scored.slice(0, max).map((x) => x.s)
}
