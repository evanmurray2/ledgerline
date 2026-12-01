// The bank check (src/seal/bank-check.ts, D-125): Fetch now also asks Plaid to check the bank, at most once an hour
// per link, and a check that fails ends quietly.
import { ProviderError, type BankDataProvider } from '@ledgerline/bank-provider';
import { describe, expect, it } from 'vitest';
import {
  BANK_CHECK,
  BANK_CHECK_EVERY_MS,
  bankCheckHandler,
  bankCheckId,
  queueBankChecks,
  type BankCheckDeps,
} from '../src/seal/bank-check.js';
import type { Job } from '../src/store/jobs.js';
import { T0 } from './log-writer.js';
import { LINK_A, LINK_B, world, type World } from './sealed-world.js';

function queue() {
  const jobs: { kind: string; id?: string; state?: unknown; runAt: number }[] = [];
  return {
    jobs,
    enqueue: async (kind: string, o: { id?: string; state?: unknown; runAt: number }) => {
      jobs.push({ kind, ...o });
      return o.id ?? kind;
    },
  };
}

const job = (linkId: unknown): Job => ({
  id: bankCheckId(String(linkId)),
  kind: BANK_CHECK,
  connectionId: null,
  state: { linkId },
  attempts: 1,
  recurring: false,
});

function checker(refresh: (conn: { accessToken: string }) => Promise<void>) {
  const asked: string[] = [];
  const provider = {
    refreshTransactions: async (conn: { accessToken: string }) => {
      asked.push(conn.accessToken);
      await refresh(conn);
    },
  } as unknown as BankDataProvider;
  return { asked, provider };
}

const deps = (x: World, provider: BankDataProvider, o: Partial<BankCheckDeps> = {}): BankCheckDeps => ({
  runs: x.d,
  provider: () => provider,
  budgetState: async () => 'normal',
  ...o,
});

describe('bank check', () => {
  it('queues one check per link, then none for that link for an hour', async () => {
    await world(async (x) => {
      const q = queue();
      expect(await queueBankChecks(x.db, q.enqueue, [LINK_A, LINK_B], T0)).toEqual([LINK_A, LINK_B]);
      expect(q.jobs).toEqual([
        { kind: BANK_CHECK, id: bankCheckId(LINK_A), state: { linkId: LINK_A }, runAt: T0 },
        { kind: BANK_CHECK, id: bankCheckId(LINK_B), state: { linkId: LINK_B }, runAt: T0 },
      ]);
      // Asked again within the hour: nothing more is queued.
      expect(await queueBankChecks(x.db, q.enqueue, [LINK_A], T0 + BANK_CHECK_EVERY_MS - 1)).toEqual([]);
      expect(q.jobs).toHaveLength(2);
      // An hour on, the link may be checked again.
      expect(await queueBankChecks(x.db, q.enqueue, [LINK_A], T0 + BANK_CHECK_EVERY_MS)).toEqual([LINK_A]);
      expect(q.jobs).toHaveLength(3);
      // Not a link id: never queued.
      expect(await queueBankChecks(x.db, q.enqueue, ['nope'], T0)).toEqual([]);
    });
  });

  it("asks the provider to check the link's bank with its own token", async () => {
    await world(async (x) => {
      const c = checker(async () => undefined);
      expect(await bankCheckHandler(deps(x, c.provider))(job(LINK_A), T0)).toEqual({ done: true });
      expect(c.asked).toEqual([`token-${LINK_A}`]);
    });
  });

  it('ends quietly when the bank refuses, and leaves the link as it was', async () => {
    await world(async (x) => {
      const c = checker(async () => {
        throw new ProviderError('PRODUCTS_NOT_SUPPORTED', 'no', false);
      });
      expect(await bankCheckHandler(deps(x, c.provider))(job(LINK_A), T0)).toEqual({ done: true });
      expect(c.asked).toHaveLength(1);
      const link = await x.db
        .prepare(`SELECT status, error_code FROM bank_link WHERE id = ?1`)
        .bind(LINK_A)
        .first<{ status: string; error_code: string | null }>();
      expect(link).toEqual({ status: 'ok', error_code: null });
    });
  });

  it('does not check a link that needs repair, a gone link, or while fetching is paused', async () => {
    await world(async (x) => {
      const c = checker(async () => undefined);
      x.sql(`UPDATE bank_link SET status = 'needs_repair' WHERE id = ?`, LINK_A);
      expect(await bankCheckHandler(deps(x, c.provider))(job(LINK_A), T0)).toEqual({ done: true });
      expect(await bankCheckHandler(deps(x, c.provider))(job('01HZZZZZZZZZZZZZZZZZZZZZZZ'), T0)).toEqual({
        done: true,
      });
      expect(await bankCheckHandler(deps(x, c.provider))(job(42), T0)).toEqual({ done: true });
      const paused = deps(x, c.provider, { budgetState: async () => 'pause' });
      expect(await bankCheckHandler(paused)(job(LINK_B), T0)).toEqual({ done: true });
      expect(c.asked).toEqual([]);
    });
  });
});
