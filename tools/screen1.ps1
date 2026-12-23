# Test helper: moves the Deck window onto display 1 (DISPLAY1) and screenshots that display only.
# usage: powershell -File screen1.ps1 -Out shot.png [-Keys "^t"] [-Delay 300]
param([string]$Out = "$env:TEMP\screen1.png", [string]$Keys = "", [int]$Delay = 300)
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); }
"@
[W]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$scr = [System.Windows.Forms.Screen]::AllScreens | Where-Object { $_.DeviceName -like '*DISPLAY1' } | Select-Object -First 1
$b = $scr.Bounds
$proc = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like 'Deck*' } | Select-Object -First 1
if ($proc) {
  [W]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null
  [W]::SetWindowPos($proc.MainWindowHandle, [IntPtr]::Zero, $b.X + 80, $b.Y + 60, 440, 900, 0x0040) | Out-Null
  [W]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 1200
}
if ($Keys) { [System.Windows.Forms.SendKeys]::SendWait($Keys); Start-Sleep -Milliseconds $Delay }
$bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
[Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size)
$bmp.Save($Out); $Out
