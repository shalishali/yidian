const assert = require('node:assert/strict');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { YdisksService } = require('../dist/modules/ydisks.module');
const { SchedulerService } = require('../dist/modules/tasks.module');

function itemFixture(snapshot, rules, engineRows = []) {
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
    save: async row => rows.set(row.goodsId, row),
    manager: { transaction: async work => { calls.push('transaction'); await work(tx); } },
  };
  const pan = { async callXy(_, path) {
    calls.push(path);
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
    { id: '10000001', view: null, browse: '0', want: '' },
    { id: '10000002', view: -1, browse: false, want: 'bad' },
    { id: '10000003', view: 900 },
  ] });
  await service.browseStats();
  assert.deepEqual(writes, [[{ goodsId: '10000001', itemStatus: 1 }, { browse: 0 }]]);
  assert.equal(status.count, 1);
  assert.ok(status.last_at);
  assert.match(status.last_error, /1\/2/);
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
