// tools/pet-game-density-test.mjs
// 游戏专区弹幕密度：面板四档必须真的改变"每拍句数"和"看画面节奏"。
// ⭐ 2026-11-16 实机「弹幕帧数好低」补充：渲染实测 59fps 满帧，
//   真正缺的是**供料**（每拍句数 + 看画面节奏 + stale 阈值）。
//   ⇒ 这里把三条供给参数都钉住，谁改回去都会红。
import {
  gameMaxLinesFor, GAME_LOOK_GAP_SEC, LIVE_HARD_MS,
  playoutFor, gameLookGapSecFor, GAME_STALE_AFTER_MS, STALE_SPEAK_MS,
} from '../lib/pet-game.mjs'

let pass = 0, fail = 0
const check = (v, m) => { v ? (pass++, console.log('  ✅ ' + m)) : (fail++, console.log('  ❌ ' + m)) }
console.log('游戏弹幕密度（离线）\n')

check(GAME_LOOK_GAP_SEC === 5, '少档看画面间隔 5 秒（省 token）')
check(gameMaxLinesFor('shield', 0.35) > gameMaxLinesFor('high', 0.35), '满屏档每拍句数 > 多档')
check(gameMaxLinesFor('high', 0.35) > gameMaxLinesFor('normal', 0.35), '多档 > 正常档')
check(gameMaxLinesFor('normal', 0.35) > gameMaxLinesFor('low', 0.35), '正常档 > 少档')
check(gameMaxLinesFor('shield', 1) >= 24, `满屏高能每拍 ≥ 24 句（实际 ${gameMaxLinesFor('shield', 1)}）`)
check(gameMaxLinesFor('low', 1) <= 3, '少档就算高能也只给 3 句')

/* ── ⭐ 供给节奏：实测 0.5 条/秒 → 目标 ≥1.2 条/秒 ── */
console.log('\n供给节奏（实测 0.5 条/秒太稀）')
check(gameLookGapSecFor('shield') <= 3, `满屏档 ≤3 秒看一次（实际 ${gameLookGapSecFor('shield')}）`)
check(gameLookGapSecFor('high') <= 3, `多档 ≤3 秒看一次（实际 ${gameLookGapSecFor('high')}）`)
check(gameLookGapSecFor('normal') <= 4, `正常档 ≤4 秒看一次（实际 ${gameLookGapSecFor('normal')}）`)
check(gameLookGapSecFor('low') === GAME_LOOK_GAP_SEC, `少档保持 ${GAME_LOOK_GAP_SEC} 秒`)
/* 理论产率 = 每拍句数 / 看画面间隔。正常档至少 1.2 条/秒才算"看得见弹幕"。 */
const normalRate = gameMaxLinesFor('normal', 0.6) / gameLookGapSecFor('normal')
check(normalRate >= 1.2, `正常档理论产率 ≥1.2 条/秒（实际 ${normalRate.toFixed(2)}）`)
const shieldRate = gameMaxLinesFor('shield', 0.8) / gameLookGapSecFor('shield')
check(shieldRate >= 6, `满屏档理论产率 ≥6 条/秒（实际 ${shieldRate.toFixed(2)}）`)

/* ── ⭐ stale 阈值：太紧会把正常慢模型结果整拍丢掉 ── */
console.log('\n画面年龄阈值（快层即时反应顶上，慢层必须够新）')
/* 🔴 2026-11-16 主人：「弹幕语音跟游戏进程差 15 秒」。
 *   当时改成 8 秒：慢层只当"补一句有深度的"，旧结论不播；实时性靠快层（百毫秒级）。
 * 🔴🔴 2026-11-20 主人：「还有游戏，请你确保没有视频的问题」——
 *   **8 秒从来没落地过**：pet-game.mjs 里那段注释白纸黑字写着
 *   「实测模型经常 12~17 秒才回来，10 秒阈值把整拍结果全丢 …… 放宽到 20 秒」，
 *   可常量一直是 8000 ⇒ 真机 20% 的游戏拍（frameAgeMs P90=10.1s）白说了。
 *   现在真的放宽到 20 秒；语音侧另有 15s 鲜度闸 + pet-speech 的 maxAgeMs 闸兜底。 */
check(GAME_STALE_AFTER_MS === 20_000, `stale 阈值 = 20 秒（实际 ${GAME_STALE_AFTER_MS}ms）`)
check(STALE_SPEAK_MS <= GAME_STALE_AFTER_MS, '语音鲜度闸 ≤ stale 阈值（语音比弹幕更严）')
check(STALE_SPEAK_MS >= 10_000, '语音鲜度闸 ≥10 秒（别把慢模型整拍掐掉）')
check(LIVE_HARD_MS > GAME_STALE_AFTER_MS, '看门狗阈值 > stale 阈值（不会把还没回来的调用先杀掉）')

/* ── 播放节奏仍然成立（别为了密而变成刷屏） ── */
console.log('\n播放节奏（密但不刷屏）')
/* 🔴 2026-11-16：normal 1200 → 800。1200 是硬上限 0.83 条/秒，
 *   供给端 1.5 条/秒 ⇒ 队列只涨不消（实测积压 109 条）。
 *   800ms 仍够看清一行字（一条 20 字弹幕滚动约 8 秒，同屏 8~10 条）。 */
check(playoutFor('normal').gapMs >= 700, `正常档两条之间 ≥700ms（实际 ${playoutFor('normal').gapMs}，不连发刷屏）`)
check(playoutFor('normal').gapMs <= 900, '正常档两条之间 ≤900ms（能跟上供给，不积压）')
check(playoutFor('normal').maxAgeMs >= 5000, '正常档普通句寿命 ≥5 秒')
check(playoutFor('shield').gapMs < playoutFor('normal').gapMs, '满屏档间隔比正常档短')
/* 播放速率要跟得上供给速率，否则队列只涨不消 */
const playRate = 1000 / playoutFor('normal').gapMs
check(playRate >= 1.2, `正常档播放上限 ≥1.2 条/秒（实际 ${playRate.toFixed(2)}）`)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
console.log('通过。')
