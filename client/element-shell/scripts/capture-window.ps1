param(
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$ProcessName = "",
  [int]$Margin = 0
)

# 抓取屏幕截图；若给了 -ProcessName 且该进程有主窗口，则只裁该窗口矩形。
# 用法: powershell -NoProfile -File scripts\capture-window.ps1 -Out evidence\shot.png -ProcessName electron

Add-Type -AssemblyName System.Drawing, System.Windows.Forms

function Get-WinRect([string]$procName) {
  if (-not $procName) { return $null }
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@ -ErrorAction SilentlyContinue
  $procs = Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
  if (-not $procs) { return $null }
  $p = $procs | Sort-Object StartTime -Descending | Select-Object -First 1
  $r = New-Object W32+RECT
  if ([W32]::GetWindowRect($p.MainWindowHandle, [ref]$r)) {
    return @{ Left = $r.Left; Top = $r.Top; Right = $r.Right; Bottom = $r.Bottom; Handle = $p.MainWindowHandle }
  }
  return $null
}

$rect = Get-WinRect $ProcessName
if ($rect) { [W32]::SetForegroundWindow($rect.Handle) | Out-Null; Start-Sleep -Milliseconds 350 }

$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
if ($rect) {
  $x = [Math]::Max($screen.X, $rect.Left - $Margin)
  $y = [Math]::Max($screen.Y, $rect.Top - $Margin)
  $w = [Math]::Min($screen.Right, $rect.Right + $Margin) - $x
  $h = [Math]::Min($screen.Bottom, $rect.Bottom + $Margin) - $y
} else {
  $x = $screen.X; $y = $screen.Y; $w = $screen.Width; $h = $screen.Height
}
if ($w -le 0 -or $h -le 0) { Write-Error "invalid capture rect"; exit 1 }

$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
$g.Dispose()

$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "SAVED $Out ${w}x${h} at ($x,$y)"
