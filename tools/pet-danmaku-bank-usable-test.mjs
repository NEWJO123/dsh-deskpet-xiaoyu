/**
 * tools/pet-danmaku-bank-usable-test.mjs
 * ============================================================================
 * 2026-11-23 弹幕库质量层回归：
 *   ① 10% 短拍不够最低句数，但每一拍都有词 ⇒ status=usable，播放不阻塞；
 *   ② usable 不是假 ready：qualityMissing 如实显示，state.bank.playable=true；
 *   ③ 只有真实观众弹幕、没有视觉 label 的拍，也要能进库（audience 放行）。
 *
 * 用法：node tools/pet-danmaku-bank-usable-test.mjs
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
  probeMedia: async () => ({ ok: true, durationSec: 60, title: '弹幕库质量层测试片', year: '', genre: [], hasAudio: false, hasSubs: false, chapters: [] }),
  detectCuts: async () => ({ ok: true, cuts: [3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57] }),
  sampleFrames: async () => ({ ok: true, frames: [{ t: 0, luma: 120 }] }),
  audioEnvelope: async () => ({ ok: true, windows: [] }),
  contactSheetPlan: () => ({ ok: true, sheets: [{ i: 0, count: 1, startSec: 0 }], cols: 5, rows: 5, everySec: 10, frames: 1, perSheet: 25 }),
  contactSheet: async () => ({ ok: true, bytes: Buffer.from([1]), times: [0] }),
  extractFrame: async () => ({ ok: true, bytes: Buffer.from([1]) }),
  decodeSpriteLuma: async () => ({ ok: true, samples: [{ luma: 100, dark: 0, flat: 0 }] }),
}

async function makeHarness(opt = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dp-bank-usable-'))
  let calls = 0
  const lowIds = new Set(opt.lowIds || [])
  const askModel = async ({ text }) => {
    calls++
    const ids = [...String(text || '').matchAll(/#(beat-[^\s｜]+)/g)].map((m) => m[1])
    if (!ids.length) return { say: '{"beats":[]}' }
    const beats = ids.map((id, bi) => {
      const count = lowIds.has(id) ? 2 : 12
      return {
        id,
        lines: Array.from({ length: count }, (_, i) => `${FAKE_ANCHORS[(bi * 12 + i) % FAKE_ANCHORS.length]}第${i + 1}句`),
      }
    })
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
  const id = hub.create('弹幕库质量层测试片').profile.id
  hub.setFile(id, '\\movies\\bank-usable-test.mkv')
  await hub.startIndex({ id })
  for (let i = 0; i < 300 && hub._S.job; i++) await sleep(5)
  const idx = hub.indexOf(id)
  for (const s of idx.segments) {
    s.label = opt.withLabels ? '红灯笼场景' : ''
    s.note = opt.withLabels ? FAKE_NOTE : ''
    s.evidence = ''
  }
  idx.audience = idx.segments.map((s, i) => ({ t: Number(s.t0) + 0.2, text: FAKE_ANCHORS[i % FAKE_ANCHORS.length] }))
  const idxPath = join(dir, `movie-index-${id}.json`)
  if (existsSync(idxPath)) writeFileSync(idxPath, JSON.stringify(idx), 'utf8')
  hub._S.indexCache = { id: '', mtime: 0, data: null }
  hub._S.performance.knowledgeKey = ''
  const knowledge = hub.state().knowledge
  const beatIds = (knowledge.beats || []).map((b) => String(b.id))
  return { dir, hub, id, beatIds, lowIds, get calls() { return calls } }
}

const waitJob = async (hub) => {
  for (let i = 0; i < 1200 && hub._S.bank.job; i++) await sleep(10)
}
const readBank = (h) => {
  const p = join(h.dir, `danmaku-bank-${h.id}.json`)
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null
}

console.log('弹幕库质量层（usable / audience-only）')
try {
  const h = await makeHarness({ lowIds: [] })
  try {
    /* 第一轮先证明 audience-only 拍能进库：全片没有 label/note，只有真实弹幕。 */
    check(h.beatIds.length >= 10, `测试片知识拍数正常（${h.beatIds.length} 拍）`)
    check((h.hub.state().knowledge.beats || []).every((b) => (b.audience || []).length > 0), '每拍都有真实观众线索')
    const r = h.hub.startBankBuild({ id: h.id })
    check(r.ok && (r.started || r.cached), 'audience-only 建库启动')
    await waitJob(h.hub)
    const bank = readBank(h)
    check(bank && ['ready', 'usable', 'partial'].includes(bank.status), `audience-only 库落盘（${bank?.status}）`)
    check((bank?.beats || []).length === h.beatIds.length, `每拍都进库（${bank?.beats?.length}/${h.beatIds.length}）`)
    check((bank?.beats || []).every((b) => Array.isArray(b.lines) && b.lines.length > 0), '每拍都有台词，不靠空词')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
} catch (e) {
  console.log('  ❌ 异常：' + String(e?.stack || e))
  fail++
}

try {
  const h = await makeHarness({ lowIds: [], withLabels: true })
  try {
    /* 第二轮：有画面事实，前 2 拍只有 2 句，其余 12 句 ⇒ 90% 达标、每拍有词 ⇒ usable。 */
    h.lowIds.add(h.beatIds[0])
    h.lowIds.add(h.beatIds[1])
    const r = h.hub.startBankBuild({ id: h.id })
    check(r.ok && (r.started || r.cached), 'usable 建库启动')
    await waitJob(h.hub)
    const bank = readBank(h)
    const st = h.hub.state().bank
    check(bank?.status === 'usable', `90% 达标且每拍有词 ⇒ usable（${bank?.status}）`)
    check(Number(bank?.stats?.qualityMissing || 0) === 2, `qualityMissing 如实为 2（${bank?.stats?.qualityMissing}）`)
    check(st.playable === true && st.ready === false, `state 可播但不是假 ready（playable=${st.playable}, ready=${st.ready}）`)
    check(st.qualityTier === 'usable' && st.usable === true, `state 暴露 usable（tier=${st.qualityTier}）`)
    check(h.calls > 0, '确实调用过模型')
  } finally { try { rmSync(h.dir, { recursive: true, force: true }) } catch { } }
} catch (e) {
  console.log('  ❌ 异常：' + String(e?.stack || e))
  fail++
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
