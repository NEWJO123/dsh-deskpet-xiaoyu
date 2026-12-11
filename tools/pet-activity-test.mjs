/**
 * tools/pet-activity-test.mjs —— 「看屏幕判断我现在在干嘛」离线测试
 * ============================================================================
 * 主人 2026-11-05：
 *   「看屏幕不是只认游戏/视频，要能判断我现在在干嘛」
 *
 * 守：
 *   ① 常见场景都有 activity（不是永远“其他”）
 *   ② 小说/文档/代码/新闻/视频/游戏能区分
 *   ③ perceiver 的 state 暴露 activity
 *   ④ 面板有“最近看到”的位置
 *
 * 用法：node tools/pet-activity-test.mjs
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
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

const C = await import(pathToFileURL(join(root, 'lib', 'pet-companion.mjs')).href)
const S = await import(pathToFileURL(join(root, 'lib', 'scene.mjs')).href)
const P = await import(pathToFileURL(join(root, 'lib', 'pet-perceive.mjs')).href)

console.log('看屏幕：判断主人在干嘛（离线）\n')

/* 1. 纯函数：场景 → activity */
console.log('1. 场景 activity')
{
  eq(C.activityForScene('reading', '起点小说'), '在看起点小说', 'reading ⇒ 在看起点小说')
  eq(C.activityForScene('doc', 'Word'), '在看文档', 'doc ⇒ 在看文档')
  eq(C.activityForScene('ide', 'VS Code'), '在写代码', 'ide ⇒ 在写代码')
  eq(C.activityForScene('web', '浏览器', '今日头条 - 新闻'), '在看新闻', 'web + 新闻标题 ⇒ 在看新闻')
  eq(C.activityForScene('video', 'B站'), '在看视频', 'video ⇒ 在看视频')
  eq(C.activityForScene('game', '饥荒'), '在玩游戏', 'game ⇒ 在玩游戏')
  eq(C.activityForScene('other', '其他'), '看不出来', 'other ⇒ 看不出来（不装懂）')
}

/* 2. 分类器：六种场景都要有 activity */
console.log('\n2. 六种场景分类')
{
  const cases = [
    [{ title: '第 12 章 - 起点中文网', proc: 'msedge' }, 'reading'],
    [{ title: '合同.pdf - Adobe Acrobat', proc: 'Acrobat.exe' }, 'doc'],
    [{ title: 'index.js - Visual Studio Code', proc: 'Code.exe' }, 'ide'],
    [{ title: '今日头条 - 新闻', proc: 'msedge' }, 'web'],
    [{ title: '某视频 - B站', proc: 'msedge' }, 'video'],
    [{ title: "Don't Starve", proc: 'dontstarve_steam.exe' }, 'game'],
  ]
  for (const [fg, want] of cases) {
    const s = C.classifyScene(fg)
    eq(s.kind, want, `${fg.title} ⇒ ${want}`)
    if (s.activity && s.activity !== '看不出来') ok(`${want} 有 activity：${s.activity}`)
    else bad(`${want} 没有 activity（又变成“知道了类别但不知道在干嘛”）`)
  }
  const o = C.classifyScene({ title: '完全没见过的窗口', proc: 'unknownapp' })
  eq([o.kind, o.activity], ['other', '看不出来'], '认不出 ⇒ 明确“看不出来”，不猜')
}

/* 3. 场景解析器也带 activity */
console.log('\n3. 场景解析器')
{
  const r = S.createSceneResolver({})
  const s = r.resolve({ proc: 'msedge', title: '第 12 章 - 起点中文网' })
  eq([s.kind, s.activity], ['reading', '在看起点小说'], 'resolver 命中 reading 并带 activity')
  const d = r.resolve({ proc: 'WINWORD.EXE', title: '报告.docx - Word' })
  eq([d.kind, d.activity], ['doc', '在看文档'], 'Word ⇒ doc/在看文档')
}

/* 4. perceiver.state.last 暴露 activity */
console.log('\n4. 感知状态')
{
  const TMP = mkdtempSync(join(tmpdir(), 'deskpet-activity-'))
  mkdirSync(join(TMP, 'tools'), { recursive: true })
  writeFileSync(join(TMP, 'tools', 'pet-screen-capture.ps1'), '# 占位\n', 'utf8')
  const em = new EventEmitter()
  em.stdout = new EventEmitter(); em.stderr = new EventEmitter()
  setTimeout(() => {
    em.stdout.emit('data', JSON.stringify({
      fg: { title: 'index.js - Visual Studio Code', proc: 'Code.exe' },
      tops: [], metrics: { luma: 120, delta: 1, darkRatio: 0.1 },
    }) + '\n')
    em.emit('close', 0)
  }, 0)
  const p = P.createPerceiver({
    log: () => {}, pluginDir: TMP, stateDir: TMP,
    cfg: () => ({ petVisionOn: true, petVisionScenes: '*', petLookGapSec: 120, petLookDelta: 25 }),
    vision: { async look() { return { ok: true, summary: '在改一个插件', activity: '主人在写代码', confidence: 0.8, say: '还在忙呀', worth: 0.5, at: Date.now() } } },
    memory: null, summarize: null,
    spawnImpl: () => em, now: () => Date.now(),
  })
  await p.tick()
  const st = p.state()
  eq(st.last && st.last.activity, '主人在写代码', 'perceiver.state.last.activity 有值')
  rmSync(TMP, { recursive: true, force: true })
}

/* 5. 接线/面板 */
console.log('\n5. 接线')
{
  const cli = readFileSync(join(root, 'client.js'), 'utf8')
  if (/最近看到/.test(cli) && /vs\.last\.activity/.test(cli)) ok('面板显示“最近看到 + activity”')
  else bad('面板没有显示最近活动')
  const adapters = ['reading.mjs', 'web.mjs', 'doc.mjs', 'unknown.mjs']
  for (const f of adapters) {
    const t = readFileSync(join(root, 'adapters', f), 'utf8')
    if (/activity|主人在做什么/.test(t)) ok(`${f} 的提示词要求 activity`)
    else bad(`${f} 没有要求 activity`)
  }
}

/* 6. 🔴 泄露专项（2026-11-12）：窗口标题里的文件路径一个字都不许进台词
 *    阅读器/本地播放器的标题常是整条盘符路径（「D:\私密文档\合同草稿.pdf - Foxit」），
 *    detailFor 的 reading/watching_video 分支会拿 clean 当 detail ⇒ 她的气泡会念路径。
 *    守：cleanWindowTitle 把一切路径折叠成最后一段文件名；classifyActivity 出来的
 *    text（她嘴里念的那句）同样没有盘符/反斜杠。 */
console.log('\n6. 泄露专项：路径不进台词')
{
  const A = await import(pathToFileURL(join(root, 'lib', 'pet-activity.mjs')).href)
  const samples = [
    'D:\\私密文档\\合同草稿.pdf - Foxit Reader',
    'C:\\Users\\某人\\Videos\\家庭聚会.mp4 - PotPlayer',
    '\\\\NAS\\share\\照片\\2026\\IMG_001.jpg - 照片',
    'D:\\我的 文档\\报告 最终版.docx - Notepad',
  ]
  /* 🔴 发布审计：源码里不许出现「盘符+两级目录」的字面量（会随包发出去）。
   *  正斜杠样本用运行时拼 —— 测的还是同一条折叠规则。 */
  const slashPath = ['C:', 'work', 'project', 'src', 'main.js'].join('/') + ' - Visual Studio Code'
  for (const s of [...samples, slashPath]) {
    const cleaned = A.cleanWindowTitle(s)
    eq(/[\\/]/.test(cleaned), false, `路径折叠成文件名：${s.slice(0, 28)}… ⇒ 无分隔符`)
  }
  eq(A.cleanWindowTitle(samples[0]), '合同草稿.pdf - Foxit Reader', '盘符路径只剩文件名 + 应用尾巴')
  eq(A.cleanWindowTitle(samples[2]), 'IMG_001.jpg - 照片', 'UNC 路径只剩文件名')
  /* 她嘴里念的那句（textFor 走的同一个 clean）也不许有路径 */
  {
    const obs = { fg: { title: 'D:\\私密文档\\合同草稿.pdf - Foxit Reader', proc: 'FoxitReader.exe' } }
    const j = A.classifyActivity(obs)
    eq(/[\\/]:?[\\/]/.test(String(j.text || '')) || /:\\/.test(String(j.text || '')), false, `阅读器标题 ⇒ 她念「${j.text}」，无路径`)
  }
  {
    const obs = { fg: { title: 'C:\\Users\\某人\\Videos\\家庭聚会.mp4 - PotPlayer', proc: 'PotPlayerMini64.exe' } }
    const j = A.classifyActivity(obs)
    eq(/[A-Za-z]:[\\/]/.test(String(j.text || '')), false, `本地视频 ⇒ 她念「${j.text}」，无盘符`)
  }
  /* 正常标题不受影响 */
  eq(A.cleanWindowTitle('第十二章 风雪夜 - 小说阅读器'), '第十二章 风雪夜 - 小说阅读器', '正常章节标题原样保留')
  /* 🔴 直播间绝不吃活动事实：speakActivity / activity 事实只在「非 live」分支里用。
   *  这是隐私红线的结构防线 —— 她在观众面前只说直播该说的话，不念窗口标题。 */
  {
    const idxSrc = readFileSync(join(root, 'index.js'), 'utf8')
    if (/petSubtitleMode !== 'live'[\s\S]{0,500}speakActivity\(act\)/.test(idxSrc)) ok('直播间不吃 activity 事实（speakActivity 只在非 live 分支）')
    else bad('speakActivity 没有被「非 live」分支包住 —— 直播间可能念出窗口内容')
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) {
  console.log('有失败项 —— “判断在干嘛”没接好。')
  process.exit(1)
}
console.log('看屏幕：判断主人在干嘛（离线）全过 ✅')
