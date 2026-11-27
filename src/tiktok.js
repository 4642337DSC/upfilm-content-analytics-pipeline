import { fetchJson } from './http.js';
import { matchContent, findById, buildPlatformReport } from './notion.js';
import { isoDate } from './util.js';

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
// already sends for views - no extra API call for any of them. Duration
// and watch-time were checked too (see analytics.videoDurationSeconds) but
// come back null for externally-synced posts - not available in practice.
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
    saves: typeof a.saves === 'number' ? a.saves : null
  };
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

export async function syncTikTok(cfg, rows) {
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
  for (var row of rows) {
    var videoId = row.tiktokUrl ? extractTikTokId(row.tiktokUrl) : null;
    var listed = videoId ? findById(candidates, videoId) : null;
    if (videoId) {
      var stats = listed ? listed.stats : await fetchTikTokAnalytics(cfg, videoId);
      if (!stats) continue;
      results.push({ row: row, views: stats.views, isNewMatch: false, method: 'manual-url', score: null, url: null,
        likes: stats.likes, comments: stats.comments, shares: stats.shares, saves: stats.saves });
      continue;
    }
    var m = matchContent(row.postDate, row.text, candidates);
    if (!m) continue;
    var c = findById(candidates, m.id);
    results.push({ row: row, views: c.stats.views, isNewMatch: true, method: m.method, score: m.score, url: c.url,
      likes: c.stats.likes, comments: c.stats.comments, shares: c.stats.shares, saves: c.stats.saves });
  }
  return buildPlatformReport(rows, results);
}
