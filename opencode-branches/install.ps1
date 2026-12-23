$ErrorActionPreference = "Stop"

$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$pluginsDir = Join-Path $env:USERPROFILE ".config\opencode\plugins"
$dst = Join-Path $pluginsDir "opencode-branches"

New-Item -ItemType Directory -Force -Path $dst | Out-Null

$files = @(
  "index.ts",
  "tui.tsx",
  "logic.ts",
  "web.ts",
  "package.json",
  "README.md",
  "LICENSE",
  "branchline-server.mjs",
  "start.cmd",
  "start.sh"
)
foreach ($file in $files) {
  $from = Join-Path $src $file
  if (Test-Path $from) {
    Copy-Item -LiteralPath $from -Destination (Join-Path $dst $file) -Force
  }
}

$legacyServer = Join-Path $dst "server.mjs"
if (Test-Path $legacyServer) {
  Remove-Item -LiteralPath $legacyServer -Force
}

$publicSrc = Join-Path $src "public"
$publicDst = Join-Path $dst "public"
if (Test-Path $publicDst) {
  Remove-Item -LiteralPath $publicDst -Recurse -Force
}
Copy-Item -LiteralPath $publicSrc -Destination $publicDst -Recurse -Force

Write-Host ""
Write-Host "Branchline installed to: $dst"
Write-Host "Restart OpenCode, then inside a session type:"
Write-Host "  /branches    - branch tree panel (switch sessions / light branch / open web)"
Write-Host "  /branchline  - open the Web branch map in your browser"
Write-Host ""
