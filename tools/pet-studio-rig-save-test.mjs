/**
 * tools/pet-studio-rig-save-test.mjs —— 设计台「移动层级保存不了」的回归闸
 * ============================================================================
 * 2026-11-07 主人：「人物层级有问题，衣服在脖子前面了，设计表情可以移动层级关系
 *                   但是保存不了」
 *
 * 查出来的真因（读代码 + 对按钮清单）：
 *   ① 设计台**根本没有保存图层调整的按钮** —— studio.html 里只有
 *      「保存表情动作」（还必须先起名字）、导出/导入 JSON、保存轻量 PSD。
 *      唯一会写 rig 的路径是 saveExpression() → persistStudio()。
 *   ② `commitHistory()` 从来不调 `updateDirty()` ⇒ 移动图层后 unsaved 一直 false
 *      ⇒ 关窗口也不警告，改动静默丢失。
 *   ③ `serverRigToSettings()` 把 `order` 字段丢了、只靠数组顺序 ⇒ 来回存容易漂。
 *   ④ 桌宠侧 `applySkinLayerSettings()` 拿 order 和**原始下标**混着比大小 ⇒
 *      rig 没覆盖全部图层时，没登记的层会被挤到最前/最后（看起来就像层级错了）。
 *
 * 这条测试守整改后的样子。
 */
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))

console.log('设计台：图层顺序要能存住\n')

/* ── ① 保存入口 ─────────────────────────────────────────────────── */
console.log('1. 有没有「保存调整」按钮')
{
  const html = read('tools/pet-page/studio.html')
  const js = read('tools/pet-page/studio.js')
  is(/id="btnSaveRig"/.test(html), 'studio.html 里有「保存调整」按钮')
  is(/保存调整/.test(html), '按钮文字是「保存调整」')
  is(/id="btnSaveRig" disabled/.test(html), '没改动时按钮是灰的')
  is(/btnSaveRig.*addEventListener\('click',\s*saveRigOnly\)/.test(js), '按钮绑到 saveRigOnly')
  is(/async function saveRigOnly\(/.test(js), '有 saveRigOnly 实现')
  is(/await persistStudio\(\{quiet:false\}\)/.test(js) || /persistStudio\(\{quiet:false\}\)/.test(js),
    'saveRigOnly 走 persistStudio（写 rig.json）')
  is(/e\.ctrlKey\s*\|\|\s*e\.metaKey/.test(js) && /'s'/.test(js), 'Ctrl+S 也能保存')
}

/* ── ② 脏状态 ───────────────────────────────────────────────────── */
console.log('\n2. 改了要能看出来（脏状态）')
{
  const js = read('tools/pet-page/studio.js')
  const commitBody = js.slice(js.indexOf('function commitHistory'), js.indexOf('function restoreHistory'))
  is(/updateDirty\(\)/.test(commitBody), 'commitHistory 会更新脏状态（以前不更新）')
  const start = js.indexOf('function updateDirty')
  const dirtyBody = js.slice(start, start + 400)
  is(/btnSaveRig/.test(dirtyBody), 'updateDirty 会控制「保存调整」的可点状态')
  is(/unsaved=/.test(dirtyBody), 'updateDirty 算出了 unsaved（关窗口才警告）')
}

/* ── ③ 顺序回读按 order ─────────────────────────────────────────── */
console.log('\n3. 读回顺序按 order（不靠数组巧合）')
{
  const js = read('tools/pet-page/studio.js')
  const body = js.slice(js.indexOf('function serverRigToSettings'), js.indexOf('function siteToServerRig'))
  is(/savedLayers\.sort/.test(body), 'serverRigToSettings 会按 order 排序 savedLayers')
  is(/Number\(a&&a\.order\)/.test(body) || /a\.order/.test(body), '排序用的是 order 字段')
}

/* ── ④ 桌宠侧排序不能把没登记的层挤走 ───────────────────────────── */
console.log('\n4. 桌宠侧图层排序')
{
  const pet = read('tools/pet-page/pet.js')
  const body = pet.slice(pet.indexOf('function applySkinLayerSettings'), pet.indexOf('function applyAnchors'))
  is(/const slots = \[\]/.test(body), '按"登记过的层"取原槽位')
  is(/slots\.forEach\(\(slot, k\) => \{ layers\[slot\] = seq\[k\] \}\)/.test(body),
    '只重排登记过的层、填回原槽位（没登记的层原地不动）')
  is(!/layers\.sort\(\(a, b\) =>\s*\n?\s*\(om\.has\(a\.name\) \? om\.get\(a\.name\) : orig\.get\(a\.name\)\)/.test(body),
    '旧的"order 和原始下标混排"写法已删')
}

/* ── ⑤ 后端给出"她现在真正穿的是哪张" ──────────────────────────── */
console.log('\n5. 保存到哪 / 她现在穿没穿')
{
  const idx = read('index.js')
  is(/activeSkinId:/.test(idx), '形象库接口返回 activeSkinId（走完整解析）')
  const js = read('tools/pet-page/studio.js')
  is(/refreshActiveSkinHint/.test(js), '设计台会检查"这张是不是她当前穿的"')
  is(/id="btnUseSkin"/.test(read('tools/pet-page/studio.html')), '不是当前形象时给「换用」按钮')
}

/* ── ⑥ rig.json 读写：order 真的存得住 ─────────────────────────── */
console.log('\n6. rig.json 读写')
{
  const { createStudio } = await import(pathToFileURL(join(root, 'lib', 'pet-studio.mjs')).href)
  const DIR = mkdtempSync(join(tmpdir(), 'pet-rig-'))
  try {
    const stateDir = join(DIR, 'state')
    mkdirSync(join(stateDir, 'skins', 'x'), { recursive: true })
    const skins = {
      readRegistry: () => ({ skins: { x: { id: 'x', name: '测试' } } }),
      dirOf: (id) => join(stateDir, 'skins', id),
    }
    const studio = createStudio({ stateDir, skins })
    const doc = {
      schema: 'deskpet-rig/v1',
      anchors: {},
      layers: [
        { name: 'topwear', visible: true, opacity: 1, depth: 1, order: 0 },
        { name: 'neck', visible: true, opacity: 1, depth: 1, order: 1 },   /* 脖子挪到衣服前面 */
      ],
      params: {},
    }
    studio.writeRig('x', doc)
    const back = studio.readRig('x')
    is(back.layers[0].name === 'topwear' && back.layers[1].name === 'neck', 'rig.json 读写保持顺序')
    is(back.layers[1].order === 1, 'order 字段原样保留')
  } finally { rmSync(DIR, { recursive: true, force: true }) }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 图层顺序还是存不住。')
  process.exit(1)
}
console.log('设计台图层顺序保存全过 ✅')
