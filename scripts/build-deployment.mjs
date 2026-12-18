// Builds the eight Agent Library sites (library desk, two shelves, and the food-rescue landing page,
// kitchen, bakery, shelter and fridge) for their public HTTPS origins, in a new folder, without
// touching sites/. Modelled on the agentic-web repo's examples/build_marrow_point_deployment.mjs.
// Run from the repo root (Node.js 22 or newer):
//   node scripts/build-deployment.mjs <new-output-directory> --skill <agentify-website skill dir>
//        --home <host> --desk <host> --mimir <host> --reference <host> --kitchen <host> --bakery <host>
//        --shelter <host> --pantry <host> [--from YYYY-MM-DD] [--days N] [--scheme http]
//
// --scheme http builds for http://127.0.0.1:<port> hosts, so the conformance check and the
// browser end-to-end test can run every site on its own local origin before a deploy.
//
// For each site it copies the folder, swaps every placeholder origin (https://*.agentlibrary.example)
// for the real host, re-signs the shelves' slips for the real issuer origin (the signature
// covers the origin, so the placeholder slips would not verify), rebuilds the network files
// and writes a _headers file with the CORS and sandbox rules. Each output folder is named by its
// host: publish its contents at the root of https://<host>/, including .well-known/.
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

const sites = [
  // The landing page: plain HTML, no agent.
  { id: "home", network: null, placeholder: "https://home.agentlibrary.example", rewrite: ["index.html"] },
  { id: "desk", network: "library_desk", placeholder: "https://desk.agentlibrary.example", rewrite: ["index.html", "agent-manifest.json", "library_desk.hocon", "links.json", "desk_logic.js"] },
  { id: "mimir", network: "shelf_mimir", placeholder: "https://mimir.agentlibrary.example", rewrite: ["index.html", "agent-manifest.json", "shelf_mimir.hocon", "bridge/borrow-window.js"] },
  { id: "reference", network: "shelf_reference", placeholder: "https://reference.agentlibrary.example", rewrite: ["index.html", "agent-manifest.json", "shelf_reference.hocon", "bridge/borrow-window.js"] },
  { id: "kitchen", network: "kitchen_rescue", placeholder: "https://kitchen.agentlibrary.example", rewrite: ["index.html", "agent-manifest.json", "kitchen_rescue.hocon", "bridge/borrow-window.js"] },
  { id: "bakery", network: "bakery_rescue", placeholder: "https://bakery.agentlibrary.example", rewrite: ["index.html", "agent-manifest.json", "bakery_rescue.hocon", "bridge/borrow-window.js"] },
  { id: "shelter", network: "shelter_intake", placeholder: "https://shelter.agentlibrary.example", rewrite: ["index.html", "agent-manifest.json", "shelter_intake.hocon", "links.json", "intake-config.js"] },
  { id: "pantry", network: "pantry_intake", placeholder: "https://pantry.agentlibrary.example", rewrite: ["index.html", "agent-manifest.json", "pantry_intake.hocon", "links.json", "intake-config.js"] },
];

// The sites that sign tickets with their own key; gen-demo-keys re-signs them for the real origin.
const SIGNERS = ["mimir", "reference", "kitchen", "bakery"];
const USAGE = `Usage: node scripts/build-deployment.mjs <new-output-directory> --skill <skill dir> ${sites.map((site) => `--${site.id} <host>`).join(" ")} [--from YYYY-MM-DD] [--days N] [--scheme http]`;

// Test folders and source-only files stay out of the published roots.
const SKIP = new Set(["tests"]);

/**
 * Reads the command line into options.
 *
 * :param argv: The arguments after the script name.
 * :return: The options, or null when they are incomplete.
 */
function parseArgs(argv) {
  const [destination, ...rest] = argv;
  const options = { destination: destination, hosts: {}, signArgs: [], scheme: "https" };
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const value = rest[i + 1];
    if (!value) return null;
    if (key === "--skill") options.skill = path.resolve(value);
    else if (sites.some((site) => key === `--${site.id}`)) options.hosts[key.slice(2)] = value.replace(/^https:\/\//, "").replace(/\/$/, "");
    else if (key === "--from" || key === "--days") options.signArgs.push(key, value);
    else if (key === "--scheme" && (value === "https" || value === "http")) options.scheme = value;
    else return null;
  }
  const complete = destination && !destination.startsWith("--") && options.skill && sites.every((site) => options.hosts[site.id]);
  return complete ? options : null;
}

/**
 * The _headers rules for one site: CORS on the public agent files, a locked-down sandbox worker.
 *
 * :param network: The network name.
 * :return: The _headers file contents.
 */
function deploymentHeaders(network) {
  const publicFiles = [
    "/agent-manifest.json",
    `/${network}.network.json`,
    "/links.json",
    "/agent-mcp.json",
    "/.well-known/nsdeploy.json",
    "/.well-known/nsdeploy-agent.json",
  ];
  return publicFiles.map((file) => `${file}\n  Access-Control-Allow-Origin: *\n`).join("") +
    "/runtime/sandbox-worker.js\n" +
    "  Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'\n";
}

/**
 * Copies one site into the output folder and swaps the placeholder origins.
 *
 * :param output: The output folder.
 * :param site: The site entry.
 * :param hosts: The real host of each site, by id.
 * :param scheme: "https", or "http" for a local test build.
 */
async function copySite(output, site, hosts, scheme) {
  const source = path.join(ROOT, "sites", site.id);
  const target = path.join(output, site.id);
  await cp(source, target, { recursive: true, filter: (file) => !SKIP.has(path.basename(file)) });
  for (const file of site.rewrite) {
    let contents = await readFile(path.join(target, file), "utf8");
    for (const peer of sites) {
      contents = contents.replaceAll(peer.placeholder, `${scheme}://${hosts[peer.id]}`);
    }
    if (contents.includes(".agentlibrary.example")) {
      throw new Error(`${site.id}/${file} still names a .agentlibrary.example origin`);
    }
    await writeFile(path.join(target, file), contents);
  }
}

/**
 * Rebuilds one copied site's network files, then drops the HOCON source and adds _headers. A site
 * with no network (the landing page) stays as copied.
 *
 * :param output: The output folder.
 * :param site: The site entry.
 * :param skill: The agentify-website skill folder.
 */
async function finishSite(output, site, skill) {
  const target = path.join(output, site.id);
  if (!site.network) {
    return;
  }
  const hocon = path.join(target, `${site.network}.hocon`);
  const builder = path.join(skill, "scripts", "build_network.mjs");
  execFileSync(process.execPath, [builder, hocon, "--manifest", path.join(target, "agent-manifest.json")], { stdio: "inherit" });
  await rm(hocon);
  await writeFile(path.join(target, "_headers"), deploymentHeaders(site.network));
}

const options = parseArgs(process.argv.slice(2));
if (!options) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  const output = path.resolve(options.destination);
  try {
    await mkdir(output);
    for (const site of sites) {
      await copySite(output, site, options.hosts, options.scheme);
    }
    // Slips first: they change each shelf's manifest, which the network build copies into bridge/.
    execFileSync(process.execPath, [
      path.join(ROOT, "scripts", "gen-demo-keys.mjs"),
      "--sites-dir", output,
      ...SIGNERS.flatMap((id) => [`--origin-${id}`, `${options.scheme}://${options.hosts[id]}`]),
      ...options.signArgs,
    ], { stdio: "inherit" });
    for (const site of sites) {
      await finishSite(output, site, options.skill);
      await rename(path.join(output, site.id), path.join(output, options.hosts[site.id]));
    }
    console.log(`Agent Library site roots are ready in ${output}`);
  } catch (error) {
    console.error(`Deployment build failed: ${error.message}`);
    process.exitCode = 1;
  }
}
