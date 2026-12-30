// Live-estate verifier for the 11 deployed OAW sites and the relay.
// Checks HTTP 200, Content-Security-Policy, pantry title freshness, agent-manifest.json
// validity + CORS, and relay /health.
// Run: node scripts/check-live.mjs
import path from "node:path";
import { pathToFileURL } from "node:url";

export const AGENT_SITES = [
  { origin: "https://shelter.ijustus.com" },
  { origin: "https://pantry.ijustus.com", requiredTitle: "Larkmoor Community Fridge" },
  { origin: "https://kitchen.ijustus.com" },
  { origin: "https://bakery.ijustus.com" },
  { origin: "https://city.ijustus.com" },
  { origin: "https://neighbors.ijustus.com" },
  { origin: "https://library.latwoodtech.com" },
  { origin: "https://mimir-shelf.latwoodtech.com" },
  { origin: "https://reference-shelf.latwoodtech.com" },
];

export const PAGE_SITES = [
  { origin: "https://ijustus.com" },
  { origin: "https://driver.ijustus.com" },
];

export const RELAY_HEALTH_URL = "https://relay.altruist.work/health";

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Read a response header case-insensitively from a Fetch Headers instance or plain object.
 *
 * :param headers: Response headers.
 * :param name: Header name.
 * :return: Header value or null.
 */
function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return null;
}

/**
 * Extract the text inside the first <title> element of an HTML document.
 *
 * :param html: HTML body.
 * :return: Trimmed title text, or null when absent.
 */
export function extractTitle(html) {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match ? match[1].replace(/\s+/g, " ").trim() : null;
}

/**
 * Fetch a URL with a clean timeout that leaves no dangling timers.
 *
 * :param fetchImpl: Fetch function.
 * :param url: URL to fetch.
 * :param timeoutMs: Timeout in milliseconds (0 disables timeout).
 * :return: Fetch Response.
 */
async function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) {
    return fetchImpl(url, { redirect: "follow" });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetchImpl(url, { redirect: "follow", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Check an HTML page endpoint: HTTP 200, non-empty Content-Security-Policy, and optional title.
 *
 * :param fetchImpl: Fetch function.
 * :param url: Page URL.
 * :param requiredTitle: Optional substring required in <title>.
 * :param timeoutMs: Timeout in milliseconds.
 * :return: Check result object.
 */
async function checkPage(fetchImpl, url, requiredTitle, timeoutMs) {
  const errors = [];
  let status = null;
  try {
    const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
    status = res.status;
    if (status !== 200) {
      errors.push(`expected 200, got ${status}`);
    }
    const csp = getHeader(res.headers, "content-security-policy");
    if (!csp || !csp.trim()) {
      errors.push("missing Content-Security-Policy");
    }
    if (requiredTitle) {
      const html = await res.text();
      const title = extractTitle(html);
      if (!title) {
        errors.push(`missing <title> (expected "${requiredTitle}")`);
      } else if (!title.includes(requiredTitle)) {
        errors.push(`stale title "${title}" (expected "${requiredTitle}")`);
      }
    }
  } catch (err) {
    errors.push(`fetch error: ${err?.message ?? String(err)}`);
  }
  const ok = errors.length === 0;
  const details = ok
    ? requiredTitle
      ? `CSP ok, title "${requiredTitle}"`
      : "CSP ok"
    : errors.join("; ");
  return { url, ok, status, details, errors };
}

/**
 * Check an agent-manifest.json endpoint: HTTP 200, Access-Control-Allow-Origin: *, and valid JSON
 * naming a brand (a non-empty string, as every site's manifest does) and at least one agent network.
 *
 * :param fetchImpl: Fetch function.
 * :param url: Manifest URL.
 * :param timeoutMs: Timeout in milliseconds.
 * :return: Check result object.
 */
async function checkManifest(fetchImpl, url, timeoutMs) {
  const errors = [];
  let status = null;
  try {
    const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
    status = res.status;
    if (status !== 200) {
      errors.push(`expected 200, got ${status}`);
    }
    const acao = getHeader(res.headers, "access-control-allow-origin");
    if (acao?.trim() !== "*") {
      errors.push(`expected Access-Control-Allow-Origin: *, got ${acao === null ? "missing" : JSON.stringify(acao)}`);
    }
    const body = await res.text();
    try {
      const parsed = JSON.parse(body);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        errors.push("manifest JSON is not an object");
      } else {
        if (typeof parsed.brand !== "string" || parsed.brand.trim() === "") errors.push("manifest has no brand");
        if (!Array.isArray(parsed.networks) || parsed.networks.length === 0) errors.push("manifest names no network");
      }
    } catch {
      errors.push("invalid JSON");
    }
  } catch (err) {
    errors.push(`fetch error: ${err?.message ?? String(err)}`);
  }
  const ok = errors.length === 0;
  return {
    url,
    ok,
    status,
    details: ok ? "JSON ok, CORS *" : errors.join("; "),
    errors,
  };
}

/**
 * Check the relay /health endpoint: HTTP 200 and JSON { ok: true }.
 *
 * :param fetchImpl: Fetch function.
 * :param url: Health URL.
 * :param timeoutMs: Timeout in milliseconds.
 * :return: Check result object.
 */
async function checkRelayHealth(fetchImpl, url, timeoutMs) {
  const errors = [];
  let status = null;
  try {
    const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
    status = res.status;
    if (status !== 200) {
      errors.push(`expected 200, got ${status}`);
    }
    const body = await res.text();
    try {
      const parsed = JSON.parse(body);
      if (parsed?.ok !== true) {
        errors.push(`expected JSON { ok: true }, got ${JSON.stringify(parsed)}`);
      }
    } catch {
      errors.push("invalid JSON");
    }
  } catch (err) {
    errors.push(`fetch error: ${err?.message ?? String(err)}`);
  }
  const ok = errors.length === 0;
  return {
    url,
    ok,
    status,
    details: ok ? "JSON { ok: true }" : errors.join("; "),
    errors,
  };
}

/**
 * Verify the deployed OAW estate (9 agent sites, 2 non-agent sites, and relay /health).
 *
 * :param fetchImpl: Fetch implementation (injectable for offline unit tests).
 * :param options: Optional settings ({ timeoutMs }).
 * :return: Summary object { ok, passed, failed, total, results }.
 */
export async function checkLive(fetchImpl = fetch, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const tasks = [];

  for (const site of AGENT_SITES) {
    tasks.push(checkPage(fetchImpl, `${site.origin}/`, site.requiredTitle, timeoutMs));
    tasks.push(checkManifest(fetchImpl, `${site.origin}/agent-manifest.json`, timeoutMs));
  }
  for (const site of PAGE_SITES) {
    tasks.push(checkPage(fetchImpl, `${site.origin}/`, null, timeoutMs));
  }
  tasks.push(checkRelayHealth(fetchImpl, RELAY_HEALTH_URL, timeoutMs));

  const results = await Promise.all(tasks);
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  return {
    ok: failed === 0,
    passed,
    failed,
    total: results.length,
    results,
  };
}

/**
 * Format a checkLive() report as a crisp aligned pass/fail table.
 *
 * :param report: Return value of checkLive().
 * :return: Formatted multi-line string.
 */
export function formatReport(report) {
  const urlWidth = Math.max("TARGET".length, ...report.results.map((r) => r.url.length));
  const statusWidth = 6;
  const header = `${"RESULT".padEnd(6)}  ${"TARGET".padEnd(urlWidth)}  ${"HTTP".padEnd(statusWidth)}  DETAILS`;
  const divider = "-".repeat(header.length + 24);
  const rows = report.results.map((r) => {
    const badge = r.ok ? "PASS" : "FAIL";
    const http = r.status === null ? "ERR" : String(r.status);
    return `${badge.padEnd(6)}  ${r.url.padEnd(urlWidth)}  ${http.padEnd(statusWidth)}  ${r.details}`;
  });
  const summary = `Summary: ${report.passed}/${report.total} checks passed (${report.failed} failed)`;
  return [header, divider, ...rows, divider, summary].join("\n");
}

const isCli = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isCli) {
  const report = await checkLive();
  console.log(formatReport(report));
  process.exit(report.ok ? 0 : 1);
}
