import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchFacebookDailyViews } from './facebook.js';
import { fetchInstagramDailyViews } from './instagram.js';
import { metaDayEndingAt } from './util.js';

var realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
var cfg = { FB_PAGE_ID: 'page', FB_PAGE_ACCESS_TOKEN: 'token' };
var HOUR = 3600000;

// Winter days as Meta cuts them, starting 08:00 UTC; each day's views are its
// day of the month. Like the real API, it returns the days that start between
// since and until.
function fakeMeta() {
  globalThis.fetch = async function (url) {
    var u = new URL(url), body = { instagram_business_account: { id: 'ig' } };
    if (u.pathname.includes('/insights')) {
      var since = u.searchParams.get('since') * 1000, until = u.searchParams.get('until') * 1000, values = [];
      for (var t = Date.parse('2026-11-01T08:00:00Z'); t <= until; t += 24 * HOUR) {
        if (t >= since) values.push({ value: new Date(t).getUTCDate(), end_time: new Date(t + 24 * HOUR).toISOString().replace('.000Z', '+0000') });
      }
      body = { data: u.searchParams.get('metric_type') ? (values.length ? [{ total_value: { value: values.reduce((a, v) => a + v.value, 0) } }] : []) : [{ values: values }] };
    }
    return new Response(JSON.stringify(body));
  };
}

for (let [name, read] of [['Facebook', fetchFacebookDailyViews], ['Instagram', fetchInstagramDailyViews]]) {
  for (let time of ['04:00:00', '08:00:00', '14:41:07', '21:08:30']) {
    test(name + ' files each day under its own date when the sync runs at ' + time + ' UTC', async () => {
      fakeMeta();
      var daily = await read(cfg, new Date('2026-11-10T' + time + 'Z'), new Date('2026-12-15T' + time + 'Z'));
      Object.keys(daily).forEach((day) => assert.equal(daily[day], Number(day.slice(8)), day));
      assert.equal(Object.keys(daily).length, time < '08' ? 35 : 36);
      assert.equal(daily['2026-11-10'], 10);
    });
  }
}

test('metaDayEndingAt reads winter, summer and clock-change days', () => {
  assert.equal(metaDayEndingAt('2027-01-02T08:00:00+0000'), '2027-01-01');
  assert.equal(metaDayEndingAt('2026-07-11T07:00:00+0000'), '2026-07-10');
  assert.equal(metaDayEndingAt('2026-11-02T08:00:00+0000'), '2026-11-01');
  assert.equal(metaDayEndingAt('2026-03-09T07:00:00+0000'), '2026-03-08');
});
