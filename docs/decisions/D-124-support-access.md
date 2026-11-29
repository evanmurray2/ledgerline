# D-124: Support access, a code that reads the bank links' data from Plaid (Nov 29, 2026)

**Asked by the owner** (chat, Nov 29, 2026, of a posted card charge that never showed in the app: "I want you to
have a definitive answer. How can I let you have access to just my account data?", then "Lets do the support key",
choosing the app-made code over a key pair kept in a session's environment).

**Before.** Only the owner's devices could read the budget or the bank data (D-102). The server keeps no readable
bank data (claim 3), and invocation logs are off (D-112). So when a bank row went missing, nothing outside the
owner's phone could say whether Plaid had sent it: the server's logs show only that each fetch ran.

**Decision.**

1. **Settings → Support access** (whoever links banks, D-75) turns on a support code for 30 days. Turning it on needs
   a passkey check under 15 minutes old and a request signed with the budget's key (`support-on`,
   `docs/privacy-keys.md` 11), as linking a bank does: a stolen session alone can't. The code is
   `lls_<budget id>_<32 random bytes>`; the store keeps only its SHA-256 and its times, in the BudgetStore's
   Durable Object storage (no table, no migration). It is shown once. "Make a new code" replaces it; "Turn off" ends
   it at once and needs no signature.
2. **What the code reads** (`apps/worker/src/seal/support.ts`): only `GET /api/support/links` (each link's id, state,
   times and Plaid Item id, from `bank_link`) and `GET /api/support/links/:id/(item|accounts|transactions)`, which
   ask Plaid live with the link's token (`/item/get`, `/accounts/get`, `/transactions/get` for given dates) and pass
   Plaid's answer through. It comes in the `ledgerline-support-token` header, which the router accepts only for
   `GET /api/support/*` of a budget the Directory knows (`store/router.ts`); everywhere else the header counts for
   nothing. It can't read the budget (still locked), edit anything, link, repair or remove a bank, or ask for a
   fetch.
3. **Nothing Plaid answers is kept or logged.** Each read logs only which call and Plaid's status
   (`support_read`). The screen shows when the code was last used.
4. **Who holds the code.** It is for a Claude session the owner asks to look into the bank data: the owner pastes the
   code into the session environment's secure credential form, and the environment's proxy adds the header to
   requests to the app's host. The code never enters a chat or the session's own files.

**What it changes.** While a code is on, whoever holds it can read what Plaid holds for every bank link: claims 3 and
4 and the privacy policy say so. The server already held the link tokens and saw each page before sealing it
(claim 3's limit); this lets it pass Plaid's answer to the code's holder too.

No change to how money is counted.
