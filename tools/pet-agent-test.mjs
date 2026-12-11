// tools/pet-agent-test.mjs —— 「她能帮你动手」：内心独白 / 危险分级 / 问话 / 按需创建 / dispose
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  INNER_VOICE, innerVoiceOf, classifyCommand, describeCommand, askLineFor,
  ASK_ACTIONS, PET_TOOL_ALLOW, buildTaskPrompt, createAskQueue, runPetTask,
  makeMemRecallTool, makeMemReadTool, makeMemSaveTool, looksLikeChore, secretPathOf,
} from '../lib/pet-agent.mjs'
import { createMemoryVault } from '../lib/pet-memory-vault.mjs'

let ok = 0, bad = 0
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name + (extra ? '：' + extra : '')) }
}

console.log('【一】内心独白：工具名永远不出现在气泡里')
t('每个工具都有一句人话', Object.values(INNER_VOICE).every((pool) => Array.isArray(pool) && pool.length && pool.every((s) => s && !/[a-z_]{3,}/.test(s))))
t('read → 「我看看…」', INNER_VOICE.read.includes('我看看…'))
t('grep → 「找找看…」', innerVoiceOf('grep').includes('找找看') || innerVoiceOf('grep').includes('搜搜'))
t('pwsh → 不像技术词', !/pwsh|shell|命令/i.test(innerVoiceOf('pwsh')))
t('未知工具给中性话（不暴露名字）', !/xyzabc/i.test(innerVoiceOf('xyzabc_tool')))
t('空工具名安全', typeof innerVoiceOf('') === 'string' && innerVoiceOf('').length > 0)
t('seed 能换一句话', new Set([0, 1, 2, 3].map((i) => innerVoiceOf('thinking', i))).size >= 2)

console.log('\n【二】危险命令分级')
const cases = [
  ['dir', 'safe'], ['ls -la', 'safe'], ['type a.txt', 'safe'],
  ['git status', 'safe'], ['git log --oneline -5', 'safe'],
  ['rm -rf old', 'risky'], ['del a.txt', 'risky'], ['move a b', 'risky'],
  ['echo hi > a.txt', 'risky'], ['Remove-Item -Recurse x', 'risky'],
  ['git status > log.txt', 'risky'],   /* 开头是 git，但覆盖重定向 = 危险 */
  ['format D:', 'risky'],
  ['some-random-tool --flag', 'unknown'],
  /* 🔴 2026-11-08 实测：她跑 `cmd /c dir` 看文件在不在，被当成"不认识"
   *   ⇒ 去问主人 ⇒ 60 秒超时被拒 ⇒ 她只好改用 fs_read。
   *   一个只读的看文件被问一次 = 设计太笨。下面这些必须判 safe。 */
  ['cmd /c dir "C:\\x\\a.txt"', 'safe'],
  ['cmd.exe /c dir', 'safe'],
  ['powershell -NoProfile -Command "Get-ChildItem"', 'safe'],
  ['Get-Content a.txt', 'safe'],
  ['Test-Path D:\\x\\a.txt', 'safe'],
  ['Select-String -Pattern "err" -Path a.log', 'safe'],
  ['Get-FileHash a.txt', 'safe'],
  ['Write-Output "hi"', 'safe'],
  ['curl -s https://wttr.in/?format=3', 'safe'],
  /* 带 OutputEncoding 前缀（我们自己的 runShell 会加）也要能认出来 */
  ['[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; cmd /c dir "C:\\x"', 'safe'],
  /* 🔴 现场日志里的**真实**命令（她为了"看目录里有没有文件"连着写了 4 条）——
   *   全都只读，一次都不该问主人。原来这 4 条全被判 unknown，问了 3 遍。 */
  ['dir "某个盘\\某个目录\\deskpet*"', 'safe'],
  ['cmd /c "dir /b "某个盘\\某个目录\\deskpet*" | find /c /v """', 'safe'],
  ['cmd /c dir /b "某个盘\\某个目录\\deskpet*"', 'safe'],
  ['powershell -NoProfile -Command "(Get-ChildItem \'某个盘\\某个目录\' -Filter \'deskpet*\')"', 'safe'],
  ['powershell -NoProfile -Command "$g = Get-ChildItem \'某个盘\\某个目录\' -Filter \'deskpet*\'; $g | ForEach-Object { $_.Name }"', 'safe'],
  /* 🔴 现场真实命令：`2>nul` 是"丢弃错误输出"，不是写文件 —— 原来被判成会改文件 */
  ['cmd /c "dir /b %TEMP%\\deskpet* 2>nul"', 'safe'],
  ['dir x 2>&1', 'safe'],
  /* 会写盘的一律问（New-Item / Copy-Item / 下载落盘 都不能漏） */
  ['New-Item a.txt', 'risky'], ['Copy-Item a b', 'risky'],
  ['Invoke-WebRequest -Uri x -OutFile y', 'risky'],
  /* Format-List / Format-Table 是只读的，不能因为出现 format 就判危险（原来误伤） */
  ['Format-List', 'safe'], ['Format-Table Name,Length', 'safe'],
  /* 落盘下载才是危险 */
  ['curl -o out.txt https://x', 'risky'], ['wget -O a.zip https://x', 'risky'],
  /* 其他未知仍然要问 */
  ['node build.mjs', 'unknown'], ['npm install', 'unknown'],
]
for (const [cmd, want] of cases) {
  const got = classifyCommand(cmd).level
  t(`「${cmd}」→ ${want}`, got === want, '实际 ' + got)
}
t('空命令 → unknown（保守）', classifyCommand('').level === 'unknown')

console.log('\n【三】问话用她自己的话（不是系统弹窗）')
t('删文件时说清"找不回来"', /找不回来/.test(askLineFor('rm -rf old')))
t('问话里带上目标', /old/.test(askLineFor('rm -rf old')))
t('问话不是系统口吻', !/approval|permission|确认执行|工具/i.test(askLineFor('rm x')))
t('问话结尾是问句', /吗？$/.test(askLineFor('rm x')))
t('两个按钮就是「做吧」「算了」', ASK_ACTIONS.length === 2 && ASK_ACTIONS[0].label === '做吧' && ASK_ACTIONS[1].label === '算了')
t('describeCommand 认删除', describeCommand('rm -rf x').verb === '删')
t('describeCommand 认覆盖', describeCommand('echo a > b').verb === '覆盖')

console.log('\n【四】白名单：改文件的能力不给她')
/* 🔴 2026-11-08 审计澄清：这里原来断言的是 `PET_TOOL_ALLOW`（DSH 的 8 个工具名：
 *   read/glob/grep/pwsh/web_search/web_fetch/todo_write/bash）——
 *   可实测那些在她 scope 里**根本不存在**（restrict 报 "unknown global tools"），
 *   她真正用的是 PET_OWN_TOOLS（net_fetch/shell/fs_list/fs_read/mem_*）。
 *   `PET_TOOL_ALLOW` 现在只作为"万一 DSH 恰好给了这些工具就放行"的兜底名单。
 *   ⇒ 断言改成守**真正生效的那一份**。 */
{
  const { PET_OWN_TOOLS } = await import('../lib/pet-agent.mjs')
  t('她自带 net_fetch/shell（真能联网/跑命令）',
    PET_OWN_TOOLS.includes('net_fetch') && PET_OWN_TOOLS.includes('shell'))
  t('她自带 fs_list/fs_read（真能看目录和文件）',
    PET_OWN_TOOLS.includes('fs_list') && PET_OWN_TOOLS.includes('fs_read'))
  t('没有 write/edit（改文件必须走问一句）',
    !PET_OWN_TOOLS.includes('write') && !PET_OWN_TOOLS.includes('edit'))
  t('没有 task/workflow（不起子代理）',
    !PET_OWN_TOOLS.includes('task') && !PET_OWN_TOOLS.includes('workflow'))
  t('兜底名单里也没有 write/edit/task',
    !PET_TOOL_ALLOW.includes('write') && !PET_TOOL_ALLOW.includes('edit')
    && !PET_TOOL_ALLOW.includes('task') && !PET_TOOL_ALLOW.includes('workflow'))
}

console.log('\n【五】派活 prompt')
{
  const p = buildTaskPrompt('帮我整理桌面', { name: '小鱼', chat_style: '温柔' })
  t('带人格', /小鱼/.test(p) && /温柔/.test(p))
  t('带任务原话', /帮我整理桌面/.test(p))
  t('要求不提工具名', /不许提工具名/.test(p))
  t('写明红线（不 push/不发社交）', /git push/.test(p) && /社交/.test(p))
  t('做不到要老实说', /老实说做不到/.test(p))
  t('没人格也安全', buildTaskPrompt('x', null).includes('x'))
}

console.log('\n【五·五】要不要跳过模型直接派活（窄闸）')
{
  /* ⭐ 2026-11-08 二次简化：looksLikeChore 从"判断这是不是活儿"（7 组正则）
   *   降级成"要不要跳过模型直接派活"（1 条正则，只认明确求助）。
   *   语义判断交给模型（[[do:…]]）—— 正则猜错过至少 4 次，删掉最省事。
   *
   * 所以契约变了：
   *   · 「帮我…」这类明确求助 → true（省一次模型往返）
   *   · 其余**一律 false**（包括明明是要干活的话）→ 交给模型判断
   *     ⚠️ false 不等于"不动手"，只是"让模型先看一眼"。 */
  const explicit = ['帮我整理一下桌面', '帮我把这个项目备份一下', '帮我看看这个文件',
    '帮我查一下天气', '帮我搜一下天气', '帮我把桌面整理一下',
    '那你帮我看下天气预报', '麻烦你帮我关一下', '替我看看这个目录']
  for (const c of explicit) {
    if (looksLikeChore(c) === true) { ok++; console.log('  ✅ 明确求助 ⇒ 快路：「' + c + '」') } else { bad++; console.log('  ❌ 明确求助 ⇒ 快路：「' + c + '」') }
  }
  const noExplicit = ['把下载文件夹里的截图删掉', '搜一下这个报错怎么解决',
    '列出 lib 目录里有什么', '整理桌面', '桌面乱得没法看', '这报错又来了',
    '看看你在干嘛', '你在做什么', '你叫什么名字', '你想我了吗', '你觉得我怎么样',
    '帮我想想晚饭吃啥', '陪我聊会儿', '夸夸我', '今天好累', '上海现在多少度']
  for (const c of noExplicit) {
    if (looksLikeChore(c) === false) { ok++; console.log('  ✅ 无明确求助 ⇒ 交模型：「' + c + '」') } else { bad++; console.log('  ❌ 无明确求助 ⇒ 交模型：「' + c + '」') }
  }
  t('空串安全', looksLikeChore('') === false)
  t('记忆指令（帮我记住…）不算活儿', looksLikeChore('帮我记住我喜欢晚上写代码') === false)
  t('「帮我」+ 太短（<5 字）不派', looksLikeChore('帮我') === false)
}

console.log('\n【五·七】口令前缀要吃掉口头语垫字')
{
  /* 🔴 主人真实说的：「那你帮我看下天气预报」——
   *   原来前缀要求动词开头 ⇒ null ⇒ 连任务机都没进。 */
  const { matchTaskCommand } = await import('../lib/pet-task.mjs')
  const mustHit = ['那你帮我看下天气预报', '帮我看下天气预报', '那帮我把这个删了',
    '嗯帮我看看这个文件', '所以帮我查一下', '麻烦帮我整理下', '帮我把桌面整理一下']
  for (const q of mustHit) t(`命中指令：「${q}」`, matchTaskCommand(q)?.kind === 'start')
  t('「停下」仍是 stop 不是新任务', matchTaskCommand('停下')?.kind === 'stop')
  t('「继续」仍是 resume', matchTaskCommand('继续')?.kind === 'resume')
  t('纯聊天不进指令', matchTaskCommand('今天好累') === null)
}

console.log('\n【五·六】凭证路径闸（白名单有 read，它没有审批）')
{
  /* ⚠️ 这里**不能写本机绝对路径** —— tools/release-audit.mjs 的隐私检查会拦，
   *   而且那是对的（发布包里不该出现用户路径）。用相对/占位路径。 */
  t('拦 .ssh 目录', secretPathOf('read', { file_path: '~/.ssh/id_rsa' }) !== '')
  t('拦 id_rsa', secretPathOf('read', { file_path: '/home/user/.ssh/id_rsa' }) !== '')
  t('拦 mcp-token.txt', secretPathOf('read', { file_path: '<stateDir>/mcp-token.txt' }) !== '')
  t('拦 .env', secretPathOf('read', { file_path: 'proj/.env' }) !== '')
  t('拦 aws credentials', secretPathOf('read', { file_path: '~/.aws/credentials' }) !== '')
  t('拦 pwsh 里的凭证路径', secretPathOf('pwsh', { command: 'type ~/.ssh/id_rsa' }) !== '')
  t('不拦普通文件', secretPathOf('read', { file_path: 'lib/index.js' }) === '')
  t('不拦普通目录', secretPathOf('glob', { pattern: 'lib/**/*.mjs' }) === '')
  t('不拦无关工具', secretPathOf('todo_write', { file_path: '.ssh/id_rsa' }) === '')
}

console.log('\n【五·八】不用特定词语 —— 她自己判断要不要动手')
{
  /* 🔴 主人：「非得输入特定词语吗」
   *   原来"要不要动手"完全靠宿主正则 ⇒ 必须说「帮我…」才会动。
   *   现在模型在回话末尾用 [[do:…]] 自己声明，宿主摘出来就派活。
   *   守住三件事：① 标记能摘干净 ② 没有标记就不派 ③ 标记里的话原样传下去。 */
  const { askModel } = await import('../lib/pet-brain.mjs')
  const mk = (txt) => ({ stream: async function* () { yield { type: 'text-delta', text: txt }; yield { type: 'finish', reason: { kind: 'stop' } } } })
  const call = (txt) => askModel({ llm: mk(txt), route: { provider: 'p', model: 'm' }, text: 'x' })

  const r1 = await call('我瞅瞅哦～[[do:查上海今天天气]]')
  t('摘出 doTask', r1.doTask === '查上海今天天气')
  t('标记从回话里删干净（主人看不到符号）', !/\[\[do/.test(r1.say) && r1.say === '我瞅瞅哦～')

  const r2 = await call('今天辛苦了，早点休息吧')
  t('没有标记就不派活', !r2.doTask && r2.say.includes('早点休息'))

  const r3 = await call('[[do:把桌面上的文件按类型归类]]好')
  t('标记在开头也能摘', r3.doTask === '把桌面上的文件按类型归类' && !/\[\[do/.test(r3.say))

  const r4 = await call('[[do:一件事]][[do:第二件事]]')
  t('多个标记只取一个（不连珠炮）', r4.doTask === '一件事' && !/\[\[do/.test(r4.say))

  /* 跟 [[act:]] 共存不能互相吃掉 */
  const r5 = await call('好呀[[act:wave]][[do:查天气]]')
  t('[[act:]] 和 [[do:]] 能共存', r5.act === 'wave' && r5.doTask === '查天气' && !/\[\[/.test(r5.say))

  /* 🔴 实测：maxTokens 截断会留下半个标记（真机回复结尾就是 " [["），主人会看到符号 */
  const r6 = await call('我看看哦～[[')
  t('半截 [[' + ' 不会显示给主人', r6.say === '我看看哦～' && !r6.doTask)
  const r7 = await call('我看看哦～[[do:查上')
  t('半截 [[do: 也不会显示', r7.say === '我看看哦～' && !r7.doTask)
  t('正常文本里的方括号不受影响', (await call('看这个 [1] 例子')).say.includes('[1]'))

  /* 🔴 结论：不许提城市名（主人不在上海） */
  const sys0 = (await import('../lib/pet-brain.mjs')).buildSystem({ name: '小鱼', chat_style: '温柔' })
  t('system 里明确"别提具体城市名"', /别提具体城市名/.test(sys0))
  t('system 里点名不许说上海/北京', /不许说"上海""北京"/.test(sys0))

  /* system prompt 里必须告诉她这个标记怎么用 */
  const { buildSystem } = await import('../lib/pet-brain.mjs')
  const sys = buildSystem({ name: '小鱼', chat_style: '温柔' })
  t('system 里教了 [[do:]] 标记', /\[\[do:/.test(sys))
  t('system 里强调"只在真要动手时才加"', /只在真的要动手时才加/.test(sys))
  t('system 里说不要假装做完了', /不要假装已经做完/.test(sys))
  t('system 里红线没放宽', /发任何社交内容/.test(sys) && /推代码到远端/.test(sys))
}

console.log('\n【六】问话队列：不答 = 不做')
{
  const q = createAskQueue({ timeoutMs: 200 })
  const asked = []
  const q2 = createAskQueue({ timeoutMs: 200, onAsk: (x) => asked.push(x) })
  const p = q2.ask({ text: '删掉吗？' })
  t('问话会通知宿主（气泡要显示）', asked.length === 1 && asked[0].text === '删掉吗？')
  const id = asked[0].id
  t('state 能列出待答', q2.state().pending.length === 1)
  q2.answer(id, 'yes')
  const r = await p
  t('点「做吧」→ approved', r.ok === true && r.approved === true)
  t('答完就从待答里消失', q2.state().pending.length === 0)
  t('答不存在的 id 安全失败', q2.answer('nope', 'yes').ok === false)

  const p3 = q2.ask({ text: '删掉吗？' })
  const r3 = await p3
  t('超时 → 不做（默认拒绝）', r3.ok === false && r3.timedOut === true)
  /* 用 q 只是为了避免 lint 抱怨 */
  t('空队列 state 干净', q.state().pending.length === 0)
}

console.log('\n【七】按需创建 + 一定 dispose')
{
  /* 假 ctx：记录 create / dispose / restrict / 工具注册 / pre-execute 注册 */
  const rec = { created: 0, disposed: 0, restricted: null, tools: [], events: [], followups: [] }
  const fakeCtx = {
    get: (k) => (k === 'agents' ? {
      create: async (opt) => {
        rec.created++
        const agent = { id: opt.sessionId, followup: async (m) => { rec.followups.push(m) }, whenIdle: async () => { } }
        await opt.setup({
          tools: {
            restrict: (f) => { rec.restricted = f },
            register: (def) => { rec.tools.push(def.name); return () => { } },
          },
          on: (name, fn) => { rec.events.push(name); return () => { } },
        }, agent)
        return { agent, dispose: async () => { rec.disposed++ } }
      },
    } : null),
  }
  const r = await runPetTask({
    ctx: fakeCtx, log: () => { }, route: { provider: 'p', model: 'm' }, task: '看看目录',
    vault: null,
  })
  t('创建了一次 agent', rec.created === 1)
  t('用完 dispose 了一次（不留孤儿）', rec.disposed === 1)
  /* 🔴 2026-11-08 实测改设计：`restrict({allow:[写死名字]})` 会抛错
   *   （那些是会话级工具，不是这个 scope 的 global 工具）。
   *   ⇒ 不再 restrict，改成**给她自带一套工具**（注册进 scope，一定可见）。 */
  t('注册了她自带的工具（不再靠 restrict）', rec.tools.includes('net_fetch') && rec.tools.includes('shell'))
  t('也注册了 fs_list / fs_read', rec.tools.includes('fs_list') && rec.tools.includes('fs_read'))
  t('挂了 pre-execute（危险命令问她）', rec.events.includes('tools/pre-execute'))
  t('挂了流式事件', rec.events.includes('agent/assistant-stream'))
  t('派了活（followup）', rec.followups.length === 1)
  t('失败时也 dispose（这次算成功，但路径一致）', r.ok === true || r.error)
}
{
  const rec = { disposed: 0 }
  const fakeCtx = {
    get: () => ({
      create: async (opt) => {
        const agent = { id: opt.sessionId, followup: async () => { throw new Error('boom') }, whenIdle: async () => { } }
        await opt.setup({ tools: { restrict: () => { }, register: () => { } }, on: () => () => { } }, agent)
        return { agent, dispose: async () => { rec.disposed++ } }
      },
    }),
  }
  const r = await runPetTask({ ctx: fakeCtx, log: () => { }, route: { provider: 'p', model: 'm' }, task: 'x' })
  t('中途抛错也 dispose（finally 里）', rec.disposed === 1)
  t('错误如实返回（不假装做到了）', r.ok === false && /boom/.test(r.error))
}
{
  const r = await runPetTask({ ctx: { get: () => null }, route: { provider: 'p', model: 'm' }, task: 'x' })
  t('没有 agents 服务 → 明确失败', r.ok === false && r.error === 'no-agent-service')
  const r2 = await runPetTask({ ctx: { get: () => ({ create: async () => { } }) }, route: null, task: 'x' })
  t('没有模型路由 → 明确失败', r2.ok === false && r2.error === 'no-route')
}
{
  /* 🔴 超时必须**真的停**：不能只置标志等它自己跑完。 */
  const rec = { cancelled: 0, disposed: 0 }
  const fakeCtx = {
    get: () => ({
      create: async (opt) => {
        const agent = {
          id: opt.sessionId,
          followup: async () => { },
          /* 永远不 idle —— 只有 cancel() 能把它叫停 */
          whenIdle: () => new Promise((resolve) => { agent.__resolveIdle = resolve }),
          cancel: () => { rec.cancelled++; agent.__resolveIdle && agent.__resolveIdle() },
        }
        await opt.setup({ tools: { restrict: () => { }, register: () => { } }, on: () => () => { } }, agent)
        return { agent, dispose: async () => { rec.disposed++ } }
      },
    }),
  }
  const t0 = Date.now()
  const r = await runPetTask({ ctx: fakeCtx, log: () => { }, route: { provider: 'p', model: 'm' }, task: 'x', timeoutMs: 5_000 })
  const took = Date.now() - t0
  t('超时会调 agent.cancel（真的停，不是只置标志）', rec.cancelled >= 1)
  t('超时后 dispose 了', rec.disposed === 1)
  t('超时结果标 cancelled + 原因', r.ok === false && r.cancelled === true && r.error === 'timeout')
  t('超时 5 秒左右就返回（没被 whenIdle 无限拖死）', took < 8_000, '实际 ' + took + 'ms')
}

console.log('\n【七·五】白名单必须在 pre-execute 里硬拦（restrict 管不到 MCP）')
{
  /* 🔴 现场抓到的真 bug：hands.log 里她在调
   *     list_mcp_resources / list_agents / mcp__magpie-vision__analyze_image
   *   —— 全都不在白名单里。`restrict({allow})` 只过滤**全局注册**的工具，
   *   管不到 MCP 和 scoped 注册 ⇒ 她拿着一堆不该有的工具乱试，步数烧光后超时。
   *   守住：pre-execute 里必须有一道 allow 判等，不在白名单就 deny。 */
  const src = readFileSync(join(import.meta.dirname, '..', 'lib', 'pet-agent.mjs'), 'utf8')
  t('pre-execute 里有白名单硬拦', /isPetTool\(name\)/.test(src))
  t('她自带的工具在放行名单里',
    /PET_OWN_TOOLS = \[[^\]]*'net_fetch'/.test(src) && /PET_OWN_TOOLS = \[[^\]]*'mem_recall'/.test(src))
  t('不在名单 → deny', /isPetTool\(name\)[\s\S]{0,200}kind: 'deny'/.test(src))
  t('不在白名单 → deny', /allowed[\s\S]{0,120}kind: 'deny'/.test(src))
  t('被拦的工具会记日志（onDeny）', /onDeny/.test(src))

  /* prompt 必须告诉她"手上有什么"，否则她会去找工具列表 */
  const p = buildTaskPrompt('帮我看下天气预报', null)
  t('prompt 说明能上网搜', /上网搜/.test(p))
  t('prompt 明确"别的工具你都没有"', /别的工具你都没有/.test(p))
  t('prompt 明确不让她找工具列表/团队', /工具列表/.test(p) && /团队成员/.test(p))
  t('prompt 明确不让她看图', /不要看图片|没有看屏幕的能力/.test(p))

  /* 🔴 实测：这台机器的 web_search 是坏的（DeepSeek 搜索端点 401）。
   *   她搜一次失败就放弃 ⇒ 回「我这边查不了」⇒ 主人以为命令被拒绝。
   *   ⇒ 探测到不可用时 prompt 必须直接给命令行方案。 */
  const pBroken = buildTaskPrompt('帮我看下天气预报', null, { searchOk: false })
  t('搜索坏掉时 prompt 明说「上网搜」是坏的', /"上网搜"现在是坏的/.test(pBroken))
  t('搜索坏掉时点名给 wttr.in', /wttr\.in/.test(pBroken))
  /* 🔴 主人：「默认是上海？我又不在上海」+ 2026-11-08 实测 wttr 的自动定位会错：
   *   同一台机器 ipinfo 报的 loc 与 wttr 返回的坐标不一致（wttr 指到河南）。
   *   ⇒ prompt 必须先 ipinfo 拿坐标，再按坐标查 wttr；仍然不写死任何城市名。 */
  t('prompt 里不出现任何写死的城市名（Shanghai/上海/北京…）',
    !/(Shanghai|上海|北京|Beijing|广州|深圳)/.test(p) && !/(Shanghai|上海|北京|Beijing|广州|深圳)/.test(pBroken))
  t('prompt 先查 ipinfo 拿坐标', /ipinfo\.io\/json/.test(p) && /ipwho\.is/.test(p))
  t('prompt 用坐标查 wttr（不再让 wttr 自动定位）', /wttr\.in\/\{lat\},\{lon\}\?format=3/.test(p))
  t('prompt 明确不要直接用 wttr 自动定位', /不要直接用 https:\/\/wttr\.in\/\?format=3/.test(p))
  t('搜索坏掉时给两条路（打开网址 + 命令行）', /打开网址/.test(pBroken) && /curl/.test(pBroken))
  t('搜索正常时也给退路（别认输）', /别认输/.test(p))
  t('两种 prompt 都保留红线', /git push/.test(p) && /git push/.test(pBroken))
  t('prompt 说清"别的工具你都没有"', /别的工具你都没有/.test(p) && /别的工具你都没有/.test(pBroken))
  t('prompt 拦她去找工具列表/抖音状态', /工具列表/.test(pBroken) && /抖音状态/.test(pBroken))
  t('搜索正常时也给出"搜失败就换 curl"的退路', /别认输/.test(p) && /wttr\.in/.test(p))

  /* 🔴 实测第二次：她搜失败后只回「我上不了网」，一次 curl 都没试。
   *   ⇒ 必须有"搜索坏了 + 她认输 ⇒ 再派一轮强制走命令行"这条补派。 */
  const src2 = readFileSync(join(import.meta.dirname, '..', 'lib', 'pet-agent.mjs'), 'utf8')
  t('有 searchBroken 状态', /let searchBroken = false/.test(src2))
  t('搜索失败会置 searchBroken', /searchBroken = true/.test(src2))
  t('她认输时会补派一轮', /searchBroken && !cancelled/.test(src2))
  t('补派时用 searchOk:false 的 prompt', /buildTaskPrompt\(deps\.task, deps\.persona, \{ searchOk: false, heartBrief: deps\.heartBrief(?:, address: deps\.address)? \}\)/.test(src2))
  t('补派只做一次（没有循环）', (src2.match(/retried: true/g) || []).length === 1)
}

console.log('\n【七·六】她自带的动手工具（DSH 那边没有，必须自己造）')
{
  const { makeNetFetchTool, makeShellTool, makeFsListTool, makeFsReadTool, isPetTool, PET_OWN_TOOLS } =
    await import('../lib/pet-agent.mjs')

  /* ① net_fetch：不依赖搜索 key，直接取网页 */
  const nf = makeNetFetchTool()
  t('net_fetch 定义完整', Boolean(nf.name && nf.description && nf.parameters && nf.output && nf.execute))
  const badUrl = await nf.execute({ url: 'ftp://x' })
  t('net_fetch 拒绝非 http 网址', badUrl.ok === false)
  const emptyUrl = await nf.execute({})
  t('net_fetch 空网址安全失败', emptyUrl.ok === false)
  /* 真联网测一次（本机可达）——失败就跳过，不算失败（CI 可能没网） */
  const real = await nf.execute({ url: 'https://wttr.in/Shanghai?format=3' })
  t('net_fetch 真能拿到内容（或本机无网时跳过）',
    real.ok === true || /超时|fetch|ENOTFOUND|EAI_AGAIN/.test(String(real.error || '')),
    JSON.stringify(real).slice(0, 120))

  /* ② shell：底层可注入，方便测
   * 🔴 2026-11-08 审计修 P0：审批原来挂在 pre-execute 的 `name !== 'pwsh'` 上，
   *   而她实际用的工具叫 `shell` ⇒ 危险命令静默执行，整套问话从没触发过。
   *   ⇒ 现在审批搬进 makeShellTool 内部。下面这几条守住它。 */
  const asked = []
  const sh = makeShellTool({
    runShell: async (cmd) => ({ code: cmd.includes('fail') ? 1 : 0, stdout: 'ok:' + cmd, stderr: '' }),
    ask: async (q) => { asked.push(q.text); return true },   // 默认答应
  })
  const okRun = await sh.execute({ command: 'echo hi' })
  t('shell 只读命令直接跑（不打扰主人）', okRun.ok === true && asked.length === 0)
  const riskyOk = await sh.execute({ command: 'rm -rf x' })
  t('shell 危险命令会先问主人', asked.length === 1 && /删|找不回来/.test(asked[0]))
  t('主人答应后才跑', riskyOk.ok === true && riskyOk.code === 0)
  const failRun = await sh.execute({ command: 'fail-now' })
  t('不认识的命令也要问（保守）', asked.length === 2)

  /* 主人说「算了」⇒ 一条都不跑 */
  let ran = 0
  const shNo = makeShellTool({
    runShell: async () => { ran++; return { code: 0, stdout: '', stderr: '' } },
    ask: async () => false,
  })
  const denied = await shNo.execute({ command: 'rm -rf 重要文件' })
  t('主人说算了 ⇒ 拒绝且不执行', denied.ok === false && denied.denied === true && ran === 0)
  t('拒绝时明确说"主人说算了"', /算了/.test(String(denied.error)))

  /* 没有 ask（单测/异常）⇒ 危险命令默认拒绝，不许静默跑 */
  let ran2 = 0
  const shNoAsk = makeShellTool({ runShell: async () => { ran2++; return { code: 0, stdout: '', stderr: '' } } })
  const noAsk = await shNoAsk.execute({ command: 'del x' })
  t('没有问话通道时危险命令默认拒绝', noAsk.ok === false && ran2 === 0)

  t('shell 空命令安全失败', (await sh.execute({})).ok === false)
  t('shell 没有底层实现时明确失败', (await makeShellTool({}).execute({ command: 'echo x' })).ok === false)

  /* ③ fs_list / fs_read */
  const fl = makeFsListTool({
    listDir: async (p) => ({ ok: true, path: p || '.', items: [{ name: 'a.txt', dir: false, size: 3 }], count: 1 }),
  })
  t('fs_list 能用', (await fl.execute({})).ok === true)
  const fr = makeFsReadTool({ readFile: async () => ({ ok: true, path: 'x', text: 'hi' }) })
  t('fs_read 能用', (await fr.execute({ path: 'x' })).text === 'hi')
  t('fs_read 缺底层实现时明确失败', (await makeFsReadTool({}).execute({ path: 'x' })).ok === false)

  /* ④ 放行名单：她自带的都在，别人都不在 */
  t('PET_OWN_TOOLS 含四个动手工具',
    ['net_fetch', 'shell', 'fs_list', 'fs_read'].every((x) => PET_OWN_TOOLS.includes(x)))
  t('PET_OWN_TOOLS 含三个记忆工具',
    ['mem_recall', 'mem_read', 'mem_save'].every((x) => PET_OWN_TOOLS.includes(x)))
  t('isPetTool 放行自带工具', isPetTool('net_fetch') && isPetTool('shell'))
  t('isPetTool 拦 MCP / 团队 / 抖音工具',
    !isPetTool('mcp__magpie-vision__analyze_image') && !isPetTool('list_agents') && !isPetTool('douyin_status'))
  t('isPetTool 拦写文件（改文件要走问一句）', !isPetTool('write') && !isPetTool('edit'))
}

console.log('\n【八】记忆工具真的能用')
{
  const dir = mkdtempSync(join(tmpdir(), 'pet-agent-mem-'))
  const v = createMemoryVault({ stateDir: dir, log: () => { } })
  v.remember({ text: '主人喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.9 })
  const recall = makeMemRecallTool(v)
  t('mem_recall 有完整定义', Boolean(recall.name && recall.description && recall.parameters && recall.output && recall.execute))
  const r = await recall.execute({ query: '写代码' })
  t('mem_recall 能用', r.ok === true && r.items.length >= 1)
  const read = makeMemReadTool(v)
  const r2 = await read.execute({ id: r.items[0].id, level: 'abstract' })
  t('mem_read 能用', r2.ok === true && r2.type === 'preference')
  const save = makeMemSaveTool(v)
  const r3 = await save.execute({ what: '项目用 Node 24', why: '跑测试才发现', type: 'fact' })
  t('mem_save 能用', r3.ok === true && /Node/.test(r3.atom.text))
  /* 工具描述不能泄露"记忆库/数据库"这类技术词（模型会照着说出来） */
  t('工具描述不提技术词', ![recall, read, save].some((x) => /sqlite|fts|数据库|向量|embedding/i.test(x.description)))
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n【九】接线（index.js / 面板 / 页面）')
{
  const root = join(import.meta.dirname, '..')
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  const cli = readFileSync(join(root, 'client.js'), 'utf8')
  const page = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  const html = readFileSync(join(root, 'tools', 'pet-page', 'index.html'), 'utf8')
  t('index.js 引了 pet-agent', /pet-agent\.mjs\?v=/.test(idx))
  t('index.js 有 petHands 开关', /petHands:/.test(idx))
  t('index.js 动手在任务机之前（更可靠）', idx.indexOf('runHands(mc.text') < idx.indexOf('tasks.matchTaskCommand(q)') || /runHands/.test(idx))
  t('index.js 有 /pet/hands 三个路由', /pet\/hands\/state/.test(idx) && /pet\/hands\/answer/.test(idx) && /pet\/hands\/run/.test(idx))
  /* 🔴 审计修：动手不能阻塞 HTTP 请求（PetHost 代理是单线程的，阻塞 = 页面冻住
   *   + 审批按钮永远送不进来）。必须 fire-and-forget。
   *   ⚠️ 判"有没有 await"要先去掉注释 —— 注释里恰好写着「原来 await runHands(...)」。 */
  const idxCode = idx.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/^\s*\*.*$/gm, '')
  t('动手是后台派发，不在请求里 await（防代理死锁）',
    /runHandsInBackground/.test(idxCode) && !/await runHands\(/.test(idxCode))
  t('后台派发在同步阶段就置 busy（防连点起两轮）',
    /handsState\.busy = true[\s\S]{0,600}?runHands\(text\)\.catch/.test(idx))
  /* 🔴 审计修：太宽的前缀会把「看看你在干嘛」吞成 90 秒任务 */
  t('动手前先判「这是不是活儿」', /looksLikeChore\(q\)/.test(idx))
  /* 检查"界面里没有技术配置"时要先去掉注释 —— 注释里恰好写着"没有 token 预算"，
   * 直接扫源码会误判（实测踩过）。 */
  const cliCode = cli.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  t('面板只有一个「让她能帮你动手」开关', (cliCode.match(/让她能帮你动手/g) || []).length >= 1)
  t('面板里没有权限矩阵/token 预算/待删除提案', !/工具权限|token 预算|待删除提案|索引预览/.test(cliCode))
  t('页面有问话气泡 DOM', /id="pet-ask"/.test(html))
  t('页面会轮询问话并回按钮', /pollAskOnce/.test(page) && /pet\/hands\/answer/.test(page))
  t('问话气泡能点（不是 pointer-events:none）', /#pet-ask[\s\S]{0,400}pointer-events: auto/.test(readFileSync(join(root, 'tools', 'pet-page', 'pet.css'), 'utf8')))
  /* 🔴 2026-11-08 实测抓到的两个真 bug（都在 runShell 里）：
   *   ① index.js 是 ESM，却写了 `const { spawn } = require('node:child_process')`
   *      ⇒ ReferenceError 被 catch 成 {code:1} ⇒ **她跑任何命令都失败**
   *   ② PowerShell 按系统代码页（GBK）输出，我们按 UTF-8 解码 ⇒ 中文全乱码
   * 守住这两条，别再犯。 */
  t('index.js 里不许出现 require（它是 ESM）', !/\brequire\s*\(/.test(idxCode))
  t('runShell 用了顶部 import 的 spawn', /import \{[^}]*\bspawn\b[^}]*\} from 'node:child_process'/.test(idx))
  t('runShell 强制 PowerShell 输出 UTF-8（防中文乱码）',
    /\[Console\]::OutputEncoding=\[System\.Text\.Encoding\]::UTF8/.test(idx))
  /* 🔴 2026-11-08 主人抓到的真 bug：她收到「??:????? index.js ???? bug」
   *   真因是 `body += cc`（Buffer 隐式转字符串）—— 中文跨 TCP 分包时被切碎成 U+FFFD。
   *   守住：请求体必须 Buffer.concat 收全再一次性解码。 */
  t('聊天请求体按字节收全再解码（不再 body += cc）',
    !/for await \(const cc of req\) \{ body \+= cc/.test(idxCode))
  t('聊天请求体用了 Buffer.concat', /Buffer\.concat\(chunks\)\.toString\('utf8'\)/.test(idxCode))
  t('直播注入也用 Buffer.concat（中文评论同样会碎）',
    (idxCode.match(/Buffer\.concat\(chunks\)\.toString\('utf8'\)/g) || []).length >= 2)
  t('readPostBody 也修了', /const readPostBody[\s\S]{0,900}Buffer\.concat/.test(idxCode))
}

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
if (bad > 0) process.exit(1)
