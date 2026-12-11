// tools/pet-call-audio-test.mjs
// 豆包通话音频路由：拨号前自动切 CABLE Output，挂断/卸载自动还原。
// 为什么要有：2026-11-17 实机「电话通了但豆包一直请开始说话」——
// 默认录音是 Realtek 麦克风，小鱼的声音进了 CABLE Input，豆包收不到。
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

const helperPath = join(root, 'tools', 'pet-call-audio.ps1')
const helper = readFileSync(helperPath, 'utf8')
const raw = readFileSync(helperPath, 'latin1')
const idx = readFileSync(join(root, 'index.js'), 'utf8')
const client = readFileSync(join(root, 'client.js'), 'utf8')
const petjs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')

console.log('豆包通话音频路由\n')

check(!/[^\x00-\x7F]/.test(raw), 'call audio helper 是 ASCII-only（PS 5.1 不串码）')
check(/IPolicyConfig/.test(helper) && /SetDefaultEndpoint/.test(helper), '用 IPolicyConfig 切默认录音设备')
check(/CABLE Output/.test(helper) && /\^CABLE Output/.test(helper), '按 CABLE Output 名字找采集端')
check(/call-audio-backup\.json/.test(helper), '切之前把原默认设备备份到 call-audio-backup.json')
check(/ValidateSet\('set','restore','status'\)/.test(helper), 'helper 支持 set / restore / status')

check(/CALL_AUDIO_PS/.test(idx) && /pet-call-audio\.ps1/.test(idx), 'index.js 接上 call audio helper')
const setAt = idx.indexOf("runCallAudio('set', 'dial')")
const dialAt = idx.indexOf("const p = spawn('powershell.exe', args")
check(setAt > 0 && dialAt > setAt, '拨号前先切音频路由，再拉起豆包')
check(/runCallAudio\('restore', 'call-end'\)/.test(idx), '通话结束（STATE NONE）自动还原')
check(/runCallAudio\('restore', 'dispose'\)/.test(idx), '插件卸载/热重载自动还原')
check(/runCallAudio\('restore', 'startup-stale'\)/.test(idx), '启动时还原上次残留的录音设备')

check(!/Windows「声音 → 录制」/.test(client), '面板不再要求用户手动改 Windows 默认录音')
check(/不用手动改 Windows 默认录音/.test(client), '面板明确写「自动切、挂断还原」')

/* 2026-11-17 追修：通话中她还没念完时，新一句只排队，不 interrupt 砍掉前一句。 */
check(/pendingReply/.test(idx) && /flushPendingCallReply/.test(idx), '豆包说话时算好的回复会排队补说（不整句丢）')
check(/voiceBusyBefore/.test(petjs) && /callLineNow/.test(petjs), '通话新句在她还在念时只排队（不打断前一句）')
check(/reply queued stale/.test(idx), '迟到回复碰上 SPEAKING 也排队补说（不再 reply dropped stale）')
check(/callSelfEcho/.test(idx) && /MSG ignored self/.test(idx) && /PARTIAL ignored self/.test(idx), '她自己的声音回声按 12 字前缀识别（不自问自答）')

/* 真跑一次 status：只读，不改任何设备。 */
try {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperPath, '-Action', 'status'], { encoding: 'utf8', timeout: 15000 }).trim()
  const j = JSON.parse(out.split(/\r?\n/).filter(Boolean).pop())
  check(j && j.ok === true && Array.isArray(j.defaults) && j.defaults.length === 3, 'status 能读出三档默认录音设备')
} catch (e) {
  bad('status 运行失败：' + String(e?.message || e).slice(0, 160))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
console.log('豆包通话音频路由通过。')
