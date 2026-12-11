# build-performer.ps1 -- compile PetPerformer.cs into a standalone pet-performer.exe
# ASCII-only on purpose: PS 5.1 reads BOM-less .ps1 as ANSI and mangles UTF-8 comments.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools\pet-host\build-performer.ps1
#
# Why a separate exe instead of calling it inside PetHost:
#   2026-11-09 实测：同一段 keybd_event，从独立进程调用能到达前台窗口，
#   从 PetHost（WPF + WebView2 + 非激活窗口）进程里调用**一个键都到不了**。
#   ⇒ 演奏器单独成 exe，由插件当普通子进程拉起，跟验证通过的那条路一致。
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }

$tmp = Join-Path $env:TEMP ("perf_" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp | Out-Null

$argList = @(
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
  "/out:$tmp\pet-performer.exe",
  '/r:System.Web.Extensions.dll',
  (Join-Path $here 'PetPerformer.cs'),
  (Join-Path $here 'PetPerformerMain.cs')
)
& $csc @argList 2>&1 | ForEach-Object { Write-Output $_ }
if ($LASTEXITCODE -ne 0) {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  throw "csc failed (exit=$LASTEXITCODE)"
}

$target = Join-Path $here 'pet-performer.exe'
if (Test-Path $target) {
  for ($i = 0; $i -lt 10; $i++) {
    try { Remove-Item $target -Force -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 300 }
  }
}
[System.IO.File]::Copy("$tmp\pet-performer.exe", $target, $true)
$srcHash = (Get-FileHash "$tmp\pet-performer.exe" -Algorithm SHA256).Hash
$dstHash = (Get-FileHash $target -Algorithm SHA256).Hash
if ($srcHash -ne $dstHash) { throw 'deployed performer does not match the freshly built one' }
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Write-Output ("built: pet-performer.exe " + (Get-Item $target).Length + " bytes")
