// tools/pet-danmaku-bank-test.mjs
// 弹幕库（danmaku-bank）验收：
//   ① 索引就绪后能把整场台词按批预生成并落盘；
//   ② 播放时直接按时间轴从库里取，0 模型调用、首条不等待；
//   ③ 重复建库走断点缓存，不重复烧 token；
//   ④ 节奏是"一条一条"（dueSec 均匀分布），不是整批同一秒倒出来。
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMovieHub } from '../lib/pet-movie.mjs'

const DIR = mkdtempSync(join(tmpdir(), 'dp-danmaku-bank-'))
const results = []
const check = (ok, label) => { results.push({ ok: Boolean(ok), label }); console.log((ok ? '  ✅ ' : '  ❌ ') + label) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const persona = {
  name: '小鱼', personaId: 'infp', chat_style: '软软的', chattiness: 0.8, curiosity: 0.7, caution: 0.3,
  hobbies: ['看片'], focus: '陪着主人', desc: '桌角的小鱼',
}
let askCalls = 0
/* 画面锚点池：每句用一个不同的具体名词 ⇒ 都能回指画面，又彼此不像。 */
const FAKE_ANCHORS = ['红灯笼', '青石板', '木门', '石桥', '流水', '小船', '木桌', '竹篮', '窗花', '门环', '屋檐', '瓦片']
const FAKE_NOTE = '画面里有' + FAKE_ANCHORS.join('、')
const fakeAsk = async ({ text }) => {
  askCalls++
  /* 从 prompt 里抽出本批的 beat id（带 #）。每个 id 给 12 句。 */
  const ids = [...String(text || '').matchAll(/#(beat-[^\s｜]+)/g)].map((m) => m[1])
  if (!ids.length) return { say: '{"lines":["嗯？"]}' }
  const beats = ids.map((id, bi) => ({
    id,
    /* 🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」
     *   ⇒ 新策略：只有能回指画面具体内容的句子才留下。
     *     这里让每句都带上不同的画面锚点（模拟"读懂画面后说的话"），
     *     同时也避免句子之间过于相似被去重闸砍掉。 */
    lines: Array.from({ length: 12 }, (_, i) => `${FAKE_ANCHORS[(bi * 12 + i) % FAKE_ANCHORS.length]}第${i + 1}句`),
  }))
  return { say: JSON.stringify({ beats, tone: 'soft', intensity: 0.5, confidence: 0.8 }) }
}

const fakeMedia = {
  probeMedia: async () => ({ ok: true, durationSec: 60, title: '弹幕库测试片', year: '', genre: [], hasAudio: false, hasSubs: false, chapters: [] }),
  detectCuts: async () => ({ ok: true, cuts: [3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57] }),
  sampleFrames: async () => ({ ok: true, frames: [{ t: 0, luma: 120 }] }),
  audioEnvelope: async () => ({ ok: true, windows: [] }),
  contactSheetPlan: () => ({ ok: true, sheets: [{ i: 0, count: 1, startSec: 0 }], cols: 5, rows: 5, everySec: 10, frames: 1, perSheet: 25 }),
  contactSheet: async () => ({ ok: true, bytes: Buffer.from([1]), times: [0] }),
  extractFrame: async () => ({ ok: true, bytes: Buffer.from([1]) }),
  decodeSpriteLuma: async () => ({ ok: true, samples: [{ luma: 100, dark: 0, flat: 0 }] }),
}

const hub = createMovieHub({
  stateDir: DIR, media: fakeMedia,
  sceneResolver: { resolve: () => ({ kind: 'video' }) },
  persona: () => persona,
  personaBrief: () => '小鱼',
  getLlm: () => ({ stream: async function* () { } }),
  routeOf: () => ({ provider: 'fake', model: 'fake' }),
  askModel: fakeAsk,
  queueDm: () => true,
})

console.log('弹幕库（danmaku-bank）')
try {
  const id = hub.create('弹幕库测试片').profile.id
  hub.setFile(id, '\\movies\\bank-test.mkv')
  await hub.startIndex({ id })
  for (let i = 0; i < 200 && hub._S.job; i++) await sleep(5)
  check(!hub._S.job, '建索引完成')
  const idx = hub.indexOf(id)
  check(Boolean(idx && idx.segments && idx.segments.length), '索引有段落')
  /* 🔴 2026-11-22 新策略：只给**有画面依据**的拍生成台词（没依据就安静）。
   *   这个测试用的是假 media、不做标注 ⇒ 这里手动给索引补上画面事实，
   *   否则整片没有依据 —— 按新规则本来就该安静，那样就测不到弹幕库本身了。 */
  {
    for (const s of idx.segments) { s.label = '红灯笼场景'; s.note = FAKE_NOTE }
    const idxPath = join(DIR, `movie-index-${id}.json`)
    if (existsSync(idxPath)) writeFileSync(idxPath, JSON.stringify(idx), 'utf8')
    hub._S.indexCache = { id: '', mtime: 0, data: null }
    hub._S.performance.knowledgeKey = ''
  }

  const r = hub.startBankBuild({ id })
  check(r.ok && (r.started || r.cached), '弹幕库开始生成')
  for (let i = 0; i < 600 && hub._S.bank.job; i++) await sleep(10)
  check(!hub._S.bank.job, '弹幕库生成结束（后台任务已收口）')

  const bankPath = join(DIR, `danmaku-bank-${id}.json`)
  check(existsSync(bankPath), '弹幕库文件已落盘')
  const bank = JSON.parse(readFileSync(bankPath, 'utf8'))
  const lines = (bank.beats || []).reduce((n, b) => n + (Array.isArray(b.lines) ? b.lines.length : 0), 0)
  check(bank.status === 'ready' && bank.beats.length > 0 && lines > 0, `库状态 ready（${bank.beats.length} 拍 / ${lines} 条）`)
  check(bank.beats.every((b) => Array.isArray(b.lines) && b.lines.length > 0), '每拍都有台词')

  /* 播放：直接从库里取。 */
  hub.setSetting('liveOn', true)
  for (let i = 0; i < 100 && hub._S.sheetJob; i++) await sleep(5)
  hub._S.performance.queue = []
  hub._S.performance.generatedUntil = 0
  hub._S.performance.blockedUntil = 0
  const callsBefore = askCalls
  /* 新版本建库时会边建边回灌；测试要模拟“播放队列为空”，
   * 同时清掉已拉取标记，否则会把上一轮自动回灌的条目误认为这次应该重复拉。 */
  hub._S.performance.bankPulled = new Set()
  hub._S.performance.bankEpoch = Number(hub._S.performance.epoch || 0)
  const tick = hub.performanceTick(0, { paused: false })
  check(tick && tick.active === true, '播放拍正常')
  check(hub._S.performance.queue.length > 0, `从库里补进队列（${hub._S.performance.queue.length} 条）`)
  const fromBank = hub._S.performance.queue.filter((x) => x && x.fromBank)
  check(fromBank.length > 0, '队列条目标记 fromBank')
  check(askCalls === callsBefore, '播放取库不调用模型（0 token）')
  const dues = fromBank.map((x) => Number(x.dueSec)).filter(Number.isFinite).sort((a, b) => a - b)
  check(dues.length > 2 && dues[0] <= 3.5, `首条 dueSec 在开头（${dues[0]?.toFixed(2)}s）`)
  const gaps = dues.slice(1).map((v, i) => v - dues[i])
  check(gaps.length > 2 && gaps.filter((g) => g > 0 && g < 0.5).length >= Math.floor(gaps.length * 0.8), '台词按时间轴均匀分布（不是同一秒齐发）')

  /* 断点缓存：再建一次不该再调模型。 */
  const callsBefore2 = askCalls
  const again = hub.startBankBuild({ id })
  check(again.ok && again.cached === true, '第二次建库命中缓存')
  check(askCalls === callsBefore2, '命中缓存不调模型')

  const st = hub.state()
  check(st.bank && st.bank.ready === true && st.bank.beats > 0, 'state 暴露弹幕库状态')
  check(Number(st.bank.qualityMissing || 0) === 0, `state 的 qualityMissing 为 0（实际 ${st.bank.qualityMissing}）`)
} catch (e) {
  console.log('  ❌ 异常：' + String(e && e.stack || e))
  results.push({ ok: false, label: '异常' })
} finally {
  try { rmSync(DIR, { recursive: true, force: true }) } catch { }
}

const passed = results.filter((r) => r.ok).length
console.log(`\n结果：${passed} 通过 / ${results.length - passed} 失败`)
if (passed !== results.length) process.exit(1)
