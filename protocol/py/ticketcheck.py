#!/usr/bin/env python3
"""ticketcheck: an independent Python verifier for the Agent Library ticket formats.

A clean-room second implementation, written from reading the JavaScript reference
(sites/kitchen/custody.js, sites/desk/slips.js via sites/kitchen/library.js, and
protocol/exchange.js), not by translating it line for line. It exists to show that the
formats are a protocol: a chain that one implementation accepts, the other accepts, with the
same result code, the same link index and the same result fields.

What is here:
  canonical(value)          Custody.canonical: sorted keys, JavaScript number and string text.
  link_hash(link)           Custody.hash: SHA-256 hex of the canonical text.
  signature_ok(link)        Custody.signatureOk: Ed25519 over canonical(link without "sig").
  slip_verify(slip, meta)   Slips.verify: the slip v1 ticket (link 0) against the donor's
                            published key (the "slips" block of its agent-manifest.json).
  custody_verify(chain)     Custody.verify, same codes and fields.
  door_check(chain, ...)    Custody.doorCheck.
  lot_key(ticket)           Custody.lotKey.
  temperature_ok(...)       Custody.temperatureOk.
  exchange_verify(chain)    Exchange.verify for every profile.
  timebank, lapsed_at, care_log   Exchange.timebank, lapsedAt, careLog.

JSON values are held the way JavaScript holds them: every number is a float (an IEEE double),
`UNDEF` stands for JavaScript's undefined (a property that isn't there), and None is null.
Always load JSON with `load_json` / `loads_json` so numbers are doubles.

Only the standard library and `cryptography` (for Ed25519). Python 3.12.

CLI:
  python3 -I protocol/py/ticketcheck.py verify chain.json [--now ISO] [--donor-key X]
      [--manifest agent-manifest.json ...]
  python3 -I protocol/py/ticketcheck.py exchange chain.json [--now ISO]
  python3 -I protocol/py/ticketcheck.py slip ticket.json --manifest agent-manifest.json [--now ISO]
  python3 -I protocol/py/ticketcheck.py canonical value.json
  python3 -I protocol/py/ticketcheck.py hash value.json
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import sys
import time

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey


# --- JavaScript values ----------------------------------------------------------------------


class _Undefined:
    """JavaScript's undefined: a property that isn't there."""

    _instance = None

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __repr__(self):
        return "UNDEF"

    def __bool__(self):
        return False


UNDEF = _Undefined()


def _reject_constant(name):
    raise ValueError(f"JSON has no {name}")


def loads_json(text: str):
    """Parse JSON the way JSON.parse does: every number a double, no NaN or Infinity literals."""
    return json.loads(text, parse_int=float, parse_float=float, parse_constant=_reject_constant)


def load_json(path: str):
    """Read a JSON file as UTF-8 (bad bytes become U+FFFD, as Node's readFileSync does)."""
    with open(path, "rb") as handle:
        return loads_json(handle.read().decode("utf-8", errors="replace"))


def is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def is_integer(value) -> bool:
    """Number.isInteger."""
    return is_number(value) and math.isfinite(value) and float(value) == math.floor(value)


def typeof(value) -> str:
    if value is UNDEF:
        return "undefined"
    if isinstance(value, bool):
        return "boolean"
    if is_number(value):
        return "number"
    if isinstance(value, str):
        return "string"
    return "object"


def truthy(value) -> bool:
    """JavaScript truthiness: undefined, null, false, 0, -0, NaN and "" are false."""
    if value is UNDEF or value is None or value is False:
        return False
    if is_number(value):
        return value == value and value != 0
    if isinstance(value, str):
        return value != ""
    return True


def strict_eq(a, b) -> bool:
    """===. Objects and arrays are equal only to themselves."""
    if a is UNDEF or b is UNDEF:
        return a is b
    if a is None or b is None:
        return a is b
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if is_number(a) or is_number(b):
        return is_number(a) and is_number(b) and float(a) == float(b)
    if isinstance(a, str) or isinstance(b, str):
        return isinstance(a, str) and isinstance(b, str) and a == b
    return a is b


def includes(items, value) -> bool:
    """Array.prototype.includes (SameValueZero; no NaN can come from JSON)."""
    return any(strict_eq(item, value) for item in items)


def get(obj, key):
    """obj?.[key] for an own property of a JSON object; UNDEF otherwise. Never reads a
    prototype: see the report on prototype names."""
    if isinstance(obj, dict) and key in obj:
        return obj[key]
    return UNDEF


def nullish(value, default):
    """value ?? default."""
    return default if value is UNDEF or value is None else value


def num_text(x) -> str:
    """Number::toString(10): the shortest digits that round-trip, laid out as ECMAScript says."""
    x = float(x)
    if x != x:
        return "NaN"
    if x == math.inf:
        return "Infinity"
    if x == -math.inf:
        return "-Infinity"
    if x == 0:
        return "0"
    sign = "-" if x < 0 else ""
    match = re.fullmatch(r"(\d+)(?:\.(\d+))?(?:e([+-]\d+))?", repr(abs(x)))
    whole, frac, exp = match.group(1), match.group(2) or "", int(match.group(3) or 0)
    digits = whole + frac
    n = len(whole) + exp
    stripped = digits.lstrip("0")
    n -= len(digits) - len(stripped)
    digits = stripped.rstrip("0") or "0"
    k = len(digits)
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        text = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        text = digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + ("+" if e >= 0 else "-") + str(abs(e))
    return sign + text


def js_string(value) -> str:
    """String(value)."""
    if value is UNDEF:
        return "undefined"
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if is_number(value):
        return num_text(value)
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return ",".join("" if v is None or v is UNDEF else js_string(v) for v in value)
    return "[object Object]"


def utf16_units(text: str) -> list[int]:
    data = text.encode("utf-16-le", "surrogatepass")
    return [data[i] | (data[i + 1] << 8) for i in range(0, len(data), 2)]


def utf16_key(text: str) -> bytes:
    """Sort key giving JavaScript's default sort order: UTF-16 code units, not code points."""
    return text.encode("utf-16-be", "surrogatepass")


def utf16_slice(text: str, start: int, end: int) -> str:
    """String.prototype.slice on UTF-16 code units."""
    units = utf16_units(text)[start:end]
    raw = b"".join(u.to_bytes(2, "little") for u in units)
    return raw.decode("utf-16-le", "surrogatepass")


_ESCAPES = {0x22: '\\"', 0x5C: "\\\\", 0x08: "\\b", 0x0C: "\\f", 0x0A: "\\n", 0x0D: "\\r", 0x09: "\\t"}


def quote(text: str) -> str:
    """JSON.stringify of a string (well-formed: a lone surrogate is written as \\udxxx)."""
    units = utf16_units(text)
    out = ['"']
    i = 0
    while i < len(units):
        u = units[i]
        if u in _ESCAPES:
            out.append(_ESCAPES[u])
        elif u < 0x20:
            out.append(f"\\u{u:04x}")
        elif 0xD800 <= u <= 0xDBFF and i + 1 < len(units) and 0xDC00 <= units[i + 1] <= 0xDFFF:
            out.append(chr(0x10000 + ((u - 0xD800) << 10) + (units[i + 1] - 0xDC00)))
            i += 1
        elif 0xD800 <= u <= 0xDFFF:
            out.append(f"\\u{u:04x}")
        else:
            out.append(chr(u))
        i += 1
    out.append('"')
    return "".join(out)


_INDEX = re.compile(r"0|[1-9][0-9]*")


def own_keys(obj: dict) -> list[str]:
    """Object.keys order: array-index keys ascending, then the rest in insertion order."""
    index = [k for k in obj if _INDEX.fullmatch(k) and int(k) < 4294967295]
    named = [k for k in obj if not (_INDEX.fullmatch(k) and int(k) < 4294967295)]
    return sorted(index, key=int) + named


def stringify(value):
    """JSON.stringify(value) (no indent). Returns UNDEF where JavaScript returns undefined."""
    if value is UNDEF:
        return UNDEF
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if is_number(value):
        return num_text(value) if math.isfinite(value) else "null"
    if isinstance(value, str):
        return quote(value)
    if isinstance(value, list):
        return "[" + ",".join("null" if (t := stringify(v)) is UNDEF else t for v in value) + "]"
    parts = []
    for k in own_keys(value):
        text = stringify(value[k])
        if text is not UNDEF:
            parts.append(quote(k) + ":" + text)
    return "{" + ",".join(parts) + "}"


def canonical(value) -> str:
    """Custody.canonical: arrays in order, object keys sorted by UTF-16 code units, everything
    else as JSON.stringify writes it."""
    # undefined (never in parsed JSON, only in values built in memory) is read as JSON reads it
    # back: an object key with no value isn't there, and undefined anywhere else is null.
    if isinstance(value, list):
        return "[" + ",".join(canonical(v) for v in value) + "]"
    if isinstance(value, dict):
        keys = sorted((k for k in value.keys() if value[k] is not UNDEF), key=utf16_key)
        return "{" + ",".join(quote(k) + ":" + canonical(value[k]) for k in keys) + "}"
    if value is UNDEF:
        return "null"
    text = stringify(value)
    return "null" if text is UNDEF else text


def link_hash(link) -> str:
    """Custody.hash: SHA-256 hex of the canonical text as UTF-8."""
    text = canonical(link)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# --- base64 ---------------------------------------------------------------------------------

_B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
_B64_VALUE = {c: i for i, c in enumerate(_B64)}


def _b64_bits(chars: str) -> bytes:
    bits = 0
    nbits = 0
    out = bytearray()
    for c in chars:
        bits = (bits << 6) | _B64_VALUE[c]
        nbits += 6
        if nbits >= 8:
            nbits -= 8
            out.append((bits >> nbits) & 0xFF)
    return bytes(out)


def atob(text: str) -> bytes:
    """WHATWG forgiving-base64 decode (what atob does). Raises ValueError where atob throws."""
    text = re.sub(r"[\t\n\f\r ]", "", text)
    if len(text) % 4 == 0:
        if text.endswith("=="):
            text = text[:-2]
        elif text.endswith("="):
            text = text[:-1]
    if len(text) % 4 == 1 or any(c not in _B64_VALUE for c in text):
        raise ValueError("invalid base64")
    return _b64_bits(text)


def from_base64url(value) -> bytes:
    """Custody.fromBase64Url, including its String() of a non-string and atob's leniency."""
    padded = js_string(value).replace("-", "+").replace("_", "/")
    units = len(utf16_units(padded))
    return atob(padded + "=" * ((4 - units % 4) % 4))


def to_base64url(data: bytes) -> str:
    import base64

    return base64.b64encode(data).decode().replace("+", "-").replace("/", "_").rstrip("=")


def node_buffer_base64(text: str) -> bytes:
    """Buffer.from(text, "base64") as Node decodes a JWK's x: either alphabet, characters
    outside it skipped, stops at the first "="."""
    chars = []
    for c in text:
        if c == "=":
            break
        if c == "-":
            c = "+"
        elif c == "_":
            c = "/"
        if c in _B64_VALUE:
            chars.append(c)
    if len(chars) % 4 == 1:
        chars = chars[:-1]
    return _b64_bits("".join(chars))


_KEY = re.compile(r"[A-Za-z0-9_-]{43}")


_SIG = re.compile(r"[A-Za-z0-9_-]{86}")

# Custody.WEAK_KEYS: the eight points of order dividing 8, and the two whose x is 0 written
# with the sign bit set.
WEAK_KEYS = frozenset(
    bytes.fromhex(h)
    for h in (
        "0100000000000000000000000000000000000000000000000000000000000000",
        "0100000000000000000000000000000000000000000000000000000000000080",
        "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
        "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000080",
        "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
        "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
        "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
        "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    )
)


def is_key(value) -> bool:
    """Custody.isKey: one spelling per key, no point of small order, no y at or above p."""
    if not isinstance(value, str) or _KEY.fullmatch(value) is None:
        return False
    raw = from_base64url(value)
    if to_base64url(raw) != value or raw in WEAK_KEYS:
        return False
    return not ((raw[31] & 0x7F) == 0x7F and all(b == 0xFF for b in raw[1:31]) and raw[0] >= 0xED)


def is_signature(value) -> bool:
    """Custody.isSignature: 64 bytes in their one spelling."""
    return isinstance(value, str) and _SIG.fullmatch(value) is not None and to_base64url(from_base64url(value)) == value


def ed25519_ok(public: bytes, signature: bytes, message: bytes) -> bool:
    if len(public) != 32:
        raise ValueError("DataError")
    try:
        Ed25519PublicKey.from_public_bytes(public).verify(signature, message)
        return True
    except (InvalidSignature, ValueError):
        return False


def signature_ok(link) -> bool:
    """Custody.signatureOk: the link without "sig", canonical, signed by the key it names."""
    try:
        if not isinstance(link, dict):
            return False
        body = {k: v for k, v in link.items() if k != "sig"}
        if not is_key(get(body, "key")) or not is_signature(get(link, "sig")):
            return False
        public = from_base64url(get(body, "key"))
        sig = from_base64url(get(link, "sig"))
        return ed25519_ok(public, sig, canonical(body).encode("utf-8"))
    except Exception:
        return False


# --- time -----------------------------------------------------------------------------------

_MAX_TIME = 8.64e15
_DATE = re.compile(
    r"(?P<year>[+-]\d{6}|\d{4})(?:-(?P<month>\d{2})(?:-(?P<day>\d{2}))?)?"
    r"(?:[Tt ](?P<hour>\d{2}):(?P<minute>\d{2})(?::(?P<second>\d{2})(?:\.(?P<frac>\d+))?)?"
    r"(?P<zone>[Zz]|[+-]\d{2}:?\d{2})?)?"
)


def _days_from_civil(y: int, m: int, d: int) -> int:
    y -= m <= 2
    era = y // 400  # floor division already (the C form adjusts for truncation)
    yoe = y - era * 400
    doy = (153 * (m + (-3 if m > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def date_parse(value) -> float:
    """Date.parse, for the ISO 8601 forms V8 takes on its ISO path (see the report): the
    ECMAScript date-time string format, plus a day 29-31 in any month (rolled over), 24:00,
    lowercase t and z, a space for T, any number of fraction digits, and +hhmm offsets. A time
    with no offset is read as UTC (V8 reads it in the checker's local zone). Anything V8 would
    hand to its legacy parser is NaN here."""
    text = js_string(value)
    match = _DATE.fullmatch(text)
    if not match:
        return math.nan
    year_text = match.group("year")
    if year_text == "-000000":
        return math.nan
    year = int(year_text)
    month = int(match.group("month") or 1)
    day = int(match.group("day") or 1)
    hour = int(match.group("hour") or 0)
    minute = int(match.group("minute") or 0)
    second = int(match.group("second") or 0)
    ms = int((match.group("frac") or "0")[:3].ljust(3, "0"))
    if not (1 <= month <= 12 and 1 <= day <= 31 and minute <= 59 and second <= 59):
        return math.nan
    if hour > 24 or (hour == 24 and (minute or second or ms)):
        return math.nan
    offset = 0
    zone = match.group("zone")
    if zone and zone not in "Zz":
        digits = zone[1:].replace(":", "")
        oh, om = int(digits[:2]), int(digits[2:])
        if oh > 23 or om > 59:
            return math.nan
        offset = (oh * 60 + om) * (1 if zone[0] == "+" else -1)
    days = _days_from_civil(year, month, 1) + day - 1
    t = days * 86400000 + ((hour * 60 + minute - offset) * 60 + second) * 1000 + ms
    if abs(t) > _MAX_TIME:
        return math.nan
    return float(t)


_LINK_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z")


def link_time(value) -> float:
    """Custody.time: a chain time only in UTC as toISOString writes it (milliseconds
    optional), and only for a date that exists."""
    if not isinstance(value, str) or _LINK_TIME.fullmatch(value) is None:
        return math.nan
    ms = date_parse(value)
    return ms if not math.isnan(ms) and iso_string(ms)[:19] == value[:19] else math.nan


def iso_string(ms: float) -> str:
    """Date.prototype.toISOString."""
    ms = int(ms)
    days, rest = divmod(ms, 86400000)
    z = days + 719468
    era = (z if z >= 0 else z - 146096) // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    y = yoe + era * 400
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    d = doy - (153 * mp + 2) // 5 + 1
    m = mp + (3 if mp < 10 else -9)
    y += m <= 2
    year = f"{y:04d}" if 0 <= y <= 9999 else ("+" if y > 0 else "-") + f"{abs(y):06d}"
    h, rest = divmod(rest, 3600000)
    mi, rest = divmod(rest, 60000)
    s, milli = divmod(rest, 1000)
    return f"{year}-{m:02d}-{d:02d}T{h:02d}:{mi:02d}:{s:02d}.{milli:03d}Z"


def now_ms() -> float:
    return float(int(time.time() * 1000))


# --- slip v1 (link 0) -----------------------------------------------------------------------

SLIP_PROTOCOL = "agentlibrary-slip/v1"
SLIP_FIELDS = ["slip_id", "item_id", "issuer_origin", "terms_version", "terms_hash", "issued_at", "due_at"]


def slip_payload(slip) -> bytes:
    """Slips.payload: the protocol line, then JSON.stringify of the seven fields in their fixed
    order (not canonical: nested values keep JavaScript's key order)."""
    ordered = {k: get(slip, k) for k in SLIP_FIELDS}
    return f"{SLIP_PROTOCOL}\n{stringify(ordered)}".encode("utf-8")


def _from_hex(text):
    if not isinstance(text, str) or len(text) % 2 or not re.fullmatch(r"[0-9a-f]+", text):
        return None
    return bytes.fromhex(text)


class _ImportError(Exception):
    def __init__(self, name):
        super().__init__(name)
        self.name = name


def _jwk_public(jwk) -> bytes:
    """importKey("jwk", ..., Ed25519, ["verify"]) as Node 22 does it."""
    if isinstance(jwk, str) or is_number(jwk) or isinstance(jwk, bool):
        raise _ImportError("TypeError")
    if not isinstance(jwk, dict):
        raise _ImportError("DataError")
    if not truthy(get(jwk, "kty")):
        raise _ImportError("DataError")
    if get(jwk, "kty") != "OKP":
        raise _ImportError("DataError")
    if get(jwk, "crv") != "Ed25519":
        raise _ImportError("DataError")
    if get(jwk, "d") is not UNDEF:
        raise _ImportError("SyntaxError")
    use = get(jwk, "use")
    if use is not UNDEF and use != "sig":
        raise _ImportError("DataError")
    ops = get(jwk, "key_ops")
    if ops is not UNDEF:
        if not isinstance(ops, list):
            raise _ImportError("TypeError")
        if "verify" not in [js_string(o) for o in ops]:
            raise _ImportError("DataError")
    alg = get(jwk, "alg")
    if alg is not UNDEF and alg not in ("EdDSA", "Ed25519"):
        raise _ImportError("DataError")
    x = get(jwk, "x")
    if not isinstance(x, str):
        raise _ImportError("DataError")
    raw = node_buffer_base64(x)
    if len(raw) != 32:
        raise _ImportError("DataError")
    return raw


def slip_verify(slip, meta, now=None, expected_origin=UNDEF) -> dict:
    """Slips.verify: {state, detail}, state one of verified, loan_ended, terms_changed,
    bad_signature, unsigned, unknown_issuer, key_unavailable."""
    now = now_ms() if now is None else now
    if not truthy(slip) or not isinstance(get(slip, "signature"), str) or get(slip, "signature") == "":
        return {"state": "unsigned", "detail": "The slip carries no signature."}
    for key in SLIP_FIELDS:
        v = get(slip, key)
        if v is UNDEF or v is None or v == "":
            return {"state": "bad_signature", "detail": f"The slip lacks {key}, so it cannot match what was signed."}
    if not truthy(expected_origin) or not strict_eq(get(slip, "issuer_origin"), expected_origin):
        return {"state": "unknown_issuer", "detail": f"The slip names {js_string(get(slip, 'issuer_origin'))}, which is not the shelf asked."}
    if not truthy(meta) or not strict_eq(get(meta, "issuer_origin"), expected_origin) or not truthy(get(meta, "public_key_jwk")):
        return {"state": "key_unavailable", "detail": "The shelf's published public key could not be read, so the slip is unverified."}
    signature = _from_hex(get(slip, "signature"))
    ok = False
    if signature is not None and len(signature) == 64:
        try:
            public = _jwk_public(get(meta, "public_key_jwk"))
        except _ImportError as error:
            return {"state": "key_unavailable", "detail": f"This browser could not check Ed25519 signatures ({error.name}), so the slip is unverified."}
        ok = ed25519_ok(public, signature, slip_payload(slip))
    if not ok:
        return {"state": "bad_signature", "detail": "The signature does not match the slip fields and the shelf's published key."}
    if not strict_eq(get(slip, "terms_hash"), get(meta, "terms_hash")):
        return {"state": "terms_changed", "detail": f"The shelf's published catalog or terms changed (now {js_string(get(meta, 'terms_version'))}) since this slip. Borrow again."}
    if not (date_parse(get(slip, "due_at")) > now):
        return {"state": "loan_ended", "detail": f"The loan ended at {js_string(get(slip, 'due_at'))}; it returned itself."}
    return {"state": "verified", "detail": f"Signature valid for key {js_string(get(meta, 'key_id'))}; terms {js_string(get(slip, 'terms_version'))} are current; due {js_string(get(slip, 'due_at'))}."}


# --- custody --------------------------------------------------------------------------------

CUSTODY_RULES = {
    "version": 1,
    "events": {
        "offered": {"by": "donor", "after": ["ticket"]},
        "accepted": {"by": "driver", "after": ["ticket", "offered", "released"]},
        "picked_up": {"by": "driver", "after": ["accepted"]},
        "checkpoint": {"by": "driver", "after": ["picked_up", "checkpoint", "rerouted", "short", "took_over"]},
        "rerouted": {"by": "driver", "after": ["accepted", "picked_up", "checkpoint", "rerouted", "short", "took_over"]},
        "received": {"by": "destination", "after": ["picked_up", "checkpoint", "rerouted", "short", "took_over"]},
        "refused": {"by": "destination", "after": ["picked_up", "checkpoint", "rerouted", "short", "took_over"]},
        "withdrawn": {"by": "donor", "after": ["ticket", "offered", "accepted", "released"]},
        "lost": {"by": "driver", "after": ["picked_up", "checkpoint", "rerouted", "short", "took_over"]},
        "short": {"by": "driver", "after": ["picked_up", "checkpoint", "rerouted", "short", "took_over"]},
        "released": {"by": "driver", "after": ["accepted"]},
        "handed_on": {"by": "driver", "after": ["picked_up", "checkpoint", "rerouted", "short", "took_over", "handed_on"]},
        "took_over": {"by": "driver", "after": ["handed_on"]},
        "problem": {"by": "destination", "after": ["received"]},
    },
    "final": ["received", "refused", "withdrawn", "lost"],
    "after_final": ["problem"],
    "problem_hours": 24,
    "problem_reasons": ["wrong_contents", "spoiled", "fewer_portions", "packaging_damaged", "other"],
    "bag_letters": "ABCDEFGHJKLMNPQRSTUVWXYZ23456789",
    "bag_length": 4,
    "max_links": 40,
    "max_parts": 20,
    "max_credits": 10000,
    "share_scale": 1000,
    "ended": ["received", "refused", "withdrawn", "lost", "problem"],
    "max_skew_ms": 5 * 60000,
    "chilled_max_c": 5,
    "hot_min_c": 57,
}


def is_bag_code(value) -> bool:
    r = CUSTODY_RULES
    return isinstance(value, str) and len(utf16_units(value)) == r["bag_length"] and all(c in r["bag_letters"] for c in value)


def _event_rule(rules: dict, event):
    """The rule for an event name: a string naming an own entry only (see the report)."""
    if isinstance(event, str) and event in rules:
        return rules[event]
    return None


def custody_verify(chain, donor_key=UNDEF, now=None) -> dict:
    """Custody.verify. The ticket itself (link 0) is checked separately (slip_verify)."""
    rules = CUSTODY_RULES

    def fail(code, index, reason):
        return {"ok": False, "code": code, "at_link": index, "reason": reason}

    if not isinstance(chain, list) or len(chain) < 1 or not isinstance(get(chain[0], "slip_id"), str):
        return fail("bad_chain", 0, "A custody chain starts with the donor's signed ticket.")
    if len(chain) > rules["max_links"]:
        return fail("too_long", rules["max_links"], f"A chain holds at most {rules['max_links']} links.")
    now = now_ms() if now is None else now
    donor_key = UNDEF if donor_key is None else donor_key
    previous = "ticket"
    last_at = -math.inf
    driver_key = None
    drivers = set()
    handed_to = None
    offered_to = None
    offer_key = None
    offer = None
    destination = None
    receiver_key = None
    receiver_named_by = None
    readings = []
    portions_left = None
    ended = None
    problem = None
    hashes = {}

    def hash_of(i):
        if i not in hashes:
            hashes[i] = link_hash(chain[i])
        return hashes[i]

    for i in range(1, len(chain)):
        link = chain[i]
        event = get(link, "event")
        rule = _event_rule(rules["events"], event)
        if rule is None or not strict_eq(get(link, "v"), rules["version"]):
            return fail("bad_link", i, f"Link {i} is not a custody link this site knows.")
        if not strict_eq(get(link, "prev"), hash_of(i - 1)):
            return fail("broken_chain", i, f"Link {i} doesn't follow link {i - 1}: something was changed, removed or reordered.")
        if not signature_ok(link):
            return fail("bad_signature", i, f"Link {i}'s signature doesn't match its contents.")
        if (previous in rules["final"] and event not in rules["after_final"]) or previous not in rule["after"]:
            return fail("bad_order", i, f'"{event}" can\'t come after "{previous}".')
        if event == "problem" and problem is not None:
            return fail("bad_order", i, "A run takes one problem report.")
        at = link_time(get(link, "at"))
        if not (at >= last_at - rules["max_skew_ms"]) or at > now + rules["max_skew_ms"]:
            return fail("bad_time", i, f"Link {i}'s time {js_string(get(link, 'at'))} runs backwards or into the future.")
        key = get(link, "key")
        data = get(link, "data")
        if event == "offered":
            if not isinstance(get(data, "to"), str):
                return fail("bad_link", i, "An offer names the receiver's site.")
            if truthy(donor_key) and not strict_eq(key, donor_key):
                return fail("not_our_offer", i, "This offer wasn't signed by this donor's own device.")
            if get(data, "to_key") is not UNDEF and not is_key(get(data, "to_key")):
                return fail("bad_link", i, "An offer's receiver key is a device key.")
            if get(data, "bag") is not UNDEF and not is_bag_code(get(data, "bag")):
                return fail("bad_link", i, f"A bag code is {rules['bag_length']} of {rules['bag_letters']}.")
            part = get(data, "part")
            if part is not UNDEF and not (is_integer(part) and 1 <= part <= rules["max_parts"]):
                return fail("bad_link", i, f"A lot split between sites is offered in parts 1 to {rules['max_parts']}.")
            portions = get(data, "portions")
            if portions is not UNDEF and not (is_integer(portions) and portions >= 1):
                return fail("bad_link", i, "An offer counts its portions: a whole number, at least 1.")
            value = get(data, "value")
            if value is not UNDEF and not (isinstance(value, dict) and list(value.keys()) == ["credits"] and is_integer(value["credits"]) and 0 <= value["credits"] <= rules["max_credits"]):
                return fail("bad_link", i, f"A lot's value is {{credits}}: a whole number from 0 to {rules['max_credits']}, in the co-op's own unit.")
            offered_to = data["to"]
            offer_key = key
            receiver_key = nullish(get(data, "to_key"), None)
            receiver_named_by = "donor" if truthy(receiver_key) else None
            offer = data
        if event == "withdrawn":
            reason = get(data, "reason")
            if not isinstance(reason, str) or not reason:
                return fail("bad_link", i, "A withdrawal says why the lot is gone.")
            if (truthy(offer_key) and not strict_eq(key, offer_key)) or (truthy(donor_key) and not strict_eq(key, donor_key)) or strict_eq(key, driver_key):
                return fail("wrong_signer", i, "Only the donor's device that offered the lot can withdraw it.")
        if rule["by"] == "driver":
            if event == "accepted":
                if strict_eq(key, offer_key):
                    return fail("wrong_signer", i, "The donor's device can't also accept the run as driver.")
                driver_key = key
                drivers.add(key)
                to = get(data, "to")
                destination = to if isinstance(to, str) else offered_to
                if not truthy(destination) or (truthy(offered_to) and not strict_eq(destination, offered_to)):
                    return fail("bad_link", i, f"This lot was offered to {offered_to}; a driver takes it there, or signs a reroute." if truthy(offered_to) else "Accepting a run names the receiver's site.")
            elif event == "took_over":
                if not strict_eq(key, handed_to):
                    return fail("wrong_signer", i, "Only the phone the driver handed the lot on to can take it over.")
                driver_key = key
                drivers.add(key)
            elif not strict_eq(key, driver_key):
                return fail("wrong_signer", i, f"Link {i} was signed by a different device from the one that holds the run.")
            if event == "released":
                reason = get(data, "reason")
                if not isinstance(reason, str) or not reason:
                    return fail("bad_link", i, "Giving a run back says why.")
            if event == "handed_on":
                to_key = get(data, "to_key")
                reason = get(data, "reason")
                if not is_key(to_key) or strict_eq(to_key, driver_key) or strict_eq(to_key, offer_key) or strict_eq(to_key, receiver_key) or (truthy(donor_key) and strict_eq(to_key, donor_key)) or not isinstance(reason, str) or not reason:
                    return fail("bad_link", i, "Handing a lot on names the other phone's device key (not this one's, the donor's or the receiver's) and says why.")
                share = get(data, "share")
                if share is not UNDEF and not (is_integer(share) and 0 <= share <= rules["share_scale"]):
                    return fail("bad_link", i, f"A handoff's share is the per-mille (0 to {rules['share_scale']}) of the lot's credit the phone handing on keeps.")
                handed_to = to_key
            if event == "rerouted":
                to = get(data, "to")
                if not isinstance(to, str) or strict_eq(to, destination):
                    return fail("bad_link", i, "A reroute names a new receiver's site.")
                if get(data, "to_key") is not UNDEF and not is_key(get(data, "to_key")):
                    return fail("bad_link", i, "A reroute's receiver key is a device key.")
                destination = to
                receiver_key = nullish(get(data, "to_key"), None)
                receiver_named_by = "driver" if truthy(receiver_key) else None
            if event == "lost":
                reason = get(data, "reason")
                if not isinstance(reason, str) or not reason:
                    return fail("bad_link", i, "A loss says what happened.")
            if event == "short":
                left = get(data, "portions_left")
                if not is_integer(left) or left < 1 or (portions_left is not None and left >= portions_left) or not isinstance(get(data, "reason"), str) or not get(data, "reason"):
                    return fail("bad_link", i, "A short delivery says how many portions are left (fewer than before, at least 1) and why.")
                portions_left = left
            if event == "checkpoint" and get(data, "temp_c") is not UNDEF:
                readings.append({"at": get(link, "at"), "temp_c": data["temp_c"], "source": "sensor" if get(data, "source") == "sensor" else "manual"})
        if rule["by"] == "destination":
            if (isinstance(key, str) and key in drivers) or strict_eq(key, offer_key):
                return fail("wrong_signer", i, "The receiver signs with its own device, not a driver's or the donor's.")
            if truthy(receiver_key) and not strict_eq(key, receiver_key):
                return fail("wrong_signer", i, "Only the receiver's device named in the offer can sign how the run ended.")
            if not strict_eq(get(data, "site"), destination):
                return fail("wrong_destination", i, f"This run is going to {js_string(destination)}, not {js_string(get(data, 'site'))}.")
            if event == "received":
                if truthy(get(offer, "bag")) and not strict_eq(get(data, "bag"), offer["bag"]):
                    return fail("wrong_bag", i, "Received names a different bag code from the kitchen's: it isn't this lot.")
                sent = portions_left if portions_left is not None else (get(offer, "portions") if is_integer(get(offer, "portions")) else None)
                counted = get(data, "portions")
                if counted is not UNDEF and (not is_integer(counted) or counted < 1 or (sent is not None and counted > sent)):
                    return fail("bad_link", i, f"Received counts at least 1 portion{f', and no more than the {num_text(sent)} sent' if sent is not None else ''}.")
            if event == "problem":
                received_link = chain[i - 1]
                if not strict_eq(key, get(received_link, "key")):
                    return fail("wrong_signer", i, "Only the device that signed received can report a problem.")
                if at > link_time(get(received_link, "at")) + rules["problem_hours"] * 3600000:
                    return fail("too_late", i, f"A problem is reported within {rules['problem_hours']} hours of received.")
                if get(data, "reason") not in rules["problem_reasons"]:
                    return fail("bad_link", i, f"A problem is one of: {', '.join(rules['problem_reasons'])}.")
                problem = {"reason": data["reason"], "at": get(link, "at")}
                last_at = max(last_at, at)
                continue
        if event in rules["final"]:
            ended = data
        previous = event
        last_at = max(last_at, at)
    kind = get(offer, "kind")
    portions = get(offer, "portions")
    return {
        "ok": True,
        "state": previous,
        "destination": destination,
        "driver_key": driver_key,
        "offered_to": offered_to,
        "kind": kind if isinstance(kind, list) else None,
        "portions": portions if is_integer(portions) else None,
        "last_at": get(chain[-1], "at") if len(chain) > 1 else None,
        # Past the ticket's due_at, a run that hasn't ended has lapsed.
        "lapsed": previous not in rules["ended"] and link_time(get(chain[0], "due_at")) < now,
        "readings": readings,
        "portions_left": portions_left,
        "receiver_key": receiver_key,
        "receiver_named_by": receiver_named_by,
        "ended": ended,
        "bag": nullish(get(offer, "bag"), None),
        "received_portions": ended["portions"] if previous == "received" and is_integer(get(ended, "portions")) else None,
        "problem": problem,
    }


def double_offer(a, b, now=None):
    """Custody.doubleOffer: proof that one donor key offered one lot and part twice, else None."""

    def offer(chain):
        if not isinstance(chain, list) or len(chain) < 2 or get(chain[1], "event") != "offered":
            return None
        prefix = custody_verify(chain[:2], now=now)
        whole = custody_verify(chain, now=now)
        if not prefix["ok"] or (whole["ok"] and whole["state"] == "withdrawn"):
            return None
        return {"lot_key": lot_key(chain[0]), "part": nullish(get(chain[1]["data"], "part"), 1), "key": chain[1]["key"], "hash": link_hash(chain[1])}

    x, y = offer(a), offer(b)
    if not x or not y or x["key"] != y["key"] or x["lot_key"] != y["lot_key"] or x["part"] != y["part"] or x["hash"] == y["hash"]:
        return None
    return {"lot_key": x["lot_key"], "part": x["part"], "key": x["key"], "offers": sorted([x["hash"], y["hash"]])}


def offer_of(chain, now=None):
    """Custody.offerOf: [ticket, offered] to pass to a peer, else None (not an offer, or withdrawn)."""
    if not isinstance(chain, list) or len(chain) < 2 or get(chain[1], "event") != "offered":
        return None
    if any(isinstance(link, dict) and link.get("event") == "withdrawn" for link in chain):
        return None
    prefix = chain[:2]
    return prefix if custody_verify(prefix, now=now)["ok"] else None


def lot_key(ticket) -> str:
    """Custody.lotKey: "item_id@YYYY-MM-DD"."""
    return f"{js_string(get(ticket, 'item_id'))}@{utf16_slice(js_string(get(ticket, 'due_at')), 0, 10)}"


def credit_split(chain, verified):
    """Credit.split (sites/city/credit.js): who earned what on one received lot, else None. Whole milli-credits."""
    if not truthy(get(verified, "ok")) or get(verified, "state") != "received":
        return None
    offered = next((link for link in chain if get(link, "event") == "offered"), None)
    credits = get(get(get(offered, "data"), "value"), "credits")
    if not is_integer(credits):
        return None
    milli = int(credits) * 1000
    offered_portions = verified["portions"]
    counted = verified["received_portions"] if verified["received_portions"] is not None else verified["portions_left"]
    if is_integer(offered_portions) and offered_portions >= 1 and is_integer(counted):
        milli = milli * int(min(counted, offered_portions)) // int(offered_portions)
    holder = None
    pending = None
    steps = []
    for link in chain:
        event = get(link, "event")
        if event == "picked_up":
            holder = link["key"]
        if event == "handed_on":
            pending = link
        if event == "took_over":
            steps.append({"from": holder, "share": get(pending["data"], "share")})
            holder = link["key"]
            pending = None
    parts = {}
    for step in steps:
        parts.setdefault(step["from"], 0)
    parts.setdefault(holder, 0)
    if any(step["share"] is UNDEF for step in steps):
        each = milli // len(parts)
        for key in parts:
            parts[key] += each
        parts[holder] += milli - each * len(parts)
    else:
        left = milli
        for step in steps:
            kept = left * int(step["share"]) // CUSTODY_RULES["share_scale"]
            parts[step["from"]] += kept
            left -= kept
        parts[holder] += left
    part = nullish(get(offered["data"], "part"), 1)
    return {"lot": f"{lot_key(chain[0])}#{num_text(part)}", "credits_milli": milli, "to": [{"key": key, "milli": n} for key, n in parts.items()]}


def door_check(chain, donor_key, challenge, collected=frozenset(), withdrawn=frozenset(), vouched=False, now=None) -> dict:
    """Custody.doorCheck. collected and withdrawn are sets of lot keys."""
    result = custody_verify(chain, donor_key=donor_key, now=now)
    if not result["ok"]:
        return result
    ticket = chain[0]
    if result["state"] == "withdrawn" or lot_key(ticket) in withdrawn:
        return {"ok": False, "code": "withdrawn", "reason": f"{js_string(get(ticket, 'item_id'))} is gone: this donor withdrew it. Nothing to collect here."}
    if not truthy(result["offered_to"]) and not truthy(vouched):
        return {"ok": False, "code": "not_offered", "reason": "This door hands over only lots this donor offered from its own page."}
    last = chain[-1]
    if result["state"] != "picked_up" or not strict_eq(get(get(last, "data"), "challenge"), challenge):
        return {"ok": False, "code": "wrong_challenge", "reason": "The driver's phone must sign the code this door is showing now."}
    if lot_key(ticket) in collected:
        return {"ok": False, "code": "already_collected", "reason": f"{js_string(get(ticket, 'item_id'))} has already been collected."}
    return {"ok": True, "item_id": get(ticket, "item_id"), "lot_key": lot_key(ticket), "destination": result["destination"], "driver_key": result["driver_key"]}


_JS_SPACE = "\t\n\v\f\r                  　﻿"


def js_number(value) -> float:
    """Number(value)."""
    if value is UNDEF:
        return math.nan
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if is_number(value):
        return float(value)
    if isinstance(value, list):
        return js_number(js_string(value))
    if isinstance(value, dict):
        return math.nan
    text = value.strip(_JS_SPACE)
    if text == "":
        return 0.0
    if re.fullmatch(r"[+-]?Infinity", text):
        return -math.inf if text[0] == "-" else math.inf
    for prefix, base in (("0x", 16), ("0o", 8), ("0b", 2)):
        if text[:2].lower() == prefix:
            digits = text[2:]
            ok = {16: r"[0-9a-fA-F]+", 8: r"[0-7]+", 2: r"[01]+"}[base]
            return float(int(digits, base)) if re.fullmatch(ok, digits) else math.nan
    if re.fullmatch(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?", text):
        return float(text)
    return math.nan


def temperature_ok(tags, readings) -> dict:
    """Custody.temperatureOk."""
    r = CUSTODY_RULES
    tag_list = tags if isinstance(tags, list) else []
    for reading in readings:
        raw = reading["temp_c"]
        # Only a finite number is a reading: null, "", [], false and "4" fail the rule.
        t = float(raw) if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(raw) else math.nan
        if "cold" in tag_list and not (t <= r["chilled_max_c"]):
            return {"ok": False, "code": "temperature_breach", "reason": f"A chilled lot read {js_string(reading['temp_c'])} °C at {js_string(reading['at'])}, above this demo's {r['chilled_max_c']} °C rule."}
        if "hot" in tag_list and not (t >= r["hot_min_c"]):
            return {"ok": False, "code": "temperature_breach", "reason": f"A hot lot read {js_string(reading['temp_c'])} °C at {js_string(reading['at'])}, below this demo's {r['hot_min_c']} °C rule."}
    return {"ok": True}


# --- exchange -------------------------------------------------------------------------------

_STARS = {"stars": {"int": [1, 5], "need": True}}
_RATED = {"by": "either", "after": "closed", "data": _STARS}
_MINUTES = {"minutes": {"int": [15, 720]}}
_BACKED_OUT = {"reason": {"one": ["cant_make_it", "not_safe", "other"]}}
_SLOT = {"slot": {"int": [1, 30]}}

PROFILES = {
    "help": {
        "accept_by": "poster",
        "lapse_minutes": 24 * 60,
        "post": {"task": {"one": ["groceries", "errand", "yard", "moving", "tech", "company", "other"]}, "text_hash": {"hash": True}},
        "events": {
            "accepted": {"by": "poster", "after": ["post"], "data": {"taker_key": {"key": True, "need": True}}},
            "done": {"by": "taker", "after": ["accepted"], "data": _MINUTES},
            "confirmed": {"by": "poster", "after": ["done"], "data": {}},
            "withdrawn": {"by": "poster", "after": ["post", "accepted"], "data": {"reason": {"one": ["not_needed", "found_help", "no_show", "other"]}}},
            "backed_out": {"by": "taker", "after": ["accepted"], "data": {"reason": {"one": ["cant_make_it", "not_safe", "other"]}}},
            "rated": _RATED,
        },
        "closed": ["confirmed", "withdrawn", "backed_out"],
    },
    "lend": {
        "accept_by": "poster",
        "lapse_minutes": 24 * 60,
        "post": {"item": {"one": ["tool", "kitchen", "outdoor", "kids", "books", "other"]}, "days": {"int": [1, 30]}, "text_hash": {"hash": True}, "item_id": {"hash": True}},
        "events": {
            "accepted": {"by": "poster", "after": ["post"], "data": {"taker_key": {"key": True, "need": True}, "spot": {"id": True}}},
            "handed_over": {"by": "taker", "after": ["accepted"], "data": {}},
            "returned": {"by": "poster", "after": ["handed_over"], "data": {"condition": {"one": ["as_lent", "worn", "damaged", "not_returned"]}}},
            "withdrawn": {"by": "poster", "after": ["post", "accepted"], "data": {"reason": {"one": ["not_needed", "lent_elsewhere", "no_show", "other"]}}},
            "backed_out": {"by": "taker", "after": ["accepted"], "data": {"reason": {"one": ["cant_make_it", "not_safe", "other"]}}},
            "rated": _RATED,
        },
        "closed": ["returned", "withdrawn", "backed_out"],
    },
    "ride": {
        "accept_by": "poster",
        "lapse_minutes": 60,
        "post": {"purpose": {"one": ["medical", "groceries", "work", "school", "errand", "other"]}, "seats": {"int": [1, 6]}, "cost_share": {"bool": True}, "text_hash": {"hash": True}},
        "events": {
            "accepted": {"by": "poster", "after": ["post"], "data": {"taker_key": {"key": True, "need": True}, "spot": {"id": True}}},
            "met": {"by": "taker", "after": ["accepted"], "data": {}},
            "completed": {"by": "poster", "after": ["met"], "data": {}},
            "confirmed": {"by": "taker", "after": ["completed"], "data": {}},
            "withdrawn": {"by": "poster", "after": ["post", "accepted"], "data": {"reason": {"one": ["not_needed", "found_ride", "no_show", "other"]}}},
            "backed_out": {"by": "taker", "after": ["accepted", "met"], "data": {"reason": {"one": ["cant_make_it", "not_safe", "other"]}}},
            "rated": _RATED,
        },
        "closed": ["confirmed", "withdrawn", "backed_out"],
    },
    "pet_care": {
        "accept_by": "poster",
        "lapse_minutes": 12 * 60,
        "post": {"care": {"one": ["walk", "feed", "visit", "overnight", "other"]}, "pets": {"int": [1, 6]}, "days": {"int": [1, 14]}, "text_hash": {"hash": True}},
        "events": {
            "accepted": {"by": "poster", "after": ["post"], "data": {"taker_key": {"key": True, "need": True}, "spot": {"id": True}}},
            "done": {"by": "taker", "after": ["accepted"], "data": _MINUTES},
            "confirmed": {"by": "poster", "after": ["done"], "data": {}},
            "withdrawn": {"by": "poster", "after": ["post", "accepted"], "data": {"reason": {"one": ["not_needed", "found_help", "no_show", "other"]}}},
            "backed_out": {"by": "taker", "after": ["accepted"], "data": _BACKED_OUT},
            "rated": _RATED,
        },
        "closed": ["confirmed", "withdrawn", "backed_out"],
    },
    "shifts": {
        "strands": "slots",
        "lapse_minutes": 12 * 60,
        "post": {"task": {"one": ["meal", "groceries", "ride", "visit", "pet_care", "chore", "food_run"]}, "slots": {"int": [1, 30]}, "text_hash": {"hash": True}},
        "events": {
            "took": {"by": "taker", "after": ["post", "released"], "data": dict(_SLOT)},
            "released": {"by": "taker", "after": ["took"], "data": {**_SLOT, **_BACKED_OUT}},
            "done": {"by": "taker", "after": ["took"], "data": {**_SLOT, **_MINUTES}},
            "confirmed": {"by": "poster", "after": ["done"], "data": dict(_SLOT)},
            "rated": {**_RATED, "data": {**_SLOT, **_STARS}},
            "withdrawn": {"by": "poster", "after": ["post"], "whole": True, "data": {"reason": {"one": ["not_needed", "found_help", "other"]}}},
        },
        "closed": ["confirmed", "withdrawn"],
    },
    "ring": {
        "strands": "legs",
        "lapse_minutes": 48 * 60,
        "post": {"legs": {"legs": 8, "need": True}, "text_hash": {"hash": True}},
        "events": {
            "joined": {"by": "member", "after": ["post"], "whole": True, "data": {}},
            "handed_over": {"by": "receiver", "after": ["set"], "data": {"leg": {"int": [0, 7]}}},
            "withdrawn": {"by": "member", "after": ["post"], "whole": True, "data": _BACKED_OUT},
        },
        "closed": ["handed_over", "withdrawn"],
    },
    "sale": {
        "accept_by": "taker",
        "lapse_minutes": 24 * 60,
        "post": {"item": {"one": ["furniture", "clothes", "kids", "kitchen", "tools", "food", "other"]}, "free": {"bool": True}, "text_hash": {"hash": True}},
        "events": {
            "taken": {"by": "taker", "after": ["post"], "data": {}},
            "met": {"by": "poster", "after": ["taken"], "data": {"spot": {"id": True}}},
            "completed": {"by": "poster", "after": ["met"], "data": {}},
            "confirmed": {"by": "taker", "after": ["completed"], "data": {}},
            "withdrawn": {"by": "poster", "after": ["post", "taken"], "data": {"reason": {"one": ["sold_elsewhere", "not_available", "no_show", "other"]}}},
            "backed_out": {"by": "taker", "after": ["taken"], "data": _BACKED_OUT},
            "rated": _RATED,
        },
        "closed": ["confirmed", "withdrawn", "backed_out"],
    },
}
ITEMS = ["tool", "kitchen", "outdoor", "kids", "books", "clothes", "furniture", "food", "other"]
EXCHANGE_RULES = {"version": 1, "max_links": 80, "max_skew_ms": 5 * 60000, "max_open_days": 30, "settle_days": 14}
_HASH64 = re.compile(r"[0-9a-f]{64}")
_ID = re.compile(r"[a-z0-9-]{1,40}")


def legs_ok(legs, most) -> bool:
    """Exchange.legsOk."""
    if not isinstance(legs, list) or len(legs) < 2 or len(legs) > most:
        return False
    seen = set()
    for leg in legs:
        if not isinstance(leg, dict) or ",".join(sorted(leg.keys(), key=utf16_key)) != "from,item,to":
            return False
        if not is_key(leg["from"]) or not is_key(leg["to"]) or leg["from"] == leg["to"] or not includes(ITEMS, leg["item"]):
            return False
        pair = f"{leg['from']}>{leg['to']}"
        if pair in seen:
            return False
        seen.add(pair)
    return True


def misfit(fields, rules):
    """Exchange.misfit: None when every field is listed and of its type, else the first that isn't."""
    if not isinstance(fields, dict):
        return "(not an object)"
    for name in own_keys(fields):
        value = fields[name]
        rule = rules[name] if name in rules else None
        fits = rule is not None and (
            ("one" in rule and includes(rule["one"], value))
            or ("int" in rule and is_integer(value) and rule["int"][0] <= value <= rule["int"][1])
            or ("bool" in rule and isinstance(value, bool))
            or ("hash" in rule and isinstance(value, str) and _HASH64.fullmatch(value) is not None)
            or ("key" in rule and is_key(value))
            or ("id" in rule and isinstance(value, str) and _ID.fullmatch(value) is not None)
            or ("legs" in rule and legs_ok(value, rule["legs"]))
        )
        if not fits:
            return name
    return next((name for name, rule in rules.items() if rule.get("need") and name not in fields), None)


def exchange_verify(chain, now=None) -> dict:
    """Exchange.verify. Results as the reference gives them, with "at" (not "at_link")."""
    rules = EXCHANGE_RULES

    def fail(code, at, reason):
        return {"ok": False, "code": code, "at": at, "reason": reason}

    now = now_ms() if now is None else now
    if not isinstance(chain, list) or not chain or len(chain) > rules["max_links"]:
        return fail("bad_chain", 0, f"An exchange is a post and at most {rules['max_links'] - 1} steps.")
    post = chain[0]
    profile_name = get(post, "profile")
    profile = PROFILES.get(profile_name) if isinstance(profile_name, str) else None
    if profile is None or not strict_eq(get(post, "v"), rules["version"]) or not is_key(get(post, "key")) or "prev" in post:
        return fail("bad_post", 0, "The first record isn't a post of a known kind.")
    fields = get(post, "fields")
    bad = misfit(fields, profile["post"])
    if bad is not None:
        return fail("bad_field", 0, f'The post\'s "{bad}" isn\'t one the {profile_name} list allows.')
    post_at = link_time(get(post, "at"))
    open_for = link_time(get(post, "until")) - post_at
    if not (open_for > 0 and open_for <= rules["max_open_days"] * 86400000) or post_at > now + rules["max_skew_ms"]:
        return fail("bad_time", 0, f"A post is open for more than nothing and at most {rules['max_open_days']} days.")
    if not signature_ok(post):
        return fail("bad_signature", 0, "The post's signature doesn't match its key.")
    poster_key = post["key"]

    def strand(taker=None):
        return {"state": "post", "taker": taker, "at": None, "ratings": {}, "minutes": 0}

    strands = {"main": strand()}
    by_legs = profile.get("strands") == "legs"
    legs = get(fields, "legs") if by_legs else []
    if by_legs and legs is UNDEF:
        # The reference throws a TypeError here (undefined.flatMap): see the report.
        return fail("bad_field", 0, "A ring post lists its hand-offs.")
    members = []
    for leg in legs:
        for k in (leg["from"], leg["to"]):
            if k not in members:
                members.append(k)
    joined = []
    if profile.get("strands") == "slots":
        slots = get(fields, "slots")
        if not is_integer(slots):
            return fail("bad_field", 0, "A shifts post says how many slots it has.")
        for n in range(1, int(slots) + 1):
            strands[f"slot:{n}"] = strand()
    for n, leg in enumerate(legs):
        strands[f"leg:{n}"] = strand(leg["to"])
    minutes = []
    last_at = post_at
    hashes = {}
    for i in range(1, len(chain)):
        link = chain[i]
        event = get(link, "event")
        rule = _event_rule(profile["events"], event)
        if rule is None or not strict_eq(get(link, "v"), rules["version"]):
            return fail("bad_step", i, f"Step {i} isn't a step of a {profile_name} exchange.")
        if i - 1 not in hashes:
            hashes[i - 1] = link_hash(chain[i - 1])
        if not strict_eq(get(link, "prev"), hashes[i - 1]):
            return fail("broken_chain", i, f"Step {i} doesn't follow the one before it.")
        if not signature_ok(link):
            return fail("bad_signature", i, f"Step {i}'s signature doesn't match its key.")
        at = link_time(get(link, "at"))
        if not (at >= last_at - rules["max_skew_ms"]) or at > now + rules["max_skew_ms"]:
            return fail("bad_time", i, f"Step {i}'s time is out of order.")
        data = get(link, "data")
        bad = misfit(data, rule["data"])
        if bad is not None:
            return fail("bad_field", i, f'Step {i}\'s "{bad}" isn\'t one the {profile_name} list allows.')
        key = get(link, "key")
        if rule.get("whole"):
            name = "main"
        elif "slot" in data:
            name = f"slot:{js_string(data['slot'])}"
        elif "leg" in data:
            name = f"leg:{js_string(data['leg'])}"
        else:
            name = None if profile.get("strands") else "main"
        current = strands.get(name) if name is not None else None
        if current is None:
            return fail("bad_field", i, f"Step {i} names a slot or hand-off this post doesn't have.")
        if strands["main"]["state"] == "withdrawn" and event != "rated":
            return fail("out_of_order", i, "This post was withdrawn: nothing more can happen on it.")
        state = current["state"]
        if by_legs and name != "main" and len(joined) == len(members):
            state = "set" if state == "post" else state
        closed = state in profile["closed"]
        retake = event == "took" and state == "took" and at - current["at"] > profile["lapse_minutes"] * 60000
        if (not closed) if rule["after"] == "closed" else (not retake and (closed or state not in rule["after"])):
            return fail("out_of_order", i, f'"{event}" can\'t come after "{state}".')
        if event == "withdrawn" and by_legs and len(joined) == len(members):
            return fail("out_of_order", i, "Everyone has joined: the ring is set.")
        if event == "accepted":
            if strict_eq(get(data, "taker_key"), poster_key):
                return fail("self_accept", i, "The poster can't accept their own post.")
            current["taker"] = get(data, "taker_key")
        if event in ("taken", "took"):
            if strict_eq(key, poster_key):
                return fail("self_accept", i, "The poster can't take their own post.")
            current["taker"] = key
        by = rule["by"]
        signers = {"poster": [poster_key], "taker": [current["taker"]], "either": [poster_key, current["taker"]], "member": members, "receiver": [current["taker"]]}[by]
        if not includes(signers, key) or (by == "either" and not truthy(current["taker"])):
            who = "poster or the taker" if by == "either" else by
            return fail("wrong_signer", i, f'"{event}" must be signed by the {who}.')
        if event == "joined":
            if includes(joined, key):
                return fail("joined_twice", i, "Each member joins a ring once.")
            if post_at + profile["lapse_minutes"] * 60000 < at:
                return fail("lapsed", i, "This ring lapsed before everyone joined.")
            joined.append(key)
            last_at = max(last_at, at)
            continue
        if event == "rated":
            if get(current["ratings"], key) is not UNDEF:
                return fail("rated_twice", i, "Each side rates an exchange once.")
            # A rating without stars is kept as undefined, as the reference does: it isn't
            # printed, and the same side may rate again (see the report).
            current["ratings"][key] = get(data, "stars")
        else:
            if event == "done":
                current["minutes"] = nullish(get(data, "minutes"), 0)
            if event == "confirmed" and truthy(current["minutes"]):
                minutes.append({"from": current["taker"], "to": poster_key, "minutes": current["minutes"]})
            if event == "released":
                current["taker"] = None
            current["state"] = event
            current["at"] = at
        last_at = max(last_at, at)
    main = strands["main"]
    shown = {k: {"state": s["state"], "taker": s["taker"], "ratings": s["ratings"]} for k, s in strands.items()}
    lapse_ms = profile["lapse_minutes"] * 60000
    lapsed_ring = by_legs and len(joined) < len(members) and post_at + lapse_ms < now
    state = "lapsed" if lapsed_ring else main["state"]
    others = [s for k, s in strands.items() if k != "main"]
    all_closed = len(others) > 0 and all(s["state"] in profile["closed"] for s in others)
    ring_set = by_legs and len(joined) == len(members)

    def stalled(s):
        # A step the other side never answered: the record stops waiting; nothing is credited.
        return s["state"] in ("done", "met", "completed") and now - s["at"] > rules["settle_days"] * 86400000

    return {
        "ok": True,
        "id": link_hash(post),
        "profile": profile_name,
        "state": ("done" if all_closed else "set") if ring_set else state,
        "poster_key": poster_key,
        "taker_key": main["taker"],
        "ratings": main["ratings"],
        "strands": shown,
        "minutes": minutes,
        "members": list(members),
        "joined": list(joined),
        "last_at": iso_string(last_at),
        "closed": lapsed_ring or main["state"] in profile["closed"] or all_closed or stalled(main),
        "lapsed": lapsed_ring or any(stalled(s) for s in strands.values()),
        "open": state == "post" and link_time(get(post, "until")) > now and not all_closed,
    }


def timebank(verified) -> dict:
    """Exchange.timebank: minutes given and received per key, from results that verify."""
    best = {}
    for result in verified:
        if not (isinstance(result, dict) and result.get("ok") is True):
            continue
        # Copies of one exchange count once: the one with the most confirmed.
        held = best.get(result["id"])
        if held is None or len(result["minutes"]) > len(held["minutes"]):
            best[result["id"]] = result
    out = {}
    for result in best.values():
        for entry in result["minutes"]:
            giver, taker, minutes = entry["from"], entry["to"], entry["minutes"]
            out[giver] = {"given": out.get(giver, {}).get("given", 0) + minutes, "received": out.get(giver, {}).get("received", 0)}
            out[taker] = {"given": out.get(taker, {}).get("given", 0), "received": out.get(taker, {}).get("received", 0) + minutes}
    return out


def lapsed_at(chain, now=None):
    """Exchange.lapsedAt: the index before an acceptance that has sat past the lapse time, else -1."""
    now = now_ms() if now is None else now
    first = chain[0] if isinstance(chain, list) and chain else UNDEF
    name = get(first, "profile")
    profile = PROFILES.get(name) if isinstance(name, str) else None
    last = chain[-1] if isinstance(chain, list) and chain else UNDEF
    if profile is None or get(last, "event") not in ("accepted", "taken"):
        return -1
    return len(chain) - 2 if now - link_time(get(last, "at")) > profile["lapse_minutes"] * 60000 else -1


def care_log(record, chains, now=None) -> dict:
    """Exchange.careLog: an item's loans, by month, from lend chains that verify."""
    lend = PROFILES["lend"]
    if (
        not truthy(record)
        or not strict_eq(get(record, "v"), EXCHANGE_RULES["version"])
        or not includes(lend["post"]["item"]["one"], get(record, "item"))
        or not is_key(get(record, "key"))
        or not signature_ok(record)
    ):
        return {"ok": False, "code": "bad_item", "reason": "That isn't an item record signed by its owner."}
    record_id = link_hash(record)
    returned = {c: 0 for c in lend["events"]["returned"]["data"]["condition"]["one"]}
    months, seen = {}, set()
    loans = out = 0
    last = None
    for chain in chains:
        loan_id = link_hash(chain[0] if isinstance(chain, list) and chain else UNDEF)
        if loan_id in seen:
            continue
        seen.add(loan_id)
        verified = exchange_verify(chain, now)
        if not verified["ok"] or verified["profile"] != "lend" or get(get(chain[0], "fields"), "item_id") != record_id or verified["poster_key"] != get(record, "key"):
            continue
        handed = next((link for link in chain if get(link, "event") == "handed_over"), None)
        if handed is None:
            continue
        loans += 1
        month = utf16_slice(js_string(get(handed, "at")), 0, 7)
        months[month] = months.get(month, 0) + 1
        last = month if last is None or utf16_key(month) > utf16_key(last) else last
        back = next((link for link in chain if get(link, "event") == "returned"), None)
        if back is not None:
            returned[get(get(back, "data"), "condition")] += 1
        else:
            out += 1
    at = get(record, "at")
    return {"ok": True, "item": get(record, "item"), "since": utf16_slice(js_string(at), 0, 7), "loans": loans, "out": out, "returned": returned, "last": last, "months": months}


# --- CLI ------------------------------------------------------------------------------------


def _manifest_slips(paths):
    out = []
    for path in paths:
        doc = load_json(path)
        meta = get(doc, "slips")
        out.append(meta if isinstance(meta, dict) else doc)
    return out


def main(argv=None) -> int:
    import argparse

    parser = argparse.ArgumentParser(prog="ticketcheck", description="Check Agent Library tickets and chains.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name, text in (("verify", "a custody chain (Custody.verify); with --manifest also its ticket"), ("exchange", "an exchange chain (Exchange.verify)"), ("slip", "a slip v1 ticket against a manifest"), ("canonical", "print canonical JSON"), ("hash", "print the link hash")):
        p = sub.add_parser(name, help=text)
        p.add_argument("file")
        p.add_argument("--now", help="the checker's clock, ISO time (default: now)")
        p.add_argument("--donor-key", help="the donor's own device key (public_x)")
        p.add_argument("--manifest", action="append", default=[], help="an agent-manifest.json (or its slips block); repeatable")
    args = parser.parse_args(argv)
    value = load_json(args.file)
    now = None
    if args.now:
        now = date_parse(args.now)
        if now != now:
            parser.error(f"--now {args.now!r} is not an ISO time")
    if args.command == "canonical":
        print(canonical(value))
        return 0
    if args.command == "hash":
        print(link_hash(value))
        return 0
    if args.command == "exchange":
        result = exchange_verify(value, now=now)
    elif args.command == "slip":
        ticket = value[0] if isinstance(value, list) and value else value
        metas = _manifest_slips(args.manifest)
        meta = next((m for m in metas if strict_eq(get(m, "issuer_origin"), get(ticket, "issuer_origin"))), metas[0] if metas else UNDEF)
        result = slip_verify(ticket, meta, now=now, expected_origin=get(meta, "issuer_origin"))
        print(stringify(result))
        return 0 if result["state"] == "verified" else 1
    else:
        result = custody_verify(value, donor_key=args.donor_key, now=now)
        if args.manifest and isinstance(value, list) and value:
            metas = _manifest_slips(args.manifest)
            ticket = value[0]
            meta = next((m for m in metas if strict_eq(get(m, "issuer_origin"), get(ticket, "issuer_origin"))), UNDEF)
            slip = slip_verify(ticket, meta, now=now, expected_origin=get(ticket, "issuer_origin"))
            print(stringify({"ticket": slip, "custody": result}))
            return 0 if result["ok"] and slip["state"] == "verified" else 1
    print(stringify(result))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
