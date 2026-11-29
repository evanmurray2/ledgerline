// The store's own check of a support code (store/budget-store.ts `support`, D-124): only a locked budget, only the
// code in force for this budget, not once it runs out; each good read notes when it was used.
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '@ledgerline/bank-provider';
import type { BudgetStore } from '../../src/store/budget-store.js';
import { SUPPORT_HEADER, SUPPORT_KEY, type SupportState } from '../../src/seal/support.js';

const e = env as unknown as { BUDGET: DurableObjectNamespace<BudgetStore> };
const B = '01HSVPP0RTAAAAAAAAAAAAAAAA';
const CODE = `lls_${B}_${'C'.repeat(43)}`;
const ask = (code: string) =>
  new Request('https://ledgerline.test/api/support/links', { headers: { [SUPPORT_HEADER]: code } });

describe('a support code at the budget’s store', () => {
  it('reads only with the code in force, for a locked budget', async () => {
    const stub = e.BUDGET.get(e.BUDGET.idFromName(`support-${Math.random()}`));
    await runInDurableObject(stub, async (store, state) => {
      const sql = (q: string, ...p: unknown[]) => void state.storage.sql.exec(q, ...p);
      // Not locked, no budget yet: refused.
      expect((await store.support(ask(CODE), B)).status).toBe(401);
      sql(`INSERT INTO budget (id, name, created_at, updated_at) VALUES (?, 'B', 0, 0)`, B);
      sql(`INSERT INTO store_mark (key, at) VALUES ('sealed', 1)`);
      // Locked, but no code turned on.
      expect((await store.support(ask(CODE), B)).status).toBe(401);
      const s: SupportState = {
        hash: await sha256Hex(CODE),
        createdAt: 0,
        expiresAt: Date.now() + 60_000,
        lastUsedAt: null,
      };
      await state.storage.put(SUPPORT_KEY, s);
      // Another code, or the right code for another budget: refused.
      expect((await store.support(ask(`lls_${B}_${'D'.repeat(43)}`), B)).status).toBe(401);
      expect((await store.support(ask(CODE), '01H0THERAAAAAAAAAAAAAAAAAA')).status).toBe(401);
      expect((await state.storage.get<SupportState>(SUPPORT_KEY))?.lastUsedAt).toBeNull();
      // The code in force: the links, and the time it was used.
      const r = await store.support(ask(CODE), B);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ links: [] });
      expect((await state.storage.get<SupportState>(SUPPORT_KEY))?.lastUsedAt).toBeGreaterThan(0);
      // Run out: refused, and forgotten.
      await state.storage.put(SUPPORT_KEY, { ...s, expiresAt: Date.now() - 1 });
      expect((await store.support(ask(CODE), B)).status).toBe(401);
      expect(await state.storage.get(SUPPORT_KEY)).toBeUndefined();
    });
  });
});
