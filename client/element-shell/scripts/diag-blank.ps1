param(
  [int]$CX = -1, [int]$CY = -1,
  [string]$Mode = 'click',     # click | none
  [string]$Tag = 'diag',
  [string]$OccludeFirst = '',  # 例如 'Doubao'：先让该进程的窗口盖住令通，再把令通提回来点击
  [string]$ProcName = 'LingTong',
  [string]$CmdDir = 'D:\DoubaoRepo2\new-chat-20\element-shell\令通-便携版\resources\app\evidence'
)
# 诊断"点某个按钮后窗口消失"：点击后多次采样 可见性 / z-order / 命中窗口 / 截图小样，不做最小化-还原。
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W32D {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, ref RECT r);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetDwordValue(IntPtr h, uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  public static string Title(IntPtr h) { var sb = new StringBuilder(128); GetWindowText(h, sb, 128); return sb.ToString(); }
}
"@
[W32D]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

$proc = Get-Process $ProcName -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$hwnd = $proc.MainWindowHandle
$ev = $CmdDir

function Snap([string]$label) {
  $r = New-Object W32D+RECT
  [W32D]::GetWindowRect($hwnd, [ref]$r) | Out-Null
  $ex = [W32D]::GetWindowLong($hwnd, -20)
  $cloaked = 0; [W32D]::DwmGetWindowAttribute($hwnd, 14, [ref]$cloaked, 4) | Out-Null
  # z-order：从顶到底枚举，记录 令通 与 前台窗口的名次
  $order = @(); $h = [W32D]::GetTopWindow([IntPtr]::Zero); $i = 0
  while ($h -ne [IntPtr]::Zero -and $i -lt 400) { $order += ,$h; $h = [W32D]::GetWindow($h, 2); $i++ }
  $idxSelf = [Array]::IndexOf($order, $hwnd)
  $fg = [W32D]::GetForegroundWindow(); $idxFg = [Array]::IndexOf($order, $fg)
  $top = if ($order.Count) { [W32D]::Title($order[0]) } else { '' }
  $pt = New-Object W32D+POINT; $pt.X = [int](($r.Left + $r.Right) / 2); $pt.Y = [int](($r.Top + $r.Bottom) / 2)
  $hit = [W32D]::WindowFromPoint($pt); $hitRoot = [W32D]::GetAncestor($hit, 2)
  $hitIsSelf = ($hitRoot -eq $hwnd)
  $cx = $r.Right - $r.Left; $cy = $r.Bottom - $r.Top
  $bmp = New-Object System.Drawing.Bitmap 240, 160
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($pt.X - 120, $pt.Y - 80, 0, 0, (New-Object System.Drawing.Size 240, 160))
  $g.Dispose()
  $bmp.Save("D:\DoubaoRepo2\new-chat-20\element-shell\evidence\$Tag-$label.png"); $bmp.Dispose()
  "[$label] rect=$($r.Left),$($r.Top) ${cx}x${cy} vis=$([W32D]::IsWindowVisible($hwnd)) iconic=$([W32D]::IsIconic($hwnd)) cloaked=$cloaked exStyle=0x$($ex.ToString('x')) zSelf=$idxSelf zFg=$idxFg top='$top' fg='$([W32D]::Title($fg))' hitSelf=$hitIsSelf"
}

# 抢前台（不最小化）
if ($OccludeFirst) {
  # 先让另一个窗口（默认豆包）盖住令通，模拟"用户切去别的窗口再切回来"
  $other = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -notmatch 'LingTong' -and $_.MainWindowTitle -ne '' -and $_.ProcessName -match $OccludeFirst } | Select-Object -First 1
  if ($other) {
    "occlude with: $($other.ProcessName) '$($other.MainWindowTitle)'"
    [W32D]::keybd_event(0x12, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40; [W32D]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
    [W32D]::AttachThreadInput([W32D]::GetCurrentThreadId(), [W32D]::GetWindowThreadProcessId([W32D]::GetForegroundWindow(), [IntPtr]::Zero), $true) | Out-Null
    [W32D]::SetForegroundWindow($other.MainWindowHandle) | Out-Null
    [W32D]::AttachThreadInput([W32D]::GetCurrentThreadId(), [W32D]::GetWindowThreadProcessId([W32D]::GetForegroundWindow(), [IntPtr]::Zero), $false) | Out-Null
    Start-Sleep -Milliseconds 1500
  }
}
[W32D]::keybd_event(0x12, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40; [W32D]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
$fg = [W32D]::GetForegroundWindow()
[W32D]::AttachThreadInput([W32D]::GetCurrentThreadId(), [W32D]::GetWindowThreadProcessId($fg, [IntPtr]::Zero), $true) | Out-Null
[W32D]::SetForegroundWindow($hwnd) | Out-Null
[W32D]::AttachThreadInput([W32D]::GetCurrentThreadId(), [W32D]::GetWindowThreadProcessId($fg, [IntPtr]::Zero), $false) | Out-Null
Start-Sleep -Milliseconds 500
[W32D]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
Start-Sleep -Milliseconds 200
Snap '0-before'

if ($CX -ge 0 -and $CY -ge 0) {
  $r = New-Object W32D+RECT; [W32D]::GetWindowRect($hwnd, [ref]$r) | Out-Null
  $tx = [int]($r.Left + ($CX - 4) * 1.5); $ty = [int]($r.Top + ($CY - 4) * 1.5)
  $p = [System.Windows.Forms.Cursor]::Position
  for ($i = 1; $i -le 14; $i++) { [W32D]::SetCursorPos([int]($p.X + ($tx - $p.X) * $i / 14), [int]($p.Y + ($ty - $p.Y) * $i / 14)) | Out-Null; Start-Sleep -Milliseconds 12 }
  [W32D]::SetCursorPos($tx, $ty) | Out-Null; Start-Sleep -Milliseconds 150
  if ($Mode -eq 'click') {
    [W32D]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 60
    [W32D]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
    "clicked css=$CX,$CY"
  }
  Start-Sleep -Milliseconds 250; Snap '1-250ms'
  Start-Sleep -Milliseconds 450; Snap '2-700ms'
  Start-Sleep -Milliseconds 800; Snap '3-1500ms'
}
[W32D]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null

if (-not (Test-Path $ev)) { "no cmd dir, skip renderer query"; return }
# 让渲染进程自报状态
[System.IO.File]::WriteAllText("$ev\cmd.txt", "// diag $(Get-Date -Format HHmmssfff)
const html = document.documentElement; const cs = getComputedStyle(html);
const menu = document.querySelector('[role=menu]');
return JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus(), filter: cs.filter, opacity: cs.opacity, menu: !!menu, bodyBg: getComputedStyle(document.body).backgroundColor, htmlOpacity: cs.opacity, inline: html.getAttribute('style') });
", (New-Object System.Text.UTF8Encoding($false)))
Remove-Item "$ev\cmd.out" -Force -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 24; $i++) { Start-Sleep -Milliseconds 250; if (Test-Path "$ev\cmd.out") { break } }
"renderer: " + (Get-Content -LiteralPath "$ev\cmd.out" -Raw)

