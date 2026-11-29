const assert = require('node:assert/strict');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { YdisksService } = require('../dist/modules/ydisks.module');
const { SchedulerService } = require('../dist/modules/tasks.module');
const { ProductService } = require('../dist/modules/product.module');

test('product display hides legacy metrics and preserves a collected zero', () => {
  const service = new ProductService();
  const row = { exposure: 950, browse: 110, wantNum: 7 };
  assert.deepEqual(service.trafficStats(row), {
    exposureNum: null, browseCount: null, wantNum: null,
    browseCollectedAt: null, wantCollectedAt: null,
  });
  const stamp = '2026-11-28T18:00:00.000Z';
  assert.deepEqual(service.trafficStats({ ...row, browse: 0, browseCollectedAt: stamp }), {
    exposureNum: null, browseCount: 0, wantNum: null,
    browseCollectedAt: stamp, wantCollectedAt: null,
  });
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

function browseFixture(response, loggedIn = true) {
  const writes = [];
  const service = new SchedulerService({
    find: async () => [{ goodsId: '10000001' }, { goodsId: '10000002' }],
    update: async (...args) => { writes.push(args); return { affected: 1 }; },
  }, null, null, null, null, null, null, { add: async () => {} }, null, null, {
    callXy: async (_, path) => path.endsWith('/status') ? { loggedIn } : response,
  });
  return { service, writes, status: service.stats.tasks.browse_stats };
}

test('partial statistics preserve missing values, accept zero, and ignore unrequested IDs', async () => {
  const { service, writes, status } = browseFixture({ login: true, stats: [
    { id: '10000001', view: 900, browse: '0', want: '' },
    { id: '10000002', view: -1, browse: false, want: 'bad' },
    { id: '10000003', view: 900 },
  ] });
  await service.browseStats();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0][0], { goodsId: '10000001', itemStatus: 1 });
  assert.equal(writes[0][1].browse, 0);
  assert.match(writes[0][1].browseCollectedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal('wantNum' in writes[0][1], false);
  assert.equal('exposure' in writes[0][1], false);
  assert.equal(status.count, 1);
  assert.ok(status.last_at);
  assert.match(status.last_error, /1\/2/);
});

test('validation and a batch with no valid metrics stop further batch requests', async () => {
  const ids = Array.from({ length: 51 }, (_, i) => ({ goodsId: String(10000001 + i) }));
  for (const validation of [true, false]) {
    let requests = 0;
    const response = validation ? {
      login: true,
      stats: [{ id: ids[0].goodsId, want: 0 }],
      errors: [`${ids[1].goodsId}:detail:FAIL_SYS_USER_VALIDATE`],
    } : {
      login: true,
      stats: [{ id: ids[0].goodsId, browse: null, want: null }],
    };
    const { service, status, writes } = browseFixture(response);
    service.productRepo.find = async () => ids;
    const callXy = service.panRef.callXy;
    service.panRef.callXy = (...args) => {
      if (args[1].endsWith('/pagejob')) requests++;
      return callXy(...args);
    };
    await service.browseStats();
    assert.equal(requests, 1);
    assert.equal(writes.length, validation ? 1 : 0);
    assert.match(status.last_error, validation ? /要求完成验证/ : /未返回有效/);
    if (validation) {
      assert.equal(writes[0][1].wantNum, 0);
      assert.ok(writes[0][1].wantCollectedAt);
      assert.equal('browseCollectedAt' in writes[0][1], false);
    } else {
      assert.equal(status.last_at, null);
    }
  }
});

test('empty batches and logged-out runs do not advance last successful update', async () => {
  for (const loggedIn of [true, false]) {
    const { service, writes, status } = browseFixture({ login: true, stats: [] }, loggedIn);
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

test('empty or failed engine refresh keeps conservative fallback', async () => {
  for (const refresh of [{ success: true, total_count: 0 }, { success: false }]) {
    const { service, calls, rows } = itemFixture(null, [], [{ item_id: '10000001' }],
      { accounts: ['ACC1'], refresh });
    await service.syncItems();
    assert.ok(calls.includes('/api/mtop/items'), '刷新不可信 → 回退 mtop');
    assert.equal(rows.get('10000002').itemStatus, 1, '非权威来源不按缺项下架');
  }
});
