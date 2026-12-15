import { DataSource } from 'typeorm';

/** 幂等补齐发货安全列；生产默认关闭 synchronize，因此启动时必须先确保列存在。 */
export async function ensureDeliverySchema(ds: DataSource): Promise<void> {
  const hasCol = async (table: string, col: string) => {
    const cols: any[] = await ds.query(`PRAGMA table_info("${table}")`);
    return cols.some((c) => c.name === col);
  };
  const add = async (table: string, col: string, ddl: string) => {
    if (await hasCol(table, col)) return false;
    await ds.query(`ALTER TABLE "${table}" ADD COLUMN "${col}" ${ddl}`);
    return true;
  };
  if (!(await hasCol('xy_order', 'orderId'))) return;
  await add('cdk_card', 'usedAttemptId', 'text');
  await add('xy_order', 'deliveryState', "text NOT NULL DEFAULT ''");
  await add('xy_order', 'deliveryAttemptId', 'text');
  await add('xy_order', 'deliveryLeaseUntil', 'text');
  await add('xy_order', 'deliveryRetryCount', 'integer NOT NULL DEFAULT 0');
  await add('xy_order', 'deliveryNextRetryAt', 'text');
  await add('xy_order', 'deliveryLastError', 'text');
  await add('xy_order', 'stockDeducted', 'integer NOT NULL DEFAULT 0');
  await add('xy_order', 'giftState', "text NOT NULL DEFAULT ''");
  await add('xy_order', 'giftAttemptId', 'text');
  await add('xy_order', 'giftLeaseUntil', 'text');
  await add('xy_order', 'giftLastError', 'text');
  // 每次启动只补未标记且已有发货内容的旧行（手动执行 SQL 后再启动也能回填）；空文案不猜测已发送。
  const rows: any[] = await ds.query("SELECT \"orderId\", \"deliveryContent\" FROM \"xy_order\" WHERE COALESCE(\"deliveryState\", '') = '' AND \"deliveryContent\" IS NOT NULL AND \"deliveryContent\" <> ''");
  for (const row of rows) {
    let content: any = null;
    try {
      content = typeof row.deliveryContent === 'string'
        ? JSON.parse(row.deliveryContent) : row.deliveryContent;
    } catch { /* 无效旧 JSON 留给后续人工处理 */ }
    if (!content || typeof content !== 'object' || Array.isArray(content)) continue;
    const keys = Object.keys(content).filter((k) => content[k] !== undefined && content[k] !== null && content[k] !== '');
    const state = keys.length ? 'done' : '';
    const gift = content.gift !== undefined && content.gift !== null && content.gift !== '';
    const stock = keys.length ? 2 : 0;
    await ds.query(
      'UPDATE "xy_order" SET "deliveryState" = ?, "giftState" = ?, "stockDeducted" = ? WHERE "orderId" = ?',
      [state, gift ? 'done' : '', stock, row.orderId],
    );
  }
}
