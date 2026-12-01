// The bank check of a sealed budget (D-125): when the person asks for a fetch, the Worker also asks Plaid to check the
// bank now (`/transactions/refresh`), so news the bank has but Plaid has not picked up yet comes sooner. One job per
// link, at most once an hour per link. The check gives no data: when it finds news, Plaid sends its usual webhook,
// and the fetch job (seal/fetch-job.ts) gets it. A check that fails is only logged: the fetch asked with it says if
// the link is broken, and Plaid's own checks go on.
import { ProviderError, type BankDataProvider } from '@ledgerline/bank-provider';
import { isUlid } from '@ledgerline/seal';
import type { Handler, StepResult } from '../store/jobs.js';
import { linkForBank } from './run-stage.js';
import type { RunDeps } from './runs.js';

export const BANK_CHECK = 'bank_check';
export const bankCheckId = (linkId: string): string => `${BANK_CHECK}:${linkId}`;
/** A link's bank is checked at most this often, however often the person asks. */
export const BANK_CHECK_EVERY_MS = 3_600_000;

const noteKey = (linkId: string): string => `${BANK_CHECK}:${linkId}`;

type Enqueue = (kind: string, o: { id?: string; state?: unknown; runAt: number }) => Promise<string>;

/**
 * Queues a bank check for each link given, unless its bank was checked in the last hour. Gives the links queued.
 */
export async function queueBankChecks(
  db: RunDeps['db'],
  enqueue: Enqueue,
  linkIds: readonly string[],
  now: number,
): Promise<string[]> {
  const queued: string[] = [];
  for (const linkId of linkIds) {
    if (!isUlid(linkId)) continue;
    const last = await db
      .prepare(`SELECT value FROM store_note WHERE key = ?1`)
      .bind(noteKey(linkId))
      .first<{ value: number }>();
    if (last && now - last.value < BANK_CHECK_EVERY_MS) continue;
    await db
      .prepare(
        `INSERT INTO store_note (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .bind(noteKey(linkId), now)
      .run();
    await enqueue(BANK_CHECK, { id: bankCheckId(linkId), state: { linkId }, runAt: now });
    queued.push(linkId);
  }
  return queued;
}

export interface BankCheckDeps {
  runs: RunDeps;
  provider: () => BankDataProvider;
  /** 'pause' when the account is past 70% of a daily limit (sync/breaker.ts): news found then would wait anyway. */
  budgetState: () => Promise<'normal' | 'pause'>;
}

/** One step: the link's bank is checked once, and the job ends whatever the answer. */
export function bankCheckHandler(deps: BankCheckDeps): Handler {
  return async (job): Promise<StepResult> => {
    const linkId = (job.state as { linkId?: unknown } | null)?.linkId;
    if (typeof linkId !== 'string' || !isUlid(linkId)) return { done: true };
    const d = deps.runs;
    const link = await d.db
      .prepare(
        `SELECT 1 AS ok FROM bank_link WHERE id = ?1 AND mac IS NOT NULL AND provider = 'plaid' AND status = 'ok'`,
      )
      .bind(linkId)
      .first<{ ok: number }>();
    if (!link || (await deps.budgetState()) === 'pause') return { done: true };
    const provider = deps.provider();
    if (!provider.refreshTransactions) return { done: true };
    let result = 'ok';
    try {
      await provider.refreshTransactions(await linkForBank(d, linkId));
    } catch (e) {
      // Ids and Plaid's code only (http/context.ts log rules).
      result = e instanceof ProviderError ? e.code.slice(0, 60) : 'error';
    }
    console.log(JSON.stringify({ event: 'bank_check', link: linkId, result }));
    return { done: true };
  };
}
