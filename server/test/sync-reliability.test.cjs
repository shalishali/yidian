const assert = require('node:assert/strict');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { YdisksService } = require('../dist/modules/ydisks.module');
const { SchedulerService } = require('../dist/modules/tasks.module');
const { ProductService } = require('../dist/modules/product.module');

test('product display hides legacy metrics and preserves a collected zero', () => {
  const service = new ProductService();
  const row = { exposure: 950, browse: 110 };
  assert.deepEqual(service.trafficStats(row), {
    exposureNum: null, browseCount: null,
    exposureCollectedAt: null, browseCollectedAt: null,
    chatUv: null, payByrCnt: null, payOrdCnt: null, payAmt: null, payUcvr: null,
    rfdOrdCnt: null, rfdAmt: null, daysOnShelf: null, chnlCate: null, compassCollectedAt: null,
  });
  const stamp = '2026-11-28T18:00:00.000Z';
  assert.deepEqual(service.trafficStats({ ...row, browse: 0, browseCollectedAt: stamp }), {
    exposureNum: null, browseCount: 0,
    exposureCollectedAt: null, browseCollectedAt: stamp,
    chatUv: null, payByrCnt: null, payOrdCnt: null, payAmt: null, payUcvr: null,
    rfdOrdCnt: null, rfdAmt: null, daysOnShelf: null, chnlCate: null, compassCollectedAt: null,
  });
  assert.equal(service.trafficStats({ ...row, exposure: 0, exposureCollectedAt: stamp }).exposureNum, 0);
  // 罗盘成交指标：采集时间存在才展示（含采集到的 0）。
  assert.deepEqual(service.trafficStats({ ...row, payOrdCnt: 0, payAmt: 0, compassCollectedAt: stamp }),
    { ...service.trafficStats(row), payOrdCnt: 0, payAmt: 0, compassCollectedAt: stamp });
  assert.equal(service.trafficStats({ ...row, payOrdCnt: 3 }).payOrdCnt, null);
});

function itemFixture(snapshot, rules, engineRows = [], opts = {}) {
  const calls = [];
  const rows = new Map([
    ['10000001', { goodsId: '10000001', itemStatus: 1, polishingOpen: 0, ydisksRule: 1 }],
    ['10000002', { goodsId: '10000002', itemStatus: 1, polishingOpen: 0, ydisksRule: 1 }],
  ]);
  const tx = { createQueryBuilder() {
    let change, ids;
    return { update() { return this; }, set(value) { change = value; return this; },
      where(_, params) { ids = params.ids; return this; }, async execute() {
        for (const [id, row] of rows) if (!ids || ids.includes(id)) Object.assign(row, change);
      } };
  } };
  const products = {
    findOne: async ({ where }) => rows.get(where.goodsId),
    create: row => row,
    save: async row => { (Array.isArray(row) ? row : [row]).forEach(r => rows.set(r.goodsId, r)); },
    find: async ({ where }) => [...rows.values()].filter(r => where.itemStatus === undefined || r.itemStatus === where.itemStatus),
    manager: { transaction: async work => { calls.push('transaction'); await work(tx); } },
  };
  const pan = { async callXy(_, path) {
    calls.push(path);
    if (path === '/api/yd/accounts') return opts.accounts ?? {};
    if (path === '/api/yd/items/get-all-from-account') return opts.refresh ?? {};
    if (path === '/api/mtop/items') return snapshot;
    if (path === '/api/items?limit=0') return [{ item_id: '10000002', nocargo: true }];
    if (path === '/api/yd/items') return engineRows;
    if (path.startsWith('/api/yd/automation-rules?')) return typeof rules === 'function' ? rules(path) : rules;
    return {};
  } };
  const configs = { findOne: async () => ({}), save: async () => {} };
  const service = new YdisksService(null, products, configs, null, pan, { add: async () => {} });
  return { service, calls, rows };
}

test('partial mtop list cannot delist missing items, and concurrent syncs share one run', async () => {
  const { service, calls, rows } = itemFixture({ count: 1, pages: 1, items: [{ item_id: '10000001' }] }, []);
  const first = service.syncItems();
  assert.equal(service.syncItems(), first);
  assert.deepEqual(await first, { synced: 1 });
  assert.equal(calls.filter(x => x === '/api/mtop/items').length, 1);
  assert.equal(rows.get('10000002').itemStatus, 1);
  assert.equal(rows.get('10000001').polishingOpen, 0);
  assert.equal(rows.get('10000001').ydisksRule, 0);
  assert.ok(calls.includes('/api/items?limit=0'));
});

test('partial rule snapshot preserves flags and engine fallback cannot delist via stale archive', async () => {
  const { service, calls, rows } = itemFixture({ error: 'NOT_LOGIN' }, { data: [], total: 10, total_pages: 2 }, [
    { item_id: '10000001', item_title: 'stale engine listing' },
  ]);
  await service.syncItems();
  assert.ok(calls.includes('/api/yd/items'));
  assert.ok(!calls.includes('transaction'));
  assert.equal(rows.get('10000001').itemStatus, 1);
  assert.equal(rows.get('10000002').itemStatus, 1);
  rows.get('10000001').itemStatus = 0;
  await service.syncItems();
  assert.equal(rows.get('10000001').itemStatus, 0, 'engine fallback must not reactivate an existing item');
});

test('only enabled paid card rules count as coverage', async () => {
  const action = { enabled: true, action_type: 'send_card', card_id: 23 };
  const { service, rows } = itemFixture(null, [
    { item_id: '10000001', trigger_type: 'order_paid', enabled: true, actions: [action] },
    { item_id: '10000002', trigger_type: 'order_paid', enabled: false, actions: [action] },
  ]);
  await service.syncItems();
  assert.equal(rows.get('10000001').ydisksRule, 1);
  assert.equal(rows.get('10000002').ydisksRule, 0);
});

test('rule coverage includes later pages, but duplicate IDs preserve prior flags', async () => {
  const firstRows = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, enabled: false, trigger_type: 'order_paid' }));
  for (const duplicate of [false, true]) {
    const fixture = itemFixture(null, path => {
      const page = Number(new URLSearchParams(path.split('?')[1]).get('page'));
      return { success: true, total: 101, total_pages: 2, page_size: 100, page,
        data: page === 1 ? firstRows : [{ id: duplicate ? 100 : 101, item_id: '10000002', enabled: true,
          trigger_type: 'order_paid', actions: [{ enabled: true, action_type: 'send_card', card_id: 17 }] }] };
    });
    await fixture.service.syncItems();
    assert.ok(fixture.calls.includes('/api/yd/automation-rules?page=2&page_size=100'));
    assert.equal(fixture.calls.includes('transaction'), !duplicate);
    assert.equal(fixture.rows.get('10000001').ydisksRule, duplicate ? 1 : 0);
    assert.equal(fixture.rows.get('10000002').ydisksRule, 1);
  }
  for (const malformed of [
    { success: true, total: 2, total_pages: 1, page: 1, page_size: 100, data: [] },
    { success: true, total: 100, total_pages: 1, page: 2, page_size: 100, data: firstRows },
  ]) {
    const fixture = itemFixture(null, malformed);
    await fixture.service.syncItems();
    assert.ok(!fixture.calls.includes('transaction'));
    assert.equal(fixture.rows.get('10000001').ydisksRule, 1);
  }
});

function browseFixture(compass, probe = { state: 'SUCCESS', page_login: true }) {
  const writes = [];
  const service = new SchedulerService({
    find: async () => [{ goodsId: '10000001' }, { goodsId: '10000002' }],
    update: async (...args) => { writes.push(args); return { affected: 1 }; },
  }, null, null, null, null, null, null, { add: async () => {} }, null, null, {
    callXy: async (_, path) => String(path).includes('login_check') ? probe : compass,
  });
  return { service, writes, status: service.stats.tasks.browse_stats };
}

test('compass statistics accept zero, reject negative/malformed, and ignore offline items', async () => {
  const { service, writes, status } = browseFixture({ ok: true, list: [
    { itmId: '10000001', showPv: 0, ipv: '228', chatUv: 3, payByrCnt: '3', payOrdCnt: 3,
      payAmt: '1.40', ipvPayUcvr: '27.27%', crtRfdOrdCnt: 0, crtRfdAmt: '0.00',
      daysOnShelf: 21, chnlCateIndustryName: '图书期刊', chnlCateLevel2Name: '图书期刊' },
    { itmId: '10000002', showPv: -5, ipv: 'bad', payAmt: 'x', payUcvr: 'abc', crtRfdOrdCnt: -1 },
    { itmId: '10000003', showPv: 12, ipv: 4 },
  ] });
  await service.browseStats();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0][0], { goodsId: '10000001', itemStatus: 1 });
  assert.equal(writes[0][1].exposure, 0);
  assert.equal(writes[0][1].browse, 228);
  assert.match(writes[0][1].exposureCollectedAt, /^\d{4}-\d\d-\d\dT/);
  // 成交指标：字符串数字/金额/转化率/类目归一全部落库；重复段名去重。
  assert.equal(writes[0][1].chatUv, 3);
  assert.equal(writes[0][1].payByrCnt, 3);
  assert.equal(writes[0][1].payOrdCnt, 3);
  assert.equal(writes[0][1].payAmt, 1.4);
  assert.equal(writes[0][1].payUcvr, '27.27%');
  assert.equal(writes[0][1].rfdOrdCnt, 0);
  assert.equal(writes[0][1].rfdAmt, 0);
  assert.equal(writes[0][1].daysOnShelf, 21);
  assert.equal(writes[0][1].chnlCate, '图书期刊');
  assert.equal(writes[0][1].compassCollectedAt, writes[0][1].exposureCollectedAt);
  // 未在售商品(10000003)不在 repo 返回里 → 不写; 10000002 负数/坏值不写。
  assert.equal(writes.some(w => w[0].goodsId === '10000002'), false);
  assert.equal(writes.some(w => w[0].goodsId === '10000003'), false);
  assert.equal(status.count, 1);
  assert.ok(status.last_at);
});

test('probe-dead or invalid compass responses never advance last successful update', async () => {
  for (const [probe, compass] of [
    [{ state: 'PAGE_DEAD', page_login: false }, { ok: true, list: [{ itmId: '10000001', showPv: 5, ipv: 5 }] }],
    [{ state: 'SUCCESS', page_login: true }, { ok: true, list: [] }],
    [{ state: 'SUCCESS', page_login: true }, { ok: false, error: 'ret:FAIL_SYS_SESSION_EXPIRED' }],
  ]) {
    const { service, writes, status } = browseFixture(compass, probe);
    await service.browseStats();
    assert.equal(writes.length, 0);
    assert.equal(status.last_at, null);
    assert.ok(status.last_error);
  }
});

test('engine platform refresh is authoritative: missing items delist, new items upsert', async () => {
  const { service, calls, rows } = itemFixture(null, [], [
    { item_id: '10000001', item_title: 'still live' },
    { item_id: '10000003', item_title: 'brand new' },
  ], { accounts: ['ACC1'], refresh: { success: true, total_count: 2, saved_count: 2 } });
  assert.deepEqual(await service.syncItems(), { synced: 2 });
  assert.ok(calls.includes('/api/yd/items/get-all-from-account'));
  assert.ok(!calls.includes('/api/mtop/items'), 'mtop 不必再探测——引擎刷新已给出权威名单');
  assert.equal(rows.get('10000001').itemStatus, 1);
  assert.equal(rows.get('10000002').itemStatus, 0, '平台名单缺失 → 自动下架');
  assert.equal(rows.get('10000002').isShow, 0);
  assert.equal(rows.get('10000003').itemStatus, 1, '平台新商品 → upsert');
});

test('engine refresh reactivates a row previously marked off in yidian', async () => {
  const { service, rows } = itemFixture(null, [], [
    { item_id: '10000001' }, { item_id: '10000002' },
  ], { accounts: ['ACC1'], refresh: { success: true, total_count: 2 } });
  rows.get('10000002').itemStatus = 0;
  await service.syncItems();
  assert.equal(rows.get('10000002').itemStatus, 1, '权威名单里在售 → 重新激活');
});

test('sold-out off-shelf (quan=0) rows are not resurrected by sync', async () => {
  const { service, rows } = itemFixture(null, [], [
    { item_id: '10000001' }, { item_id: '10000002' },
  ], { accounts: ['ACC1'], refresh: { success: true, total_count: 2 } });
  // 售罄式下架产物: 平台 listing 以售罄态留在在售名单, 但库存已清零
  rows.get('10000002').itemStatus = 0;
  rows.get('10000002').quan = 0;
  await service.syncItems();
  assert.equal(rows.get('10000002').itemStatus, 0, 'quan=0 的下架行不复活（售罄式下架保持）');
  assert.equal(rows.get('10000001').itemStatus, 1, '有库存的行照常在售');
});

test('empty or failed engine refresh keeps conservative fallback', async () => {
  for (const refresh of [{ success: true, total_count: 0 }, { success: false }]) {
    const { service, calls, rows } = itemFixture(null, [], [{ item_id: '10000001' }],
      { accounts: ['ACC1'], refresh });
    await service.syncItems();
    assert.ok(calls.includes('/api/mtop/items'), '刷新不可信 → 回退 mtop');
    assert.equal(rows.get('10000002').itemStatus, 1, '非权威来源不按缺项下架');
  }
});
