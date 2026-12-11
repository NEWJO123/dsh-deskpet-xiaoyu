# tools/pet-bili-danmaku.ps1
# ============================================================================
# Download one Bilibili danmaku XML to a UTF-8 file.
#
# Why this exists (2026-11-22, real machine):
#   Inside the plugin host the global fetch returns a 52-character error body,
#   and DSH web.fetch / nativeGetBuffer truncate the XML at ~53 KB
#   (the real body is 44 KB-1.2 MB), so the <d> tags cannot be parsed.
#   Invoke-WebRequest returns the full body (verified: 515 <d> tags on a
#   121-second video); this plugin already spawns PowerShell for window
#   watching, so it is the proven path.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File pet-bili-danmaku.ps1 -Url <url> -Out <file>
# Prints one JSON line: {"ok":true,"len":N} or {"ok":false,"error":"..."}
# Pure ASCII on purpose (PowerShell 5.1 reads .ps1 as ANSI without a BOM).
# ============================================================================
param(
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$Out
)

$ErrorActionPreference = 'Stop'

function Write-Result($json) {
  [Console]::Out.Write($json)
  [Console]::Out.Flush()
}

try {
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

  $r = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 20 -Headers @{
    'Referer' = 'https://www.bilibili.com/'
    'User-Agent' = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
  }
  # IMPORTANT: write the raw bytes. PS 5.1 decodes $r.Content with the wrong
  #   ANSI code page, so Chinese text becomes mojibake and the downstream filter
  #   drops nearly every danmaku line. RawContentStream is already decompressed;
  #   Node reads it as UTF-8.
  $ms = New-Object System.IO.MemoryStream
  try { $ms = $r.RawContentStream } catch { $ms = $null }
  if (-not $ms) { throw 'no RawContentStream' }
  try { $ms.Position = 0 } catch { }
  $bytes = $ms.ToArray()
  [System.IO.File]::WriteAllBytes($Out, $bytes)
  Write-Result ('{"ok":true,"len":' + $bytes.Length + '}')
} catch {
  $msg = [string]$_.Exception.Message
  $msg = $msg -replace '\\', '/'
  $msg = $msg -replace '"', ''' '
  $msg = $msg -replace "`r", ' '
  $msg = $msg -replace "`n", ' '
  Write-Result ('{"ok":false,"error":"' + $msg + '"}')
}
