// lib/pet-perceive.mjs —— 她自己"什么时候该看"（L0 感知 + L4 决策的最小实现）
// ============================================================================
// 主人 2026-10-30 开发指令第三、四阶段的核心：
//   「自动发现当前前台应用」「建立统一事件总线」「判断什么时候该参与」
//   「不是让小鱼不停说话，而是让它知道什么时候应该参与」
//
// ## 这个模块负责什么 / 不负责什么
//   ✅ 定时看**便宜的**信号（窗口标题 + 亮度/帧差，0 token）
//   ✅ 决定"这一拍要不要花一次视觉调用"（场景变了 / 画面剧变 / 到点了）
//   ✅ 真的去看（调 vision.look），把结果变成一条弹幕
//   ✅ 每一步都写 decision.log（**她为什么开口/为什么闭嘴**，可回溯）
//   ✅ 场景会话记忆（sessions/<天>.jsonl），跨场景切换也留着
//   ❌ 不做视觉本身（那是 lib/pet-vision.mjs）
//   ❌ 不做人格台词（那是 personas/ 和 companion）
//   ❌ 不做预算闸（那是 vision 里的 checkBudget —— 决策与成本分开管，别混）
//
// ## 为什么必须"事件触发"而不是"定时轮询模型"
//   一张 1080p 图 ≈ 1~2k 视觉 token。20 秒一次 = 180 次/小时 ≈ 20~36 万 token/小时。
//   ⇒ 只有这三种情况才值得花一次调用：
//       ① 场景变了（换了应用/换了片子）—— 这是最有信息量的时刻
//       ② 画面剧变（delta 超阈值）—— 可能有事发生
//       ③ 到点了（同一个场景看了很久）—— 保持"陪着"的连续感
//   其余时间只读本地信号，0 token。
// ============================================================================

import { spawn } from 'node:child_process'
import { writeFileSync, existsSync, mkdirSync, statSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { classifyScene } from './pet-companion.mjs?v=8'

/* 2026-11-08 配置精简：看屏节奏 / 剧变阈值改成模块常量。
 * 原来它们是 petLookGapSec / petLookDelta 两个配置项，普通用户不会调、调错还会烧钱。 */
export const LOOK_GAP_SEC = 120
export const SPIKE_DELTA = 25

/** ⭐ 2026-11-11 A3：把“值得说”门槛对齐到模型的 0.05 台阶（0.5075→0.50）。
 *   纯函数，单测能直接钉住人格对应的门槛。 */
export function worthFloorForChattiness(chatt) {
  const n = Number(chatt)
  if (!Number.isFinite(n)) return 0.5
  const raw = 0.35 + (1 - n) * 0.35
  const step = Math.floor(raw * 20 + 1e-9) / 20
  return Math.max(0.3, Math.min(0.7, step))
}

/** 纯函数：这一拍该不该花一次视觉调用。返回 { look, why } */
export function decideLook({ prevKey, key, delta, sinceLastMs, gapMs, spikeDelta = 25 }) {
  if (!key) return { look: false, why: 'no-scene' }
  if (prevKey === undefined || prevKey === null || prevKey === '') {
    return { look: true, why: 'first-scene' }
  }
  if (key !== prevKey) return { look: true, why: 'scene-changed' }
  const d = Number(delta)
  if (Number.isFinite(d) && d >= spikeDelta) return { look: true, why: 'spike' }
  if (Number(sinceLastMs) >= Math.max(10_000, Number(gapMs) || 120_000)) return { look: true, why: 'due' }
  return { look: false, why: 'not-due' }
}

/** 纯函数：从抓屏输出里取 JSON（跟 pet-vision 同一个口径，独立一份免得耦合） */
export function parseObs(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try { return JSON.parse(lines[i]) } catch { /* 往前找 */ }
  }
  return null
}

/** 纯函数：场景键（记忆的主键）。进程名 + 类别，标题只作为**已知场景**的内容身份。
 *  ⭐ 2026-11-15：认不出的桌面窗口（other）不再把标题算进 key —— 标题会随页面内容、
 *  动态文案甚至采集编码抖动；同一进程里标题变一下就换 key，会让 decideLook 误判
 *  「换场景」并绕过节流。已知 appId 的 video/game/reading 仍保留标题身份。 */
export function sceneKeyOf(fg, scene) {
  const proc = String((fg && fg.proc) || '').toLowerCase()
  const kind = String((scene && scene.kind) || 'other')
  const title = String((fg && fg.title) || '').replace(/\s+/g, ' ').trim().slice(0, 24)
  if (kind === 'other') return `${kind}|${proc}`
  return `${kind}|${proc}|${title}`
}

/**
 * @param {object} deps
 *   log(msg)
 *   pluginDir / stateDir
 *   cfg()                     实时配置
 *   vision                    lib/pet-vision.mjs 的实例
 *   onDm(text, kind)          往弹幕队列推一条
 *   spawnImpl / now           测试注入
 */
export function createPerceiver(deps) {
  const log = (m) => { try { deps.log?.(`[perceive] ${m}`) } catch { } }
  const now = () => (deps.now ? deps.now() : Date.now())
  const stateDir = deps.stateDir
  const decisionLog = join(stateDir, 'decision.log')
  const sessionsDir = join(stateDir, 'sessions')

  let prevKey = ''
  let lastLookAt = 0
  let lastWhy = ''
  let lastResult = null
  let lastScene = null
  let running = false
  let observed = 0
  let looked = 0

  const appendLine = (file, obj) => {
    try {
      /* 🔴 2026-10-30 踩到：原来只 mkdir(stateDir)，而 sessions 是**子目录** ⇒
       *   appendFile 到不存在的目录静默失败 ⇒ 场景记忆一条都没落盘，
       *   测试报"没有落盘"才发现。目录要按文件自己的父目录建。 */
      mkdirSync(dirname(file), { recursive: true })
      /* 2026-11-05 审计：decision.log / sessions 只增不裁 ⇒ 超 4MB 截尾保留最新 1MB
       *   （对齐行首；决策日志和场景记忆都是追加型历史，尾部才是最近的）。 */
      try {
        const st = statSync(file)
        if (st.size > 4 * 1024 * 1024) {
          const buf = readFileSync(file)
          const tail = buf.subarray(buf.length - 1024 * 1024)
          const nl = tail.indexOf(10)
          writeFileSync(file, nl >= 0 ? tail.subarray(nl + 1) : tail, 'utf8')
        }
      } catch { }
      writeFileSync(file, JSON.stringify(obj) + '\n', { encoding: 'utf8', flag: 'a' })
    } catch { /* 日志写不进不影响主流程 */ }
  }

  const activityNow = () => {
    try { return deps.activity ? deps.activity() : null } catch { return null }
  }
  /** 当前活动状态里的“多久没输入”（-1 = 不知道）。 */
  const idleNow = (a) => {
    const n = Number(a && a.idleMs)
    return Number.isFinite(n) && n >= 0 ? n : -1
  }
  /** 有视频/音乐在放 —— 人可能没动键鼠，但人在看。 */
  const mediaPlaying = (a) => Boolean(a && (
    (a.player && a.player.paused === false && Number(a.player.duration) > 0)
    || (a.media && a.media.playing !== false)
  ))

  const gapMs = () => {
    /* ⭐⭐ 2026-11-11 A2：看屏节奏不再固定 120 秒，跟着**主人此刻在不在用电脑**走：
     *   活跃（idle <30s）→ 30s；轻度（30–120s）→ 60s；发呆（2–10min）→ 180s；
     *   离开（>10min 且没有视频在放）→ 不跑；视频在放 → 最多 90s。
     *   反馈学习/人格只在这个基线上微调（原来只按性格，主人不在也照样看，浪费）。 */
    const a = activityNow()
    const idle = idleNow(a)
    const playing = mediaPlaying(a)
    let base = LOOK_GAP_SEC * 1000
    if (idle >= 0) {
      if (idle < 30_000) base = 30_000
      else if (idle < 120_000) base = 60_000
      else if (idle <= 10 * 60_000) base = 180_000
      else base = playing ? 90_000 : Infinity
    }
    if (playing) base = Math.min(base, 90_000)
    if (!Number.isFinite(base)) return Infinity
    /* 反馈学习：连续被嫌弃 ⇒ 间隔拉长（最高 2.5 倍），主人愿意聊 ⇒ 回基线 */
    const mult = deps.feedback ? deps.feedback.gapMultiplier() : 1
    /* 人格影响**主动程度**（不只是说话文本）：
     * chattiness 高 ⇒ 看得更勤（<1），低 ⇒ 更沉得住气（>1）。上限封 3 倍。 */
    const mind = deps.personaMind ? deps.personaMind() : null
    const chatt = Number(mind?.chattiness)
    const pMult = Number.isFinite(chatt) ? Math.max(0.7, Math.min(1.5, 1.6 - chatt * 0.9)) : 1
    return Math.min(base * mult * pMult, 3600 * 1000)
  }
  /** 开口门槛：基线 0.5，连续被嫌弃升到 0.65（宁可少说，别说错） */
  const confFloor = () => (deps.feedback ? deps.feedback.confidenceFloor() : 0.5)
  /** "值得说"门槛：人格的 chattiness 直接决定她多爱开口。
   *  entp(0.85)≈0.40 很爱说；istj(0.35)≈0.58 沉得住气。 */
  const worthFloor = () => {
    const mind = deps.personaMind ? deps.personaMind() : null
    const chatt = Number(mind?.chattiness)
    return Number.isFinite(chatt) ? worthFloorForChattiness(chatt) : 0.5
  }
  const spikeDelta = () => SPIKE_DELTA

  /** 便宜的观察（pwsh 纯读屏：窗口标题 + 240px 缩略图指标），0 token
   *  ⭐ 2026-11-01 阶段 1：opt.noFrame=true 时只读窗口标题/进程，**不截像素**。
   *     游戏专区「只认窗口、不采集画面」用它，避免默认打开就偷偷截屏。 */
  const observe = (opt = {}) => new Promise((resolve) => {
    const script = join(deps.pluginDir, 'tools', 'pet-screen-capture.ps1')
    if (!existsSync(script)) return resolve(null)
    const spawnFn = deps.spawnImpl || spawn
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script]
    if (opt && opt.noFrame) args.push('-NoFrame')
    let out = ''
    let ps
    try {
      ps = spawnFn('powershell', args, { windowsHide: true })
    } catch { return resolve(null) }
    const killer = setTimeout(() => { try { ps.kill() } catch { } }, 15000)
    ps.stdout?.on?.('data', (c) => { out += c })
    ps.on?.('error', () => { clearTimeout(killer); resolve(null) })
    ps.on?.('close', () => { clearTimeout(killer); resolve(parseObs(out)) })
  })

  /**
   * 一拍。**这就是"她什么时候参与"的全部逻辑**，其余模块只提供能力。
   * @returns {Promise<{skipped?:string, looked?:boolean, why?:string, scene?:object, result?:object}>}
   */
  const tick = async (opt = {}) => {
    const fast = Boolean(opt && opt.fast)
    const cfg = deps.cfg?.() || {}
    if (!cfg.petVisionOn) return { skipped: 'vision-off' }
    if (running) return { skipped: 'busy' }
    /* ⭐ 2026-11-11 A2：人离开超过 10 分钟、又没有视频在放 ⇒ 这一拍连抓屏都不跑。
     *   人都不在，看什么都是浪费；等他回来，activityTracker 会立刻给新状态。 */
    const a0 = activityNow()
    if (idleNow(a0) >= 10 * 60_000 && !mediaPlaying(a0)) return { skipped: 'away' }
    running = true
    try {
      let obs = null
      if (fast) {
        /* ⭐ 2026-11-11 A2：窗口切换的即时看 —— 复用 activityTracker 已经拿到的
         *   窗口/进程/标题，不再 spawn 一次 PowerShell（省 0.5–0.8 秒）。 */
        if (!a0 || a0.ok !== true) return { skipped: 'no-activity' }
        obs = {
          fg: { proc: String(a0.app || ''), title: String(a0.title || '') },
          tops: [],
          metrics: null,
          fast: true,
        }
      } else {
        obs = await observe()
      }
      if (!obs) {
        lastWhy = 'observe-failed'
        return { skipped: 'observe-failed' }
      }
      observed++
      /* 🔴 2026-10-30 真机踩到（跟抓屏那个是同一个坑的另一半）：
       *   桌宠是置顶窗，点一下它就成了**前台窗口** ⇒ `fg` 永远是 PetHost 自己
       *   ⇒ 场景永远算成 other/PetHost ⇒ 适配器说"别看" ⇒ 她永远不看她该看的。
       *   抓屏脚本已经会跳过自己（-SkipProc），但**观察**这一路还没跳。
       *   ⇒ 这里用 z 序表（obs.top，前台在最前）找第一个不是自己的窗口顶上。
       *   ⚠️ 找不到就保持原样（不编一个场景出来）。 */
      const SELF_PROC = /^(pethost|deskpet)/i
      let fg = obs.fg || {}
      let selfSkipped = false
      /* ⚠️ 抓屏脚本的字段名是 `tops`（不是 top）—— 这里两个都认，
       *    免得以后脚本改名又悄悄失效一次。 */
      const tops = Array.isArray(obs.tops) ? obs.tops : (Array.isArray(obs.top) ? obs.top : [])
      if (SELF_PROC.test(String(fg.proc || '')) && tops.length) {
        const alt = tops.find((w) => w && w.proc && !SELF_PROC.test(String(w.proc)) && String(w.title || '').trim())
        if (alt) { fg = { title: alt.title, proc: alt.proc }; selfSkipped = true }
      }
      /* 快路径没有 z 序表可退：拿到的就是桌宠自己 ⇒ 别把自己当场景看。 */
      if (fast && SELF_PROC.test(String(fg.proc || ''))) return { skipped: 'self' }
      /* L1 场景身份：有 resolver 就用指纹库（认得"这是饥荒/这是 PotPlayer"），
       * 没有就退回旧的 7 类正则 —— 两条路都产出同形状的 scene。 */
      const scene = deps.resolver
        ? deps.resolver.resolve(fg, obs.metrics)
        : (() => { const s = classifyScene(fg); s.key = sceneKeyOf(fg, s); s.appId = 'unknown'; s.from = 'legacy'; return s })()
      /* ⭐ 2026-11-15：认不出的桌面窗口（other）用本模块的稳定 key，不采用
       * resolver 的 `kind:appId:title` —— 标题是页面内容/编码噪声，不是场景身份。
       * 已知 appId 的 video/game/reading 仍用 resolver 的场景 key（视频/游戏不受影响）。 */
      const key = (scene && scene.kind !== 'other' && scene.key)
        ? scene.key
        : sceneKeyOf(fg, scene)
      lastScene = {
        kind: scene.kind, label: scene.label, app: fg.proc || '',
        appId: scene.appId || '', title: String(fg.title || '').slice(0, 80),
        confidence: scene.confidence, from: scene.from || '',
        activity: scene.activity || '',
        selfSkipped,
      }

      /* L2 适配器：这个场景归谁管。
       * 🔴 2026-10-30 方向纠正（主人原话）：「专用适配器只能增强理解，
       *    不能阻止通用理解」。
       *    之前 ide/doc/chat/meet 的适配器用 needs.screen='never' **否决**看屏
       *    ⇒ 那些软件永远瞎。现在适配器**不再有否决权**：
       *      · 授权（petVisionScenes）是唯一的看/不看闸 —— 主人说了算
       *      · 适配器只负责"问得更好"（question/brief）和标数据通道（channel）
       *      · 聊天/会议这类场景的隐私保护改由**提示词**承担：
       *        看可以，但不许念出别人的话、别人的名字、文档正文。 */
      let adapter = null
      if (deps.registry) {
        const picked = deps.registry.pick(scene)
        if (picked) { adapter = picked.adapter; lastScene.adapter = adapter.id; lastScene.adapterScore = picked.score }
      }

      /* 🔴 授权闸（第二道）：场景类型不在主人授权表里 ⇒ 不看。
       *   适配器说"值得看"、主人说"准看"，两件事都成立才花一次视觉调用。
       *   （vision 内部还会再查一遍，这里提前查是为了**不浪费一次决策**。） */
      const allowRaw = String((deps.cfg?.()?.petVisionScenes) ?? '').trim()
      const allowList = allowRaw.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
      if (allowList.length && !allowList.includes('*') && !allowList.includes(String(scene.kind || ''))) {
        lastWhy = 'scene-not-authorized'
        appendLine(decisionLog, {
          at: now(), why: 'scene-not-authorized', key,
          scene: { kind: scene.kind, label: scene.label, app: fg.proc || '', title: String(fg.title || '').slice(0, 60) },
          adapter: adapter ? adapter.id : '', channel: adapter ? adapter.channel : '',
          ok: true, code: 'not-authorized', summary: '', said: '',
        })
        prevKey = key
        return { skipped: 'scene-not-authorized', scene: lastScene, adapter: adapter ? adapter.id : '' }
      }

      /* 未知游戏窗口先交给 gameHub 做一次身份确认；通用看屏幕不要抢这次预算。
       * gameHub 的确认会走同一个 vision.look，不另开截图通道。 */
      if (scene.gameCandidate) {
        lastWhy = 'game-candidate'
        appendLine(decisionLog, {
          at: now(), why: 'game-candidate', key,
          scene: { kind: scene.kind, label: scene.label, app: fg.proc || '', title: String(fg.title || '').slice(0, 60) },
          adapter: adapter ? adapter.id : '', channel: adapter ? adapter.channel : '',
          ok: true, code: 'deferred', summary: '', said: '',
        })
        prevKey = key
        return { skipped: 'game-candidate', scene: lastScene }
      }

      const delta = Number(obs.metrics?.delta)
      const d = decideLook({
        prevKey, key, delta,
        sinceLastMs: now() - lastLookAt,
        gapMs: gapMs(),
        spikeDelta: spikeDelta(),
      })
      if (!d.look) {
        lastWhy = d.why
        return { skipped: d.why, scene: lastScene }
      }

      /* 真的去看（vision 内部还有总开关/场景授权/预算/路由四道闸）。
       * 问什么由适配器决定 —— 这是"通用核心 + 场景适配器"的分界线。 */
      const adapterQuestion = adapter && typeof adapter.question === 'function'
        ? String(adapter.question(scene, { prevSummary: lastResult && lastResult.ok ? lastResult.summary : '' }) || '')
        : ''
      /* ⭐ 连续上下文（L3）：这个场景**之前**发生过什么 —— 跨截图、跨窗口、
       *   跨会话（memory 落盘，重载不丢）。之前这里只有"上一次的 summary"，
       *   换个场景就断片；现在整个场景的历史都进问题。 */
      let memoryLine = ''
      if (deps.memory) {
        try {
          const mb = deps.memory.getSceneBrief(key) || {}
          const parts = []
          /* ⭐ 长活动的连贯摘要（模型压的，不是拼三条）放最前 —— 这是她
           *   对"这件事进行到哪了"的主要记忆 */
          if (mb.narrative) parts.push(`这段时间在做：${mb.narrative}`)
          if (mb.observations) parts.push(`这个场景之前看过 ${mb.observations} 次`)
          if (mb.lastActivity) parts.push(`主人在做：${mb.lastActivity}`)
          if (mb.lastSummary) parts.push(`上次画面：${mb.lastSummary}`)
          const facts = (mb.facts || []).filter(Boolean)
          if (facts.length) parts.push(`之前记录过：${facts.slice(-3).join('；')}`)
          if (String(mb.appNote || '')) parts.push(`这个窗口上次看是：${mb.appNote}`)
          if (parts.length) memoryLine = '【你记得的事】' + parts.join('；') + '\n'
          /* 认过的窗口直接带笔记 —— 这是"逐渐认识主人常用软件"的来路 */
          if (!mb.observations && !mb.appNote) {
            const app = deps.memory.getApp ? deps.memory.getApp(fg.proc, fg.title) : null
            if (app && app.what) memoryLine = `【你记得的事】这个窗口上次看是：${app.what}\n`
          }
          /* ⭐ 跨应用活动线：刚才去过哪些窗口（切换窗口不断片） */
          const thread = deps.memory.getThread ? deps.memory.getThread(key) : []
          if (thread.length) {
            const line = thread.map((x) => `${x.label || x.appId || '?'}（${x.activity || x.summary || '…'}）`).join(' → ')
            memoryLine += `【你刚去过的地方】${line}\n`
          }
        } catch { /* 记忆坏了不许拖死观察 */ }
      }
      /* ⭐ 人格影响**观察重点**（不只是文本）：每个心智的 focus 不一样 ——
       *   ENTP 找吐槽点、ISTJ 找异常、INFP 看主人状态。 */
      try {
        const mind = deps.personaMind ? deps.personaMind() : null
        if (mind && mind.focus) memoryLine += `【你这次特别注意】${String(mind.focus).slice(0, 60)}\n`
      } catch { }
      /* 🔴 适配器可以先走自己的"本机测量"通道（hud 级）。
       *   例：《饥荒》适配器先量 HUD 那块的颜色比例 —— 那是**算出来的**，
       *   比模型看整屏靠谱。但**不标定就不翻译成血量**，只报比例。 */
      let hudData = null
      if (adapter && typeof adapter.hud === 'function' && typeof deps.hudRead === 'function') {
        try {
          hudData = await adapter.hud({ region: String(deps.cfg?.()?.petHudRegion || '') }, { hudRead: deps.hudRead })
        } catch { hudData = null }
      }
      /* ⭐ 2026-11-05 阅读/页面文字：
       *   小说、阅读器、网页正文这几种场景，模型看图读小字不可靠。
       *   先走本机 UIA/OCR 读可见文字，再把文字交给 vision 当上下文。
       *   reading 读整页、video 读字幕/播放器状态；普通网页/聊天仍由提示词保护隐私。 */
      let pageText = ''
      let textSource = ''
      let textError = ''
      /* reading 读整页（小说/阅读器）；video 只读 1200 字，用来看字幕和播放器状态。
       * 网页/文档默认不读正文，隐私边界由场景类型控制。 */
      const readLimit = scene.kind === 'reading' ? 5000 : (scene.kind === 'video' ? 1200 : 0)
      if (readLimit && typeof deps.readText === 'function') {
        try {
          const tr = await deps.readText({ proc: fg.proc, title: fg.title, maxChars: readLimit })
          if (tr && tr.ok && String(tr.text || '').trim()) {
            pageText = String(tr.text).slice(0, readLimit)
            textSource = String(tr.source || 'local').slice(0, 20)
          } else {
            textError = String((tr && (tr.reason || tr.error)) || 'text-unreadable').slice(0, 80)
          }
        } catch (e) {
          textError = 'read-error: ' + String(e?.message || e).slice(0, 60)
        }
      }
      const moodHint = (() => { try { return String(deps.moodHint?.() || '') } catch { return '' } })()
      const result = await deps.vision.look({
        sceneKind: scene.kind, scene,
        question: memoryLine + adapterQuestion + moodHint,
        brief: adapter && typeof adapter.brief === 'function' ? String(adapter.brief(scene, { anchor: String(deps.cfg?.()?.petMovieAnchor || '') }) || '') : '',
        personaBrief: deps.personaBrief ? String(deps.personaBrief() || '') : '',
        reading: scene.kind === 'reading',
        text: pageText,
        textSource,
        reason: d.why,
      })
      lastWhy = d.why
      lastLookAt = now()
      looked++
      lastResult = result
      /* ⭐ 2026-11-07：把"场景 + 她真正看到的文字（小说正文/歌曲标题）+ 模型给的
       *   情绪"喂给情绪状态机。看小说恐怖情节、听音乐激情处，情绪会被带起来，
       *   页面再用它决定气泡语速/表情/语音音调/弹幕颜色。 */
      try {
        deps.mood?.observe({
          sceneKind: scene.kind,
          title: fg.title,
          text: pageText,
          activity: result && result.activity,
          mood: result && result.mood,
          intensity: result && result.intensity,
        })
      } catch { /* 情绪坏了不影响看屏幕 */ }
      if (result && result.activity) lastScene.activity = String(result.activity).slice(0, 100)
      else if (!lastScene.activity) lastScene.activity = String(scene.activity || '')

      /* 决策日志：**为什么看、看到什么、说没说** —— 三个都要有，否则事后没法复盘 */
      const rec = {
        at: now(), why: d.why, key,
        /* ⭐ 2026-11-11 A2：这一拍是“窗口切换即时看”（true）还是常规 60 秒观察（false）。
         *   排障时能区分“她主动冲过去看”与“到点例行看一眼”。 */
        fast: fast || undefined,
        adapter: adapter ? adapter.id : '',
        channel: adapter ? adapter.channel : '',
        scene: { kind: scene.kind, label: scene.label, app: fg.proc || '', title: String(fg.title || '').slice(0, 60) },
        metrics: obs.metrics ? { luma: obs.metrics.luma, delta: obs.metrics.delta, darkRatio: obs.metrics.darkRatio } : null,
        ok: Boolean(result && result.ok),
        code: result && result.code ? result.code : '',
        /* ⭐ 2026-11-11：**哪只眼睛看的**必须落盘。以前 model-error 连 route 都没有，
         *   69 条错误记录复盘不出是哪个模型在空回。 */
        route: result && result.route ? String(result.route).slice(0, 80) : '',
        attempt: result && result.attempt ? Number(result.attempt) : 0,
        summary: result && result.ok ? result.summary : '',
        activity: result && result.ok ? String(result.activity || scene.activity || '').slice(0, 60) : String(scene.activity || '').slice(0, 60),
        textSource: result && result.ok ? String(result.textSource || textSource || '') : textSource,
        textChars: result && result.ok ? Number(result.textChars) || pageText.length : pageText.length,
        textError,
        confidence: result && result.ok ? result.confidence : null,
        hud: hudData ? { ratios: hudData.ratios, calibrated: hudData.calibrated } : null,
        said: '',
      }
      if (result && result.ok) {
        /* ⭐ 记忆先记上（观察是观察，表达是表达——不说不等于没看见）。
         *   跨截图 + 跨会话都在这一笔里。 */
        if (deps.memory) {
          try {
            deps.memory.recordLook(key, {
              summary: result.summary,
              activity: result.activity || result.summary,
              confidence: result.confidence,
              appId: scene.appId || '',
              title: fg.title || '',
            })
            /* 没指纹的窗口 ⇒ 记应用笔记，下次她"认识"它（通用能力的来路） */
            if (scene.from === 'legacy' && result.summary) {
              deps.memory.noteApp(fg.proc, fg.title, result.summary)
            }
            /* ⭐ 长活动连贯摘要：每 5 次观察让文本模型把"之前+最近"压成一句话
             *   （一次 T1 调用 ≈ 200 token；失败就保留旧摘要，不阻塞主流程） */
            if (deps.summarize && deps.memory.shouldSummarize(key, 5)) {
              try {
                const b = deps.memory.getSceneBrief(key, { maxRecent: 6 })
                if (b) {
                  Promise.resolve(deps.summarize({ narrative: b.narrative, facts: b.facts, recent: b.summaries, activity: b.lastActivity }))
                    .then((n) => { if (n) deps.memory.setNarrative(key, n) })
                    .catch(() => { })
                }
              } catch { }
            }
          } catch { /* 记忆坏了不影响说话 */ }
        }
        /* 说话的分寸（三道）：
         *  ① 置信度 ≥ 门槛（连续被嫌弃会升到 0.65）
         *  ② 模型自己判断的 worth_saying ≥ 人格门槛 —— 主动开口由此从
         *     "定时器到点就说"变成"真有值得说的才说"（ENTP 爱说 / ISTJ 沉得住气）
         *  ③ 有话可说
         * 主人最恨的不是她闭嘴，是她看错了还煞有介事。 */
        const worth = Number.isFinite(Number(result.worth)) ? Number(result.worth) : Number(result.confidence)
        rec.worth = worth
        rec.activity = String(result.activity || '').slice(0, 60)
        /* ⭐ 2026-11-11：游戏/视频不再用 worth 卡她。
         *   画面本身在动、有内容，就值得有陪伴；worth 只作为画像/统计参考。
         *   普通桌面/聊天仍保留 worth 门槛，避免每件小事都来打扰。 */
        const sceneKind = String((result && result.sceneKind) || (lastScene && lastScene.kind) || '')
        const freeWorth = sceneKind === 'video' || sceneKind === 'game'
          || String(result.activity || '').includes('看视频')
          || String(result.activity || '').includes('游戏')
        const text = String(result.say || '').trim()
        if (result.confidence >= confFloor() && (freeWorth || worth >= worthFloor()) && text) {
          /* L5 出口仲裁：走统一门口，由它决定用气泡还是弹幕、该不该打断。
           * ⭐⭐ 2026-11-11 主人：「开弹幕的时候，她头上有气泡，屏幕上也得要有弹幕」
           *   ⇒ 这里要 **'both'**（气泡为主 + 弹幕开着就加映一份），跟聊天/活动说话一致。
           *   ⚠️ 以前这里是 'auto'：弹幕一开就只判给弹幕，而弹幕那条路会被
           *     "陪伴模式=关"拦下 ⇒ 台词全丢，日志却记着 said（真机 19 条全哑）。 */
          let delivered = true
          if (deps.outlet) {
            const o = deps.outlet.emit({ text, priority: 'comment', channel: 'both', kind: 'vision', reason: d.why })
            delivered = Boolean(o && o.ok)
            rec.outlet = (o && o.reason) || ''
            rec.outletChannel = (o && o.channel) || ''
            /* 加映有没有真的飘出去（弹幕开着但被拦时如实记 false） */
            if (o && o.mirror) rec.outletMirror = Boolean(o.mirrored)
          } else {
            try { deps.onDm?.(text, 'vision') } catch { }
          }
          rec.said = delivered ? text : ''
          if (!delivered) rec.heldBack = 'outlet'
          else if (deps.feedback) { try { deps.feedback.markOpen(key, text, { why: d.why }) } catch { } }
        } else if (text) {
          rec.said = ''
          rec.heldBack = result.confidence < confFloor()
            ? 'low-confidence'
            /* 2026-11-05 P2：confidence/worth 是 NaN 时两个比较都为 false，
             * 原来会落进语义不明的 'empty'；改成能看懂的 'invalid-score'。 */
            : (worth < worthFloor() ? 'not-worth' : 'invalid-score')
        }
        /* 场景会话记忆：只存结构化结果，**不存原始截图** */
        appendLine(join(sessionsDir, dayOf(now()) + '.jsonl'), {
          at: now(), key, kind: scene.kind, label: scene.label, app: fg.proc || '',
          summary: result.summary, activity: String(result.activity || scene.activity || '').slice(0, 100),
          confidence: result.confidence, tokens: result.tokens || null,
          adapter: adapter ? adapter.id : '',
          textSource: String(result.textSource || textSource || '').slice(0, 20),
          textChars: Number(result.textChars) || pageText.length,
          /* HUD 测量值也进记忆（它是**算出来的**，而且不含截图） */
          hud: hudData ? { ratios: hudData.ratios, calibrated: hudData.calibrated } : null,
        })
      }
      appendLine(decisionLog, rec)
      prevKey = key
      return { looked: true, why: d.why, scene: lastScene, result }
    } catch (e) {
      lastWhy = 'exception'
      log('tick 异常：' + String(e?.message || e))
      return { skipped: 'exception', error: String(e?.message || e) }
    } finally {
      running = false
    }
  }

  const state = () => {
    const g = gapMs()
    return {
      enabled: Boolean(deps.cfg?.()?.petVisionOn),
      gapSec: Number.isFinite(g) ? Math.round(g / 1000) : -1,
      activityIdleMs: idleNow(activityNow()),
      spikeDelta: spikeDelta(),
      observed,
      looked,
      scene: lastScene,
      lastWhy,
      lastLookAt,
      last: lastResult && lastResult.ok
        ? {
          at: lastResult.at,
          summary: lastResult.summary,
          activity: String(lastResult.activity || lastScene?.activity || '').slice(0, 100),
          textSource: String(lastResult.textSource || '').slice(0, 20),
          textChars: Number(lastResult.textChars) || 0,
          confidence: lastResult.confidence,
          said: lastResult.say || '',
        }
        : (lastResult ? { error: lastResult.error, code: lastResult.code } : null),
      decisionLog,
    }
  }

  return { tick, state, observe }
}

function dayOf(ts) {
  const d = new Date(Number(ts) || Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
