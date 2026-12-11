/**
 * tools/pet-window-cwd-test.mjs —— 任务执行目录跟窗口走（2026-11-15）
 * 守：
 *   ① 脚本/模块存在，解析窗口目录
 *   ② 15 秒缓存，连点任务不重复 spawn
 *   ③ 拿不到窗口时 ok=false（让调用方回退，不瞎猜）
 *   ④ index 接线：派活前 windowCwd.resolve()，cwd 用解析结果
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { createWindowCwd } from '../lib/pet-window-cwd.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const truthy = (v, m) => (v ? ok(m) : bad(m))
const eq = (a, b, m) => (JSON.stringify(a) === JSON.stringify(b) ? ok(`${m}（${JSON.stringify(a)}）`) : bad(`${m}：期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`))

console.log('任务执行目录（跟窗口走）\n')

console.log('1. 脚本与解析')
{
  const ps = readFileSync(join(root, 'tools', 'pet-window-cwd.ps1'), 'utf8')
  truthy(/Shell\.Application/.test(ps), '脚本用 Shell.Application 取资源管理器窗口')
  truthy(/workspaceStorage/.test(ps), '脚本读编辑器 workspaceStorage')
  truthy(/explorer-window/.test(ps) && /title-path/.test(ps), '脚本区分来源（explorer-window / title-path）')
  let calls = 0
  const makeChild = (payload) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { }
    setImmediate(() => {
      child.stdout.emit('data', JSON.stringify(payload))
      child.emit('close')
    })
    return child
  }
  const fakePath = root   // 用仓库根当假窗口目录（不写本机绝对路径）
  const w = createWindowCwd({
    pluginDir: root,
    spawnImpl: () => { calls++; return makeChild({ ok: true, path: fakePath, source: 'explorer-window', title: 'deepseek', proc: 'explorer', pid: 1 }) },
  })
  const r = await w.resolve({ fresh: true })
  truthy(r.ok && r.path === fakePath, '解析出窗口目录：' + r.path)
  const r2 = await w.resolve()
  eq(calls, 1, '15 秒缓存：第二次不重复 spawn')
  eq(r2.source, 'explorer-window', '缓存保留来源')
  const w2 = createWindowCwd({
    pluginDir: root,
    spawnImpl: () => { return makeChild({ ok: false, path: '', source: '', title: 'DeepSeek Harness', proc: 'DeepSeek Harness', pid: 2 }) },
  })
  const r3 = await w2.resolve({ fresh: true })
  truthy(!r3.ok && !r3.path, '拿不到窗口目录时 ok=false（调用方回退）')
}

console.log('\n2. index 接线')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  truthy(/createWindowCwd/.test(idx), 'index 创建 windowCwd')
  truthy(/windowCwd\.resolve\(\)/.test(idx), '派活前解析当前窗口目录')
  truthy(/cwd:\s*\(\)\s*=>\s*taskCwd/.test(idx), 'pet-agent 的 cwd 用解析结果 taskCwd')
  truthy(/执行目录/.test(idx), '日志记录本次执行目录')
  truthy(!/cwd: \(\) => \{\s*[\s\S]{0,120}defaultDirectory/.test(idx), 'cwd 不再直接取 workingDirectory.defaultDirectory')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
