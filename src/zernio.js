import { fetchJson } from './http.js';
import { isoDate } from './util.js';
import { matchContent, findById, buildPlatformReport, settleSharedPosts } from './notion.js';

// Instagram and Facebook through Zernio, for a client with a Zernio account of
// its own (ZERNIO_OWN_KEY) and no Meta token. Only then can the accounts be
// looked up by platform: the shared key sees several clients' accounts.
var PLATFORMS = {
  instagram: { label: 'Instagram', urlField: 'instagramUrl' },
  facebook: { label: 'Facebook', urlField: 'facebookUrl' }
};

export async function fetchZernioAccounts(cfg) {
  var data = await fetchJson('https://zernio.com/api/v1/accounts', { headers: { Authorization: 'Bearer ' + cfg.ZERNIO_API_KEY } });
  if (!data || !Array.isArray(data.accounts)) throw new Error('Zernio accounts fetch failed');
  return data.accounts;
}

// { instagram: account, facebook: account } - a platform that isn't connected,
// or is connected twice, is left out.
export async function metaAccountsOf(cfg) {
  if (!cfg.ZERNIO_OWN_KEY || !cfg.ZERNIO_API_KEY || cfg.FB_PAGE_ACCESS_TOKEN) return {};
  var accounts = await fetchZernioAccounts(cfg);
  var found = {};
  Object.keys(PLATFORMS).forEach(function (platform) {
    var own = accounts.filter(function (a) { return a.platform === platform && a.isActive !== false && a.enabled !== false; });
    if (own.length === 1) found[platform] = own[0];
  });
  return found;
}

// Walks GET /v1/analytics in <=365-day windows (Zernio's max range) back to
// `since`, paging through each window.
export async function listZernioPosts(cfg, platform, accountId, since) {
  var headers = { Authorization: 'Bearer ' + cfg.ZERNIO_API_KEY };
  var all = [];
  var to = new Date();
  var floor = new Date(since.getTime() - 86400000);
  while (to > floor) {
    var from = new Date(Math.max(floor.getTime(), to.getTime() - 360 * 86400000));
    for (var page = 1; page <= 50; page++) {
      var url = 'https://zernio.com/api/v1/analytics?platform=' + platform + '&accountId=' + accountId +
        '&fromDate=' + isoDate(from) + '&toDate=' + isoDate(to) + '&limit=100&page=' + page;
      var data = await fetchJson(url, { headers: headers });
      var posts = (data && data.posts) || [];
      all = all.concat(posts);
      if (posts.length < 100) break;
    }
    to = new Date(from.getTime() - 86400000);
  }
  return all;
}

// Maps one Zernio post to a matchContent() candidate; null when it isn't a
// published video with a view count.
export function toMetaCandidate(post) {
  if (!post || !post.publishedAt || !post.analytics || typeof post.analytics.views !== 'number') return null;
  if (post.mediaType && post.mediaType !== 'video') return null;
  if (post.mediaProductType === 'STORY' || post.mediaProductType === 'AD') return null;
  var id = (post.platformAnalytics && post.platformAnalytics.length && post.platformAnalytics[0].platformPostId) || post._id || post.platformPostUrl;
  if (!id) return null;
  return { id: String(id), text: post.content || '', publishedAt: post.publishedAt, url: post.platformPostUrl || null, analytics: post.analytics };
}

function numOrNull(v) { return typeof v === 'number' ? v : null; }
// Zernio sends 0 where the platform reported nothing for these two.
function positiveOrNull(v) { return typeof v === 'number' && v > 0 ? v : null; }

export async function syncMetaFromZernio(cfg, rows, platform, accountId, durationByPageId) {
  var field = PLATFORMS[platform].urlField, label = PLATFORMS[platform].label;
  var since = new Date();
  rows.forEach(function (r) {
    if (!r.postDate) return;
    var d = new Date(r.postDate + 'T00:00:00Z');
    if (d < since) since = d;
  });
  var byId = {};
  (await listZernioPosts(cfg, platform, accountId, since)).forEach(function (p) { var c = toMetaCandidate(p); if (c) byId[c.id] = c; });
  var candidates = Object.keys(byId).map(function (id) { return byId[id]; });
  console.log(label + ': ' + candidates.length + ' posts listed from Zernio');

  function savedIdOf(row) {
    var saved = row[field] && candidates.find(function (c) { return c.url === row[field]; });
    return saved ? saved.id : null;
  }
  var results = [];
  rows.forEach(function (row) {
    var savedId = savedIdOf(row);
    var m = savedId ? { id: savedId, method: 'manual-url', score: null } : matchContent(row.postDate, row.text, candidates);
    if (!m) return;
    var c = findById(candidates, m.id), a = c.analytics;
    var skip = platform === 'instagram' ? positiveOrNull(a.reelsSkipRate) : null;
    var watchMs = positiveOrNull(a.igReelsAvgWatchTime);
    var watchS = watchMs === null ? null : Math.round(watchMs) / 1000;
    var duration = durationByPageId && durationByPageId[row.pageId];
    results.push({
      row: row, postId: c.id, views: a.views, isNewMatch: !savedId, method: m.method, score: m.score, url: c.url,
      likes: numOrNull(a.likes), comments: numOrNull(a.comments), saves: numOrNull(a.saves), shares: numOrNull(a.shares),
      hookRate: skip === null ? null : Math.round((100 - skip) * 10) / 10,
      avgWatchTimeS: watchS,
      avgWatchPct: watchS !== null && duration ? Math.round((watchS / duration) * 1000) / 10 : null
    });
  });
  var settled = settleSharedPosts(results, candidates, savedIdOf);
  return buildPlatformReport(rows, settled.results, settled.released);
}
