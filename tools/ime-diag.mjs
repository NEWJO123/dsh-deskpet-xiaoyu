/**
 * tools/ime-diag.mjs —— 输入法为什么打不了中文：现场诊断
 *
 * ## 症状
 *   点小鱼输入框，只能打英文；必须先点一下 DSH 才能打中文。
 *   英文能打 ⇒ 键盘事件确实进了 WebView2；中文打不了 ⇒ **IME 没挂上**。
 *
 * ## 这个脚本查什么（对应 IME 工作的三个必要条件）
 *   ① 窗口是不是真前台（GetForegroundWindow）
 *   ② 前台线程的**焦点窗口**是谁（GetGUIThreadInfo.hwndFocus）
 *      —— IME 是挂在"有焦点的那个 HWND"上的，不是挂在进程上
 *   ③ 那个焦点窗口有没有 IME 上下文（ImmGetContext / ImmGetDefaultIMEWnd）
 *   ④ 主窗的扩展样式（NOACTIVATE / TOOLWINDOW / LAYERED 各自会挡掉什么）
 *
 * 用法：node tools/ime-diag.mjs
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const ps = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class ImeDiag {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO g);
  [DllImport("user32.dll")] public static extern long GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("imm32.dll")] public static extern IntPtr ImmGetContext(IntPtr h);
  [DllImport("imm32.dll")] public static extern bool ImmReleaseContext(IntPtr h, IntPtr c);
  [DllImport("imm32.dll")] public static extern IntPtr ImmGetDefaultIMEWnd(IntPtr h);
  [DllImport("imm32.dll")] public static extern bool ImmIsIME(IntPtr hkl);
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint tid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public int cbSize; public int flags;
    public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret;
    public RECT rcCaret;
  }
}
"@
[void][ImeDiag]::SetProcessDPIAware()

function Describe([IntPtr]$h, [string]$tag) {
  if ($h -eq [IntPtr]::Zero) { Write-Output ("$tag = (null)"); return }
  $cls = New-Object System.Text.StringBuilder 256
  [void][ImeDiag]::GetClassNameW($h, $cls, 256)
  $txt = New-Object System.Text.StringBuilder 256
  [void][ImeDiag]::GetWindowTextW($h, $txt, 256)
  $pid2 = 0; [void][ImeDiag]::GetWindowThreadProcessId($h, [ref]$pid2)
  $ex = [ImeDiag]::GetWindowLongPtr($h, -20)
  $ctx = [ImeDiag]::ImmGetContext($h)
  $def = [ImeDiag]::ImmGetDefaultIMEWnd($h)
  $r = New-Object ImeDiag+RECT; [void][ImeDiag]::GetWindowRect($h, [ref]$r)
  $ctxTxt = if ($ctx -eq [IntPtr]::Zero) { "NULL(没有 IME 上下文)" } else { "OK(" + $ctx + ")" }
  Write-Output ("$tag hwnd=" + $h + " pid=" + $pid2 + " class=" + $cls.ToString() + " title=" + $txt.ToString())
  Write-Output ("     ex=0x" + $ex.ToString("X8") + " NOACTIVATE=" + (($ex -band 0x08000000) -ne 0) + " TOOLWIN=" + (($ex -band 0x00000080) -ne 0) + " LAYERED=" + (($ex -band 0x00080000) -ne 0))
  Write-Output ("     ImmGetContext=" + $ctxTxt + "  ImmGetDefaultIMEWnd=" + $def + "  rect=" + $r.L + "," + $r.T + "," + $r.R + "," + $r.B)
  if ($ctx -ne [IntPtr]::Zero) { [void][ImeDiag]::ImmReleaseContext($h, $ctx) }
}

$fg = [ImeDiag]::GetForegroundWindow()
$fgPid = 0
$fgTid = [ImeDiag]::GetWindowThreadProcessId($fg, [ref]$fgPid)
Write-Output ("FOREGROUND hwnd=" + $fg + " pid=" + $fgPid + " tid=" + $fgTid)
Describe $fg "  fg"

$g = New-Object ImeDiag+GUITHREADINFO
$g.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($g)
$ok = [ImeDiag]::GetGUIThreadInfo($fgTid, [ref]$g)
Write-Output ("GUIThreadInfo ok=" + $ok + " flags=" + $g.flags)
Describe $g.hwndActive "  active"
Describe $g.hwndFocus "  focus"
Describe $g.hwndCaret "  caret"

$kbd = [ImeDiag]::GetKeyboardLayout($fgTid)
Write-Output ("KeyboardLayout=0x" + $kbd.ToString("X8") + "  IsIME=" + [ImeDiag]::ImmIsIME($kbd))

# 找到 PetHost 的主窗和它的所有子窗
$procs = Get-Process -Name PetHost -ErrorAction SilentlyContinue
if ($procs) {
  $target = $procs.Id
  Write-Output ("--- PetHost pid=" + ($target -join ',') + " ---")
  $script:petMain = [IntPtr]::Zero
  # 主窗 = 子进程里最大的可见窗（用 Get-Process MainWindowHandle 也行）
  foreach ($p in $procs) { if ($p.MainWindowHandle -ne [IntPtr]::Zero) { $script:petMain = $p.MainWindowHandle } }
  Describe $script:petMain "  petmain"
  $cb = [ImeDiag+EnumProc]{ param($h,$l)
    if ([ImeDiag]::IsWindowVisible($h)) { Describe $h "  child" }
    return $true
  }
  [void][ImeDiag]::EnumChildWindows($script:petMain, $cb, [IntPtr]::Zero)
}
`

const tmp = join(root, 'tools', '_imediag.ps1')
writeFileSync(tmp, ps, 'utf8')
try {
  console.log(execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' }).trim())
} catch (e) {
  console.error('diag failed: ' + (e.stdout || e.message))
} finally {
  try { unlinkSync(tmp) } catch { }
}
