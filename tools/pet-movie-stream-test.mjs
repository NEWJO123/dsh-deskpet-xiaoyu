/**
 * tools/pet-movie-stream-test.mjs
 * ============================================================================
 * 🔴🔴 2026-11-22 主人两条硬标准（这条测试锁死它们）：
 *   ① 连续不中断的弹幕
 *   ② 弹幕跟画面对得上
 *
 * 背景（我上一版设计错在哪）：
 *   我把「弹幕库」当成了播放前必须建好的准备工作 —— 认片→索引→拼图标注→
 *   模型逐拍生成整场台词，实测要 170 秒。
 *   主人：「如果是短视频你让等20几秒？你怎么思考设计的」
 *   短视频一共 111 秒，等 20 秒 = 视频播了 1/5 才开始有弹幕。
 *
 * 而 B站真实弹幕**本来 1 次 API ≈ 1 秒就能拿全片**，每条都带精确播放秒数
 * ⇒ 时间戳天然和画面对齐。已经有的东西不该再"生成"一遍。
 *
 * 这个测试守：
 *   ① 1 秒级拿全片（短视频整片一次拿完，不切两段）
 *   ② 播放到第几秒就取第几秒（窗口对了才叫"对得上"）
 *   ③ 30 秒至少 27 条（连续不中断的地板）
 *   ④ 同一句不重复飘；拖动/重播允许重新出现
 *   ⑤ 骂人/剧透/纯刷屏/打卡 一律不上屏
 *   ⑥ 换片就换流；旧片一条都不许漏到新片
 *   ⑦ 磁盘缓存：重看 0 网络
 *
 * 用法：node tools/pet-movie-stream-test.mjs
 */
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-movie-stream.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

/* ══════════════════════════════════════════════════════════════════
   ① 1 秒级拿全片：短视频整片一次、长片分段并发
   ══════════════════════════════════════════════════════════════════ */
console.log('── ① 拿全片：短视频一次拿完，长片分段 ──')
{
  const src = readFileSync(join(root, 'lib', 'pet-movie-source.mjs'), 'utf8')
  check(/segCount = durationSec > 360 \?/.test(src), '按 6 分钟分段（≤6 分钟只有 1 段）')
  check(/Math\.ceil\(durationSec \/ 360\)/.test(src), '段数按片长算')
  check(/Promise\.all\(Array\.from\(\{ length: Math\.min\(4, segCount\) \}/.test(src), '长片 4 路并发（10 分钟 ≈ 2 秒）')
  check(!/先补前 2 分钟/.test(src), '没有"先补前 2 分钟"这种把短视频切两半的写法')
  /* ⭐ 2026-11-22 真机：新接口经常 412；老接口 comment.bilibili.com/<cid>.xml 一次给全片。
   *   必须**先老后新**，否则新视频一条弹幕都取不到（实测 raw=52）。 */
  check(/comment\.bilibili\.com\/\$\{cid\}\.xml/.test(src), '优先走老接口（一次拿全片）')
  const legacyAt = src.indexOf('https://comment.bilibili.com/${cid}.xml')
  const modernAt = src.indexOf('https://api.bilibili.com/x/v1/dm/list.so?oid=${cid}')
  check(legacyAt > 0 && modernAt > 0 && legacyAt < modernAt, '老接口在新接口之前尝试')
  check(/if \(!texts\.length\)/.test(src), '老接口拿不到才退回新接口分段')
}

/* ══════════════════════════════════════════════════════════════════
   ② 弹幕跟画面对得上：只取"这一秒"的
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ② 对得上：播放到第几秒就取第几秒 ──')
{
  const items = M.normalizeDanmakuItems([
    { t: 1.0, text: '开场就是一片海' },
    { t: 10.0, text: '她穿白色衬衫' },
    { t: 10.2, text: '手里举着一个光盘' },
    { t: 20.0, text: '车开过红色的桥' },
  ])
  const state = { items, emitted: new Set() }
  const at10 = M.pickStreamLines(state, 10.05, { max: 3, backSec: 0.6, aheadSec: 0.25 })
  check(at10.length === 2, '第 10 秒只取第 10 秒那两条（不串到第 1 / 20 秒）')
  check(at10.every((x) => x.t >= 9.4 && x.t <= 10.3), '取到的每条都落在时间窗里')
  check(at10.map((x) => x.text).join('|').includes('白色衬衫'), '画面里的具体东西在（白色衬衫）')
  check(at10.map((x) => x.text).join('|').includes('光盘'), '画面里的具体东西在（光盘）')
  const again = M.pickStreamLines(state, 10.05, { max: 3 })
  check(again.length === 0, '同一句不会重复飘（已发过就跳过）')
  state.emitted.clear()
  const re = M.pickStreamLines(state, 10.05, { max: 3 })
  check(re.length === 2, '拖动/重播后允许重新出现（清游标就能再取到）')
  const hole = M.pickStreamLines({ items, emitted: new Set() }, 15.0, { max: 3 })
  check(hole.length === 0, '中间没弹幕的秒数：返回空，绝不编')
  /* ⭐ 发送被拦下时不能丢句：commit:false 只预览，不记"已发"。 */
  const preview = { items, emitted: new Set() }
  const pv = M.pickStreamLines(preview, 10.05, { max: 2, commit: false })
  check(pv.length === 2 && preview.emitted.size === 0, 'commit:false 预览不记已发（被拦下也不丢句）')
}

/* ══════════════════════════════════════════════════════════════════
   ③ 连续不中断：30 秒至少 27 条
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ③ 连续不中断：30 秒 ≥ 27 条 ──')
{
  /* 造一个真实密度的流：600 秒 1200 条（≈2 条/秒），每 5 秒一句"具体画面"。 */
  const raw = []
  for (let i = 0; i < 1200; i++) {
    const t = Math.round((i * 0.5) * 100) / 100
    raw.push({ t, text: i % 10 === 0 ? `第${Math.round(t)}秒画面里有一只猫在跑` : `这一段真好看${i % 7}` })
  }
  const items = M.normalizeDanmakuItems(raw)
  const state = { items, emitted: new Set() }
  let sent = 0
  /* 模拟 120ms 一拍的发送泵跑 30 秒（和 pumpStream 一样：每拍最多 2 条）。 */
  let lastEmit = -1000
  for (let ms = 0; ms <= 30_000; ms += 120) {
    const atSec = ms / 1000
    if (ms - lastEmit < 120) continue
    const lines = M.pickStreamLines(state, atSec, { max: 2, backSec: 0.7, aheadSec: 0.25 })
    if (lines.length) { sent += lines.length; lastEmit = ms }
  }
  check(sent >= 27, `30 秒吐出 ${sent} 条（要求 ≥27）`)
  check(sent <= 90, `没有失控（${sent} 条 ≤ 90）`)
}

/* ══════════════════════════════════════════════════════════════════
   ④ 过滤：骂人 / 剧透 / 纯刷屏 / 打卡 一律不上屏
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ④ 过滤：脏的、空的、剧透的都不要 ──')
{
  const bad = ['哈哈哈', '233333', '666', '打卡', '签到', '第一', '啊这', '唔', '。。。', '？？？', 'https://x.com', '傻逼吧', '凶手是他', '最后他死了', '1', '嗯',
    '858829686新群求加', '交流群：1134833005', 'wanyi896c拉你进群开服送月卡红包不断', '开服送月卡', '公众号关注一下']
  const badIn = bad.filter((x) => M.isUsableDanmaku(x))
  check(badIn.length === 0, '噪音/骂人/剧透全被挡（' + badIn.join('/') + '）')
  const good = ['她穿白色衬衫', '手里举着一个光盘', '车开过红色的桥', '这段配乐好听', '水上飞机贴着海面飞']
  const goodOut = good.filter((x) => !M.isUsableDanmaku(x))
  check(goodOut.length === 0, '正常的画面弹幕都放行（' + goodOut.join('/') + '）')
  const c = M.cleanDanmakuText('  她说：  “走吧”  ')
  check(c === '她说： “走吧”', '压空白不破坏内容')
}

/* ══════════════════════════════════════════════════════════════════
   ⑤ 换片就换流：旧片一条都不许漏到新片
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑤ 换片：新片的弹幕立刻接管，旧片不许漏 ──')
{
  const dir = mkdtempSync(join(tmpdir(), 'pet-stream-'))
  try {
    const calls = []
    const stream = M.createDanmakuStream({
      stateDir: dir,
      log: () => {},
      fetchDanmaku: async (ref) => {
        calls.push(ref)
        if (ref.bvid === 'BV_A') return { ok: true, cid: 1, items: [{ t: 0, text: 'A片的开场画面' }, { t: 1, text: 'A片的第二句' }] }
        return { ok: true, cid: 2, items: [{ t: 0, text: 'B片的海边镜头' }, { t: 1, text: 'B片的第二句' }] }
      },
    })
    const a = await stream.ensure({ id: 'movie-A', bvid: 'BV_A' })
    check(a.ok && a.count === 2, 'A 片流就绪（2 条）')
    stream.activate('movie-A')
    check(stream.linesAt(0, { max: 2 }).length > 0, 'A 片第 0 秒有词')
    const b = await stream.ensure({ id: 'movie-B', bvid: 'BV_B' })
    check(b.ok && b.count === 2, 'B 片流就绪（2 条）')
    stream.activate('movie-B')
    const bl = stream.linesAt(0, { max: 2 })
    check(bl.length > 0 && bl.every((x) => x.text.startsWith('B片')), 'B 片第 0 秒只出 B 片的词（旧片不漏）')
    check(stream.info().id === 'movie-B', '当前流指针指向 B 片')
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }
}

/* ══════════════════════════════════════════════════════════════════
   ⑥ 磁盘缓存：重看 0 网络
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑥ 重看 0 网络（磁盘缓存） ──')
{
  const dir = mkdtempSync(join(tmpdir(), 'pet-stream-cache-'))
  try {
    let calls = 0
    const mk = () => M.createDanmakuStream({
      stateDir: dir,
      log: () => {},
      fetchDanmaku: async () => { calls++; return { ok: true, cid: 9, items: [{ t: 0, text: '画面里有一只橘猫' }, { t: 2, text: '猫在窗台上睡觉' }] } },
    })
    const s1 = mk()
    const r1 = await s1.ensure({ id: 'movie-C', bvid: 'BV_C' })
    check(r1.ok && calls === 1, '第一次取：1 次请求')
    check(existsSync(join(dir, 'danmaku-stream-movie-C.json')), '落盘缓存文件存在')
    const s2 = mk()
    const r2 = await s2.ensure({ id: 'movie-C', bvid: 'BV_C' })
    check(r2.ok && calls === 1 && r2.cached === true, '重看：0 次新请求（读缓存）')
    const j = JSON.parse(readFileSync(join(dir, 'danmaku-stream-movie-C.json'), 'utf8'))
    check(j.schema === M.MOVIE_STREAM_SCHEMA && Array.isArray(j.items) && j.items.length === 2, '缓存结构正确')
    /* 坏文件不许把播放拖死 */
    writeFileSync(join(dir, 'danmaku-stream-movie-C.json'), '{坏的', 'utf8')
    const s3 = mk()
    const r3 = await s3.ensure({ id: 'movie-C', bvid: 'BV_C' })
    check(r3.ok && calls === 2, '缓存坏了会重新取（不会崩）')
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }
}

/* ══════════════════════════════════════════════════════════════════
   ⑦ 播放路径不许有网络/模型调用（源码闸）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑦ 播放路径纯同步：不许 await / fetch / 模型 ──')
{
  const src = readFileSync(join(root, 'lib', 'pet-movie-stream.mjs'), 'utf8')
  const pickStart = src.indexOf('export function pickStreamLines')
  const pickEnd = src.indexOf('/* ──────────────────────────────────────────────────────────────', pickStart)
  const pickBlock = src.slice(pickStart, pickEnd > pickStart ? pickEnd : pickStart + 3000)
  check(!/await |fetch\(|askModel|deps\.fetch/.test(pickBlock), 'pickStreamLines 里没有 await/fetch/模型')
  const hub = readFileSync(join(root, 'lib', 'pet-movie.mjs'), 'utf8')
  /* 2026-11-26：pumpStream 现在接一个可选的时钟快照参数（pumpPerformance 采样一次，
   * 所有源共用，避免同一拍读两次播放头导致窗口判定与实际发送错位）。 */
  check(/const pumpStream = \(clockArg = null\) => \{/.test(hub), 'hub 有 pumpStream')
  check(/pumpPerformanceQueue\(atSec, \{ paused: false \}\)/.test(hub), '主库弹幕银行优先于真实弹幕流')
  check(/if \(!text\) \{/.test(hub), '观众原话永不直接上屏（没改写就挂起/跳过）')
  /* 2026-11-26：窗口从 1.2s/4 条放宽到 3s/8 条 —— 1.7 秒窗口里真实弹幕常常只有
   * 1–2 条可用，候选池太小，8 路改写再快也喂不满 3–4 条/秒（真机实测只有 1.35）。 */
  check(/max: 8, backSec: 3, aheadSec: 1/.test(hub), '真实弹幕领取窗放宽到 3 秒、8 条候选')
  check(/const pending = Array\.isArray\(S\.stream\.pending\)/.test(hub), '小鱼化未就绪的真实弹幕有 pending 缓冲')
  check(/pending\.push\(\{ ln: cand\.ln, at: t \}\)/.test(hub), '没改写先挂起，不直接吞掉')
  check(/Math\.abs\(atSec - lastSec\) > 8/.test(hub), '拖动/跳转只移动指针，不重建流')
  check(/S\.switchSuspect = \{ at: now\(\), reason/.test(hub), '播放器时长/进度变化 = 换片快检信号')
  check(/const handleSwitchSuspect = async/.test(hub), '换片只重认、不重跑建库流水线')
}

/* ══════════════════════════════════════════════════════════════════
   结果
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
