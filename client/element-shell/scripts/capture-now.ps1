# 只抓当前已经在跑的壳窗口（不重启，保留登录态/界面状态）
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win2 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$p = Split-Path $PSScriptRoot -Parent
$exe = Join-Path $p "node_modules\electron\dist\electron.exe"
$name = if ($args.Count -ge 1) { $args[0] } else { "v3-app.png" }
$outPath = Join-Path $p "evidence\$name"

$w = Get-Process electron -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 } |
  Sort-Object StartTime -Descending | Select-Object -First 1
if (-not $w) { "no window"; exit 1 }
$h = $w.MainWindowHandle

[Win2]::ShowWindow($h, 9) | Out-Null
$SWP = 0x0001 -bor 0x0002 -bor 0x0010
[Win2]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, $SWP) | Out-Null
[Win2]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 1400

$scale = [Win2]::GetDpiForWindow($h) / 96.0
$r = New-Object Win2+RECT
[Win2]::GetWindowRect($h, [ref]$r) | Out-Null
$l = [int]([Math]::Round($r.Left * $scale)); $t = [int]([Math]::Round($r.Top * $scale))
$wpx = [int]([Math]::Round(($r.Right - $r.Left) * $scale)); $hpx = [int]([Math]::Round(($r.Bottom - $r.Top) * $scale))

$pad = 60
$bmp = New-Object System.Drawing.Bitmap(($wpx + $pad * 2), ($hpx + $pad * 2))
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(($l - $pad), ($t - $pad), 0, 0, $bmp.Size)
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
[Win2]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, $SWP) | Out-Null
"saved $outPath ({0}x{1})" -f ($wpx + $pad * 2), ($hpx + $pad * 2)
