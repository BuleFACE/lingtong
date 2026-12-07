# 抓当前正在跑的便携版（LingTong.exe）窗口，不重启、不动登录态
param([string]$Name = "v70-shot.png")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Shot3 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$p = Split-Path $PSScriptRoot -Parent
$outPath = Join-Path $p "evidence\$Name"

$w = Get-Process LingTong -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1
if (-not $w) { "no window"; exit 1 }
$h = $w.MainWindowHandle

[Shot3]::ShowWindow($h, 9) | Out-Null
[Shot3]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, (0x0001 -bor 0x0002)) | Out-Null
[Shot3]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 1200

$r = New-Object Shot3+RECT
[Shot3]::GetWindowRect($h, [ref]$r) | Out-Null
$pad = 30
$wpx = ($r.Right - $r.Left) + $pad * 2
$hpx = ($r.Bottom - $r.Top) + $pad * 2
$bmp = New-Object System.Drawing.Bitmap($wpx, $hpx)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(($r.Left - $pad), ($r.Top - $pad), 0, 0, $bmp.Size)
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"saved $outPath ({0}x{1}) rect={2},{3}" -f $wpx, $hpx, $r.Left, $r.Top
