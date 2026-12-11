/**
 * tools/pet-persona-expr-test.mjs —— 表情 / 弹幕聊天 / 心事 三件新东西（离线）
 * ============================================================================
 * 主人 2026-10-26 的四条要求，这一轮做的：
 *   ① 「动作表情太少了…预设写表情功能啊…每个模式都应该有，专属表情」
 *   ② 「弹幕聊天功能应该内置在弹幕模式里…应该要有很多弹幕回应我，或吐槽我，跟人格有关」
 *   ③ 「人格是不是要补全」
 *   ④ 「日记界面为什么这么丑，还有一大个的关闭选项？内容不是记录做了什么事，是心事啊！」
 *
 * ## 这个测试守什么
 *   ① 表情：官方 7 个预设齐全 + 每个人格 6 个**专属**表情 + 参数合法
 *   ② 表情是**可开可关**的（官方 togglePreset 机制）
 *   ③ 人格 json：expressions / chat_danmaku / thoughts / danmaku 四组都在且够量
 *   ④ 弹幕聊天**内置**在弹幕模式里（不用单独开关）
 *   ⑤ 心事：独立一条线 + 心情标签 + 抽签不重复
 *   ⑥ 日记页：读的是**心事**那条线、关闭是小 ✕ 不是系统大按钮
 *
 * 用法：node tools/pet-persona-expr-test.mjs
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('表情 / 弹幕聊天 / 心事（人格补全 + 新功能）\n')

const petjs = readIf(join(root, 'tools', 'pet-page', 'pet.js'))
const idx = readIf(join(root, 'index.js'))
const diary = readIf(join(root, 'tools', 'pet-page', 'diary.html'))
const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const exprMod = readIf(join(root, 'lib', 'pet-expressions.mjs'))
const thMod = readIf(join(root, 'lib', 'pet-thoughts.mjs'))

/* ── ① 官方表情预设 ─────────────────────────────────────────────── */
{
  const { OFFICIAL_PRESETS, PRESET_ORDER } = await import(pathToFileURL(join(root, 'lib', 'pet-expressions.mjs')).href)
  const names = Object.keys(OFFICIAL_PRESETS)
  if (names.length >= 7) ok(`官方 7 个表情预设齐全（${names.length} 个）`)
  else bad(`官方表情预设只有 ${names.length} 个（官方是 7 个）`)
  for (const n of ['neutral', 'smile', 'usume', 'surprise', 'jito', 'winkL', 'winkR']) {
    if (names.includes(n)) ok(`  官方预设 ${n}`)
    else bad(`  缺官方预设 ${n}`)
  }
  // 官方 smile 的参数必须一模一样（eyeOpenL=0 / mouthForm=0.9）
  if (OFFICIAL_PRESETS.smile.eyeOpenL === 0 && OFFICIAL_PRESETS.smile.mouthForm === 0.9) {
    ok('smile 参数与官方完全一致（eyeOpenL=0 / mouthForm=0.9）')
  } else bad('smile 参数被改过了 —— 官方作者调过的值别乱动')
  if (OFFICIAL_PRESETS.surprise.irisScale === 0.7) ok('surprise 的 irisScale=0.7（同官方）')
  else bad('surprise 的 irisScale 不对')
  if (Array.isArray(PRESET_ORDER) && PRESET_ORDER.length === 7) ok('PRESET_ORDER 顺序记录下来了')
  else bad('PRESET_ORDER 不对')
}

/* ── ② 每个人格 6 个专属表情 ───────────────────────────────────── */
{
  const { PERSONA_EXPRESSIONS, PERSONA_IDS } = await import(pathToFileURL(join(root, 'lib', 'pet-expressions.mjs')).href)
  const LEGAL = new Set([
    'eyeOpenL', 'eyeOpenR', 'eyeX', 'eyeY', 'brow', 'browAngSym', 'browAngL', 'browAngR',
    'mouthOpen', 'mouthForm', 'mouthCAng', 'mouthCY', 'irisScale', 'eyeScaleL', 'eyeScaleR',
    'eyeEase', 'mouthEase', 'mouthScale',
  ])
  const POSTURE = new Set(['angleX', 'angleY', 'angleZ', 'body', 'armY'])
  const sigs = {}
  for (const p of PERSONA_IDS) {
    const list = PERSONA_EXPRESSIONS[p] || []
    if (list.length >= 6) ok(`${p} 有 ${list.length} 个专属表情`)
    else bad(`${p} 只有 ${list.length} 个专属表情（至少 6 个）`)
    // 参数键必须合法；姿态/动作键绝不许混进表情
    const badKey = []
    const postureKey = []
    for (const e of list) for (const k of Object.keys(e.params || {})) {
      if (!LEGAL.has(k)) badKey.push(k)
      if (POSTURE.has(k)) postureKey.push(`${e.name}.${k}`)
    }
    if (!badKey.length) ok(`${p} 表情参数键都合法（引擎认的）`)
    else bad(`${p} 表情用了引擎不认的参数：${[...new Set(badKey)].join(',')}`)
    if (!postureKey.length) ok(`${p} 表情只动脸（没有 angle/body/armY）`)
    else bad(`${p} 表情混进了动作/姿态参数：${postureKey.join(',')}`)
    // hold 在合理范围（P4：3~4 秒为主，短促反应最低 2.4 秒）
    const badHold = list.filter((e) => !(e.hold >= 2400 && e.hold <= 4200))
    if (!badHold.length) ok(`${p} 表情时长都在 2.4–4.2 秒`)
    else bad(`${p} 有表情时长异常：${badHold.map((e) => e.name + '=' + e.hold).join(',')}`)
    sigs[p] = list.map((e) => e.name + ':' + JSON.stringify(e.params)).join('|')
  }
  // 五个人的表情必须**明显不同**（不能共用一套）
  const all = Object.values(sigs)
  const uniq = new Set(all)
  if (uniq.size === PERSONA_IDS.length) ok(`${PERSONA_IDS.length} 个人格的表情各不相同（各有专属）`)
  else bad(`只有 ${uniq.size} 套不同表情 ⇒ 人格专属表情没做开`)
}

/* ── ③ 人格 json：四组内容都在且够量 ───────────────────────────── */
{
  const personas = ['infp', 'entp', 'esfp', 'istj', 'estj']
  for (const p of personas) {
    const f = join(root, 'personas', `${p}.json`)
    if (!existsSync(f)) { bad(`personas/${p}.json 不在`); continue }
    let j
    try { j = JSON.parse(readIf(f)) } catch (e) { bad(`personas/${p}.json 解析失败：${e.message}`); continue }
    const expr = Array.isArray(j.expressions) ? j.expressions : []
    const cdm = Array.isArray(j.chat_danmaku) ? j.chat_danmaku : []
    const th = Array.isArray(j.thoughts) ? j.thoughts : []
    const dm = Array.isArray(j.danmaku) ? j.danmaku : []
    if (expr.length >= 6) ok(`${p}.json: expressions ${expr.length} 条`)
    else bad(`${p}.json: expressions 只有 ${expr.length} 条`)
    if (cdm.length >= 6) ok(`${p}.json: chat_danmaku ${cdm.length} 条（弹幕聊天回应池）`)
    else bad(`${p}.json: chat_danmaku 只有 ${cdm.length} 条 ⇒ 弹幕聊天没东西可吐槽`)
    if (th.length >= 10) ok(`${p}.json: thoughts ${th.length} 条（心事）`)
    else bad(`${p}.json: thoughts 只有 ${th.length} 条`)
    const stars = th.filter((t) => t.star === true).length
    if (stars >= 2) ok(`${p}.json: ${stars} 条心事标了 star（戳心的）`)
    else bad(`${p}.json: star 的心事只有 ${stars} 条`)
    // 心事必须有 mood + 是**内心独白**（不是对主人说的话）
    const noMood = th.filter((t) => !t.mood).length
    if (!noMood) ok(`${p}.json: 每条心事都有 mood`)
    else bad(`${p}.json: ${noMood} 条心事没有 mood`)
    if (dm.length >= 15) ok(`${p}.json: danmaku ${dm.length} 条`)
    else bad(`${p}.json: danmaku 只有 ${dm.length} 条`)
    // 老字段不许丢
    for (const k of ['id', 'name', 'desc', 'chat_style', 'motion', 'lines', 'repair_lines']) {
      if (j[k] === undefined) bad(`${p}.json 丢了老字段 ${k}`)
    }
    if (!j.lines || !j.lines.chat_fallback || !j.lines.chat_greet) {
      bad(`${p}.json 的 lines 缺 chat_fallback/chat_greet`)
    }
  }
  // 四个人格的心事不能雷同
  const firsts = personas.map((p) => {
    const j = JSON.parse(readIf(join(root, 'personas', `${p}.json`)))
    return (j.thoughts || [])[0]?.text || ''
  })
  if (new Set(firsts).size === 5) ok('五个人格的心事内容各不相同')
  else bad('有人格的心事内容重复了')
}

/* ── ④ 弹幕聊天**内置**在弹幕模式里 ───────────────────────────── */
{
  if (/function danmakuChatEnabled\(\)/.test(petjs)) ok('有 danmakuChatEnabled()（弹幕聊天开不开的判据）')
  else bad('没有 danmakuChatEnabled()')
  if (/danmakuMode === 'local' \|\| danmakuMode === 'full'/.test(petjs)) {
    ok('弹幕开着（local/full）就自动有弹幕回应 ⇒ 内置，不用单独开关')
  } else bad('弹幕聊天还不是内置的（要单独开）')
  if (/function chatDanmakuReact\(/.test(petjs)) ok('有 chatDanmakuReact()（回话时的短评回应）')
  else bad('没有 chatDanmakuReact()')
  if (/const n = 2 \+ Math\.floor\(Math\.random\(\) \* 3\)/.test(petjs)) {
    ok('每次回话飘 2~4 条短评（主人要"很多弹幕回应"）')
  } else bad('弹幕回应的条数不对')
  if (/doc\?\.chat_danmaku/.test(petjs)) ok('短评走后端的人格池（跟人格有关）')
  else bad('短评没走后端 ⇒ 不跟人格走')
  // 弹幕池必须后端优先（否则新弹幕飘不出来）
  if (/doc\?\.danmaku/.test(petjs)) ok('弹幕池后端优先（personas/*.json 的新弹幕飘得出来）')
  else bad('弹幕池还在用页面兜底 ⇒ 新弹幕飘不出来')
}

/* ── ⑤ 心事：独立一条线 ───────────────────────────────────────── */
{
  if (/pet-thoughts\.mjs/.test(idx)) ok('index.js 引入了心事模块（不是孤儿）')
  else bad('index.js 没引心事模块')
  /* ⭐ 2026-11-08 P2：路由可能已搬进 lib/pet-routes.mjs ⇒ 两处都查。 */
  const routesSrc = (() => { try { return idx + '\n' + readFileSync(join(root, 'lib', 'pet-routes.mjs'), 'utf8') } catch { return idx } })()
  if (/\/api\/deskpet\/pet\/thoughts/.test(routesSrc)) ok('有 /pet/thoughts 接口')
  else bad('没有 /pet/thoughts 接口 ⇒ 日记页读不到心事')
  if (/pet-thoughts/.test(diary)) ok('日记页读的是心事那条线')
  else bad('日记页还在读"她说了什么"那条线 ⇒ 不是心事')
  if (/thoughtDays/.test(idx) && /thoughtRead/.test(idx)) ok('心事的读/翻天都有')
  else bad('心事的读或翻天缺了')
  if (/petThoughtGap/.test(idx)) ok('心事的记录间隔可配（不刷屏）')
  else bad('心事没有间隔 ⇒ 会变成流水账')
  // 抽签不重复
  if (/pickThought/.test(thMod)) ok('心事是抽签的（一轮不重复）')
  else bad('心事不是抽签的 ⇒ 会复读同一句')
  if (/dup/.test(thMod)) ok('心事有去重（同一天同一句只记一次）')
  else bad('心事没去重')
}

/* ── ⑥ 日记页：小的 ✕ + 无系统边框 ────────────────────────────── */
{
  if (/id="close"/.test(diary)) ok('日记页有一个自己的关闭按钮')
  else bad('日记页没有关闭按钮')
  if (/#close\s*\{[^}]*width:\s*2[0-9]px/.test(diary)) ok('关闭按钮是小的（26px 那种，不是系统大按钮）')
  else bad('关闭按钮尺寸不对')
  if (/Escape/.test(diary)) ok('按 Esc 也能关')
  else bad('Esc 关不了')
  if (/diary:close/.test(diary)) ok('关闭交给宿主执行（WebView2 里页面自己关不掉）')
  else bad('关闭没走宿主')
  // 宿主：日记窗必须是**无边框**（SingleBorderWindow 才有那个大系统按钮）
  if (/DiaryWin\.WindowStyle = WindowStyle\.None/.test(host)) ok('日记窗是无边框（系统大关闭按钮没了）')
  else bad('日记窗还是系统边框 ⇒ 右上角那个大 ✕ 还在')
  if (/diary:drag/.test(host) && /diary:drag/.test(diary)) ok('无边框后能拖动窗口（页眉拖一下）')
  else bad('无边框后没法拖窗口')
  // 情绪标签
  if (/MOOD_LABEL/.test(diary)) ok('心事有情绪标签（〔甜〕〔担心〕…）')
  else bad('心事没有情绪标签')
}

/* ── ⑦ 表情是"可开可关"的（官方 togglePreset）────────────────── */
{
  if (/exprActive === name && !opt\.force/.test(petjs)) ok('再点同一个表情 = 取消（官方机制）')
  else bad('表情没有 toggle 机制')
  /* ⭐ 2026-11-05：randomExpression 现在带场景参数（action/mood），
     断言放宽到「有这个函数」而不是写死无参签名。 */
  if (/function randomExpression\([^)]*\)/.test(petjs)) ok('有 randomExpression()（她说话/被点时会配表情）')
  else bad('没有 randomExpression()')
  const clickAt = petjs.indexOf("bodyEl.addEventListener('click'")
  const clickBlock = clickAt >= 0 ? petjs.slice(clickAt, clickAt + 500) : ''
  /* 🔴 2026-11-10：点击改成走 touchReact('click') —— 它内部会 randomExpression(silent:true)
     + sayIt(一句台词)。断言两条至少命中一条，防止"点她既没表情也没话"。 */
  if (/touchReact\('click'\)|randomExpression\(/.test(clickBlock)) ok('点她会配表情（带 click 场景）')
  else bad('点她没有表情')
  if (!/CLICK_ACTIONS|perform\(pick\(/.test(clickBlock)) ok('点她不再随机全身小动作（主人 2026-11-05 要求）')
  else bad('点她还在随机全身小动作')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 上面标 ❌ 的要修。'); process.exit(1) }
console.log('✓ 表情 / 弹幕聊天 / 心事 都到位了')
