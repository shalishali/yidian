const assert = require('node:assert/strict');
const test = require('node:test');
process.env.YIDIAN_JWT_SECRET = 'local-regression-test-only';
const { PanService, PanController } = require('../dist/modules/pan.module');

test('publish interval replaces NaN inputs with bounded defaults without rewriting other batch keys', async () => {
  let saved;
  const pan = new PanService(null, null, null);
  pan.callXy = async (method, path, body) => {
    saved = body;
    return { ok: true, batch: { ...body.batch, interval_min: 1500, interval_max: 2400, window_start: 9, window_end: 23, daily_cap: 30 } };
  };
  const controller = new PanController(pan, { checkText: async () => [] });
  const result = await controller.setInterval({ min: 'bad', max: 'NaN', window_start: 'x', window_end: 'Infinity', daily_cap: 'oops' });
  assert.equal(result.ok, true);
  assert.deepEqual(saved.batch, { interval_min: 1500, interval_max: 2400, window_start: 9, window_end: 23, daily_cap: 30 });
  assert.equal(Object.hasOwn(saved.batch, 'banned_words'), false);
});
