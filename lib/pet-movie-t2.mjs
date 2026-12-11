// lib/pet-movie-t2.mjs —— 电影 T2：三帧上下文 + 事件边界理解 + 弹幕/特效候选
// ============================================================================
// 只在 T0 认为“值得看”的事件边界调用；一次最多三帧，按 dsh-douyin-agent 的
// 3 秒窗口采样（t / t+1.5s / t+3s），要求模型输出可验证的
// scene/tags/confidence/evidence，再生成短弹幕候选。
// 这一层不决定什么时候播，也不直接发弹幕；它只把“看到什么”和“候选”交回 hub。
//
// 边界：
//   · 不猜剧情、不提结局、不编人物关系；
//   · 证据为空/置信度低的字段由 hub 丢弃；
//   · 模型调用失败不影响本地 T0 / 已有事件链。
// ============================================================================

import { normalizeDanmakuList } from './pet-movie-smart.mjs?v=1'

export const T2_SCHEMA = 'deskpet-movie-t2/v1'

const ALLOWED_TAGS = [
  'horror', 'water', 'blood', 'climb', 'sand', 'battle', 'action',
  'dark', 'loud', 'quiet', 'comedy', 'romance', 'sad', 'unknown',
]

const clean = (s, n = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const clamp01 = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fb
}

export const T2_SYSTEM = [
  '你在陪主人看电影。你只能根据给出的连续帧和“当前/最近事件”描述此刻看到的东西。',
  '绝对不要猜后面会发生什么，不要提结局，不要编人物关系；看不清就写 unknown、降低 confidence。',
  '不要判断人物身份：不认识就说“画面里的人/她”，不要写“女子/男子/该女子/这名女子”；不要猜 UP主、博主、演员、角色名、谁本人，也不要凭背景颜色推断人物衣服颜色。',
  '输出严格 JSON，不要解释：',
  '{"scene":"不超过20字","action":"不超过30字","mood":"安静|紧张|诡异|激烈|悲伤|轻松|未知",',
  '"people":[{"ref":"画面里的人","role":"未知","clothing":["白色上衣"],"evidence":"从画面哪一处看出来"}],',
  '"tags":["horror|water|blood|climb|sand|battle|action|dark|loud|quiet|comedy|romance|sad|unknown"],',
  '"importance":0.0,"confidence":0.0,"evidence":"从画面哪个位置/哪个变化看出来的，不超过50字",',
  '"danmaku":[{"text":"不超过18字的短弹幕","form":"scroll|top|bottom|pop","tOffset":0,"relevance":0.0}],',
  '"effect":{"type":"none|shield|ocean|blood|climb|sand","intensity":0.0},',
  '"spoilerRisk":"none|low|high"}',
  '只允许写当前三帧里看得见的内容；danmaku 最多 8 条（importance≥0.7 的恐怖/高能段尽量给 6～8 条），每条必须像“她”此刻会对主人说的话，不是观众弹幕；不要用“观众/大家/本片”，不要写“接下来/后面/结局”。',
  /* 🔴 2026-11-22 真机实测（腾讯）：模型给了 importance=0.45 的普通画面，
   *   却给了 **danmaku: 0**（一句都不说）⇒ 主人在普通片段上只看到「陪看模式」的空话。
   *   ⇒ 明确要求：普通画面**至少 2 条**（哪怕只是反应），高能段 6～8 条。 */
  'danmaku 不能是空数组：普通画面至少给 2 条（哪怕只是「诶」「这个我看到了」这种反应），'
    + '重要/高能画面给 6～8 条；只有黑屏/加载/暂停/片头片尾/纯字幕/看不清才给空数组。',
  '如果三帧是黑屏/加载中/暂停菜单/片头片尾/纯字幕/看不清：scene 照实说，danmaku 必须为空数组，effect.type 必须是 none。',
  /* 🔴 2026-11-22 真机实测（腾讯）：模型把画面里的**字幕/水印**当成了「弹幕密布」，
   *   于是 scene 写的是「弹幕密布的视频画面」——这不是画面内容，是误判。
   *   ⇒ 明确告诉它：画面里飘着的文字是**字幕或水印**，不是弹幕，
   *     不要拿它当画面主体来描述（要描述就描述字幕之外的东西）。 */
  '画面里出现的文字（字幕、台标、水印、广告牌）只是画面的一部分，不要把它当成「弹幕」；'
    + 'scene 要说**画面本身**（谁、在哪、在做什么），不要写「弹幕密布」「字幕很多」这种描述文字的话。',
  /* 🔴🔴 2026-11-22 真机实测（腾讯/爱奇艺/盗版站，通用）：
   *   这些站点的**站点自带弹幕关不掉**（腾讯播放器是 WASM/canvas，
   *   控制栏在主人的 Edge 里根本不渲染 ⇒ 没有可点的开关）。
   *   ⇒ 抓帧里**一定**会拍进别人发的弹幕（飘过去的彩色短句）。
   *   模型以前会把那些**别人说的话**当成画面内容来描述
   *   （例如「画面上写着『这都行』」），于是她跟着别人的话走
   *   ⇒ 主人看到的弹幕就和视频对不上。
   *   ⇒ 明确告诉它：**画面上飘过去的短句是别的观众发的，不是画面里的东西**，
   *     不要复述、不要当成剧情、不要当成字幕。 */
  '画面上飘过去的彩色短句（别的观众发的弹幕）**不是画面内容**：不要复述它们、'
    + '不要当成字幕或台词、不要拿它们当画面主体来描述；只看画面本身（人物、场景、动作、光线）。',
  /* 🔴🔴 2026-11-22 真机实测（腾讯）：截的是**屏幕**，所以浏览器自己的
   *   登录框 / 权限提示 / 广告浮层也会进画面。
   *   模型当时描述的是「登录弹窗覆盖视频」——而**视频本身被挡住了，她根本没看到**。
   *   ⇒ 被挡住时**画面未知**，不要描述弹窗内容，只说「被挡住了」，danmaku 给空数组
   *     （宁可这一拍不说话，也不要拿弹窗冒充剧情）。 */
  '如果画面被登录框、权限提示、公告、广告浮层、菜单或字幕条**挡住了**（视频主体看不清），'
    + '就说明「被遮挡、画面看不全」，danmaku 给空数组，不要描述那个遮挡物是什么、上面写了什么。',
].join('\n')

/** 把当前人格接进 T2 的 system；只传名字+风格不够，会退化成通用观众。 */
export function buildT2System(persona = {}, opt = {}) {
  const p = persona && typeof persona === 'object' ? persona : {}
  const name = String(p.name || '小鱼').trim() || '小鱼'
  const desc = String(p.desc || '').trim()
  const style = String(p.chat_style || '').trim()
  const mind = p.mind && typeof p.mind === 'object' ? p.mind : {}
  const focus = String(mind.focus || '主人的状态和感受').trim()
  const density = String(opt.density || '')
  const work = opt.work && typeof opt.work === 'object' ? opt.work : {}
  const workTitle = clean(work.title || '', 160)
  const workCreator = clean(work.creator || '', 80)
  const workDesc = clean(work.description || '', 260)
  const workLine = (workTitle || workCreator || workDesc)
    ? `【作品信息】${workTitle ? `标题《${workTitle}》；` : ''}${workCreator ? `发布者：${workCreator}；` : ''}${workDesc ? `简介：${workDesc}` : ''}这是作品级信息，用来校正你怎么理解当前画面；它不是当前剧情，不能拿它编画面里没看见的人/事。`
    : ''
  return [
    T2_SYSTEM,
    `【你现在的性格】你是${name}，不是影评人、不是观众。${desc ? ' ' + desc : ''}`,
    /* 画面里如果带进桌宠自己的小窗/字幕，那仍然是「她自己」，不是视频里的角色；
     * 这条和 pet-vision 的【屏幕上的你】同源，避免她把自己的形象叫成路人/外号。 */
    `【屏幕上的你】如果画面里出现桌宠自己的小窗、小人、字幕条或气泡，那就是你本人（${name}），不是视频里的角色；说到自己用「我」，不要用第三人称起外号。`,
    style ? `说话方式：${style}` : '',
    `你会在意：${focus}`,
    '台词必须用这个人的口气，对主人说；不要写影评，不要写成通用弹幕。',
    workLine,
    '优先写“我”此刻的反应/偏好，再带一个看见的细节；不要整批都是“她+动作”的现场解说。',
    density === 'high'
      ? '【密度】现在是高密度陪伴：普通画面也给 4–6 条短句，重要/高能画面给 6–8 条；只根据画面，不要为凑数重复。'
      : density === 'shield'
        ? '【密度】现在是护体：高能画面给 6–8 条短句，普通画面 2–4 条。'
        : '',
  ].filter(Boolean).join('\n')
}

/** 从模型回复里抠出 T2 结构；容忍 ```json 围栏和多余前后文。 */
export function parseT2Json(text, opt = {}) {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, error: '模型没回内容' }
  let j = null
  try { j = JSON.parse(raw) } catch { j = null }
  if (!j) {
    const m = raw.match(/\{[\s\S]*\}/)
    if (m) { try { j = JSON.parse(m[0]) } catch { j = null } }
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, error: '模型输出不是 JSON' }

  const tags = []
  const tagList = Array.isArray(j.tags) ? j.tags : String(j.tags || '').split(/[|,，\s]+/)
  for (const t of tagList) {
    const x = String(t || '').toLowerCase().trim()
    if (ALLOWED_TAGS.includes(x) && !tags.includes(x)) tags.push(x)
  }
  const scene = clean(j.scene || '', 40)
  const action = clean(j.action || '', 60)
  const mood = clean(j.mood || '未知', 12)
  const evidence = clean(j.evidence || '', 120)
  const confidence = clamp01(j.confidence, 0.52)
  const importance = clamp01(j.importance, 0.35)
  const effectRaw = j.effect && typeof j.effect === 'object' ? j.effect : null
  const effectType = effectRaw ? String(effectRaw.type || '').toLowerCase() : ''
  const effect = ['shield', 'ocean', 'blood', 'climb', 'sand'].includes(effectType)
    ? { type: effectType, intensity: clamp01(effectRaw.intensity, 0.5) }
    : { type: 'none', intensity: 0 }
  const spoilerRisk = ['none', 'low', 'high'].includes(String(j.spoilerRisk || ''))
    ? String(j.spoilerRisk) : 'low'
  const people = (Array.isArray(j.people) ? j.people : []).slice(0, 6).map((p, i) => ({
    id: clean(p?.id || `p${i + 1}`, 20),
    ref: clean(p?.ref || p?.name || '画面里的人', 24),
    role: clean(p?.role || '未知', 24),
    clothing: (Array.isArray(p?.clothing) ? p.clothing : []).map((x) => clean(x, 30)).filter(Boolean).slice(0, 8),
    evidence: clean(p?.evidence || '', 100),
  })).filter((p) => p.ref || p.clothing.length)
  const event = opt.event || null
  const at = Number.isFinite(Number(opt.at)) ? Number(opt.at) : Number(event?.t0 || 0)
  const danmaku = normalizeDanmakuList(j.danmaku, event, at, { antiSpoiler: opt.antiSpoiler !== false })

  if (!scene && !action && !tags.length && !danmaku.length) {
    return { ok: false, error: '模型没有给出可用的画面/弹幕' }
  }
  return {
    ok: true,
    schema: T2_SCHEMA,
    scene, action, mood, tags,
    people,
    importance,
    confidence,
    evidence,
    danmaku,
    effect,
    spoilerRisk,
    raw: j,
  }
}

function buildQuestion(frames, event, recentText, personaBrief, work = {}) {
  const times = frames.map((f, i) => `第${i + 1}帧=${Math.round(Number(f.at) || 0)}s`).join('，')
  const ev = event ? `当前事件：${event.type} / ${event.label || event.note || '画面段'}（${event.t0}-${event.t1}s）` : '当前事件：未知'
  const w = work && typeof work === 'object' ? work : {}
  const workText = [w.title ? `《${clean(w.title, 160)}》` : '', w.creator ? `发布者：${clean(w.creator, 80)}` : '', w.description ? `简介：${clean(w.description, 260)}` : ''].filter(Boolean).join('；')
  return [
    `这是同一作品的一段 3 秒窗口，按顺序看变化：${times}`,
    ev,
    workText ? `作品信息（只用来校正理解，不能拿来编画面）：${workText}` : '',
    recentText ? `最近事件：${recentText}` : '',
    personaBrief ? `说话人格：${personaBrief}` : '',
    '请只根据上面这几帧和当前事件输出严格 JSON；不要把它当成整条视频，也不要用作品标题去编没看见的画面。',
  ].filter(Boolean).join('\n')
}

/**
 * 三帧分析。frames: [{bytes, mediaType, at}]
 * deps: getLlm / getAttachments / routeOf / signal / maxTokens
 */
export async function analyzeMovieFrames(deps = {}) {
  const frames = (Array.isArray(deps.frames) ? deps.frames : [])
    .filter((f) => f && f.bytes && f.bytes.length)
    .slice(0, 3)
  if (!frames.length) return { ok: false, error: '没有可看的帧' }

  const llm = deps.getLlm?.()
  if (!llm || typeof llm.stream !== 'function') return { ok: false, error: '模型服务没接上' }
  const attachments = deps.getAttachments?.()
  if (!attachments || typeof attachments.saveImage !== 'function') return { ok: false, error: '附件服务没接上' }
  const route = deps.routeOf?.() || null
  if (!route || !route.model) return { ok: false, error: '没有可用的模型路由' }
  try {
    const info = await llm.resolveModelInfo(route.provider, route.model)
    const mods = info?.inputModalities
    if (!Array.isArray(mods) || !mods.includes('image')) {
      return { ok: false, error: '当前模型不吃图（不能做画面判断）' }
    }
  } catch (e) {
    return { ok: false, error: '查不到模型能力：' + String(e?.message || e) }
  }

  const t0 = Date.now()
  try {
    const content = []
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]
      const mediaType = String(f.mediaType || 'image/jpeg').startsWith('image/')
        ? String(f.mediaType) : 'image/jpeg'
      const ext = mediaType === 'image/jpeg' ? 'jpg' : (mediaType.split('/')[1] || 'png')
      const ref = await attachments.saveImage({
        data: new Uint8Array(f.bytes),
        mediaType,
        name: `movie-t2-${Date.now()}-${i}.${ext}`,
      })
      content.push({ type: 'image', attachment: ref })
    }
    const event = deps.event || null
    const recentText = clean(deps.recentText || '', 240)
    const work = deps.work && typeof deps.work === 'object' ? deps.work : {}
    content.push({
      type: 'text',
      text: buildQuestion(frames, event, recentText, clean(deps.personaBrief || '', 120), work),
    })

    let text = ''
    let usage = null
    const it = llm.stream({
      provider: route.provider,
      model: route.model,
      system: buildT2System(deps.persona || {}, { density: deps.density || '', work }),
      messages: [{ role: 'user', content }],
      maxTokens: Math.max(400, Math.min(1800, Number(deps.maxTokens) || 1200)),
      temperature: 0.3,
      reasoningEffort: deps.reasoningEffort || 'low',
      signal: deps.signal,
    })
    for await (const chunk of it) {
      if (chunk?.type === 'text-delta') text += chunk.text || ''
      else if (chunk?.type === 'usage') usage = chunk.usage
      else if (chunk?.type === 'finish') break
    }
    let parsed = parseT2Json(text, {
      event, at: frames[Math.min(1, frames.length - 1)]?.at,
      antiSpoiler: deps.antiSpoiler !== false,
    })
    /* 🔴🔴 2026-11-22 真机实测：**推理型模型空回** —— 面板上的视觉模型是
     *   deepseek-v4.1-flash-max（推理型），它把输出预算全烧在**思考**上
     *   ⇒ 正文一个字都没有 ⇒ parseT2Json 拿到空串 ⇒ 「模型没回内容」
     *   ⇒ 现场补课每次都失败 ⇒ 桌宠一句画面话都没有。
     *   （labelSheet 早就有这道重试，T2 漏了 —— 实测 lastError='模型没回内容'。）
     *   ⚠️ 还要救「输出不是 JSON」（推理型模型有时先吐一段思考再吐 JSON）——
     *   实测 lastError='模型输出不是 JSON' ⇒ 同样用最省的问法再问一次。
     *
     *   ⇒ 失败（空回 / 不是 JSON / 字段全空）就用**最省的问法再问一次**：
     *     只带第一张图 + 一个 JSON 骨架、明确说"不要思考"、给一个小的 maxTokens。 */
    if (!parsed.ok) {
      try {
        const ref0 = content.find((c) => c.type === 'image')?.attachment
        const minimal = [{
          role: 'user',
          content: [
            ...(ref0 ? [{ type: 'image', attachment: ref0 }] : []),
            {
              type: 'text',
              text: '只输出 JSON，不要思考、不要解释：'
                + '{"scene":"不超过12字","action":"不超过24字","mood":"未知","people":[],'
                + '"tags":[],"importance":0.5,"confidence":0.6,"evidence":"不超过40字",'
                + '"danmaku":[{"text":"不超过18字","form":"scroll","tOffset":0,"relevance":0.5}],'
                + '"effect":{"type":"none","intensity":0},"spoilerRisk":"none"}',
            },
          ],
        }]
        let text2 = ''
        const it2 = llm.stream({
          provider: route.provider,
          model: route.model,
          system: buildT2System(deps.persona || {}, { density: deps.density || '', work })
            + '\n只输出 JSON，不要思考、不要解释。danmaku 至少给 2 条。',
          messages: minimal,
          maxTokens: 1200,
          temperature: 0.2,
          reasoningEffort: deps.reasoningEffort || 'low',
          signal: deps.signal,
        })
        for await (const chunk of it2) {
          if (chunk?.type === 'text-delta') text2 += chunk.text || ''
          else if (chunk?.type === 'finish') break
        }
        if (String(text2 || '').trim()) {
          const p2 = parseT2Json(text2, {
            event, at: frames[Math.min(1, frames.length - 1)]?.at,
            antiSpoiler: deps.antiSpoiler !== false,
          })
          if (p2.ok) parsed = p2
        }
      } catch { /* 第二次也失败就照旧返回空 */ }
    }
    if (!parsed.ok) return { ...parsed, rawText: text.slice(0, 500), ms: Date.now() - t0 }
    return {
      ...parsed,
      route: `${route.provider}/${route.model}`,
      usage,
      ms: Date.now() - t0,
      at: Date.now(),
      frames: frames.length,
    }
  } catch (e) {
    return { ok: false, error: String(e?.message || e), ms: Date.now() - t0 }
  }
}
