/**
 * tools/pet-movie-auto-local-test.mjs
 * ============================================================================
 * 2026-11-23 视频弹幕显示层回归：
 *   ① 视频自动弹幕默认是局域 local，不抢全屏 full；
 *   ② 自动开层仍保留“离开视频恢复原模式”的会话标记；
 *   ③ 局域页确实按 local 模式消费 companion 队列。
 *
 * 用法：node tools/pet-movie-auto-local-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const idx = readFileSync(join(root, 'index.js'), 'utf8')
const pet = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) } else { fail++; console.log('  ❌ ' + label) }
}

console.log('视频自动弹幕：局域优先')
check(/petMovieAutoDanmaku:\s*z\.boolean\(\)\.default\(true\)/.test(idx), '配置默认允许自动弹幕')
check(/petMovieAutoDanmaku:\s*true,/.test(idx), '默认配置也是 true')
const ensure = idx.match(/ensureDanmakuLayer:\s*\(\)\s*=>\s*\{[\s\S]*?\n    \},/)
check(Boolean(ensure), '找到 ensureDanmakuLayer')
if (ensure) {
  check(/danmakuMode:\s*'local'/.test(ensure[0]), 'off 时自动切 local（不是 full）')
  check(/movieDanmakuPrevMode/.test(ensure[0]) && /movieDanmakuAutoOn/.test(ensure[0]), '保留离开视频恢复原模式的标记')
  check(!/danmakuMode:\s*'full'/.test(ensure[0]), '自动路径不再抢 full')
  check(!/petMovieAutoDanmaku\s*!==\s*true[\s\S]{0,120}return/.test(ensure[0]), '旧 petMovieAutoDanmaku=false 不再挡局域入口')
}
const stop = idx.match(/stopDanmakuLayer:\s*\(\)\s*=>\s*\{[\s\S]*?\n    \},/)
check(Boolean(stop) && /danmakuMode:\s*prev/.test(stop[0]), '离开视频按 prev 恢复原模式')
check(/const show = danmakuMode === 'local'/.test(pet), '局域页只在本窗口画 local')
check(/movieDensityOfLocal/.test(pet), '局域页按电影密度出词')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
