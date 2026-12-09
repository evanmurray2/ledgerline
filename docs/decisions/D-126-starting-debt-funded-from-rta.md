# D-126: A card's starting debt is funded from Ready to Assign (Dec 9, 2026)

**Asked by the owner** (chat, Dec 9, 2026: both Wells Fargo cards showed money owed "with no explanation", and Ready
to Assign looked too low; "I don't want this to happen in the future or in other budgets", then "sure thats fine with
me" to this rule, applied to the current budget too).

**Before.** Rule 8 (`docs/sync-spec.md`): a card's starting debt never touches Ready to Assign, and its payment
category starts at $0. All the cash on the first day went into Ready to Assign, though part of it was already owed on
the cards. The card showed Short until you assigned the debt by hand. When you paid an old statement, the payment
took money set aside for new purchases (rule 4), and a payment category that went below $0 came out of Ready to
Assign at month end (D-10).

On the owner's budget (start Nov 1, 2026) the cards owed $6,863.70 on day one: Autograph $1,017.04, Active Cash
$965.03, Amex $2,555.57, Atmos $2,640.16 (Plaid, read through support access, D-124). November's payments paid
October's statements. So Ready to Assign started about $6,864 too high and fell as the statements were paid, and in
December both Wells Fargo cards were Short by about their October balances.

**Decision.**

1. A card's starting debt comes out of Ready to Assign and goes into the card's payment category, at the account's
   budget start (or link), before that day's rows. The card starts covered. It shows as activity on the payment
   category, not as an assignment you made.
2. A row from before the start that came in late (D-67) moves the starting debt, the same way. A late purchase takes
   more from Ready to Assign into the payment category. A late refund gives it back as money arriving on the card does
   (rule 3, D-12, D-13): the payment category gives back what it still holds, then unbudgeted debt is paid, then the
   card is in credit; Ready to Assign gets all of it but the unbudgeted debt it paid.
3. If the cash is less than the cards owe, Ready to Assign goes below $0 and Needs attention shows it, as with an owed
   part on a card (rule 5).
4. Unbudgeted card debt (D-14's K) now holds only credit overspending forgiven at month end. Rule 10 holds word for
   word on a budget with starting debt and nothing overspent.
5. `DERIVE_VERSION` goes to 4, so every device works out the budget again from the start once. The rule applies to
   existing budgets back to their start.

**Money effect.** On the owner's budget, worked out again from Nov 1: November's Ready to Assign is $6,863.70 lower
from the first day, and the payment categories hold it. The amounts that the old rule took from Ready to Assign at
month end when a payment category went below $0 are no longer taken. Today's Ready to Assign goes down only by what
the cards still owe from before Nov 1 and that no assignment covered. The Wells Fargo cards show as covered. If money
was assigned by hand to a payment category to cover starting debt, it is now counted twice: that payment category is
Overfunded, and the extra can be moved back.

**Not changed.** A payment still counts in the month of its cash side (the Autograph payment of Nov 30 that left
Schwab on Dec 2 counts in December). With the starting debt in the payment category, the month no longer makes the
category go below $0.
