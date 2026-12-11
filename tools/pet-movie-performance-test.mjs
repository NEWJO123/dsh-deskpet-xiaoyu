/**
 * tools/pet-movie-performance-test.mjs —— 电影“活人表演层”离线测试
 * ============================================================================
 * 覆盖：
 *   ① 人格小传 / system 注入（不是只传名字）
 *   ② 表演 JSON 清洗
 *   ③ beat 知识构建（快照段的 label 不会污染整条长段）
 *   ④ 冲动 / 句数 / 自然节奏
 *   ⑤ hub 实测：预处理 → 文本生成 → 队列逐条发
 * 全部离线：假 media / 假 screenSheets / 假 askModel，不联网、不跑 ffmpeg。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMovieHub } from '../lib/pet-movie.mjs'
import {
  buildFactPack, buildMovieKnowledge, buildPerformanceBatchQuestion, buildPerformanceQuestion, buildPerformanceSystem, beatAt,
  checkPerformanceLine, extractClothingFacts, filterPerformanceLines, isPerformanceItemCurrent,
  isPureReaction, lineGapMs, maxLinesForBeat, nextPerformableBeat, parsePerformanceJson, personaKernel,
  subjectRef, targetLineCount, anchorsFromBeat, knowledgeNeedsRelabel,
} from '../lib/pet-movie-performance.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const DIR = mkdtempSync(join(tmpdir(), 'dp-movie-performance-'))

const persona = {
  id: 'infp', name: 'INFP · 治愈小鱼',
  desc: '温柔安静的调停者，共情力拉满',
  chat_style: '软软的、关心人、爱说小感受，句尾常带～',
  hobbies: ['看云', '吐泡泡'],
  mind: { chattiness: 0.55, curiosity: 0.6, caution: 0.45, focus: '主人的状态和感受' },
}

console.log('电影活人表演层（离线）\n')
try {
  const k = personaKernel(persona)
  check(k.name.includes('小鱼') && k.chatStyle.includes('软软'), '人格小传：名字和说话方式被读出来')
  check(k.chattiness === 0.55 && k.focus.includes('主人'), '人格小传：mind 参数被读出来')
  const sys = buildPerformanceSystem(persona, { density: 'high' })
  check(sys.includes('【你现在的性格】') || sys.includes('你是INFP'), '人格注入：system 带完整人格')
  check(sys.includes('不是影评人') && sys.includes('不是观众'), '人格注入：明确不是影评人/观众')
  check(sys.includes('软软') && sys.includes('主人'), '人格注入：说话方式和在意的事进了 system')

  const parsed = parsePerformanceJson('```json\n{"lines":["这句好帅","你看到没～"],"tone":"excited","intensity":0.8,"expression":"smile","evidence":"人物抬手","confidence":0.8}\n```')
  check(parsed.ok && parsed.lines.length === 2 && parsed.lines[0] === '这句好帅', '表演 JSON：台词被清洗出来')
  check(parsed.tone === 'excited' && parsed.intensity === 0.8 && parsed.expression === 'smile', '表演 JSON：情绪/表情保留')
  const badParsed = parsePerformanceJson('不是 JSON')
  check(!badParsed.ok && badParsed.lines.length === 0, '表演 JSON：坏格式如实失败')

  const index = {
    builtAt: 1, meta: { durationSec: 71 },
    segments: [
      { i: 0, t0: 0, t1: 6, kind: 'normal', label: '人物在院子里练功', note: '光线明亮', sampleT: 3 },
      { i: 1, t0: 6, t1: 71, kind: 'normal', label: '近景抬手', note: '偏暗', sampleT: 9 },
    ],
  }
  const knowledge = buildMovieKnowledge(index, { maxBeatSec: 6 })
  check(knowledge.count >= 10 && knowledge.labeled >= 2, '知识：长段被切成多个 beat')
  const farBeat = knowledge.beats.find((b) => b.t0 > 20)
  check(farBeat && !farBeat.label && !farBeat.note, '知识：快照 label 不会污染 20 秒以后的长段')
  const nearBeat = knowledge.beats.find((b) => b.t0 <= 3 && b.t1 >= 3)
  check(nearBeat && nearBeat.label.includes('练功'), '知识：sampleT 附近的 beat 保留 label')
  check(beatAt(knowledge, 30) && beatAt(knowledge, 30).t0 <= 30, '知识：按时间找 beat')
  check(nextPerformableBeat(knowledge, 0, '').t0 <= 3, '知识：优先当前可演 beat')

  const highCount = targetLineCount({ kind: 'normal', importance: 0.5 }, persona, { arousal: 0.6 }, { density: 'high' })
  const normalCount = targetLineCount({ kind: 'normal', importance: 0.5 }, persona, { arousal: 0.6 }, { density: 'normal' })
  check(highCount >= 4 && highCount > normalCount, '句数：高密度明显多于日常')
  check(lineGapMs(persona, { arousal: 0.8 }, { density: 'high' }, () => 0.5) < lineGapMs(persona, { arousal: 0 }, { density: 'normal' }, () => 0.5), '节奏：高能高密度比日常更密')
  const highBeat3 = maxLinesForBeat({ t0: 0, t1: 3 }, persona, {}, { density: 'high' })
  const highBeat6 = maxLinesForBeat({ t0: 0, t1: 6 }, persona, {}, { density: 'high' })
  /* 🔴 2026-11-12 主人要「每秒十几条满屏」：密度放开后，
   *   3 秒高密度能发十几到二十几句（90ms 一条，上限 24）。
   *   这里守的是"不发超过物理能发完的量"。 */
  check(highBeat3 >= 15 && highBeat3 <= 24, `句数：3 秒多档能发 ${highBeat3} 句（≈5-7 条/秒）`)
  check(highBeat6 >= highBeat3 && highBeat6 <= 60, '句数：更长的 beat 才允许多几句（上限 60）')
  const q = buildPerformanceQuestion({ t0: 10, t1: 16, kind: 'normal', label: '人物在练功', note: '动作很利落', importance: 0.6 }, { persona, mood: { arousal: 0.8 }, density: 'high', recentLines: ['上一句'] })
  check(q.includes('人物在练功') && q.includes('这次目标') && q.includes('不要为了凑数'), '生成 prompt：带 beat、情绪、目标句数')
  check(q.includes('硬规矩') && q.includes('读心'), '生成 prompt：要求画面锚点、禁止读心')

  const filtered = filterPerformanceLines([
    '人物在石墙前抬臂', '感觉她在等什么', '肩膀还紧不紧呀', '人物在石墙前抬臂', '人物抬手转身站定',
  ], { beat: { label: '人物在石墙前抬臂转身', note: '动作很利落' }, recentLines: [], max: 6 })
  check(filtered.length === 2 && filtered[0].includes('石墙前') && filtered[1].includes('抬手转身'), '质量闸：无锚点/读心/重复句被丢掉')

  /* ── 通用事实包：颜色、身份、称呼、跨视频类型 ── */
  const doorBeat = {
    id: 'beat-door', t0: 27, t1: 31, kind: 'normal',
    label: '红衣木门前，她转身舞动衣角飘起',
    note: '她回身转向红木大门，收势站定，衣摆随动作轻轻扬起',
    evidence: '画面中央女子转身，白色外袍下摆向一侧飘开',
  }
  const doorFact = buildFactPack(doorBeat)
  check(extractClothingFacts('红木大门').length === 0, '事实包：红门不等于红衣')
  check(extractClothingFacts('白色外袍').some((x) => x.slot === 'outer' && x.color === '白'), '事实包：白色外袍被识别成外衣颜色')
  check(doorFact.labelConflict === true && doorFact.labelTrust === false, '事实包：label 与 evidence 颜色冲突会被降级')
  check(doorFact.subjects[0]?.attributes?.clothing?.some((x) => x.color === '白') === true, '事实包：人物事实来自 evidence，不来自脏 label')
  check(!doorFact.subjects[0]?.attributes?.clothing?.some((x) => x.color === '红'), '事实包：不会把红门串成红衣')
  check(subjectRef(doorFact) === '她' && !subjectRef(doorFact).includes('女子'), '事实包：称呼自然，不用“女子”')
  check(checkPerformanceLine('红衣衬托着红门', doorFact).reason === 'color-conflict', '事实闸：没有依据的红衣被拦')
  check(checkPerformanceLine('这个女子在门前转身', doorFact).reason === 'narrator', '事实闸：女子旁白腔被拦')
  check(checkPerformanceLine('这是UP主本人', doorFact).reason === 'identity', '事实闸：没有证据的UP主本人被拦')
  check(isPureReaction('我居然看呆了') && isPureReaction('这个我想再看一遍'), '事实闸：第一人称短反应被识别')
  check(!isPureReaction('我盯着那件花衬衫看了半天'), '事实闸：带具体画面宾语的“我……”不算纯反应')
  const oldSceneLines = filterPerformanceLines([
    '我盯着那件花衬衫看了半天',
    '我居然看呆了',
  ], { beat: { label: '红色赛车停在赛道', note: '一个车手站在车边' }, recentLines: [], max: 6 })
  /* 🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」
   *   ⇒ 纯反应句（我居然看呆了）不再豁免锚点，一起丢掉。 */
  check(!oldSceneLines.includes('我盯着那件花衬衫看了半天') && !oldSceneLines.includes('我居然看呆了'), '事实闸：带画面宾语的“我……”和纯反应空词都丢掉（不许敷衍）')

  /* ── 具体画面事实 → 锚点/台词闸（2026-11-05 实测修复） ───────────── */
  const richBeat = {
    t0: 217, t1: 220, kind: 'normal',
    label: 'Switch 粉色赛道',
    note: 'Switch、粉色赛道、LAP 5/7、第2名、55km/h、金币08、从3DS换过来',
    evidence: 'Switch；粉色赛道；LAP 5/7；第2名；55km/h；金币08；从3DS换过来',
  }
  const richAnchors = anchorsFromBeat(richBeat)
  check(richAnchors.includes('LAP5/7') || richAnchors.includes('5/7'), '锚点：英文/数字 UI 进入锚点')
  check(richAnchors.includes('55km/h') || richAnchors.includes('55km'), '锚点：速度单位进入锚点')
  check(richAnchors.includes('粉色赛道') && richAnchors.includes('第2名'), '锚点：顿号切出的具体条目完整保留')
  check(!richAnchors.some((x) => /^色手|^机赛|^色掌/.test(x)), '锚点：不再产生跨词碎片')
  const richFact = buildFactPack(richBeat)
  const richLines = filterPerformanceLines([
    '这个粉色赛道好亮啊',
    '第2名稳住了，LAP 5/7 呢',
    '白乎乎的赛车画面',
  ], { beat: richBeat, factPack: richFact, recentLines: [], max: 8 })
  check(richLines.includes('这个粉色赛道好亮啊'), '台词闸：说具体赛道的话不会被丢')
  check(richLines.includes('第2名稳住了，LAP 5/7 呢'), '台词闸：数字/UI 台词不会被丢')
  check(!richLines.includes('白乎乎的赛车画面'), '台词闸：只复述颜色标签的空话被丢掉')
  const richQ = buildPerformanceQuestion(richBeat, { persona, mood: {}, density: 'high', factPack: richFact })
  check(richQ.includes('LAP 5/7') && richQ.includes('第2名') && richQ.includes('55km/h'), '生成 prompt：具体画面事实原样喂给模型')
  check(knowledgeNeedsRelabel({ meta: {} }) === true, '自动重标：旧索引（无 cellsVersion）需要重标')
  check(knowledgeNeedsRelabel({ meta: { cellsVersion: 1 } }) === true, '自动重标：v1 索引需要重标')
  check(knowledgeNeedsRelabel({ meta: { cellsVersion: 2 } }) === false, '自动重标：v2 索引不再重标（不无限花钱）')

  const generalLines = filterPerformanceLines([
    '红衣衬托着红门',
    '这个女子在门前转身',
    '这是UP主本人',
    '她心里很难过',
    '我居然看呆了',
    '她收势那一下，我跟着松了口气。',
  ], { beat: { ...doorBeat, anchors: ['红木大门', '白色外袍', '收势', '转身'] }, factPack: doorFact, recentLines: [], max: 8 })
  /* 🔴 2026-11-22：纯反应空词丢掉；能回指画面细节的句子保留。 */
  check(!generalLines.includes('我居然看呆了') && generalLines.includes('她收势那一下，我跟着松了口气。'), '通用质量闸：空词丢掉，能回指画面细节的保留')
  check(!generalLines.some((x) => /红衣|女子|UP主|很难过/.test(x)), '通用质量闸：脏颜色/旁白/身份/读心全被丢弃')

  const foodFact = buildFactPack({
    t0: 3, t1: 5, label: '一碗红油牛肉面', note: '碗里是面条和牛肉', evidence: '碗里是面条和牛肉，汤是红色的',
  })
  check(checkPerformanceLine('红衣衬托着红门', foodFact).reason === 'unverified-color', '跨类型：美食视频没有衣服事实就不许说红衣')
  check(checkPerformanceLine('这碗面看起来好香', foodFact).ok === true, '跨类型：美食视频的正常反应可以通过')

  const gameFact = buildFactPack({
    t0: 1, t1: 3, label: '游戏画面', note: '画面中间的角色站在城门前', evidence: '画面中间的角色站在城门前，穿红色盔甲',
  })
  check(subjectRef(gameFact) === '这个角色', '跨类型：游戏/动画角色用“这个角色”称呼')
  check(checkPerformanceLine('这个角色穿着红色盔甲', gameFact).ok === true, '跨类型：游戏角色的红衣有事实依据时可以通过')

  const multiFact = buildFactPack({
    t0: 1, t1: 3, evidence: '左边和右边各站着一个人',
    people: [
      { ref: '左边的人', clothing: ['红色上衣'] },
      { ref: '右边的人', clothing: ['白色上衣'] },
    ],
  })
  check(multiFact.subjects.length === 2 && multiFact.subjects[0].attributes.clothing[0].color === '红' && multiFact.subjects[1].attributes.clothing[0].color === '白', '跨类型：多人物按实体保存衣服颜色')

  const identityFact = buildFactPack({
    t0: 1, t1: 3, label: '人物在练功', note: '动作很利落', evidence: '画面中人物在练功',
    identity: { ownerName: '莓可-w-', description: '编舞：莓可', appearsInVideo: null },
  })
  check(identityFact.identity.ownerName === '莓可-w-' && identityFact.identity.known === false, '身份：UP主是作品信息，不等于本人出镜')
  check(!checkPerformanceLine('这是UP主本人', identityFact).ok, '身份：作品信息不能当本人出镜证据')
  const titleFact = buildFactPack({
    t0: 1, t1: 3, label: '桌面摆着几台平板', note: '画面里的人拿着平板讲解',
    identity: { title: 'iPad mini 8 评测：为什么没有高刷新率？', ownerName: '钟文泽' },
  })
  check(titleFact.identity.title.includes('iPad mini 8'), '作品信息：视频标题进事实包')
  const titleQuestion = buildPerformanceQuestion({ t0: 1, t1: 3, kind: 'normal', label: '桌面摆着几台平板' }, { persona, mood: {}, density: 'high', factPack: titleFact })
  check(titleQuestion.includes('iPad mini 8') && titleQuestion.includes('不要把它当剧情'), '生成 prompt：带作品标题，但不把标题当剧情')

  const doorQuestion = buildPerformanceQuestion(doorBeat, { persona, mood: {}, density: 'high', factPack: doorFact })
  check(doorQuestion.includes('白色外袍') && !doorQuestion.includes('红衣'), '生成 prompt：使用事实包，不把脏 label 喂给模型')

  const item = { text: '这一下真稳', epoch: 7, pid: 'p1', beatT0: 10, beatT1: 16, atSec: 10 }
  check(isPerformanceItemCurrent(item, 12, { epoch: 7, pid: 'p1' }).ok, '队列闸：同一 epoch/片段内可以发')
  check(!isPerformanceItemCurrent(item, 30, { epoch: 7, pid: 'p1' }).ok, '队列闸：已经播到别的片段就不发')
  check(!isPerformanceItemCurrent({ ...item, epoch: 6 }, 12, { epoch: 7, pid: 'p1' }).ok, '队列闸：拖动前生成的旧 epoch 不发')
  check(!isPerformanceItemCurrent(item, 12, { epoch: 7, pid: 'p2' }).ok, '队列闸：换了影片不发')
  check(!isPerformanceItemCurrent(item, 12, { epoch: 7, pid: 'p1', paused: true }).ok, '队列闸：暂停不发')

  const cellKnowledge = buildMovieKnowledge({
    builtAt: 1, meta: { durationSec: 60 },
    segments: [{ i: 0, t0: 0, t1: 60, kind: 'normal', label: '', note: '' }],
    cells: [
      { cellId: 3, time: 10, label: '人物在石阶上抬臂', note: '光线偏暖' },
      { cellId: 8, time: 40, label: '人物在城墙边转身', note: '背景是青砖' },
    ],
  }, { maxBeatSec: 6 })
  const c10 = cellKnowledge.beats.find((b) => b.t0 <= 10 && b.t1 > 10)
  const c40 = cellKnowledge.beats.find((b) => b.t0 <= 40 && b.t1 > 40)
  check(c10 && c10.cellId === 3 && c10.label.includes('抬臂'), 'B站知识：cell 按时间映射到 beat')
  check(c40 && c40.cellId === 8 && c40.label.includes('转身'), 'B站知识：后面的 cell 不会丢')
  check(cellKnowledge.cellsCount === 2 && cellKnowledge.timeCoverage > 0.1, 'B站知识：记录 cells 和时间覆盖率')

  /* cell.note 就是具体画面事实，不能又被 label/evidence 拼回去重复三遍。 */
  const noteKnowledge = buildMovieKnowledge({
    meta: { durationSec: 10 },
    segments: [{ i: 0, t0: 0, t1: 10, kind: 'normal' }],
    cells: [{
      cellId: 0, time: 5, label: 'Switch 粉色赛道',
      note: 'LAP 5/7、第2名、55km/h、金币08',
      evidence: 'Switch 粉色赛道；LAP 5/7、第2名、55km/h、金币08',
      source: 'bili-sheet', verified: true,
    }],
  }, { maxBeatSec: 3 })
  const noteBeat = noteKnowledge.beats.find((b) => b.t0 <= 5 && b.t1 > 5)
  check(noteBeat && noteBeat.evidence === 'LAP 5/7、第2名、55km/h、金币08', 'B站知识：cell.note 作为事实，不重复拼 label')
  check(noteBeat && noteBeat.note.includes('LAP 5/7') && noteBeat.anchors.includes('55km/h'), 'B站知识：具体 UI 信息进 note 和锚点')

  /* 旧 live-jit 脏标注：不删数据，但绝不能进事实包。 */
  const trustKnowledge = buildMovieKnowledge({
    builtAt: 1, meta: { durationSec: 30 },
    segments: [{ i: 0, t0: 0, t1: 30, kind: 'normal' }],
    cells: [
      { cellId: 'dirty', time: 5, label: '红衣木门前转身', note: '红衣女子', evidence: '红衣女子', source: 'live-jit' },
      { cellId: 'clean', time: 15, label: '白衣舞者从石阶跑下', note: '白色上衣，绿色飘带', evidence: '白色上衣，绿色飘带', source: 'live-jit', verified: true },
      { cellId: 'preview', time: 25, label: '石阶上的舞者', note: '光线明亮', source: 'bili-sheet', verified: true },
    ],
  }, { maxBeatSec: 3 })
  check(trustKnowledge.unverifiedCells === 1 && trustKnowledge.cellsCount === 2, '可信度：旧 live-jit 未验证格被降级，不删但不用')
  const dirtyBeat = trustKnowledge.beats.find((b) => b.t0 <= 5 && b.t1 > 5)
  check(dirtyBeat && dirtyBeat.verified === false && !dirtyBeat.label.includes('红衣'), '可信度：脏 live-jit 不进 beat 标签')
  const cleanBeat = trustKnowledge.beats.find((b) => b.t0 <= 15 && b.t1 > 15)
  check(cleanBeat && cleanBeat.verified === true && cleanBeat.cellSource === 'live-jit', '可信度：verified:true 的 live-jit 才能用')
  const dirtyFact = buildFactPack(dirtyBeat)
  check(dirtyFact.verified === false && dirtyFact.subjects.length === 0 && dirtyFact.uncertain.includes('当前画面没有可信采集'), '事实包：不可信 beat 不产出画面事实')
  const cleanFact = buildFactPack(cleanBeat)
  check(cleanFact.verified === true && cleanFact.subjects[0]?.attributes?.clothing?.some((x) => x.color === '白'), '事实包：可信 beat 正常产出衣服事实')

  const threeSec = buildMovieKnowledge({
    meta: { durationSec: 10 },
    segments: [{ i: 0, t0: 0, t1: 10, kind: 'normal', label: '练功', note: '抬手' }],
  }, { maxBeatSec: 3 })
  check(threeSec.count === 4 && threeSec.beats.every((b) => b.len <= 3.01), '节奏：默认 3 秒一拍，长段被切细')
  check(threeSec.beats.filter((b) => b.label === '练功').length === 1, '节奏：段的标签只留在中点附近一拍')
  check(threeSec.beats.filter((b) => !b.label && !b.evidence).length >= 2, '节奏：没有标签的拍留空，等现场补课')

  /* 🔴🔴 2026-11-22 B站：**真实弹幕**（带精确时间戳）当画面线索 ——
   *   视觉标注覆盖率实测只有 39%（模型对多格标注不稳定）
   *   ⇒ 没有视觉事实的拍必须能用真实弹幕兜底，否则那些拍只能写「诶？好家伙」。
   *   ⚠️ 有视觉事实的拍**以画面为准**，不能被观众弹幕盖掉。 */
  const audKnowledge = buildMovieKnowledge({
    meta: { durationSec: 12 },
    segments: [
      { i: 0, t0: 0, t1: 6, kind: 'normal', label: '', note: '' },
      { i: 1, t0: 6, t1: 12, kind: 'normal', label: '男子低头', note: '灰西装、字幕' },
    ],
    audience: [
      { t: 0.5, text: '开场这个标志好亮' },
      { t: 2.0, text: '这车真帅' },
      { t: 7.0, text: '他是不是在打电话' },
    ],
  }, { maxBeatSec: 3 })
  const audBeats = audKnowledge.beats.filter((b) => Array.isArray(b.audience) && b.audience.length)
  check(audBeats.length > 0, 'B站真实弹幕：没有视觉标注的拍会带上观众线索')
  check(audBeats.some((b) => b.audience.includes('这车真帅')), 'B站真实弹幕：线索真的挂到了对应时间')
  check(audBeats.every((b) => b.source === 'audience-danmaku'), 'B站真实弹幕：来源标成 audience-danmaku')
  const visualBeat = audKnowledge.beats.find((b) => b.label === '男子低头')
  check(visualBeat && (!visualBeat.audience || !visualBeat.audience.length), 'B站真实弹幕：有画面事实的拍以画面为准')
  const audQ = buildPerformanceBatchQuestion(audKnowledge.beats.filter((b) => b.source === 'audience-danmaku').slice(0, 3), {
    persona: {}, work: { title: '测试片' }, recent: [], perBeat: 2,
  })
  check(audQ.includes('这一刻观众在说'), 'B站真实弹幕：提示词把观众原话当画面线索给出')
  check(/不许照抄|绝对不许照抄/.test(audQ), 'B站真实弹幕：提示词明确禁止照抄别人的话')

  /* 🔴🔴🔴 2026-11-22 主人（原话）：
   *   「你都有看不懂画面的毛病，还有很多云里雾里的词语，看着跟画面压根没关系啊，
   *     一直在乱说」「别老拿预设的词语来敷衍我」「重心应该放在能读懂当时画面」
   *
   *   ⇒ 钉死三件事：
   *     ① 提示词**不许**再叫模型说「诶……」「等一下」「我看到了」这类空词
   *     ② 每句都必须提到画面里的具体东西
   *     ③ 没有任何画面依据的拍 ⇒ **一句话都不说**（宁可安静，也不敷衍） */
  const perfSys = buildPerformanceSystem({}, { density: 'normal' })
  check(!/可以说“诶……”“等一下”“我看到了”/.test(perfSys), '系统提示词不再教模型说空词（啊这/唔/诶）')
  check(/每一句都必须落到\*\*画面里看得见的具体东西\*\*|每句话都要落到/.test(perfSys), '系统提示词要求每句都落到看得见的具体东西上')
  check(/空词/.test(perfSys), '系统提示词明确禁止空词凑数')

  const noFact = buildMovieKnowledge({
    meta: { durationSec: 6 },
    segments: [{ i: 0, t0: 0, t1: 6, kind: 'normal', label: '', note: '' }],
  }, { maxBeatSec: 3 })
  const noFactLines = filterPerformanceLines(
    ['啊这', '唔', '诶', '好家伙', '等一下', '我看到了', '我心里咯噔一下'],
    { beat: noFact.beats[0], recentLines: [], max: 20 },
  )
  check(noFactLines.length === 0, `没有任何画面依据时一句话都不说（拿到 ${noFactLines.length} 句）`)

  const shortSegments = buildMovieKnowledge({
    meta: { durationSec: 14 },
    segments: Array.from({ length: 14 }, (_, i) => ({ i, t0: i, t1: i + 1, kind: 'normal', label: '', note: '' })),
  }, { maxBeatSec: 3 })
  check(shortSegments.count >= 4 && shortSegments.count <= 6, '节奏：0.717/1 秒短段会合并成 2.5–3 秒拍')
  check(shortSegments.beats.every((b) => b.len >= 1.9 && b.len <= 3.01), '节奏：合并后的拍长度在 2–3 秒附近')

  /* ⭐ 2026-11-21 P0：快照索引的 5.4 秒采样段，标签只给真正包含 sampleT 的那一拍；
   * 另一拍必须是 uncovered，不能把上一张图复制到下一段画面。 */
  const snapshotKnowledge = buildMovieKnowledge({
    mode: 'snapshot', meta: { durationSec: 10.8 },
    segments: [
      { i: 0, t0: 0, t1: 5.4, kind: 'normal', label: '第一张图', note: '画面一', sampleT: 2.7 },
      { i: 1, t0: 5.4, t1: 10.8, kind: 'normal', label: '第二张图', note: '画面二', sampleT: 8.1 },
    ],
  }, { maxBeatSec: 3 })
  const snapshotLabels = snapshotKnowledge.beats.filter((b) => b.label || b.note)
  check(snapshotLabels.length === 2 && snapshotKnowledge.beats.length === 4, '快照：5.4 秒采样段只有含 sampleT 的一拍带标签（不再复制整段）')
  check(snapshotKnowledge.beats.filter((b) => b.source === 'uncovered').length === 2, '快照：另一拍标为 uncovered，等反应层/现场补课')
  check(snapshotKnowledge.beats.filter((b) => b.label === '第一张图').length === 1, '快照：同一标签不会在 5.4 秒里出现两次')

  const reactionKnowledge = buildMovieKnowledge({
    mode: 'snapshot', meta: { durationSec: 10.8 },
    segments: [
      { i: 0, t0: 0, t1: 5.4, kind: 'normal', label: '', note: '', sampleT: 2.7 },
      { i: 1, t0: 5.4, t1: 10.8, kind: 'normal', label: '', note: '', sampleT: 8.1 },
    ],
  }, { maxBeatSec: 3 })
  check(reactionKnowledge.beats.length === 2 && reactionKnowledge.beats.every((b) => b.reaction === true && b.source === 'uncovered'), '反应层：相邻未标注拍合成 5–6 秒反应块')
  check(reactionKnowledge.beats.every((b) => b.len >= 5 && b.len <= 6), '反应层：反应块长度约 5–6 秒，不按 2.7 秒空拍')

  const reactionPrompt = buildPerformanceBatchQuestion(reactionKnowledge.beats, {
    persona, density: 'normal', work: { title: '测试片' }, recentLines: [],
  })
  check(reactionPrompt.includes('只写碎片反应') && reactionPrompt.includes('不许描述画面'), '反应层 prompt：只准反应、不许描述画面')
  check(!reactionPrompt.includes('画面：') || reactionPrompt.includes('无画面依据'), '反应层 prompt：不把未标注拍写成普通画面')
  const identityKnowledge = buildMovieKnowledge({
    meta: { durationSec: 10, creator: '莓可-w-', description: '编舞：莓可' },
    segments: [{ i: 0, t0: 0, t1: 10, kind: 'normal', label: '人物在练功', note: '', sampleT: 2 }],
  }, { maxBeatSec: 6 })
  check(identityKnowledge.beats[0]?.identity?.ownerName === '莓可-w-' && identityKnowledge.beats[0]?.identity?.known === false, '知识：作品发布者信息进 beat，但不等同于本人出镜')

  /* ── hub 实测：预处理 → 生成 → 逐条发 ── */
  const fakeMedia = {
    probeMedia: async () => ({ ok: true, durationSec: 60, title: '表演测试', year: '2020', genre: [], hasAudio: true, hasSubs: false, chapters: [] }),
    detectCuts: async () => ({ ok: true, cuts: [20, 40] }),
    sampleFrames: async () => ({ ok: true, frames: [{ t: 0, luma: 100, dark: 0 }, { t: 30, luma: 100, dark: 0 }] }),
    audioEnvelope: async () => ({ ok: true, windows: [] }),
    contactSheetPlan: (d) => ({ ok: true, durationSec: d, cols: 2, rows: 2, perSheet: 4, everySec: 10, maxSheets: 12, frames: 4, sheets: [{ i: 0, startSec: 0, count: 4, everySec: 10 }], estimatedImages: 1 }),
    contactSheet: async () => ({ ok: true, bytes: Buffer.from('fake'), cols: 2, rows: 2, count: 4, times: [0, 10, 20, 30] }),
    extractFrame: async (file, at) => ({ ok: true, bytes: Buffer.from('frame'), at }),
    decodeSpriteLuma: async (bytes, opt) => ({ ok: true, cols: opt?.cols || 1, rows: opt?.rows || 1, samples: Array.from({ length: Math.max(1, (opt?.cols || 1) * (opt?.rows || 1)) }, () => ({ luma: 100, dark: 0, flat: 0 })) }),
  }
  const sent = []
  let askMode = 'normal'
  let deferredResolve = null
  const batchIdsOf = (text) => Array.from(String(text || '').matchAll(/#(beat-[^\s｜]+)/g)).map((m) => m[1])
  const fakeBatchAnswer = (ids) => ({
    say: JSON.stringify({
      beats: ids.map((id) => ({ id, lines: ['这段练功好利落', '人物在动，抬手很稳', '练功画面里动作很利落', '练功的身段好看', '人物动起来很有劲', '这段练功真稳'] })),
      tone: 'excited', intensity: 0.75, expression: 'smile', evidence: '人物抬手练功', confidence: 0.8,
    }),
  })
  let deferredIds = []
  const fakeAsk = async ({ text } = {}) => {
    const ids = batchIdsOf(text)
    if (askMode === 'defer') {
      deferredIds = ids
      return await new Promise((resolve) => { deferredResolve = resolve })
    }
    if (ids.length) return fakeBatchAnswer(ids)
    return {
      say: JSON.stringify({
        lines: ['这段练功好利落', '人物在动，抬手很稳', '练功画面里动作很利落', '练功的身段好看', '人物动起来很有劲', '这段练功真稳'],
        tone: 'excited', intensity: 0.75, expression: 'smile', evidence: '人物抬手练功', confidence: 0.8,
      }),
    }
  }
  const hub = createMovieHub({
    stateDir: DIR, media: fakeMedia,
    sceneResolver: { resolve: () => ({ kind: 'video' }) },
    persona: () => persona,
    personaBrief: () => '小鱼，说话方式：软软的',
    getLlm: () => ({ stream: async function* () { } }),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    askModel: fakeAsk,
    screenSheets: async ({ sheets }) => ({
      ok: true, sheets: 1, count: 4,
      cells: [0, 1, 2, 3].map((i) => ({ i: (sheets?.[0]?.startIndex || 0) + i, label: `练功画面${i}`, note: '人物在练功，动作很利落' })),
      error: '',
    }),
    browserBridge: { probe: async () => ({ ok: true, url: 'https://www.bilibili.com/video/BV1test', currentTime: 10, duration: 60, paused: false, at: Date.now() }) },
    queueDm: (text, kind, meta) => { sent.push({ text, kind, meta }) },
  })
  const id = hub.create('表演测试片').profile.id
  hub.setFile(id, '\\movies\\performance.mkv')
  await hub.startIndex({ id })
  for (let i = 0; i < 100 && hub._S.job; i++) await new Promise((r) => setTimeout(r, 5))
  hub.setSetting('autoDetect', false)
  hub.setSetting('performanceBankOn', false)
  hub.setSetting('liveOn', true)
  /* setSetting 会自动踢一次预处理；等它落盘 */
  for (let i = 0; i < 100 && hub._S.sheetJob; i++) await new Promise((r) => setTimeout(r, 5))
  /* 显式触发一次预处理，验证“标注 → beat → 表演”全链；自动踢预处理另有 live 验收。 */
  hub.startSheetScan({ id, limit: 1 })
  for (let i = 0; i < 100 && hub._S.sheetJob; i++) await new Promise((r) => setTimeout(r, 5))
  hub._S.lastWindow = { title: '表演测试_哔哩哔哩_bilibili', proc: 'msedge', at: Date.now() }
  hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: false, at: Date.now() }
  const st = hub.state()
  check(st.knowledge && st.knowledge.count > 0, 'hub：预处理后 knowledge 有 beat')
  await hub.smartTick()
  for (let i = 0; i < 80 && !(hub._S.performance.generated > 0); i++) await new Promise((r) => setTimeout(r, 10))
  check(hub._S.performance.generated >= 3, 'hub：文本模型生成了一批台词')
  const before = sent.length
  hub._S.performance.nextLineAt = 0
  const one = hub.pumpPerformance()
  check(one && one.ok && sent.length === before + 1, 'hub：表演泵一次只发一条')
  check(sent[0] && sent[0].meta && sent[0].meta.source === 'movie-primary', 'hub：弹幕标记为镜头弹幕银行主路径')

  /* P0 反应层回归：短反应「诶？」在 90 秒内可以再次出现；
   * 不能被“原句闸”整片挡空（否则只剩开头几条）。 */
  const saidBefore = sent.length
  hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: false, at: Date.now() }
  hub._S.performance.blockedUntil = 0
  hub._S.performance.nextLineAt = 0
  hub._S.performance.sentTexts = [{ text: '诶？', at: Date.now() }]
  hub._S.performance.queue = [{
    text: '诶？', beatId: 'repeat-beat', kind: 'normal', atSec: 10, dueSec: 10,
    beatT0: 6, beatT1: 12, epoch: hub._S.performance.epoch, pid: id,
    verified: true, expiresAt: Date.now() + 30_000,
  }]
  const repeatPump = hub.pumpPerformance()
  check(repeatPump && repeatPump.ok && sent.length === saidBefore + 1, '反应层：短反应重复不会被原句闸挡空')

  /* ── 拖动/暂停/重播：旧队列不能跨画面继续发 ── */
  hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: false, at: Date.now() }
  hub.position()
  const epochBeforeSeek = hub._S.performance.epoch
  hub._S.performance.queue.push({
    text: '旧位置的一句', beatId: 'old-beat', kind: 'normal', atSec: 10,
    beatT0: 6, beatT1: 12, epoch: epochBeforeSeek, pid: id, expiresAt: Date.now() + 30_000,
  })
  hub._S.bridge = { ok: true, currentTime: 50, duration: 60, paused: false, at: Date.now() }
  hub.position()
  check(hub._S.lastSeek && hub._S.lastSeek.kind === 'seek', '拖动：识别出 seek')
  check(hub._S.performance.epoch > epochBeforeSeek && hub._S.performance.queue.length === 0, '拖动：旧队列立刻清空、epoch 前进')
  check(hub._S.performance.lastInvalidation && hub._S.performance.lastInvalidation.reason === 'seek', '拖动：留下失效原因')

  /* 同一次播放里，队列也不能拿上一段的台词在新位置发。 */
  hub._S.performance.blockedUntil = 0
  hub._S.performance.queue = [{
    text: '上一段画面的话', beatId: 'old-beat', kind: 'normal', atSec: 0,
    beatT0: 0, beatT1: 4, epoch: hub._S.performance.epoch, pid: id, expiresAt: Date.now() + 30_000,
  }]
  const sentBeforeStale = sent.length
  const staleTick = hub.performanceTick(30, { paused: false })
  check(staleTick && staleTick.spoke !== true && sent.length === sentBeforeStale, '队列闸：播到后面的片段时旧台词不发')
  check(!hub._S.performance.queue.some((x) => x && x.text === '上一段画面的话') && hub._S.performance.dropped > 0, '队列闸：旧台词被丢弃并计数（queue=' + hub._S.performance.queue.length + ' dropped=' + hub._S.performance.dropped + '）')

  /* 重播：从后段回到开头，必须开新 epoch。 */
  hub._S.bridge = { ok: true, currentTime: 50, duration: 60, paused: false, at: Date.now() }
  hub.position()
  const epochBeforeReplay = hub._S.performance.epoch
  hub._S.performance.queue.push({
    text: '重播前的旧话', beatId: 'old-beat', kind: 'normal', atSec: 50,
    beatT0: 48, beatT1: 54, epoch: epochBeforeReplay, pid: id, expiresAt: Date.now() + 30_000,
  })
  hub._S.bridge = { ok: true, currentTime: 2, duration: 60, paused: false, at: Date.now() }
  hub.position()
  check(hub._S.lastSeek && hub._S.lastSeek.kind === 'replay', '重播：从后段回开头识别成 replay')
  check(hub._S.performance.epoch > epochBeforeReplay && hub._S.performance.queue.length === 0, '重播：旧队列和旧 beat 清空')

  /* 暂停：先冻结、清空；恢复后先静一小会儿再开口。 */
  hub._S.bridge = { ok: true, currentTime: 15, duration: 60, paused: false, at: Date.now() }
  hub.position()
  const epochBeforePause = hub._S.performance.epoch
  hub._S.performance.queue.push({
    text: '暂停前的旧话', beatId: 'old-beat', kind: 'normal', atSec: 15,
    beatT0: 12, beatT1: 18, epoch: epochBeforePause, pid: id, expiresAt: Date.now() + 30_000,
  })
  hub._S.bridge = { ok: true, currentTime: 15, duration: 60, paused: true, at: Date.now() }
  const pausedPos = hub.position()
  check(pausedPos.paused === true && hub._S.lastPause, '暂停：识别到暂停并记录')
  check(hub._S.performance.epoch > epochBeforePause && hub._S.performance.queue.length === 0, '暂停：旧队列清空')
  const sentBeforePause = sent.length
  const pausedTick = hub.performanceTick(15, { paused: true })
  check(pausedTick.paused === true && sent.length === sentBeforePause, '暂停：表演层不发台词')

  /* 暂停中拖动进度条：也要当一次 seek，别等恢复才重新对轴。 */
  hub._S.bridge = { ok: true, currentTime: 30, duration: 60, paused: true, at: Date.now() }
  hub.position()
  check(hub._S.lastSeek && hub._S.lastSeek.paused === true && hub._S.lastSeek.kind === 'seek', '暂停中拖动：识别成 paused seek')

  hub._S.bridge = { ok: true, currentTime: 30, duration: 60, paused: false, at: Date.now() }
  hub.position()
  check(hub._S.lastResume && hub._S.performance.blockedUntil > Date.now(), '恢复：记录 resume 并先静一小会儿')
  hub._S.performance.blockedUntil = 0

  /* 生成进行中突然拖动：晚到的旧结果必须丢弃，不能进新队列。 */
  askMode = 'defer'
  hub._S.performance.lastGenAt = 0
  hub._S.performance.lastBeatId = ''
  hub._S.performance.lastAttemptBeatId = ''
  hub._S.performance.lastAttemptAt = 0
  hub._S.performance.inFlight = false
  hub._S.performance.currentGen = null
  hub._S.performance.queue = []
  hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: false, at: Date.now() }
  hub.position()
  hub._S.performance.blockedUntil = 0
  hub.performanceTick(10, { paused: false })
  for (let i = 0; i < 100 && !deferredResolve; i++) await new Promise((r) => setTimeout(r, 5))
  check(Boolean(deferredResolve), '生成中：确实发起了一次异步生成')
  const epochBeforeRace = hub._S.performance.epoch
  hub._S.bridge = { ok: true, currentTime: 50, duration: 60, paused: false, at: Date.now() }
  hub.position()
  if (deferredResolve) deferredResolve(fakeBatchAnswer(deferredIds.length ? deferredIds : ['beat-old']))
  await new Promise((r) => setTimeout(r, 30))
  check(hub._S.performance.epoch > epochBeforeRace && hub._S.performance.queue.length === 0, '生成中拖动：旧生成结果没有混进新队列')
  check(String(hub._S.performance.lastDiscard).includes('stale'), '生成中拖动：明确记录旧结果已丢弃')

  /* 生成进行中突然暂停：同样不能等恢复后把旧结果发出来。 */
  deferredResolve = null
  hub._S.performance.lastGenAt = 0
  hub._S.performance.lastBeatId = ''
  hub._S.performance.lastAttemptBeatId = ''
  hub._S.performance.lastAttemptAt = 0
  hub._S.performance.inFlight = false
  hub._S.performance.currentGen = null
  hub._S.performance.queue = []
  hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: false, at: Date.now() }
  hub.position()
  hub._S.performance.blockedUntil = 0
  hub.performanceTick(10, { paused: false })
  for (let i = 0; i < 100 && !deferredResolve; i++) await new Promise((r) => setTimeout(r, 5))
  check(Boolean(deferredResolve), '生成中：暂停前确实发起了一次异步生成')
  const epochBeforePauseRace = hub._S.performance.epoch
  hub._S.bridge = { ok: true, currentTime: 10, duration: 60, paused: true, at: Date.now() }
  hub.position()
  if (deferredResolve) deferredResolve({ say: JSON.stringify({ lines: ['这是暂停前的台词'], tone: 'soft', intensity: 0.4 }) })
  await new Promise((r) => setTimeout(r, 30))
  check(hub._S.performance.epoch > epochBeforePauseRace && hub._S.performance.queue.length === 0, '生成中暂停：旧生成结果没有等到恢复后发出')

  try { rmSync(DIR, { recursive: true, force: true }) } catch { }
} catch (e) {
  bad('测试抛异常：' + e.message)
}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
