param([string]$Base = 'theme-light')
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Bitmap]::FromFile((Resolve-Path "evidence\$Base.png"))
[int]$w = $src.Width
[int]$h = $src.Height
$crop = New-Object System.Drawing.Bitmap 300, 90
$g = [System.Drawing.Graphics]::FromImage($crop)
$dst = New-Object System.Drawing.Rectangle 0, 0, 300, 90
$sct = New-Object System.Drawing.Rectangle ($w - 300), 24, 300, 90
$g.DrawImage($src, $dst, $sct, [System.Drawing.GraphicsUnit]::Pixel)
$crop.Save((Join-Path 'evidence' "$Base-cap.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $crop.Dispose(); $src.Dispose()
Write-Output "cropped $Base ${w}x${h}"
