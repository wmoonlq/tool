# One-shot installer for machines that only have opencode (no Python, no pip, no git).
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -Register
param(
    [string]$Repo = "wmoonlq/tool",
    [string]$Tag = "wechat-mcp-latest",
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "wechat-mcp"),
    [string]$ZipUrl = "",
    [switch]$Register
)

$ErrorActionPreference = "Stop"

if (-not $ZipUrl) {
    $ZipUrl = "https://github.com/$Repo/releases/download/$Tag/wechat-mcp-win64.zip"
}

Write-Host "download: $ZipUrl"
$tmp = Join-Path $env:TEMP ("wechat-mcp-" + [guid]::NewGuid().ToString("N") + ".zip")
if (Test-Path $ZipUrl) {
    Copy-Item $ZipUrl $tmp -Force
} else {
    Invoke-WebRequest -Uri $ZipUrl -OutFile $tmp -TimeoutSec 600
}

Write-Host "install to: $InstallDir"
function Get-BusyProcesses([string]$dir) {
    Get-Process -ErrorAction SilentlyContinue | Where-Object {
        try { $_.Path -and $_.Path.StartsWith($dir, "OrdinalIgnoreCase") } catch { $false }
    }
}

if (Test-Path $InstallDir) {
    $busy = Get-BusyProcesses $InstallDir
    if ($busy) {
        $names = ($busy | Select-Object -ExpandProperty ProcessName -Unique) -join ", "
        throw "目录正在被占用（$names）。请先完全退出 opencode，再重新运行 install.ps1。"
    }
    Remove-Item $InstallDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Expand-Archive -Path $tmp -DestinationPath $InstallDir -Force
Remove-Item $tmp -Force

$py = Join-Path $InstallDir "runtime\python.exe"
$wx = Join-Path $InstallDir "wx.cmd"
if (-not (Test-Path $py)) { throw "package damaged: runtime\python.exe missing" }

Write-Host "`nverify:"
& $py -m wechat_mcp.cli --json status
if ($LASTEXITCODE -ne 0) {
    Write-Host "warning: WeChat is not reachable yet (start and log in to PC WeChat 3.9.x)" -ForegroundColor Yellow
}

$cfgPath = Join-Path $env:USERPROFILE ".config\opencode\opencode.json"
$mcpCommand = @(
    ($py -replace "\\", "/"),
    "-m",
    "wechat_mcp.server"
) | ConvertTo-Json -Compress

Write-Host @"

opencode 配置片段（加到 $cfgPath 的 "mcp" 里）：

  "wechat": {
    "type": "local",
    "enabled": true,
    "command": $(($mcpCommand -replace '\s+', ' ')),
    "environment": { "PYTHONIOENCODING": "utf-8" }
  }

命令行入口：$wx
"@

if ($Register) {
    if (-not (Test-Path $cfgPath)) { throw "opencode config not found: $cfgPath" }
    Copy-Item $cfgPath "$cfgPath.bak-wechat-$(Get-Date -Format yyyyMMddHHmmss)" -Force
    try {
        $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        throw "config is not plain JSON (comments?), please add the snippet manually"
    }
    if (-not $cfg.PSObject.Properties["mcp"]) {
        $cfg | Add-Member -NotePropertyName mcp -NotePropertyValue ([pscustomobject]@{})
    }
    $entry = [pscustomobject]@{
        type        = "local"
        enabled     = $true
        command     = @($py, "-m", "wechat_mcp.server")
        environment = [pscustomobject]@{ PYTHONIOENCODING = "utf-8" }
    }
    $cfg.mcp | Add-Member -NotePropertyName wechat -NotePropertyValue $entry -Force
    $cfg | ConvertTo-Json -Depth 40 | Set-Content $cfgPath -Encoding UTF8
    Write-Host "registered into opencode config (backup created). restart opencode to load it." -ForegroundColor Green
}

Write-Host "`nnext steps:" -ForegroundColor Cyan
Write-Host "  1. PC WeChat 3.9.x must be running and logged in"
Write-Host "  2. add the snippet above to opencode.json (or rerun with -Register)"
Write-Host "  3. restart opencode, then ask: 给文件传输助手发条消息测试"
