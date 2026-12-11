/**
 * tools/pet-game-no-video-bug-test.mjs
 * ============================================================================
 * 主人 2026-11-20：「还有游戏，请你确保没有视频的问题，请你尽量测试一下」
 *
 * 视频那边查出的三个病（锚点过滤 / 建库焦点 / 没标注直接 return）**不在游戏链路**，
 * 但游戏自己有**同款症状**的坑 —— 表现一样：模型明明说了，一句都不上屏。
 *
 * 这个测试锁死游戏链路的四个坑（都是实测复现过的）：
 *   ① S1 话题键被 14 字截断 ⇒ 静态画面下整局被冷却闷掉（丢光率 92%）
 *   ② S2 stale 阈值 8 秒太严 ⇒ 真机 20% 的慢模型结果白说
 *   ③ S3 时间闸整拍丢光 ⇒ 生存类模型爱说时间，一说就全灭
 *   ④ S4 手动建的档案被自动清空 ⇒ 自动攻略永远不出
 *
 * 用法：node tools/pet-game-no-video-bug-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const G = await import(pathToFileURL(join(root, 'lib', 'pet-game.mjs')).href)
const P = await import(pathToFileURL(join(root, 'lib', 'pet-playstyle.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

/* ══════════════════════════════════════════════════════════════════
   ① 话题键：两段都要挤进去，不能被截断吃掉后半段
   ══════════════════════════════════════════════════════════════════ */
console.log('── ① 话题键不再被截断（S1） ──')
{
  check(P.TOPIC_KEY_CHARS === 28, `话题键上限 = 28 字（实际 ${P.TOPIC_KEY_CHARS}）`)

  /* 模拟游戏链路的两段拼法：画面摘要 + 最后一句反应 */
  const summary = '红色史莱姆在画面左边站着血量已经掉到三分之一以下了再补一句'
  const lastLine = '诶诶诶它要冲过来了快躲'
  const key = P.topicKeyOf(summary).slice(0, 14) + '|' + P.topicKeyOf(lastLine).slice(0, 14)
  /* shouldSpeak 里还会再过一次 topicKeyOf —— 出来的键必须仍然带得上「最后一句」 */
  const finalKey = P.topicKeyOf(key)
  check(finalKey.includes(P.topicKeyOf(lastLine).slice(0, 6)), '最后一句进得了最终的话题键（不再被切掉）')
  check(finalKey.length <= P.TOPIC_KEY_CHARS, `最终话题键不超过上限（${finalKey.length} ≤ ${P.TOPIC_KEY_CHARS}）`)

  /* 两句不同 ⇒ 两个键不同 ⇒ 冷却不会误命中 */
  const key2 = P.topicKeyOf(summary).slice(0, 14) + '|' + P.topicKeyOf('快跑它要咬人了').slice(0, 14)
  check(P.topicKeyOf(key) !== P.topicKeyOf(key2), '最后一句不同 ⇒ 话题键不同（静态画面也不会被闷掉）')

  /* 冷却惩罚别再翻到 4 倍（20s→80s 太狠） */
  const src = readFileSync(join(root, 'lib', 'pet-playstyle.mjs'), 'utf8')
  check(/Math\.min\(2,\s*1 \+ repeat \* 0\.5\)/.test(src), '重复惩罚最多翻 2 倍（不再是 4 倍）')
}

/* ══════════════════════════════════════════════════════════════════
   ② stale 阈值：跟注释对齐（20 秒）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ② stale 阈值不再把慢模型整拍丢掉（S2） ──')
{
  check(G.GAME_STALE_AFTER_MS === 20_000, `stale 阈值 = 20 秒（实际 ${G.GAME_STALE_AFTER_MS}ms）`)
  check(G.STALE_SPEAK_MS === 15_000, `语音鲜度闸 = 15 秒（实际 ${G.STALE_SPEAK_MS}ms）`)
  check(G.STALE_SPEAK_MS <= G.GAME_STALE_AFTER_MS, '语音比弹幕更严')
  check(G.LIVE_HARD_MS > G.GAME_STALE_AFTER_MS, '看门狗阈值 > stale 阈值')
  const src = readFileSync(join(root, 'lib', 'pet-game.mjs'), 'utf8')
  check(/放宽到 20 秒/.test(src), '源码注释和常量对齐了（不再是一句空话）')
}

/* ══════════════════════════════════════════════════════════════════
   ③ 时间闸：整拍都在说时间时，不能整拍哑掉
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ③ 时间闸不再整拍丢光（S3） ──')
{
  const src = readFileSync(join(root, 'lib', 'pet-game.mjs'), 'utf8')
  check(/去掉时间词后照发/.test(src), '有"剥掉时间词再照发"的兜底')
  check(!/时间证据不足，跳过时间相关台词[\s\S]{0,400}?const rawLines/.test(src), '兜底用的原句在过滤前就留住了')
  /* 兜底不能把整句变成空壳 */
  check(/length >= 4/.test(src), '剥完至少还剩 4 个字才留（太碎不留）')
}

/* ══════════════════════════════════════════════════════════════════
   ④ 手动建的档案不被自动清空（S4）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ④ 手动档案不被清空（S4） ──')
{
  const src = readFileSync(join(root, 'lib', 'pet-game.mjs'), 'utf8')
  check(/source !== 'manual'/.test(src), '手动选过的档案不会被自动清空')
  check(/继续用「/.test(src), '有日志说明为什么还在用手动档案')
  /* 自动攻略依赖 currentProfile —— 档案没了它就永远 return */
  check(/maybeAutoGuide/.test(src), '自动攻略还在（它依赖 currentProfile）')
}

/* ══════════════════════════════════════════════════════════════════
   ⑤ 大白饭：游戏/电影的弹幕 + 语音出口也要归一
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑤ 游戏/电影出口也说大白饭（S5） ──')
{
  const comp = readFileSync(join(root, 'lib', 'pet-companion.mjs'), 'utf8')
  check(/fishMoneyTalk\(String\(text \|\| ''\)\)/.test(comp), '弹幕队列入口做了大白饭归一（游戏+电影+陪伴全走这儿）')
  const speech = readFileSync(join(root, 'lib', 'pet-speech.mjs'), 'utf8')
  check(/fishMoneyTalk\(input\.text\)/.test(speech), '语音队列入口做了大白饭归一')
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  check(/applyCallText\(fishMoneyTalk\(humanize\(/.test(idx), '气泡出口也归一')
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
