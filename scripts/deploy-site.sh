#!/usr/bin/env bash
# 把官网（site/）同步到你的服务器。
#
# 用法：
#   bash scripts/deploy-site.sh root@1.2.3.4 /var/www/deskstation
#   bash scripts/deploy-site.sh root@1.2.3.4 /var/www/deskstation --dry-run
#
# 依赖：本机有 rsync + ssh（Windows 上可用 Git Bash 或 WSL；
#      没有 rsync 时脚本会自动退回 scp 整目录覆盖）。
#
# 行为：
#   · --delete 让服务器上的文件与本地 site/ 完全一致（多出来的旧文件会被删）
#   · 只动你指定的目录，不碰服务器上其它东西
set -euo pipefail

TARGET="${1:-}"
DEST="${2:-}"
shift 2 2>/dev/null || true
EXTRA="$*"

if [ -z "$TARGET" ] || [ -z "$DEST" ]; then
  echo "用法: bash scripts/deploy-site.sh <user@host> <远程目录> [--dry-run]"
  echo "例如: bash scripts/deploy-site.sh root@1.2.3.4 /var/www/deskstation"
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/site"

if [ ! -f "$SRC/index.html" ]; then
  echo "✗ 找不到 $SRC/index.html —— 请在项目根目录执行"
  exit 1
fi

echo "→ 源目录: $SRC"
echo "→ 目标  : $TARGET:$DEST"

# 先在服务器上建目录
ssh "$TARGET" "mkdir -p '$DEST'"

if command -v rsync >/dev/null 2>&1; then
  echo "→ 使用 rsync 同步（--delete：多余文件会被移除）"
  # shellcheck disable=SC2086
  rsync -avz --delete $EXTRA "$SRC/" "$TARGET:$DEST/"
else
  echo "→ 本机没有 rsync，改用 scp 覆盖"
  if [ -n "$EXTRA" ]; then
    echo "  (scp 模式不支持 $EXTRA，已忽略)"
  fi
  scp -r "$SRC"/* "$TARGET:$DEST/"
fi

echo "→ 修权限（www-data 需要能读）"
ssh "$TARGET" "chown -R www-data:www-data '$DEST' 2>/dev/null || true; chmod -R a+rX '$DEST'"

echo "→ 检查 Nginx 配置并重载"
ssh "$TARGET" "nginx -t && systemctl reload nginx" || echo "  (服务器上没装 Nginx 或没权限，可忽略)"

echo "✓ 完成。浏览器 Ctrl+F5 强刷看看效果。"
