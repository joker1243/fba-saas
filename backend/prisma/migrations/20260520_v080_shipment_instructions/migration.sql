-- ============================================================================
-- v0.8.0: 发货指令归档系统
-- ============================================================================
-- 新增 3 张表:
--   1. shipment_instructions       主表 (1 次发货决策)
--   2. instruction_items           子表 (表格每一行 = 1 SKU 1 货件 1 合同号 1 仓 的发货)
--   3. shipment_instruction_files  原始/拆分/输出文件存储
-- ============================================================================

-- 主表: 发货指令
CREATE TABLE `shipment_instructions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    
    -- 来源信息
    `shipment_ids` JSON NOT NULL,                          -- ["FBA19DKH7HPS", "FBA19DKFVKY7", ...]
    `ship_date` DATE NOT NULL,
    `waybill_prefix` VARCHAR(60) NULL,                     -- "AMUS2026051114"
    `notes` TEXT NULL,
    
    -- 文件计数 (实际文件在 shipment_instruction_files 子表)
    `csv_file_count` INTEGER NOT NULL DEFAULT 0,
    `pdf_file_count` INTEGER NOT NULL DEFAULT 0,
    
    -- 拆分后聚合统计
    `total_boxes` INTEGER NOT NULL DEFAULT 0,
    `total_items` INTEGER NOT NULL DEFAULT 0,
    `warehouses` JSON NOT NULL,                             -- ["未半海外仓", "多发货"]
    
    -- 状态
    `status` VARCHAR(20) NOT NULL DEFAULT 'draft',          -- draft / confirmed
    `confirmed_at` DATETIME(3) NULL,
    `confirmed_by` INTEGER NULL,
    
    -- 审计
    `created_by` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    
    INDEX `shipment_instructions_tenant_id_status_idx`(`tenant_id`, `status`),
    INDEX `shipment_instructions_tenant_id_ship_date_idx`(`tenant_id`, `ship_date`),
    INDEX `shipment_instructions_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 子表: 表格每一行
CREATE TABLE `instruction_items` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `instruction_id` INTEGER NOT NULL,
    
    -- 货件归属
    `amazon_shipment_id` VARCHAR(20) NOT NULL,             -- FBA19DKH7HPS
    `to_fba_warehouse` VARCHAR(10) NULL,                   -- IND9
    `waybill_no` VARCHAR(60) NULL,                         -- AMUS2026051114-1
    
    -- 海外仓 (跨仓拆分核心)
    `warehouse_name` VARCHAR(80) NOT NULL,                  -- 未半海外仓 / 多发货 / BESTPURE
    
    -- SKU 信息
    `internal_sku` VARCHAR(80) NOT NULL,                    -- POL-PLF-INTA-3OZ-2PACK
    `order_code` VARCHAR(80) NULL,                          -- POL-PLF-INTA-2PACK (海外仓编码)
    `brand` VARCHAR(40) NULL,                                -- poolpure / toread
    `fnsku` VARCHAR(20) NULL,
    `asin` VARCHAR(20) NULL,
    
    -- 发货数据
    `contract_no` VARCHAR(40) NULL,                          -- YP-2604007-2
    `box_count` INTEGER NOT NULL,                            -- 36
    `item_count` INTEGER NOT NULL,                           -- 432
    `box_numbers` JSON NOT NULL,                             -- ["...U000019", ...]
    
    -- xlsx 固定字段
    `shop_code` VARCHAR(20) NOT NULL DEFAULT 'AMZ',
    `operation_desc` VARCHAR(80) NOT NULL DEFAULT '按托拍出库',
    `packing_req` TEXT NOT NULL,
    `ship_channel` VARCHAR(40) NOT NULL DEFAULT 'LTL自提',
    `remark` VARCHAR(200) NOT NULL DEFAULT 'AMZ put on FBA label and pallet label',
    `new_fnsku` VARCHAR(20) NOT NULL DEFAULT '无',
    
    -- 排序
    `row_order` INTEGER NOT NULL,
    
    INDEX `instruction_items_instruction_id_idx`(`instruction_id`),
    INDEX `instruction_items_instruction_id_warehouse_name_idx`(`instruction_id`, `warehouse_name`),
    INDEX `instruction_items_instruction_id_amazon_shipment_id_idx`(`instruction_id`, `amazon_shipment_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `instruction_items_instruction_id_fkey` FOREIGN KEY (`instruction_id`) 
        REFERENCES `shipment_instructions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 子表: 文件存储 (csv 原文件 / pdf 原文件 / pdf 拆分子 / xlsx 输出)
CREATE TABLE `shipment_instruction_files` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `instruction_id` INTEGER NOT NULL,
    
    `file_type` VARCHAR(20) NOT NULL,                       -- csv / pdf_original / pdf_split / xlsx_output
    `warehouse_name` VARCHAR(80) NULL,                       -- pdf_split/xlsx_output 用
    `shipment_id` VARCHAR(20) NULL,                          -- csv/pdf_original 用
    `sku` VARCHAR(80) NULL,                                  -- pdf_split 用
    
    `file_name` VARCHAR(255) NOT NULL,
    `file_size` INTEGER NOT NULL,
    `file_blob` LONGBLOB NOT NULL,
    
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    
    INDEX `shipment_instruction_files_instruction_id_file_type_idx`(`instruction_id`, `file_type`),
    INDEX `shipment_instruction_files_instruction_id_warehouse_name_idx`(`instruction_id`, `warehouse_name`),
    PRIMARY KEY (`id`),
    CONSTRAINT `shipment_instruction_files_instruction_id_fkey` FOREIGN KEY (`instruction_id`) 
        REFERENCES `shipment_instructions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
