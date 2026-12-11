/**
 * tools/pet-reading-test.mjs —— 页面文字 / 小说阅读链路（离线）
 * ============================================================================
 * 主人 2026-11-05：
 *   「看视频/看网页像读不懂文字」「如果我在看小说的话你怎么解决？」
 *
 * 这个测试守四件事：
 *   ① pet-read-text.ps1 的 JSON 协议能解析，失败不编
 *   ② 小说/阅读页能被识别成 reading（而不是笼统的 web）
 *   ③ perceiver 在 reading 场景先读当前页文字，再带着文字问 vision
 *   ④ 读不到文字时不编；state 暴露 activity / textSource
 *
 * 全部离线：假读屏进程 + 假 vision，不碰真屏幕、不调真模型。
 *
 * 用法：node tools/pet-reading-test.mjs
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

const R = await import(pathToFileURL(join(root, 'lib', 'pet-read-text.mjs')).href)
const P = await import(pathToFileURL(join(root, 'lib', 'pet-perceive.mjs')).href)
const S = await import(pathToFileURL(join(root, 'lib', 'scene.mjs')).href)

console.log('页面文字 / 小说阅读（离线）\n')

/* 1. 读屏脚本输出协议 */
console.log('1. 读屏结果协议')
{
  const j = R.parseReadOutput('噪声\n{"ok":true,"text":"第一页","source":"uia"}\n')
  eq([j.ok, j.text], [true, '第一页'], '从多行输出里取最后一条 JSON')
  eq(R.parseReadOutput('没 JSON'), null, '没有 JSON ⇒ null（不编）')
  const n = R.normalizeReadResult({ ok: true, text: '第一章\r\n少年走进雨里', source: 'ocr', chars: 16 })
  eq([n.ok, n.source, n.text], [true, 'ocr', '第一章\n少年走进雨里'], '换行归一、来源带回')
  const badJ = R.normalizeReadResult({ ok: false, reason: 'uia-empty;ocr-empty' })
  eq([badJ.ok, badJ.reason], [false, 'uia-empty;ocr-empty'], '失败结果如实带回原因')
}

/* 2. 读屏器真的调用 ps1，并把 JSON 规整回来 */
console.log('\n2. 读屏器调用')
{
  const seen = {}
  const reader = R.createTextReader({
    pluginDir: root,
    log: () => {},
    spawnImpl: (cmd, args) => {
      seen.cmd = cmd
      seen.args = args
      const em = new EventEmitter()
      em.stdout = new EventEmitter()
      em.stderr = new EventEmitter()
      setTimeout(() => {
        em.stdout.emit('data', JSON.stringify({
          ok: true, proc: 'msedge', title: '第 12 章 - 起点中文网',
          source: 'uia', text: '第一章 风起。少年推门走进雨里。', chars: 16, truncated: false, reason: '',
        }) + '\n')
        em.emit('close', 0)
      }, 0)
      return em
    },
  })
  const r = await reader.readText({ proc: 'msedge', maxChars: 3000 })
  eq([r.ok, r.source, r.proc], [true, 'uia', 'msedge'], '读屏器返回结构化文字')
  eq(r.text, '第一章 风起。少年推门走进雨里。', '文字原样带回')
  if (Array.isArray(seen.args) && seen.args.some((a) => String(a).endsWith('pet-read-text.ps1'))) ok('真的调用 tools/pet-read-text.ps1')
  else bad('没有调用读屏脚本：' + JSON.stringify(seen.args))
  if (seen.args.includes('-MaxChars') && seen.args.includes('3000')) ok('MaxChars 参数传到了脚本')
  else bad('MaxChars 没有传到脚本')
  if (seen.args.includes('-Proc') && seen.args.includes('msedge')) ok('指定进程能透传（多浏览器窗口时不认错）')
  else bad('进程参数没有透传')
}

/* 3. 小说场景识别 */
console.log('\n3. 小说/阅读场景')
{
  const r = S.createSceneResolver({})
  const q = r.resolve({ proc: 'msedge', title: '第12章 风起 - 起点中文网' })
  eq([q.kind, q.appId], ['reading', 'reading.qidian'], '起点标题 ⇒ reading.reading.qidian')
  eq(q.activity, '在看起点小说', '场景自带“主人在看小说”提示')
  const q2 = r.resolve({ proc: 'msedge', title: '随便一页', url: 'https://www.qidian.com/chapter/123' })
  eq([q2.kind, q2.appId, q2.from], ['reading', 'reading.qidian', 'url'], '标题不带站名时地址栏兜底 reading')
  const jj = r.resolve({ proc: 'chrome', title: '某某小说 - 晋江文学城' })
  eq(jj.kind, 'reading', '晋江小说 ⇒ reading')
  const doc = r.resolve({ proc: 'WINWORD.EXE', title: '合同.docx - Word' })
  eq(doc.kind, 'doc', '普通 Word 文档仍是 doc（不抢阅读场景）')
}

/* 4. perceiver：reading 先读文字，再把文字交给 vision */
console.log('\n4. 阅读链路')
{
  const TMP = mkdtempSync(join(tmpdir(), 'deskpet-reading-'))
  mkdirSync(join(TMP, 'tools'), { recursive: true })
  writeFileSync(join(TMP, 'tools', 'pet-screen-capture.ps1'), '# 占位\n', 'utf8')
  const calls = { read: [], look: [] }
  const em = new EventEmitter()
  em.stdout = new EventEmitter(); em.stderr = new EventEmitter()
  setTimeout(() => {
    em.stdout.emit('data', JSON.stringify({
      fg: { title: '第12章 风起 - 起点中文网', proc: 'msedge' },
      tops: [], metrics: { luma: 120, delta: 1, darkRatio: 0.1 },
    }) + '\n')
    em.emit('close', 0)
  }, 0)
  const vision = {
    async look(o) {
      calls.look.push(o)
      return {
        ok: true, summary: '少年在雨里推开一扇门', activity: '主人在看小说，看到第 12 章',
        confidence: 0.82, say: '雨下得好大呀', worth: 0.8,
        textSource: 'uia', textChars: 16, at: Date.now(),
      }
    },
  }
  const p = P.createPerceiver({
    log: () => {}, pluginDir: TMP, stateDir: TMP,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*', petLookGapSec: 120, petLookDelta: 25 }),
    vision,
    readText: async (o) => {
      calls.read.push(o)
      return { ok: true, text: '第一章 风起。少年推门走进雨里。', source: 'uia', chars: 16 }
    },
    memory: null,
    summarize: null,
    spawnImpl: () => em,
    now: () => Date.now(),
  })
  const r = await p.tick()
  eq([r.looked, r.why], [true, 'first-scene'], '阅读场景第一次 ⇒ 看')
  eq(calls.read.length, 1, '先调用了一次读屏')
  eq(calls.look.length, 1, '再调用了一次视觉')
  eq([calls.look[0].reading, calls.look[0].textSource], [true, 'uia'], 'vision 收到 reading + 文字来源')
  if (String(calls.look[0].text).includes('少年推门走进雨里')) ok('vision 收到了当前页文字')
  else bad('vision 没收到当前页文字')
  const st = p.state()
  eq([st.last.activity, st.last.textSource], ['主人在看小说，看到第 12 章', 'uia'], 'perceiver.state 暴露 activity/textSource')
  rmSync(TMP, { recursive: true, force: true })
}

/* 5. 接线 */
console.log('\n5. 接线')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  if (/createTextReader\(/.test(idx)) ok('index.js 创建了 textReader')
  else bad('index.js 没接 textReader')
  if (/readText:\s*\(opt\)\s*=>\s*textReader\.readText\(opt\)/.test(idx)) ok('perceiver 注入了 readText')
  else bad('perceiver 没注入 readText')
  if (/\/pet\/read\/text/.test(idx) && /\/pet\/read\/state/.test(idx)) ok('有手工验证接口（read/text + read/state）')
  else bad('没有读文字验证接口')
  if (existsSync(join(root, 'tools', 'pet-read-text.ps1'))) {
    ok('tools/pet-read-text.ps1 存在且能被找到')
  } else bad('tools/pet-read-text.ps1 不见了')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— 页面文字/小说阅读链路没接好。')
  process.exit(1)
}
console.log('页面文字 / 小说阅读（离线）全过 ✅')
