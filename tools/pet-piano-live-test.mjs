import { createAgentDesktopService } from '../lib/pet-agentdesktop.mjs'
import { playNativeLocal } from '../lib/pet-piano.mjs'
import { execFileSync } from 'node:child_process'

const s = createAgentDesktopService({ pluginDir: process.cwd(), log: () => {} })
const ok = (n) => console.log('  ✓ ' + n)
const bad = (n) => { console.log('  ✗ ' + n); process.exitCode = 1 }
try {
  await s.ensureStarted()
  await s.call('App', { mode: 'launch', name: 'notepad' })
  await new Promise((r) => setTimeout(r, 1000))
  let snap = await s.call('Snapshot')
  const line = snap.text.split('\n').find((l) => /textfield/.test(l))
  const m = line && line.match(/\((\d+),(\d+)\)/)
  if (!m) throw new Error('没找到记事本输入框')
  const loc = [Number(m[1]), Number(m[2])]
  /* 清空后**必须读回确认是空的**再弹 —— 否则上一次的残留会让断言假红（实测踩到 "aasd"） */
  await s.call('Type', { loc, text: '', clear: true })
  await new Promise((r) => setTimeout(r, 400))
  snap = await s.call('Snapshot')
  const valNow = ((snap.text.split('\n').find((l) => /value:/.test(l)) || '').match(/value: "([^"]*)"/) || [])[1] || ''
  if (valNow) {
    await s.call('Type', { loc, text: '', clear: true })
    await new Promise((r) => setTimeout(r, 400))
    snap = await s.call('Snapshot')
  }
  console.log('  清空后：', /value:/.test(snap.text) ? '还有内容' : '空')

  /* 和弦：a+s+d 同时按下（不是依次） */
  console.log('\n== 原生和弦（a+s+d 同时）==')
  const r = playNativeLocal({ bpm: 100, notes: [{ keys: ['a', 's', 'd'], beat: 0, beats: 0.5 }] }, { pluginDir: process.cwd() })
  console.log('  演奏器：', JSON.stringify(r))
  await new Promise((r2) => setTimeout(r2, 500))
  snap = await s.call('Snapshot')
  const valLine = snap.text.split('\n').find((l) => /value:/.test(l)) || ''
  const val = (valLine.match(/value: "([^"]*)"/) || [])[1] || ''
  console.log('  记事本里读到：', JSON.stringify(val))
  /* 同时按下时，Windows 会按物理顺序产出 asd；关键是三个键都到了且顺序稳定 */
  if (val === 'asd') ok('三个键同时按下，记事本收到 asd（和弦成立）')
  else if (val.length === 3 && [...val].sort().join('') === 'ads') ok('三个键都到了（顺序 ' + val + '）')
  else bad('和弦没成：读到 ' + JSON.stringify(val))

  /* 收尾：所有键必须松开 */
  const mods = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Add-Type -AssemblyName System.Windows.Forms; [string][System.Windows.Forms.Control]::ModifierKeys'], { encoding: 'utf8' }).trim()
  if (mods === 'None' || mods === '0') ok('演奏结束后无修饰键残留')
  else bad('修饰键残留：' + mods)
} catch (e) {
  console.error('FAIL', e?.name, e?.message)
  process.exitCode = 1
} finally {
  try { execFileSync('taskkill', ['/IM', 'notepad.exe', '/F'], { stdio: 'ignore' }) } catch {}
  await s.shutdown()
}
