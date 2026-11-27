import test, { beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import rate from '../api/rate.js';
import submit from '../api/submit.js';
import admin from '../api/admin.js';
import { readBody } from '../api/_store.js';

Object.assign(process.env, {
  VERCEL: '1', VOTER_ID_SECRET: 'public-test-fixture-not-a-real-secret',
  KV_REST_API_URL: 'https://kv.example.invalid', KV_REST_API_TOKEN: 'public-test-fixture',
  GH_TOKEN: 'public-test-fixture', ADMIN_KEY: 'public-admin-fixture',
});
let store, writes, externalCalls, kvReply;
beforeEach(() => {
  store = { ratings: {}, pending: [], published: [] };
  writes = 0; externalCalls = 0; kvReply = { result: [1, 0] };
  mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === process.env.KV_REST_API_URL) return { ok: true, json: async () => kvReply };
    assert.match(String(url), /^https:\/\/api\.github\.com\/repos\/SimonSaysGiveMeSmile\/arcade-hub-data\/contents\/community\.json/);
    externalCalls++;
    if (options.method === 'PUT') {
      writes++;
      store = JSON.parse(Buffer.from(JSON.parse(options.body).content, 'base64').toString());
      return { ok: true, json: async () => ({}) };
    }
    return { ok: true, json: async () => ({ sha: 'fixture', content: Buffer.from(JSON.stringify(store)).toString('base64') }) };
  });
});
afterEach(() => mock.restoreAll());
const request = body => ({ method: 'POST', body, headers: { 'x-vercel-forwarded-for': '192.0.2.1' } });
const response = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = JSON.parse(body); } });

test('changing browser IDs updates the same vote instead of adding votes', async () => {
  for (const clientId of ['first', 'forged-second', '__proto__']) {
    const res = response();
    await rate(request({ gameId: 'Cat Run', stars: 4, clientId }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.count, 1);
  }
  assert.equal(writes, 3);
  assert.equal(Object.keys(store.ratings['Cat Run'].voters).length, 1);
  assert.match(Object.keys(store.ratings['Cat Run'].voters)[0], /^v1_[a-f0-9]{64}$/);
});

test('rate, submit and admin stop before any side effect when KV denies or fails', async () => {
  for (const handler of [rate, submit, admin]) {
    for (const [reply, status] of [[{ result: [0, 60000] }, 429], [{ error: 'offline' }, 503]]) {
      kvReply = reply;
      const res = response();
      await handler(request({ gameId: 'Cat Run', stars: 5, url: 'https://example.invalid', key: 'wrong' }), res);
      assert.equal(res.statusCode, status);
      assert.equal(externalCalls, 0);
      assert.equal(writes, 0);
    }
  }
});

test('admin authentication still applies after the shared limiter', async () => {
  const denied = response();
  await admin(request({ action: 'list', key: 'wrong' }), denied);
  assert.equal(denied.statusCode, 401);
  assert.equal(externalCalls, 0);
  const allowed = response();
  await admin(request({ action: 'list', key: 'public-admin-fixture' }), allowed);
  assert.equal(allowed.statusCode, 200);
});

test('malformed vote values and prototype keys never reach the datastore', async () => {
  for (const body of [null, [], 'null', { gameId: '__proto__', stars: 5 },
    { gameId: 'constructor', stars: 5 }, { gameId: 'Cat Run', stars: '5' },
    { gameId: 'Cat Run', stars: 4.9 }, { gameId: 'Cat Run', stars: 6 }]) {
    const res = response();
    await rate(request(body), res);
    assert.equal(res.statusCode, 400);
  }
  assert.equal(externalCalls, 0);
});

test('inherited object properties cannot be mutated through a game ID', async () => {
  const res = response();
  await rate(request({ gameId: 'toString', stars: 3 }), res);
  assert.equal(res.statusCode, 200);
  assert.ok(Object.hasOwn(store.ratings, 'toString'));
  assert.equal(Object.prototype.toString.voters, undefined);
});

test('request body parsing caps parsed bodies and streamed bytes', async () => {
  await assert.rejects(readBody({ body: { url: 'x'.repeat(4096) } }));
  await assert.rejects(readBody(Readable.from([Buffer.alloc(3000), Buffer.alloc(3000)])));
  assert.deepEqual(await readBody(Readable.from([Buffer.from('{"stars":5}')])), { stars: 5 });
});
