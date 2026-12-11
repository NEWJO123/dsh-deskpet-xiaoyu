// tools/pet-task-test.mjs —— 鲸鱼任务机的离线实测（不碰真电脑、不起真 MCP 服务）
// ============================================================================
// 覆盖第一阶段的验收点：
//   ① 指令识别（开始/停下/继续/同意） ② MCP 客户端握手+两种响应格式
//   ③ 多步骤全流程（观察→点击→输入→带证据完成）④ 主人占用时的等待与恢复
//   ⑤ 在途调用的真中断 + 后续操作阻断 + 显式恢复 ⑥ 确认闸（拒绝要如实收场）
//   ⑦ done 缺证据被打回 ⑧ 无模型时的本地直连与如实拒绝
// 全部依赖注入：假 MCP 服务（node:http 随机端口）+ 假 llm（脚本化输出）。
// 跑法：node tools/pet-task-test.mjs
// ============================================================================
import http from 'node:http'
import assert from 'node:assert/strict'
import { createMcpClient, createTaskManager, matchTaskCommand, McpToolError, bubbleForTask } from '../lib/pet-task.mjs'

let passN = 0
const ok = (name) => { passN++; console.log('  ✓ ' + name) }
const section = (s) => console.log('\n== ' + s + ' ==')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 假 MCP 服务：handler(tool,args) 返回 {text, isError} 或 {hang:true} */
async function fakeMcp(onCall) {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      let j = {}
      try { j = JSON.parse(body || '{}') } catch { }
      if (j.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'test-sid-1' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '0' } } }))
      }
      if (j.method === 'notifications/initialized') {
        res.writeHead(202); return res.end()
      }
      if (j.method === 'tools/call') {
        const { name, arguments: args } = j.params || {}
        let out
        try { out = await onCall(name, args || {}, req, res) } catch (e) {
          res.writeHead(200, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { isError: true, content: [{ type: 'text', text: String(e?.message || e) }] } }))
        }
        if (out && out.sse) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          return res.end('event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: j.id, result: out.result }) + '\n\n')
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: out.result }))
      }
      res.writeHead(400); res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: 'http://127.0.0.1:' + server.address().port + '/mcp', close: () => new Promise((r) => server.close(r)) }
}

/** 假 llm：按脚本逐个吐规划 JSON（顺便记下每次请求，供"图有没有真的送进去"断言） */
function fakeLm(script, opts = {}) {
  let i = 0
  return {
    calls: [],
    seen: [],
    async resolveModelInfo() { return { inputModalities: opts.modalities || ['text'] } },
    stream(o) {
      const self = this
      const out = script[Math.min(i++, script.length - 1)]
      self.calls = self.calls || []
      self.calls.push(o.text || '')
      self.seen.push(o)
      return (async function* () {
        yield { type: 'text-delta', text: out }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
}

/** 生成一段"跟 windows-mcp 真的一模一样"的 Snapshot 文本（焦点窗口/窗口清单/UI 树） */
function snapText({ focused = '', windows = [], tree = '' } = {}) {
  const row = (n, i, w) => `${n}  ${i}  ${(w && w.status) || 'Normal'}  ${(w && w.w) || 1200}  ${(w && w.h) || 800}  ${(w && w.handle) || 1000 + i}`
  const lines = [
    '    Cursor Position: (100, 100)',
    'Visible Displays: 0:\\\\.\\DISPLAY1 (0,0,1920,1080) primary',
    '',
    '    Focused Window:',
    '    Name                                                                     Depth  Status       Width    Height    Handle',
    '---------------------------------------------------------------------  -------  ---------  -------  --------  --------',
    focused ? row(focused, 1) : '',
    '',
    '    Opened Windows:',
    '    Name                                  Depth  Status       Width    Height    Handle',
    '----------------------------------  -------  ---------  -------  --------  --------',
    ...windows.map((w, i) => row(w.name, i, w)),
    '',
    '    UI Tree:',
    '    desktop',
    tree,
  ]
  return lines.filter((x) => x !== '').join('\n')
}

/** 图片块（和真服务一样的形状：base64 + mimeType） */
const fakeImageBlock = () => ({ type: 'image', data: Buffer.from('PNGDATA').toString('base64'), mimeType: 'image/png' })

const mkTasks = (over = {}) => {
  const events = { whale: [], said: [], log: [] }
  const t = createTaskManager({
    log: (m) => events.log.push(m),
    say: (s) => events.said.push(s),
    llm: over.llm === undefined ? fakeLm(over.script || []) : over.llm,
    routeOf: over.llm === null ? () => null : () => ({ provider: 'test', model: 'test' }),
    mcp: over.mcp,
    maxSteps: over.maxSteps ?? 6,
    busyRetryMs: over.busyRetryMs ?? 30,
    busyMaxWaitMs: over.busyMaxWaitMs ?? 300,
    petAnchor: () => ({ x: 100, y: 200 }),
    onWhaleChange: () => events.whale.push('onchange'),
    /* 附件服务（截图落盘换 ref）：默认给一个能用的假实现 */
    attachments: over.attachments === undefined
      ? () => ({ saveImage: async ({ name }) => ({ id: 'img-' + String(name || 'x') }) })
      : over.attachments,
    ...over.extra,
  })
  t.events = events
  return t
}

/* ── ① 指令识别 ── */
section('指令识别')
assert.deepEqual(matchTaskCommand('帮我整理桌面').kind, 'start'); ok('帮我… → start')
assert.equal(matchTaskCommand('任务：打开记事本').kind, 'start'); ok('任务：前缀 → start')
assert.equal(matchTaskCommand('停下').kind, 'stop'); ok('停下 → stop')
assert.equal(matchTaskCommand('继续任务').kind, 'resume'); ok('继续任务 → resume')
assert.equal(matchTaskCommand('同意').kind, 'confirm'); ok('同意 → confirm')
assert.equal(matchTaskCommand('取消').kind, 'stop'); ok('取消 → stop')
assert.equal(matchTaskCommand('今天天气真好'), null); ok('闲聊不误判')
assert.equal(matchTaskCommand(''), null); ok('空串')

/* ── ② MCP 客户端 ── */
section('MCP 客户端（握手 / JSON / SSE）')
{
  const calls = []
  const srv = await fakeMcp((tool) => {
    calls.push(tool)
    return tool === 'Wait' ? { sse: true, result: { content: [{ type: 'text', text: 'waited' }] } } : { result: { content: [{ type: 'text', text: 'ok:' + tool }] } }
  })
  const c = createMcpClient({ url: srv.url, token: 'k1', log: () => { } })
  const r1 = await c.call('ControlStatus', {}, {})
  assert.equal(r1.text, 'ok:ControlStatus'); ok('普通 JSON 响应解析')
  const r2 = await c.call('Wait', { duration: 1 }, {})
  assert.equal(r2.text, 'waited'); ok('SSE 响应解析')
  assert.deepEqual(calls, ['ControlStatus', 'Wait']); ok('工具名原样上送')
  await srv.close()
}
{
  const srv = await fakeMcp(() => ({ result: { isError: true, content: [{ type: 'text', text: '{"code":"USER_CONTROL","status":{"state":"user","wait_seconds":9.9}}' }] } }))
  const c = createMcpClient({ url: srv.url, log: () => { } })
  await assert.rejects(() => c.call('Click', {}, {}), (e) => e instanceof McpToolError && e.busyUser === true && e.status && e.status.state === 'user')
  ok('USER_CONTROL 识别为 busyUser（非故障）')
  await srv.close()
}

/* ── ③ 多步骤全流程 ── */
section('多步骤全流程（观察→点击→输入→核对通过→完成）')
{
  const script = [
    '{"think":"先看屏幕","action":{"tool":"Snapshot","args":{}}}',
    '{"think":"找到了","action":{"tool":"Click","args":{"loc":[500,300]}}}',
    '{"think":"输入","action":{"tool":"Type","args":{"loc":[500,300],"text":"hello"}}}',
    '{"done":true,"summary":"已输入hello","evidence":"界面里读到了 hello"}',
  ]
  const toolCalls = []
  let snapN = 0
  const srv = await fakeMcp((tool, args) => {
    toolCalls.push({ tool, args })
    if (tool === 'Snapshot') {
      snapN++
      /* 第 1 次：记事本，焦点在编辑框；第 2 次（点击后）：标题变了；
       * 第 3 次（输入后）：焦点元素的 value 里读得到 hello */
      if (snapN === 1) {
        return { result: { content: [{ type: 'text', text: snapText({
          focused: '无标题 - 记事本',
          windows: [{ name: '无标题 - 记事本' }],
          tree: '    └── window "无标题 - 记事本"\n        └── (500,300) 文档 "文本编辑器"  [action: click]  [focused]',
        }) }] } }
      }
      if (snapN === 2) {
        return { result: { content: [{ type: 'text', text: snapText({
          focused: '字体 - 记事本',
          windows: [{ name: '字体 - 记事本' }, { name: '无标题 - 记事本' }],
          tree: '    └── window "字体 - 记事本"\n        └── (600,400) 按钮 "确定"  [action: click]  [focused]',
        }) }] } }
      }
      return { result: { content: [{ type: 'text', text: snapText({
        focused: '字体 - 记事本',
        windows: [{ name: '字体 - 记事本' }, { name: '无标题 - 记事本' }],
        tree: '    └── window "字体 - 记事本"\n        └── (500,300) 编辑 "文本编辑器"  [action: click]  [focused]  [value:"hello"]',
      }) }] } }
    }
    return { result: { content: [{ type: 'text', text: tool + ' 完成' }] } }
  })
  const lm = fakeLm(script)
  const t = mkTasks({ script: [], llm: lm, mcp: { url: srv.url, token: '' } })
  /* goal 不命中快路径正则（快路径有专项用例）——这条回归的是 LLM 逐步路径 */
  const acc = t.start('帮我打开记事本，在输入框打hello')
  assert.equal(acc.ok, true); ok('任务受理')
  await sleep(400)
  const st = t.state()
  assert.equal(st.state, 'done', '实际 state=' + st.state + ' err=' + st.lastError)
  assert.equal(st.steps.length, 3); ok('3 步真实执行并记录')
  assert.equal(t.state().summary, '已输入hello'); ok('核对通过后完成 → done + summary')
  assert.equal(toolCalls[0].tool, 'Snapshot'); ok('先观察后行动')
  const clickStep = t.state().steps.find((s) => s.tool === 'Click')
  assert.equal(clickStep.verify.status, 'ok'); ok('点击后有状态变化 → 核对通过')
  const typeStep = t.state().steps.find((s) => s.tool === 'Type')
  assert.equal(typeStep.verify.kind, 'text-readback'); ok('输入后从界面读回文字 → 核对通过')
  const w = t.whaleState()
  assert.equal(w.mode, 'done', 'mode=' + w.mode); ok('鲸鱼切到 done 动画（6 秒后才淡出，不等它）')
  await srv.close()
}

/* ── ③b 快路径：本地剧本、零 LLM（App 必须核对到窗口，Type 必须读回文字） ── */
section('快路径（打开X，输入Y → App 核对窗口 + Type 读回文字，零 LLM）')
{
  const toolCalls = []
  let snapN = 0
  const srv = await fakeMcp((tool, args) => {
    toolCalls.push({ tool, args })
    if (tool === 'Snapshot') {
      snapN++
      if (snapN === 1) {
        return { result: { content: [{ type: 'text', text: snapText({
          focused: '无标题 - 记事本',
          windows: [{ name: '无标题 - 记事本' }],
          tree: '    └── window "无标题 - 记事本"',
        }) }] } }
      }
      if (snapN === 2) {
        return { result: { content: [{ type: 'text', text: snapText({
          focused: '无标题 - 记事本',
          windows: [{ name: '无标题 - 记事本' }],
          tree: '    └── window "无标题 - 记事本"\n        └── (1341,1065) 文档 "文本编辑器"  [action: click]  [focused]',
        }) }] } }
      }
      return { result: { content: [{ type: 'text', text: snapText({
        focused: '我爱你 - 记事本',
        windows: [{ name: '我爱你 - 记事本' }],
        tree: '    └── window "我爱你 - 记事本"\n        └── (1341,1065) 文档 "文本编辑器"  [action: click]  [focused]  [value:"我爱你"]',
      }) }] } }
    }
    return { result: { content: [{ type: 'text', text: tool + ' 完成' }] } }
  })
  const t = mkTasks({ script: [], llm: fakeLm(['{"done":true,"summary":"不该走到这"}']), mcp: { url: srv.url, token: '' } })
  const acc = t.start('打开记事本，输入我爱你')
  assert.equal(acc.ok, true); ok('任务受理')
  await sleep(3000)   // 快路径里有等窗口的固定 sleep
  const st = t.state()
  assert.equal(st.state, 'done', '实际 state=' + st.state + ' err=' + st.lastError)
  assert.equal(st.summary, '已打开记事本并输入"我爱你"'); ok('快路径核对通过后完成')
  assert.deepEqual(toolCalls.filter((x) => x.tool !== 'Snapshot').map((x) => x.tool), ['App', 'Type']); ok('剧本顺序 App→Type（Snapshot 变成内部核对，不占步骤）')
  const typeCall = toolCalls.find((x) => x.tool === 'Type')
  assert.deepEqual(typeCall.args.loc, [1341, 1065]); ok('Type 用 Snapshot 抓到的焦点元素坐标')
  assert.equal(t.state().lastVerify.tool, 'Type'); ok('完成依据是机器核对（Type 读回）')
  await srv.close()
}

/* ── ④ 主人占用 → 等待 → 恢复 ── */
section('主人占用（USER_CONTROL）→ 等待 → 自动恢复')
{
  const script = [
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Click","args":{"loc":[10,10]}}}',
    '{"done":true,"summary":"点到了","evidence":"界面状态变了"}',
  ]
  let clicks = 0
  let snapN = 0
  const srv = await fakeMcp((tool) => {
    if (tool === 'Click') {
      clicks++
      if (clicks === 1) return { result: { isError: true, content: [{ type: 'text', text: '{"code":"USER_CONTROL","status":{"state":"user"}}' }] } }
      return { result: { content: [{ type: 'text', text: 'clicked' }] } }
    }
    if (tool === 'Snapshot') {
      snapN++
      return { result: { content: [{ type: 'text', text: snapText({
        focused: snapN <= 2 ? '桌面' : '开始菜单',
        windows: [{ name: '桌面' }],
        tree: '    └── window "桌面"',
      }) }] } }
    }
    return { result: { content: [{ type: 'text', text: 'ok' }] } }
  })
  const t = mkTasks({ llm: fakeLm(script), mcp: { url: srv.url }, busyRetryMs: 30, busyMaxWaitMs: 1000 })
  t.start('点一下桌面')
  await sleep(400)
  const st = t.state()
  assert.equal(st.state, 'done', '实际=' + st.state + ' err=' + st.lastError)
  assert.ok(clicks >= 2, 'clicks=' + clicks); ok('被占用后自动重试并完成')
  const waited = t.events.log.some((m) => m.includes('占用'))
  assert.ok(waited); ok('进入过 waiting（日志为证）')
  await srv.close()
}

/* ── ⑤ 中断：在途掐断 + 阻断 + 显式恢复 ── */
section('双击桌宠 → 在途真中断 + 阻断 + 显式恢复')
{
  const script = [
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Click","args":{"loc":[10,10]}}}',
    '{"action":{"tool":"Type","args":{"loc":[10,10],"text":"x"}}}',
    '{"done":true,"summary":"完成","evidence":"e"}',
  ]
  let typeSeen = 0
  const srv = await fakeMcp(async (tool, args, req, res) => {
    if (tool === 'Snapshot') return { result: { content: [{ type: 'text', text: snapText({ focused: '记事本', windows: [{ name: '记事本' }], tree: '    └── window "记事本"' }) }] } }
    if (tool === 'Click') return { result: { content: [{ type: 'text', text: 'clicked' }] } }
    if (tool === 'Type') {
      typeSeen++
      // 挂住【响应】直到客户端断开（模拟一次慢调用）——中断测试的关键
      // 🔴 不能挂 req：请求体读完 'close' 就触发（req.complete），等于没挂
      await new Promise((resolve) => { res.on('close', resolve); setTimeout(resolve, 8000) })
      return { result: { content: [{ type: 'text', text: 'typed' }] } }
    }
    return { result: { content: [{ type: 'text', text: 'ok' }] } }
  })
  const t = mkTasks({ llm: fakeLm(script), mcp: { url: srv.url }, busyRetryMs: 30, busyMaxWaitMs: 500 })
  t.start('慢慢打字')
  await sleep(120)
  const r = t.interrupt('主人点击了桌宠')
  assert.equal(r, true); ok('中断受理')
  await sleep(200)
  assert.equal(t.state().state, 'interrupted'); ok('状态 → interrupted')
  assert.equal(typeSeen, 1, 'Type 被掐断（服务端只见到一次且未完成）'); ok('在途调用被 abort')
  assert.equal(t.whaleState().mode, 'interrupted'); ok('鲸鱼切换到中断动画')
  // 🔴 中断后：恢复只能靠显式 resume；但主人说一句"全新任务"也是显式指令，应允许
  const refuse = t.start('截屏')
  assert.equal(refuse.ok, true, JSON.stringify(refuse)); ok('中断态下显式新指令仍可开新任务')
  // 再制造一个 interrupted 态来测 resume
  const t2 = mkTasks({ llm: fakeLm(script), mcp: { url: srv.url }, busyRetryMs: 30, busyMaxWaitMs: 500 })
  t2.start('慢慢打字')
  await sleep(120)
  t2.interrupt('主人点击了桌宠')
  await sleep(150)
  assert.equal(t2.state().state, 'interrupted')
  const rm = t2.resume()
  assert.equal(rm.ok, true); ok('显式"继续"才恢复')
  await sleep(150)
  assert.ok(['running', 'planning', 'waiting', 'done', 'interrupted', 'failed'].includes(t.state().state)); ok('恢复后任务机活着')
  await srv.close()
}

/* ── ⑥ 确认闸 ── */
section('确认闸：ask → 拒绝 → 如实收场')
{
  const script = [
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"ask":"要删除回收站里的文件吗？"}',
  ]
  const srv = await fakeMcp(() => ({ result: { content: [{ type: 'text', text: 'desktop' }] } }))
  const t = mkTasks({ llm: fakeLm(script), mcp: { url: srv.url } })
  t.start('清理回收站')
  await sleep(80)
  assert.equal(t.state().state, 'confirm'); ok('高影响操作停下等确认')
  assert.ok(t.state().pendingConfirm.includes('删除')); ok('确认问题透出')
  t.confirm(false)
  await sleep(80)
  assert.equal(t.state().state, 'failed'); ok('拒绝后如实收场（不虚报完成）')
  assert.ok(t.state().summary.includes('叫停')); ok('summary 说明真实原因')
  await srv.close()
}

/* ── ⑦ done 缺证据被打回 ── */
section('done 缺证据 → 打回重查')
{
  const script = [
    '{"done":true,"summary":"我觉得做完了","evidence":""}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"done":true,"summary":"这次真看到了","evidence":"Snapshot 显示已完成"}',
  ]
  const srv = await fakeMcp(() => ({ result: { content: [{ type: 'text', text: 'evidence-ok' }] } }))
  const t = mkTasks({ llm: fakeLm(script), mcp: { url: srv.url } })
  t.start('随便看一眼')
  await sleep(150)
  assert.equal(t.state().state, 'done'); ok('补了证据后完成')
  assert.ok(t.state().steps.some((s) => s.tool === '(plan)' && !s.ok)); ok('空证据声明被记为失败一步')
  await srv.close()
}

/* ── ⑧ 无模型 ── */
section('无模型：本地直连 + 如实拒绝')
{
  const srv = await fakeMcp(() => ({ result: { content: [{ type: 'text', text: 'shot saved' }] } }))
  const t = mkTasks({ llm: null, mcp: { url: srv.url } })
  const r1 = t.start('截屏')
  await sleep(80)
  assert.equal(t.state().state, 'done'); ok('截屏直连完成')
  const r2 = t.start('帮我整理桌面')
  assert.equal(r2.ok, false); ok('复杂任务没模型 → 如实拒绝，不装')
  await srv.close()
}

/* ── ⑨ 危险按键硬闸 ── */
section('危险按键硬闸（alt+f4 必须主人点头）')
{
  let shortcutSeen = 0
  let snapN = 0
  const srv = await fakeMcp((tool) => {
    if (tool === 'Shortcut') { shortcutSeen++; return { result: { content: [{ type: 'text', text: 'sent' }] } } }
    if (tool === 'Snapshot') {
      snapN++
      return { result: { content: [{ type: 'text', text: snapText({ focused: snapN <= 2 ? '记事本' : '桌面', windows: [{ name: '桌面' }], tree: '    └── window "x"' }) }] } }
    }
    return { result: { content: [{ type: 'text', text: 'tree' }] } }
  })
  const script = [
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Shortcut","args":{"shortcut":"Alt+F4"}}}',
    '{"done":true,"summary":"按了","evidence":"Shortcut 返回 sent"}',
  ]
  const t = mkTasks({ llm: fakeLm(script), mcp: { url: srv.url } })
  t.start('关掉当前窗口')
  await sleep(150)
  assert.equal(t.state().state, 'confirm', '实际=' + t.state().state); ok('alt+f4 被硬闸拦下，进确认态')
  assert.equal(shortcutSeen, 0); ok('确认前按键没有发出去')
  t.confirm(true)
  await sleep(400)
  assert.ok(shortcutSeen >= 1, 'shortcutSeen=' + shortcutSeen); ok('同意后才真正发送')
  assert.equal(t.state().state, 'done', '实际=' + t.state().state + ' err=' + t.state().lastError); ok('批准后任务继续走完')
  // 拒绝路径
  const t2 = mkTasks({ llm: fakeLm(['{"action":{"tool":"Snapshot","args":{}}}', '{"action":{"tool":"Shortcut","args":{"shortcut":"ctrl+w"}}}']), mcp: { url: srv.url } })
  t2.start('关掉这个标签')
  await sleep(200)
  t2.confirm(false)
  await sleep(120)
  assert.equal(shortcutSeen, 1); ok('拒绝后按键依然没发出去')
  assert.ok(t2.state().summary.includes('叫停')); ok('拒绝后如实收场')
  await srv.close()
}

/* ── ⑩ 小小鱼：待命绕游 + ponder + 收场（2026-10-31）── */
section('小小鱼：待命 / ponder / 收场')
{
  const tOn = mkTasks({ script: ['{"done":true,"summary":"好了","evidence":"ok"}'], extra: { minnowIdle: () => true } })
  const w0 = tOn.whaleState()
  assert.equal(w0.on, true); assert.equal(w0.mode, 'home'); assert.equal(w0.text, '')
  ok('开关开：没任务也在桌宠身边待命（无气泡）')
  const tOff = mkTasks({ script: [], extra: { minnowIdle: () => false } })
  assert.equal(tOff.whaleState().on, false); ok('开关关：平时隐身')
}
{
  // 挂起规划器：ponder 必须是**真实任务状态**（规划没完就一直在），不是定时动画
  let release
  let callN = 0
  const hangLm = {
    async resolveModelInfo() { return { inputModalities: ['text'] } },
    stream() {
      callN++
      if (callN === 1) {
        return (async function* () {
          await new Promise((r) => { release = r })
          yield { type: 'text-delta', text: '{"action":{"tool":"Snapshot","args":{}}}' }
          yield { type: 'finish', reason: { kind: 'completed' } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', text: '{"done":true,"summary":"好了","evidence":"seen"}' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const srv = await fakeMcp((tool) => ({ result: { content: [{ type: 'text', text: tool === 'Snapshot' ? snapText({ focused: '桌面', windows: [{ name: '桌面' }], tree: '    └── window "桌面"' }) : 'ok' }] } }))
  const t = mkTasks({ llm: hangLm, mcp: { url: srv.url }, extra: { minnowIdle: () => false, settleDelayMs: 220, idleBackMs: 20 } })
  const r = t.start('帮我看看时间')
  assert.equal(r.ok, true)
  await sleep(30)
  const w = t.whaleState()
  assert.equal(w.on, true, 'on=' + w.on)
  assert.equal(w.mode, 'ponder', 'mode=' + w.mode)
  assert.equal(w.text, '小小鱼思考中……')
  ok('布置任务：脱离桌宠、中央徘徊、「小小鱼思考中……」（开关关也出现）')
  release()
  await sleep(120)
  assert.equal(t.whaleState().mode, 'done', 'mode=' + t.whaleState().mode); ok('完成即切 done 动画（不拖延）')
  await sleep(200)   // settleDelayMs=220 已过 → 收场：开关关也**先游回桌宠身边**（v0.5.23 起）
  const w2 = t.whaleState()
  assert.equal(w2.on, true, 'on=' + w2.on); ok('收场：开关关也先游回桌宠身边（不再瞬隐）')
  assert.equal(w2.mode, 'home', 'mode=' + w2.mode); ok('游回身边 = home 模式游向锚点')
  await sleep(2000)   // idleBackMs + 游回时间（1800）到 → 消失
  assert.equal(t.whaleState().on, false); ok('游回身边后消失（开关关 → 保持隐藏）')
  await srv.close()
}
{
  // 开关开：交差后落回待命绕游（不消失）
  const srv = await fakeMcp((tool) => ({ result: { content: [{ type: 'text', text: tool === 'Snapshot' ? snapText({ focused: '桌面', windows: [{ name: '桌面' }], tree: '    └── window "桌面"' }) : 'ok' }] } }))
  const t = mkTasks({
    script: ['{"action":{"tool":"Snapshot","args":{}}}', '{"done":true,"summary":"好了","evidence":"ok"}'],
    mcp: { url: srv.url },
    extra: { minnowIdle: () => true, settleDelayMs: 40, idleBackMs: 20 },
  })
  t.start('帮我看看时间')
  await sleep(400)
  const w = t.whaleState()
  assert.equal(w.on, true, 'on=' + w.on)
  assert.equal(w.mode, 'home', 'mode=' + w.mode)
  assert.equal(w.text, '', 'text=' + w.text)
  ok('开关开：交差后落回待命绕游')
  await srv.close()
}

/* ── ⑪ 工具服务闸：没就绪先等，等不来如实失败（2026-10-31）── */
section('工具服务闸')
{
  const svc = {
    state: () => ({ phase: 'down', lastError: '端口没人听（连接被拒）' }),
    ensureStarted: async () => ({ ok: false, err: '端口没人听（连接被拒）' }),
  }
  const t = mkTasks({ script: ['{"done":true,"summary":"x","evidence":"e"}'], extra: { mcpSvc: svc } })
  const r = t.start('帮我看看时间')
  assert.equal(r.ok, true)
  await sleep(60)
  assert.equal(t.whaleState().mode, 'fail', 'mode=' + t.whaleState().mode); ok('小小鱼立刻播失败动画（不伪装成功）')
  await sleep(30)
  assert.equal(t.state().state, 'failed'); ok('服务起不来：任务如实失败')
  assert.ok(String(t.state().lastError).includes('桌面工具服务没起来')); ok('失败原因写明是工具服务')
  assert.ok(t.events.said.some((s) => /没做到|没起来/.test(s))); ok('气泡如实告知主人')
  assert.equal(t.state().steps.length, 0); ok('一步都没执行（没工具就不许动）')
}
{
  let ensureN = 0
  const svc = {
    state: () => ({ phase: ensureN ? 'ready' : 'starting' }),
    ensureStarted: async () => { ensureN++; return { ok: true } },
  }
  const srv = await fakeMcp((tool) => ({ result: { content: [{ type: 'text', text: tool === 'Snapshot' ? snapText({ focused: '桌面', windows: [{ name: '桌面' }], tree: '    └── window "桌面"' }) : 'ok' }] } }))
  const t = mkTasks({
    script: ['{"action":{"tool":"Snapshot","args":{}}}', '{"done":true,"summary":"好了","evidence":"ok"}'],
    mcp: { url: srv.url },
    extra: { mcpSvc: svc },
  })
  t.start('帮我看看时间')
  await sleep(200)
  assert.equal(t.state().state, 'done'); ok('服务启动中：等就绪后任务正常走完')
  assert.equal(ensureN, 1); ok('只找管家要了一次')
  await srv.close()
}

/* ── ⑫ 断线自救：连接被杀 → 管家救回 → 重试成功 ── */
section('断线自救')
{
  let n = 0
  const srv = await fakeMcp((tool, args, req) => {
    n++
    if (n === 1) { try { req.socket.destroy() } catch { } return new Promise(() => { }) }   // 掐断第一条工具调用
    return { result: { content: [{ type: 'text', text: 'evidence-ok' }] } }
  })
  const rec = { calls: [] }
  const svc = { state: () => ({ phase: 'ready' }), ensureStarted: async (why) => { rec.calls.push(why); return { ok: true } } }
  const script = [
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"done":true,"summary":"看到了","evidence":"evidence-ok"}',
  ]
  const t = mkTasks({ llm: fakeLm(script), mcp: { url: srv.url }, extra: { mcpSvc: svc, settleDelayMs: 40, idleBackMs: 20 } })
  t.start('帮我看看时间')
  await sleep(300)
  assert.equal(t.state().state, 'done', '实际=' + t.state().state + ' err=' + t.state().lastError); ok('连接被杀：管家救回后重试成功')
  assert.deepEqual(rec.calls, ['call-failed']); ok('恢复恰好一次（call-failed），不无限重试')
  await srv.close()
}
{
  // 救不回来：如实失败（服务假装 ready——守护还没发现，连接是半路死的）
  let n = 0
  const srv = await fakeMcp((tool, args, req) => {
    n++
    if (n === 1) { try { req.socket.destroy() } catch { } return new Promise(() => { }) }
    return { result: { content: [{ type: 'text', text: 'evidence-ok' }] } }
  })
  const svc = { state: () => ({ phase: 'ready' }), ensureStarted: async () => ({ ok: false, err: '救不回' }) }
  const t = mkTasks({ llm: fakeLm(['{"action":{"tool":"Snapshot","args":{}}}']), mcp: { url: srv.url }, extra: { mcpSvc: svc } })
  t.start('帮我看看时间')
  await sleep(120)
  assert.equal(t.state().state, 'failed'); ok('救不回来：这一步如实失败')
  assert.ok(t.state().steps.some((s) => String(s.brief || '').includes('恢复失败'))); ok('步骤记录写明恢复失败')
  await srv.close()
}

/* ── ⑬ 直连指令也过工具服务闸 ── */
section('直连指令过闸')
{
  const svc = { state: () => ({ phase: 'down', lastError: 'x' }), ensureStarted: async () => ({ ok: false, err: '没起来' }) }
  const t = mkTasks({ llm: null, mcp: { url: 'http://127.0.0.1:9/mcp' }, extra: { mcpSvc: svc, settleDelayMs: 30, idleBackMs: 10 } })
  const r = t.start('截屏')
  assert.equal(r.ok, true)
  await sleep(80)
  assert.equal(t.state().state, 'failed'); ok('服务没起来就不假装截了')
  assert.ok(String(t.state().summary).includes('工具服务没起来'), t.state().summary); ok('summary 说明真实原因')
}

/* ── ⑭ 小小鱼与真实操作联动：先等到位，再执行真实点击 ── */
section('小小鱼联动（到位等待先于真实点击，双击=两次碰撞）')
{
  const order = []
  let snapN = 0
  const srv = await fakeMcp(async (tool) => {
    order.push('tool:' + tool)
    if (tool === 'Snapshot') {
      snapN++
      return { result: { content: [{ type: 'text', text: snapText({ focused: snapN <= 2 ? '记事本' : '另存为', windows: [{ name: '记事本' }], tree: '    └── window "记事本"' }) }] } }
    }
    return { result: { content: [{ type: 'text', text: tool + ' 完成（evidence: clicked）' }] } }
  })
  const t = mkTasks({
    llm: fakeLm([
      '{"action":{"tool":"Snapshot","args":{}}}',
      '{"think":"游过去点两下","action":{"tool":"Click","args":{"loc":[100,200],"clicks":2}}}',
      '{"done":true,"summary":"点完了","evidence":"clicked"}',
    ]),
    mcp: { url: srv.url },
    extra: {
      waitWhaleArrive: async (x, y) => { order.push('wait:' + x + ',' + y) },
      onWhaleChange: () => { },
    },
  })
  const r = t.start('任务：点一下')
  assert.equal(r.ok, true)
  await sleep(400)
  assert.equal(t.state().state, 'done', '实际=' + t.state().state + ' err=' + t.state().lastError); ok('任务完成')
  const wi = order.indexOf('wait:100,200')
  const ci = order.indexOf('tool:Click')
  assert.ok(wi >= 0 && ci > wi, 'order=' + JSON.stringify(order)); ok('先等小小鱼游到位（坐标 = loc），到位之后才真实点击')
  assert.ok(t.whaleState().bumps === 2 || t.whaleState().bumps === 1); ok('bumps 字段随状态暴露（双击=2）')
  await srv.close()
}

/* ── ⑮ 第一阶段：截图真的交给模型 / 不吃图要明说 / 读不回来不许当成功 ── */
section('视觉真的进模型（截图 → 附件 ref → 消息里的 image 块）')
{
  const toolCalls = []
  const srv = await fakeMcp((tool) => {
    toolCalls.push(tool)
    if (tool === 'Screenshot') {
      return { result: { content: [{ type: 'text', text: 'Screenshot Original Size: (1920,1080)' }, fakeImageBlock()] } }
    }
    return { result: { content: [{ type: 'text', text: tool === 'Snapshot' ? snapText({ focused: '桌面', windows: [{ name: '桌面' }], tree: '    └── window "桌面"' }) : 'ok' }] } }
  })
  const lm = fakeLm([
    '{"action":{"tool":"Screenshot","args":{}}}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"done":true,"summary":"看到了","evidence":"截图+界面"}',
  ], { modalities: ['text', 'image'] })
  const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
  t.start('看看屏幕上有什么')
  await sleep(400)
  const first = lm.seen[0]
  const second = lm.seen[1]
  const blocksOf = (o) => ((o && o.messages && o.messages[0] && o.messages[0].content) || [])
  const textOf = (o) => (((o && o.messages) || []).map((m) => (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).join('\n'))
  assert.ok(!blocksOf(first).some((b) => b.type === 'image')); ok('第一轮还没截图 → 不带图（不拿旧图冒充现场）')
  assert.ok(blocksOf(second).some((b) => b.type === 'image')); ok('截图之后的一轮：图片真的进了模型消息')
  assert.ok(textOf(second).includes('本轮截图：有'), 'prompt=' + textOf(second).slice(0, 300)); ok('提示里明说"有附图"')
  assert.equal(t.state().vision.routeOk, true); ok('状态暴露：模型吃图')
  assert.equal(t.state().vision.hasImage, true); ok('状态暴露：这一轮确实带了图')
  await srv.close()
}

section('模型不吃图 → 必须明说，不许假装看见')
{
  const srv = await fakeMcp((tool) => {
    if (tool === 'Screenshot') return { result: { content: [{ type: 'text', text: 'shot' }, fakeImageBlock()] } }
    return { result: { content: [{ type: 'text', text: tool === 'Snapshot' ? snapText({ focused: '桌面', windows: [{ name: '桌面' }], tree: '' }) : 'ok' }] } }
  })
  const lm = fakeLm([
    '{"action":{"tool":"Screenshot","args":{}}}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"done":true,"summary":"看到了","evidence":"截图"}',
  ], { modalities: ['text'] })
  const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
  t.start('看看屏幕上有什么')
  await sleep(400)
  const second = lm.seen[1]
  const blocks = ((second && second.messages && second.messages[0] && second.messages[0].content) || [])
  const text2 = (((second && second.messages) || []).map((m) => (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).join('\n'))
  assert.ok(!blocks.some((b) => b.type === 'image')); ok('模型不吃图 → 绝不塞图（避免被静默换成占位文本）')
  assert.ok(text2.includes('不可用'), 'prompt=' + text2.slice(0, 300)); ok('提示里明说"截图不可用，不许声称看见"')
  assert.equal(t.state().vision.routeOk, false); ok('状态暴露：模型看不了图')
  assert.ok(t.events.said.some((s) => /看不了图/.test(s))); ok('气泡如实告诉主人')
  await srv.close()
}

section('输入读不回来 → 核对失败 → 不许说完成')
{
  const srv = await fakeMcp((tool) => {
    if (tool === 'Snapshot') return { result: { content: [{ type: 'text', text: snapText({ focused: '无标题 - 记事本', windows: [{ name: '无标题 - 记事本' }], tree: '    └── window "无标题 - 记事本"\n        └── (500,300) 编辑 "文本编辑器"  [focused]  [value:""]' }) }] } }
    return { result: { content: [{ type: 'text', text: 'ok' }] } }
  })
  const lm = fakeLm([
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Type","args":{"loc":[500,300],"text":"我爱你"}}}',
    '{"done":true,"summary":"打好了","evidence":"Type 返回 ok"}',
  ])
  const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
  t.start('帮我打开记事本，在输入框打我爱你')
  await sleep(500)
  const st = t.state()
  const typeStep = st.steps.find((s) => s.tool === 'Type')
  assert.ok(typeStep && typeStep.verify && typeStep.verify.status === 'fail', 'verify=' + JSON.stringify(typeStep && typeStep.verify)); ok('界面上没读回文字 → 判核对失败')
  assert.equal(st.state, 'failed'); ok('核对失败后仍声称完成 → 如实失败（不许 done）')
  assert.ok(/核对失败|证据/.test(String(st.lastError))); ok('失败原因写清楚')
  await srv.close()
}

section('点击后界面状态没变 → 无法确认 → 不许说完成')
{
  const srv = await fakeMcp((tool) => {
    if (tool === 'Snapshot') return { result: { content: [{ type: 'text', text: snapText({ focused: '记事本', windows: [{ name: '记事本' }], tree: '    └── window "记事本"' }) }] } }
    return { result: { content: [{ type: 'text', text: 'clicked' }] } }
  })
  const lm = fakeLm([
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Click","args":{"loc":[500,300]}}}',
    '{"done":true,"summary":"点到了","evidence":"clicked"}',
  ])
  const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
  t.start('帮我点一下那个按钮')
  await sleep(400)
  const st = t.state()
  const clickStep = st.steps.find((s) => s.tool === 'Click')
  assert.ok(clickStep && clickStep.verify && clickStep.verify.status === 'unknown', 'verify=' + JSON.stringify(clickStep && clickStep.verify)); ok('焦点/窗口/元素都没变 → 只能"无法确认"（不拿画面变化当证据）')
  assert.equal(st.state, 'failed'); ok('无法确认还硬说完成 → 打回两次后如实失败')
  await srv.close()
}

section('附件服务不可用 → 明确记录"图存不进去"')
{
  const srv = await fakeMcp((tool) => {
    if (tool === 'Screenshot') return { result: { content: [{ type: 'text', text: 'shot' }, fakeImageBlock()] } }
    return { result: { content: [{ type: 'text', text: tool === 'Snapshot' ? snapText({ focused: '桌面', windows: [{ name: '桌面' }], tree: '' }) : 'ok' }] } }
  })
  const lm = fakeLm([
    '{"action":{"tool":"Screenshot","args":{}}}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"done":true,"summary":"看到了","evidence":"截图"}',
  ], { modalities: ['text', 'image'] })
  const t = mkTasks({ llm: lm, mcp: { url: srv.url }, attachments: () => null })
  t.start('看看屏幕上有什么')
  await sleep(400)
  assert.ok(t.events.log.some((m) => /附件服务没接上|截图没进附件库/.test(m))); ok('日志明确写出图没进附件库')
  assert.equal(t.state().vision.hasImage, false); ok('状态暴露：这一轮没有图（不假装看见）')
  await srv.close()
}

/* ── ⑯ pet-verify 纯函数（解析 / 别名 / 结论） ── */
section('pet-verify：快照解析与核对规则')
{
  const { parseSnapshot, verifyAction, appMatches, diffState, unwrapSnapshotText } = await import('../lib/pet-verify.mjs')
  const txt = snapText({
    focused: '我爱你 - 记事本',
    windows: [{ name: '我爱你 - 记事本' }, { name: '画图' }],
    tree: '    └── window "我爱你 - 记事本"\n        └── (1341,1065) 文档 "文本编辑器"  [action: click]  [focused]  [value:"我爱你"]',
  })
  const wrapped = JSON.stringify([txt])
  assert.ok(unwrapSnapshotText(wrapped).includes('Focused Window:')); ok('JSON 数组包装能解包')
  const st = parseSnapshot(wrapped)
  assert.equal(st.focusedWindow, '我爱你 - 记事本'); ok('解析出焦点窗口')
  assert.equal(st.windows.length, 2); ok('解析出窗口清单')
  assert.equal(st.focusedValue, '我爱你'); ok('解析出焦点元素的 value')
  assert.ok(st.elementCount >= 1); ok('解析出元素指纹')
  assert.equal(appMatches('记事本', ['我爱你 - 记事本']), true); ok('别名匹配：记事本')
  assert.equal(appMatches('画图', ['无标题 - 画图']), true); ok('别名匹配：画图')
  assert.equal(appMatches('剪映', ['剪映专业版']), true); ok('别名匹配：剪映')
  assert.equal(appMatches('记事本', ['Microsoft Edge']), false); ok('不相关窗口不误判')
  assert.deepEqual(diffState({ focusedWindow: 'a', focusedLine: '', windows: [] }, { focusedWindow: 'b', focusedLine: '', windows: [] }), ['focusedWindow']); ok('状态对比只认真实变化')
  const vType = verifyAction('Type', { text: '我爱你' }, null, st)
  assert.equal(vType.status, 'ok'); assert.equal(vType.kind, 'text-readback'); ok('Type：读回文字 → ok')
  const vType2 = verifyAction('Type', { text: '别的' }, null, st)
  assert.equal(vType2.status, 'fail'); ok('Type：读不回 → fail（不许当成功）')
  const vApp = verifyAction('App', { name: '记事本' }, null, st)
  assert.equal(vApp.status, 'ok'); ok('App：窗口出现 → ok')
  const vApp2 = verifyAction('App', { name: '剪映' }, null, st)
  assert.equal(vApp2.status, 'fail'); ok('App：窗口没出现 → fail')
  const vClick = verifyAction('Click', { loc: [1, 2] }, st, st)
  assert.equal(vClick.status, 'unknown'); ok('Click：状态没变 → unknown（不拿画面变化当证据）')
  const vClick2 = verifyAction('Click', { loc: [1, 2] }, { focusedWindow: 'A', focusedLine: '', windows: [] }, st)
  assert.equal(vClick2.status, 'ok'); ok('Click：焦点窗口变了 → ok')
}

/* ── ⑰ 快路径不许吃掉"后续指令"（2026-11-01 真机踩到的假成功） ── */
section('快路径：带后续指令的目标不许走剧本（真机踩过）')
{
  const mkSrv = (calls) => fakeMcp((tool) => {
    calls.push(tool)
    if (tool === 'Snapshot') {
      return { result: { content: [{ type: 'text', text: snapText({ focused: '计算器', windows: [{ name: '计算器' }], tree: '    └── window "计算器"\n        └── (500,400) 按钮 "7"  [focused]' }) }] } }
    }
    return { result: { content: [{ type: 'text', text: tool + ' ok' }] } }
  })
  {
    const calls = []
    const srv = await mkSrv(calls)
    const lm = fakeLm(['{"done":true,"summary":"x","evidence":"y"}'])
    const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
    t.start('打开计算器，点一下数字7')
    await sleep(500)
    assert.ok(lm.seen.length >= 1, 'llmSeen=' + lm.seen.length); ok('带后续指令 → 不进快路径（交给 LLM 逐步做）')
    assert.ok(!calls.includes('Type')); ok('不会只开软件就当成完成')
    await srv.close()
  }
  {
    const calls = []
    const srv = await mkSrv(calls)
    const lm = fakeLm(['{"done":true,"summary":"不该走到这"}'])
    const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
    t.start('打开计算器')
    await sleep(2200)
    assert.equal(lm.seen.length, 0, 'llmSeen=' + lm.seen.length); ok('纯"打开X"仍然零 LLM（快路径保留）')
    assert.equal(t.state().state, 'done', '实际=' + t.state().state + ' err=' + t.state().lastError); ok('纯打开：核对到窗口就完成')
    await srv.close()
  }
}

/* ── ⑱ 真机踩坑两条：label 序号错位 / 同一动作连做三次 ── */
section('label 不许用（序号会错位）+ 重复动作要打回')
{
  const calls = []
  const srv = await fakeMcp((tool) => {
    calls.push(tool)
    if (tool === 'Snapshot') return { result: { content: [{ type: 'text', text: snapText({ focused: '计算器', windows: [{ name: '计算器' }], tree: '    └── window "计算器"' }) }] } }
    return { result: { content: [{ type: 'text', text: 'ok' }] } }
  })
  const lm = fakeLm([
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Click","args":{"label":7}}}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"done":true,"summary":"x","evidence":"y"}',
  ])
  const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
  t.start('点一下数字7')
  await sleep(400)
  assert.ok(!calls.includes('Click'), 'calls=' + JSON.stringify(calls)); ok('label 形式的 Click 根本没发出去')
  assert.ok(t.state().steps.some((s) => s.tool === '(plan)' && /label/.test(s.brief))); ok('打回并写明原因（改用 loc）')
  await srv.close()
}
{
  const srv = await fakeMcp((tool) => ({ result: { content: [{ type: 'text', text: tool === 'Snapshot' ? snapText({ focused: '桌面', windows: [{ name: '桌面' }], tree: '' }) : 'ok' }] } }))
  const lm = fakeLm([
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"done":true,"summary":"x","evidence":"y"}',
  ])
  const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
  t.start('看看屏幕上有什么')
  await sleep(400)
  assert.ok(t.state().steps.some((s) => s.tool === '(plan)' && /重复/.test(s.brief))); ok('同一动作连做 3 次被打回（不许白烧预算）')
  await srv.close()
}

/* ── ⑲ 观察原文必须进提示（真机踩过：模型从来没见过界面树） ── */
section('观察原文进提示（模型要能看见按钮坐标）')
{
  const srv = await fakeMcp((tool) => {
    if (tool === 'Snapshot') {
      return { result: { content: [{ type: 'text', text: snapText({
        focused: '计算器',
        windows: [{ name: '计算器' }],
        tree: '    └── window "计算器"\n        └── (230,981) 按钮 "七"  [action: click]',
      }) }] } }
    }
    return { result: { content: [{ type: 'text', text: 'clicked' }] } }
  })
  const lm = fakeLm([
    '{"action":{"tool":"Snapshot","args":{}}}',
    '{"action":{"tool":"Click","args":{"loc":[230,981]}}}',
    '{"done":true,"summary":"x","evidence":"y"}',
  ])
  const t = mkTasks({ llm: lm, mcp: { url: srv.url } })
  t.start('点一下计算器的七')
  await sleep(400)
  const p2 = (((lm.seen[1] && lm.seen[1].messages) || []).map((m) => (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).join('\n'))
  assert.ok(p2.includes('最新界面'), 'prompt=' + p2.slice(0, 200)); ok('提示里带"最新界面"原文')
  assert.ok(p2.includes('(230,981)') && p2.includes('按钮 "七"'), 'prompt=' + p2.slice(-300)); ok('按钮坐标真的在提示里（模型能抄）')
  await srv.close()
}

/* ── ⑳ B1：任务进度 → 她气泡里的人话 ── */
section('B1 任务进度气泡')
{
  const w = (x) => ({ on: true, mode: 'work', step: 2, total: 10, ...x })
  assert.ok(bubbleForTask(w({ mode: 'ponder' }), { state: 'planning', goal: '打开计算器' }).text.includes('打开计算器')); ok('规划：说清在琢磨什么目标')
  assert.ok(bubbleForTask(w({}), { state: 'running' }).text.startsWith('第 2/10 步')); ok('跑任务：带步数')
  assert.ok(bubbleForTask(w({ text: '敲字…' }), { state: 'running' }).text.includes('敲几个字')); ok('打字步骤说人话（不是“敲字…”）')
  assert.ok(bubbleForTask(w({ mode: 'wait', text: '等你点头…' }), { state: 'confirm' }).text.includes('点头')); ok('确认：等你点头')
  assert.equal(bubbleForTask(w({ mode: 'home', text: '' }), { state: 'idle' }), null); ok('小小鱼待命（home）不贴气泡')
  assert.ok(bubbleForTask({ on: false, mode: 'home' }, { state: 'done', summary: '已打开计算器', endedAt: 1 }).text.includes('搞定')); ok('收尾：鲸鱼走了也保留“搞定啦”（页面按 endedAt 计时）')
  assert.equal(bubbleForTask({ on: false, mode: 'home' }, { state: 'done', summary: '', endedAt: 0 }).state, 'done'); ok('收尾状态带 endedAt 给页面')
  assert.equal(bubbleForTask(null, { state: 'running' }), null); ok('任务机没数据：什么都不贴')
}

console.log('\n全部通过：' + passN + ' 项')
