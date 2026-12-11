// lib/pet-voice-line.mjs —— 她的「表达层」：事实 → 她怎么理解 → 说不说、怎么说
// ============================================================================
// 2026-11-08 反应层 v2：
//   · activity 只是事实，不再直接进气泡；先经过 appraiseActivity 判断意义；
//   · 允许沉默，允许只给表情；先读人的状态，再说自己的感受；
//   · INFP 的 reactions 矩阵按场景 × 意图组织，禁止复读 activity.detail；
//   · memory 只作为「上次你说……」的 follow_up 素材，最多 2–3 条、30 分钟一次。
//
// 边界：
//   · 本地模板，0 token；模型只可能在以后的润色层出现，不在这里调用；
//   · 说不说、多久说一次、不重复，全部由本模块状态机控；
//   · 没有 reactions 的人格走旧的 notice/comment/care 池，保持兼容。
// ============================================================================

const SCENE_LABEL = {
  reading: '看书',
  coding: '写代码',
  writing: '写文档',
  watching_video: '看视频',
  listening_music: '听音乐',
  browsing: '上网',
  gaming: '玩游戏',
  chatting: '聊天',
  ai_work: '干活',
  idle: '发呆',
  away: '离开',
  other: '忙自己的事',
}

const DEFAULT_PROFILE = {
  tone: 'gentle',
  tempo: 'normal',
  selfName: '小鱼',
  address: '',
  sentenceLength: 'short',
  questionRate: 0.12,
  /* 注意：默认模板也不带 {detail}。事实只在 witness 的少数模板里出现，
   * 而且 INFP 的 reactions 已经改成“描述感受”而不是“播报窗口标题”。 */
  notice: ['咦，我看看…', '这边好像有点意思'],
  comment: ['看到这里，我想听你讲讲', '这个地方，我记下了'],
  care: ['先喝口水吧，我替你看着', '坐久了，起来动一下吧'],
  return: ['回来了呀，我一直在', '回来啦'],
  idle: ['我在这儿呢'],
  other: ['我在这儿呢，你忙你的', '需要我就叫我'],
}

const TONE_EMOTION = {
  gentle: 'warm',
  sharp: 'smirk',
  energetic: 'happy',
  dry: 'neutral',
}

const INTENT_FALLBACK = {
  witness: 'notice',
  attune: 'comment',
  care_body: 'care',
  share_joy: 'comment',
  follow_up: 'comment',
  imagine: 'comment',
  soft_ask: 'comment',
  self_disclose: 'comment',
  return: 'return',
}

const INTENT_EXPRESSION = {
  infp: {
    witness: 'smile', attune: 'worried', care_body: 'worried', share_joy: 'usume',
    follow_up: 'smile', imagine: 'shy', soft_ask: 'worried', self_disclose: 'shy', return: 'smile',
  },
  entp: {
    witness: 'smirk', attune: 'jito', care_body: 'sulk', share_joy: 'laugh',
    follow_up: 'smirk', imagine: 'surprise', soft_ask: 'smirk', self_disclose: 'sulk', return: 'smirk',
  },
  esfp: {
    witness: 'grin', attune: 'wow', care_body: 'wow', share_joy: 'grin',
    follow_up: 'grin', imagine: 'wow', soft_ask: 'grin', self_disclose: 'wink', return: 'wave',
  },
  istj: {
    witness: 'nod', attune: 'alert', care_body: 'tired', share_joy: 'approve',
    follow_up: 'nod', imagine: 'report', soft_ask: 'alert', self_disclose: 'nod', return: 'nod',
  },
}

function clip(s, n = 46) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function asArray(v) {
  return Array.isArray(v) ? v.filter((x) => String(x || '').trim()) : []
}

export function profileOf(persona) {
  const doc = persona && typeof persona === 'object' ? persona : {}
  const raw = doc.speech && typeof doc.speech === 'object' ? doc.speech : {}
  const merged = { ...DEFAULT_PROFILE, ...raw }
  merged.tone = String(merged.tone || 'gentle')
  merged.selfName = String(merged.selfName || '小鱼')
  merged.address = String(merged.address || '')
  merged.chattiness = Number(doc.mind?.chattiness)
  if (!Number.isFinite(merged.chattiness)) merged.chattiness = 0.5
  merged.personaId = String(doc.id || doc.persona || 'infp')
  merged.attention = doc.mind?.attention && typeof doc.mind.attention === 'object' ? doc.mind.attention : null
  for (const key of ['notice', 'comment', 'care', 'return', 'idle', 'other']) {
    if (!asArray(merged[key]).length) merged[key] = DEFAULT_PROFILE[key].slice()
  }
  merged.reactions = raw.reactions && typeof raw.reactions === 'object' ? raw.reactions : null
  return merged
}

/**
 * 纯函数：把活动事实翻译成「意义」。
 * @param {object} input { activity, mood, now }
 * @returns {{meaning:string,confidence:number,signals:string[],kind:string,at:number}}
 */
export function appraiseActivity(input = {}) {
  const activity = input.activity && typeof input.activity === 'object' ? input.activity : (input || {})
  const now = Number(input.now) || Date.now()
  const kind = String(activity.kind || 'other')
  /* 🔴 2026-11-11 真机 bug：活动状态机给的是**绝对时刻**（epoch），
   *   这里一直当"已经待了多久"用 ⇒ `long_sit:29906100min`（49 年）恒成立
   *   ⇒ 她的意义永远是 `tired` ⇒ 每 2 分钟一句「我在这儿呢，你忙你的」。
   *   自检全绿是因为测试里传的都是 120_000 这种时长。
   *   ⇒ 两种都收：大于 1e12 的当时间戳换算成时长。 */
  const rawSince = Number(activity.since) || 0
  const since = rawSince > 1e12 ? Math.max(0, now - rawSince) : rawSince
  const idleMs = Number(activity.idleMs)
  const moodLabel = String(input.mood?.label || 'neutral')
  const hour = new Date(now).getHours()
  const signals = []
  let meaning = 'neutral'
  let confidence = 0.5

  if (kind === 'away') {
    return { meaning: 'away', confidence: 0.95, signals: ['away'], kind, at: now }
  }
  if (kind === 'idle') {
    return { meaning: 'idle', confidence: 0.9, signals: ['idle'], kind, at: now }
  }
  if (kind === 'chatting') {
    return { meaning: 'social', confidence: 0.85, signals: ['chatting'], kind, at: now }
  }

  /* 情绪优先于场景：她先读人，再读任务。 */
  if (moodLabel === 'scared' || moodLabel === 'nervous') {
    meaning = 'scared'
    confidence = 0.78
    signals.push('mood:' + moodLabel)
  } else if (moodLabel === 'sad') {
    meaning = 'sad'
    confidence = 0.75
    signals.push('mood:sad')
  } else if (moodLabel === 'warm' || moodLabel === 'excited') {
    meaning = 'happy'
    confidence = 0.7
    signals.push('mood:' + moodLabel)
  } else if (hour >= 23 || hour < 6) {
    meaning = 'tired'
    confidence = 0.72
    signals.push('late_night')
  } else if (kind === 'ai_work' && Number.isFinite(idleMs) && idleMs >= 45_000 && idleMs < 10 * 60_000) {
    /* 和 AI 一起干活时"停下来不动"≈ 在等它算（真机上就是"等深度求索"/"等审批"）。
     * 这类时刻**最该陪一句**：主人在干等，最不打扰。 */
    meaning = 'waiting'
    confidence = 0.8
    signals.push('waiting:' + Math.round(idleMs / 1000) + 's')
  } else if ((kind === 'coding' || kind === 'writing')
    && Number.isFinite(idleMs) && idleMs >= 45_000 && idleMs < 10 * 60_000) {
    /* 只有写代码/写文档停下来才叫“卡住了”；读长文 45 秒没输入是正常阅读。 */
    meaning = 'stuck'
    confidence = 0.8
    signals.push('no_input:' + Math.round(idleMs / 1000) + 's')
  } else if ((kind === 'coding' || kind === 'writing' || kind === 'ai_work') && since >= 60_000
    && Number.isFinite(idleMs) && idleMs >= 0 && idleMs < 10_000) {
    meaning = 'focused'
    confidence = 0.74
    signals.push('flow:' + Math.round(since / 60000) + 'min')
  } else if (['watching_video', 'reading', 'listening_music'].includes(kind) && since >= 120_000) {
    meaning = 'absorbed'
    confidence = 0.7
    signals.push('scene:' + kind)
  } else if (since >= 45 * 60_000) {
    meaning = 'tired'
    confidence = 0.68
    signals.push('long_sit:' + Math.round(since / 60000) + 'min')
  } else if (kind && kind !== 'other') {
    meaning = 'neutral'
    confidence = 0.55
  }

  return { meaning, confidence, signals, kind, at: now }
}

/**
 * 纯函数：根据意义、场景、记忆、人格，选择「意图」。
 * 真正的随机沉默/冷却在 evaluate 里做，这里只给方向。
 */
export function selectIntent(input = {}) {
  const activity = input.activity || {}
  const kind = String(activity.kind || 'other')
  const appr = input.appraisal || appraiseActivity(input)
  const profile = input.profile || profileOf(input.persona)
  const changed = Boolean(input.changed)
  const wasQuiet = Boolean(input.wasQuiet)
  /* 同 appraiseActivity：活动状态机给的是绝对时刻，这里按"待了多久"用。 */
  const rawSince = Number(activity.since) || 0
  const since = rawSince > 1e12 ? Math.max(0, (Number(input.now) || Date.now()) - rawSince) : rawSince
  const memory = Array.isArray(input.memory) ? input.memory.filter((x) => x && x.text) : []
  const memoryReady = memory.length > 0 && input.memoryReady !== false

  if (kind === 'away') return { intent: 'silent', reason: 'away' }
  if (kind === 'idle') return { intent: 'respect_silence', reason: 'idle' }
  /* 聊天中不查岗：她可以安静陪着（比“你回来了”优先）。 */
  if (appr.meaning === 'social') return { intent: 'respect_silence', reason: 'social' }
  if (wasQuiet && changed) return { intent: 'return', reason: 'return' }

  /* 先照顾人，再说自己的联想。 */
  if (appr.meaning === 'tired') return { intent: 'care_body', reason: 'tired' }
  if (appr.meaning === 'sad' || appr.meaning === 'scared') {
    return { intent: profile.chattiness >= 0.5 ? 'attune' : 'respect_silence', reason: appr.meaning }
  }
  if (appr.meaning === 'stuck') return { intent: 'attune', reason: 'stuck' }
  /* ⭐ 2026-11-11：和 AI 一起干活、停下来等它算 —— 这是**陪伴窗口**，不是卡住。
   *   她要做的不是"查岗"，是照顾一下正在干等的人（"先喝口水吧"那种）。
   *   这也正是 17:00 那批被记住的话的口气。 */
  if (appr.meaning === 'waiting') return { intent: 'care_body', reason: 'waiting' }
  if (appr.meaning === 'happy') return { intent: 'share_joy', reason: 'happy' }
  if (memoryReady) return { intent: 'follow_up', reason: 'memory' }
  /* ⭐ 2026-11-11：连续打字不再"绝对闭嘴"。
   *   以前这里直接 respect_silence ⇒ 一写代码就半小时一句话都没有。
   *   现在交给"开口机会"判：正在敲键盘时 window 很低（≈0.12），自然还是不说；
   *   只有在真出新情况（换了场景/画面里出了事）时才可能低频率冒一句。 */
  if (appr.meaning === 'focused') return { intent: 'witness', reason: 'focused-low' }
  if (changed) return { intent: 'witness', reason: 'scene-change' }
  if (since >= 90_000) {
    return {
      intent: kind === 'coding' || kind === 'writing' || kind === 'ai_work' ? 'care_body' : 'imagine',
      reason: 'long-scene',
    }
  }
  return { intent: 'respect_silence', reason: 'quiet' }
}

function fill(template, activity, vision, memory) {
  const detail = clip(activity?.detail || activity?.title || vision?.summary || SCENE_LABEL[activity?.kind] || '这边', 26)
  const app = clip(activity?.app || '', 20)
  const mem = clip(String(memory?.text || '').replace(/^(记住|记一下|记下)[:：,，\s]*/i, ''), 24)
  return String(template || '')
    .replace(/\{detail\}/g, detail)
    .replace(/\{title\}/g, clip(activity?.title || '', 26))
    .replace(/\{app\}/g, app)
    .replace(/\{self\}/g, '小鱼')
    .replace(/\{memory\}/g, mem)
}

/* ⭐ follow_up 必须按记忆类型说话：
 *   · preference（我喜欢晚上写代码）→ 不能说"后来怎么样了"，那是待办才有的问法；
 *   · commitment（下次…/别忘…）→ 提醒；
 *   · event（那个 bug 卡了很久）→ 才问进展。
 *
 * 🔴 2026-11-12 主人：「还有固定句式，就是主人在xxxxxx，我还记得呢（后来怎么样了），感觉不好」
 *
 * ## 病根（两个）
 *   ① 每种类型只有 **2 句模板**，抽几次就腻；
 *   ② 全部是「{memory}，后来怎么样了？」**同一个语序** —— 换词不换结构，
 *      听起来就是同一个机器在念同一张表。而且「我还记着」是**汇报式**开头，
 *      活人不会每句先报告自己的记忆状态。
 *
 * ## 修法（不改架构：引擎仍是同步零模型，每句话不多等一秒）
 *   · 每种类型扩到 6~8 句，且**故意用不同语序**：
 *       陈述句 / 反问 / 半句追问 / 只提一个关键词 / 带自己的情绪
 *   · 删掉所有「我还记得」「我还记着」这类汇报式开头
 *   · `{memory}` 只出现一部分句子里 —— 不每次都把记忆原文念一遍（那最像台账）
 */
/* 🔴 2026-11-12 主人第二次点名：「3 也没做到」。
 *   上一版虽然扩了模板，但 event 分支第一句仍然是
 *     `'{memory}，后来怎么样了？'`
 *   而记忆文本是「在看AI修桌宠插件」「在等AI深度求索回复」⇒ 拼出来就是
 *   「你在看AI修桌宠插件，后来怎么样了？」—— 还是那个台账句。
 *
 *   这一版：**不再把记忆原文塞进句首**，也不再问「后来怎么样了」。
 *   记忆只决定"接哪句话头"，台词本身是自然的人话。
 */
const FOLLOW_UP_BY_TYPE = {
  preference: [
    '又按老习惯来啦',
    '你今天也照旧呀',
    '这个你最懂了',
    '就知道你会这样',
    '老规矩，我懂',
    '你喜欢这样，我就陪着',
  ],
  commitment: [
    '那件事别忘了哦',
    '说好的事，还记着吗',
    '别拖太晚呀',
    '到点了我提醒你',
    '那件事弄完了没',
  ],
  event: [
    '还在弄那个呀',
    '这都折腾好久了',
    '快弄完了吧',
    '有结果了跟我说一声',
    '别急，我陪着',
    '后来呢，我想听',
  ],
  relationship: [
    '那个人现在还好吗',
    '你们最近还联系吗',
    '你们最近聊过吗',
    '是这样呀',
    '听起来挺重要的',
  ],
  fact: [
    '原来是这样呀',
    '哦…我明白了',
    '这个我知道',
    '是这样呀',
    '嗯，我记住啦',
  ],
}

/* ⭐ 2026-11-11：**她自己看到的**（source=vision/diary）不是"你说过的"。
 *   真机上出现过「上次你说在DeepSeek对话里等日志排查跑完」—— 那是她看到的画面，
 *   不是主人说过的话。把观察当"你说"就是假记忆（主人最烦的那条）。
 *   ⇒ 观察类记忆单独一套口吻，而且 memory.text 已经补成"你…"的第二人称。
 *   ⚠️ 不要用「我记着…」这种汇报式开头；活人不会每句都先报记忆状态。
 *   ⚠️ 2026-11-12 同样按上面的原则扩到多语序（原来只有 2 句）。 */
const OBSERVED_FOLLOW_UP = {
  event: [
    '还在弄那个吗',
    '弄完了没',
    '我看你一直在这个上面',
    '这都好久了吧',
    '快结束了吧',
  ],
  fact: [
    '原来是这样呀',
    '哦…是这样',
    '我看着呢',
  ],
  relationship: [
    '这个我知道',
    '我看出来了',
  ],
  preference: [
    '你喜欢这样呀',
    '我发现了',
    '看得出来',
  ],
}
const OBSERVED_SOURCES = /^(vision|observe|diary|screen)$/i
export function isObservedMemory(memory) {
  return Boolean(memory && OBSERVED_SOURCES.test(String(memory.source || '')))
}

function poolFor(profile, kind, intent, memory) {
  /* 🔴 follow_up 先按记忆类型出模板：偏好/约定不能说"后来怎么样了"。
   *   人设里的 reactions[scene].follow_up 是"事件型"口吻，只当类型缺省时兜底。 */
  if (intent === 'follow_up') {
    const type = String(memory?.type || '')
    if (isObservedMemory(memory)) {
      const obs = OBSERVED_FOLLOW_UP[type]
      if (obs) return obs
      /* 观察类但没有专属模板（例如 commitment）⇒ 用通用事件口吻，不说"你说过"。 */
      return OBSERVED_FOLLOW_UP.event
    }
    const byType = FOLLOW_UP_BY_TYPE[type]
    if (byType) return byType
    /* 🔴 2026-11-12：没有 type 的记忆（老数据/测试数据）以前会掉进
     *   `profile.reactions[kind].follow_up` —— 那里全是
     *   「{memory}，后来怎么样了？」「上次你说{memory}，我还记着呢」，
     *   这就是主人听到的固定句式源头。现在统一走事件口吻池，**不再读人设里的 follow_up**。 */
    return FOLLOW_UP_BY_TYPE.event
  }
  const r = profile.reactions
  if (r && typeof r === 'object') {
    /* ai_work（和 AI 一起干活）复用"写代码"那套话：都是坐在电脑前跟它较劲，
     * 人设里没有单独给它写一份，也不用为它新造一套台词。 */
    const poolKind = kind === 'ai_work' ? 'coding' : kind
    const scene = r[poolKind] || r[kind] || r.other || null
    const pool = scene && asArray(scene[intent])
    if (pool.length) return pool
  }
  if (intent === 'follow_up') {
    /* ⚠️ 2026-11-12：原来这里只有「上次你说{memory}，后来怎么样了？」+「我还记着」两句，
     *   而且都是**汇报式开头**。现在用多语序池，并去掉"我还记着"这种台账腔。 */
    return [
      '后来呢？',
      '那件事有结果了吗',
      '你之前提的那件事，我一直惦记着',
      '进展怎么样了',
      '对了，那个后来呢',
    ]
  }
  const fallbackKey = INTENT_FALLBACK[intent]
  const pool = fallbackKey ? profile[fallbackKey] : profile.comment
  return asArray(pool)
}

function expressionFor(profile, intent, mood) {
  const byPersona = INTENT_EXPRESSION[profile.personaId]
  if (byPersona && byPersona[intent]) return byPersona[intent]
  if (profile.personaId === 'infp') return 'smile'
  if (mood?.style?.expression) return String(mood.style.expression)
  return ''
}

/**
 * 纯函数：**此刻值不值得开口**（0–1）。
 *
 * 2026-11-11 主人原话：「低频陪伴得智能判断，不是固定频率」。
 * 以前的实现是三个常数：`minGap` 固定 75/120 秒 + `chance` 固定 0.42+0.67×话痨度。
 * 结果就是两个极端：要么一直不说，要么每 2 分钟说一句一样的话。
 *
 * 现在改成"看在不在时机上"：
 *   ① 新鲜度 novelty  —— 刚换了场景/画面变了才值钱，5 分钟线性衰减
 *   ② 事情紧要 stake   —— 视觉自己打的 worth 优先；没视觉时按意义给基线
 *                        （在等 AI、卡住了最值得说；纯打字最不值得）
 *   ③ 开口窗口 window  —— 刚停手那几十秒是黄金窗口；正在敲键盘是谷底
 *   ④ 时长 duration    —— 同一件事待得越久，越可能攒了一句话（30 分钟封顶）
 *   ⑤ 她的情绪 mood    —— 她自己难过时少说，暖的时候多说
 *
 * 五项按"噪声或"合成（任一信号足够强就抬分），不是加权平均 ——
 * 加权平均会让"一件事很值得说但别的项一般"被平均掉，最后又变成定时器。
 *
 * @returns {{score:number,threshold:number,parts:object,enough:boolean}}
 */
export function opportunityOf(input = {}) {
  const activity = input.activity && typeof input.activity === 'object' ? input.activity : {}
  const appr = input.appraisal && typeof input.appraisal === 'object' ? input.appraisal : {}
  const profile = input.profile && typeof input.profile === 'object' ? input.profile : {}
  const now = Number(input.now) || Date.now()
  const vision = input.vision && typeof input.vision === 'object' ? input.vision : null
  const chatt = Number(profile.chattiness)
  const chattiness = Number.isFinite(chatt) ? Math.max(0, Math.min(1, chatt)) : 0.5
  const idleMs = Number(activity.idleMs)
  const rawSince = Number(activity.since) || 0
  const since = rawSince > 1e12 ? Math.max(0, now - rawSince) : rawSince
  const meaning = String(appr.meaning || 'neutral')

  /* ① 新鲜度：场景刚变 ⇒ 1；之后 5 分钟线性掉到 0 */
  const changedAt = Number(input.changedAt) || 0
  const ageMs = changedAt > 0 ? Math.max(0, now - changedAt) : 5 * 60_000
  const novelty = Math.max(0, Math.min(1, 1 - ageMs / (5 * 60_000)))

  /* ② 紧要度：视觉的 worth（2 分钟内才算数）+ 意义基线取高者 */
  const visionFresh = vision && Number.isFinite(Number(vision.worth))
    && now - Number(vision.at || 0) <= 120_000
  const visionWorth = visionFresh ? Math.max(0, Math.min(1, Number(vision.worth))) : 0
  const MEANING_STAKE = {
    waiting: 0.62,   /* 在等 AI 算/等审批 —— 最该陪一句 */
    stuck: 0.60,
    happy: 0.55,
    scared: 0.50,
    tired: 0.50,
    sad: 0.45,
    absorbed: 0.34,
    neutral: 0.30,
    focused: 0.20,   /* 正在敲键盘：别插嘴 */
    social: 0.15,
    idle: 0.1,
    away: 0,
  }
  const stake = Math.max(0, Math.min(1, Math.max(visionWorth, MEANING_STAKE[meaning] ?? 0.3)))

  /* ③ 开口窗口：**主人此刻是不是空着**。刚停手最合适；一直不动（离开）也不行。 */
  let window = 0.5
  if (Number.isFinite(idleMs)) {
    const kb = String(activity.lastInputKind || '') === 'keyboard'
    if (idleMs < 5_000) window = kb ? 0.12 : 0.30
    else if (idleMs < 30_000) window = 0.62
    else if (idleMs <= 120_000) window = 1.0
    else if (idleMs <= 10 * 60_000) window = 0.55
    else window = 0.20
  }

  /* ④ 时长：对数刻度（1 分钟≈0.19，10 分钟≈0.65，30 分钟=1） */
  const duration = Math.max(0, Math.min(1, Math.log1p(Math.max(0, since) / 60_000) / Math.log1p(30)))

  /* ⑤ 她自己的情绪 */
  const moodLabel = String(input.mood?.label || 'neutral')
  const mood = (moodLabel === 'sad' || moodLabel === 'scared' || moodLabel === 'nervous') ? 0.2
    : ((moodLabel === 'warm' || moodLabel === 'excited') ? 0.8 : 0.5)

  const parts = { novelty, stake, window, duration, mood }
  const weight = { novelty: 0.32, stake: 0.26, window: 0.26, duration: 0.08, mood: 0.08 }
  let rest = 1
  for (const k of Object.keys(weight)) rest *= 1 - weight[k] * parts[k]
  const score = 1 - rest

  /* 门槛按人格话痨度浮动：ENTP 更容易开口，ISTJ 更沉得住气。
   * ⚠️ 它只决定"这一次要不要说"；"多久说一次"由关系心脏的预算和冷却管。 */
  const threshold = Math.max(0.26, Math.min(0.46, 0.34 - 0.16 * (chattiness - 0.5)))
  return {
    score: Number(score.toFixed(3)),
    threshold: Number(threshold.toFixed(3)),
    parts: {
      novelty: Number(novelty.toFixed(2)), stake: Number(stake.toFixed(2)),
      window: Number(window.toFixed(2)), duration: Number(duration.toFixed(2)),
      mood: Number(mood.toFixed(2)),
    },
    enough: score >= threshold,
  }
}

/**
 * 常驻表达状态机。
 * @param {object} deps { now, random, log }
 */
export function createSpeechEngine(deps = {}) {
  const now = () => (deps.now ? Number(deps.now()) : Date.now())
  const random = typeof deps.random === 'function' ? deps.random : Math.random
  const log = (m) => { try { deps.log?.(`[speech] ${m}`) } catch { } }

  let lastSeenKey = ''
  let lastKind = ''
  let sceneAt = 0
  let lastSpokenAt = 0
  let lastIntent = ''
  let lastLines = []
  let lastLine = ''
  let lastMemoryAt = 0
  let lastMemoryText = ''
  let lastExpression = ''

  const state = () => ({
    lastSeenKey, lastKind, sceneAt, lastSpokenAt, lastIntent, lastLine,
    lastMemoryAt, lastMemoryText, lastExpression,
    recentLines: lastLines.slice(),
  })

  const reset = () => {
    lastSeenKey = ''
    lastKind = ''
    sceneAt = 0
    lastSpokenAt = 0
    lastIntent = ''
    lastLines = []
    lastLine = ''
    lastMemoryAt = 0
    lastMemoryText = ''
    lastExpression = ''
  }

  const memoryList = (input) => {
    const raw = Array.isArray(input.memory) ? input.memory : (input.memory?.items || [])
    return (Array.isArray(raw) ? raw : [])
      .filter((x) => x && String(x.text || '').trim())
      .map((x) => {
        /* 观察类记忆（她看到的画面）补成第二人称：
         * "在 DeepSeek 里看日志" → "你在 DeepSeek 里看日志"，
         * 这样 follow_up 才是"我记着你在…"而不是"上次你说在…"。 */
        if (!isObservedMemory(x)) return x
        const t = String(x.text || '').trim()
        if (/^你/.test(t) || /^主人/.test(t)) return x
        return { ...x, text: /^(在|正在|看|写|刷|玩|听|等|忙)/.test(t) ? '你' + t : t }
      })
  }

  /**
   * @param {object} input { activity, persona, mood, vision, memory, now }
   * @returns {{speak:boolean,intent:string,line:string,emotion:string,expression:string,reason:string,at:number}}
   */
  const evaluate = (input = {}) => {
    const at = Number(input.now) || now()
    const activity = input.activity && typeof input.activity === 'object' ? input.activity : null
    const profile = profileOf(input.persona)
    const empty = (reason, extra = {}) => ({
      speak: false, intent: 'silent', line: '', emotion: 'neutral',
      expression: '', reason, at, ...extra,
    })

    if (!activity) return empty('no-activity')

    const kind = String(activity.kind || 'other')
    const detail = String(activity.detail || '')
    const key = `${kind}|${detail}`
    const prevKind = lastKind
    const changed = key !== lastSeenKey
    if (changed) {
      lastSeenKey = key
      lastKind = kind
      sceneAt = at
    }

    /* 人不在：不打扰；回来时由下一次 active 判断成 return。 */
    if (kind === 'away') return empty('away')
    /* 发呆时默认闭嘴，不把“发呆中…”当台词念。 */
    if (kind === 'idle') return empty('idle-quiet')

    const wasQuiet = prevKind === 'away' || prevKind === 'idle'
    /* ⚠️ since 有两种来源：活动状态机给**绝对时刻**（epoch），离线单测给**时长**。
     *   以前这里只认后者，于是真机上"坐了很久"恒成立。现在两种都收。 */
    const rawSince = Number(activity.since) || 0
    const activeSince = rawSince > 1e12
      ? Math.max(0, at - rawSince)
      : (rawSince || (changed ? 0 : Math.max(0, at - sceneAt)))
    const inputWithSince = { ...input, activity: { ...activity, since: activeSince } }
    const appr = appraiseActivity(inputWithSince)

    /* 记忆 follow_up：30 分钟最多一次，且不重复同一条。 */
    let memory = null
    const memories = memoryList(input)
    if (memories.length && at - lastMemoryAt >= 30 * 60_000) {
      memory = memories.find((x) => normalizeText(x.text) !== normalizeText(lastMemoryText)) || null
    }
    const sel = selectIntent({
      ...inputWithSince,
      activity: inputWithSince.activity,
      appraisal: appr,
      profile,
      changed,
      wasQuiet,
      memory: memory ? [memory] : [],
      memoryReady: Boolean(memory),
    })

    let intent = sel.intent
    let reason = sel.reason
    if (!intent || intent === 'silent') return empty(reason || 'silent')

    /* ⭐⭐ 2026-11-11 主人：「低频陪伴得智能判断，不是固定频率」。
     *   ⇒ 把"此刻值不值得开口"算成一个分（opportunity），
     *     再用它同时决定：要不要说、隔多久才能再说。
     *   旧做法是三个常数（minGap 75/120 秒 + chance 0.42+0.67×话痨度）——
     *   结果是"要么死活不说，要么每隔 2 分钟说一句一样的话"，一点不像活人。 */
    const opp = opportunityOf({
      ...inputWithSince,
      appraisal: appr,
      profile,
      changedAt: changed ? at : sceneAt,
    })
    const urgency = opp.score

    if (intent === 'respect_silence') {
      return {
        speak: false, intent, line: '', emotion: TONE_EMOTION[profile.tone] || 'neutral',
        expression: expressionFor(profile, intent, input.mood) || 'neutral',
        reason, at, urgency, opportunity: opp,
      }
    }

    /* 同一意图不能连续两次：优先换一个意图，实在没有才沉默。 */
    if (intent === lastIntent && intent !== 'return') {
      const order = ['witness', 'imagine', 'attune', 'care_body', 'share_joy']
      const alt = order.find((x) => x !== lastIntent && poolFor(profile, kind, x).length)
      if (alt) {
        intent = alt
        reason = 'alternate-intent'
      } else {
        return empty('same-intent', { urgency, opportunity: opp })
      }
    }

    /* 自适应不应期：机会越大间隔越短（30 秒就能再开口），机会小就久一点。
     *   return/care_body 本来就该更快一点（人回来了、该关心了）。 */
    const baseGap = intent === 'return' ? 30_000
      : intent === 'care_body' ? 90_000
        : intent === 'follow_up' ? 0
          : 60_000
    const minGap = Math.max(20_000, Math.min(30 * 60_000, baseGap / (0.35 + urgency)))
    if (intent === 'follow_up' && lastMemoryAt && at - lastMemoryAt < 30 * 60_000) return empty('memory-cooldown', { urgency, opportunity: opp })
    if (lastSpokenAt && at - lastSpokenAt < minGap) return empty('cooldown', { urgency, opportunity: opp })

    /* 机会不够就不说（0.92~1.08 的抖动只是让同样的局面不会像定时器一样精确）。 */
    const jitter = 0.92 + random() * 0.16
    if (urgency * jitter < opp.threshold) {
      return empty('low-opportunity', { urgency, opportunity: opp })
    }

    /* 后面的选择只剩"说哪句"，不再用随机决定"说不说"（那已经由 opportunity+预算决定）。 */

    /* other 是认不出的应用：默认不把窗口标题塞进嘴里，用"我在这儿"的短句。
     * ⚠️ 2026-11-11：但**记忆的 follow_up 不能被它顶掉** ——
     *   真机上出现过「我在这儿呢，你忙你的」把"我记着你在…"顶替掉的怪象。
     *   记忆跟窗口标题无关，该说就说。 */
    const pool = (kind === 'other' && !(intent === 'follow_up' && memory))
      ? profile.other
      : poolFor(profile, kind, intent, memory)
    const templates = pool.filter((x) => memory || !/\{memory\}/.test(String(x || '')))
    const filled = templates
      .map((x) => fill(x, inputWithSince.activity, input.vision, memory))
      .filter(Boolean)
    if (!filled.length) return empty('empty-pool', { urgency, opportunity: opp })

    const fresh = filled.filter((x) => !lastLines.includes(x) && !lastLines.includes(x + '？') && !lastLines.includes(x + '?'))
    /* 同一句刚说过、又没有别的说法：宁可这一次不说，也不当复读机。
       （2026-11-11：真机 trace 里 browsing 只有一条 witness，30 秒内重复了两次。） */
    if (!fresh.length) return empty('repeat', { urgency, opportunity: opp })
    let line = fresh[Math.floor(random() * fresh.length) % fresh.length]
    /* 🔴 2026-11-12 出口硬闸：台账句一句都不许出口。
     *   命中就这次不说（重选也可能再命中，宁可安静）。 */
    const REPORT_PHRASE_RE = /(我还记得|我还记着|我记得|你之前说过|后来怎么样了|后来怎么样啦)/
    if (REPORT_PHRASE_RE.test(line)) return empty('report-phrase', { urgency, opportunity: opp })
    if (kind !== 'other' && ['witness', 'notice', 'comment', 'soft_ask'].includes(intent)
      && profile.questionRate > 0 && random() < profile.questionRate && !/[？?！!。…]$/.test(line)) {
      line += '？'
    }
    line = clip(line, 46)
    if (!line) return empty('empty-line', { urgency, opportunity: opp })

    /* 🔴 最后一道防线：完整复读 activity.detail / text 的一律丢弃。
     * ⚠️ 2026-11-11：应用名（DeepSeek/ZCode…）不算"复读"—— 她本来就会说
     *   "在 DeepSeek 里忙"这种话，那是人话，不是报幕。
     *   （真机上 ai_work 的 detail 就是 'DeepSeek'，结果把她正常的关心句也拦了。） */
    const APP_NAME_ONLY = /^(deepseek(\s*harness)?|dsh|zcode|trae|vs\s*code|vscode|github|gitlab|edge|chrome|firefox|word|excel|powerpoint|notion|figma|steam|bilibili|youtube|spotify|qq|wechat|discord|telegram|magpie|claude|chatgpt|cursor|windsurf|qoder|workbuddy)$/i
    const forbidden = [detail, activity.text]
      .map((x) => String(x || '').trim())
      .filter((x) => x.length >= 4 && !APP_NAME_ONLY.test(x))
    if (forbidden.some((x) => line.includes(x))) {
      log('丢弃复读：' + line)
      return empty('echo-guard', { urgency, opportunity: opp })
    }

    const expression = expressionFor(profile, intent, input.mood)
    lastSpokenAt = at
    lastIntent = intent
    lastLine = line
    lastExpression = expression
    lastLines = [...lastLines, line].slice(-20)
    if (intent === 'follow_up' && memory) {
      lastMemoryAt = at
      lastMemoryText = String(memory.text || '')
    }
    log(`${intent}(${reason}): ${line} [机会 ${urgency.toFixed(2)}]`)
    return {
      speak: true,
      intent,
      line,
      emotion: TONE_EMOTION[profile.tone] || 'neutral',
      expression,
      reason,
      /* ⭐ 2026-11-11：把"这一刻有多值得说"交给上层当 urgency 用 ——
       *   关系心脏（pet-heart）据此决定要不要破冷却/破每小时上限。
       *   这就是"智能判断"落地的地方：不是定时器，是这一刻值不值。 */
      urgency,
      opportunity: opp,
      memoryIds: memory ? [memory.id].filter(Boolean) : [],
      at,
    }
  }

  /** 给测试/排障用：不经过状态机，直接看某人格会怎么说。 */
  const preview = (input = {}) => {
    const activity = input.activity || { kind: input.kind || 'watching_video', detail: input.detail || '' }
    const profile = profileOf(input.persona)
    const intent = String(input.intent || 'witness')
    const memory = input.memory && memoryList(input)[0] ? memoryList(input)[0] : null
    const line = clip(fill(poolFor(profile, String(activity.kind || 'other'), intent, memory)[0] || '', activity, input.vision, memory), 46)
    return {
      intent,
      line,
      emotion: TONE_EMOTION[profile.tone] || 'neutral',
      expression: expressionFor(profile, intent, input.mood),
    }
  }

  return { evaluate, preview, state, reset }
}

/* 小工具：避免在模板里引入 pet-text 的版本依赖；只做最小归一化。 */
function normalizeText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export default createSpeechEngine
