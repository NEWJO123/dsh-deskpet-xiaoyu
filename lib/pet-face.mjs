// lib/pet-face.mjs —— 情绪 → 表情参数向量（+ 人格偏好 + MBTI 幅度）
// ============================================================================
// 主人 2026-11-10：「五种人笑起来要不一样」「MBTI 是不是也要写出来」
//
// ## 这层解决什么
//   以前"情绪写在脸上"只有一条路：`mood.style.expression` 给一个**表情名**
//   （'happy' / 'sad' / …），页面拿名字去别名表里找该人格身上有没有这个表情，
//   找到就**整体套用**那一组参数，找不到就没有脸。
//   ⇒ 三个毛病：
//     ① 表情名是一张"整脸快照"，无法表达强度（微微难过和非常难过长一样）
//     ② 人格之间的差别只能靠"换一张表情表"，改不了"同一情绪下的幅度"
//     ③ 别名表映射粗糙（sad 会退到 report、happy 会退到 nod）
//
//   现在多一条路：情绪 → **9 个连续参数的向量**（eyeOpen / brow / browAngSym /
//   mouthOpen / mouthForm / irisScale / body / angleZ / angleX），
//   再叠人格偏好，再按 MBTI 的 F/T 缩放"离中性有多远"。
//   ⇒ 强度可调、人格可辨、MBTI 真的影响她怎么表现。
//
// ## 铁律
//   · 只给**引擎本来就有**的参数（PARAM_RANGES 里的键），不新造参数。
//   · 所有值最后都被钳进各自合法范围（钳制用 PARAM_RANGES 同源的一张表）。
//   · 纯函数、不读盘、不 import 项目内其它文件 —— 可单测。
// ============================================================================

/** 9 个表情参数（顺序固定，方便测试和文档对照） */
export const FACE_KEYS = [
  'eyeOpen', 'brow', 'browAngSym', 'mouthOpen', 'mouthForm',
  'irisScale', 'body', 'angleZ', 'angleX',
]

/**
 * 中性脸 = 引擎默认待机（P_DEFAULTS 的那几个值）。
 * ⚠️ 这是"基准"，所有情绪的数值都是**绝对值**，不是增量 ——
 *    增量会让"连续两次同一情绪"越叠越夸张（旧实现就有这个毛病）。
 */
export const NEUTRAL_FACE = {
  eyeOpen: 1, brow: 0, browAngSym: 0, mouthOpen: 0, mouthForm: 0,
  irisScale: 1, body: 0, angleZ: 0, angleX: 0,
}

/**
 * 情绪 → 脸。
 *
 * ## ⚠️ 这些数值是按**这套素材实际能表现什么**调的，不是照教科书抄的
 *   2026-11-10 真机逐层实测（截图 + fadeAlpha + anchors）发现两件事，
 *   直接决定了下面每个数字的取法：
 *
 *   ① **眉毛被前发完全挡住**（front hair 在最上层，eyebrow 在它下面）。
 *      ⇒ brow / browAngSym 在**这套形象上几乎看不见**。
 *        它们仍然保留（换一套露眉的形象就有用），但不能当主要信号。
 *
 *   ② 引擎的 eyeOpen 是**上下眼睑对称收拢**（都朝 closeY 靠）。
 *      ⇒ eyeOpen 一低，看起来就是"眯眼笑"，**不是**难过。
 *        实测：eyeOpen 0.45 的"难过"和"开心"截图几乎分不出来。
 *
 *   ⇒ 所以这套形象上真正可读的信号只有三个，下面按这个排序取数：
 *      · **嘴（mouthForm）** —— 最清楚。正 = 笑，负 = 嘴角下垂（2026-11-10 修好）
 *      · **姿态（angleZ / body / angleX）** —— 低头、缩肩、偏头，非常明显
 *      · **眼（eyeOpen / irisScale）** —— 只用来做"笑到眯眼"和"吓到睁大"两端
 *   难过/担心/别扭这类**不靠眯眼**表达：眼睛保持睁开（0.7~0.8），
 *   靠嘴角下垂 + 低头 + 缩肩。眯眼留给开心。
 *
 * ## 依据（FACS 的 AU 编号，仍然是按人脸肌肉来的，只是挑了能看见的那几个）
 *   AU1 眉内侧抬 → browAngSym  · AU4 压眉 → brow 负
 *   AU6 眼轮匝肌（笑眯眼）→ eyeOpen 低
 *   AU12 嘴角上扬 → mouthForm 正 · AU15 嘴角下压 → mouthForm 负
 *   AU20 唇拉伸 → mouthForm 极端值 · AU26 下颌下降 → mouthOpen
 *   AU1+2+5 恐惧（睁大+眉抬+上睑抬）→ eyeOpen > 1
 */
export const MOOD_FACE = {
  /* 平静：几乎就是待机，只留一点点"放松"的痕迹 */
  calm: { eyeOpen: 0.88, brow: 0.04, browAngSym: 0, mouthOpen: 0, mouthForm: 0.10, irisScale: 1, body: 0, angleZ: 0.03, angleX: 0 },
  /* 温柔：眯眼 + 嘴角上扬 —— 她看你时的默认表情 */
  warm: { eyeOpen: 0.62, brow: 0.30, browAngSym: 0, mouthOpen: 0.10, mouthForm: 0.55, irisScale: 1.05, body: 0.08, angleZ: 0.12, angleX: 0.04 },
  /* 开心：笑到眯眼 + 嘴角大幅上扬（这是"眯眼"唯一该用的地方）
   * ⚠️ mouthForm 取 0.72 而不是 0.85：F 型 ×1.2 + INFP 的 +0.10 ⇒ 0.984，
   *    刚好在 ±1 内；取 0.85 会算到 1.14 → 钳成 1.0，INFP 和 ESFP 的嘴一模一样。 */
  happy: { eyeOpen: 0.25, brow: 0.45, browAngSym: 0, mouthOpen: 0.30, mouthForm: 0.72, irisScale: 1.05, body: 0.22, angleZ: 0.08, angleX: 0 },
  /* 松口气：眼半闭 + 嘴角轻扬 + 肩松了 */
  relieved: { eyeOpen: 0.55, brow: 0.18, browAngSym: 0, mouthOpen: 0.12, mouthForm: 0.40, irisScale: 1.02, body: 0.05, angleZ: 0.10, angleX: 0 },
  /* 兴奋：眼睁大 + 嘴张开 + 身体前倾 */
  excited: { eyeOpen: 0.85, brow: 0.55, browAngSym: 0, mouthOpen: 0.55, mouthForm: 0.65, irisScale: 1.12, body: 0.35, angleZ: 0.10, angleX: 0 },
  /* 难过：**眼睛保持睁开**（眯眼会变成笑）+ 嘴角明显下垂 + 低头缩肩 */
  sad: { eyeOpen: 0.72, brow: -0.55, browAngSym: 0, mouthOpen: 0.04, mouthForm: -0.62, irisScale: 0.95, body: -0.18, angleZ: -0.22, angleX: 0 },
  /* 担心：眼略睁（在留意）+ 嘴角下垂 + 微微后缩 */
  worried: { eyeOpen: 0.80, brow: -0.42, browAngSym: 0.22, mouthOpen: 0.08, mouthForm: -0.45, irisScale: 1.04, body: -0.10, angleZ: -0.12, angleX: 0.06 },
  /* 不安：比担心更绷紧 —— 偏头 + 嘴角更紧 */
  nervous: { eyeOpen: 0.76, brow: -0.35, browAngSym: 0.25, mouthOpen: 0.08, mouthForm: -0.38, irisScale: 1.02, body: -0.08, angleZ: -0.06, angleX: 0.10 },
  /* 害怕：眼睁到最大 + 瞳孔缩 + 张嘴 + 后缩（应激） */
  scared: { eyeOpen: 1.10, brow: 0.70, browAngSym: 0.30, mouthOpen: 0.35, mouthForm: -0.30, irisScale: 0.78, body: -0.22, angleZ: -0.10, angleX: 0.10 },
  /* 闹别扭：半眯 + 嘴角撇 + 扭头（撇 + 扭头是主信号） */
  sulk: { eyeOpen: 0.55, brow: -0.62, browAngSym: -0.35, mouthOpen: 0, mouthForm: -0.55, irisScale: 1, body: -0.10, angleZ: -0.16, angleX: 0 },
  /* 害羞：眼半闭 + 嘴角微扬 + 明显低头偏头（低头是主信号） */
  shy: { eyeOpen: 0.48, brow: -0.28, browAngSym: 0, mouthOpen: 0.08, mouthForm: 0.35, irisScale: 1.06, body: 0.06, angleZ: 0.22, angleX: 0.06 },
  /* 中性：完全不动（保持待机脸） */
  neutral: { ...NEUTRAL_FACE },
}

/**
 * 情绪名别名 → MOOD_FACE 的键。
 *
 * ⚠️ 为什么需要：进到 faceOf 的标签有三个来源，词汇不完全一致
 *   ① 场景情绪 `mood.label`（MOOD_STYLE 的键：scared/nervous/sad/warm/excited/
 *      relieved/calm/neutral）
 *   ② 慢情绪 `emotion.expression()`（EXPRESSION_IDS：happy/warm/neutral/worried/
 *      sad/sulk/shy）
 *   ③ 表情名 `mood.style.expression`（MOOD_STYLE 里 scared 那张脸配的是 'surprise'）
 *   把 ③ 的 'surprise' 接到"害怕"那张脸 —— 否则它会落到 neutral，
 *   她就会对着恐怖片一脸平静（比没表情更糟）。
 */
export const FACE_ALIAS = {
  surprise: 'scared',
}

/** 每个参数允许的范围（跟引擎 PARAM_RANGES 同源，这里只收本模块用到的 9 个）。
 *  ⚠️ eyeOpen 下限留 **0**：官方 smile 预设本身就是 eyeOpenL/R = 0（笑到眯眼）。
 *     下限抬高会把"眯眼笑"改成"半睁眼"，那不是笑。 */
export const FACE_RANGE = {
  eyeOpen: [0, 1.2], brow: [-1, 1], browAngSym: [-1, 1],
  mouthOpen: [0, 1], mouthForm: [-1, 1], irisScale: [0.5, 1.3],
  body: [-1, 1], angleZ: [-1, 1], angleX: [-1, 1],
}

/**
 * 哪些参数参与 MBTI 的 F/T 外露缩放。
 *
 * ⚠️ 这是一条**故意的分界**（踩过一次才想明白）：
 *   · `eyeOpen` / `irisScale` 是**形状**（笑到眯眼、害怕瞳孔缩）——
 *     它们是"这个表情长什么样"，不是"有多强烈"。缩放形状会把
 *     "笑到眯眼"改成"半睁眼"，脸就不像笑了。
 *   · `brow` / `browAngSym` / `mouthForm` / `mouthOpen` / `body` / `angleZ`
 *     是**强度**——同一张脸，F 型眉抬得更高、嘴角翘得更明显，T 型收着。
 *   ⇒ 只缩放后者。这样 F 型比 T 型"情绪更写在脸上"，
 *     而两个人笑起来都是笑，不会变成两种表情。
 */
export const SCALED_KEYS = ['brow', 'browAngSym', 'mouthOpen', 'mouthForm', 'body', 'angleZ']

/**
 * 人格偏好：**同一个情绪，五个人长得不一样**。
 *
 * ## 两种偏好，语义不同（别混）
 *   · `add`  —— **强度类**偏移（brow / browAngSym / mouthForm / mouthOpen /
 *               body / angleZ / angleX）。加在情绪基准上，参与 F/T 缩放。
 *               含义："同一情绪下，她抬眉抬得更多 / 嘴角翘得更明显"。
 *   · `mul`  —— **形状类**倍数（eyeOpen / irisScale）。乘在情绪基准上，**不**参与
 *               F/T 缩放。含义："她的瞳孔天生比基准大一点 / 眼睛天生更圆"。
 *               用乘法是因为形状是"比例"不是"差值"：加法会让 ESFP 的
 *               irisScale 在兴奋时直接顶到引擎上限（实测 1.344 → 钳成 1.3），
 *               乘法得到 1.26，永远落在合法区间里，而且大小关系稳定。
 *
 * 数值都刻意小（add ≤0.35、mul ∈ [0.92, 1.10]）：改的是"人味"，不是"换脸"。
 */
export const PERSONA_FACE = {
  /* 治愈小鱼 INFP：眼睛偏软、眉略抬、嘴角更上扬、头更常偏 —— 软绵绵 */
  infp: { add: { brow: 0.10, mouthForm: 0.10, angleZ: 0.10 }, mul: { eyeOpen: 0.92 } },
  /* 毒舌本鱼 ENTP：眉一高一低（browAngSym）、瞳孔小一点（看着更"审视"） */
  entp: { add: { browAngSym: 0.35, brow: -0.06 }, mul: { irisScale: 0.97 } },
  /* 元气小鱼 ESFP：眼更圆、嘴张更大、身体更活、瞳孔更大（星星眼） */
  esfp: { add: { mouthOpen: 0.20, body: 0.25 }, mul: { eyeOpen: 1.08, irisScale: 1.06 } },
  /* 维修工小鱼 ISTJ：收敛 —— 眼略闭、眉压、嘴角不动、身体稳 */
  istj: { add: { brow: -0.10, mouthForm: -0.15, body: -0.10 }, mul: { eyeOpen: 0.96 } },
  /* 法官小鱼 ESTJ：更硬 —— 眉压到底、嘴几乎不上扬、头不偏 */
  estj: { add: { brow: -0.20, mouthForm: -0.25, angleX: -0.10, angleZ: -0.05 }, mul: {} },
}

/**
 * MBTI 的 F/T 维度 → 情绪外露幅度。
 *   F（情感型）情绪写在脸上更明显；T（思考型）收着。
 *   ⚠️ 只缩放"离中性有多远"，中性本身不动 —— 否则 T 型会变成一张僵脸。
 */
export const MBTI_EXPRESS = {
  F: 1.2,
  T: 0.7,
  /* 没指定 / 自定义但没写类型：不放大也不收敛 */
  '': 1.0,
  CUSTOM: 1.0,
}

const clamp = (v, a, b) => (v < a ? a : (v > b ? b : v))
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)

/**
 * ⭐⭐ 2026-11-20 底色层：PAD → 脸的**连续插值**（不再"命中一个表情名就锁死"）。
 *
 * ## 为什么必须换掉"表情名"那条路（主人 2026-11-20：「你看下现在的表情对吗」）
 *   原来只有一条路：PAD → 离散标签（happy/shy/calm…）→ 该标签的整脸快照。
 *   真机抓到的两个后果：
 *     ① `emotion.expression()` 里有一条 `closeness >= 0.85 && arousal < 0.15 → shy`。
 *        closeness 只会往上走 ⇒ 主人聊久了这条**恒成立** ⇒ 她安静时永远是害羞脸
 *        （半闭眼 + 低头）。而 mood 的 label 明明是 calm。
 *     ② 离散标签一旦命中就整张脸换掉，中间强度无法表达：微微难过和非常难过一样。
 *   ⇒ 现在底色层是**锚点加权插值**：PAD 落在哪几个锚点中间，就按距离混合那几张脸。
 *     没有"命中就锁死"，平静就是平静；害羞只有 dominance 真的很低时才占主导。
 *
 * ## 锚点的 PAD 坐标是**可解释的**，不是调出来的魔法数
 *   valence  = 好受/难受（-1..1）
 *   arousal  = 激动程度（0..1）
 *   dominance= 有底气/没底气（-1..1）← 害羞、别扭、害怕都靠它，不再靠 closeness
 *
 * ⚠️ 锚点的 face 直接复用 MOOD_FACE 那张表：数值是 2026-11-10 按这套素材
 *    逐层实测调过的（眉毛被前发挡住、eyeOpen 对称收拢），不能另编一套。
 */
export const FACE_ANCHORS = [
  { id: 'calm', pad: [0.05, 0.10, 0.10], face: MOOD_FACE.calm },
  { id: 'relieved', pad: [0.45, 0.18, 0.05], face: MOOD_FACE.relieved },
  { id: 'warm', pad: [0.55, 0.25, 0.20], face: MOOD_FACE.warm },
  { id: 'happy', pad: [0.65, 0.70, 0.30], face: MOOD_FACE.happy },
  { id: 'excited', pad: [0.60, 0.90, 0.40], face: MOOD_FACE.excited },
  /* 下面这五个的 dominance 都是负的 —— 这就是"难受/没底气"的唯一来源 */
  { id: 'sad', pad: [-0.60, 0.20, -0.30], face: MOOD_FACE.sad },
  { id: 'sulk', pad: [-0.50, 0.35, -0.20], face: MOOD_FACE.sulk },
  { id: 'worried', pad: [-0.45, 0.50, -0.35], face: MOOD_FACE.worried },
  { id: 'nervous', pad: [-0.30, 0.65, -0.50], face: MOOD_FACE.nervous },
  { id: 'scared', pad: [-0.70, 0.85, -0.60], face: MOOD_FACE.scared },
  /* 害羞：valence 略正、arousal 不高、**dominance 很低**。
   * ⚠️ 它的 dominance 是 -0.75，比害怕还低 —— 这是故意的：
   *   害羞不是"难受"，是"没底气"。所以只要 dominance 不为负，它永远抢不到主导。 */
  { id: 'shy', pad: [0.15, 0.20, -0.75], face: MOOD_FACE.shy },
]

/* 只混最近几个锚点：混太多会被远处的锚点"洗"成一张平均脸，人格差异全没了。 */
const ANCHOR_TOPK = 3
/* 距离的软化项：PAD 正好落在某个锚点上时不会除零，也不会让一个锚点独占 100%。 */
const ANCHOR_EPS = 0.02
/* 权重指数：越大越"认最近的锚点"，越小越"平均"。1.5 实测既能过渡又不糊。 */
const ANCHOR_POW = 1.5

/** 三个 PAD 分量的合法范围（跟 MOOD_TARGET / emotion 的取值一致）。 */
const PAD_RANGE = { valence: [-1, 1], arousal: [0, 1], dominance: [-1, 1] }

const padOf = (pad) => {
  const p = pad && typeof pad === 'object' ? pad : {}
  return {
    valence: clamp(num(p.valence, 0), ...PAD_RANGE.valence),
    arousal: clamp(num(p.arousal, 0), ...PAD_RANGE.arousal),
    dominance: clamp(num(p.dominance, 0), ...PAD_RANGE.dominance),
  }
}

/**
 * PAD → 各锚点的权重（已归一化，从大到小）。
 * @returns {{weights:{id:string,w:number}[], pad:object}}
 */
export function faceWeights(pad) {
  const p = padOf(pad)
  const scored = FACE_ANCHORS.map((a) => {
    const dv = p.valence - a.pad[0]
    const da = p.arousal - a.pad[1]
    const dd = p.dominance - a.pad[2]
    const d2 = dv * dv + da * da + dd * dd
    return { id: a.id, d2, w: Math.pow(d2 + ANCHOR_EPS, -ANCHOR_POW) }
  }).sort((x, y) => y.w - x.w).slice(0, ANCHOR_TOPK)
  const sum = scored.reduce((s, x) => s + x.w, 0) || 1
  return { weights: scored.map((x) => ({ id: x.id, w: x.w / sum })), pad: p }
}

/** 情绪基准脸（9 参数，未叠人格/MBTI）—— 底色层的"原始输出"。 */
export function baseFaceField(pad) {
  const { weights } = faceWeights(pad)
  const out = {}
  for (const key of FACE_KEYS) {
    let v = 0
    for (const { id, w } of weights) {
      const a = FACE_ANCHORS.find((x) => x.id === id)
      v += num(a && a.face ? a.face[key] : NEUTRAL_FACE[key], NEUTRAL_FACE[key]) * w
    }
    out[key] = v
  }
  return out
}

/** 叠人格偏好 + MBTI 外露幅度（跟 faceOf 完全同一套后处理，别写第二份）。 */
function applyPref(base, personaId, mbti) {
  const pref = PERSONA_FACE[String(personaId || '').toLowerCase()] || null
  const k = expressOf(mbti)
  const out = {}
  for (const key of FACE_KEYS) {
    const b = num(base[key], NEUTRAL_FACE[key])
    const [lo, hi] = FACE_RANGE[key] || [-1.5, 1.5]
    if (key === 'eyeOpen' || key === 'irisScale') {
      const mul = pref && pref.mul ? num(pref.mul[key], 1) : 1
      out[key] = Math.round(clamp(b * mul, lo, hi) * 1000) / 1000
      continue
    }
    const add = pref && pref.add ? num(pref.add[key], 0) : 0
    const withPref = b + add
    const n = NEUTRAL_FACE[key]
    const scaled = SCALED_KEYS.includes(key) ? n + (withPref - n) * k : withPref
    out[key] = Math.round(clamp(scaled, lo, hi) * 1000) / 1000
  }
  return out
}

/**
 * ⭐⭐ 底色层主入口：PAD → 9 参数（人格偏好 + MBTI 已叠好）。
 * @param {{valence?:number,arousal?:number,dominance?:number}} pad
 * @param {string} [personaId]
 * @param {string} [mbti]
 * @returns {{face:object, label:string, weights:{id:string,w:number}[]}}
 *   label = 主导锚点名（只用于日志/面板"她现在是什么脸"，不参与计算）
 */
export function faceField(pad, personaId, mbti) {
  const { weights } = faceWeights(pad)
  const base = baseFaceField(pad)
  return {
    face: applyPref(base, personaId, mbti),
    label: weights.length ? weights[0].id : 'calm',
    weights,
  }
}

/** 从 MBTI 串里取外露系数（'INFP' → F → 1.2；'ESTJ' → T → 0.7）。 */
export function expressOf(mbti) {
  const s = String(mbti || '').trim().toUpperCase()
  if (!s) return MBTI_EXPRESS['']
  /* 只看第三个字母（F/T）；不是四字母就当没指定，不猜 */
  if (s.length !== 4) return MBTI_EXPRESS[s] ?? MBTI_EXPRESS['']
  const ft = s[2]
  return MBTI_EXPRESS[ft] ?? MBTI_EXPRESS['']
}

/**
 * 情绪 + 人格 + MBTI → 9 个引擎参数。
 *
 * @param {string} label   情绪标签（MOOD_FACE 的键；未知 → neutral）
 * @param {string} [personaId] 人格 id（PERSONA_FACE 的键；未知 → 不加偏好）
 * @param {string} [mbti]  MBTI 串（如 'INFP'）；空/未知 → 不缩放
 * @returns {{eyeOpen:number,brow:number,browAngSym:number,mouthOpen:number,
 *            mouthForm:number,irisScale:number,body:number,angleZ:number,angleX:number}}
 */
export function faceOf(label, personaId, mbti) {
  const raw = String(label || 'neutral')
  const key = MOOD_FACE[raw] ? raw : (FACE_ALIAS[raw] && MOOD_FACE[FACE_ALIAS[raw]] ? FACE_ALIAS[raw] : 'neutral')
  const base = MOOD_FACE[key] || MOOD_FACE.neutral
  const pref = PERSONA_FACE[String(personaId || '').toLowerCase()] || null
  const k = expressOf(mbti)
  const out = {}
  for (const key of FACE_KEYS) {
    const b = num(base[key], NEUTRAL_FACE[key])
    const [lo, hi] = FACE_RANGE[key] || [-1.5, 1.5]
    /* 形状类（eyeOpen / irisScale）：**乘法**倍数，不做 F/T 缩放。
       形状是"比例"不是"差值"，乘法保证永远落在合法区间内。 */
    if (key === 'eyeOpen' || key === 'irisScale') {
      const mul = pref && pref.mul ? num(pref.mul[key], 1) : 1
      out[key] = Math.round(clamp(b * mul, lo, hi) * 1000) / 1000
      continue
    }
    /* 强度类：人格加法 → 再按 F/T 缩放"离中性有多远"。
       顺序不能反：先加人格偏好（人格是"谁"，不该被 MBTI 抹掉），
       再缩放（MBTI 决定"情绪外露多少"）。 */
    const add = pref && pref.add ? num(pref.add[key], 0) : 0
    const withPref = b + add
    const n = NEUTRAL_FACE[key]
    const scaled = SCALED_KEYS.includes(key) ? n + (withPref - n) * k : withPref
    out[key] = Math.round(clamp(scaled, lo, hi) * 1000) / 1000
  }
  return out
}

/**
 * ⭐ 能力降级：某个参数**依赖的图层**不存在时，这个参数是死的
 *   （推它上去也不会动，只会让人以为"表情坏了"）。
 *
 * 图层 → 参数 的依赖关系（照 rigger.js 的 ALIAS_GROUPS 实际用法）：
 *   eyebrow      → brow / browAngSym
 *   eyewhite     → eyeOpen（没有眼白就没有"睁眼闭眼"）
 *   irides       → irisScale
 *   mouth        → mouthOpen / mouthForm
 *   其余（body / angleZ / angleX）只要有人形就有效，不依赖特定图层。
 */
export const FACE_NEEDS = {
  brow: ['eyebrow'],
  browAngSym: ['eyebrow'],
  eyeOpen: ['eyewhite'],
  irisScale: ['irides'],
  mouthOpen: ['mouth_open', 'mouth_close'],
  mouthForm: ['mouth_open', 'mouth_close'],
}

/**
 * 按"实际有哪些图层"裁掉做不出来的参数。
 *
 * @param {object} face  faceOf() 的结果
 * @param {string[]} slots  这套形象真实存在的图层槽位（rigger 的 baseName 归一化名）
 * @returns {{face:object, dropped:string[], missing:string[]}}
 *   face    = 裁过的参数（做不出来的键被删掉，页面就不会推死参数）
 *   dropped = 被删掉的参数名
 *   missing = 缺的图层名（给面板说人话用）
 */
export function degradeFace(face, slots) {
  const has = new Set((Array.isArray(slots) ? slots : []).map((s) => String(s || '').toLowerCase()))
  /* 没有任何图层信息 ⇒ 不裁（老形象/还没加载完时保持原样，别把表情全关掉） */
  if (!has.size) return { face: { ...(face || {}) }, dropped: [], missing: [] }
  const out = {}
  const dropped = []
  const missing = []
  for (const key of Object.keys(face || {})) {
    const need = FACE_NEEDS[key]
    if (!need) { out[key] = face[key]; continue }
    if (need.some((n) => has.has(n))) { out[key] = face[key]; continue }
    dropped.push(key)
    for (const n of need) if (!missing.includes(n)) missing.push(n)
  }
  return { face: out, dropped, missing }
}

/**
 * 能力报告（面板显示用）：这套形象能做哪些表情、缺什么。
 *
 * @param {string[]} slots 图层槽位
 * @returns {{ok:boolean, can:string[], cannot:string[], missing:string[], hint:string}}
 */
export function capabilityReport(slots) {
  const has = new Set((Array.isArray(slots) ? slots : []).map((s) => String(s || '').toLowerCase()))
  if (!has.size) {
    return { ok: false, ready: false, can: [], cannot: [], missing: [], hint: '还没读到这套形象的图层，表情能力未知。' }
  }
  const probe = faceOf('warm', '', '')
  const { dropped, missing } = degradeFace(probe, slots)
  const can = []
  const cannot = []
  for (const key of FACE_KEYS) {
    if (!FACE_NEEDS[key]) continue
    if (dropped.includes(key)) cannot.push(key); else can.push(key)
  }
  const LABEL = {
    brow: '挑眉/压眉', browAngSym: '一边眉挑起来', eyeOpen: '睁眼/眯眼',
    irisScale: '瞳孔缩放', mouthOpen: '张嘴', mouthForm: '嘴角上扬/下撇',
  }
  const ok = cannot.length === 0
  const hint = ok
    ? '这套形象表情齐全，能做出全部情绪表情。'
    : `这套形象缺 ${missing.join('、')}，做不了：${cannot.map((k) => LABEL[k] || k).join('、')}。其余表情照常。`
  return {
    ok,
    ready: true,
    can: can.map((k) => LABEL[k] || k),
    cannot: cannot.map((k) => LABEL[k] || k),
    missing,
    hint,
  }
}

export default { FACE_KEYS, NEUTRAL_FACE, MOOD_FACE, PERSONA_FACE, FACE_RANGE, FACE_NEEDS, faceOf, degradeFace, capabilityReport, expressOf }
