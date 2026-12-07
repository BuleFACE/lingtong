param([string]$Tag = 'el')
# 窗口处于透明态时，逐个去掉壳体加的合成相关样式/元素，每次改完采样左上角（蓝色头像 Z 是否回来），
# 用来定位是哪一项让整窗被画成透明。
$env:Path += ';C:\Windows\System32;C:\Windows'
$out = 'D:\DoubaoRepo2\new-chat-20\element-shell\evidence'
$ev = 'D:\DoubaoRepo2\new-chat-20\element-shell\令通-便携版\resources\app\evidence'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W32EL { [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, ref RECT r);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); }
"@
[W32EL]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
$hwnd = (Get-Process LingTong | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
$r = New-Object W32EL+RECT; [W32EL]::GetWindowRect($hwnd, [ref]$r) | Out-Null
$script:n = 0
function Shot {
  $script:n++
  $b = New-Object System.Drawing.Bitmap 300, 123
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.CopyFromScreen($r.Left + 6, $r.Top + 6, 0, 0, (New-Object System.Drawing.Size 300, 123))
  $g.Dispose(); $b.Save("$out\$Tag-$($script:n).png"); $b.Dispose()
}
function Cmd([string]$label, [string]$js) {
  [System.IO.File]::WriteAllText("$ev\cmd.txt", "// $label $(Get-Date -Format HHmmssfff)`n$js", (New-Object System.Text.UTF8Encoding($false)))
  Remove-Item "$ev\cmd.out" -Force -ErrorAction SilentlyContinue
  $t0 = Get-Date
  for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 250; if (Test-Path "$ev\cmd.out") { break } }
  $ms = [int]((Get-Date) - $t0).TotalMilliseconds
  "$label (${ms}ms) -> " + (Get-Content -LiteralPath "$ev\cmd.out" -Raw -ErrorAction SilentlyContinue)
}
# 先把窗口提到最前（不改焦点也行，置顶即可看到它）
[W32EL]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
Start-Sleep -Milliseconds 500
Shot
Cmd '0-state' "return JSON.stringify({ vis: document.visibilityState, bodyRect: document.body.getBoundingClientRect().width + 'x' + document.body.getBoundingClientRect().height, frame: !!document.getElementById('lt-frame'), caption: !!document.getElementById('lt-caption') });"
Cmd '1-drop-frame' "const f = document.getElementById('lt-frame'); if (f) f.remove(); document.body.style.transform = 'translateZ(0px)'; return 'frame removed';"
Start-Sleep -Milliseconds 500; Shot
Cmd '2-drop-clip' "document.body.style.setProperty('clip-path', 'none', 'important'); return 'clip dropped';"
Start-Sleep -Milliseconds 500; Shot
Cmd '3-drop-contain' "document.body.style.setProperty('contain', 'none', 'important'); document.body.style.position = 'static'; return 'contain dropped';"
Start-Sleep -Milliseconds 500; Shot
Cmd '4-drop-shadow' "document.documentElement.style.setProperty('--lt-shadow', 'none'); return 'shadow dropped';"
Start-Sleep -Milliseconds 500; Shot
Cmd '5-nudge' "document.body.style.opacity = '0.99'; setTimeout(() => { document.body.style.opacity = ''; }, 100); return 'nudged';"
Start-Sleep -Milliseconds 600; Shot
[W32EL]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null
"shots 1..6 = 初始 / 去掉#lt-frame / 去掉clip-path / 去掉contain / 去掉阴影 / 抖动opacity"
