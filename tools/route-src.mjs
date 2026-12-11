// tools/route-src.mjs —— 路由源码的统一读取（测试用）
// ============================================================================
// 2026-11-08 P2：路由开始从 index.js 往 lib/pet-routes.mjs 分组搬。
// 断言"某路由存在"的测试如果只读 index.js，每搬一组就会误报一次。
//
// 这里给一个统一入口：**两边都读**，拼成一份源码给正则用。
// 用法：import { routeSource } from './route-src.mjs'
//       const src = routeSource(root)   // index.js + lib/pet-routes.mjs
// ============================================================================
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CACHE = new Map()

/**
 * 把「可能有路由的文件」拼成一份源码。
 * @param {string} root 仓库根目录
 * @returns {string}
 */
export function routeSource(root) {
  if (CACHE.has(root)) return CACHE.get(root)
  const parts = []
  for (const rel of ['index.js', join('lib', 'pet-routes.mjs')]) {
    try { parts.push(readFileSync(join(root, rel), 'utf8')) } catch { /* 文件不在就算了 */ }
  }
  const out = parts.join('\n')
  CACHE.set(root, out)
  return out
}

/** 只读 index.js（保留给"必须在这一层"的断言用）。 */
export function indexSource(root) {
  try { return readFileSync(join(root, 'index.js'), 'utf8') } catch { return '' }
}
