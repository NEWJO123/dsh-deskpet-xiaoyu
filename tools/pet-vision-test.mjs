/**
 * tools/pet-vision-test.mjs —— 真视觉链路的离线单测（2026-10-30 开发第二阶段）
 * ============================================================================
 *
 * ## 为什么这个测试必须存在
 *   架构评估查出来的最要命的一条是：**路由不吃图时，DSH 不报错**，
 *   而是把图片静默换成一行占位文本 `[image omitted because this model
 *   accepts text only; ...]` 继续发（dsh-llm/lib/index.js:2311）。
 *   ⇒ 如果插件自己不查 inputModalities，症状就是"模型说没看到图"，
 *     而且**看起来一切正常**。这种失败最难排查，必须有闸把它变成显式错误。
 *
 *   所以本测试的核心不是"能不能看图"，而是：
 *     ① 不吃图的路由 → 必须**明确拒绝**（code=route-no-image），不许静默降级
 *     ② 没授权/没开开关 → 必须**不截屏**（连抓屏进程都不许起）
 *     ③ 超预算 → 必须拒绝并说清原因
 *     ④ 成功了 → 必须真的记账（token）、留痕（vision.log）、删临时帧
 *     ⑤ 第二次看 → 必须把"上次看到什么"带进请求（连续画面理解，不是每帧从零）
 *
 * ## 全部离线
 *   假 llm / 假 attachments / 假抓屏进程。**不碰真屏幕、不调真模型、不花 token**。
 *
 * 用法：node tools/pet-vision-test.mjs
 * 退出码：0 = 全过；1 = 有失败
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

const V = await import(pathToFileURL(join(root, 'lib', 'pet-vision.mjs')).href)

/* 🔴 2026-11-23 主人：「模型好像不认识我设置的形象，会说这是蓝色小女仆」
 *   system 必须告诉模型：屏幕里的桌宠小窗就是她自己，不是路人角色。 */
{
  const sys = V.buildVisionSystem({ baseSystem: V.VISION_SYSTEM, personaLine: '小鱼，当前形象：小美小鱼2' })
  ok(/【屏幕上的你】/.test(sys), '视觉 system 带「屏幕上的你」')
  ok(/不要叫「小女仆」/.test(sys), '明确禁止把桌宠叫成小女仆')
  ok(/用「我」/.test(sys), '明确要求用第一人称认自己')
  ok(/当前形象：小美小鱼2/.test(sys), '当前形象名进了视觉 system')
  const named = V.buildVisionSystem({ baseSystem: V.VISION_SYSTEM, selfName: '小美' })
  ok(/名字叫「小美」/.test(named), '视觉 system 注入当前名字，不靠模型猜')
  ok(/只认自己叫「小美」/.test(named), '视觉 system 明确自己是当前名字')
  const identity = V.buildVisionSystem({ baseSystem: V.GAME_IDENTITY_SYSTEM, mode: 'identify', kind: 'game' })
  ok(/不是游戏/.test(identity), '身份确认 system 明确区分视频/直播/文档')
  ok(!/【你现在的性格】/.test(identity), '身份确认不注入人格，避免陪玩口吻干扰判断')
}

/* 临时目录：stateDir + 一个假的 pluginDir（里面放个占位的 pet-grab.ps1） */
const TMP = mkdtempSync(join(tmpdir(), 'deskpet-vision-'))
const STATE = join(TMP, 'state')
const PLUG = join(TMP, 'plug')
mkdirSync(STATE, { recursive: true })
mkdirSync(join(PLUG, 'tools'), { recursive: true })
writeFileSync(join(PLUG, 'tools', 'pet-grab.ps1'), '# 占位：真脚本在 tools/pet-grab.ps1\n', 'utf8')

const FRAME = join(STATE, 'frames', 'frame-test.jpg')
const ROI_FRAME = join(STATE, 'frames', 'frame-roi-test.jpg')
mkdirSync(join(STATE, 'frames'), { recursive: true })
/* 最小的"JPEG"字节：只要能被 readFileSync 读出来就行（不真的解码） */
writeFileSync(FRAME, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]))

console.log('真视觉链路（离线）\n')

/* ══════════════════════════════════════════════════════════════════════
   1. 纯函数：预算桶
   ══════════════════════════════════════════════════════════════════════ */
console.log('1. 预算桶（跨小时/跨天要自动清零）')
{
  const t = new Date(2026, 9, 30, 14, 25, 0).getTime()   // 2026-10-30 14:25 本地
  eq(V.hourKeyOf(t), '2026-10-30T14', '小时键')
  eq(V.dayKeyOf(t), '2026-10-30', '天键')

  let b = V.checkBudget({}, t, { perHour: 20, perDay: 200 })
  eq(b.allow, true, '空预算第一次放行')

  b = V.checkBudget({ hour: '2026-10-30T14', hourCount: 20, day: '2026-10-30', dayCount: 20 }, t, { perHour: 20, perDay: 200 })
  eq(b.allow, false, '这一小时满了就拒绝')
  if (String(b.reason).includes('20')) ok('拒绝原因里说清了用了多少次：' + b.reason.slice(0, 40))
  else bad('拒绝原因没说清：' + b.reason)

  b = V.checkBudget({ hour: '2026-10-30T13', hourCount: 20, day: '2026-10-30', dayCount: 20 }, t, { perHour: 20, perDay: 200 })
  eq(b.allow, true, '换到下一个小时 ⇒ 自动清零放行')
  eq(b.budget.hourCount, 0, '跨小时后计数归零')

  b = V.checkBudget({ hour: '2026-10-30T14', hourCount: 1, day: '2026-10-29', dayCount: 200, dayTokens: 999 }, t, { perHour: 20, perDay: 200 })
  eq(b.allow, true, '换到第二天 ⇒ 天计数清零')
  eq([b.budget.dayCount, b.budget.dayTokens], [0, 0], '跨天后次数与 token 都归零')

  b = V.checkBudget({ hour: '2026-10-30T14', hourCount: 999, day: '2026-10-30', dayCount: 9999 }, t, { perHour: 0, perDay: 0 })
  eq(b.allow, true, '预算填 0 = 不限制（主人自己关掉预算）')
}

/* ══════════════════════════════════════════════════════════════════════
   2. 纯函数：记账
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n2. 记账（token 只能自己从 usage chunk 累加）')
{
  const t = Date.now()
  let b = V.chargeBudget({}, t, { inputTokens: 900, outputTokens: 120 })
  eq([b.hourCount, b.dayCount, b.dayTokens], [1, 1, 1020], '第一次记账：1 次 + 1020 token')
  b = V.chargeBudget(b, t, { totalTokens: 500 })
  eq([b.hourCount, b.dayTokens], [2, 1520], '第二次累加（优先用 totalTokens）')
  b = V.chargeBudget(b, t, null)
  eq([b.hourCount, b.dayTokens], [3, 1520], '没有 usage 也要计次数（不许白嫖）')
}

/* ══════════════════════════════════════════════════════════════════════
   3. 纯函数：解析模型输出
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n3. 解析模型输出（三级兜底，坏 JSON 不许伪造内容）')
{
  const good = JSON.stringify({ summary: '在写代码', details: ['深色编辑器', '左侧文件树'], evidence: '屏幕中央', confidence: 0.8, unsure: ['小字看不清'] })
  let r = V.parseVisionJson(good)
  eq([r.ok, r.summary, r.confidence], [true, '在写代码', 0.8], '纯 JSON 直接解析')
  eq(r.details.length, 2, 'details 保留')

  r = V.parseVisionJson('```json\n' + good + '\n```')
  eq([r.ok, r.summary], [true, '在写代码'], '带 ```json 围栏也能解析')

  r = V.parseVisionJson('我看到了这些：' + good + ' 就是这样。')
  eq([r.ok, r.summary], [true, '在写代码'], '前后有废话也能截出来')

  r = V.parseVisionJson('完全不是 JSON')
  eq(r.ok, false, '坏输出 ⇒ 明确失败（不许编一个 summary）')

  r = V.parseVisionJson('{"details":["a"]}')
  eq(r.ok, false, '没有 summary 也算失败（不许拿 details 拼一个）')

  r = V.parseVisionJson(JSON.stringify({ summary: 'x', confidence: 9 }))
  eq(r.confidence, 1, 'confidence 超出范围要夹紧')

  r = V.parseVisionJson(JSON.stringify({ what: '兜底字段名' }))
  eq([r.ok, r.summary], [true, '兜底字段名'], '兼容 what 字段（模型偶尔写错键名）')

  /* 🔴 真机踩到过（2026-10-30 第一次验收）：模型说得挺好，
   *    但 JSON 被 maxTokens 截断在半路 ⇒ 整次调用白瞎。
   *    现在要求"残件打捞"：能捞回 summary 就不算全废，并且必须标 partial。 */
  r = V.parseVisionJson('{"summary": "蓝发女仆装的小鱼在屏幕上", "details": ["蓝发", "女仆装')
  eq([r.ok, r.partial, r.summary], [true, true, '蓝发女仆装的小鱼在屏幕上'], 'JSON 被截断 ⇒ 捞回 summary 并标 partial')
  eq(r.unsure.length > 0, true, '截断时要如实说"细节没说完"')

  /* ⭐ 通用游戏状态底座：时间必须带 evidence + confidence；中文枚举也要能归一。 */
  r = V.parseVisionJson(JSON.stringify({
    summary: '第2天白天，小人站在草地上',
    game_state: {
      time: { phase: 'day', evidence: '右上角钟盘指针在黄色段', confidence: 0.82 },
      danger: { level: 'none', evidence: '没有怪', confidence: 0.7 },
      vitals: { health: 'high', hunger: 'medium', sanity: 'high', evidence: '三条图标', confidence: 0.6 },
    },
  }))
  eq([r.ok, r.state && r.state.time.phase, r.state && r.state.time.confidence], [true, 'day', 0.82], 'game_state.time 结构化解析')
  eq(r.state && r.state.danger.level, 'none', 'game_state.danger 解析')
  eq(r.state && r.state.vitals.hunger, 'medium', 'game_state.vitals 解析')
  const gs = V.normalizeGameState({ time: { phase: '白天', evidence: '钟盘', confidence: 0.7 } })
  eq([gs.time.phase, gs.time.confidence], ['day', 0.7], '中文 phase 归一成 day')
  const gs2 = V.normalizeGameState({ time: { phase: '不知道', evidence: '', confidence: 9 } })
  eq([gs2.time.phase, gs2.time.confidence], ['unknown', 1], 'unknown phase 保留，confidence 夹紧')

  /* ⭐ 一键准备：HUD 区域解析 + 越界裁剪 + 中文 id 归一 */
  r = V.parseVisionJson(JSON.stringify({
    summary: '测试游戏 HUD',
    hud: [
      { id: 'time', label: '右上角时钟', box: [0.78, 0.01, 0.21, 0.17], confidence: 0.9, evidence: '钟盘' },
      { id: 'health', label: '血量', box: [0.02, 0.82, 0.2, 0.16], confidence: 0.8, evidence: '血条' },
      { id: 'bad', label: '越界区域', box: [0.9, 0.1, 0.3, 0.2], confidence: 0.5 },
    ],
  }))
  eq(r.hud.length, 3, 'HUD 区域全部解析（越界的先保留、再裁剪）')
  eq([r.hud[0].id, r.hud[0].label, r.hud[0].box[0]], ['time', '右上角时钟', 0.78], 'HUD id/label/box 带回')
  const hClamp = V.normalizeHudRegion({ id: '血量', box: [0.9, 0.1, 0.3, 0.2], confidence: 2 })
  eq([hClamp.id, hClamp.box[2], hClamp.confidence], ['health', 0.1, 1], 'HUD 越界 box 裁到 0~1、中文 id 归一、confidence 夹紧')
  eq(V.normalizeHudRegion({ id: 'time', box: [0.1, 0.1, 0, 0] }), null, '宽高为 0 的 HUD 区域丢弃')
}

/* ══════════════════════════════════════════════════════════════════════
   4. 纯函数：抓屏输出 / 提问拼装
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n4. 抓屏输出与提问拼装')
{
  const j = V.parseGrabOutput('噪声\n{"ok":true,"path":"x.jpg","w":800,"h":600}\n')
  eq([j.ok, j.w], [true, 800], '从多行输出里取最后一行 JSON')
  eq(V.parseGrabOutput('没有 JSON').ok, false, '没有 JSON ⇒ 明确失败')

  const q1 = V.buildLookQuestion({ question: '在干嘛', scene: { kind: 'video', label: '视频播放' } })
  if (q1.includes('视频播放') && q1.includes('在干嘛')) ok('提问里带上了场景和主人的问题')
  else bad('提问拼装漏了场景或问题')

  const q2 = V.buildLookQuestion({ prev: { summary: '一只猫趴在键盘上', details: ['猫', '键盘'] } })
  if (q2.includes('一只猫趴在键盘上') && q2.includes('变了什么')) ok('第二次看会把"上次看到什么"带上（连续理解，不是每帧从零）')
  else bad('没有把上一帧摘要带进提问 —— 每帧都会从零开始')

  const q3 = V.buildLookQuestion({ question: '看时间', roiLabel: '右上角时钟' })
  if (q3.includes('第二张图') && q3.includes('右上角时钟')) ok('有 ROI 时提问明确说明第二张是局部放大图')
  else bad('ROI 的提问说明没带上')

  /* ⭐ 2026-11-05 阅读：当前页文字要作为独立上下文进入提问。 */
  const q4 = V.buildLookQuestion({
    question: '这页讲了什么',
    scene: { kind: 'reading', label: '看小说' },
    text: '第一章 风起。少年推门走进雨里。',
    textSource: 'uia',
  })
  if (q4.includes('当前页可见文字') && q4.includes('少年推门走进雨里') && q4.includes('uia')) {
    ok('阅读场景的提问带上了当前页文字和来源（不再让模型猜小字）')
  } else bad('阅读文字没有进入提问：' + q4.slice(0, 160))
  const q5 = V.buildLookQuestion({ scene: { kind: 'reading', label: '看小说' } })
  if (q5.includes('没有读出来')) ok('阅读场景读不到文字时明确要求说“没读出来”')
  else bad('读不到文字时没有明确兜底')
  if (/阅读模式/.test(V.READING_SYSTEM || '') && /不剧透/.test(V.READING_SYSTEM || '')) {
    ok('READING_SYSTEM 有“基于可见文字/不剧透”的铁律')
  } else bad('READING_SYSTEM 缺少阅读专用铁律')
}

/* ══════════════════════════════════════════════════════════════════════
   5. look()：闸门（这些都必须**在抓屏之前**就拒掉）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n5. 闸门：不该看的时候连抓屏进程都不许起')
{
  let spawned = 0
  const mkSpawn = () => { spawned++; const em = new EventEmitter(); em.stdout = new EventEmitter(); em.stderr = new EventEmitter(); return em }
  const mkDeps = (over = {}) => ({
    log: () => {},
    stateDir: STATE,
    pluginDir: PLUG,
    cfg: () => ({ petVisionOn: true, petVisionScenes: 'video,game,board', petVisionPerHour: 20, petVisionPerDay: 200, ...(over.cfg || {}) }),
    getLlm: () => over.llm !== undefined ? over.llm : fakeLlm(),
    getAttachments: () => over.att !== undefined ? over.att : fakeAtt(),
    routeOf: () => over.route !== undefined ? over.route : { provider: 'p', model: 'm' },
    spawnImpl: () => { const e = mkSpawn(); setTimeout(() => e.emit('close', 0), 0); return e },
    now: () => Date.now(),
  })

  // ① 总开关关
  {
    const v = V.createVision(mkDeps({ cfg: { petVisionOn: false } }))
    const r = await v.look({})
    eq(r.code, 'vision-off', '总开关关 ⇒ vision-off')
    eq(spawned, 0, '开关关着时一次抓屏都没起')
  }
  // ② 场景没授权
  {
    const v = V.createVision(mkDeps({ cfg: { petVisionScenes: 'video' } }))
    const r = await v.look({ sceneKind: 'doc' })
    eq(r.code, 'scene-not-allowed', '场景没授权 ⇒ scene-not-allowed')
    eq(spawned, 0, '没授权时一次抓屏都没起')
  }
  // ③ 没有模型服务
  {
    const v = V.createVision(mkDeps({ llm: null }))
    const r = await v.look({ sceneKind: 'video' })
    eq(r.code, 'no-llm', '没有 llm 服务 ⇒ no-llm')
    eq(spawned, 0, '没有 llm 时没抓屏')
  }
  // ④ 没有附件服务
  {
    const v = V.createVision(mkDeps({ att: null }))
    const r = await v.look({ sceneKind: 'video' })
    eq(r.code, 'no-attachments', '没有附件服务 ⇒ no-attachments')
    eq(spawned, 0, '没有附件服务时没抓屏')
  }
  // ⑤ ★ 路由不吃图 —— 这条是整个模块存在的最重要理由
  {
    const v = V.createVision(mkDeps({ llm: fakeLlm({ modalities: ['text'] }) }))
    const r = await v.look({ sceneKind: 'video' })
    eq(r.code, 'route-no-image', '路由不吃图 ⇒ 明确拒绝（绝不静默降级）')
    if (String(r.error).includes('不吃图')) ok('错误信息说清了"模型不吃图"：' + r.error.slice(0, 50))
    else bad('错误信息没说清原因：' + r.error)
    eq(spawned, 0, '模型不吃图时没抓屏（不白截一张私人截图）')
  }
  // ⑥ 没声明模态（undefined）—— 按"不支持"处理，最安全
  {
    const v = V.createVision(mkDeps({ llm: fakeLlm({ modalities: undefined }) }))
    const r = await v.look({ sceneKind: 'video' })
    eq(r.code, 'route-no-image', '模态没声明 ⇒ 也按不支持处理')
  }
  // ⑦ 预算用尽
  {
    const v = V.createVision(mkDeps({}))
    writeFileSync(join(STATE, 'vision-budget.json'), JSON.stringify({
      hour: V.hourKeyOf(Date.now()), hourCount: 99,
      day: V.dayKeyOf(Date.now()), dayCount: 99, dayTokens: 0,
    }), 'utf8')
    const r = await v.look({ sceneKind: 'video' })
    eq(r.code, 'budget', '超预算 ⇒ budget')
    eq(spawned, 0, '超预算时没抓屏')
    rmSync(join(STATE, 'vision-budget.json'), { force: true })
  }
}

/* ══════════════════════════════════════════════════════════════════════
   6. look()：成功路径（真的走完抓屏→附件→图片块→流→解析→记账→留痕→删帧）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n6. 成功路径')
{
  const seen = { saved: null, messages: null, options: null, grabArgs: null }
  const grabOut = JSON.stringify({ ok: true, path: FRAME, w: 1600, h: 900, bytes: 10, ms: 60, mode: 'window', fallback: '', title: '某视频 - PotPlayer', proc: 'potplayer' })

  const llm = fakeLlm({
    modalities: ['text', 'image'],
    onStream: (opts) => {
      seen.options = opts
      seen.messages = opts.messages
      return {
        text: JSON.stringify({
          summary: '一个男人背对镜头站在昏暗的走廊里',
          details: ['昏暗走廊', '人形轮廓', '右侧有门'],
          evidence: '画面中央偏左的黑色人形',
          confidence: 0.72,
          unsure: ['看不清脸上的表情'],
        }),
        usage: { inputTokens: 1200, outputTokens: 130 },
      }
    },
  })
  const att = fakeAtt({ onSave: (x) => { seen.saved = x } })

  const deps = {
    log: () => {},
    stateDir: STATE,
    pluginDir: PLUG,
    cfg: () => ({ petVisionOn: true, petVisionScenes: 'video,game,board', petVisionPerHour: 20, petVisionPerDay: 200 }),
    getLlm: () => llm,
    getAttachments: () => att,
    routeOf: () => ({ provider: 'acme', model: 'vision-model-a' }),
    spawnImpl: (cmd, args) => {
      seen.grabArgs = args
      const em = new EventEmitter()
      em.stdout = new EventEmitter()
      em.stderr = new EventEmitter()
      setTimeout(() => {
        /* 抓屏"真的"生成一张图（测试里预置的那张） */
        writeFileSync(FRAME, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 0xff, 0xd9]))
        em.stdout.emit('data', grabOut + '\n')
        em.emit('close', 0)
      }, 0)
      return em
    },
    now: () => Date.now(),
  }
  const v = V.createVision(deps)
  const r = await v.look({ sceneKind: 'video', question: '在演什么' })

  eq(r.ok, true, '成功返回 ok')
  eq(r.summary, '一个男人背对镜头站在昏暗的走廊里', 'summary 原样带回')
  eq(r.confidence, 0.72, 'confidence 带回')
  eq(r.details.length, 3, 'details 带回')
  eq(r.unsure.length, 1, 'unsure 带回（看不清的东西必须说出来）')
  eq(r.image.w, 1600, '图片尺寸带回')

  // ① 附件真的被存过，且是 JPEG
  eq(seen.saved?.mediaType, 'image/jpeg', '存进附件库的是 image/jpeg')
  if (seen.saved?.data?.length > 0) ok('附件里真的带上了字节（' + seen.saved.data.length + '）')
  else bad('附件里没有字节')

  // ② 消息里必须真的有 image 块（这是"真视觉"和"OCR"的分界线）
  const blocks = seen.messages?.[0]?.content || []
  const imgBlock = blocks.find((b) => b.type === 'image')
  if (imgBlock && imgBlock.attachment) ok('消息里是真正的 image 块（不是文字描述/OCR）')
  else bad('消息里没有 image 块 —— 这就不是视觉理解')
  if (imgBlock?.attachment === att.__ref) ok('image 块引用的是 saveImage 返回的那个 ref')
  else bad('image 块引用的 ref 不对')

  // ③ 抓屏参数：只截窗口，不整屏
  if (Array.isArray(seen.grabArgs) && seen.grabArgs.includes('window')) ok('抓屏用的是 window 模式（只截前台窗口）')
  else bad('抓屏模式不对：' + JSON.stringify(seen.grabArgs))

  // ④ 记账 + 留痕 + 删帧
  const b = JSON.parse(readFileSync(join(STATE, 'vision-budget.json'), 'utf8'))
  eq([b.hourCount, b.dayCount, b.dayTokens], [1, 1, 1330], '预算真的记了账（1 次 / 1330 token）')
  const lg = readFileSync(join(STATE, 'vision.log'), 'utf8').trim().split('\n').pop()
  const rec = JSON.parse(lg)
  eq([rec.ok, rec.scene, rec.route], [true, 'video', 'acme/vision-model-a'], 'vision.log 留了痕')
  if (!existsSync(FRAME)) ok('临时帧用完即删（不留原始截图）')
  else bad('临时帧还在硬盘上 —— 隐私问题')

  // ⑤ 第二次看：请求里要带上"上次看到什么"
  seen.messages = null
  const r2 = await v.look({ sceneKind: 'video' })
  const text2 = (seen.messages?.[0]?.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n')
  if (text2.includes('一个男人背对镜头站在昏暗的走廊里')) ok('第二次看带上了上次的摘要（连续画面理解）')
  else bad('第二次看没有带上次摘要 —— 每帧从零开始')
  if (/变了什么/.test(text2)) ok('并且明确要求模型说"变了什么"')
  else bad('没有要求对比变化')
  eq(r2.ok, true, '第二次也成功')

  /* ⭐ 一键准备：calibrate 模式必须换“仪器 prompt”，不能带人格/情绪 */
  seen.options = null
  const rCal = await v.look({ sceneKind: 'game', calibrate: true, question: '找 HUD' })
  eq(rCal.ok, true, 'calibrate 模式能正常返回')
  if (seen.options && /固定显示游戏状态/.test(String(seen.options.system || ''))) ok('calibrate 模式用的是 HUD 标定 system（不是陪玩 system）')
  else bad('calibrate 模式没有切到 HUD 标定 system')
  if (seen.options && !/你现在的性格/.test(String(seen.options.system || ''))) ok('标定模式不带人格（避免为了像小鱼而编区域）')
  else bad('标定模式仍注入了人格')

  /* 游戏身份确认：必须切到专用 system，且不能带陪玩人格。 */
  seen.options = null
  const rId = await v.look({ sceneKind: 'game', mode: 'identify', question: '这是游戏吗' })
  eq(rId.ok, true, 'identify 模式能正常返回')
  if (seen.options && /不是游戏/.test(String(seen.options.system || ''))) ok('identify 模式用的是游戏身份 system')
  else bad('identify 模式没有切到游戏身份 system')
  if (seen.options && !/你现在的性格/.test(String(seen.options.system || ''))) ok('identify 模式不注入人格')
  else bad('identify 模式仍注入了人格')
}

/* 6b. 双图：全屏 + 局部放大（不拼图） */
{
  const seen2 = { saves: [], messages: null, grabArgs: null }
  const grabOut2 = JSON.stringify({
    ok: true, path: FRAME, w: 1600, h: 900, bytes: 10, ms: 60,
    mode: 'window', fallback: '', title: "Don't Starve", proc: 'dontstarve_steam',
    roiPath: ROI_FRAME, roiW: 600, roiH: 300,
  })
  const llm2 = fakeLlm({
    modalities: ['text', 'image'],
    onStream: (opts) => {
      seen2.messages = opts.messages
      return {
        text: JSON.stringify({
          summary: '第2天白天，小人站在草地上',
          say_lines: ['今天天气不错～'],
          intensity: 0.2, mood: 'calm', event: 'none',
          game_state: {
            time: { phase: 'day', evidence: '第二张图右上角钟盘指针在黄色段', confidence: 0.86 },
            danger: { level: 'none', evidence: '没有怪', confidence: 0.7 },
            vitals: { health: 'high', hunger: 'medium', sanity: 'high', evidence: '图标', confidence: 0.5 },
          },
          details: ['小人', '草地'],
          evidence: '第二张图钟盘',
          confidence: 0.86,
          unsure: [],
        }),
        usage: { inputTokens: 1500, outputTokens: 200 },
      }
    },
  })
  const att2 = fakeAtt({ onSave: (x) => seen2.saves.push(x) })
  const deps2 = {
    log: () => {},
    stateDir: STATE,
    pluginDir: PLUG,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*', petVisionPerHour: 99, petVisionPerDay: 999 }),
    getLlm: () => llm2,
    getAttachments: () => att2,
    routeOf: () => ({ provider: 'p', model: 'm' }),
    spawnImpl: (cmd, args) => {
      seen2.grabArgs = args
      const em = new EventEmitter(); em.stdout = new EventEmitter(); em.stderr = new EventEmitter()
      setTimeout(() => {
        writeFileSync(FRAME, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7, 0xff, 0xd9]))
        writeFileSync(ROI_FRAME, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 8, 8, 8, 0xff, 0xd9]))
        em.stdout.emit('data', grabOut2 + '\n')
        em.emit('close', 0)
      }, 0)
      return em
    },
    now: () => Date.now(),
  }
  const v2 = V.createVision(deps2)
  const r3 = await v2.look({
    sceneKind: 'game',
    question: '看时间',
    roi: { x: 0.78, y: 0.01, w: 0.21, h: 0.17, label: '右上角时钟' },
  })
  eq(r3.ok, true, 'ROI 双图观察成功')
  eq(r3.state && r3.state.time.phase, 'day', 'ROI 观察带回 game_state.time.phase')
  eq(r3.image && r3.image.roi && [r3.image.roi.w, r3.image.roi.h], [600, 300], '图片结果带回 ROI 尺寸')
  const blocks2 = seen2.messages?.[0]?.content || []
  eq(blocks2.filter((b) => b.type === 'image').length, 2, '消息里有两张独立 image 块（全屏 + ROI）')
  const text2 = blocks2.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  if (text2.includes('第二张图') && text2.includes('右上角时钟')) ok('提问里说明了第二张是时钟放大图')
  else bad('提问没有说明 ROI')
  if (Array.isArray(seen2.grabArgs) && seen2.grabArgs.includes('-Roi') && seen2.grabArgs.includes('0.78,0.01,0.21,0.17')) ok('抓屏参数带上了归一化 ROI')
  else bad('抓屏没有带 ROI 参数：' + JSON.stringify(seen2.grabArgs))
  eq(seen2.saves.length, 2, '全屏和 ROI 都真的存进了附件库')
  if (!existsSync(FRAME)) ok('全屏临时帧用完即删')
  else bad('全屏临时帧还在硬盘上')
  if (!existsSync(ROI_FRAME)) ok('ROI 临时帧用完即删')
  else bad('ROI 临时帧还在硬盘上')
}

/* 6c. 阅读模式：当前页文字真的作为 text 块进入消息，并使用 READING_SYSTEM */
{
  const seen3 = { messages: null, options: null }
  const llm3 = fakeLlm({
    modalities: ['text', 'image'],
    onStream: (opts) => {
      seen3.messages = opts.messages
      seen3.options = opts
      return {
        text: JSON.stringify({
          summary: '少年在雨里推开一扇门', activity: '主人在看小说，看到第一章',
          confidence: 0.82, details: ['少年', '雨夜'], evidence: '当前页第一段',
          unsure: [], say: '雨下得好大呀', worth_saying: 0.6,
        }),
        usage: { inputTokens: 800, outputTokens: 90 },
      }
    },
  })
  const deps3 = {
    log: () => {}, stateDir: STATE, pluginDir: PLUG,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*', petVisionPerHour: 99, petVisionPerDay: 999 }),
    getLlm: () => llm3, getAttachments: () => fakeAtt(),
    routeOf: () => ({ provider: 'p', model: 'm' }),
    spawnImpl: () => {
      const em = new EventEmitter(); em.stdout = new EventEmitter(); em.stderr = new EventEmitter()
      setTimeout(() => {
        writeFileSync(FRAME, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
        em.stdout.emit('data', JSON.stringify({ ok: true, path: FRAME, w: 1200, h: 900, bytes: 4, title: '小说 - 起点中文网', proc: 'msedge' }) + '\n')
        em.emit('close', 0)
      }, 0)
      return em
    },
    now: () => Date.now(),
  }
  const v3 = V.createVision(deps3)
  const r = await v3.look({
    sceneKind: 'reading', reading: true,
    question: '这页讲了什么',
    text: '第一章 风起。少年推门走进雨里。',
    textSource: 'uia',
  })
  const blocks = seen3.messages?.[0]?.content || []
  const allText = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  if (r.ok && allText.includes('少年推门走进雨里') && allText.includes('当前页可见文字')) {
    ok('阅读模式：模型消息里带上了页面文字（不是让它猜小字）')
  } else bad('阅读模式没有把页面文字带进消息：' + allText.slice(0, 160))
  if (/阅读模式|陪主人看小说/.test(String(seen3.options?.system || ''))) ok('阅读模式用的是 READING_SYSTEM')
  else bad('阅读模式没有切换到专用 system')
  eq(r.activity, '主人在看小说，看到第一章', '阅读结果带回 activity')
  eq(r.textSource, 'uia', '阅读结果带回文字来源')
  eq(v3.state().last.activity, '主人在看小说，看到第一章', 'vision.state 暴露 activity')
}

/* ══════════════════════════════════════════════════════════════════════
   7. 失败路径：模型吐坏 JSON / 模型报错
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n7. 失败路径要如实报，不许编')
{
  const mk = (onStream) => V.createVision({
    log: () => {},
    stateDir: STATE,
    pluginDir: PLUG,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*', petVisionPerHour: 99, petVisionPerDay: 999 }),
    getLlm: () => fakeLlm({ modalities: ['image'], onStream }),
    getAttachments: () => fakeAtt(),
    routeOf: () => ({ provider: 'p', model: 'm' }),
    spawnImpl: () => {
      const em = new EventEmitter(); em.stdout = new EventEmitter(); em.stderr = new EventEmitter()
      setTimeout(() => { writeFileSync(FRAME, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); em.stdout.emit('data', JSON.stringify({ ok: true, path: FRAME, w: 10, h: 10, bytes: 4 }) + '\n'); em.emit('close', 0) }, 0)
      return em
    },
    now: () => Date.now(),
  })

  let r = await mk(() => ({ text: '我看不清，什么都没有' })).look({ sceneKind: 'video' })
  eq(r.code, 'bad-json', '模型没按 JSON 回 ⇒ bad-json（不许拿它的话当结论）')
  if (r.error) ok('错误里带上了模型原文片段：' + String(r.error).slice(0, 50))
  else bad('错误里没有原文，排障会很难')

  r = await mk(() => ({ finishError: '模型调用失败：RATE_LIMIT' })).look({ sceneKind: 'video' })
  eq(r.code, 'model-error', '模型报错 ⇒ model-error')
  if (String(r.error).includes('RATE_LIMIT')) ok('把模型真实错误原文报出来了（不伪装成空回复）')
  else bad('错误被吞掉了：' + r.error)

  /* 抓屏失败也要如实报 */
  const v3 = V.createVision({
    log: () => {}, stateDir: STATE, pluginDir: PLUG,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*', petVisionPerHour: 99, petVisionPerDay: 999 }),
    getLlm: () => fakeLlm({ modalities: ['image'] }),
    getAttachments: () => fakeAtt(),
    routeOf: () => ({ provider: 'p', model: 'm' }),
    spawnImpl: () => {
      const em = new EventEmitter(); em.stdout = new EventEmitter(); em.stderr = new EventEmitter()
      setTimeout(() => { em.stdout.emit('data', JSON.stringify({ ok: false, error: '没有前台窗口' }) + '\n'); em.emit('close', 1) }, 0)
      return em
    },
    now: () => Date.now(),
  })
  r = await v3.look({ sceneKind: 'video' })
  eq(r.code, 'capture-failed', '抓屏失败 ⇒ capture-failed')
  if (String(r.error).includes('没有前台窗口')) ok('抓屏脚本的真实错误被透传出来')
  else bad('抓屏错误被吞了：' + r.error)
}

/* ══════════════════════════════════════════════════════════════════════
   7b. 空回不许静默变哑（2026-11-11：推理型模型把预算全烧在思考上）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n7b. 空回重试 / 预算余量 / 失败记录要带 route')
{
  const mk = (onStream) => V.createVision({
    log: () => {}, stateDir: STATE, pluginDir: PLUG,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*', petVisionPerHour: 999, petVisionPerDay: 9999 }),
    getLlm: () => fakeLlm({ modalities: ['image'], onStream }),
    getAttachments: () => fakeAtt(),
    routeOf: () => ({ provider: 'acme', model: 'vision-model-a' }),
    spawnImpl: () => {
      const em = new EventEmitter(); em.stdout = new EventEmitter(); em.stderr = new EventEmitter()
      setTimeout(() => { writeFileSync(FRAME, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); em.stdout.emit('data', JSON.stringify({ ok: true, path: FRAME, w: 10, h: 10, bytes: 4 }) + '\n'); em.emit('close', 0) }, 0)
      return em
    },
    now: () => Date.now(),
  })

  let calls = 0
  let seenMaxTokens = []
  let r = await mk((opts) => {
    calls++
    seenMaxTokens.push(Number(opts.maxTokens))
    /* 第一次：正常结束但一个字没说（真机就是这个症状）；第二次：正常回 JSON */
    if (calls === 1) return { text: '' }
    return { text: '{"summary":"在改代码","activity":"在改代码","confidence":0.9,"say":"加油","worth_saying":0.6}' }
  }).look({ sceneKind: 'ide' })
  eq(calls, 2, '空回 ⇒ 用最省的问法重试一次')
  if (r.ok && r.summary === '在改代码') ok('重试救回来了，这一拍不算哑')
  else bad('重试没救回来：' + JSON.stringify(r).slice(0, 140))
  if (seenMaxTokens[0] >= 1800) ok(`输出预算留了推理余量（${seenMaxTokens[0]}）`)
  else bad('输出预算还是太小，推理型模型会继续空回：' + seenMaxTokens[0])

  calls = 0
  r = await mk(() => { calls++; return { text: '   ' } }).look({ sceneKind: 'ide' })
  eq(calls, 2, '两次都空 ⇒ 只问两次（不无限重试烧钱）')
  eq(r.code, 'empty-reply', '两次都空要如实报 empty-reply，不许当成"看清了"')

  let logTxt = ''
  try { logTxt = readFileSync(join(STATE, 'vision.log'), 'utf8') } catch { logTxt = '' }
  const lastLine = logTxt.split(/\r?\n/).filter(Boolean).slice(-1)[0] || '{}'
  let lastRec = {}
  try { lastRec = JSON.parse(lastLine) } catch { lastRec = {} }
  if (String(lastRec.route || '').includes('vision-model-a')) ok('失败记录带上了 route（复盘才能知道是谁空回）')
  else bad('失败记录还是没写 route：' + lastLine.slice(0, 120))
  eq(lastRec.attempt, 2, '失败记录写清试了几次')

  /* 真报错那句话不许被吞：原文要透传出来 */
  r = await mk(() => ({ finishError: 'RATE_LIMIT' })).look({ sceneKind: 'ide' })
  eq(r.code, 'model-error', '模型报错 ⇒ model-error（重试过也一样）')
  if (String(r.error).includes('RATE_LIMIT')) ok('错误原文透传（不伪装成空回复）')
  else bad('错误被吞了：' + r.error)
}

/* ══════════════════════════════════════════════════════════════════════
   7c. 视觉路由成绩单（面板「推荐」的来源，纯算术）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n7c. 路由成绩单（哪只眼睛靠得住，只能靠本机实测）')
{
  const S = await import(pathToFileURL(join(root, 'lib', 'pet-vision-stats.mjs')).href)
  const t0 = Date.parse('2026-11-10T09:00:00Z')
  const vision = []
  const decision = []
  /* A：10 次全成功、每次 5 秒、worth 大多过门槛、说了一半 */
  for (let i = 0; i < 10; i++) {
    const at = t0 + i * 60_000
    vision.push({ at, ok: true, route: 'p/fast', ms: 5000 })
    decision.push({ at, ok: true, worth: i % 2 ? 0.7 : 0.4, said: i % 2 ? '说了' : '' })
  }
  /* B：10 次里 4 次空回、每次 34 秒、worth 从不过门槛 */
  for (let i = 0; i < 10; i++) {
    const at = t0 + i * 60_000 + 30_000
    const ok = i % 5 !== 0
    vision.push({ at, ok, route: 'p/slow', ms: ok ? 34_000 : 0, code: ok ? '' : 'empty-reply', error: ok ? '' : 'empty reply' })
    if (ok) decision.push({ at, ok: true, worth: 0.2, said: '' })
  }
  const nowMs = t0 + 60 * 60_000
  const sum = S.summarizeRoutes({ vision, decision, nowMs, days: 7, worthFloor: 0.5075, joinMs: 4000 })
  eq(sum.routes.length, 2, '按 route 分组')
  eq(sum.recommended, 'p/fast', '推荐快的那个（成功率高、说来率高、还快）')
  const slow = sum.routes.find((r) => r.route === 'p/slow')
  eq(slow.emptyReply >= 1, true, '空回被单独数出来（面板要能看见"这个模型老空回"）')
  if (slow.avgMs > 30_000) ok('慢模型的平均耗时也算出来了（' + slow.avgMs + 'ms）')
  else bad('平均耗时算错：' + slow.avgMs)
  const fast = sum.routes.find((r) => r.route === 'p/fast')
  if (S.routeBadge(fast).includes('成功 100%')) ok('面板文案：' + S.routeBadge(fast))
  else bad('面板文案不对：' + S.routeBadge(fast))
  /* 样本太少不许推荐：只看过 2 次的 route 不能挂"推荐" */
  const tiny = S.summarizeRoutes({
    vision: [{ at: nowMs - 1000, ok: true, route: 'p/once', ms: 1000 }, { at: nowMs - 2000, ok: true, route: 'p/once', ms: 1000 }],
    decision: [], nowMs, days: 7,
  })
  eq(tiny.recommended, '', '样本不足 3 次就不推荐（别拿一次好看当推荐）')
  /* 老记录没有 route 字段 ⇒ 按时间就近对齐，不能整份丢掉 */
  const legacy = S.summarizeRoutes({
    vision: [{ at: nowMs - 5000, ok: true, route: 'p/old', ms: 4000 }],
    decision: [{ at: nowMs - 4800, ok: true, worth: 0.8, said: '说了' }],
    nowMs, days: 7,
  })
  eq(legacy.routes[0].worthN, 1, '老 decision 记录按时间对齐到 route（历史数据不作废）')
}

/* ══════════════════════════════════════════════════════════════════════
   7d. 旁白不许替人报「回答来了」
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n7d. 「回答来了」要补主语（不阉割功能）')
{
  if (/说「回答来了」必须带主语/.test(V.VISION_SYSTEM)) ok('视觉 prompt 要求「回答来了」必须带主语')
  else bad('视觉 prompt 没要求补主语')
  const badJ = V.parseVisionJson(JSON.stringify({
    summary: '主人在看聊天窗口', details: [], evidence: '聊天区', confidence: 0.8,
    unsure: [], say: '回答来啦～你在打什么字呀？', activity: '在等回答', worth_saying: 0.5,
  }), { scene: { app: 'deepseek harness' } })
  if (badJ.ok && badJ.say === 'DeepSeek的回答来啦～你在打什么字呀？') ok('光说「回答来啦」时按场景自动补成「DeepSeek的回答来啦」')
  else bad('没有补上对象：' + JSON.stringify(badJ))
  const goodJ = V.parseVisionJson(JSON.stringify({
    summary: '主人在等结果', details: [], evidence: '聊天区', confidence: 0.8,
    unsure: [], say: '在等它呀，别急～', activity: '在等回答', worth_saying: 0.5,
  }))
  if (goodJ.ok && goodJ.say === '在等它呀，别急～') ok('正常的陪伴旁白照常保留')
  else bad('正常旁白被误杀：' + JSON.stringify(goodJ))
}

/* ══════════════════════════════════════════════════════════════════════
   辅助：假 llm / 假 attachments
   ══════════════════════════════════════════════════════════════════════ */
function fakeLlm(opt = {}) {
  const modalities = 'modalities' in opt ? opt.modalities : ['text', 'image']
  return {
    async resolveModelInfo() {
      return { provider: 'p', model: 'm', id: 'm', name: 'm', inputModalities: modalities }
    },
    stream(opts) {
      const out = opt.onStream ? opt.onStream(opts) : { text: '{"summary":"默认"}', usage: null }
      return (async function* gen() {
        if (out.text) yield { type: 'text-delta', index: 0, text: out.text }
        if (out.usage) yield { type: 'usage', usage: out.usage }
        if (out.finishError) {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: out.finishError, code: 'X' } } }
          return
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
}

function fakeAtt(opt = {}) {
  const ref = { attachmentId: 'att-1', mediaType: 'image/jpeg', bytes: 10, width: 1600, height: 900 }
  const api = {
    __ref: ref,
    async saveImage(input) { opt.onSave?.(input); return ref },
    imageLimits: { maxImageBytes: 20971520, maxImagesPerMessage: 20, maxMessageImageBytes: 209715200, maxImagePixels: 64000000, maxImageDimension: 8192, mediaTypes: ['image/jpeg'] },
  }
  return api
}

/* ══════════════════════════════════════════════════════════════════════
   8. 配置必须跨重载存活（真机踩到的：开完视觉，重载插件又变回 off）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n8. 视觉配置要跨重载存活')
{
  const idxSrc = readFileSync(join(root, 'index.js'), 'utf8')
  /* 2026-11-08 配置精简：5 个视觉调参旋钮删掉，预算只存 vision-settings.json
   * （游戏专区里有按钮），DISK_WINS 只保留 on/scenes 两个授权字段。 */
  const winBlock = (idxSrc.match(/DISK_WINS\s*=\s*\[[^\]]*\]/) || [''])[0]
  const pushed = /for \(const k of \['petVisionOn', 'petVisionScenes'\]\)/.test(idxSrc)
  const budgetInStore = /readVisionStore[\s\S]{0,900}petVisionPerHour/.test(idxSrc)
  if (winBlock.includes('petSubtitleMode') && pushed && budgetInStore) {
    ok('视觉开关/授权进 DISK_WINS，预算存 vision-settings.json（重载后都不会回落）')
  } else bad('视觉配置没进 DISK_WINS / 预算没存 vision-settings.json —— 重启后会悄悄回落')

  /* 总开关必须能被"关掉"，而且关掉后 look 立刻拒绝（隐私优先，不能有缓存态） */
  const cfgSrc = /cfg: \(\) => cfgVision\(\)/.test(idxSrc)
  if (cfgSrc) ok('vision 的配置是**现取**的（cfg() 函数，不是构造时快照）')
  else bad('vision 拿的是构造时的配置快照 —— 改开关不会立刻生效')

  /* 面板：主人得有个地方点，不能只能 curl */
  const cli = readFileSync(join(root, 'client.js'), 'utf8')
  if (cli.includes("'dp-group': '' }, '真视觉'")) ok('面板里有「真视觉」分组（主人能直接点）')
  else bad('面板里没有真视觉分组 —— 只能靠命令行，主人没法用')
  /* 🔴 2026-11-21：打开「看屏幕」不再额外发会说话的 manual-activity 请求。
   *   以前这条请求把模型返回的 activity 原样 say() 成碎碎念，听起来像摄像头播报。 */
  if (!/reason:\s*'manual-activity'/.test(cli)) ok('打开「看屏幕」不再触发 manual-activity 自动播报')
  else bad('打开「看屏幕」还在触发会说话的 manual-activity 请求')
  if (idxSrc.includes("String(b.reason || '') === 'manual-activity'") && /r\.said\s*=\s*''/.test(idxSrc)) {
    ok('后端 manual-activity 分支已静默（只回结果，不 say）')
  } else bad('后端 manual-activity 分支仍可能把 r.activity 当台词')
  if (!/label:\s*'看一眼'/.test(cli) && !/>看一眼</.test(cli)) ok('面板没有重复的手动「看一眼」按钮（看画面自动跑）')
  else bad('面板还有手动「看一眼」按钮')
  if (/vs\.last\.activity/.test(cli) || /vs\.last\.summary/.test(cli)) ok('面板显示最近活动/看到的内容（看屏幕不再只显示开关状态）')
  else bad('面板没有显示最近活动')
  if (/label: '看屏幕'/.test(cli)) ok('面板保留唯一的「看屏幕」总开关')
  else bad('面板没有「看屏幕」开关')
  if (!/petVisionScenes/.test(cli) && !/visionCfg\(\{ scenes/.test(cli)) ok('面板不再暴露场景范围输入（默认 *）')
  else bad('面板还在暴露场景范围输入')
  if (idxSrc.includes('vision-settings.json') && idxSrc.includes('writeVisionStore')) {
    ok('视觉授权/预算住在**专属存储** vision-settings.json（只有视觉接口能写它）')
  } else bad('视觉授权还在主配置里 —— 会被别的 saveCfg 写入方抹掉（真机踩过）')
  if (/jget\('\/pet\/vision\/state'\)/.test(cli)) ok('面板从视觉自己的状态接口读开关（不读主配置的镜像）')
  else bad('面板还在读主配置里的视觉开关 —— 那是被抹掉的那个镜像')
  /* 🔴 2026-11-05 P0：游戏/自动攻略开着时，cfgVision 曾经强制把总开关改成 true。 */
  if (!/base\.petVisionOn\s*=\s*true/.test(idxSrc)) ok('cfgVision 不再强制打开视觉（看屏幕能关掉）')
  else bad('cfgVision 还在偷改 petVisionOn —— 看屏幕会永远关不掉')
  if (!/gameHub\.liveOn\(\)\s*\|\|\s*gameHub\.guideOn\(\)/.test(idxSrc)) ok('游戏开关不再反向控制视觉权限')
  else bad('游戏开关还在反向控制视觉权限')
  if (/allow:\s*\{\s*perHour:\s*next\.perHour,\s*perDay:\s*next\.perDay\s*\}/.test(idxSrc)) {
    ok('/pet/vision/config 的预算字段名对得上（perHour/perDay）')
  } else bad('/pet/vision/config 还在返回 undefined 预算字段')
  if (!/授权哪些场景/.test(cli)) ok('主界面不再有「授权哪些场景」重复入口')
  else bad('「授权哪些场景」又回主界面了')
  if (!/看一眼电影画面|现在看一眼/.test(cli)) ok('游戏/电影不再有重复的「看一眼」按钮')
  else bad('「看一眼」按钮还在重复出现')
}

try { rmSync(TMP, { recursive: true, force: true }) } catch { }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 视觉链路的闸没守住，不许带着它上线。'); process.exit(1) }
console.log('真视觉链路（离线）全过 ✅')
process.exit(0)
