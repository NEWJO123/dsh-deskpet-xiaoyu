/**
 * pet-game-test.mjs —— 游戏专区离线测试
 * 覆盖：主题档案 / 预设（JSON/MD/TXT）/ 纠错 / 记忆卡 / 搜索缓存与兜底 / 游戏 hub 接线。
 * 不联网、不截屏、不调用真模型。
 */
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSubjectStore, briefFor, subjectIdOf } from '../lib/pet-subject.mjs'
import { parsePreset, parseJsonPreset, parseTextPreset, previewOf } from '../lib/pet-preset.mjs'
import { createWebSearch, parseBingResults, extractPublishedAt, filterRelevantSources } from '../lib/pet-websearch.mjs'
import { createGameHub } from '../lib/pet-game.mjs'
import { createSceneResolver } from '../lib/scene.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const temp = () => mkdtempSync(join(tmpdir(), 'deskpet-game-test-'))
const rm = (d) => { try { rmSync(d, { recursive: true, force: true }) } catch { } }

/* ── 1. 主题档案 + 纠错 + 记忆卡 ── */
console.log('\n【1】主题档案：游戏独立 / 来源标签 / 纠错真正落盘')
{
  const dir = temp()
  try {
    const s = createSubjectStore({ stateDir: dir })
    const c = s.create('game', { name: '测试游戏', aliases: ['测试'] })
    check(c.ok && c.created, '新建游戏档案')
    check(subjectIdOf('game', '测试游戏').startsWith('game-'), '游戏 id 可读且安全')
    const p = s.get('game', c.entry.id)
    check(p && p.name === '测试游戏', '档案读回')
    const f = s.upsertFact('game', p.id, { text: '红衣服的是队友', category: 'characters', source: 'user', status: 'confirmed' })
    check(f.ok && f.fact.status === 'confirmed', '用户确认知识写入 confirmed')
    const corr = s.correct('game', p.id, { factId: f.fact.id, wrong: '红衣服的是队友', right: '红衣服的是敌人', category: 'characters' })
    check(corr.ok && corr.fact.text === '红衣服的是敌人', '纠错写入新知识')
    const p2 = s.get('game', p.id)
    check(p2.facts.length === 2 && p2.facts[0].status === 'corrected', '旧知识标记 corrected')
    check(p2.corrections.length === 1 && p2.corrections[0].right === '红衣服的是敌人', '纠错历史保留')
    const brief = briefFor(p2, { query: '红衣服' })
    check(brief.includes('红衣服的是敌人') && brief.includes('用户纠错'), '记忆卡包含纠错后的正确内容')
    check(brief.indexOf('红衣服的是敌人') < brief.indexOf('红衣服的是队友') || brief.includes('原「红衣服的是队友」'), '记忆卡不把旧错误当确认事实')
    const id2 = s.create('game', { name: '另一款游戏' }).entry.id
    s.bindMatch('game', c.entry.id, { proc: 'Game.exe', title: '游戏窗口' })
    s.bindMatch('game', id2, { proc: 'Game.exe', title: '游戏窗口' })
    const found = s.find('game', { proc: 'Game.exe', title: '游戏窗口' }, { minScore: 3 })
    check(!found.match && found.ambiguous, '同进程两个档案 → 判为歧义，不自动加载')
    const json = s.exportProfile('game', c.entry.id)
    check(json && json.includes('红衣服的是敌人'), '导出包含知识')
    const bak = s.backupProfile('game', c.entry.id)
    check(bak.ok && existsSync(bak.file), '备份文件存在')
    const del = s.removeSubject('game', c.entry.id)
    check(del.ok && !s.get('game', c.entry.id), '删除档案（保留备份）')
  } finally { rm(dir) }
}

/* ── 2. 预设解析 ── */
console.log('\n【2】预设文件：JSON / MD / TXT')
{
  const j = parsePreset({
    filename: 'game.json',
    text: JSON.stringify({
      schema: 'deskpet-preset/v1', type: 'game', name: 'JSON 游戏', version: '2.0',
      aliases: ['J'], match: { procs: ['J.exe'], titles: ['JSON'] },
      sections: {
        characters: [{ name: '甲', role: '主角', notes: '介绍' }],
        items: [{ name: '木剑', notes: '初始武器' }],
      },
    }),
  })
  check(j.ok && j.format === 'json' && j.entries === 2, 'JSON 预设解析出 2 条')
  check(j.preset.version === '2.0' && j.preset.match.procs[0] === 'J.exe', 'JSON 版本和 match 保留')
  const md = parseTextPreset('## 角色\n- 甲：主角\n- 乙：NPC\n## 道具\n- 木剑：初始武器\n', 'x.md')
  check(md.ok && md.preset.sections.characters.length === 2 && md.preset.sections.items.length === 1, 'MD 按标题分节')
  const txt = parseTextPreset('这是一段游戏背景。\n\n- 玩家：你\n', 'x.txt')
  check(txt.ok && txt.preset.sections.overview, 'TXT 归入背景')
  const badJson = parseJsonPreset('{ broken', 'x.json')
  check(!badJson.ok && /JSON/.test(badJson.error), '坏 JSON 明确报错')
  const empty = parsePreset({ filename: 'x.txt', text: '' })
  check(!empty.ok, '空文件拒绝')
  check(previewOf(md.preset).entries === 3, '预览统计条数正确')
}

/* ── 3. 联网搜索：缓存 + Bing 网页兜底 ── */
console.log('\n【3】联网搜索：缓存 / 来源 / 无 API 时网页兜底')
{
  const dir = temp()
  try {
    const fakeSources = [{ url: 'https://example.com/a', title: 'A', snippet: 'snippet A' }]
    let calls = 0
    const web = {
      search: async () => { calls++; return { content: 'search content', sources: fakeSources, truncated: false } },
      fetch: async () => ({ url: 'x', statusCode: 200, body: { kind: 'html', content: '<html></html>' }, truncated: false }),
    }
    const ws = createWebSearch({ stateDir: dir, getWeb: () => web })
    const a = await ws.search({ query: '测试 攻略' })
    check(a.ok && a.sources.length === 1, '搜索返回来源')
    const b = await ws.search({ query: '测试 攻略' })
    check(b.ok && b.cached === true && calls === 1, '相同查询命中缓存，不重复请求')
    check(ws.available() === true, 'web 服务可用判定')

    const bingHtml = '<html><body><li class="b_algo"><h2><a href="https://example.com/b">兜底 攻略 B</a></h2><p>兜底攻略摘要</p></li></body></html>'
    const badWeb = {
      search: async () => { throw new Error('401 invalid api key') },
      fetch: async () => ({ url: 'bing', statusCode: 200, body: { kind: 'html', content: bingHtml }, truncated: false }),
    }
    const ws2 = createWebSearch({ stateDir: dir, getWeb: () => badWeb })
    const c = await ws2.search({ query: '兜底 攻略' })
    check(c.ok && c.sources[0].url === 'https://example.com/b', '搜索 API 失败时 Bing 网页兜底')
    check(parseBingResults(bingHtml).length === 1, 'Bing 结果解析')
    check(parseBingResults('<html><li class="b_no">没有与此相关的结果</li></html>').length === 0, '无结果页不许把侧栏当结果')
    check(filterRelevantSources([{ title: '不 简单', snippet: '汉字' }, { title: '黑神话悟空 幽魂 打法', snippet: '攻略' }], '黑神话悟空 幽魂').length === 1, '不相关搜索结果被过滤')
    check(filterRelevantSources([{ title: '不 简单', snippet: '汉字' }, { title: '不 字怎么读', snippet: '汉字' }], '不存在的游戏 xyzabc 攻略').length === 0, '不存在的游戏不会拿词典页冒充结果')
    check(extractPublishedAt('2026年7月1日 · 攻略正文') === '2026年7月1日', '搜索摘要日期识别')
    const noWeb = createWebSearch({ stateDir: dir, getWeb: () => null })
    const nw = await noWeb.search({ query: 'x' })
    check(!nw.ok && nw.code === 'no-web', '没有 web 服务时如实报错')
    const badUrl = await ws.fetchPage({ url: 'not-a-url' })
    check(!badUrl.ok && badUrl.code === 'bad-url', '坏网页地址明确拒绝')
    const page = await ws.fetchPage({ url: 'https://example.com/page' })
    // fake web.fetch 返回空 HTML，这里只验证调用路径不崩；正文抓取由真实测试覆盖
    check(page.ok === true || page.ok === false, '抓网页路径可调用')

    /* 2026-11-05 P2：HTTP 错误页不许当正文缓存；超时不能只靠 AbortSignal */
    const web404 = {
      search: async () => ({ content: '', sources: [], truncated: false }),
      fetch: async () => ({ url: 'https://example.com/missing', statusCode: 404, body: { kind: 'html', content: '<h1>not found</h1>' }, truncated: false }),
    }
    const ws404 = createWebSearch({ stateDir: dir, getWeb: () => web404 })
    const p404 = await ws404.fetchPage({ url: 'https://example.com/missing' })
    check(!p404.ok && p404.code === 'http-error' && p404.statusCode === 404, 'HTTP 404 明确报错，不把错误页当正文')
    const p404b = await ws404.fetchPage({ url: 'https://example.com/missing' })
    check(!p404b.ok && p404b.cached === undefined, 'HTTP 错误页不写缓存')

    const webSlow = {
      search: async () => ({ content: '', sources: [], truncated: false }),
      fetch: () => new Promise(() => { }),   // 永不返回，也完全不理会 AbortSignal
    }
    const wsSlow = createWebSearch({ stateDir: dir, getWeb: () => webSlow, timeoutMs: 50 })
    const t0 = Date.now()
    const slow = await wsSlow.fetchPage({ url: 'https://example.com/slow' })
    const elapsed = Date.now() - t0
    check(!slow.ok && slow.code === 'fetch-error' && elapsed < 1000, '超时不依赖对方理会 AbortSignal（' + elapsed + 'ms 返回）')
  } finally { rm(dir) }
}

/* ── 4. 游戏 hub：识别 / 实时 / 问答 / 预设 / 纠错 ── */
console.log('\n【4】游戏 hub：识别 / 游戏陪伴 / 攻略问答 / 档案')
{
  const sr = createSceneResolver()
  const sol = sr.resolve({ proc: 'ApplicationFrameHost', title: 'Solitaire & Casual Games' })
  check(sol.kind === 'game' && sol.appId === 'game.solitaire', '真实游戏指纹：纸牌识别为 game.solitaire')
  const unknown = sr.resolve({ proc: 'some-random-app', title: '随便一个窗口' })
  check(unknown.kind === 'other' || unknown.appId === 'unknown', '认不出就如实退回 other/unknown')
  const dir = temp()
  try {
    const fakeScene = { kind: 'game', label: '测试游戏', appId: 'game.test', title: '测试游戏 窗口', proc: 'Game.exe', confidence: 0.8, from: 'fingerprint' }
    let visionText = '一只红色史莱姆在左边'
    let visionSayLines = ['史莱姆来啦！']
    let visionIntensity = 0.7
    let visionWorth = null
    let visionState = null
    /* ⭐ 2026-11-16：意图可调 —— 自动攻略现在是「意图驱动」（combat 时 infp 只喊加油不搜攻略，
     *   卡关/探索/采集才搜）。测试要验证"卡关查攻略"这条链路，就得给可搜的意图。 */
    let visionIntent = { action: 'stuck', target: '史莱姆', goal: '打过它', horizon: 'short', confidence: 0.8, evidence: '连续撞墙' }
    let visionEvent = 'none'
    let seenPersona = ''
    let seenRoi = null
    let seenCalibrate = false
    const fakeVision = {
      look: async (opts) => {
        if (opts.calibrate) {
          seenCalibrate = true
          return {
            ok: true, summary: '测试游戏 HUD', confidence: 0.8, ms: 8, scene: 'game',
            hud: [
              { id: 'time', label: '右上角时钟', box: [0.8, 0.02, 0.18, 0.15], confidence: 0.9, evidence: '右上角钟盘' },
              { id: 'health', label: '血量', box: [0.02, 0.82, 0.2, 0.16], confidence: 0.8, evidence: '左下血条' },
            ],
          }
        }
        seenPersona = String(opts.personaBrief || '')
        seenRoi = opts.roi || null
        return {
          ok: true, summary: visionText, details: ['史莱姆'], unsure: ['血量看不清'],
          confidence: 0.72, ms: 12, scene: opts.sceneKind,
          say: visionSayLines[0] || '', say_lines: visionSayLines.slice(),
          intensity: visionIntensity, mood: 'excited', event: visionEvent,
          worth: visionWorth,
          state: visionState,
          player_intent: visionIntent,
        }
      },
    }
    let seenPrompt = '', seenSystem = ''
    const spoken = [], queued = []
    const fakeAsk = async ({ text, system }) => {
      seenPrompt = text; seenSystem = String(system || '')
      /* 自动攻略的 prompt 带【当前画面】；故意给一条 50 字长句，
         回归「不能按 42 字硬切、要折行完整显示」。 */
      if (/【问题】结合当前画面/.test(text)) {
        return { say: '史莱姆在左边，先绕到它背后再打，别正面硬拼；它冲撞前会闪红光，看到就后退两步 [网络1]' }
      }
      return { say: '先打史莱姆，注意它的冲撞 [网络1]' }
    }
    const fakeWeb = {
      search: async ({ query }) => ({ content: '攻略摘要', sources: [{ url: 'https://example.com/guide', title: '攻略页', snippet: '先打史莱姆' }], truncated: false }),
      fetch: async () => ({ url: '', statusCode: 200, body: { kind: 'html', content: '' }, truncated: false }),
    }
    let fakeObsFg = { proc: 'Game.exe', title: '测试游戏 窗口' }
    let launchBurstActive = false
    const cleared = []
    const hub = createGameHub({
      stateDir: dir,
      cfg: () => ({ petGameLookGapSec: 5, petVisionOn: true, petVisionScenes: '*' }),
      perceiver: { observe: async () => ({ fg: fakeObsFg, metrics: null, tops: [] }) },
      sceneResolver: {
        resolve: (fg) => /Game\.exe/i.test(String(fg && fg.proc))
          ? fakeScene
          : { kind: 'other', label: '其他', appId: 'unknown', confidence: 0.3, title: String(fg?.title || ''), proc: String(fg?.proc || '') },
      },
      adapters: {
        pick: () => ({
          adapter: {
            question: () => '请描述画面',
            brief: () => '游戏画面',
            roi: () => ({ x: 0.78, y: 0.01, w: 0.21, h: 0.17, label: '右上角时钟' }),
          },
        }),
      },
      vision: fakeVision,
      /* 状态桥的常驻读屏进程：测试里用假实现，不起真 PowerShell */
      screenBridge: {
        start: () => ({ ok: true }),
        stop: () => {},
        state: () => ({ status: 'idle', active: false, ageMs: null, intervalMs: 900, latest: null }),
        isRunning: () => false,
      },
      /* 游戏字幕必须接当前人格（主人 2026-11-01 明确要求） */
      persona: () => ({ id: 'infp', name: 'INFP · 治愈小鱼', desc: '温柔安静', chat_style: '柔软、关心人、句尾带～' }),
      getWeb: () => fakeWeb,
      getLlm: () => ({}),
      routeOf: () => ({ provider: 'fake', model: 'fake' }),
      askModel: fakeAsk,
      /* 游戏陪伴的双出口（同一条文本）：语音/气泡 + 弹幕队列 */
      say: (t) => spoken.push(String(t)),
      queueDm: (t, k, meta) => queued.push({ text: String(t), kind: k, meta: meta || null }),
      clearDanmaku: (why) => cleared.push(String(why || '')),
      isLaunchBurstActive: () => launchBurstActive,
    })
    const st0 = await hub.state()
    check(st0.ok && st0.scene && st0.scene.kind === 'game', '读到游戏场景')
    /* 启动弹幕演出期间，画面里是她的字，不是游戏内容：先不看/不说。 */
    launchBurstActive = true
    const lb = await hub.understandNow()
    check(lb && lb.code === 'launch-burst', '启动弹幕演出期间不抢游戏画面')
    launchBurstActive = false
    check(st0.observation && st0.observation.ok && st0.observation.schemaVersion === 1, '状态接口带通用 GameObservation')
    check(st0.outputs && st0.outputs.danmakuMode === 'off' && st0.outputs.voice === false, '面板能读出两个出口状态（弹幕/语音）')
    check(st0.settings && st0.settings.lookGapSec === 5, '面板能读出看画面间隔（默认5秒）')
    check(st0.guide && st0.guide.on === true && st0.guide.gapSec === 20, '自动攻略默认开（独立于游戏陪伴）')
    check(st0.settings && st0.settings.chatter === true && st0.bubble === false, '字幕吐槽默认开、气泡/语音默认关')
    const id0 = await hub.identify({ forceVision: false })
    check(!id0.ok && id0.code === 'unknown', '未确认游戏不自动猜名')
    const created = await hub.create({ name: '测试游戏' })
    check(created.ok && created.current && created.current.name === '测试游戏', '创建并选中游戏档案')
    /* ⭐ 一键准备：自动标定 HUD、存卡、状态接口带回 */
    const prep = await hub.prepare(created.current.id)
    check(prep.ok && prep.bridge && prep.bridge.status === 'ready', '状态桥：自动标定成功并存桥')
    check(seenCalibrate, '状态桥真的调用了标定视觉')
    check(Array.isArray(prep.bridge.fields) && prep.bridge.fields.includes('time'), '状态桥记录能读的字段（time）')
    const stPrep = await hub.state()
    check(stPrep.bridges && stPrep.bridges[created.current.id] && stPrep.bridges[created.current.id].status === 'ready', '状态接口带回状态桥')
    const stSubject = (stPrep.subjects || []).find((s) => s.id === created.current.id)
    check(stSubject && stSubject.bridge && stSubject.bridge.status === 'ready', '游戏列表里也带状态桥')

    /* 主人在面板里点准备（游戏在后台）⇒ 排队；切回游戏后 tick 自动完成 */
    fakeObsFg = { proc: 'DeepSeek Harness', title: '面板' }
    const q = await hub.prepare(created.current.id)
    check(q.ok && q.queued && q.bridge.status === 'ready', '游戏在后台时先用预设桥，排队细化')
    fakeObsFg = { proc: 'Game.exe', title: '测试游戏 窗口' }
    await hub.refreshScene({ force: true })
    const tr = await hub.tick()
    check(tr && tr.started === 'prepare', '切回游戏后 tick 自动开始准备状态桥')
    for (let i = 0; i < 100 && (await hub.state()).prepare.busy; i++) await new Promise((r) => setTimeout(r, 5))
    const stAfterQueue = await hub.state()
    check(stAfterQueue.bridges[created.current.id].status === 'ready', '排队准备自动完成并回到 ready')
    /* 这一组先测游戏陪伴；自动攻略另起一段测，避免两条线互相加弹幕。
     * 游戏碎碎念默认关，这里显式打开才能验证旧的“同一条文本双出口”。 */
    await hub.setGuide(false)
    await hub.setChatter(true)
    await hub.setBubble(true)
    const off = await hub.understandNow()
    check(!off.ok && off.code === 'live-off', '游戏陪伴/自动攻略都关时拒绝看画面')
    await hub.setLive(true)
    /* setLive 会异步发第一眼；等它结束再手动看第二眼，避免把“busy”当失败 */
    for (let i = 0; i < 100 && (await hub.state()).live.busy; i++) await new Promise((r) => setTimeout(r, 5))
    const on = await hub.understandNow()
    check(on.ok && /史莱姆/.test(on.summary), '打开后能理解画面')
    check(seenRoi && seenRoi.label === '右上角时钟', '准备后的时间 ROI 真的传给了视觉层')
    check(seenRoi && Number(seenRoi.x) === 0.78, '已知游戏预设 time 区域优先（比模型框稳）')
    check(spoken.length === 1 && /史莱姆/.test(spoken[0]), '游戏陪伴：同一条文本送语音/气泡出口')
    check(queued.length === 1 && queued[0].kind === 'game' && /史莱姆/.test(queued[0].text), '游戏陪伴：同一条文本送弹幕队列')
    check(/INFP/.test(seenPersona), '游戏字幕 prompt 带上当前人格（INFP）')
    /* 高能时一次给 3 句，并且 meta.energy 跟着下发 */
    visionSayLines = ['史莱姆冲过来了！', '快躲开！', '左边左边！']
    visionIntensity = 0.9
    await hub.understandNow()
    /* ⭐ 2026-11-15 V2：弹幕水库按阅读节奏放（normal 1.2s/条），高能 3 句要等它放完。 */
    await new Promise((r) => setTimeout(r, 2800))
    const gameLines = queued.filter((x) => x.kind === 'game')
    check(gameLines.length >= 4, '高能时多句吐槽一次进弹幕队列')
    check(gameLines.slice(-3).every((x) => x.meta && x.meta.energy === 0.9), '情绪强度随弹幕 meta 下发')

    /* ⭐ 2026-11-03：模型没填 worth（null）不能当成 worth=0。
       真实视觉结果里 worth 经常是 null，旧逻辑把它吞成 0，低强度画面就永远没有弹幕。 */
    visionSayLines = ['主人还在挑存档呀，慢慢选不急哦～']
    visionIntensity = 0.1
    visionWorth = null
    const beforeLow = queued.length
    await hub.understandNow()
    check(queued.length > beforeLow, 'worth 缺失（null）时低强度也要能发弹幕（不能把未知当 0）')

    /* ⭐ 通用状态底座：白天 + 模型写“天快黑了” ⇒ 弹幕和 summary 都要被时间闸拦掉 */
    visionText = '天快黑了，小人站在草地上'
    visionSayLines = ['天快黑了，快去砍树']
    visionIntensity = 0.5
    visionState = {
      time: { phase: 'day', evidence: '第二张图右上角钟盘指针在黄色段', confidence: 0.86 },
      danger: { level: 'none', evidence: '没有怪', confidence: 0.7 },
      vitals: { health: 'high', hunger: 'medium', sanity: 'high', evidence: '图标', confidence: 0.5 },
    }
    const beforeDay = queued.length
    await hub.understandNow()
    const dayLines = queued.slice(beforeDay).filter((x) => x.kind === 'game')
    check(!dayLines.some((x) => /天快黑|天黑|黄昏|夜晚/.test(x.text)), '白天时“天快黑了”弹幕被时间闸拦掉')
    const stDay = await hub.state()
    check(stDay.live.state && stDay.live.state.time.phase === 'day', '状态底座把 time.phase 带回面板')
    check(stDay.observation && stDay.observation.fields.time_phase && stDay.observation.fields.time_phase.value === 'day', 'GameObservation 把 time.phase 放进统一字段')
    check(Array.isArray(stDay.events), '状态接口带通用事件列表（没有事件时为空数组）')
    /* ⭐ P0：她开始记"主人在干什么"（只记录，不改行为）。 */
    const style = hub.playstyle.snapshot(created.current.id)
    check(style && style.frames >= 1, '打法画像开始记录帧数')
    check(stDay.playstyle && stDay.playstyle.current && stDay.playstyle.current.frames >= 1, '状态接口带打法画像')
    check(typeof style.brief === 'string' && style.brief.length > 0, '画像有一句人话摘要')
    /* ⭐ P1：同一个话题刚说过 ⇒ 她先安静（这是"学会什么时候闭嘴"）。 */
    const freshTopic = '测试专用话题甲乙丙'
    const topicGate = hub.playstyle.shouldSpeak({ gameId: created.current.id, topic: freshTopic, category: 'chatter', worth: 0.9 })
    check(topicGate.speak === true, '没说过的话题照说')
    hub.playstyle.markSpoke({ gameId: created.current.id, topic: freshTopic, category: 'chatter' })
    const topicGate2 = hub.playstyle.shouldSpeak({ gameId: created.current.id, topic: freshTopic, category: 'chatter', worth: 0.9 })
    check(topicGate2.speak === false && topicGate2.reason === 'topic-cooldown', '刚说过的同一个话题 ⇒ 她先安静')
    check(!/天快黑/.test(String(stDay.live.last && stDay.live.last.summary || '')), 'summary 不把“天快黑了”当事实')

    /* 证据为空时，即使模型说 phase=day，也不能算确认 */
    visionState = { time: { phase: 'day', evidence: '', confidence: 0.9 } }
    const beforeNoEvidence = queued.length
    await hub.understandNow()
    check(!queued.slice(beforeNoEvidence).some((x) => x.kind === 'game' && /天快黑|天黑|黄昏|夜晚/.test(x.text)), '没有时钟证据的 phase 不生效')

    /* ⭐ unknown 时：自动攻略 prompt 必须明确写“时间看不清”，且不能出现“天快黑了” */
    visionText = '天快黑了，小人站在草地上'
    visionSayLines = ['天快黑了']
    visionState = { time: { phase: 'unknown', evidence: '', confidence: 0 } }
    hub._S.lastGuideAt = 0
    hub._S.lastGuideKey = ''
    await hub.setGuide(true)
    await hub.understandNow()
    await new Promise((r) => setTimeout(r, 80))
    const promptView = String(seenPrompt || '').split('【当前画面】')[1]?.split('【时间】')[0] || ''
    check(/【时间】看不清/.test(seenPrompt), '未确认时间时攻略 prompt 明确写“时间看不清”')
    check(!/天快黑了/.test(promptView), '未确认时间时“天快黑了”不会进当前画面 prompt')
    await hub.setGuide(false)

    /* ⭐ 主人一句话纠错：视觉仍说 unknown 时，10 分钟内以主人说的为准 */
    const ov = hub.correctFromChat('现在是白天')
    check(ov && ov.ok && ov.stateOverride && ov.stateOverride.phase === 'day', '主人一句话纠正当前时间（白天）')
    visionText = '天快黑了，小人站在草地上'
    visionSayLines = ['天快黑了']
    visionState = { time: { phase: 'unknown', evidence: '', confidence: 0 } }
    const beforeOverride = queued.length
    await hub.understandNow()
    const stOv = await hub.state()
    check(stOv.live.state && stOv.live.state.time.phase === 'day', '主人纠正优先于视觉 unknown')
    check(String(stOv.live.state.time.evidence || '').includes('主人'), '纠正状态带“主人说的”证据')
    check(!queued.slice(beforeOverride).some((x) => x.kind === 'game' && /天快黑|天黑|黄昏|夜晚/.test(x.text)), '主人纠正后不再发错误时间弹幕')
    hub._S.stateOverride = null
    const prof1 = hub.profileOf(created.current.id)
    check(prof1.observations.length >= 1, '画面观察写入档案')
    visionText = '遇到一只没见过的怪物'
    await hub.understandNow()
    await new Promise((r) => setTimeout(r, 60))
    check(hub.profileOf(created.current.id).searchHistory.some((x) => /没见过的怪物/.test(x.query)), '画面出现未知怪物时主动搜索')
    const histBefore = hub.profileOf(created.current.id).searchHistory.length
    await hub.understandNow()
    await new Promise((r) => setTimeout(r, 60))
    check(hub.profileOf(created.current.id).searchHistory.length === histBefore, '短时间内不会重复自动搜索（3 分钟闸）')
    const ask = await hub.ask({ question: '史莱姆怎么打？', useSearch: true })
    check(ask.ok && /先打史莱姆/.test(ask.answer), '攻略问答返回模型答案')
    check(ask.usedSearch && ask.sources.length >= 1, '攻略问答带联网来源')
    check(seenPrompt.includes('游戏档案') && seenPrompt.includes('https://example.com/guide'), '提示词包含档案和来源链接')
    check(/冲突/.test(seenSystem) && /用户确认/.test(seenSystem), '提示词要求处理来源冲突并区分来源')
    check(hub.profileOf(created.current.id).guides.length >= 1, '攻略历史落盘')
    /* 自动攻略：只开攻略线（吐槽关）也要自动搜、自动发 */
    await hub.setLive(false)
    await hub.setGuide(true)
    for (let i = 0; i < 200; i++) {
      const sg = await hub.state()
      if (!sg.live.busy && !sg.guide.busy) break
      await new Promise((r) => setTimeout(r, 5))
    }
    const stg = await hub.state()
    check(stg.guide.on && stg.guide.last && /史莱姆/.test(stg.guide.last.say), '自动攻略：识别后自动联网搜索并生成攻略')
    check(queued.some((x) => x.kind === 'gameGuide' && /史莱姆/.test(x.text)), '自动攻略：攻略走独立 gameGuide 弹幕出口')
    /* 🔴 2026-11-17：长攻略不能再被 42 字硬切；应有折行且标签完整。 */
    const guideDm = queued.filter((x) => x.kind === 'gameGuide' && /史莱姆/.test(x.text)).pop()
    check(Boolean(guideDm && guideDm.text.includes('\n')), '自动攻略：长句折行（不再半句）')
    check(Boolean(guideDm && guideDm.text.endsWith('【联网搜索】')), '自动攻略：折行后【联网搜索】标签完整')
    check(Boolean(guideDm && !/先熟悉一【联网搜索】/.test(guideDm.text)), '自动攻略：不会出现半句+标签的断尾')
    const remembered = hub.remember({ text: '史莱姆怕火', category: 'monsters', source: 'web' })
    check(remembered.ok && hub.profileOf(created.current.id).facts.some((f) => f.text === '史莱姆怕火' && f.source === 'web'), '攻略可手动记入档案且标为网络资料')
    const corr = hub.store.correct('game', created.current.id, { wrong: '史莱姆是蓝色', right: '史莱姆是红色', category: 'monsters' })
    check(corr.ok && hub.profileOf(created.current.id).facts.some((f) => f.text === '史莱姆是红色'), '纠错更新到档案')
    const chatCorr = hub.correctFromChat('不对，史莱姆是紫色')
    check(chatCorr && chatCorr.ok && hub.profileOf(created.current.id).facts.some((f) => f.text === '史莱姆是紫色'), '聊天纠错也真正写档案')
    const pv = await hub.previewPreset({ filename: 'x.md', text: '## 机制\n- 史莱姆会冲撞\n' })
    check(pv.ok && pv.entries === 1, '预设预览可用')
    const imp = await hub.importPreset({ id: created.current.id, filename: 'x.md', text: '## 机制\n- 史莱姆会冲撞\n' })
    check(imp.ok && imp.preset.sections.mechanics.length === 1, '预设导入档案')
    check(hub.exportProfile(created.current.id).includes('史莱姆'), '档案导出可用')
    check(hub.backupProfile(created.current.id).ok, '档案备份可用')
    const wrongDel = hub.deleteSubject(created.current.id, '')
    check(!wrongDel.ok, '删除需要 DELETE 确认')
    /* ⭐ 2026-11-15：退出游戏（游戏窗口从可见窗口里消失）要清旧游戏弹幕队列。 */
    fakeObsFg = { proc: 'DeepSeek Harness', title: '面板' }
    await hub.refreshScene({ force: true })
    check(cleared.includes('game-leave'), '退出游戏时清掉未播的游戏弹幕（不再飘旧台词）')
  } finally { rm(dir) }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
