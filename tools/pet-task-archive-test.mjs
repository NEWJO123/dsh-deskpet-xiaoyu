/**
 * tools/pet-task-archive-test.mjs —— 任务档案（2026-11-15）
 * 守：
 *   ① 任务结束能落档（请求/状态/步数/每步工具+参数摘要/最终回复）
 *   ② 能按关键词/日期搜到，能读完整细节
 *   ③ 档案不会记文件正文（只有参数摘要），单条有长度上限
 *   ④ 接线：任务收尾写档案 + 记忆指针 + 归档 DSH 会话；聊天 system 带任务简报；
 *      面板有「最近做的事」
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import { createTaskArchive } from '../lib/pet-task-archive.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want) ? ok(`${m}（${JSON.stringify(got)}）`) : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const truthy = (v, m) => (v ? ok(m) : bad(m))

console.log('任务档案\n')

console.log('1. 落档 / 搜索 / 读细节')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-task-'))
  let clock = new Date('2026-11-15T18:30:00+08:00').getTime()
  const a = createTaskArchive({ stateDir: dir, log: () => { }, now: () => clock })
  const r1 = a.record({
    request: '帮我整理一下桌面，把散落的文件归到 D 盘',
    status: 'ok', stepCount: 3,
    steps: [
      { n: 1, name: 'fs_list', args: 'C:\\Users\\Test\\Desktop', at: clock },
      { n: 2, name: 'shell', args: 'move C:\\Users\\Test\\Desktop\\*.pdf D:\\归档', at: clock + 1000 },
      { n: 3, name: 'mem_save', args: '整理结果', at: clock + 2000 },
    ],
    say: '整理好啦，12 个文件归到 D 盘了', route: 'x/y', sessionId: 'deskpet-task-1', durationMs: 3200,
  })
  truthy(r1.ok && r1.id, '任务落档成功：' + r1.id)
  clock += 1000
  const r2 = a.record({
    request: '看看那个文件在不在', status: 'fail', stepCount: 1,
    steps: [{ n: 1, name: 'fs_read', args: 'D:\\missing.txt', at: clock }],
    say: '诶，这个我没弄成…', error: 'timeout', sessionId: 'deskpet-task-2',
  })
  truthy(r2.ok, '失败任务也落档')
  eq(a.state().count, 2, '索引 2 条')
  const s1 = a.search({ query: '整理 桌面' })
  truthy(s1.ok && s1.items.length >= 1 && s1.items[0].id === r1.id, '按关键词搜到整理任务')
  const s2 = a.search({ query: '文件', date: '2026-11-15' })
  truthy(s2.items.some((x) => x.id === r2.id), '按日期+关键词搜到失败任务')
  const detail = a.read(r1.id)
  truthy(detail.ok && detail.record.steps.length === 3, '读完整档案：3 步都在')
  eq(detail.record.steps[1].name, 'shell', '第二步工具名 = shell')
  truthy(detail.record.steps[1].args.includes('move'), '第二步参数摘要 = move 命令')
  const recent = a.recent(5)
  eq(recent.items.length, 2, 'recent 返回 2 条')
  const brief = a.briefFor('上次整理桌面的事')
  truthy(brief.includes('整理') && brief.includes('完成'), '聊天简报包含上次任务和状态：' + brief.slice(0, 60))
  rmSync(dir, { recursive: true, force: true })
}

console.log('2. 隐私 / 长度')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-task-priv-'))
  const a = createTaskArchive({ stateDir: dir, log: () => { }, now: () => Date.now() })
  const r = a.record({
    request: 'x'.repeat(1000),
    status: 'ok',
    steps: [{ n: 1, name: 'fs_read', args: '正文'.repeat(300) }],
    say: '好',
  })
  truthy(r.ok && r.record.request.length <= 400, '请求超长被截断到 400 字')
  truthy(r.record.steps[0].args.length <= 100, '参数摘要截断到 100 字（不存正文）')
  const raw = readFileSync(r.file, 'utf8')
  truthy(!raw.includes('正文'.repeat(300)), '档案里没有超长正文')
  rmSync(dir, { recursive: true, force: true })
}

console.log('3. 接线')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  truthy(/createTaskArchive/.test(idx), 'index 创建任务档案')
  truthy(/finishTaskArchive/.test(idx) && /taskArchive\.record\(/.test(idx), '任务收尾写档案')
  truthy(/source:\s*'task'/.test(idx), '写任务记忆指针（source=task）')
  truthy(/workspaceRegistry/.test(idx) && /archiveSession/.test(idx), '任务会话归档走 workspaceRegistry.archiveSession')
  truthy(/taskBrief:/.test(idx), '聊天 system 注入任务简报')
  const brain = readFileSync(join(root, 'lib', 'pet-brain.mjs'), 'utf8')
  truthy(/taskBrief/.test(brain) && /你最近帮主人做的事/.test(brain), 'buildSystem 渲染任务简报')
  const routes = readFileSync(join(root, 'lib', 'pet-routes.mjs'), 'utf8')
  truthy(/pet\/tasks\/get/.test(routes) && /getTaskArchive/.test(routes), '有 /pet/tasks/get 详情接口')
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  truthy(/tasks_recent/.test(client) && /最近做的事/.test(client), '面板有「最近做的事」')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
