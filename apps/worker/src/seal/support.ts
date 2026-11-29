// Support access (D-124): a token the owner turns on in Settings → Support access, signed with the budget's key, that
// reads only what Plaid holds for the budget's bank links, live, for 30 days or until it is turned off. It can't
// read the budget (sealed, D-102), change anything, link or remove a bank, or reach any other route. The store keeps
// only its hash and times, in its Durable Object storage; nothing Plaid answers is kept or logged.
import { ACTION } from '@ledgerline/seal';
import { decryptToken, parseKeyring } from '@ledgerline/platform';
import { sha256Hex } from '@ledgerline/bank-provider';
import { Hono } from 'hono';
import { z } from 'zod';
import { canLinkBanks, type AppEnv } from '../http/context.js';
import { randomToken } from '../http/auth.js';
import { requestNow } from '../http/clock.js';
import { storeSigned } from '../http/signed-request.js';
import { makeProvider } from '../sync/provider.js';

/** The header the token comes in. The session's proxy adds it, so the token never reaches the session itself. */
export const SUPPORT_HEADER = 'ledgerline-support-token';
/** How long a token is good for. */
export const SUPPORT_MS = 30 * 24 * 60 * 60 * 1000;
/** Where the store keeps it (Durable Object storage, apart from the budget's tables). */
export const SUPPORT_KEY = 'support_access';

export interface SupportState {
  hash: string;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
}

/** What the store hands the routes: its support state, to read and to write (null turns it off). */
export interface SupportStore {
  read(): Promise<SupportState | null>;
  write(s: SupportState | null): Promise<void>;
}

const TOKEN = /^lls_([0-9A-HJKMNP-TV-Z]{26})_([A-Za-z0-9_-]{43})$/;

/** The budget a token names (it routes the request), or null for anything that isn't one. */
export function supportTokenBudget(token: string | null): string | null {
  return token ? (TOKEN.exec(token)?.[1] ?? null) : null;
}

/** Whether a presented token is the one in force, and not run out. Constant time over the hashes. */
export async function supportTokenGood(token: string, s: SupportState | null, now: number): Promise<boolean> {
  if (!s || now >= s.expiresAt || !TOKEN.test(token)) return false;
  const enc = new TextEncoder();
  const a = enc.encode(await sha256Hex(token));
  const b = enc.encode(s.hash);
  return a.length === b.length && crypto.subtle.timingSafeEqual(a, b);
}

const store = (c: { env: AppEnv['Bindings'] }): SupportStore => {
  if (!c.env.SUPPORT) throw new Error('support store missing');
  return c.env.SUPPORT;
};
const view = (s: SupportState | null, now: number) =>
  s && now < s.expiresAt
    ? {
        on: true,
        expiresAt: new Date(s.expiresAt).toISOString(),
        lastUsedAt: s.lastUsedAt ? new Date(s.lastUsedAt).toISOString() : null,
      }
    : { on: false, expiresAt: null, lastUsedAt: null };

// ---------------------------------------------------------------- Settings → Support access (the owner's session)

export const supportSettings = new Hono<AppEnv>();

supportSettings.get('/settings/support', async (c) => c.json(view(await store(c).read(), requestNow(c))));

/**
 * Turns support access on, or makes a new token in place of the old one. Signed with the budget's key, after a
 * passkey check under 15 minutes old (http/auth.ts). The token is shown once and never again.
 */
supportSettings.post('/settings/support', async (c) => {
  const raw = new Uint8Array(await c.req.arrayBuffer());
  const refused = await storeSigned(c, ACTION.supportOn, raw);
  if (refused) return refused;
  if (!canLinkBanks(c))
    return c.json({ error: 'forbidden', message: 'Only the person who links banks can turn this on.' }, 403);
  const now = requestNow(c);
  const token = `lls_${c.get('budgetId')}_${randomToken(32)}`;
  const s: SupportState = {
    hash: await sha256Hex(token),
    createdAt: now,
    expiresAt: now + SUPPORT_MS,
    lastUsedAt: null,
  };
  await store(c).write(s);
  return c.json({ token, ...view(s, now) });
});

/** Turns it off at once. Needs only the session: turning it off can only take access away. */
supportSettings.delete('/settings/support', async (c) => {
  await store(c).write(null);
  return c.json(view(null, 0));
});

// ---------------------------------------------------------------- what the token reads (no session)

export const supportApi = new Hono<AppEnv>();

const keyring = (env: AppEnv['Bindings']) => parseKeyring(env.TOKEN_KEYS, env.TOKEN_KEY_CURRENT);

/** The bank links by id, with their state, as the server keeps them. No bank or account names: Plaid has those. */
supportApi.get('/support/links', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, connection_id, status, error_code, linked_at, last_fetched_at, last_attempt_at, fetch_requested,
       provider_item_id FROM bank_link WHERE budget_id = ?1 AND provider = 'plaid' ORDER BY linked_at`,
  )
    .bind(c.get('budgetId'))
    .all();
  return c.json({ links: rows.results });
});

const Query = z.object({
  start: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  end: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
  count: z.coerce.number().int().min(1).max(500).optional(),
  account: z.string().max(200).optional(),
});

/** One link's Item (`item`), accounts (`accounts`) or transactions over dates (`transactions`), as Plaid answers. */
supportApi.get('/support/links/:id/:what{item|accounts|transactions}', async (c) => {
  const what = c.req.param('what') as 'item' | 'accounts' | 'transactions';
  const q = Query.safeParse(c.req.query());
  if (!q.success) return c.json({ error: 'invalid', message: 'Check the query.' }, 400);
  if (what === 'transactions' && (!q.data.start || !q.data.end))
    return c.json({ error: 'invalid', message: 'Give start and end (YYYY-MM-DD).' }, 400);
  const link = await c.env.DB.prepare(
    `SELECT connection_id, access_token_enc, key_version FROM bank_link
     WHERE budget_id = ?1 AND id = ?2 AND provider = 'plaid' AND status != 'removed' AND mac IS NOT NULL`,
  )
    .bind(c.get('budgetId'), c.req.param('id'))
    .first<{ connection_id: string; access_token_enc: string | null; key_version: number | null }>();
  if (!link?.access_token_enc || link.key_version === null)
    return c.json({ error: 'not_found', message: 'No such link.' }, 404);
  const token = await decryptToken(
    keyring(c.env),
    link.access_token_enc,
    link.key_version,
    link.connection_id,
  );
  const r = await makeProvider(c.env).supportRead(token, what, {
    ...(q.data.start ? { start: q.data.start } : {}),
    ...(q.data.end ? { end: q.data.end } : {}),
    ...(q.data.offset !== undefined ? { offset: q.data.offset } : {}),
    ...(q.data.count !== undefined ? { count: q.data.count } : {}),
    ...(q.data.account ? { accountIds: [q.data.account] } : {}),
  });
  // Which call, never what it answered (http/context.ts log rules).
  console.log(JSON.stringify({ event: 'support_read', what, status: r.status }));
  return new Response(r.body, {
    status: r.status === 200 ? 200 : 502,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
});
