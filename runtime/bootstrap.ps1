# Build the shared agent runtime: one Python + common deps, tools as thin folders.
param(
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent          # repo root
if (-not $OutDir) { $OutDir = Join-Path $PSScriptRoot "dist" }
$name = "agent-runtime-win64"
$stage = Join-Path $OutDir $name
$zipOut = Join-Path $OutDir "$name.zip"

Write-Host "[1/6] host python"
$hostVer = (& python -c "import sys;print(f'{sys.version_info.major}.{sys.version_info.minor}')").Trim()
if (-not $hostVer) { throw "python not found in PATH (build machine only)" }

Write-Host "[2/6] embeddable python $hostVer.x"
$candidates = @("3.13.12", "3.13.9", "3.13.7")
$cacheZip = $null
foreach ($v in $candidates) {
    if (-not $v.StartsWith($hostVer + ".")) { continue }
    $tmp = Join-Path $env:TEMP "python-$v-embed-amd64.zip"
    try {
        if (-not (Test-Path $tmp)) {
            Invoke-WebRequest -Uri "https://www.python.org/ftp/python/$v/python-$v-embed-amd64.zip" -OutFile $tmp -TimeoutSec 180
        }
        $cacheZip = $tmp
        break
    } catch { Write-Host "      $v unavailable" }
}
if (-not $cacheZip) { throw "no embeddable python for $hostVer" }

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
$py = Join-Path $stage "python"
Expand-Archive -Path $cacheZip -DestinationPath $py -Force

Write-Host "[3/6] shared dependencies"
$site = Join-Path $py "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $site | Out-Null
$pipLog = Join-Path $env:TEMP "agent-runtime-pip.log"
$oldEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    & python -m pip install --quiet --upgrade --target $site -r (Join-Path $PSScriptRoot "requirements.txt") 2>&1 |
        Out-String | Set-Content $pipLog -Encoding UTF8
    $pipExit = $LASTEXITCODE
} finally { $ErrorActionPreference = $oldEap }
if ($pipExit -ne 0) { Get-Content $pipLog; throw "pip install failed" }

# trim packages not needed on the stdio path
foreach ($n in @("jsonschema", "jsonschema_specifications", "referencing", "uvicorn", "PyJWT", "jwt", "python_multipart")) {
    Get-ChildItem $site -Filter "$n*" -ErrorAction SilentlyContinue |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}
foreach ($n in @("win32comext", "bin")) {
    $p = Join-Path $site $n
    if (Test-Path $p) { Remove-Item $p -Recurse -Force }
}

Copy-Item (Join-Path $root "wechat-mcp\vendor\wxauto\wxauto") (Join-Path $site "wxauto") -Recurse -Force
Copy-Item (Join-Path $PSScriptRoot "sitecustomize.py") $site -Force

Write-Host "[4/6] tools"
$tools = Join-Path $stage "tools"
New-Item -ItemType Directory -Force -Path (Join-Path $tools "wechat-mcp"), (Join-Path $tools "proc-mcp"), (Join-Path $tools "msg-mcp"), (Join-Path $tools "app-launcher"), (Join-Path $tools "desk-cli") | Out-Null
Copy-Item (Join-Path $root "wechat-mcp\wechat_mcp") (Join-Path $tools "wechat-mcp") -Recurse -Force
Copy-Item (Join-Path $root "proc-mcp\proc_mcp") (Join-Path $tools "proc-mcp") -Recurse -Force
Copy-Item (Join-Path $root "msg-mcp\msg_mcp") (Join-Path $tools "msg-mcp") -Recurse -Force
Copy-Item (Join-Path $root "app-launcher\app_launcher") (Join-Path $tools "app-launcher") -Recurse -Force
Copy-Item (Join-Path $root "desk-cli\desk") (Join-Path $tools "desk-cli") -Recurse -Force
Get-ChildItem $tools -Recurse -Include "__pycache__" -Directory | Remove-Item -Recurse -Force

$pth = Get-ChildItem $py -Filter "python*._pth" | Select-Object -First 1
$zipLib = $pth.Name -replace "\._pth$", ".zip"
@($zipLib, ".", "Lib\site-packages", "import site") | Set-Content -Path $pth.FullName -Encoding ASCII

Write-Host "[5/6] launchers"
@"
@echo off
"%~dp0python\python.exe" %*
"@ | Set-Content -Path (Join-Path $stage "python.cmd") -Encoding ASCII

@"
@echo off
"%~dp0python\python.exe" -m wechat_mcp.cli %*
"@ | Set-Content -Path (Join-Path $stage "wx.cmd") -Encoding ASCII

@"
@echo off
"%~dp0python\python.exe" -m proc_mcp.cli %*
"@ | Set-Content -Path (Join-Path $stage "proc.cmd") -Encoding ASCII

@"
@echo off
"%~dp0python\python.exe" -m app_launcher.cli %*
"@ | Set-Content -Path (Join-Path $stage "app.cmd") -Encoding ASCII

@"
@echo off
"%~dp0python\python.exe" -m desk.see %*
"@ | Set-Content -Path (Join-Path $stage "see.cmd") -Encoding ASCII

@"
@echo off
"%~dp0python\python.exe" -m desk.hit %*
"@ | Set-Content -Path (Join-Path $stage "hit.cmd") -Encoding ASCII

@"
@echo off
"%~dp0python\python.exe" -m msg_mcp.cli %*
"@ | Set-Content -Path (Join-Path $stage "msg.cmd") -Encoding ASCII

Copy-Item (Join-Path $root "wechat-mcp\LICENSE") (Join-Path $stage "LICENSE") -Force

Write-Host "[6/6] self-test + packaging"
$log = Join-Path $env:TEMP "agent-runtime-selftest.log"
$oldEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    & (Join-Path $py "python.exe") -c "import wechat_mcp, proc_mcp, msg_mcp, app_launcher, desk, wxauto, psutil, mcp, PIL; print('ok')" 2>&1 |
        Out-String | Set-Content $log -Encoding UTF8
    $selfExit = $LASTEXITCODE
} finally { $ErrorActionPreference = $oldEap }
if ($selfExit -ne 0) { Get-Content $log; throw "self-test failed" }
Write-Host "      self-test ok"

if (Test-Path $zipOut) { Remove-Item $zipOut -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zipOut -CompressionLevel Optimal
$size = [math]::Round((Get-Item $zipOut).Length / 1MB, 1)
Write-Host "done: $zipOut ($size MB)"
