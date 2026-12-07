param(
  [string]$Action = "click",
  [int]$X = 0, [int]$Y = 0,
  [int]$X2 = 0, [int]$Y2 = 0,
  [int]$Steps = 20
)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32In {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
}
"@
Add-Type -AssemblyName System.Windows.Forms

function MoveTo([int]$tx, [int]$ty, [int]$steps = 12) {
  $p = [System.Windows.Forms.Cursor]::Position
  $sx = $p.X; $sy = $p.Y
  for ($i = 1; $i -le $steps; $i++) {
    $nx = [int]($sx + ($tx - $sx) * $i / $steps)
    $ny = [int]($sy + ($ty - $sy) * $i / $steps)
    [W32In]::SetCursorPos($nx, $ny) | Out-Null
    Start-Sleep -Milliseconds 12
  }
  [W32In]::SetCursorPos($tx, $ty) | Out-Null
  Start-Sleep -Milliseconds 120
}

switch ($Action) {
  "move" { MoveTo $X $Y; "moved $X,$Y" }
  "click" {
    MoveTo $X $Y
    [W32In]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [W32In]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
    "clicked $X,$Y"
  }
  "drag" {
    MoveTo $X $Y
    [W32In]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 80
    for ($i = 1; $i -le $Steps; $i++) {
      $nx = [int]($X + ($X2 - $X) * $i / $Steps)
      $ny = [int]($Y + ($Y2 - $Y) * $i / $Steps)
      [W32In]::SetCursorPos($nx, $ny) | Out-Null
      Start-Sleep -Milliseconds 25
    }
    Start-Sleep -Milliseconds 120
    [W32In]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
    "dragged $X,$Y -> $X2,$Y2"
  }
}
