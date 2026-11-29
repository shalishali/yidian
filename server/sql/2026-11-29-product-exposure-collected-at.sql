-- 2026-11-29: 曝光采集时间列（官方数据罗盘 showPv 口径）。
-- 幂等：列已存在时本脚本失败但不破坏数据；生产部署前先检查列是否存在。
PRAGMA foreign_keys=OFF;
BEGIN;
ALTER TABLE product ADD COLUMN exposureCollectedAt TEXT;
COMMIT;
