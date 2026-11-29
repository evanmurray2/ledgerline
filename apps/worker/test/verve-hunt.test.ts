// Hunt: a posted card charge (a coffee, tip and all) must always show once it posts, in every order the bank sends it.
import { describe, expect, it } from 'vitest';
import { bankSync, pend, plaidTxn, removal } from './bank-sync.js';

const NOW = Date.parse('2026-11-26T20:00:00Z');
const DAY = 86_400_000;

type Step = { added?: unknown[]; removed?: string[]; days?: number };
interface Case {
  name: string;
  steps: Step[];
}

const P = (amount: number, o: Record<string, unknown> = {}) =>
  pend('v-p', 1, amount, '2026-11-24', 'VERVE COFFEE ROASTERS', { merchant: 'Verve Coffee Roasters', ...o });
const X = (o: Record<string, unknown> = {}) =>
  plaidTxn('v-x', 1, 22, '2026-11-25', 'VERVE COFFEE ROASTERS', {
    merchant: 'Verve Coffee Roasters',
    authorized_date: '2026-11-24',
    ...o,
  });

const cases: Case[] = [];
for (const pAmt of [22, 18])
  for (const linked of [true, false])
    for (const names of ['same', 'otherName', 'noMerchant'] as const)
      for (const order of [
        'together',
        'removedFirst',
        'removedLater',
        'removedLong',
        'neverRemoved',
      ] as const) {
        const xo: Record<string, unknown> = linked ? { pending_transaction_id: 'v-p' } : {};
        if (names === 'otherName') Object.assign(xo, { name: 'Verve Coffee', merchant: 'Verve' });
        const po: Record<string, unknown> =
          names === 'noMerchant' ? { merchant: null, name: 'SQ *VERVE COFFEE' } : {};
        const p = P(pAmt, po);
        const x = X(xo);
        const steps: Step[] =
          order === 'together'
            ? [{ added: [p] }, { added: [x], removed: ['v-p'], days: 1 }]
            : order === 'removedFirst'
              ? [{ added: [p] }, { removed: ['v-p'], days: 1 }, { added: [x], days: 1 }]
              : order === 'removedLater'
                ? [{ added: [p] }, { added: [x], days: 1 }, { removed: ['v-p'], days: 1 }]
                : order === 'removedLong'
                  ? [{ added: [p] }, { removed: ['v-p'], days: 1 }, { added: [x], days: 7 }]
                  : [{ added: [p] }, { added: [x], days: 1 }];
        cases.push({ name: `p=${pAmt} linked=${linked} names=${names} order=${order}`, steps });
      }
// A posted row that never had a pending row, and one beside yesterday's same coffee.
cases.push({ name: 'no pending at all', steps: [{ added: [X()] }] });
cases.push({
  name: 'yesterday the same coffee posted too',
  steps: [
    {
      added: [
        plaidTxn('v-y', 1, 22, '2026-11-23', 'VERVE COFFEE ROASTERS', { merchant: 'Verve Coffee Roasters' }),
      ],
    },
    { added: [P(22)] },
    { added: [X()], removed: ['v-p'], days: 1 },
  ],
});

describe('a posted coffee always shows', () => {
  let n = 0;
  for (const c of cases)
    it(c.name, async () => {
      const t = bankSync(`verve-${n++}`, `b_v${n}`, `con_v${n}`, 1, NOW - 3 * DAY);
      await t.setup();
      let now = NOW - 3 * DAY;
      for (const s of c.steps) {
        now += (s.days ?? 0) * DAY;
        t.setNow(now);
        await t.sync(
          s.added ?? [],
          (s.removed ?? []).map((id) => removal(id, 1)),
        );
      }
      await t.heal();
      const rows = await t.listed(1);
      const posted = rows.filter((r) => r.status === 'posted' && Math.abs(r.amount) === 2200);
      const want = c.name.startsWith('yesterday') ? 2 : 1;
      const info = JSON.stringify({ rows, counted: await t.counted(1), asks: await t.asks() });
      expect(posted.length, info).toBe(want);
      // Without the provider's link, a tip and another Plaid name, the pair isn't certain: "Same purchase?" asks,
      // and the pending row counts until you answer or the bank removes it (docs/payee-names.md 9.1).
      const asked = (await t.asks()).length > 0;
      const pendingLeft = rows.filter((r) => r.status === 'pending').reduce((a, r) => a + r.amount, 0);
      // A question whose pending row the bank removed stays stored but isn't shown (samePurchaseCards).
      if (pendingLeft !== 0) expect(asked, info).toBe(true);
      expect((await t.counted(1)).spent, info).toBe(-2200 * want + pendingLeft);
    });
});
