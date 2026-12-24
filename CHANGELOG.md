# Changelog

All notable changes to the `agentlinkops` package are recorded here. The version follows the
plugin manifests in `.claude-plugin/` and `.codex-plugin/`.

## 0.6.28

- Review access requests and create keys in **Settings → Integrations → AI tools and API keys**.
- The CLI now lists `get_article_reviews` and `manage_article_review` for Campaigns. An authorized assistant still needs to pick up each request.

## 0.6.27

- [Create an account](https://app.agentlinkops.com/sign-up) and verify your email to create a workspace. You can import a list or monitor one link you already know. Review the schedule and allowance before confirming.

## 0.6.26

- After preparing a first pitch, your agent can keep it in your existing workflow, set it up in Outreach CRM, or leave it as a draft for later.

## 0.6.25

- Set a report’s preparation date with `--prepared-on YYYY-MM-DD`. Reports use the current ledger. Save the exported HTML or JSON to preserve a client’s delivered copy.
- Command search recognizes requests for the saved check that confirmed a loss.

## 0.6.24

- CLI diagnostics omit citation-engine setup while collection is unavailable.
- CSV import accepts supplier timestamps with a time zone and optional fractional seconds, stored in UTC to millisecond precision. An invalid timestamp produces one option error before any rows are processed.

## 0.6.23

- Backlink lookup results identify their source as `backlink_index`. When the index supplies a Domain strength
  score, `provider_metrics.backlink_index.domain_from_rank` gives its value on the original 0–1,000 scale.
- To import a backlink index CSV with `url_from` and `url_to` columns, use `--from backlink_index`.
  Commands that use the previous import preset name still work.

## 0.6.22

- Read the connected workspace, client label, effective scopes and website access with `get_connection`.
- Find saved campaign records across four record types with `lookup_campaign_records` and recover verification jobs by their original keys with `get_prospect_verifications`.
- Inspect the workspace allowance that controls new checks. Use `get_link_summary` with a UTC window to read watch coverage by website.
- Use `agentlinkops sync --json` to keep import receipts, including which registry-supplied fields were retained.

## 0.6.21

- Remove scheduled competitor refresh, AI citation collection and scheduled domain rank from the launch catalog. On-demand competitor research and scoped reads of retained evidence remain available.
- The standalone Campaigns skill includes local draft review and handoff to your outreach tool.
- `exec call --json` preserves the selected JSON or CSV format for saved profile and growth records.

## 0.6.19 (unreleased)

- The offline command catalog now matches the production customer catalog (165 commands in 15 toolsets). It adds the contact, prospect and outreach-outcome commands, which production lists, and leaves out the command families that are off there: domain overviews, owned-corpus competitor lookups, paginated competitor analyses, scheduled competitor refresh and weekly review checkpoints. Those commands stay registered on the server. While their service is off, a call starts no new work and returns a configuration error, and saved overviews, analyses and refresh schedules stay readable by ID. `agentlinkops tools --refresh` lists what the connected server offers.
- A new `competitor-comparison` toolset has five commands. `get_competitor_comparison` puts saved competitor lookups side by side. `get_competitor_matrix` lists the referring sites across your website and each saved lookup, with filters such as sites not found linking to you in your saved data. Both read saved rows only and start no lookup, check or credit charge. `suggest_competitors`, `propose_competitors` and `decide_competitor_suggestion` keep a list of proposed competitors with their reasons. A rejected site stays off the list, and a new proposal for it is skipped, until you restore it. None of the five changes the competitor set or starts a lookup.
- Link reads (`list_link_watches`, `get_link_watch` and `export_link_watches`) add `reach`: why the latest check ended as it did, as a reason code, a reason class, a sentence and a next step, in the same words the console uses. It is null for a Live link and when no check has saved a reason yet.
- `update_link_watch` accepts `note` and `markedFine` for a single link, sent without other changes. A note is free text up to 2,000 characters; null or an empty string clears it. `markedFine: true` marks a link that is not Live as fine. The mark records who set it. It is not a check, and the next conclusive check clears it. `markedFine: false` removes it.
- Local checks tell a gone site apart from a removed link. When a complete page no longer has the link and reads as a parked, for-sale, expired, suspended, coming-soon or default server page, the result is `source_unavailable` with a `site_gone_*` reason instead of `absent`. The site may come back, so the link is not reported as removed, and `agentlinkops check` does not fail on it.
- `agent setup --pack DIR` installs the optional content and SEO packs from a built pack directory, and the content pack is no longer held. Both packs are Apache-2.0. Their skills install only when you choose them with `--skill ID` or `--all-skills`, and choosing them does not configure MCP.
- `get_link_summary` is a core command on every view.
- `list_events` accepts `since` for link and target events. The read starts before the earliest retained event at or after that time, and `retention_limited: true` means retention may have removed matching events. A citation-feed read with `since` is refused; continue it from the saved cursor.

## 0.6.18 (2026-11-08)

- TLS failures are named, not retried: REST and MCP clients raise `CLOUD_TLS_UNTRUSTED` or `CLOUD_TLS_INVALID` and say the request was not sent. `agentlinkops doctor` names the certificate failure and its fix on the `cloud` line, and a new `tls` line reports whether `NODE_EXTRA_CA_CERTS` is set and how many certificates it adds. A trust-chain error can come from an incomplete server chain or an untrusted network root.
- CLI messages and the connect and CLI references teach one key variable, `AGENTLINKOPS_API_KEY`; the older names are still read, and the `LINKTRAIL_TOKEN` warning names the new one.
- The offline command catalog adds `list_domain_baseline_groups`, `get_client_link_report` and `get_client_results_report` (159 commands).
- The `import --json` preview now returns one JSON object with counts, rejection reasons, duplicates and accepted `candidates`. Update callers that decoded a JSON string containing JSONL to read the object directly. The preview keeps `written:false` and writes no ledger or cloud data.

## 0.6.17 (2026-11-08)

- The offline command catalog carries the November 7 hosted contract: `estimate_usage` lookup quotes report `searches` (searches left today under the daily limit that Find backlinks searches and competitor lookups share) on every plan, including shared-credit plans, and the Find backlinks and competitor lookup reads carry the shared `progress` block with an honest stalled state.
- The agent reference tells agents to read `searches` before a lookup and that Find backlinks searches and competitor lookups report progress the same way check jobs do.

## 0.6.16 (2026-11-05)

- First npm release since 0.6.13. It carries the source changes recorded below for 0.6.14 and 0.6.15, including the refusal of an activity state written by a newer CLI.
- The agent reference separates hosted command discovery from installed local CLI features. Refreshing the catalog does not install a newer CLI; an upgrade must use a version available through the customer's chosen channel.
- The campaigns skill no longer points to AI citation panels. AI citation measurement is not part of the AgentLinkOps offer. The local `agentlinkops citation` commands stay for existing panels. The README keeps a short note about them, and the package keywords drop the citation terms.
- Update the MCP client and server SDKs to 2.3.1, undici to 7.30.1 and zod to 4.6.7. The production dependency audit of the 0.6.16 candidate flagged the earlier versions for published security advisories.
- The default plugin and npm build contain exactly five product skills: connect, discovery, campaigns, CRM and assets. Individual archives include required references and Python resources. The separate optional content target remains held on source-rights and dependency qualification; older optional artifacts and customer selections are preserved.
- CLI setup keeps its connection-only default and additive selections. Selecting a separate optional pack does not configure MCP or require the connection skill.
- The recipe catalog (1.0.11) adds the planned internal-link improvement workflow with explicit evidence, permissions, effects and recovery. The campaign preparation reference adds ranked ideas and version-bound review, and separates prospect saving from verification and monitoring. These source changes retain their unrun qualification gates.

## 0.6.15 (2026-10-19, source only; not published to npm)

- List 152 hosted customer commands in 13 toolsets while webhook delivery is off. Keep operator commands out of customer discovery. Hosted citation and AI classification automation commands remain callable by known name for compatibility, with existing access checks.
- Keep manual link types, tags, placement metadata and history available. The free local citation panel and its CLI workflows remain listed.
- Use the same 0.6.15 identity for the CLI, plugin and generated agent reference. npm's previous published version was 0.6.13; 0.6.14 was already used in public source and agent references but was never published to npm.

## 0.6.14 (source only; not published to npm)

- Connect the CLI without environment variables or IDs. `agentlinkops connect` asks for an API key from the Agent page, checks it, and saves it outside the repository: in the macOS Keychain, or in a mode 600 file under `~/.agentlinkops/keys` on Linux. The key names its workspace. With a ledger in the folder, `connect` maps the ledger to the workspace's only website, or prints one command per website to choose from.
- Send cloud commands to `https://app.agentlinkops.com` when no origin is configured. Without a key, `call` now says to run `connect` instead of failing with `NO_CLOUD_ORIGIN`.
- End `agent setup` with the sign-in and approval steps for each client. On a terminal it also offers to connect the CLI; pressing Enter skips it.
- Refuse an activity state written by a newer CLI (`state.json` format above 3) with `UNSUPPORTED_STATE_VERSION` before loading, reducing or writing it. The original state and history stay unchanged.

## 0.6.13 (2026-10-10)

- Show the latest attempt, conclusive source check and link verification separately in status, fleet and reports. Unknown checks retain the previous link verification for the same placement.
- Add `chronology pull` for saved placement history on compatible hosted versions and `chronology export` for frozen local pages. Exports retain denied origins, history gaps and partial paging.
- Preserve existing frozen version-two reports and reject exports that would replace an input or existing file.

## 0.6.12 (2026-10-07, source only; not published to npm)

- Check every watch import result before updating sync mappings or reporting progress. Reject incomplete, duplicate or out-of-range results without resending the request.
- Show inspection and read-only cursor recovery steps after a sync timeout or lost connection. Keep the project ledger and history while the write outcome is unknown.
- Test multi-batch imports and uncertain responses in the assembled CLI package.

## 0.6.11 (2026-10-06)

- Keep `check --json` stdout limited to observation rows. Send empty-ledger, not-due and filter notices to stderr.
- Reject malformed ledger rows with line numbers and exit with status 2 before fetching or updating customer records.
- Apply `--fail-on-unknown` to JSON and human output. Unknown observations remain nonfailing by default.
- Detect duplicate placements across import batches and retain their original file line numbers.

## 0.6.10 (2026-10-06)

Inspect the installed version's help before using selectors; older published versions
may install the full pack.

- Default agent setup to the connection skill, its reference and detected-client connection setup. A connection-only upgrade retains previously installed optional payloads.
- Select optional skills and versioned recipes with repeatable `--skill ID` and `--recipe ID`; choose the complete pack explicitly with `--all-skills`.
- Refuse targeted skill removal while an installer-owned dependent recipe survives, including a preserved customer-edited body. Untrusted dependency metadata also refuses removal. Preview joint recipe/skill removal after reconciling edits, or preview a complete uninstall without selectors. Customer records and existing file/configuration custody rules remain in place.
- Let customers choose their editorial process, tools and records. Publisher guidance and the bundled CRM are optional; selected recipe recovery no longer requires an unselected campaign recipe.
- Make the supplied-link check visible before hosted examples. It fetches the source page without an account, repository, ledger, CRM or publisher recipe and retains observation uncertainty.

## 0.6.9 (2026-09-25)

- Read ChatGPT citations in the current anonymous layout, where inline citations and source pills are buttons carrying their sources as JSON. 0.6.8 read only anchor links and recorded these answers as unknown. Code-copy, table-copy and entity controls are recognized as non-citations; any other unrecognized control still keeps the answer unknown.
- Verify the prompt before and after submitting: the composer must hold the whole panel prompt (one refill, otherwise a retriable unknown), and the submitted turn must match it. 0.6.8 could submit a truncated prompt and score the answer to a different question.
- Find the current anonymous ChatGPT composer (`textarea#mobile-composer-prompt`) directly instead of through the broad fallback.
- Treat a ChatGPT failure message shown as the assistant turn ("Something went wrong...") as a retriable unknown. 0.6.8 recorded it as an answer and a false not-cited observation.
- Name the kinds of unrecognized element (tag and role counts, never URLs or text) when an anonymous ChatGPT answer's citations cannot be read and the observation stays unknown.
- End the virtual display (Xvfb) when a browser measurement process is killed or crashes. A detached watchdog stops Xvfb within five seconds of the process disappearing and only signals the pid while it is still Xvfb. It stays armed if a normal close cannot be confirmed.

## 0.6.8 (2026-09-20)

- Recognize the anonymous ChatGPT response layout and use the latest visible assistant response consistently when reading answers and citations. Exclude user messages and response controls from answer text.
- Read citation URLs from a newly opened anonymous Sources panel after one normal click on the latest response's Sources control. Require the exact controlled panel layout, visible publisher-label coverage and three matching valid reads; unresolved, hidden, ambiguous or changed evidence remains unknown.
- Correct the bundled agent reference version. Package, web and documentation preflight checks now reject stale reference versions or mismatched generated copies.

## 0.6.7 (2026-09-20)

- Default browser citation measurement to accountless mode. Saved session files are ignored unless `AGENTLINKOPS_BROWSER_AUTH=saved-session` is explicitly selected.
- Reject custom launch, environment, extension and Firefox-preference overrides in accountless mode. Proxy admission remains required; direct diagnostics still need explicit authorization and configuration.
- Keep anonymous login walls, blocked pages and failed answers unknown. Accountless mode does not guarantee that a provider will answer.

## 0.6.6 (2026-09-20)

- Retain supplied browser usage receipts in a bounded local journal after each attempt and cleanup. Missing meter values remain unknown; failed writes stop the run.
- Close browser adapters after failed runs and admission errors. Cleanup uncertainty stays explicit in retained receipts.
- Check citation files against their recorded observation hashes before freezing reports or uploading evidence. Changed or unreferenced files cannot silently add samples.
- Include retained inspection-attempt status and rolling website quota in the command response schema.

## 0.6.5 (2026-09-20)

- Browser measurement requires a configured proxy. Authorized direct diagnostics need an explicit setting; missing proxy configuration never selects direct traffic.
- Bound proxy acquisition, callback and cleanup waits. Failed cleanup quarantines the lease and blocks reuse; errors exclude provider details that could contain credentials.
- Keep supplied usage measurements separate from estimated costs. The standard URL proxy has no meter, and engine callback receipts are not persisted by the CLI runner.

## 0.6.4 (2026-09-20)

- Import and export immutable local IndexNow submission receipts, with hashes and replay checks. These commands send no submissions.
- Join each submission attempt to later retained index observations for the exact URL and project. JSON and CSV preserve source, date, reason and unknown results.
- Submission responses remain received, validation pending, failed or unknown. Later Google observations do not verify indexing by an IndexNow participant or establish that submission caused indexing.

## 0.6.3 (2026-09-20)

- Agent installation preserves customer edits and supports previewed removal and interrupted-install recovery.
- Four versioned recipes ship within the existing five product skills, with native Codex discovery and bounded recovery evaluation.
- Admission and disavow commands expose rule checks, retained decisions and deterministic customer-owned exports. Approval requires a signed-in owner or administrator.
- Lifecycle commands retain supplied deal metadata in currency minor units. Explicit lifecycle sync mirrors hosted facts without overwriting the local ledger.
- The command catalog includes retained profile distributions, per-widget exports and historical link location evidence. Unknown evidence remains unknown.

## 0.6.2 (2026-09-20)

- Citation panels support competitor targets and explicit locale contexts. New panels default to the free mock engine; prompt suggestions remain editable.
- Citation reports show bounded epoch history, retained evidence and unknown results. Local cadence commands preserve configured paths and require explicit webhook opt-in.
- Citation statistics retain null rates for all-unknown samples and add supplemental confidence sequences and exploratory change candidates. These do not establish a real-world change date.
- Google AI Overview ingestion validates supplier responses and provenance. Live use requires configured credentials and a budget; missing credentials never select fixture results.
- Cloud-synced link receipts preserve content hashes and checker metadata when the hosted event supplies them.
- Packaging follows dynamic imports and retains the maintained browser providers, with declared runtime dependencies.

## 0.5.1 (2026-09-17)

- The plugin's `.mcp.json` ships in the tarball. 0.5.0 left it out, so a marketplace install
  got the skills but no MCP server entry; the package build now carries and requires it.
- Package identity: `author` is AgentLinkOps (https://agentlinkops.com); `repository` and
  `bugs` point at `sunlover7/agentlinkops-cli`. No personal identity in the registry metadata.
- `agentlinkops citation run PANEL.json --engine chatgpt:web-own-browser`: measures the
  consumer UI through the customer's own Camoufox browser instead of an API, with a screenshot
  of every answer in the evidence. `--engine NAME[:PROVIDER]` overrides the panel's engine list.
  `playwright-core` is an optional dependency; `doctor` reports the browser stack as a skip,
  never a failure, when it is absent (API and mock engines need none of it).
- Repository: CI on every push and a tag-driven release workflow that publishes through npm
  trusted publishing with provenance.

## 0.5.0 (2026-09-16; DP-0036 agent surface)

- `agentlinkops tools [TOOLSET]`, `agentlinkops describe NAME` and `agentlinkops call NAME`:
  the three discovery verbs, answered offline from the bundled catalog snapshot (`--refresh`
  reads the live one). The index prints each toolset's summary; `call` adds `--set`,
  `--dry-run` and `-y`, and retired command names resolve to their canonical command.
- `agentlinkops agent setup` and `agentlinkops agent status`: install the skill pack and the
  right MCP view for each detected client (Claude Code, Codex, Cursor, Gemini CLI, Hermes)
  without storing a credential.
- Skill pack v2: the new `agentlinkops-connect` skill (views, verbs, evidence rules), per-client
  `allowed-tools` and Codex `agents/openai.yaml` metadata, the plugin's `.mcp.json`, and a
  discovery index with deterministic per-skill archives served at
  `/.well-known/agent-skills/index.json`.
- Skill-first onboarding (DP-0037): `agentlinkops skill [--url]` prints the agent reference
  that ships inside the connect skill (`references/agentlinkops.md`); the connect skill is a
  stub that has the agent read it once per session; `init`, a terminal `tools` and
  `agent setup` point at it once. The discovery index now follows the Agent Skills discovery
  specification (`$schema`, `type: archive`) so `npx skills add https://agentlinkops.com`
  installs the four product skills; the content pipeline sits behind
  `https://agentlinkops.com/content`.
- `agentlinkops check --source URL --target URL [--out FILE]`: one accountless local check that
  produces a portable result artifact, and `agentlinkops adopt-result FILE` to save that artifact
  into a ledger once, validated and under the ledger writer lock.
- `agentlinkops setup --plan --goal verify-links|prepare-campaign|build-content [--mode …]`: a
  read-only setup plan from metadata-only workspace inspection; no writes, network or account.
- `agentlinkops receipt history --performance FILE.json`: attaches dated Search Console and
  optional GA4 context from the local context files beside a claim, without claiming causation.
- `node cli/context-mcp.js --root DIR`: the repository-local stdio MCP host for the eight
  context tools. Adds the runtime dependency `@modelcontextprotocol/server` 2.0.0.

## 0.4.0 (2026-09-15)

First public release under the Apache License 2.0.

- `agentlinkops` command: `init`, `add`, `check`, `status`, `diff`, `report`, `import`, `adopt`,
  `sync`, `connect`, `doctor`, `migrate`, `tools`, `call`, `fleet`, `platforms`, `context`,
  `mix`, `receive`, `receipt`, `fmt` and `compact`.
- `linktrail` alias: runs the same command with a one-line notice on stderr. The alias, the
  `LINKTRAIL_*` environment variables and the `.linktrail/` ledger directory stop working on
  2026-10-15; `agentlinkops migrate` renames the directory.
- Shared verifier (`src/verifier/`): the module the hosted service runs, unchanged.
- Import adapters for Ahrefs, Semrush, Majestic, Moz, Linkody, Google Search Console and backlink
  index exports, with an explicit `--map` for generic CSV layouts.
- Agent plugin manifests and skills (`agentlinkops-crm`, `agentlinkops-campaigns`,
  `agentlinkops-assets` and the content-pipeline skills), campaign templates and the Python
  CRM helper.
- Dependencies declared instead of vendored: parse5 8.0.1 and zod 4.6.0.
