import { getConfig, requireConfig } from '../src/config.js';
import { fetchNotionRows } from '../src/notion.js';
import { extractYouTubeId, fetchAllYouTubeVideos, fetchYouTubeViewCounts } from '../src/youtube.js';
import { extractFacebookVideoId, fetchAllFacebookVideos } from '../src/facebook.js';
import { fetchAllInstagramMedia } from '../src/instagram.js';
import { extractTikTokId, fetchTikTokPosts } from '../src/tiktok.js';

// Read-only: lists the videos published on each channel since the start of
// last year that no posted Notion row links to. The sync only goes from Notion
// to the platforms, so a video nobody marked "Postat?" is otherwise missing
// without any warning. Prints no view counts, because this repo's run logs
// are public.
var cfg = getConfig();
requireConfig(cfg);
cfg.NOTION_FILTER_TIP = false; // some clients' sync reads Shorts only; this check needs every posted row

var from = (new Date().getUTCFullYear() - 1) + '-01-01';
var rows = await fetchNotionRows(cfg);

function instagramCode(url) {
  var m = (url || '').match(/\/(?:reel|reels|p|tv)\/([^/?]+)/);
  return m ? m[1] : null;
}

async function youTube() {
  var videos = (await fetchAllYouTubeVideos(cfg)).filter(function (v) { return v.publishedAt >= from; });
  var stats = await fetchYouTubeViewCounts(cfg, videos.map(function (v) { return v.id; }));
  return videos.map(function (v) { return { id: v.id, date: v.publishedAt, seconds: stats[v.id] && stats[v.id].duration, text: v.title }; });
}
async function facebook() {
  return (await fetchAllFacebookVideos(cfg)).map(function (v) { return { id: v.id, date: v.publishedAt, seconds: v.length, text: v.text }; });
}
async function instagram() {
  return (await fetchAllInstagramMedia(cfg)).map(function (m) { return { id: instagramCode(m.permalink), date: m.publishedAt, text: m.text }; });
}
async function tikTok() {
  return (await fetchTikTokPosts(cfg, new Date(from))).map(function (p) { return { id: p.id, date: p.publishedAt, text: p.text }; });
}

var meta = cfg.FB_PAGE_ID && cfg.FB_PAGE_ACCESS_TOKEN;
var checks = [
  ['YouTube', youTube, true, function (row) { return row.youtubeUrl ? extractYouTubeId(row.youtubeUrl) : null; }],
  ['Facebook', facebook, meta, function (row) { return extractFacebookVideoId(row.facebookUrl); }],
  ['Instagram', instagram, meta, function (row) { return instagramCode(row.instagramUrl); }],
  ['TikTok', tikTok, cfg.ZERNIO_API_KEY && cfg.ZERNIO_TIKTOK_ACCOUNT_ID, function (row) { return row.tiktokUrl ? extractTikTokId(row.tiktokUrl) : null; }]
];
var reports = await Promise.all(checks.map(async function (check) {
  if (!check[2]) return ['== ' + check[0] + ': not connected'];
  try {
    var linked = {};
    rows.forEach(function (row) { var id = check[3](row); if (id) linked[id] = true; });
    var posts = (await check[1]()).filter(function (p) { return p.date && p.date >= from; });
    var missing = posts.filter(function (p) { return !linked[p.id]; });
    return ['== ' + check[0] + ': ' + posts.length + ' video(s) since ' + from + ', ' + missing.length + ' not linked in Notion'].concat(missing.map(function (p) {
      return [p.date.slice(0, 10), p.id, p.seconds ? Math.round(p.seconds) + 's' : '-', (p.text || '').replace(/\s+/g, ' ').slice(0, 90)].join(' | ');
    }));
  } catch (e) { return ['== ' + check[0] + ': check failed: ' + e.message]; }
}));
reports.forEach(function (lines) { console.log(lines.join('\n')); });
console.log('Nothing was written.');
