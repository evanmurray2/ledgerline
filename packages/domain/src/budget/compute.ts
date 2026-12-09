// computeBudget(): the only implementation of the Money rules and of Ready to Assign. The incremental path (start
// from a month snapshot) and the daily full recompute both call it. Rules refer to Sync spec, Money rules (exact).
import { type Cents, cents } from '../money.js';
import { type Month, addMonths, monthRange } from '../month.js';
import { type BudgetLine, lineOrder } from './lines.js';
import {
  closeCards,
  closeCategories,
  debtNow,
  indexByMonth,
  indexCategories,
  purchaseOf,
  readyToAssign,
  snapshotOf,
} from './compute-stages.js';

export type CategoryKind = 'spending' | 'saving' | 'cc_payment';

export interface BudgetCategory {
  id: string;
  kind: CategoryKind;
  /** Card account for cc_payment categories. */
  cardAccountId?: string | null;
}

export interface Assignment {
  categoryId: string;
  month: Month;
  amount: Cents;
}

/** A card purchase's funding, kept for the refunds that link to it. */
export interface Funded {
  /** Purchase amount (positive). */
  x: number;
  /** Funded part, including any credit overspending the category covered by month end. */
  f: number;
  /** Part forgiven at month end as credit overspending (new card debt). */
  forgiven: number;
  /** How much of f and of forgiven later refunds have taken back. */
  refundedFunded: number;
  refundedForgiven: number;
  month: Month;
  card: string;
}

/** Carry-forward state at the end of a month (after month-end processing). */
export interface MonthSnapshot {
  month: Month;
  /** Available carried into the next month, per non-payment category. */
  carry: Record<string, number>;
  /** Card payment category available carried into the next month, per card account. */
  pay: Record<string, number>;
  /** Running Ready to Assign components through this month. */
  cum: { inflows: number; owed: number; assigned: number; uncovered: number };
  /** Unbudgeted card debt per card account at the end of this month. */
  unbudgeted?: Record<string, number>;
  /**
   * Card credit balance per card account that a category or RTA already holds (refunds and credits beyond what
   * the card owed). Spending it moves nothing to the payment category (decisions.md D-25).
   */
  credit?: Record<string, number>;
  /** Funding of card purchases that refunds may link to later. */
  funded: Record<string, Funded>;
}

export interface CategoryCell {
  assigned: Cents;
  /** Net activity this month (inflows minus outflows and close-outs). */
  activity: Cents;
  /** Outflows this month, positive (cash and card, your share only). */
  spent: Cents;
  /** Available at the end of the month, before month-end resets (what the month view shows). */
  available: Cents;
  /** Credit overspending left at month end, by card account (rule 2). */
  creditOverspent: Record<string, Cents>;
  /** Cash overspending at month end (rule 6). */
  cashOverspent: Cents;
}

export interface CardCell {
  assigned: Cents;
  activity: Cents;
  /** Payment category available at month end, before a negative balance is moved to RTA (rule 6). */
  available: Cents;
}

export interface MonthResult {
  month: Month;
  categories: Record<string, CategoryCell>;
  /** Keyed by card account id. */
  cards: Record<string, CardCell>;
  inflows: Cents;
  owed: Cents;
  uncovered: Cents;
  snapshot: MonthSnapshot;
}

export interface ComputeInput {
  startMonth: Month;
  /** Today's month in the budget's time zone. */
  currentMonth: Month;
  categories: readonly BudgetCategory[];
  /** Assignments for months >= the first computed month. */
  assignments: readonly Assignment[];
  /** Lines for months >= the first computed month, in any order. */
  lines: readonly BudgetLine[];
  /** Start from the snapshot at the end of the month before the first computed month. */
  snapshot?: MonthSnapshot;
  /** Compute through at least this month (e.g. a future month being viewed). */
  through?: Month;
  /**
   * Purchases that refunds link to (txn_link refund_of), each named by its first line id (`<txn key>:0`). The
   * funding of every line of those purchases is kept in month snapshots; when omitted, every card purchase is
   * kept (fine for tests and full recomputes).
   */
  refundTargets?: ReadonlySet<string>;
  /**
   * Stop after this month even if later months have data (a chunk of a long recompute). When it is before the
   * current month the result's RTA is not meaningful; callers keep the cached figure until the last chunk.
   */
  until?: Month;
}

export interface RtaParts {
  /** RTA inflows with a budget month up to the current month. */
  inflows: Cents;
  /** Owed parts of outflows up to the current month (rule 5, Reimbursement links). */
  owed: Cents;
  /** Everything assigned in every month, future months included. */
  assigned: Cents;
  /** Cash overspending left uncovered at the end of each past month (rule 6). */
  uncovered: Cents;
}

export interface ComputeResult {
  from: Month;
  through: Month;
  months: MonthResult[];
  rta: Cents;
  rtaParts: RtaParts;
  /** Unbudgeted card debt per card account as of now (current month, before its month end). */
  unbudgetedCardDebt: Record<string, Cents>;
}

export function emptySnapshot(month: Month): MonthSnapshot {
  return {
    month,
    carry: {},
    pay: {},
    cum: { inflows: 0, owed: 0, assigned: 0, uncovered: 0 },
    unbudgeted: {},
    credit: {},
    funded: {},
  };
}

/** An unfunded part of a card purchase this month (credit overspending until it is funded). */
export interface Chunk {
  line: string;
  card: string;
  amount: number;
}

export { purchaseOf };

export function computeBudget(input: ComputeInput): ComputeResult {
  const { currentMonth, startMonth } = input;
  const from = input.snapshot ? addMonths(input.snapshot.month, 1) : startMonth;
  if (input.snapshot && input.snapshot.month >= currentMonth) {
    // RTA subtracts overspending of months before the current one, so recompute from at least the current month.
    throw new RangeError('computeBudget: the snapshot must be from a month before the current month');
  }
  const prev = input.snapshot ?? emptySnapshot(addMonths(startMonth, -1));

  const { payCatToCard, nonPay, cardIds } = indexCategories(input.categories);
  const { through, asgByMonth, linesByMonth } = indexByMonth(input, from, cardIds);

  const carry = new Map<string, number>(Object.entries(prev.carry));
  const pay = new Map<string, number>(Object.entries(prev.pay));
  const funded = new Map<string, Funded>(Object.entries(prev.funded).map(([k, v]) => [k, { ...v }]));
  // Each purchase's funded lines, in line order, so a refund can give back the funded part of all of them.
  const fundedLines = new Map<string, string[]>();
  const noteFunded = (lineId: string) => {
    const key = purchaseOf(lineId);
    const ids = fundedLines.get(key) ?? [];
    if (!ids.includes(lineId)) ids.push(lineId);
    ids.sort((a, b) => Number(a.slice(a.lastIndexOf(':') + 1)) - Number(b.slice(b.lastIndexOf(':') + 1)));
    fundedLines.set(key, ids);
  };
  for (const k of funded.keys()) noteFunded(k);
  const cum = { ...prev.cum };
  // Unbudgeted card debt per card (see identity.ts): credit overspending forgiven at month end, minus assignments to
  // the payment category, minus negative payment balances moved to RTA. Starting debt is no longer part of it (D-126).
  const K = new Map<string, number>(Object.entries(prev.unbudgeted ?? {}));
  const Cr = new Map<string, number>(Object.entries(prev.credit ?? {}));
  /** Use up to `x` of a card's credit balance; returns the part it paid. */
  const useCredit = (card: string, x: number): number => {
    const c = Cr.get(card) ?? 0;
    const t = Math.min(x, c);
    if (t > 0) Cr.set(card, c - t);
    return t;
  };
  const addCredit = (card: string, x: number) => {
    if (x > 0) Cr.set(card, (Cr.get(card) ?? 0) + x);
  };
  let kAtCurrent: Record<string, number> | null = null;
  // RTA components as of the current month, captured while walking forward.
  let inflowsAtCurrent = 0;
  let owedAtCurrent = 0;
  let uncoveredBeforeCurrent = 0;

  const months: MonthResult[] = [];
  for (const m of monthRange(from, through)) {
    const asg = asgByMonth.get(m);
    const A = new Map<string, number>();
    const assignedC = new Map<string, number>();
    const act = new Map<string, number>();
    const spent = new Map<string, number>();
    for (const id of nonPay) {
      const a = asg?.get(id) ?? 0;
      assignedC.set(id, a);
      A.set(id, (carry.get(id) ?? 0) + a);
    }
    const P = new Map<string, number>();
    const cardAsg = new Map<string, number>();
    const cardAct = new Map<string, number>();
    for (const card of cardIds) P.set(card, pay.get(card) ?? 0);
    if (asg) {
      for (const [catId, amt] of asg) {
        const card = payCatToCard.get(catId);
        if (card !== undefined) {
          P.set(card, (P.get(card) ?? 0) + amt);
          cardAsg.set(card, (cardAsg.get(card) ?? 0) + amt);
          K.set(card, (K.get(card) ?? 0) - amt);
        } else if (!A.has(catId)) {
          // Assignment to a category not in the list (archived or deleted): still counted.
          A.set(catId, (carry.get(catId) ?? 0) + amt);
          assignedC.set(catId, amt);
        }
      }
    }
    let monthAssigned = 0;
    if (asg) for (const v of asg.values()) monthAssigned += v;

    const chunks = new Map<string, Chunk[]>();
    /**
     * Money arriving on a card pays off its unbudgeted debt before anything else gets it (decisions.md D-12):
     * first unfunded purchases on that card this month in categories other than `except` (which covers their
     * overspending, so it isn't forgiven at month end as debt the card no longer has), then debt from earlier
     * months (forgiven overspending or starting debt not yet assigned), which was never taken from any category.
     * Returns how much of `amount` it used.
     */
    const payUnbudgeted = (card: string, amount: number, except: string | null): number => {
      let rest = amount;
      for (const [oc, oarr] of chunks) {
        if (oc === except) continue;
        for (let i = oarr.length - 1; i >= 0 && rest > 0; i--) {
          const k = oarr[i]!;
          if (k.card !== card) continue;
          const t = Math.min(rest, k.amount);
          if (t <= 0) continue;
          k.amount -= t;
          rest -= t;
          A.set(oc, (A.get(oc) ?? carry.get(oc) ?? 0) + t);
          act.set(oc, (act.get(oc) ?? 0) + t);
        }
      }
      const k0 = Math.min(rest, Math.max(K.get(card) ?? 0, 0));
      if (k0 > 0) K.set(card, (K.get(card) ?? 0) - k0);
      return amount - rest + k0;
    };
    let inflows = 0;
    let owed = 0;
    const lines = (linesByMonth.get(m) ?? []).sort(lineOrder);
    for (const l of lines) {
      switch (l.kind) {
        case 'rta':
          inflows += l.amount;
          if (l.card && l.amount > 0) {
            // A statement credit or other RTA inflow on a card gives back what the payment category held for the
            // debt it erased, as an unlinked refund does (rule 3, rule 7; decisions.md D-13).
            const Pv = P.get(l.accountId) ?? 0;
            const g = Math.min(l.amount, Math.max(Pv, 0));
            P.set(l.accountId, Pv - g);
            cardAct.set(l.accountId, (cardAct.get(l.accountId) ?? 0) - g);
            // Beyond that, it pays off the card's unbudgeted debt first, as a refund does (D-12); RTA gets the rest.
            const used = payUnbudgeted(l.accountId, l.amount - g, null);
            inflows -= used;
            // Anything beyond that leaves the card in credit, which RTA now holds.
            addCredit(l.accountId, l.amount - g - used);
          }
          break;
        case 'debt': {
          // Rule 8 as D-126 changed it: a card's starting debt comes out of RTA and goes into its payment category,
          // so the card starts covered and paying an old statement never takes money set aside for new purchases.
          const card = l.cardAccountId;
          if (l.amount >= 0) {
            inflows -= l.amount;
            P.set(card, (P.get(card) ?? 0) + l.amount);
            cardAct.set(card, (cardAct.get(card) ?? 0) + l.amount);
          } else {
            // Less starting debt (a late refund from before the start): undone like money arriving on the card. The
            // payment category gives back what it still holds, then unbudgeted debt is paid, then the card is in
            // credit; RTA gets all of it but the unbudgeted debt it paid.
            const x = -l.amount;
            const Pv = P.get(card) ?? 0;
            const g = Math.min(x, Math.max(Pv, 0));
            P.set(card, Pv - g);
            cardAct.set(card, (cardAct.get(card) ?? 0) - g);
            const used = payUnbudgeted(card, x - g, null);
            inflows += x - used;
            addCredit(card, x - g - used);
          }
          break;
        }
        case 'owed': {
          owed += l.amount;
          if (l.card) {
            // Rule 5: moved to the card's payment category in full, not capped by what RTA holds, except any part
            // the card's credit balance paid (D-25).
            const toP = l.amount - useCredit(l.accountId, l.amount);
            P.set(l.accountId, (P.get(l.accountId) ?? 0) + toP);
            cardAct.set(l.accountId, (cardAct.get(l.accountId) ?? 0) + toP);
          }
          break;
        }
        case 'close': {
          // Rule 11: charge the original category in this month and give RTA the same amount back. An undo in a later
          // month (D-80) is the same line with a negative amount: the category gets it back and RTA gives it up.
          A.set(l.categoryId, (A.get(l.categoryId) ?? carry.get(l.categoryId) ?? 0) - l.amount);
          act.set(l.categoryId, (act.get(l.categoryId) ?? 0) - l.amount);
          spent.set(l.categoryId, (spent.get(l.categoryId) ?? 0) + l.amount);
          inflows += l.amount;
          break;
        }
        case 'payment': {
          // Rule 4: a transfer; P −= amount. No category is involved.
          P.set(l.cardAccountId, (P.get(l.cardAccountId) ?? 0) - l.amount);
          cardAct.set(l.cardAccountId, (cardAct.get(l.cardAccountId) ?? 0) - l.amount);
          break;
        }
        case 'cat': {
          const c = l.categoryId;
          let a = A.get(c) ?? carry.get(c) ?? 0;
          act.set(c, (act.get(c) ?? 0) + l.amount);
          if (l.amount < 0) {
            const x = -l.amount;
            spent.set(c, (spent.get(c) ?? 0) + x);
            if (!l.card) {
              a -= x; // rule 1
            } else {
              // A card credit balance pays first, like cash: nothing for that part goes to the payment category
              // and it can't become credit overspending (decisions.md D-25).
              const cr = useCredit(l.accountId, x);
              a -= cr;
              const xc = x - cr;
              // Rule 2: funded f = clamp(A, 0, x); A −= x; P += f; the rest is credit overspending.
              const f = Math.min(Math.max(a, 0), xc);
              a -= xc;
              P.set(l.accountId, (P.get(l.accountId) ?? 0) + f);
              cardAct.set(l.accountId, (cardAct.get(l.accountId) ?? 0) + f);
              if (xc - f > 0) {
                let arr = chunks.get(c);
                if (!arr) chunks.set(c, (arr = []));
                arr.push({ line: l.id, card: l.accountId, amount: xc - f });
              }
              if (!input.refundTargets || input.refundTargets.has(purchaseOf(l.id))) {
                noteFunded(l.id);
                funded.set(l.id, {
                  x,
                  f,
                  forgiven: 0,
                  refundedFunded: 0,
                  refundedForgiven: 0,
                  month: m,
                  card: l.accountId,
                });
              }
            }
          } else if (l.amount > 0) {
            const r = l.amount;
            const aOld = a;
            // Money in that pays debt rather than adding cash: it never reaches the category (decisions.md D-12).
            let h = 0;
            if (l.card) {
              // Rule 3: card refund. P gives back what it had set aside for the purchase.
              const card = l.accountId;
              // g is the funded part of the whole linked purchase, every line of a split one, not yet given back.
              const ps = l.refundOf
                ? (fundedLines.get(purchaseOf(l.refundOf)) ?? []).map((id) => funded.get(id)!).filter(Boolean)
                : [];
              const p = ps.length ? ps : undefined;
              const Pv = P.get(card) ?? 0;
              const left = ps.reduce((t, x) => t + x.f - x.refundedFunded, 0);
              const g = p ? Math.min(r, left) : Math.min(r, Math.max(Pv, 0));
              let gl = g;
              for (const x of ps) {
                const t = Math.min(gl, x.f - x.refundedFunded);
                x.refundedFunded += t;
                gl -= t;
              }
              P.set(card, Pv - g);
              cardAct.set(card, (cardAct.get(card) ?? 0) - g);
              let rest = r - g;
              // The refund cancels this category's unfunded purchases on the same card this month, the linked
              // one first (D-19), so they no longer count in the credit/cash split at month end.
              const arr = chunks.get(c);
              if (arr) {
                const linked = l.refundOf ? purchaseOf(l.refundOf) : undefined;
                const own = linked ? arr.filter((k) => purchaseOf(k.line) === linked) : [];
                const order = [...own, ...arr.filter((k) => !own.includes(k) && k.card === card).reverse()];
                for (const k of order) {
                  if (rest <= 0) break;
                  const t = Math.min(rest, k.amount);
                  k.amount -= t;
                  rest -= t;
                }
              }
              // What is left first pays off the card's unbudgeted debt, so this category doesn't get that part.
              const forgivenBefore = K.get(card) ?? 0;
              h = payUnbudgeted(card, rest, c);
              if (p) {
                let k0 = Math.max(forgivenBefore, 0) - Math.max(K.get(card) ?? 0, 0);
                for (const x of ps) {
                  const t = Math.min(k0, x.forgiven - x.refundedForgiven);
                  x.refundedForgiven += t;
                  k0 -= t;
                }
              }
              rest -= h;
              // A linked refund of a purchase whose forgiven debt you later assigned money to: the payment
              // category gives that back too, as for an unlinked refund.
              const P2 = P.get(card) ?? 0;
              const g2 = Math.min(rest, Math.max(P2, 0));
              if (g2 > 0) {
                P.set(card, P2 - g2);
                cardAct.set(card, (cardAct.get(card) ?? 0) - g2);
              }
              // Anything beyond that leaves the card in credit, which this category now holds (D-25).
              addCredit(card, rest - g2);
            }
            spent.set(c, (spent.get(c) ?? 0) - (r - h));
            act.set(c, (act.get(c) ?? 0) - h);
            a += r - h;
            // Money that brings the category back up funds its unfunded card purchases from earlier this month,
            // as an assignment would (D-17): the card's payment category gets it (decisions.md D-11). Overspending
            // counts as credit first, as at month end.
            const arr = chunks.get(c);
            if (arr) {
              let co = 0;
              for (const k of arr) co += k.amount;
              // co is after any cancellation above, so credit overspending before vs after this inflow:
              let u = Math.min(Math.max(-aOld, 0), co) - Math.min(Math.max(-a, 0), co);
              for (const k of arr) {
                if (u <= 0) break;
                const t = Math.min(u, k.amount);
                if (t <= 0) continue;
                k.amount -= t;
                u -= t;
                P.set(k.card, (P.get(k.card) ?? 0) + t);
                cardAct.set(k.card, (cardAct.get(k.card) ?? 0) + t);
                const fd = funded.get(k.line);
                if (fd) fd.f += t;
              }
            }
          }
          A.set(c, a);
          break;
        }
      }
    }

    if (m === currentMonth) kAtCurrent = Object.fromEntries(K);

    // Month end (rule 6 and rule 2's reset).
    const catEnd = closeCategories({ A, chunks, assignedC, act, spent }, { K, funded, carry });
    const cardEnd = closeCards({ cardIds, P, cardAsg, cardAct }, { K, pay });
    const categories = catEnd.categories;
    const cards = cardEnd.cards;
    const uncovered = catEnd.uncovered + cardEnd.uncovered;

    if (m === currentMonth) uncoveredBeforeCurrent = cum.uncovered;
    cum.inflows += inflows;
    cum.owed += owed;
    cum.assigned += monthAssigned;
    cum.uncovered += uncovered;
    if (m === currentMonth) {
      inflowsAtCurrent = cum.inflows;
      owedAtCurrent = cum.owed;
    }

    months.push({
      month: m,
      categories,
      cards,
      inflows: cents(inflows),
      owed: cents(owed),
      uncovered: cents(uncovered),
      snapshot: snapshotOf(m, { carry, pay, cum, K, Cr, funded }, input.refundTargets),
    });
  }

  const rtaParts: RtaParts = {
    inflows: cents(inflowsAtCurrent),
    owed: cents(owedAtCurrent),
    assigned: cents(cum.assigned),
    uncovered: cents(uncoveredBeforeCurrent),
  };
  const rta = readyToAssign(rtaParts);
  const unbudgetedCardDebt = debtNow(cardIds, kAtCurrent ?? Object.fromEntries(K));
  return { from, through, months, rta, rtaParts, unbudgetedCardDebt };
}
