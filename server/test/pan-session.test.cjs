const assert = require('node:assert/strict');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { PanService } = require('../dist/modules/pan.module');

test('XY sessions are bound to endpoint and password and concurrent 401 retries coalesce', async () => {
  let config = { base_url: 'http://xy-a.test', password: 'test-a' };
  const service = new PanService({ findOne: async () => ({ value: JSON.stringify(config) }) }, null, null);
  const logins = [];
  let expire = false;
  let pending;
  service.http = {
    async post(url) {
      logins.push(url);
      return { headers: { 'set-cookie': [`xy_session=${logins.length}; HttpOnly`] } };
    },
    async request(req) {
      if (expire && req.headers.Cookie === 'xy_session=1') throw { response: { status: 401 } };
      return { data: [req.url, req.headers.Cookie] };
    },
  };
  assert.deepEqual(await service.callXy('get', '/items'), ['http://xy-a.test/items', 'xy_session=1']);
  expire = true;
  const results = await Promise.all([service.callXy('get', '/items'), service.callXy('get', '/items')]);
  assert.deepEqual(results.map(r => r[1]), ['xy_session=2', 'xy_session=2']);
  config = { base_url: 'http://xy-b.test', password: 'test-b' };
  assert.deepEqual(await service.callXy('get', '/items'), ['http://xy-b.test/items', 'xy_session=3']);
  assert.deepEqual(logins, ['http://xy-a.test/api/login', 'http://xy-a.test/api/login', 'http://xy-b.test/api/login']);
});
