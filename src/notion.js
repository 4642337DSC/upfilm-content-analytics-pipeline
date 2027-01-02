import { fetchJson, fetchText } from './http.js';
import { NOTION_VERSION, TEXT_MATCH_THRESHOLD, TEXT_MARGIN } from './config.js';
import { dateKeyInTz } from './util.js';

// Concurrent Notion writers (tried 3, reasoning that Notion's documented
// ~3 req/sec average "should" tolerate 3 workers) burst well past that
// average, because each worker fires its next request the instant the last
// one resolves with no pacing between them - confirmed live on isogreen's
// ~150-row sync: 46 writes hit rate_limited, and the cascade got bad enough
// that a *later*, unrelated Notion query (buildDashboard's own read) also
// got rate-limited and threw, silently killing that run's dashboard rebuild
// (sync.js's try/catch logged it and moved on, so the job still reported
// "success" - the live site just quietly kept serving the previous day's
// build). Every write loop in this file is therefore strictly sequential,
// via writeManyWithRetry below, which paces each request instead of relying
// on a worker-count limit.

function notionHeaders(cfg) {
  return {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + cfg.NOTION_TOKEN,
    'Notion-Version': NOTION_VERSION
  };
}

export async function fetchNotionRows(cfg, tipValue) {
  var rows = [];
  var cursor = null;
  do {
    var payload = {
      page_size: 100,
      filter: buildShortsFilter(cfg, tipValue)
    };
    if (cursor) payload.start_cursor = cursor;
    var data = await queryNotionDatabase(cfg, cfg.NOTION_DATABASE_ID, payload);
    if (data.object === 'error') throw new Error('Notion query failed: ' + data.message);
    (data.results || []).forEach(function (page) { rows.push(parseNotionRow(page)); });
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return rows;
}

// "Data Postare" as yyyy-MM-dd. Notion returns a full timestamp when someone
// also sets a time of day; everything downstream expects a plain date.
export function postDateOf(props) {
  var start = props['Data Postare'] && props['Data Postare'].date ? props['Data Postare'].date.start : null;
  return start && start.length > 10 ? dateKeyInTz(start) : start;
}

export function parseNotionRow(page) {
  var props = page.properties;
  var name = (props['Name'].title || []).map(function (t) { return t.plain_text; }).join('');
  var cod = extractCod(props['Cod']); // "Cod" is rich_text on ISOGREEN/Miradex but a formula (string) on Darcom
  var text = richTextToString(props['Text']);
  var dateStart = postDateOf(props);
  var youtubeUrl = props['YouTube URL'] ? props['YouTube URL'].url : null;
  var tiktokUrl = props['TikTok URL'] ? props['TikTok URL'].url : null;
  var instagramUrl = props['Instagram URL'] ? props['Instagram URL'].url : null;
  var facebookUrl = props['Facebook URL'] ? props['Facebook URL'].url : null;
  var thumbnailUrl = extractThumbnailUrl(props['Thumbnail']);
  return { pageId: page.id, name: name, cod: cod, text: text, tip: tipToString(props['Tip']), postDate: dateStart, youtubeUrl: youtubeUrl, tiktokUrl: tiktokUrl, instagramUrl: instagramUrl, facebookUrl: facebookUrl, thumbnailUrl: thumbnailUrl, propertyNames: Object.keys(props) };
}

// "Tip" is multi_select on some clients and a single select on others; '' when empty.
function tipToString(prop) {
  if (!prop) return '';
  if (prop.multi_select) return prop.multi_select.map(function (o) { return o.name; }).join(', ');
  return prop.select ? prop.select.name : '';
}

export function extractThumbnailUrl(prop) {
  if (!prop || !prop.files || !prop.files.length) return null;
  var f = prop.files[0];
  if (f.type === 'external' && f.external) return f.external.url;
  if (f.type === 'file' && f.file) return f.file.url;
  return null;
}

export function richTextToString(prop) {
  if (!prop || !prop.rich_text) return '';
  return prop.rich_text.map(function (t) { return t.plain_text; }).join('');
}

// "Cod" was always rich_text until Darcom, whose "Cod" is a formula
// (e.g. "26-116") instead - notion.js's parseNotionRow used
// richTextToString unconditionally, so `row.cod` silently came back ''
// for every Darcom row (a formula property has no .rich_text field at
// all), which in turn made syncThumbnails skip every row outright (its
// `if (!row.cod) continue` guard) - zero thumbnails ever downloaded,
// with no error to point at why.
export function extractCod(prop) {
  if (!prop) return '';
  if (prop.rich_text) return richTextToString(prop);
  if (prop.formula && prop.formula.type === 'string') return prop.formula.string || '';
  return '';
}

// Notion writes used to be fire-and-forget (fetchJson's result was never
// even captured), so a rate-limited or otherwise-rejected write failed
// completely silently - no log line, no exception, nothing. That turned out
// to be a real problem: running two backfill scripts against the same
// integration token at once (each doing 1000+ sequential find+write calls)
// tripped Notion's rate limit partway through, and most of a day's worth of
// Facebook writes just vanished with zero trace. This wraps every write with
// a few retries on rate-limiting and a loud console.log on anything else
// that fails, so a re-run's log actually says what happened instead of
// reporting a write count that was never verified.
async function notionWrite(url, options, label) {
  var maxAttempts = 4;
  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    var result;
    try {
      result = await fetchJson(url, options);
    } catch (e) {
      // Notion (or a proxy in front of it) occasionally answers a write with
      // a non-JSON body - an HTML error page from a transient 5xx - which
      // used to throw straight out of JSON.parse with no try/catch anywhere
      // above it, crashing the whole writeUpdates loop and losing every
      // remaining page's write for that sync run. Treat it the same as a
      // rate-limited response: retry with backoff, then give up loudly.
      if (attempt < maxAttempts) {
        console.log('Notion write got a non-JSON response (' + label + '), retrying: ' + e.message);
        await new Promise(function (resolve) { setTimeout(resolve, attempt * 800); });
        continue;
      }
      console.log('Notion write failed (' + label + '): ' + e.message);
      return null;
    }
    if (!result || result.object !== 'error') return result;
    if (result.code === 'rate_limited' && attempt < maxAttempts) {
      await new Promise(function (resolve) { setTimeout(resolve, attempt * 800); });
      continue;
    }
    console.log('Notion write failed (' + label + '): ' + result.message);
    return result;
  }
}

export async function updateNotionPage(cfg, pageId, properties) {
  return notionWrite('https://api.notion.com/v1/pages/' + pageId, {
    method: 'PATCH',
    headers: notionHeaders(cfg),
    body: JSON.stringify({ properties: properties })
  }, 'update ' + pageId);
}

export async function createNotionPage(cfg, databaseId, properties) {
  return notionWrite('https://api.notion.com/v1/pages', {
    method: 'POST',
    headers: notionHeaders(cfg),
    body: JSON.stringify({ parent: { database_id: databaseId }, properties: properties })
  }, 'create in ' + databaseId);
}

// Moves a page to Notion's trash - for one-time cleanup of bad historical
// rows (see scripts/backfill-clean-instagram-zero-views.js). Distinct from
// updateNotionPage, which only ever touches properties.
export async function archiveNotionPage(cfg, pageId) {
  return notionWrite('https://api.notion.com/v1/pages/' + pageId, {
    method: 'PATCH',
    headers: notionHeaders(cfg),
    body: JSON.stringify({ archived: true })
  }, 'archive ' + pageId);
}

// Reads used to give up on the first "You have been rate limited". That was
// worse than a failed write: a lookup that gave up looked like "no such row
// yet", so the writers below created a second row for a month or day that
// already had one. Retries here, and still returns Notion's error object if
// it never clears, so callers must check for it.
var RETRYABLE_NOTION_ERRORS = ['rate_limited', 'internal_server_error', 'service_unavailable', 'gateway_timeout'];
var NOTION_READ_ATTEMPTS = 6;

// The title of a linked page, or null when it can't be read (not shared with
// the integration, for one).
export async function fetchNotionPageTitle(cfg, pageId) {
  for (var attempt = 1; attempt <= 4; attempt++) {
    var data = null;
    try { data = await fetchJson('https://api.notion.com/v1/pages/' + pageId, { headers: notionHeaders(cfg) }); } catch (e) { data = { object: 'error', code: 'service_unavailable' }; }
    if (data && data.object !== 'error') {
      var title = Object.keys(data.properties || {}).map(function (k) { return data.properties[k]; }).find(function (p) { return p.type === 'title'; });
      return title ? title.title.map(function (t) { return t.plain_text; }).join('').trim() || null : null;
    }
    if (!data || RETRYABLE_NOTION_ERRORS.indexOf(data.code) === -1) return null;
    await sleep(attempt * 1000 * notionTiming.scale);
  }
  return null;
}

export async function queryNotionDatabase(cfg, databaseId, payload) {
  for (var attempt = 1; ; attempt++) {
    var data, retryAfterS = 0;
    try {
      var res = await fetchText('https://api.notion.com/v1/databases/' + databaseId + '/query', {
        method: 'POST',
        headers: notionHeaders(cfg),
        body: JSON.stringify(payload || { page_size: 100 })
      });
      retryAfterS = Number(res.headers.get('retry-after')) || 0;
      data = res.json();
    } catch (e) { // dropped connection, or an HTML error page instead of JSON
      data = { object: 'error', code: 'service_unavailable', message: e.message };
    }
    if (!data) data = { object: 'error', code: 'service_unavailable', message: 'empty response' };
    if (data.object !== 'error' || RETRYABLE_NOTION_ERRORS.indexOf(data.code) === -1 || attempt === NOTION_READ_ATTEMPTS) return data;
    await sleep(Math.max(retryAfterS * 1000, attempt * 1000 * notionTiming.scale));
  }
}

// Tests set scale to 0 so retries and pacing don't slow them down.
export var notionTiming = { scale: 1 };

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// notionWrite's own per-request retries (4 attempts, ~0.8-3.2s backoff) can
// still exhaust and give up even at concurrency 1, because nothing paces the
// *next* write - each one fires the instant the last resolved, still
// bursting past Notion's ~3 req/sec average once a client has more than a
// couple hundred rows/months/days to write in one run (see
// NOTION_WRITE_CONCURRENCY's comment above). Confirmed live: a different
// handful of writes failed with "You have been rate limited" on every day's
// run, across every write loop in this file (per-video Shorts updates,
// Monthly/Daily Views upserts, follower snapshots) - not just the one that
// happened to be reported. A write that exhausts notionWrite's retries there
// almost always isn't broken, just unlucky - it happened to run while the
// limit was hot. Silently dropping it meant a freshly-matched video's very
// first Views write (or a day's Monthly/Daily Views rollup) could vanish for
// the rest of the run, only reappearing whatever day it later got lucky.
var NOTION_WRITE_PACING_MS = 350;

// Shared by every "loop of Notion writes" call site in this file
// (writeUpdates, writeMonthlyViews, writeDailyViews, syncAudience's follower
// snapshots) - paces sequential writes and gives anything that still fails
// (rate-limited through all of notionWrite's own retries) one more attempt
// after the rest of the batch has had time to clear, instead of dropping it
// for the run. `writeFn(item)` performs the write (and, where applicable,
// its own preceding find-existing-row lookup) and returns notionWrite's
// result; `describe(item)` is only used for the log line.
export async function writeManyWithRetry(items, writeFn, describe) {
  var failed = [];
  for (var i = 0; i < items.length; i++) {
    var result = await writeFn(items[i]);
    if (!result || result.object === 'error') failed.push(items[i]);
    await sleep(NOTION_WRITE_PACING_MS * notionTiming.scale);
  }
  if (!failed.length) return;
  console.log('Retrying ' + failed.length + ' Notion write(s) that hit the rate limit: ' + failed.map(describe).join(', '));
  await sleep(3000 * notionTiming.scale);
  for (var j = 0; j < failed.length; j++) {
    var item = failed[j];
    var result2 = await writeFn(item);
    if (!result2 || result2.object === 'error') {
      console.log('Notion write still failing after retry pass (' + describe(item) + ') - giving up for this run.');
    }
    await sleep(NOTION_WRITE_PACING_MS * notionTiming.scale);
  }
}

// ===== One row per platform per date (Monthly Views, Daily Views, Follower Snapshots) =====

// Which of two rows for the same platform and date to believe: a real number
// beats an empty or 0 one, then the most recently synced. Duplicates exist
// from before queryNotionDatabase retried (see its comment), so every reader
// and writer of these databases has to agree on the same one.
export function isBetterDatedRow(a, b) {
  if ((a.value > 0) !== (b.value > 0)) return a.value > 0;
  return (a.syncedAt || '') > (b.syncedAt || '');
}

export function readDatedRow(page, dateProperty, valueProperty) {
  var props = page.properties;
  var date = props[dateProperty] && props[dateProperty].date ? props[dateProperty].date.start : null;
  return {
    id: page.id,
    date: date ? date.slice(0, 10) : null,
    value: props[valueProperty] ? props[valueProperty].number : null,
    syncedAt: props['Synced At'] && props['Synced At'].date ? props['Synced At'].date.start : null
  };
}

// { "YYYY-MM-DD": row } for one platform between two dates (inclusive).
// Throws if Notion can't answer: "couldn't look" must never be read as "not there".
async function fetchDatedRows(cfg, db, platform, from, to) {
  var byDate = {};
  var cursor = null;
  do {
    var payload = {
      filter: {
        and: [
          { property: 'Platform', select: { equals: platform } },
          { property: db.dateProperty, date: { on_or_after: from } },
          { property: db.dateProperty, date: { on_or_before: to } }
        ]
      },
      page_size: 100
    };
    if (cursor) payload.start_cursor = cursor;
    var data = await queryNotionDatabase(cfg, db.id, payload);
    // Notion refuses to filter by an option the database has never had. That is
    // a definite "no rows yet", and the first write adds the option.
    if (data.code === 'validation_error' && /option/i.test(data.message) && data.message.indexOf(platform) !== -1) return byDate;
    if (data.object === 'error') throw new Error('Could not look up existing ' + platform + ' rows: ' + data.message);
    (data.results || []).forEach(function (page) {
      var row = readDatedRow(page, db.dateProperty, db.valueProperty);
      if (row.date && (!byDate[row.date] || isBetterDatedRow(row, byDate[row.date]))) byDate[row.date] = row;
    });
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return byDate;
}

// Updates the row a date already has, or creates it. Existing rows are read
// once up front rather than one lookup per date, which also halves the
// requests that used to trip the rate limit. `keep(storedRow, value, date)`
// can veto a write.
async function upsertDatedRows(cfg, db, platform, source, valuesByDate, keep) {
  var dates = Object.keys(valuesByDate).sort();
  if (!dates.length) return;
  var stored = await fetchDatedRows(cfg, db, platform, dates[0], dates[dates.length - 1]);
  if (keep) dates = dates.filter(function (date) { return keep(stored[date], valuesByDate[date], date); });
  function label(date) { return platform + ' · ' + date.slice(0, db.labelLength); }

  await writeManyWithRetry(dates, async function (date) {
    var props = {
      'Label': { title: [{ text: { content: label(date) } }] },
      'Platform': { select: { name: platform } },
      'Synced At': { date: { start: new Date().toISOString() } }
    };
    props[db.dateProperty] = { date: { start: date } };
    props[db.valueProperty] = { number: valuesByDate[date] };
    if (source) props['Source'] = { select: { name: source } };
    return stored[date] ? updateNotionPage(cfg, stored[date].id, props) : createNotionPage(cfg, db.id, props);
  }, label);
}

// Meta answers for roughly the last two years only, and returns 0 (not an
// error) for days before that. So a finished month first shrinks as its days
// age out, then reads 0 - confirmed live, with 0 written over two months of
// real Facebook totals. A finished month settles by a few views at most, so a
// real drop is always lost history, and a whole month of 0 is "no data"
// rather than a measurement.
var FINISHED_MONTH_MAX_DROP = 0.1;

export function shouldWriteMonth(storedValue, newValue, monthStart, today) {
  if (!(newValue > 0)) return false;
  var finished = monthStart.slice(0, 7) < today.slice(0, 7);
  return !(finished && storedValue > 0 && newValue < storedValue * (1 - FINISHED_MONTH_MAX_DROP));
}

// Upserts one row per { "YYYY-MM": views } entry into MONTHLY_VIEWS_DATABASE_ID.
// Shared by every platform's monthly sync (youtube/facebook/instagram), and by
// scripts/backfill-tiktok-monthly.js, whose hand-typed numbers are always written.
export async function writeMonthlyViews(cfg, platform, source, monthlyMap) {
  var byDate = {};
  Object.keys(monthlyMap).forEach(function (monthKey) { byDate[monthKey + '-01'] = monthlyMap[monthKey]; });
  var today = new Date().toISOString();
  var db = { id: cfg.MONTHLY_VIEWS_DATABASE_ID, dateProperty: 'Month', valueProperty: 'Views', labelLength: 7 };
  await upsertDatedRows(cfg, db, platform, source, byDate, source === 'tiktok-manual' ? null : function (row, value, date) {
    var ok = shouldWriteMonth(row ? row.value : null, value, date, today);
    if (!ok && row && row.value > 0) {
      console.log(platform + ' ' + date.slice(0, 7) + ': kept ' + row.value + ' views, the API now returns ' + value + '.');
    }
    return ok;
  });
}

// Day-grained sibling of writeMonthlyViews, writing to DAILY_VIEWS_DATABASE_ID
// - powers the dashboard's custom date-range "Total views" KPI with real
// per-day numbers instead of a post-date-filtered lifetime-total estimate.
// See src/dailyViews.js.
export async function writeDailyViews(cfg, platform, source, dailyMap) {
  var db = { id: cfg.DAILY_VIEWS_DATABASE_ID, dateProperty: 'Date', valueProperty: 'Views', labelLength: 10 };
  await upsertDatedRows(cfg, db, platform, source, dailyMap);
}

// One row per platform per day, { "YYYY-MM-DD": followers }, into
// FOLLOWER_SNAPSHOTS_DATABASE_ID. The daily sync (src/audience.js) writes
// today's count; scripts/backfill-follower-history.js writes a whole history.
export async function writeFollowerSnapshots(cfg, platform, dailyMap) {
  var db = { id: cfg.FOLLOWER_SNAPSHOTS_DATABASE_ID, dateProperty: 'Date', valueProperty: 'Followers', labelLength: 10 };
  await upsertDatedRows(cfg, db, platform, null, dailyMap);
}

// Every snapshot for one platform, ascending by date, as
// [{ date: "YYYY-MM-DD", value: <number> }]. Rows with no numeric Followers
// value are dropped. Used by src/audience.js to find the newest precise
// anchor for the YouTube subscriber reconstruction, and by the history
// backfill for the same.
export async function fetchFollowerSnapshots(cfg, platform) {
  if (!cfg.FOLLOWER_SNAPSHOTS_DATABASE_ID) return [];
  var out = [];
  var cursor = null;
  do {
    var payload = {
      filter: { property: 'Platform', select: { equals: platform } },
      sorts: [{ property: 'Date', direction: 'ascending' }],
      page_size: 100
    };
    if (cursor) payload.start_cursor = cursor;
    var data = await queryNotionDatabase(cfg, cfg.FOLLOWER_SNAPSHOTS_DATABASE_ID, payload);
    if (data.object === 'error') throw new Error('Follower Snapshots query failed: ' + data.message);
    (data.results || []).forEach(function (page) {
      var props = page.properties;
      var date = props['Date'] && props['Date'].date ? props['Date'].date.start : null;
      var value = props['Followers'] ? props['Followers'].number : null;
      if (date && typeof value === 'number') out.push({ date: date.slice(0, 10), value: value });
    });
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return out;
}

// ===== Matching (shared across platforms) =====
// Primary key: "Data Postare" vs the post's publish date (same calendar day
// in SYNC_TIMEZONE, with a +-1 day fallback). Among same-day candidates, the
// platform caption/description must roughly match the Notion "Text"
// property to confirm/disambiguate - a date match alone is only trusted
// when it's the sole candidate for that day.

export function matchContent(postDate, rowText, candidates) {
  if (!postDate) return null;

  var dated = candidatesForDate(postDate, candidates, 0);
  if (!dated.length) dated = candidatesForDate(postDate, candidates, 1);
  if (!dated.length) return null;

  var target = normalize(rowText);
  if (target) {
    var ranked = rankBySimilarity(target, dated, function (c) { return normalize(c.text); });
    if (ranked.length && ranked[0].score >= TEXT_MATCH_THRESHOLD &&
        (ranked.length === 1 || ranked[0].score - ranked[1].score >= TEXT_MARGIN)) {
      return { id: ranked[0].item.id, method: 'date+text', score: ranked[0].score };
    }
    return null; // candidates existed but none matched the Text property well enough
  }

  if (dated.length === 1) {
    return { id: dated[0].id, method: 'date-only (no Text to verify)', score: null };
  }
  return null;
}

// Exported so youtube.js can sanity-check an already-cached URL against the
// row's *current* "Data Postare" - see textMatches below for why date alone
// isn't a safe invalidation signal on its own.
export function daysApart(dateA, dateB) {
  var msA = new Date(dateKeyInTz(dateA) + 'T00:00:00').getTime();
  var msB = new Date(dateKeyInTz(dateB) + 'T00:00:00').getTime();
  return Math.round(Math.abs(msA - msB) / 86400000);
}

function candidatesForDate(postDate, candidates, dayTolerance) {
  return candidates.filter(function (c) { return daysApart(postDate, c.publishedAt) <= dayTolerance; });
}


function rankBySimilarity(target, candidates, getText) {
  return candidates
    .map(function (item) { return { item: item, score: diceCoefficient(target, getText(item)) }; })
    .sort(function (a, b) { return b.score - a.score; });
}

export function findById(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

// One post belongs to one row. Matching looks at each row on its own, so two
// rows could end up on the same post and both store its counts: a long video
// has no "Text", takes the only Reel posted within a day of it by date alone,
// and that Reel is really the short tracked in another row. The URL written
// back then made the mix-up permanent, since saved URLs are trusted.
//
// `results` are one platform's matches, each with a `postId`. For every post
// claimed twice, the row that fits best keeps it and the rest are dropped.
// Rows whose saved URL is what tied them to the post (`savedIdOf(row)`) are
// returned as `released`, so buildUpdatePayloads can empty the counts that
// were never theirs. If nothing separates two rows, both are left alone.
export function settleSharedPosts(results, candidates, savedIdOf) {
  var byPost = {};
  results.forEach(function (r) { (byPost[r.postId] = byPost[r.postId] || []).push(r); });

  var dropped = [], released = [];
  Object.keys(byPost).forEach(function (postId) {
    if (byPost[postId].length < 2) return;
    var post = findById(candidates, postId);
    var ranked = byPost[postId]
      .map(function (r) { return { result: r, fit: fitOf(r.row, post, savedIdOf(r.row) === postId) }; })
      .sort(function (a, b) { return compareFit(b.fit, a.fit); });
    ranked.slice(1).forEach(function (loser) {
      if (compareFit(ranked[0].fit, loser.fit) === 0) {
        console.log('"' + ranked[0].result.row.name + '" and "' + loser.result.row.name + '" share post ' + postId + ' and nothing tells them apart - check them by hand. The post says: ' + JSON.stringify(((post && (post.title || post.text)) || '').slice(0, 200)));
        return;
      }
      console.log('Post ' + postId + ' belongs to "' + ranked[0].result.row.name + '", not "' + loser.result.row.name + '".');
      dropped.push(loser.result);
      if (savedIdOf(loser.result.row) === postId) released.push(loser.result.row);
    });
  });
  return { results: results.filter(function (r) { return dropped.indexOf(r) === -1; }), released: released };
}

// Strongest evidence first: the caption is the row's Text or the title
// (YouTube only) is its Name, then the caption mentions the Name, then the
// kind of row (posts on these feeds are shorts unless something says
// otherwise), then the closest date, then the row already linked to it - so
// emptying the link on the wrong row settles a tie for good. The title has to
// count as much as the Text: a long video's description loosely resembles the
// Text of other rows about the same house, which alone would hand the video
// to one of them.
function fitOf(row, post, linked) {
  var caption = normalize(post && post.text), title = normalize(post && post.title), name = normalize(row.name);
  var text = diceCoefficient(normalize(row.text), caption);
  var titled = diceCoefficient(name, title);
  var named = name.length >= 8 && (' ' + caption + ' ').indexOf(' ' + name + ' ') !== -1;
  var tip = row.tip || 'Short'; // shorts are often left untagged
  return [
    Math.max(text >= TEXT_MATCH_THRESHOLD ? text : 0, titled >= 0.8 ? titled : 0),
    named ? 1 : 0,
    tip.indexOf('Short') !== -1 ? 2 : tip.indexOf('Long') !== -1 ? 1 : 0,
    post && row.postDate ? -daysApart(row.postDate, post.publishedAt) : 0,
    linked ? 1 : 0
  ];
}

function compareFit(a, b) {
  if (Math.abs(a[0] - b[0]) >= TEXT_MARGIN) return a[0] - b[0];
  for (var i = 1; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function normalize(s) {
  if (!s) return '';
  var map = { 'ă': 'a', 'â': 'a', 'î': 'i', 'ș': 's', 'ş': 's', 'ț': 't', 'ţ': 't' };
  return s.toLowerCase().replace(/[ăâîșşțţ]/g, function (c) { return map[c]; })
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function bigrams(s) {
  var grams = [];
  for (var i = 0; i < s.length - 1; i++) grams.push(s.substring(i, i + 2));
  return grams;
}

function diceCoefficient(a, b) {
  if (!a || !b) return 0;
  var A = bigrams(a);
  var B = bigrams(b).slice();
  if (!A.length || !B.length) return 0;
  var totalLength = A.length + B.length; // capture before B gets mutated below
  var matches = 0;
  A.forEach(function (g) {
    var idx = B.indexOf(g);
    if (idx !== -1) { matches++; B.splice(idx, 1); }
  });
  return (2 * matches) / totalLength;
}

// ===== Cross-platform report/write helpers =====

export function buildShortsFilter(cfg, tipValue) {
  var tip = tipValue || 'Short';
  var and = [{ property: 'Postat?', checkbox: { equals: true } }];
  if (cfg.NOTION_FILTER_TIP) {
    // Most clients' "Tip" property is multi_select (a row can be tagged
    // both Short and Long); Darcom Energy's is a plain single select
    // instead - cfg.TIP_PROPERTY_TYPE picks the matching Notion filter
    // shape per client. Defaults to multi_select so every existing
    // client's behavior/tests are unaffected.
    //
    // tipValue lets a caller target "Long" instead of the default "Short"
    // - used by sync.js's same-database Long Form pass (Darcom), which
    // reuses this same filter/database rather than Miradex's separate
    // Long Form database.
    var tipFilter = cfg.TIP_PROPERTY_TYPE === 'select'
      ? { property: 'Tip', select: { equals: tip } }
      : { property: 'Tip', multi_select: { contains: tip } };
    and.unshift(tipFilter);
  }
  return { and: and };
}

export function buildPlatformReport(rows, results, released) {
  var matchedPageIds = {};
  results.forEach(function (r) { matchedPageIds[r.row.pageId] = true; });
  var unmatched = rows.filter(function (row) { return !matchedPageIds[row.pageId]; });
  return { results: results, unmatched: unmatched, released: released || [] };
}

function setNum(props, key, value) {
  if (typeof value === 'number') props[key] = { number: value };
}

// Everything a platform's sync writes on a row, for emptying it again when the
// post turns out to belong to another row (see settleSharedPosts).
function platformFields(cfg) {
  return {
    yt: { url: 'YouTube URL', text: 'YT Retention Graph', numbers: [cfg.YT_FIELD_NAME, 'Duration (s)', 'YT Likes', 'YT Comments', 'YT Hook Rate', cfg.RETENTION_WINDOW_FIELD_NAME, 'YT Avg Watch %', 'YT Avg Watch Time (s)', 'YT Retention vs Similar', 'YT Shares', 'YT Saves'] },
    fb: { url: 'Facebook URL', text: 'FB Retention Graph', numbers: [cfg.FB_FIELD_NAME, 'FB Likes', 'FB Hook Rate', 'FB Avg Watch %', 'FB Avg Watch Time (s)', 'FB Comments', 'FB Shares'] },
    ig: { url: 'Instagram URL', numbers: [cfg.IG_FIELD_NAME, 'IG Likes', 'IG Comments', 'IG Saves', 'IG Shares', 'IG Hook Rate', 'IG Avg Watch %', 'IG Avg Watch Time (s)'] },
    tt: { url: 'TikTok URL', text: 'TT Retention Graph', numbers: [cfg.TT_FIELD_NAME, 'TT Likes', 'TT Comments', 'TT Shares', 'TT Saves', 'TT Hook Rate', 'TT Avg Watch %', 'TT Avg Watch Time (s)'] }
  };
}

// For newer columns, which a client's database may not have yet. Naming one that
// doesn't exist would make Notion reject the whole update, views included.
function setNumIfColumn(props, row, key, value) {
  if (row.propertyNames && row.propertyNames.indexOf(key) !== -1) setNum(props, key, value);
}

export function buildUpdatePayloads(cfg, rows, yt, fb, ig, tt) {
  var byPage = {};
  function entryFor(row) {
    if (!byPage[row.pageId]) byPage[row.pageId] = {};
    return byPage[row.pageId];
  }

  var fields = platformFields(cfg);
  [[yt, fields.yt], [fb, fields.fb], [ig, fields.ig], [tt, fields.tt]].forEach(function (pair) {
    if (!pair[0]) return;
    (pair[0].released || []).forEach(function (row) {
      var props = entryFor(row);
      // Notion rejects the whole update if one property doesn't exist on the page.
      function has(name) { return row.propertyNames && row.propertyNames.indexOf(name) !== -1; }
      pair[1].numbers.filter(has).forEach(function (name) { props[name] = { number: null }; });
      if (has(pair[1].url)) props[pair[1].url] = { url: null };
      if (pair[1].text && has(pair[1].text)) props[pair[1].text] = { rich_text: [] };
    });
  });

  yt.results.forEach(function (r) {
    var props = entryFor(r.row);
    props[cfg.YT_FIELD_NAME] = { number: r.views };
    if (r.url) props['YouTube URL'] = { url: r.url };
    // Off by default - see cfg.SYNC_TITLE_FROM_YOUTUBE's comment in
    // config.js. Written every run a title is known (not just on a fresh
    // match), so a video renamed on YouTube after the fact stays in sync.
    if (cfg.SYNC_TITLE_FROM_YOUTUBE && r.youtubeTitle) {
      props['Name'] = { title: [{ text: { content: r.youtubeTitle } }] };
    }
    // Duration only needs one source since it's the same video everywhere -
    // YouTube is used since every row is matched there and it's a single
    // extra field on a call the sync already makes (see
    // fetchYouTubeViewCounts), unlike Facebook (a separate field-expansion
    // request) or Instagram/TikTok (no duration field available at all).
    setNum(props, 'Duration (s)', r.duration);
    setNum(props, 'YT Likes', r.likes);
    setNum(props, 'YT Comments', r.comments);
    setNumIfColumn(props, r.row, 'YT Shares', r.shares);
    setNumIfColumn(props, r.row, 'YT Saves', r.saves);
    setNum(props, 'YT Hook Rate', r.hookRate);
    // Field name is configurable (defaults to "YT Retention @3s") - Long
    // Form's sync pass points this at "YT Retention @30s" instead, since
    // cfg.RETENTION_WINDOW_SECONDS there is 30, not 3 (see src/sync.js and
    // pickRetentionAtWindow's comment in youtube.js for why).
    setNum(props, cfg.RETENTION_WINDOW_FIELD_NAME, r.retentionAtWindow);
    setNum(props, 'YT Avg Watch %', r.avgWatchPct);
    setNum(props, 'YT Avg Watch Time (s)', r.avgWatchTimeS);
    if (typeof r.relativeRetentionPerformance === 'number') {
      props['YT Retention vs Similar'] = { number: Math.round(r.relativeRetentionPerformance * 1000) / 10 };
    }
    // Same reasoning as Facebook's retention graph - not a scalar, so it's
    // compact JSON in a rich_text column rather than one column per point.
    if (r.retention) props['YT Retention Graph'] = { rich_text: [{ text: { content: JSON.stringify(r.retention) } }] };
  });
  if (fb) {
    fb.results.forEach(function (r) {
      var props = entryFor(r.row);
      props[cfg.FB_FIELD_NAME] = { number: r.views };
      if (r.url) props['Facebook URL'] = { url: r.url };
      setNum(props, 'FB Likes', r.likes);
      setNumIfColumn(props, r.row, 'FB Comments', r.comments);
      setNumIfColumn(props, r.row, 'FB Shares', r.shares);
      setNum(props, 'FB Hook Rate', r.hookRate);
      setNum(props, 'FB Avg Watch %', r.avgWatchPct);
      setNum(props, 'FB Avg Watch Time (s)', r.avgWatchTimeS);
      // Not a scalar - the only metric here that isn't - so it's stored as
      // compact JSON rather than getting its own column-per-second. Small
      // enough (a Reel's length in points) to fit one rich_text block well
      // under Notion's 2000-character limit.
      if (r.retention) props['FB Retention Graph'] = { rich_text: [{ text: { content: JSON.stringify(r.retention) } }] };
    });
  }
  if (ig) {
    ig.results.forEach(function (r) {
      var props = entryFor(r.row);
      props[cfg.IG_FIELD_NAME] = { number: r.views };
      if (r.url) props['Instagram URL'] = { url: r.url };
      setNum(props, 'IG Likes', r.likes);
      setNum(props, 'IG Comments', r.comments);
      setNum(props, 'IG Saves', r.saves);
      setNum(props, 'IG Shares', r.shares);
      setNum(props, 'IG Hook Rate', r.hookRate);
      setNum(props, 'IG Avg Watch %', r.avgWatchPct);
      setNum(props, 'IG Avg Watch Time (s)', r.avgWatchTimeS);
    });
  }
  if (tt) {
    tt.results.forEach(function (r) {
      var props = entryFor(r.row);
      props[cfg.TT_FIELD_NAME] = { number: r.views };
      if (r.url) props['TikTok URL'] = { url: r.url };
      setNum(props, 'TT Likes', r.likes);
      setNum(props, 'TT Comments', r.comments);
      setNum(props, 'TT Shares', r.shares);
      setNum(props, 'TT Saves', r.saves);
      // Newer columns, which a client's database may not have yet. Naming one
      // that doesn't exist would make Notion reject the views as well.
      function has(name) { return r.row.propertyNames && r.row.propertyNames.indexOf(name) !== -1; }
      if (has('TT Hook Rate')) setNum(props, 'TT Hook Rate', r.hookRate);
      if (has('TT Avg Watch %')) setNum(props, 'TT Avg Watch %', r.avgWatchPct);
      if (has('TT Avg Watch Time (s)')) setNum(props, 'TT Avg Watch Time (s)', r.avgWatchTimeS);
      if (r.retention && has('TT Retention Graph')) props['TT Retention Graph'] = { rich_text: [{ text: { content: JSON.stringify(r.retention) } }] };
    });
  }

  return byPage;
}

export async function writeUpdates(cfg, rows, yt, fb, ig, tt) {
  var byPage = buildUpdatePayloads(cfg, rows, yt, fb, ig, tt);
  await writeManyWithRetry(Object.keys(byPage), function (pageId) {
    return updateNotionPage(cfg, pageId, byPage[pageId]);
  }, function (pageId) { return pageId; });
}
