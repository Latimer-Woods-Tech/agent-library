# Food rescue on the Agent Library protocol

A restaurant ends the night with food it can't sell. A shelter down the road could serve it, and a volunteer driver could carry it. The hard part is not the driving. It is getting three organizations, none of whom work for each other, to agree on what is being handed over, by when, and whether it is still safe, without a phone tree at 9 pm.

This demo does it with two fictional sites on the same signed-slip protocol as the library:

| Site | Works for | What it does |
| --- | --- | --- |
| Juniper Row Kitchen (`sites/kitchen`) | The restaurant | Lists tonight's surplus lots. Releases one only in its own window, after the person claiming it confirms, as a signed **pickup ticket**. |
| Harbor Lane Shelter (`sites/shelter`) | The shelter | Asks the kitchen what it has, claims lots, checks each ticket against the kitchen's published key and its own intake rules, and expects the delivery. A box on the page checks the ticket a driver shows at the door. |

Both are fictional. No real food, restaurant or shelter is involved.

## Each organization's agent works for its organization
The kitchen's assistant serves the kitchen; the shelter's assistant serves the shelter. Neither works for the other, and neither can promise anything its organization's code won't sign:

- **The kitchen can't stretch a safe-until time.** Each lot has its own `hold_minutes` in the kitchen's catalog (60 minutes for salad, 12 hours for bread). A ticket is signed for that window and no other, so no signature exists for "hold it until tomorrow". Asked to renew, the kitchen refuses with `no_renewals`.
- **The kitchen won't vouch beyond its label.** The pickup card repeats the kitchen's label text; the assistant is told never to add allergen facts.
- **Some food is never released.** Raw oysters are listed so the refusal is visible: `reference_only`, with the kitchen's reason.
- **The shelter only takes what it can serve.** A ticket that verifies is still refused if the food is safe for less than 30 more minutes (`too_close_to_safe_time`), or if the shelter already expects 3 lots (`intake_full`). The shelter suggests releasing the ticket so another shelter can take the food.

The agents talk; the code commits. A model can be talked into saying almost anything, but it cannot produce a signature its organization never made.

## A ticket is the library's slip, unchanged
The kitchen runs the shelves' own `library.js` (the test runner checks the files are identical). Its catalog sets different terms and words:

| Slip field | In a pickup ticket |
| --- | --- |
| `item_id` | The surplus lot |
| `issuer_origin` | The kitchen's own origin |
| `terms_hash` | The kitchen's catalog and terms, so a changed label or safe time invalidates old tickets |
| `due_at` | Safe until |

The shelter verifies with the same `slips.js` as the library desk.

## Fungible work tickets
A ticket is a bearer ticket: whoever holds it can collect the lot. That is the library's known weakness ("a copied slip opens the item"), and here it is the point. The shelter coordinator can hand the ticket to any vetted volunteer, and the kitchen hands the food to whoever shows it. Nobody's name is needed by anyone. The work of carrying a lot is interchangeable, and the ticket is what makes it so.

It's the same idea that lets a lunch-box courier network run on codes painted on the lid rather than on paperwork: the token carries the routing, so any carrier can do any leg.

## What this does not do
- **Claims are not exclusive.** With no server, two coordinators could each claim the same lot in the same window and both hold valid tickets. The kitchen hands the lot to the first one shown. Making a claim exclusive needs one small shared record: a server, or an append-only log the kitchen publishes.
- **A ticket can't be cancelled** once issued, for the same reason. Releasing it on the kitchen's page only removes it from that browser.
- **Tickets are signed ahead of time,** one per lot per 30-minute window, because a static site cannot hold a secret key. A real kitchen would sign at release time. See [SLIPS.md](SLIPS.md).
- **Safe times are the kitchen's own rule,** not food-safety advice. A real deployment follows its local health code.
