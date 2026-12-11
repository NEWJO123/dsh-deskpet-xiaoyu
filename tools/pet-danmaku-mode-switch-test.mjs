/**
 * tools/pet-danmaku-mode-switch-test.mjs —— **真跑**：切模式 ⇒ 实际飘出来的字变了
 * ============================================================================
 * 主人 2026-10-26 当场抓到的两个现象：
 *   ① 「我现在点了直播间模式，为什么还有**主人的字眼**」
 *   ② 「点击选项就能**完全不见了**」
 *
 * ## 为什么之前那版测试没抓到
 *   之前只把 `danmakuPhrasePool()` **静态抠出来**跑 ⇒ 验的是"池子对不对"。
 *   ⚠️ 但**真实运行路径**上还有一层：洗牌袋 `dmPhraseBag`。
 *      换池子不换袋子 ⇒ 切了模式还在飘**旧袋子**里的句子
 *      ⇒ ①"还是主人的字眼" ② 等旧袋子飘完才换新的 ⇒ 中间像"没了"。
 *   ⇒ 这份测试**模拟真实运行**：有袋子、有队列、切模式、
 *      然后**采样实际会飘出去的句子**（走 nextDanmakuPhrase 那条路）。
 *
 * ## 判据
 *   ① 普通模式 ⇒ 飘的句子里**有**"主人"（那是对主人说的）
 *   ② 不重置袋子（= bug 的样子）⇒ 切了模式还会飘旧的（复现 bug）
 *   ③ 重置袋子 ⇒ **立刻**飘新那套，且一个"主人"都没有
 *   ④ 切回普通 ⇒ 又飘回她自己的话
 *   ⑤ 代码里必须真的调 resetDanmakuPhrases()
 *
 * 用法：node tools/pet-danmaku-mode-switch-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('切模式 ⇒ 实际飘出来的字（真跑）\n')

/* ⚠️ 统一成 LF：下面的函数切片用 `\n}\n` 找结尾。
   Windows 上编辑器可能写成 CRLF，不归一化就切不出来（2026-11-10 踩过）。 */
const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8').replace(/\r\n/g, '\n')
const liveDoc = JSON.parse(readFileSync(join(root, 'personas', 'live', 'phrases.json'), 'utf8'))
const infp = JSON.parse(readFileSync(join(root, 'personas', 'infp.json'), 'utf8'))

/* ── 抠出要跑的函数 ── */
const grab = (re, name) => {
  const m = petjs.match(re)
  if (!m) { console.log(`抠不出 ${name}`); process.exit(1) }
  return m[0]
}
const poolFn = grab(/function danmakuPhrasePool\(\) \{[\s\S]*?\n\}/, 'danmakuPhrasePool')
const nextFn = grab(/function nextDanmakuPhrase\(\) \{[\s\S]*?\n\}/, 'nextDanmakuPhrase')
const liveFn = grab(/function liveDocCache\(\) \{[\s\S]*?\n\}/, 'liveDocCache')

/* ── 沙箱（模拟真实运行：有袋子、有队列） ── */
const sandbox = {
  console, JSON, Date, Math, Set, Map,
  subtitleMode: 'normal',
  state: { persona: 'infp', cfg: {} },
  /* ⭐ 2026-11-11：页面把"她在干嘛"从 curActivity 拆成了 factText/factAt
   *   （curActivity 只留"她说过的话"）。弹幕池读的是 factText，
   *   所以沙箱要跟着页面真实的全局变量走，否则抠出来的函数一跑就 ReferenceError。 */
  curActivity: '', curActivityAt: 0,
  factText: '', factAt: 0,
  PERSONAS: {
    infp: {
      danmaku: infp.danmaku,
      idle: infp.lines.idle, watch: infp.lines.watch, run: infp.lines.run,
      error: infp.lines.error, feed: infp.lines.feed, sleep: infp.lines.sleep,
    },
  },
  personaDoc: () => infp,
  stateRead: () => ({ liveDoc }),
  liveDocCacheVal: null,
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

/** 模拟"飘 N 条"：走 nextDanmakuPhrase，取 N 个 */
const fly = (n) => vm.runInContext(`
  (function () {
    var out = [];
    for (var i = 0; i < ${n}; i++) { var t = nextDanmakuPhrase(); if (t) out.push(t); }
    return out;
  })()
`, ctx)

/** 直接看整套池子（确定性判据，不靠随机抽样碰运气） */
const pool = () => vm.runInContext('danmakuPhrasePool()', ctx)

/** 切模式（resetBag=false = bug 的样子：只换池子不换袋子） */
const switchTo = (mode, resetBag) => vm.runInContext(`
  (function () {
    subtitleMode = ${JSON.stringify(mode)};
    ${resetBag ? 'dmPhraseBag = [];' : ''}
    return true;
  })()
`, ctx)

/* ── ① 普通模式：有"主人" ── */
{
  switchTo('normal', true)
  const p = pool()
  if (p.length && p.some((t) => String(t).includes('主人'))) ok('普通模式整套池子是她对主人说的话')
  else bad('普通模式池子里没有"主人" ⇒ 对主人说的话变了味道')
  /* 仍要真跑 20 条：② 的 bug 复现靠它把袋子填成旧那套句子。
   * 判据不看抽样 —— 池子有 49 条，抽 20 条会偶发全避开"主人"，那是假失败。 */
  fly(20)
}

/* ── ② 不重置袋子（= bug 的样子）⇒ 还会飘旧的 ── */
{
  switchTo('live', false)
  const out = fly(20)
  const hits = out.filter((t) => t.includes('主人'))
  if (hits.length) ok(`（复现 bug）不重置袋子 ⇒ 切了模式还在飘旧的 ${hits.length}/20 条`)
  else bad('没复现出 bug ⇒ 这个测试抓不到真问题')
}

/* ── ③ 重置袋子 ⇒ 立刻是新的 ── */
{
  switchTo('live', true)
  const out = fly(20)
  const hits = out.filter((t) => t.includes('主人'))
  if (!hits.length) ok('重置袋子后 ⇒ 直播间模式飘的没有"主人"')
  else bad(`重置袋子了还有 ${hits.length} 条带"主人"：${hits.slice(0, 2).join(' | ')}`)
  const gotNew = out.some((t) => /小鱼|观众|故事/.test(t))
  if (gotNew) ok(`飘的确实是新那套：「${out[0]}」`)
  else bad(`飘的不是新那套：「${out[0]}」`)
}

/* ── ④ 切回普通 ⇒ 又回到她自己的话 ── */
{
  switchTo('normal', true)
  const p = pool()
  if (p.length && p.some((t) => String(t).includes('主人'))) ok('切回普通 ⇒ 池子又回到她自己的话')
  else bad('切回普通没换回来')
  fly(20)
}

/* ── ⑤ 代码里必须真的重置袋子 ── */
{
  const setMode = petjs.match(/function setSubtitleMode[\s\S]*?\n}/)
  if (!setMode) bad('找不到 setSubtitleMode')
  else {
    /* ⚠️ 要**去掉注释**再查 —— 注释里也写着 resetDanmakuPhrases()，
     *   反向验证时把代码那行注释掉，测试照样通过（假摆设）。 */
    const code = setMode[0]
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    if (/resetDanmakuPhrases\(\)/.test(code)) {
      ok('setSubtitleMode 里调了 resetDanmakuPhrases()（切模式会重置袋子）')
    } else bad('setSubtitleMode 没重置袋子 ⇒ 切模式后还在飘旧的')
  }

  const reset = petjs.match(/function resetDanmakuPhrases[\s\S]*?\n}/)
  if (!reset) bad('找不到 resetDanmakuPhrases')
  else {
    const body = reset[0]
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    if (/dmPhraseBag = \[\]/.test(body)) ok('resetDanmakuPhrases 把洗牌袋倒空了')
    else bad('resetDanmakuPhrases 没倒空袋子')
    if (/dmQueue\.length = 0/.test(body)) ok('resetDanmakuPhrases 也清了队列（旧模式的排队）')
    else bad('resetDanmakuPhrases 没清队列')
    /* ⭐ 2026-11-10 主人：「我不喜欢预设」——换人格/切模式只清旧句，不再补罐头话。 */
    if (!/nextDanmakuPhrase\(\)/.test(body)) ok('resetDanmakuPhrases 只清不补（不再铺预设）')
    else bad('resetDanmakuPhrases 还在铺预设台词')
  }
}

/* ── ⑥ 🔴 另两条飘弹幕的路（**这才是"放着放着又变回去"的真凶**）──
 *   speakViaDanmaku（她的回话切片）+ chatDanmakuReact（短评）
 *   ⚠️ 这两条**不走 danmakuPhrasePool()** ⇒ 切模式对它们无效
 *      ⇒ 屏幕上过一会儿又冒出"主人…"（主人 2026-10-26 当场报的）。
 *   ⇒ 直播间模式下：前者改飘直播那套、后者不飘。
 */
/* ══════════════════════════════════════════════════════════════════════
   🔴🔴 2026-10-27 主人：「弹幕联动的功能你也弄丢了，不仅是回我的话，
      屏幕里会飘回我的话，好几个方向，之前你就做到了，现在没了」

   ## 原来这段断言守的是**错的设计**（我上一版就是这么写的）
     · 直播间模式 ⇒ **不许**调 speakViaDanmaku（怕飘出"主人…"）
     · 直播间模式 ⇒ **不许**飘短评
     ⇒ 结果：一旦切到直播间模式，**她的话就再也不飘了**，
       屏幕上只剩一句干巴巴的随机台词。主人说的"弄丢了"就是这个。

   ## 正确做法（现在守这个）
     "不许飘主人"这件事，靠**换称呼**解决（liveSafe），不是靠"不飘"。
     ⇒ 直播间模式：
        · speakViaDanmaku **要飘**（她的话切片，好几个方向）
        · 短评 **也要飘**
        · 只是都先过 liveSafe 把"主人"换掉
        · 再加一条直播那套的氛围台词（不替代上面两个）
   ══════════════════════════════════════════════════════════════════════ */
{
  const sayIt = petjs.match(/function sayIt[\s\S]*?\n\}/)
  if (!sayIt) bad('找不到 sayIt')
  else {
    const code = sayIt[0].replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

    /* ① 她的话必须飘（所有模式都飘）—— 不能再用 if/else 二选一 */
    if (/speakViaDanmaku\(/.test(code)) ok('sayIt 里她的话会飘（speakViaDanmaku 在）')
    else bad('sayIt 里没有 speakViaDanmaku ⇒ 她的话不飘了（弹幕联动丢了）')

    /* ② 直播间模式要用 liveSafe 洗掉"主人"，而不是"干脆不飘" */
    if (/liveSafe\(/.test(code)) ok('直播间模式用 liveSafe 换称呼（不是不飘）')
    else bad('直播间模式没洗称呼 ⇒ 要么飘出"主人"、要么整条不飘')

    /* ③ 直播那套氛围台词**额外**加一条，不是替代 */
    if (/pushLiveDanmakuText\(t2\)/.test(code)) ok('直播间模式额外飘一条氛围台词（不替代她的话）')
    else bad('直播间模式没有氛围台词了')

    /* ④ 短评也要飘（好几个方向）—— 不许再被 subtitleMode 整条挡掉 */
    if (/opt\.chatReact\) \{/.test(code) && /chatDanmakuReact\(/.test(code)) {
      ok('短评在所有模式下都飘（好几个方向）')
    } else bad('短评被挡掉了 ⇒ 少了"好几个方向"那部分')
    if (/subtitleMode !== 'live'/.test(code)) {
      bad('还有 "subtitleMode !== live" 这种整条挡掉的老写法')
    } else ok('没有再把直播间模式整条挡掉的老写法')
  }
  // 直播那套必须有推弹幕的函数（而且它要真的入队）
  const push = petjs.match(/function pushLiveDanmakuText[\s\S]*?\n}/)
  if (!push) bad('缺 pushLiveDanmakuText')
  else {
    const code = push[0].replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    if (/dmQueue\.push/.test(code)) ok('pushLiveDanmakuText 里确实进了 dmQueue（弹幕会飘）')
    else bad('pushLiveDanmakuText 里没有 dmQueue.push ⇒ 弹幕不会飘')
  }
}

/* ══════════════════════════════════════════════════════════════════════
   🔴 2026-10-27 主人：「你把观众用的气泡弄没了」
   观众评论进来时，原来只有"飘弹幕 + 悬头顶"两条路，
   **气泡里什么都不显示** ⇒ 主人看不到"观众说了什么"。
   ══════════════════════════════════════════════════════════════════════ */
{
  const h = petjs.match(/function handleLiveEvent[\s\S]*?\n\}/)
  if (!h) bad('找不到 handleLiveEvent')
  else {
    const code = h[0].replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    // ⭐ 2026-10-28 深夜 主人定的分工：观众的话只走悬停条，不进气泡
    //    （小鱼气泡是她自己的话 —— 上一版把「观众：xxx」塞进气泡，被主人抓了）
    if (!/showViewerBubble|bubbleRaw\(/.test(code)) ok('观众评论不写进她的气泡（观众气泡 = 悬停条）')
    else bad('还有往她气泡里写观众评论的代码（跟悬停条重复，占她的位置）')
    if (/pinViewerComment\(/.test(code)) ok('要回的评论悬停在她头顶（观众气泡 = 悬停条）')
    else bad('悬停条没了 ⇒ 观众说的话没地方显示')
  }
}

/* ══════════════════════════════════════════════════════════════════════
   🔴 2026-10-27 主人确认过的定义：「她回你一句话之后，弹幕上还会飘
   好几条她自己的吐槽、感想」—— 这就是 chatDanmakuReact（2~4 条短评）。
   两条路都必须有它。
   ══════════════════════════════════════════════════════════════════════ */
{
  const sayItFns = []
  // ① 主人打字聊天那条路
  const sendAt = petjs.indexOf('async function chatSend(')
  const send = petjs.slice(sendAt, petjs.indexOf('\n}\n', sendAt))
  if (/sayIt\(reply, \{[^}]*chatReact/.test(send)) ok('主人聊天 ⇒ 她的回应带短评（chatReact）')
  else bad('主人聊天没有 chatReact ⇒ 她不吐槽了')

  // ② 观众评论那条路（pumpLiveSpeaker）
  const spkAt = petjs.indexOf('function pumpLiveSpeaker(')
  const spk = petjs.slice(spkAt, petjs.indexOf('\n}\n', spkAt))
  if (/sayIt\(text, \{[^}]*chatReact/.test(spk)) ok('观众评论的回应也带短评（chatReact）')
  else bad('观众评论的回应没有 chatReact ⇒ 直播间模式下她不吐槽')
  // 但她这句话的**切片**不飘（评论原文已经飘过了，不必复述）
  if (/viaDanmaku: false/.test(spk)) ok('她这句的切片不飘（评论原文已经飘过，不重复）')
  else bad('她这句又切片飘了一遍 ⇒ 重复')

  // ③ 短评池里的"主人"必须被挡在直播间模式外
  const nextAt = petjs.indexOf('function nextChatDm(')
  const nextFn = petjs.slice(nextAt, petjs.indexOf('\n}\n', nextAt))
  if (/subtitleMode === 'live' && \/主人\//.test(nextFn)) {
    ok('直播间模式过滤掉带"主人"的短评（那是她对主人说的）')
  } else bad('直播间模式还会飘"主人…"的短评 ⇒ 对着观众喊主人')
}

/* ══════════════════════════════════════════════════════════════════════
   🔴 2026-10-27 主人：「我输入的她回答的都没飘在字幕上」
   真因：泵**永远取队头** `dmQueue[0]`，而队列里永远有预设台词
   （一空就自动补货）⇒ 她的话排在后面，永远轮不到。
   ══════════════════════════════════════════════════════════════════════ */
{
  const pumpAt = petjs.indexOf('function pumpDanmaku(')
  const pumpRaw = petjs.slice(pumpAt, petjs.indexOf('\n}\n', pumpAt))
  /* ⚠️ 必须先剥注释再判 —— 我的注释里**引用了**旧的 `dmQueue[0]` 写法
     （讲解"原来是取队头"），不剥的话断言会命中注释，假红。 */
  const pump = pumpRaw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
  if (/if \(it\.strong\)/.test(pump)) ok('泵会优先挑 strong（她说的话）发')
  else bad('泵还是取队头 ⇒ 她的话被预设台词挡在后面')
  if (!/dmQueue\[0\]/.test(pump)) ok('不再固定取队头了')
  else bad('还在取队头（dmQueue[0]）⇒ 她的话排不上')
  // 她的话入队时必须是 strong
  const svAt = petjs.indexOf('function speakViaDanmaku(')
  const sv = petjs.slice(svAt, petjs.indexOf('\n}\n', svAt))
  if (/strong: true/.test(sv)) ok('她说的话入队时标了 strong: true')
  else bad('她的话没标 strong ⇒ 优先发无从判断')
  // ⭐ 2026-11-11：预设弹幕恢复（只用于调试）；队列空时按 dmAutoFill 补预设
  if (/nextDanmakuPhrase\(\)/.test(pump) && /dmAutoFill/.test(pump)) ok('泵在开启预设时自动补台词（调试用）')
  else bad('泵没有按 dmAutoFill 补预设')
  if (/if \(!dmQueue\.length\)/.test(pump)) ok('队列空有明确处理')
  else bad('队列空处理丢了')
}

/* ══════════════════════════════════════════════════════════════════════
   🔴🔴 2026-10-27 主人反复报「弹幕还是没有联动」——**最终真因**
   `startDanmakuPump()` 原来只在「弹幕层本来是关着的」那条分支里调，
   而局域弹幕正常开着时 display==='block' ⇒ 那个分支不进
   ⇒ **泵从来没启动**（或早被 stop 掉）⇒ 推队列后永远发不出去。
   ══════════════════════════════════════════════════════════════════════ */
{
  const svAt = petjs.indexOf('function speakViaDanmaku(')
  const sv = petjs.slice(svAt, petjs.indexOf('\n}\n', svAt))
  /* 判据：startDanmakuPump 必须**不在** wasOff 的 if 里面 ——
     也就是它在 `if (wasOff) {…}` 之外还有一次无条件调用。 */
  const pumpCalls = (sv.match(/startDanmakuPump\(\)/g) || []).length
  if (pumpCalls >= 2) ok('speakViaDanmaku 里有无条件启动泵（不止 wasOff 那条）')
  else bad('泵只在 wasOff 分支里启动 ⇒ 弹幕开着时泵根本不跑，联动永远出不来')

  const crAt = petjs.indexOf('function chatDanmakuReact(')
  const cr = petjs.slice(crAt, petjs.indexOf('\n}\n', crAt))
  if (/if \(sent\) startDanmakuPump\(\)/.test(cr)) ok('chatDanmakuReact 也无条件启动泵')
  else bad('短评那条路泵也没跑 ⇒ 短评推队列后发不出去')
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 2026-11-11：预设弹幕恢复（调试用）——右键有开关，泵按 dmAutoFill 补。
   ══════════════════════════════════════════════════════════════════════ */
{
  if (/act: 'danmaku-preset-off'/.test(petjs)) ok('右键弹幕二级有「关闭预设弹幕」（调试用）')
  else bad('没有预设关闭项')
  if (/act: 'danmaku-preset-on'/.test(petjs)) ok('右键弹幕二级有「恢复预设弹幕」')
  else bad('没有恢复预设项')
  if (/function setPresetDanmaku\(/.test(petjs)) ok('有 setPresetDanmaku 切换函数')
  else bad('没有预设切换函数')

  const sdAt = petjs.indexOf('function setDanmakuMode(')
  const sdRaw = petjs.slice(sdAt, petjs.indexOf('\n}\n', sdAt))
  const sd = sdRaw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
  if (/dmAutoFill = !presetDmOff/.test(sd)) ok('开弹幕时按预设开关决定是否补预设（调试可开）')
  else bad('没有按预设开关算 dmAutoFill')
  if (!/dmAutoFill \? 6 : 0/.test(sd)) ok('开门不再一次性铺 6 条预设台词（由泵按需补）')
  else bad('还在一次性铺预设台词')
}

/* ══════════════════════════════════════════════════════════════════════
   🔴🔴 2026-10-27 主人：「？我让你添加在什么地方你添加了吗，我的需求是什么」
   —— 我第一版加进了 `index.html` 的兜底菜单，而主人用的是 **WPF 原生菜单**
   （`AreDefaultContextMenusEnabled = false` ⇒ 页面内菜单根本不弹）
   ⇒ 必须加在 `PetHost.cs` 的 `addSub("弹幕", …)` 那个**二级菜单**里。
   ══════════════════════════════════════════════════════════════════════ */
{
  const host = readFileSync(join(root, 'tools/pet-host/PetHost.cs'), 'utf8')
  const key = 'addSub("弹幕"'
  const at = host.indexOf(key)
  if (at < 0) bad('PetHost.cs 里找不到 addSub("弹幕") —— 原生菜单结构变了')
  else {
    // 只取这个 addSub 的那一段（到下一个 addSub 或分号结束）
    const rest = host.slice(at)
    const end = Math.min(
      rest.indexOf('addSub("字幕模式"') > 0 ? rest.indexOf('addSub("字幕模式"') : 2000,
      2000
    )
    const seg = rest.slice(0, end)
    if (/danmaku-preset-off/.test(seg)) ok('原生菜单的「弹幕」二级里有"关闭预设弹幕"')
    else bad('原生菜单里没有 ⇒ 主人右键看不到（这正是被指出的错）')
    if (/danmaku-preset-on/.test(seg)) ok('原生菜单里有"恢复预设弹幕"')
    else bad('原生菜单里没有恢复项 ⇒ 关了开不回来')
  }
  // ✔ 要反映当前状态
  if (/PresetDanmakuOff \? " ✔"/.test(host)) ok('菜单会用 ✔ 标出当前状态')
  else bad('菜单不标当前状态 ⇒ 主人看不出现在是开还是关')
  // 宿主要从状态文件读这个值
  if (/PresetDanmakuOffFromState/.test(host)) ok('宿主会从状态文件读开关值')
  else bad('宿主读不到开关值 ⇒ ✔ 永远标错')
}

/* ══════════════════════════════════════════════════════════════════════
   🔴🔴 2026-10-27 主人：「我点了，还是又很多弹幕飘着」
   真因：**四个地方**都在补预设台词，我只堵了一个。
   ══════════════════════════════════════════════════════════════════════ */
{
  /* ① /api/deskpet/state 必须返回这个字段 —— 页面轮询读的是它，
        只加进 writeWinState 的话页面永远读到 undefined（我第一版就这样）。 */
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  const stAt = idx.indexOf("'/api/deskpet/state'")
  const stSeg = stAt > 0 ? idx.slice(stAt, stAt + 1200) : ''
  if (/danmakuPresetOff:\s*Boolean\(cfg\.petDanmakuPresetOff\)/.test(stSeg)) {
    ok('/state 接口返回 danmakuPresetOff（页面读的是这个）')
  } else bad('/state 没返回这个字段 ⇒ 页面永远读到 undefined，开关白点')
  // writeWinState 也要有（宿主推送用）
  if (/danmakuPresetOff:\s*Boolean\(cfg\.petDanmakuPresetOff\)/.test(idx)) {
    ok('窗口状态文件里也带这个字段')
  } else bad('窗口状态文件没带')
  /* ② DEFAULTS 里必须有 —— normalize 只遍历它，没有就直接丢 */
  if (/petDanmakuPresetOff:\s*false/.test(idx)) ok('DEFAULTS 里有这个键（normalize 才认）')
  else bad('DEFAULTS 里没有 ⇒ saveCfg 会把它丢掉（这就是"点不动"的真因）')
  /* ③ 预设恢复（调试用）：允许 pump 按 dmAutoFill 补预设 */
  const pumpFn = petjs.match(/function pumpDanmaku[\s\S]*?\n\}/)
  if (pumpFn && /nextDanmakuPhrase\(\)/.test(pumpFn[0]) && /dmAutoFill/.test(pumpFn[0])) ok('pumpDanmaku 按开关补预设（调试用）')
  else bad('pumpDanmaku 没按开关补预设')
  if (!/dmAutoFill \? 6 : 0/.test(petjs)) ok('setDanmakuMode 不再一次性铺 6 条预设')
  else bad('还在一次性铺 6 条预设')
  if (/function setPresetDanmaku/.test(petjs)) ok('有 setPresetDanmaku（预设开关可用）')
  else bad('没有 setPresetDanmaku')

  /* ④ 全屏弹幕窗：预设跟状态同步，且能被宿主即时推 */
  const dm = readFileSync(join(root, 'tools', 'pet-page', 'danmaku.html'), 'utf8')
  if (/let presetOff = false/.test(dm)) ok('全屏窗预设默认交给状态（不写死关闭）')
  else bad('全屏窗预设还写死，开关永远无效')
  if (/j\.danmakuPresetOff/.test(dm) && /window\.__dmSetPreset\s*=/.test(dm)) {
    ok('全屏窗读 danmakuPresetOff，且有 __dmSetPreset 即时入口')
  } else {
    bad('全屏窗没接 danmakuPresetOff / __dmSetPreset')
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('切模式 ⇒ 飘的字立刻就换了。')
