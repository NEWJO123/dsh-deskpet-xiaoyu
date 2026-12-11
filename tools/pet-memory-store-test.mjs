/**
 * tools/pet-memory-store-test.mjs —— P5 多用户 + 可插拔记忆（MemoryStore）离线测试
 * ============================================================================
 * 守：
 *   ① profileId 命名空间隔离（A 记住的 B 查不到）
 *   ② 老 memory/ 布局只迁移一次，源文件保留
 *   ③ exportAll → 新 store importAll 后能召回
 *   ④ clearAll 后记忆为空、命名空间外文件不受影响
 *   ⑤ http provider：注入 fake fetch 测成功 / 非 2xx / 坏 JSON / 超时 / 网络错误回退
 *   ⑥ safeProfileId 过滤 ../ 与中文
 *   ⑦ state/profile/impression 不抛
 *
 * 全部离线，不联网。用法：node tools/pet-memory-store-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const S = await import(pathToFileURL(join(root, 'lib', 'pet-memory-store.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const truthy = (v, m) => (v ? ok(m) : bad(m))
const falsy = (v, m) => (!v ? ok(m) : bad(m))

const tmpDirs = []
const stores = []
const tmp = (prefix = 'deskpet-ms-') => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(d)
  return d
}
const mkStore = (opts) => {
  const s = S.createMemoryStore(opts)
  stores.push(s)
  return s
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('多用户 + 可插拔记忆（离线）\n')

/* ── 1. safeProfileId ─────────────────────────────────────────────── */
console.log('1. safeProfileId')
{
  eq(S.safeProfileId('alice'), 'alice', '普通 id 原样保留')
  eq(S.safeProfileId('../etc/passwd'), 'etcpasswd', '../ 和 / 被过滤')
  eq(S.safeProfileId('中文abc-1'), 'abc-1', '中文被过滤、英文数字下划线保留')
  eq(S.safeProfileId(''), 'default', '空 id → default')
  eq(S.safeProfileId('...'), 'default', '全是非法字符 → default')
  const long = S.safeProfileId('a'.repeat(100))
  eq(long.length, 64, '超长 id 截到 64')
  truthy(!S.safeProfileId('../..').includes('/'), '结果不含路径分隔符')
}

/* ── 2. 两个 profile 完全隔离 ─────────────────────────────────────── */
console.log('\n2. profileId 隔离')
{
  const dir = tmp()
  const a = mkStore({ stateDir: dir, profileId: 'alice' })
  const b = mkStore({ stateDir: dir, profileId: 'bob' })
  const ra = await a.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.9 })
  truthy(ra && ra.ok, 'A 写入成功')
  const qa = await a.recall('晚上写代码')
  truthy(qa && qa.items && qa.items.length > 0, 'A 能召回自己的记忆')
  const qb = await b.recall('晚上写代码')
  eq(qb && qb.items ? qb.items.length : -1, 0, 'B 查不到 A 的记忆')

  const rb = await b.remember({ text: '我住在杭州', type: 'fact', source: 'user' })
  truthy(rb && rb.ok, 'B 写入成功')
  const qb2 = await b.recall('杭州')
  truthy(qb2 && qb2.items && qb2.items.length > 0, 'B 能召回自己的记忆')
  const qa2 = await a.recall('杭州')
  eq(qa2 && qa2.items ? qa2.items.length : -1, 0, 'A 查不到 B 的记忆')
  eq((await a.state()).atoms, 1, 'A 的原子数只算自己的')
  eq((await b.state()).atoms, 1, 'B 的原子数只算自己的')
}

/* ── 3. 老目录迁移只一次、源保留 ─────────────────────────────────── */
console.log('\n3. 老 memory/ 迁移')
{
  const dir = tmp()
  const oldDir = join(dir, 'memory')
  mkdirSync(oldDir, { recursive: true })
  const legacyAtom = {
    id: 'm-legacy-1', type: 'fact', text: '我住在杭州', source: 'user',
    status: 'active', importance: 0.8, createdAt: 1700000000000,
    validFrom: 1700000000000, validTo: 0, day: '2023-11-14',
  }
  writeFileSync(join(oldDir, 'atoms.jsonl'), JSON.stringify(legacyAtom) + '\n', 'utf8')
  writeFileSync(join(oldDir, 'profile.json'), JSON.stringify({ owner: { name: '', call: '' } }), 'utf8')
  mkdirSync(join(oldDir, 'episodes'), { recursive: true })
  writeFileSync(join(oldDir, 'episodes', '2026-01-02.json'), JSON.stringify({ day: '2026-01-02', summary: '旧摘要' }), 'utf8')

  const first = mkStore({ stateDir: dir, profileId: 'default' })
  eq(first.migrated(), true, '第一次创建 store 触发迁移')
  const hit = await first.recall('我住在杭州')
  truthy(hit && hit.items && hit.items.length > 0, '迁移后能召回老记忆')
  truthy(existsSync(join(oldDir, 'atoms.jsonl')), '源 atoms.jsonl 保留')
  truthy(existsSync(join(oldDir, 'episodes', '2026-01-02.json')), '源 episodes/ 保留')
  truthy(existsSync(join(dir, 'memory', 'default', 'memory', 'atoms.jsonl')), '命名空间内已复制 atoms.jsonl')
  truthy(existsSync(join(dir, 'memory', 'default', 'memory', 'episodes', '2026-01-02.json')), '命名空间内已复制 episodes/')
  truthy(readFileSync(join(oldDir, 'atoms.jsonl'), 'utf8').includes('杭州'), '源文件内容没被搬走')
  await first.close()

  const second = mkStore({ stateDir: dir, profileId: 'default' })
  eq(second.migrated(), false, '第二次创建不再迁移')
  const hit2 = await second.recall('我住在杭州')
  truthy(hit2 && hit2.items && hit2.items.length > 0, '第二次启动仍能召回')

  const third = mkStore({ stateDir: dir, profileId: 'newbie' })
  eq(third.migrated(), false, '老库只归第一个 profile，不重复迁移')
  const hit3 = await third.recall('我住在杭州')
  eq(hit3 && hit3.items ? hit3.items.length : -1, 0, '新 profile 不继承老记忆')
}

/* ── 4. exportAll → importAll ─────────────────────────────────────── */
console.log('\n4. 导出 / 恢复')
{
  const dirA = tmp()
  const a = mkStore({ stateDir: dirA, profileId: 'alice' })
  await a.remember({ text: '我喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.9, evidence: '主人亲口说过', privacy: 'private' })
  await a.remember({ text: '我住在杭州', type: 'fact', source: 'user', importance: 0.7 })
  mkdirSync(join(dirA, 'memory', 'alice', 'memory', 'episodes'), { recursive: true })
  writeFileSync(join(dirA, 'memory', 'alice', 'memory', 'episodes', '2026-01-03.json'),
    JSON.stringify({ day: '2026-01-03', summary: '今天的摘要' }), 'utf8')
  const dump = a.exportAll()
  eq(dump.schema, 'deskpet-memory-store/v1', 'schema 正确')
  eq(dump.profileId, 'alice', '导出带 profileId')
  truthy(Array.isArray(dump.atoms) && dump.atoms.length >= 2, '导出包含原子记忆')
  truthy(dump.profile && typeof dump.profile === 'object', '导出包含 profile')
  truthy(Array.isArray(dump.episodes) && dump.episodes.length >= 1, '导出包含 episodes')
  truthy(dump.exportedAt > 0, '导出带时间戳')

  const dirB = tmp()
  const b = mkStore({ stateDir: dirB, profileId: 'bob' })
  const im = b.importAll(dump)
  truthy(im && im.ok, 'importAll 成功')
  eq(im.imported, 2, '导入 2 条')
  eq(im.skipped, 0, '没有跳过')
  const q = await b.recall('晚上写代码')
  truthy(q && q.items && q.items.some((x) => x.text.includes('晚上写代码')), '导入后能召回')
  const restored = b.exportAll().atoms.find((x) => x.text === '我喜欢晚上写代码')
  truthy(restored && restored.importance === 0.9, 'importance 保留')
  eq(restored && restored.evidence, '主人亲口说过', 'evidence 保留')
  eq(restored && restored.privacy, 'private', 'privacy 保留')
  truthy(restored && Number(restored.createdAt) > 0, 'createdAt 保留')
  const again = b.importAll(dump)
  eq(again.imported, 0, '重复导入不重复写')
  truthy(again.skipped >= 2, '重复导入计入 skipped')
  const bad = b.importAll({ schema: 'wrong/v0', atoms: [] })
  eq(bad.ok, false, '坏 schema 被拒绝')
  eq(bad.error, 'bad-schema', '坏 schema 错误码')
}

/* ── 5. clearAll：命名空间内清空，外面不动 ────────────────────────── */
console.log('\n5. clearAll 安全')
{
  const dir = tmp()
  const outside = join(dir, 'outside.txt')
  writeFileSync(outside, '不要删我', 'utf8')
  mkdirSync(join(dir, 'memory'), { recursive: true })
  writeFileSync(join(dir, 'memory', 'keep-root.txt'), '旧目录也别删', 'utf8')
  const s = mkStore({ stateDir: dir, profileId: 'carol' })
  await s.remember({ text: '我喜欢猫', type: 'preference', source: 'user' })
  eq((await s.state()).atoms, 1, '清空前有 1 条')

  const r = s.clearAll()
  truthy(r && r.ok, 'clearAll 成功')
  truthy(Array.isArray(r.removed) && r.removed.length > 0, 'removed 有清单')
  truthy(r.removed.every((p) => p.startsWith(join(dir, 'memory', 'carol'))), 'removed 全在命名空间内')
  eq((await s.state()).atoms, 0, '清空后原子数为 0')
  const q = await s.recall('猫')
  eq(q && q.items ? q.items.length : -1, 0, '清空后召回为空')
  truthy(!existsSync(join(dir, 'memory', 'carol')), '清空后命名空间目录已删除')
  truthy(existsSync(outside), '目录外文件没被删')
  truthy(existsSync(join(dir, 'memory', 'keep-root.txt')), '旧 memory 根目录文件没被删')
  const rb = await s.remember({ text: '新的开始', type: 'fact', source: 'user' })
  truthy(rb && rb.ok, '清空后还能继续写入（懒重建 vault）')
  eq((await s.state()).atoms, 1, '重新写入后能看到 1 条')
  const r2 = s.clearAll()
  truthy(r2 && r2.ok, '再清一次也不抛')
  truthy(!existsSync(join(dir, 'memory', 'carol')), '二次清空后目录也删除')
}

/* ── 6. http provider：成功路径（fake fetch） ──────────────────── */
console.log('\n6. http provider 成功')
{
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), init })
    const path = String(url).replace('http://fake.local/mem', '')
    if (path === '/remember') {
      return { ok: true, status: 200, json: async () => ({ ok: true, remote: true, atom: { id: 'r1', text: '云记忆' } }) }
    }
    if (path === '/recall') {
      return { ok: true, status: 200, json: async () => ({ items: [{ id: 'r1', type: 'fact', text: '云记忆', score: 1 }], text: '云记忆' }) }
    }
    if (path === '/forget') {
      return { ok: true, status: 200, json: async () => ({ ok: true, removed: true }) }
    }
    if (path === '/profile') {
      return { ok: true, status: 200, json: async () => ({ json: { owner: { name: '云端' }, impression: '云端印象' } }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const provider = S.createProvider(
    { kind: 'http', endpoint: 'http://fake.local/mem/', token: 'secret', timeoutMs: 1000 },
    { fetch: fakeFetch },
  )
  eq(provider.kind, 'http', 'provider kind = http')
  const pr = await provider.remember({ text: '云记忆' })
  truthy(pr && pr.ok, 'provider.remember 成功')
  eq(calls[0].url, 'http://fake.local/mem/remember', 'endpoint 末尾斜杠归一化 + /remember')
  eq(calls[0].init.method, 'POST', '请求方法 POST')
  eq(calls[0].init.headers.Authorization, 'Bearer secret', 'Authorization: Bearer token')
  eq(JSON.parse(calls[0].init.body).text, '云记忆', 'JSON body 带 text')

  const dir = tmp()
  const store = mkStore({ stateDir: dir, profileId: 'dave', provider })
  const sr = await store.remember({ text: '云记忆', type: 'fact' })
  truthy(sr && sr.remote === true, 'store.remember 走 provider')
  eq((await store.state()).atoms, 0, 'provider 成功时本地 vault 不写')
  const rr = await store.recall('云记忆')
  eq(rr.items[0].text, '云记忆', 'store.recall 走 provider')
  const pf = await store.profile()
  eq(pf.owner.name, '云端', 'store.profile 兼容 {json:{...}}')
  eq(await store.impression(), '云端印象', 'store.impression 取 profile.impression')
  const fr = await store.forget('r1')
  truthy(fr && fr.ok, 'store.forget 走 provider')
}

/* ── 7. provider 失败回退内置，且只 log 一次 ───────────────────── */
console.log('\n7. provider 失败回退')
{
  const dir = tmp()
  const logs = []
  const failingFetch = async () => { throw new Error('network down') }
  const provider = S.createProvider(
    { kind: 'http', endpoint: 'http://fake.local', timeoutMs: 100 },
    { fetch: failingFetch },
  )
  const store = mkStore({ stateDir: dir, profileId: 'erin', provider, log: (m) => logs.push(String(m)) })
  const r = await store.remember({ text: '我喜欢猫', type: 'preference', source: 'user' })
  truthy(r && r.ok, 'provider 挂了仍能写进内置 vault')
  const q1 = await store.recall('猫')
  truthy(q1 && q1.items && q1.items.length > 0, 'provider 挂了仍能召回内置记忆')
  await store.recall('猫')
  eq(logs.filter((m) => m.includes('provider')).length, 1, '失败日志只打一次')
  eq((await store.state()).atoms, 1, '本地 vault 确实写入了')

  const p2 = S.createProvider({ kind: 'http', endpoint: 'http://fake.local' }, {
    fetch: async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }),
  })
  eq(await p2.remember({ text: 'x' }), null, '非 2xx → null')
  const p3 = S.createProvider({ kind: 'http', endpoint: 'http://fake.local' }, {
    fetch: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json') } }),
  })
  eq(await p3.remember({ text: 'x' }), null, 'JSON 解析失败 → null')
  const p4 = S.createProvider({ kind: 'http', endpoint: 'http://fake.local', timeoutMs: 20 }, {
    fetch: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')))
    }),
  })
  eq(await p4.remember({ text: 'x' }), null, '超时 → null')
  const p5 = S.createProvider({ kind: 'http', endpoint: 'http://fake.local', timeoutMs: 20 }, {
    fetch: () => new Promise(() => { /* 永不返回、也不理 abort */ }),
  })
  eq(await p5.remember({ text: 'x' }), null, '假 fetch 不理 abort 也能超时返回')
  await sleep(25)
}

/* ── 8. kind 缺省/未知 & state/profile/impression 不抛 ──────────── */
console.log('\n8. 其他门面')
{
  eq(S.createProvider({ kind: 'mem0' }).kind, 'builtin', '未知 kind → builtin')
  eq(S.createProvider().kind, 'builtin', '缺省 kind → builtin')
  eq(S.createProvider({ kind: 'builtin' }).kind, 'builtin', 'builtin kind 明确')
  const dir = tmp()
  const store = mkStore({ stateDir: dir, profileId: 'frank', provider: S.createProvider({ kind: 'builtin' }) })
  await store.remember({ text: '我住在上海', type: 'fact', source: 'user' })
  const st = await store.state()
  truthy(st && typeof st === 'object' && typeof st.atoms === 'number', 'state() 返回对象且 atoms 是数字')
  const prof = await store.profile()
  truthy(prof && typeof prof === 'object', 'profile() 返回对象')
  const imp = await store.impression()
  truthy(typeof imp === 'string', 'impression() 返回字符串')
  eq(store.migrated(), false, '没有老目录时 migrated=false')
  const ns = store.namespaceDir()
  truthy(ns.startsWith(join(dir, 'memory')), 'namespaceDir 在 memory 下')
}

/* ── 清理 ─────────────────────────────────────────────────────────── */
for (const s of stores) {
  try { await s.close() } catch { /* ignore */ }
}
for (const d of tmpDirs) {
  try { if (existsSync(d)) rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\nRESULT: pass=${pass} fail=${fail}`)
if (fail) process.exit(1)
