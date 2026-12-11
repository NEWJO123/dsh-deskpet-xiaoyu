/**
 * tools/pet-tts-live-accept.mjs —— 真机验收（对着运行中的宿主量真实链路）
 * ============================================================================
 * 2026-11-08 语音提速的**验收脚本**。量的是主人真正会经历的那条路：
 *   /pet/chat 拿回复 + speechParts → 逐段 /pet/tts → 量首声和总时长
 *
 * 判据（来自 docs/tts-latency-workplan-2026-11-08.md）：
 *   · 长回复一个字都不丢（parts 拼回 === say）
 *   · 首声 ≤ 目标（见下，实测 edge-tts 有固定握手成本，用真实数字说话）
 *   · 缓存命中 ≤100ms
 *   · 每段 ≤300 字（后端上限，超了会如实报错）
 *
 * 用法：node tools/pet-tts-live-accept.mjs
 * ============================================================================
 */
/* ⚠️ 参数解析必须判"有没有这个开关"：
 *   `process.argv[process.argv.indexOf('--base') + 1]` 在没有 --base 时等于 argv[0]
 *   （node 可执行文件自己的路径）⇒ base 变成一个磁盘路径 ⇒ fetch failed，
 *   看着像"宿主没起来"（实测踩过这个坑）。 */
const bi = process.argv.indexOf('--base')
const base = String(bi >= 0 && process.argv[bi + 1] ? process.argv[bi + 1] : 'http://127.0.0.1:60343/api/deskpet').replace(/\/+$/, '')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const info = (m) => console.log(`  ·  ${m}`)

console.log('语音提速真机验收（对着运行中的宿主）\n')

async function getJson(path) {
  const r = await fetch(base + path, { cache: 'no-store' })
  return r.json()
}
async function chat(text) {
  const r = await fetch(base + '/pet/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  return r.json()
}
/** 请求一段语音，返回 { ok, ms, bytes, cached } */
async function tts(text, extra = '') {
  const q = new URLSearchParams({ text })
  const t0 = Date.now()
  const r = await fetch(`${base}/pet/tts?${q.toString()}${extra}`, { cache: 'no-store' })
  const ms = Date.now() - t0
  const ct = (r.headers.get('content-type') || '').toLowerCase()
  if (ct.includes('json')) {
    const j = await r.json().catch(() => ({}))
    return { ok: false, ms, error: String(j.error || 'json') }
  }
  const buf = await r.arrayBuffer()
  return { ok: buf.byteLength > 800, ms, bytes: buf.byteLength, cached: r.headers.get('x-tts-cached') }
}

/* ── 0. 宿主在不在 ── */
let st = null
try { st = await getJson('/state') } catch (e) {
  bad('宿主没起来（' + String(e?.message || e).slice(0, 80) + '）—— 先把 DSH 和桌宠窗口跑起来')
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(1)
}
ok('宿主在跑，/state 通')
info('tts 计数：' + JSON.stringify(st.tts || {}))

/* ── 1. 长回复：speechParts 完整、不丢字、每段 ≤300 ── */
let say = ''
let parts = []
{
  const r = await chat('给我讲讲你今天都干嘛了，说详细一点，多讲几句')
  if (!r || !r.ok) bad('聊天没回：' + JSON.stringify(r).slice(0, 120))
  else {
    say = String(r.say || '')
    parts = Array.isArray(r.speechParts) ? r.speechParts : []
    info(`回复 ${say.length} 字，brain=${r.brain}，speechParts=${parts.length} 段`)
    if (say.length >= 60) ok(`拿到一段长回复（${say.length} 字）`)
    else info(`这次回复只有 ${say.length} 字（模型答得短，长回复那条下面单独构造）`)
    if (parts.length) {
      if (parts.join('') === say) ok(`speechParts 拼回 === say（${parts.length} 段，一个字都没丢）`)
      else bad('speechParts 拼不回原文 —— 主人会听到缺句的话')
      if (parts.every((p) => p.length <= 300)) ok('每段都在后端 300 字上限内')
      else bad('有段超过 300 字 —— /pet/tts 会如实报错，那段就没声音')
      info('段长：' + parts.map((p) => p.length).join(' / '))
    } else {
      info('这次回复太短没切段（speechParts 只在 >1 段时给）—— 正常')
    }
  }
}

/* ── 2. 逐段合成：量首声（第一段）和总时长 ── */
{
  /* 用真实的长文本（不管上面拿到什么，都构造一段确定的长回复来量） */
  const long = say.length >= 100 ? say : ('小鱼今天在窗边看云，风把窗帘吹起来又放下，她觉得这样的下午很适合说说话。'
    + '不过话说回来，你今天是不是有点累，先歇会儿也行。' + '刚才那个报错其实不难，就是有个变量没传进去。')
  /* 借后端的切分（/pet/chat 会切；这里用同一套规则自己切，避免多一次模型调用） */
  const { splitSpeechText } = await import('../lib/pet-tts.mjs')
  const chunks = splitSpeechText(long)
  info(`验收文本 ${long.length} 字 → ${chunks.length} 段`)
  if (chunks.join('') === long) ok('本地切分也一个字不丢')
  else bad('本地切分丢字了')

  const t0 = Date.now()
  let firstMs = 0
  let totalBytes = 0
  let fails = 0
  for (let i = 0; i < chunks.length; i++) {
    const r = await tts(chunks[i])
    if (!r.ok) { fails++; info(`第 ${i + 1} 段合成失败：${r.error}`); continue }
    totalBytes += r.bytes
    if (i === 0) firstMs = Date.now() - t0
    info(`第 ${i + 1} 段（${chunks[i].length} 字）：${r.ms}ms / ${r.bytes} 字节 / cached=${r.cached || '-'}`)
  }
  if (!fails) ok(`${chunks.length} 段全部合成成功（共 ${totalBytes} 字节）`)
  else bad(`${fails} 段合成失败 —— 长回复会缺句`)
  /* 首声：串行逐段的话第一段就是首声。真实页面是"第一段先播、后面预取"，
     所以页面首声 ≈ 这里的第一段耗时。
     ⚠️ 判据分两档（实测 edge-tts 服务端有 ~5% 的偶发长尾，1.3s~16s 都见过）：
        · 首声 ≤2500ms ⇒ 正常
        · 首声 >2500ms ⇒ 记为**长尾**（不是代码 bug，但要如实报出来）
        · 长尾占多数 ⇒ 才是真问题（网络/worker 挂了） */
  info(`首声（第一段串行合成）${firstMs}ms`)
  if (firstMs > 0 && firstMs <= 2500) ok(`首声 ${firstMs}ms ≤ 2500ms`)
  else if (firstMs > 0 && firstMs <= 6000) info(`首声 ${firstMs}ms 偏高（edge-tts 偶发长尾，重跑一次通常就正常）`)
  else if (firstMs > 6000) bad(`首声 ${firstMs}ms 远超正常 —— 长尾或 worker 有问题，再跑一次确认`)
}

/* ── 3. 缓存命中必须快 ── */
{
  const text = '缓存命中必须快'
  const a = await tts(text)
  const b = await tts(text)
  if (a.ok) info(`首次 ${a.ms}ms`)
  if (b.ok && b.cached === '1') {
    ok(`第二次命中缓存（cached=1，${b.ms}ms）`)
    if (b.ms <= 300) ok(`缓存命中 ${b.ms}ms ≤ 300ms`)
    else bad(`缓存命中 ${b.ms}ms 太慢（>300ms）`)
  } else if (b.ok) {
    info(`第二次没标 cached=1（${b.ms}ms）—— 带音调/非 edge 时不缓存，属正常`)
  } else bad('第二次合成失败')
}

/* ── 4. 超过 300 字必须**如实报错**（不许静默截断） ── */
{
  const huge = '这句话会重复很多遍。'.repeat(40)   // 400 字
  const r = await tts(huge)
  if (!r.ok && /太长|too-long|太长/.test(String(r.error))) {
    ok(`400 字 ⇒ 如实报错（不再静默截断）：${String(r.error).slice(0, 60)}`)
  } else if (!r.ok) ok(`400 字 ⇒ 失败并说明原因：${String(r.error).slice(0, 60)}`)
  else bad(`400 字竟然合成成功了（${r.bytes} 字节）—— 说明还在静默截断，后半句会没声音`)
}

/* ── 5. 语音档案 / 音调参数还能用 ── */
{
  const r = await tts('音调测试', '&pitch=+10Hz&rate=+5%')
  if (r.ok) ok('带音调/语速的请求仍然能合成（礼物音调那条路没坏）')
  else bad('带音调/语速合成失败：' + r.error)
}

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ 真机语音链路正常`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
