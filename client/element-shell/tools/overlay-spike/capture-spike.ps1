param(
  [Parameter(Mandatory=$true)][string]$Out,
  [int]$Margin = 16,
  [string]$WindowTitle = 'shell spike'
)
# Capture our spike window, matched by title. Avoids grabbing other
# electron-based apps that share the process name.
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class SpikeW32 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
}
"@

$p = Get-Process -Name electron -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowTitle -eq $WindowTitle -and $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1
if (-not $p) { throw "spike window '$WindowTitle' not found" }

$r = New-Object SpikeW32+RECT
[SpikeW32]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
[SpikeW32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 400

$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
$x = [Math]::Max($screen.X, $r.L - $Margin)
$y = [Math]::Max($screen.Y, $r.T - $Margin)
$w = [Math]::Min($screen.Right, $r.R + $Margin) - $x
$h = [Math]::Min($screen.Bottom, $r.B + $Margin) - $y
if ($w -le 0 -or $h -le 0) { Write-Error "invalid capture rect"; exit 1 }

$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
$g.Dispose()
$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "SAVED $Out ${w}x${h} at ($x,$y) rect=($($r.L),$($r.T))-($($r.R),$($r.B))"
