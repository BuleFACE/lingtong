param(
  [string]$Name = "t.png",
  [switch]$Print,
  [double]$CX = -1, [double]$CY = -1,
  [string]$Mode = "shot",
  [double]$CX2 = 0, [double]$CY2 = 0,
  [int]$Hold = 0
)
# 说明：坐标以「页面 CSS px」给出（与 getBoundingClientRect 一致）。
# 本脚本先把进程设为 per-monitor DPI aware，之后 user32 全部是物理像素，
# 于是 屏幕物理坐标 = 窗口物理原点 + body 内缩(4 CSS) + CSS*1.5。
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32P {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
# -4 = PER_MONITOR_AWARE_V2
[W32P]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

$proc = Get-Process LingTong -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$hwnd = $proc.MainWindowHandle
# 先最小化再还原：这是最可靠的"把窗口提到最前"的办法（SetForegroundWindow 常被前台锁拦住）
[W32P]::ShowWindow($hwnd, 6) | Out-Null
Start-Sleep -Milliseconds 200
[W32P]::ShowWindow($hwnd, 9) | Out-Null
Start-Sleep -Milliseconds 200
# 抢焦点：Alt 轻点解除前台锁 + AttachThreadInput 强行 SetForegroundWindow
[W32P]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
[W32P]::BringWindowToTop($hwnd) | Out-Null
$fg = [W32P]::GetForegroundWindow()
[W32P]::keybd_event(0x12, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40; [W32P]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
$tidFg = [W32P]::GetWindowThreadProcessId($fg, [IntPtr]::Zero)
$tidMe = [W32P]::GetCurrentThreadId()
[W32P]::AttachThreadInput($tidMe, $tidFg, $true) | Out-Null
[W32P]::SetForegroundWindow($hwnd) | Out-Null
[W32P]::AttachThreadInput($tidMe, $tidFg, $false) | Out-Null
Start-Sleep -Milliseconds 400
[W32P]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
Start-Sleep -Milliseconds 250
if ([W32P]::GetForegroundWindow() -ne $hwnd) { "WARN foreground is not target: " + [W32P]::GetForegroundWindow() }

$r = New-Object W32P+RECT
[W32P]::GetWindowRect($hwnd, [ref]$r) | Out-Null
$dpi = 1.5
$inset = 0  # 实测：窗口物理原点 + CSS*1.5 即可，页面自带的 4px 内缩已在 clientX 里
$W = $r.Right - $r.Left; $H = $r.Bottom - $r.Top
"rect=$($r.Left),$($r.Top) size=${W}x${H} iconic=$([W32P]::IsIconic($hwnd))"

function ToScreen([double]$cssX, [double]$cssY) {
  return @([int]($r.Left + $inset + ($cssX - 4) * $dpi), [int]($r.Top + $inset + ($cssY - 4) * $dpi))
}
function MoveTo([int]$tx, [int]$ty, [int]$steps = 14) {
  $p = [System.Windows.Forms.Cursor]::Position; $sx = $p.X; $sy = $p.Y
  for ($i = 1; $i -le $steps; $i++) {
    [W32P]::SetCursorPos([int]($sx + ($tx - $sx) * $i / $steps), [int]($sy + ($ty - $sy) * $i / $steps)) | Out-Null
    Start-Sleep -Milliseconds 12
  }
  [W32P]::SetCursorPos($tx, $ty) | Out-Null
  Start-Sleep -Milliseconds 160
}

if ($CX -ge 0 -and $CY -ge 0) {
  $pt = ToScreen $CX $CY
  MoveTo $pt[0] $pt[1]
  "target css=$CX,$CY screen=$($pt[0]),$($pt[1])"
  if ($Mode -eq "click") {
    [W32P]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 70
    [W32P]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
  } elseif ($Mode -eq "down") {
    [W32P]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
  } elseif ($Mode -eq "up") {
    [W32P]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
  } elseif ($Mode -eq "drag") {
    $pt2 = ToScreen $CX2 $CY2
    [W32P]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 90
    $steps = 24
    for ($i = 1; $i -le $steps; $i++) {
      [W32P]::SetCursorPos([int]($pt[0] + ($pt2[0] - $pt[0]) * $i / $steps), [int]($pt[1] + ($pt2[1] - $pt[1]) * $i / $steps)) | Out-Null
      Start-Sleep -Milliseconds 25
    }
    Start-Sleep -Milliseconds 120
    [W32P]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
  }
  Start-Sleep -Milliseconds 700
}

$r2 = New-Object W32P+RECT
[W32P]::GetWindowRect($hwnd, [ref]$r2) | Out-Null
$W2 = $r2.Right - $r2.Left; $H2 = $r2.Bottom - $r2.Top
"after rect=$($r2.Left),$($r2.Top) size=${W2}x${H2} dpos=$($r2.Left-$r.Left),$($r2.Top-$r.Top) dsize=$($W2-$W)x$($H2-$H) iconic=$([W32P]::IsIconic($hwnd))"

$bmp = New-Object System.Drawing.Bitmap $W2, $H2
$g = [System.Drawing.Graphics]::FromImage($bmp)
if ($Print) {
  $hdc = $g.GetHdc()
  [W32P]::PrintWindow($hwnd, $hdc, 2) | Out-Null
  $g.ReleaseHdc($hdc)
} else {
  $g.CopyFromScreen($r2.Left, $r2.Top, 0, 0, (New-Object System.Drawing.Size $W2, $H2))
}
$g.Dispose()
$out = "D:\DoubaoRepo2\new-chat-20\element-shell\evidence\$Name"
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
[W32P]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
"saved $out"
