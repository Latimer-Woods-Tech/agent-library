// Agent Library loan slips: the shared format and the verifier.
// The signing side lives in scripts/gen-demo-keys.mjs, which imports this file so signer
// and verifier cannot drift apart.
// It has no DOM code and uses only Web Crypto, so the browser, the bridge frame and
// Node 22 run it the same way.
//
// A slip is the loan's own fields plus an Ed25519 signature over them:
//   slip_id, item_id, issuer_origin, terms_version, terms_hash, issued_at, due_at.
// The shelf's PUBLIC key is published in its agent-manifest.json under "slips".
// See docs/SLIPS.md for the trust model (read it: this is a demo of the format).

// Checks Ed25519 where this browser's WebCrypto can't (see ed25519.js).
import "./ed25519.js";

/**
 * Builds the signed payload of a slip and checks a slip against a shelf's published key
 * and current terms.
 */
export class Slips {
  static PROTOCOL = "agentlibrary-slip/v1";

  // The signed fields, in the fixed order they are serialised.
  static FIELDS = ["slip_id", "item_id", "issuer_origin", "terms_version", "terms_hash", "issued_at", "due_at"];

  /**
   * Build the exact bytes that are signed: a protocol line, then the fields as compact
   * JSON in a fixed order. A different order or an extra field changes the bytes.
   *
   * :param slip: An object holding the signed fields.
   * :return: The payload as UTF-8 bytes.
   */
  static payload(slip) {
    const ordered = {};
    for (const key of Slips.FIELDS) {
      ordered[key] = slip?.[key];
    }
    return new TextEncoder().encode(`${Slips.PROTOCOL}\n${JSON.stringify(ordered)}`);
  }

  /**
   * Encode bytes as lowercase hex.
   *
   * :param bytes: A Uint8Array.
   * :return: The text.
   */
  static hex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Decode lowercase hex.
   *
   * :param text: The text.
   * :return: A Uint8Array, or null when the text is not even-length hex.
   */
  static fromHex(text) {
    if (typeof text !== "string" || text.length % 2 !== 0 || !/^[0-9a-f]+$/.test(text)) {
      return null;
    }
    return Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
  }

  /**
   * Check a slip. A forged or damaged slip is reported as such before anything else, so
   * nobody reads "loan ended" on a forgery.
   *
   * :param slip: The slip fields plus signature.
   * :param meta: The shelf's published "slips" block (issuer_origin, key_id,
   *     public_key_jwk, terms_version, terms_hash) from its agent-manifest.json.
   * :param options: nowMs, and expectedOrigin, the shelf origin the desk trusts.
   * :return: {state, detail}. state is one of verified, loan_ended, terms_changed,
   *     bad_signature, unsigned, unknown_issuer, key_unavailable.
   */
  static async verify(slip, meta, options) {
    const nowMs = options?.nowMs ?? Date.now();
    if (!slip || typeof slip.signature !== "string" || slip.signature === "") {
      return { state: "unsigned", detail: "The slip carries no signature." };
    }
    for (const key of Slips.FIELDS) {
      if (slip[key] === undefined || slip[key] === null || slip[key] === "") {
        return { state: "bad_signature", detail: `The slip lacks ${key}, so it cannot match what was signed.` };
      }
    }
    if (!options?.expectedOrigin || slip.issuer_origin !== options.expectedOrigin) {
      return { state: "unknown_issuer", detail: `The slip names ${slip.issuer_origin}, which is not the shelf asked.` };
    }
    if (!meta || meta.issuer_origin !== options.expectedOrigin || !meta.public_key_jwk) {
      return { state: "key_unavailable", detail: "The shelf's published public key could not be read, so the slip is unverified." };
    }
    const signature = Slips.fromHex(slip.signature);
    let ok = false;
    if (signature && signature.length === 64) {
      try {
        const key = await globalThis.crypto.subtle.importKey("jwk", meta.public_key_jwk, { name: "Ed25519" }, false, ["verify"]);
        ok = await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, signature, Slips.payload(slip));
      } catch (error) {
        return { state: "key_unavailable", detail: `This browser could not check Ed25519 signatures (${error.name}), so the slip is unverified.` };
      }
    }
    if (!ok) {
      return { state: "bad_signature", detail: "The signature does not match the slip fields and the shelf's published key." };
    }
    if (slip.terms_hash !== meta.terms_hash) {
      return { state: "terms_changed", detail: `The shelf's published catalog or terms changed (now ${meta.terms_version}) since this slip. Borrow again.` };
    }
    if (!(Date.parse(slip.due_at) > nowMs)) {
      return { state: "loan_ended", detail: `The loan ended at ${slip.due_at}; it returned itself.` };
    }
    return { state: "verified", detail: `Signature valid for key ${meta.key_id}; terms ${slip.terms_version} are current; due ${slip.due_at}.` };
  }
}
