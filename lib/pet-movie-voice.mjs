// lib/pet-movie-voice.mjs —— 小鱼化（加分项，永不阻塞）
// ============================================================================
// 🔴🔴 2026-11-22 主人定的顺序：
//   「你重心应该放在能读懂当时画面，弹幕能对上的精力上」
//   ⇒ 真实弹幕是**骨架**（连续 + 对得上），小鱼化只是**加分**。
//
// ## 铁律
//   ① **永不阻塞**：改写是后台异步的；没改好就**这一条不说**，绝不用观众原话充数。
//   ② **不许改跑题**：改写必须保留原句里的具体东西（人/物/动作/颜色/地点），
//      否则直接丢弃 —— 宁可安静，也不要一句云里雾里。
//   ③ **不许变多**：一条原话最多换一条，密度不变。
//   ④ **看得见**：改了几条、丢了几条、失败原因都记在状态里。
// ============================================================================

/** 句子里"具体的东西"：中文 2 字片段 + 英文/数字词。用于校验改写没跑题。 */
export function anchorTokensOf(text = '') {
  const t = String(text || '')
  const out = new Set()
  const cn = t.match(/[\u4e00-\u9fa5]+/g) || []
  for (const chunk of cn) {
    for (let i = 0; i + 2 <= chunk.length; i++) out.add(chunk.slice(i, i + 2))
  }
  const en = t.match(/[A-Za-z0-9]{2,}/g) || []
  for (const w of en) out.add(w.toLowerCase())
  return out
}

/**
 * 改写是否还"落在原句的具体东西上"。
 * 允许换说法，但必须至少有一个原句里的 2 字片段/英文词还在。
 *
 * 🔴 2026-11-26 真机根因（密度只有 1 条/秒，no-voice-text 刷屏 1000+ 次）：
 *   旧版只要原句有 2 字片段就要求改写必须含其中之一。可真实弹幕里大量是
 *   「前排」「哈哈哈哈哈」「来了来了」「主播加油」这类**没有具体画面名词**的反应句，
 *   模型把它们改写成「我也笑死了呀」「小鱼来啦」是完全正确的，却被这道闸整批丢掉
 *   ⇒ rewritten 永远涨不上去 ⇒ 播放头到了取不到词。
 *   ⇒ 现在分两类：
 *     · 原句含**具体东西**（人/物/动作/颜色/地点）→ 必须保住其中之一（原意不变）；
 *     · 原句只是**纯反应/打卡/笑声**（没有具体东西）→ 不强制锚点，只看像不像小鱼说的。
 */
export function keepsAnchor(original = '', rewritten = '') {
  const a = String(original || '').trim()
  const b = String(rewritten || '').trim()
  if (!b || b.length < 2) return false
  if (b.length > 26) return false
  /* 原句本身没有"具体东西"（纯反应/笑声/打卡）⇒ 不强制锚点。 */
  if (!hasConcreteThing(a)) return true
  const ta = anchorTokensOf(a)
  const lower = b.toLowerCase()
  if (ta.size) {
    for (const tok of ta) {
      if (lower.includes(tok)) return true
    }
  }
  /* 🔴 2026-11-27：2 字片段闸会漏掉**单字具体名词**。
   *   「3个角色全出场了」→「三个人都出来啦」把"角色"换成"人"，意思保住了，
   *   但 2 字片段（"3个"/"个角"/"角色"…）一个都没剩 ⇒ 被判跑题白丢。
   *   ⇒ 再给一道**单字锚点**兜底：原句里的具体名词，改写里出现任意一个就放行。 */
  const CONCRETE_CHARS = '人男女哥姐弟妹爸妈猫狗鱼鸟车船门窗桌椅床灯刀枪桥路山水河海云树花草雪雨火血光月星手头脸眼嘴脚心头发衣裤鞋帽'
  for (const ch of CONCRETE_CHARS) {
    if (a.includes(ch) && b.includes(ch)) return true
  }
  /* 英文/数字词也单独再查一遍（2 字片段闸对短词不友好）。 */
  const en = a.match(/[A-Za-z0-9]{2,}/g) || []
  for (const w of en) {
    if (lower.includes(w.toLowerCase())) return true
  }
  return false
}

/** 原句里有没有"具体的东西"：人/物/动作/颜色/地点。
 *  只用于判断"改写要不要保住锚点"，不是内容审核。
 *  ⚠️ 2026-11-27：**纯数字不算具体东西**。旧版把 `[0-9]+` 算进去，
 *     于是「这都2024年了」这种句子要求改写必须出现"2024"，
 *     模型换成「今年都到这份上了」就被判跑题 ⇒ 大量改写白丢（实测 rawCopies 723）。
 *     数字只有在带量词/单位时才算具体（「3个」「5秒」「第2集」）。 */
export function hasConcreteThing(text = '') {
  const t = String(text || '').trim()
  if (!t) return false
  /* 具体名词/动作/颜色/方位 —— 这些是"画面里真的有的东西"。 */
  const CONCRETE = /(穿|戴|拿|举|坐|站|跑|走|跳|飞|笑|哭|喊|唱|吃|喝|睡|抱|推|拉|扔|掉|打|摸|拍|指|转|抬|伸|挥|红|蓝|绿|白|黑|黄|紫|粉|灰|金|银|头发|眼睛|脸|手|头|衣服|衬衫|裙|裤子|鞋|帽子|眼镜|门|窗|车|船|飞机|桌|椅|床|屏幕|手机|电脑|画面|镜头|背景|字幕|房间|天空|云|海|水|河|山|树|花|草|猫|狗|鸟|鱼|雨|雪|火|光|灯|夜|太阳|月亮|星|血|刀|枪|墙|路|桥|人|男|女|哥|姐|弟|妹|爸|妈|主播|老师|老板|导演|演员|主角)/
  if (CONCRETE.test(t)) return true
  /* 带量词/单位的数字才算具体：「3个」「5秒」「第2集」「10块钱」。 */
  if (/[0-9０-９]+\s*(?:个|只|条|张|块|秒|分|点|次|遍|集|期|号|岁|年|天|楼|人|米|斤|块|元|G|GB|MB|K)/i.test(t)) return true
  if (/第\s*[0-9０-９一二三四五六七八九十]+/.test(t)) return true
  return false
}

/** 对比用的归一化：去掉标点/语气符号/空白，英文转小写。 */
function normalizedForCompare(text = '') {
  return String(text || '')
    .replace(/[\s~～…。.!！?？,，、；;：:"'“”‘’「」『』（）()【】\[\]]/g, '')
    .toLowerCase()
}

/** 2 字片段集合；单字句退化成单字集合。 */
function bigramSet(text = '') {
  const s = String(text || '')
  const set = new Set()
  if (!s) return set
  if (s.length < 2) { set.add(s); return set }
  for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2))
  return set
}

/** 0~1：两句的 2 字片段重合度。用于判断模型是不是把原句原样吐回来。 */
export function rewriteSimilarity(original = '', rewritten = '') {
  const a = normalizedForCompare(original)
  const b = normalizedForCompare(rewritten)
  if (!a || !b) return 0
  if (a === b) return 1
  const A = bigramSet(a)
  const B = bigramSet(b)
  let same = 0
  for (const x of A) if (B.has(x)) same++
  return same / Math.max(1, Math.min(A.size, B.size))
}

/** 只是删字/加语气词/改标点的"假改写" —— 一律不要。 */
export function tooCloseToOriginal(original = '', rewritten = '', opt = {}) {
  const a = normalizedForCompare(original)
  const b = normalizedForCompare(rewritten)
  if (!a || !b) return false
  if (a === b) return true
  const threshold = Number.isFinite(Number(opt.threshold)) ? Number(opt.threshold) : 0.78
  /* 🔴 2026-11-27 真机根因（rewritten 从 417 掉到 89、密度崩到 0.12）：
   *   「原句整句 + 自己的尾巴」是模型**高质量**改写最常见的形态，例如
   *   原句「黄金王座亮闪闪的」→「黄金王座亮闪闪的，我眼睛都晃花啦～」。
   *   旧版只要 b 包含 a 且长度比 ≥0.7 就判复读 ⇒ 这类好句子全被丢掉。
   *   ⇒ 现在区分：
   *     · b 只是 a 的**删减/同长微调** ⇒ 复读（丢）；
   *     · b 包含 a 但**明显更长**（多出 ≥6 个字的新内容，带了自己的感受）⇒ 放行。
   *   这样「删几个字加个～」仍被拦，而「原句 + 我的反应」能过。 */
  if (a.includes(b) || b.includes(a)) {
    const shorter = Math.min(a.length, b.length)
    const longer = Math.max(a.length, b.length)
    const grew = b.length - a.length
    /* b 更长且多出的是实打实的新内容 ⇒ 不是复读。 */
    if (b.length > a.length && grew >= 6) return false
    if (shorter / longer >= 0.7) return true
  }
  return rewriteSimilarity(original, rewritten) >= threshold
}

/** 这句话像不像小鱼说的（不是观众原话/不是复读）。 */
export function hasVoiceFlavor(text = '') {
  const t = String(text || '').trim()
  if (!t) return false
  if (/^(?:观众|大家|本片|这部电影|该片)/.test(t)) return false
  if (/(?:观众说|大家觉得|本片|这部电影|该片)/.test(t)) return false
  const tone = /[呀吧呢啦嘛哦啊哟咯～~？！?!]/.test(t)
  const self = /(?:我|咱)/.test(t)
  const address = /主人/.test(t)
  const feeling = /(?:开心|高兴|喜欢|心疼|难受|羡慕|好奇|害怕|紧张|可爱|好看|好笑|笑|哭|急|慢慢|等等|觉得|想|嫌|愣|晕|肉疼|可惜|舍不得|会来事|来事|机灵|乖|棒|稳|厉害|算了|得了)/.test(t)
  return tone || self || address || feeling
}

/** 从人格 JSON 里取"小鱼自己"的名字和说话素材。 */
export function voicePersona(persona = {}) {
  const p = persona && typeof persona === 'object' ? persona : {}
  const live = p.live && typeof p.live === 'object' ? p.live : {}
  const speech = p.speech && typeof p.speech === 'object' ? p.speech : {}
  return {
    name: String(live.selfName || speech.selfName || p.name || '小鱼').trim() || '小鱼',
    desc: String(p.desc || '').trim(),
    style: String(p.chat_style || p.tone || '').trim(),
    examples: Array.isArray(p.danmaku) ? p.danmaku.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4) : [],
  }
}

/** 改写是否保留**全部具体事实**（用于标签/结构化 facts 的辅助路径）。
 *  规则：每条 fact 至少有一个 2 字锚点出现在改写里；全部 fact 的覆盖率 ≥ 80% 才算过。 */
export function keepsFacts(original = '', rewritten = '', facts = []) {
  const b = String(rewritten || '').trim()
  if (!b || b.length < 2 || b.length > 26) return false
  const list = (Array.isArray(facts) ? facts : [])
    .map((f) => String(typeof f === 'string' ? f : (f?.text || '')).trim())
    .filter(Boolean)
  if (!list.length) return keepsAnchor(original, rewritten)
  let hit = 0
  for (const fact of list) {
    const toks = [...anchorTokensOf(fact)]
    if (!toks.length || toks.some((tok) => b.toLowerCase().includes(tok))) hit++
  }
  return hit / list.length >= 0.8
}

/** 从模型回复里抠出 {lines:[{i,text}]}；容忍围栏、数组、多余文字。 */
export function parseVoiceReply(text = '') {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, error: '模型没回内容', lines: [] }
  let body = raw
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) body = fence[1]
  const tryParse = (s) => { try { return JSON.parse(s) } catch { return null } }
  let j = tryParse(body)
  if (!j) {
    const first = body.indexOf('{')
    const last = body.lastIndexOf('}')
    if (first >= 0 && last > first) j = tryParse(body.slice(first, last + 1))
  }
  /* 纯数组：[{...},{...}] */
  if (!j) {
    const a = body.indexOf('[')
    const b = body.lastIndexOf(']')
    if (a >= 0 && b > a) j = tryParse(body.slice(a, b + 1))
  }
  const arr = Array.isArray(j) ? j : (Array.isArray(j?.lines) ? j.lines : null)
  if (!arr) return { ok: false, error: '回复不是 JSON 台词表', lines: [] }
  const lines = []
  for (const x of arr) {
    const i = Number(x?.i ?? x?.index)
    const text2 = String(x?.text ?? x?.line ?? '').replace(/\s+/g, ' ').trim().slice(0, 26)
    if (!Number.isInteger(i) || i < 0) continue
    if (!text2) continue
    lines.push({ i, text: text2 })
  }
  if (!lines.length) return { ok: false, error: '台词表是空的', lines: [] }
  return { ok: true, lines }
}

/** 给模型的问题：不是"改写"，是让小鱼看到这些线索后说自己的话。 */
export function buildVoiceQuestion(items = [], ctx = {}) {
  const name = String(ctx.name || '小鱼').trim() || '小鱼'
  const rows = items.map((x) => `${x.index}. ${x.text}`).join('\n')
  const workTitle = String(ctx.workTitle || '').trim()
  const recent = Array.isArray(ctx.recentLines) ? ctx.recentLines.map((x) => String(x || '').trim()).filter(Boolean).slice(-12) : []
  return [
    workTitle ? `【你在陪主人看的是】《${workTitle.slice(0, 80)}》` : '',
    `你是${name}。下面是别的观众看到画面后发的弹幕（编号. 内容），只当「画面里有什么」的线索：`,
    '',
    rows,
    '',
    `请用${name}自己的口吻，说出你看到这些之后想说的话。**不是改写，不是复读**，每条都是一句新的弹幕。规则：`,
    '· 必须提到原句里那个具体的东西（人/物/动作/颜色/地点），让主人知道你接的是哪句',
    '· 用第一人称「我」的感受/判断/疑问/小吐槽，不要只把原句缩短',
    '· 每条不超过 20 个汉字，像弹幕一样短；句尾带一点小鱼的语气（呀/吧/呢/啦/嘛/哦/～）',
    '· 不要每条都撒娇；每 8 句里可以有一句喊「主人」，像陪他看时小声叫他，不要多',
    `· 下面共 ${items.length} 条，**每条都要给一句**；只有纯打卡 / 广告 / 完全看不出在说什么的才可以跳过，最多跳 ${Math.max(1, Math.floor(items.length * 0.15))} 条`,
    '· 不要只挑几句、不要漏掉大半；输出 lines 的条数要接近上面给的数量',
    '· 不要加编号、不要解释，只输出 JSON：{"lines":[{"i":0,"text":"改写后的句子"}]}',
    recent.length ? `【最近说过的话（别重复）】${recent.join(' / ')}` : '',
  ].filter(Boolean).join('\n')
}

/** 给模型的人设提示：用当前人格自己的名字、性格、说话方式和口头禅。 */
export function buildVoiceSystem(persona = {}) {
  const vp = voicePersona(persona)
  return [
    `你是${vp.name}，主人的桌宠，正陪主人看视频。`,
    vp.desc ? `【你是谁】${vp.desc}` : '',
    vp.style ? `【说话方式】${vp.style}` : '',
    '【你在做什么】你坐在主人旁边一起看。屏幕上有什么，你就用自己的话轻轻说一句：可以惊讶、可以吐槽、可以问主人、可以替画面里的人着急。',
    `【${vp.name}的味道】用第一人称「我」；句子短，像弹幕；每句要有具体东西（人/物/动作/颜色/屏幕上的字），也要有你自己的小情绪；句尾自然带「呀/吧/呢/啦/嘛/哦/～」；偶尔叫「主人」，但不要每条都叫。`,
    vp.examples.length ? `【你平时会这么说】${vp.examples.join(' / ')}` : '',
    '【绝对不许】不许照抄观众原句，不许复读，不许写成「观众说/大家觉得/本片」；不许编画面里没有的东西。',
    '铁律：只描述你**确实看到/听到**的东西；想不出来就跳过这一条，绝不编。',
    '禁止「啊这」「唔」「诶」「好家伙」「绝了」「氛围感」这类空词。',
  ].filter(Boolean).join('\n')
}

/**
 * 小鱼化改写器：后台异步、按"流下标"存结果。
 *
 * 🔴 2026-11-22 真机根因：
 *   旧版在模型回复之前就把整批 `fresh` 全标成 `requested`。
 *   模型一批只回 35 条，剩下 45 条永远不再请求 ⇒ 池子越用越少，
 *   播到 2 分钟左右就一句都发不出来（主人看到的"一分钟就没了"）。
 *   ⇒ 现在只把**真正通过闸的句子**标成 done；没返回/被过滤的留在 pending，
 *     下一批继续补，最多试六次（模型偶尔只回一半，要留够补齐机会）。
 *
 * @param {object} deps  askModel / persona / log
 */
export function createVoiceRewriter(deps = {}) {
  const log = (m) => { try { deps.log?.(`[movie-voice] ${m}`) } catch { } }
  /* id -> { done, dropped, attempts, seen, map, calls, ok, failed, ... } */
  const store = new Map()
  const now = () => (deps.now ? deps.now() : Date.now())
  /** 一批最多交给模型多少条：太大模型会漏一半，太小补不上 3–4 条/秒。 */
  const VOICE_BATCH_MAX = 28
  /** 同一条最多试六次；模型偶尔只回一半，要给够补齐的机会，但不能无限烧 token。 */
  const VOICE_ATTEMPT_MAX = 6

  const stateOf = (id) => {
    const k = String(id || '')
    if (!store.has(k)) store.set(k, {
      done: new Set(), dropped: new Set(), attempts: new Map(), seen: new Set(),
      map: new Map(), calls: 0, ok: 0, failed: 0, retried: 0,
      rawCopies: 0, flat: 0, lastError: '', inFlight: false, lastReqAt: 0,
      latencyMs: 0,
    })
    return store.get(k)
  }

  const textFor = (id, index) => {
    const st = store.get(String(id || ''))
    return st ? (st.map.get(Number(index)) || '') : ''
  }

  const pendingOf = (st) => Math.max(0, st.seen.size - st.done.size - st.dropped.size)

  const bumpAttempt = (st, index) => {
    const n = Number(st.attempts.get(index) || 0) + 1
    st.attempts.set(index, n)
    if (n >= VOICE_ATTEMPT_MAX) st.dropped.add(index)
  }

  /**
   * 请求改写（后台跑）。返回是否真的发起了。
   * opt: { id, items, llm, route, askModel, signal }
   */
  const request = (opt = {}) => {
    const id = String(opt.id || '')
    const items = Array.isArray(opt.items) ? opt.items.filter((x) => Number.isInteger(x.index)) : []
    if (!id || !items.length) return false
    if (typeof opt.askModel !== 'function') return false
    const st = stateOf(id)
    if (st.inFlight) return false
    /* 见过的都算 pending；done/dropped 之外的就是还要补的。 */
    for (const x of items) st.seen.add(x.index)
    const fresh = items.filter((x) => !st.done.has(x.index)
      && !st.dropped.has(x.index)
      && Number(st.attempts.get(x.index) || 0) < VOICE_ATTEMPT_MAX)
    if (!fresh.length) return false
    const chunk = fresh.slice(0, VOICE_BATCH_MAX)
    st.inFlight = true
    st.calls += 1
    const reqAt = now()
    st.lastReqAt = reqAt
    const persona = deps.persona?.() || {}
    const ac = typeof AbortController === 'function' ? new AbortController() : null
    const timer = ac ? setTimeout(() => { try { ac.abort() } catch { } }, 45_000) : null
    const question = buildVoiceQuestion(chunk, {
      name: voicePersona(persona).name,
      workTitle: opt.workTitle,
      recentLines: opt.recentLines,
    })
    const system = buildVoiceSystem(persona)
    const baseAsk = {
      llm: opt.llm,
      route: opt.route,
      text: question,
      history: [],
      maxTokens: Math.max(1200, Math.min(4000, chunk.length * 80)),
      system,
      signal: ac ? ac.signal : undefined,
    }
    Promise.resolve()
      .then(async () => {
        let r = await opt.askModel(baseAsk)
        /* 推理型模型偶尔把预算全烧在思考上、正文空回（真机踩过）。
         * 空回就补一次"不要思考、只输出 JSON"的短问法，别让这段直接没词。 */
        if (!String(r?.say || '').trim()) {
          st.retried = Number(st.retried || 0) + 1
          r = await opt.askModel({
            ...baseAsk,
            maxTokens: Math.min(5000, Number(baseAsk.maxTokens) * 2),
            system: `${system}\n只输出 JSON，不要思考、不要解释。`,
            signal: undefined,
          })
        }
        return r
      })
      .then((r) => {
        const parsed = parseVoiceReply(r?.say || '')
        if (!parsed.ok) {
          st.failed += 1
          st.lastError = parsed.error
          for (const x of chunk) bumpAttempt(st, x.index)
          return
        }
        let kept = 0
        const returned = new Set()
        for (const x of parsed.lines) {
          const source = chunk.find((f) => f.index === x.i)
          if (!source) continue
          returned.add(x.i)
          if (!keepsAnchor(source.text, x.text)) { st.failed += 1; bumpAttempt(st, x.i); continue }
          /* 🔴 2026-11-22 主人：「你确定现在的弹幕是小鱼发的？」
           *   模型最省事的偷懒是：把观众原句删几个字、加个「～」就交回来。
           *   那不是小鱼的话，是观众的话。⇒ 复读/近复读一律丢，宁可这段少一句。 */
          if (tooCloseToOriginal(source.text, x.text)) {
            st.failed += 1; st.rawCopies += 1; bumpAttempt(st, x.i); continue
          }
          if (!hasVoiceFlavor(x.text)) { st.failed += 1; st.flat += 1; bumpAttempt(st, x.i); continue }
          st.map.set(x.i, x.text)
          st.done.add(x.i)
          kept += 1
        }
        /* 模型没返回的句子也算一次尝试，下一批继续补，不再永久丢掉。 */
        for (const x of chunk) {
          if (!returned.has(x.index) && !st.done.has(x.index)) bumpAttempt(st, x.index)
        }
        st.ok += kept
        if (kept) st.lastError = ''
        else st.lastError = '这一批没有一句像小鱼的话（复读/没味道/没保住具体东西，已全丢）'
      })
      .catch((e) => {
        st.failed += 1
        st.lastError = String(e?.message || e).slice(0, 160)
        for (const x of chunk) bumpAttempt(st, x.index)
      })
      .finally(() => {
        st.inFlight = false
        st.latencyMs = Math.max(0, now() - reqAt)
        if (timer) clearTimeout(timer)
      })
    return true
  }

  const info = (id) => {
    const st = store.get(String(id || ''))
    return st
      ? {
        calls: st.calls, ok: st.ok, failed: st.failed, rewritten: st.map.size, retried: st.retried || 0,
        rawCopies: st.rawCopies || 0, flat: st.flat || 0, inFlight: st.inFlight,
        latencyMs: Number(st.latencyMs) || 0,
        pending: pendingOf(st), dropped: st.dropped.size, seen: st.seen.size,
        lastError: st.lastError,
      }
      : {
        calls: 0, ok: 0, failed: 0, rewritten: 0, retried: 0, rawCopies: 0, flat: 0,
        inFlight: false, pending: 0, dropped: 0, seen: 0, lastError: '',
      }
  }

  const forget = (id) => { store.delete(String(id || '')) }

  return { request, textFor, info, forget, stateOf }
}
