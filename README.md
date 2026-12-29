# IJUSTUS: food rescue with no dispatcher

Entry for the Open Agentic Web Challenge by Latimer + Woods Tech, LLC.

Tonight's surplus food goes from kitchens to shelters with nobody in the middle. Every kitchen
and shelter runs its own agent, working only for its own side, and each volunteer driver's
phone signs with its own key. The agents bargain; only signed code commits. A pickup ticket signed by the kitchen, and a chain of
links each signed by the device that made it, is the only contract between them. Anyone holding
the record can check it offline, with no server and no account.

IJUSTUS stands for Independent Journeys, Unbroken Signatures, Trusted Until Served.

**These are demo sites for fictional organizations.** No real food moves, nobody is named and
nothing is charged. Each lot's end time and the temperature rules are the demo's own rules, not
food-safety advice.

## The sites

Each site is its own static website with its own agent, origin and keys. They share no server
and no database.

| Site | Folder | What it does |
|---|---|---|
| Landing page | `sites/home` | The story, and a link to every site. No agent. |
| Juniper Row Kitchen, Calder Street Bakery | `sites/kitchen`, `sites/bakery` | Donors. Release tonight's lots on signed pickup tickets, offer lots to standing requests, check the driver's phone at the door. |
| Harbor Lane Shelter, Larkmoor Community Fridge | `sites/shelter`, `sites/pantry` | Receivers. State tonight's needs; the agent asks both donors, picks what fits, says what it turned down and why, and fetches each signed ticket from its kitchen by reference. The door checks the whole record before signing for what it counted. |
| The driver's phone | `sites/driver` | A volunteer takes a run, signs the kitchen door's one-time code and shows the record at the shelter. A fresh key each evening. No agent. |
| Wren Hollow neighbours' board | `sites/neighbors` | Lends, rides and help on the same signed-step protocol, with its own assistant. |
| Quillbrook, a city in one page | `sites/city` | Six donors, five receivers, fifteen drivers and thirty neighbours, each with its own key, on the same code, in the browser. Trouble switches (relay down, a forger, a fast clock, a donor who offers twice) and invariants checked live. A recorded run of the city desk's agents plays for visitors without a model key. |
| The Agent Library | `sites/desk`, `sites/mimir`, `sites/reference` | The protocol's first use: shelves lend items to the desk's agent on signed, time-boxed slips (docs/SLIPS.md). |
| Room relay | `relay/` | Stores and forwards signed records so devices that never met can share runs, and decides one thing: which phone accepted a run first. Every page checks every record again; with the relay down, pages work alone. |

## What the code guarantees, and what it doesn't

- **The protocol:** [docs/TICKET-PROTOCOL.md](docs/TICKET-PROTOCOL.md), checked by the vectors in
  `protocol/vectors/`. Two implementations, JavaScript (the sites) and Python
  (`protocol/py/ticketcheck.py`), must agree on every vector. Both Ed25519 engines the sites
  ship (the browser's own, and the vendored `@noble/ed25519` fallback for older browsers) give
  the same verdict on every vector.
- **Fraud, by case:** [docs/FOOD-RESCUE.md](docs/FOOD-RESCUE.md) lists what is stopped (with the
  test that shows it), what is only recorded, and what is not stopped.
- **Testing:** [docs/TESTING.md](docs/TESTING.md) maps what could go wrong to the tests that catch
  it, and lists what no test here catches yet.

## Run the checks

Node.js 22 or newer and Python 3. The agentify-website skill (`SKILL_DIR`) comes from the
agentic-web repo; `runtime/` in each site is vendored from it.

```
bash tests/run-all.sh                         # every site's tests, the relay, the protocol, the guards
python3 -I protocol/py/test_vectors.py        # the Python checker on the same vectors
python3 -I protocol/py/diff_test.py           # JS, the fallback and Python on random chains
node scripts/mutate.mjs                       # break each guarded rule in a copy; a test must fail
bash tests/check-all.sh <summary> --skill SKILL_DIR --chrome <chromium> [--mutate]   # all of it, plus build and browser walks
```

## Shared code

Every site ships on its own, so shared code is copied into each site that uses it.
`scripts/vendor.mjs` names the one original of each copy (for example `sites/kitchen/custody.js`).
Edit the original, then run `node scripts/vendor.mjs`; `tests/run-all.sh` fails if a copy differs.

## Build for deploy

The sources use placeholder origins (`https://<site>.agentlibrary.example`). The build copies
every site into a new folder for its real host, swaps the placeholders, re-signs tickets for the
real issuer origins, rebuilds each agent network, and writes `_headers` with CORS on the public
agent files and ticket shards (the host also sends it on every file) and a Content-Security-Policy per site. It fails if a page would
be blocked by its own policy, or if a site's vendored runtime differs from the skill's.

```
node scripts/build-deployment.mjs <new folder> --skill SKILL_DIR \
  --home <host> --desk <host> --mimir <host> --reference <host> --kitchen <host> --bakery <host> \
  --shelter <host> --pantry <host> --driver <host> --neighbors <host> --city <host> --relay <host>
```

Add `--scheme http` with `127.0.0.1:<port>` hosts to build for a local walk.

## Bring your own key

No publisher key exists anywhere in this repo. The chat asks the visitor for their own model key
and keeps it in that browser. Without a key, the city still runs and shows its recorded run.

MIT licensed (`LICENSE`), except `sites/*/runtime/`, vendored from the agentic-web reference
runtime under Apache 2.0, and `noble-ed25519.js` (MIT, with one marked change in its verify).
