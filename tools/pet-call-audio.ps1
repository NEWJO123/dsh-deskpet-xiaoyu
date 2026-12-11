param(
  [ValidateSet('set','restore','status')][string]$Action = 'status',
  [string]$StateDir = ''
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

Add-Type @"
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObjectCA { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumeratorCA {
  int NotImpl1();
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDeviceCA ppDevice);
  int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDeviceCA ppDevice);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCA {
  int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, out IntPtr ppInterface);
  int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
  int GetState(out int pdwState);
}

[ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")] class CPolicyConfigClientCA { }

[ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPolicyConfigCA {
  int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr ppFormat);
  int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bDefault, IntPtr ppFormat);
  int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName);
  int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pEndpointFormat, IntPtr mixFormat);
  int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
  int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pmftPeriod);
  int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pMode);
  int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr mode);
  int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr key, IntPtr pv);
  int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr key, IntPtr pv);
  int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int role);
  int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bVisible);
}

public static class AudioPolicyCA {
  public static string DefaultId(int flow, int role) {
    var e = (IMMDeviceEnumeratorCA)(new MMDeviceEnumeratorComObjectCA());
    IMMDeviceCA d; int hr = e.GetDefaultAudioEndpoint(flow, role, out d);
    if (hr != 0 || d == null) return "";
    string id; d.GetId(out id); return id;
  }
  public static int SetDefault(string id, int role) {
    var c = (IPolicyConfigCA)(new CPolicyConfigClientCA());
    return c.SetDefaultEndpoint(id, role);
  }
}
"@

function Get-CableOutputId {
  try {
    $dev = @(Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue |
      Where-Object { $_.FriendlyName -match '^CABLE Output' -and $_.Status -eq 'OK' } |
      Select-Object -First 1)
    if (-not $dev.Count) { return '' }
    if ($dev[0].InstanceId -match '(\{0\.0\.1\.00000000\}\.\{[0-9a-fA-F\-]+\})') { return $Matches[1] }
  } catch { }
  return ''
}
function Get-DefaultCaptureIds { return @(0,1,2 | ForEach-Object { [AudioPolicyCA]::DefaultId(1, $_) }) }
function Emit($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5)) }
function Get-BackupPath {
  if ($StateDir) { return (Join-Path $StateDir 'call-audio-backup.json') }
  return (Join-Path $PSScriptRoot 'call-audio-backup.json')
}

if ($Action -eq 'status') {
  $cable = Get-CableOutputId
  Emit @{ ok = $true; action = 'status'; cable = $cable; defaults = (Get-DefaultCaptureIds); isCable = ((Get-DefaultCaptureIds) -contains $cable) }
  exit 0
}

if ($Action -eq 'set') {
  $cable = Get-CableOutputId
  if (-not $cable) { Emit @{ ok = $false; action = 'set'; error = 'no-cable-output' }; exit 0 }
  $cur = Get-DefaultCaptureIds
  if ($cur -contains $cable) { Emit @{ ok = $true; action = 'set'; changed = $false; cable = $cable; defaults = $cur }; exit 0 }
  $backup = Get-BackupPath
  try {
    if (-not (Test-Path $backup)) {
      @{ at = (Get-Date).ToUniversalTime().ToString('o'); previous = $cur } | ConvertTo-Json -Compress -Depth 5 | Set-Content -Path $backup -Encoding UTF8
    }
  } catch { }
  $hrs = @()
  foreach ($role in 0,1,2) { try { $hrs += [AudioPolicyCA]::SetDefault($cable, $role) } catch { $hrs += -1 } }
  $now = Get-DefaultCaptureIds
  Emit @{ ok = ($now -contains $cable); action = 'set'; changed = $true; cable = $cable; defaults = $now; hr = $hrs }
  exit 0
}

if ($Action -eq 'restore') {
  $backup = Get-BackupPath
  if (-not (Test-Path $backup)) { Emit @{ ok = $true; action = 'restore'; restored = $false; reason = 'no-backup' }; exit 0 }
  $prev = @()
  try { $prev = @((Get-Content $backup -Raw -Encoding UTF8 | ConvertFrom-Json).previous) } catch { $prev = @() }
  $hrs = @()
  for ($i = 0; $i -lt 3; $i++) {
    $id = $prev[$i]
    if ($id) { try { $hrs += [AudioPolicyCA]::SetDefault([string]$id, $i) } catch { $hrs += -1 } }
  }
  try { Remove-Item $backup -Force } catch { }
  Emit @{ ok = $true; action = 'restore'; restored = $true; defaults = (Get-DefaultCaptureIds); hr = $hrs }
  exit 0
}
