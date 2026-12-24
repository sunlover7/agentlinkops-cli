import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadConfig, ConfigError } from './config.js';
import { cloudConnection, DEFAULT_ORIGIN } from './connection.js';
import { createClient, CloudError } from './client.js';
import { parseArgs, requireBareFlag } from './args.js';
import { NUDGE } from './skill.js';
import { CATALOG_COMMANDS, CATALOG_VERSION, CATALOG_TOOLSETS } from './catalog.js';
import { campaignResponses } from '../shared/response-contract.js';
import { oneLiner, resolveCatalogCommand as resolveName } from '../src/tool-views.js';
import { resolveSchemaPath, listAvailablePaths } from '../shared/exec-grammar.js';
import { commandAvailable, disabledCommandArgumentFeature, disabledCommandFeature } from '../shared/release-features.js';

// DP-0036-T05: the CLI's three-level discovery over the cloud catalog — index (`tools`),
// describe (`describe NAME`) and call (`call NAME`). `tools` and `describe` answer from the
// bundled snapshot in cli/catalog.js with no account and no network; `--refresh` reads the
// live catalog instead. Output is JSON whenever stdout is not a terminal or --json is given,
// and structured public errors. JSON preserves the public envelope; terminal rendering can
// supply local guidance when the server has none.
const USAGE = 'tools [TOOLSET] [--json] [--refresh] | describe NAME [--examples] [--output-schema] [--json] [--refresh] | schema NAME [FIELD.PATH] [--json] | call NAME [--args JSON | --file FILE | --set PATH=VALUE ...] [--dry-run] [-y] [--json]';
const NAME = /^[a-z][a-z0-9_]*$/;
// Validate the fields the renderer consumes, independent of the credential
// transport. Keep extension fields and nested JSON Schema keywords intact.
const liveRow = z.looseObject({
  name: z.string().regex(NAME), toolset: z.string().min(1), tier: z.enum(['core','deferred']),
  description: z.string().min(1), scopes: z.array(z.string().min(1)), readOnly: z.boolean(),
  scopeAuthorized: z.boolean().optional(), availability: z.literal('unavailable').optional(),
  aliases: z.array(z.string().regex(NAME)).optional(),
});
const liveDescription = liveRow.extend({
  inputSchema: z.looseObject({
    required: z.array(z.string()).optional(),
    properties: z.record(z.string(), z.looseObject({ enum: z.array(z.unknown()).optional() })).optional(),
  }),
  outputSchema: z.looseObject({}), examples: z.array(z.unknown()).optional(), note: z.string().optional(),
});
const NEXT = {
  TOOL_NOT_FOUND: 'Run `agentlinkops tools` to list commands, or `agentlinkops tools TOOLSET` for one group.',
  FEATURE_UNAVAILABLE: 'Run `agentlinkops tools` for features available in this release.',
  INVALID_INPUT: 'Run `agentlinkops describe NAME` for the exact input schema.',
  SCHEMA_PATH_NOT_FOUND: 'Run `agentlinkops schema NAME` for the top level, or drill a listed child path.',
  INSUFFICIENT_SCOPE: 'This credential lacks a scope the command needs; request it through your connection or a new project-scoped key.',
  NO_CLOUD_ORIGIN: 'Run `agentlinkops connect` or set AGENTLINKOPS_API_URL.',
  INVALID_CLOUD_ORIGIN: 'Cloud commands need an HTTPS origin without a path, for example https://app.agentlinkops.com.',
  NO_TOKEN: 'Run `npx -y agentlinkops connect` once in a terminal and paste an API key from Settings → Integrations → AI tools and API keys. Scripts can set AGENTLINKOPS_API_KEY instead.',
  PROVIDER_NOT_CONFIGURED: 'An operator must enable this supplier admission; retrying does not change it.',
  OWNED_DISCOVERY_NOT_CONFIGURED: 'An operator must configure owned discovery; retrying does not change it.',
  IDEMPOTENCY_CONFLICT: 'Reuse an idempotency key only with identical arguments; choose a new key for a new request.',
};
export const explain = code => NEXT[code] ?? 'Run `agentlinkops describe NAME` and check the arguments, scopes and availability.';

export { resolveName };

const accessFields = command => ({
  ...(typeof command.scopeAuthorized === 'boolean' ? { scopeAuthorized: command.scopeAuthorized } : {}),
  ...(command.availability === 'unavailable' ? { availability: 'unavailable' } : {}),
});
const accessText = c => (c.scopeAuthorized === false ? ' [insufficient scope]' : '') +
  (c.availability === 'unavailable' ? ' [unavailable]' : '');

// The index: grouped by toolset, one line per command, core and write and admission marked.
// Both forms drop per-command summaries when the complete index would exceed its token estimate
// (2,000 for the terminal, 6,000 for JSON); one toolset keeps them, and describe has the rest.
export function renderIndex(commands, { toolset = null, json = false, version = CATALOG_VERSION, refresh = false } = {}) {
  const live = refresh ? ' --refresh' : '';
  const selected = toolset ? commands.filter(c => c.toolset === toolset) : commands;
  if (json) {
    const toolsets = Object.fromEntries([...new Set(selected.map(c => c.toolset))].map(key => [key, CATALOG_TOOLSETS[key] ?? key]));
    const index = summaries => JSON.stringify({ version, count: selected.length, toolsets, defaults: { tier: 'deferred' },
      commands: selected.map(c => ({
        name: c.name, toolset: c.toolset, ...(c.tier === 'deferred' ? {} : { tier: c.tier }),
        readOnly: c.readOnly, ...accessFields(c),
        ...(summaries ? { summary: oneLiner(c.description, 40) } : {}),
        ...(c.admissionGated ? { admission: 'gated' } : {}),
        ...(c.aliases?.length ? { aliases: c.aliases } : {}),
      })),
      next: (summaries ? '' : 'Run `agentlinkops tools TOOLSET' + live + '` for one-line summaries. ') + 'Run `agentlinkops describe NAME' + live + '` for a schema, then `agentlinkops call NAME --args JSON`.' });
    const full = index(true);
    return Math.round(full.length / 3.6) < 6000 ? full : index(false);
  }
  const groups = new Map();
  for (const c of selected) (groups.get(c.toolset) ?? groups.set(c.toolset, []).get(c.toolset)).push(c);
  const lines = [];
  for (const [group, members] of [...groups].sort()) {
    lines.push(CATALOG_TOOLSETS[group] ? `${group}: ${oneLiner(CATALOG_TOOLSETS[group], 44)}` : `${group}:`);
    for (const c of members.sort((a, b) => a.name.localeCompare(b.name))) lines.push(`  ${c.name}${c.tier === 'core' ? ' (core)' : ''}${c.readOnly ? '' : ' [write]'}${c.admissionGated ? ' [admission-gated]' : ''}${accessText(c)}  ${oneLiner(c.description, 22)}`);
    lines.push('');
  }
  lines.push(`${selected.length} commands${toolset ? ` in ${toolset}` : ''}. describe NAME${live} shows the schema. call NAME --args JSON runs it.`);
  const full = lines.join('\n');
  if (Math.round(full.length / 3.6) < 2000) return full;
  return lines.map(line => line.startsWith('  ') ? line.slice(0, line.indexOf('  ', 2)) : line).join('\n');
}

export const CONTACT_RECORD_COMMANDS = new Set(Object.keys(campaignResponses));

function admissionNote(command) {
  if (['get_article_reviews', 'manage_article_review'].includes(command.name))
    return 'Requires contacts and connected article reviews for this website. Uses no supplier credits.';
  if (CONTACT_RECORD_COMMANDS.has(command.name)) {
    return 'Requires the contacts capability. While that capability is off, calls return a configuration error. When it is on, reading and saving stored campaign records does not use supplier admission. verify_prospect and verify_prospects use one source-check unit per newly admitted row.';
  }
  return 'Unavailable until an operator enables its supplier admission; calls return the configuration error.';
}

// One definition: what a describe_tools call returns, printed for a terminal or as JSON.
export function renderDescription(command, requested, { examples = false, outputSchema = false, json = false } = {}) {
  const props = command.inputSchema?.properties ?? {};
  const required = new Set(command.inputSchema?.required ?? []);
  const definition = {
    name: command.name, ...(requested !== command.name ? { requestedAs: requested, note: `${requested} is a retired name; use ${command.name}.` } : {}),
    toolset: command.toolset, tier: command.tier, readOnly: command.readOnly, scopes: command.scopes, description: command.description,
    ...accessFields(command),
    ...(command.admissionGated ? { admission: 'gated', note: admissionNote(command) } : {}),
    ...(command.note ? { note: command.note } : {}),
    ...(command.confirm && command.confirm !== 'none' ? { confirm: command.confirm } : {}),
    inputSchema: command.inputSchema,
    ...(outputSchema ? { outputSchema: command.outputSchema } : {}),
    ...(examples && command.examples?.length ? { examples: command.examples } : {}),
    ...(command.aliases?.length ? { aliases: command.aliases } : {}),
    runWith: `agentlinkops call ${command.name} --args '{...}'`,
  };
  if (json) return JSON.stringify(definition, null, 2);
  const lines = [`${command.name}  (${command.toolset}${command.tier === 'core' ? ', core' : ''}${command.readOnly ? ', read-only' : ', write'})${accessText(command)}`];
  if (definition.note) lines.push(`note: ${definition.note}`);
  lines.push(`scopes: ${command.scopes.join(' ')}`, '', command.description, '', 'parameters:');
  if (!Object.keys(props).length) lines.push('  (none)');
  for (const [key, schema] of Object.entries(props)) {
    const type = schema.enum ? schema.enum.join('|') : schema.type ?? 'any';
    const bounds = [schema.minimum !== undefined ? `min ${schema.minimum}` : null, schema.maximum !== undefined ? `max ${schema.maximum}` : null, schema.maxLength !== undefined ? `≤${schema.maxLength} chars` : null].filter(Boolean).join(', ');
    lines.push(`  ${key}${required.has(key) ? '' : '?'}: ${type}${bounds ? ` (${bounds})` : ''}${schema.description ? `  ${schema.description}` : ''}`);
  }
  if (definition.examples) lines.push('', 'examples:', ...definition.examples.map(e => `  ${JSON.stringify(e)}`));
  if (outputSchema) lines.push('', 'output schema:', JSON.stringify(command.outputSchema, null, 1));
  if (definition.aliases) lines.push('', `also known as: ${definition.aliases.join(', ')}`);
  lines.push('', `run: agentlinkops call ${command.name} --args '{...}'`);
  return lines.join('\n');
}

// --set PATH=VALUE overlays: dotted paths, JSON values when they parse, strings otherwise.
export function applySet(target, assignments) {
  const result = structuredClone(target);
  for (const assignment of assignments) {
    const at = assignment.indexOf('=');
    if (at <= 0) throw new ConfigError(`--set expects PATH=VALUE, got "${assignment}"`);
    const path = assignment.slice(0, at).split('.');
    if (path.some(key => !key || ['__proto__', 'prototype', 'constructor'].includes(key))) throw new ConfigError('Invalid --set path.');
    const raw = assignment.slice(at + 1);
    let value; try { value = JSON.parse(raw); } catch { value = raw; }
    let cursor = result;
    for (const key of path.slice(0, -1)) { if (typeof cursor[key] !== 'object' || cursor[key] === null) cursor[key] = {}; cursor = cursor[key]; }
    cursor[path.at(-1)] = value;
  }
  return result;
}

const errorJson = (code, message, next) => JSON.stringify({ error: { code, message, next } });

export async function commandsMain(argv, { cwd = process.cwd(), env = process.env, out = console.log, err = console.error, fetchImpl = globalThis.fetch, isTTY = process.stdout.isTTY === true } = {}) {
  const args = parseArgs(argv.filter(a => a !== '-y' && a !== '--yes'), ['set']);
  for (const key of ['dry-run', 'refresh', 'json', 'examples', 'output-schema']) requireBareFlag(argv, args, key);
  const [command, name] = args._;
  const json = args.json === true || !isTTY;
  const fail = (code, message) => { if (json) err(errorJson(code, message, explain(code))); else err(`${message}\n${explain(code)}`); return 2; };
  const cloudFail = (error, context) => {
    if (!error.publicError) return fail(error.code, `${context}: ${error.code}${error.status ? ` (${error.status})` : ''}`);
    if (json) {
      err(JSON.stringify({ error: error.publicError }));
    }
    else {
      const next = [error.publicError.next, error.details?.next].find(value => typeof value === 'string' && value.trim()) ?? explain(error.code);
      err(`${context}: ${error.code}${error.status ? ` (${error.status})` : ''}\n${error.serverMessage ?? error.code}\n${next}`);
    }
    return 2;
  };
  const allowed = { tools: ['_', 'json', 'refresh'], describe: ['_', 'json', 'refresh', 'examples', 'output-schema'], schema: ['_', 'json'], call: ['_', 'args', 'file', 'set', 'dry-run', 'json'] };
  const positionalCount = command === 'tools' ? args._.length > 2 : command === 'schema' ? args._.length !== 2 && args._.length !== 3 : args._.length !== 2;
  if (!allowed[command] || Object.keys(args).some(key => !allowed[command].includes(key)) || positionalCount || (command !== 'tools' && !NAME.test(name))) throw new ConfigError(USAGE);
  if (args.set?.length && (args.set.some(v => typeof v !== 'string') || args.args !== undefined || args.file !== undefined)) throw new ConfigError('--set cannot be combined with --args or --file');
  if (args.args !== undefined && args.file !== undefined) throw new ConfigError(USAGE);
  const disabledFeature = command === 'call' ? disabledCommandFeature(name) : undefined;
  if (disabledFeature && !disabledFeature.retainedCommands?.includes(name)) return fail('FEATURE_UNAVAILABLE', disabledFeature.unavailableMessage ?? 'This feature is unavailable in this release.');

  // Arguments are validated before any configuration or network is touched.
  let input = {};
  if (command === 'call') {
    if (args.args !== undefined || args.file !== undefined) {
      if ((args.args !== undefined && typeof args.args !== 'string') || (args.file !== undefined && typeof args.file !== 'string')) throw new ConfigError('Provide a JSON object or a file path.');
      try { input = JSON.parse(args.file ? await readFile(resolve(cwd, args.file), 'utf8') : args.args); }
      catch { throw new ConfigError('Cannot read command arguments as JSON.'); }
      if (!input || Array.isArray(input) || typeof input !== 'object') throw new ConfigError('Command arguments must be a JSON object.');
    }
    if (args.set?.length) input = applySet(input, args.set);
    const blockedArguments = disabledCommandArgumentFeature(name, input);
    if (blockedArguments) return fail('FEATURE_UNAVAILABLE', blockedArguments.unavailableMessage);
  }

  // Catalog: bundled snapshot, or the live one when asked (needs a configured origin and key).
  let commands = CATALOG_COMMANDS, client = null, version = CATALOG_VERSION;
  const connect = () => {
    // The hosted service unless an origin is configured; the key decides the workspace.
    const connection = cloudConnection(loadConfigSync(), env);
    let origin;
    try { origin = new URL(connection.origin || DEFAULT_ORIGIN); } catch { throw new CloudError('INVALID_CLOUD_ORIGIN', 0); }
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new CloudError('INVALID_CLOUD_ORIGIN', 0);
    return createClient({ ...connection, origin: origin.origin, fetchImpl });
  };
  let loaded = null;
  const loadConfigSync = () => loaded;
  const needsConfig = args.refresh === true || command === 'call';
  if (needsConfig) loaded = await loadConfig({ cwd });
  if (args.refresh === true) {
    try {
      client = connect();
      const live = command === 'describe'
        ? { items: [await client.describeCommand(name)] }
        : await client.listCommands({ compact: true });
      if (!Array.isArray(live.items)) throw new CloudError('INVALID_RESPONSE', 502);
      version = live.version ?? CATALOG_VERSION;
      commands = live.items.map(item => {
        const readOnly = item?.readOnly ?? item?.annotations?.readOnlyHint;
        const row = (command === 'describe' ? liveDescription : liveRow).safeParse({ ...item, readOnly });
        if (!row.success || (item.annotations && item.annotations.readOnlyHint !== readOnly)
          || (command === 'describe' && row.data.name !== name && !row.data.aliases?.includes(name))) {
          throw new CloudError('INVALID_RESPONSE', 502);
        }
        return row.data;
      }).filter(item => commandAvailable(item.name));
    } catch (error) {
      if (error instanceof CloudError) return cloudFail(error, 'catalog refresh');
      throw error;
    }
  }

  if (command === 'tools') {
    const toolset = args._[1] ?? null;
    if (toolset && !commands.some(c => c.toolset === toolset)) return fail('TOOLSET_NOT_FOUND', `No toolset named ${toolset}. Toolsets: ${[...new Set(commands.map(c => c.toolset))].sort().join(', ')}.`);
    out(renderIndex(commands, { toolset, json, version, refresh: args.refresh === true }));
    // DP-0037-T05: the index is the discovery moment; a person at a terminal gets one line on
    // stderr pointing at the reference. A JSON reader (an agent piping the index) gets nothing
    // extra: the stub skill already sent it to the reference, and stderr stays error objects.
    if (!json) err(NUDGE);
    return 0;
  }
  if (command === 'describe') {
    const found = resolveName(commands, name);
    if (!found) return fail('TOOL_NOT_FOUND', `No command named ${name}.`);
    out(renderDescription(found, name, { examples: args.examples === true, outputSchema: args['output-schema'] === true, json }));
    return 0;
  }
  if (command === 'schema') {
    // DP-0059: the same drill the MCP exec tool serves, over the same bundled schema, so one
    // grammar holds across surfaces: `schema monitor_link scope.target` prints that field.
    const found = resolveName(commands, name);
    if (!found) return fail('TOOL_NOT_FOUND', `No command named ${name}.`);
    const path = args._[2] ?? null;
    if (!path) { out(JSON.stringify({ name: found.name, schema: found.inputSchema }, null, 2)); return 0; }
    const subschema = resolveSchemaPath(found.inputSchema, path);
    if (!subschema) {
      const parent = resolveSchemaPath(found.inputSchema, path.split('.').slice(0, -1).join('.')) ?? found.inputSchema;
      const available = listAvailablePaths(parent);
      return fail('SCHEMA_PATH_NOT_FOUND', `"${path}" is not a path in ${found.name}'s schema.${available.length ? ` Available here: ${available.join(', ')}.` : ''}`);
    }
    out(JSON.stringify({ name: found.name, path, schema: subschema }, null, 2));
    return 0;
  }

  // call
  const found = resolveName(commands, name);
  const canonical = found?.name ?? name;
  if (args['dry-run'] === true) {
    const plan = { dryRun: true, command: name, ...(canonical !== name ? { canonical } : {}), arguments: input,
      ...(found ? { scopes: found.scopes, readOnly: found.readOnly, ...(found.confirm && found.confirm !== 'none' ? { confirm: found.confirm } : {}) } : { note: 'Not in the bundled catalog; the cloud decides.' }),
      next: found?.readOnly === false ? 'This command writes. Removing --dry-run submits it without a CLI confirmation prompt.' : 'Run again without --dry-run to send it.' };
    out(JSON.stringify(plan, null, 2));
    return 0;
  }
  try {
    client ??= connect();
    const result = await client.callCommand(name, input);
    out(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof CloudError) return cloudFail(error, canonical);
    throw error;
  }
}
