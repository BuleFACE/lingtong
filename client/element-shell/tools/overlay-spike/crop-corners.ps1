param(
  [Parameter(Mandatory=$true)][string]$Raw,
  [Parameter(Mandatory=$true)][string]$Prefix,
  [Parameter(Mandatory=$true)][int]$X,
  [Parameter(Mandatory=$true)][int]$Y,
  [Parameter(Mandatory=$true)][int]$W,
  [Parameter(Mandatory=$true)][int]$H,
  [string]$OutDir = "",
  [int]$Zoom = 2
)
# Crop the four window corners from a full-screen shot and zoom them for review.
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
if (-not $OutDir) { $OutDir = Split-Path -Parent $Raw }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }

$src = [System.Drawing.Image]::FromFile($Raw)
$cw = 220; $ch = 130
$corners = @(
  @{ name='tl'; rx=$X; ry=$Y },
  @{ name='tr'; rx=$X+$W-$cw; ry=$Y },
  @{ name='bl'; rx=$X; ry=$Y+$H-$ch },
  @{ name='br'; rx=$X+$W-$cw; ry=$Y+$H-$ch }
)
foreach ($c in $corners) {
  $rect = New-Object System.Drawing.Rectangle($c.rx, $c.ry, $cw, $ch)
  $bmp = New-Object System.Drawing.Bitmap(($cw*$Zoom), ($ch*$Zoom))
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $dest = New-Object System.Drawing.Rectangle(0,0,($cw*$Zoom),($ch*$Zoom))
  $g.DrawImage($src, $dest, $rect, [System.Drawing.GraphicsUnit]::Pixel)
  $out = Join-Path $OutDir ("{0}-{1}.png" -f $Prefix, $c.name)
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  Write-Output "SAVED $out"
}
$src.Dispose()
