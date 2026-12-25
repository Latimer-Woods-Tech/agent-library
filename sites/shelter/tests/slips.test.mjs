// The ticket check every door uses (slips.js): a kitchen's signature over the ticket's fields,
// against the key the kitchen publishes. A forged signature is refused as forged, never left as
// "couldn't check", even on a browser that can't check Ed25519.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { Slips } = await import("../slips.js");
const { Library: Kitchen } = await import("../../kitchen/library.js");
const META = JSON.parse(await readFile(new URL("../../kitchen/agent-manifest.json", import.meta.url), "utf8")).slips;
Kitchen.loadShard = async (day) => JSON.parse(await readFile(new URL(`../../kitchen/slips/${day}.json`, import.meta.url), "utf8"));
const AT = Date.parse("2026-12-25T18:00:00Z");
const window = Kitchen.windowStart(AT);
const ticket = { ...(await Kitchen.unsignedSlip("roast-veg", window)), ...(({ issuer_origin, key_id, signature }) => ({ issuer_origin, key_id, signature }))(await Kitchen.signature("roast-veg", window)) };
const check = (slip) => Slips.verify(slip, META, { nowMs: AT, expectedOrigin: META.issuer_origin });

test("a ticket's signature is 64 bytes the kitchen's key signed, or it's refused", async () => {
  assert.equal((await check(ticket)).state, "verified");
  for (const signature of [ticket.signature.slice(0, 126), `${ticket.signature}00`, "00", "zz".repeat(64), ticket.signature.slice(0, 127)]) {
    assert.equal((await check({ ...ticket, signature })).state, "bad_signature", signature.length);
  }
});

test("on a browser that can't check Ed25519, a malformed signature is still refused as forged", async () => {
  const saved = globalThis.crypto.subtle.importKey;
  globalThis.crypto.subtle.importKey = async () => {
    throw new DOMException("Ed25519 isn't supported here", "NotSupportedError");
  };
  try {
    assert.equal((await check(ticket)).state, "key_unavailable", "a well-formed one can only be left unchecked");
    assert.equal((await check({ ...ticket, signature: ticket.signature.slice(0, 126) })).state, "bad_signature");
    assert.equal((await check({ ...ticket, signature: `${ticket.signature}00` })).state, "bad_signature");
  } finally {
    globalThis.crypto.subtle.importKey = saved;
  }
});
