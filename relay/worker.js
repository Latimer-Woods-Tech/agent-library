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
  // How often ended rooms are deleted.
  sweep_ms: 86400000,
};
// --- END WORKER RULES ------------------------------------------------------------------

const HEADERS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PUT, POST, OPTIONS", "access-control-allow-headers": "content-type", "content-type": "application/json", "cache-control": "no-store" };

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
    this.relay = new Relay(new DurableRelayStore(ctx.storage), { issuers: JSON.parse(env.RELAY_ISSUERS || "{}") });
    this.queue = Promise.resolve();
    this.writes = new Map();
  }

  async fetch(request) {
    if (request.method === "OPTIONS") {
      return answer(204, null);
    }
    if (request.method !== "GET" && this.tooMany(request.headers.get("cf-connecting-ip") ?? "")) {
      return answer(429, { ok: false, code: "slow_down", reason: "Too many writes from this address; try again in a minute." });
    }
    const text = await request.text();
    if (text.length > Relay.RULES.max_body_bytes) {
      return answer(413, { ok: false, code: "too_big", reason: "That record is too big for the relay." });
    }
    const url = new URL(request.url);
    const turn = this.queue.then(() => this.relay.handle(request.method, `${url.pathname}${url.search}`, text));
    this.queue = turn.catch(() => null);
    try {
      const { status, body } = await turn;
      if (status === 201 && url.pathname === "/v1/rooms" && !(await this.ctx.storage.getAlarm())) {
        await this.ctx.storage.setAlarm(Date.now() + RULES.sweep_ms);
      }
      return answer(status, body);
    } catch (error) {
      return answer(500, { ok: false, code: "relay_error", reason: String(error?.message ?? error) });
    }
  }

  /**
   * Count a write from an address; true when it is over the minute's limit.
   */
  tooMany(address) {
    const minute = Math.floor(Date.now() / 60000);
    const seen = this.writes.get(address);
    const count = seen?.minute === minute ? seen.count + 1 : 1;
    if (this.writes.size > 10000) {
      this.writes.clear();
    }
    this.writes.set(address, { minute: minute, count: count });
    return count > RULES.writes_per_minute;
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
      await this.ctx.storage.delete(`room/${room.id}`);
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
