-- 2026-11-29: P2.1 官方数据罗盘成交指标列（近1天口径）。
-- 幂等：列已存在时对应 ALTER 失败但不破坏数据；生产部署前先检查列是否存在（部署脚本会跳过已存在列）。
PRAGMA foreign_keys=OFF;
BEGIN;
ALTER TABLE product ADD COLUMN chatUv INTEGER;
ALTER TABLE product ADD COLUMN payByrCnt INTEGER;
ALTER TABLE product ADD COLUMN payOrdCnt INTEGER;
ALTER TABLE product ADD COLUMN payAmt REAL;
ALTER TABLE product ADD COLUMN payUcvr TEXT;
ALTER TABLE product ADD COLUMN rfdOrdCnt INTEGER;
ALTER TABLE product ADD COLUMN rfdAmt REAL;
ALTER TABLE product ADD COLUMN daysOnShelf INTEGER;
ALTER TABLE product ADD COLUMN chnlCate TEXT;
ALTER TABLE product ADD COLUMN compassCollectedAt TEXT;
COMMIT;
