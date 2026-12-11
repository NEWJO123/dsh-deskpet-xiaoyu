/**
 * tools/ime-mode-probe.mjs —— 查 IME 的「中/英转换模式」
 *
 * ⚠️ 2026-11-10 第一版写错了：把 C# 的 `const` 写在了 PowerShell 层，
 *    于是 $conv 一直是 0，打印出"既不是中文也不是英文"的假结果。
 *    这里修好：常量用 PowerShell 变量，C# 只管 P/Invoke。
 *
 * 用法：node tools/ime-mode-probe.mjs
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const ps = `
$WM_IME_CONTROL = 0x02D3
$IMC_GETCONVERSIONMODE = 0x0001

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class IMP3 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO g);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr wp, IntPtr lp);
  [DllImport("imm32.dll")] public static extern IntPtr ImmGetDefaultIMEWnd(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint tid);
  [DllImport("imm32.dll")] public static extern bool ImmIsIME(IntPtr hkl);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public int cbSize; public int flags;
    public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret;
    public RECT rcCaret;
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
}
"@
[void][IMP3]::SetProcessDPIAware()

function Mode([IntPtr]$h, [string]$tag) {
  if ($h -eq [IntPtr]::Zero) { Write-Output "$tag (null)"; return }
  $imeWnd = [IMP3]::ImmGetDefaultIMEWnd($h)
  $conv = -1
  if ($imeWnd -ne [IntPtr]::Zero) {
    $r = [IMP3]::SendMessage($imeWnd, $WM_IME_CONTROL, [IntPtr]$IMC_GETCONVERSIONMODE, [IntPtr]::Zero)
    $conv = [int]$r.ToInt64()
  }
  $native = (($conv -band 1) -ne 0)
  $alpha = (($conv -band 8) -ne 0)
  Write-Output ("$tag hwnd=" + $h + " imeWnd=" + $imeWnd + " convMode=0x" + $conv.ToString("X4") + " NATIVE=" + $native + " ALPHANUMERIC=" + $alpha)
}

$fg = [IMP3]::GetForegroundWindow()
$fgPid = 0
$fgTid = [IMP3]::GetWindowThreadProcessId($fg, [ref]$fgPid)
$kbd = [IMP3]::GetKeyboardLayout($fgTid)
Write-Output ("foreground pid=" + $fgPid + " tid=" + $fgTid + " kbd=0x" + $kbd.ToString("X8") + " IsIME=" + [IMP3]::ImmIsIME($kbd))
Mode $fg "fg"
$g = New-Object IMP3+GUITHREADINFO
$g.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($g)
[void][IMP3]::GetGUIThreadInfo($fgTid, [ref]$g)
Mode $g.hwndFocus "focus"

# 对比 DSH（正常 Chromium 窗）
$script:dsh = [IntPtr]::Zero
$petId = (Get-Process PetHost -ErrorAction SilentlyContinue).Id
$cb = [IMP3+EnumProc]{ param($h,$l)
  $sb = New-Object System.Text.StringBuilder 128
  [void][IMP3]::GetClassNameW($h,$sb,128)
  if ($sb.ToString() -eq 'Chrome_WidgetWin_1' -and [IMP3]::IsWindowVisible($h)) {
    $pp=0; [IMP3]::GetWindowThreadProcessId($h,[ref]$pp) | Out-Null
    if ($petId -notcontains $pp) { $script:dsh = $h }
  }
  return $true
}
[IMP3]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
if ($script:dsh -ne [IntPtr]::Zero) { Mode $script:dsh "dsh(normal)" } else { Write-Output "dsh not found" }
`

const tmp = join(root, 'tools', '_imemode.ps1')
writeFileSync(tmp, ps, 'utf8')
try {
  console.log(execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' }).trim())
} catch (e) {
  console.error('probe failed: ' + (e.stdout || e.message))
} finally {
  try { unlinkSync(tmp) } catch { }
}
