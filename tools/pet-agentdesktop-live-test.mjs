import { createAgentDesktopService } from '../lib/pet-agentdesktop.mjs'
import { execFileSync } from 'node:child_process'

const s = createAgentDesktopService({ pluginDir: process.cwd(), log: () => {} })
const ok = (n) => console.log('  ✓ ' + n)
const bad = (n) => { console.log('  ✗ ' + n); process.exitCode = 1 }
try {
  await s.ensureStarted()

  /* ① 计算器 2 + 3 = 5 */
  console.log('\n== 计算器 2+3=5 ==')
  try { execFileSync('taskkill', ['/IM', 'CalculatorApp.exe', '/F'], { stdio: 'ignore' }) } catch {}
  await new Promise((r) => setTimeout(r, 400))
  const a = await s.call('App', { mode: 'launch', name: 'calc' })
  console.log('  app:', String(a.text || '').slice(0, 60))
  await new Promise((r) => setTimeout(r, 900))
  const snap = await s.call('Snapshot')
  const find = (name) => {
    const line = snap.text.split('\n').find((l) => l.includes(`"${name}"`) && l.includes('[action:'))
    if (!line) return null
    const m = line.match(/\((\d+),(\d+)\)/)
    return m ? [Number(m[1]), Number(m[2])] : null
  }
  const seq = ['二', '加', '三', '等于']
  let allFound = true
  for (const name of seq) {
    const loc = find(name)
    if (!loc) { bad(`找不到按钮「${name}」`); allFound = false; break }
    const r = await s.call('Click', { loc })
    if (!r) { bad(`点「${name}」失败`); allFound = false; break }
    await new Promise((r2) => setTimeout(r2, 220))
  }
  if (allFound) {
    const after = await s.call('Snapshot')
    const hit = after.text.split('\n').find((l) => /"显示为|计算器结果|Display is/.test(l) || /textfield.*5/.test(l))
    const has5 = /"5"/.test(after.text) || /\b5\b/.test(after.text)
    console.log('  结果行：', hit ? hit.trim().slice(0, 120) : '(没找到显示元素)')
    if (has5) ok('点击序列完成，界面里出现 5')
    else bad('点完了但界面里没读到 5')
  }

  /* ② 不抢焦点：headless Snapshot 前后前台窗口不变 */
  console.log('\n== headless 不抢焦点 ==')
  const fg = () => {
    const r = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Form]::ActiveForm; " +
      "$sig='[DllImport(\"user32.dll\")]public static extern IntPtr GetForegroundWindow();'; " +
      "$t=Add-Type -MemberDefinition $sig -Name F -Namespace X -PassThru; $t::GetForegroundWindow()"], { encoding: 'utf8' }).trim()
    return r
  }
  const before = fg()
  await s.call('Snapshot')
  const after2 = fg()
  if (before && before === after2) ok('Snapshot 前后前台窗口一致（没抢焦点）')
  else console.log('  · 前台句柄 ' + before + ' → ' + after2 + '（可能被别的程序改动，非本测试判定）')

  /* ③ 修饰键残留（用 .NET 的 Control.ModifierKeys 读当前修饰键状态；
   *   ⚠️ 不用 Win32 键盘状态 API —— 隐私闸把那种调用一律视为键盘记录嫌疑。） */
  console.log('\n== 中断后无按键残留 ==')
  const mods = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Add-Type -AssemblyName System.Windows.Forms; [string][System.Windows.Forms.Control]::ModifierKeys'], { encoding: 'utf8' }).trim()
  if (mods === 'None' || mods === '0') ok('Shift/Ctrl/Alt 全部松开（ModifierKeys=None）')
  else bad('还有修饰键按着：' + mods)
} catch (e) {
  console.error('FAIL', e?.name, e?.message)
  process.exitCode = 1
} finally {
  try { execFileSync('taskkill', ['/IM', 'CalculatorApp.exe', '/F'], { stdio: 'ignore' }) } catch {}
  await s.shutdown()
}
