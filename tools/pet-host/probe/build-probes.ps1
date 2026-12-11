# build-probes.ps1 -- build Plan B2 stage-0 probe exes with csc v4.0.30319
# ASCII-only on purpose (PS 5.1 reads BOM-less .ps1 as ANSI).
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$pkg = Join-Path (Split-Path -Parent $here) '.nuget-sharpdx'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }

$refs = @(
  (Join-Path $pkg 'sharpdx\lib\net45\SharpDX.dll'),
  (Join-Path $pkg 'sharpdx.direct3d11\lib\net45\SharpDX.Direct3D11.dll'),
  (Join-Path $pkg 'sharpdx.dxgi\lib\net45\SharpDX.DXGI.dll'),
  (Join-Path $pkg 'sharpdx.direct2d1\lib\net45\SharpDX.Direct2D1.dll'),
  (Join-Path $pkg 'sharpdx.directcomposition\lib\net45\SharpDX.DirectComposition.dll'),
  (Join-Path $pkg 'sharpdx.mathematics\lib\net45\SharpDX.Mathematics.dll')
)
foreach ($r in $refs) { if (-not (Test-Path $r)) { throw "missing reference: $r" } }

$src = Join-Path $here 'DcompProbe.cs'
$out = Join-Path $here 'DcompProbe.exe'
$argList = @('/nologo', '/target:exe', '/platform:x64', '/optimize+', "/out:$out")
foreach ($r in $refs) { $argList += "/r:$r" }
$argList += $src

& $csc @argList
if ($LASTEXITCODE -ne 0) { throw "csc failed (exit=$LASTEXITCODE)" }
Write-Output ("built: " + $out + "  " + (Get-Item $out).Length + " bytes")
# copy SharpDX dlls next to the exe so it can run
foreach ($r in $refs) { Copy-Item $r $here -Force }
