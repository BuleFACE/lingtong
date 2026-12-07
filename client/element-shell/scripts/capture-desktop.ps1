# 抓壳窗口在真实桌面上的样子（含 20px 透明边距与自绘阴影）
# 透明窗口不能走 capturePage（透明区压成黑色），只能桌面级 CopyFromScreen。
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win {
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
$outPath = Join-Path $p "evidence\v2-desktop.png"
$exe = Join-Path $p "node_modules\electron\dist\electron.exe"

# 只清理本工程启动的 electron，别误杀本机其它 Electron 应用
Get-Process electron -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -eq $exe } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 700

Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$proc = Start-Process -FilePath $exe -ArgumentList "." -WorkingDirectory $p -PassThru `
  -RedirectStandardOutput (Join-Path $p "evidence\run.log") -RedirectStandardError (Join-Path $p "evidence\run.log.err")

$h = [IntPtr]::Zero
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 500
  $proc.Refresh()
  if ($proc.MainWindowHandle -ne 0) { $h = $proc.MainWindowHandle; break }
}
if ($h -eq [IntPtr]::Zero) { "no window"; exit 1 }

Start-Sleep -Seconds 3

# 抬到最前：ShowWindow + TOPMOST（后台进程调 SetForegroundWindow 常被系统拒绝）
[Win]::ShowWindow($h, 9) | Out-Null
$HWND_TOPMOST = [IntPtr](-1)
$HWND_NOTOPMOST = [IntPtr](-2)
$SWP = 0x0001 -bor 0x0002 -bor 0x0010
[Win]::SetWindowPos($h, $HWND_TOPMOST, 0, 0, 0, 0, $SWP) | Out-Null
[Win]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 1300

$scale = [Win]::GetDpiForWindow($h) / 96.0
$r = New-Object Win+RECT
[Win]::GetWindowRect($h, [ref]$r) | Out-Null
$l = [int]([Math]::Round($r.Left * $scale))
$t = [int]([Math]::Round($r.Top * $scale))
$wpx = [int]([Math]::Round(($r.Right - $r.Left) * $scale))
$hpx = [int]([Math]::Round(($r.Bottom - $r.Top) * $scale))
"rect {0},{1} {2}x{3} scale={4} fg={5}" -f $l, $t, $wpx, $hpx, $scale, ([Win]::GetForegroundWindow() -eq $h)

# 四周留 60px 桌面，才看得到阴影与透明边距
$pad = 60
$bmp = New-Object System.Drawing.Bitmap(($wpx + $pad * 2), ($hpx + $pad * 2))
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(($l - $pad), ($t - $pad), 0, 0, $bmp.Size)
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()

[Win]::SetWindowPos($h, $HWND_NOTOPMOST, 0, 0, 0, 0, $SWP) | Out-Null
"saved $outPath"
