const assert = require('node:assert/strict');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { DataSource } = require('typeorm');
const { XyOrder } = require('../dist/database/entities');
const { YdisksService } = require('../dist/modules/ydisks.module');

test('nickname enrichment scheduler is single-flight and throttled', async () => {
  const service = new YdisksService(null, null, null, null, null, null, null, null, null);
  let calls = 0;
  let release;
  service.enrichBuyerNicks = () => {
    calls++;
    return new Promise(resolve => { release = resolve; });
  };
  service.scheduleNickEnrichment();
  service.scheduleNickEnrichment();
  assert.equal(calls, 1);
  release(1);
  await service.nickSync;
  service.scheduleNickEnrichment();
  assert.equal(calls, 1);
});

test('nickname writes preserve shipping fields and respect live buyer and nickname values', async () => {
  const db = await new DataSource({type: 'better-sqlite3', database: ':memory:', entities: [XyOrder], synchronize: true}).initialize();
  try {
    const repo = db.getRepository(XyOrder);
    await repo.insert([
      {orderId:'a', buyerUid:'101', buyerNick:'101', isReal:1, orderStatus:2, deliveryContent:'sent'},
      {orderId:'b', buyerUid:'202', buyerNick:'newer', isReal:1},
      {orderId:'c', buyerUid:'303', buyerNick:'', isReal:1},
      {orderId:'d', buyerUid:'404', buyerNick:'', isReal:0},
      {orderId:'e', buyerUid:'505', buyerNick:'', isReal:1},
    ]);
    const service = new YdisksService(repo, null, null, null, {callXy: async () => ({ret:['SUCCESS'],data:{module:{items:[{buyerInfoVO:{buyerId:'505',userNick:'fallback'}}]}}})}, {add: async () => {}});
    service.nickFromEngineSessions = () => new Map([['101','alice'],['404','demo']]);
    assert.equal(await service.fillBuyerNick({orderId:'b', buyerUid:'202'}, 'stale'), false);
    assert.equal(await service.fillBuyerNick({orderId:'c', buyerUid:'old'}, 'stale'), false);
    assert.equal(await service.enrichBuyerNicks(), 2);
    const a = await repo.findOneByOrFail({orderId:'a'});
    assert.deepEqual([a.buyerNick,a.orderStatus,a.deliveryContent], ['alice',2,'sent']);
    const rows = await repo.findByIds(['b','c','d','e']);
    assert.deepEqual(Object.fromEntries(rows.map(o => [o.orderId,o.buyerNick])), {b:'newer',c:'',d:'',e:'fallback'});
  } finally { await db.destroy(); }
});

test('order polling neither waits for nickname work nor rewrites a nickname updated after reading', async () => {
  const db = await new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [XyOrder], synchronize: true }).initialize();
  try {
    const repo = db.getRepository(XyOrder);
    await repo.insert({ orderId: 'existing', buyerUid: '101', buyerNick: '101', isReal: 1, orderStatus: 1 });
    const orders = {
      findOne: options => repo.findOne(options),
      async save(row) {
        await repo.update({ orderId: row.orderId }, { buyerNick: 'concurrent' });
        return repo.save(row);
      },
    };
    const service = new YdisksService(orders, null, null, null, {
      callXy: async () => ({ total: 1, data: [{ order_id: 'existing', order_status: 'shipped' }] }),
    });
    let release;
    service.enrichBuyerNicks = () => new Promise(resolve => { release = resolve; });
    assert.deepEqual(await service.syncOrders(), { synced: 1, fresh: 0 });
    assert.ok(service.nickSync);
    release(0);
    await service.nickSync;
    const row = await repo.findOneByOrFail({ orderId: 'existing' });
    assert.deepEqual([row.buyerNick, row.buyerUid, row.orderStatus], ['concurrent', '101', 2]);
  } finally { await db.destroy(); }
});
