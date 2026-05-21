# MySQL 备份脚本 - 安装指南

## 文件

- `backup_mysql.sh` - 每日备份 (gzip 压缩 + 保留14天)
- `restore_mysql.sh` - 从备份恢复 (含 安全网)

## 一次性设置 (服务器)

```bash
cd ~/fba-saas/scripts
chmod +x backup_mysql.sh restore_mysql.sh

# 创建备份目录
mkdir -p ~/fba-backups

# 加 cron - 每天 01:30 跑 (cron 同步前)
(crontab -l 2>/dev/null; echo "30 1 * * * /home/ec2-user/fba-saas/scripts/backup_mysql.sh >> /var/log/fba-backup.log 2>&1") | crontab -

# 验证 cron 已加
crontab -l
```

## 手动测试备份

```bash
# 立即跑一次
~/fba-saas/scripts/backup_mysql.sh

# 看输出 应该:
# [2026-05-11 ...] 开始备份 fba_saas → /home/ec2-user/fba-backups/fba_saas_20260511_...sql.gz
# [2026-05-11 ...] ✓ 备份成功 (X.X MB)
# [2026-05-11 ...] 备份目录: 1 个文件, 总大小 X.X MB

# 查看备份列表
ls -lh ~/fba-backups/
```

## 恢复 (如果出问题)

```bash
# 看可用备份
ls -lh ~/fba-backups/

# 恢复指定备份
~/fba-saas/scripts/restore_mysql.sh ~/fba-backups/fba_saas_20260510_013000.sql.gz

# 恢复会:
#   1. 先备份当前数据 → /tmp/fba-restore-safety/ (安全网)
#   2. 提示确认
#   3. 恢复
#   4. 失败/有问题 → 可用安全网回滚
```

## 监控备份

```bash
# 看最近备份日志
tail -50 /var/log/fba-backup.log

# 看备份目录健康
df -h ~/fba-backups
ls -lh ~/fba-backups/ | tail -5
```

## 配置自定义

通过环境变量:

```bash
# 自定义备份目录
BACKUP_DIR=/data/backups ~/fba-saas/scripts/backup_mysql.sh

# 自定义保留天数
RETENTION_DAYS=30 ~/fba-saas/scripts/backup_mysql.sh
```

或写到 crontab:

```
30 1 * * * BACKUP_DIR=/data/backups RETENTION_DAYS=30 /home/ec2-user/fba-saas/scripts/backup_mysql.sh
```

## 推荐做法

```
1. 每天自动备份 → ~/fba-backups (保留14天)
2. 每周手动 把最新备份 复制到 AWS S3 (异地备份)
3. 每月做一次 恢复演练 (用 安全网 验证流程)
```
