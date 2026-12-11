$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
# 2026-11-29: actually CLOSE Doubao's call window.
#
# Why this exists: the host's /pet/call/hangup used to only stop our own watcher
# and state - it never hung up the call itself. The Doubao call window stayed
# open, its session lingered, and the NEXT dial got closed by Doubao within a
# second or two (real-call symptom: "must restart Doubao before every call").
#
# The window exposes no hang-up button through UIA (only images / a canvas), so
# the only reliable way is to close the window itself (same as clicking X).
# That is what the user does by hand, and it ends the call properly.
#
# Output: one line, CLOSED / STILL-OPEN / NO-WINDOW
# NOTE: keep this file pure ASCII. PowerShell 5.1 reads a BOM-less script as
# ANSI/GBK; non-ASCII text here gets mangled and can even break parsing.
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class CWH {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static IntPtr Find(string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      StringBuilder sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      if (sb.ToString() == title) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$title = -join ([char[]](0x548C,0x8C46,0x5305,0x8BED,0x97F3,0x901A,0x8BDD))
$WM_CLOSE = 0x0010

$hwnd = [CWH]::Find($title)
if ($hwnd -eq [IntPtr]::Zero) {
  [Console]::Out.WriteLine('NO-WINDOW')
  exit 0
}
[void][CWH]::PostMessage($hwnd, $WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 250
  if ([CWH]::Find($title) -eq [IntPtr]::Zero) {
    [Console]::Out.WriteLine('CLOSED')
    exit 0
  }
}
# Second try (some Chromium windows ignore the first WM_CLOSE while busy).
$hwnd = [CWH]::Find($title)
if ($hwnd -ne [IntPtr]::Zero) {
  [void][CWH]::PostMessage($hwnd, $WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 250
    if ([CWH]::Find($title) -eq [IntPtr]::Zero) {
      [Console]::Out.WriteLine('CLOSED')
      exit 0
    }
  }
}
[Console]::Out.WriteLine('STILL-OPEN')
exit 0
