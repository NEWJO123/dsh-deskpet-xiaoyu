/**
 * tools/pet-diary-event-persist-test.mjs —— 普通事件也要落日记时间线
 * 2026-11-29 主人「昨天怎么只有心事没有事件」：
 *   recordDiaryEvent 原来只进内存 diaryEventPool，进程重启就没了；
 *   现在必须同时往 pet-diary/<day>.jsonl 写一条 kind:'event' 的宽标签。
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(join(root, 'index.js'), 'utf8')
const D = await import(pathToFileURL(join(root, 'lib', 'pet-diary.mjs')).href)

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

const block = index.slice(index.indexOf('const recordDiaryEvent'), index.indexOf('const ownerEventAt'))
const activityBlock = index.slice(
  index.indexOf('activityTracker = createActivityTracker'),
  index.indexOf("ctx.effect?.(() => () => clearTimeout(fastLookTimer)"),
)
check(/DIARY_EVENT_BROAD/.test(index), '有事件宽标签映射')
check(/watching_video:\s*'看了一会儿视频'/.test(activityBlock), '普通活动有日记宽标签映射')
check(/onChange:\s*\(st\)[\s\S]*?diaryAdd\('主人今天' \+ label/.test(activityBlock), '活动切换会把宽标签写进日记')
check(/game\.win.*玩了一会儿游戏/.test(index) && /movie\.scare.*看了一段电影/.test(index), '游戏/电影是宽标签，不是截图细节')
check(/GAME_OBS_CATEGORIES/.test(index), '游戏 observations 按场景类别归类')
check(/GAME_OBS_BAD_RE/.test(index) && /黑屏/.test(index) && /不是游戏场景/.test(index), '游戏 observations 会过滤黑屏/非游戏画面')
check(/recordGameObservationEvents\(profileId, startAt\)/.test(index), '游戏退出时会从 observations 生成日记事件')
check(/gameSessionStarts/.test(index), '游戏 observations 只取本次会话（不把旧画面重复写进今天）')
check(/diaryAddTo\(stateDir,\s*ownerLabel \+ '今天' \+ broad,\s*\{\s*kind:\s*'event'\s*\}\)/.test(block), 'recordDiaryEvent 会同步落一条 event 到日记')

const dir = mkdtempSync(join(tmpdir(), 'pet-diary-event-'))
try {
  mkdirSync(join(dir, 'pet-diary'), { recursive: true })
  const a = D.diaryAdd(dir, '主人今天玩了一会儿游戏', { kind: 'event' })
  const b = D.diaryAdd(dir, '主人今天玩了一会儿游戏', { kind: 'event' })
  const got = D.diaryRead(dir)
  check(a.ok && b.ok && b.dup === true, '同一句事件只落一次（去重）')
  check(got.items.length === 1 && got.items[0].kind === 'event', '事件能被日记页读回来')
  const oldDay = D.diaryAdd(dir, '主人今天在《阴阳师》庭院待着', {
    kind: 'event', at: 1795870000000, day: '2026-11-28',
  })
  const gotOld = D.diaryRead(dir, '2026-11-28')
  check(oldDay.ok && gotOld.items.length === 1 && gotOld.items[0].kind === 'event', '游戏事件可以按 observations 的发生时间落到对应日期')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
