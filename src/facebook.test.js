import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFacebookVideoId, parseFacebookInsights } from './facebook.js';

test('extractFacebookVideoId reads the ID out of a /reel/ URL', () => {
  assert.equal(extractFacebookVideoId('https://www.facebook.com/reel/1595448391764177'), '1595448391764177');
});

test('extractFacebookVideoId reads the ID out of a legacy /videos/ URL', () => {
  assert.equal(extractFacebookVideoId('https://www.facebook.com/MiradexPage/videos/1234567890123456/'), '1234567890123456');
});

test('extractFacebookVideoId returns null for a non-Facebook-video URL', () => {
  assert.equal(extractFacebookVideoId('https://www.facebook.com/MiradexPage/photos/a.123/456/'), null);
});

test('extractFacebookVideoId returns null for a missing URL', () => {
  assert.equal(extractFacebookVideoId(null), null);
  assert.equal(extractFacebookVideoId(''), null);
});

test('parseFacebookInsights reads comments and shares, a missing kind being zero', () => {
  function read(value) {
    var data = [{ name: 'blue_reels_play_count', values: [{ value: 9 }] }];
    if (value) data.push({ name: 'post_video_social_actions', values: [{ value: value }] });
    var out = parseFacebookInsights({ video_insights: { data: data } }, 30);
    return [out.comments, out.shares];
  }
  assert.deepEqual(read({ SHARE: 4, COMMENT: 2 }), [2, 4]);
  assert.deepEqual(read({ SHARE: 4 }), [0, 4]);
  assert.deepEqual(read({}), [0, 0]);
  assert.deepEqual(read(null), [null, null]);
});
