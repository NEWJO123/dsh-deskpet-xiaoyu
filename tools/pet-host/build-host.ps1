# build-host.ps1 -- compile PetHost.cs into PetHost.exe (PS 5.1, .NET Framework csc.exe)
# ASCII-only on purpose: PS 5.1 reads BOM-less .ps1 as ANSI and mangles UTF-8 comments.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools\pet-host\build-host.ps1
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }

$refs = @(
  'C:\Windows\Microsoft.NET\assembly\GAC_MSIL\WindowsBase\v4.0_4.0.0.0__31bf3856ad364e35\WindowsBase.dll',
  'C:\Windows\Microsoft.NET\assembly\GAC_64\PresentationCore\v4.0_4.0.0.0__31bf3856ad364e35\PresentationCore.dll',
  'C:\Windows\Microsoft.NET\assembly\GAC_MSIL\PresentationFramework\v4.0_4.0.0.0__31bf3856ad364e35\PresentationFramework.dll',
  'C:\Windows\Microsoft.NET\assembly\GAC_MSIL\System.Xaml\v4.0_4.0.0.0__b77a5c561934e089\System.Xaml.dll',
  (Join-Path $here 'Microsoft.Web.WebView2.Core.dll'),
  (Join-Path $here 'Microsoft.Web.WebView2.Wpf.dll')
)
# Plan B2 renderer uses SharpDX 4.2.0 (pure managed, downloads once from NuGet).
$sharpDxDir = Join-Path $here '.nuget-sharpdx'
$sharpDxRefs = @(
  (Join-Path $sharpDxDir 'sharpdx\lib\net45\SharpDX.dll'),
  (Join-Path $sharpDxDir 'sharpdx.direct3d11\lib\net45\SharpDX.Direct3D11.dll'),
  (Join-Path $sharpDxDir 'sharpdx.dxgi\lib\net45\SharpDX.DXGI.dll'),
  (Join-Path $sharpDxDir 'sharpdx.direct2d1\lib\net45\SharpDX.Direct2D1.dll'),
  (Join-Path $sharpDxDir 'sharpdx.directcomposition\lib\net45\SharpDX.DirectComposition.dll'),
  (Join-Path $sharpDxDir 'sharpdx.mathematics\lib\net45\SharpDX.Mathematics.dll')
)
$sharpDxMissing = @($sharpDxRefs | Where-Object { -not (Test-Path $_) })
if ($sharpDxMissing.Count -gt 0) {
  Write-Output "SharpDX DLLs missing - downloading SharpDX 4.2.0 packages from nuget ..."
  New-Item -ItemType Directory -Path $sharpDxDir -Force | Out-Null
  $pkgs = @('sharpdx','sharpdx.direct3d11','sharpdx.dxgi','sharpdx.direct2d1','sharpdx.directcomposition','sharpdx.mathematics')
  foreach ($p in $pkgs) {
    $zip = Join-Path $env:TEMP ($p + ".4.2.0.zip")
    if (-not (Test-Path $zip)) {
      Invoke-WebRequest -Uri ("https://nuget.azure.cn/v3-flatcontainer/" + $p + "/4.2.0/" + $p + ".4.2.0.nupkg") -OutFile $zip -UseBasicParsing
    }
    $out = Join-Path $sharpDxDir $p
    if (-not (Test-Path $out)) { Expand-Archive -Path $zip -DestinationPath $out -Force }
  }
}
$refs += $sharpDxRefs
# B1 self-heal: the WebView2 managed DLLs are deliberately NOT in the repo/package
# (Microsoft copyright - see tools/pet-host/.npmignore). On a fresh machine, pull the
# official NuGet package once into .nuget-pkg/ and build against it.
$pkgDir = Join-Path $here '.nuget-pkg'
$missing = @($refs | Where-Object { -not (Test-Path $_) })
if ($missing.Count -gt 0) {
  $coreInPkg = Join-Path $pkgDir 'lib\net462\Microsoft.Web.WebView2.Core.dll'
  if (-not (Test-Path $coreInPkg)) {
    Write-Output "WebView2 DLLs missing - downloading Microsoft.Web.WebView2 1.0.3351.48 from nuget.org ..."
    $zip = Join-Path $env:TEMP ("wv2_" + [guid]::NewGuid().ToString('N').Substring(0, 8) + ".zip")
    Invoke-WebRequest -Uri 'https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.3351.48' -OutFile $zip -UseBasicParsing
    if (Test-Path $pkgDir) { Remove-Item $pkgDir -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Path $pkgDir -Force | Out-Null
    Expand-Archive -Path $zip -DestinationPath $pkgDir -Force
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
  }
  $libNet = Join-Path $pkgDir 'lib\net462'
  for ($i = 0; $i -lt $refs.Count; $i++) {
    if (-not (Test-Path $refs[$i])) {
      $name = Split-Path $refs[$i] -Leaf
      $cand = Join-Path $libNet $name
      if (Test-Path $cand) { $refs[$i] = $cand } else { throw "missing reference: $($refs[$i]) (NuGet package had no $name)" }
    }
  }
}
foreach ($r in $refs) { if (-not (Test-Path $r)) { throw "missing reference: $r" } }

$tmp = Join-Path $env:TEMP ("ph_" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp | Out-Null

$argList = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', "/out:$tmp\PetHost.exe")
foreach ($r in $refs) { $argList += "/r:$r" }
# 2026-10-26: DPI awareness must be declared in the manifest, so the system reads it
# at process start (before any window exists). SetProcessDPIAware() called later is a no-op.
# Without it: WPF works in DIP while Win32 returns physical pixels -> the pet window
# ends up off-screen (x=1657 on a 1325px screen) and cannot be clicked at all.
$manifest = Join-Path $here 'app.manifest'
if (Test-Path $manifest) { $argList += "/win32manifest:$manifest" }
$argList += (Join-Path $here 'PetHost.cs')
$argList += (Join-Path $here 'PetPerformer.cs')
$argList += (Join-Path $here 'DanmakuOverlayB2.cs')

& $csc @argList 2>&1 | Where-Object { $_ -notmatch 'warning CS0414' } | ForEach-Object { Write-Output $_ }
if ($LASTEXITCODE -ne 0) {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  throw "csc failed (exit=$LASTEXITCODE)"
}
if (-not (Test-Path "$tmp\PetHost.exe")) { throw 'csc reported success but produced no exe' }

# deploy: stop any running instance (the exe file is locked while running), backup, overwrite
$target = Join-Path $here 'PetHost.exe'
$running = @(Get-Process -Name PetHost -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
  Write-Output ("stopping running PetHost (PID: " + ($running.Id -join ',') + ")")
  foreach ($p in $running) {
    try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch { Write-Output ("  stop " + $p.Id + " failed: " + $_.Exception.Message) }
  }
  Start-Sleep -Seconds 1
}
# 2026-10-25: Copy-Item -Force can silently do NOTHING when the target is locked.
# Symptom: build reports success and the timestamp changes, but the old binary still runs.
# Fix: delete the old file explicitly, File.Copy it, then compare SHA256.
# Every step throws loudly on failure; nothing is silent.
if (Test-Path $target) {
  try { Copy-Item $target "$target.bak" -Force } catch { Write-Output ("  backup failed: " + $_.Exception.Message) }
  $removed = $false
  for ($attempt = 0; $attempt -lt 10 -and -not $removed; $attempt++) {
    # NOTE: keep this file pure ASCII. PS 5.1 reads a BOM-less .ps1 as ANSI and
    # any non-ASCII byte (emoji/CJK) can break quote pairing -> "Unexpected token".
    # That is exactly how an emoji in a comment broke this script once.
    try { Remove-Item $target -Force -ErrorAction Stop; $removed = $true } catch { Start-Sleep -Milliseconds 400 }
  }
  if (-not $removed) { throw "cannot delete old $target (still locked) - stop PetHost and retry" }
}
try {
  [System.IO.File]::Copy("$tmp\PetHost.exe", $target, $true)
} catch {
  throw ("copy to target failed: " + $_.Exception.Message)
}
# Byte-for-byte check: what we deploy must BE the freshly built file.
$srcHash = (Get-FileHash "$tmp\PetHost.exe" -Algorithm SHA256).Hash
$dstHash = (Get-FileHash $target -Algorithm SHA256).Hash
if ($srcHash -ne $dstHash) {
  throw ("deployed exe does not match the freshly built one!`n  built:    $srcHash`n  deployed: $dstHash")
}
Write-Output ("hash verified: " + $srcHash.Substring(0, 16) + "...")
# native loader must sit next to the exe at runtime (B1: fresh machines get it from the package)
$loader = Join-Path $here 'WebView2Loader.dll'
if (-not (Test-Path $loader)) {
  foreach ($c in @(
    (Join-Path $pkgDir 'runtimes\win-x64\native\WebView2Loader.dll'),
    (Join-Path $pkgDir 'runtimes\win-x86\native\WebView2Loader.dll')
  )) {
    if (Test-Path $c) { Copy-Item $c $loader -Force; Write-Output ("copied native loader: " + $c); break }
  }
}
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

$fi = Get-Item $target
Write-Output ("built: " + $fi.Name + "  " + $fi.Length + " bytes  " + $fi.LastWriteTime.ToString('HH:mm:ss'))
# SharpDX managed DLLs must sit next to PetHost.exe at runtime.
foreach ($r in $sharpDxRefs) { Copy-Item $r $here -Force }

# 2026-11-09: also rebuild the standalone performer (pet-performer.exe).
# It must be a separate process: keybd_event from inside PetHost delivers nothing.
$perfBuild = Join-Path $here 'build-performer.ps1'
if (Test-Path $perfBuild) {
  Write-Output '--- building pet-performer.exe ---'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $perfBuild
  if ($LASTEXITCODE -ne 0) { throw "build-performer.ps1 failed (exit=$LASTEXITCODE)" }
}
