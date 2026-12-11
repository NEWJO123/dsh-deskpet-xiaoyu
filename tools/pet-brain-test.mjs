/**
 * tools/pet-brain-test.mjs —— 她的脑子 / 眼睛 / 日记，**离线实测**（不用重启 DSH）
 * ============================================================================
 *
 * ## 为什么要有这个文件
 *   2026-10-26 查出来一次真实的功能退化：拆分插件时 `lib/pet-brain.mjs`（脑子）、
 *   `lib/pet-observe.mjs`（眼睛）、`lib/pet-diary.mjs`（日记）**文件搬过来了，
 *   但 index.js 一行都没 import** ——
 *
 *     · 她对「现在几点了」「今天几号」「跳个舞」一律回「嗯嗯，鱼在听呢」
 *       （主人 2026-10-24 就为这个骂过：「收到消息乱回？」）
 *     · 她的「所思所想」只剩状态文件里那句陈旧的 activity
 *     · 日记没有去重，同一句话记了 9 遍
 *
 *   `selfcheck.mjs` 只能看出"文件在不在"，看不出"功能有没有接上"。
 *   这个脚本直接调模块，把三件事都跑一遍：
 *     ① 脑子：七类本地意图都要命中（时间/日期/卖萌/跳舞/挥手/困/喂饭）
 *     ② 眼睛：会话事件要能翻成鱼话，且**读不到时不编**
 *     ③ 日记：同一句话只记一次；"感人"判定不许把所有话都标星
 *
 * 全部离线：不连网、不开浏览器、不碰 DSH。
 * 用法：node tools/pet-brain-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, label) => (got === want ? ok(label) : bad(`${label}：拿到 ${JSON.stringify(got)}，应该是 ${JSON.stringify(want)}`))

import { matchLocalIntent, runAction, PET_ACTIONS } from '../lib/pet-brain.mjs'
import { translateEvents } from '../lib/pet-observe.mjs'
import { diaryAdd, diaryRead, isTouching } from '../lib/pet-diary.mjs'

console.log('她的脑子 / 眼睛 / 日记 —— 离线实测\n')

/* ══════════════════════════════════════════════════════════════════════
   ① 脑子：七类本地意图
   ──────────────────────────────────────────────────────────────────────
   主人 2026-10-24 的原话：「我跟她说话你是怎么设计的，收到消息乱回？」
   ⇒ 所以每一条**必须命中对应意图**，而不是掉进 fallback。
   ⚠️ 断言看的是 intent 字段，不是文案 —— 文案会随人设改，意图不会。
   ══════════════════════════════════════════════════════════════════════ */
console.log('① 她的脑子（本地意图，0 延迟 0 token）')
const INTENTS = [
  ['现在几点了', 'time', '报时间'],
  ['几点了呀', 'time', '报时间（口语）'],
  ['今天几号', 'date', '报日期'],
  ['星期几', 'date', '报星期'],
  ['卖个萌', 'cute', '卖萌'],
  ['跳个舞', 'dance', '跳舞'],
  ['转个圈', 'dance', '转圈也算跳舞'],
  ['挥挥手', 'wave', '挥手'],
  ['晚安', 'sleep', '困/睡'],
  ['我饿了', 'hungry', '喂饭（主人真的会说这句）'],
  /* ══ 🔴🔴 2026-10-27 改（主人：「我文本输入你是不是也在抽预设好的文字？」）══
   *
   *   原来这里有两条：
   *     ['你是谁', 'who',  ...]   → 永远「我是主人的小鱼呀，叫鱼鱼也行～」
   *     ['在吗',   'here', ...]   → 永远「在哦，鱼一直在」
   *   问题：**切到 ENTP（自称本鱼、叫臭主人）还是这句** ⇒ 人格白切；
   *   而且这种闲聊答案永远一模一样，一眼假。
   *
   *   ✅ 现在：闲聊**一律交模型**（matchLocalIntent 返回 null ⇒ 落第 2 层），
   *      本地只保留**真指令**（时间/日期/跳舞/挥手/困/喂饭 —— 本来就该固定）。
   *   ⚠️ 模型不可用时上层还有人格台词兜底（chat_fallback），不会哑。
   */
]
for (const [q, wantIntent, label] of INTENTS) {
  const r = matchLocalIntent(q)
  if (!r) { bad(`「${q}」没命中任何意图 —— 会掉进 fallback，就是主人骂过的"乱回"`); continue }
  if (r.intent === wantIntent) ok(`${label}：「${q}」→ ${r.intent}`)
  else bad(`「${q}」应该是 ${wantIntent}，实际 ${r.intent}`)
}
// 反向：不该乱命中 —— 否则主人随便说句话她就报时间，更糟
for (const q of ['今天天气不错', '我在改代码', '这个函数有 bug 吗']) {
  const r = matchLocalIntent(q)
  if (!r) ok(`不瞎猜：「${q}」老实交给下一层`)
  else bad(`「${q}」被误判成 ${r.intent} —— 答非所问比不答更糟`)
}
/* ══ 🔴🔴 2026-10-27 新规矩（主人：「我文本输入你是不是也在抽预设好的文字？」）══
 *   **闲聊必须交给模型**，本地只允许"真指令"。
 *   判据：matchLocalIntent 要么返回 null（全交模型），
 *        要么命中了但 **say 是空的**（只做动作，话由当前人格说）。
 *   ⚠️ say 非空 = 抽预设台词 ⇒ 切 ENTP 还是这句 ⇒ 人格白切。
 *   ⚠️ 反向验证：把 who/here 那两条加回 pet-brain.mjs ⇒ 这条立刻红。 */
for (const q of ['你是谁', '你叫什么名字', '在吗', '在不在', '卖个萌', '你喜欢什么', '跳个舞', '晚安']) {
  const r = matchLocalIntent(q)
  const said = String(r?.say || '').trim()
  if (!r) ok(`闲聊不抽预设：「${q}」交给模型（人格才生效）`)
  else if (!said) ok(`只做动作不抢话：「${q}」→ ${r.intent}（话由当前人格说）`)
  else bad(`「${q}」还在抽预设台词（${r.intent}：「${said.slice(0, 16)}」）⇒ 切人格白切`)
}

/* 🔴 人设红线（AGENTS.md 明令禁止的词）——
 *   她的本地台词里一个字都不许出现。这条检查很便宜，但破了就是主人当场炸。
 *   ⚠️ 单独看"她的回话"，不要拿整个文件（注释里解释禁词是正常的）。 */
const BANNED = ['鲸鱼娘', '机器人', '电子鱼', '人工智能']
for (const [q] of INTENTS) {
  const r = matchLocalIntent(q)
  const said = String(r?.say || '')
  const hit = BANNED.filter((w) => said.includes(w))
  if (!hit.length) continue
  bad(`「${q}」的台词里出现了禁词 ${hit.join('、')}：${said}`)
}
ok('本地台词的禁词扫描（' + INTENTS.length + ' 句）')
// AI / 程序 / 模型 单独查：这三个词在"指代码本身"时是允许的，
// 但**她自称**的时候绝对不行 ⇒ 只查"我是/我是主人的…"这种句式
for (const [q] of INTENTS) {
  const r = matchLocalIntent(q)
  const said = String(r?.say || '')
  if (/我是.{0,4}(AI|程序|模型|机器人|助手|智能体)/i.test(said)) {
    bad(`「${q}」里她用机器的词自称了：${said}`)
  }
}
ok('没有用"我是…AI/程序/模型"这类自称')

/* ══════════════════════════════════════════════════════════════════════
   ② 动作白名单
   ──────────────────────────────────────────────────────────────────────
   红线（主人亲自定的）：她**只做白名单里的动作**，超出的只说不做。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n② 动作白名单（超出的只说不做）')
for (const name of Object.keys(PET_ACTIONS)) {
  const r = runAction(name)
  if (!r.error) ok(`白名单动作可执行：${name}`)
  else bad(`白名单动作 ${name} 执行失败：${r.error}`)
}
for (const name of ['rm-rf', 'push-github', 'send-dm', '']) {
  const r = runAction(name)
  if (r.error === 'unknown-action') ok(`白名单外拒绝执行：${JSON.stringify(name)}`)
  else bad(`白名单外的 ${JSON.stringify(name)} 居然执行了 —— 红线破了`)
}

/* ══════════════════════════════════════════════════════════════════════
   ③ 眼睛：把会话事件翻成鱼话，且读不到**不编**
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n③ 她的眼睛（看主人在干嘛）')
const mkEvents = (list) => list.map((e, i) => ({ type: e.type, seq: i + 1, time: Date.now(), data: e.data }))
const mkUserMsg = (text) => ({ message: { role: 'user', content: [{ type: 'text', text }] } })

const said = translateEvents(mkEvents([{ type: 'user/message', data: mkUserMsg('帮我看一下这个报错') }]))
if (said && said.kind === 'user-said' && said.say) ok('主人说话 ⇒ 她看见了，而且用自己的口吻说')
else bad('主人说话她没看见（或没翻译出话）')
if (said && said.say.includes('帮我看一下这个报错')) ok('她引用的是主人真说的话，不是套话')
else bad('她说的话里没有主人刚说的内容')

const tool = translateEvents(mkEvents([{ type: 'tool/call', data: { name: 'read', arguments: '{"file_path":"D:/x/index.js"}' } }]))
if (tool && tool.kind === 'tool' && /index\.js/.test(tool.say)) ok('主人在读文件 ⇒ 她连文件名都说出来了')
else bad(`工具事件翻译不对：${JSON.stringify(tool)}`)

// 🔴 读不到就不许编 —— 这是她的红线（主人最恨说谎）
for (const [label, evs] of [['空事件', []], ['全是无关事件', mkEvents([{ type: 'request/header', data: {} }])]]) {
  const r = translateEvents(evs)
  if (r === null) ok(`${label} ⇒ 返回 null（老实说看不见，不编）`)
  else bad(`${label} ⇒ 编出了 ${JSON.stringify(r)}`)
}

/* ══════════════════════════════════════════════════════════════════════
   ④ 日记：去重 + "感人"判定
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n④ 她的日记')
const tmp = mkdtempSync(join(tmpdir(), 'petdiary-'))
try {
  const t = '主人今天也在改桌宠，鱼陪着呢'
  diaryAdd(tmp, t)
  const twice = diaryAdd(tmp, t)
  if (twice.dup === true) ok('同一句话只记一次（去重）')
  else bad('同一句话被记了多遍 —— 日记会被刷成垃圾（实测过 9 遍）')
  const one = diaryRead(tmp)
  eq(one.items.length, 1, '去重后当天只有 1 条')
  if (one.items[0] && one.items[0].star === true) ok('带「主人」的话标了星')
  else bad('该标星的话没标')

  // 反向：设备状态那种话不该算"感人"
  if (!isTouching('设备状态良好')) ok('「设备状态良好」不算感人（宁可少标）')
  else bad('把设备状态也标成感人了 —— 星就没意义了')
  if (!isTouching('嗯嗯')) ok('短句「嗯嗯」不算感人')
  else bad('太短的也标星了')
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch { /* 清不掉无所谓 */ }
}

/* ══════════════════════════════════════════════════════════════════════
   ⑤ 关键一条：index.js 真的要 import 它们
   ──────────────────────────────────────────────────────────────────────
   🔴 这才是这次事故的根因 —— 模块写得再好，没人 import 等于零。
   ⚠️ 断言看的是**去掉注释后的代码**：这些模块名在解释性注释里天然会出现。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑤ index.js 真的接上了（这次事故的根因）')
const stripComments = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
const idx = stripComments(readFileSync(join(root, 'index.js'), 'utf8'))
for (const [mod, why] of [
  ['pet-brain', '她的脑子（时间/日期/跳舞…）'],
  ['pet-observe', '她的眼睛（看主人在干嘛）'],
  ['pet-diary', '她的日记（去重 + 感人的话）'],
]) {
  // ⭐ 2026-10-28：import 允许带 ?v= 缓存指纹后缀（ESM 缓存排障，见 index.js 头部注释）
  if (new RegExp(`from\\s+'\\./lib/${mod}\\.mjs(\\?[^']*)?'`).test(idx)) ok(`index.js import 了 ${mod}（${why}）`)
  else bad(`index.js **没有** import ${mod} —— ${why} 会静默失效`)
}
if (/matchLocalIntent\(/.test(idx)) ok('对话路由真的调了 matchLocalIntent')
else bad('没有调用 matchLocalIntent —— 她对什么话都只会回一句兜底')
if (/translateEvents\(/.test(idx)) ok('她的眼睛真的调了 translateEvents')
else bad('没有调用 translateEvents —— 她永远只会念状态文件里的旧话')
if (/diaryAddTo\(/.test(idx)) ok('日记走的是 pet-diary（有去重）')
else bad('日记又自己抄了一份实现（没有去重）')

/* ══════════════════════════════════════════════════════════════════════
   ⑥ 人格档案里必须有"兜底台词"（2026-10-26 踩过）
   ──────────────────────────────────────────────────────────────────────
   🔴 实测：`chat_fallback` / `chat_greet` 原来只硬编码在**页面** pet.js 里，
      `personas/*.json` 里根本没有这两个键。
      ⇒ 后端取不到 → 落到写死的默认串「嗯嗯，鱼在听呢」→
        那天日记里同一句话记了 **11 遍**（主人看到的就是"她怎么老说这一句"）。
      ⇒ 而且这等于同一份人设存在两个地方，改一边另一边不动（人设分家的同类坑）。

   现在人设**唯一来源**是 personas/*.json，页面也从这里取。这条守着它。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑥ 人格档案的兜底台词（人设只有一个来源）')
for (const id of ['infp', 'entp', 'esfp', 'istj']) {
  let p = null
  try { p = JSON.parse(readFileSync(join(root, 'personas', `${id}.json`), 'utf8')) } catch { /* 下面会报 */ }
  if (!p) { bad(`${id}.json 读不出来`); continue }
  const fb = p?.lines?.chat_fallback
  if (Array.isArray(fb) && fb.length >= 3) ok(`${id}: chat_fallback ${fb.length} 句（不会永远同一句）`)
  else bad(`${id}: 没有 chat_fallback —— 后端取不到就会退化成一句写死的话`)
  const gr = p?.lines?.chat_greet
  if (Array.isArray(gr) && gr.length) ok(`${id}: chat_greet 也在`)
  else bad(`${id}: 没有 chat_greet`)

  /* 🔴 人设红线：这几个词一个字都不许出现（AGENTS.md 明令禁说）。
   *    人格档案是她的"嘴"，禁词最容易从这里漏出去。 */
  const allText = JSON.stringify(p)
  const banned = ['鲸鱼娘', '机器人', '电子鱼']
  const hit = banned.filter((w) => allText.includes(w))
  if (!hit.length) ok(`${id}: 没有人设禁词`)
  else bad(`${id}: 出现禁词 ${hit.join('、')}`)
}
/* 反向：页面不许再自己藏一份兜底台词（两份就会走散） */
const pageCode = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
if (!/^\s*chat_fallback:\s*\[/m.test(pageCode)) ok('页面不再自己写死 chat_fallback（人设只住在 personas/）')
else bad('页面里还有一份写死的 chat_fallback —— 会跟 personas/*.json 走散')

/* ⭐ 后端要把人设**推给页面**，否则页面只能用自己那份离线兜底，
 *   等于又回到"两份人设"的老路。三处缺一不可：
 *     ① /state 接口带 personaDoc（面板/调试能看）
 *     ② 状态文件带 personaDoc（页面 2 秒轮询读的就是它）
 *     ③ 页面把收到的存进 window.__petPersonaDoc 并让 P() 走 personaLines()
 *   🔴 实测踩过：只加了 ② 忘了 ①，探针直接报"页面拿不到后端人设"。 */
const idxCode2 = readFileSync(join(root, 'index.js'), 'utf8')
/* 🔴 2026-10-26：这条断言原来卡的是**具体写法**
 *   （`personaDoc: (() => { try { return loadPersona`），
 *   而实现改成"先取 doc 再展开 + 带内容 hash"之后就对不上了 ——
 *   功能其实是对的，是断言过时了。
 *   ⇒ 改成查**语义**：有没有 personaDoc 字段 + 有没有调 loadPersona。 */
if (/personaDoc:/.test(idxCode2) && /loadPersona\(cfg\.petPersona\)/.test(idxCode2)) {
  ok('/state 接口把 personaDoc 发出来了')
} else bad('/state 没有 personaDoc —— 页面/面板拿不到权威人设')
if ((idxCode2.match(/personaDoc:/g) || []).length >= 2) {
  ok('状态文件也把 personaDoc 推给页面了（两条通道都通）')
} else bad('只在一处加了 personaDoc —— 页面 2 秒轮询读的是状态文件，那条没通等于白改')
/* ⭐ 人格档案缓存必须按**内容**判断变没变（2026-10-26 实测抓到的 bug）：
 *   只按"人格 id 没变"就复用 ⇒ 改了 personas/*.json 页面永远收不到。 */
if (/personaHash/.test(idxCode2)) {
  ok('人设缓存按内容 hash 判断（改了 json 页面能收到）')
} else bad('人设缓存只按人格 id 判断 ⇒ 改了 personas/*.json 页面永远收不到新内容')
if (/__petPersonaDoc\s*=\s*j\.personaDoc/.test(pageCode)) ok('页面会采纳后端推来的人设')
else bad('页面收到了但没存下来 —— 台词还是走离线那份')
if (/const P = \(k\) => personaLines\(k\)/.test(pageCode)) ok('所有台词的总出口 P() 走后端优先')
else bad('P() 还直接读页面 PERSONAS —— 后端人设改了不生效')
/* ⭐ 弹幕池也必须后端优先（2026-10-26 实测抓到的漏改）：
 *   expressions / chat_danmaku 都后端优先，只有 danmaku 不是
 *   ⇒ 新加的 48 条弹幕一条都飘不出来。 */
if (/doc\?\.danmaku/.test(pageCode)) {
  ok('弹幕池后端优先（personas/*.json 的新弹幕飘得出来）')
} else bad('弹幕池还在用页面兜底 ⇒ personas/*.json 里的新弹幕飘不出来')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
