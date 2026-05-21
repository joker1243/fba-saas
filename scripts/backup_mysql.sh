#!/bin/bash
# MySQL 自动备份脚本
# 用法: 加 cron - 每天凌晨 1:30 跑 (cron 同步前 - 备份是干净数据)
# crontab:
#   30 1 * * * /home/ec2-user/fba-saas/scripts/backup_mysql.sh >> /var/log/fba-backup.log 2>&1

set -euo pipefail

# 配置
BACKUP_DIR="${BACKUP_DIR:-/home/ec2-user/fba-backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
MYSQL_CONTAINER="${MYSQL_CONTAINER:-fba-saas-mysql-1}"
DB_NAME="fba_saas"

# 读取 .env (相对脚本目录)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/../.env"
if [ -f "$ENV_FILE" ]; then
  # 安全读取 MYSQL_PASSWORD
  MYSQL_PASSWORD=$(grep -E '^MYSQL_PASSWORD=' "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")
fi

if [ -z "${MYSQL_PASSWORD:-}" ]; then
  echo "[$(date '+%F %T')] ERROR: MYSQL_PASSWORD 未设置" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

TS=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="${BACKUP_DIR}/${DB_NAME}_${TS}.sql.gz"
TEMP_FILE="${BACKUP_FILE}.tmp"

echo "[$(date '+%F %T')] 开始备份 ${DB_NAME} → ${BACKUP_FILE}"

# 备份 - 用 --single-transaction 不锁表 + --quick 流式输出
if docker exec "$MYSQL_CONTAINER" mysqldump \
  -uroot -p"$MYSQL_PASSWORD" \
  --single-transaction --quick --routines --triggers \
  --default-character-set=utf8mb4 \
  "$DB_NAME" 2>/dev/null | gzip > "$TEMP_FILE"; then
  
  # 验证备份 (gzip 完整性)
  if gzip -t "$TEMP_FILE" 2>/dev/null; then
    mv "$TEMP_FILE" "$BACKUP_FILE"
    SIZE=$(du -h "$BACKUP_FILE" | cut -f1)
    echo "[$(date '+%F %T')] ✓ 备份成功 ($SIZE)"
  else
    rm -f "$TEMP_FILE"
    echo "[$(date '+%F %T')] ✗ 备份文件损坏" >&2
    exit 2
  fi
else
  rm -f "$TEMP_FILE"
  echo "[$(date '+%F %T')] ✗ mysqldump 失败" >&2
  exit 3
fi

# 清理 > RETENTION_DAYS 天的旧备份
DELETED=$(find "$BACKUP_DIR" -name "${DB_NAME}_*.sql.gz" -type f -mtime +${RETENTION_DAYS} -delete -print 2>/dev/null | wc -l)
if [ "$DELETED" -gt 0 ]; then
  echo "[$(date '+%F %T')] 清理了 ${DELETED} 个 >${RETENTION_DAYS} 天的旧备份"
fi

# 统计当前备份
COUNT=$(ls -1 "$BACKUP_DIR"/${DB_NAME}_*.sql.gz 2>/dev/null | wc -l)
TOTAL_SIZE=$(du -sh "$BACKUP_DIR" 2>/dev/null | cut -f1)
echo "[$(date '+%F %T')] 备份目录: ${COUNT} 个文件, 总大小 ${TOTAL_SIZE}"
