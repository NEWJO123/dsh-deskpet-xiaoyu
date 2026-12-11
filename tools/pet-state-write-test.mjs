/**
 * tools/pet-state-write-test.mjs —— 状态文件「写不进（EBUSY）」回归
 * ============================================================================
 * 2026-11-07 主人真机报错：
 *   EBUSY: resource busy or locked, open '...pet-window-state.json'
 *
 * 两个根因，缺一不可：
 *   ① PetHost 用 File.ReadAllText 读状态文件（默认 FileShare.Read）⇒ 锁成"别人不能写"
 *   ② Node 写端是直接写目标文件，撞上 ① 没有重试/原子替换
 * 另外：stateWriteError 是"历史错误"，成功一次后必须清空（否则一次瞬时冲突永久挂面板）。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const is = (c, m) => (c ? ok(m) : bad(m))

console.log('状态文件写入 / EBUSY 回归\n')

const host = read('tools/pet-host/PetHost.cs')
is(/static string ReadSharedText\(string path\)/.test(host), 'PetHost 有共享读辅助函数 ReadSharedText')
is(/FileShare\.ReadWrite \| FileShare\.Delete/.test(host), '共享读允许 ReadWrite | Delete（写端才不会被锁住）')
is(!/File\.ReadAllText\(StateFile/.test(host), '不再用 File.ReadAllText 读状态文件（默认只读共享的根源）')
is((host.match(/ReadSharedText\(StateFile\)/g) || []).length >= 5, '所有状态文件读取点都换成共享读')

const idx = read('index.js')
is(/const sleepMs = \(ms\) =>/.test(idx), '有重试间隔实现')
is(/renameSync\(tmp, p\)/.test(idx), '写 JSON 走临时文件 + 原子 rename')
is(/attempt < 3/.test(idx), '写失败重试（3 次）')
is(/stateWriteError = ''/.test(idx), '写成功后清空 stateWriteError（错误是当前状态，不是历史）')
is(/writeFileSync\(p, body, 'utf8'\)/.test(idx), 'rename 失败时退回直接写（旧宿主还占着文件也不丢数据）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
