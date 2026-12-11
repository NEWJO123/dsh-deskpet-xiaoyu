/**
 * tools/pet-skin-thumb-test.mjs —— 导入的卡「显示不出形象」回归闸
 * ============================================================================
 * 2026-11-07 主人：「我导入的卡，小美小鱼怎么又显示不出形象，每导入一个都要来问你吗？」
 *
 * 查出来的真因（实测，不是猜）：
 *   · 卡片缩略图取的是 PSD 的**合成图**（psd.imageData）
 *   · 豆包这类 AI 拆图导出的 PSD **不写合成图** —— 15 个图层都有真实像素，
 *     合成图却整张 alpha=0
 *   · 于是缩略图是一张 240×240 **全透明 PNG**（实测 alpha>8 的像素 0/19200）
 *     ⇒ 面板上那张卡就是一块空白
 *   · 同一份 PSD 用**图层压平**（Rigger.flattenPsdToImg）能出完整人物
 *   · Studio 早就在用压平；只有面板缩略图用了合成图 —— 两套实现，一套对一套错
 *
 * 这条测试守：
 *   ① 生成缩略图必须用压平，不许再用 psd.imageData
 *   ② 全透明的空白图不许落盘（写接口要拒）
 *   ③ 缩略图地址带 mtime，补图后浏览器不吃旧缓存
 *   ④ 导入时缩略图失败要**说出来**，不许静默吞
 */
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

/* ── 造一张纯色/透明的 PNG（不依赖第三方库） ── */
function crc32(buf) {
  let tbl = crc32.tbl
  if (!tbl) {
    tbl = crc32.tbl = []
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
      tbl[n] = c >>> 0
    }
  }
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) c = tbl[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const t = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])))
  return Buffer.concat([len, t, data, crc])
}
function makePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    for (let x = 0; x < w; x++) {
      const i = y * (w * 4 + 1) + 1 + x * 4
      raw[i] = rgba[0]; raw[i + 1] = rgba[1]; raw[i + 2] = rgba[2]; raw[i + 3] = rgba[3]
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ])
}

console.log('导入的卡：缩略图不许再是空白\n')

/* ── ① 生成方法必须用"图层压平" ─────────────────────────────────── */
console.log('1. 生成缩略图的方法')
{
  const client = read('client.js')
  const rawBody = client.slice(client.indexOf('const makePsdThumb'), client.indexOf('const flatToThumbBlob'))
  /* 去掉注释再断言 —— 注释里会写"原来用的是 psd.imageData"，那是历史说明，不是用法 */
  const body = rawBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  is(/flattenPsdToImg/.test(body), 'makePsdThumb 用 Rigger.flattenPsdToImg（图层压平）')
  is(!/psd\.imageData|psd && psd\.imageData/.test(body), '不再用 psd.imageData（合成图）')
  is(/skipCompositeImageData:\s*true/.test(body), '读 PSD 时跳过合成图（省内存，也不给它误导的机会）')
  is(/skipLayerImageData:\s*false/.test(body), '读 PSD 时必须读图层（压平要用）')
  is(/loadRigger/.test(client), '面板会加载 rigger.js（压平引擎）')
  /* Studio 用的是同一套 —— 两套实现是这次 bug 的根 */
  const studio = read('tools/pet-page/studio.js')
  is(/flattenPsdToImg/.test(studio), 'Studio 用的也是同一套压平（两边一致）')
}

/* ── ② 全透明图不许落盘 ─────────────────────────────────────────── */
console.log('\n2. 空白图不许存')
{
  const { createSkins } = await import(pathToFileURL(join(root, 'lib', 'pet-skin.mjs')).href)
  const DIR = mkdtempSync(join(tmpdir(), 'pet-thumb-'))
  try {
    const stateDir = join(DIR, 'state')
    const pluginDir = join(DIR, 'plugin')
    mkdirSync(join(stateDir, 'skins', 'x'), { recursive: true })
    mkdirSync(join(pluginDir, 'assets', 'pet', 'sprite'), { recursive: true })
    writeFileSync(join(pluginDir, 'assets', 'pet', 'sprite', 'manifest.json'), '{}', 'utf8')
    writeFileSync(join(stateDir, 'skins', 'x', 'manifest.json'), '{"id":"x","name":"测试"}', 'utf8')
    const skins = createSkins({ stateDir, pluginDir })
    const reg = skins.readRegistry()
    reg.skins.x = { id: 'x', name: '测试', psd: 'model.psd', preview: 'preview.png' }
    skins.writeRegistry(reg)

    let rejected = ''
    try { skins.writePreview('x', makePng(4, 4, [0, 0, 0, 0])) } catch (e) { rejected = String(e.message || e) }
    is(/空白|全透明/.test(rejected), `全透明预览被拒（${rejected || '没拒！'}）`)

    const good = makePng(4, 4, [200, 30, 30, 255])
    const url = skins.writePreview('x', good)
    is(typeof url === 'string' && url.includes('/pet/skin/asset/'), '有像素的预览正常写入')
    is(/\?v=\d+/.test(url), '缩略图地址带 mtime 版本号（补图后不吃旧缓存）')
  } finally { rmSync(DIR, { recursive: true, force: true }) }
}

/* ── ③ 导入失败要说话 ───────────────────────────────────────────── */
console.log('\n3. 缩略图失败要如实说')
{
  const client = read('client.js')
  const body = client.slice(client.indexOf('const skinImport'), client.indexOf('const skinRename'))
  is(/缩略图没生成/.test(body), '导入时缩略图失败会说明（不再静默吞）')
  is(!/catch \{ \/\* 预览失败不影响导入，卡片会显示「无预览」 \*\/ \}/.test(body), '旧的静默 catch 已删')
  /* 全透明时返回 null —— 宁可不给图 */
  const flatBody = client.slice(client.indexOf('const flatToThumbBlob'), client.indexOf('const thumbRepairTried'))
  is(/maxX < 0\) return null/.test(flatBody), '压平后全透明返回 null（不给空白图）')
}

/* ── ④ 已有的坏卡能自动补 ───────────────────────────────────────── */
console.log('\n4. 已经坏了的卡能补')
{
  const client = read('client.js')
  is(/const repairThumb = async \(id\)/.test(client), '有"补缩略图"的实现')
  is(/onRepairThumb/.test(client), '形象卡接上了自动补图')
  is(/getImageData\(0, 0, cw, ch\)/.test(client), '卡片会自己检查缩略图是不是全透明')
  is(/thumbRepairTried/.test(client), '每张卡每会话只试一次（不反复拉大 PSD）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 导入的卡还会显示不出形象。')
  process.exit(1)
}
console.log('导入卡的缩略图全过 ✅')
