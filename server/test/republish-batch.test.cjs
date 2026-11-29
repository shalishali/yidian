const assert = require('node:assert/strict');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { DataSource } = require('typeorm');
const { Product, DeliveryConfig } = require('../dist/database/entities');
const { YdisksService } = require('../dist/modules/ydisks.module');
const { ComplianceService } = require('../dist/modules/compliance.module');

test('republishBatch: source gate skips blocked items, resolves executors, posts /api/republish/batch', async () => {
  const db = await new DataSource({
    type: 'better-sqlite3', database: ':memory:',
    entities: [Product, DeliveryConfig], synchronize: true,
  }).initialize();
  try {
    const products = db.getRepository(Product);
    const cfgs = db.getRepository(DeliveryConfig);
    await products.insert([
      { goodsId: '9000000000101', storeName: '甲·允许', sourceType: 'self_scan' },
      { goodsId: '9000000000102', storeName: '乙·未标注', sourceType: null },
      { goodsId: '9000000000103', storeName: '丙·点校本', sourceType: 'collated' },
      { goodsId: '9000000000104', storeName: '丁·ModeB', sourceType: 'public_scan' },
    ]);
    await cfgs.insert([
      { goodsId: '9000000000101' },
      { goodsId: '9000000000104', executor: 'yidian' },
    ]);
    const calls = [];
    const logCalls = [];
    const pan = { callXy: async (method, path, body, timeout) => { calls.push({ method, path, body, timeout }); return { task_id: 't-1', count: 2 }; } };
    const logs = { add: async (m, a, ok, detail) => { logCalls.push({ m, a, ok, detail }); } };
    const svc = new YdisksService(null, products, cfgs, null, pan, logs, null, null, new ComplianceService(null));
    const r = await svc.republishBatch(['9000000000101', '9000000000102', '9000000000103', '9000000000104']);
    // gate: 甲过(self_scan), 乙拦(未标注), 丙拦(collated), 丁过(public_domain)
    assert.equal(r.queued, 2);
    assert.equal(r.skipped.length, 2);
    assert.deepEqual(r.skipped.map(s => s.id), ['9000000000102', '9000000000103']);
    assert.ok(r.skipped[0].reason.includes('未标注'));
    assert.ok(r.skipped[1].reason.includes('点校本'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'post');
    assert.equal(calls[0].path, '/api/republish/batch');
    // executor 解析 + title 透传(供 xy 按标题反查首发档案)
    assert.deepEqual(calls[0].body.items, [
      { id: '9000000000101', executor: 'ydisks', title: '甲·允许' },
      { id: '9000000000104', executor: 'yidian', title: '丁·ModeB' },
    ]);
    assert.equal(r.task_id, 't-1');
    assert.equal(logCalls.length, 1);
    assert.equal(logCalls[0].m, '流水线');
    assert.ok(logCalls[0].detail.includes('未标注'));
  } finally { await db.destroy(); }
});

test('republishBatch: all blocked → HttpException 400, xy not called', async () => {
  const db = await new DataSource({
    type: 'better-sqlite3', database: ':memory:',
    entities: [Product, DeliveryConfig], synchronize: true,
  }).initialize();
  try {
    const products = db.getRepository(Product);
    await products.insert([
      { goodsId: '9000000000201', storeName: '未标注一', sourceType: null },
      { goodsId: '9000000000202', storeName: '未标注二', sourceType: null },
    ]);
    let xyCalled = 0;
    const pan = { callXy: async () => { xyCalled++; return {}; } };
    const svc = new YdisksService(null, products, db.getRepository(DeliveryConfig), null, pan, { add: async () => {} }, null, null, new ComplianceService(null));
    await assert.rejects(
      () => svc.republishBatch(['9000000000201', '9000000000202']),
      (e) => e.status === 400 && /全部 2 件/.test(e.message),
    );
    assert.equal(xyCalled, 0);
  } finally { await db.destroy(); }
});

test('republishBatch: in_place=true 透传给 xy（原地换图模式）', async () => {
  const db = await new DataSource({
    type: 'better-sqlite3', database: ':memory:',
    entities: [Product, DeliveryConfig], synchronize: true,
  }).initialize();
  try {
    const products = db.getRepository(Product);
    const cfgs = db.getRepository(DeliveryConfig);
    await products.insert({ goodsId: '9000000000301', storeName: '甲·原地', sourceType: 'self_scan' });
    const calls = [];
    const pan = { callXy: async (method, path, body) => { calls.push({ method, path, body }); return { task_id: 't-2', count: 1 }; } };
    const logCalls = [];
    const svc = new YdisksService(null, products, cfgs, null, pan, { add: async (m, a, ok, d) => { logCalls.push({ m, a, ok, d }); } }, null, null, new ComplianceService(null));
    const r = await svc.republishBatch(['9000000000301'], true);
    assert.equal(r.queued, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.in_place, true);
    assert.deepEqual(calls[0].body.items, [{ id: '9000000000301', executor: 'ydisks', title: '甲·原地' }]);
    assert.ok(logCalls[0].a.includes('原地换图'));
    // 默认(false)不带原地标记
    const calls2 = [];
    const pan2 = { callXy: async (method, path, body) => { calls2.push({ body }); return { task_id: 't-3' }; } };
    const svc2 = new YdisksService(null, products, cfgs, null, pan2, { add: async () => {} }, null, null, new ComplianceService(null));
    await svc2.republishBatch(['9000000000301']);
    assert.equal(calls2[0].body.in_place, false);
  } finally { await db.destroy(); }
});
