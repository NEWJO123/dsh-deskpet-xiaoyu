/**
 * tools/click-pet.mjs —— 往桌宠身体上发一次**真实鼠标点击**（左/右键）
 *
 * ## 为什么需要真机点击
 *   页面的排障通道（pet-test.txt）会被宿主独占文件句柄，
 *   有时写不进去、或与上一条相同被防重放丢弃。
 *   而"右键菜单到底弹不弹得出来"这种事，**只能靠真的点一下**才算验收。
 *
 * ## 实现要点（都是踩过的坑）
 *   · 先 SetProcessDPIAware()，否则坐标按 DIP 算会差 1.8 倍；
 *   · 只 SetCursorPos 常常不产生 mousemove ⇒ 必须再发一次相对 mouse_event，
 *     WebView2 才会收到移动、命中测试才进得去；
 *   · 右键 = rightdown(0x0008) + rightup(0x0010)。
 *
 * 用法：
 *   node tools/click-pet.mjs             → 右键
 *   node tools/click-pet.mjs left        → 左键
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const which = (process.argv[2] || 'right').toLowerCase() === 'left' ? 'left' : 'right'

const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ClickPet {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, IntPtr e);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
}
"@
[void][ClickPet]::SetProcessDPIAware()
$target = (Get-Process PetHost -ErrorAction SilentlyContinue).Id
if (-not $target) { Write-Output "NO_PETHOST"; exit 1 }
$script:found = $null
$cb = [ClickPet+EnumProc]{ param($h,$l)
  $p=0; [ClickPet]::GetWindowThreadProcessId($h,[ref]$p) | Out-Null
  if ($target -contains $p -and [ClickPet]::IsWindowVisible($h)) {
    $r = New-Object ClickPet+RECT; [ClickPet]::GetWindowRect($h,[ref]$r) | Out-Null
    if (($r.R-$r.L) -gt 300) { $script:found = $r }
  }
  return $true
}
[ClickPet]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
if (-not $script:found) { Write-Output "NO_WINDOW"; exit 1 }
$r = $script:found
# 人物在窗口里的位置：左右各留 BubbleWiden(140DIP)，上面留 BubbleBand(290DIP)
$k = ($r.R - $r.L) / 520.0
$cx = $r.L + [int](($r.R - $r.L) / 2)
$cy = $r.T + [int]((290 + 120) * $k)
[void][ClickPet]::SetCursorPos($cx, $cy)
Start-Sleep -Milliseconds 120
# 相对移动一像素：让 WebView2 真的收到一次 mousemove
[ClickPet]::mouse_event(0x0001, 1, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 60
[ClickPet]::mouse_event(0x0001, -1, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 160
if ('${which}' -eq 'left') {
  [ClickPet]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [ClickPet]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
} else {
  [ClickPet]::mouse_event(0x0008, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [ClickPet]::mouse_event(0x0010, 0, 0, 0, [IntPtr]::Zero)
}
Write-Output ("CLICK " + '${which}' + " at " + $cx + "," + $cy)
`
const tmp = join(root, 'tools', '_click.ps1')
writeFileSync(tmp, ps, 'utf8')
try {
  console.log(execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' }).trim())
} catch (e) {
  console.error('click failed: ' + (e.stdout || e.message))
  process.exitCode = 1
} finally {
  try { unlinkSync(tmp) } catch { }
}
