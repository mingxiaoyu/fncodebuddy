#requires -Version 5.1
<#
.SYNOPSIS
    在 Windows 上构建 CodeBuddy Code 飞牛 fnOS x64（平台 x86）fpk。

.DESCRIPTION
    与 scripts/build.sh 的 x86 流程一致，但不依赖 Git Bash / WSL：
    - 首次运行把 Windows 版 fnpack 下载到 build/fnpack.exe，并校验 SHA256；
    - 使用 npm 只安装 linux-x64 的原生依赖，内置 linux-x64 Node；
    - Windows 版 fnpack 会丢失可执行位，因此只产出无签名调试包，
      打包后调用 scripts/fix-fpk-modes.js 修复权限位并校验产物。

    需要签名上架时，请在 Linux 下执行：bash scripts/build.sh x86

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision 1
#>
[CmdletBinding()]
param(
    [Alias('Version')]
    [string]$UpstreamVersion = '',

    # 本地小版本号（可选，非负整数）；不传时读取 REVISION 文件，显式传空字符串表示不带本地小版本。
    [AllowEmptyString()]
    [string]$Revision = '',

    [string]$NodeVersion = '',

    [string]$FnpPackVersion = '1.3.4',

    [string]$FnpPackSha256 = '26c2b71a39c6dd27f466caac9798976d9e20e415e379087f7dbda6f28dd60dea',

    # 指定已有的 fnpack.exe 时跳过下载与校验。
    [string]$FnpPackPath = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch { }

$Root = Split-Path -Parent $PSScriptRoot
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Fail([string]$Message) {
    throw "ERROR: $Message"
}

function Read-Utf8([string]$Path) {
    return [IO.File]::ReadAllText($Path, $Utf8NoBom)
}

function Write-Utf8([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, $Utf8NoBom)
}

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Save-Url([string]$Url, [string]$Destination) {
    $part = "$Destination.part"
    if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force }
    try {
        Invoke-WebRequest -Uri $Url -OutFile $part -UseBasicParsing
    } catch {
        if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force }
        Fail "下载失败 $Url`n$($_.Exception.Message)"
    }
    Move-Item -LiteralPath $part -Destination $Destination -Force
}

function Assert([bool]$Condition, [string]$Message) {
    if (-not $Condition) { Fail "产物校验失败：$Message" }
}

# 读取 tar 归档里每个条目的权限位（来自归档头，不受 Windows 文件系统影响）。
function Get-TarModes([string]$TarPath) {
    $modes = @{}
    $lines = & $TarExe -tvf $TarPath
    if ($LASTEXITCODE -ne 0) { Fail "无法列出归档 $TarPath" }
    foreach ($line in $lines) {
        if ($line -match '^([dl-][rwxstST-]{9})\s.*?\s(\S+)$') {
            $modes[($Matches[2] -replace '^\./', '')] = $Matches[1]
        }
    }
    return $modes
}

# 删除符号链接/联接点本身，不删除其指向的内容。
function Remove-ReparsePoints([string]$Path) {
    $items = @(Get-ChildItem -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
    foreach ($item in $items) {
        if ($item.PSIsContainer) {
            [IO.Directory]::Delete($item.FullName, $false)
        } else {
            [IO.File]::Delete($item.FullName)
        }
    }
}

if ($env:OS -ne 'Windows_NT') {
    Fail '此脚本只用于 Windows；Linux/macOS 请执行 bash scripts/build.sh x86'
}
if ($env:FNPACK_KEY -or $env:FNPACK_CERT) {
    Fail 'Windows 上无法构建签名包（fnpack 不保留可执行位）；请在 Linux 下执行 bash scripts/build.sh x86'
}

# fnOS 的 x86 平台对应 x64 架构。
$Platform = 'x86'
$NpmCpu = 'x64'
$NodeArch = 'x64'

if (-not $UpstreamVersion) {
    $UpstreamVersion = (Read-Utf8 (Join-Path $Root 'VERSION')).Trim()
}
if ($UpstreamVersion -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') {
    Fail "非法上游版本号 '$UpstreamVersion'"
}
if (-not $PSBoundParameters.ContainsKey('Revision')) {
    $revFile = Join-Path $Root 'REVISION'
    if (Test-Path -LiteralPath $revFile -PathType Leaf) {
        $Revision = (Read-Utf8 $revFile).Trim()
    }
}
if ($Revision -and $Revision -notmatch '^[0-9]+$') {
    Fail "非法本地小版本号 '$Revision'（应为非负整数）"
}
if (-not $NodeVersion) {
    $NodeVersion = if ($env:NODE_VERSION) { $env:NODE_VERSION } else { '22.22.3' }
}
if ($NodeVersion -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') {
    Fail "非法 Node 版本 '$NodeVersion'"
}
$Version = if ($Revision) { "$UpstreamVersion-$Revision" } else { $UpstreamVersion }

$BuildDir = Join-Path $Root 'build'
$Stage = Join-Path $BuildDir "stage-$Platform"
$Cache = Join-Path $BuildDir 'cache'
$Dist = Join-Path $Root 'dist'

$nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCmd) { Fail '需要 node 22（PATH 中找不到 node）' }
$NodeExe = $nodeCmd.Source

$npmCmd = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue | Select-Object -First 1 }
if (-not $npmCmd) { Fail '需要 npm（PATH 中找不到 npm）' }
$NpmExe = $npmCmd.Source

$tarCmd = Get-Command tar.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $tarCmd) { $tarCmd = Get-Command tar -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 }
if (-not $tarCmd) { Fail '需要 tar（Windows 10 1803+ 自带 bsdtar）' }
$TarExe = $tarCmd.Source

# --- 0. 准备 fnpack（下载到 build/ 并校验 SHA256）---
New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
if ($FnpPackPath) {
    if (-not (Test-Path -LiteralPath $FnpPackPath -PathType Leaf)) { Fail "找不到 fnpack：$FnpPackPath" }
    $FnpPack = (Resolve-Path -LiteralPath $FnpPackPath).Path
    Write-Host "使用指定的 fnpack：$FnpPack"
} else {
    $FnpPack = Join-Path $BuildDir 'fnpack.exe'
    $wantHash = $FnpPackSha256.ToLowerInvariant()
    if (Test-Path -LiteralPath $FnpPack -PathType Leaf) {
        if ((Get-Sha256 $FnpPack) -eq $wantHash) {
            Write-Host "使用已下载的 fnpack：$FnpPack"
        } else {
            Write-Host '现有 fnpack 校验失败，重新下载'
            Remove-Item -LiteralPath $FnpPack -Force
        }
    }
    if (-not (Test-Path -LiteralPath $FnpPack -PathType Leaf)) {
        $url = "https://static2.fnnas.com/fnpack/fnpack-$FnpPackVersion-windows-amd64"
        Write-Host "下载 fnpack $FnpPackVersion：$url"
        Save-Url $url $FnpPack
        $actualHash = Get-Sha256 $FnpPack
        if ($actualHash -ne $wantHash) {
            Remove-Item -LiteralPath $FnpPack -Force
            Fail "fnpack SHA256 不匹配：期望 $wantHash，实际 $actualHash"
        }
        Write-Host 'fnpack SHA256 校验通过'
    }
}

Write-Host "=== CodeBuddy 包版本 $Version（上游 $UpstreamVersion，$Platform / $NpmCpu，node $NodeVersion）==="

# --- 1. 暂存静态文件 ---
if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $Stage 'app\node\bin') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $Stage 'app\codebuddy') | Out-Null
New-Item -ItemType Directory -Force -Path $Cache | Out-Null
New-Item -ItemType Directory -Force -Path $Dist | Out-Null

foreach ($name in @('manifest', 'ICON.PNG', 'ICON_256.PNG', 'LICENSE', 'NOTICE')) {
    $src = Join-Path $Root $name
    if (Test-Path -LiteralPath $src -PathType Leaf) {
        Copy-Item -LiteralPath $src -Destination $Stage
    }
}
foreach ($dir in @('config', 'wizard', 'cmd')) {
    Copy-Item -LiteralPath (Join-Path $Root $dir) -Destination $Stage -Recurse
}
foreach ($dir in @('ui', 'gateway')) {
    Copy-Item -LiteralPath (Join-Path $Root "app\$dir") -Destination (Join-Path $Stage 'app') -Recurse
}

# 写入版本号与平台（等价于 scripts/sync-version.sh）。
$ManifestPath = Join-Path $Stage 'manifest'
$manifest = Read-Utf8 $ManifestPath
$manifest = [regex]::Replace($manifest, '(?m)^version=.*$', "version=$Version")
$manifest = [regex]::Replace($manifest, '(?m)^platform=.*$', "platform=$Platform")
Assert ($manifest -match "(?m)^version=$([regex]::Escape($Version))\s*$") 'manifest 未写入版本号'
Assert ($manifest -match "(?m)^platform=$Platform\s*$") 'manifest 未写入平台'
Write-Utf8 $ManifestPath $manifest
Write-Host "manifest version=$Version platform=$Platform"

# --- 2. 安装 codebuddy（只取 linux-x64 原生依赖，禁止执行安装脚本）---
Write-Host '-- npm install @tencent-ai/codebuddy-code'
$CbRoot = Join-Path $Stage 'app\codebuddy'
Write-Utf8 (Join-Path $CbRoot 'package.json') '{"name":"codebuddy-runtime","private":true}'
Push-Location $CbRoot
try {
    & $NpmExe install --omit=dev --os=linux "--cpu=$NpmCpu" --libc=glibc `
        --no-audit --no-fund --ignore-scripts --loglevel=error `
        "@tencent-ai/codebuddy-code@$UpstreamVersion"
    if ($LASTEXITCODE -ne 0) { Fail "npm install 失败（退出码 $LASTEXITCODE）" }
} finally {
    Pop-Location
}

$CbDir = Join-Path $CbRoot 'node_modules\@tencent-ai\codebuddy-code'
Assert (Test-Path -LiteralPath (Join-Path $CbDir 'bin\codebuddy') -PathType Leaf) '安装后缺少 bin/codebuddy'
$installed = (Read-Utf8 (Join-Path $CbDir 'package.json') | ConvertFrom-Json).version
Assert ($installed -eq $UpstreamVersion) "安装版本 $installed != $UpstreamVersion"
Assert (Test-Path -LiteralPath (Join-Path $CbRoot "node_modules\@lydell\node-pty-linux-$NpmCpu") -PathType Container) "缺少 node-pty-linux-$NpmCpu"
Assert (Test-Path -LiteralPath (Join-Path $CbRoot "node_modules\@tencent-ai\sandbox-cli-linux-$NpmCpu") -PathType Container) "缺少 sandbox-cli-linux-$NpmCpu"

# --- 3. 瘦身 ---
Write-Host '-- 瘦身'
Get-ChildItem -LiteralPath $CbRoot -Recurse -File -Filter '*.map' -ErrorAction SilentlyContinue |
    Remove-Item -Force
$typesDir = Join-Path $CbDir 'types'
if (Test-Path -LiteralPath $typesDir) { Remove-Item -LiteralPath $typesDir -Recurse -Force }

# 上游包自带多平台二进制，只保留目标 linux 架构。
$rgRoot = Join-Path $CbDir 'vendor\ripgrep'
foreach ($d in @('arm64-darwin', 'arm64-linux', 'x64-darwin', 'x64-linux', 'x64-win32')) {
    if ($d -eq "$NpmCpu-linux") { continue }
    $p = Join-Path $rgRoot $d
    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
}
Assert (Test-Path -LiteralPath (Join-Path $rgRoot "$NpmCpu-linux") -PathType Container) "缺少 vendor/ripgrep/$NpmCpu-linux"
foreach ($d in @('darwin-arm64', 'darwin-x64', 'win32-x64')) {
    $p = Join-Path $CbDir "vendor\turing\$d"
    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
}
$lockFile = Join-Path $CbRoot 'node_modules\.package-lock.json'
if (Test-Path -LiteralPath $lockFile) { Remove-Item -LiteralPath $lockFile -Force }

# --- 3.5 Web UI 默认中文 ---
Write-Host '-- 补丁：Web UI 默认中文'
& $NodeExe (Join-Path $Root 'scripts\patch-webui.js') $CbDir
if ($LASTEXITCODE -ne 0) { Fail 'Web UI 默认中文补丁失败' }

# --- 4. 内置 Node（只取 bin/node）---
$NodeTar = "node-v$NodeVersion-linux-$NodeArch.tar.xz"
$NodeTarPath = Join-Path $Cache $NodeTar
if (-not (Test-Path -LiteralPath $NodeTarPath -PathType Leaf)) {
    $nodeUrl = "https://nodejs.org/dist/v$NodeVersion/$NodeTar"
    Write-Host "下载 Node.js $NodeVersion：$nodeUrl"
    Save-Url $nodeUrl $NodeTarPath
}
$ShasumsPath = Join-Path $Cache "SHASUMS256-node-v$NodeVersion.txt"
Save-Url "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" $ShasumsPath

$sumLine = Get-Content -LiteralPath $ShasumsPath |
    Where-Object { $_ -match "\s$([regex]::Escape($NodeTar))$" } |
    Select-Object -First 1
if (-not $sumLine) { Fail "SHASUMS256 中找不到 $NodeTar" }
$expectedNodeHash = ($sumLine -split '\s+')[0].ToLowerInvariant()
$actualNodeHash = Get-Sha256 $NodeTarPath
if ($actualNodeHash -ne $expectedNodeHash) {
    Remove-Item -LiteralPath $NodeTarPath -Force
    Fail "Node 校验和不匹配：期望 $expectedNodeHash，实际 $actualNodeHash"
}
Write-Host 'Node SHA256 校验通过'

$NodeDir = "node-v$NodeVersion-linux-$NodeArch"
& $TarExe -xJf $NodeTarPath -C $Cache "$NodeDir/bin/node"
if ($LASTEXITCODE -ne 0) { Fail '解压 Node 失败' }
$NodeBin = Join-Path $Cache "$NodeDir\bin\node"
Assert (Test-Path -LiteralPath $NodeBin -PathType Leaf) '解压后缺少 bin/node'
Copy-Item -LiteralPath $NodeBin -Destination (Join-Path $Stage 'app\node\bin\node') -Force

# --- 5. 清理符号链接（fpk 里不应有）---
Remove-ReparsePoints $Stage

# --- 6. fnpack 打包（无签名调试包）---
Write-Host '-- fnpack build --nosign'
Get-ChildItem -LiteralPath $Stage -Filter '*.fpk' -File -ErrorAction SilentlyContinue |
    Remove-Item -Force
Push-Location $Stage
try {
    & $FnpPack build --nosign
    if ($LASTEXITCODE -ne 0) { Fail "fnpack build 失败（退出码 $LASTEXITCODE）" }
} finally {
    Pop-Location
}
$builtFpk = Join-Path $Stage 'codebuddy.fpk'
Assert (Test-Path -LiteralPath $builtFpk -PathType Leaf) 'fnpack 未产出 codebuddy.fpk'

$Out = Join-Path $Dist "codebuddy-$Version-$Platform.fpk"
if (Test-Path -LiteralPath $Out) { Remove-Item -LiteralPath $Out -Force }
Move-Item -LiteralPath $builtFpk -Destination $Out -Force

# Windows 版 fnpack 把所有文件写成 0666，修复可执行位并同步 manifest checksum。
Write-Host '-- 修复 fpk 权限位'
& $NodeExe (Join-Path $Root 'scripts\fix-fpk-modes.js') $Out
if ($LASTEXITCODE -ne 0) { Fail 'fix-fpk-modes.js 失败' }

# --- 7. 校验产物 ---
Write-Host '-- 校验 fpk'
$VerifyDir = Join-Path $BuildDir "verify-$Platform"
if (Test-Path -LiteralPath $VerifyDir) { Remove-Item -LiteralPath $VerifyDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $VerifyDir | Out-Null
try {
    & $TarExe -xf $Out -C $VerifyDir
    if ($LASTEXITCODE -ne 0) { Fail '解包 fpk 失败' }

    foreach ($f in @('manifest', 'app.tgz', 'ICON.PNG', 'ICON_256.PNG', 'config/privilege', 'config/resource', 'wizard/install', 'wizard/config', 'wizard/uninstall')) {
        Assert (Test-Path -LiteralPath (Join-Path $VerifyDir $f) -PathType Leaf) "缺少 $f"
    }
    foreach ($f in @('main', '_lib.sh', 'install_init', 'install_callback', 'upgrade_init', 'upgrade_callback', 'uninstall_init', 'uninstall_callback', 'config_init', 'config_callback')) {
        Assert (Test-Path -LiteralPath (Join-Path $VerifyDir "cmd\$f") -PathType Leaf) "缺少 cmd/$f"
    }

    $pkgModes = Get-TarModes $Out
    foreach ($f in @('cmd/main', 'cmd/install_callback', 'cmd/_lib.sh')) {
        Assert ($pkgModes.ContainsKey($f) -and $pkgModes[$f] -match '^-..x') "$f 无可执行位（实际 $($pkgModes[$f])）"
    }

    $AppDir = Join-Path $VerifyDir 'app'
    New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
    & $TarExe -xf (Join-Path $VerifyDir 'app.tgz') -C $AppDir
    if ($LASTEXITCODE -ne 0) { Fail '解包 app.tgz 失败' }

    foreach ($f in @(
            'node/bin/node',
            'gateway/proxy.js',
            'gateway/ctl.js',
            'ui/config',
            'ui/images/icon_64.png',
            'codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy',
            'codebuddy/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy-headless.js')) {
        Assert (Test-Path -LiteralPath (Join-Path $AppDir $f) -PathType Leaf) "app.tgz 缺少 $f"
    }

    $appModes = Get-TarModes (Join-Path $VerifyDir 'app.tgz')
    foreach ($f in @('node/bin/node', 'gateway/proxy.js', 'gateway/ctl.js', 'codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy')) {
        Assert ($appModes.ContainsKey($f) -and $appModes[$f] -match '^-..x') "app/$f 无可执行位（实际 $($appModes[$f])）"
    }

    Assert (Test-Path -LiteralPath (Join-Path $AppDir "codebuddy/node_modules/@lydell/node-pty-linux-$NpmCpu") -PathType Container) "缺少 node-pty-linux-$NpmCpu"
    Assert (Test-Path -LiteralPath (Join-Path $AppDir "codebuddy/node_modules/@tencent-ai/sandbox-cli-linux-$NpmCpu") -PathType Container) "缺少 sandbox-cli-linux-$NpmCpu"
    Assert (Test-Path -LiteralPath (Join-Path $AppDir "codebuddy/node_modules/@tencent-ai/codebuddy-code/vendor/ripgrep/$NpmCpu-linux") -PathType Container) "缺少 ripgrep $NpmCpu-linux"
    Assert (-not (Test-Path -LiteralPath (Join-Path $AppDir 'codebuddy/node_modules/@lydell/node-pty-linux-arm64'))) '混入了 arm64 的 node-pty'
    Assert (-not (Test-Path -LiteralPath (Join-Path $AppDir 'codebuddy/node_modules/@tencent-ai/sandbox-cli-linux-arm64'))) '混入了 arm64 的 sandbox-cli'
    Assert (-not (Test-Path -LiteralPath (Join-Path $AppDir 'codebuddy/node_modules/@tencent-ai/codebuddy-code/vendor/ripgrep/arm64-linux'))) '混入了 arm64 的 ripgrep'

    $assetsDir = Join-Path $AppDir 'codebuddy\node_modules\@tencent-ai\codebuddy-code\dist\web-ui\assets'
    $i18nFile = Get-ChildItem -LiteralPath $assetsDir -Filter 'use-i18n-*.js' -File -ErrorAction SilentlyContinue |
        Select-Object -First 1
    Assert ($null -ne $i18nFile) '找不到 web-ui 的 use-i18n 资源'
    Assert ((Read-Utf8 $i18nFile.FullName).Contains('catch{}return`zh`')) 'Web UI 默认中文补丁未生效'

    foreach ($bundle in @('codebuddy.js', 'codebuddy-headless.js', 'codebuddy-lite-wb.mjs')) {
        $bundlePath = Join-Path $AppDir "codebuddy\node_modules\@tencent-ai\codebuddy-code\dist\$bundle"
        Assert ((Read-Utf8 $bundlePath).Contains('process.env.CODEBUDDY_GATEWAY_PASSWORD&&/^http:')) "worker 指标认证补丁未生效：$bundle"
    }

    $elfFiles = @(
        (Join-Path $AppDir 'node\bin\node'),
        (Join-Path $AppDir "codebuddy\node_modules\@lydell\node-pty-linux-$NpmCpu\prebuilds\linux-$NpmCpu\pty.node"),
        (Join-Path $AppDir "codebuddy\node_modules\@tencent-ai\codebuddy-code\vendor\ripgrep\$NpmCpu-linux\rg"),
        (Join-Path $AppDir "codebuddy\node_modules\@tencent-ai\sandbox-cli-linux-$NpmCpu\bin\sandbox-cli")
    )
    foreach ($f in $elfFiles) {
        Assert (Test-Path -LiteralPath $f -PathType Leaf) "缺少 ELF 文件 $f"
        $fs = [IO.File]::OpenRead($f)
        try {
            $buf = New-Object byte[] 20
            $read = $fs.Read($buf, 0, 20)
        } finally {
            $fs.Dispose()
        }
        $isElf = ($read -ge 20) -and ([Text.Encoding]::ASCII.GetString($buf, 1, 3) -eq 'ELF')
        Assert $isElf "不是 ELF：$f"
        $machine = [int]$buf[18] -bor ([int]$buf[19] -shl 8)
        Write-Host ("   {0}: e_machine=0x{1:x}" -f (Split-Path -Leaf $f), $machine)
        Assert ($machine -eq 0x3e) "ELF 架构不是 x86-64：$f (0x$($machine.ToString('x')))"
    }

    $manifest = Read-Utf8 (Join-Path $VerifyDir 'manifest')
    # fnpack 会把 manifest 重排成 "key<spaces>= value" 并使用 CRLF，因此允许等号两侧空白。
    Assert ($manifest -match '(?m)^[ \t]*platform[ \t]*=[ \t]*x86[ \t]*\r?$') 'manifest platform 不是 x86'
    Assert ($manifest -match "(?m)^[ \t]*version[ \t]*=[ \t]*$([regex]::Escape($Version))[ \t]*\r?$") "manifest version 与期望 $Version 不一致"
    Assert ($manifest -match '(?m)^[ \t]*appname[ \t]*=[ \t]*codebuddy[ \t]*\r?$') 'manifest appname 不正确'
} finally {
    if (Test-Path -LiteralPath $VerifyDir) { Remove-Item -LiteralPath $VerifyDir -Recurse -Force }
}

# --- 8. SHA256SUMS ---
$sumLines = @(Get-ChildItem -LiteralPath $Dist -Filter "codebuddy-$Version-*.fpk" -File |
    Sort-Object Name |
    ForEach-Object { "$(Get-Sha256 $_.FullName)  $($_.Name)" })
if ($sumLines.Count -eq 0) { Fail 'dist/ 中没有产物' }
Write-Utf8 (Join-Path $Dist 'SHA256SUMS') (($sumLines -join "`n") + "`n")
$sumLines | ForEach-Object { Write-Host $_ }

$sizeMb = [math]::Round((Get-Item -LiteralPath $Out).Length / 1MB, 1)
Write-Host "=== 完成：dist\$([IO.Path]::GetFileName($Out)) ($sizeMb MB) ==="
