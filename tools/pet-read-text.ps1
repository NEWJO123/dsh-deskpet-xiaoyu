# pet-read-text.ps1 -- read the visible text of the current foreground window.
# ============================================================================
# Read-only local observation for the desk pet's reading mode.
#   1) Windows UI Automation TextPattern (browser / reader / document text)
#   2) Windows.Media.Ocr fallback (only the foreground window rectangle)
#
# Privacy:
#   - Only the foreground window (or an explicitly named process) is read.
#   - No full-desktop capture, no network, no clipboard, no input injection.
#   - OCR temp PNG is deleted immediately; no image or text is persisted here.
#
# Output: exactly one JSON line on stdout. Diagnostics go to stderr.
# ASCII-only source on purpose (PowerShell 5.1 reads BOM-less .ps1 as ANSI).
# ============================================================================
param(
  [int]$MaxChars = 4000,
  [string]$Proc = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Note([string]$m) {
  try { [Console]::Error.WriteLine($m) } catch { }
}

function Write-JsonLine([string]$json) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $json.ToCharArray()) {
    $code = [int]$ch
    if ($code -lt 32 -or $code -gt 126) {
      [void]$sb.Append(('\u{0:x4}' -f $code))
    } else {
      [void]$sb.Append($ch)
    }
  }
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}

# --- Win32 (read-only) ------------------------------------------------------
$cs = @'
namespace PetRead {
  using System;
  using System.Text;
  using System.Runtime.InteropServices;

  public static class Native {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;

    public delegate bool EnumProc(IntPtr h, IntPtr p);

    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);

    public static bool EnableDpi() {
      try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return true; } catch { }
      try { return SetProcessDPIAware(); } catch { }
      return false;
    }

    public static string Title(IntPtr h) {
      try {
        var sb = new StringBuilder(1024);
        int n = GetWindowText(h, sb, sb.Capacity);
        return n > 0 ? sb.ToString() : "";
      } catch { return ""; }
    }

    public static string ProcOf(IntPtr h) {
      try {
        uint pid; GetWindowThreadProcessId(h, out pid);
        if (pid == 0) return "";
        using (var p = System.Diagnostics.Process.GetProcessById((int)pid)) return p.ProcessName;
      } catch { return ""; }
    }

    public static bool IsSelf(string proc) {
      string p = (proc ?? "").Trim().ToLowerInvariant();
      return p == "pethost" || p == "deskpet" || p == "deskpet-webview";
    }

    public static bool IsToolWindow(IntPtr h) {
      try { return (GetWindowLong(h, -20) & 0x80) != 0; } catch { return false; }
    }

    public static IntPtr FindWindow(string wantProc) {
      string want = (wantProc ?? "").Trim().ToLowerInvariant();
      IntPtr fg = GetForegroundWindow();
      if (want.Length > 0) {
        if (fg != IntPtr.Zero && ProcOf(fg).ToLowerInvariant() == want) return fg;
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr p) {
          if (found != IntPtr.Zero) return false;
          if (!IsWindowVisible(h) || IsIconic(h) || IsToolWindow(h)) return true;
          if (ProcOf(h).ToLowerInvariant() != want) return true;
          if (Title(h).Trim().Length == 0) return true;
          found = h;
          return false;
        }, IntPtr.Zero);
        return found;
      }
      if (fg != IntPtr.Zero && !IsSelf(ProcOf(fg)) && Title(fg).Trim().Length > 0) return fg;
      IntPtr alt = IntPtr.Zero;
      EnumWindows(delegate(IntPtr h, IntPtr p) {
        if (alt != IntPtr.Zero) return false;
        if (!IsWindowVisible(h) || IsIconic(h) || IsToolWindow(h)) return true;
        if (IsSelf(ProcOf(h))) return true;
        if (Title(h).Trim().Length == 0) return true;
        alt = h;
        return false;
      }, IntPtr.Zero);
      return alt;
    }

    public static int[] Rect(IntPtr h) {
      RECT r;
      try {
        int hr = DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
        if (hr == 0) {
          int w = r.Right - r.Left, hh = r.Bottom - r.Top;
          if (w > 0 && hh > 0) return new int[] { r.Left, r.Top, w, hh };
        }
      } catch { }
      try {
        if (GetWindowRect(h, out r)) {
          int w = r.Right - r.Left, hh = r.Bottom - r.Top;
          if (w > 0 && hh > 0) return new int[] { r.Left, r.Top, w, hh };
        }
      } catch { }
      return null;
    }

    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  }
}
'@

Add-Type -AssemblyName System.Drawing | Out-Null
if (-not ('PetRead.Native' -as [type])) {
  Add-Type -TypeDefinition $cs -Language CSharp -ReferencedAssemblies System.Drawing -ErrorAction Stop
}
[void][PetRead.Native]::EnableDpi()

# --- UI Automation ----------------------------------------------------------
$uiaReady = $false
try {
  Add-Type -AssemblyName UIAutomationClient | Out-Null
  Add-Type -AssemblyName UIAutomationTypes | Out-Null
  $uiaReady = $true
} catch { Note ('UIA unavailable: ' + $_.Exception.Message) }

function Read-ElementText($el) {
  if (-not $el) { return '' }
  try { if ($el.Current.IsPassword) { return '' } } catch { }
  $parts = New-Object System.Collections.Generic.List[string]
  $p = $null
  try {
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$p)) {
      $ranges = @($p.GetVisibleRanges())
      foreach ($range in $ranges) {
        try {
          $t = [string]$range.GetText(8000)
          if ($t -and $t.Trim().Length) { $parts.Add($t.Trim()) }
        } catch { }
      }
      if ($parts.Count -eq 0) {
        try {
          $t = [string]$p.DocumentRange.GetText(8000)
          if ($t -and $t.Trim().Length) { $parts.Add($t.Trim()) }
        } catch { }
      }
    }
  } catch { }
  if ($parts.Count -eq 0) {
    $vp = $null
    try {
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $t = [string]$vp.Current.Value
        if ($t -and $t.Trim().Length) { $parts.Add($t.Trim()) }
      }
    } catch { }
  }
  return (($parts -join "`n").Trim())
}

function Read-UiaText([IntPtr]$h, [int]$limit) {
  if (-not $uiaReady -or $h -eq [IntPtr]::Zero) { return '' }
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    if (-not $root) { return '' }
    $seen = New-Object System.Collections.Generic.HashSet[string]
    $sb = New-Object System.Text.StringBuilder
    $docCond = New-Object -TypeName System.Windows.Automation.PropertyCondition -ArgumentList @(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Document
    )
    $editCond = New-Object -TypeName System.Windows.Automation.PropertyCondition -ArgumentList @(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Edit
    )
    $conds = @($docCond, $editCond)
    foreach ($cond in $conds) {
      $nodes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
      foreach ($el in $nodes) {
        $t = Read-ElementText $el
        if (-not $t) { continue }
        $key = $t.Substring(0, [Math]::Min(80, $t.Length))
        if ($seen.Contains($key)) { continue }
        [void]$seen.Add($key)
        if ($sb.Length -gt 0) { [void]$sb.Append("`n") }
        [void]$sb.Append($t)
        if ($sb.Length -ge $limit) { break }
      }
      if ($sb.Length -ge $limit) { break }
    }
    $out = $sb.ToString().Trim()
    # UIA represents images/objects as U+FFFC; drop them and collapse blank lines.
    $out = $out -replace ([string][char]0xFFFC), ''
    $out = [regex]::Replace($out, "`n{3,}", "`n`n")
    if ($out.Length -gt $limit) { $out = $out.Substring(0, $limit) }
    return $out
  } catch {
    Note ('UIA read failed: ' + $_.Exception.Message)
    return ''
  }
}

# --- WinRT OCR (local only) -------------------------------------------------
$ocrReady = $false
$ocrEngine = $null
$asTaskGeneric = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
  if ($asTaskGeneric) { $ocrReady = $true }
} catch { Note ('OCR types unavailable: ' + $_.Exception.Message) }

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

function New-OcrEngine([string]$langTag) {
  if (-not $ocrReady) { return $null }
  try {
    $lang = [Windows.Globalization.Language]::new($langTag)
    $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    if ($e) { return $e }
  } catch { }
  try { return [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() } catch { return $null }
}

function Read-OcrText([System.Drawing.Bitmap]$bmp, [string]$tmp) {
  if (-not $ocrEngine) { return '' }
  try {
    $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
      $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $sb = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        $res = Await ($ocrEngine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
        return [string]$res.Text
      } finally { try { $sb.Dispose() } catch { } }
    } finally { try { $stream.Dispose() } catch { } }
  } catch {
    Note ('OCR failed: ' + $_.Exception.Message)
    return ''
  } finally {
    try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch { }
  }
}

function Normalize-OcrText([string]$t) {
  if (-not $t) { return '' }
  $x = $t -replace "`r`n", "`n"
  # Windows OCR often inserts spaces between CJK glyphs. Remove only the
  # spaces that sit between two CJK characters / before CJK punctuation.
  $x = [regex]::Replace($x, '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', '')
  $x = [regex]::Replace($x, '(?<=[\u4e00-\u9fff])\s+(?=[\u3000-\u303f\uff00-\uffef])', '')
  return $x.Trim()
}

function Read-OcrWindow([IntPtr]$h, [int]$limit) {
  if (-not $ocrEngine -or $h -eq [IntPtr]::Zero) { return '' }
  $rect = [PetRead.Native]::Rect($h)
  if (-not $rect) { return '' }
  $w = [int]$rect[2]; $hh = [int]$rect[3]
  if ($w -lt 16 -or $hh -lt 16) { return '' }
  $bmp = New-Object System.Drawing.Bitmap($w, $hh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  try {
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try { $g.CopyFromScreen([int]$rect[0], [int]$rect[1], 0, 0, (New-Object System.Drawing.Size($w, $hh)), [System.Drawing.CopyPixelOperation]::SourceCopy) }
    finally { $g.Dispose() }
    $tmp = Join-Path $env:TEMP ('pet-read-' + $PID + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.png')
    $t = Normalize-OcrText ((Read-OcrText $bmp $tmp).Trim())
    if ($t.Length -gt $limit) { $t = $t.Substring(0, $limit) }
    return $t
  } catch {
    Note ('OCR window failed: ' + $_.Exception.Message)
    return ''
  } finally {
    try { $bmp.Dispose() } catch { }
  }
}

# --- main -------------------------------------------------------------------
$max = [Math]::Max(500, [Math]::Min(12000, $MaxChars))
$ocrEngine = New-OcrEngine 'zh-Hans-CN'
$h = [PetRead.Native]::FindWindow($Proc)
if ($h -eq [IntPtr]::Zero) {
  $r = [ordered]@{ ok = $false; proc = ''; title = ''; source = ''; text = ''; chars = 0; truncated = $false; reason = 'no-readable-window' }
  Write-JsonLine (ConvertTo-Json $r -Compress -Depth 5)
  exit 0
}

$procName = [PetRead.Native]::ProcOf($h)
$title = [PetRead.Native]::Title($h)
$source = 'uia'
$text = Read-UiaText $h $max
if ($text.Length -lt 8) {
  $source = 'ocr'
  $text = Read-OcrWindow $h $max
}
if (-not $text) { $source = '' }
$truncated = $text.Length -ge $max
$out = [ordered]@{
  ok = [bool]($text.Length -gt 0)
  proc = $procName
  title = $title
  source = $source
  text = $text
  chars = $text.Length
  truncated = $truncated
  reason = if ($text.Length -gt 0) { '' } else { 'uia-empty;ocr-empty' }
}
Write-JsonLine (ConvertTo-Json $out -Compress -Depth 5)
