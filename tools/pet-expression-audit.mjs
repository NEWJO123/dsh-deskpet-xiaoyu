/**
 * tools/pet-expression-audit.mjs —— 表情 P0 验收台（静态 + 数据一致性）
 * ============================================================================
 * 2026-11-21 主人：「你现在说的是表情设计不太对，你确认做的表情都对了？
 *                    我看着都不太对劲，你先去全网调研啊。」
 *
 * 调研结论（Anime2.5DRig 官方 app-reference.js + Paul Ekman FACS）：
 *   · 官方 usume 原意是「薄目」（半睁眼），不是「笑眼撒娇」
 *   · 悲伤最可靠的信号是眉内侧抬 + 嘴角下压；压眉（brow 负）是生气
 *   · 这套素材 front hair 在 eyebrow 上面 ⇒ 眉毛基本看不见，表情必须靠嘴/眼
 *   · 表情不是动作：angleX/angleY/angleZ/body/armY 属于 ACTIONS，不该混进表情
 *
 * 这个验收台不启动浏览器，检查的是「数据是否自洽、方向是否对、有没有靠看不见的通道」。
 * 真正的视觉截图另走 tools/pet-page 的实机排障通道。
 *
 * 用法：node tools/pet-expression-audit.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

const M = await import(pathToFileURL(join(root, 'lib', 'pet-expressions.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

/* 只给“语义方向明确”的标签做断言：
 *   · 害羞是「含羞的笑」——嘴角可以上扬，不算负面哭脸
 *   · 嗤笑/嘲笑是「带笑的攻击」——嘴角上扬是故意的，不能按哭脸判
 *   · 惊叹/震惊是中性唤醒——嘴角接近 0，不做正负判断
 *   · 困困是生理状态——嘴角微微放松，不做负面判断
 * 这样验的是**设计意图**，不是把所有“看起来像负面”的词一刀切。 */
const MUST_NEG = new Set(['担心', '委屈', '不高兴', '疲惫', '斜眼'])
const MUST_POS = new Set(['弯眼笑', '薄目', '大笑', '星星眼', '温柔', '兴奋', '赞许', '认可', '汇报'])

console.log('表情验收台（P0/P5）\n')

/* ── 1. 数据源唯一性：lib 必须就是 personas/*.json 的镜像 ── */
console.log('1. 单一数据源')
{
  check(M.PERSONA_IDS.length === 5, `内置人格 ${M.PERSONA_IDS.length} 个（含 ESTJ）`)
  for (const id of M.PERSONA_IDS) {
    const doc = JSON.parse(read(`personas/${id}.json`))
    const jsonList = Array.isArray(doc.expressions) ? doc.expressions : []
    const libList = M.PERSONA_EXPRESSIONS[id] || []
    const same = jsonList.length === libList.length && jsonList.every((e, i) => {
      const l = libList[i]
      return l && l.name === e.name && l.label === e.label && JSON.stringify(l.params) === JSON.stringify(e.params) && Number(l.hold) === Number(e.hold)
    })
    check(same, `${id}：lib/pet-expressions.mjs 与 personas/${id}.json 逐项一致（${jsonList.length} 条）`)
  }
  const pet = read('tools/pet-page/pet.js')
  check(!/const PERSONA_EXPRESSIONS = \{/.test(pet), '页面不再手抄 PERSONA_EXPRESSIONS 大表')
  check(/function personaExpressions\(\)/.test(pet) && /OFFICIAL_PRESETS\.neutral/.test(pet), '页面只保留官方最小兜底')
}

/* ── 2. 每个人格 6 个表情，名字/标签不重复，时长合理 ── */
console.log('\n2. 表情数量与标签')
{
  for (const id of M.PERSONA_IDS) {
    const list = M.PERSONA_EXPRESSIONS[id] || []
    check(list.length === 6, `${id}：6 个表情`)
    check(new Set(list.map((e) => e.name)).size === list.length, `${id}：name 不重复`)
    check(new Set(list.map((e) => e.label)).size === list.length, `${id}：label 不重复（不再所有项都叫「✨xx」）`)
    const badHold = list.filter((e) => !(Number(e.hold) >= 2400 && Number(e.hold) <= 4200))
    check(!badHold.length, `${id}：hold 全在 2.4~4.2 秒（表情有停留，不是闪一下）` + (badHold.length ? `：${badHold.map((e) => e.name).join(',')}` : ''))
  }
}

/* ── 3. 只许动脸：动作/姿态参数绝不许混进表情 ── */
console.log('\n3. 表情 vs 动作分家')
{
  const legal = new Set(M.EXPRESSION_FACE_KEYS)
  for (const id of M.PERSONA_IDS) {
    const hits = []
    for (const e of M.PERSONA_EXPRESSIONS[id] || []) {
      for (const k of Object.keys(e.params || {})) {
        if (M.EXPRESSION_POSTURE_KEYS.includes(k)) hits.push(`${e.name}.${k}`)
        else if (!legal.has(k)) hits.push(`${e.name}.${k}(未知)`)
      }
    }
    check(!hits.length, `${id}：表情只含脸部参数（没有 angle/body/armY）` + (hits.length ? `：${hits.join(',')}` : ''))
  }
}

/* ── 4. 情绪方向：正面笑脸别配哭嘴，负面表情别配大笑 ── */
console.log('\n4. 情绪方向（FACS）')
{
  const problems = []
  for (const id of M.PERSONA_IDS) {
    for (const e of M.PERSONA_EXPRESSIONS[id] || []) {
      const mf = Number(e.params?.mouthForm ?? 0)
      const eye = Math.max(Number(e.params?.eyeOpenL ?? 1), Number(e.params?.eyeOpenR ?? 1))
      const label = String(e.label || '')
      if (MUST_POS.has(label) && mf < 0.15) problems.push(`${id}/${e.name}「${label}」mouthForm=${mf}（正面嘴是下撇的）`)
      if (MUST_NEG.has(label) && mf > -0.1) problems.push(`${id}/${e.name}「${label}」mouthForm=${mf}（负面嘴是上扬的）`)
      /* 悲伤/担心/委屈/害羞：不许用压眉（brow 负 = 生气脸）。不高兴/斜眼才可以用压眉。 */
      if (/担心|委屈|害羞/.test(label) && Number(e.params?.brow ?? 0) < -0.05) {
        problems.push(`${id}/${e.name}「${label}」brow=${e.params.brow}（压眉=生气，不是担心/委屈）`)
      }
      /* 明确的负面表情不能把眼睛压成"眯眼笑"（eyeOpen 太低会读成笑）。 */
      if (MUST_NEG.has(label) && eye < 0.2) {
        problems.push(`${id}/${e.name}「${label}」eyeOpen=${eye}（太低会读成眯眼笑）`)
      }
    }
  }
  check(!problems.length, '五个人格的所有表情方向都对' + (problems.length ? `：${problems.slice(0, 5).join('；')}` : ''))
}

/* ── 5. 眉毛被前发挡住时，表情不能只靠眉毛 ── */
console.log('\n5. 眉毛不可见时的替代信号')
{
  const problems = []
  for (const id of M.PERSONA_IDS) {
    for (const e of M.PERSONA_EXPRESSIONS[id] || []) {
      const p = e.params || {}
      const mouthMoved = Math.abs(Number(p.mouthForm ?? 0)) >= 0.15 || Number(p.mouthOpen ?? 0) >= 0.35
      const eyeMoved = Math.abs(Number(p.eyeOpenL ?? 1) - 1) >= 0.15 || Math.abs(Number(p.eyeOpenR ?? 1) - 1) >= 0.15
      const browOnly = Number(p.brow ?? 0) !== 0 && !mouthMoved && !eyeMoved
      if (browOnly) problems.push(`${id}/${e.name}`)
    }
  }
  check(!problems.length, '没有「只靠眉毛」的表情；嘴/眼至少有一处能读出情绪' + (problems.length ? `：${problems.join(',')}` : ''))
  const pet = read('tools/pet-page/pet.js')
  check(/function browOccluded\(\)/.test(pet), '页面能识别「眉毛被前发挡住」')
  check(/if \(\(key === 'brow' \|\| key === 'browAngSym'\) && browOccluded\(\)\) return false/.test(pet), '被挡住的眉毛参数不会推给引擎')
  check(/browOccluded: hiddenBrow/.test(pet), '能力报告里写明眉毛被挡（不是假装能做）')
}

/* ── 6. 生命感：不是 2 秒静止贴图 ── */
console.log('\n6. 表情生命感')
{
  const pet = read('tools/pet-page/pet.js')
  check(/exprStartedAt/.test(pet) && /exprHoldMs/.test(pet), '表情记录开始时间与保持时长')
  check(/表达式 P4|表情生命感|life > 0/.test(pet) && /Math\.sin\(tSec/.test(pet), '表情保持期间有呼吸/眼神微动')
  check(/kSmooth = 1 - Math\.exp\(-dt \* \(exprActive \? 11 : 14\)\)/.test(pet), '进入/退出有约 120ms 的渐变（不是硬切）')
}

/* ── 7. 打印对照表，方便人工看 ── */
console.log('\n7. 表情参数表（人工核对用）\n')
for (const id of M.PERSONA_IDS) {
  console.log(`【${id}】`)
  for (const e of M.PERSONA_EXPRESSIONS[id] || []) {
    const p = e.params || {}
    const eye = `${p.eyeOpenL ?? 1}/${p.eyeOpenR ?? 1}`
    console.log(`  ${String(e.name).padEnd(8)} ${String(e.label).padEnd(6)} eye=${String(eye).padEnd(7)} brow=${String(p.brow ?? 0).padEnd(5)} mouthForm=${String(p.mouthForm ?? 0).padEnd(5)} mouthOpen=${String(p.mouthOpen ?? 0).padEnd(4)} hold=${e.hold}`)
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('表情验收台有失败项 —— 先修数据，不要上线。')
  process.exit(1)
}
console.log('表情验收台全过 ✅')
