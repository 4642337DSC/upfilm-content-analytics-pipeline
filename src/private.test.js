import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { encryptText, publicLogLine, writePrivatePage } from './private.js';
import { buildClientsIndex } from './clientsIndex.js';

var KEY = Buffer.alloc(32, 7).toString('base64url');

// The same steps the locked page runs in the browser.
async function unlock(locked, key) {
  var material = await webcrypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), 'AES-GCM', false, ['decrypt']);
  var text = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(locked.iv, 'base64') }, material, Buffer.from(locked.data, 'base64'));
  return new TextDecoder().decode(text);
}

async function tempDir() { return fs.mkdtemp(path.join(os.tmpdir(), 'private-test-')); }

test('an encrypted text opens with its key and with no other', async () => {
  var locked = encryptText('pagină', KEY);
  assert.equal(await unlock(locked, KEY), 'pagină');
  await assert.rejects(unlock(locked, Buffer.alloc(32, 8).toString('base64url')));
});

test('a private page is never written without a proper key', async () => {
  var build = await tempDir(), out = path.join(await tempDir(), 'p1');
  await fs.writeFile(path.join(build, 'index.html'), 'secret title');
  await assert.rejects(writePrivatePage(build, out, null), /No valid page key/);
  await assert.rejects(writePrivatePage(build, out, 'too-short'), /No valid page key/);
  await assert.rejects(fs.access(out));
});

test('the published folder holds only the locked page, thumbnails included', async () => {
  var build = await tempDir(), out = path.join(await tempDir(), 'p1');
  await fs.mkdir(path.join(build, 'thumbs'));
  await fs.writeFile(path.join(build, 'thumbs', 'A-1.jpg'), 'jpeg');
  await fs.writeFile(path.join(build, 'index.html'),
    '<h1>secret title</h1>\n<a class="reports-link" href="reports/">Monthly reports</a>\n<script>var RAW = [["x","thumbs/A-1.jpg"]];</script>');
  await writePrivatePage(build, out, KEY);

  assert.deepEqual(await fs.readdir(out), ['index.html']);
  var page = await fs.readFile(path.join(out, 'index.html'), 'utf8');
  assert.equal(page.includes('secret title'), false);
  var opened = await unlock(JSON.parse(/var locked = (\{.*\});/.exec(page)[1]), KEY);
  assert.match(opened, /secret title/);
  assert.match(opened, /data:image\/jpeg;base64,anBlZw==/);
  assert.equal(opened.includes('reports/'), false);
});

test('the public log names the failed step, not the content', () => {
  assert.equal(publicLogLine('YouTube sync failed: Error: Could not resolve channel "@someone"'), 'YouTube sync failed');
  assert.equal(publicLogLine(new Error('Notion query failed: Could not find database with ID: 123')),
    'Notion query failed (a Notion database is not shared with the connection)');
  assert.equal(publicLogLine('Instagram sync failed: Error: {"message":"x","code":190}'), 'Instagram sync failed (error 190)');
  assert.equal(publicLogLine('"Some title" and "Other" share post 1'), null);
  assert.equal(publicLogLine('\nWould newly link 1 row(s):'), '\nWould newly link 1 row(s)');
  assert.equal(publicLogLine('- 2027-01-01 "Some title" -> https://x | 5 views'), null);
  assert.equal(publicLogLine('Thumbnails: no match for 1 row(s): A-1'), null);
});

test('the clients index leaves private clients out', async () => {
  var dir = await tempDir();
  await fs.mkdir(path.join(dir, 'miradex'));
  await fs.mkdir(path.join(dir, 'p1'));
  await buildClientsIndex(dir);
  var html = await fs.readFile(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /clients\/miradex/);
  assert.equal(/clients\/p1/.test(html), false);
});
