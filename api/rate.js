import { updateStore, json, readBody } from './_store.js';
import { guardRequest } from './_security.js';

// POST { gameId, stars (1-5) } — one vote per server-derived identity, last wins.
export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  const voterId = await guardRequest(req, res, 'rate');
  if (!voterId) return;
  let body;
  try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad_json' }); }

  const { gameId, stars } = body;
  if (typeof gameId !== 'string' || !gameId.trim() || gameId.length > 120 ||
      ['__proto__', 'constructor', 'prototype'].includes(gameId) ||
      !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return json(res, 400, { error: 'invalid' });
  }

  try {
    const agg = await updateStore((data) => {
      if (!Object.hasOwn(data.ratings, gameId)) data.ratings[gameId] = { voters: {} };
      const rec = data.ratings[gameId];
      rec.voters ||= {};
      rec.voters[voterId] = stars;
      const votes = Object.values(rec.voters);
      const sum = votes.reduce((a, b) => a + b, 0);
      return { avg: Math.round((sum / votes.length) * 10) / 10, count: votes.length };
    }, `rate ${gameId} = ${stars}`);
    json(res, 200, { ok: true, gameId, ...agg });
  } catch (e) {
    json(res, 500, { error: 'store_write_failed' });
  }
}
