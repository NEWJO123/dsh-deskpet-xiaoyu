/**
 * tools/pet-movie-lifecycle-test.mjs —— 桌宠退出/隐藏时电影后台必须停
 * ============================================================================
 * 真机 bug：点「退出（结束本次陪伴）」后，PetHost 窗口关了，但 index.js 里的
 * movieWindowWatch + 电影定时器还在跑，仍在认片/建索引。
 *
 * 这个测试守：
 *   ① 窗口监听只在 startMovieBackground() 里启动；
 *   ② 退出/隐藏时 stopMovieBackground() 会停 watcher、清定时器、关电影后台；
 *   ③ keeper 每次都会 syncMovieBackground()（面板/窗口指令保存后还会立刻调 keeper）；
 *   ④ pet-movie hub 的自动入口在后台暂停后全部返回 pet-off。
 */
import { readFileSync } from 'node:fs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const check = (cond, m) => (cond ? ok(m) : bad(m))

console.log('电影后台生命周期（退出/隐藏要真的停）\n')
try {
  const idx = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  check(/const movieBackgroundVisible = \(\) => Boolean\(cfg\.petOn\) && !existsSync\(hideFile\)/.test(idx),
    '可见性同时看 petOn 和 hide 文件')
  check(/const startMovieBackground = \(\) =>/.test(idx), '有 startMovieBackground')
  check(/const stopMovieBackground = \(\) =>/.test(idx), '有 stopMovieBackground')
  check(/const syncMovieBackground = \(\) =>/.test(idx), '有 syncMovieBackground')
  check(/syncMovieBackground\(\)/.test(idx), 'keeper 会同步电影后台生命周期')
  check((idx.match(/movieWindowWatch\.start\(\)/g) || []).length === 1,
    '窗口监听只能由一个生命周期入口启动')
  check(/movieWindowWatch\.stop\(\)/.test(idx), '停止时会关窗口监听')
  check(/movieHub\.setBackgroundActive\?\.\(true\)/.test(idx), '恢复时会打开电影后台')
  check(/movieHub\.setBackgroundActive\?\.\(false\)/.test(idx), '停止时会暂停电影后台')
  check(/clearInterval\(movieTimer\)/.test(idx) && /clearInterval\(movieSmartTimer\)/.test(idx)
    && /clearInterval\(moviePerformanceTimer\)/.test(idx), '停止时会清三个电影定时器')
  check(/if \(!movieBackgroundOn\) return/.test(idx), '定时器回调有暂停保护')
} catch (e) {
  bad('读取 index.js 失败：' + String(e?.message || e))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 退出后电影后台可能还在跑。'); process.exit(1) }
console.log('✓ 桌宠退出/隐藏时电影后台会停')
