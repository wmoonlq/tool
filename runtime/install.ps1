# Install the shared agent runtime (one Python for all tools).
param(
    [string]$Repo = "wmoonlq/tool",
    [string]$Tag = "runtime-latest",
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "agent-runtime"),
    [string]$ZipUrl = "",
    [switch]$Register
)

$ErrorActionPreference = "Stop"

if (-not $ZipUrl) {
    $ZipUrl = "https://github.com/$Repo/releases/download/$Tag/agent-runtime-win64.zip"
}

Write-Host "download: $ZipUrl"
$tmp = Join-Path $env:TEMP ("agent-runtime-" + [guid]::NewGuid().ToString("N") + ".zip")
if (Test-Path $ZipUrl) { Copy-Item $ZipUrl $tmp -Force }
else { Invoke-WebRequest -Uri $ZipUrl -OutFile $tmp -TimeoutSec 600 }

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

$py = Join-Path $InstallDir "python\python.exe"
if (-not (Test-Path $py)) { throw "package damaged: python\python.exe missing" }

Write-Host "`nverify:"
& $py -c "import wechat_mcp, proc_mcp, wxauto, psutil, PIL, mcp; print('tools ok')"

$cfgPath = Join-Path $env:USERPROFILE ".config\opencode\opencode.json"
$pyJson = $py -replace "\\", "/"

Write-Host @"

opencode 配置（加到 $cfgPath 的 "mcp" 里，两个工具共用同一个运行时）：

  "wechat": {
    "type": "local", "enabled": true,
    "command": ["$pyJson", "-m", "wechat_mcp.server"],
    "environment": { "PYTHONIOENCODING": "utf-8" }
  },
  "proc": {
    "type": "local", "enabled": true,
    "command": ["$pyJson", "-m", "proc_mcp.server"],
    "environment": { "PYTHONIOENCODING": "utf-8" }
  }

命令行：$InstallDir\python.cmd -m wechat_mcp.cli / -m proc_mcp.cli
"@

if ($Register) {
    if (-not (Test-Path $cfgPath)) { throw "opencode config not found: $cfgPath" }
    Copy-Item $cfgPath "$cfgPath.bak-runtime-$(Get-Date -Format yyyyMMddHHmmss)" -Force
    try { $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { throw "config is not plain JSON (comments?), please add the snippet manually" }
    if (-not $cfg.PSObject.Properties["mcp"]) {
        $cfg | Add-Member -NotePropertyName mcp -NotePropertyValue ([pscustomobject]@{})
    }
    foreach ($tool in @(
            @{ name = "wechat"; module = "wechat_mcp.server" },
            @{ name = "proc"; module = "proc_mcp.server" }
        )) {
        $entry = [pscustomobject]@{
            type        = "local"
            enabled     = $true
            command     = @($py, "-m", $tool.module)
            environment = [pscustomobject]@{ PYTHONIOENCODING = "utf-8" }
        }
        $cfg.mcp | Add-Member -NotePropertyName $tool.name -NotePropertyValue $entry -Force
    }
    $cfg | ConvertTo-Json -Depth 40 | Set-Content $cfgPath -Encoding UTF8
    Write-Host "registered wechat + proc into opencode config (backup created)." -ForegroundColor Green
}

Write-Host "`nnext: restart opencode." -ForegroundColor Cyan
