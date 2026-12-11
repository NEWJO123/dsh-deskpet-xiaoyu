// lib/pet-video-probe.mjs —— 通用 HTML5 <video> 探针（纯逻辑，可离线单测）
// ============================================================================
// 目的：不再靠“窗口 ROI + 猜播放器位置”截画面。
//   · 在页面里找**当前真正在播的 <video> 元素**（含 iframe / shadow DOM）；
//   · 读出视频元素自己的 rect / currentTime / duration / paused / readyState；
//   · 只把 video rect 交给截图，不把浏览器工具栏、推荐栏、广告截进去；
//   · 给每次采集打上 videoKey + 进度证明，后续事实层只吃可验证的帧。
//
// 边界：
//   · 只读：不点击、不注入操作、不改页面；
//   · 找不到视频或拿不到元素位置 ⇒ 明确失败，不猜；
//   · 所有解析/校验函数都不抛，调用方拿到的永远是对象。
// ============================================================================

export const VIDEO_PROBE_SCHEMA = 'deskpet-video-probe/v1'

const clean = (v, n = 240) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const num = (v, fb = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}
const clamp01 = (v) => Math.max(0, Math.min(1, num(v, 0)))
const round2 = (v) => Math.round(num(v, 0) * 100) / 100

function cleanRanges(raw) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  for (const r of list) {
    const start = Math.max(0, num(r?.start ?? r?.startTime, 0))
    const end = Math.max(0, num(r?.end ?? r?.endTime, 0))
    if (end > start) out.push({ start: round2(start), end: round2(end) })
  }
  return out.sort((a, b) => a.start - b.start).slice(0, 12)
}

function rangesCover(ranges, durationSec) {
  const dur = num(durationSec, 0)
  if (!(dur > 0) || !ranges.length) return false
  let end = 0
  for (const r of ranges) {
    if (r.start > end + 1.25) break
    end = Math.max(end, r.end)
    if (end >= dur - 1.25) return true
  }
  return false
}

/**
 * 页面内执行的探针表达式。
 * 返回 JSON 字符串，避免 CDP 对象序列化差异。
 *
 * 选片规则（通用，不依赖任何站点选择器）：
 *   1. 收集所有可见 <video>（递归 iframe / shadowRoot）；
 *   2. 面积越大越优先；正在播放的权重更高；readyState 越高越优先；
 *   3. 选中的元素带 rect（视口坐标 + 页面坐标）和播放状态。
 */
export function buildVideoProbeExpression() {
  return `(() => {
  const out = [];
  const roots = [];
  const seen = typeof WeakSet === 'function' ? new WeakSet() : null;
  const visit = (root, ox, oy, depth) => {
    if (!root || depth > 4) return;
    try { if (seen && seen.has(root)) return; if (seen) seen.add(root); } catch (e) { }
    let videos = [];
    try { videos = Array.from(root.querySelectorAll ? root.querySelectorAll('video') : []); } catch (e) { }
    for (let i = 0; i < videos.length && out.length < 60; i++) {
      const v = videos[i];
      let r = null;
      try { r = v.getBoundingClientRect(); } catch (e) { }
      if (!r || !Number.isFinite(r.left) || !Number.isFinite(r.top)) continue;
      const w = Math.max(0, Number(r.width) || 0);
      const h = Math.max(0, Number(r.height) || 0);
      if (w < 64 || h < 36) continue;
      let st = null;
      try { st = root.defaultView ? root.defaultView.getComputedStyle(v) : null; } catch (e) { }
      const visible = !st || (st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity || 1) > 0.01);
      if (!visible) continue;
      let cur = 0, dur = 0, paused = true, ready = 0, seeking = false, ended = false, muted = false, rate = 1;
      let vw = 0, vh = 0, mediaKeys = false;
      const seekable = [];
      const buffered = [];
      try { cur = Number(v.currentTime) || 0; } catch (e) { }
      try { dur = Number(v.duration) || 0; } catch (e) { }
      try { paused = Boolean(v.paused); } catch (e) { }
      try { ready = Number(v.readyState) || 0; } catch (e) { }
      try { seeking = Boolean(v.seeking); } catch (e) { }
      try { ended = Boolean(v.ended); } catch (e) { }
      try { muted = Boolean(v.muted); } catch (e) { }
      try { rate = Number(v.playbackRate) || 1; } catch (e) { }
      try { vw = Number(v.videoWidth) || 0; } catch (e) { }
      try { vh = Number(v.videoHeight) || 0; } catch (e) { }
      try { mediaKeys = Boolean(v.mediaKeys); } catch (e) { }
      const readRanges = (obj, target) => {
        try {
          const n = Math.min(12, Number(obj && obj.length) || 0);
          for (let ri = 0; ri < n; ri++) {
            const a = Number(obj.start(ri)), b = Number(obj.end(ri));
            if (Number.isFinite(a) && Number.isFinite(b) && b > a) target.push({ start: a, end: b });
          }
        } catch (e) { }
      };
      readRanges(v.seekable, seekable);
      readRanges(v.buffered, buffered);
      const src = String(v.currentSrc || v.src || '');
      const srcKind = /^blob:/i.test(src) ? 'blob' : (/^https?:/i.test(src) ? 'http' : (/^file:/i.test(src) ? 'file' : (src ? 'other' : 'none')));
      const pageUrl = String(location.href || '');
      const stableKey = srcKind === 'http' ? src
        : (srcKind === 'blob'
          ? 'page:' + pageUrl + '#~' + Math.round(dur || 0) + 'x' + vw + 'x' + vh
          : 'page:' + pageUrl);
      const area = w * h;
      const score = area * (paused ? 1 : 1.35) * (ready >= 2 ? 1.1 : 0.8);
      out.push({
        index: out.length,
        videoKey: stableKey,
        srcKey: src,
        srcKind: srcKind,
        stableKey: stableKey,
        src: src,
        poster: String(v.poster || ''),
        currentTime: Math.max(0, cur),
        duration: Math.max(0, dur),
        paused: paused,
        readyState: ready,
        seeking: seeking,
        ended: ended,
        muted: muted,
        playbackRate: rate,
        videoWidth: vw,
        videoHeight: vh,
        mediaKeys: mediaKeys,
        seekable: seekable,
        buffered: buffered,
        rect: {
          x: Number(r.left) + ox,
          y: Number(r.top) + oy,
          w: w,
          h: h,
          pageX: Number(r.left) + ox + (Number(window.scrollX) || 0),
          pageY: Number(r.top) + oy + (Number(window.scrollY) || 0)
        },
        area: area,
        score: score
      });
    }
    let frames = [];
    try { frames = Array.from(root.querySelectorAll ? root.querySelectorAll('iframe') : []); } catch (e) { }
    for (let i = 0; i < frames.length && i < 12; i++) {
      try {
        const f = frames[i];
        const fr = f.getBoundingClientRect();
        const doc = f.contentDocument;
        if (doc) visit(doc, ox + (Number(fr.left) || 0), oy + (Number(fr.top) || 0), depth + 1);
      } catch (e) { }
    }
    let all = [];
    try { all = Array.from(root.querySelectorAll ? root.querySelectorAll('*') : []); } catch (e) { }
    for (let i = 0; i < all.length && i < 400; i++) {
      try { if (all[i].shadowRoot) visit(all[i].shadowRoot, ox, oy, depth + 1); } catch (e) { }
    }
  };
  try { visit(document, 0, 0, 0); } catch (e) { }
  out.sort((a, b) => b.score - a.score);
  const best = out[0] || null;
  const meta = (() => {
    const one = (sel) => { try { return document.querySelector(sel); } catch (e) { return null; } };
    const attr = (el, name) => { try { return el ? String(el.getAttribute(name) || '') : ''; } catch (e) { return ''; } };
    const content = (sel) => attr(one(sel), 'content');
    let ld = null;
    try {
      const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 8);
      for (const s of scripts) {
        try {
          const j = JSON.parse(s.textContent || '');
          const list = Array.isArray(j) ? j : (Array.isArray(j['@graph']) ? j['@graph'] : [j]);
          for (const x of list) {
            if (!x || typeof x !== 'object') continue;
            const t = String(x['@type'] || '');
            if (/VideoObject|Movie|Episode|CreativeWork/i.test(t)) { ld = x; break; }
          }
        } catch (e) { }
        if (ld) break;
      }
    } catch (e) { }
    const author = (ld && (ld.author || ld.creator)) || null;
    const authorName = typeof author === 'string' ? author
      : (Array.isArray(author) ? String(author[0]?.name || '') : String(author?.name || ''));
    return {
      pageTitle: String(document.title || ''),
      ogTitle: content('meta[property="og:title"]'),
      ogDescription: content('meta[property="og:description"]'),
      description: content('meta[name="description"]'),
      author: String(content('meta[name="author"]') || content('meta[property="article:author"]') || authorName || ''),
      siteName: content('meta[property="og:site_name"]'),
      jsonLdName: ld ? String(ld.name || '') : '',
      jsonLdDescription: ld ? String(ld.description || '') : ''
    };
  })();
  let pageVisible = true;
  try { pageVisible = document.visibilityState === 'visible'; } catch (e) { }
  return JSON.stringify({
    schema: '${VIDEO_PROBE_SCHEMA}',
    ok: true,
    url: String(location.href || ''),
    title: String(document.title || ''),
    pageVisible: pageVisible,
    viewport: (() => {
      try {
        return {
          width: Number(window.innerWidth) || 0,
          height: Number(window.innerHeight) || 0,
          dpr: Number(window.devicePixelRatio) || 1
        };
      } catch (e) { return { width: 0, height: 0, dpr: 1 }; }
    })(),
    hasVideo: Boolean(best),
    videosCount: out.length,
    selectedIndex: best ? best.index : -1,
    videoKey: best ? best.videoKey : '',
    srcKey: best ? best.srcKey : '',
    srcKind: best ? best.srcKind : 'none',
    stableKey: best ? best.stableKey : '',
    videoWidth: best ? best.videoWidth : 0,
    videoHeight: best ? best.videoHeight : 0,
    mediaKeys: best ? best.mediaKeys : false,
    seekable: best ? best.seekable : [],
    buffered: best ? best.buffered : [],
    currentTime: best ? best.currentTime : 0,
    duration: best ? best.duration : 0,
    paused: best ? best.paused : true,
    readyState: best ? best.readyState : 0,
    seeking: best ? best.seeking : false,
    ended: best ? best.ended : false,
    muted: best ? best.muted : false,
    playbackRate: best ? best.playbackRate : 1,
    rect: best ? best.rect : { x: 0, y: 0, w: 0, h: 0, pageX: 0, pageY: 0 },
    metadata: meta
  });
})()`
}

/**
 * 预扫准备：把选中的 <video> 存到 window 句柄，保存原播放状态，然后暂停。
 * 只用于“暂停时预扫”；调用方必须在 finally 里执行 restore。
 */
export function buildScanPrepareExpression(selectedIndex = 0, srcKey = '') {
  return `(() => {
  try {
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
    const visible = (v) => {
      try {
        const r = v.getBoundingClientRect();
        if (!r || r.width < 64 || r.height < 36) return false
        const st = (v.ownerDocument && v.ownerDocument.defaultView ? v.ownerDocument.defaultView : window).getComputedStyle
          ? (v.ownerDocument && v.ownerDocument.defaultView ? v.ownerDocument.defaultView : window).getComputedStyle(v) : null
        if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity || 1) <= 0.01)) return false
        return true
      } catch (e) { return false }
    }
    const videos = []
    const seenRoots = typeof WeakSet === 'function' ? new WeakSet() : null
    const visit = (root, ox, oy, depth) => {
      if (!root || depth > 4) return
      try { if (seenRoots && seenRoots.has(root)) return; if (seenRoots) seenRoots.add(root) } catch (e) { }
      let list = []
      try { list = Array.from(root.querySelectorAll ? root.querySelectorAll('video') : []) } catch (e) { }
      for (const v of list) {
        if (videos.length >= 60) break
        if (!visible(v)) continue
        videos.push({ v, ox, oy })
      }
      let frames = []
      try { frames = Array.from(root.querySelectorAll ? root.querySelectorAll('iframe') : []) } catch (e) { }
      for (let i = 0; i < frames.length && i < 12; i++) {
        try {
          const f = frames[i]
          const fr = f.getBoundingClientRect()
          const doc = f.contentDocument
          const view = doc && doc.defaultView
          const sx = view ? Number(view.scrollX) || 0 : 0
          const sy = view ? Number(view.scrollY) || 0 : 0
          if (doc) visit(doc, ox + (Number(fr.left) || 0) + sx, oy + (Number(fr.top) || 0) + sy, depth + 1)
        } catch (e) { }
      }
      let all = []
      try { all = Array.from(root.querySelectorAll ? root.querySelectorAll('*') : []) } catch (e) { }
      for (let i = 0; i < all.length && i < 400; i++) {
        try { if (all[i].shadowRoot) visit(all[i].shadowRoot, ox, oy, depth + 1) } catch (e) { }
      }
    }
    visit(document, Number(window.scrollX) || 0, Number(window.scrollY) || 0, 0)
    const want = String(${JSON.stringify(srcKey)} || '')
    let hit = want ? videos.find((x) => String(x.v.currentSrc || x.v.src || '') === want) : null
    if (!hit) hit = videos[Math.max(0, Math.min(videos.length - 1, Number(${Number(selectedIndex) || 0}) || 0))] || videos[0]
    if (!hit) return JSON.stringify({ ok: false, error: 'no-video' })
    const v = hit.v
    const readRanges = (obj) => {
      const out = []
      try {
        const n = Math.min(12, Number(obj && obj.length) || 0)
        for (let i = 0; i < n; i++) out.push({ start: num(obj.start(i)), end: num(obj.end(i)) })
      } catch (e) { }
      return out
    }
    const state = {
      paused: Boolean(v.paused),
      currentTime: Math.max(0, num(v.currentTime)),
      playbackRate: Math.max(0.1, num(v.playbackRate) || 1),
      muted: Boolean(v.muted),
      duration: Math.max(0, num(v.duration)),
      videoWidth: num(v.videoWidth),
      videoHeight: num(v.videoHeight),
      srcKey: String(v.currentSrc || v.src || ''),
      seekable: readRanges(v.seekable),
      buffered: readRanges(v.buffered),
      offset: { x: Number(hit.ox) || 0, y: Number(hit.oy) || 0 },
    }
    window.__deskpetScanVideo = v
    window.__deskpetScanState = state
    window.__deskpetScanUserPlay = false
    try {
      v.addEventListener('play', () => {
        /* 站点自己的自动续播不算“用户按了播放”；只有带用户激活的 play 才取消预扫。 */
        try {
          if (!navigator.userActivation || navigator.userActivation.isActive) window.__deskpetScanUserPlay = true
        } catch (e) { window.__deskpetScanUserPlay = true }
      }, { once: true })
    } catch (e) { }
    try { v.pause() } catch (e) { }
    return JSON.stringify({ ok: true, ...state })
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.message) || e || 'prepare-failed').slice(0, 200) })
  }
})()`
}

/**
 * 在预扫句柄上 seek 到 target 秒，等 seeked + requestVideoFrameCallback，
 * 返回 mediaTime（帧的精确呈现时间）和当前视频 rect。
 */
export function buildSeekFrameExpression(targetSec = 0, timeoutMs = 3000) {
  return `(async () => {
  try {
    if (window.__deskpetScanUserPlay) return JSON.stringify({ ok: false, error: 'user-resumed' })
    const v = window.__deskpetScanVideo
    if (!v) return JSON.stringify({ ok: false, error: 'no-scan-handle' })
    const target = Math.max(0, Number(${Number(targetSec) || 0}) || 0)
    const waitMs = Math.max(500, Math.min(8000, Number(${Number(timeoutMs) || 3000}) || 3000))
    const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0)
    const nowAt = () => Math.max(0, num(v.currentTime))
    try { if (Math.abs(nowAt() - target) > 0.08 || v.seeking) v.currentTime = target } catch (e) { }
    if (v.seeking || Math.abs(nowAt() - target) > 0.12) {
      await new Promise((resolve) => {
        let done = false
        const finish = () => { if (done) return; done = true; resolve() }
        try { v.addEventListener('seeked', finish, { once: true }) } catch (e) { }
        try { v.addEventListener('loadeddata', finish, { once: true }) } catch (e) { }
        setTimeout(finish, waitMs)
      })
    }
    if (Number(v.readyState) < 2) {
      await new Promise((resolve) => {
        let done = false
        const finish = () => { if (done) return; done = true; resolve() }
        try { v.addEventListener('canplay', finish, { once: true }) } catch (e) { }
        setTimeout(finish, Math.min(1200, waitMs))
      })
    }
    const mediaTime = await new Promise((resolve) => {
      let done = false
      const finish = (x) => { if (done) return; done = true; resolve(num(x)) }
      try {
        if (typeof v.requestVideoFrameCallback === 'function') {
          const id = v.requestVideoFrameCallback((_now, meta) => finish(meta && meta.mediaTime != null ? meta.mediaTime : nowAt()))
          setTimeout(() => { try { v.cancelVideoFrameCallback(id) } catch (e) { } ; finish(nowAt()) }, Math.min(1000, waitMs))
          return
        }
      } catch (e) { }
      finish(nowAt())
    })
    const r = (() => { try { return v.getBoundingClientRect() } catch (e) { return null } })()
    const off = (() => { try { return window.__deskpetScanState?.offset || { x: 0, y: 0 } } catch (e) { return { x: 0, y: 0 } } })()
    const sx = num(off.x), sy = num(off.y)
    return JSON.stringify({
      ok: true,
      mediaTime: mediaTime,
      currentTime: nowAt(),
      duration: Math.max(0, num(v.duration)),
      paused: Boolean(v.paused),
      readyState: Math.max(0, Math.floor(num(v.readyState))),
      rect: r ? {
        x: num(r.left), y: num(r.top), w: Math.max(0, num(r.width)), h: Math.max(0, num(r.height)),
        pageX: num(r.left) + sx, pageY: num(r.top) + sy
      } : null
    })
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.message) || e || 'seek-failed').slice(0, 200) })
  }
})()`
}

/** 预扫结束：恢复原播放进度/播放速率/静音/暂停状态，并清掉句柄。 */
export function buildScanRestoreExpression() {
  return `(() => {
  try {
    const v = window.__deskpetScanVideo
    const s = window.__deskpetScanState
    if (!v || !s) return JSON.stringify({ ok: false, error: 'no-scan-state' })
    try { if (Math.abs(Number(v.currentTime || 0) - Number(s.currentTime || 0)) > 0.08) v.currentTime = Math.max(0, Number(s.currentTime) || 0) } catch (e) { }
    try { v.playbackRate = Math.max(0.1, Number(s.playbackRate) || 1) } catch (e) { }
    try { v.muted = Boolean(s.muted) } catch (e) { }
    if (s.paused) { try { v.pause() } catch (e) { } }
    else {
      try {
        const p = v.play()
        if (p && typeof p.catch === 'function') p.catch(() => { })
      } catch (e) { }
    }
    delete window.__deskpetScanVideo
    delete window.__deskpetScanState
    delete window.__deskpetScanUserPlay
    return JSON.stringify({ ok: true, restored: true, paused: Boolean(s.paused), currentTime: Math.max(0, Number(s.currentTime) || 0) })
  } catch (e) {
    try { delete window.__deskpetScanVideo; delete window.__deskpetScanState; delete window.__deskpetScanUserPlay } catch (e2) { }
    return JSON.stringify({ ok: false, error: String((e && e.message) || e || 'restore-failed').slice(0, 200) })
  }
})()`
}

/** 从 CDP 的 Runtime.evaluate 返回中取出值（兼容几种常见包法）。 */
function unwrapEvalValue(raw) {
  let value = raw
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.exceptionDetails) {
      const d = value.exceptionDetails
      return { ok: false, error: String((d.exception && d.exception.description) || d.text || '页面执行出错').slice(0, 240) }
    }
    if (value.error && !('result' in value)) {
      return { ok: false, error: String(value.error.message || value.error.data || 'CDP 执行失败').slice(0, 240) }
    }
    if ('result' in value) {
      const r = value.result
      if (r && typeof r === 'object' && 'result' in r) value = r.result ? r.result.value : undefined
      else value = r ? r.value : undefined
    }
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return { ok: false, error: '执行结果为空' }
    try { value = JSON.parse(text) } catch (e) { return { ok: false, error: '执行结果不是 JSON：' + String(e?.message || e).slice(0, 120) } }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: '执行结果不是对象' }
  return { ok: true, value }
}

/** 解析 CDP Runtime.evaluate 里普通 JSON 对象（预扫控制用）；非法返回 {ok:false,error}。 */
export function parseEvalJson(raw) {
  try {
    return unwrapEvalValue(raw)
  } catch (e) {
    return { ok: false, error: '解析执行结果失败：' + String(e?.message || e).slice(0, 200) }
  }
}

/** 解析并规范化探针结果；非法返回 {ok:false,error}，绝不抛。 */
export function parseVideoProbeValue(raw) {
  try {
    const u = unwrapEvalValue(raw)
    if (!u.ok) return u
    const v = u.value
    const url = clean(v.url, 2000)
    if (!url) return { ok: false, error: '探针结果缺少 url' }
    const metadata = v.metadata && typeof v.metadata === 'object' ? v.metadata : {}
    const rectIn = v.rect && typeof v.rect === 'object' ? v.rect : {}
    const rect = {
      x: num(rectIn.x, 0), y: num(rectIn.y, 0),
      w: Math.max(0, num(rectIn.w, 0)), h: Math.max(0, num(rectIn.h, 0)),
      pageX: num(rectIn.pageX, num(rectIn.x, 0)), pageY: num(rectIn.pageY, num(rectIn.y, 0)),
    }
    const viewportIn = v.viewport && typeof v.viewport === 'object' ? v.viewport : {}
    const viewport = {
      width: Math.max(0, num(viewportIn.width, 0)),
      height: Math.max(0, num(viewportIn.height, 0)),
      dpr: Math.max(0.1, num(viewportIn.dpr, 1)),
    }
    const hasVideo = v.hasVideo === true || num(v.videosCount, 0) > 0 || num(v.currentTime, 0) > 0 || num(v.duration, 0) > 0
    const duration = Math.max(0, num(v.duration, 0))
    const seekable = cleanRanges(v.seekable)
    const buffered = cleanRanges(v.buffered)
    const mediaKeys = v.mediaKeys === true
    const isLive = !(duration > 0) || String(v.duration) === 'Infinity'
    /* 有些浏览器/本地 HTTP 服务只报 buffered、不报 seekable；
     * 只要缓冲范围覆盖全片，就按可 seek 处理（实际 currentTime 仍会验证）。 */
    const seekableFull = rangesCover(seekable, duration) || rangesCover(buffered, duration)
    return {
      ok: true,
      schema: VIDEO_PROBE_SCHEMA,
      url,
      title: clean(v.title, 300),
      pageVisible: v.pageVisible !== false,
      viewport,
      hasVideo,
      videosCount: Math.max(0, Math.floor(num(v.videosCount, hasVideo ? 1 : 0))),
      selectedIndex: Math.floor(num(v.selectedIndex, -1)),
      videoKey: clean(v.videoKey, 1200),
      srcKey: clean(v.srcKey, 2000),
      srcKind: ['http', 'blob', 'file', 'other', 'none'].includes(String(v.srcKind || '')) ? String(v.srcKind) : 'none',
      stableKey: clean(v.stableKey, 1400),
      videoWidth: Math.max(0, Math.floor(num(v.videoWidth, 0))),
      videoHeight: Math.max(0, Math.floor(num(v.videoHeight, 0))),
      mediaKeys,
      drmLikely: mediaKeys,
      seekable,
      buffered,
      seekableFull,
      canSeek: Boolean((seekable.length || buffered.length) && duration > 0 && !isLive && !mediaKeys),
      isLive,
      currentTime: Math.max(0, num(v.currentTime, 0)),
      duration,
      paused: v.paused !== false,
      readyState: Math.max(0, Math.floor(num(v.readyState, 0))),
      seeking: v.seeking === true,
      ended: v.ended === true,
      muted: v.muted === true,
      playbackRate: Math.max(0.1, num(v.playbackRate, 1)),
      rect,
      metadata: {
        pageTitle: clean(metadata.pageTitle, 300),
        ogTitle: clean(metadata.ogTitle, 300),
        ogDescription: clean(metadata.ogDescription, 600),
        description: clean(metadata.description, 600),
        author: clean(metadata.author, 160),
        siteName: clean(metadata.siteName, 120),
        jsonLdName: clean(metadata.jsonLdName, 300),
        jsonLdDescription: clean(metadata.jsonLdDescription, 600),
      },
    }
  } catch (e) {
    return { ok: false, error: '解析视频探针失败：' + String(e?.message || e).slice(0, 200) }
  }
}

/** 视频元素是否足够可信、足够可见，值得交给截图。 */
export function validateVideoSnapshot(snapshot = {}, opt = {}) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {}
  if (s.ok !== true) return { ok: false, reason: s.error || 'probe-failed' }
  if (s.hasVideo !== true) return { ok: false, reason: 'no-video' }
  if (s.pageVisible === false) return { ok: false, reason: 'page-hidden' }
  const r = s.rect || {}
  const minW = Math.max(32, num(opt.minWidth, 80))
  const minH = Math.max(24, num(opt.minHeight, 45))
  if (num(r.w, 0) < minW || num(r.h, 0) < minH) return { ok: false, reason: 'video-rect-too-small' }
  const vp = s.viewport || {}
  if (num(vp.width, 0) > 0 && num(vp.height, 0) > 0) {
    const right = Math.min(num(r.x, 0) + num(r.w, 0), num(vp.width, 0))
    const bottom = Math.min(num(r.y, 0) + num(r.h, 0), num(vp.height, 0))
    const visibleW = Math.max(0, right - Math.max(0, num(r.x, 0)))
    const visibleH = Math.max(0, bottom - Math.max(0, num(r.y, 0)))
    if (visibleW < minW || visibleH < minH) return { ok: false, reason: 'video-not-in-viewport' }
    if (visibleW * visibleH < num(r.w, 0) * num(r.h, 0) * 0.55) return { ok: false, reason: 'video-mostly-offscreen' }
  }
  return { ok: true, reason: '' }
}

/** 一批连续帧是否属于同一个视频、进度单调、尺寸一致。 */
export function validateFrameBatch(frames = [], opt = {}) {
  const list = Array.isArray(frames) ? frames.filter(Boolean) : []
  if (!list.length) return { ok: false, reason: 'no-frames', proof: null }
  const minBytes = Math.max(1, num(opt.minBytes, 1200))
  const first = list[0].snapshot || {}
  const firstSnap = validateVideoSnapshot(first, opt)
  if (!firstSnap.ok) return { ok: false, reason: firstSnap.reason, proof: null }
  const key = String(first.videoKey ?? '')
  const duration = num(first.duration, 0)
  let prev = num(first.currentTime, 0)
  const proofs = []
  for (let i = 0; i < list.length; i++) {
    const f = list[i]
    const snap = f.snapshot || {}
    const valid = validateVideoSnapshot(snap, opt)
    if (!valid.ok) return { ok: false, reason: 'frame-' + (i + 1) + ':' + valid.reason, proof: null }
    if (key && String(snap.videoKey || '') !== key) return { ok: false, reason: 'video-changed', proof: null }
    if (duration > 0 && Math.abs(num(snap.duration, 0) - duration) > 1) return { ok: false, reason: 'duration-changed', proof: null }
    const cur = num(snap.currentTime, 0)
    if (i > 0 && cur < prev - 0.15) return { ok: false, reason: 'progress-went-backwards', proof: null }
    prev = cur
    const bytes = Buffer.isBuffer(f.bytes) ? f.bytes.length : (f.bytes ? Number(f.bytes.length) : 0)
    if (bytes < minBytes) return { ok: false, reason: 'frame-too-small', proof: null }
    proofs.push({
      at: num(snap.currentTime, 0),
      paused: Boolean(snap.paused),
      readyState: num(snap.readyState, 0),
      w: num(snap.rect?.w, 0),
      h: num(snap.rect?.h, 0),
    })
  }
  return {
    ok: true,
    reason: '',
    proof: {
      schema: VIDEO_PROBE_SCHEMA,
      videoKey: key,
      duration: round2(duration),
      frames: list.length,
      progressBefore: round2(num(first.currentTime, 0)),
      progressAfter: round2(num(list[list.length - 1].snapshot?.currentTime, 0)),
      monotonic: true,
      pageVisible: first.pageVisible !== false,
      cap: proofs,
    },
  }
}

/**
 * 一批“主动 seek 采样”的帧是否可信。
 * 与 validateFrameBatch 的区别：seek 扫描的 currentTime 是跳着走的，
 * 不能要求单调递增；只要求同一视频、同一总长、尺寸一致、每帧时间有效。
 */
export function validateSeekFrames(frames = [], opt = {}) {
  const list = Array.isArray(frames) ? frames.filter(Boolean) : []
  if (!list.length) return { ok: false, reason: 'no-frames', proof: null }
  const minBytes = Math.max(1, num(opt.minBytes, 1200))
  const first = list[0].snapshot || {}
  const firstSnap = validateVideoSnapshot(first, opt)
  if (!firstSnap.ok) return { ok: false, reason: firstSnap.reason, proof: null }
  const key = String(first.videoKey ?? '')
  const duration = num(first.duration, 0)
  const times = []
  for (let i = 0; i < list.length; i++) {
    const f = list[i]
    const snap = f.snapshot || {}
    const valid = validateVideoSnapshot(snap, opt)
    if (!valid.ok) return { ok: false, reason: 'frame-' + (i + 1) + ':' + valid.reason, proof: null }
    if (key && String(snap.videoKey || '') !== key) return { ok: false, reason: 'video-changed', proof: null }
    if (duration > 0 && Math.abs(num(snap.duration, 0) - duration) > 1) return { ok: false, reason: 'duration-changed', proof: null }
    const t = num(snap.currentTime, -1)
    if (!(t >= 0)) return { ok: false, reason: 'bad-time', proof: null }
    const bytes = Buffer.isBuffer(f.bytes) ? f.bytes.length : (f.bytes ? Number(f.bytes.length) : 0)
    if (bytes < minBytes) return { ok: false, reason: 'frame-too-small', proof: null }
    times.push(round2(t))
  }
  return {
    ok: true,
    reason: '',
    proof: {
      schema: VIDEO_PROBE_SCHEMA,
      videoKey: key,
      duration: round2(duration),
      frames: list.length,
      times,
      pageVisible: first.pageVisible !== false,
      seek: true,
    },
  }
}

/** 从探针 metadata 里提取可安全落盘的作品信息（不猜人物身份）。 */
export function metadataOfProbe(snapshot = {}) {
  const m = snapshot?.metadata && typeof snapshot.metadata === 'object' ? snapshot.metadata : {}
  return {
    creator: clean(m.author, 80),
    description: clean(m.ogDescription || m.description || m.jsonLdDescription, 400),
    source: 'video-probe',
  }
}

/** 给 UI/状态用的短摘要；不包含任何图片。 */
export function probeSummary(snapshot = {}) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {}
  return {
    schema: VIDEO_PROBE_SCHEMA,
    ok: s.ok === true,
    hasVideo: s.hasVideo === true,
    videoKey: clean(s.videoKey, 120),
    srcKind: clean(s.srcKind, 20),
    seekableFull: s.seekableFull === true,
    drmLikely: s.drmLikely === true,
    currentTime: round2(s.currentTime),
    duration: round2(s.duration),
    paused: Boolean(s.paused),
    readyState: num(s.readyState, 0),
    rect: s.rect ? { x: round2(s.rect.x), y: round2(s.rect.y), w: round2(s.rect.w), h: round2(s.rect.h) } : null,
    pageVisible: s.pageVisible !== false,
    videosCount: num(s.videosCount, 0),
    creator: clean(s.metadata?.author, 80),
  }
}

export { clamp01 }
