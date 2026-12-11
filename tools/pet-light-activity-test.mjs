/**
 * tools/pet-light-activity-test.mjs —— 轻量活动理解离线回归
 * ============================================================================
 * 主人 2026-11-07：轻量版 = 现有窗口 watcher + 规则状态机，不搬服务器/不录屏。
 * 守：
 *   ① 阅读/代码/文档/视频/音乐/浏览/离开/发呆都能区分，other 不装懂
 *   ② 规则输出的是事实句（在看第 12 章），不是预设台词
 *   ③ 状态切换有 5 秒滞回；低置信度不抢当前状态
 *   ④ JSONL 历史 + latest.json 真落盘
 *   ⑤ 接线：watcher.onStatus → activityTracker → activity_state / 气泡
 */
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname } from 'node:path'
import { routeSource } from './route-src.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))
const check = (v, m) => v ? ok(m) : bad(m)

const A = await import(pathToFileURL(join(root, 'lib', 'pet-activity.mjs')).href)
const W = await import(pathToFileURL(join(root, 'lib', 'pet-window-watch.mjs')).href)

console.log('轻量活动理解（离线）\n')

/* 1. 纯分类函数 */
console.log('1. 场景 → 事实句')
{
  const now = 1_800_000_000_000
  eq(A.classifyActivity({ fg: { title: '第 12 章 - 起点中文网', proc: 'msedge' }, url: 'https://www.qidian.com/chapter/1', idleMs: 1000, now }).kind, 'reading', '小说页 ⇒ reading')
  const read = A.classifyActivity({ fg: { title: '第 12 章 - 起点中文网', proc: 'msedge' }, url: 'https://www.qidian.com/chapter/1', idleMs: 1000, now })
  check(read.text.includes('在看第 12 章') && !/主人|陪着你/.test(read.text), '阅读气泡是事实句，不是预设台词')
  const code = A.classifyActivity({ fg: { title: 'index.js - Visual Studio Code', proc: 'Code.exe' }, idleMs: 500, lastInputKind: 'keyboard', lastInputAt: now - 1000, now })
  eq([code.kind, code.detail, code.text], ['coding', 'index.js', '在写index.js'], 'IDE + 键盘 ⇒ coding/index.js')
  const doc = A.classifyActivity({ fg: { title: '合同.pdf - Adobe Acrobat', proc: 'Acrobat.exe' }, idleMs: 500, now })
  eq(doc.kind, 'reading', '文档无键盘 ⇒ 在看')
  const write = A.classifyActivity({ fg: { title: '合同.pdf - Adobe Acrobat', proc: 'Acrobat.exe' }, idleMs: 500, lastInputKind: 'keyboard', lastInputAt: now - 1000, now })
  eq(write.kind, 'writing', '文档 + 键盘 ⇒ 在写')
  const video = A.classifyActivity({ fg: { title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge' }, player: { sec: 10, duration: 100, paused: false, at: now }, idleMs: 500, now })
  eq([video.kind, video.text], ['watching_video', '在看测试视频'], '播放器在走 ⇒ 看视频')
  const paused = A.classifyActivity({ fg: { title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge' }, player: { sec: 10, duration: 100, paused: true, at: now }, idleMs: 500, now })
  eq(paused.text, '视频暂停了', '视频暂停 ⇒ 视频暂停了')
  const music = A.classifyActivity({ fg: { title: '夜曲 - 周杰伦 - 网易云音乐', proc: 'cloudmusic' }, media: { app: 'cloudmusic', playing: true, kind: 'music', title: '夜曲 - 周杰伦' }, idleMs: 500, now })
  eq([music.kind, music.detail], ['listening_music', '夜曲'], '媒体会话 ⇒ 听音乐/歌名')
  const browse = A.classifyActivity({ fg: { title: '知乎 - Microsoft Edge', proc: 'msedge' }, url: 'https://www.zhihu.com/hot', idleMs: 500, now })
  eq([browse.kind, browse.text], ['browsing', '在刷知乎'], '浏览器无专门场景 ⇒ 在刷站点')
  const away = A.classifyActivity({ fg: { title: '任意', proc: 'x' }, idleMs: 300000, now })
  eq([away.kind, away.text], ['away', ''], 'idle 5 分钟 ⇒ away，且不弹气泡')
  const idle = A.classifyActivity({ fg: { title: '任意', proc: 'x' }, idleMs: 70000, now })
  eq([idle.kind, idle.text], ['idle', '发呆中…'], 'idle 1 分钟 ⇒ 发呆')
  /* ⭐ 2026-11-10：读长文/写代码停下来想，60 秒没输入不该判"发呆"。 */
  const readLong = A.classifyActivity({ fg: { title: '第 12 章 - 起点中文网', proc: 'msedge' }, url: 'https://www.qidian.com/chapter/1', idleMs: 70000, now })
  eq([readLong.kind, readLong.text], ['reading', '在看第 12 章'], '读长文 70 秒没输入 ⇒ 仍然是在看小说（不是发呆）')
  const codeLong = A.classifyActivity({ fg: { title: 'index.js - Visual Studio Code', proc: 'Code.exe' }, idleMs: 70000, now })
  eq([codeLong.kind, codeLong.text], ['coding', '在写index.js'], '写代码停下来想 70 秒 ⇒ 仍然是在写代码（不是发呆）')
  const unknown = A.classifyActivity({ fg: { title: '完全没见过的窗口', proc: 'unknownapp' }, idleMs: 500, now })
  eq([unknown.kind, unknown.text], ['other', '在用完全没见过的窗口'], '认不出 ⇒ other 只报窗口标题，不装懂')
  /* ⭐ 2026-11-11：DSH 是"和 AI 一起干活"，不是"跟人聊天"。
   *   以前归在 chatting ⇒ 表达层当社交 ⇒ 一直静音（主人：下午看我在干嘛没生效）。 */
  const dsh = A.classifyActivity({
    fg: { title: '小语桌宠自检与日志排查 — DeepSeek Harness', proc: 'DeepSeek Harness' },
    idleMs: 800, now,
  })
  eq([dsh.kind, dsh.detail, dsh.text], ['ai_work', 'DeepSeek', '在DeepSeek里干活'], 'DSH 窗口 ⇒ ai_work（算工作，不静音）')
  eq(dsh.label, '干活', 'ai_work 的标签是人话（不是英文/不是窗口标题）')
  const dshLong = A.classifyActivity({
    fg: { title: '小语桌宠自检与日志排查 — DeepSeek Harness', proc: 'DeepSeek Harness' },
    idleMs: 70000, now,
  })
  eq(dshLong.kind, 'ai_work', '在 DSH 里等 70 秒也不许判成"发呆"（那正是等 AI 的时候）')
  /* 真·聊天软件仍然是 chatting（不该被 ai_work 顶掉） */
  const wechat = A.classifyActivity({ fg: { title: '文件传输助手 - 微信', proc: 'WeChat.exe' }, idleMs: 800, now })
  eq(wechat.kind, 'chatting', '微信仍然是 chatting（社交不打扰这条不能被改掉）')
  eq(A.sanitizeUrl('https://www.qidian.com/chapter/1?token=secret#x'), 'https://www.qidian.com/chapter/1', 'URL 去 query/hash，避免写入搜索词')
}

/* 2. 滞回 + 低置信度不抢 */
console.log('\n2. 状态机滞回')
{
  const TMP = mkdtempSync(join(tmpdir(), 'deskpet-light-activity-'))
  let clock = 1_800_000_000_000
  const seen = []
  const tracker = A.createActivityTracker({ stateDir: TMP, now: () => clock, onChange: (s) => seen.push(s.text) })
  tracker.observe({ fg: { title: '第 12 章 - 起点中文网', proc: 'msedge' }, url: 'https://www.qidian.com/1', idleMs: 500, at: clock })
  eq(tracker.state().kind, 'reading', '第一个状态立即生效')
  clock += 1000
  tracker.observe({ fg: { title: 'index.js - Visual Studio Code', proc: 'Code.exe' }, idleMs: 500, lastInputKind: 'keyboard', lastInputAt: clock - 500, at: clock })
  eq(tracker.state().kind, 'reading', '刚换 1 秒不抢（滞回）')
  clock += 6000
  tracker.observe({ fg: { title: 'index.js - Visual Studio Code', proc: 'Code.exe' }, idleMs: 500, lastInputKind: 'keyboard', lastInputAt: clock - 500, at: clock })
  eq(tracker.state().kind, 'coding', '稳定 6 秒后切换')
  check(seen.includes('在看第 12 章') && seen.includes('在写index.js'), 'onChange 只报事实句变化')
  check(existsSync(join(TMP, 'activity', 'latest.json')), 'latest.json 落盘')
  const files = readdirSync(join(TMP, 'activity')).filter((x) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(x))
  check(files.length >= 1, 'JSONL 历史按天落盘')
  const textAll = files.map((f) => readFileSync(join(TMP, 'activity', f), 'utf8')).join('')
  check(textAll.includes('"kind":"reading"') && textAll.includes('"kind":"coding"'), '历史包含两次状态')
  clock += 1000
  tracker.observe({ fg: { title: '陌生应用', proc: 'unknownapp' }, idleMs: 500, at: clock })
  eq(tracker.state().kind, 'coding', '陌生应用 1 秒不抢')
  clock += 9000
  tracker.observe({ fg: { title: '陌生应用', proc: 'unknownapp' }, idleMs: 500, at: clock })
  eq(tracker.state().kind, 'other', '陌生应用稳定 10 秒 ⇒ other（不挂着旧状态）')
  clock += 70000
  tracker.tick()
  eq(tracker.state().kind, 'idle', 'tick 跨过 60 秒 ⇒ idle')
  rmSync(TMP, { recursive: true, force: true })
}

/* 3. watcher 解析新字段 */
console.log('\n3. watcher 新字段')
{
  const evt = W.parseWindowWatchLine(JSON.stringify({
    ok: true, changed: false, heartbeat: true, title: '知乎 - Edge', proc: 'msedge', tops: null,
    idleMs: 1234, idleBucket: 0, input: 'mouse', lastInput: 'keyboard',
    url: 'https://www.zhihu.com/hot', media: { app: 'cloudmusic', playing: true, kind: 'music', title: '夜曲' },
  }))
  eq([evt.idleMs, evt.input, evt.lastInput, evt.url], [1234, 'mouse', 'keyboard', 'https://www.zhihu.com/hot'], 'idle/input/url 能解析')
  eq([evt.media.app, evt.media.kind, evt.media.title], ['cloudmusic', 'music', '夜曲'], 'media 能解析')
  check(evt.heartbeat === true && evt.changed === false, 'heartbeat=true/changed=false 保留')
}

/* 4. 接线 */
console.log('\n4. 接线')
{
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  /* ⭐ 2026-11-08 P2：路由可能已搬进 lib/pet-routes.mjs ⇒ 用 routeSource 两边都读。 */
  const routes = routeSource(root)
  check(/createActivityTracker/.test(idx), 'index 引入 createActivityTracker')
  check(/onStatus:\s*\(evt\)/.test(idx), 'window watcher 有 onStatus 回调')
  check(/activity_state\s*:/.test(idx), 'writeWinState 写 activity_state')
  check(/\/api\/deskpet\/pet\/activity\/state/.test(routes), '有 /pet/activity/state 只读接口')
  const page = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  /* ⭐ 2026-11-10 Phase 0：恢复原设计 —— activity_state 只是事实，不再由页面
     拼成「你在…」直接 sayIt。活动说话必须走 speechEngine（唯一入口）。 */
  check(/function pollActivityFromState/.test(page) && !/sayIt\(human/.test(page),
    '页面不再把 activity_state 拼成「你在…」直接念（活动说话走 speechEngine）')
  check(/renderActivityFact/.test(page) && /PRIO\.activity/.test(page),
    '她能看见的事实用低优先级气泡显示（不抢她正在说的话）')
  check(/activitySpeechTimer/.test(idx) && /speakActivity\(a\)/.test(idx),
    'index 有活动说话慢心跳（长场景也会像活人一样开口）')
  const html = readFileSync(join(root, 'tools', 'pet-page', 'index.html'), 'utf8')
  /* ⚠️ 这条断言原来越写越脆：写死 `?v=40`，改一次页面就得改一次测试。
   *   ⇒ 改成"版本号 ≥40"（真意是"改过页面后浏览器不会拿旧缓存"）。
   *   ⚠️ 用正则取数字再比，别用字符串包含 —— v=41/42 都得算过。 */
  const vm = /pet\.js\?v=(\d+)/.exec(html)
  check(Boolean(vm) && Number(vm[1]) >= 40, `页面脚本版本已升级（v=${vm ? vm[1] : '?'} ≥ 40）`)
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  check(/她现在判断/.test(client) && /activity_state/.test(client), '面板显示当前活动判断')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
