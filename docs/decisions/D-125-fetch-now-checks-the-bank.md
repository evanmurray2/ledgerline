# D-125: Fetch now also asks Plaid to check the bank (Dec 1, 2026)

**Asked by the owner** (chat, Dec 1, 2026: posted Wells Fargo Active Cash charges were missing; "can we like force
update plaid?", then "get evidence that this is free and you can call it then add it").

**Before.** `docs/design.md` ("When data updates") left out `/transactions/refresh`: Plaid's own checks, one to four
times a day, were taken as enough, and each forced check was a paid call. Fetch now only got what Plaid already had.
On Dec 1 Plaid had last heard from Wells Fargo about 35 hours earlier, so Fetch now found nothing new.

**Evidence that it is free and callable.**

- Plaid's help center, "What is the Plaid Trial plan" (read Dec 1, 2026): the Trial plan "provides free access to
  Plaid's production APIs" and includes "Transactions (including Recurring Transactions and Transactions Refresh)".
  "API calls against your existing connected Items are not capped."
- Plaid's billing docs (`plaid.com/docs/account/billing/`): Trial is "Free access, with a limit of 10 Production
  Items"; on paid plans `/transactions/refresh` is billed per request. Ledgerline is on Trial, which takes no payment
  card, so nothing can be charged. Upgrading off Trial is a separate, one-way choice the owner hasn't made.
- `/item/get` for the Wells Fargo Item lists `transactions_refresh` under `available_products`, and the Item has
  Transactions, which the endpoint needs.
- A Sandbox Item answered `/transactions/refresh` with 200 (Dec 1, 2026). Plaid's usage for the team showed 0
  `transactions-refresh` calls in November, the baseline to check against after the first real use.

**Decision.**

1. Fetch now (one link, or all) also queues a **bank check** per link (`apps/worker/src/seal/bank-check.ts`): one
   `/transactions/refresh` call with the link's token. Only links that are stamped and `ok`; not while fetching is
   paused at 70% of a daily limit.
2. **At most once an hour per link**, however often the person asks (store note `bank_check:<link id>`; no
   migration). The webhook and the 4-hour backstop never check the bank.
3. The check gives no data. When it finds news, Plaid sends `SYNC_UPDATES_AVAILABLE`, and the fetch job runs as
   before. A check that fails is logged (`bank_check`, link id and Plaid's code only) and changes nothing on the link.
4. No change to what is fetched, how money is counted, the 10 Plaid links, or the screens.

**If Ledgerline leaves Trial**, each check becomes a paid call: turn this off or ask the owner first.
