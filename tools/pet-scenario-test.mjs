/**
 * tools/pet-scenario-test.mjs —— 场景适配器：游戏（饥荒）与影视
 * ============================================================================
 *
 * ## 这两个适配器验证的是"可扩展性"本身
 *   架构目标里写着「不同游戏需要有不同的理解策略」「不能假设所有游戏都能直接
 *   读内部状态」。那就必须验：
 *     · 《饥荒》适配器认的是 appId（不是"随便一个游戏"）
 *     · HUD 通道给的是**比例**而不是编出来的"血量 62%"
 *     · 影视适配器**不用网上时间点**（版本/剪辑/倍速会错位），用手动锚点
 *     · 两者都**不装 mod、不模拟按键**
 *
 * ## 全部离线：假的 HUD 读数 + 假的场景，不碰真游戏、不碰真屏幕。
 *
 * 用法：node tools/pet-scenario-test.mjs
 */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

const ds = (await import(pathToFileURL(join(root, 'adapters', 'donotstarve.mjs')).href)).default
const mv = (await import(pathToFileURL(join(root, 'adapters', 'movie.mjs')).href)).default
const A = await import(pathToFileURL(join(root, 'lib', 'adapter.mjs')).href)

console.log('场景适配器：游戏（饥荒）与影视\n')

/* ══════════════════════════════════════════════════════════════════════
   1. 饥荒适配器
   ══════════════════════════════════════════════════════════════════════ */
console.log('1. 《饥荒》适配器')
{
  /* 契约合格 */
  eq(A.validateAdapter(ds).ok, true, '契约合格（有 id/kind/match/channel）')

  /* 只接管《饥荒》，不接管别的游戏 */
  eq(ds.match({ appId: 'game.donotstarve', kind: 'game', title: '' }), 0.98, '指纹认出饥荒 ⇒ 高分接管')
  eq(ds.match({ appId: 'game.steam', kind: 'game', title: '饥荒' }) > 0.5, true, '标题里写着"饥荒"也接管（兜底）')
  eq(ds.match({ appId: 'game.steam', kind: 'game', title: '求生之路' }), 0, '别的游戏 ⇒ 不接管（不乱套策略）')
  eq(ds.match({ kind: 'web' }), 0, '不是游戏 ⇒ 不接管')

  /* 通道声明 */
  eq(ds.channel, 'hud', '数据通道标成 hud（本机测量为主）')
  eq(ds.needs.screen, 'event', '值得看但不是每次')

  /* HUD 读：给假读数 ⇒ 必须只报比例，不许翻译成血量 */
  const fakeHud = {
    ok: true, sample: 64,
    colors: { red: 0.031, amber: 0.004, violet: 0.002, green: 0, blue: 0.01, other: 0.95 },
    luma: 18.2, darkRatio: 0.87,
  }
  let called = ''
  const h = await ds.hud({ region: '20,20,320,120' }, { hudRead: async (r) => { called = r; return fakeHud } })
  eq(called, '20,20,320,120', '把主人设的区域原样传给测量工具')
  eq(h.ratios.red, 0.031, '原样带回测量到的比例')
  eq(h.calibrated, false, '**没有标定**就不许说这是血量')
  if (String(h.note).includes('没标定')) ok('并且明说还没标定：' + String(h.note).slice(0, 30))
  else bad('没说明未标定')

  /* 没设区域 ⇒ 不测（不硬扫全屏） */
  const h2 = await ds.hud({ region: '' }, { hudRead: async () => fakeHud })
  eq(h2, null, '没设 HUD 区域 ⇒ 不做测量（不乱扫）')
  /* 测量失败 ⇒ 如实 null，不编 */
  const h3 = await ds.hud({ region: '1,2,3,4' }, { hudRead: async () => null })
  eq(h3, null, '测量失败 ⇒ null（不编比例）')
  /* 没有工具 ⇒ null */
  eq(await ds.hud({ region: '1,2,3,4' }, {}), null, '没有测量工具 ⇒ null')

  /* 问模型的问题要指向 HUD 的具体信息，并允许"看不清" */
  const q = ds.question({ appId: 'game.donotstarve', kind: 'game' }, { prevSummary: '主角在捡树枝' })
  if (q.includes('第几天') && q.includes('看不清')) ok('问题问的是天数/季节，并且明说看不清就说看不清')
  else bad('问题没指向 HUD 具体信息：' + q.slice(0, 60))
  if (q.includes('第二张图') && q.includes('钟盘') && q.includes('unknown')) ok('问题明确要求先读右上角钟盘，读不清就 unknown')
  else bad('问题没有把时钟 ROI 说清楚')
  /* 通用底座：适配器提供归一化 ROI，视觉层据此截第二张放大图 */
  const roi = ds.roi && ds.roi({ appId: 'game.donotstarve', kind: 'game' })
  if (roi && roi.x >= 0 && roi.y >= 0 && roi.w > 0 && roi.h > 0 && /时钟/.test(String(roi.label || ''))) {
    ok('适配器提供归一化时钟 ROI（x=' + roi.x + ', y=' + roi.y + ', w=' + roi.w + ', h=' + roi.h + '）')
  } else bad('适配器没有提供可用的时钟 ROI')
  const q2 = ds.question({ appId: 'game.donotstarve' }, { prevSummary: '主角在捡树枝' })
  if (q2.includes('主角在捡树枝')) ok('连续理解：第二次会把上一次的画面带进问题')
  else bad('没有带上次画面')

  /* brief 要提醒她"多半看不清" */
  const b = ds.brief({ appId: 'game.donotstarve' })
  if (b.includes('看不清')) ok('场景简报里明说"多半看不清"（不许编血量）')
  else bad('brief 没有诚实提醒')
}

/* ══════════════════════════════════════════════════════════════════════
   2. 影视适配器
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n2. 影视适配器')
{
  eq(A.validateAdapter(mv).ok, true, '契约合格')
  eq(mv.match({ kind: 'video', appId: 'video.potplayer', from: 'fingerprint' }) > 0.4, true, '本地播放器 ⇒ 接管')
  eq(mv.match({ kind: 'game', appId: 'game.donotstarve' }), 0, '不是影视 ⇒ 不接管')

  /* 进度锚点：手动一次，之后是**推算** */
  const p = mv.progress({ anchor: '咒怨@00:42:10', now: 1000 })
  eq([p.title, p.stamp], ['咒怨', '00:42:10'], '锚点拆出片名和时间')
  eq(p.estimated, true, '明确标成"推算"，不是确定的')
  eq(mv.progress({ anchor: '' }), null, '没锚点 ⇒ null')

  /* 问题里不能出现"网上时间点/还剩多少秒"这种错位预警 */
  const q = mv.question({ kind: 'video', genreHint: 'horror' }, { prevSummary: '走廊里有人影' })
  if (!/还剩|秒后|第\d+分\d+秒/.test(q)) ok('问题里没有"还有多少秒"这种错位预警')
  else bad('问题里出现了会错位的时间预警')
  if (q.includes('恐怖片') || q.includes('吓人')) ok('恐怖片场景会专门留意吓人元素')
  else bad('恐怖片没有专门提示')
  if (q.includes('走廊里有人影')) ok('连续理解：带上一次的画面')
  else bad('没带上一次画面')

  /* brief 要禁止剧透与编剧情 */
  const b = mv.brief({ title: '咒怨' }, { anchor: '00:42' })
  if (b.includes('别剧透') && b.includes('别编剧情')) ok('场景简报里禁止剧透与编剧情')
  else bad('brief 缺少约束')
  if (b.includes('00:42')) ok('并且带上了主人的锚点（00:42）')
  else bad('没带上锚点')
}

/* ══════════════════════════════════════════════════════════════════════
   3. 诚实性闸：两个适配器都不许越界
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n3. 诚实性闸')
{
  const src = [
    ['donotstarve.mjs', ds], ['movie.mjs', mv],
  ]
  for (const [name, a] of src) {
    /* 不许自己调模型（要经过 vision 的预算闸） */
    const text = a.question.toString() + a.brief.toString()
    if (!/llm\.stream|ctx\.llm|fetch\(/.test(text)) ok(`${name} 自己不调模型（走 vision 的预算闸）`)
    else bad(`${name} 私自调模型了 —— 会绕过预算闸`)
  }
  /* 饥荒适配器不许出现装 mod 的动作 */
  const dsText = ds.question.toString() + ds.brief.toString() + (ds.hud ? ds.hud.toString() : '')
  if (!/mod_install|install_mod|模拟按键|SendInput/i.test(dsText)) ok('饥荒适配器不装 mod、不模拟按键（第一阶段只做 HUD 读取）')
  else bad('饥荒适配器越界了')
  /* HUD 通道在适配器里必须标 calibrated:false（除非真标定了） */
  eq(typeof ds.hud, 'function', '饥荒适配器提供 HUD 测量入口')
}

/* ══════════════════════════════════════════════════════════════════════
   4. 接线：这两个适配器要真的被注册表加载
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n4. 接线')
{
  const reg = A.createAdapterRegistry({ dir: join(root, 'adapters'), log: () => {} })
  const r = await reg.load()
  const ids = reg.list().map((a) => a.id)
  if (ids.includes('game.donotstarve')) ok('《饥荒》适配器被加载了')
  else bad('《饥荒》适配器没被加载：' + ids.join(', '))
  if (ids.includes('video.movie')) ok('影视适配器被加载了')
  else bad('影视适配器没被加载')
  eq(r.broken, 0, '没有坏适配器')

  /* 接管顺序：饥荒 ⇒ 饥荒适配器（不是泛泛的 game 适配器） */
  const picked = reg.pick({ kind: 'game', appId: 'game.donotstarve', from: 'fingerprint', title: '饥荒' })
  eq(picked.adapter.id, 'game.donotstarve', '《饥荒》场景 ⇒ 饥荒适配器接管（专属策略生效）')
  const picked2 = reg.pick({ kind: 'game', appId: 'game.steam', from: 'fingerprint', title: '求生之路' })
  eq(picked2.adapter.id, 'game', '别的游戏 ⇒ 通用 game 适配器（专属的不乱套）')

  const idx = (await import('node:fs')).readFileSync(join(root, 'index.js'), 'utf8')
  if (/hudRead/.test(idx)) ok('index.js 真的提供了 HUD 测量工具')
  else bad('HUD 测量工具没接上')
  if (/petHudRegion/.test(idx)) ok('HUD 区域是配置项（主人对着屏幕量一次）')
  else bad('HUD 区域不是配置项')
  /* 2026-11-08 配置精简：petMovieAnchor 是死字段（只有 schema/默认值，没有读取方）。
   * 影视锚点只存 movie-settings.json 的 anchorSec/anchorAt —— 一套，不再双写。 */
  const movieSrc = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-movie.mjs'), 'utf8')
  if (/anchorSec|anchorAt/.test(movieSrc) && !/petMovieAnchor/.test(idx)) ok('影视锚点只存 movie-settings.json（一套，不再双写）')
  else bad('影视锚点还是两套（petMovieAnchor 与 movie-settings 各一套）')
  const per = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-perceive.mjs'), 'utf8')
  if (/adapter\.hud/.test(per)) ok('perceiver 真的会调用适配器的 hud 通道')
  else bad('perceiver 没调用 adapter.hud —— HUD 适配器是死的')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 场景适配器没守住诚实边界。'); process.exit(1) }
console.log('场景适配器全过 ✅')
process.exit(0)
