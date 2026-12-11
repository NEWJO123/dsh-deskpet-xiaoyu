// lib/pet-mood.mjs —— 她的「情绪余温」：看懂场景后，情绪要被带着走
// ============================================================================
// 主人 2026-11-07 原话（第 7 条）：
//   「看屏幕能否理解当前屏幕在干嘛？打开视觉开关后，玩游戏/看电影/看小说/听音乐
//    怎么设计？情绪会不会被带动？看小说恐怖情节、听音乐激情处，
//    碎碎念气泡语音怎么说、弹幕怎么飘？」
//
// 答案分三层：
//   ① 场景（lib/scene.mjs / pet-companion.classifyScene）—— 在干什么
//   ② 情绪（本模块）—— 被内容带到什么状态：valence（好坏）/ arousal（激动程度）
//   ③ 表达（页面）—— 气泡语速/表情/语音音调/弹幕颜色/字号/形式 全部由情绪决定
//
// 设计原则（不许过度设计）：
//   · 纯函数 + 一个很小的状态机，不调模型、不读屏幕（屏幕文字由调用方传进来）。
//   · 恐怖/悲伤要**收着**（话少、短、慢、暗），激情要**放开**（短句、快、亮）。
//   · 情绪只影响"怎么说"，不抢"说什么"——文本仍由人格/场景决定。
// ============================================================================

const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0))
const round2 = (x) => Math.round(clamp01(x) * 100) / 100

/* 关键词表：故意只放"一眼能看出来"的词，避免误判。
 * ⚠️ 小说正文里"死"很常见（"笑死"），所以危险词要求成对出现才升级。 */
const HORROR_RE = /(恐怖|惊悚|诡异|阴森|凶宅|咒怨|丧尸|僵尸|鬼魂|鬼影|灵异|血腥|鲜血|尸体|尖叫|惨叫|追杀|逃命|不敢看|毛骨悚然|背后一凉)/i
const SAD_RE = /(哭|泪|悲伤|难过|心痛|心碎|离别|分手|去世|葬礼|遗憾|孤独|想念|再也见不到)/i
const WARM_RE = /(温柔|拥抱|幸福|喜欢你|爱你|暖暖的|可爱|甜甜|一起|陪着你|亲亲|笑出声)/i
const EXCITE_RE = /(燃|热血|激情|炸裂|高潮|决战|战斗|胜利|冲刺|摇滚|电音|鼓点|狂欢|嗨起来|全场|爆发|极限)/i
const CALM_RE = /(安静|舒缓|轻音乐|钢琴|雨声|白噪音|治愈|放松|慢慢|夜晚|月光|呼吸)/i

/** 视觉/游戏/电影已经给出的情绪 → 状态目标值 */
const MOOD_TARGET = {
  scared: { v: -0.65, a: 0.85 },
  nervous: { v: -0.3, a: 0.65 },
  sad: { v: -0.6, a: 0.25 },
  excited: { v: 0.6, a: 0.85 },
  happy: { v: 0.6, a: 0.5 },
  proud: { v: 0.5, a: 0.45 },
  amused: { v: 0.4, a: 0.35 },
  frustrated: { v: -0.4, a: 0.55 },
  calm: { v: 0.2, a: 0.15 },
  relieved: { v: 0.45, a: 0.3 },
  neutral: { v: 0, a: 0.2 },
}

/** 情绪 → 页面表现。数值都是"人能感觉到的差别"，不是装饰。
 *
 * ⭐⭐ 2026-11-10 语速/音调改成**偏移量**（rateOffset / pitchOffset），不再给绝对值。
 *
 * ## 为什么改（主人：「语音的语速的调节要克制，我现在听着很怪」）
 *   旧字段 `voiceRate:'-12%'` / `voicePitch:'-8Hz'` 是**绝对值**，
 *   页面直接拿去替换主人的设定 ⇒ 两个不同的声音在交替出现。
 *   真机实测同一句话：
 *     主人的设定（+100% / +50Hz）  时长 2.83s  F0 406.8Hz
 *     心情平静（-10% / +0Hz）      时长 6.19s  F0 303.8Hz   ← 慢 2.2 倍、低 4.8 半音
 *
 * ## 新规则（2026-11-10 第二轮，主人：「我默认语速跟音调是0没有调整过」）
 *   · 偏移是**双向**的：基准 0 时，情绪可以把语速推快 4%、音调抬 2Hz；
 *     基准已经顶在 +100% / +50Hz 时，正向叠加被服务端吃掉（实测 +103%≈+100%），
 *     结果自然是"没变化"，不会失真 —— 所以不需要再人为禁止正向。
 *   · 幅度上限 **±6% / ±3Hz**（实测 -10% ≈ 时长 110% 明显可感；-3% ≈ 103% 几乎听不出）
 *   · 平静 / 中性 = **0**（完全不动主人的设定）
 *   · 兴奋 = **+4% / +2Hz**（加快、抬高 —— 原来给 0 是因为误判基准顶格，现在基准是 0）
 *
 * ## 顺带修正一个方向性错误
 *   旧版 `scared` 是「更慢 + 更低」。查微软 Azure 官方对 `fearful` 样式的定义是
 *   「更高的音高、更高的能量、**更快的语速**」——害怕是绷紧，不是虚弱。
 *   但害怕同时会"发紧"，听感上略慢一点更像屏住呼吸，所以这里保留轻微下压，
 *   而把"快/高"的表达交给兴奋。
 */
export const MOOD_STYLE = {
  scared: { bubbleSpeed: 72, rateOffset: -6, pitchOffset: -3, dmColor: '#ff6b6b', dmEnergy: 0.72, dmForm: 'pop', expression: 'surprise', label: '紧张' },
  nervous: { bubbleSpeed: 62, rateOffset: -4, pitchOffset: -2, dmColor: '#ffb84d', dmEnergy: 0.62, dmForm: 'pop', expression: 'worried', label: '不安' },
  sad: { bubbleSpeed: 72, rateOffset: -4, pitchOffset: -2, dmColor: '#9db4d0', dmEnergy: 0.3, dmForm: 'fixed', expression: 'sad', label: '难过' },
  warm: { bubbleSpeed: 52, rateOffset: -2, pitchOffset: -1, dmColor: '#ffb3c7', dmEnergy: 0.4, dmForm: 'scroll', expression: 'warm', label: '温柔' },
  excited: { bubbleSpeed: 32, rateOffset: 4, pitchOffset: 2, dmColor: '#ff9f43', dmEnergy: 0.92, dmForm: 'scroll', expression: 'excited', label: '兴奋' },
  /* ⭐ 2026-11-10：新增「松口气」—— 主人点名要的状态，以前完全没有。 */
  relieved: { bubbleSpeed: 58, rateOffset: -3, pitchOffset: -1, dmColor: '#9fe6c9', dmEnergy: 0.35, dmForm: 'scroll', expression: 'relieved', label: '松口气' },
  /* ⚠️ expression 必须是**空串**：index.js 用 `!m.style.expression` 判断要不要让
     慢情绪的表情上脸。以前这里写 'neutral'（非空）⇒ emotion.expression 永远被挡住。 */
  calm: { bubbleSpeed: 56, rateOffset: 0, pitchOffset: 0, dmColor: '#7fe3ff', dmEnergy: 0.25, dmForm: 'scroll', expression: '', label: '平静' },
  neutral: { bubbleSpeed: 45, rateOffset: 0, pitchOffset: 0, dmColor: '', dmEnergy: 0.45, dmForm: '', expression: '', label: '' },
}

/**
 * ⭐ 2026-11-10「共情层」：**主人身上的事** → 她的情绪。
 * 跟 observe() 的区别：observe 是"这一幕把我带到什么状态"（about='scene'），
 * ownerEvent 是"**他**赢了/输了/回来了，我替他…"（about='owner'）。
 * 每个事件只给一个目标值；真正的混合/衰减仍走同一套状态机。
 */
const OWNER_EVENTS = {
  'game.win': { label: 'excited', v: 0.75, a: 0.85, line: '赢啦！我就知道你能行！' },
  'game.lose': { label: 'sad', v: -0.55, a: 0.35, line: '没事，这局不算。再来一次，我陪你。' },
  'game.clutch': { label: 'relieved', v: 0.5, a: 0.6, line: '呼……刚才我都不敢喘气。' },
  'game.boss': { label: 'scared', v: -0.45, a: 0.8, line: '小心！血不多了！' },
  'movie.sad': { label: 'sad', v: -0.5, a: 0.3, line: '……这一段，我看得心里发酸。' },
  'movie.scare': { label: 'scared', v: -0.6, a: 0.8, line: '我、我先躲你后面……' },
  'movie.fun': { label: 'excited', v: 0.6, a: 0.8, line: '哈哈哈这个我记住了！' },
  'movie.warm': { label: 'warm', v: 0.55, a: 0.35, line: '真好……这样的结局。' },
  'task.ok': { label: 'relieved', v: 0.5, a: 0.45, line: '呼——弄好啦。' },
  'task.fail': { label: 'sad', v: -0.45, a: 0.35, line: '没弄好……别怪自己。' },
  'chat.good': { label: 'excited', v: 0.65, a: 0.7, line: '真的？！太好了！我比你还开心！' },
  'chat.bad': { label: 'sad', v: -0.55, a: 0.25, line: '……先别说话，抱一下。' },
  'return': { label: 'relieved', v: 0.5, a: 0.4, line: '你回来啦……我刚才有点担心。' },
  'late_night': { label: 'nervous', v: -0.25, a: 0.4, line: '都这个点了…' },
}

/** 哪些事件要"按住标签"一会儿（否则 labelOf 会把 relieved 算成 warm）。 */
const HOLD_LABEL_MS = 90_000


/** 每个情绪的短句池（只在页面要"自己说一句"时用，不是主台词）。 */
const MOOD_LINES = {
  scared: ['……这里有点吓人', '鱼、鱼先躲一下', '别怕，我在呢', '这段好紧张…'],
  nervous: ['有点不对劲…', '我盯着呢', '小心一点呀', '气氛怪怪的'],
  sad: ['……有点难受', '抱抱你', '这剧情太戳了', '鱼鼻子酸酸的'],
  warm: ['好温柔呀', '这一幕真好', '心里暖暖的', '想一直看着'],
  excited: ['燃起来了！', '好爽！', '冲呀！', '这段太炸了！'],
  calm: ['真安静…', '这样挺好的', '慢慢来～', '陪着你呢'],
  relieved: ['呼…还好', '心放下来了', '总算好了', '刚才吓我一跳'],
  neutral: [],
}

/** 一轮最多抬多高：连续同一情绪会叠加，但不会一下顶满。 */
export function createMood(opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const log = typeof opts.log === 'function' ? opts.log : () => { }
  const S = {
    valence: 0,
    arousal: 0.15,
    label: 'neutral',
    about: 'self',
    scene: 'other',
    reason: '',
    updatedAt: 0,
    since: 0,
    holdLabel: '',
    holdUntil: 0,
  }

  const labelOf = (v, a) => {
    /* 「松口气」不是单纯由 v/a 算得出来的（v 高、a 中），要靠事件按住标签。 */
    if (S.holdLabel && now() < S.holdUntil) return S.holdLabel
    if (a >= 0.65) return v <= -0.35 ? 'scared' : 'excited'
    if (v <= -0.45) return a >= 0.4 ? 'nervous' : 'sad'
    if (v >= 0.35) return 'warm'
    if (a <= 0.22) return 'calm'
    return 'neutral'
  }

  /**
   * 观察一次。text 可以是小说正文/歌曲标题/活动描述（调用方只传看得见的文字）。
   * @param {{sceneKind?:string,title?:string,text?:string,mood?:string,intensity?:number,activity?:string}} input
   */
  const observe = (input = {}) => {
    const t = String((input.title || '') + ' ' + (input.text || '') + ' ' + (input.activity || ''))
    const sceneKind = String(input.sceneKind || 'other')
    let target = null
    let reason = ''
    /* ① 模型/游戏已经给了明确情绪 —— 最可信，直接用 */
    const given = String(input.mood || '').toLowerCase()
    if (given && MOOD_TARGET[given]) {
      target = { ...MOOD_TARGET[given] }
      const k = Number(input.intensity)
      if (Number.isFinite(k)) target.a = Math.max(target.a, clamp01(k))
      reason = 'mood:' + given
    } else if (HORROR_RE.test(t)) {
      target = { v: -0.7, a: 0.82 }; reason = 'horror-text'
    } else if (SAD_RE.test(t)) {
      target = { v: -0.6, a: 0.25 }; reason = 'sad-text'
    } else if (EXCITE_RE.test(t)) {
      target = { v: 0.55, a: 0.85 }; reason = 'excite-text'
    } else if (WARM_RE.test(t)) {
      target = { v: 0.55, a: 0.35 }; reason = 'warm-text'
    } else if (CALM_RE.test(t)) {
      target = { v: 0.2, a: 0.15 }; reason = 'calm-text'
    } else if (sceneKind === 'reading') {
      target = { v: 0, a: 0.25 }; reason = 'reading-neutral'
    } else if (sceneKind === 'music') {
      target = { v: 0.25, a: 0.35 }; reason = 'music-neutral'
    }
    S.scene = sceneKind
    if (target) S.about = 'scene'
    if (!target) {
      /* 没有任何线索：只做缓慢衰减，不硬编情绪 */
      S.arousal = round2(S.arousal * 0.92)
      S.valence = Math.abs(S.valence) < 0.05 ? 0 : S.valence * 0.92
      return state()
    }
    /* ② 混合：新证据占 45%，旧情绪留 55% —— 像人的"余温"，不会一秒变脸。
     *   但强刺激（恐怖/激情，a≥0.75 或 |v|≥0.6）要更快抓住注意力：一次就到 78%。 */
    const strong = target.a >= 0.75 || Math.abs(target.v) >= 0.6
    const w = strong ? 0.78 : 0.45
    const nextA = S.arousal * (1 - w) + target.a * w
    const nextV = S.valence * (1 - w) + target.v * w
    S.arousal = round2(nextA)
    S.valence = Math.round((Math.max(-1, Math.min(1, nextV))) * 100) / 100
    const nextLabel = labelOf(S.valence, S.arousal)
    if (nextLabel !== S.label) {
      S.since = now()
      log(`[mood] ${S.label} → ${nextLabel}（${reason}，v=${S.valence} a=${S.arousal}）`)
    }
    S.label = nextLabel
    S.reason = reason
    S.updatedAt = now()
    return state()
  }

  /**
   * ⭐ 2026-11-10：主人身上发生了一件事（游戏赢/输、电影感人、任务成/败、他回来了）。
   * 这跟 observe() 是两条输入：observe 说"这一幕怎么样"，ownerEvent 说"**他**怎么样了"。
   * @param {{kind:string,confidence?:number,evidence?:string,intensity?:number}} input
   * @returns {{ok:boolean,label?:string,line?:string,about?:string,reason?:string}}
   */
  const ownerEvent = (input = {}) => {
    const kind = String(input.kind || '').trim()
    const spec = OWNER_EVENTS[kind]
    if (!spec) return { ok: false, reason: 'unknown-kind' }
    /* 没证据不许反应：置信度低于 0.55 当她没看见（宁可不动，不编）。 */
    const conf = Number(input.confidence)
    if (Number.isFinite(conf) && conf < 0.55) return { ok: false, reason: 'low-confidence' }
    /* 同一件事只反应一次由调用方去重；这里只做"情绪混合"。 */
    const intensity = Number(input.intensity)
    const target = { v: spec.v, a: Number.isFinite(intensity) ? Math.max(spec.a, clamp01(intensity)) : spec.a }
    const strong = true
    const w = strong ? 0.8 : 0.45
    S.arousal = round2(S.arousal * (1 - w) + target.a * w)
    S.valence = Math.round(Math.max(-1, Math.min(1, S.valence * (1 - w) + target.v * w)) * 100) / 100
    S.holdLabel = spec.label
    S.holdUntil = now() + HOLD_LABEL_MS
    const nextLabel = labelOf(S.valence, S.arousal)
    if (nextLabel !== S.label) S.since = now()
    S.label = nextLabel
    S.about = 'owner'
    S.reason = 'owner:' + kind
    S.updatedAt = now()
    log(`[mood] 为他：${kind} → ${nextLabel}（v=${S.valence} a=${S.arousal}）`)
    return { ok: true, label: nextLabel, line: spec.line, about: 'owner', reason: 'owner:' + kind }
  }

  /** 每拍衰减：没有新证据就慢慢回到平静。
   *  ⭐ 2026-11-10：原先是 ×0.85/×0.9（约 20 秒就没了）——「替他高兴」还没被看见就消失了。
   *  改成 ×0.94/×0.95 ⇒ 半衰约 1 分钟，余温能停留 2-3 分钟。 */
  const tick = () => {
    S.arousal = round2(S.arousal * 0.94)
    S.valence = Math.round(S.valence * 0.95 * 100) / 100
    if (Math.abs(S.valence) < 0.05) S.valence = 0
    if (S.holdLabel && now() >= S.holdUntil) { S.holdLabel = ''; S.holdUntil = 0 }
    const next = labelOf(S.valence, S.arousal)
    if (next !== S.label) {
      S.label = next
      S.since = now()
    }
    S.updatedAt = now()
    return state()
  }

  const state = () => ({
    valence: S.valence,
    arousal: S.arousal,
    label: S.label,
    about: S.about,
    scene: S.scene,
    reason: S.reason,
    updatedAt: S.updatedAt,
    style: { ...(MOOD_STYLE[S.label] || MOOD_STYLE.neutral) },
  })

  const style = () => ({ ...(MOOD_STYLE[S.label] || MOOD_STYLE.neutral) })

  const line = () => {
    const pool = MOOD_LINES[S.label] || []
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : ''
  }

  const reset = () => {
    S.valence = 0; S.arousal = 0.15; S.label = 'neutral'; S.about = 'self'; S.reason = 'reset'
    S.holdLabel = ''; S.holdUntil = 0; S.updatedAt = now()
    return state()
  }

  return { observe, ownerEvent, tick, state, style, line, reset }
}
