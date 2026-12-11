/**
 * tools/pet-newvideo-danmaku-test.mjs
 * ============================================================================
 * 主人：「我在b站看了30秒没有弹幕我才回来跟你说话的，
 *   你处理新视频跟弹幕的速度是不是太慢了？你尽量自己实测通过再来」
 *
 * 这个测试锁死三件事（都是 2026-11-20 实测复现出来的真因）：
 *
 * ① **新视频第一屏必须有弹幕**（不依赖预生成的台词库）
 *    实测复现：新视频（索引已建好、台词库还没建）前 60 秒
 *      模型调用 83 次、queue 恒为 0、sent = 0 —— 一条都没有。
 *
 * ② **弹幕过滤不能把模型正常写的短评整批丢掉**
 *    真因：`normal` 档的锚点规则要求"台词必须提到画面里的具体东西"，
 *    只有 ≤5 字的纯反应句能豁免 ⇒ 真实弹幕 6-12 字的占 69%，全被丢掉。
 *
 * ③ **建库要从"当前播放位置"开始，不是死从第 0 秒**
 *    真因：`warmPerformance` 写死 `focusSec: 0` ⇒ 库永远从片头建，
 *    你在 30 分处看新片，库还在建开头 ⇒ 前 30 秒没词。
 *
 * 用法：node tools/pet-newvideo-danmaku-test.mjs
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)
const P = await import(pathToFileURL(join(root, 'lib', 'pet-movie-performance.mjs')).href)
const IDX = await import(pathToFileURL(join(root, 'lib', 'pet-movie-index.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

/* ══════════════════════════════════════════════════════════════════
   ① 锚点规则：正常短评必须活下来，画面描述/读心/脏颜色必须挡住
   ══════════════════════════════════════════════════════════════════ */
console.log('── ① 锚点规则（normal 档） ──')
{
  const beat = {
    id: 'beat-0-0', t0: 0, t1: 3, kind: 'dark',
    label: '角色创建界面', note: '右侧选项列表', evidence: '深色背景预览',
    anchors: [], verified: true,
  }
  const fp = P.buildFactPack(beat)

  /* 🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」「跟画面压根没关系」
   *   ⇒ 新策略：**只有能回指画面具体内容的句子才留**；空词一律丢。
   *     宁可安静，也不拿「诶，开始了」「我看到了」这种凑数。 */
  const grounded = ['右边选项列表好长', '底下那个确认按钮好显眼', '深色背景预览里能看到选项']
  const kept = P.filterPerformanceLines(grounded, { beat, factPack: fp, recentLines: [], max: 60, density: 'normal' })
  check(kept.length >= 2, `能回指画面内容的短评会通过（${kept.length}/${grounded.length} 句）`)
  const filler = ['诶，开始了', '我看到了', '啊这', '唔', '好家伙', '等一下']
  const keptFiller = P.filterPerformanceLines(filler, { beat, factPack: fp, recentLines: [], max: 60, density: 'normal' })
  check(keptFiller.length === 0, `纯空词全部丢掉（留下 ${keptFiller.length} 句）`)

  /* 这些是空话/描述/读心 —— 必须挡住 */
  const junk = ['测试弹幕一二三', '白乎乎的赛车画面', '她心里很难过']
  const keptJunk = P.filterPerformanceLines(junk, { beat, factPack: fp, recentLines: [], max: 60, density: 'normal' })
  check(!keptJunk.includes('测试弹幕一二三'), '纯空话（无锚点、无人称）被丢掉')
  check(!keptJunk.includes('白乎乎的赛车画面'), '画面描述但锚点对不上 → 被丢掉')
  check(!keptJunk.includes('她心里很难过'), '读心句被丢掉')

  /* 事实闸不能因为放宽锚点而失效 */
  const door = {
    id: 'beat-door', t0: 27, t1: 31, kind: 'normal',
    label: '红木大门', note: '白色外袍', evidence: '红木大门前，白色外袍',
    anchors: ['红木大门', '白色外袍', '收势', '转身'], verified: true,
  }
  const doorFp = P.buildFactPack(door)
  const dl = P.filterPerformanceLines(
    ['红衣衬托着红门', '这个女子在门前转身', '这是UP主本人', '她心里很难过', '我居然看呆了', '她收势那一下，我跟着松了口气。'],
    { beat: door, factPack: doorFp, recentLines: [], max: 8 },
  )
  check(!dl.some((x) => /红衣|女子|UP主|很难过/.test(x)), '脏颜色/旁白/身份/读心全被丢弃')
  check(!dl.includes('我居然看呆了'), '纯反应空词不再保留（主人：别拿预设词敷衍）')
}

/* ══════════════════════════════════════════════════════════════════
   ② 新视频第一屏：没有台词库也必须在几秒内出弹幕
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ② 新视频第一屏（无台词库） ──')
{
  const tmp = mkdtempSync(join(tmpdir(), 'pet-nv-'))
  let asked = 0
  const sent = []
  const hub = M.createMovieHub({
    stateDir: tmp,
    sceneResolver: { resolve: () => ({ kind: 'video' }) },
    persona: () => ({ name: 'ENTP · 毒舌本鱼', chat_style: '毒舌' }),
    personaBrief: () => 'ENTP',
    getLlm: () => ({ stream: async function* () { } }),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    askModel: async ({ text }) => {
      asked++
      const ids = Array.from(String(text || '').matchAll(/#(beat-[0-9a-zA-Z-]+)/g)).map((m) => m[1])
      /* 按真实协议应答：多拍走批量格式，单拍走单拍格式 */
      if (ids.length > 1) {
        return {
          say: JSON.stringify({
            /* 🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」
             *   ⇒ 新策略要求每句都回指画面内容，这条测试的假模型也跟着改成
             *     "读懂了画面才说的话"（以前回的是「诶，开始了」这种空词）。 */
            beats: ids.map((id) => ({ id, lines: ['画面里有人站着', '人物在动，看得清', '这人一直没动'] })),
            tone: 'normal', intensity: 0.5, confidence: 0.8,
          }),
        }
      }
      return {
        say: JSON.stringify({
          lines: ['画面里有人站着', '人物在动，看得清'],
          tone: 'normal', intensity: 0.5, confidence: 0.8,
        }),
      }
    },
    browserBridge: { probe: async () => ({ ok: true, url: 'https://www.bilibili.com/video/BVnew', currentTime: 0, duration: 600, paused: false, at: Date.now() }) },
    queueDm: (text) => { sent.push(text) },
  })

  const pid = hub.create('新视频测试').profile.id

  /* 手工造一个索引（不跑真抽帧），模拟"新视频刚认出来、索引已建好" */
  const segs = []
  for (let i = 0; i < 40; i++) {
    segs.push({ i, t0: i * 3, t1: (i + 1) * 3, kind: i % 4 === 0 ? 'dark' : 'normal', label: `画面${i}`, note: '人物在动', evidence: '画面里有人' })
  }
  const idx = IDX.buildSnapshotIndex({
    meta: { title: '新视频测试', durationSec: 120, source: 'bilibili' },
    samples: [], provider: 'bilibili', chapters: [], builtAt: Date.now(),
  })
  idx.segments = segs
  idx.counts = { ...(idx.counts || {}), segments: segs.length }
  writeFileSync(join(tmp, `movie-index-${pid}.json`), JSON.stringify(idx), 'utf8')

  hub._S.indexCache = { id: '', mtime: 0, data: null }
  hub.select(pid)
  hub.setSetting('autoDetect', false)
  hub.setSetting('liveOn', true)
  hub.setSetting('performanceOn', true)
  hub.setSetting('smartOn', true)
  hub._S.lastWindow = { title: '新视频测试_哔哩哔哩_bilibili', proc: 'msedge', at: Date.now() }

  const k = hub.state().knowledge
  check(Boolean(k && k.count > 0), `新视频也能建出 beat（count=${k ? k.count : 0}）`)

  /* ⛔ 关键：**不建台词库**（不调 startBankBuild），模拟真实新视频 */
  let firstAt = null
  for (let sec = 0; sec <= 20 && firstAt === null; sec++) {
    hub._S.bridge = { ok: true, currentTime: sec, duration: 120, paused: false, at: Date.now() }
    try { await hub.smartTick() } catch { }
    await new Promise((r) => setTimeout(r, 200))
    if (sent.length) firstAt = sec
  }
  check(firstAt !== null, `新视频第一屏有弹幕（${firstAt === null ? '一条都没有 ❌' : '第 ' + firstAt + ' 秒就出来了 ✅'}）`)
  check(sent.length > 0, `确实发出了弹幕（${sent.length} 条）`)
  check(asked > 0, `确实问了模型（${asked} 次）`)

  /* 队列不能一直空着 —— 之前真因就是"解析成功但被过滤器丢光" */
  const pf = hub._S.performance
  check(pf.generated > 0 || pf.queue.length > 0, `台词进了队列/已生成（generated=${pf.generated} queue=${pf.queue.length}）`)
  check(!String(pf.lastFiltered || '').includes('已丢弃') || pf.generated > 0, '过滤器没有把整批台词丢光')

  rmSync(tmp, { recursive: true, force: true })
}

/* ══════════════════════════════════════════════════════════════════
   ③ 建库焦点：要从"当前播放位置"起，不是死从 0 秒
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ③ 建库焦点 ──')
{
  const src = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-movie.mjs'), 'utf8')
  /* warmPerformance 里不能再写死 focusSec: 0 */
  const warmAt = src.indexOf('function warmPerformance')
  const warm = src.slice(warmAt, warmAt + 12000)
  check(!/startBankBuild\(\{[^}]*focusSec:\s*0\b/.test(warm), 'warmPerformance 不再写死 focusSec: 0')
  check(/focusSec:\s*focus/.test(warm), 'warmPerformance 传的是当前播放位置')
  /* 位置读取要兜住异常 */
  check(/position\(\)[\s\S]{0,120}catch/.test(warm), '取播放位置有异常兜底')
}

/* ══════════════════════════════════════════════════════════════════
   ④ 不许有"直接 return 把整条路堵死"的老写法
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ④ 没标注时不能再直接 return ──')
{
  const src = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-movie.mjs'), 'utf8')
  const at = src.indexOf('maybeJitBeat(current, atSec)')
  check(at > 0, '找到 JIT 补课那段')
  if (at > 0) {
    /* 那段之后 400 字符内不能有 "return {" 把表演层挡掉 */
    const after = src.slice(at, at + 400)
    check(!/return\s*\{[^}]*jit:\s*true/.test(after), '补课之后不再直接 return（继续走实时生成）')
  }
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
