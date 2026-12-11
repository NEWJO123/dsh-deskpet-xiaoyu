// tools/pet-game-v3-test.mjs
// ⭐ 2026-11-16 游戏陪伴 V3 回归（主人第二轮 5 条反馈）。
//   纯逻辑/离线：不联网、不截图、不调模型。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { combatPolicyOf, shouldUseAttention } from '../lib/pet-persona.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))
const eq = (g, w, m) => check(JSON.stringify(g) === JSON.stringify(w), `${m}（${JSON.stringify(g)}）`)
console.log('游戏陪伴 V3（离线）\n')

/* ══ 1. 分人格战斗策略：5 个人格行为各不相同 ══ */
console.log('1. 分人格战斗策略（每种人格会怎么做）')
{
  const P = (id, extra) => ({ id, game: extra || {} })
  const infp = combatPolicyOf(P('infp'))
  const esfp = combatPolicyOf(P('esfp'))
  const entp = combatPolicyOf(P('entp'))
  const estj = combatPolicyOf(P('estj'))
  const istj = combatPolicyOf(P('istj'))

  eq(infp.style, 'gentle', 'INFP 归 gentle')
  eq(esfp.style, 'hype', 'ESFP 归 hype')
  eq(entp.style, 'sarcastic', 'ENTP 归 sarcastic')
  eq(estj.style, 'commanding', 'ESTJ 归 commanding')
  eq(istj.style, 'steady', 'ISTJ 归 steady')

  /* 核心差异：谁给战术（念模型句）+ 谁搜攻略 */
  check(infp.speakModel === false && infp.searchCombat === false, 'INFP：不念战术句、不搜攻略（先护人怕误导）')
  check(esfp.speakModel === false && esfp.searchCombat === false, 'ESFP：不念战术句、不搜攻略（只管加油）')
  check(entp.speakModel === true && entp.searchCombat === true, 'ENTP：念战术句、会搜攻略（损完要干活）')
  check(estj.speakModel === true && estj.searchCombat === true, 'ESTJ：念战术句、会搜攻略（教练型）')
  check(istj.speakModel === true && istj.searchCombat === true, 'ISTJ：念战术句、会搜攻略（翻手册型）')

  /* 语音节奏档：ESFP 最吵，INFP 最静 */
  eq(esfp.voiceLevel, 'loud', 'ESFP 语音最密（loud）')
  eq(infp.voiceLevel, 'quiet', 'INFP 语音最轻（quiet）')

  /* 「注意」级别：ESFP 从不用感叹号代替；ESTJ/ISTJ 口头禅允许 */
  eq(esfp.attention, 'never', 'ESFP 不用「注意」（感叹号代替）')
  eq(estj.attention, 'normal', 'ESTJ「注意」是她口头禅（normal）')
  eq(infp.attention, 'rare', 'INFP 只在特别重要用「注意」（rare）')

  /* 每个 policy 都有行为描述，塞进模型 prompt */
  for (const [n, p] of [['INFP', infp], ['ESFP', esfp], ['ENTP', entp], ['ESTJ', estj], ['ISTJ', istj]]) {
    check(typeof p.tactic === 'string' && p.tactic.length > 6, `${n} 有战斗行为描述（塞 prompt）`)
  }
  /* 5 个人格的行为描述必须互不相同（不是同一个模板） */
  const tactics = new Set([infp.tactic, esfp.tactic, entp.tactic, estj.tactic, istj.tactic])
  eq(tactics.size, 5, '5 个人格战斗行为各不相同')
}

/* ══ 2. 自定义人格按 tone 兜底 ══ */
console.log('\n2. 自定义人格兜底（按 tone 归到最近一档）')
{
  check(combatPolicyOf({ id: 'custom1', speech: { tone: 'energetic' } }).style === 'hype', 'tone=energetic → hype')
  check(combatPolicyOf({ id: 'custom2', speech: { tone: 'sharp' } }).style === 'sarcastic', 'tone=sharp → sarcastic')
  check(combatPolicyOf({ id: 'custom3', speech: { tone: 'dry' } }).style === 'steady', 'tone=dry → steady')
  check(combatPolicyOf({ id: 'custom4', speech: { tone: 'gentle' } }).style === 'gentle', 'tone=gentle → gentle')
  check(combatPolicyOf({ id: 'custom5' }).style === 'gentle', '没有 tone 信息 → 兜底 gentle')
  /* 显式写 game.cheerStyle 优先于 tone */
  check(combatPolicyOf({ id: 'c6', speech: { tone: 'gentle' }, game: { cheerStyle: 'commanding' } }).style === 'commanding', 'explícheerStyle 优先于 tone')
  /* 逐项覆盖：自定义角色可以"念战术但不搜攻略" */
  const mixed = combatPolicyOf({ id: 'c7', game: { cheerStyle: 'gentle', combatSpeakModel: true, combatSearch: false } })
  check(mixed.speakModel === true && mixed.searchCombat === false, '自定义角色可逐项覆盖（念战术但不搜）')
}

/* ══ 3. 「注意」收敛逻辑 ══ */
console.log('\n3. 「注意」只留特别重要的场景')
{
  check(shouldUseAttention('never', true) === false, 'never：连关键时刻都不用')
  check(shouldUseAttention('rare', false) === false, 'rare：普通危险不用')
  check(shouldUseAttention('rare', true) === true, 'rare：特别特别重要（死亡/Boss/血见底）才用')
  check(shouldUseAttention('normal', false) === true, 'normal：重要时用（口头禅）')
  check(shouldUseAttention('normal', true) === true, 'normal：关键时刻也用')
}

/* ══ 4. 源码闸：预设弹幕只在登录出现（tick 里不许再 spawn 预设池） ══ */
console.log('\n4. 预设弹幕只在登录（源码闸）')
{
  const html = readFileSync(fileURLToPath(new URL('./pet-page/danmaku.html', import.meta.url)), 'utf8')
  /* tick 函数体内不许有裸 spawn() 补预设。定位 tick 定义到最后。 */
  const tickIdx = html.indexOf('const tick = () =>')
  check(tickIdx > 0, '找到 tick() 定义')
  if (tickIdx > 0) {
    const seg = html.slice(tickIdx, tickIdx + 600)
    check(!/else if \(!presetOff[^)]*\)\s*\{\s*spawn\(\)/.test(seg), 'tick 里不再"没弹幕就补预设池"')
    check(/drainViewer/.test(seg), 'tick 仍然 drain 实时弹幕（观众评论）')
  }
  /* pet.js 局域：游戏前台不自动补预设 */
  const petjs = readFileSync(fileURLToPath(new URL('./pet-page/pet.js', import.meta.url)), 'utf8')
  check(/gameIsActive\(\)\) return/.test(petjs), 'pet.js 局域：游戏前台不补预设池')
}

/* ══ 5. 源码闸：「注意」前缀不再无条件每帧塞 ══ */
console.log('\n5. 「注意」不再无条件塞（源码闸）')
{
  const gm = readFileSync(fileURLToPath(new URL('../lib/pet-game.mjs', import.meta.url)), 'utf8')
  check(!/if \(i === 0 && \(highRisk \|\| \[/.test(gm), '旧的"每帧第一条硬塞注意"分支已删')
  check(/shouldUseAttention\(/.test(gm), '改用 shouldUseAttention 收敛')
}

/* ══ 6. ⭐ 2026-11-16 红线驱动：语音时机必须是「事件驱动」，不是定时器 ══ */
console.log('\n6. 语音时机事件驱动（不是固定频率）')
{
  const gm = readFileSync(fileURLToPath(new URL('../lib/pet-game.mjs', import.meta.url)), 'utf8')
  /* 旧的固定频率写法必须消失 */
  check(!/const voiceGap = isCombatFrame \? 8000 : 12000/.test(gm), '旧的 voiceGap 固定定时器已删')
  check(!/nowMs - lastVoiceAt >= voiceGap/.test(gm), '不再按"距上次说话超过 N 秒"判断')
  /* 新的事件驱动必须存在 */
  check(/const voiceEventOf = \(/.test(gm), '存在 voiceEventOf（事件驱动）')
  check(/return 'important'/.test(gm), '开口理由①：important（危险/死亡/Boss）')
  check(/return 'scene-changed'/.test(gm), '开口理由②：画面真的变了')
  check(/return 'worth'/.test(gm), '开口理由③：worth 高（值得打扰）')
  check(/return 'quiet-cap'/.test(gm), '开口理由④：等太久了（长下限兜底，不是 12 秒）')
  /* worth 必须真的参与判断（旧代码算出来却没用），且菜单门槛更高 */
  check(/worth >= worthGate/.test(gm), 'worth 门槛真的参与语音决策')
  check(/0\.75/.test(gm) && /0\.55/.test(gm), '菜单/加载的 worth 门槛更高（0.75 vs 0.55）')
  /* 画面变化不能靠摘要文本比（模型措辞每拍都变 ⇒ 永远判"变了"） */
  check(!/hist\[hist\.length - 2\]\?\.summary/.test(gm), '不再用摘要文本判断画面变化')
  check(/lastIntentAction/.test(gm), '用意图动作变化判断（结构化信号）')
}

/* ══ 7. ⭐ 菜单/加载/结算：不播报画面，改关心主人（prompt 闸） ══ */
console.log('\n7. 菜单/加载/结算不播报画面')
{
  const vis = readFileSync(fileURLToPath(new URL('../lib/pet-vision.mjs', import.meta.url)), 'utf8')
  check(/不要播报画面/.test(vis), '慢层 prompt 明确写「不要播报画面」')
  check(/关注他|关注主人/.test(vis), '要求改成关注主人')
  check(/说你自己|说你自己/.test(vis), '要求说她自己的态度')
  check(/不要闭嘴/.test(vis), '明确「不要闭嘴」（菜单最需要她在场）')
  /* 快层也要有这条 */
  check(/菜单\/选角\/加载\/结算画面/.test(vis), '快层 prompt 也有菜单规则')
  /* scenePhaseOf 存在且能区分场景 */
  const gm = readFileSync(fileURLToPath(new URL('../lib/pet-game.mjs', import.meta.url)), 'utf8')
  check(/const scenePhaseOf = \(/.test(gm), '存在 scenePhaseOf（区分菜单/加载/结算/游玩）')
  for (const p of ["'dead'", "'menu'", "'loading'", "'play'"]) {
    check(gm.includes('return ' + p), `scenePhaseOf 能判 ${p}`)
  }
}

/* ══ 8. ⭐ 预设池不许进语音，也不许进弹幕 ══ */
console.log('\n8. 预设池不进语音、也不进弹幕（主人：预设只该在游戏启动时用）')
{
  const gm = readFileSync(fileURLToPath(new URL('../lib/pet-game.mjs', import.meta.url)), 'utf8')
  /* 战斗帧不许再念 localCheer('combat') */
  check(!/localCheer\('combat'/.test(gm), "不再念 localCheer('combat')（那是预设池）")
  check(!/localCombatLine/.test(gm), '旧的 localCombatLine 已删')
  /* 语音投递段里不许出现 localCheer */
  const voiceSeg = gm.slice(gm.indexOf('if (wantVoice) {'), gm.indexOf('if (wantVoice) {') + 3000)
  check(!/localCheer\(/.test(voiceSeg), '语音投递段里没有任何 localCheer 调用')
  check(/模型现编的/.test(voiceSeg), '语音只念模型现编的句子')
  /* 快层不再往语音塞预设 */
  check(!/deps\.queueSpeech\(\{[\s\S]{0,200}kind: 'gameInfo', text: line, segments: \[\{ role: 'main', text: line \}\]/.test(gm), '快层预设台词不再进语音队列')

  /* 🔴 2026-11-16 主人：「为什么你还要在游戏里预设弹幕？『先躲一下好不好？』『血少了』这些」
   *   ⇒ 彻底封死：pet-game 里不许再有任何预设取词/补位路径。 */
  const gmCode = gm.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  check(!/localCheer/.test(gmCode), 'pet-game 代码里不再有 localCheer 取词（注释除外）')
  check(!/speakLocalReaction/.test(gmCode), 'speakLocalReaction（快层预设起哄）已删')
  check(!/companion-fill/.test(gmCode), '「快层补位」（空窗期抽预设填时间）已删')
  check(!/lastCheerFillAt|lastLocalAt|localLineSigs/.test(gmCode), '快层补位的状态字段已清理')
  check(!/localCheerLine/.test(gmCode), '不再 import localCheerLine')
  check(!/game\.cheer/.test(gmCode), 'pet-game 不再引用 game.cheer')

  const persona = readFileSync(fileURLToPath(new URL('../lib/pet-persona.mjs', import.meta.url)), 'utf8')
  const personaCode = persona.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  check(!/export function localCheerLine/.test(personaCode), 'localCheerLine 取词口已删除（防止以后接回来）')
  check(!/game\??\.cheer(?!Style)/.test(personaCode), '人格卡不再读 game.cheer 预设台词')
}

/* ══ 9. ⭐ 桌宠自己的字幕不许被当成游戏内容（视觉自反馈污染） ══ */
console.log('\n9. 视觉 prompt：忽略桌宠自己的字幕/气泡')
{
  const vis = readFileSync(fileURLToPath(new URL('../lib/pet-vision.mjs', import.meta.url)), 'utf8')
  /* 实机证据：vision.log 里模型把屏幕顶部「先躲一下好不好…」当成游戏提示反复描述。
   * 那是桌宠自己的弹幕被屏幕拷贝截进去了 —— 必须让模型明确忽略。 */
  check(/桌宠自己/.test(vis), '视觉 prompt 明确「飘着的字是桌宠自己显示的」')
  check(/不是游戏内容/.test(vis), '视觉 prompt 明确「不是游戏内容」')
  check(/不要把它当成游戏 UI/.test(vis), '视觉 prompt 要求不要当成游戏 UI/提示')
  const gameVision = vis.slice(vis.indexOf('export const GAME_VISION_SYSTEM'), vis.indexOf('export const GAME_CALIBRATION_SYSTEM'))
  const fastVision = vis.slice(vis.indexOf('export const GAME_FAST_SYSTEM'), vis.indexOf('export function buildVisionSystem'))
  check(/桌宠自己/.test(gameVision), '慢层 prompt 有「忽略桌宠字幕」规则')
  check(/桌宠自己/.test(fastVision), '快层 prompt 有「忽略桌宠字幕」规则')
}

/* ══ 10. ⭐ 游戏抓帧不许让游戏闪屏 ══ */
console.log('\n10. 游戏抓帧：前台用屏幕拷贝，PrintWindow 只兜底')
{
  const workerPath = fileURLToPath(new URL('./pet-game-capture-worker.ps1', import.meta.url))
  const w = readFileSync(workerPath, 'utf8')
  const start = w.indexOf('private static Bitmap CaptureWindow(')
  const end = w.indexOf('private static Bitmap CaptureWindowScaled', start)
  const body = w.slice(start, end)
  const code = body.replace(/\/\*[\s\S]*?\*\//g, '')
  check(start > 0 && end > start, '找到 CaptureWindow 实现')
  const SCREEN_COPY = 'Copy' + 'FromScreen'
  const iScreen = code.indexOf(SCREEN_COPY)
  const iPrint = code.indexOf('PrintWindow')
  check(iScreen > 0 && iPrint > iScreen, '前台分支先屏幕拷贝（屏幕拷贝在 PrintWindow 之前）')
  check(/IsForegroundTarget\(hWnd\)/.test(code.slice(0, iScreen)), '屏幕拷贝只在目标在前台时使用')
  check(/if \(bmp == null\)[\s\S]*PrintWindow/.test(code), 'PrintWindow 只在屏幕拷贝失败后兜底')
  /* PS 5.1 用 ANSI 读无 BOM 的 .ps1：一个非 ASCII 字节就会悄悄乱码。 */
  const raw = readFileSync(workerPath, 'latin1')
  check(!/[^\x00-\x7F]/.test(raw), 'capture worker 仍然 ASCII-only')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
console.log('通过。')
