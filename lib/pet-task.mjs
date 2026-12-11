// lib/pet-task.mjs —— 鲸鱼助理的「任务机」：真·多步骤执行循环
// ============================================================================
// 主人 2026-10-30 的需求：桌宠要能自主观察屏幕、规划、执行、检查、汇报，
// 而不是把 askModel 的一次纯文本回复当成"做完了"。
//
// ## 设计（为什么长这样）
//   · 执行通道：直接当 Windows-MCP 的 MCP 客户端（streamable-http JSON-RPC），
//     不借道 harness 的 agent —— 这样 ① 不依赖某个会话开着 ② 中断就是
//     进程内一个 AbortController，"点击桌宠"能真正掐断在途调用，
//     不会出现"动画停了、后台还在点鼠标"的假中断。
//   · 规划通道：llm.stream 一次一轮，输出**严格单行 JSON**：
//       {"think":"…","action":{"tool":"Click","args":{...}}}   ← 执行一个工具
//       {"done":true,"summary":"…","evidence":"…"}             ← 完成（必须给证据）
//       {"ask":"需要确认：要删除…吗？"}                          ← 高影响操作，停下等主人
//     每轮把【目标 + 已做步骤 + 上一轮工具的真实返回】喂回去 —— 模型看到的是
//     执行结果，不是它自己的想象。解析失败重说一次，再失败如实报失败。
//   · 权限：工具清单写死（11 个已注册的观察/输入工具），服务器侧已排除
//     PowerShell/注册表/文件系统/进程/开软件。规划器要求对"删除/发送/购买/
//     安装"类意图走 ask —— 双保险。
//   · 不打扰主人：MCP 服务端有桌面所有权门控，主人一动鼠标，被门控的调用
//     会立刻返回 USER_CONTROL —— 这里把 UserServiceBusy 当成一等状态：
//     鲸鱼进入"等待"动画，隔几秒重试，绝不硬抢。
//
// ## 可测性
//   全部外部依赖（fetch、llm、MCP 地址）从参数注入，node 直接可单测，
//   不用真开 MCP 服务（tools/pet-task-test.mjs 用假服务跑全流程）。
// ============================================================================

import http from 'node:http'
import https from 'node:https'
/* ⭐ 2026-11-01 第一阶段：操作验证（纯函数，可单测）
 *   主人令：每一步都必须有真实结果验证；模型自己说成功不算成功；
 *   不能把"画面变了"当点击成功的证据；读不回来必须说"无法确认"。 */
import { parseSnapshot, verifyAction, verifyBrief, appMatches } from './pet-verify.mjs?v=1'

/** 任务机认得的工具（V1：与 profile 里实际注册的 mcp__windows__* 一一对应） */
export const TASK_TOOLS = {
  Screenshot:      { kind: 'observe', desc: '截屏保存证据图（返回图片+窗口清单），不能当眼睛读内容' },
  Snapshot:        { kind: 'observe', desc: '读屏幕 UI 树：元素 id/文字/坐标，这是你的眼睛；点之前先 Snapshot' },
  DisplayInventory:{ kind: 'observe', desc: '显示器布局与 DPI' },
  ControlStatus:   { kind: 'observe', desc: '查当前桌面由谁控制（user=主人在用）' },
  Wait:            { kind: 'observe', desc: '等待；args: {"duration": 秒数（数字）}' },
  WaitFor:         { kind: 'observe', desc: '轮询等条件满足；args: {"condition":"text_exists|active_window|element_exists|element_enabled","text":"要等出现的文字"}（condition 必须是这些枚举之一）' },
  Move:            { kind: 'input',   desc: '移动鼠标到 [x,y]（物理像素）' },
  Click:           { kind: 'input',   desc: '点击 [x,y]（**必须给 loc**，坐标来自 Snapshot 元素行；clicks:2=双击）' },
  Type:            { kind: 'input',   desc: '在 [x,y] 处输入文字（**必须给 loc**；clear=true 先清空）' },
  Scroll:          { kind: 'input',   desc: '在 [x,y] 滚动（方向 up/down/left/right）' },
  Shortcut:        { kind: 'input',   desc: '按键组合（如 ctrl+c）' },
  App:             { kind: 'app',     desc: '开/切软件（不碰鼠标键盘）：mode=launch + name=开始菜单名（如 Edge、记事本）；开软件一律用它，别点任务栏' },
}

/** 观察类工具名（执行时鲸鱼停在原地"思考"，不算抢鼠标） */
const OBSERVE_KINDS = new Set(['observe'])

/* ── 任务口令识别（本地正则，0 token）────────────────────────────────
 * 返回 {kind:'start'|'stop'|'resume'|'confirm', text}
 * ⚠️ 顺序很重要：先判"停/继续/同意"，再判"开始" —— "停下"不能被当成新任务。 */

/* 🔴 2026-11-08 修：前缀必须允许**口头语垫字**。
 *   实测（主人的真实会话）：
 *     「那你帮我看下天气预报」 ⇒ 原来是 null（前缀要求动词开头）
 *     「帮我看下天气预报」     ⇒ 命中
 *   人说话不会总是从动词起头，「那你/那/嗯/所以/然后/对了/诶」这些垫字必须吃掉，
 *   否则最自然的那句话反而进不了任务机。
 *   ⚠️ 只吃**纯语气词**，不吃有实义的字（"那个文件夹"里的"那个"不能吃）。 */
const LEAD_FILLER = /^(?:那你|那|嗯+|呃+|哦+|诶+|唉|所以|然后|对了|还有|就是|麻烦你|要不|你能不能|可以|能不能|帮我|请)+[\s，,、]*/

export function matchTaskCommand(text) {
  const t = String(text || '').trim()
  if (!t) return null
  if (/^(停下|停止|停一?下|打断|中断|取消任务?|别动了?|住手)[吧呀啊！!。～~]*$/.test(t)) return { kind: 'stop' }
  if (/^(继续(任务|干活|刚才的)?|接着(干|做|来)|resume)[吧呀啊！!。～~]*$/.test(t)) return { kind: 'resume' }
  if (/^(同意|可以|批准|确认|就这么干|好的?干吧|没问题)[吧呀啊！!。～~]*$/.test(t)) return { kind: 'confirm' }
  if (/^(不行|不同意|别做|算了|取消)[吧呀啊！!。～~]*$/.test(t)) return { kind: 'stop' }
  // 明确的任务前缀优先（无歧义）
  if (/^(任务|鲸鱼)[：:，, ]/.test(t)) return { kind: 'start', text: t.replace(/^(任务|鲸鱼)[：:，, ]+/, '') }
  /* 去掉口头语垫字后再判前缀（原文仍作为 text 传下去，规划器需要完整语义）。 */
  const core = t.replace(LEAD_FILLER, '').trim()
  const probe = core || t
  // 常见任务动词开头（帮我/去/打开/搜索/查/截/设置…）——宽进，规划器会自己判断
  /* ⚠️ 「把」也要在名单里：「帮我把桌面整理一下」剥掉"帮我"后是「把桌面整理一下」，
   *   不在名单就整句漏掉（实测踩到）。「去」同理（"那你去把那个删了"）。 */
  if (/^(帮我|请帮我|麻烦|去|把|给(我)?|打开|开一?下|搜(一?下)?|查(一?下)?|看看|看下|看一下|截个?屏?|设置|调整|移动|点(一?下)?|输入|写(个|一封)?|整理)[^。！!]{2,}$/.test(probe)) {
    return { kind: 'start', text: t }
  }
  /* 兜底：原句本身就是"动词+宾语"的活儿（"帮我把桌面整理一下"这类
   *   剥完垫字后仍然以「把」起头的，上面已经覆盖；这里再放一条宽口的，
   *   只要句子里有明确的"帮我/替我/给我" + 后面还有实质内容，就算指令。 */
  if (/(帮我|请帮我|替我|给我|麻烦你)/.test(t) && t.length >= 6) return { kind: 'start', text: t }
  return null
}

/**
 * ⭐ 2026-11-11 B1：任务进度 → 她气泡里的一句人话。
 *
 * 为什么需要它：任务机每一步都有 `whale.text`（"游过去敲字…" / "第 3 步完成" / "搞定！"），
 * 但那只给鲸鱼窗用；气泡以前拿不到任何任务进度 ⇒ 主人只看见小小鱼在游，不知道她在干嘛。
 *
 * 规矩：
 *   · 第一人称、像人话（不是日志）——"让我先琢磨琢磨…"而不是"mode:ponder"；
 *   · 只读任务机自己的状态，绝不碰主人的活动状态（那是另一条线）；
 *   · 任务没开 / 小小鱼待命（home）⇒ 返回 null，气泡什么都不加。
 *
 * @param {{on?:boolean,mode?:string,text?:string,step?:number,total?:number}} whale
 * @param {{state?:string,goal?:string,summary?:string,endedAt?:number}} task
 * @returns {{text:string,state:string,endedAt?:number}|null}
 */
export function bubbleForTask(whale, task) {
  const w = whale && typeof whale === 'object' ? whale : null
  const t = task && typeof task === 'object' ? task : {}
  const state = String(t.state || '')
  const endedAt = Number(t.endedAt) || 0
  /* 收尾优先：done/failed/interrupted 可能残留 whale.mode，也可能鲸鱼已经游回身边；
   * 结果文案只认任务状态，不要求 whale.on（页面再按 endedAt 控制 10 秒寿命）。 */
  if (state === 'done') {
    const s = String(t.summary || '').replace(/\s+/g, ' ').trim()
    return { text: s ? `搞定啦：${s.slice(0, 18)}` : '搞定啦，你看一眼～', state, endedAt }
  }
  if (state === 'failed') return { text: '没弄成……我再想想', state, endedAt }
  if (state === 'interrupted') return { text: '先停一下，进度我存着', state, endedAt }
  if (!w || w.on !== true) return null
  const mode = String(w.mode || '')
  if (mode === 'home') return null
  const goal = String(t.goal || '').replace(/\s+/g, ' ').trim()
  const step = Number(w.step) || 0
  const total = Number(w.total) || 0
  if (state === 'waiting') return { text: '等你忙完我再弄…', state: 'running' }
  if (state === 'confirm') return { text: '有个事等你点头…', state: 'confirm' }
  if (mode === 'wait') {
    return { text: /主人|忙/.test(String(w.text || '')) ? '等你忙完我再弄…' : '有个事等你点头…', state: 'running' }
  }
  let line = ''
  if (mode === 'ponder' || mode === 'think') {
    line = goal ? `在想怎么${goal.slice(0, 12)}…` : '让我先琢磨琢磨…'
  } else if (mode === 'goto') {
    line = '过去点一下…'
  } else if (mode === 'work') {
    const raw = String(w.text || '')
    if (/敲字|输入|Type/i.test(raw)) line = '敲几个字…'
    else if (/滑|Scroll/i.test(raw)) line = '往下滑一点…'
    else if (/啄|点|Click/i.test(raw)) line = '点一下…'
    else line = '动手弄一下…'
  } else if (mode === 'wait') {
    line = '等一下下…'
  } else if (mode === 'done' || mode === 'fail' || mode === 'interrupted') {
    /* 状态还没写回来时的过渡帧：按鲸鱼模式兜一句，别让气泡空一下。 */
    line = mode === 'done' ? '搞定啦，你看一眼～' : mode === 'fail' ? '没弄成……我再想想' : '先停一下，进度我存着'
  }
  if (!line) return null
  const prefix = state === 'running' && total > 1 && step > 0 ? `第 ${step}/${total} 步 · ` : ''
  return { text: prefix + line, state: 'running' }
}

/** 本地直连指令（没有模型也能做）：映射表 → 一步工具调用 */
const DIRECT_COMMANDS = [
  { re: /^截(个)?屏?(看看)?$/, tool: 'Screenshot', args: {}, say: '咔嚓～截好了' },
  { re: /^看看(屏幕|桌面|现在)$/, tool: 'Snapshot', args: {}, say: '让小小鱼看看…' },
]

/* ══════════════════════════════════════════════════════════════════════
    MCP streamable-http 客户端（最小实现，只够 tools/call 用）
   ══════════════════════════════════════════════════════════════════════ */

export class McpToolError extends Error {
  constructor(message, { code = '', busyUser = false, status = null } = {}) {
    super(message)
    this.name = 'McpToolError'
    this.code = code
    this.busyUser = busyUser     // true = 主人正在用电脑，被门控挡了（不是故障）
    this.status = status
  }
}

/**
 * 底层 HTTP POST：node:http 直连。
 * 🔴 2026-10-30 运行时实测：DSH 宿主进程里的 global fetch 连 127.0.0.1:8943 都
 *    "fetch failed"（宿主配了全局 fetch dispatcher/代理），独立 node 却一路通。
 *    node:http 不吃 undici 全局状态那一套，是最稳的路。
 */
function httpPost(urlStr, { headers, body, signal }) {
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(urlStr) } catch (e) { return reject(e) }
    const mod = u.protocol === 'https:' ? https : http
    let settled = false
    const done = (err, ok) => {
      if (settled) return
      settled = true
      try { if (signal) signal.removeEventListener('abort', onAbort) } catch { }
      if (err) {
        const e = err instanceof Error ? err : new Error(String(err))
        if (signal && signal.aborted) e.name = 'AbortError'
        reject(e)
      } else resolve(ok)
    }
    const onAbort = () => {
      const e = new Error('aborted')
      e.name = 'AbortError'
      try { req.destroy(e) } catch { }
      done(e)
    }
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => done(null, {
        status: res.statusCode,
        ok: res.statusCode >= 200 && res.statusCode < 300,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }))
      res.on('error', (e) => done(e))
    })
    req.on('error', (e) => done(e))
    if (signal) {
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    req.end(body)
  })
}

/**
 * 极简 MCP 客户端。streamable-http：POST JSON-RPC，响应可能是单个 JSON
 * 也可能是 SSE 流 —— 两种都得会解析（Windows-MCP 用的是 fastmcp，实测两种都会出现）。
 * @param {object} opts {url, token, log}
 */
export function createMcpClient({ url, token = '', log = () => { } } = {}) {
  let sessionId = null
  let nextId = 1
  const headersOf = () => {
    const h = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    if (token) h.authorization = `Bearer ${token}`
    if (sessionId) h['mcp-session-id'] = sessionId
    return h
  }
  /** 响应体文本 → JSON-RPC 消息（单 JSON 或 SSE data 行都吃） */
  const parseBody = async (text0, wantId) => {
    const text = typeof text0 === 'string' ? text0 : String(text0 || '')
    if (!text || !text.trim()) return null
    try {
      const j = JSON.parse(text)
      if (j && (j.result !== undefined || j.error !== undefined)) return j
    } catch { /* 不是纯 JSON，走 SSE 解析 */ }
    // SSE：取与 wantId 匹配的那条（没有就取最后一条带 result/error 的）
    const msgs = []
    for (const m of text.matchAll(/^data:\s*(.+)$/gm)) {
      try { msgs.push(JSON.parse(m[1])) } catch { }
    }
    if (wantId != null) {
      const hit = msgs.find((x) => x && x.id === wantId)
      if (hit) return hit
    }
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && (msgs[i].result !== undefined || msgs[i].error !== undefined)) return msgs[i]
    }
    return null
  }

  /** 裸 POST（一次请求-响应），404/400 视为会话失效 */
  const rawRpc = async (method, params, signal, isNotification = false) => {
    const id = isNotification ? undefined : nextId++
    const body = JSON.stringify({ jsonrpc: '2.0', method, ...(id !== undefined ? { id } : {}), ...(params ? { params } : {}) })
    const res = await httpPost(url, { headers: headersOf(), body, signal })
    const sid = res.headers['mcp-session-id']
    if (sid) sessionId = sid
    if (res.status === 404 || res.status === 400) {
      const err = new Error(`mcp ${method} -> HTTP ${res.status}`)
      err.sessionLost = true
      throw err
    }
    if (!res.ok) throw new Error(`mcp ${method} -> HTTP ${res.status}`)
    const msg = isNotification ? null : await parseBody(res.text, id)
    if (msg && msg.error) throw new McpToolError(`MCP 错误：${msg.error.message || JSON.stringify(msg.error)}`, { code: String(msg.error.code || '') })
    return msg ? msg.result : null
  }

  /** 握手（幂等）：initialize + notifications/initialized */
  const ensureSession = async (signal) => {
    sessionId = null
    await rawRpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'deskpet-whale', version: '0.1.0' },
    }, signal)
    try { await rawRpc('notifications/initialized', undefined, signal, true) } catch { /* 通知没有响应也行 */ }
    log('mcp 会话就绪')
  }

  return {
    /** 调一个工具。返回 {text, images, raw}。主人占用时抛 busyUser 错误。 */
    async call(name, args = {}, { signal, timeoutMs = 120000 } = {}) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (!sessionId) await ensureSession(signal)
          // 超时与中断合成一个信号
          const timeout = AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined
          const merged = combineSignals(signal, timeout)
          const result = await rawRpc('tools/call', { name, arguments: args }, merged)
          const content = Array.isArray(result?.content) ? result.content : []
          const text = content.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n').trim()
          const images = content.filter((b) => b && b.type === 'image')
          if (result && result.isError) {
            // 工具层报错：先看是不是"主人正按住输入"（USER_CONTROL/PHYSICAL_INPUT_HELD）
            let code = '', busy = false, status = null
            try {
              const j = JSON.parse(text)
              if (j && (j.code === 'USER_CONTROL' || j.code === 'PHYSICAL_INPUT_HELD')) { busy = true; status = j.status || null }
              else if (j && j.code) code = String(j.code)
            } catch {
              if (/USER_CONTROL|PHYSICAL_INPUT_HELD/.test(text)) busy = true
            }
            throw new McpToolError(text || '工具执行失败', { code, busyUser: busy, status })
          }
          return { text, images, raw: result }
        } catch (e) {
          if (e && e.name === 'AbortError') throw e
          if (e instanceof McpToolError) throw e
          // 会话失效 ⇒ 重握手再来一次；第二次还炸就真炸
          if (e && e.sessionLost && attempt === 0) { sessionId = null; continue }
          throw new McpToolError(String(e?.message || e), {})
        }
      }
    },
  }
}

function combineSignals(a, b) {
  if (!a) return b
  if (!b) return a
  /* 🔴 2026-10-31 真机抓到的死等：调用时 a 已经 aborted（比如刚 interrupt 完
   *  的重试）——再 addEventListener('abort') **不会再触发**，合并信号永远不中止，
   *  busy 等待循环就永远看不到中断，协程不展开、收场动画永远不来。 */
  if (a.aborted) return a
  if (b.aborted) return b
  const ac = new AbortController()
  const on = () => ac.abort()
  a.addEventListener('abort', on, { once: true })
  b.addEventListener('abort', on, { once: true })
  return ac.signal
}

/** 高危按键（会关窗口/关标签）：Shortcut 命中这些组合必须主人点头，规划器说了不算 */
export const DANGER_SHORTCUTS = /(alt\+f4)|(ctrl\+w)|(ctrl\+shift\+w)|(ctrl\+q)|(meta\+q)|(cmd\+q)/

/* ══════════════════════════════════════════════════════════════════════
    任务机
   ══════════════════════════════════════════════════════════════════════ */

/**
 * @param {object} deps
 *   log(msg), say(text)                     —— 日志 / 桌宠气泡+语音
 *   llm + routeOf()                         —— askModel 的两个依赖（可都没有→只剩本地直连）
 *   toolService                             —— 桌面工具服务（agent-desktop；旧 mcp 只留给离线测试）
 *   maxSteps, stepTimeoutMs, busyRetryMs    —— 配置
 *   petAnchor() -> {x,y}                    —— 鲸鱼"家"的位置（CSS px）
 *   onWhaleChange()                         —— 鲸鱼显隐变化时回调（写状态文件用）
 */
export function createTaskManager(deps) {
  const {
    log = () => { }, say = () => { },
    llm = null, routeOf = () => null,
    mcp = { url: 'http://127.0.0.1:8943/mcp', token: '' },
    toolService = null,
    toolSvc = null,
    maxSteps = 10, stepTimeoutMs = 120000, busyRetryMs = 6000, busyMaxWaitMs = 300000,
    petAnchor = () => ({ x: 0, y: 0 }),
    /* ⭐ 小小鱼（2026-10-31）：
     *  mcpSvc     —— 工具服务管家：任务开工/工具调用前确保服务真的可用（探活+拉起+恢复）
     *  minnowIdle —— 面板「小小鱼」开关：开=没任务时也在桌宠身边绕圈；关=平时隐身。
     *                只影响**展示**；布置任务时小小鱼一定出现（开关关也一样）。 */
    mcpSvc = null,
    minnowIdle = () => false,
    /* ⭐ v0.5.23 小小鱼与真实操作联动：input 工具带 loc 时，先等小小鱼真的
     *  游到目标附近，再执行真实点击/输入——她的"身体碰撞"与真实鼠标操作
     *  同位置、同时刻。index.js 注入（盯鲸鱼页面实时位置，上限 2s 超时放行
     *  ——动画绝不拖死任务）。null = 跳过等待（离线测试用）。 */
    waitWhaleArrive = null,
    /* 任务收场节奏：结果气泡停留 settleDelayMs 后回桌宠身边交差，再 idleBackMs 落回待命 */
    settleDelayMs = 6000,
    idleBackMs = 900,
    onWhaleChange = () => { },
    /* ⭐ 2026-11-01 第一阶段：图片入口（DSH 的附件服务）。
     *   截图必须经 attachments.saveImage() 落盘换来 ref 才能喂给模型；
     *   拿不到就说"看不了图"，绝不假装看见了画面。 */
    attachments = null,
    fetchImpl = globalThis.fetch,
  } = deps
  /* 生产：agent-desktop（toolService）；离线测试仍可注入假 mcp。 */
  const client = toolService || createMcpClient({ url: mcp.url, token: mcp.token, fetchImpl, log })
  const svc = toolService || toolSvc || mcpSvc

  /* llm 允许传**函数**（每次任务/每轮现取）—— 模型路由会变，别在启动时定死。
   * 🔴 2026-10-30 运行时实测抓到：index.js 接线时没传 llm/routeOf ⇒
   *    任务机永远"没有可用模型"。现在两端都改成现取。 */
  const llmGet = () => (typeof llm === 'function' ? llm() : llm)

  const S = {
    enabled: true,
    state: 'idle',          // idle|planning|running|waiting|confirm|interrupted|done|failed
    goal: '',
    steps: [],              // [{tool, args, ok, brief, at}]
    step: 0, total: 0,
    whale: { on: false, mode: 'home', x: 0, y: 0, text: '', step: 0, total: 0 },
    pendingConfirm: null,   // {question, action}
    abort: null,            // AbortController
    interruptedAt: 0,
    /* ⭐ 2026-11-11 B1：收尾时刻（done/failed/interrupted）。
     *   页面用它决定「搞定啦」这类结果气泡还能留几秒 —— 任务一结束 whale 会游回身边，
     *   只靠 whale.on 的话结果文案根本来不及看。 */
    endedAt: 0,
    lastError: '',
    summary: '',
    runSeq: 0,              // 每次开新任务 +1，旧循环用它自杀
    /* ⭐ 2026-11-01 第一阶段：视觉 + 验证的运行态
     *   vision      —— 本轮规划器到底有没有收到截图（给模型看，也给主人看）
     *   lastImage   —— 最近一张截图（ref 给模型用；at 用来判断"动作后有没有真的看过"）
     *   lastState   —— 最近一次解析好的界面状态（做"操作前 vs 操作后"对比）
     *   lastVerified—— 最近一次**机器核对通过**的操作（done 的硬闸）
     *   lastActionAt/lastFailAt —— 时序判断用 */
    vision: { hasImage: false, routeOk: false, reason: '', at: 0, checked: false },
    lastImage: null,        // { ref, at, tool, bytes }
    lastState: null,        // { snap, at }
    lastVerified: null,     // { at, tool, kind, detail }
    lastActionAt: 0,
    lastFailAt: 0,
    visionWarned: false,
    actionKey: '',
    actionRepeat: 0,
  }

  /* ⭐ 2026-11-11 B1：任务状态切换的唯一入口。
   *   收尾（done/failed/interrupted）统一打 endedAt —— 页面靠它给结果气泡定寿命。 */
  const TERMINAL_STATES = new Set(['done', 'failed', 'interrupted'])
  const setTaskState = (s) => {
    S.state = s
    if (TERMINAL_STATES.has(s)) S.endedAt = Date.now()
  }

  const setWhale = (patch) => {
    const prevOn = S.whale.on
    Object.assign(S.whale, patch)
    if (S.whale.on !== prevOn) onWhaleChange()
  }
  const whaleText = (t) => setWhale({ text: String(t || '').slice(0, 30) })

  /* ══════════ ⭐ 2026-11-01 第一阶段：截图 → 模型 / 操作后核对 ══════════
   *  ① saveFrame：把 windows-mcp 返回的 base64 图落成 DSH 附件（模型唯一合法入口）
   *  ② snapState：读一次 Snapshot 并解析成结构化状态（焦点窗口/焦点元素/窗口清单）
   *  ③ ensureBeforeState：动作前尽量拿一份"操作前状态"（优先复用刚读过的，省一次调用）
   *  ④ verifyStep：动作后对比状态，下"已核对 / 核对失败 / 无法确认"的结论
   *  🔴 这些都是**内部核对**，不占步数、不写进步骤列表。 */
  const attOf = () => {
    try {
      const a = typeof attachments === 'function' ? attachments() : attachments
      return a && typeof a.saveImage === 'function' ? a : null
    } catch { return null }
  }

  const saveFrame = async (imgBlock, tool) => {
    try {
      if (!imgBlock || !imgBlock.data) return { ok: false, err: '截图块里没有数据' }
      const att = attOf()
      if (!att) return { ok: false, err: 'DSH 附件服务没接上（图片存不进去，模型看不到画面）' }
      const mediaType = String(imgBlock.mimeType || imgBlock.mime_type || 'image/png')
      const buf = Buffer.from(String(imgBlock.data), 'base64')
      if (!buf.length) return { ok: false, err: '截图解码后是空的' }
      const ext = mediaType.includes('jpeg') ? 'jpg' : 'png'
      const ref = await att.saveImage({ data: new Uint8Array(buf), mediaType, name: `task-${Date.now()}.${ext}` })
      S.lastImage = { ref, at: Date.now(), tool: String(tool || ''), bytes: buf.length }
      return { ok: true, ref, bytes: buf.length }
    } catch (e) {
      return { ok: false, err: String(e?.message || e) }
    }
  }

  /** 读一次界面状态（内部核对用；不推进步骤预算） */
  const snapState = async (signal, why = '核对') => {
    const r = await runTool('Snapshot', {}, signal)
    if (!r || !r.ok) return { ok: false, err: (r && r.brief) || 'Snapshot 失败' }
    const snap = parseSnapshot(r.text || r.brief || '')
    S.lastState = { snap, at: Date.now() }
    if (r.images && r.images.length) await saveFrame(r.images[0], 'Snapshot')
    log(`核对快照（${why}）：窗口「${String(snap.focusedWindow || '').slice(0, 40)}」元素 ${snap.elementCount} 个`)
    return { ok: true, snap }
  }

  /** 动作前状态：20 秒内读过就直接用，省一次调用 */
  const ensureBeforeState = async (signal) => {
    if (S.lastState && Date.now() - S.lastState.at < 20000) return S.lastState.snap
    const r = await snapState(signal, '动作前')
    return r.ok ? r.snap : null
  }

  /** 动作后核对：拿"操作后状态"，和"操作前状态"比 */
  const verifyStep = async (tool, args, before, signal) => {    const afterR = await snapState(signal, '动作后')
    const after = afterR.ok ? afterR.snap : null
    const v = verifyAction(tool, args, before, after)
    if (v.status === 'ok') {
      S.lastVerified = { at: Date.now(), tool, kind: v.kind, detail: v.detail }
    } else if (v.status === 'fail') {
      S.lastFailAt = Date.now()
      S.lastVerified = null
    }
    log(`核对 ${tool}：${v.status} ${v.kind} — ${v.detail}`)
    return v
  }

  /** ⭐ 2026-11-01 真机发现：windows-mcp 的 UI 树**只爬前台窗口**（其余只列名字）。
   *   目标软件刚启动时往往不是前台 ⇒ 树里根本没有它的按钮（计算器开了 4 个，
   *   树里一个按钮都没有）。所以开完软件要确认它真的到前台了，没到就用
   *   App(mode=switch) 切过去，再重新快照。 */
  const focusTargetApp = async (name, signal) => {
    const nm = String(name || '').trim()
    if (!nm) return false
    const snap = S.lastState && S.lastState.snap
    if (!snap) return false
    if (appMatches(nm, [snap.focusedWindow])) return true          // 已经是前台
    const names = [snap.focusedWindow, ...(snap.windows || []).map((w) => w.name)]
    if (!appMatches(nm, names)) return false                        // 窗口压根不在
    log(`目标不在前台，切过去：${nm}`)
    await runTool('App', { mode: 'switch', name: nm }, signal)
    await sleep(600, signal)
    await snapState(signal, '切前台后')
    return true
  }

  /* ── 状态查询（API / 页面轮询用）── */
  const state = () => ({
    enabled: S.enabled, state: S.state, goal: S.goal,
    /* ⚠️ full（观察原文）只在提示里用，不往外吐 —— 否则 /pet/task/state 每次几十 KB */
    steps: S.steps.slice(-8).map((s) => ({
      tool: s.tool, args: s.args, ok: s.ok, brief: s.brief, at: s.at,
      images: s.images, verify: s.verify,
    })),
    step: S.step, total: S.total, interruptedAt: S.interruptedAt,
    lastError: S.lastError, summary: S.summary,
    /* ⭐ 2026-11-11 B1：结果气泡的寿命起点 */
    endedAt: S.endedAt,
    pendingConfirm: S.pendingConfirm ? S.pendingConfirm.question : null,
    canResume: S.state === 'interrupted' && S.steps.length > 0,
    /* ⭐ 2026-11-01：把"模型这轮到底有没有看到图 / 最近一次核对结论"暴露出来，
     *   面板和排障能直接看见，不用猜。 */
    vision: { hasImage: Boolean(S.vision.hasImage), routeOk: Boolean(S.vision.routeOk), reason: S.vision.reason || '' },
    lastVerify: S.lastVerified ? { at: S.lastVerified.at, tool: S.lastVerified.tool, kind: S.lastVerified.kind, detail: S.lastVerified.detail } : null,
  })
  const whaleState = () => {
    const anchor = petAnchor() || {}
    if (S.whale.on) {
      const w = { ...S.whale }
      if (!w.x && !w.y) { w.x = anchor.x || 0; w.y = anchor.y || 0 }
      return { ...w }
    }
    /* ⭐ 小小鱼待命（2026-10-31）：开关开着 ⇒ 没任务时也在桌宠身边绕圈。
     *  只改给页面/状态文件的**展示值**；任务机内部 S.whale 保持 off，
     *  不会凭空多出 onWhaleChange 写盘。 */
    if (minnowIdle()) return { on: true, mode: 'home', x: 0, y: 0, text: '', step: 0, total: 0 }
    return { ...S.whale }
  }

  /* ── 中断（第一验收项）：同步、立即、彻底 ──
   * ① 在途 fetch 被 abort ② 循环每一拍查 runSeq/aborted，队列里没跑的步骤直接丢弃
   * ③ state=interrupted 之后，任何 start 都要主人显式"继续"才恢复。
   * 🔴 按住的鼠标/键盘安全释放：当前工具集（Click/Type/Scroll/Shortcut/Move）
   *  全是**原子操作**，没有"按住不放"型工具 ⇒ 中断时不存在悬着的按键。
   *  ⚠️ 将来若加入 hold 型工具（拖拽按住/长按），必须在这里补一次强制释放
   *  调用（windows-mcp 侧），不许让主人的鼠标卡在按住状态。 */
  const interrupt = (reason = '主人双击了桌宠') => {
    if (S.state === 'idle' || S.state === 'done' || S.state === 'failed') return false
    S.interruptedAt = Date.now()
    S.lastError = String(reason)
    if (S.abort) { try { S.abort.abort() } catch { } }
    setTaskState('interrupted')
    // 🔴 在 confirm 上挂着的规划协程也必须放出来，否则 promise 永远悬着
    if (confirmResolver) {
      const r = confirmResolver
      confirmResolver = null
      S.pendingConfirm = null
      r(false)
    }
    setWhale({ mode: 'interrupted', text: '停！' })
    log(`任务已中断：${reason}（已完成 ${S.steps.length} 步，进度已存）`)
    say('好呀，停下了～进度我存着呢')
    return true
  }

  /* ── 等主人确认 / 恢复 ── */
  let confirmResolver = null
  const confirm = (approve) => {
    if (S.state !== 'confirm' || !confirmResolver) return false
    const r = confirmResolver
    confirmResolver = null
    S.pendingConfirm = null
    r(Boolean(approve))
    return true
  }

  /* ── 规划器一轮 ── */
  const TOOL_CATALOG = Object.entries(TASK_TOOLS)
    .map(([n, t]) => `- ${n}（${t.kind}）：${t.desc}`).join('\n')

  const plannerSystem = [
    '你是桌面上的蓝色鲸鱼助理，负责替主人在 Windows 电脑上完成小任务。',
    '你每轮只能输出【一行严格 JSON】，不许有别的文字、不许用代码块围栏。三种形状：',
    '{"think":"一句话判断","action":{"tool":"工具名","args":{...}}}',
    '{"done":true,"summary":"给主人看的结果","evidence":"你从工具返回里看到的具体证据"}',
    '{"ask":"需要主人确认的问题"}',
    '规则：',
    '1. 你的眼睛是 Snapshot（UI 树文本）+ 截图。行动前先 Snapshot 找元素坐标，不许凭空猜坐标。',
    '1a. 🔴 坐标**一律从 UI 树抄**：每个元素前面就是 (x,y)（物理像素）。截图是缩小过的（0.6 倍），',
    '    **不许从截图里估坐标**（真机踩过：照着截图估，点到了屏幕左上角）。截图只用来看"画面对不对"。',
    '1b. Click/Type/Move/Scroll 的 args 一律带 loc:[x,y]（Snapshot 里元素的真实坐标）——小小鱼要先游到位才能替你操作；元素实在没坐标才允许只给 label。',
    '1c. 🔴 不许用 label：label 是 Snapshot 列表里的**序号**，我方每步都会重新快照核对，序号会错位（真机踩过：label 7 out of range）。一律用 loc。',
    '2. 每次行动后你会收到真实返回；证据不足就再观察，绝不假装成功。',
    '3. 遇到删除文件、发送消息、发布、付款下单、安装软件、改系统设置 —— 一律 {"ask":"…"}，不许直接做。',
    '4. 主人占用电脑时工具会返回 USER_CONTROL，那不是故障，稍后会自动重试，你不用改计划。',
    '5. 步数预算有限：直奔目标，别绕圈；确认做完（证据在手）就 done。',
    '6. 🔴 已经观察/截图到的信息**不重复拿** —— 目标是"看看+截屏"这类任务，做过一次就 done，原地打转算失败。',
    '7. 🔴 开软件（浏览器/记事本/任意程序）一律用 App 工具（mode=launch，name=开始菜单名，如 Edge）；不要去点任务栏图标。',
    '8. 🔴 WaitFor "active_window" 在主人占用电脑时可能一直不成立——最多试一次，失败就直接 Snapshot 找元素坐标继续操作，不许反复等。',
    /* ⭐ 2026-11-01 第一阶段（主人令）：真实核对 + 不许假装看见 */
    '9. 🔴 每一步执行完，系统会给你一条【核对】结论：已核对 / 核对失败 / 无法确认。',
    '   · 核对失败 ⇒ 这一步没成，必须换方法或换目标，**不许**接着做下一步、更不许 done。',
    '   · 无法确认 ⇒ 说明界面状态读不出来；你可以再 Snapshot 或截图自己看，但**不许把它当成成功**。',
    '10. 🔴 看画面：本轮如果附了截图，你可以（也应该）先描述关键区域再动作；',
    '    本轮如果**没有**附图，你就不许说"我看到/画面显示"——只能依据界面文字。',
    '11. 🔴 done 必须带证据：要么最近一步是"已核对"，要么你在**动作之后**截过图并据此确认。',
    '    没有证据的 done 会被打回；再拿不出来就算失败（绝不假装完成）。',
    '可用工具：',
    TOOL_CATALOG,
  ].join('\n')

  const turnPrompt = () => {
    // 🔴 只带最近 3 步、brief 截 90 字 —— 2026-10-30 实测：步骤历史一长，
    //    模型路由就开始空回复/吐非 JSON。短提示是实打实的稳定性手段。
    const recent = S.steps.slice(-3)
    const done = recent.map((s, i) => {
      const n = S.steps.length - recent.length + i + 1
      const vb = s.verify ? `｜核对：${s.verify.status === 'ok' ? '已核对' : s.verify.status === 'fail' ? '核对失败' : s.verify.status === 'unknown' ? '无法确认' : '—'}（${String(s.verify.detail || '').slice(0, 40)}）` : ''
      return `${n}. ${s.tool} ${JSON.stringify(s.args).slice(0, 80)} → ${s.ok ? 'OK' : '失败'}: ${s.brief.slice(0, 90)}${vb}`
    }).join('\n') || '（还没有执行任何步骤）'
    const visionLine = S.vision.hasImage
      ? '本轮截图：有（附图，你可以真的看见画面）'
      : (S.vision.routeOk
        ? '本轮截图：没有 —— 你这一轮看不见画面，不许声称"我看到/画面显示"'
        : `本轮截图：不可用（${S.vision.reason || '模型不吃图'}）—— 绝对不许声称看到了画面`)
    /* 🔴🔴 2026-11-01 第一阶段真机抓到的**致命问题**：
     *   以前步骤记录只留 brief（400 字截断），提示里又只给 90 字 ⇒
     *   **模型从来没看见过 Snapshot 的界面树**（按钮坐标全在里面），
     *   于是它只能反复 Snapshot，永远点不到东西（计算器任务实测：连拍 3 次就被打回）。
     *   ⇒ 现在把"最近一次观察"的**原文**整段给模型（截 8000 字，约 2-3k token）。 */
    let obsBlock = ''
    for (let i = S.steps.length - 1; i >= 0; i--) {
      const s = S.steps[i]
      if (!s || !s.full) continue
      if (!['Snapshot', 'Screenshot', 'DisplayInventory', 'ControlStatus'].includes(s.tool)) continue
      obsBlock = `最新界面（${s.tool} 原文，坐标就在元素前面）：\n` + String(s.full).slice(0, 8000)
      break
    }
    return [
      `任务：${S.goal}`,
      `预算：最多 ${maxSteps} 步，已用 ${S.steps.length} 步${S.steps.length > 3 ? '（只显示最近 3 步）' : ''}。`,
      visionLine,
      `已执行的步骤与真实结果：\n${done}`,
      obsBlock,
      S.lastError ? `上一步错误：${S.lastError}` : '',
      '输出下一轮 JSON（一行）：',
    ].filter(Boolean).join('\n')
  }

  const parsePlannerJson = (raw) => {
    let t = String(raw || '').trim()
    t = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    const a = t.indexOf('{')
    const b = t.lastIndexOf('}')
    if (a < 0 || b <= a) return null
    try { return JSON.parse(t.slice(a, b + 1)) } catch { return null }
  }

  /** 一轮规划（askModel 复用 pet-brain 的实现，带 source 修复） */
  const planOnce = async (signal) => {
    const { askModel } = await import('./pet-brain.mjs')
    const route = routeOf()
    const L = llmGet()
    if (!L || !route) throw new Error('没有可用模型（llm 服务未接）')

    /* ⭐ 2026-11-01 第一阶段：先确认"这个模型到底吃不吃图"。
     *   🔴 必须自己查：DSH 的 llm 层遇到不吃图的模型**不报错**，而是把图
     *      换成一行占位文本继续发 ⇒ 不查就会变成"假装看见了画面"。
     *   每个任务只查一次（模型路由不会中途变）。 */
    if (!S.vision.checked) {
      S.vision.checked = true
      try {
        const info = await L.resolveModelInfo(route.provider, route.model)
        const mods = info && info.inputModalities
        S.vision.routeOk = Array.isArray(mods) && mods.includes('image')
        S.vision.reason = S.vision.routeOk ? '' : `当前模型 ${route.model} 不接受图片输入`
      } catch (e) {
        S.vision.routeOk = false
        S.vision.reason = '查不到模型能力：' + String(e?.message || e)
      }
      if (!S.vision.routeOk && !S.visionWarned) {
        S.visionWarned = true
        log('视觉不可用：' + S.vision.reason)
        say('当前模型看不了图，小鱼只能靠界面文字干活…')
      }
    }

    /* 只有"模型吃图 + 手上有一张不太旧的截图"才附图（省 token，也避免拿旧画面当现场） */
    const freshImg = S.lastImage && Date.now() - S.lastImage.at < 120000
    const refs = (S.vision.routeOk && freshImg) ? [S.lastImage.ref] : []
    S.vision.hasImage = refs.length > 0
    S.vision.at = Date.now()

    const r0 = await askModel({
      llm: L, route, text: turnPrompt(), history: [],
      system: plannerSystem, maxTokens: 4000, signal, imageRefs: refs,
    })
    // 🔴 空回复的规律（2026-10-30 运行时实测）：不是 15ms 的偶发抖动，而是
    //    **账号并发冲突** —— 桌宠的流式请求撞上 harness 主 agent 正在生成的回合，
    //    冲突窗口能持续几十秒。⇒ 用递增退避（3/6/10/15s，共 ~34s）而不是 800ms 干等。
    // 🔴 2026-10-31 二次真凶（diag 实测）：reasoning 模型把 maxTokens 全花在
    //    思考链上（reasoning-delta 399 个、finishKind=max-tokens、正文 0 字）
    //    ⇒ 表现就是"空回复"。步骤历史一长思考越长，400 必炸 ⇒ 提到 4000。
    let r = r0
    const EMPTY_BACKOFF = [3000, 6000, 10000, 15000]
    for (let tries = 0; r && r.empty && tries < EMPTY_BACKOFF.length && !signal.aborted; tries++) {
      // 🔬 空回复观测：诊断"账号忙还是请求内容毒"全靠这条
      log(`规划空回复 #${tries + 1} route=${route.provider}/${route.model} diag=${r.diag || '-'}`)
      await sleep(EMPTY_BACKOFF[tries], signal)
      if (signal.aborted) break
      r = await askModel({
        llm: L, route, text: turnPrompt(), history: [],
        system: plannerSystem, maxTokens: 4000, signal, imageRefs: refs,
      })
    }
    if (!r || !r.say || r.empty) throw new Error('模型吐了空回复（退避重试 ' + EMPTY_BACKOFF.length + ' 次仍空）[' + (route.provider + '/' + route.model) + ' ' + (r && r.diag ? r.diag : 'diag-无') + ']')
    let j = parsePlannerJson(r.say)
    if (!j) {
      // 修复轮：把刚才的原始输出喂回去让它自己改 —— 比干巴巴重问成功率高
      const r2 = await askModel({
        llm: L, route,
        text: turnPrompt() + '\n你上一轮的输出是：\n' + String(r.say).slice(0, 300)
          + '\n这不是合法的一行 JSON。把它改成符合上面格式的【一行 JSON】重新输出，不许有别的文字。',
        history: [], system: plannerSystem, maxTokens: 4000, signal, imageRefs: refs,
      })
      j = r2 && r2.say ? parsePlannerJson(r2.say) : null
    }
    if (!j) {
      // 🔴 原始输出必须留痕（诊断"模型到底回了什么"全靠这条）
      log('规划器两次解析失败，原始输出：' + String(r.say).slice(0, 240))
      throw new Error('规划器两次都没给出合法 JSON')
    }
    return j
  }

  /** 执行单个工具（带主人占用重试）。返回 {ok, brief} */
  const runTool = async (tool, args, signal) => {
    const t0 = Date.now()
    let waited = 0
    let connFixed = false   // 断线自救只试一次，不无限重试
    for (;;) {
      /* 🔴 中断闸（2026-10-31）：busy 等待循环每一拍都先看一眼有没有被中断，
       *  不依赖 abort 事件——事件可能因为"已中止后注册"而永远不再响。 */
      if (signal && signal.aborted) {
        const e = new Error('aborted')
        e.name = 'AbortError'
        throw e
      }
      try {
        const r = await client.call(tool, args, { signal, timeoutMs: stepTimeoutMs })
        const brief = (r.text || '(无文字返回)').slice(0, 400)
        log(`工具 ${tool} OK（${Date.now() - t0}ms）`)
        /* ⭐ 2026-11-01：工具带回来的图**当场落盘**（以前只记张数就扔了）。
         *   落盘失败也要留痕——"模型看不到画面"必须是显式状态，不能悄悄降级。 */
        if (r.images && r.images.length) {
          const saved = await saveFrame(r.images[0], tool)
          if (!saved.ok) log(`截图没进附件库（${tool}）：${saved.err}`)
        }
        /* 2026-11-05 审计：等主人空闲后这步成功了 —— 状态别停在 'waiting'，
         *   不然面板上一直显示"等你确认/等待"，到下一轮才自愈。 */
        if (S.state === 'waiting') S.state = 'running'
        return { ok: true, brief, images: r.images, text: r.text || '' }
      } catch (e) {
        if (e && e.name === 'AbortError') throw e
        if (e instanceof McpToolError && e.busyUser) {
          // 主人在用电脑：等一等再重试，小小鱼进入"等待"状态
          if (waited === 0) {
            setWhale({ mode: 'wait', text: '主人在忙，小小鱼等会儿…' })
            S.state = 'waiting'
            log('桌面被主人占用，进入等待')
          }
          if (waited >= busyMaxWaitMs) {
            return { ok: false, brief: `等待主人空闲超过 ${Math.round(busyMaxWaitMs / 1000)} 秒，放弃这一步` }
          }
          await sleep(busyRetryMs, signal)
          waited += busyRetryMs
          continue
        }
        /* ⭐ 连接层炸了（服务没跑/被杀）⇒ 找服务管家救一次，救回来就重试这一步；
         *  救不回来就如实报失败——不无限重试，也不假装这步成了。 */
        if (svc && !connFixed && /ECONNREFUSED|ECONNRESET|socket hang up|fetch failed|连接被拒|agent-desktop|进程退出|没在跑/i.test(String(e?.message || e))) {
          connFixed = true
          setWhale({ text: '工具断了，小小鱼去修…' })
          log('工具调用连接失败（' + String(e?.message || e).slice(0, 80) + '）——尝试恢复服务')
          let rec = null
          try { rec = await svc.ensureStarted('call-failed') } catch (e2) { rec = { ok: false, err: String(e2?.message || e2) } }
          if (rec && rec.ok) { log('工具服务已恢复，重试这一步'); continue }
          return { ok: false, brief: '工具服务恢复失败：' + String((rec && rec.err) || '').slice(0, 300) }
        }
        return { ok: false, brief: String(e?.message || e).slice(0, 400) }
      }
    }
  }

  const sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', onA); resolve() }, ms)
    const onA = () => { clearTimeout(t); resolve() }
    if (signal) signal.addEventListener('abort', onA, { once: true })
  })

  /* ════════════════ 工具服务闸 + 收场（2026-10-31）══════════════════
   *  主人要求：① 服务没就绪不许假装能操作电脑——准备阶段可以挂"备工具"，
   *  但绝不提前说"在执行"，等不来就如实失败；② 任务结束小小鱼回桌宠身边。 */

  /** 确保工具服务真的可用。返回 {ok, err}。没接管家（svc=null）视为跳过闸。 */
  const ensureSvcReady = async (why) => {
    if (!svc) return { ok: true }
    let s0 = null
    try { s0 = svc.state?.() } catch { }
    if (!s0 || !s0.phase || s0.phase === 'ready') return { ok: true }
    setWhale({ text: '小小鱼在备工具…' })
    log(`等待桌面工具服务就绪（当前 ${s0.phase}${s0.lastError ? '，上次错误：' + s0.lastError : ''}；${why}）`)
    let r = null
    try { r = await svc.ensureStarted('task') } catch (e) { r = { ok: false, err: String(e?.message || e) } }
    if (r && r.ok) { log('工具服务就绪'); return { ok: true } }
    return { ok: false, err: String((r && r.err) || (s0 && s0.lastError) || '原因未知') }
  }

  /* 收场：结果气泡读完 → 回桌宠身边"交差"。
   * 「小小鱼」开 = 眨眼隐身再回来，落回待命绕游；关 = 消失且保持隐藏。 */
  const settleToIdle = (seq) => {
    if (seq !== S.runSeq) return
    if (!['done', 'failed', 'interrupted'].includes(S.state)) return
    /* ⭐ v0.5.23 开关关：先游回桌宠身边（home 模式游向锚点），到位再消失——
     *  原来直接 on:false 瞬隐，主人要的"游回身边然后消失"那段被吞了。 */
    if (!minnowIdle()) {
      setWhale({ on: true, mode: 'home', x: 0, y: 0, text: '' })
      setTimeout(() => {
        if (seq !== S.runSeq) return
        if (['planning', 'running', 'waiting', 'confirm'].includes(S.state)) return
        setWhale({ on: false, mode: 'home', text: '' })
      }, idleBackMs + 1800)
      return
    }
    setWhale({ on: false, mode: 'home', text: '' })
    /* 眨眼隐身后的"待命绕游"显示由 whaleState 的 minnowIdle 分支驱动——
     *  内部 S.whale.on 保持 false。🔴 v0.5.23 教训：原来这里会 setWhale({on:true})
     *  把内部状态置回 true ⇒ 主人随后关掉「小小鱼」开关时，whaleState 被
     *  S.whale.on 短路，隐藏分支永远走不到 ⇒ 关了按钮她还在（实测）。 */
  }

  /* ── 任务主循环 ── */
  const run = async (seq, goal, resumeFrom = []) => {
    S.goal = goal
    S.steps = resumeFrom.slice()
    S.lastError = ''
    S.summary = ''
    S.state = 'planning'
    S.endedAt = 0
    S.total = maxSteps
    /* ⭐ 2026-11-01：每次开新任务，把"上一轮的截图/状态/核对"清干净——
     *   绝不允许拿上一个任务的旧截图当这一轮的现场。 */
    S.lastImage = null
    S.lastState = null
    S.lastVerified = null
    S.lastActionAt = 0
    S.lastFailAt = 0
    S.doneBlocked = 0
    S.failKey = ''
    S.failCount = 0
    S.actionKey = ''
    S.actionRepeat = 0
    S.vision.hasImage = false
    S.vision.at = 0
    /* ⭐ 2026-11-05 审计修复：视觉能力检查要**每个任务重查一次**。
     *   原来整个插件生命周期只查一次 —— 主人把文字模型换成视觉模型 ⇒ 永远不附图；
     *   反向换 ⇒ routeOk 残留 true 继续塞图，正好触发 llm 层"静默换占位文本"＝假装看见。 */
    S.vision.checked = false
    const anchor = petAnchor()
    /* ⭐ 小小鱼（2026-10-31）：接到任务先脱离桌宠，游到屏幕中央区随机徘徊，
     *  挂「小小鱼思考中……」。规划在后台照常跑——动画只跟着真状态走，
     *  简单任务不会因为这个动画多等一毫秒。 */
    setWhale({ on: true, mode: 'ponder', x: 0, y: 0, text: '小小鱼思考中……', step: S.steps.length, total: maxSteps })
    const ac = new AbortController()
    S.abort = ac
    const signal = ac.signal
    const tStart = Date.now()

    try {
      /* ⭐ 工具服务闸：没就绪先等管家拉起；等不来就如实失败——绝不假装能操作电脑 */
      const svc = await ensureSvcReady('任务开工')
      if (!svc.ok) throw new Error('桌面工具服务没起来：' + svc.err)
      /* ⚡ 快路径先行：匹配高频剧本就不过 LLM（逐步规划 10 次模型思考 ≈ 2 分钟）；
       *  快路径拿不到证据 → 已做步骤留着，LLM 逐步接力（老路兜底）。 */
      const fast = fastScript(goal)
      if (fast) {
        S.state = 'running'
        log('快路径命中：' + JSON.stringify(fast))
        const tFast = Date.now()
        const fastOk = await runFastPath(fast, signal)
        if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
        /* ⭐ 2026-11-01：完成证据从"截断 400 字的 brief"换成**真实核对结果**——
         *   必须是快路径这一步之后产生的机器核对（App 看到窗口 / Type 读回文字）。 */
        const verifiedNow = S.lastVerified && S.lastVerified.at >= tFast
        const failedNow = S.lastFailAt >= tFast
        if (fastOk && verifiedNow && !failedNow) {
          S.summary = fast.type ? `已打开${fast.app}并输入"${fast.type}"` : `已打开${fast.app}`
          setTaskState('done')
          setWhale({ mode: 'done', text: '搞定！', step: S.step })
          say('任务完成：' + S.summary.slice(0, 80))
          log(`任务完成（快路径 ${Date.now() - tStart}ms，核对：${S.lastVerified.kind} — ${S.lastVerified.detail}）：${S.summary}`)
          return
        }
        S.lastError = fastOk
          ? '快路径执行完了但没拿到核对证据，请核实并接着完成'
          : '快路径某一步没成（核对没过），请接着完成'
        log('快路径未通过核对，转 LLM 逐步接力（已做 ' + S.steps.length + ' 步）：' + S.lastError)
      }
      while (S.steps.length < maxSteps) {
        if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return   // 被中断/被新任务取代
        // ① 规划
        let j
        try {
          j = await planOnce(signal)
        } catch (e) {
          if (signal.aborted || seq !== S.runSeq) return
          // 🔴 空回复大概率是并发冲突（主 agent 回合在流式生成）——整个回合再退避重试两次
          if (/空回复/.test(String(e?.message || e))) {
            let recovered = false
            for (let k = 0; k < 2 && !recovered && !signal.aborted && seq === S.runSeq; k++) {
              await sleep(15000, signal)
              if (signal.aborted || seq !== S.runSeq || S.state === 'interrupted') return
              try { j = await planOnce(signal); recovered = true } catch (e2) {
                if (!/空回复/.test(String(e2?.message || e2))) { S.lastError = ''; throw new Error('规划失败：' + String(e2?.message || e2)) }
              }
            }
            if (!recovered) throw new Error('规划失败：' + String(e?.message || e) + '——多半是模型账号忙，稍后再试')
          } else {
            throw new Error('规划失败：' + String(e?.message || e))
          }
        }
        if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
        // ② 完成 / 提问分支
        if (j.ask) {
          S.pendingConfirm = { question: String(j.ask).slice(0, 200), at: Date.now() }
          S.state = 'confirm'
          setWhale({ mode: 'wait', text: '等你点头…' })
          log(`任务需要确认：${S.pendingConfirm.question}`)
          say(`需要你确认：${S.pendingConfirm.question}，同意就回我"同意"`)
          const approved = await new Promise((resolve) => { confirmResolver = resolve })
          if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
          if (!approved) { S.summary = '主人在确认环节叫停了'; throw new Error('confirm-denied') }
          S.state = 'running'
          continue
        }
        if (j.done) {
          /* 🔴 2026-11-01 第一阶段（主人令）：done 不许靠模型自述。
           *   合格证据只有两种：
           *     ① 最近一步有**机器核对通过**（lastVerified 晚于最近一次动作）
           *     ② 动作**之后**真的截过图（模型看过现场，不是凭想象）
           *   最近一步核对失败 ⇒ 直接打回，绝不允许"失败之后说完成"。 */
          const ev = String(j.evidence || '').trim()
          const sinceAction = S.lastActionAt || 0
          const machineOk = Boolean(S.lastVerified && S.lastVerified.at >= sinceAction && sinceAction > 0)
          const visualOk = Boolean(S.lastImage && S.lastImage.at >= sinceAction && sinceAction > 0)
          const lastFail = Boolean(S.lastFailAt && S.lastFailAt >= sinceAction && sinceAction > 0)
          const blocked = Number(S.doneBlocked || 0)
          /* 纯观察类任务（"看看屏幕上有什么"）没有副作用动作可核对 ——
           *   只要真的观察过（Snapshot/Screenshot 成功）就算证据，别硬卡死。 */
          const hadInput = S.steps.some((s) => ['Click', 'Type', 'Shortcut', 'Scroll', 'App'].includes(s.tool))
          const observed = S.steps.some((s) => s.ok && ['Snapshot', 'Screenshot', 'DisplayInventory', 'ControlStatus'].includes(s.tool))
          const observeOnlyOk = !hadInput && observed
          if (lastFail) {
            S.doneBlocked = blocked + 1
            S.lastError = '最近这一步核对失败，不许说完成。换方法把这一步做对，或者如实说做不到。'
            S.steps.push({ tool: '(plan)', args: {}, ok: false, brief: '核对失败后声称完成，打回', at: Date.now() })
            if (blocked >= 1) throw new Error('核对失败后仍声称完成（两次），如实失败')
            continue
          }
          if (!machineOk && !visualOk && !observeOnlyOk) {
            S.doneBlocked = blocked + 1
            S.lastError = '主人要求：done 必须有机器证据（最近一步"已核对"）或动作之后的截图。请先核对。'
            S.steps.push({ tool: '(plan)', args: {}, ok: false, brief: '完成声明缺机器证据，打回', at: Date.now() })
            if (blocked >= 1) throw new Error('拿不到完成证据（两次），如实失败')
            continue
          }
          S.summary = String(j.summary || ev || '完成了').slice(0, 300)
          setTaskState('done')
          setWhale({ mode: 'done', text: '搞定！', step: S.steps.length })
          say('任务完成：' + S.summary.slice(0, 80))
          log(`任务完成（证据：${machineOk ? '机器核对 ' + (S.lastVerified && S.lastVerified.kind) : visualOk ? '动作后截图' : '观察结果'}）：${S.summary}`)
          return
        }
        // ③ 执行分支
        const act = j.action || {}
        const tool = String(act.tool || '')
        const meta = TASK_TOOLS[tool]
        if (!meta) {
          S.lastError = `不认识的工具「${tool}」，可用：${Object.keys(TASK_TOOLS).join('/')}`
          continue   // 不烧步数，让规划器自己改
        }
        const args = (act.args && typeof act.args === 'object') ? act.args : {}
        /* 🔴 2026-11-08 真事故兜底：Shortcut 只给一个修饰键（"alt"/"ctrl"）时，
         *   SendKeys 只会按下不松开 ⇒ 主人的 Alt 卡住、所有键变 Alt+xx、打不了字。
         *   ⇒ 只有修饰键的组合一律拒绝（必须有真正的目标键，如 alt+tab）。 */
        if (tool === 'Shortcut') {
          const combo = String(args.shortcut || '').toLowerCase().trim()
          const comboParts = combo.split('+').map((x) => x.trim()).filter(Boolean)
          const MOD_ONLY = new Set(['alt', 'ctrl', 'control', 'shift', 'win', 'meta', 'cmd', 'option', 'lalt', 'ralt'])
          if (!comboParts.length || comboParts.every((x) => MOD_ONLY.has(x))) {
            S.lastError = '按键组合不能只有修饰键（alt/ctrl/shift）—— 会给完整组合，例如 alt+tab'
            S.steps.push({ tool: '(plan)', args: {}, ok: false, brief: '只有修饰键的 Shortcut，打回', at: Date.now() })
            continue
          }
        }
        /* 🔴 2026-11-01 真机：模型给 label:7 ⇒ windows-mcp 报 "Label 7 out of range"。
         *   label 是 Snapshot 列表序号，而我们每步都会重新快照核对 ⇒ 序号必然错位。 */
        if ((tool === 'Click' || tool === 'Type') && !Array.isArray(args.loc) && args.label !== undefined && args.label !== null) {
          S.lastError = `不许用 label（序号会错位）。把 ${tool} 的 args 改成 {"loc":[x,y]}，坐标从 Snapshot 的元素行里抄。`
          S.steps.push({ tool: '(plan)', args: {}, ok: false, brief: '用了 label（序号不可靠），打回', at: Date.now() })
          continue
        }
        /* 🔴 2026-11-01 真机：连着 5 次 Snapshot 白烧预算。同一动作连做 3 次就提醒换方法。 */
        const actionKey = tool + '|' + JSON.stringify(args)
        if (S.actionKey === actionKey) S.actionRepeat = (S.actionRepeat || 0) + 1
        else { S.actionKey = actionKey; S.actionRepeat = 1 }
        if (S.actionRepeat >= 3) {
          S.lastError = `同一个动作已经连着做了 ${S.actionRepeat} 次，说明它没起作用。换方法：换坐标、换工具，或先截图看清再动。`
          S.steps.push({ tool: '(plan)', args: {}, ok: false, brief: '同一动作重复 3 次，打回', at: Date.now() })
          S.actionRepeat = 0
          continue
        }
        /* 🔴 2026-11-01：没观察就动鼠标键盘 = 瞎点。先截图/看界面文字再动手。 */
        if (meta.kind === 'input'
          && !S.steps.some((s) => s.tool === 'Screenshot' || s.tool === 'Snapshot' || s.tool === 'DisplayInventory' || s.tool === 'ControlStatus')) {
          S.lastError = '还没看过界面就动手 = 瞎点。先 Screenshot（看图）或 Snapshot（看界面文字），再决定点哪里。'
          S.steps.push({ tool: '(plan)', args: {}, ok: false, brief: '未观察就操作，打回', at: Date.now() })
          continue
        }
        /* 🔴 危险按键硬闸（2026-10-30）：这些组合会关窗口/关标签 ——
         *   属于主人定的高影响操作，规划器"忘了 ask"也不行，这里强制停下等点头。 */
        if (tool === 'Shortcut' && DANGER_SHORTCUTS.test(String(args.shortcut || '').toLowerCase())) {
          S.pendingConfirm = { question: `要发送高危按键「${args.shortcut}」（会关窗口/关标签），同意吗？`, at: Date.now() }
          S.state = 'confirm'
          setWhale({ mode: 'wait', text: '等你点头…' })
          log('高危按键需要确认：' + args.shortcut)
          const approved = await new Promise((resolve) => { confirmResolver = resolve })
          if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
          if (!approved) { S.summary = '主人在确认环节叫停了（高危按键被拒）'; throw new Error('confirm-denied') }
          S.state = 'running'
        }
        // 鲸鱼动画与真实执行联动：观察=原地想；输入=**先游到目标点、到位再真操作**
        if (meta.kind === 'input' && Array.isArray(args.loc)) {
          const tx = Number(args.loc[0]) || 0
          const ty = Number(args.loc[1]) || 0
          setWhale({ mode: 'goto', x: tx, y: ty, text: whaleGoText(tool) })
          /* ⭐ v0.5.23 核心：等小小鱼真的游到目标附近，再发真实点击/输入——
           *  她的"身体碰撞"与真实鼠标操作发生在同一位置、同一时刻（主人定的
           *  方向：小小鱼是操作的化身，不是演出）。waitWhaleArrive 有 2s 上限
           *  （动画绝不拖死任务），中断立即放行。 */
          if (waitWhaleArrive) {
            try { await waitWhaleArrive(tx, ty, signal) } catch { }
            if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
          }
          setWhale({ mode: 'work', bumps: (tool === 'Click' && Number(args.clicks) === 2) ? 2 : 1, text: whaleGoText(tool) })
        } else if (meta.kind === 'input') {
          setWhale({ mode: 'work', text: whaleGoText(tool) })
        } else if (meta.kind === 'app') {
          /* 开软件走 App 后台通道（规则 7）——**不是点击操作**，小小鱼不压到
           *  打开的窗口上：在屏幕中间徘徊等结果（主人 2026-10-31 指令）。 */
          setWhale({ mode: 'ponder', text: whaleGoText(tool) })
        } else {
          setWhale({ mode: 'think', text: whaleGoText(tool) })
        }
        S.state = 'running'
        /* ⭐ 2026-11-01 第一阶段：有副作用的操作，动作前先拿一份界面状态（省一次调用：
         *   20 秒内读过的直接复用）。App 不需要"前状态"（看的是窗口有没有出现）。 */
        const needVerify = tool === 'Type' || tool === 'Click' || tool === 'Shortcut' || tool === 'Scroll' || tool === 'App'
        let beforeState = null
        if (needVerify && tool !== 'App') {
          try { beforeState = await ensureBeforeState(signal) } catch { beforeState = null }
          if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
        }
        S.lastActionAt = Date.now()
        const r = await runTool(tool, args, signal)
        /* ⭐ 2026-11-08：每个 Shortcut 之后立刻补一次"松开修饰键"——
         *   windows-mcp 的 SendKeys 一旦被打断就可能把 Alt 悬在按下状态，
         *   这里不等任务结束就清掉，主人下一键就能正常打字。 */
        if (tool === 'Shortcut') { try { deps.releaseInputs?.() } catch { /* 不影响任务 */ } }
        if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
        /* ⭐ 动作后立刻核对（读回真实界面状态，不是看像素） */
        let verify = null
        if (needVerify && r.ok) {
          try { verify = await verifyStep(tool, args, beforeState, signal) } catch (e) { verify = { status: 'unknown', kind: 'verify-error', detail: String(e?.message || e) } }
          if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
        }
        S.steps.push({
          tool, args: compactArgs(args), ok: r.ok, brief: r.brief, at: Date.now(),
          images: r.images && r.images.length ? r.images.length : undefined,
          verify: verify ? { status: verify.status, kind: verify.kind, detail: verify.detail } : undefined,
          /* ⭐ 2026-11-01：观察类工具留**原文**（模型下一步要照着里面的坐标点），
           *   其它工具只留 brief（省内存，也不会把大段无关文本喂给模型）。 */
          full: (tool === 'Snapshot' || tool === 'Screenshot' || tool === 'DisplayInventory' || tool === 'ControlStatus')
            ? String(r.text || '').slice(0, 12000) : undefined,
        })
        S.step = S.steps.length
        setWhale({ step: S.step })
        whaleText(verify && verify.status === 'ok' ? '核对通过！' : r.ok ? `第 ${S.step} 步完成` : '这步没成…')
        S.lastError = r.ok ? '' : r.brief
        /* 🔴 核对失败的硬规矩：不许接着做下一步、更不许 done。
         *   同一个动作连续两次核对失败 ⇒ 停下如实报失败（防止死循环烧预算）。 */
        if (verify && verify.status === 'fail') {
          /* 🔴 去重键用**原始 args**（2026-11-05 审计修复）：compactArgs 截断长文本后
           *   JSON.parse 必失败 ⇒ 两次内容不同的长文本 Type 都变成 `Type|{}`，
           *   会被误判"同一步骤连续两次核对失败"提前终止任务。 */
          const key = tool + '|' + JSON.stringify(args)
          if (S.failKey === key) S.failCount = (S.failCount || 0) + 1
          else { S.failKey = key; S.failCount = 1 }
          S.lastError = '这一步核对失败：' + verify.detail + '（不许继续下一步，换方法或如实说做不到）'
          if (S.failCount >= 2) throw new Error('同一步骤连续两次核对失败：' + verify.detail)
        } else if (verify && verify.status === 'ok') {
          S.failKey = ''; S.failCount = 0
        }
        /* 开软件之后：确认它真的到了前台（不然 UI 树里看不到它的按钮） */
        if (tool === 'App' && verify && verify.status === 'ok') {
          try { await focusTargetApp(args.name || args.executable, signal) } catch { }
          if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
        }
        if (!r.ok && /放弃这一步/.test(r.brief)) {
          // 等主人等太久了 —— 如实收场，不算完成
          S.summary = '一直等不到主人空闲，任务暂停在第 ' + S.steps.length + ' 步'
          setTaskState('interrupted')
          S.interruptedAt = Date.now()
          setWhale({ mode: 'interrupted', text: '等你空闲…' })
          say(S.summary)
          return
        }
      }
      // 步数用尽
      S.summary = `步数预算（${maxSteps}）用完了，最后停在：${(S.steps[S.steps.length - 1] || {}).brief || '无'}`
      setTaskState('failed')
      S.lastError = 'budget-exhausted'
      setWhale({ mode: 'fail', text: '没做完…' })
      say('步数用完了任务还没完成，没有假装做完。' + S.summary.slice(0, 80))
    } catch (e) {
      if (seq !== S.runSeq || signal.aborted || S.state === 'interrupted') return
      setTaskState('failed')
      S.lastError = String(e?.message || e)
      S.summary = e && e.message === 'confirm-denied' ? '主人在确认环节叫停了' : '任务失败：' + S.lastError.slice(0, 200)
      setWhale({ mode: 'fail', text: '失败了…' })
      say('小小鱼没做到：' + S.summary.slice(0, 80))
      log('任务失败：' + S.lastError)
    } finally {
      /* 🔴 2026-11-08 实测事故（主人：「鼠标跟键盘的键位全改了？打不了字」）：
       *   某个 Shortcut 步骤把 **Alt 卡在按下状态**，之后主人所有按键都变成 Alt+xx，
       *   滚轮也变成缩放 ⇒ 看着像"键位被全改了"。
       *   ⇒ 无论任务成功/失败/中断，收尾都**强制松开修饰键**（Shift/Ctrl/Alt/Win）。
       *   ⚠️ 这是安全收尾，不许省 —— 代价只是一次几十毫秒的 PowerShell，换的是主人能打字。 */
      try { deps.releaseInputs?.() } catch { /* 释放失败也绝不能影响任务收尾 */ }
      if (seq === S.runSeq) {
        S.abort = null
        if (S.state === 'done' || S.state === 'failed' || S.state === 'interrupted') {
          // 收尾后小小鱼回桌宠身边（done 还会先开心摇摆 1.5 秒）
          const settle = S.state === 'interrupted' ? 'interrupted' : S.state === 'done' ? 'done' : 'fail'
          setWhale({ mode: settle })
          /* ⭐ 收场（2026-10-31）：气泡读完 → 回桌宠身边交差 →
           *  「小小鱼」开=眨眼隐身再落回待命绕游；关=隐身且保持隐藏
           *  中断（双击取消）不再多等一倍——主人令：取消后就回身边 */
          setTimeout(() => settleToIdle(seq), settleDelayMs)
        }
      }
    }
  }

  const whaleGoText = (tool) => ({
    Click: '啄！', Type: '敲字…', Move: '游过去…', Scroll: '滑动…', Shortcut: '按键…',
    Snapshot: '看看…', Screenshot: '咔嚓…', Wait: '等等…', WaitFor: '盯着…', App: '开软件…',
  }[tool] || '小小鱼在干活…')

  const compactArgs = (a) => {
    /* 🔴 2026-11-05 审计修复：原来截断后 JSON.parse 几乎必失败 ⇒ catch 返回 {}，
     *   模型在提示里看到的是空 args（打字内容丢失）。改成安全截断：保留原文开头。 */
    try {
      const s = JSON.stringify(a)
      if (s.length <= 200) return a
      return { truncated: s.slice(0, 200), truncatedNote: '原文过长，只展示前 200 字符' }
    } catch { return {} }
  }

  /* ── ⚡ 快路径（2026-10-31 主人令：简单任务压进 10 秒）─────────────
   *  高频模式本地直配剧本、零 LLM 规划（逐步规划 10 步 = 10 次模型思考，2 分多）。
   *  只覆盖安全模式：打开X[，输入Y] —— App launch（焦点自动落输入框）+ 打字。
   *  执行完 Snapshot 拿证据；证据不足**不算失败**——已做步骤留在 S.steps，
   *  LLM 逐步规划接着干（老路兜底，绝不假装成功）。 */
  /* 🔴🔴 2026-11-01 真机踩坑（第一阶段验收）：`打开计算器，点一下数字7` 被
   *   `^打开(.+?)[,，。!！?？\s]*$` 整句吃掉 ⇒ 剧本只"打开了计算器"，
   *   却把整句目标当成已完成 ⇒ **假成功**。
   *   ⇒ 现在：X / Y 里只要还有后续指令（"，。；!?"或"然后/接着/再/并/之后"），
   *     一律不走快路径，交给 LLM 逐步做。 */
  const FAST_TAIL = /[，。；;！!？?、]|然后|接着|并且|并要|再|之后|同时|顺便/
  const fastScript = (goal) => {
    const g = String(goal || '').trim()
    let m = g.match(/^打开(.+?)[,，。;；!！\s]+输入(.+)$/)
    if (m) {
      const app = m[1].trim(), type = m[2].trim()
      if (!app || !type || FAST_TAIL.test(app) || FAST_TAIL.test(type)) return null
      return { app, type }
    }
    m = g.match(/^在(.+?)(?:里|中|内)输入(.+)$/)
    if (m) {
      const app = m[1].trim(), type = m[2].trim()
      if (!app || !type || FAST_TAIL.test(app) || FAST_TAIL.test(type)) return null
      return { app, type }
    }
    m = g.match(/^打开(.+?)[,，。!！?？\s]*$/)
    if (m) {
      const app = m[1].trim()
      if (!app || FAST_TAIL.test(app)) return null
      return { app, type: '' }
    }
    return null
  }

  const runFastPath = async (script, signal) => {
    setWhale({ mode: 'ponder', text: `开${script.app}…` })
    const r1 = await runTool('App', { mode: 'launch', name: script.app }, signal)
    S.lastActionAt = Date.now()
    S.steps.push({ tool: 'App', args: compactArgs({ mode: 'launch', name: script.app }), ok: r1.ok, brief: r1.brief, at: Date.now() })
    S.step = S.steps.length
    if (!r1.ok) return false
    /* ⭐ 2026-11-01：App 也要**核对窗口真的出现了**才算开成功。
     *   以前 App 返回"Launching X sent."就当成功了 ⇒ 后面往错的窗口里打字。 */
    let appV = null
    for (let attempt = 0; attempt < 2; attempt++) {
      await sleep(attempt === 0 ? 900 : 1200, signal)
      if (signal.aborted) return false
      const st = await snapState(signal, '开软件后')
      if (!st.ok) continue
      appV = verifyAction('App', { name: script.app }, null, st.snap)
      if (appV.status === 'ok') {
        S.lastVerified = { at: Date.now(), tool: 'App', kind: appV.kind, detail: appV.detail }
        break
      }
      S.lastFailAt = Date.now()
      S.lastVerified = null
    }
    if (!appV || appV.status !== 'ok') {
      S.lastError = '开软件没核对到窗口：' + ((appV && appV.detail) || '读不到界面状态')
      log('快路径 App 核对失败：' + S.lastError)
      return false
    }
    if (!script.type) {
      /* 纯"打开X"：也要确认它到了前台，不然主人看到的还是原来那个窗口 */
      try { await focusTargetApp(script.app, signal) } catch { }
      return true
    }
    /* 找焦点输入元素（用同一份快照当"操作前状态"） */
    try { await focusTargetApp(script.app, signal) } catch { }
    const st2 = await snapState(signal, '找输入框')
    if (!st2.ok) return false
    const loc = parseFocusedLoc(st2.snap.text || '')
    if (!loc) {
      log('快路径：界面里没有 [focused] 输入元素，转 LLM')
      return false
    }
    const beforeState = st2.snap
    /* 小小鱼是操作的化身：先游到输入点、到位再打字（waitWhaleArrive 自带上限） */
    setWhale({ mode: 'goto', x: loc[0], y: loc[1], text: '游过去敲字…' })
    if (waitWhaleArrive) {
      try { await waitWhaleArrive(loc[0], loc[1], signal) } catch { }
      if (signal.aborted) return false
    }
    setWhale({ mode: 'work', bumps: 1, text: '敲字…' })
    S.lastActionAt = Date.now()
    const r2 = await runTool('Type', { loc, text: script.type }, signal)
    if (!r2.ok) {
      S.steps.push({ tool: 'Type', args: compactArgs({ loc, text: script.type }), ok: false, brief: r2.brief, at: Date.now() })
      S.step = S.steps.length
      return false
    }
    /* ⭐ 2026-11-01：Type 必须**从界面读回来**才算成功（读不回来 = 失败） */
    const v = await verifyStep('Type', { text: script.type }, beforeState, signal)
    S.steps.push({
      tool: 'Type', args: compactArgs({ loc, text: script.type }), ok: true, brief: r2.brief, at: Date.now(),
      verify: { status: v.status, kind: v.kind, detail: v.detail },
    })
    S.step = S.steps.length
    return v.status === 'ok'
  }

  /** 从 Snapshot 文本里抓焦点输入元素的坐标：`(\d+,\d+) … "…" [action: …] [focused]` */
  const parseFocusedLoc = (text) => {
    const m = String(text || '').match(/\((\d+),\s*(\d+)\)[^\n]*\[focused\]/)
    if (!m) return null
    const x = Number(m[1]), y = Number(m[2])
    return (Number.isFinite(x) && Number.isFinite(y)) ? [x, y] : null
  }

  /* ── 对外：指令入口 ── */
  const start = (text) => {
    const goal = String(text || '').trim().slice(0, 300)
    if (!goal) return { ok: false, reply: '任务内容是空的' }
    if (S.state === 'confirm') return { ok: false, reply: '小小鱼在等你确认上一件事，先回"同意"或"取消"' }
    if (['planning', 'running', 'waiting'].includes(S.state)) {
      return { ok: false, reply: '小小鱼正干着呢（第 ' + S.steps.length + ' 步）——双击她就能打断' }
    }
    // 本地直连指令（无模型也能动）
    const direct = DIRECT_COMMANDS.find((d) => d.re.test(goal))
    const hasRoute = Boolean(llmGet() && routeOf())
    if (direct && !hasRoute) {
      S.runSeq++
      S.goal = goal
      // 🔴 直连路径也必须清掉上一次的步骤残留（否则面板/恢复会把旧步骤当这次的）
      S.steps = []
      S.step = 0
      S.state = 'running'
      /* 文字只在**做完**才报（runDirect 的 summary）——开工前不提前说"截好了" */
      setWhale({ on: true, mode: 'goto', text: '这就去…' })
      runDirect(direct)
      return { ok: true, reply: '收到，小小鱼这就去～' }
    }
    if (!hasRoute) return { ok: false, reply: '现在没有可用模型，小小鱼只会"截屏/看屏幕"这类固定活' }
    S.runSeq++
    run(S.runSeq, goal)
    return { ok: true, reply: '收到！小小鱼出发了～双击我就能停下' }
  }

  const runDirect = async (d) => {
    const ac = new AbortController()
    S.abort = ac
    S.endedAt = 0
    try {
      /* ⭐ 直连指令也过工具服务闸：服务没起来就如实失败，绝不假装截了/看了 */
      const svc = await ensureSvcReady('本地直连指令')
      if (!svc.ok) {
        setTaskState('failed')
        S.lastError = svc.err
        S.summary = '桌面工具服务没起来：' + svc.err.slice(0, 100)
        setWhale({ mode: 'fail', text: '没成…' })
        say(S.summary.slice(0, 80))
        setTimeout(() => settleToIdle(S.runSeq), settleDelayMs)
        return
      }
      const r = await runTool(d.tool, d.args, ac.signal)
      S.steps.push({ tool: d.tool, args: {}, ok: r.ok, brief: r.brief, at: Date.now() })
      setTaskState(r.ok ? 'done' : 'failed')
      S.summary = r.ok ? d.say : '没做成：' + r.brief.slice(0, 120)
      setWhale({ mode: r.ok ? 'done' : 'fail', text: r.ok ? '搞定！' : '没成…' })
      say(S.summary.slice(0, 80))
      setTimeout(() => settleToIdle(S.runSeq), settleDelayMs)
    } catch { /* 中断了就算了 */ } finally { S.abort = null }
  }

  const resume = () => {
    if (S.state !== 'interrupted') return { ok: false, reply: '没有被打断的任务在' }
    const from = S.steps.slice()
    const goal = S.goal
    S.runSeq++
    run(S.runSeq, goal, from)
    return { ok: true, reply: `接着上次的来（已完成 ${from.length} 步）～` }
  }

  return {
    state, whaleState, interrupt, confirm, start, resume, matchTaskCommand,
    health: () => ({ enabled: S.enabled, toolProvider: (toolService || toolSvc) ? 'agent-desktop' : 'legacy-mcp', busy: ['planning', 'running', 'waiting', 'confirm'].includes(S.state), build: 4 }),
  }
}
