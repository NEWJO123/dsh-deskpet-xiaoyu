# tools/pet-browser-url.ps1 —— 只读当前浏览器地址栏（UIAutomation）
# 只读：不改页面、不点击、不注入；拿不到就返回 {ok:false}
param(
  [switch]$AllowBackground
)
$ErrorActionPreference = 'SilentlyContinue'
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch {
  Write-Output '{"ok":false,"error":"UIAutomation 不可用"}'
  exit 0
}

try {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class DpBrowserWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
} catch { }

$names = @('chrome','msedge','firefox','brave','opera','vivaldi','360se','360chrome','qqbrowser','sogouexplorer')
$procs = @()
foreach ($n in $names) {
  $ps = Get-Process -Name $n -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
  if ($ps) { $procs += $ps }
}
if (-not $procs -or $procs.Count -eq 0) {
  Write-Output '{"ok":false,"error":"没有浏览器窗口"}'
  exit 0
}

$fg = [IntPtr]::Zero
try { $fg = [DpBrowserWin]::GetForegroundWindow() } catch { }

$pick = $null
if ($fg -ne [IntPtr]::Zero) {
  $pick = $procs | Where-Object { $_.MainWindowHandle -eq $fg } | Select-Object -First 1
}
if (-not $pick -and $AllowBackground) {
  # 测试/后台模式：优先带 B站/YouTube 标题的窗口
  $pick = $procs | Where-Object { $_.MainWindowTitle -match '(哔哩哔哩|bilibili|YouTube)' } | Select-Object -First 1
}
if (-not $pick -and -not $AllowBackground) {
  Write-Output '{"ok":false,"error":"前台不是浏览器"}'
  exit 0
}
if (-not $pick) { $pick = $procs[0] }

$root = [System.Windows.Automation.AutomationElement]::FromHandle($pick.MainWindowHandle)
if (-not $root) {
  Write-Output '{"ok":false,"error":"读不到浏览器窗口"}'
  exit 0
}

$cond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Edit
)
$edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
$url = ''
$editName = ''
$raw = ''
for ($i = 0; $i -lt $edits.Count; $i++) {
  $e = $edits.Item($i)
  $name = [string]$e.Current.Name
  $val = ''
  try {
    $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $val = [string]$vp.Current.Value
  } catch { }
  if ($val -match '^https?://') {
    $url = $val.Trim()
    $editName = $name
    break
  }
  # 2026-11-22 real-machine finding: Edge sometimes reports the address bar
  # WITHOUT the scheme (e.g. "127.0.0.1:8731/movie.mp4"). Then the old
  # "^https?://" test rejected it and the site could not be recognised at all
  # (this is exactly how pirate sites show up: a bare media URL in the bar).
  # => keep the raw value and add the scheme back when it is clearly a host.
  if (-not $raw -and $val -match '^[A-Za-z0-9.\-]+(:[0-9]+)?(/|$)' -and $val -notmatch '^(about|chrome|edge|view-source|data|javascript):') {
    $raw = $val.Trim()
    $editName = $name
  }
}
if (-not $url -and $raw) {
  $url = 'http://' + $raw
}
if (-not $url) {
  Write-Output '{"ok":false,"error":"地址栏没有 http 网址"}'
  exit 0
}

$out = [ordered]@{
  ok = $true
  url = $url
  title = [string]$pick.MainWindowTitle
  proc = [string]$pick.ProcessName
  edit = $editName
}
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
try { Write-AsciiJson (ConvertTo-Json $out -Compress) } catch { Write-Output '{"ok":false,"error":"json-failed"}' }
