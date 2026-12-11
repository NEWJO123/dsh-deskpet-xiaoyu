// lib/pet-weather.mjs —— 真实天气（不是编的）
// ============================================================================
// 主人 2026-11-25：「天气，你是不是得看实时天气啊，不是不能写；
//   还有凌晨的时候你写午后的阳光？」
//
// 结论：
//   · 天气不是不能写，是必须来自真实天气源；
//   · 城市从记忆库 profileFields.city 读（当前是「贵阳」），不新增配置；
//   · 今天走 wttr.in（免费、无 key、带逐小时）；旧日期走 Open-Meteo archive；
//   · 查不到/超时/没城市 ⇒ 返回 ok:false，日记里一个字都不许写天气；
//   · 不用 IP 定位：实测会跑偏（本机 IP 被识别成河南），必须用记忆里的城市。
// ============================================================================
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** WMO weather code → 中文。Open-Meteo archive 用 WMO；wttr 自带中文描述。 */
const WMO_TEXT = {
  0: '晴', 1: '少云', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '毛毛雨', 53: '小雨', 55: '中雨', 56: '冻雨', 57: '冻雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '阵雨', 81: '强阵雨', 82: '暴雨',
  85: '阵雪', 86: '强阵雪',
  95: '雷雨', 96: '雷雨冰雹', 99: '强雷雨冰雹',
}

export function wmoText(code) {
  return WMO_TEXT[Number(code)] || ''
}

/** 本地天 key（跟 plugin 其它地方一致，必须用本机时区）。 */
function dayKeyOf(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d)
  const p = (n) => String(n).padStart(2, '0')
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`
}

function ensureDir(p) {
  try { if (!existsSync(p)) mkdirSync(p, { recursive: true }) } catch { /* 写不了就静默 */ }
}

function readJson(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch { return fallback }
}

function writeJson(file, obj) {
  try {
    ensureDir(dirname(file))
    writeFileSync(file, JSON.stringify(obj), 'utf8')
    return true
  } catch { return false }
}

function fetchJson(fetchImpl, url, timeoutMs = 6000) {
  const f = typeof fetchImpl === 'function' ? fetchImpl : fetch
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  const t = ctrl ? setTimeout(() => { try { ctrl.abort() } catch { } }, timeoutMs) : null
  return Promise.resolve()
    .then(() => f(url, ctrl ? { signal: ctrl.signal } : undefined))
    .then((r) => {
      if (!r || !r.ok) throw new Error('HTTP ' + (r && r.status ? r.status : '?'))
      return r.json()
    })
    .finally(() => { if (t) clearTimeout(t) })
}

/** wttr.in 的 time 字段："0" / "300" / "1200" → 0 / 3 / 12 点。 */
function wttrHour(v) {
  const n = Number(String(v || '').replace(/\D/g, '')) || 0
  return Math.max(0, Math.min(23, Math.floor(n / 100)))
}

function textOfLang(obj) {
  const a = obj && (obj['lang_zh-cn'] || obj.lang_xx)
  return Array.isArray(a) && a[0] ? String(a[0].value || '').trim() : ''
}

/** 今天：wttr.in（城市名），取 current + 当天逐小时。 */
export async function fetchCurrentWeather(city, opts = {}) {
  const c = String(city || '').trim()
  if (c.length < 2) return { ok: false, error: 'no-city' }
  const fetchImpl = opts.fetchImpl || fetch
  const timeoutMs = Number(opts.timeoutMs) || 6000
  const url = 'https://wttr.in/' + encodeURIComponent(c) + '?format=j1&lang=zh-cn'
  try {
    const j = await fetchJson(fetchImpl, url, timeoutMs)
    const cur = (j.current_condition && j.current_condition[0]) || {}
    const area = (j.nearest_area && j.nearest_area[0]) || {}
    const today = (Array.isArray(j.weather) ? j.weather[0] : null) || {}
    const hourly = (Array.isArray(today.hourly) ? today.hourly : []).map((h) => ({
      hour: wttrHour(h.time),
      tempC: Number(h.tempC),
      text: textOfLang(h) || String((h.weatherDesc && h.weatherDesc[0] && h.weatherDesc[0].value) || '').trim() || wmoText(h.weatherCode),
      code: Number(h.weatherCode) || 0,
      precipMM: Number(h.precipMM) || 0,
    })).filter((h) => Number.isFinite(h.tempC))
    const current = {
      tempC: Number(cur.tempC),
      feelsLikeC: Number(cur.FeelsLikeC),
      text: textOfLang(cur) || String((cur.weatherDesc && cur.weatherDesc[0] && cur.weatherDesc[0].value) || '').trim() || wmoText(cur.weatherCode),
      code: Number(cur.weatherCode) || 0,
      humidity: Number(cur.humidity),
      windKmph: Number(cur.windspeedKmph),
    }
    const name = String((area.areaName && area.areaName[0] && area.areaName[0].value) || c).trim()
    const region = String((area.region && area.region[0] && area.region[0].value) || '').trim()
    return {
      ok: true, source: 'wttr.in', city: c, resolvedName: name, region,
      day: dayKeyOf(opts.now || new Date()), fetchedAt: Date.now(),
      current, hourly,
      summary: `${c}${region ? '（' + region + '）' : ''} ${today.date || ''} ${today.mintempC || ''}~${today.maxtempC || ''}℃`,
    }
  } catch (e) {
    return { ok: false, error: String(e?.message || e), city: c, source: 'wttr.in' }
  }
}

/** 旧日期：Open-Meteo archive（WMO 逐小时）。先 geocode 城市，再取历史。 */
export async function fetchHistoricalWeather(city, day, opts = {}) {
  const c = String(city || '').trim()
  const d = String(day || '').trim()
  if (c.length < 2) return { ok: false, error: 'no-city' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, error: 'bad-day' }
  const fetchImpl = opts.fetchImpl || fetch
  const timeoutMs = Number(opts.timeoutMs) || 8000
  try {
    let loc = null
    const cacheFile = opts.cityCacheFile || ''
    if (cacheFile) {
      const cache = readJson(cacheFile, {}) || {}
      loc = cache[c] || null
    }
    if (!loc) {
      const g = await fetchJson(fetchImpl,
        'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(c) + '&count=1&language=zh',
        timeoutMs)
      const r = (g && Array.isArray(g.results) && g.results[0]) || null
      if (!r) return { ok: false, error: 'no-geocode', city: c }
      loc = { lat: Number(r.latitude), lon: Number(r.longitude), name: String(r.name || c), region: String(r.admin1 || '') }
      if (cacheFile) {
        const cache = readJson(cacheFile, {}) || {}
        cache[c] = loc
        writeJson(cacheFile, cache)
      }
    }
    if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return { ok: false, error: 'bad-geocode', city: c }
    const url = 'https://archive-api.open-meteo.com/v1/archive?latitude=' + loc.lat.toFixed(4)
      + '&longitude=' + loc.lon.toFixed(4)
      + '&start_date=' + d + '&end_date=' + d
      + '&hourly=temperature_2m,weather_code,precipitation&timezone=Asia%2FShanghai'
    const j = await fetchJson(fetchImpl, url, timeoutMs)
    const h = (j && j.hourly) || {}
    const times = Array.isArray(h.time) ? h.time : []
    const temps = Array.isArray(h.temperature_2m) ? h.temperature_2m : []
    const codes = Array.isArray(h.weather_code) ? h.weather_code : []
    const precip = Array.isArray(h.precipitation) ? h.precipitation : []
    const hourly = []
    for (let i = 0; i < times.length; i++) {
      const t = String(times[i] || '')
      if (!t.startsWith(d + 'T')) continue
      const hour = Number(t.slice(11, 13))
      if (!Number.isFinite(hour)) continue
      hourly.push({
        hour,
        tempC: Number(temps[i]),
        code: Number(codes[i]) || 0,
        text: wmoText(codes[i]),
        precipMM: Number(precip[i]) || 0,
      })
    }
    if (!hourly.length) return { ok: false, error: 'empty-hourly', city: c, day: d }
    const tempsAll = hourly.map((x) => x.tempC).filter(Number.isFinite)
    return {
      ok: true, source: 'open-meteo-archive', city: c, resolvedName: loc.name, region: loc.region,
      day: d, fetchedAt: Date.now(), current: null, hourly,
      summary: `${loc.name}${loc.region ? '（' + loc.region + '）' : ''} ${d} ${Math.min(...tempsAll)}~${Math.max(...tempsAll)}℃`,
    }
  } catch (e) {
    return { ok: false, error: String(e?.message || e), city: c, day: d, source: 'open-meteo-archive' }
  }
}

/** 从缓存或网络取某天天气。今天缓存 30 分钟；旧日期永久缓存。 */
export async function weatherForDay(stateDir, city, day, opts = {}) {
  const c = String(city || '').trim()
  const d = String(day || dayKeyOf(opts.now || new Date())).trim()
  if (c.length < 2) return { ok: false, error: 'no-city' }
  const dir = join(String(stateDir || ''), 'pet-weather')
  ensureDir(dir)
  const cacheFile = join(dir, d + '.json')
  const cached = readJson(cacheFile, null)
  const now = opts.now instanceof Date ? opts.now : new Date()
  const today = dayKeyOf(now)
  const age = cached && cached.fetchedAt ? Date.now() - Number(cached.fetchedAt) : Infinity
  if (cached && cached.ok && (d !== today || age < 30 * 60_000)) return { ...cached, cached: true }
  const r = d === today
    ? await fetchCurrentWeather(c, { ...opts, now })
    : await fetchHistoricalWeather(c, d, { ...opts, cityCacheFile: join(dir, '_city.json') })
  if (r && r.ok) writeJson(cacheFile, r)
  if ((!r || !r.ok) && cached && cached.ok) return { ...cached, stale: true, error: r && r.error }
  return r
}

/** 取某个小时附近的天气（优先同一小时，其次最近）。 */
export function weatherAt(weather, hour) {
  if (!weather || !weather.ok) return null
  const h = Math.max(0, Math.min(23, Number(hour) || 0))
  const arr = Array.isArray(weather.hourly) ? weather.hourly : []
  if (!arr.length) return weather.current || null
  let best = arr[0], bestD = Infinity
  for (const x of arr) {
    const d = Math.abs(Number(x.hour) - h)
    if (d < bestD) { bestD = d; best = x }
  }
  return best
}

/** 给 prompt 的一行真实天气（不写没有的数据）。 */
export function weatherLineForPrompt(weather) {
  if (!weather || !weather.ok) return ''
  const parts = []
  if (weather.summary) parts.push(weather.summary)
  const hours = [0, 6, 9, 12, 15, 18, 21]
  const seen = new Set()
  for (const h of hours) {
    const x = weatherAt(weather, h)
    if (!x) continue
    const key = `${h}|${x.text}|${x.tempC}`
    if (seen.has(key)) continue
    seen.add(key)
    parts.push(`${String(h).padStart(2, '0')}:00 ${x.text || '天气未知'}${Number.isFinite(Number(x.tempC)) ? ' ' + Math.round(Number(x.tempC)) + '℃' : ''}`)
  }
  return parts.join('；')
}
