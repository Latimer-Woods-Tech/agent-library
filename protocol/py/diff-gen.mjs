// Differential cases for protocol/py/ticketcheck.py: chains built and judged by the REAL
// JavaScript code (custody.js, exchange.js, slips.js), with deterministic keys and a fixed
// clock, printed as JSON on stdout. protocol/py/diff_test.py runs every case through the
// Python verifier and compares.
//
// Each case: {id, kind, name, text, options, now, expected}. "text" is the exact JSON text
// both sides parse, so number and string edge cases survive. kind is canonical, date,
// ed25519, slip, custody or exchange. A reference that throws gives {throw: "Name: message"}.
//
// Run from the repo root: TZ=UTC node protocol/py/diff-gen.mjs > cases.json
// Uses no secret: device keys come from fixed seeds; slip tickets are the kitchen's public,
// pre-signed shards checked against the key its agent-manifest.json publishes.
import { createHash, createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const { Custody } = await import("../../sites/kitchen/custody.js");
const { Credit } = await import("../../sites/city/credit.js");
const { Exchange } = await import("../exchange.js");
const { Slips } = await import("../../sites/desk/slips.js");
const noble = await import("../../sites/kitchen/noble-ed25519.js");

const START = Date.parse("2026-12-20T17:00:00.000Z");
let clock = START;
Custody.now = () => clock;
const encoder = new TextEncoder();

// --- deterministic randomness and keys ---------------------------------------------------
let seed = Number(process.env.DIFF_SEED ?? 20261220);
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(rand() * list.length)];
const chance = (p) => rand() < p;

async function seededKey(n) {
  const seedBytes = Buffer.alloc(32, 0);
  seedBytes.writeUInt32BE(n, 0);
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seedBytes]);
  const jwk = createPrivateKey({ key: der, format: "der", type: "pkcs8" }).export({ format: "jwk" });
  const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
  return { privateKey: privateKey, public_x: jwk.x, seed: seedBytes };
}
const K = {};
for (const [i, name] of ["donor", "driver", "driver2", "shelter", "fridge", "stranger", "poster", "taker", "taker2", "a", "b", "c"].entries()) {
  K[name] = await seededKey(i + 1);
}
const BY_BYTES = new Map(Object.values(K).map((k) => [k.public_x, k]));
const signerFor = (key) => {
  try {
    return BY_BYTES.get(Custody.toBase64Url(Custody.fromBase64Url(key)));
  } catch {
    return undefined;
  }
};

async function signLink(link) {
  const { sig, ...body } = link;
  const kp = signerFor(body.key);
  if (!kp) {
    return link;
  }
  const s = await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, encoder.encode(Custody.canonical(body)));
  return { ...body, sig: Custody.toBase64Url(s) };
}

/** Re-link and re-sign every link from `from` on, with whichever seeded key each names. */
async function resign(chain, from = 1, relink = true) {
  const out = structuredClone(chain);
  for (let j = Math.max(from, 0); j < out.length; j += 1) {
    const link = out[j];
    if (!link || typeof link !== "object" || Array.isArray(link)) continue;
    if (relink && j > 0 && "prev" in link) link.prev = await Custody.hash(out[j - 1]);
    out[j] = await signLink(link);
  }
  return out;
}

// --- running the reference -------------------------------------------------------------
const cases = [];
let nextId = 0;
const jsonSafe = (v) => JSON.parse(JSON.stringify(v ?? null));
async function judge(fn) {
  try {
    return jsonSafe(await fn());
  } catch (error) {
    return { throw: `${error?.name}: ${error?.message}` };
  }
}
async function addCase(kind, name, text, options, now, fn) {
  const expected = await judge(fn);
  cases.push({ id: nextId++, kind: kind, name: name, text: text, options: options ?? {}, now: now ?? null, expected: expected });
  return expected;
}
async function custodyCase(name, chain, now = clock, donorKey, rawText) {
  const text = rawText ?? JSON.stringify(chain);
  return addCase("custody", name, text, donorKey ? { donorKey: donorKey } : {}, now, async () => {
    const saved = Custody.now;
    Custody.now = () => now;
    try {
      return await Custody.verify(JSON.parse(text), donorKey ? { donorKey: donorKey } : {});
    } finally {
      Custody.now = saved;
    }
  });
}
// Who earns what on a chain (credit.js), for each chain that verifies and was received.
// Revboard's invariant, on every case: the parts add up to the lot's credit exactly, none is
// negative, and the credit is never more than the lot's value (so a loop mints nothing).
async function creditCase(name, chain, now) {
  const text = JSON.stringify(chain);
  const split = await addCase("credit", name, text, {}, now, async () => {
    const saved = Custody.now;
    Custody.now = () => now;
    try {
      const parsed = JSON.parse(text);
      return Credit.split(parsed, await Custody.verify(parsed));
    } finally {
      Custody.now = saved;
    }
  });
  if (split) {
    const value = chain.find((link) => link.event === "offered").data.value.credits * 1000;
    if (split.to.some((part) => part.milli < 0) || split.to.reduce((sum, part) => sum + part.milli, 0) !== split.credits_milli || split.credits_milli > value) {
      throw new Error(`${name}: credit invariant broken: ${JSON.stringify(split)}`);
    }
  }
  return split;
}
async function exchangeCase(name, chain, now = clock, rawText) {
  const text = rawText ?? JSON.stringify(chain);
  Exchange.checked.clear();
  return addCase("exchange", name, text, {}, now, () => Exchange.verify(JSON.parse(text), { nowMs: now }));
}

// --- canonical JSON ----------------------------------------------------------------------
const CANON = [
  "null", "true", "false", "0", "-0", "1", "-1", "1.0", "1e0", "1.5", "0.1", "1e21", "1e20", "123456789012345678901234567890",
  "1e-7", "1e-6", "0.000001", "0.0000001", "5e-324", "1.7976931348623157e308", "1e400", "-1e400", "2.5e-5", "100e-2",
  "9007199254740993", "-9007199254740993", "0.30000000000000004", "123e18", "1.23e+22", "4.35", "1E3", "-0.0", "[-0]", "{\"a\":-0}",
  "\"\"", "\"a\\\"b\\\\c\"", "\"\\u0000\\u0001\\u001f\\u007f\\u0080\"", "\"\\b\\f\\n\\r\\t\\/\"", "\"\\u2028\\u2029\"",
  "\"caf\\u00e9 \\u00e9\"", "\"caf\u00e9\"", "\"\ud83d\ude00\"", "\"\\ud83d\\ude00\"", "\"\\ud83d\"", "\"\\ude00x\"", "\"\\udbff\\udfff\"",
  "\"\\ufeff\"", "\"\\uffff\"", "\"<>&'\"",
  "[]", "{}", "[[]]", "[[],[[]],{}]", "[1,[2,[3,[4,[5]]]]]", "[null,true,\"x\",1.5,[{}]]",
  "{\"b\":1,\"a\":2}", "{\"a\":{\"d\":1,\"c\":[{\"z\":1,\"y\":2}]}}", "{\"B\":1,\"a\":2,\"_\":3,\"1\":4,\"10\":5,\"2\":6}",
  "{\"\\uffff\":1,\"\ud83d\ude00\":2,\"\\ue000\":3,\"z\":4}", "{\"\u00e9\":1,\"e\":2,\"\u0301e\":3}", "{\"a\":1,\"a\":2}",
  "{\"__proto__\":{\"x\":1},\"constructor\":2}", "{\"\":1,\" \":2}", "{\"a\":[3,2,1]}", "{\"k\":\"\\ud800\",\"\\udc00\":1}",
  "[1e-10,1e-5,12345.678,0.5,-0.5,1e100,2e-7]", "{\"4294967295\":1,\"4294967294\":2,\"01\":3,\"-1\":4}",
  " { \"a\" : [ 1 , 2 ] } ",
];
for (const text of CANON) {
  await addCase("canonical", `canonical ${text}`, text, {}, null, async () => {
    const v = JSON.parse(text);
    return { canonical: Custody.canonical(v), hash: await Custody.hash(v) };
  });
}

// --- Date.parse ---------------------------------------------------------------------------
const DATES = [
  "2026-12-20T10:00:00.000Z", "2026-12-20T10:00:00Z", "2026-12-20T10:00Z", "2026-12-20T10Z", "2026-12-20", "2026-12", "2026",
  "+002026-12-20T10:00:00Z", "-000000-01-01T00:00:00Z", "-000001-01-01T00:00:00Z", "2026-12-20T10:00:00.1Z", "2026-12-20T10:00:00.123456789Z",
  "2026-12-20T10:00:00.Z", "2026-12-20T24:00:00Z", "2026-12-20T24:00:01Z", "2026-02-30T00:00:00Z", "2026-02-29T00:00:00Z", "2024-02-29",
  "2026-04-31", "2026-13-01", "2026-00-01", "2026-12-00", "2026-12-32", "2026-12-20t10:00:00z", "2026-12-20T10:00:00+01:00", "2026-12-20T10:00:00+0100",
  "2026-12-20T10:00:00+01", "2026-12-20 10:00:00Z", "2026-12-20T10:00:00", "2026-12-20T10:60:00Z", "2026-12-20T10:00:60Z",
  "2026-12-20T10:00:00.000+24:00", "2026-12-20T10:00:00.000+23:59", " 2026-12-20T10:00:00Z", "2026-12-20T10:00:00Z ", "0", "12345",
  "Dec 20 2026", "Sun, 20 Dec 2026 10:00:00 GMT", "2026/12/20", "12/20/2026", "2026-1-2", "+2026-12-20", "20261220",
  "+275760-09-13T00:00:00.000Z", "+275760-09-13T00:00:00.001Z", "-271821-04-20T00:00:00.000Z", "-271821-04-19T23:59:59.999Z",
  "0000-01-01T00:00:00Z", "2026-12-20T10:00:00.000-00:00", "2026-12-20T10:00:00,5Z", "2026-12-20T1:00:00Z", "true", "",
  "2026-12-20T10:00:00.000Z\n", "2026T10:00Z", "2026-12T10:00Z", "2026-12-20T10:00:00 GMT", "2026-12-20T10:00:00.000UTC",
];
for (const d of DATES) {
  await addCase("date", `Date.parse ${JSON.stringify(d)}`, JSON.stringify(d), {}, null, () => {
    const t = Date.parse(d);
    return Number.isNaN(t) ? null : t;
  });
}
for (const v of ["0", "20261220", "null", "true", "[2026]", "[\"2026-12-20T10:00:00Z\"]", "{}"]) {
  await addCase("date", `Date.parse of JSON ${v}`, v, {}, null, () => {
    const t = Date.parse(JSON.parse(v));
    return Number.isNaN(t) ? null : t;
  });
}

// --- Ed25519 edge cases: WebCrypto (what Node runs) and ed25519.js's fallback over noble ---
{
  const L = (1n << 252n) + 27742317777372353535851937790883648493n;
  const kp = K.donor;
  const msg = encoder.encode("ticket");
  const good = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, msg));
  const pub = Custody.fromBase64Url(kp.public_x);
  const le = (bytes) => bytes.reduceRight((acc, b) => (acc << 8n) | BigInt(b), 0n);
  const toLe = (n) => Uint8Array.from({ length: 32 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
  const sPlusL = new Uint8Array([...good.slice(0, 32), ...toLe(le(good.slice(32)) + L)]);
  const identity = new Uint8Array(32);
  identity[0] = 1;
  const zero = new Uint8Array(32);
  // A point of order 8 (the y-coordinate of a low-order point), and an encoding with y >= p.
  const order8 = Uint8Array.from(Buffer.from("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", "hex"));
  const yTooBig = Uint8Array.from(Buffer.from("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", "hex"));
  const vectors = [
    ["good", pub, good],
    ["flipped bit", pub, Uint8Array.from(good, (b, i) => (i === 10 ? b ^ 1 : b))],
    ["S + L (non-canonical S)", pub, sPlusL],
    ["identity key, R = identity, S = 0", identity, new Uint8Array([...identity, ...zero])],
    ["order-8 key, R = identity, S = 0", order8, new Uint8Array([...identity, ...zero])],
    ["order-8 key, R = order-8 point, S = 0", order8, new Uint8Array([...order8, ...zero])],
    ["key with y >= p", yTooBig, new Uint8Array([...identity, ...zero])],
    ["all-zero key and signature", zero, new Uint8Array(64)],
    ["short signature", pub, good.slice(0, 63)],
  ];
  // Signatures by the donor's key with each small-order point added to R (S honest): a
  // cofactored check takes them, a cofactorless one refuses. And keys with a small-order point
  // added, signed honestly over the sum's bytes.
  {
    const { Point } = noble;
    const sha512 = (...parts) => createHash("sha512").update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
    const h = sha512(kp.seed);
    const clamped = Uint8Array.from(h.subarray(0, 32));
    clamped[0] &= 248;
    clamped[31] &= 127;
    clamped[31] |= 64;
    const a = le(clamped) % L;
    const r = le(sha512(h.subarray(32), msg)) % L;
    const sign = (R, A) => new Uint8Array([...R, ...toLe((r + (le(sha512(R, A, msg)) % L) * a) % L)]);
    const small = ["0100000000000000000000000000000000000000000000000000000000000000", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", "0000000000000000000000000000000000000000000000000000000000000000", "0000000000000000000000000000000000000000000000000000000000000080", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa", "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85"];
    const rB = Point.BASE.multiply(r);
    for (const [i, t] of small.entries()) {
      const T = Point.fromBytes(Uint8Array.from(Buffer.from(t, "hex")), true);
      vectors.push([`R + small-order point ${i}`, pub, sign(rB.add(T).toBytes(), pub)]);
      const At = Point.fromBytes(pub).add(T).toBytes();
      vectors.push([`key + small-order point ${i}`, At, sign(rB.toBytes(), At)]);
      vectors.push([`small-order key ${i}, R = identity, S = 0`, Uint8Array.from(Buffer.from(t, "hex")), new Uint8Array([...identity, ...zero])]);
    }
  }
  // The fallback as pages run it: ed25519.js with every call forced to noble.
  const { Ed25519 } = await import("../../sites/kitchen/ed25519.js");
  const native = crypto.subtle;
  const fallback = { importKey: native.importKey.bind(native), verify: native.verify.bind(native), generateKey: native.generateKey.bind(native), exportKey: native.exportKey.bind(native), sign: native.sign.bind(native) };
  Ed25519.install(fallback, { force: true });
  for (const [name, key, sig] of vectors) {
    const text = JSON.stringify({ key: Buffer.from(key).toString("hex"), sig: Buffer.from(sig).toString("hex"), msg: Buffer.from(msg).toString("hex") });
    await addCase("ed25519", `ed25519 ${name}`, text, {}, null, async () => {
      let webcrypto;
      try {
        const k = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
        webcrypto = await crypto.subtle.verify({ name: "Ed25519" }, k, sig, msg);
      } catch (error) {
        webcrypto = false;
      }
      let nobleOk;
      try {
        const k = await fallback.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
        nobleOk = await fallback.verify({ name: "Ed25519" }, k, sig, msg);
      } catch {
        nobleOk = false;
      }
      return { webcrypto: webcrypto, noble: nobleOk };
    });
  }
}

// --- slip v1 tickets: the kitchen's real, public, pre-signed shards ------------------------
{
  const manifest = JSON.parse(readFileSync(`${ROOT}sites/kitchen/agent-manifest.json`, "utf8"));
  const meta = manifest.slips;
  const { Library } = await import("../../sites/kitchen/library.js");
  Library.loadShard = async (day) => {
    try {
      return JSON.parse(readFileSync(`${ROOT}sites/kitchen/slips/${day}.json`, "utf8"));
    } catch {
      return null;
    }
  };
  const tickets = [];
  for (const at of ["2026-12-20T17:10:00Z", "2026-12-20T19:40:00Z", "2027-01-15T12:00:00Z"]) {
    Library.now = () => Date.parse(at);
    for (const id of Library.itemIds().slice(0, 4)) {
      const slip = await Library.signedSlip(id);
      if (slip.ok) {
        const { ok, ...fields } = slip;
        tickets.push({ ticket: fields, at: Date.parse(at) });
      }
    }
  }
  const slipCase = async (name, slip, m, expectedOrigin, now) => {
    const text = JSON.stringify({ slip: slip, meta: m, expectedOrigin: expectedOrigin });
    return addCase("slip", name, text, {}, now, () => {
      const v = JSON.parse(text);
      return Slips.verify(v.slip, v.meta, { nowMs: now, expectedOrigin: v.expectedOrigin });
    });
  };
  for (const [n, { ticket, at }] of tickets.entries()) {
    await slipCase(`real ticket ${n} (${ticket.item_id})`, ticket, meta, meta.issuer_origin, at);
  }
  const { ticket: t0, at: at0 } = tickets[0];
  const mutate = (fn) => {
    const copy = structuredClone(t0);
    fn(copy);
    return copy;
  };
  const flips = [
    ["due_at moved", (s) => (s.due_at = "2026-12-20T23:00:00.000Z")],
    ["item_id changed", (s) => (s.item_id = tickets[1].ticket.item_id)],
    ["signature bit flipped", (s) => (s.signature = s.signature.slice(0, 10) + (s.signature[10] === "a" ? "b" : "a") + s.signature.slice(11))],
    ["signature uppercase hex", (s) => (s.signature = s.signature.toUpperCase())],
    ["signature truncated", (s) => (s.signature = s.signature.slice(0, 126))],
    ["no signature", (s) => delete s.signature],
    ["empty signature", (s) => (s.signature = "")],
    ["no slip_id", (s) => delete s.slip_id],
    ["null terms_version", (s) => (s.terms_version = null)],
    ["issuer_origin changed", (s) => (s.issuer_origin = "https://evil.example")],
    ["key_id changed (not signed)", (s) => (s.key_id = "0000000000000000")],
    ["extra field (not signed)", (s) => (s.extra = "x")],
    ["field reordered object", (s) => {
      const { slip_id, ...rest } = s;
      Object.keys(s).forEach((k) => delete s[k]);
      Object.assign(s, rest, { slip_id: slip_id });
    }],
    ["issued_at as number", (s) => (s.issued_at = Date.parse(s.issued_at))],
  ];
  for (const [name, fn] of flips) {
    await slipCase(`slip: ${name}`, mutate(fn), meta, meta.issuer_origin, at0);
  }
  await slipCase("slip: past due", t0, meta, meta.issuer_origin, Date.parse(t0.due_at));
  await slipCase("slip: just before due", t0, meta, meta.issuer_origin, Date.parse(t0.due_at) - 1);
  await slipCase("slip: wrong expected origin", t0, meta, "https://shelter.agentlibrary.example", at0);
  await slipCase("slip: no expected origin", t0, meta, undefined, at0);
  await slipCase("slip: terms changed", t0, { ...meta, terms_hash: "0".repeat(64), terms_version: "new" }, meta.issuer_origin, at0);
  await slipCase("slip: no meta", t0, null, meta.issuer_origin, at0);
  const jwk = meta.public_key_jwk;
  const jwks = [
    ["jwk std base64", { ...jwk, x: jwk.x.replaceAll("-", "+").replaceAll("_", "/") }],
    ["jwk padded", { ...jwk, x: jwk.x + "=" }],
    ["jwk junk char", { ...jwk, x: jwk.x.slice(0, 5) + "$" + jwk.x.slice(5) }],
    ["jwk short x", { ...jwk, x: jwk.x.slice(0, 40) }],
    ["jwk wrong kty", { ...jwk, kty: "EC" }],
    ["jwk wrong crv", { ...jwk, crv: "X25519" }],
    ["jwk alg EdDSA", { ...jwk, alg: "EdDSA" }],
    ["jwk alg ES256", { ...jwk, alg: "ES256" }],
    ["jwk use enc", { ...jwk, use: "enc" }],
    ["jwk key_ops sign", { ...jwk, key_ops: ["sign"] }],
    ["jwk has d", { ...jwk, d: jwk.x }],
    ["jwk is a string", "key"],
    ["jwk other key", { ...jwk, x: K.donor.public_x }],
  ];
  for (const [name, j] of jwks) {
    await slipCase(`slip: ${name}`, t0, { ...meta, public_key_jwk: j }, meta.issuer_origin, at0);
  }
  // A ticket signed by a seeded key under a test origin, with unusual field values.
  const testMeta = { issuer_origin: "https://test.example", key_id: "test", public_key_jwk: { kty: "OKP", crv: "Ed25519", x: K.donor.public_x }, terms_version: "t1", terms_hash: "ab".repeat(32) };
  const nodeKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), K.donor.seed]), format: "der", type: "pkcs8" });
  const { sign } = await import("node:crypto");
  const signSlip = (s) => ({ ...s, signature: Buffer.from(sign(null, Slips.payload(s), nodeKey)).toString("hex") });
  const base = { slip_id: "s_test_abcdef_12345678", item_id: "soup", issuer_origin: testMeta.issuer_origin, terms_version: "t1", terms_hash: testMeta.terms_hash, issued_at: "2026-12-20T17:00:00.000Z", due_at: "2026-12-20T19:00:00.000Z" };
  const oddSlips = [
    ["plain", base],
    ["unicode item", { ...base, item_id: "caf\u00e9 \ud83d\ude00 \u2028" }],
    ["lone surrogate item", { ...base, item_id: "x\ud800y" }],
    ["number item", { ...base, item_id: 12.5 }],
    ["object item (key order matters)", { ...base, item_id: { b: 1, a: [1, { d: 2, c: 3 }], 2: "two", 1: "one" } }],
    ["due_at with offset", { ...base, due_at: "2026-12-20T20:00:00+01:00" }],
    ["due_at legacy text", { ...base, due_at: "Dec 21 2026" }],
  ];
  for (const [name, s] of oddSlips) {
    await slipCase(`test slip: ${name}`, signSlip(s), testMeta, testMeta.issuer_origin, START);
  }
}

// --- custody chains ----------------------------------------------------------------------
const SITES = ["https://shelter.example", "https://pantry.example", "https://church.example"];
const SITE_KEY = { "https://shelter.example": "shelter", "https://pantry.example": "fridge", "https://church.example": "stranger" };
const TICKET = { slip_id: "s_demo_abcdef_12345678", item_id: "roast-veg", issuer_origin: "https://kitchen.example", terms_version: "1", terms_hash: "ab".repeat(32), issued_at: "2026-12-20T19:00:00.000Z", due_at: "2026-12-20T21:00:00.000Z", signature: "00" };
const EVENTS = Object.keys(Custody.RULES.events);

function custodyData(event, state) {
  const site = state.destination && chance(0.8) ? state.destination : pick(SITES);
  switch (event) {
    case "offered": {
      const d = chance(0.95) ? { to: pick(SITES) } : {};
      if (chance(0.3)) d.to_key = pick([K[SITE_KEY[d.to]]?.public_x, K.fridge.public_x, "not-a-key", null]);
      if (chance(0.3)) d.bag = pick(["K7Q2", "K7Q2", "K7Q1", "k7q2", "K7Q2X"]);
      if (chance(0.4)) d.portions = pick([10, 10, 3, 0, -5, 2.5, "4"]);
      if (chance(0.3)) d.kind = pick([["hot"], ["cold", "veg"], "hot"]);
      if (chance(0.5)) d.value = pick([{ credits: 20 }, { credits: 20 }, { credits: 7 }, { credits: 1 }, { credits: 0 }, { credits: 2.5 }, { credits: 5, usd: 1 }, 5, { credits: 10001 }, null, { credits: "20" }]);
      return d;
    }
    case "accepted":
      return pick([{}, {}, { to: state.offered_to ?? pick(SITES) }, { to: pick(SITES) }, { to: "" }]);
    case "picked_up":
      return { challenge: pick(["c1", "c2"]) };
    case "checkpoint":
      return chance(0.8) ? { temp_c: pick([63, 4, 4.5, "5", 70.5, null, -0]), source: pick(["sensor", "manual", "x"]) } : {};
    case "rerouted": {
      const d = { to: pick(SITES) };
      if (chance(0.3)) d.to_key = pick([K[SITE_KEY[d.to]].public_x, "junk"]);
      return d;
    }
    case "received": {
      const d = { site: site };
      if (chance(0.4)) d.bag = pick(["K7Q2", "K7Q2", "ZZZZ"]);
      if (chance(0.4)) d.portions = pick([10, 9, 3, 1, 0, 11, 2.5]);
      return d;
    }
    case "refused":
      return { site: site, reason: "too warm" };
    case "withdrawn":
      return { reason: pick(["spoiled", "spoiled", ""]) };
    case "lost":
      return pick([{ reason: "dropped" }, { reason: "" }, {}]);
    case "short":
      return { portions_left: pick([8, 5, 3, 1, 0, 2.5]), reason: pick(["dropped", "dropped", 3]) };
    case "problem":
      return { site: site, reason: pick([...Custody.RULES.problem_reasons, "bad"]) };
    case "released":
      return pick([{ reason: "car trouble" }, { reason: "car trouble" }, { reason: "" }, {}]);
    case "handed_on": {
      const holder = state.driver_key === K.driver2.public_x ? K.driver : K.driver2;
      const d = { to_key: pick([holder.public_x, holder.public_x, holder.public_x, state.driver_key, K.donor.public_x, K[SITE_KEY[state.destination]]?.public_x, "junk"]), reason: pick(["end of shift", "end of shift", ""]) };
      if (chance(0.6)) d.share = pick([400, 400, 0, 1000, 333, 1001, 0.5, "400", -1]);
      return d;
    }
  }
  return {};
}

function custodySigner(event, state, chain) {
  if (chance(0.15)) return pick(Object.values(K));
  const by = Custody.RULES.events[event].by;
  if (by === "donor") return K.donor;
  if (event === "took_over") return signerFor(chain[chain.length - 1].data?.to_key) ?? K.driver2;
  if (by === "driver") return event === "accepted" ? pick([K.driver, K.driver, K.driver2]) : (signerFor(state.driver_key) ?? K.driver);
  if (event === "problem") return signerFor(chain[chain.length - 1].key) ?? K.shelter;
  return K[SITE_KEY[state.destination]] ?? K.shelter;
}

const custodyFinals = [];
for (let walk = 0; walk < 45; walk += 1) {
  clock = START;
  let chain = [walk % 7 === 6 ? { ...TICKET, item_id: `lot-${walk}`, extra: [1, { b: 2, a: 1 }] } : TICKET];
  let state = await Custody.verify(chain);
  for (let step = 0; step < 12; step += 1) {
    const allowed = EVENTS.filter((e) => Custody.RULES.events[e].after.includes(state.state));
    const event = chance(0.85) && allowed.length ? pick(allowed) : pick(EVENTS);
    clock += chance(0.05) ? -10 * 60000 : event === "problem" && chance(0.3) ? 25 * 3600000 : Math.floor(1 + rand() * 120) * 60000;
    const candidate = await Custody.append(chain, event, custodyData(event, state), custodySigner(event, state, chain));
    const now = chance(0.1) ? clock - 6 * 60000 : clock + 60000;
    const donorKey = chance(0.3) ? pick([K.donor.public_x, K.donor.public_x, K.stranger.public_x]) : undefined;
    const verdict = await custodyCase(`custody walk ${walk} step ${step}: ${event}`, candidate, now, donorKey);
    if (verdict.ok) {
      chain = candidate;
      state = verdict;
      await creditCase(`credit walk ${walk} step ${step}: ${verdict.state}`, chain, now);
    } else if (chance(0.5)) {
      clock -= 60000;
    }
  }
  custodyFinals.push({ chain: chain, now: clock + 60000 });
}

// Mutations of the longest walks.
const OTHER_LINK = (await Custody.append([TICKET], "offered", { to: SITES[0] }, K.donor))[1];
const ALT_KEYS = (x) => [x + "=", x.replaceAll("-", "+").replaceAll("_", "/"), x.slice(0, 42) + String.fromCharCode(x.charCodeAt(42) ^ 1), " " + x, [x]];
const mutations = [
  ["edit data field", async (c, i) => { if (c[i].data) c[i].data.extra = 1; return c; }],
  ["edit at", async (c, i) => { c[i].at = new Date(Date.parse(c[i].at) + 1000).toISOString(); return c; }],
  ["edit event", async (c, i) => { c[i].event = pick(EVENTS); return c; }],
  ["edit ticket", async (c) => { c[0].due_at = "2026-12-21T09:00:00.000Z"; return c; }],
  ["edit and re-sign", async (c, i) => { if (c[i].data) c[i].data.note = "x"; return resign(c, i); }],
  ["edit event and re-sign", async (c, i) => { c[i].event = pick(EVENTS); return resign(c, i); }],
  ["swap two links", async (c, i) => { const j = 1 + Math.floor(rand() * (c.length - 1)); [c[i], c[j]] = [c[j], c[i]]; return c; }],
  ["swap two links and re-sign", async (c, i) => { const j = 1 + Math.floor(rand() * (c.length - 1)); [c[i], c[j]] = [c[j], c[i]]; return resign(c, Math.min(i, j)); }],
  ["drop a link", async (c, i) => { c.splice(i, 1); return c; }],
  ["drop a link and re-sign", async (c, i) => { c.splice(i, 1); return resign(c, i); }],
  ["duplicate a link", async (c, i) => { c.splice(i, 0, structuredClone(c[i])); return c; }],
  ["splice in a foreign link", async (c, i) => { c.splice(i, 0, structuredClone(OTHER_LINK)); return c; }],
  ["re-sign by wrong key", async (c, i) => { c[i].key = pick(Object.values(K)).public_x; return resign(c, i); }],
  ["alternate key encoding, re-signed", async (c, i) => { c[i].key = pick(ALT_KEYS(c[i].key)); return resign(c, i); }],
  ["time into the future", async (c, i) => { c[i].at = new Date(Date.parse(c[i].at) + 10 * 60000 + 86400000).toISOString(); return resign(c, i); }],
  ["time backwards", async (c, i) => { c[i].at = new Date(Date.parse(c[i - 1]?.at ?? c[i].at) - 60000).toISOString(); return resign(c, i); }],
  ["time in another format", async (c, i) => { c[i].at = pick([c[i].at.slice(0, 19), c[i].at.replace("T", " "), c[i].at.replace(".000Z", "+00:00"), c[i].at.toLowerCase(), c[i].at.slice(0, 16) + "Z", new Date(Date.parse(c[i].at)).toUTCString(), Date.parse(c[i].at)]); return resign(c, i); }],
  ["v as 1.0 text", async (c) => c],
  ["v as string", async (c, i) => { c[i].v = "1"; return resign(c, i); }],
  ["v as true", async (c, i) => { c[i].v = true; return resign(c, i); }],
  ["event as array", async (c, i) => { c[i].event = [c[i].event]; return resign(c, i); }],
  ["event named after a prototype property", async (c, i) => { c[i].event = pick(["constructor", "toString", "__proto__", "hasOwnProperty"]); return resign(c, i); }],
  ["data null", async (c, i) => { c[i].data = null; return resign(c, i); }],
  ["data array", async (c, i) => { c[i].data = [c[i].data]; return resign(c, i); }],
  ["extra field in link", async (c, i) => { c[i].note = { z: "\ud83d\ude00", a: [1.5, -0, 1e21] }; return resign(c, i); }],
  ["sig removed", async (c, i) => { delete c[i].sig; return c; }],
  ["sig with padding", async (c, i) => { c[i].sig += "=="; return c; }],
  ["link replaced by null", async (c, i) => { c[i] = null; return c; }],
  ["unicode site", async (c, i) => { if (c[i].data && typeof c[i].data.site === "string") c[i].data.site += "\u0301"; return resign(c, i); }],
  ["portions as 3.0 text", async (c) => c],
  ["too long", async (c) => { while (c.length <= 40) c.push(structuredClone(c[c.length - 1])); return c; }],
];
for (const [n, { chain, now }] of custodyFinals.entries()) {
  if (chain.length < 3) continue;
  for (const [name, fn] of mutations) {
    if (!chance(0.55)) continue;
    const i = 1 + Math.floor(rand() * (chain.length - 1));
    const mutated = await fn(structuredClone(chain), i);
    let text = JSON.stringify(mutated);
    if (name === "v as 1.0 text") text = text.replace(/"v":1,/, '"v":1.0,');
    if (name === "portions as 3.0 text") text = text.replace(/"portions":(\d+)(?=[,}])/, '"portions":$1.0');
    await custodyCase(`custody final ${n} mutated: ${name} at ${i}`, mutated, now, chance(0.3) ? K.donor.public_x : undefined, text);
  }
}

// Targeted custody chains: the donor accepting its own run with another spelling of its key.
{
  clock = START;
  let chain = [TICKET];
  chain = await Custody.append(chain, "offered", { to: SITES[0] }, K.donor);
  clock += 60000;
  const alt = await Custody.append(chain, "accepted", {}, K.donor);
  for (const [label, key] of [["same spelling", K.donor.public_x], ["padded", K.donor.public_x + "="], ["standard alphabet", K.donor.public_x.replaceAll("-", "+").replaceAll("_", "/")], ["other trailing bits", K.donor.public_x.slice(0, 42) + String.fromCharCode(K.donor.public_x.charCodeAt(42) ^ 1)]]) {
    const c = structuredClone(alt);
    c[2].key = key;
    await custodyCase(`custody: donor accepts its own run (${label} key)`, await resign(c, 2), clock + 60000, K.donor.public_x);
  }
}

// Targeted credit chains: valued lots carried by one to four phones, handed on with and
// without shares (and back to an earlier phone), received with fewer or more portions counted.
for (let walk = 0; walk < 60; walk += 1) {
  clock = START;
  const portions = pick([10, 10, 7, 3, 1]);
  const offer = { to: SITES[0], portions: portions, value: { credits: pick([20, 7, 1, 0, 10000, 3]) } };
  if (chance(0.3)) offer.part = pick([1, 2, 3]);
  let chain = await Custody.append([TICKET], "offered", offer, K.donor);
  const next = async (event, data, key) => {
    clock += 60000 * (1 + Math.floor(rand() * 20));
    chain = await Custody.append(chain, event, data, key);
  };
  const phones = [K.driver, K.driver2, K.stranger];
  let holder = pick(phones.slice(0, 2));
  await next("accepted", {}, holder);
  await next("picked_up", { challenge: "c1" }, holder);
  for (let hop = Math.floor(rand() * 4); hop > 0; hop -= 1) {
    const to = pick(phones.filter((key) => key !== holder));
    const d = { to_key: to.public_x, reason: "end of shift" };
    if (chance(0.7)) d.share = pick([0, 1000, 500, 333, 400, 999, 1]);
    await next("handed_on", d, holder);
    await next("took_over", {}, to);
    holder = to;
  }
  let left = portions;
  if (portions > 1 && chance(0.3)) {
    left = pick([portions - 1, portions - 1, 1, 0, portions + 5]);
    await next("short", { portions_left: left, reason: "dropped" }, holder);
  }
  const received = { site: SITES[0] };
  if (chance(0.6)) received.portions = pick([left, left, left - 1, 1, 1, 0, left + 3]);
  await next(chance(0.9) ? "received" : "refused", chance(0.9) ? received : { site: SITES[0], reason: "too warm" }, K.shelter);
  if (chance(0.2)) await next("problem", { site: SITES[0], reason: Custody.RULES.problem_reasons[0] }, K.shelter);
  await creditCase(`credit targeted ${walk}`, chain, clock + 60000);
}

// --- exchange chains ---------------------------------------------------------------------
const HASH = "a".repeat(64);
function fieldValue(rule, slots) {
  if (rule.one) return chance(0.9) ? pick(rule.one) : "nope";
  if (rule.int) {
    if (slots && rule.int[1] === 30) return chance(0.9) ? 1 + Math.floor(rand() * slots) : pick([0, slots + 1, 1.5]);
    return chance(0.9) ? rule.int[0] + Math.floor(rand() * (rule.int[1] - rule.int[0] + 1)) : pick([rule.int[0] - 1, rule.int[1] + 1, 2.5, "3"]);
  }
  if (rule.bool) return chance(0.9) ? chance(0.5) : "yes";
  if (rule.hash) return chance(0.9) ? HASH : "A".repeat(64);
  if (rule.key) return chance(0.9) ? pick([K.taker, K.taker2]).public_x : K.poster.public_x;
  if (rule.id) return chance(0.9) ? "library-steps" : "Library Steps";
  if (rule.legs) {
    const legs = [{ from: K.a.public_x, to: K.b.public_x, item: "tool" }, { from: K.b.public_x, to: K.c.public_x, item: "books" }, { from: K.c.public_x, to: K.a.public_x, item: "food" }];
    return chance(0.9) ? legs : pick([legs.slice(0, 1), [legs[0], legs[0]], [{ ...legs[0], to: legs[0].from }, legs[1]]]);
  }
  return null;
}
function fields(spec, slots) {
  const out = {};
  for (const [name, rule] of Object.entries(spec)) {
    if (chance(0.8)) out[name] = fieldValue(rule, slots);
  }
  if (chance(0.04)) out.price = 5;
  return out;
}
const PEOPLE = () => [K.poster, K.taker, K.taker2, K.stranger, K.a, K.b, K.c];

function exchangeSigner(rule, data, verdict, chain, profileName) {
  if (chance(0.12)) return pick(PEOPLE());
  const strandName = rule.whole ? "main" : data.slot !== undefined ? `slot:${data.slot}` : data.leg !== undefined ? `leg:${data.leg}` : "main";
  const taker = verdict?.strands?.[strandName]?.taker;
  switch (rule.by) {
    case "poster": return K.poster;
    case "taker": return signerFor(taker) ?? pick([K.taker, K.taker2]);
    case "either": return pick([K.poster, signerFor(taker) ?? K.taker]);
    case "member": {
      const left = [K.a, K.b, K.c].filter((k) => !(verdict?.joined ?? []).includes(k.public_x));
      return left.length && chance(0.9) ? pick(left) : pick([K.a, K.b, K.c]);
    }
    case "receiver": return signerFor(taker) ?? K.b;
  }
  return K.poster;
}

const exchangeFinals = [];
for (const profileName of Object.keys(Exchange.PROFILES)) {
  const profile = Exchange.PROFILES[profileName];
  for (let walk = 0; walk < 14; walk += 1) {
    clock = START;
    const slots = profileName === "shifts" ? 3 : undefined;
    const postFields = fields(profile.post, slots);
    if (profileName === "shifts" && chance(0.9)) postFields.slots = 3;
    if (profileName === "ring" && chance(0.9)) postFields.legs = fieldValue(profile.post.legs);
    const until = new Date(clock + (chance(0.95) ? 3 * 86400000 : 31 * 86400000)).toISOString();
    let chain = await Exchange.post(profileName, postFields, until, K.poster);
    let verdict = await exchangeCase(`exchange ${profileName} walk ${walk}: post`, chain, clock + 60000);
    if (!verdict.ok) continue;
    for (let step = 0; step < 12; step += 1) {
      const events = Object.keys(profile.events);
      const strandStates = Object.values(verdict.strands ?? {}).map((s) => s.state);
      const allowed = events.filter((e) => {
        const after = profile.events[e].after;
        return after === "closed" ? strandStates.some((s) => profile.closed.includes(s)) : strandStates.some((s) => after.includes(s)) || (after.includes("set") && verdict.joined?.length === verdict.members?.length);
      });
      const event = chance(0.85) && allowed.length ? pick(allowed) : pick(events);
      const rule = profile.events[event];
      const data = chance(0.95) ? fields(rule.data, slots) : pick([{}, { slot: 99 }]);
      if (profileName === "shifts" && rule.data.slot && data.slot === undefined && chance(0.8)) data.slot = 1 + Math.floor(rand() * 3);
      if (profileName === "ring" && rule.data.leg && chance(0.9)) data.leg = Math.floor(rand() * 3);
      clock += chance(0.05) ? -5 * 60000 : chance(0.08) ? pick([13, 25, 49]) * 3600000 : Math.floor(1 + rand() * 90) * 60000;
      const candidate = await Exchange.append(chain, event, data, exchangeSigner(rule, data, verdict, chain, profileName));
      const now = chance(0.1) ? clock - 6 * 60000 : clock + 60000;
      const v = await exchangeCase(`exchange ${profileName} walk ${walk} step ${step}: ${event}`, candidate, now);
      if (v.ok) {
        chain = candidate;
        verdict = v;
      }
    }
    exchangeFinals.push({ chain: chain, now: clock + 60000, profile: profileName });
  }
}
const exMutations = [
  ["edit post field", async (c) => { c[0].fields.extra = 1; return c; }],
  ["edit post and re-sign all", async (c) => { c[0].until = new Date(Date.parse(c[0].at) + 86400000).toISOString(); return resign(c, 0); }],
  ["post with prev", async (c) => { c[0].prev = "x"; return resign(c, 0); }],
  ["post key in another spelling", async (c) => { c[0].key += "="; return resign(c, 0); }],
  ["post profile as array", async (c) => { c[0].profile = [c[0].profile]; return resign(c, 0); }],
  ["post profile named after a prototype property", async (c) => { c[0].profile = "constructor"; return resign(c, 0); }],
  ["edit step data", async (c, i) => { c[i].data.zz = 1; return resign(c, i); }],
  ["swap steps and re-sign", async (c, i) => { const j = 1 + Math.floor(rand() * (c.length - 1)); [c[i], c[j]] = [c[j], c[i]]; return resign(c, Math.min(i, j)); }],
  ["drop a step and re-sign", async (c, i) => { c.splice(i, 1); return resign(c, i); }],
  ["duplicate a step and re-sign", async (c, i) => { c.splice(i, 0, structuredClone(c[i])); return resign(c, i); }],
  ["re-sign by wrong key", async (c, i) => { c[i].key = pick(PEOPLE()).public_x; return resign(c, i); }],
  ["alternate key encoding, re-signed", async (c, i) => { c[i].key = pick(ALT_KEYS(c[i].key)); return resign(c, i); }],
  ["step time skew", async (c, i) => { c[i].at = new Date(Date.parse(c[i].at) + pick([-3600000, 2 * 86400000])).toISOString(); return resign(c, i); }],
  ["step event named after a prototype property", async (c, i) => { c[i].event = pick(["constructor", "toString"]); return resign(c, i); }],
  ["step event as array", async (c, i) => { c[i].event = [c[i].event]; return resign(c, i); }],
  ["step data null", async (c, i) => { c[i].data = null; return resign(c, i); }],
  ["slot as 1.0 text", async (c) => c],
  ["ring post without legs", async (c) => { if (c[0].profile === "ring") delete c[0].fields.legs; return resign(c, 0); }],
  ["rating without stars", async (c) => {
    const k = signerFor(c[0].key);
    const last = c.length;
    let out = await Exchange.append(c, "rated", {}, k);
    out = await Exchange.append(out, "rated", { stars: 3 }, k);
    return out.length > last ? out : c;
  }],
];
for (const [n, { chain, now }] of exchangeFinals.entries()) {
  if (chain.length < 2) continue;
  for (const [name, fn] of exMutations) {
    if (!chance(0.5)) continue;
    const i = 1 + Math.floor(rand() * (chain.length - 1));
    let mutated;
    try {
      mutated = await fn(structuredClone(chain), i);
    } catch {
      continue;
    }
    let text = JSON.stringify(mutated);
    if (name === "slot as 1.0 text") text = text.replace(/"slot":(\d+)(?=[,}])/, '"slot":$1.0');
    await exchangeCase(`exchange final ${n} (${chain[0].profile}) mutated: ${name} at ${i}`, mutated, now, text);
  }
  await exchangeCase(`exchange final ${n} (${chain[0].profile}) checked much later`, chain, now + 40 * 86400000);
}

process.stdout.write(JSON.stringify(cases));
