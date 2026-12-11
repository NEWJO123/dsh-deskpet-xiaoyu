# tools/ps-parse-check.ps1 -- parse every .ps1 under tools/ with the PS 5.1 parser
# ============================================================================
# ASCII ONLY (PS 5.1 decodes BOM-less .ps1 as ANSI).
#
# Why this instead of a "must be pure ASCII" byte check:
#   The byte check produced FALSE POSITIVES -- board-scan.ps1 has 3 non-ASCII
#   bytes and still parses and runs perfectly (it is a GBK-ish comment tail).
#   What actually matters is: does the PowerShell 5.1 parser report errors?
#   So this script uses [System.Management.Automation.Language.Parser] to parse
#   every script and reports the real parse errors.
#
# This is the gate that caught the real bug (2026-10-30):
#   hud-read-test.ps1 had Chinese text inside string literals; PS 5.1 decoded
#   the file as ANSI, the mojibake ate a string terminator, and the whole
#   script failed with "Unexpected token". A byte-count heuristic would have
#   flagged it too -- but it would ALSO flag working files, which is worse.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools\ps-parse-check.ps1
# Output: one line JSON on stdout: {"ok":true,"files":9,"errors":[]}
# ============================================================================
param(
  [string]$Root = ''
)

$ErrorActionPreference = 'Stop'

function Write-JsonLine([string]$json) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $json.ToCharArray()) {
    $code = [int]$ch
    if ($code -lt 32 -or $code -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
    else { [void]$sb.Append($ch) }
  }
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}

if ($Root -eq '') {
  $Root = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) ''
}
$files = @()
try {
  $files = Get-ChildItem -LiteralPath $Root -Recurse -File -Filter '*.ps1' -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch 'pet-udf' -and $_.FullName -notmatch 'node_modules' }
} catch { }

$errs = @()
foreach ($f in $files) {
  $tokens = $null
  $parseErrors = $null
  try {
    [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$parseErrors)
  } catch {
    $errs += ,@{
      file = $f.Name
      message = ('parser threw: ' + $_.Exception.Message)
    }
    continue
  }
  if ($parseErrors -and $parseErrors.Count -gt 0) {
    $first = $parseErrors[0]
    $errs += ,@{
      file = $f.Name
      message = ('line ' + $first.Extent.StartLineNumber + ': ' + $first.Message)
    }
  }
}

$out = [ordered]@{
  ok = ($errs.Count -eq 0)
  files = $files.Count
  errors = $errs
}
Write-JsonLine (ConvertTo-Json $out -Compress -Depth 6)
if ($errs.Count -gt 0) { exit 1 }
exit 0
