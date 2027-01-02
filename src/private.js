import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createCipheriv } from 'node:crypto';

// Clients whose page only opens with its private link, which carries the key
// after the # (browsers never send that part to a server). This repo, its run
// logs, its build artifacts and the published output repo are all public, so
// for these the built page only ever leaves the runner encrypted, the log says
// nothing about the content, and the clients index leaves them out. The list
// lives here, not in the workflow, so a missing variable can't make one public.
export var PRIVATE_CLIENTS = ['p1'];

export function isPrivateClient(slug) {
  return PRIVATE_CLIENTS.indexOf(slug) !== -1;
}

// AES-256-GCM. The key is 32 random bytes in base64url. The tag is appended to
// the ciphertext because that is the layout the browser's WebCrypto expects.
export function encryptText(text, key) {
  var raw = Buffer.from(key || '', 'base64url');
  if (raw.length !== 32) throw new Error('No valid page key');
  var iv = randomBytes(12);
  var cipher = createCipheriv('aes-256-gcm', raw, iv);
  var data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString('base64'), data: data.toString('base64') };
}

// One self-contained document: thumbnails become data URIs (as separate files
// they would be public), and links to pages a private client doesn't have go.
export async function selfContained(html, buildDir) {
  var names = Array.from(new Set(html.match(/thumbs\/[^"\\]+?\.jpg/g) || []));
  for (var name of names) {
    var image = await fs.readFile(path.join(buildDir, name));
    html = html.split(name).join('data:image/jpeg;base64,' + image.toString('base64'));
  }
  return html.replace(/^.*class="reports-link".*\r?\n/gm, '');
}

// Reads the plain dashboard from buildDir (a temporary folder outside dist/)
// and writes nothing but the locked page to outDir.
export async function writePrivatePage(buildDir, outDir, key) {
  var html = await selfContained(await fs.readFile(path.join(buildDir, 'index.html'), 'utf8'), buildDir);
  var locked = encryptText(html, key);
  var template = await fs.readFile(new URL('../templates/PrivatePage.html', import.meta.url), 'utf8');
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'index.html'), template.replace('/*__LOCKED__*/null', JSON.stringify(locked)), 'utf8');
}

var HARMLESS = [
  /^Fetching (YouTube|Facebook|Instagram) daily views/,
  /^Writing \d+ (YouTube|Facebook|Instagram) day\(s\)/,
  /^Daily Views backfill complete/,
  /^TikTok account (not )?found/,
  /^TikTok: \d+ posts listed from Zernio/,
  /^TikTok daily views: (\d+ days read from Zernio|(reconnect the account in Zernio|not available) \([\w ]{1,30}\))/,
  /^\nWould newly link \d+ row\(s\)/,
  /^YouTube OAuth not configured/,
  /^FB_PAGE_ID\/FB_PAGE_ACCESS_TOKEN not configured/
];

// What may be printed of a log line in a public run: which step failed and,
// where known, a generic reason - never titles, links, ids or API replies.
export function publicLogLine(value) {
  var line = value instanceof Error ? value.message : String(value);
  for (var pattern of HARMLESS) {
    var harmless = pattern.exec(line);
    if (harmless) return harmless[0];
  }
  var failed = /^(?:Error: )?([A-Z][A-Za-z ()-]{0,60}? failed)\b/.exec(line);
  var reason = /Could not find database/.test(line) ? 'a Notion database is not shared with the connection'
    : /No valid page key/.test(line) ? 'no valid page key'
    : /is not a property that exists/.test(line) ? 'a Notion column is missing'
    : (/"code":(\d+)/.exec(line) || [])[1];
  if (!failed && !reason) return null;
  return (failed ? failed[1] : 'Stopped') + (reason ? ' (' + (/^\d+$/.test(reason) ? 'error ' + reason : reason) + ')' : '');
}

// Call first thing in any script that can run for a private client.
export function quietLogIfPrivate(cfg) {
  if (!isPrivateClient(cfg.CLIENT_SLUG)) return;
  var print = console.log.bind(console);
  function quiet(value) {
    var line = publicLogLine(value);
    if (line) print(line);
  }
  console.log = console.error = console.warn = console.info = quiet;
  // Node would print the whole error itself, API replies included.
  process.on('uncaughtException', function (e) {
    print(publicLogLine(e) || 'Stopped');
    process.exit(1);
  });
  print('Private client: this log is public, so it only names steps that failed.');
}
