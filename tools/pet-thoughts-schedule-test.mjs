/**
 * tools/pet-thoughts-schedule-test.mjs —— 她的心事：时间与记录节奏（离线）
 * ============================================================================
 * 2026-11-06 主人报「她的日记的时间，不对」。
 * 真因：`petThoughtGap` 是 6 分钟、人格只有 13 条心事、状态只在内存，
 *       一次启动就把 13 条全倒进凌晨，之后当天一片空白。
 *
 * 这个测试守：
 *   ① thoughtIsActive：08:00–00:30 之外不记，凌晨不倒豆子
 *   ② thoughtGapMs：45–90 分钟随机，不再是 6 分钟
 *   ③ thoughtStateRead/Write：当天状态持久化，重启不重置
 *   ④ thoughtAdd：接受真实 at；同句当天去重；读回来时间不变
 *   ⑤ 状态文件不会被 thoughtDays 当成“一天”
 *   ⑥ 接线：index.js 真的用新调度，diary.html 真的按日期/24 小时显示
 *
 * 用法：node tools/pet-thoughts-schedule-test.mjs
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const T = await import(pathToFileURL(join(root, 'lib', 'pet-thoughts.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

console.log('她的心事：时间与记录节奏（离线）\n')

/* 1. 可记录时段 */
console.log('1. 可记录时段')
{
  const at = (h, m) => new Date(2026, 10, 6, h, m, 0, 0)
  eq(T.thoughtIsActive(at(7, 59)), false, '07:59 还没起床，不记')
  eq(T.thoughtIsActive(at(8, 0)), true, '08:00 开始记')
  eq(T.thoughtIsActive(at(23, 59)), true, '23:59 还能记')
  eq(T.thoughtIsActive(at(0, 0)), true, '00:00 还能记')
  eq(T.thoughtIsActive(at(0, 29)), true, '00:29 还能记')
  eq(T.thoughtIsActive(at(0, 30)), false, '00:30 之后休息')
  eq(T.thoughtIsActive(at(3, 0)), false, '凌晨 03:00 绝不倒豆子')
}

/* 2. 随机间隔 45–90 分钟 */
console.log('\n2. 记录间隔')
{
  eq(T.thoughtGapMs(() => 0), 45 * 60_000, '最小间隔 45 分钟')
  eq(T.thoughtGapMs(() => 1), 90 * 60_000, '最大间隔 90 分钟')
  const mid = T.thoughtGapMs(() => 0.5)
  if (mid >= 45 * 60_000 && mid <= 90 * 60_000) ok('中间值落在 45–90 分钟')
  else bad(`中间值超范围：${mid}`)
}

/* 3. 当日状态持久化 */
console.log('\n3. 当日状态')
{
  const tmp = mkdtempSync(join(tmpdir(), 'pet-thought-state-'))
  try {
    const day = '2026-11-06'
    eq(T.thoughtStateRead(tmp, day), null, '没有状态文件 ⇒ null')
    T.thoughtStateWrite(tmp, { day, count: 3, lastAt: 1793900000000, nextAt: 1793903600000 })
    const st = T.thoughtStateRead(tmp, day)
    eq([st.day, st.count, st.lastAt, st.nextAt], [day, 3, 1793900000000, 1793903600000], '写进去读回来一致')
    if (!T.thoughtDays(tmp).includes(day)) ok('只有状态文件不算“有日记的一天”')
    else bad('状态文件被 thoughtDays 当成了日记')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

/* 4. thoughtAdd 使用传入的真实时间 */
console.log('\n4. thoughtAdd')
{
  const tmp = mkdtempSync(join(tmpdir(), 'pet-thought-add-'))
  try {
    const at = 1793900000123
    const r1 = T.thoughtAdd(tmp, { text: '测试心事', mood: 'sweet', star: true, at })
    eq([r1.ok, r1.dup || false], [true, false], '第一条写入成功')
    const items = T.thoughtRead(tmp).items
    eq(items.length, 1, '读回来 1 条')
    eq(items[0].at, at, 'at 保留传入的真实时间（不是写文件时间）')
    const r2 = T.thoughtAdd(tmp, { text: '测试心事', at: at + 60_000 })
    eq(r2.dup, true, '同一天同一句去重')
    eq(T.thoughtRead(tmp).items.length, 1, '去重后仍只有 1 条')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

/* 5. 接线与页面文案 */
console.log('\n5. 接线')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  if (/thoughtStateReadFrom\(/.test(idx) && /thoughtStateWriteTo\(/.test(idx)) ok('index.js 接了持久化状态')
  else bad('index.js 没接持久化状态')
  if (/thoughtGapMsOf\(/.test(idx)) ok('index.js 用了 45–90 分钟随机间隔')
  else bad('index.js 没用随机间隔')
  if (/THOUGHT_MAX_PER_DAY/.test(idx)) ok('index.js 有每日上限')
  else bad('index.js 没有每日上限')

  const diary = readFileSync(join(root, 'tools', 'pet-page', 'diary.html'), 'utf8')
  if (/今天 ·/.test(diary) && /昨天 ·/.test(diary)) ok('日记页区分今天/昨天')
  else bad('日记页没有区分今天/昨天')
  if (/pad\(d\.getHours\(\)\)/.test(diary)) ok('日记页用 24 小时制')
  else bad('日记页不是 24 小时制')
  if (/background:\s*transparent/.test(diary)) ok('日记页背景透明（只露出纸页）')
  else bad('日记页还有不透明底色')
  /* 2026-11-18 主人报「看昨天后回不到今天」：今天没写日记时 days 里没有今天，
     不能把 days[0] 当今天，也不能用 i===0 隐藏「回到今天」。 */
  if (/todayBtn'\)\.addEventListener\('click', function \(\) \{ load\(localDayKey\(\)\); \}\)/.test(diary)) {
    ok('「回到今天」按真实的今天加载，不依赖 days[0]')
  } else bad('「回到今天」还在用 days[0]（今天没日记时会回到昨天）')
  if (/todayBtn'\)\.classList\.toggle\('hide', state\.day === localDayKey\(\)\)/.test(diary)) {
    ok('「回到今天」只在今天时隐藏（昨天仍可见）')
  } else bad('「回到今天」的显隐逻辑不对（看昨天会被藏掉）')
  if (!/toLocaleTimeString\(\)\.slice/.test(readFileSync(join(root, 'client.js'), 'utf8'))) {
    ok('设置面板不再用本地化字符串截前 5 位')
  } else bad('设置面板还有 12 小时制截断')

  const host = readFileSync(join(root, 'tools', 'pet-host', 'PetHost.cs'), 'utf8')
  if (/DiaryWin\.AllowsTransparency = true/.test(host)) ok('PetHost 日记窗是透明分层窗')
  else bad('PetHost 日记窗还不透明')
  if (/Math\.Min\(620, wa\.Width - 80\)/.test(host)) ok('PetHost 日记窗缩到 620 宽（不再 1000）')
  else bad('PetHost 日记窗尺寸没改')
  if (/DiaryWin\.Deactivated/.test(host)) ok('点外面会自动合上日记')
  else bad('日记没有点外面合上')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 心事时间/记录节奏没接好。')
  process.exit(1)
}
console.log('她的心事：时间与记录节奏（离线）全过 ✅')
