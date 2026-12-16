# agentlinkops

<!-- generated:customer-catalog begin -->
Pack version 0.6.20. 149 commands in 14 toolsets.
<!-- generated:customer-catalog end -->

A backlink ledger that lives in your repository. `agentlinkops check` fetches a source page,
looks for the link you declared and records an observation with the HTTP status, redirect
chain, robots posture and a SHA-256 of the fetched bytes. Page HTML never enters the repository.
A check that cannot conclude says `unknown` with a named reason, and unknown never means the
link was removed.

The CLI imports the same verifier module the hosted AgentLinkOps service runs, and its tests
assert both paths return the same shape. The hosted checks, evidence store and MCP server are a
separate service; this package is the local half and needs no account.

## Give your agent AgentLinkOps

Use Node.js 22.13 or later. Choose a supplied-link check or a hosted task, then inspect
the installed version's help before selecting guidance.

1. **Inspect setup and choose guidance.** CLI 0.6.10 installs the connection skill
   and its reference by default, with MCP setup for detected clients. Select optional
   guidance explicitly. Setup stores no credential and reports changes. CLI 0.6.9
   and earlier can install the complete pack. Native-client acceptance remains
   separate from package checks.

   ```sh
   npx -y agentlinkops --help
   npx -y agentlinkops agent setup
   ```

   With the `skills` CLI instead: `npx -y skills add https://agentlinkops.com`, then add
   `https://app.agentlinkops.com/mcp` as a remote HTTP MCP server in your client.
   On a version whose help supports selection, use `agentlinkops agent setup --skill ID`
   or `--recipe ID` for optional guidance; repeat either flag for several choices.
   Without `--pack`, `--all-skills` selects only this product pack's skills. Separate optional packs
   require `--pack DIR`. Customer instructions and records
   remain the customer's choice.

   Preview `agentlinkops agent remove --recipe ID` or `--skill ID` before adding
   `--apply`. The installer refuses skill removal while a recipe it owns still
   needs the skill. Keep the skill or select both that recipe and its skill after
   reconciling customer edits. The installer preserves edited recipe bodies, which
   can still block joint removal.
   For an intended complete uninstall, preview
   `agentlinkops agent remove --scope project` (or `user`), then add `--apply`.
2. **Sign in for a chosen hosted task.** The client opens the AgentLinkOps sign-in;
   you pick the account, workspace and scopes. Nothing is pasted into a chat.
   A supplied-link check needs no account or hosted connection.
3. **Verify hosted access when needed.** Ask your agent to list your AgentLinkOps
   projects, or run `agentlinkops doctor`.
4. **Check a placement.** Ask: "check whether [publisher page] links to [my page], show the
   dated observation and any uncertainty." No account yet? The same verifier runs locally:

   ```sh
   npx -y agentlinkops check --source https://publisher.example/resources --target https://your-site.example/guide --scope exact --json
   ```

   This fetches a public source page and returns an observation; no repository,
   ledger, CRM or publisher recipe is required. Read the state and evidence limits,
   including an unknown result. A returned result does not establish presence.

Run `agentlinkops skill` to read the [agent reference](https://agentlinkops.com/SKILL.md).
The local check works without an account. You can [check a backlink in your browser](https://agentlinkops.com/tools/backlink-checker/) or [connect Claude Code or Codex](https://docs.agentlinkops.com/guides/connect-mcp).
The `agentlinkops` account publishes the package on npm. [Browse the source](https://github.com/sunlover7/agentlinkops-cli).

## Install the CLI on its own

```sh
npm install -g agentlinkops
agentlinkops --help
```

Or run it once without installing:

```sh
npx -y agentlinkops check --source https://publisher.example/resources --target https://your-site.example/guide --scope exact --json
```

## Check one link with no account

Check a supplied pair from any working directory, without creating a ledger:

```sh
agentlinkops check --source https://publisher.example/resources --target https://your-site.example/guide --scope exact --json
```

If you choose to retain expected links in a repository ledger, use the optional
local workflow:

```sh
cd your-repository
agentlinkops init
agentlinkops add --source https://publisher.example.com/resources --target https://example.com/guide --intent expected
agentlinkops check
agentlinkops status
```

`init` creates `.agentlinkops/` with an empty ledger. `add` writes one entry. `check` fetches
the source page and appends an observation to the mirror. `status` names every entry whose
observations disagree with its intent and proposes the edit; applying it is a commit you make.

Ledger checks return `0` when no expected placement is conclusively absent and `1` when
an expected placement is observed absent with complete evidence. Unknown observations do
not fail a run by default. Pass `--fail-on-unknown` to return `1` for an unknown result
in text or JSON output. Usage, configuration and malformed-ledger errors return `2`.

`agentlinkops doctor` verifies the ledger, the verifier self-test, cloud reachability and the
token, and prints a fix line for anything that fails.

## The ledger

Intent and fact never share a file. You write intent; the verifier writes fact.

```
.agentlinkops/
  config.json          project identity, cloud origin, defaults. Yours, committed
  links.jsonl          the ledger: intent. Yours, committed
  observations.jsonl   fact mirror, tool-owned, committed
  events.jsonl         cloud event mirror by cursor, tool-owned, committed
  candidates.jsonl     imported and discovered rows, tool-owned, committed
  state.json           cursors and last-check marks, tool-owned, committed
```

One ledger entry:

```json
{"id":"lk_9f3ac1","intent":"expected","source":"https://publisher.example.com/resources","target":"https://example.com/guide","scope":"exact","expect":{"anchor":"guide","rel":["nofollow"]},"cadence":"daily","ref":"q3-resource-pages/441","tags":["resource-page"],"added":"2026-09-11","note":"editor confirmed"}
```

Three intents: `wanted` (we want this publisher to link to us; present is the news),
`expected` (it should be there now; absent is the alarm) and `retired` (stop checking, keep
the history). Nothing promotes an entry automatically. `id` is random and permanent, so a
corrected URL keeps its history. Everything is plain JSON Lines, one entry per line, that you
can read without this tool.

## Imports and adoption

Supplier exports import through presets or an explicit column map, and a preview writes nothing:

```sh
agentlinkops import ahrefs-export.csv --target example.com --from ahrefs
agentlinkops import any-export.csv --target example.com --map "source=Referring page URL,target=Target URL"
```

Presets: Ahrefs, Semrush, Majestic, Moz, DataForSEO, Linkody, Google Search Console and generic
CSV. A preset is a convenience over `--map`, never a requirement. Every rejected row is reported
with its line and reason. Count-per-site Search Console exports are refused, because importing
them would invent placements.

An existing SQLite CRM (the reference adapter in `scripts/agentlinkops.py`) adopts into ledger
entries read-only with `agentlinkops adopt crm.sqlite`; there is no reverse direction.

One page can be checked without a ledger or an account: `agentlinkops check --source URL
--target URL [--scope exact] [--json] [--out result.json]` runs the same verifier and prints one
result. `--out` reserves the file before the fetch and refuses to overwrite. A saved result later
joins a ledger with `agentlinkops adopt-result result.json [--intent wanted|expected]`, which
validates the artifact (no raw HTML, a checksum that must match, a state consistent with its
evidence) and appends the entry and observation once under a writer lock.

## Sync with the hosted service

Local commands need no account. Sync pushes expectations and pulls events and evidence
references into the mirror. It never writes into `links.jsonl`.

```sh
export AGENTLINKOPS_API_KEY=...   # from Agent > Create API key in the hosted workspace
agentlinkops connect --workspace WORKSPACE_ID --project-id PROJECT_ID --origin https://app.agentlinkops.com
agentlinkops sync --dry-run
agentlinkops sync
```

[Create an account](https://app.agentlinkops.com/sign-up) and verify your email to create a workspace.
You can import a list or monitor one link you already know. Review the schedule and allowance before confirming.
Hosted checks, the evidence store and the MCP server run separately from the local package.
A new account does not include a funded supplier search.

## Citation commands

The local `agentlinkops citation` commands stay in this package for existing panels.
AI citation measurement is not part of the AgentLinkOps offer, and the hosted service does
not list citation commands for customers. `agentlinkops citation help` describes the local
commands.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `AGENTLINKOPS_API_KEY` | Scoped credential for `connect`, `sync`, `tools`, `call` and the token probe in `doctor`. The older `AGENTLINKOPS_TOKEN` is still read; if both are set they must agree. |
| `AGENTLINKOPS_API_URL` | Hosted origin when it is not in `config.json`. |
| `AGENTLINKOPS_WEBHOOK_SECRET` | Verifies signed deliveries in `agentlinkops receive`. |
| `AGENTLINKOPS_GSC_TOKEN`, `AGENTLINKOPS_GA4_TOKEN` | First-party context commands under `agentlinkops context`. |
| `AGENTLINKOPS_PROXY_URL` | Proxy URL for browser measurement; credentials are never printed. |
| `AGENTLINKOPS_BROWSER_EGRESS` | Defaults to `proxy-required`; `direct-diagnostic` explicitly permits an authorized diagnostic without a proxy. |
| `PERPLEXITY_API_KEY` | Live engine credential for `agentlinkops citation`. Presence is reported by `doctor`; the value is never printed. |

No value is ever printed. The `LINKTRAIL_*` spellings, the `linktrail` command and a `.linktrail/`
ledger directory are still accepted with a one-line notice on stderr until 2026-10-15; run
`agentlinkops migrate` once to rename the directory. It refuses to merge or delete anything.

## Agent plugin

The package doubles as a plugin: `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`
point at five product skills in `skills/`: connect, discovery, campaigns, CRM and assets.
`agentlinkops agent setup` keeps the connection-only default; `--skill` and `--recipe`
add explicit selections. `--all-skills` selects this pack's five skills. Upgrades retain
older optional selections and customer edits until explicit removal.

Two optional packs sit outside this package, and both are Apache-2.0. The content pack holds
drafting, humanizing, text cleanup, internal-linking and pre-publish review workflows. The SEO
pack holds on-page audit, technical setup, topical map, entity coverage, content freshness,
factual consistency, link reclamation and site migration workflows. Install one with the
`skills` CLI: `npx -y skills add https://agentlinkops.com/content` or
`npx -y skills add https://agentlinkops.com/seo`. `agentlinkops agent setup --pack DIR` takes the
`skills` directory of a built pack instead; its skills install only when you choose them with
`--skill ID` or `--all-skills`. An optional pack alone does not configure AgentLinkOps MCP. The
product skills' index stays at `https://agentlinkops.com/.well-known/agent-skills/index.json`.

Each standalone product archive includes its required references and Python resources.
Its dependency receipt declares the separately installed CLI, selected recipes and
customer tools. Node.js runs the CLI; Python 3.10 or later runs the optional CRM helper.
Inspect the installed version and help before using a local feature. Refreshing the
hosted command catalog does not install a newer CLI.

## What it does not do

It holds no backlink index, sends no email, verifies no contact address and runs no JavaScript:
observations are static HTML only, and each one says so. Literal IP addresses, reserved hostnames
and non-default ports are refused before any fetch.

## Documentation and source

- Guides: https://docs.agentlinkops.com/guides/first-result and https://docs.agentlinkops.com/guides/connect-cli
- Product: https://agentlinkops.com/
- Source: https://github.com/sunlover7/agentlinkops-cli
- Contract references shipped in this package: `references/cli.md`, `references/disavow.md`, `references/reports.md`

## License

Apache License 2.0. See `LICENSE` and `NOTICE`.
