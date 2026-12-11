/**
 * tools/pet-danmaku-persona-test.mjs —— 直播间弹幕**跟着人格换**
 * ============================================================================
 * 主人原话（2026-10-28）：
 *   「切换人格了，直播间的弹幕，也要符合人设换，当前预设的是infp，
 *     你现在先弄毒舌模式的弹幕」
 *
 * ## 真因（上一版留下的口子）
 *   直播间模式的弹幕池读的是 **共用库** personas/live/phrases.json
 *   （60 句，全员同一套"嗯嗯，小鱼看到啦～"）⇒
 *   切到 ENTP 毒舌本鱼，弹幕还是那套软话 ⇒ **人格白切**。
 *
 * ## 这个测试守什么（真跑，不是数文本）
 *   把 pet.js 里的 `danmakuPhrasePool()` / `nextDanmakuPhrase()` 抠出来，
 *   在沙箱里换成**不同人格**跑，看**实际飘出来的字**：
 *   ① 每个人格只飘**自己 live 段**的话（一条都不许串到共用库）
 *   ② 直播模式下飘的字里**没有"主人"**（那是对主人说的）
 *   ③ ENTP 飘的是**毒舌本鱼**的话，不是小鱼的软话
 *   ④ 中途换人格 + 倒袋子 ⇒ 下一条就是**新人格**的话（不用等旧袋子飘完）
 *
 * ## 反向验证
 *   把 pet.js 里 `hasPersonaLive` 那段改回"只读共用库" ⇒ ①②③ 全红。
 *
 * 用法：node tools/pet-danmaku-persona-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('直播间弹幕跟人格走（真跑弹幕池）\n')

const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
const liveDoc = JSON.parse(readFileSync(join(root, 'personas', 'live', 'phrases.json'), 'utf8'))
const IDS = ['infp', 'entp', 'esfp', 'istj']
const personas = {}
for (const id of IDS) personas[id] = JSON.parse(readFileSync(join(root, 'personas', id + '.json'), 'utf8'))

/* ── 抠出要跑的函数（跟页面里一模一样的那几个） ── */
const grab = (re, name) => {
  const m = petjs.match(re)
  if (!m) { console.log(`抠不出 ${name}`); process.exit(1) }
  return m[0]
}
const liveFn = grab(/function liveDocCache\(\) \{[\s\S]*?\n\}/, 'liveDocCache')
const poolFn = grab(/function danmakuPhrasePool\(\) \{[\s\S]*?\n\}/, 'danmakuPhrasePool')
const nextFn = grab(/function nextDanmakuPhrase\(\) \{[\s\S]*?\n\}/, 'nextDanmakuPhrase')

/** 页面里"当前人格档案"的唯一来源就是 personaDoc() ⇒ 沙箱里换它 */
const makeCtx = (personaId, mode = 'live') => {
  const sandbox = {
    console, JSON, Date, Math, Set, Map,
    subtitleMode: mode,
    state: { persona: personaId, cfg: {} },
    personas,
    personaDoc: () => personas[personaId],
    stateRead: () => ({ liveDoc }),
    liveDocCacheVal: null,
    liveDocCacheKey: '',
    window: { innerWidth: 1440 },
  }
  const ctx = vm.createContext(sandbox)
  vm.runInContext(`
    var dmPhraseBag = [];
    var dmStats = { emitted: 0, dropped: 0, phrases: 0, rounds: 0, lastAt: 0, bagSize: 0 };
    ${liveFn}
    ${poolFn}
    ${nextFn}
  `, ctx)
  return ctx
}

/** 飘 N 条 */
const fly = (ctx, n) => vm.runInContext(`
  (function () {
    var out = [];
    for (var i = 0; i < ${n}; i++) { var t = nextDanmakuPhrase(); if (t) out.push(t); }
    return out;
  })()
`, ctx)

/** 这个人格**应该**飘的那些话：live 段里那几组短句（页面认的同一套 key） */
const expectPool = (p) => {
  const l = p.live || {}
  const out = []
  for (const k of ['reply', 'thanks', 'care', 'greet', 'careAll']) {
    const a = l[k]
    if (Array.isArray(a)) for (const s of a) if (s) out.push(String(s))
  }
  return [...new Set(out.filter((s) => s.length <= 25))]
}

/* ── ① 每个人格：飘出来的每一条都得是**它自己的**话 ── */
for (const id of IDS) {
  const ctx = makeCtx(id)
  const out = fly(ctx, 240)
  const want = new Set(expectPool(personas[id]))
  const alien = out.filter((t) => !want.has(t))
  const missing = [...want].filter((t) => !out.includes(t))
  if (out.length && !alien.length && !missing.length) {
    ok(`${id}：飘的 ${new Set(out).size} 句全是它自己 live 段的（共 ${want.size} 句，一条不漏）`)
  } else {
    bad(`${id}：串味 ${alien.length} 条 / 漏掉 ${missing.length} 条` +
      (alien.length ? `（例：「${alien[0]}」）` : ''))
  }
}

/* ── ② 直播模式下一条"主人"都不许有 ── */
{
  let hits = []
  for (const id of IDS) {
    const out = fly(makeCtx(id), 120)
    hits = hits.concat(out.filter((t) => t.includes('主人')))
  }
  if (!hits.length) ok('四个人格的直播弹幕里都没有"主人"')
  else bad(`直播弹幕里还有 ${hits.length} 条带"主人"：${hits.slice(0, 2).join(' | ')}`)
}

/* ── ③ ENTP（毒舌）不能飘成小鱼的软话 ── */
{
  const entpOut = fly(makeCtx('entp'), 120)
  const infpPool = new Set(expectPool(personas.infp))
  const soft = entpOut.filter((t) => infpPool.has(t))
  const roast = entpOut.filter((t) => /本鱼|就这|哼|行吧|哟|勉强|算你/.test(t))
  if (!soft.length && roast.length) {
    ok(`ENTP 飘的是毒舌本鱼的话（${new Set(entpOut).size} 句，无一句 INFP 的软话）`)
  } else {
    bad(`ENTP 弹幕串到 INFP 的软话 ${soft.length} 条` +
      (soft.length ? `（例：「${soft[0]}」）` : '') + ` / 毒舌句 ${roast.length} 条`)
  }
  // 共用库那套（"嗯嗯，小鱼听着呢～"）一个字都不许进来
  const commonPool = new Set()
  for (const k of ['chatReply', 'thanks', 'care', 'careAll']) {
    const a = liveDoc[k]
    if (Array.isArray(a)) for (const s of a) if (s) commonPool.add(String(s))
  }
  const mixed = entpOut.filter((t) => commonPool.has(t) && !expectPool(personas.entp).includes(t))
  if (!mixed.length) ok('共用话术库没混进 ENTP 的弹幕池（人格不再白切）')
  else bad(`共用库混进来 ${mixed.length} 条：${mixed.slice(0, 2).join(' | ')}`)
}

/* ── ④ 中途换人格：倒掉袋子 ⇒ 下一条就是新人格的话 ── */
{
  const ctx = makeCtx('infp')
  const before = fly(ctx, 20)
  const infpPool = new Set(expectPool(personas.infp))
  // 页面收到新人格档案后做的事：换 personaDoc + 倒空洗牌袋（resetDanmakuPhrases 的第一步）
  const after = vm.runInContext(`
    (function () {
      personaDoc = function () { return personas.entp; };
      state.persona = 'entp';
      dmPhraseBag = [];
      var out = [];
      for (var i = 0; i < 60; i++) { var t = nextDanmakuPhrase(); if (t) out.push(t); }
      return out;
    })()
  `, ctx)
  const entpPool = new Set(expectPool(personas.entp))
  const alien = after.filter((t) => !entpPool.has(t))
  const wasOld = before.filter((t) => infpPool.has(t)).length
  if (!alien.length && wasOld) {
    ok('换人格 + 倒袋子 ⇒ 飘的立刻全是新人格的话（不用等旧袋飘完）')
  } else {
    bad(`换人格后还飘着旧人格的话 ${alien.length} 条` +
      (alien.length ? `（例：「${alien[0]}」）` : '') + ` / 换之前是旧人格 ${wasOld} 条`)
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('切人格 ⇒ 直播间弹幕跟着换人。')
