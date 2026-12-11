// 端到端核对：桌宠实际发出的每条弹幕 → 它对应的视频时间 → 那一秒的真实画面
// 用法：node dsh-e2e-align.mjs <bvid> <秒数>
import { createMovieSource } from './lib/pet-movie-source.mjs'
import { contactSheets, runBin } from './lib/pet-movie-media.mjs'
import { join } from 'node:path'

const BASE = 'http://127.0.0.1:60929/api/deskpet/pet/movie'
const bvid = process.argv[2]
const span = Number(process.argv[3] || 120)

const s = await (await fetch(BASE + '/state')).json()
const shown = s?.smart?.shownTexts || []
console.log(`桌宠已发 ${shown.length} 条；带视频时间的：`, shown.slice(-8))

// 取带时间的那些
const timed = shown.filter((x) => Number.isFinite(Number(x.at))).map((x) => ({ text: String(x.text), at: Number(x.at) }))
console.log(`有时间的 ${timed.length} 条`)
const out = []
for (const t of timed.slice(-10)) out.push({ at: Math.round(t.at * 100) / 100, text: t.text })
console.log(JSON.stringify(out, null, 1))
