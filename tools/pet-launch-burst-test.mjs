/**
 * tools/pet-launch-burst-test.mjs —— 启动弹幕计划/缓存（离线）
 * ============================================================================
 * 守：
 *   ① 启动弹幕不是“一句话”，而是有火种/固定/滚动/pop/余温的分层计划；
 *   ② 四种出现方式都能生成，且不会把同一句复制很多遍；
 *   ③ full 比 local 多、repeat 比首次短；
 *   ④ 第一次后台查到的真实玩家内容会写进 game-launch-cues.json，下次直接读。
 *
 * 用法：node tools/pet-launch-burst-test.mjs
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildLaunchBurst, createLaunchCueStore, STARTER_PACKS } from '../lib/pet-game-launch.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('启动弹幕计划（离线）\n')

const profile = {
  name: '原神',
  source: 'starter',
  lines: STARTER_PACKS['game.genshin'].lines,
}

/* ① 四种出现方式都能生成，且 full 比 local 多 */
{
  const fullMix = buildLaunchBurst({ gameId: 'game.genshin', gameName: '原神', mode: 'full', form: 'mix', profile })
  const localMix = buildLaunchBurst({ gameId: 'game.genshin', gameName: '原神', mode: 'local', form: 'mix', profile })
  check(fullMix && fullMix.items.length >= 30, `full mix 条数够铺开（${fullMix ? fullMix.items.length : 0}）`)
  check(localMix && localMix.items.length >= 20, `local mix 条数够铺开（${localMix ? localMix.items.length : 0}）`)
  check(fullMix && localMix && fullMix.items.length > localMix.items.length, 'full 比 local 多')
  check(fullMix && fullMix.items[0] && fullMix.items[0].form === 'hero' && fullMix.items[0].at === 0, '第一条是火种 hero（at=0）')
  check(fullMix && fullMix.items.every((x, i, a) => i === 0 || x.at >= a[i - 1].at), '计划按时间升序')
  check(fullMix && fullMix.items.some((x) => x.form === 'scroll') && fullMix.items.some((x) => x.form === 'pop'), 'mix 里同时有 scroll 和 pop')
  check(fullMix && fullMix.items.some((x) => x.form === 'top') && fullMix.items.some((x) => x.form === 'bottom'), 'mix 里同时有 top 和 bottom')
  const texts = fullMix ? fullMix.items.map((x) => x.text) : []
  check(new Set(texts).size === texts.length, '没有把同一句复制很多遍')
}

/* ② 四种模式各自有主导形态 */
{
  const get = (form) => buildLaunchBurst({ gameId: 'game.genshin', gameName: '原神', mode: 'full', form, profile })
  const scroll = get('scroll')
  const pop = get('pop')
  const fixed = get('fixed')
  check(scroll && scroll.items.filter((x) => x.form === 'scroll').length >= 15, 'scroll 模式以滚动为主')
  check(pop && pop.items.filter((x) => x.form === 'pop').length >= 12, 'pop 模式以突然出现为主')
  check(fixed && fixed.items.filter((x) => x.form === 'top' || x.form === 'bottom').length >= 8, 'fixed 模式以停一下为主')
}

/* ③ 重复启动用短版 */
{
  const full = buildLaunchBurst({ gameId: 'game.genshin', gameName: '原神', mode: 'full', form: 'mix', profile, repeat: true })
  const normal = buildLaunchBurst({ gameId: 'game.genshin', gameName: '原神', mode: 'full', form: 'mix', profile })
  check(full && normal && full.items.length < normal.items.length, '同一天重复启动比首次短')
  check(full && full.durationMs < normal.durationMs, '同一天重复启动时长更短')
}

/* ③-b 搜索摘要里的脏数据不能飘上屏（真机抓到 &ensp; / 日期 / 截断残句） */
{
  const dirty = {
    name: '饥荒',
    source: 'web',
    lines: {
      hero: ['饥荒，启动！'],
      scroll: [
        '2013年4月23日&ensp;',
        '&0183',
        '&ensp',
        '《饥荒》是Klei Entertainment于2013年4月发行的硬核',
        '玩家在黑暗童话风的开放世界中收集资源、应对 …',
        '先找草和树枝',
      ],
      fixedTop: ['&ensp', '先做火把'],
      fixedBottom: ['别饿死'],
      pop: ['&0183', '鱼在呢'],
      afterglow: ['我在呢，慢慢活'],
    },
  }
  const burst = buildLaunchBurst({ gameId: 'game.donotstarve', gameName: '饥荒', mode: 'full', form: 'mix', profile: dirty })
  const texts = burst ? burst.items.map((x) => x.text) : []
  check(texts.length > 0, '脏档案里干净句子仍能生成启动弹幕')
  check(!texts.some((t) => /&[a-z0-9#]{2,12};?/i.test(t)), '启动弹幕不飘 HTML 实体（&ensp;/&0183）')
  check(!texts.some((t) => /^\d{4}年\d{1,2}月\d{1,2}日/.test(t)), '启动弹幕不飘百科日期')
  check(!texts.some((t) => /…$/.test(t)), '启动弹幕不飘截断残句')
  check(texts.includes('先找草和树枝'), '正常玩家短句保留')
  const dsLines = (STARTER_PACKS['game.donotstarve']?.lines?.scroll || []).join('|')
  check(!/清日常|清体力|卡池|抽卡|祝欧|别歪/.test(dsLines), '饥荒启动包不混入抽卡/清日常词')
  check(/先找草和树枝|天黑前回家/.test(dsLines), '饥荒保留生存向台词')
}

/* ④ 第一次后台查到玩家内容 → 写缓存；下一次 ensure 直接读 */
{
  const dir = mkdtempSync(join(tmpdir(), 'pet-launch-'))
  try {
    let calls = 0
    const fakeWeb = {
      async search({ query }) {
        calls++
        return {
          ok: true,
          content: '这版本新深渊的怪也太阴间了。抽卡又歪了，鱼要翻白肚。先清体力再说。新地图还不错，就是有点肝。玩家都在说这版本剧情可以。别急，慢慢玩。',
          sources: [{ url: 'https://www.bilibili.com/video/BVtest', title: '原神 新版本 玩家吐槽', snippet: '这版本真的有点东西' }],
        }
      },
    }
    const store = createLaunchCueStore({ stateDir: dir, webSearch: fakeWeb })
    const first = await store.ensure('game.genshin', '原神', '')
    check(first && first.profile && first.profile.source === 'starter', '第一次先返回冷启动包，不阻塞启动')
    await new Promise((r) => setTimeout(r, 120))
    check(calls >= 1, '后台确实查了一次')
    const cacheFile = join(dir, 'game-launch-cues.json')
    let cache = null
    try { cache = JSON.parse(readFileSync(cacheFile, 'utf8')) } catch { }
    check(cache && cache.games && cache.games['game.genshin'], '查到后写进 game-launch-cues.json')
    const hit = cache && cache.games['game.genshin']
    const count = hit && hit.lines ? (hit.lines.scroll || []).length + (hit.lines.pop || []).length : 0
    check(hit && hit.status === 'ok' && count >= 6, '缓存里是真实玩家内容（不是空壳）')
    const second = await store.ensure('game.genshin', '原神', '')
    check(second && second.fromCache, '第二次启动直接读缓存')
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { }
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
