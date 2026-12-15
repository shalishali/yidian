-- 2026-12-15 发货并发/幂等安全（应用启动时 ensureDeliverySchema 自动幂等执行）
ALTER TABLE "cdk_card" ADD COLUMN "usedAttemptId" text;
ALTER TABLE "xy_order" ADD COLUMN "deliveryState" text NOT NULL DEFAULT '';
ALTER TABLE "xy_order" ADD COLUMN "deliveryAttemptId" text;
ALTER TABLE "xy_order" ADD COLUMN "deliveryLeaseUntil" text;
ALTER TABLE "xy_order" ADD COLUMN "deliveryRetryCount" integer NOT NULL DEFAULT 0;
ALTER TABLE "xy_order" ADD COLUMN "deliveryNextRetryAt" text;
ALTER TABLE "xy_order" ADD COLUMN "deliveryLastError" text;
ALTER TABLE "xy_order" ADD COLUMN "stockDeducted" integer NOT NULL DEFAULT 0;
ALTER TABLE "xy_order" ADD COLUMN "giftState" text NOT NULL DEFAULT '';
ALTER TABLE "xy_order" ADD COLUMN "giftLastError" text;
ALTER TABLE "xy_order" ADD COLUMN "giftAttemptId" text;
ALTER TABLE "xy_order" ADD COLUMN "giftLeaseUntil" text;
-- deliveryState: '' 未处理 | sending 发送中 | retryable 可重试 | blocked 需人工处理
--               send_unknown 发送结果不明（禁止自动重发）| confirm_pending 已发送待确认 | done 已完成
-- stockDeducted: 0 未预扣 | 1 已预扣/结果不明保留 | 2 已最终扣减
-- 旧单回填由 ensureDeliverySchema 按非空 deliveryContent 推导，迁移前请备份 data/yidian.db。
