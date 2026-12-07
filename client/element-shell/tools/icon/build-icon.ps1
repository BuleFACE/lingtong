param(
  [string]$Source = "assets\src-180.30b915f.png",
  [string]$Out    = "assets\icon.ico"
)
# 由 PNG 源生成多尺寸 PNG 压缩的 .ico（Vista+ 支持 PNG-in-ICO），无需第三方库。
try { Add-Type -AssemblyName System.Drawing -ErrorAction Stop } catch { Add-Type -AssemblyName System.Drawing.Common -ErrorAction Stop }

$root = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSCommandPath))
$srcPath = if ([System.IO.Path]::IsPathRooted($Source)) { $Source } else { Join-Path $root $Source }
$outPath = if ([System.IO.Path]::IsPathRooted($Out))    { $Out }    else { Join-Path $root $Out }

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$src = [System.Drawing.Image]::FromFile($srcPath)
$pngs = @()
foreach ($s in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode  = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode    = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.SmoothingMode      = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($src, 0, 0, $s, $s)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngs += ,@{ Size = $s; Data = $ms.ToArray() }
  $ms.Dispose(); $bmp.Dispose()
}
$src.Dispose()

$fs = [System.IO.File]::Create($outPath)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([UInt16]0)             # reserved
$bw.Write([UInt16]1)             # type = icon
$bw.Write([UInt16]$pngs.Count)
$offset = 6 + 16 * $pngs.Count
foreach ($p in $pngs) {
  $dim = if ($p.Size -ge 256) { 0 } else { $p.Size }
  $bw.Write([Byte]$dim); $bw.Write([Byte]$dim)
  $bw.Write([Byte]0); $bw.Write([Byte]0)      # colorCount, reserved
  $bw.Write([UInt16]1); $bw.Write([UInt16]32) # planes, bitCount
  $bw.Write([UInt32]$p.Data.Length)
  $bw.Write([UInt32]$offset)
  $offset += $p.Data.Length
}
foreach ($p in $pngs) { $bw.Write($p.Data) }
$bw.Flush(); $bw.Dispose(); $fs.Dispose()

Write-Output "ICO -> $outPath  ($((Get-Item $outPath).Length) bytes, sizes: $($sizes -join ','))"
