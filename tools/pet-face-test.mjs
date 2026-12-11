/**
 * tools/pet-face-test.mjs —— 表情向量 / 人格偏好 / MBTI 外露 / 能力降级 的回归
 * ============================================================================
 * 主人 2026-11-10：
 *   · 「表情是通用的吗，我新导入也能用以上吗」      → 能力探测 + 降级
 *   · 「她的性格面板里的 mbti 是不是也要写出来」    → MBTI 真的影响表现
 *   · 「五种人笑起来要不一样」                      → 人格偏好
 *   · 「难过的时候脸要一直难过」                    → 持续层（在页面里，这里查源码形状）
 *
 * 这条测试守四件事：
 *   ① 情绪向量本身合法（不越界、不全被钳死、强度顺序合理）
 *   ② 五个人格在**同一情绪**下确实长得不一样（数值可量化）
 *   ③ MBTI 的 F/T 真的改变外露幅度，而且不改变"这是什么表情"
 *   ④ 缺图层时正确降级，不缺时不乱裁
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-face.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('表情向量 / 人格偏好 / MBTI / 能力降级\n')

const LABELS = Object.keys(M.MOOD_FACE)
const PERSONAS = ['infp', 'entp', 'esfp', 'istj', 'estj']
const MBTI = { infp: 'INFP', entp: 'ENTP', esfp: 'ESFP', istj: 'ISTJ', estj: 'ESTJ' }

/* ── ① 向量本身 ── */
console.log('1. 情绪向量')
{
  check(LABELS.length >= 12, `情绪表覆盖 ${LABELS.length} 种（含 relieved/scared/nervous/excited）`)
  for (const l of ['relieved', 'scared', 'nervous', 'excited', 'sulk', 'shy']) {
    check(LABELS.includes(l), `情绪表里有 ${l}（情绪模块的 EXPRESSION_IDS 只有 7 个，这里补齐）`)
  }
  /* 每个情绪都必须给出全部 9 个键，不能缺（缺了页面就推不到） */
  let missing = []
  for (const l of LABELS) for (const k of M.FACE_KEYS) {
    if (!Number.isFinite(Number(M.MOOD_FACE[l][k]))) missing.push(l + '.' + k)
  }
  check(missing.length === 0, '每个情绪都给了全部 9 个参数' + (missing.length ? '：' + missing.join(',') : ''))

  /* 越界检查：任何人格 + 任何情绪都必须在合法范围内 */
  let out = []
  for (const p of PERSONAS) for (const l of LABELS) {
    const f = M.faceOf(l, p, MBTI[p])
    for (const k of M.FACE_KEYS) {
      const [lo, hi] = M.FACE_RANGE[k]
      if (!(f[k] >= lo && f[k] <= hi)) out.push(`${p}/${l}/${k}=${f[k]} 不在 [${lo},${hi}]`)
    }
  }
  check(out.length === 0, '五个人格 × 全部情绪 × 9 参数都在合法范围内' + (out.length ? '：' + out.slice(0, 3).join(';') : ''))

  /* 被钳死的检查：除了"闭着嘴"这种本来就该是 0 的，不该有别的参数贴边。
     贴边 = 人格差异被抹平（这就是我第一版踩的坑：ESFP 的 irisScale 全部顶到 1.3）。 */
  let stuck = []
  for (const p of PERSONAS) for (const l of LABELS) {
    const f = M.faceOf(l, p, MBTI[p])
    for (const k of M.FACE_KEYS) {
      const [lo, hi] = M.FACE_RANGE[k]
      /* lo === 0 的键（mouthOpen）闭嘴就是 0，合法；其余贴边都算抹平 */
      if (f[k] >= hi - 1e-9) stuck.push(`${p}/${l}/${k}=${f[k]} 顶到上限`)
      if (lo !== 0 && f[k] <= lo + 1e-9) stuck.push(`${p}/${l}/${k}=${f[k]} 压到下限`)
    }
  }
  check(stuck.length === 0, '没有参数被钳死（人格/情绪差异没被抹平）' + (stuck.length ? '：' + stuck.slice(0, 3).join(';') : ''))

  /* 强度顺序：害怕的眼 > 难过；开心嘴角 > 难过嘴角；兴奋身体前倾 > 难过 */
  const fear = M.faceOf('scared', '', '')
  const sad = M.faceOf('sad', '', '')
  const happy = M.faceOf('happy', '', '')
  const excited = M.faceOf('excited', '', '')
  check(fear.eyeOpen > sad.eyeOpen, `害怕睁眼(${fear.eyeOpen}) > 难过(${sad.eyeOpen})`)
  check(fear.irisScale < sad.irisScale, `害怕瞳孔缩(${fear.irisScale}) < 难过(${sad.irisScale})——应激反应`)
  check(happy.mouthForm > sad.mouthForm, `开心嘴角(${happy.mouthForm}) > 难过(${sad.mouthForm})`)
  check(excited.body > sad.body, `兴奋前倾(${excited.body}) > 难过后缩(${sad.body})`)
  check(M.faceOf('sulk', '', '').brow < M.faceOf('warm', '', '').brow, '闹别扭压眉 < 温柔抬眉')

  /* 🔴🔴 2026-11-10 真机截图抓到的真 bug（这条最贵，别删）：
   *   第一版给 sad 的 eyeOpen 是 0.45 —— 而引擎的 eyeOpen 是**上下眼睑对称收拢**，
   *   压到 0.45 看起来是"眯眼笑"，不是难过。截图里 happy / sad / scared / sulk
   *   四张脸几乎分不出来，主人看到的就是"她永远在笑"。
   *   ⇒ 难过类情绪**不许靠眯眼表达**：眼睛保持睁开，靠嘴角下垂 + 低头缩肩。
   *     眯眼只留给开心（那是真的笑）。 */
  check(sad.eyeOpen >= 0.65, `难过时眼睛仍然睁开（${sad.eyeOpen} ≥ 0.65）——眯眼会变成笑`)
  check(M.faceOf('worried', '', '').eyeOpen >= 0.65, '担心时眼睛也睁开（不眯）')
  check(M.faceOf('nervous', '', '').eyeOpen >= 0.65, '不安时眼睛也睁开')
  check(happy.eyeOpen <= 0.35, `开心才是眯眼（${happy.eyeOpen} ≤ 0.35）`)
  /* 难过 vs 开心必须在"眼 + 嘴"两个维度都反向 —— 否则截图分不出来 */
  check(happy.eyeOpen < sad.eyeOpen && happy.mouthForm > sad.mouthForm,
    '开心与难过在「眼」和「嘴」两个维度都相反（截图能分清）')
  /* ⭐ 别名：MOOD_STYLE 里 scared 那张脸配的 expression 是 'surprise'，
     不接别名就会落到 neutral ⇒ 她对着恐怖片一脸平静。 */
  check(M.faceOf('surprise', '', '').eyeOpen === M.faceOf('scared', '', '').eyeOpen,
    "别名 'surprise' 接到害怕那张脸（不落到 neutral）")
  check(M.faceOf('乱七八糟', '', '').brow === M.NEUTRAL_FACE.brow, '真不认识的标签 → 中性（不瞎猜）')
}

/* ── ② 五个人格在同一情绪下确实不一样 ── */
console.log('\n2. 五个人格长得不一样')
{
  for (const label of ['happy', 'sad', 'warm']) {
    const faces = PERSONAS.map((p) => M.faceOf(label, p, MBTI[p]))
    /* 用 9 维向量的欧氏距离衡量"两个人格差多少"——不能是 0，也不能小到看不出来 */
    let minDist = Infinity
    for (let i = 0; i < faces.length; i++) {
      for (let j = i + 1; j < faces.length; j++) {
        let s = 0
        for (const k of M.FACE_KEYS) s += (faces[i][k] - faces[j][k]) ** 2
        minDist = Math.min(minDist, Math.sqrt(s))
      }
    }
    check(minDist > 0.05, `${label}：任意两个人格差距 ≥ 0.05（实际最小 ${minDist.toFixed(3)}，不是同一张脸）`)
  }
  /* 具体特征可查：ESFP 身体最活、ENTP 眉最不对称、ESTJ 眉最压 */
  const happyBody = PERSONAS.map((p) => [p, M.faceOf('happy', p, MBTI[p]).body])
  happyBody.sort((a, b) => b[1] - a[1])
  check(happyBody[0][0] === 'esfp', `开心时身体最活的是 ESFP（实际 ${happyBody[0][0]}，body=${happyBody[0][1]}）`)
  const asym = PERSONAS.map((p) => [p, Math.abs(M.faceOf('happy', p, MBTI[p]).browAngSym)])
  asym.sort((a, b) => b[1] - a[1])
  check(asym[0][0] === 'entp', `眉最不对称的是 ENTP（实际 ${asym[0][0]}，${asym[0][1]}）`)
  const browLow = PERSONAS.map((p) => [p, M.faceOf('happy', p, MBTI[p]).brow])
  browLow.sort((a, b) => a[1] - b[1])
  check(browLow[0][0] === 'estj', `开心时眉最压的是 ESTJ（实际 ${browLow[0][0]}，${browLow[0][1]}）`)
}

/* ── ③ MBTI 的 F/T 真的有用，而且不改"这是什么表情" ── */
console.log('\n3. MBTI 的 F/T')
{
  check(M.expressOf('INFP') === 1.2, 'F 型（INFP）外露 ×1.2')
  check(M.expressOf('ESTJ') === 0.7, 'T 型（ESTJ）外露 ×0.7')
  check(M.expressOf('') === 1.0, '没写 MBTI ⇒ ×1.0（不放大也不收敛）')
  check(M.expressOf('CUSTOM') === 1.0, '自定义人格没写类型 ⇒ ×1.0')
  check(M.expressOf('乱写') === 1.0, '乱写的 MBTI ⇒ ×1.0（不猜）')

  /* F 型的情绪起伏必须比 T 型大（用"离中性有多远"衡量） */
  const dev = (f) => {
    let s = 0
    for (const k of M.SCALED_KEYS) s += Math.abs(f[k] - M.NEUTRAL_FACE[k])
    return s
  }
  for (const label of ['sad', 'happy', 'sulk']) {
    const F = dev(M.faceOf(label, '', 'INFP'))
    const T = dev(M.faceOf(label, '', 'ESTJ'))
    check(F > T, `${label}：F 型起伏(${F.toFixed(2)}) > T 型(${T.toFixed(2)})——情绪更外露`)
  }
  /* 但"形状"不能被 F/T 改：笑就是笑，不能 F 型笑到眯眼、T 型半睁 */
  const fShape = M.faceOf('happy', '', 'INFP')
  const tShape = M.faceOf('happy', '', 'ESTJ')
  check(fShape.eyeOpen === tShape.eyeOpen, 'F/T 不改变眼睛形状（笑到眯眼是"笑"，不是"强烈"）')
  check(fShape.irisScale === tShape.irisScale, 'F/T 不改变瞳孔形状')
  /* 中性不能被缩成僵脸：T 型中性仍应接近中性 */
  const tNeutral = M.faceOf('neutral', '', 'ESTJ')
  check(Math.abs(tNeutral.brow) < 0.2, `T 型中性眉仍平（${tNeutral.brow}）——不是一张僵脸`)
}

/* ── ④ 能力降级 ── */
console.log('\n4. 能力降级（新导入的形象）')
{
  /* 齐全的形象：什么都不裁 */
  const full = ['eyebrow', 'eyewhite', 'irides', 'mouth_open', 'mouth_close', 'face', 'eyelash']
  const r1 = M.degradeFace(M.faceOf('sad', 'infp', 'INFP'), full)
  check(r1.dropped.length === 0, '图层齐全 ⇒ 一个参数都不裁')
  check(M.capabilityReport(full).ok === true, '图层齐全 ⇒ 能力报告 ok')

  /* 没有眉毛：只裁 brow / browAngSym，其余保留 */
  const noBrow = ['eyewhite', 'irides', 'mouth_open', 'mouth_close', 'face']
  const r2 = M.degradeFace(M.faceOf('sad', 'infp', 'INFP'), noBrow)
  check(r2.dropped.includes('brow') && r2.dropped.includes('browAngSym'), '缺 eyebrow ⇒ 裁掉 brow / browAngSym')
  check(!r2.dropped.includes('mouthForm'), '缺 eyebrow 不影响嘴角（嘴还在）')
  check(r2.missing.includes('eyebrow'), '缺的图层名报出来（eyebrow）')
  const cap2 = M.capabilityReport(noBrow)
  check(cap2.ok === false && /eyebrow/.test(cap2.hint), '能力报告说人话：缺 eyebrow、做不了挑眉')
  check(cap2.cannot.some((x) => /挑眉/.test(x)), '面板能显示"做不了：挑眉/压眉"')

  /* 没有眼白：眼睛参数全裁，但嘴和身体照常 */
  const noEye = ['eyebrow', 'mouth_open', 'mouth_close', 'face']
  const r3 = M.degradeFace(M.faceOf('happy', '', ''), noEye)
  check(r3.dropped.includes('eyeOpen'), '缺 eyewhite ⇒ 裁掉 eyeOpen')
  check(!r3.dropped.includes('mouthOpen'), '缺 eyewhite 不影响张嘴')
  check(!r3.dropped.includes('body'), '缺 eyewhite 不影响身体（body 不依赖特定图层）')

  /* 只有嘴：irisScale 也裁 */
  const r4 = M.degradeFace(M.faceOf('happy', '', ''), ['mouth_open'])
  check(r4.dropped.includes('irisScale'), '缺 irides ⇒ 裁掉 irisScale')

  /* 没给图层信息：不裁（老形象/还没加载完，别把表情全关掉） */
  const r5 = M.degradeFace(M.faceOf('happy', '', ''), [])
  check(r5.dropped.length === 0, '还没读到图层 ⇒ 不裁（宁可多推，也别把表情全关掉）')
  check(M.capabilityReport([]).ready === false, '没图层时能力报告明确说"未知"，不谎报 ok')
}

/* ── ⑤ 页面接线（源码形状） ── */
console.log('\n5. 页面接线')
{
  const pet = read('tools/pet-page/pet.js')
  check(/let moodFace = null/.test(pet), '页面有持续的表情层 moodFace')
  check(/moodFace && moodFace\.params/.test(pet), '每帧都推情绪脸（不是只推一次）')
  check(/function faceKeyUsable/.test(pet), '页面有能力探测 faceKeyUsable')
  check(/window\.__petFaceCapability/.test(pet), '能力报告能从页面取到（__petFaceCapability）')
  check(/faceSlots = null/.test(pet), '换形象时能力缓存作废（新形象可能缺图层）')
  /* 情绪脸必须在 actionOverride 之前 —— 手动表情要能盖住它 */
  const iFace = pet.indexOf('if (moodFace && moodFace.params)')
  const iOver = pet.indexOf('if (actionOverride) {', iFace > 0 ? iFace : 0)
  check(iFace > 0 && iOver > iFace, '情绪脸在 actionOverride 之前（手动点表情能盖住情绪）')
  /* eyeOpen 必须取 min，否则眨眼闭不下去 */
  check(/tgt\.eyeOpenL = Math\.min\(tgt\.eyeOpenL, v\)/.test(pet), 'eyeOpen 取 min（眨眼时还能闭上）')
  /* mouthOpen 必须取 max，否则说话张不开嘴 */
  check(/tgt\.mouthOpen = Math\.max\(tgt\.mouthOpen, v\)/.test(pet), 'mouthOpen 取 max（说话时嘴还能张开）')

  /* 🔴🔴 2026-11-10 真机逐层实测抓到的引擎 bug（这条是整个表情系统的命门）：
   *   `mouthForm`（嘴角上扬/下撇）原来**只挂在 mouth_open 那一层**，
   *   而 mouth_open 静止时 alpha = 0（实测 mouth_open:0 / mouth_close:1）
   *   ⇒ 静息嘴是 PSD 里画死的一张小笑脸，**永远不可能**下撇，
   *     难过/别扭/担心全都只能靠眼睛表达 —— 主人看到"她一直在笑"。
   *   修法：mouthForm 同时驱动 mouth_close。 */
  check(/L\.fade === 'mouthOpen' \|\| L\.fade === 'mouthClose'/.test(pet),
    'mouthForm 同时驱动闭嘴层（否则静息嘴永远在笑）')
  /* 幅度：原来 6px 系数在嘴角只剩 ≈2px 位移（74px 宽的嘴上看不出），实测 14 才够 */
  check(/e\.mouthForm \* 14 \* FS/.test(pet), '嘴角位移幅度够大（14，实测 6 只剩 2px）')
  check(!/e\.mouthForm \* 6 \* FS/.test(pet), '旧的 6px 系数已改掉')

  const idx = read('index.js')
  /* ⭐⭐ 2026-11-20 底色层改造（主人：「你看下现在的表情对吗」）：
   *   运行时不走「情绪名 → 整脸快照」那条路了，改成 PAD → 连续插值（faceField）。
   *   这四条断言跟着改，但守的东西没变：后端真的用表情向量、状态文件带 face、
   *   face 带标签、安静时用的是慢情绪而不是一个恒成立的阈值。 */
  check(/faceField/.test(idx), '后端真的用底色层（import faceField）')
  check(/scaled\.face = field\.face/.test(idx), '状态文件里的 mood 带上 face 向量')
  check(/scaled\.faceLabel = field\.label/.test(idx), 'face 带情绪标签（页面据此判断"情绪变了没有"）')
  check(/const padForFace = /.test(idx), 'PAD 由 padForFace 统一算（场景情绪弱时用慢情绪）')
  check(/emotionExpression/.test(idx), '慢情绪单独一个字段（不再冒充 mood 的表情）')
  check(!/faceOf as faceVectorOf/.test(idx), '运行时不再按表情名查整脸（那是「害羞变挑衅」的根源）')

  /* ⭐⭐ 2026-11-10：面板兜底的 MBTI 必须跟 personas/*.json 一致。
   *   面板有两份 MBTI：后端 personaCards（权威）+ client.js 的 PERSONA_MBTI（兜底，
   *   接口没通/首次渲染用）。两份不一致 ⇒ 主人会看到"卡片先写 A、两秒后变 B"。
   *   这条按文件真值钉住，改 json 不改兜底就红。 */
  const cli = read('client.js')
  const m = cli.match(/const PERSONA_MBTI = \{([^}]*)\}/)
  check(!!m, '面板有兜底 MBTI 表（PERSONA_MBTI）')
  if (m) {
    const pairs = [...m[1].matchAll(/(\w+)\s*:\s*'([A-Z]{4})'/g)].map((x) => [x[1], x[2]])
    check(pairs.length === 5, `兜底表覆盖 5 个内置人格（实际 ${pairs.length}）`)
    let mismatch = []
    for (const [id, want] of pairs) {
      const doc = JSON.parse(read('personas/' + id + '.json'))
      const got = String(doc.mbti || '').toUpperCase()
      if (got !== want) mismatch.push(`${id}: 兜底=${want} json=${got}`)
    }
    check(mismatch.length === 0, '兜底 MBTI 跟 personas/*.json 完全一致' + (mismatch.length ? '：' + mismatch.join(';') : ''))
  }
  /* F/T 的外露系数也要跟后端一致（1.2 / 0.7） */
  check(/MBTI_EXPRESS_TEXT = \{ F: 1\.2, T: 0\.7 \}/.test(cli), '面板兜底的 F/T 外露系数跟后端一致（1.2 / 0.7）')
  check(M.expressOf('INFP') === 1.2 && M.expressOf('ESTJ') === 0.7, '后端系数也是 1.2 / 0.7（两边对得上）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 表情向量/人格偏好/MBTI/能力降级 有一处没接上。')
  process.exit(1)
}
console.log('表情向量全过 ✅')
