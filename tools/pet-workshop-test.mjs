/**
 * 创意工坊 离线单测（索引 / 缓存 / 列表 / 安装安全闸 / 导出）
 * 跑法：node tools/pet-workshop-test.mjs
 *
 * 全离线：注入 fetchImpl 假装远端，不打真网络；形象库用临时目录。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createSkins, SKIN_SCHEMA, REGISTRY_SCHEMA } from '../lib/pet-skin.mjs'
import {
  createWorkshop, normalizeIndex, compareVersions, assertWorkshopUrl,
  WORKSHOP_SCHEMA, LICENSES,
} from '../lib/pet-workshop.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = join(here, '..')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => (c ? ok(m) : bad(m))
const throws = (fn, kw, m) => {
  try { fn(); bad(m + '（居然没报错）') } catch (e) {
    String(e && e.message).includes(kw) ? ok(m) : bad(m + '（报错内容不对：' + String(e && e.message) + '）')
  }
}
const throwsAsync = async (p, kw, m) => {
  try { await p; bad(m + '（居然没报错）') } catch (e) {
    String(e && e.message).includes(kw) ? ok(m) : bad(m + '（报错内容不对：' + String(e && e.message) + '）')
  }
}

const makePsd = (bytes = 26) => {
  const b = Buffer.alloc(Math.max(26, bytes))
  b.write('8BPS', 0, 'latin1')
  b.writeUInt16BE(1, 4)
  b.writeUInt16BE(4, 12)
  b.writeUInt32BE(320, 14)
  b.writeUInt32BE(320, 18)
  b.writeUInt16BE(8, 22)
  b.writeUInt16BE(3, 24)
  return b
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const sha = (b) => createHash('sha256').update(b).digest('hex')

function seedSkin(stateDir, id, version = '1.2.0') {
  const dir = join(stateDir, 'skins', id)
  mkdirSync(join(dir, 'layers'), { recursive: true })
  const files = {
    'manifest.json': Buffer.from(JSON.stringify({
      schema: SKIN_SCHEMA, id, name: '本地 ' + id, author: '测试', version,
      canvas: 320, layers: ['face'], preview: 'preview.png', expressions: 'expressions.json', rig: 'rig.json',
    }, null, 2)),
    'model.psd': makePsd(2048),
    'preview.png': PNG,
    'layers/face.png': Buffer.from([1, 2, 3]),
  }
  for (const [n, d] of Object.entries(files)) writeFileSync(join(dir, n), d)
  const regFile = join(stateDir, 'skins', 'registry.json')
  let reg = { schema: REGISTRY_SCHEMA, current: id, skins: {}, primaryByPersona: {}, personaVoices: {}, builtin: {} }
  try {
    const prev = JSON.parse(readFileSync(regFile, 'utf8'))
    if (prev && prev.schema === REGISTRY_SCHEMA) reg = prev
  } catch { /* 第一次 */ }
  reg.current = id
  reg.skins = { ...(reg.skins || {}), [id]: {
    name: '本地 ' + id, author: '测试', version, canvas: 320, preview: 'preview.png',
    psd: 'model.psd', expressions: 'expressions.json', rig: 'rig.json', layers: ['face'],
    voiceId: '@persona', voicePitch: '', voiceRate: '', boundPersonas: [],
  } }
  writeFileSync(regFile, JSON.stringify(reg, null, 2))
  return dir
}

/** 假远端：routes 以 URL 为键；值是 Response 或 (opt) => Response */
function makeFetch(routes) {
  const calls = []
  const impl = async (url, opt = {}) => {
    const target = String(url)
    calls.push({ url: target, method: (opt && opt.method) || 'GET' })
    const hit = routes[target]
    if (!hit) return new Response('not found', { status: 404 })
    return typeof hit === 'function' ? hit(opt) : hit
  }
  impl.calls = calls
  return impl
}
const jsonRes = (obj, extra = {}) => new Response(JSON.stringify(obj), {
  status: 200,
  headers: { 'content-type': 'application/json', ...extra },
})
const binRes = (buf) => new Response(buf, { status: 200, headers: { 'content-type': 'application/octet-stream' } })

const INDEX_URL = 'https://workshop.test/index.json'
const DL = 'https://workshop.test/pkgs'

const stateDir = mkdtempSync(join(tmpdir(), 'pet-workshop-test-'))
let clock = 1_800_000_000_000
try {
  const skins = createSkins({ stateDir, pluginDir })
  seedSkin(stateDir, 'local-skin', '1.2.0')
  const pkgBuf = skins.packSkin('local-skin')
  const pkgSha = sha(pkgBuf)
  const pkgBytes = pkgBuf.length

  const item = (over = {}) => ({
    id: 'local-skin', name: '一张卡', author: '作者', version: '1.2.0',
    description: '说明', tags: ['治愈'], license: 'CC-BY-4.0',
    previewUrl: DL + '/preview.png', downloadUrl: DL + '/local-skin-1.2.0.dshpet',
    sha256: pkgSha, bytes: pkgBytes, canvas: 320, minPluginVersion: '',
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z', ...over,
  })

  console.log('\n[1] 版本比较')
  assert(compareVersions('1.0', '1.0.0') === 0, '1.0 与 1.0.0 相等')
  assert(compareVersions('1.2.0', '1.1.9') === 1, '1.2.0 > 1.1.9')
  assert(compareVersions('0.9.10', '0.9.9') === 1, '0.9.10 > 0.9.9（按数字段比，不按字符串）')
  assert(compareVersions('v2.0.0', '1.9.9') === 1, 'v 前缀不影响比较')

  console.log('\n[2] 地址策略')
  assertWorkshopUrl('https://a.example.com/x.dshpet')
  ok('https 公网地址放行')
  throws(() => assertWorkshopUrl('http://a.example.com/x'), 'https', 'http 被拒')
  throws(() => assertWorkshopUrl('file:///C:/x.dshpet'), 'https', 'file: 被拒')
  throws(() => assertWorkshopUrl('ftp://a.example.com/x'), 'https', 'ftp 被拒')
  throws(() => assertWorkshopUrl('https://localhost/x'), '本机或内网', 'localhost 被拒')
  throws(() => assertWorkshopUrl('https://foo.local/x'), '本机或内网', '.local 被拒')
  throws(() => assertWorkshopUrl('https://127.0.0.1/x'), '本机或内网', '127.0.0.1 被拒')
  throws(() => assertWorkshopUrl('https://192.168.1.9/x'), '本机或内网', '192.168.x 被拒')
  throws(() => assertWorkshopUrl('https://10.1.2.3/x'), '本机或内网', '10.x 被拒')
  throws(() => assertWorkshopUrl('https://[::1]/x'), '本机或内网', '::1 被拒')
  throws(() => assertWorkshopUrl('https://user:pw@a.example.com/x'), '账号密码', '带账号密码被拒')

  console.log('\n[3] 索引归一化')
  const norm = normalizeIndex({
    schema: WORKSHOP_SCHEMA,
    updatedAt: 'x',
    items: [
      item(),
      item({ id: 'BAD ID' }),
      item({ id: 'builtin' }),
      item({ id: 'dup-id' }),
      item({ id: 'dup-id', name: '重复的' }),
      item({ id: 'ok-2', name: '第二张', tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], license: 'WTFPL' }),
    ],
  })
  assert(norm.items.length === 3, '非法 id / builtin / 重复 id 被丢掉（3 条留下）')
  assert(norm.items.find((x) => x.id === 'ok-2').tags.length === 5, '标签最多 5 个')
  assert(norm.items.find((x) => x.id === 'ok-2').license === 'All-Rights-Reserved', '不认识的许可退回 All-Rights-Reserved')
  assert(norm.items[0].sha256 === pkgSha, 'sha256 保留小写原值')
  throws(() => normalizeIndex({ items: null }), 'items', '缺 items 数组的索引被拒')

  console.log('\n[4] 列表 + 安装状态 + 缓存')
  const index = {
    schema: WORKSHOP_SCHEMA,
    updatedAt: '2026-12-15T00:00:00Z',
    items: [
      item({ id: 'local-skin', version: '1.2.0', installStateHint: 'installed' }),
      item({ id: 'newer-skin', name: '更新版', version: '9.0.0', downloadUrl: DL + '/newer.dshpet', sha256: pkgSha, bytes: pkgBytes }),
      item({ id: 'blocked-skin', name: '下架的', blocked: true }),
      item({ id: 'future-skin', name: '要新插件', minPluginVersion: '9.9.9' }),
    ],
  }
  /* ⚠️ 每个路由都返回**新建的 Response**：Response 的 body 只能读一次，
   *    复用同一个实例第二次就变空 body（第一版测试就栽在这）。 */
  const fetchImpl = makeFetch({
    [INDEX_URL]: () => jsonRes(index),
    [DL + '/local-skin-1.2.0.dshpet']: () => binRes(pkgBuf),
    [DL + '/newer.dshpet']: () => binRes(pkgBuf),
  })
  const ws = createWorkshop({ stateDir, pluginDir, skins, currentVersion: '1.1.0', indexUrl: INDEX_URL, fetchImpl, now: () => clock })

  const l1 = await ws.list()
  assert(l1.ok && l1.source === 'remote', '第一次列表走远端')
  assert(l1.items.length === 4, '四张卡都在')
  const by = (id) => l1.items.find((x) => x.id === id)
  assert(by('local-skin').installState === 'installed', '本地同版本 → installed')
  assert(by('blocked-skin').installState === 'blocked', '下架 → blocked')
  assert(by('future-skin').installState === 'tooNew', '要求更高插件版本 → tooNew')
  assert(by('local-skin').installedVersion === '1.2.0', '回传本地版本号')
  const q1 = await ws.list({ q: '更新版' })
  assert(q1.items.length === 1 && q1.items[0].id === 'newer-skin', '搜索按名字命中')
  const q2 = await ws.list({ q: '作者' })
  assert(q2.items.length >= 1, '搜索也能按作者命中')
  const t1 = await ws.list({ tag: '治愈' })
  assert(t1.items.length >= 1, '标签过滤命中')
  const s1 = await ws.list({ sort: 'name' })
  assert(s1.items[0].name.localeCompare(s1.items[1].name, 'zh-CN') <= 0, 'sort=name 生效')
  assert(existsSync(join(stateDir, 'workshop', 'index-cache.json')), '索引缓存落盘')
  const callsAfterFirst = fetchImpl.calls.length
  clock += 60_000
  await ws.list()
  assert(fetchImpl.calls.length === callsAfterFirst, 'TTL 内不再联网（直接吃缓存）')

  console.log('\n[5] 缓存过期与离线兜底')
  clock += 11 * 60_000
  await ws.list()
  assert(fetchImpl.calls.length > callsAfterFirst, '过期后重新拉远端')
  // 远端挂掉 + 有缓存 ⇒ stale
  const brokenFetch = makeFetch({})
  const wsBroken = createWorkshop({ stateDir, pluginDir, skins, currentVersion: '1.1.0', indexUrl: INDEX_URL, fetchImpl: brokenFetch, now: () => clock })
  const l2 = await wsBroken.list({ force: true })
  assert(l2.source === 'cache' && l2.stale === true, '远端挂了回缓存并标 stale')
  assert(typeof l2.staleMinutes === 'number', '带上缓存年龄（分钟）')
  // 远端挂掉 + 无缓存 ⇒ bundled
  const emptyDir = mkdtempSync(join(tmpdir(), 'pet-workshop-test-empty-'))
  try {
    const skinsEmpty = createSkins({ stateDir: emptyDir, pluginDir })
    const wsEmpty = createWorkshop({ stateDir: emptyDir, pluginDir, skins: skinsEmpty, currentVersion: '1.1.0', indexUrl: INDEX_URL, fetchImpl: makeFetch({}), now: () => clock })
    const l3 = await wsEmpty.list({ force: true })
    assert(l3.source === 'bundled' && l3.stale === true, '没有缓存时用内置清单兜底')
    assert(l3.items.length === 0, '内置清单目前是空的（还没上架形象）')
  } finally { rmSync(emptyDir, { recursive: true, force: true }) }

  console.log('\n[6] 304 与超大索引')
  const etagFetch = makeFetch({
    [INDEX_URL]: (opt) => (opt.headers && opt.headers['if-none-match'])
      ? new Response(null, { status: 304 })
      : jsonRes(index, { etag: '"abc"' }),
  })
  const clock2 = { t: clock + 20 * 60_000 }
  const ws304 = createWorkshop({ stateDir, pluginDir, skins, currentVersion: '1.1.0', indexUrl: INDEX_URL, fetchImpl: etagFetch, now: () => clock2.t })
  await ws304.list({ force: true })
  clock2.t += 20 * 60_000
  const l304 = await ws304.list()
  assert(l304.source === 'cache' && l304.stale === false, '304 时用缓存且不算 stale')
  const hugeFetch = makeFetch({
    [INDEX_URL]: () => new Response(null, { status: 200, headers: { 'content-length': String(3 * 1024 * 1024) } }),
  })
  const wsHuge = createWorkshop({ stateDir, pluginDir, skins, currentVersion: '1.1.0', indexUrl: INDEX_URL, fetchImpl: hugeFetch, now: () => clock })
  const lHuge = await wsHuge.list({ force: true })
  assert(lHuge.source === 'cache' && /2MB/.test(lHuge.reason), '索引 >2MB 被拦并回缓存')

  console.log('\n[7] 安装成功与状态')
  const dirNew = mkdtempSync(join(tmpdir(), 'pet-workshop-test-new-'))
  try {
    const skinsNew = createSkins({ stateDir: dirNew, pluginDir })
    const wsNew = createWorkshop({ stateDir: dirNew, pluginDir, skins: skinsNew, currentVersion: '1.1.0', indexUrl: INDEX_URL, fetchImpl, now: () => clock })
    const r = await wsNew.install('local-skin')
    assert(r.ok === true && r.id === 'local-skin', '正常安装成功')
    assert(existsSync(join(dirNew, 'skins', 'local-skin', 'model.psd')), 'PSD 落盘')
    assert(r.setCurrent === false, '默认不切换当前形象')
    const exp = wsNew.exportSkin('local-skin')
    assert(exp.filename === 'local-skin-1.2.0.dshpet', '导出文件名由工坊转发给形象库')
    await throwsAsync(wsNew.install('local-skin'), '已经装过', '同一张再装（不 force）被拒')
    const again = await wsNew.install('local-skin', { force: true })
    assert(again.ok === true, 'force 覆盖安装成功')
  } finally { rmSync(dirNew, { recursive: true, force: true }) }

  console.log('\n[8] 安装安全闸')
  /* ⚠️ 每个用例都开**全新的形象库 + 缓存目录**：索引缓存写在 stateDir 里，
   *    共用目录会让上一节缓存的索引盖住这一节的索引（第一版测试就栽在这）。 */
  const temps = []
  const freshWs = (routes) => {
    const d = mkdtempSync(join(tmpdir(), 'pet-workshop-test-gate-'))
    temps.push(d)
    const s2 = createSkins({ stateDir: d, pluginDir })
    return createWorkshop({
      stateDir: d, pluginDir, skins: s2, currentVersion: '1.1.0', indexUrl: INDEX_URL,
      fetchImpl: makeFetch(routes), now: () => clock,
    })
  }
  const mk = (buf, over = {}) => freshWs({
    [INDEX_URL]: () => jsonRes({ schema: WORKSHOP_SCHEMA, items: [item(over)] }),
    [DL + '/p.dshpet']: () => binRes(buf),
  })
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', sha256: 'f'.repeat(64) })
    await throwsAsync(w.install('local-skin', { force: true }), 'sha256', 'sha256 不符被拒')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', bytes: pkgBytes + 1 })
    await throwsAsync(w.install('local-skin', { force: true }), '大小对不上', 'bytes 不符被拒')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', id: 'other-skin' })
    await throwsAsync(w.install('other-skin', { force: true }), 'id 和索引不一致', '包 id 与索引不一致被拒')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', version: '9.9.9' })
    await throwsAsync(w.install('local-skin', { force: true }), '版本和索引不一致', '包版本与索引不一致被拒')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', blocked: true })
    await throwsAsync(w.install('local-skin', { force: true }), '下架', '下架的卡不能装')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', minPluginVersion: '9.9.9' })
    await throwsAsync(w.install('local-skin', { force: true }), '需要更新的桌宠插件', 'minPluginVersion 不够被拒')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', sha256: '' })
    await throwsAsync(w.install('local-skin', { force: true }), 'sha256', '索引缺 sha256 拒绝安装')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: 'http://workshop.test/p.dshpet' })
    await throwsAsync(w.install('local-skin', { force: true }), 'https', 'http 下载地址被拒')
  }
  {
    const w = mk(pkgBuf, { downloadUrl: DL + '/p.dshpet', bytes: 0 })
    const bad = await ws.install('no-such-id').catch((e) => e)
    assert(String(bad.message).includes('工坊里没有'), '不存在的 id 被拒（人话）')
  }

  console.log('\n[9] 重定向与超大包')
  {
    const routes = {
      [INDEX_URL]: () => jsonRes({ schema: WORKSHOP_SCHEMA, items: [item({ downloadUrl: 'https://workshop.test/r0' })] }),
    }
    for (let i = 0; i < 5; i++) {
      routes['https://workshop.test/r' + i] = () => new Response(null, { status: 302, headers: { location: 'https://workshop.test/r' + (i + 1) } })
    }
    const w = freshWs(routes)
    await throwsAsync(w.install('local-skin', { force: true }), '重定向太多', '重定向超过 3 次被拒')
  }
  {
    const routes = {
      [INDEX_URL]: () => jsonRes({ schema: WORKSHOP_SCHEMA, items: [item({ downloadUrl: 'https://workshop.test/big' })] }),
      'https://workshop.test/big': () => new Response(null, { status: 200, headers: { 'content-length': String(60 * 1024 * 1024) } }),
    }
    const w = freshWs(routes)
    await throwsAsync(w.install('local-skin', { force: true }), '太大', '包超过 50MB 被拒')
  }
  {
    const routes = {
      [INDEX_URL]: () => jsonRes({ schema: WORKSHOP_SCHEMA, items: [item({ downloadUrl: 'https://workshop.test/jump' })] }),
      'https://workshop.test/jump': () => new Response(null, { status: 302, headers: { location: DL + '/local-skin-1.2.0.dshpet' } }),
      [DL + '/local-skin-1.2.0.dshpet']: () => binRes(pkgBuf),
    }
    const w = freshWs(routes)
    const r = await w.install('local-skin', { force: true })
    assert(r.ok === true, '一次重定向（≤3）能正常装')
  }
  for (const d of temps) rmSync(d, { recursive: true, force: true })

  console.log('\n[10] status/refresh 不偷偷联网')
  {
    const before = fetchImpl.calls.length
    const st = ws.status()
    assert(fetchImpl.calls.length === before, 'status() 不发网络请求')
    assert(st.ok && typeof st.itemCount === 'number', 'status 回报条目数与来源')
    assert(Array.isArray(st.licenses) && st.licenses.length === LICENSES.length, 'status 带上许可枚举')
    const beforeR = fetchImpl.calls.length
    const rf = await ws.refresh()
    assert(fetchImpl.calls.length > beforeR, 'refresh() 才会主动联网')
    assert(rf.ok === true && rf.source === 'remote', 'refresh 成功回报 remote')
  }
} catch (e) {
  bad('测试自己炸了：' + String((e && e.stack) || e))
} finally {
  rmSync(stateDir, { recursive: true, force: true })
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
