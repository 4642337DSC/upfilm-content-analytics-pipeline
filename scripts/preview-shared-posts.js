import { getConfig, requireConfig } from '../src/config.js';
import { fetchNotionRows, buildUpdatePayloads } from '../src/notion.js';
import { syncYouTube } from '../src/youtube.js';
import { syncFacebook } from '../src/facebook.js';
import { syncInstagram } from '../src/instagram.js';
import { syncTikTok } from '../src/tiktok.js';

// Read-only: runs the same matching as the daily sync and prints which rows
// would give up a post that belongs to another row (see settleSharedPosts in
// src/notion.js), with the exact values that would be emptied. Writes nothing.
var cfg = getConfig();
requireConfig(cfg);
cfg.YOUTUBE_REFRESH_TOKEN = null; // skips the slow per-video retention calls, which matching doesn't use

var rows = await fetchNotionRows(cfg);
var none = { results: [], released: [] };
var reports = {};
for (var [name, sync, enabled] of [
  ['YouTube', syncYouTube, true],
  ['Facebook', syncFacebook, cfg.FB_PAGE_ID && cfg.FB_PAGE_ACCESS_TOKEN],
  ['Instagram', syncInstagram, cfg.FB_PAGE_ID && cfg.FB_PAGE_ACCESS_TOKEN],
  ['TikTok', syncTikTok, cfg.ZERNIO_API_KEY && cfg.ZERNIO_TIKTOK_ACCOUNT_ID]
]) {
  console.log('== ' + name);
  reports[name] = enabled ? await sync(cfg, rows) : none;
}

console.log('== Rows that would be emptied');
function onlyReleased(report) { return { results: [], released: report.released }; }
var payloads = buildUpdatePayloads(cfg, rows, onlyReleased(reports.YouTube), onlyReleased(reports.Facebook), onlyReleased(reports.Instagram), onlyReleased(reports.TikTok));
rows.forEach(function (row) {
  if (!payloads[row.pageId]) return;
  console.log([row.pageId, row.cod || '-', row.tip || '-', row.postDate, row.name, Object.keys(payloads[row.pageId]).join(', ')].join(' | '));
});
console.log(Object.keys(payloads).length + ' row(s). Nothing was written.');
