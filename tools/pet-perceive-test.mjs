/**
 * tools/pet-perceive-test.mjs —— "她什么时候该看/该开口"的离线单测
 * ============================================================================
 *
 * ## 这个测试守的是什么
 *   主人 2026-10-30 指令第四阶段：
 *     「重点不是让小鱼不停说话，而是让它知道什么时候应该参与。」
 *   所以这里量的不是"能不能看图"，而是**判断**：
 *     · 场景没变、画面没变、还没到点 ⇒ **一次视觉调用都不许发**（省钱）
 *     · 场景变了 / 画面剧变 / 到点了 ⇒ 必须看
 *     · 看到了但置信度 < 0.5 ⇒ **不许说**，只记日志（看错了比闭嘴更糟）
 *     · 看到了且置信度高 ⇒ 飘一条弹幕，并且**写进 decision.log**
 *   最后一条尤其重要：没有 decision.log，事后没法回答"她刚才为什么说那句话"。
 *
 * 全部离线：假抓屏进程 + 假 vision。不碰真屏幕、不调真模型、不花 token。
 *
 * 用法：node tools/pet-perceive-test.mjs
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

const P = await import(pathToFileURL(join(root, 'lib', 'pet-perceive.mjs')).href)
const M2 = await import(pathToFileURL(join(root, 'lib', 'pet-memory.mjs')).href)

console.log('她的"什么时候该看、该不该说"（离线）\n')

/* ══════════════════════════════════════════════════════════════════════
   1. 纯函数：decideLook
   ══════════════════════════════════════════════════════════════════════ */
console.log('1. 该不该花一次视觉调用（decideLook）')
{
  eq(P.decideLook({ prevKey: '', key: 'a', delta: 0, sinceLastMs: 0, gapMs: 120000 }).why, 'first-scene', '第一次见到场景 ⇒ 看')
  eq(P.decideLook({ prevKey: 'a', key: 'b', delta: 0, sinceLastMs: 1000, gapMs: 120000 }).why, 'scene-changed', '换场景 ⇒ 看（信息量最大的时刻）')
  eq(P.decideLook({ prevKey: 'a', key: 'a', delta: 40, sinceLastMs: 1000, gapMs: 120000 }).why, 'spike', '画面剧变 ⇒ 看')
  eq(P.decideLook({ prevKey: 'a', key: 'a', delta: 2, sinceLastMs: 130000, gapMs: 120000 }).why, 'due', '到点了 ⇒ 看')
  const quiet = P.decideLook({ prevKey: 'a', key: 'a', delta: 2, sinceLastMs: 5000, gapMs: 120000 })
  eq([quiet.look, quiet.why], [false, 'not-due'], '没变化也没到点 ⇒ **不看**（省钱的关键）')
  eq(P.decideLook({ prevKey: 'a', key: '', delta: 99, sinceLastMs: 999999, gapMs: 1 }).look, false, '没有场景 ⇒ 不看')
  /* 阈值可配：把 spikeDelta 调到 80，delta=40 就不算剧变 */
  eq(P.decideLook({ prevKey: 'a', key: 'a', delta: 40, sinceLastMs: 1000, gapMs: 120000, spikeDelta: 80 }).why, 'not-due', '剧变阈值可调（80 时 delta=40 不算剧变）')
  /* ⭐ A3：worth 门槛必须落在模型输出的 0.05 台阶上 */
  eq(P.worthFloorForChattiness(0.55), 0.50, 'INFP 门槛 0.5075 → 0.50（0.50 档不再被整档拦死）')
  eq(P.worthFloorForChattiness(0.85), 0.40, 'ENTP 门槛 0.4025 → 0.40')
  eq(P.worthFloorForChattiness(0.5), 0.50, '中间人格门槛 0.525 → 0.50')
  eq(P.worthFloorForChattiness(NaN), 0.5, '没有人格数据 ⇒ 默认 0.5')
}

/* ══════════════════════════════════════════════════════════════════════
   2. 纯函数：场景键 / 抓屏输出解析
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n2. 场景键与输出解析')
{
  const k1 = P.sceneKeyOf({ title: '咒怨 1080p', proc: 'PotPlayer' }, { kind: 'video' })
  const k2 = P.sceneKeyOf({ title: '咒怨 1080p', proc: 'potplayer' }, { kind: 'video' })
  eq(k1, k2, '场景键对大小写不敏感（进程名大小写变来变去）')
  const k3 = P.sceneKeyOf({ title: '咒怨 1080p 第 3 集', proc: 'PotPlayer' }, { kind: 'video' })
  if (k3 !== k1) ok('标题变了场景键会变（换片子要重新看）')
  else bad('标题变了场景键没变 —— 换集不会重新看')
  /* ⭐ 2026-11-15：认不出的桌面窗口不能拿标题当身份；编码/动态标题抖动不能换场景。 */
  const o1 = P.sceneKeyOf({ title: '小语桌宠自检与日志排查 — DeepSeek Harness', proc: 'DeepSeek Harness' }, { kind: 'other' })
  const o2 = P.sceneKeyOf({ title: 'С�������Լ�����־�Ų� — DeepSeek Harness', proc: 'DeepSeek Harness' }, { kind: 'other' })
  eq(o1, o2, '认不出的桌面窗口：标题编码/文案变化不改变场景键（不会误触发换场景）')
  const cap = readFileSync(join(root, 'tools', 'pet-screen-capture.ps1'), 'utf8')
  if (/function Write-AsciiJson/.test(cap) && /Write-AsciiJson \(ConvertTo-Json/.test(cap)) ok('抓屏输出走 ASCII-safe JSON（隐藏 PowerShell 不串码）')
  else bad('抓屏输出没有 ASCII-safe JSON —— 中文标题可能再次乱码')

  const obs = P.parseObs('噪声\n{"fg":{"title":"x","proc":"y"},"metrics":{"delta":3}}\n')
  eq(obs?.fg?.proc, 'y', '从多行输出取最后一行 JSON')
  eq(P.parseObs('没有 JSON'), null, '没有 JSON ⇒ null（不编）')
}

/* ══════════════════════════════════════════════════════════════════════
   3. tick()：真跑
   ══════════════════════════════════════════════════════════════════════ */
const TMP = mkdtempSync(join(tmpdir(), 'deskpet-perceive-'))
mkdirSync(join(TMP, 'tools'), { recursive: true })
writeFileSync(join(TMP, 'tools', 'pet-screen-capture.ps1'), '# 占位\n', 'utf8')

function mkObsEmitter(obsObj) {
  const em = new EventEmitter()
  em.stdout = new EventEmitter()
  em.stderr = new EventEmitter()
  setTimeout(() => {
    em.stdout.emit('data', JSON.stringify(obsObj) + '\n')
    em.emit('close', 0)
  }, 0)
  return em
}

function mkDeps(over = {}) {
  const calls = { look: 0, dm: [], reasons: [], questions: [], recorded: [] }
  const vision = {
    async look(o) {
      calls.look++
      calls.reasons.push(o.reason)
      calls.questions.push(String(o.question || ''))
      if (over.lookResult) return over.lookResult
      return { ok: true, summary: '一个男人站在昏暗走廊里', confidence: 0.8, say: '这段好阴森呀…', details: [], unsure: [], tokens: { totalTokens: 900 }, ms: 3000, at: Date.now(), activity: '主人在看恐怖片', worth: 0.8 }
    },
  }
  /* 记忆：默认给真的（写进临时目录），over.memory===null 表示不给 */
  let mem = null
  if (over.memory !== null) {
    mem = over.memory || M2.createMemory({ stateDir: mkdtempSync(join(tmpdir(), 'deskpet-perc-mem-')), log: () => {} })
    const orig = mem.recordLook.bind(mem)
    mem.recordLook = (k, l) => { calls.recorded.push({ k, l }); return orig(k, l) }
  }
  /* 摘要压缩器探针 */
  calls.summarized = []
  const summarize = over.summarize !== undefined ? over.summarize : (async (arg) => { calls.summarized.push(arg); return '主人在改桌宠插件，正在跑测试' })
  return {
    calls,
    deps: {
      log: () => {},
      pluginDir: TMP,
      stateDir: TMP,
      cfg: () => ({ petVisionOn: true, petLookGapSec: 120, petLookDelta: 25, petVisionScenes: '*', ...(over.cfg || {}) }),
      vision,
      onDm: (t, k) => { calls.dm.push({ t, k }) },
      memory: mem,
      summarize,
      personaMind: over.personaMind !== undefined ? over.personaMind : (() => null),
      /* 假的适配器注册表：over.adapter 存在时按它接管 */
      registry: over.adapter
        ? { pick: () => ({ adapter: over.adapter, score: 0.9 }) }
        : undefined,
      spawnImpl: () => mkObsEmitter(over.obs || {
        fg: { title: '咒怨 1080p - PotPlayer', proc: 'potplayer' },
        top: [], metrics: { luma: 40, delta: 2, darkRatio: 0.6 },
      }),
      now: over.now || (() => Date.now()),
    },
  }
}

console.log('\n3. tick()：开关与判断')
{
  // ① 视觉关着 ⇒ 连观察都不做
  {
    let spawned = 0
    const { calls, deps } = mkDeps({ cfg: { petVisionOn: false } })
    deps.spawnImpl = () => { spawned++; return mkObsEmitter({}) }
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.skipped, 'vision-off', '视觉关着 ⇒ 直接跳过')
    eq(spawned, 0, '关着时连便宜观察都不跑')
  }
  // ② 第一次 ⇒ 看 + 飘弹幕 + 写 decision.log
  {
    const { calls, deps } = mkDeps()
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq([r.looked, r.why], [true, 'first-scene'], '第一次见到场景 ⇒ 看')
    eq(calls.look, 1, '只发了一次视觉调用')
    eq(calls.dm.length, 1, '飘了一条弹幕')
    eq(calls.dm[0].k, 'vision', '弹幕来源标记是 vision（不是预写池）')
    if (String(calls.dm[0].t).includes('阴森')) ok('弹幕用的是模型现编的那句：' + calls.dm[0].t)
    else bad('弹幕不是模型给的话：' + calls.dm[0].t)

    const logTxt = readFileSync(join(TMP, 'decision.log'), 'utf8').trim().split('\n').pop()
    const rec = JSON.parse(logTxt)
    eq([rec.why, rec.ok, rec.said], ['first-scene', true, '这段好阴森呀…'], 'decision.log 记下了"为什么看/看到什么/说了什么"')
    if (rec.metrics && rec.metrics.delta === 2) ok('决策日志里带上了当时的画面指标（事后可复盘）')
    else bad('决策日志没记指标')
  }
  // ③ 同一场景、没变化、没到点 ⇒ 不看（省钱）
  {
    const { calls, deps } = mkDeps({ now: () => Date.now() })
    const p = P.createPerceiver(deps)
    await p.tick()                     // 第一次看
    const r2 = await p.tick()          // 紧接着第二拍
    eq(r2.skipped, 'not-due', '同一场景紧接着再看 ⇒ 跳过')
    eq(calls.look, 1, '视觉调用仍然只有 1 次（没有白花钱）')
  }
  // ④ 画面剧变 ⇒ 立刻看
  {
    let d = 2
    const { calls, deps } = mkDeps({ now: () => Date.now() })
    deps.spawnImpl = () => mkObsEmitter({
      fg: { title: '咒怨 1080p - PotPlayer', proc: 'potplayer' },
      metrics: { luma: 20, delta: d, darkRatio: 0.9 },
    })
    const p = P.createPerceiver(deps)
    await p.tick()
    d = 60
    const r2 = await p.tick()
    eq([r2.looked, r2.why], [true, 'spike'], '画面剧变 ⇒ 立刻看')
    eq(calls.look, 2, '第二次调用发出去了')
  }
  // ⑤ 换场景 ⇒ 立刻看
  {
    const { calls, deps } = mkDeps({ now: () => Date.now() })
    let title = '咒怨 1080p - PotPlayer'
    deps.spawnImpl = () => mkObsEmitter({ fg: { title, proc: 'potplayer' }, metrics: { luma: 40, delta: 1 } })
    const p = P.createPerceiver(deps)
    await p.tick()
    title = '某电视剧 第 3 集 - PotPlayer'
    const r2 = await p.tick()
    eq([r2.looked, r2.why], [true, 'scene-changed'], '换片子 ⇒ 立刻看')
  }
  // ⑥ 置信度太低 ⇒ **不许说**
  {
    const { calls, deps } = mkDeps({
      lookResult: { ok: true, summary: '好像是个人影', confidence: 0.35, say: '好像有人…', details: [], unsure: ['看不清'], tokens: { totalTokens: 800 }, ms: 2000, at: Date.now() },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.looked, true, '还是看了')
    eq(calls.dm.length, 0, '置信度 0.35 ⇒ **一条弹幕都不发**（看错比闭嘴更糟）')
    const rec = JSON.parse(readFileSync(join(TMP, 'decision.log'), 'utf8').trim().split('\n').pop())
    eq(rec.heldBack, 'low-confidence', '日志里记了"为什么没说"（low-confidence）')
  }
  // ⑥b 分数是 NaN（模型输出坏）⇒ 记 invalid-score，不许误标成 empty
  {
    const { calls, deps } = mkDeps({
      lookResult: { ok: true, summary: '有个东西但说不清', confidence: NaN, worth: NaN, say: '嗯…', details: [], unsure: [], tokens: { totalTokens: 100 }, ms: 100, at: Date.now() },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.looked, true, '看了')
    eq(calls.dm.length, 0, '分数坏 ⇒ 不说话')
    const rec = JSON.parse(readFileSync(join(TMP, 'decision.log'), 'utf8').trim().split('\n').pop())
    eq(rec.heldBack, 'invalid-score', '坏分数记 invalid-score（不是语义不明的 empty）')
  }
  // ⑦ 视觉失败 ⇒ 不飘弹幕，但日志要记真实原因
  {
    const { calls, deps } = mkDeps({
      lookResult: { ok: false, code: 'route-no-image', error: '当前模型 m 不吃图' },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.looked, true, '尝试了')
    eq(calls.dm.length, 0, '没看成 ⇒ 不说话（不许瞎编）')
    const rec = JSON.parse(readFileSync(join(TMP, 'decision.log'), 'utf8').trim().split('\n').pop())
    eq(rec.code, 'route-no-image', '日志里记了真实失败码')
  }
  // ⑧ 前台是桌宠自己 ⇒ 用 z 序里下一个窗口顶上（真机踩到的：她永远盯着自己）
  {
    const { calls, deps } = mkDeps({ now: () => Date.now() })
    /* ⚠️ 字段名用抓屏脚本真实的 `tops`（真机踩过：我写成 top，永远读不到） */
    deps.spawnImpl = () => mkObsEmitter({
      fg: { title: 'deskpet-webview', proc: 'PetHost' },
      tops: [
        { title: '咒怨 1080p - PotPlayer', proc: 'potplayer' },
      ],
      metrics: { luma: 40, delta: 1 },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.scene.app, 'potplayer', '前台是桌宠自己 ⇒ 用 z 序里下一个窗口当场景')
    eq(r.scene.selfSkipped, true, '并且标记了"跳过自己"（事后能解释）')
    eq([r.looked, calls.look], [true, 1], '这样才真的会去看（否则她永远在看自己）')
  }
  // ⑧b 老字段名 top 也认（脚本万一改名不至于又悄悄失效）
  {
    const { deps } = mkDeps({ now: () => Date.now() })
    deps.spawnImpl = () => mkObsEmitter({
      fg: { title: 'deskpet-webview', proc: 'PetHost' },
      top: [{ title: 'B站 - 某视频', proc: 'msedge' }],
      metrics: { luma: 40, delta: 1 },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.scene.app, 'msedge', '字段名写成 top 也能读到（两种都认）')
  }

  // ⑩ 适配器**无权否决**（2026-10-30 方向纠正）：ide 适配器接管 + 已授权
  //    ⇒ 照样看。适配器只能把问题问得更好，不能拦。
  {
    const { calls, deps } = mkDeps({
      adapter: { id: 'ide', kind: 'ide', channel: 'vision', match: () => 0.9 },
      obs: { fg: { title: 'index.js - Visual Studio Code', proc: 'Code' }, tops: [], metrics: { luma: 200, delta: 1 } },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq([r.looked, calls.look], [true, 1], 'ide 场景 + 已授权 ⇒ **照样看**（适配器无权拦）')
    if (r.scene.adapter === 'ide') ok('接管者是 ide 适配器（它负责把问题问得更好）')
    else bad('适配器没接管：' + JSON.stringify(r.scene))
  }
  // ⑪ 场景类型没被授权 ⇒ 不看（主人说了算的第二道闸）
  {
    const { calls, deps } = mkDeps({
      cfg: { petVisionScenes: 'video,game' },
      adapter: { id: 'web', kind: 'web', channel: 'vision', needs: { screen: 'event' }, match: () => 0.5 },
      obs: { fg: { title: '某个网页', proc: 'msedge' }, tops: [], metrics: { luma: 200, delta: 1 } },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.skipped, 'scene-not-authorized', '场景类型不在授权表 ⇒ 不看')
    eq(calls.look, 0, '一次视觉调用都没发')
  }
  // ⑫ 授权表里有这个场景 ⇒ 才看
  {
    const { calls, deps } = mkDeps({
      cfg: { petVisionScenes: 'video,game' },
      adapter: { id: 'game', kind: 'game', channel: 'vision', needs: { screen: 'event' }, match: () => 0.9 },
      obs: { fg: { title: '饥荒', proc: 'dontstarve_steam' }, tops: [], metrics: { luma: 60, delta: 3 } },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq([r.looked, calls.look], [true, 1], '授权表里有 game ⇒ 看了')
  }

  // ⑨ 场景会话记忆真的落盘了，而且**不存截图**
  {
    const files = []
    try {
      for (const f of (await import('node:fs')).readdirSync(join(TMP, 'sessions'))) files.push(f)
    } catch { /* 没有目录 */ }
    if (files.length > 0) {
      const line = readFileSync(join(TMP, 'sessions', files[0]), 'utf8').trim().split('\n')[0]
      const rec = JSON.parse(line)
      if (rec.summary && rec.confidence !== undefined) ok('场景会话记忆落盘了（含摘要与置信度）：' + files[0])
      else bad('场景记忆内容不对：' + line.slice(0, 100))
      if (!/base64|\.jpg|data:image/i.test(line)) ok('场景记忆里**没有截图**（只存结构化结果）')
      else bad('场景记忆里混进了图片数据 —— 隐私问题')
    } else bad('场景会话记忆没有落盘')
  }
}

/* ══════════════════════════════════════════════════════════════════════
   4. 接进产品：index.js 必须真的用上 perceiver
   ══════════════════════════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════════════════════
   5. 通用理解三件套（2026-10-30 方向纠正）：worth 门槛 / 人格心智 / 记忆连续
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n5. 通用理解三件套')
{
  // ① 模型说"不值得说" ⇒ 不开口（哪怕置信度高）——这是"定时器到点就说"的终结
  {
    const { calls, deps } = mkDeps({
      obs: { fg: { title: 'index.js - 记事本', proc: 'notepad' }, metrics: { luma: 220, delta: 1, darkRatio: 0.1 } },
      lookResult: { ok: true, summary: '画面没怎么变', confidence: 0.85, say: '还是那样', worth: 0.15, activity: '主人在看片', details: [], unsure: [], tokens: { totalTokens: 800 }, ms: 2000, at: Date.now() },
    })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    eq(r.looked, true, '看了')
    eq(calls.dm.length, 0, 'worth=0.15 ⇒ **不开口**（不是到点就嘴碎）')
    const rec = JSON.parse(readFileSync(join(TMP, 'decision.log'), 'utf8').trim().split('\n').pop())
    eq(rec.heldBack, 'not-worth', '日志记了"为什么不配开口"（not-worth）')
  }
  // ①b 视频/游戏不吃 worth 门槛：画面在放就值得有陪伴
  {
    const { calls, deps } = mkDeps({
      lookResult: { ok: true, summary: '视频还在放', confidence: 0.85, say: '这一幕我看进去了', worth: 0.15, activity: '主人在看视频', details: [], unsure: [], tokens: { totalTokens: 800 }, ms: 2000, at: Date.now() },
    })
    const p = P.createPerceiver(deps)
    await p.tick()
    eq(calls.dm.length, 1, '视频 worth=0.15 也能说（不再被 worth 卡）')
  }
  // ② 人格心智影响开口：ENTP 爱说，ISTJ 沉得住气（同一句话不同命运）
  {
    const look = { ok: true, summary: '有点小变化', confidence: 0.8, say: '换了个画面', worth: 0.45, activity: '在看片', details: [], unsure: [], tokens: { totalTokens: 700 }, ms: 2000, at: Date.now() }
    const genericObs = { fg: { title: 'index.js - 记事本', proc: 'notepad' }, metrics: { luma: 220, delta: 1, darkRatio: 0.1 } }
    const entp = mkDeps({ obs: genericObs, lookResult: look, personaMind: () => ({ chattiness: 0.85, focus: 'x' }) })
    const p1 = P.createPerceiver(entp.deps)
    await p1.tick()
    eq(entp.calls.dm.length, 1, 'ENTP（chattiness 0.85）：worth 0.45 ⇒ 说')
    const istj = mkDeps({ obs: genericObs, lookResult: look, personaMind: () => ({ chattiness: 0.35, focus: 'x' }) })
    const p2 = P.createPerceiver(istj.deps)
    await p2.tick()
    eq(istj.calls.dm.length, 0, 'ISTJ（chattiness 0.35）：同一句 ⇒ 不说（人格影响判断，不只是文本）')
  }
  // ③ 记忆连续性：第二次看同场景，问题里带着"你记得的事"
  {
    const { calls, deps } = mkDeps({ now: () => Date.now() })
    const p = P.createPerceiver(deps)
    await p.tick()
    deps.now = () => Date.now() + 200000
    await p.tick()
    const q2 = calls.questions[1] || ''
    if (q2.includes('你记得的事') && /之前看过 1 次|上次画面/.test(q2)) ok('第二次看带着【你记得的事】（不再把截图当孤立问答）')
    else bad('第二次看没有带记忆：' + q2.slice(0, 120))
    if (calls.recorded.length >= 2) ok(`两次观察都进了记忆（recorded ${calls.recorded.length} 条）`)
    else bad('观察没有进记忆')
  }
  // ④ 没指纹的窗口 ⇒ 记应用笔记（下次认识它）
  {
    const { deps } = mkDeps({
      obs: { fg: { title: '某没见过的工具', proc: 'newtool' }, tops: [], metrics: { luma: 100, delta: 1 } },
    })
    const p = P.createPerceiver(deps)
    await p.tick()
    const app = deps.memory.getApp('newtool', '某没见过的工具')
    if (app && app.what) ok('没见过的窗口看一次就记住了：' + String(app.what).slice(0, 30))
    else bad('应用学习没生效')
  }
  // ⑤ 长活动摘要：第 5 次观察触发压缩（模型压成连贯一句，不是拼三条）
  {
    const { calls, deps } = mkDeps({ now: () => Date.now() })
    const key = 'video|potplayer|咒怨 1080p - PotPlayer'
    for (let i = 0; i < 4; i++) deps.memory.recordLook(key, { summary: '第' + i + '眼', activity: '在看片', confidence: 0.8, appId: 'video.potplayer' })
    const p = P.createPerceiver(deps)
    await p.tick()   // 这是第 5 次 ⇒ 应该触发摘要压缩
    await new Promise((r2) => setTimeout(r2, 40))
    eq(calls.summarized.length, 1, '第 5 次观察 ⇒ 触发了一次摘要压缩')
    if (calls.summarized[0] && Array.isArray(calls.summarized[0].recent) && calls.summarized[0].recent.length >= 3) ok('压缩器拿到了之前的观察（不只是当前帧）')
    else bad('压缩器没拿到历史：' + JSON.stringify(calls.summarized[0]).slice(0, 100))
    const b = deps.memory.getSceneBrief(key)
    if (b && b.narrative === '主人在改桌宠插件，正在跑测试') ok('压出来的连贯摘要存回了记忆：' + b.narrative)
    else bad('摘要没存回去：' + JSON.stringify(b && b.narrative))
  }
  // ⑥ 跨应用活动线：切换窗口不断片
  {
    const { calls, deps } = mkDeps({ now: () => Date.now() })
    deps.memory.recordLook('video:potplayer:别的窗口', { summary: '在看片', activity: '看片', appId: 'video.potplayer' })
    deps.memory.recordLook('ide:vscode:刚才的代码', { summary: '在写代码', activity: '写代码', appId: 'ide.vscode' })
    const p = P.createPerceiver(deps)
    const r = await p.tick()
    const q = calls.questions[0] || ''
    if (q.includes('你刚去过的地方') && q.includes('ide.vscode')) ok('问题里带着【你刚去过的地方】（跨应用连续线索）')
    else bad('跨应用线索没进问题：' + q.slice(0, 100))
    eq(r.looked, true, '看了')
  }
  // ⑦ 人格影响观察重点（不只是文本）
  {
    const { calls, deps } = mkDeps({ personaMind: () => ({ chattiness: 0.5, focus: '异常、错误、风险、数字变化' }) })
    const p = P.createPerceiver(deps)
    await p.tick()
    const q = calls.questions[0] || ''
    if (q.includes('你这次特别注意') && q.includes('异常')) ok('人格的 focus 进了观察指令（ENTP 找吐槽点 / ISTJ 找异常）')
    else bad('人格 focus 没进问题：' + q.slice(0, 100))
  }
  // ⑧ A2：看屏节奏跟着“主人在不在用电脑”走
  {
    const mk = (idleMs, extra = {}) => {
      const d = mkDeps({ now: () => Date.now() })
      d.deps.activity = () => ({ ok: true, idleMs, ...extra })
      return P.createPerceiver(d.deps)
    }
    eq(mk(10_000).state().gapSec, 30, '活跃（<30s）⇒ 30 秒看一次')
    eq(mk(60_000).state().gapSec, 60, '轻度（30–120s）⇒ 60 秒看一次')
    eq(mk(300_000).state().gapSec, 180, '发呆（2–10min）⇒ 180 秒看一次')
    eq(mk(900_000).state().gapSec, -1, '离开（>10min 且没视频）⇒ 不跑（gap=-1）')
    eq(mk(900_000, { media: { playing: true } }).state().gapSec, 90, '视频在放 ⇒ 最多 90 秒（人不在了也算在看）')
    eq(mk(900_000, { player: { paused: false, duration: 3600 } }).state().gapSec, 90, '播放器在放 ⇒ 最多 90 秒')
    const away = await mk(900_000).tick()
    eq(away.skipped, 'away', '离开时连抓屏都不跑')
    let spawned = 0
    const d2 = mkDeps({ now: () => Date.now() })
    d2.deps.spawnImpl = () => { spawned++; return mkObsEmitter({ fg: { title: 'x', proc: 'y' }, metrics: { delta: 1 } }) }
    d2.deps.activity = () => ({ ok: true, idleMs: 10_000, app: 'potplayer', title: '咒怨 1080p' })
    const p2 = P.createPerceiver(d2.deps)
    const rf = await p2.tick({ fast: true })
    eq(spawned, 0, '窗口切换快路径：复用活动状态，不 spawn PowerShell')
    eq(rf.looked, true, '快路径照样能触发视觉（第一次见到场景）')
  }
}

console.log('\n4. 接线（别写好了模块没人用）')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  if (/createPerceiver\(/.test(idx)) ok('index.js 真的创建了 perceiver')
  else bad('index.js 没接 perceiver —— 模块是孤儿')
  if (/perceiver\.tick\(\)/.test(idx)) ok('有定时器在踢 tick（她自己会看）')
  else bad('没有定时器，perceiver 永远不会跑')
  if (/companion\.queueDm\(text, kind\)/.test(idx)) ok('她说的话走**已有**的弹幕出口（没有另起一套）')
  else bad('弹幕出口没接上')
  const perSrc = readFileSync(join(root, 'lib', 'pet-perceive.mjs'), 'utf8')
  if (/LOOK_GAP_SEC\s*=\s*120/.test(perSrc) && /SPIKE_DELTA\s*=\s*25/.test(perSrc)) ok('看片间隔与剧变阈值是模块常量（配置已精简，不再暴露旋钮）')
  else bad('这两个常量没在 pet-perceive.mjs 里定义')
  if (/\/pet\/perceive\/state/.test(idx) && /\/pet\/perceive\/tick/.test(idx)) ok('有状态与手动踢一拍的接口（验收/排障用）')
  else bad('没有接口，面板和验收都看不到')
}

try { rmSync(TMP, { recursive: true, force: true }) } catch { }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— "什么时候该开口"的判断没守住。'); process.exit(1) }
console.log('她的判断力（离线）全过 ✅')
process.exit(0)
