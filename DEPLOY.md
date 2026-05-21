# v0.8.0 final 部署指南 (含全部 hotfix1-9)

## 改动汇总

本包整合了 v0.8.0 stageE + 9 个 hotfix 的全部代码:
- stageE: 占位符指南 31 个 / 模板精确匹配 / 仓名规范化 / audit log 清理 / 自动 FIFO / 批量填合同号
- hotfix1-2: pdfjs-dist v4 workerSrc 兼容 (用 createRequire 找 worker)
- hotfix3: SnapshotRow 用 fullData/transferBatches (不是 baseRow/owBatchesRaw)
- hotfix4: Content-Disposition 中文文件名 RFC 5987 编码
- hotfix5: findTemplate 大小写宽松匹配 + 别名兼容
- hotfix6: auto-fifo 统一用 orderCode (SKU 海外仓) 不是 internalSku
- hotfix7: 批量填合同号 API + 对话框
- hotfix8: G+ transferBatches 保留已到货批次 (arrivedQty)
- hotfix9: fetchTransfers 不传 statusList (拉全部 2302 条, 不只 42 条)

## 部署 (从头/或覆盖现有)

```bash
# 1. 上传 zip
# scp fba-saas-v0.8.0-final.zip ec2-user@<IP>:~/

# 2. 解压到 staging
cd ~
rm -rf staging/
unzip -o fba-saas-v0.8.0-final.zip -d staging/
cd staging/fba-saas

# 3. 复制 lockfiles (避免 npm 重新解析)
cp ~/fba-saas/backend/package-lock.json backend/package-lock.json
cp ~/fba-saas/frontend/package-lock.json frontend/package-lock.json

# 4. 备份 (重要!)
export $(grep -v '^#' ~/fba-saas/.env | xargs)
docker exec fba-saas-mysql-1 mysqldump -uroot -p"$MYSQL_PASSWORD" fba_saas > ~/backup-pre-v080-final.sql
ls -lh ~/backup-pre-v080-final.sql
unset $(grep -v '^#' ~/fba-saas/.env | cut -d= -f1 | xargs)

# 5. 替换 (保留 .env)
cp ~/fba-saas/.env /tmp/env.bak
rsync -av --exclude='.env' --exclude='node_modules' ~/staging/fba-saas/ ~/fba-saas/
cp /tmp/env.bak ~/fba-saas/.env

# 6. 重建 + 启动
cd ~/fba-saas
docker compose build backend frontend
docker compose up -d
sleep 12
docker logs fba-saas-backend-1 --tail 15

# 7. 验证关键修复点
echo "=== 验证 hotfix9 ==="
docker exec fba-saas-backend-1 grep -c "不传 statusList" /app/src/services/gerpClient.js
# 期望: ≥ 1

echo "=== 验证 hotfix8 ==="
docker exec fba-saas-backend-1 grep -c "arrivedQty" /app/src/services/normalizer.js
# 期望: ≥ 4

echo "=== 验证 hotfix7 ==="
docker exec fba-saas-backend-1 grep -c "batch-fill" /app/src/routes/shipment-instructions.js
# 期望: ≥ 2
```

## 部署后 G+ 同步

部署完后 **必须手动触发一次 G+ 全量同步**(让 transferBatches 拉满 2302 条):
1. 浏览器 → 顶栏 ⏰定时 → 找 "G+自动同步" → 手动触发
2. 等 20-30 分钟 (拉全量比之前慢)
3. 同步完后 Snapshot 应该有 transferBatches > 0 的 SKU

## 业务方使用流程

1. **「📋 发货指令」** 顶栏 → ➕ 新建发货
2. 选海外仓 + LTL/UPS + 上传 CSV+PDF (5 对)
3. 详情页:
   - 🤖 自动 FIFO (G+ memo 有数据的 SKU 自动填合同号)
   - 📝 批量填合同号 (G+ 没数据的 SKU 业务方粘贴 SKU→合同号 表)
   - 单行编辑 (个别行调整)
   - 👁 预览 xlsx (验证渲染)
4. ✅ 冻结归档 → 📦 下载完整 zip

## 长期数据规范化

业务方在 G+ 调拨单的 memo 字段规范填写合同号:
- 格式: `YP-2604007` (跟业务方 Excel 一致, 不带子序号)
- 范围: 所有新建调拨单都填
- 目标: 下次发货 auto-fifo 命中率达 80%+

