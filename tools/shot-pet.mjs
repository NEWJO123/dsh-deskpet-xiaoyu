/**
 * tools/shot-pet.mjs —— 截 PetHost 窗口（真机验收用）
 *
 * ## 为什么要有这个脚本
 *   窗口是**分层透明窗**，普通截图工具截到的是桌面（她的身体是 alpha 合成出来的）。
 *   必须：SetProcessDPIAware() → EnumWindows 找 PetHost 那个可见窗口
 *   （宽 > 300 的那个，hwnd 每次重启都变）→ CopyFromScreen 那块矩形。
 *
 * ## 为什么用 node 而不是 PowerShell
 *   2026-11-10 踩到：PowerShell 的 `Set-Content` 会把 UTF-8 中文写坏
 *   （PS 5.1 按 GBK 读），内联中文脚本同样会被控制台代码页转码。
 *   ⇒ 凡是带中文的，一律走 node 文件，不经过 shell。
 *
 * 用法：
 *   node tools/shot-pet.mjs                  → tools/_shot.png
 *   node tools/shot-pet.mjs out.png          → 指定输出
 *   node tools/shot-pet.mjs out.png 800 900  → 指定输出 + 额外裁切尺寸
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = process.argv[2] || join(root, 'tools', '_shot.png')

/* 用 PowerShell 只做"调 Win32 + 存 PNG"这件纯二进制的事，
   脚本本身**不含中文**（中文只在注释里，不进命令字符串）。 */
const ps = `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ShotW {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
}
"@
[void][ShotW]::SetProcessDPIAware()
$target = (Get-Process PetHost -ErrorAction SilentlyContinue).Id
if (-not $target) { Write-Output "NO_PETHOST"; exit 1 }
$script:found = $null
$cb = [ShotW+EnumProc]{ param($h,$l)
  $p=0; [ShotW]::GetWindowThreadProcessId($h,[ref]$p) | Out-Null
  if ($target -contains $p -and [ShotW]::IsWindowVisible($h)) {
    $r = New-Object ShotW+RECT; [ShotW]::GetWindowRect($h,[ref]$r) | Out-Null
    if (($r.R-$r.L) -gt 300) { $script:found = $r }
  }
  return $true
}
[ShotW]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
if (-not $script:found) { Write-Output "NO_WINDOW"; exit 1 }
$r = $script:found
$w = $r.R - $r.L; $h = $r.B - $r.T
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, (New-Object System.Drawing.Size $w,$h))
$bmp.Save('${out.replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output ("OK " + $w + "x" + $h + " at " + $r.L + "," + $r.T)
`

const tmp = join(root, 'tools', '_shot.ps1')
writeFileSync(tmp, ps, 'utf8')
try {
  const r = execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' })
  console.log(r.trim())
  console.log('saved: ' + out)
} catch (e) {
  console.error('shot failed: ' + (e.stdout || e.message))
  process.exitCode = 1
} finally {
  try { unlinkSync(tmp) } catch { }
}
