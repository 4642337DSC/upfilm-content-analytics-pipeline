import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCandidate, matchOnlyPostOfDay, syncTikTok } from './tiktok.js';

test('toCandidate maps a Zernio analytics post', function () {
  var c = toCandidate({
    platform: 'tiktok', platformPostUrl: 'https://www.tiktok.com/@x/video/7301234567890', publishedAt: '2026-11-20T10:00:00Z',
    content: 'caption', analytics: { views: 10, likes: 2, comments: 1, shares: 0, saves: null }
  });
  assert.equal(c.id, '7301234567890');
  assert.equal(c.stats.views, 10);
  assert.equal(c.stats.saves, null);
});

test('toCandidate rejects posts without id or views', function () {
  assert.equal(toCandidate({ platform: 'tiktok', publishedAt: '2026-11-20', analytics: { views: 1 } }), null);
  assert.equal(toCandidate({ platform: 'instagram', platformPostUrl: 'https://x/video/1', publishedAt: 'd', analytics: { views: 1 } }), null);
});

function row(pageId, postDate, extra) {
  return Object.assign({ pageId: pageId, name: pageId, text: 'Am pus vată și în perete, și pe fațadă.', postDate: postDate, tiktokUrl: null }, extra);
}
function post(id, publishedAt, extra) {
  return Object.assign({ id: id, text: 'altceva', publishedAt: publishedAt, url: 'https://www.tiktok.com/@x/video/' + id, stats: { views: 5 } }, extra);
}
function linked(rows, posts, matched, claimed) {
  return matchOnlyPostOfDay(rows, matched || {}, posts, claimed || {}).map(function (m) { return m.row.pageId + ':' + m.candidate.id; });
}

test('matchOnlyPostOfDay links the only row and only unlinked post of a day', function () {
  assert.deepEqual(linked([row('a', '2026-12-29'), row('b', '2026-12-27')], [post('1', '2026-12-29T15:00:00Z')]), ['a:1']);
});

test('matchOnlyPostOfDay ignores posts already linked to another row', function () {
  var posts = [post('1', '2026-12-29T15:00:00Z'), post('2', '2026-12-29T16:00:00Z')];
  assert.deepEqual(linked([row('a', '2026-12-29')], posts, {}, { 2: true }), ['a:1']);
  assert.deepEqual(linked([row('a', '2026-12-29')], [posts[1]], {}, { 2: true }), []);
});

test('matchOnlyPostOfDay does not guess when a day has several posts or several rows', function () {
  assert.deepEqual(linked([row('a', '2026-12-29')], [post('1', '2026-12-29T15:00:00Z'), post('2', '2026-12-29T16:00:00Z')]), []);
  // The second row counts even when it is already matched: the post could be a repost of either.
  assert.deepEqual(linked([row('a', '2026-12-29'), row('b', '2026-12-29')], [post('1', '2026-12-29T15:00:00Z')], { b: true }), []);
});

test('matchOnlyPostOfDay is strictly same-day, in Bucharest time', function () {
  assert.deepEqual(linked([row('a', '2026-12-29')], [post('1', '2026-12-30T10:00:00Z')]), []);
  assert.deepEqual(linked([row('a', '2026-12-29')], [post('1', '2026-12-28T22:30:00Z')]), ['a:1']);
  assert.deepEqual(linked([row('a', '2026-12-29')], [post('1', '2026-12-29T22:30:00Z')]), []);
});

test('matchOnlyPostOfDay leaves pasted links, matched rows and photo posts alone', function () {
  var p = post('1', '2026-12-29T15:00:00Z');
  assert.deepEqual(linked([row('a', '2026-12-29', { tiktokUrl: 'https://vm.tiktok.com/ZMabc/' })], [p]), []);
  assert.deepEqual(linked([row('a', '2026-12-29')], [p], { a: true }), []);
  assert.deepEqual(linked([row('a', '2026-12-29')], [post('1', '2026-12-29T15:00:00Z', { url: 'https://www.tiktok.com/@x/photo/1' })]), []);
});

test('syncTikTok falls back to the only post of the day after text matching', async function (t) {
  function zernioPost(id, publishedAt, content, views) {
    return { platform: 'tiktok', platformPostUrl: 'https://www.tiktok.com/@x/video/' + id, publishedAt: publishedAt, content: content, analytics: { views: views } };
  }
  t.mock.method(globalThis, 'fetch', async function () {
    return new Response(JSON.stringify({ posts: [
      zernioPost('101', '2026-12-27T15:00:00Z', 'Are 20 de încăperi și mulți ar zice că e pensiune.', 1287),
      zernioPost('102', '2026-12-29T15:00:00Z', '#casapasiva', 321)
    ] }));
  });
  var rows = [
    row('differs', '2026-12-29'),
    row('same', '2026-12-27', { text: 'Are 20 de încăperi și mulți ar zice că e pensiune.' }),
    row('not-on-tiktok', '2026-12-20')
  ];
  var report = await syncTikTok({ ZERNIO_API_KEY: 'k', ZERNIO_TIKTOK_ACCOUNT_ID: 'a' }, rows);
  var byRow = {};
  report.results.forEach(function (r) { byRow[r.row.pageId] = r; });
  assert.equal(byRow.same.method, 'date+text');
  assert.equal(byRow.differs.views, 321);
  assert.equal(byRow.differs.url, 'https://www.tiktok.com/@x/video/102');
  assert.equal(byRow.differs.isNewMatch, true);
  assert.deepEqual(report.unmatched.map(function (r) { return r.pageId; }), ['not-on-tiktok']);
});

test('syncTikTok takes a post back from a long video and does not hand it out again by date', async function (t) {
  var url = 'https://www.tiktok.com/@x/video/201';
  t.mock.method(globalThis, 'fetch', async function () {
    return new Response(JSON.stringify({ posts: [
      { platform: 'tiktok', platformPostUrl: url, publishedAt: '2026-11-07T15:00:00Z', content: 'Am pus vată și în perete, și pe fațadă.', analytics: { views: 100 } }
    ] }));
  });
  var rows = [
    row('long', '2026-11-08', { text: '', tip: 'Long', tiktokUrl: url }),
    row('short', '2026-11-07', { tiktokUrl: url })
  ];
  var report = await syncTikTok({ ZERNIO_API_KEY: 'k', ZERNIO_TIKTOK_ACCOUNT_ID: 'a' }, rows);
  assert.deepEqual(report.results.map(function (r) { return r.row.pageId; }), ['short']);
  assert.deepEqual(report.released.map(function (r) { return r.pageId; }), ['long']);
});
