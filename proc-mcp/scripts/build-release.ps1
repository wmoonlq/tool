# Build a self-contained Windows package for proc-mcp (no Python needed on target).
param(
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
if (-not $OutDir) { $OutDir = Join-Path $root "dist" }
$name = "proc-mcp-win64"
$stage = Join-Path $OutDir $name
$zipOut = Join-Path $OutDir "$name.zip"

Write-Host "[1/6] checking host Python"
$hostVer = (& python -c "import sys;print(f'{sys.version_info.major}.{sys.version_info.minor}')").Trim()
if (-not $hostVer) { throw "python not found in PATH (needed only on the build machine)" }

Write-Host "[2/6] downloading embeddable Python $hostVer.x"
$candidates = @("3.13.12", "3.13.9", "3.13.7")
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

Write-Host "[3/6] installing dependencies"
$site = Join-Path $rt "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $site | Out-Null
$pipLog = Join-Path $env:TEMP "proc-mcp-pip.log"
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

# 裁剪 stdio 路径上不会 import 的包
$trim = @(
    "jsonschema", "jsonschema_specifications", "referencing",
    "uvicorn", "PyJWT", "jwt", "python_multipart"
)
foreach ($n in $trim) {
    Get-ChildItem $site -Filter "$n*" -ErrorAction SilentlyContinue |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

# pywin32 只保留 mcp 需要的 win32/pywintypes，win32com 等整包不要
foreach ($n in @("win32com", "win32comext", "pythonwin", "bin")) {
    $p = Join-Path $site $n
    if (Test-Path $p) { Remove-Item $p -Recurse -Force }
}

Write-Host "[4/6] staging app"
$app = Join-Path $stage "app"
New-Item -ItemType Directory -Force -Path $app | Out-Null
Copy-Item (Join-Path $root "proc_mcp") $app -Recurse -Force
Get-ChildItem $app -Recurse -Include "__pycache__" -Directory | Remove-Item -Recurse -Force

$pth = Get-ChildItem $rt -Filter "python*._pth" | Select-Object -First 1
$zipLib = $pth.Name -replace "\._pth$", ".zip"
@($zipLib, ".", "Lib\site-packages", "..\app", "import site") |
    Set-Content -Path $pth.FullName -Encoding ASCII

Write-Host "[5/6] writing launchers"
@"
@echo off
"%~dp0runtime\python.exe" -m proc_mcp.cli %*
"@ | Set-Content -Path (Join-Path $stage "proc.cmd") -Encoding ASCII

@"
@echo off
"%~dp0runtime\python.exe" -m proc_mcp.server %*
"@ | Set-Content -Path (Join-Path $stage "proc-mcp.cmd") -Encoding ASCII

Copy-Item (Join-Path $root "LICENSE") $stage -Force

Write-Host "[6/6] self-test + packaging"
$log = Join-Path $env:TEMP "proc-mcp-selftest.log"
$oldEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    & (Join-Path $rt "python.exe") -c "import proc_mcp, proc_mcp.cli, proc_mcp.server, psutil, mcp" 2>&1 |
        Out-String | Set-Content $log -Encoding UTF8
    $selfExit = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $oldEap
}
if ($selfExit -ne 0) { Get-Content $log; throw "self-test failed" }
Write-Host "      self-test ok"

if (Test-Path $zipOut) { Remove-Item $zipOut -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zipOut -CompressionLevel Optimal
$size = [math]::Round((Get-Item $zipOut).Length / 1MB, 1)
Write-Host "done: $zipOut ($size MB)"
