/**
 * tools/pet-movie-bridge-test.mjs —— 浏览器只读桥（CDP）离线测试
 * 覆盖：/json/list 解析、B站/YouTube 挑选、表达式内容与执行、evaluate 解析、
 *       浏览器标题识别、无目标 / 超时 / 坏 JSON 不抛、probe 成功路径、state。
 * 不连真浏览器、不碰任何端口，全部用假 fetchJson / 假 wsFactory。
 */
import {
  parseCdpTargets,
  pickPageTarget,
  buildEvalExpression,
  parseEvalValue,
  detectBrowserFromTitle,
  createBrowserBridge,
} from '../lib/pet-movie-bridge.mjs'
import { buildVideoProbeExpression } from '../lib/pet-video-probe.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('浏览器只读桥（离线）\n')

/* ---------------------------------------------------------------------------
 * 1. parseCdpTargets：解析 /json/list，只留 page + http(s)
 * ------------------------------------------------------------------------- */
const rawList = JSON.stringify([
  { id: 'A1', type: 'page', title: '哔哩哔哩 - Google Chrome', url: 'https://www.bilibili.com/video/BV1xx411c7mD', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/A1' },
  { id: 'B2', type: 'page', title: 'YouTube', url: 'https://www.youtube.com/watch?v=abc', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/B2' },
  { id: 'C3', type: 'background_page', title: '后台页', url: 'https://example.com/x', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/C3' },
  { id: 'D4', type: 'page', title: '新标签页', url: 'chrome://newtab/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/D4' },
  { id: 'E5', type: 'page', title: '空白', url: 'about:blank', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/E5' },
])

{
  const targets = parseCdpTargets(rawList)
  check(targets.length === 2, 'parseCdpTargets：过滤掉非 page / 非 http(s)')
  check(targets[0].id === 'A1' && targets[0].type === 'page', 'parseCdpTargets：id/type 正确')
  check(targets[0].title === '哔哩哔哩 - Google Chrome', 'parseCdpTargets：title 正确')
  check(targets[0].url === 'https://www.bilibili.com/video/BV1xx411c7mD', 'parseCdpTargets：url 正确')
  check(targets[0].wsUrl === 'ws://127.0.0.1:9222/devtools/page/A1', 'parseCdpTargets：webSocketDebuggerUrl → wsUrl')

  const fromArray = parseCdpTargets([{ id: 'X', type: 'page', title: 't', url: 'http://example.com', wsUrl: 'ws://x' }])
  check(fromArray.length === 1 && fromArray[0].wsUrl === 'ws://x', 'parseCdpTargets：接受数组 + wsUrl 别名')

  const withFrames = parseCdpTargets([
    { id: 'P', type: 'page', title: '父页', url: 'http://example.com/page', webSocketDebuggerUrl: 'ws://p' },
    { id: 'F', type: 'iframe', parentId: 'P', title: '播放器', url: 'http://player.example/video', webSocketDebuggerUrl: 'ws://f' },
  ], { includeFrames: true })
  check(withFrames.length === 2 && withFrames[1].type === 'iframe' && withFrames[1].parentId === 'P', 'parseCdpTargets：includeFrames 能认跨域 iframe target')
  check(pickPageTarget(withFrames)?.id === 'P', 'pickPageTarget：有 iframe 时仍只挑 page')

  check(parseCdpTargets('{不是 JSON').length === 0, 'parseCdpTargets：坏 JSON ⇒ []（不抛）')
  check(parseCdpTargets('').length === 0, 'parseCdpTargets：空字符串 ⇒ []')
  check(parseCdpTargets(null).length === 0, 'parseCdpTargets：null ⇒ []')
  check(parseCdpTargets({ foo: 1 }).length === 0, 'parseCdpTargets：非数组 ⇒ []')
}

/* ---------------------------------------------------------------------------
 * 2. pickPageTarget：B站 / YouTube / 默认
 * ------------------------------------------------------------------------- */
{
  const targets = parseCdpTargets(rawList)
  check(pickPageTarget(targets, { site: 'bilibili' })?.id === 'A1', 'pickPageTarget：挑中 B站')
  check(pickPageTarget(targets, { site: 'youtube' })?.id === 'B2', 'pickPageTarget：挑中 YouTube')
  check(pickPageTarget(targets)?.id === 'A1', 'pickPageTarget：不指定 site ⇒ 第一个')
  check(pickPageTarget(targets, { site: 'netflix' })?.id === 'A1', 'pickPageTarget：未知 site ⇒ 第一个')
  check(pickPageTarget([], { site: 'bilibili' }) === null, 'pickPageTarget：空列表 ⇒ null')

  const shortUrl = parseCdpTargets([{ id: 'Y', type: 'page', title: '短链', url: 'https://youtu.be/xyz', webSocketDebuggerUrl: 'ws://y' }])
  check(pickPageTarget(shortUrl, { site: 'youtube' })?.id === 'Y', 'pickPageTarget：youtu.be 也算 YouTube')

  const ytOnly = parseCdpTargets([{ id: 'B', type: 'page', title: 'YT', url: 'https://www.youtube.com/watch?v=1' }])
  check(pickPageTarget(ytOnly, { site: 'bilibili' }) === null, 'pickPageTarget：指定 B站但没 B站页 ⇒ null')
}

/* ---------------------------------------------------------------------------
 * 3. buildEvalExpression：内容 + 在假页面上真的能跑
 * ------------------------------------------------------------------------- */
{
  const expr = buildEvalExpression()
  check(typeof expr === 'string' && expr.length > 50, 'buildEvalExpression：返回非空字符串')
  for (const key of ['location.href', 'document.title', "document.querySelector('video')", 'currentTime', 'duration', 'paused', 'JSON.stringify']) {
    check(expr.includes(key), `buildEvalExpression：包含 ${key}`)
  }

  const run = new Function('location', 'document', 'return (' + expr + ')')
  const withVideo = JSON.parse(run(
    { href: 'https://www.bilibili.com/video/BV1' },
    { title: '第 1 集', querySelector: (sel) => (sel === 'video' ? { currentTime: 12.5, duration: 100, paused: false } : null) },
  ))
  check(withVideo.url === 'https://www.bilibili.com/video/BV1', '表达式：读出 location.href')
  check(withVideo.title === '第 1 集', '表达式：读出 document.title')
  check(withVideo.currentTime === 12.5 && withVideo.duration === 100 && withVideo.paused === false, '表达式：读出 video 进度/总长/暂停')

  const noVideo = JSON.parse(run(
    { href: 'https://example.com/' },
    { title: '没有视频', querySelector: () => null },
  ))
  check(noVideo.currentTime === 0 && noVideo.duration === 0 && noVideo.paused === true, '表达式：没有 video ⇒ 0/0/true')
}

/* ---------------------------------------------------------------------------
 * 4. parseEvalValue：CDP 返回的几种形态 + 非法输入
 * ------------------------------------------------------------------------- */
{
  const good = { url: 'https://www.bilibili.com/video/BV1', title: '第 1 集', currentTime: 123.4, duration: 1440, paused: false }

  const p1 = parseEvalValue({ result: { value: JSON.stringify(good) } })
  check(p1.ok === true && p1.url === good.url && p1.title === good.title, 'parseEvalValue：{result:{value:字符串}} 正常')
  check(p1.currentTime === 123.4 && p1.duration === 1440 && p1.paused === false, 'parseEvalValue：数字/布尔字段正确')

  const p2 = parseEvalValue(JSON.stringify(good))
  check(p2.ok === true && p2.url === good.url, 'parseEvalValue：纯字符串正常')

  const p3 = parseEvalValue({ result: { value: good } })
  check(p3.ok === true && p3.duration === 1440, 'parseEvalValue：value 直接是对象也支持')

  const p4 = parseEvalValue('这不是 JSON')
  check(p4.ok === false && typeof p4.error === 'string' && p4.error.length > 0, 'parseEvalValue：坏 JSON ⇒ ok:false + error')
  check(parseEvalValue(null).ok === false, 'parseEvalValue：null ⇒ ok:false')
  check(parseEvalValue('{"title":"没有地址"}').ok === false, 'parseEvalValue：缺 url ⇒ ok:false')

  const p5 = parseEvalValue({ result: { value: JSON.stringify({ url: 'http://x', title: 't', currentTime: 'abc', duration: -5, paused: 1 }) } })
  check(p5.ok === true && p5.currentTime === 0 && p5.duration === 0 && p5.paused === true, 'parseEvalValue：脏数字归零、paused 布尔化')
}

/* ---------------------------------------------------------------------------
 * 5. detectBrowserFromTitle：常见浏览器标题
 * ------------------------------------------------------------------------- */
{
  const yes = ['B站 - Google Chrome', 'Microsoft Edge', 'Mozilla Firefox', 'Brave', 'Opera GX', '360安全浏览器', 'QQ浏览器', '搜狗高速浏览器']
  for (const title of yes) check(detectBrowserFromTitle(title) === true, `detectBrowserFromTitle：${title} ⇒ true`)
  check(detectBrowserFromTitle('记事本 - 未命名') === false, 'detectBrowserFromTitle：记事本 ⇒ false')
  check(detectBrowserFromTitle('') === false, 'detectBrowserFromTitle：空标题 ⇒ false')
  check(detectBrowserFromTitle(null) === false, 'detectBrowserFromTitle：null ⇒ false')
  check(detectBrowserFromTitle('Knowledge base - 帮助') === false, 'detectBrowserFromTitle：knowledge 不误判成 edge')
}

/* ---------------------------------------------------------------------------
 * 6. 假 WebSocket 工厂
 * ------------------------------------------------------------------------- */
const makeFakeSocket = (opts = {}) => {
  const calls = { sent: [], closed: 0, opened: 0 }
  const socket = {
    readyState: opts.readyState ?? 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    send(text) {
      calls.sent.push(text)
      if (opts.reply !== undefined) {
        const payload = typeof opts.reply === 'function' ? opts.reply(text) : opts.reply
        setTimeout(() => { try { socket.onmessage?.({ data: payload }) } catch { } }, 0)
      }
    },
    close() { calls.closed++ },
  }
  if (!opts.noOpen) setTimeout(() => { calls.opened++; try { socket.onopen?.() } catch { } }, 0)
  return { socket, calls }
}

const cdpReply = (value, id = 1) => JSON.stringify({ id, result: { result: { type: 'string', value: JSON.stringify(value) } } })
const probeValue = (extra = {}) => ({
  schema: 'deskpet-video-probe/v1',
  ok: true, url: 'https://www.bilibili.com/video/BV1', title: '第 1 集',
  pageVisible: true, hasVideo: true, videosCount: 1, selectedIndex: 0,
  videoKey: 'https://cdn.example/video.mp4', currentTime: 66.6, duration: 1440, paused: false,
  readyState: 4, seeking: false, ended: false, muted: false, playbackRate: 1,
  rect: { x: 80, y: 40, w: 900, h: 506, pageX: 80, pageY: 40 },
  viewport: { width: 1280, height: 800, dpr: 1 },
  metadata: { pageTitle: '第 1 集', author: '测试UP', ogDescription: '测试简介' },
  ...extra,
})

/* ---------------------------------------------------------------------------
 * 7. probe 成功路径 + state
 * ------------------------------------------------------------------------- */
{
  const seen = []
  const fake = makeFakeSocket({
    reply: cdpReply(probeValue()),
  })
  const bridge = createBrowserBridge({
    now: () => 1700000000000,
    ports: [9222],
    timeoutMs: 200,
    log: () => {},
    fetchJson: async (url) => { seen.push(url); return rawList },
    wsFactory: (url) => { seen.push(url); return fake.socket },
  })

  const before = bridge.state()
  check(before.last === null && before.at === 0 && before.ok === false && before.port === 0, 'state：初始状态干净')

  const r = await bridge.probe()
  check(r.ok === true && r.source === 'cdp', 'probe：成功且 source=cdp')
  check(r.url === 'https://www.bilibili.com/video/BV1' && r.title === '第 1 集', 'probe：带回 url/title')
  check(r.currentTime === 66.6 && r.duration === 1440 && r.paused === false, 'probe：带回播放进度')
  check(r.at === 1700000000000, 'probe：at 用注入的 now')
  check(seen.includes('http://127.0.0.1:9222/json/list'), 'probe：请求的是 /json/list')
  check(seen.includes('ws://127.0.0.1:9222/devtools/page/A1'), 'probe：连的是目标页的 ws 地址')
  check(fake.calls.sent.length === 1, 'probe：只发一条 Runtime.evaluate')
  const sent = JSON.parse(fake.calls.sent[0] || '{}')
  check(sent.method === 'Runtime.evaluate' && sent.params && sent.params.expression === buildVideoProbeExpression(), 'probe：发送的是通用视频元素探针')
  check(fake.calls.closed >= 1, 'probe：完成后关闭连接')

  const st = bridge.state()
  check(st.ok === true && st.port === 9222 && st.at === 1700000000000 && st.error === '', 'state：记录成功 + 端口')
  check(st.last && st.last.url === r.url, 'state：last 保存结果')
}

/* ---------------------------------------------------------------------------
 * 8. 多端口：9222 连不上就试 9223
 * ------------------------------------------------------------------------- */
{
  const fake = makeFakeSocket({ reply: cdpReply({ url: 'https://www.youtube.com/watch?v=1', title: 'YT', currentTime: 1, duration: 2, paused: true }) })
  const requested = []
  const bridge = createBrowserBridge({
    now: () => 5,
    ports: [9222, 9223],
    timeoutMs: 200,
    fetchJson: async (url) => {
      requested.push(url)
      if (url.includes(':9222')) throw new Error('ECONNREFUSED')
      return [{ id: 'B', type: 'page', title: 'YouTube', url: 'https://www.youtube.com/watch?v=1', webSocketDebuggerUrl: 'ws://127.0.0.1:9223/devtools/page/B' }]
    },
    wsFactory: () => fake.socket,
  })
  const r = await bridge.probe()
  check(r.ok === true && bridge.state().port === 9223, 'probe：9222 挂了会试 9223')
  check(requested.length === 2, 'probe：按 ports 顺序挨个尝试')
}

/* ---------------------------------------------------------------------------
 * 9. 无目标 / 坏 JSON / 全部端口失败：不抛
 * ------------------------------------------------------------------------- */
{
  const bridge = createBrowserBridge({
    now: () => 1,
    ports: [9222],
    fetchJson: async () => '[]',
    wsFactory: () => { throw new Error('不该走到这里') },
  })
  const r = await bridge.probe()
  check(r.ok === false && r.code === 'no-target', 'probe：没有页面 ⇒ no-target（不抛）')
  check(typeof r.error === 'string' && r.error.length > 0, 'probe：no-target 带可读 error')
  const st = bridge.state()
  check(st.ok === false && st.error.length > 0 && st.port === 0, 'state：记录失败')

  const badJson = createBrowserBridge({
    ports: [9222],
    fetchJson: async () => '这不是 JSON',
    wsFactory: () => { throw new Error('不该走到这里') },
  })
  const r2 = await badJson.probe()
  check(r2.ok === false && r2.code === 'no-target', 'probe：/json/list 坏 JSON ⇒ no-target，不抛')

  const dead = createBrowserBridge({
    ports: [9001, 9002],
    fetchJson: async () => { throw new Error('ECONNREFUSED') },
    wsFactory: () => { throw new Error('不该走到这里') },
  })
  const r3 = await dead.probe()
  check(r3.ok === false && r3.code === 'no-target', 'probe：所有端口连不上 ⇒ no-target，不抛')
}

/* ---------------------------------------------------------------------------
 * 9b. 无 CDP 端口：失败缓存 30 秒，不每拍等三个端口；force 可绕过
 * ------------------------------------------------------------------------- */
{
  let t = 1000
  const requested = []
  const bridge = createBrowserBridge({
    now: () => t,
    ports: [9222, 9223],
    failTtlMs: 30000,
    fetchJson: async (url) => { requested.push(url); throw new Error('ECONNREFUSED') },
    wsFactory: () => { throw new Error('不该走到这里') },
  })
  const r1 = await bridge.probe()
  check(r1.ok === false && r1.code === 'no-target', '无端口：第一次如实 no-target')
  check(requested.length === 2, '无端口：第一次两个端口只试一遍')
  t += 10000
  const r2 = await bridge.probe()
  check(r2.ok === false && r2.code === 'no-target' && requested.length === 2, '无端口：30 秒内命中失败缓存，不再等端口')
  t += 30000
  const r3 = await bridge.probe()
  check(requested.length === 4, '无端口：缓存过期后会重新探一次')
  t += 1000
  await bridge.probe({ force: true })
  check(requested.length === 6, '无端口：面板 force 探测绕过缓存')
}

/* ---------------------------------------------------------------------------
 * 10. no-ws：目标没有 ws 地址 / 工厂抛异常
 * ------------------------------------------------------------------------- */
{
  const noWsUrl = createBrowserBridge({
    ports: [9222],
    fetchJson: async () => [{ id: 'N', type: 'page', title: '无 ws', url: 'https://example.com/' }],
    wsFactory: () => { throw new Error('不该走到这里') },
  })
  const r = await noWsUrl.probe()
  check(r.ok === false && r.code === 'no-ws', 'probe：目标没有 ws 地址 ⇒ no-ws')

  const factoryThrows = createBrowserBridge({
    ports: [9222],
    timeoutMs: 100,
    fetchJson: async () => [{ id: 'N', type: 'page', title: 'x', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://x' }],
    wsFactory: () => { throw new Error('WS 挂了') },
  })
  const r2 = await factoryThrows.probe()
  check(r2.ok === false && r2.code === 'no-ws', 'probe：wsFactory 抛异常 ⇒ no-ws，不抛')
}

/* ---------------------------------------------------------------------------
 * 11. timeout：连上了但永远不回包
 * ------------------------------------------------------------------------- */
{
  const fake = makeFakeSocket({ noOpen: true })
  const bridge = createBrowserBridge({
    ports: [9222],
    timeoutMs: 30,
    fetchJson: async () => [{ id: 'T', type: 'page', title: '慢', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://t' }],
    wsFactory: () => fake.socket,
  })
  const t0 = Date.now()
  const r = await bridge.probe()
  const cost = Date.now() - t0
  check(r.ok === false && r.code === 'timeout', 'probe：等不到响应 ⇒ timeout')
  check(fake.calls.closed >= 1, 'probe：timeout 也会关闭连接')
  check(cost < 1000, 'probe：timeout 及时返回（不卡死）')
}

/* ---------------------------------------------------------------------------
 * 12. CDP 报错 / 回包无法解析：code=error，不抛
 * ------------------------------------------------------------------------- */
{
  const cdpError = makeFakeSocket({ reply: JSON.stringify({ id: 1, error: { message: '拒绝执行' } }) })
  const b1 = createBrowserBridge({
    ports: [9222],
    timeoutMs: 100,
    fetchJson: async () => [{ id: 'E', type: 'page', title: 'x', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://e' }],
    wsFactory: () => cdpError.socket,
  })
  const r1 = await b1.probe()
  check(r1.ok === false && r1.code === 'error', 'probe：CDP 返回 error ⇒ code=error')

  const badValue = makeFakeSocket({ reply: JSON.stringify({ id: 1, result: { result: { type: 'string', value: '不是 JSON' } } }) })
  const b2 = createBrowserBridge({
    ports: [9222],
    timeoutMs: 100,
    fetchJson: async () => [{ id: 'E', type: 'page', title: 'x', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://e' }],
    wsFactory: () => badValue.socket,
  })
  const r2 = await b2.probe()
  check(r2.ok === false && r2.code === 'error' && r2.error.length > 0, 'probe：evaluate 结果坏 ⇒ code=error，不抛')
}

/* ---------------------------------------------------------------------------
 * 13. captureFrame / captureFrames：只截 video rect + 同视频校验
 * ------------------------------------------------------------------------- */
{
  const jpeg = Buffer.alloc(2048, 7)
  const makeShotBridge = (t = 12) => createBrowserBridge({
    now: () => 1700000000000,
    ports: [9222], timeoutMs: 200,
    fetchJson: async () => [{ id: 'P', type: 'page', title: '测试页', url: 'https://example.com/watch', webSocketDebuggerUrl: 'ws://p' }],
    wsFactory: () => makeFakeSocket({
      reply: (text) => {
        const m = JSON.parse(text)
        if (m.id === 1) return cdpReply(probeValue({ currentTime: t }), 1)
        if (m.id === 2) return JSON.stringify({ id: 2, result: { data: jpeg.toString('base64') } })
        return JSON.stringify({ id: m.id, error: { message: 'unknown' } })
      },
    }).socket,
  })

  const b = makeShotBridge(12)
  const p = await b.probe()
  check(p.ok === true && p.hasVideo === true && p.rect.w === 900, 'probe：带回视频 rect/hasVideo')
  const f = await b.captureFrame({ expectVideoKey: p.videoKey })
  check(f.ok === true && Buffer.isBuffer(f.bytes) && f.bytes.length === jpeg.length, 'captureFrame：截到 video rect 图片')
  check(f.snapshot.videoKey === p.videoKey && f.snapshot.currentTime === 12, 'captureFrame：帧带同一视频/进度快照')
  check(f.clip.width === 900 && f.clip.height === 506, 'captureFrame：clip 只包含视频 rect')

  const b2 = makeShotBridge(12)
  const batch = await b2.captureFrames({ count: 3, intervalMs: 80 })
  check(batch.ok === true && batch.frames.length === 3 && batch.trusted === true, 'captureFrames：三帧都带可信标记')
  check(batch.proof && batch.proof.videoKey && batch.proof.monotonic === true, 'captureFrames：带同视频/进度证明')

  const b3 = makeShotBridge(12)
  await b3.probe()
  const bad = await b3.captureFrame({ expectVideoKey: '别的视频' })
  check(bad.ok === false && bad.code === 'video-changed', 'captureFrame：视频换了 ⇒ video-changed')
}

/* ---------------------------------------------------------------------------
 * 14. scanFrames：主动 seek 预扫（暂停→逐点 seek→截图→恢复）
 * ------------------------------------------------------------------------- */
{
  const jpeg = Buffer.alloc(2048, 9)
  const scanProbe = probeValue({
    currentTime: 10, duration: 120, paused: true,
    srcKey: 'https://cdn.example/video.mp4', srcKind: 'http',
    mediaKeys: false, seekable: [{ start: 0, end: 120 }], seekableFull: true,
    canSeek: true, isLive: false,
  })
  const scanSockets = []
  const makeScanSocket = () => {
    const fake = makeFakeSocket({
      readyState: 1,
      reply: (text) => {
        const m = JSON.parse(text)
        if (m.method === 'Page.captureScreenshot') {
          return JSON.stringify({ id: m.id, result: { data: jpeg.toString('base64') } })
        }
        const expr = String(m.params?.expression || '')
        if (expr.includes('delete window.__deskpetScanVideo')) return cdpReply({ ok: true, restored: true }, m.id)
        if (expr.includes('window.__deskpetScanVideo =')) {
          return cdpReply({ ok: true, paused: true, currentTime: 10, duration: 120, playbackRate: 1, muted: false }, m.id)
        }
        if (expr.includes('window.__deskpetScanVideo')) {
          const tm = expr.match(/const target = Math\.max\(0, Number\(([0-9.]+)\)/)
          const t = tm ? Number(tm[1]) : 10
          return cdpReply({
            ok: true, mediaTime: t, currentTime: t, duration: 120, paused: true, readyState: 4,
            rect: { x: 0, y: 0, w: 800, h: 450, pageX: 100, pageY: 50 },
          }, m.id)
        }
        return cdpReply(scanProbe, m.id)
      },
    })
    scanSockets.push(fake)
    return fake.socket
  }
  const bridge = createBrowserBridge({
    now: () => 1700000000000,
    ports: [9222], timeoutMs: 800,
    fetchJson: async () => [{ id: 'S', type: 'page', title: '测试页', url: 'https://example.com/watch', webSocketDebuggerUrl: 'ws://s' }],
    wsFactory: makeScanSocket,
  })
  const r = await bridge.scanFrames({ times: [0, 30, 60, 90] })
  if (!r.ok) console.log('DEBUG scanFrames:', JSON.stringify(r))
  check(r.ok === true && r.frames.length === 4, 'scanFrames：四个时间点都截到')
  check(r.frames.every((f) => f.snapshot.currentTime === f.captureMeta.mediaTime), 'scanFrames：帧时间用 rVFC mediaTime')
  check(r.proof && r.proof.seek === true && r.proof.times.length === 4, 'scanFrames：带 seek 证明')
  check(scanSockets.some((s) => s.calls.sent.some((x) => String(x).includes('__deskpetScanState'))), 'scanFrames：结束时恢复了原状态')

  const b2 = createBrowserBridge({
    now: () => 1700000000000,
    ports: [9222], timeoutMs: 800,
    fetchJson: async () => [{ id: 'S', type: 'page', title: '测试页', url: 'https://example.com/watch', webSocketDebuggerUrl: 'ws://s' }],
    wsFactory: () => makeFakeSocket({ reply: (text) => cdpReply({ ...scanProbe, paused: false }, JSON.parse(text).id) }).socket,
  })
  const blocked = await b2.scanFrames({ times: [0] })
  check(blocked.ok === false && blocked.code === 'need-pause', 'scanFrames：播放中默认拒绝预扫')

  /* 播放器拒绝 seek（实测腾讯 MSE 广告）：设了 currentTime 会被弹回去。
   * 这时候绝不能照抄 mediaTime —— 三帧会全标成同一个时间，弹幕就错位了。 */
  const b3 = createBrowserBridge({
    now: () => 1700000000000,
    ports: [9222], timeoutMs: 800,
    fetchJson: async () => [{ id: 'S', type: 'page', title: '测试页', url: 'https://example.com/watch', webSocketDebuggerUrl: 'ws://s' }],
    wsFactory: () => makeFakeSocket({
      readyState: 1,
      reply: (text) => {
        const m = JSON.parse(text)
        const expr = String(m.params?.expression || '')
        if (expr.includes('delete window.__deskpetScanVideo')) return cdpReply({ ok: true, restored: true }, m.id)
        if (expr.includes('window.__deskpetScanVideo =')) {
          return cdpReply({ ok: true, paused: true, currentTime: 10, duration: 120, playbackRate: 1, muted: false }, m.id)
        }
        if (expr.includes('window.__deskpetScanVideo')) {
          /* 假装还在 3 秒：不管我们让它去哪。 */
          return cdpReply({
            ok: true, mediaTime: 3, currentTime: 3, duration: 120, paused: true, readyState: 4,
            rect: { x: 0, y: 0, w: 800, h: 450, pageX: 100, pageY: 50 },
          }, m.id)
        }
        return cdpReply(scanProbe, m.id)
      },
    }).socket,
  })
  const rejected = await b3.scanFrames({ times: [30, 60, 90] })
  check(rejected.ok === false && rejected.code === 'seek-rejected', 'scanFrames：播放器拒绝 seek ⇒ 明确报 seek-rejected')
  check(!rejected.frames || rejected.frames.length === 0, 'scanFrames：拒绝 seek 时不产出错位的帧')

  /* 爱奇艺实测：seek 会落在关键帧上（差 1.5 秒）——帧是真的，记它自己的时间码。 */
  const b4 = createBrowserBridge({
    now: () => 1700000000000,
    ports: [9222], timeoutMs: 800,
    fetchJson: async () => [{ id: 'S', type: 'page', title: '测试页', url: 'https://example.com/watch', webSocketDebuggerUrl: 'ws://s' }],
    wsFactory: () => makeFakeSocket({
      readyState: 1,
      reply: (text) => {
        const m = JSON.parse(text)
        const expr = String(m.params?.expression || '')
        if (m.method === 'Page.captureScreenshot') return JSON.stringify({ id: m.id, result: { data: jpeg.toString('base64') } })
        if (expr.includes('delete window.__deskpetScanVideo')) return cdpReply({ ok: true, restored: true }, m.id)
        if (expr.includes('window.__deskpetScanVideo =')) {
          return cdpReply({ ok: true, paused: true, currentTime: 10, duration: 120, playbackRate: 1, muted: false }, m.id)
        }
        if (expr.includes('window.__deskpetScanVideo')) {
          const tm = expr.match(/const target = Math\.max\(0, Number\(([0-9.]+)\)/)
          const t = tm ? Number(tm[1]) : 10
          return cdpReply({
            ok: true, mediaTime: Math.max(0, t - 1.5), currentTime: Math.max(0, t - 1.5),
            duration: 120, paused: true, readyState: 4,
            rect: { x: 0, y: 0, w: 800, h: 450, pageX: 100, pageY: 50 },
          }, m.id)
        }
        return cdpReply(scanProbe, m.id)
      },
    }).socket,
  })
  const approx = await b4.scanFrames({ times: [30, 60, 90] })
  check(approx.ok === true && approx.frames.length === 3, 'scanFrames：落在关键帧上（差 1.5 秒）也收下')
  check(approx.frames.every((f) => f.captureMeta.approximate === true), 'scanFrames：这类帧标成 approximate')
  check(approx.frames.every((f) => f.snapshot.currentTime === f.captureMeta.mediaTime), 'scanFrames：记的是这一帧自己的时间码')
}

/* ---------------------------------------------------------------------------
 * 15. 跨域 iframe：顶层没有 <video> 时改连 iframe target，截图走父页面
 * ------------------------------------------------------------------------- */
{
  const jpeg = Buffer.alloc(3072, 5)
  const listRaw = [
    { id: 'P', type: 'page', title: '外层页', url: 'https://outer.example/watch', webSocketDebuggerUrl: 'ws://p' },
    { id: 'F', type: 'iframe', parentId: 'P', title: '播放器', url: 'https://player.example/v', webSocketDebuggerUrl: 'ws://f' },
  ]
  const noVideo = { ...probeValue(), hasVideo: false, videosCount: 0, currentTime: 0, duration: 0 }
  const frameVideo = {
    ...probeValue(),
    hasVideo: true, currentTime: 5, duration: 60, paused: true,
    videoKey: 'https://player.example/v.mp4',
    seekable: [{ start: 0, end: 60 }], seekableFull: true,
    rect: { x: 40, y: 40, w: 640, h: 360, pageX: 40, pageY: 40 },
  }
  const sockets = []
  const bridge = createBrowserBridge({
    now: () => 1700000000000,
    ports: [9222], timeoutMs: 800,
    fetchJson: async () => listRaw,
    wsFactory: (url) => {
      const isFrame = String(url).includes('ws://f')
      const fake = makeFakeSocket({
        readyState: 1,
        reply: (text) => {
          const m = JSON.parse(text)
          const expr = String(m.params?.expression || '')
          if (m.method === 'Page.captureScreenshot') {
            if (isFrame) return JSON.stringify({ id: m.id, error: { message: 'Command can only be executed on top-level targets' } })
            return JSON.stringify({ id: m.id, result: { data: jpeg.toString('base64') } })
          }
          if (expr.includes('document.querySelectorAll(\'iframe\')')) {
            return cdpReply({ frames: [{ src: 'https://player.example/v', x: 18, y: 20, w: 720, h: 440 }], viewport: { width: 1280, height: 800 } }, m.id)
          }
          if (expr.includes('delete window.__deskpetScanVideo')) return cdpReply({ ok: true, restored: true }, m.id)
          if (expr.includes('window.__deskpetScanVideo =')) {
            return cdpReply({ ok: true, paused: true, currentTime: 5, duration: 60, playbackRate: 1, muted: false }, m.id)
          }
          if (expr.includes('window.__deskpetScanVideo')) {
            const tm = expr.match(/const target = Math\.max\(0, Number\(([0-9.]+)\)/)
            const t = tm ? Number(tm[1]) : 5
            return cdpReply({
              ok: true, mediaTime: t, currentTime: t, duration: 60, paused: true, readyState: 4,
              rect: { x: 40, y: 40, w: 640, h: 360 },
            }, m.id)
          }
          return cdpReply(isFrame ? frameVideo : noVideo, m.id)
        },
      })
      sockets.push({ isFrame, fake })
      return fake.socket
    },
  })
  const p = await bridge.probe({ site: 'generic' })
  check(p.ok === true && p.hasVideo === true && p.remoteFrame === true, '跨域 iframe：顶层没视频时改连 iframe target')
  check(p.rect.pageX === 58 && p.rect.pageY === 60, '跨域 iframe：视频坐标加上 iframe 偏移')
  check(p.url === 'https://outer.example/watch', '跨域 iframe：页面身份用父页面，不拿 iframe 页冒充')
  const f = await bridge.captureFrame({ expectVideoKey: p.videoKey })
  check(f.ok === true && f.bytes.length === jpeg.length, '跨域 iframe：截图走父页面 socket（子 target 不能截图）')
  const s = await bridge.scanFrames({ times: [5, 20] })
  check(s.ok === true && s.frames.length === 2, '跨域 iframe：预扫能出帧')
  check(s.frames.every((x) => x.snapshot.rect.pageX === 58), '跨域 iframe：每帧坐标都带 iframe 偏移')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
