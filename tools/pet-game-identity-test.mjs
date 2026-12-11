/**
 * tools/pet-game-identity-test.mjs —— 游戏身份（离线）
 * ============================================================================
 * 守两件事：
 *   ① 以撒这类「Steam 官方名 ≠ 实际窗口标题」的游戏，按安装路径仍能认成游戏；
 *   ② 窗口标题/进程只作为候选，屏幕确认结果才允许升级成正式游戏。
 *
 * 不碰真屏幕、不调模型、不联网；Steam 目录全部是临时假目录。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSceneResolver, pathMatches } from '../lib/scene.mjs'
import { scanSteamLibrary } from '../lib/pet-game-library.mjs'
import {
  isGameCandidate, parseVisionIdentity, promoteGameScene, windowGameId,
} from '../lib/pet-game-identity.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (a, b, m) => check(String(a) === String(b), `${m}（${a}）`)

const TMP = mkdtempSync(join(tmpdir(), 'deskpet-game-identity-'))
const STEAM = join(TMP, 'Steam')
const APPS = join(STEAM, 'steamapps')
const COMMON = join(APPS, 'common')
const ISAAC_DIR = join(COMMON, 'The Binding of Isaac Rebirth')
const ISAAC_EXE = join(ISAAC_DIR, 'isaac-ng.exe')
/* 拼接假路径，避免源码里出现像真机绝对路径的字面量（发布隐私审计会拦）。 */
const FAKE_DNF_EXE = ['X:', 'Games', 'DNF', 'DNF.exe'].join('\\')
const FAKE_CHROME_EXE = ['X:', 'Program Files', 'Chrome', 'chrome.exe'].join('\\')

function write(rel, text) {
  const p = join(TMP, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, text, 'utf8')
}

try {
  mkdirSync(ISAAC_DIR, { recursive: true })
  writeFileSync(ISAAC_EXE, 'x')
  write('Steam/steamapps/appmanifest_250900.acf', `"AppState"\n{\n  "appid" "250900"\n  "name" "The Binding of Isaac: Rebirth"\n  "installdir" "The Binding of Isaac Rebirth"\n}\n`)

  console.log('游戏身份（离线）\n')

  /* 1. Steam 安装路径：标题不匹配也不能否决 */
  const apps = scanSteamLibrary({ roots: [STEAM], useDefaultRoots: false, log: () => {} })
  const isaacApp = apps.find((x) => x.id === 'steam.250900')
  check(Boolean(isaacApp), 'Steam 以撒条目存在')
  check(isaacApp?.installDir === ISAAC_DIR, '安装目录进入 app 条目')
  check(pathMatches(isaacApp, ISAAC_EXE), 'exePath 在安装目录内 → 路径命中')

  const resolver = createSceneResolver({ extraApps: apps })
  const isaacScene = resolver.resolve({
    proc: 'isaac-ng',
    title: 'Binding of Isaac: Repentance',
    exePath: ISAAC_EXE,
  })
  eq(isaacScene.kind, 'game', '真实标题 Binding of Isaac: Repentance 也能认成 game')
  eq(isaacScene.appId, 'steam.250900', '以撒 appId 正确')
  eq(isaacScene.from, 'steam-library', '来源标明 steam-library')

  const wrongTitleScene = resolver.resolve({
    proc: 'isaac-ng',
    title: 'Totally Different Window Title',
    exePath: ISAAC_EXE,
  })
  eq(wrongTitleScene.kind, 'game', '路径命中时标题可漂移，不否决')
  eq(wrongTitleScene.appId, 'steam.250900', '路径命中仍指向同一个游戏')

  const outsideScene = resolver.resolve({
    proc: 'isaac-ng',
    title: 'Binding of Isaac: Repentance',
    exePath: join(TMP, 'Other', 'isaac-ng.exe'),
  })
  check(outsideScene.kind !== 'game', '不在安装目录的 exe 不靠路径乱认')

  const dnfScene = resolver.resolve({
    proc: 'DNF',
    title: '地下城与勇士',
    exePath: FAKE_DNF_EXE,
  })
  check(dnfScene.kind === 'other' && dnfScene.gameCandidate === true, '未知 DNF 窗口只标候选，仍是 other')
  const biliScene = resolver.resolve({
    proc: 'chrome',
    title: '哔哩哔哩',
    exePath: FAKE_CHROME_EXE,
  })
  check(biliScene.kind === 'video' && !biliScene.gameCandidate, 'B站视频窗口不标游戏候选')

  /* 2. 候选：未知窗口可以进候选，视频/浏览器/已知应用不行 */
  const dnf = {
    kind: 'other', appId: 'unknown', label: '其他',
    proc: 'DNF', title: '地下城与勇士', exePath: FAKE_DNF_EXE,
    from: 'legacy',
  }
  check(isGameCandidate(dnf), '未知窗口 DNF 进入游戏候选')
  check(!isGameCandidate({ ...dnf, kind: 'video', appId: 'video.bilibili', proc: 'chrome', title: '哔哩哔哩' }), 'B站视频不是候选')
  check(!isGameCandidate({ ...dnf, appId: 'web.browser', proc: 'chrome', title: '网页' }), '浏览器不是候选')
  check(!isGameCandidate({ ...dnf, kind: 'game', appId: 'game.donotstarve' }), '已知游戏不需要候选确认')

  /* 3. 视觉回答解析：先排除视频/直播/文档，再认游戏名 */
  const yes = parseVisionIdentity('是游戏《地下城与勇士》')
  check(yes.isGame && yes.name === '地下城与勇士', '解析「是游戏《名称》」')
  const yes2 = parseVisionIdentity('游戏名：地下城与勇士。画面是游戏客户端。')
  check(yes2.isGame && yes2.name === '地下城与勇士', '解析「游戏名：名称」')
  const noVideo = parseVisionIdentity('不是游戏，是B站直播视频')
  check(!noVideo.isGame, '直播/视频回答不会当成游戏')
  const noDoc = parseVisionIdentity('不是游戏，是文档页面')
  check(!noDoc.isGame, '文档回答不会当成游戏')
  const unclear = parseVisionIdentity('是游戏《看不清》')
  check(unclear.isGame && !unclear.name, '游戏名看不清时保留“是游戏”，但不拿“看不清”当名字')

  /* 4. 提升为正式游戏：稳定 id / kind / 名称 */
  const promoted = promoteGameScene(dnf, '地下城与勇士')
  eq(promoted.kind, 'game', '候选确认后 kind=game')
  eq(promoted.label, '地下城与勇士', '候选确认后使用视觉游戏名')
  eq(promoted.from, 'vision-confirmed', '来源标明 vision-confirmed')
  check(/^window\.[0-9a-f]{8,}$/.test(promoted.appId), '生成稳定 window.* appId')
  eq(promoted.appId, windowGameId(dnf), '同一个窗口稳定得到同一个 appId')
} finally {
  try { rmSync(TMP, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
