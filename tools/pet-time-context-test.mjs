/**
 * tools/pet-time-context-test.mjs —— 她知道现在几点
 * ============================================================================
 * 主人原话（2026-10-28）：
 *   「还有文本问你在干嘛之类的时候，你得获取当前时间，
 *     不能晚上晒太阳之类的，你看下然后给我个方案」
 *
 * ## 查到的真因
 *   ① 「你在干嘛 / 干嘛呢 / 你在做什么」实测 matchLocalIntent **全部返回 null**
 *      ⇒ 交给第 2 层模型；而模型的 system（`buildSystem` 拼的）**一个字的时间都没有**
 *      ⇒ 模型只能瞎编 ⇒ 半夜答「本鱼在晒太阳」。
 *   ② 预设台词里也有时段冲突的句子（"刚晒了会儿太阳"、"别忘了按时吃午饭"）。
 *
 * ## 这个测试守什么（三层都守）
 *   ① `buildSystem` 在**五个时段**都带「现在几点 + 时段铁律」（真跑，假时钟）
 *   ② 时段边界：5/11/13/18/23 点前后各一刀，别把 22:59 判成深夜
 *   ③ 深夜的规则里明确写着「不许说晒太阳」（主人点名的那句）
 *   ④ `timeConflict()` 正反例（半夜晒太阳=冲突；早上说早上好=不冲突）
 *   ⑤ `index.js` 两道后置检查都在（文本聊天重说一次 / 直播回应当空回复重试）
 *   ⑥ 预设池里没有时段冲突的句子（hobbies 和 lines.sleep 除外）
 *
 * ## 反向验证
 *   把 `buildSystem` 里那行 `+ timeBlock()` 删掉 ⇒ ①②③ 全红。
 *
 * 用法：node tools/pet-time-context-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (c, m) => (c ? ok(m) : bad(m))

console.log('她知道现在几点（时段铁律 + 后置检查）\n')

const brain = await import('../lib/pet-brain.mjs')
const { buildSystem, periodOf, timeBlock, timeConflict } = brain

/** 假时钟：只在回调里改，出来一定还原（别污染别的测试） */
const RealDate = Date
const withFakeNow = (h, m, fn) => {
  const fixed = new RealDate(2026, 9, 28, h, m, 0).getTime()
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(fixed); else super(...a) }
    static now() { return fixed }
  }
  globalThis.Date = FakeDate
  try { return fn() } finally { globalThis.Date = RealDate }
}

const doc = {
  id: 'infp', name: 'INFP · 治愈小鱼', desc: '温柔安静',
  chat_style: '软软的', hobbies: ['吃大白饭', '晒太阳'],
  live: { selfName: '小鱼' },
}

/* ── ① 五个时段：system 里都有时间块 ── */
{
  const cases = [[7, '早上'], [12, '中午'], [15, '下午'], [20, '晚上'], [2, '深夜']]
  for (const [h, want] of cases) {
    const sys = withFakeNow(h, 30, () => buildSystem(doc))
    const hasBlock = sys.includes('【现在几点】') && sys.includes('【时段铁律】')
    const hasPeriod = sys.includes(`（${want}）`)
    if (hasBlock && hasPeriod) ok(`${String(h).padStart(2, '0')}:30 的 system 里带了「${want}」的时间块`)
    else bad(`${String(h).padStart(2, '0')}:30 的 system 没带对时间块（时间块=${hasBlock} / 时段=${hasPeriod}）`)
  }
}

/* ── ② 时段边界 ── */
{
  const edges = [
    [4, 59, '深夜'], [5, 0, '早上'], [10, 59, '早上'], [11, 0, '中午'],
    [12, 59, '中午'], [13, 0, '下午'], [17, 59, '下午'], [18, 0, '晚上'],
    [22, 59, '晚上'], [23, 0, '深夜'], [0, 0, '深夜'],
  ]
  const wrong = edges.filter(([h, m, want]) => {
    const got = withFakeNow(h, m, () => periodOf())
    return got !== want
  })
  if (!wrong.length) ok(`时段边界 ${edges.length} 个点全对（5/11/13/18/23 各一刀）`)
  else bad(`时段边界错了 ${wrong.length} 个：${wrong.map(([h, m, w]) => `${h}:${m} 应=${w}`).join('、')}`)
}

/* ── ③ 深夜规则里必须点名「不许说晒太阳」── */
{
  const sys = withFakeNow(23, 40, () => buildSystem(doc))
  const night = sys.includes('不许') && /晒太阳/.test(sys) && sys.includes('深夜')
  if (night) ok('深夜的规则里点名了「不许说晒太阳」')
  else bad('深夜的规则里没提「晒太阳」')
  const noon = withFakeNow(12, 0, () => buildSystem(doc))
  if (noon.includes('午饭') && noon.includes('不许')) ok('中午的规则里提了「午饭」（该吃的时候就能说）')
  else bad('中午的规则没提午饭')
  // 直播场合也吃得到（观众问"主播在干嘛"同样不能穿帮）
  const liveSys = withFakeNow(2, 10, () => buildSystem(doc, { live: true }))
  if (liveSys.includes('【现在几点】') && liveSys.includes('深夜')) ok('直播间场合也带了时间块')
  else bad('直播间场合没带时间块')
}

/* ── ④ timeConflict 正反例 ── */
{
  const night = new RealDate(2026, 9, 28, 1, 0)
  const morning = new RealDate(2026, 9, 28, 8, 0)
  const afternoon = new RealDate(2026, 9, 28, 15, 0)
  const cases = [
    [night, '本鱼在晒太阳', true, '半夜说在晒太阳'],
    [night, '本鱼困了，该睡了', false, '半夜说困了'],
    [night, '早上好呀', true, '半夜说早上好'],
    [night, '别忘了吃午饭', true, '半夜提午饭'],
    [morning, '早上好呀主人', false, '早上说早上好'],
    [morning, '晚安，鱼要睡了', true, '早上说晚安'],
    [afternoon, '本鱼刚晒了会儿太阳', false, '下午说晒太阳'],
    [afternoon, '早饭吃了没', true, '下午提早饭'],
  ]
  const wrong = cases.filter(([d, t, want]) => Boolean(timeConflict(t, d)) !== want)
  if (!wrong.length) ok(`timeConflict ${cases.length} 个正反例全对`)
  else bad(`timeConflict 判错 ${wrong.length} 个：${wrong.map(([, t]) => `「${t}」`).join('、')}`)
}

/* ── ⑤ index.js 两道后置检查（剥注释再判，别被说明文字骗了）── */
{
  const raw = readFileSync(join(root, 'index.js'), 'utf8')
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  is(/periodOf,\s*timeConflict/.test(code), 'index.js 真 import 了 periodOf / timeConflict')
  is(/pet-brain\.mjs\?v=\d{2,}/.test(code), 'pet-brain 的 ESM 缓存版本号跟着加了（否则改了不生效）')
  // 文本聊天：冲突 ⇒ 重说一次 ⇒ 还冲突换人格兜底
  const chatSeg = code.slice(code.indexOf('const askOnce ='), code.indexOf('const askOnce =') + 3600)
  is(/timeConflict\(x\.say\)/.test(chatSeg), '文本聊天：查了「她说的这句话」跟时段冲不冲突')
  is(/重说一次/.test(chatSeg), '文本聊天：冲突就重说一次')
  is(/personaLine\('chat_fallback'/.test(chatSeg), '文本聊天：还冲突就换当前人格兜底句')
  // 直播评论回应：冲突当空回复，用原来的重试预算
  const liveSeg = code.slice(code.indexOf('let conflicts = 0'), code.indexOf('let conflicts = 0') + 1800)
  is(/timeConflict\(gotSay\)/.test(liveSeg), '直播回应：查了现编的回应')
  is(/continue/.test(liveSeg), '直播回应：冲突就走原来的重试（不额外加延迟）')
  is(/兜底句不能用/.test(code), '直播回应：兜底那条也再查一次')
}

/* ── ⑥ 预设池里不许有时段冲突的句子 ── */
{
  const BAN = ['晒太阳', '晒了会太阳', '吃午饭', '别忘了按时吃午饭', '早上好', '早安', '晚安', '早饭']
  const hits = []
  const scan = (label, arr) => {
    if (!Array.isArray(arr)) return
    for (const s of arr) if (typeof s === 'string') {
      const w = BAN.find((x) => s.includes(x))
      if (w) hits.push(`${label}：${s}`)
    }
  }
  for (const id of ['infp', 'entp', 'esfp', 'istj']) {
    const p = JSON.parse(readFileSync(join(root, 'personas', id + '.json'), 'utf8'))
    // ⚠️ hobbies（"晒太阳"是爱好，不是"正在做"）和 lines.sleep（只有真睡才用）不算
    scan(`${id}.danmaku`, p.danmaku)
    scan(`${id}.lines.danmaku`, p.lines && p.lines.danmaku)
    for (const k of ['reply', 'thanks', 'greet', 'care', 'careAll', 'chatter', 'giftThanks']) {
      scan(`${id}.live.${k}`, p.live && p.live[k])
    }
  }
  const common = JSON.parse(readFileSync(join(root, 'personas', 'live', 'phrases.json'), 'utf8'))
  for (const k of ['thanks', 'care', 'careAll', 'chatter', 'chatReply', 'storyLead', 'giftThanks']) {
    scan(`共用库.${k}`, common[k])   // stories 是故事（虚构），不查
  }
  if (!hits.length) ok('预设池（四个人格 + 共用库）没有时段冲突的句子')
  else bad(`预设池还有 ${hits.length} 条时段冲突：${hits.slice(0, 3).join(' | ')}`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('她知道现在几点了，不会再半夜晒太阳。')
