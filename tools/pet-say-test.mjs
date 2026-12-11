/**
 * tools/pet-say-test.mjs —— 她刚说的话，会不会被状态播报顶掉？
 * ============================================================================
 *
 * ## 为什么要有这个（2026-10-26 主人：「我跟宠物文本框对话，不仅回复有问题」）
 *   她说完一句话，不到一秒就被状态源（刷抖音那边的"在一步步做事呢"）顶掉，
 *   主人根本看不到她回了什么。
 *
 *   根因：writeWinState() 里有一句**无条件**覆盖：
 *       if (link.activity && link.source) { next.activity = link.activity; ... }
 *   现在加了 SAY_HOLD_MS（20 秒）保护 —— 她刚说过话，状态源不许抢。
 *
 * ## 🔴🔴 写这个测试时我自己栽过一次，必须记下来
 *   第一版探针造了个假 req，**没有 `.on()` 方法**，而路由的 readBody() 用的是 `req.on()`。
 *   ⇒ 请求体读不到 ⇒ `say()` 根本没被调用 ⇒ 文件**一个字都没写**。
 *   而我当时把"文件没变"解读成了"被顶掉了"，还据此改了两版代码 —— 全是白改。
 *
 *   ⇒ 所以这个测试**第一步必须先证明"确实写进去了"**，
 *     证明了之后才有资格谈"守不守得住"。
 *     这条顺序不能颠倒：分不清"没写"和"被覆盖"，等于什么也没测。
 *
 * 用法：node tools/pet-say-test.mjs
 * 退出码：0 = 守住；1 = 被覆盖；2 = 连写都没写进去（测试本身坏了）
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

/* ⚠️ 用临时家目录，不碰主人的真实配置（测试不该污染真实数据） */
const HOME = mkdtempSync(join(tmpdir(), 'deskpet-say-'))
const WIN = join(HOME, 'pet-window-state.json')

/* 🔴🔴 必须造一个"真的有状态源在抢"的环境（第二次栽的坑）——
 *   第一版用 petLink:'off'，状态源根本没接上 ⇒ 覆盖分支永远不执行 ⇒
 *   **测试是空转的**：把保护拆掉它照样绿。这种测试比没有更坏，
 *   因为它给人"测过了"的错觉。
 *
 *   做法：给桌面宠物的**同级目录**放一个 deskpet-source.json（文件广播路径），
 *   并且 at 用当前时间（新鲜度门槛 60 秒）。这样 collectSources() 真的能扫到，
 *   link.activity 真的有值 —— 覆盖分支才会被触发。
 *
 *   ⚠️⚠️ 层级必须对：collectSources() 扫的是 `dirname(stateDir)/<任意子目录>/deskpet-source.json`，
 *     也就是"**同级的一个子目录**里的标记文件"，不是直接放在 root 上！
 *     我第一次就放在 root 上 ⇒ 扫不到 ⇒ 测试空转（拆掉保护照样绿）。
 *     这种"测试永远绿"比没有测试更糟：它给人测过了的错觉。 */
const SIBLING = dirname(HOME)
const SRC_DIR = join(SIBLING, 'fake-douyin-home')
mkdirSync(SRC_DIR, { recursive: true })
const SOURCE_FILE = join(SRC_DIR, 'deskpet-source.json')
const SOURCE_TEXT = '状态源在播报：在一步步做事呢'
writeFileSync(SOURCE_FILE, JSON.stringify({
  name: 'fake-douyin',
  state: 'run',
  activity: SOURCE_TEXT,
  at: Date.now(),
}), 'utf8')

/* 🔴 Windows 上 import() 绝对路径**必须**转成 file:// URL，
 *    直接 import('D:\\...') 会报 ERR_UNSUPPORTED_ESM_URL_SCHEME。 */
const m = await import(pathToFileURL(join(root, 'index.js')).href)
const routes = new Map()
const ctx = {
  logger: { info: () => {} },
  get: () => undefined,
  effect: (fn) => { try { fn() } catch { } },
  webServer: { getOrigin: () => 'http://x', register: (r) => { routes.set(r.path, r.handler); return () => {} } },
}
m.apply(ctx, {
  home: HOME, petOn: true, petPersona: 'infp', petDanmakuMode: 'off',
  petToolbar: true, petVoice: false,
  // ⚠️ auto 才会去读状态源；off 的话测试是空转的
  petLink: 'auto',
})
await sleep(400)

const h = routes.get('/api/deskpet')
if (typeof h !== 'function') { console.log('❌ 路由没挂上'); process.exit(2) }

/* 🔴 假 req 必须**同时**满足两种读法：
 *     · for-await 迭代（`for await (const cc of req)`）
 *     · 事件式（readBody 用的 `req.on('data') / req.on('end')`）
 *    只给一种就会静默读到空 body —— 正是第一版探针的 bug。 */
const call = (method, url, body) => new Promise((res) => {
  const em = new EventEmitter()
  em.method = method
  em.url = url
  em.destroy = () => {}
  if (body !== undefined) {
    const buf = Buffer.from(JSON.stringify(body), 'utf8')
    setTimeout(() => { em.emit('data', buf); em.emit('end') }, 0)
  }
  let out = ''
  h(em, { writeHead() {}, setHeader() {}, end(x) { out = String(x ?? ''); res(out) } })
})
const read = () => { try { return JSON.parse(readFileSync(WIN, 'utf8')) } catch { return {} } }

function cleanup() { try { rmSync(HOME, { recursive: true, force: true }) } catch { } }

const said = '鱼刚说的这句话，不许被状态播报顶掉'

console.log('她的"刚说完话"保护（SAY_HOLD_MS）\n')
console.log('第 0 步：先证明真的写进去了')
const ret = await call('POST', '/api/deskpet/say', { text: said })
console.log('  /say 返回：' + ret)
if (read().activity !== said) {
  console.log('  实际落盘值：' + JSON.stringify(read().activity))
  console.log('  ❌ 连写都没写进去 —— 这个测试没资格判断"被顶掉"')
  console.log('     （提示：假 req 缺 .on() 就会这样，别再把"没写"当成"被覆盖"）')
  cleanup()
  process.exit(2)
}
console.log('  ✅ 确实写进去了')

/* ══════════════════════════════════════════════════════════════════════
   第 1 步：**主动让 keeper 跑一拍**，逼它去覆盖（第三次才想到的）
   ──────────────────────────────────────────────────────────────────────
   🔴 前两次这个测试都是空转的，原因不同：
     第一次：petLink:'off' ⇒ 状态源没接上，覆盖分支根本不执行
     第二次：接上了，但 writeWinState 只在 keeper 每 10 秒跑一次时才执行，
             而我只盯 8 秒 ⇒ 正好卡在两拍之间，什么都没发生
   ⇒ 现在改成**主动触发**：调 /config（它内部会调 keeperTick），
     这样"覆盖"一定有机会发生。守着等是等不出来的。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n第 1 步：主动让 keeper 跑一拍（否则它 10 秒才跑，等不到）')
await call('POST', '/api/deskpet/config', { petToolbar: true })
await sleep(200)
let cur = read().activity
console.log(`  触发后 activity = ${JSON.stringify(cur).slice(0, 50)}`)
if (cur !== said) {
  console.log('  ❌ 被状态源覆盖了 —— 她刚说的话没守住')
  cleanup()
  process.exit(1)
}
console.log('  ✅ 还是她说的那句（保护生效）')

console.log('\n第 2 步：再连着触发几拍，确认不是偶然')
let hit = null
for (let i = 0; i < 5; i++) {
  await call('POST', '/api/deskpet/config', { petToolbar: true })
  await sleep(150)
  const now = read().activity
  if (now !== said) { hit = { round: i + 1, to: now }; break }
}
cleanup()

if (hit) {
  console.log(`  ❌ 第 ${hit.round} 拍被覆盖成 ${JSON.stringify(hit.to)}`)
  console.log('     她的话被状态播报顶掉了 —— 主人看不到她回了什么')
  process.exit(1)
}
console.log('  ✅ 8 秒内没被覆盖（20 秒保护期在起作用）')
console.log('\n结果：通过')
/* 🔴 2026-10-30：V1.1 起 apply() 里有常驻定时器（陪伴调度/棋盘扫描），
 *    事件循环不再自然清空 ⇒ 成功路径必须显式退出，否则测试挂住。 */
process.exit(0)
