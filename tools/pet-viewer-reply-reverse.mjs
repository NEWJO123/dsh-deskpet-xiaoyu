/**
 * tools/pet-viewer-reply-reverse.mjs —— 反证脚本（只在本机跑，不发布）
 * 把新加的断言逐条**故意弄坏**，确认测试会变红。
 * 红的才是真断言；绿的是假绿（注释里抄了需求、或者窗口截偏了）。
 */
import { readFileSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const PET = join(root, 'tools/pet-page/pet.js')
const DKH = join(root, 'tools/pet-page/danmaku.html')
const HOST = join(root, 'tools/pet-host/PetHost.cs')

function runTest() {
  try {
    const out = execFileSync(process.execPath, [join(root, 'tools/pet-viewer-reply-test.mjs')], { encoding: 'utf8' })
    return { code: 0, out }
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout || '') }
  }
}

function reds(out) {
  return out.split('\n').filter((l) => l.includes('❌')).map((l) => l.trim())
}

/** 跑一次反证：改文件 → 跑测试 → 恢复 */
function reverse(label, file, from, to) {
  const bak = file + '.revbak'
  copyFileSync(file, bak)
  try {
    const src = readFileSync(file, 'utf8')
    if (!src.includes(from)) {
      console.log(`\n⚠️  反证「${label}」找不到目标片段，跳过（这不代表通过）`)
      return
    }
    writeFileSync(file, src.replace(from, to), 'utf8')
    const r = runTest()
    const red = reds(r.out)
    console.log(`\n── 反证：${label}`)
    if (!red.length) console.log('   🔴 一条都没红 ⇒ 这条断言是假的')
    else for (const l of red) console.log('   ' + l)
  } finally {
    copyFileSync(bak, file)
    /* ⚠️ 备份必须删掉。留在仓库里会变成 `.revbak` 垃圾文件
       （我第一版就留了 4 个，`git status` 里一眼看见）——
       这脚本是给发布包用的，不能自己往里丢东西。 */
    try { unlinkSync(bak) } catch { }
  }
}

console.log('观众评论悬停 —— 反证（故意弄坏，看测试会不会红）')

// 基线：先确认现在是全绿
{
  const r = runTest()
  const red = reds(r.out)
  console.log(`\n基线：${red.length ? '有红（先修好再反证）' : '全绿'}`)
  if (red.length) { for (const l of red) console.log('   ' + l); process.exit(1) }
}

// ① 删掉"她答完"那一拍
reverse(
  '① 删掉「她答完这条评论」的 releasePin',
  PET,
  "try { releasePin('她答完这条评论') } catch { /* 悬停层没开就算了 */ }",
  ''
)

// ② 去掉"认哪一句"
reverse(
  '② pendingPinSay === s → 只判真值（谁说完都放）',
  PET,
  'if (pendingPinSay && pendingPinSay === s) {',
  'if (pendingPinSay) {'
)

// ③ 悬停改成"有 dmText 就悬"（不再看 needReply）
reverse(
  '③ if (dmText && needReply) → if (dmText)',
  PET,
  'if (dmText && needReply) {',
  'if (dmText) {'
)

// ④ 悬停放在飘之前（把"先飘后悬"弄反）
reverse(
  '④ 把悬停挪到飘之前（顺序反了）',
  PET,
  `  if (dmText && canFloat) {`,
  `  if (dmText && needReply) { pinViewerComment(dmText, { gift: ev?.kind === 'gift' }) }
  if (dmText && canFloat) {`
)

// ⑤ 进场结束不固化（它就一直飞到屏幕外，不停）
reverse(
  '⑤ animationend 不再固化位置（不停住）',
  PET,
  "if (e.animationName === 'pinIn') { try { bakePinStop(el) } catch { } }",
  ''
)

// ⑥ 全屏窗 spawn 不再返回布尔
reverse(
  '⑥ spawn 不返回 true（队列永远不知道发出去了）',
  DKH,
  '    seq++\n    return true',
  '    seq++'
)

// ⑦ 宿主不转发给全屏窗
reverse(
  '⑦ 宿主不把评论转给全屏窗',
  HOST,
  'window.__dmViewer && window.__dmViewer(',
  'window.__dmViewerXXX && window.__dmViewerXXX('
)

// ⑧ 页面在全屏模式下不发消息
reverse(
  '⑧ 页面全屏模式下不发 pet:viewer:',
  PET,
  "'pet:viewer:'",
  "'pet:viewerXXX:'"
)

// ⑨ 记账挪到 sayIt 之后（顺序反了）
reverse(
  '⑨ 把 pendingPinSay 记账挪到 sayIt 之后',
  PET,
  `  if (pinBusy) pendingPinSay = text
  // 字幕 + 嘴型 + 语音（弹幕那句已经推过了，不重复）
  sayIt(text, { speed: 40, viaDanmaku: false })`,
  `  sayIt(text, { speed: 40, viaDanmaku: false })
  if (pinBusy) pendingPinSay = text`
)

/* ══════════════════════════════════════════════════════════════════════
   时序那一套（pet-pin-timing-test.mjs）的四个致命点
   ══════════════════════════════════════════════════════════════════════ */
function runTiming() {
  try {
    const out = execFileSync(process.execPath, [join(root, 'tools/pet-pin-timing-test.mjs')], { encoding: 'utf8' })
    return { code: 0, out }
  } catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') } }
}

function reverseTiming(label, from, to) {
  const bak = PET + '.revbak2'
  copyFileSync(PET, bak)
  try {
    const src = readFileSync(PET, 'utf8')
    if (!src.includes(from)) { console.log(`\n⚠️  时序反证「${label}」找不到片段，跳过`); return }
    writeFileSync(PET, src.replace(from, to), 'utf8')
    // 自检：替换真的发生了吗？没有的话"不红"是假的（我踩过）
    const after = readFileSync(PET, 'utf8')
    if (after === src) { console.log(`\n⚠️  时序反证「${label}」替换没生效（文件没变）⇒ 这条结论作废`); return }
    if (process.env.REV_DEBUG) {
      console.log('  [dbg] 删掉的三行还在吗 gone=' + after.includes('clearTimeout(el.__pinGoneTimer)'))
    }
    const r = runTiming()
    const red = reds(r.out)
    console.log(`\n── 时序反证：${label}`)
    if (!red.length) console.log('   🔴 一条都没红 ⇒ 这条断言是假的')
    else for (const l of red) console.log('   ' + l)
  } finally {
    copyFileSync(bak, PET)
    try { unlinkSync(bak) } catch { }
  }
}

/* ⓐ 这条反证已经**撤掉** ——
   原本想验"停住时不撤动画会怎样"，实测：把那行删掉，测试依然全绿
   （pumpPin 进场时就设过同一个值）。一条弄坏了也不红的断言等于没有，
   ⇒ 测试里已经去掉它，这里也不再假装能验。
   真正咬得住停住的是下面三条（ⓑ 位置 / ⓒ 出场动画 / ⓓ 叫下一条）。 */

reverseTiming(
  'ⓑ 停住位置算错（会看到跳一下）',
  '  el.style.left = `${Math.max(6, (vw - w) / 2)}px`     // 停位 = 屏幕正中',
  '  el.style.left = `${vw}px`     // 停位 = 屏幕正中'
)

reverseTiming(
  'ⓒ 放走时用进场动画（会弹回右边重飞）',
  "  el.style.animationName = 'pinOut'",
  "  el.style.animationName = 'pinIn'"
)

reverseTiming(
  'ⓓ 出场后不叫下一条（排队永远上不去）',
  '    // 队列里还有人等着上头顶 ⇒ 接着来\n    pumpPin()',
  '    // 队列里还有人等着上头顶 ⇒ 接着来'
)

reverseTiming(
  'ⓔ 复用元素时不清旧计时器（新评论会凭空消失）',
  /* ⚠️ 这里删的是 pumpPin 里那三行。
     注意 releasePin 里也有 `clearTimeout(el.__pinGoneTimer)` ——
     所以如果测试写成"跑一遍看新评论会不会消失"，删了这三行**依然全绿**
     （releasePin 顺手把那 timer 杀了）⇒ 那是假断言。
     ⇒ 测试已改成直接查源码"pumpPin 里有没有这三行" ⇒ 删了必红。 */
  `  clearTimeout(el.__pinGoneTimer)
  clearTimeout(el.__pinBakeTimer)
  clearTimeout(el.__pinHoldTimer)
  el.textContent = item.text`,
  `  el.textContent = item.text`
)

/* ══════════════════════════════════════════════════════════════════════
   2026-10-27 主人反馈三件事 —— 反证
   ══════════════════════════════════════════════════════════════════════ */
reverse(
  '⑩ 观众评论退回"跟她的话一样快"（主人说太快）',
  PET,
  `  const dur = item.viewer
    ? Math.min(20_000, Math.max(9_000, dist / 0.55))
    : (item.strong ? 6800 : (7 + Math.random() * 4) * 1000)`,
  `  const dur = item.strong ? 6800 : (7 + Math.random() * 4) * 1000`
)

reverse(
  '⑪ 气泡又不管语音了（语音没念完就藏）',
  PET,
  `        if (voiceOn && (voiceBusy || voiceQueue.length) && waited < 30_000) {
          bubbleTimer = setTimeout(hideWhenQuiet, 400)
          return
        }`,
  `        if (false) { return }`
)

reverse(
  '⑫ 悬停条进场又变回"一闪而过"',
  PET,
  '  const inDur = Math.min(1.3, Math.max(0.85, el.__pinInX / 950))',
  '  const inDur = Math.min(1.2, Math.max(PIN_IN, el.__pinInX / 1400))'
)

reverse(
  '⑬ 全屏观众评论时长写死 7~11 秒（1080p 上会快 5 倍）',
  DKH,
  `    const dur = (opt && opt.text)
      ? Math.min(20_000, Math.max(9_000, dist / 0.55))
      : (7 + Math.random() * 4) * 1000`,
  `    const dur = (7 + Math.random() * 4) * 1000`
)

reverse(
  '⑭ 待念的又变回"队列+覆盖"? —— 改成 push 追加（就又开始积压）',
  PET,
  '    liveNextSay = sayText',
  '    liveNextSay += sayText'
)

reverse(
  '⑮ 取走之后不清空（同一条会被念两遍）',
  PET,
  "  const text = liveNextSay\n  liveNextSay = ''",
  '  const text = liveNextSay'
)

reverse(
  '⑮ 气泡切换又变成"等 6 秒才换下一句"',
  PET,
  `      if (!speakNextIfAny()) {
        bubbleTimer = setTimeout(hideWhenQuiet, 6000)
      }`,
  `      bubbleTimer = setTimeout(hideWhenQuiet, 6000)`
)

reverse(
  '⑯ sayIt 被调用两次（她一句话说两遍）',
  PET,
  `  const wasPinned = pinBusy
  if (wasPinned) pendingPinSay = text
  // 字幕 + 嘴型 + 语音（弹幕那句已经推过了，不重复）
  sayIt(text, { speed: 40, viaDanmaku: false })`,
  `  const wasPinned = pinBusy
  if (wasPinned) pendingPinSay = text
  // 字幕 + 嘴型 + 语音（弹幕那句已经推过了，不重复）
  sayIt(text, { speed: 40, viaDanmaku: false })
  sayIt(text, { speed: 40, viaDanmaku: false })`
)

reverseTiming(
  'ⓕ 出场后不叫下一条（第二次永远出不来）',
  '    // 队列里还有人等着上头顶 ⇒ 接着来\n    pumpPin()',
  '    // 队列里还有人等着上头顶 ⇒ 接着来'
)

/* ══════════════════════════════════════════════════════════════════════
   2026-10-27 主人实测三条（改完没生效）—— 反证
   ══════════════════════════════════════════════════════════════════════ */
reverse(
  '⑰ 放走不等语音（字冒完就飞走 —— 主人报的"没念完评论就消失"）',
  PET,
  `          if (voiceBusy || voiceQueue.length) {
            bubbleTimer = setTimeout(finishPin, 300)
            return
          }`,
  `          // 故意不等语音`
)

reverse(
  '⑱ 碎碎念不出声（退回静态显示）',
  PET,
  `      sayIt(text, { speed: 52, chatter: true })`,
  `      bubbleRaw(text, 0, PRIO.activity)`
)

reverse(
  '⑲ 轮询开关挪回字幕模式同步之前（页面刚起来轮询不开）',
  PET,
  `  if (subtitleMode === 'live') setLivePolling(true)
  else setLivePolling(false)
}, 2000)`,
  `}, 2000)`
)

reverse(
  '⑳ mouthFromChar 又因为 voiceOn 提前 return（有声音、嘴不动）',
  PET,
  `  if (MOUTH_PAUSE_RE.test(ch)) {
    // 气口：合嘴一拍（用 talkHold 压住随机张嘴，见 frame 里那段）
    mouthHoldUntil = Date.now() + 90`,
  `  if (voiceOn) return
  if (MOUTH_PAUSE_RE.test(ch)) {
    // 气口：合嘴一拍（用 talkHold 压住随机张嘴，见 frame 里那段）
    mouthHoldUntil = Date.now() + 90`
)

reverse(
  '㉑ 主循环又改成"语音开着就什么都不做"',
  PET,
  `  if (nowMs < mouthHoldUntil) {
    talkTgt = 0                                  // 气口：合嘴
  } else if (nowMs > talkUntil) {
    talkTgt = 0                                  // 她没在说话 ⇒ 闭嘴
  }
  talkV += (talkTgt - talkV) * Math.min(1, dt * 22)`,
  `  if (voiceOn && audioCtx && analyser) {
    // 故意跳过一次
  } else if (nowMs < mouthHoldUntil) {
    talkTgt = 0
  } else if (nowMs > talkUntil) {
    talkTgt = 0
  }
  talkV += (talkTgt - talkV) * Math.min(1, dt * 22)`
)

reverse(
  '㉒ 碎碎念去重退回"只记一句"（隔几句又会念第二遍）',
  PET,
  `  if (activityRecentlySpoken(text)) {
    try { window.__petLog && window.__petLog('activity 跳过（最近念过）：' + text.slice(0, 16)) } catch { }
    return
  }`,
  `  // 故意退回只记一句`
)

reverse(
  '㉓ 判重挪到念之后（等于没防）',
  PET,
  `  if (activityRecentlySpoken(text)) {
    try { window.__petLog && window.__petLog('activity 跳过（最近念过）：' + text.slice(0, 16)) } catch { }
    return
  }
  /* 只在"她嘴上空着"的时候念 —— 这条是新加的核心。 */
  if (!busy && !tooLong) {
    try {
      sayIt(text, { speed: 52, chatter: true })
      markActivitySpoken(text)`,
  `  /* 只在"她嘴上空着"的时候念 —— 这条是新加的核心。 */
  if (!busy && !tooLong) {
    try {
      sayIt(text, { speed: 52, chatter: true })
      markActivitySpoken(text)
      if (activityRecentlySpoken(text)) return`
)

console.log('\n反证跑完（每次都已恢复原文件）')
