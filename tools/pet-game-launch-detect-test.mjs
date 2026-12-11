/**
 * tools/pet-game-launch-detect-test.mjs —— 游戏启动检测（进程级）
 * 守：同一 pid/startedAt 只触发一次；新进程（新 startedAt）再次触发。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGameHub } from '../lib/pet-game.mjs'
import { createSceneResolver } from '../lib/scene.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('游戏启动检测（进程级）\n')
const dir = mkdtempSync(join(tmpdir(), 'pet-launch-detect-'))
try {
  let fg = { proc: 'Yuanshen', title: '原神', pid: 1001, startedAt: 5000 }
  const seen = []
  const hub = createGameHub({
    stateDir: dir,
    pluginDir: process.cwd(),
    sceneResolver: createSceneResolver(),
    perceiver: { observe: async () => ({ fg: { ...fg }, tops: [], metrics: {} }) },
    onGameLaunch: (evt) => seen.push({ gameId: evt.gameId, pid: evt.pid, startedAt: evt.startedAt }),
  })
  await hub.refreshScene({ force: true })
  check(seen.length === 1 && seen[0].gameId === 'game.genshin', '新进程第一次进前台触发启动')
  await hub.refreshScene({ force: true })
  check(seen.length === 1, '同一 pid/startedAt 再刷新不重复触发（Alt-Tab 不重放）')
  fg = { ...fg, pid: 1002, startedAt: 6000 }
  await hub.refreshScene({ force: true })
  check(seen.length === 2 && seen[1].startedAt === 6000, '游戏重启（新 startedAt）再次触发')
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
