-- ============================================================================
-- v0.8.0 part 2b: 大榕树批次库存表调整 (基于业务方真实导出格式)
-- ============================================================================
-- 改动原因:
--   1. 大榕树导出 xlsx 没有"入库总量"列 (只有"可用数量") - DROP inbound_qty
--   2. 大榕树导出 xlsx 没有日期列 - arrived_at 改可空 (系统从 G+ 关联出运日)
--   3. 业务方答 Q2: 只用"可用数量", 忽略锁定/不可售 - DROP is_active
--   4. xlsx 含 SKU "POL-X * N" 后缀 → 解析 N 入 box_qty_per_carton
--   5. xlsx 含 重量/尺寸 - ADD weight_kg, size_cm (备用)
--   6. xlsx 含 仓库代码 "USCA09" - ADD warehouse_code
--   7. 标识每次上传 - ADD import_batch_id (uuid)
--   8. 标识日期来源 - ADD dispatch_date_source ("gerp"自动 / "manual"手填)
-- ============================================================================

ALTER TABLE `banyan_batch_inventory`
    DROP COLUMN `inbound_qty`,
    DROP COLUMN `is_active`,
    MODIFY COLUMN `arrived_at` DATE NULL,
    ADD COLUMN `warehouse_code` VARCHAR(20) NULL AFTER `warehouse_name`,
    ADD COLUMN `box_qty_per_carton` INT NULL AFTER `contract_no`,
    ADD COLUMN `dispatch_date_source` VARCHAR(20) NULL AFTER `arrived_at`,
    ADD COLUMN `weight_kg` FLOAT NULL,
    ADD COLUMN `size_cm` VARCHAR(40) NULL,
    ADD COLUMN `import_batch_id` VARCHAR(40) NULL;

CREATE INDEX `banyan_batch_inventory_tenant_import_batch_idx` 
    ON `banyan_batch_inventory`(`tenant_id`, `import_batch_id`);
