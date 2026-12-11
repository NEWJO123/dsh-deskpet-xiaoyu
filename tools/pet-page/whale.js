/* ══════════════════════════════════════════════════════════════════════
   鲸鱼虚拟指针 —— 跑在全屏透明置顶窗（WebView2）里的 DeepSeek 蓝鲸
   ──────────────────────────────────────────────────────────────────────
   · Win32 层已对该窗口做 NCHITTEST 全穿透 ⇒ 页面不碰任何鼠标事件、
     不出现 cursor 样式。
   · 唯一职责：按 250ms 轮询 {apiBase}/pet/whale，用 mode 驱动
     游动 / 啄击 / 气泡。接口 404 时静默降级为居中待机
     （普通浏览器直接打开也要能跑）。
   · 所有动画走下面这一个 requestAnimationFrame 循环；轮询用 setTimeout 链
     而不是 setInterval —— 请求一旦变慢，interval 会把请求叠起来。
   · 逻辑位置（st.x/y）与视觉位置（st.visX/Y）分开：
     浮动/抖动/啄击都是视觉偏移，混进逻辑坐标会越积越漂。
   ══════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict'

  // ---- 尺寸常量：和 whale.html 里的 SVG 严格对应，改一边必须同步改另一边 ----
  // 🔴 2026-10-31 主人令"1/3"实测 72×43 物理像素肉眼难找 ⇒ 折中 1/2（60×36）。
  //    SVG viewBox 不变等比缩小，嘴尖/支点等 SVG 内部坐标按比例换算到屏幕偏移。
  const WHALE_W = 60
  const WHALE_H = 36
  const BEAK_DX = 26.5   // 嘴尖 (113,38)→屏幕偏移：(113-60)/2, (38-36)/2；翻转时 x 取反
  const BEAK_DY = 1
  const TAIL_PIVOT = '28 41'  // 摆尾支点（SVG 用户坐标）：挪了尾巴会从身体里脱出来

  const POLL_MS = 250
  const GOTO_SPEED = 450       // goto/return 游速 px/s
  const PECK_CYCLE = 0.4       // work 啄击周期 s
  const PECK_DIST = 14         // 前冲距离 px
  /* 待命绕游半径：贴着角色转（2026-10-31 主人令"离得太远"）——鱼宽 60，半径略过半宽 */
  const HOME_RX = 34           // home 椭圆巡游半径（x）
  const HOME_RY = 18           // home 椭圆巡游半径（y）
  const HOME_T = 5             // home 椭圆周期 s
  const SHAKE_T = 0.8          // interrupted 抖动时长 s
  const DONE_T = 1.5           // done 开心摇摆时长 s
  const BUBBLE_MAX_CHARS = 24  // 文字气泡截断长度
  const WATER_MAX = 14         // 水泡上限：后端抽风时也不能刷爆 DOM
  const RIPPLE_MAX = 6

  const MODES = new Set(['home', 'goto', 'work', 'think', 'ponder', 'wait', 'return', 'interrupted', 'done', 'fail'])
  // text 为空时顶上来的 glyph
  const MODE_GLYPH = { think: '?', ponder: '?', interrupted: '!', done: '✓', fail: '✕' }
  // 这些 mode 下气泡常驻；home/think 亮 3 秒后淡出（气泡不能一直糊在桌面上）
  const PERSISTENT = new Set(['work', 'wait', 'interrupted', 'done', 'fail', 'ponder'])
  const BUBBLE_CLASS = { interrupted: 'b-alert', done: 'b-ok', fail: 'b-bad', think: 'b-ask', ponder: 'b-ask' }

  // ---- DOM（HTML 里一次性建好，这里只抓引用）----
  const stage = document.getElementById('whale-stage')
  const whaleEl = document.getElementById('whale')
  const tailEl = document.querySelector('.whale-tail')
  const bubbleEl = document.getElementById('bubble')
  const hintEl = document.getElementById('hint-dots')
  const fxEl = document.getElementById('fx')
  if (!stage || !whaleEl || !tailEl || !bubbleEl || !hintEl || !fxEl) return

  // apiBase：URL 参数 ?api= 优先（C# 宿主会传完整后端地址），缺省走同源
  const apiBase = (new URLSearchParams(location.search).get('api') || '/api/deskpet').replace(/\/+$/, '')

  // ---- 运行时状态 ----
  /* ⭐⭐ 2026-11-09 小窗跟随（主人：「粉色小鱼就很流畅，把美术轨迹整套搬到它身上」）
   *  ──────────────────────────────────────────────────────────────
   *  以前这个页面跑在**整块工作区**的透明窗里（2388×1583 物理，每帧要重合成
   *  14.4MB 的逐像素 alpha 表面）。现在窗口只是一块 360×260 的**视口**，由宿主
   *  每 8ms 跟着鱼走。
   *
   *  🔴 关键：**画布仍然是整屏虚拟坐标**（VW×VH），不是窗口大小。
   *     这样轨迹（HOME_RX/HOME_T、GOTO_SPEED、所有缓动）和美术一个字都不用改，
   *     只是每帧把整块画布平移，让鱼落在视口里（见 frame() 末尾的 FOLLOW 段）。
   *     full 模式（?follow=0）时 VW/VH 就等于真实视口 ⇒ 行为与老版本完全一致。 */
  const QS = new URLSearchParams(location.search)
  const VW = Number(QS.get('vw')) || innerWidth
  const VH = Number(QS.get('vh')) || innerHeight
  const FOLLOW = QS.get('follow') !== '0'
  const rootEl = document.getElementById('whale-root')
  if (FOLLOW && rootEl) {
    rootEl.style.left = '0'
    rootEl.style.top = '0'
    rootEl.style.right = 'auto'
    rootEl.style.bottom = 'auto'
    rootEl.style.width = VW + 'px'
    rootEl.style.height = VH + 'px'
  }

  const st = {
    on: true,
    mode: 'home',
    modeTime: 0,               // 当前 mode 已持续秒数
    x: VW / 2,                 // 逻辑位置（CSS px，不含浮动/抖动等视觉偏移）
    y: VH / 2,
    visX: VW / 2,              // 视觉位置 = 逻辑 + 偏移；画特效/摆气泡都用它
    visY: VH / 2,
    facing: 1,                 // 1 朝右 / -1 朝左（scaleX 翻转）
    anchor: { x: VW / 2, y: VH / 2 },  // home/think 锚点（角色头部附近，见 applyState）
    target: null,              // goto/work 目标（已按 physW 换算成 CSS px）
    bumps: 1,                  // ⭐ 碰撞次数：Click clicks:2 ⇒ 2（啄击周期加倍密）
    text: '',
    physW: 0,                  // 物理屏宽，缺省 0 ⇒ scale 按 1 算
    entry: { x: 0, y: 0 },     // 进入当前 mode 的位置：fail 下沉 / wait 悬浮的基准
    /* ponder（小小鱼思考中）的随机徘徊目标 */
    wander: null,
    wanderUntil: 0,
    tailPhase: 0,
    tailAmp: 10,
    workClose: null,           // work 里"刚好到位"的时刻；null = 还在路上
    workDir: { x: 1, y: 0 },
    lastPeckPhase: 0,
    bubbleKey: '',
    bubbleShownAt: 0,
  }
  let tGlobal = 0
  let gotData = false
  let failLogged = false
  let pollN = 0

  /* ⭐ 2026-10-31 运行时自白：把页面真实状态回报给插件（diag 里看）。
   *  "页面活着（轮询在跑）但屏幕上没鱼"这种案子，盲猜不如让它自己交代：
   *  fetch 成没成、visibilityState（被遮挡会被 Chromium 标 hidden）、
   *  rAF 帧数（渲染循环死活）、实际坐标、窗口大小、报错。 */
  let rafTicks = 0
  let lastErr = ''
  window.addEventListener('error', (e) => { lastErr = String((e && e.message) || e).slice(0, 160) })
  let dbgSince = 0
  function reportDebug() {
    const now = Date.now()
    if (now - dbgSince < 2000) return
    dbgSince = now
    const ticks = rafTicks
    rafTicks = 0
    const gj34 = g34, gj100 = g100, gjmax = Math.round(maxGap)
    g34 = 0; g100 = 0; maxGap = 0
    try {
      fetch(apiBase + '/pet/whale/debug', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          gotData, on: st.on, mode: st.mode,
          x: Math.round(st.x), y: Math.round(st.y),
          ax: Math.round(st.anchor.x), ay: Math.round(st.anchor.y),
          iw: innerWidth, ih: innerHeight, dpr: Number(window.devicePixelRatio) || 1,
          rafPer2s: ticks, j34: gj34, j100: gj100, jmax: gjmax,
          vis: document.visibilityState, err: lastErr,
        }),
      }).catch(() => { })
    } catch { }
  }

  function scale() {
    if (st.physW > 0) return VW / st.physW
    // 🔴 后端没给 physW 时（V1 恒为 0）：per-monitor DPI aware 窗口里
    //    physical = CSS × devicePixelRatio，即 css = phys / dpr。
    //    本机 166.67% 缩放，按 1 算目标点会偏出 1.67 倍（实测踩过）。
    const dpr = Number(window.devicePixelRatio) || 1
    return 1 / dpr
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v
  }

  function rand(n) {
    return (Math.random() * 2 - 1) * n
  }

  function truncate(s, n) {
    const chars = Array.from(s)   // 按码点切，中文/emoji 不会被切成半个字
    return chars.length > n ? chars.slice(0, n).join('') + '…' : s
  }

  /* ════════════════ 轮询 ════════════════ */

  function poll() {
    const started = Date.now()
    const ctl = new AbortController()
    const abortTimer = setTimeout(() => ctl.abort(), 1500)  // 挂死的请求不许堵住轮询链
    /* ⭐ 运行时自白搭轮询的顺风车（GET 查询串，无预检，轮询活着就一定送到）：
     *  每 8 拍带一次全量状态。服务端记进 diag —— "页面活但屏幕没鱼"靠它定案。 */
    pollN++
    let dbgQ = ''
    if (pollN % 8 === 1) {
      try {
        dbgQ = '&dbg=' + encodeURIComponent(JSON.stringify({
          v: 6, gotData, on: st.on, mode: st.mode,
          x: Math.round(st.x), y: Math.round(st.y),
          ax: Math.round(st.anchor.x), ay: Math.round(st.anchor.y),
          iw: innerWidth, ih: innerHeight, dpr: Number(window.devicePixelRatio) || 1,
          raf2: rafTicks, vis: document.visibilityState, err: lastErr,
        }))
      } catch { }
    }
    // ⭐ v0.5.23 实时位置（每拍都带，两个数字）：任务机等小小鱼游到位再执行
    //  真实点击/输入。顺手把包围盒+当前目标报给宿主（C# 按"目标点周围放行"
    //  让合成点击穿透小小鱼，不然她的身体会吃掉真实点击——动作演戏）。
    try {
      window.chrome.webview.postMessage('whale:box:' + JSON.stringify({
        x: Math.round(st.visX - 34), y: Math.round(st.visY - 24), w: 68, h: 48,
        dpr: Number(window.devicePixelRatio) || 1,
        tx: st.target ? Math.round(st.target.x) : 0,
        ty: st.target ? Math.round(st.target.y) : 0,
        tv: st.target ? 1 : 0,
      }))
    } catch { }
    fetch(apiBase + '/pet/whale?poll=' + pollN + '&px=' + Math.round(st.x) + '&py=' + Math.round(st.y) + dbgQ, { cache: 'no-store', signal: ctl.signal })
      .then(r => {
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      })
      .then(applyState)
      .catch(() => {
        // 失败静默忽略；只在第一次失败打一条，之后彻底闭嘴（不许刷 console）
        if (!failLogged) {
          failLogged = true
          console.warn('[whale] 后端不可达，静默降级为居中待机')
        }
      })
      .then(() => {
        clearTimeout(abortTimer)
        reportDebug()   // ⭐ 每 250ms 顺手报一次（内部 2s 限频）
        setTimeout(poll, Math.max(0, POLL_MS - (Date.now() - started)))  // 保持 250ms 节奏
      })
  }

  function applyState(data) {
    if (!data || typeof data !== 'object') return
    gotData = true
    st.on = data.on !== false
    if (!st.on) return   // 关闭时只负责淡出停住，其余字段不用看
    st.physW = (typeof data.physW === 'number' && data.physW > 0) ? data.physW : 0
    /* petX/petY 未知时后端给 null（不是 0）——null 时页面保持原锚点不动。
     * 🔴 v0.5.16 主人把小鱼放左上角 ⇒ 小小鱼不跟随：原来的守卫还有半句
     *  (petX > 0 || petY > 0)，本意挡"未知按 0 算"的垃圾，但**负数是合法
     *  位置**（小鱼拖出左上/顶边，窗口原点必为负）⇒ 整条锚点更新被误杀，
     *  小小鱼冻在旧位置。改成：是数字就认，负数交给下面的钳制。 */
    if (typeof data.petX === 'number' && typeof data.petY === 'number') {
      /* 🔴 2026-10-31 真机踩坑两连：
       *  ① 桌宠贴屏幕顶时锚点是负数 ⇒ 整条鱼游出屏幕外（"动画没出现"）。
       *  ② posFile 锚点是宠物**窗口**左上角附近，角色本体画在窗口中部 ——
       *    按锚点绕游会绕到窗口角落的空白处（"离得太远/看不见"）。
       *  ⇒ 现在锚点从窗口角挪到角色本体（头部下方身侧，实测偏移 +200/+350 DIP），
       *    并双向钳进窗口内（贴底时不会沉到任务栏后面）。 */
      st.anchor.x = Math.min(Math.max(data.petX + 200, 60), Math.max(60, VW - 80))
      st.anchor.y = Math.min(Math.max(data.petY + 350, 60), Math.max(60, VH - 80))
    }
    if (typeof data.x === 'number' && typeof data.y === 'number') {
      const s = scale()
      st.target = { x: data.x * s, y: data.y * s }
    }
    st.text = typeof data.text === 'string' ? data.text : ''
    st.bumps = (data.bumps === 2) ? 2 : 1   // ⭐ 双击 = 连碰两下（啄击周期加倍密）
    // step/total 这层暂不展示：进度语义归文字和宿主，别在这儿自作主张画进度条
    setMode(MODES.has(data.mode) ? data.mode : 'home')
  }

  function setMode(m) {
    if (m === st.mode) return
    st.mode = m
    st.modeTime = 0
    st.entry.x = st.x   // 记入场点：fail 下沉 / wait 悬浮 / interrupted 抖动都以它为基准
    st.entry.y = st.y
    st.workClose = null
    st.lastPeckPhase = 0
    st.peckCount = 0
    st.wander = null    // ponder 换场重挑徘徊点
    st.bubbleKey = ''   // 强制气泡按新模式重建（glyph/配色可能变了）
  }

  /* ════════════════ 位移 ════════════════ */

  function farFromTarget() {
    const tgt = st.target || st.anchor
    return Math.hypot(tgt.x - st.x, tgt.y - st.y) > 6
  }

  function tickMove(dt) {
    const prevX = st.x
    if (st.mode === 'goto' || st.mode === 'return' || (st.mode === 'work' && farFromTarget())) {
      const tgt = st.target || st.anchor
      const dx = tgt.x - st.x
      const dy = tgt.y - st.y
      const dist = Math.hypot(dx, dy)
      if (dist > 0.5) {
        // 接近目标适当减速（主人要的"笨拙可爱"：到位前先收油门，不是匀速撞上去）
        const step = Math.min(dist, GOTO_SPEED * dt * (0.35 + 0.65 * Math.min(1, dist / 240)))
        st.x += dx / dist * step
        st.y += dy / dist * step
      }
    } else {
      const d = desiredHover()
      /* 缓动衔接：mode 切换/锚点移动都不许瞬移。ponder 游得从容些（k 小）。 */
      const k = 1 - Math.exp(-dt * (st.mode === 'ponder' ? 1.5 : 4))
      st.x += (d.x - st.x) * k
      st.y += (d.y - st.y) * k
    }
    const vx = st.x - prevX
    // 带死区才翻转：椭圆端点附近 vx≈0，没死区会在原地高频抽搐换向
    if (Math.abs(vx) > 0.4) st.facing = vx > 0 ? 1 : -1
  }

  function homePos(tt) {
    return {
      x: st.anchor.x + Math.cos(tt / HOME_T * Math.PI * 2) * HOME_RX,
      y: st.anchor.y + Math.sin(tt / HOME_T * Math.PI * 2) * HOME_RY,
    }
  }

  /* ponder 的徘徊点：屏幕中央区（水平居中、垂直略偏上）内随机挑，
   * 每 2~4 秒换一个目标 ——「随机游来游去」就是这么来的。 */
  function centerWander() {
    const cx = VW / 2
    const cy = VH * 0.42
    const rx = Math.max(90, VW * 0.16)
    const ry = Math.max(60, VH * 0.15)
    if (!st.wander || tGlobal >= st.wanderUntil) {
      st.wander = {
        x: clamp(cx + (Math.random() * 2 - 1) * rx, 60, Math.max(80, VW - 90)),
        y: clamp(cy + (Math.random() * 2 - 1) * ry, 60, Math.max(80, VH - 110)),
      }
      st.wanderUntil = tGlobal + 2.2 + Math.random() * 2.2
    }
    return st.wander
  }

  function desiredHover() {
    const m = st.mode
    const t = st.modeTime
    if (m === 'home') return homePos(t)
    if (m === 'ponder') return centerWander()
    if (m === 'think') return { x: st.anchor.x, y: st.anchor.y }
    if (m === 'wait') return { x: st.entry.x, y: st.entry.y }   // "原地"：停在进入 wait 的位置
    if (m === 'done') return t < DONE_T ? { x: st.entry.x, y: st.entry.y } : homePos(t - DONE_T)
    if (m === 'fail') return { x: st.entry.x, y: st.entry.y + Math.min(10, t * 10) }  // 1 秒沉 10px 后停住
    /* 🔴 2026-10-31 主人令：双击取消后小鱼要**回到身边**——抖 0.8 秒表达"收到"，
     *  然后立刻往桌宠游（原来停在原地干等 12 秒才归位）。 */
    if (m === 'interrupted') {
      return t < SHAKE_T ? { x: st.entry.x, y: st.entry.y } : homePos(t - SHAKE_T)
    }
    if (m === 'work' || m === 'goto' || m === 'return') {
      // 已到位但 mode 还没切走：钉在目标点上等。
      // 落回默认分支会被缓动拽向 home 锚点 —— work 啄击会啄空，goto 会漂移。
      const tgt = st.target
      return tgt ? { x: tgt.x, y: tgt.y } : { x: st.entry.x, y: st.entry.y }
    }
    return { x: st.anchor.x, y: st.anchor.y }
  }

  /* 视觉偏移：只改"看起来在哪"，绝不写回逻辑坐标 */
  function computeOffsets() {
    let ox = 0
    let oy = 0
    const m = st.mode
    const approaching = m === 'work' && farFromTarget()
    // 浮动一律用全局时钟取相位：换 mode 的瞬间相位连续，不会"咯噔"一下
    if (m === 'goto' || m === 'return' || approaching) {
      oy += Math.sin(tGlobal * Math.PI * 2 * 0.9) * 7
    } else if (m === 'think') {
      oy += Math.sin(tGlobal * Math.PI * 2 * 0.5) * 6
    } else if (m === 'ponder') {
      oy += Math.sin(tGlobal * Math.PI * 2 * 0.6) * 6
    } else if (m === 'wait') {
      oy += Math.sin(tGlobal * Math.PI * 2 * 0.7) * 4
    } else if (m === 'home' || (m === 'done' && st.modeTime >= DONE_T)) {
      oy += Math.sin(tGlobal * Math.PI * 2 * 0.5) * 3
    }
    if (m === 'interrupted' && st.modeTime < SHAKE_T) {
      // 线性衰减到 0，抖完是滑停，不会戛然而止
      ox += Math.sin(st.modeTime * 55) * 9 * (1 - st.modeTime / SHAKE_T)
    }
    if (m === 'work' && !approaching) {
      const tgt = st.target || st.anchor
      const dx = tgt.x - st.x
      const dy = tgt.y - st.y
      const d = Math.hypot(dx, dy)
      // 目标和身体重合时分母会是 0，沿用上次方向兜底
      if (d > 0.5) {
        st.workDir.x = dx / d
        st.workDir.y = dy / d
      }
      if (st.workClose === null) st.workClose = tGlobal   // 刚到位，啄击从现在起拍
      // ⭐ v0.5.28 主人报"动画在一直点击"：啄击原来无限循环。改成只碰
      //  bumps 下（1=单击一下，2=双击两下），碰完就安分悬停。
      //  悬停位 = 目标上方 34px——身体不盖住刚点过的元素（"停在输入框附近"）。
      const peckCycle = st.bumps === 2 ? PECK_CYCLE * 0.55 : PECK_CYCLE
      const phase = ((tGlobal - st.workClose) % peckCycle) / peckCycle
      if (phase < st.lastPeckPhase) st.peckCount = (st.peckCount || 0) + 1
      const peckOn = (st.peckCount || 0) < st.bumps
      const s = peckOn ? Math.sin(phase * Math.PI) : 0   // 0→1→0：前冲再弹回
      if (peckOn && phase < st.lastPeckPhase) spawnRipple(st.visX + st.facing * BEAK_DX, st.visY + BEAK_DY)
      st.lastPeckPhase = phase
      oy += s * PECK_DIST   // 悬停在目标上方 ⇒ 啄击直冲下方目标（方向由悬停位保证）
    }
    return { x: ox, y: oy }
  }

  /* ════════════════ 尾巴 ════════════════ */

  function tickTail(dt) {
    let freq = 1.2
    let amp = 10
    switch (st.mode) {
      case 'goto': case 'return': freq = 2.2; amp = 16; break
      case 'work': freq = 2.6; amp = 12; break
      case 'think': freq = 0.8; amp = 8; break
      case 'ponder': freq = 1.4; amp = 11; break
      case 'wait': freq = 1.0; amp = 7; break
      case 'interrupted': freq = 4.2; amp = 20; break
      case 'done': freq = 2.2; amp = 14; break
      case 'fail': freq = 0; amp = 0; break
    }
    // 幅度渐变过渡，切 mode 时尾巴角度不跳；相位连续累加，只改快慢
    st.tailAmp += (amp - st.tailAmp) * Math.min(1, dt * 5)
    st.tailPhase += Math.PI * 2 * freq * dt
    const ang = Math.sin(st.tailPhase) * st.tailAmp
    tailEl.setAttribute('transform', 'rotate(' + ang.toFixed(2) + ' ' + TAIL_PIVOT + ')')
  }

  /* ════════════════ 特效：水泡 / 涟漪 ════════════════ */

  const waters = []
  const ripples = []
  let idleBubbleTimer = 1.5   // 待机系（home/think/wait/done 尾声）的冒泡倒计时
  let swimBubbleTimer = 0.6   // 游动系（goto/return/work 赶路）的冒泡倒计时

  function spawnWater(x, y) {
    if (waters.length >= WATER_MAX) {
      const old = waters.shift()
      old.el.remove()
    }
    const el = document.createElement('div')
    el.className = 'water'
    fxEl.appendChild(el)
    waters.push({ el, x, y, vy: 26 + Math.random() * 18, life: 2.4 + Math.random() * 1.6, age: 0, seed: Math.random() * 6.28 })
  }

  function spawnRipple(x, y) {
    if (ripples.length >= RIPPLE_MAX) {
      const old = ripples.shift()
      old.el.remove()
    }
    const el = document.createElement('div')
    el.className = 'ripple'
    fxEl.appendChild(el)
    ripples.push({ el, x, y, age: 0 })
  }

  function maybePeckRipple() { /* v0.5.28：涟漪已并入 computeOffsets（碰数计次在一起） */ }

  function tickFx(dt) {
    const approaching = st.mode === 'work' && farFromTarget()
    if (st.mode === 'home' || st.mode === 'think' || st.mode === 'ponder' || st.mode === 'wait' ||
        (st.mode === 'done' && st.modeTime >= DONE_T)) {
      idleBubbleTimer -= dt
      if (idleBubbleTimer <= 0) {
        spawnWater(st.visX - st.facing * 24 + rand(14), st.visY - 30)
        idleBubbleTimer = 2 + Math.random() * 2   // 每 2~4 秒一个
      }
    } else if (st.mode === 'goto' || st.mode === 'return' || approaching) {
      swimBubbleTimer -= dt
      if (swimBubbleTimer <= 0) {
        // 往游动反方向偏才像"划水"，冒在脸前面就穿帮了
        spawnWater(st.visX - st.facing * (WHALE_W / 2 + 4), st.visY + rand(14))
        swimBubbleTimer = 0.6 + Math.random() * 0.8
      }
    }
    for (let i = waters.length - 1; i >= 0; i--) {
      const b = waters[i]
      b.age += dt
      b.y -= b.vy * dt
      b.x += Math.sin(b.age * 3 + b.seed) * 12 * dt   // 左右轻摆，直线上飘太死板
      const k = b.age / b.life
      if (k >= 1 || b.y < -20) {   // 出屏/到期立刻回收，绝不留僵尸节点
        b.el.remove()
        waters.splice(i, 1)
        continue
      }
      b.el.style.transform = 'translate(' + (b.x - 5).toFixed(2) + 'px,' + (b.y - 5).toFixed(2) + 'px)'
      b.el.style.opacity = (0.75 * (1 - k)).toFixed(3)
    }
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i]
      r.age += dt
      const k = r.age / 0.6
      if (k >= 1) {
        r.el.remove()
        ripples.splice(i, 1)
        continue
      }
      const s = 0.25 + k * 1.15
      r.el.style.transform = 'translate(' + (r.x - 20).toFixed(2) + 'px,' + (r.y - 20).toFixed(2) + 'px) scale(' + s.toFixed(3) + ')'
      r.el.style.opacity = (0.85 * (1 - k)).toFixed(3)
    }
  }

  /* ════════════════ 气泡 ════════════════ */

  function tickBubble() {
    const glyph = MODE_GLYPH[st.mode] || ''
    const persistent = PERSISTENT.has(st.mode)
    let content = st.text ? st.text.replace(/\s+/g, ' ').trim() : ''
    if (!content) content = glyph
    let show = !!content
    if (show && !persistent && tGlobal - st.bubbleShownAt > 3) show = false
    const key = st.mode + '|' + content
    if (show) {
      if (key !== st.bubbleKey) {
        bubbleEl.textContent = truncate(content, BUBBLE_MAX_CHARS)
        const cls = BUBBLE_CLASS[st.mode]
        bubbleEl.className = cls ? 'show ' + cls : 'show'
        st.bubbleShownAt = tGlobal
        st.bubbleKey = key
      }
      // 贴边留 150px：气泡自身宽的一半不止，贴到 0 会切出屏幕
      const bx = clamp(st.visX + st.facing * 8, 150, Math.max(150, VW - 150))
      bubbleEl.style.transform = 'translate(' + bx.toFixed(1) + 'px,' + (st.visY - WHALE_H / 2 - 8).toFixed(1) + 'px) translate(-50%,-100%)'
    } else if (st.bubbleKey !== '') {
      bubbleEl.className = ''   // 摘掉 show ⇒ 交给 CSS transition 淡出
      st.bubbleKey = ''
    }
    if (st.mode === 'wait') {
      // 黄色"…"脉冲：透明度 JS 每帧直写，别加 CSS transition 打架
      hintEl.style.opacity = (0.45 + 0.35 * Math.sin(tGlobal * Math.PI)).toFixed(3)
      hintEl.style.transform = 'translate(' + (st.visX + st.facing * 46).toFixed(1) + 'px,' + (st.visY - WHALE_H / 2 - 4).toFixed(1) + 'px)'
    } else if (hintEl.style.opacity !== '0') {
      hintEl.style.opacity = '0'
    }
  }

  /* ════════════════ 主循环 ════════════════ */

  function render(off) {
    // done 前 1.5 秒开心摇摆：绕自身中心小幅 rotate，摆完自然归零
    const rot = (st.mode === 'done' && st.modeTime < DONE_T)
      ? Math.sin(st.modeTime * Math.PI * 2 * 1.3) * 9
      : 0
    whaleEl.style.transform =
      'translate(' + (st.x + off.x - WHALE_W / 2).toFixed(2) + 'px,' +
      (st.y + off.y - WHALE_H / 2).toFixed(2) + 'px)' +
      ' scaleX(' + st.facing + ')' +
      (rot ? ' rotate(' + rot.toFixed(2) + 'deg)' : '')
    stage.classList.toggle('is-wait', st.mode === 'wait')
  }

  let last = performance.now()
  let lastFollowPost = 0   // ⭐ P0：跟随坐标上报节流（30Hz）
  /* ⭐ 掉帧计数（2026-10-31 主人报"拖动时有点卡"）：帧间隔 >34ms = 至少掉一帧，
   *  >100ms = 明显卡顿，maxGap 记最大间隔；reportDebug 每 2 秒取走并清零。
   *  拖着桌宠晃两下：j34 每 ~500ms 蹿一次 ⇒ 宿主置顶回推的锅实锤；
   *  全程随机掉 ⇒ 合成器/显卡忙，另案。 */
  let g34 = 0, g100 = 0, maxGap = 0
  function frame(now) {
    requestAnimationFrame(frame)
    rafTicks++   // ⭐ 渲染循环心跳（occlusion 时会停 ⇒ diag 里 rafPer2s=0 就是铁证）
    const gap = now - last
    last = now
    if (gap > 34) g34++
    if (gap > 100) g100++
    if (gap > maxGap) maxGap = gap
    const dt = Math.min(0.05, gap / 1000)   // 标签页切回来 dt 会巨大，必须掐掉
    // 淡出挂在这里而不是 render：on=false 时后面全停，只有这一行还活着
    stage.classList.toggle('is-off', !st.on)
    if (!st.on) return   // 停住：状态一个都不推进，冻在原地
    tGlobal += dt
    st.modeTime += dt
    tickMove(dt)
    const off = computeOffsets()
    st.visX = st.x + off.x
    st.visY = st.y + off.y
    maybePeckRipple()
    tickTail(dt)
    tickFx(dt)
    tickBubble()
    render(off)
    /* ⭐⭐ 2026-11-09 小窗跟随：把整块虚拟画布平移，让鱼正好落在视口里；
     *  再把鱼在**虚拟画布**里的坐标报给宿主，宿主负责把窗口挪过去。
     *  ⚠️ 这里用的 innerWidth/innerHeight 是**真实视口**（360×260），不是 VW/VH。
     *  ⚠️ 上报的必须是虚拟坐标 —— 报视口坐标会随窗口移动而变，形成自激振荡。
     *  ⭐ P0（2026-11-09）：坐标上报 60Hz → 30Hz。画面本身仍是 60fps
     *  （transform 每帧都算，鱼在窗口里始终平滑），只把"挪窗口"这件事减半——
     *  每次 SetWindowPos 都要占用宿主的 UI 线程，减半就是给渲染让路。 */
    if (FOLLOW) {
      const ox = st.visX - innerWidth / 2
      const oy = st.visY - innerHeight * 0.62
      if (rootEl) rootEl.style.transform = 'translate(' + (-ox).toFixed(2) + 'px,' + (-oy).toFixed(2) + 'px)'
      if (now - lastFollowPost >= 33) {
        lastFollowPost = now
        try {
          window.chrome.webview.postMessage('whale:pos:' + Math.round(st.visX) + ',' + Math.round(st.visY))
        } catch { }
      }
    }
  }

  // ⭐ v0.5.23 双击小小鱼 = 取消当前任务（主人定的交互）。
  //  小小鱼身上 WM_NCHITTEST 放行（C# 按 whale:box 放行），双击事件能到本页，
  //  转发给宿主 → 宿主 POST /pet/task/interrupt（跟双击桌宠同一闸）。
  window.addEventListener('dblclick', () => {
    try { window.chrome.webview.postMessage('whale:dblclick') } catch { }
  })

  addEventListener('resize', () => {
    // 纯浏览器打开（没后端）时窗口一变，鲸鱼会悬在老地方 ⇒ 跟着新中心重摆
    if (!gotData) {
      st.anchor.x = VW / 2
      st.anchor.y = VH / 2
      st.x = st.anchor.x
      st.y = st.anchor.y
    }
  })

  poll()
  requestAnimationFrame(frame)
  // 仓库自证惯例（同 pet.js 的 __petBooted）：跑到这行 = 整份脚本没中途炸掉
  window.__whaleBooted = true
})()
