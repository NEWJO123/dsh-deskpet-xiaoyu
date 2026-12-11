/**
 * tools/pet-danmaku-bank-repair-test.mjs
 * ============================================================================
 * 弹幕库补全回归（2026-11-22）：
 *   真机证据：220 拍只生成 143 拍，status 却是 ready，77 拍有 facts 永远没词。
 *
 * 锁死三件事：
 *   ① 第一轮有拍失败 ⇒ 自动补漏轮必须补上，最终 ready 且 beatsDone == beatsTotal；
 *   ② 永远失败的拍 ⇒ status=partial、state.bank.ready=false，绝不假 ready；
 *   ③ 从 partial 再建一次 ⇒ 能续建，不重跑已完成的拍。
 *
 * 用法：node tools/pet-danmaku-bank-repair-test.mjs
 */
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMovieHub } from '../lib/pet-movie.mjs'

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) } else { fail++; console.log('  ❌ ' + label) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const FAKE_ANCHORS = ['红灯笼', '青石板', '木门', '石桥', '流水', '小船', '木桌', '竹篮', '窗花', '门环', '屋檐', '瓦片']
const FAKE_NOTE = '画面里有' + FAKE_ANCHORS.join('、')

const fakeMedia = {
  probeMedia: async () => ({ ok: true, durationSec: 60, title: '弹幕库补全测试片', year: '', genre: [], hasAudio: false, hasSubs: false, chapters: [] }),
  detectCuts: async () => ({ ok: true, cuts: [3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57] }),
  sampleFrames: async () => ({ ok: true, frames: [{ t: 0, luma: 120 }] }),
  audioEnvelope: async () => ({ ok: true, windows: [] }),
  contactSheetPlan: () => ({ ok: true, sheets: [{ i: 0, count: 1, startSec: 0 }], cols: 5, rows: 5, everySec: 10, frames: 1, perSheet: 25 }),
  contactSheet: async () => ({ ok: true, bytes: Buffer.from([1]), times: [0] }),
  extractFrame: async () => ({ ok: true, bytes: Buffer.from([1]) }),
  decodeSpriteLuma: async () => ({ ok: true, samples: [{ luma: 100, dark: 0, flat: 0 }] }),
}

async function makeHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'dp-bank-repair-'))
  let failAlways = new Set()
  let failCounts = new Map()
  let lowLineCount = 0
  let calls = 0
  const askModel = async ({ text }) => {
    calls++
    const ids = [...String(text || '').matchAll(/#(beat-[^\s｜]+)/g)].map((m) => m[1])
    if (!ids.length) return { say: '{"beats":[]}' }
    const shouldFail = ids.some((id) => failAlways.has(id) || Number(failCounts.get(id) || 0) > 0)
    if (shouldFail) {
      for (const id of ids) {
        if (failAlways.has(id)) continue
        const n = Number(failCounts.get(id) || 0)
        if (n > 0) failCounts.set(id, n - 1)
      }
      return { say: '' }
    }
    const lineCount = lowLineCount > 0 ? lowLineCount : 12
    const beats = ids.map((id, bi) => ({
      id,
      lines: Array.from({ length: lineCount }, (_, i) => `${FAKE_ANCHORS[(bi * 12 + i) % FAKE_ANCHORS.length]}第${i + 1}句`),
    }))
    return { say: JSON.stringify({ beats, tone: 'soft', intensity: 0.5, confidence: 0.8 }) }
  }
  const hub = createMovieHub({
    stateDir: dir, media: fakeMedia,
    sceneResolver: { resolve: () => ({ kind: 'video' }) },
    persona: () => ({ name: '小鱼', personaId: 'infp', chat_style: '软软的', chattiness: 0.8, curiosity: 0.7, caution: 0.3, desc: '桌角的小鱼' }),
    personaBrief: () => '小鱼',
    getLlm: () => ({ stream: async function* () { } }),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    askModel,
    queueDm: () => true,
  })
  const id = hub.create('弹幕库补全测试片').profile.id
  hub.setFile(id, '\\movies\\bank-repair-test.mkv')
  await hub.startIndex({ id })
  for (let i = 0; i < 300 && hub._S.job; i++) await sleep(5)
  const idx = hub.indexOf(id)
  for (const s of idx.segments) { s.label = '红灯笼场景'; s.note = FAKE_NOTE }
  const idxPath = join(dir, `movie-index-${id}.json`)
  if (existsSync(idxPath)) writeFileSync(idxPath, JSON.stringify(idx), 'utf8')
  hub._S.indexCache = { id: '', mtime: 0, data: null }
  hub._S.performance.knowledgeKey = ''
  const knowledge = hub.state().knowledge
  const beatIds = (knowledge.beats || []).map((b) => String(b.id))
  return {
    dir, hub, id, beatIds,
    setFailAlways(ids) { failAlways = new Set(ids) },
    setFailCounts(pairs) { failCounts = new Map(pairs) },
    setLowLines(n) { lowLineCount = Number(n) || 0 },
    clearFailures() { failAlways = new Set(); failCounts = new Map() },
    get calls() { return calls },
  }
}

const waitJob = async (hub) => {
  for (let i = 0; i < 1200 && hub._S.bank.job; i++) await sleep(10)
}

const readBank = (h) => {
  const p = join(h.dir, `danmaku-bank-${h.id}.json`)
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null
}

console.log('弹幕库补全（缺拍不许假 ready）')
try {
  const h = await makeHarness()
  try {
    check(h.beatIds.length >= 10, `测试片知识拍数正常（${h.beatIds.length} 拍）`)

    /* ① 前三拍主轮失败，补漏轮必须补上 */
    const repairIds = h.beatIds.slice(0, 3)
    h.setFailCounts(repairIds.map((id) => [id, 2]))
    const r1 = h.hub.startBankBuild({ id: h.id })
    check(r1.ok && (r1.started || r1.cached), '第一次建库启动')
    await waitJob(h.hub)
    const bank1 = readBank(h)
    check(bank1 && bank1.status === 'ready', `补漏后状态 ready（${bank1?.status}）`)
    check(bank1?.stats?.beatsDone === bank1?.stats?.beatsTotal, `beatsDone == beatsTotal（${bank1?.stats?.beatsDone}/${bank1?.stats?.beatsTotal}）`)
    check(Number(bank1?.stats?.missing || 0) === 0, `没有缺拍（missing=${bank1?.stats?.missing}）`)
    check(repairIds.every((id) => (bank1?.beats || []).some((b) => String(b.id) === id && b.lines?.length >= 9)), '前三拍都被补回来了')

    /* ② 永远失败的拍必须 partial，不能假 ready */
    const badIds = h.beatIds.slice(3, 5)
    h.clearFailures()
    h.setFailAlways(badIds)
    rmSync(join(h.dir, `danmaku-bank-${h.id}.json`), { force: true })
    h.hub._S.bank.loaded = null
    const r2 = h.hub.startBankBuild({ id: h.id })
    check(r2.ok && (r2.started || r2.cached), '第二次建库启动（模拟永远失败）')
    await waitJob(h.hub)
    const bank2 = readBank(h)
    check(bank2?.status === 'partial', `永远失败时状态 partial（${bank2?.status}）`)
    check(Number(bank2?.stats?.missing || 0) >= 2, `missing 至少 2（${bank2?.stats?.missing}）`)
    check(Number(bank2?.stats?.beatsDone || 0) < Number(bank2?.stats?.beatsTotal || 0), 'beatsDone < beatsTotal，不假报完成')
    const st2 = h.hub.state().bank
    check(st2.ready === false && st2.missing >= 2, `state.bank 也如实报缺（ready=${st2.ready}, missing=${st2.missing}）`)

    /* ③ 故障解除后从 partial 续建，不重跑已完成拍 */
    h.clearFailures()
    const r3 = h.hub.startBankBuild({ id: h.id })
    check(r3.ok && (r3.started || r3.cached), '第三次建库启动（续建）')
    await waitJob(h.hub)
    const bank3 = readBank(h)
    check(bank3?.status === 'ready', `续建后状态 ready（${bank3?.status}）`)
    check(bank3?.stats?.beatsDone === bank3?.stats?.beatsTotal && Number(bank3?.stats?.missing || 0) === 0, '续建后全拍齐全')
    check(h.calls > 0, '确实调用了模型')
  } finally {
    try { rmSync(h.dir, { recursive: true, force: true }) } catch { }
  }
} catch (e) {
  console.log('  ❌ 异常：' + String(e?.stack || e))
  fail++
}

/* ④ 有词但句数不够：不能算 ready（防止“1~8 句也算完成”把密度拉稀）。 */
try {
  const h2 = await makeHarness()
  try {
    h2.setLowLines(2)
    const r = h2.hub.startBankBuild({ id: h2.id })
    check(r.ok && (r.started || r.cached), '低句数建库启动')
    await waitJob(h2.hub)
    const bank = readBank(h2)
    const st = h2.hub.state().bank
    check(bank?.status === 'partial', `低句数库状态 partial（${bank?.status}）`)
    check(Number(bank?.stats?.qualityMissing || 0) > 0 && Number(bank?.stats?.beatsDone || 0) < Number(bank?.stats?.beatsTotal || 0), 'qualityMissing 如实记录')
    check(st.ready === false && Number(st.qualityMissing || 0) > 0, `state.bank 不假报 ready（ready=${st.ready}, qualityMissing=${st.qualityMissing}）`)
  } finally {
    try { rmSync(h2.dir, { recursive: true, force: true }) } catch { }
  }
} catch (e) {
  console.log('  ❌ 低句数测试异常：' + String(e?.stack || e))
  fail++
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
