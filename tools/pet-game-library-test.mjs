/**
 * tools/pet-game-library-test.mjs —— 本地游戏库自动识别（离线）
 * ============================================================================
 * 用临时目录模拟 Steam：
 *   libraryfolders.vdf → appmanifest_*.acf → common/<游戏>/<exe>
 * 验：
 *   ① VDF/ACF 解析；
 *   ② 主 exe 识别，UnityCrashHandler/安装器这类杂 exe 被排除；
 *   ③ utility 目录（Wallpaper Engine 等）不冒充游戏；
 *   ④ 生成的 extraApps 能直接让 scene.mjs 认成 game，不需要主人确认。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSceneResolver } from '../lib/scene.mjs'
import {
  listExeNames, parseAcf, parseVdfPaths, scanEpicLibrary, scanGameLibraries, scanSteamLibrary,
} from '../lib/pet-game-library.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (a, b, m) => check(String(a) === String(b), `${m}（${a}）`)

const TMP = mkdtempSync(join(tmpdir(), 'deskpet-game-lib-'))
const STEAM = join(TMP, 'Steam')
const EPIC = join(TMP, 'EpicManifests')
const EPIC_GAME_DIR = join(TMP, 'EpicGames', 'Epic Game')
/* 用拼接构造假路径，避免源码里出现“真实本机路径”形状（隐私审计会拦）。 */
const FAKE_LIB = ['X:', 'games', 'Steam'].join('\\')
const APPS = join(STEAM, 'steamapps')
const COMMON = join(APPS, 'common')

function write(rel, text) {
  const p = join(TMP, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, text, 'utf8')
}

try {
  mkdirSync(join(COMMON, 'Test Game'), { recursive: true })
  mkdirSync(join(COMMON, 'Test Game', 'bin'), { recursive: true })
  mkdirSync(join(COMMON, 'Wallpaper Engine'), { recursive: true })
  writeFileSync(join(COMMON, 'Test Game', 'TestGame.exe'), 'x')
  writeFileSync(join(COMMON, 'Test Game', 'UnityCrashHandler64.exe'), 'x')
  writeFileSync(join(COMMON, 'Test Game', 'bin', 'dxsetup.exe'), 'x')
  writeFileSync(join(COMMON, 'Wallpaper Engine', 'wallpaper64.exe'), 'x')
  write('Steam/steamapps/libraryfolders.vdf', `"libraryfolders"\n{\n  "0"\n  {\n    "path" "${STEAM.replace(/\\/g, '\\\\')}"\n  }\n}\n`)
  write('Steam/steamapps/appmanifest_123.acf', `"AppState"\n{\n  "appid" "123"\n  "name" "Test Game"\n  "installdir" "Test Game"\n}\n`)
  mkdirSync(EPIC_GAME_DIR, { recursive: true })
  writeFileSync(join(EPIC_GAME_DIR, 'EpicGame.exe'), 'x')
  mkdirSync(EPIC, { recursive: true })
  writeFileSync(join(EPIC, 'EpicGame.item'), JSON.stringify({
    DisplayName: 'Epic Game', AppName: 'EpicGame',
    InstallLocation: EPIC_GAME_DIR, LaunchExecutable: 'EpicGame.exe',
  }), 'utf8')

  console.log('本地游戏库自动识别（离线）\n')

  const vdf = parseVdfPaths(`"libraryfolders"\n{\n "0" { "path" "${FAKE_LIB.replace(/\\/g, '\\\\')}" }\n}`)
  check(vdf.length === 1 && vdf[0] === FAKE_LIB, 'VDF 路径解析（双反斜杠还原）')

  const acf = parseAcf(`"appid" "123"\n"name" "Test Game"\n"installdir" "Test Game"`)
  check(acf.appid === '123' && acf.name === 'Test Game' && acf.installdir === 'Test Game', 'ACF 字段解析')

  const exes = listExeNames(join(COMMON, 'Test Game'))
  check(exes.includes('testgame'), '主 exe 被识别')
  check(!exes.includes('unitycrashhandler64') && !exes.includes('dxsetup'), '崩溃处理器/安装器 exe 被排除')

  const apps = scanSteamLibrary({ roots: [STEAM], useDefaultRoots: false, log: () => {} })
  check(apps.length === 1, '只产出 1 个游戏（utility 目录被跳过）')
  check(apps[0].id === 'steam.123' && apps[0].label === 'Test Game', 'appid/官方名来自 appmanifest')
  check(apps[0].installDir === join(COMMON, 'Test Game'), '安装目录进入 app 条目')
  check(/testgame/.test(apps[0].proc), 'proc 指纹包含主 exe')
  check(/Test/.test(apps[0].title) && /Game/.test(apps[0].title), 'title 指纹包含游戏名')

  const epicApps = scanEpicLibrary({ roots: [EPIC], useDefaultRoots: false, log: () => {} })
  check(epicApps.length === 1 && epicApps[0].id === 'epic.epicgame', 'Epic manifest 自动识别')
  check(/epicgame/.test(epicApps[0].proc), 'Epic LaunchExecutable 进入 proc 指纹')

  const allApps = scanGameLibraries({
    providers: [
      { id: 'steam', scan: () => apps },
      { id: 'epic', scan: () => epicApps },
      { id: 'broken', scan: () => { throw new Error('按预期失败') } },
    ],
    log: () => {},
  })
  check(allApps.length === 2, '游戏库总入口合并多平台；坏 provider 不影响其他')

  const resolver = createSceneResolver({ extraApps: allApps })
  const scene = resolver.resolve({ proc: 'TestGame', title: 'Test Game' })
  check(scene.kind === 'game' && scene.appId === 'steam.123', 'scene.mjs 直接认成 game（不用主人确认）')
  check(scene.from === 'steam-library', '来源标明 steam-library')
  const epicScene = resolver.resolve({ proc: 'EpicGame', title: 'Epic Game' })
  check(epicScene.kind === 'game' && epicScene.appId === 'epic.epicgame' && epicScene.from === 'epic-library', 'Epic 游戏也能直接认成 game')
  const top = resolver.resolve({ proc: 'wallpaper64', title: 'Wallpaper Engine' })
  check(top.kind !== 'game', 'Wallpaper Engine 不会被当成游戏')
  const unknown = resolver.resolve({ proc: 'Hades.exe', title: 'Hades' })
  check(unknown.kind !== 'game', '未收录游戏仍如实 unknown/other（不硬猜）')
} finally {
  try { rmSync(TMP, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
