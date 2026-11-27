-- P0.4 库存来源标记（本地开发库可用 DB_SYNC=1 重启自动建列；生产部署执行本脚本）
-- sourceType: self_scan=自扫描 public_scan=公有域扫描 collated=点校本 modern_reprint=现代整理影印 database=数据库
-- 仅 self_scan / public_scan 允许发布与重发布（compliance.gateSources 白名单）
ALTER TABLE "product" ADD COLUMN "sourceType" TEXT;
