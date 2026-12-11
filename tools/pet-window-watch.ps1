# tools/pet-window-watch.ps1 -- resident foreground-window watcher
# ============================================================================
# Emits ONE compact JSON line whenever the foreground window or its title
# changes. The movie zone uses this to trigger auto-detect immediately instead
# of waiting for the 30-second fallback tick.
#
# Read-only: reads window titles / process names, never clicks or injects.
# ASCII only on purpose (Windows PowerShell 5.1 reads .ps1 in ANSI otherwise).
# ============================================================================
param(
  [int]$IntervalMs = 700,
  [int]$MaxTop = 12
)
$ErrorActionPreference = 'SilentlyContinue'

# Player time is read through Windows UI Automation (read-only).  It is
# optional: if the browser does not expose its control bar, the watcher
# keeps working exactly as before and simply reports player = null.
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch { }

# Windows media session (SMTC) -- read-only playhead/title for Edge/Chrome.
# Optional: if the API is unavailable, the watcher keeps working exactly as
# before and simply reports smtc = null. No injection, no control commands.
try { Add-Type -AssemblyName System.Runtime.WindowsRuntime } catch { }
$script:SmtcManager = $null
$script:SmtcAsTaskGeneric = $null
function Await-SmtcOp($op, [Type]$resultType, [int]$timeoutMs = 1500) {
  if (-not $script:SmtcAsTaskGeneric) {
    $script:SmtcAsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
  }
  $task = $script:SmtcAsTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  if (-not $task.Wait($timeoutMs)) { throw 'smtc timeout' }
  return $task.Result
}
function Get-SmtcSnapshot {
  try {
    if (-not $script:SmtcManager) {
      $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
      $mgrOp = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()
      $script:SmtcManager = Await-SmtcOp $mgrOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) 1500
    }
    if (-not $script:SmtcManager) { return $null }
    $sessions = $script:SmtcManager.GetSessions()
    if (-not $sessions -or $sessions.Count -eq 0) { return $null }
    $fallback = $null
    $browserPick = $null
    $browserSessions = @()
    for ($i = 0; $i -lt $sessions.Count; $i++) {
      $s = $sessions[$i]
      if (-not $s) { continue }
      $props = $null
      try { $props = Await-SmtcOp ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]) 800 } catch { }
      if (-not $props -or -not $props.Title) { continue }
      $tl = $null
      try { $tl = $s.GetTimelineProperties() } catch { }
      $info = $null
      try { $info = $s.GetPlaybackInfo() } catch { }
      $status = ''
      if ($info) { $status = [string]$info.PlaybackStatus }
      $sec = 0
      $dur = 0
      $lastUpdatedAt = 0
      if ($tl) {
        try { $sec = [double]$tl.Position.TotalSeconds } catch { }
        try { $dur = [double]$tl.EndTime.TotalSeconds } catch { }
        try {
          $atMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
          $ageMs = ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalMilliseconds
          if ($ageMs -ge 0 -and $ageMs -lt 86400000) { $lastUpdatedAt = $atMs - [long]$ageMs }
        } catch { }
      }
      $item = @{
        app = [string]$s.SourceAppUserModelId
        title = [string]$props.Title
        sec = [math]::Round($sec, 3)
        duration = [math]::Round($dur, 3)
        status = $status
        at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        lastUpdatedAt = $lastUpdatedAt
      }
      if (-not $fallback) { $fallback = $item }
      if ($item.app -match 'msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer') {
        # 2026-11-22 real-machine finding: with Bilibili autoplay-next there are
        # SEVERAL media sessions in Edge (main video + the recommended next one
        # + a preloaded one). The old code returned on the first "Playing"
        # session, which picked an arbitrary one -- often the recommended
        # video -- so the playhead belonged to a DIFFERENT film and the whole
        # timeline was off. Collect every browser session instead and let the
        # Node side pick the one matching the current profile (by title/duration).
        $browserSessions += $item
        if (-not $browserPick -or $status -eq 'Playing') { $browserPick = $item }
      }
    }
    if ($browserSessions.Count -gt 0) {
      $script:SmtcSessions = $browserSessions
      return $browserPick
    }
    if ($browserPick) { return $browserPick }
    return $fallback
  } catch { return $null }
}

try {
  Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class DpWindowWatch {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);

  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  public static long IdleMs() {
    try {
      LASTINPUTINFO li = new LASTINPUTINFO();
      li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
      if (!GetLastInputInfo(ref li)) return -1;
      return (long)(unchecked((uint)Environment.TickCount) - li.dwTime);
    } catch { return -1; }
  }
  public static int CursorX() {
    try { POINT p; if (GetCursorPos(out p)) return p.X; } catch { }
    return 0;
  }
  public static int CursorY() {
    try { POINT p; if (GetCursorPos(out p)) return p.Y; } catch { }
    return 0;
  }

  public static string Title(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    return sb.ToString();
  }
  public static string ProcName(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    try {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      return Process.GetProcessById((int)pid).ProcessName;
    } catch { return ""; }
  }
  public static uint ProcId(IntPtr h) {
    if (h == IntPtr.Zero) return 0;
    try {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      return pid;
    } catch { return 0; }
  }
  public static long ProcStartUnixMs(IntPtr h) {
    if (h == IntPtr.Zero) return 0;
    try {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == 0) return 0;
      var p = Process.GetProcessById((int)pid);
      return new DateTimeOffset(p.StartTime).ToUnixTimeMilliseconds();
    } catch { return 0; }
  }
  public static List<string> Tops(int max) {
    var outp = new List<string>();
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      if (outp.Count >= max) return false;
      if (!IsWindowVisible(h)) return true;
      int ex = GetWindowLong(h, -20);
      if ((ex & 0x80) != 0) return true;  // WS_EX_TOOLWINDOW: pet overlays
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      string t = sb.ToString();
      if (t.Trim().Length == 0) return true;
      string proc = ProcName(h);
      outp.Add(t + "\t" + proc);
      return true;
    }, IntPtr.Zero);
    return outp;
  }
}
"@ -ErrorAction SilentlyContinue
} catch {
  [Console]::Out.WriteLine('{"ok":false,"error":"Add-Type failed"}')
  exit 0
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

# Player time (UIA, read-only) -------------------------------------------------
# Bilibili exposes its control bar as Text elements: <current> "/" <duration>.
# We only match that exact three-item pattern inside one Y row, so recommendation
# card durations (single "mm:ss" labels) are ignored.
function Convert-ToSeconds([string]$s) {
  $p = $s.Split(':')
  if ($p.Count -eq 3) { return [int]$p[0] * 3600 + [int]$p[1] * 60 + [int]$p[2] }
  return [int]$p[0] * 60 + [int]$p[1]
}

$script:LastPlayerSec = -1
$script:LastPlayerAtMs = 0
# First UIA sample cannot prove playback is advancing; treat it as paused until
# a second sample changes sec. This avoids a false "playing" on a paused video.
$script:LastPlayerPaused = $true

$script:LastVideoRect = $null
$script:LastVideoRectAtMs = 0
$script:LastVideoHwnd = 0

# Generic video-element visual bounds from UIA. This is NOT a site selector:
# we look for the largest group whose class name mentions video/player inside
# the browser document. It is only used to crop a foreground screen capture
# when CDP is unavailable; if nothing credible is found we return null.
function Get-VideoRect($root) {
  try {
    $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $rootHwnd = 0
    try { $rootHwnd = [long]$root.Current.NativeWindowHandle } catch { }
    if ($script:LastVideoHwnd -ne $rootHwnd) {
      $script:LastVideoRect = $null
      $script:LastVideoRectAtMs = 0
      $script:LastVideoHwnd = $rootHwnd
    }
    if ($script:LastVideoRect -and ($nowMs - $script:LastVideoRectAtMs) -lt 3000) {
      return $script:LastVideoRect
    }
    $docCond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Document)
    $doc = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $docCond)
    if (-not $doc) {
      try { [Console]::Error.WriteLine('videoRect: NO DOCUMENT') } catch { }
      return $null
    }
    $groupCond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Group)
    $all = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $groupCond)
    $best = $null
    $bestScore = 0
    $bestCls = ''
    for ($i = 0; $i -lt $all.Count; $i++) {
      $e = $all.Item($i)
      $r = $e.Current.BoundingRectangle
      $rw = [double]$r.Width; $rh = [double]$r.Height
      if ([double]::IsNaN($rw) -or [double]::IsInfinity($rw) -or [double]::IsNaN($rh) -or [double]::IsInfinity($rh)) { continue }
      $w = [int]$rw; $h = [int]$rh
      if ($w -lt 160 -or $h -lt 90) { continue }
      $cls = ([string]$e.Current.ClassName).ToLowerInvariant()
      if ($cls -notmatch 'video|player') { continue }
      # 2026-11-22 real-machine finding (iQiyi): the page also exposes small
      # "videoListItem_image*" cards (268x151, ratio 1.78) for the recommended
      # list on the right. Those look like a perfect 16:9 video region but are
      # NOT the player. => Require a reasonably large region and prefer the
      #    player-ish class names.
      if ($w -lt 420 -or $h -lt 260) { continue }
      if ($cls -match 'imageitem|imagecontainer|poster|thumbnail|cover|avatar|banner|icon') { continue }
      $ratio = [double]$w / [double]$h
      # 2026-11-22 real-machine finding (Bilibili): the player exposes BOTH
      #   "primary-area" (shell + side panel, ratio 1.58) and "video-area"
      #   (picture only, ratio 1.77). The old scoring picked the shell, so the
      #   capture contained the player chrome plus the recommendation list
      #   instead of the picture. Prefer a className that names a video area,
      #   then pick by 16:9 closeness.
      $score = [double]$w * [double]$h
      $ratioPenalty = [Math]::Abs($ratio - 1.7778)
      # 2026-11-22 real-machine finding (iQiyi): the player layer reports a
      # 1.28 ratio (1472x1151, it includes the control bar / side area), so a
      # strict 16:9 filter dropped it entirely and no frame could be captured.
      # => Do NOT reject on ratio. Score by closeness instead, and prefer the
      #    classNames that clearly name a video layer.
      $score = $score * (1.0 - [Math]::Min(0.6, $ratioPenalty * 0.5))
      if ($cls -match 'video-area|video-perch|video-wrap|video-box|video-container|videolayer|video-layer') { $score = $score * 4.0 }
      elseif ($cls -match 'primary|container|wrapper|shell') { $score = $score * 0.35 }
      if ($score -gt $bestScore) {
        $bestScore = $score
        $bestCls = $cls
        $best = @{ x = [int]$r.X; y = [int]$r.Y; w = $w; h = $h; cls = $cls }
      }
    }
    if ($best) {
      $script:LastVideoRect = $best
      $script:LastVideoRectAtMs = $nowMs
      return $best
    }
    # debug: tell the outside world how many groups we saw
    try { [Console]::Error.WriteLine("videoRect none: groups=$($all.Count) fg=$($root.Current.Name)") } catch { }
  } catch {
    try { [Console]::Error.WriteLine('videoRect EXC: ' + $_.Exception.Message) } catch { }
  }
  return $null
}

function Get-ForegroundVideoRect {
  try {
    $fgH = [DpWindowWatch]::GetForegroundWindow()
    if ($fgH -eq [IntPtr]::Zero) { return $null }
    $proc = [DpWindowWatch]::ProcName($fgH)
    if ($proc -notmatch '^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$') { return $null }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($fgH)
    if (-not $root) { return $null }
    $vr = Get-VideoRect $root
    if (-not $vr) { return $null }
    return @{
      hwnd = $fgH.ToInt64()
      proc = $proc
      x = $vr.x; y = $vr.y; w = $vr.w; h = $vr.h
    }
  } catch {
    # debug: report the exception on stderr (does not affect the main loop)
    try { [Console]::Error.WriteLine('videoRect EXC: ' + $_.Exception.Message) } catch { }
    return $null
  }
}

function Get-PlayerTime {
  try {
    $fgH = [DpWindowWatch]::GetForegroundWindow()
    if ($fgH -eq [IntPtr]::Zero) { return $null }
    $fgProc = [DpWindowWatch]::ProcName($fgH)
    if ($fgProc -notmatch '^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$') { return $null }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($fgH)
    if (-not $root) { return $null }
    $cond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Text)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    $arr = @()
    for ($i = 0; $i -lt $all.Count; $i++) {
      $e = $all.Item($i)
      $r = $e.Current.BoundingRectangle
      if ($r.Width -le 0) { continue }
      $n = [string]$e.Current.Name
      if ($n -match '^\d{1,2}:\d{2}(?::\d{2})?$' -or $n -eq '/') {
        $arr += [pscustomobject]@{ Name = $n; X = [int]$r.X; Y = [int]$r.Y }
      }
    }
    foreach ($g in ($arr | Group-Object Y)) {
      $items = @($g.Group | Sort-Object X)
      for ($i = 0; $i -le $items.Count - 3; $i++) {
        if ($items[$i].Name -match '^\d{1,2}:\d{2}(?::\d{2})?$' -and
            $items[$i + 1].Name -eq '/' -and
            $items[$i + 2].Name -match '^\d{1,2}:\d{2}(?::\d{2})?$') {
          $sec = Convert-ToSeconds $items[$i].Name
          $dur = Convert-ToSeconds $items[$i + 2].Name
          $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
          if ($script:LastPlayerSec -ge 0 -and $sec -eq $script:LastPlayerSec) {
            if ($nowMs - $script:LastPlayerAtMs -gt 1500) { $script:LastPlayerPaused = $true }
          } elseif ($script:LastPlayerSec -ge 0) {
            $script:LastPlayerPaused = $false
          }
          $script:LastPlayerSec = $sec
          $script:LastPlayerAtMs = $nowMs
          $videoRect = Get-VideoRect $root
          return @{
            sec = $sec
            duration = $dur
            paused = [bool]$script:LastPlayerPaused
            at = $nowMs
            hwnd = $fgH.ToInt64()
            videoRect = $videoRect
          }
        }
      }
    }
  } catch { }
  return $null
}

# ---------------------------------------------------------------------------
# Permission dialog sitting ON TOP of the video
# ---------------------------------------------------------------------------
# Real-machine finding 2026-11-22 (owner's Edge):
#   Edge shows a modal permission bubble ("allow this app to access ...").
#   It is rendered INSIDE the player area, so:
#     * it lands in the captured picture -> the model sees a dialog, not the
#       video (that is why the pet said "the picture is blocked");
#     * it eats every click and key stroke -> the player's control bar never
#       appears, so the danmaku switch cannot be reached at all.
#   => Find such a button that overlaps the player rectangle and report it
#      (the caller closes it via UIA Invoke).
# Pure ASCII on purpose (PowerShell 5.1 reads .ps1 as ANSI without a BOM).
function Find-BlockingDialog($root, $videoRect) {
  if (-not $root -or -not $videoRect) { return $null }
  $px = [double]$videoRect.x; $py = [double]$videoRect.y
  $pw = [double]$videoRect.w; $ph = [double]$videoRect.h
  if ($pw -le 0 -or $ph -le 0) { return $null }
  $block = [string][char]0x963B + [char]0x6B62          # block
  $allow = [string][char]0x5141 + [char]0x8BB8          # allow
  $close = [string][char]0x5173 + [char]0x95ED          # close
  $no = [string][char]0x4E0D + [char]0x7528              # do not
  try {
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  } catch { return $null }
  for ($i = 0; $i -lt $all.Count; $i++) {
    $e = $all.Item($i)
    $ct = [string]$e.Current.ControlType.ProgrammaticName
    if ($ct -notmatch 'Button|CheckBox|Text') { continue }
    $nm = [string]$e.Current.Name
    if (-not $nm) { continue }
    if ($nm.Length -gt 24) { continue }
    $isBlock = ($nm -eq $block) -or ($nm -eq 'Block')
    $isAllow = ($nm -eq $allow) -or ($nm -eq 'Allow')
    $isClose = ($nm -eq $close) -or ($nm -match '^(Close|close)$')
    $isNo = $nm.StartsWith($no)
    if (-not ($isBlock -or $isAllow -or $isClose -or $isNo)) { continue }
    $r = $e.Current.BoundingRectangle
    $rw = [double]$r.Width; $rh = [double]$r.Height
    if ([double]::IsNaN($rw) -or [double]::IsInfinity($rw)) { continue }
    if ([double]::IsNaN($rh) -or [double]::IsInfinity($rh)) { continue }
    if ($rw -le 0 -or $rh -le 0) { continue }
    $cx = [double]$r.X + ($rw / 2); $cy = [double]$r.Y + ($rh / 2)
    if ($cx -lt $px -or $cx -gt ($px + $pw) -or $cy -lt $py -or $cy -gt ($py + $ph)) { continue }
    $kind = if ($isBlock) { 'block' } elseif ($isAllow) { 'allow' } elseif ($isClose) { 'close' } else { 'dismiss' }
    return @{ kind = $kind; name = $nm; x = [int]$r.X; y = [int]$r.Y; w = [int]$rw; h = [int]$rh }
  }
  return $null
}

# Current browser URL (UIA, read-only) ----------------------------------------
# Cached for 5 seconds per foreground window. Only the address bar value is
# read; page content is never touched here.
$script:LastUrlHwnd = 0
$script:LastUrl = ''
$script:LastUrlAtMs = 0
function Get-BrowserUrl($hwnd, $proc, $force = $false) {
  try {
    if ($proc -notmatch '^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$') { return '' }
    $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $key = [long]$hwnd
    if (-not $force -and $script:LastUrlHwnd -eq $key -and ($nowMs - $script:LastUrlAtMs) -lt 5000) {
      return $script:LastUrl
    }
    $script:LastUrlHwnd = $key
    $script:LastUrlAtMs = $nowMs
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    if (-not $root) { $script:LastUrl = ''; return '' }
    $cond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Edit)
    $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    for ($i = 0; $i -lt $edits.Count; $i++) {
      $e = $edits.Item($i)
      $val = ''
      try {
        $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $val = [string]$vp.Current.Value
      } catch { }
      if ($val -match '^https?://') {
        $script:LastUrl = $val.Trim()
        return $script:LastUrl
      }
    }
    $script:LastUrl = ''
  } catch { }
  return ''
}

# Native media windows (UIA title only) ---------------------------------------
# Browser video is covered by Get-PlayerTime + Get-SmtcSnapshot; this covers
# desktop music/video apps whose window title contains the current track.
$script:LastMedia = $null
function Get-MediaInfo($title, $proc) {
  try {
    $p = ([string]$proc).ToLowerInvariant()
    if ($p -match '^(cloudmusic|qqmusic|spotify|foobar2000|musicbee|aimp|kugou|kuwo|winamp|itunes)$') {
      return @{ app = $p; playing = $true; kind = 'music'; title = [string]$title }
    }
    if ($p -match '^(potplayer|potplayermini64|vlc|mpv)$') {
      return @{ app = $p; playing = $true; kind = 'video'; title = [string]$title }
    }
  } catch { }
  return $null
}

$last = ''
$nextPlayerAt = [DateTime]::MinValue
$nextVideoAt = [DateTime]::MinValue
$nextSmtcAt = [DateTime]::MinValue
$lastHeartbeatAt = [DateTime]::MinValue
$script:LastIdleBucket = -1
$script:LastInput = ''
$script:LastUrlOut = ''
$script:LastMediaJson = ''
$script:PrevCursorX = [int]::MinValue
$script:PrevCursorY = [int]::MinValue
$script:PrevIdleMs = -1
$script:LastMouseAtMs = 0
while ($true) {
  $h = [DpWindowWatch]::GetForegroundWindow()
  $fgTitle = [DpWindowWatch]::Title($h)
  $fgProc = [DpWindowWatch]::ProcName($h)
  $fgPid = [DpWindowWatch]::ProcId($h)
  $fgStartedAt = [DpWindowWatch]::ProcStartUnixMs($h)
  $tops = [DpWindowWatch]::Tops($MaxTop)
  $sig = [string]$h + '|' + $fgTitle + '|' + $fgProc + '|' + [string]$fgPid + '|' + [string]$fgStartedAt + '|' + ($tops -join '||')
  $changed = ($sig -ne $last)
  $player = $null
  $video = $null
  $smtc = $null
  $nowDt = [DateTime]::UtcNow
  if ($nowDt -ge $nextVideoAt) {
    $video = Get-ForegroundVideoRect
    $nextVideoAt = $nowDt.AddMilliseconds(2000)
  }
  if ($nowDt -ge $nextPlayerAt) {
    $player = Get-PlayerTime
    # Poll faster while playing so pause/seek is noticed quickly; slower when
    # paused or when no player is available, to keep UIA scanning light.
    if (-not $player) {
      $nextPlayerAt = $nowDt.AddMilliseconds(5000)
    } elseif ($script:LastPlayerPaused) {
      $nextPlayerAt = $nowDt.AddMilliseconds(2500)
    } else {
      $nextPlayerAt = $nowDt.AddMilliseconds(1200)
    }
  }
  if ($nowDt -ge $nextSmtcAt) {
    if ($fgProc -match '^(msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer)$') {
      $smtc = Get-SmtcSnapshot
    }
    $nextSmtcAt = $nowDt.AddMilliseconds(1000)
  }

  # Idle / input activity (GetLastInputInfo only: never key codes or text).
  $idleMs = [DpWindowWatch]::IdleMs()
  $idleBucket = -1
  if ($idleMs -ge 0) {
    if ($idleMs -ge 300000) { $idleBucket = 2 }
    elseif ($idleMs -ge 60000) { $idleBucket = 1 }
    else { $idleBucket = 0 }
  }
  $idleChanged = ($idleBucket -ne $script:LastIdleBucket)
  if ($idleChanged) { $script:LastIdleBucket = $idleBucket }

  $cx = [DpWindowWatch]::CursorX()
  $cy = [DpWindowWatch]::CursorY()
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $input = ''
  $keyboardOk = ($script:LastMouseAtMs -eq 0 -or ($nowMs - $script:LastMouseAtMs) -gt 1500)
  if ($script:PrevCursorX -ne [int]::MinValue -and
      ($cx -ne $script:PrevCursorX -or $cy -ne $script:PrevCursorY)) {
    $input = 'mouse'
    $script:LastMouseAtMs = $nowMs
  } elseif ($keyboardOk -and $script:PrevIdleMs -ge 0 -and $idleMs -ge 0 -and
            $idleMs -lt ($script:PrevIdleMs - 100)) {
    # The idle clock reset while the pointer stayed still => keyboard/wheel.
    $input = 'keyboard'
  } elseif ($keyboardOk -and $idleMs -ge 0 -and $idleMs -lt 1000 -and $script:PrevIdleMs -ge 0 -and
            $script:PrevIdleMs -lt 1000 -and
            $cx -eq $script:PrevCursorX -and $cy -eq $script:PrevCursorY) {
    # Continuous input with a still pointer: typing (or wheel scrolling).
    $input = 'keyboard'
  }
  $script:PrevCursorX = $cx
  $script:PrevCursorY = $cy
  $script:PrevIdleMs = $idleMs
  if ($input -ne '') { $script:LastInput = $input }

  # Address bar / current media title (cached; force refresh on window/title change).
  $url = Get-BrowserUrl $h $fgProc $changed
  $urlChanged = ($url -ne $script:LastUrlOut)
  if ($urlChanged) { $script:LastUrlOut = $url }
  $media = Get-MediaInfo $fgTitle $fgProc
  $mediaJson = ''
  if ($media) { try { $mediaJson = ConvertTo-Json $media -Compress -Depth 3 } catch { $mediaJson = '' } }
  $mediaChanged = ($mediaJson -ne $script:LastMediaJson)
  if ($mediaChanged) { $script:LastMediaJson = $mediaJson }

  $heartbeat = $false
  if (($nowDt - $lastHeartbeatAt).TotalMilliseconds -ge 2000) {
    $heartbeat = $true
    $lastHeartbeatAt = $nowDt
  }

  if ($changed -or $player -or $video -or $smtc -or $heartbeat -or $input -ne '' -or $idleChanged -or $urlChanged -or $mediaChanged) {
    $topArr = $null
    if ($changed) {
      $last = $sig
      $topArr = @()
      foreach ($t in $tops) {
        $parts = $t -split "`t", 2
        $topArr += ,@{ title = $parts[0]; proc = $parts[1] }
      }
    }
    # A permission bubble sitting on the picture blocks the model AND eats
    # every click (so the player's control bar never shows up).
    $blocker = $null
    try {
      $vr = $null
      if ($video -and $video.videoRect) { $vr = $video.videoRect }
      elseif ($player -and $player.videoRect) { $vr = $player.videoRect }
      if ($vr) { $blocker = Find-BlockingDialog $root $vr }
    } catch { }
    $out = [ordered]@{
      ok = $true
      changed = $changed
      heartbeat = $heartbeat
      title = $fgTitle
      proc = $fgProc
      pid = $fgPid
      startedAt = $fgStartedAt
      tops = $topArr
      player = $player
      video = $video
      smtc = $smtc
      smtcs = $script:SmtcSessions
      blocker = $blocker
      idleMs = $idleMs
      idleBucket = $idleBucket
      input = $input
      lastInput = $script:LastInput
      url = $url
      media = $media
    }
    try { Write-AsciiJson (ConvertTo-Json $out -Compress -Depth 6) } catch { }
  }
  Start-Sleep -Milliseconds $IntervalMs
}
