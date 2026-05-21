#!/bin/bash
# MySQL 恢复脚本 - 从备份文件恢复
# 用法: ./restore_mysql.sh /path/to/backup.sql.gz

set -euo pipefail

if [ $# -lt 1 ]; then
  echo "用法: $0 <backup.sql.gz>"
  echo ""
  echo "可用的备份:"
  ls -lh /home/ec2-user/fba-backups/ 2>/dev/null | tail -10
  exit 1
fi

BACKUP_FILE="$1"
MYSQL_CONTAINER="${MYSQL_CONTAINER:-fba-saas-mysql-1}"
DB_NAME="fba_saas"

if [ ! -f "$BACKUP_FILE" ]; then
  echo "错: 备份文件不存在: $BACKUP_FILE" >&2
  exit 1
fi

# 读 .env 拿 MYSQL_PASSWORD
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/../.env"
if [ -f "$ENV_FILE" ]; then
  MYSQL_PASSWORD=$(grep -E '^MYSQL_PASSWORD=' "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")
fi

if [ -z "${MYSQL_PASSWORD:-}" ]; then
  echo "错: MYSQL_PASSWORD 未设置" >&2
  exit 1
fi

# 警告
echo "⚠⚠⚠ 即将恢复数据库 ${DB_NAME}"
echo "    备份文件: $BACKUP_FILE"
echo "    大小: $(du -h "$BACKUP_FILE" | cut -f1)"
echo "    现有数据将被覆盖!"
echo ""
read -p "确认恢复? (输入 yes 继续): " CONFIRM
if [ "$CONFIRM" != "yes" ]; then
  echo "已取消"
  exit 0
fi

# 验证 gzip 完整性
echo "验证备份完整性..."
if ! gzip -t "$BACKUP_FILE"; then
  echo "✗ 备份文件损坏" >&2
  exit 2
fi

# 先创建 当前数据的"安全网"备份
SAFETY_DIR="/tmp/fba-restore-safety"
mkdir -p "$SAFETY_DIR"
SAFETY_FILE="${SAFETY_DIR}/safety_${DB_NAME}_$(date +%Y%m%d_%H%M%S).sql.gz"
echo "先备份当前数据 (安全网) → ${SAFETY_FILE}"
docker exec "$MYSQL_CONTAINER" mysqldump -uroot -p"$MYSQL_PASSWORD" \
  --single-transaction --quick "$DB_NAME" 2>/dev/null | gzip > "$SAFETY_FILE"
echo "✓ 安全网已建 ($(du -h "$SAFETY_FILE" | cut -f1))"
echo ""

# 恢复
echo "开始恢复..."
gunzip -c "$BACKUP_FILE" | docker exec -i "$MYSQL_CONTAINER" mysql -uroot -p"$MYSQL_PASSWORD" "$DB_NAME"

if [ $? -eq 0 ]; then
  echo "✓ 恢复成功"
  echo ""
  echo "如果发现问题 - 可用安全网恢复:"
  echo "  $0 ${SAFETY_FILE}"
else
  echo "✗ 恢复失败 - 可用安全网恢复:" >&2
  echo "  $0 ${SAFETY_FILE}" >&2
  exit 3
fi
