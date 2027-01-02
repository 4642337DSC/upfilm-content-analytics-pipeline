import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShortsFilter, buildUpdatePayloads, queryNotionDatabase, writeDailyViews, writeMonthlyViews, writeFollowerSnapshots,
  shouldWriteMonth, settleSharedPosts, parseNotionRow, postDateOf, notionTiming
} from './notion.js';

notionTiming.scale = 0; // no real waiting between retries

test('postDateOf drops the time of day and uses the local date', () => {
  function day(start) { return postDateOf({ 'Data Postare': { date: start ? { start: start } : null } }); }
  assert.equal(day('2026-12-31'), '2026-12-31');
  assert.equal(day('2026-12-31T16:05:00.000Z'), '2026-12-31');
  assert.equal(day('2026-12-31T00:30:00.000+02:00'), '2026-12-31');
  assert.equal(day(null), null);
  assert.equal(postDateOf({}), null);
});

test('buildShortsFilter includes the Tip clause when NOTION_FILTER_TIP is true', () => {
  var filter = buildShortsFilter({ NOTION_FILTER_TIP: true });
  assert.deepEqual(filter, {
    and: [
      { property: 'Tip', multi_select: { contains: 'Short' } },
      { property: 'Postat?', checkbox: { equals: true } }
    ]
  });
});

test('buildShortsFilter omits the Tip clause when NOTION_FILTER_TIP is false', () => {
  var filter = buildShortsFilter({ NOTION_FILTER_TIP: false });
  assert.deepEqual(filter, {
    and: [{ property: 'Postat?', checkbox: { equals: true } }]
  });
});

test('buildShortsFilter uses a select clause when TIP_PROPERTY_TYPE is "select" (Darcom Energy)', () => {
  var filter = buildShortsFilter({ NOTION_FILTER_TIP: true, TIP_PROPERTY_TYPE: 'select' });
  assert.deepEqual(filter, {
    and: [
      { property: 'Tip', select: { equals: 'Short' } },
      { property: 'Postat?', checkbox: { equals: true } }
    ]
  });
});

test('buildUpdatePayloads writes counts into the cfg-configured field names', () => {
  var cfg = {
    YT_FIELD_NAME: 'V7Z - Yt Shorts',
    FB_FIELD_NAME: 'V7Z - Fb',
    IG_FIELD_NAME: 'V7Z - Insta',
    TT_FIELD_NAME: 'V7Z - TikTok'
  };
  var row = { pageId: 'page-1' };
  var yt = { results: [{ row: row, views: 100, url: 'https://youtu.be/x' }] };
  var fb = { results: [{ row: row, views: 50 }] };

  var payloads = buildUpdatePayloads(cfg, [row], yt, fb, null, null);

  assert.deepEqual(payloads, {
    'page-1': {
      'V7Z - Yt Shorts': { number: 100 },
      'YouTube URL': { url: 'https://youtu.be/x' },
      'V7Z - Fb': { number: 50 }
    }
  });
});

test('buildUpdatePayloads skips platforms passed as null', () => {
  var cfg = { YT_FIELD_NAME: 'YouTube', FB_FIELD_NAME: 'Facebook', IG_FIELD_NAME: 'Instagram', TT_FIELD_NAME: 'TikTok' };
  var row = { pageId: 'page-1' };
  var yt = { results: [{ row: row, views: 5 }] };

  var payloads = buildUpdatePayloads(cfg, [row], yt, null, null, null);

  assert.deepEqual(payloads, { 'page-1': { YouTube: { number: 5 } } });
});

test('buildUpdatePayloads writes the retention window to cfg.RETENTION_WINDOW_FIELD_NAME', () => {
  var cfg = { YT_FIELD_NAME: 'YT Views', RETENTION_WINDOW_FIELD_NAME: 'YT Retention @30s' };
  var row = { pageId: 'page-1' };
  var yt = { results: [{ row: row, views: 100, retentionAtWindow: 62 }] };

  var payloads = buildUpdatePayloads(cfg, [row], yt, null, null, null);

  assert.deepEqual(payloads['page-1']['YT Retention @30s'], { number: 62 });
});

test('buildUpdatePayloads writes Name from youtubeTitle only when SYNC_TITLE_FROM_YOUTUBE is on', () => {
  var row = { pageId: 'page-1' };
  var yt = { results: [{ row: row, views: 100, youtubeTitle: 'Real Published Title' }] };

  var onCfg = { YT_FIELD_NAME: 'YT Views', SYNC_TITLE_FROM_YOUTUBE: true };
  var onPayloads = buildUpdatePayloads(onCfg, [row], yt, null, null, null);
  assert.deepEqual(onPayloads['page-1']['Name'], { title: [{ text: { content: 'Real Published Title' } }] });

  var offCfg = { YT_FIELD_NAME: 'YT Views', SYNC_TITLE_FROM_YOUTUBE: false };
  var offPayloads = buildUpdatePayloads(offCfg, [row], yt, null, null, null);
  assert.equal(offPayloads['page-1']['Name'], undefined);
});

test('buildUpdatePayloads leaves Name untouched when youtubeTitle is null even with sync enabled', () => {
  var row = { pageId: 'page-1' };
  var yt = { results: [{ row: row, views: 100, youtubeTitle: null }] };
  var cfg = { YT_FIELD_NAME: 'YT Views', SYNC_TITLE_FROM_YOUTUBE: true };

  var payloads = buildUpdatePayloads(cfg, [row], yt, null, null, null);

  assert.equal(payloads['page-1']['Name'], undefined);
});

// --- one row per platform per date ---

// A stand-in for Notion: answers queries from `pages` and records writes.
function fakeNotion(t, pages, opts) {
  var calls = { queries: 0, updated: [], created: [] };
  var limited = (opts && opts.rateLimitedQueries) || 0;
  t.mock.method(globalThis, 'fetch', async function (url, options) {
    var body = JSON.parse(options.body);
    if (/\/query$/.test(url)) {
      calls.queries++;
      if (opts && opts.queryError) return new Response(JSON.stringify({ object: 'error', status: 400, code: 'validation_error', message: opts.queryError }), { status: 400 });
      if (calls.queries <= limited) return new Response(JSON.stringify({ object: 'error', code: 'rate_limited', message: 'You have been rate limited' }), { status: 429 });
      return new Response(JSON.stringify({ object: 'list', results: pages, has_more: false }));
    }
    if (options.method === 'PATCH') calls.updated.push({ id: url.split('/').pop(), props: body.properties });
    else calls.created.push(body.properties);
    return new Response(JSON.stringify({ object: 'page', id: 'x' }));
  });
  return calls;
}
function monthPage(id, month, views, syncedAt) {
  return { id: id, properties: { Month: { date: { start: month + '-01' } }, Views: { number: views }, 'Synced At': { date: { start: syncedAt } } } };
}
var CFG = { NOTION_TOKEN: 't', MONTHLY_VIEWS_DATABASE_ID: 'monthly', FOLLOWER_SNAPSHOTS_DATABASE_ID: 'followers' };

test('queryNotionDatabase retries when rate limited, then returns the real answer', async (t) => {
  var calls = fakeNotion(t, [], { rateLimitedQueries: 2 });
  var data = await queryNotionDatabase(CFG, 'monthly', {});
  assert.equal(data.object, 'list');
  assert.equal(calls.queries, 3);
});

test('writeMonthlyViews updates the month it finds and creates only the missing one', async (t) => {
  var calls = fakeNotion(t, [monthPage('a', '2026-11', 90, '2026-12-01')]);
  await writeMonthlyViews(CFG, 'YouTube', 'api', { '2026-11': 100, '2026-12': 7 });
  assert.equal(calls.queries, 1);
  assert.deepEqual(calls.updated.map((u) => [u.id, u.props.Views.number]), [['a', 100]]);
  assert.deepEqual(calls.created.map((p) => p.Label.title[0].text.content), ['YouTube · 2026-12']);
});

test('writeMonthlyViews never creates a row when the lookup keeps failing', async (t) => {
  var calls = fakeNotion(t, [monthPage('a', '2024-01', 90, '2026-12-01')], { rateLimitedQueries: 99 });
  await assert.rejects(writeMonthlyViews(CFG, 'YouTube', 'api', { '2024-01': 100 }), /rate limited/);
  assert.deepEqual([calls.created, calls.updated], [[], []]);
});

test('writeDailyViews creates the first rows of a platform the database has never had', async (t) => {
  var calls = fakeNotion(t, [], { queryError: 'select option "TikTok" not found for property "Platform".' });
  await writeDailyViews({ NOTION_TOKEN: 't', DAILY_VIEWS_DATABASE_ID: 'daily' }, 'TikTok', 'api', { '2026-12-31': 5, '2027-01-01': 0 });
  assert.deepEqual(calls.created.map((p) => [p.Platform.select.name, p.Date.date.start, p.Views.number]), [['TikTok', '2026-12-31', 5], ['TikTok', '2027-01-01', 0]]);
});

test('writeDailyViews creates nothing when the lookup is refused for another reason', async (t) => {
  var calls = fakeNotion(t, [], { queryError: 'Could not find property with name or id: Platform' });
  await assert.rejects(writeDailyViews({ NOTION_TOKEN: 't', DAILY_VIEWS_DATABASE_ID: 'daily' }, 'TikTok', 'api', { '2026-12-31': 5 }), /Could not look up/);
  assert.deepEqual(calls.created, []);
});

test('writeMonthlyViews updates the newest of two duplicate rows', async (t) => {
  var calls = fakeNotion(t, [monthPage('new', '2026-11', 95, '2026-12-31'), monthPage('old', '2026-11', 80, '2026-11-23')]);
  await writeMonthlyViews(CFG, 'YouTube', 'api', { '2026-11': 100 });
  assert.deepEqual(calls.updated.map((u) => u.id), ['new']);
});

test('writeMonthlyViews keeps a real total when the API has lost the month', async (t) => {
  var calls = fakeNotion(t, [monthPage('zero', '2025-03', 0, '2026-12-31'), monthPage('real', '2025-03', 14000, '2026-09-01')]);
  await writeMonthlyViews(CFG, 'Facebook', 'api', { '2025-03': 0, '2024-01': 0 });
  assert.deepEqual([calls.created, calls.updated], [[], []]);
});

test('shouldWriteMonth lets a month settle but not collapse', () => {
  var today = '2026-12-31';
  assert.equal(shouldWriteMonth(5273, 5270, '2026-09-01', today), true);
  assert.equal(shouldWriteMonth(null, 10, '2026-09-01', today), true);
  assert.equal(shouldWriteMonth(14000, 6000, '2025-03-01', today), false); // half its days aged out
  assert.equal(shouldWriteMonth(14000, 0, '2025-03-01', today), false);
  assert.equal(shouldWriteMonth(1000, 500, '2026-12-01', today), true); // still running
  assert.equal(shouldWriteMonth(null, 0, '2024-01-01', today), false); // no data, not a measurement
});

test('writeFollowerSnapshots writes Followers without a Source', async (t) => {
  var calls = fakeNotion(t, []);
  await writeFollowerSnapshots(CFG, 'TikTok', { '2026-12-31': 160 });
  assert.equal(calls.created[0].Followers.number, 160);
  assert.equal(calls.created[0].Source, undefined);
});

// --- one post, one row ---

function claim(name, extra) {
  return { postId: 'p1', row: Object.assign({ pageId: name, name: name, text: '', tip: '', postDate: '2026-11-07', saved: 'p1' }, extra) };
}
function settle(claims, post) {
  var out = settleSharedPosts(claims, [Object.assign({ id: 'p1', text: '', publishedAt: '2026-11-07T10:00:00Z' }, post)], (row) => row.saved);
  return { kept: out.results.map((r) => r.row.name), released: out.released.map((r) => r.name) };
}
var CAPTION = 'Vrei o casă, dar nu știi de unde să începi? Primii pași sunt terenul și proiectul.';

test('settleSharedPosts gives a post to the row whose Text is the caption, not to the long video nearby', () => {
  var long = claim('Cât costă o casă timberframe de 160mp utili?', { tip: 'Long', postDate: '2026-11-08' });
  var short = claim('Primii pași pentru casa ta', { text: CAPTION });
  assert.deepEqual(settle([long, short], { text: CAPTION }), { kept: [short.row.name], released: [long.row.name] });
});

test('settleSharedPosts prefers the better Text match between two shorts', () => {
  var other = claim('Scumpiri materiale', { text: CAPTION.slice(0, 45) + ' Materialele s-au scumpit mult anul acesta.' });
  var right = claim('Ce ar face diferit', { text: CAPTION });
  assert.deepEqual(settle([other, right], { text: CAPTION }).kept, [right.row.name]);
});

test('settleSharedPosts treats an untagged row as a short when neither has Text', () => {
  var long = claim('Vrei să construiești o casă nZEB? Iată care sunt pașii!', { tip: 'Long' });
  var short = claim('Cum a reusit acest beneficiar sa aiba facturi asa mici?');
  assert.deepEqual(settle([long, short], { text: '#nzeb' }).kept, [short.row.name]);
});

test('settleSharedPosts leaves a YouTube long video with the row named after it', () => {
  var long = claim('Cum am construit o casă nZEB+ în pădure', { tip: 'Long' });
  var untagged = claim('Poze Budeasa');
  // Its Text is about the same house, so it loosely matches the video's description.
  var photos = claim('Poze - Casa Szabo, Budeasa', { tip: 'Static', text: 'Am construit o casă nZEB+ în pădure, la Budeasa, pe structură de lemn.' });
  var post = { title: 'Cum am construit o casă nZEB+ în pădure', text: 'În acest video vezi cum am construit la Budeasa o casă pe structură de lemn, în mijlocul pădurii.' };
  assert.deepEqual(settle([photos, untagged, long], post).kept, [long.row.name]);
});

test('settleSharedPosts falls back to the closest date, and leaves a true tie alone', () => {
  var sameDay = claim('A', { postDate: '2026-11-07' }), dayAfter = claim('B', { postDate: '2026-11-08' });
  assert.deepEqual(settle([dayAfter, sameDay]).kept, ['A']);
  assert.deepEqual(settle([claim('A'), claim('B')]), { kept: ['A', 'B'], released: [] });
  assert.deepEqual(settle([claim('A', { saved: null }), claim('B')]), { kept: ['B'], released: [] }); // A's link was removed by hand
});

test('settleSharedPosts drops a new wrong match without emptying what the row links to', () => {
  var long = claim('Long', { tip: 'Long', saved: 'another post' });
  assert.deepEqual(settle([long, claim('Short', { text: CAPTION })], { text: CAPTION }), { kept: ['Short'], released: [] });
});

test('buildUpdatePayloads empties a released row, but only properties the page has', () => {
  var cfg = { YT_FIELD_NAME: 'YouTube', FB_FIELD_NAME: 'V7Z - Fb', IG_FIELD_NAME: 'Instagram', TT_FIELD_NAME: 'TikTok' };
  var row = parseNotionRow({ id: 'long', properties: {
    'Name': { title: [{ plain_text: 'Long' }] }, 'Tip': { select: { name: 'Long' } }, 'V7Z - Fb': { number: 700 }, 'FB Likes': { number: 61 },
    'FB Retention Graph': { rich_text: [] }, 'Facebook URL': { url: 'https://www.facebook.com/reel/1/' }, 'IG Likes': { number: 33 }
  } });
  assert.equal(row.tip, 'Long');
  var byPage = buildUpdatePayloads(cfg, [row], { results: [{ row: row, views: 1500 }] }, { results: [], released: [row] }, null, null);
  assert.deepEqual(byPage.long, {
    'V7Z - Fb': { number: null }, 'FB Likes': { number: null }, 'Facebook URL': { url: null }, 'FB Retention Graph': { rich_text: [] },
    'YouTube': { number: 1500 }
  });
});

test('buildUpdatePayloads writes TikTok watch data only into columns the database has', () => {
  var cfg = { YT_FIELD_NAME: 'YouTube', FB_FIELD_NAME: 'Facebook', IG_FIELD_NAME: 'Instagram', TT_FIELD_NAME: 'TikTok' };
  function payload(propertyNames, extra) {
    var result = Object.assign({ row: { pageId: 'a', propertyNames: propertyNames }, views: 9, hookRate: 60, avgWatchPct: 20, avgWatchTimeS: 11.4, retention: { 0: 1, 3: 0.6 } }, extra);
    return buildUpdatePayloads(cfg, [], { results: [] }, null, null, { results: [result] }).a;
  }
  assert.deepEqual(payload(['TikTok']), { TikTok: { number: 9 } });
  var all = ['TikTok', 'TT Hook Rate', 'TT Avg Watch %', 'TT Avg Watch Time (s)', 'TT Retention Graph'];
  assert.deepEqual(payload(all), {
    TikTok: { number: 9 }, 'TT Hook Rate': { number: 60 }, 'TT Avg Watch %': { number: 20 }, 'TT Avg Watch Time (s)': { number: 11.4 },
    'TT Retention Graph': { rich_text: [{ text: { content: '{"0":1,"3":0.6}' } }] }
  });
  // Nothing reported this time: what was saved before stays.
  assert.deepEqual(payload(all, { hookRate: null, avgWatchPct: null, avgWatchTimeS: null, retention: null }), { TikTok: { number: 9 } });
});

test('buildUpdatePayloads writes the newer engagement numbers only into columns the database has', () => {
  var cfg = { YT_FIELD_NAME: 'YouTube', FB_FIELD_NAME: 'Facebook' };
  function write(names) {
    var row = { pageId: 'page-1', propertyNames: names };
    return buildUpdatePayloads(cfg, [row], { results: [{ row: row, views: 5, shares: 3, saves: 0 }] }, { results: [{ row: row, views: 7, comments: 2, shares: 1 }] }, null, null)['page-1'];
  }
  assert.deepEqual(write(['YT Shares', 'YT Saves', 'FB Comments', 'FB Shares']), {
    'YouTube': { number: 5 }, 'YT Shares': { number: 3 }, 'YT Saves': { number: 0 },
    'Facebook': { number: 7 }, 'FB Comments': { number: 2 }, 'FB Shares': { number: 1 }
  });
  assert.deepEqual(write(['Name']), { 'YouTube': { number: 5 }, 'Facebook': { number: 7 } });
});
