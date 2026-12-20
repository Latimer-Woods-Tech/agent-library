// The relay on Node, with records in memory: for local runs and the end-to-end test.
// The hosted relay is worker.js; both answer through relay.js.
//
// Usage: node relay/server.mjs --port 9110 --issuers <build output>/relay-issuers.json
//    or: node relay/server.mjs --port 9110 --issuer <site>/agent-manifest.json [--issuer ...]
// relay-issuers.json (written by scripts/build-deployment.mjs) lists the kitchens whose tickets
// this relay carries; each --issuer adds one from a donor's manifest "slips" block.
// --max-transit-minutes N takes records signed up to N minutes ago (a slow link; default 0).
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Relay, MemoryRelayStore } from "./relay.js";

// --- SERVER RULES ----------------------------------------------------------------------
const RULES = {
  // Writes per minute from one address.
  writes_per_minute: 100,
};
// --- END SERVER RULES ------------------------------------------------------------------

const args = process.argv.slice(2);
let port = 9110;
let maxTransitMs = 0;
const issuers = {};
for (let i = 0; i < args.length; i += 2) {
  if (args[i] === "--port") {
    port = Number(args[i + 1]);
  } else if (args[i] === "--max-transit-minutes") {
    maxTransitMs = Number(args[i + 1]) * 60000;
  } else if (args[i] === "--issuers") {
    Object.assign(issuers, JSON.parse(await readFile(args[i + 1], "utf8")));
  } else if (args[i] === "--issuer") {
    const slips = JSON.parse(await readFile(args[i + 1], "utf8")).slips;
    issuers[slips.issuer_origin] = slips;
  } else {
    console.error(`Unknown option ${args[i]}`);
    process.exit(2);
  }
}
const relay = new Relay(new MemoryRelayStore(), { issuers: issuers, max_transit_ms: maxTransitMs });
const writes = new Map();
// One request at a time, so of two phones accepting the same run, one is first.
let queue = Promise.resolve();
const HEADERS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PUT, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-expose-headers": "date", "content-type": "application/json", "cache-control": "no-store" };

createServer(async (request, response) => {
  if (request.method === "OPTIONS") {
    response.writeHead(204, HEADERS).end();
    return;
  }
  if (request.method !== "GET") {
    const minute = Math.floor(Date.now() / 60000);
    const seen = writes.get(request.socket.remoteAddress);
    const count = seen?.minute === minute ? seen.count + 1 : 1;
    writes.set(request.socket.remoteAddress, { minute: minute, count: count });
    if (count > RULES.writes_per_minute) {
      response.writeHead(429, HEADERS).end(JSON.stringify({ ok: false, code: "slow_down", reason: "Too many writes from this address; try again in a minute." }));
      return;
    }
  }
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (text.length > Relay.RULES.max_body_bytes) {
      break;
    }
  }
  try {
    const turn = queue.then(() => relay.handle(request.method, request.url, text));
    queue = turn.catch(() => null);
    const { status, body } = await turn;
    response.writeHead(status, HEADERS).end(JSON.stringify(body));
  } catch (error) {
    response.writeHead(500, HEADERS).end(JSON.stringify({ ok: false, code: "relay_error", reason: String(error?.message ?? error) }));
  }
}).listen(port, "127.0.0.1", () => console.log(`relay on http://127.0.0.1:${port}, carrying tickets from ${Object.keys(issuers).join(", ") || "no kitchen"}`));
