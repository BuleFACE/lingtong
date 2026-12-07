<#
.SYNOPSIS
    把 element-shell 源码仓库打包成免安装便携目录 令通-便携版。

.DESCRIPTION
    布局（固定，见 CONTRACT.md 第 8 节）：
      令通-便携版\
        LingTong.exe          <- node_modules\electron\dist\electron.exe 复制并改名
        *.dll *.pak *.bin *.dat *.json locales\ resources\   <- 其余 Electron 运行时
        resources\app\
          package.json            <- 精简版（去 devDependencies / electron 相关 scripts）
          src\                    <- 整个 src 目录
          assets\                 <- 图标等静态资源（含 icon.ico、element-config.json）
          resources\native\       <- 原生资源（matrix-seshat .node / 包装层 / LICENSE）
        portable.marker           <- 空文件，主进程据此把 userData 指到 data\
        data\.keep                <- 运行时数据目录（预先建好空目录）
        使用说明.txt

    幂等：重复执行覆盖同名内容；-Clean 先删目标目录再打包。
    不复制 node_modules，不复制 dist\resources\default_app.asar（Electron 示例应用残留）。

.PARAMETER Clean
    打包前先删除目标目录。

.PARAMETER Target
    目标目录，默认 <项目根>\令通-便携版。

.EXAMPLE
    pwsh -NoProfile -File scripts\package-portable.ps1
    pwsh -NoProfile -File scripts\package-portable.ps1 -Clean -Target D:\out\令通-便携版
#>
param(
    [switch]$Clean,
    [string]$Target
)

$ErrorActionPreference = 'Stop'

# ---- 定位项目根（scripts\ 的上一级）----
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$DistDir      = Join-Path $ProjectRoot 'node_modules\electron\dist'
$SrcDir       = Join-Path $ProjectRoot 'src'
$AssetsDir    = Join-Path $ProjectRoot 'assets'
$PackageJson = Join-Path $ProjectRoot 'package.json'

if (-not $Target) {
    $Target = Join-Path $ProjectRoot '令通-便携版'
}
$Target = [System.IO.Path]::GetFullPath($Target)

# ---- 前置检查 1：Electron 运行时是否就位 ----
$ElectronExe = Join-Path $DistDir 'electron.exe'
if (-not (Test-Path -LiteralPath $ElectronExe)) {
    Write-Error @"
未找到 Electron 运行时：$ElectronExe

补装步骤（在项目根目录执行，国内镜像）：
  `$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
  node node_modules\electron\install.js

若 node_modules\electron 目录本身缺失，先执行：
  npm install
"@
    exit 1
}

# ---- 前置检查 2：目标盘剩余空间（< 1.5GB 中止，避免写满系统盘）----
$driveRoot = [System.IO.Path]::GetPathRoot($Target)
$driveName = $driveRoot.TrimEnd('\').TrimEnd(':')
$drive = Get-PSDrive -Name $driveName -ErrorAction Stop
$freeGB = [Math]::Round($drive.Free / 1GB, 2)
$minFreeGB = 1.5
if ($freeGB -lt $minFreeGB) {
    Write-Error "目标盘 $driveRoot 剩余空间 ${freeGB}GB，低于安全阈值 ${minFreeGB}GB，中止打包。请清理磁盘后重试。"
    exit 1
}
Write-Host "[检查] 目标盘 $driveRoot 剩余 ${freeGB}GB（阈值 ${minFreeGB}GB）"

# ---- 前置检查 3：源码 package.json 可读 ----
if (-not (Test-Path -LiteralPath $PackageJson)) {
    Write-Error "未找到源码 package.json：$PackageJson"
    exit 1
}

# ---- 清理旧产物 ----
if ($Clean -and (Test-Path -LiteralPath $Target)) {
    Write-Host "[清理] 删除旧目标目录：$Target"
    Remove-Item -LiteralPath $Target -Recurse -Force
}

# ---- robocopy 封装：退出码 < 8 视为成功，>= 8 失败 ----
function Invoke-Robocopy {
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination,
        [string[]]$RobocopyArgs
    )
    $null = & robocopy $Source $Destination @RobocopyArgs
    if ($LASTEXITCODE -ge 8) {
        Write-Error "robocopy 失败（退出码 $LASTEXITCODE）：$Source -> $Destination"
        exit 1
    }
}

New-Item -ItemType Directory -Force -Path $Target | Out-Null

# 版本/产品名：图标写入步骤要用，先取出来
$pkgMeta = Get-Content -LiteralPath $PackageJson -Raw | ConvertFrom-Json
$sourceVersion = if ($pkgMeta.version) { $pkgMeta.version } else { '0.1.0' }
$ProductName = if ($pkgMeta.productName) { $pkgMeta.productName } else { '令通' }

# ---- 1. 复制 Electron 运行时 ----
# 排除：electron.exe（稍后改名 LingTong.exe）、default_app.asar（示例应用）、app 目录（我们自建）
Write-Host "[打包] 复制 Electron 运行时 -> $Target"
Invoke-Robocopy -Source $DistDir -Destination $Target -RobocopyArgs @(
    '/E',
    '/XF', 'electron.exe', 'default_app.asar', 'debug.log', '*.log',
    '/XD', 'app',
    '/NFL', '/NDL', '/NJH', '/NJS', '/NP'
)

# electron.exe 复制并改名
$TargetExe = Join-Path $Target 'LingTong.exe'
Copy-Item -LiteralPath $ElectronExe -Destination $TargetExe -Force
Write-Host "[打包] 主程序：LingTong.exe"

# ---- 1.5 写入图标与版本信息（rcedit）----
# 不写这一步，exe 会一直带着 Electron 的默认图标，任务栏和文件管理器里都露馅。
$rcedit = Join-Path $ProjectRoot 'node_modules\rcedit\bin\rcedit-x64.exe'
$iconIco = Join-Path $AssetsDir 'icon.ico'
if ((Test-Path -LiteralPath $rcedit) -and (Test-Path -LiteralPath $iconIco)) {
    & $rcedit $TargetExe `
        --set-icon $iconIco `
        --set-file-version $sourceVersion `
        --set-product-version $sourceVersion `
        --set-version-string 'ProductName' $ProductName `
        --set-version-string 'FileDescription' '令通 · 智能协同平台' `
        --set-version-string 'CompanyName' 'DSH' `
        --set-version-string 'OriginalFilename' 'LingTong.exe' | Out-Null
    Write-Host "[打包] 已写入图标与版本信息（$sourceVersion）"
} else {
    Write-Warning "缺少 rcedit 或 assets\icon.ico，exe 图标未替换。安装：npm install --no-save rcedit"
}

# ---- 2. 生成精简 resources\app ----
$AppDir = Join-Path $Target 'resources\app'
New-Item -ItemType Directory -Force -Path $AppDir | Out-Null

# 读源码 package.json，剔除 devDependencies 与 electron 相关 scripts
$sourcePkg = Get-Content -LiteralPath $PackageJson -Raw | ConvertFrom-Json

$trimmed = [ordered]@{
    name        = $sourcePkg.name
    productName = $sourcePkg.productName
    version     = $sourcePkg.version
    main        = $sourcePkg.main
    description = $sourcePkg.description
    private     = $true
    author      = $sourcePkg.author
    license     = $sourcePkg.license
}

# scripts：开发态脚本不进便携包——剔除含 electron 启动命令、引用 scripts\ 或 tools\ 的条目
if ($sourcePkg.scripts) {
    $keptScripts = [ordered]@{}
    foreach ($prop in $sourcePkg.scripts.PSObject.Properties) {
        if ($prop.Value -notmatch 'electron' -and
            $prop.Value -notmatch 'scripts[\\/]' -and
            $prop.Value -notmatch 'tools[\\/]') {
            $keptScripts[$prop.Name] = $prop.Value
        }
    }
    if ($keptScripts.Count -gt 0) {
        $trimmed.scripts = $keptScripts
    }
}

$trimmedJson = $trimmed | ConvertTo-Json -Depth 10
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $AppDir 'package.json'), $trimmedJson, $utf8NoBom)

# src 整目录复制
if (Test-Path -LiteralPath $SrcDir) {
    Invoke-Robocopy -Source $SrcDir -Destination (Join-Path $AppDir 'src') -RobocopyArgs @(
        '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'
    )
} else {
    Write-Warning "源码目录不存在：$SrcDir（集成阶段补齐后重新打包）"
}

# assets 整目录复制（含 icon.ico，主进程用于任务栏/窗口图标；element-config.json 为 config.json 回落副本）
if (Test-Path -LiteralPath $AssetsDir) {
    Invoke-Robocopy -Source $AssetsDir -Destination (Join-Path $AppDir 'assets') -RobocopyArgs @(
        '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'
    )
} else {
    Write-Warning "资源目录不存在：$AssetsDir"
}

# ---- 2.5 原生资源（matrix-seshat）随包 ----
# seshat-service.resolveNativeDir() 优先按 appPath/resources/native/seshat 定位，
# 这里必须保持 resources/app/resources/native 的相对位置，否则 native 加载失败、索引自动降级。
$NativeSrc = Join-Path $ProjectRoot 'resources\native'
$NativeDst = Join-Path $AppDir 'resources\native'
if (Test-Path -LiteralPath $NativeSrc) {
    Invoke-Robocopy -Source $NativeSrc -Destination $NativeDst -RobocopyArgs @(
        '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'
    )
    Write-Host "[打包] 原生资源 -> $NativeDst"
} else {
    Write-Warning "原生资源目录不存在：$NativeSrc（打包后加密消息索引不可用，自动降级为纯 Web 搜索）"
}

# 校验 seshat 关键文件：缺失只告警、不中断打包（缺失时 supportsEventIndexing=false）
$seshatDir = Join-Path $NativeDst 'seshat'
foreach ($seshatFile in @('index.node', 'index.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $seshatDir $seshatFile))) {
        Write-Warning "seshat 关键文件缺失：$seshatDir\$seshatFile（打包后加密索引不可用）"
    }
}

# 校验本地 config 回落副本已随包
$configFallback = Join-Path $AppDir 'assets\element-config.json'
if (-not (Test-Path -LiteralPath $configFallback)) {
    Write-Warning "缺少 assets\element-config.json：config.json 拉取失败时无本地回落副本"
}

# ---- 3. portable.marker（主进程据此把 userData 指到目录内 data\）----
$markerPath = Join-Path $Target 'portable.marker'
New-Item -ItemType File -Force -Path $markerPath | Out-Null

# ---- 4. data\ 运行时数据目录（预建空目录 + .keep）----
$dataDir = Join-Path $Target 'data'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
New-Item -ItemType File -Force -Path (Join-Path $dataDir '.keep') | Out-Null

# ---- 5. 使用说明.txt（简要启动/升级说明，README 为完整文档）----
$readmeText = @'
令通 便携版
====================

启动：双击 LingTong.exe。
数据目录：本目录下 data\（不写 AppData，整目录拷贝到其他机器可直接使用）。

连接地址（默认）：
  Element Web  : http://192.168.11.37:30180
  Matrix 服务器: http://192.168.11.37:30180

换地址：启动前设置环境变量 ELEMENT_SHELL_URL 指向新的 Element Web 地址；
详见包外 README.md 与 docs\UPGRADE.md。

升级：替换 resources\app 目录即可，保留 data\ 中的登录与配置。
'@
[System.IO.File]::WriteAllText((Join-Path $Target '使用说明.txt'), $readmeText, $utf8NoBom)

# ---- 汇总 ----
$sizeBytes = (Get-ChildItem -LiteralPath $Target -Recurse -File | Measure-Object Length -Sum).Sum
$sizeMB = [Math]::Round($sizeBytes / 1MB, 1)

Write-Host ''
Write-Host '==== 打包完成 ===='
Write-Host "产物目录 : $Target"
Write-Host "总大小   : ${sizeMB} MB"
Write-Host "主程序   : $TargetExe"
Write-Host ''
Write-Host '下一步：'
Write-Host '  1. 建桌面快捷方式：pwsh -NoProfile -File scripts\create-shortcut.ps1'
Write-Host '  2. 或直接双击 LingTong.exe 启动。'

