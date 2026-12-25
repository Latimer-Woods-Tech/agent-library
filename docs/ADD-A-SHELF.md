# Add a shelf

A shelf is a static agent site that lends its own items. It signs every slip with its own key, and the desk checks each slip against the key the shelf publishes. Adding one takes no server and no change to how the desk verifies. Below, `<id>` is a short lowercase name such as `maps`, and `<host>` is where the shelf will live.

## 1. Make the site
```
cp -r sites/reference sites/<id>
```
Most files are shared and must stay identical on every shelf (`tests/run-all.sh` checks this): `library.js`, `script.js`, `site-actions.js`, `site.js`, `bridge/*.js` and the tests. Change only these:

| File | What to change |
| --- | --- |
| `catalog.js` | `shelf`, `reference_notice`, `source` and `items`. Each item has `title`, `summary`, `tags`, `reference_only` (plus `reference_reason` when true) and `preview`, which is what a loan opens. |
| `shelf_reference.hocon` | Rename it to `shelf_<id>.hocon`. Change the network name, the descriptions, and the grounding line that says what the shelf cannot do. |
| `agent-manifest.json` | `brand`, `networks[0]` (name `shelf_<id>`, hocon `shelf_<id>.network.json`), and the `slips` block's `issuer_origin`, which step 3 fills in. |
| `links.json` | The network name, `shelf_<id>`. |
| `index.html`, `styles.css` | The title, the words on the page and the theme colour. |

## 2. Tell the desk about it
| File | Add |
| --- | --- |
| `sites/desk/desk_logic.js` | A `SHELVES` entry: `{id, label, about, site, origin, network}`. |
| `sites/desk/library_desk.hocon` | The shelf's network URL in the front agent's `tools`, its line in the partner list, and one sentence in the instructions saying when to ask it. |
| `sites/desk/agent-manifest.json` | The shelf origin in `allowed_peers`. |
| `sites/desk/links.json` | `"shelf_<id>": "https://<host>/shelf_<id>"`. |

## 3. Sign its slips and build
| File | Add |
| --- | --- |
| `scripts/gen-demo-keys.mjs` | `<id>` in `SHELVES`. |
| `scripts/build-deployment.mjs` | A `sites` entry with its placeholder, rewrite list and `calls: []` (the sites its pages fetch; the desk's entry adds `"<id>"` to its `calls`), `<id>` in `SIGNERS`. The `--<id>` host flag follows from the entry. The build writes each site's Content-Security-Policy from `calls` and fails if a page or partner list needs a site that is not in it. |
| `tests/run-all.sh` | `<id>` in the identical-files check and in the test loop. |

```
node scripts/gen-demo-keys.mjs               # creates .keys/<id>.private.jwk (gitignored) and signs slips
node SKILL_DIR/scripts/build_network.mjs sites/<id>/shelf_<id>.hocon --manifest sites/<id>/agent-manifest.json
node SKILL_DIR/scripts/build_network.mjs sites/desk/library_desk.hocon --manifest sites/desk/agent-manifest.json
tests/run-all.sh
```

To build the published roots, every site needs its host (the build prints Usage and stops otherwise):

```
node scripts/build-deployment.mjs <new folder> --skill SKILL_DIR --home <host> --desk <host> --mimir <host> \
  --reference <host> --kitchen <host> --bakery <host> --shelter <host> --pantry <host> --driver <host> \
  --neighbors <host> --city <host> --relay <host> [--<id> <host>]
```

## 4. Check it
- Borrow an item on the new shelf's page. Paste the slip into the desk's "Check a slip yourself" box: it should say `verified`. Change one character of `due_at` and check again: it should say `bad_signature`.
- Run `check_site.mjs https://<host>/` from the agentic-web conformance folder.

## What a shelf owner keeps
Your signing key never leaves `.keys/`. The desk trusts a slip only because it verifies against the key your own origin publishes. Nobody else can sign for your shelf, and you can't sign for anyone else's. See [SLIPS.md](SLIPS.md) for what a slip does and does not prove.
