/**
 * tools/pet-face-layers-test.mjs —— 三层表情系统（2026-11-20）
 * ============================================================================
 * 主人：「你看下现在的表情对吗」
 *
 * 实测抓到的四个问题，这条测试一条一条钉住：
 *   ① 她"平静"的时候脸永远是害羞脸
 *      真因：`emotion.expression()` 里 `closeness >= 0.85 && arousal < 0.15 → shy`，
 *      而 closeness 只涨不跌 ⇒ 主人聊久了这条恒成立。
 *   ② 她的"害羞"被演成"挑衅眨眼"
 *      真因：ENTP 没有 shy ⇒ 别名表 `shy: ['shy','usume','wink']` 退到 wink，
 *      而 wink 在 ENTP 那套里叫「挑衅眨眼」。它是全人格最高频的表情。
 *   ③ 她说话时 55% 概率随机换一张脸，把情绪脸整个盖掉
 *      真因：sayIt 里 `Math.random() < 0.55 → randomExpression()`，
 *      走 actionOverride 层（优先级高于情绪脸）。trace 实测随机表情 986 次 vs 情绪脸 476 次。
 *   ④ 情绪→表情映射有缺口（warm/relieved 在 ENTP 没有、sad 在 ESFP 没有…）
 *      真因：靠"借一张别的脸"来补，而不是让底色层连续表达。
 *
 * 用法：node tools/pet-face-layers-test.mjs
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('三层表情系统（底色 / 注意力 / 反应）\n')

const F = await import(pathToFileURL(join(root, 'lib', 'pet-face.mjs')).href)
const E = await import(pathToFileURL(join(root, 'lib', 'pet-emotion.mjs')).href)
const pet = read('tools/pet-page/pet.js')
const idx = read('index.js')
const PERSONAS = ['infp', 'entp', 'esfp', 'istj', 'estj']
const MBTI = { infp: 'INFP', entp: 'ENTP', esfp: 'ESFP', istj: 'ISTJ', estj: 'ESTJ' }

/* ── ① 底色层：PAD 连续插值 ── */
console.log('1. 底色层（PAD → 连续脸）')
{
  check(typeof F.faceField === 'function', '有 faceField(PAD) 入口')
  check(Array.isArray(F.FACE_ANCHORS) && F.FACE_ANCHORS.length >= 10,
    `锚点表 ${F.FACE_ANCHORS.length} 个（覆盖从害怕到兴奋）`)

  /* 平静 = 平静，不是害羞 —— 这是本次最核心的一条 */
  const calm = F.faceField({ valence: 0, arousal: 0.1, dominance: 0 }, 'entp', 'ENTP')
  check(calm.label === 'calm', `PAD(0, 0.1, 0) 主导锚点是 calm（实际 ${calm.label}）`)
  check(calm.face.eyeOpen > 0.75, `平静时眼睛是睁开的（${calm.face.eyeOpen} > 0.75）—— 不是半闭的害羞脸`)
  check(Math.abs(calm.face.mouthForm) < 0.15, `平静时嘴角不上扬（${calm.face.mouthForm}）`)

  /* 害羞只由 dominance 决定：valence 不低但 dominance 很低 */
  const shy = F.faceField({ valence: 0.15, arousal: 0.2, dominance: -0.75 }, 'infp', 'INFP')
  check(shy.label === 'shy', 'dominance 很低时才是害羞')
  check(shy.face.eyeOpen < calm.face.eyeOpen, '害羞比平静更眯眼')

  /* 关键：dominance = 0（主人这台机器的真实值）时，害羞抢不到主导 */
  const w = F.faceWeights({ valence: 0, arousal: 0.06, dominance: 0 })
  const shyW = (w.weights.find((x) => x.id === 'shy') || { w: 0 }).w
  check(shyW < 0.05, `dominance=0 时害羞权重 ${shyW.toFixed(3)} < 0.05（抢不到主导）`)

  /* 连续插值：两个 PAD 之间的中点应该落在两者之间（不是跳变） */
  const a = F.faceField({ valence: 0.6, arousal: 0.7, dominance: 0.3 }, '', '')   // 开心
  const b = F.faceField({ valence: -0.6, arousal: 0.2, dominance: -0.3 }, '', '') // 难过
  const mid = F.faceField({ valence: 0, arousal: 0.45, dominance: 0 }, '', '')
  check(mid.face.mouthForm > b.face.mouthForm && mid.face.mouthForm < a.face.mouthForm,
    `中间 PAD 的嘴角(${mid.face.mouthForm}) 落在难过(${b.face.mouthForm}) 与开心(${a.face.mouthForm}) 之间`)
  check(mid.face.eyeOpen < calm.face.eyeOpen || mid.face.eyeOpen > calm.face.eyeOpen,
    '中间 PAD 有自己的一张脸（不是直接等于平静）')

  /* 权重归一化 + 只混最近 3 个 */
  const sum = w.weights.reduce((s, x) => s + x.w, 0)
  check(Math.abs(sum - 1) < 1e-9, '权重归一化（和为 1）')
  check(w.weights.length <= 3, `只混最近 ${w.weights.length} 个锚点（多了会被洗成平均脸）`)

  /* 五个人格同一 PAD 下仍然不一样（人格偏好没被插值抹掉） */
  const faces = PERSONAS.map((p) => F.faceField({ valence: 0.6, arousal: 0.7, dominance: 0.3 }, p, MBTI[p]).face)
  let minDist = Infinity
  for (let i = 0; i < faces.length; i++) for (let j = i + 1; j < faces.length; j++) {
    let s = 0
    for (const k of F.FACE_KEYS) s += (faces[i][k] - faces[j][k]) ** 2
    minDist = Math.min(minDist, Math.sqrt(s))
  }
  check(minDist > 0.03, `底色层下五个人格仍有差别（最小距离 ${minDist.toFixed(3)}）`)

  /* 所有输出都在合法范围内 */
  let out = []
  for (const p of PERSONAS) {
    for (const v of [-1, -0.5, 0, 0.5, 1]) {
      for (const ar of [0, 0.5, 1]) {
        for (const d of [-1, 0, 1]) {
          const f = F.faceField({ valence: v, arousal: ar, dominance: d }, p, MBTI[p]).face
          for (const k of F.FACE_KEYS) {
            const [lo, hi] = F.FACE_RANGE[k]
            if (!(f[k] >= lo && f[k] <= hi)) out.push(`${p}/${v},${ar},${d}/${k}=${f[k]}`)
          }
        }
      }
    }
  }
  check(out.length === 0, '所有 PAD × 人格 × 9 参数都在合法范围内' + (out.length ? '：' + out.slice(0, 2).join(';') : ''))
}

/* ── ② 害羞不再被 closeness 钉死 ── */
console.log('\n2. 慢情绪不再恒等于害羞')
{
  const tmp = mkdtempSync(join(tmpdir(), 'face-layers-'))
  try {
    /* 造出主人这台机器的真实状态：closeness 0.8724、arousal 0 */
    writeFileSync(join(tmp, 'emotion.json'), JSON.stringify({
      v: { valence: 0, arousal: 0, dominance: 0 },
      slow: { stress: 0, energy: 1, trust: 0.7, closeness: 0.8724 },
      stage: 'familiar',
      meta: { lastTickAt: Date.now(), lastSeenAt: Date.now(), conflictUntil: 0, repairAt: 0, daysKnown: 20 },
    }), 'utf8')
    const e = E.createEmotion({ stateDir: tmp })
    check(e.state().slow.closeness > 0.85, `closeness 确实是 ${e.state().slow.closeness.toFixed(3)}（≥0.85）`)
    check(e.expression() === 'neutral', `高 closeness + 安静 ⇒ neutral（实际 ${e.expression()}，修前是 shy）`)
    check(e.expressionLabel() === '平静', '中文标签也是「平静」')
    /* dominance 很低时仍然要能害羞（这条不能被误删）。
     * ⚠️ FAST_RATE = 0.25 是一次评价的上限，所以要多评价几次才压得下去 ——
     *    这正是"关系有惯性"的设计，不是 bug。 */
    const tmp2 = mkdtempSync(join(tmpdir(), 'face-layers2-'))
    try {
      const e2 = E.createEmotion({ stateDir: tmp2 })
      for (let i = 0; i < 6; i++) e2.applyAppraisal({ dominance: -0.6 })
      check(e2.state().v.dominance <= -0.4, `连评 6 次后 dominance=${e2.state().v.dominance}（≤ -0.4）`)
      check(e2.expression() === 'shy', `dominance 真的很低时仍然是 shy（实际 ${e2.expression()}）—— 害羞没被删掉`)
    } finally { rmSync(tmp2, { recursive: true, force: true }) }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
  /* 源码层面：那条恒成立的阈值不许回来 */
  const emo = read('lib/pet-emotion.mjs')
  check(!/closeness >= 0\.85\) && arousal < 0\.15/.test(emo), '「closeness ≥ 0.85 → shy」那条恒成立的阈值已删除')
  check(!/S\.stage === 'intimate' \|\| closeness >= 0\.8/.test(emo), 'stage=intimate 的害羞兜底也删了')
}

/* ── ③ 别名不再跨语义借脸 ── */
console.log('\n3. 表情名不再跨语义借用')
{
  const aliasAt = pet.indexOf('const EXPRESSION_ALIAS = {')
  const aliasBlock = aliasAt >= 0 ? pet.slice(aliasAt, aliasAt + 1400) : ''
  check(aliasAt > 0, '找得到 EXPRESSION_ALIAS')
  /* shy 只许退到含羞/撒娇那一类，绝不退到 wink/smirk（挑衅） */
  const shyLine = (aliasBlock.match(/shy:\s*\[([^\]]*)\]/) || [])[1] || ''
  check(!/wink/.test(shyLine), `shy 的别名里没有 wink（实际 [${shyLine.trim()}]）`)
  check(!/smirk/.test(shyLine), 'shy 的别名里没有 smirk')
  check(/usume/.test(shyLine), 'shy 仍然可以退到 usume（笑眼撒娇，语义一致）')
  /* 负面情绪不许退到正面表情 */
  for (const [neg, forbidden] of [
    ['sad', ['grin', 'laugh', 'cheer', 'wink']],
    ['worried', ['grin', 'laugh', 'cheer', 'wink']],
    ['sulk', ['grin', 'laugh', 'cheer', 'usume']],
  ]) {
    const line = (aliasBlock.match(new RegExp(neg + ':\\s*\\[([^\\]]*)\\]')) || [])[1] || ''
    const hit = forbidden.filter((f) => new RegExp('\\b' + f + '\\b').test(line))
    check(hit.length === 0, `${neg} 的别名里没有语义相反的表情${hit.length ? '（有 ' + hit.join(',') + '）' : ''}`)
  }

  /* 真跑一遍：每个人格的每个情绪标签，落到的表情必须同向 */
  const POSITIVE = new Set(['smile', 'usume', 'grin', 'laugh', 'cheer', 'nod', 'approve', 'relieved', 'wink', 'wave'])
  const NEGATIVE = new Set(['pout', 'jito', 'tired', 'report', 'worried', 'alert', 'sulk', 'surprise', 'wow'])
  const POS_LABELS = new Set(['happy', 'warm', 'relieved', 'excited'])
  const NEG_LABELS = new Set(['sad', 'worried', 'sulk', 'scared', 'nervous'])
  const alias = (() => {
    const m = pet.match(/const EXPRESSION_ALIAS = \{([\s\S]*?)\n\}/)
    const out = {}
    if (!m) return out
    for (const line of m[1].split('\n')) {
      const mm = line.match(/^\s*(\w+):\s*\[([^\]]*)\]/)
      if (mm) out[mm[1]] = mm[2].split(',').map((x) => x.trim().replace(/['"]/g, '')).filter(Boolean)
    }
    return out
  })()
  const personaExpr = {}
  for (const p of PERSONAS) personaExpr[p] = JSON.parse(read('personas/' + p + '.json')).expressions.map((x) => x.name)
  const resolve = (want, list) => {
    if (list.includes(want)) return want
    for (const a of (alias[want] || [])) if (list.includes(a)) return a
    return ''
  }
  const wrong = []
  for (const p of PERSONAS) {
    for (const label of POS_LABELS) {
      const got = resolve(label, personaExpr[p])
      if (got && NEGATIVE.has(got)) wrong.push(`${p}/${label}→${got}（正面退到了负面）`)
    }
    for (const label of NEG_LABELS) {
      const got = resolve(label, personaExpr[p])
      if (got && POSITIVE.has(got)) wrong.push(`${p}/${label}→${got}（负面退到了正面）`)
    }
    /* 害羞单独查：不许落到挑衅类 */
    const shyGot = resolve('shy', personaExpr[p])
    if (shyGot === 'wink' || shyGot === 'smirk') wrong.push(`${p}/shy→${shyGot}（害羞退成挑衅）`)
  }
  check(wrong.length === 0, '五人格 × 全部情绪：没有一处跨语义借用' + (wrong.length ? '：' + wrong.slice(0, 3).join(';') : ''))
  /* ENTP 的害羞现在应该落空（它没有含羞类表情）—— 落空是**正确**行为，交给底色层 */
  check(resolve('shy', personaExpr.entp) === '', 'ENTP 没有含羞类表情 ⇒ shy 落空（交给底色层，不借 wink）')
}

/* ── ④ 说话不再配随机表情 ── */
console.log('\n4. 反应层：事件驱动，不再随机')
{
  const sayAt = pet.indexOf('function sayIt(')
  const sayBody = sayAt >= 0 ? pet.slice(sayAt, sayAt + 6000) : ''
  /* ⚠️ 先剥注释再查：我自己在注释里写着"原来那句 Math.random() < 0.55"，
   *    不剥会把解释性注释当成真代码（踩过一次，白改了半轮）。 */
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ')
  const petCode = stripComments(pet)
  const sayCode = stripComments(sayBody)
  check(!/Math\.random\(\) < 0\.55\) randomExpression/.test(sayCode), 'sayIt 里那句「55% 概率随机表情」已删除')
  check(!/randomExpression\(\{ action: 'speak' \}\)/.test(petCode), 'speak 场景的随机表情整个删掉了')
  check(/reactExpression\('gift'\)/.test(sayCode), '收礼物仍然给开心脸（那是事件，不是随机）')

  check(/const REACTION_EXPRESSION = \{/.test(pet), '有事件→表情表 REACTION_EXPRESSION')
  check(/function reactExpression\(/.test(pet), '有反应层入口 reactExpression()')
  check(/window\.__petReact = reactExpression/.test(pet), '反应层可从页面取到（排障用）')
  check(/if \(!name\) return false/.test(pet), '落不到表情就不做（不借语义相反的脸）')

  /* 事件表里的每个键都得有语义（不能塞空） */
  const tbl = pet.match(/const REACTION_EXPRESSION = \{([\s\S]*?)\n\}/)
  const events = tbl ? [...tbl[1].matchAll(/^\s*(\w+):/gm)].map((x) => x[1]) : []
  check(events.length >= 6, `事件表 ${events.length} 个事件（点/摸/礼物/夸/见面/担心…）`)
  for (const must of ['click', 'pat', 'gift', 'praise', 'greet', 'comfort']) {
    check(events.includes(must), `事件表里有 ${must}`)
  }

  /* 🔴🔴 2026-11-20 主人：「我点击她之后为什么永远都是紧张的表情？」
   *   真因：我把 click 映射成了 surprise（eyeOpen 1 / brow 1 / mouthOpen 0.75 /
   *   irisScale 0.7）—— 那就是一张"被吓到"的脸。点她不该换脸。
   *   这条钉住：**点她 / 连点都不许定表情**（空串 = 交给底色层）。 */
  const clickVal = (tbl ? (tbl[1].match(/^\s*click:\s*'([^']*)'/m) || [])[1] : undefined)
  check(clickVal === '', `点她不定表情（click → '${clickVal}'，必须空串）`)
  const rapidVal = (tbl ? (tbl[1].match(/^\s*clickRapid:\s*'([^']*)'/m) || [])[1] : undefined)
  check(rapidVal === '', `连点也不定表情（clickRapid → '${rapidVal}'）`)
  /* 具体不许配"受惊"那一类：surprise / wow / alert 是紧张脸，不能挂在点击上 */
  check(!/click(?:Rapid)?:\s*'(surprise|wow|alert|worried)'/.test(tbl ? tbl[1] : ''),
    '点击不配「受惊/警觉」类表情（那是紧张脸）')

  /* 被点/被摸/连点都走反应层（不再 randomExpression） */
  const touchAt = pet.indexOf('function touchReact(')
  const touchBody = touchAt >= 0 ? pet.slice(touchAt, touchAt + 3000) : ''
  check(/reactExpression\(isPat \? 'pat' : 'click'\)/.test(touchBody), '被点/被摸走反应层')
  check(/reactExpression\('patShy'\)/.test(touchBody), '摸太多走害羞反应')
  check(/reactExpression\('clickRapid'\)/.test(touchBody), '连点走平静反应（不一惊一乍）')
  check(!/randomExpression\(\{ action: isPat/.test(touchBody), '点她不再随机抽表情')

  /* speech_state 也改成走意图→事件，不再直接套整脸 */
  check(/SPEECH_INTENT_REACTION/.test(pet), 'speech_state 走意图→事件映射')
  const speechTbl = pet.match(/const SPEECH_INTENT_REACTION = \{([\s\S]*?)\n\}/)
  const speechKeys = speechTbl ? [...speechTbl[1].matchAll(/^\s*(\w+):/gm)].map((x) => x[1]) : []
  const REAL_INTENTS = ['witness', 'attune', 'care_body', 'share_joy', 'follow_up',
    'imagine', 'soft_ask', 'self_disclose', 'return', 'respect_silence', 'silent']
  const fake = speechKeys.filter((k) => !REAL_INTENTS.includes(k))
  check(fake.length === 0, 'speech_state 的键都是后端真实会发的 intent' + (fake.length ? '（假键：' + fake.join(',') + '）' : ''))
}

/* ── ⑤ 注意力层 ── */
console.log('\n5. 注意力层（她在看谁）')
{
  check(/const ATTENTION_POSE = \{/.test(pet), '有注意力姿态表 ATTENTION_POSE')
  check(/function attentionState\(\)/.test(pet), '有 attentionState()')
  check(/window\.__petAttention = \(\) => attentionState\(\)/.test(pet), '注意力状态可从页面取到（排障用）')
  for (const st of ['listening', 'speaking', 'thinking', 'petted', 'looking', 'idle']) {
    check(new RegExp("(^|\\s)" + st + ':').test(pet), `注意力状态 ${st}`)
  }
  /* 优先级：被摸 > 在听 > 在说 > 在想 > 在看 */
  const at = pet.indexOf('function attentionState()')
  const body = at >= 0 ? pet.slice(at, at + 900) : ''
  const order = ['petted', 'listening', 'speaking', 'thinking', 'looking']
  const pos = order.map((k) => body.indexOf("'" + k + "'"))
  check(pos.every((x) => x >= 0), '五个状态都在 attentionState 里判')
  check(pos.every((x, i) => i === 0 || x > pos[i - 1]), '优先级顺序正确（被摸 > 在听 > 在说 > 在想 > 在看）')
  /* 姿态幅度要克制（≤0.2）—— 大了会变成"扭头看你"，很惊悚。
   * ⚠️ eyeOpenMul 是**倍数**（0.96），不是姿态偏移，不算在这一条里。 */
  const poseTbl = pet.match(/const ATTENTION_POSE = \{([\s\S]*?)\n\}/)
  const poseCode = (poseTbl ? poseTbl[1] : '').replace(/eyeOpenMul:[^,}]*/g, '')
  const nums = [...poseCode.matchAll(/: (-?0\.\d+)/g)].map((x) => Math.abs(Number(x[1])))
  check(nums.length > 0 && Math.max(...nums) <= 0.2,
    `注意力姿态偏移都 ≤0.2（最大 ${nums.length ? Math.max(...nums) : 'n/a'}）`)
  /* 这层只改姿态，不许改表情参数 */
  check(!/brow|mouthForm|mouthOpen/.test(poseTbl ? poseTbl[1] : ''), '注意力层不碰表情参数（那是底色层和反应层的活）')
  /* 注意力层必须在情绪脸之后、手动动作之前 */
  const iMood = pet.indexOf('if (moodFace && moodFace.params)')
  const iAtt = pet.indexOf('const attention = attentionState()')
  const iOver = pet.indexOf('if (actionOverride) {', iAtt > 0 ? iAtt : 0)
  check(iMood > 0 && iAtt > iMood, '注意力层在情绪脸之后（姿态叠加在心情之上）')
  check(iOver > iAtt, '注意力层在手动动作之前（主人点表情仍然最高优先级）')
}

/* ── ⑥ 后端接线 ── */
console.log('\n6. 后端接线')
{
  check(/import \{ faceField,/.test(idx), 'index.js import 了 faceField')
  check(/const field = faceField\(pad, cfg\.petPersona, P\.mbti\)/.test(idx), '底色层按当前人格 + MBTI 算')
  check(/const padForFace = \(m\) => \{/.test(idx), 'PAD 由 padForFace 统一算')
  check(/dominance: Number\(ev\.dominance\) \|\| 0/.test(idx), 'dominance 来自慢情绪（害羞/别扭/害怕的唯一来源）')
  check(/scaled\.facePad = pad/.test(idx), '状态文件带上 PAD（排障能看出"为什么是这张脸"）')
  check(/scaled\.faceWeights = field\.weights/.test(idx), '状态文件带上锚点权重（排障能看出混了哪几张脸）')
  /* 页面老路径不许回来 */
  check(!/标签变化那一刻 doExpression/.test(pet) || !/if \(prevLabel && m\.label && m\.label !== prevLabel && curMoodStyle/.test(pet),
    '「标签一变就套一张整脸」的老路径已删除')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 三层表情还有一处没接上。'); process.exit(1) }
console.log('三层表情系统全过 ✅')
