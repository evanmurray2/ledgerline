# D-127: A card payment category can be Overfunded (Dec 9, 2026)

**Asked by the owner** (chat, Dec 9, 2026: after D-126, Ready to Assign fell about $6,000 below $0 though the bank
accounts hold about $6,216 more than the cards owe. "I don't think cards show overfunded ever", then "2." to the
display fix, without the change to how assigned money counts against starting debt).

**Before.** A card payment row was only Covered or Short (rule 7). D-126 said a payment category funded twice (by
hand under the old rule 8, then by D-126 itself) "is Overfunded, and the extra can be moved back", but the app had no
such status and no way to see the extra: the money sat in a row that said Covered.

**Decision.**

1. A card is **Overfunded** when its payment category holds more than the card needs (rule 7's need, 0 for a card in
   credit). `extra` is the difference, less money in on the card that has no other side yet (a payment whose cash
   side hasn't arrived), which the payment category still has to pay.
2. Only the current month shows it. An earlier month's payment category is compared with today's card balance, so a
   payment made since would look like extra money there.
3. The row shows the Overfunded word and "$X more than the card needs". Needs attention lists it under Overfunded
   with a **Move $X** fix, which assigns −X to the payment category, as an Overfunded category's fix does. Undo
   works the same way.

**Not changed.** How money is counted: D-126 still funds the starting debt from Ready to Assign, and money assigned
by hand to a payment category still adds to it. Moving the extra back is the owner's choice.
