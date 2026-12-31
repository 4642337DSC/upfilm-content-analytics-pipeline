import { getConfig, requireConfig } from '../src/config.js';
import { fetchNotionRows } from '../src/notion.js';
import { extractYouTubeId, fetchAllYouTubeVideos, fetchYouTubeViewCounts } from '../src/youtube.js';

// Read-only: lists the channel's public long videos (over YouTube's 3-minute
// Shorts limit) from the last two calendar years and flags the ones no posted
// Notion row links to. The sync only follows rows marked "Postat?", so a video
// nobody marked there is otherwise missing without any warning. Prints no view
// counts, because this repo's run logs are public.
var SHORTS_MAX_SECONDS = 180;
var cfg = getConfig();
requireConfig(cfg);

var from = (new Date().getUTCFullYear() - 1) + '-01-01';
var rows = await fetchNotionRows(cfg);
var linked = {};
rows.forEach(function (row) {
  var id = row.youtubeUrl ? extractYouTubeId(row.youtubeUrl) : null;
  if (id) linked[id] = row;
});

var videos = (await fetchAllYouTubeVideos(cfg)).filter(function (v) { return v.publishedAt >= from; });
var stats = await fetchYouTubeViewCounts(cfg, videos.map(function (v) { return v.id; }));
var long = videos.filter(function (v) { return stats[v.id] && stats[v.id].duration > SHORTS_MAX_SECONDS; });

long.forEach(function (v) {
  var row = linked[v.id];
  console.log([v.publishedAt.slice(0, 10), v.id, Math.round(stats[v.id].duration) + 's', row ? (row.cod || 'no code') : 'NOT IN NOTION', v.title].join(' | '));
});
console.log(long.length + ' long video(s) since ' + from + '. Nothing was written.');
