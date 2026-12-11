param([switch]$Restart)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class PD {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
}
"@
[PD]::SetProcessDPIAware() | Out-Null
$doubaoName = -join ([char[]](0x8C46,0x5305))
$titleCall = -join ([char[]](0x548C,0x8C46,0x5305,0x8BED,0x97F3,0x901A,0x8BDD))
$startAt = Get-Date
function Emit($s) { [Console]::Out.WriteLine($s); [Console]::Out.Flush() }
function Step($name) { Emit ("STEP`t$name`t" + [int]((Get-Date) - $startAt).TotalMilliseconds) }

function Get-DoubaoExe {
  $cands = @()
  try {
    $cmd = (Get-ItemProperty 'HKCU:\Software\Classes\doubaoapp\shell\open\command' -ErrorAction SilentlyContinue).'(default)'
    if ($cmd -match '"([^"]*Doubao\.exe)"') { $cands += $matches[1] }
  } catch { }
  foreach ($root in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\Doubao.exe',
                     'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\Doubao.exe')) {
    try {
      $p = (Get-ItemProperty $root -ErrorAction SilentlyContinue).'(default)'
      if ($p) { $cands += ($p.Trim('"')) }
    } catch { }
  }
  foreach ($k in @('HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
                   'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
                   'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
    $items = Get-ItemProperty $k -ErrorAction SilentlyContinue
    foreach ($it in $items) {
      if ($it.DisplayName -and ($it.DisplayName -match "Doubao|$doubaoName")) {
        if ($it.DisplayIcon -and ($it.DisplayIcon -match '^"?([^"]*Doubao\.exe)')) { $cands += $matches[1] }
        if ($it.InstallLocation) {
          $cands += (Join-Path $it.InstallLocation 'Doubao.exe')
          $cands += (Join-Path $it.InstallLocation 'app\Doubao.exe')
        }
      }
    }
  }
  $menuRoots = @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs")
  $shell = New-Object -ComObject WScript.Shell
  foreach ($mr in $menuRoots) {
    Get-ChildItem $mr -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "Doubao|$doubaoName" } | ForEach-Object {
      try { $sc = $shell.CreateShortcut($_.FullName); if ($sc.TargetPath -and $sc.TargetPath -match 'Doubao\.exe$') { $cands += $sc.TargetPath } } catch { }
    }
  }
  $roots = @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}, "$env:USERPROFILE\AppData\Local\Programs")
  foreach ($r in $roots) {
    foreach ($d in @('Doubao', 'doubao', $doubaoName)) {
      $base = Join-Path $r $d
      $cands += (Join-Path $base 'Doubao.exe')
      $cands += (Join-Path $base 'app\Doubao.exe')
    }
  }
  $valid = @($cands | Where-Object { $_ -and (Test-Path $_) -and ($_ -match 'Doubao\.exe$') } | Select-Object -Unique)
  if (-not $valid.Count) { return $null }
  # Prefer the install-root launcher; app\Doubao.exe does not start on its own
  # on this build (it expects the launcher's environment).
  $preferred = @($valid | Where-Object { $_ -notmatch '\\app\\Doubao\.exe$' })
  if ($preferred.Count) { return $preferred[0] }
  return $valid[0]
}

function Close-Doubao {
  $ps = @(Get-Process Doubao -ErrorAction SilentlyContinue)
  foreach ($p in $ps) { try { [void]$p.CloseMainWindow() } catch { } }
  Start-Sleep -Milliseconds 800
  # Kill the whole tree. Chromium helpers can outlive the launcher and hold
  # the singleton lock; Stop-Process alone leaves those helpers behind.
  & taskkill.exe /F /IM Doubao.exe /T 2>$null | Out-Null
  for ($i = 0; $i -lt 40; $i++) {
    if (-not (Get-Process Doubao -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 200
  }
}

function Find-VisibleWindow($titleLike, $classLike, $timeoutMs, $excludeLike = '') {
  $deadline = (Get-Date).AddMilliseconds($timeoutMs)
  while ((Get-Date) -lt $deadline) {
    $script:hit = [IntPtr]::Zero
    $cb = [PD+EnumProc]{
      param($h, $p)
      if ([PD]::IsWindowVisible($h)) {
        $sb = New-Object System.Text.StringBuilder 512
        [void][PD]::GetWindowText($h, $sb, 512)
        $cn = New-Object System.Text.StringBuilder 256
        [void][PD]::GetClassName($h, $cn, 256)
        $title = $sb.ToString()
        if ($title -match $titleLike -and (!$classLike -or $cn.ToString() -match $classLike) -and (!$excludeLike -or $title -notmatch $excludeLike)) {
          $script:hit = $h
          return $false
        }
      }
      return $true
    }
    [PD]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
    if ($script:hit -ne [IntPtr]::Zero) { return $script:hit }
    Start-Sleep -Milliseconds 200
  }
  return [IntPtr]::Zero
}

function Find-Element($root, $name, $timeoutMs) {
  $deadline = (Get-Date).AddMilliseconds($timeoutMs)
  $btnCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  while ((Get-Date) -lt $deadline) {
    try {
      $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btnCond)
      $fallback = $null
      foreach ($e in $all) {
        try {
          $nm = [string]$e.Current.Name
          if ($nm -eq $name -or $nm.StartsWith($name)) { return $e }
        } catch { }
      }
      # Some builds expose 打电话/查看全部 as ListItem/Hyperlink — fallback only after buttons.
      if (-not $fallback) {
        $all2 = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($e in $all2) {
          try {
            $nm = [string]$e.Current.Name
            $ct = $e.Current.ControlType.ProgrammaticName
            if (($nm -eq $name -or $nm.StartsWith($name)) -and $ct -match 'ListItem|Hyperlink|MenuItem') { return $e }
          } catch { }
        }
      }
    } catch { }
    Start-Sleep -Milliseconds 100
  }
  return $null
}

function Click-Element($e) {
  if (-not $e) { return $false }
  try {
    $pat = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) { $pat.Invoke(); return $true }
  } catch { }
  try {
    $pat = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pat)) { $pat.Select(); return $true }
  } catch { }
  try {
    $r = $e.Current.BoundingRectangle
    if ($r.Width -gt 1 -and $r.Height -gt 1) {
      $x = [int]($r.X + $r.Width / 2); $y = [int]($r.Y + $r.Height / 2)
      [PD]::SetCursorPos($x, $y) | Out-Null
      Start-Sleep -Milliseconds 60
      [PD]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
      Start-Sleep -Milliseconds 60
      [PD]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
      return $true
    }
  } catch { }
  return $false
}

function Click-ByName($root, $name, $timeoutMs) {
  $e = Find-Element $root $name $timeoutMs
  if (-not $e) { return $false }
  return (Click-Element $e)
}

if ($Restart) { Close-Doubao; Step 'doubao-closed' }

# 2026-11-14: if the call window already exists, ADOPT it and never click
# "new chat / call" again (owner: dialing twice must not open extra pages).
# Explicit -Restart is the only way to force a fresh call.
if (-not $Restart) {
  $existingCall = Find-VisibleWindow $titleCall 'Chrome_WidgetWin_1' 800
  if ($existingCall -ne [IntPtr]::Zero) {
    Step 'already-in-call'
    Emit "OK`t0"
    exit 0
  }
}

$exe = Get-DoubaoExe
if (-not $exe) { Emit "ERROR`tDoubao.exe not found"; exit 1 }
Emit "EXE`t$exe"
$running = @(Get-Process Doubao -ErrorAction SilentlyContinue)
if (-not $running.Count) {
  # A just-killed Chromium app can still hold its singleton lock for a moment.
  # Launch can silently exit if we start too early; retry a couple of times.
  # Some installs expose only app\Doubao.exe; keep both launch candidates.
  $launchCandidates = @($exe)
  $appExe = Join-Path (Split-Path $exe -Parent) 'app\Doubao.exe'
  if (Test-Path $appExe) { $launchCandidates += $appExe }
  $launched = $null
  for ($round = 0; $round -lt 2 -and -not $launched; $round++) {
    foreach ($cand in $launchCandidates) {
      if (-not (Test-Path $cand)) { continue }
      Start-Process -FilePath $cand -WorkingDirectory (Split-Path $cand -Parent) | Out-Null
      # Process count alone is not proof: Chromium helpers can stay alive with
      # no main window. Wait for the actual visible main window instead.
      $probe = Find-VisibleWindow $doubaoName 'Chrome_WidgetWin_1' 3500 $titleCall
      if ($probe -ne [IntPtr]::Zero) { $launched = $cand; break }
      Start-Sleep -Milliseconds 600
      # The failed launch may have left a helper holding the singleton lock.
      & taskkill.exe /F /IM Doubao.exe /T 2>$null | Out-Null
      Start-Sleep -Milliseconds 600
    }
  }
  Emit "LAUNCH`t$(if ($launched) { $launched } else { $exe })"
} else {
  # App is already running. Do NOT kill it just because the main window is
  # temporarily hidden/minimized; try to bring it back first.
  $visibleNow = Find-VisibleWindow $doubaoName 'Chrome_WidgetWin_1' 1200 $titleCall
  if ($visibleNow -eq [IntPtr]::Zero) {
    Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe -Parent) | Out-Null
    Step 'wake-window'
    Start-Sleep -Milliseconds 1200
  }
}
$hwnd = Find-VisibleWindow $doubaoName 'Chrome_WidgetWin_1' 30000 $titleCall
if ($hwnd -eq [IntPtr]::Zero) { Emit "ERROR`tDoubao main window not found in 30s"; exit 1 }
Step 'main-window'
[void][PD]::ShowWindow($hwnd, 3)   # SW_MAXIMIZE
[void][PD]::SetForegroundWindow($hwnd)
Start-Sleep -Milliseconds 400
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
if (-not $win) { Emit "ERROR`tMain window UIA unavailable"; exit 1 }
$t = [System.Windows.Automation.TreeScope]::Descendants
if (-not (Click-ByName $win (-join ([char[]](0x65B0,0x5BF9,0x8BDD))) 8000)) { Emit "ERROR`tNew chat button not found"; exit 1 }
Step 'new-chat'
Start-Sleep -Milliseconds 1800
# Chromium replaces its accessibility tree after route changes; the old
# AutomationElement handle goes stale. Re-acquire from the same HWND.
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
if (-not $win) { Emit "ERROR`tMain window UIA unavailable after new chat"; exit 1 }
if (-not (Click-ByName $win (-join ([char[]](0x66F4,0x591A,0x6280,0x80FD))) 5000)) { Emit "ERROR`tMore skills button not found"; exit 1 }
Step 'more-skills'
Start-Sleep -Milliseconds 1200
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
if (-not $win) { Emit "ERROR`tMain window UIA unavailable after more skills"; exit 1 }
$callName = -join ([char[]](0x6253,0x7535,0x8BDD))
$callEl = Find-Element $win $callName 3000
if (-not $callEl) {
  $allName = -join ([char[]](0x67E5,0x770B,0x5168,0x90E8))
  if (Click-ByName $win $allName 2500) { Step 'view-all'; Start-Sleep -Milliseconds 800 }
  $callEl = Find-Element $win $callName 3000
}
if (-not $callEl) {
  # Menus sometimes close while the page is still changing; retry once.
  $win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($win -and (Click-ByName $win (-join ([char[]](0x66F4,0x591A,0x6280,0x80FD))) 2500)) {
    Step 'more-skills-retry'
    Start-Sleep -Milliseconds 1200
    $win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    if ($win) { $callEl = Find-Element $win $callName 3000 }
  }
}
if (-not $callEl) { Emit "ERROR`tCall button not found"; exit 1 }
[void](Click-Element $callEl)
Step 'call-clicked'
$callHwnd = Find-VisibleWindow $titleCall 'Chrome_WidgetWin_1' 5000
if ($callHwnd -eq [IntPtr]::Zero) { Emit "ERROR`tCall window not found"; exit 1 }
Step 'call-window'
Emit ("OK`t" + [int]((Get-Date) - $startAt).TotalMilliseconds)
