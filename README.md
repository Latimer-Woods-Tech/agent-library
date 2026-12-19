# Agent Library

Entry for the Open Agentic Web Challenge by Latimer + Woods Tech, LLC. Agent sites lend things to each other's agents the way a library lends books: for free, for a fixed time, with a signed slip, and the loan returns itself at its due time. A visitor asks the desk's agent for what they need. The desk asks the shelves' agents, each shelf lends from its own site, where the visitor normally confirms in that shelf's own window, and the desk checks every slip's Ed25519 signature against the shelf's published key (docs/SLIPS.md). No name, email, account or payment is ever asked for: a slip names an item and a due time only. Confirmation is how these pages behave, not something a slip proves: slips are signed ahead of time and published, so a page could hand the chat a valid slip without asking (see docs/SLIPS.md).

**These are demo sites.** The Mimir shelf's items are copied from Mimir's public catalog (snapshot in `sites/mimir/catalog.js`, with its source and fetch time); borrowing one opens its call card, not the paid service. Send SMS is reference only, so the shelf shows an honest refusal. The Reference shelf lends small public-domain tables and keeps the Constitution's preamble in its reading room.

## Food rescue: the same slip as a pickup ticket

Two more fictional sites reuse the protocol unchanged for surplus food. **Juniper Row Kitchen** (`sites/kitchen`, network `kitchen_rescue`) releases tonight's lots as signed pickup tickets whose `due_at` is the lot's safe-until time. **Harbor Lane Shelter** (`sites/shelter`, network `shelter_intake`) claims lots, verifies each ticket against the kitchen's published key and applies its own intake rules (at least 30 minutes of safe time left, at most 3 deliveries expected). A ticket is a bearer ticket, so any volunteer driver can carry it. Each organization's agent works for its own organization and cannot promise what its code won't sign: no renewals, no extended safe times. Design, limits (claims aren't exclusive without a server) and the field mapping: [docs/FOOD-RESCUE.md](docs/FOOD-RESCUE.md).

Kitchen, shelter and a volunteer driver's phone can share a **room** on the relay at relay.altruist.work (`relay/`). The relay stores and forwards signed records and decides only which phone accepted a run first. Every page checks every record again, and with the relay down each page works on its own. Each step is signed by a device: the driver's phone signs the door's one-time code, and the receiver signs what it counted. See [docs/FOOD-RESCUE.md](docs/FOOD-RESCUE.md).

## How a loan works

1. Desk agent asks a shelf's network (a partner tool, after the visitor agrees on the consent card).
2. The shelf's agent calls `borrow_item`, which opens a window on the shelf's own site. The visitor confirms there.
3. The shelf keeps the loan in its own browser storage and returns a slip: `slip_id, item_id, issuer_origin, terms_version, terms_hash, issued_at, due_at, key_id, signature`.
4. The desk's `record_loan` verifies the slip with WebCrypto and keeps it in this tab, with a countdown. Where WebCrypto lacks Ed25519 (Chrome before 137), the page checks with the vendored `@noble/ed25519` (MIT) instead. A browser with no WebCrypto at all gets `key_unavailable`, and the desk keeps nothing. The desk page also has a "Check a slip yourself" box: paste any slip and it is checked against its shelf's published key, without being kept.
5. `open_item` (on the shelf page or through the bridge) checks the slip's signature, terms and due time on the page itself and shows the item's public card. A slip is not tied to a visitor: anyone with a copy can open that card until `due_at`. After `due_at` it refuses with `loan_ended`; the loan has returned itself.

Terms (the same on every shelf, in `library.js`): due 90 minutes after the start of the 30-minute window the loan starts in (60 to 90 minutes), 3 loans at a time, 1 renewal in the last 30 minutes, free.

## Layout

- `sites/desk`: network `library_desk` (front `library_desk`, specialist `slip_keeper`), actions `get_desk`, `record_loan`; partners `shelf_mimir`, `shelf_reference`.
- `sites/mimir`, `sites/reference`: network `shelf_<id>` (front `front_man`, specialist `catalog_desk`). Page actions `get_catalog`, `get_loan_terms`, `checkout` (irreversible, own dialog), `renew_loan`, `return_item`, `open_item`. Bridge: `get_catalog`, `get_loan_terms`, `open_item` (hidden frame) and `borrow_item` (the shelf's own window).
- Every shelf runs the same `library.js`, `script.js`, `site-actions.js`, `site.js` and `bridge/*.js`; only `catalog.js`, the page, the colours and the network differ. `tests/run-all.sh` checks the copies are identical.
- `scripts/import-mimir-catalog.mjs` (catalog snapshot), `scripts/gen-demo-keys.mjs` (slip signing), `scripts/build-deployment.mjs`.

Generated files (`*.network.json`, `agent-mcp.json`, `.well-known/`, `bridge/action-bridge.html`, `bridge/agent-manifest.json`) come from the agentify-website skill's `build_network.mjs`; `runtime/` is vendored from it.

## Put your own service on a shelf

A shelf is a static site with its own signing key; the desk needs no server change to trust it. Step-by-step list of every file to touch, with a check at the end: [docs/ADD-A-SHELF.md](docs/ADD-A-SHELF.md).

## Run locally

```
node scripts/gen-demo-keys.mjs        # signs slips from a gitignored key
node SKILL_DIR/scripts/serve_site.mjs sites/desk --port 8181
node SKILL_DIR/scripts/serve_site.mjs sites/mimir --port 8182
node SKILL_DIR/scripts/serve_site.mjs sites/reference --port 8183
node SKILL_DIR/scripts/serve_site.mjs sites/kitchen --port 8184
node SKILL_DIR/scripts/serve_site.mjs sites/shelter --port 8185
tests/run-all.sh
```

## Bring your own key

The manifests use the Otari default router and set neither publisher funding nor mock mode, so the chat asks the visitor for their own key and keeps it in the browser. No key is stored in this repository.

## Deploy

The sources use placeholder origins (`https://{desk,mimir,reference}.agentlibrary.example`). Build the published roots into a new folder:

```
node scripts/build-deployment.mjs ./agent-library-deploy --skill SKILL_DIR \
  --desk <desk host> --mimir <mimir host> --reference <reference host>
```

It leaves `sites/` untouched, swaps the placeholders, re-signs the slips for the real issuer origins (the signature covers the origin), rebuilds each network and writes `_headers` with CORS on the public agent files and the sandbox worker's CSP.

MIT licensed (`LICENSE`), except `sites/*/runtime/`, which is vendored from the agentic-web reference runtime under Apache 2.0 (`runtime/LICENSE.txt`, changes listed in `runtime/README.md`).
