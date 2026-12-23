#!/usr/bin/env node
/**
 * tools/workshop-local-pack.mjs —— 把本机已导入的形象打成「本机演示内容」
 * ============================================================================
 * 用途：工坊刚上线时线上是空的；拿主人本机已有的形象先撑起一个**能看、能装、
 *       能更新、能卸载**的本机工坊（只写 stateDir/workshop/local/，不上传、不碰
 *       GitHub、不改 skins/ 里的形象）。
 *
 * 用法：
 *   node tools/workshop-local-pack.mjs --state-dir "<桌宠家目录>"
 *   node tools/workshop-local-pack.mjs --state-dir <...> --all      # 没在清单里的也自动收
 *
 * 产物：
 *   <stateDir>/workshop/local/index.json
 *   <stateDir>/workshop/local/packages/<id>-<ver>.dshpet
 *   <stateDir>/workshop/local/media/<id>.png（原预览图；-desk/-light 由 showcase 脚本生成）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSkins } from '../lib/pet-skin.mjs'
import { WORKSHOP_SCHEMA } from '../lib/pet-workshop.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(here, '..')

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--state-dir') out.stateDir = argv[++i]
    else if (a === '--all') out.all = true
    else if (a === '-h' || a === '--help') out.help = true
  }
  return out
}
const args = parseArgs(process.argv.slice(2))
if (args.help || !args.stateDir) {
  console.log('用法：node tools/workshop-local-pack.mjs --state-dir <桌宠家目录> [--all]')
  process.exit(args.help ? 0 : 1)
}
const stateDir = resolve(args.stateDir)
if (!existsSync(join(stateDir, 'skins'))) {
  console.error('❌ 这个目录下没有 skins/：' + stateDir)
  process.exit(1)
}

/** 首批本机演示内容的文案（按形象 id 对号入座；改名/换分类改这里再跑一次）。 */
const CURATED = {
  'skin-mw6fyvnq9c67': {
    name: '明月小鱼', category: 'healing', tags: ['治愈', '原创'], featured: true,
    short: '蓝发少女，白条纹睡衣，安安静静地陪着你。',
    long: '## 关于这张形象\n\n蓝发少女，穿着白条纹睡衣，安安静静地陪着你。\n\n- 画布：1024\n- 适合：日常陪伴、写代码时挂在屏幕角落\n\n> 本机演示内容，只在这台电脑的工坊里显示。',
  },
  'skin-mwf0t3dh40fe': {
    name: '清风小鱼', category: 'healing', tags: ['治愈', '原创'], featured: false,
    short: '蓝发少年，白条纹睡衣，和明月小鱼是一对。',
    long: '## 关于这张形象\n\n蓝发少年，白条纹睡衣，和明月小鱼是一对。\n\n- 画布：1024\n- 适合：和明月小鱼一起换着用\n\n> 本机演示内容，只在这台电脑的工坊里显示。',
  },
  'skin-mwf3ywvea387': {
    name: '抽象小鱼', category: 'funny', tags: ['搞怪', '抽象'], featured: true,
    short: '圆滚滚的蓝鲸小鱼，抽象又可爱。',
    long: '## 抽象小鱼\n\n圆滚滚的蓝鲸小鱼，一脸「我什么都没想」的可爱。\n\n- 画布：1024\n- 适合：想笑的时候看一眼\n\n> 本机演示内容，只在这台电脑的工坊里显示。',
  },
  'skin-mwkxqk1n76e7': {
    name: '鲸鱼小鱼', category: 'anime', tags: ['二次元', '鲸鱼'], featured: false,
    short: 'Q 版蓝发小少爷，身后跟着一条大鲸鱼。',
    long: '## 小少爷与鲸鱼\n\nQ 版蓝发小少爷，身后跟着一条大鲸鱼。\n\n- 画布：1024\n- 适合：二次元、蓝色系桌搭\n\n> 本机演示内容，只在这台电脑的工坊里显示。',
  },
  'skin-mwtdw9fddc5a': {
    name: '古风小鱼', category: 'guofeng', tags: ['国风', '古风'], featured: true,
    short: '白衣古风少女，发间一点蓝。',
    long: '## 古风少女\n\n白衣古风少女，发间一点蓝。\n\n- 画布：1024\n- 适合：国风、安静陪伴\n\n> 本机演示内容，只在这台电脑的工坊里显示。',
  },
  'skin-mx1mzlpj6cae': {
    name: '企鹅小鱼', category: 'funny', tags: ['搞怪', '企鹅'], featured: false,
    short: '戴红围巾的蓝企鹅，圆滚滚的小跟班。',
    long: '## 蓝企鹅\n\n戴红围巾的蓝企鹅，圆滚滚的小跟班。\n\n- 画布：1024\n- 适合：喜欢企鹅的你\n\n> 本机演示内容，只在这台电脑的工坊里显示。',
  },
}

const skins = createSkins({ stateDir, pluginDir, log: (m) => console.log('  · ' + m) })
const list = skins.list().filter((s) => s && !s.builtin)
const targets = args.all ? list : list.filter((s) => CURATED[s.id])
if (!targets.length) {
  console.error('❌ 没有可打包的本机形象（先导入几张，或检查 --state-dir）')
  process.exit(1)
}

const localDir = join(stateDir, 'workshop', 'local')
const pkgDir = join(localDir, 'packages')
const mediaDir = join(localDir, 'media')
mkdirSync(pkgDir, { recursive: true })
mkdirSync(mediaDir, { recursive: true })

const nowIso = new Date().toISOString()
const items = []
for (const s of targets) {
  const meta = CURATED[s.id] || {
    name: s.name || s.id, category: 'other', tags: [], featured: false,
    short: '本机导入的形象。', long: '本机导入的形象。',
  }
  const version = '1.0.0'
  let exp
  try {
    exp = skins.exportSkin(s.id, { name: meta.name, author: '本机', version })
  } catch (e) {
    console.error('  ✗ ' + s.id + ' 打包失败：' + String((e && e.message) || e))
    continue
  }
  const pkgName = s.id + '-' + version + '.dshpet'
  writeFileSync(join(pkgDir, pkgName), exp.buf)
  const media = []
  try {
    const src = join(stateDir, 'skins', s.id, 'preview.png')
    if (existsSync(src)) {
      copyFileSync(src, join(mediaDir, s.id + '.png'))
      media.push({ url: '/api/deskpet/pet/workshop/local-media/' + s.id + '.png', caption: '封面' })
    }
  } catch { /* 没有预览图也能上 */ }
  for (const [suffix, caption] of [['-desk', '桌面效果'], ['-light', '浅色展示']]) {
    const f = s.id + suffix + '.png'
    if (existsSync(join(mediaDir, f))) media.push({ url: '/api/deskpet/pet/workshop/local-media/' + f, caption })
  }
  const previewUrl = media.length ? media[0].url : ''
  items.push({
    id: s.id,
    name: meta.name,
    author: '本机',
    version,
    category: meta.category,
    tags: meta.tags,
    shortDescription: meta.short,
    description: meta.long,
    license: 'All-Rights-Reserved',
    previewUrl,
    screenshots: media,
    downloadUrl: '',
    localFile: pkgName,
    sha256: exp.sha256,
    bytes: exp.bytes,
    canvas: Number(s.canvas) || 1024,
    minPluginVersion: '',
    featured: Boolean(meta.featured),
    blocked: false,
    versions: [{ version, date: nowIso.slice(0, 10), changelog: '首次上架（本机演示）', downloadUrl: '', sha256: exp.sha256, bytes: exp.bytes }],
    createdAt: nowIso,
    updatedAt: nowIso,
  })
  console.log('  ✓ ' + meta.name + '  ' + (exp.bytes / 1048576).toFixed(1) + 'MB  → ' + pkgName)
}

const index = { schema: WORKSHOP_SCHEMA, updatedAt: nowIso, note: '本机演示内容（只在本机显示，不上传）', items }
writeFileSync(join(localDir, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf8')

/* 本机导入的形象原本 version 是空的 → 工坊会把它当成 0.0.0，显示「可更新」。
 * 打包时把版本号补成 1.0.0（跟包/索引一致），状态才会是「已安装」。 */
try {
  const reg = skins.readRegistry()
  let regChanged = false
  for (const it of items) {
    if (reg.skins[it.id] && String(reg.skins[it.id].version || '') !== it.version) {
      reg.skins[it.id].version = it.version
      regChanged = true
    }
  }
  if (regChanged) {
    skins.writeRegistry(reg)
    console.log('   已把本机形象的版本号补成 1.0.0（工坊状态才会显示「已安装」）')
  }
} catch (e) { console.log('   （补版本号失败，不影响打包：' + String(e && e.message || e) + '）') }

/* 同步「已安装」记录：这 6 张本来就装在主人本机（我的形象里），
 * 记一笔 origin=local，已安装页才跟发现页的状态对得上。已有记录保留不动。 */
const instFile = join(stateDir, 'workshop', 'installed.json')
let inst = { schema: 'deskpet-workshop-installed/v1', items: {} }
try {
  const old = JSON.parse(readFileSync(instFile, 'utf8'))
  if (old && old.schema === 'deskpet-workshop-installed/v1' && old.items) inst = old
} catch { /* 第一次 */ }
let added = 0
for (const it of items) {
  if (inst.items[it.id]) continue
  inst.items[it.id] = { id: it.id, name: it.name, version: it.version, author: it.author, origin: 'local', installedAt: Date.now() }
  added++
}
if (added) writeFileSync(instFile, JSON.stringify(inst, null, 2) + '\n', 'utf8')

console.log('\n✅ 本机演示内容已生成：' + join(localDir, 'index.json') + '（' + items.length + ' 张）')
console.log('   已安装记录：' + instFile + '（新记 ' + added + ' 条）')
console.log('   下一步（可选）：node tools/workshop-showcase.py --state-dir ... 生成桌面效果图')
