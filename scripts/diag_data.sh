#!/bin/bash
# ============================================================
# FBA-SaaS 当前数据诊断
# 用法: bash diag_data.sh > diag_$(date +%Y%m%d).log 2>&1
# 在 EC2 ec2-user@35.162.115.152 ~/fba-saas 下跑
# ============================================================
set -u
cd ~/fba-saas
MYSQL_PASS=$(grep MYSQL_PASSWORD .env | cut -d= -f2- | tr -d '"' | tr -d "'")
DB="fba_saas"
CONT="fba-saas-mysql-1"
RUN() { docker exec $CONT mysql -uroot -p"$MYSQL_PASS" $DB -e "$1" 2>/dev/null; }

echo "======================================"
echo " FBA-SaaS 数据诊断 - $(date)"
echo "======================================"

echo ""
echo "=== 1. snapshot 概览 (最近 5 个) ==="
RUN "
SELECT id, source, snap_date,
       row_count,
       ROUND(LENGTH(raw_rows_json)/1024/1024, 2) AS raw_MB,
       (SELECT COUNT(*) FROM snapshot_rows WHERE snapshot_id = s.id) AS v2_rows
FROM snapshots s
ORDER BY id DESC LIMIT 5;
"

# 取最新 snapshot id
SID=$(RUN "SELECT MAX(id) FROM snapshots;" | tail -1)
echo ""
echo "→ 使用最新 snapshot_id = $SID"

echo ""
echo "=== 2. marketplace 分布 ==="
RUN "
SELECT marketplace,
       COUNT(*) AS sku数,
       SUM(CASE WHEN fba_a > 0 THEN 1 ELSE 0 END) AS 有FBA可售,
       SUM(CASE WHEN wh_tot > 0 THEN 1 ELSE 0 END) AS 有海外仓,
       SUM(CASE WHEN fac_stock > 0 THEN 1 ELSE 0 END) AS 有工厂
FROM snapshot_rows
WHERE snapshot_id = $SID
GROUP BY marketplace
ORDER BY sku数 DESC;
"

echo ""
echo "=== 3. owDataAnomaly (直发市场不应有海外仓库存) ==="
# ⚠ JSON_EXTRACT 对 "JSON null 字面值" 返回的不是 SQL NULL, 必须用 JSON_TYPE 判 'NULL'
RUN "
SELECT marketplace,
       COUNT(*) AS 异常SKU数,
       SUM(wh_tot) AS 总异常库存
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND JSON_TYPE(JSON_EXTRACT(full_data, '\$.owDataAnomaly')) != 'NULL'
GROUP BY marketplace
ORDER BY 异常SKU数 DESC;
"

# 列前 10 条异常详情
echo ""
echo "    [前 10 条 owDataAnomaly 详情]"
RUN "
SELECT sku, marketplace, wh_tot,
       JSON_EXTRACT(full_data, '\$.owDataAnomaly.warehouses') AS 异常仓
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND JSON_TYPE(JSON_EXTRACT(full_data, '\$.owDataAnomaly')) != 'NULL'
LIMIT 10;
"

echo ""
echo "=== 4. dom2fba 反向守卫 (非直发市场如 US 不应有 dom2fba) ==="
echo "    需 v0.4.3 上线后才有数据 - 升级前这里全 0"
RUN "
SELECT marketplace, COUNT(*) AS 反向异常SKU
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND JSON_TYPE(JSON_EXTRACT(full_data, '\$.dom2fbaAnomaly')) != 'NULL'
GROUP BY marketplace;
"
# 兜底:从 transferBatches 直接算 (老版本也能查)
echo "    [兜底查询: 直接看美国SKU有多少 dom2fba 批次]"
RUN "
SELECT marketplace, COUNT(*) AS sku含dom2fba
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND marketplace IN ('US')
  AND JSON_LENGTH(JSON_EXTRACT(full_data, '\$.transferBatches')) > 0
  AND JSON_SEARCH(JSON_EXTRACT(full_data, '\$.transferBatches'), 'one', 'dom2fba', NULL, '\$[*].type') IS NOT NULL
GROUP BY marketplace;
"

echo ""
echo "=== 5. transferBatches 4 象限分布 ==="
RUN "
SELECT
  JSON_LENGTH(JSON_EXTRACT(full_data, '\$.transferBatches')) AS 批次条数,
  COUNT(*) AS sku数
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND JSON_LENGTH(JSON_EXTRACT(full_data, '\$.transferBatches')) > 0
GROUP BY 批次条数
ORDER BY 批次条数 DESC
LIMIT 10;
"

# 抽 50 个含 transferBatches 的 SKU, 数 4 象限分布
echo ""
echo "    [4 象限批次分布 - 抽样 100 个含批次的 SKU]"
RUN "
SELECT
  SUBSTRING_INDEX(SUBSTRING_INDEX(types, ',', n.n), ',', -1) AS 类型,
  COUNT(*) AS 批次数
FROM (
  SELECT REPLACE(REPLACE(REPLACE(REPLACE(
           JSON_EXTRACT(full_data, '\$.transferBatches[*].type'),
           '\"', ''), '[', ''), ']', ''), ' ', '') AS types
  FROM snapshot_rows
  WHERE snapshot_id = $SID
    AND JSON_LENGTH(JSON_EXTRACT(full_data, '\$.transferBatches')) > 0
  LIMIT 500
) t
JOIN (SELECT 1 n UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5
      UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9 UNION SELECT 10) n
  ON n.n <= 1 + (CHAR_LENGTH(types) - CHAR_LENGTH(REPLACE(types, ',', '')))
GROUP BY 类型
ORDER BY 批次数 DESC;
"

echo ""
echo "=== 6. 海外仓分布 (按仓名) ==="
echo "    [Top 20 海外仓 - 按 SKU 占用数]"
RUN "
SELECT
  wh AS 仓名,
  COUNT(*) AS sku数,
  SUM(JSON_EXTRACT(full_data, CONCAT('\$.apiOwByName.\"', wh, '\"'))) AS 总库存
FROM (
  SELECT full_data, JSON_UNQUOTE(JSON_EXTRACT(jt.path, '\$')) AS wh
  FROM snapshot_rows,
       JSON_TABLE(JSON_KEYS(JSON_EXTRACT(full_data, '\$.apiOwByName')), '\$[*]' COLUMNS (path JSON PATH '\$')) AS jt
  WHERE snapshot_id = $SID
    AND JSON_LENGTH(JSON_EXTRACT(full_data, '\$.apiOwByName')) > 0
) w
WHERE wh != '__transit'
GROUP BY wh
ORDER BY sku数 DESC
LIMIT 20;
"

echo ""
echo "=== 7. 中转仓数据 ==="
RUN "
SELECT
  COUNT(*) AS 含中转仓SKU数,
  SUM(CASE WHEN JSON_LENGTH(JSON_EXTRACT(full_data, '\$.apiTransitByName')) > 0 THEN 1 ELSE 0 END) AS 实际有数据
FROM snapshot_rows
WHERE snapshot_id = $SID;
"

echo ""
echo "=== 8. FBA 数据兜底来源分布 ==="
echo "    [看 V2 兜底激活的 SKU 数 - 标记 fbaSource='fbaInventoryV2']"
RUN "
SELECT
  COALESCE(JSON_UNQUOTE(JSON_EXTRACT(full_data, '\$.fbaSource')), 'inventory主接口') AS 数据源,
  COUNT(*) AS sku数,
  SUM(fba_a) AS 总可售
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND fba_a + fba_t + fba_i > 0
GROUP BY 数据源;
"

echo ""
echo "=== 9. 库存极值检查 ==="
RUN "
SELECT
  '负值字段' AS 检查项,
  SUM(CASE WHEN fba_a < 0 THEN 1 ELSE 0 END) AS fbaA负,
  SUM(CASE WHEN fba_t < 0 THEN 1 ELSE 0 END) AS fbaT负,
  SUM(CASE WHEN wh_tot < 0 THEN 1 ELSE 0 END) AS whTot负,
  SUM(CASE WHEN fac_stock < 0 THEN 1 ELSE 0 END) AS facStock负
FROM snapshot_rows
WHERE snapshot_id = $SID;
"

echo ""
echo "=== 10. cron 最近 5 次同步状态 ==="
RUN "
SELECT id, status,
       ROUND(duration_ms/1000) AS 秒,
       created_at,
       LEFT(error_message, 100) AS 错误
FROM cron_job_status
ORDER BY id DESC LIMIT 5;
"

echo ""
echo "=== 11. EU FBA 拆分覆盖 ==="
RUN "
SELECT
  COUNT(*) AS EU相关SKU,
  SUM(CASE WHEN JSON_EXTRACT(full_data, '\$.fbaByEuWh.\"LEJING:EU_FBA\"') IS NOT NULL THEN 1 ELSE 0 END) AS 有EU仓,
  SUM(CASE WHEN JSON_EXTRACT(full_data, '\$.fbaByEuWh.\"LEJING:UK_FBA\"') IS NOT NULL THEN 1 ELSE 0 END) AS 有UK仓,
  SUM(CASE WHEN JSON_LENGTH(JSON_EXTRACT(full_data, '\$.fbaByEuWh')) >= 2 THEN 1 ELSE 0 END) AS 两仓都有
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND JSON_LENGTH(JSON_EXTRACT(full_data, '\$.fbaByEuWh')) > 0;
"

echo ""
echo "=== 12. 抽样 - 1 个 US SKU 完整数据 ==="
RUN "
SELECT sku, marketplace, fba_a, fba_t, fba_i, wh_tot, fac_stock,
       JSON_EXTRACT(full_data, '\$.apiOwByName') AS owByName,
       JSON_EXTRACT(full_data, '\$.transferBatches[*].type') AS 批次类型列表,
       JSON_LENGTH(JSON_EXTRACT(full_data, '\$.transferBatches')) AS 批次数,
       JSON_EXTRACT(full_data, '\$.owDataAnomaly.msg') AS 异常
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND marketplace = 'US'
  AND JSON_LENGTH(JSON_EXTRACT(full_data, '\$.transferBatches')) > 0
ORDER BY (fba_a + wh_tot) DESC
LIMIT 1 \G
"

echo ""
echo "=== 13. 抽样 - 1 个 EU SKU 完整数据 ==="
RUN "
SELECT sku, marketplace, fba_a, fba_t, fba_i,
       JSON_EXTRACT(full_data, '\$.fbaByEuWh') AS euWh,
       JSON_EXTRACT(full_data, '\$.transferBatches[*].type') AS 批次类型,
       JSON_LENGTH(JSON_EXTRACT(full_data, '\$.transferBatches')) AS 批次数
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND JSON_LENGTH(JSON_EXTRACT(full_data, '\$.fbaByEuWh')) > 0
ORDER BY fba_a DESC
LIMIT 1 \G
"

echo ""
echo "=== 14. whClassMap 修复验证 (v0.4.4+ 才有意义) ==="
echo "    [仓库分类配置 vs 实际生效情况]"
RUN "
SELECT type AS 配置分类, COUNT(*) AS 仓库数
FROM warehouses
WHERE is_active = 1
GROUP BY type
ORDER BY 仓库数 DESC;
"
echo "    [中转仓真正生效 - apiTransitByName 应该有数据]"
RUN "
SELECT
  COUNT(*) AS 总SKU,
  SUM(CASE WHEN JSON_LENGTH(JSON_EXTRACT(full_data, '\$.apiTransitByName')) > 0 THEN 1 ELSE 0 END) AS 含中转仓SKU,
  SUM(JSON_LENGTH(JSON_EXTRACT(full_data, '\$.apiTransitByName'))) AS 中转仓引用次数总和
FROM snapshot_rows
WHERE snapshot_id = $SID;
"
echo "    [周转分母对比 - 修复后 wh_tot 应该变小]"
RUN "
SELECT
  marketplace,
  COUNT(*) AS sku数,
  SUM(wh_tot) AS 海外仓总库存,
  ROUND(AVG(wh_tot), 0) AS 平均wh_tot
FROM snapshot_rows
WHERE snapshot_id = $SID
  AND marketplace = 'US'
GROUP BY marketplace;
"

echo ""
echo "======================================"
echo " 诊断完成 - $(date)"
echo "======================================"
