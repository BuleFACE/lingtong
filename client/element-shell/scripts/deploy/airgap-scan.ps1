<#
.SYNOPSIS
    离线闭包扫描：在指定目录树里找「运行期可能回互联网取东西」的痕迹，逐条输出并分类。

.DESCRIPTION
    扫描三类东西：
      1. URL：http(s) / ws(s) / ftp —— 按主机名分类为 内网白名单 / 外网（可疑）；
      2. 包管理器与下载器调用：npm install / pip install / git clone / curl / wget / choco / scoop / apt-get install；
      3. 前端资源里硬编码的外部域名（js/css/html/json 里的 src/href/import）。
    结果写到 -Report（默认 <Path>\airgap-scan.txt），同时返回非零退出码的条件：存在未白名单的外网 URL 或联网命令。

.PARAMETER Path
    要扫描的目录。

.PARAMETER InternalHosts
    内网白名单主机（可多个），默认包含 192.168.66.10、localhost、127.0.0.1、0.0.0.0、::1。

.PARAMETER Report
    报告输出路径。

.EXAMPLE
    pwsh -NoProfile -File scripts\deploy\airgap-scan.ps1 -Path D:\DoubaoRepo2\new-chat-20\deliver -InternalHosts 192.168.66.10,harbor.local
#>
param(
    [Parameter(Mandatory = $true)][string]$Path,
    [string[]]$InternalHosts = @('192.168.66.10', 'localhost', '127.0.0.1', '0.0.0.0', '::1'),
    # XML 命名空间不是网络请求，扫描时单独归类，避免把 <svg xmlns="http://www.w3.org/2000/svg"> 当成外网依赖
    [string[]]$IgnoreHosts = @('www.w3.org', 'w3.org', 'schemas.xmlsoap.org', 'ns.adobe.com', 'purl.org'),
    [string]$Report
)

$ErrorActionPreference = 'Stop'
$Path = [System.IO.Path]::GetFullPath($Path)
if (-not (Test-Path -LiteralPath $Path)) { throw "path not found: $Path" }
if (-not $Report) { $Report = Join-Path $Path 'airgap-scan.txt' }

# 扫描对象：脚本 / 配置 / 前端资源 / 文档；跳过二进制与运行期数据目录
$includeExt = @('.ps1', '.psm1', '.sh', '.bat', '.cmd', '.py', '.js', '.mjs', '.cjs', '.ts', '.json', '.yaml', '.yml',
    '.toml', '.ini', '.conf', '.cfg', '.env', '.template', '.tpl', '.dockerfile', '.md', '.html', '.htm', '.css', '.txt', '.service', '.xml')
$skipDirs = @('node_modules', '.git', 'data', 'evidence', '.cache', 'Cache', 'GPUCache', 'logs', 'logs-*', '令通-便携版', '令通-便携版-桌面能力')

$urlPattern = 'https?://[^\s"''<>)\]}]+|wss?://[^\s"''<>)\]}]+'
$netPattern = '\b(npm\s+(install|i|ci)|npx\s|pip3?\s+install|git\s+clone|git\s+fetch|git\s+pull|curl\s|wget\s|choco\s+install|scoop\s+install|apt-get\s+install|apt\s+install|yum\s+install|go\s+get|cargo\s+install|docker\s+pull)\b'

$hits = New-Object System.Collections.ArrayList

function Test-SkipDir([string]$full) {
    $name = Split-Path -Leaf $full
    foreach ($s in $skipDirs) { if ($name -like $s) { return $true } }
    return $false
}

$files = Get-ChildItem -LiteralPath $Path -Recurse -File -ErrorAction SilentlyContinue | Where-Object {
    $includeExt -contains $_.Extension.ToLower() -or $_.Name -match '^(Dockerfile|Makefile|\.env.*)$'
}
$files = $files | Where-Object {
    $p = $_.FullName
    $skip = $false
    foreach ($s in $skipDirs) { if ($p -match ('\\' + [regex]::Escape($s) + '\\|\\' + [regex]::Escape($s) + '$')) { $skip = $true; break } }
    -not $skip
}

foreach ($f in $files) {
    $lineNo = 0
    try {
        foreach ($line in Get-Content -LiteralPath $f.FullName -ErrorAction Stop) {
            $lineNo++
            foreach ($m in [regex]::Matches($line, $urlPattern)) {
                $u = $m.Value
                try { $host_ = ([uri]$u).Host } catch { $host_ = '' }
                $isInternal = $false
                foreach ($h in $InternalHosts) { if ($host_ -eq $h) { $isInternal = $true; break } }
                if (-not $isInternal -and $host_ -eq '') { $isInternal = $true }  # scheme-less/relative 之类先放过
                $isNamespace = $false
                foreach ($h in $IgnoreHosts) { if ($host_ -eq $h) { $isNamespace = $true; break } }
                [void]$hits.Add([pscustomobject]@{
                        Kind   = if ($isNamespace) { 'URL-命名空间' } elseif ($isInternal) { 'URL-内网' } else { 'URL-外网' }
                        File   = $f.FullName.Substring($Path.Length).TrimStart('\')
                        Line   = $lineNo
                        Match  = $u
                        Snippet = $line.Trim()
                    })
            }
            if ($line -match $netPattern) {
                [void]$hits.Add([pscustomobject]@{
                        Kind   = '联网命令'
                        File   = $f.FullName.Substring($Path.Length).TrimStart('\')
                        Line   = $lineNo
                        Match  = $Matches[0]
                        Snippet = $line.Trim()
                    })
            }
        }
    } catch {
        [void]$hits.Add([pscustomobject]@{ Kind = '读取失败'; File = $f.FullName; Line = 0; Match = $_.Exception.Message; Snippet = '' })
    }
}

$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine("# 离线闭包扫描报告")
[void]$sb.AppendLine("扫描根：$Path")
[void]$sb.AppendLine("时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')")
[void]$sb.AppendLine("内网白名单：$($InternalHosts -join ', ')")
[void]$sb.AppendLine("")

$groups = $hits | Group-Object Kind | Sort-Object Name
foreach ($g in $groups) {
    [void]$sb.AppendLine("## $($g.Name)（$($g.Count) 条）")
    foreach ($h in $g.Group | Sort-Object File, Line) {
        [void]$sb.AppendLine(("  {0}:{1}  {2}" -f $h.File, $h.Line, $h.Match))
        if ($h.Snippet) { [void]$sb.AppendLine("       | " + $h.Snippet) }
    }
    [void]$sb.AppendLine("")
}

$external = @($hits | Where-Object { $_.Kind -eq 'URL-外网' })
$netCmds = @($hits | Where-Object { $_.Kind -eq '联网命令' })
[void]$sb.AppendLine("## 结论")
[void]$sb.AppendLine("外网 URL：$($external.Count) 条；联网命令：$($netCmds.Count) 条")
[void]$sb.AppendLine("判定口径：外网 URL 与联网命令必须逐条确认「构建期一次性」或「已换成随包文件」；运行期出现即为闭包漏洞。")

$sb.ToString() | Set-Content -LiteralPath $Report -Encoding utf8
Write-Host "report: $Report"
Write-Host ("external URLs: {0}; network commands: {1}" -f $external.Count, $netCmds.Count)
if ($external.Count -gt 0 -or $netCmds.Count -gt 0) { exit 2 } else { exit 0 }
