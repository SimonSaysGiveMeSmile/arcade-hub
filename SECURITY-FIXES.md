# Security fixes — 2026-11-27

Branch: `sec/fix-2026-11-27`. Scope: Batch F, Game Lab voting and write-endpoint abuse. Anonymous callers previously chose their voter ID and could repeatedly trigger GitHub writes, page fetches and LLM calls.

## Changes

- `api/_security.js`: server-derived, keyed voter identity from the Vercel-controlled client address; other hosts use the socket peer. Client IDs, cookies and ordinary forwarded headers do not select an identity. IPv6 spellings are normalized. Raw addresses are not written to the GitHub data store.
- Atomic Redis `EVAL` checks both per-address and global counters before charging them. Counters expire in KV and are shared across function instances. There is no process-memory fallback. An exhausted limit returns 429 with `Retry-After`; absent configuration, timeouts, invalid responses and storage errors return 503 before external side effects.
- `api/rate.js`, `api/submit.js`, `api/admin.js`: limit every POST before parsing, authentication or external work. Admin failures consume the same limit as successful requests. Ratings reject invalid values and prototype property names. JSON bodies are limited to 4 KiB.
- The client no longer sends an identity or displays an unaccepted vote as successful.

| Route | Per client address | Global | Window |
| --- | --- | --- | --- |
| rate | 20 | 300 | 60 seconds |
| submit | 3 | 30 | 1 hour |
| admin | 10 | 100 | 60 seconds |

Windows begin with the first accepted request for each key. Rejected requests do not extend them or consume another client's global allowance. Network identity is an abuse control, not proof of a unique person: shared networks share votes/limits, and changing networks can create another identity. Global limits bound downstream cost even across many addresses.

## Verification

- Baseline `npm run build` passed before edits; there was no existing test script.
- `npm test` runs isolated Node tests with no inherited deployment credentials and mocked network calls. Covers forged client IDs, address trust, malformed inputs, shared-counter requests, 429/503 responses, admin authentication and early termination of all three protected endpoints.
- Final checks: `npm test` passed all 12 tests; `npm run build` and `git diff --check` passed.
- Live KV, real GitHub writes and LLM calls are deliberately not exercised. Redis REST integration and contention should be checked in an isolated preview after the configuration below is supplied.
- Rechecked on 2026-12-16 at `9802919`: all 12 isolated tests pass. The Vite production build also passes with environment-file loading disabled. Code inspection confirms that all three POST handlers invoke the shared limiter before authentication, body parsing or downstream calls, and voting ignores the browser's chosen identity. Live KV and deployment verification remain manual.

## NEEDS SIMON

1. Configure an isolated Redis/Upstash KV store for the intended environment. Supply `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`) through the hosting platform. Use its primary endpoint with atomic `EVAL` support. Configure a dedicated stable `VOTER_ID_SECRET` with at least 32 random bytes. No credentials were read, created or changed during this fix. Without this configuration these write endpoints intentionally return 503.
2. Verify the hosting platform sets `VERCEL=1` and overwrites `x-vercel-forwarded-for`; retain direct socket-based identification elsewhere. Do not introduce an untrusted proxy/header override.
3. Fine-grained GitHub-token plan: resource owner `SimonSaysGiveMeSmile`; repository access **Only select repositories → arcade-hub-data** (confirm `GH_DATA_REPO` matches). Grant **Contents: read and write** plus mandatory Metadata read access only. No Workflows, Actions, organization or other-repository access is needed for `community.json`. Choose a short expiry and store it only in the deployment's server-side environment. Prefer separate app credentials for Hub and Cat Run to allow independent revocation; fine-grained tokens do not restrict access to just one file. Creating, installing and retiring credentials are manual actions, not performed here.
4. Review legacy client-chosen voter records before deciding whether to reset or retain them. They cannot be authenticated retroactively. Changing the identity secret later also changes voter IDs. No production data was modified.
5. Review and deploy this branch yourself when ready. No deployment, push, history rewrite or production SQL was performed.
6. Post the security-fixes handoff from an authorized terminal. `soa-bus post` fails with EPERM writing `/Users/test/.s0a-local/state/a2a/security-fixes.jsonl`, outside the sandbox's writable roots; its subsequent `posted` text is not confirmation. On 2026-12-16 the same write restriction was reproduced during the Backroom handoff. `soa-ctx` now responds but shows no active session or queued steps. Local claims were released normally.

## Remaining scope limits

Ratings/submissions remain in the existing GitHub JSON store; this change moves enforcement into KV, not the data itself. Submission URL egress/SSRF policy and stronger authenticated voter identity need separate design. No production secrets, token scopes or runtime configuration were inspected.

References: [Vercel request headers](https://vercel.com/docs/headers/request-headers#x-vercel-forwarded-for), [Upstash Redis REST](https://upstash.com/docs/redis/features/restapi), [GitHub contents API permissions](https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents).
