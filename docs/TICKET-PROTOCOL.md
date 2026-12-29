# The ticket protocol

Status: a description of what the code in this repo does on 2026-12-25. It's not a wish
list. Where two parts of the code do the same job differently, see
[Divergences to unify](#15-divergences-to-unify). Where the code allows something that may
be a mistake, see [Open issues](#16-open-issues).

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119. They describe what
the reference code checks. A second implementation that wants to agree with it MUST give
the same result on every vector in `protocol/vectors/`.

Reference code:

| Part | File |
|---|---|
| Ticket (slip v1) | `sites/desk/slips.js` (byte-identical copies in `sites/pantry/` and `sites/shelter/`) |
| Ticket issuing, the kitchen's door | `sites/kitchen/library.js` |
| Custody chain (food run), the donor's door | `sites/kitchen/custody.js` (byte-identical copies in every `sites/*/`) |
| Exchange chain, notes, sealing | `protocol/exchange.js` |
| Receiver door policy | `sites/shelter/intake.js` |
| Relay storage rules | `relay/relay.js` |
| Test vectors | `protocol/vectors/*.json`, made by `protocol/vectors/gen-vectors.mjs` |

## 1. Purpose

**Agents talk. Keys commit.**

Agents, pages and people can say anything to each other. A commitment exists only once a
device key has signed it into a chain. Anyone holding the chain can check that commitment
offline, with no server and no account. These parties have it:

- a kitchen that releases a lot of surplus food;
- a driver who carries it;
- a shelter that receives it;
- neighbours who lend a drill or share a ride.

Each signs only its own step, with a key that never leaves its device. Anyone who holds the
chain can check who committed to what, in what order and when, and that nothing was changed
afterwards.

The protocol has two chain kinds, which share one link format:

- **Custody chain (food run).** Link 0 is a *ticket* signed by the issuing kitchen's
  published key. Later links record the offer, the acceptance, the pickup, the readings on
  the way, and how the run ended.
- **Exchange chain.** Link 0 is a *post* signed by the poster's device. Later links follow
  one of seven *profiles*: help, lend, ride, pet_care, shifts, ring and sale.

A chain proves that these steps happened in this order, signed by these keys, unchanged.
It doesn't prove who owns a key. Whatever hands out keys or seats (the kitchen's manifest,
the relay's seat codes, the room's steward) vouches for that.

## 2. Terms

| Term | Meaning |
|---|---|
| **Ticket** | A slip v1 (section 3): a kitchen's signed release of one lot for one time window. Link 0 of a custody chain. |
| **Post** | Link 0 of an exchange chain: a profile, fields, an open window, signed by the poster's device. |
| **Link** (step) | Any record after link 0: `{v, prev, event, at, data, key, sig}`. |
| **Chain** | Link 0 followed by links. Each link names the hash of the one before it. |
| **Chain id** | `hash(link 0)` (section 4). |
| **Device key** | An Ed25519 key pair made on a device, with the private half not extractable where WebCrypto allows it. It is written as `public_x`: the raw 32-byte public key in base64url, 43 characters. |
| **Issuer key** | The kitchen's Ed25519 key. Its public half is a JWK in the `slips` block of the kitchen's `/agent-manifest.json`. It signs tickets only. |
| **Member key** | A device's P-256 ECDH key, used to seal notes. It is written as the raw 65-byte uncompressed point in base64url, 87 characters. |
| **Strand** | One independent thread of state within an exchange: `main`, `slot:<n>` (shifts) or `leg:<n>` (ring). |
| **Lot key** | `item_id@<UTC day of due_at>`: the name a door records a handed-over lot under. |
| **Door** | The place where custody physically changes hands: the donor's door (pickup) or the receiver's door (arrival). |
| **Room** | A relay namespace that a group shares. Its room key travels after the `#` in the room link, so the relay never sees it. |
| **Steward** | The device that opened a room. It is named in the room link as `s=`. |
| **Verifier** | Code that takes a chain and returns `{ok: true, ...}` or `{ok: false, code, ...}`. |

base64url everywhere means RFC 4648 section 5 with no padding. Hex is lowercase.

## 3. The ticket (link 0 of a food run)

### 3.1 Fields

A ticket is a JSON object:

| Field | Signed | Value |
|---|---|---|
| `slip_id` | yes | `s_<due>_<th6>_<tag>`. `due` is `floor(due_ms / 1000)` in base 36. `th6` is the first 6 hex of `terms_hash`. `tag` is the first 8 hex of `SHA-256(terms_hash + "\|" + due + "\|" + item_id)`. |
| `item_id` | yes | The lot's catalog id. |
| `issuer_origin` | yes | The kitchen's origin, e.g. `https://kitchen.example.test`. |
| `terms_version` | yes | A label for the kitchen's published terms. |
| `terms_hash` | yes | SHA-256 hex of the kitchen's whole catalog and terms. |
| `issued_at` | yes | ISO 8601 UTC: the start of the 30-minute window. |
| `due_at` | yes | ISO 8601 UTC: the end of the lot's use-by window (window start + 90 minutes by default). |
| `signature` | — | Hex of the 64-byte Ed25519 signature. |
| `key_id` | **no** | Says which published key to use. It is a hint only (see 3.3). |

### 3.2 Signature

The signed bytes are the UTF-8 encoding of:

```
agentlibrary-slip/v1\n{"slip_id":…,"item_id":…,"issuer_origin":…,"terms_version":…,"terms_hash":…,"issued_at":…,"due_at":…}
```

That is, the protocol string, one line feed, and then `JSON.stringify` of an object with the
seven signed fields **in the fixed order above** (not sorted). This is not the canonical
JSON of section 4.

A kitchen is static and holds no signing key at run time. Tickets are signed ahead of time,
one per lendable item per 30-minute window, and published in `sites/<kitchen>/slips/<day>.json`.
A ticket is therefore **public and a bearer token**: holding one proves nothing about who
holds it. Section 9 is where possession turns into custody.

### 3.3 Verifying a ticket: `Slips.verify(slip, meta, {nowMs, expectedOrigin})`

`meta` is the kitchen's `slips` block. The checks run in this order, and the first failure is
returned as `{state, detail}`:

1. `signature` is missing or empty: **`unsigned`**.
2. Any signed field is `undefined`, `null` or `""`: **`bad_signature`**. A forgery is reported
   before anything else is looked at.
3. `expectedOrigin` is missing or differs from `issuer_origin`: **`unknown_issuer`**. Nothing
   is trusted by default.
4. `meta` is missing, `meta.issuer_origin` differs from `expectedOrigin`, or
   `meta.public_key_jwk` is missing: **`key_unavailable`**.
5. The signature isn't 128 hex characters, or doesn't verify under `meta.public_key_jwk`:
   **`bad_signature`**. A runtime that can't import Ed25519 gives **`key_unavailable`**.
6. `terms_hash` differs from `meta.terms_hash`: **`terms_changed`**.
7. `due_at` is not strictly later than `nowMs`: **`loan_ended`**.
8. Otherwise the result is **`verified`**.

`key_id` is not signed. Changing it doesn't make the ticket fail. Changing it does change the
chain id and break link 1 (section 4). `Slips.verify` doesn't check `issued_at`: a ticket for
a later window verifies early. The kitchen's own door (3.4) refuses it.

### 3.4 The kitchen's own ticket checks (`Library.openItem`)

These run when a ticket is presented to the kitchen that issued it:

| Code | When |
|---|---|
| `bad_slip_id` | `slip_id` doesn't match `^s_[0-9a-z]{1,10}_[0-9a-f]{6}_[0-9a-f]{8}$`, or matches no item and window on this shelf. |
| `terms_changed` | `th6` isn't the current terms hash prefix. |
| `loan_ended` | now ≥ the due time encoded in `slip_id`. |
| `bad_signature` | The signature isn't the one published for that item and window. |
| `not_yet` | now < `issued_at`. |
| `not_collected` | now ≥ `pickup_by` = min(`issued_at` + `lease_minutes`, `due_at`). The kitchen publishes 45 minutes. |

## 4. Canonical JSON and hashing

`canonical(value)` (`Custody.canonical`):

- An array is `[` + the canonical form of each item, joined by `,` + `]`.
- An object (not null) is `{` + `JSON.stringify(key) + ":" + canonical(value)` for each own key
  whose value isn't `undefined`, sorted with the JavaScript default sort (UTF-16 code units),
  joined by `,` + `}`.
- Anything else is `JSON.stringify(value)`, and `null` where that gives nothing (`undefined`).

There is no whitespace. Strings are escaped as `JSON.stringify` escapes them, and numbers are
written in ECMAScript form (`3.5`, `1e+21`, `-0` → `0`).

For any value that came out of `JSON.parse`, this gives the same bytes as RFC 8785 (JCS)
**as far as this code has been checked**. An open issue tracks proving it.

So `undefined` is read the way JSON reads it back: a key with no value isn't there. A link
built in memory with `{note: undefined}` hashes and signs the same as the link that arrives
after a JSON round trip. (Before 2026-12-20 it was written as `"note":undefined`, which no JSON
link could match. Vector: `custody/hash_skips_undefined`.)

`hash(x)` is the lowercase hex SHA-256 of the UTF-8 bytes of `canonical(x)`. Notes on what it
covers:

- It covers the whole object, **including `sig`, `signature` and `key_id`**.
- The chain id is `hash(chain[0])`.
- A link's `prev` is `hash(chain[i-1])`.

Ed25519 here is strict about `S < L` (an `S + L` signature does not verify). So a third party
can't re-encode a signature to change a chain id while keeping its contents.

## 5. Link format

Every link after link 0, in both chain kinds:

```json
{"v":1,"prev":"<hash of previous link>","event":"<event>","at":"<ISO 8601 UTC>","data":{…},"key":"<public_x>","sig":"<base64url>"}
```

- `sig` is the Ed25519 signature over the UTF-8 bytes of `canonical(link without sig)`,
  in base64url (86 characters).
- `key` MUST be 43 base64url characters. It is the signer's raw public key, in its one
  spelling: decoding then re-encoding it gives the same text (the last character's unused
  bits are zero). It MUST NOT be one of the ten weak encodings in `Custody.WEAK_KEYS` (the
  eight points of small order, and the two whose x is 0 with the sign bit set), nor an
  encoding of y at or above p. `sig` likewise has one spelling. A link that breaks any of
  these is `bad_signature` before any curve math runs (`Custody.isKey`, `Custody.isSignature`).
- `at` is the signer's own clock. It is not attested by anyone else.
- `data` is plain JSON. Custody `data` is not field-checked beyond the event rules in 6.2.
  Exchange `data` is checked against the profile's field list (7.1).

A post (link 0 of an exchange) uses the same signing rule, with no `prev`:

```json
{"v":1,"profile":"help","at":"…","until":"…","fields":{…},"key":"<poster public_x>","sig":"…"}
```

## 6. Custody chain (food run)

### 6.1 Verifying: `Custody.verify(chain, {donorKey?})`

The clock is `Custody.now()`; there is no `nowMs` option. Before any link is read:

- `chain` must be an array whose `chain[0].slip_id` is a string, else **`bad_chain`** (`at_link` 0).
- `chain.length` must be ≤ 40, else **`too_long`**.

The verifier does **not** check the ticket's signature. The caller MUST check it with
`Slips.verify` (the relay, the kitchen's door and the receiver's door all do).

Then, for each link `i ≥ 1`, these checks run in order. The first failure returns
`{ok: false, code, at_link: i, reason}`.

1. `event` isn't in the event table, or `v ≠ 1`: **`bad_link`**.
2. `prev ≠ hash(chain[i-1])`: **`broken_chain`**.
3. The signature fails: **`bad_signature`**.
4. The previous state is final and this event isn't `problem`, or the event's `after` list
   doesn't contain the previous state: **`bad_order`**. A second `problem` is also
   **`bad_order`**.
5. `at` is more than 5 minutes earlier than the latest `at` so far, can't be parsed, or is more
   than 5 minutes after now: **`bad_time`**. Each device signs on its own clock, so a link may
   read a little earlier than the one before it. The allowance is measured from the latest time
   seen, so it can't add up over several links.
6. The event's own rules (6.2) are applied.

### 6.2 Events

"Previous" means the state left by the last link. It starts as `ticket`.

| Event | Signed by | May follow | Data rules (failure: `bad_link` unless shown) |
|---|---|---|---|
| `offered` | donor (any key; must equal `donorKey` if given, else **`not_our_offer`**) | ticket | `to` string (site) required. `to_key`, if present, is a key. `bag`, if present, is 4 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`. `kind` (array) and `portions` (int) are optional. `part`, if present, is an int 1–20: one share of a lot split between sites (default 1). `value`, if present, is exactly `{credits}`, an int 0–10000: what the lot is worth to the couriers who carry it, in their co-op's own unit (section 6.7). |
| `accepted` | driver: any key ≠ the offer's key (else **`wrong_signer`**). This key becomes the driver key. | ticket, offered, released | `to` is optional when an offer exists and MUST equal it. It is required when there is no offer. |
| `picked_up` | driver key | accepted | `challenge` (section 9). |
| `checkpoint` | driver key | picked_up, checkpoint, rerouted, short, took_over | `temp_c` is optional. `source` is `"sensor"`; anything else counts as `"manual"`. |
| `rerouted` | driver key | accepted, picked_up, checkpoint, rerouted, short, took_over | `to` string ≠ the current destination. `to_key` is optional and must be a key. It replaces the receiver key, which is now "named by driver". |
| `short` | driver key | picked_up, checkpoint, rerouted, short, took_over | `portions_left` int ≥ 1 and fewer than any earlier `short`. `reason` string. |
| `lost` | driver key | picked_up, checkpoint, rerouted, short, took_over | `reason` non-empty string. |
| `received` | destination (see below) | picked_up, checkpoint, rerouted, short, took_over | `site` = destination (else **`wrong_destination`**). If the offer has a `bag`, `bag` must equal it (else **`wrong_bag`**). `portions`, if present, is an int from 1 to the portions sent (`portions_left`, else the offer's `portions`). |
| `refused` | destination | picked_up, checkpoint, rerouted, short, took_over | `site` = destination (else **`wrong_destination`**). |
| `withdrawn` | donor: = the offer's key if there is an offer; = `donorKey` if given; ≠ the driver key (else **`wrong_signer`**) | ticket, offered, accepted, released | `reason` non-empty string. |
| `problem` | the key that signed `received` (else **`wrong_signer`**) | received only, once | `site` = destination. `reason` is one of `wrong_contents`, `spoiled`, `fewer_portions`, `packaging_damaged`, `other`. `at` ≤ received `at` + 24 h (else **`too_late`**). It doesn't change the state. |
| `released` | driver key | accepted | `reason` non-empty string. The driver gives the run back before the pickup; anyone may accept it again. |
| `handed_on` | driver key | picked_up, checkpoint, rerouted, short, took_over, handed_on | `to_key` is a key, and not the driver key, the offer's key, the receiver key, or `donorKey` if given. `reason` non-empty string. `share`, if present, is an int 0–1000 (section 6.7). |
| `took_over` | the last `handed_on`'s `to_key` | handed_on | None. From here on, the driver key is this key. |

A non-driver event signed by a different key from the driver key gives **`wrong_signer`**.

**Destination signer.** For `received`, `refused` and `problem`, the key MUST NOT be the driver
key or the offer's key. If the offer or a reroute named a receiver key, the key MUST equal it.
Otherwise **`wrong_signer`**.

**Changing hands.** Before the pickup a driver gives a run back with `released`. After it, the
holder names the phone it hands the lot on to (`handed_on`), and only that phone can sign
`took_over`. Until then the holder may name another phone instead. A key that ever held the run
(accepted it or took it over) MUST NOT sign `received`, `refused` or `problem`. A key that held
the run earlier may take it over again (A to B to A).

**Final states:** `received`, `refused`, `withdrawn`, `lost`. Only `problem` may follow a final
state.

### 6.3 Result

`{ok: true, state, destination, driver_key, offered_to, kind, portions, last_at, lapsed, readings,
portions_left, receiver_key, receiver_named_by, ended, bag, received_portions, problem}`.

- `lapsed` is true when the ticket's `due_at` is before now and the run hasn't ended
  (`received`, `refused`, `withdrawn`, `lost`, or a `problem` after `received`). The food is past
  safe, so nobody waits on the run any more. This covers a `picked_up` the donor's door refused
  afterwards: the driver has no food and nothing true to sign, and the run no longer reads as
  open. The chain still takes a late ending, which clears `lapsed`.

- `readings` lists `{at, temp_c, source}`, one per checkpoint that has a `temp_c`.
- `ended` is the final link's `data`.

### 6.4 Temperature rule: `Custody.temperatureOk(tags, readings)`

This is a demo rule. It is not a food-handling standard. With `"cold"` in tags, a reading that
isn't ≤ 5 °C fails. With `"hot"`, a reading that isn't ≥ 57 °C fails. A reading that isn't a
finite JSON number fails either rule: `null`, `""`, `[]`, `false` and `"4"` too, which `Number()`
would read as 0 or 4 °C (vectors `temperature_breach_null`, `_empty`, `_list`, `_false`,
`_numeric_text`). A failure gives **`temperature_breach`**.

A reading can only shorten a lot's life. Readings are as trustworthy as the phone that typed
them: `source: "sensor"` is a field the driver's key signs, not an attestation from a sensor.

### 6.5 Receiver door policy (`sites/shelter/intake.js`)

This is policy on top of the protocol, run by a receiving site.

**Checking a ticket.** It is checked with `Slips.verify`. `loan_ended` is reported as
`past_safe_time`. If fewer than 30 minutes are left before `due_at`, the result is
`too_close_to_safe_time`. If the site already expects 3 lots, it is `intake_full`.

**Checking a run at arrival**, in this order:

1. `Custody.verify` (its code is passed through).
2. `run_ended`.
3. `wrong_destination`.
4. `wrong_device`: the run names another receiver key.
5. `not_picked_up`.
6. The ticket's check again. A lot past `due_at`, or one that broke the temperature rule, may
   only be refused.

**Signing.** Signing at the door can fail with `bad_reason`, `bad_request`, `wrong_bag` (the
code typed off the bag) or `bad_count`.

**Reporting a problem** can fail with `not_received`, `already_reported`, `bad_reason`,
`wrong_device` or `too_late`.

Refuse reasons are: `too_warm`, `too_cold`, `past_safe_until`, `wrong_contents`, `damaged`,
`no_room`, `not_expected`, `other`.

### 6.6 A lot offered twice: `Custody.doubleOffer(a, b)`

One lot can only go to one door, which hands it over once (section 10). A donor device that
offers the same lot to two sites leaves two receivers each holding a valid-looking offer, and
the losing driver learns of it only from the door's `already_collected`. `doubleOffer` turns
the two offers into a proof anyone can check:

- Each chain's link 1 is an `offered` that verifies as `[ticket, offered]`.
- Both are signed by the same key, for the same `lotKey` (so a second ticket for the same lot
  and day counts) and the same `part`.
- The two `offered` links differ (two copies of one run hold one offer).
- Neither chain verifies to `withdrawn`: a donor who withdrew and offered again said so.

It returns `{lot_key, part, key, offers: [hash, hash]}` (sorted), or `null`. A split is not a
double offer: part 1 to one site and part 2 to another is fine.

**The relay.** Each run's `[ticket, offered]` is kept under its lot key, part and offer key,
outside any room, until a day after `due_at`: the first offer, and the first other one, and no
more. Only offers whose ticket and offer verify are kept. Since anyone may sign an offer of a
public ticket, offers kept per lot alone (as before, 4 a lot) let strangers' offers fill the
place before the donor's second offer came, so it was never shown; per key, they can't. A run's listing and write reply carry
`double_offer: {...proof, other: [ticket, offered]}` when another held offer makes a proof.
Pages don't take the relay's word: they run `doubleOffer` on the two signed offers themselves
(`relay-link.js`), and the shelter and driver pages say so on the run. The other offer shows
its destination, receiver key and bag code to the other receiver; both were offered the lot by
the same device.

**Peers (2026-12-23).** A receiver passes `Custody.offerOf(chain)` of each run it holds (the same
`[ticket, offered]`, and nothing a later link added) to the peers it knows: another shelter,
another driver. A run it knows was withdrawn isn't passed on. A peer checks each with
`doubleOffer` against the offers it holds, exactly as it would the relay's. So two offers of one
lot can meet where no relay sees both: the relay is down, far away, or there are two relays.
How often it helps is measured, not claimed: in the survival simulator
(`protocol/tests/survive.sim.mjs --kind equivocation`, seed 1, 120 histories per profile, with
each pair across the two runs knowing each other half the time), histories where a receiver
still counted on food promised elsewhere at its end time (I10) fall from 69 to 3 on the mars
profile, 37 to 10 rural, 22 to 0 normal and 13 to 5 drawer. `--no-gossip` gives the old numbers.

This detects a double offer; it doesn't prevent one. The donor's door still hands the lot over
once, so the food is never in two places; what's fixed is that nobody counts on food that is
promised elsewhere without being told.

### 6.7 Lot values and courier credits: `Credit.split(chain, verified)` (`sites/city/credit.js`)

A donor's `offered` may sign `value: {credits}`. Credits are the couriers' co-op's own unit. The
protocol never converts them to money; a co-op, or a partner it chooses, may exchange them on its
own terms, outside this protocol.

All sums are in milli-credits, as whole numbers (an implementation uses big integers or exact
integer arithmetic), so every implementation counts the same.

1. **Earned only at `received`.** A chain in any other state earns nothing: `refused`, `lost`,
   `withdrawn`, or still on the way. A `problem` after `received` keeps the credit. The
   receiver's report stays on the record.
2. **Scaled by what arrived.** `credits_milli = credits × 1000 × min(counted, offered) ÷ offered`,
   rounded down. Here `offered` is the offer's `portions`, and `counted` is `received_portions`,
   else `portions_left`. With no portions on the offer, or nothing counted, the full value
   counts. Capping at `offered` stops a first `short` that claims more portions than were
   offered from minting credit.
3. **Shared by the phones that held the lot.** The holders are the `picked_up` key, then each
   `took_over` key, in order, each listed once.
   - If every `handed_on` that was taken over names `share`, each step keeps
     `floor(left × share ÷ 1000)` for the phone handing on, and the rest carries on. The phone
     taking over signs after the share, so both sides agreed to it.
   - If any handoff names no share, the credit splits equally between the distinct holders, and
     the remainder goes to the final holder.
   - The last holder keeps what is left. The parts always add up to `credits_milli` exactly, so
     a loop (A to B to A) mints nothing. No part is counted from time or distance, which no
     chain proves.
4. **Result.** `{lot, credits_milli, to: [{key, milli}]}`, in the order the phones first held the
   lot, or null. `lot` is `<lot key>#<part>`.

**Whose word counts** (`Credit.witnessed(chain, verified, donors)`). A courier's phone signs its
own `accepted` and `picked_up`, so one person with a public ticket and a few fresh keys can sign
a whole chain alone: an offer, a run and a "received". A verified chain therefore counts toward
credit, and toward a vouch, only when two parties the courier doesn't hold signed it:

- the `offered` link, by the device key the co-op knows for the ticket's `issuer_origin`
  (`donors`, a Map of issuer origin to that donor's `public_x`); and
- the final `received` or `refused`, by the very key the offer names in `to_key`.

`Credit.record` and `Vouch.record` take `{donors}`. With no donors given, no run counts. A
reroute names its new receiver by the driver's word alone, so a lot rerouted to another
receiver's key earns nothing, even when the reroute was honest (see section 16).

**The co-op's statement** (`Credit.record`, `Credit.sign`, `Credit.verify`). The co-op counts a
courier's credit itself, from chains it verifies, each lot once, over the shift keys it knows
belong to that courier. It signs
`{v: 1, kind: "credit", coop, phone, lots, credits_milli, at, key, sig}` with Ed25519 over the
canonical body, for the phone's current key.

The statement is separate from the vouch. A door needs to know a phone is trusted, not what its
courier has earned, and the two age and are revoked on different terms.

`Credit.verify` fails with:
- `bad_credit`: not a statement;
- `unknown_coop`: a co-op the checker doesn't trust;
- `bad_signature`;
- `wrong_phone`: for another phone.

## 7. Exchange chain

### 7.1 Field types

Every field in a post or step MUST be one the profile lists, and MUST be of its type:

| Type | Accepts |
|---|---|
| `one` | One of a fixed list of strings. |
| `int [a, b]` | An integer from a to b. |
| `bool` | `true` or `false`. |
| `hash` | 64 lowercase hex. |
| `key` | A device key (43 base64url). |
| `id` | `^[a-z0-9-]{1,40}$` (a meeting spot label, not an address). |
| `legs` | 2 to 8 `{from, to, item}`, where `from ≠ to` are keys, `item` is from the item list, and no `from>to` pair is listed twice. |

Listed fields are **optional**: the code checks the fields that are present and requires none,
with one exception. A shifts post MUST carry `slots`.

The item list is: tool, kitchen, outdoor, kids, books, clothes, furniture, food, other.

### 7.2 Verifying: `Exchange.verify(chain, {nowMs?})`

The clock is `nowMs`, else `Custody.now()`. Failures return `{ok: false, code, at, reason}`.

**The chain and the post** (index 0):

1. The chain isn't an array, is empty, or has more than 80 records: **`bad_chain`**.
2. The profile is unknown, `v ≠ 1`, `key` isn't a key, or the post has a `prev`: **`bad_post`**.
3. A post field isn't listed, or doesn't fit its type: **`bad_field`**. For shifts, a missing
   `slots` is also `bad_field`.
4. `until − at` isn't in (0, 30 days], or the post's `at` is more than 5 minutes ahead of now:
   **`bad_time`**.
5. The post's signature fails: **`bad_signature`**.

**Each step** `i ≥ 1`:

1. The event isn't in the profile, or `v ≠ 1`: **`bad_step`**.
2. `prev ≠ hash(chain[i-1])`: **`broken_chain`**.
3. The signature fails: **`bad_signature`**.
4. `at` is more than 5 minutes earlier than the latest `at` so far (the post's, to begin with),
   or more than 5 minutes ahead: **`bad_time`**. The allowance is for other devices' clocks, as
   in 6.1.
5. A data field doesn't fit: **`bad_field`**.
6. The strand is found: `main` for whole-post steps, `slot:<data.slot>` or `leg:<data.leg>` when
   given, `main` for two-person profiles. If the strand doesn't exist: **`bad_field`**.
7. The main strand is `withdrawn` and this event isn't `rated`: **`out_of_order`**.
8. **Order.**
   - `rated` needs the strand's state to be in the profile's closed set.
   - Every other event needs the strand's state in its `after` list and not closed.
   - In a ring, a leg strand reads as `set` once every member has joined.
   - Exception: a shifts `took` on a slot already `took` is allowed when it comes more than
     the lapse time after that took (a retake).
   - Anything else is **`out_of_order`**. A ring `withdrawn` after everyone joined is also
     **`out_of_order`**.
9. **Self-acceptance.** `accepted` with `taker_key` = the poster's key, or `taken`/`took` signed
   by the poster: **`self_accept`**. Otherwise the taker becomes `taker_key` or the signer.
10. **Signer.** The step's key must be the role's key (7.3); `either` also needs a taker to
    exist. Otherwise **`wrong_signer`**.
11. **Ring `joined`.** A member joining a second time is **`joined_twice`**. A join after
    `post.at` + the lapse time is **`lapsed`**.
12. **Ratings.** A second rating by the same key on the same strand is **`rated_twice`**.

**What a step does to state.** A `rated` step records stars only. Every other step sets the
strand's state to the event:

- `done` stores minutes.
- `confirmed` with minutes adds `{from: taker, to: poster, minutes}` to the time bank.
- `released` clears the taker.

**Result:** `{ok: true, id, profile, state, poster_key, taker_key, ratings, strands, minutes, members,
joined, last_at, closed, open}`.

- **`state`** is the main strand's state, with two exceptions for a ring:
  - when everyone has joined, it is `set`, or `done` once every leg is closed;
  - when the ring wasn't complete by `post.at` + the lapse time, it is `lapsed`.
- **`closed`** is true when the main state is in the closed set, every slot or leg is closed,
  the ring lapsed, or the main strand lapsed waiting.
- **`lapsed`** is true when the ring lapsed, or a strand has sat in `done`, `met` or `completed`
  for more than `settle_days` (14) after that step. Each of these waits on one side (`confirmed`
  or `completed`), and a side that never signs would leave the record waiting forever. Nothing
  is credited for a lapsed `done`. A late answer still verifies, and its minutes count.
- **`open`** is true only when the main state is `post`, `until` is after now, and not every
  strand is closed.

### 7.3 Roles

| Role | Key |
|---|---|
| `poster` | The key that signed the post. |
| `taker` | The strand's taker: `taker_key` from the poster's `accepted`, or the signer of `taken`/`took`. For a ring leg, the leg's `to`. |
| `either` | The poster or the strand's taker. A taker must exist. |
| `member` | Any key named in a ring's legs. |
| `receiver` | A ring leg's `to`. |

### 7.4 Profiles

The common fields are:

- `STARS` = `stars int [1, 5]`
- `MINUTES` = `minutes int [15, 720]`
- `BACKED_OUT` = `reason one [cant_make_it, not_safe, other]`

`rated` is signed by `either`, follows a closed state, and carries `STARS` (plus `slot` in
shifts).

**help.** Accepted by the poster. Lapse 24 h. Closed: confirmed, withdrawn, backed_out.

- Post fields: `task one [groceries, errand, yard, moving, tech, company, other]`, `text_hash hash`.

| Event | By | After | Data |
|---|---|---|---|
| accepted | poster | post | `taker_key key` |
| done | taker | accepted | MINUTES |
| confirmed | poster | done | — |
| withdrawn | poster | post, accepted | `reason one [not_needed, found_help, no_show, other]` |
| backed_out | taker | accepted | BACKED_OUT |
| rated | either | closed | STARS |

**lend.** Accepted by the poster. Lapse 24 h. Closed: returned, withdrawn, backed_out.

- Post fields: `item one [tool, kitchen, outdoor, kids, books, other]`, `days int [1, 30]`,
  `text_hash hash`, `item_id hash`. `item_id` is the hash of an item record; see
  `Exchange.item` and `careLog`.

| Event | By | After | Data |
|---|---|---|---|
| accepted | poster | post | `taker_key key`, `spot id` |
| handed_over | taker | accepted | — |
| returned | poster | handed_over | `condition one [as_lent, worn, damaged, not_returned]` |
| withdrawn | poster | post, accepted | `reason one [not_needed, lent_elsewhere, no_show, other]` |
| backed_out | taker | accepted | BACKED_OUT |
| rated | either | closed | STARS |

**ride.** Accepted by the poster. Lapse 60 min. Closed: confirmed, withdrawn, backed_out.

- Post fields: `purpose one [medical, groceries, work, school, errand, other]`,
  `seats int [1, 6]`, `cost_share bool`, `text_hash hash`. There is no fare field.

| Event | By | After | Data |
|---|---|---|---|
| accepted | poster | post | `taker_key key`, `spot id` |
| met | taker | accepted | — |
| completed | poster | met | — |
| confirmed | taker | completed | — |
| withdrawn | poster | post, accepted | `reason one [not_needed, found_ride, no_show, other]` |
| backed_out | taker | accepted, met | BACKED_OUT |
| rated | either | closed | STARS |

**pet_care.** Unpaid. Accepted by the poster. Lapse 12 h. Closed: confirmed, withdrawn,
backed_out.

- Post fields: `care one [walk, feed, visit, overnight, other]`, `pets int [1, 6]`,
  `days int [1, 14]`, `text_hash hash`.
- Events are the same as help, with `accepted` also carrying `spot id`.

**shifts.** Strands are slots `1..slots`. Lapse 12 h (a slot taken and not done may be
retaken after this). Closed: confirmed, withdrawn.

- Post fields: `task one [meal, groceries, ride, visit, pet_care, chore, food_run]`,
  `slots int [1, 30]`, `text_hash hash`.

| Event | By | After | Data |
|---|---|---|---|
| took | taker (the signer) | post, released | `slot` |
| released | taker | took | `slot`, BACKED_OUT |
| done | taker | took | `slot`, MINUTES |
| confirmed | poster | done | `slot` |
| rated | either | closed | `slot`, STARS |
| withdrawn | poster, whole post | post (main strand) | `reason one [not_needed, found_help, other]` |

**ring.** Strands are legs. Lapse 48 h (everyone must join by then). Closed: handed_over,
withdrawn.

- Post fields: `legs legs(8)`, `text_hash hash`.

| Event | By | After | Data |
|---|---|---|---|
| joined | member, whole post, once each | post | — |
| handed_over | the leg's receiver | set (everyone joined) | `leg int [0, 7]` |
| withdrawn | member, whole post | post, before everyone joined | BACKED_OUT |

**sale.** For sale or free: the first to claim holds it. Lapse 24 h. Closed: confirmed,
withdrawn, backed_out.

- Post fields: `item one [furniture, clothes, kids, kitchen, tools, food, other]`,
  `free bool`, `text_hash hash`.

| Event | By | After | Data |
|---|---|---|---|
| taken | taker (the signer) | post | — |
| met | poster | taken | `spot id` |
| completed | poster | met | — |
| confirmed | taker | completed | — |
| withdrawn | poster | post, taken | `reason one [sold_elsewhere, not_available, no_show, other]` |
| backed_out | taker | taken | BACKED_OUT |
| rated | either | closed | STARS |

### 7.5 Time bank and care log

**`Exchange.timebank(results)`.** Sums `{given, received}` minutes per key over verified results.
Only `done` minutes that the other side `confirmed` count. No step moves minutes to anyone else.
Each verified result carries `id`, the hash of its post. Results with the same `id` are copies of
one exchange (a copy, a prefix, or a fork), and only the one with the most confirmed entries
counts, so handing in a chain twice credits its minutes once.

**`Exchange.careLog(record, chains)`.** Reads an item's loans back. Only verified lend chains
count, and only those whose `item_id` is `hash(record)`, whose poster is the record's key, and
that have a `handed_over`. The result has counts per month and per return condition, with no
borrowers and no dates. A bad record gives **`bad_item`**.

## 8. Roles and who may sign: summary

| Chain | Role | Bound by the verifier to |
|---|---|---|
| custody | issuer | Nothing in the chain. The caller checks the ticket against the published JWK. |
| custody | donor | The `donorKey` option if given. Otherwise the first `offered` key, for `withdrawn`. Otherwise **any key but the driver's**. |
| custody | driver | The first `accepted` key (≠ the offer's key). |
| custody | destination | The named receiver key (`to_key`) if there is one. Otherwise **any key but the driver's and the offer's**. |
| exchange | poster | The post's key. |
| exchange | taker | The accepted `taker_key`, or the first claimant. |
| exchange | member/receiver | The keys in the post's legs. |

The verifier doesn't bind a site's origin to a device key. In a shared room, the relay does
it (`Relay.bind`):

- The first donor or destination link for an origin must come with that origin's one-time
  seat code (else `no_seat`).
- That binds the signing key to the origin for the room.
- A later link for the origin from any other key is refused with `wrong_device`.

## 9. Time rules

| Rule | Custody | Exchange |
|---|---|---|
| Forward skew | A link's `at` ≤ now + 5 min | A post's or step's `at` ≤ now + 5 min |
| Order | `at` ≥ the latest `at` so far − 5 min (other devices' clocks). Link 1 has no lower bound. | The same, starting from the post's `at`. |
| Window | Not checked against `issued_at`/`due_at` in the chain. The doors check the ticket. | `until − at` in (0, 30 days]. Steps after `until` are **not** refused; only `open` turns false. |
| Lapse | The relay's `lapse_minutes` = 30: an `accepted` with no `picked_up` or final link 30 min later may be replaced from the link before `accepted`. | The profile's `lapse_minutes`: a last link `accepted`/`taken` older than that may be replaced from the link before it (`Exchange.lapsedAt`, relay). A ring's join and a shifts retake are checked inside `verify`. |
| Problem window | `problem` `at` ≤ received `at` + 24 h | — |
| Ends | Past `due_at`, a run not ended reports `lapsed` (6.3). | `done`, `met`, `completed` unanswered for 14 days report `lapsed` and close (7.2). |
| Arrival (relay) | A signed note, card, mark or request is taken when its `at` is in [now − `max_transit` − 5 min, now + 5 min]. `max_transit` is 0 on one planet's internet; a relay on a slow link sets it, and keeps nonces as long. Rooms live 7 days past their last write, 90 at most. | Same. |
| Ticket | `Slips.verify`: `due_at` > now. Kitchen door: `issued_at` ≤ now < `pickup_by`. | — |
| Form | Every chain time (`at`, `until`) is read by `Custody.time`: `YYYY-MM-DDTHH:MM:SS(.sss)?Z`, a real date, UTC only. Anything else is `bad_time`, so no verdict depends on the engine or the checker's time zone. | Same. |

Every `at` is the signer's own claim. A signer can backdate a link as far as the link before
it. For example, a late problem report can be dated inside the 24-hour window. Only a relay
that records when it received a link can bound this; see Open issues.

**Forks.** Two valid extensions of one prefix both verify. The relay is append-only: a new
chain must extend the held chain, else `409 conflict` with the held chain returned. So the
first write wins, and the losing phone sees the record that holds. Phones that stay offline
can fork until one of them reaches the relay.

## 10. The door check (`Custody.doorCheck(chain, options)`)

The donor's door hands a lot over only to the phone that accepted the run, and only once.

1. The door shows a **one-time challenge**: 16 random bytes in base64url (`Custody.challenge()`).
   The door SHOULD show a new one for each handover.
2. The driver's phone appends `picked_up` with `data.challenge` set to that code, and signs it
   with the driver key. A copied chain can't do this, because the key can't be exported.
3. The door runs these checks in order:
   1. `Custody.verify(chain, {donorKey})` passes. Its code is passed through, e.g.
      `not_our_offer`, or `wrong_signer` when someone other than the driver appended the pickup.
   2. The state is `withdrawn`, or the lot key is in the donor's withdrawn set: **`withdrawn`**.
   3. There is no `offered` link, and the door doesn't vouch for the receiver: **`not_offered`**.
   4. The last link isn't `picked_up` carrying this challenge: **`wrong_challenge`**.
   5. The lot key is already in the collected set: **`already_collected`**.
   6. Otherwise the result is `{ok: true, item_id, lot_key, destination, driver_key}`.
4. **At-most-once.** The door MUST add `lot_key` to its collected set before it hands the lot
   over. The lot key is `item_id@YYYY-MM-DD`, the UTC day of `due_at`. So a lot is collected
   once a day, whichever ticket or window it was offered on.

The ticket itself is checked by the caller (`Library.openItem`, 3.4).

## 11. Sealing

### 11.1 Envelope

`Exchange.seal(key32, bytes, label)` produces:

```json
{"v":1,"alg":"A256GCM","kdf":"none","iv":"<12 bytes base64url>","ct":"<ciphertext+tag base64url>"}
```

- AES-256-GCM with a random 96-bit IV.
- The additional data is the UTF-8 of `ijustus-env-v1:<label>`.
- `unseal` returns `null` for:
  - any `v`, `alg` or `kdf` other than these;
  - an IV that isn't 12 bytes;
  - the wrong key or label;
  - a tampered `ct`.

### 11.2 Pair key

`Exchange.pairKey(myMemberKey, theirMemberPublic, salt, info)` works like this:

1. ECDH on P-256 gives 256 bits.
2. Those bits are HKDF-SHA-256 input keying material, with the UTF-8 `salt` and `info`.
3. HKDF outputs 32 bytes.

Both sides derive the same key.

### 11.3 Notes

Notes travel beside a chain. Each signed note is signed like a link: Ed25519 over the
canonical form of the note without `sig`.

| Note | Shape | Sealed with | Label |
|---|---|---|---|
| offer | `{body: {offer: chain id, at}, key, sig}` (signs `body` only) | — | — |
| words | `{words: chain id, key: poster, at, epoch, env, sig}` | The room key for `epoch` (0–100) | `ijustus-words-v1:<epoch>` |
| member card | `{member: P-256 public, key, at, sig}` | — | — |
| talk | `{talk: chain id, key, to, at, env, sig}` | pairKey(salt = chain id, info = `ijustus-talk-v1`) | `ijustus-talk-v1:<from>><to>` |
| room key | `{room, epoch ≥ 1, key: steward, member: steward P-256, at, sealed: {key: env}, sig}`, at most 300 members | pairKey(salt = `<room>:<epoch>`, info = `ijustus-roomkey-v1`) | `ijustus-roomkey-v1:<room>:<epoch>:<member key>` |
| report | outside `{member: one-off P-256, at, env}`; inside, signed, `{report: chain id, reason, note ≤ 280, key, at[, talk, pair]}` | pairKey(one-off, steward card; salt = `at`, info = `ijustus-report-v1`) | `ijustus-report-v1:<steward key>` |
| hide | `{hide: chain id, key, at, sig}` | — | — |

What each check enforces:

- **Exact key sets.** Every check function except `offerOk` requires the exact set of keys.
- **offer.** `offerOk` refuses the poster's own offer.
- **words.** `wordsOk` requires the poster's key.
- **openWords** checks SHA-256 of the opened words against the post's `text_hash`. So the relay
  can neither read the words nor swap them.
- **talk.** `talkOk` requires both sides to be in the exchange (`Exchange.keysIn`), with the
  poster as one of them.
- **report.** Report reasons are: unsafe, scam, abuse, spam, other. A report about a message
  carries the message and its one pair key, so the steward can check that it is what the
  sender sent.

## 12. Privacy rules

- **Exchange records** MUST carry only listed fields, typed as in 7.1. There is no field for a
  name, a phone number, an address, a price or a location.
  - A spot is an `id` label.
  - A post's text stays on the poster's phone. Only its `text_hash` goes in the record.
- **Custody records** SHOULD carry only sites (origins), times, counts, codes and readings:
  never names, phone numbers or addresses. The verifier doesn't enforce this. Free-text
  `reason` fields in `withdrawn`, `lost` and `short` (and anything extra in `data`) pass
  through.
- **Tickets** name no person. A receiving site never needs the driver's name.
- **Location.** No link carries location coordinates. A site is an origin; a spot is a label.
- **What the relay sees.**
  - It never sees the room key (it travels after the `#`), so it can't read words.
  - It can't read talk, but it sees who talks to whom: `key` and `to` are in clear.
  - It can't read a report. It also can't tell who sent the report: the outside is a one-off
    key, a time and ciphertext.
- **Who can read words.** Anyone with the room link can read words. It is a notice board, not
  private mail.

## 13. Error codes

### 13.1 Ticket (`Slips.verify` `state`)

`verified` · `unsigned` · `bad_signature` · `unknown_issuer` · `key_unavailable` ·
`terms_changed` · `loan_ended`

### 13.2 Custody (`Custody.verify`, `doorCheck`, `temperatureOk` `code`)

| Code | Meaning |
|---|---|
| `bad_chain` | Not an array, or link 0 has no `slip_id`. |
| `too_long` | More than 40 links. |
| `bad_link` | Unknown event, `v ≠ 1`, or the event's data rules fail. |
| `broken_chain` | `prev` doesn't match the hash of the link before. |
| `bad_signature` | A link's signature fails. |
| `bad_order` | The event can't follow the previous state, or a second problem. |
| `bad_time` | Time runs backwards, can't be parsed, or is more than 5 min ahead. |
| `not_our_offer` | The offer isn't signed by `donorKey`. |
| `wrong_signer` | The wrong key for the role (6.2). |
| `wrong_destination` | A destination link names another site. |
| `wrong_bag` | `received` names another bag code. |
| `too_late` | A problem more than 24 h after received. |
| `withdrawn` | (door) The lot was withdrawn. |
| `not_offered` | (door) The donor never offered this lot, and the door doesn't vouch. |
| `wrong_challenge` | (door) The last link isn't a pickup over this door's code. |
| `already_collected` | (door) The lot key was already handed over. |
| `temperature_breach` | A reading broke the demo temperature rule. |

### 13.3 Exchange (`Exchange.verify` `code`, and `careLog`)

| Code | Meaning |
|---|---|
| `bad_chain` | Not an array, empty, or more than 80 records. |
| `bad_post` | Unknown profile, `v ≠ 1`, a bad key, or the post has a `prev`. |
| `bad_field` | A field isn't listed or doesn't fit, `slots` is missing, or the step names a slot or leg that doesn't exist. |
| `bad_time` | A bad open window, a post more than 5 min ahead, or a step backwards or more than 5 min ahead. |
| `bad_signature` | The post's or a step's signature fails. |
| `bad_step` | The event isn't in the profile, or `v ≠ 1`. |
| `broken_chain` | `prev` doesn't match. |
| `out_of_order` | The step can't follow the strand's state, the post was withdrawn, or the ring is already set. |
| `self_accept` | The poster accepts or takes their own post. |
| `wrong_signer` | The wrong key for the role, or `either` with no taker. |
| `joined_twice` | A ring member joins twice. |
| `lapsed` | A ring join after the lapse time. |
| `rated_twice` | One key rates one strand twice. |
| `bad_item` | (careLog) The item record is malformed or wrongly signed. |

### 13.4 Door and site policy codes (not part of chain validity)

These are listed so that every code the reference sites return is in one place.

- **Kitchen door (`library.js`):** `bad_slip_id`, `terms_changed`, `loan_ended`,
  `bad_signature`, `not_yet`, `not_collected`, `already_on_loan`, `loan_limit`, `lot_taken`,
  `no_renewals`, `not_in_catalog`, `not_your_loan`, `reference_only`, `renewal_limit`,
  `slip_unavailable`, `slot_unavailable`, `too_early_to_renew`.
- **Receiver door (`intake.js`):** `past_safe_time`, `too_close_to_safe_time`, `intake_full`,
  `run_ended`, `wrong_destination`, `wrong_device`, `not_picked_up`, `bad_reason`,
  `bad_request`, `wrong_bag`, `bad_count`, `not_received`, `already_reported`, `too_late`.
- **Standing request cards (`requests.js`):** `bad_request`, `does_not_fit`, `no_caller`,
  `no_request`, `requests_full`.

### 13.5 Relay (`relay.js`, with the HTTP status)

A chain that fails verification is returned as `400` with the verifier's own code. The relay's
own codes:

| Status | Codes |
|---|---|
| 400 | `bad_json`, `bad_chain`, `wrong_id`, `bad_ticket` (a new run's ticket isn't `verified`; the detail comes from `Slips.verify`), `bad_offer`, `bad_words`, `bad_member`, `bad_card`, `bad_talk`, `bad_room_key`, `bad_report`, `bad_hide`, `bad_mark`, `bad_record`, `bad_time`, `bad_signature`, `bad_site`, `bad_sites`, `bad_steward`, `wrong_room` |
| 403 | `unknown_issuer`, `no_seat`, `wrong_device`, `not_steward`, `wrong_code` |
| 404 | `no_room`, `no_chain`, `no_exchange`, `no_words`, `no_recovery`, `not_found` |
| 405 | `bad_method` |
| 409 | `conflict` (the held chain is returned), `closed`, `wrong_epoch`, `stale`, `replayed` |
| 413 | `too_big` (a body over 64 KB, counted in UTF-8 bytes, not characters) |
| 425 | `too_early` (an acceptance stamped in a wave of the offer that the relay's clock hasn't reached; `opens_at` says when) |
| 429 | `room_full` (among others, a room's 201st run), `full`, `busy`, `relay_busy`, `recovery_locked` |

`recover` and `seats` requests are refused `bad_signature` if the body changed after signing,
whatever code or key they carry. A read (`GET /chains`) checks a held run again only if it
moved since the relay last looked: the relay keeps what it found under the room, the run's
length and its last link's key and signature (whose `prev` commits to all before it), at most
4096 runs. Lapse and double offers are worked out on every read, the double offer from the
run's ticket and offer only. With 166 runs of 40 links in one room, one read took 5086 ms of
relay CPU before and 32 ms after; a relay that just started still checks each run once (about
4.6 s for that room), since what it found is kept in memory, not stored.

## 14. Security considerations

- **Tickets are public bearer tokens.** Possessing a ticket proves nothing. Custody begins
  at the door check, where the driver's key signs a fresh challenge. Doors MUST NOT treat a
  verified ticket alone as permission to hand over food.
- **The verifier doesn't bind keys to people or sites.** See section 8. In a custody chain
  with no `to_key` and no relay, any third key can sign `received`. With no offer and no
  `donorKey`, any non-driver key can sign `withdrawn`. Deployments SHOULD always name the
  receiver key in the offer, and SHOULD pass `donorKey` at the donor's door. The relay's seat
  binding closes the gap within a room.
- **Self-asserted time.** `at` is the signer's clock. The forward bound is the checker's clock
  + 5 min. There is no backward bound beyond the previous link. Windows measured between two
  links that the same party signs (problem within 24 h) can be gamed by backdating.
  An offer in waves (`offered.data.waves`) is checked at the door against the acceptance's own
  `at`, so a driver could stamp it up to 5 minutes ahead and land in a wave not yet open; no
  later link bounds it, since the driver signs those too. The relay, which sees the acceptance
  first, refuses one stamped in a wave its clock (plus 30 s) hasn't reached, with `too_early`
  (section 13.5). A phone that never reaches the relay is still checked by its own stamp.
- **Self-asserted readings.** `source: "sensor"` is a claim by the driver's key. The temperature
  rule is a demo rule: it is not a statement that food is fit to eat, and must never be shown
  as one.
- **Forks and offline operation.** A chain is a signed log, not a consensus. Uniqueness of the
  next step comes from the relay's append-only, first-write-wins rule. A party that never
  syncs can show a different valid branch. Doors SHOULD prefer the relay's held chain when
  they can reach it.
- **Fallback keys.** On browsers without native Ed25519, `ed25519.js` keeps the private key as
  bytes in the browser's storage, so it can be exported. The page says so next to the key.
- **Weak keys and second spellings.** Signers are told apart by comparing `key` as text,
  and base64url decoding is lenient, so one key once had many spellings: a donor could sign
  `accepted` under a respelling of its own key and pass the "driver is not the donor" rule.
  Separately, the Ed25519 engines in use accept trivial signatures under keys of small order:
  Node's WebCrypto verifies `R` = identity, `S` = 0 under the identity key over any message.
  So anyone could have signed as such a "key". Every verifier (custody, exchange, relay, `ticketcheck.py`) now refuses these keys and
  any second spelling before verifying (section 5). Vectors `bad_signature_key_respelled`,
  `bad_signature_sig_respelled` and `bad_signature_identity_key*` pin it.
- **One verdict on every engine.** The vendored `noble` fallback checked signatures cofactored
  (`[8][S]B = [8]R + [8][k]A`), so it took a signature whose `R` had a point of order 8 added,
  which native WebCrypto (OpenSSL, BoringSSL) refuses: two phones could disagree about one
  record. Its strict verify now compares `[S]B − [k]A` with `R` byte for byte, as native does
  (one change, marked `IJUSTUS CHANGE`). Vectors `bad_signature_torsion_R` and
  `bad_signature_zero_key` pin it; the vector suite replays every vector through the fallback
  as well, and `diff_test.py` checks WebCrypto, the fallback and Python agree on every
  small-order `R` and key.
- **Hash covers unsigned fields.** The chain id commits to `key_id` and to the signature
  bytes. Ed25519 here rejects non-canonical `S`, so the id can't be changed without breaking
  the signature.
- **Canonical form.** `undefined` values produce non-JSON output (section 4). A signer must
  build bodies from plain JSON values only.
- **Signature cache.** `Exchange.signatureOk` caches only successes, keyed by the whole
  canonical text (signature included). `Custody.signatureOk` does the same, keyed by the
  link's hash (signature included), holding at most `Custody.CHECKED_MAX` (8192) and dropping
  the least recently used. So a changed link is always checked again, and a failure is never
  remembered.
- **Lot key granularity.** At-most-once is per item per UTC day of `due_at`. Two genuine
  batches of one item on one day collide. A lot whose `due_at` crosses midnight UTC gets the
  next day's key.

## 15. Divergences to unify

These are cases where the two chain kinds do the same job in different ways.

| # | Custody | Exchange | Suggested single rule |
|---|---|---|---|
| D1 | The failure's index field is `at_link`. | The failure's index field is `at`. | One field name (`at_link`; `at` already means a time). |
| D2 | An event out of sequence gives `bad_order`. | An event out of sequence gives `out_of_order`. | One code. |
| D3 | An unknown event gives `bad_link`. | An unknown event gives `bad_step`. | One code. |
| D4 | Link 0 is signed **outside** the chain: hex Ed25519 over the fixed-order `JSON.stringify` with a protocol prefix, by an org key in a JWK. | Link 0 is signed **in** the chain: base64url Ed25519 over canonical JSON, by a device key. | One link-0 envelope that carries both: the issuer's signature and the releasing device's key. |
| D5 | The clock is only `Custody.now()`. | The clock is `options.nowMs`, else `Custody.now()`. | `nowMs` on every verifier. |
| D6 | At most 40 links. | At most 80 records. | One limit, or a per-profile limit. |
| D7 | Lapse is a relay constant (30 min), not seen by `verify`. | Lapse is per profile, partly inside `verify` (ring, shifts). | Lapse is per profile, the food run is a profile, and `verify` reports `lapsed` the same way for all. |
| D8 | A run ends in a `final` event. Only `problem` follows. | An exchange ends in the profile's `closed` set. Only `rated` follows. | One "closed + allowed-after-closed" model. |
| D9 | Custody `data` is free-form apart from event rules. | Exchange fields come from a closed typed list. | Typed field lists for custody too (closes the free-text privacy gap). |
| D10 | Ticket time window lives in the ticket and the doors. | The window is in the post (`at`/`until`), and steps past it still verify. | The window is in link 0 and enforced (or reported) by `verify`. |
| D11 | Ticket signature hex, 128 characters. | Link signature base64url, 86 characters. | One encoding. |
| D12 | A food run is a separate state machine (`RULES.events`). | Exchanges are data-driven profiles. | The food run as an eighth profile, with multi-party roles (donor, driver, destination). |

## 16. Open issues

These are behaviours the code allows that may not be intended. Each has a vector, so a fix is
a deliberate, visible change to the vectors.

1. **Custody `withdrawn` by any key.** With no offer and no `donorKey`, any key except the
   driver's can sign `withdrawn`. Vector: `custody/withdrawn_by_any_key_without_offer`.
2. **Custody `received` by any key.** With no `to_key`, any key except the driver's and the
   donor's can sign `received`. Vector: `custody/received_by_any_key_when_none_named`.
3. **Custody link times aren't bound to the ticket.** A `picked_up` dated after `due_at`
   verifies, and so does a link dated before `issued_at`. Vector:
   `custody/link_before_ticket_issued` (a pickup after due_at).
4. **Exchange steps after `until`.** These verify; only `open` reflects them. Vector:
   `exchange/help_after_until`.
5. **Shifts withdrawal after work was done.** The main strand stays `post`, so the poster can
   withdraw after slots were done and confirmed. The confirmed minutes stay counted. Vector:
   `exchange/shifts_withdrawn_after_confirmed`.
6. **Acceptance lapse isn't in `verify`.**
   - A help or lend acceptance can sit forever as far as `verify` is concerned. Only
     `lapsedAt` and the relay act on it.
   - The custody lapse (30 min) exists only in the relay.
   - On a slow link this lapse can replace an acceptance whose pickup is still in transit;
     the late pickup then conflicts. A relay with `max_transit` > 0 should set the lapse
     above it.
7. **Most listed exchange fields are optional.** A post with no `task` or no `text_hash`
   verifies. Fixed 2026-12-20 for the fields a chain can't work without (marked `need`):
   `accepted` needs `taker_key`, `rated` needs `stars`, a ring post needs `legs` (vectors
   `exchange/bad_field_*`).
8. **A ring poster who isn't a member can't withdraw their own post.** `withdrawn` is
   member-only.
9. **Rating a post withdrawn before acceptance is `wrong_signer`.** There is no taker, so
   `either` matches no one. This is probably right, but the code says so only by accident.
   Vector: `exchange/wrong_signer_rating_no_taker`.
10. **`Slips.verify` ignores `issued_at`.** Vector: `slips/verified_before_issued_at`.
11. **`refused` needs no reason in the chain.** Only the receiver's door policy asks for one.
12. **Self-asserted time** (section 14) has no remedy short of a relay receipt (a signed
    "seen at"). That is a candidate extension.
13. **Canonical JSON vs RFC 8785.** Prove that they are equal for parsed JSON, or adopt JCS by
    name.

14. **Strict reading (fixed 2026-12-20).** Event and profile names are strings that are own keys
    of the rules table (a one-element array or `constructor` is `bad_link`/`bad_step`/`bad_post`,
    not a crash). Chain times have one form (section 9). `short` needs a reason. The JS and the
    Python verifier now agree on every custody and exchange case in the differential run
    (2,759 of 2,759).

15. **Double offers are seen, not stopped (2026-12-20).** See 6.6. Two relays don't share their
    lot indexes; peers passing offers (6.6) close most of that gap, but receivers with no peer in
    common are still caught only by the door. A donor who names one food with two item ids
    makes two lot keys, and nothing but the door catches that.
    `lotKey` is by UTC day of `due_at`, so a lot whose two tickets fall either side of midnight
    UTC gets two keys.

16. **What credit can't tell apart (2026-12-25).** Section 6.7's witness rule stops a lone
    courier from crediting itself. It can't stop a courier who works with the donor or the
    receiver, whose real devices sign for them. An honest reroute earns nothing, because only the
    driver names the new receiver. A receiver's co-signature on the reroute would fix that; it
    isn't built.
17. **Run squatting (2026-12-25).** The relay lets one phone accept any number of runs. Each one
    lapses after 30 minutes, but nothing limits how many one key holds at once.

## 17. Test vectors

`protocol/vectors/` holds 275 vectors:

| File | Count | Covers |
|---|---|---|
| `slips.json` | 17 | Every `Slips.verify` state, and the edges: `due_at` exactly now, 1 ms before, `key_id` not signed, `issued_at` not checked. |
| `custody.json` | 140 | Every custody event, valid paths ending in received, refused, withdrawn, lost, short, reroute and problem, the 40/41-link limit, every `Custody.verify` code, `temperatureOk`, `lotKey`, and `doubleOffer`. |
| `door.json` | 10 | Every `doorCheck` outcome, vouching, and a copied chain. |
| `exchange.json` | 78 | A valid path for every profile, ring lapse/set/done, shifts retake and release, every `Exchange.verify` code, `careLog`, `timebank` and `lapsedAt`. |
| `notes.json` | 30 | offer, words, member, talk, room key, report (with and without a message), hide, and the envelope. |
| `keys.json` | — | The fixed **test** keys and how they are made from public seeds. Never use them for anything real. |

Each vector is
`{name, description, fn, input, options, now, expected}`.

- `fn` names the function.
- `now` is the checker's clock.
- `expected` is the code's whole result, `reason` and `detail` text included. The codes and
  fields are normative; the wording is not.
- Byte strings in results are written `{hex}`.
- `doorCheck`'s `collected` and `withdrawn` sets are written as arrays of lot keys.

Regenerate and check:

```
node protocol/vectors/gen-vectors.mjs          # writes protocol/vectors/*.json
node --test "protocol/tests/*.test.mjs"        # replays every vector, and checks the generator still writes the same bytes
```

The generator uses the real code. The keys come from fixed seeds, and the clock is fixed.
Envelope IVs and the one-off report keys come from a seeded stream. The generator refuses to
write if any vector's result isn't the one it was written for, if any listed code has no
vector, or if any profile has no valid path.
