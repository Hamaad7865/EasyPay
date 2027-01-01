# Types a code into the till as a scanner would: the letters at once, then Enter.
# Only into the till run from this copy of the code, never another one that is
# open on the PC, and only once that window is the one in front.
param([Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9-]{4,40}$')][string]$Code)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Win {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int how);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
}
'@
Add-Type -AssemblyName System.Windows.Forms
$here = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
# run by Gradle it is a java.exe; packaged, a program of its own
$ids = Get-CimInstance Win32_Process -Filter "Name='java.exe' or Name='javaw.exe' or Name like 'EasyPay%.exe'" |
  Where-Object { if ($_.Name -like 'java*') { $_.CommandLine -and $_.CommandLine.Replace('/', '\').Contains("$here\") } else { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$here\", 'OrdinalIgnoreCase') } } |
  ForEach-Object { $_.ProcessId }
$till = @($ids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue } | Where-Object { $_.MainWindowTitle -eq 'EasyPay Till' })
if ($till.Count -ne 1) { [Console]::Error.WriteLine("the test till is not open"); exit 1 }
$h = $till[0].MainWindowHandle
if ([Win]::IsIconic($h)) { [void][Win]::ShowWindow($h, 9) }
# Windows lets a program bring a window forward only after a key of its own; this one does nothing (F24)
[Win]::keybd_event(0x87, 0, 0, [UIntPtr]::Zero); [Win]::keybd_event(0x87, 0, 2, [UIntPtr]::Zero)
[void][Win]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 400
if ([Win]::GetForegroundWindow() -ne $h) { [Console]::Error.WriteLine("the test till could not be brought to the front; click it and try again"); exit 1 }
[System.Windows.Forms.SendKeys]::SendWait($Code + '{ENTER}')
