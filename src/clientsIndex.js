import fs from 'node:fs/promises';
import path from 'node:path';
import { isoDate } from './util.js';
import { isPrivateClient } from './private.js';
import { escapeHtml, displayName, rubikFontFaces, upfilmLogo, clientLogoHtml } from './brand.js';

var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
var PLATFORM_NAMES = { fb: 'Facebook', yt: 'YouTube', ig: 'Instagram', tt: 'TikTok' };
// YouTube's own numbers arrive a few days late, so only a longer silence
// means that a connection has dropped.
var STALE_AFTER_DAYS = 7;

function addDays(iso, days) {
  return new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

function dayAndMonth(iso) {
  return Number(iso.slice(8)) + ' ' + MONTHS[Number(iso.slice(5, 7)) - 1];
}

// What the clients index shows for one client, taken from the data its
// dashboard was just built from. Views are the platforms' own daily numbers,
// so a platform without them is not counted.
export function buildClientCard(name, data, today) {
  var yesterday = addDays(today, -1);
  var months = [];
  for (var i = 11; i >= 0; i--) {
    var d = new Date(Date.UTC(Number(yesterday.slice(0, 4)), Number(yesterday.slice(5, 7)) - 1 - i, 1));
    months.push({ month: d.toISOString().slice(0, 7), views: 0 });
  }
  var stale = [];
  Object.keys(PLATFORM_NAMES).forEach(function (key) {
    var days = data.daily[key] || {}, dates = Object.keys(days).sort();
    dates.forEach(function (date) {
      var month = months.find(function (m) { return m.month === date.slice(0, 7); });
      if (month) month.views += days[date];
    });
    var last = dates[dates.length - 1];
    if (last && last < addDays(today, -STALE_AFTER_DAYS)) stale.push({ name: PLATFORM_NAMES[key], last: last });
  });

  function views(row) { return (row[2] || 0) + (row[3] || 0) + (row[4] || 0) + (row[5] || 0); }
  return {
    name: displayName(name),
    synced: today,
    shorts: data.rows.length,
    followers: Object.keys(data.audience).reduce(function (sum, key) { return sum + (data.audience[key].followers || 0); }, 0),
    months: months,
    total: months.reduce(function (sum, m) { return sum + m.views; }, 0),
    thumbs: data.rows
      .filter(function (row) { return row[9] && row[6] >= months[0].month; })
      .sort(function (a, b) { return views(b) - views(a); })
      .slice(0, 3).map(function (row) { return row[9]; }),
    stale: stale.length ? {
      platforms: stale.map(function (s) { return s.name; }),
      since: stale.map(function (s) { return s.last; }).sort().pop()
    } : null
  };
}

function plural(n, one, many) { return n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many); }

function monthLabel(month) { return MONTHS[Number(month.slice(5)) - 1]; }

export function renderClientCard(slug, card, logoHtml) {
  var html = '<a class="card" href="/clients/' + escapeHtml(slug) + '/">\n<span class="who"><span class="brand">' + logoHtml + '</span>';
  if (!card) return html + '</span>\n<span class="empty">Open the dashboard to see its numbers.</span>\n</a>';

  html += '<span class="dim">' + plural(card.shorts, 'short', 'shorts') +
    (card.followers ? ', ' + plural(card.followers, 'follower', 'followers') : '') + '</span>';
  if (card.stale) {
    html += '<span class="warn"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M9 2.2L16.4 15.3H1.6zM9 7.2v3.6M9 13v.1"/></svg>No ' +
      card.stale.platforms.join(' or ') + ' data since ' + dayAndMonth(card.stale.since) + '</span>';
  }
  html += '</span>\n';
  if (!card.total) return html + '<span class="empty">Numbers appear here once its channels are connected.</span>\n</a>';

  var best = card.months.reduce(function (a, b) { return b.views > a.views ? b : a; });
  var bars = card.months.map(function (m) {
    return '<i' + (m === best ? ' class="best"' : '') + ' style="height:' + Math.max(2, Math.round(m.views / best.views * 100)) + '%"></i>';
  }).join('');
  return html +
    '<span class="total"><b>' + card.total.toLocaleString('en-US') + '</b><span class="dim">views in 12 months</span></span>\n' +
    '<span class="months" role="img" aria-label="Views by month. Highest in ' + monthLabel(best.month) + ' with ' + best.views.toLocaleString('en-US') + '."><span class="bars">' + bars + '</span>' +
    '<span class="ends dim"><span>' + monthLabel(card.months[0].month) + '</span><span>' + monthLabel(card.months[11].month) + '</span></span></span>\n' +
    '<span class="thumbs" aria-hidden="true">' + card.thumbs.map(function (thumb) {
      return '<img src="/clients/' + escapeHtml(slug + '/' + thumb) + '" alt="" loading="lazy">';
    }).join('') + '</span>\n</a>';
}

// Static page at /clients/ - rebuilt from whichever client folders are
// present under clientsDir at publish time (see scripts/build-clients-index.js).
// Each one's numbers come from the card.json its dashboard build left there.
export async function buildClientsIndex(clientsDir) {
  var entries = await fs.readdir(clientsDir, { withFileTypes: true }).catch(function () { return []; });
  var slugs = entries.filter(function (e) { return e.isDirectory() && !isPrivateClient(e.name); }).map(function (e) { return e.name; }).sort();

  var clients = [];
  for (var slug of slugs) {
    var card = null;
    try { card = JSON.parse(await fs.readFile(path.join(clientsDir, slug, 'card.json'), 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') console.log('Client card unreadable for ' + slug + ': ' + e);
    }
    clients.push({ slug: slug, card: card, logo: await clientLogoHtml(slug, card ? card.name : slug.toUpperCase()) });
  }
  var total = clients.reduce(function (sum, c) { return sum + ((c.card && c.card.total) || 0); }, 0);
  var synced = clients.map(function (c) { return c.card ? c.card.synced : ''; }).sort().pop() || isoDate(new Date());
  var html = await fs.readFile(new URL('../templates/ClientsIndex.html', import.meta.url), 'utf8');
  var parts = {
    '/*__FONT_FACES__*/': await rubikFontFaces(),
    '__UPFILM_LOGO__': await upfilmLogo(),
    '__SUMMARY__': total ? total.toLocaleString('en-US') + ' views in the last 12 months' : 'Social media numbers, refreshed every day',
    '__LAST_SYNCED__': new Date(synced + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
    '<!--__CLIENT_CARDS__-->': clients.map(function (c) { return renderClientCard(c.slug, c.card, c.logo); }).join('\n')
  };
  Object.keys(parts).forEach(function (token) { html = html.split(token).join(parts[token]); });

  await fs.mkdir(clientsDir, { recursive: true });
  await fs.writeFile(path.join(clientsDir, 'index.html'), html, 'utf8');
  console.log('Clients index written to ' + path.join(clientsDir, 'index.html') + ' (' + slugs.length + ' client(s): ' + slugs.join(', ') + ')');
}
