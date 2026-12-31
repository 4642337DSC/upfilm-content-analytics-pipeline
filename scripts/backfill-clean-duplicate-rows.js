import { getConfig } from '../src/config.js';
import { queryNotionDatabase, archiveNotionPage, writeManyWithRetry, readDatedRow, isBetterDatedRow } from '../src/notion.js';

// Moves to Notion's trash the extra rows left in Monthly Views, Daily Views
// and Follower Snapshots from when a rate-limited lookup was taken for "no
// row yet" (see queryNotionDatabase in src/notion.js). The row the sync and
// the dashboard already use for a date (isBetterDatedRow) stays.
//
// Monthly Views also loses its rows with 0 views: those are months Meta has
// no history for, which the sync no longer writes (see shouldWriteMonth).
//
// --preview lists the rows and changes nothing.
var preview = process.argv.indexOf('--preview') !== -1;
var cfg = getConfig();
if (!cfg.NOTION_TOKEN) throw new Error('Set NOTION_TOKEN first.');

async function clean(label, databaseId, dateProperty, valueProperty, dropZeros) {
  if (!databaseId) { console.log(label + ': database not configured - skipping.'); return; }
  var kept = {}, extra = [], zeros = [], total = 0, cursor = null;
  do {
    var payload = { page_size: 100 };
    if (cursor) payload.start_cursor = cursor;
    var data = await queryNotionDatabase(cfg, databaseId, payload);
    if (data.object === 'error') throw new Error(label + ' query failed: ' + data.message);
    (data.results || []).forEach(function (page) {
      var row = readDatedRow(page, dateProperty, valueProperty);
      var platform = page.properties['Platform'] && page.properties['Platform'].select;
      if (!row.date || !platform) return;
      total++;
      row.key = platform.name + ' ' + row.date;
      var other = kept[row.key];
      if (!other) { kept[row.key] = row; return; }
      var better = isBetterDatedRow(row, other);
      extra.push(better ? other : row);
      if (better) kept[row.key] = row;
    });
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);

  if (dropZeros) zeros = Object.keys(kept).map(function (k) { return kept[k]; }).filter(function (r) { return r.value === 0; });
  var wrong = extra.filter(function (r) { return r.value !== kept[r.key].value; });
  console.log(label + ': ' + total + ' rows, ' + extra.length + ' duplicates (' + wrong.length + ' with a different number than the row that stays), ' + zeros.length + ' months of 0.');
  extra.concat(zeros).sort(function (a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : 0; }).forEach(function (r) {
    var keeper = kept[r.key];
    // No numbers: Actions logs can be public.
    console.log('  ' + r.id + ' | ' + r.key + ' | synced ' + r.syncedAt + ' | ' +
      (keeper === r ? 'no data (0)' : (r.value === keeper.value ? 'same number as ' : 'different number than ') + keeper.id));
  });
  if (preview) return;
  await writeManyWithRetry(extra.concat(zeros), function (r) { return archiveNotionPage(cfg, r.id); }, function (r) { return r.key; });
  console.log(label + ': moved ' + (extra.length + zeros.length) + ' rows to the trash.');
}

await clean('Monthly Views', cfg.MONTHLY_VIEWS_DATABASE_ID, 'Month', 'Views', true);
await clean('Daily Views', cfg.DAILY_VIEWS_DATABASE_ID, 'Date', 'Views', false);
await clean('Follower Snapshots', cfg.FOLLOWER_SNAPSHOTS_DATABASE_ID, 'Date', 'Followers', false);
if (preview) console.log('Preview only. Nothing was changed.');
