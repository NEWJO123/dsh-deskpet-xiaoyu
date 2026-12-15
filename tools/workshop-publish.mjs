#!/usr/bin/env node
/**
 * 创意工坊投稿登记工具（维护者用，**默认只预览不写盘**）
 * ============================================================================
 *
 * 典型用法：
 *   node tools/workshop-publish.mjs --file spring-xiaoyu-1.0.0.dshpet \
 *        --preview preview.png --license CC-BY-4.0 --author 阿岚 --tags 治愈,原创
 *
 *   # 上面这条只打印「会变成什么样」；确认无误后再加 --write 真写：
 *   node tools/workshop-publish.mjs --file ... --write
 *
 * 🔴 这个脚本**只改本地文件**（workshop/index.json + workshop/packages/），
 *   绝不执行 git / push / 建 Release —— 那三步必须人工确认后手动来。
 *
 * 退出码：0 成功；1 失败（包不合规 / 参数错 / 写盘失败）。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs'
import { join, dirname, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { inspectPackage, unzip } from '../lib/pet-skin.mjs'
import { WORKSHOP_SCHEMA, LICENSES, normalizeIndex } from '../lib/pet-workshop.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = join(here, '..')
const DEFAULT_BASE = 'https://raw.githubusercontent.com/NEWJO123/dsh-deskpet-xiaoyu/main'
const PUBLIC_MANIFEST_KEYS = new Set([
  'schema', 'id', 'name', 'author', 'version', 'canvas', 'layers',
  'preview', 'expressions', 'rig', 'psd',
])

const die = (msg) => { console.error('❌ ' + msg); process.exit(1) }

function parseArgs(argv) {
  const out = { write: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[++i]
      if (v === undefined) die('参数 ' + a + ' 后面缺值')
      return v
    }
    if (a === '--file') out.file = next()
    else if (a === '--preview') out.preview = next()
    else if (a === '--license') out.license = next()
    else if (a === '--author') out.author = next()
    else if (a === '--tags') out.tags = next()
    else if (a === '--description') out.description = next()
    else if (a === '--name') out.name = next()
    else if (a === '--min-plugin') out.minPlugin = next()
    else if (a === '--base-url') out.baseUrl = next()
    else if (a === '--index') out.index = next()
    else if (a === '--write') out.write = true
    else if (a === '--dry') out.write = false
    else if (a === '-h' || a === '--help') out.help = true
    else die('不认识的参数：' + a)
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
if (args.help || !args.file) {
  console.log(`创意工坊投稿登记（默认 dry-run）

用法：
  node tools/workshop-publish.mjs --file <x.dshpet> [选项]

选项：
  --preview <png>        预览图（复制进 workshop/packages/）
  --name <名字>          覆盖 manifest 里的显示名
  --author <作者>        覆盖 manifest 里的作者
  --description <简介>   简介（≤500 字）
  --tags <a,b>           标签（≤5 个，每个 ≤12 字）
  --license <枚举>       ${LICENSES.join(' / ')}
  --min-plugin <版本>    需要的最低插件版本（可选）
  --base-url <url>       下载/预览的公网前缀（默认仓库 raw）
  --index <path>         索引文件（默认 workshop/index.json）
  --write                真写盘（不加就是只看）

⚠️ 只改本地文件；git / push / Release 一律人工。
`)
  process.exit(args.help ? 0 : 1)
}

const file = resolve(args.file)
if (!existsSync(file)) die('找不到包：' + file)
const indexFile = resolve(args.index || join(pluginRoot, 'workshop', 'index.json'))
const packagesDir = join(pluginRoot, 'workshop', 'packages')
const baseUrl = String(args.baseUrl || DEFAULT_BASE).replace(/\/+$/, '')

/* ── 1. 验包 ───────────────────────────────────────────────────────── */
const buf = readFileSync(file)
let inspected
try { inspected = inspectPackage(buf) } catch (e) { die('这个包不能用：' + String((e && e.message) || e)) }
const manifest = inspected.manifest
const sha256 = createHash('sha256').update(buf).digest('hex')
const bytes = buf.length

/* 原包 manifest 里有没有多余字段（可能带作者本机信息）——只提醒，不改包。 */
const rawManifest = (() => {
  try {
    let txt = unzip(buf).get('manifest.json').toString('utf8')
    if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1)
    return JSON.parse(txt)
  } catch { return null }
})()
const extraKeys = rawManifest ? Object.keys(rawManifest).filter((k) => !PUBLIC_MANIFEST_KEYS.has(k)) : []

/* ── 2. 元数据 ─────────────────────────────────────────────────────── */
const id = manifest.id
const version = String(manifest.version || '').trim() || die('manifest 里没有 version，先让作者补上再投稿')
const name = String(args.name || manifest.name || '').trim() || die('缺显示名（--name 或 manifest.name）')
const author = String(args.author || manifest.author || '').trim()
if (!author) die('缺作者（--author 或 manifest.author）')
const license = String(args.license || 'All-Rights-Reserved').trim()
if (!LICENSES.includes(license)) die('许可协议只能是：' + LICENSES.join(' / '))
const tags = String(args.tags || '')
  .split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean)
  .filter((s, i, a) => a.indexOf(s) === i).slice(0, 5)
if (tags.some((t) => t.length > 12)) die('单个标签不能超过 12 字')
const description = String(args.description || '').replace(/\s+/g, ' ').trim().slice(0, 500)
if (!description) die('缺简介（--description，≤500 字）')
const minPluginVersion = String(args.minPlugin || '').trim()

/* ── 3. 目标文件名（上传到 workshop/packages/） ───────────────────── */
const safeVer = version.replace(/[^0-9A-Za-z._-]/g, '')
const pkgName = id + '-' + safeVer + '.dshpet'
const previewName = id + '-' + safeVer + '-preview.png'
const previewSrc = args.preview ? resolve(args.preview) : ''
if (previewSrc && !existsSync(previewSrc)) die('找不到预览图：' + previewSrc)
if (previewSrc) {
  const head = readFileSync(previewSrc).subarray(0, 8)
  if (!head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) die('预览图不是 PNG')
}

/* ── 4. 读老索引，按 id 合并 ───────────────────────────────────────── */
let index = { schema: WORKSHOP_SCHEMA, updatedAt: '', items: [] }
if (existsSync(indexFile)) {
  try {
    index = normalizeIndex(JSON.parse(readFileSync(indexFile, 'utf8')))
  } catch (e) { die('现有索引读不了（先修好它）：' + String((e && e.message) || e)) }
}
const prev = index.items.find((x) => x.id === id)
const nowIso = new Date().toISOString()
const entry = {
  id,
  name,
  author,
  version,
  description,
  tags,
  license,
  previewUrl: previewSrc ? baseUrl + '/workshop/packages/' + encodeURIComponent(previewName) : '',
  downloadUrl: baseUrl + '/workshop/packages/' + encodeURIComponent(pkgName),
  sha256,
  bytes,
  canvas: manifest.canvas,
  minPluginVersion,
  createdAt: prev ? (prev.createdAt || nowIso) : nowIso,
  updatedAt: nowIso,
}
const items = index.items.filter((x) => x.id !== id)
items.unshift(entry)
items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
const next = { schema: WORKSHOP_SCHEMA, updatedAt: nowIso, items: items.slice(0, 200) }

/* ── 5. 打印 ───────────────────────────────────────────────────────── */
console.log('\n包：' + basename(file))
console.log('  id       : ' + id)
console.log('  名称     : ' + name + (args.name ? '（--name 覆盖）' : ''))
console.log('  版本     : ' + version + (prev ? '（索引里原来是 ' + prev.version + '，这次覆盖）' : '（新卡）'))
console.log('  作者     : ' + author + (args.author ? '（--author 覆盖）' : ''))
console.log('  许可     : ' + license)
console.log('  标签     : ' + (tags.length ? tags.join('、') : '（无）'))
console.log('  大小     : ' + (Math.round(bytes / 104857.6) / 10) + 'MB' + (bytes > 50 * 1024 * 1024 ? '  ⚠️ 超过工坊 50MB 上限' : ''))
console.log('  sha256   : ' + sha256)
console.log('  文件内条目: ' + inspected.entries.map((x) => x.name + '(' + x.bytes + ')').join(', '))
if (extraKeys.length) {
  console.log('\n⚠️ 原 manifest 里有非标准字段：' + extraKeys.join(', '))
  console.log('   （导出的包不会带它们；但如果你直接把原包发给别人，里面可能有作者本机信息）')
}
if (bytes > 50 * 1024 * 1024) die('包超过 50MB，工坊装不了（先压小 PSD 或删掉多余图层）')

console.log('\n索引变化：' + (prev ? '更新 1 条' : '新增 1 条') + '，共 ' + next.items.length + ' 条')
console.log('  ' + pkgName + ' → workshop/packages/')
if (previewSrc) console.log('  ' + previewName + ' → workshop/packages/')

if (!args.write) {
  console.log('\n（dry-run：什么都没写。确认无误后加 --write 再跑一次。）')
  process.exit(0)
}

/* ── 6. 真写 ───────────────────────────────────────────────────────── */
try {
  mkdirSync(packagesDir, { recursive: true })
  copyFileSync(file, join(packagesDir, pkgName))
  if (previewSrc) copyFileSync(previewSrc, join(packagesDir, previewName))
  writeFileSync(indexFile, JSON.stringify(next, null, 2) + '\n', 'utf8')
} catch (e) {
  die('写盘失败：' + String((e && e.message) || e))
}

console.log('\n✅ 已写入：')
console.log('  ' + indexFile)
console.log('  ' + join(packagesDir, pkgName))
if (previewSrc) console.log('  ' + join(packagesDir, previewName))
console.log('\n下一步（都要人工确认，本脚本不代做）：')
console.log('  1. 打开 workshop/index.json 复核一遍（尤其 downloadUrl / sha256）')
console.log('  2. git add / commit / push（**先问主人**）')
console.log('  3. 确认 raw 地址能直接下载这个包：')
console.log('     ' + entry.downloadUrl)
console.log('  4. 面板「创意工坊」点刷新，能看到这张卡')
process.exit(0)