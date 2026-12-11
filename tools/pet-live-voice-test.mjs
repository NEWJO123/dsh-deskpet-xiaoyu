/**
 * tools/pet-live-voice-test.mjs —— 「每次输入要等上一条语音说完」**真跑一遍**
 * ============================================================================
 * 主人原话（2026-10-26）：
 *   「…我们自己自带弹幕跟语音输入输出呀，**注意每次输入要等上一条语音说完**」
 *
 * ## 为什么不用 grep 断言
 *   之前那条断言是"pet.js 里有没有 voiceBusy 这个词"——
 *   反向验证时把锁去掉它**居然没红**（因为别处也有这个词）⇒ 假摆设。
 *   ⇒ 改成**真跑**：把 pet.js 里的 speak/pumpVoice 原样抠出来，
 *     在沙箱里喂 3 句话，量"同一时刻最多一句在放"。
 *
 * ## 怎么量
 *   抠出来的 pumpVoice 用的是浏览器 API（fetch / AudioContext）——
 *   我们在沙箱里造**假的**：
 *     · fetch ⇒ 返回一段假的 MP3 字节
 *     · AudioContext ⇒ 造一个假的，decodeAudioData 给你一个"时长 300ms"的 buffer，
 *       createBufferSource().start() 之后 300ms 触发 onended
 *   ⇒ 于是能真看出：3 句话是不是**排队**放的，还是叠着放的。
 *
 * ## 判据
 *   · 同时在放的语音**最多 1 句**（这是主人点名的）
 *   · 3 句**总时长 ≈ 3 × 300ms**（串行），而不是 ≈ 300ms（并行）
 *   · 放完第 1 句之后第 2 句才开始（不是一起开始）
 *
 * ⚠️ 2026-11-08 语音提速后，speak() 会调 splitSpeechParts / fetchVoiceAudio 等一串
 *    新函数 ⇒ 这里改成**按花括号配对抠出整组函数**（不再用一条正则），
 *    免得改一次 pet.js 就得改一次测试。
 *
 * 用法：node tools/pet-live-voice-test.mjs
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

console.log('「每次输入要等上一条语音说完」真跑一遍\n')

/**
 * 从源码里抠出一个函数（按**花括号配对**，不是正则）。
 * pet.js 里的函数内部有字符串/模板串里的花括号，这里做了跳过处理。
 * ⚠️ 两个坑都踩过，别改回去：
 *   ① 名字边界要用 `(?<![A-Za-z0-9_$])`，否则 `playOneSegment(` 会被当成 `synthOneSegment(`
 *   ② **参数里可能有解构**（`synthOneSegment(text, { voice, pitch, rate })`）——
 *      不能直接 `indexOf('{')`，那样会从参数的花括号开始配对，
 *      抠出来只有半截签名（实测：59 个字符就结束，后续语法直接炸）。
 *      ⇒ 必须先跳过参数括号，再找函数体的 `{`。
 */
export function extractFunction(src, name) {
  const sig = new RegExp(`(?<![A-Za-z0-9_$])(?:async\\s+)?function\\s+${name}\\s*\\(`)
  const m = sig.exec(src)
  if (!m) return ''
  const start = m.index
  /* ① 先配平圆括号，跳过参数列表（里面可能有解构的花括号） */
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
  /* ② 再找函数体的 `{`，按花括号配对 */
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

/* ── 1. 抠出语音相关的函数（speak/pumpVoice + 它们依赖的那几个） ── */
const NEEDED = ['splitSpeechParts', 'voiceOptOf', 'voiceCacheKey', 'voiceCacheTrim', 'voiceWithTimeout',
  'fetchVoiceAudio', 'prefetchVoice', 'speak', 'pumpVoice']
/* 这些是函数依赖的**顶层常量**（切分规则 / 缓存上限）。不抠出来就会 ReferenceError。 */
const NEEDED_CONSTS = ['SPEECH_END_RE', 'SPEECH_CLOSERS', 'SPEECH_COMMA', 'VOICE_FETCH_TIMEOUT_MS', 'VOICE_DECODE_TIMEOUT_MS']
const parts = {}
for (const n of NEEDED) {
  const src = extractFunction(petjs, n)
  if (!src) bad(`抠不出 ${n}（pet.js 改了？）`)
  else parts[n] = src
}
for (const n of NEEDED_CONSTS) {
  const re = new RegExp(`^\\s*const\\s+${n}\\s*=.*$`, 'm')
  const m = re.exec(petjs)
  if (!m) { bad(`抠不出常量 ${n}`); continue }
  parts['const_' + n] = m[0].trim()
}
if (Object.keys(parts).length !== NEEDED.length + NEEDED_CONSTS.length) {
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(1)
}

/* ── 2. 造沙箱（假的浏览器 API） ── */
const DUR = 300            // 假音频时长 300ms
let concurrent = 0        // 此刻在放的语音数
let maxConcurrent = 0     // 峰值

const sandbox = {
  console,
  Date,
  Math,
  Map,
  Set,
  Array,
  String,
  Number,
  URLSearchParams,
  setTimeout,
  clearTimeout,
  // 假 fetch：给一段假 MP3
  fetch: async () => ({
    headers: { get: () => 'audio/mpeg' },
    arrayBuffer: async () => new ArrayBuffer(4096),
  }),
  // 假 AudioContext
  AudioContext: class {
    constructor() { this.state = 'running'; this.destination = {} }
    createAnalyser() { return { fftSize: 1024, smoothingTimeConstant: 0, connect() { } } }
    resume() { }
    decodeAudioData() {
      return Promise.resolve({ duration: DUR / 1000 })
    }
    createBufferSource() {
      return {
        buffer: null,
        onended: null,
        connect() { },
        start() {
          concurrent++
          if (concurrent > maxConcurrent) maxConcurrent = concurrent
          setTimeout(() => {
            concurrent--
            if (this.onended) this.onended()
          }, DUR)
        },
        stop() { concurrent--; },
      }
    }
  },
  // 页面里那些用得到但这里用不到的
  bubble: () => { },
  talkUntil: 0,
  /* ⭐ 2026-11-08：pumpVoice/speak 现在还要读这些（语音提速引入的） */
  voiceStats: {
    played: 0, fails: 0, lastBytes: 0, lastMs: 0, rmsPeak: 0, envPeak: 0, curPeak: 0,
    firstSoundMs: 0, chunkCount: 0, cacheHits: 0, sessionId: 0, warned: false,
    stage: 'idle', stageSince: 0, lastError: '', fetchMs: 0,
  },
  voiceSession: 0,
  voiceSessionStartAt: 0,
  voiceBusySince: 0,
  voiceBusyMaxMs: 18000,
  /* ⭐ 泵的世代号（打断时旧泵不许收尾，否则两段语音同时响） */
  voicePumpId: 0,
  VOICE_QUEUE_MAX: 32,
  VOICE_AUDIO_CACHE_MAX: 24,
  voiceAudioCache: new Map(),
  voiceQueue: [],
  voiceBusy: false,
  voiceOn: true,
  voiceName: 'test',
  voiceProfile: null,
  curVoiceSrc: null,
  PRIO: { hint: 0, activity: 1, say: 3 },
  apiBase: () => 'http://x',
  /* pumpVoice 走 ttsApiBase（直连 DSH，绕开 PetHost 单线程代理） */
  ttsApiBase: () => 'http://x',
  /* ensureAudio 是页面里造 AudioContext 的函数 —— 这里给个假的：返回带 analyser 的假 ctx。 */
  ensureAudio: () => new sandbox.AudioContext(),
  analyser: null,
  DUR,
}

const ctx = vm.createContext(sandbox)
vm.runInContext(Object.values(parts).join('\n\n'), ctx)

/* ── 3. 喂 3 句话，看是不是串行 ── */
const run = vm.runInContext(`
  (async () => {
    const t0 = Date.now();
    speak('第一句');
    speak('第二句');
    speak('第三句');
    // 等三句都放完（3 × 300ms + 余量）
    while (voiceQueue.length > 0 || voiceBusy) {
      await new Promise(r => setTimeout(r, 20));
    }
    await new Promise(r => setTimeout(r, DUR + 200));
    return { elapsed: Date.now() - t0, played: voiceStats.played };
  })
()`, ctx)

const res = await run

console.log(`  放完 3 句用了 ${res.elapsed}ms（每句 ${DUR}ms）`)
console.log(`  峰值同时在放：${maxConcurrent} 句`)

/* ── 4. 判据 ── */
if (res.played === 3) ok('三句都念了')
else bad(`只念了 ${res.played} 句（应为 3）`)

if (maxConcurrent === 1) ok('同一时刻只有 1 句在放 ⇒ 上一句念完才放下一句')
else bad(`同时有 ${maxConcurrent} 句在放 ⇒ 叠着念了，主人要的「等上一条说完」没做到`)

const minSerial = DUR * 3 - 60
if (res.elapsed >= minSerial) ok(`总时长 ${res.elapsed}ms ≥ ${minSerial}ms ⇒ 是串行不是并行`)
else bad(`总时长只有 ${res.elapsed}ms（< ${minSerial}ms）⇒ 三句是同时放的`)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 先把上面标 ❌ 的修掉。')
  process.exit(1)
}
console.log('语音是串行的：上一句念完才放下一句 ✓')
