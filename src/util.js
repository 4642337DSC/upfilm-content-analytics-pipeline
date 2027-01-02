export const SYNC_TIMEZONE = 'Europe/Bucharest';

// Runs fn over items with at most `limit` in flight at once, preserving
// result order. The per-video/per-media API calls this backs (YouTube
// Analytics retention, Instagram insights, Notion page writes) have no
// batched equivalent, so they used to run one at a time in a for-loop -
// fine for a handful of rows, but tens of minutes of pure network latency
// once a client has a few hundred. Each call site still owns its own
// concurrency number so it can stay under that specific API's own rate
// limit rather than sharing one guess across very different services.
export async function mapWithConcurrency(items, limit, fn) {
  var results = new Array(items.length);
  var nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      var i = nextIndex++;
      results[i] = await fn(items[i], i);
    }
  }
  var workers = [];
  for (var w = 0; w < Math.min(limit, items.length); w++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

// Equivalent of Apps Script's Utilities.formatDate(d, SYNC_TIMEZONE, 'yyyy-MM-dd').
export function isoDate(d) {
  var parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SYNC_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(d);
  var map = {};
  parts.forEach(function (p) { map[p.type] = p.value; });
  return map.year + '-' + map.month + '-' + map.day;
}

export function dateKeyInTz(isoString) {
  return isoDate(new Date(isoString));
}

// Meta counts Facebook and Instagram views in whole days that run from
// midnight to midnight US Pacific time (10:00 to 10:00 in Romania, an hour off
// for a few weeks a year) and gives nothing finer, so a day can't be re-cut at
// Romanian midnight. Each is filed under the date it starts on, which is the
// same date in Romania and holds most of that Romanian day.
export const META_DAY_TIMEZONE = 'America/Los_Angeles';

// The date of the Meta day that ends at endTime (exclusive).
export function metaDayEndingAt(endTime) {
  return new Date(Date.parse(endTime) - 1000).toLocaleDateString('en-CA', { timeZone: META_DAY_TIMEZONE });
}

// Every Meta day starts at 07:00 or 08:00 UTC, so one UTC date holds the start
// of exactly one of them.
export function utcMidnight(d) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

// Calendar months, oldest-to-newest, covering from startDate's month through
// the current (partial, still in progress) one. Each entry's start/end are
// UTC-midnight boundaries suitable for since/until unix timestamps. Used to
// pull the full available history rather than a fixed lookback window.
export function monthRangeSince(startDate) {
  var months = [];
  var cursor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1));
  var now = new Date();
  var endCursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  while (cursor <= endCursor) {
    var start = new Date(cursor);
    var end = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
    var key = start.getUTCFullYear() + '-' + ('0' + (start.getUTCMonth() + 1)).slice(-2);
    months.push({ start: start, end: end, key: key });
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  return months;
}
