import {
  readFile,
  mkdir,
  readdir,
  lstat,
  open,
  rename,
  unlink,
  rm,
} from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { resolve, join, dirname, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { parseArgs } from "./args.js";
import { ConfigError } from "./config.js";
import { AGENT_CLIENTS, MCP_MODES, clientById } from "../shared/agent-clients.js";
import { NUDGE } from "./skill.js";
import { STORED_KEY } from "./key-store.js";

// DP-0036-T09: `agentlinkops agent setup` (Stripe's `stripe agent setup` shape). It detects the
// agent clients on this machine, installs the skill pack at each client's path with digest
// verification, and writes the MCP entry for the view that client should use, from the one
// client table in shared/agent-clients.js. It stores no credential itself: OAuth happens in the
// client, and on a terminal the caller may offer to connect the CLI too (connectCli), which saves
// a pasted key outside the repository. It is idempotent, never overwrites a file it did not write,
// and prints exactly what changed. `agent status` reports what is installed without touching anything.
const USAGE =
  "agent setup [--client ID ...] [--mode managed|readonly|autonomous|all] [--scope project|user] [--origin URL] [--pack DIR] [--skill ID ...] [--recipe ID ...] [--all-skills] [--dry-run] [--json] | agent status [--scope project|user] [--origin URL] [--json] | agent remove [--skill ID ...] [--recipe ID ...] [--scope project|user] [--apply] [--json] | agent recover [--scope project|user] [--apply] [--json]";
export const DEFAULT_ORIGIN = "https://app.agentlinkops.com";
export const SERVER_NAME = "agentlinkops";
function mcpView(url, origin) {
  return Object.values(MCP_MODES).find((view) => url === origin + view);
}
const RECEIPT = ".agentlinkops/agent-setup.json";
const SHARED = Symbol("package siblings");
const SELECTION = Symbol("selected payloads");
const ARTIFACT = Symbol("pack artifact contract");
const CORE_SKILL = "agentlinkops-connect";
const selectionIds = (value, flag) => {
  const ids = value === undefined ? [] : [].concat(value);
  if (ids.some((id) => typeof id !== "string" || !/^[a-z][a-z0-9-]{0,79}$/u.test(id)))
    throw new ConfigError(`--${flag} requires a named ID without traversal.`);
  return [...new Set(ids)];
};
const ignored = (path) =>
  /(^|\/)(?:\._[^/]*|__pycache__|\.DS_Store)(?:\/|$)|\.(?:py[co]|sqlite(?:3)?(?:-[a-z]+)?|bak)$/u.test(
    path,
  );
async function safePath(path) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path.split(/[\\/]/u).includes("..")
  )
    throw new ConfigError(
      "Use a canonical absolute path without parent traversal.",
    );
  let current = resolve(path);
  const components = [];
  while (dirname(current) !== current) {
    components.unshift(current);
    current = dirname(current);
  }
  for (const part of components) {
    let info;
    try {
      info = await lstat(part);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    if (info.isSymbolicLink())
      throw new ConfigError("Symlink installation paths are not supported.");
    if (part !== resolve(path) && !info.isDirectory())
      throw new ConfigError("Installation ancestor is not a directory.");
  }
}
async function bytesAt(path) {
  await safePath(path);
  try {
    const info = await lstat(path);
    if (!info.isFile())
      throw new ConfigError("Installation target is not a regular file.");
    return await readFile(path);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// Where the pack's skills live: beside the packaged CLI (packages/agentlinkops-cli/skills), in
// the assembled plugin, or in this repository's toolkit. The first that exists wins.
export async function locatePack(
  explicit = null,
  from = fileURLToPath(import.meta.url),
) {
  const candidates = explicit
    ? [explicit]
    : [
        join(dirname(from), "..", "skills"),
        join(dirname(from), "..", "dist", "plugin", "agentlinkops", "skills"),
        join(
          dirname(from),
          "..",
          "toolkit",
          "plugin",
          "agentlinkops",
          "skills",
        ),
      ];
  for (const dir of candidates) {
    if (dir.split(/[\\/]/u).includes(".."))
      throw new ConfigError("Package path must not contain parent traversal.");
    await safePath(resolve(dir));
    const entries = await readdir(dir, { withFileTypes: true }).catch(
      () => null,
    );
    if (entries?.some((e) => e.isDirectory())) return resolve(dir);
  }
  throw new ConfigError(
    explicit
      ? `No skills found under ${explicit}.`
      : "No skill pack found beside this CLI; pass --pack DIR or install the agentlinkops package.",
  );
}

async function walk(dir, base = dir) {
  const out = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name),
  )) {
    const full = join(dir, entry.name);
    if (ignored(relative(base, full).replaceAll("\\", "/"))) continue;
    if (entry.isSymbolicLink())
      throw new ConfigError("Package source contains a symlink.");
    if (entry.isDirectory()) out.push(...(await walk(full, base)));
    else if (entry.isFile()) out.push(relative(base, full));
  }
  return out;
}

// The pack as {skillName: {relPath: {bytes, digest}}}; only directories with a SKILL.md count.
export async function readPack(dir) {
  dir = resolve(dir);
  await safePath(dir);
  const skills = {};
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.some((e) => e.isSymbolicLink() && !ignored(e.name)))
    throw new ConfigError("Package source contains a symlink.");
  for (const entry of entries
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const root = join(dir, entry.name);
    if (ignored(entry.name)) continue;
    if (!(await bytesAt(join(root, "SKILL.md")))) continue;
    const files = {};
    for (const rel of await walk(root)) {
      const bytes = await readFile(join(root, rel));
      files[rel] = { bytes, digest: sha256(bytes) };
    }
    skills[entry.name] = files;
  }
  if (!Object.keys(skills).length)
    throw new ConfigError(`No skills with a SKILL.md under ${dir}.`);
  const siblings = {};
  for (const name of ["scripts", "references", "templates"]) {
    const path = join(dir, "..", name);
    await safePath(path);
    const info = await lstat(path).catch((e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (!info) continue;
    if (!info.isDirectory())
      throw new ConfigError("Shared package dependency must be a directory.");
    for (const rel of await walk(path)) {
      const bytes = await readFile(join(path, rel));
      siblings[`${name}/${rel}`] = { bytes, digest: sha256(bytes) };
    }
  }
  const files = [
    ...Object.values(skills).flatMap(Object.values),
    ...Object.values(siblings),
  ];
  if (
    files.length > 10000 ||
    files.reduce((n, f) => n + f.bytes.length, 0) > 32 * 1024 * 1024
  )
    throw new ConfigError(
      "Skill package exceeds the 10000-file/32MiB install bound.",
    );
  Object.defineProperty(skills, SHARED, { value: siblings });
  await safePath(join(dir, "..", "PACK-ARTIFACT.json"));
  await safePath(join(dir, "..", "PACKS.json"));
  const artifactBytes = await bytesAt(join(dir, "..", "PACK-ARTIFACT.json"));
  const contractBytes = await bytesAt(join(dir, "..", "PACKS.json"));
  if (artifactBytes || contractBytes) {
    let artifact, contract;
    try {
      contract = JSON.parse(contractBytes);
      // The maintained source tree has PACKS but no generated artifact receipt.
      // Its explicit default still uses additive product selection; missing
      // generated metadata must not restore the old prune-everything mode.
      artifact = artifactBytes ? JSON.parse(artifactBytes) : {
        schemaVersion:1,pack:contract.defaultPack,skills:contract.packs?.[contract.defaultPack]?.skills,
        defaultCliSkills:contract.packs?.[contract.defaultPack]?.defaultCliSkills,
        mcp:contract.packs?.[contract.defaultPack]?.mcp,contractSha256:sha256(JSON.stringify(contract)),
        selectionSource:'maintained manifest; no generated artifact qualification',
      };
    } catch { throw new ConfigError("The selected pack metadata is unavailable or invalid."); }
    const selected = contract?.packs?.[artifact?.pack];
    if (!artifact || artifact.schemaVersion !== 1 || contract?.schemaVersion !== 1 || !["product", "content", "seo"].includes(artifact.pack)
        || !selected || selected.sourcePolicy !== (artifact.pack === "product" ? "maintained-product-source" : "reviewed-portable-source")
        || artifact.contractSha256 !== sha256(JSON.stringify(contract))
        || !Array.isArray(artifact.skills) || !Array.isArray(artifact.defaultCliSkills)
        || !isDeepStrictEqual(artifact.skills, selected.skills) || !isDeepStrictEqual([...artifact.skills].sort(), Object.keys(skills).sort())
        || !isDeepStrictEqual(artifact.defaultCliSkills, selected.defaultCliSkills) || artifact.mcp !== selected.mcp
        || artifact.mcp !== (artifact.pack === "product")
        || !isDeepStrictEqual(artifact.defaultCliSkills, artifact.pack === "product" ? [CORE_SKILL] : [])
        || artifact.defaultCliSkills.some(id => !Object.hasOwn(skills,id))
        || artifact.skills.some(id => contract.dependencies?.[id]?.unresolved?.length))
      throw new ConfigError("The selected pack metadata disagrees with its files or source hold.");
    Object.defineProperty(skills, ARTIFACT, {value:artifact});
  }
  return skills;
}

// Selection is additive: a core upgrade does not uninstall earlier opt-in payloads.
// Explicit full-pack installation retains the legacy complete-pack upgrade behavior.
export function selectPack(pack, { skills = [], recipes = [], all = false } = {}) {
  if (all && (skills.length || recipes.length))
    throw new ConfigError("Choose --all-skills or named --skill/--recipe selections.");
  const artifact = pack[ARTIFACT], connects = artifact?.mcp !== false;
  if (connects && (!Object.hasOwn(pack, CORE_SKILL) || !pack[CORE_SKILL]["SKILL.md"]?.bytes.length))
    throw new ConfigError("The core connection skill is missing from the package.");
  if (connects && !pack[CORE_SKILL]["references/agentlinkops.md"]?.bytes.length)
    throw new ConfigError("The core connection reference is missing from the package.");
  if (all) {
    // A new product-only artifact must not prune optional payloads installed by
    // an older mixed bundle. Legacy packs retain their existing explicit mode.
    if (artifact) Object.defineProperty(pack, SELECTION, {value:true});
    return { pack, selection: { mode: "all", skills: Object.keys(pack), recipes: [] } };
  }
  const selected = new Set([...(artifact?.defaultCliSkills ?? [CORE_SKILL]), ...skills]);
  if (!connects && (!selected.size || recipes.length))
    throw new ConfigError("Select optional pack skills with --skill ID or --all-skills; product recipes are a separate selection.");
  const siblings = pack[SHARED] ?? {};
  let catalog = null;
  if (recipes.length) {
    try { catalog = JSON.parse(siblings["references/recipes/catalog.json"]?.bytes.toString("utf8")); }
    catch { throw new ConfigError("The package recipe catalog is unavailable or invalid."); }
    if (catalog?.schemaVersion !== 1 || !Array.isArray(catalog.recipes))
      throw new ConfigError("The package recipe catalog is unavailable or invalid.");
    if (!siblings["references/recipes/command-notes.md"]?.bytes.length)
      throw new ConfigError("The required recipe command notes are missing from the package.");
  }
  const chosenRecipes = recipes.map((id) => {
    const matches = catalog.recipes.filter((row) => row?.id === id);
    const row = matches[0];
    if (matches.length !== 1 || row.path !== `${id}.md` ||
        typeof row.version !== "string" || !/^\d+\.\d+\.\d+$/u.test(row.version) ||
        typeof row.skill !== "string" || !Object.hasOwn(pack, row.skill) ||
        !siblings[`references/recipes/${row.path}`])
      throw new ConfigError(`Unknown or invalid recipe ${id}.`);
    selected.add(row.skill);
    return { id, version: row.version, skill: row.skill };
  });
  for (const id of selected)
    if (!Object.hasOwn(pack, id)) throw new ConfigError(`Unknown skill ${id}.`);
  const result = Object.fromEntries([...selected].map((id) => [id, pack[id]]));
  const support = {};
  // Optional growth skills retain their bundled support dependencies. Recipe bodies
  // are separately selected; the catalog describes availability, not installation.
  if ([...selected].some((id) => id !== CORE_SKILL))
    for (const [name, data] of Object.entries(siblings))
      if (!name.startsWith("references/recipes/")) support[name] = data;
  if (recipes.length) {
    for (const name of ["catalog.json", "command-notes.md", ...recipes.map((id) => `${id}.md`)]) {
      const key = `references/recipes/${name}`;
      if (siblings[key]) support[key] = siblings[key];
    }
  }
  Object.defineProperty(result, SHARED, { value: support });
  Object.defineProperty(result, SELECTION, { value: true });
  if (artifact) Object.defineProperty(result, ARTIFACT, {value:artifact});
  return { pack: result, selection: { mode: "selected", skills: [...selected], recipes: chosenRecipes } };
}

// Targeted removal can operate with a historical receipt and no current package.
// Shared support is retained because other installed skills may still depend on it.
function selectedRemovalPath(path, skills, recipes, cwd, home) {
  return AGENT_CLIENTS.some((client) => {
    const bases = [client.skills.project && join(cwd, client.skills.project), expand(client.skills.user, home)].filter(Boolean);
    return bases.some((base) => skills.some((id) => {
      const rel = relative(join(base, id), path);
      return rel && !rel.startsWith("..") && !isAbsolute(rel);
    }) || recipes.some((id) => path === join(base, "..", "references", "recipes", `${id}.md`)));
  });
}

// Derive dependencies from surviving owned payloads, not the most recent setup
// selection: a later core-only upgrade deliberately retains earlier recipes.
async function assertRemovalDependencies(receipt, operations, skills, cwd, home, scope) {
  if (!skills.length) return;
  const recovery = `Keep required skills, or preview removing each dependent recipe with its associated --skill ID after reconciling customer edits. For an intended complete uninstall, preview agent remove --scope ${scope}, then add --apply; no dependent files or MCP entries were changed.`;
  const deleting = new Set(operations.filter((operation) => operation.bytes === null).map((operation) => operation.path));
  const surviving = [];
  for (const path of Object.keys(receipt.files)) {
    if (deleting.has(path)) continue;
    try {
      await safePath(path);
      if (!(await lstat(path)).isFile()) throw new Error("not a regular payload");
      surviving.push(path);
    } catch (error) {
      if (error.code !== "ENOENT")
        throw new ConfigError(`Cannot inspect surviving installer-owned payloads: an owned path is unsafe, unreadable or not a regular file. ${recovery}`);
    }
  }
  const bases = new Set(AGENT_CLIENTS.flatMap((client) =>
    [client.skills.project && join(cwd, client.skills.project), expand(client.skills.user, home)].filter(Boolean)));
  const dependents = new Set();
  for (const base of bases) {
    if (skills.includes(CORE_SKILL)) {
      for (const path of surviving) {
        const rel = relative(base, path);
        const id = rel.split(/[\\/]/u)[0];
        if (rel && !rel.startsWith("..") && !isAbsolute(rel) && id !== CORE_SKILL)
          dependents.add(`skill ${id} (requires ${CORE_SKILL})`);
      }
    }
    const recipeRoot = join(base, "..", "references", "recipes");
    const recipes = surviving.flatMap((path) => {
      const match = /^([a-z][a-z0-9-]{0,79})\.md$/u.exec(relative(recipeRoot, path));
      return match && match[1] !== "command-notes" ? [match[1]] : [];
    });
    if (!recipes.length) continue;
    if (skills.includes(CORE_SKILL)) {
      for (const id of recipes) dependents.add(`recipe ${id} (requires ${CORE_SKILL})`);
      continue;
    }
    const catalogPath = join(recipeRoot, "catalog.json");
    let catalog;
    try {
      if (!Object.hasOwn(receipt.files, catalogPath)) throw new Error("unowned catalog");
      const catalogBytes = await bytesAt(catalogPath);
      if (!catalogBytes || sha256(catalogBytes) !== receipt.files[catalogPath]) throw new Error("catalog custody changed");
      catalog = JSON.parse(catalogBytes);
      if (catalog?.schemaVersion !== 1 || !Array.isArray(catalog.recipes)) throw new Error("invalid catalog");
    } catch {
      throw new ConfigError(`Cannot determine dependencies of surviving recipes ${recipes.join(", ")}: the owned recipe catalog is missing, edited or invalid. ${recovery}`);
    }
    for (const id of recipes) {
      const matches = catalog.recipes.filter((row) => row?.id === id);
      const row = matches[0];
      if (matches.length !== 1 || row.path !== `${id}.md` || typeof row.skill !== "string" ||
          !/^[a-z][a-z0-9-]{0,79}$/u.test(row.skill))
        throw new ConfigError(`Cannot determine the required skill for surviving recipe ${id}: its owned catalog entry is missing or ambiguous. ${recovery}`);
      if (skills.includes(row.skill)) dependents.add(`recipe ${id} (requires skill ${row.skill}; select --recipe ${id} with --skill ${row.skill})`);
    }
  }
  if (skills.includes(CORE_SKILL) && Object.keys(receipt.mcp ?? {}).length)
    dependents.add("retained MCP connection ownership");
  if (dependents.size)
    throw new ConfigError(`Removal would leave surviving dependents or MCP connection ownership: ${[...dependents].sort().join("; ")}. ${recovery}`);
}

const expand = (path, home) =>
  path.startsWith("~/") ? join(home, path.slice(2)) : path;
const exists = async (path) => !!(await lstat(path).catch(() => null));

export async function detectClients(home, only = null) {
  const found = [];
  for (const client of AGENT_CLIENTS) {
    if (only && !only.includes(client.id)) continue;
    const detected = only?.includes(client.id)
      ? true
      : (
          await Promise.all(client.detect.map((p) => exists(expand(p, home))))
        ).some(Boolean);
    if (detected) found.push(client);
  }
  return found;
}

// MCP entry writers per format. JSON files are merged under mcpServers; TOML gets a table
// appended when absent; YAML clients get the snippet printed, never an edit of a config we do
// not own. Every writer returns {file, action, entry} with action in written | unchanged |
// conflict | printed.
function mcpEntry(client, url) {
  switch (client.mcp.format) {
    case "mcpServers-json":
      return client.id === "claude-code" ? { type: "http", url } : { url };
    case "mcpServers-httpUrl":
      return { httpUrl: url };
    default:
      return { url };
  }
}
export async function planMcp(client, { cwd, home, origin, scope, mode, receipt }) {
  const file = configFile(client, cwd, home, scope);
  const owned = receipt?.mcp?.[file];
  const selected = mode ?? receipt?.manualModes?.[client.id];
  const url = origin + (MCP_MODES[selected] ?? mcpView(owned?.url, origin) ?? client.view);
  const entry = mcpEntry(client, url);
  if (client.mcp.format === "yaml-mcp_servers")
    return {
      file,
      action: "printed",
      entry,
      url,
      snippet: `mcp_servers:\n  ${SERVER_NAME}:\n    url: ${url}\n    auth: oauth\n`,
    };
  if (client.id === "claude-code" && scope === "user")
    return {
      file: expand("~/.claude.json", home),
      action: "printed",
      entry,
      url,
      snippet: `claude mcp add --transport http --scope user ${SERVER_NAME} ${url}`,
    };

  const prior = await bytesAt(file);
  const section = inspectMcp(client, prior);
  const conflict = {
    file, action: "conflict", entry, url,
    // Only recognized routes on the caller's origin are safe to echo.
    observedView: mcpView(section?.url, origin) ? section.url : null,
    note: `Cannot safely update ${SERVER_NAME} in ${file}. Check its URL and settings or edit it by hand.`,
  };
  // Changing the mode is not authority to move an installation to a new origin,
  // replace user edits, or take ownership of another workspace's shared config.
  if (!section) return conflict;
  if (owned && !mcpView(owned.url, origin)) return conflict;
  if (owned && !section.insert && section.url !== owned.url) return conflict;
  let text;
  if (section.insert) {
    text = section.insert(entry);
  } else {
    if (!mcpView(section.url, origin)) return conflict;
    if (!mode || section.url === url) return {
      file, action: "unchanged", entry: mcpEntry(client, section.url), url: section.url,
      observedView: section.url, expectedView: url,
    };
    if (!owned) return conflict;
    text = section.replace(url);
  }
  return {
    file, action: "write", entry, url,
    beforeHash: prior === null ? null : sha256(prior),
    text,
  };
}

// Only sections created by this installer are owned. Existing matching entries are
// deliberately not adopted; older receipts without section ownership leave them alone.
function configFile(client, cwd, home, scope) {
  const expanded = expand(client.mcp.file, home);
  return isAbsolute(expanded)
    ? expanded
    : join(
        client.mcp.scope === "user" || scope === "user" ? home : cwd,
        expanded,
      );
}
function validMcpOwnership(path, record, cwd, home, scope) {
  const client = clientById(record?.client);
  let origin;
  try {
    origin = new URL(record.url).origin;
  } catch {
    return false;
  }
  return (
    client && !(client.id === "claude-code" && scope === "user") &&
    record.format === client.mcp.format &&
    path === configFile(client, cwd, home, scope) &&
    ["mcpServers-json", "mcpServers-httpUrl", "toml-mcp_servers"].includes(
      record.format,
    ) &&
    /^https?:\/\//u.test(origin) && !!mcpView(record.url, origin)
  );
}

// Setup, status, mode changes and removal share one parser. Only edit the
// exact URL token of a recognized, installer-owned entry. Never reserialize
// another client's settings, which may include integers outside JS precision.
function inspectMcp(client, prior) {
  const text = prior?.toString("utf8") ?? "";
  if (prior && !Buffer.from(text).equals(prior)) return null;
  if (client.mcp.format === "toml-mcp_servers") return inspectTomlMcp(text);
  if (prior === null) return {
    insert: (entry) => JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2) + "\n",
  };
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    return null;
  }
  return inspectJsonMcp(client, text, config);
}

function inspectTomlMcp(text) {
  const header = `[mcp_servers.${SERVER_NAME}]`;
  // Multiline strings, dotted assignments, quoted/nested/duplicate sections
  // and inline tables are outside the small TOML subset written here.
  if (text.includes('"""') || text.includes("'''")) return null;
  const lines = text.split(/(?<=\n)/u);
  const matches = [];
  for (const [index, line] of lines.entries()) {
    // Escaped keys can spell the same server name without a literal match.
    if (/^\s*[^#=]*\\[uU][0-9a-fA-F]{4}/u.test(line)) return null;
    if (/^\s*\[.*mcp_servers.*agentlinkops(?![a-zA-Z0-9_-])/u.test(line))
      matches.push(index);
    if (/^\s*["']?mcp_servers["']?\s*(?:=|\.\s*["']?agentlinkops(?![a-zA-Z0-9_-]))/u.test(line) ||
        /^\s*["']?agentlinkops["']?\s*[.=]/u.test(line)) return null;
  }
  if (!matches.length) return {
    insert: ({ url }) => `${text.length && !text.endsWith("\n") ? text + "\n" : text}\n${header}\nurl = "${url}"\n`,
  };
  if (matches.length !== 1) return null;
  const start = matches[0];
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/u.test(lines[end])) end++;
  const section = lines.slice(start, end).join("");
  const prefix = header + '\nurl = "';
  const body = section.trimEnd();
  if (!body.startsWith(prefix) || !body.endsWith('"')) return null;
  const url = body.slice(prefix.length, -1);
  if (!url || /[\r\n"\\]/u.test(url)) return null;
  const before = lines.slice(0, start).join(""), after = lines.slice(end).join("");
  return {
    url,
    replace: (next) => before + prefix + next + section.slice(prefix.length + url.length) + after,
    remove: () => before + after,
  };
}

// Locate the owned JSON property without serializing foreign fields (including
// large numbers, duplicate foreign keys, whitespace and their exact bytes).
function inspectJsonMcp(client, text, config) {
  const tokens = [
    ...text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:]+/gu),
  ].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
  function members(index) {
    if (tokens[index]?.text !== "{") return null;
    const result = [];
    let i = index + 1;
    while (tokens[i].text !== "}") {
      const key = tokens[i],
        valueIndex = i + 2;
      i = valueIndex;
      if (["{", "["].includes(tokens[i].text)) {
        let depth = 0;
        do {
          if (["{", "["].includes(tokens[i].text)) depth++;
          if (["}", "]"].includes(tokens[i].text)) depth--;
          i++;
        } while (depth);
      } else i++;
      result.push({
        name: JSON.parse(key.text),
        start: key.start,
        end: tokens[i - 1].end,
        valueIndex,
      });
      if (tokens[i].text === ",") i++;
    }
    return result;
  }
  function insertion(at, fields, root) {
    const end = fields.at(-1)?.end ?? tokens[at].end;
    const prefix = (fields.length ? "," : "") + (root ? '"mcpServers":{' : "");
    return {
      insert: (entry) => text.slice(0, end) + prefix +
        `"${SERVER_NAME}":${JSON.stringify(entry)}` + (root ? "}" : "") + text.slice(end),
    };
  }
  const root = members(0);
  if (!root) return null;
  const roots = root.filter((m) => m.name === "mcpServers");
  if (!roots.length) return insertion(0, root, true);
  if (roots.length !== 1) return null;
  const servers = members(roots[0].valueIndex);
  if (!servers) return null;
  const owned = servers.filter((m) => m.name === SERVER_NAME);
  if (!owned.length) return insertion(roots[0].valueIndex, servers, false);
  if (owned.length !== 1) return null;
  const fields = members(owned[0].valueIndex);
  if (!fields || new Set(fields.map((m) => m.name)).size !== fields.length)
    return null;
  const current = config.mcpServers[SERVER_NAME];
  const key = client.mcp.format === "mcpServers-httpUrl" ? "httpUrl" : "url";
  const url = current[key];
  if (typeof url !== "string" || !isDeepStrictEqual(current, mcpEntry(client, url)))
    return null;
  const token = tokens[fields.find((m) => m.name === key).valueIndex];
  const at = servers.indexOf(owned[0]);
  const start =
    at === servers.length - 1 && at > 0 ? servers[at - 1].end : owned[0].start;
  const end = at < servers.length - 1 ? servers[at + 1].start : owned[0].end;
  return {
    url,
    replace: (next) => text.slice(0, token.start) + JSON.stringify(next) + text.slice(token.end),
    remove: () => text.slice(0, start) + text.slice(end),
  };
}

async function planMcpRemoval(path, record) {
  const before = await bytesAt(path);
  if (before === null) return { absent: true };
  const section = inspectMcp(clientById(record.client), before);
  if (section?.insert) return { absent: true };
  if (!section || section.url !== record.url) return { preserved: true };
  return {
    operation: { path, bytes: Buffer.from(section.remove()), expected: sha256(before) },
  };
}

// Skill installation plan for one client: per file, install | unchanged | conflict.
export async function planSkills(client, pack, { cwd, home, scope, receipt }) {
  const base =
    scope === "user" || !client.skills.project
      ? client.skills.user
      : client.skills.project;
  const root = expand(base, home);
  const dir = isAbsolute(root) ? root : join(cwd, root);
  const plan = {
    dir,
    install: [],
    unchanged: [],
    conflicts: [],
    desired: [],
    roots: pack[SELECTION] ? Object.keys(pack).map((name) => join(dir, name)) : [
      dir,
      ...["scripts", "references", "templates"].map((name) =>
        join(dir, "..", name),
      ),
    ],
  };
  const entries = [];
  for (const [name, files] of Object.entries(pack))
    for (const [rel, data] of Object.entries(files))
      entries.push({ target: join(dir, name, rel), ...data });
  for (const [rel, data] of Object.entries(pack[SHARED] ?? {}))
    entries.push({ target: join(dir, "..", rel), ...data });
  plan.desired = entries.map((e) => e.target);
  for (const { target, digest, bytes } of entries) {
    const existing = await bytesAt(target),
      before = existing === null ? null : sha256(existing);
    if (before === digest) {
      plan.unchanged.push(target);
      continue;
    }
    if (existing === null || receipt?.files?.[target] === before)
      plan.install.push({
        target,
        digest,
        bytes,
        before,
        replaces: receipt?.files?.[target],
      });
    else
      plan.conflicts.push({
        target,
        note: "Existing file differs from the last installed digest or is not owned; customer content was left untouched.",
      });
  }
  return plan;
}

function locations(cwd, home, scope) {
  const base = scope === "user" ? home : cwd;
  return {
    receipt: join(
      base,
      scope === "user" ? ".agentlinkops/agent-setup-user.json" : RECEIPT,
    ),
    // Rollback data includes entire config files with unrelated settings and
    // possibly credentials. Never stage those bytes in the project.
    journal: join(home, ".agentlinkops", scope === "user"
      ? "agent-setup-user.journal.json"
      : `agent-setup-project-${sha256(cwd)}.journal.json`),
    legacy: scope === "project" ? join(cwd, ".agentlinkops/agent-setup-project.journal.json") : null,
    lock: join(base, `.agentlinkops/agent-setup-${scope}.lock`),
  };
}
function allowedPath(path, cwd, home, receiptPath, controls = true) {
  if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path)
    return false;
  if (path === receiptPath) return controls;
  for (const client of AGENT_CLIENTS) {
    for (const base of [
      client.skills.project ? join(cwd, client.skills.project) : null,
      expand(client.skills.user, home),
    ].filter(Boolean)) {
      const rel = relative(base, path);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return true;
      for (const sibling of ["scripts", "references", "templates"]) {
        const r = relative(join(base, "..", sibling), path);
        if (r && !r.startsWith("..") && !isAbsolute(r)) return true;
      }
    }
    const config = client.mcp.file.startsWith("~/")
      ? expand(client.mcp.file, home)
      : join(cwd, client.mcp.file);
    if (controls && (path === config || path === join(home, client.mcp.file)))
      return true;
  }
  return false;
}
function readReceipt(bytes, path, cwd, home, scope) {
  if (bytes === null) return null;
  let value;
  try {
    value = JSON.parse(bytes);
  } catch {
    throw new ConfigError(
      "Installer receipt is invalid JSON; inspect it without overwriting.",
    );
  }
  if (
    !value ||
    !value.files ||
    typeof value.files !== "object" ||
    Array.isArray(value.files) ||
    Object.entries(value.files).some(
      ([p, d]) =>
        !allowedPath(p, cwd, home, path, false) ||
        typeof d !== "string" ||
        !/^[a-f0-9]{64}$/u.test(d),
    )
  )
    throw new ConfigError("Installer ownership receipt is invalid.");
  if (
    value.mcp !== undefined &&
    (!value.mcp ||
      typeof value.mcp !== "object" ||
      Array.isArray(value.mcp) ||
      value.scope !== scope ||
      Object.entries(value.mcp).some(
        ([p, r]) => !validMcpOwnership(p, r, cwd, home, scope),
      ))
  )
    throw new ConfigError("Installer MCP ownership receipt is invalid.");
  if (value.manualModes !== undefined &&
      (!value.manualModes || typeof value.manualModes !== "object" ||
       Array.isArray(value.manualModes) || value.scope !== scope ||
       Object.entries(value.manualModes).some(([id, mode]) =>
         !(id === "hermes" || (id === "claude-code" && scope === "user")) ||
         typeof mode !== "string" || !Object.hasOwn(MCP_MODES, mode))))
    throw new ConfigError("Installer manual MCP mode receipt is invalid.");
  return value;
}
async function syncDirectory(path) {
  let handle;
  try {
    handle = await open(path, "r");
    await handle.sync();
  } catch (error) {
    // Some platforms/filesystems do not support directory handles/fsync.
    if (
      ![
        "EINVAL",
        "ENOTSUP",
        "EISDIR",
        "EBADF",
        ...(process.platform === "win32" ? ["EPERM", "EACCES"] : []),
      ].includes(error.code)
    )
      throw error;
  } finally {
    await handle?.close();
  }
}
async function durableMkdir(path) {
  const first = await mkdir(path, { recursive: true });
  if (first) {
    const boundary = dirname(first);
    for (let current = path; ; current = dirname(current)) {
      await syncDirectory(current);
      if (current === boundary || current === dirname(current)) break;
    }
  }
}
async function durableUnlink(path) {
  await unlink(path);
  await syncDirectory(dirname(path));
}
async function atomicWrite(path, bytes) {
  await safePath(path);
  await durableMkdir(dirname(path));
  const temporary = `${path}.agentlinkops-${crypto.randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
    await syncDirectory(dirname(path));
  } finally {
    await rm(temporary, { force: true });
  }
}
async function transaction(paths, operations, { cwd, home, afterOperation }) {
  await safePath(paths.lock);
  await durableMkdir(dirname(paths.lock));
  let lock;
  try {
    lock = await open(paths.lock, "wx", 0o600);
  } catch (e) {
    if (e.code === "EEXIST")
      throw new ConfigError(
        "Installer lock exists; inspect or recover the interrupted operation.",
      );
    throw e;
  }
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid }));
    await lock.sync();
    if (await bytesAt(paths.journal) || (paths.legacy && await bytesAt(paths.legacy)))
      throw new ConfigError(
        "An interrupted installer transaction exists; recover first.",
      );
    const entries = [];
    for (const op of operations) {
      if (!allowedPath(op.path, cwd, home, paths.receipt))
        throw new ConfigError("Unsafe planned installer target.");
      const before = await bytesAt(op.path);
      if ((before === null ? null : sha256(before)) !== op.expected)
        throw new ConfigError(
          "Installation target changed after planning; retry.",
        );
      entries.push({
        path: op.path,
        before: before?.toString("base64") ?? null,
        after: op.bytes?.toString("base64") ?? null,
        beforeHash: before === null ? null : sha256(before),
        afterHash: op.bytes === null ? null : sha256(op.bytes),
      });
    }
    const journal = { schema: 1, receipt: paths.receipt, entries };
    await atomicWrite(paths.journal, Buffer.from(JSON.stringify(journal)));
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i],
        current = await bytesAt(e.path);
      if ((current === null ? null : sha256(current)) !== e.beforeHash)
        throw new ConfigError(
          "Installation target changed during apply; recover before retrying.",
        );
      if (e.after === null) await durableUnlink(e.path);
      else await atomicWrite(e.path, Buffer.from(e.after, "base64"));
      await afterOperation?.(i);
    }
    await durableUnlink(paths.journal);
  } finally {
    await lock.close();
    await rm(paths.lock, { force: true });
  }
}
async function recover(paths, { cwd, home, apply }) {
  const lock = await bytesAt(paths.lock);
  if (lock) {
    let pid;
    try {
      pid = JSON.parse(lock).pid;
    } catch {
      throw new ConfigError("Invalid installer lock.");
    }
    if (!Number.isInteger(pid) || pid < 1)
      throw new ConfigError("Invalid installer lock.");
    try {
      process.kill(pid, 0);
      throw new ConfigError("Installer process is still running.");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
  }
  const bytes = await bytesAt(paths.journal);
  if (!bytes)
    throw new ConfigError(
      "No recovery journal; inspect any stale lock manually.",
    );
  let j;
  try {
    j = JSON.parse(bytes);
  } catch {
    throw new ConfigError("Invalid recovery journal.");
  }
  if (
    j.schema !== 1 ||
    j.receipt !== paths.receipt ||
    !Array.isArray(j.entries) ||
    j.entries.length > 20000
  )
    throw new ConfigError("Invalid recovery journal.");
  const seen = new Set();
  for (const e of j.entries) {
    if (!allowedPath(e.path, cwd, home, paths.receipt) || seen.has(e.path))
      throw new ConfigError("Unsafe recovery target.");
    seen.add(e.path);
    for (const key of ["before", "after"]) {
      const bytes =
        e[key] === null
          ? null
          : typeof e[key] === "string"
            ? Buffer.from(e[key], "base64")
            : undefined;
      if (
        bytes === undefined ||
        (bytes === null ? null : sha256(bytes)) !== e[`${key}Hash`]
      )
        throw new ConfigError("Corrupt installer recovery backup.");
    }
    const current = await bytesAt(e.path),
      hash = current === null ? null : sha256(current);
    if (hash !== e.beforeHash && hash !== e.afterHash)
      throw new ConfigError(
        "Customer edits conflict with recovery; no rollback performed.",
      );
  }
  if (apply) {
    if (lock) await rm(paths.lock, { force: true });
    const handle = await open(paths.lock, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid }));
      for (const e of [...j.entries].reverse()) {
        const current = await bytesAt(e.path),
          hash = current === null ? null : sha256(current);
        if (hash !== e.beforeHash && hash !== e.afterHash)
          throw new ConfigError("Customer edits conflict with recovery.");
        if (e.before === null) {
          if (current !== null) await durableUnlink(e.path);
        } else await atomicWrite(e.path, Buffer.from(e.before, "base64"));
      }
      await durableUnlink(paths.journal);
    } finally {
      await handle.close();
      await rm(paths.lock, { force: true });
    }
  }
  return {
    status: apply ? "recovered" : "preview",
    operations: j.entries.length,
  };
}

export async function agentMain(
  argv,
  {
    cwd = process.cwd(),
    home = homedir(),
    env = process.env,
    out = console.log,
    err = console.error,
    isTTY = process.stdout.isTTY === true,
    packDir = null,
    now = () => new Date().toISOString(),
    afterOperation,
    connectCli = null,
  } = {},
) {
  const args = parseArgs(argv, ["client", "skill", "recipe"]);
  const [command, sub] = args._;
  if (
    command !== "agent" ||
    !["setup", "status", "remove", "recover"].includes(sub) ||
    args._.length !== 2
  )
    throw new ConfigError(USAGE);
  const allowed =
    sub === "setup"
      ? ["_", "client", "scope", "mode", "origin", "pack", "skill", "recipe", "all-skills", "dry-run", "json"]
      : sub === "remove"
        ? ["_", "scope", "apply", "skill", "recipe", "json"]
        : sub === "recover" ? ["_", "scope", "apply", "json"]
        : ["_", "scope", "origin", "json"];
  if (Object.keys(args).some((k) => !allowed.includes(k)))
    throw new ConfigError(USAGE);
  // parseArgs keeps only the last scalar. Reject ambiguous flags before any
  // file access so a malformed preview cannot fall through to installation.
  for (const key of ["dry-run", "all-skills", "apply", "json"]) {
    if (args[key] === undefined) continue;
    const flag = "--" + key;
    if (args[key] !== true ||
        argv.filter((arg) => arg === flag || arg.startsWith(flag + "=")).length !== 1)
      throw new ConfigError(`${flag} is a boolean flag. Use it once without a value.`);
  }
  const mode = args.mode;
  if (mode !== undefined && (
    typeof mode !== "string" || !Object.hasOwn(MCP_MODES, mode) ||
    argv.filter((arg) => /^--mode(?:=|$)/u.test(arg)).length !== 1
  )) throw new ConfigError("--mode requires one of managed, readonly, autonomous or all.");
  const skillIds = selectionIds(args.skill, "skill");
  const recipeIds = selectionIds(args.recipe, "recipe");
  const json = args.json === true || !isTTY;
  const scope = args.scope ?? "project";
  if (!["project", "user"].includes(scope))
    throw new ConfigError("--scope is project or user");
  const suppliedOrigin = args.origin ?? env.AGENTLINKOPS_API_URL ?? env.LINKTRAIL_API_URL ?? DEFAULT_ORIGIN;
  let origin;
  try {
    if (typeof suppliedOrigin !== "string" || /[\u0000-\u0020\u007f"'\\@]/u.test(suppliedOrigin))
      throw new Error("invalid origin");
    const parsed = new URL(suppliedOrigin);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/" ||
        (suppliedOrigin !== parsed.origin && suppliedOrigin !== `${parsed.origin}/`))
      throw new Error("invalid origin");
    origin = parsed.origin;
  } catch {
    throw new ConfigError("--origin must be a canonical https origin without credentials, controls or a path.");
  }
  const only = args.client ? [].concat(args.client) : null;
  for (const id of only ?? [])
    if (!clientById(id))
      throw new ConfigError(
        `Unknown client ${id}. Clients: ${AGENT_CLIENTS.map((c) => c.id).join(", ")}.`,
      );
  if ([cwd, home].some((p) => p.split(/[\\/]/u).includes("..")))
    throw new ConfigError(
      "Installation roots must not contain parent traversal.",
    );
  cwd = resolve(cwd);
  home = resolve(home);
  await safePath(cwd);
  await safePath(home);
  const paths = locations(cwd, home, scope);
  if (sub !== "status" && paths.legacy && await bytesAt(paths.legacy)) {
    if (sub !== "recover")
      throw new ConfigError("An interrupted installer transaction exists; recover first.");
    if (await bytesAt(paths.journal))
      throw new ConfigError("Multiple recovery journals found. Inspect both before recovery.");
    paths.journal = paths.legacy;
  }
  if (sub === "recover") {
    const report = await recover(paths, {
      cwd,
      home,
      apply: args.apply === true,
    });
    out(JSON.stringify(report, null, 2));
    return 0;
  }
  const receiptBytes = await bytesAt(paths.receipt);
  const receipt = readReceipt(receiptBytes, paths.receipt, cwd, home, scope);
  const receiptHash = receiptBytes === null ? null : sha256(receiptBytes);
  if (sub === "remove") {
    const targeted = skillIds.length > 0 || recipeIds.length > 0;
    const operations = [], preserved = [], retained = [];
    for (const id of [...skillIds, ...recipeIds]) {
      const found = Object.keys(receipt?.files ?? {}).some((path) => selectedRemovalPath(path,
        skillIds.includes(id) ? [id] : [], recipeIds.includes(id) ? [id] : [], cwd, home));
      if (!found) throw new ConfigError(`Selection ${id} is not owned by this installation.`);
    }
    for (const [path, digest] of Object.entries(receipt?.files ?? {})) {
      if (targeted && !selectedRemovalPath(path, skillIds, recipeIds, cwd, home)) {
        retained.push(path);
        continue;
      }
      const bytes = await bytesAt(path);
      if (bytes === null) continue;
      if (sha256(bytes) !== digest) {
        preserved.push(path);
        continue;
      }
      operations.push({ path, bytes: null, expected: digest });
    }
    if (targeted) await assertRemovalDependencies(receipt, operations, skillIds, cwd, home, scope);
    const remainingMcp = { ...(receipt?.mcp ?? {}) };
    const configurations = [];
    for (const [path, record] of Object.entries(targeted ? {} : remainingMcp)) {
      const planned = await planMcpRemoval(path, record);
      if (planned.preserved) {
        preserved.push(path);
        continue;
      }
      delete remainingMcp[path];
      if (planned.operation) {
        operations.push(planned.operation);
        configurations.push(path);
      }
    }
    const remaining = Object.fromEntries(
      Object.entries(receipt?.files ?? {}).filter(([p]) =>
        preserved.includes(p) || retained.includes(p),
      ),
    );
    if (receipt) {
      operations.push({
        path: paths.receipt,
        bytes:
          Object.keys(remaining).length || Object.keys(remainingMcp).length
            ? Buffer.from(
                JSON.stringify(
                  { ...receipt, files: remaining, mcp: remainingMcp },
                  null,
                  2,
                ) + "\n",
              )
            : null,
        expected: receiptHash,
      });
    }
    if (args.apply === true && operations.length)
      await transaction(paths, operations, { cwd, home, afterOperation });
    out(
      JSON.stringify(
        {
          status: args.apply === true ? "removed" : "preview",
          removed: operations
            .filter((o) => o.path !== paths.receipt && o.bytes === null)
            .map((o) => o.path),
          preserved,
          retained,
          configurations,
        },
        null,
        2,
      ),
    );
    return preserved.length ? 1 : 0;
  }
  if (sub === "setup" && (await bytesAt(paths.journal)))
    throw new ConfigError(
      "An interrupted installer transaction exists; recover first.",
    );

  if (sub === "status") {
    // A forced project install can exist without a home detection marker.
    const known = new Set((await detectClients(home)).map((c) => c.id));
    for (const record of Object.values(receipt?.mcp ?? {})) known.add(record.client);
    for (const id of Object.keys(receipt?.manualModes ?? {})) known.add(id);
    const clients = AGENT_CLIENTS.filter((c) => known.has(c.id));
    const report = { origin, clients: [] };
    for (const client of clients) {
      const mcp = await planMcp(client, { cwd, home, origin, scope, receipt });
      report.clients.push({
        id: client.id,
        name: client.name,
        view: mcp.observedView ?? null,
        expectedView: mcp.expectedView ?? mcp.url,
        mcp: {
          file: mcp.file,
          state:
            mcp.action === "unchanged"
              ? "configured"
              : mcp.action === "conflict"
                ? "different"
                : mcp.action === "printed" ? "manual" : "absent",
        },
      });
    }
    report.receipt = receipt
      ? {
          installedAt: receipt.installedAt,
          files: Object.keys(receipt.files).length,
          ...(receipt.lastSetupSelection ? { lastSetupSelection: receipt.lastSetupSelection } : {}),
        }
      : null;
    out(json ? JSON.stringify(report, null, 2) : renderStatus(report));
    return 0;
  }

  const { pack, selection } = selectPack(await readPack(await locatePack(args.pack ?? packDir)), {
    skills: skillIds, recipes: recipeIds, all: args["all-skills"] === true,
  });
  if (mode && pack[ARTIFACT]?.mcp === false)
    throw new ConfigError("--mode requires a pack with MCP setup.");
  const clients = await detectClients(home, only);
  const report = {
    origin,
    scope,
    selection,
    dryRun: args["dry-run"] === true,
    clients: [],
    next: [],
  };
  if (!clients.length) {
    report.next.push(
      `No agent client detected. Pass --client with one of ${AGENT_CLIENTS.map((c) => c.id).join(", ")}.`,
    );
    out(json ? JSON.stringify(report, null, 2) : report.next.join("\n"));
    return 2;
  }
  const ownedFiles = { ...(receipt?.files ?? {}) },
    operations = new Map();
  // Printed choices are preferences only. They never grant section ownership.
  const manualModes = { ...(receipt?.manualModes ?? {}) };
  const ownedMcp = { ...(receipt?.mcp ?? {}) },
    desired = new Set(),
    selectedRoots = new Set();
  for (const client of clients) {
    const skills = await planSkills(client, pack, {
      cwd,
      home,
      scope,
      receipt,
    });
    const mcp = pack[ARTIFACT]?.mcp === false
      ? {action:"not selected",file:null,url:null}
      : await planMcp(client, { cwd, home, origin, scope, mode, receipt });
    const entry = {
      id: client.id,
      name: client.name,
      view: mcp.url,
      ...(mcp.url === origin + client.view ? { reason: client.reason } : {}),
      skills: {
        dir: skills.dir,
        installed: [],
        unchanged: skills.unchanged.length,
        conflicts: skills.conflicts,
      },
      mcp: {
        file: mcp.file,
        action: mcp.action,
        ...(mcp.note ? { note: mcp.note } : {}),
        ...(mcp.snippet ? { snippet: mcp.snippet } : {}),
      },
    };
    // Autodetection is a convenience, not one shared permission boundary. Leave a
    // conflicting client's files and receipt ownership alone while installing
    // independent clients. An explicit multi-client selection remains atomic.
    if (!only && (skills.conflicts.length || mcp.action === "conflict")) {
      entry.skipped = true;
      if (mcp.action === "write") entry.mcp.action = "not applied";
      if (mcp.action === "conflict") report.next.push(`${client.name}: ${mcp.note}`);
      for (const c of skills.conflicts) report.next.push(`${client.name}: ${c.target} ${c.note}`);
      report.clients.push(entry);
      continue;
    }
    for (const path of skills.desired) desired.add(path);
    for (const path of skills.roots) selectedRoots.add(path);
    for (const item of skills.install) {
      operations.set(item.target, {
        path: item.target,
        bytes: item.bytes,
        expected: item.before,
      });
      ownedFiles[item.target] = item.digest;
      entry.skills.installed.push(item.target);
    }
    if (mcp.action === "write") {
      ownedMcp[mcp.file] = {
        client: client.id,
        format: client.mcp.format,
        url: mcp.url,
      };
      operations.set(mcp.file, {
        path: mcp.file,
        bytes: Buffer.from(mcp.text),
        expected: mcp.beforeHash,
      });
      entry.mcp.action = report.dryRun ? "would write" : "planned";
    }
    if (mcp.action === "printed" && mode) manualModes[client.id] = mode;
    if (mcp.action === "printed")
      report.next.push(
        `${client.name}: add the MCP server yourself:\n${mcp.snippet}`,
      );
    if (mcp.action === "conflict")
      report.next.push(`${client.name}: ${mcp.note}`);
    for (const c of skills.conflicts)
      report.next.push(`${client.name}: ${c.target} ${c.note}`);
    report.clients.push(entry);
  }
  report.retainedExisting = Object.keys(receipt?.files ?? {}).filter((path) => !desired.has(path) &&
    ![...selectedRoots].some((root) => { const rel = relative(root, path); return rel && !rel.startsWith("..") && !isAbsolute(rel); }));
  report.pruned = [];
  report.preservedObsolete = [];
  let ownershipChanged = false;
  for (const [path, digest] of Object.entries(ownedFiles)) {
    if (
      desired.has(path) ||
      ![...selectedRoots].some((root) => {
        const rel = relative(root, path);
        return rel && !rel.startsWith("..") && !isAbsolute(rel);
      })
    )
      continue;
    const current = await bytesAt(path);
    if (current !== null && sha256(current) !== digest) {
      report.preservedObsolete.push(path);
      continue;
    }
    delete ownedFiles[path];
    ownershipChanged = true;
    if (current !== null) {
      operations.set(path, { path, bytes: null, expected: digest });
      report.pruned.push(path);
    }
  }
  const conflicts = report.clients.some(
    (c) => c.skills.conflicts.length || c.mcp.action === "conflict",
  );
  const readyClients = report.clients.filter(c => !c.skipped);
  const blocked = conflicts && (Boolean(only) || readyClients.length === 0);
  if (
    !report.dryRun &&
    !blocked &&
    (operations.size || ownershipChanged || !receipt ||
     !isDeepStrictEqual(manualModes, receipt.manualModes ?? {}))
  ) {
    const next = Buffer.from(
      JSON.stringify(
        {
          installedAt: now(),
          origin,
          scope,
          clients: readyClients.map((c) => c.id),
          lastSetupSelection: selection,
          files: ownedFiles,
          mcp: ownedMcp,
          ...(Object.keys(manualModes).length ? { manualModes } : {}),
        },
        null,
        2,
      ) + "\n",
    );
    operations.set(paths.receipt, {
      path: paths.receipt,
      bytes: next,
      expected: receiptHash,
    });
    await transaction(paths, [...operations.values()], {
      cwd,
      home,
      afterOperation,
    });
    for (const c of report.clients)
      if (c.mcp.action === "planned") c.mcp.action = "written";
  }
  if (blocked) {
    report.pruned = [];
    report.next.push(
      "Conflicts prevented all installation writes. Resolve them and retry.",
    );
    for (const c of report.clients) {
      c.skills.installed = [];
      if (c.mcp.action === "planned") c.mcp.action = "not applied";
    }
  }
  if (conflicts && !blocked) report.next.push(
    report.dryRun
      ? "Conflicting clients would be skipped; other clients can be installed."
      : "Conflicting clients were skipped; other clients were installed. Retry a skipped client with --client ID after resolving its conflicts.",
  );
  const connects = pack[ARTIFACT]?.mcp !== false;
  if (!blocked && connects) {
    // Setup is offline. A connected client may already have a grant.
    for (const c of readyClients)
      report.next.push(c.id === "claude-code"
        ? `Claude Code: open it${scope === "project" ? " in this folder" : ""}, run /mcp, select ${SERVER_NAME} and choose Authenticate.`
        : `${c.name}: sign in when it first connects to ${SERVER_NAME}; the client opens the sign-in page.`);
    report.next.push(`If the client returns AGENT_APPROVAL_REQUIRED, review its request in Settings → Integrations → AI tools and API keys at ${origin}/#/access.`);
  }
  const offerCli = connects && !json && !report.dryRun && !blocked && typeof connectCli === "function";
  if (connects) report.next.push(
    `For a chosen hosted task, sign in through the client's MCP OAuth flow. Local supplied-link checks require no AgentLinkOps account; ${offerCli
      ? "this command stores a credential only if you paste a CLI key below."
      : "no credential was stored by this command."}`,
  );
  const cliReady = connects && (["AGENTLINKOPS_API_KEY", "AGENTLINKOPS_TOKEN", "LINKTRAIL_API_KEY", "LINKTRAIL_TOKEN"].some((name) => env[name]) ||
    !!env[STORED_KEY]?.(origin));
  if (connects && !cliReady && !offerCli)
    report.next.push(`To use the agentlinkops CLI too, run \`npx -y agentlinkops connect\` in a terminal and paste an API key from ${origin}/#/access.`);
  if (report.retainedExisting.length)
    report.next.push("Earlier payloads outside this selection were retained. Preview agent remove --skill ID or --recipe ID to remove them explicitly.");
  report.next.push(connects
    ? "Select available product skills or recipes with --skill ID or --recipe ID. --all-skills installs this pack's skills; separate optional packs require --pack DIR."
    : "This optional selection does not configure AgentLinkOps MCP. Use --pack DIR and --skill ID or --all-skills to select its available skills.");
  if (connects) report.next.push(NUDGE);
  out(json ? JSON.stringify(report, null, 2) : renderSetup(report));
  if (offerCli) await connectCli(origin);
  return report.clients.some(
    (c) => c.skills.conflicts.length || c.mcp.action === "conflict",
  )
    ? 1
    : 0;
}

function renderStatus(report) {
  const lines = [`origin ${report.origin}`];
  for (const c of report.clients)
    lines.push(
      `${c.name.padEnd(12)} ${c.mcp.state.padEnd(11)} observed ${c.view ?? "-"}  expected ${c.expectedView}  (${c.mcp.file})`,
    );
  lines.push(
    report.receipt
      ? `receipt: ${report.receipt.files} files installed at ${report.receipt.installedAt}`
      : "No installation receipt. Check access in your agent.",
  );
  return lines.join("\n");
}
function renderSetup(report) {
  const lines = [
    `${report.dryRun ? "plan" : "done"}: origin ${report.origin}, scope ${report.scope}`,
  ];
  for (const c of report.clients) {
    lines.push(`${c.name}: view ${c.view}`);
    lines.push(
      `  skills → ${c.skills.dir}: ${c.skills.installed.length} ${report.dryRun ? "to install" : "installed"}, ${c.skills.unchanged} unchanged${c.skills.conflicts.length ? `, ${c.skills.conflicts.length} conflicts` : ""}`,
    );
    lines.push(`  mcp    → ${c.mcp.file}: ${c.mcp.action}`);
  }
  for (const path of report.pruned ?? [])
    lines.push(
      `  obsolete → ${path}: ${report.dryRun ? "would remove" : "removed"}`,
    );
  for (const path of report.preservedObsolete ?? [])
    lines.push(`  obsolete → ${path}: preserved customer edits`);
  for (const n of report.next) lines.push("", n);
  return lines.join("\n");
}
