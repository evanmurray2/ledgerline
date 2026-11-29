// Support access through the real Worker (D-124, store/router.ts): the token's header reaches only GET /api/support/*,
// and only for a budget the Directory knows; anything else is refused before a budget's store is asked.
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../../src/index.js';
import { SUPPORT_HEADER } from '../../src/seal/support.js';

const ORIGIN = 'https://ledgerline.test';
const call = async (method: string, path: string, token: string) => {
  const r = await worker.fetch(
    new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, [SUPPORT_HEADER]: token } }),
    env as never,
    { waitUntil() {}, passThroughOnException() {} } as never,
  );
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};

describe('a support token at the router', () => {
  const unknown = `lls_01HZZZZZZZZZZZZZZZZZZZZZZZ_${'A'.repeat(43)}`;

  it('refuses a write, a token of the wrong shape, and a budget nobody has', async () => {
    expect((await call('POST', '/api/support/links', unknown)).status).toBe(403);
    expect((await call('DELETE', '/api/support/links', unknown)).status).toBe(403);
    expect(await call('GET', '/api/support/links', 'nope')).toEqual({
      status: 401,
      json: { error: 'unauthorized' },
    });
    expect(await call('GET', '/api/support/links', unknown)).toEqual({
      status: 401,
      json: { error: 'unauthorized' },
    });
  });

  it('opens no other path: elsewhere the header counts for nothing', async () => {
    expect((await call('GET', '/api/settings/connections', unknown)).status).toBe(401);
    expect((await call('GET', '/api/health', unknown)).status).toBe(401);
  });
});
