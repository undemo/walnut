# 一键构建 walnut Windows 便携版（dist\walnut.exe）。
# 下载全部走国内镜像：npmmirror（Node、pnpm、Electron）、rsproxy（crates 索引）、
# 清华 TUNA（TeX Live）、中科大 USTC（MSYS2、Rust）。
# Visual Studio Build Tools 的安装包来自微软官方地址，没有国内镜像。
# 第一次运行需要管理员权限（仅安装 VS Build Tools 时）。
# 需要手动放入的文件见下面标注“手动”的步骤，缺少时脚本会停下并给出说明。
$ErrorActionPreference = 'Stop'
# PowerShell 5.1 的进度条会明显拖慢 Invoke-WebRequest 下载，关掉。
$ProgressPreference = 'SilentlyContinue'
$LogDir = Join-Path $env:LOCALAPPDATA 'LeafBuild'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir ('build-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
Start-Transcript -Path $LogFile | Out-Null
trap {
    Write-Host ''
    Write-Host "失败：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host "完整日志：$LogFile"
    Stop-Transcript | Out-Null
    Read-Host '按回车关闭窗口' | Out-Null
    exit 1
}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$Base = Join-Path $env:LOCALAPPDATA 'LeafBuild'
$Tools = Join-Path $Base 'tools'
$Stage = Join-Path $Base ('stage-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $Tools | Out-Null

$NodeVersion = '24.12.0'
$PnpmVersion = '10.25.0'
$RustVersion = '1.95.0'
$TectonicVersion = '0.17.0'
$TexRepo = 'https://mirrors.tuna.tsinghua.edu.cn/CTAN/systems/texlive/tlnet'
$Msys2Repo = 'https://mirrors.ustc.edu.cn/msys2'

# 镜像环境变量：npm、Electron 下载、electron-builder 二进制、Rust
$env:npm_config_registry = 'https://registry.npmmirror.com'
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'

function Step([string]$Text) {
    Write-Host ''
    Write-Host "== $Text" -ForegroundColor Cyan
}

function Fetch([string]$Url, [string]$Dest) {
    Write-Host "下载 $Url"
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Dest
}

function FetchFirst([string[]]$Urls, [string]$Dest) {
    foreach ($u in $Urls) {
        try {
            Fetch $u $Dest
            return
        } catch {
            Write-Host "  失败：$($_.Exception.Message)，换下一个镜像"
        }
    }
    throw "所有镜像都失败：$($Urls -join '  ')"
}

function FetchTexLive([string]$Dest) {
    $roots = @(
        'https://mirrors.tuna.tsinghua.edu.cn/CTAN/systems/texlive/tlnet',
        'https://mirrors.cloud.tencent.com/CTAN/systems/texlive/tlnet',
        'https://mirror.sjtu.edu.cn/ctan/systems/texlive/tlnet',
        'https://mirrors.aliyun.com/CTAN/systems/texlive/tlnet',
        'https://mirrors.ustc.edu.cn/CTAN/systems/texlive/tlnet')
    $uas = @($null, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36')
    foreach ($root in $roots) {
        foreach ($ua in $uas) {
            try {
                Write-Host "下载 $root/install-tl.zip"
                if ($ua) {
                    Invoke-WebRequest -UseBasicParsing -UserAgent $ua -Uri "$root/install-tl.zip" -OutFile $Dest
                } else {
                    Invoke-WebRequest -UseBasicParsing -Uri "$root/install-tl.zip" -OutFile $Dest
                }
                return $root
            } catch {
                Write-Host "  失败：$($_.Exception.Message)，换下一个"
            }
        }
    }
    throw 'TeX Live 安装器在所有镜像上都下载失败'
}

function Require-Admin {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw '安装 Visual Studio Build Tools 需要管理员权限。请右键 build-all.bat，选择“以管理员身份运行”。'
    }
}

# 1. Node 24.12.0（x64），校验官方摘要
Step "1/8 Node $NodeVersion"
$NodeName = "node-v$NodeVersion-win-x64"
$NodeDir = Join-Path $Tools $NodeName
if (-not (Test-Path (Join-Path $NodeDir 'node.exe'))) {
    $zipName = "$NodeName.zip"
    $zip = Join-Path $Tools $zipName
    Fetch "https://registry.npmmirror.com/-/binary/node/v$NodeVersion/$zipName" $zip
    $sums = (Invoke-WebRequest -UseBasicParsing -Uri "https://npmmirror.com/mirrors/node/v$NodeVersion/SHASUMS256.txt").Content
    $line = ($sums -split "`n") | Where-Object { $_ -match "\s$([regex]::Escape($zipName))\s*$" } | Select-Object -First 1
    if (-not $line) { throw "SHASUMS256.txt 中找不到 $zipName" }
    $expected = ($line.Trim() -split '\s+')[0]
    $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
    if ($actual -ne $expected) { throw "Node 压缩包摘要不符：期望 $expected，实际 $actual" }
    Expand-Archive -Path $zip -DestinationPath $Tools -Force
}
$env:Path = "$NodeDir;$env:Path"

# 2. pnpm（装进 Node 目录，build-windows.mjs 通过 pnpm.cmd 调用）
Step "2/8 pnpm $PnpmVersion"
& npm.cmd install -g "pnpm@$PnpmVersion"
if ($LASTEXITCODE -ne 0) { throw 'pnpm 安装失败' }

# 3. Rust（MSVC 目标）与 crates 国内索引，rustup 与工具链各自多镜像依次尝试
Step "3/8 Rust $RustVersion（MSVC）"
$CargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
$rustupExe = Join-Path $CargoBin 'rustup.exe'
if (-not (Test-Path $rustupExe)) {
    $init = Join-Path $Tools 'rustup-init.exe'
    $initUrls = @(
        'https://mirrors.tuna.tsinghua.edu.cn/rustup/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe',
        'https://rsproxy.cn/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe',
        'https://mirrors.aliyun.com/rustup/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe',
        'https://mirrors.ustc.edu.cn/rust-static/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe')
    FetchFirst $initUrls $init
    & $init -y --default-toolchain none --profile minimal
    if ($LASTEXITCODE -ne 0) { throw 'rustup 安装失败' }
}
$env:Path = "$CargoBin;$env:Path"
$installed = $false
foreach ($dist in @('https://mirrors.ustc.edu.cn/rust-static', 'https://rsproxy.cn', 'https://mirrors.tuna.tsinghua.edu.cn/rustup')) {
    $env:RUSTUP_DIST_SERVER = $dist
    Write-Host "安装 Rust ${RustVersion}，镜像：$dist"
    & $rustupExe toolchain install $RustVersion --profile minimal
    if ($LASTEXITCODE -eq 0) { $installed = $true; break }
    Write-Host '  该镜像失败，换下一个'
}
if (-not $installed) { throw 'Rust 工具链在所有镜像上都安装失败' }
& $rustupExe default $RustVersion
$CargoCfg = Join-Path $env:USERPROFILE '.cargo\config.toml'
if (-not (Test-Path $CargoCfg)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $CargoCfg) | Out-Null
    Set-Content -Encoding ASCII -Path $CargoCfg -Value @(
        '[source.crates-io]',
        'replace-with = "rsproxy-sparse"',
        '[source.rsproxy-sparse]',
        'registry = "sparse+https://rsproxy.cn/index/"')
}

# 4. MSVC 与 Windows SDK（微软官方安装包，需要管理员）
Step '4/8 MSVC 与 Windows SDK'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$msvc = ''
if (Test-Path $vswhere) {
    $msvc = & $vswhere -products '*' -latest -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
}
if (-not $msvc) {
    Require-Admin
    while (Get-Process -Name 'vs_BuildTools', 'vs_installer' -ErrorAction SilentlyContinue) {
        Write-Host '已有 Visual Studio 安装程序在运行，等待它结束（可在任务管理器里查看）...'
        Start-Sleep -Seconds 20
    }
    $vs = Join-Path $Tools 'vs_BuildTools.exe'
    if (-not (Test-Path $vs)) { Fetch 'https://aka.ms/vs/17/release/vs_BuildTools.exe' $vs }
    & $vs --quiet --wait --norestart --nocache --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended
    if ($LASTEXITCODE -notin 0, 3010) { throw "VS Build Tools 安装失败，退出码 $LASTEXITCODE" }
}

# 5. TeX Live 便携版（清华镜像，当前版本；不是此前锁定的 2022 版）
Step '5/8 TeX Live 便携版'
$TexDir = Join-Path $Tools 'texlive'
if (-not (Test-Path (Join-Path $TexDir 'bin'))) {
    $tl = Join-Path $Tools 'install-tl.zip'
    $TexRepo = FetchTexLive $tl
    Expand-Archive -Path $tl -DestinationPath $Tools -Force
    $inst = Get-ChildItem -Path $Tools -Directory -Filter 'install-tl-*' | Select-Object -First 1
    $db = (Invoke-WebRequest -UseBasicParsing -Uri "$TexRepo/tlpkg/texlive.tlpdb").Content
    $wanted = @('collection-xetex', 'collection-langchinese', 'collection-publishers', 'collection-fontsrecommended', 'collection-latexrecommended', 'collection-latexextra', 'collection-bibtexextra', 'collection-science', 'collection-plaingeneric')
    $collections = @($wanted | Where-Object { [regex]::IsMatch($db, "(?m)^name $([regex]::Escape($_))\s*$") })
    $missing = @($wanted | Where-Object { $collections -notcontains $_ })
    if ($missing.Count -gt 0) { Write-Host "此镜像的 TeX Live 中不存在，已跳过：$($missing -join ', ')" }
    $profile = Join-Path $Tools 'leaf-texlive.profile'
    $lines = @('selected_scheme scheme-basic') + @($collections | ForEach-Object { "$_ 1" }) + @('instopt_portable 1', 'tlpdbopt_install_docfiles 0', 'tlpdbopt_install_srcfiles 0', "TEXDIR $TexDir")
    Set-Content -Encoding ASCII -Path $profile -Value $lines
    & (Join-Path $inst.FullName 'install-tl-windows.bat') -no-gui -portable -profile $profile -repository $TexRepo
    if (-not (Test-Path (Join-Path $TexDir 'bin'))) { throw 'TeX Live 安装失败，请看上面 install-tl 的输出' }
}
$kpse = Get-ChildItem -Path (Join-Path $TexDir 'bin') -Recurse -Filter kpsewhich.exe | Select-Object -First 1
$biber = Get-ChildItem -Path (Join-Path $TexDir 'bin') -Recurse -Filter biber.exe | Select-Object -First 1
if (-not $biber) {
    $tlmgr = Get-ChildItem -Path (Join-Path $TexDir 'bin') -Recurse -Filter tlmgr.bat | Select-Object -First 1
    if ($tlmgr) {
        Write-Host '缺少 biber.exe，用 tlmgr 补装 biber 包'
        & $tlmgr.FullName install biber
        $biber = Get-ChildItem -Path (Join-Path $TexDir 'bin') -Recurse -Filter biber.exe | Select-Object -First 1
    }
}
if (-not $kpse -or -not $biber) { throw "TeX Live 安装后缺少：kpsewhich.exe=$([bool]$kpse)，biber.exe=$([bool]$biber)" }
$env:LEAF_TEXLIVE_DIR = $TexDir
$env:LEAF_KPSEWHICH = $kpse.FullName
$BiberDir = Join-Path $Tools 'biber'
New-Item -ItemType Directory -Force -Path $BiberDir | Out-Null
Copy-Item -Force -Path $biber.FullName -Destination (Join-Path $BiberDir 'biber.exe')

# 6. Tectonic 0.17.0 预编译包（官方 Windows 版）。源码编译在 MSVC 下缺 pkg-config 和 libpng，不走源码。
Step "6/8 Tectonic $TectonicVersion"
$TecDir = Join-Path $Tools 'tectonic'
if (-not (Test-Path (Join-Path $TecDir 'tectonic.exe'))) {
    New-Item -ItemType Directory -Force -Path $TecDir | Out-Null
    $tz = Join-Path $Tools 'tectonic.zip'
    $tecUrl = 'https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-pc-windows-msvc.zip'
    FetchFirst @("https://ghfast.top/$tecUrl", "https://gh-proxy.com/$tecUrl", $tecUrl) $tz
    Expand-Archive -Path $tz -DestinationPath $TecDir -Force
    if (-not (Test-Path (Join-Path $TecDir 'tectonic.exe'))) { throw 'Tectonic 压缩包里没有 tectonic.exe' }
}

# 7. mutool（手动）：国内 MSYS2 镜像没有 mutool.exe，只有 libmupdf
Step '7/8 mutool（手动）'
$MutoolDir = Join-Path $Tools 'mupdf'
if (-not (Test-Path (Join-Path $MutoolDir 'mutool.exe'))) {
    throw "缺少 $MutoolDir\mutool.exe。国内 MSYS2 镜像没有 mutool 可执行文件。请把 MuPDF 1.28.7 的 mutool.exe 及其 DLL 放入该目录后重新运行。"
}

# 8. 实时引擎（MSYS2 UCRT64，手动安装 MSYS2 后自动装包并编译），再打包
Step '8/8 实时引擎与打包'
$msys = 'C:\msys64'
if (-not (Test-Path (Join-Path $msys 'ucrt64\bin'))) {
    throw "缺少 MSYS2。请从 $Msys2Repo/distrib/x86_64/ 下载 msys2-x86_64 安装包，安装到 C:\msys64 后重新运行。"
}
$bash = Join-Path $msys 'usr\bin\bash.exe'
Set-Content -Encoding ASCII -Path (Join-Path $msys 'etc\pacman.d\mirrorlist.ucrt64') -Value @(
    'Server = https://mirrors.ustc.edu.cn/msys2/mingw/ucrt64/',
    'Server = https://mirrors.tuna.tsinghua.edu.cn/msys2/mingw/ucrt64/')
Set-Content -Encoding ASCII -Path (Join-Path $msys 'etc\pacman.d\mirrorlist.msys') -Value @(
    'Server = https://mirrors.ustc.edu.cn/msys2/msys/$arch',
    'Server = https://mirrors.tuna.tsinghua.edu.cn/msys2/msys/$arch')
$pkgs = @('make', 'mingw-w64-ucrt-x86_64-gcc', 'mingw-w64-ucrt-x86_64-binutils', 'mingw-w64-ucrt-x86_64-pkgconf',
    'mingw-w64-ucrt-x86_64-freetype', 'mingw-w64-ucrt-x86_64-harfbuzz', 'mingw-w64-ucrt-x86_64-graphite2',
    'mingw-w64-ucrt-x86_64-fontconfig', 'mingw-w64-ucrt-x86_64-libpng', 'mingw-w64-ucrt-x86_64-icu',
    'mingw-w64-ucrt-x86_64-SDL2', 'mingw-w64-ucrt-x86_64-libmupdf', 'mingw-w64-ucrt-x86_64-xxhash',
    'mingw-w64-ucrt-x86_64-zlib', 'mingw-w64-ucrt-x86_64-winpthreads')
& $bash -lc "pacman -Sy --needed --noconfirm $($pkgs -join ' ')"
if ($LASTEXITCODE -ne 0) { throw 'MSYS2 装包失败。请看上面的 pacman 输出，包名可能与镜像不一致。' }

$LiveDir = Join-Path $Base 'live'
$repoMsys = (& $bash -lc "cygpath -u '$Root'").Trim()
$liveMsys = (& $bash -lc "cygpath -u '$LiveDir'").Trim()
& $bash -lc "cd '$repoMsys' && LEAF_LIVE_DIR='$liveMsys' bash crates/leaf-tex/texpresso/build-windows"
if ($LASTEXITCODE -ne 0) { throw '实时引擎编译失败' }

$env:LEAF_LIVE_DIR = $LiveDir
$env:LEAF_TOOLS_DIR = $Tools
$env:LEAF_UCRT_BIN = Join-Path $msys 'ucrt64\bin'
$env:LEAF_OBJDUMP = Join-Path $env:LEAF_UCRT_BIN 'objdump.exe'

Push-Location $Root
try {
    & node scripts/build-windows.mjs $Stage
    if ($LASTEXITCODE -ne 0) { throw '构建失败，请看上面的输出' }
} finally {
    Pop-Location
}

Write-Host ''
Write-Host "完成。成品：$(Join-Path $Root 'dist\walnut.exe')" -ForegroundColor Green
Stop-Transcript | Out-Null
Read-Host '按回车关闭窗口' | Out-Null
