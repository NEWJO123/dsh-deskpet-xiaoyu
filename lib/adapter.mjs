// lib/adapter.mjs —— L2 场景适配器：一个场景一个文件，核心不认识"饥荒"也不认识"恐怖片"
// ============================================================================
// 主人 2026-10-30 指令第三阶段（原话）：
//   「建立可扩展的场景适配器契约」
//   「新增一种场景时，尽可能只需要新增适配器文件，不要反复修改核心系统」
//
// ## 为什么必须是契约，不能继续 if-else
//   现在三个场景（恐怖/棋局/陪伴）硬编码在 lib/pet-companion.mjs 一个文件里，
//   每加一种场景就要动核心。目标是：**新增一种场景 = 新增一个 adapters/*.mjs**。
//
// ## 契约（最小可行，别搞大）
//   export default {
//     id, kind, displayName,
//     needs: { screen: 'never'|'event'|'always', audio, uia, channel: 'mod'|'hud'|'vision'|'none' },
//     match(scene) -> 0..1          // 谁接管这个场景
//     question(scene, state) -> string   // 这次看图问什么（可选）
//     brief(scene, state) -> string      // 给模型的场景简报（可选）
//     roi(scene) -> {x,y,w,h,label}|null // 需要局部放大时截哪块（归一化，可选）
//     triggers(state, prev) -> [{type, severity, hint}]  // 事件（可选）
//     channel -> 数据通道等级（必须显式声明，UI 要标出来源）
//   }
//
// ## 🔴 三条硬规矩
//   ① `channel` 必须声明。这是对"不许把启发式包装成视觉理解"的工程化回答：
//      mod（游戏 mod 给的真数据）> hud（读屏幕上的数字）> vision（模型看图猜）。
//      谁的输出都要带 channel，UI 上要标出来。
//   ② 适配器**不许直接说话**。它只产事件/问题/简报，说不说由 L4 决策层定。
//   ③ 适配器**不许自己调模型**。看图走 vision（有预算闸），它只提供"问什么"。
// ============================================================================

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 合法通道等级 */
export const CHANNELS = ['mod', 'hud', 'vision', 'none']
/** 合法观察需求 */
export const SCREEN_NEEDS = ['never', 'event', 'always']

/**
 * 纯函数：校验一个适配器。返回 { ok, errors }。
 * ⚠️ 校验失败**不抛**，由注册表记下来 —— 一个坏适配器不许拖垮全部。
 */
export function validateAdapter(a) {
  const errors = []
  if (!a || typeof a !== 'object') return { ok: false, errors: ['不是一个对象'] }
  if (!a.id || typeof a.id !== 'string') errors.push('缺 id')
  if (!a.kind || typeof a.kind !== 'string') errors.push('缺 kind')
  if (typeof a.match !== 'function') errors.push('缺 match(scene)')
  const ch = a.channel || (a.needs && a.needs.channel)
  if (!ch) errors.push('缺 channel（必须显式声明 mod/hud/vision/none）')
  else if (!CHANNELS.includes(ch)) errors.push(`channel 非法：${ch}`)
  if (a.needs && a.needs.screen && !SCREEN_NEEDS.includes(a.needs.screen)) {
    errors.push(`needs.screen 非法：${a.needs.screen}`)
  }
  return { ok: errors.length === 0, errors }
}

/** 纯函数：挑一个适配器（match 分最高的；同分按 id 字典序，保证可预测） */
export function pickAdapter(list, scene) {
  let best = null
  let bestScore = 0
  for (const a of Array.isArray(list) ? list : []) {
    let s = 0
    try { s = Number(a.match(scene)) || 0 } catch { s = 0 }
    if (!Number.isFinite(s) || s <= 0) continue
    if (s > bestScore || (s === bestScore && best && String(a.id) < String(best.id))) {
      best = a
      bestScore = s
    }
  }
  return best ? { adapter: best, score: Math.max(0, Math.min(1, bestScore)) } : null
}

/**
 * 注册表：扫目录、自动加载、容错。
 * @param {object} deps
 *   dir    适配器目录（adapters/）
 *   log
 *   importFn  （测试注入；默认动态 import）
 */
export function createAdapterRegistry(deps = {}) {
  const log = (m) => { try { deps.log?.(`[adapter] ${m}`) } catch { } }
  const dir = deps.dir
  const importFn = deps.importFn || ((u) => import(u))
  let loaded = []
  let broken = []
  let loadedAt = 0

  const load = async () => {
    loaded = []
    broken = []
    if (!dir || !existsSync(dir)) {
      log('适配器目录不存在：' + String(dir))
      return { loaded: 0, broken: 0 }
    }
    let names = []
    try { names = readdirSync(dir).filter((n) => n.endsWith('.mjs')) } catch (e) {
      log('读不了适配器目录：' + String(e?.message || e))
      return { loaded: 0, broken: 0 }
    }
    for (const n of names) {
      const file = join(dir, n)
      try {
        const mod = await importFn(pathToFileURL(file).href)
        const a = mod?.default || mod?.adapter
        const v = validateAdapter(a)
        if (!v.ok) {
          broken.push({ file: n, errors: v.errors })
          log(`适配器 ${n} 不合格，已跳过：${v.errors.join('；')}`)
          continue
        }
        a.channel = a.channel || a.needs?.channel || 'none'
        a.__file = n
        loaded.push(a)
      } catch (e) {
        broken.push({ file: n, errors: [String(e?.message || e)] })
        log(`适配器 ${n} 加载失败，已跳过：` + String(e?.message || e))
      }
    }
    loadedAt = Date.now()
    log(`适配器已加载 ${loaded.length} 个（坏 ${broken.length} 个）：` + loaded.map((a) => a.id).join(', '))
    return { loaded: loaded.length, broken: broken.length }
  }

  return {
    load,
    /** 这个场景交给谁 */
    pick: (scene) => pickAdapter(loaded, scene),
    list: () => loaded.map((a) => ({
      id: a.id, kind: a.kind, displayName: a.displayName || a.id,
      channel: a.channel, needs: a.needs || {}, file: a.__file,
    })),
    broken: () => broken.slice(),
    loadedAt: () => loadedAt,
    count: () => loaded.length,
  }
}
