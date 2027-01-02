import { fetchJson, fetchText } from './http.js';
import { matchContent, findById, buildPlatformReport, settleSharedPosts } from './notion.js';
import { isoDate, dateKeyInTz } from './util.js';

// Zernio's analytics edge lists a TikTok account's posts, including ones
// published outside Zernio (source=external), each with its public
// platformPostUrl, caption, publish date and stats. That lets rows without a
// pasted "TikTok URL" be auto-matched on date+text like Instagram/Facebook.
// A manually-pasted URL still wins (human override), and is still fetched
// per-video if the listing doesn't contain it (history is capped ~12 months).
export function extractTikTokId(url) {
  var m = url.match(/\/video\/(\d+)/);
  return m ? m[1] : null;
}

// likes/comments/shares/saves all arrive in this same response Zernio
// already sends for views - no extra API call for any of them.
export async function fetchTikTokAnalytics(cfg, videoId) {
  var url = 'https://zernio.com/api/v1/analytics?postId=' + videoId + '&accountId=' + cfg.ZERNIO_TIKTOK_ACCOUNT_ID;
  var data = await fetchJson(url, { headers: { Authorization: 'Bearer ' + cfg.ZERNIO_API_KEY } });
  if (!data.analytics || typeof data.analytics.views !== 'number') return null;
  return statsFromAnalytics(data.analytics);
}

export function statsFromAnalytics(a) {
  return {
    views: a.views,
    likes: typeof a.likes === 'number' ? a.likes : null,
    comments: typeof a.comments === 'number' ? a.comments : null,
    shares: typeof a.shares === 'number' ? a.shares : null,
    saves: typeof a.saves === 'number' ? a.saves : null,
    watch: watchFromAnalytics(a)
  };
}

// Watch time and the retention curve, for accounts on Zernio's current TikTok
// connection. TikTok only reports them 24-48 hours after posting and while a
// video is still being watched (the last 7 days); Zernio then sends 0 or an
// empty curve, which means "not reported", so those come back as null and
// whatever was saved earlier stays.
function watchFromAnalytics(a) {
  var curve = {}, seconds = Object.keys(a.retentionCurve || {});
  seconds.forEach(function (s) { curve[s] = Math.round(a.retentionCurve[s] * 1000) / 1000; });
  return {
    avgWatchTimeS: a.igReelsAvgWatchTime > 0 ? Math.round(a.igReelsAvgWatchTime) / 1000 : null,
    durationS: a.videoDurationSeconds > 0 ? a.videoDurationSeconds : null,
    hookRate: shareAt(curve, 3),
    retention: seconds.length ? curve : null
  };
}

// The share of viewers still there at a second, as a percentage. The curve of
// a video over a minute skips seconds, so the value is read between points.
function shareAt(curve, second) {
  var points = Object.keys(curve).map(Number).sort(function (a, b) { return a - b; });
  var before = points.filter(function (s) { return s <= second; }).pop();
  var after = points.filter(function (s) { return s >= second; })[0];
  if (before === undefined || after === undefined) return null;
  var part = after === before ? 0 : (second - before) / (after - before);
  return Math.round((curve[before] + (curve[after] - curve[before]) * part) * 1000) / 10;
}

// Maps one Zernio analytics post to a matchContent() candidate; null when it
// isn't a published TikTok video with a resolvable id.
export function toCandidate(post) {
  if (!post || post.platform && post.platform !== 'tiktok') return null;
  var url = post.platformPostUrl || null;
  var id = url ? extractTikTokId(url) : null;
  if (!id && post.platformAnalytics && post.platformAnalytics.length) id = post.platformAnalytics[0].platformPostId || null;
  if (!id || !post.publishedAt || !post.analytics || typeof post.analytics.views !== 'number') return null;
  return { id: String(id), text: post.content || '', publishedAt: post.publishedAt, url: url, stats: statsFromAnalytics(post.analytics) };
}

// Walks GET /v1/analytics in <=365-day windows (Zernio's max range) back to
// `since`, paging through each window.
export async function fetchTikTokPosts(cfg, since) {
  var headers = { Authorization: 'Bearer ' + cfg.ZERNIO_API_KEY };
  var byId = {};
  var to = new Date();
  var floor = new Date(since.getTime() - 86400000);
  while (to > floor) {
    var from = new Date(Math.max(floor.getTime(), to.getTime() - 360 * 86400000));
    for (var page = 1; page <= 50; page++) {
      var url = 'https://zernio.com/api/v1/analytics?platform=tiktok&accountId=' + cfg.ZERNIO_TIKTOK_ACCOUNT_ID +
        '&fromDate=' + isoDate(from) + '&toDate=' + isoDate(to) + '&limit=100&page=' + page;
      var data = await fetchJson(url, { headers: headers });
      var posts = (data && data.posts) || [];
      posts.forEach(function (p) { var c = toCandidate(p); if (c) byId[c.id] = c; });
      if (posts.length < 100) break;
    }
    to = new Date(from.getTime() - 86400000);
  }
  return Object.keys(byId).map(function (k) { return byId[k]; });
}

// The whole account's views per calendar day, [start, end] inclusive, as
// { "YYYY-MM-DD": views }: TikTok's own daily figures, for every video and not
// only recent ones. A day takes TikTok 24-48 hours to settle, and days it has
// no figure for yet are left out. Zernio answers for at most 89 days.
//
// Only an account on Zernio's current TikTok connection has these. One
// connected earlier keeps its totals per video, but has to be reconnected in
// Zernio for this; until then the answer is null and the log says so.
var RECONNECT_REASONS = ['unsupported_metric', 'permission_missing', 'HTTP 412'];

export async function fetchTikTokDailyViews(cfg, start, end) {
  var res = await fetchText('https://zernio.com/api/v1/analytics/tiktok/account-insights?' + new URLSearchParams({
    accountId: cfg.ZERNIO_TIKTOK_ACCOUNT_ID, metrics: 'video_views', metricType: 'time_series',
    fromDate: isoDate(start), toDate: isoDate(end)
  }).toString(), { headers: { Authorization: 'Bearer ' + cfg.ZERNIO_API_KEY } });
  var data = res.status === 200 ? res.json() : null;
  var metric = data && data.metrics && data.metrics.video_views;
  if (!metric) {
    var missing = ((data && data.unavailableMetrics) || []).filter(function (m) { return m.metric === 'video_views'; })[0];
    var reason = missing ? missing.reason : 'HTTP ' + res.status;
    console.log('TikTok daily views: ' + (RECONNECT_REASONS.indexOf(reason) !== -1 ? 'reconnect the account in Zernio' : 'not available') + ' (' + reason + ')');
    return null;
  }
  var daily = {};
  (metric.values || []).forEach(function (v) { if (v.date && typeof v.value === 'number') daily[v.date.slice(0, 10)] = v.value; });
  console.log('TikTok daily views: ' + Object.keys(daily).length + ' days read from Zernio');
  return daily;
}

// Second chance for rows whose "Text" doesn't resemble the TikTok caption
// (captions get edited or left out when posting on TikTok): links a row to a
// post when both are the only option for that day - one tracked row in Notion
// with that date, and one listed post not already linked to another row. Any
// ambiguity means no link. Strictly same-day, unlike matchContent's +/-1 day,
// because there is no text left to confirm the match.
//
// Rows with something in "TikTok URL" are never touched (a pasted link is a
// human decision, even one we can't read an id from), and neither are photo
// posts, which aren't the video a row tracks.
export function matchOnlyPostOfDay(rows, matchedPageIds, candidates, claimedIds) {
  var rowsByDay = {}, postsByDay = {};
  rows.forEach(function (r) {
    if (!r.postDate) return;
    var day = dateKeyInTz(r.postDate);
    (rowsByDay[day] = rowsByDay[day] || []).push(r);
  });
  candidates.forEach(function (c) {
    if (claimedIds[c.id] || /\/photo\//.test(c.url || '')) return;
    var day = dateKeyInTz(c.publishedAt);
    (postsByDay[day] = postsByDay[day] || []).push(c);
  });

  var matches = [];
  Object.keys(postsByDay).forEach(function (day) {
    var dayRows = rowsByDay[day] || [];
    if (postsByDay[day].length !== 1 || dayRows.length !== 1) return;
    var row = dayRows[0];
    if (row.tiktokUrl || matchedPageIds[row.pageId]) return;
    matches.push({ row: row, candidate: postsByDay[day][0] });
  });
  return matches;
}

// durationByPageId: the same videos' lengths from YouTube, for posts whose
// length Zernio doesn't know.
export async function syncTikTok(cfg, rows, durationByPageId) {
  var since = new Date();
  rows.forEach(function (r) {
    if (!r.postDate) return;
    var d = new Date(r.postDate + 'T00:00:00Z');
    if (d < since) since = d;
  });
  var candidates = [];
  try { candidates = await fetchTikTokPosts(cfg, since); }
  catch (e) { console.log('TikTok listing failed, falling back to pasted URLs only: ' + e); }
  console.log('TikTok: ' + candidates.length + ' posts listed from Zernio');

  var results = [];
  var matchedPageIds = {};
  var claimedIds = {};
  rows.forEach(function (r) {
    var id = r.tiktokUrl ? extractTikTokId(r.tiktokUrl) : null;
    if (id) claimedIds[id] = true;
  });
  for (var row of rows) {
    var videoId = row.tiktokUrl ? extractTikTokId(row.tiktokUrl) : null;
    var listed = videoId ? findById(candidates, videoId) : null;
    if (videoId) {
      var stats = listed ? listed.stats : await fetchTikTokAnalytics(cfg, videoId);
      if (!stats) continue;
      results.push(matchResult(row, videoId, stats, { isNewMatch: false, method: 'manual-url', score: null, url: null }, durationByPageId));
      continue;
    }
    var m = matchContent(row.postDate, row.text, candidates);
    if (!m) continue;
    var c = findById(candidates, m.id);
    matchedPageIds[row.pageId] = true;
    claimedIds[c.id] = true;
    results.push(matchResult(row, c.id, c.stats, { isNewMatch: true, method: m.method, score: m.score, url: c.url }, durationByPageId));
  }
  var settled = settleSharedPosts(results, candidates, function (row) { return row.tiktokUrl ? extractTikTokId(row.tiktokUrl) : null; });
  results = settled.results;
  // Only after every row had its chance at a text match, so this can't take
  // a post that belongs to a row further down the list.
  matchOnlyPostOfDay(rows, matchedPageIds, candidates, claimedIds).forEach(function (m) {
    results.push(matchResult(m.row, m.candidate.id, m.candidate.stats, { isNewMatch: true, method: 'only post that day, caption differs from Text', score: null, url: m.candidate.url }, durationByPageId));
  });
  return buildPlatformReport(rows, results, settled.released);
}

function matchResult(row, postId, stats, match, durationByPageId) {
  var watch = stats.watch || {};
  var duration = watch.durationS || (durationByPageId && durationByPageId[row.pageId]);
  return Object.assign({ row: row, postId: postId, views: stats.views,
    likes: stats.likes, comments: stats.comments, shares: stats.shares, saves: stats.saves,
    hookRate: watch.hookRate, avgWatchTimeS: watch.avgWatchTimeS, retention: watch.retention,
    avgWatchPct: watch.avgWatchTimeS && duration ? Math.round(watch.avgWatchTimeS / duration * 1000) / 10 : null }, match);
}
