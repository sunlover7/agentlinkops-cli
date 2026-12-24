import {projectPlacements} from './placement-projection.js';
import {chronologyMain} from './chronology.js';
import { acquireSyncLock } from './sync-lock.js';
import {lifecycleMain} from './lifecycle.js';
import {campaignMain,CAMPAIGN_CLI_HELP} from './campaign-bridge.js';
import {admissionMain} from './admission.js';
import { commandsMain } from './commands.js';
import { disavowMain } from './disavow.js';
import { agentMain } from './agent-setup.js';
import { setupPlanMain } from './setup-plan.js';
import {parseArgs as parseArguments} from './args.js';
// The `agentlinkops` command surface (`linktrail` remains an alias for the pilot compatibility
// window). Local commands need no account and no network beyond the
// pages being checked.
import { readFile, writeFile, mkdir, appendFile, open, unlink, rename, readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { loadConfig, ConfigError, DEFAULTS, LEGACY_DIR, findRoot, resolveDirName, setNoticeSink } from './config.js';
import { readEnv } from './env.js';
import { readLedger, mutateLedger, normalizeEntry, newId, serializeLedger } from './ledger.js';
import { readObservations, appendObservations, writeObservations, compactionPlan, dedupeObservations } from './mirror.js';
import { readState, writeState, lastCheckedMap, selectChanged, applyRun } from './state.js';
import { runCheck, selectEntries, dueEntries, summarize } from './check.js';
import { checkToFile, adoptLocalResult } from './local-result.js';
import { disagreements, transitions } from './status.js';
import { readImport, parseMap } from './import.js';
import { freezeDataset, renderReport, datasetDigest } from './report.js';
import { createClient, CloudError, CLI_VERSION } from './client.js';
import { cloudConnection, connectKey, connectMain, keySetup } from './connection.js';
import { createKeyStore, withStoredKeys } from './key-store.js';
import { askSecret } from './prompt.js';
import { syncPlan, pushExpectations, pullLifecycleMirrors, pullEvents, cloudObservationRows, watchIndex, pullTargetEvents } from './sync.js';
import { SUPPLIER_NAMES } from './adapters/suppliers.js';
import { fleetSummary, renderFleet } from './fleet.js';
import { platformAggregate, classifyObservation, renderPlatforms, attachToCandidates, PLATFORM_CLASSES } from './platforms.js';
import { contextMain } from './context.js';
import { verifyDelivery, persistPulledHistory } from './delivery.js';
import { writeReceipt, readReceipts, receiptHistory } from './receipts.js';
import { attachReceiptPerformance } from './receipt-performance.js';
import { contextPaths, loadContextConfig, readGscRows } from '../src/context/gsc.js';
import { readGa4Rows } from '../src/context/ga4.js';
import { mixMain } from './mix.js';
import { locateOccurrences } from '../src/locator.js';
import { mirrorEvidenceReference, parseEvidenceReference, describeEvidenceReference } from '../src/evidence-reference.js';
import { doctorMain } from './doctor.js';
import { gscLinksMain } from './gsc-browser.js';
import { skillMain, NUDGE } from './skill.js';
import { indexMain, readIndexReceipts, locateIndexReceipt } from './index-observations.js';
import { citationMain } from './citation.js';
import { releaseFeatureEnabled } from '../shared/release-features.js';

const citationCollection = releaseFeatureEnabled('aiCitations');
const citationUsage = citationCollection ? `  agentlinkops citation run PANEL.json [--dir DIR] [--samples N] [--max-usd USD] [--json]
                                            one fixed-n AI-citation epoch; evidence under
                                            .agentlinkops/citations/; live engines need
                                            engine-specific setup; the mock engine makes no paid calls
` : '';

const USAGE = `agentlinkops — a backlink ledger that lives in your repository

  agentlinkops --version              print the installed CLI version

  agentlinkops skill [--url|--list [--json]|NAME]  read the agent reference or a named skill
                                            before the first AgentLinkOps call
  agentlinkops init                   create .agentlinkops/ here
  agentlinkops migrate                rename an existing .linktrail/ to .agentlinkops/ (receipt; never merges)
  agentlinkops setup --plan --goal verify-links|prepare-campaign|build-content
                [--mode local|hosted|external]  read-only setup plan; no account required
  agentlinkops add --source URL --target URL [--intent wanted|expected] [--scope …]
                [--anchor TEXT] [--rel a,b] [--ref TEXT] [--tag t --tag t] [--note TEXT]
  agentlinkops chronology pull --watch-id ID [--limit N] [--cursor TOKEN] [--all] [--out FILE]
  agentlinkops chronology export --pages FILE [--submissions FILE] [--out FILE]
  agentlinkops index pull --watch-id ID [--limit N] [--before ID]
  agentlinkops campaign plan|apply|reconcile|rollback|pull-plan|pull-apply|pull-rollback|outcomes-plan|outcomes-apply
                                            preview and reconcile portable campaign records; no sending or automatic checks
  agentlinkops lifecycle get|update|clear|renew|report
  agentlinkops disavow list|history|propose|import|export|approve|reject|delete
  agentlinkops index import FILE | export [--out FILE] | csv URLS.csv [--out FILE]
  agentlinkops index submissions-import FILE | submissions-export --project-id ID [--out FILE]
  agentlinkops index reconcile-submissions --project-id ID [--format json|csv] [--out FILE]
  agentlinkops index check-csv URLS.csv --connection-id ID --request-id ID --out FILE
  agentlinkops import FILE --target DOMAIN [--from SUPPLIER] [--map source=COL,target=COL]
                [--exact-url] [--no-subdomains] [--generated-at ISO] [--json]
  agentlinkops adopt CRM.sqlite [--scope exact|domain] [--write]
  agentlinkops fleet --project NAME=LEDGER [--project …] [--observations-of NAME=FILE] [--state-of NAME=FILE] [--json]
  agentlinkops platforms [HOST] [--observations FILE]… [--benchmark FILE]… [--seed FILE]…
                [--for-candidates FILE] [--json]
  agentlinkops context COMMAND…               first-party search context and site profile
                                            (status/manual/focus/gsc/profile; no account needed —
                                            run "agentlinkops context help" for every subcommand)
  agentlinkops gsc-links --property PROPERTY --session SESSION --out FILE.csv
                                            export GSC links through your signed-in browser
  agentlinkops mix [--lane-file FILE]… [--save FILE] [--against FILE] [--json]
                                            referring-domain mix over this ledger (no account)
${citationUsage}  agentlinkops receive --body FILE --headers FILE   signed notification; authenticated pull
  agentlinkops connect [--project-id ID] [--workspace ID] [--origin URL] [--selection FILE] [--oauth --issuer URL --client-id ID [--credential-ref REF]]
                                            paste an API key once; it is saved outside the
                                            repository and the key names its workspace
  agentlinkops tools [TOOLSET] [--json] [--refresh]   cloud commands by toolset (offline snapshot;
                                            --refresh reads the live catalog)
  agentlinkops describe NAME [--examples] [--output-schema] [--json]  one command's exact schema
  agentlinkops call NAME [--args JSON | --file FILE | --set PATH=VALUE ...] [--dry-run] [-y]
                                            run a cloud command (retired names still resolve)
  agentlinkops agent setup [--client ID ...] [--mode managed|readonly|autonomous|all] [--scope project|user] [--origin URL] [--dry-run]
                                            choose one client with --client ID. Omitting it targets all detected clients
                                            preview changes with --dry-run
                                            optional --skill ID ... / --recipe ID ... / --all-skills;
                                            stores no credential unless you paste a CLI key
                                            when asked; preserves customer instructions
  agentlinkops agent status [--scope project|user] [--origin URL]  inspect installed skills and MCP view
  agentlinkops agent remove [--skill ID ...] [--recipe ID ...] [--scope project|user] [--apply] [--json]
  agentlinkops agent recover [--scope project|user] [--apply] [--json]
  agentlinkops sync [--push-only] [--pull-only] [--dry-run] [--include-wanted] [--lifecycle] [--recover-cursors] [--json]
                                            needs AGENTLINKOPS_API_KEY or a key saved by connect
  agentlinkops check [--filter TEXT] [--all] [--json] [--fail-on-unknown]
  agentlinkops doctor                       verify ledger, verifier, cloud reachability, token
  agentlinkops check --source URL --target URL [--scope exact] [--json] [--out FILE]
                                            one local result; no ledger or account
  agentlinkops adopt-result FILE [--intent wanted|expected]  save result to local ledger
  agentlinkops receipt add --file CLAIM.json   project.site declares public site hosts
  agentlinkops receipt history [--performance FILE.json]  claims, history and optional dated context
  agentlinkops status [--all] [--json]
  agentlinkops diff [--json]
  agentlinkops report [--out FILE] [--title T] [--brand B] [--prepared-on DATE]
      Sets the preparation date (--as-of is an alias). Observations come from the current ledger.
      Keep the exported file to preserve the report sent to a client.
                [--include-notes] [--include-retired] [--digest-only] [--json]
                                            HTML by default; --json writes the same frozen
                                            dataset as JSON (the machine receipt)
  agentlinkops locate (--entry ID [--at ISO] | --ref REFERENCE)
                                            resolve one observation to its occurrences and
                                            evidence reference, from the local mirror only
  agentlinkops fmt
  agentlinkops compact [--apply]

Suppliers: ${SUPPLIER_NAMES.join(', ')}
A preset is a convenience over --map, never a requirement.

Exit codes: 0 no expected link conclusively absent · 1 an expected link observed absent with complete
evidence · 2 usage, configuration or ledger error. Unknown is nonfailing by default;
--fail-on-unknown returns 1 when any observation is unknown.

Names: \`linktrail\` still runs this CLI, LINKTRAIL_* variables are still read, and an existing
.linktrail/ directory is still used, each with a one-line notice, until the DP-0029 cutover.`;

// After `agent setup` on a terminal: the CLI half, so the folder's agent can also run
// `agentlinkops call`. Optional (Enter skips), and setup has already succeeded either way.
async function connectCliAfterSetup(origin, { env, ask, keyStore, fetchImpl, out }) {
  let connection = null;
  try { connection = cloudConnection({ cloud: { origin } }, env); } catch { /* Disagreeing variables: connect reports them. */ }
  out('');
  if (connection?.token) { out(`The agentlinkops CLI can use this account too (key in ${connection.tokenSource}).`); return; }
  try {
    const key = await connectKey({ origin, ask, keyStore, fetchImpl, out,
      prompt: `To use the agentlinkops CLI as well, paste an API key from ${origin}/#/access (Create API key), or press Enter to skip: ` });
    out(key
      ? `The CLI is connected to ${key.account.workspace.name || 'your workspace'}. Try: agentlinkops call list_tasks`
      : 'Skipped. Run `npx -y agentlinkops connect` when you want the CLI.');
  } catch (error) {
    out(`The CLI wasn't connected: ${error.serverMessage ?? error.message}. Run \`npx -y agentlinkops connect\` to try again.`);
  }
}

const parseArgs = argv => parseArguments(argv,["tag", "project", "observations-of", "state-of", "observations", "benchmark", "seed"],{tag:[]});

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const readJsonl = async path => (await readFile(path, 'utf8')).split('\n').filter(line => line.trim()).map(line => JSON.parse(line));

function reportProblems(problems, what, out) {
  if (!problems.length) return;
  out(`\n${problems.length} ${what} could not be read, and none of them was dropped silently:`);
  for (const problem of problems.slice(0, 20)) out(`  line ${problem.line}${problem.id ? ` (${problem.id})` : ''}: ${problem.reason}`);
  if (problems.length > 20) out(`  … and ${problems.length - 20} more`);
}

export async function main(argv = process.argv.slice(2), options) {
  // The executables call main() with no options, the one caller that reads the person's saved
  // key and asks on their terminal. Every other caller passes options and gets neither.
  const executable = options === undefined;
  const { cwd = process.cwd(), out = console.log, err = console.error, fetchImpl = globalThis.fetch, localFetchImpl = null, afterHistoryPersisted, afterStatePersisted, signal,
    keyStore = executable ? createKeyStore() : null,
    ask = executable && process.stdin.isTTY === true && process.stderr.isTTY === true ? askSecret : null } = options ?? {};
  if (argv.length === 1 && argv[0] === '--version') { out(CLI_VERSION); return 0; }
  if (argv[0] === 'campaign' && argv.length===2 && ['--help','help'].includes(argv[1])) { out(CAMPAIGN_CLI_HELP); return 0; }
  const env = withStoredKeys(options?.env ?? process.env, keyStore);
  if (argv[0] === 'gsc-links') return await gscLinksMain(argv, { cwd, out });
  // Citation watches keep their own files under .agentlinkops/citations/ and never
  // touch the link ledger, so they dispatch before its requirement like context does.
  if (argv[0] === 'citation') return await citationMain(argv.slice(1), { cwd, out, err, collection: citationCollection });
  const args = parseArgs(argv);
  const command = args._[0] ?? 'help';
  if (command === 'help' || args.help) { out(USAGE); return 0; }
  // Compatibility notices (old variable names, old directory name) share the error stream, so a
  // `--json` reader on stdout never sees them.
  setNoticeSink(err);

  let syncLock = null;
  try {
    if (args['recover-cursors'] !== undefined && (command !== 'sync' || args['recover-cursors'] !== true || args['pull-only'] !== true || args['push-only']))
      throw new ConfigError('Cursor recovery requires agentlinkops sync --pull-only --recover-cursors; it performs no remote writes.');
    if (command === 'sync') {
      // Sync can upload by default. Reject unknown options and operands before taking a lock.
      const switches = ['--pull-only', '--push-only', '--dry-run', '--include-wanted', '--lifecycle', '--recover-cursors', '--json'];
      if (argv[0] !== 'sync' || argv.slice(1).some(arg => !switches.includes(arg)) || new Set(argv).size !== argv.length) {
        throw new ConfigError('Use sync followed by each option at most once and without a value. Options: ' + switches.join(' '));
      }
    }
    if (command === 'receive') {
      // A signed delivery normally updates local history. Validate every token
      // before opening the ledger, even if the signature is otherwise valid.
      const usage = 'receive --body FILE --headers FILE [--dry-run] [--json] [--lifecycle] [--pull-only]';
      const seen = new Set();
      if (argv[0] !== command) throw new ConfigError(usage);
      for (let i = 1; i < argv.length; i++) {
        const flag = argv[i].split('=', 1)[0];
        if (seen.has(flag)) throw new ConfigError(usage);
        seen.add(flag);
        if (flag === '--body' || flag === '--headers') {
          const path = argv[i] === flag ? argv[++i] : argv[i].slice(flag.length + 1);
          if (!path || path.startsWith('--')) throw new ConfigError(usage);
        } else if (!['--dry-run', '--json', '--lifecycle', '--pull-only'].includes(argv[i])) throw new ConfigError(usage);
      }
      if (!seen.has('--body') || !seen.has('--headers')) throw new ConfigError(usage);
    }
    if (command === 'campaign') return await campaignMain(args,{cwd,env,fetchImpl,out});
    if (command === 'lifecycle') return await lifecycleMain(args,{cwd,env,fetchImpl,out,err});
    if (command === 'admission') { const config=await loadConfig({cwd}); return await admissionMain(argv.slice(1),{client:createClient({...cloudConnection(config,env),fetchImpl}),out,err}); }
    if (command === 'disavow') return await disavowMain(args,{cwd,env,fetchImpl,out});
    if (command === 'chronology') return await chronologyMain(args,{cwd,env,fetchImpl,out});
    if (command === 'index') return await indexMain(args,{cwd,env,fetchImpl,out});
    if (command === 'setup') return await setupPlanMain(argv, { cwd, out });
    if (command === 'tools' || command === 'describe' || command === 'schema' || command === 'call') return await commandsMain(argv, { cwd, out, err, env, fetchImpl });
    if (command === 'skill') return await skillMain(argv, { out });
    if (command === 'agent') return await agentMain(argv, { cwd, out, err, env, connectCli: ask && keyStore ? origin => connectCliAfterSetup(origin, { env, ask, keyStore, fetchImpl, out }) : null });
    if (command === 'connect') {
      if (args._.length !== 1 || args.tag.length || Object.keys(args).some(key => !['_', 'tag', 'origin', 'workspace', 'project-id', 'selection', 'oauth', 'issuer', 'client-id', 'credential-ref'].includes(key))) throw new ConfigError('connect [--project-id ID] [--workspace ID] [--origin URL] [--selection FILE] [--oauth --issuer URL --client-id ID [--credential-ref REF]]');
      return await connectMain(args, { cwd, out, env, fetchImpl, keyStore, ask });
    }
    if (command === 'check' && (args.source !== undefined || args.target !== undefined)) {
      if (typeof args.source !== 'string' || typeof args.target !== 'string') throw new ConfigError('check requires both --source URL and --target URL');
      const allowed = new Set(['_', 'source', 'target', 'scope', 'json', 'out']);
      if (Object.keys(args).some(key => key !== 'tag' && !allowed.has(key)) || args.tag.length || args._.length !== 1) throw new ConfigError('unsupported option for a single local check');
      if (args.out !== undefined && (typeof args.out !== 'string' || !args.out.trim())) throw new ConfigError('--out requires a file path');
      const result = await checkToFile({ source: args.source, target: args.target, scope: args.scope }, args.out ? resolve(cwd, args.out) : null,
        { fetchImpl: localFetchImpl });
      out(args.json ? JSON.stringify(result, null, 2) : `${result.observation.state}  ${result.observation.reason}  ${result.checked_at}${args.out ? `  saved ${args.out}` : ''}`);
      return 0;
    }
    if (command === 'init') {
      // A repository that already has the old directory gets a migrate, not a second directory:
      // creating `.agentlinkops/` beside `.linktrail/` would shadow the existing ledger.
      const existing = await resolveDirName(cwd);
      if (existing.legacy) throw new ConfigError(`${join(cwd, LEGACY_DIR)} already exists; run \`agentlinkops migrate\` to rename it to ${DEFAULTS.dir}/ instead of creating a second directory.`);
      const config = await loadConfig({ cwd, root: cwd });
      await mkdir(config.dir, { recursive: true });
      await writeFile(`${config.dir}/config.json`, `${JSON.stringify({ project: null, cloud: null, paths: {}, defaults: {} }, null, 2)}\n`, 'utf8');
      await mkdir(dirname(config.paths.ledger), { recursive: true });
      await writeFile(config.paths.ledger, '', { flag: 'wx' }).catch(() => {});
      out(`created ${config.dir}`);
      out(NUDGE);
      return 0;
    }

    if (command === 'migrate') {
      // Renames `.linktrail/` to `.agentlinkops/`, and does nothing else: no merge, no delete, no
      // rewrite of the files inside. A customer's repository is not ours to reorganise beyond the
      // one move they asked for, and the receipt names what moved so the commit can say so too.
      if (args._.length !== 1 || Object.keys(args).some(key => !['_', 'tag', 'json'].includes(key)) || args.tag.length) throw new ConfigError('migrate [--json]');
      const root = await findRoot(cwd, LEGACY_DIR) ?? cwd;
      const from = join(root, LEGACY_DIR), to = join(root, DEFAULTS.dir);
      const isDir = async path => stat(path).then(info => info.isDirectory(), () => false);
      if (!await isDir(from)) {
        if (await isDir(to)) { out(args.json ? JSON.stringify({ migrated: false, reason: 'already_migrated', dir: to }) : `nothing to migrate: ${to} is already in use`); return 0; }
        throw new ConfigError(`no ${LEGACY_DIR}/ directory found at or above ${cwd}; nothing to migrate.`);
      }
      if (await isDir(to)) throw new ConfigError(`${to} already exists; nothing was moved. Reconcile the two directories by hand — migrate never merges.`);
      if (await stat(join(from, 'sync.lock')).then(() => true, () => false)) throw new ConfigError(`${from} is locked by a running sync; retry after it finishes.`);
      const files = (await readdir(from, { recursive: true })).filter(name => !/(^|\/)\._/u.test(name)).sort();
      await rename(from, to);
      const receipt = { migrated: true, from, to, files, at: new Date().toISOString(),
        next: `commit the rename; update .gitignore, CI and any script that names ${LEGACY_DIR}/` };
      if (args.json) { out(JSON.stringify(receipt, null, 2)); return 0; }
      out(`moved ${from} -> ${to} (${plural(files.length, 'file')}; nothing merged or deleted)`);
      for (const file of files.slice(0, 20)) out(`  ${file}`);
      if (files.length > 20) out(`  … and ${files.length - 20} more`);
      out(receipt.next);
      return 0;
    }

    if (command === 'import') {
      const path = args._[1];
      if (!path || !args.target) { err('agentlinkops import FILE --target DOMAIN'); return 2; }
      const result = await readImport(path, {
        supplier: args.from === true ? 'csv' : (args.from ?? 'csv'),
        map: parseMap(args.map), target: args.target,
        targetKind: args['exact-url'] ? 'exact_url' : 'domain',
        includeSubdomains: !args['no-subdomains'],
        supplierGeneratedAt: args['generated-at'] ?? null,
      });
      if (result.error) { err(result.error); return 2; }
      // One object, so an agent reads the same counts and reasons the text preview prints. A file
      // whose every row is rejected still says how many rows were read and why each was refused.
      if (args.json) {
        out(JSON.stringify({
          preview: true, written: false, supplier: result.supplier, mapping: result.mapping,
          unclaimed: result.unclaimed, counts: result.counts, chunks: result.chunks, reasons: result.reasons,
          rejected: result.rejected, duplicates: result.duplicates, candidates: result.accepted,
        }));
        return 0;
      }
      out(`mapped ${Object.entries(result.mapping).map(([field, column]) => `${field}="${column}"`).join(', ')}`);
      if (result.unclaimed.length) out(`kept as supplier metrics: ${result.unclaimed.join(', ')}`);
      out(`\n${JSON.stringify(result.counts)}`);
      // One reason accounting for nearly every row means the MAPPING is wrong, not the data,
      // and saying so beats making the reader infer it from two thousand identical lines.
      if (result.counts.read && result.counts.accepted === 0) {
        out(`\nNOTHING imported. When every row fails the same way the column mapping is usually wrong, not the file.`);
        out(`  columns present: ${result.header.join(' | ')}`);
        out(`  name them explicitly with --map source=<column>,target=<column>`);
      }
      for (const group of result.reasons.slice(0, 10)) out(`  ${String(group.count).padStart(6)}  ${group.reason}  (first at row ${group.example_row})`);
      if (result.reasons.length > 10) out(`  … and ${result.reasons.length - 10} more kinds`);
      // Writing candidates into the repository mirror is `sync`'s job (T05): a preview that
      // wrote files would make a dry run indistinguishable from a real one.
      out('\npreview only — nothing was written');
      return 0;
    }

    if (command === 'adopt') {
      const path = args._[1];
      if (!path) { err('agentlinkops adopt CRM.sqlite'); return 2; }
      // node:sqlite is loaded only here: importing it prints Node's experimental warning on stderr,
      // and every other command (including the ones an agent pipes) must stay quiet.
      const { readCrm } = await import('./adapters/sqlite-crm.js');
      const result = readCrm(path, { defaultScope: args.scope === true ? 'exact' : (args.scope ?? 'exact') });
      const byIntent = result.entries.reduce((acc, entry) => { acc[entry.intent] = (acc[entry.intent] ?? 0) + 1; return acc; }, {});
      out(`${result.entries.length} entr(ies): ${JSON.stringify(byIntent)}`);
      // What was assumed, named. A status vocabulary this adapter does not know is treated as
      // active, and the operator should see the list rather than find out from a watch.
      for (const [table, list] of Object.entries(result.assumed_active)) {
        if (list.length) out(`  ${table} statuses treated as active: ${list.join(', ')}`);
      }
      for (const entry of result.unmapped.slice(0, 20)) out(`  ${entry.table}/${entry.id}: ${entry.reason}`);
      if (!args.write) { out('\npreview only — pass --write to append to the ledger'); return 0; }
      const ledgerPath = (await loadConfig({ cwd })).paths.ledger;
      const existing = await readLedger(ledgerPath);
      if (existing.missing) { err('no ledger here — run `agentlinkops init` first'); return 2; }
      const known = new Set(existing.entries.map(entry => entry.id));
      const added = result.entries.filter(entry => !known.has(entry.id));
      await mutateLedger(ledgerPath, rows => {
        const ids = new Set(rows.map(row => row.id));
        return [...rows, ...result.entries.filter(row => !ids.has(row.id))];
      });
      out(`\nappended ${added.length}, skipped ${result.entries.length - added.length} already present`);
      return 0;
    }

    if (command === 'platforms') {
      // Explicit inputs, no ledger required: a placement agent asks this BEFORE anything is
      // pursued, from whatever verification results exist — ours, a customer's, or the seeds.
      const query = args._[1] ? String(args._[1]) : null;
      const aggregate = await platformAggregate({
        observations: args.observations ?? [],
        benchmark: args.benchmark ?? [],
        seed: args.seed ?? [],
      });
      if (args['for-candidates'] && args['for-candidates'] !== true) {
        const candidates = await readJsonl(String(args['for-candidates']));
        for (const row of attachToCandidates(candidates, aggregate)) out(JSON.stringify(row));
        return 0;
      }
      if (args.json) { out(JSON.stringify(query ? aggregate.platforms.find(row => row.platform.includes(query.replace(/^www\./u, ''))) ?? { platform: query, observations: 0, majority_class: null, claim: 'no_observations_unknown' } : aggregate, null, 1)); return 0; }
      return renderPlatforms(aggregate, query, out);
    }

    if (command === 'fleet') {
      // No config needed: the fleet is many repos, so every ledger path is named explicitly
      // and nothing is discovered from a cwd that only knows about one of them.
      const projects = (args.project ?? []).length ? args.project : (args._.slice(1).map(value => value));
      const pairs = projects.map(value => {
        const [name, path] = String(value).split('=');
        if (!name || !path) throw new ConfigError(`--project expects NAME=LEDGER_PATH, got "${value}"`);
        return { name, ledger: path };
      });
      if (!pairs.length) { err('agentlinkops fleet --project NAME=LEDGER [--project …]'); return 2; }
      const observationsOf = {};
      for (const value of [].concat(args['observations-of'] ?? [])) {
        const [name, path] = String(value).split('=');
        if (!name || !path) throw new ConfigError(`--observations-of expects NAME=FILE, got "${value}"`);
        observationsOf[name] = path;
      }
      const statesOf = {};
      for (const value of [].concat(args['state-of'] ?? [])) {
        const separator = String(value).indexOf('=');
        const name = String(value).slice(0, separator), path = String(value).slice(separator + 1);
        if (separator < 1 || !path || !pairs.some(project => project.name === name)) throw new ConfigError('--state-of expects a declared NAME=FILE');
        if (Object.hasOwn(statesOf, name)) throw new ConfigError(`Duplicate state input for ${name}`);
        statesOf[name] = path;
      }
      const summary = await fleetSummary(pairs, { observationsOf, statesOf });
      if (args.json) { out(JSON.stringify(summary, null, 1)); return 0; }
      return renderFleet(summary, out);
    }

    if (command === 'mix') {
      // The local referring-domain mix (DP-0003-T10): same ledger lanes the cloud report
      // accepts, no account. Flags after the command word, like context.
      return mixMain(argv.slice(argv.indexOf(command) + 1), { cwd, out, err });
    }
    if (command === 'context') {
      // DP-0017's context surface owns its config and files and needs no ledger, so it runs
      // before the ledger check below. contextMain parses its own argv; hand it everything
      // after the command word (found positionally, because flags may precede it).
      return await contextMain(argv.slice(argv.indexOf(command) + 1), { cwd, out, err,signal });
    }
    if (command === 'doctor') {
      // Doctor must run exactly where the ledger cannot be trusted yet: its job is to name
      // what is broken, so it dispatches before the ledger requirement and inspects each
      // file itself. Takes no flags and repairs nothing. Awaited on purpose: a promise returned
      // from inside the try escapes the ConfigError handler below, and a disagreeing pair of
      // token spellings would surface as a stack trace instead of the exit-2 message.
      return await doctorMain(argv.slice(argv.indexOf(command) + 1), { cwd, out, err, env });
    }

    const config = await loadConfig({ cwd });
    if (['sync','receive','check','compact','adopt-result'].includes(command) && !(command === 'sync' && args['dry-run'])) {
      syncLock = await acquireSyncLock(config.dir, command);
    }
    if (command === 'adopt-result') {
      if (args._.length !== 2 || Object.keys(args).some(key => !['_', 'intent', 'tag'].includes(key)) || args.tag.length) throw new ConfigError('adopt-result FILE [--intent wanted|expected]');
      const result = await adoptLocalResult(config, JSON.parse(await readFile(resolve(cwd, args._[1]), 'utf8')), { intent: args.intent ?? 'wanted' });
      out(JSON.stringify(result));
      return 0;
    }
    const ledger = await readLedger(config.paths.ledger);
    if (ledger.missing) { err(`no ledger at ${config.paths.ledger} — run \`agentlinkops init\``); return 2; }
    const observations = await readObservations(config.paths.observations);

    if (command === 'receipt') {
      if (args._[1] === 'history') {
        let history = receiptHistory(await readReceipts(config.paths.receipts), ledger.entries, observations.rows, await readState(config.paths.state));
        if (args.performance) {
          // Opt-in dated context beside a claim. It reads the saved GSC/GA4 context rows and
          // never edits the receipt, the ledger or the verification history.
          if (args.performance === true) throw new ConfigError('performance requires a JSON file');
          const spec = JSON.parse(await readFile(resolve(cwd, String(args.performance)), 'utf8'));
          const paths = contextPaths({ dir: config.dir, file: await loadContextConfig(config.dir) });
          const [gsc, ga4] = await Promise.all([readGscRows(paths.gsc), spec.ga4_property ? readGa4Rows(paths.ga4) : { rows: [], problems: [] }]);
          if (gsc.problems.length || ga4.problems.length) throw new ConfigError('performance context contains malformed rows');
          history = attachReceiptPerformance(history, spec, { gscRows: gsc.rows, ga4Rows: ga4.rows });
        }
        out(JSON.stringify(history, null, 2));
        return 0;
      }
      if (args._[1] !== 'add' || !args.file || args.file === true) throw new ConfigError('receipt add --file CLAIM.json | receipt history');
      const result = await writeReceipt(config, JSON.parse(await readFile(String(args.file), 'utf8')));
      out(JSON.stringify(result));
      return 0;
    }

    if (command === 'add') {
      const entry = normalizeEntry({
        intent: args.intent ?? 'wanted', source: args.source, target: args.target, scope: args.scope,
        expect: (args.anchor || args.rel) ? { anchor: args.anchor, rel: args.rel ? String(args.rel).split(',') : undefined } : undefined,
        cadence: args.cadence, ref: args.ref, tags: args.tag.length ? args.tag : undefined,
        note: args.note, added: new Date().toISOString().slice(0, 10),
      }, { assignId: true });
      if (ledger.entries.some(existing => existing.source === entry.source && existing.target === entry.target && existing.scope === entry.scope)) {
        err('an entry with the same source, target and scope is already in the ledger');
        return 2;
      }
      await mutateLedger(config.paths.ledger, rows => {
        if (rows.some(row => row.id === entry.id)) throw new Error('Duplicate ledger id.');
        return [...rows, entry];
      });
      out(entry.id);
      return 0;
    }

    if (command === 'report') {
      // `--as-of` is what makes a report reproducible: without it the current date is used and
      // the same ledger produces a different document tomorrow. The digest is over the DATASET,
      // so it is unchanged by a cosmetic edit to the template and changes the moment a figure does.
      const asOf = args['prepared-on'] ?? args['as-of'] ?? null;
      if (asOf === true || (args['as-of'] !== undefined && args['prepared-on'] !== undefined && args['as-of'] !== args['prepared-on'])) {
        err('Supply one preparation date for this report.');
        return 2;
      }
      if (args['prepared-on'] !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !Number.isFinite(Date.parse(asOf)) || new Date(asOf).toISOString().slice(0, 10) !== asOf)) {
        err('--prepared-on requires a calendar date in YYYY-MM-DD format.');
        return 2;
      }
      const dataset = freezeDataset(ledger.entries, observations.rows, {
        activityState: await readState(config.paths.state),
        asOf: asOf ?? new Date().toISOString().slice(0, 10),
        title: args.title === true ? 'Backlink report' : (args.title ?? 'Backlink report'),
        includeNotes: args['include-notes'] === true,
        includeRetired: args['include-retired'] === true,
        indexObservations: await readIndexReceipts(config.paths.indexObservations),
      });
      if (asOf) {
        err('The preparation date labels this export. It can include checks after the preparation date. Keep the exported file for your records.');
      }
      if (args['digest-only']) { out(datasetDigest(dataset)); return 0; }
      // `--json` selects the machine receipt: the SAME frozen dataset, not a second serializer,
      // so an agent's JSON and a client's HTML cannot disagree about what was observed.
      if (args.json) {
        const json = JSON.stringify(dataset, null, 2);
        if (args.out && args.out !== true) {
          await mkdir(dirname(String(args.out)), { recursive: true });
          await writeFile(String(args.out), json, 'utf8');
          out(`${dataset.totals.entries} link(s), digest ${datasetDigest(dataset)}`);
          out(`wrote ${args.out}`);
        } else { out(json); }
        // On the JSON stdout path the notices go to stderr: a consumer piping the machine
        // receipt must receive exactly one parseable document, nothing after it.
        const note = args.out && args.out !== true ? out : err;
        if (!asOf) note('NOT reproducible: no --as-of, so the prepared date is today and tomorrow differs.');
        if (dataset.include_notes) note('Private notes are IN this document.');
        return 0;
      }
      const html = renderReport(dataset, { brand: args.brand === true ? null : (args.brand ?? null) });
      if (args.out && args.out !== true) {
        await mkdir(dirname(String(args.out)), { recursive: true });
        await writeFile(String(args.out), html, 'utf8');
        out(`${dataset.totals.entries} link(s), digest ${datasetDigest(dataset)}`);
        out(`wrote ${args.out}`);
        if (!asOf) out('NOT reproducible: no --as-of, so the prepared date is today and tomorrow differs.');
        if (dataset.include_notes) out('Private notes are IN this document.');
        return 0;
      }
      out(html);
      return 0;
    }

    if (command === 'locate') {
      // The resolution side of the evidence reference (DP-0004-T21): a reference printed in an
      // export must resolve to the observation it names, from the repository alone, with no
      // account and no network. Hosted references name the workspace's own rows and resolve
      // through the API; sending a reader there from an offline command would be a silent
      // dependency on live session state, so it is refused with the command that works.
      const ref = args.ref === true ? null : (args.ref ?? null);
      const entryId = args.entry === true ? null : (args.entry ?? null);
      const at = args.at === true ? null : (args.at ?? null);
      let row = null;
      if (ref) {
        const parsed = parseEvidenceReference(String(ref));
        if (!parsed) { err(`not an AgentLinkOps evidence reference: ${ref}`); return 2; }
        if (parsed.subject === 'index') {
          if(parsed.storage==='hosted'){err(describeEvidenceReference(ref).resolves[0]);return 2;}
          out(JSON.stringify(locateIndexReceipt(await readIndexReceipts(config.paths.indexObservations),parsed.receiptId),null,2));return 0;
        }
        if (parsed.storage === 'hosted') {
          err('hosted references resolve through the workspace API, not the local mirror:');
          err(`  agentlinkops call locate_link --set observationId=${parsed.observationId}`);
          return 2;
        }
        row = observations.rows.find(candidate => candidate.id === parsed.entryId
          && String(candidate.checked_at) === parsed.checkedAt
          && (candidate.source === 'cloud' ? 'cloud' : 'local') === parsed.origin) ?? null;
        if (!row) { err(`no observation in this mirror matches ${ref}`); return 2; }
      } else if (entryId) {
        if (at && !Number.isFinite(Date.parse(String(at)))) { err(`--at is not a valid timestamp: ${at}`); return 2; }
        const candidates = observations.rows.filter(candidate => candidate.id === String(entryId));
        // `--at` is exact or it is an error: silently falling back to the latest observation
        // would show a reader a different check while appearing to resolve the one they named.
        row = at ? candidates.find(candidate => String(candidate.checked_at) === String(at)) ?? null
          // Latest by checked_at, matching latestByEntry's rule, so `locate` and `report` never
          // disagree about which observation a row's receipt describes.
          : candidates.reduce((best, candidate) => (!best || String(candidate.checked_at) >= String(best.checked_at) ? candidate : best), null);
        if (!row) { err(at ? `no observation of ${entryId} at ${at}` : `no observation of ${entryId} in this mirror`); return 2; }
      } else { err('agentlinkops locate (--entry ID [--at ISO] | --ref REFERENCE)'); return 2; }
      const entry = ledger.entries.find(candidate => candidate.id === row.id) ?? null;
      const reference = mirrorEvidenceReference({ entryId: row.id, checkedAt: row.checked_at, origin: row.source === 'cloud' ? 'cloud' : 'local' });
      out(JSON.stringify({
        // The T05 locate view: positions, live-page handoff, evidence metadata, notes.
        ...locateOccurrences({ ...row, id: row.cloud_observation_id ?? null }),
        ledger_entry: entry ? { id: entry.id, source: entry.source, target: entry.target, scope: entry.scope } : null,
        evidence_reference: reference,
        reference_resolution: describeEvidenceReference(reference),
      }, null, 2));
      return 0;
    }

    if (command === 'fmt') {
      reportProblems(ledger.problems, 'ledger line(s)', out);
      if (ledger.problems.length) return 2;
      const before = await readFile(config.paths.ledger, 'utf8');
      const after = serializeLedger(ledger.entries);
      if (before !== after) { await mutateLedger(config.paths.ledger, rows => rows); out(`formatted ${plural(ledger.entries.length, 'entry', 'entries')}`); }
      else out('already formatted');
      return ledger.problems.length ? 2 : 0;
    }

    if (command === 'compact') {
      if (observations.problems.length) throw new ConfigError('repair malformed observation history before compacting');
      const plan = compactionPlan(observations.rows);
      out(`${plural(plan.dropped.length, 'repeated observation')} would be collapsed, ${plan.keep.length} kept`);
      if (!args.apply) { out('nothing was written — pass --apply'); return 0; }
      await writeObservations(config.paths.observations, plan.keep);
      out(`wrote ${plan.keep.length}`);
      return 0;
    }

    if (command === 'status' || command === 'diff') {
      const activityState = command === 'status' ? await readState(config.paths.state) : null;
      const found = command === 'status' ? disagreements(ledger.entries, observations.rows, { state: activityState }) : transitions(observations.rows);
      const activity = command === 'status' && args.all ? projectPlacements(ledger.entries, observations.rows, { state: activityState }).map(({ entry, row, ...facts }) => ({ id: entry.id, source: entry.source, target: entry.target, scope: entry.scope, ...facts })) : null;
      if (args.json) { out(JSON.stringify(activity ? { disagreements: found, placements: activity } : found, null, 1)); return 0; }
      reportProblems(ledger.problems, 'ledger line(s)', out);
      if (command === 'diff') {
        if (!found.length) out('no state changes recorded');
        for (const change of found.slice(0, 100)) out(`  ${change.at.slice(0, 10)}  ${change.from} -> ${change.to}  ${change.id}`);
        return 0;
      }
      const groups = { appeared: 'appeared', lost: 'confirmed missing', suspected_missing: 'suspected missing', cannot_say: 'cannot say', never_checked: 'never checked' };
      for (const [kind, label] of Object.entries(groups)) {
        const rows = found.filter(item => item.kind === kind);
        if (!rows.length) continue;
        out(`\n${label} (${rows.length})`);
        for (const item of rows.slice(0, 50)) {
          out(`  ${item.entry.id}  ${item.entry.source}${item.row ? `  [${item.row.reason}]` : ''}`);
          out(`    Latest attempt: ${item.activity?.latest_attempt?.checked_at ?? 'not retained'} (${item.activity?.latest_attempt?.reason ?? 'unknown'})`);
          out(`    Last conclusive: ${item.activity?.last_successful_observation?.checked_at ?? 'not retained'}; last link verification: ${item.activity?.last_link_verification?.checked_at ?? 'not retained'}`);
        }
      }
      if (!found.length) out('intent and observations agree on every entry');
      if (activity) for (const item of activity) out(`  ${item.id}: latest attempt ${item.latest_attempt?.checked_at ?? 'not retained'}; last conclusive ${item.last_successful_observation?.checked_at ?? 'not retained'}; last link verification ${item.last_link_verification?.checked_at ?? 'not retained'}`);
      return 0;
    }

    if (command === 'sync' || command === 'receive') {
      if (ledger.problems.length) { reportProblems(ledger.problems, 'ledger line(s)', err); return 2; }
      if (command === 'receive') {
        if (!args.body || !args.headers) throw new ConfigError('receive --body RAW_BODY_FILE --headers HEADERS_JSON_FILE');
        verifyDelivery({ body: await readFile(String(args.body), 'utf8'), headers: JSON.parse(await readFile(String(args.headers), 'utf8')),
          secret: readEnv(env, 'WEBHOOK_SECRET').value, workspaceId: config.cloud?.workspaceId });
        args['pull-only'] = true;
        args['push-only'] = false;
      }
      const state = await readState(config.paths.state);
      if (args['pull-only'] && args['push-only']) throw new ConfigError('Choose --pull-only or --push-only.');
      if(args.lifecycle&&args['push-only'])throw new ConfigError('--lifecycle requires a pull; omit --push-only.');
      const selection = { includeWanted: args['include-wanted'] === true, ledgerIds: config.cloud?.ledgerIds ?? null };
      if (args['dry-run']) { out(JSON.stringify({ network: false, rows: args['pull-only'] ? [] : syncPlan(ledger.entries, state, selection) }, null, 2)); return 0; }
      const connection = cloudConnection(config, env);
      if (!connection.origin) { err('no cloud origin — run agentlinkops connect'); return 2; }
      if (!connection.token && !connection.auth) { err(keySetup(connection.origin)); return 2; }
      if (!connection.projectId) { err('no project id — run agentlinkops connect'); return 2; }
      const client = createClient({ ...connection, fetchImpl });
      let next = { ...state };
      let pushFailed = false, importReceipts = [];
      const status = args.json ? err : out;
      if (!args['pull-only']) {
        const pushed = await pushExpectations(client, ledger.entries, state, { projectId: connection.projectId, ...selection });
        next.watches = pushed.watches;
        importReceipts=pushed.receipts;
        status(`pushed ${pushed.pushed} (${pushed.created} new, ${pushed.retired} retired, ${pushed.local} kept local)`);
        for (const failure of pushed.failed.slice(0, 20)) status(`  ${failure.id}: ${failure.code} ${failure.message}`);
        if (pushed.failed.length) status(`  ${pushed.failed.length} entr(ies) the cloud refused, listed above`);
        const metadata=importReceipts.flatMap(receipt=>receipt.rows).filter(row=>row.placement);
        if(metadata.length)status(`Placement metadata: ${metadata.filter(row=>row.placement.retained.length>0).length} rows retained, ${metadata.filter(row=>row.placement.skipped.length>0||row.placement.unsupported.length>0).length} rows with skipped fields. Use --json for the receipt.`);
        pushFailed = pushed.failed.length > 0;
      }
      if (!args['push-only']) {
        const snapshots = [];
        const recovery = {
          recoverInvalidCursor: args['recover-cursors'] === true,
          onSnapshot: async (snapshot, feed) => {
            const path = join(config.dir, `snapshot-${feed}-${Date.now()}-${crypto.randomUUID()}.json`);
            await writeFile(path, `${JSON.stringify(snapshot, null, 1)}\n`, {encoding: 'utf8', flag: 'wx', mode: 0o600});
            snapshots.push({feed, path});
          },
        };
        const pulled = await pullEvents(client, next, {
          ...recovery,
        });
        // Two feeds, two cursors. They are pulled separately and written separately, so an
        // expiry on one cannot move the other.
        const targets = await pullTargetEvents(client, next, recovery);
        const index = await watchIndex(client, next);
        if(args.lifecycle)next.lifecycle=await pullLifecycleMirrors(client,next,{projectId:connection.projectId,index,ledgerIds:selection.ledgerIds??ledger.entries.map(entry=>entry.id)});
        const { fresh, duplicates } = await persistPulledHistory(config, pulled.events, targets.events, index);
        await afterHistoryPersisted?.();
        next.cursors = { ...(next.cursors ?? {}), events: pulled.cursor, target_events: targets.cursor };
        next.gaps = [...(next.gaps ?? []), ...pulled.gaps, ...targets.gaps];
        status(`pulled ${pulled.events.length} event(s) over ${pulled.pages} page(s), ${fresh.length} observation(s)${duplicates.length ? `, ${duplicates.length} already held` : ''}`);
        if (targets.events.length) status(`pulled ${targets.events.length} target event(s) over ${targets.pages} page(s)`);
        // A gap is stated, never inferred. An empty feed means nothing happened; an expired
        // cursor means something happened and is gone.
        for (const gap of [...pulled.gaps, ...targets.gaps]) {
          const snapshot = snapshots.find(item => item.feed === gap.feed);
          status(`  RESYNC ${gap.at}: ${gap.reason}; ${snapshot ? `snapshot saved to ${snapshot.path}` : 'current-state snapshot applied'}`);
        }
      }
      await writeState(config.paths.state, next);
      await afterStatePersisted?.();
      if(args.json)out(JSON.stringify({projectId:connection.projectId,importReceipts},null,2));
      return pushFailed ? 2 : 0;
    }

    if (command === 'check') {
      if (ledger.problems.length) { reportProblems(ledger.problems, 'ledger line(s)', err); return 2; }
      const state = await readState(config.paths.state);
      const selected = selectEntries(ledger.entries, { filter: args.filter === true ? null : args.filter });
      const entries = args.all ? selected : dueEntries(selected, lastCheckedMap(state, selected));
      if (!entries.length) { (args.json ? err : out)(`nothing due (${plural(selected.length, 'entry', 'entries')} in scope; pass --all to recheck)`); return 0; }
      if (!args.json) err(`checking ${plural(entries.length, 'entry', 'entries')}…`);
      const rows = await runCheck(entries, {
        concurrency: Number(args.concurrency ?? config.defaults.concurrency ?? DEFAULTS.concurrency),
        timeoutMs: Number(args.timeout ?? config.defaults.timeoutMs ?? DEFAULTS.timeoutMs),
        hostDelayMs: Number(args['host-delay'] ?? config.defaults.hostDelayMs ?? DEFAULTS.hostDelayMs),
        fetchImpl: localFetchImpl,
      });
      // The mirror records changes; `state.json` records activity. Appending a row that says
      // the same thing as the one above it is 2 KB of git churn per link per run, and the only
      // thing it adds is work for a later compaction.
      const { changed, repeated } = selectChanged(rows, state);
      await appendObservations(config.paths.observations, changed);
      await writeState(config.paths.state, applyRun(state, rows));
      const summary = summarize(entries, rows);
      const exitCode = args['fail-on-unknown'] && summary.counts.unknown ? 1 : summary.exitCode;
      if (args.json) { out(rows.map(row => JSON.stringify(row)).join('\n')); return exitCode; }
      for (const { entry, row } of summary.appeared) out(`APPEARED  ${entry.id}  ${entry.source}  (${row.occurrences} occurrence(s))`);
      for (const { entry, row } of summary.failures) out(`ABSENT    ${entry.id}  ${entry.source}  [${row.reason}]`);
      out(`\n${JSON.stringify(summary.counts)}`);
      out(`${plural(changed.length, 'observation')} recorded, ${repeated.length} repeated an answer already on file`);
      if (summary.counts.unknown) {
        out(`${plural(summary.counts.unknown, 'page')} could not be concluded. An unknown is not a lost link; run \`agentlinkops status\` for the reasons.`);
      }
      return exitCode;
    }

    err(`unknown command: ${command}\n\n${USAGE}`);
    return 2;
  } catch (error) {
    if (error instanceof ConfigError) { err(error.message); return 2; }
    if (command === 'sync' && args['recover-cursors'] === true && error instanceof CloudError) {
      err(JSON.stringify({error: {code: error.code, status: error.status, next: 'Keep this project ledger and its history. Resolve authorized read access for the configured project, then retry agentlinkops sync --pull-only --recover-cursors. Do not broaden grants or replay remote writes.'}}));
      return 2;
    }
    if (command === 'sync' && error instanceof CloudError && error.status === 0 &&
        ['CLOUD_TIMEOUT', 'CLOUD_NETWORK_ERROR'].includes(error.code)) {
      // A local transport failure cannot establish whether a write committed.
      // Print trusted recovery guidance, never attached exception/server text.
      err(`agentlinkops: ${error.code}\nThe request outcome is unknown. Check the operation result before sending it again. Keep this project ledger and its history. Inspect accessible watches and their local references with agentlinkops sync --pull-only --recover-cursors. Do not broaden grants or replay remote writes.`);
      return 2;
    }
    err(`agentlinkops: ${error?.message ?? error}`);
    return 2;
  } finally {
    if (syncLock) await syncLock.release();
  }
}
