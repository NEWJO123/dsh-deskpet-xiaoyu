/**
 * tools/pet-love-v2-test.mjs —— 「活人感」总闸（2026-11-09 P1-P5 接线）
 * ============================================================================
 * 守的是**用户能感知到的那条链**，不是模块自己的单测：
 *   1. 新用户第一次说话 → 她先自我介绍、问称呼（不走模型）
 *   2. 说出名字 → 她记住；下一句起真的这么叫（persona.json 落盘）
 *   3. 状态文件带 persona_meta / emotion（页面能自动弹聊天框、换表情）
 *   4. 记忆核对 / 导出 / 清空 三个 HTTP 口都能用
 *   5. 消歧：清空只清当前 profile 的命名空间，不碰别的 profile
 *
 * 用法：node tools/pet-love-v2-test.mjs
 * 退出码：0 全绿 / 1 有失败
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { Readable } from 'node:stream'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want) ? ok(`${m}（${JSON.stringify(got)}）`) : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const truthy = (v, m) => (v ? ok(m) : bad(m))

console.log('「活人感」总闸（P1-P5 接线）\n')

const HOME = mkdtempSync(join(tmpdir(), 'deskpet-love2-'))
mkdirSync(HOME, { recursive: true })
/* 老用户迁移场景：先放一个旧 custom-persona.json，验证不会重新走引导。 */
const legacyHome = mkdtempSync(join(tmpdir(), 'deskpet-love2-legacy-'))
writeFileSync(join(legacyHome, 'custom-persona.json'), JSON.stringify({ selfName: '小鱼', address: '主人', tone: 'gentle' }), 'utf8')

const m = await import(pathToFileURL(join(root, 'index.js')).href)
const routes = new Map()
const ctx = {
  logger: { info: () => { } },
  get: () => undefined,
  effect: (fn) => { try { fn() } catch { } },
  webServer: { getOrigin: () => 'http://x', register: (r) => { routes.set(r.path, r.handler); return () => { } } },
}
const applyFor = async (home) => {
  routes.clear()
  m.apply(ctx, { home, petOn: false, petPersona: 'infp', petDanmakuMode: 'off', petLink: 'off', petToolbar: false, petVoice: false, petCompanion: 'off', petHands: false })
  await new Promise((r) => setTimeout(r, 250))
  return routes.get('/api/deskpet')
}
const call = (h, method, url, body) => new Promise((res) => {
  /* ⚠️ 必须用真正的 Readable：聊天路由用 `for await (const cc of req)` 收包，
   *    EventEmitter 不是 async iterable ⇒ 会静默拿不到 body（第一版踩过）。 */
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const em = Readable.from(chunks)
  em.method = method
  em.url = url
  /* ⚠️ 不要覆盖 em.destroy：Readable 的内部清理要靠它，覆盖后 async iterator 永远等不到 end。 */
  let out = ''
  const timer = setTimeout(() => res(JSON.stringify({ ok: false, error: 'TIMEOUT ' + method + ' ' + url })), 10_000)
  const done = (x) => { clearTimeout(timer); res(String(x ?? '')) }
  try {
    h(em, { writeHead() { }, setHeader() { }, end(x) { out = String(x ?? ''); done(out) } })
  } catch (e) { clearTimeout(timer); res(JSON.stringify({ ok: false, error: 'THREW ' + String(e?.message || e) })) }
  if (h && typeof h.then === 'function') h.then((r) => { if (typeof r === 'string') done(r) }).catch((e) => done(JSON.stringify({ ok: false, error: 'REJECT ' + String(e?.message || e) })))
})

const h = await applyFor(HOME)

/* ── 1. 出厂空白 + 首次见面 ── */
console.log('1. 出厂空白 + 第一次见面')
{
  const r = JSON.parse(await call(h, 'GET', '/api/deskpet/pet/persona') || '{}')
  truthy(r.ok === true, 'GET /pet/persona 返回 ok')
  eq(r.profile?.address, '', '默认称呼为空（不再写死「主人」）')
  eq(r.profile?.selfName, '小鱼', '默认自称小鱼')
  truthy(r.onboarding === true, '新用户需要引导')

  const c1 = JSON.parse(await call(h, 'POST', '/api/deskpet/pet/chat', { text: '你好呀' }) || '{}')
  eq(c1.brain, 'onboarding', '第一句话走引导（不进模型）')
  truthy(/怎么叫你/.test(String(c1.say)), '她问怎么称呼（寒暄不会被当成名字）：' + c1.say)

  const c2 = JSON.parse(await call(h, 'POST', '/api/deskpet/pet/chat', { text: '我叫小林' }) || '{}')
  truthy(/小林/.test(String(c2.say)), '她把名字接住了：' + c2.say)
  truthy(/取个名字/.test(String(c2.say)), '她接着问自己叫什么')

  const c3 = JSON.parse(await call(h, 'POST', '/api/deskpet/pet/chat', { text: '就叫鲸鱼吧' }) || '{}')
  eq(c3.brain, 'onboarding', '第二句仍走引导')
  truthy(/鲸鱼/.test(String(c3.say)) && /小林/.test(String(c3.say)), '确认两个人叫什么：' + c3.say)

  const r2 = JSON.parse(await call(h, 'GET', '/api/deskpet/pet/persona') || '{}')
  eq(r2.profile?.address, '小林', '称呼已落盘')
  eq(r2.profile?.selfName, '鲸鱼', '自称已落盘')
  truthy(r2.onboarding === false, '引导已结束')
  const onDisk = JSON.parse(readFileSync(join(HOME, 'persona.json'), 'utf8'))
  eq(onDisk.address, '小林', 'persona.json 真的写到了家目录')
}

/* ── 2. 老用户迁移 ── */
console.log('\n2. 老用户迁移不打扰')
{
  const hl = await applyFor(legacyHome)
  const r = JSON.parse(await call(hl, 'GET', '/api/deskpet/pet/persona') || '{}')
  truthy(r.onboarding === false, '旧 custom-persona.json 被视为已确认')
  eq(r.profile?.address, '主人', '老称呼保留（老用户继续叫主人）')
}

/* ── 3. 状态文件带 persona_meta / emotion ── */
console.log('\n3. 状态文件（页面要用的字段）')
{
  const st = JSON.parse(await call(h, 'GET', '/api/deskpet/state') || '{}')
  truthy(st.ok === true, '/state ok')
  /* 触发一次状态文件重写（petOn=false 时 keeperTick 不会自己写）。 */
  await call(h, 'POST', '/api/deskpet/pet/cmd', { toolbar: false })
  const wsPath = join(HOME, 'pet-window-state.json')
  truthy(existsSync(wsPath), '状态文件已生成')
  const ws = existsSync(wsPath) ? JSON.parse(readFileSync(wsPath, 'utf8')) : {}
  truthy(ws.persona_meta && typeof ws.persona_meta.address === 'string', 'state.persona_meta 有 address')
  eq(ws.persona_meta?.address, '小林', '页面拿到的是小林')
  truthy(ws.emotion && typeof ws.emotion.stage === 'string', 'state.emotion 有 stage')
  truthy(ws.emotion && typeof ws.emotion.brief === 'string', 'state.emotion 有 brief')
}

/* ── 4. 记忆核对 / 导出 / 清空 ── */
console.log('\n4. 记忆三件套 HTTP 口')
{
  const rev = JSON.parse(await call(h, 'GET', '/api/deskpet/pet/memory/review') || '{}')
  truthy(rev.ok === true, 'GET /pet/memory/review ok')
  truthy(Array.isArray(rev.items), 'review.items 是数组')

  /* 先写一条能进核对的记忆（关系类），再核对 */
  const say = JSON.parse(await call(h, 'POST', '/api/deskpet/say', { text: '我妈妈今天来看我了' }) || '{}')
  truthy(say.ok === true, '/pet/say ok')

  const exp = JSON.parse(await call(h, 'GET', '/api/deskpet/pet/memory/export') || '{}')
  truthy(exp.ok === true, '导出 ok')
  eq(exp.schema, 'deskpet-memory-store/v1', '导出 schema 正确')
  truthy(typeof exp.profileId === 'string' && exp.profileId.length > 0, '导出带 profileId：' + exp.profileId)
  truthy(Array.isArray(exp.atoms), '导出带 atoms 数组')

  const badClear = JSON.parse(await call(h, 'POST', '/api/deskpet/pet/memory/clear', {}) || '{}')
  truthy(badClear.ok === false, '没 confirm 的清空被拒绝（防手滑）')

  const clr = JSON.parse(await call(h, 'POST', '/api/deskpet/pet/memory/clear', { confirm: true }) || '{}')
  truthy(clr.ok === true, 'confirm 后清空成功')
  const exp2 = JSON.parse(await call(h, 'GET', '/api/deskpet/pet/memory/export') || '{}')
  eq((exp2.atoms || []).length, 0, '清空后导出 0 条')
}

/* ── 5. profile 隔离 ── */
console.log('\n5. 换一个 profile 她不记得上一个人')
{
  const otherHome = mkdtempSync(join(tmpdir(), 'deskpet-love2-other-'))
  const ho = await applyFor(otherHome)
  const r = JSON.parse(await call(ho, 'GET', '/api/deskpet/pet/persona') || '{}')
  eq(r.profile?.address, '', '新 profile 的空白档案')
  const exp = JSON.parse(await call(ho, 'GET', '/api/deskpet/pet/memory/export') || '{}')
  eq((exp.atoms || []).length, 0, '新 profile 记忆为空')
  try { rmSync(otherHome, { recursive: true, force: true }) } catch { }
}

/* 清理 */
try { rmSync(HOME, { recursive: true, force: true }) } catch { }
try { rmSync(legacyHome, { recursive: true, force: true }) } catch { }

console.log(`\nRESULT: pass=${pass} fail=${fail}`)
if (fail) { console.log('「活人感」链路有断点 —— 先看上面标红的。'); process.exit(1) }
console.log('「活人感」总闸全过 ✅')
process.exit(0)
