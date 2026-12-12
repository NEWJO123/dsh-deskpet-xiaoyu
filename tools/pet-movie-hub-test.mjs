/**
 * tools/pet-movie-hub-test.mjs —— 电影 hub 新能力（离线）
 * ============================================================================
 * 覆盖：
 *   ① B站片源：认片 → 建档 → 快照索引 → 整片浏览 / 搜片段
 *   ② 拼图识别：B站雪碧图一次识图 → 标注贴回索引
 *   ③ 本地片源：contact sheet 批量看 → 单帧复核（本机亮度 + 可选模型）
 *   ④ 观影口味：记账 → 建议 → 手动应用
 * 全部用假 media/source/screenSheets，不联网、不跑 ffmpeg、不调真模型。
 */
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMovieHub } from '../lib/pet-movie.mjs'
import { tasteAdvice as tasteAdviceForTest } from '../lib/pet-movie-taste.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const DIR = mkdtempSync(join(tmpdir(), 'dp-movie-hub-'))

const fakePlan = (duration) => ({
  ok: true, durationSec: duration, cols: 2, rows: 2, perSheet: 4, everySec: 10, maxSheets: 12,
  frames: Math.floor(duration / 10) + 1,
  sheets: [{ i: 0, startSec: 0, count: 4, everySec: 10 }],
  estimatedImages: 1,
})

const fakeMedia = {
  probeMedia: async () => ({ ok: true, durationSec: 60, title: '本地测试', year: '2020', genre: ['剧情'], hasAudio: true, hasSubs: false, chapters: [] }),
  detectCuts: async () => ({ ok: true, cuts: [15, 30, 45] }),
  sampleFrames: async () => ({ ok: true, frames: [{ t: 0, luma: 10, dark: 1 }, { t: 20, luma: 120, dark: 0 }, { t: 40, luma: 90, dark: 0 }] }),
  audioEnvelope: async () => ({ ok: true, windows: [{ t: 0, rms: -50 }, { t: 20, rms: -20 }] }),
  contactSheetPlan: (d) => fakePlan(d),
  contactSheet: async () => ({ ok: true, bytes: Buffer.from('fake-png'), cols: 2, rows: 2, count: 4, times: [0, 10, 20, 30] }),
  decodeSpriteLuma: async (bytes, opt) => {
    const n = Math.max(1, (Number(opt?.cols) || 1) * (Number(opt?.rows) || 1))
    return { ok: true, cols: opt?.cols || 1, rows: opt?.rows || 1, samples: Array.from({ length: n }, (_, i) => ({ luma: i === 0 ? 15 : 100, dark: i === 0 ? 1 : 0, flat: 0 })) }
  },
  extractFrame: async (file, at) => ({ ok: true, bytes: Buffer.from('frame'), at }),
  /* 大图会被切成 4×4 块（≤16 格）再标 —— 假实现也得有这一手。 */
  cropSpriteRegion: async () => ({ ok: true, bytes: Buffer.from('crop') }),
}

const fakeSheet = { ok: true, cols: 2, rows: 2, count: 4, times: [0, 30, 60, 90], images: [{ url: 'https://example.invalid/sheet.jpg' }], intervalSec: 30 }
const fakeSource = {
  resolve: async (ref) => ({
    ok: true,
    source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV1GJ411x7h7', cid: '123', url: 'https://www.bilibili.com/video/BV1GJ411x7h7' },
    title: 'B站测试片', durationSec: 120,
  }),
  getBilibiliSheet: async () => fakeSheet,
  fetchBytes: async () => Buffer.from('sprite'),
  searchBilibili: async () => ({ ok: true, items: [{ bvid: 'BV1GJ411x7h7', title: 'B站测试片' }] }),
}

const fakeScreenSheets = async ({ sheets }) => ({
  ok: true, sheets: 1, count: 1,
  cells: [{ i: (sheets?.[0]?.startIndex || 0), label: '夜景街道', note: '偏暗', kind: 'dark' }],
  error: '',
})

const makeHub = (extra = {}) => createMovieHub({
  stateDir: DIR,
  media: fakeMedia,
  source: fakeSource,
  screenSheets: fakeScreenSheets,
  labelFrames: async ({ frames }) => ({ ok: true, labels: [{ i: 0, label: '一帧画面', note: '偏亮' }], count: frames.length }),
  perceiver: { observe: async () => ({ fg: { title: '【测试】_哔哩哔哩_bilibili', proc: 'chrome' } }) },
  /* probe 结果必须带 at：identify() 里的 readBrowserUrl 只认「15 秒内」的新鲜活桥，
   * 少了 at 会退回真实 UIA 读地址栏 —— 那就不叫离线单测了（曾导致 B站一组断言随桌面状态飘）。 */
  browserBridge: { probe: async () => ({ ok: true, url: 'https://www.bilibili.com/video/BV1GJ411x7h7', title: '测试', currentTime: 12, duration: 120, paused: false, at: Date.now() }) },
  queueDm: () => {},
  searchInfo: async () => ({ year: '', genre: [], source: 'none' }),
  ...extra,
})

console.log('电影 hub 新能力（离线）\n')
try {
  /* ── 1. B站认片 → 快照索引 ── */
  {
    const hub = makeHub()
    const id1 = await hub.identify()
    check(id1.ok && id1.needConfirm === true, 'B站：认片先确认')
    check(id1.candidate && id1.candidate.title === 'B站测试片', 'B站：片名来自 view API')
    check(id1.candidate.source && id1.candidate.source.site === 'bilibili', 'B站：候选带片源')
    const cf = await hub.confirm('B站测试片')
    const pid = cf.profile.id
    check(cf.ok && cf.profile.movie?.source?.bvid === 'BV1GJ411x7h7', 'B站：建档保存片源')
    const bi = await hub.startIndex({ id: pid, url: 'https://www.bilibili.com/video/BV1GJ411x7h7' })
    check(bi.ok && bi.job.mode === 'stream', 'B站：建索引走流媒体模式')
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    const st = hub.state()
    check(st.index.ready === true && st.index.stats.mode === 'snapshot', 'B站：快照索引建好')
    check(st.index.stats.provider === 'bilibili' && st.index.stats.segments === 4, 'B站：100→4 段映射正确')
    check(Math.abs(Number(st.index.preview?.intervalSec) - 40) < 0.01, 'B站：预览间隔按有效帧数算（120/3 = 40s）')
    check(st.index.stats.dark >= 1, 'B站：暗段认出来')
    check(existsSync(join(DIR, `movie-index-${pid}.json`)), 'B站：索引落盘')
    const br = hub.browse()
    check(br.ok && br.notable.dark.length >= 1, 'B站：整片浏览有暗段')
    const se = hub.search('黑')
    check(se.ok && se.count >= 1, 'B站：搜片段命中黑屏')
    const pb = await hub.probeBridge()
    check(pb.ok && Number(pb.currentTime) === 12, '浏览器桥：probeBridge 主动探测')
    check(hub._S.bridge && hub._S.bridge.ok === true && Number(hub._S.bridge.at) > 0, '浏览器桥：探测结果写回状态')
  }

  /* ── 1a. 桌宠退出/隐藏：电影后台自动流水线必须停 ── */
  {
    const hub = makeHub()
    const off = hub.setBackgroundActive(false)
    check(off.ok === true && off.active === false, '退出桌宠：电影后台可暂停')
    check(hub.state().runtime.backgroundActive === false, 'state 里能看到电影后台已暂停')
    const t = await hub.tick({ fg: { title: '【测试】_哔哩哔哩_bilibili', proc: 'chrome' }, tops: [] })
    check(t.skipped === 'pet-off', '退出后 tick 不再认片')
    const w = hub.onWindowStatus({ fg: { title: '【测试】_哔哩哔哩_bilibili', proc: 'chrome' }, tops: [] })
    check(w.skipped === 'pet-off', '退出后窗口心跳不再触发认片')
    const s = await hub.smartTick()
    check(s.skipped === 'pet-off', '退出后智能弹幕拍也停')
    check(hub.pumpPerformance() === null, '退出后表演泵也停')
    const manual = hub.create('手动测试片')
    check(manual.ok === true && manual.profile, '暂停后台不影响手动建档')
    const on = hub.setBackgroundActive(true)
    check(on.ok === true && on.active === true, '叫她回来：电影后台可恢复')
    const resumed = await hub.tick({ fg: { title: '【测试】_哔哩哔哩_bilibili', proc: 'chrome' }, tops: [] })
    check(resumed && resumed.skipped !== 'pet-off', '恢复后 tick 不再被暂停')
  }

  /* ── 1b. 其它视频网站：没有预览图，建 live 索引 ── */
  {
    const hub = makeHub()
    const id = hub.create('通用网页视频').profile.id
    hub.setFile(id, 'https://vimeo.com/123456')
    hub.onPlayerTime({ sec: 10, duration: 120, paused: false, at: Date.now() })
    const r = await hub.startIndex({ id })
    check(r.ok && r.started === true, '通用网页：能开始建索引')
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r2) => setTimeout(r2, 5))
    const idx = hub.indexOf(id)
    check(idx && idx.mode === 'live' && idx.meta.provider === 'generic', '通用网页：建的是 live 索引，不伪装预览图')
    check(idx && idx.segments.length === 1 && idx.segments[0].t1 === 120, '通用网页：用播放器时长建立时间轴')
  }

  /* ── 1c. 重排：B站雪碧图黑格填充 → 有效帧铺满全片（不再压进片头） ── */
  {
    const paddedTimes = Array.from({ length: 100 }, (_, i) => Math.round(i * 0.96 * 1000) / 1000)
    const paddedSheet = { ok: true, cols: 10, rows: 10, count: 100, times: paddedTimes, images: [{ url: 'https://example.invalid/padded.jpg' }], intervalSec: 0.96 }
    const paddedMedia = {
      ...fakeMedia,
      decodeSpriteLuma: async () => ({
        ok: true, cols: 10, rows: 10,
        samples: Array.from({ length: 100 }, (_, i) => (i < 11 ? { luma: 100, dark: 0, flat: 0 } : { luma: 5, dark: 1, flat: 0 })),
      }),
    }
    const paddedSource = {
      ...fakeSource,
      resolve: async () => ({
        ok: true,
        source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid: 'BV1Tf4w6REJQ', cid: '456', url: 'https://www.bilibili.com/video/BV1Tf4w6REJQ' },
        title: '黑格填充测试片', durationSec: 95,
      }),
      getBilibiliSheet: async () => paddedSheet,
    }
    const hub = makeHub({ media: paddedMedia, source: paddedSource })
    const id = hub.create('黑格填充片').profile.id
    hub.setFile(id, 'https://www.bilibili.com/video/BV1Tf4w6REJQ')
    await hub.startIndex({ id })
    for (let i = 0; i < 200 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    const idx = hub.indexOf(id)
    check(idx && Number(idx.preview?.count) === 11, '重排：黑格填充裁到 11 个有效帧')
    check(idx && Math.abs(Number(idx.preview?.intervalSec) - 9.5) < 0.01, '重排：预览间隔按有效帧数算（95/10 = 9.5s）')
    check(idx && idx.segments.length === 11, '重排：11 个有效帧各成一段')
    check(idx && Number(idx.segments[idx.segments.length - 1]?.t1) === 95, '重排：末段覆盖到片长（不再剩 85 秒黑盒）')
    /* 模拟旧索引：preview 记的是名义格数 100 → 扫描时重新数有效格并校正 */
    hub.indexOf(id).preview = { ...(hub.indexOf(id).preview || {}), count: 100, intervalSec: 0.96 }
    const r = await hub.startSheetScan({ id, limit: 1 })
    check(r.ok && r.job.mode === 'bilibili', '重排：扫描走雪碧图')
    for (let i = 0; i < 200 && hub._S.sheetJob; i++) await new Promise((r2) => setTimeout(r2, 5))
    const idx2 = hub.indexOf(id)
    check(Number(idx2?.preview?.count) === 11 && Math.abs(Number(idx2?.preview?.intervalSec) - 9.5) < 0.01, '重排：扫描把旧名义格数校正回有效格数')
    const cells = idx2?.cells || []
    check(cells.length >= 1 && Number(cells[0].time) === 0, '重排：扫描标注按重排后的时间落格')
    check(idx2 && idx2.segments.some((s) => s.label === '夜景街道' && Number(s.sampleT) === 0), '重排：标注贴回第 0 段')
  }

  /* ── 2. B站雪碧图拼图识别 ── */
  {
    const hub = makeHub()
    const id = hub.create('拼图片').profile.id
    hub.setFile(id, 'https://www.bilibili.com/video/BV1GJ411x7h7')
    await hub.startIndex({ id })
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    const r = await hub.startSheetScan({ id, limit: 1 })
    check(r.ok && r.job.mode === 'bilibili', '拼图：B站走雪碧图')
    for (let i = 0; i < 100 && hub._S.sheetJob; i++) await new Promise((r2) => setTimeout(r2, 5))
    const st = hub.state()
    check(st.index.stats.labeled >= 1, '拼图：标注贴回索引')
    check(st.costs.sheet === 1, '拼图：成本记了 1 张')
    check(st.index.stats.labeled === 1, '拼图：只标 1 格不超量')
    check((hub.indexOf(id)?.cells || []).length >= 1, '拼图：B站格子按 time 存进 index.cells')
  }

  /* ── 2b. 旧索引自动重标：不用主人点「预处理」 ── */
  {
    const hub = makeHub({
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
      askModel: async () => ({ say: '{}' }),
    })
    const id = hub.create('旧索引片').profile.id
    hub.setFile(id, 'https://www.bilibili.com/video/BV1GJ411x7h7')
    await hub.startIndex({ id })
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    hub.setSetting('liveOn', true)
    for (let i = 0; i < 200 && hub._S.sheetJob; i++) await new Promise((r) => setTimeout(r, 5))
    const idx = hub.indexOf(id)
    /* 模拟旧索引：有格、只有短 label、没有 cellsVersion。 */
    idx.cells = [{ cellId: 0, time: 0, label: '旧标签', note: '', evidence: '旧标签', source: 'bili-sheet', verified: true }]
    delete idx.meta.cellsVersion
    hub._S.performance.knowledgeKey = ''
    hub._S.performance.knowledgeKickAt = 0
    hub._S.lastWindow = { title: '旧索引_哔哩哔哩_bilibili', proc: 'msedge', at: Date.now() }
    hub._S.bridge = { ok: true, currentTime: 10, duration: 120, paused: false, at: Date.now() }
    await hub.smartTick()
    check(Boolean(hub._S.sheetJob), '旧索引：播放时自动启动重标（不用点面板）')
    for (let i = 0; i < 200 && hub._S.sheetJob; i++) await new Promise((r) => setTimeout(r, 5))
    check(Number(hub.indexOf(id)?.meta?.cellsVersion) === 2, '旧索引：重标后写 cellsVersion=2')
  }

  /* ── 3. 本地片源：contact sheet + 单帧复核 ── */
  {
    const hub = makeHub()
    const id = hub.create('本地片').profile.id
    hub.setFile(id, '\\movies\\local-test.mkv')
    const bi = await hub.startIndex({ id })
    check(bi.ok && bi.job.mode === 'local', '本地：建索引走本地模式')
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    const st = hub.state()
    check(st.index.ready && st.index.stats.mode === 'local', '本地：索引建好')
    check(st.index.preview && st.index.preview.sheets.length === 1, '本地：拼图计划带上了')
    const r = await hub.startSheetScan({ id, limit: 1 })
    check(r.ok && r.job.mode === 'local', '本地：拼图任务启动')
    for (let i = 0; i < 100 && hub._S.sheetJob; i++) await new Promise((r2) => setTimeout(r2, 5))
    check(hub.state().index.stats.labeled >= 1, '本地：拼图标注落索引')
    const ins = await hub.inspect({ id, atSec: 12, ask: true })
    check(ins.ok && ins.luma === 15 && ins.label === '一帧画面', '本地：单帧复核带亮度+模型标签')
    const ins2 = await hub.inspect({ id, atSec: 12, ask: false })
    check(ins2.ok && ins2.label === '', '本地：ask=false 不调模型')
  }

  /* ── 3b. 审计回归：拒绝不建档 / 确认后能匹配 / 换 URL 清旧文件 / 无预览不假装 ready ── */
  {
    const dirA = mkdtempSync(join(tmpdir(), 'dp-movie-hub-a-'))
    const hub = makeHub({ stateDir: dirA })
    await hub.identify()
    const rej = await hub.identify({ reject: true })
    check(rej.ok && rej.skipped === true, '审计：点「不是」只跳过')
    check(hub.state().subjects.length === 0, '审计：点「不是」不建错档案')
    try { rmSync(dirA, { recursive: true, force: true }) } catch { }

    const dirB = mkdtempSync(join(tmpdir(), 'dp-movie-hub-b-'))
    const hub2 = makeHub({ stateDir: dirB })
    const id0 = await hub2.identify()
    await hub2.confirm(id0.candidate.title)
    const again = await hub2.identify()
    check(again.ok && again.matched === true, '审计：确认后同一标题能匹配（bindMatch 已补）')
    try { rmSync(dirB, { recursive: true, force: true }) } catch { }

    const dirC = mkdtempSync(join(tmpdir(), 'dp-movie-hub-c-'))
    const hub3 = makeHub({ stateDir: dirC })
    const id3 = hub3.create('切源片').profile.id
    hub3.setFile(id3, '\\movies\\old.mkv')
    hub3.setFile(id3, 'https://www.bilibili.com/video/BV1GJ411x7h7')
    const p3 = hub3.store.get('movie', id3)
    check(p3.movie.file === '' && p3.movie.sourceUrl.includes('BV1GJ411x7h7'), '审计：换 URL 会清旧本地文件')
    const bi3 = await hub3.startIndex({ id: id3 })
    check(bi3.ok && bi3.job.mode === 'stream', '审计：换 URL 后走流媒体而不是旧文件')
    try { rmSync(dirC, { recursive: true, force: true }) } catch { }

    const dirD = mkdtempSync(join(tmpdir(), 'dp-movie-hub-d-'))
    const noPrev = makeHub({ stateDir: dirD, source: { ...fakeSource, getBilibiliSheet: async () => ({ ok: false, error: '没有预览图' }) } })
    const id4 = noPrev.create('无预览片').profile.id
    noPrev.setFile(id4, 'https://www.bilibili.com/video/BV1GJ411x7h7')
    await noPrev.startIndex({ id: id4 })
    for (let i = 0; i < 100 && noPrev._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    const st4 = noPrev.state()
    check(st4.index.ready === false, '审计：没有预览图不假装索引 ready')
    check(String(st4.lastJobError || st4.job?.error || '').includes('预览图'), '审计：没有预览图要说清原因')
    try { rmSync(dirD, { recursive: true, force: true }) } catch { }
  }

  /* ── 3c. 取消旧任务不覆盖新索引 ── */
  {
    const dir = mkdtempSync(join(tmpdir(), 'dp-movie-hub-cancel-'))
    const slowMedia = {
      ...fakeMedia,
      probeMedia: async (file) => {
        await new Promise((r) => setTimeout(r, String(file).includes('slow') ? 120 : 5))
        return { ok: true, durationSec: 60, title: '测试', year: '', genre: [], hasAudio: true, hasSubs: false, chapters: [] }
      },
    }
    const hub = createMovieHub({ stateDir: dir, media: slowMedia, source: fakeSource, screenSheets: fakeScreenSheets })
    const idA = hub.create('慢片').profile.id
    hub.setFile(idA, '\\movies\\slow.mkv')
    await hub.startIndex({ id: idA })
    await new Promise((r) => setTimeout(r, 20))
    check(hub.cancelIndex().ok === true, '审计：取消索引能返回成功')
    const idB = hub.create('快片').profile.id
    hub.setFile(idB, '\\movies\\fast.mkv')
    await hub.startIndex({ id: idB })
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    await new Promise((r) => setTimeout(r, 150))
    const idx = hub.indexOf(idB)
    check(idx && idx.meta.file === '\\movies\\fast.mkv', '审计：新索引不会被取消的旧任务覆盖')
    check(!existsSync(join(dir, `movie-index-${idA}.json`)), '审计：取消的旧任务不落索引')
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }

  /* ── 3d. 自动认片：不用点「认出在看的片子」 ── */
  {
    const dir = mkdtempSync(join(tmpdir(), 'dp-movie-hub-auto-'))
    const hub = makeHub({
      stateDir: dir,
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
      browserBridge: { probe: async () => ({ ok: false, code: 'no-target', error: '没开 CDP' }) },
      browserUrlReader: async () => ({ ok: true, url: 'https://www.bilibili.com/video/BV1GJ411x7h7', title: '测试', proc: 'chrome' }),
    })
    const r = await hub.tick()
    check(r && r.auto && r.auto.created === true, '自动认片：tick 自己建了档案')
    check(hub.state().current && hub.state().current.name, '自动认片：当前影片自动设好')
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((x) => setTimeout(x, 5))
    check(hub.state().index.ready === true && hub.state().index.stats.provider === 'bilibili', '自动认片：自动建好 B站索引')
    hub.setSetting('liveOn', true)
    const t = await hub.tick()
    check(t && t.spoke !== true && String(hub.state().live.lastSpoke || '') === '', '自动陪看：不再自动发预设台词')
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }

  /* ── 3e. 后台浏览器窗口 + 加载中不误认 ── */
  {
    const dir = mkdtempSync(join(tmpdir(), 'dp-movie-hub-bg-'))
    const hub = makeHub({
      stateDir: dir,
      browserBridge: { probe: async () => ({ ok: false, code: 'no-target', error: '没开 CDP' }) },
      browserUrlReader: async () => ({ ok: true, url: 'https://www.bilibili.com/video/BV1GJ411x7h7', title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge' }),
    })
    const r = await hub.tick({
      fg: { title: 'DeepSeek Harness', proc: 'DeepSeek Harness' },
      tops: [
        { title: 'DeepSeek Harness', proc: 'DeepSeek Harness' },
        { title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge' },
      ],
    })
    check(r && r.auto && r.auto.created === true, '后台浏览器：宠物/别的窗口在前台也能认到视频')
    const loading = await hub.tick({
      fg: { title: '加载中_哔哩哔哩_bilibili', proc: 'msedge' },
      tops: [{ title: '加载中_哔哩哔哩_bilibili', proc: 'msedge' }],
    })
    check(loading && loading.auto && loading.auto.skipped === 'loading', '加载中标题不急着认片')
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }

  /* ── 3f. 换视频：地址栏缓存不能把第一次的 URL 永久钉住 ── */
  {
    const dir = mkdtempSync(join(tmpdir(), 'dp-movie-hub-switch-'))
    let fgTitle = '同一个超长前缀标题用于测试换片不会串档案的第01集_哔哩哔哩_bilibili'
    let pageUrl = 'https://www.bilibili.com/video/BV1GJ411x7h7'
    let reads = 0
    const switchSource = {
      ...fakeSource,
      resolve: async (ref) => {
        const bvid = String(ref?.bvid || '')
        const title = bvid === 'BV1xx411c7mD' ? '乙视频' : '甲视频'
        return {
          ok: true,
          source: { schema: 'deskpet-movie-source/v1', kind: 'stream', site: 'bilibili', bvid, cid: '123', url: `https://www.bilibili.com/video/${bvid}` },
          title, durationSec: 120,
        }
      },
      getBilibiliSheet: async () => fakeSheet,
    }
    const hub = makeHub({
      stateDir: dir,
      source: switchSource,
      perceiver: { observe: async () => ({ fg: { title: fgTitle, proc: 'chrome' } }) },
      browserBridge: { probe: async () => ({ ok: false, code: 'no-target', error: '没开 CDP' }) },
      browserUrlReader: async () => { reads++; return { ok: true, url: pageUrl, title: fgTitle, proc: 'chrome' } },
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
    })
    const first = await hub.tick()
    check(first && first.auto && first.auto.created === true, '换视频：第一次自动认片成功')
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    const firstId = hub.state().current.id
    fgTitle = '同一个超长前缀标题用于测试换片不会串档案的第02集_哔哩哔哩_bilibili'
    pageUrl = 'https://www.bilibili.com/video/BV1xx411c7mD'
    const second = await hub.tick()
    check(second && second.auto && second.auto.created === true, '换视频：换了标题/网址后自动认新片')
    check(hub.state().current && hub.state().current.name === '乙视频', '换视频：当前影片切到新片')
    check(hub.state().subjects.length === 2, '换视频：旧档案保留，新建新档案')
    fgTitle = '甲视频_哔哩哔哩_bilibili'
    pageUrl = 'https://www.bilibili.com/video/BV1GJ411x7h7'
    const back = await hub.tick()
    check(back && back.auto && back.auto.matched === true, '换视频：切回旧片按网址找回旧档案')
    check(hub.state().current.id === firstId && hub.state().subjects.length === 2, '换视频：切回旧片不重复建档')
    check(reads >= 3, '换视频：地址栏确实重新读了（没有永久缓存）')
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }

  /* ── 3f. 拖动进度：按新的 currentTime 重新查段，并说一句 ── */
  {
    const hub = makeHub({
      browserBridge: { probe: async () => ({ ok: false, code: 'no-target', error: '没开 CDP' }) },
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
    })
    const id = hub.create('拖动片').profile.id
    hub.setFile(id, '\\movies\\drag.mkv')
    await hub.startIndex({ id })
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    hub.setSetting('liveOn', true)
    hub.setSetting('autoDetect', false)
    hub._S.lastSpokeAt = 0
    hub._S.bridge = null
    const unknown = hub.plan()
    check(unknown.ok && unknown.speak === false && unknown.reason === 'position-unknown', '拖动：读不到进度就不拿 0 秒硬猜')
    hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: true, at: Date.now() }
    const paused = hub.plan()
    check(paused.ok && paused.speak === false && paused.reason === 'paused', '拖动：暂停时不闲聊')
    hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: false, at: Date.now() - 10_000 }
    const p1 = hub.position()
    check(p1.sec === 10 && p1.source === 'browser-cdp', '拖动：先读到拖动前的位置')
    hub._S.bridge = { ok: true, currentTime: 50, duration: 60, paused: false, at: Date.now() }
    const p2 = hub.position()
    check(p2.sec === 50, '拖动：读到拖动后的位置')
    check(hub._S.lastSeek && hub._S.lastSeek.from === 10 && hub._S.lastSeek.to === 50, '拖动：识别出位置跳变')
    const t = await hub.tick()
    check(t && t.spoke !== true, '拖动：不再自动说预设句')
  }

  /* ── 3g. 智能弹幕：T2 事件边界 → 弹幕候选 → ComVi 发出 / 暂停 ── */
  {
    const dir = mkdtempSync(join(tmpdir(), 'dp-movie-smart-'))
    const sent = []
    let t2Calls = 0
    let pausedFlag = false
    const hub = makeHub({
      stateDir: dir,
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
      browserBridge: { probe: async () => ({ ok: true, url: 'https://www.bilibili.com/video/BV1GJ411x7h7', currentTime: pausedFlag ? 21 : 20, duration: 60, paused: pausedFlag, at: Date.now() }) },
      analyzeMovieFrames: async ({ frames, event }) => {
        t2Calls++
        return {
          ok: true, scene: '暗巷', action: '角色回头', mood: '紧张',
          tags: ['horror', 'dark'], importance: 0.85, confidence: 0.9,
          evidence: '画面右侧黑影', effect: { type: 'blood', intensity: 0.6 },
          danmaku: [{ text: '这里好黑', form: 'pop', eventId: event.id, eventType: 'dark', visibleFrom: 20, visibleTo: 26, relevance: 0.9 }],
          frames: frames.length,
        }
      },
      queueDm: (text, kind, meta) => { sent.push({ text, kind, meta }) },
    })
    const id = hub.create('智能片').profile.id
    hub.setFile(id, '\\movies\\smart.mkv')
    await hub.startIndex({ id })
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    hub.setSetting('autoDetect', false)
    hub.setSetting('liveOn', true)
    hub._S.bridge = { ok: true, currentTime: 20, duration: 60, paused: false, at: Date.now() }
    const first = await hub.tick()
    check(first.spoke !== true, '智能：T2 返回前不硬发预设')
    for (let i = 0; i < 50 && !hub._S.smart.lastT2; i++) await new Promise((r) => setTimeout(r, 5))
    check(t2Calls === 1 && hub._S.smart.lastT2, '智能：事件边界触发 T2')
    const second = await hub.tick()
    check(sent.length === 1 && sent[0].text === '这里好黑', '智能：T2 候选被 ComVi 选中发出')
    check(sent[0].meta && sent[0].meta.form === 'pop', '智能：弹幕形式传到队列')
    check(sent[0].meta && sent[0].meta.effect === 'blood', '智能：特效 cue 传到队列')
    pausedFlag = true
    hub._S.bridge = { ok: true, currentTime: 21, duration: 60, paused: true, at: Date.now() }
    const before = sent.length
    const paused = await hub.tick()
    check(paused.reason === 'paused' && sent.length === before, '智能：暂停时不发弹幕')
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }

  /* ── 3h. 播放器时间（UIA）+ 探针 T2：没有 CDP 也能重新起表 ── */
  {
    const dir = mkdtempSync(join(tmpdir(), 'dp-movie-uia-'))
    const sent = []
    let t2Calls = 0
    let layerCalls = 0
    const hub = makeHub({
      stateDir: dir,
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
      browserBridge: { probe: async () => null },
      analyzeMovieFrames: async ({ frames, event }) => {
        t2Calls++
        return {
          ok: true, scene: '画面里有人', action: '抬头看镜头', mood: '平静',
          tags: ['quiet'], importance: 0.2, confidence: 0.8, evidence: '三帧里都有角色',
          effect: { type: 'none', intensity: 0 }, danmaku: [
            { text: '这一下有点帅', form: 'scroll', eventId: event.id, eventType: event.type, visibleFrom: 0, visibleTo: 30, relevance: 0.8 },
          ], frames: frames.length,
        }
      },
      queueDm: (text, kind, meta) => { sent.push({ text, kind, meta }) },
      ensureDanmakuLayer: () => { layerCalls++ },
    })
    const id = hub.create('UIA 探针片').profile.id
    hub.setFile(id, '\\movies\\uia.mkv')
    await hub.startIndex({ id })
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    hub.setSetting('autoDetect', false)
    hub.setSetting('liveOn', true)
    hub._S.bridge = null
    hub._S.playerClock = null
    hub._S.playStartAt = 0
    hub._S.lastWindow = { title: 'UIA 探针片_哔哩哔哩_bilibili', proc: 'msedge', at: Date.now() }
    /* UIA 精确时间优先于会话时钟 */
    hub._S.playerClock = { sec: 8, duration: 60, paused: false, at: Date.now() }
    const pos = hub.position()
    check(pos.source === 'browser-uia' && Math.round(pos.sec) === 8 && pos.estimated === false, 'UIA：播放器时间精确进位置')
    /* SMTC 的 Position 是快照，可能停在旧值；新鲜 UIA 播放器时间必须优先。 */
    hub._S.smtc = { app: 'MSEdge', title: 'UIA 探针片_哔哩哔哩_bilibili', sec: 2, duration: 60, status: 'Playing', at: Date.now(), lastUpdatedAt: Date.now() - 30_000 }
    const posWithStaleSmtc = hub.position()
    check(posWithStaleSmtc.source === 'browser-uia' && Math.round(posWithStaleSmtc.sec) === 8, 'SMTC：旧的媒体会话位置不能覆盖新鲜 UIA')
    hub._S.smtc = null
    hub._S.playerClock.paused = true
    check(hub.position().paused === true, 'UIA：暂停状态能传到位置')
    /* 🔴🔴 2026-11-22 真机实测（主人 Edge，B站连播）：
     *   Edge 里同时有**多个媒体会话** —— 屏幕上那一片 + 另一片。
     *   标题会滞后、时长会接近 ⇒ 只能靠**进度连续性**挑：
     *   正确的会话必须从上次 UIA 读数接着走。
     *   （实测不修时进度在 54 秒和 29 秒之间乱跳 ⇒ 弹幕整体错位。） */
    {
      hub._S.playerClock = { sec: 54, duration: 300, paused: false, at: Date.now() }
      const p0 = hub.position()
      check(p0.source === 'browser-uia' && Math.round(p0.sec) === 54, 'SMTC 多会话：先有新鲜的 UIA 读数')
      const now = Date.now()
      hub.onSmtc({
        smtcs: [
          /* 另一个片：进度跟 UIA 毫无关系 */
          { app: 'MSEdge', title: '别的一片_哔哩哔哩_bilibili', sec: 29, duration: 300, status: 'Playing', at: now, lastUpdatedAt: now - 5000 },
          /* 屏幕上那一片：进度从 54 秒接着走（快照 50 秒，5 秒前更新） */
          { app: 'MSEdge', title: 'UIA 探针片_哔哩哔哩_bilibili', sec: 50, duration: 300, status: 'Playing', at: now, lastUpdatedAt: now - 4000 },
        ],
      })
      const picked = hub._S.smtc
      check(Math.round(picked.sec) >= 54 && Math.round(picked.sec) <= 60,
        `SMTC 多会话：按进度连续性挑中屏幕上那一片（拿到 ${Math.round(picked.sec)}s，应在 54~60s）`)
      /* 清干净：下面的用例要测「完全没有任何进度」⇒ SMTC 也得清掉。 */
      hub._S.smtc = null
      hub._S.smtcSessions = []
    }
    hub._S.playerClock = null
    /* 没有 UIA/CDP 时，用第一段事件探针 T2；看到画面才起会话时钟。 */
    hub._S.playerClock = null
    hub._S.playStartAt = 0
    /* 2026-11-12：position() 新增「最后可信位置 + 流逝时间」兜底；
     *   这个用例要测"完全没有任何进度"，所以把 lastPos 也清掉。 */
    hub._S.lastPos = null
    const probe = await hub.smartTick()
    check(probe.skipped === 'probe-t2', '探针：没有进度时先跑一次 T2 看画面')
    for (let i = 0; i < 60 && !hub._S.smart.lastT2; i++) await new Promise((r) => setTimeout(r, 5))
    check(t2Calls === 1 && hub._S.playStartAt > 0, '探针：看到真实画面后起会话时钟')
    check(hub._S.smart.lastT2 && hub._S.smart.lastT2.lowValue === false, '探针：安静但有画面的场景不算低价值')
    const next = await hub.smartTick()
    check(next.spoke === true && sent.length === 1 && sent[0].text === '这一下有点帅', '探针：随后能发出 T2 弹幕')
    check(layerCalls === 1, '探针：首次发弹幕时确保显示层打开')
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }

  /* ── 3i. 高密度：一次把同事件候选里的前 5 条一起发 ── */
  {
    const dir = mkdtempSync(join(tmpdir(), 'dp-movie-high-'))
    const sent = []
    const hub = makeHub({
      stateDir: dir,
      sceneResolver: { resolve: () => ({ kind: 'video' }) },
      analyzeMovieFrames: async ({ frames, event }) => ({
        ok: true, scene: '练功画面', action: '人物在院子里练功', mood: '轻松',
        tags: ['action'], importance: 0.6, confidence: 0.9, evidence: '三帧里人物动作连续',
        effect: { type: 'none', intensity: 0 }, danmaku: [
          { text: '这一招好帅', form: 'scroll', eventId: event.id, eventType: event.type, visibleFrom: 10, visibleTo: 30, relevance: 0.8 },
          { text: '身段真好看', form: 'scroll', eventId: event.id, eventType: event.type, visibleFrom: 10, visibleTo: 30, relevance: 0.7 },
          { text: '动作好利落', form: 'scroll', eventId: event.id, eventType: event.type, visibleFrom: 10, visibleTo: 30, relevance: 0.6 },
          { text: '这气场绝了', form: 'scroll', eventId: event.id, eventType: event.type, visibleFrom: 10, visibleTo: 30, relevance: 0.5 },
        ], frames: frames.length,
      }),
      queueDm: (text, kind, meta) => { sent.push({ text, kind, meta }) },
    })
    const id = hub.create('高密度片').profile.id
    hub.setFile(id, '\\movies\\high.mkv')
    await hub.startIndex({ id })
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    hub.setSetting('autoDetect', false)
    hub.setSetting('liveOn', true)
    hub.setSetting('danmakuDensity', 'high')
    hub.setSetting('shieldOn', false)
    hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: false, at: Date.now() }
    await hub.tick()
    for (let i = 0; i < 60 && !hub._S.smart.lastT2; i++) await new Promise((r) => setTimeout(r, 5))
    await hub.tick()
    check(sent.length === 4 && sent.every((x) => x.meta && x.meta.density === 'high'), '高密度：同事件一次发 4 条')
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }

  /* ── 4. 观影口味 ── */
  {
    const hub = makeHub()
    const id = hub.create('口味片').profile.id
    for (let i = 0; i < 3; i++) hub.rateTaste('session', { id })
    for (let i = 0; i < 4; i++) hub.rateTaste('spoke', { id })
    const rt = hub.rateTaste('quiet', { id })
    check(rt.ok && rt.taste.sessions === 3 && rt.taste.spoke === 4, '口味：记账正确')
    const adv = tasteAdviceForTest(rt.taste)
    check(adv.ok && adv.reason === 'quieter' && adv.lookGapSec === 120, '口味：明显嫌吵 → 建议更安静')
    const ap = hub.applyTaste({ id })
    check(ap.ok && ap.applied === true, '口味：手动应用成功')
    check(hub.settings.lookGapSec === 120, '口味：设置真的改了')
    const quiet = await hub.comment('闲聊一句', 'chatter')
    check(quiet.ok === false && quiet.reason === 'chatter-off', '口味：关闲聊后 chatter 被拦')
  }

  /* ── 5. 浏览器桥进度 ── */
  {
    const hub = makeHub()
    hub._S.bridge = { ok: true, currentTime: 12, duration: 120, at: Date.now() }
    const pos = hub.position()
    check(pos.source === 'browser-cdp' && pos.sec === 12 && pos.estimated === false, '浏览器桥：currentTime 当进度')
  }
} finally {
  try { rmSync(DIR, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
