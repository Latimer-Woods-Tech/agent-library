// Offline unit tests for scripts/check-live.mjs using an injectable mock fetch.
// Run: node --test tests/check-live.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AGENT_SITES, PAGE_SITES, RELAY_HEALTH_URL, checkLive, extractTitle, formatReport } from "../scripts/check-live.mjs";

const DEFAULT_CSP = "default-src 'self'; script-src 'self'";
// The healthy manifest is a real site's own file, so the check can't drift from what the sites ship.
const REAL_MANIFEST = readFileSync(new URL("../sites/pantry/agent-manifest.json", import.meta.url), "utf8");

/**
 * Build a Response-like mock object.
 *
 * :param status: HTTP status code.
 * :param body: Response text.
 * :param headers: Plain object of response headers.
 * :return: Mock Response.
 */
function mockResponse(status, body, headers = {}) {
  return {
    status,
    headers: new Headers(headers),
    async text() {
      return body;
    },
  };
}

/**
 * Build a healthy mock fetch for all 11 live sites + relay, with per-URL overrides.
 *
 * :param overrides: Map of URL -> () => Response | Promise<Response> (or static Response).
 * :return: Mock fetch function.
 */
function healthyFetch(overrides = {}) {
  return async (url) => {
    if (url in overrides) {
      const value = overrides[url];
      return typeof value === "function" ? value(url) : value;
    }
    if (url === RELAY_HEALTH_URL) {
      return mockResponse(200, JSON.stringify({ ok: true }), { "content-type": "application/json" });
    }
    if (url.endsWith("/agent-manifest.json")) {
      return mockResponse(200, REAL_MANIFEST, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
      });
    }
    if (url === "https://pantry.ijustus.com/") {
      return mockResponse(200, "<!doctype html><title>Larkmoor Community Fridge</title>", {
        "content-security-policy": DEFAULT_CSP,
      });
    }
    return mockResponse(200, "<!doctype html><title>OAW Site</title>", {
      "content-security-policy": DEFAULT_CSP,
    });
  };
}

test("checkLive passes when all 9 agent sites, 2 non-agent sites, and relay are healthy", async () => {
  const seen = [];
  const baseFetch = healthyFetch();
  const report = await checkLive(async (url, init) => {
    seen.push(url);
    return baseFetch(url, init);
  });

  const expectedCount = AGENT_SITES.length * 2 + PAGE_SITES.length + 1;
  assert.equal(expectedCount, 21);
  assert.equal(report.ok, true);
  assert.equal(report.total, 21);
  assert.equal(report.passed, 21);
  assert.equal(report.failed, 0);
  assert.equal(seen.length, 21);
  assert.ok(seen.includes("https://ijustus.com/"));
  assert.ok(seen.includes("https://driver.ijustus.com/"));
  assert.ok(seen.includes(RELAY_HEALTH_URL));
  assert.ok(seen.includes("https://reference-shelf.latwoodtech.com/agent-manifest.json"));
});

test("checkLive flags stale Eastside title on pantry.ijustus.com", async () => {
  const report = await checkLive(
    healthyFetch({
      "https://pantry.ijustus.com/": mockResponse(
        200,
        "<!doctype html><html><head><title>Eastside Community Pantry</title></head></html>",
        { "content-security-policy": DEFAULT_CSP },
      ),
    }),
  );

  assert.equal(report.ok, false);
  assert.equal(report.failed, 1);
  const pantry = report.results.find((r) => r.url === "https://pantry.ijustus.com/");
  assert.equal(pantry.ok, false);
  assert.match(pantry.details, /stale title "Eastside Community Pantry"/);
  assert.match(pantry.details, /Larkmoor Community Fridge/);
});

test("checkLive flags missing CSP on agent and non-agent pages", async () => {
  const report = await checkLive(
    healthyFetch({
      "https://shelter.ijustus.com/": mockResponse(200, "<title>Shelter</title>", {}),
      "https://driver.ijustus.com/": mockResponse(200, "<title>Driver</title>", {}),
    }),
  );

  assert.equal(report.ok, false);
  assert.equal(report.failed, 2);
  for (const url of ["https://shelter.ijustus.com/", "https://driver.ijustus.com/"]) {
    const entry = report.results.find((r) => r.url === url);
    assert.equal(entry.ok, false);
    assert.match(entry.details, /missing Content-Security-Policy/);
  }
});

test("checkLive flags invalid manifest JSON and missing CORS header", async () => {
  const report = await checkLive(
    healthyFetch({
      "https://kitchen.ijustus.com/agent-manifest.json": mockResponse(200, "not-json", {
        "access-control-allow-origin": "*",
      }),
      "https://library.latwoodtech.com/agent-manifest.json": mockResponse(200, JSON.stringify({ name: "library" }), {
        "access-control-allow-origin": "https://ijustus.com",
      }),
    }),
  );

  assert.equal(report.ok, false);
  assert.equal(report.failed, 2);
  const kitchen = report.results.find((r) => r.url === "https://kitchen.ijustus.com/agent-manifest.json");
  assert.match(kitchen.details, /invalid JSON/);
  const library = report.results.find((r) => r.url === "https://library.latwoodtech.com/agent-manifest.json");
  assert.match(library.details, /Access-Control-Allow-Origin: \*/);
});

test("checkLive refuses an empty manifest, a non-string brand or no network", async () => {
  const cors = { "access-control-allow-origin": "*" };
  const report = await checkLive(
    healthyFetch({
      "https://kitchen.ijustus.com/agent-manifest.json": mockResponse(200, "{}", cors),
      "https://bakery.ijustus.com/agent-manifest.json": mockResponse(200, JSON.stringify({ brand: "b", networks: [] }), cors),
      "https://shelter.ijustus.com/agent-manifest.json": mockResponse(200, JSON.stringify({ brand: " ", networks: ["n.json"] }), cors),
    }),
  );

  assert.equal(report.ok, false);
  assert.equal(report.failed, 3);
  const kitchen = report.results.find((r) => r.url === "https://kitchen.ijustus.com/agent-manifest.json");
  assert.match(kitchen.details, /no brand/);
  assert.match(kitchen.details, /no network/);
  const bakery = report.results.find((r) => r.url === "https://bakery.ijustus.com/agent-manifest.json");
  assert.match(bakery.details, /no network/);
  assert.doesNotMatch(bakery.details, /no brand/);
  const shelter = report.results.find((r) => r.url === "https://shelter.ijustus.com/agent-manifest.json");
  assert.match(shelter.details, /no brand/);
});

test("every site's own manifest passes the manifest check", async () => {
  const cors = { "access-control-allow-origin": "*" };
  const overrides = {};
  for (const { origin } of AGENT_SITES) {
    const host = new URL(origin).hostname.split(".")[0];
    const local = { library: "desk", "mimir-shelf": "mimir", "reference-shelf": "reference" }[host] ?? host;
    overrides[`${origin}/agent-manifest.json`] = mockResponse(200, readFileSync(new URL(`../sites/${local}/agent-manifest.json`, import.meta.url), "utf8"), cors);
  }
  const report = await checkLive(healthyFetch(overrides));
  assert.equal(report.ok, true, formatReport(report));
});

test("checkLive flags missing or unhealthy relay /health", async () => {
  const report404 = await checkLive(
    healthyFetch({
      [RELAY_HEALTH_URL]: mockResponse(404, "Not Found"),
    }),
  );
  assert.equal(report404.ok, false);
  const relay404 = report404.results.find((r) => r.url === RELAY_HEALTH_URL);
  assert.equal(relay404.status, 404);
  assert.match(relay404.details, /expected 200, got 404/);

  const reportBadBody = await checkLive(
    healthyFetch({
      [RELAY_HEALTH_URL]: mockResponse(200, JSON.stringify({ ok: false })),
    }),
  );
  assert.equal(reportBadBody.ok, false);
  const relayBad = reportBadBody.results.find((r) => r.url === RELAY_HEALTH_URL);
  assert.match(relayBad.details, /expected JSON \{ ok: true \}/);
});

test("checkLive handles network errors without throwing", async () => {
  const report = await checkLive(
    healthyFetch({
      "https://bakery.ijustus.com/": async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );

  assert.equal(report.ok, false);
  assert.equal(report.failed, 1);
  const bakery = report.results.find((r) => r.url === "https://bakery.ijustus.com/");
  assert.equal(bakery.status, null);
  assert.match(bakery.details, /ECONNREFUSED/);
});

test("extractTitle normalizes whitespace and formatReport renders a summary table", async () => {
  assert.equal(extractTitle("<TITLE>\n  Larkmoor\n  Community Fridge \n</TITLE>"), "Larkmoor Community Fridge");
  assert.equal(extractTitle("<html><body>no title</body></html>"), null);

  const report = await checkLive(healthyFetch());
  const output = formatReport(report);
  assert.match(output, /^RESULT\s+TARGET\s+HTTP\s+DETAILS/m);
  assert.match(output, /PASS\s+https:\/\/relay\.altruist\.work\/health\s+200/);
  assert.match(output, /Summary: 21\/21 checks passed \(0 failed\)/);
});
