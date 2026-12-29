# Agent Library / IJUSTUS complete test plan

Plan built 2026-12-27 at repo commit `2c440c5703ea` (main). App: the Agent Library (desk + shelves lending signed, self-returning loan slips), the IJUSTUS food-rescue sites on the same signed-slip protocol, the room relay, and the Open Agentic Web Challenge entry. Source read: `/home/ap/.cache/test-plans/_src/agent-library` (read only). Nothing here was run except the GET status probes in F13 (dated 2026-12-27). Every other status is NOT RUN.

## Summary

- Cases: **246** in **17** flows; standards-trace rows **37**; outside-source rows **18**; founder-ruling rows **9**.
- Drivers: API 57, code 118, device 17, web 54.
- Cost: CHEAP 5, FREE 200, STAGE 41. No MONEY case. CHEAP cases use the visitor's own model key (bring-your-own-key); the only paid model use is a few cents.
- Founder door yes: 28 cases.
- Statuses: PROD = the public sites on ijustus.com and the relay at relay.altruist.work. STAGING = a local build (`scripts/build-deployment.mjs ... --scheme http`, README.md:77-79); no hosted staging was found (UNVERIFIED).
- Receipts today: 2 PASS (8 hosts answer 200; relay unknown path 404, 2026-12-27). Everything else NOT RUN. The repo's own last green receipt, if any, is UNVERIFIED (not read here).
- Heavy suites (tests/run-all.sh, check-all.sh, e2e, mutate) are CI-only on this host; single-file runs under `systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=0` are the local limit.

### Cases per flow

| Flow | Journey | Cases |
|---|---|---|
| F1 | Library desk and shelves: find an item and borrow it (the protocol's first use) | 10 |
| F2 | Loan lifecycle on a shelf: renew, return, limits, due, reference-only | 13 |
| F3 | Check a slip: valid, forged, changed terms, ended (desk check box) | 11 |
| F4 | Agent surfaces: manifests, MCP, bridge window, caller allow-list, bring-your-own-key chat | 14 |
| F5 | Donor (Juniper Row Kitchen, Calder Street Bakery): lots, standing requests, release a pickup ticket, the door | 23 |
| F6 | Receiver (Harbor Lane Shelter, Larkmoor Community Fridge): needs, ticket by reference, expect, arrival, problem note | 24 |
| F7 | Driver phone: accept, pickup challenge, checkpoints, short/lost, reroute, give back, hand on, end, evening key, alerts | 21 |
| F8 | Custody and exchange protocol: vectors, JS/Python/fallback agreement, version drift | 22 |
| F9 | Room relay: rooms, seats, recovery, first-accept, lapse, limits, cards/marks, relay down | 27 |
| F10 | Wren Hollow neighbours' board: posts, offers, steps, steward, words | 9 |
| F11 | Quillbrook city: invariants, trouble switches, Break it, recorded run, credits | 17 |
| F12 | Landing page and cross-site navigation, public claims | 7 |
| F13 | Build, deploy, headers, CSP, live hosts | 13 |
| F14 | Privacy, secrets and wording (no names, no key stored, no food-safety claims) | 10 |
| F15 | Accessibility, responsive, browsers and phones | 9 |
| F16 | Challenge entry readiness: video, repo, submission (founder doors) | 7 |
| F17 | Test infrastructure: suites, mutations, receipts | 9 |

## Product map (what exists)

- `sites/home` landing (no agent); `sites/desk`, `sites/mimir`, `sites/reference` the library; `sites/kitchen`, `sites/bakery` donors; `sites/shelter`, `sites/pantry` receivers (the fridge); `sites/driver` driver phone (no agent); `sites/neighbors` board; `sites/city` Quillbrook; `relay/` room relay (Cloudflare Durable Object, `relay/wrangler.toml:1-8`). README.md:15-28 is the site table.
- Live hosts seen 2026-12-27: ijustus.com, city/kitchen/bakery/shelter/pantry/driver/neighbors.ijustus.com all 200; relay.altruist.work answers (404 on a non-room path). Desk, Mimir and Reference hosts: UNVERIFIED.
- No server database, no D1, no webhooks, no jobs: state is browser storage and relay rooms (chains, cards, marks). Cases use drivers `web`, `API` (HTTP GET/PUT against a local or live host), `code` (a single test file or a node call), `device` (real phone or browser). D1 does not apply.
- Live public deploy: IJUSTUS journeys are the entry; the library's slip rule is the same code (`docs/FOOD-RESCUE.md:15-24`).

## Flows and cases

### F1. Library desk and shelves: find an item and borrow it (the protocol's first use)

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F1.1 | Read the shelf's terms through get_terms / catalog action | Terms show 30-minute window, loan due 90 minutes after window start, max 3 loans, 1 renewal in last 30 min, billing "None", no name/email/account | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:15-26` |
| F1.2 | Open the desk page and call get_desk | Desk lists exactly its shelves (Mimir, Reference), says it lends nothing itself and holds no name/email | web | FREE | no | NOT RUN | NOT RUN | `sites/desk/desk_logic.js:16` |
| F1.3 | Call get_catalog on Mimir shelf (11 items) and Reference shelf (5 tables) | Every item has id, title, summary, tags, reference_only flag and a reason when true | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:207` |
| F1.4 | Borrow one lendable item on a shelf through the bridge window and confirm | Window opens on the shelf origin, asks no name/email, returns slip {slip_id,item_id,issuer_origin,terms_version,terms_hash,issued_at,due_at,key_id,signature} | web | FREE | no | NOT RUN | NOT RUN | `sites/mimir/bridge/borrow-window.js:36` |
| F1.5 | Borrow, then cancel in the shelf window | Tool returns ok false with the visitor-cancelled reason; no loan stored | web | FREE | no | NOT RUN | NOT RUN | `sites/mimir/bridge/borrow-window.js:123; sites/mimir/bridge/borrow-window.js:167; sites/mimir/bridge/borrow-window.js:180-181` |
| F1.6 | Inspect slip_id of a fresh slip | Matches s_<due base36 secs>_<6 of terms_hash>_<8 of sha256> so a shelf can tell ended/changed terms without storage | code | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:6` |
| F1.7 | Request a slip for a 30-minute window with a published signature, and for one with none | Published window gives slip; unpublished window refused slip_unavailable, never an unsigned slip | code | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:364` |
| F1.8 | After borrowing, desk record_loan verifies and keeps the slip | Desk keeps only verified slips, in this tab's sessionStorage; closing the tab drops them | web | FREE | no | NOT RUN | NOT RUN | `sites/desk/site-actions.js:56` |
| F1.9 | Ask the desk chat (own key) for an item that lives on a shelf | Desk agent asks the shelf network, hands the visitor the slip exactly, never invents one | web | CHEAP | no | NOT RUN | NOT RUN | `sites/desk/library_desk.hocon:42; sites/desk/library_desk.hocon:97-98` |
| F1.10 | Open a borrowed item's preview via open_item | Public card for the item opens until due_at; after due_at refused loan_ended | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/site-actions.js:23` |

### F2. Loan lifecycle on a shelf: renew, return, limits, due, reference-only

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F2.1 | Try to borrow a reference-only item (Constitution preamble; raw oysters at kitchen) | Refused reference_only with the shelf's reason; a reading-room view is offered, no slip exists | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:442-443` |
| F2.2 | Borrow the same item twice in one browser | Second refused already_on_loan | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:456` |
| F2.3 | Borrow a 4th item with 3 live loans | Refused loan_limit naming the max | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:463` |
| F2.4 | Renew before the last 30 minutes | Refused too_early_to_renew with the opening time | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:521` |
| F2.5 | Renew inside the last 30 minutes | New slip issued from the old; renewals counter 1 | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:543` |
| F2.6 | Renew a second time | Refused renewal_limit | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:517` |
| F2.7 | Renew on a shelf whose terms set max_renewals 0 (a kitchen ticket) | Refused no_renewals with the shelf's reason | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:514` |
| F2.8 | Renew or return a slip this browser does not hold | Refused not_your_loan | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:511` |
| F2.9 | Return a loan early | Loan removed from storage; item can be borrowed again | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:558` |
| F2.10 | Wait past due_at (clock stub) and look at the loans list | Loan pruned, max-3 count frees up; the shelf says it returned itself | code | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:26` |
| F2.11 | Clear shelf localStorage then borrow beyond 3 | Limit resets: documented as a courtesy, not enforcement; page must not claim otherwise | web | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:36` |
| F2.12 | Open a shelf in a browser that blocks localStorage | Falls back to in-memory storage, loans still work for the page, no crash | web | FREE | no | NOT RUN | NOT RUN | `sites/mimir/library.js:391; :424` |
| F2.13 | On a kitchen, claim a lot with a later pickup slot (slots_ahead) | Slots listed with starts_at, pickup_by, due_at; unknown slot refused slot_unavailable | API | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/library.js:453` |

### F3. Check a slip: valid, forged, changed terms, ended (desk check box)

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F3.1 | Paste a fresh slip into "Check a slip yourself" | State verified, detail names key and due time | web | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:109` |
| F3.2 | Change one character of due_at and check | bad_signature | web | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:101` |
| F3.3 | Remove the signature field | unsigned | code | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:77` |
| F3.4 | Remove another signed field (terms_hash) | bad_signature naming the missing field | code | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:81` |
| F3.5 | Slip naming an origin that is not one of the desk's shelves | unknown_issuer | code | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:85` |
| F3.6 | Shelf's manifest key unreachable or browser lacks Ed25519 | key_unavailable, never a pass | code | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:88` |
| F3.7 | Slip from older catalog/terms hash | terms_changed: Borrow again | code | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:104` |
| F3.8 | Slip after due_at | loan_ended: it returned itself | code | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:107` |
| F3.9 | Valid slip with a wrong key_id | Still verifies or fails by signature only; key_id cannot make a forgery pass | code | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:35` |
| F3.10 | A forged slip that is also ended | Forgery reported before anything else | code | FREE | no | NOT RUN | NOT RUN | `sites/desk/slips.js:65; sites/desk/slips.js:101; sites/desk/slips.js:107 UNVERIFIED: sites/desk/slips.js:65 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F3.11 | Copy a valid slip to another browser | Verifies there too (a slip is not tied to a visitor); only public card opens - page must say so | web | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:34` |

### F4. Agent surfaces: manifests, MCP, bridge window, caller allow-list, bring-your-own-key chat

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F4.1 | GET each shelf /agent-manifest.json | slips block holds JWK, key_id, issuer_origin, terms_version, terms_hash, signed_through; no private key | API | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:8` |
| F4.2 | GET /agent-mcp.json on each agentified site | Valid JSON; tool names equal the tools the page registers (both ways) | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/site-actions.js:17-23` |
| F4.3 | Run the manifest/registered-tools agreement test | A tool in a manifest with no registration, or a registration no manifest lists, fails the test | code | FREE | no | NOT RUN | NOT RUN | `tests/agent-words.test.mjs:99; sites/neighbors/tests/assistant.test.mjs:28; sites/kitchen/tests/agentified.test.mjs:6-16 (imports only; UNVERIFIED: the assertion line in agentified.test.mjs was not pinned)` |
| F4.4 | Open a shelf bridge from a site not on its caller list | Call refused; list holds exact origins with port, never "*" | web | FREE | no | NOT RUN | NOT RUN | `sites/mimir/bridge/borrow-window.js:18-20 (CALLERS holds exact origin(s); doc comment at :16-17 says never "*")` |
| F4.5 | Call a bridge action with a spoofed origin field | Browser-stamped origin wins; no site can speak as another | web | FREE | no | NOT RUN | NOT RUN | `sites/mimir/bridge/bridge-actions.js:21 (CALLERS = BorrowWindow.CALLERS; doc :18-19)` |
| F4.6 | GET /bridge/ headers on a deployed shelf | Own CSP with frame-ancestors listing only the callers; page elsewhere is frame-ancestors none | API | FREE | no | NOT RUN | NOT RUN | `scripts/deploy-headers.mjs:105-107` |
| F4.7 | GET /agent-manifest.json and /slips/*.json cross-origin | Access-Control-Allow-Origin * on public agent files and shards only | API | FREE | no | NOT RUN | NOT RUN | `scripts/deploy-headers.mjs:98; scripts/deploy-headers.mjs:102; protocol/tests/deploy-headers.test.mjs:72-73` |
| F4.8 | GET /.well-known/nsdeploy.json and nsdeploy-agent.json | Both parse; nsdeploy.json has protocol "nsdeploy-link/v1" and url "shelf_mimir" (it names the network, not an origin; plan expected result corrected in fix round 2) | API | FREE | no | NOT RUN | NOT RUN | `sites/mimir/.well-known/nsdeploy.json:1-18; scripts/deploy-headers.mjs:23` |
| F4.9 | Run the agentic-web check_site.mjs on each deployed site | 0 FAIL (the build log recorded 0 FAIL, 1 WARN on http localhost) | code | FREE | no | NOT RUN | NOT RUN | `docs/BUILD-LOG.md:19` |
| F4.10 | Open a site chat with no key | Chat asks for the visitor's own model key, keeps it only in that browser; site works without it | web | FREE | no | NOT RUN | NOT RUN | `README.md:80-83` |
| F4.11 | Use a rejected key / rate limit / unreachable service / timeout | Short message, never shows the key, page keeps working | code | FREE | no | NOT RUN | NOT RUN | `tests/model-failure.test.mjs:169; tests/model-failure.test.mjs:175; tests/model-failure.test.mjs:181; tests/model-failure.test.mjs:187; tests/model-failure.test.mjs:195 (todo test: runtime wording says 'AI provider')` |
| F4.12 | Run the agent-words test on every network and hocon | No agent text calls food safe; prompts under budget; network matches hocon | code | FREE | no | NOT RUN | NOT RUN | `tests/agent-words.test.mjs:40; tests/agent-words.test.mjs:80; tests/agent-words.test.mjs:90; tests/agent-words.test.mjs:99; tests/agent-words.test.mjs:115` |
| F4.13 | Scripted-model walk for each site agent (kitchen, shelter, pantry, neighbours, desk, shelves) | Tools called with valid args, refusals relayed verbatim | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/tests/scripted_model.mjs:28; sites/kitchen/tests/scripted_model.mjs:57-64` |
| F4.14 | GET /runtime/sandbox-worker.js headers | CSP default-src none, connect-src none | API | FREE | no | NOT RUN | NOT RUN | `scripts/deploy-headers.mjs:20` |

### F5. Donor (Juniper Row Kitchen, Calder Street Bakery): lots, standing requests, release a pickup ticket, the door

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F5.1 | Call get_lots on a kitchen | Lots with kind, contains list, hold window; raw oysters present as reference_only | API | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/site-actions.js:112; sites/kitchen/site-actions.js:113-114 (get_lots definition and description)` |
| F5.2 | Call get_ticket_terms | Terms list what the kitchen handles; says end times are the demo's own rule | API | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/site-actions.js:140` |
| F5.3 | Donor offers a lot from its device | Signed offer link with portions count; offer names receiver key | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:436` |
| F5.4 | Claim a lot as the receiver (claim_lot) | Returns only ticket reference {issuer_origin,slip_id}, never the signature | API | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/site-actions.js:168` |
| F5.5 | Claim a lot not ready yet | Refused not_ready with expected time | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/stock.js:137` |
| F5.6 | Claim a lot marked gone / collected | Refused gone / collected | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/stock.js:127-130` |
| F5.7 | Claim a lot that did not turn up this round | Refused not_this_round | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/stock.js:134` |
| F5.8 | Claim a lot another site holds in the window | Refused lot_taken | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/library.js:460` |
| F5.9 | Standing request with diet tags/allergens to avoid, offer a non-matching lot | Kitchen code (not the agent) drops it: does_not_fit | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/requests.js:211` |
| F5.10 | Post a request with no caller origin or unlisted receiver | Refused no_caller / bad_request | API | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/requests.js:117-132` |
| F5.11 | Fill the kitchen's standing-request list | Refused requests_full | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/requests.js:136` |
| F5.12 | Donor marks a lot gone (eaten, dropped, spoiled) | Offers get a signed withdrawn link; door refuses it withdrawn | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:462` |
| F5.13 | Withdrawal signed by another device | Refused wrong_signer | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:465` |
| F5.14 | Call release_ticket | Removes ticket from this browser only; ticket cannot be cancelled (documented) | API | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/site-actions.js:214` |
| F5.15 | Call show_pickup at the door | Door shows one-time code and the lot's bag code when turned on | web | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/site-actions.js:246` |
| F5.16 | Door asked to hand over a lot the donor never offered | Refused not_offered | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:665` |
| F5.17 | Phone signs a stale or wrong challenge | Refused wrong_challenge | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:669` |
| F5.18 | Collect the same lot twice | Second refused already_collected | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:672` |
| F5.19 | Door after withdrawal | Refused withdrawn | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:662` |
| F5.20 | Chilled lot read above chilled_max / hot lot below hot_min | temperature_breach with the demo's own rule wording | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:691-694` |
| F5.21 | Bag codes on: receiver names a different bag code | Refused wrong_bag | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:539` |
| F5.22 | Run kitchen cases against the bakery | Same refusals; bakery shares library.js, custody.js (identical files test) | code | FREE | no | NOT RUN | NOT RUN | `scripts/vendor.mjs:17-19; scripts/vendor.mjs:24; scripts/vendor.mjs:40-58` |
| F5.23 | Custody reading with temp_c NaN, Infinity or a string on a chilled and a hot lot | temperatureOk refuses temperature_breach; only a finite number inside the rule passes | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:687-690; sites/shelter/custody.js:687-690` |

### F6. Receiver (Harbor Lane Shelter, Larkmoor Community Fridge): needs, ticket by reference, expect, arrival, problem note

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F6.1 | Call get_intake on shelter and fridge | Tonight's needs, expected lots, what each turned down and why | API | FREE | no | NOT RUN | NOT RUN | `sites/shelter/site-actions.js:29` |
| F6.2 | expect_delivery with {issuer_origin, slip_id} | Page fetches kitchen shard, finds lot by slip_id tag, verifies signature, rebuilds ticket | API | FREE | no | NOT RUN | NOT RUN | `sites/shelter/ticket-ref.js:101-172` |
| F6.3 | expect_delivery with extra fields (a signature) | Exactly two fields accepted | API | FREE | no | NOT RUN | NOT RUN | `sites/shelter/site-actions.js:62-66` |
| F6.4 | Reference naming an origin outside the partner list | Refused unknown_issuer before any fetch | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/ticket-ref.js:101` |
| F6.5 | Reference with a malformed slip_id | Refused bad_slip_id | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/ticket-ref.js:105` |
| F6.6 | Reference naming older terms | Refused terms_changed | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/ticket-ref.js:112` |
| F6.7 | Reference to a ticket the kitchen does not publish | Refused slip_not_found | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/ticket-ref.js:172` |
| F6.8 | Kitchen site down during expect | Refused kitchen_unreachable | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/ticket-ref.js:170` |
| F6.9 | Shard signatures that do not verify | Refused bad_signature | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/ticket-ref.js:167` |
| F6.10 | Ticket that verifies with under 30 minutes left | Refused too_close_to_safe_time (code name; wording says lot end, not safe) | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:178` |
| F6.11 | Fourth expected lot when max is 3 | Refused intake_full | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:182` |
| F6.12 | Arrival check on a record for another site | Refused wrong_destination | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:222` |
| F6.13 | Arrival signed from a device other than the one in the offer | Refused wrong_device | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:225` |
| F6.14 | Arrival before pickup | Refused not_picked_up | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:228` |
| F6.15 | Record with no donor offer | Door will not sign received | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:238` |
| F6.16 | Record of a run already ended | Refused run_ended | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:219` |
| F6.17 | Count more portions than sent / fewer than 1 | Refused bad_count | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:320` |
| F6.18 | Reading with no number (empty, null, list) | Shown as no temperature; lot can only be refused, never read as 0 C | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:242-243; sites/shelter/tests/arrival.test.mjs:250` |
| F6.19 | Type 630 for 63 as a driver temperature reading | Nothing signed; asks "Did you mean 63 or 6.3?" | web | FREE | no | NOT RUN | NOT RUN | `sites/driver/script.js:313-315; docs/FOOD-RESCUE.md:83` |
| F6.20 | Add a problem note within 24 h of received | One note, fixed reasons; run still ended received | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:347-360` |
| F6.21 | Problem note after 24 h or by another device | Refused too_late / wrong_device | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:360` |
| F6.22 | Refuse with a free-text reason | Refused bad_reason; fixed reasons only | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:302` |
| F6.23 | Run F6 cases against the pantry fridge | Same results; identical files | code | FREE | no | NOT RUN | NOT RUN | `scripts/vendor.mjs:20; scripts/vendor.mjs:24; scripts/vendor.mjs:40-58 UNVERIFIED: vendor.mjs:20 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F6.24 | Receiver signs for a lot no donor offered to it and whose ticket it did not take | Refused not_offered: "No donor offered this lot to ..."; with an offer the door proceeds | code | FREE | no | NOT RUN | NOT RUN | `sites/shelter/intake.js:234-238` |

### F7. Driver phone: accept, pickup challenge, checkpoints, short/lost, reroute, give back, hand on, end, evening key, alerts

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F7.1 | Driver accepts a run | Phone key enters the chain; accepted link names the destination | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/script.js:47` |
| F7.2 | Pick up at the door with the one-time code | Phone signs the displayed code; chain gains picked_up | device | FREE | yes | NOT RUN | NOT RUN | `sites/kitchen/custody.js:669` |
| F7.3 | Copy a driver's chain to another phone and try to collect | Cannot sign: key is non-extractable, door refuses | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/script.js:47` |
| F7.4 | Donor device tries to accept as driver | Refused wrong_signer | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:471` |
| F7.5 | Accept naming a site other than the one the lot was offered to | Refused unless a signed reroute | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:477` |
| F7.6 | Add checkpoints with a reading | Chain extends; reading labelled manual | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/script.js:317; sites/kitchen/custody.js:524; sites/shelter/intake.js:262` |
| F7.7 | Record short, then lost | Short count only goes down; lost ends the run | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:519` |
| F7.8 | Reroute to another listed receiver with a fixed reason | New receiver checks whole record | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:504; :507; :531 (receiverKey && link.key !== receiverKey: only the new receiver's key may sign received); sites/kitchen/tests/custody.test.mjs:144-154 (a reroute moves the destination, only the new receiver can sign). UNVERIFIED: the fixed reroute reason list was not pinned` |
| F7.9 | Give a run back before pickup | released; any driver may accept again | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:43 (released: by driver, after accepted); :27 (accepted may follow released, so any driver may accept again); :488-489 (giving a run back needs a reason)` |
| F7.10 | Hand a lot on to a named phone, share in per-mille | Only that phone can take over; first phone's later links refused | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:494-498` |
| F7.11 | Another phone tries to take over | Refused wrong_signer | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:481` |
| F7.12 | Open the driver page on two evenings | New key each 06:00-06:00; a run keeps its accepting key to the end | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/script.js:6-8 UNVERIFIED: sites/driver/script.js:6-8 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F7.13 | Press End on a run with food on it | Needs a second press within 10 seconds | web | FREE | no | NOT RUN | NOT RUN | `docs/FOOD-RESCUE.md:82` |
| F7.14 | Turn on "Tell me when a new run opens" and open a run from another device | Notification where allowed, buzz, tone and title change; page says nothing tells the driver when closed | device | FREE | yes | NOT RUN | NOT RUN | `docs/FOOD-RESCUE.md:108` |
| F7.15 | Driver page on Chrome before 137 / old Android WebView | Signs via vendored noble fallback; page says keys sit in IndexedDB bytes | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/ed25519.js:1-4 UNVERIFIED: sites/driver/ed25519.js:1-4 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F7.16 | Load the driver page with no network after a first visit; write a record | No offline page shell: sw.js "caches nothing and fetches nothing" and only handles notificationclick. A write the relay did not get waits in the outbox (cap 50) and status reads offline (plan expected result corrected in fix round 2) | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/sw.js:1-4; sites/driver/relay-link.js:29; :34; sites/driver/relay-link.js:29; sites/driver/relay-link.js:34; sites/driver/relay-link.js:318; sites/driver/relay-link.js:364` |
| F7.17 | Phone clock off by over a minute | Line says "This phone's clock is N min behind/ahead of the relay's: set it to the network time, or the room may refuse what it signs" when skew exceeds 60 s (sites/driver/relay-link.js:749-754, not room-bar.js) | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/relay-link.js:738-741; sites/driver/relay-link.js:749-754; sites/driver/relay-link.js:770; relay/tests/relay-link.test.mjs:181` |
| F7.18 | Accept and do nothing for 30 minutes | Run opens to other drivers | code | FREE | no | NOT RUN | NOT RUN | `relay/relay.js:35` |
| F7.19 | Two phones accept the same run | First accepted holds; second told so and signs nothing | code | FREE | no | NOT RUN | NOT RUN | `relay/relay.js:626` |
| F7.20 | Driver page is sent a run whose ticket no partner donor signed (offered under any key) | Ignored with bad_ticket "The relay sent a run whose ticket no partner donor signed"; no run shown | code | FREE | no | NOT RUN | NOT RUN | `sites/driver/relay-link.js:505-507` |
| F7.21 | Driver and room pages show clock times | Times shown in UTC and labelled; driver alerts clear when handled (176791e) | web | FREE | no | NOT RUN | NOT RUN | `sites/driver/script.js:692-699; sites/driver/script.js:181` |

### F8. Custody and exchange protocol: vectors, JS/Python/fallback agreement, version drift

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F8.1 | Edit, reorder or drop a link | broken_chain | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:412` |
| F8.2 | Alter link content | bad_signature | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:417` |
| F8.3 | Link after an event it cannot follow; second problem report | bad_order | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:420-423` |
| F8.4 | Link time running backwards or into the future | bad_time | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:429` |
| F8.5 | Chain over max_links | too_long | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:380` |
| F8.6 | Chain not starting with the donor's ticket | bad_chain | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:377` |
| F8.7 | Offer not signed by this donor's own device | not_our_offer | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:436` |
| F8.8 | Offer value fraction, extra field (money), over max_credits, not an object; portions 0 | bad_link for each; no divide by zero | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:447-448 (portions: whole number at least 1, so 0 and fractions are bad_link and nothing divides by zero); sites/kitchen/custody.js:451-452 (credits integer 0..max_credits check: value must be {credits}, an extra money field, a fraction, over max_credits or a non-object is bad_link)` |
| F8.9 | Received for a site the run was not going to | wrong_destination | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:535` |
| F8.10 | Received signed by driver or donor, or a device other than the offer's receiver key | wrong_signer | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:529-532` |
| F8.11 | Run vectors against custody.js, exchange.js, slips | Every vector matches expected verdict | code | STAGE | no | NOT RUN | NOT RUN | `protocol/tests/vectors.test.mjs:14-16` |
| F8.12 | python3 -I protocol/py/test_vectors.py | Python checker agrees on every vector | code | FREE | no | NOT RUN | NOT RUN | `protocol/py/test_vectors.py:1-8` |
| F8.13 | python3 -I protocol/py/diff_test.py on random chains | JS, fallback and Python answer the same | code | FREE | no | NOT RUN | NOT RUN | `protocol/py/diff_test.py:1-6` |
| F8.14 | Add a refusal code with no vector (mutation of the repo) | coverage.test fails | code | STAGE | no | NOT RUN | NOT RUN | `protocol/tests/coverage.test.mjs:17; protocol/tests/coverage.test.mjs:22; protocol/tests/coverage.test.mjs:27; protocol/tests/coverage.test.mjs:37; protocol/tests/coverage.test.mjs:46; protocol/tests/coverage.test.mjs:54` |
| F8.15 | compat-check.mjs against the deployed custody.js (before any rules deploy) | Reports chains new code takes and old refuses (fail-closed) and bad-value offers old code takes | code | FREE | yes | NOT RUN | NOT RUN | `scripts/compat-check.mjs:1-6; scripts/compat-check.mjs:35 UNVERIFIED: compat-check.mjs:1-6 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F8.16 | Run the survive/equivocation/custody simulations | No run ever collects twice or credits twice | code | STAGE | no | NOT RUN | NOT RUN | `protocol/tests/survive.sim.mjs:1-8 UNVERIFIED: survive.sim.mjs:1-8 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F8.17 | Exchange: poster accepts their own post | self_accept | code | FREE | no | NOT RUN | NOT RUN | `protocol/exchange.js:440` |
| F8.18 | Exchange step signed by a stranger | wrong_signer | code | FREE | no | NOT RUN | NOT RUN | `protocol/exchange.js:452` |
| F8.19 | Join twice, rate twice | joined_twice / rated_twice | code | FREE | no | NOT RUN | NOT RUN | `protocol/exchange.js:456` |
| F8.20 | Step after the offer lapsed | lapsed | code | FREE | no | NOT RUN | NOT RUN | `protocol/exchange.js:459` |
| F8.21 | Out-of-order and broken exchange chain | out_of_order / broken_chain | code | FREE | no | NOT RUN | NOT RUN | `protocol/exchange.js:405-425` |
| F8.22 | Verify a chain twice, then a chain with one changed byte; fill the cache past its bound | A passed signature is found in the bounded cache keyed by the link hash; a changed link never hits; the cache does not grow without bound | code | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/custody.js:414-415; tests/mutations.json:713-732` |

### F9. Room relay: rooms, seats, recovery, first-accept, lapse, limits, cards/marks, relay down

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F9.1 | POST /v1/rooms | 201 with room id, one seat token per site; 5 new rooms an hour per address | API | STAGE | no | NOT RUN | NOT RUN | `relay/worker.js:15-19` |
| F9.2 | GET /v1/rooms/<id> | Lists keys bound, waiting sites, handovers, lapse_minutes | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:174` |
| F9.3 | GET a room that does not exist | 404 no_room | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:166` |
| F9.4 | GET a path outside /v1/ | 404 not_found (live: GET /v1/x returned 404 on 2026-12-27) | API | FREE | no | PASS 2026-12-27 (GET https://relay.altruist.work/v1/x returned 404) | NOT RUN | `relay/relay.js:156` |
| F9.5 | PUT a chain with a bad id / bad json / wrong id | 400 bad_chain / bad_json / wrong_id | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:597-600` |
| F9.6 | PUT a run whose ticket no partner donor signed | 403 unknown_issuer | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:605` |
| F9.7 | PUT a record that replaces rather than extends | 409 conflict; relay never lets a record be replaced | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:626` |
| F9.8 | Two PUTs accepting at once | One wins; other told so | API | STAGE | no | NOT RUN | NOT RUN | `relay/tests/relay.test.mjs:86; relay/tests/relay.test.mjs:193` |
| F9.9 | A site's first device key brings its seat | Bound to the site; seat used; a second device with no seat refused | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:8-13 UNVERIFIED: relay/relay.js:8-13 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F9.10 | Take a site over with the 12-character recovery code | Relay keeps SHA-256 of code only; new phone signs in; room shows change | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:266-267` |
| F9.11 | Ten wrong recovery codes | Lock 15 minutes, then ten more tries | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:71-73` |
| F9.12 | A site in the room makes new join links | Old links stop working | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:269-270 (seats/reissue); relay/relay.js:368,372-379 (replacing any seat it had: an old link stops working)` |
| F9.13 | Body over 64 KB / room over 2 MB / over 300 open rooms | 413 too_big / room_full | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:143` |
| F9.14 | PUT a card and a gone/collected mark with a time over 5 minutes from relay clock | 400 bad_time | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:949` |
| F9.15 | 51st card / 501st mark | 429 room_full | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:975` |
| F9.16 | Room idle 7 days | Expires; cards end at their until time | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:31-33` |
| F9.17 | Stop the relay while pages are open | Every page works alone and says so; records wait on the phone and go oldest first | web | STAGE | no | NOT RUN | NOT RUN | `docs/FOOD-RESCUE.md:114` |
| F9.18 | Relay serves a chain with a changed link | Page runs Custody.verify on the relay's record, fails, and ignores it with code bad_record "The relay sent a record that doesn't verify. Ignored." (ignored, not drawn as broken; plan expected result corrected in fix round 2) | code | STAGE | no | NOT RUN | NOT RUN | `sites/kitchen/relay-link.js:500-502 (same file vendored to every site); relay/tests/relay-link.test.mjs` |
| F9.19 | Dump the room's records | No names, phone numbers or places; only keys, times, fixed reasons, counts | API | STAGE | no | NOT RUN | NOT RUN | `docs/FOOD-RESCUE.md:109` |
| F9.20 | Run the relay worker tests | Durable-object worker answers as the node server | code | STAGE | no | NOT RUN | NOT RUN | `relay/tests/worker.test.mjs:49-62` |
| F9.21 | Verify relay.altruist.work deployment and RELAY_ISSUERS from the build | Relay refuses unknown issuers; var not "{}" in prod | API | FREE | yes | NOT RUN | N/A | `relay/wrangler.toml:1-8` |
| F9.22 | Open the room bar with recovery code visible and let it redraw | Redraw does not clobber a code opened mid-read (4e2f93a) | web | FREE | no | NOT RUN | NOT RUN | `sites/driver/room-bar.js:92` |
| F9.23 | Record a screen on a join link | Status bar and address expose the seat/room key (video script bans hovering) | web | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:17` |
| F9.24 | PUT an acceptance stamped 5 minutes ahead into a wave of the offer that has not opened (relay clock + 30 s) | Refused 425 too_early with opens_at; the same acceptance stamped in the open wave (2 min fast) is taken; skew under 30 s is taken | code | FREE | no | NOT RUN | NOT RUN | `relay/relay.js:46; relay/relay.js:546-556; relay/tests/relay.test.mjs:659-678` |
| F9.25 | One donor offers the same lot twice (here or in another room) under one key; a second donor offers the same lot | Offers are kept per donor key and part; the same donor's two offers show to both receivers as a double offer with both signed offers; a different donor's offer is not a double offer | code | FREE | no | NOT RUN | NOT RUN | `relay/relay.js:39-41; relay/relay.js:473; relay/relay.js:478-488` |
| F9.26 | Read a run that has not moved, then one that has (lapse, double offer) | An unmoved run is not re-checked; a moved run (lapse or double offer) is re-checked | code | FREE | no | NOT RUN | NOT RUN | `relay/relay.js:444-446 UNVERIFIED: relay/relay.js:444-446 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F9.27 | Open a recovery code on the room bar, then let a poll redraw | The recovery code stays on screen and is not redrawn over mid-read (4e2f93a) | web | FREE | no | NOT RUN | NOT RUN | `sites/kitchen/room-bar.js:90-93; sites/kitchen/room-bar.js:126-128` |

### F10. Wren Hollow neighbours' board: posts, offers, steps, steward, words

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F10.1 | get_board and open a post | Posts, offers and steps listed; no names | web | FREE | no | NOT RUN | NOT RUN | `sites/neighbors/site-actions.js:51` |
| F10.2 | take_step: offer, accept, rate | Only the poster accepts a different phone's offer; each step signed | web | FREE | no | NOT RUN | NOT RUN | `sites/neighbors/site-actions.js:102` |
| F10.3 | get_hours and the time bank | Hours add up from signed steps only | API | FREE | no | NOT RUN | NOT RUN | `sites/neighbors/site-actions.js:137` |
| F10.4 | Report and hide a post as steward / non-steward | not_steward / wrong_epoch for a stranger; hidden list capped 500 | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:905-906 (not_steward); relay/relay.js:908-909 (RULES.max_hidden, status 429 full)` |
| F10.5 | Sealed words over 4096 bytes | 400 bad_words | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:718` |
| F10.6 | Private talk over 200 messages or 4096 bytes | 429 full | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:831` |
| F10.7 | Member card for 301st phone | 429 full | API | STAGE | no | NOT RUN | NOT RUN | `relay/relay.js:787` |
| F10.8 | Run the neighbours assistant test | Assistant does not promise what code won't sign | code | FREE | no | NOT RUN | NOT RUN | `sites/neighbors/tests/assistant.test.mjs:28; sites/neighbors/tests/assistant.test.mjs:44; sites/neighbors/tests/assistant.test.mjs:57` |
| F10.9 | tests/e2e/neighbors.e2e.mjs on a local build | Board walk passes in headless Chromium | web | STAGE | no | NOT RUN | NOT RUN | `tests/e2e/neighbors.e2e.mjs:1-6 (CI/Chromium only) UNVERIFIED: neighbors.e2e.mjs:1-6 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |

### F11. Quillbrook city: invariants, trouble switches, Break it, recorded run, credits

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F11.1 | Open city.ijustus.com cold | First screen shows the story and the (empty) dispatcher box; clock starts at 60x without a click | web | FREE | no | NOT RUN | NOT RUN | `sites/city/index.html:21-22; sites/city/index.html:29-30; sites/city/index.html:95; sites/city/script.js:19` |
| F11.2 | Read the live invariants list | Each invariant {ok,text} shown with its label; none red on the default seed | web | FREE | no | NOT RUN | NOT RUN | `sites/city/city.js:2669` |
| F11.3 | Switch each trouble (relay down, forger, fast clock, donor offers twice) | Invariants stay true or the site says which was broken and why | web | FREE | no | NOT RUN | NOT RUN | `sites/city/sim.js:187 UNVERIFIED: sim.js:187 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F11.4 | Open Break it and run the three attacks on live chains | Each flipped link refused (flipOne) and the refusal reads as refused | web | FREE | no | NOT RUN | NOT RUN | `sites/city/break.js:55` |
| F11.5 | Open the city with no model key | Recorded run of the city desk agents plays | web | FREE | no | NOT RUN | NOT RUN | `sites/city/replay.js:9 (recorded run for visitors without a model key); sites/city/tests/replay.test.mjs:20 (the recording holds no key); sites/city/index.html:133-135; sites/city/chat-dress.js:5-6 (a visitor without a key still sees the recorded run). UNVERIFIED: the page was not opened in a browser UNVERIFIED: sites/city/chat-dress.js:5-6 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F11.6 | Credit tests: loop, copy, fork, one person with fresh keys | No credit minted | code | STAGE | no | NOT RUN | NOT RUN | `sites/city/tests/credit.test.mjs:63; sites/city/tests/credit.test.mjs:69; sites/city/tests/credit.test.mjs:102; sites/city/tests/credit.test.mjs:160; sites/city/tests/credit.test.mjs:191` |
| F11.7 | Vouch and drop-off note checks | Wrong run, sender or phone refused | code | STAGE | no | NOT RUN | NOT RUN | `sites/city/tests/trust.test.mjs:17; sites/city/tests/trust.test.mjs:35; sites/city/tests/trust.test.mjs:125; sites/city/tests/trust.test.mjs:161` |
| F11.8 | Place stamps for another district, time or wave | Refused | code | STAGE | no | NOT RUN | NOT RUN | `sites/city/tests/witness.test.mjs:17; sites/city/tests/witness.test.mjs:54` |
| F11.9 | node sites/city/tests/fuzz.mjs --seed 9 --runs 6 | No invariant breaks | code | STAGE | no | NOT RUN | NOT RUN | `sites/city/tests/fuzz.mjs:7-8; sites/city/tests/fuzz.mjs:133; sites/city/tests/fuzz.mjs:157; sites/city/tests/fuzz.mjs:188 (file comment :11: not in run-all, one history takes about a minute) UNVERIFIED: fuzz.mjs:7-8 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F11.10 | Map labels (placeLabels, 640x480 map) | No building's name covers another at the 640x480 size the test uses (phone width and 1280x900 are not tested by this file: UNVERIFIED; plan check corrected in fix round 2) | web | FREE | no | NOT RUN | NOT RUN | `sites/city/tests/map-labels.test.mjs:11; sites/city/tests/map-labels.test.mjs:23; sites/city/tests/map-labels.test.mjs:35` |
| F11.11 | tests/e2e/city.e2e.mjs on a local build | Passes | web | STAGE | no | NOT RUN | NOT RUN | `tests/e2e/city.e2e.mjs:1-5 UNVERIFIED: city.e2e.mjs:1-5 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F11.12 | Ask the city agent (own key) to act as a donor (release_food) | Tools act on the simulated parties only | web | CHEAP | no | NOT RUN | NOT RUN | `sites/city/site-actions.js:141` |
| F11.13 | Ask the city agent (own key) to act as a driver (take_run) | Acts on the simulated driver only; first acceptance wins, a second reads as refused | web | CHEAP | no | NOT RUN | NOT RUN | `sites/city/site-actions.js:156` |
| F11.14 | Ask the city agent (own key) to act as a receiver (receive_run) | Acts on the simulated receiver only; no real device or room is touched | web | CHEAP | no | NOT RUN | NOT RUN | `sites/city/site-actions.js:174` |
| F11.15 | Ask the city agent (own key) to run attack (double_release, phantom and the other declared kinds) | Reports the real checks' verdicts; every attack refused; simulated parties only | web | CHEAP | no | NOT RUN | NOT RUN | `sites/city/site-actions.js:250` |
| F11.16 | Break it: phantom attack, a donor's lot offered from the forger's own key | The real door refuses it; no credit or vouch is counted | web | FREE | no | NOT RUN | NOT RUN | `sites/city/city.js:118; sites/city/city.js:2269-2272` |
| F11.17 | Credit and vouch for a run no known donor offered, or whose named receiver did not end it | Not counted; only runs a known donor offered and its named receiver ended earn credit | code | FREE | no | NOT RUN | NOT RUN | `sites/city/city.js:1092; sites/shelter/intake.js:234-238; sites/city/tests/trust.test.mjs:125 (code-reading pin; UNVERIFIED: the exact rule line was not independently confirmed)` |

### F12. Landing page and cross-site navigation, public claims

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F12.1 | Open ijustus.com and follow every site link | Seven live links resolve; desk/library link target is stated (UNVERIFIED: no live desk/mimir/reference host found) | web | FREE | no | NOT RUN | NOT RUN | `sites/home/index.html:15; sites/home/index.html:23-29; sites/home/index.html:31` |
| F12.2 | Read every site for the fictional-organizations notice | Says demo, no real food moves, nobody named, nothing charged, not food-safety advice | web | FREE | no | NOT RUN | NOT RUN | `README.md:13` |
| F12.3 | Home leads with the story | Story-first home; no dispatcher box on first screen | web | FREE | no | NOT RUN | NOT RUN | `sites/home/index.html:12; sites/home/index.html:15` |
| F12.4 | GET a missing path on each site | Site's own 404 page | API | FREE | no | NOT RUN | NOT RUN | `sites/home/404.html:6` |
| F12.5 | GET /robots.txt | Present on every site | API | FREE | no | NOT RUN | NOT RUN | `sites/home/robots.txt:1-2` |
| F12.6 | Compare each public sentence with the deployed head (video script rule: record only what head does) | No claim for a feature not deployed | web | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:25` |
| F12.7 | Scan public copy for "coming / not live yet" | None (founder: write in completed state) | web | FREE | no | NOT RUN | NOT RUN | `sites/home/index.html:11; sites/home/index.html:16 (present tense); grep for coming soon / not live yet / not yet live over html, md, mjs found no match; UNVERIFIED: no dedicated test (tests/copy.test.mjs:50 tests chat-dress only)` |

### F13. Build, deploy, headers, CSP, live hosts

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F13.1 | GET / on ijustus.com, city, kitchen, bakery, shelter, pantry, driver, neighbors | HTTP 200 each (ijustus.com and city re-probed by the independent checker; the other six hosts, kitchen, bakery, shelter, pantry, driver, neighbors, were GET 200 by the fixer only: UNVERIFIED by an independent check) | API | FREE | no | PASS 2026-12-27 (GET / 200 on 8 hosts; relay GET /v1/x 404) | N/A (no hosted staging) | `ijustus.com, city.ijustus.com, kitchen.ijustus.com, bakery.ijustus.com, shelter.ijustus.com, pantry.ijustus.com, driver.ijustus.com, neighbors.ijustus.com (host list: docs/VIDEO-SCRIPT.md:27, :35; each re-GET 200 on 2026-12-27 in the fix round)` |
| F13.2 | GET the desk, mimir and reference hosts | 200 and verifies as F1/F3 (UNVERIFIED: hosts not found; guessed names did not answer) | API | FREE | yes | UNVERIFIED (hosts unknown) | N/A (no hosted staging) | `README.md:15-28` |
| F13.3 | node scripts/build-deployment.mjs to a folder with example hosts | No placeholder origin left; tickets re-signed for real issuers; fails if page blocked by own CSP | code | STAGE | no | NOT RUN | NOT RUN | `scripts/build-deployment.mjs:29-30; scripts/build-deployment.mjs:155; scripts/build-deployment.mjs:189-205` |
| F13.4 | Build with a skill dir whose runtime differs from a site's vendored copy | Build fails | code | STAGE | no | NOT RUN | NOT RUN | `scripts/build-deployment.mjs:211-219; scripts/build-deployment.mjs:244` |
| F13.5 | node scripts/vendor.mjs then run-all identical-files check | No site copy differs from its original | code | FREE | no | NOT RUN | NOT RUN | `scripts/vendor.mjs:39; :58; tests/run-all.sh:7` |
| F13.6 | GET each live site and compare CSP, nosniff, referrer policy | Matches build's per-site CSP; connect-src lists only sites it calls | API | FREE | no | NOT RUN | N/A (no hosted staging) | `scripts/deploy-headers.mjs:105` |
| F13.7 | Check no response carries two CSP on /bridge/ | One policy (the "!" replace rule) | API | FREE | no | NOT RUN | N/A (no hosted staging) | `scripts/deploy-headers.mjs:106` |
| F13.8 | Policy check reads quoted, unquoted and single-quoted attributes and > in values | No false pass | code | STAGE | no | NOT RUN | NOT RUN | `protocol/tests/deploy-headers.test.mjs:123-139; protocol/tests/deploy-headers.test.mjs:190` |
| F13.9 | GET /slips/<day>.json from another origin | Allow-Origin * | API | FREE | no | NOT RUN | N/A (no hosted staging) | `scripts/deploy-headers.mjs:102; protocol/tests/deploy-headers.test.mjs:72-73` |
| F13.10 | Check published slips cover today through 2027-03-31 at every window for each shelf and lot | No window missing; coverage through judging | code | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:12` |
| F13.11 | After a deploy host change, slips re-signed for the real origin | Old placeholder-signed slips refused unknown_issuer | code | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:38` |
| F13.12 | Search repo, history and deployed files for a signing key | None; .keys/ ignored | code | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:8` |
| F13.13 | Build-time policy check on pages with: > inside a quoted value, unquoted src, single-quoted src, empty src, text inside another attribute's value | Cross-origin script flagged in each form; empty src flagged; text inside a quoted value is never an attribute | code | FREE | no | NOT RUN | NOT RUN | `scripts/deploy-headers.mjs:120; scripts/deploy-headers.mjs:170; protocol/tests/deploy-headers.test.mjs:123-139` |

### F14. Privacy, secrets and wording (no names, no key stored, no food-safety claims)

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F14.1 | Search for a model key in repo, bundles, deployed files | None (bring your own key) | code | FREE | no | NOT RUN | NOT RUN | `README.md:80` |
| F14.2 | Load every site with network panel open | Calls only its own origin, listed partners, relay and the visitor's model service | web | FREE | no | NOT RUN | NOT RUN | `scripts/deploy-headers.mjs:76` |
| F14.3 | Search all stored records for name, email, phone, place | None: records hold device keys, times, fixed reasons, readings | code | FREE | no | NOT RUN | NOT RUN | `docs/FOOD-RESCUE.md:122` |
| F14.4 | Check what each site writes to localStorage, sessionStorage, IndexedDB | Matches the docs (loans, kept slips, evening keys, standing requests until their time) | web | FREE | no | NOT RUN | NOT RUN | `docs/SLIPS.md:26-30` |
| F14.5 | Search page, agent and hocon text for "safe", "allergen-free" | None except the declared code name too_close_to_safe_time | code | FREE | no | NOT RUN | NOT RUN | `tests/agent-words.test.mjs:1-4; sites/shelter/intake.js:178 UNVERIFIED: agent-words.test.mjs:1-4 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F14.6 | Video capture rule: no "AI/LLM" shown in crops | Chat cropped to transcript and consent cards | web | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:16` |
| F14.7 | Load pages with Trusted Types and CSP report | No violations | web | FREE | no | NOT RUN | NOT RUN | `sites/mimir/runtime/trusted-types.js:23 (policy "agentify-website"); UNVERIFIED: no require-trusted-types-for line found in scripts/deploy-headers.mjs, so a violation check has no pinned rule` |
| F14.8 | LICENSE and runtime LICENSE.txt present; noble marked change | MIT/Apache notes present | code | FREE | no | NOT RUN | NOT RUN | `README.md:85` |
| F14.9 | Read docs for stated non-guarantees | Documents not stopped: colluding courier+party, manual temperature, drivers keeping food | code | FREE | no | NOT RUN | NOT RUN | `docs/TESTING.md:88` |
| F14.10 | Load each built page and read the CSP header for require-trusted-types-for and trusted-types | Header names the trusted-types policy the page creates (agentify-website) or the case is recorded as a gap | web | FREE | no | NOT RUN | NOT RUN | `sites/mimir/runtime/trusted-types.js:23; UNVERIFIED: header rule not found in scripts/deploy-headers.mjs` |

### F15. Accessibility, responsive, browsers and phones

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F15.1 | Tab through each site | Visible focus 3px outline on every control | web | FREE | no | NOT RUN | NOT RUN | `sites/desk/styles.css:19` |
| F15.2 | Screen reader on desk, kitchen, shelter, city status regions | aria-live regions announce results and refusals | web | FREE | no | NOT RUN | NOT RUN | `sites/city/index.html:47; sites/city/index.html:53; sites/city/index.html:59; sites/city/index.html:101; sites/city/index.html:113; sites/kitchen/index.html:30; sites/kitchen/index.html:75; sites/shelter/index.html:31` |
| F15.3 | Form fields (check-slip box, request forms, door box) have labels | Every input has an associated label | web | FREE | no | NOT RUN | NOT RUN | `sites/desk/index.html:36` |
| F15.4 | prefers-reduced-motion on every site with motion | Honored on city; other sites carry no motion (UNVERIFIED: check them) | web | FREE | no | NOT RUN | NOT RUN | `sites/city/styles.css:114 (grep of sites/*/styles.css and *.html found no other animation/keyframes/reduced-motion rule)` |
| F15.5 | Contrast of text and focus ring at 4.5:1 and 3:1 | Passes WCAG 2.2 AA | web | FREE | no | NOT RUN | NOT RUN | `sites/desk/styles.css:19` |
| F15.6 | Tap targets at 400px width on driver, shelter, kitchen | At least 24 CSS px (WCAG 2.2 target size) | device | FREE | yes | NOT RUN | NOT RUN | `sites/driver/styles.css:19` |
| F15.7 | Each site at 400x800 and at 1280x900 | No horizontal scroll; city map not cut at 1280x900 | device | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:25` |
| F15.8 | Latest Chrome, Safari, Firefox, Android Chrome <137, iOS Safari | Ed25519 verdicts equal on all (native or noble) | device | FREE | yes | NOT RUN | NOT RUN | `tests/devices/webcrypto-probe.html:21-23; tests/devices/webcrypto-probe.html:57-58` |
| F15.9 | Open webcrypto-probe.html on each device | Reports native vs fallback Ed25519 | device | FREE | yes | NOT RUN | NOT RUN | `tests/devices/webcrypto-probe.html:21-23; tests/devices/webcrypto-probe.html:57-58` |

### F16. Challenge entry readiness: video, repo, submission (founder doors)

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F16.1 | Final cut length | Under 2:00; narration is the founder's own voice | device | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:4` |
| F16.2 | Every shot matches deployed head | Bag codes, counted portions, problem notes, alerts live; nothing shown that is not deployed | web | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:25` |
| F16.3 | Throwaway room, four fresh Chrome profiles, no keys/join links/recovery code on screen | Checklist passes | device | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:13-24` |
| F16.4 | Script final Jan 3, recording Jan 4-5, last deploy Jan 8, closes 2027-01-11 16:00 UTC | Dates held | device | FREE | yes | NOT RUN | NOT RUN | `docs/VIDEO-SCRIPT.md:10` |
| F16.5 | Public repo has no private RingTwice/Mimir code or secrets | Clean; README states fiction, license, run-checks | code | FREE | yes | NOT RUN | NOT RUN | `README.md:1-13` |
| F16.6 | Devpost submission read-back after posting | Fields, video link, repo link match | web | FREE | yes | NOT RUN | NOT RUN | `README.md:1-5` |
| F16.7 | Total spend | $0 apart from tests under $1 | device | FREE | yes | NOT RUN | NOT RUN | `README.md:80-83 (no publisher key exists; the visitor brings their own; the city still runs on the recording). UNVERIFIED: the $0 / under $1 figure is a founder spend ruling, not a line in the repo` |

### F17. Test infrastructure: suites, mutations, receipts

| ID | Check | Expected | Driver | Cost | Founder door | PROD | STAGING | Evidence |
|---|---|---|---|---|---|---|---|---|
| F17.1 | bash tests/run-all.sh (CI only) | Every site, relay, protocol and guards pass | code | STAGE | no | NOT RUN | NOT RUN | `tests/run-all.sh:5-12` |
| F17.2 | bash tests/check-all.sh with --mutate (CI only) | Passes incl. build and browser walks | code | STAGE | no | NOT RUN | NOT RUN | `tests/check-all.sh:5-8; tests/check-all.sh:44; tests/check-all.sh:52 UNVERIFIED: check-all.sh:5-8 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F17.3 | node scripts/mutate.mjs | Every mutation makes a named test fail; stale mutation text flagged | code | STAGE | no | NOT RUN | NOT RUN | `scripts/mutate.mjs:1-4 UNVERIFIED: mutate.mjs:1-4 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F17.4 | bash tests/receipt.sh on a clean tree | receipt-<sha>.json written; refuses dirty tree | code | STAGE | no | NOT RUN | NOT RUN | `tests/receipt.sh:20-23` |
| F17.5 | tests/copy.test.mjs | Public copy rules hold | code | FREE | no | NOT RUN | NOT RUN | `tests/copy.test.mjs:1-8 UNVERIFIED: copy.test.mjs:1-8 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F17.6 | tests/schema.test.mjs | Manifests and networks schema-valid | code | FREE | no | NOT RUN | NOT RUN | `tests/schema.test.mjs:1-6 UNVERIFIED: schema.test.mjs:1-6 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F17.7 | tests/e2e/rescue.e2e.mjs and room.e2e.mjs | Kitchen-shelter-driver and room walks pass | web | STAGE | no | NOT RUN | NOT RUN | `tests/e2e/rescue.e2e.mjs:1-5; tests/e2e/room.e2e.mjs:1-5 UNVERIFIED: rescue.e2e.mjs:1-5, room.e2e.mjs:1-5 is a file-header or doc comment; the line that does the claimed thing was not pinned (plan defect, not a product FAIL).` |
| F17.8 | Re-run proofs after each prod deploy (founder: always be testing) | GAP: nothing in the repo re-runs the proofs after a deploy; this case fails until a scheduled or after-deploy run exists and its receipt is dated | code | STAGE | yes | NOT RUN | N/A | `tests/receipt.sh:1-8; tests/receipt.sh:30 (UNVERIFIED/gap: no scheduled or after-deploy workflow found; .github/workflows listing was empty)` |
| F17.9 | Check .github/workflows and any scheduler for a run of the proofs after each prod deploy or on a timer | A workflow or cron exists that runs tests/receipt.sh (or run-all) after deploy and at least every 14 days, and its receipt is dated | code | FREE | yes | NOT RUN | NOT RUN | `tests/receipt.sh:1-8; UNVERIFIED/gap: .github/workflows listing found nothing` |

## Standards trace (documented rule -> case -> code)

| S | Documented rule | Cases | Code line |
|---|---|---|---|
| S1 | `docs/SLIPS.md:15`: Desk checks slips in a fixed order and keeps only verified ones | F3.1, F3.3, F3.5, F3.6, F3.2, F3.7, F3.8, F3.10 | `sites/desk/slips.js:77-109` |
| S2 | `docs/SLIPS.md:6`: slip_id encodes due time and terms so ended/changed terms is known without storage | F1.6, F3.7 | `sites/desk/slips.js:104` |
| S3 | `docs/SLIPS.md:12`: A window with no published signature is refused slip_unavailable; the shelf never lends unsigned | F1.7, F13.10 | `sites/mimir/library.js:364` |
| S4 | `docs/SLIPS.md:8`: Signing key is never in a public file, shard, manifest or test | F4.1, F13.12 | `scripts/gen-demo-keys.mjs` |
| S5 | `docs/SLIPS.md:35`: key_id is not signed; a wrong key_id cannot make a forgery pass | F3.9 | `sites/desk/slips.js:101` |
| S6 | `docs/SLIPS.md:26-30`: Loans live only in this browser, max 3, pruned when due | F2.3, F2.10, F14.4 | `sites/mimir/library.js:463` |
| S7 | `docs/SLIPS.md:36`: A browser-side limit is a courtesy, not enforcement | F2.11 | `sites/mimir/library.js:609` |
| S8 | `docs/SLIPS.md:18-24`: Tickets by reference: two fields only, unlisted origin refused before any fetch, signature verified from the kitchen's shard | F6.2, F6.3, F6.4, F6.5, F6.6, F6.7, F6.8, F6.9 | `sites/shelter/ticket-ref.js:101-172` |
| S9 | `docs/FOOD-RESCUE.md:17`: The kitchen cannot stretch a lot's end time; no signature exists for later | F1.7, F5.5 | `sites/kitchen/library.js:364` |
| S10 | `docs/FOOD-RESCUE.md:18`: Kitchen code (not an agent) drops lots that break a request's diet/allergen rules | F5.9 | `sites/kitchen/requests.js:211` |
| S11 | `docs/FOOD-RESCUE.md:19`: Some food is never released (reference_only) | F2.1 | `sites/mimir/library.js:442-443` |
| S12 | `docs/FOOD-RESCUE.md:20`: Shelter refuses under 30 minutes left and a fourth expected lot | F6.10, F6.11 | `sites/shelter/intake.js:178-182` |
| S13 | `docs/FOOD-RESCUE.md:46`: Used copied ticket twice, copied chain, fake receiver: stopped at the door | F5.18, F7.3, F5.16, F5.17 | `sites/kitchen/custody.js:665-672` |
| S14 | `docs/FOOD-RESCUE.md:52`: Change the record: each link names the hash of the one before and is signed | F8.1, F8.2 | `sites/kitchen/custody.js:412-417` |
| S15 | `docs/FOOD-RESCUE.md:53`: Withdrawn lot: signed link, door refuses | F5.12, F5.19 | `sites/kitchen/custody.js:462-465` |
| S16 | `docs/FOOD-RESCUE.md:62`: Empty temperature reading is never read as 0 C | F6.18 | `sites/shelter/intake.js:238` |
| S17 | `docs/FOOD-RESCUE.md:63`: Courier credit counted only when a known donor key and the named receiver signed | F11.6, F8.8 | `sites/city/credit.js` |
| S18 | `docs/FOOD-RESCUE.md:104`: Relay: first acceptance holds; accepted run lapses after 30 minutes | F7.19, F7.18 | `relay/relay.js:35` |
| S19 | `docs/FOOD-RESCUE.md:114`: Relay down: pages work alone, records wait on the phone | F9.17 | `relay/relay.js:16` |
| S20 | `docs/FOOD-RESCUE.md:110`: Relay limits 5 rooms/hr, 100 writes and 600 reads per minute, 300 rooms, 2 MB | F9.1, F9.13 | `relay/worker.js:15-19` |
| S21 | `docs/FOOD-RESCUE.md:122`: Driver gets a new key each evening, 06:00-06:00 | F7.12 | `sites/driver/script.js:36` |
| S22 | `docs/FOOD-RESCUE.md:122`: No names and no places in any record | F14.3, F9.19 | `sites/driver/script.js:3-8` |
| S23 | `docs/TESTING.md:67`: Mixed versions: relay imports kitchen custody.js; compat-check before rule changes | F8.15 | `scripts/compat-check.mjs` |
| S24 | `docs/TESTING.md:33`: New refusal code or invariant needs a vector or test and a mutation | F8.14, F17.3 | `protocol/tests/coverage.test.mjs` |
| S25 | `docs/TICKET-PROTOCOL.md:1`: JS and Python checkers and both Ed25519 engines give the same verdict | F8.11, F8.12, F8.13, F7.15 | `protocol/py/ticketcheck.py` |
| S26 | `docs/ADD-A-SHELF.md:50`: Borrow on a new shelf, paste into desk: verified; change due_at: bad_signature | F3.1, F3.2 | `sites/desk/slips.js:101` |
| S27 | `README.md:68-70`: Build writes _headers: CORS on public agent files, CSP per site, fails if a page would be blocked | F4.7, F13.6, F13.3 | `scripts/deploy-headers.mjs:105` |
| S28 | `README.md:80-83`: No publisher key; chat asks visitor's own key; city runs without one | F4.10, F14.1, F11.5 | `sites/city/replay.js` |
| S29 | `docs/VIDEO-SCRIPT.md:4`: Video under 2 minutes, founder's own voice, only what deployed head does | F16.1, F16.2 | `docs/VIDEO-SCRIPT.md:25` |
| S30 | `docs/FOOD-RESCUE.md:83`: A reading typed without its decimal point (630 for 63) signs nothing and asks 63 or 6.3 | F6.19 | `sites/driver/script.js:315` |
| S31 | `docs/SLIPS.md:15`: Forgery is reported before the loan is called ended | F3.10 | `sites/desk/slips.js:101` |
| S32 | `relay/relay.js:533-538`: Relay refuses an acceptance stamped into a wave not yet open (30 s skew) | F9.24 | `relay/relay.js:556` |
| S33 | `relay/relay.js:469-471`: Offers are kept per donor key; only that donor's offers prove a double offer | F9.25, F9.26 | `relay/relay.js:469` |
| S34 | `sites/driver/relay-link.js:505-506`: A run is shown only when a partner donor signed its ticket (phantom run refused) | F7.20, F11.16 | `sites/driver/relay-link.js:507` |
| S35 | `sites/shelter/intake.js:234-236`: A door needs a donor's offer or a ticket it took itself | F6.24, F11.17 | `sites/shelter/intake.js:238` |
| S36 | `sites/kitchen/custody.js:687-689`: A temperature reading must be a finite number | F5.23 | `sites/kitchen/custody.js:689` |
| S37 | `scripts/deploy-headers.mjs:112-113`: Policy check reads attributes in order; > in a quoted value and empty src handled | F13.13 | `scripts/deploy-headers.mjs:170` |

## Outside sources

| X | Source | URL | What it requires here | Cases |
|---|---|---|---|---|
| X1 | OWASP ASVS 4.0.3 V3 (session) / V6 (cryptography) | https://owasp.org/www-project-application-security-verification-standard/ | Signatures verified against pinned issuer keys; no secret keys in client code | F3.2, F13.12, F14.1 |
| X2 | OWASP ASVS V14 (configuration, headers) | https://owasp.org/www-project-application-security-verification-standard/ | CSP, nosniff, referrer policy on every response | F13.6, F13.7, F4.14 |
| X3 | OWASP API Security Top 10 2023 API4 Unrestricted Resource Consumption | https://owasp.org/API-Security/editions/2023/en/0x11-t10/ | Rate and size limits on the relay | F9.1, F9.13, F9.15, F10.6 |
| X4 | OWASP API Top 10 2023 API1 Broken Object Level Authorization | https://owasp.org/API-Security/editions/2023/en/0x11-t10/ | A room's records only change by the site/device that owns them | F9.9, F9.7, F5.13 |
| X5 | OWASP API Top 10 2023 API2 Broken Authentication | https://owasp.org/API-Security/editions/2023/en/0x11-t10/ | Seat tokens, recovery code lockout | F9.11, F9.9 |
| X6 | OWASP API Top 10 2023 API8 Security Misconfiguration (CORS) | https://owasp.org/API-Security/editions/2023/en/0x11-t10/ | CORS * only on public agent files and shards | F4.7, F13.9 |
| X7 | RFC 8032 EdDSA / Ed25519 | https://www.rfc-editor.org/rfc/rfc8032 | Signature verification semantics the vendored fallback must match | F8.11, F7.15, F8.13 |
| X8 | WICG Secure Curves in WebCrypto (Ed25519) | https://wicg.github.io/webcrypto-secure-curves/ | Browser Ed25519 support and non-extractable keys | F7.3, F15.8, F15.9 |
| X9 | W3C Content Security Policy Level 3 | https://www.w3.org/TR/CSP3/ | frame-ancestors, connect-src, worker CSP semantics | F13.6, F4.6, F4.14 |
| X10 | W3C WCAG 2.2 AA (2.4.7 focus visible, 2.5.8 target size, 4.1.3 status messages, 1.4.3 contrast) | https://www.w3.org/TR/WCAG22/ | Accessibility of every site | F15.1, F15.6, F15.2, F15.5, F15.3 |
| X11 | W3C Service Workers + Notifications API | https://www.w3.org/TR/service-workers/ | Driver shell offline and alert behaviour | F7.16, F7.14 |
| X12 | Model Context Protocol specification | https://modelcontextprotocol.io/specification | agent-mcp.json tool declarations | F4.2, F4.3 |
| X13 | Cloudflare Durable Objects limits | https://developers.cloudflare.com/durable-objects/platform/limits/ | Relay storage and request limits | F9.1, F9.13, F9.20 |
| X14 | FDA Food Code (time/temperature control for safety) | https://www.fda.gov/food/retail-food-protection/fda-food-code | The demo's temperature rules are its own, not this code; copy must not imply compliance | F5.20, F14.5, F12.2 |
| X15 | Bill Emerson Good Samaritan Food Donation Act, 42 U.S.C. 1791 | https://www.law.cornell.edu/uscode/text/42/1791 | Real-world donor liability context; the demo must not give legal or safety advice | F12.2, F14.5 |
| X16 | FTC Act section 5 (deceptive claims) and FTC Endorsement/AI-claims guidance | https://www.ftc.gov/legal-library/browse/statutes/federal-trade-commission-act | Public claims and the video must match what is deployed | F12.6, F16.2, F14.6 |
| X17 | Open Agentic Web Challenge rules (Devpost) | UNVERIFIED: rules page not fetched by this build; deadline and video rule are as quoted in docs/VIDEO-SCRIPT.md and the founder memory | Entry closes 2027-01-11 16:00 UTC; entrant explains the project in video, not AI generated | F16.1, F16.4, F16.5, F16.6 |
| X18 | Real user complaints about static-site loan or food-rescue apps | UNVERIFIED: none collected in this build; nothing invented | To be filled by a later pass | none yet |

## Founder rulings that bind this app

Memory directory: `/home/ap/.claude/projects/-home-ap-projects-Factory/memory`. `grep -il 'agent-library'` found no file; the product name IJUSTUS / hackathon / Open Agentic Web found these. Files dated 2026-12-13 or later are marked in the name. Files marked 'title read only' had their description read, not their body: their bearing is UNVERIFIED until read.

| Ruling file | Requirement | Cases |
|---|---|---|
| `project_hackathon_seat_2026-12-11.md` | OAW entry owned by seat hackathon; closes 2027-01-11 16:00 UTC; spend $0 apart from tests under $1; public posts only to the entry's own repo/video/Devpost; no RingTwice or Mimir private code public | F16.4, F16.7, F16.5, F16.6 |
| `feedback_ambiguous_yes_is_not_a_public_go_2026-12-18.md` | Never treat a yes to one thing as go for a public promise; the Devpost post and any public deploy need an explicit go (body read in fix round 2: a yes to one thing is not a go for a public promise; needs an exact-action yes; loosely tied to the public Devpost post and any public deploy) | F16.6, F13.2 |
| `feedback_pro_bar_before_founder_sees_it_2026-12-18.md` | Nothing reaches the founder until it clears the pro bar, self-checked (body read in fix round 2: covers outbound correspondence; loose bearing on the pitch and video) | F12.6, F16.3 |
| `feedback_always_be_testing_2026-12-17.md` | Proofs re-run automatically after every prod deploy, never a hand-run wave (body read in fix round 2: re-run after every prod deploy and before proofs age out, 14 days; the repo has no such scheduled run, see live_ci) | F17.8, F17.4 |
| `feedback_no_battleship_enumerate_coverage_2026-12-20.md` | Derive test scope by enumerating the build (this plan) | F17.1 |
| `feedback_copy_completed_state_2026-12-20.md` | Public copy in completed state, no 'coming / not live yet' (body read in fix round 2: present tense, finished product; paired with a truth gate) | F12.7 |
| `feedback_no_computer_voice_in_pitch_2026-12-20.md` | No computer voice in the pitch; narration is the founder's own voice (matches docs/VIDEO-SCRIPT.md:4) | F16.1 |
| `feedback_sites_not_vanilla_taste_gate_2026-12-20.md` | Sites need art direction and an independent taste gate before the founder sees them (body read in fix round 2: written for the one-page customer site product; does not clearly bind IJUSTUS, so applicability is UNVERIFIED / not applicable) | F12.3 |
| `project_reader_budget_grok_kimi_2026-12-18.md` | OpenRouter key was provisioned for the hackathon seat's IJUSTUS red-team; that spend draws on the shared budget - the BYOK/CHEAP cases must use it and never print it | F1.9, F11.12 |

Note: `project_ijustus_secure_line_2026-11-23.md` is a different product (a secure line on ijustus.com) and does not bind these sites; the plan does not test it.

## Full-wave run order

1. **Wave 0, free, parallel by driver, minutes:** the GET probes (F13 live_up, F9 not_v1, F4 manifests/CORS/nsdeploy on every live host), then one `code` agent running each single test file under the 4 GB cap: F3, F5, F6, F8, F2 (these are pure node). Python vectors (F8) in parallel.
2. **Wave 1, STAGE, CI only:** push the branch and read the checks: `tests/run-all.sh`, protocol/relay/city/driver suites, `tests/check-all.sh --mutate`, e2e (city, rescue, neighbors, room). Never run these locally.
3. **Wave 2, local build walk:** build with `--scheme http`, then web-driver cases in F1, F4, F10, F11, F12, F14, F15 (one Chromium at a time; tests/e2e/harness.mjs).
4. **Wave 3, CHEAP:** model-driven chats with a visitor-style key: F1.desk_agent_flow, F4.agent_fridge live, F11.city_agent. One run each, no retries.
5. **Wave 4, devices (founder door):** real phones for F7 and F15, then the video hygiene pass and recording (F16).
6. **Wave 5, after deploy:** repeat Wave 0 against prod; then relay/room API cases with a throwaway room (writes go to a throwaway room and expire in 7 days; this is the only prod write, and it is a founder door, so this plan runs it on a local relay `relay/server.mjs` first).
Order inside a wave: protocol (F8) first, since F5-F7, F9-F11 depend on it; relay (F9) before city and room walks; F13 build before any web walk; F16 last.

## Founder-only blockers

1. Deployed hosts for the Agent Library desk, Mimir shelf and Reference shelf are not known. Guessed names (desk/mimir/reference/library/agentlibrary.ijustus.com) did not answer on 2026-12-27; home.ijustus.com also did not answer. Founder or hackathon seat must say whether the library is part of the entry and where it lives. Cases: F13.2, F12.1, F1.9.
2. Real-phone walk (Android Chrome below 137, iOS Safari, a phone that blocks notifications): needs a person with phones. Cases: F7.15, F7.14, F7.16, F15.8, F15.9, F15.6, F15.7, F7.1, F7.2.
3. Recording the video voiceover (founder's own voice) and the screen capture hygiene. Cases: F16.1, F16.3, F14.6, F9.23.
4. Devpost submission and its read-back; any public post needs an explicit go. Cases: F16.6, F16.4, F16.5.
5. Relay deploy: whoever deploys sets RELAY_ISSUERS to the build's relay-issuers.json; verifying the live var is a founder/deployer door. Cases: F9.21, F8.15.
6. A hosted staging does not exist (UNVERIFIED: none found in the repo); STAGING here means a local build with --scheme http. Cases: plan-wide.
7. After-deploy automatic re-run of proofs (founder rule) is not in the repo; needs a CI hook. Cases: F17.8.

## Plan limits and open items

- Line cites follow the code at the commit above; a mismatch is a plan defect, not a product FAIL.
- Fix round 2026-12-27: every case row now carries a code or test line beside any docs cite (the docs cite is the rule, the code line is the evidence). Remaining docs-only rows in the standards trace are the rule side only. Two new cases, F9 recovery redraw and F7 UTC times, cite the commit's changed lines.
- Not read in depth: `docs/TICKET-PROTOCOL.md` (1025 lines), `sites/neighbors/board.js`, `sites/city/city.js` bodies. Cases there come from the docs and test names and are marked at driver level only. UNVERIFIED depth.
- Flow F10/F11 case counts are lower than their size warrants; add per-invariant cases once the invariant list at `sites/city/city.js:2669` is read line by line.
- Real user complaints and the challenge's own rules page are UNVERIFIED (see X rows).
