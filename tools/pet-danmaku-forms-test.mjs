/**
 * tools/pet-danmaku-forms-test.mjs —— 局域/全屏弹幕四种形式（静态守门）
 * ============================================================================
 * 主人 2026-11-05：
 *   「弹幕总要从右往左出现，跟流水一样，腻不腻啊」
 *
 * 守：
 *   ① 局域 pet.js 有 scroll/top/bottom/pop 四形式分发
 *   ② pet.css 有固定/弹出动画
 *   ③ 全屏 danmaku.html 的观众评论把 form 传给 spawn
 *   ④ 各消息源（她说话、短评、观众、陪伴）不是全部写死 scroll
 *
 * 用法：node tools/pet-danmaku-forms-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const pet = readIf(join(root, 'tools', 'pet-page', 'pet.js'))
const css = readIf(join(root, 'tools', 'pet-page', 'pet.css'))
const dm = readIf(join(root, 'tools', 'pet-page', 'danmaku.html'))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => cond ? ok(m) : bad(m)

console.log('弹幕形式（scroll / top / bottom / pop）\n')

/* ① 局域：四形式 + 分发 */
{
  is(/const DM_FORMS = \['scroll', 'top', 'bottom', 'pop'\]/.test(pet), '局域定义四种 form')
  is(/function normalizeDanmakuForm\(v\)/.test(pet), '局域有 form 归一化')
  is(/function pickDanmakuForm\(item\)/.test(pet), '局域按内容挑 form（不只是右→左）')
  is(/function emitDanmakuFixed\(item, form, now\)/.test(pet), '局域有固定/弹出形态发射器')
  is(/if \(form !== 'scroll'\) return emitDanmakuFixed\(item, form, now\)/.test(pet), 'emitDanmaku 按 form 分发')
  is(/dmTopFree/.test(pet) && /dmBottomFree/.test(pet) && /dmPopFree/.test(pet), 'top/bottom/pop 各有独立槽位/网格')
  is(/dmStats\.forms\[form\]/.test(pet) || /dmStats\.forms\.scroll/.test(pet), 'dmStats 统计每种形式（可验收）')
}

/* ② CSS */
{
  is(/\.dm\.dm-top, \.dm\.dm-bottom, \.dm\.dm-pop/.test(css), 'pet.css 有固定/弹出样式')
  is(/@keyframes dmFixed/.test(css), 'pet.css 有 dmFixed（淡入停留淡出）')
  is(/@keyframes dmPop/.test(css), 'pet.css 有 dmPop（缩放弹出）')
}

/* ③ 各消息源 */
{
  is(/form: pickDanmakuForm\(\{ text: parts\[i\], strong: true \}\)/.test(pet), '她说的话：每一片都服从出现方式（混合能真正生效）')
  is(/form: pickDanmakuForm\(\{ text: t, priority: 1 \}\)/.test(pet), '聊天短评：每一条都服从出现方式')
  is(/form: pickDanmakuForm\(\{ text: t, viewer: true \}\)/.test(pet), '观众评论也带形式（多数 scroll）')
  /* 2026-11-12：入队补形式改成"高密度走 pickDenseForm、普通走 pickDanmakuForm" */
  is(/if \(!it\.form\) it\.form = dense \? pickDenseForm\(it\) : pickDanmakuForm\(it\)/.test(pet), '陪伴队列入队时补形式（高密度走 dense 分配）')
  is(/form: form/.test(dm) && /holdMs: it\.gift \? 3000 : 2400/.test(dm), '全屏观众评论把 form/holdMs 传给 spawn')
  is(/companionEnqueue\(\{ text: t, kind: 'say', meta: \{ holdMs: 2600 \} \}\)/.test(dm), '全屏她说的话不再写死 top（混合能生效）')
  /* ⭐ 2026-11-15 主人要重要信息停一下：全屏/局域都不能被全局「飘过」卷走 */
  is(/forceFixed/.test(dm), '全屏重要信息用 forceFixed 固定停一下')
  is(/it\.meta && it\.meta\.important && it\.meta\.form\) it\.forceForm = true/.test(pet), '局域重要信息强制走 meta.form（top）')
  is(/x\.kind === 'game'/.test(dm) && /x\.kind === 'game'/.test(pet), '游戏弹幕按自己的队列快速排空（减少积压）')
  is(/25_000/.test(dm) && /25_000/.test(pet), '超过 25 秒的游戏旧台词直接丢弃')
}

/* ④ 不再只有一条流水线 */
{
  is(/it\.gift \? 'pop'/.test(dm), '礼物弹幕显式使用 pop（不是全部右→左）')
  is(/weightedDanmakuForm\(\{ scroll: 0\.4, top: 0\.2, bottom: 0\.2, pop:/.test(pet), '普通碎碎念四种形式都有权重')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 弹幕形式还没真正分开。')
  process.exit(1)
}
console.log('弹幕形式（scroll / top / bottom / pop）全过 ✅')
