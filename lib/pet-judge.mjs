// lib/pet-judge.mjs —— ESTJ「法官小鱼」的专项内容理解
// ============================================================================
// 只在人格 = ESTJ、court.enabled、场景是视频/游戏、并且「看屏幕」打开时工作。
// 复用 lib/pet-vision.mjs 的 look({mode:'judge'})：不自己截第二遍图、不绕过预算。
//
// 输出是娱乐化的「本鱼法庭」，不是现实法律意见；没有证据就退庭。
//
// ⭐ 2026-11-15 主人：「做下小鱼法官的内容」——判词从一句固定模板升级成有内容的
//   「开庭记录」：案号连续、罪状带事实、量刑按条数/严重度分档、累犯加罚、
//   三套判词模板轮换（不再每次都同一句），并落一份法庭卷宗（最近 12 庭）。
//   仍然守住老规矩：≤96 字进气泡、不冒充真实法律、证据不足退庭。
// ============================================================================
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DEFAULT_COOLDOWN_MS = 180_000
const CASE_LOG_MAX = 12
const REPEAT_WINDOW = 5      // 最近几庭里出现过同名罪状 ⇒ 算累犯
const LINE_MAX = 118

function clip(s, n = 46) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function normName(s) {
  return String(s || '').replace(/[\s，。,.!?！？：:；;、"'“”‘’（）()「」]/g, '').toLowerCase()
}

/** 量刑阶梯：按罪状条数 + 严重度 + 累犯 三件事决定。
 *  ⭐ 2026-11-15 主人：「罚的内容应该是大白饭」——本鱼吃的是大白饭，
 *  罚就罚大白饭（碗），不再用小鱼干。 */
const PENALTIES = [
  '警告一次，记录在案',
  '罚大白饭两碗',
  '罚大白饭五碗，闭庭思过',
  '罚大白饭十碗，责令改正',
]

export function penaltyOf(count, opt = {}) {
  const n = Math.max(1, Number(count) || 1)
  let idx = n <= 1 ? 0 : n === 2 ? 1 : 2
  /* 累犯加罚一档；severity=3（严重）也加一档；最多到顶。 */
  if (opt.repeat === true) idx += 1
  if (Number(opt.severity) >= 3 && idx < 2) idx += 1
  return PENALTIES[Math.min(PENALTIES.length - 1, idx)]
}

const LEVEL_WORD = { 1: '轻微', 2: '一般', 3: '严重' }

/** 她对每一庭的态度（按情节轻重挑，轮换用）——不是模板句，是她的评语。 */
const QUIPS = {
  1: ['小案一桩，下不为例', '本庭记个过，回去改'],
  2: ['情节不轻，本鱼记下了', '本庭看着呢，别再犯'],
  3: ['这案子，本庭要敲桌子了', '情节严重，本鱼都看不下去了'],
}

/** 三套判词模板：按案号轮换，避免每庭都是同一句。
 *  ⭐ 2026-11-15 主人：「不想放弃现在的感觉」——判词要有开庭/查明/判决/退庭的
 *  仪式感，还要带她自己的态度；免责不是挂条款，是她的口头禅。
 *  （本庭只判画面，不判人间事 —— 这句既是人设，也是合规边界。） */
const TEMPLATES = [
  (o) => `第${o.no}庭开庭。查明：${o.names}，共${o.count}条。判决如下：${o.penalty}。退庭——${o.warn}。`,
  (o) => `本庭受理第${o.no}号案：${o.names}，${o.count}条在案。判决：${o.penalty}。闭庭。${o.warn}。`,
  (o) => `第${o.no}庭。被告所犯：${o.names}，共${o.count}条。本庭认为情节${o.levelWord}——${o.quip}。判罚${o.penalty.replace(/^罚/, '')}。记录在案。${o.warn}。`,
]

/**
 * 纯函数：把模型给的判决结果整理成一庭的完整内容。
 * @param {object} result  vision judge 模式的 JSON
 * @param {string} sceneKind 'video' | 'game'
 * @param {object} opt { caseNo, repeatNames: string[], now }
 * @returns {{ok:boolean, line:string, detail:object}}
 */
export function judgeCaseOf(result, sceneKind = 'video', opt = {}) {
  const count = Math.max(0, Number(result?.count) || 0)
  const crimes = (Array.isArray(result?.crimes) ? result.crimes : []).filter((x) => x && String(x.name || '').trim())
  if (!count || !crimes.length) {
    return { ok: false, line: '', detail: { reason: 'insufficient-evidence' } }
  }
  const no = Math.max(1, Number(opt.caseNo) || 1)
  const repeatNames = new Set((Array.isArray(opt.repeatNames) ? opt.repeatNames : []).map(normName).filter(Boolean))
  const list = crimes.slice(0, 3).map((x) => ({
    name: clip(x.name, 10),
    fact: clip(x.fact, 30),
    points: Math.max(1, Number(x.points) || 1),
  }))
  const repeat = list.some((c) => repeatNames.has(normName(c.name)))
  /* 罪名展示：第一条带一句事实（若有），其余只列名 —— 气泡放得下。 */
  const names = list.slice(0, 2).map((c, i) => {
    const f = i === 0 && c.fact && c.fact.length <= 12 ? `（${c.fact}）` : ''
    return c.name + f
  }).join('、') + (count > list.length ? '等' : '')
  const modelVerdict = clip(result?.verdict, 16)
  const severity = Number(result?.severity) || 0
  /* ⭐ 2026-11-15：模型给的判决短句只在「没有累犯/不严重」时才直接采用 ——
   *   累犯加罚、严重度 3 必须走量刑阶梯，否则会出现「罚两条（累犯加罚）」
   *   这种标记了却没真加罚的假判词（实测抓到的内容 bug）。 */
  const useModel = modelVerdict && modelVerdict.length >= 3 && !repeat && severity < 3
  const penalty = (useModel ? modelVerdict : penaltyOf(count, { repeat, severity }))
    + (repeat ? '（累犯加罚）' : '')
  /* 免责/提醒：不是冷冰冰的条款，是她退庭时的口头禅。 */
  const warn = sceneKind === 'game'
    ? '游戏里的事，现实不照此办理'
    : '影视情节，看个乐子就好'
  const levelWord = LEVEL_WORD[Math.max(1, Math.min(3, severity || (count >= 3 ? 3 : count)))]
  const quipList = QUIPS[Math.max(1, Math.min(3, severity || (count >= 3 ? 3 : count)))]
  const quip = quipList[(no + count) % quipList.length]
  const tpl = TEMPLATES[(no - 1) % TEMPLATES.length]
  const line = clip(tpl({ no, count, names, penalty, warn, levelWord, quip }), LINE_MAX)
  return {
    ok: true,
    line,
    detail: {
      caseNo: no,
      count,
      crimes: list,
      repeat,
      severity: Number(result?.severity) || 0,
      quip,
      penalty,
      warning: warn,
      summary: clip(result?.summary, 60),
      evidence: clip(result?.evidence, 60),
      confidence: Number(result?.confidence) || 0,
    },
  }
}

/** 兼容旧调用：只要一句话判词。 */
export function judgeLineOf(result, sceneKind = 'video', opt = {}) {
  return judgeCaseOf(result, sceneKind, opt).line
}

function readCaseLog(file) {
  try {
    if (!file || !existsSync(file)) return { caseNo: 0, recent: [] }
    const j = JSON.parse(String(readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''))
    const caseNo = Math.max(0, Number(j?.caseNo) || 0)
    const recent = (Array.isArray(j?.recent) ? j.recent : [])
      .filter((x) => x && x.no && x.line)
      .slice(-CASE_LOG_MAX)
    return { caseNo, recent }
  } catch { return { caseNo: 0, recent: [] } }
}

/**
 * @param {object} deps { vision, now, log, cooldownMs, visionOn, stateDir }
 */
export function createJudge(deps = {}) {
  const log = (m) => { try { deps.log?.(`[judge] ${m}`) } catch { } }
  const now = () => (deps.now ? Number(deps.now()) : Date.now())
  const cooldownMs = Math.max(30_000, Number(deps.cooldownMs) || DEFAULT_COOLDOWN_MS)
  const caseFile = deps.stateDir ? join(String(deps.stateDir), 'pet-judge', 'cases.json') : ''
  const loaded = readCaseLog(caseFile)
  let caseNo = loaded.caseNo
  let recent = loaded.recent
  let lastAt = 0
  let lastKey = ''
  let lastCase = null
  let lastError = ''

  const persistCases = () => {
    if (!caseFile) return
    try {
      mkdirSync(dirname(caseFile), { recursive: true })
      const tmp = caseFile + '.tmp-' + process.pid
      writeFileSync(tmp, JSON.stringify({ schema: 'deskpet-judge-cases/v1', caseNo, recent }), 'utf8')
      try { renameSync(tmp, caseFile) } catch { writeFileSync(caseFile, JSON.stringify({ caseNo, recent }), 'utf8') }
    } catch { /* 卷宗落盘失败不影响开庭 */ }
  }

  const state = () => ({
    enabled: true,
    lastAt,
    lastKey,
    lastError,
    last: lastCase,
    caseNo,
    total: caseNo,
    /* 面板「本鱼法庭」用：最近几庭（新→旧由调用方自行排，这里给旧→新） */
    recent: recent.slice(-3),
  })

  /** 判断这一拍要不要开庭（不调模型）。 */
  const shouldJudge = (activity, persona, opt = {}) => {
    const court = persona?.court
    if (!court || court.enabled !== true) return { ok: false, reason: 'not-judge-persona' }
    const kind = String(activity?.kind || '')
    const scenes = Array.isArray(court.scenes)
      ? court.scenes.map((x) => (x === 'video' ? 'watching_video' : x === 'game' ? 'gaming' : x))
      : []
    if (!scenes.includes(kind)) return { ok: false, reason: 'not-court-scene' }
    if (deps.visionOn && deps.visionOn() === false) return { ok: false, reason: 'vision-off' }
    const key = `${kind}|${String(activity?.title || activity?.detail || '').slice(0, 80)}`
    /* 无论标题怎么变，3 分钟冷却都生效：否则视频进度/页面标题变一下
     * 就可能 15 秒开一次庭，既吵又烧视觉预算。 */
    if (!opt.force && lastAt > 0 && now() - lastAt < cooldownMs) return { ok: false, reason: 'cooldown' }
    return { ok: true, key, kind }
  }

  const judge = async ({ activity, persona, personaBrief = '', force = false } = {}) => {
    const gate = shouldJudge(activity, persona, { force })
    if (!gate.ok) return { ok: false, skipped: gate.reason }
    if (!deps.vision || typeof deps.vision.look !== 'function') return { ok: false, error: '视觉服务不可用' }
    const sceneKind = gate.kind === 'gaming' ? 'game' : 'video'
    /* 先记这次尝试时间：模型/抓屏失败也进入冷却，避免 5 秒一拍反复烧预算。 */
    lastAt = now()
    lastKey = gate.key
    try {
      const r = await deps.vision.look({
        mode: 'judge',
        sceneKind,
        reason: 'judge-court',
        personaBrief,
        question: '请按本鱼法庭格式审理当前画面。只判画面里看得见的行为，证据不足就退庭。',
        maxTokens: 1800,
      })
      if (!r || r.ok !== true) {
        lastError = String(r?.error || '开庭失败')
        return { ok: false, error: lastError, code: r?.code || '' }
      }
      /* 累犯：最近 REPEAT_WINDOW 庭里出现过的同名罪状。 */
      const repeatNames = recent
        .slice(-REPEAT_WINDOW)
        .flatMap((c) => (Array.isArray(c.crimes) ? c.crimes : []))
      const judged = judgeCaseOf(r, sceneKind, { caseNo: caseNo + 1, repeatNames, now: lastAt })
      if (!judged.ok) {
        lastError = '证据不足，退庭'
        return { ok: false, empty: true, error: lastError }
      }
      caseNo += 1
      const rec = {
        no: caseNo,
        at: lastAt,
        line: judged.line,
        count: judged.detail.count,
        crimes: judged.detail.crimes.map((c) => c.name),
        repeat: judged.detail.repeat,
      }
      recent = [...recent, rec].slice(-CASE_LOG_MAX)
      lastCase = { at: lastAt, line: judged.line, case: r, no: caseNo, detail: judged.detail }
      lastError = ''
      persistCases()
      log(`开庭：${judged.line}`)
      return { ok: true, line: judged.line, case: r, sceneKind, caseNo, detail: judged.detail }
    } catch (e) {
      lastError = '开庭异常：' + String(e?.message || e)
      log(lastError)
      return { ok: false, error: lastError }
    }
  }

  return { judge, shouldJudge, state }
}

export default createJudge
