// The hosted relay: a Cloudflare Worker in front of one Durable Object that holds every room.
// It answers through relay.js, as server.mjs does on Node, so both keep the same rules.
//
// The Durable Object runs one request at a time (the queue below), so of two phones accepting
// the same run, one is first and the other gets the winner's record. A daily alarm deletes
// rooms that have ended, with everything in them.
//
// RELAY_ISSUERS (a plain var, set from the build's relay-issuers.json) lists the kitchens whose
// tickets the relay carries. It holds public keys only; the relay has no secret.
import { Relay } from "./relay.js";

// --- WORKER RULES ----------------------------------------------------------------------
const RULES = {
  // Writes per minute from one address.
  writes_per_minute: 100,
  // Reads per minute from one address: a read checks every signature in what it lists.
  reads_per_minute: 600,
  // New rooms per hour from one address.
  rooms_per_hour: 5,
  // Addresses tracked at once. Past this the relay answers "busy" rather than forget counts.
  max_addresses: 20000,
  // How often ended rooms are deleted.
  sweep_ms: 86400000,
};
// --- END WORKER RULES ------------------------------------------------------------------

const HEADERS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PUT, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-expose-headers": "date", "content-type": "application/json", "cache-control": "no-store" };

/**
 * Who a limit counts: an IPv4 address, or an IPv6 address's /64. One line is often given a
 * whole /64, so counting IPv6 addresses one by one would let one machine past every limit.
 */
const line = (ip) => {
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
};

const answer = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status: status, headers: HEADERS });

/**
 * relay.js's store, on Durable Object storage.
 */
export class DurableRelayStore {
  constructor(storage) {
    this.storage = storage;
  }

  async get(key) {
    return (await this.storage.get(key)) ?? null;
  }

  async put(key, value) {
    await this.storage.put(key, value);
  }

  async delete(key) {
    await this.storage.delete(key);
  }

  async list(prefix) {
    return [...(await this.storage.list({ prefix: prefix })).values()];
  }
}

/**
 * The Durable Object that holds the rooms.
 */
export class RelayRooms {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.relay = new Relay(new DurableRelayStore(ctx.storage), { issuers: JSON.parse(env.RELAY_ISSUERS || "{}"), max_transit_ms: Number(env.RELAY_MAX_TRANSIT_MS || 0) });
    this.queue = Promise.resolve();
    this.counts = new Map();
  }

  async fetch(request) {
    if (request.method === "OPTIONS") {
      return answer(204, null);
    }
    const address = line(request.headers.get("cf-connecting-ip") ?? "");
    const opening = request.method === "POST" && new URL(request.url).pathname === "/v1/rooms";
    const limits = request.method === "GET" ? [["read", 60000, RULES.reads_per_minute]] : [["write", 60000, RULES.writes_per_minute], ...(opening ? [["room", 3600000, RULES.rooms_per_hour]] : [])];
    for (const [kind, windowMs, limit] of limits) {
      if (this.tooMany(`${kind}|${address}`, windowMs, limit)) {
        return answer(429, { ok: false, code: "slow_down", reason: "Too many requests from this address; try again later." });
      }
    }
    const text = await request.text();
    if (text.length > Relay.RULES.max_body_bytes) {
      return answer(413, { ok: false, code: "too_big", reason: "That record is too big for the relay." });
    }
    const url = new URL(request.url);
    const turn = this.queue.then(async () => {
      const handle = () => this.relay.handle(request.method, `${url.pathname}${url.search}`, text);
      let result = await handle();
      if (opening && result.status === 429 && result.body?.code === "relay_busy" && (await this.makeRoom())) {
        result = await handle();
      }
      if (opening && result.status === 201) {
        const seq = ((await this.ctx.storage.get("opened")) ?? 0) + 1;
        await this.ctx.storage.put("opened", seq);
        await this.ctx.storage.put(`opener/${result.body.id}`, { line: await this.tag(address), seq });
      }
      return result;
    });
    this.queue = turn.catch(() => null);
    try {
      const { status, body } = await turn;
      if (status === 201 && url.pathname === "/v1/rooms" && !(await this.ctx.storage.getAlarm())) {
        await this.ctx.storage.setAlarm(Date.now() + RULES.sweep_ms);
      }
      return answer(status, body);
    } catch (error) {
      console.error("relay error", error);
      return answer(500, { ok: false, code: "relay_error", reason: "The relay couldn't answer; try again." });
    }
  }

  /**
   * A full relay makes way for a new room: the address line holding the most open rooms, if it
   * holds more than one, loses its oldest. So a stranger opening room after room can't keep
   * anyone else out, and a line with one room is never the one to go.
   *
   * :return: A promise of true when a room was ended, false when none should be.
   */
  async makeRoom() {
    const lines = new Map();
    for (const [key, opener] of await this.ctx.storage.list({ prefix: "opener/" })) {
      const room = await this.ctx.storage.get(`room/${key.slice("opener/".length)}`);
      if (!room || Date.parse(room.expires_at) <= Date.now()) continue;
      lines.set(opener.line, [...(lines.get(opener.line) ?? []), { room, seq: opener.seq }]);
    }
    const [held] = [...lines.values()].sort((a, b) => b.length - a.length);
    if (!held || held.length < 2) return false;
    // The order rooms were opened in, not opened_at: two rooms can open in one millisecond.
    const [{ room: oldest }] = held.sort((a, b) => a.seq - b.seq);
    await this.ctx.storage.put(`room/${oldest.id}`, { ...oldest, expires_at: new Date(Date.now()).toISOString() });
    return true;
  }

  /**
   * A short tag for an address line, salted with a value this relay keeps, so the stored tags
   * don't say which address opened a room.
   */
  async tag(line) {
    let salt = await this.ctx.storage.get("salt");
    if (!salt) {
      salt = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      await this.ctx.storage.put("salt", salt);
    }
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}|${line}`)));
    return Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Count a request against a limit; true when it is over the limit for its window. When too
   * many addresses are tracked, old windows are dropped, and if that isn't enough the request
   * is refused: counts are never reset to let a burst through.
   */
  tooMany(name, windowMs, limit) {
    const window = Math.floor(Date.now() / windowMs);
    const seen = this.counts.get(name);
    if (!seen && this.counts.size >= RULES.max_addresses) {
      for (const [key, value] of this.counts) {
        if (value.window !== Math.floor(Date.now() / value.windowMs)) this.counts.delete(key);
      }
      if (this.counts.size >= RULES.max_addresses) {
        return true;
      }
    }
    const count = seen?.window === window ? seen.count + 1 : 1;
    this.counts.set(name, { window: window, windowMs: windowMs, count: count });
    return count > limit;
  }

  /**
   * Delete every room that has ended, then come back tomorrow while any room is open.
   */
  async alarm() {
    const rooms = await this.ctx.storage.list({ prefix: "room/" });
    let open = 0;
    for (const room of rooms.values()) {
      if (Date.parse(room.expires_at) > Date.now()) {
        open += 1;
        continue;
      }
      const inside = await this.ctx.storage.list({ prefix: `${room.id}/` });
      for (let i = 0, keys = [...inside.keys()]; i < keys.length; i += 128) {
        await this.ctx.storage.delete(keys.slice(i, i + 128));
      }
      await this.ctx.storage.delete([`room/${room.id}`, `opener/${room.id}`]);
    }
    if (open) {
      await this.ctx.storage.setAlarm(Date.now() + RULES.sweep_ms);
    }
  }
}

export default {
  async fetch(request, env) {
    return env.RELAY_ROOMS.get(env.RELAY_ROOMS.idFromName("rooms")).fetch(request);
  },
};
