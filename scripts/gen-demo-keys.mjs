// Generates DEMO signing keys for the shelves and pre-signs their loan slips. Run from the
// repo root:
//   node scripts/gen-demo-keys.mjs [--from 2026-12-17] [--days 105]
//        [--origin-mimir https://...] [--origin-reference https://...] [--origin-kitchen https://...]
//        [--origin-bakery https://...]
//        [--sites-dir <dir>]
//
// --sites-dir points at a folder holding the shelf folders (default: sites/). The
// deployment build uses it to sign slips for the real origins without touching sites/.
//
// What it writes
//   .keys/<shelf>.private.jwk          the signing (secret) key. Gitignored. Never published, never in sites/.
//   sites/<shelf>/agent-manifest.json  gets a "slips" block: the PUBLIC key, issuer origin,
//                                      current terms_version and terms_hash.
//   sites/<shelf>/slips/<day>.json     one signature per 30-minute window and lendable item.
//
// Why a table: a static site cannot hold a secret key (anything in a public file is public),
// so the signatures are made here, offline, for every window in the published range, and
// the shelf can only look them up. See docs/SLIPS.md.
//
// Signing is deterministic (Ed25519), so rerunning with the same key rewrites identical files.
// Rebuild each network afterwards (the manifest is copied into bridge/agent-manifest.json).
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Slips } from "../sites/desk/slips.js";

const ROOT = new URL("../", import.meta.url);
const SHELVES = ["mimir", "reference", "kitchen", "bakery"];

/**
 * Reads the command line into options.
 *
 * :param argv: The arguments after the script name.
 * :return: The options with defaults.
 */
function parseArgs(argv) {
  const options = {
    from: "2026-12-17",
    days: 105,
    sitesDir: new URL("sites/", ROOT),
    origins: Object.fromEntries(SHELVES.map((s) => [s, `https://${s}.agentlibrary.example`])),
  };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    const shelf = key.startsWith("--origin-") ? key.slice(9) : null;
    if (key === "--from") options.from = value;
    else if (key === "--days") options.days = Number(value);
    else if (shelf && SHELVES.includes(shelf)) options.origins[shelf] = value.replace(/\/$/, "");
    else if (key === "--sites-dir") options.sitesDir = pathToFileURL(`${path.resolve(value)}/`);
    else throw new Error(`Unknown option ${key}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.from) || !(options.days >= 1 && options.days <= 365)) {
    throw new Error("--from must be YYYY-MM-DD and --days 1..365");
  }
  return options;
}

/**
 * Loads the shelf's key pair, creating it on first run.
 *
 * :param shelf: The shelf folder name.
 * :return: The secret KeyObject and the public JWK.
 */
async function loadOrCreateKey(shelf) {
  const file = new URL(`.keys/${shelf}.private.jwk`, ROOT);
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync("ed25519");
    await mkdir(new URL(".keys/", ROOT), { recursive: true });
    await writeFile(file, JSON.stringify(privateKey.export({ format: "jwk" })), { mode: 0o600 });
    console.log(`created ${shelf} key in .keys/ (gitignored)`);
  }
  const jwk = JSON.parse(await readFile(file, "utf8"));
  const privateKey = createPrivateKey({ key: jwk, format: "jwk" });
  const publicJwk = createPublicKey(privateKey).export({ format: "jwk" });
  return { privateKey, publicJwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x } };
}

/**
 * Makes the key id: the first 16 hex characters of the SHA-256 of the public key's x value.
 *
 * :param x: The public key's base64url x.
 * :return: The key id.
 */
async function keyId(x) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

/**
 * Pre-signs one shelf's slips and updates its manifest.
 *
 * :param shelf: The shelf folder name.
 * :param origin: The issuer origin written into every slip.
 * :param options: The parsed options.
 */
async function generate(shelf, origin, options) {
  const { Library } = await import(new URL(`${shelf}/library.js`, options.sitesDir));
  const terms = Library.TERMS;
  const { privateKey, publicJwk } = await loadOrCreateKey(shelf);
  const id = await keyId(publicJwk.x);
  const dir = new URL(`${shelf}/slips/`, options.sitesDir);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const windowMs = terms.slip_window_minutes * 60000;
  const perDay = (24 * 60) / terms.slip_window_minutes;
  const items = Library.itemIds().filter((i) => !Library.CATALOG.items[i].reference_only);
  let count = 0;
  let last = "";
  for (let d = 0; d < options.days; d += 1) {
    const dayStart = Date.parse(`${options.from}T00:00:00Z`) + d * 86400000;
    const day = new Date(dayStart).toISOString().slice(0, 10);
    const signatures = Object.fromEntries(items.map((i) => [i, []]));
    for (let w = 0; w < perDay; w += 1) {
      for (const item of items) {
        const slip = await Library.unsignedSlip(item, dayStart + w * windowMs);
        const bytes = Slips.payload({ ...slip, issuer_origin: origin });
        signatures[item].push(Slips.hex(sign(null, bytes, privateKey)));
        count += 1;
      }
    }
    const shard = { protocol: Slips.PROTOCOL, day: day, issuer_origin: origin, key_id: id, terms_hash: Library.termsHash(), window_minutes: terms.slip_window_minutes, signatures: signatures };
    await writeFile(new URL(`${day}.json`, dir), JSON.stringify(shard));
    last = day;
  }
  const manifestFile = new URL(`${shelf}/agent-manifest.json`, options.sitesDir);
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  manifest.slips = {
    protocol: Slips.PROTOCOL,
    alg: "Ed25519",
    issuer_origin: origin,
    key_id: id,
    public_key_jwk: publicJwk,
    terms_version: terms.terms_version,
    terms_hash: Library.termsHash(),
    // A site whose tickets must be collected in time publishes the lease, so a verifier can
    // work out pickup_by from the signed issued_at.
    ...(terms.lease_minutes ? { lease_minutes: terms.lease_minutes } : {}),
    signed_through: last,
    note: "Demo slips: signed ahead of time from a gitignored key. See https://github.com/Latimer-Woods-Tech/agent-library/blob/HEAD/docs/SLIPS.md.",
  };
  await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${shelf}: ${count} signatures over ${options.days} days (${options.from}..${last}), key ${id}, issuer ${origin}`);
}

const options = parseArgs(process.argv.slice(2));
for (const shelf of SHELVES) {
  if (existsSync(new URL(`${shelf}/agent-manifest.json`, options.sitesDir))) {
    await generate(shelf, options.origins[shelf], options);
  }
}
