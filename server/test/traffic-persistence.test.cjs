const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { DataSource } = require('typeorm');
const { Product } = require('../dist/database/entities');
const { ProductService } = require('../dist/modules/product.module');
const { SchedulerService } = require('../dist/modules/tasks.module');

test('legacy schema migration and compass collection preserve verified traffic across list and detail', async () => {
  const db = await new DataSource({
    type: 'better-sqlite3', database: ':memory:', entities: [Product], synchronize: true,
  }).initialize();
  try {
    await db.query('ALTER TABLE product DROP COLUMN browseCollectedAt');
    await db.query('ALTER TABLE product DROP COLUMN wantCollectedAt');
    await db.query('ALTER TABLE product DROP COLUMN exposureCollectedAt');
    const id = '10000001';
    await db.query('INSERT INTO product (goodsId, exposure, browse, wantNum) VALUES (?, 950, 110, 7)', [id]);
    db.driver.databaseConnection.exec(readFileSync(join(__dirname, '../sql/2026-11-29-product-traffic-collected-at.sql'), 'utf8'));
    db.driver.databaseConnection.exec(readFileSync(join(__dirname, '../sql/2026-11-29-product-exposure-collected-at.sql'), 'utf8'));

    const repo = db.getRepository(Product);
    const product = new ProductService(repo, { find: async () => [], findOne: async () => null }, null, { find: async () => [] });
    const readTraffic = async () => {
      const list = (await product.list({})).list[0];
      const detail = (await product.detail(id)).product;
      const pick = (o) => ({
        exposureNum: o.exposureNum, browseCount: o.browseCount, wantNum: o.wantNum,
        exposureCollectedAt: o.exposureCollectedAt, browseCollectedAt: o.browseCollectedAt, wantCollectedAt: o.wantCollectedAt,
        chatUv: o.chatUv, payByrCnt: o.payByrCnt, payOrdCnt: o.payOrdCnt, payAmt: o.payAmt, payUcvr: o.payUcvr,
        rfdOrdCnt: o.rfdOrdCnt, rfdAmt: o.rfdAmt, daysOnShelf: o.daysOnShelf, chnlCate: o.chnlCate,
        compassCollectedAt: o.compassCollectedAt,
      });
      assert.deepEqual(pick(list), pick(detail));
      return pick(list);
    };
    assert.deepEqual(await readTraffic(), {
      exposureNum: null, browseCount: null, wantNum: null,
      exposureCollectedAt: null, browseCollectedAt: null, wantCollectedAt: null,
      chatUv: null, payByrCnt: null, payOrdCnt: null, payAmt: null, payUcvr: null,
      rfdOrdCnt: null, rfdAmt: null, daysOnShelf: null, chnlCate: null, compassCollectedAt: null,
    });

    // 官方数据罗盘采集：showPv→曝光、ipv→浏览；想要无来源保持未采集。
    // 重复 itmId(翻页漂移)只算一次。成交指标(chatUv/pay*/退款/上架天数/类目)同批落库。
    let compass = { ok: true, total: 1, pages: 2, list: [
      { itmId: id, showPv: '2294', ipv: 228, chatUv: 15, payByrCnt: 3, payOrdCnt: 14, payAmt: '1.40',
        ipvPayUcvr: '11.57%', crtRfdOrdCnt: 1, crtRfdAmt: '0.10', daysOnShelf: 21,
        chnlCateIndustryName: '图书期刊', chnlCateLevel2Name: '电子资料' },
      { itmId: id, showPv: 999, ipv: 999 },
    ] };
    let probe = { state: 'SUCCESS', page_login: true };
    const scheduler = new SchedulerService(repo, null, null, null, null, null, null,
      { add: async () => {} }, null, null, {
        callXy: async (method, path) => {
          if (String(path).includes('login_check')) return probe;
          if (String(path).includes('datacompass')) return compass;
          return {};
        },
      });
    await scheduler.browseStats();
    const collected = await readTraffic();
    assert.equal(collected.exposureNum, 2294);
    assert.equal(collected.browseCount, 228);
    assert.equal(collected.wantNum, null);
    assert.ok(Number.isFinite(Date.parse(collected.exposureCollectedAt)));
    assert.equal(collected.browseCollectedAt, collected.exposureCollectedAt);
    assert.equal(collected.wantCollectedAt, null);
    assert.equal(collected.chatUv, 15);
    assert.equal(collected.payByrCnt, 3);
    assert.equal(collected.payOrdCnt, 14);
    assert.equal(collected.payAmt, 1.4);
    assert.equal(collected.payUcvr, '11.57%');
    assert.equal(collected.rfdOrdCnt, 1);
    assert.equal(collected.rfdAmt, 0.1);
    assert.equal(collected.daysOnShelf, 21);
    assert.equal(collected.chnlCate, '图书期刊·电子资料');
    assert.equal(collected.compassCollectedAt, collected.exposureCollectedAt);

    // 无效/缺失字段不覆盖旧值（含成交指标）。
    compass = { ok: true, list: [{ itmId: id, showPv: null, ipv: undefined, payAmt: 'x', payUcvr: 'abc' }] };
    await scheduler.browseStats();
    assert.deepEqual(await readTraffic(), collected);

    // 未在返回名单中的商品不被触碰。
    compass = { ok: true, list: [{ itmId: '99999999', showPv: 5, ipv: 5 }] };
    await scheduler.browseStats();
    assert.deepEqual(await readTraffic(), collected);

    // 页面会话失效 → 保留上次数据（不计失败写零）。
    probe = { state: 'PAGE_DEAD', page_login: false };
    compass = { ok: true, list: [{ itmId: id, showPv: 1, ipv: 1 }] };
    await scheduler.browseStats();
    assert.deepEqual(await readTraffic(), collected);

    // 罗盘返回无效数据 → 保留。
    probe = { state: 'SUCCESS', page_login: true };
    compass = { ok: false, error: 'ret:FAIL_SYS_SESSION_EXPIRED' };
    await scheduler.browseStats();
    assert.deepEqual(await readTraffic(), collected);
  } finally {
    await db.destroy();
  }
});
