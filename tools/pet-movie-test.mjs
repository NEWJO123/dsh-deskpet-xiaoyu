/**
 * tools/pet-movie-test.mjs —— 电影专区离线测试
 * ============================================================================
 * 覆盖：
 *   认片（窗口标题 → 片名 / 网上资料白名单 / 时间码）
 *   索引（切点 + 采样帧 + 音频包络 → 段落表；dark/loud/dense/quiet 规则）
 *   提前知道（查索引 → 该提醒 / 该闭嘴）
 *   陪看（看一帧 → 只记看到的；吐槽出口；安静模式）
 *   记忆（整理成人物/时间线）
 *   解析器（ffprobe / showinfo / astats / 灰度帧 / 模型 JSON）
 * 全程不调真 ffmpeg、不调真模型、不截图。
 */
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMovieHub, extractWhitelist, guessTitleFromWindow, timecodeFromTitle } from '../lib/pet-movie.mjs'
import {
  applyLabels, buildIndex, formatTimecode, indexStats, lookupAhead, parseTimecode,
  pickSegmentsToLabel, planReminder, rebaseSampleTimes, segmentAt,
} from '../lib/pet-movie-index.mjs'
import { bucketAudio, framesFromGray, parseAudioEnvelope, parseCutTimes, parseProbeJson } from '../lib/pet-movie-media.mjs'
import { parseLabelJson } from '../lib/pet-movie-label.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('电影专区（离线）\n')

/* ── 1. 认片 ── */
{
  check(guessTitleFromWindow('Fate.Zero 01 - PotPlayer', 'PotPlayerMini64') === 'Fate.Zero 01', 'PotPlayer 标题去掉播放器后缀')
  check(guessTitleFromWindow('Inception.mkv - VLC media player', 'vlc') === 'Inception', 'VLC 标题去掉后缀和扩展名')
  check(guessTitleFromWindow('沙丘 2021 1080P', 'Video.UI') === '沙丘 2021', '去掉画质后缀')
  check(guessTitleFromWindow('', 'x') === '', '空标题不瞎猜')
  const wl = extractWhitelist('《沙丘》2021 科幻 冒险 剧情 讲述…（含大量剧情正文）')
  check(wl.year === '2021' && wl.genre.includes('科幻'), '网上资料只取白名单（年份 + 类型）')
  check(!JSON.stringify(wl).includes('剧情正文'), '白名单里没有正文')
  check(timecodeFromTitle('Movie.mkv - PotPlayer [01:23:45]') === 5025, '标题里的时间码能读出来')
  check(timecodeFromTitle('Movie 16:9 1080p') === null, '16:9 不是时间码')
}

/* ── 1b. 有效帧重排（B站雪碧图黑格填充：名义格时间会把有效帧压进片头） ── */
{
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ t: i * 0.96, luma: 100, dark: 0, flat: 0 }))
  const r95 = rebaseSampleTimes(mk(11), 95)
  check(r95.length === 11 && r95[0].t === 0 && r95[10].t === 95, '重排：11 帧铺满 95s（末帧对齐片长）')
  check(Math.abs(r95[1].t - 9.5) < 0.01, '重排：间隔 = 95/10 = 9.5s')
  check(r95[3].luma === 100 && r95[3].dark === 0 && r95[3].flat === 0, '重排：只改 t，不动 luma/dark/flat')
  check(rebaseSampleTimes(mk(14), 71)[13].t === 71, '重排：14 帧铺满 71s')
  check(rebaseSampleTimes(mk(32), 213)[31].t === 213, '重排：32 帧铺满 213s')
  check(rebaseSampleTimes(mk(166), 879)[165].t === 879, '重排：166 帧铺满 879s（多图雪碧图）')
  check(rebaseSampleTimes(mk(1), 95)[0].t === 0, '重排：单帧 t=0')
  check(rebaseSampleTimes([], 95).length === 0, '重排：空输入返回空')
  check(rebaseSampleTimes(mk(3), 0)[2].t === 1.92, '重排：没有片长就原样返回，不乱排')
}

/* ── 2. 索引规则 ── */
const SEG = {
  cuts: [10, 20, 30, 40],
  frames: [
    { t: 2, luma: 200, dark: 0 }, { t: 5, luma: 210, dark: 0 },
    { t: 12, luma: 20, dark: 1 }, { t: 15, luma: 15, dark: 1 },
    { t: 22, luma: 100, dark: 0.1 }, { t: 25, luma: 110, dark: 0 },
    { t: 35, luma: 90, dark: 0.2 }, { t: 45, luma: 95, dark: 0.1 },
  ],
  audio: [
    { t: 2, rms: -40 }, { t: 5, rms: -42 },
    { t: 12, rms: -50 }, { t: 15, rms: -52 },
    { t: 22, rms: -10 }, { t: 25, rms: -12 },
    { t: 35, rms: -50 }, { t: 45, rms: -52 },
  ],
}
{
  const idx = buildIndex({
    meta: { title: '测试片', durationSec: 60, file: 'x.mkv', hasAudio: true },
    cuts: SEG.cuts, frames: SEG.frames, audio: SEG.audio, threshold: 0.08, builtAt: 123,
  })
  check(idx.schema === 'deskpet-movie-index/v1', '索引有 schema')
  check(idx.segments.length === 5, '切点把片子切成 5 段')
  const dark = idx.segments.find((s) => s.kind === 'dark')
  check(dark && dark.t0 === 10 && dark.t1 === 20, '黑段被认出来（暗）')
  const loud = idx.segments.find((s) => s.kind === 'loud')
  check(loud && loud.t0 === 20, '响段被认出来（音量高）')
  check(segmentAt(idx, 12).kind === 'dark', '按时间能定位到段')
  const ahead = lookupAhead(idx, 8, 30)
  check(ahead.some((s) => s.kind === 'dark'), '能查到"接下来有什么"')
  check(ahead.every((s) => s.t1 > 8), '不会把已经过去的段算成未来')
  const st = indexStats(idx)
  check(st.segments === 5 && st.cuts === 4 && st.dark >= 1, '统计能给面板用')
  check(parseTimecode('01:02:03') === 3723 && formatTimecode(3723) === '01:02:03', '时间码互转')
}

/* ── 3. 提前知道：该提醒 / 该闭嘴 ── */
{
  const idx = buildIndex({
    meta: { title: '测试片', durationSec: 60 },
    cuts: SEG.cuts, frames: SEG.frames, audio: SEG.audio,
  })
  const p1 = planReminder(idx, 8, { enabled: true, windowSec: 30 })
  check(p1.speak === true && p1.reason === 'upcoming-dark', '马上要黑屏 ⇒ 该提醒')
  check(String(p1.hint || '').includes('看不清'), '提醒只说现象，不说剧情')
  const p2 = planReminder(idx, 11, { enabled: true, windowSec: 30 })
  check(p2.speak === true && p2.reason === 'upcoming-loud', '马上要响 ⇒ 该提醒')
  const p3 = planReminder(idx, 8, { enabled: true, quiet: true })
  check(p3.speak === false && p3.reason === 'quiet-mode', '安静模式 ⇒ 闭嘴')
  const p4 = planReminder(idx, 8, { enabled: false })
  check(p4.speak === false && p4.reason === 'off', '没开 ⇒ 不说')
  const p5 = planReminder(idx, 22, { enabled: true, windowSec: 5 })
  check(p5.speak === false, '窗口内没事 ⇒ 不硬找话说')
  const dense = buildIndex({
    meta: { durationSec: 30 }, cuts: [1, 2, 3, 4, 5, 6, 7, 8],
    frames: [{ t: 0.5, luma: 100 }], audio: [],
  })
  const p6 = planReminder(dense, 4.5, { enabled: true, windowSec: 30 })
  check(p6.speak === false && p6.reason === 'dense-cut-quiet', '快切段 ⇒ 闭嘴不打扰')
}

/* ── 4. 解析器 ── */
{
  const probe = parseProbeJson(JSON.stringify({
    format: { duration: '3725.4', tags: { TITLE: '测试片', DATE: '2021-03-01', GENRE: '科幻,冒险' } },
    streams: [
      { codec_type: 'video' }, { codec_type: 'audio' }, { codec_type: 'subtitle' },
    ],
    chapters: [{ time_base: '1/1000', start: '0', tags: { title: '第一幕' } }],
  }))
  check(probe.ok && probe.durationSec === 3725.4, 'ffprobe 时长能读')
  check(probe.title === '测试片' && probe.year === '2021', 'ffprobe 标题/年份能读')
  check(probe.genre.includes('科幻') && probe.hasAudio && probe.hasSubs, '类型/音轨/字幕轨都能读')
  const cuts = parseCutTimes('[Parsed_showinfo_1 @ x] n:0 pts:100 pts_time:6.023242 ...\n[Parsed_showinfo_1 @ y] n:1 pts:200 pts_time:12.5')
  check(cuts.length === 2 && cuts[0] === 6.023242, '切点时间能解析')
  const env = parseAudioEnvelope('frame:0 pts:0 pts_time:0\nlavfi.astats.Overall.RMS_level=-60.8\nframe:1 pts:1024 pts_time:1.0\nlavfi.astats.Overall.RMS_level=-21.0')
  check(env.length === 2 && Math.abs(env[1].rms + 21) < 0.01, '音频 RMS 能解析')
  const bucketed = bucketAudio([{ t: 0.1, rms: -20 }, { t: 0.9, rms: -30 }, { t: 1.2, rms: -40 }], 1)
  check(bucketed.length === 2 && bucketed[0].rms === -25, 'RMS 能按秒聚桶')
  const gray = Buffer.alloc(32 * 32 * 2)
  gray.fill(0, 0, 32 * 32)
  gray.fill(200, 32 * 32, 64 * 32)
  const frames = framesFromGray(gray, { width: 32, height: 32, everySec: 10 })
  check(frames.length === 2 && frames[0].luma === 0 && frames[0].dark === 1, '灰度帧能算亮度/暗部')
  check(frames[1].luma === 200 && frames[1].dark === 0, '第二帧统计正确')
  const lab = parseLabelJson('{"label":"走廊里有人","note":"很暗"}')
  check(lab.ok && lab.label === '走廊里有人', '模型 JSON 标注能解析')
  const lab2 = parseLabelJson('一个普通的夜晚')
  check(lab2.ok && lab2.label === '一个普通的夜晚', '模型吐纯文本也能兜住')
  const lab3 = parseLabelJson('')
  check(lab3.ok === false, '模型没回内容 ⇒ 如实失败')
}

/* ── 5. hub：认片 → 建索引 → 提前知道 → 陪看 → 记忆 ── */
{
  const DIR = mkdtempSync(join(tmpdir(), 'deskpet-movie-'))
  try {
    let fg = { title: 'Fate.Zero 01 - PotPlayer', proc: 'PotPlayerMini64' }
    const dm = []
    const clears = []
    const fakeMedia = {
      probeMedia: async () => ({ ok: true, durationSec: 60, title: 'Fate.Zero 01', year: '2011', genre: ['科幻'], hasAudio: true, hasSubs: true, chapters: [] }),
      detectCuts: async () => ({ ok: true, cuts: SEG.cuts, threshold: 0.08 }),
      sampleFrames: async () => ({ ok: true, frames: SEG.frames, everySec: 15 }),
      audioEnvelope: async () => ({ ok: true, windows: SEG.audio }),
      extractFrame: async () => ({ ok: true, bytes: Buffer.from([1, 2, 3]) }),
    }
    const hub = createMovieHub({
      stateDir: DIR,
      log: () => {},
      now: () => Date.now(),
      perceiver: { observe: async () => ({ fg, tops: [fg], metrics: null }) },
      sceneResolver: {
        resolve: (f) => (String(f?.title || '').includes('PotPlayer')
          ? { kind: 'video', appId: 'video.potplayer', label: 'PotPlayer', confidence: 0.9 }
          : { kind: 'other', appId: 'unknown', label: '其他', confidence: 0.3 }),
      },
      vision: {
        look: async () => ({
          ok: true, summary: '一个女孩站在雨里的走廊上', details: ['走廊很暗'],
          confidence: 0.8, unsure: [], say: '这氛围有点吓人', say_lines: ['这氛围有点吓人'],
        }),
      },
      askModel: async () => ({ say: '{"characters":[{"name":"卫宫士郎","role":"主角"}],"timeline":[{"at":"第1条","event":"雨天走廊"}]}' }),
      queueDm: (t, kind) => dm.push({ t, kind }),
      clearDanmaku: (why) => clears.push(why),
      persona: () => '',
      media: fakeMedia,
      labelFrames: async ({ frames }) => ({ ok: true, labels: frames.map((f) => ({ i: f.i, label: '标注', note: '' })), count: frames.length }),
      searchInfo: async () => ({ year: '2011', genre: ['科幻'], source: 'web' }),
    })

    /* 认片：先要确认 */
    const id1 = await hub.identify()
    check(id1.ok && id1.needConfirm === true, '认片：第一次先问一句')
    check(id1.candidate.title === 'Fate.Zero 01', '候选片名来自窗口标题')
    const cf = await hub.confirm('Fate.Zero 01')
    check(cf.ok && cf.profile && cf.profile.id, '确认后建档')
    const pid = cf.profile.id

    /* 状态接口 */
    const st0 = await hub.state()
    check(st0.ok && st0.current && st0.current.id === pid, '状态接口带当前影片')
    check(st0.subjects.length === 1, '电影列表能读出来')
    check(st0.index.ready === false, '还没建索引时不假装有')

    /* 建索引（假 ffmpeg） */
    hub.setFile(pid, '\\movies\\fate.mkv')
    const bi = await hub.startIndex({ id: pid })
    check(bi.ok && bi.started === true, '建索引能启动')
    for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
    const st1 = await hub.state()
    check(st1.index.ready === true, '索引建好了')
    check(st1.index.stats.segments === 5 && st1.index.stats.dark >= 1, '索引统计正确')
    check(existsSync(join(DIR, `movie-index-${pid}.json`)), '索引落盘了')
    const evidence = JSON.parse(String(readFileSync(join(DIR, `movie-evidence-${pid}.json`), 'utf8') || '{}'))
    check(evidence && Array.isArray(evidence.raw?.cuts), '证据包留了原始切点')

    /* 提前知道：把播放位置设在 8 秒（黑段前） */
    await hub.setSetting('liveOn', true)
    hub.setAnchor({ id: pid, sec: 8 })
    const pl = hub.plan()
    check(pl.ok && pl.speak === true && pl.reason === 'upcoming-dark', '查索引 ⇒ 该提醒')

    /* 模型标注（限量、可关） */
    const lb = await hub.labelIndex({ id: pid, limit: 3 })
    check(lb.ok && lb.count > 0 && lb.count <= 3, '模型标注限量执行')
    const st2 = await hub.state()
    check(st2.index.stats.labeled > 0, '标注贴回索引了')

    /* 陪看：看一帧 ⇒ 只记看到的 */
    await hub.setSetting('liveOn', true)
    const lk = await hub.look({ id: pid })
    check(lk.ok === true, '陪看能看一帧')
    const prof = hub.store.get('movie', pid)
    check((prof.observations || []).length === 1, '看到的记进档案了')

    /* 关掉电影陪伴必须清旧片弹幕，不能留队列继续飘。 */
    await hub.setSetting('liveOn', false)
    check(clears.includes('movie-off'), '关电影陪伴会清旧弹幕')
    await hub.setSetting('liveOn', true)

    /* 整理记忆：人物/时间线 */
    const org = await hub.organize({ id: pid })
    check(org.ok && org.characters === 1 && org.timeline === 1, '能整理成人物/时间线')
    const facts = (hub.store.get('movie', pid).facts || []).map((f) => f.category)
    check(facts.includes('characters') && facts.includes('timeline'), '人物/时间线进了档案')

    /* 吐槽出口 + 安静模式 */
    const c1 = await hub.comment('这段要黑屏了', 'remind')
    check(c1.ok && dm.length === 1 && dm[0].kind === 'movie', '提醒走弹幕出口')
    await hub.setSetting('quiet', true)
    const c2 = await hub.comment('闲聊一句', 'chatter')
    check(c2.ok === false && c2.reason === 'quiet-mode', '安静模式 ⇒ 闲聊被拦')
    await hub.setSetting('quiet', false)

    /* 一拍：不是视频就跳过 */
    fg = { title: '记事本', proc: 'Notepad' }
    const tk = await hub.tick()
    check(tk.skipped === 'not-video', '不是视频 ⇒ 这一拍跳过')
  } finally {
    try { rmSync(DIR, { recursive: true, force: true }) } catch { }
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
