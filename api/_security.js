import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { json } from './_store.js';

// Both counters are checked and charged in one Redis operation, across workers.
export const LIMIT_SCRIPT = `
local retry = 0
for i, key in ipairs(KEYS) do
  local limit = tonumber(ARGV[(i - 1) * 2 + 1])
  local window = tonumber(ARGV[(i - 1) * 2 + 2])
  local count = tonumber(redis.call('GET', key) or '0')
  local ttl = redis.call('PTTL', key)
  if ttl == -1 then redis.call('PEXPIRE', key, window); ttl = window end
  if count >= limit then retry = math.max(retry, math.max(ttl, 1)) end
end
if retry > 0 then return {0, retry} end
for i, key in ipairs(KEYS) do
  if redis.call('INCR', key) == 1 then
    redis.call('PEXPIRE', key, ARGV[(i - 1) * 2 + 2])
  end
end
return {1, 0}
`;

const LIMITS = {
  rate: { perAddress: 20, global: 300, windowMs: 60_000 },
  submit: { perAddress: 3, global: 30, windowMs: 3_600_000 },
  admin: { perAddress: 10, global: 100, windowMs: 60_000 },
};

export function voterIdentity(req, env = process.env) {
  // Vercel overwrites this header. Other hosts must use the socket peer;
  // arbitrary X-Forwarded-For, cookies and request-body IDs are never trusted.
  const address = env.VERCEL === '1'
    ? req.headers?.['x-vercel-forwarded-for']
    : req.socket?.remoteAddress;
  if (typeof address !== 'string' || !isIP(address)) throw new Error('client_address');
  const canonical = isIP(address) === 6 ? new URL(`http://[${address}]/`).hostname : address;
  if (typeof env.VOTER_ID_SECRET !== 'string' || env.VOTER_ID_SECRET.length < 32) {
    throw new Error('identity_configuration');
  }
  return 'v1_' + createHmac('sha256', env.VOTER_ID_SECRET).update('hub:' + canonical).digest('hex');
}

export async function guardRequest(req, res, route, { env = process.env, fetcher = fetch } = {}) {
  try {
    const identity = voterIdentity(req, env);
    const policy = LIMITS[route];
    const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
    const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
    if (!policy || !url || !token || new URL(url).protocol !== 'https:') throw new Error('kv_configuration');
    const response = await fetcher(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(3000),
      redirect: 'error',
      body: JSON.stringify([
        'EVAL', LIMIT_SCRIPT, 2, `hub:limit:${route}:${identity}`, `hub:limit:${route}:global`,
        policy.perAddress, policy.windowMs, policy.global, policy.windowMs,
      ]),
    });
    if (!response.ok) throw new Error('kv_unavailable');
    const data = await response.json();
    const result = data.result;
    if (data.error || !Array.isArray(result) || result.length !== 2 ||
        ![0, 1].includes(result[0]) || !Number.isSafeInteger(result[1]) || result[1] < 0) {
      throw new Error('kv_response');
    }
    if (result[0] === 0) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result[1] / 1000))));
      json(res, 429, { ok: false, error: 'rate_limited', reason: 'Too many requests. Please try again later.' });
      return null;
    }
    return identity;
  } catch {
    json(res, 503, { ok: false, error: 'security_unavailable', reason: 'This service is temporarily unavailable.' });
    return null;
  }
}
