-- ============================================================================
-- v0.8.0 part 2: FIFO + 批次号支持
-- ============================================================================
-- 改动:
--   1. shipment_instructions 加 ship_mode (LTL/UPS)
--   2. instruction_items 加 5 个字段: to_fba_address, warehouse_code, 
--      container_no, batch_no, box_qty_per_carton, pallet_count
--   3. 新增 banyan_batch_inventory 表 (大榕树批次号库存)
-- ============================================================================

-- 1. 主表加 ship_mode
ALTER TABLE `shipment_instructions` 
    ADD COLUMN `ship_mode` VARCHAR(10) NOT NULL DEFAULT 'LTL' AFTER `ship_date`;

-- 2. items 表加新字段
ALTER TABLE `instruction_items`
    ADD COLUMN `to_fba_address` VARCHAR(300) NULL AFTER `to_fba_warehouse`,
    ADD COLUMN `warehouse_code` VARCHAR(20) NULL AFTER `warehouse_name`,
    ADD COLUMN `container_no` VARCHAR(40) NULL AFTER `contract_no`,
    ADD COLUMN `batch_no` VARCHAR(40) NULL AFTER `container_no`,
    ADD COLUMN `box_qty_per_carton` INTEGER NULL AFTER `item_count`,
    ADD COLUMN `pallet_count` INTEGER NULL AFTER `new_fnsku`,
    MODIFY COLUMN `remark` VARCHAR(500) NOT NULL DEFAULT 'AMZ put on FBA label and pallet label';

-- 3. 大榕树批次库存表
CREATE TABLE `banyan_batch_inventory` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `warehouse_name` VARCHAR(80) NOT NULL,                  -- "大榕树"
    
    -- SKU
    `order_code` VARCHAR(80) NOT NULL,                       -- POL-PLFC-7459-4OZ-4PACK
    
    -- 批次信息
    `batch_no` VARCHAR(40) NOT NULL,                         -- B240679
    `contract_no` VARCHAR(40) NULL,                          -- YP-2603052-2
    
    -- 库存 + 时序
    `inbound_qty` INTEGER NOT NULL,
    `remaining_qty` INTEGER NOT NULL,
    `arrived_at` DATE NOT NULL,
    
    -- 状态
    `is_active` BOOLEAN NOT NULL DEFAULT TRUE,
    `notes` TEXT NULL,
    
    -- 审计
    `created_by` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    
    UNIQUE INDEX `banyan_batch_inventory_tenant_warehouse_sku_batch_key`(`tenant_id`, `warehouse_name`, `order_code`, `batch_no`),
    INDEX `banyan_batch_inventory_tenant_warehouse_sku_idx`(`tenant_id`, `warehouse_name`, `order_code`),
    INDEX `banyan_batch_inventory_tenant_warehouse_arrived_idx`(`tenant_id`, `warehouse_name`, `arrived_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
