-- ============================================================================
-- Baseline initial migration for v0.7.7
-- ============================================================================
-- 包含 schema.prisma 中全部 20 个模型对应的 CREATE TABLE 语句。
-- 
-- 用途:
-- 1) 全新生产数据库:`npx prisma migrate deploy` 会执行本文件创建全部表
-- 2) 已有 schema (从 v0.6.x db push 升级而来) 的数据库:
--    `npx prisma migrate resolve --applied 0_init` 把本迁移标记为已应用,
--    跳过实际执行 (start.sh 已实现自动检测 + baseline)
--
-- 后续 schema 变更 必须 通过 `prisma migrate dev` 生成新迁移,不再直接改 schema 用 db push
-- ============================================================================

-- ---------- 1. tenants ----------
CREATE TABLE `tenants` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(120) NOT NULL,
    `plan` VARCHAR(20) NOT NULL DEFAULT 'free',
    `jiajia_token` VARCHAR(255) NULL,
    `jiajia_app_id` VARCHAR(120) NULL,
    `jiajia_app_key` VARCHAR(255) NULL,
    `jiajia_access_token` TEXT NULL,
    `jiajia_token_expire_at` DATETIME(3) NULL,
    `sku_filter_enabled` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 2. users ----------
CREATE TABLE `users` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `email` VARCHAR(120) NOT NULL,
    `password_hash` VARCHAR(255) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `role` VARCHAR(20) NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `deleted_at` DATETIME(3) NULL,
    `last_login_at` DATETIME(3) NULL,
    `password_changed_at` DATETIME(3) NULL,
    `must_change_password` BOOLEAN NOT NULL DEFAULT false,
    `jiajia_account_name` VARCHAR(80) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `users_email_key`(`email`),
    INDEX `users_tenant_id_idx`(`tenant_id`),
    INDEX `users_email_idx`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 3. refresh_tokens ----------
CREATE TABLE `refresh_tokens` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `token` VARCHAR(255) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `revoked_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `refresh_tokens_token_key`(`token`),
    INDEX `refresh_tokens_user_id_idx`(`user_id`),
    INDEX `refresh_tokens_token_idx`(`token`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 4. skus ----------
CREATE TABLE `skus` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `sku_code` VARCHAR(120) NOT NULL,
    `asin` VARCHAR(20) NULL,
    `msku` VARCHAR(120) NULL,
    `fnsku` VARCHAR(20) NULL,
    `model` VARCHAR(120) NULL,
    `prod_class` VARCHAR(40) NULL,
    `brand` VARCHAR(80) NULL,
    `category` VARCHAR(80) NULL,
    `marketplace` VARCHAR(8) NOT NULL DEFAULT 'US',
    `box_qty` INTEGER NOT NULL DEFAULT 1,
    `pack` INTEGER NOT NULL DEFAULT 1,
    `factory` VARCHAR(80) NULL,
    `owner_id` INTEGER NULL,
    `dept_id` INTEGER NULL,
    `cost` DECIMAL(10, 2) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `skus_tenant_id_sku_code_key`(`tenant_id`, `sku_code`),
    INDEX `skus_tenant_id_owner_id_idx`(`tenant_id`, `owner_id`),
    INDEX `skus_tenant_id_dept_id_idx`(`tenant_id`, `dept_id`),
    INDEX `skus_asin_idx`(`asin`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 5. snapshots ----------
CREATE TABLE `snapshots` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `snap_date` DATE NOT NULL,
    `source` VARCHAR(20) NOT NULL,
    `uploaded_by` INTEGER NULL,
    `row_count` INTEGER NOT NULL DEFAULT 0,
    `raw_rows_json` LONGTEXT NULL,
    `notes` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `snapshots_tenant_id_snap_date_idx`(`tenant_id`, `snap_date`),
    INDEX `snapshots_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 6. inventory_records ----------
CREATE TABLE `inventory_records` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `snapshot_id` INTEGER NOT NULL,
    `sku_id` INTEGER NOT NULL,
    `fba_a` INTEGER NOT NULL DEFAULT 0,
    `fba_t` INTEGER NOT NULL DEFAULT 0,
    `fba_i` INTEGER NOT NULL DEFAULT 0,
    `ow_arr_json` TEXT NULL,
    `wh_tot` INTEGER NOT NULL DEFAULT 0,
    `fac_rem` INTEGER NOT NULL DEFAULT 0,
    `in_p_tot` INTEGER NOT NULL DEFAULT 0,
    `s7` INTEGER NOT NULL DEFAULT 0,
    `s30` INTEGER NOT NULL DEFAULT 0,
    `a7` DECIMAL(10, 2) NULL,
    `a7_14` DECIMAL(10, 2) NULL,
    `a14_21` DECIMAL(10, 2) NULL,
    `age_buckets_json` TEXT NULL,
    `monthly_inbound_json` TEXT NULL,
    `rec_qty_from_excel` INTEGER NOT NULL DEFAULT 0,
    UNIQUE INDEX `inventory_records_snapshot_id_sku_id_key`(`snapshot_id`, `sku_id`),
    INDEX `inventory_records_sku_id_idx`(`sku_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 7. forecasts ----------
CREATE TABLE `forecasts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `sku_id` INTEGER NOT NULL,
    `year_month` VARCHAR(7) NOT NULL,
    `qty` DECIMAL(12, 2) NOT NULL,
    `source` VARCHAR(20) NOT NULL DEFAULT 'manual',
    `edited_by` INTEGER NULL,
    `edited_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `forecasts_sku_id_year_month_key`(`sku_id`, `year_month`),
    INDEX `forecasts_sku_id_idx`(`sku_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 8. replenishment_decisions ----------
CREATE TABLE `replenishment_decisions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `sku_id` INTEGER NOT NULL,
    `snapshot_id` INTEGER NOT NULL,
    `zone` VARCHAR(20) NOT NULL,
    `rec_ups37` INTEGER NOT NULL DEFAULT 0,
    `rec_ltl68` INTEGER NOT NULL DEFAULT 0,
    `proposed_by` INTEGER NOT NULL,
    `proposed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `approved_by` INTEGER NULL,
    `approved_at` DATETIME(3) NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `notes` TEXT NULL,
    INDEX `replenishment_decisions_tenant_id_sku_id_idx`(`tenant_id`, `sku_id`),
    INDEX `replenishment_decisions_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 9. pipe_configs ----------
CREATE TABLE `pipe_configs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `config_json` TEXT NOT NULL,
    `updated_by` INTEGER NULL,
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `pipe_configs_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 10. audit_logs ----------
CREATE TABLE `audit_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NULL,
    `user_id` INTEGER NULL,
    `action` VARCHAR(80) NOT NULL,
    `resource` VARCHAR(80) NULL,
    `ip` VARCHAR(45) NULL,
    `metadata` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `audit_logs_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    INDEX `audit_logs_user_id_idx`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 11. warehouses ----------
CREATE TABLE `warehouses` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `type` VARCHAR(20) NOT NULL,
    `subtype` VARCHAR(40) NULL,
    `country` VARCHAR(20) NULL,
    `shop_name` VARCHAR(60) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `dept_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `warehouses_tenant_id_name_key`(`tenant_id`, `name`),
    INDEX `warehouses_tenant_id_type_idx`(`tenant_id`, `type`),
    INDEX `warehouses_tenant_id_dept_id_idx`(`tenant_id`, `dept_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 12. fba_shipments ----------
CREATE TABLE `fba_shipments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `shipment_id` VARCHAR(60) NULL,
    `gerp_code` VARCHAR(60) NULL,
    `from_warehouse` VARCHAR(120) NULL,
    `to_fba_warehouse` VARCHAR(40) NULL,
    `marketplace` VARCHAR(20) NULL,
    `carrier` VARCHAR(40) NULL,
    `dept_id` INTEGER NULL,
    `sku_list` TEXT NULL,
    `est_pallets` INTEGER NULL,
    `est_weight_kg` DOUBLE NULL,
    `est_c_b_m` DOUBLE NULL,
    `est_boxes` INTEGER NULL,
    `actual_pallets` INTEGER NULL,
    `actual_weight_kg` DOUBLE NULL,
    `actual_c_b_m` DOUBLE NULL,
    `actual_boxes` INTEGER NULL,
    `pallet_details` TEXT NULL,
    `status` VARCHAR(20) NULL,
    `created_date` DATE NULL,
    `ship_date` DATE NULL,
    `arrival_date` DATE NULL,
    `pickup_date` DATE NULL,
    `notes` TEXT NULL,
    `contract_no` VARCHAR(60) NULL,
    `created_by` INTEGER NULL,
    `updated_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `fba_shipments_tenant_id_shipment_id_key`(`tenant_id`, `shipment_id`),
    INDEX `fba_shipments_tenant_id_status_idx`(`tenant_id`, `status`),
    INDEX `fba_shipments_tenant_id_created_date_idx`(`tenant_id`, `created_date`),
    INDEX `fba_shipments_tenant_id_dept_id_idx`(`tenant_id`, `dept_id`),
    INDEX `fba_shipments_gerp_code_idx`(`gerp_code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 13. departments ----------
CREATE TABLE `departments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `code` VARCHAR(20) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `description` TEXT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `departments_tenant_id_code_key`(`tenant_id`, `code`),
    UNIQUE INDEX `departments_tenant_id_name_key`(`tenant_id`, `name`),
    INDEX `departments_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 14. user_departments ----------
CREATE TABLE `user_departments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `department_id` INTEGER NOT NULL,
    `is_primary` BOOLEAN NOT NULL DEFAULT false,
    `is_leader` BOOLEAN NOT NULL DEFAULT false,
    `assigned_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `assigned_by` INTEGER NULL,
    UNIQUE INDEX `user_departments_user_id_department_id_key`(`user_id`, `department_id`),
    INDEX `user_departments_user_id_idx`(`user_id`),
    INDEX `user_departments_department_id_idx`(`department_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 15. cron_job_status ----------
CREATE TABLE `cron_job_status` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `job_name` VARCHAR(60) NOT NULL,
    `status` VARCHAR(20) NOT NULL,
    `trigger_type` VARCHAR(20) NOT NULL DEFAULT 'scheduled',
    `started_at` DATETIME(3) NOT NULL,
    `finished_at` DATETIME(3) NULL,
    `duration_ms` INTEGER NULL,
    `error_message` TEXT NULL,
    `metadata` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `cron_job_status_tenant_id_job_name_started_at_idx`(`tenant_id`, `job_name`, `started_at`),
    INDEX `cron_job_status_tenant_id_status_idx`(`tenant_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 16. shipment_templates ----------
CREATE TABLE `shipment_templates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `warehouse_match` VARCHAR(80) NOT NULL,
    `template_name` VARCHAR(120) NOT NULL,
    `file_name` VARCHAR(255) NOT NULL,
    `file_blob` LONGBLOB NOT NULL,
    `file_size` INTEGER NOT NULL,
    `description` TEXT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    INDEX `shipment_templates_tenant_id_is_active_idx`(`tenant_id`, `is_active`),
    INDEX `shipment_templates_tenant_id_warehouse_match_idx`(`tenant_id`, `warehouse_match`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 17. snapshot_rows ----------
CREATE TABLE `snapshot_rows` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `snapshot_id` INTEGER NOT NULL,
    `tenant_id` INTEGER NOT NULL,
    `dept_id` INTEGER NULL,
    `sku` VARCHAR(80) NOT NULL,
    `msku` VARCHAR(80) NULL,
    `asin` VARCHAR(20) NULL,
    `fnsku` VARCHAR(20) NULL,
    `brand` VARCHAR(40) NULL,
    `prod_class` VARCHAR(80) NULL,
    `marketplace` VARCHAR(20) NULL,
    `owner_name` VARCHAR(60) NULL,
    `owner_user_id` INTEGER NULL,
    `fba_a` INTEGER NOT NULL DEFAULT 0,
    `fba_t` INTEGER NOT NULL DEFAULT 0,
    `fba_i` INTEGER NOT NULL DEFAULT 0,
    `wh_tot` INTEGER NOT NULL DEFAULT 0,
    `fac_stock` INTEGER NOT NULL DEFAULT 0,
    `in_prod` INTEGER NOT NULL DEFAULT 0,
    `sum_7` INTEGER NULL,
    `sum_30` INTEGER NULL,
    `sum_60` INTEGER NULL,
    `sum_90` INTEGER NULL,
    `full_data` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `snapshot_rows_snapshot_id_idx`(`snapshot_id`),
    INDEX `snapshot_rows_tenant_id_snapshot_id_idx`(`tenant_id`, `snapshot_id`),
    INDEX `snapshot_rows_tenant_id_sku_idx`(`tenant_id`, `sku`),
    INDEX `snapshot_rows_tenant_id_brand_idx`(`tenant_id`, `brand`),
    INDEX `snapshot_rows_tenant_id_owner_name_idx`(`tenant_id`, `owner_name`),
    INDEX `snapshot_rows_tenant_id_dept_id_idx`(`tenant_id`, `dept_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 18. sku_base_info ----------
CREATE TABLE `sku_base_info` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `owner_name` VARCHAR(60) NULL,
    `sku` VARCHAR(80) NOT NULL,
    `fnsku` VARCHAR(20) NULL,
    `u8c_code` VARCHAR(40) NULL,
    `order_code` VARCHAR(80) NULL,
    `brand_code` VARCHAR(40) NULL,
    `model_name` VARCHAR(40) NULL,
    `product_class` VARCHAR(40) NULL,
    `category` VARCHAR(40) NULL,
    `cost_pcs` DOUBLE NULL,
    `cost_set` DOUBLE NULL,
    `pack_qty` INTEGER NULL,
    `box_qty` INTEGER NULL,
    `inner_len` DOUBLE NULL,
    `inner_wid` DOUBLE NULL,
    `inner_hei` DOUBLE NULL,
    `outer_len` DOUBLE NULL,
    `outer_wid` DOUBLE NULL,
    `outer_hei` DOUBLE NULL,
    `outer_weight` DOUBLE NULL,
    `box_volume` DOUBLE NULL,
    `set_volume` DOUBLE NULL,
    `size_type` VARCHAR(40) NULL,
    `amz_size_tier` VARCHAR(40) NULL,
    `inner_len_in` DOUBLE NULL,
    `inner_wid_in` DOUBLE NULL,
    `inner_hei_in` DOUBLE NULL,
    `outer_len_in` DOUBLE NULL,
    `outer_wid_in` DOUBLE NULL,
    `outer_hei_in` DOUBLE NULL,
    `outer_weight_lb` DOUBLE NULL,
    `uploaded_by` INTEGER NULL,
    `notes` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `sku_base_info_tenant_id_sku_key`(`tenant_id`, `sku`),
    INDEX `sku_base_info_tenant_id_idx`(`tenant_id`),
    INDEX `sku_base_info_tenant_id_brand_code_idx`(`tenant_id`, `brand_code`),
    INDEX `sku_base_info_tenant_id_owner_name_idx`(`tenant_id`, `owner_name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 19. cron_locks ----------
CREATE TABLE `cron_locks` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `task_name` VARCHAR(80) NOT NULL,
    `locked_by` VARCHAR(80) NOT NULL,
    `locked_at` DATETIME(3) NOT NULL,
    `expire_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `cron_locks_task_name_key`(`task_name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- 20. inbound_date_overrides ----------
CREATE TABLE `inbound_date_overrides` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER NOT NULL,
    `sku` VARCHAR(80) NOT NULL,
    `batch_key` VARCHAR(120) NOT NULL,
    `original_date` VARCHAR(20) NULL,
    `override_date` VARCHAR(20) NOT NULL,
    `note` VARCHAR(200) NULL,
    `updated_by` INTEGER NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `inbound_date_overrides_tenant_id_sku_batch_key_key`(`tenant_id`, `sku`, `batch_key`),
    INDEX `inbound_date_overrides_tenant_id_idx`(`tenant_id`),
    INDEX `inbound_date_overrides_tenant_id_sku_idx`(`tenant_id`, `sku`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ============================================================================
-- 外键约束 (放在最后,所有表创建之后)
-- ============================================================================

ALTER TABLE `users` ADD CONSTRAINT `users_tenant_id_fkey`
    FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `skus` ADD CONSTRAINT `skus_tenant_id_fkey`
    FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `skus` ADD CONSTRAINT `skus_owner_id_fkey`
    FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `snapshots` ADD CONSTRAINT `snapshots_tenant_id_fkey`
    FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `inventory_records` ADD CONSTRAINT `inventory_records_snapshot_id_fkey`
    FOREIGN KEY (`snapshot_id`) REFERENCES `snapshots`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `inventory_records` ADD CONSTRAINT `inventory_records_sku_id_fkey`
    FOREIGN KEY (`sku_id`) REFERENCES `skus`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `forecasts` ADD CONSTRAINT `forecasts_sku_id_fkey`
    FOREIGN KEY (`sku_id`) REFERENCES `skus`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `user_departments` ADD CONSTRAINT `user_departments_department_id_fkey`
    FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;
