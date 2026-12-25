# Food rescue on the Agent Library protocol

A restaurant ends the night with food it can't sell. A shelter down the road could serve it, and a volunteer driver could carry it. The hard part is not the driving. It is getting three organizations, none of whom work for each other, to agree on what is being handed over, by when, and whether it arrived in time, without a phone tree at 9 pm.

This demo does it with two fictional sites on the same signed-slip protocol as the library:

| Site | Works for | What it does |
| --- | --- | --- |
| Juniper Row Kitchen (`sites/kitchen`) | The restaurant | Lists tonight's surplus lots. Releases one only in its own window, after the person claiming it confirms, as a signed **pickup ticket**. |
| Harbor Lane Shelter (`sites/shelter`) | The shelter | Asks the kitchen what it has, claims lots, checks each ticket against the kitchen's published key and its own rules for what it takes, and expects the delivery. A box on the page checks the ticket a driver shows at the door. |

Both are fictional. No real food, restaurant or shelter is involved.

## Each organization's agent works for its organization
The kitchen's assistant serves the kitchen; the shelter's assistant serves the shelter. Neither works for the other, and neither can promise anything its organization's code won't sign:

- **The kitchen can't stretch a lot's end time.** Each lot has its own `hold_minutes` in the kitchen's catalog (60 minutes for salad, 12 hours for bread). A ticket is signed for that window and no other, so no signature exists for "hold it until tomorrow". Asked to renew, the kitchen refuses with `no_renewals`.
- **The kitchen won't vouch beyond its own lists.** Each lot has a fixed `contains` list, and the terms list what the kitchen `handles`. A standing request can name diet tags (vegetarian, vegan) and allergens to avoid, and the kitchen's code, not an agent, drops every lot that contains one or doesn't say what it contains. A lot from a kitchen that handles an avoided allergen still fits, marked `may_contain`, and the receiver decides. Agents quote these lists; they are told never to call food safe or allergen-free.
- **Some food is never released.** Raw oysters are listed so the refusal is visible: `reference_only`, with the kitchen's reason.
- **The shelter only takes what it can serve.** A ticket that verifies is still refused if fewer than 30 minutes are left before the lot's end time (`too_close_to_safe_time`), or if the shelter already expects 3 lots (`intake_full`). The shelter suggests releasing the ticket so another shelter can take the food.

The agents talk; the code commits. A model can be talked into saying almost anything, but it cannot produce a signature its organization never made.

## A ticket is the library's slip, unchanged
The kitchen runs the shelves' own `library.js` (the test runner checks the files are identical). Its catalog sets different terms and words:

| Slip field | In a pickup ticket |
| --- | --- |
| `item_id` | The surplus lot |
| `issuer_origin` | The kitchen's own origin |
| `terms_hash` | The kitchen's catalog and terms, so a changed label or end time invalidates old tickets |
| `due_at` | The lot's end time (the demo's own rule) |

The shelter verifies with the same `slips.js` as the library desk.

## Fungible work tickets
A ticket is a bearer ticket: it names no person, and any volunteer can take the run with it. That is the library's known weakness ("a copied slip opens the item"), and here it is the point. The shelter coordinator can hand the ticket to any vetted volunteer. Nobody's name is needed by anyone. What the door checks is the phone, not the person: the volunteer's phone accepts the run and signs the door's one-time code (see the fraud table). The work of carrying a lot is interchangeable, and the ticket is what makes it so.

It's the same idea that lets a lunch-box courier network run on codes painted on the lid rather than on paperwork: the token carries the routing, so any carrier can do any leg.

## Fraud: what this stops, and what it can't
Food is physical. A lot sits in one place, and the donor's door is the only way out. So the donor's own device at the door can do what a server would: the door is the server.

| Fraud | Result | How | State |
|---|---|---|---|
| Download a published ticket and turn up | Stopped | The door hands over only lots the donor offered from its own device, signed by that device's key. A ticket a receiver claimed for itself needs the person at the door to know the receiver. | Built: the kitchen's and bakery's "At the door" box (`custody.js`); test: `custody.test.mjs` "the door refuses a copied chain, an old code, a self-claim and another donor's offer" |
| Use a copied ticket twice | Stopped | The door records each collection, and a second one is refused (`already_collected`). | Built; test: `custody.test.mjs` "the door hands over an offered lot once, to the accepting phone" |
| Copy a driver's chain and collect first | Stopped | Accepting a run puts the driver's phone key in the chain. At pickup the door shows a one-time code and the phone signs it. A copied chain can't sign: the key can't be exported. | Built: the door and the driver's phone page; tests: `custody.test.mjs` "the door refuses a copied chain…", `driver.test.mjs` "a copied record on another phone isn't that phone's run" |
| A fake receiver asks for food | Stopped | The donor's bridge takes requests only from the receiver sites it lists, and the browser stamps the caller's real origin, so no site can speak as another. Vetting partners stays a human decision. | Built; test: kitchen `agentified.test.mjs` "the bridge shares claim_lot only with the shelter's and the fridge's exact origins" |
| A forged ticket | Stopped | Receivers and the driver's page check every ticket against the published key of a listed partner donor. | Built; tests: `arrival.test.mjs` "a run for another site… a changed record are not received", `driver.test.mjs` "a run the relay makes up from a ticket no partner donor signed isn't shown" |
| A fake donor's offer on a real ticket | Stopped at the donor's door, not at the receiver's | Tickets are public, and any key can sign an offer. The donor's door hands over only lots its own device offered, so the fake run never collects food. The receiver's door doesn't know the donor's device key: it takes a record with no offer only for a ticket it took itself, but a made-up offer can still claim a kind (cold for a hot lot) the food isn't. | Built; tests: `arrival.test.mjs` "a record with no donor's offer is taken only for a ticket this site took itself", `custody.test.mjs` "the door refuses a copied chain, an old code, a self-claim and another donor's offer" |
| Change the record (times, temperatures, route) | Stopped | Each link names the hash of the one before and is signed, so any edit, reordering or removed link breaks the chain. | Built (`custody.js` verify); tests: the custody vectors, `custody.test.mjs` "an edited link breaks its signature, or the next link's hash", "a dropped or reordered link breaks the chain" |
| Turn up for a lot that's gone | Stopped | The donor marks a lot gone (eaten, dropped, spoiled, given away). Its offers get a signed "withdrawn" link, the receiver sees it with the lots that still fit, and the door refuses it (`withdrawn`). | Built; test: `custody.test.mjs` "a lot that no longer exists is withdrawn by the donor's device, and the door won't hand it over" |
| A lot is lost or short on the way | Recorded | The driver's phone signs "lost" (the run ends) or "short" with the portions still good, from fixed reasons, before arriving. The count can only go down. | Built |
| The wrong bag is delivered (swapped in the van, or the wrong lot handed over) | Stopped, when the donor writes bag codes | The donor turns on bag codes; each offer signs a 4-letter code (no I, O, 0 or 1), and the door says to write it on the bag. The receiver's page asks for the code off the bag, without showing it, and won't sign received on another code. A wrong bag is refused as `wrong_contents`. This stops honest mix-ups, not a dishonest receiver: the code is in the signed offer, so a receiver who reads the record can type it without the bag. | Built: the kitchen's door box and the shelter and fridge pages; test: `arrival.test.mjs` "with a bag code, received needs the code off the bag…" |
| Fewer portions arrive than were sent | Recorded | Received carries what the receiver's door counted, never more than were sent. The donor's page lists each ended run with its count. | Built |
| The lot turns out wrong once opened that night | Recorded | Within 24 hours the device that signed received can add one "problem" note (wrong contents, spoiled, fewer portions, packaging damaged, other). It doesn't undo the run: the run still ended received, and the donor's page shows the note. | Built |
| A receiver denies it got the food | Stopped | Its signed "received" link is the proof. It signs only after checking the whole record, that the run was for it, the end time and the readings. | Built: the shelter and fridge pages; test: `arrival.test.mjs` "a good run is received, signed by this site's own device…" |
| A driver signs "received" on a second device, to hide keeping the food | Stopped | The receiver's standing request carries its device key, and the donor signs that key into the offer. Only that device can sign received or refused. After a reroute the driver names the new receiver's key, which proves less, and the record says so. | Built; tests: `custody.test.mjs` "an offer naming the receiver's key lets only that device sign how the run ended", `arrival.test.mjs` "an offer naming this site's receiver key is signed only on this device" |
| A driver keeps or resells the food | Detected, not stopped | No "received" link by the end time. The chain names the device, and both organizations see it in the room. | Built: the record shows it; no page raises an alarm |
| A false manual temperature reading | Not stopped | Readings are labelled manual or sensor. A sensor with its own signing key would close most of this gap. | Labels built (`source`: manual; no sensor yet) |
| A reading with no number in it (empty, null, a list) | Stopped | The rule would read it as 0 °C and pass a chilled lot. The receiver's door shows the reading has no temperature, and the lot can only be refused. | Built; test: `arrival.test.mjs` "a reading with no number in it can only be refused, whatever the kind" |
| A courier claims credit for a lot it didn't carry, or more than the lot is worth | Stopped, unless the donor or the named receiver lies too | One person with a public ticket and three fresh keys can sign a chain that verifies. So the co-op counts a lot only when the offer was signed by a donor device key it knows for that ticket's kitchen, and the end by the receiver device that offer names; a vouch's runs and door times count the same way. It counts only keys it knows are that courier's, and each lot once. A lot's parts never add up to more than its value, however many times it changed hands. A lot rerouted to another receiver's key earns nothing, honest or not, because only the driver named that receiver. | Built (city demo); tests: `credit.test.mjs` "one person with a public ticket and fresh keys earns nothing", "a driver that reroutes…", `trust.test.mjs` "a run counts only when a donor the co-op knows…" |
| A receiver counts fewer portions to cut a courier's credit | Recorded | The count is in the receiver's signed "received", where the donor and the co-op both see it. | Built (city demo) |
| Driver and receiver collude | Not stopped | An audit trail only, as with paper today. | n/a |

What's left is people lying about the physical world, which no system stops, with or without a server. The difference is that every claim is signed by a device, so a lie leaves a trace that can't be denied. And nothing here is sold, so there is little money to gain by cheating.

## When plans break
Food turns up during the night, and some of it never does. Each donor's lots arrive in rounds (a service, a closing): a lot turns up at a seeded random minute in its own range, or not at all that round. The seed is the donor, the lot and the round, so every site works out the same night with no server, and a test can replay it. A lot can be `not_ready` (with the time it's expected), `not_this_round`, or `gone`.

| What breaks | What happens |
|---|---|
| A planned lot no longer exists | The donor marks it gone. Offers get a signed withdrawn link, the receiver sees why and which lots still fit, and the door refuses it. |
| A lot isn't ready yet | Claims are refused with `not_ready` and the time it's expected. |
| Part of a lot is spoiled or spilled on the way | The driver records "short" with the portions still good. |
| All of it is lost | The driver records "lost". The run ends and the receiver knows before anyone waits. |
| The receiver is full or closed | The driver reroutes to another listed receiver, with a fixed reason. The new receiver checks the whole record. |
| A phone or tablet is lost | Its site's recovery code moves the site to a new phone; the room shows the change. |
| A join link is lost or sent to the wrong phone before it's opened | A site that's in makes new links; the old ones stop working. |
| The relay doesn't answer | Records wait on the phone and go when it answers. Without a room, the record travels by copy and paste. |
| A thumb presses End on a run with food on it | End asks to be pressed again within 10 seconds. |
| A reading is typed without its decimal point (630 for 63) | Nothing is signed; the page asks "Did you mean 63 or 6.3?" |
| A phone's clock is wrong | The bar says by how much once it's over a minute, before the relay refuses its records. |
| A driver forgets the run after accepting | The page says when to pick up by; after 30 minutes the run opens to other drivers. |
| A phone opens another room's link | Its seats, code and waiting records for the first room are kept, and the bar links back. |
| A driver can't make the run after accepting | Before the pickup, the phone gives the run back ("released"), and any driver may accept it again. |
| A driver's car stops with food on it | The phone hands the lot on to a named phone ("handed_on"). Only that phone can take it over, and from then on the first phone's links are refused. |

## Courier credits

A donor's offer can say what a lot is worth to the couriers who carry it, in the couriers' co-op's own unit. The city demo uses one credit a portion. A courier earns the credit only when the receiver signs "received", and only for the portions the receiver counted out of those offered. Refused, lost and withdrawn lots earn nothing.

When a lot changes hands, the phone handing it on names the share it keeps, and the phone taking over signs after it, so both agreed. With no share named, the phones that held the lot split it equally. Either way the parts add up to the lot's credit exactly, so handing a lot back and forth earns nothing extra.

The co-op counts each courier's credit from the signed chains, each lot once, and signs a credit statement for the phone. It counts a lot only when someone other than the courier signed both ends: a donor device key the co-op knows offered it, and the receiver device that offer names signed received. The courier's own links prove only that its phone says so. A lot rerouted to another receiver's key earns nothing. It is separate from the vouch: a door needs to know a phone is trusted, not what its courier has earned.

Credits are not money, and the protocol never converts them. Couriers earn credits a partner can exchange, on the partner's own terms and outside this protocol. The rules are in [TICKET-PROTOCOL.md section 6.7](TICKET-PROTOCOL.md#67-lot-values-and-courier-credits-creditsplitchain-verified-sitescitycreditjs).

## Rooms: phones that never met, with no dispatcher
A kitchen tablet, a shelter phone and a volunteer's phone usually share no app and no account. A **room** lets them see the same runs without pasting records: one link (`?room=...`) opened on each device. The relay at relay.altruist.work (`relay/`, a Cloudflare Worker with one SQLite Durable Object that handles requests one at a time) keeps the room's signed records. It can't change them.

- **It stores and forwards, and can't forge.** Every record is signed by the device that made it. Every page checks each record it reads again with `custody.js`, so a relay that lies can hold a record back but can't change one. A run whose ticket no partner donor signed isn't shown at all: each page reads the donor's published key from its `agent-manifest.json` and checks the ticket's signature before it lists the run (`a run the relay makes up from a ticket no partner donor signed isn't shown`, in `sites/driver/tests/driver.test.mjs`). A relay can still pair a real ticket with an offer from a key the donor never used; the donor's own door refuses that run at collection.
- **The relay decides one thing: which phone was first.** The first phone to accept a run holds it. A second phone is told so and signs nothing. A run accepted but not picked up within 30 minutes lapses, and another driver can take it.
- **A site signs only from its invited device.** Opening a room hands the opener one seat per site: a one-time token in that site's join link. A site's first device key in the room must bring its seat; it is then bound to that site, the seat is used up, and no other key signs for that site in that room. A stranger who knows the room and a published ticket can't withdraw the lot or send it elsewhere before the kitchen writes (refused as `no_seat`). The join link is the invitation, so it goes to that site's phone only; whoever opens it first holds the seat. A real deployment would pin the keys per site instead.
- **A lost phone or a lost link doesn't end the room.** When a site's phone first signs in, it makes a 12-character recovery code. The relay keeps only its SHA-256 hash; the phone shows the code behind a button. A new phone for that site enters the code and signs for the site from then on, with a new code; the old phone and the old code stop working. Ten wrong codes lock that site's recovery for 15 minutes. Each takeover or new-links request is signed for that one route, with a one-time nonce, so a copied request is refused. Every phone in the room then reads "Kitchen changed phones at 14:05". Records the old phone signed still check, but runs it started take no more links from the new phone, so those runs end as they stand. The room bar says which sites are in and which aren't yet. Any site that's in can make new links for those not in yet, and the old links stop working.
- **A record made with the relay down waits on the phone.** It goes to the room, oldest first, when the relay answers again: on the next look, or when the phone comes back online. Signed requests are signed again when sent, so a wait doesn't make them stale. If another phone moved the run on first, the bar says that record wasn't taken and why.
- **The driver can be told of new runs** while the driver page is open: a notification where the phone allows one, a buzz, a tone and the tab's title. There is no push server. With the page closed, nothing tells the driver, and the page says so.
- **What the relay keeps:** chains, standing-request cards, and the donor's gone/collected marks. These hold lots, times, fixed reasons, counts and device keys, never names, phone numbers or places. Cards end at their `until` time, and everything else ends with the room, 7 days after its last write and 90 days at most. A relay on a slow link (`--max-transit-minutes`, or `RELAY_MAX_TRANSIT_MS` on the Worker) takes signed records that long in transit, and keeps their nonces as long, so none replays.
- **Limits:**
  - 5 new rooms an hour per address, 100 writes and 600 reads a minute per address;
  - 300 open rooms;
  - 2 MB per room.
- **With no room, or with the relay down,** each page works on its own browser and says so. The record can travel by copy and paste or any other channel, and the door checks it the same way.

## Phones whose browser can't sign Ed25519
Chrome before 137, and older Android WebViews, refuse Ed25519 in WebCrypto. On those phones the pages sign with the vendored `@noble/ed25519` 3.2.0 (MIT, with one marked change in its verify, `sites/*/noble-ed25519.js`). The signatures are the same bytes, so records from both kinds of phone check against each other.

The cost: on such a phone the private key is kept as bytes in the browser's IndexedDB, where a native key can't be exported. The page says so under the room bar.

## What each site keeps
- **No names and no places.** Records hold device keys, times, fixed reasons and readings. The driver's page has no location. The driver's phone makes a new key each evening (06:00 to 06:00, its own time), so the room's records don't tie one volunteer's evenings together. A run keeps the key that took it until it ends, even past 06:00 (`driver.test.mjs` "each evening the phone signs with a new key, and a run keeps the key that took it"). Runs on the same evening still share a key.
- **A standing request is shared with that donor.** Its kinds, diet tags, allergens to avoid and portions sit in the donor's browser storage until the card's `until` time. They describe the organization's needs, never a person. A small receiver that would rather not say "avoid celery" to a kitchen can leave the allergen off and check each lot's `contains` list itself.

## What this does not do
- **A ticket a receiver claims for itself is not exclusive.** Outside a room's first-acceptance rule, two coordinators could each claim the same lot in the same window and both hold valid tickets, and anyone can copy one from the published slips. So the door doesn't hand over a self-claimed ticket unless the person there knows the receiver, and then only once. An offer the kitchen makes from its own page, on a standing request, needs no such judgment (see the fraud table above).
- **A ticket can't be cancelled** once issued, for the same reason. Releasing it on the kitchen's page only removes it from that browser.
- **Tickets are signed ahead of time,** one per lot per 30-minute window, because a static site cannot hold a secret key. A real kitchen would sign at release time. See [SLIPS.md](SLIPS.md).
- **End times are the kitchen's own rule,** not food-safety advice. A real deployment follows its local health code.
