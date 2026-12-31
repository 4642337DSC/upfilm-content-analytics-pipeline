import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchGraphJson, graphRetryTiming } from './http.js';

graphRetryTiming.scale = 0; // no real waiting between retries

var realFetch = globalThis.fetch, realLog = console.log;
afterEach(() => { globalThis.fetch = realFetch; console.log = realLog; });

// Each step is an Error to throw or an object to answer with.
function fakeFetch(steps) {
  var state = { calls: 0 };
  globalThis.fetch = async function () {
    var step = steps[Math.min(state.calls++, steps.length - 1)];
    if (step instanceof Error) throw step;
    return { status: 200, headers: {}, text: async function () { return typeof step === 'string' ? step : JSON.stringify(step); } };
  };
  return state;
}
function dropped() { return Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } }); }

test('fetchGraphJson retries a dropped connection and returns the later answer', async () => {
  console.log = function () {};
  var state = fakeFetch([dropped(), dropped(), { data: [1] }]);
  assert.deepEqual(await fetchGraphJson('https://example.test/x'), { data: [1] });
  assert.equal(state.calls, 3);
});

test('fetchGraphJson retries a cut-off response', async () => {
  console.log = function () {};
  var state = fakeFetch(['{"data": [', { data: [2] }]);
  assert.deepEqual(await fetchGraphJson('https://example.test/x'), { data: [2] });
  assert.equal(state.calls, 2);
});

test('fetchGraphJson still throws when the connection never comes back', async () => {
  console.log = function () {};
  var state = fakeFetch([dropped()]);
  await assert.rejects(fetchGraphJson('https://example.test/x'), /fetch failed/);
  assert.equal(state.calls, 4);
});

test('fetchGraphJson returns a permission error at once', async () => {
  var state = fakeFetch([{ error: { code: 190, message: 'bad token' } }]);
  assert.equal((await fetchGraphJson('https://example.test/x')).error.code, 190);
  assert.equal(state.calls, 1);
});

test('fetchGraphJson never logs the address, which holds the access token', async () => {
  var lines = [];
  console.log = function (line) { lines.push(line); };
  fakeFetch([dropped(), { data: [] }]);
  await fetchGraphJson('https://example.test/x?access_token=SECRET');
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes('SECRET') && lines[0].includes('ETIMEDOUT'));
});
