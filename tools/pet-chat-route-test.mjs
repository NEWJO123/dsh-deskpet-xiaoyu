// tools/pet-chat-route-test.mjs —— 真正走一遍 POST /pet/chat（不是静态 grep）
// 为什么要有它：2026-11-08 拆路由时 handleChatRoute 漏了 path 参数，
// 所有静态检查和 selfcheck 都是绿的，但真人一发消息就 {"ok":false,"error":"path is not defined"}。
// 这个测试用最小 ctx 启动插件，发一条真实 POST，断言真的回了话。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const HOME = mkdtempSync(join(tmpdir(), 'deskpet-chat-route-'))
mkdirSync(HOME, { recursive: true })
/* ⭐ 2026-11-09 P1：这个测试测的是「老用户聊天」，不是第一次见面。
 *   预置一份已确认的人格档案，否则第一句会被两步引导接管（那是正确行为）。 */
writeFileSync(join(HOME, 'persona.json'), JSON.stringify({
  selfName: '小鱼', address: '主人', metAt: Date.now() - 86400000, onboarded: true, preset: '', updatedAt: Date.now(),
}), 'utf8')

let ok = 0, bad = 0
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name + (extra ? '：' + extra : '')) }
}

try {
  const m = await import(pathToFileURL(join(root, 'index.js')).href + '?t=' + Date.now())
  const routes = new Map()
  const ctx = {
    logger: { info: () => { } },
    get: () => undefined,
    effect: (fn) => { try { fn() } catch { } },
    webServer: {
      getOrigin: () => 'http://x',
      register: (r) => { routes.set(r.path, r.handler); return () => { } },
    },
  }
  m.apply(ctx, { home: HOME, petOn: false, petLink: 'off', petCompanion: 'off', petHands: true })
  const h = routes.get('/api/deskpet')
  t('插件挂上了 /api/deskpet', typeof h === 'function')
  /* ⭐ 2026-11-14：主人说「去找豆姐聊会天」时，路由必须认成拨豆包电话。
     以前只认“打电话/通话”，这句会掉进普通聊天，模型答成「主人去吧」。 */
  t('「去找豆姐聊会天」= 拨豆包电话', typeof m.isDoubaoCallRequest === 'function' && m.isDoubaoCallRequest('去找豆姐聊会天'))
  t('「别找豆姐聊天」不拨号', typeof m.isDoubaoCallRequest === 'function' && m.isDoubaoCallRequest('别找豆姐聊天') === false)
  t('普通聊天不被误判成拨号', typeof m.isDoubaoCallRequest === 'function' && m.isDoubaoCallRequest('今天天气怎么样') === false)

  /* 真请求对象：必须实现 async iterator（聊天路由用 for await 收 body） */
  const makeReq = (method, url, body) => {
    const raw = Buffer.from(JSON.stringify(body || {}), 'utf8')
    return {
      method, url, headers: {}, destroy() { },
      async *[Symbol.asyncIterator]() { yield raw },
    }
  }
  const call = (method, url, body) => new Promise((resolve) => {
    let out = ''
    let done = false
    const finish = () => { if (!done) { done = true; resolve(out) } }
    try {
      h(makeReq(method, url, body), { writeHead() { }, setHeader() { }, end(x) { out = String(x ?? ''); finish() } })
    } catch (e) { resolve('THROW ' + e.message) }
    setTimeout(() => finish(), 8000)
  })

  const raw = await call('POST', '/api/deskpet/pet/chat', { text: '在吗' })
  let r = null
  try { r = JSON.parse(raw) } catch { }
  t('聊天请求没有抛异常/超时', !String(raw).startsWith('THROW') && !String(raw).startsWith('TIMEOUT'), String(raw).slice(0, 120))
  t('聊天返回 ok:true', r && r.ok === true, String(raw).slice(0, 180))
  t('聊天有真的回复文本', r && typeof r.say === 'string' && r.say.trim().length > 0, String(raw).slice(0, 180))
  t('「在吗」不是随机兜底（是「在呀，我在」）', r && /在呀|我在/.test(String(r.say || '')), String(raw).slice(0, 180))

  const raw2 = await call('POST', '/api/deskpet/pet/chat', { text: '现在几点了' })
  let r2 = null
  try { r2 = JSON.parse(raw2) } catch { }
  t('第二条聊天也正常', r2 && r2.ok === true && String(r2.say || '').trim().length > 0, String(raw2).slice(0, 180))
} catch (e) {
  bad++
  console.log('  ❌ 测试启动失败：' + String(e?.message || e))
} finally {
  try { rmSync(HOME, { recursive: true, force: true }) } catch { }
}

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
if (bad) { console.log('聊天路由没有真正接通 —— 主人发的消息会石沉大海。'); process.exit(1) }
console.log('聊天路由全过 ✅')
process.exit(0)
