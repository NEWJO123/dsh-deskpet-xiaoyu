/**
 * tools/pet-http-trust-test.mjs —— /api/deskpet 宿主准入闸
 * ============================================================================
 * 守：
 *   ① 有 connection 时，requestRejection / admit 的 401/403 必须原样拒绝；
 *   ② connection 抛错时失败关闭（503）；
 *   ③ 没有 connection 的旧宿主，只允许 loopback + 同源 Origin/Referer；
 *   ④ 正常同源请求不被误杀。
 */
import { readFileSync } from 'node:fs'
import { requestAuthPolicy, requestRejectionStatus } from '../lib/pet-http-trust.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const check = (cond, m) => (cond ? ok(m) : bad(m))
const req = (headers = {}) => ({ headers })
const browserReq = () => req({ host: '127.0.0.1:56292', origin: 'http://127.0.0.1:56292' })

console.log('HTTP 宿主准入闸\n')

/* ① connection 的两种返回形状 */
check(requestRejectionStatus(browserReq(), { requestRejection: () => 403 }) === 403, 'requestRejection 403 原样拒绝')
check(requestRejectionStatus(browserReq(), { requestRejection: () => 401 }) === 401, 'requestRejection 401 原样拒绝')
check(requestRejectionStatus(browserReq(), { requestRejection: () => undefined }) === undefined, 'requestRejection undefined 放行')
check(requestRejectionStatus(browserReq(), { admit: () => ({ rejection: 401 }) }) === 401, 'admit rejection 原样拒绝')
check(requestRejectionStatus(browserReq(), { admit: () => ({ peer: {} }) }) === undefined, 'admit peer 放行')

/* ② 宿主服务异常时不能放行 */
check(requestRejectionStatus(browserReq(), { requestRejection: () => { throw new Error('boom') } }) === 503, '宿主 gate 异常 → 503 失败关闭')
check(requestRejectionStatus(browserReq(), { admit: () => { throw new Error('boom') } }) === 503, 'admit 异常 → 503 失败关闭')

/* ③ PetHost 代理没有浏览器标记：不能交给需要浏览器 cookie 的 gate */
check(requestRejectionStatus(req({ host: '127.0.0.1:56292' }), { requestRejection: () => 401 }) === undefined, '无浏览器标记的本地代理不被 401 误杀')
check(requestRejectionStatus(req(), { requestRejection: () => 401 }) === undefined, '内部无 Host fake 请求不被误杀')

/* ④ 没有 connection 时的结构回退 */
check(requestRejectionStatus(req({ host: 'evil.example.com' })) === 403, '非 loopback Host 拒绝')
check(requestRejectionStatus(req({ host: '127.0.0.1:56292' })) === undefined, 'loopback + 无 Origin 放行')
check(requestRejectionStatus(req({ host: '127.0.0.1:56292', 'sec-fetch-site': 'cross-site' })) === 403, 'cross-site 拒绝')
check(requestRejectionStatus(req({ host: '127.0.0.1:56292', origin: 'http://evil.example.com' })) === 403, '跨源 Origin 拒绝')
check(requestRejectionStatus(req({ host: '127.0.0.1:56292', origin: 'http://127.0.0.1:56292' })) === undefined, '同源 Origin 放行')
check(requestRejectionStatus(req({ host: '127.0.0.1:56292', referer: 'http://127.0.0.1:56292/index.html' })) === undefined, '同源 Referer 放行')
check(requestRejectionStatus(req({ host: '127.0.0.1:56292', referer: 'http://evil.example.com/' })) === 403, '跨源 Referer 拒绝')

/* ⑤ 接线与版本声明 */
{
  check(requestAuthPolicy(req({ host: '127.0.0.1:56292', origin: 'http://127.0.0.1:56292' })) === 'required', '浏览器请求路由 auth=required')
  check(requestAuthPolicy(req({ host: '127.0.0.1:56292' })) === 'anonymous', 'PetHost 无标记代理路由 auth=anonymous')
  const idx = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  check(/import \{ requestAuthPolicy, requestRejectionStatus \} from '\.\/lib\/pet-http-trust\.mjs/.test(idx), 'index.js 已接入 HTTP 准入模块')
  check(/auth: requestAuthPolicy/.test(idx), 'webServer 路由声明了动态 auth 策略')
  check(/const rejection = requestRejectionStatus\(req, connection\)/.test(idx), '路由入口调用宿主准入检查')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  check(pkg.engines?.dsh === '>=0.2.3', 'engines.dsh 已提升到 >=0.2.3')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— /api/deskpet 宿主准入有问题。'); process.exit(1) }
console.log('✓ /api/deskpet 会先过 DSH 宿主准入')
