#requires -Version 5.1
<#
.SYNOPSIS
  令通仓库拉取后的只读自检。
.DESCRIPTION
  检查目录结构、Git 状态、敏感/大文件是否误入库、服务端镜像与 .env、
  客户端地址与依赖、安装器构建材料。只读，不改任何文件。
.EXAMPLE
  pwsh -NoProfile -File scripts/check-onboarding.ps1 -ExpectedHost 192.168.11.37 -ExpectedServerName 192.168.11.37
#>
[CmdletBinding()]
param(
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [string]$ExpectedHost = '',
  [string]$ExpectedServerName = '',
  [switch]$Full
)

$ErrorActionPreference = 'Continue'
$script:pass = 0
$script:warn = 0
$script:fail = 0

function Write-Pass([string]$Message) {
  Write-Host "[PASS] $Message" -ForegroundColor Green
  $script:pass++
}
function Write-Warn([string]$Message) {
  Write-Host "[WARN] $Message" -ForegroundColor Yellow
  $script:warn++
}
function Write-Fail([string]$Message) {
  Write-Host "[FAIL] $Message" -ForegroundColor Red
  $script:fail++
}
function Test-RepoFile([string]$RelativePath) {
  $p = Join-Path $RepoRoot $RelativePath
  if (Test-Path -LiteralPath $p -PathType Leaf) {
    Write-Pass "存在 $RelativePath"
  } else {
    Write-Fail "缺少 $RelativePath"
  }
}
function Test-RepoDir([string]$RelativePath) {
  $p = Join-Path $RepoRoot $RelativePath
  if (Test-Path -LiteralPath $p -PathType Container) {
    Write-Pass "存在 $RelativePath/"
  } else {
    Write-Fail "缺少 $RelativePath/"
  }
}
function Get-EnvValue([string]$Path, [string]$Key) {
  if (-not (Test-Path -LiteralPath $Path)) { return '' }
  $line = Get-Content -LiteralPath $Path |
    Where-Object { $_ -match "^\s*$([regex]::Escape($Key))\s*=" } |
    Select-Object -Last 1
  if (-not $line) { return '' }
  $value = ($line -split '=', 2)[1].Trim()
  $value = $value.Trim([char]34)
  $value = $value.Trim([char]39)
  return $value.Trim()
}
function Get-UrlHost([string]$Url) {
  if ([string]::IsNullOrWhiteSpace($Url)) { return '' }
  try {
    $u = [uri]$Url
    return $u.Host
  } catch {
    return ''
  }
}
function Get-ConfigUrl([string]$Text, [string]$Name) {
  $m = [regex]::Match($Text, "$Name[^\r\n]*?'(https?://[^']+)'")
  if ($m.Success) { return $m.Groups[1].Value }
  return ''
}

Write-Host ''
Write-Host '令通仓库接手自检（只读）' -ForegroundColor Cyan
Write-Host "仓库: $RepoRoot"
Write-Host ''

if (-not (Test-Path -LiteralPath $RepoRoot -PathType Container)) {
  Write-Fail "仓库目录不存在: $RepoRoot"
  Write-Host ''
  Write-Host ("PASS={0} WARN={1} FAIL={2}" -f $script:pass, $script:warn, $script:fail)
  exit 1
}

Write-Host '== 1. 目录结构 =='
foreach ($rel in @(
  'README.md',
  'VERSION.lock',
  'docs\DEPLOYMENT.md',
  'docs\HTTPS.md',
  'docs\SOURCE-INVENTORY.md',
  'server\matrix\config\env.example',
  'server\matrix\scripts\02-deploy.sh',
  'server\matrix\scripts\05-healthcheck.sh',
  'server\matrix\dockerfiles\element-web\Dockerfile',
  'server\matrix\dockerfiles\element-web\context\branding\branding.css',
  'server\matrix\dockerfiles\element-web\context\branding\patch.js',
  'client\element-shell\package.json',
  'client\element-shell\src\main\config.js',
  'client\element-shell\src\preload\index.js',
  'installer\formal-installer\build\installer-formal.iss'
)) {
  Test-RepoFile $rel
}
foreach ($rel in @('server\matrix\manifests', 'server\matrix\images', 'client\element-shell\src')) {
  Test-RepoDir $rel
}

Write-Host ''
Write-Host '== 2. Git 状态 =='
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Fail '未找到 git'
} else {
  if (Test-Path -LiteralPath (Join-Path $RepoRoot '.git')) {
    Write-Pass '.git 存在'
  } else {
    Write-Fail '不是 Git 仓库（缺少 .git）'
  }

  $remote = @(git -C $RepoRoot remote -v 2>$null)
  if ($remote -and $remote.Count -gt 0) {
    Write-Pass '已配置 remote'
    $remote | ForEach-Object { Write-Host "       $_" }
  } else {
    Write-Warn '没有 remote；只能本地提交，或用 bundle 离线克隆'
  }

  $status = @(git -C $RepoRoot status --porcelain 2>$null)
  if ($status -and $status.Count -gt 0) {
    Write-Warn "工作区有未提交改动（$($status.Count) 项）"
  } else {
    Write-Pass '工作区干净'
  }

  $tracked = @(git -C $RepoRoot ls-files 2>$null)
  $forbidden = @($tracked | Where-Object {
    $_ -match '(^|/)\.env$' -or
    $_ -match '(^|/)certs/' -or
    $_ -match '\.tar\.gz$' -or
    $_ -match '\.exe$' -or
    $_ -match '\.7z$' -or
    $_ -match '(^|/)node_modules/' -or
    $_ -match '(^|/)app-build/stage/'
  })
  if ($forbidden.Count -gt 0) {
    Write-Fail "Git 跟踪了敏感或大文件: $($forbidden -join ', ')"
  } else {
    Write-Pass '没有跟踪 .env/certs/镜像/exe/7z/node_modules/stage'
  }
}

Write-Host ''
Write-Host '== 3. 服务端部署材料 =='
$imageDir = Join-Path $RepoRoot 'server\matrix\images'
if (Test-Path -LiteralPath $imageDir -PathType Container) {
  $tars = @(Get-ChildItem -LiteralPath $imageDir -Filter '*.tar.gz' -File -ErrorAction SilentlyContinue)
  if ($tars.Count -ge 6) {
    Write-Pass "镜像 tar.gz 数量: $($tars.Count)"
  } else {
    Write-Warn "镜像 tar.gz 只有 $($tars.Count) 个，部署需要 6 个（从离线包带入 images/）"
  }

  $sumsPath = Join-Path $imageDir 'SHA256SUMS'
  if (Test-Path -LiteralPath $sumsPath -PathType Leaf) {
    Write-Pass '存在 images\SHA256SUMS'
    $missing = @()
    Get-Content -LiteralPath $sumsPath | ForEach-Object {
      if ($_ -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
        $name = $matches[2].Trim()
        if (-not (Test-Path -LiteralPath (Join-Path $imageDir $name))) { $missing += $name }
      }
    }
    if ($missing.Count -gt 0) {
      Write-Warn "SHA256SUMS 引用但当前不存在: $($missing -join ', ')"
    } else {
      Write-Pass 'SHA256SUMS 引用的文件都存在'
    }
    if ($Full) {
      Push-Location $imageDir
      try {
        & sha256sum -c SHA256SUMS 2>&1 | ForEach-Object { Write-Host "       $_" }
        if ($LASTEXITCODE -ne 0) { Write-Fail 'SHA256SUMS 校验失败' } else { Write-Pass 'SHA256SUMS 校验通过' }
      } catch {
        Write-Warn "无法执行 sha256sum: $($_.Exception.Message)"
      } finally {
        Pop-Location
      }
    }
  } else {
    Write-Warn '缺少 images\SHA256SUMS'
  }
} else {
  Write-Fail '缺少 server\matrix\images/'
}

$envPath = Join-Path $RepoRoot 'server\matrix\config\.env'
if (Test-Path -LiteralPath $envPath -PathType Leaf) {
  Write-Pass '存在 config\.env'
  foreach ($key in @('SERVER_NAME', 'HOMESERVER_URL', 'ELEMENT_URL', 'INGRESS_HOST')) {
    $value = Get-EnvValue $envPath $key
    if ([string]::IsNullOrWhiteSpace($value)) {
      Write-Fail ".env 缺少 $key"
    } elseif ($value -match 'CHANGE_ME') {
      Write-Fail ".env 的 $key 仍是 CHANGE_ME"
    } else {
      Write-Pass ".env $key=$value"
    }
  }
  $envHost = Get-EnvValue $envPath 'INGRESS_HOST'
  $envServerName = Get-EnvValue $envPath 'SERVER_NAME'
  if ($ExpectedHost -and $envHost -and $envHost -ne $ExpectedHost) {
    Write-Warn "INGRESS_HOST=$envHost，与期望 $ExpectedHost 不一致"
  }
  if ($ExpectedServerName -and $envServerName -and $envServerName -ne $ExpectedServerName) {
    Write-Warn "SERVER_NAME=$envServerName，与期望 $ExpectedServerName 不一致（建号后不可改）"
  }
} else {
  Write-Warn '没有 config\.env；部署前执行 cp config/env.example config/.env 并填值'
}

foreach ($tool in @('kubectl', 'k3s', 'ctr', 'openssl')) {
  if (Get-Command $tool -ErrorAction SilentlyContinue) {
    Write-Pass "找到 $tool"
  } else {
    Write-Warn "未找到 $tool（Linux 部署机才需要）"
  }
}

Write-Host ''
Write-Host '== 4. 客户端开发材料 =='
$clientDir = Join-Path $RepoRoot 'client\element-shell'
$configPath = Join-Path $clientDir 'src\main\config.js'
$elementConfigPath = Join-Path $clientDir 'assets\element-config.json'
$clientElementUrl = ''
$clientHomeUrl = ''
$jsonBaseUrl = ''
$jsonServerName = ''

if (Test-Path -LiteralPath $configPath -PathType Leaf) {
  $text = Get-Content -Raw -LiteralPath $configPath
  $clientElementUrl = Get-ConfigUrl $text 'ELEMENT_URL'
  $clientHomeUrl = Get-ConfigUrl $text 'HOMESERVER_URL'
  if ($clientElementUrl) { Write-Pass "config.js ELEMENT_URL=$clientElementUrl" } else { Write-Warn 'config.js 未解析到 ELEMENT_URL' }
  if ($clientHomeUrl) { Write-Pass "config.js HOMESERVER_URL=$clientHomeUrl" } else { Write-Warn 'config.js 未解析到 HOMESERVER_URL' }
}

if (Test-Path -LiteralPath $elementConfigPath -PathType Leaf) {
  try {
    $cfg = Get-Content -Raw -LiteralPath $elementConfigPath | ConvertFrom-Json
    $jsonBaseUrl = $cfg.default_server_config.'m.homeserver'.base_url
    $jsonServerName = $cfg.default_server_config.'m.homeserver'.server_name
    if ($jsonBaseUrl) { Write-Pass "element-config.json base_url=$jsonBaseUrl" } else { Write-Warn 'element-config.json 缺少 base_url' }
    if ($jsonServerName) { Write-Pass "element-config.json server_name=$jsonServerName" } else { Write-Warn 'element-config.json 缺少 server_name' }
  } catch {
    Write-Fail "element-config.json 不是合法 JSON: $($_.Exception.Message)"
  }
}

if ($ExpectedHost) {
  foreach ($url in @($clientElementUrl, $clientHomeUrl, $jsonBaseUrl)) {
    $h = Get-UrlHost $url
    if ($h -and $h -ne $ExpectedHost) { Write-Warn "客户端地址 $url 的 host=$h，与期望 $ExpectedHost 不一致" }
  }
}
if ($ExpectedServerName -and $jsonServerName -and $jsonServerName -ne $ExpectedServerName) {
  Write-Warn "element-config.json server_name=$jsonServerName，与期望 $ExpectedServerName 不一致"
}

$electronExe = Join-Path $clientDir 'node_modules\electron\dist\electron.exe'
if (Test-Path -LiteralPath $electronExe -PathType Leaf) {
  Write-Pass '存在 node_modules\electron\dist\electron.exe'
} else {
  Write-Warn '没有 Electron 运行时；先在能联网的机器 npm ci，或带入 node_modules/npm 缓存'
}
$rceditExe = Join-Path $clientDir 'node_modules\rcedit\bin\rcedit-x64.exe'
if (Test-Path -LiteralPath $rceditExe -PathType Leaf) {
  Write-Pass '存在 rcedit'
} else {
  Write-Warn '没有 rcedit；便携版仍可打包，但图标/版本信息不会写入'
}
foreach ($tool in @('node', 'npm')) {
  if (Get-Command $tool -ErrorAction SilentlyContinue) {
    Write-Pass "找到 $tool"
  } else {
    Write-Warn "未找到 $tool（客户端开发机需要 Node 22.x）"
  }
}

Write-Host ''
Write-Host '== 5. 安装器构建材料 =='
$iscc = Get-Command ISCC.exe -ErrorAction SilentlyContinue
if (-not $iscc) {
  foreach ($candidate in @(
    'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
    'C:\Program Files\Inno Setup 6\ISCC.exe'
  )) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      $iscc = Get-Item -LiteralPath $candidate
      break
    }
  }
}
if ($iscc) {
  $isccPath = if ($iscc.PSObject.Properties['FullName']) { $iscc.FullName } else { $iscc.Source }
  Write-Pass "找到 ISCC: $isccPath"
} else {
  Write-Warn '未找到 Inno Setup 6 的 ISCC.exe；安装器构建机需要'
}

$redist = Join-Path $RepoRoot 'installer\formal-installer\redist\vc_redist.x64.exe'
if (Test-Path -LiteralPath $redist -PathType Leaf) {
  Write-Pass '存在 redist\vc_redist.x64.exe'
} else {
  Write-Warn '缺少 redist\vc_redist.x64.exe；安装器构建前需从微软官方带入'
}
$stage = Join-Path $RepoRoot 'installer\formal-installer\app-build\stage'
if (Test-Path -LiteralPath $stage -PathType Container) {
  Write-Pass '存在 app-build\stage'
} else {
  Write-Warn '缺少 app-build\stage；先打便携版并复制为 stage'
}

Write-Host ''
Write-Host '== 6. 结论 =='
Write-Host ("PASS={0}  WARN={1}  FAIL={2}" -f $script:pass, $script:warn, $script:fail)
if ($script:fail -gt 0) {
  Write-Host '存在 FAIL：先处理红色项，再部署或开发。' -ForegroundColor Red
  exit 1
}
Write-Host '没有 FAIL；WARN 项按 docs/ONBOARDING.md 补齐即可。' -ForegroundColor Green
exit 0
