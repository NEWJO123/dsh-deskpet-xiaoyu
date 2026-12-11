/**
 * tools/pet-tts-bench.mjs —— 语音合成延迟基线 / 验收测量
 * ============================================================================
 * 2026-11-08 主人：「现在聊天的语音合成有点慢啊」→ 开工方案 Phase 0/4。
 *
 * 量的是**页面真正走的那条路**：HTTP GET /pet/tts（宿主同源代理后面的真接口），
 * 不是直接 import synthesize（那样会漏掉宿主缓存和路由开销）。
 *
 * 输出每个样本：
 *   ttfbMs        请求发出 → 响应头到（≈ 服务端开始回数据）
 *   totalMs       请求发出 → 音频字节收完（页面 decode 前的等待）
 *   bytes / cached / serverMs
 *
 * 用法：
 *   node tools/pet-tts-bench.mjs                     # 默认打 127.0.0.1:60343
 *   node tools/pet-tts-bench.mjs --base http://...   # 指定宿主地址
 *   node tools/pet-tts-bench.mjs --runs 3 --lengths 16,80,300,500
 *   node tools/pet-tts-bench.mjs --label baseline
 *
 * ⚠️ 测量会真的调 edge-tts（联网）。不想花钱/没网时加 --dry（只打印计划）。
 * ============================================================================
 */
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const argOf = (name, fb) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fb
}
const base = String(argOf('--base', 'http://127.0.0.1:60343/api/deskpet')).replace(/\/+$/, '')
const runs = Math.max(1, Math.min(10, Number(argOf('--runs', '3')) || 3))
const lengths = String(argOf('--lengths', '16,80,300,500'))
  .split(',').map((x) => Number(x.trim())).filter((n) => n > 0)
const label = String(argOf('--label', 'unnamed'))
const outFile = join(here, 'tts-bench-results.json')
const dry = args.includes('--dry')
const noStore = args.includes('--no-store')

/* 语料：真实中文句子，带标点。按长度截断（末尾补句号保证 TTS 会断句）。 */
const POOL = '小鱼今天在窗边看云，风把窗帘吹起来又放下，她觉得这样的下午很适合说说话。'
const pad = (n) => String(n).padStart(2, '0')

function makeText(n, tag) {
  let s = `第${tag}次。`
  while (s.length < n) s += POOL
  s = s.slice(0, n)
  // 末尾不留半个标点/半个词：尽量落在标点上；落不到就补一个句号（长度 +1 可接受）
  if (!/[。！？]$/.test(s)) s = s.slice(0, n - 1) + '。'
  return s
}

async function one(text) {
  const q = new URLSearchParams({ text })
  if (noStore) q.set('_', String(Date.now()) + Math.random().toString(36).slice(2))
  const url = `${base}/pet/tts?${q.toString()}`
  const t0 = performance.now()
  let ttfb = 0, total = 0, bytes = 0, cached = '', serverMs = '', ok = false, err = ''
  try {
    const r = await fetch(url, { cache: 'no-store' })
    ttfb = performance.now() - t0
    const ct = (r.headers.get('content-type') || '').toLowerCase()
    if (ct.includes('json')) {
      const j = await r.json().catch(() => ({}))
      err = String(j?.error || 'json-error')
      total = performance.now() - t0
    } else {
      const buf = await r.arrayBuffer()
      total = performance.now() - t0
      bytes = buf.byteLength
      cached = r.headers.get('x-tts-cached') || ''
      serverMs = r.headers.get('x-tts-ms') || ''
      ok = bytes > 800
    }
  } catch (e) {
    total = performance.now() - t0
    err = String(e?.message || e)
  }
  return {
    chars: text.length, ok, ttfbMs: Math.round(ttfb), totalMs: Math.round(total),
    bytes, cached, serverMs, error: err || undefined,
  }
}

const results = []
console.log(`语音合成基线：base=${base} runs=${runs} lengths=${lengths.join('/')} label=${label}`)
if (dry) {
  for (const n of lengths) console.log(`  · 计划测 ${n} 字 × ${runs} 次：${makeText(n, 99).slice(0, 24)}…`)
  process.exit(0)
}

/* 预热一次（第一次会探测 python / 启动 worker，不应算进基线） */
try {
  const warm = await one(makeText(8, 0))
  console.log(`  预热：${warm.ok ? 'ok' : 'FAIL'} ${warm.totalMs}ms ${warm.error || ''}`)
} catch { /* 预热失败下面样本会如实报 */ }

for (const n of lengths) {
  const samples = []
  for (let i = 1; i <= runs; i++) {
    const text = makeText(n, `${n}-${i}`)
    const r = await one(text)
    samples.push(r)
    results.push({ length: n, run: i, ...r })
    console.log(`  ${String(n).padStart(3)} 字 #${i}: ${r.ok ? '✅' : '❌'} total=${r.totalMs}ms ttfb=${r.ttfbMs}ms bytes=${r.bytes} cached=${r.cached || '-'}${r.error ? ' err=' + r.error : ''}`)
  }
  const good = samples.filter((s) => s.ok)
  if (good.length) {
    const avg = Math.round(good.reduce((a, s) => a + s.totalMs, 0) / good.length)
    const min = Math.min(...good.map((s) => s.totalMs))
    const max = Math.max(...good.map((s) => s.totalMs))
    console.log(`  → ${n} 字平均 ${avg}ms（${min}~${max}ms）`)
  }
}

const byLen = {}
for (const r of results) {
  if (!r.ok) continue
  const a = byLen[r.length] = byLen[r.length] || []
  a.push(r.totalMs)
}
const summary = Object.fromEntries(Object.entries(byLen).map(([n, arr]) => [n, {
  avgMs: Math.round(arr.reduce((a, b) => a + b, 0) / arr.length),
  minMs: Math.min(...arr), maxMs: Math.max(...arr), n: arr.length,
}]))
const payload = { at: new Date().toISOString(), label, base, runs, lengths, summary, results }
writeFileSync(outFile, JSON.stringify(payload, null, 2))
console.log(`\n结果：${JSON.stringify(summary)}`)
console.log(`已写入 ${outFile}`)
const failed = results.filter((r) => !r.ok)
if (failed.length === results.length) process.exit(1)
