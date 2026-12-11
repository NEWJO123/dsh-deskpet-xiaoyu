// tools/pet-movie-density-test.mjs —— 电影面板四档密度（唯一尺度）
import { densityProfile, densityLineCount, densityMaxLines, ninetySecondRange } from '../lib/pet-movie-density.mjs'

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

console.log('电影弹幕密度四档（离线）\n')

const expected = {
  low:    { lps: 1.5, gapMs: 600, perBeat: 5 },
  normal: { lps: 3,   gapMs: 280, perBeat: 9 },
  high:   { lps: 5,   gapMs: 160, perBeat: 15 },
  shield: { lps: 9,   gapMs: 90,  perBeat: 27 },
}
for (const [id, e] of Object.entries(expected)) {
  const p = densityProfile(id)
  check(p.lpsMin === e.lps && p.gapMs === e.gapMs, `${id}：${e.lps} 条/秒起、gap ${e.gapMs}ms`)
  check(densityLineCount(3, 0, id) >= e.perBeat, `${id}：3 秒镜头至少 ${e.perBeat} 句`)
  const r = ninetySecondRange(id)
  check(r.min === Math.round(e.lps * 90), `${id}：90 秒下限 ${r.min} 句`)
}
check(densityLineCount(3, 0, 'low') < densityLineCount(3, 0, 'normal'), '少 < 正常')
check(densityLineCount(3, 0, 'normal') < densityLineCount(3, 0, 'high'), '正常 < 多')
check(densityLineCount(3, 0, 'high') < densityLineCount(3, 0, 'shield'), '多 < 满屏')
check(densityMaxLines(3, 'normal') >= 9, '正常档 3 秒最多能发至少 9 句')
check(densityProfile('mid').id === 'normal', '未知档位回退正常（绝不偷偷变满屏）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
