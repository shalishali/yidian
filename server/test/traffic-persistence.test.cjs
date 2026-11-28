const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { DataSource } = require('typeorm');
const { Product } = require('../dist/database/entities');
const { ProductService } = require('../dist/modules/product.module');
const { SchedulerService } = require('../dist/modules/tasks.module');

test('legacy schema migration and collection preserve verified traffic across list and detail', async () => {
  const db = await new DataSource({
    type: 'better-sqlite3', database: ':memory:', entities: [Product], synchronize: true,
  }).initialize();
  try {
    await db.query('ALTER TABLE product DROP COLUMN browseCollectedAt');
    await db.query('ALTER TABLE product DROP COLUMN wantCollectedAt');
    const id = '10000001';
    await db.query('INSERT INTO product (goodsId, exposure, browse, wantNum) VALUES (?, 950, 110, 7)', [id]);
    db.driver.databaseConnection.exec(readFileSync(join(__dirname, '../sql/2026-11-29-product-traffic-collected-at.sql'), 'utf8'));

    const repo = db.getRepository(Product);
    const product = new ProductService(repo, { find: async () => [], findOne: async () => null }, null, { find: async () => [] });
    const readTraffic = async () => {
      const list = (await product.list({})).list[0];
      const detail = (await product.detail(id)).product;
      const pick = ({ exposureNum, browseCount, wantNum, browseCollectedAt, wantCollectedAt }) =>
        ({ exposureNum, browseCount, wantNum, browseCollectedAt, wantCollectedAt });
      assert.deepEqual(pick(list), pick(detail));
      return pick(list);
    };
    assert.deepEqual(await readTraffic(), {
      exposureNum: null, browseCount: null, wantNum: null, browseCollectedAt: null, wantCollectedAt: null,
    });

    let stats = [{ id, view: 999, browse: '0', want: '8' }];
    const scheduler = new SchedulerService(repo, null, null, null, null, null, null,
      { add: async () => {} }, null, null, {
        callXy: async (_, path) => path.endsWith('/status') ? { loggedIn: true } : { login: true, stats },
      });
    await scheduler.browseStats();
    const collected = await readTraffic();
    assert.equal(collected.exposureNum, null);
    assert.equal(collected.browseCount, 0);
    assert.equal(collected.wantNum, 8);
    assert.ok(Number.isFinite(Date.parse(collected.browseCollectedAt)));
    assert.equal(collected.wantCollectedAt, collected.browseCollectedAt);
    assert.equal((await repo.findOneByOrFail({ goodsId: id })).exposure, 950);

    stats = [{ id, browse: null, want: null }];
    await scheduler.browseStats();
    assert.deepEqual(await readTraffic(), collected);
  } finally {
    await db.destroy();
  }
});
