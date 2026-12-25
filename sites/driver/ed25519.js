// Ed25519 for browsers whose WebCrypto lacks it (Chrome before 137, older Android WebViews).
// custody.js and slips.js import this first. Where crypto.subtle signs Ed25519 itself, nothing
// changes. Where it refuses (NotSupportedError), generateKey, importKey, exportKey, sign and
// verify for Ed25519 go to the vendored noble-ed25519 (MIT, see noble-ed25519.LICENSE; v3.2.0 from npm,
// with its strict verify changed to check cofactorless, as native engines do). The signatures
// are the same bytes either way, and both refuse the same ones: a signature with a small-order
// point added to R, which upstream noble took, fails on both (vector bad_signature_torsion_R).
// So a phone on the fallback and a phone without it give every record the same verdict.
// The cost, stated on the page: a fallback key's private half is kept as bytes in this
// browser's storage, where a native key is one the browser won't export.
import * as ed from "./noble-ed25519.js";

export class Ed25519 {
  // True once this page has made or used a fallback key. Pages show it next to the key.
  static used = false;

  static isEd(algorithm) {
    return String(typeof algorithm === "string" ? algorithm : algorithm?.name).toLowerCase() === "ed25519";
  }

  static bytes(data) {
    return ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  }

  static buffer(bytes) {
    return bytes.slice().buffer;
  }

  static key(type, publicBytes, secretBytes, usages) {
    Ed25519.used = true;
    const key = { type: type, algorithm: { name: "Ed25519" }, extractable: type === "public", usages: usages, ed25519_fallback: true, public_bytes: publicBytes };
    return type === "private" ? { ...key, secret_bytes: secretBytes } : key;
  }

  static base64Url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }

  static fromBase64Url(text) {
    const padded = String(text).replaceAll("-", "+").replaceAll("_", "/");
    return Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) => c.charCodeAt(0));
  }

  /**
   * Whether this browser can sign records here, and how.
   *
   * :return: A promise of {ok, fallback, line}: line is what the page shows, or null when the
   *     browser signs by itself.
   */
  static async status() {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      return { ok: false, fallback: false, line: "This browser can't sign records on this page: open it over https in a current Chrome, Safari or Firefox." };
    }
    try {
      const pair = await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
      return pair.privateKey?.ed25519_fallback
        ? { ok: true, fallback: true, line: "This browser can't make signing keys itself, so this page makes them with its own code. The key stays on this phone, in ordinary browser storage." }
        : { ok: true, fallback: false, line: null };
    } catch (error) {
      return { ok: false, fallback: false, line: `This browser can't sign records on this page (${error?.name ?? "error"}): open it in a current Chrome, Safari or Firefox.` };
    }
  }

  /**
   * Route Ed25519 calls on a SubtleCrypto to the fallback when it refuses them.
   *
   * :param subtle: The SubtleCrypto to patch (globalThis.crypto.subtle).
   * :param options: {force: true} sends every Ed25519 call to the fallback (tests).
   * :return: The same subtle.
   */
  static install(subtle, options = {}) {
    if (!subtle || subtle.ed25519_fallback) {
      return subtle;
    }
    const native = {};
    for (const name of ["generateKey", "importKey", "exportKey", "sign", "verify"]) {
      native[name] = subtle[name].bind(subtle);
    }
    // Native first; the fallback only when the browser says it can't.
    const tryNative = async (call, fallback) => {
      if (options.force) {
        return fallback();
      }
      try {
        return await call();
      } catch (error) {
        if (error?.name === "NotSupportedError") {
          return fallback();
        }
        throw error;
      }
    };
    subtle.generateKey = (algorithm, extractable, usages) => !Ed25519.isEd(algorithm) ? native.generateKey(algorithm, extractable, usages) : tryNative(() => native.generateKey(algorithm, extractable, usages), async () => {
      const secret = ed.utils.randomSecretKey();
      const pub = await ed.getPublicKeyAsync(secret);
      return { privateKey: Ed25519.key("private", pub, secret, ["sign"]), publicKey: Ed25519.key("public", pub, null, ["verify"]) };
    });
    subtle.importKey = (format, data, algorithm, extractable, usages) => !Ed25519.isEd(algorithm) ? native.importKey(format, data, algorithm, extractable, usages) : tryNative(() => native.importKey(format, data, algorithm, extractable, usages), async () => {
      const pub = format === "raw" ? Ed25519.bytes(data) : format === "jwk" && data?.kty === "OKP" && data?.crv === "Ed25519" && !data.d ? Ed25519.fromBase64Url(data.x) : null;
      if (!pub || pub.length !== 32) {
        throw new DOMException("Only a 32-byte Ed25519 public key can be imported here.", "DataError");
      }
      return Ed25519.key("public", Uint8Array.from(pub), null, ["verify"]);
    });
    subtle.exportKey = (format, key) => {
      if (!key?.ed25519_fallback) {
        return native.exportKey(format, key);
      }
      if (key.type !== "public") {
        return Promise.reject(new DOMException("A device's private key is not exported.", "InvalidAccessError"));
      }
      return Promise.resolve(format === "jwk" ? { kty: "OKP", crv: "Ed25519", x: Ed25519.base64Url(key.public_bytes) } : Ed25519.buffer(key.public_bytes));
    };
    subtle.sign = async (algorithm, key, data) => {
      if (!key?.ed25519_fallback) {
        return native.sign(algorithm, key, data);
      }
      if (key.type !== "private") {
        throw new DOMException("Sign with the private key.", "InvalidAccessError");
      }
      return Ed25519.buffer(await ed.signAsync(Ed25519.bytes(data), key.secret_bytes));
    };
    subtle.verify = async (algorithm, key, signature, data) => {
      if (!key?.ed25519_fallback) {
        return native.verify(algorithm, key, signature, data);
      }
      try {
        return await ed.verifyAsync(Ed25519.bytes(signature), Ed25519.bytes(data), key.public_bytes, { zip215: false });
      } catch {
        return false;
      }
    };
    subtle.ed25519_fallback = true;
    return subtle;
  }
}

Ed25519.install(globalThis.crypto?.subtle);
