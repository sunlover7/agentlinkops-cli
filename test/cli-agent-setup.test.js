import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  agentMain,
  locatePack,
  readPack,
  detectClients,
  planMcp,
  DEFAULT_ORIGIN,
} from "../cli/agent-setup.js";
import { AGENT_CLIENTS, MCP_MODES } from "../shared/agent-clients.js";

// DP-0036-T09: one command installs the pack and the right MCP view for every detected client,
// idempotently, without a credential, and never over a file it did not write.

async function fixture(t) {
  // macOS exposes its temporary directory as /var/folders, a symlink to
  // /private/var/folders. The installer correctly refuses symlinked target
  // paths, so give the fixture the canonical path before creating its tree.
  const root = await mkdtemp(join(await realpath(tmpdir()), "agent-setup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home"),
    cwd = join(root, "project"),
    pack = join(root, "pack");
  await mkdir(home, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await mkdir(join(pack, "agentlinkops-connect", "references"), {
    recursive: true,
  });
  await writeFile(join(pack, "agentlinkops-connect", "SKILL.md"), "# agentlinkops-connect\n");
  await writeFile(
    join(pack, "agentlinkops-connect", "references", "agentlinkops.md"),
    "core access reference\n",
  );
  await mkdir(join(pack, "agentlinkops-demo", "references"), {
    recursive: true,
  });
  await writeFile(
    join(pack, "agentlinkops-demo", "SKILL.md"),
    "---\nname: agentlinkops-demo\ndescription: Demo skill for the setup tests.\n---\nDo the demo.\n",
  );
  await writeFile(
    join(pack, "agentlinkops-demo", "references", "notes.md"),
    "reference\n",
  );
  await mkdir(join(pack, "not-a-skill"), { recursive: true });
  return { root, home, cwd, pack };
}
const run = async (argv, o) => {
  const out = [],
    err = [];
  const { minimal = false, ...options } = o;
  if (argv[1] === "setup" && !minimal) argv = [...argv, "--all-skills"];
  const code = await agentMain(argv, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    isTTY: false,
    env: {},
    now: () => "2026-09-16T00:00:00Z",
    ...options,
  });
  return {
    code,
    out: out.join("\n"),
    err: err.join("\n"),
    json: out.length ? JSON.parse(out.join("\n")) : null,
  };
};

test("the pack is read from the skills directory and only directories with a SKILL.md count", async (t) => {
  const { pack } = await fixture(t);
  const skills = await readPack(await locatePack(pack));
  assert.deepEqual(Object.keys(skills), ["agentlinkops-connect", "agentlinkops-demo"]);
  assert.deepEqual(Object.keys(skills["agentlinkops-connect"]).sort(), [
    "SKILL.md",
    "references/agentlinkops.md",
  ]);
  assert.deepEqual(Object.keys(skills["agentlinkops-demo"]).sort(), [
    "SKILL.md",
    "references/notes.md",
  ]);
  await assert.rejects(locatePack(join(pack, "missing")), {
    name: "ConfigError",
  });
});

test("detection reads each client's marker paths and --client forces one", async (t) => {
  const { home } = await fixture(t);
  assert.deepEqual(await detectClients(home), []);
  await mkdir(join(home, ".claude"), { recursive: true });
  await mkdir(join(home, ".codex"), { recursive: true });
  assert.deepEqual(
    (await detectClients(home)).map((c) => c.id),
    ["claude-code", "codex"],
  );
  assert.deepEqual(
    (await detectClients(home, ["hermes"])).map((c) => c.id),
    ["hermes"],
  );
});

test("preview and install target only Codex when Claude Code is also detected", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  await mkdir(join(home, ".claude"));
  await mkdir(join(home, ".codex"));
  const claude = join(cwd, ".mcp.json");
  const codex = join(home, ".codex", "config.toml");
  const receipt = join(cwd, ".agentlinkops", "agent-setup.json");
  const untouched = '{"mcpServers":{}}\n';
  await writeFile(claude, untouched);
  assert.deepEqual((await detectClients(home)).map((client) => client.id), ["claude-code", "codex"]);

  const args = ["agent", "setup", "--client", "codex"];
  const options = { home, cwd, packDir: pack, minimal: true };
  const preview = await run([...args, "--dry-run"], options);
  assert.equal(preview.code, 0, preview.err);
  assert.deepEqual(preview.json.clients.map((client) => client.id), ["codex"]);
  assert.equal(await readFile(claude, "utf8"), untouched);
  for (const file of [codex, receipt, join(cwd, ".claude"), join(cwd, ".agents")])
    await assert.rejects(stat(file), { code: "ENOENT" });

  const applied = await run(args, options);
  assert.equal(applied.code, 0, applied.err);
  assert.deepEqual(applied.json.clients.map((client) => client.id), ["codex"]);
  assert.equal(applied.json.clients[0].mcp.action, "written");
  assert.match(await readFile(codex, "utf8"), /\[mcp_servers\.agentlinkops\]/);
  assert.equal(await readFile(claude, "utf8"), untouched);
  await assert.rejects(stat(join(cwd, ".claude")), { code: "ENOENT" });
  const saved = JSON.parse(await readFile(receipt, "utf8"));
  assert.deepEqual(saved.clients, ["codex"]);
  assert.deepEqual(Object.keys(saved.mcp), [codex]);
});

test("setup installs skills and MCP entries per client, records a receipt, and is idempotent", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  for (const dir of [".claude", ".codex", ".cursor", ".gemini", ".hermes"])
    await mkdir(join(home, dir), { recursive: true });
  await writeFile(join(home, ".codex", "config.toml"), 'model = "gpt-5"\n');
  const first = await run(["agent", "setup"], { cwd, home, packDir: pack });
  assert.equal(first.code, 0, first.err || first.out);
  const r = first.json;
  assert.equal(r.origin, DEFAULT_ORIGIN);
  assert.deepEqual(
    r.clients.map((c) => c.id),
    AGENT_CLIENTS.map((c) => c.id),
  );
  const claude = r.clients.find((c) => c.id === "claude-code");
  for (const { id, view } of AGENT_CLIENTS)
    assert.equal(r.clients.find((c) => c.id === id).view, DEFAULT_ORIGIN + view);
  assert.equal(claude.mcp.action, "written");
  assert.deepEqual(JSON.parse(await readFile(join(cwd, ".mcp.json"), "utf8")), {
    mcpServers: {
      agentlinkops: { type: "http", url: claude.view },
    },
  });
  assert.equal(
    await readFile(
      join(cwd, ".claude", "skills", "agentlinkops-demo", "SKILL.md"),
      "utf8",
    ),
    await readFile(join(pack, "agentlinkops-demo", "SKILL.md"), "utf8"),
  );
  assert.ok(
    await stat(
      join(
        cwd,
        ".agents",
        "skills",
        "agentlinkops-demo",
        "references",
        "notes.md",
      ),
    ),
    "codex, cursor and gemini share .agents/skills",
  );
  const codex = r.clients.find((c) => c.id === "codex");
  assert.equal(
    await readFile(join(home, ".codex", "config.toml"), "utf8"),
    `model = "gpt-5"\n\n[mcp_servers.agentlinkops]\nurl = "${codex.view}"\n`,
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(cwd, ".cursor", "mcp.json"), "utf8")),
    { mcpServers: { agentlinkops: { url: r.clients.find(c => c.id === "cursor").view } } },
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(cwd, ".gemini", "settings.json"), "utf8")),
    { mcpServers: { agentlinkops: { httpUrl: r.clients.find(c => c.id === "gemini-cli").view } } },
  );
  const hermes = r.clients.find((c) => c.id === "hermes");
  assert.equal(hermes.mcp.action, "printed");
  assert.equal(hermes.mcp.snippet, `mcp_servers:\n  agentlinkops:\n    url: ${hermes.view}\n    auth: oauth\n`);
  assert.equal(r.next.filter(line => line.includes("AGENT_APPROVAL_REQUIRED")).length, 1);
  assert.ok(
    await stat(
      join(home, ".hermes", "skills", "agentlinkops-demo", "SKILL.md"),
    ),
  );
  assert.ok(r.next.some((n) => /no credential was stored/.test(n)));
  const receipt = JSON.parse(
    await readFile(join(cwd, ".agentlinkops", "agent-setup.json"), "utf8"),
  );
  assert.equal(receipt.installedAt, "2026-09-16T00:00:00Z");
  assert.equal(
    Object.keys(receipt.files).length,
    12,
    "four files each under .claude/skills, the shared .agents/skills and ~/.hermes/skills",
  );

  const again = await run(["agent", "setup"], { cwd, home, packDir: pack });
  assert.equal(again.code, 0);
  for (const c of again.json.clients) {
    assert.equal(c.skills.installed.length, 0, c.id);
    assert.ok(
      ["unchanged", "printed"].includes(c.mcp.action),
      `${c.id} ${c.mcp.action}`,
    );
  }
  const status = await run(["agent", "status"], { cwd, home });
  assert.equal(
    status.json.clients.find((c) => c.id === "cursor").mcp.state,
    "configured",
  );
});

test("setup never overwrites a foreign file, reports conflicts, and --dry-run writes nothing", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  await mkdir(join(home, ".cursor"), { recursive: true });
  await mkdir(join(cwd, ".cursor"), { recursive: true });
  await writeFile(
    join(cwd, ".cursor", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        other: { url: "https://other.example/mcp" },
        agentlinkops: { url: "https://elsewhere.example/mcp" },
      },
    }),
  );
  await mkdir(join(cwd, ".agents", "skills", "agentlinkops-demo"), {
    recursive: true,
  });
  await writeFile(
    join(cwd, ".agents", "skills", "agentlinkops-demo", "SKILL.md"),
    "customer edited this\n",
  );
  const dry = await run(["agent", "setup", "--dry-run"], {
    cwd,
    home,
    packDir: pack,
  });
  assert.equal(dry.json.dryRun, true);
  assert.equal(
    await stat(join(cwd, ".agentlinkops")).catch(() => null),
    null,
    "dry run writes no receipt",
  );
  const real = await run(["agent", "setup"], { cwd, home, packDir: pack });
  assert.equal(real.code, 1, "conflicts exit 1");
  const cursor = real.json.clients.find((c) => c.id === "cursor");
  assert.equal(cursor.mcp.action, "conflict");
  assert.equal(cursor.skills.conflicts.length, 1);
  assert.equal(
    await readFile(
      join(cwd, ".agents", "skills", "agentlinkops-demo", "SKILL.md"),
      "utf8",
    ),
    "customer edited this\n",
    "the customer's file is untouched",
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(cwd, ".cursor", "mcp.json"), "utf8"))
      .mcpServers.other,
    { url: "https://other.example/mcp" },
  );
  assert.ok(real.json.next.some((n) => /edit it by hand/.test(n)));
});

test("a file this command installed is refreshed when the pack changes, and the user scope prints the Claude Code command instead of editing ~/.claude.json", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  await mkdir(join(home, ".claude"), { recursive: true });
  await run(["agent", "setup", "--client", "claude-code"], {
    cwd,
    home,
    packDir: pack,
  });
  await writeFile(
    join(pack, "agentlinkops-demo", "SKILL.md"),
    "---\nname: agentlinkops-demo\ndescription: Demo skill, revised.\n---\nDo the new demo.\n",
  );
  const refreshed = await run(["agent", "setup", "--client", "claude-code"], {
    cwd,
    home,
    packDir: pack,
  });
  assert.equal(refreshed.code, 0);
  assert.equal(
    refreshed.json.clients[0].skills.installed.length,
    1,
    "our own file is replaced",
  );
  assert.match(
    await readFile(
      join(cwd, ".claude", "skills", "agentlinkops-demo", "SKILL.md"),
      "utf8",
    ),
    /revised/,
  );
  const user = await run(
    [
      "agent",
      "setup",
      "--client",
      "claude-code",
      "--scope",
      "user",
      "--origin",
      "https://staging.example",
    ],
    { cwd, home, packDir: pack },
  );
  assert.equal(user.json.clients[0].mcp.action, "printed");
  assert.equal(
    user.json.clients[0].mcp.snippet,
    `claude mcp add --transport http --scope user agentlinkops https://staging.example${AGENT_CLIENTS.find(c => c.id === "claude-code").view}`,
  );
  assert.ok(
    await stat(
      join(home, ".claude", "skills", "agentlinkops-demo", "SKILL.md"),
    ),
  );
  assert.equal(
    await stat(join(home, ".claude.json")).catch(() => null),
    null,
    "never edits ~/.claude.json",
  );
});

test("usage and argument errors are rejected before anything is read or written", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  for (const argv of [
    ["agent"],
    ["agent", "install"],
    ["agent", "setup", "--scope", "global"],
    ["agent", "setup", "--client", "nope"],
    ["agent", "setup", "--origin", "http://insecure.example"],
    ["agent", "status", "--client", "x"],
  ])
    await assert.rejects(
      run(argv, { cwd, home, packDir: pack }),
      { name: "ConfigError" },
      argv.join(" "),
    );
  const none = await run(["agent", "setup"], { cwd, home, packDir: pack });
  assert.equal(none.code, 2);
  assert.match(none.json.next[0], /No agent client detected/);
  const plan = await planMcp(
    AGENT_CLIENTS.find((c) => c.id === "codex"),
    { cwd, home, origin: "https://o.example", scope: "project" },
  );
  assert.equal(
    plan.file,
    join(home, ".codex", "config.toml"),
    "codex config is always user-level",
  );
});

test("edited owned files block the entire upgrade, including MCP changes and new files", async (t) => {
  const f = await fixture(t);
  await run(["agent", "setup", "--client", "claude-code"], {
    ...f,
    packDir: f.pack,
  });
  const target = join(f.cwd, ".claude/skills/agentlinkops-demo/SKILL.md"),
    receipt = join(f.cwd, ".agentlinkops/agent-setup.json");
  await writeFile(target, "customer edits");
  const before = await readFile(receipt, "utf8");
  await writeFile(
    join(f.pack, "agentlinkops-demo", "new.txt"),
    "new publisher file",
  );
  const result = await run(["agent", "setup", "--client", "claude-code"], {
    ...f,
    packDir: f.pack,
  });
  assert.equal(result.code, 1);
  assert.equal(await readFile(target, "utf8"), "customer edits");
  assert.equal(await readFile(receipt, "utf8"), before);
  assert.equal(
    await stat(join(f.cwd, ".claude/skills/agentlinkops-demo/new.txt")).catch(
      () => null,
    ),
    null,
  );
});

test("package sibling scripts, references and templates resolve from installed skills and edited shared files are protected", async (t) => {
  const f = await fixture(t);
  for (const dir of ["scripts", "references", "templates"])
    await mkdir(join(f.root, dir));
  await writeFile(join(f.root, "scripts", "helper.py"), 'print("ready")\n');
  await writeFile(join(f.root, "references", "guide.md"), "retained guide");
  await writeFile(join(f.root, "templates", "draft.json"), "{}");
  // An unpaired sentinel cannot be recreated as OS metadata for a copied file.
  await writeFile(join(f.root, "scripts", "._metadata-sentinel"), "metadata");
  const result = await run(["agent", "setup", "--client", "codex"], {
    ...f,
    packDir: f.pack,
  });
  assert.equal(result.code, 0);
  const base = join(f.cwd, ".agents/skills/agentlinkops-demo");
  assert.equal(
    await readFile(join(base, "../../references/guide.md"), "utf8"),
    "retained guide",
  );
  assert.equal(
    await stat(join(base, "../../scripts/._metadata-sentinel")).catch(() => null),
    null,
  );
  await writeFile(join(base, "../../references/guide.md"), "customer guide");
  await writeFile(join(f.root, "references", "guide.md"), "new guide");
  assert.equal(
    (
      await run(["agent", "setup", "--client", "codex"], {
        ...f,
        packDir: f.pack,
      })
    ).code,
    1,
  );
  assert.equal(
    await readFile(join(base, "../../references/guide.md"), "utf8"),
    "customer guide",
  );
});

test("interrupted apply leaves a durable journal; recovery previews, preserves edits and restores previous bytes", async (t) => {
  const f = await fixture(t);
  await run(["agent", "setup", "--client", "claude-code"], {
    ...f,
    packDir: f.pack,
  });
  const target = join(f.cwd, ".claude/skills/agentlinkops-demo/SKILL.md"),
    old = await readFile(target, "utf8");
  await writeFile(
    join(f.pack, "agentlinkops-demo/SKILL.md"),
    "publisher upgrade",
  );
  await assert.rejects(
    run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
      afterOperation: () => {
        throw Error("interrupted");
      },
    }),
    /interrupted/,
  );
  assert.equal(await readFile(target, "utf8"), "publisher upgrade");
  await assert.rejects(
    run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
    }),
    /recover first/,
  );
  assert.equal((await run(["agent", "recover"], f)).json.status, "preview");
  assert.equal(await readFile(target, "utf8"), "publisher upgrade");
  await writeFile(target, "concurrent customer edit");
  await assert.rejects(
    run(["agent", "recover", "--apply"], f),
    /Customer edits conflict/,
  );
  assert.equal(await readFile(target, "utf8"), "concurrent customer edit");
  await writeFile(target, "publisher upgrade");
  assert.equal(
    (await run(["agent", "recover", "--apply"], f)).json.status,
    "recovered",
  );
  assert.equal(await readFile(target, "utf8"), old);
});

test("removal previews then removes only unchanged owned payloads and removes its own config section while preserving customer records and edits", async (t) => {
  const f = await fixture(t);
  await run(["agent", "setup", "--client", "claude-code"], {
    ...f,
    packDir: f.pack,
  });
  const target = join(f.cwd, ".claude/skills/agentlinkops-demo/SKILL.md");
  await writeFile(target, "customer skill");
  await writeFile(join(f.cwd, ".agentlinkops/links.jsonl"), "customer ledger");
  const config = await readFile(join(f.cwd, ".mcp.json"), "utf8");
  const preview = await run(["agent", "remove"], f);
  assert.equal(preview.json.status, "preview");
  assert.ok(
    await stat(
      join(f.cwd, ".claude/skills/agentlinkops-demo/references/notes.md"),
    ),
  );
  const removed = await run(["agent", "remove", "--apply"], f);
  assert.equal(removed.code, 1);
  assert.equal(removed.json.preserved.length, 1);
  assert.equal(await readFile(target, "utf8"), "customer skill");
  assert.equal(
    await readFile(join(f.cwd, ".agentlinkops/links.jsonl"), "utf8"),
    "customer ledger",
  );
  assert.equal(
    preview.json.configurations.includes(join(f.cwd, ".mcp.json")),
    true,
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(f.cwd, ".mcp.json"), "utf8")),
    { mcpServers: {} },
  );
  assert.equal(
    await stat(
      join(f.cwd, ".claude/skills/agentlinkops-demo/references/notes.md"),
    ).catch(() => null),
    null,
  );
});

test("source and destination symlinks, corrupt receipts and traversal are refused before writes", async (t) => {
  const f = await fixture(t);
  await symlink(join(f.root, "elsewhere"), join(f.pack, "unsafe"));
  await assert.rejects(
    run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
    }),
    /symlink/i,
  );
  await rm(join(f.pack, "unsafe"));
  await mkdir(join(f.root, "outside"));
  await symlink(join(f.root, "outside"), join(f.cwd, ".claude"));
  await assert.rejects(
    run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
    }),
    /Symlink/,
  );
  assert.deepEqual(
    await import("node:fs/promises").then((fs) =>
      fs.readdir(join(f.root, "outside")),
    ),
    [],
  );
  await rm(join(f.cwd, ".claude"));
  await mkdir(join(f.cwd, ".agentlinkops"));
  await writeFile(join(f.cwd, ".agentlinkops/agent-setup.json"), "{broken");
  await assert.rejects(
    run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
    }),
    /invalid JSON/,
  );
  await assert.rejects(
    run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      cwd: f.cwd + "/../project",
      packDir: f.pack,
    }),
    /parent traversal/,
  );
});

test("user scope owns one stable home receipt across projects and writes relative client config under home", async (t) => {
  const f = await fixture(t);
  await run(["agent", "setup", "--client", "cursor", "--scope", "user"], {
    ...f,
    packDir: f.pack,
  });
  assert.ok(await stat(join(f.home, ".cursor/mcp.json")));
  assert.ok(await stat(join(f.home, ".agentlinkops/agent-setup-user.json")));
  assert.equal(
    await stat(join(f.cwd, ".agentlinkops/agent-setup.json")).catch(() => null),
    null,
  );
  const second = join(f.root, "other-project");
  await mkdir(second);
  await writeFile(join(f.pack, "agentlinkops-demo/SKILL.md"), "next version");
  assert.equal(
    (
      await run(["agent", "setup", "--client", "cursor", "--scope", "user"], {
        ...f,
        cwd: second,
        packDir: f.pack,
      })
    ).code,
    0,
  );
  assert.equal(
    await readFile(
      join(f.home, ".agents/skills/agentlinkops-demo/SKILL.md"),
      "utf8",
    ),
    "next version",
  );
});

test("actual five-skill installation resolves package references and runs the relocated CRM helper without a ledger", async (t) => {
  const f = await fixture(t),
    packDir = new URL("../skills", import.meta.url)
      .pathname;
  const result = await run(["agent", "setup", "--client", "claude-code"], {
    ...f,
    packDir,
  });
  assert.equal(result.code, 0);
  const fs = await import("node:fs/promises"),
    { execFile } = await import("node:child_process"),
    { promisify } = await import("node:util");
  const base = join(f.cwd, ".claude"),
    dirs = (await fs.readdir(join(base, "skills"))).filter((name) =>
      name.startsWith("agentlinkops-"),
    );
  assert.equal(dirs.length, 5);
  assert.equal(dirs.includes("agentlinkops-setup"), false);
  const campaigns = join(base, "skills", "agentlinkops-campaigns");
  const entry = await readFile(join(campaigns, "SKILL.md"), "utf8");
  const workflow = await readFile(join(campaigns, "references", "first-campaign.md"), "utf8");
  assert.match(entry, /references\/first-campaign\.md#review-one-article/u);
  assert.match(workflow, /## Review one article[\s\S]+## Plan a wider campaign/u);
  assert.match(workflow, /Copy the request unchanged/u);
  for (const name of dirs) {
    const path = join(base, "skills", name, "SKILL.md"),
      text = await readFile(path, "utf8");
    for (const [, link] of text.matchAll(/\]\(([^)]+)\)/gu)) {
      if (/^(?:https?:|#)/u.test(link)) continue;
      assert.ok(
        await stat(join(path, "..", link.split("#")[0])),
        `${name}: ${link}`,
      );
    }
  }
  const execution = await promisify(execFile)(
    "python3",
    ["-B", join(base, "scripts/agentlinkops.py"), "templates"],
    { cwd: f.cwd, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } },
  );
  assert.ok(JSON.parse(execution.stdout).campaigns);
  assert.equal(
    await stat(join(f.cwd, ".agentlinkops/links.jsonl")).catch(() => null),
    null,
  );
  const receiptPath = join(f.cwd, ".agentlinkops/agent-setup.json");
  const receiptBefore = await readFile(receiptPath, "utf8");
  assert.equal(
    (
      await run(["agent", "setup", "--client", "claude-code"], {
        ...f,
        packDir,
      })
    ).code,
    0,
  );
  assert.equal(await readFile(receiptPath, "utf8"), receiptBefore);
  const ledger = join(f.cwd, ".agentlinkops/links.jsonl");
  await writeFile(ledger, "customer records remain readable\n");
  assert.equal((await run(["agent", "remove", "--apply"], f)).code, 0);
  assert.equal(
    await readFile(ledger, "utf8"),
    "customer records remain readable\n",
  );
  assert.equal(
    await stat(join(base, "scripts/agentlinkops.py")).catch(() => null),
    null,
  );
  assert.equal(await stat(receiptPath).catch(() => null), null);
  assert.equal(await stat(join(campaigns, "SKILL.md")).catch(() => null), null);
  assert.deepEqual(
    JSON.parse(await readFile(join(f.cwd, ".mcp.json"))).mcpServers,
    {},
  );
});

test("actual process death is recoverable; corrupt backups and forged config ownership are refused", async (t) => {
  const f = await fixture(t),
    { execFile } = await import("node:child_process"),
    { promisify } = await import("node:util"),
    execute = promisify(execFile);
  const code = `import {agentMain} from ${JSON.stringify(new URL("../cli/agent-setup.js", import.meta.url).href)};await agentMain(['agent','setup','--client','claude-code','--all-skills'],{cwd:${JSON.stringify(f.cwd)},home:${JSON.stringify(f.home)},packDir:${JSON.stringify(f.pack)},out:()=>{},afterOperation:()=>process.kill(process.pid,'SIGKILL')});`;
  await assert.rejects(
    execute(process.execPath, ["--input-type=module", "-e", code]),
    (e) => e.signal === "SIGKILL",
  );
  const journal = privateJournal(f),
    saved = await readFile(journal, "utf8"),
    modified = JSON.parse(saved);
  modified.entries[0].after = "corrupt";
  await writeFile(journal, JSON.stringify(modified));
  await assert.rejects(run(["agent", "recover", "--apply"], f), /Corrupt/);
  await writeFile(journal, saved);
  assert.equal(
    (await run(["agent", "recover", "--apply"], f)).json.status,
    "recovered",
  );
  assert.equal(
    await stat(join(f.cwd, ".claude/skills/agentlinkops-connect/SKILL.md")).catch(() => null),
    null,
    "the first core payload written before process death is rolled back",
  );
  assert.equal(
    await stat(join(f.cwd, ".claude/skills/agentlinkops-demo/SKILL.md")).catch(
      () => null,
    ),
    null,
  );
  await writeFile(
    join(f.cwd, ".agentlinkops/agent-setup.json"),
    JSON.stringify({ files: { [join(f.cwd, ".mcp.json")]: "a".repeat(64) } }),
  );
  await assert.rejects(
    run(["agent", "remove", "--apply"], f),
    /ownership receipt is invalid/,
  );
});

test("concurrent configuration edits invalidate the preflight without installing any payload", async (t) => {
  const f = await fixture(t),
    { writeFileSync } = await import("node:fs");
  await assert.rejects(
    run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
      now: () => {
        writeFileSync(
          join(f.cwd, ".mcp.json"),
          '{"customer":"changed after planning"}',
        );
        return "2026-09-20T00:00:00Z";
      },
    }),
    /changed after planning/,
  );
  assert.equal(
    await readFile(join(f.cwd, ".mcp.json"), "utf8"),
    '{"customer":"changed after planning"}',
  );
  assert.equal(
    await stat(join(f.cwd, ".claude/skills/agentlinkops-connect/SKILL.md")).catch(() => null),
    null,
    "preflight also prevents the first core payload from being installed",
  );
  assert.equal(
    await stat(join(f.cwd, ".claude/skills/agentlinkops-demo/SKILL.md")).catch(
      () => null,
    ),
    null,
  );
});

test("upgrade prunes obsolete owned files only in selected client roots; edited obsolete files survive", async (t) => {
  const f = await fixture(t);
  const args = [
    "agent",
    "setup",
    "--client",
    "claude-code",
    "--client",
    "cursor",
  ];
  await writeFile(
    join(f.pack, "agentlinkops-demo", "old.md"),
    "old shipped file",
  );
  await run(args, { ...f, packDir: f.pack });
  const oldClaude = join(f.cwd, ".claude/skills/agentlinkops-demo/old.md");
  const oldCursor = join(f.cwd, ".agents/skills/agentlinkops-demo/old.md");
  const edited = join(
    f.cwd,
    ".claude/skills/agentlinkops-demo/references/notes.md",
  );
  await writeFile(edited, "customer changes");
  await rm(join(f.pack, "agentlinkops-demo", "old.md"));
  await rm(join(f.pack, "agentlinkops-demo", "references", "notes.md"));
  const one = ["agent", "setup", "--client", "claude-code"];
  const preview = await run([...one, "--dry-run"], { ...f, packDir: f.pack });
  assert.deepEqual(preview.json.pruned, [oldClaude]);
  assert.deepEqual(preview.json.preservedObsolete, [edited]);
  assert.equal(await readFile(oldClaude, "utf8"), "old shipped file");
  const result = await run(one, { ...f, packDir: f.pack });
  assert.equal(result.code, 0);
  assert.equal(await stat(oldClaude).catch(() => null), null);
  assert.equal(await readFile(oldCursor, "utf8"), "old shipped file");
  assert.equal(await readFile(edited, "utf8"), "customer changes");
  const receipt = JSON.parse(
    await readFile(join(f.cwd, ".agentlinkops/agent-setup.json")),
  );
  assert.equal(receipt.files[oldClaude], undefined);
  assert.ok(receipt.files[oldCursor]);
  assert.ok(receipt.files[edited]);
});

test("JSON MCP removal owns only its created section and retains unrelated later config edits", async (t) => {
  const f = await fixture(t),
    file = join(f.cwd, ".mcp.json");
  await writeFile(
    file,
    JSON.stringify({
      theme: "dark",
      mcpServers: { other: { command: "local" } },
    }),
  );
  await run(["agent", "setup", "--client", "claude-code"], {
    ...f,
    packDir: f.pack,
  });
  const config = JSON.parse(await readFile(file));
  config.preferences = { custom: true };
  // Reordered equivalent section remains owned.
  config.mcpServers.agentlinkops = {
    url: config.mcpServers.agentlinkops.url,
    type: "http",
  };
  await writeFile(file, JSON.stringify(config));
  assert.equal((await run(["agent", "remove", "--apply"], f)).code, 0);
  assert.deepEqual(JSON.parse(await readFile(file)), {
    theme: "dark",
    preferences: { custom: true },
    mcpServers: { other: { command: "local" } },
  });
  assert.equal(
    await stat(join(f.cwd, ".agentlinkops/agent-setup.json")).catch(() => null),
    null,
  );
});

test("pre-existing matching and edited MCP sections are never removed", async (t) => {
  for (const preexisting of [true, false]) {
    const f = await fixture(t),
      file = join(f.cwd, ".mcp.json");
    if (preexisting)
      await writeFile(
        file,
        JSON.stringify({
          mcpServers: {
            agentlinkops: { type: "http", url: `${DEFAULT_ORIGIN}/mcp/all` },
          },
        }),
      );
    await run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
    });
    if (!preexisting) {
      const c = JSON.parse(await readFile(file));
      c.mcpServers.agentlinkops.headers = { local: "customer" };
      await writeFile(file, JSON.stringify(c));
    }
    const before = await readFile(file, "utf8");
    const result = await run(["agent", "remove", "--apply"], f);
    assert.equal(result.code, preexisting ? 0 : 1);
    assert.equal(await readFile(file, "utf8"), before);
    if (!preexisting) assert.deepEqual(result.json.preserved, [file]);
  }
});

test("TOML removal retains unrelated tables and preserves modified or ambiguous owned sections", async (t) => {
  for (const extra of ["unrelated", "comment", "nested", "multiline"]) {
    const f = await fixture(t),
      file = join(f.home, ".codex/config.toml");
    await mkdir(join(f.home, ".codex"));
    await writeFile(file, 'model = "existing"\n');
    await run(["agent", "setup", "--client", "codex"], {
      ...f,
      packDir: f.pack,
    });
    const original = await readFile(file, "utf8");
    const suffix =
      extra === "unrelated"
        ? '\n[mcp_servers.other]\nurl = "https://other.example"\n'
        : extra === "comment"
          ? "# customer comment\n"
          : extra === "nested"
            ? '[mcp_servers.agentlinkops.headers]\nname = "custom"\n'
            : '\n[custom]\ntext = """\nanything\n"""\n';
    await writeFile(file, original + suffix);
    const result = await run(["agent", "remove", "--apply"], f);
    assert.equal(result.code, extra === "unrelated" ? 0 : 1);
    const after = await readFile(file, "utf8");
    if (extra === "unrelated") {
      assert.ok(after.includes('model = "existing"'));
      assert.ok(after.endsWith(suffix.trimStart()));
      assert.ok(!after.includes("[mcp_servers.agentlinkops]"));
    } else assert.equal(after, original + suffix);
  }
});

test("journal recovers pruned payloads and MCP removal with original exact bytes", async (t) => {
  for (const action of ["prune", "remove"]) {
    const f = await fixture(t);
    const args = ["agent", "setup", "--client", "claude-code"];
    await run(args, { ...f, packDir: f.pack });
    const file = join(
      f.cwd,
      ".claude/skills/agentlinkops-demo/references/notes.md",
    );
    const config = join(f.cwd, ".mcp.json");
    const receipt = join(f.cwd, ".agentlinkops/agent-setup.json");
    const core = join(f.cwd, ".claude/skills/agentlinkops-connect/SKILL.md");
    const before = await Promise.all(
      [file, core, config, receipt].map((p) => readFile(p, "utf8")),
    );
    if (action === "prune")
      await rm(join(f.pack, "agentlinkops-demo/references/notes.md"));
    await assert.rejects(
      run(action === "prune" ? args : ["agent", "remove", "--apply"], {
        ...f,
        packDir: f.pack,
        afterOperation: async () => {
          if (
            action === "prune" ||
            !(await readFile(config, "utf8")).includes("agentlinkops")
          )
            throw new Error("interrupted");
        },
      }),
      /interrupted/,
    );
    assert.equal((await run(["agent", "recover", "--apply"], f)).code, 0);
    assert.deepEqual(
      await Promise.all(
        [file, core, config, receipt].map((p) => readFile(p, "utf8")),
      ),
      before,
    );
  }
});

test("legacy receipts never adopt MCP sections and malformed config is preserved", async (t) => {
  for (const legacy of [true, false]) {
    const f = await fixture(t),
      file = join(f.cwd, ".mcp.json");
    await run(["agent", "setup", "--client", "claude-code"], {
      ...f,
      packDir: f.pack,
    });
    if (legacy) {
      const path = join(f.cwd, ".agentlinkops/agent-setup.json");
      const receipt = JSON.parse(await readFile(path));
      delete receipt.mcp;
      await writeFile(path, JSON.stringify(receipt));
    } else await writeFile(file, "{customer editing in progress");
    const before = await readFile(file, "utf8");
    assert.equal(
      (await run(["agent", "remove", "--apply"], f)).code,
      legacy ? 0 : 1,
    );
    assert.equal(await readFile(file, "utf8"), before);
  }
});

test("real process kill after MCP removal restores config and deleted payloads", async (t) => {
  const f = await fixture(t);
  await run(["agent", "setup", "--client", "claude-code"], {
    ...f,
    packDir: f.pack,
  });
  const config = join(f.cwd, ".mcp.json");
  const payload = join(f.cwd, ".claude/skills/agentlinkops-demo/SKILL.md");
  const core = join(f.cwd, ".claude/skills/agentlinkops-connect/SKILL.md");
  const before = await Promise.all(
    [config, core, payload].map((p) => readFile(p, "utf8")),
  );
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const code = `import {agentMain} from ${JSON.stringify(new URL("../cli/agent-setup.js", import.meta.url).href)};import{readFile}from'node:fs/promises';await agentMain(['agent','remove','--apply'],{cwd:${JSON.stringify(f.cwd)},home:${JSON.stringify(f.home)},out:()=>{},afterOperation:async()=>{if(!(await readFile(${JSON.stringify(config)},'utf8')).includes('agentlinkops'))process.kill(process.pid,'SIGKILL')}});`;
  await assert.rejects(
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", code]),
    (e) => e.signal === "SIGKILL",
  );
  assert.equal((await run(["agent", "recover", "--apply"], f)).code, 0);
  assert.deepEqual(
    await Promise.all([config, core, payload].map((p) => readFile(p, "utf8"))),
    before,
  );
});

test("JSON section removal preserves exact foreign numeric values and formatting", async (t) => {
  for (const position of ["first", "middle", "last"]) {
    const f = await fixture(t),
      file = join(f.cwd, ".mcp.json");
    await run(["agent", "setup", "--client", "claude-code", "--mode", "all"], {
      ...f,
      packDir: f.pack,
    });
    const entry =
      '"agentlinkops": { "url": "https://app.agentlinkops.com/mcp/all", "type": "http" }';
    const foreign =
      '"other":{"large":900719925474099312345,"array":["{", {"x":true}]},"same":1,"same":2';
    const servers =
      position === "first"
        ? `${entry},${foreign}`
        : position === "middle"
          ? `"before":{},${entry},${foreign}`
          : `${foreign},${entry}`;
    const before = `{ "mcpServers": {${servers}}, "huge": 123456789012345678901234 }\n`;
    await writeFile(file, before);
    assert.equal((await run(["agent", "remove", "--apply"], f)).code, 0);
    assert.equal(
      await readFile(file, "utf8"),
      before.replace(position === "last" ? `,${entry}` : `${entry},`, ""),
    );
  }
});

// DP-0006-T24: default core setup and additive, explicitly selected recipes.
async function minimalFixture(t) {
  const f = await fixture(t);
  for (const id of ['agentlinkops-campaigns', 'agentlinkops-assets']) {
    await mkdir(join(f.pack, id));
    await writeFile(join(f.pack, id, 'SKILL.md'), `# ${id}\n`);
  }
  await mkdir(join(f.root, 'references', 'recipes'), { recursive: true });
  await mkdir(join(f.root, 'scripts'));
  await writeFile(join(f.root, 'scripts', 'crm.py'), '# optional support\n');
  const recipes = [
    { id: 'campaign', path: 'campaign.md', version: '1.0.6', skill: 'agentlinkops-campaigns' },
    { id: 'asset', path: 'asset.md', version: '1.0.0', skill: 'agentlinkops-assets' },
  ];
  await writeFile(join(f.root, 'references', 'recipes', 'catalog.json'), JSON.stringify({ schemaVersion: 1, recipes }));
  await writeFile(join(f.root, 'references', 'recipes', 'command-notes.md'), '# Recipe command notes\n');
  for (const row of recipes) await writeFile(join(f.root, 'references', 'recipes', row.path), `# ${row.id} ${row.version}\n`);
  await writeFile(join(f.cwd, 'AGENTS.md'), 'customer editorial policy\n');
  await writeFile(join(f.cwd, 'ledger.json'), '{"customer":"records"}\n');
  return { ...f, packDir: f.pack, minimal: true };
}
const absent = async (path) => assert.equal(await stat(path).catch(() => null), null);
const receiptAt = (f) => join(f.cwd, '.agentlinkops', 'agent-setup.json');

async function installerOwnedSnapshot(f, customerRecordPaths = ['ledger.json']) {
  const receipt = JSON.parse(await readFile(receiptAt(f), 'utf8'));
  const paths = new Set([
    receiptAt(f), ...Object.keys(receipt.files), ...Object.keys(receipt.mcp ?? {}),
    join(f.cwd, 'AGENTS.md'), ...customerRecordPaths.map(path => join(f.cwd, path)),
  ]);
  return Object.fromEntries(await Promise.all([...paths].map(async path => [path, await readFile(path, 'utf8')])));
}

test('core-only setup installs connection/reference without optional payloads or customer-policy changes', async (t) => {
  const f = await minimalFixture(t);
  const result = await run(['agent', 'setup', '--client', 'claude-code'], f);
  assert.equal(result.code, 0);
  assert.deepEqual(result.json.selection, { mode: 'selected', skills: ['agentlinkops-connect'], recipes: [] });
  assert.equal(await readFile(join(f.cwd, '.claude/skills/agentlinkops-connect/references/agentlinkops.md'), 'utf8'), 'core access reference\n');
  for (const path of ['.claude/skills/agentlinkops-campaigns', '.claude/skills/agentlinkops-assets', '.claude/scripts', '.claude/references']) await absent(join(f.cwd, path));
  assert.equal(await readFile(join(f.cwd, 'AGENTS.md'), 'utf8'), 'customer editorial policy\n');
  assert.equal(await readFile(join(f.cwd, 'ledger.json'), 'utf8'), '{"customer":"records"}\n');
  assert.equal(JSON.parse(await readFile(receiptAt(f))).files[join(f.cwd, 'AGENTS.md')], undefined);
});

test('selected recipe installs its versioned body and associated skill; removal retains core, other recipe and MCP', async (t) => {
  const f = await minimalFixture(t);
  const result = await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'campaign', '--recipe', 'asset'], f);
  assert.equal(result.code, 0);
  assert.deepEqual(result.json.selection.recipes.map(({ id, version }) => ({ id, version })), [{ id: 'campaign', version: '1.0.6' }, { id: 'asset', version: '1.0.0' }]);
  const campaign = join(f.cwd, '.claude/references/recipes/campaign.md');
  const beforeMcp = await readFile(join(f.cwd, '.mcp.json'), 'utf8');
  const preview = await run(['agent', 'remove', '--recipe', 'campaign'], f);
  assert.deepEqual(preview.json.removed, [campaign]);
  assert.equal(await readFile(campaign, 'utf8'), '# campaign 1.0.6\n');
  const removed = await run(['agent', 'remove', '--recipe', 'campaign', '--apply'], f);
  assert.equal(removed.code, 0);
  await absent(campaign);
  assert.equal(await readFile(join(f.cwd, '.mcp.json'), 'utf8'), beforeMcp);
  for (const path of ['.claude/skills/agentlinkops-connect/SKILL.md', '.claude/skills/agentlinkops-campaigns/SKILL.md', '.claude/references/recipes/asset.md', '.claude/scripts/crm.py']) assert.ok(await stat(join(f.cwd, path)));
});

test('a single selected recipe does not install unrelated recipe bodies', async (t) => {
  const f = await minimalFixture(t);
  await run(['agent', 'setup', '--client', 'codex', '--recipe', 'campaign'], f);
  await absent(join(f.cwd, '.agents/references/recipes/asset.md'));
  await absent(join(f.cwd, '.agents/skills/agentlinkops-assets'));
  assert.equal(await readFile(join(f.cwd, '.agents/references/recipes/campaign.md'), 'utf8'), '# campaign 1.0.6\n');
});

test('skill-alone removal refuses retained recipe dependencies after a core-only upgrade; explicit joint removal preserves other payloads', async (t) => {
  const f = await minimalFixture(t);
  await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'campaign', '--recipe', 'asset'], f);
  await writeFile(join(f.pack, 'agentlinkops-connect', 'SKILL.md'), '---\nname: agentlinkops-connect\ndescription: Upgraded synthetic connection guidance.\n---\n# Connect to AgentLinkOps\n');
  const upgraded = await run(['agent', 'setup', '--client', 'claude-code'], f);
  assert.equal(upgraded.code, 0, upgraded.err || upgraded.out);
  assert.deepEqual(JSON.parse(await readFile(receiptAt(f), 'utf8')).lastSetupSelection.recipes, []);
  const before = await installerOwnedSnapshot(f);
  for (const apply of [[], ['--apply']]) {
    await assert.rejects(
      run(['agent', 'remove', '--skill', 'agentlinkops-campaigns', ...apply], f),
      error => error.name === 'ConfigError' &&
        /recipe campaign \(requires skill agentlinkops-campaigns/u.test(error.message) &&
        /--recipe campaign with --skill agentlinkops-campaigns/u.test(error.message),
    );
    assert.deepEqual(await installerOwnedSnapshot(f), before);
    await absent(join(f.cwd, '.agentlinkops', 'agent-setup-project.journal.json'));
    await absent(join(f.cwd, '.agentlinkops', 'agent-setup-project.lock'));
  }
  const removed = await run(['agent', 'remove', '--recipe', 'campaign', '--skill', 'agentlinkops-campaigns', '--apply'], f);
  assert.equal(removed.code, 0, removed.err || removed.out);
  await absent(join(f.cwd, '.claude', 'references', 'recipes', 'campaign.md'));
  await absent(join(f.cwd, '.claude', 'skills', 'agentlinkops-campaigns', 'SKILL.md'));
  for (const path of [
    '.claude/references/recipes/asset.md', '.claude/skills/agentlinkops-assets/SKILL.md',
    '.claude/skills/agentlinkops-connect/SKILL.md', '.mcp.json', 'AGENTS.md', 'ledger.json',
  ]) assert.equal(await readFile(join(f.cwd, path), 'utf8'), before[join(f.cwd, path)]);
});

test('core-alone removal refuses retained MCP ownership and optional dependents without consulting the current package', async (t) => {
  for (const optional of [false, true]) {
    const f = await minimalFixture(t);
    await run(['agent', 'setup', '--client', 'claude-code', ...(optional ? ['--recipe', 'campaign'] : [])], f);
    if (optional) await writeFile(join(f.cwd, '.claude', 'skills', 'agentlinkops-campaigns', 'SKILL.md'), 'customer campaign policy\n');
    await rm(f.pack, { recursive: true });
    const before = await installerOwnedSnapshot(f);
    for (const apply of [[], ['--apply']]) {
      await assert.rejects(
        run(['agent', 'remove', '--skill', 'agentlinkops-connect', ...apply], f),
        error => error.name === 'ConfigError' && /retained MCP connection ownership/u.test(error.message) &&
          /preview agent remove --scope project/u.test(error.message) &&
          (!optional || (/skill agentlinkops-campaigns/u.test(error.message) && /recipe campaign/u.test(error.message))),
      );
      assert.deepEqual(await installerOwnedSnapshot(f), before);
      await absent(join(f.cwd, '.agentlinkops', 'agent-setup-project.journal.json'));
      await absent(join(f.cwd, '.agentlinkops', 'agent-setup-project.lock'));
    }
  }
});

test('an edited dependent recipe blocks joint skill removal instead of orphaning or deleting customer instructions', async (t) => {
  const f = await minimalFixture(t);
  await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'campaign'], f);
  await writeFile(join(f.cwd, '.claude', 'references', 'recipes', 'campaign.md'), 'customer recovery instructions\n');
  const before = await installerOwnedSnapshot(f);
  await assert.rejects(
    run(['agent', 'remove', '--recipe', 'campaign', '--skill', 'agentlinkops-campaigns', '--apply'], f),
    error => error.name === 'ConfigError' && /recipe campaign/u.test(error.message) && /reconciling customer edits/u.test(error.message),
  );
  assert.deepEqual(await installerOwnedSnapshot(f), before);
  await absent(join(f.cwd, '.agentlinkops', 'agent-setup-project.journal.json'));
});

test('edited recipe dependency metadata cannot authorize removing a skill beneath a surviving recipe', async (t) => {
  const f = await minimalFixture(t);
  await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'campaign'], f);
  const path = join(f.cwd, '.claude', 'references', 'recipes', 'catalog.json');
  const catalog = JSON.parse(await readFile(path, 'utf8'));
  catalog.recipes.find(row => row.id === 'campaign').skill = 'agentlinkops-assets';
  await writeFile(path, JSON.stringify(catalog));
  const before = await installerOwnedSnapshot(f);
  await assert.rejects(
    run(['agent', 'remove', '--skill', 'agentlinkops-campaigns', '--apply'], f),
    /Cannot determine dependencies of surviving recipes campaign: the owned recipe catalog is missing, edited or invalid/u,
  );
  assert.deepEqual(await installerOwnedSnapshot(f), before);
  await absent(join(f.cwd, '.agentlinkops', 'agent-setup-project.journal.json'));
});

test('default upgrade preserves a historical complete-pack installation and reports retained optional files', async (t) => {
  const f = await minimalFixture(t);
  await run(['agent', 'setup', '--client', 'claude-code', '--all-skills'], f);
  const optional = join(f.cwd, '.claude/skills/agentlinkops-campaigns/SKILL.md');
  await writeFile(optional, 'customer customized campaign\n');
  await writeFile(join(f.pack, 'agentlinkops-connect/SKILL.md'), '# upgraded core\n');
  const upgraded = await run(['agent', 'setup', '--client', 'claude-code'], f);
  assert.equal(upgraded.code, 0);
  assert.ok(upgraded.json.retainedExisting.includes(optional));
  assert.equal(await readFile(optional, 'utf8'), 'customer customized campaign\n');
  assert.ok(JSON.parse(await readFile(receiptAt(f))).files[optional]);
  assert.equal(await readFile(join(f.cwd, '.claude/skills/agentlinkops-connect/SKILL.md'), 'utf8'), '# upgraded core\n');
});

test('targeted removal preserves edited owned skill files and retains exact ownership for later reconciliation', async (t) => {
  const f = await minimalFixture(t);
  await run(['agent', 'setup', '--client', 'claude-code', '--skill', 'agentlinkops-campaigns'], f);
  const target = join(f.cwd, '.claude/skills/agentlinkops-campaigns/SKILL.md');
  const before = JSON.parse(await readFile(receiptAt(f))).files[target];
  await writeFile(target, 'customer campaign rules\n');
  const removed = await run(['agent', 'remove', '--skill', 'agentlinkops-campaigns', '--apply'], f);
  assert.equal(removed.code, 1);
  assert.deepEqual(removed.json.preserved, [target]);
  assert.equal(await readFile(target, 'utf8'), 'customer campaign rules\n');
  assert.equal(JSON.parse(await readFile(receiptAt(f))).files[target], before);
});

test('missing, traversal and conflicting selections refuse before any installer writes', async (t) => {
  const f = await minimalFixture(t);
  for (const selection of [ ['--skill', '../customer'], ['--recipe'], ['--skill', 'unknown'], ['--recipe', 'unknown'], ['--all-skills', '--recipe', 'campaign'] ]) {
    await assert.rejects(run(['agent', 'setup', '--client', 'claude-code', ...selection], f), { name: 'ConfigError' });
    await absent(receiptAt(f));
    await absent(join(f.cwd, '.mcp.json'));
  }
  await assert.rejects(run(['agent', 'remove', '--skill', 'unowned', '--apply'], f), /not owned/);
});

test('an interrupted recipe removal recovers exact payload and receipt without deleting the core', async (t) => {
  const f = await minimalFixture(t);
  await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'campaign'], f);
  const recipe = join(f.cwd, '.claude/references/recipes/campaign.md');
  const before = await readFile(receiptAt(f), 'utf8');
  await assert.rejects(run(['agent', 'remove', '--recipe', 'campaign', '--apply'], { ...f, afterOperation: () => { throw Error('interrupted removal'); } }), /interrupted removal/);
  await absent(recipe);
  assert.equal((await run(['agent', 'recover', '--apply'], f)).code, 0);
  assert.equal(await readFile(recipe, 'utf8'), '# campaign 1.0.6\n');
  assert.equal(await readFile(receiptAt(f), 'utf8'), before);
  assert.ok(await stat(join(f.cwd, '.claude/skills/agentlinkops-connect/SKILL.md')));
});

test('user-scope minimal setup and optional dry run work without a repository and preserve user instructions', async (t) => {
  const f = await minimalFixture(t);
  await writeFile(join(f.home, 'AGENTS.md'), 'user rules\n');
  await run(['agent', 'setup', '--client', 'codex', '--scope', 'user'], f);
  const preview = await run(['agent', 'setup', '--client', 'codex', '--scope', 'user', '--recipe', 'campaign', '--dry-run'], f);
  assert.equal(preview.code, 0);
  assert.equal(preview.json.selection.recipes[0].version, '1.0.6');
  await absent(join(f.home, '.agents/skills/agentlinkops-campaigns'));
  assert.equal(await readFile(join(f.home, 'AGENTS.md'), 'utf8'), 'user rules\n');
});

test('recipe catalog corruption and duplicate IDs are refused before writes, including mismatched paths', async (t) => {
  const f = await minimalFixture(t);
  const path = join(f.root, 'references/recipes/catalog.json');
  for (const catalog of [
    { schemaVersion: 1, recipes: [{ id: 'campaign', path: '../policy.md', version: '1.0.6', skill: 'agentlinkops-campaigns' }] },
    { schemaVersion: 1, recipes: [{ id: 'campaign', path: 'campaign.md', version: 'unversioned', skill: 'agentlinkops-campaigns' }] },
    { schemaVersion: 1, recipes: Array(2).fill({ id: 'campaign', path: 'campaign.md', version: '1.0.6', skill: 'agentlinkops-campaigns' }) },
  ]) {
    await writeFile(path, JSON.stringify(catalog));
    await assert.rejects(run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'campaign'], f), /invalid recipe/);
    await absent(receiptAt(f));
    await absent(join(f.cwd, '.mcp.json'));
  }
});

test('selected recipe update conflict prevents all writes and keeps customer edits and prior receipt', async (t) => {
  const f = await minimalFixture(t);
  const args = ['agent', 'setup', '--client', 'claude-code', '--recipe', 'campaign'];
  await run(args, f);
  const path = join(f.cwd, '.claude/references/recipes/campaign.md');
  const before = await readFile(receiptAt(f), 'utf8');
  await writeFile(path, 'customer recipe\n');
  await writeFile(join(f.root, 'references/recipes/campaign.md'), '# updated supplier recipe\n');
  await writeFile(join(f.pack, 'agentlinkops-connect/SKILL.md'), '# core upgrade pending\n');
  const result = await run(args, f);
  assert.equal(result.code, 1);
  assert.equal(await readFile(path, 'utf8'), 'customer recipe\n');
  assert.equal(await readFile(receiptAt(f), 'utf8'), before);
  assert.equal(await readFile(join(f.cwd, '.claude/skills/agentlinkops-connect/SKILL.md'), 'utf8'), '# agentlinkops-connect\n');
});


test('an incomplete core package refuses before installing an unusable connection skill', async (t) => {
  const f = await minimalFixture(t);
  await rm(join(f.pack, 'agentlinkops-connect/references/agentlinkops.md'));
  await assert.rejects(run(['agent', 'setup', '--client', 'claude-code'], f), /core connection reference is missing/);
  await absent(receiptAt(f));
  await absent(join(f.cwd, '.mcp.json'));
});

async function installationSentinels(f) {
  const mcp = join(f.cwd, '.mcp.json');
  const codex = join(f.home, '.codex', 'config.toml');
  await writeFile(mcp, '{"mcpServers":{"customer":{"url":"https://customer.example/mcp"}}}\n');
  await mkdir(join(f.home, '.codex'));
  await writeFile(codex, 'model = "customer-default"\n');
  const paths = [mcp, codex, join(f.cwd, 'AGENTS.md'), join(f.cwd, 'ledger.json')];
  return Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(path, 'utf8')])));
}

async function assertInstallationUntouched(f, sentinels) {
  for (const [path, bytes] of Object.entries(sentinels))
    assert.equal(await readFile(path, 'utf8'), bytes, `installer changed ${path} before refusing`);
  for (const path of ['.claude', '.agents', '.agentlinkops']) await absent(join(f.cwd, path));
  for (const path of ['.agents', '.agentlinkops']) await absent(join(f.home, path));
}

test('full-pack setup refuses missing or empty core payloads before changing configs, records or ownership', async (t) => {
  for (const [part, empty] of [
    ['SKILL.md', false], ['SKILL.md', true],
    ['references/agentlinkops.md', false], ['references/agentlinkops.md', true],
  ]) {
    const f = await minimalFixture(t);
    const sentinels = await installationSentinels(f);
    const path = join(f.pack, 'agentlinkops-connect', part);
    if (empty) await writeFile(path, '');
    else await rm(path);
    await assert.rejects(
      run(['agent', 'setup', '--client', 'claude-code', '--client', 'codex', '--all-skills'], f),
      /core connection (?:skill|reference) is missing/u,
    );
    await assertInstallationUntouched(f, sentinels);
  }
});

test('selected recipes refuse missing or empty shared command notes before any installation effects', async (t) => {
  for (const empty of [false, true]) {
    const f = await minimalFixture(t);
    const sentinels = await installationSentinels(f);
    const path = join(f.root, 'references', 'recipes', 'command-notes.md');
    if (empty) await writeFile(path, '');
    else await rm(path);
    await assert.rejects(
      run(['agent', 'setup', '--client', 'claude-code', '--client', 'codex', '--recipe', 'campaign'], f),
      /required recipe command notes are missing/u,
    );
    await assertInstallationUntouched(f, sentinels);
  }
});

test('actual bundled optional skills route recipe installation explicitly without requiring unselected bodies', async (t) => {
  const realPack = fileURLToPath(new URL('../skills/', import.meta.url));
  for (const [id, recipe] of [
    ['agentlinkops-campaigns', 'qualified-campaign-handoff'],
    ['agentlinkops-assets', 'sourced-linkable-asset'],
    ['agentlinkops-crm', 'placement-reconciliation'],
  ]) {
    const f = await fixture(t);
    const result = await run(['agent', 'setup', '--client', 'claude-code', '--skill', id], { ...f, packDir: realPack, minimal: true });
    assert.equal(result.code, 0, result.err || result.out);
    const instruction = await readFile(join(f.cwd, '.claude/skills', id, 'SKILL.md'), 'utf8');
    assert.ok(instruction.includes(`agentlinkops agent setup --client CLIENT --recipe ${recipe}`));
    assert.ok(instruction.includes('Recipes are optional.'));
    await absent(join(f.cwd, '.claude/references/recipes', `${recipe}.md`));
    assert.deepEqual(result.json.selection.recipes, []);
    if (id === 'agentlinkops-campaigns') {
      assert.ok(instruction.includes('agentlinkops agent setup --client CLIENT --skill agentlinkops-discovery'));
      assert.ok(instruction.includes('Supplied candidates do not require that optional skill.'));
      await absent(join(f.cwd, '.claude/skills/agentlinkops-discovery'));
    }
    assert.ok(await stat(join(f.cwd, '.claude/skills/agentlinkops-connect/references/agentlinkops.md')));
  }
});

test('origin injection and noncanonical URLs refuse before files, configs, receipt or journal writes', async (t) => {
  const f = await minimalFixture(t);
  for (const origin of [
    'https://example.com"\nforeign = "changed', 'https://example.com\\escape',
    'https://name:secret@example.com', 'https://example.com\r\n',
    'https://example.com/path', 'https://example.com?query', 'https://example.com#hash',
    'http://example.com', true,
  ]) {
    const argv = origin === true ? ['agent', 'setup', '--client', 'codex', '--origin'] : ['agent', 'setup', '--client', 'codex', `--origin=${origin}`];
    await assert.rejects(run(argv, f), { name: 'ConfigError' });
    await absent(receiptAt(f));
    await absent(join(f.home, '.codex/config.toml'));
    await absent(join(f.cwd, '.agents'));
    await absent(join(f.cwd, '.agentlinkops'));
  }
  assert.equal((await run(['agent', 'setup', '--client', 'codex', '--origin=https://private.example/'], f)).code, 0);
  assert.ok((await readFile(join(f.home, '.codex/config.toml'), 'utf8')).includes('https://private.example/mcp'));
});

// Exercise maintained recipe payloads, rather than the synthetic selection fixtures above.
// The assembled OSS package has skills at its root; source tests use the maintained tree.
async function maintainedRecipePack() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const source = join(root, 'toolkit', 'plugin', 'agentlinkops', 'skills');
  const sourcePresent = await stat(source).catch(() => null);
  const packDir = sourcePresent ? source : join(root, 'skills');
  const recipesDir = join(packDir, '..', 'references', 'recipes');
  const catalog = JSON.parse(await readFile(join(recipesDir, 'catalog.json'), 'utf8'));
  return { packDir, recipesDir, catalog };
}

const optionalWritingStages = [
  'source-cited-content-builder',
  'source-cited-humanizer',
  'content-defingerprinting',
  'internal-linking-optimizer',
  'pre-publish-review',
];

async function assertInstalledRecipeReferences(text, directory, catalog, label) {
  for (const paragraph of text.split(/\n\s*\n/u)) {
    for (const match of paragraph.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/gu)) {
      const reference = match[1].split('#')[0];
      if (!reference || /^[a-z][a-z0-9+.-]*:/iu.test(reference) || !/\.(?:md|json)$/u.test(reference)) continue;
      if (await stat(join(directory, reference)).catch(() => null)) continue;
      const continuation = catalog.recipes.find(row =>
        reference === row.path || reference === `../../references/recipes/${row.path}`);
      const selections = [...paragraph.matchAll(/--recipe\s+([a-z][a-z0-9-]*)/gu)].map(row => row[1]);
      const optional = /\boptional\b|\bIf the customer chooses\b|\bor select a packaged continuation separately\b/u.test(paragraph);
      assert.ok(
        continuation && optional && selections.includes(continuation.id) && /\bbefore reading\b/u.test(paragraph),
        `${label} requires an unavailable reference without explicit prior recipe selection: ${match[1]}`,
      );
    }
  }
}

test('actual default core-only instructions have installed mandatory references and explicitly selected optional continuations', async (t) => {
  const { packDir, catalog } = await maintainedRecipePack();
  const pack = await readPack(packDir);
  const f = { ...await fixture(t), packDir, minimal: true };
  const result = await run(['agent', 'setup', '--client', 'claude-code'], f);
  assert.equal(result.code, 0, result.err || result.out);
  assert.deepEqual(result.json.selection, { mode: 'selected', skills: ['agentlinkops-connect'], recipes: [] });
  const connectionGuidance = result.json.next.find(line => /MCP OAuth flow/u.test(line));
  assert.match(connectionGuidance, /For a chosen hosted task, sign in/u, 'setup makes hosted sign-in conditional on a chosen task');
  assert.match(connectionGuidance, /Local supplied-link checks require no AgentLinkOps account/u, 'setup preserves the accountless supplied-link path');
  assert.match(connectionGuidance, /no credential was stored by this command/u);
  const base = join(f.cwd, '.claude');
  const core = join(base, 'skills', 'agentlinkops-connect');
  const receipt = JSON.parse(await readFile(receiptAt(f), 'utf8'));
  assert.deepEqual(Object.keys(receipt.files).sort(), Object.keys(pack['agentlinkops-connect']).map(path => join(core, path)).sort());
  for (const [relative, source] of Object.entries(pack['agentlinkops-connect'])) {
    const path = join(core, relative);
    const installed = await readFile(path);
    assert.ok(installed.equals(source.bytes), `default core payload differs from maintained package: ${relative}`);
    if (relative.endsWith('.md'))
      await assertInstalledRecipeReferences(installed.toString('utf8'), dirname(path), catalog, `default core ${relative}`);
  }
  for (const id of Object.keys(pack).filter(id => id !== 'agentlinkops-connect'))
    await absent(join(base, 'skills', id));
  for (const directory of ['references', 'scripts', 'templates']) await absent(join(base, directory));
});

test('each maintained recipe alone installs its exact body and core plus associated skill without absent publisher requirements', async (t) => {
  const { packDir, recipesDir, catalog } = await maintainedRecipePack();
  assert.deepEqual(catalog.recipes.map(row => row.id).sort(), [
    'internal-link-improvement', 'placement-reconciliation', 'qualified-campaign-handoff', 'site-context-brief', 'sourced-linkable-asset',
  ]);
  const allSkills = Object.keys(await readPack(packDir));
  for (const row of catalog.recipes) {
    const f = await fixture(t);
    const result = await run(['agent', 'setup', '--client', 'claude-code', '--recipe', row.id], { ...f, packDir, minimal: true });
    assert.equal(result.code, 0, result.err || result.out);
    const selectedSkills = [...new Set(['agentlinkops-connect', row.skill])];
    assert.deepEqual(result.json.selection, {
      mode: 'selected', skills: selectedSkills,
      recipes: [{ id: row.id, version: row.version, skill: row.skill }],
    });
    const installedRecipes = join(f.cwd, '.claude', 'references', 'recipes');
    const body = await readFile(join(installedRecipes, row.path), 'utf8');
    assert.equal(body, await readFile(join(recipesDir, row.path), 'utf8'));
    assert.ok(body.includes(`Version: \`${row.version}\``));
    for (const id of allSkills) {
      const path = join(f.cwd, '.claude', 'skills', id, 'SKILL.md');
      if (selectedSkills.includes(id)) assert.ok(await stat(path));
      else await absent(path);
    }
    for (const other of catalog.recipes.filter(other => other.id !== row.id))
      await absent(join(installedRecipes, other.path));
    await assertInstalledRecipeReferences(body, installedRecipes, catalog, row.id);
    const notes = await readFile(join(installedRecipes, 'command-notes.md'), 'utf8');
    await assertInstalledRecipeReferences(notes, installedRecipes, catalog, `${row.id} command notes`);
    assert.match(notes, /Selecting a recipe does not select the packaged content skills/u);
    for (const id of optionalWritingStages) {
      await absent(join(f.cwd, '.claude', 'skills', id, 'SKILL.md'));
      assert.ok(notes.includes(`--skill ${id}`), `missing explicit opt-in for ${id}`);
    }
  }
});

test('maintained assets and campaigns keep customer processes and records while writing stages and continuations are selected separately', async (t) => {
  const { packDir } = await maintainedRecipePack();
  const f = { ...await fixture(t), packDir, minimal: true };
  const policy = 'Use the customer editorial checklist and existing record format.\n';
  const records = 'record_id,publication_state\nasset-17,draft\n';
  await writeFile(join(f.cwd, 'AGENTS.md'), policy);
  await writeFile(join(f.cwd, 'customer-records.csv'), records);
  const recipePath = id => join(f.cwd, '.claude', 'references', 'recipes', `${id}.md`);
  assert.equal((await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'sourced-linkable-asset'], f)).code, 0);
  const asset = await readFile(recipePath('sourced-linkable-asset'), 'utf8');
  assert.match(asset, /customer's chosen source, editorial and review process/u);
  assert.match(asset, /an unrun pass is not a completed review/u);
  assert.match(asset, /A draft, green build or copied command does not prove publication/u);
  assert.match(asset, /select it separately with `agentlinkops agent setup --client CLIENT --recipe qualified-campaign-handoff` before reading it/u);
  await absent(recipePath('qualified-campaign-handoff'));
  for (const id of optionalWritingStages) await absent(join(f.cwd, '.claude', 'skills', id, 'SKILL.md'));

  const customerRecordPaths = ['customer-records.csv'];
  await absent(join(f.cwd, 'ledger.json'));
  const beforeWriting = await installerOwnedSnapshot(f, customerRecordPaths);
  await assert.rejects(
    run(['agent', 'setup', '--client', 'claude-code', ...optionalWritingStages.flatMap(id => ['--skill', id])], f),
    { name: 'ConfigError', message: 'Unknown skill source-cited-content-builder.' },
    'the product selection must not silently supply the held optional content pack',
  );
  assert.deepEqual(await installerOwnedSnapshot(f, customerRecordPaths), beforeWriting);
  await absent(join(f.cwd, 'ledger.json'));
  for (const id of optionalWritingStages) await absent(join(f.cwd, '.claude', 'skills', id, 'SKILL.md'));
  assert.equal(await readFile(recipePath('sourced-linkable-asset'), 'utf8'), asset);
  await absent(recipePath('qualified-campaign-handoff'));

  const continuation = await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'qualified-campaign-handoff'], f);
  assert.equal(continuation.code, 0, continuation.err || continuation.out);
  assert.deepEqual(continuation.json.selection.recipes.map(row => row.id), ['qualified-campaign-handoff']);
  assert.equal(await readFile(recipePath('sourced-linkable-asset'), 'utf8'), asset);
  const campaign = await readFile(recipePath('qualified-campaign-handoff'), 'utf8');
  assert.match(campaign, /customer's chosen source, editorial and review process/u);
  assert.match(campaign, /customer's chosen files, CRM or other record system owns contacts and relationships/u);
  assert.match(campaign, /bundled local CRM is optional and applies only when the customer chooses that store/u);
  assert.match(campaign, /this recipe sends no messages and activates no sequence/u);
  for (const id of ['agentlinkops-assets', 'agentlinkops-campaigns']) {
    const skill = await readFile(join(f.cwd, '.claude', 'skills', id, 'SKILL.md'), 'utf8');
    if (id === 'agentlinkops-campaigns') {
      assert.match(skill, /For research alone, stop there\.[\s\S]+When authorized, save the product, campaign and qualified opportunities in the customer's adopted record system\./u);
      assert.match(skill, /AgentLinkOps can hold private contacts and prospect records when available and authorized; preserve those IDs when using external mail tools\./u);
      assert.match(skill, /The optional \[backlink ledger and reporting helper\]/u);
      const guide = await readFile(join(f.cwd, '.claude', 'skills', id, 'references', 'first-campaign.md'), 'utf8');
      for (const choice of ['Use our existing tools.', 'Help me set up Outreach CRM.', 'Keep drafts here for now.']) {
        assert.ok(guide.includes(`**${choice}**`), choice);
      }
    } else {
      assert.match(skill, /customer's chosen files, CRM or other record system/u);
      assert.match(skill, /bundled local CRM is optional/u);
    }
  }
  assert.match(await readFile(join(f.cwd, '.claude', 'skills', 'agentlinkops-assets', 'SKILL.md'), 'utf8'), /A completed local edit does not establish that the page is deployed/u);
  assert.equal(await readFile(join(f.cwd, 'AGENTS.md'), 'utf8'), policy);
  assert.equal(await readFile(join(f.cwd, 'customer-records.csv'), 'utf8'), records);
  await absent(join(f.cwd, 'ledger.json'));
});

test('removing a maintained recipe and its optional skill leaves accountless checks usable in the customer chosen record format', async (t) => {
  const { checkToFile, validateLocalResult } = await import('../cli/local-result.js');
  const { verifyLink } = await import('../src/verifier/index.js');
  const { packDir } = await maintainedRecipePack();
  const f = { ...await fixture(t), packDir, minimal: true };
  const policy = 'Review and persist observations using our existing CSV and JSON files.\n';
  const recordDir = join(f.cwd, 'customer-evidence');
  const records = 'placement_id,source,target\np-17,https://publisher.example.com/resources,https://example.com/guide\n';
  await mkdir(recordDir);
  await writeFile(join(f.cwd, 'AGENTS.md'), policy);
  await writeFile(join(recordDir, 'placements.csv'), records);
  assert.equal((await run(['agent', 'setup', '--client', 'claude-code', '--recipe', 'placement-reconciliation'], f)).code, 0);
  const corePath = join(f.cwd, '.claude', 'skills', 'agentlinkops-connect', 'references', 'agentlinkops.md');
  const coreBefore = await readFile(corePath, 'utf8');
  const mcpBefore = await readFile(join(f.cwd, '.mcp.json'), 'utf8');
  const input = { source: 'https://publisher.example.com/resources', target: 'https://example.com/guide', scope: 'exact' };
  const fetched = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    assert.ok([input.source, 'https://publisher.example.com/robots.txt'].includes(href), `unexpected outbound fixture URL: ${href}`);
    fetched.push(href);
    return href.endsWith('/robots.txt')
      ? new Response('', { status: 404 })
      : new Response(`<!doctype html><html><body><a href="${input.target}">Customer guide</a></body></html>`, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const options = { hostDelayMs: 0, verify: (value, options) => verifyLink(value, { ...options, fetchImpl, now: '2026-10-06T12:00:00Z' }) };
  const beforePath = join(recordDir, 'before-removal.json');
  const before = await checkToFile(input, beforePath, options);
  assert.equal(before.observation.state, 'present');
  assert.equal(before.observation.evidence.complete, true);
  assert.deepEqual(before.provenance, { execution: 'local', verifier: 'agentlinkops-shared-verifier', raw_html_included: false });
  assert.equal(validateLocalResult(JSON.parse(await readFile(beforePath, 'utf8'))).result_id, before.result_id);

  const removed = await run(['agent', 'remove', '--recipe', 'placement-reconciliation', '--skill', 'agentlinkops-crm', '--apply'], f);
  assert.equal(removed.code, 0, removed.err || removed.out);
  await absent(join(f.cwd, '.claude', 'references', 'recipes', 'placement-reconciliation.md'));
  for (const id of Object.keys(await readPack(packDir)).filter(id => id !== 'agentlinkops-connect'))
    await absent(join(f.cwd, '.claude', 'skills', id, 'SKILL.md'));
  assert.equal(await readFile(corePath, 'utf8'), coreBefore);
  assert.equal(await readFile(join(f.cwd, '.mcp.json'), 'utf8'), mcpBefore);

  // Inject only the HTTP transport; execute the shared verifier and actual portable-file path.
  const afterPath = join(recordDir, 'after-removal.json');
  const after = await checkToFile(input, afterPath, options);
  assert.deepEqual(after, before);
  assert.equal(validateLocalResult(JSON.parse(await readFile(afterPath, 'utf8'))).result_id, before.result_id);
  assert.equal(fetched.filter(url => url === input.source).length, 2);
  assert.equal(await readFile(join(f.cwd, 'AGENTS.md'), 'utf8'), policy);
  assert.equal(await readFile(join(recordDir, 'placements.csv'), 'utf8'), records);
  for (const path of ['.agentlinkops/config.json', '.agentlinkops/links.jsonl', '.agentlinkops/observations.jsonl', 'agentlinkops.sqlite', '.linktrail'])
    await absent(join(f.cwd, path));
});

// 2026-10-13 onboarding: setup ends with the plain next step (where to sign in, where to approve)
// and, on a terminal, offers to connect the CLI as well; agents reading JSON get the command.
test("setup names the sign-in and approval steps and offers the CLI only on a terminal", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  const first = await run(["agent", "setup", "--client", "claude-code"], { cwd, home, packDir: pack });
  assert.equal(first.code, 0, first.err || first.out);
  assert.deepEqual(first.json.next.slice(0, 2), [
    "Claude Code: open it in this folder, run /mcp, select agentlinkops and choose Authenticate.",
    `If the client returns AGENT_APPROVAL_REQUIRED, review its request in Settings → Integrations → AI tools and API keys at ${DEFAULT_ORIGIN}/#/access.`,
  ]);
  assert.ok(first.json.next.includes(`To use the agentlinkops CLI too, run \`npx -y agentlinkops connect\` in a terminal and paste an API key from ${DEFAULT_ORIGIN}/#/access.`));
  const keyed = await run(["agent", "setup", "--client", "claude-code"], { cwd, home, packDir: pack, env: { AGENTLINKOPS_API_KEY: `lt_${"ab".repeat(32)}` } });
  assert.ok(!keyed.json.next.some((line) => line.includes("agentlinkops connect")), "a CLI that already has a key is not sent to connect");
  const order = [];
  const code = await agentMain(["agent", "setup", "--client", "claude-code", "--all-skills"], {
    cwd, home, packDir: pack, env: {}, isTTY: true, now: () => "2026-09-16T00:00:00Z",
    out: (text) => order.push(text.startsWith("done:") ? "summary" : text), err: () => {},
    connectCli: async (origin) => order.push(`connect CLI for ${origin}`),
  });
  assert.equal(code, 0);
  assert.deepEqual(order, ["summary", `connect CLI for ${DEFAULT_ORIGIN}`], "the offer comes after the summary, for the same origin");
  const dry = [];
  await agentMain(["agent", "setup", "--client", "claude-code", "--dry-run"], {
    cwd, home, packDir: pack, env: {}, isTTY: true, out: () => {}, err: () => {}, connectCli: async () => dry.push("asked"),
  });
  assert.deepEqual(dry, [], "a dry run asks nothing");
});


test("autodetected Hermes conflict does not block Codex or claim ownership of skipped files", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  await mkdir(join(home, ".codex"), { recursive: true });
  const foreign = join(home, ".hermes", "skills", "agentlinkops-demo", "SKILL.md");
  await mkdir(dirname(foreign), { recursive: true });
  await writeFile(foreign, "Customer Hermes skill\n");
  const dry = await run(["agent", "setup", "--dry-run"], { home, cwd, packDir: pack });
  assert.equal(dry.code, 1);
  assert.equal(await stat(join(home, ".codex", "config.toml")).catch(() => null), null);
  const result = await run(["agent", "setup"], { home, cwd, packDir: pack });
  assert.equal(result.code, 1, "partial success still reports the unresolved conflict");
  const codex = result.json.clients.find(c => c.id === "codex");
  const hermes = result.json.clients.find(c => c.id === "hermes");
  assert.equal(codex.mcp.action, "written");
  assert.equal(codex.skills.installed.length, 4);
  assert.equal(hermes.skipped, true);
  assert.deepEqual(hermes.skills.installed, []);
  assert.equal(await readFile(foreign, "utf8"), "Customer Hermes skill\n");
  assert.equal(await stat(join(home, ".hermes", "skills", "agentlinkops-connect")).catch(() => null), null);
  const receipt = JSON.parse(await readFile(join(cwd, ".agentlinkops", "agent-setup.json"), "utf8"));
  assert.deepEqual(receipt.clients, ["codex"]);
  assert.ok(Object.keys(receipt.files).every(file => !file.startsWith(join(home, ".hermes"))));
  const again = await run(["agent", "setup"], { home, cwd, packDir: pack });
  assert.equal(again.json.clients.find(c => c.id === "codex").skills.installed.length, 0);
  const selected = await run(["agent", "setup", "--client", "codex"], { home, cwd, packDir: pack });
  assert.equal(selected.code, 0);
  assert.deepEqual(selected.json.clients.map(c => c.id), ["codex"]);
});

test("explicit multi-client setup remains atomic when one client conflicts", async (t) => {
  const { home, cwd, pack } = await fixture(t);
  const foreign = join(home, ".hermes", "skills", "agentlinkops-demo", "SKILL.md");
  await mkdir(dirname(foreign), { recursive: true });
  await writeFile(foreign, "Customer Hermes skill\n");
  const result = await run(["agent", "setup", "--client", "codex", "--client", "hermes"], { home, cwd, packDir: pack });
  assert.equal(result.code, 1);
  assert.equal(await stat(join(home, ".codex", "config.toml")).catch(() => null), null);
  assert.equal(await stat(join(cwd, ".agentlinkops")).catch(() => null), null);
  assert.equal(await readFile(foreign, "utf8"), "Customer Hermes skill\n");
});

// Synthetic pack fixtures exercise selection mechanics with the maintained manifest's
// membership; held re-applies a source hold to prove it still refuses.
async function selectedPackFixture(f, id, {metadata=true, held=false}={}) {
  const repo=fileURLToPath(new URL('../',import.meta.url));
  const bytes=await readFile(join(repo,'toolkit/plugin/agentlinkops/PACKS.json')).catch(error=>{
    if(error.code==='ENOENT')return readFile(join(repo,'PACKS.json'));throw error;
  });
  const contract=JSON.parse(bytes), selected=contract.packs[id];
  if(held){selected.sourcePolicy='held';selected.holdReasons=['synthetic source hold'];}
  const base=join(f.root,`${id}-${metadata?'selected':'legacy'}-fixture`),packDir=join(base,'skills');
  for(const name of selected.skills){
    await mkdir(join(packDir,name),{recursive:true});await writeFile(join(packDir,name,'SKILL.md'),`# ${name} synthetic selection fixture\n`);
    if(name==='agentlinkops-connect'){await mkdir(join(packDir,name,'references'));await writeFile(join(packDir,name,'references/agentlinkops.md'),'Synthetic connection reference.\n');}
  }
  const artifact={schemaVersion:1,pack:id,skills:selected.skills,defaultCliSkills:selected.defaultCliSkills,mcp:selected.mcp,
    contractSha256:createHash('sha256').update(JSON.stringify(contract)).digest('hex')};
  if(metadata){await writeFile(join(base,'PACKS.json'),JSON.stringify(contract));await writeFile(join(base,'PACK-ARTIFACT.json'),JSON.stringify(artifact));}
  return {packDir,base,contract,artifact};
}

test('selected product artifact defaults to connect and an all-product upgrade retains legacy content selections',async t=>{
  const f={...await fixture(t),minimal:true};const product=await selectedPackFixture(f,'product');
  const first=await run(['agent','setup','--client','claude-code'],{...f,packDir:product.packDir});
  assert.equal(first.code,0,first.err);assert.deepEqual(first.json.selection.skills,['agentlinkops-connect']);
  for(const name of product.contract.packs.product.skills.filter(n=>n!=='agentlinkops-connect'))await absent(join(f.cwd,'.claude/skills',name));
  // Recreate the older ten-skill bundle in a separate synthetic source directory.
  const old=await selectedPackFixture(f,'product',{metadata:false});
  for(const name of optionalWritingStages){await mkdir(join(old.packDir,name));await writeFile(join(old.packDir,name,'SKILL.md'),`# retained ${name}\n`);}
  const legacy=await run(['agent','setup','--client','claude-code','--all-skills'],{...f,packDir:old.packDir});
  assert.equal(legacy.code,0,legacy.err);
  const customized=join(f.cwd,'.claude/skills/source-cited-humanizer/SKILL.md');await writeFile(customized,'Customer-selected editorial rules.\n');
  const receiptBefore=JSON.parse(await readFile(receiptAt(f))),mcpBefore=await readFile(join(f.cwd,'.mcp.json'));
  const upgraded=await run(['agent','setup','--client','claude-code','--all-skills'],{...f,packDir:product.packDir});
  assert.equal(upgraded.code,0,upgraded.err);assert.equal(upgraded.json.selection.skills.length,5);
  assert.equal(await readFile(customized,'utf8'),'Customer-selected editorial rules.\n');
  const receiptAfter=JSON.parse(await readFile(receiptAt(f)));
  for(const name of optionalWritingStages){const path=join(f.cwd,'.claude/skills',name,'SKILL.md');assert.ok(upgraded.json.retainedExisting.includes(path));assert.equal(receiptAfter.files[path],receiptBefore.files[path]);}
  assert.ok(mcpBefore.equals(await readFile(join(f.cwd,'.mcp.json'))));
  assert.deepEqual(upgraded.json.pruned,[]);
  await rm(join(product.base,'PACK-ARTIFACT.json'));
  const sourceUpgrade=await run(['agent','setup','--client','claude-code','--all-skills'],{...f,packDir:product.packDir});
  assert.equal(sourceUpgrade.code,0,sourceUpgrade.err);
  assert.ok(sourceUpgrade.json.retainedExisting.includes(customized),'manifest-only source selection must remain additive');
  assert.equal(await readFile(customized,'utf8'),'Customer-selected editorial rules.\n');
});

test('explicit optional pack installs without a core skill, MCP setup or account prompt',async t=>{
  const seoFixture={...await fixture(t),minimal:true},seo=await selectedPackFixture(seoFixture,'seo');
  const seoResult=await run(['agent','setup','--client','claude-code','--all-skills'],{...seoFixture,packDir:seo.packDir});
  assert.equal(seoResult.code,0,seoResult.err);assert.equal(seoResult.json.selection.skills.length,8);
  assert.equal(seoResult.json.clients[0].mcp.action,'not selected');await absent(join(seoFixture.cwd,'.mcp.json'));
  const f={...await fixture(t),minimal:true},content=await selectedPackFixture(f,'content');
  let connectCalls=0;
  await assert.rejects(
    run(['agent','setup','--client','claude-code'],{...f,packDir:content.packDir}),
    {name:'ConfigError',message:'Select optional pack skills with --skill ID or --all-skills; product recipes are a separate selection.'},
  );
  await absent(receiptAt(f));await absent(join(f.cwd,'.mcp.json'));await absent(join(f.cwd,'.claude/skills'));
  const result=await run(['agent','setup','--client','claude-code','--all-skills'],{...f,packDir:content.packDir,connectCli:async()=>{connectCalls++;}});
  assert.equal(result.code,0,result.err);assert.equal(result.json.selection.skills.length,5);
  assert.equal(result.json.clients[0].mcp.action,'not selected');assert.equal(connectCalls,0);
  assert.doesNotMatch(result.json.next.join('\n'),/Authenticate|approve the agent|paste an API key|MCP OAuth/);
  await absent(join(f.cwd,'.mcp.json'));await absent(join(f.cwd,'.claude/skills/agentlinkops-connect'));
  assert.deepEqual(JSON.parse(await readFile(receiptAt(f))).mcp,{});
});

test('held or inconsistent selected-pack metadata refuses before installation writes',async t=>{
  const f={...await fixture(t),minimal:true};
  for(const id of ['content','seo']){
    const held=await selectedPackFixture(f,id,{held:true});
    await assert.rejects(
      run(['agent','setup','--client','claude-code','--all-skills'],{...f,packDir:held.packDir}),
      {name:'ConfigError',message:'The selected pack metadata disagrees with its files or source hold.'},
    );
    await absent(receiptAt(f));await absent(join(f.cwd,'.mcp.json'));await absent(join(f.cwd,'.claude/skills'));
  }
  const product=await selectedPackFixture(f,'product');product.artifact.skills=product.artifact.skills.slice(1);
  await writeFile(join(product.base,'PACK-ARTIFACT.json'),JSON.stringify(product.artifact));
  await assert.rejects(
    run(['agent','setup','--client','claude-code','--all-skills'],{...f,packDir:product.packDir}),
    {name:'ConfigError',message:'The selected pack metadata disagrees with its files or source hold.'},
  );
  await absent(receiptAt(f));await absent(join(f.cwd,'.mcp.json'));await absent(join(f.cwd,'.claude/skills'));
});

test("new setup defaults and explicit modes cover every client without widening a rerun", async (t) => {
  assert.deepEqual(MCP_MODES, {
    managed: "/mcp/managed", readonly: "/mcp/managed/readonly", autonomous: "/mcp", all: "/mcp/all",
  });
  assert.deepEqual(Object.fromEntries(AGENT_CLIENTS.map(({ id, view }) => [id, view])), {
    "claude-code": "/mcp/managed", codex: "/mcp", cursor: "/mcp", "gemini-cli": "/mcp", hermes: "/mcp/managed",
  });
  const f = await minimalFixture(t);
  const setup = ["agent", "setup", ...AGENT_CLIENTS.flatMap(({ id }) => ["--client", id])];
  const hermes = join(f.home, ".hermes/config.yaml");
  await mkdir(dirname(hermes));
  await writeFile(hermes, "model: local\n");
  for (const mode of ["all", "readonly", "managed", "autonomous"]) {
    const url = DEFAULT_ORIGIN + MCP_MODES[mode];
    const choice = [...setup, "--mode=" + mode];
    const result = await run(choice, f);
    assert.equal(result.code, 0, result.out);
    const receipt = JSON.parse(await readFile(receiptAt(f)));
    assert.equal(Object.keys(receipt.mcp).length, 4);
    for (const { id, mcp, view } of result.json.clients) {
      assert.equal(view, url, id);
      if (id === "hermes") {
        assert.equal(mcp.action, "printed");
        assert.equal(mcp.snippet, `mcp_servers:\n  agentlinkops:\n    url: ${url}\n    auth: oauth\n`);
        assert.equal(receipt.mcp[hermes], undefined);
        continue;
      }
      assert.equal(mcp.action, "written", id);
      assert.equal(receipt.mcp[mcp.file].url, url);
      const text = await readFile(mcp.file, "utf8");
      assert.equal(text.split("agentlinkops" + (id === "codex" ? "]" : '"')).length, 2);
      if (id === "codex")
        assert.equal(text, `\n[mcp_servers.agentlinkops]\nurl = "${url}"\n`);
      else {
        const entry = JSON.parse(text).mcpServers.agentlinkops;
        assert.equal(id === "gemini-cli" ? entry.httpUrl : entry.url, url);
      }
    }
    const installed = await installerOwnedSnapshot(f);
    for (const args of [choice, setup]) {
      const again = await run(args, f);
      assert.equal(again.code, 0, again.out);
      for (const c of again.json.clients) {
        assert.equal(c.view, url);
        assert.equal(c.mcp.action, c.id === "hermes" ? "printed" : "unchanged");
      }
    }
    const status = await run(["agent", "status"], f);
    assert.equal(status.json.clients.length, 5);
    for (const c of status.json.clients) {
      assert.equal(c.view, c.id === "hermes" ? null : url);
      assert.equal(c.expectedView, url);
      assert.equal(c.mcp.state, c.id === "hermes" ? "manual" : "configured");
    }
    assert.deepEqual(await installerOwnedSnapshot(f), installed);
    assert.equal(await readFile(hermes, "utf8"), "model: local\n");
  }
  assert.equal((await run(["agent", "remove", "--apply"], f)).code, 0);
  assert.equal(await readFile(hermes, "utf8"), "model: local\n");
});

test("legacy owned URLs survive upgrades, mode switches preserve exact foreign bytes, recovery restores the receipt", async (t) => {
  const f = await minimalFixture(t);
  const claude = join(f.cwd, ".mcp.json");
  const codex = join(f.home, ".codex/config.toml");
  const setup = ["agent", "setup", "--client", "claude-code", "--client", "codex"];
  await mkdir(dirname(codex));
  await mkdir(dirname(receiptAt(f)));
  const all = DEFAULT_ORIGIN + "/mcp/all", exec = DEFAULT_ORIGIN + "/mcp";
  const json = `{ "large":900719925474099312345,"mcpServers":{"foreign":{"url":"${all}"},"agentlinkops":{ "url" : "${all}", "type":"http" }}, "same":1, "same":2 }\n`;
  const toml = `model = "mine"\n\n[mcp_servers.agentlinkops]\nurl = "${exec}"\n\n[mcp_servers.other]\nurl = "${exec}"\n`;
  await writeFile(claude, json);
  await writeFile(codex, toml);
  await writeFile(receiptAt(f), JSON.stringify({
    scope: "project", origin: DEFAULT_ORIGIN, files: {}, clients: ["claude-code", "codex"],
    mcp: {
      [claude]: { client: "claude-code", format: "mcpServers-json", url: all },
      [codex]: { client: "codex", format: "toml-mcp_servers", url: exec },
    },
  }));
  const upgrade = await run(setup, f);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.deepEqual(upgrade.json.clients.map(c => c.view), [all, exec]);
  assert.equal(await readFile(claude, "utf8"), json);
  assert.equal(await readFile(codex, "utf8"), toml);
  const before = await installerOwnedSnapshot(f);
  const change = [...setup, "--mode", "readonly"];
  const dry = await run([...change, "--dry-run"], f);
  assert.deepEqual(dry.json.clients.map(c => c.mcp.action), ["would write", "would write"]);
  assert.deepEqual(await installerOwnedSnapshot(f), before);
  await assert.rejects(run(change, {
    ...f, afterOperation: (i) => { if (i === 2) throw Error("interrupted after receipt"); },
  }), /interrupted after receipt/);
  const next = DEFAULT_ORIGIN + "/mcp/managed/readonly";
  assert.equal(await readFile(claude, "utf8"), json.replace(`"url" : "${all}"`, `"url" : "${next}"`));
  assert.equal(await readFile(codex, "utf8"), toml.replace(exec, next));
  assert.equal(JSON.parse(await readFile(receiptAt(f))).mcp[claude].url, next);
  assert.equal((await run(["agent", "recover", "--apply"], f)).code, 0);
  assert.deepEqual(await installerOwnedSnapshot(f), before);
  assert.equal((await run(change, f)).code, 0);
  assert.equal((await run([...setup, "--mode", "all"], f)).code, 0);
  assert.equal(await readFile(claude, "utf8"), json);
  assert.equal((await run(["agent", "setup", "--client", "codex", "--mode", "autonomous"], f)).code, 0);
  assert.equal(await readFile(codex, "utf8"), toml);
  assert.equal(JSON.parse(await readFile(receiptAt(f))).mcp[claude].url, all);
});

test("a second project can use a recognized global Codex setup but cannot claim or switch it", async (t) => {
  const f = await minimalFixture(t);
  const setup = ["agent", "setup", "--client", "codex"];
  assert.equal((await run([...setup, "--mode", "readonly"], f)).code, 0);
  const before = await installerOwnedSnapshot(f);
  const other = { ...f, cwd: join(f.root, "second-project") };
  await mkdir(other.cwd);
  const existing = await run(setup, other);
  assert.equal(existing.code, 0);
  assert.equal(existing.json.clients[0].view, DEFAULT_ORIGIN + "/mcp/managed/readonly");
  assert.deepEqual(JSON.parse(await readFile(receiptAt(other))).mcp, {});
  assert.equal((await run([...setup, "--mode", "managed"], other)).code, 1);
  assert.equal((await run(["agent", "remove", "--apply"], other)).code, 0);
  assert.deepEqual(await installerOwnedSnapshot(f), before);
});

test("invalid, repeated and optional-pack mode flags fail before any install", async (t) => {
  const f = await minimalFixture(t);
  for (const flags of [
    ["--mode"], ["--mode="], ["--mode", "constructor"], ["--mode=__proto__"],
    ["--mode", "/mcp/all"], ["--mode=bogus"], ["--mode", "readonly", "--mode=all"],
    ["--mode=managed", "--mode=managed"], ["--mode", "--mode", "managed"],
  ]) await assert.rejects(run(["agent", "setup", "--client", "codex", ...flags], f), /--mode/);
  for (const sub of ["status", "remove", "recover"])
    await assert.rejects(run(["agent", sub, "--mode=managed"], f), { name: "ConfigError" });
  const { packDir } = await selectedPackFixture(f, "seo");
  await assert.rejects(run(["agent", "setup", "--client", "codex", "--all-skills", "--mode=all"], { ...f, packDir }), /--mode/);
  await absent(receiptAt(f));
  await absent(join(f.home, ".codex/config.toml"));
  await absent(join(f.cwd, ".agents"));
});

test("user-scoped choices persist across folders without treating printed Claude setup as installed", async (t) => {
  const f = await minimalFixture(t);
  const setup = ["agent", "setup", "--scope", "user", "--client", "claude-code", "--client", "cursor"];
  assert.equal((await run([...setup, "--mode=all"], f)).code, 0);
  const other = { ...f, cwd: join(f.root, "work") };
  await mkdir(other.cwd);
  const changed = await run([...setup, "--mode=readonly"], other);
  assert.equal(changed.code, 0, changed.out);
  const url = DEFAULT_ORIGIN + "/mcp/managed/readonly";
  assert.equal(changed.json.clients[0].mcp.snippet, "claude mcp add --transport http --scope user agentlinkops " + url);
  assert.equal((await run(setup, f)).json.clients[0].mcp.snippet, changed.json.clients[0].mcp.snippet);
  const status = await run(["agent", "status", "--scope", "user"], other);
  assert.deepEqual(status.json.clients.map(c => [c.id, c.mcp.state, c.view, c.expectedView]), [
    ["claude-code", "manual", null, url], ["cursor", "configured", url, url],
  ]);
  await absent(join(f.home, ".claude.json"));
  await absent(receiptAt(f));
  await absent(receiptAt(other));
});

test("ambiguous definitions and custom settings block explicit mode changes atomically", async (t) => {
  const f = await minimalFixture(t);
  const setup = ["agent", "setup", "--client", "codex", "--client", "gemini-cli"];
  const toml = join(f.home, ".codex/config.toml");
  const json = join(f.cwd, ".gemini/settings.json");
  await mkdir(dirname(json));
  const foreign = '"n":900719925474099312345,"n":1';
  await writeFile(json, `{ ${foreign}, "mcpServers": { "other": { "url": "keep" } } }\n`);
  assert.equal((await run([...setup, "--mode", "all"], f)).code, 0);
  const before = await installerOwnedSnapshot(f);
  assert.ok(before[json].includes(foreign));
  const requested = DEFAULT_ORIGIN + "/mcp/managed";
  const entry = `{"httpUrl":"${DEFAULT_ORIGIN}/mcp/all"}`;
  for (const [file, contents] of [
    [toml, before[toml] + 'enabled = false\n'],
    [toml, before[toml] + `[mcp_servers.other]\nurl = "${requested}"\n[mcp_servers.agentlinkops.headers]\nx = "local"\n`],
    [toml, before[toml] + before[toml]],
    [toml, before[toml].replace("[mcp_servers.agentlinkops]", '[mcp_servers."agentlinkops"]')],
    [toml, `mcp_servers.agentlinkops.url = "${requested}"\n`],
    [toml, `[mcp_servers."a\\u0067entlinkops"]\nurl = "${requested}"\n`],
    [toml, `[mcp_servers.agentlinkops]\nurl = "https://other.example/mcp"\n[mcp_servers.other]\nurl = "${requested}"\n`],
    [json, before[json].replace(entry, `{"headers":{},"httpUrl":"${requested}"}`)],
    [json, before[json].replace(entry, `${entry},"agentlinkops":${entry}`)],
    [json, before[json].replace(entry, `{"httpUrl":"other","httpUrl":"${DEFAULT_ORIGIN}/mcp/all"}`)],
    [json, before[json].replace(entry, `{"httpUrl":"${requested}"}`)],
    [json, '{"mcpServers":{"agentlinkops":null}}'],
    [json, '{"mcpServers":{"agentlinkops":false},"mcpServers":{}}'],
    [json, '{"mcpServers":[]}'],
    [json, "null"],
  ]) {
    await writeFile(file, contents);
    const result = await run([...setup, "--mode", "managed"], f);
    assert.equal(result.code, 1, contents);
    assert.equal(result.json.clients.find(c => c.mcp.file === file).mcp.action, "conflict");
    assert.deepEqual(await installerOwnedSnapshot(f), { ...before, [file]: contents });
    await writeFile(file, before[file]);
  }
  assert.equal((await run([...setup, "--mode=managed", "--origin=https://other.example"], f)).code, 1);
  assert.deepEqual(await installerOwnedSnapshot(f), before);
});

test("legacy unowned sections and invalid ownership records never authorize a switch", async (t) => {
  const f = await minimalFixture(t);
  const setup = ["agent", "setup", "--client", "claude-code"];
  assert.equal((await run([...setup, "--mode", "all"], f)).code, 0);
  const path = receiptAt(f), file = join(f.cwd, ".mcp.json");
  const original = JSON.parse(await readFile(path));
  const config = await readFile(file);
  for (const invalid of [
    { ...original, scope: "user" },
    { ...original, manualModes: { "claude-code": "managed" } },
    { ...original, mcp: { [file]: { ...original.mcp[file], url: DEFAULT_ORIGIN + "/mcp/unknown" } } },
  ]) {
    await writeFile(path, JSON.stringify(invalid));
    await assert.rejects(run([...setup, "--mode=managed"], f), /receipt is invalid/);
    assert.deepEqual(await readFile(file), config);
  }
  delete original.mcp;
  await writeFile(path, JSON.stringify(original));
  assert.equal((await run(setup, f)).json.clients[0].view, DEFAULT_ORIGIN + "/mcp/all");
  assert.equal((await run([...setup, "--mode=managed"], f)).code, 1);
  assert.equal((await run(["agent", "remove", "--apply"], f)).code, 0);
  assert.deepEqual(await readFile(file), config);
});

test("a malformed preview or repeated boolean cannot install, switch, remove or recover", async (t) => {
  const f = await minimalFixture(t);
  const setup = ["agent", "setup", "--client", "claude-code"];
  const invalid = [
    ["--dry-run=true"], ["--dry-run", "true"], ["--dry-run="], ["--dry-run=false"],
    ["--dry-run", "--dry-run"], ["--dry-run=true", "--dry-run"], ["--dry-run", "--dry-run=false"],
    ["--json", "false"], ["--json", "--json"], ["--all-skills=true"], ["--all-skills", "--all-skills"],
  ];
  for (const flags of invalid)
    await assert.rejects(run([...setup, ...flags], f), /boolean flag/, flags.join(" "));
  await absent(receiptAt(f));
  await absent(join(f.cwd, ".mcp.json"));
  await absent(join(f.cwd, ".claude"));

  assert.equal((await run([...setup, "--mode=readonly"], f)).code, 0);
  const before = await installerOwnedSnapshot(f);
  for (const flags of invalid)
    await assert.rejects(run([...setup, "--mode=all", ...flags], f), /boolean flag/);
  for (const sub of ["remove", "recover"]) {
    for (const flags of [["--apply", "true"], ["--apply", "--apply"], ["--apply=false", "--apply"], ["--apply", "--json=false"]])
      await assert.rejects(run(["agent", sub, ...flags], f), /boolean flag/);
  }
  const valid = await run([...setup, "--mode=all", "--dry-run", "--json"], f);
  assert.equal(valid.json.clients[0].mcp.action, "would write");
  assert.deepEqual(await installerOwnedSnapshot(f), before);
});

test("status distinguishes expected and observed URLs without trusting an origin from disk", async (t) => {
  const f = await minimalFixture(t);
  const origin = "https://pilot.example:8443";
  const expected = origin + "/mcp/managed/readonly", drifted = origin + "/mcp/all";
  const setup = ["agent", "setup", "--client", "claude-code", "--origin", origin, "--mode=readonly"];
  assert.equal((await run(setup, f)).code, 0);
  const config = join(f.cwd, ".mcp.json"), receipt = await readFile(receiptAt(f));
  const status = ["agent", "status", "--origin", origin];
  const defaults = await run(["agent", "status"], f);
  assert.equal(defaults.json.origin, DEFAULT_ORIGIN);
  assert.equal(defaults.json.clients[0].view, null);
  assert.equal(defaults.json.clients[0].expectedView, DEFAULT_ORIGIN + MCP_MODES.managed);
  assert.equal(defaults.json.clients[0].mcp.state, "different");
  assert.ok(!defaults.out.includes(origin));
  for (const unsafe of ["https://name@pilot.example", origin + "/mcp", origin + "?key=redacted", "http://pilot.example"])
    await assert.rejects(run(["agent", "status", "--origin", unsafe], f), /canonical https origin/);

  const original = await readFile(config, "utf8");
  for (const [contents, state, view] of [
    [original, "configured", expected],
    [original.replace(expected, drifted), "different", drifted],
    [original.replace(expected, origin + "/mcp/all?key=never-echo"), "different", null],
    [original.replace(expected, "https://never-echo.example/mcp"), "different", null],
    [original.replace(expected, origin + "/mcp/never-echo"), "different", null],
    ["{broken", "different", null],
    ['{"mcpServers":{}}', "absent", null],
  ]) {
    await writeFile(config, contents);
    const result = await run(status, f);
    const client = result.json.clients[0];
    assert.equal(client.mcp.state, state);
    assert.equal(client.view, view);
    assert.equal(client.expectedView, expected);
    assert.doesNotMatch(result.out, /never-echo/);
    let terminal;
    await agentMain(status, { ...f, isTTY: true, env: {}, out: text => { terminal = text; } });
    assert.ok(terminal.includes(`observed ${view ?? "-"}  expected ${expected}`));
    assert.doesNotMatch(terminal, /never-echo/);
    assert.equal(await readFile(config, "utf8"), contents);
  }
  await rm(config);
  const missing = (await run(status, f)).json.clients[0];
  assert.deepEqual([missing.mcp.state, missing.view, missing.expectedView], ["absent", null, expected]);
  await absent(config);
  assert.deepEqual(await readFile(receiptAt(f)), receipt);
});


function privateJournal(f) {
  const scope = createHash("sha256").update(f.cwd).digest("hex");
  return join(f.home, ".agentlinkops", `agent-setup-project-${scope}.journal.json`);
}

test("cross-root mode changes keep rollback bytes out of the project and recover older journals", async (t) => {
  const f = await minimalFixture(t);
  const config = join(f.home, ".codex/config.toml");
  const legacy = join(f.cwd, ".agentlinkops/agent-setup-project.journal.json");
  await mkdir(dirname(config), { recursive: true });
  await writeFile(config, 'model = "private-sibling-setting"\n');
  const setup = ["agent", "setup", "--client", "codex", "--mode"];
  assert.equal((await run([...setup, "readonly"], f)).code, 0);
  const old = await readFile(config);
  const interrupt = async () => assert.rejects(run([...setup, "managed"], {
    ...f, afterOperation: () => { throw Error("simulated interruption"); },
  }), /simulated interruption/);
  await interrupt();
  await absent(legacy);
  const file = privateJournal(f);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const bytes = await readFile(file);
  const entry = JSON.parse(bytes).entries.find(e => e.path === config);
  assert.deepEqual(Buffer.from(entry.before, "base64"), old);
  assert.equal((await run(["agent", "recover", "--apply"], f)).code, 0);
  await absent(file);
  assert.deepEqual(await readFile(config), old);
  await interrupt();
  await writeFile(legacy, await readFile(file));
  await assert.rejects(run(["agent", "recover", "--apply"], f), /Multiple recovery journals/);
  await rm(file);
  await assert.rejects(run([...setup, "managed"], f), /interrupted installer/);
  assert.equal((await run(["agent", "recover", "--apply"], f)).code, 0);
  await absent(legacy);
  assert.deepEqual(await readFile(config), old);
});
