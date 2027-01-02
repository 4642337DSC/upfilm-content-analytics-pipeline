import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { displayName, clientLogoHtml } from './brand.js';
import { buildClientCard, renderClientCard, buildClientsIndex } from './clientsIndex.js';

function short(cod, date, views) {
  return ['Title ' + cod, cod, views, null, null, null, date, null, '', 'thumbs/' + cod + '.jpg', null, null, null, null];
}

test('displayName calms down names typed in capitals, but not short ones', () => {
  assert.equal(displayName('MIRADEX'), 'Miradex');
  assert.equal(displayName('MTIS'), 'MTIS');
  assert.equal(displayName('Darcom Energy'), 'Darcom Energy');
});

test('clientLogoHtml falls back to the name for a client without a logo', async () => {
  assert.match(await clientLogoHtml('miradex', 'MIRADEX'), /<img[^>]+alt="Miradex"/);
  var html = await clientLogoHtml('new-client', 'A & B');
  assert.match(html, /A &amp; B/);
  assert.doesNotMatch(html, /<img/);
});

test('buildClientCard shows the last twelve months, which on 1 January are those of the year just over', () => {
  var card = buildClientCard('MIRADEX', {
    rows: [short('A', '2026-05-01', 5), short('B', '2026-06-01', 50), short('OLD', '2025-06-01', 900)],
    audience: { yt: { followers: 10 }, fb: { followers: 5 } },
    daily: { yt: { '2025-12-31': 7, '2026-01-01': 1, '2026-12-30': 2 }, fb: { '2026-12-31': 4 }, ig: {}, tt: { '2026-12-31': 20 } }
  }, '2027-01-01');

  assert.equal(card.months.length, 12);
  assert.equal(card.months[0].month, '2026-01');
  assert.equal(card.months[11].month, '2026-12');
  assert.equal(card.total, 27);
  assert.equal(card.followers, 15);
  assert.deepEqual(card.thumbs, ['thumbs/B.jpg', 'thumbs/A.jpg']);
  assert.equal(card.stale, null, 'a day or two of reporting delay is normal');
});

test('buildClientCard points out platforms that stopped sending data', () => {
  var card = buildClientCard('X', { rows: [], audience: {}, daily: { yt: { '2026-12-30': 1 }, fb: { '2026-10-31': 1 }, ig: { '2026-10-31': 1 } } }, '2027-01-01');
  assert.deepEqual(card.stale, { platforms: ['Facebook', 'Instagram'], since: '2026-10-31' });
  assert.match(renderClientCard('x', card, 'X'), /No Facebook or Instagram data since 31 Oct/);
});

test('buildClientsIndex lists clients alphabetically, and ones without a card yet too', async () => {
  var dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clients-'));
  try {
    for (var slug of ['zebra', 'miradex', 'p1', 'older-build']) await fs.mkdir(path.join(dir, slug));
    var data = { rows: [short('A', '2026-12-01', 5)], audience: {}, daily: { yt: { '2026-12-30': 1200 }, fb: {}, ig: {} } };
    await fs.writeFile(path.join(dir, 'zebra', 'card.json'), JSON.stringify(buildClientCard('ZEBRA', data, '2027-01-01')));
    await fs.writeFile(path.join(dir, 'miradex', 'card.json'), JSON.stringify(buildClientCard('MIRADEX', data, '2027-01-01')));
    await buildClientsIndex(dir);
    var html = await fs.readFile(path.join(dir, 'index.html'), 'utf8');

    assert.deepEqual(Array.from(html.matchAll(/href="\/clients\/([^"/]+)\/"/g), (m) => m[1]), ['miradex', 'older-build', 'zebra']);
    assert.match(html, /\/clients\/miradex\/thumbs\/A\.jpg/);
    assert.match(html, /2,400 views/);
    assert.match(html, /1 January 2027/);
    assert.equal(html.match(/__[A-Z_]+__/g), null);
  } finally { await fs.rm(dir, { recursive: true }); }
});
