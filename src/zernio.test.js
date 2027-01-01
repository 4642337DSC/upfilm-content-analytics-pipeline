import { test } from 'node:test';
import assert from 'node:assert/strict';
import { metaAccountsOf, syncMetaFromZernio, toMetaCandidate } from './zernio.js';

function answer(t, body) {
  t.mock.method(globalThis, 'fetch', async function () {
    return { status: 200, headers: new Map(), text: async function () { return JSON.stringify(body); } };
  });
}
var OWN = { ZERNIO_API_KEY: 'k', ZERNIO_OWN_KEY: true };
function post(extra, analytics) {
  return Object.assign({ platform: 'instagram', mediaType: 'video', publishedAt: '2026-12-29T15:00:00Z', content: 'caption',
    platformPostUrl: 'https://www.instagram.com/reel/abc/', platformAnalytics: [{ platformPostId: '17' }],
    analytics: Object.assign({ views: 900, likes: 5, comments: 1, saves: 2, shares: 3, reelsSkipRate: 40, igReelsAvgWatchTime: 30000 }, analytics) }, extra);
}
var ROW = { pageId: 'a', name: 'A', text: '', postDate: '2026-12-29', instagramUrl: null, facebookUrl: null };

test('accounts are only looked up with a key of the client\'s own and no Meta token', async function (t) {
  answer(t, { accounts: [{ _id: '1', platform: 'instagram' }, { _id: '2', platform: 'tiktok' }] });
  assert.deepEqual(Object.keys(await metaAccountsOf(OWN)), ['instagram']);
  assert.deepEqual(await metaAccountsOf({ ZERNIO_API_KEY: 'k' }), {});
  assert.deepEqual(await metaAccountsOf(Object.assign({ FB_PAGE_ACCESS_TOKEN: 't' }, OWN)), {});
});

test('a platform connected twice is left out, and an error answer throws', async function (t) {
  answer(t, { accounts: [{ _id: '1', platform: 'facebook' }, { _id: '2', platform: 'facebook' }] });
  assert.deepEqual(await metaAccountsOf(OWN), {});
  answer(t, { error: 'bad key' });
  await assert.rejects(metaAccountsOf(OWN), /Zernio accounts fetch failed/);
});

test('a reel is matched by date and its numbers are mapped', async function (t) {
  answer(t, { posts: [post()] });
  var r = (await syncMetaFromZernio(OWN, [ROW], 'instagram', '1', { a: 60 })).results[0];
  assert.equal(r.views, 900);
  assert.equal(r.saves, 2);
  assert.equal(r.hookRate, 60);
  assert.equal(r.avgWatchTimeS, 30);
  assert.equal(r.avgWatchPct, 50);
  assert.equal(r.url, 'https://www.instagram.com/reel/abc/');
});

test('metrics Zernio sends as 0 for "not reported" stay empty', async function (t) {
  answer(t, { posts: [post({}, { reelsSkipRate: 0, igReelsAvgWatchTime: 0 })] });
  var r = (await syncMetaFromZernio(OWN, [ROW], 'facebook', '1', {})).results[0];
  assert.equal(r.hookRate, null);
  assert.equal(r.avgWatchTimeS, null);
});

test('photos, stories and posts without views are not candidates', function () {
  assert.equal(toMetaCandidate(post({ mediaType: 'image' })), null);
  assert.equal(toMetaCandidate(post({ mediaProductType: 'STORY' })), null);
  assert.equal(toMetaCandidate(post({ analytics: {} })), null);
});
