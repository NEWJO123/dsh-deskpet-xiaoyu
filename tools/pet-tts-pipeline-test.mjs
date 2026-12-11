/**
 * tools/pet-tts-pipeline-test.mjs —— 语音流水线（边播边合成 / 打断 / 不丢字）
 * ============================================================================
 * 2026-11-08 语音提速 Phase 3 的**真跑**验收。
 *
 * 改之前：整段话一次合成（2~8 秒）→ 才开始播；300 字回复还只念前 200 字。
 * 改之后：第一段先播，播的同时预取后两段；新的一句话进来立刻作废旧的。
 *
 * 这几条都**只能真跑**才知道对不对（grep 断言在这里毫无意义）：
 *   ① 长回复切段后**一个字都不丢**（拼回原文 === 原文）
 *   ② 第一段**先播**，不用等全部合成完
 *   ③ 播第一段时，后两段的请求**已经发出去了**（预取）
 *   ④ 预取和播放**共用同一份缓存** ⇒ 同一段只请求一次（否则预取白做）
 *   ⑤ 新的一句话进来 ⇒ 100ms 内旧语音停 + 旧队列清空（连发两句不叠音）
 *   ⑥ 第一声延迟有数（voiceStats.firstSoundMs），不是"感觉快了"
 *
 * 做法：把 pet.js 里那组语音函数**原样抠出来**，配假 fetch / 假 AudioContext 跑。
 *
 * 用法：node tools/pet-tts-pipeline-test.mjs
 * ============================================================================
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('语音流水线（边播边合成 / 打断 / 不丢字）\n')

/** 按花括号配对抠函数（字符串/模板串里的括号要跳过）
 *  ⚠️ 两个坑都踩过，别改回去：
 *   ① 名字边界要用 `(?<![A-Za-z0-9_$])`，否则 `playOneSegment(` 会被当成 `synthOneSegment(`
 *   ② **参数里可能有解构**（`synthOneSegment(text, { voice, pitch, rate })`）——
 *      不能直接 `indexOf('{')`，那样会从参数的花括号开始配对，
 *      抠出来只有半截签名（实测：59 个字符就结束，后续语法直接炸）。
 *      ⇒ 必须先跳过参数括号，再找函数体的 `{`。 */
function extractFunction(src, name) {
  const sig = new RegExp(`(?<![A-Za-z0-9_$])(?:async\\s+)?function\\s+${name}\\s*\\(`)
  const m = sig.exec(src)
  if (!m) return ''
  const start = m.index
  /* ① 先找到参数列表的右括号（配平圆括号，跳过字符串） */
  let i = src.indexOf('(', start)
  if (i < 0) return ''
  let paren = 0
  let quote = ''
  for (; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') { i++; continue }
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '(') paren++
    else if (c === ')') {
      paren--
      if (paren === 0) { i++; break }
    }
  }
  /* ② 再找函数体的 `{`，然后按花括号配对 */
  i = src.indexOf('{', i)
  if (i < 0) return ''
  let depth = 0
  quote = ''
  for (; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') { i++; continue }
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  return ''
}

const NEEDED_FN = ['splitSpeechParts', 'voiceOptOf', 'voiceCacheKey', 'voiceCacheTrim', 'voiceWithTimeout',
  'fetchVoiceAudio', 'prefetchVoice', 'concatAudioBuffers', 'synthOneSegment', 'speak', 'pumpVoice']
const NEEDED_CONST = ['SPEECH_END_RE', 'SPEECH_CLOSERS', 'SPEECH_COMMA', 'VOICE_FETCH_TIMEOUT_MS', 'VOICE_DECODE_TIMEOUT_MS']

const pieces = []
for (const n of NEEDED_CONST) {
  const m = new RegExp(`^\\s*const\\s+${n}\\s*=.*$`, 'm').exec(petjs)
  if (!m) bad(`抠不出常量 ${n}`)
  else pieces.push(m[0].trim())
}
for (const n of NEEDED_FN) {
  const src = extractFunction(petjs, n)
  if (!src) bad(`抠不出函数 ${n}`)
  else pieces.push(src)
}
if (fail) {
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(1)
}

/* ── 假环境：每次合成「耗时」可控，请求全部记录下来 ── */
const DUR = 200              // 每段假音频时长 200ms
const SYNTH_MS = 400         // 每段假合成耗时 400ms（比播放长，模拟真实）

function makeSandbox() {
  const log = {
    requests: [],            // 每次 /pet/tts 请求的 text
    starts: [],              // 每次 src.start() 的时间戳
    stops: 0,                // src.stop() 次数
    maxConcurrent: 0,
    /* ⭐ 用 **Set 记活跃音源**，不用计数器。
       第一版用 `concurrent++/--`，而 stop() 之后那个"兜底 setTimeout"也会再减一次
       ⇒ 计数器漂成负数 ⇒ maxConcurrent 恒 1 ⇒ 叠音根本测不出来（假测试）。
       用 Set 就是幂等的：同一个源无论被 stop 还是自然结束，删两次都一样。 */
    active: new Set(),
  }
  const sandbox = {
    console, Date, Math, Map, Set, Array, String, Number, JSON,
    URLSearchParams, setTimeout, clearTimeout,
    /* 假 fetch：记录请求、按 SYNTH_MS 延迟返回假 mp3 */
    fetch: (url) => {
      const u = new URL(String(url))
      const text = u.searchParams.get('text') || ''
      log.requests.push(text)
      return new Promise((resolve) => {
        setTimeout(() => resolve({
          headers: { get: () => 'audio/mpeg' },
          arrayBuffer: async () => new ArrayBuffer(4096),
        }), SYNTH_MS)
      })
    },
    AudioContext: class {
      constructor() { this.state = 'running'; this.destination = {} }
      createAnalyser() { return { fftSize: 1024, smoothingTimeConstant: 0, connect() { } } }
      resume() { }
      decodeAudioData() { return Promise.resolve({ duration: DUR / 1000 }) }
      /* ⚠️ 拼接（concatAudioBuffers）要真的建一个 AudioBuffer —— 不给 createBuffer
       *   它会走"降级返回第一段"的分支，测试就量不到拼接效果（第一版就栽在这）。 */
      createBuffer(channels, length, sampleRate) {
        const data = Array.from({ length: channels }, () => new Float32Array(length))
        return {
          numberOfChannels: channels, length, sampleRate,
          duration: length / sampleRate,
          getChannelData: (c) => data[c],
        }
      }
      createBufferSource() {
        const src = {
          buffer: null, onended: null,
          connect() { },
          start() {
            log.active.add(src)
            if (log.active.size > log.maxConcurrent) log.maxConcurrent = log.active.size
            log.starts.push(Date.now())
            setTimeout(() => {
              log.active.delete(src)
              if (src.onended) src.onended()
            }, DUR)
          },
          stop() {
            log.stops++
            log.active.delete(src)
            if (src.onended) src.onended()
          },
        }
        return src
      }
    },
    bubble: () => { },
    PRIO: { hint: 0, activity: 1, say: 3 },
    talkUntil: 0,
    voiceOn: true,
    voiceName: 'test',
    voiceProfile: null,
    curVoiceSrc: null,
    ttsApiBase: () => 'http://x',
    apiBase: () => 'http://x',
    ensureAudio: () => new sandbox.AudioContext(),
    analyser: null,
    /* 被抠出来的函数会改这些（必须放在沙箱里，不然改了看不见） */
    voiceQueue: [],
    voiceBusy: false,
    voiceBusySince: 0,
    voiceBusyMaxMs: 18000,
    voiceSession: 0,
    voiceSessionStartAt: 0,
    /* ⭐ 泵的世代号（打断时旧泵不许收尾，否则两段语音同时响） */
    voicePumpId: 0,
    VOICE_QUEUE_MAX: 32,
    VOICE_AUDIO_CACHE_MAX: 24,
    voiceAudioCache: new Map(),
    voiceStats: {
      played: 0, fails: 0, lastBytes: 0, lastMs: 0, rmsPeak: 0, envPeak: 0, curPeak: 0,
      firstSoundMs: 0, chunkCount: 0, cacheHits: 0, sessionId: 0, warned: false,
      stage: 'idle', stageSince: 0, lastError: '', fetchMs: 0,
    },
  }
  const ctx = vm.createContext(sandbox)
  vm.runInContext(pieces.join('\n\n'), ctx)
  return { sandbox, ctx, log }
}

/* ── 0. 根因：任何永远不返回的 Promise 都必须被超时兜住 ── */
{
  const { ctx } = makeSandbox()
  const okTimeout = await vm.runInContext(
    `voiceWithTimeout(new Promise(() => {}), 30, 'hang-test').then(() => false, (e) => /hang-test-timeout/.test(String(e && e.message)))`,
    ctx)
  if (okTimeout) ok('voiceWithTimeout 能兜住永不返回的请求（语音泵不会无限等）')
  else bad('voiceWithTimeout 没兜住挂起的 Promise —— 泵还会卡死')
}

/* ── 1. 切分：长回复一个字都不丢 ── */
{
  const { ctx } = makeSandbox()
  const long = '小鱼今天在窗边看云，风把窗帘吹起来又放下，她觉得这样的下午很适合说说话。'
    .repeat(4)
  const parts = vm.runInContext(`splitSpeechParts(${JSON.stringify(long)})`, ctx)
  if (parts.join('') === long) ok(`切分不丢字（${long.length} 字 → ${parts.length} 段）`)
  else bad('切分丢字了 —— 主人会听到缺句的话')
  if (parts.length >= 3) ok(`长回复切成 ${parts.length} 段（≥3，能边播边合成）`)
  else bad(`只切了 ${parts.length} 段`)
  if (Math.max(...parts.map((p) => p.length)) <= 70) ok('每段 ≤70 字')
  else bad('有段超过 70 字')
  /* 短句不许被切碎 */
  const short = vm.runInContext(`splitSpeechParts('在呀，我在。')`, ctx)
  if (short.length === 1) ok('短句不切（1 段）')
  else bad(`短句被切成 ${short.length} 段`)
}

/* ── 2. 第一段先播：不用等全部合成完 ── */
{
  const { sandbox, ctx, log } = makeSandbox()
  const long = '第一句话在这里。第二句话在这里。第三句话在这里。第四句话在这里。第五句话在这里。'
  const t0 = Date.now()
  vm.runInContext(`speak(${JSON.stringify(long)}, null, splitSpeechParts(${JSON.stringify(long)}))`, ctx)
  /* 等第一声出来 */
  const waitFirst = () => new Promise((resolve) => {
    const t = setInterval(() => { if (log.starts.length > 0) { clearInterval(t); resolve(Date.now() - t0) } }, 10)
    setTimeout(() => { clearInterval(t); resolve(-1) }, 8000)
  })
  const firstMs = await waitFirst()
  if (firstMs >= 0) ok(`第一声在 ${firstMs}ms 出来（一段合成 ${SYNTH_MS}ms，全部 5 段要 ${SYNTH_MS * 5}ms+）`)
  else bad('第一声一直没出来')
  /* 关键判据：第一声必须在"全部合成完"之前 —— 这就是边播边合成 */
  if (firstMs >= 0 && firstMs < SYNTH_MS * 3) ok(`第一声 ${firstMs}ms < ${SYNTH_MS * 3}ms ⇒ 没有等全部合成完`)
  else bad(`第一声 ${firstMs}ms 太晚 —— 还是"全合成完才播"`)
  if (log.requests.length >= 1) ok(`第一个请求已发出（${log.requests.length} 个）`)
  else bad('一个请求都没发')
}

/* ── 3. 预取：播第一段时后两段已经在合成 ── */
{
  const { sandbox, ctx, log } = makeSandbox()
  /* ⚠️ 两个坑都踩过，别改回去：
     ① 文本必须**真的会被切段**（前几版 69 字差一个字符，只切 1~2 段）
     ② 每段内容必须**不一样** —— 用 repeat 拼出来的文本切完三段一模一样，
        fetchVoiceAudio 按 text 去重 ⇒ 只发 1 个请求，测试会误判成"预取没生效"
        （其实那是正确的缓存行为）。
     ⇒ 用带序号的句子拼到 ~250 字（保证 ≥4 段），序号保证每段文本不同。 */
  const long = Array.from({ length: 10 }, (_, i) =>
    `第${i + 1}句说的是这一轮里第${i + 1}件事的具体情况，细节各不相同。`).join('')
  const parts = vm.runInContext(`splitSpeechParts(${JSON.stringify(long)})`, ctx)
  if (parts.length < 3) bad(`测试文本只切出 ${parts.length} 段（至少 3 段才测得出预取）`)
  else ok(`测试文本切出 ${parts.length} 段（够测预取）`)
  vm.runInContext(`speak(${JSON.stringify(long)}, null, ${JSON.stringify(parts)})`, ctx)
  /* 等到第一声 */
  await new Promise((resolve) => {
    const t = setInterval(() => { if (log.starts.length > 0) { clearInterval(t); resolve() } }, 10)
    setTimeout(() => { clearInterval(t); resolve() }, 5000)
  })
  await new Promise((r) => setTimeout(r, 80))     // 让预取的那一拍落地
  /* 开播那一刻应该已经发了：首段 1 个 + 预取 min(2, 剩余段数) 个 */
  const want = 1 + Math.min(2, parts.length - 1)
  if (log.requests.length >= want) ok(`开播时已经发了 ${log.requests.length} 个请求（首段 + 预取后 ${want - 1} 段）`)
  else bad(`开播时只有 ${log.requests.length} 个请求（应 ≥${want}）—— 预取没生效，段间会空等`)
  /* 预取不许无限打：一次最多 2 段 */
  if (log.requests.length <= want + 1) ok(`预取有上限（${log.requests.length} 个，不是一次把 ${parts.length} 段全打出去）`)
  else bad(`预取打太多（${log.requests.length} 个）—— 会撞 edge-tts 限流`)
  vm.runInContext('voiceSession++; voiceQueue = []', ctx)   // 收尾，别让定时器跑完整个用例
}

/* ── 4. 预取和播放共用缓存 ⇒ 同一段只请求一次 ── */
{
  const { sandbox, ctx, log } = makeSandbox()
  const parts = ['甲段。', '乙段。', '丙段。']
  vm.runInContext(`speak('甲段。乙段。丙段。', null, ${JSON.stringify(parts)})`, ctx)
  /* 等全部播完（3 段 × max(SYNTH_MS, DUR) + 余量） */
  await new Promise((resolve) => {
    const t = setInterval(() => {
      const q = vm.runInContext('voiceQueue.length', ctx)
      const b = vm.runInContext('voiceBusy', ctx)
      if (!q && !b) { clearInterval(t); resolve() }
    }, 30)
    setTimeout(() => { clearInterval(t); resolve() }, 12_000)
  })
  await new Promise((r) => setTimeout(r, 100))
  const counts = {}
  for (const t of log.requests) counts[t] = (counts[t] || 0) + 1
  const dup = Object.entries(counts).filter(([, n]) => n > 1)
  if (!dup.length) ok(`三段各只请求一次（共 ${log.requests.length} 个请求，没有重复）`)
  else bad(`有段被请求了多次：${JSON.stringify(dup)} —— 预取和播放没共用缓存`)
  const played = vm.runInContext('voiceStats.played', ctx)
  if (played === 3) ok('三段都真的播了')
  else bad(`只播了 ${played} 段（应为 3）`)
  if (log.maxConcurrent === 1) ok('播放始终串行（同时最多 1 段在放）')
  else bad(`同时有 ${log.maxConcurrent} 段在放 —— 叠音了`)
}

/* ── 5. 打断：新的一句话立刻作废旧语音 ── */
{
  const { sandbox, ctx, log } = makeSandbox()
  const first = '这是很长的一句话。它有很多段。第一段。第二段。第三段。第四段。'
  vm.runInContext(`speak(${JSON.stringify(first)}, null, splitSpeechParts(${JSON.stringify(first)}))`, ctx)
  /* 等第一声 */
  await new Promise((resolve) => {
    const t = setInterval(() => { if (log.starts.length > 0) { clearInterval(t); resolve() } }, 10)
    setTimeout(() => { clearInterval(t); resolve() }, 5000)
  })
  const reqBefore = log.requests.length
  const t0 = Date.now()
  /* 新的一句话（interrupt） */
  vm.runInContext(`speak('新的一句话。', null, null, { interrupt: true })`, ctx)
  const ms = Date.now() - t0
  const qLen = vm.runInContext('voiceQueue.length', ctx)
  if (qLen <= 1) ok(`新的一句进来后队列只剩 ${qLen} 段（旧的清掉了）`)
  else bad(`队列里还有 ${qLen} 段旧内容 —— 会拖尾念完上一句`)
  if (log.stops >= 1) ok('正在放的旧语音被 stop() 掉了（不叠音）')
  else bad('旧语音没被 stop —— 会和新的一句叠在一起')
  if (ms < 100) ok(`打断在 ${ms}ms 内完成（≤100ms）`)
  else bad(`打断用了 ${ms}ms（>100ms）`)
  /* 旧 session 的段不许再发请求 */
  await new Promise((r) => setTimeout(r, 150))
  const late = log.requests.slice(reqBefore).filter((t) => first.includes(t) && !'新的一句话。'.includes(t))
  if (!late.length) ok('旧那轮的段没有再发合成请求（省了 2~3 秒白工）')
  else bad(`旧那轮还在发请求：${JSON.stringify(late.slice(0, 2))}`)
  vm.runInContext('voiceSession++; voiceQueue = []', ctx)
}

/* ── 6. 首声延迟有数（voiceStats.firstSoundMs） ── */
{
  const { sandbox, ctx } = makeSandbox()
  vm.runInContext(`speak('只有一句。', null, ['只有一句。'])`, ctx)
  await new Promise((resolve) => {
    const t = setInterval(() => {
      if (vm.runInContext('voiceStats.firstSoundMs', ctx) > 0) { clearInterval(t); resolve() }
    }, 10)
    setTimeout(() => { clearInterval(t); resolve() }, 5000)
  })
  const first = vm.runInContext('voiceStats.firstSoundMs', ctx)
  if (first > 0) ok(`voiceStats.firstSoundMs = ${first}ms（验收有数字，不靠感觉）`)
  else bad('firstSoundMs 没记 —— 验收时没法证明快了')
  const cc = vm.runInContext('voiceStats.chunkCount', ctx)
  if (cc === 1) ok('chunkCount 记了段数（1）')
  else bad(`chunkCount=${cc}（应为 1）`)
  vm.runInContext('voiceSession++; voiceQueue = []', ctx)
}

/* ── 7. 语音关掉时完全不出声（只动嘴） ── */
{
  const { sandbox, ctx, log } = makeSandbox()
  vm.runInContext('voiceOn = false', ctx)
  vm.runInContext(`speak('关掉语音时不该出声。', null, null)`, ctx)
  await new Promise((r) => setTimeout(r, 200))
  if (!log.requests.length && !log.starts.length) ok('语音关着 ⇒ 一个请求都不发、一个音都不放（只做口型）')
  else bad(`语音关着还在请求/播放（请求 ${log.requests.length}，播放 ${log.starts.length}）`)
}

/* ── 8. 打断后：旧那轮卡在合成里的段醒来，不许出声、也不许把新一代的泵状态清掉 ── */
{
  /* 真会发生的时序（这是**两个**不同的 bug，都要测）：
     ① 长回复第 1 段还在合成（fetch 挂着）
     ② 主人又发一句 ⇒ 打断：session++、队列清空、voiceBusy=false、叫新泵（pumpId=2）
        新泵开始播新那句的第 1 段
     ③ 旧那段的 fetch 这时才返回 ⇒
        bug A：它不认过期 ⇒ **冒出半句旧话**
        bug B：它的 finally 把 voiceBusy 清成 false 并再叫一次 pumpVoice ⇒
               第三个泵起来 ⇒ 和新泵**同时放** ⇒ 叠音
     ⇒ 所以新那一句**必须也是多段**（否则队列空，bug B 咬不住 —— 前几版就是栽在这，
        把守卫删掉照样绿，假测试）。
     ⚠️ 旧 fetch 必须在打断**之后**才放行，否则测不到"醒来"这一刻。 */
  const slow = makeSandbox()
  let releaseOld = null
  slow.sandbox.fetch = (url) => {
    const text = new URL(String(url)).searchParams.get('text') || ''
    slow.log.requests.push(text)
    if (text.indexOf('旧话') === 0) {
      return new Promise((resolve) => {
        releaseOld = () => resolve({
          headers: { get: () => 'audio/mpeg' },
          arrayBuffer: async () => new ArrayBuffer(4096),
        })
      })
    }
    return new Promise((resolve) => setTimeout(() => resolve({
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(4096),
    }), 20))
  }
  const oldText = '旧话第一段内容在这里，它会被打断掉不该出声。'
  /* 新那句：**三段**（保证旧泵醒来时队列非空，bug B 才暴露得出来） */
  const newParts = [
    '新话第一段内容在这里。',
    '新话第二段内容在这里。',
    '新话第三段内容在这里。',
  ]
  vm.runInContext(`speak(${JSON.stringify(oldText)}, null, [${JSON.stringify(oldText)}])`, slow.ctx)
  await new Promise((r) => setTimeout(r, 30))      // 让它真的发出旧请求并挂住
  if (typeof releaseOld !== 'function') bad('旧请求没挂住（测试构造失败）')
  /* 打断：新的一句（三段） */
  vm.runInContext(`speak('新话第一段内容在这里。新话第二段内容在这里。新话第三段内容在这里。', null, ${JSON.stringify(newParts)}, { interrupt: true })`, slow.ctx)
  await new Promise((r) => setTimeout(r, 120))     // 新的先播起来
  const startsBeforeRelease = slow.log.starts.length
  if (!startsBeforeRelease) bad('新那句没开播（测试构造失败）')
  /* 现在才放行旧的那一段 —— 它必须放弃（bug A）而且不许搅乱泵（bug B） */
  try { releaseOld() } catch { /* 已经不需要了 */ }
  /* 等新那句剩下的段全播完（这期间旧泵的 finally 一定会跑） */
  await new Promise((r) => setTimeout(r, 700))
  const startsAfter = slow.log.starts.length
  /* bug A：旧段不许出声。新那句 3 段 ⇒ 总共正好 3 次 start。 */
  if (startsAfter === 3) ok(`旧段醒来后没有出声（全程 ${startsAfter} 次开播 = 新那句的 3 段）`)
  else if (startsAfter === startsBeforeRelease) bad(`新那句剩下的段没播（只 ${startsAfter} 次）`)
  else bad(`旧段醒来还是播了（${startsBeforeRelease} → ${startsAfter} 次，应为 3）—— 会冒出半句旧话`)
  /* bug B：不许叠音 */
  if (slow.log.maxConcurrent === 1) ok('打断全程只有 1 段在放（旧泵醒来没抢着播）')
  else bad(`打断后有 ${slow.log.maxConcurrent} 段同时在放 —— 旧泵把 voiceBusy 清掉了，叠音了`)
  vm.runInContext('voiceSession++; voiceQueue = []', slow.ctx)
}

/* ── 9. 长文本走 synthOneSegment（三段播报 / 重要信息播报那两条路）──
 *  /pet/tts 现在不再静默截断（>300 字如实报错），而这两条路的文本长度
 *  不受我们控制（观众评论、相声台词、播报正文）⇒ 必须自己切开、分别合成、
 *  再拼回一段，否则那两条路会突然"没声音"。 */
{
  const { sandbox, ctx, log } = makeSandbox()
  /* 假 AudioBuffer 要带 getChannelData（拼接要用） */
  const mkBuf = (dur) => {
    const len = Math.round(44100 * dur)
    return {
      duration: dur, length: len, numberOfChannels: 1, sampleRate: 44100,
      getChannelData: () => new Float32Array(len),
    }
  }
  const ac = new sandbox.AudioContext()
  ac.decodeAudioData = () => Promise.resolve(mkBuf(DUR / 1000))
  sandbox.ensureAudio = () => ac
  const longText = Array.from({ length: 6 }, (_, i) => `播报第${i + 1}段内容各不相同，凑出长文本。`).join('')
  const parts = vm.runInContext(`splitSpeechParts(${JSON.stringify(longText)})`, ctx)
  if (parts.length < 2) bad(`长文本没被切段（${parts.length} 段，测试构造失败）`)
  else ok(`长文本切成 ${parts.length} 段（走多段合成路）`)
  const buf = await vm.runInContext(
    `synthOneSegment(${JSON.stringify(longText)}, { voice: 'v' })`, ctx)
  if (buf && buf.duration > 0) ok(`synthOneSegment 拼回一段音频（时长 ${buf.duration.toFixed(2)}s = ${parts.length} 段之和）`)
  else bad('synthOneSegment 没拼出音频：' + JSON.stringify(buf))
  /* 每段都真的请求了（不是只合成第一段） */
  const asked = log.requests.filter((t) => longText.includes(t))
  if (asked.length >= parts.length) ok(`${parts.length} 段都发了合成请求（${asked.length} 个）`)
  else bad(`只发了 ${asked.length} 个请求（应 ≥${parts.length}）—— 长文本会被截断`)
  /* 没有一段超过后端 300 字上限 */
  if (log.requests.every((t) => t.length <= 300)) ok('每段都在后端 300 字上限内（不会被 /pet/tts 拒绝）')
  else bad('有段超过 300 字 —— 后端会如实报错，那条路就没声音了')
  vm.runInContext('voiceSession++; voiceQueue = []', ctx)
}

/* ── 10. 页面兜底切分必须跟后端 lib/pet-tts.mjs **同一套规则** ──
 * 两份不一致的话：后端切好的段和页面兜底切的段不一样 ⇒ 缓存 key 对不上、
 * 预取全白做，而且这种不一致**完全看不出来**（不会报错，只是慢）。 */
{
  const { splitSpeechText } = await import('../lib/pet-tts.mjs')
  const { ctx } = makeSandbox()
  const cases = [
    '一整天基本就趴在你屏幕边上。你修桌宠插件的时候在 DeepSeek 里一条条跑检查命令，我就跟着看。',
    '短句。',
    '没有标点的长串'.repeat(12),
    '他说：「好呀。」然后走了……真的走了。',
    '第一段\n第二段\n第三段',
    '',
  ]
  let diff = 0
  for (const c of cases) {
    const a = splitSpeechText(c)
    const b = vm.runInContext(`splitSpeechParts(${JSON.stringify(c)})`, ctx)
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      diff++
      bad(`切分不一致：后端 ${JSON.stringify(a).slice(0, 60)} vs 页面 ${JSON.stringify(b).slice(0, 60)}`)
    }
  }
  if (!diff) ok(`页面兜底切分跟后端规则完全一致（${cases.length} 组用例逐字相同）`)
  /* 首段都要短 */
  const long = '一整天基本就趴在你屏幕边上。你修桌宠插件的时候在 DeepSeek 里一条条跑检查命令，我就跟着看，看不懂也看着；'
  const pageParts = vm.runInContext(`splitSpeechParts(${JSON.stringify(long)})`, ctx)
  if (pageParts[0] && pageParts[0].length <= 26) ok(`页面切出来的首段也只有 ${pageParts[0].length} 字（第一声快）`)
  else bad(`页面首段 ${pageParts[0] && pageParts[0].length} 字（>26）`)
}

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ 边播边合成、不丢字、能打断`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
