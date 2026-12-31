import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import ffmpeg from 'ffmpeg-static';
import { getConfig, requireConfig, GRAPH_API_VERSION } from '../src/config.js';
import { fetchAllFacebookVideos, fetchFacebookVideoInsights } from '../src/facebook.js';

// One-off, read-only: is the reel that no Notion row links to a second upload
// of 26-S26? Prints lengths, texts and small covers (all public on Facebook).
// View counts are encrypted, because this repo's run logs are public.
var IDS = ['1589133829376167', '2035060097371636'];
var PUB = '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApWEO+qPhZSmXI22O6MfR\np21ot1sJwi5Py8KYazvB0ptBKpAyK+1ER8zhP/nsVaVxXbaCRuQRtkIMJg78njIY\nfdfDEV/y5uJplP3u2vvv+r6JRO+OlktR7vZUxQZrejVBZcYaoWB6trBzwXtgVqby\nVrwyftB9Dbp4dGTUQcKNOLAAkMHCjW15jwv4suHglHt3DzkdsemIoao5yKYCWgzf\nWFK60WXCroCqHTYzBDbat5IPXmBZ1lUCJAmhOVwr9z5KaoyUC5t7xnDSQ5c9+IpM\nbgBgMzZbU9vChvxPHjk3lHbPJRc+lF+bcxMUaSkq607ep5NddrlLvGDqmnC4E/3q\n3wIDAQAB\n-----END PUBLIC KEY-----';
var cfg = getConfig();
requireConfig(cfg);

async function graph(path) {
  var r = await fetch('https://graph.facebook.com/' + GRAPH_API_VERSION + '/' + path + (path.includes('?') ? '&' : '?') + 'access_token=' + cfg.FB_PAGE_ACCESS_TOKEN);
  return r.json();
}
async function image(label, url) {
  var b = Buffer.from(await (await fetch(url)).arrayBuffer());
  if (b.length < 60000) console.log('IMG ' + label + ' ' + b.toString('base64'));
}
var all = await fetchAllFacebookVideos(cfg);
for (var id of IDS) {
  var item = all.find(function (v) { return v.id === id; }) || {};
  console.log('== ' + id + ' | ' + item.publishedAt + ' | ' + item.length + 's');
  console.log('TEXT ' + JSON.stringify(item.text));
  for (var f of ['title', 'published', 'post_id', 'from{name}', 'status', 'content_tags', 'custom_labels', 'universal_video_id', 'format{width,height}', 'is_crosspost_video']) {
    var d = await graph(id + '?fields=' + f);
    console.log(f + ': ' + (d.error ? 'n/a' : JSON.stringify(d[f.split('{')[0]])));
  }
  var s = await graph(id + '?fields=source');
  if (s.source) {
    var b = Buffer.from(await (await fetch(s.source)).arrayBuffer());
    fs.writeFileSync('/tmp/' + id + '.mp4', b);
    console.log('FILE ' + b.length + ' bytes, sha256 ' + crypto.createHash('sha256').update(b).digest('hex').slice(0, 16));
  }
  if (item.picture) await image(id + '-cover', item.picture);
  var t = await graph(id + '/thumbnails?fields=uri,is_preferred');
  for (var i = 0; i < Math.min((t.data || []).length, 8); i++) await image(id + '-t' + i, t.data[i].uri);
  var ins = await fetchFacebookVideoInsights(cfg, id, item.length) || {};
  var secret = JSON.stringify({ v: ins.views, l: ins.likes, w: ins.avgWatchTimeS, h: ins.hookRate });
  console.log('ENC ' + id + ' ' + crypto.publicEncrypt({ key: PUB, oaepHash: 'sha256' }, Buffer.from(secret)).toString('base64'));
}
console.log('Same length (within 1.5s) or posted 19-24 July 2026:');
all.filter(function (v) { return v.id !== IDS[0] && ((v.length && Math.abs(v.length - (all.find(function (x) { return x.id === IDS[0]; }) || {}).length) < 1.5) || (v.publishedAt >= '2026-07-19' && v.publishedAt < '2026-07-25')); })
  .forEach(function (v) { console.log([v.publishedAt, v.id, v.length, (v.text || '').replace(/\s+/g, ' ').slice(0, 80)].join(' | ')); });
// One 32x56 grey frame every 2 seconds, compared with the other upload's.
var W = 32, H = 56;
var raw = IDS.map(function (id) {
  return execFileSync(ffmpeg, ['-v', 'error', '-i', '/tmp/' + id + '.mp4', '-vf', 'fps=1/2,scale=' + W + ':' + H + ',format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1e8 });
});
var n = Math.min(raw[0].length, raw[1].length) / (W * H), out = [];
for (var k = 0; k < n; k++) {
  var sum = 0;
  for (var px = 0; px < W * H; px++) sum += Math.abs(raw[0][k * W * H + px] - raw[1][k * W * H + px]);
  out.push((sum / (W * H)).toFixed(1));
}
console.log('FRAMES ' + raw.map(function (r) { return r.length / (W * H); }).join('/') + ' | mean grey difference (0-255) every 2s: ' + out.join(' '));
IDS.forEach(function (id) {
  var jpg = execFileSync(ffmpeg, ['-v', 'error', '-i', '/tmp/' + id + '.mp4', '-vf', 'fps=1/8,scale=108:-2,tile=12x1', '-frames:v', '1', '-q:v', '6', '-f', 'mjpeg', '-'], { maxBuffer: 1e8 });
  console.log('IMG ' + id + '-sheet ' + jpg.toString('base64'));
});
console.log('Nothing was written.');
