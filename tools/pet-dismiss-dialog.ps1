# tools/pet-dismiss-dialog.ps1 -- close a browser permission bubble that sits
#                              ON TOP of the video (read state, then act)
# ============================================================================
# Real-machine finding 2026-11-22 (owner's Edge):
#   Edge shows a modal permission bubble ("allow this app to access other
#   applications and services"). It is drawn INSIDE the player area, so:
#     1. it lands in the captured picture -> the model describes a dialog
#        instead of the video ("the picture is blocked");
#     2. it eats every click and key stroke -> the player control bar never
#        appears -> the site's danmaku switch cannot be reached at all.
#   => Closing it first makes the picture clean AND unblocks the player.
#
# Action: UIA InvokePattern on the button (no coordinate guessing).
# Preference order: "block" (deny - safest) > "close" > "dismiss" > "allow".
#   ("allow" is only used when nothing else is there, because the bubble is
#    blocking the picture either way.)
#
# ASCII ONLY on purpose: Windows PowerShell 5.1 reads .ps1 as ANSI without a
# BOM, so CJK literals inside would be mangled. CJK is built from code points.
# ============================================================================
param(
  [int]$TimeoutMs = 2500,
  # Player rectangle (physical pixels). The permission bubble is drawn INSIDE
  # the player; the browser's own window controls are OUTSIDE it. Restricting
  # to this rectangle is what stops us from clicking the window's close button.
  [int]$PlayerX = 0,
  [int]$PlayerY = 0,
  [int]$PlayerW = 0,
  [int]$PlayerH = 0
)
$ErrorActionPreference = 'SilentlyContinue'

try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch { }

$block = [string][char]0x963B + [char]0x6B62        # block
$allow = [string][char]0x5141 + [char]0x8BB8        # allow
$close = [string][char]0x5173 + [char]0x95ED        # close
$no = [string][char]0x4E0D + [char]0x7528            # do not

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

try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DpDismiss {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@ -ErrorAction SilentlyContinue
} catch { }

$out = [ordered]@{ ok = $false; found = $false; action = 'none'; reason = ''; name = '' }
$h = [DpDismiss]::GetForegroundWindow()
if ($h -eq [IntPtr]::Zero) {
  $out.reason = 'no-foreground-window'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 3); exit 0
}
$procName = ''
try {
  $pid2 = 0
  [void][DpDismiss]::GetWindowThreadProcessId($h, [ref]$pid2)
  $p = Get-Process -Id ([int]$pid2) -ErrorAction SilentlyContinue
  if ($p) { $procName = $p.ProcessName.ToLowerInvariant() }
} catch { }
if ($procName -notmatch '^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$') {
  $out.reason = 'not-a-browser-window'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 3); exit 0
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
if (-not $root) {
  $out.reason = 'no-uia-root'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 3); exit 0
}

$deadline = (Get-Date).AddMilliseconds($TimeoutMs)
$target = $null
while ((Get-Date) -lt $deadline -and -not $target) {
  try {
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $cands = @()
    for ($i = 0; $i -lt $all.Count; $i++) {
      $e = $all.Item($i)
      $ct = [string]$e.Current.ControlType.ProgrammaticName
      if ($ct -notmatch 'Button|CheckBox|Text') { continue }
      $nm = [string]$e.Current.Name
      if (-not $nm -or $nm.Length -gt 24) { continue }
      $cls = [string]$e.Current.ClassName
      # CRITICAL (real-machine finding 2026-11-22): the word "close" also matches
      # the browser window's OWN close button (class EdgeWindowsCaptionButton,
      # top-right corner). Invoking it closed the owner's whole browser.
      # => Skip every window-chrome class, and only accept buttons that sit
      #    INSIDE the player rectangle (the permission bubble is in the picture;
      #    the window buttons are outside it).
      if ($cls -match 'CaptionButton|Caption|SysCaption|WindowChrome|titlebar|toolbar-window') { continue }
      # CRITICAL #2 (real-machine finding 2026-11-22): Edge's TAB close button
      # ("close tab", class EdgeTabCloseButton) also matched "close" and would
      # have closed the owner's tab. Every Edge/browser chrome class starts
      # with "Edge" or "Chrome" => skip all of them.
      if ($cls -match '^(Edge|Chrome|MicrosoftOffice|WeChat|QQ)' ) { continue }
      if ($cls -match 'TabCloseButton|TabStrip|tabstrip') { continue }
      $rank = 0
      if ($nm -eq $block -or $nm -eq 'Block') { $rank = 5 }
      elseif ($nm -eq $allow -or $nm -eq 'Allow') { $rank = 4 }
      elseif ($nm.StartsWith($no)) { $rank = 3 }
      elseif ($nm -eq $close -or $nm -eq 'Close') { $rank = 2 }
      else { continue }
      # CRITICAL #3: a browser tab's close button is named "close tab" and a
      # window's is "close" -- but a real permission bubble never says "tab".
      # Reject anything that mentions the browser shell.
      if ($nm -match 'tab|Tab|window|Window|edge|Edge|chrome|Chrome') { continue }
      $ip = $null
      if (-not $e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) { continue }
      $r = $e.Current.BoundingRectangle
      $rw = [double]$r.Width; $rh = [double]$r.Height
      if ([double]::IsNaN($rw) -or [double]::IsInfinity($rw)) { continue }
      if ([double]::IsNaN($rh) -or [double]::IsInfinity($rh)) { continue }
      if ($rw -le 0 -or $rh -le 0) { continue }
      # Only buttons inside the player rectangle count.
      if ($PlayerW -gt 0 -and $PlayerH -gt 0) {
        $rx = [double]$r.X; $ry = [double]$r.Y
        $cx = $rx + ($rw / 2); $cy = $ry + ($rh / 2)
        if ($cx -lt $PlayerX -or $cx -gt ($PlayerX + $PlayerW)) { continue }
        if ($cy -lt $PlayerY -or $cy -gt ($PlayerY + $PlayerH)) { continue }
      }
      $cands += @{ rank = $rank; element = $e; name = $nm }
    }
    if ($cands.Count -gt 0) {
      $target = ($cands | Sort-Object -Property rank -Descending | Select-Object -First 1)
      break
    }
  } catch { }
  Start-Sleep -Milliseconds 200
}

if (-not $target) {
  $out.reason = 'no-permission-dialog'
  Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 3); exit 0
}

$out.found = $true
$out.name = [string]$target.name
try {
  $ip = $null
  if ($target.element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
    $ip.Invoke()
    Start-Sleep -Milliseconds 350
    $out.ok = $true
    $out.action = 'dismissed'
    $out.reason = 'invoked-' + $target.name
  } else {
    $out.reason = 'invoke-pattern-missing'
  }
} catch {
  $out.reason = 'invoke-failed'
}
Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 3)
exit 0
