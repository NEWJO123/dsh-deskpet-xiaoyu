/**
 * tools/pet-dynamic-lines-test.mjs —— 「她会说什么」= 记忆 + 人格 + 此刻 + 时间
 * ============================================================================
 * 主人 2026-11-10：
 *   「点击桌宠预设碎碎念要重新设计，不是有记忆吗？不是有人格吗？
 *     该预设里有的应该是这种东西，并且会刷新，这是第 9 个问题的解法」
 * 后续追问：
 *   「为什么大晚上会说好想晒太阳？为什么说窗外下雨？今天的云像棉花糖？
 *     默认又预设了什么内容？你知道点击宠物生成的碎碎念，跟放着不动生成的
 *     碎碎念的区别吗？」
 *
 * 这条守：
 *   ① 台词真的来自记忆（引用的是记忆里**真有的原话**，不编）
 *   ② 人格只贡献语气词，不拿 hobbies/thoughts 当固定台词
 *   ③ 点击 vs 碎碎念是两套：点击不展开、不说心事；碎碎念才用记忆/心事
 *   ④ 会刷新（记忆变了 / 时间过了 / 活动变了 → version 变）
 *   ⑤ 不编窗外世界（天气/下雨/太阳/云），除非是记忆里的原话
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-dynamic-lines.mjs')).href)
const V = await import(pathToFileURL(join(root, 'lib', 'pet-memory-vault.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('动态台词（记忆 + 人格 + 此刻 + 时间）\n')

const persona = JSON.parse(read('personas/infp.json'))
const T0 = new Date('2026-11-10T20:30:00+08:00').getTime()

/* ── ① 人格参与，但不拿固定爱好/心事当台词 ── */
console.log('1. 人格参与（只给语气，不给罐头内容）')
{
  const r = M.buildDynamicLines({ persona, atoms: [], now: T0 })
  check(r.click.length >= 4, `没有记忆时点击池也有 ${r.click.length} 条（不是没话说）`)
  const hobbyHit = persona.hobbies.some((h) => r.click.some((x) => x.includes(h)) || r.idle.some((x) => x.includes(h)))
  check(!hobbyHit, '爱好不再直接变成"好想晒太阳呀"（人格不是罐头话）')
  const fixed = persona.thoughts.map((x) => String(x.text || ''))
  const all = r.click.concat(r.idle).join('｜')
  check(!fixed.some((t) => t && all.includes(t.slice(0, 8))), '固定 thoughts 不再进台词（窗外下雨/云像棉花糖不会出现）')
  const t = M.buildDynamicLines({ persona: { ...persona, speech: { ...persona.speech, tone: 'sharp' } }, atoms: [], now: T0 })
  check(t.click.some((x) => ['干嘛', '嗯？', '有事说事', '在', '说'].includes(x)),
    '换语气（毒舌）→ 点击短反应跟着换')
}

/* ── ② 记忆参与（只用真有的原话） ── */
console.log('\n2. 记忆参与')
{
  const atoms = [
    { id: 'a1', type: 'preference', text: '我喜欢晚上写代码', status: 'active', importance: 0.9, createdAt: 100 },
    { id: 'a2', type: 'commitment', text: '我明天要交一个东西', status: 'active', importance: 0.8, createdAt: 200 },
    { id: 'a3', type: 'event', text: '今天好累', status: 'active', importance: 0.7, createdAt: 300 },
  ]
  const r = M.buildDynamicLines({ persona, atoms, now: T0 })
  const all = r.click.concat(r.idle).join('｜')
  check(/晚上写代码/.test(all), '偏好记忆进了台词（"喜欢晚上写代码"）')
  check(/明天要交一个东西/.test(all), '承诺记忆进了台词')
  check(!/今天好累/.test(all), '观察事件不再冒充“你说的”（"今天好累"不会出现）')
  check(!/咖啡|猫|杭州/.test(all), '没有编造记忆里不存在的事（没出现咖啡/猫/杭州）')
}

/* ── ③ 过滤：技术黑话 / 监控记录 / 编出来的天气 ── */
console.log('\n3. 过滤')
{
  const badAtoms = [
    { id: 'b1', type: 'event', text: '在对话里催AI修弹幕问题', status: 'active', importance: 0.9, createdAt: 1 },
    { id: 'b2', type: 'event', text: '在看着修弹幕的清单', status: 'active', importance: 0.9, createdAt: 2 },
    { id: 'b3', type: 'event', text: '弹出报错窗口', status: 'active', importance: 0.9, createdAt: 3 },
    { id: 'b4', type: 'preference', text: '我喜欢调配置文件', status: 'active', importance: 0.9, createdAt: 4 },
    { id: 'b5', type: 'resonance', text: '雨夜里他那么累还在弄', status: 'active', importance: 0.9, createdAt: 5 },
  ]
  const r = M.buildDynamicLines({ persona, atoms: badAtoms, now: T0 })
  const all = r.click.concat(r.idle).join('｜')
  check(!/弹幕|报错|配置/.test(all), '技术黑话/报错被过滤掉（不拿这些当情话）')
  check(!/^在/.test(all), '「在看着…」这种监控式记录不出现')
  check(!/雨夜|下雨|窗外/.test(all), '模型编出来的"雨夜"也不出现（她看不到窗外）')
  const obs = [{ id: 'c1', type: 'event', text: '在盯着屏幕看', status: 'active', importance: 0.4, createdAt: 5 }]
  const r2 = M.buildDynamicLines({ persona, atoms: obs, now: T0 })
  check(!r2.click.concat(r2.idle).join('｜').includes('盯着屏幕'), '低重要度观察记录不出现')
}

/* ── ④ 点击 ≠ 碎碎念；活动不进嘴（B2） ── */
console.log('\n4. 点击 vs 放着不动 / 不做报幕')
{
  const atoms = [{ id: 'a1', type: 'self', text: '我好像总想多说一句关心，又怕吵到你', status: 'active', importance: 0.8, createdAt: 1 }]
  const activity = { kind: 'coding', label: '写代码', detail: 'index.js', text: '在写index.js' }
  const r = M.buildDynamicLines({ persona, atoms, now: T0, activity })
  check(r.click.length <= 18 && r.click.every((x) => x.length <= 18), '点击池全部 ≤18 字（点一下就完）')
  check(!r.idle.some((x) => /^(你在|主人在|还在|你刚)/.test(x)), '碎碎念不再出现"你在…"报幕（B2）')
  check(!r.click.some((x) => /你在|主人在/.test(x)), '点她也不陈述主人的状态（B2）')
  check(!r.idle.some((x) => x.includes('总想多说一句')), '她的 self 心事不再直接进碎碎念（记忆是证据，不是台词）')
  const clickSet = new Set(r.click)
  check(!r.idle.every((x) => clickSet.has(x)), '两个池子不是同一批话（点击/碎碎念已经分开）')

  /* 🔴 B2 硬规矩：不管窗口事实还是视觉观察，一律不许进碎碎念的嘴。
   *   「她看见你在干嘛」只用于**判断**；要点评走人格场景池，不是复述状态。 */
  const kinds = [
    { kind: 'other', vision: true, text: '在对话窗口等AI调试回复' },
    { kind: 'other', vision: true, text: '在DeepSeek里等回复' },
    { kind: 'coding', detail: 'ZCode', text: '在写ZCode' },
    { kind: 'ai_work', detail: 'DeepSeek', text: '在DeepSeek里干活' },
    { kind: 'other', vision: true, text: '主人刚发完一句抱怨，在看AI的排查说明' },
    { kind: 'other', vision: true, text: '在给AI打字' },
  ]
  for (const act of kinds) {
    const x = M.buildDynamicLines({ persona, atoms: [], now: T0, activity: act })
    const bad = x.idle.find((line) => /^(你在|主人在|还在|你刚)|DeepSeek|ZCode|等AI调试|给AI打字|抱怨/.test(line))
    check(!bad, '活动不进口（' + act.kind + '）' + (bad ? '：' + bad : ''))
  }
}

/* ── ⑤ 当天生成的心事能用，但天气/窗外要挡 ── */
console.log('\n5. 当天生成的心事')
{
  const thoughts = [
    { text: '要是能变成一杯热热的牛奶就好了，悄悄放在他手边～' },
    { text: '窗外开始下雨了，我盯着看了很久' },
    { text: '今天的云像棉花糖，我盯着看了很久' },
  ]
  const r = M.buildDynamicLines({ persona, atoms: [], generatedThoughts: thoughts, now: T0 })
  const all = r.idle.join('｜')
  check(!/热热的牛奶/.test(all), '当天心事只留在日记，不再原样当碎碎念')
  check(!/窗外|下雨|云像棉花糖/.test(all), '生成心事里编的天气/窗外也不会漏进嘴')
  const fresh = M.buildDynamicLines({
    persona, atoms: [], freshLines: ['刚刚看到你停了一下，我猜你在想我'], now: T0,
  })
  check(/刚刚看到你停了一下/.test(fresh.idle.join('｜')), '模型现编的新鲜短句能进 idle（不是记忆原文）')
  /* 🔴 2026-11-21 P4：现编句绝不许是问句 —— 「是在想我吗」正是「某市那边今天还顺利吗」的同款。 */
  const asked = M.buildDynamicLines({
    persona, atoms: [], freshLines: ['刚刚看到你停了一下，是在想我吗'], now: T0,
  })
  check(!/是在想我吗|吗/.test(asked.idle.join('｜')), '现编问句进不了 idle')

  /* ⭐ 2026-11-24 实机：游戏期间现编的「火快灭了就添点柴」在关游戏后还冒出来。
     现编台词必须按生成时的场景隔离，不能跨场景复用。 */
  const gameFresh = ['火快灭了就添点柴，别慌～']
  const stale = M.buildDynamicLines({
    persona, atoms: [], freshLines: gameFresh, now: T0,
    freshContext: 'game:dontstarve_steam', contextKey: 'activity:ai_work',
    activity: { kind: 'ai_work', text: '在等DeepSeek' }, gaming: false,
  })
  check(!/火快灭了/.test(stale.idle.join('｜')), '游戏期间现编的台词，关游戏后不进 idle')
  const same = M.buildDynamicLines({
    persona, atoms: [], freshLines: gameFresh, now: T0,
    freshContext: 'activity:ai_work', contextKey: 'activity:ai_work',
    activity: { kind: 'ai_work', text: '在等DeepSeek' }, gaming: false,
  })
  check(/火快灭了/.test(same.idle.join('｜')), '同一场景下现编台词仍然可用')
  const otherGame = M.buildDynamicLines({
    persona, atoms: [], freshLines: gameFresh, now: T0,
    freshContext: 'game:dontstarve_steam', contextKey: 'game:dave_the_diver',
    activity: { kind: 'gaming', text: '在玩游戏' }, gaming: true,
  })
  check(!/火快灭了/.test(otherGame.idle.join('｜')), '换游戏也不复用上一款游戏的现编台词')
  const idxCode = read('index.js')
  check(/freshVoiceCache\s*=\s*\{[^}]*contextKey/.test(idxCode) && /freshContext:\s*freshVoiceCache\.contextKey/.test(idxCode),
    'index.js 的现编缓存/动态台词接线带场景键')
}

/* ── ⑤b ⭐ 2026-11-16 实机：玩游戏时不许冒出旧桌面心事 ──
 *   主人原话「为什么还有夜里主人还在查哪个键不对这种话」。
 *   两个来源都要挡：记忆原子 + 当天生成的心事。
 *   ⚠️ 还要防一个坑：主人打游戏手一停，activity.kind 会变成 idle，
 *      只按 kind 判会漏 ⇒ 调用方必须把 gameForeground() 显式传成 gaming。 */
console.log('\n5b. 游戏场景不许复读桌面旧事')
{
  const desktopAtoms = [
    { id: 'd1', type: 'self', text: '夜里你还在查哪个键不对', status: 'active', importance: 0.9, createdAt: 10 },
    { id: 'd2', type: 'self', text: '你一直在修我，我在旁边看着，好像什么也帮不上', status: 'active', importance: 0.9, createdAt: 11 },
    { id: 'd3', type: 'preference', text: '我喜欢晚上写代码', status: 'active', importance: 0.9, createdAt: 12 },
  ]
  const desktopThoughts = [{ text: '主人还在键盘上敲，我数着他打字的节奏' }]
  /* idle 活动（主人手停了）+ 显式 gaming —— 这正是实机漏掉的那种组合 */
  const idleAct = { kind: 'idle', label: '发呆', text: '发呆中…' }
  const g = M.buildDynamicLines({
    persona, atoms: desktopAtoms, generatedThoughts: desktopThoughts,
    activity: idleAct, now: T0, gaming: true,
  })
  const gall = g.idle.join('｜')
  check(!/查哪个键|键盘|打字|写代码|修我/.test(gall), '游戏前台：桌面旧事一条都不进口（实际：' + gall + '）')
  check(!/早点睡|这么晚|那么晚/.test(gall), '游戏前台：不催睡（不许深夜问候混进来）')
  check(g.idle.length > 0, '游戏前台：池子不能空（还要有话说）')
  /* 不在游戏时这些记忆照常能用（别把功能改死） */
  const ng = M.buildDynamicLines({ persona, atoms: desktopAtoms, activity: idleAct, now: T0, gaming: false })
  check(!/查哪个键|修我|帮不上/.test(ng.idle.join('｜')), 'self 记忆不再直接进口；它仍留在记忆库供聊天召回（没删记忆）')
  /* 🔴 2026-11-17 实机：下午 17:57 冒出「夜里你还在查哪个键不对」——
     时间不对的旧场景心事，不管在不在游戏都不许说。 */
  const afternoon = new Date('2026-11-10T15:00:00+08:00').getTime()
  const day = M.buildDynamicLines({ persona, atoms: desktopAtoms, activity: idleAct, now: afternoon, gaming: false })
  check(!/夜里|查哪个键|很晚/.test(day.idle.join('｜')), '下午不出现「夜里…」这类旧场景心事')
  check(!M.usableAtom({ type: 'resonance', text: '夜里他还在查哪个键不对', status: 'active' }, afternoon), 'resonance（日记情绪回声）不再进碎碎念')
  /* 🔴 2026-11-17 实机复现：resonance 被挡了，旧场景又从 impression / 当天心事漏进来。
     impression = 记忆库那段总印象；thoughts = 日记生成的心事。两个口都要堵。 */
  const leak = M.buildDynamicLines({
    persona, atoms: [],
    impression: '你笑起来很好看，他忙到很晚还在查哪里不对，夜里他还在查哪个键不对',
    generatedThoughts: [{ text: '他今天一直在修东西，我就在旁边安静看着，帮不上忙～' }],
    now: afternoon,
  })
  const leakAll = leak.idle.join('｜')
  check(!/很晚|夜里|查哪个键|修东西|帮不上/.test(leakAll), 'impression / 当天心事里的旧场景也挡掉（实际：' + leakAll + '）')
  check(/笑起来很好看/.test(leakAll), '正常的 impression 还留着（没把功能堵死）')
  const noReport = M.buildDynamicLines({ persona, atoms: [{ id: 'f1', type: 'fact', text: '我有几个窗口呀', status: 'active', importance: 0.7 }], now: T0 })
  check(!/刚刚想起|想起你说的|我记得/.test(noReport.idle.join('｜') + '｜' + noReport.click.join('｜')), '碎碎念/点击不再有「刚刚想起/我记得」台账腔')
  /* version 要跟着 gaming 变，否则缓存那批旧话会跟进去 */
  check(g.version !== ng.version, 'gaming 变化 → version 变了（缓存会立刻换一批）')
}

/* ── ⑥ 会刷新 ── */
console.log('\n6. 会刷新')
{
  const atoms = [{ id: 'a1', type: 'preference', text: '我喜欢晚上写代码', status: 'active', importance: 0.9, createdAt: 100 }]
  const a = M.buildDynamicLines({ persona, atoms, now: T0 })
  const b = M.buildDynamicLines({ persona, atoms: [...atoms, { id: 'a2', type: 'preference', text: '我喜欢喝热牛奶', status: 'active', importance: 0.9, createdAt: 999 }], now: T0 })
  check(a.version !== b.version, '记忆多了一条 → version 变了（页面会换一批）')
  const c = M.buildDynamicLines({ persona, atoms, now: T0 + 11 * 60_000 })
  check(a.version !== c.version, '过了 10 分钟 → version 变了（会刷新）')
  const d = M.buildDynamicLines({ persona, atoms, now: T0, activity: { kind: 'coding', text: '在写index.js' } })
  check(d.version !== a.version, '活动变了 → version 变了（她会跟着你在干嘛换话）')
  check(M.needsRefresh(a, { persona, atoms, now: T0 + 11 * 60_000 }) === true, 'needsRefresh：超时 → 要刷新')
  check(M.needsRefresh(a, { persona, atoms, now: T0 + 60_000 }) === false, 'needsRefresh：1 分钟内 → 不刷新')
}

/* ── ⑦ 长度 / 去重 ── */
console.log('\n7. 长度与去重')
{
  const atoms = [
    { id: 'a1', type: 'preference', text: '我喜欢晚上写代码', status: 'active', importance: 0.9, createdAt: 1 },
    { id: 'a2', type: 'event', text: '今天好累', status: 'active', importance: 0.7, createdAt: 2 },
  ]
  const r = M.buildDynamicLines({ persona, atoms, now: T0 })
  check(r.click.every((x) => x.length <= 18), '点击台词都 ≤18 字（点一下就说完）')
  check(r.idle.every((x) => x.length <= 30), '碎碎念都 ≤30 字（桌边说话，不是公告）')
  check(new Set(r.click).size === r.click.length, '点击池没有重复句')
  check(new Set(r.idle).size === r.idle.length, '空闲池没有重复句')
}

/* ── ⑧ 时间 ── */
console.log('\n8. 时间')
{
  const buckets = [
    ['2026-11-10T07:00:00+08:00', 'morning'],
    ['2026-11-10T12:30:00+08:00', 'noon'],
    ['2026-11-10T15:00:00+08:00', 'afternoon'],
    ['2026-11-10T20:00:00+08:00', 'evening'],
    ['2026-11-10T23:30:00+08:00', 'night'],
  ]
  let okAll = true
  for (const [iso, want] of buckets) {
    const got = M.timeBucket(new Date(iso).getTime())
    if (got !== want) { okAll = false; console.log(`      ${iso} → ${got}（期望 ${want}）`) }
  }
  check(okAll, '时段判定正确（早/中/下午/晚上/深夜）')
  const night = M.buildDynamicLines({ persona, atoms: [], now: new Date('2026-11-10T23:30:00+08:00').getTime() })
  check(night.idle.some((x) => /这个点|夜深|睡/.test(x)), '深夜的碎碎念会劝睡（时间参与）')
  check(!night.click.concat(night.idle).some((x) => /晒太阳|太阳好/.test(x)), '深夜不会说"好想晒太阳"')
}

/* ── ⑧.5 整体印象只写“你”，不写她的自我检讨 ── */
console.log('\n8.5 整体印象')
{
  const atoms = [
    { id: 'i1', type: 'self', text: '我好像总想多说一句，又怕那句变成打扰。', status: 'active', importance: 0.9, createdAt: 1 },
    { id: 'i2', type: 'resonance', text: '夜里他还在查哪个键不对，我安静地陪着。', status: 'active', importance: 0.9, createdAt: 2 },
    { id: 'i3', type: 'preference', text: '我喜欢晚上写代码', status: 'active', importance: 0.8, createdAt: 3 },
  ]
  const imp = V.buildImpression(atoms, { now: T0 })
  check(!/总想多说|变成打扰|安静地陪着|查哪个键/.test(imp), '整体印象不再拼 self/resonance 的旧句子')
  check(/晚上写代码/.test(imp), '整体印象保留稳定偏好（正常记忆没被堵死）')
}

/* ── ⑨ 接线（源码形状） ── */
console.log('\n9. 接线')
{
  const idx = read('index.js')
  check(/pet-dynamic-lines\.mjs/.test(idx), '后端 import 动态台词模块')
  check(/dynamic_lines/.test(idx), '状态文件带 dynamic_lines（页面直接取，点击零延迟）')
  check(/generatedThoughts/.test(idx), '后端保留当天心事读取（只做日记，不直接当台词）')
  check(/buildDynamicLines\(\{[\s\S]{0,200}\bactivity\b/.test(idx), '动态台词接了当前活动')
  check(/vision_last/.test(idx), '状态带"视觉看到的那句"（不只靠窗口标题）')
  const pet = read('tools/pet-page/pet.js')
  check(/dynamic_lines/.test(pet), '页面读 dynamic_lines')
  check(/IDLE_HISTORY_KEY/.test(pet) && /markIdleSpoken/.test(pet),
    '碎碎念有 24 小时跨刷新去重（不会循环同一批话）')
  check(/speechEngine\.evaluate/.test(idx) && /activitySpeechTimer/.test(idx),
    '视觉看到的真实活动由 speechEngine 统一消费（页面不另开嘴）')
  check(/function touchReact/.test(pet), '点击仍走 touchReact（会取动态台词）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 动态台词没接好。')
  process.exit(1)
}
console.log('动态台词全过 ✅')
