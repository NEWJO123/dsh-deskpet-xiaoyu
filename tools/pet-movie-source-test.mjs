/**
 * tools/pet-movie-source-test.mjs —— 电影片源适配 + 快照索引 + 拼图标注（离线）
 * ============================================================================
 * 覆盖：
 *   ① 网址/窗口标题/本地路径 → 片源（B站 / YouTube / 通用浏览器）
 *   ② B站 view / videoshot 返回归一（不联网，喂固定 JSON）
 *   ③ YouTube playerResponse / storyboard spec 解析（不联网）
 *   ④ 快照索引（100 帧雪碧图）→ 段落表 / 浏览 / 搜索
 *   ⑤ 拼图标注 JSON 解析（不调模型）
 * 全程不联网、不调 ffmpeg、不调模型、不写盘。
 */
import { readFileSync } from 'node:fs'
import {
  cleanSiteTitle, createMovieSource, detectSource, findUrl, normalizeBilibiliView, normalizeBilibiliVideoshot,
  parseBilibiliRef, parseDurationText, parseYoutubePlayerResponse, parseYoutubeStoryboardSpec,
  parseYoutubeRef, timesForFrames,
} from '../lib/pet-movie-source.mjs'
import { browseIndex, buildSnapshotIndex, searchSegments } from '../lib/pet-movie-index.mjs'
import { parseSheetJson, screenSheet, MOVIE_SHEET_SYSTEM } from '../lib/pet-movie-label.mjs'
import { parseBrowserUrlOutput } from '../lib/pet-browser-url.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('电影片源适配（离线）\n')

/* ── 1. 网址识别 ── */
{
  check(findUrl('看这个 https://www.bilibili.com/video/BV1GJ411x7h7 好看') === 'https://www.bilibili.com/video/BV1GJ411x7h7', '从文字里抠出网址')
  const b = parseBilibiliRef('https://www.bilibili.com/video/BV1GJ411x7h7?p=2')
  check(b && b.bvid === 'BV1GJ411x7h7' && b.page === 2, 'B站 BV 号 + 分P')
  check(parseBilibiliRef('av170001') && parseBilibiliRef('av170001').aid === '170001', 'B站 av 号')
  check(parseBilibiliRef('https://b23.tv/abc') !== null, 'b23 短链认得出是 B站')
  check(detectSource({ url: 'https://www.bilibili.com/video/av170001' }).site === 'bilibili', 'av 链接能认成 B站')
  check(detectSource({ url: 'https://b23.tv/abc' }).site === 'bilibili', 'b23 短链能认成 B站')
  check(parseBilibiliRef('随便一个标题') === null, '普通标题不当成 B站')
  const y = parseYoutubeRef('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  check(y && y.videoId === 'dQw4w9WgXcQ', 'YouTube watch 链接')
  check(parseYoutubeRef('https://youtu.be/dQw4w9WgXcQ')?.videoId === 'dQw4w9WgXcQ', 'YouTube 短链')
  check(parseYoutubeRef('https://www.youtube.com/shorts/abcDEF12345')?.videoId === 'abcDEF12345', 'YouTube Shorts')
  check(parseYoutubeRef('https://www.bilibili.com/video/BV1GJ411x7h7') === null, 'B站链接不当成 YouTube')
}

/* ── 2. 来源判定 ── */
{
  const local = detectSource({ file: '\\movies\\fate.mkv' })
  check(local.kind === 'local' && local.site === 'local', '本地文件 → local')
  const b = detectSource({ url: 'https://www.bilibili.com/video/BV1GJ411x7h7', title: '【测试】_哔哩哔哩_bilibili' })
  check(b.site === 'bilibili' && b.bvid === 'BV1GJ411x7h7', 'B站网址 → bilibili + bvid')
  const y = detectSource({ url: 'https://youtu.be/dQw4w9WgXcQ', title: 'Test - YouTube' })
  check(y.site === 'youtube' && y.videoId === 'dQw4w9WgXcQ', 'YouTube 网址 → youtube + videoId')
  const br = detectSource({ title: '【测试影片】_哔哩哔哩_bilibili', proc: 'chrome' })
  check(br.kind === 'browser' && br.site === 'bilibili', '浏览器标题带 B站后缀 → browser/bilibili')
  const gen = detectSource({ title: '某个网页视频 - Google Chrome', proc: 'msedge' })
  check(gen.kind === 'browser' && gen.site === 'generic', '普通浏览器 → generic')
  const genUrl = detectSource({ url: 'https://vimeo.com/123456', title: '一段视频 - Google Chrome' })
  check(genUrl.kind === 'browser' && genUrl.site === 'generic' && genUrl.url.includes('vimeo.com'), '其它视频网站 URL → generic 直播片源')
  check(detectSource({ title: '记事本', proc: 'notepad' }).kind === 'unknown', '非浏览器 → unknown')
  check(cleanSiteTitle('【测试】_哔哩哔哩_bilibili', 'bilibili') === '【测试】', '去掉 B站后缀')
  check(cleanSiteTitle('Test Video - YouTube', 'youtube') === 'Test Video', '去掉 YouTube 后缀')
}

/* ── 3. B站数据归一 ── */
{
  const v = normalizeBilibiliView({
    bvid: 'BV1GJ411x7h7', aid: 123, cid: 456, title: '测试影片', duration: 213, pic: '//i0.hdslb.com/a.jpg',
    pages: [{ page: 1, cid: 456, part: '第一集', duration: 213 }, { page: 2, cid: 789, part: '第二集', duration: 100 }],
  })
  check(v.ok && v.title === '测试影片', 'B站 view：标题')
  check(v.durationSec === 213 && v.source.cid === '456', 'B站 view：时长/cid')
  check(v.pages.length === 2 && v.pages[1].cid === '789', 'B站 view：分P')
  check(v.source.url.includes('BV1GJ411x7h7'), 'B站 view：标准链接')
  const s = normalizeBilibiliVideoshot({
    image: ['//i0.hdslb.com/bfs/videoshot/1.jpg'], img_x_len: 10, img_y_len: 10,
    img_x_size: 160, img_y_size: 90,
  }, 213)
  check(s.ok && s.images[0].url === 'https://i0.hdslb.com/bfs/videoshot/1.jpg', 'B站 videoshot：补 https')
  check(s.cols === 10 && s.rows === 10 && s.count === 100, 'B站 videoshot：10×10')
  check(s.times.length === 100 && s.times[0] === 0 && Math.abs(s.times[99] - 213) < 0.01, 'B站 videoshot：100 个时间戳')
  const multi = normalizeBilibiliVideoshot({ image: ['//a.jpg', '//b.jpg'], img_x_len: 2, img_y_len: 2 }, 100)
  check(multi.ok && multi.count === 8 && multi.sheets.length === 2, 'B站 videoshot：多图按 2×2×2 计 8 格')
  check(Math.abs(s.intervalSec - 2.152) < 0.01, 'B站 videoshot：间隔 2.152 秒')
  check(normalizeBilibiliVideoshot({}, 10).ok === false, 'B站 videoshot：没图如实失败')
  check(timesForFrames(5, 40).join(',') === '0,10,20,30,40', '等间隔时间戳')
  check(parseDurationText('03:33') === 213 && parseDurationText('1:02:03') === 3723, 'B站时长文本转秒')
}

/* ── 4. YouTube 解析 ── */
{
  const html = 'var ytInitialPlayerResponse = {"videoDetails":{"title":"Test Video","lengthSeconds":"120"},"storyboards":{"playerStoryboardSpecRenderer":{"spec":"https://i.ytimg.com/sb/x/storyboard3_L$L/$N.jpg|160#90#100#5#5"}}};'
  const p = parseYoutubePlayerResponse(html)
  check(p.ok && p.title === 'Test Video' && p.durationSec === 120, 'YouTube：标题/时长')
  check(p.storyboardSpec.includes('storyboard3'), 'YouTube：storyboard spec')
  const sb = parseYoutubeStoryboardSpec(p.storyboardSpec, 120)
  check(sb.ok && sb.cols === 5 && sb.rows === 5 && sb.count === 100, 'YouTube：storyboard 5×5×100')
  check(sb.images[0].url.includes('L0') && sb.images[0].url.includes('M0'), 'YouTube：替换 $L/$N')
  check(parseYoutubeStoryboardSpec('', 120).ok === false, 'YouTube：空 spec 如实失败')
  check(parseYoutubePlayerResponse('<html>nothing</html>').ok === false, 'YouTube：普通网页如实失败')
}

/* ── 5. 快照索引 ── */
{
  const samples = []
  for (let i = 0; i < 10; i++) samples.push({ t: i * 10, luma: i === 3 ? 20 : 100, dark: i === 3 ? 1 : 0 })
  const idx = buildSnapshotIndex({
    meta: { title: '测试', durationSec: 100, provider: 'bilibili', sourceUrl: 'https://x' },
    samples, cols: 5, rows: 2, provider: 'bilibili', builtAt: 1,
  })
  check(idx.schema === 'deskpet-movie-index/v1' && idx.mode === 'snapshot', '快照索引：schema/mode')
  check(idx.segments.length === 10, '快照索引：10 段')
  check(idx.segments[3].kind === 'dark' && idx.segments[3].luma === 20, '快照索引：暗段认出来')
  check(idx.segments[0].t0 === 0 && idx.segments[9].t1 === 100, '快照索引：首尾对齐')
  check(idx.preview.count === 10 && idx.preview.kind === 'bilibili', '快照索引：预览信息')
  const empty = buildSnapshotIndex({ meta: { title: '空', durationSec: 60 }, samples: [] })
  check(empty.segments.length === 1 && empty.segments[0].kind === 'normal', '快照索引：没样本也有一段兜底')
  const b = browseIndex(idx)
  check(b.ok && b.stats.segments === 10 && b.notable.dark.length === 1, '整片浏览：统计 + 暗段')
  const s1 = searchSegments(idx, '黑')
  check(s1.length === 1 && s1[0].i === 3, '本地搜片段：黑 → 暗段')
  const s2 = searchSegments(idx, '不存在的词')
  check(s2.length === 0, '本地搜片段：没命中就空')
}

/* ── 5b. 浏览器地址栏读取输出 ── */
{
  const r = parseBrowserUrlOutput('{"ok":true,"url":"https://www.bilibili.com/video/BV1GJ411x7h7/","title":"测试","proc":"msedge","edit":"地址和搜索栏"}')
  check(r.ok && r.url.includes('BV1GJ411x7h7') && r.proc === 'msedge', '浏览器地址栏：解析 UIA 输出')
  check(parseBrowserUrlOutput('{"ok":false,"error":"前台不是浏览器"}').ok === false, '浏览器地址栏：没读到如实失败')
  check(parseBrowserUrlOutput('not json').ok === false, '浏览器地址栏：坏输出不抛')
}

/* ── 6. 拼图标注 JSON ── */
{
  const r = parseSheetJson('{"cells":[{"i":0,"label":"夜景街道","note":"偏暗","kind":"dark"},{"i":2,"label":"两个人"}],"summary":"夜晚"}', { count: 25 })
  check(r.ok && r.cells.length === 2, '拼图 JSON：解析单元格')
  check(r.cells[0].kind === 'dark' && r.cells[1].i === 2, '拼图 JSON：序号/类型')
  check(r.summary === '夜晚', '拼图 JSON：摘要')
  const arr = parseSheetJson('[{"i":1,"label":"室内"}]', { count: 4 })
  check(arr.ok && arr.cells[0].i === 1, '拼图 JSON：直接数组也收')
  check(parseSheetJson('', { count: 4 }).ok === false, '拼图 JSON：空回复如实失败')
  check(parseSheetJson('{"cells":[]}', { count: 4 }).ok === false, '拼图 JSON：没格子如实失败')
  check(parseSheetJson('{"cells":[{"i":99,"label":"越界"}]}', { count: 4 }).ok === false, '拼图 JSON：越界序号丢掉')
  const rich = parseSheetJson('{"cells":[{"i":0,"label":"Switch 粉色赛道","note":"LAP 5/7、第2名、55km/h、金币08"}]}', { count: 4 })
  check(rich.ok && rich.cells[0].note.includes('LAP 5/7') && rich.cells[0].note.includes('55km/h'), '拼图 JSON：note 的具体画面信息保留')
  check(MOVIE_SHEET_SYSTEM.includes('note') && MOVIE_SHEET_SYSTEM.includes('屏幕上的字'), '拼图 prompt：要求写屏幕上的字/数字，不只贴标签')
  check(MOVIE_SHEET_SYSTEM.includes('顿号'), '拼图 prompt：多信息点用顿号分隔（锚点才能按条目切）')
  check(MOVIE_SHEET_SYSTEM.includes('不要漏格'), '拼图 prompt：要求覆盖所有格，不许漏')

  /* 🔴🔴 2026-11-22 真机实测（B站）：推理模型**吐不出规整 JSON** ——
   *   48 块里 10 块栽在「模型输出不是 JSON」，其余块也只标出 1.1 格（该 4 格）
   *   ⇒ 那些格子没有画面事实 ⇒ 弹幕只能写「诶？好家伙」⇒ 跟视频对不上。
   *   ⇒ 加两条兜底：每行一条的纯文本 + 从截断 JSON 里捡完整对象。 */
  const lines = parseSheetJson('0|夜景街道|路灯、积水、远处车灯\n1|室内厨房|灶台、两个人\n2|看不清|黑屏', { count: 4 })
  check(lines.ok && lines.cells.length === 3, '兜底：每行一条 `序号|标签|备注` 也能解析')
  check(lines.cells[0].label === '夜景街道' && lines.cells[0].note.includes('积水'), '兜底：行格式的标签/备注对')
  check(lines.cells[2].label === '看不清', '兜底：看不清也照实收（不留空）')
  const noisy = parseSheetJson('好的，我来标注：\n0|街景|汽车、路灯\n1|室内|沙发、台灯\n以上。', { count: 4 })
  check(noisy.ok && noisy.cells.length === 2, '兜底：模型带废话也能挑出来')
  const fullwidth = parseSheetJson('0｜街景｜汽车、路灯\n1｜室内｜沙发', { count: 4 })
  check(fullwidth.ok && fullwidth.cells.length === 2, '兜底：全角竖线也认')
  const trunc = parseSheetJson('{"cells":[{"i":0,"label":"街景","note":"汽车"},{"i":1,"label":"室内","note":', { count: 4 })
  check(trunc.ok && trunc.cells.length === 2, '兜底：截断的 JSON 也能把完整的格子捡回来')
  check(trunc.cells[0].note === '汽车', '兜底：捡回来的备注是对的')
}

/* ── 6b. 拼图识图：10×10 全格收（B站雪碧图按 8×8 描述会把 36 格直接丢掉） ── */
{
  const seen = {}
  const fakeLlm = {
    resolveModelInfo: async () => ({ inputModalities: ['image'] }),
    stream: async function* (req) {
      seen.maxTokens = req.maxTokens
      const textPart = (req.messages?.[0]?.content || []).find((b) => b.type === 'text')
      seen.text = String(textPart?.text || '')
      yield { type: 'text-delta', text: JSON.stringify({ labels: Array.from({ length: 100 }, (_, i) => `格${i}`), summary: '十乘十' }) }
      yield { type: 'finish' }
    },
  }
  const fakeAttachments = { saveImage: async (x) => ({ id: 'att-' + String(x?.name || '') }) }
  const r = await screenSheet({
    bytes: Buffer.from('sprite'), cols: 10, rows: 10, maxCells: 100,
    times: Array.from({ length: 100 }, (_, i) => i),
    getLlm: () => fakeLlm, getAttachments: () => fakeAttachments,
    routeOf: () => ({ provider: 'test', model: 'test' }),
  })
  check(r.ok && r.cells.length === 100 && Number(r.cells[99]?.i) === 99, '拼图识图：10×10 一百格全收（不再截断到 64）')
  check(seen.text.includes('10 列 × 10 行') && seen.text.includes('共 100 格'), '拼图识图：按真实 10×10 网格描述给模型')
  check(seen.maxTokens === 6000, '拼图识图：默认 maxTokens 抬到 6000（够写具体 note）')
}

/* ── 6c. 腾讯 / 爱奇艺：官方公开接口拿真实播放地址（不碰浏览器） ── */
{
  const qq = detectSource({ url: 'https://v.qq.com/x/cover/mzc002006266llu/x41025f9wo7.html' })
  check(qq.site === 'tencent' && qq.vid === 'x41025f9wo7' && qq.cid === 'mzc002006266llu', '腾讯：网址认出 vid/cid')
  const iq = detectSource({ url: 'https://www.iqiyi.com/v_1i884w9hx98.html' })
  check(iq.site === 'iqiyi' && iq.qid === '1i884w9hx98', '爱奇艺：网址认出页面 id')

  const qqBody = 'QZOutputJson=' + JSON.stringify({
    fl: { fi: [{ name: 'shd', cname: '准高清;(720P)', drm: 0, height: 720 }, { name: 'hd', cname: '标清;(480P)', drm: 0, height: 480 }] },
    vl: { vi: [{
      vid: 'x41025f9wo7', ti: '多喜一家人_01', td: '2751.13', vw: 864, vh: 486, drm: 0,
      fn: 'gzc_test.mp4', fvkey: 'FAKEKEY', cid: 'mzc002006266llu',
      ul: { ui: [{ url: 'http://1.2.3.4/vlive.qqvideo.tc.qq.com/AAA', lmt: 1 }] },
      dotinfo: JSON.stringify({ dot: [{ start_time: 105240, end_time: 121040 }] }),
    }] },
  }) + ';'
  const qqSource = createMovieSource({ fetchText: async () => qqBody })
  const qqPlay = await qqSource.getTencentPlayurl({ vid: 'x41025f9wo7' })
  check(qqPlay.ok === true && qqPlay.url.includes('gzc_test.mp4') && qqPlay.url.includes('vkey=FAKEKEY'), '腾讯：拼出 mp4 直链（url+fn+vkey）')
  check(qqPlay.durationSec === 2751.13 && qqPlay.height === 486, '腾讯：拿到片长和分辨率')
  check(qqPlay.adRanges.length === 1 && Math.round(qqPlay.adRanges[0].startSec) === 105, '腾讯：拿到广告插播时间段（别把广告当剧情）')

  const qqBad = createMovieSource({ fetchText: async () => 'QZOutputJson={"code":"x"}' })
  check((await qqBad.getTencentPlayurl({ vid: 'x1' })).ok === false, '腾讯：接口没给流 ⇒ 如实失败')

  const iqHtml = '<html><script>{"tvid":5600421140188400,"vid":"571728072153b3a0854eed2130135340","duration":5727}</script></html>'
  const iqBody = JSON.stringify({
    code: 'A00000',
    data: { duration: 5727, vidl: [
      { vd: 4, m3u: 'http://mus.video.iqiyi.com/mus/aaa/playlist.m3u8', fileFormat: 'm3u8' },
      { vd: 18, m3u: 'http://mus.video.iqiyi.com/mus/bbb/playlist.m3u8', fileFormat: 'm3u8' },
    ] },
  })
  const iqSource = createMovieSource({ fetchText: async (url) => (String(url).includes('cache.m.iqiyi.com') ? iqBody : iqHtml) })
  const iqPlay = await iqSource.getIqiyiPlayurl({ url: 'https://www.iqiyi.com/v_1i884w9hx98.html' })
  check(iqPlay.ok === true && iqPlay.url.includes('playlist.m3u8'), '爱奇艺：拿到 m3u8 播放地址')
  check(iqPlay.url.includes('/aaa/'), '爱奇艺：优先选 720P 那条流')
  check(iqPlay.durationSec === 5727, '爱奇艺：拿到片长')

  const iqBad = createMovieSource({ fetchText: async (url) => (String(url).includes('cache.m.iqiyi.com') ? '{"code":"A00111"}' : iqHtml) })
  const iqFail = await iqBad.getIqiyiPlayurl({ url: 'https://www.iqiyi.com/v_1i884w9hx98.html' })
  check(iqFail.ok === false && /地区/.test(String(iqFail.error || '')), '爱奇艺：地区限制如实报错')
}

/* ── 6d. B站真实帧：大图必须切成 4×4 块（≤16 格），切块要声明 image/jpeg ── */
{
  const src = await readFileSync(new URL('../lib/pet-movie.mjs', import.meta.url), 'utf8')
  check(src.includes('const bigSprite = perImage > 16'), 'B站：格数超过 16 就切块（模型一次标 25 格会被截断）')
  check(src.includes("mediaType: 'image/jpeg'"), 'B站：切块声明 image/jpeg（声明 png 会被模型拒收）')
  check(/mediaType: 'image\/jpeg'[\s\S]{0,200}times: tileTimes/.test(src), 'B站：切块类型与时间码一起给')
  /* 🔴 索引和标注必须用**同一套时间格子**，否则弹幕会在错误的时刻说话。 */
  check(src.includes('const trueSheet = await buildBilibiliFrameSheet(src || {}'), 'B站：建索引用真实播放流（与标注同一套格子）')
  check(src.includes('if (!realFrames) {'), 'B站：只有官方雪碧图才重排时间（真实帧重排会错位）')
  check(src.includes("index.meta.frameSource = 'bilibili-frames'"), 'B站：真实帧索引打上标记')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
