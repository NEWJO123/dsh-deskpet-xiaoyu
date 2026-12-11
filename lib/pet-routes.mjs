// lib/pet-routes.mjs —— 路由分组（把 index.js 的巨型 handle 拆出来）
// ============================================================================
// 2026-11-08 P2：`index.js` 的 `handle()` 曾长到 2103 行、138 个路由，改一处容易
// 碰坏另一处。这里不搞框架，只做**最小的分组表**：
//
//   · 每组是一个 `(ctx) => async ({ req, res, url, path, method }) => boolean`
//   · 返回 true = 这组处理了；false = 交给下一组
//   · 组内用的还是原来那些闭包（vault/say/sendJson…），一行逻辑都没重写
//
// 2026-11-08 第二轮：memory/diary/observe 之外的 10 个业务组搬成了
// index.js 内部的 `handleXxxRoutes`（在同一 apply 闭包里，零 ctx 注入），
// `handle()` 从 2143 行降到约 180 行。新增路由优先往 `handleXxxRoutes` 或本文件加。
//
// 拆分原则：**一次只搬一组，搬完立刻跑全量 selfcheck**。
// 先搬依赖最少、最容易验证的组（记忆 → 日记/心事 → 活动/法官）。
// ============================================================================

/** 统一的小工具：把「有就返回、没有就 null」写成一行。 */
export function safe(fn, fallback = null) {
  try { return fn() } catch { return fallback }
}

/**
 * 记忆库路由组（只读为主；删除/整理是显式操作）。
 * @param {object} ctx { vault, cfg, sendJson, readBody, summarizeMemoryDay, dayKey }
 */
export function createMemoryRoutes(ctx) {
  const { vault, cfg, sendJson, readBody, summarizeMemoryDay, dayKey, memoryStore } = ctx

  return async function memoryRoutes({ req, res, path, method }) {
    if (!path.startsWith('/api/deskpet/pet/memory/')) return false

    if (method === 'GET' && path === '/api/deskpet/pet/memory/state') {
      sendJson(res, 200, {
        ok: true,
        enabled: cfg.petMemoryVault !== false,
        ...safe(() => vault.state(), {}),
        /* ⭐ 2026-11-09：面板/日记里的「她记得的事」只展示**稳定记忆**
         *   （偏好/事实/关系/约定/自我/共鸣）。经历类（今天看了什么）又新又多，
         *   混进来会把真正认识你的那几条挤掉 —— 它们只在召回时用。 */
        items: (() => {
          /* exportAll 给全量（listAtoms 有 100 条上限 ⇒ 最新 100 条可能全是经历类，
           * 稳定记忆反而永远看不到）。 */
          let all = []
          try { all = (vault.exportAll && vault.exportAll().atoms) || [] } catch { all = [] }
          if (!all.length) all = safe(() => vault.listAtoms({ status: 'active', limit: 100 }), []) || []
          const activeOnly = all.filter((a) => a && (a.status === 'active' || !a.status))
          const stable = activeOnly.filter((a) => a.type !== 'event')
          return (stable.length ? stable : activeOnly).slice(0, 8)
        })(),
      })
      return true
    }

    if (method === 'GET' && path === '/api/deskpet/pet/memory/list') {
      const u = new URL(req.url, 'http://x')
      sendJson(res, 200, {
        ok: true,
        items: safe(() => vault.listAtoms({
          status: u.searchParams.get('status') || 'active',
          limit: Number(u.searchParams.get('limit')) || 50,
        }), []),
      })
      return true
    }

    if (method === 'POST' && path === '/api/deskpet/pet/memory/delete') {
      const body = await readBody(req)
      const id = String(body?.id || '').trim()
      if (!id) { sendJson(res, 200, { ok: false, error: '缺 id' }); return true }
      sendJson(res, 200, safe(() => vault.deleteAtom(id), { ok: false, error: 'memory-delete-failed' }))
      return true
    }

    /* ⭐ 2026-11-08 P2：主人说她记错了（跟删除分开：
     *   记错了保留链条、同一主题以后还能再记对的；删除才封主题）。 */
    if (method === 'POST' && path === '/api/deskpet/pet/memory/wrong') {
      const body = await readBody(req)
      const id = String(body?.id || '').trim()
      if (!id) { sendJson(res, 200, { ok: false, error: '缺 id' }); return true }
      sendJson(res, 200, safe(() => vault.markWrong(id, { note: String(body?.note || '') }), { ok: false, error: 'memory-wrong-failed' }))
      return true
    }

    /* ⭐ 三个记忆工具的 HTTP 面（面板排障 / 页面"她记得的事"用；
     *   agent 内部直接调 vault 上的同名方法，不走 HTTP）。 */
    if (method === 'GET' && path === '/api/deskpet/pet/memory/recall') {
      const u = new URL(req.url, 'http://x')
      sendJson(res, 200, safe(() => vault.memRecall({
        query: u.searchParams.get('q') || '',
        limit: Number(u.searchParams.get('limit')) || 8,
      }), { ok: false, error: 'memory-recall-failed' }))
      return true
    }
    if (method === 'GET' && path === '/api/deskpet/pet/memory/read') {
      const u = new URL(req.url, 'http://x')
      sendJson(res, 200, safe(() => vault.memRead({
        id: u.searchParams.get('id') || '',
        level: u.searchParams.get('level') || 'outline',
      }), { ok: false, error: 'memory-read-failed' }))
      return true
    }

    if (method === 'GET' && path === '/api/deskpet/pet/memory/export') {
      /* ⭐ 2026-11-09 P5：优先给**完整记忆包**（atoms + profile + episodes），
       *   用户能带走、也能导回来；没有 store 的老环境才退回「只导出画像」。 */
      if (memoryStore && typeof memoryStore.exportAll === 'function') {
        const r = safe(() => memoryStore.exportAll(), { ok: false, error: 'memory-export-failed' })
        sendJson(res, 200, r)
        return true
      }
      const r = safe(() => vault.exportProfile(), { ok: false, error: 'memory-export-failed' })
      if (!r.ok) { sendJson(res, 200, r); return true }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': 'attachment; filename="deskpet-memory-profile.json"',
      })
      res.end(JSON.stringify(r, null, 2))
      return true
    }

    /* ⭐ 2026-11-09 P2：记忆核对（日记页底部「今天我记住了这几件事，对吗？」）。
     *   只挑关系类/承诺类/私密三类 —— 不逐条弹窗，不打断主人。 */
    if (method === 'GET' && path === '/api/deskpet/pet/memory/review') {
      const u = new URL(req.url, 'http://x')
      const day = String(u.searchParams.get('day') || '').trim()
      sendJson(res, 200, safe(() => vault.memoryReview(day || undefined), { ok: false, error: 'memory-review-failed', items: [] }))
      return true
    }
    if (method === 'POST' && path === '/api/deskpet/pet/memory/review') {
      const body = await readBody(req)
      const ids = Array.isArray(body?.ids) ? body.ids : []
      sendJson(res, 200, safe(() => vault.markReviewed(ids), { ok: false, error: 'memory-review-failed' }))
      return true
    }

    /* ⭐ 2026-11-09 P5：导入 / 清空。清空必须显式 confirm，防手滑。 */
    if (method === 'POST' && path === '/api/deskpet/pet/memory/import') {
      const body = await readBody(req)
      if (!memoryStore) { sendJson(res, 200, { ok: false, error: 'store-unavailable' }); return true }
      sendJson(res, 200, safe(() => memoryStore.importAll(body?.pack || body), { ok: false, error: 'memory-import-failed' }))
      return true
    }
    if (method === 'POST' && path === '/api/deskpet/pet/memory/clear') {
      const body = await readBody(req)
      if (body?.confirm !== true) { sendJson(res, 200, { ok: false, error: '需要 confirm:true 才清空' }); return true }
      if (!memoryStore) { sendJson(res, 200, { ok: false, error: 'store-unavailable' }); return true }
      sendJson(res, 200, safe(() => memoryStore.clearAll(), { ok: false, error: 'memory-clear-failed' }))
      return true
    }

    if (method === 'POST' && path === '/api/deskpet/pet/memory/consolidate') {
      const body = await readBody(req)
      const day = String(body?.day || dayKey()).trim()
      let r
      try {
        r = await vault.consolidateDay(day, { summarize: summarizeMemoryDay })
      } catch (e) {
        r = { ok: false, error: String(e?.message ?? e) }
      }
      sendJson(res, 200, r)
      return true
    }

    /* 是记忆前缀但没命中具体路由 ⇒ 仍算这组处理（返回 404 比落到别组更清楚）。 */
    sendJson(res, 404, { ok: false, error: 'no-such-memory-route' })
    return true
  }
}

/**
 * 日记 + 心事路由组。
 * 依赖的都是 index.js 里的闭包，用 ctx 注进来（不重写逻辑）。
 * @param {object} ctx { diaryRead, diaryDays, diaryAdd, dayKey, cfg, vault,
 *                       thoughtRead, thoughtDays, thoughtAddTo, stateDir,
 *                       ensureThoughtState, thoughtGapMsOf, thoughtStateWriteTo,
 *                       setThoughtState, setLastThoughtAt, sendJson, readBody }
 */
export function createDiaryRoutes(ctx) {
  const {
    diaryRead, diaryDays, diaryAdd, dayKey, cfg, vault,
    diarySummaryRead, diarySummaryGenerate,
    thoughtRead, thoughtDays, thoughtAddTo, stateDir,
    ensureThoughtState, thoughtGapMsOf, thoughtStateWriteTo,
    setThoughtState, setLastThoughtAt, sendJson, readBody,
  } = ctx

  return async function diaryRoutes({ req, res, path, method }) {
    if (!path.startsWith('/api/deskpet/pet/diary') && !path.startsWith('/api/deskpet/pet/thoughts')) return false

    /* ⭐ 2026-11-10：日记正文（今天总结 + 今天做的事）。
       GET 读缓存（不阻塞页面），POST 生成/重生成（模型 3~10 秒，页面先渲染其余部分）。 */
    if (method === 'GET' && path === '/api/deskpet/pet/diary/summary') {
      const u = new URL(req.url, 'http://x')
      const day = u.searchParams.get('day') || dayKey()
      const s = (() => { try { return diarySummaryRead(day) } catch { return null } })()
      /* ⭐ 2026-11-15 时效性：21:00 前当天的日记是「暂记」（素材还在增长）。 */
      const draft = s && s.day === dayKey() && new Date().getHours() < 21
      sendJson(res, 200, { ok: true, summary: s, draft })
      return true
    }
    if (method === 'POST' && path === '/api/deskpet/pet/diary/summary') {
      const body = await readBody(req)
      const day = String(body?.day || dayKey())
      try {
        const r = await diarySummaryGenerate(day, {
          force: body?.force === true,
          generateThoughts: body?.generateThoughts !== false,
          phase: body?.phase ? String(body.phase) : undefined,
        })
        const draft = r.day === dayKey() && new Date().getHours() < 21
        sendJson(res, 200, { ok: true, summary: r, draft })
      } catch (e) {
        sendJson(res, 200, { ok: false, error: String(e?.message || e) })
      }
      return true
    }

    /* ── 日记（彩蛋：右键「她的日记」念几句）── */
    if (method === 'GET' && path === '/api/deskpet/pet/diary') {
      const u = new URL(req.url, 'http://x')
      const day = u.searchParams.get('day') || dayKey()
      const items = diaryRead(day)
      sendJson(res, 200, {
        ok: true, day,
        items, stars: items.filter((x) => x.star).length, days: diaryDays(),
        /* 2026-11-10：已生成的当天总结（没有就 null，页面再去 POST 生成）。 */
        summary: (() => { try { return diarySummaryRead(day) } catch { return null } })(),
      })
      return true
    }
    if (method === 'GET' && path === '/api/deskpet/pet/diary/days') {
      sendJson(res, 200, { ok: true, days: diaryDays() })
      return true
    }
    if (method === 'POST' && path === '/api/deskpet/pet/diary') {
      const body = await readBody(req)
      const t = String(body?.text || '').trim()
      if (!t) { sendJson(res, 200, { ok: false, error: '空的' }); return true }
      const r = diaryAdd(t, { kind: 'manual' })
      /* ⭐ 2026-11-08：手动记的日记如果标星（有感），升级成一条 L1 记忆。 */
      if (r?.star && cfg.petMemoryVault !== false) {
        safe(() => vault.remember({ text: t, type: 'event', source: 'diary', importance: 0.72 }))
      }
      sendJson(res, 200, { ok: true, star: Boolean(r?.star) })
      return true
    }

    /* ── ⭐ 她的「心事」（2026-10-26）──
     *   主人：「内容不是记录做了什么事，是心事啊！」
     *   ⇒ 日记本窗口读的是这条，不是"她说了什么"那条。
     *   ⚠️ 旧的 /pet/diary 保留（面板还能看她说了什么），两个不冲突。 */
    if (method === 'GET' && path === '/api/deskpet/pet/thoughts') {
      const u = new URL(req.url, 'http://x')
      const r = thoughtRead(u.searchParams.get('day') || '')
      sendJson(res, 200, {
        ok: true, day: r.day, items: r.items, stars: r.stars, days: thoughtDays(),
      })
      return true
    }
    if (method === 'POST' && path === '/api/deskpet/pet/thoughts') {
      const body = await readBody(req)
      const text = String(body?.text || '').trim().slice(0, 300)
      if (!text) { sendJson(res, 200, { ok: false, error: '空的' }); return true }
      /* ⚠️ 这里原来调的是 thoughtAdd(stateDir, …) —— 那是 lib 里的**模块函数**，
       *   本文件里没有这个名字（本地封装叫 maybeThought）⇒
       *   运行时 "thoughtAdd is not defined" ⇒ 手动记心事的接口一直是坏的。
       *   ⇒ 直接用模块里的 thoughtAddTo。 */
      const r = thoughtAddTo(stateDir, { text, mood: String(body?.mood || ''), star: body?.star === true })
      /* 手动记一条也要计入当天节奏，否则自动调度会把当天再写超上限。 */
      if (r?.ok && !r.dup) {
        safe(() => {
          const st = ensureThoughtState()
          st.count += 1
          st.lastAt = Date.now()
          st.nextAt = st.lastAt + thoughtGapMsOf()
          setThoughtState(thoughtStateWriteTo(stateDir, st))
          setLastThoughtAt(st.lastAt)
        })
        /* ⭐ 2026-11-08：主人手动标星的心事，也算一条值得记住的"事件"。 */
        if (body?.star === true && cfg.petMemoryVault !== false) {
          safe(() => vault.remember({ text, type: 'event', source: 'diary', importance: 0.75 }))
        }
      }
      sendJson(res, 200, { ok: true, ...(r || {}) })
      return true
    }

    sendJson(res, 404, { ok: false, error: 'no-such-diary-route' })
    return true
  }
}

/**
 * 只读观测组：活动理解 / 法官状态。
 * 都是 0 副作用的 GET，最适合搬出来。
 * @param {object} ctx { getActivityTracker, getWindowWatchState, getJudgeEngine, sendJson }
 */
export function createObserveRoutes(ctx) {
  const { getActivityTracker, getWindowWatchState, getJudgeEngine, getTaskArchive, sendJson } = ctx

  return async function observeRoutes({ req, res, path, method }) {
    /* ⭐ 2026-11-07 轻量活动理解：页面/面板/排障都读这一个只读接口。
     *   没有 watcher 或还没采到样本时返回 {ok:true, activity:null}，不猜。 */
    if (method === 'GET' && path === '/api/deskpet/pet/activity/state') {
      sendJson(res, 200, {
        ok: true,
        activity: safe(() => {
          const t = getActivityTracker()
          return t ? t.state() : null
        }),
        watch: safe(() => {
          const f = getWindowWatchState()
          return f ? f() : null
        }),
      })
      return true
    }
    if (method === 'GET' && path === '/api/deskpet/pet/judge/state') {
      const j = safe(() => getJudgeEngine())
      sendJson(res, 200, {
        ok: true,
        ...(j && j.state ? safe(() => j.state(), {}) : {}),
      })
      return true
    }
    /* ⭐ 2026-11-15 任务档案：她做过什么、每一步是什么。
     *   GET /pet/tasks?query=&date=&limit=   → 列表（摘要）
     *   GET /pet/tasks/get?id=               → 单条完整档案（含每步工具+参数摘要） */
    if (method === 'GET' && path === '/api/deskpet/pet/tasks') {
      const u = new URL(`${req?.url || ''}`, 'http://x')
      const a = safe(() => getTaskArchive())
      if (!a) { sendJson(res, 200, { ok: false, error: 'no-task-archive' }); return true }
      const r = safe(() => a.search({
        query: u.searchParams.get('query') || u.searchParams.get('q') || '',
        date: u.searchParams.get('date') || '',
        limit: Number(u.searchParams.get('limit')) || 10,
      }), { ok: false, error: 'search-failed' })
      sendJson(res, 200, { ...r, state: safe(() => a.state(), null) })
      return true
    }
    if (method === 'GET' && path === '/api/deskpet/pet/tasks/get') {
      const u = new URL(`${req?.url || ''}`, 'http://x')
      const a = safe(() => getTaskArchive())
      if (!a) { sendJson(res, 200, { ok: false, error: 'no-task-archive' }); return true }
      sendJson(res, 200, safe(() => a.read(u.searchParams.get('id') || ''), { ok: false, error: 'read-failed' }))
      return true
    }
    if (method === 'GET' && path === '/api/deskpet/pet/tasks/recent') {
      const u = new URL(`${req?.url || ''}`, 'http://x')
      const a = safe(() => getTaskArchive())
      if (!a) { sendJson(res, 200, { ok: false, error: 'no-task-archive' }); return true }
      sendJson(res, 200, safe(() => a.recent(Number(u.searchParams.get('limit')) || 5), { ok: false }))
      return true
    }
    return false
  }
}

/** 按顺序试每一组；命中就停。 */
export function createRouteTable(groups) {
  const list = (Array.isArray(groups) ? groups : []).filter((f) => typeof f === 'function')
  return async function dispatch(reqCtx) {
    for (const g of list) {
      let hit = false
      try { hit = await g(reqCtx) } catch (e) {
        /* 单组炸了不能拖死整个插件：记一笔，继续下一组。 */
        try { reqCtx.onError?.(e, g) } catch { }
        hit = false
      }
      if (hit) return true
    }
    return false
  }
}
