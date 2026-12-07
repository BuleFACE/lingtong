<#
.SYNOPSIS
    把日常在用的便携客户端换成新构建的「桌面能力」版本：备份 → 优雅退出 → 保留 data 替换 app → 启动 → 验证。

.DESCRIPTION
    设计要点：
      - data 目录（登录态、下载缓存、索引库、secure/）永远不覆盖、不删除；只替换 exe 与 resources/。
      - 替换前整包备份到 <BackupRoot>\<时间戳>-换版前-令通\，备份内含 data + app + exe，可整体回滚。
      - 退出先走「优雅」：对主进程调 CloseMainWindow；5 秒内未退出再 taskkill /F（LevelDB 有 WAL，强杀后能恢复，
        但优先优雅）。
      - 验证阶段用 LT_CDP 开放本地调试端口（仅 127.0.0.1），CDP 只读页面状态与截图，不移动鼠标、不抢焦点。

.PARAMETER Source
    新版本目录（打包产物，如 令通-便携版-桌面能力）。

.PARAMETER Target
    日常客户端目录，默认 <项目根>\令通-便携版。

.PARAMETER BackupRoot
    备份根目录，默认 D:\DoubaoRepo2\new-chat-20\backups。

.PARAMETER Rollback
    回滚模式：需要 -Backup <备份目录>，把 app/exe 拷回 Target（data 不动）。

.PARAMETER CdpPort
    验证用调试端口，默认 9360。

.EXAMPLE
    pwsh -NoProfile -File scripts\deploy\swap-daily-client.ps1 -Source .\令通-便携版-桌面能力
    pwsh -NoProfile -File scripts\deploy\swap-daily-client.ps1 -Rollback -Backup D:\...\backups\20261206-0600-换版前-令通
#>
param(
    [string]$Source,
    [string]$Target,
    [string]$BackupRoot = 'D:\DoubaoRepo2\new-chat-20\backups',
    [switch]$Rollback,
    [string]$Backup,
    [int]$CdpPort = 9360
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $Target) { $Target = Join-Path $ProjectRoot '令通-便携版' }
$Target = [System.IO.Path]::GetFullPath($Target)
$LogDir = Join-Path $Target 'data'
$LogFile = Join-Path $BackupRoot 'swap.log'

function Log([string]$msg) {
    $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Write-Host $line
    $dir = Split-Path -Parent $LogFile
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    Add-Content -LiteralPath $LogFile -Value $line -Encoding utf8
}

function Get-ClientProcesses {
    Get-Process -Name 'LingTong' -ErrorAction SilentlyContinue
}

function Stop-Client {
    $procs = Get-ClientProcesses
    if (-not $procs) { Log 'client not running'; return }
    $main = $procs | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if (-not $main) { $main = $procs | Sort-Object StartTime | Select-Object -First 1 }
    Log ("graceful close -> pid " + $main.Id)
    try { $null = $main.CloseMainWindow() } catch { Log ("CloseMainWindow failed: " + $_.Exception.Message) }
    for ($i = 0; $i -lt 10; $i++) {
        Start-Sleep -Milliseconds 500
        if (-not (Get-ClientProcesses)) { Log 'client exited gracefully'; return }
    }
    Log 'still alive after 5s -> taskkill /F'
    & taskkill.exe /F /IM LingTong.exe 2>&1 | ForEach-Object { Log ("taskkill: " + $_) }
    Start-Sleep -Seconds 2
    if (Get-ClientProcesses) { throw 'client still running, abort' }
}

function Invoke-Robocopy([string]$src, [string]$dst, [string[]]$extra) {
    $args = @($src, $dst) + $extra + @('/R:1', '/W:1', '/NFL', '/NDL', '/NP', '/NJH', '/NJS')
    & robocopy.exe @args | Out-Null
    $code = $LASTEXITCODE
    if ($code -ge 8) { throw ("robocopy failed ($code): $src -> $dst") }
    return $code
}

if ($Rollback) {
    if (-not $Backup) { throw '-Rollback needs -Backup <dir>' }
    if (-not (Test-Path -LiteralPath $Backup)) { throw "backup not found: $Backup" }
    Log "ROLLBACK from $Backup -> $Target"
    Stop-Client
    # 只回滚 exe 与 resources，data 保持现场
    Invoke-Robocopy (Join-Path $Backup 'app') (Join-Path $Target 'resources\app') @('/MIR') | Out-Null
    foreach ($f in @('LingTong.exe', 'portable.marker')) {
        $s = Join-Path $Backup $f
        if (Test-Path -LiteralPath $s) { Copy-Item -LiteralPath $s -Destination (Join-Path $Target $f) -Force }
    }
    Log 'rollback done'
    return
}

if (-not $Source) { throw '-Source <新版本目录> required' }
$Source = [System.IO.Path]::GetFullPath($Source)
foreach ($need in @('LingTong.exe', 'resources\app\package.json', 'portable.marker')) {
    if (-not (Test-Path -LiteralPath (Join-Path $Source $need))) { throw "source incomplete, missing: $need" }
}

# ---- 1. 备份（整包，含 data）----
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$backupDir = Join-Path $BackupRoot ("$stamp-换版前-令通")
Log "BACKUP $Target -> $backupDir"
Stop-Client
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
Invoke-Robocopy $Target $backupDir @('/E') | Out-Null
# 备份里的 app 单独再落一份，回滚时只取 app/exe
Invoke-Robocopy (Join-Path $backupDir 'resources\app') (Join-Path $backupDir 'app') @('/E') | Out-Null
$bkCount = (Get-ChildItem -LiteralPath $backupDir -Recurse -File | Measure-Object).Count
$bkSize = [math]::Round(((Get-ChildItem -LiteralPath $backupDir -Recurse -File | Measure-Object -Sum Length).Sum / 1MB), 1)
Log "backup files=$bkCount sizeMB=$bkSize"
if (-not (Test-Path -LiteralPath (Join-Path $backupDir 'data'))) { throw 'backup missing data dir, abort' }

# ---- 2. 替换 app/exe：先把 data 改名挪开，/MIR 整包，再把 data 放回 ----
# 教训（2026-12-06）：robocopy /MIR /XD <data> 实测并没有排除 data，会把目标 data 镜像成源包的空 data，
# 已导致一次登录态数据被覆盖。改成「改名-同步-改回」，任一步失败都可用备份整体回滚。
Log "REPLACE $Source -> $Target (data moved aside)"
$dataDir = Join-Path $Target 'data'
$asideDir = Join-Path $Target 'data.swap-bak'
if (Test-Path -LiteralPath $asideDir) { Remove-Item -LiteralPath $asideDir -Recurse -Force }
if (Test-Path -LiteralPath $dataDir) {
    Move-Item -LiteralPath $dataDir -Destination $asideDir -Force
    Log "data moved aside -> $asideDir"
}
try {
    Invoke-Robocopy $Source $Target @('/MIR') | Out-Null
} catch {
    Log "replace failed, restoring data: $($_.Exception.Message)"
    if (Test-Path -LiteralPath $asideDir) { Move-Item -LiteralPath $asideDir -Destination $dataDir -Force }
    throw
}
if (Test-Path -LiteralPath $dataDir) { Remove-Item -LiteralPath $dataDir -Recurse -Force }  # 源包带来的空 data
if (Test-Path -LiteralPath $asideDir) {
    Move-Item -LiteralPath $asideDir -Destination $dataDir -Force
    Log 'data restored in place'
}
if (-not (Test-Path -LiteralPath $dataDir)) { throw 'data dir missing after replace' }
$dataFiles = (Get-ChildItem -LiteralPath $dataDir -Recurse -File | Measure-Object).Count
Log "data files after replace=$dataFiles"
Log ("app files=" + (Get-ChildItem -LiteralPath (Join-Path $Target 'resources\app') -Recurse -File | Measure-Object).Count)

# ---- 3. 启动（带本地调试端口便于只读验证）----
$env:LT_CDP = "$CdpPort"
Log "START $Target\LingTong.exe (LT_CDP=$CdpPort)"
Start-Process -FilePath (Join-Path $Target 'LingTong.exe') -WorkingDirectory $Target
Start-Sleep -Seconds 12
$procs = Get-ClientProcesses
Log ("client processes=" + (($procs | Measure-Object).Count))
if (-not $procs) { throw 'client did not start' }

# ---- 4. 验证（只读）----
$cdp = Join-Path $ProjectRoot 'scripts\dev\cdp.js'
Log '--- verify: page state ---'
& node $cdp $CdpPort eval "({href:location.href, electron: typeof window.electron, logged: !!(window.mxMatrixClientPeg&&window.mxMatrixClientPeg.get())})" 2>&1 | ForEach-Object { Log $_ }
Log '--- verify: shell log tail ---'
$shellLog = Join-Path $dataDir 'shell-events.log'
if (Test-Path -LiteralPath $shellLog) { Get-Content -LiteralPath $shellLog -Tail 12 | ForEach-Object { Log $_ } }
Log 'DONE'
