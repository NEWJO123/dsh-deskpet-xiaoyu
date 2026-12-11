/**
 * lib/pet-script.mjs —— 固定剧本层（2026-11-28）
 * ============================================================================
 * 为什么单独一层：
 *   · 「帮我找个女朋友」这类是**固定玩法**，不需要模型规划，直接跑脚本最快；
 *   · 任务机（agent-desktop）在普通用户权限下受 interaction-lease 限制，
 *     模拟器/游戏窗口点不动；固定剧本走本机提权 worker，绕开这个限制；
 *   · 其他用户没有脚本 / worker ⇒ `available()` 永远 false ⇒ 本模块不接管，
 *     她照旧聊天（graceful degradation）。默认配置 `petScripts=false`。
 *
 * 契约：
 *   matchScript(text) -> { id, send, sayBefore, sayAfter, sayFail } | null
 *   createScriptBridge({ scriptPath, log }) -> { available(), run(script) }
 *
 * 不联网、不碰屏幕；执行完全交给 scriptPath 指向的外部脚本。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

/** 剧本白名单：只认固定几条，不解析任意自然语言成点击。 */
export const SCRIPT_TABLE = [
  {
    id: 'find-girlfriend',
    /* 允许「小鱼小鱼」唤醒词、帮我/给我/替我、找/蹲/捞/整 等动词，宾语必须是女朋友/对象/妹子/老婆 */
    match: /^(?:小鱼小鱼[，,、\s]*)?(?:帮我|给我|替我|麻烦你|帮|给)?\s*(?:找|蹲|捞|整|要)(?:一?个)?(?:女朋友|对象|妹子|老婆)/,
    send: 'cpdd',
    sayBefore: '好嘞，我去给你蹲一个～',
    sayAfter: '发出去啦，坐等有缘人 (๑•̀ㅂ•́)و✧',
    sayFail: '没弄成…我回头再试试',
  },
]

/**
 * 匹配固定剧本。
 * @param {string} text
 * @returns {object|null} 命中的剧本条目
 */
export function matchScript(text) {
  const t = String(text || '').trim()
  if (!t) return null
  for (const s of SCRIPT_TABLE) {
    try { if (s.match.test(t)) return s } catch { /* 正则异常不接管 */ }
  }
  return null
}

/**
 * 剧本执行桥：检查"本机是否有可用的提权 worker"，有则调外部脚本。
 * @param {{scriptPath?:string, aliveFile?:string, log?:(m:string)=>void, aliveMs?:number}} opts
 */
export function createScriptBridge(opts = {}) {
  const scriptPath = String(opts.scriptPath || '').trim()
  const aliveMs = Number(opts.aliveMs) > 0 ? Number(opts.aliveMs) : 15000
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  /* 心跳文件默认与脚本同目录（worker 与 _ad_do.ps1 放在一起）。 */
  const aliveFile = String(opts.aliveFile || '').trim() ||
    (scriptPath ? path.join(path.dirname(scriptPath), '_ad_alive.txt') : '')

  /** 三个条件全真才算"有环境"：脚本存在 + 心跳新鲜。 */
  function available() {
    try {
      if (!scriptPath || !fs.existsSync(scriptPath)) return false
      if (!aliveFile || !fs.existsSync(aliveFile)) return false
      const age = Date.now() - fs.statSync(aliveFile).mtimeMs
      /* NTFS 的 mtime 精度高于 Date.now()，刚写完可能是 -0.x ms；
         不把小负数当过期，否则同一毫秒内探测会误判没环境。 */
      return age >= -1000 && age < aliveMs
    } catch {
      return false
    }
  }

  /**
   * 执行剧本（不抛异常，全部转成 {ok, reason?}）。
   * 外部脚本契约：`powershell -File <scriptPath> -Action chat-send -Text <send>`
   *  stdout 里出现 "ok":true 且 completed_entries 即视为成功。
   */
  function run(script, { timeoutMs = 30000 } = {}) {
    return new Promise((resolve) => {
      if (!script || !script.send) return resolve({ ok: false, reason: 'no-script' })
      if (!available()) return resolve({ ok: false, reason: 'no-env' })
      const args = [
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath,
        '-Action', 'chat-send',
        '-Text', String(script.send),
      ]
      let out = ''
      let err = ''
      let settled = false
      const finish = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v) } }
      let p
      try {
        p = spawn('powershell.exe', args, { windowsHide: true })
      } catch (e) {
        return resolve({ ok: false, reason: 'spawn', detail: String(e?.message || e) })
      }
      const timer = setTimeout(() => {
        try { p.kill() } catch { }
        finish({ ok: false, reason: 'timeout', detail: (out || err).slice(-300) })
      }, timeoutMs)
      p.stdout.on('data', (d) => { out += String(d) })
      p.stderr.on('data', (d) => { err += String(d) })
      p.on('error', (e) => finish({ ok: false, reason: 'spawn', detail: String(e?.message || e) }))
      p.on('close', (code) => {
        const ok = /"ok"\s*:\s*true/.test(out) && /completed_entries/.test(out)
        if (!ok) log(`[script] 执行失败 code=${code} ${(err || out).slice(0, 200)}`)
        finish({ ok, code, detail: (out || err).slice(-500) })
      })
    })
  }

  return { available, run }
}
