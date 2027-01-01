import { getConfig } from '../src/config.js';
import { fetchNotionRows } from '../src/notion.js';
import { fetchTikTokPosts, extractTikTokId, syncTikTok } from '../src/tiktok.js';
import { dateKeyInTz } from '../src/util.js';
import { fetchJson } from '../src/http.js';
import { quietLogIfPrivate } from '../src/private.js';

// Read-only: prints which TikTok posts the next sync would newly link to
// Notion rows, and which recent posts it can't place. Writes nothing.
var cfg = getConfig();
quietLogIfPrivate(cfg);
if (!cfg.ZERNIO_API_KEY || !cfg.ZERNIO_TIKTOK_ACCOUNT_ID) {
  throw new Error('This client has no TikTok account configured (ZERNIO_API_KEY / ZERNIO_TIKTOK_ACCOUNT_ID).');
}

// An empty listing looks the same whether the key is wrong or the account has
// no posts yet, so say which it is.
var accounts = await fetchJson('https://zernio.com/api/v1/accounts', { headers: { Authorization: 'Bearer ' + cfg.ZERNIO_API_KEY } });
var known = ((accounts && accounts.accounts) || []).some(function (a) { return a._id === cfg.ZERNIO_TIKTOK_ACCOUNT_ID; });
console.log('TikTok account ' + (known ? 'found' : 'not found') + ' with this Zernio key');

if (cfg.FB_PAGE_ACCESS_TOKEN) {
  var key = encodeURIComponent(cfg.FB_PAGE_ACCESS_TOKEN);
  var info = ((await fetchJson('https://graph.facebook.com/debug_token?input_token=' + key + '&access_token=' + key)) || {}).data || {};
  console.log('Facebook key: ' + (!info.is_valid ? 'not valid' : info.expires_at ? 'expires ' + new Date(info.expires_at * 1000).toISOString().slice(0, 10) : info.expires_at === 0 ? 'never expires' : 'expiry unknown') + ', type ' + info.type);
}

var rows = await fetchNotionRows(cfg);
var report = await syncTikTok(cfg, rows);
var linkedIds = {};
rows.forEach(function (r) {
  var id = r.tiktokUrl ? extractTikTokId(r.tiktokUrl) : null;
  if (id) linkedIds[id] = true;
});

var fresh = report.results.filter(function (r) { return r.isNewMatch; });
console.log('\nWould newly link ' + fresh.length + ' row(s):');
fresh.forEach(function (r) {
  var id = r.url ? extractTikTokId(r.url) : null;
  if (id) linkedIds[id] = true;
  console.log('- ' + r.row.postDate + ' "' + r.row.name + '" -> ' + r.url + ' | ' + r.views + ' views | ' + r.method);
});

var posts = await fetchTikTokPosts(cfg, new Date(Date.now() - 365 * 86400000));
var orphans = posts.filter(function (p) { return !linkedIds[p.id]; })
  .sort(function (a, b) { return a.publishedAt < b.publishedAt ? 1 : -1; });
console.log('\n' + orphans.length + ' listed post(s) from the past year would stay unlinked:');
orphans.forEach(function (p) {
  console.log('- ' + dateKeyInTz(p.publishedAt) + ' ' + p.url + ' | ' + p.stats.views + ' views | ' + JSON.stringify(p.text.slice(0, 120)));
});

// The post behind each new link, so its caption can be compared by eye.
console.log('\nCaptions of the newly linked posts:');
fresh.forEach(function (r) {
  var post = posts.find(function (p) { return p.url === r.url; });
  if (post) console.log('- ' + dateKeyInTz(post.publishedAt) + ' ' + JSON.stringify(post.text.slice(0, 200)) + ' vs Notion Text ' + JSON.stringify(r.row.text.slice(0, 200)));
});
