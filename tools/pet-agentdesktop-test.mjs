// tools/pet-agentdesktop-test.mjs —— agent-desktop 工具服务的离线+真机 smoke（不点鼠标、不开软件）
// 跑法：node tools/pet-agentdesktop-test.mjs
// 覆盖：二进制存在/版本、session 生命周期、Snapshot 渲染、pet-verify 解析、DisplayInventory、shutdown
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createAgentDesktopService, resolveAgentDesktopExe } from '../lib/pet-agentdesktop.mjs'
import { parseSnapshot } from '../lib/pet-verify.mjs'

let pass = 0
const ok = (name) => { pass++; console.log('  ✓ ' + name) }
const section = (s) => console.log('\n== ' + s + ' ==')
const root = process.cwd()

section('二进制与资源')
const exe = resolveAgentDesktopExe({ pluginDir: root })
assert.ok(existsSync(exe), '找不到 agent-desktop exe：' + exe)
ok('agent-desktop exe 存在')
/* 🔴 2026-11-09 整改：**不再有光标 PNG**。
 *   主人只有一只小小鱼，「操作可视化」由 whale 层负责（游到目标 → 到位 → 才操作）。
 *   再加一个 cursor-overlay = 屏幕上两只鱼 + 每个动作慢 355ms。这条断言守住"别又加回来"。 */
assert.ok(!existsSync(join(root, 'assets', 'cursor')), 'assets/cursor 不该存在（光标已撤）')
ok('没有多余的光标 PNG（屏幕上只有一只小小鱼）')

section('生命周期 + Snapshot')
const svc = createAgentDesktopService({ pluginDir: root, log: () => {} })
try {
  const started = await svc.ensureStarted()
  assert.equal(started.ok, true)
  ok('ensureStarted 成功')
  const st = svc.state()
  assert.equal(st.phase, 'ready')
  assert.ok(st.pid > 0)
  assert.ok(st.sessionId)
  ok('state 返回 ready/pid/session')

  const inv = await svc.call('DisplayInventory')
  assert.ok(/monitor|display|2388|1668/i.test(inv.text), 'DisplayInventory 没返回显示器信息')
  ok('DisplayInventory 有显示器数据')

  const snap = await svc.call('Snapshot')
  assert.ok(snap.text.includes('Focused Window:'))
  assert.ok(snap.text.includes('UI Tree:'))
  assert.ok(snap.text.length > 100)
  ok('Snapshot 包含 Focused Window / UI Tree')
  const parsed = parseSnapshot(snap.text)
  assert.ok(parsed.focusedWindow.length > 0, 'parseSnapshot 没解析出焦点窗口')
  assert.ok(parsed.elementCount >= 0)
  ok('pet-verify.parseSnapshot 能吃 agent-desktop 渲染文本')

  const ctl = await svc.call('ControlStatus')
  assert.ok(/agent-desktop|headless/i.test(ctl.text))
  ok('ControlStatus 说明 headless')
} finally {
  await svc.shutdown()
}
assert.equal(svc.state().phase, 'down')
ok('shutdown 后 state=down')

console.log(`\n全部通过：${pass} 项`)
