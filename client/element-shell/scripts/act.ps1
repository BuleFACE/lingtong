param(
  [string]$Tag = "act",
  [double]$CX = -1, [double]$CY = -1,
  [string]$Mode = "click",
  [double]$CX2 = -1, [double]$CY2 = -1,
  [int]$Steps = 24,
  [int]$StepMs = 20,
  [int]$Shot = 1
)
# 真实鼠标动作 + 整窗截图（不做最小化/还原，避免 probe.ps1 那种 restore 改变窗口尺寸）。
# 坐标一律用「页面 CSS px」（与 getBoundingClientRect 一致）。
# 屏幕物理坐标 = 窗口物理原点 + (CSS - 4) * 1.5（页面 body 内缩 4 CSS px，缩放 150%）。
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32A {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
[W32A]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

$proc = Get-Process LingTong -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$hwnd = $proc.MainWindowHandle
$fg = [W32A]::GetForegroundWindow()
[W32A]::keybd_event(0x12, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 30; [W32A]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
$tidFg = [W32A]::GetWindowThreadProcessId($fg, [IntPtr]::Zero)
$tidMe = [W32A]::GetCurrentThreadId()
[W32A]::AttachThreadInput($tidMe, $tidFg, $true) | Out-Null
[W32A]::BringWindowToTop($hwnd) | Out-Null
[W32A]::SetForegroundWindow($hwnd) | Out-Null
[W32A]::AttachThreadInput($tidMe, $tidFg, $false) | Out-Null
Start-Sleep -Milliseconds 350

$r = New-Object W32A+RECT
[W32A]::GetWindowRect($hwnd, [ref]$r) | Out-Null
$dpi = 1.5
function ToScreen([double]$cssX, [double]$cssY) {
  return @([int]($r.Left + ($cssX - 4) * $dpi), [int]($r.Top + ($cssY - 4) * $dpi))
}
function Shot([string]$suffix) {
  $rr = New-Object W32A+RECT
  [W32A]::GetWindowRect($hwnd, [ref]$rr) | Out-Null
  $W = $rr.Right - $rr.Left; $H = $rr.Bottom - $rr.Top
  $bmp = New-Object System.Drawing.Bitmap $W, $H
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($rr.Left, $rr.Top, 0, 0, (New-Object System.Drawing.Size $W, $H))
  $g.Dispose()
  $out = "D:\DoubaoRepo2\new-chat-20\element-shell\evidence\$Tag-$suffix.png"
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  return $out
}

"rect=$($r.Left),$($r.Top) $($r.Right - $r.Left)x$($r.Bottom - $r.Top) fg=$([W32A]::GetForegroundWindow() -eq $hwnd)"

if ($CX -ge 0 -and $CY -ge 0) {
  $a = ToScreen $CX $CY
  [W32A]::SetCursorPos($a[0], $a[1]) | Out-Null
  Start-Sleep -Milliseconds 200
  "point css=$CX,$CY screen=$($a[0]),$($a[1])"
  if ($Mode -eq "click") {
    [W32A]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 60
    [W32A]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
  } elseif ($Mode -eq "drag") {
    $b = ToScreen $CX2 $CY2
    [W32A]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 100
    for ($i = 1; $i -le $Steps; $i++) {
      [W32A]::SetCursorPos([int]($a[0] + ($b[0] - $a[0]) * $i / $Steps), [int]($a[1] + ($b[1] - $a[1]) * $i / $Steps)) | Out-Null
      Start-Sleep -Milliseconds $StepMs
    }
    Start-Sleep -Milliseconds 150
    [W32A]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
    "drag end screen=$($b[0]),$($b[1])"
  }
  Start-Sleep -Milliseconds 500
}

if ($Shot -ge 1) { Shot "1" | Out-Null }
if ($Shot -ge 2) { Start-Sleep -Milliseconds 500; Shot "2" | Out-Null }

$r2 = New-Object W32A+RECT
[W32A]::GetWindowRect($hwnd, [ref]$r2) | Out-Null
"after rect=$($r2.Left),$($r2.Top) $($r2.Right - $r2.Left)x$($r2.Bottom - $r2.Top) dpos=$($r2.Left - $r.Left),$($r2.Top - $r.Top) dsize=$(($r2.Right - $r2.Left) - ($r.Right - $r.Left))x$(($r2.Bottom - $r2.Top) - ($r.Bottom - $r.Top))"
"saved evidence\$Tag-1.png"
