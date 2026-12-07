# Build a self-contained Windows package: no Python required on the target machine.
#   .\build-release.ps1
# Output: dist\wechat-mcp-win64.zip
param(
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
if (-not $OutDir) { $OutDir = Join-Path $root "dist" }
$name = "wechat-mcp-win64"
$stage = Join-Path $OutDir $name
$zipOut = Join-Path $OutDir "$name.zip"

Write-Host "[1/6] checking host Python"
$hostVer = (& python -c "import sys;print(f'{sys.version_info.major}.{sys.version_info.minor}')").Trim()
if (-not $hostVer) { throw "python not found in PATH (needed only on the build machine)" }
Write-Host "      host python $hostVer"

Write-Host "[2/6] downloading embeddable Python $hostVer.x"
$candidates = @("3.13.12", "3.13.9", "3.13.7", "3.12.10")
$embedVersion = $null
$cacheZip = $null
foreach ($v in $candidates) {
    if (-not $v.StartsWith($hostVer + ".")) { continue }
    $url = "https://www.python.org/ftp/python/$v/python-$v-embed-amd64.zip"
    $tmp = Join-Path $env:TEMP "python-$v-embed-amd64.zip"
    try {
        if (-not (Test-Path $tmp)) { Invoke-WebRequest -Uri $url -OutFile $tmp -TimeoutSec 180 }
        $embedVersion = $v
        $cacheZip = $tmp
        break
    } catch {
        Write-Host "      $v not available, trying next"
    }
}
if (-not $embedVersion) { throw "no embeddable Python found matching $hostVer" }

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
$rt = Join-Path $stage "runtime"
Expand-Archive -Path $cacheZip -DestinationPath $rt -Force

Write-Host "[3/6] installing dependencies into runtime"
$site = Join-Path $rt "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $site | Out-Null
$pipLog = Join-Path $env:TEMP "wechat-mcp-pip.log"
$oldEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    & python -m pip install --quiet --upgrade --target $site -r (Join-Path $root "requirements.txt") 2>&1 |
        Out-String | Set-Content $pipLog -Encoding UTF8
    $pipExit = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $oldEap
}
if ($pipExit -ne 0) { Get-Content $pipLog; throw "pip install failed" }

# wxauto is not on PyPI anymore: ship the vendored source as-is.
Copy-Item (Join-Path $root "vendor\wxauto\wxauto") (Join-Path $site "wxauto") -Recurse -Force

# 裁剪：这些包在 stdio 路径上完全没被 import（已用 import/端到端验证过）
$trim = @(
    "win32com", "win32comext", "pythonwin", "bin",
    "jsonschema", "jsonschema_specifications", "referencing",
    "uvicorn", "PyJWT", "jwt", "python_multipart"
)
foreach ($name in $trim) {
    Get-ChildItem $site -Filter "$name*" -ErrorAction SilentlyContinue |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "[4/6] staging app + runtime path"
$app = Join-Path $stage "app"
New-Item -ItemType Directory -Force -Path $app | Out-Null
Copy-Item (Join-Path $root "wechat_mcp") $app -Recurse -Force
Get-ChildItem $app -Recurse -Include "__pycache__" -Directory | Remove-Item -Recurse -Force

$pth = Get-ChildItem $rt -Filter "python*._pth" | Select-Object -First 1
$zipLib = $pth.Name -replace "\._pth$", ".zip"
@(
    $zipLib
    "."
    "Lib\site-packages"
    "..\app"
    "import site"
) | Set-Content -Path $pth.FullName -Encoding ASCII

Write-Host "[5/6] writing launchers"
$cmd = @"
@echo off
"%~dp0runtime\python.exe" -m wechat_mcp.cli %*
"@
Set-Content -Path (Join-Path $stage "wx.cmd") -Value $cmd -Encoding ASCII

$cmd = @"
@echo off
"%~dp0runtime\python.exe" -m wechat_mcp.server %*
"@
Set-Content -Path (Join-Path $stage "wechat-mcp.cmd") -Value $cmd -Encoding ASCII

Copy-Item (Join-Path $root "LICENSE") $stage -Force
Copy-Item (Join-Path $root "NOTICE") $stage -Force
Copy-Item (Join-Path $root "examples\opencode.json") $stage -Force

Write-Host "[6/6] self-test + packaging"
# 只验证运行时与依赖可导入；CI 上没有微信，不能做连接测试
$log = Join-Path $env:TEMP "wechat-mcp-selftest.log"
$oldEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $code = 'import wechat_mcp, wechat_mcp.cli, wechat_mcp.server, wxauto, mcp, PIL, win32gui, comtypes'
    & (Join-Path $rt "python.exe") -c $code 2>&1 | Out-String | Set-Content $log -Encoding UTF8
    $selfExit = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $oldEap
}
if ($selfExit -ne 0) {
    Get-Content $log
    throw "self-test failed"
}
Write-Host "      self-test ok"

if (Test-Path $zipOut) { Remove-Item $zipOut -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zipOut -CompressionLevel Optimal
$size = [math]::Round((Get-Item $zipOut).Length / 1MB, 1)
Write-Host "done: $zipOut ($size MB)"
