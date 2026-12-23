#!/usr/bin/env sh
cd "$(dirname "$0")" || exit 1
if command -v bun >/dev/null 2>&1; then
  exec bun branchline-server.mjs "$@"
fi
if command -v node >/dev/null 2>&1; then
  exec node branchline-server.mjs "$@"
fi
echo "[Branchline] 需要安装 Bun 或 Node.js 18+。"
exit 1
