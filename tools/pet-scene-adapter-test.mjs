/**
 * tools/pet-scene-adapter-test.mjs —— L1 场景身份 / L2 适配器契约 / L5 出口仲裁
 * ============================================================================
 *
 * ## 这三层合起来回答一个问题
 *   「新增一种场景，能不能只加一个文件、不动核心？」
 *   能 —— 但前提是这三层的契约都钉死，否则"扩展"会退化成改核心。
 *
 * ## 这个测试守的四件事
 *   ① **场景身份要具体**：不能只知道"是个视频"，要认得 PotPlayer / B站 / 饥荒
 *   ② **适配器必须声明数据通道**（mod/hud/vision/none）—— 这是"不许把猜的
 *      说成读到的"的工程化回答
 *   ③ **适配器没有否决权**（2026-10-30 方向纠正）：主人授权的场景，
 *      任何适配器都拦不住 —— 它只能把问题问得更好；隐私在提示词层保护
 *   ④ **出口仲裁**：静默时只有危险能过；语音忙时低优先级降级成弹幕不打断
 *
 * 全部离线。用法：node tools/pet-scene-adapter-test.mjs
 */
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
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

const S = await import(pathToFileURL(join(root, 'lib', 'scene.mjs')).href)
const A = await import(pathToFileURL(join(root, 'lib', 'adapter.mjs')).href)
const O = await import(pathToFileURL(join(root, 'lib', 'outlet.mjs')).href)

console.log('三层地基：场景身份 / 适配器 / 出口仲裁\n')

/* ══════════════════════════════════════════════════════════════════════
   1. L1 场景身份
   ══════════════════════════════════════════════════════════════════════ */
console.log('1. L1 场景身份（不只是"是个视频"，要认得是什么）')
{
  const r = S.createSceneResolver({})

  const v = r.resolve({ proc: 'PotPlayerMini64', title: '咒怨 1080p.mkv' })
  eq([v.kind, v.appId], ['video', 'video.potplayer'], 'PotPlayer ⇒ 认成"本地视频"这个具体身份')
  eq(v.genreHint, 'horror', '标题带"咒怨" ⇒ 标了恐怖线索（genreHint）')
  if (String(v.evidence).includes('video.potplayer')) ok('给了依据（命中哪条指纹）：' + v.evidence.slice(0, 50))
  else bad('没有依据，事后没法解释为什么这么判')

  const g = r.resolve({ proc: 'dontstarve_steam.exe', title: "Don't Starve" })
  eq([g.kind, g.appId], ['game', 'game.donotstarve'], '饥荒 ⇒ 认成 game.donotstarve（不是笼统的 game）')
  eq(g.from, 'fingerprint', '来自指纹库（不是旧的 7 类正则）')

  const b = r.resolve({ proc: 'chrome', title: '哔哩哔哩 (゜-゜)つロ 干杯~' })
  eq([b.kind, b.appId], ['video', 'video.bilibili'], 'B站网页 ⇒ video.bilibili（比"浏览器"更具体）')

  /* 实测 2026-11-05：B站页面标题可能是「视频名_演示 - 个人 - Microsoft Edge」，
   * 不含站名；标题指纹会漏成 web。地址栏是同一时刻读到的，应该兜住。 */
  const bu = r.resolve({
    proc: 'msedge',
    title: '彻底瘫坐！GPT Astra6.2灰测模型完美复刻马车！_演示 - 个人 - Microsoft Edge',
    url: 'https://www.bilibili.com/video/BV1vUxX66E3f/?t=30&vd_source=abc',
  })
  eq([bu.kind, bu.appId, bu.from], ['video', 'video.bilibili', 'url'], '标题不含站名时 ⇒ 地址栏兜底认成 B站视频')
  const ss = r.resolve({
    proc: 'msedge',
    title: '凡人修仙传-国创-高清独家在线观看-bilibili-哔哩哔哩',
    url: 'https://www.bilibili.com/bangumi/play/ss28747?spm_id_from=333.337.0.0',
  })
  eq([ss.kind, ss.appId, ss.from], ['video', 'video.bilibili', 'url'], 'B站 ss 季页面 ⇒ 依然认成 video.bilibili（电影链路不能再说不是视频）')
  eq(
    r.resolve({ proc: 'msedge', title: '随便一个网页', url: 'https://www.bilibili.com/' }).kind,
    'web',
    'B站首页不算播放页 ⇒ 不误判成正在看视频',
  )

  const c = r.resolve({ proc: 'Code.exe', title: 'index.js - Visual Studio Code' })
  eq([c.kind, c.appId], ['ide', 'ide.vscode'], 'VS Code ⇒ ide.vscode')

  const reading = r.resolve({ proc: 'msedge', title: '第12章 风起 - 起点中文网' })
  eq([reading.kind, reading.appId], ['reading', 'reading.qidian'], '起点小说 ⇒ reading.reading.qidian（不是 web）')
  eq(reading.activity, '在看起点小说', '阅读场景带“主人在看小说”的 activity')

  const w = r.resolve({ proc: 'WeChat.exe', title: '微信' })
  eq(w.kind, 'chat', '微信 ⇒ chat（私密场景，后面适配器会拒绝看）')

  const steam = r.resolve({ proc: 'steamwebhelper', title: 'Steam' })
  eq(steam.kind, 'other', 'Steam 商店不是游戏窗口（否则游戏陪伴会去抓商店白屏）')

  const u = r.resolve({ proc: 'someapp', title: '一个完全没见过的窗口' })
  eq([u.kind, u.appId, u.from], ['other', 'unknown', 'legacy'], '认不出 ⇒ other/unknown，如实标 legacy，不瞎猜')
  if (u.confidence <= 0.75) ok('认不出时置信度很低（' + u.confidence + '），不会装确定')
  else bad('认不出还给了高置信度：' + u.confidence)

  /* 置信度封顶（跟 classifyScene 同一个上限，不许另立一套） */
  const all = [v, g, b, c, w, u]
  const maxConf = Math.max(...all.map((x) => x.confidence))
  if (maxConf <= 0.75 + 1e-9) ok('所有场景置信度 ≤ 0.75（跟 classifyScene 同一个上限）')
  else bad('有场景置信度超过 0.75：' + maxConf)

  /* 场景键：同一部片必须稳定（否则跨会话记不住"上次看到哪"） */
  const k1 = S.sceneKeyOf(r.resolve({ proc: 'PotPlayerMini64', title: '咒怨 1080p.mkv' }))
  const k2 = S.sceneKeyOf(r.resolve({ proc: 'potplayermini64', title: '咒怨 1080p.mkv' }))
  eq(k1, k2, '同一部片、进程名大小写不同 ⇒ 场景键一致（记忆才接得上）')

  /* 外部指纹库：追加/覆盖，不用改代码 */
  const TMP = mkdtempSync(join(tmpdir(), 'deskpet-scene-'))
  const f = join(TMP, 'apps.json')
  writeFileSync(f, JSON.stringify([
    { id: 'game.mygame', kind: 'game', label: '我的游戏', proc: '^mygame\\.exe$', confidence: 0.75 },
    { id: 'video.potplayer', kind: 'video', label: '本地视频（改过）', proc: '^potplayer(mini)?64?$', confidence: 0.74 },
  ]), 'utf8')
  const r2 = S.createSceneResolver({ appsFile: f })
  eq(r2.resolve({ proc: 'mygame.exe', title: 'x' }).appId, 'game.mygame', '外部指纹库能加新场景（只加 json，不改代码）')
  eq(r2.resolve({ proc: 'PotPlayerMini64', title: 'a' }).label, '本地视频（改过）', '外部指纹库能覆盖内置那条（同 id）')
  if (r2.count() > r.count()) ok(`指纹库从 ${r.count()} 条扩到 ${r2.count()} 条`)
  else bad('外部指纹库没有生效')
  rmSync(TMP, { recursive: true, force: true })
}

/* ══════════════════════════════════════════════════════════════════════
   2. L2 适配器契约
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n2. L2 适配器契约')
{
  /* 校验：缺东西的要被拒 */
  eq(A.validateAdapter(null).ok, false, '空适配器被拒')
  eq(A.validateAdapter({ id: 'x', kind: 'video', match: () => 1 }).ok, false, '缺 channel 被拒（通道必须显式声明）')
  eq(A.validateAdapter({ id: 'x', kind: 'video', match: () => 1, channel: 'guess' }).ok, false, '非法 channel 被拒')
  eq(A.validateAdapter({ id: 'x', kind: 'video', channel: 'vision' }).ok, false, '缺 match() 被拒')
  eq(A.validateAdapter({ id: 'x', kind: 'video', match: () => 1, channel: 'vision' }).ok, true, '合格适配器通过')

  /* 挑一个：分最高的赢；同分按 id 字典序（可预测） */
  const mk = (id, score) => ({ id, kind: 'k', channel: 'vision', match: () => score })
  const picked = A.pickAdapter([mk('a', 0.3), mk('b', 0.9), mk('c', 0.5)], { kind: 'k' })
  eq(picked.adapter.id, 'b', 'match 分最高的接管')
  eq(A.pickAdapter([mk('a', 0)], { kind: 'k' }), null, '全都 0 分 ⇒ 不接管（不硬塞）')

  /* 真目录加载：adapters/*.mjs 全部必须合格 */
  const reg = A.createAdapterRegistry({ dir: join(root, 'adapters'), log: () => {} })
  const res = await reg.load()
  if (res.loaded >= 6) ok(`adapters/ 里加载了 ${res.loaded} 个适配器`)
  else bad(`只加载了 ${res.loaded} 个适配器`)
  eq(res.broken, 0, '没有坏适配器（坏一个不拖垮全部，但这里应该一个都没有）')

  /* 🔴 2026-10-30 方向纠正后的最重要断言：**适配器没有否决权**。
   *  旧版 ide/doc/chat/meet 用 needs.screen='never' 硬拦 ⇒ 那些软件永远瞎。
   *  现在：适配器只能"问得更好"，看/不看只由主人的授权表决定。 */
  const list = reg.list()
  const byId = {}
  for (const a of list) byId[a.id] = a
  for (const id of ['ide', 'doc', 'quiet']) {
    const a = byId[id]
    if (!a) { bad(`缺 ${id} 适配器`); continue }
    if (!a.needs || a.needs.screen !== 'never') ok(`${id} 适配器**没有**否决权（不再拦主人授权的场景）`)
    else bad(`${id} 适配器还想拦 —— 适配器无权阻止通用理解`)
    if (a.channel === 'vision') ok(`${id} 的数据通道是 vision（看，但提示词保护隐私）`)
    else bad(`${id} 的通道不对：${a.channel}`)
  }
  /* 该看的场景照旧 */
  for (const id of ['video', 'game', 'reading', 'unknown']) {
    const a = byId[id]
    if (!a) { bad(`缺 ${id} 适配器`); continue }
    eq(a.channel, 'vision', `${id} 的数据通道是 vision（模型看图，不是读到的）`)
  }
  /* 棋盘走已有识别（board-scan.ps1），不需要视觉 —— 这是"增强"不是"拦截" */
  eq(byId.board.channel, 'hud', 'board 的数据通道是 hud（读屏幕上的确定信息）')

  /* 看不看只由授权表决定；适配器只是把问题问得更好 */
  eq(reg.pick({ kind: 'other', from: 'legacy' }).adapter.id, 'unknown', '认不出来的窗口 ⇒ unknown 适配器')
  eq(reg.pick({ kind: 'chat', from: 'fingerprint' }).adapter.id, 'quiet', '微信 ⇒ quiet 适配器（看，但只说状态不复述内容）')
  eq(reg.pick({ kind: 'meet', from: 'fingerprint' }).adapter.id, 'quiet', '会议 ⇒ quiet 适配器（同上）')

  /* 每个 kind 都要有人接管（否则新场景会掉进真空） */
  const kinds = ['video', 'game', 'board', 'ide', 'doc', 'web', 'reading', 'chat', 'meet', 'other']
  const missing = kinds.filter((k) => !reg.pick({ kind: k, from: 'fingerprint' }))
  eq(missing, [], '九种场景 kind 全部有适配器接管（没有真空）')
}

/* ══════════════════════════════════════════════════════════════════════
   3. L5 出口仲裁
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n3. L5 出口仲裁（她用什么方式说话）')
{
  /* 静默：只有危险能过 */
  eq(O.arbitrate({ priority: 'comment', channel: 'auto', quiet: true, danmakuOn: true }).deliver, false, '静默时评论 ⇒ 不说')
  eq(O.arbitrate({ priority: 'chatter', channel: 'auto', quiet: true, danmakuOn: true }).reason, 'quiet', '被拦的原因记作 quiet')
  eq(O.arbitrate({ priority: 'danger', channel: 'voice', quiet: true, danmakuOn: true }).deliver, true, '静默时**危险警告**照样能过（唯一例外）')

  /* 语音忙：低优先级降级成弹幕，不打断 */
  const dg = O.arbitrate({ priority: 'comment', channel: 'voice', voiceBusy: true, danmakuOn: true })
  eq([dg.deliver, dg.channel], [true, 'danmaku'], '语音在播 + 想说语音 ⇒ 降级成弹幕（不打断也不丢话）')
  eq(O.arbitrate({ priority: 'comment', channel: 'voice', voiceBusy: true, danmakuOn: false }).deliver, false, '语音忙且弹幕关 ⇒ 只能丢掉')
  const intr = O.arbitrate({ priority: 'danger', channel: 'voice', voiceBusy: true, danmakuOn: true })
  eq([intr.deliver, intr.channel, intr.reason], [true, 'voice', 'interrupt'], '危险警告可以打断正在播的语音')

  /* auto：弹幕开着走弹幕，关着走气泡 */
  eq(O.arbitrate({ priority: 'comment', channel: 'auto', danmakuOn: true }).channel, 'danmaku', '弹幕开着 ⇒ 走弹幕')
  eq(O.arbitrate({ priority: 'comment', channel: 'auto', danmakuOn: false }).channel, 'bubble', '弹幕关着 ⇒ 走气泡（不丢话）')

  /* ⭐⭐ 2026-11-11 主人：「开弹幕的时候，她头上有气泡，屏幕上也得要有弹幕」 */
  {
    const b = O.arbitrate({ priority: 'comment', channel: 'both', danmakuOn: true })
    eq([b.deliver, b.channel, b.mirror], [true, 'bubble', 'danmaku'], 'both ⇒ 气泡为主 + 弹幕加映')
    const b2 = O.arbitrate({ priority: 'comment', channel: 'both', danmakuOn: false })
    eq([b2.deliver, b2.channel, b2.mirror], [true, 'bubble', undefined], 'both 且弹幕关 ⇒ 只有气泡（不丢话）')
    eq(O.arbitrate({ priority: 'comment', channel: 'both', quiet: true, danmakuOn: true }).deliver, false, 'both 也受静默闸约束')
  }

  /* 真跑一次 emit：两个出口各收一次，统计对得上 */
  {
    const got = { say: [], dm: [] }
    const out = O.createOutlet({
      say: (t) => got.say.push(t),
      queueDm: (t, k) => { got.dm.push({ t, k }); return true },
      danmakuOn: () => true,
      voiceBusy: () => false,
      quiet: () => false,
    })
    const r1 = out.emit({ text: '主人，这段好吓人', priority: 'comment', channel: 'auto', kind: 'vision' })
    eq([r1.ok, r1.channel], [true, 'danmaku'], 'emit 真的投到弹幕')
    eq(got.dm.length, 1, '弹幕出口收到 1 条')
    eq(got.dm[0].k, 'vision', '来源标记带过去了（kind=vision）')

    /* both：气泡 + 弹幕各一次 */
    got.say.length = 0; got.dm.length = 0
    const rb = out.emit({ text: '两样都要', priority: 'comment', channel: 'both', kind: 'vision' })
    eq([rb.ok, rb.channel, rb.mirrored], [true, 'bubble', true], 'both 投递：气泡成功 + 弹幕加映成功')
    eq([got.say.length, got.dm.length], [1, 1], '气泡 1 条、弹幕 1 条（两样都到了）')

    /* 🔴 弹幕拒收时不许报成功（真机被骗过 19 次） */
    const refused = O.createOutlet({
      say: (t) => got.say.push(t),
      queueDm: () => false,          // 被 companion 拦下
      danmakuOn: () => true,
      voiceBusy: () => false,
      quiet: () => false,
    })
    const r4 = refused.emit({ text: '只有弹幕', priority: 'comment', channel: 'auto', kind: 'vision' })
    eq([r4.ok, r4.reason], [false, 'dm-refused'], '弹幕拒收 ⇒ 如实报失败（不许假装说过）')
    /* 但 both 的主路是气泡：弹幕加映失败不影响 ok */
    const rb2 = refused.emit({ text: '两样都要', priority: 'comment', channel: 'both', kind: 'vision' })
    eq([rb2.ok, rb2.mirrored], [true, false], 'both 时弹幕被拦不算失败（气泡已经上了），但要记 mirrored=false')

    const r2 = out.emit({ text: '', priority: 'comment' })
    eq([r2.ok, r2.reason], [false, 'empty'], '空文本不投递')

    /* 静默时丢弃并计数 */
    const out2 = O.createOutlet({ say: (t) => got.say.push(t), queueDm: () => { got.dm.push({ t: 'x' }); return true }, danmakuOn: () => true, quiet: () => true })
    const r3 = out2.emit({ text: '碎碎念', priority: 'chatter' })
    eq([r3.ok, r3.reason], [false, 'quiet'], '静默时 emit 被拦')
    const st = out2.state()
    eq([st.dropped, st.delivered], [1, 0], '统计：丢 1 说 0')
    if (st.last && st.last.why !== undefined) ok('出口留了最后一条记录（含为什么）')
    else bad('出口没留记录，事后没法解释')
  }
}

/* ══════════════════════════════════════════════════════════════════════
   4. 接线：这三层必须真的被用上
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n4. 接线（写好了没人用 = 白写）')
{
  const idx = (await import('node:fs')).readFileSync(join(root, 'index.js'), 'utf8')
  if (/createSceneResolver\(/.test(idx)) ok('index.js 真的用了场景解析器')
  else bad('场景解析器没接进 index.js')
  if (/createAdapterRegistry\(/.test(idx) && /adapters\.load\(\)/.test(idx)) ok('适配器注册表真的加载了 adapters/ 目录')
  else bad('适配器没加载')
  if (/createOutlet\(/.test(idx)) ok('出口仲裁接上了')
  else bad('出口仲裁没接上')
  if (/resolver: sceneResolver/.test(idx) && /registry: adapters/.test(idx) && /outlet,/.test(idx)) {
    ok('三个都传给了 perceiver（否则她还是在用老路径）')
  } else bad('三层没传给 perceiver —— 接线断了')
  const per = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-perceive.mjs'), 'utf8')
  /* 🔴 2026-10-30 方向纠正：perceiver 里**不许再有**"适配器说别看就不看"
   *  的否决逻辑 —— 适配器只能增强，看不看由主人的授权表决定。 */
  if (!/adapter-no-look/.test(per)) ok('perceiver 里**没有**适配器否决逻辑（通用理解不被适配器拦截）')
  else bad('perceiver 还有适配器否决 —— 私密场景之外的所有软件都会被它误伤')
  /* 适配器文件里也不许再留 needs.screen='never' 这种否决声明 */
  const ideSrc = (await import('node:fs')).readFileSync(join(root, 'adapters', 'ide.mjs'), 'utf8')
  if (!/needs:\s*\{[^}]*screen:\s*'never'/.test(ideSrc)) ok('ide 适配器已移除否决声明（改为提示词层保护隐私）')
  else bad('ide 适配器还在声明 screen:never —— 它无权否决主人的授权')
  /* ⭐⭐ 2026-11-11 真机：视觉说话必须走 'both'（气泡 + 弹幕），
   *   不许再回到 'auto'（弹幕一开就只走弹幕，而那条路会被陪伴模式拦死）。 */
  if (/channel:\s*'both'/.test(per)) ok('视觉说话走 both（气泡 + 弹幕两样都要）')
  else bad('视觉说话还是 auto —— 开弹幕就只剩弹幕，气泡没了')
  if (/outletMirror/.test(per)) ok('加映结果也记进 decision.log（弹幕被拦时看得见）')
  else bad('加映结果没记录 —— 又会出现"日志说说了、屏幕没有"')
  /* 出口必须如实返回 queueDm 的结果，否则"假成功"会回来 */
  if (/return companion\.queueDm(Force)?\(text, kind\) !== false/.test(idx)) ok('index 的 queueDm 如实返回成败（不许吞掉）')
  else bad('index 的 queueDm 又把返回值吞掉了 —— 假成功会回来')
  /* ⭐ 弹幕开关是 petDanmakuMode，不是陪伴模式：出口必须用 force，
   *   否则主人明明开了弹幕、屏幕上一条都不飘（真机 outletMirror=false）。 */
  if (/return companion\.queueDmForce\(text, kind\) !== false/.test(idx)) ok('index 的 queueDm 用 force（弹幕开关≠陪伴模式）')
  else bad('index 的 queueDm 还是非 force —— 开了弹幕也不会飘')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 三层地基没钉住，扩展会退化成改核心。'); process.exit(1) }
console.log('三层地基全过 ✅')
process.exit(0)
