$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class CW {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public static IntPtr FindWindowByTitle(string title) {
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
$speakTag = -join ([char[]](0x6253,0x65AD,0x8C46,0x5305))
$listenTag = -join ([char[]](0x6B63,0x5728,0x542C))
$idleTag = -join ([char[]](0x8BF7,0x5F00,0x59CB,0x8BF4,0x8BDD))
$copyTag = -join ([char[]](0x590D,0x5236))
$placeholderTag = -join ([char[]](0x56DE,0x7B54,0x5B57,0x5E55))
$lastLine = ''
$lastState = ''
$primed = $false
$lastEmitted = ''
$pendingLine = ''
$pendingAt = Get-Date
$hadWindow = $false
# 2026-11-14: stream the growing subtitle while Doubao is speaking so the host
# can pre-think its reply during natural pauses (PARTIAL lines, rate-limited).
$lastPartial = ''
$lastPartialAt = Get-Date

# Pull only text nodes from one UIA element. Chromium may expose the tree
# directly in this external PowerShell process; the legacy process/root
# search remains as a fallback below.
function Get-WinTexts($win) {
  $out = @()
  if (-not $win) { return $out }
  try {
    $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($e in $all) {
      try {
        if ($e.Current.ControlType.ProgrammaticName -eq 'ControlType.Text') {
          $n = [string]$e.Current.Name
          if ($n) { $out += $n }
        }
      } catch { }
    }
  } catch { }
  return $out
}

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $hwnd = [CW]::FindWindowByTitle($title)
  if ($hwnd -eq [IntPtr]::Zero) {
    if ($hadWindow) {
      $hadWindow = $false
      $lastState = ''
      $pendingLine = ''
      [Console]::Out.WriteLine("STATE`tNONE")
      [Console]::Out.Flush()
    }
    Start-Sleep -Milliseconds 400
    continue
  }
  $hadWindow = $true
  $texts = @()
  $first = ''
  $win = $null
  try { $win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd) } catch { }
  if ($win) { $texts = @(Get-WinTexts $win) }
  # Fallback: some Chromium builds return no descendants from FromHandle.
  if ($texts.Count -eq 0) {
    $win = $null
    foreach ($proc in Get-Process Doubao -ErrorAction SilentlyContinue) {
      $pidCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $proc.Id)
      $wins = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $pidCond)
      foreach ($w in $wins) {
        try { if ($w.Current.Name -eq $title) { $win = $w; break } } catch { }
      }
      if ($win) { break }
    }
    if ($win) { $texts = @(Get-WinTexts $win) }
  }
  if ($texts.Count -gt 0) { $first = [string]$texts[0] }

  <# 2026-11-29 real-call probe (22:18-22:19): this Doubao build has NO
     "interrupt Doubao" button in the call window.
       while it speaks : only 2 text nodes [greeting, subtitle]
       while it listens: 4 text nodes [listening..., greeting, subtitle, copy]
     The old code decided SPEAKING from `$texts[0] -eq $speakTag`, so SPEAKING
     was NEVER detected on this build => no PARTIAL => the host could not
     pre-compute the reply nor pre-synthesize audio (that is why a reply took
     2118ms to start on the 22:12 call).
     Now: keep using the button when it exists; otherwise treat "no listening
     marker present" as SPEAKING.
     NOTE: keep this file pure ASCII. PowerShell 5.1 reads a BOM-less script as
     ANSI/GBK, so non-ASCII text here gets mangled and can even close this
     block comment early. That is also why every Chinese tag below is built
     from [char] codes instead of being written literally. #>
  if ($texts.Count -gt 0) {
    $hasSpeak = $false
    $hasListen = $false
    foreach ($t in $texts) {
      if ($t -eq $speakTag) { $hasSpeak = $true }
      elseif ($t.StartsWith($listenTag) -or $t -eq $idleTag) { $hasListen = $true }
    }
    $state = ''
    if ($hasSpeak) { $state = 'SPEAKING' }
    elseif ($hasListen) { $state = 'LISTENING' }
    elseif ($first) { $state = 'SPEAKING' }   # no listening marker and there is text => it is speaking
  } else {
    $state = ''
  }
  if ($state -and $state -ne $lastState) {
    $lastState = $state
    if ($state -ne 'LISTENING') { $pendingLine = '' }
    # New utterance: Doubao's subtitle appears complete at once when it starts
    # speaking, so reset the partial tracker to guarantee this one is streamed.
    $lastPartial = ''
    [Console]::Out.WriteLine("STATE`t$state")
    [Console]::Out.Flush()
  }

  if ($texts.Count -gt 0) {
    $cand = @($texts | Where-Object {
      $_ -ne $speakTag -and $_ -notlike ($listenTag + '*') -and $_ -ne $idleTag -and $_ -ne $copyTag -and $_ -notlike ($placeholderTag + '*')
    })
    if ($cand.Count -gt 0) {
      $line = [string]$cand[$cand.Count - 1]
      # While Doubao is speaking the subtitle grows: stream it as PARTIAL
      # (rate-limited to one line per 600ms) so the host can pre-compute.
      if ($state -eq 'SPEAKING' -and $line -ne $lastPartial -and ((Get-Date) - $lastPartialAt).TotalMilliseconds -ge 600) {
        $lastPartial = $line
        $lastPartialAt = Get-Date
        [Console]::Out.WriteLine("PARTIAL`t$line")
        [Console]::Out.Flush()
      }
      if (-not $primed) {
        $primed = $true
        $lastEmitted = $line
      } elseif ($state -eq 'LISTENING' -and $line -ne $lastEmitted) {
        # Doubao grows a subtitle while speaking; require 700ms stable so one
        # utterance is not split into several messages.
        if ($line -ne $pendingLine) {
          $pendingLine = $line
          $pendingAt = Get-Date
        } elseif (((Get-Date) - $pendingAt).TotalMilliseconds -ge 700) {
          $lastEmitted = $line
          $pendingLine = ''
          [Console]::Out.WriteLine("MSG`t$line")
          [Console]::Out.Flush()
        }
      }
    }
  }
  Start-Sleep -Milliseconds 300
}
