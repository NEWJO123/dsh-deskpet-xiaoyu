/**
 * tools/shot-window.mjs —— 按进程名 + 尺寸条件截某个窗口（日记本/弹幕层等）
 *
 * 跟 shot-pet.mjs 的区别：那个固定找 PetHost 的主窗；
 * 这个可以找任意进程的任意可见窗（比如日记本是 PetHost 进程的第二个窗）。
 *
 * 用法：
 *   node tools/shot-window.mjs <进程名> <最小宽> <输出png> [标题关键字]
 *   node tools/shot-window.mjs PetHost 500 tools/_shot-diary.png
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const [proc, minW, out] = process.argv.slice(2)
if (!proc || !out) {
  console.log('用法：node tools/shot-window.mjs <进程名> <最小宽> <输出png>')
  process.exit(1)
}

const ps = `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class ShotWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
}
"@
[void][ShotWin]::SetProcessDPIAware()
$procs = Get-Process -Name '${proc}' -ErrorAction SilentlyContinue
if (-not $procs) { Write-Output "NO_PROC"; exit 1 }
$target = $procs.Id
$script:best = $null
$script:bestArea = 0
$cb = [ShotWin+EnumProc]{ param($h,$l)
  $p=0; [ShotWin]::GetWindowThreadProcessId($h,[ref]$p) | Out-Null
  if ($target -contains $p -and [ShotWin]::IsWindowVisible($h)) {
    $r = New-Object ShotWin+RECT; [ShotWin]::GetWindowRect($h,[ref]$r) | Out-Null
    $w = $r.R-$r.L; $hh = $r.B-$r.T
    if ($w -ge ${Number(minW) || 300} -and $hh -gt 100) {
      $area = $w * $hh
      if ($area -gt $script:bestArea) { $script:bestArea = $area; $script:best = $r }
    }
  }
  return $true
}
[ShotWin]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
if (-not $script:best) { Write-Output "NO_WINDOW"; exit 1 }
$r = $script:best
$w = $r.R - $r.L; $h = $r.B - $r.T
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, (New-Object System.Drawing.Size $w,$h))
$bmp.Save('${out.replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output ("OK " + $w + "x" + $h + " at " + $r.L + "," + $r.T)
`
const tmp = join(root, 'tools', '_shotwin.ps1')
writeFileSync(tmp, ps, 'utf8')
try {
  console.log(execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' }).trim())
  console.log('saved: ' + out)
} catch (e) {
  console.error('failed: ' + (e.stdout || e.message))
  process.exitCode = 1
} finally {
  try { unlinkSync(tmp) } catch { }
}
