# Build log

Built locally on 2026-12-17 and published after an independent publish read (PASS at eac9504; wording fixes applied). Nothing was charged; no LLM calls. Skill: agentify-website from the Open Agentic Web clone (same commit as Fair Quote). Only its own Node scripts were run.

## What was built

- `sites/mimir`: shelf of Mimir's public catalog. `scripts/import-mimir-catalog.mjs` turned a snapshot of `https://mimirapi.com/v1/catalog` (fetched 2026-12-17T21:47:56Z; 11 items) into `catalog.js`. The live endpoint sends no CORS header, so the shelf ships the snapshot and names its source. `send-sms` is reference only: it would text real people.
- `sites/reference`: shelf of five public-domain tables; the Constitution's preamble is reference only.
- Both shelves run identical lending code (`library.js` and friends); only `catalog.js` and the page differ.
- `sites/desk`: the desk, calling both shelf networks as partners and verifying slips with WebCrypto.
- `scripts/gen-demo-keys.mjs`: one Ed25519 key per shelf in gitignored `.keys/`, slips pre-signed for 105 days, through judging.

## Commands and results

| Command | Result |
|---|---|
| `build_network.mjs` for `shelf_mimir`, `shelf_reference`, `library_desk` | PASS, 0 errors |
| `gen-demo-keys.mjs` | mimir 50400, reference 20160 signatures (2026-12-17..2027-03-31) |
| Node lifecycle check (both shelves): borrow, verify, open, forged, reference-only, already on loan, loan limit, renew early/late/twice, after due | all as expected |
| `build-deployment.mjs` to example hosts | PASS; no placeholder origins left; slips re-signed for the real origins |
| `check_site.mjs --files-only` on each served site | 0 FAIL items, 1 WARN (http on localhost) |
| `tests/run-all.sh` | desk 18/18, mimir 21/21, reference 21/21 pass; shared shelf files identical |
| secret / private-reference grep | clean; `.keys/` ignored |
