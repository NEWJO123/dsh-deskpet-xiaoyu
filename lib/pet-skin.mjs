/**
 * dsh-deskpet-xiaoyu —— 桌宠形象库
 * ============================================================================
 *
 * 包格式 .dshpet = zip：
 *   manifest.json  model.psd  layers/*.png  preview.png
 *   rig.json  expressions.json  sfx-*.wav（后三者可选）
 *
 * ⚠️ 三条硬规矩（都是踩过/核对过的真约束）：
 *   1. 仓库没有任何 zip 依赖（package.json 只有 schemastery），所以用 Node 内置
 *      zlib.inflateRawSync 自己解 zip —— 不装 adm-zip / yauzl / jszip。
 *   2. 导入包放状态目录 skins/<id>/，绝不放 assets/（插件升级会覆盖私货）。
 *   3. 包里的路径一律当不可信输入：拒绝 .. / 绝对路径 / 盘符 / 空段，
 *      解压后总大小与单文件大小都封顶，防止一个坏包把磁盘塞满。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync, renameSync, readdirSync } from 'node:fs'
import { join, resolve, extname, sep } from 'node:path'
import { inflateSync } from 'node:zlib'
import { inflateRawSync } from 'node:zlib'
import { deflateRawSync } from 'node:zlib'
import { randomBytes, createHash } from 'node:crypto'
import { BUILTIN_PERSONA_IDS, isPersonaId } from './pet-custom-persona.mjs'
import { cleanCallName } from './pet-call.mjs?v=1'

export const SKIN_SCHEMA = 'deskpet-skin/v1'
export const REGISTRY_SCHEMA = 'deskpet-skins/v1'
export const BUILTIN_ID = 'builtin'
export const SKIN_ACTION_IDS = ['idle', 'click', 'pat', 'speak', 'crosstalk']
export const DEFAULT_SKIN_ACTIONS = [...SKIN_ACTION_IDS]

/** 读 PSD 头（不解析图层）。PSD 头：8BPS / version / 6 保留 / channels / height / width / depth / mode。 */
export function readPsdHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 26) throw new Error('PSD 文件太短')
  if (buf.toString('latin1', 0, 4) !== '8BPS') throw new Error('不是 PSD（文件头不是 8BPS）')
  const version = buf.readUInt16BE(4)
  if (version !== 1) throw new Error('只支持 PSD 1.0（不接受 PSB）')
  const height = buf.readUInt32BE(14)
  const width = buf.readUInt32BE(18)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192) {
    throw new Error('PSD 画布尺寸不支持（要 1~8192 像素）')
  }
  return { width, height }
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const ALLOWED_EXT = new Set(['.png', '.psd', '.json', '.wav'])
const MAX_PACKAGE = 128 * 1024 * 1024
const MAX_SINGLE = 64 * 1024 * 1024
const MAX_ENTRIES = 512
/* ⭐ 2026-11-20 多自定义角色：这个数组只作「内置 + 老 custom」的默认键；
 *   真正的校验统一走 isPersonaId()，custom-xxx 不再被挡。 */
export const PERSONAS = [...BUILTIN_PERSONA_IDS, 'custom']

/** 包内路径：只许相对、只许 / 分隔、不许 .. / 盘符 / NUL / 空段。 */
export function isSafeRel(name) {
  if (!name || typeof name !== 'string') return false
  const n = name.replace(/\\/g, '/')
  if (n.startsWith('/') || n.includes('\0') || n.includes(':')) return false
  if (n.endsWith('/')) return false
  return !n.split('/').some((s) => s === '' || s === '.' || s === '..')
}

/**
 * 读 zip（store=0 / deflate=8），返回 Map<name, Buffer>。
 * 不走 zip64；桌宠包远达不到 4GB / 65535 条。
 */
export function unzip(buf, opts = {}) {
  const maxEntries = opts.maxEntries ?? MAX_ENTRIES
  const maxTotal = opts.maxTotal ?? MAX_PACKAGE
  const maxSingle = opts.maxSingle ?? MAX_SINGLE
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  if (b.length < 22) throw new Error('不是有效的 .dshpet 包（文件太短）')
  if (b.length > maxTotal) throw new Error('包太大')

  let eocd = -1
  const floor = Math.max(0, b.length - 65558)
  for (let i = b.length - 22; i >= floor; i--) {
    if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 .dshpet 包（找不到 zip 结尾）')

  const count = b.readUInt16LE(eocd + 10)
  const cdSize = b.readUInt32LE(eocd + 12)
  const cdOff = b.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new Error('不支持 zip64 包')
  if (count > maxEntries) throw new Error('包内文件太多')
  if (cdOff + cdSize > b.length) throw new Error('包内目录被截断')

  let p = cdOff
  const out = new Map()
  let total = 0
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new Error('包内目录损坏')
    const method = b.readUInt16LE(p + 10)
    const compSize = b.readUInt32LE(p + 20)
    const rawSize = b.readUInt32LE(p + 24)
    const fnLen = b.readUInt16LE(p + 28)
    const exLen = b.readUInt16LE(p + 30)
    const cmLen = b.readUInt16LE(p + 32)
    const localOff = b.readUInt32LE(p + 42)
    const name = b.toString('utf8', p + 46, p + 46 + fnLen)
    p += 46 + fnLen + exLen + cmLen

    // zip 里常有纯目录条目（layers/、文件夹），跳过它，别当成非法路径报错
    if (name.endsWith('/') || name.endsWith('\\')) continue
    if (!isSafeRel(name)) throw new Error('包里有不安全的路径：' + name)
    if (rawSize > maxSingle) throw new Error('包里有文件太大：' + name)
    total += rawSize
    if (total > maxTotal) throw new Error('解压后太大')
    if (!ALLOWED_EXT.has(extname(name).toLowerCase())) throw new Error('包里有不支持的文件类型：' + name)

    if (localOff + 30 > b.length || b.readUInt32LE(localOff) !== 0x04034b50) throw new Error('包内文件头损坏：' + name)
    const lfn = b.readUInt16LE(localOff + 26)
    const lex = b.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lfn + lex
    if (dataStart + compSize > b.length) throw new Error('包内文件被截断：' + name)

    const comp = b.subarray(dataStart, dataStart + compSize)
    let data
    if (method === 0) data = Buffer.from(comp)
    else if (method === 8) data = inflateRawSync(comp)
    else throw new Error('包里有不支持的压缩方式：' + name)
    if (data.length !== rawSize) throw new Error('包内文件大小对不上：' + name)
    out.set(name, data)
  }
  return out
}

/** 校验 manifest，返回归一化后的形象元数据。坏包一律抛人话错误，不静默兜底。 */
export function validateManifest(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('包里没有 manifest.json')
  if (String(m.schema || '') !== SKIN_SCHEMA) throw new Error('manifest.schema 不对（要 ' + SKIN_SCHEMA + '）')
  const id = String(m.id || '').trim()
  if (!ID_RE.test(id)) throw new Error('形象 id 只能是小写字母/数字/_/-：' + (id || '(空)'))
  if (id === BUILTIN_ID) throw new Error('builtin 是内置形象 id，不能用')
  const name = String(m.name || '').trim()
  if (!name) throw new Error('manifest.name 不能为空')
  const canvas = Number(m.canvas)
  if (!Number.isInteger(canvas) || canvas <= 0 || canvas > 8192) throw new Error('manifest.canvas 要是正整数')
  const pick = (v, d) => (typeof v === 'string' && v.trim() ? v.trim() : d)
  return {
    id, name,
    author: String(m.author || ''),
    version: String(m.version || ''),
    canvas,
    layers: Array.isArray(m.layers) ? m.layers.map(String) : [],
    preview: pick(m.preview, 'preview.png'),
    expressions: pick(m.expressions, 'expressions.json'),
    rig: pick(m.rig, 'rig.json'),
    psd: pick(m.psd, 'model.psd'),
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   ⭐ 2026-12-15 创意工坊地基：**打包侧**
   ──────────────────────────────────────────────────────────────────────────
   解包一路（unzip / validateManifest / install）早就有；这里补「打包」和
   「预检」，让本地形象能导出成 .dshpet，也让工坊在下载后有统一的验货口径。

   🔴 三条不许破的规矩（沿用文件头那三条）：
     1. 不引任何 zip 依赖 —— zlib.deflateRawSync + 手写 CRC32，不生成 zip64。
     2. 白名单只有一份（packageFileAllowed）：打包、预检、安装共用它，
        绝不许复制第二份出来（复制了就会两边漂移）。
     3. 导出的包**不携带** registry 私有字段（声音/称呼/人格绑定），
        manifest 重新生成，不把原包里作者塞的东西原样带出去。
   ══════════════════════════════════════════════════════════════════════════ */

/** 包内允许出现的文件——打包/预检/安装**共用这一份**。 */
export function packageFileAllowed(meta, name) {
  if (!meta || !isSafeRel(name)) return false
  if (name === 'manifest.json') return true
  for (const k of ['psd', 'preview', 'expressions', 'rig']) {
    if (meta[k] && name === meta[k]) return true
  }
  if (/^layers\/[^/]+\.png$/i.test(name)) return true
  if (/^sfx-[a-z0-9_-]+\.wav$/i.test(name)) return true
  return false
}

let crcTable = null
/** CRC32（zip 用的那种，多项式 0xEDB88320）。表只建一次。 */
export function crc32(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || [])
  if (!crcTable) {
    crcTable = new Int32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
      crcTable[i] = c
    }
  }
  let crc = -1
  for (let i = 0; i < b.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ b[i]) & 0xff]
  return (crc ^ -1) >>> 0
}

/* 固定 DOS 时间戳（2024-01-01 00:00）：不写本机时间，
   免得「谁在什么时候打的包」跟着包流出去。 */
const ZIP_DOS_DATE = ((2024 - 1980) << 9) | (1 << 5) | 1
const ZIP_DOS_TIME = 0
/* 这两种后缀本身已经压过，二次 deflate 只烧 CPU（PSD 动辄十几 MB）。 */
const ZIP_ALREADY_COMPRESSED = new Set(['.png', '.psd'])

/**
 * 打一个 zip（只 store=0 / deflate=8，不生成 zip64）。
 * @param entries [{ name, data }] —— name 必须已过 isSafeRel
 * @returns {Buffer}
 */
export function zipEntries(entries) {
  const list = Array.isArray(entries) ? entries : []
  if (!list.length) throw new Error('没有要打包的文件')
  if (list.length > 0xffff) throw new Error('包内文件太多（不支持 zip64）')
  const locals = []
  const centrals = []
  let offset = 0
  let total = 0
  for (const e of list) {
    const name = String((e && e.name) || '')
    if (!isSafeRel(name)) throw new Error('打包时发现不安全的路径：' + name)
    if (!ALLOWED_EXT.has(extname(name).toLowerCase())) throw new Error('打包时有不支持的文件类型：' + name)
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from((e && e.data) || [])
    if (data.length > MAX_SINGLE) throw new Error('单个文件太大：' + name)
    total += data.length
    if (total > MAX_PACKAGE) throw new Error('包太大（上限 ' + MAX_PACKAGE + ' 字节）')
    const deflated = deflateRawSync(data, { level: 6 })
    const method = (!ZIP_ALREADY_COMPRESSED.has(extname(name).toLowerCase()) && deflated.length < data.length) ? 8 : 0
    const body = method === 8 ? deflated : data
    const crc = crc32(data)
    const nameBuf = Buffer.from(name, 'utf8')
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)          // version needed
    lh.writeUInt16LE(0, 6)           // flags（名字全是 ASCII，不用 UTF-8 位）
    lh.writeUInt16LE(method, 8)
    lh.writeUInt16LE(ZIP_DOS_TIME, 10)
    lh.writeUInt16LE(ZIP_DOS_DATE, 12)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(body.length, 18)
    lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    lh.writeUInt16LE(0, 28)          // extra len
    locals.push(lh, nameBuf, body)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)          // version made by
    ch.writeUInt16LE(20, 6)          // version needed
    ch.writeUInt16LE(0, 8)           // flags
    ch.writeUInt16LE(method, 10)
    ch.writeUInt16LE(ZIP_DOS_TIME, 12)
    ch.writeUInt16LE(ZIP_DOS_DATE, 14)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(body.length, 20)
    ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt16LE(0, 30)          // extra
    ch.writeUInt16LE(0, 32)          // comment
    ch.writeUInt16LE(0, 34)          // disk
    ch.writeUInt16LE(0, 36)          // internal attrs
    ch.writeUInt32LE(0, 38)          // external attrs
    ch.writeUInt32LE(offset, 42)
    centrals.push(ch, nameBuf)
    offset += lh.length + nameBuf.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const eo = Buffer.alloc(22)
  eo.writeUInt32LE(0x06054b50, 0)
  eo.writeUInt16LE(0, 4)
  eo.writeUInt16LE(0, 6)
  eo.writeUInt16LE(list.length, 8)
  eo.writeUInt16LE(list.length, 10)
  eo.writeUInt32LE(cd.length, 12)
  eo.writeUInt32LE(offset, 16)
  eo.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, cd, eo])
}

/**
 * 验一个 .dshpet（**不落盘**）。装包、工坊下载、投稿发布都走这一份口径。
 * @returns { manifest, files: Map, entries: [{name,bytes}], totalBytes }
 */
export function inspectPackage(buf, opts = {}) {
  const files = unzip(buf, opts)
  const raw = files.get('manifest.json')
  if (!raw) throw new Error('包里没有 manifest.json')
  let txt = raw.toString('utf8')
  /* 手做的包常见 UTF-8 BOM —— 不剥掉 JSON.parse 就炸（B13）。 */
  if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1)
  let parsed
  try { parsed = JSON.parse(txt) } catch { throw new Error('manifest.json 不是合法 JSON') }
  const manifest = validateManifest(parsed)
  if (!files.has(manifest.psd)) throw new Error('包里没有 PSD：' + manifest.psd)
  const psd = files.get(manifest.psd)
  /* PSD 文件头必须 8BPS —— 坏包在这就拦下，别等鱼穿不上才发现（B15）。 */
  if (psd.length < 4 || psd.toString('latin1', 0, 4) !== '8BPS') {
    throw new Error('包里的 PSD 读不了（文件头不是 8BPS）——大概率导出/压缩时坏了，重新导一份再打包')
  }
  const entries = []
  let totalBytes = 0
  for (const [name, data] of files) {
    if (!packageFileAllowed(manifest, name)) throw new Error('包里有多余/不允许的文件：' + name)
    entries.push({ name, bytes: data.length })
    totalBytes += data.length
  }
  return { manifest, files, entries, totalBytes }
}

const cleanName = (v, fallback = '未命名桌宠') => {
  const s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
  return s || fallback
}
const cleanVoiceId = (v) => String(v ?? '').trim().slice(0, 80)
/* 这张卡试听时念的台词（每张卡独立；空 = 用默认试听句）。 */
const cleanVoiceSample = (v) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
const cleanVoicePitch = (v) => {
  const s = String(v ?? '').trim()
  if (!s) return ''
  const m = /^([+-]?\d{1,3})Hz$/i.exec(s)
  if (!m) throw new Error('音调格式不对（要 +10Hz / -5Hz 这种）')
  const n = Math.max(-50, Math.min(50, Number(m[1])))
  return (n >= 0 ? '+' : '') + n + 'Hz'
}
const cleanVoiceRate = (v) => {
  const s = String(v ?? '').trim()
  if (!s) return ''
  const m = /^([+-]?\d{1,3})%$/.exec(s)
  if (!m) throw new Error('语速格式不对（要 +10% / -5% 这种）')
  const n = Math.max(-50, Math.min(100, Number(m[1])))
  return (n >= 0 ? '+' : '') + n + '%'
}
/** 动作空数组合法（= 全部关掉）；字段缺失才用默认全开。 */
const cleanActions = (v) => {
  if (v === undefined || v === null) return [...DEFAULT_SKIN_ACTIONS]
  if (!Array.isArray(v)) throw new Error('动作设置要是数组')
  return [...new Set(v.map(String).filter((x) => SKIN_ACTION_IDS.includes(x)))]
}
const cleanExpressionMode = (v, fallback = 'custom') => {
  const s = String(v ?? '')
  return s === 'default' || s === 'custom' ? s : fallback
}
const defaultBuiltin = () => ({
  name: '默认小鱼',
  voiceId: '',
  voicePitch: '',
  voiceRate: '',
  voiceSample: '',
  actions: [...DEFAULT_SKIN_ACTIONS],
  actionsMode: 'all',
  expressionMode: 'custom',
  /* 每张卡自己的叫法；空 = 跟随全局（persona.json 的 address/selfName）。 */
  callAddress: '',
  callSelfName: '',
})
const withSkinDefaults = (s) => {
  let voicePitch = ''
  try { voicePitch = cleanVoicePitch(s.voicePitch || '') } catch { /* 老数据坏了就当没设置 */ }
  let voiceRate = ''
  try { voiceRate = cleanVoiceRate(s.voiceRate || '') } catch { /* 老数据坏了就当没设置 */ }
  let actions = [...DEFAULT_SKIN_ACTIONS]
  try { actions = cleanActions(s.actions) } catch { /* 同上 */ }
  return {
    ...s,
    name: cleanName(s.name),
    voiceId: s.voiceId === undefined ? '@persona' : cleanVoiceId(s.voiceId),
    voicePitch,
    voiceRate,
    voiceSample: cleanVoiceSample(s.voiceSample),
    actions,
    actionsMode: s.actionsMode === 'custom' || actions.length !== DEFAULT_SKIN_ACTIONS.length ? 'custom' : 'all',
    expressionMode: cleanExpressionMode(s.expressionMode, 'custom'),
    callAddress: cleanCallName(s.callAddress),
    callSelfName: cleanCallName(s.callSelfName),
  }
}

/**
 * 形象库。所有落盘都在 stateDir/skins/，内置小鱼永远回 assets/pet/sprite。
 * 返回的对象是纯同步 API，方便离线单测直接跑，不依赖 HTTP / 面板。
 */
export function createSkins({ stateDir, pluginDir, log = () => { } } = {}) {
  const root = () => join(stateDir, 'skins')
  const registryFile = () => join(root(), 'registry.json')
  const builtinDir = () => join(pluginDir, 'assets', 'pet', 'sprite')
  const ensureRoot = () => mkdirSync(root(), { recursive: true })

  /* ⭐ registry 丢了/坏了 ⇒ 扫 skins/ 目录把带 manifest.json 的形象重新登记
   *  （换电脑只拷了目录、手滑删了 registry 都能自愈）。每个实例只扫一次（B12）。 */
  let healed = false
  const healRegistry = (r) => {
    if (healed) return r
    healed = true
    let dirs = []
    try { dirs = readdirSync(root(), { withFileTypes: true }) } catch { return r }
    let changed = false
    for (const d of dirs) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue
      if (r.skins[d.name]) continue
      const mf = join(root(), d.name, 'manifest.json')
      if (!existsSync(mf)) continue
      try {
        let txt = readFileSync(mf, 'utf8')
        if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1)
        const m = JSON.parse(txt)
        r.skins[d.name] = {
          name: String(m.name || d.name), author: String(m.author || ''), version: String(m.version || ''),
          canvas: Number(m.canvas) || 320, preview: String(m.preview || 'preview.png'),
          psd: String(m.psd || 'model.psd'), expressions: 'expressions.json', rig: 'rig.json',
          boundPersonas: [], voiceId: '', layers: Array.isArray(m.layers) ? m.layers.map(String) : [],
        }
        changed = true
        log('skin re-registered from dir: ' + d.name)
      } catch { /* 这个目录的 manifest 坏了就跳过，不影响别的 */ }
    }
    if (changed) writeRegistry(r)
    return r
  }

  const readRegistry = () => {
    let raw = null
    try {
      const v = JSON.parse(readFileSync(registryFile(), 'utf8'))
      if (v && v.schema === REGISTRY_SCHEMA && v.skins && typeof v.skins === 'object' && !Array.isArray(v.skins)) raw = v
    } catch { /* 没有/坏了就当空库 */ }
    const r = raw || { schema: REGISTRY_SCHEMA, current: BUILTIN_ID, skins: {} }
    /* 老 registry 没这两个字段：补上，别让第一次读就炸。 */
    if (!r.primaryByPersona || typeof r.primaryByPersona !== 'object' || Array.isArray(r.primaryByPersona)) r.primaryByPersona = {}
    if (!r.personaVoices || typeof r.personaVoices !== 'object' || Array.isArray(r.personaVoices)) r.personaVoices = {}
    /* 内置小鱼也允许有卡片设置（声音/动作/表情），但不能删、不能改名。 */
    if (!r.builtin || typeof r.builtin !== 'object' || Array.isArray(r.builtin)) r.builtin = defaultBuiltin()
    return healRegistry(r)
  }
  const writeRegistry = (r) => {
    ensureRoot()
    writeFileSync(registryFile(), JSON.stringify(r, null, 2) + '\n', 'utf8')
  }

  /** 这张形象的素材**目录真的在吗**？
   *  ⭐ 2026-11-07（真 bug，实测）：registry 里还留着这条记录，但目录已经没了
   *   （换机器只拷了 registry.json / 主人手工清理 / 杀软隔离）。
   *   以前 current() 只看 registry 有没有这条 ⇒ 照样用这个 id ⇒
   *   素材回退成内置小鱼 ⇒ 主人看到"我那张卡不见了，她变回默认小鱼了"，
   *   而面板列表里根本没有这张卡，也没有任何解释。 */
  const exists = (id) => {
    if (!id) return false
    if (id === BUILTIN_ID) return true
    const r = readRegistry()
    if (!r.skins[id]) return false
    try { return existsSync(join(root(), id, 'manifest.json')) } catch { return false }
  }
  /** registry 里有、但素材目录已经没了的卡（面板要拿它去告诉主人）。 */
  const missingList = () => {
    try {
      const r = readRegistry()
      return Object.values(r.skins || {})
        .filter((s) => s && s.id && !existsSync(join(root(), s.id, 'manifest.json')))
        .map((s) => ({ id: String(s.id), name: String(s.name || s.id) }))
    } catch { return [] }
  }

  /** 形象目录（绝对路径）。找不到就退内置，保证桌宠永远有身体。 */
  const dirOf = (id) => {
    if (!id || id === BUILTIN_ID) return builtinDir()
    const r = readRegistry()
    if (!r.skins[id]) return builtinDir()
    const d = join(root(), id)
    return existsSync(join(d, 'manifest.json')) ? d : builtinDir()
  }

  /** 当前形象 id。**素材目录没了的不算**（2026-11-07）。 */
  const current = () => {
    const r = readRegistry()
    if (!r.current || r.current === BUILTIN_ID) return BUILTIN_ID
    return exists(r.current) ? r.current : BUILTIN_ID
  }

  /** 缩略图 URL。带 mtime 版本号 —— 缩略图重生成后，浏览器不会拿旧缓存
   *  （否则"补好了还是显示空白"，又是一次假成功）。 */
  const previewUrl = (id, rel) => {
    const base = id === BUILTIN_ID
      ? '/api/deskpet/pet/asset/sprite/' + (rel || 'preview.png')
      : '/api/deskpet/pet/skin/asset/' + encodeURIComponent(id) + '/' + String(rel || 'preview.png').split('/').map(encodeURIComponent).join('/')
    try {
      const f = join(dirOf(id), String(rel || 'preview.png'))
      if (existsSync(f)) return base + '?v=' + Math.round(statSync(f).mtimeMs)
    } catch { /* 拿不到 mtime 就用裸 URL */ }
    return base
  }

  const list = () => {
    const r = readRegistry()
    const b = withSkinDefaults({ ...defaultBuiltin(), ...(r.builtin || {}) })
    const out = [{
      id: BUILTIN_ID, name: b.name, author: '', version: '', canvas: 320,
      preview: 'preview.png', previewUrl: previewUrl(BUILTIN_ID),
      boundPersonas: ['*'], voiceId: b.voiceId, voicePitch: b.voicePitch, voiceRate: b.voiceRate, voiceSample: b.voiceSample, actions: b.actions, actionsMode: b.actionsMode,
      expressionMode: b.expressionMode, callAddress: b.callAddress, callSelfName: b.callSelfName,
      builtin: true, current: current() === BUILTIN_ID,
    }]
    for (const [id, s] of Object.entries(r.skins)) {
      if (!existsSync(join(root(), id, 'manifest.json'))) continue
      const clean = withSkinDefaults(s)
      out.push({
        ...clean, id, builtin: false,
        previewUrl: previewUrl(id, clean.preview),
        current: current() === id,
      })
    }
    return out
  }

  /** 导入一个 .dshpet（Buffer）。同 id 已存在时默认拒绝，不偷偷覆盖。
   *
   *  ⭐ 2026-12-15：验货口径统一到模块级 `inspectPackage()` —— 打包、工坊
   *  下载、手动导入三条路现在过**同一份**检查（unzip → manifest → PSD 头 →
   *  白名单），不会再出现「工坊放进来的包比手动导入宽松」这种分叉。 */
  const install = (buf, { force = false } = {}) => {
    const { files, manifest: meta } = inspectPackage(buf)
    if (![...files.keys()].some((k) => k.startsWith('layers/'))) {
      // 分层 PNG 是兜底；PSD 本身已经分层，所以这里只提示不拦
      log('skin ' + meta.id + ' 没带 layers/ 兜底图，靠 PSD 自带图层')
    }

    const r = readRegistry()
    const target = join(root(), meta.id)
    if ((r.skins[meta.id] || existsSync(target)) && !force) throw new Error('已经有这个形象了：' + meta.id + '（删掉再导，或勾选覆盖）')

    ensureRoot()
    const tmp = join(root(), '.tmp-' + meta.id + '-' + randomBytes(4).toString('hex'))
    mkdirSync(tmp, { recursive: true })
    try {
      for (const [name, data] of files) {
        const full = join(tmp, name)
        mkdirSync(resolve(full, '..'), { recursive: true })
        writeFileSync(full, data)
      }
      if (existsSync(target)) rmSync(target, { recursive: true, force: true })
      renameSync(tmp, target)
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true })
      throw e
    }

    const old = r.skins[meta.id]
    r.skins[meta.id] = withSkinDefaults({
      name: meta.name, author: meta.author, version: meta.version, canvas: meta.canvas,
      preview: meta.preview, psd: meta.psd, expressions: meta.expressions, rig: meta.rig,
      boundPersonas: Array.isArray(old?.boundPersonas) ? old.boundPersonas : [],
      /* 默认「跟随人格」：@persona = 用 personaVoices；'' = 不绑定（回全局默认）；
       * 其它值 = 指定语音档案 id。三态对应主人原话，不合并。 */
      voiceId: old?.voiceId === undefined ? '@persona' : String(old.voiceId),
      voicePitch: old?.voicePitch || '',
    voiceRate: old?.voiceRate || '',
      actions: old?.actions === undefined ? [...DEFAULT_SKIN_ACTIONS] : old.actions,
      /* 老包可能带自己的表情库；默认沿用旧行为（自定义表情）。 */
      expressionMode: old?.expressionMode || 'custom',
      /* 覆盖导入保留这张卡原来的称呼设置（跟声音设置一个原则）。 */
      callAddress: old?.callAddress || '',
      callSelfName: old?.callSelfName || '',
      layers: meta.layers,
    })
    /* ⭐ 全新用户（没有内置素材）导入形象 ⇒ 直接设为当前，
     *   不然 assetOk 永远查内置目录，桌宠根本起不来（B2）。 */
    if (r.current === BUILTIN_ID && !existsSync(join(builtinDir(), 'manifest.json'))) {
      r.current = meta.id
      log('skin auto-selected (no builtin assets): ' + meta.id)
    }
    writeRegistry(r)
    log('skin installed ' + meta.id)
    return { ...r.skins[meta.id], id: meta.id, builtin: false, previewUrl: previewUrl(meta.id, meta.preview), current: false }
  }

  /**
   * 从原始 PSD 直接建一套形象（2026-11-06 控制中心）。
   * - 只解析 PSD 头拿画布尺寸；图层由 Studio/运行时自己解析 PSD，不依赖 manifest.layers。
   * - 生成稳定 id；同名不冲突，显示名可重复（列表按 id 区分）。
   * - 可选 previewBuf 是客户端渲染出的 PNG；没有也不影响使用，只是列表暂无缩略图。
   */
  const installFromPsd = (buf, { name = '', layers = [], previewBuf = null } = {}) => {
    if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf)
    if (buf.length > MAX_PACKAGE) throw new Error('PSD 太大')
    const info = readPsdHeader(buf)
    const clean = cleanName(name)
    let id = 'skin-' + Date.now().toString(36) + randomBytes(2).toString('hex')
    let n = 0
    while (readRegistry().skins[id] || existsSync(join(root(), id))) {
      id = 'skin-' + Date.now().toString(36) + randomBytes(3).toString('hex')
      if (++n > 8) throw new Error('生成形象 id 失败，请重试')
    }
    const target = join(root(), id)
    const tmp = join(root(), '.tmp-' + id)
    mkdirSync(tmp, { recursive: true })
    try {
      writeFileSync(join(tmp, 'model.psd'), buf)
      if (previewBuf && previewBuf.length) {
        const pb = Buffer.from(previewBuf)
        if (pb.length > 5 * 1024 * 1024 || !pb.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
          throw new Error('预览图不是有效 PNG')
        }
        /* 🔴 2026-11-07：空白预览（全透明）不落盘 —— 卡片宁可显示「无预览」，
         *   也不要给主人一块空白让他以为形象坏了。 */
        if (pngHasVisiblePixel(pb)) writeFileSync(join(tmp, 'preview.png'), pb)
      }
      const manifest = {
        schema: SKIN_SCHEMA, id, name: clean, author: '', version: '',
        canvas: Math.max(info.width, info.height),
        layers: Array.isArray(layers) ? layers.map(String).slice(0, 512) : [],
        preview: 'preview.png', expressions: 'expressions.json', rig: 'rig.json',
      }
      writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
      if (existsSync(target)) rmSync(target, { recursive: true, force: true })
      renameSync(tmp, target)
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true })
      throw e
    }
    const r = readRegistry()
    r.skins[id] = withSkinDefaults({
      name: clean, author: '', version: '', canvas: Math.max(info.width, info.height),
      preview: 'preview.png', psd: 'model.psd', expressions: 'expressions.json', rig: 'rig.json',
      boundPersonas: [], voiceId: '@persona', voicePitch: '', voiceRate: '',
      actions: [...DEFAULT_SKIN_ACTIONS], expressionMode: 'default',
      layers: Array.isArray(layers) ? layers.map(String).slice(0, 512) : [],
    })
    if (r.current === BUILTIN_ID && !existsSync(join(builtinDir(), 'manifest.json'))) {
      r.current = id
      log('skin auto-selected (no builtin assets): ' + id)
    }
    writeRegistry(r)
    log('skin installed from psd ' + id)
    return { ...r.skins[id], id, builtin: false, previewUrl: previewUrl(id, 'preview.png'), current: false }
  }

  /** 手动「使用」：设当前形象；带人格时同时把它记为该人格的主形象，
   *  这样下次切回这个人格不会又被别的绑定抢走。 */
  const use = (id, persona = '') => {
    const r = readRegistry()
    if (id !== BUILTIN_ID) {
      if (!r.skins[id] || !existsSync(join(root(), id, 'manifest.json'))) throw new Error('没有这个形象：' + id)
      /* PSD 头不对的包切过去鱼也加载不了 —— 拦在这一步，鱼留在原身体（B15）。 */
      const psdName = r.skins[id].psd || 'model.psd'
      const psdFile = join(root(), id, psdName)
      if (!existsSync(psdFile)) throw new Error('这套形象的 PSD 不见了（' + psdName + '），删掉重导或换一套')
      let head = ''
      try { head = readFileSync(psdFile).toString('latin1', 0, 4) } catch { }
      if (head !== '8BPS') throw new Error('这套形象的 PSD 读不了（文件头不是 8BPS）——删掉重导，或先换一套')
    }
    r.current = id
    if (persona && isPersonaId(persona)) r.primaryByPersona[persona] = id
    writeRegistry(r)
    return current()
  }

  const remove = (id) => {
    if (id === BUILTIN_ID) throw new Error('内置小鱼不能删（它是升级兜底）')
    const r = readRegistry()
    if (!r.skins[id]) throw new Error('没有这个形象：' + id)
    rmSync(join(root(), id), { recursive: true, force: true })
    delete r.skins[id]
    for (const [k, v] of Object.entries(r.primaryByPersona)) if (v === id) delete r.primaryByPersona[k]
    if (r.current === id) r.current = BUILTIN_ID
    writeRegistry(r)
    return list()
  }

  /** 改名只改显示名；内部 id 不动，绑定表不会因为改名而失效。 */
  const rename = (id, name) => {
    if (id === BUILTIN_ID) throw new Error('内置小鱼的名字不能改')
    const r = readRegistry()
    if (!r.skins[id]) throw new Error('没有这个形象：' + id)
    const raw = String(name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
    if (!raw) throw new Error('名字不能为空')
    const clean = cleanName(raw)
    r.skins[id].name = clean
    writeRegistry(r)
    log('skin renamed ' + id + ' -> ' + clean)
    return withSkinDefaults(r.skins[id])
  }

  /** 卡片设置：声音 / 音调 / 语速 / 动作 / 表情模式 / 称呼。只改这一套形象。 */
  const updateSettings = (id, patch = {}) => {
    const r = readRegistry()
    const isBuiltin = id === BUILTIN_ID
    if (!isBuiltin && !r.skins[id]) throw new Error('没有这个形象：' + id)
    const s = isBuiltin ? (r.builtin || defaultBuiltin()) : r.skins[id]
    if (patch.voiceId !== undefined) s.voiceId = cleanVoiceId(patch.voiceId)
    if (patch.voicePitch !== undefined) s.voicePitch = cleanVoicePitch(patch.voicePitch)
    if (patch.voiceRate !== undefined) s.voiceRate = cleanVoiceRate(patch.voiceRate)
    if (patch.voiceSample !== undefined) s.voiceSample = cleanVoiceSample(patch.voiceSample)
    if (patch.actions !== undefined) s.actions = cleanActions(patch.actions)
    if (patch.actionsMode !== undefined) s.actionsMode = patch.actionsMode === 'custom' ? 'custom' : 'all'
    if (patch.expressionMode !== undefined) s.expressionMode = cleanExpressionMode(patch.expressionMode, s.expressionMode || 'custom')
    if (patch.callAddress !== undefined) s.callAddress = cleanCallName(patch.callAddress)
    if (patch.callSelfName !== undefined) s.callSelfName = cleanCallName(patch.callSelfName)
    const clean = withSkinDefaults(s)
    if (isBuiltin) r.builtin = clean
    else r.skins[id] = clean
    writeRegistry(r)
    return clean
  }

  /** 把浏览器生成的 PSD 缩略图存成预览图（只接受 PNG，5MB 封顶）。 */
  /** PNG 里到底有没有可见像素？
   *  🔴 2026-11-07（真 bug）：AI 拆图导出的 PSD 合成图是全透明的 ⇒
   *   按合成图生成的缩略图也是一张**全透明 PNG**（240×240，alpha 全 0）。
   *   卡片上就是一块空白，主人以为形象坏了。
   *   ⇒ 这一层把"空白缩略图"挡在落盘之前。
   *   解析不了的一律放行（宁可存一张怪图，也不误伤正常图）。 */
  const pngHasVisiblePixel = (buf) => {
    try {
      if (!buf || buf.length < 40) return true
      if (buf.readUInt32BE(0) !== 0x89504e47) return true
      let pos = 8, w = 0, h = 0, bd = 0, ct = 0
      const idat = []
      while (pos + 8 <= buf.length) {
        const len = buf.readUInt32BE(pos)
        const type = buf.toString('latin1', pos + 4, pos + 8)
        const data = buf.subarray(pos + 8, pos + 8 + len)
        if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9] }
        else if (type === 'IDAT') idat.push(data)
        else if (type === 'IEND') break
        pos += 12 + len
      }
      if (!w || !h || bd !== 8 || (ct !== 6 && ct !== 4) || !idat.length) return true
      const raw = inflateSync(Buffer.concat(idat))
      const bpp = ct === 6 ? 4 : 2
      const stride = w * bpp
      let prev = Buffer.alloc(stride)
      let off = 0
      for (let y = 0; y < h; y++) {
        const ft = raw[off++]
        const line = Buffer.from(raw.subarray(off, off + stride)); off += stride
        for (let x = 0; x < stride; x++) {
          const a = x >= bpp ? line[x - bpp] : 0
          const b = prev[x]
          const c = x >= bpp ? prev[x - bpp] : 0
          if (ft === 1) line[x] = (line[x] + a) & 255
          else if (ft === 2) line[x] = (line[x] + b) & 255
          else if (ft === 3) line[x] = (line[x] + ((a + b) >> 1)) & 255
          else if (ft === 4) {
            const p = a + b - c
            const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
            line[x] = (line[x] + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c))) & 255
          }
        }
        for (let x = 0; x < w; x++) if (line[x * bpp + bpp - 1] > 8) return true
        prev = line
      }
      return false
    } catch { return true }
  }

  const writePreview = (id, buf) => {
    if (id === BUILTIN_ID) throw new Error('内置小鱼的预览图不能改')
    if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf || [])
    if (!buf.length) throw new Error('预览图是空的')
    if (buf.length > 5 * 1024 * 1024) throw new Error('预览图太大')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    if (!buf.subarray(0, 8).equals(png)) throw new Error('预览图不是有效 PNG')
    if (!pngHasVisiblePixel(buf)) throw new Error('预览图是空白的（整张全透明）—— 这套 PSD 可能没有可显示的像素')
    const r = readRegistry()
    if (!r.skins[id]) throw new Error('没有这个形象：' + id)
    const dir = join(root(), id)
    if (!existsSync(join(dir, 'manifest.json'))) throw new Error('这套形象的目录不见了')
    writeFileSync(join(dir, 'preview.png'), buf)
    r.skins[id].preview = 'preview.png'
    writeRegistry(r)
    return previewUrl(id, 'preview.png')
  }

  /** 这张卡的称呼覆盖（空串 = 跟随全局）。内置小鱼同样支持。 */
  const callFor = (id) => {
    if (!id) return { callAddress: '', callSelfName: '' }
    const r = readRegistry()
    const s = id === BUILTIN_ID ? (r.builtin || defaultBuiltin()) : r.skins[id]
    if (!s) return { callAddress: '', callSelfName: '' }
    const clean = withSkinDefaults(s)
    return { callAddress: clean.callAddress, callSelfName: clean.callSelfName }
  }

  /** 卡片试听台词：空 = 用默认试听句。 */
  const voiceSampleFor = (id) => {
    if (!id) return ''
    const r = readRegistry()
    const s = id === BUILTIN_ID ? (r.builtin || defaultBuiltin()) : r.skins[id]
    return s ? cleanVoiceSample(s.voiceSample) : ''
  }

  /** 卡片音调覆盖：空串 = 跟随所选语音档案。 */
  const voicePitchFor = (id) => {
    if (!id) return ''
    const r = readRegistry()
    const s = id === BUILTIN_ID ? (r.builtin || defaultBuiltin()) : r.skins[id]
    if (!s) return ''
    try { return cleanVoicePitch(s.voicePitch || '') } catch { return '' }
  }

  /** 卡片语速覆盖：空串 = 跟随所选语音档案。 */
  const voiceRateFor = (id) => {
    if (!id) return ''
    const r = readRegistry()
    const s = id === BUILTIN_ID ? (r.builtin || defaultBuiltin()) : r.skins[id]
    if (!s) return ''
    try { return cleanVoiceRate(s.voiceRate || '') } catch { return '' }
  }

  /** 绑定：personas = [] 不绑定 / ['*'] 全部 / ['infp',...] 指定；voiceId 空串 = 不绑定。
   *  ⭐ 2026-11-07：内置小鱼也能绑（原来只认 r.skins ⇒ 报"没有这个形象：builtin"，
   *   跟同文件其它接口不一致）。 */
  const bind = (id, { personas, voiceId } = {}) => {
    const r = readRegistry()
    const isBuiltin = id === BUILTIN_ID
    if (!isBuiltin && !r.skins[id]) throw new Error('没有这个形象：' + id)
    const s = isBuiltin ? (r.builtin || defaultBuiltin()) : r.skins[id]
    if (personas !== undefined) {
      if (!Array.isArray(personas)) throw new Error('personas 要是数组')
      const clean = personas.map(String)
      if (clean.some((x) => x !== '*' && !isPersonaId(x))) throw new Error('personas 里有人格不认识：' + clean.join(','))
      s.boundPersonas = clean
    }
    if (voiceId !== undefined) s.voiceId = String(voiceId || '')
    if (isBuiltin) r.builtin = withSkinDefaults({ ...s, id: BUILTIN_ID })
    else r.skins[id] = s
    writeRegistry(r)
    return s
  }

  /** 某个人格能用哪些形象（含「绑定全部」），供面板列冲突让你选主形象。 */
  const candidatesFor = (persona) => list().filter((s) => {
    if (s.builtin) return false
    const bound = s.boundPersonas || []
    return bound.includes('*') || bound.includes(persona)
  })

  /** 冲突：同一个人格被多套形象绑上了 —— 面板列出来让主人选主形象，
   *  绝不「偷偷用最后一个」。primary 指向的形象没了也算冲突。 */
  const conflicts = () => personaIdsForConflictCheck().map((persona) => {
    const c = candidatesFor(persona)
    const primary = String(readRegistry().primaryByPersona[persona] || '')
    return {
      persona,
      candidates: c.map((s) => ({ id: s.id, name: s.name })),
      primary,
      needPick: c.length > 1 && (!primary || !c.some((s) => s.id === primary)),
    }
  }).filter((x) => x.candidates.length > 1)

  /** 冲突检查要覆盖所有真实出现过的人格（含自定义角色），不能只看内置六个。 */
  const personaIdsForConflictCheck = () => {
    const r = readRegistry()
    const out = new Set([...BUILTIN_PERSONA_IDS, ...Object.keys(r.primaryByPersona || {}), ...Object.keys(r.personaVoices || {})])
    for (const s of Object.values(r.skins || {})) {
      for (const p of (Array.isArray(s.boundPersonas) ? s.boundPersonas : [])) if (p !== '*') out.add(String(p))
    }
    return [...out].filter(isPersonaId)
  }

  /** 设某个人格的主形象（空串 = 撤掉，交回自动推断）。 */
  const setPrimary = (persona, skinId) => {
    if (!isPersonaId(persona)) throw new Error('人格不认识：' + persona)
    const r = readRegistry()
    const id = String(skinId || '')
    if (id && id !== BUILTIN_ID && !r.skins[id]) throw new Error('没有这个形象：' + id)
    if (id) r.primaryByPersona[persona] = id
    else delete r.primaryByPersona[persona]
    writeRegistry(r)
    return r.primaryByPersona
  }

  /** 人格默认语音档案（空串 = 不绑定）。 */
  const setPersonaVoice = (persona, voiceId) => {
    if (!isPersonaId(persona)) throw new Error('人格不认识：' + persona)
    const r = readRegistry()
    const id = String(voiceId || '')
    if (id) r.personaVoices[persona] = id
    else delete r.personaVoices[persona]
    writeRegistry(r)
    return r.personaVoices
  }

  /** 切人格时该用哪套形象：主形象 → 唯一的绑定形象 → 手动当前形象。
   *  ⚠️ 2026-11-07：**素材目录没了的不算数**（否则运行时会用一张不存在的卡）。 */
  const effectiveSkinId = (persona) => {
    const r = readRegistry()
    const p = String(r.primaryByPersona[persona] || '')
    if (p && exists(p)) return p
    const c = candidatesFor(persona).filter((x) => exists(x.id))
    if (c.length === 1) return c[0].id
    return current()
  }

  /** 语音档案解析三态：指定档案 > 跟随人格 > 不绑定（全局默认）。
   *  老 registry 没有 voiceId 字段时按「跟随人格」处理，不让旧包突然没声音。
   *  🔴🔴 2026-11-07 真 bug（实测坐实）：这里原来只查 `r.skins[skinId]`，
   *    而**内置小鱼存在 `r.builtin` 里**（不在 r.skins）⇒ 取不到 ⇒
   *    内置小鱼卡上选什么声音都被忽略，一律按「跟人格」走。
   *    最坑的是**半生效**：同文件的 voicePitchFor / updateSettings 都处理了 builtin
   *    ⇒ 内置小鱼的「音调」生效、「声音」不生效。
   *    ⇒ 现在跟 voicePitchFor 一样把 builtin 认进来。 */
  const voiceIdFor = ({ persona = '', skinId = '' } = {}) => {
    const r = readRegistry()
    const s = skinId
      ? (skinId === BUILTIN_ID ? (r.builtin || defaultBuiltin()) : (r.skins[skinId] || null))
      : null
    const raw = s ? s.voiceId : undefined
    const bound = raw === undefined ? '@persona' : String(raw)
    if (bound === '@persona') return String(r.personaVoices[persona] || '')
    if (bound === '') return ''   // 不绑定：不用任何档案，回全局语音设置
    return bound                  // 指定档案（或音色 id，voices.get 认得）
  }

  /** 给 /pet/skin/asset/<id>/<rel> 用的安全路径解析；越界/非法一律 null。 */
  const assetPath = (id, rel) => {
    if (!isSafeRel(rel)) return null
    const base = resolve(dirOf(id))
    const full = resolve(base, rel)
    if (!full.startsWith(base + sep)) return null
    if (!ALLOWED_EXT.has(extname(full).toLowerCase())) return null
    return existsSync(full) && statSync(full).isFile() ? full : null
  }

  /* ── 导出（创意工坊地基，2026-12-15） ────────────────────────────────
   * 为什么 manifest 要重新生成、而不是直接把磁盘上那份塞进包：
   *   磁盘上的 manifest.json 是**作者原包里的原文**（install 原样落盘）。
   *   作者可能在里面塞了本机路径、PS 用户名、历史记录之类的东西；
   *   导出等于把它二次传播。⇒ 这里只用 registry 里的公开字段重建一份，
   *   声音 id / 称呼 / 人格绑定这些私有设置**一个字都不进包**。 */
  const publicManifestOf = (id, rec) => {
    const clean = withSkinDefaults(rec || {})
    return {
      schema: SKIN_SCHEMA,
      id,
      name: clean.name,
      author: String(clean.author || ''),
      version: String(clean.version || ''),
      canvas: Number(clean.canvas) || 320,
      layers: Array.isArray(clean.layers) ? clean.layers.map(String) : [],
      preview: clean.preview || 'preview.png',
      expressions: clean.expressions || 'expressions.json',
      rig: clean.rig || 'rig.json',
      psd: clean.psd || 'model.psd',
    }
  }

  /** 把本地已装形象打成 .dshpet（Buffer）。内置小鱼不许导出。
   *  overrides 可覆盖 manifest 里的 name / author / version（投稿时用：
   *  本机导入的形象往往没填版本，投稿要写进包里才装得上）。 */
  const packSkin = (id, overrides = {}) => {
    const key = String(id || '').trim()
    if (!key) throw new Error('要导出的形象 id 不能为空')
    if (key === BUILTIN_ID) throw new Error('内置小鱼不能导出（它是插件自带素材，不是你做的形象）')
    const r = readRegistry()
    const rec = r.skins[key]
    if (!rec) throw new Error('没有这个形象：' + key)
    const dir = join(root(), key)
    if (!existsSync(join(dir, 'manifest.json'))) {
      throw new Error('这套形象的素材目录不见了：' + key + '（可能在别处被删了，先重新导入）')
    }
    const manifest = publicManifestOf(key, rec)
    if (overrides && typeof overrides === 'object') {
      const name = String(overrides.name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
      const author = String(overrides.author ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40)
      const version = String(overrides.version ?? '').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 20)
      if (name) manifest.name = name
      if (author) manifest.author = author
      if (version) manifest.version = version
    }
    if (!existsSync(join(dir, manifest.psd))) {
      throw new Error('这套形象缺 PSD（' + manifest.psd + '），导不出能装回去的包')
    }
    const files = [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') }]
    const push = (rel) => {
      const safe = String(rel || '')
      if (!safe || !isSafeRel(safe)) return
      if (files.some((f) => f.name === safe)) return
      const full = join(dir, safe)
      if (!existsSync(full)) return
      files.push({ name: safe, data: readFileSync(full) })
    }
    for (const rel of [manifest.psd, manifest.preview, manifest.expressions, manifest.rig]) push(rel)
    try {
      for (const d of readdirSync(join(dir, 'layers'), { withFileTypes: true })) {
        if (d.isFile() && /\.png$/i.test(d.name)) push('layers/' + d.name)
      }
    } catch { /* 没有 layers/ 纯 PSD 也能跑 */ }
    try {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (d.isFile() && /^sfx-[a-z0-9_-]+\.wav$/i.test(d.name)) push(d.name)
      }
    } catch { /* 没有音效同样不拦 */ }
    for (const f of files) {
      if (!packageFileAllowed(manifest, f.name)) throw new Error('导出时发现不该进包的文件：' + f.name)
    }
    const buf = zipEntries(files)
    /* 自检：打出来装不回去的包不算包。任何一条检查不过就直接抛，不给主人坏包。 */
    inspectPackage(buf)
    log('skin packed ' + key + ' (' + buf.length + ' bytes)')
    return buf
  }

  /** 导出：带文件名 / 大小 / sha256，直接给 HTTP 层用。 */
  const exportSkin = (id, overrides = {}) => {
    const key = String(id || '').trim()
    const buf = packSkin(key, overrides)
    const rec = readRegistry().skins[key] || {}
    const ov = (overrides && typeof overrides === 'object' && overrides.version)
      ? String(overrides.version).replace(/[^0-9A-Za-z._-]/g, '').slice(0, 20)
      : ''
    const version = ov || String(rec.version || '1.0.0').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 20) || '1.0.0'
    return {
      id: key,
      filename: key + '-' + version + '.dshpet',
      buf,
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
    }
  }

  return {
    root, builtinDir, dirOf, current, list, install, installFromPsd, use, remove,
    rename, updateSettings, writePreview, voicePitchFor, voiceRateFor, voiceSampleFor, callFor, bind,
    candidatesFor, conflicts, setPrimary, setPersonaVoice, effectiveSkinId,
    voiceIdFor, assetPath, previewUrl, readRegistry, writeRegistry,
    exists, missingList, packSkin, exportSkin,
  }
}
