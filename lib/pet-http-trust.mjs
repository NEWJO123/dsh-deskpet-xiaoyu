/**
 * lib/pet-http-trust.mjs —— /api/deskpet 的宿主准入闸
 * ============================================================================
 * 为什么需要：
 *   index.js 用 webServer.register() 注册了 /api/deskpet 前缀路由。
 *   DSH 的 host API 在 `/api` 前缀上有自己的 Host/Origin 与浏览器登录检查，
 *   但更长前缀的路由会先命中本插件的 handler，未必经过那层检查。
 *   ⇒ 这里在插件入口主动调用 connection.requestRejection() / admit()，
 *     并在没有 connection 的旧宿主上保留等价的本地结构检查。
 *
 * 兼容性：
 *   · DSH 0.2.3+ 提供 connection.requestRejection / admit；
 *   · 旧宿主没有 connection 时只允许 loopback、同源 Origin/Referer；
 *   · connection 抛错时失败关闭（503），绝不因为宿主异常而放行。
 */

const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

/** 返回 HTTP rejection 状态；undefined 表示可以继续处理。 */
export function requestRejectionStatus(req, connection) {
  /* 有浏览器标记（Origin / Sec-Fetch-Site / 非 dsh-app Referer）才交给
   * DSH 宿主 gate：浏览器认证只在真实浏览器请求上有意义。
   * 无标记的请求来自本机进程 / PetHost 同源代理，走下面的 loopback 结构闸；
   * 否则 PetHost 代理（它故意不转发浏览器的 Origin/Cookie）会被 401 误杀。 */
  const hasBrowser = hasBrowserMarkers(req)
  /* 内部 fake 请求/同进程调用可能没有 Host 头；真实 HTTP 请求一定有 Host。 */
  if (!headerOf(req?.headers, 'host') && !hasBrowser) return undefined
  if (connection !== undefined && connection !== null && hasBrowser) {
    try {
      /* 优先用 check-only 的 requestRejection：它不会为每个请求创建 Peer。 */
      if (typeof connection.requestRejection === 'function') {
        const status = connection.requestRejection(req)
        return status === undefined ? undefined : Number(status)
      }
      if (typeof connection.admit === 'function') {
        const admission = connection.admit(req)
        if (admission && typeof admission === 'object' && admission.rejection !== undefined) {
          return Number(admission.rejection)
        }
        return undefined
      }
    } catch {
      /* 宿主准入服务坏了不能退回“无检查”。 */
      return 503
    }
  }
  return structuralRejection(req)
}

function hasBrowserMarkers(req) {
  const headers = req?.headers || {}
  if (headerOf(headers, 'origin') !== undefined || headerOf(headers, 'sec-fetch-site') !== undefined) return true
  const referer = headerOf(headers, 'referer')
  return typeof referer === 'string' && referer.trim() !== '' && !isDesktopRelayReferer(referer)
}

function headerOf(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name) ?? undefined
  return headers?.[name]
}

/** Route auth policy for webServer.register(): browser traffic requires a Peer,
 * local no-marker traffic (PetHost proxy) may use the structural loopback fence. */
export function requestAuthPolicy(req) {
  return hasBrowserMarkers(req) ? 'required' : 'anonymous'
}

/** 没有 connection 服务时的本地 fallback。 */
export function structuralRejection(req) {
  return structuralReason(req) === undefined ? undefined : 403
}

function structuralReason(req) {
  const headers = req?.headers || {}
  const host = authorityOf(headerOf(headers, 'host'), 'http')
  if (host === null || !LOOPBACK_NAMES.has(host.hostname)) return 'host-not-loopback'
  const site = String(headerOf(headers, 'sec-fetch-site') || '').toLowerCase()
  if (site === 'cross-site') return 'cross-site'
  for (const header of ['origin', 'referer']) {
    const raw = headerOf(headers, header)
    if (typeof raw !== 'string' || raw.trim() === '') continue
    if (header === 'referer' && isDesktopRelayReferer(raw)) {
      if (headerOf(headers, 'origin') !== undefined || headerOf(headers, 'sec-fetch-site') !== undefined) return 'desktop-relay-markers'
      continue
    }
    const authority = authorityOf(raw.trim())
    if (authority === null) return `${header}-invalid`
    if (authority.scheme !== host.scheme || authority.hostname !== host.hostname || authority.port !== host.port) {
      return `${header}-mismatch`
    }
  }
  return undefined
}

function isDesktopRelayReferer(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'dsh-app:' && url.hostname === 'app' && url.port === ''
      && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

function authorityOf(value, defaultScheme) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let url
  try {
    url = new URL(value.includes('://') ? value.trim() : `${defaultScheme || 'http'}://${value.trim()}`)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  return { scheme: url.protocol.replace(':', ''), hostname: url.hostname.toLowerCase(), port }
}
