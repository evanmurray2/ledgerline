// Support access (D-124, seal/support.ts): turned on only with the budget's signature, shown once, kept as a hash,
// good for 30 days or until turned off; the token reads Plaid's answers for the links and nothing else.
import {
  ACTION,
  type Action,
  type BudgetKeys,
  fromHex,
  newChallenge,
  signRequest,
  toHex,
  utf8,
} from '@ledgerline/seal';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env.js';
import type { AppEnv } from '../src/http/context.js';
import { sealedApi } from '../src/seal/sealed-routes.js';
import { signedActionOf, type SignedPart } from '../src/http/signed-request.js';
import {
  SUPPORT_MS,
  supportApi,
  supportTokenBudget,
  supportTokenGood,
  type SupportState,
} from '../src/seal/support.js';
import { BUDGET, T0 } from './log-writer.js';
import { LINK_A, LINK_B, world, type World } from './sealed-world.js';

const ORIGIN = 'https://ledgerline.test';
const H = { origin: ORIGIN, 'content-type': 'application/json', 'x-ledgerline': '1' };
const NOW = T0 + 3000;

async function signAs(keys: BudgetKeys, action: Action, text: string): Promise<SignedPart> {
  const challenge = toHex(newChallenge());
  const sig = await signRequest(keys, BUDGET, action, fromHex(challenge), utf8(text));
  return { action, challenge, signature: toHex(sig) };
}

function fakePlaid() {
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== 'plaid.test') return real(input as RequestInfo, init);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    asked.push({ path: url.pathname, body });
    if (body.access_token === `token-${LINK_B}`)
      return new Response('{"error_code":"ITEM_LOGIN_REQUIRED"}', { status: 400 });
    return new Response(`{"path":"${url.pathname}","transactions":[]}`, {
      headers: { 'content-type': 'application/json' },
    });
  });
  return asked;
}

describe('support access', () => {
  let asked: ReturnType<typeof fakePlaid>;
  beforeAll(() => {
    asked = fakePlaid();
  });
  afterAll(() => vi.restoreAllMocks());

  it('tells a token by its shape and its hash, and not once it runs out', async () => {
    const t = `lls_${BUDGET}_${'A'.repeat(43)}`;
    expect(supportTokenBudget(t)).toBe(BUDGET);
    for (const bad of [null, '', 'lls_x_y', `lls_${BUDGET}_${'A'.repeat(42)}`, `${t}=`])
      expect(supportTokenBudget(bad)).toBeNull();
    const { sha256Hex } = await import('@ledgerline/bank-provider');
    const s: SupportState = { hash: await sha256Hex(t), createdAt: 0, expiresAt: 100, lastUsedAt: null };
    expect(await supportTokenGood(t, s, 99)).toBe(true);
    expect(await supportTokenGood(t, s, 100)).toBe(false);
    expect(await supportTokenGood(`lls_${BUDGET}_${'B'.repeat(43)}`, s, 0)).toBe(false);
    expect(await supportTokenGood(t, null, 0)).toBe(false);
  });

  it('turns on signed, shows the token once, reads only Plaid, and turns off', async () => {
    await world(async (x: World) => {
      x.sql(`INSERT INTO store_mark (key, at) VALUES ('sealed', 1)`);
      let kept: SupportState | null = null;
      const env = {
        DB: x.db,
        TOKEN_KEYS: '1:a passphrase of at least thirty-two characters!',
        TOKEN_KEY_CURRENT: '1',
        PLAID_ENV: 'sandbox',
        PLAID_CLIENT_ID: 'test-client',
        PLAID_SECRET: 'test-secret',
        PLAID_BASE_URL: 'http://plaid.test',
        FAKE_NOW: new Date(NOW).toISOString(),
        SUPPORT: {
          read: async () => kept,
          write: async (s: SupportState | null) => {
            kept = s;
          },
        },
      } as unknown as Env;
      let admin = true;
      let signed: SignedPart | null = null;
      const app = new Hono<AppEnv>();
      app.use('*', async (c, next) => {
        c.set('budgetId', BUDGET);
        c.set('userId', 'owner');
        c.set('isAdmin', admin);
        c.set('signed', signed);
        return next();
      });
      app.route('/api', sealedApi);
      app.route('/api', supportApi);
      const call = async (
        method: string,
        path: string,
        sign?: (a: Action, t: string) => Promise<SignedPart | null>,
      ) => {
        const text = method === 'GET' ? undefined : '{}';
        const action = signedActionOf(method, path);
        signed = action ? await (sign ?? ((a, t) => signAs(x.w.keys, a, t)))(action, text!) : null;
        const r = await app.request(`${ORIGIN}${path}`, { method, headers: H, body: text }, env);
        const body = await r.text();
        return {
          status: r.status,
          json: (body.startsWith('{') ? JSON.parse(body) : { text: body }) as Record<string, unknown>,
        };
      };

      expect(signedActionOf('POST', '/api/settings/support')).toBe(ACTION.supportOn);
      expect(await call('GET', '/api/settings/support')).toEqual({
        status: 200,
        json: { on: false, expiresAt: null, lastUsedAt: null },
      });
      // Unsigned, or signed for another request: refused, and nothing kept.
      expect((await call('POST', '/api/settings/support', async () => null)).json).toMatchObject({
        error: 'unsigned',
      });
      expect(
        (await call('POST', '/api/settings/support', (_a, t) => signAs(x.w.keys, ACTION.linkToken, t)))
          .status,
      ).toBe(403);
      // Someone who doesn't link banks can't turn it on.
      admin = false;
      expect((await call('POST', '/api/settings/support')).status).toBe(403);
      admin = true;
      expect(kept).toBeNull();

      const on = await call('POST', '/api/settings/support');
      expect(on.status).toBe(200);
      const token = on.json.token as string;
      expect(supportTokenBudget(token)).toBe(BUDGET);
      expect(on.json).toMatchObject({ on: true, expiresAt: new Date(NOW + SUPPORT_MS).toISOString() });
      // Only the hash is kept; the token is never shown again.
      expect(JSON.stringify(kept)).not.toContain(token.slice(31));
      expect(await supportTokenGood(token, kept, NOW)).toBe(true);
      expect((await call('GET', '/api/settings/support')).json).not.toHaveProperty('token');

      // What the token reads: the links by id, then Plaid's own answer for one of them.
      const links = (await call('GET', '/api/support/links')).json.links as { id: string }[];
      expect(links.map((l) => l.id)).toEqual([LINK_A, LINK_B]);
      expect(JSON.stringify(links)).not.toContain('token-');
      expect(await call('GET', `/api/support/links/${LINK_A}/transactions?start=2026-11-20`)).toMatchObject({
        status: 400,
      });
      expect(
        await call(
          'GET',
          `/api/support/links/${LINK_A}/transactions?start=2026-11-20&end=2026-11-29&count=50`,
        ),
      ).toEqual({ status: 200, json: { path: '/transactions/get', transactions: [] } });
      expect(asked.at(-1)).toEqual({
        path: '/transactions/get',
        body: {
          client_id: 'test-client',
          secret: 'test-secret',
          access_token: `token-${LINK_A}`,
          start_date: '2026-11-20',
          end_date: '2026-11-29',
          options: { count: 50, offset: 0, include_original_description: true },
        },
      });
      expect((await call('GET', `/api/support/links/${LINK_A}/item`)).json).toMatchObject({
        path: '/item/get',
      });
      // Plaid's error is passed on as it came, under a 502.
      expect(await call('GET', `/api/support/links/${LINK_B}/accounts`)).toEqual({
        status: 502,
        json: { error_code: 'ITEM_LOGIN_REQUIRED' },
      });
      expect((await call('GET', `/api/support/links/nope/item`)).status).toBe(404);
      expect((await call('GET', `/api/support/links/${LINK_A}/remove`)).status).toBe(404);

      // Turned off: gone at once; turning off needs no signature.
      expect(await call('DELETE', '/api/settings/support')).toEqual({
        status: 200,
        json: { on: false, expiresAt: null, lastUsedAt: null },
      });
      expect(kept).toBeNull();
      expect(await supportTokenGood(token, kept, NOW)).toBe(false);
    });
  });
});
