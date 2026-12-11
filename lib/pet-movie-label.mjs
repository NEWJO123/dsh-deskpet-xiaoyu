// lib/pet-movie-label.mjs —— 给索引里的关键帧做"这是什么"的标注（可选、限量、可关）
// ============================================================================
// 为什么单独一个模块，不去改 lib/pet-vision.mjs：
//   · vision.look 是**抓当前屏幕**的；这里要看的是**电影文件里的某一帧**；
//   · vision 是隐私/预算的核心闸，动它风险大 ⇒ 这里自己实现一条最小路径：
//       抽帧（管道，不落盘）→ DSH 附件库 → 模型 → 解析 → 贴回索引。
//   · 本模块**不碰** pet-vision 的预算文件，也不改任何全局开关。
//
// 三条硬规矩：
//   ① 限量：默认最多 40 张/部（配置可调，可以直接关成 0）；
//   ② 只描述"现象"：不许写剧情、不许猜结局、不许提人物关系；
//   ③ 失败就少标几张，绝不假装标完。
// ============================================================================

const MAX_LABEL_CHARS = 60
const MAX_NOTE_CHARS = 120

export const MOVIE_LABEL_SYSTEM = [
  '你在给一部电影做**片段标注**。只描述你在这张图里**看到的东西**，不要猜剧情、不要提结局、不要编人物关系。',
  '输出严格的 JSON：{"label":"不超过 12 个字的中文短语，描述画面内容","note":"不超过 60 个字，只写这一格看得见的具体信息：屏幕上的字、数字、人物动作、跟上一帧比变了什么；多个信息点用顿号隔开"}',
  '没看清就不写，不要编。只输出 JSON，不要任何解释文字。',
].join('\n')

/** 从模型回复里抠出 {label, note}（容忍模型不吐 JSON） */
export function parseLabelJson(text) {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, error: '模型没回内容' }
  const m = raw.match(/\{[\s\S]*\}/)
  if (m) {
    try {
      const j = JSON.parse(m[0])
      const label = String(j.label || j.scene || '').trim().slice(0, MAX_LABEL_CHARS)
      const note = String(j.note || '').trim().slice(0, MAX_NOTE_CHARS)
      if (label || note) return { ok: true, label, note }
    } catch { /* 落到下面的纯文本兜底 */ }
  }
  const plain = raw.replace(/```[\s\S]*?```/g, '').replace(/[{}\[\]"]/g, '').replace(/\s+/g, ' ').trim()
  if (plain.length >= 2) return { ok: true, label: plain.slice(0, MAX_LABEL_CHARS), note: '' }
  return { ok: false, error: '模型输出看不懂' }
}

// ---------------------------------------------------------------------------
// P2：contact sheet（多帧拼一张图）一次识图
// ---------------------------------------------------------------------------

export const MOVIE_SHEET_SYSTEM = [
  '你在看一张**视频截图拼图**：一张图里按从左到右、从上到下排列了很多帧。',
  '只描述每格里**看得见的东西**，不要猜剧情、不要提结局、不要编人物关系。',
  '每格给两个字段：',
  '  label：不超过 12 个字，说清这一格是什么（机型/场景/在做什么）。',
  '  note：不超过 60 个字，只写这一格里看得见的具体信息：屏幕上的字、数字、圈数、比分、按钮、人物动作、跟上一格比变了什么。',
  '  facts：数组，3–8 条，每条是一句**短事实**（人/物/颜色/动作/屏幕上的字），只写这一格真的看得见的；每格至少 1 条，最多 8 条。看不清就写 ["看不清"]，不许留空。',
  '  change：不超过 30 字，写这一格跟上一格比**变了什么**；没有变化写 "无"。',
  '  多个信息点用顿号「、」隔开，写成短条目，不要写长句。',
  /* 🔴🔴 2026-11-22 真机实测（B站/腾讯）：**「没看清就不写」这条会让模型整格跳过** ——
   *   实测 48 个块平均只标了 **3.2 格**（该有 9）⇒ 漏掉的格子**没有画面事实**
   *   ⇒ 那些拍只能写「诶？好家伙」这种通用反应 ⇒ **弹幕跟视频对不上**。
   *   根因：视频里有大量黑屏/快速镜头/纯字幕 ⇒ 模型觉得「没看清」就干脆不写。
   *   ⇒ 改成：**每一格都必须给一行**，看不清就照实写「看不清/黑屏/字幕」。
   *   （宁可写「看不清」，也不能留空 —— 留空 = 那一格没有事实 = 弹幕瞎猜。） */
  '**每一格都必须给一行**，按 0 到 N 的顺序全给：看清了就写看到什么；'
    + '看不清/黑屏/加载/纯字幕就写 label="看不清"、note="黑屏"或"字幕画面"这类照实的话。'
    + '**绝对不许漏格、不许跳过、不许合并**；漏一格就是没完成。',
  '如果某一格是黑屏、纯字幕、片头片尾，就照实写它是黑屏/字幕，别跳过去。',
  /* 🔴🔴 2026-11-22 真机实测（腾讯/爱奇艺/盗版站，通用）：
   *   这些站点的**站点自带弹幕关不掉**（控制栏是 WASM/canvas，不渲染）
   *   ⇒ 拼图里**一定**会拍进别人发的弹幕（飘过去的彩色短句）。
   *   模型以前会把那些**别人说的话**写进 note（当成画面上的字）
   *   ⇒ 预标注的事实就带着别人的话 ⇒ 弹幕跟视频对不上。
   *   ⇒ 明确告诉它：飘过去的短句是别的观众发的，不是画面内容。 */
  '每一格里**飘过去的彩色短句是别的观众发的弹幕**，不是画面里的字：'
    + '不要把它们写进 note、不要复述、不要当成字幕；note 只写画面本身（人物、场景、动作、光线、实物）。',
  '另外：字幕/台标/水印可以写进 note（那是画面的一部分），但别把画面整个说成「弹幕密布」。',
  '输出严格 JSON，优先用紧凑格式：{"cells":[{"i":0,"label":"...","note":"...","facts":["红裙女孩","抬手"],"change":"无"},{"i":1,"label":"...","note":"...","facts":["白杯子"],"change":"手移到胸口"}],"summary":"一句话"}',
  /* 🔴 2026-11-22：推理模型经常吐不出完整 JSON（输出被思考吃掉/截断）。
   *   ⇒ 明确给一条**更省事的替代格式**：每行一条 `序号|label|note`。
   *     它比 JSON 抗截断（前面几行照样能用），解析器两种都认。 */
  '如果写 JSON 容易出错，就直接**每行一条**：`序号|label|note`（例：`0|夜景街道|路灯、积水、远处车灯`），不要别的文字。',
  'cells 必须覆盖所有你实际看过的格子，按顺序排；不要漏格、不要合并；只输出 JSON，不要解释。',
].join('\n')

const SHEET_KINDS = ['normal', 'dark', 'dense', 'quiet', 'loud']

/** 从**截断的 JSON** 里把每个完整的 `{"i":N,"label":"…","note":"…"}` 捡出来。
 *  输出被 maxTokens 截断时整体 JSON 不合法，但前面几格的对象通常还是完整的。 */
export function salvageJsonCells(text, max = 25) {
  const raw = String(text || '')
  const out = []
  const seen = new Set()
  const re = /\{\s*"i"\s*:\s*(\d{1,3})\s*,\s*"label"\s*:\s*"((?:\\.|[^"\\])*)"\s*(?:,\s*"note"\s*:\s*"((?:\\.|[^"\\])*)")?/g
  let m
  while ((m = re.exec(raw))) {
    const i = Number(m[1])
    if (!Number.isFinite(i) || i < 0 || i >= max || seen.has(i)) continue
    const label = String(m[2] || '').replace(/\\"/g, '"').trim().slice(0, MAX_LABEL_CHARS)
    const note = String(m[3] || '').replace(/\\"/g, '"').trim().slice(0, MAX_NOTE_CHARS)
    if (!label && !note) continue
    seen.add(i)
    out.push({ i, label, note, kind: '' })
  }
  return out
}

/** 兜底解析「每行一条」的纯文本标注：`序号|标签|备注`（也容忍空格/制表符/全角竖线）。
 *  推理模型吐不出规整 JSON 时走这条；部分截断也能拿到前面几行。 */
export function parseSheetLines(text, max = 25) {
  const raw = String(text || '')
  const out = []
  const seen = new Set()
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim().replace(/^[-*·\s]+/, '')
    if (!s) continue
    /* 序号 | 标签 | 备注（竖线：半角/全角/空格/制表符） */
    const m = s.match(/^(\d{1,3})\s*[|｜:：\t]\s*([^|｜\t]*?)\s*(?:[|｜\t]\s*(.*))?$/)
    if (!m) continue
    const i = Number(m[1])
    if (!Number.isFinite(i) || i < 0 || i >= max || seen.has(i)) continue
    const label = String(m[2] || '').trim().slice(0, MAX_LABEL_CHARS)
    const note = String(m[3] || '').trim().slice(0, MAX_NOTE_CHARS)
    if (!label && !note) continue
    seen.add(i)
    out.push({ i, label, note, kind: '' })
  }
  return out
}

/** 从模型回复里抠出拼图标注（容忍不吐 JSON / 只吐数组） */
export function parseSheetJson(text, opt = {}) {
  const raw = String(text || '').trim()
  const max = Math.max(1, Math.min(100, Number(opt.count ?? 25)))
  if (!raw) return { ok: false, error: '模型没回内容' }
  let j = null
  try { j = JSON.parse(raw) } catch { j = null }
  if (!j && raw.startsWith('[')) {
    const a = raw.match(/\[[\s\S]*\]/)
    if (a) { try { j = JSON.parse(a[0]) } catch { j = null } }
  }
  if (!j) {
    const m = raw.match(/\{[\s\S]*\}/)
    if (m) { try { j = JSON.parse(m[0]) } catch { j = null } }
  }
  if (!j) {
    /* 🔴🔴 2026-11-22 真机实测（B站/腾讯）：推理模型经常**吐不出规整 JSON**
     *   （48 块里 10 块栽在「模型输出不是 JSON」）。
     *   ⇒ 两条兜底，能救多少救多少：
     *     ① **每行一条**的纯文本：`序号|标签|备注`（模型按提示给的替换格式）
     *     ② **截断的 JSON**：正则把每个完整的 `{"i":N,"label":…,"note":…}` 捡出来
     *        （输出被 maxTokens 截断时，前面几格通常还是完整的） */
    const lines = parseSheetLines(raw, max)
    if (lines.length) return { ok: true, cells: lines, summary: '' }
    const salvaged = salvageJsonCells(raw, max)
    if (salvaged.length) return { ok: true, cells: salvaged, summary: '' }
    return { ok: false, error: '模型输出不是 JSON' }
  }
  let arr = Array.isArray(j) ? j : (Array.isArray(j.cells) ? j.cells : [])
  if (!Array.isArray(j) && Array.isArray(j.labels)) {
    arr = j.labels.map((label, i) => (typeof label === 'string' ? { i, label } : { i, ...(label || {}) }))
  }
  const cells = []
  const seen = new Set()
  for (let idx = 0; idx < arr.length; idx++) {
    const rawCell = arr[idx]
    const c = typeof rawCell === 'string' ? { i: idx, label: rawCell } : (rawCell && typeof rawCell === 'object' ? rawCell : null)
    if (!c) continue
    const i = Number(c.i ?? c.index ?? idx)
    if (!Number.isFinite(i) || i < 0 || i >= max || seen.has(i)) continue
    const label = String(c.label || c.scene || '').trim().slice(0, MAX_LABEL_CHARS)
    const note = String(c.note || '').trim().slice(0, MAX_NOTE_CHARS)
    const kindRaw = String(c.kind || '').trim().toLowerCase()
    const kind = SHEET_KINDS.includes(kindRaw) ? kindRaw : ''
    const facts = (Array.isArray(c.facts) ? c.facts : [])
      .map((x) => String(typeof x === 'string' ? x : (x?.text || '')).trim().slice(0, 60))
      .filter(Boolean).slice(0, 8)
    const change = String(c.change || '').trim().slice(0, 60)
    if (!label && !note && !kind && !facts.length) continue
    seen.add(i)
    cells.push({ i, label, note, kind, facts, change })
  }
  const summary = String(j?.summary || '').trim().slice(0, 120)
  if (!cells.length) return { ok: false, error: '模型没标出任何格子', summary }
  return { ok: true, cells, summary }
}

/**
 * 一次识图看一整张拼图。
 * @param {object} deps
 *   bytes / times / cols / rows / startIndex / maxCells
 *   getLlm / getAttachments / routeOf
 */
export async function screenSheet(deps = {}) {
  const bytes = deps.bytes
  /* B站雪碧图是 10×10：上限必须 ≥10，按 8×8 描述会把 36 个格子直接丢掉 */
  const cols = Math.max(1, Math.min(10, Number(deps.cols) || 5))
  const rows = Math.max(1, Math.min(10, Number(deps.rows) || 5))
  const maxCells = Math.max(1, Math.min(cols * rows, Number(deps.maxCells) || cols * rows))
  const startIndex = Math.max(0, Math.floor(Number(deps.startIndex) || 0))
  if (!bytes || !bytes.length) return { ok: false, error: '没有拼图数据' }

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
      return { ok: false, error: '当前模型不吃图（换个视觉模型，或把拼图识别关掉）' }
    }
  } catch (e) {
    return { ok: false, error: '查不到模型能力：' + String(e?.message || e) }
  }

  try {
    const mediaType = String(deps.mediaType || 'image/png').startsWith('image/') ? String(deps.mediaType) : 'image/png'
    const ext = mediaType === 'image/jpeg' ? 'jpg' : (mediaType.split('/')[1] || 'png')
    const ref = await attachments.saveImage({
      data: new Uint8Array(bytes),
      mediaType,
      name: `movie-sheet-${startIndex}.${ext}`,
    })
    const times = Array.isArray(deps.times) ? deps.times.slice(0, cols * rows) : []
    const timeLine = times.length ? `每格时间（秒）：${times.map((t, i) => `${i}:${Math.round(Number(t) || 0)}`).join('，')}` : ''
    const messages = [{
      role: 'user',
      content: [
        { type: 'image', attachment: ref },
        {
          type: 'text',
          text: [
            `这是一张 ${cols} 列 × ${rows} 行的拼图，共 ${cols * rows} 格；只标前 ${maxCells} 格。`,
            timeLine,
            `请按从左到右、从上到下的顺序输出 cells 数组，共 ${maxCells} 格；每格 {"i":序号,"label":"不超过12字","note":"不超过60字、用顿号分隔的具体信息"}。`,
          ].filter(Boolean).join('\n'),
        },
      ],
    }]
    /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
     *   **模型调用会挂死** —— 真机实测：一张拼图的标注调用卡在 'screen'
     *   **超过 10 分钟**都没回来（没有超时、没有取消）。
     *   ⇒ 后果不是"慢"，是**整场没弹幕**：
     *     · sheetJob 一直被占着 ⇒ `maybeKickKnowledgeScan` 里 `if (S.sheetJob) return null`
     *     · 新片/重试永远排不上队
     *     · labeled 永远是 0 ⇒ 表演层没有画面依据 ⇒ 一条都发不出
     *   ⇒ 现在给这次调用加**硬超时**（默认 100 秒）：
     *     超了就当这张失败，释放任务，让下一轮重试（自动重标上限已经放宽到 4 次）。
     *   ⚠️ 超时用 AbortController，不依赖路由自己放弃。 */
    const timeoutMs = Math.max(20_000, Math.min(600_000, Number(deps.timeoutMs) || 100_000))
    const ac = new AbortController()
    const timer = setTimeout(() => { try { ac.abort(new Error('标注超时')) } catch { } }, timeoutMs)
    const onOuterAbort = () => { try { ac.abort(new Error('已取消')) } catch { } }
    if (deps.signal) {
      if (deps.signal.aborted) onOuterAbort()
      else deps.signal.addEventListener?.('abort', onOuterAbort, { once: true })
    }
    let text = ''
    let finishError = null
    /* 一次调用收成函数（空回要能再跑一遍同一个请求）。 */
    const callModel = async (msgs, sys, maxT, temp) => {
      let out = ''
      let finErr = null
      const it = llm.stream({
        provider: route.provider,
        model: route.model,
        system: sys,
        messages: msgs,
        maxTokens: maxT,
        temperature: temp,
        signal: ac.signal,
      })
      for await (const chunk of it) {
        if (chunk?.type === 'text-delta') out += chunk.text || ''
        else if (chunk?.type === 'finish') {
          if (chunk.reason?.kind === 'error') finErr = chunk.reason
          break
        }
      }
      return { text: out, finishError: finErr }
    }
    try {
      let call = await callModel(messages, MOVIE_SHEET_SYSTEM, Math.max(2000, Math.min(12000, Number(deps.maxTokens) || 6000)), 0.1)
      /* 🔴🔴 2026-11-20 主人：「看视频你得考虑视频是不是切换跟暂停啊」
       *   **推理型模型空回** —— 真因就在这儿：
       *   面板上的视觉模型是 `deepseek-v4.1-flash-max`（**推理型**），
       *   它把输出预算全烧在**思考**上 ⇒ 正文一个字都没有 ⇒
       *   parseSheetJson 拿到空串 ⇒ "模型没回内容" ⇒
       *   标注永远失败 ⇒ labeled=0 ⇒ **换片后一条弹幕都没有**。
       *
       *   ⇒ 照搬视觉层的老办法（lib/pet-vision.mjs 1228 行那段）：
       *     空回就**用最省的问法再问一次**（只带图 + 一个 JSON 骨架、给一个小的
       *     maxTokens 逼它别思考、temperature 调高）。
       *     多数情况第二次就出得来。
       *   ⚠️ 顺手也把 finish 里的 error 认出来（之前完全没接）。 */
      if (call.finishError || !String(call.text || '').trim()) {
        const minimal = [{
          role: 'user',
          content: [
            { type: 'image', attachment: ref },
            {
              type: 'text',
              text: '只输出 JSON，不要思考、不要解释：'
                + `{"cells":[{"i":0,"label":"不超过12字","note":"不超过40字"}]}`
                + `　共 ${maxCells} 格，i 从 0 到 ${maxCells - 1} 逐格给，别漏格。`,
            },
          ],
        }]
        const second = await callModel(minimal, MOVIE_SHEET_SYSTEM, Math.min(2400, Math.max(1200, Number(deps.maxTokens) || 2400)), 0.3)
        if (!second.finishError && String(second.text || '').trim()) call = second
        else if (!String(call.text || '').trim() && second.finishError) {
          return { ok: false, error: '模型两次都没回内容（输出预算全花在思考上）' }
        }
      }
      text = call.text
    } finally {
      clearTimeout(timer)
      try { deps.signal?.removeEventListener?.('abort', onOuterAbort) } catch { }
    }
    if (ac.signal.aborted && !text) {
      return { ok: false, error: `模型 ${Math.round(timeoutMs / 1000)} 秒没回（标注超时）` }
    }
    let parsed = parseSheetJson(text, { count: cols * rows })
    /* 🔴🔴 2026-11-22 真机实测（B站）：「**模型输出不是 JSON**」也是常见失败
     *   （48 块里 10 块栽在这）⇒ 解析失败**也要重问一次**
     *   （用最省的问法：只带图 + 一个 JSON 骨架、给小的 maxTokens 逼它别思考）。 */
    if (!parsed.ok) {
      try {
        const minimal = [{
          role: 'user',
          content: [
            { type: 'image', attachment: ref },
            {
              type: 'text',
              text: '只输出 JSON，不要思考、不要解释：'
                + `{"cells":[{"i":0,"label":"不超过12字","note":"不超过40字"}]}`
                + `　共 ${maxCells} 格，i 从 0 到 ${maxCells - 1} 逐格给，别漏格。`,
            },
          ],
        }]
        const second = await callModel(minimal, MOVIE_SHEET_SYSTEM, Math.min(2400, Math.max(1200, Number(deps.maxTokens) || 2400)), 0.3)
        if (!second.finishError && String(second.text || '').trim()) {
          const retry = parseSheetJson(second.text, { count: cols * rows })
          if (retry.ok) parsed = retry
        }
      } catch { /* 重问失败就按原样失败 */ }
    }
    if (!parsed.ok) return { ok: false, error: parsed.error }
    /* ⭐ 2026-11-20：大雪碧图切块之后，**块内序号 → 全局格子号**不再连续，
     *   startIndex 加法就不对了 ⇒ 用 indexMap 显式映射（没有 indexMap 时沿用旧逻辑）。 */
    const indexMap = Array.isArray(deps.indexMap) ? deps.indexMap : null
    const mapCells = (cs) => cs.filter((c) => c.i < maxCells).map((c) => ({
      ...c,
      i: indexMap ? (Number(indexMap[c.i] ?? c.i)) : (c.i + startIndex),
    }))
    /* 🔴🔴 2026-11-22 真机实测（腾讯）：模型**会漏标** ——
     *   切 4×4（16 格）时实测平均只标了 4.7 格 ⇒ 剩下的格子**没有画面事实**
     *   ⇒ 那些拍只能写「诶？好家伙」这种通用反应 ⇒ **弹幕跟视频对不上**。
     *   ⇒ 漏得多就**再问一次**，并**点名要哪几格**（模型更容易补齐）。
     *
     * 🔴🔴🔴 2026-11-22 修两个真 bug（之前补问反而把结果弄坏）：
     *   ① `missing` 原来拿**局部序号**去比 `c.i`，
     *      而 `c.i` 那时**已经被 mapCells 映射成全局序号**了
     *      ⇒ 除了第一块，每一块都会误判成「全漏」⇒ 每块都多发一次坏补问。
     *   ② 补问的 JSON 骨架是 `need.replace(/,/g, '},{"i":')` 拼的，
     *      结果生成 `{"i":"i":1},{"i":"i":2}` 这种**坏 JSON**
     *      ⇒ 模型只能瞎猜 ⇒ 越补越少。
     *   ⇒ 现在：先用**局部序号**算 missing，再按 missing 生成**正规骨架**。 */
    let cells = mapCells(parsed.cells)
    const haveLocal = new Set(parsed.cells.filter((c) => Number(c.i) < maxCells).map((c) => Number(c.i)))
    const missing = []
    for (let k = 0; k < maxCells; k++) if (!haveLocal.has(k)) missing.push(k)
    if (missing.length && missing.length >= Math.max(1, Math.ceil(maxCells * 0.34))) {
      try {
        const skeleton = missing.map((k) => `{"i":${k},"label":"...","note":"..."}`).join(',')
        const retry = await callModel([{
          role: 'user',
          content: [
            { type: 'image', attachment: ref },
            {
              type: 'text',
              text: '刚才漏了几格，只补这几格，不要重复别的格。'
                + `只输出 JSON：{"cells":[${skeleton}]}`,
            },
          ],
        }], MOVIE_SHEET_SYSTEM, Math.min(2400, Math.max(1200, Number(deps.maxTokens) || 2400)), 0.2)
        if (!retry.finishError && String(retry.text || '').trim()) {
          const more = parseSheetJson(retry.text, { count: cols * rows })
          if (more.ok) {
            const extra = mapCells(more.cells).filter((c) => missing.includes(Number(c.i)))
            cells = cells.concat(extra)
          }
        }
      } catch { /* 补问失败就保持原样 */ }
    }
    return {
      ok: true,
      cells,
      count: cells.length,
      summary: parsed.summary || '',
      /* 🔴 2026-11-22 诊断：标不满时留一段**模型原文**（截断），
       *   下次"为什么只标出 1 格"就不用猜了。 */
      short: cells.length < maxCells ? String(text || '').slice(0, 260) : '',
    }
  } catch (e) {
    return { ok: false, error: String(e?.message || e) }
  }
}

/** 连续看多张拼图（每张一次调用；有上限；失败就少标，不假装标完） */
export async function screenSheets(deps = {}) {
  const sheets = Array.isArray(deps.sheets) ? deps.sheets : []
  const maxSheets = Math.max(0, Math.min(240, Number(deps.maxSheets ?? 12)))
  if (!maxSheets) return { ok: true, cells: [], count: 0, sheets: 0, skipped: 'limit-0' }
  if (!sheets.length) return { ok: true, cells: [], count: 0, sheets: 0, skipped: 'no-sheets' }
  const all = []
  let sampleShort = ''
  let done = 0
  let failed = ''
  let failedCount = 0
  /* 🔴🔴 2026-11-22 真机实测：**串行标注太慢** ——
   *   一场预标注要 48 张拼图 × 每张约 15 秒 = **12 分钟** ⇒ 主人还在看，
   *   预标注还没跑完 ⇒ labeled=0 ⇒ 只能靠「现场 T2」⇒ 而现场 T2 天然慢 15 秒
   *   ⇒ 弹幕说的画面比主人看到的差 15 秒（主人最不满意的那个点）。
   *   ⇒ 改成**并发**（默认 4 张同时）：12 分钟 ⇒ 3 分钟，**清晰度和质量完全不变**。
   *   ⚠️ 顺序要保持（cells 按拼图顺序合并），否则写回索引的时间码会乱。 */
  const concurrency = Math.max(1, Math.min(8, Number(deps.concurrency) || 6))
  const list = sheets.slice(0, maxSheets)
  const results = new Array(list.length)
  let cursor = 0
  const worker = async () => {
    while (true) {
      const i = cursor++
      if (i >= list.length) return
      if (deps.signal?.aborted) { results[i] = { ok: false, error: '已取消' }; return }
      try {
        results[i] = await screenSheet({ ...deps, ...list[i] })
      } catch (e) {
        results[i] = { ok: false, error: String(e?.message || e).slice(0, 120) }
      }
      done++
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()))
  for (const r of results) {
    if (!r) continue
    /* 🔴 2026-11-20：**一张失败不拖垮整场** ——
     *   原来第一张失败就 break ⇒ 后面全没标 ⇒ labeled=0 ⇒ 整场没弹幕。
     *   现在继续标后面的（有切块 + 空回重试，失败的概率已经小很多）。 */
    if (r.ok) { all.push(...(r.cells || [])); if (!sampleShort && r.short) sampleShort = String(r.short) }
    else { failed = failed || (r.error || '这张没标出来') }
    /* 🔴🔴 2026-11-22：另外数一下**失败了几块**（诊断用：像素预算没算对时能一眼看出）。 */
    if (!r.ok) failedCount++
  }
  return { ok: true, cells: all, count: all.length, sheets: done, failedCount, sample: sampleShort, error: failed }
}

/**
 * 标注若干帧。
 * @param {object} deps
 *   getLlm / getAttachments / routeOf
 *   frames: [{ i, bytes, mediaType }]
 *   limit: 最多几张
 */
export async function labelFrames(deps = {}) {
  const frames = Array.isArray(deps.frames) ? deps.frames : []
  const limit = Math.max(0, Math.min(200, Number(deps.limit ?? 40)))
  if (!limit) return { ok: true, labels: [], skipped: 'limit-0' }
  if (!frames.length) return { ok: true, labels: [], skipped: 'no-frames' }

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
      return { ok: false, error: '当前模型不吃图（换个视觉模型，或把模型标注关掉）' }
    }
  } catch (e) {
    return { ok: false, error: '查不到模型能力：' + String(e?.message || e) }
  }

  const labels = []
  let failed = ''
  for (const f of frames.slice(0, limit)) {
    if (deps.signal?.aborted) { failed = '已取消'; break }
    try {
      const bytes = f?.bytes
      if (!bytes || !bytes.length) continue
      const ref = await attachments.saveImage({
        data: new Uint8Array(bytes),
        mediaType: f.mediaType || 'image/png',
        name: `movie-${f.i}.png`,
      })
      const question = '这一帧在演什么？只说看到的，别猜剧情。'
      const messages = [{
        role: 'user',
        content: [
          { type: 'image', attachment: ref },
          { type: 'text', text: question },
        ],
      }]
      let text = ''
      const it = llm.stream({
        provider: route.provider,
        model: route.model,
        system: MOVIE_LABEL_SYSTEM,
        messages,
        maxTokens: 400,
        temperature: 0.1,
        signal: deps.signal,
      })
      for await (const chunk of it) {
        if (chunk?.type === 'text-delta') text += chunk.text || ''
        else if (chunk?.type === 'finish') break
      }
      const parsed = parseLabelJson(text)
      if (parsed.ok) labels.push({ i: Number(f.i), label: parsed.label, note: parsed.note })
      else failed = parsed.error
    } catch (e) {
      failed = String(e?.message || e)
      break
    }
  }
  return { ok: true, labels, count: labels.length, error: failed }
}
