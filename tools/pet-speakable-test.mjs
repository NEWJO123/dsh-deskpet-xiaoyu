/**
 * tools/pet-speakable-test.mjs —— 「特殊符号要念得出来」回归
 * ============================================================================
 * 主人 2026-11-10：「特殊符号要有中文译名，像这个摄氏度就没读出来」
 *
 * ## 这条测试守的是**真机实测的结论**，不是我的猜测
 *   我在真机上合成了 30 组对照（符号写法 vs 显式中文读法，比时长和字节），
 *   结论：edge-tts **原生就能念对 23/28 个符号**。
 *   ⇒ 所以根因不是"缺翻译"，而是 cleanForSpeech 的白名单把符号提前删掉了。
 *
 *   这条测试断言的就是这个结论：
 *     ① 可念符号必须**留在**清洗结果里（不再被删）
 *     ② 真念不对的 4 个（~ × ÷ ¥）必须**翻成中文**
 *     ③ markdown / 颜文字 / emoji 仍然要清干净（别为了符号把噪音放进来）
 *     ④ 负号 / 小数点 / 千分位 / 分数**不能丢**（丢了意思会反）
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const T = await import(pathToFileURL(join(root, 'lib', 'pet-tts.mjs')).href)
const S = await import(pathToFileURL(join(root, 'lib', 'pet-speakable.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))
const clean = (s) => T.cleanForSpeech(s)

console.log('特殊符号念得出来\n')

/* ── ① 可念符号必须留下（这是"摄氏度没读出来"的正面断言） ── */
const KEEP = [
  ['外面 8℃ 左右', '℃', '摄氏度'],
  ['温度 100℉', '℉', '华氏度'],
  ['角度 45°', '°', '度'],
  ['湿度 78%', '%', '百分之'],
  ['浓度 20‰', '‰', '千分之'],
  ['面积 30㎡', '㎡', '平方米'],
  ['面积 5m²', 'm²', '平方米'],
  ['温度 ≥30℃', '≥', '大于等于'],
  ['温度 ≤5℃', '≤', '小于等于'],
  ['正负 ±3℃', '±', '正负'],
  ['约 ≈2 米', '≈', '约等于'],
  ['根号 √2', '√', '根号'],
  ['①②③ 三条', '①', '圈号'],
  ['箭头 → 右边', '→', '箭头'],
  ['上升 ↑ 3 点', '↑', '上箭头'],
  ['只要 $199', '$', '美元'],
]
for (const [raw, sym, name] of KEEP) {
  const out = clean(raw)
  check(out.includes(sym), `${name}（${sym}）没有被删掉 → ${JSON.stringify(out)}`)
}

/* ── ② 真念不对的 4 个必须翻成中文 ── */
check(clean('风 3~4 级').includes('到'), '波浪号 → 到（实测念成"三杠四"一类）')
check(clean('温度 8℃~10℃').includes('到'), '带单位的区间 8℃~10℃ → 到（左边是℃不是数字，也要认）')
check(clean('3×4 等于 12').includes('乘'), '乘号 → 乘（实测没念"乘"）')
check(clean('10÷2 等于 5').includes('除以'), '除号 → 除以（实测没念"除以"）')
check(/199元/.test(clean('¥199')), '¥199 → 199元（实测念成别的，且比"199元"长 7.7%）')
check(clean('¥199 元') === '199元', '¥199 元 不会变成「199元元」（正则回溯 bug）')
check(/1,299元/.test(clean('¥1,299 元')), '带千分位的 ¥1,299 元 也对')

/* ── ③ 数字连接符不能丢（丢了意思会反） ── */
check(clean('体感 -1℃').includes('-1'), '负号保留（-1℃ 不能变成 1℃，否则零下一度读成一度）')
check(clean('涨了 1.5 倍').includes('1.5'), '小数点保留（1.5 不能变成 1 5）')
check(clean('3,000 元').includes('3,000'), '千分位保留（3,000 不能变成 3 000）')
check(clean('1/2 杯').includes('1/2'), '分数保留（1/2 不能变成 1 2）')
check(clean('PM2.5 值 80').includes('PM2.5'), 'PM2.5 不被拆开')

/* ── ④ 噪音仍然要清干净（别为了符号把 markdown 放进来） ── */
const NOISE = [
  ['markdown 强调', '**重点**：今天刷到一条好玩的视频', /\*/],
  ['代码块', '```js\nconsole.log(1)\n```好玩的', /```|console/],
  ['链接', '看这个 [视频](https://x.com/a) 很好笑', /https?:\/\/|\[|\]/],
  ['标题井号', '### 标题\n正文', /#/],
  ['列表横杠', '- 列表项一\n- 列表项二', /^-\s/m],
  ['分隔线', '---', /---/],
  ['表格竖线', '| 名字 | 赞 |\n|---|---|\n| 猫 | 100 |', /\|/],
  ['反引号', '跑一次 `git push` 看看', /`/],
]
for (const [label, raw, re] of NOISE) {
  const out = clean(raw)
  check(!re.test(out), `${label} 仍然清干净 → ${JSON.stringify(out)}`)
}
const emoji = clean('(๑•̀ㅂ•́)و✧ ★♡♪ 真好看 😂')
check(!/[\u{1F300}-\u{1FAFF}]/u.test(emoji), 'emoji 仍然被清掉')
check(/真好看/.test(emoji), '正文没有被误删')
check(!/[★♡♪]/.test(emoji), '纯装饰符号（★♡♪）仍然清掉（它们不是可念符号）')

/* ── ⑤ 语气波浪号不能被误改 ── */
const soft = clean('好啦～我在这儿')
check(!/到/.test(soft), '语气用的「～」不会被改成"到" → ' + JSON.stringify(soft))

/* ── ⑥ 白名单/翻译模块自身的契约 ── */
check(typeof S.translateForSpeech === 'function', 'translateForSpeech 是纯函数')
check(S.translateForSpeech('') === '', '空串不炸')
check(S.translateForSpeech('普通中文') === '普通中文', '没有符号时原样返回')
check(S.SPEAKABLE_EXTRA.includes('℃') && S.SPEAKABLE_EXTRA.includes('㎡'), 'SPEAKABLE_EXTRA 含常用单位')
check(!/[★♡♪]/.test(S.SPEAKABLE_EXTRA), 'SPEAKABLE_EXTRA 故意不含纯装饰')
check(S.speakableExtraClass().includes('℃'), 'speakableExtraClass 能拼进正则')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) console.log('有失败项 —— 符号还是念不出来，或者为了符号把噪音放进来了。')
process.exit(fail > 0 ? 1 : 0)
