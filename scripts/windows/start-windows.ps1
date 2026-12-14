param([string]$Entry)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$Library = if ($env:WALNUT_LIBRARY) { $env:WALNUT_LIBRARY } else { "$env:USERPROFILE\Documents\walnut" }
[IO.Directory]::CreateDirectory($Library) | Out-Null

$env:LEAF_HOST = '127.0.0.1'
$env:LEAF_PORT = '0'
$env:LEAF_NATIVE_PATH = "$PSScriptRoot\native\leaf.node"
$env:LEAF_WEB_DIR = "$PSScriptRoot\web"
$env:LEAF_TECTONIC = "$PSScriptRoot\tools\tectonic\tectonic.exe"
$env:LEAF_MUTOOL = "$PSScriptRoot\tools\mupdf\mutool.exe"
$env:Path = "$PSScriptRoot\tools\biber;$env:Path"
$env:XDG_CACHE_HOME = "$env:LOCALAPPDATA\Leaf\cache"

function Open-Walnut($Url) {
    try {
        $Page = Invoke-WebRequest -Uri $Url -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 30
        if ($Page.StatusCode -eq 200 -and $Page.Headers['Content-Type'] -like 'text/html*') {
            Start-Process -FilePath $Url
            return
        }
    } catch {
        Write-Warning $_.Exception.Message
    }
    Write-Warning "请在浏览器中手动打开 $Url"
}

Write-Host "正在启动 walnut，论文库位于 $Library"
Write-Host '请在此窗口输入 exit 并回车，等待保存后再关闭。'

# 服务开始监听后输出完整地址。只读取标准输出，键盘输入留给 Node。
& "$PSScriptRoot\runtime\node.exe" $Entry $Library | ForEach-Object {
    Write-Host $_
    if ($_ -match '^http://127\.0\.0\.1:\d+/\?token=\S+$') {
        Open-Walnut $_
    }
}
exit $LASTEXITCODE
