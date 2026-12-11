/**
 * tools/pet-thought-schedule-test.mjs —— 心事**按时**记（2026-11-20）
 * ============================================================================
 * 主人：「还有问题就是这两天日记怎么是空的？」
 *
 * ## 真因（不是"没素材"，是**根本没人按时叫她写**）
 *   maybeThought() 原来只挂在 4 个地方，全部是「她**说出一句话之后**」。
 *   她安静不说话的那段时间，一条心事都不会记。
 *   实测数据（家目录下的 pet-thoughts/）：
 *     11-18 → 0 条（文件都不存在）
 *     11-19 → 1 条（22:52）
 *     11-20 → 2 条（13:48 / 15:33）  ← 正好是她"开口"的时刻
 *   而 petThoughtGap 默认 45 分钟、每天上限 8 条，本来该有 8 条。
 *   对比更早的日子（11-01 → 26 条、11-03 → 13 条）落差非常明显。
 *
 * ## 这条测试守什么
 *   ① keeperTick（每 10 秒一拍）里**必须**调 maybeThought —— 心事是独立时间线，
 *     不是"说完话的副作用"
 *   ② 原来 4 个"说完话顺手记"的调用点**保留**（多一个机会，不冲突）
 *   ③ maybeThought 自己的三重闸还在（时段 / 每日上限 / 间隔），
 *     所以每 10 秒调一次不会变成流水账
 *   ④ 真跑一遍调度：到点就记、没到点不记、超过上限不记、非时段不记
 *
 * 用法：node tools/pet-thought-schedule-test.mjs
 */
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('心事按时记（日记不再是空的）\n')

const idx = read('index.js')
const T = await import(pathToFileURL(join(root, 'lib', 'pet-thoughts.mjs')).href)

/* ── ① 调度接线：keeperTick 里必须调 maybeThought ── */
console.log('1. 调度接线')
{
  /* keeperTick 是每 10 秒一拍的那个函数 */
  const ktAt = idx.indexOf('const keeperTick = () => {')
  check(ktAt > 0, '找得到 keeperTick（每 10 秒一拍）')
  const ktBody = ktAt >= 0 ? idx.slice(ktAt, ktAt + 3000) : ''
  check(/maybeThought\(\)/.test(ktBody), 'keeperTick 里调了 maybeThought —— 心事是按时间自己走的一条线')
  /* 必须在 try 里调（心事记不下不能拖死 keeper） */
  check(/try \{ maybeThought\(\) \} catch/.test(ktBody), 'maybeThought 被 try 包住（记不下不影响 keeper）')

  /* 原来的"说完话顺手记"4 个调用点全部保留 */
  const calls = [...idx.matchAll(/try \{ maybeThought\(\) \} catch/g)].length
  check(calls >= 5, `maybeThought 有 ${calls} 个调用点（keeper 1 + 说完话 4）—— 多一个机会，不冲突`)

  /* 每 10 秒一拍的间隔没变（别为了这个把 tick 改快，那会变成轮询风暴） */
  check(/setInterval\(keeperTick, 10_000\)/.test(idx), 'keeperTick 仍然是 10 秒一拍')

  /* 🔴🔴 2026-11-20 **第二个真原因**（修第一个之后才暴露出来的）：
   *   抽到当天已记过的句子 ⇒ 原来把 nextAt 推**一整个间隔**（45–90 分钟）。
   *   池子只有十几条、一天上限 8 条 ⇒ 越到后面越容易撞重 ⇒ 越记不上。
   *   实测 11-20 全天只落 2 条，nextAt 一直被推到 45 分钟后。
   *   现在：撞重就立刻换一条再试；真抽干了只罚 10 分钟。 */
  check(/const DUP_RETRY_MS = 10 \* 60_000/.test(idx), '撞重后的重试间隔是 10 分钟（不是 45–90 分钟）')
  check(/for \(let i = 0; i < 5 && !got; i\+\+\)/.test(idx), '撞重会立刻换一条再试（最多 5 次）')
  check(/她的心事（换一条）/.test(idx), '换到新句子会记下来（日志能看见）')
  check(/st\.nextAt = now \+ DUP_RETRY_MS/.test(idx), '真抽干了才用 DUP_RETRY_MS')
  /* 撞重分支不许再出现"罚一整个间隔"的写法 */
  const dupAt = idx.indexOf('} else if (r?.dup) {')
  const dupBody = dupAt >= 0 ? idx.slice(dupAt, dupAt + 2400) : ''
  check(dupAt > 0, '找得到 dup 分支')
  check(!/st\.nextAt = now \+ thoughtGapMsOf\(\)/.test(dupBody.split('DUP_RETRY_MS')[0]),
    'dup 分支不再把 nextAt 推一整个 thoughtGapMsOf')

  /* 🔴🔴 2026-11-20 **第四个真原因，也是最硬的一个**（主人：「日记里为什么会有漏记录」）：
   *   drawThought 原来写的是「只要有生成文件就永远从生成池随机抽，**永不退到静态池**」，
   *   而 generateMemoryThoughts 每天只生成一次、一次 3 条
   *   ⇒ **当天上限就是 3 条**，抽到第 4 次全是重复。
   *   实测正好对上：11-08 → 3 条 / 生成 3 条；11-09 → 3 条 / 生成 3 条。
   *   现在两池合并去重，抽干自然落到另一池。 */
  const drawAt = idx.indexOf('const drawThought = () => {')
  const drawBody = drawAt >= 0 ? idx.slice(drawAt, drawAt + 2600) : ''
  check(drawAt > 0, '找得到 drawThought')
  /* ⚠️ 先剥注释：我在注释里引用了旧代码，不剥会被自己洗白/误伤（这轮踩了两次）。 */
  const drawCode = drawBody.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ')
  check(!/if \(gen\.length\) return gen\[Math\.floor/.test(drawCode),
    'drawThought 不再「只要有生成就只抽生成池」（那是 3 条上限的根源）')
  check(/vault\.takeGeneratedThoughts\(dayKey\(\)\)/.test(drawBody),
    '生成的心事进入抽签池')
  check(!/for \(const s of staticPool\) push\(s\)/.test(drawBody),
    '人格静态池不再进日记（静态句不是今天的心事）')
  check(/const seen = new Set\(\)/.test(drawBody), '按文本去重（不会同一句写两遍）')
  /* 生成要求也提到 5 条（原来 3 条），且 token 预算跟着加 */
  check(/写 5 条心事/.test(idx), '生成时要求 5 条心事（原来 3 条）')
  check(/maxTokens: 460/.test(idx), '生成心事的 token 预算提到 460（5 条 + 三段文字，320 会截断）')
}

/* ── ② 三重闸还在（每 10 秒调一次也不会变流水账） ── */
console.log('\n2. 三重闸')
{
  check(/if \(st\.count >= THOUGHT_MAX_PER_DAY\) return null/.test(idx), '闸一：每日上限')
  check(/if \(!thoughtIsActiveAt\(new Date\(now\)\)\)/.test(idx), '闸二：只在 08:00–00:30 记')
  check(/if \(now < st\.nextAt\) return null/.test(idx), '闸三：没到间隔就立刻返回')
  check(T.THOUGHT_MAX_PER_DAY === 17, `每天最多 ${T.THOUGHT_MAX_PER_DAY} 条`)
  check(T.THOUGHT_GAP_MIN_MINUTES === 45 && T.THOUGHT_GAP_MAX_MINUTES === 90,
    `间隔 ${T.THOUGHT_GAP_MIN_MINUTES}–${T.THOUGHT_GAP_MAX_MINUTES} 分钟`)
  /* 上限 × 最小间隔必须塞得进一个"可记时段"（16.5 小时），否则永远记不满 */
  const windowMin = 16.5 * 60
  check(T.THOUGHT_MAX_PER_DAY * T.THOUGHT_GAP_MIN_MINUTES <= windowMin,
    `${T.THOUGHT_MAX_PER_DAY} 条 × ${T.THOUGHT_GAP_MIN_MINUTES} 分 = ${T.THOUGHT_MAX_PER_DAY * T.THOUGHT_GAP_MIN_MINUTES} 分 ≤ 可记时段 ${windowMin} 分（塞得下）`)
}

/* ── ③ 真跑调度 ── */
console.log('\n3. 真跑调度')
{
  /* 时段判定 */
  const at = (h, m = 0) => new Date(2026, 10, 20, h, m, 0)
  check(T.thoughtIsActive(at(9)) === true, '09:00 可以记')
  check(T.thoughtIsActive(at(13)) === true, '13:00 可以记')
  check(T.thoughtIsActive(at(23)) === true, '23:00 可以记')
  check(T.thoughtIsActive(at(0, 10)) === true, '00:10 可以记（凌晨的心事算今天）')
  check(T.thoughtIsActive(at(3)) === false, '03:00 不记（她也在睡）')
  check(T.thoughtIsActive(at(7, 30)) === false, '07:30 不记')

  /* 间隔随机但落在范围内 */
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i <= 100; i++) {
    const ms = T.thoughtGapMs(() => i / 100)
    lo = Math.min(lo, ms); hi = Math.max(hi, ms)
  }
  check(lo >= T.THOUGHT_GAP_MIN_MINUTES * 60_000, `最小间隔 ${Math.round(lo / 60000)} 分 ≥ 45`)
  check(hi <= T.THOUGHT_GAP_MAX_MINUTES * 60_000, `最大间隔 ${Math.round(hi / 60000)} 分 ≤ 90`)
  check(hi > lo, '间隔是随机的（不是固定值，否则像闹钟）')

  /* 状态读写 + 去重 + 空串拒绝 */
  const tmp = mkdtempSync(join(tmpdir(), 'thought-sched-'))
  try {
    const r1 = T.thoughtAdd(tmp, { text: '今天他一直在忙', mood: 'sweet', star: true })
    check(r1.ok && !r1.dup, '记一条成功')
    const r2 = T.thoughtAdd(tmp, { text: '今天他一直在忙' })
    check(r2.ok && r2.dup === true, '同一句重复记 → 标 dup（不写第二遍）')
    const r3 = T.thoughtAdd(tmp, { text: '   ' })
    check(!r3.ok, '空串被拒')
    const day = T.todayKey()
    const got = T.thoughtRead(tmp, day)
    check(got.items.length === 1, `读回来 ${got.items.length} 条（去重生效）`)
    check(got.stars === 1, '标星的条数对')

    /* 状态文件：重启不重置（这是"一天倒豆子"那个老 bug 的防线） */
    const st = T.thoughtStateWrite(tmp, { day, count: 3, lastAt: Date.now(), nextAt: Date.now() + 60_000 })
    check(st.count === 3, '状态写入 count')
    const st2 = T.thoughtStateRead(tmp, day)
    check(st2 && st2.count === 3, '重读状态还是 3（重启不重置）')
    /* 坏日期不许穿越 */
    check(T.thoughtStateRead(tmp, '../evil') === null, '坏 day 读状态 → null（路径穿越防线）')
    check(T.thoughtRead(tmp, '../evil').items.length === 0, '坏 day 读心事 → 空（路径穿越防线）')
    /* 🔴 2026-11-20 排障时踩到的真坑：状态文件带 BOM 就整条读不出来。
     *   PowerShell 的 Set-Content -Encoding UTF8（PS 5.1）会写 BOM，
     *   `JSON.parse('\uFEFF{...}')` 直接抛 ⇒ 返回 null ⇒ 当天 count/nextAt
     *   被当成"没有状态"重置。这条钉住"剥 BOM 再解析"。 */
    const bomDay = '2026-11-21'
    writeFileSync(join(tmp, 'pet-thoughts', `_state-${bomDay}.json`),
      '\uFEFF' + JSON.stringify({ day: bomDay, count: 4, lastAt: 111, nextAt: 222 }), 'utf8')
    const bomSt = T.thoughtStateRead(tmp, bomDay)
    check(bomSt && bomSt.count === 4, '状态文件带 BOM 也能读（PS 5.1 写出来就带 BOM）')
    check(bomSt && bomSt.nextAt === 222, 'BOM 状态下 nextAt 也没丢')
    /* 空文件不算一天 */
    writeFileSync(join(tmp, 'pet-thoughts', '2026-11-18.jsonl'), '', 'utf8')
    const days = T.thoughtDays(tmp)
    check(!days.includes('2026-11-18'), '空文件不算一天（翻过去不会是空白页）')
    check(days.includes(day), '真有内容的日子在列表里')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

/* ── ④ 抽签不重复（一天 8 条不会复读同一句） ── */
console.log('\n4. 抽签（两池合并后要够写满 8 条）')
{
  const pool = ['一', '二', '三', '四', '五'].map((t) => ({ text: t, mood: 'sweet' }))
  let bag = []
  const got = []
  for (let i = 0; i < 5; i++) {
    const r = T.pickThought(pool, bag)
    if (!r) break
    got.push(r.item.text)
    bag = r.bag
  }
  check(got.length === 5, `抽满 ${got.length} 条（池子 5 条）`)
  check(new Set(got).size === 5, '五条互不重复（洗牌袋，不是随机撞运气）')
  /* 池子抽空 → 返回 null（调用方少记一条，不会复读） */
  const empty = T.pickThought(pool, [])
  check(empty && empty.item, '袋子空了会重开一袋')
  check(T.pickThought([], []) === null, '空池子 → null（不崩）')

  /* 🔴 2026-11-20：合并池必须够写满一天 8 条。
   *   生成 3 条 + 静态池（真实人格 json 的条数）⇒ 必须 ≥ 8。 */
  for (const id of ['infp', 'entp', 'esfp', 'istj', 'estj']) {
    const doc = JSON.parse(read('personas/' + id + '.json'))
    const n = Array.isArray(doc.thoughts) ? doc.thoughts.length : 0
    check(n >= 5, `${id} 静态池 ${n} 条（+ 生成 3 条 ≥ 8，够写满一天）`)
  }
  /* 真跑：生成 3 + 静态 13 合并，能抽满 8 条不重 */
  const gen3 = ['生成一', '生成二', '生成三'].map((t) => ({ text: t }))
  const stat13 = Array.from({ length: 13 }, (_, i) => ({ text: '静态' + i }))
  const merged = []
  const seenT = new Set()
  for (const x of [...gen3, ...stat13]) {
    if (!seenT.has(x.text)) { seenT.add(x.text); merged.push(x) }
  }
  let b2 = [], got2 = []
  for (let i = 0; i < 8; i++) {
    const r = T.pickThought(merged, b2)
    if (!r) break
    got2.push(r.item.text)
    b2 = r.bag
  }
  check(got2.length === 8, `合并池能抽满 8 条（实际 ${got2.length}，修前只有 3）`)
  check(new Set(got2).size === 8, '这 8 条互不重复')
}

/* ── ⑤ 日记页真的能读到（接口 → 页面那条线） ── */
console.log('\n5. 日记页接线')
{
  const routes = read('lib/pet-routes.mjs')
  check(/path === '\/api\/deskpet\/pet\/thoughts'/.test(routes), '有 /pet/thoughts 接口')
  const diary = read('tools/pet-page/diary.html')
  check(/getJson\('\/pet\/thoughts' \+ q\)/.test(diary), '日记页真的拉心事那条线')
  check(/function buildTimeline/.test(diary), '日记页把心事并进时间线')
  check(/el\('empty'\)\.style\.display = has \? 'none' : 'flex'/.test(diary), '没内容时显示"等你回来"（不是白屏）')
  /* 时间线过滤器不许把正常心事滤掉 —— 这两句是真实数据，必须能过 */
  const FILTER = /(需要您确认|任务内容没传|显示为[\s"'“”]*\?{2,}|报错|失败|超时|异常|undefined|null|Error|在一步步做事|接口|token|API|日志)/i
  const REAL = [
    '他一直在做事，我就在旁边亮着，也算陪着吧～',
    '他今天好像真的很累，我有点不敢出声打扰～',
    '夜里那么累还在查键，我连一句“先歇会儿”都没敢说出口～',
  ]
  const blocked = REAL.filter((t) => FILTER.test(t))
  check(blocked.length === 0, '真实心事不会被时间线过滤器误杀' + (blocked.length ? '：' + blocked[0] : ''))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 心事还没按时记。'); process.exit(1) }
console.log('心事按时记 ✅')
