# Signed loan slips: trust model

## What a slip is
`checkout` and `borrow_item` return `{slip_id, item_id, issuer_origin, terms_version, terms_hash, issued_at, due_at}` plus `key_id` and `signature`. The signature is Ed25519 over `agentlibrary-slip/v1` + newline + the JSON of those seven fields in that fixed order (see `sites/desk/slips.js`). `terms_hash` is the SHA-256 of the shelf's whole catalog and terms, so changing either retires every slip.

`slip_id` is `s_<due time, base36 seconds>_<first 6 of terms_hash>_<first 8 of sha256(terms_hash|due|item)>`, so a shelf can tell from the id alone whether a loan has ended or the terms changed, without storage.

## Where the key lives
- Public key: each shelf publishes it as a JWK in the `slips` block of its own `/agent-manifest.json`, with `key_id`, `issuer_origin`, `terms_version`, `terms_hash` and `signed_through`.
- Signing key (secret): only in `.keys/<shelf>.private.jwk`, gitignored, created by `node scripts/gen-demo-keys.mjs` (mode 0600). No public file, shard, manifest or test holds it.

## How a static shelf signs
The shelves are static and hold no secret key. `gen-demo-keys.mjs` precomputes one signature per lendable item per 30-minute window, currently through 2027-03-31 (`sites/<shelf>/slips/<UTC day>.json`). A slip is deterministic for a window and item, so the shelf looks its signature up. A window with no published signature is refused (`slip_unavailable`); the shelf never lends unsigned. Reference-only items have no slips at all.

## What the desk checks (WebCrypto)
In order: signature present (`unsigned`), every field present, issuer origin is one of the desk's shelves (`unknown_issuer`), key readable (`key_unavailable`), signature valid under the shelf's published key (`bad_signature`), terms hash equal to the shelf's current one (`terms_changed`), not past `due_at` (`loan_ended`). Only `verified` slips are kept; a forgery is reported as such before anything else.

## Tickets by reference (kitchens to receivers)
- A kitchen's claim hands the chat only the ticket's reference, `{issuer_origin, slip_id}`, never the signature. The shelter's and the fridge's `expect_delivery` takes exactly those two fields (`sites/shelter/ticket-ref.js`). A model copying 128 hex digits across sites is slow and drifts; a short reference it can copy exactly.
- The receiving page refuses an origin that is not on its own partner list (`unknown_issuer`) before it fetches anything, so a reference can't make the page call an attacker's site.
- It then reads `slips/<day>.json` from that kitchen with no cookies, finds the lot by the slip_id's tag, and tries the slots before the lot's end time until one signature verifies under the kitchen's published key. It rebuilds the whole ticket from the kitchen's own data and checks it as any ticket is checked.
- Refusals: `bad_slip_id` (not a ticket id), `terms_changed` (the id names older terms), `slip_not_found` (the kitchen publishes no such ticket), `bad_signature` (the published signatures don't verify), `kitchen_unreachable` (the kitchen's site can't be read), `key_unavailable`.
- The page's own paths (room sync, the door box) still take a whole ticket and check every field.
- The deploy serves `/slips/*` with `Access-Control-Allow-Origin: *` on the kitchens, so the receivers can read the shards across origins. The shards are public anyway (see below).

## Where loans live
- The shelf keeps this browser's loans in its own origin's `localStorage` (the page and its bridge window share it), max 3, pruned when due. That is what makes `already_on_loan`, `loan_limit` and the renewal window work.
- The desk keeps copies of verified slips in `sessionStorage`, for this tab only.
- Nothing about the visitor crosses sites: the desk sends a shelf an item id, and gets back a slip.

## What this does and does not prove
- It proves the slip came from whoever controls the shelf origin's manifest, was not altered, was made under the shelf's current terms, and is not past due.
- It does not prove the visitor confirmed. Confirming in the shelf's own window is how the pages work, but the slips are signed ahead of time and published, so a page could hand the chat a valid slip without asking.
- It does not tie a slip to a visitor. The check runs on the page against public data, so a copied slip opens the item's public card for anyone until `due_at`.
- `key_id` is not one of the signed fields. It only says which key to use; the desk checks every signature with the key the slip's own shelf publishes, so a wrong `key_id` cannot make a forgery pass.
- It does not stop a visitor from clearing the shelf's storage to reset their loan count: a limit kept in the borrower's browser is a courtesy, not enforcement. Real enforcement needs a server, which this static demo does not have.
- The shards are public, so anyone can read a valid slip for any future window. That is intended: a slip is a signed loan record, not a secret, and opening an item gives only its public card.
- Placeholder origins (`*.agentlibrary.example`) are replaced, and slips re-signed, by `scripts/build-deployment.mjs`.
