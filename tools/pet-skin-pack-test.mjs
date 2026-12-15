/**
 * .dshpet 打包/导出/预检 离线单测（创意工坊地基）
 * 跑法：node tools/pet-skin-pack-test.mjs
 *
 * 全离线：临时目录造一套形象 + 手写 zip 解析器做独立校验，不碰真状态目录、
 * 不启宿主、不连网络、不依赖任何 zip 库。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import {
  createSkins, crc32, zipEntries, inspectPackage, unzip,
  SKIN_SCHEMA, BUILTIN_ID, REGISTRY_SCHEMA,
} from '../lib/pet-skin.mjs'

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

/* ── 造素材 ─────────────────────────────────────────────────────────── */
const makePsd = (bytes = 26) => {
  const b = Buffer.alloc(Math.max(26, bytes))
  b.write('8BPS', 0, 'latin1')
  b.writeUInt16BE(1, 4)
  b.writeUInt16BE(4, 12)
  b.writeUInt32BE(320, 14)   // height
  b.writeUInt32BE(320, 18)   // width
  b.writeUInt16BE(8, 22)
  b.writeUInt16BE(3, 24)
  return b
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const manifestText = (over = {}) => JSON.stringify({
  schema: SKIN_SCHEMA, id: 'demo-xiaoyu', name: '示例小鱼', author: '测试作者',
  version: '1.2.0', canvas: 320, layers: ['face'], preview: 'preview.png',
  expressions: 'expressions.json', rig: 'rig.json', ...over,
}, null, 2)

/** 手写一套形象目录 + registry（不经 install，避免用被测代码造被测数据）。 */
function seedSkin(stateDir, id, files) {
  const dir = join(stateDir, 'skins', id)
  mkdirSync(join(dir, 'layers'), { recursive: true })
  for (const [name, data] of Object.entries(files)) {
    const full = join(dir, name)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, data)
  }
  /* ⚠️ 必须**合并**已有 registry，不能整份覆盖 —— 覆盖会把前面种的形象弄丢。 */
  const regFile = join(stateDir, 'skins', 'registry.json')
  let reg = { schema: REGISTRY_SCHEMA, current: id, skins: {}, primaryByPersona: {}, personaVoices: {}, builtin: {} }
  try {
    const prev = JSON.parse(readFileSync(regFile, 'utf8'))
    if (prev && prev.schema === REGISTRY_SCHEMA) reg = prev
  } catch { /* 第一次种就新建 */ }
  reg.current = id
  reg.skins = { ...(reg.skins || {}), [id]: {
    name: '示例小鱼', author: '测试作者', version: '1.2.0', canvas: 320,
    preview: 'preview.png', psd: 'model.psd', expressions: 'expressions.json', rig: 'rig.json',
    layers: ['face'], voiceId: 'zh-CN-XiaoyiNeural', voicePitch: '+7Hz', voiceRate: '+5%',
    callAddress: '主人', callSelfName: '小鱼', boundPersonas: ['infp'],
  } }
  writeFileSync(regFile, JSON.stringify(reg, null, 2))
  return dir
}

/* ── 独立 zip 解析（不复用 unzip，用来交叉验证我们写出来的包合法） ── */
/** 测试专用的"坏包"写入器：**故意不过白名单**，用来喂对抗性输入。
 *  （不能拿生产侧 zipEntries 造坏包——它自己就会先把 .exe / ../ 挡掉。） */
function rawZip(entries) {
  const locals = [], centrals = []
  let offset = 0
  for (const [name, content] of entries) {
    const nb = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0, 8); lh.writeUInt32LE(crc32(data), 14)
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(nb.length, 26)
    locals.push(lh, nb, data)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0, 10); ch.writeUInt32LE(crc32(data), 16)
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42)
    centrals.push(ch, nb)
    offset += lh.length + nb.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const eo = Buffer.alloc(22)
  eo.writeUInt32LE(0x06054b50, 0)
  eo.writeUInt16LE(entries.length, 8); eo.writeUInt16LE(entries.length, 10)
  eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eo])
}

function parseZip(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('no eocd')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = []
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central header')
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const compSize = buf.readUInt32LE(p + 20)
    const rawSize = buf.readUInt32LE(p + 24)
    const fnLen = buf.readUInt16LE(p + 28)
    const exLen = buf.readUInt16LE(p + 30)
    const cmLen = buf.readUInt16LE(p + 32)
    const localOff = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + fnLen)
    p += 46 + fnLen + exLen + cmLen
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('bad local header')
    const lfn = buf.readUInt16LE(localOff + 26)
    const lex = buf.readUInt16LE(localOff + 28)
    const start = localOff + 30 + lfn + lex
    const comp = buf.subarray(start, start + compSize)
    const raw = method === 8 ? inflateRawSync(comp) : Buffer.from(comp)
    if (raw.length !== rawSize) throw new Error('size mismatch ' + name)
    out.push({ name, method, crc, raw, crcOk: crc32(raw) === crc })
  }
  return out
}

const stateDir = mkdtempSync(join(tmpdir(), 'pet-pack-test-'))
try {
  const skins = createSkins({ stateDir, pluginDir })
  const id = 'demo-xiaoyu'
  seedSkin(stateDir, id, {
    'manifest.json': Buffer.from(manifestText(), 'utf8'),
    'model.psd': makePsd(2048),
    'preview.png': PNG,
    'rig.json': Buffer.from('{"v":1}', 'utf8'),
    'expressions.json': Buffer.from('{"presets":[]}', 'utf8'),
    'layers/face.png': Buffer.from([1, 2, 3, 4]),
    'layers/body.png': Buffer.from([5, 6, 7, 8]),
    'sfx-click.wav': Buffer.from('RIFFxxxxWAVE', 'latin1'),
    'secret.txt': Buffer.from('不该进包', 'utf8'),
    'layers/bad.jpg': Buffer.from([9, 9, 9]),
  })

  console.log('\n[1] 打包往返')
  const buf = skins.packSkin(id)
  const files = unzip(buf)
  assert(files.has('manifest.json'), '包里有 manifest.json')
  assert(files.has('model.psd'), '包里有 model.psd')
  assert(files.has('preview.png'), '包里有 preview.png')
  assert(files.has('rig.json') && files.has('expressions.json'), 'rig/expressions 跟着进包')
  assert(files.get('layers/face.png').equals(Buffer.from([1, 2, 3, 4])), 'layers/face.png 字节完全一致')
  assert(files.get('model.psd').equals(makePsd(2048)), 'PSD 字节完全一致（没被二次压缩弄坏）')

  console.log('\n[2] 白名单')
  assert(!files.has('secret.txt'), '目录里的 secret.txt 没被打包')
  assert(!files.has('layers/bad.jpg'), '非 png 的 layers 文件没被打包')
  assert(files.has('sfx-click.wav'), 'sfx-*.wav 进包')

  console.log('\n[3] 私有字段不外泄')
  const packedManifest = JSON.parse(files.get('manifest.json').toString('utf8'))
  assert(!('voiceId' in packedManifest) && !('callAddress' in packedManifest) && !('boundPersonas' in packedManifest), '声音/称呼/人格绑定没进 manifest')
  assert(!files.has('registry.json'), 'registry.json 没进包')
  const dirty = seedSkin(stateDir, 'dirty-xiaoyu', {
    'manifest.json': Buffer.from(JSON.stringify({
      schema: SKIN_SCHEMA, id: 'dirty-xiaoyu', name: '脏包', canvas: 320,
      psd: 'model.psd', preview: 'preview.png',
        authorPath: '作者的桌面原路径', psUser: '作者',
    }), 'utf8'),
    'model.psd': makePsd(512),
    'preview.png': PNG,
  })
  assert(existsSync(dirty), '脏包素材写好了')
  const dirtyManifest = JSON.parse(unzip(skins.packSkin('dirty-xiaoyu')).get('manifest.json').toString('utf8'))
  assert(!('authorPath' in dirtyManifest) && !('psUser' in dirtyManifest), '磁盘 manifest 里的本机痕迹没跟着导出')

  console.log('\n[4] CRC32 与 zip 结构（独立解析，不靠 unzip）')
  assert(crc32(Buffer.from('123456789')) === 0xcbf43926, 'CRC32 标准样例 123456789 → 0xCBF43926')
  assert(crc32(Buffer.alloc(0)) === 0, '空 buffer 的 CRC32 是 0')
  const parsed = parseZip(buf)
  assert(parsed.length === unzip(buf).size, '中央目录条数与 unzip 结果一致')
  assert(parsed.every((e) => e.crcOk), '我们写出的每条 CRC 都能被独立算回来')
  assert(parsed.some((e) => e.method === 8) && parsed.some((e) => e.method === 0), '同时用到 deflate 与 store 两种方式')
  assert(parsed.find((e) => e.name === 'model.psd').method === 0, 'PSD 走 store（不再二次压缩）')
  assert(parsed.find((e) => e.name === 'manifest.json').method === 8, 'manifest.json 走 deflate')

  console.log('\n[5] 预检口径')
  const ins = inspectPackage(buf)
  assert(ins.manifest.id === id && ins.manifest.version === '1.2.0', 'inspectPackage 返回归一化 manifest')
  assert(ins.totalBytes === ins.entries.reduce((a, b) => a + b.bytes, 0), 'totalBytes 等于各条之和')
  assert(ins.entries.length === parsed.length, 'entries 条数与实际一致')
  const bom = zipEntries([
    { name: 'manifest.json', data: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(manifestText())]) },
    { name: 'model.psd', data: makePsd(64) },
    { name: 'preview.png', data: PNG },
  ])
  assert(inspectPackage(bom).manifest.id === id, '带 UTF-8 BOM 的 manifest 能过预检')
  const badPsd = zipEntries([
    { name: 'manifest.json', data: Buffer.from(manifestText()) },
    { name: 'model.psd', data: Buffer.from('NOTAPSD' + 'x'.repeat(32), 'latin1') },
    { name: 'preview.png', data: PNG },
  ])
  throws(() => inspectPackage(badPsd), '8BPS', '坏 PSD 头被拦（提示 8BPS）')
  const evilExe = rawZip([
    ['manifest.json', Buffer.from(manifestText())],
    ['model.psd', makePsd(64)],
    ['evil.exe', Buffer.from([0])],
  ])
  throws(() => inspectPackage(evilExe), '不支持的文件类型', '包里的 evil.exe 被拦（扩展名闸）')
  const extraPng = rawZip([
    ['manifest.json', Buffer.from(manifestText())],
    ['model.psd', makePsd(64)],
    ['private-notes.png', PNG],
  ])
  throws(() => inspectPackage(extraPng), '不允许', '白名单外的 png 被拦（多余文件闸）')
  const traversal = rawZip([
    ['manifest.json', Buffer.from(manifestText())],
    ['model.psd', makePsd(64)],
    ['../x.png', PNG],
  ])
  throws(() => inspectPackage(traversal), '不安全', '穿越路径 ../x.png 被拦')
  throws(() => zipEntries([{ name: '../x.png', data: PNG }]), '不安全', '打包不给写穿越路径')
  throws(() => zipEntries([{ name: 'evil.exe', data: Buffer.from([0]) }]), '不支持的文件类型', '打包不给塞 .exe')
  throws(() => inspectPackage(Buffer.from('not a zip at all, definitely', 'latin1')), '不是有效', '非 zip 输入被拦')

  console.log('\n[6] 导出元信息')
  const exp = skins.exportSkin(id)
  assert(exp.filename === id + '-1.2.0.dshpet', '文件名 = <id>-<version>.dshpet')
  assert(exp.bytes === exp.buf.length && exp.bytes > 0, 'bytes 与 buf 长度一致')
  assert(/^[0-9a-f]{64}$/.test(exp.sha256), 'sha256 是 64 位十六进制')
  assert(skins.exportSkin(id).sha256 === exp.sha256, '同内容两次导出 sha256 相同（结果稳定）')

  console.log('\n[7] 拒绝不该导出的')
  throws(() => skins.packSkin(BUILTIN_ID), '不能导出', '内置小鱼不能导出')
  throws(() => skins.packSkin(''), '不能为空', '空 id 被拒')
  throws(() => skins.packSkin('no-such-skin'), '没有这个形象', '不存在的 id 被拒')
  rmSync(join(stateDir, 'skins', 'demo-xiaoyu'), { recursive: true, force: true })
  throws(() => skins.packSkin(id), '素材目录', '素材目录被删后导出被拒（不留坏包）')

  console.log('\n[8] 打出来的包能被"另一台机器"装回去')
  const stateDir2 = mkdtempSync(join(tmpdir(), 'pet-pack-test-2-'))
  try {
    const skins2 = createSkins({ stateDir: stateDir2, pluginDir })
    const pkg = skins.exportSkin('dirty-xiaoyu').buf
    const installed = skins2.install(pkg, { force: true })
    assert(installed.id === 'dirty-xiaoyu', '在空形象库里装包成功')
    assert(existsSync(join(stateDir2, 'skins', 'dirty-xiaoyu', 'model.psd')), 'PSD 落盘到新库')
    const again = skins2.exportSkin('dirty-xiaoyu').sha256
    assert(again === skins2.exportSkin('dirty-xiaoyu').sha256, '装回去再导出 sha256 稳定')
    throws(() => skins2.install(pkg), '已经有这个形象', '同 id 再装被拒（不偷偷覆盖）')
  } finally { rmSync(stateDir2, { recursive: true, force: true }) }

  console.log('\n[9] 大文件')
  const big = mkdtempSync(join(tmpdir(), 'pet-pack-test-big-'))
  try {
    const skins3 = createSkins({ stateDir: big, pluginDir })
    seedSkin(big, 'big-skin', {
      'manifest.json': Buffer.from(manifestText({ id: 'big-skin', name: '大鱼', psd: 'model.psd', preview: 'preview.png' })),
      'model.psd': makePsd(12 * 1024 * 1024),
      'preview.png': PNG,
    })
    const bigBuf = skins3.packSkin('big-skin')
    const bigFiles = unzip(bigBuf)
    assert(bigFiles.get('model.psd').length === 12 * 1024 * 1024, '12MB PSD 打进去还是 12MB')
    assert(inspectPackage(bigBuf).manifest.id === 'big-skin', '12MB 包能过预检')
  } finally { rmSync(big, { recursive: true, force: true }) }
} catch (e) {
  bad('测试自己炸了：' + String(e && e.stack || e))
} finally {
  rmSync(stateDir, { recursive: true, force: true })
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
