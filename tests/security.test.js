import test from 'node:test';
import assert from 'node:assert/strict';
import { voterIdentity, guardRequest, LIMIT_SCRIPT } from '../api/_security.js';

// Public fixtures only: no deployment credentials or services are used.
const env = {
  VERCEL: '1', VOTER_ID_SECRET: 'public-test-fixture-not-a-real-secret',
  KV_REST_API_URL: 'https://kv.example.invalid', KV_REST_API_TOKEN: 'public-test-fixture',
};
const request = (address = '192.0.2.1') => ({ headers: { 'x-vercel-forwarded-for': address } });
const response = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = JSON.parse(body); } });

test('identity ignores client IDs, spoofable forwarding headers and cookies', () => {
  const first = request();
  const second = { ...request(), body: { clientId: 'different' }, headers: {
    ...request().headers, 'x-forwarded-for': '203.0.113.1', cookie: 'hubClient=different',
  } };
  assert.equal(voterIdentity(first, env), voterIdentity(second, env));
  assert.notEqual(voterIdentity(first, env), voterIdentity(request('192.0.2.2'), env));
  assert.match(voterIdentity(first, env), /^v1_[a-f0-9]{64}$/);
});

test('identity rejects missing/ambiguous trusted addresses and missing configuration', () => {
  for (const address of [undefined, 'unknown', '192.0.2.1, 192.0.2.2', ['192.0.2.1']]) {
    assert.throws(() => voterIdentity({ headers: { 'x-vercel-forwarded-for': address } }, env));
  }
  assert.throws(() => voterIdentity(request(), { VERCEL: '1' }));
});

test('self-hosted requests use the socket peer and IPv6 spellings normalize', () => {
  const local = { ...env, VERCEL: '0' };
  assert.equal(voterIdentity({ ...request(), socket: { remoteAddress: '127.0.0.1' } }, local),
    voterIdentity({ ...request('192.0.2.9'), socket: { remoteAddress: '127.0.0.1' } }, local));
  assert.equal(voterIdentity(request('2001:db8::1'), env), voterIdentity(request('2001:0db8:0:0:0:0:0:1'), env));
});

test('each endpoint uses atomic shared per-address and global counters', async () => {
  for (const route of ['rate', 'submit', 'admin']) {
    const res = response();
    const id = await guardRequest(request(), res, route, { env, fetcher: async (url, options) => {
      assert.equal(url, env.KV_REST_API_URL);
      const [command, script, count, addressKey, globalKey, addressLimit, window, globalLimit] = JSON.parse(options.body);
      assert.equal(command, 'EVAL');
      assert.equal(script, LIMIT_SCRIPT);
      assert.equal(count, 2);
      assert.equal(addressKey, `hub:limit:${route}:${voterIdentity(request(), env)}`);
      assert.equal(globalKey, `hub:limit:${route}:global`);
      assert.ok(addressLimit > 0 && globalLimit > addressLimit && window > 0);
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
      return { ok: true, json: async () => ({ result: [1, 0] }) };
    } });
    assert.equal(id, voterIdentity(request(), env));
  }
});

test('shared limit exhaustion returns 429 and Retry-After', async () => {
  const res = response();
  assert.equal(await guardRequest(request(), res, 'rate', {
    env, fetcher: async () => ({ ok: true, json: async () => ({ result: [0, 1250] }) }),
  }), null);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['Retry-After'], '2');
});

test('missing KV, outages and malformed replies fail closed', async () => {
  const fetchers = [
    async () => { throw new Error('offline'); },
    async () => ({ ok: false }),
    ...[{}, { error: 'ERR' }, { result: [1] }, { result: ['1', 0] }, { result: [0, -1] }]
      .map(data => async () => ({ ok: true, json: async () => data })),
  ];
  for (const fetcher of fetchers) {
    const res = response();
    assert.equal(await guardRequest(request(), res, 'submit', { env, fetcher }), null);
    assert.equal(res.statusCode, 503);
  }
  const res = response();
  await guardRequest(request(), res, 'admin', { env: { ...env, KV_REST_API_TOKEN: '' }, fetcher: () => assert.fail('must not fetch') });
  assert.equal(res.statusCode, 503);
});
