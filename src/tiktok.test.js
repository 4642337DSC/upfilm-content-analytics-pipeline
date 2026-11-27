import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCandidate } from './tiktok.js';

test('toCandidate maps a Zernio analytics post', function () {
  var c = toCandidate({
    platform: 'tiktok', platformPostUrl: 'https://www.tiktok.com/@x/video/7301234567890', publishedAt: '2026-11-20T10:00:00Z',
    content: 'caption', analytics: { views: 10, likes: 2, comments: 1, shares: 0, saves: null }
  });
  assert.equal(c.id, '7301234567890');
  assert.equal(c.stats.views, 10);
  assert.equal(c.stats.saves, null);
});

test('toCandidate rejects posts without id or views', function () {
  assert.equal(toCandidate({ platform: 'tiktok', publishedAt: '2026-11-20', analytics: { views: 1 } }), null);
  assert.equal(toCandidate({ platform: 'instagram', platformPostUrl: 'https://x/video/1', publishedAt: 'd', analytics: { views: 1 } }), null);
});
