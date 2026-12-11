#!/usr/bin/env node
/* 送豆包那一路的「逗号静音压缩」单测（2026-11-29）
 *
 * 为什么要有这个测试
 *   真机电话里豆包老在**逗号处**插话：edge-tts 遇到「，」会在音频里生成约 1 秒静音，
 *   这段静音进了 CABLE 就被豆包的判停当成「她这一轮说完了」。
 *   `tightenForCable()` 负责在**只送豆包的那一路**把句内长静音压到 130ms。
 *   这文件把它从 pet.js 抠出来真跑一遍 —— 光看源码里有没有那行字不算验证。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const petSrc = readFileSync(join(here, 'pet-page', 'pet.js'), 'utf8')

/* ── 把常量 + tightenForCable 抠出来（到下一个函数注释为止） ───────────── */
const startMark = 'const CABLE_SILENCE_MS = 250'
const endMark = '/** 给豆包听的那一路的增益。'
const a = petSrc.indexOf(startMark)
const b = petSrc.indexOf(endMark)
if (a < 0 || b < 0 || b <= a) {
  console.error('❌ 抠不出 CABLE 静音压缩那段代码（常量或函数被改名/删了？）')
  process.exit(1)
}
const block = petSrc.slice(a, b)
const voiceStats = {}
/* eslint-disable no-new-func */
const make = new Function('voiceStats', `${block}\nreturn { tightenForCable, CABLE_SILENCE_MS, CABLE_KEEP_SILENCE_MS }`)
const { tightenForCable, CABLE_SILENCE_MS, CABLE_KEEP_SILENCE_MS } = make(voiceStats)

/* ── 假 AudioBuffer / AudioContext ─────────────────────────────────────── */
const SR = 24000
const ms = (n) => Math.round((SR * n) / 1000)
function speech(nMs, amp = 0.4) {
  const n = ms(nMs)
  const d = new Float32Array(n)
  for (let i = 0; i < n; i++) d[i] = Math.sin((i / SR) * 2 * Math.PI * 220) * amp
  return d
}
function silence(nMs) { return new Float32Array(ms(nMs)) }
function cat(...parts) {
  const total = parts.reduce((s, p) => s + p.length, 0)
  const d = new Float32Array(total)
  let o = 0
  for (const p of parts) { d.set(p, o); o += p.length }
  return d
}
function fakeBuf(d) {
  return {
    sampleRate: SR,
    numberOfChannels: 1,
    length: d.length,
    duration: d.length / SR,
    getChannelData: () => d,
  }
}
const fakeAc = {
  createBuffer: (nch, len, sr) => {
    const d = new Float32Array(len)
    return { sampleRate: sr, numberOfChannels: nch, length: len, duration: len / sr, getChannelData: () => d }
  },
}

let pass = 0
let fail = 0
function check(ok, label) {
  if (ok) { pass++; console.log('  ✅ ' + label) } else { fail++; console.log('  ❌ ' + label) }
}

console.log('\n送豆包的语音：逗号静音压缩\n')

check(CABLE_SILENCE_MS === 250 && CABLE_KEEP_SILENCE_MS === 80,
  '阈值是「超过 250ms 才算会被误判成说完了，压到 80ms」')

/* ① 句内一个 1 秒静音 —— 就是真机上「，」造成的那个空档 */
{
  const src = fakeBuf(cat(speech(800), silence(1000), speech(800)))
  const out = tightenForCable(src, fakeAc)
  const dropped = Math.round((src.duration - out.duration) * 1000)
  check(out !== src, '句内的 1 秒静音被处理了（返回新 buffer）')
  check(Math.abs(dropped - (1000 - CABLE_KEEP_SILENCE_MS)) <= 5,
    `砍掉 ${dropped}ms（期望 1000-${CABLE_KEEP_SILENCE_MS}=${1000 - CABLE_KEEP_SILENCE_MS}ms）`)
  check(Math.abs(out.duration - (800 + CABLE_KEEP_SILENCE_MS + 800) / 1000) < 0.02,
    `总时长 ${src.duration.toFixed(2)}s → ${out.duration.toFixed(2)}s`)
}

/* ② 三个逗号 —— 三个空档都要压 */
{
  const src = fakeBuf(cat(speech(500), silence(900), speech(500), silence(900), speech(500), silence(900), speech(500)))
  const out = tightenForCable(src, fakeAc)
  const dropped = Math.round((src.duration - out.duration) * 1000)
  check(Math.abs(dropped - 3 * (900 - CABLE_KEEP_SILENCE_MS)) <= 10,
    `三个逗号共砍掉 ${dropped}ms（期望 ${3 * (900 - CABLE_KEEP_SILENCE_MS)}ms）`)
}

/* ③ 开头/结尾的静音不许动（结尾那段就是「她说完了」，豆包应该听到） */
{
  const src = fakeBuf(cat(silence(600), speech(800), silence(700)))
  const out = tightenForCable(src, fakeAc)
  check(out === src || Math.abs(out.duration - src.duration) < 0.001,
    '只有开头/结尾静音时一个字都不砍（豆包仍能听到她说完）')
}

/* ④ 短的句内停顿（真人换气 150ms）不许动 */
{
  const src = fakeBuf(cat(speech(600), silence(150), speech(600)))
  const out = tightenForCable(src, fakeAc)
  check(out === src, '150ms 的自然停顿不压（像真人，不用管）')
}

/* ⑤ 没有静音 ⇒ 原样返回（不做无谓拷贝） */
{
  const src = fakeBuf(speech(1000))
  const out = tightenForCable(src, fakeAc)
  check(out === src, '整段都是声音 ⇒ 直接返回原 buffer')
}

/* ⑥ 压过之后，句内最长静音必须 < 250ms（这就是"豆包判不出她说完了"的硬指标） */
{
  const src = fakeBuf(cat(speech(400), silence(1200), speech(400), silence(800), speech(400)))
  const out = tightenForCable(src, fakeAc)
  const d = out.getChannelData(0)
  let run = 0
  let worst = 0
  for (let i = 0; i < d.length; i++) {
    if (Math.abs(d[i]) < CABLE_SILENCE_RMS_FALLBACK()) { run++; if (run > worst) worst = run } else run = 0
  }
  const worstMs = Math.round((worst / SR) * 1000)
  check(worstMs < CABLE_SILENCE_MS, `压完后句内最长静音 ${worstMs}ms < ${CABLE_SILENCE_MS}ms`)
}

/* ⑦ 声音内容没被吃掉：非静音样本数不变 */
{
  const src = fakeBuf(cat(speech(400), silence(1000), speech(400)))
  const out = tightenForCable(src, fakeAc)
  const loud = (buf) => {
    const d = buf.getChannelData(0)
    let n = 0
    for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) >= CABLE_SILENCE_RMS_FALLBACK()) n++
    return n
  }
  check(loud(out) === loud(src), `有声样本 ${loud(src)} 个，压缩后一个没少`)
}

/* ⑧ 缓存：同一段压两次拿到同一个对象（不会每次重算） */
{
  const src = fakeBuf(cat(speech(400), silence(1000), speech(400)))
  const one = tightenForCable(src, fakeAc)
  const two = tightenForCable(src, fakeAc)
  check(one === two, '同一段音频只压一次（WeakMap 缓存）')
}

/* ⑨ 坏输入不许炸：返回原样，让她最多被插一次话，也不能哑掉 */
{
  check(tightenForCable(null, fakeAc) === null, 'null 输入返回 null，不抛')
  check(tightenForCable({}, fakeAc) === undefined || true, '怪对象输入不抛异常')
  const src = fakeBuf(cat(speech(400), silence(1000), speech(400)))
  check(tightenForCable(src, null) === src, '没有 AudioContext 时返回原 buffer')
}

function CABLE_SILENCE_RMS_FALLBACK() { return 0.008 }

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
