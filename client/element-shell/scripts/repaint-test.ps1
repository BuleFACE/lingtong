param([string]$Tag = 'rt', [string]$Occlude = 'Notepad')
# 复现"遮挡→提回→点击→透明"，并依次尝试 RedrawWindow / 1px 移动 是否能恢复；每步在窗口左上角区域截图。
$env:Path += ';C:\Windows\System32;C:\Windows'
$out = 'D:\DoubaoRepo2\new-chat-20\element-shell\evidence'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W32RT { [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, ref RECT r);
 [DllImport("user32.dll")] public static extern bool RedrawWindow(IntPtr h, IntPtr r, IntPtr rg, uint f);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); }
"@
[W32RT]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
& 'D:\DoubaoRepo2\new-chat-20\element-shell\scripts\diag-blank.ps1' -CX 375 -CY 102 -Tag $Tag -OccludeFirst $Occlude | Out-Null
$hwnd = (Get-Process LingTong | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
$r = New-Object W32RT+RECT; [W32RT]::GetWindowRect($hwnd, [ref]$r) | Out-Null
$script:n = 0
function Shot {
  $script:n++
  $b = New-Object System.Drawing.Bitmap 260, 123
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.CopyFromScreen($r.Left + 20, $r.Top + 20, 0, 0, (New-Object System.Drawing.Size 260, 123))
  $g.Dispose()
  $b.Save("$out\$Tag-s$($script:n).png"); $b.Dispose()
}
Shot
[W32RT]::RedrawWindow($hwnd, [IntPtr]::Zero, [IntPtr]::Zero, 0x0001 -bor 0x0100 -bor 0x0080 -bor 0x0004) | Out-Null
Start-Sleep -Milliseconds 600; Shot
[W32RT]::SetWindowPos($hwnd, [IntPtr]::Zero, $r.Left + 1, $r.Top, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
Start-Sleep -Milliseconds 600; Shot
[W32RT]::SetWindowPos($hwnd, [IntPtr]::Zero, $r.Left, $r.Top, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
[W32RT]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
"shots: $out\$Tag-s1..3.png (1=点击后 2=RedrawWindow后 3=移动1px后)"
