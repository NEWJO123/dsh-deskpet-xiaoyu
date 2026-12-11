# tools/pet-site-danmaku.ps1 -- turn off the SITE's own danmaku (read state, verify, never blind-click)
# ============================================================================
# Owner 2026-11-22: "turn off the video site's default danmaku!"
#
# Why it matters:
#   Our companion danmaku are what the PET says (about what is on screen).
#   If the site's own danmaku stay on, the screen shows BOTH other people's
#   comments AND the pet's lines -> the owner cannot tell them apart, and it
#   looks like "danmaku do not match the video".
#   Worse: frames are captured from the SCREEN, so other people's danmaku text
#   gets captured into the picture -> the model writes lines about THAT text
#   instead of the real picture.
#
# How to turn it off (no CDP, no browser restart, no launch flags):
#   Windows UI Automation on the FOREGROUND browser window:
#     * CheckBox + TogglePattern -> has ToggleState; READ it first and only
#       Toggle when it is On (never blind-click).
#     * Button + InvokePattern    -> no state; only act when the page also
#       shows a "danmaku closed" text hint.
#     * Parent Group named "danmaku show/hide" is the strongest marker.
#   If neither state source exists -> refuse (never risk flipping it the
#   wrong way).
#
# ASCII ONLY on purpose: Windows PowerShell 5.1 reads .ps1 as ANSI otherwise,
# so any CJK literal in this file would be mangled into a parse error.
# The CJK patterns are built from char codes below.
# ============================================================================
param(
  [int]$TimeoutMs = 4000,
  [switch]$ReadOnly,
  # ---------------------------------------------------------------------
  # Generic mode (Tencent / iQiyi / pirate sites): their player control bar
  # is rendered by WASM/canvas, so UI Automation can NOT see the danmaku
  # switch (real-machine finding 2026-11-22: the whole control bar has ZERO
  # UIA children on both sites). But the bar IS visible on screen.
  #   Read  : hover inside the picture (the bar appears on mouseenter),
  #           grab the bar strip, and let the caller (Node + vision model)
  #           decide where the "danmaku" button is and whether it is on.
  #   Click : hover, then click a physical-pixel coordinate (the button).
  # ---------------------------------------------------------------------
  [ValidateSet('uia','bar')][string]$Mode = 'uia',
  [int]$PlayerX = 0,
  [int]$PlayerY = 0,
  [int]$PlayerW = 0,
  [int]$PlayerH = 0,
  [int]$ClickX = 0,
  [int]$ClickY = 0,
  [string]$OutDir = '',
  [string]$BandFile = '',
  # Bring the browser to the foreground before hovering.
  # WHY: the player control bar only reacts to a real mouse hover, and the
  # browser only sees the pointer when IT is the foreground window (anything
  # on top of it - the pet overlay, the DSH window - swallows the hover).
  # Real-machine finding 2026-11-22: the first plugin run produced a band with
  # NO control bar because Edge was not foreground at that moment.
  [string]$FocusProc = '',
  # Hover the picture before capturing.
  # WHY: on Tencent the control bar is NOT always visible:
  #   * during an ad it is **pinned** (always on screen) => no hover needed;
  #   * during normal playback it only appears on a real hover, and it hides
  #     again after ~2s => the pointer has to keep moving.
  # => The caller tries "no hover" first (cheap, works during ads) and only
  #    hovers when the first capture did not show the button.
  [switch]$Hover
)
$ErrorActionPreference = 'SilentlyContinue'

# ── generic (control-bar) mode ───────────────────────────────────────────────
if ($Mode -eq 'bar') {
  function Write-AsciiJson2([string]$json) {
    $sb = New-Object System.Text.StringBuilder
    foreach ($ch in $json.ToCharArray()) {
      $code = [int]$ch
      if ($code -lt 32 -or $code -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
      else { [void]$sb.Append($ch) }
    }
    [Console]::Out.WriteLine($sb.ToString())
    [Console]::Out.Flush()
  }
  $o = [ordered]@{ ok = $false; action = 'none'; reason = ''; bandPath = ''; bandRect = ''; playerRect = ''; clicked = $false }
  if ($PlayerW -lt 200 -or $PlayerH -lt 120) {
    $o.reason = 'bad-player-rect'
    Write-AsciiJson2 (ConvertTo-Json $o -Compress -Depth 4); exit 0
  }
  try {
    Add-Type -AssemblyName System.Drawing
    Add-Type -TypeDefinition @"
using System;using System.Runtime.InteropServices;
public static class DpBarMode {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,IntPtr e);
  public static bool Enable() { try { return SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { return false; } }
}
"@ -ErrorAction SilentlyContinue
    $null = [DpBarMode]::Enable()
    # Bring the browser to the front (only if a process name was given).
    if ($FocusProc -ne '') {
      try {
        Add-Type -TypeDefinition @"
using System;using System.Runtime.InteropServices;
public static class DpBarFocus {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
"@ -ErrorAction SilentlyContinue
        $procs = Get-Process -Name $FocusProc -ErrorAction SilentlyContinue
        foreach ($pp in $procs) {
          if ($pp.MainWindowHandle -ne 0) {
            [DpBarFocus]::ShowWindow($pp.MainWindowHandle, 9) | Out-Null
            [DpBarFocus]::SetForegroundWindow($pp.MainWindowHandle) | Out-Null
            break
          }
        }
        Start-Sleep -Milliseconds 350
      } catch { }
    }
    # Hover INSIDE the picture (the control bar shows up on mouseenter, and it
    # auto-hides again after ~2s) -> move in fast, then act immediately.
    # The pointer has to keep MOVING (a +-1px wiggle is not enough) => use a
    # wide sweep so the player really registers the hover.
    if ($Hover) {
      $hoverX = $PlayerX + [int]($PlayerW * 0.35)
      $hoverY = $PlayerY + [int]($PlayerH * 0.80)
      [DpBarMode]::SetCursorPos(20, 20) | Out-Null
      Start-Sleep -Milliseconds 300
      for ($i = 0; $i -lt 14; $i++) {
        $dx = [int](30 * [Math]::Sin($i / 2.0))
        $dy = [int](22 * [Math]::Cos($i / 2.5))
        [DpBarMode]::SetCursorPos($hoverX + $dx, $hoverY + $dy) | Out-Null
        Start-Sleep -Milliseconds 55
      }
      Start-Sleep -Milliseconds 120
    }
    if ($ClickX -gt 0 -and $ClickY -gt 0) {
      # 点按钮前也要把控制栏唤出来（它 2 秒后会自动藏），
      # 所以点击这一步总是先悬停一次（大幅扫动）。
      $hoverX = $PlayerX + [int]($PlayerW * 0.35)
      $hoverY = $PlayerY + [int]($PlayerH * 0.80)
      [DpBarMode]::SetCursorPos(20, 20) | Out-Null
      Start-Sleep -Milliseconds 250
      for ($i = 0; $i -lt 10; $i++) {
        $dx = [int](30 * [Math]::Sin($i / 2.0))
        $dy = [int](22 * [Math]::Cos($i / 2.5))
        [DpBarMode]::SetCursorPos($hoverX + $dx, $hoverY + $dy) | Out-Null
        Start-Sleep -Milliseconds 55
      }
      Start-Sleep -Milliseconds 120
      [DpBarMode]::SetCursorPos($ClickX, $ClickY) | Out-Null
      Start-Sleep -Milliseconds 200
      [DpBarMode]::mouse_event(0x0002,0,0,0,[IntPtr]::Zero)
      Start-Sleep -Milliseconds 70
      [DpBarMode]::mouse_event(0x0004,0,0,0,[IntPtr]::Zero)
      Start-Sleep -Milliseconds 600
      $o.ok = $true; $o.action = 'clicked'; $o.clicked = $true
      $o.reason = 'clicked-at-requested-point'
      Write-AsciiJson2 (ConvertTo-Json $o -Compress -Depth 4); exit 0
    }
    # Read mode: capture the bottom strip of the player (where the bar lives).
    $bandH = 110
    if ($bandH -gt $PlayerH) { $bandH = $PlayerH }
    $bandY = $PlayerY + $PlayerH - $bandH
    if ($OutDir -eq '') { $OutDir = Join-Path $env:TEMP 'deskpet-dmbar' }
    try { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null } catch { }
    if ($BandFile -eq '') { $BandFile = Join-Path $OutDir ('band-' + [guid]::NewGuid().ToString('N').Substring(0,8) + '.png') }
    $bmp = New-Object System.Drawing.Bitmap $PlayerW, $bandH
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($PlayerX, $bandY, 0, 0, (New-Object System.Drawing.Size($PlayerW, $bandH)))
    $g.Dispose()
    $bmp.Save($BandFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $o.ok = $true
    $o.action = 'band-captured'
    $o.reason = 'hovered-and-captured'
    $o.bandPath = $BandFile
    $o.bandRect = "$PlayerX,$bandY,$PlayerW,$bandH"
    $o.playerRect = "$PlayerX,$PlayerY,$PlayerW,$PlayerH"
    Write-AsciiJson2 (ConvertTo-Json $o -Compress -Depth 4); exit 0
  } catch {
    $o.reason = 'bar-mode-failed'
    Write-AsciiJson2 (ConvertTo-Json $o -Compress -Depth 4); exit 0
  }
}

try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch { }

# CJK literals, built from code points so this file stays pure ASCII.
$CN = @{}
$CN['danmaku']   = [string][char]0x5F39 + [char]0x5E55                                  # danmaku
$CN['showhide']  = [string][char]0x663E + [char]0x793A + [char]0x9690 + [char]0x85CF      # show/hide
$CN['closed']    = [string][char]0x5DF2 + [char]0x5173 + [char]0x95ED                     # already closed
$CN['closed2']   = [string][char]0x5F39 + [char]0x5E55 + [char]0x5DF2 + [char]0x5173 + [char]0x95ED
$CN['closed3']   = [string][char]0x5F39 + [char]0x5E55 + [char]0x5DF2 + [char]0x5173
$CN['switchoff'] = $CN['closed3']                                                          # danmaku closed

try {
  Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class DpSiteDanmaku {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static string Title(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    return sb.ToString();
  }
  public static uint ProcId(IntPtr h) {
    if (h == IntPtr.Zero) return 0;
    uint pid; GetWindowThreadProcessId(h, out pid); return pid;
  }
}
"@ -ErrorAction SilentlyContinue
} catch { }

function Write-AsciiJson([string]$json) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $json.ToCharArray()) {
    $code = [int]$ch
    if ($code -lt 32 -or $code -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
    else { [void]$sb.Append($ch) }
  }
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}

function Get-BrowserProc([IntPtr]$h) {
  try {
    $procId2 = [DpSiteDanmaku]::ProcId($h)
    if ($procId2 -eq 0) { return '' }
    $p = Get-Process -Id ([int]$procId2) -ErrorAction SilentlyContinue
    if (-not $p) { return '' }
    return $p.ProcessName.ToLowerInvariant()
  } catch { return '' }
}

# Find the danmaku switch. Returns @{ element; kind; state; label; parent; stateTexts }
function Find-DanmakuSwitch($root) {
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $best = $null
  $bestScore = -1
  $stateTexts = @()
  for ($i = 0; $i -lt $all.Count; $i++) {
    $e = $all.Item($i)
    $ct = [string]$e.Current.ControlType.ProgrammaticName
    $nm = [string]$e.Current.Name
    if ($nm -and ($nm.Contains($CN['closed2']) -or $nm.Contains($CN['closed3']) -or $nm.Contains($CN['closed']))) {
      $stateTexts += $nm
    }
    if ($ct -notmatch 'CheckBox|Button|ToggleButton') { continue }
    $r = $e.Current.BoundingRectangle
    $w = 0; $h = 0
    try { $w = [int]$r.Width; $h = [int]$r.Height } catch { }
    if ($w -le 4 -or $h -le 4) { continue }
    if ($w -gt 400 -or $h -gt 400) { continue }

    $parentName = ''
    try {
      $pp = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($e)
      if ($pp) { $parentName = [string]$pp.Current.Name }
    } catch { }

    $score = 0
    if ($parentName -and ($parentName.Contains($CN['danmaku']) -or $parentName -match 'danmaku|danmu')) { $score += 60 }
    if ($nm -and ($nm.Contains($CN['danmaku']) -or $nm -match 'danmaku|danmu')) { $score += 50 }
    if ($nm -and $nm.Contains($CN['showhide'])) { $score += 10 }
    if ($score -le 0) { continue }

    $kind = ''
    $state = 'unknown'
    $hasState = $false
    if ($ct -match 'CheckBox|ToggleButton') {
      $tp = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {
        $kind = 'toggle'
        $state = ([string]$tp.Current.ToggleState).ToLowerInvariant()
        $hasState = $true
        $score += 40
      }
    }
    if (-not $kind) {
      $ip = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
        $kind = 'invoke'
        $score += 5
      }
    }
    if (-not $kind) { continue }
    if ($score -gt $bestScore) {
      $bestScore = $score
      $best = @{ element = $e; kind = $kind; state = $state; hasState = $hasState; label = $nm; parent = $parentName }
    }
  }
  if ($best) { $best.stateTexts = $stateTexts }
  return $best
}

$h = [DpSiteDanmaku]::GetForegroundWindow()
$proc = Get-BrowserProc $h
$title = [DpSiteDanmaku]::Title($h)
$out = [ordered]@{
  ok = $false
  found = $false
  state = 'unknown'
  action = 'none'
  reason = ''
  proc = $proc
  title = $title
  kind = ''
  label = ''
  parent = ''
}
if ($h -eq [IntPtr]::Zero) {
  $out.reason = 'no-foreground-window'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
  exit 0
}
if ($proc -notmatch '^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$') {
  $out.reason = 'not-a-browser-window'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
  exit 0
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
if (-not $root) {
  $out.reason = 'no-uia-root'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
  exit 0
}

$sw = $null
$deadline = (Get-Date).AddMilliseconds($TimeoutMs)
while ((Get-Date) -lt $deadline) {
  $sw = Find-DanmakuSwitch $root
  if ($sw) { break }
  Start-Sleep -Milliseconds 150
}
if (-not $sw) {
  $out.reason = 'no-danmaku-switch-found'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
  exit 0
}

$out.found = $true
$out.kind = $sw.kind
$out.label = [string]$sw.label
$out.parent = [string]$sw.parent

$textOff = $false
foreach ($t in @($sw.stateTexts)) {
  if ($t -and ($t.Contains($CN['closed2']) -or $t.Contains($CN['closed3']) -or $t.Contains($CN['closed']))) { $textOff = $true }
}

if ($sw.kind -eq 'toggle') {
  $out.state = $sw.state
  # B站的弹幕开关是 <input> ⇒ UIA 天然三态：
  #   on / indeterminate / off。indeterminate = **精简弹幕**（官方 bpx-player-dm-switch 的中间态）。
  # 「精简」仍然是开着（屏幕上还有字）⇒ 一律要关。
  # 出处：Bilibili-Evolved registry/lib/components/video/danmaku/custom-danmaku-switch/index.ts
  #      + Chromium Blink <input type=checkbox> → AX kCheckBox → UIA ToggleState(On/Indeterminate/Off)
  if ($sw.state -eq 'off') {
    $out.ok = $true
    $out.action = 'already-off'
    $out.reason = 'toggle-state-is-off'
    Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
    exit 0
  }
  if ($ReadOnly) {
    $out.ok = $true
    $out.action = 'read-only'
    $out.reason = 'read-only-request'
    Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
    exit 0
  }
  try {
    $tp = $null
    if ($sw.element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {
      # 精简(indeterminate) → 先点一次到 on，再点一次到 off。
      # 直接点一次可能只回到 on（还开着）⇒ 复核后再决定要不要补一刀。
      $before = ([string]$tp.Current.ToggleState).ToLowerInvariant()
      $tp.Toggle()
      Start-Sleep -Milliseconds 450
      $after = 'unknown'
      try { $after = ([string]$tp.Current.ToggleState).ToLowerInvariant() } catch { }
      if ($after -ne 'off' -and $before -eq 'indeterminate') {
        $tp.Toggle()
        Start-Sleep -Milliseconds 450
        try { $after = ([string]$tp.Current.ToggleState).ToLowerInvariant() } catch { }
      }
      $out.state = $after
      if ($after -eq 'off') { $out.ok = $true; $out.action = 'toggled-off' }
      else { $out.ok = $false; $out.action = 'toggle-failed'; $out.reason = "state-after=$after" }
      Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
      exit 0
    }
  } catch { }
  $out.reason = 'toggle-pattern-failed'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
  exit 0
}

# invoke type: no state -> only act when the page shows a "closed" text
$out.state = if ($textOff) { 'off' } else { 'unknown' }
if ($textOff) {
  $out.ok = $true
  $out.action = 'already-off'
  $out.reason = 'state-text-says-off'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
  exit 0
}
if ($ReadOnly) {
  $out.ok = $true
  $out.action = 'read-only'
  $out.reason = 'read-only-request'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
  exit 0
}
$out.reason = 'invoke-without-state-refused'
Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 4)
exit 0
