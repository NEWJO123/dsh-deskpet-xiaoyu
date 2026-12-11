// lib/pet-piano.mjs —— 小小鱼的「弹钢琴」：谱面解析 + agent-desktop batch 展开
// ============================================================================
// 两条路：
//   ① simple：agent-desktop `press` / `mouse-click` 批量点/按键，单音旋律；
//      实测 press 20 键 ~161ms（8ms/键），mouse-click 20 次 ~681ms（34ms/次）。
//   ② native：PetHost C# 的 SendInput/MIDI 演奏模式，支持和弦/力度/踏板（另行实现）。
// 这里只做「谱面 → agent-desktop batch 条目」；不直接发任何输入。
// ============================================================================

import http from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, copyFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/* 🔴 2026-11-12 主人：「看b站视频的时候为什么同时按下ui跟jk 这些键就会自动播放，自动暂停视频，
 *   不管在什么界面都有反应」
 *
 * ## 真因（不是"同时按"，是**任何一个钢琴键都会漏到前台窗口**）
 *   弹钢琴走 PetPerformer.cs 的 `keybd_event` —— 那是**向整个系统发真实按键**，
 *   不区分前台是谁。而播放器快捷键正好落在这几个字母上：
 *     · B站 / YouTube / 多数网页播放器：j=后退 k=播放暂停 l=前进
 *     · 部分播放器/网页：u=音量或字幕
 *   ⇒ 她一弹琴，主人的视频就被控制。
 *
 * ## 修法
 *   把播放器会用到的键从音阶里**去掉**：j / k / l / u。
 *   剩下 15 个键照样能弹（五声音阶 + 半音够用），且不再误伤视频。
 *   ⚠️ 以后加键前先想：这个键在播放器/编辑器里是不是快捷键。 */
export const NOTE_KEYS = ['a', 's', 'd', 'f', 'g', 'h', 'q', 'w', 'e', 'r', 't', 'y', 'i', 'o', 'p']
/** 明确禁用的键（播放器/编辑器快捷键），写出来给后来的人看，别又加回去。 */
export const RESERVED_KEYS = ['j', 'k', 'l', 'u']

/** 一个音：keys 1~N；beat 从 0 开始（拍）；beats 持续拍数；可选 velocity（native 用） */
export function normalizeSheet(sheet) {
  const src = sheet && typeof sheet === 'object' ? sheet : {}
  const bpm = Math.max(20, Math.min(300, Number(src.bpm) || 120))
  const notes = Array.isArray(src.notes) ? src.notes : []
  const out = []
  for (const n of notes) {
    if (!n || typeof n !== 'object') continue
    const keys = Array.isArray(n.keys) ? n.keys.map((k) => String(k).toLowerCase()) : (n.key ? [String(n.key).toLowerCase()] : [])
    if (!keys.length) throw new Error('谱面里有音符没给 keys')
    const beat = Number(n.beat)
    const beats = Number(n.beats ?? n.dur ?? 0.5)
    if (!Number.isFinite(beat) || beat < 0) throw new Error('谱面里有音符 beat 非法')
    if (!Number.isFinite(beats) || beats <= 0) throw new Error('谱面里有音符 beats 非法')
    out.push({ keys, beat, beats, velocity: Math.max(0, Math.min(1, Number(n.velocity ?? 0.8))) })
  }
  out.sort((a, b) => a.beat - b.beat)
  return { bpm, notes: out }
}

/** 把谱面展开成 agent-desktop batch 条目（最多 maxEntries 个 entry/批）。 */
export function buildBatches(sheet, { maxEntries = 64, mousePoints = null } = {}) {
  const s = normalizeSheet(sheet)
  const secPerBeat = 60 / s.bpm
  const entries = []
  let prevMs = 0
  for (const n of s.notes) {
    if (n.keys.length > 1 && !mousePoints) {
      throw new Error('agent-desktop simple 模式不支持和弦（需要 native 演奏模式）')
    }
    const tMs = Math.round(n.beat * secPerBeat * 1000)
    const gap = Math.max(0, tMs - prevMs)
    if (gap > 0) entries.push({ command: 'wait', args: { ms: gap } })
    if (mousePoints) {
      for (const k of n.keys) {
        const p = mousePoints[k]
        if (!Array.isArray(p) || p.length < 2) throw new Error(`鼠标钢琴缺少键位坐标：${k}`)
        entries.push({ command: 'mouse-click', args: { xy: `${Math.round(p[0])},${Math.round(p[1])}` } })
      }
    } else {
      if (n.keys.length !== 1) throw new Error('agent-desktop simple 模式一次只能按一个键')
      entries.push({ command: 'press', args: { combo: n.keys[0] } })
    }
    prevMs = tMs
  }
  const batches = []
  for (let i = 0; i < entries.length; i += maxEntries) batches.push(entries.slice(i, i + maxEntries))
  return { bpm: s.bpm, noteCount: s.notes.length, batches, entries }
}

/** 内置曲目：小星星（C 大调，8 分音符；键位按 NOTE_KEYS 前 7 个映射，可被用户谱面覆盖） */
export const DEMO_TWINKLE = {
  bpm: 100,
  notes: [
    ...['a', 'a', 'g', 'g', 'h', 'h', 'g', 'g', 'f', 'f', 'd', 'd', 's', 's', 'a', 'a',
      'g', 'g', 'f', 'f', 'd', 'd', 's', 's', 'g', 'g', 'f', 'f', 'd', 'd'].map((key, i) => ({
      keys: [key], beat: i * 0.5, beats: 0.45, velocity: 0.7,
    })),
  ],
}

/** 执行 native 模式：POST 给 PetHost 的 C# 演奏器（支持和弦/力度/踏板扩展）。 */
function postJson(base, path, body) {
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(base) } catch (e) { return reject(e) }
    const payload = Buffer.from(JSON.stringify(body || {}), 'utf8')
    const req = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: path,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': payload.length },
      timeout: 3000,
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }) }
        catch (e) { reject(e) }
      })
    })
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.on('error', reject)
    req.end(payload)
  })
}

/* ── native 演奏器：独立 winexe，必须放在用户目录下才投递得到按键 ──────────
 *  🔴 2026-11-09 真机实测（关键，别再踩）：
 *    同一个 exe，放在本仓库所在的深路径（`<盘符>:\aiagent\deepseek\<仓库>`）下运行时
 *    keybd_event **一个键都到不了**；放在 `%LOCALAPPDATA%`、`%TEMP%`、盘符根、
 *    以及只深一层的位置都正常。已排除：console/winexe 子系统、cwd、前台窗口、
 *    UIPI 提权、目录 ACL 可见差异。
 *    ⇒ 结论：**运行时把 exe 复制到 `%LOCALAPPDATA%\dsh-deskpet-xiaoyu\` 再执行**，
 *      仓库里只留源文件和构建脚本。这条与 agent-desktop 的缓存目录同源，一处解决两件事。 */

/** 演奏器缓存路径（%LOCALAPPDATA%\dsh-deskpet-xiaoyu\pet-performer.exe） */
export function performerPath({ pluginDir = '', localBase = '' } = {}) {
  const base = localBase || process.env.LOCALAPPDATA || join(homedir() || '.', 'AppData', 'Local')
  return join(base, 'dsh-deskpet-xiaoyu', 'pet-performer.exe')
}

/** 把仓库里的演奏器同步到用户目录（大小不同才复制）。返回可执行路径。 */
export function ensurePerformer({ pluginDir = '', localBase = '' } = {}) {
  const src = join(pluginDir, 'tools', 'pet-host', 'pet-performer.exe')
  const dst = performerPath({ pluginDir, localBase })
  if (!existsSync(src)) throw new Error('找不到 pet-performer.exe（先在插件目录跑 tools/pet-host/build-performer.ps1）')
  try {
    mkdirSync(join(dst, '..'), { recursive: true })
    let need = true
    try {
      if (existsSync(dst)) {
        const a = statSync(dst), b = statSync(src)
        /* ⚠️ 只比大小不够：改代码后重新编译，大小经常一模一样（实测 11264 == 11264）。
         *   必须连 mtime 一起比，否则用户永远跑的是旧 exe。 */
        need = a.size !== b.size || Math.abs(a.mtimeMs - b.mtimeMs) > 1000
      }
    } catch { need = true }
    if (need) copyFileSync(src, dst)
  } catch (e) {
    throw new Error('演奏器复制到用户目录失败：' + String(e?.message || e))
  }
  return dst
}

/** 跑一遍谱面（阻塞到弹完或超时）。返回 {ok, notes, code}。 */
export function playNativeLocal(sheet, { pluginDir = '', timeoutMs = 90000 } = {}) {
  const s = normalizeSheet(sheet)
  const exe = ensurePerformer({ pluginDir })
  try {
    execFileSync(exe, [JSON.stringify(s)], { timeout: timeoutMs, windowsHide: true })
    return { ok: true, notes: s.notes.length }
  } catch (e) {
    throw new Error('演奏器执行失败：' + String(e?.message || e).slice(0, 160))
  }
}

/** 后台跑（不阻塞任务机），返回子进程；调用方负责 stop。 */
export function playNativeBg(sheet, { pluginDir = '' } = {}) {
  const s = normalizeSheet(sheet)
  const exe = ensurePerformer({ pluginDir })
  const p = spawn(exe, [JSON.stringify(s)], { windowsHide: true, stdio: 'ignore', detached: false })
  p.unref?.()
  return { ok: true, notes: s.notes.length, pid: p.pid, child: p }
}

async function postPetHost(path, body, { host = '' } = {}) {
  const bases = host ? [host] : ['http://127.0.0.1:8611', 'http://127.0.0.1:8612', 'http://127.0.0.1:8613', 'http://127.0.0.1:8614', 'http://127.0.0.1:8615', 'http://127.0.0.1:8616']
  let lastErr = null
  for (const base of bases) {
    try {
      const r = await postJson(base, path, body)
      if (r.status < 200 || r.status >= 300) { lastErr = new Error('HTTP ' + r.status); continue }
      return r.json
    } catch (e) { lastErr = e }
  }
  throw new Error('PetHost 没在跑（8611-8616 都连不上）：' + String(lastErr?.message || lastErr || ''))
}

/** 走 PetHost 的进程内演奏器（⚠️ 2026-11-09 实测：PetHost 进程里 keybd_event 投递不到前台，
 *  保留接口但默认不用；用 playNativeLocal 代替）。 */
export async function playNative(sheet, { host = '' } = {}) {
  const s = normalizeSheet(sheet)
  const j = await postPetHost('/api/pet/perform', s, { host })
  if (!j || !j.ok) throw new Error('演奏器没启动：' + String(j && j.error || '').slice(0, 160))
  return j
}

/** 停止 native 演奏（任何情况下都要调；它会在 finally 里松开所有键）。 */
export async function stopNative({ host = '' } = {}) {
  return postPetHost('/api/pet/perform/stop', {}, { host })
}

/** 执行 simple 模式：分批发 batch；失败抛出，不假装弹完。 */
export async function playSimple(service, sheet, { mousePoints = null, headed = false } = {}) {
  if (!service || typeof service.runBatch !== 'function') throw new Error('没有 agent-desktop 服务（不能弹）')
  const built = buildBatches(sheet, { mousePoints })
  let done = 0
  for (const batch of built.batches) {
    await service.runBatch(batch, { headed: headed || Boolean(mousePoints), timeoutMs: 60000 })
    done += batch.length
  }
  return { ok: true, noteCount: built.noteCount, entries: done, batches: built.batches.length }
}
