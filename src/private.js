import fs from 'node:fs/promises';
import path from 'node:path';
import { pbkdf2Sync, randomBytes, createCipheriv } from 'node:crypto';

// Clients whose page needs a password. This repo, its run logs, its build
// artifacts and the published output repo are all public, so for these the
// built page only ever leaves the runner encrypted, the log says nothing
// about the content, and the clients index leaves them out. The list lives
// here rather than in the workflow so a missing variable can't make one public.
export var PRIVATE_CLIENTS = ['p1'];

export function isPrivateClient(slug) {
  return PRIVATE_CLIENTS.indexOf(slug) !== -1;
}

var PBKDF2_ITERATIONS = 600000;

// AES-256-GCM with a key derived from the password. The tag is appended to the
// ciphertext because that is the layout the browser's WebCrypto expects.
export function encryptText(text, password, iterations) {
  if (!password) throw new Error('No page password set');
  iterations = iterations || PBKDF2_ITERATIONS;
  var salt = randomBytes(16), iv = randomBytes(12);
  var cipher = createCipheriv('aes-256-gcm', pbkdf2Sync(password, salt, iterations, 32, 'sha256'), iv);
  var data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { iterations: iterations, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') };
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
export async function writePrivatePage(buildDir, outDir, password, iterations) {
  var html = await selfContained(await fs.readFile(path.join(buildDir, 'index.html'), 'utf8'), buildDir);
  var locked = encryptText(html, password, iterations);
  var template = await fs.readFile(new URL('../templates/PrivatePage.html', import.meta.url), 'utf8');
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'index.html'), template.replace('/*__LOCKED__*/null', JSON.stringify(locked)), 'utf8');
}

var HARMLESS = [
  /^Fetching (YouTube|Facebook|Instagram) daily views/,
  /^Writing \d+ (YouTube|Facebook|Instagram) day\(s\)/,
  /^Daily Views backfill complete/,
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
    : /No page password set/.test(line) ? 'no page password set'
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
  print('Private client: this log is public, so it only names steps that failed.');
}
