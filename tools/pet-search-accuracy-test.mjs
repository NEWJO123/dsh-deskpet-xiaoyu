/**
 * tools/pet-search-accuracy-test.mjs —— 游戏攻略搜索精确度（离线）
 * ============================================================================
 * 守（2026-11-12 主人：「玩游戏的时候自动联网查询的攻略你怎么设计的，感觉你搜不准啊」）：
 *   ① 搜索词必须是**人话**，不是「画面描述 + 攻略」的拼接句
 *      （原来会拼出「原神 一个红色的怪站在左边 攻略」—— 人不会这么搜）
 *   ② 过滤要**真的筛掉通用攻略**（泛词「攻略/怎么打/机制」不参与判分）
 *   ③ 相关结果不能误杀（精准命中的必须留下）
 *   ④ 没有具体线索时**不硬凑攻略**（凑出来的一定不准）
 *
 * 用法：node tools/pet-search-accuracy-test.mjs
 */
import { buildSearchQueries, buildGuideQueries, filterRelevantSources, wikiApiOf, guessEntityFromQuestion } from '../lib/pet-websearch.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('游戏攻略搜索精确度（离线）\n')

/* ① 搜索词是人话 */
{
  const q1 = buildSearchQueries({ gameName: '原神', sceneSummary: '一个红色的怪站在左边' })
  check(q1.length > 0, `画面触发能生成搜索词（${q1.length} 条）`)
  check(!q1.some((x) => /一个|红色的|站在|左边/.test(x)), '搜索词里没有画面描述词（一个/红色的/站在/左边）')
  check(q1.some((x) => /怎么打|是什么/.test(x)), '搜索词是人的问法（怎么打/是什么）')
  check(!q1.some((x) => /^原神 攻略$/.test(x)), '不再无脑搜「游戏名 攻略」')

  const q2 = buildSearchQueries({ gameName: '原神', question: '这个boss怎么打' })
  check(q2.some((x) => x.includes('这个boss怎么打')), '主人问话时用他的原话')
  check(!q2.some((x) => /攻略$/.test(x)), '问话里不再硬加「攻略」后缀')

  const q3 = buildSearchQueries({ gameName: '原神' })
  check(q3.length === 1 && /更新公告/.test(q3[0]), '没有线索时只搜公告，不硬凑攻略')
  check(!q3.some((x) => /攻略/.test(x)), '没有线索时不搜攻略')
}

/* ①b 游戏攻略主路径：只搜实体，不搜画面描述句 */
{
  const g1 = buildGuideQueries({ gameName: '饥荒', entity: '火把' })
  check(g1.length >= 1 && g1[0] === '饥荒 火把', '攻略搜索词 = 游戏名 + 实体（饥荒 火把）')
  check(!g1.some((x) => /一个|红色的|站在|左边|写着|背对着/.test(x)), '攻略搜索词不含画面描述词')
  const g2 = buildGuideQueries({ gameName: '饥荒', entity: '树精守卫' })
  check(g2.some((x) => x.includes('树精守卫')), '实体是怪物名时原样带上')
  const g3 = buildGuideQueries({ gameName: '饥荒', question: '火把怎么做' })
  check(g3[0].includes('火把怎么做'), '主人在问时用他的原话')
  /* Wiki 地址归一化（灰机 / BWIKI） */
  check(wikiApiOf('https://dontstarve.huijiwiki.com/wiki/火炬') === 'https://dontstarve.huijiwiki.com/api.php', '灰机 wiki → api.php')
  check(wikiApiOf('https://wiki.biligame.com/dontstarve/首页') === 'https://wiki.biligame.com/dontstarve/api.php', 'BWIKI → 子站 api.php')
  /* 通用攻略页不能靠游戏名过关 */
  const generic = filterRelevantSources([{ title: '饥荒攻略 秘籍专题', snippet: '新手入门大全' }], '饥荒 火把')
  check(generic.length === 0, '「饥荒攻略秘籍专题」这种通用页被筛掉（没有实体「火把」）')
  const precise = filterRelevantSources([{ title: '饥荒 火把 配方与耐久', snippet: '草×2 树枝×2' }], '饥荒 火把')
  check(precise.length === 1, '标题含「饥荒 + 火把」的精确页留下')
}

/* ②③ 过滤：留精准、杀通用 */
{
  const srcs = [
    { title: '原神 深渊法师 怎么打 攻略', snippet: '深渊法师护盾机制' },
    { title: '原神新手攻略大全', snippet: '通用入门指南' },
    { title: '我的世界 苦力怕怎么打', snippet: '' },
    { title: '原神 3.0版本更新公告', snippet: '' },
  ]
  const kept = filterRelevantSources(srcs, '原神 深渊法师 怎么打')
  const titles = kept.map((x) => x.title)
  check(titles.some((t) => t.includes('深渊法师')), '精准命中的留下了')
  check(!titles.some((t) => t.includes('新手攻略大全')), '通用攻略被筛掉了')
  check(!titles.some((t) => t.includes('我的世界')), '别的游戏被筛掉了')

  /* 泛词不参与判分：只含「攻略/怎么打」的标题不能靠它过关 */
  const genericOnly = filterRelevantSources(
    [{ title: '攻略 怎么打 机制 大全', snippet: '' }],
    '原神 深渊法师 怎么打',
  )
  check(genericOnly.length === 0, '只有泛词的标题过不了滤（泛词不算相关）')

  /* 空查询安全 */
  check(filterRelevantSources(srcs, '').length === 0, '空查询返回空（不瞎放行）')
  check(filterRelevantSources([], '原神').length === 0, '空来源安全')
}

/* ③b 从主人问话里抽词条：攻略搜索必须查"火把"，不是查整句 */
{
  check(guessEntityFromQuestion('饥荒火把怎么做', '饥荒', ['Don\'t Starve']) === '火把', '问话抽词条：饥荒火把怎么做 → 火把')
  check(guessEntityFromQuestion('原神钟离怎么配队', '原神', []) === '钟离', '问话抽词条：原神钟离怎么配队 → 钟离')
  check(guessEntityFromQuestion('这个boss怎么打', '原神', []).toLowerCase() === 'boss', '问话抽词条：这个boss怎么打 → boss')
  check(guessEntityFromQuestion('怎么玩', '饥荒', []) === '', '没有具体词条时不硬抽（空）')
}

/* ④ 全屏/局域两边的密度参数都要够（主人要"满屏"） */
{
  const fs = await import('node:fs')
  const path = await import('node:path')
  const url = await import('node:url')
  const here = path.dirname(url.fileURLToPath(import.meta.url))
  const pet = fs.readFileSync(path.join(here, 'pet-page', 'pet.js'), 'utf8')
  const dm = fs.readFileSync(path.join(here, 'pet-page', 'danmaku.html'), 'utf8')
  check(/const DM_POOL_MAX = 300/.test(pet), '局域弹幕池放大到 300（原来 40）')
  check(/setInterval\(pumpDanmaku, 60\)/.test(pet), '局域泵提速到 60ms（原来 220ms）')
  check(/guard < 6/.test(pet), '局域一拍最多发 6 条（原来 2 条）')
  check(/POOL_SIZE = 400/.test(dm), '全屏弹幕池放大到 400（原来 48）')
  check(/LANES = 14/.test(dm), '全屏页面轨道 14 条（浏览器兜底）')
  check(/COMPANION_Q_MAX = 2000/.test(dm), '全屏陪伴队列 2000（电影银行需要更大的提前量）')
  check(/density/.test(pet) && /pickDenseForm/.test(pet), '局域接了 meta.density（原来完全没读）')
  /* 🔴 2026-11-12：桌面真正上屏的是 PetHost 原生层，不是 danmaku.html。
   *   原生层容量必须一起守，否则页面改再多也不生效。 */
  const host = fs.readFileSync(path.join(here, 'pet-host', 'PetHost.cs'), 'utf8')
  check(/new long\[48\]/.test(host), '原生层滚动轨道 48 条上限（屏幕适配，1080p 约 23 条）')
  check(/DanmakuNativeTopFree = new long\[4\]/.test(host) && /DanmakuNativeBottomFree = new long\[4\]/.test(host), '原生层顶部/底部各 4 槽（原来 3）')
  check(/DanmakuNativePopCols = 6/.test(host) && /DanmakuNativePopRows = 4/.test(host), '原生层弹出网格 6×4=24（原来 4×3=12）')
  check(/DanmakuNativeQueue.Count > 600/.test(host), '原生层队列上限 600（原来 120）')
  check(/DanmakuNativeQueue.Dequeue\(\); DanmakuNativeQueue.Enqueue\(it\)/.test(host), '原生层槽满会换下一条，不堵队头')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 先修上面标 ❌ 的。'); process.exit(1) }
console.log('通过。')
