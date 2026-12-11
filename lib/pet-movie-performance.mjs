// lib/pet-movie-performance.mjs —— 电影陪看的“活人表演层”（纯逻辑，可离线单测）
// ============================================================================
// 这一层不读画面、不调模型、不发弹幕。它只回答三件事：
//   ① 预处理出来的 beat 里，哪些是“她可以聊的”；
//   ② 以当前人格/情绪/关系，她此刻想不想说、大概说几句；
//   ③ 模型返回的 JSON 怎么清洗成可编排的台词。
//
// 核心原则（主人 2026-11-04）：
//   「我要的是一个活生生的人在陪我。」
//   所以：预处理只存“理解/角度”，不存最终台词；台词必须在播放时按
//   当前人格、情绪、主人状态即兴生成。这里不提供任何预设句模板。
// ============================================================================

import { densityProfile, densityLineCount, densityMaxLines } from './pet-movie-density.mjs?v=1'

export const MOVIE_PERFORMANCE_SCHEMA = 'deskpet-movie-performance/v1'
export const MOVIE_KNOWLEDGE_SCHEMA = 'deskpet-movie-knowledge/v1'

const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const clamp01 = (v) => Math.max(0, Math.min(1, num(v, 0)))
const clean = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const round2 = (v) => Math.round(num(v, 0) * 100) / 100

const KIND_IMPORTANCE = {
  dark: 0.78,
  loud: 0.82,
  dense: 0.64,
  action: 0.64,
  quiet: 0.08,
  normal: 0.32,
  scene: 0.32,
}

/** 当前人格的“可执行小传”。不是把整份 JSON 塞给模型，只取会影响表演的字段。 */
export function personaKernel(persona = {}) {
  const p = persona && typeof persona === 'object' ? persona : {}
  const mind = p.mind && typeof p.mind === 'object' ? p.mind : {}
  const live = p.live && typeof p.live === 'object' ? p.live : {}
  return {
    id: clean(p.id || '', 40),
    name: clean(p.name || live.selfName || '小鱼', 40),
    desc: clean(p.desc || '', 160),
    chatStyle: clean(p.chat_style || '', 160),
    selfName: clean(live.selfName || p.name || '小鱼', 20),
    hobbies: Array.isArray(p.hobbies) ? p.hobbies.map((x) => clean(x, 20)).filter(Boolean).slice(0, 8) : [],
    focus: clean(mind.focus || '主人的状态和感受', 80),
    chattiness: clamp01(mind.chattiness ?? 0.55),
    curiosity: clamp01(mind.curiosity ?? 0.6),
    caution: clamp01(mind.caution ?? 0.45),
  }
}

/* ── 事实包：所有视频类型共用的事实/身份/不确定边界 ───────────────────── */
export const MOVIE_FACT_SCHEMA = 'deskpet-movie-facts/v1'

const COLOR_CHARS = '红橙黄绿青蓝紫粉黑灰棕白金银'
const CLOTHING_NOUNS = [
  ['top', /(上衣|外衣|衬衫|T恤|短袖|长袖|衫|衣)/],
  ['outer', /(外袍|袍子|袍|外套|披风|斗篷|铠甲|盔甲|战甲|甲)/],
  ['bottom', /(长裤|短裤|裤子|裤|长裙|短裙|裙)/],
  ['hem', /(衣摆|下摆|长摆|裙摆|飘带|腰带|金带|带)/],
  ['shoes', /(长靴|高跟鞋|靴|鞋)/],
  ['hair', /(头发|长发|短发|发)/],
  ['dress', /(连衣裙|旗袍|汉服|古装|舞衣)/],
]

/** 提取“颜色 + 衣服部位”，只认紧挨着衣服名词的颜色，避免把背景颜色当成衣服颜色。 */
export function extractClothingFacts(text = '') {
  const s = String(text || '')
  const out = []
  const re = new RegExp(`([${COLOR_CHARS}])(?:色)?`, 'g')
  let m
  while ((m = re.exec(s))) {
    const tail = s.slice(m.index + m[0].length, m.index + m[0].length + 6)
    /* 颜色和衣服名词必须紧挨着；跨过标点的颜色不能算到人物衣着上。 */
    const after = tail.split(/[，。；、！？,.!?：:\s]/)[0] || ''
    let slot = ''
    let noun = ''
    for (const [key, reNoun] of CLOTHING_NOUNS) {
      const hit = after.match(reNoun)
      if (hit) { slot = key; noun = hit[1] || hit[0]; break }
    }
    if (!slot) continue
    out.push({ slot, noun, color: m[1], raw: `${m[0]}${noun}`.slice(0, 12), at: m.index })
  }
  return out
}

const sameClothing = (a, b) => String(a?.slot || '') === String(b?.slot || '') && String(a?.color || '') === String(b?.color || '')

/** 事实文本也要去掉“女子/男子”这种档案词，避免模型照抄进台词。 */
const sanitizeVisibleText = (text = '') => String(text || '')
  .replace(/画面中央(?:女子|男子)/g, '画面中央的人')
  .replace(/女子|男子/g, '画面里的人')
  .replace(/该名|这名|那名/g, '')
  .replace(/\s+/g, ' ')
  .trim()

/** 把索引段/格变成事实包；没有证据的地方宁可为空，也不把 label 当事实。 */
export function buildFactPack(beat = {}, opt = {}) {
  const b = beat && typeof beat === 'object' ? beat : {}
  const identityIn0 = opt.identity || b.identity || {}
  const untrusted = b.unverified === true || b.verified === false
    || (String(b.source || '') === 'live-jit' && b.verified !== true)
  if (untrusted) {
    return {
      schema: MOVIE_FACT_SCHEMA,
      beatId: clean(b.id || '', 80),
      time: { t0: num(b.t0, 0), t1: num(b.t1, 0) },
      scene: { text: '', label: '' },
      subjects: [],
      identity: {
        title: clean(identityIn0.title || identityIn0.workTitle || '', 160),
        ownerName: clean(identityIn0.ownerName || identityIn0.creatorName || '', 80),
        description: clean(identityIn0.description || identityIn0.desc || '', 200),
        declaredName: clean(identityIn0.declaredName || '', 80),
        appearsInVideo: identityIn0.appearsInVideo === true ? true : null,
        known: Boolean(identityIn0.declaredName),
        source: clean(identityIn0.source || '', 80),
      },
      uncertain: ['当前画面没有可信采集'],
      labelTrust: false,
      labelConflict: false,
      facts: [],
      verified: false,
    }
  }
  const rawFactText = (Array.isArray(b.facts) ? b.facts : [])
    .map((f) => String(typeof f === 'string' ? f : (f?.text || '')).trim())
    .filter(Boolean).join('；')
  const sourceText = clean(b.evidence || b.note || rawFactText || '', 260)
  const label = clean(b.label || '', 80)
  const sourceClothing = extractClothingFacts(sourceText)
  const labelClothing = extractClothingFacts(label)
  const structuredPeople = (Array.isArray(b.people) ? b.people : []).slice(0, 6).map((p, i) => ({
    id: clean(p?.id || `p${i + 1}`, 20),
    type: 'person',
    ref: clean(p?.ref || '画面里的人', 24),
    attributes: {
      clothing: (Array.isArray(p?.clothing) ? p.clothing : []).flatMap((x) => extractClothingFacts(x)),
    },
    evidence: clean(p?.evidence || '', 100),
    confidence: 0.8,
  })).filter((p) => p.ref || p.attributes.clothing.length)
  const allClothing = [...structuredPeople.flatMap((p) => p.attributes.clothing), ...sourceClothing]
  const labelConflict = labelClothing.some((x) => !allClothing.some((y) => sameClothing(x, y)))
  const labelNarrator = /(女子|男子|该名|这名|那名|画面中|只见)/.test(label)
  const sceneText = sanitizeVisibleText(sourceText || label || '')
  const whoText = [sourceText, label].filter(Boolean).join('；')
  const ref = /(她|女孩|女生|女子|女性|姐姐|舞者)/.test(whoText) ? '她'
    : /(他|男孩|男生|男子|男性|哥哥)/.test(whoText) ? '他'
      : /(猫|狗|动物|宠物)/.test(whoText) ? '它'
        : /(角色|人物)/.test(whoText) ? '这个角色'
          : '画面里的主体'
  const subjectType = /(猫|狗|动物|宠物)/.test(whoText) ? 'animal'
    : /(她|他|人物|角色|女孩|男孩|女生|男生|女子|男子|舞者|姐姐|哥哥)/.test(whoText) ? 'person'
      : 'object'
  const identityIn = opt.identity || b.identity || {}
  const ownerName = clean(identityIn.ownerName || identityIn.creatorName || '', 80)
  const description = clean(identityIn.description || identityIn.desc || '', 200)
  const declaredName = clean(identityIn.declaredName || '', 80)
  const appearsInVideo = identityIn.appearsInVideo === true
  const identityKnown = Boolean(declaredName) || Boolean(ownerName && appearsInVideo)
  const subjects = structuredPeople.length ? structuredPeople : ((sourceClothing.length || subjectType !== 'object')
    ? [{
      id: 'p1', type: subjectType, ref,
      attributes: { clothing: sourceClothing },
      evidence: sourceText || label || '', confidence: sourceClothing.length ? 0.82 : 0.45,
    }]
    : [])
  const uncertain = []
  if (!allClothing.length) uncertain.push('人物衣着颜色')
  uncertain.push('人物身份', '人物关系', '后续剧情')
  const structuredFacts = (Array.isArray(b.facts) ? b.facts : [])
    .map((f, i) => (f && typeof f === 'object'
      ? { id: clean(f.id || `f${i + 1}`, 40), source: 'visual', text: clean(f.text || '', 120), type: clean(f.type || '', 20), at: num(f.at, NaN) }
      : null))
    .filter((f) => f && f.text)
  return {
    schema: MOVIE_FACT_SCHEMA,
    beatId: clean(b.id || '', 80),
    time: { t0: num(b.t0, 0), t1: num(b.t1, 0) },
    scene: { text: sceneText, label },
    subjects,
    identity: {
      title: clean(identityIn.title || identityIn.workTitle || '', 160),
      ownerName, description, declaredName,
      appearsInVideo: appearsInVideo ? true : null,
      known: identityKnown,
      source: clean(identityIn.source || '', 80),
    },
    uncertain,
    labelTrust: !labelConflict && !labelNarrator,
    labelConflict,
    verified: b.verified !== false && b.unverified !== true,
    facts: [
      ...structuredFacts,
      sourceText ? { id: 'f-visual', source: 'visual', text: sanitizeVisibleText(sourceText) } : null,
      allClothing.length ? { id: 'f-clothing', source: 'visual', text: allClothing.map((x) => `${x.noun}是${x.color}色`).join('；') } : null,
      identityIn.title ? { id: 'f-meta-title', source: 'metadata', text: `视频标题：${clean(identityIn.title, 160)}` } : null,
      ownerName ? { id: 'f-meta-owner', source: 'metadata', text: `视频发布者：${ownerName}` } : null,
      description ? { id: 'f-meta-desc', source: 'metadata', text: `视频简介：${description}` } : null,
    ].filter(Boolean),
  }
}

/** 画面主体的自然称呼；永远不用“女子”这种档案词。 */
export function subjectRef(factPack = {}) {
  const s = Array.isArray(factPack.subjects) ? factPack.subjects[0] : null
  return clean(s?.ref || '画面里的主体', 20)
}

const NARRATOR_RE = /(女子|男子|该名|这名|那名|画面中|只见|一名(?:女子|男子|人)|这个女子|这名女子)/
const IDENTITY_RE = /(UP主|up主|博主|演员|本人|扮演|角色是|真人)/
const RELATION_RE = /(?:她的|他的|你的)(?:师父|徒弟|妈妈|爸爸|姐姐|妹妹|哥哥|弟弟|朋友|恋人|丈夫|妻子)|(?:是|像)(?:她的|他的)?(?:师父|徒弟|妈妈|爸爸|朋友|恋人)/
const FUTURE_RE = /(接下来|后面|结局|最后会|下一段|马上要|待会)/
const PURE_REACTION_RE = /^(?:哈+|呵+|嘿+|诶+|欸+|啊+|哦+|嗯+|哇+|天哪|不是吧|真的假的|等一下|等等|好家伙|我看到了|这个我喜欢|我喜欢这个|好看|好帅|好美|好稳|好可爱|厉害|绝了|牛|牛啊|我居然看呆了|我人傻了|我服了|笑死|绷不住了|有点东西|有点意思|太顶了|这个我想再看一遍|再看一遍|我想再看一遍)[…！？,.，。~～\s]*$/
/* 短句里只要出现具体画面名词/动作，就不再享受“极短免锚点”。 */
const VISUAL_NOUN_RE = /(穿|戴|拿|举|坐|站|跑|走|转|抬|伸|挥|笑|哭|红|蓝|绿|白|黑|黄|紫|粉|衬衫|衣服|裙|头发|眼睛|手|脸|门|车|桌|屏幕|画面|镜头|背景|字幕|房间|天空|海|山|树|猫|狗|鸟|花)/

/** 一句话里的颜色和衣服部位，用于事实闸。 */
export function colorClaims(text = '') {
  return extractClothingFacts(text)
}

/** 通用事实闸：旁白腔、身份、关系、未来、没有画面依据的衣服颜色。 */
export function checkPerformanceLine(text, factPack = {}, opt = {}) {
  const s = clean(text, 80)
  if (!s) return { ok: false, reason: 'empty' }
  if (NARRATOR_RE.test(s)) return { ok: false, reason: 'narrator' }
  if (!opt.identityKnown && IDENTITY_RE.test(s)) return { ok: false, reason: 'identity' }
  if (RELATION_RE.test(s)) return { ok: false, reason: 'relation' }
  if (FUTURE_RE.test(s)) return { ok: false, reason: 'future' }
  const claims = colorClaims(s)
  if (claims.length) {
    const subjects = Array.isArray(factPack?.subjects) ? factPack.subjects : []
    if (!subjects.length) return { ok: false, reason: 'unverified-color' }
    for (const c of claims) {
      const hit = subjects.some((sub) => (sub.attributes?.clothing || []).some((a) => a.color === c.color))
      if (!hit) return { ok: false, reason: 'color-conflict' }
    }
  }
  return { ok: true, reason: '' }
}

/** 纯反应句：不需要画面锚点，是“我”的存在感。
 *  ⚠️ 必须是**没有具体画面宾语**的短反应；「我盯着花衬衫看了半天」不是纯反应，
 *  否则上一段画面的描述会从锚点闸里漏过去。 */
export function isPureReaction(text = '') {
  const s = clean(text, 80)
  if (!s) return false
  return PURE_REACTION_RE.test(s)
}


/** 人格注入 system。电影和游戏共用同一条原则：换人格 = 换人。 */
export function buildPerformanceSystem(persona = {}, opt = {}) {
  const k = personaKernel(persona)
  const density = String(opt.density || 'normal')
  /* 🔴 2026-11-12：密度对齐"每秒十几条"。
   *   3 秒一拍，high=32 句 ⇒ 约 10.7 句/秒；shield=40 句 ⇒ 约 13.3 句/秒。
   *   这才是"满屏"的供料量；渲染层另有 24 条滚动轨道 + 8 固定槽 + 24 弹出格。 */
  /* ⭐ 2026-11-15 密度刻度统一（跟全局 petDanmakuDensity 同一套：low/normal/high/shield）：
     normal 继承原 mid 的数量，low 接管最小档；'mid' 由设置加载时归一化成 normal。 */
  const maxLines = densityProfile(density).perBeatMax
  /* ⭐ 2026-11-12：批量预生成和单拍是**两种输出协议**。
   *   以前批量调用也套单拍 system（要求 {"lines":[...]}），和 user prompt 的
   *   {"beats":[...]} 打架，模型经常只给一拍/直接给错格式 —— 这是"明明生成了却很少"的一个真因。 */
  const batch = opt.batch === true
  const chat = k.chattiness >= 0.68 ? '你本来就话多，看到有意思的地方会忍不住先出声。'
    : k.chattiness <= 0.35 ? '你话不多，更多时候是安静地陪着；真忍不住了才说。'
      : '你会说，但不会为了填满屏幕硬说。'
  const caution = k.caution >= 0.65 ? '你比较谨慎，不确定的东西会先问，不会装懂。'
    : '你敢吐槽，但只吐槽你真正看见的东西。'
  return [
    `你是${k.name}，不是影评人，也不是观众弹幕机。你是坐在主人旁边、和他一起看电影的人。`,
    k.desc ? `【你是谁】${k.desc}` : '',
    k.chatStyle ? `【说话方式】${k.chatStyle}` : '',
    `【你在意】${k.focus}`,
    k.hobbies.length ? `【你会被什么吸引】${k.hobbies.join('、')}` : '',
    `【你的性子】${chat}${caution}`,
    '【这是陪看，不是解说】你可以只叫一声、只笑一下、只问一句；也可以连着说几句。不要每段都总结剧情，不要写影评，不要像客服。',
    '【你的视角】你坐在主人旁边一起看，不是导演、旁白、监控解说。画面里的人是谁，你只知道视频信息明确写出来的；不知道就不知道。',
    /* 🔴🔴🔴 2026-11-22 主人：「你都有看不懂画面的毛病，还有很多云里雾里的词语，
     *   看着跟画面压根没关系啊，一直在乱说」「别老拿预设的词语来敷衍我」
     *   ⇒ 以前这里写着「可以说"诶……""等一下""我看到了"」——
     *     等于亲口教模型用空词填充 ⇒ 屏幕上全是「啊这」「唔」「好家伙」。
     *   ⇒ 现在反过来：**每一句都必须落到画面里具体看得见的东西上**。 */
    '【你怎么说】每句话都要落到**画面里看得见的具体东西**上：谁、在做什么、什么颜色、什么物体、屏幕上的字/数字。'
      + '不要用「啊这」「唔」「诶」「好家伙」「等一下」「我看到了」「我心里咯噔一下」这类**空词**凑数；'
      + '想不出具体内容就**不说**（宁可安静）。',
    /* 不许云里雾里：只描述看得见的东西，不写抽象感受和比喻。 */
    '【禁止云里雾里】不许写「有点上头」「氛围感」「说不清的紧张」「被拿捏了」「情绪好细腻」这种**看不见的抽象话**；'
      + '要写就写画面里能指着说的东西。',
    '【称呼】不知道名字就叫“她/他/这位/画面里的人/画面里的舞者”；不要用档案式、第三人称记录腔的称呼（比如把人写成一条人口信息）。没有明确信息不要猜 UP主、博主、演员、角色名、本人。',
    '【标签不是台词】索引里的 label 只是你提前看过的备注，不是你可以照着念的句子；先说你自己看到的和感觉到的，不要复述备注。',
    '【只能看当前片段】你只知道当前片段和你们之前说过的话；不许猜后面、不许提结局、不许编人物关系、不许把没看见的东西说成看见了。',
    '【看电影时先看画面】先回应画面里具体的人/物/动作/光线。除非主人刚暂停、回退、叹气或明显累了，否则不要问“肩膀紧不紧/眼睛酸不酸/喝水了没/要不要休息”——这些不是每段都要说的话。',
    '【不要读心】不要写“感觉她在想什么/好像在等什么/可能心里……”，除非画面里有明确证据；不确定就写不确定或不说。',
    '【不要换皮重复】不要重复最近说过的句式、比喻和主题；不要每段都“慢慢看/我陪着你/不着急”。',
    /* 🔴🔴🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」——
     *   这条原来要求「一批里至少有一句短反应」，正是空词的来源 ⇒ 删掉。
     *   改成：一批里**不许**出现纯空词；每句都要有具体内容。 */
    '【不许敷衍】一批里不许出现纯空词（啊这 / 唔 / 诶 / 好家伙 / 等一下 / 我看到了）。'
      + '每句都要能指出画面里的具体东西；指不出来就别写这句。',
    /* ⭐ 2026-11-22：删掉“可以有碎片、至少三分之一有内容”的旧话。
     *   它和上一条“每句都要有具体东西”直接打架，是空词复发的根源。 */
    `【要密】主人喜欢热闹：${batch ? '**每个片段**都给' : '一次给'} **${maxLines} 句**短弹幕，像一个人在那儿自说自话、忍不住连珠炮。`,
    '  允许情绪递进（「诶？」「诶诶」），但**不许用空词凑数**；每一句都要能指出画面里的具体人/物/动作/颜色/屏幕字。',
    batch
      ? `【输出】严格 JSON，不要解释：{"beats":[{"id":"上面某个 id（不要带 #）","lines":["每句不超过26字"]}],"tone":"soft|happy|excited|worried|teasing|curious|calm","intensity":0.0,"expression":"smile|worried|pout|sleepy|none","evidence":"这批最关键的画面对应，不超过40字","confidence":0.0}`
      : `【输出】严格 JSON，不要解释：{"lines":["每句不超过26字，0-${maxLines}句"],"tone":"soft|happy|excited|worried|teasing|curious|calm","intensity":0.0,"expression":"smile|worried|pout|sleepy|none","evidence":"从当前片段的哪个细节看出来的，不超过40字","confidence":0.0}`,
    '【活人规矩】台词是“对主人说的”，不是“对观众发的”。可以有停顿、有情绪、有你们之间的称呼；不要用“观众”“大家”“本片”这种出戏的词。',
  ].filter(Boolean).join('\n')
}

/** 当前 beat 值不值得开口；0~1，越高越想说。 */
export function impulseScore(beat = {}, persona = {}, mood = {}, opt = {}) {
  const k = personaKernel(persona)
  const b = beat && typeof beat === 'object' ? beat : {}
  const importance = clamp01(b.importance ?? KIND_IMPORTANCE[String(b.kind || '')] ?? 0.3)
  const arousal = clamp01(mood.arousal ?? 0)
  const interest = clamp01(mood.interest ?? 0.4)
  const density = String(opt.density || 'normal')
  const densityBoost = density === 'shield' ? 0.24 : density === 'high' ? 0.16 : density === 'normal' ? 0.08 : 0
  /* 重要画面 + 好奇心 + 情绪余温；安静段主动压低。 */
  let score = importance * (0.55 + k.curiosity * 0.35)
    + arousal * 0.22
    + interest * 0.12
    + densityBoost
  if (String(b.kind || '') === 'quiet') score -= 0.18 + k.caution * 0.08
  if (b.lowValue) score -= 0.3
  if (!b.label && !b.note && !b.evidence) score -= 0.2
  return round2(clamp01(score))
}

/** 一次生成的目标句数。
 *
 * 🔴🔴 2026-11-12 主人：「数量依旧稀少，我要的是每秒都有十几条新的弹幕这种，算是正常」
 *   「你都能预加载抽帧看电影或视频了，你为什么还是语音说话，弹出来的弹幕还是几秒之前的内容呢？」
 *
 * ## 病根（两层，都在这里）
 *   ① 每拍只生成 4~6 句（high 档）—— 而主人要的是 **每秒十几条**。
 *      3 秒一拍 × 6 句 = **2 句/秒**，差了 6~8 倍。
 *   ② 抽帧/拼图标注（cells）只解决了"画面是什么"，
 *      **台词还是逐拍实时调模型** —— 每次 3~6 秒，永远追不上播放。
 *
 * ## 修法（对齐 B站官方弹幕引擎 DanmakuFlameMaster 的「预缓存」思路）
 *   一次生成 **一大批**（每拍 10~18 句），存进队列当池子；
 *   播放时按 atSec 直接从池子里取，**0 延迟、0 token**。
 *   ⇒ 密度才可能到"满屏"，而且每一句都落在对应画面上。
 */
export function targetLineCount(beat = {}, persona = {}, mood = {}, opt = {}) {
  const k = personaKernel(persona)
  const density = String(opt.density || 'normal')
  const b = beat && typeof beat === 'object' ? beat : {}
  const rawLen = num(b.t1, 0) - num(b.t0, 0)
  const len = Math.max(0.25, rawLen > 0 ? rawLen : 3)
  /* 画面变化越强，取档位上限；安静段取下限。绝不跨档。 */
  const motion = Number.isFinite(Number(b.motionScore))
    ? clamp01(Number(b.motionScore))
    : (Number(b.importance ?? 0) >= 0.7 ? 0.75 : 0.45)
  const base = densityLineCount(len, motion, density)
  /* 人格只做 ±1 句的微调，不能把 normal 偷偷变成 shield。 */
  const chatBoost = k.chattiness >= 0.7 ? 1 : (k.chattiness <= 0.3 ? -1 : 0)
  const p = densityProfile(density)
  const min = Math.max(1, Math.round(p.perBeatMin * (len / 3)))
  const max = Math.max(min, Math.round(p.perBeatMax * (len / 3)))
  return Math.max(1, Math.min(80, Math.max(min, Math.min(max, base + chatBoost))))
}

/** 一拍最多能说完几句；避免给 3 秒画面生成 6 句、后 3 句还没发就过期。 */
export function maxLinesForBeat(beat = {}, persona = {}, mood = {}, opt = {}) {
  const len = Math.max(0.25, num(beat.t1, 0) - num(beat.t0, 0) || 3)
  const density = String(opt.density || 'normal')
  return Math.max(1, Math.min(80, densityMaxLines(len, density)))
}

/** 队列里两条之间的自然间隔；不是固定秒表，有呼吸。
 *
 * 🔴 2026-11-22 主人定稿：电影面板四档就是唯一尺度。
 *   low 1.5–2 条/秒 / normal 3–4 / high 5–7 / shield 9–12。
 *   这里只做 ±10% 的人格/情绪呼吸，不做跨档放大。 */
export function lineGapMs(persona = {}, mood = {}, opt = {}, random = Math.random) {
  const k = personaKernel(persona)
  const p = densityProfile(String(opt.density || 'normal'))
  const energy = clamp01(mood.arousal ?? 0)
  const chat = 1.02 - k.chattiness * 0.06
  const jitter = 0.94 + Number(random()) * 0.12
  const gap = p.gapMs * chat * (1 - energy * 0.08) * jitter
  return Math.max(40, Math.min(4200, Math.round(gap)))
}

/**
 * 从索引生成“她提前看过”的 beat 表。
 * 不生成任何台词；只把 segment 的 label/note/kind 切成可表演的时间片。
 */
export const KNOWLEDGE_CELLS_VERSION = 2

/** 旧索引只有 6–10 字 label、没有具体 note；cellsVersion<2 视为需要自动重标。
 *  重标过一次就写 2（哪怕模型只标了部分格），不会无限重跑。 */
export function knowledgeNeedsRelabel(index = {}) {
  const v = Number(index?.meta?.cellsVersion ?? index?.meta?.labelsVersion ?? 0)
  return v < KNOWLEDGE_CELLS_VERSION
}

export function buildMovieKnowledge(index = {}, opt = {}) {
  /* 2.5–3 秒一拍：一个“抬手”标签不能覆盖后面 5 秒的转身/走开。
   * 默认 3 秒；调用方可以传 2.5。 */
  const maxBeatSec = Math.max(2, Math.min(8, num(opt.maxBeatSec, 3)))
  /* 快照索引（B站 videoshot / YouTube storyboard）的 segment 只是“采样间隔”，
   * 不是镜头切点。这里的 label 只代表 sampleT 那一帧，不能铺满整个 5.4 秒段。 */
  const snapshotMode = String(index?.mode || '').toLowerCase() === 'snapshot'
  const segs = Array.isArray(index?.segments) ? index.segments : []
  const meta = index?.meta && typeof index.meta === 'object' ? index.meta : {}
  const liveMeta = opt.liveMeta && typeof opt.liveMeta === 'object' ? opt.liveMeta : {}
  const identity = {
    title: clean(meta.title || liveMeta.title || '', 160),
    ownerName: clean(meta.creator || meta.ownerName || liveMeta.creator || '', 80),
    description: clean(meta.description || meta.desc || liveMeta.description || '', 200),
    declaredName: clean(meta.declaredName || '', 80),
    appearsInVideo: meta.appearsInVideo === true ? true : null,
    source: clean(meta.identitySource || (meta.creator || liveMeta.creator ? 'source-metadata' : ''), 80),
    known: Boolean(meta.declaredName) || Boolean((meta.creator || liveMeta.creator) && meta.appearsInVideo === true),
  }
  const cellTrusted = (c) => {
    const src = String(c?.source || '')
    if (src === 'live-jit') return c?.verified === true
    return c?.verified !== false
  }
  /* 🔴🔴 2026-11-22 B站：**真实弹幕**（带精确时间戳）= 「这一刻观众看到了什么」的
   *   天然对齐依据。覆盖 100%、免费、时间戳天然同步 —— 比视觉模型逐帧标注可靠得多。
   *   ⇒ 按时间挂到每一拍上，给表演层当**画面线索**（不是让它照抄）。
   *   ⚠️ 只在没有视觉标注（cell/label/note）时才用它兜底，
   *     有真实画面事实的时候以画面为准。 */
  const audience = (Array.isArray(index?.audience) ? index.audience : [])
    .map((x) => ({ t: num(x?.t, NaN), text: clean(x?.text || '', 40) }))
    .filter((x) => Number.isFinite(x.t) && x.text)
    .sort((a, b) => a.t - b.t)
  const audienceAt = (a, b) => {
    if (!audience.length) return []
    return audience.filter((x) => x.t >= a && x.t < b).map((x) => x.text).slice(0, 5)
  }
  const cellsAll = (Array.isArray(index?.cells) ? index.cells : [])
    .map((c) => ({
      ...c,
      time: num(c?.time ?? c?.t, NaN),
      label: clean(c?.label || '', 60),
      note: clean(c?.note || '', 120),
      evidence: clean(c?.evidence || '', 160),
      people: Array.isArray(c?.people) ? c.people : null,
      facts: Array.isArray(c?.facts) ? c.facts.map((f, fi) => (typeof f === 'string'
        ? { id: `f${fi + 1}`, type: 'fact', text: f }
        : f)).filter((f) => f && f.text).slice(0, 12) : [],
      print: String(c?.print || ''),
      trusted: cellTrusted(c),
    }))
    .filter((c) => Number.isFinite(c.time) && c.time >= 0 && Boolean(c.label || c.note || c.evidence || c.facts.length))
    /* “黑屏/加载/看不清”的格子不是知识，不能算 cellsCount，也不能覆盖前后 beat。 */
    .filter((c) => !/(黑屏|加载中|加载|暂停|菜单|片头|片尾|纯字幕|看不清|空白|无画面|unknown)/i.test([c.label, c.note, c.evidence].join(' ')))
  /* 旧的 live-jit 脏标注（没有 verified:true）一律降级为不可用；不删用户数据，但不参与事实。 */
  const cells = cellsAll.filter((c) => c.trusted)
  const unverifiedCells = cellsAll.length - cells.length

  /* 把相邻的短段并成 2.5–3 秒一拍：B站预览图的 0.717 秒格子不能变成
   * 0.7 秒一个 beat（那会让标签每半秒换一次，旧台词更容易串到下一画面）。 */
  const groups = []
  for (const s of segs) {
    const t0 = num(s?.t0, NaN)
    const t1 = num(s?.t1, NaN)
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) continue
    const kind = clean(s.kind || 'normal', 20)
    const lowValue = Boolean(s.lowValue)
    const prev = groups[groups.length - 1]
    const short = (t1 - t0) <= maxBeatSec * 1.1
    if (prev && prev.kind === kind && prev.lowValue === lowValue
      && Math.abs(prev.t1 - t0) < 0.05 && short
      && (t1 - prev.t0) <= maxBeatSec + 0.01) {
      prev.t1 = t1
      prev.members.push(s)
    } else {
      groups.push({
        i: s.i ?? groups.length,
        t0, t1, kind, lowValue,
        label: s.label || '', note: s.note || '', evidence: s.evidence || '',
        sampleT: s.sampleT,
        members: [s],
      })
    }
  }
  for (const g of groups) {
    if (g.members.length <= 1) continue
    const mid = (g.t0 + g.t1) / 2
    const hit = g.members.slice().sort((a, b) =>
      Math.abs((Number(a.t0) + Number(a.t1)) / 2 - mid) - Math.abs((Number(b.t0) + Number(b.t1)) / 2 - mid))[0]
    g.label = hit?.label || g.label
    g.note = hit?.note || g.note
    g.evidence = hit?.evidence || g.evidence
    g.sampleT = mid
  }

  const rawBeats = []
  for (const s of groups) {
    const t0 = s.t0
    const t1 = s.t1
    const total = Math.max(0.1, t1 - t0)
    const parts = Math.max(1, Math.ceil(total / maxBeatSec))
    /* 🔴🔴 2026-11-12 主人：「你都能预加载抽帧看电影了，为什么弹幕还是几秒之前的内容？」
     *
     * ## 真因（这一行就是"38% 覆盖"的来源）
     *   一张缩略图只让 **包含 sampleT 的那一个 3 秒 beat** 继承 label，
     *   而 B站预览图 5–8.5 秒才一张 ⇒ 每个段只有 1/3 的 beat 有画面依据，
     *   剩下 2/3 全靠播放时实时看图（3–6 秒才回来）⇒ 弹幕又少又滞后。
     *   实测 24 部片全部 ready=false，覆盖率 35–71%。
     *
     * ## 修法
     *   短段（≤ 3 拍，约 9 秒）的 label 描述的是**这一段**，不是那一帧；
     *   把 label/note 铺满整段，**0 次额外模型调用**。
     *   长段（镜头切点段）保持原来的"只给 sampleT 附近"，
     *   避免把一张图当成 60 秒剧情。
     *   实测：24 部片里 20 部标注覆盖变 100%（其中 14 部时间覆盖 ≥75% 直接 ready；
     *   其余是黑屏/片头尾占比高，属于本当安静的部分）。 */
    const hasSampleT = Number.isFinite(Number(s.sampleT))
    const sampleT = hasSampleT ? Number(s.sampleT) : (t0 + t1) / 2
    /* 本地视频的 segments 是真实镜头切点，短段可以整段共享标签；
     * 快照索引不行 —— 5.4 秒采样段里的两个 2.7 秒 beat，只有一个真正包含 sampleT。
     * 如果这个采样段有 cell，cell 本身就是那一帧的事实，segment label 不再重复铺。 */
    const segmentHasCell = snapshotMode && cells.some((c) => c.time >= t0 && c.time < t1)
    const wholeSegmentLabel = !snapshotMode && Boolean(s.label || s.note) && total <= maxBeatSec * 3.2
    for (let i = 0; i < parts; i++) {
      const a = t0 + (total * i) / parts
      const b = i === parts - 1 ? t1 : t0 + (total * (i + 1)) / parts
      const labelNear = !segmentHasCell && (wholeSegmentLabel
        || (sampleT >= a && (sampleT < b || (i === parts - 1 && sampleT <= b))))
      let label = labelNear ? clean(s.label || '', 60) : ''
      let note = labelNear ? clean(s.note || '', 120) : ''
      /* label 是索引备注，不是事实；有 note/evidence 时优先用它们。 */
      let evidence = labelNear ? clean([s.note, s.evidence].filter(Boolean).join('；') || label || '', 160) : ''
      let cell = null
      let cellList = []
      let people = null
      let cellSource = ''
      /* B站按格子时间映射：优先用落在本 beat 的 cell，别用 cell.i 当 segment.i。 */
      if (cells.length) {
        const mid = (a + b) / 2
        cellList = cells.filter((c) => c.time >= a && (c.time < b || (i === parts - 1 && c.time <= b)))
        cell = cellList.slice().sort((x, y) => Math.abs(x.time - mid) - Math.abs(y.time - mid))[0] || null
        if (cell) {
          cellSource = clean(cell.source || '', 40)
          label = cell.label || label
          note = cell.note || note
          /* 格子的 note 就是具体画面事实；不要再把 label/evidence 重复拼一遍。 */
          evidence = clean(cell.note || cell.evidence || cell.label || evidence, 160)
          people = cell.people || null
        }
      }
      const kind = clean(s.kind || 'normal', 20)
      /* 没有视觉事实的拍：用**真实观众弹幕**兜底当画面线索。 */
      const audienceLines = (!cell && !label && !note && !evidence) ? audienceAt(a, b) : []
      /* 有 note/evidence 时 label 仍是索引；但锚点要带上 label 的短词，
       * 否则「练功画面」这类标签下的台词会被锚点闸全挡住。颜色事实由事实闸单独拦。 */
      const anchorEvidence = String(evidence || '').replace(/女子|男子/g, '')
      const anchors = anchorsFromBeat({ label, note, evidence: anchorEvidence })
      const blank = /(黑屏|加载中|加载|暂停|菜单|片头|片尾|纯字幕|看不清|空白|无画面|unknown)/i.test([label, evidence].join(' '))
      /* 有结构化 facts 就用；一个 beat 里可能有 1–3 个格子，全部 facts 合并进来。
       * 旧索引只有 note/label 时，拆成短条目当辅助事实。
       * 这些只是“标签辅助”，不是主画面事实；主路径必须来自现场帧/帧带。 */
      const mergedCellFacts = cellList.flatMap((c, ci) => (Array.isArray(c.facts) ? c.facts : [])
        .map((f, fi) => (f && f.text
          ? { ...f, id: `${c.cellId ?? ci}-${f.id || fi + 1}`, text: String(f.text).slice(0, 60) }
          : (typeof f === 'string' ? { id: `${c.cellId ?? ci}-f${fi + 1}`, type: 'fact', text: f.slice(0, 60) } : null))))
        .filter(Boolean).slice(0, 16)
      const facts = mergedCellFacts.length
        ? mergedCellFacts
        : (String(note || '').split(/[、；;，,]+/).map((x) => x.trim()).filter(Boolean).slice(0, 8).map((x, fi) => ({ id: `f-note-${fi + 1}`, type: 'fact', text: x.slice(0, 60) })))
      if (!facts.length && label) facts.push({ id: 'f-label', type: 'fact', text: String(label).slice(0, 60) })
      rawBeats.push({
        schema: MOVIE_KNOWLEDGE_SCHEMA,
        id: `beat-${s.i ?? rawBeats.length}-${Math.round(a * 10)}`,
        segmentId: s.i ?? null,
        cellId: cell?.cellId ?? cell?.i ?? null,
        cellTime: cell ? round2(cell.time) : null,
        cellSource,
        source: cell ? 'movie-cell' : (label || note || evidence ? 'segment-label' : (audienceLines.length ? 'audience-danmaku' : 'uncovered')),
        reaction: false,
        verified: Boolean(cell || label || note || evidence || audienceLines.length),
        /* 真实观众在这一刻说的话（画面线索；表演层要写自己的话，不许照抄）。 */
        audience: audienceLines,
        t0: round2(a),
        t1: round2(b),
        len: round2(b - a),
        kind,
        label,
        note,
        evidence,
        anchors,
        people,
        facts,
        print: String(cell?.print || ''),
        identity,
        importance: round2(clamp01(KIND_IMPORTANCE[kind] ?? 0.32)),
        /* 画面变化强度：动作/巨响取上限，安静段取下限；只影响同档位内的句数，不跨档。 */
        motionScore: kind === 'loud' ? 0.95 : kind === 'dense' ? 0.8 : kind === 'quiet' ? 0.12 : 0.45,
        /* 🔴🔴 2026-11-22 B站：黑屏段原来一律 lowValue 丢掉 ⇒ 时间轴上出现 2~8 秒的洞
         *   （实测 19 处）⇒ 那几秒一句弹幕都没有。
         *   ⇒ 但如果这一刻**有真实观众弹幕**，那这几秒就有人看、有人聊 ⇒ 不该丢。 */
        lowValue: Boolean(s.lowValue || blank || (kind === 'dark' && !label && !note)) && !audienceLines.length,
        moodHint: kind === 'dark' ? '诡异' : kind === 'loud' ? '紧张' : kind === 'dense' ? '激烈' : kind === 'quiet' ? '安静' : '日常',
      })
    }
  }
  /* 未标注的相邻拍合成 5–6 秒反应块：
   * 不冒充画面事实，也不让每 2.7 秒都单独调一次模型；
   * 模型在这一块里只写「诶？/好家伙/我看到了」这种反应，密度不塌、内容不串。 */
  const beats = []
  for (const b of rawBeats) {
    /* 反应块只用于快照索引（B站/YouTube）：那里没有真实镜头切点，
     * 相邻的未标注拍本来就该合成一块，别每 2.7 秒空一次。 */
    const reaction = snapshotMode && b.source === 'uncovered' && !b.lowValue
    if (reaction) b.reaction = true
    const prev = beats[beats.length - 1]
    if (prev && prev.reaction === true && reaction
      && String(prev.kind) === String(b.kind)
      && Math.abs(Number(b.t0) - Number(prev.t1)) < 0.05
      && (Number(b.t1) - Number(prev.t0)) <= Math.max(5, maxBeatSec * 2) + 0.01) {
      prev.t1 = b.t1
      prev.len = round2(prev.t1 - prev.t0)
      continue
    }
    beats.push(b)
  }
  const labeled = beats.filter((b) => Boolean(b.label || b.note || b.evidence || (Array.isArray(b.facts) && b.facts.length))).length
  const durationSec = num(index?.meta?.durationSec, 0)
  const coveredSec = beats.filter((b) => !b.lowValue && (b.label || b.note || b.evidence || (Array.isArray(b.facts) && b.facts.length)))
    .reduce((sum, b) => sum + Math.max(0, num(b.t1) - num(b.t0)), 0)
  const timeCoverage = durationSec > 0 ? round2(Math.min(1, coveredSec / durationSec)) : 0
  /* 🔴 2026-11-22（腾讯/爱奇艺/盗版站）：已覆盖到**哪一秒**。
   *   官方接口只给试看片段（腾讯 205 秒 / 爱奇艺 360 秒）⇒ 整集没有预标注。
   *   播放位置超出这个范围时，**不能**拿最后一个旧 beat 顶替
   *   （那会把 600 秒的画面挂到 205 秒的拍上 ⇒ 时间码错位）。
   *   ⇒ 把「覆盖到哪」告诉上层，超出就现造一个当前窗口的拍。 */
  const coveredToSec = beats.length
    ? round2(Math.max(...beats.map((b) => num(b.t1, 0))))
    : 0
  return {
    schema: MOVIE_KNOWLEDGE_SCHEMA,
    builtAt: num(index?.builtAt, 0),
    durationSec,
    coveredToSec,
    beats,
    count: beats.length,
    labeled,
    coveredSec: round2(coveredSec),
    timeCoverage,
    cellsCount: cells.length,
    unverifiedCells,
    cellsAll: cellsAll.length,
    coverage: beats.length ? round2(labeled / beats.length) : 0,
    /* ready 按“时间覆盖”算；B站只有前 14 格有效时不能因为段数够就假装整片就绪。 */
    ready: beats.length > 0 && timeCoverage >= 0.75,
  }
}

/** 当前时刻的 beat；没有命中就找下一段。 */
export function beatAt(knowledge = {}, atSec = 0) {
  const x = num(atSec, 0)
  const beats = Array.isArray(knowledge?.beats) ? knowledge.beats : []
  for (const b of beats) if (x >= b.t0 && x < b.t1) return b
  for (const b of beats) if (b.t0 >= x) return b
  return beats.length ? beats[beats.length - 1] : null
}

/**
 * 队列里的台词到发送时还配不配当前画面。
 * 拖动、重播、暂停都会让 performance.epoch 变一次；旧队列/旧生成即使晚到，也不能发。
 */
export function isPerformanceItemCurrent(item = {}, atSec = 0, opt = {}) {
  const cur = Number(atSec)
  if (!Number.isFinite(cur)) return { ok: false, reason: 'no-position' }
  if (opt.paused === true) return { ok: false, reason: 'paused' }
  if (item.verified === false) return { ok: false, reason: 'unverified' }
  if (Number(item.epoch) !== Number(opt.epoch)) return { ok: false, reason: 'epoch' }
  if (opt.pid && String(item.pid || '') !== String(opt.pid)) return { ok: false, reason: 'film' }
  const t0 = Number(item.beatT0)
  const t1 = Number(item.beatT1)
  if (Number.isFinite(t0) && Number.isFinite(t1)) {
    /* 允许片段的尾巴拖几秒，但不能拿上一段的台词在新画面里继续念。
     * 🔴 2026-11-20：窗口从 4 秒放宽到 **8 秒** ——
     *   实测模型慢时（文本模型一批要十几秒）台词到达时已经过去好几秒，
     *   4 秒窗口太紧 ⇒ 整批被判 after-beat 丢掉（实测 dropped=49 / sent=0）。
     *   8 秒约等于"一个片段的长度"，不至于把上一段的词念到下一段画面里。 */
    if (cur < t0 - 2) return { ok: false, reason: 'before-beat' }
    if (cur > t1 + 8) return { ok: false, reason: 'after-beat' }
  } else {
    const at = Number(item.atSec)
    if (!Number.isFinite(at)) return { ok: false, reason: 'no-item-time' }
    if (cur < at - 2 || cur > at + 10) return { ok: false, reason: 'stale-time' }
  }
  return { ok: true, reason: '' }
}

/** 选下一个值得表演的 beat（跳过没有信息、太近、低价值）。 */
export function nextPerformableBeat(knowledge = {}, atSec = 0, lastBeatId = '') {
  const beats = Array.isArray(knowledge?.beats) ? knowledge.beats : []
  const x = num(atSec, 0)
  const candidates = beats
    .filter((b) => b && b.id !== lastBeatId && b.verified !== false && !b.lowValue && (b.label || b.note || b.evidence))
    .filter((b) => Number(b.t1) >= x - 0.5)
    /* 只提前看 3 秒内的下一段；不要把她还没有播到的剧情提前编出来。 */
    .filter((b) => Number(b.t0) <= x + 3)
    .sort((a, b) => {
      const da = Number(a.t0) <= x && x < Number(a.t1) ? 0 : 1
      const db = Number(b.t0) <= x && x < Number(b.t1) ? 0 : 1
      return da - db || Number(a.t0) - Number(b.t0)
    })
  return candidates[0] || null
}

/** 解析表演层模型的 JSON。容忍围栏、数组、字符串。 */
export function parsePerformanceJson(text, opt = {}) {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, error: '模型没回内容', lines: [] }
  let j = null
  try { j = JSON.parse(raw) } catch { j = null }
  if (!j) {
    const m = raw.match(/\{[\s\S]*\}/)
    if (m) { try { j = JSON.parse(m[0]) } catch { j = null } }
  }
  if (!j && raw.startsWith('[')) {
    const a = raw.match(/\[[\s\S]*\]/)
    if (a) { try { j = JSON.parse(a[0]) } catch { j = null } }
  }
  if (!j) return { ok: false, error: '模型输出不是 JSON', lines: [] }
  const rawLines = Array.isArray(j.lines) ? j.lines
    : Array.isArray(j.say_lines) ? j.say_lines
      : Array.isArray(j.danmaku) ? j.danmaku
        : (j.text || j.say ? [j.text || j.say] : [])
  const lines = []
  for (const x of rawLines) {
    const t = clean(typeof x === 'string' ? x : (x?.text || x?.line || ''), 60)
      .replace(/^["'「『]+|["'」』]+$/g, '')
      .replace(/^\[\[dm\]\]\s*/i, '')
      .trim()
    if (!t) continue
    if (lines.includes(t)) continue
    lines.push(t.slice(0, 30))
    if (lines.length >= 8) break
  }
  const tones = ['soft', 'happy', 'excited', 'worried', 'teasing', 'curious', 'calm']
  const expressions = ['smile', 'worried', 'pout', 'sleepy', 'none']
  return {
    ok: lines.length > 0,
    lines,
    tone: tones.includes(String(j.tone || '')) ? String(j.tone) : 'soft',
    intensity: round2(clamp01(j.intensity ?? j.importance ?? 0.4)),
    expression: expressions.includes(String(j.expression || '')) ? String(j.expression) : 'none',
    evidence: clean(j.evidence || '', 160),
    confidence: round2(clamp01(j.confidence ?? 0.6)),
    error: lines.length ? '' : '没有可用台词',
  }
}

/** 🔴 2026-11-12：批量预生成解析器。
 *
 *  一次调用喂 8–12 个连续 beat，模型按 beat 分组返回：
 *    {"beats":[{"id":"beat-12-36.0","lines":["...","..."]}, ...]}
 *
 *  为什么要批量：逐拍生成的时候，模型 3–6 秒才回来，回来时那一拍已经播完了
 *  ⇒ 要么丢（弹幕稀疏），要么硬发（弹幕滞后）。批量一次把未来 30 秒的台词
 *  全部备好，播放时只从池子里取 ⇒ 0 延迟、0 调用。
 */
export function parsePerformanceBatchJson(text, opt = {}) {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, error: '模型没回内容', beats: [] }
  let j = null
  try { j = JSON.parse(raw) } catch { j = null }
  if (!j) {
    const m = raw.match(/\{[\s\S]*\}/)
    if (m) { try { j = JSON.parse(m[0]) } catch { j = null } }
  }
  if (!j) {
    const a = raw.match(/\[[\s\S]*\]/)
    if (a) { try { j = JSON.parse(a[0]) } catch { j = null } }
  }
  if (!j) return { ok: false, error: '模型输出不是 JSON', beats: [] }
  const groups = Array.isArray(j) ? j
    : Array.isArray(j.beats) ? j.beats
      : Array.isArray(j.groups) ? j.groups
        : Array.isArray(j.batch) ? j.batch
          : []
  const maxPerBeat = Math.max(1, Math.min(64, Number(opt.maxPerBeat) || 40))
  const out = []
  let total = 0
  for (const g of groups) {
    if (!g || typeof g !== 'object') continue
    /* 模型经常把 prompt 里的 `#beat-...` 原样抄回来；id 必须去掉 # 才能对上。 */
    const id = String(g.id || g.beatId || g.beat_id || '').trim().replace(/^#+\s*/, '')
    if (!id) continue
    const rawLines = Array.isArray(g.lines) ? g.lines
      : Array.isArray(g.danmaku) ? g.danmaku
        : Array.isArray(g.say_lines) ? g.say_lines
          : (g.text ? [g.text] : [])
    const lines = []
    const items = []
    for (const x of rawLines) {
      const rawText = typeof x === 'string' ? x : (x?.text || x?.line || '')
      const t = clean(rawText, 60)
        .replace(/^["'「『]+|["'」』]+$/g, '')
        .replace(/^\[\[dm\]\]\s*/i, '')
        .trim()
      if (!t) continue
      if (lines.includes(t)) continue
      const item = {
        text: t.slice(0, 36),
        factId: clean(typeof x === 'object' ? (x.factId || x.fact_id || x.fact || '') : '', 40),
        angle: clean(typeof x === 'object' ? (x.angle || x.kind || '') : '', 20),
      }
      lines.push(item.text)
      items.push(item)
      if (lines.length >= maxPerBeat) break
    }
    if (!lines.length) continue
    out.push({ id, lines, items })
    total += lines.length
    if (total >= 900) break
  }
  const tones = ['soft', 'happy', 'excited', 'worried', 'teasing', 'curious', 'calm']
  const expressions = ['smile', 'worried', 'pout', 'sleepy', 'none']
  return {
    ok: out.length > 0,
    beats: out,
    total,
    tone: tones.includes(String(j.tone || '')) ? String(j.tone) : 'soft',
    intensity: round2(clamp01(j.intensity ?? j.importance ?? 0.4)),
    expression: expressions.includes(String(j.expression || '')) ? String(j.expression) : 'none',
    evidence: clean(j.evidence || '', 160),
    confidence: round2(clamp01(j.confidence ?? 0.6)),
    error: out.length ? '' : '没有可用台词',
  }
}

/** ⭐ 2026-11-22：镜头级多角度批量 prompt（主方案专用）。
 *  一个镜头一次调用，按 facts × 角度矩阵出 9–36 句；不是一条一条生。
 *  输出：{"beats":[{"id":"...","lines":[{"factId":"f1","angle":"see","text":"..."}]}]}
 */
export function buildShotBatchQuestion(shots = [], ctx = {}) {
  const list = Array.isArray(shots) ? shots.filter(Boolean).slice(0, 6) : []
  const density = String(ctx.density || 'normal')
  const profile = densityProfile(density)
  const k = personaKernel(ctx.persona || {})
  const recent = Array.isArray(ctx.recentLines) ? ctx.recentLines.slice(-30) : []
  if (!list.length) return ''
  const rows = list.map((s) => {
    const facts = Array.isArray(s.facts) ? s.facts.filter(Boolean) : []
    const factsText = facts.map((f) => `${f.id || 'f'}:${String(f.text || '').slice(0, 32)}`).join('；')
    const dur = Math.max(0.5, Number(s.t1 || 3) - Number(s.t0 || 0))
    const count = densityLineCount(dur, Number(s.motionScore) || 0.5, density)
    return `#${s.id} ${round2(s.t0)}s-${round2(s.t1)}s｜变化${Math.round((Number(s.motionScore) || 0.5) * 100)}%｜${count}句｜${factsText || '（无事实，留空）'}`
  }).join('\n')
  return [
    `【镜头与看得见的事实】共 ${list.length} 个镜头，按顺序播：`,
    rows,
    '',
    `【你是谁】${k.name}${k.desc ? '：' + k.desc : ''}${k.chatStyle ? '。说话方式：' + k.chatStyle : ''}`,
    `【这一批的句数】每个镜头按行末标出的句数给（少一句都不合格）；按下面的角度分配。`,
    '【角度】',
    '· 看见：说清画面里有什么（人/物/动作/颜色）',
    '· 变化：说刚刚变了什么（只写事实里的变化）',
    '· 吐槽：轻松损一句，但不许编画面里没有的东西',
    '· 好奇：问一句，但不许猜后面、不许提结局',
    '· 和主人一起看：叫上主人，但话里仍要带这一格的具体东西',
    '· 情绪：只表达你自己的情绪，不许声称画面事实（最多占 10%）',
    '',
    '【铁律】',
    '· 每句必须带 `factId`，且必须包含该 fact 里的具体名词/动作/颜色；',
    '· 句子里**每一个具体东西**（人、物、颜色、动作、数字、屏幕字）都必须在 facts 里找得到；',
    '· 找不到、或者跟 facts 矛盾（比如 fact 是白裙你说红裙）→ 这句丢掉，不要写；',
    '· 不许提标题/UP主/简介里的剧情，不许写“观众/大家/本片”；',
    '· 不许用「啊这」「唔」「诶」「好家伙」「绝了」这种空词凑数；',
    '· 不要重复最近说过的句子。',
    '',
    `【最近说过的话（别重复）】${recent.length ? recent.slice(-12).join(' / ') : '（无）'}`,
    '',
    '【输出】只输出 JSON，不要解释：',
    '{"beats":[{"id":"上面某个 id（不要带 #）","lines":[{"factId":"f1","angle":"see","text":"第1句"},{"factId":"f1","angle":"change","text":"第2句"}]}],"tone":"soft|happy|excited|worried|teasing|curious|calm","intensity":0.0,"evidence":"这一批最关键的画面对应，不超过40字","confidence":0.0}',
  ].filter(Boolean).join('\n')
}

/** 🔴 2026-11-12：批量预生成 prompt —— 一次给 8–12 个连续 beat 的画面事实。
 *  台词必须落在各自 beat 上；播放时按 beat 时间窗取，不会串画面。 */
export function buildPerformanceBatchQuestion(beats = [], ctx = {}) {
  const list = Array.isArray(beats) ? beats.filter(Boolean).slice(0, 16) : []
  const density = String(ctx.density || 'normal')
  const perBeat = densityProfile(density).perBeatMax
  const k = personaKernel(ctx.persona || {})
  const mood = ctx.mood || {}
  const recent = Array.isArray(ctx.recentLines) ? ctx.recentLines.slice(-30) : []
  const work = ctx.work && typeof ctx.work === 'object' ? ctx.work : {}
  /* 全是未标注拍时走“反应层”：只出碎片反应，绝不描述画面。 */
  const reactionOnly = list.length > 0 && list.every((b) => b.reaction === true || b.source === 'uncovered')
  /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
   *   **整部片一点画面标注都还没有的时候**（换新片，标注还在跑/失败），
   *   模型看不到画面 —— 原来 prompt 里写死「画面：（只看到普通画面）」，
   *   模型就顺着这句话说"普通画面/看不到细节"，一批全是废话，
   *   而且 beat.verified=false ⇒ 被事实闸整批丢掉（实测 dropped=65 / sent=0）。
   *
   *   ⇒ 这里换一套 prompt。
   *   ⭐⭐ 2026-11-20 主人第二次报：「说的内容你自己看下，是不是跟视频的关联性不大？
   *     看得我云里雾里的这弹幕」——
   *     第一版陪看模式写的是「只说**你陪着看的感觉**：…你对主人的小声嘀咕」，
   *     模型就**全去跟主人互动**了（"夸我一句""催我说话""要大白饭"），
   *     跟视频演什么一点关系都没有 —— 实测最近 30 条弹幕全是这种。
   *   ⇒ 现在改成：说**这部片子**（标题/UP主/简介里能看出来的题材、类型、印象），
   *     而且**明令不许跟主人说话**（你是自己在这儿看，不是跟他聊天）。
   *     等画面标注到位就切回画面弹幕（那种才真跟画面有关）。
   *     （有画面标注时走原来那套，一字不改。） */
  if (reactionOnly && list.length) {
    const ids = list.map((b) => `#${b.id} ${round2(b.t0)}s-${round2(b.t1)}s`).join(' / ')
    const title = String(work.title || '').slice(0, 120)
    return [
      `【你在陪主人看的是${title ? `《${title}》` : '一部片子'}】`,
      '（这一段你**还没看清画面**，只能给即时反应；不许描述画面，也不许猜剧情）',
      ids,
      '',
      `【你是谁】${k.name}${k.desc ? '：' + k.desc : ''}${k.chatStyle ? '。说话方式：' + k.chatStyle : ''}`,
      `【主人的口味】每个片段给 **${perBeat} 句**短弹幕，像你一个人在那儿忍不住连珠炮。`,
      '【规则】',
      '· **只写碎片反应和情绪**：「诶？」「等一下」「我看到了」「好家伙」「不是吧」「这个我喜欢」「我居然看呆了」都可以；可以重复、可以只叹一口气。',
      '· **不许描述画面**：不许说人物、动作、颜色、衣服、物体、字幕、镜头、背景；你看不到这些。',
      '· **不许猜剧情**、不许提后面、不许编人物关系。',
      '· **不许跟主人说话**：不夸他、不催他、不要东西、不提“主人”；你是自己在这儿看。',
      '· 不许重复最近说过的句子；不要客服腔、不要总结。',
      '',
      `【最近说过的话（别重复）】${recent.length ? recent.slice(-12).join(' / ') : '（无）'}`,
      '',
      `【输出】只输出 JSON，不要解释：`,
      `{"beats":[{"id":"上面某个 id（不要带 #）","lines":["第1句","第2句"]}],"tone":"soft|happy|excited|worried|teasing|curious|calm","intensity":0.0,"expression":"smile|worried|pout|sleepy|none","evidence":"","confidence":0.0}`,
    ].filter(Boolean).join('\n')
  }
  const hasVisual = list.some((b) => {
    const fact = buildFactPack(b, { identity: ctx.identity })
    if (String(fact?.scene?.text || b.note || b.evidence || b.label || '').trim()) return true
    /* 真实观众弹幕也算「有画面依据」（不然会掉进"你没看清画面"那条分支，
     * 那条分支禁止提任何具体东西 ⇒ 观众线索全白给）。 */
    return Array.isArray(b.audience) && b.audience.length > 0
  })
  if (!hasVisual && list.length) {
    const ids = list.map((b) => `#${b.id} ${round2(b.t0)}s-${round2(b.t1)}s`).join(' / ')
    const title = String(work.title || '').slice(0, 120)
    const creator = String(work.creator || '').slice(0, 60)
    const desc = String(work.description || '').slice(0, 240)
    return [
      `【你在陪主人看的是${title ? `《${title}》` : '一部片子'}】${creator ? ` UP主：${creator}` : ''}${desc ? ` 简介：${desc}` : ''}`,
      `（这一段你**还没看清画面**，所以你只知道这部片是什么，不知道此刻在演什么）`,
      ids,
      '',
      `【你是谁】${k.name}${k.desc ? '：' + k.desc : ''}${k.chatStyle ? '。说话方式：' + k.chatStyle : ''}`,
      `【主人的口味】每个片段给 **${perBeat} 句**短弹幕，像你一个人在那儿忍不住连珠炮。`,
      '【规则】',
      '· **不许描述画面**：你看不到这一刻的画面，不许说"普通画面""看不清""画面里…"这种话。',
      '· **只说跟这部片子有关的话**：从标题/简介看出来的题材、类型、UP主是谁，你对这部片的印象、期待、吐槽。',
      '· **不许跟主人说话**！不许夸他、不许催他开口、不许要东西、不许提"主人"。',
      '   你是**自己在这儿看**，弹幕是给一起看片的人看的，不是跟他聊天。',
      '· 不许编剧情、不许说具体画面里的东西（你没看到）。',
      '· 可以很短（"诶""等一下""嗯"），但每句都要**跟这部片子**有关。',
      '· 不许重复最近说过的句子；不要客服腔、不要总结。',
      '· 不要用"观众/大家/本片"，就用"这部"。',
      '',
      `【最近说过的话（别重复）】${recent.length ? recent.slice(-12).join(' / ') : '（无）'}`,
      '',
      `【输出】只输出 JSON，不要解释：`,
      `{"beats":[{"id":"上面某个 id（不要带 #）","lines":["第1句","第2句"]}],"tone":"soft|happy|excited|worried|teasing|curious|calm","intensity":0.0,"expression":"smile|worried|pout|sleepy|none","evidence":"","confidence":0.0}`,
    ].filter(Boolean).join('\n')
  }
  const rows = list.map((b) => {
    const fact = buildFactPack(b, { identity: ctx.identity })
    let scene = String(fact?.scene?.text || b.note || b.evidence || b.label || '').slice(0, 90)
    /* 🔴🔴 2026-11-22 B站：没有视觉标注的拍，用**真实观众弹幕**当画面线索。
     *   这是全片 100% 覆盖的对齐依据（弹幕时间戳就是播放位置）。 */
    const aud = Array.isArray(b.audience) ? b.audience.filter(Boolean).slice(0, 4) : []
    if (!scene && aud.length) scene = `这一刻观众在说：${aud.join(' / ')}`
    const reaction = b.reaction === true || (b.source === 'uncovered' && !aud.length)
    if (reaction) scene = '（无画面依据：只许写碎片反应，不许描述画面）'
    /* 有画面事实时也别丢掉观众线索：真实弹幕是同一时刻的第二依据，
     * 缺拍补漏时能补出更多「有具体东西」的句子。 */
    const audLine = aud.length && scene && !scene.includes('这一刻观众在说')
      ? `；这一刻观众在说：${aud.join(' / ')}`
      : ''
    return `#${b.id} ${round2(b.t0)}s-${round2(b.t1)}s｜${b.kind || 'normal'}｜画面：${scene || '（只看到普通画面）'}${audLine}`
  }).join('\n')
  /* 🔴🔴 2026-11-20 主人：「说的内容你自己看下，是不是跟视频的关联性不大？」
   *   有画面标注时，prompt 里**只有逐帧的画面描述，没有"这是哪部片"** ——
   *   模型能看到"俯看装甲车、路面白线"，却不知道这是 GTA6 的载具视频，
   *   于是只能说些泛泛的"这车挺稳"——跟片子对不上。
   *   ⇒ 把作品信息（标题/UP主/简介）也带进去（陪看模式早就有，有画面这条漏了）。 */
  const workLine = work.title
    ? `【你在看的这部】《${String(work.title).slice(0, 120)}》${work.creator ? ` UP主：${String(work.creator).slice(0, 60)}` : ''}${work.description ? ` 简介：${String(work.description).slice(0, 200)}` : ''}`
    : ''
  return [
    workLine,
    `【这一批要配的画面】共 ${list.length} 个连续片段，按顺序播：`,
    rows,
    '',
    `【你是谁】${k.name}${k.desc ? '：' + k.desc : ''}${k.chatStyle ? '。说话方式：' + k.chatStyle : ''}`,
    `【主人的口味】他要热闹：每个片段给 **${perBeat} 句**短弹幕，像你一个人在那儿忍不住连珠炮。`,
    '【规则】',
    /* 🔴🔴🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」「跟画面压根没关系」。
     *   以前这三条是「至少 1/3 有内容、其余可以是碎片反应」「碎片也算一句」——
     *   等于允许七成的句子是空词 ⇒ 屏幕上全是「啊这」「唔」。
     *   ⇒ 现在：**每一句**都必须提到该片段画面里的具体东西。 */
    `· 每句不超过 26 字；**每一句都要提到该片段画面里的具体东西**（人/动作/颜色/物体/屏幕上的字或数字）。`,
    '· **禁止空词凑数**：「啊这」「唔」「诶」「诶嘿」「好家伙」「不是吧」「等一下」「我看到了」「我心里咯噔一下」「先让我缓缓」这类，一句都不许出现。',
    '· 标着「无画面依据」的片段：**直接不给这个片段写**（空数组），不要拿碎片反应凑数。',
    /* 🔴 2026-11-22：观众弹幕只当线索，不许照抄，也不许写成空感受。 */
    '· 标着「这一刻观众在说」的片段：那几句是**别的观众**发的弹幕，只当**画面线索**（他们注意到了什么）；'
      + '**用你自己的话写**，必须提到他们提到的具体东西（人/物/动作），绝对不许照抄原句。',
    '· 不许把后一个片段的内容提前说到前一个片段里；每个 id 只能写自己那一段。',
    '· 不要重复最近说过的句子；不要每段都总结剧情、不要影评、不要客服腔。',
    '· 称呼用“你/主人”（私下），不要用“观众/大家/本片”。',
    '',
    `【最近说过的话（别重复）】${recent.length ? recent.slice(-12).join(' / ') : '（无）'}`,
    '',
    `【输出】只输出 JSON，不要解释：`,
    `{"beats":[{"id":"上面某个 id（不要带 #）","lines":["第1句","第2句"]}],"tone":"soft|happy|excited|worried|teasing|curious|calm","intensity":0.0,"expression":"smile|worried|pout|sleepy|none","evidence":"这一批最关键的画面对应，不超过40字","confidence":0.0}`,
  ].filter(Boolean).join('\n')
}

/** 从 beat 里抽可被台词回指的具体锚点。
 *  先放完整条目（note/evidence 用顿号分隔的具体信息），再补旧标签的 2–4 字
 *  n-gram 兼容历史台词；这样 prompt 里先看到的是「粉色赛道 / LAP 5/7」，
 *  不再是「色掌 / 机赛」这种跨词碎片。 */
export function anchorsFromBeat(beat = {}) {
  const stop = new Set(['画面', '片段', '当前', '这个', '那个', '一个', '人物', '左右', '中间', '时候', '这里', '那里', '看到', '看得见'])
  const out = []
  const add = (x) => {
    const s = String(x || '').replace(/\s+/g, ' ').trim()
    if (!s || s.length < 2 || s.length > 24) return
    if (stop.has(s) || out.includes(s)) return
    out.push(s)
  }
  const label = String(beat?.label || '').trim()
  add(label)
  /* note/evidence：按顿号/分号/标点切成条目——模型被要求把具体信息写成短条目。 */
  const text = [beat?.note, beat?.evidence].map((x) => String(x || '').trim()).filter(Boolean).join('；')
  const parts = text.split(/[、；;，,。.！!？?\n\r]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)
  for (const p of parts) {
    add(p)
    /* 英文/数字 UI：LAP、5/7、150cc、55km/h、金币08 */
    const toks = p.match(/\d+\s*\/\s*\d+|[A-Za-z]{2,}(?:\d+)?|\d+(?:\.\d+)?(?:cc|km\/h|%|名|圈|分|秒)?/gi) || []
    for (const t of toks) add(t.replace(/\s+/g, ''))
    /* 长中文条目补首尾四字：台词说「白色手柄」「彩虹赛道」也能回指。 */
    if (/^[\u4e00-\u9fa5]+$/.test(p) && p.length >= 6) {
      add(p.slice(0, 4))
      add(p.slice(-4))
    }
  }
  /* 旧标签 n-gram 放最后：只做台词闸兜底，不占 prompt 的前排展示。 */
  if (label) {
    const runs = label.match(/[\u4e00-\u9fa5A-Za-z0-9]{2,}/g) || []
    for (const run of runs) {
      for (let n = 2; n <= Math.min(4, run.length); n++) {
        for (let i = 0; i + n <= run.length; i++) add(run.slice(i, i + n))
      }
    }
  }
  return out.slice(0, 48)
}

const normalizeLine = (text) => String(text || '')
  .replace(/[\s，。！？、；：,.!?;:~～…—“”"'「」『』（）()]/g, '')
  .replace(/[呀啦呢吧嘛哦喔诶嘿哈嗯啊]/g, '')

const lineBigrams = (text) => {
  const s = normalizeLine(text)
  const out = new Set()
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
  return out
}

/** 两句是不是“换皮重复”。 */
export function similarLine(a, b) {
  const x = normalizeLine(a), y = normalizeLine(b)
  if (!x || !y) return false
  if (x === y) return true
  if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return true
  const A = lineBigrams(x), B = lineBigrams(y)
  if (!A.size || !B.size) return false
  let inter = 0
  for (const z of A) if (B.has(z)) inter++
  return inter / Math.max(A.size, B.size) >= 0.62
}

const CARE_TOPICS = [
  { key: 'shoulder', re: /肩膀|肩紧|松肩|松松肩/ },
  { key: 'eyes', re: /眼睛|眨眼|眼酸|酸了/ },
  { key: 'water', re: /喝水|水杯|口渴/ },
  { key: 'pace', re: /慢慢看|不着急|慢慢来|慢慢就好/ },
  { key: 'company', re: /陪着你|陪你看|我在这|靠过来|靠一会儿/ },
  { key: 'relax', re: /放松|松松|紧着/ },
]
const topicOfLine = (text) => CARE_TOPICS.find((x) => x.re.test(String(text || '')))?.key || ''

const READ_MIND_RE = /(感觉|好像|可能|也许|似乎|像是在|像是在想|在想什么|心里想|心里觉得|估计|大概|应该是在|等什么|发呆|觉得(?:她|他)|认为(?:她|他))/

const VISUAL_TOKENS = [
  '红', '橙', '黄', '绿', '青', '蓝', '紫', '粉', '黑', '灰', '棕', '白', '金', '银',
  '衬衫', '衣服', '裙', '头发', '眼睛', '手', '脸', '门', '车', '桌', '屏幕', '画面',
  '镜头', '背景', '字幕', '房间', '天空', '海', '山', '树', '猫', '狗', '鸟', '花',
  '杯', '帽', '鞋', '包', '刀', '剑', '枪', '手机', '电脑', '窗', '床', '墙', '灯',
]

/** 台词里出现的具体视觉词，必须在对应 fact 文本里也出现；否则就是新增了画面里没有的东西。 */
function missingVisualTokens(text = '', factText = '') {
  const t = String(text || '')
  const f = String(factText || '')
  const miss = []
  for (const tok of VISUAL_TOKENS) {
    if (!t.includes(tok)) continue
    /* 近义：抬臂=抬手，长发=头发。同义不算新增画面里没有的东西。 */
    const synonym = tok === '手' ? ['臂', '手臂', '手掌']
      : tok === '头发' ? ['发', '长发', '短发']
        : tok === '衣服' ? ['衣', '上衣', '外衣', '衬衫']
          : []
    if (f.includes(tok) || synonym.some((x) => f.includes(x))) continue
    miss.push(tok)
  }
  return miss
}

/**
 * 表演质量闸：没有画面锚点、读心、换皮重复、主题刷屏、旁白腔、身份臆测、
 * 没有画面依据的衣服颜色/物体，全部丢掉。返回可直接入队的字符串数组。
 */
export function filterPerformanceLines(lines = [], opt = {}) {
  const beat = opt.beat || {}
  const factPack = opt.factPack || buildFactPack(beat)
  const identityKnown = Boolean(factPack?.identity?.known || opt.identityKnown)
  const anchors = Array.isArray(beat.anchors) && beat.anchors.length ? beat.anchors.slice() : anchorsFromBeat(beat)
  /* 🔴🔴 2026-11-22 B站：真实观众弹幕里**提到的具体东西**也算锚点 ——
   *   没有视觉标注的拍原来没有任何依据 ⇒ 只能写空词（主人最恨的那种）。
   *   有了这些锚点，「水杯复制术」「液面」这类具体词才允许出现在台词里。 */
  if (Array.isArray(beat.audience) && beat.audience.length) {
    for (const a of anchorsFromBeat({ evidence: beat.audience.join('、') })) {
      if (!anchors.includes(a)) anchors.push(a)
    }
  }
  /* 数字/英文 UI 也是画面事实（LAP 5/7、150cc、55km/h），不能被中文锚点规则漏掉。 */
  const anchorText = [beat?.label, beat?.note, beat?.evidence].map((x) => String(x || '')).join(' ')
  const anchorTokens = (anchorText.match(/\d+\s*\/\s*\d+|[A-Za-z]{2,}(?:\d+)?/g) || [])
    .map((x) => x.replace(/\s+/g, '')).filter((x) => x.length >= 2)
  const dense = String(opt.density || '') === 'high' || String(opt.density || '') === 'shield'
  /* 高密度：最近 60 条就够防"跨拍复读"；再大反而把 30 句同拍台词全判成重复。
   * 🔴 2026-11-20 主人：「看得我云里雾里的这弹幕」——实测同一句飘了两遍。
   *   根因之一：normal 档只带最近 **24** 条，而一批就是 16~80 句
   *   ⇒ 上一批的尾巴早就滑出窗口 ⇒ 同一句又来一遍。
   *   ⇒ normal 档的窗口 24 → 48（配合"发出侧 90 秒原句闸"双保险）。 */
  const recent = Array.isArray(opt.recentLines) ? opt.recentLines.slice(dense ? -60 : -48) : []
  const max = Math.max(0, Math.min(80, Number(opt.max ?? (dense ? 40 : 12))))
  const factList = Array.isArray(factPack?.facts) ? factPack.facts.filter((x) => x && (x.text || x.id) && x.source !== 'metadata') : []
  const hasStructuredFacts = Array.isArray(beat?.facts) && beat.facts.length > 0
  const audienceText = Array.isArray(beat?.audience) ? beat.audience.map((x) => String(x || '')).filter(Boolean).join('；') : ''
  const allFactText = [
    hasStructuredFacts
      ? factList.map((x) => String(x.text || '')).join('；')
      : [factList.map((x) => String(x.text || '')).join('；'), beat?.label, beat?.note, beat?.evidence].filter(Boolean).join('；'),
    audienceText,
  ].filter(Boolean).join('；')
  const out = []
  const topicCount = new Map()
  for (const text of recent) {
    const topic = topicOfLine(text)
    if (topic) topicCount.set(topic, (topicCount.get(topic) || 0) + 1)
  }
  for (const raw of Array.isArray(lines) ? lines : []) {
    const rawItem = raw && typeof raw === 'object' ? raw : { text: raw }
    const text = sanitizeLine(rawItem.text, 30)
    if (!text || out.length >= max) continue
    if (READ_MIND_RE.test(text)) continue
    const factId = String(rawItem.factId || '').trim()
    const chosen = factId ? factList.find((x) => String(x.id) === factId) : null
    /* factId 必须真的存在；模型瞎编一个 id 也算不合格。 */
    if (factId && !chosen) continue
    /* 观众弹幕是同一时刻的第二线索：检查“有没有新增画面里没有的东西”时
     * 把它算进来，但不能拿它替代 factId 对应的原始事实。 */
    const factText = chosen
      ? [String(chosen.text || ''), audienceText].filter(Boolean).join('；')
      : allFactText
    const fact = checkPerformanceLine(text, factPack, { identityKnown })
    if (!fact.ok) continue
    /* 全量事实检查：句中每个具体视觉词都必须在该 fact 里出现；多一个“不认识的东西”就丢。 */
    if (missingVisualTokens(text, factText).length) continue
    const factAnchorOk = chosen ? (() => {
      if (!factText) return false
      const runs = factText.match(/[\u4e00-\u9fa5A-Za-z0-9]{2,}/g) || []
      for (const run of runs) {
        for (let i = 0; i + 2 <= run.length; i++) if (text.includes(run.slice(i, i + 2))) return true
      }
      return false
    })() : false
    if (chosen && !factAnchorOk) continue
    const plainLen = text.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').length
    /* 高密度：8 个字以内的短句允许同批相似（真实弹幕就是一堆人同时笑）；
     *   普通档仍是 5 字以内，避免复读。 */
    const shortReaction = isPureReaction(text) || plainLen <= (dense ? 8 : 5)
    /* 🔴 短反应（「哈哈哈」「诶？」「好家伙」）允许同批/跨批出现——
     *   真实弹幕里本来就是一堆人同时笑；用 0.62 相似度会把反应层砍空。
     *   带具体画面名词的短句仍按原规则去重，避免上一段画面借短句漏过去。 */
    const repeatExempt = isPureReaction(text) || (plainLen <= 8 && !VISUAL_NOUN_RE.test(text))
    if (!repeatExempt
      && (recent.some((x) => similarLine(text, x)) || out.some((x) => similarLine(text, x)))) continue
    const topic = topicOfLine(text)
    if (topic && (topicCount.get(topic) || 0) >= 1) continue
    /* 🔴🔴🔴 2026-11-22 主人（原话）：
     *   「你都有看不懂画面的毛病，还有很多云里雾里的词语，看着跟画面压根没关系啊，
     *     一直在乱说」「别老拿预设的词语来敷衍我」「重心应该放在能读懂当时画面」
     *
     *   ⇒ **取消所有"免锚点"的口子**。以前这几条豁免让「啊这」「唔」「诶嘿」
     *     「我心里咯噔一下」「先让我缓缓」这种空词一路通过 ⇒ 屏幕上全是敷衍。
     *   ⇒ 现在只有一条：**每句都必须能回指这一拍的具体内容**
     *     （画面里的人/物/动作/颜色/字幕/数字，或真实观众提到的具体东西）。
     *   ⇒ 回指不了 ⇒ 这句不要；这一拍没有任何可用依据 ⇒ **整拍不说话**。
     *     宁可安静，也不拿空词占屏。 */
    if (!factAnchorOk && !anchors.length && !anchorTokens.length) continue
    if (!factAnchorOk && !anchors.some((a) => text.includes(a)) && !anchorTokens.some((t) => text.includes(t))) continue
    if (topic) topicCount.set(topic, (topicCount.get(topic) || 0) + 1)
    out.push(text)
  }
  return out
}

/** 生成型 prompt：只给当前 beat 的事实包 + 人格 + 情绪 + 最近说过的话。 */
export function buildPerformanceQuestion(beat = {}, ctx = {}) {
  const b = beat || {}
  const k = personaKernel(ctx.persona || {})
  const mood = ctx.mood || {}
  const recent = Array.isArray(ctx.recentLines) ? ctx.recentLines.slice(-12) : []
  const owner = ctx.owner || {}
  const density = String(ctx.density || 'normal')
  const target = Math.min(
    targetLineCount(b, ctx.persona || {}, mood, { density }),
    maxLinesForBeat(b, ctx.persona || {}, mood, { density }),
  )
  /* 🔴🔴🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」「一直在乱说」。
   *   这一支以前专门让人「只写碎片反应」⇒ 就是空词的源头。
   *   ⇒ 现在：**没有画面依据就不说话**（lines 必须是空数组）。 */
  if (b.reaction === true || b.source === 'uncovered') {
    return [
      `当前片段：${round2(b.t0)}s–${round2(b.t1)}s（${b.kind || 'scene'}）`,
      '（这一段**没有可用的画面依据**，也**没有真实观众线索**）',
      '只输出严格 JSON：{"lines":[],"tone":"calm","intensity":0.0,"expression":"none","evidence":"","confidence":0.0}',
      'lines 必须是空数组。不许写「啊这」「唔」「诶」「好家伙」「等一下」「我看到了」这类空词凑数。',
    ].join('\n')
  }
  const factPack = ctx.factPack || buildFactPack(b, { identity: ctx.identity })
  const ref = subjectRef(factPack)
  const subjectText = (factPack.subjects || []).map((s) => {
    const clothes = (s.attributes?.clothing || []).map((c) => `${c.noun}是${c.color}色`)
    return `${s.ref || '画面里的人'}${clothes.length ? '，' + clothes.join('、') : '，衣着颜色未确认'}`
  }).join('；')
  const anchorLabel = (b.note || b.evidence || extractClothingFacts(b.label || '').length) ? '' : (b.label || '')
  const anchorEvidence = String(b.evidence || '').replace(/女子|男子/g, '')
  const anchors = Array.isArray(b.anchors) && b.anchors.length ? b.anchors : anchorsFromBeat({ label: anchorLabel, note: b.note || '', evidence: anchorEvidence })
  return [
    `当前片段：${round2(b.t0)}s–${round2(b.t1)}s（${b.kind || 'scene'}）`,
    b.verified === true ? '画面来源：当前视频元素的可信帧（同一视频、进度连续）' : '',
    '【你能确认的画面事实】（只当依据，不要照抄）：',
    `画面：${factPack.scene?.text || '只看到一段普通画面'}`,
    b.label && factPack.labelTrust && b.label !== factPack.scene?.text ? `索引备注（只作索引，不要照抄，也不要当事实）：${b.label}` : '',
    subjectText ? `画面主体：${subjectText}` : '',
    (factPack.identity?.title || factPack.identity?.ownerName)
      ? `作品信息：${factPack.identity?.title ? `视频标题《${factPack.identity.title}》；` : ''}${factPack.identity?.ownerName ? `发布者是${factPack.identity.ownerName}；` : ''}${factPack.identity?.description ? `简介：${factPack.identity.description}；` : ''}标题/简介只是作品信息，不要把它当剧情，也不要推断发布者本人是否出镜。`
      : '',
    factPack.identity?.known ? `身份：${factPack.identity.declaredName || '视频信息已明确'}`
      : '身份：画面里的人物身份未知，不要猜 UP主/演员/角色名/本人。',
    `不确定：${factPack.uncertain.join('、')}；这些都不能说成事实。`,
    anchors.length ? `可以回指的画面细节：${anchors.slice(0, 16).join('、')}` : '',
    `她的情绪余温：唤醒 ${round2(mood.arousal ?? 0)}，兴趣 ${round2(mood.interest ?? 0.4)}`,
    `主人状态：${owner.paused ? '暂停中' : '播放中'}${owner.justSeeked ? '，刚拖动进度' : ''}`,
    recent.length ? `她最近说过（不要重复这些主题/句式）：${recent.join(' / ')}` : '',
    `这次目标：${target} 句左右（0–8 句），可以更少，不要为了凑数重复。`,
    `【这一拍怎么说】**每句都要落到画面里看得见的具体东西**（谁/在做什么/什么颜色/什么物体/屏幕上的字）；不许用「啊这」「唔」「诶」「好家伙」「等一下」这类空词凑数，指不出具体东西就少说或不说。不要整批都写成「${ref}+动作」的旁白。`,
    `【称呼】用“${ref}”或“这位/画面里的人”，不要用档案式、第三人称记录腔的称呼；不知道身份就不要猜。`,
    '硬规矩：不要写“感觉/好像/可能/她在想什么”这种读心句；不要把索引备注里的词直接当事实。',
    '除非主人刚暂停、叹气或回退，否则不要问肩膀、眼睛、喝水、休息这些身体话题。',
    `用${k.name}的口吻，对主人说话；只根据这段画面，不剧透后面。`,
    '只输出严格 JSON：{"lines":[...],"tone":"...","intensity":0.0,"expression":"...","evidence":"...","confidence":0.0}',
  ].filter(Boolean).join('\n')
}

/** 更新情绪余温；高能后慢慢回落，不是每帧重置。 */
export function updateMood(mood = {}, beat = {}, parsed = {}) {
  const cur = mood && typeof mood === 'object' ? mood : {}
  const intensity = clamp01(parsed.intensity ?? beat.importance ?? 0.3)
  const arousal = Math.max(clamp01(cur.arousal ?? 0) * 0.82, intensity)
  const interest = Math.max(clamp01(cur.interest ?? 0.35) * 0.94, Math.min(1, 0.3 + intensity * 0.5))
  return { arousal: round2(arousal), interest: round2(interest) }
}

/** 影厅里的一句话长度限制：太长看着不像弹幕。 */
export function sanitizeLine(text, max = 30) {
  return clean(text, max).replace(/^["'「『]+|["'」』]+$/g, '').trim()
}
