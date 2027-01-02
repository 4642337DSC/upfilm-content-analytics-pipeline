import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardRow, renderDashboard, buildVideoDetail, buildLongFormRow, buildDashboardShortsFilter, buildDashboardLongFilter, fetchDashboardMonthlyViews, fetchLongFormRows, linkedPageIds, addLinkedNames } from './dashboard.js';
import { notionTiming } from './notion.js';

function page(props) {
  return { properties: props };
}

test('buildDashboardRow reads view counts from cfg-configured field names', () => {
  var cfg = {
    YT_FIELD_NAME: 'V7Z - Yt Shorts',
    FB_FIELD_NAME: 'V7Z - Fb',
    IG_FIELD_NAME: 'V7Z - Insta',
    TT_FIELD_NAME: 'V7Z - TikTok'
  };
  var p = page({
    'Data Postare': { date: { start: '2026-08-01' } },
    'Name': { title: [{ plain_text: 'Test Short' }] },
    'Cod': { rich_text: [{ plain_text: 'M001' }] },
    'Instagram URL': { url: 'https://instagram.com/p/x' },
    'YouTube URL': { url: 'https://youtube.com/shorts/x' },
    'Facebook URL': null,
    'TikTok URL': { url: 'https://tiktok.com/@x/video/1' },
    'V7Z - Yt Shorts': { number: 10 },
    'V7Z - Fb': { number: 20 },
    'V7Z - Insta': { number: 30 },
    'V7Z - TikTok': { number: 40 },
    'Transcript': { rich_text: [{ plain_text: 'hello' }] }
  });

  var row = buildDashboardRow(cfg, p, { M001: 'thumb.jpg' });

  assert.deepEqual(row, [
    'Test Short', 'M001', 10, 20, 30, 40,
    '2026-08-01', 'https://instagram.com/p/x', 'hello', 'thumb.jpg',
    'https://youtube.com/shorts/x', null, 'https://instagram.com/p/x', 'https://tiktok.com/@x/video/1'
  ]);
});

test('buildDashboardRow returns null when there is no post date', () => {
  var cfg = { YT_FIELD_NAME: 'YouTube', FB_FIELD_NAME: 'Facebook', IG_FIELD_NAME: 'Instagram', TT_FIELD_NAME: 'TikTok' };
  var p = page({
    'Data Postare': { date: null },
    'Name': { title: [] },
    'Cod': { rich_text: [] }
  });

  assert.equal(buildDashboardRow(cfg, p, {}), null);
});

test('buildVideoDetail reads the written hook from the "Written Hook" property', () => {
  var p = page({
    'Duration (s)': { number: 34 },
    'Written Hook': { rich_text: [{ plain_text: 'If your lawn is turning brown, ' }, { plain_text: "it's not the heat." }] }
  });

  var detail = buildVideoDetail(p);

  assert.equal(detail.hook, "If your lawn is turning brown, it's not the heat.");
});

test('buildVideoDetail returns null hook when "Written Hook" is absent', () => {
  var p = page({
    'Duration (s)': { number: 34 }
  });

  var detail = buildVideoDetail(p);

  assert.equal(detail.hook, null);
});

test('buildVideoDetail reads who is still there at 3s from the TikTok curve, never from Facebook\'s flat one', () => {
  function text(value) { return { rich_text: [{ plain_text: JSON.stringify(value) }] }; }
  var detail = buildVideoDetail(page({
    'FB Retention Graph': text({ 0: 1, 3: 0.7769 }), 'TT Retention Graph': text({ 0: 1, 3: 0.7769 }),
    'FB Comments': { number: 2 }, 'FB Shares': { number: 0 }, 'YT Shares': { number: 4 }, 'YT Saves': { number: 6 }
  }));

  assert.equal(detail.tt.retentionAt3s, 77.7);
  assert.equal(detail.fb.retentionAt3s, undefined);
  assert.deepEqual([detail.fb.comments, detail.fb.shares, detail.yt.shares, detail.yt.saves], [2, 0, 4, 6]);
});

test('addLinkedNames reads each linked project or topic once and skips the unreadable', async () => {
  var ids = linkedPageIds(page({ 'Project': { relation: [{ id: 'a' }] }, 'Topics': { relation: [{ id: 'b' }, { id: 'a' }] } }));
  assert.deepEqual(ids, ['a', 'b']);
  assert.deepEqual(linkedPageIds(page({})), []);

  var asked = [], details = { one: {}, two: {} };
  notionTiming.scale = 0;
  await addLinkedNames({}, details, { one: ids, two: ['a'] }, async function (cfg, id) { asked.push(id); return id === 'a' ? 'Casa Test' : null; });
  assert.deepEqual(asked, ['a', 'b']);
  assert.deepEqual([details.one.linked, details.two.linked], [['Casa Test'], ['Casa Test']]);
});

test('buildLongFormRow reads views/hook from cfg-configured field names and the plain YT metric properties', () => {
  var cfg = { LONG_FORM_YT_FIELD_NAME: 'YT Views', LONG_FORM_RETENTION_FIELD_NAME: 'YT Retention @30s' };
  var p = page({
    'Data Postare': { date: { start: '2026-08-05' } },
    'Name': { title: [{ plain_text: 'Totul despre fundatii' }] },
    'Cod': { rich_text: [{ plain_text: '26-06' }] },
    'YouTube URL': { url: 'https://www.youtube.com/watch?v=pUNuBwr0bRM' },
    'YT Views': { number: 657 },
    'Duration (s)': { number: 3384 },
    'YT Likes': { number: 33 },
    'YT Comments': { number: 1 },
    'YT Retention @30s': { number: 42.5 },
    'YT Avg Watch %': { number: 12.3 }
  });

  var row = buildLongFormRow(cfg, p, { '26-06': 'thumbs/26-06.jpg' });

  assert.deepEqual(row, [
    'Totul despre fundatii', '26-06', 657, '2026-08-05',
    'https://www.youtube.com/watch?v=pUNuBwr0bRM', 3384, 33, 1, 42.5, 12.3, 'thumbs/26-06.jpg'
  ]);
});

test('buildLongFormRow returns null when there is no post date', () => {
  var cfg = { LONG_FORM_YT_FIELD_NAME: 'YT Views', LONG_FORM_RETENTION_FIELD_NAME: 'YT Retention @30s' };
  var p = page({
    'Data Postare': { date: null },
    'Name': { title: [] },
    'Cod': { rich_text: [] }
  });

  assert.equal(buildLongFormRow(cfg, p, {}), null);
});

test('buildLongFormRow returns null for missing numeric metrics and thumb rather than throwing', () => {
  var cfg = { LONG_FORM_YT_FIELD_NAME: 'YT Views', LONG_FORM_RETENTION_FIELD_NAME: 'YT Retention @30s' };
  var p = page({
    'Data Postare': { date: { start: '2026-08-05' } },
    'Name': { title: [{ plain_text: 'Unposted draft' }] },
    'Cod': { rich_text: [{ plain_text: '26-07' }] },
    'YouTube URL': null
  });

  var row = buildLongFormRow(cfg, p, {});

  assert.deepEqual(row, ['Unposted draft', '26-07', null, '2026-08-05', null, null, null, null, null, null, null]);
});

var NO_DATA = { rows: [], videoDetails: {}, audience: {}, daily: { yt: {}, fb: {}, ig: {} }, followerSnapshots: {}, longFormRows: [] };
function embedded(html, name) { return JSON.parse(new RegExp('var ' + name + ' = (.*?);\\n').exec(html)[1]); }

test('renderDashboard fills every token and keeps odd titles and transcripts intact', async () => {
  var row = ['A $& title', 'S1', 1, null, null, null, '2026-12-01', null, '</script><b>__CLIENT_NAME__</b>', 'thumbs/S1.jpg', null, null, null, null];
  var html = await renderDashboard({ CLIENT_SLUG: 'new-client', CLIENT_NAME: 'NEW <CLIENT>' }, Object.assign({}, NO_DATA, { rows: [row] }), '2027-01-01');

  assert.deepEqual(embedded(html, 'RAW'), [row]);
  assert.equal(html.split('</script>').length, 2, 'the page has exactly one closing script tag');
  assert.equal(html.replace(/var RAW = .*/, '').match(/__[A-Z_]+__/g), null);
  assert.match(html, /<title>NEW &lt;CLIENT&gt; dashboard<\/title>/);
  assert.match(html, /LAST_SYNCED = "2027-01-01"/);
});

test('renderDashboard links the review board only for clients that have one, on a line of its own', async () => {
  var cfg = { CLIENT_SLUG: 'darcomenergy', CLIENT_NAME: 'Darcom Energy' };
  assert.doesNotMatch(await renderDashboard(cfg, NO_DATA, '2027-01-01'), /Review board/);
  assert.match(await renderDashboard(Object.assign({ REVIEW_LINK_URL: 'review/' }, cfg), NO_DATA, '2027-01-01'), /^ *<a class="reports-link" href="review\/">Review board<\/a>$/m);
});

test('renderDashboard borrows YouTube thumbnails for videos without one, but never on a private page', async () => {
  var link = 'https://youtube.com/shorts/abcdefghijk';
  var rows = [
    ['None', 'S1', 1, null, null, null, '2026-12-01', null, '', null, link, null, null, null],
    ['Own', 'S2', 1, null, null, null, '2026-12-01', null, '', 'thumbs/S2.jpg', link, null, null, null]
  ];
  var data = Object.assign({}, NO_DATA, { rows: rows, longFormRows: [['Long', '', 1, '2026-12-01', 'https://www.youtube.com/watch?v=abcdefghijk', 90, 0, 0, null, null, null]] });
  var borrowed = 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg';

  var open = await renderDashboard({ CLIENT_SLUG: 'miradex', CLIENT_NAME: 'MIRADEX' }, data, '2027-01-01');
  assert.deepEqual(embedded(open, 'RAW').map((r) => r[9]), [borrowed, 'thumbs/S2.jpg']);
  assert.equal(embedded(open, 'LONG_FORM')[0][10], borrowed);

  assert.doesNotMatch(await renderDashboard({ CLIENT_SLUG: 'p1', CLIENT_NAME: 'P1' }, data, '2027-01-01'), /ytimg/);
});

test('buildDashboardShortsFilter falls back to the plain Shorts filter when not splitting by Tip', () => {
  var f = buildDashboardShortsFilter({ NOTION_FILTER_TIP: false, DASHBOARD_SPLIT_BY_TIP: false });
  assert.deepEqual(f, { and: [{ property: 'Postat?', checkbox: { equals: true } }] });
});

test('buildDashboardShortsFilter treats an empty Tip as Short and drops Long/Static (select)', () => {
  var f = buildDashboardShortsFilter({ DASHBOARD_SPLIT_BY_TIP: true, TIP_PROPERTY_TYPE: 'select' });
  assert.deepEqual(f.and[1], { or: [
    { property: 'Tip', select: { is_empty: true } },
    { property: 'Tip', select: { equals: 'Short' } }
  ] });
});

test('buildDashboardShortsFilter uses multi_select shapes for multi_select Tip', () => {
  var f = buildDashboardShortsFilter({ DASHBOARD_SPLIT_BY_TIP: true, TIP_PROPERTY_TYPE: 'multi_select' });
  assert.deepEqual(f.and[1].or[0], { property: 'Tip', multi_select: { is_empty: true } });
  assert.deepEqual(f.and[1].or[1], { property: 'Tip', multi_select: { contains: 'Short' } });
});

test('buildDashboardLongFilter selects posted Tip=Long rows', () => {
  var f = buildDashboardLongFilter({ TIP_PROPERTY_TYPE: 'select' });
  assert.deepEqual(f, { and: [
    { property: 'Postat?', checkbox: { equals: true } },
    { property: 'Tip', select: { equals: 'Long' } }
  ] });
});

function mockPages(t, pages) {
  t.mock.method(globalThis, 'fetch', async function () {
    return new Response(JSON.stringify({ object: 'list', results: pages, has_more: false }));
  });
}

test('fetchDashboardMonthlyViews ignores outdated and zeroed duplicates, whatever order they come in', async (t) => {
  function month(date, views, synced) {
    return { id: date + views, properties: { Platform: { select: { name: 'Facebook' } }, Month: { date: { start: date } }, Views: { number: views }, 'Synced At': { date: { start: synced } } } };
  }
  mockPages(t, [
    month('2026-09-01', 2100, '2026-12-31'), month('2026-09-01', 650, '2026-09-14'),
    month('2025-03-01', 14000, '2026-09-01'), month('2025-03-01', 0, '2026-12-31')
  ]);
  var monthly = await fetchDashboardMonthlyViews({ MONTHLY_VIEWS_DATABASE_ID: 'm' });
  assert.deepEqual(monthly, { yt: {}, fb: { '2026-09': 2100, '2025-03': 14000 }, ig: {}, tt: {} });
});

test('fetchLongFormRows reads the column the sync updates when long videos share the shorts database', async (t) => {
  mockPages(t, [page({
    'Data Postare': { date: { start: '2026-11-08' } }, 'Name': { title: [{ plain_text: 'Cat costa' }] },
    'Cod': { rich_text: [{ plain_text: '26-08' }] }, 'YT Views': { number: 1400 }, 'V7Z - Yt Shorts': { number: 1500 }
  })]);
  var cfg = { NOTION_DATABASE_ID: 'v', DASHBOARD_SPLIT_BY_TIP: true, YT_FIELD_NAME: 'V7Z - Yt Shorts', LONG_FORM_YT_FIELD_NAME: 'YT Views' };
  assert.equal((await fetchLongFormRows(cfg, {}))[0][2], 1500);
});
