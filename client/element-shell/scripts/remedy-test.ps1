param([string]$Tag = 'rm')
# 窗口当前处于"透明"状态时，依次尝试三种外部手段看哪种能恢复：FRAMECHANGED / 1px 移动 / hide+show
$env:Path += ';C:\Windows\System32;C:\Windows'
$out = 'D:\DoubaoRepo2\new-chat-20\element-shell\evidence'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W32RM { [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, ref RECT r);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
 [DllImport("user32.dll")] public static extern IntPtr SetActiveWindow(IntPtr h); }
"@
[W32RM]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
$hwnd = (Get-Process LingTong | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
$r = New-Object W32RM+RECT; [W32RM]::GetWindowRect($hwnd, [ref]$r) | Out-Null
$script:n = 0
function Shot([string]$label) {
  $script:n++
  $b = New-Object System.Drawing.Bitmap 300, 123
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.CopyFromScreen($r.Left + 20, $r.Top + 300, 0, 0, (New-Object System.Drawing.Size 300, 123))
  $g.Dispose(); $b.Save("$out\$Tag-$label.png"); $b.Dispose()
}
Shot 'a-blank'
[W32RM]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0020 -bor 0x0040) | Out-Null
Start-Sleep -Milliseconds 700; Shot 'b-frame'
[W32RM]::SetWindowPos($hwnd, [IntPtr]::Zero, $r.Left + 1, $r.Top + 1, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
Start-Sleep -Milliseconds 700; Shot 'c-move'
[W32RM]::SetWindowPos($hwnd, [IntPtr]::Zero, $r.Left, $r.Top, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
[W32RM]::ShowWindow($hwnd, 0) | Out-Null; Start-Sleep -Milliseconds 400
[W32RM]::ShowWindow($hwnd, 5) | Out-Null; [W32RM]::SetActiveWindow($hwnd) | Out-Null
Start-Sleep -Milliseconds 900; Shot 'd-show'
"a=透明态  b=FRAMECHANGED后  c=移动1px后  d=hide+show后"
