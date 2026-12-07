param(
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Title = '内网 Matrix',
  [int]$TargetPid = 0,
  [int]$Margin = 16
)

# 按窗口标题定位探针 Electron 主窗口并截屏（scripts/capture-window.ps1 只按进程名取最新，
# 同机存在其它 electron 窗口时会抓错；本辅助限定标题，仅服务 theme-bridge 探针）。

Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32T {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$procs = Get-Process -Name electron -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$Title*" } |
  Where-Object { $_.MainWindowTitle -notlike "*spike*" }
if ($TargetPid -gt 0) { $procs = $procs | Where-Object { $_.Id -eq $TargetPid } }
if (-not $procs) { Write-Error "no electron window matching title '$Title' pid=$TargetPid"; exit 1 }

$p = $procs | Select-Object -First 1
$r = New-Object W32T+RECT
[W32T]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
[W32T]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 400
[W32T]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null

$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
$x = [Math]::Max($screen.X, $r.Left - $Margin)
$y = [Math]::Max($screen.Y, $r.Top - $Margin)
$w = [Math]::Min($screen.Right, $r.Right + $Margin) - $x
$h = [Math]::Min($screen.Bottom, $r.Bottom + $Margin) - $y
if ($w -le 0 -or $h -le 0) { Write-Error "invalid capture rect"; exit 1 }

$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
$g.Dispose()

$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "SAVED $Out ${w}x${h} at ($x,$y) pid=$($p.Id) title=$($p.MainWindowTitle)"
