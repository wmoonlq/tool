# 开发者安装（目标机已有 Python 时使用；只有 opencode 的机器请用 install.ps1 的绿色包）
param(
    [string]$VenvDir = ".venv"
)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

Write-Host "create venv: $VenvDir"
python -m venv (Join-Path $root $VenvDir)
$py = Join-Path $root "$VenvDir\Scripts\python.exe"

Write-Host "install deps"
& $py -m pip install --quiet --upgrade pip
& $py -m pip install --quiet -r (Join-Path $root "requirements.txt")
& $py -m pip install --quiet --no-build-isolation (Join-Path $root "vendor\wxauto")

Write-Host "install package (editable)"
& $py -m pip install --quiet --no-build-isolation -e $root

Write-Host "self-test"
& $py -m wechat_mcp.cli --json status

Write-Host @"

done.
  CLI : $root\$VenvDir\Scripts\wx.exe
  MCP : command = ["$($py -replace '\\','/')", "-m", "wechat_mcp.server"]
"@
