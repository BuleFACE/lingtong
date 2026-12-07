<#
.SYNOPSIS
    在当前用户桌面创建（或删除）Element Shell 便携版快捷方式。

.DESCRIPTION
    - 仅写桌面 .lnk 文件；不写注册表、不创建服务、不加入开机自启。
    - 幂等：重复执行覆盖现有快捷方式。
    - 图标优先取 resources\app\assets\icon.ico；不存在则回退到 exe 自带图标。

.PARAMETER TargetDir
    便携版目录（含 LingTong.exe），默认 <项目根>\令通-便携版。

.PARAMETER Remove
    删除桌面快捷方式，不创建。

.EXAMPLE
    pwsh -NoProfile -File scripts\create-shortcut.ps1
    pwsh -NoProfile -File scripts\create-shortcut.ps1 -TargetDir D:\out\令通-便携版
    pwsh -NoProfile -File scripts\create-shortcut.ps1 -Remove
#>
param(
    [string]$TargetDir,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
if (-not $TargetDir) {
    $TargetDir = Join-Path $ProjectRoot '令通-便携版'
}
$TargetDir = [System.IO.Path]::GetFullPath($TargetDir)

$DesktopDir = [Environment]::GetFolderPath('Desktop')
$LnkPath = Join-Path $DesktopDir '令通.lnk'

# ---- 删除分支 ----
if ($Remove) {
    if (Test-Path -LiteralPath $LnkPath) {
        Remove-Item -LiteralPath $LnkPath -Force
        Write-Host "已删除快捷方式：$LnkPath"
    } else {
        Write-Host "快捷方式不存在，无需删除：$LnkPath"
    }
    exit 0
}

# ---- 前置检查：主程序存在 ----
$ExePath = Join-Path $TargetDir 'LingTong.exe'
if (-not (Test-Path -LiteralPath $ExePath)) {
    Write-Error @"
未找到主程序：$ExePath

请先执行打包：
  pwsh -NoProfile -File scripts\package-portable.ps1

或用 -TargetDir 指定已打包的便携目录。
"@
    exit 1
}

# ---- 图标：优先 app\assets\icon.ico，回退 exe ----
$IconIco = Join-Path $TargetDir 'resources\app\assets\icon.ico'
if (Test-Path -LiteralPath $IconIco) {
    $IconLocation = "$IconIco,0"
} else {
    $IconLocation = "$ExePath,0"
}

# ---- 创建快捷方式（WScript.Shell COM，纯用户态，不碰注册表）----
$shell = New-Object -ComObject WScript.Shell
try {
    $shortcut = $shell.CreateShortcut($LnkPath)
    $shortcut.TargetPath       = $ExePath
    $shortcut.WorkingDirectory = $TargetDir
    $shortcut.IconLocation     = $IconLocation
    $shortcut.Description      = '令通 · 智能协同平台（便携版）'
    $shortcut.WindowStyle      = 1
    $shortcut.Save()
} finally {
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell) | Out-Null
}

if (-not (Test-Path -LiteralPath $LnkPath)) {
    Write-Error "快捷方式保存失败：$LnkPath"
    exit 1
}

Write-Host "已创建快捷方式：$LnkPath"
Write-Host "  目标：$ExePath"
Write-Host "  工作目录：$TargetDir"
Write-Host "  图标：$IconLocation"
