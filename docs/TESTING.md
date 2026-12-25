# Testing

What could go wrong, which tests would catch it, and what no test here can catch yet. When
you add a rule, add a row.

## Run everything

```
tests/run-all.sh                                  # every site's tests, the relay, the protocol vectors and the guards
python3 -I protocol/py/test_vectors.py            # the Python checker against the same vectors
python3 -I protocol/py/diff_test.py               # JS and Python on random chains: both must answer the same
node scripts/mutate.mjs                           # break each guarded rule in a copy; a test must fail
node sites/city/tests/fuzz.mjs --seed 9 --runs 6  # the city under random histories
node tests/e2e/<city|rescue|neighbors|room>.e2e.mjs <built root> --skill SKILL_DIR --chrome <chromium>
node scripts/compat-check.mjs <dir with an older custody.js>   # before a deploy that changes the rules
```

`run-all.sh` and the two Python runs take under a few minutes and need no network. The e2e
runs need a build (`scripts/build-deployment.mjs`) and a headless Chromium. `mutate.mjs` takes
longer: it runs the named tests once per mutation.

## The guards

`protocol/tests/coverage.test.mjs` runs with the protocol tests, and fails when:

- `custody.js` or `exchange.js` gains a refusal code that no vector expects;
- a custody event never appears in a chain that verifies;
- `credit.js`, `vouch.js` or `door-note.js` gains a code no city test names;
- the city gains an invariant without its label on the page;
- a file that guards custody, value or trust has no mutation in `tests/mutations.json`, or a
  mutation's text is no longer in its file (the code moved on and the mutation must follow).

So the rule for a change is: a new event, refusal code, invariant or checker comes with the
vector or test that pins it, and a mutation that breaks it. `mutate.mjs` then proves the test
notices.

## Risks and the tests that catch them

| Risk | Caught by |
| --- | --- |
| A link signed by the wrong phone, out of order, edited, or past its time is taken | custody vectors (every code), `diff_test.py` random walks, mutations on prev, signature, signer |
| The JS and Python checkers disagree | `diff_test.py` (custody, exchange, credit), the vectors run by both |
| A lot is handed to its own receiver, or taken over by a phone it wasn't handed to | the handed_on and took_over custody vectors; mutations |
| A lot is worth more than its offer, or a value carries other fields (money, say) | custody vectors on value; mutations on the ceiling and extra fields |
| An offer of 0 or fewer portions makes the credit split divide by zero | custody vectors `bad_link_portions_*`; `credit.test.mjs`; mutations on the offer check and the split's guard |
| Credit is earned before a lot is received, or more than the lot was worth | `credit.test.mjs`, the credit vectors, the city's `credits` invariant, `diff_test.py` |
| Handing a lot round and round mints credit | `credit.test.mjs` "passing a lot round and round" |
| One lot is counted twice (copies, a fork, parts) | `credit.test.mjs` |
| A courier's statement is edited, borrowed by another phone, or signed by an unknown co-op | `credit.test.mjs`; vouches in `trust.test.mjs` |
| A drop-off note opens for the wrong run, sender or phone, or with a member card the sender didn't sign | `trust.test.mjs` |
| One person signs every part of a run with fresh keys and earns credit or a vouch record | `credit.test.mjs` "one person with a public ticket and fresh keys earns nothing", "a driver that reroutes…"; `trust.test.mjs` "a run counts only when a donor the co-op knows…"; mutations |
| A relay makes up a run from a ticket no partner donor signed | `driver.test.mjs` "a run the relay makes up…", "a ticket signed by a key its issuer publishes, but from no partner donor…"; mutations |
| A receiver's door signs a record with no donor's offer, or reads an empty reading as 0 °C | `arrival.test.mjs` "a record with no donor's offer…", "a reading with no number in it…"; mutations |
| A driver's evenings are tied together by one key, or a run loses its key at 06:00 | `driver.test.mjs` "each evening the phone signs with a new key…"; mutations |
| A place's stamp counts for another district, another time, or the wrong wave | `witness.test.mjs`; mutations on each check |
| A malformed ticket signature is left "unchecked" instead of refused | `slips.test.mjs` (shelter); mutation on the length check |
| Two phones write the same run at once and both win | `relay.test.mjs` races; mutation on the relay's queue |
| The relay lets a run's record be replaced rather than extended | `relay.test.mjs`; mutation on `extends` |
| An exchange step is signed by a stranger, or a poster takes their own post | exchange vectors; mutations |
| A rule change breaks the pages already deployed | `compat-check.mjs` against the deployed `custody.js` |
| The city misbehaves over a long run | the city invariants, `fuzz.mjs`, the e2e city run |
| A page would be blocked by its own Content-Security-Policy, or the policy allows more than the site calls | `deploy-headers.test.mjs`; the build's policy check; mutations |
| An agent's instructions or tool descriptions call food safe or over-claim, or a network drifts from its .hocon or its budget | `tests/agent-words.test.mjs`; mutations |
| A manifest declares a tool nothing registers, or a page registers one no manifest lists | the agentified tests (kitchen, mimir and their copies); mutations |
| The model service refuses the key, rate-limits, can't be reached or times out, and the page breaks or shows the key | `tests/model-failure.test.mjs` with the runtime's own client and a stubbed fetch |

## Mixed versions

The relay imports the kitchen's `custody.js`, so the relay and the pages ship together. Before
a deploy that changes the rules, run `compat-check.mjs` against the deployed copy. Against the
copy deployed on 2026-12-24 (commit 53c5a94, before handing on and lot values), it found:

- 6 chains today's code takes that the old code refuses: every chain with `released`,
  `handed_on` or `took_over` (`bad_link`). This fails closed.
- 4 offers with a bad value (a fraction, an extra field, too large, not an object) that the old
  code takes, because it ignores `value`. Only new code counts credit, and new code refuses
  those chains, so no credit comes of it; but an old page will show such an offer as fine.

## What no test here covers yet

- **Real phones and the live site.** The e2e runs use headless Chromium on a local build. The
  live city and real phones need a deploy and a person with the phones.
- **An outside read.** These tests were written by the same hands as the code. A second reader
  is asked for each protocol change.
- **Which courier is credited on a fork.** If the relay ever held two chains for one lot, the
  count takes the first it reads, so the order decides who gets it. It never counts twice, and
  the relay refuses forks, but the choice isn't principled.
- **A courier and one other party who agree to lie.** Two are enough, not three. The co-op
  counts a lot only when a donor key it knows signed the offer and the receiver key that offer
  names signed the end. So a courier with a known donor can record a run that never happened
  (the donor's offer names a key the courier holds), and so can a courier with the named
  receiver (it signs received for food that never came). The checker proves who signed, not
  that food moved. One person alone, with a public ticket and fresh keys, earns nothing
  (`credit.test.mjs` "one person with a public ticket and fresh keys earns nothing"). A co-op
  that worries about the rest vouches couriers and receivers it knows, and can refuse
  statements from either.
- **A fake donor's offer at the receiver's door.** The receiver doesn't know the donor's
  device key, so a made-up offer on a real ticket can claim a kind (cold for a hot lot) the food
  isn't. The donor's door never hands that lot over, so the run can't collect food.
- **Who carried a rerouted lot.** A reroute names the new receiver's key on the driver's word,
  so a rerouted lot earns no credit, honest or not.
- **How old a drop-off note is.** `DoorNote.open` doesn't check `note.at`.
- **Release and accept again.** A run can be released and accepted about 19 times before its
  chain is too long; nothing bounds that sooner.
- **The runtime's own words when the model fails.** `model-failure.test.mjs` shows the messages
  are short and never show the key, but the vendored runtime words them with "AI provider" and
  "AI model settings". That text lives in `sites/*/runtime`, which this repo doesn't edit; the
  test marks it todo until upstream changes it.
- **The headers in a real host.** The local server ignores `_headers`. The live headers were first
  checked by hand on 2026-12-25 (curl, plus a browser walk at a769a4b); no automated test reads
  them from the host.
