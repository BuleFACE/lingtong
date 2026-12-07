param(
  [string]$Name = "shot.png",
  [int]$Delay = 0,
  [switch]$Print
)

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32Shot {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, IntPtr dwExtraInfo);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$proc = Get-Process LingTong -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$hwnd = $proc.MainWindowHandle
[W32Shot]::ShowWindow($hwnd, 9) | Out-Null
[W32Shot]::SetForegroundWindow($hwnd) | Out-Null
Start-Sleep -Milliseconds 500
if ($Delay -gt 0) { Start-Sleep -Milliseconds $Delay }

$r = New-Object W32Shot+RECT
[W32Shot]::GetWindowRect($hwnd, [ref]$r) | Out-Null
if ($Print) {
  $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  [W32Shot]::PrintWindow($hwnd, $hdc, 2) | Out-Null
  $g.ReleaseHdc($hdc); $g.Dispose()
  $out = Join-Path "D:\DoubaoRepo2\new-chat-20\element-shell\evidence" $Name
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  "saved(print) $out ($w x $h)"
} else {
  $pad = 0
  $x = $r.Left - $pad; $y = $r.Top - $pad
  $w = ($r.Right - $r.Left) + 2 * $pad; $h = ($r.Bottom - $r.Top) + 2 * $pad
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size $w, $h))
  $g.Dispose()
  $out = Join-Path "D:\DoubaoRepo2\new-chat-20\element-shell\evidence" $Name
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  "saved $out rect=$($r.Left),$($r.Top) size=${w}x${h}"
}
