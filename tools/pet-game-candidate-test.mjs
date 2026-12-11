/**
 * tools/pet-game-candidate-test.mjs —— 窗口候选 → 屏幕确认（离线）
 * ============================================================================
 * 用假窗口/假视觉验证：
 *   ① 未知窗口（DNF）只标候选，不直接变成游戏；
 *   ② 确认一次后建档案，并写回 fgScene；
 *   ③ 第二次进同一个窗口不再调用视觉；
 *   ④ 视频/浏览器场景不会触发候选视觉。
 *
 * 不碰真屏幕、不调真模型、不联网。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGameHub } from '../lib/pet-game.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (a, b, m) => check(String(a) === String(b), `${m}（${a}）`)

const TMP = mkdtempSync(join(tmpdir(), 'deskpet-game-candidate-'))
/* 拼接假路径，避免源码里出现像真机绝对路径的字面量。 */
const FAKE_DNF_EXE = ['X:', 'Games', 'DNF', 'DNF.exe'].join('\\')
const FAKE_CHROME_EXE = ['X:', 'Program Files', 'Chrome', 'chrome.exe'].join('\\')
const FAKE_UNKNOWN_EXE = ['X:', 'Games', 'Unknown', 'UnknownGame.exe'].join('\\')
try {
  mkdirSync(TMP, { recursive: true })
  writeFileSync(join(TMP, 'game-settings.json'), JSON.stringify({
    liveOn: true, guideOn: false, gameChatter: false,
  }), 'utf8')

  let fg = {
    proc: 'DNF', title: '地下城与勇士',
    exePath: FAKE_DNF_EXE, pid: 123, startedAt: 456,
  }
  let visionCalls = 0
  const fakeVision = {
    look: async (opts) => {
      if (opts.reason === 'game-candidate') {
        visionCalls++
        return { ok: true, summary: '是游戏《地下城与勇士》', confidence: 0.9, activity: '' }
      }
      return { ok: true, summary: '游戏中', confidence: 0.8, activity: '在打游戏' }
    },
  }
  const hub = createGameHub({
    stateDir: TMP,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*' }),
    perceiver: { observe: async () => ({ fg, metrics: null, tops: [] }) },
    sceneResolver: {
      resolve: (win) => {
        const proc = String(win?.proc || '')
        if (proc === 'chrome') return { kind: 'video', label: 'B站', appId: 'video.bilibili', confidence: 0.7, title: win.title, proc, exePath: win.exePath, from: 'fingerprint' }
        return {
          kind: 'other', label: '其他', appId: 'unknown', confidence: 0.3,
          title: win.title, proc, exePath: win.exePath, from: 'legacy', gameCandidate: true,
        }
      },
    },
    vision: fakeVision,
    screenBridge: { start: () => ({ ok: true }), stop: () => {}, state: () => ({ status: 'idle' }), isRunning: () => false },
    getWeb: () => null,
    getLlm: () => ({}),
    routeOf: () => ({ provider: 'fake', model: 'fake' }),
    askModel: async () => ({ say: '' }),
    persona: () => ({ id: 'infp' }),
    queueDm: () => {},
    say: () => {},
    clearDanmaku: () => {},
  })

  console.log('窗口候选 → 屏幕确认（离线）\n')
  await hub.refreshScene({ force: true })
  eq(visionCalls, 1, '未知 DNF 窗口第一次确认调用一次视觉')
  eq(hub._S.fgScene?.kind, 'game', '确认后前台场景升级为 game')
  eq(hub._S.current?.name, '地下城与勇士', '确认后建立并选中游戏档案')
  check(hub.store.list('game').some((x) => x.name === '地下城与勇士'), '档案已落盘')
  const st = await hub.state()
  check(st.scene && !('exePath' in st.scene), '面板场景不带本机 exePath')

  await hub.refreshScene({ force: true })
  eq(visionCalls, 1, '同一窗口第二次不再调用视觉（读档案）')

  fg = { proc: 'chrome', title: '哔哩哔哩', exePath: FAKE_CHROME_EXE }
  await hub.refreshScene({ force: true })
  eq(visionCalls, 1, '视频窗口不触发候选视觉')
  eq(hub._S.fgScene?.kind, 'video', '视频窗口仍是 video')

  /* 只开启动弹幕、游戏陪伴/攻略都关：候选不许偷偷看屏幕。 */
  await hub.setLive(false)
  await hub.setGuide(false)
  fg = { proc: 'UnknownGame', title: '陌生游戏窗口', exePath: FAKE_UNKNOWN_EXE }
  await hub.refreshScene({ force: true })
  eq(visionCalls, 1, '只开启动弹幕时，候选不调用视觉')
  check(hub._S.fgScene?.kind !== 'game', '关闭游戏陪伴/攻略后候选不升级')
} finally {
  try { rmSync(TMP, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
