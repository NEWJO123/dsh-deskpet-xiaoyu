/**
 * tools/pet-screen-bridge-test.mjs —— 状态桥本地读（离线）
 * 覆盖：启动参数 / 1 秒 JSON 行解析 / 过期(stale) / 游戏后台(inactive) / 停止。
 * 不碰真屏幕、不起真 PowerShell。
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createScreenBridge } from '../lib/pet-screen-bridge.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const TMP = mkdtempSync(join(tmpdir(), 'deskpet-bridge-'))
const STATE = join(TMP, 'state')
const PLUG = join(TMP, 'plug')
mkdirSync(STATE, { recursive: true })
mkdirSync(join(PLUG, 'tools'), { recursive: true })
writeFileSync(join(PLUG, 'tools', 'pet-screen-bridge.ps1'), '# placeholder\n', 'utf8')

let nowVal = 1000
const makeSpawn = (lines) => {
  const calls = []
  const spawnFn = (cmd, args, opts) => {
    const em = new EventEmitter()
    em.stdout = new EventEmitter()
    em.stderr = new EventEmitter()
    em.killed = false
    em.kill = () => { em.killed = true; em.emit('exit', 0) }
    calls.push({ cmd, args, opts, em })
    setTimeout(() => {
      for (const line of lines) em.stdout.emit('data', JSON.stringify(line) + '\n')
    }, 0)
    return em
  }
  return { spawnFn, calls }
}

const region = { id: 'time', label: '时钟', box: [0.8, 0.02, 0.18, 0.15] }
const activeLine = {
  ok: true, active: true, t: nowVal, proc: 'Game.exe', title: '测试游戏',
  rect: { x: 0, y: 0, w: 1600, h: 900 },
  regions: { time: { id: 'time', label: '时钟', w: 200, h: 100, luma: 80, text: '第2天', digits: [2], colors: { yellow: 0.4, orange: 0.1, blue: 0.05, white: 0.2 }, brightAngle: 90 } },
}

console.log('状态桥本地读（离线）\n')

/* 1. 启动 + active 行 */
{
  const { spawnFn, calls } = makeSpawn([activeLine])
  const b = createScreenBridge({ log: () => {}, stateDir: STATE, pluginDir: PLUG, spawnImpl: spawnFn, now: () => nowVal })
  const r = b.start({ procName: 'Game.exe', regions: [region], intervalMs: 1000 })
  check(r.ok && r.regions === 1, '启动读屏进程（1 个区域）')
  check(calls.length === 1 && calls[0].args.includes('-Config'), '调用的是常驻脚本 + 配置文件')
  const cfgPath = calls[0].args[calls[0].args.indexOf('-Config') + 1]
  check(existsSync(cfgPath), '配置文件真的写出来了')
  await sleep(20)
  const s = b.state()
  check(s.status === 'active' && s.active === true, '收到 active 行 ⇒ 已链接')
  check(s.latest && s.latest.regions.time.text === '第2天', 'OCR 文本带回')
  check(s.latest.regions.time.digits[0] === 2, '数字带回')
  b.stop()
  check(calls[0].em.killed === true, 'stop 会杀掉读屏进程')
}

/* 2. stale：超过 3 个周期没新行 */
{
  const { spawnFn } = makeSpawn([activeLine])
  const b = createScreenBridge({ log: () => {}, stateDir: STATE, pluginDir: PLUG, spawnImpl: spawnFn, now: () => nowVal })
  b.start({ procName: 'Game.exe', regions: [region], intervalMs: 1000 })
  await sleep(20)
  nowVal += 5000
  const s = b.state()
  check(s.status === 'stale' && s.active === false, '超过 3 个周期 ⇒ stale（不拿旧值冒充实时）')
  b.stop()
}

/* 3. inactive：游戏不在前台 */
{
  const { spawnFn } = makeSpawn([{ ok: true, active: false, t: nowVal, proc: 'Game.exe', reason: 'not-foreground' }])
  const b = createScreenBridge({ log: () => {}, stateDir: STATE, pluginDir: PLUG, spawnImpl: spawnFn, now: () => nowVal })
  b.start({ procName: 'Game.exe', regions: [region], intervalMs: 1000 })
  await sleep(20)
  const s = b.state()
  check(s.status === 'inactive' && s.active === false, '游戏在后台 ⇒ inactive（不截桌面）')
  b.stop()
}

/* 4. 没有区域 / 没有脚本 */
{
  const b = createScreenBridge({ log: () => {}, stateDir: STATE, pluginDir: PLUG, spawnImpl: () => { throw new Error('should not spawn') }, now: () => nowVal })
  const r = b.start({ procName: 'Game.exe', regions: [] })
  check(!r.ok && r.code === 'no-regions', '没有区域 ⇒ 拒绝启动')
  const b2 = createScreenBridge({ log: () => {}, stateDir: STATE, pluginDir: join(TMP, 'missing'), spawnImpl: () => { throw new Error('should not spawn') }, now: () => nowVal })
  const r2 = b2.start({ procName: 'Game.exe', regions: [region] })
  check(!r2.ok && r2.code === 'no-script', '找不到读屏脚本 ⇒ 明确报错')
}

try { rmSync(TMP, { recursive: true, force: true }) } catch { }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
