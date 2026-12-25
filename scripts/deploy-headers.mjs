// The _headers rules each published site gets, and the check that each site's pages and code
// call only what its Content-Security-Policy allows. scripts/build-deployment.mjs uses both, so
// a page that would be blocked in the browser fails the build instead.
//
// Each site declares the other sites it calls (build-deployment.mjs, `calls`). Its policy allows
// only its own origin, those sites, and, when it carries the chat runtime, the model companies'
// addresses the runtime itself names. The rules (Cloudflare Pages _headers):
// - "/*": the site's policy, framing refused.
// - "/bridge/*": the same policy, but framable by the sites that call this one: they load the
//   bridge page in a hidden frame to run this site's network.
// - "/runtime/sandbox-worker.js": the worker's own locked-down policy.
// Pages merges every rule that matches a path, so the two narrower rules first detach the "/*"
// policy ("! Content-Security-Policy"); two policies on one response would both apply.
//
// Styles keep 'unsafe-inline': the vendored runtime (sites/*/runtime, never edited here) adds a
// <style> element and style="" attributes when it draws the chat panel. Scripts never do.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export const WORKER_CSP = "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";

// The agent files other sites and tools read across origins.
const PUBLIC_FILES = ["/agent-manifest.json", "/links.json", "/agent-mcp.json", "/.well-known/nsdeploy.json", "/.well-known/nsdeploy-agent.json"];

/**
 * Give the origin of an absolute http(s) URL.
 *
 * :param url: The URL.
 * :return: The origin, or null when it is not an absolute http(s) URL.
 */
export function originOf(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/**
 * Collect the model addresses a copied runtime calls: each model company's address in ui.js,
 * and the sign-in and key addresses of the OpenRouter and Otari connect buttons.
 *
 * :param runtime: The site's runtime folder.
 * :return: A promise of the sorted origins, empty when the site has no runtime.
 */
export async function runtimeOrigins(runtime) {
  const found = new Set();
  const read = async (file) => readFile(path.join(runtime, file), "utf8").catch(() => "");
  for (const match of (await read("ui.js")).matchAll(/\brouter:\s*"(https:\/\/[^"]+)"/g)) {
    found.add(originOf(match[1]));
  }
  for (const file of ["openrouter-connect.js", "otari-connect.js"]) {
    for (const match of (await read(file)).matchAll(/static\s+(?:EU_)?(?:ROUTER|KEYS_URL|TOKEN_URL|ISSUER)\s*=\s*"(https:\/\/[^"]+)"/g)) {
      found.add(originOf(match[1]));
    }
  }
  found.delete(null);
  return [...found].sort();
}

/**
 * Write one Content-Security-Policy.
 *
 * :param policy: {connect, frame, ancestors}: origins beyond 'self' this page may fetch and
 *     frame, and the origins that may frame it (null for none at all).
 * :return: The header value.
 */
export function cspValue(policy) {
  const list = (origins) => ["'self'", ...origins].join(" ");
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src ${list(policy.connect)}`,
    `frame-src ${list(policy.frame)}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${policy.ancestors ? list(policy.ancestors) : "'none'"}`,
  ].join("; ");
}

/**
 * Write a site's _headers file.
 *
 * :param site: {network, slips, connect, frame, callers}: the network name (or null), whether the
 *     site publishes signed tickets other sites fetch, the origins it fetches and frames, and the
 *     origins that frame its bridge.
 * :return: The _headers file contents.
 */
export function headersFile(site) {
  const rules = [];
  const files = [...PUBLIC_FILES, ...(site.network ? [`/${site.network}.network.json`] : [])];
  for (const file of files) {
    rules.push(`${file}\n  Access-Control-Allow-Origin: *\n`);
  }
  if (site.slips) {
    // Receivers fetch a ticket by its reference from these shards (docs/SLIPS.md).
    rules.push("/slips/*\n  Access-Control-Allow-Origin: *\n");
  }
  const base = { connect: site.connect, frame: site.frame };
  rules.push(`/*\n  Content-Security-Policy: ${cspValue({ ...base, ancestors: null })}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n`);
  rules.push(`/bridge/*\n  ! Content-Security-Policy\n  Content-Security-Policy: ${cspValue({ ...base, ancestors: site.callers })}\n`);
  rules.push(`/runtime/sandbox-worker.js\n  ! Content-Security-Policy\n  Content-Security-Policy: ${WORKER_CSP}\n`);
  return rules.join("");
}

/**
 * Read one attribute from a tag's attribute text, quoted with " or ', or not quoted at all. It
 * walks the attributes in order, so text inside another attribute's quoted value (title=" src=x")
 * is never read as an attribute.
 *
 * :param attrs: The text between the tag name and its closing >.
 * :param name: The attribute name.
 * :return: Its value ("" when it has none), or null when the tag has no such attribute.
 */
function attribute(attrs, name) {
  for (const match of attrs.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    if (match[1].toLowerCase() === name) {
      return match[2] ?? match[3] ?? match[4] ?? "";
    }
  }
  return null;
}

/**
 * List every file in a folder, as paths relative to it.
 *
 * :param dir: The folder.
 * :return: A promise of the relative paths.
 */
async function filesIn(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

/**
 * Check that a copied site's pages and code call only what its policy allows: no inline script,
 * no inline event handler or javascript: link, no script, style, image or frame from elsewhere,
 * and every partner, relay, kitchen and model address the site calls listed in connect-src (and
 * every partner network it frames in frame-src).
 *
 * :param dir: The copied site folder, origins already swapped.
 * :param site: {connect, frame, self}: the origins beyond 'self' its policy allows, and the site's
 *     own origin ('self' already allows it: a donor's relay link lists the donor itself).
 * :return: A promise of a list of problems, empty when the site fits its policy.
 */
export async function policyProblems(dir, site) {
  const problems = [];
  const connect = new Set(site.connect);
  const frame = new Set(site.frame);
  const files = await filesIn(dir);
  const read = (file) => readFile(path.join(dir, file), "utf8");
  for (const file of files.filter((name) => name.endsWith(".html"))) {
    const html = await read(file);
    // A tag's attributes run to the first > outside quotes.
    for (const match of html.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)<\/script>/gi)) {
      const src = attribute(match[1], "src");
      if (src === null) {
        problems.push(`${file}: inline <script> (script-src 'self' blocks it)`);
      } else if (!src.trim()) {
        problems.push(`${file}: <script> with an empty src (it loads the page itself as a script)`);
      } else if (originOf(src)) {
        problems.push(`${file}: script from ${originOf(src)} (script-src 'self' blocks it)`);
      }
      if (src && match[2].trim()) {
        problems.push(`${file}: <script src> with inline code`);
      }
    }
    for (const match of html.matchAll(/<[a-z](?:"[^"]*"|'[^']*'|[^"'>])*?\s(on[a-z]+)\s*=/gi)) {
      problems.push(`${file}: inline ${match[1]}= handler (script-src 'self' blocks it)`);
    }
    if (/\bjavascript:/i.test(html)) {
      problems.push(`${file}: javascript: URL (script-src 'self' blocks it)`);
    }
    for (const match of html.matchAll(/<(link|img|iframe|source|video|audio|embed|object)\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi)) {
      const tag = match[1].toLowerCase();
      const origin = originOf(attribute(match[2], "src") ?? attribute(match[2], "href") ?? "");
      const isStylesheet = tag !== "link" || /\bstylesheet\b/i.test(attribute(match[2], "rel") ?? "");
      if (!origin || !isStylesheet) {
        continue;
      }
      if (tag === "iframe" ? !frame.has(origin) : true) {
        problems.push(`${file}: <${tag}> from ${origin} (its policy allows only this site)`);
      }
    }
  }
  const json = async (file) => (files.includes(file) ? JSON.parse(await read(file)) : null);
  const need = (origin, why, frames) => {
    if (origin === site.self) {
      return;
    }
    if (origin && !connect.has(origin)) {
      problems.push(`${why} calls ${origin}, not in connect-src`);
    }
    if (origin && frames && !frame.has(origin)) {
      problems.push(`${why} frames ${origin}, not in frame-src`);
    }
  };
  const manifest = await json("agent-manifest.json");
  for (const peer of manifest?.security?.allowed_peers ?? manifest?.allowed_peers ?? []) {
    need(originOf(peer), "agent-manifest.json allowed_peers", true);
  }
  for (const [network, links] of Object.entries((await json("links.json"))?.networks ?? {})) {
    for (const url of Object.values(links)) {
      need(originOf(url), `links.json ${network}`, true);
    }
  }
  // The sites the page's own code fetches: the relay, and the kitchens or shelves it checks.
  for (const file of ["relay-link.js", "intake-config.js", "desk_logic.js"].filter((name) => files.includes(name))) {
    const code = await read(file);
    for (const match of code.matchAll(/\b(?:base|site):\s*["'`](https?:\/\/[^"'`]+)["'`]/g)) {
      need(originOf(match[1]), file, false);
    }
    // The partner donors whose published keys relay-link.js reads to check a run's ticket.
    for (const list of code.matchAll(/\bdonors:\s*\[([^\]]*)\]/g)) {
      for (const match of list[1].matchAll(/["'`](https?:\/\/[^"'`]+)["'`]/g)) {
        need(originOf(match[1]), `${file} donors`, false);
      }
    }
  }
  if (files.some((name) => name.startsWith(`runtime${path.sep}`))) {
    for (const origin of await runtimeOrigins(path.join(dir, "runtime"))) {
      need(origin, "the chat runtime", false);
    }
    for (const llm of [manifest?.llm_router?.base_url, manifest?.llm_router?.byok_router]) {
      need(originOf(llm), "agent-manifest.json llm_router", false);
    }
  }
  return problems;
}
