/**
 * tools/pet-weather-test.mjs —— 真实天气模块（离线，假 fetch）
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const W = await import(pathToFileURL(join(root, 'lib', 'pet-weather.mjs')).href)
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))
const eq = (a, b, m) => (JSON.stringify(a) === JSON.stringify(b) ? ok(m) : bad(m + '：' + JSON.stringify(a) + ' != ' + JSON.stringify(b)))

console.log('真实天气模块\n')
check(W.wmoText(0) === '晴', 'WMO 0 = 晴')
check(W.wmoText(61) === '小雨', 'WMO 61 = 小雨')

const weatherJson = {
  current_condition: [{ tempC: '12', FeelsLikeC: '10', humidity: '53', windspeedKmph: '4', weatherCode: '116', 'lang_zh-cn': [{ value: '少云' }] }],
  nearest_area: [{ areaName: [{ value: 'Guiyang' }], region: [{ value: 'Guizhou' }] }],
  weather: [{
    date: '2026-11-25', mintempC: '6', maxtempC: '14',
    hourly: [
      { time: '0', tempC: '8', weatherCode: '119', 'lang_zh-cn': [{ value: '多云' }] },
      { time: '1200', tempC: '12', weatherCode: '116', 'lang_zh-cn': [{ value: '少云' }] },
      { time: '2100', tempC: '7', weatherCode: '113', 'lang_zh-cn': [{ value: '晴' }] },
    ],
  }],
}
const fakeCurrent = async () => ({ ok: true, json: async () => weatherJson })
const cur = await W.fetchCurrentWeather('贵阳', { fetchImpl: fakeCurrent, now: new Date('2026-11-25T13:00:00+08:00') })
check(cur.ok === true, 'wttr 当前天气解析成功')
check(cur.current.tempC === 12 && cur.current.text === '少云', '当前温度/描述正确')
check(cur.hourly.length === 3 && cur.hourly[0].hour === 0, '逐小时解析正确')

const archiveJson = {
  hourly: {
    time: ['2026-11-24T00:00', '2026-11-24T01:00', '2026-11-24T02:00'],
    temperature_2m: [9.6, 9.4, 8.8],
    weather_code: [51, 51, 3],
    precipitation: [0.1, 0.1, 0],
  },
}
let calls = 0
const fakeHist = async (url) => {
  calls++
  if (String(url).includes('geocoding-api')) return { ok: true, json: async () => ({ results: [{ name: '贵阳', latitude: 26.58, longitude: 106.71, admin1: '贵州' }] }) }
  return { ok: true, json: async () => archiveJson }
}
const hist = await W.fetchHistoricalWeather('贵阳', '2026-11-24', { fetchImpl: fakeHist })
check(hist.ok === true && hist.hourly.length === 3, '历史天气解析成功')
check(hist.hourly[0].text === '毛毛雨' && hist.hourly[2].text === '阴', 'WMO 历史天气中文映射正确')

const tmp = mkdtempSync(join(tmpdir(), 'pet-weather-'))
try {
  const noCity = await W.weatherForDay(tmp, '', '2026-11-25')
  check(noCity.ok === false && noCity.error === 'no-city', '没城市 ⇒ 不猜天气')
  const c1 = await W.weatherForDay(tmp, '贵阳', '2026-11-25', { fetchImpl: fakeCurrent, now: new Date('2026-11-25T13:00:00+08:00') })
  check(c1.ok === true, '今天天气可写入缓存')
  check(W.weatherAt(c1, 12).tempC === 12, 'weatherAt 取到 12 点')
  check(/贵阳/.test(W.weatherLineForPrompt(c1)), 'prompt 天气行带城市')
  const c2 = await W.weatherForDay(tmp, '贵阳', '2026-11-25', { fetchImpl: async () => { throw new Error('should not fetch') }, now: new Date('2026-11-25T13:10:00+08:00') })
  check(c2.ok === true && c2.cached === true, '30 分钟内命中缓存，不再请求')
} finally { rmSync(tmp, { recursive: true, force: true }) }

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
