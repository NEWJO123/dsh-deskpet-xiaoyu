param(
  [switch]$Pretty
)
# tools/pet-window-cwd.ps1 —— 取「主人当前打开窗口」对应的文件夹
# ============================================================================
# 2026-11-15 主人：「跟她当前打开的窗口走，这个最好」
#   任务执行目录不再用 DSH 的 profile 目录，而是：
#     ① 标题里直接带路径（终端/资源管理器标题常见）→ 用那个路径
#     ② 前台是资源管理器 → Shell.Application 取那个窗口的 Folder.Self.Path
#     ③ 前台是编辑器（VS Code / Cursor / Trae / JetBrains…）→ 读 workspaceStorage
#        最近打开的工作区（workspace.json 里的 file:/// URI）
#     ④ 前台是终端 → 取最近一个资源管理器窗口的目录（最接近"我现在在看哪"）
#     ⑤ 都不行 → ok=false，让调用方回退（绝不瞎猜一个目录）
# 输出：{"ok":true,"path":"D:\\...","source":"explorer-window","title":"...","proc":"...","pid":123}
# ============================================================================
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class PetWndCwd {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
"@ -ErrorAction SilentlyContinue

$hwnd = [PetWndCwd]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 1024
[void][PetWndCwd]::GetWindowText($hwnd, $sb, 1024)
$title = $sb.ToString()
$procId = 0
[void][PetWndCwd]::GetWindowThreadProcessId($hwnd, [ref]$procId)
$proc = ''
try { $proc = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { }

function Resolve-Folder([string]$p) {
  $p = String($p).Trim().Trim('"').Trim("'")
  if (-not $p) { return '' }
  try {
    if (Test-Path -LiteralPath $p -PathType Container) { return (Resolve-Path -LiteralPath $p).Path }
    if (Test-Path -LiteralPath $p -PathType Leaf) { return (Split-Path -Parent (Resolve-Path -LiteralPath $p).Path) }
  } catch { }
  return ''
}

function Get-ExplorerPaths() {
  $out = @()
  try {
    $shell = New-Object -ComObject Shell.Application
    foreach ($w in @($shell.Windows())) {
      try {
        $p = $w.Document.Folder.Self.Path
        if ($p -and (Test-Path -LiteralPath $p -PathType Container)) {
          $out += [pscustomobject]@{ hwnd = [int64]$w.HWND; path = $p }
        }
      } catch { }
    }
  } catch { }
  return $out
}

$path = ''
$source = ''

# ① 标题里直接带盘符路径
if (-not $path) {
  $m = [regex]::Match($title, '([A-Za-z]:\\[^|*?"<>]+)')
  if ($m.Success) {
    $p = Resolve-Folder $m.Groups[1].Value
    if ($p) { $path = $p; $source = 'title-path' }
  }
}

# ② 前台是资源管理器：找那个 HWND 对应的文件夹
if (-not $path -and $proc -match '^explorer$') {
  foreach ($w in @(Get-ExplorerPaths)) {
    if ($w.hwnd -eq [int64]$hwnd) { $path = $w.path; $source = 'explorer-window'; break }
  }
}

# ③ 前台是编辑器：读最近打开的工作区
if (-not $path -and $proc -match '^(code|cursor|code-insiders|windsurf|trae|trae-cn|devenv|idea64|pycharm64|webstorm64|goland64|clion64|rider64)$') {
  $bases = @(
    (Join-Path $env:APPDATA 'Code\User\workspaceStorage'),
    (Join-Path $env:APPDATA 'Cursor\User\workspaceStorage'),
    (Join-Path $env:APPDATA 'Code - Insiders\User\workspaceStorage'),
    (Join-Path $env:APPDATA 'Trae\User\workspaceStorage'),
    (Join-Path $env:APPDATA 'Trae CN\User\workspaceStorage'),
    (Join-Path $env:APPDATA 'Windsurf\User\workspaceStorage')
  )
  foreach ($b in $bases) {
    if ($path) { break }
    if (-not (Test-Path -LiteralPath $b -PathType Container)) { continue }
    foreach ($d in @(Get-ChildItem -LiteralPath $b -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 8)) {
      $wf = Join-Path $d.FullName 'workspace.json'
      if (-not (Test-Path -LiteralPath $wf)) { continue }
      try {
        $j = Get-Content -LiteralPath $wf -Raw -Encoding UTF8 | ConvertFrom-Json
        $uri = [string]$j.folder
        if (-not $uri) { $uri = [string]$j.workspace }
        if ($uri -and $uri -match '^file:///') {
          $p = [uri]::UnescapeDataString($uri.Substring(8)) -replace '/', '\'
          $p = Resolve-Folder $p
          if ($p) { $path = $p; $source = 'editor-workspace'; break }
        }
      } catch { }
    }
  }
}

# ④ 前台是终端：取最近一个资源管理器窗口的目录
if (-not $path -and $proc -match '^(windowsterminal|powershell|pwsh|cmd|conhost)$') {
  $wins = @(Get-ExplorerPaths)
  if ($wins.Count -gt 0) { $path = $wins[$wins.Count - 1].path; $source = 'explorer-recent' }
}

$out = [ordered]@{
  ok     = [bool]$path
  path   = $path
  source = $source
  title  = $title
  proc   = $proc
  pid    = $procId
}
if ($Pretty) { $out | ConvertTo-Json } else { $out | ConvertTo-Json -Compress }
