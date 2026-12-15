const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const {
  XyOrder, OrderLog, Product, DeliveryConfig, BasicConfig, Blacklist, RateConfig,
  RateRecord, ReplyRule, MessageTemplate, GrouponOrder, CdkType, CdkCard, NotifyConfig,
} = require('../dist/database/entities');
const { EngineService } = require('../dist/modules/engine.module');
const { CdkService } = require('../dist/modules/cdk.module');

const repositories = [
  XyOrder, OrderLog, Product, DeliveryConfig, BasicConfig, Blacklist, RateConfig,
  RateRecord, ReplyRule, MessageTemplate, GrouponOrder, CdkType, CdkCard, NotifyConfig,
];

async function fixture(pan) {
  const db = await new DataSource({
    type: 'better-sqlite3', database: ':memory:', entities: repositories, synchronize: true,
  }).initialize();
  const logs = { entries: [], async add(...args) { this.entries.push(args); return {}; } };
  const cdk = new CdkService(db, db.getRepository(CdkType), db.getRepository(CdkCard),
    db.getRepository(NotifyConfig), logs, { send: async () => {} });
  const engine = new EngineService(
    db.getRepository(XyOrder), db.getRepository(OrderLog), db.getRepository(Product),
    db.getRepository(DeliveryConfig), db.getRepository(BasicConfig),
    { findOne: async () => null }, db.getRepository(RateConfig), db.getRepository(RateRecord),
    db.getRepository(ReplyRule), db.getRepository(MessageTemplate), db.getRepository(GrouponOrder),
    cdk, logs, pan,
  );
  await db.getRepository(BasicConfig).save([
    { key: 'basics', value: JSON.stringify({ automatic_shipping: 1 }) },
    { key: 'mode_b_live', value: '1' },
    { key: 'ship_split_cfg', value: JSON.stringify({ enabled: 0, thanks: '', wrap: '' }) },
    { key: 'shipping_declaration', value: JSON.stringify({ template: '' }) },
  ]);
  await db.getRepository(DeliveryConfig).save({
    goodsId: 'g1', diskType: 0, cdkTypeId: 1, cdkSendNum: 1, executor: 'yidian',
    autoOffshelf: 0, purchaseLimit: {}, shippingEvidence: {}, addendumState: 0,
  });
  await db.getRepository(Product).save({ goodsId: 'g1', storeName: 'book', quan: 10, ficti: 0, itemStatus: 1, isVirtual: 0 });
  await db.getRepository(XyOrder).save({
    orderId: '123456789012', goodsId: 'g1', title: 'book', buyerUid: 'buyer-1', buyerNick: 'buyer',
    isReal: 1, orderStatus: 1, totalNum: 2, money: 20, payTime: new Date().toISOString(),
  });
  await db.getRepository(CdkType).save({ id: 1, name: 'cards', stockWarn: 0 });
  for (let i = 1; i <= 6; i++) {
    await db.getRepository(CdkCard).save({ typeId: 1, typeName: 'cards', cardNo: 'CARD-' + i, cardPwd: 'P' + i, status: 0 });
  }
  return { db, engine, cdk, logs };
}

function sessionFixture(messages, confirm = { results: [{ order_id: '123456789012', success: true }] }) {
  const calls = [];
  const pan = { async callXy(_, path, body) {
    calls.push({ path, body });
    if (path.startsWith('/api/yd/chat/sessions?')) return { sessions: [{ chat_id: 'chat-1', peer_user_id: 'buyer-1' }] };
    if (path === '/api/yd/chat/messages') return typeof messages === 'function' ? messages(body, calls) : messages ?? { success: true };
    if (path === '/api/yd/orders/manual-ship') return confirm;
    throw new Error('unexpected ' + path);
  } };
  return { pan, calls };
}

function cards(db) { return db.getRepository(CdkCard).find({ order: { id: 'ASC' } }); }

test('concurrent same-order shipment sends once, deducts stock once, and allows legacy manual resend exactly once', async () => {
  const { pan, calls } = sessionFixture(async () => { await new Promise(r => setTimeout(r, 30)); return { success: true }; });
  const { db, engine, cdk } = await fixture(pan);
  const [a, b] = await Promise.all([
    engine.shipReal('123456789012', { force: true }),
    engine.shipReal('123456789012', { force: true }),
  ]);
  assert.equal([a.ok, b.ok].filter(Boolean).length, 1, JSON.stringify([a, b]));
  assert.equal(calls.filter(c => c.path === '/api/yd/chat/messages').length, 1);
  assert.equal((await db.getRepository(Product).findOneBy({ goodsId: 'g1' })).quan, 8);
  const afterFirst = await cards(db);
  assert.equal(afterFirst.filter(c => c.status === 1).length, 2);
  const attemptA = afterFirst.find(c => c.status === 1).usedAttemptId;

  const again = await engine.shipReal('123456789012', { force: true });
  assert.equal(again.ok, false);
  assert.equal(calls.filter(c => c.path === '/api/yd/chat/messages').length, 1);
  const forced = await engine.shipReal('123456789012', { force: true, allowResend: true });
  assert.equal(forced.ok, true);
  assert.equal(calls.filter(c => c.path === '/api/yd/chat/messages').length, 2);
  const afterSecond = await cards(db);
  const attemptB = afterSecond.find(c => c.usedAttemptId && c.usedAttemptId !== attemptA).usedAttemptId;
  assert.notEqual(attemptA, attemptB);
  assert.equal(afterSecond.filter(c => c.status === 1).length, 4);
  assert.equal((await db.getRepository(Product).findOneBy({ goodsId: 'g1' })).quan, 8, 'resend must not deduct stock twice');
  assert.equal(await cdk.returnCards('123456789012', attemptA), 0, 'old attempt cannot refund newer shipment');
  assert.equal((await cards(db)).filter(c => c.status === 1).length, 4);
  await db.destroy();
});

test('definite send rejection returns only this attempt cards and stock, and auto retry honors backoff', async () => {
  let reject = true;
  const { pan, calls } = sessionFixture(() => {
    if (reject) { const e = new Error('rejected'); e.xyError = { uncertain: false }; throw e; }
    return { success: true };
  });
  const { db, engine } = await fixture(pan);
  const first = await engine.shipReal('123456789012');
  assert.equal(first.ok, false);
  let order = await db.getRepository(XyOrder).findOneBy({ orderId: '123456789012' });
  assert.equal(order.deliveryState, 'retryable');
  assert.equal(order.stockDeducted, 0);
  assert.equal((await db.getRepository(Product).findOneBy({ goodsId: 'g1' })).quan, 10);
  assert.equal((await cards(db)).filter(c => c.status === 0).length, 6);
  const immediate = await engine.shipReal('123456789012');
  assert.equal(immediate.ok, false, 'backoff must prevent immediate retry');

  reject = false;
  await db.getRepository(XyOrder).update({ orderId: order.orderId }, { deliveryNextRetryAt: new Date(Date.now() - 1000).toISOString() });
  const due = await engine.processDueDeliveries(10);
  assert.deepEqual({ attempted: due.attempted, ok: due.ok, failed: due.failed }, { attempted: 1, ok: 1, failed: 0 });
  order = await db.getRepository(XyOrder).findOneBy({ orderId: '123456789012' });
  assert.equal(order.deliveryState, 'done');
  assert.equal(order.stockDeducted, 2);
  assert.equal((await db.getRepository(Product).findOneBy({ goodsId: 'g1' })).quan, 8);
  assert.equal((await cards(db)).filter(c => c.status === 1).length, 2);
  await db.destroy();
});

test('ambiguous send keeps reserved cards and stock, blocks automatic retry, and stale lease is quarantined', async () => {
  const { pan, calls } = sessionFixture(() => {
    const e = new Error('timeout'); e.xyError = { uncertain: true }; throw e;
  });
  const { db, engine } = await fixture(pan);
  const first = await engine.shipReal('123456789012');
  assert.equal(first.ok, false);
  let order = await db.getRepository(XyOrder).findOneBy({ orderId: '123456789012' });
  assert.equal(order.deliveryState, 'send_unknown');
  assert.equal(order.stockDeducted, 1);
  assert.equal((await db.getRepository(Product).findOneBy({ goodsId: 'g1' })).quan, 8);
  assert.equal((await cards(db)).filter(c => c.status === 1).length, 2);
  const second = await engine.shipReal('123456789012');
  assert.equal(second.ok, false);
  assert.equal(calls.filter(c => c.path === '/api/yd/chat/messages').length, 1);

  await db.getRepository(XyOrder).update({ orderId: order.orderId }, {
    deliveryState: 'sending', deliveryAttemptId: 'crashed', deliveryLeaseUntil: new Date(Date.now() - 1000).toISOString(),
  });
  await engine.sweepDeliveryLeases();
  order = await db.getRepository(XyOrder).findOneBy({ orderId: '123456789012' });
  assert.equal(order.deliveryState, 'send_unknown');
  assert.equal(order.deliveryAttemptId, null);
  assert.equal((await cards(db)).filter(c => c.status === 1).length, 2);
  await db.destroy();
});

test('HTTP 200 explicit failure is rolled back, and unconfirmed platform acknowledgement stays confirm_pending', async () => {
  const failed = sessionFixture({ success: false, error: 'api rejected' });
  const one = await fixture(failed.pan);
  const r1 = await one.engine.shipReal('123456789012');
  assert.equal(r1.ok, false);
  assert.equal((await cards(one.db)).filter(c => c.status === 0).length, 6);
  assert.equal((await one.db.getRepository(Product).findOneBy({ goodsId: 'g1' })).quan, 10);
  await one.db.destroy();

  const unconfirmed = sessionFixture({ success: true }, { success: 1, results: [{ order_id: '123456789012', success: false, message: 'not yet' }] });
  const two = await fixture(unconfirmed.pan);
  const r2 = await two.engine.shipReal('123456789012');
  assert.equal(r2.ok, true);
  assert.equal(r2.confirmed, false);
  const order = await two.db.getRepository(XyOrder).findOneBy({ orderId: '123456789012' });
  assert.equal(order.deliveryState, 'confirm_pending');
  assert.equal(order.stockDeducted, 2);
  assert.equal((await cards(two.db)).filter(c => c.status === 1).length, 2);
  const blocked = await two.engine.shipReal('123456789012', { force: true });
  assert.equal(blocked.ok, false);
  assert.equal(unconfirmed.calls.filter(c => c.path === '/api/yd/chat/messages').length, 1);
  await two.db.destroy();
});
