// DP-0036-T06: the client view table. Which MCP view each agent client should connect to and
// where it keeps skills and MCP configuration, from the client behavior recorded in the
// agent-surface research (docs/research/agent-surface-v2-2026-09-15/report.md §1 and §6).
// Read by `agentlinkops agent setup` (DP-0036-T09), GET /v1/catalog.json and the generators.
// Pure data; no imports. Paths use `~` for the home directory and are relative to the
// project root otherwise.
// Explicit installer choices. Defaults for new installations stay in AGENT_CLIENTS.
export const MCP_MODES = Object.freeze({
  managed: '/mcp/managed',
  readonly: '/mcp/managed/readonly',
  autonomous: '/mcp',
  all: '/mcp/all',
});

export const AGENT_CLIENTS = [
  {
    id: 'claude-code', name: 'Claude Code',
    detect: ['~/.claude', '~/.claude.json'],
    skills: { project: '.claude/skills', user: '~/.claude/skills' },
    mcp: { scope: 'project', file: '.mcp.json', format: 'mcpServers-json' },
    view: MCP_MODES.managed, deferral: true,
    reason: 'Interactive Claude Code sessions can present the review form. Choose autonomous explicitly for an unattended agent.',
  },
  {
    id: 'codex', name: 'Codex',
    detect: ['~/.codex'],
    skills: { project: '.agents/skills', user: '~/.agents/skills' },
    mcp: { scope: 'user', file: '~/.codex/config.toml', format: 'toml-mcp_servers' },
    view: MCP_MODES.autonomous, deferral: false,
    reason: 'One exec tool keeps discovery on demand. Use managed only with a client that can present the review form.',
  },
  {
    id: 'cursor', name: 'Cursor',
    detect: ['~/.cursor'],
    skills: { project: '.agents/skills', user: '~/.agents/skills' },
    mcp: { scope: 'project', file: '.cursor/mcp.json', format: 'mcpServers-json' },
    view: MCP_MODES.autonomous, deferral: false,
    reason: 'One exec tool leaves room for the other servers connected to Cursor.',
  },
  {
    id: 'gemini-cli', name: 'Gemini CLI',
    detect: ['~/.gemini'],
    skills: { project: '.agents/skills', user: '~/.agents/skills' },
    mcp: { scope: 'project', file: '.gemini/settings.json', format: 'mcpServers-httpUrl' },
    view: MCP_MODES.autonomous, deferral: false,
    reason: 'One exec tool keeps the listing small across Gemini CLI versions.',
  },
  {
    id: 'hermes', name: 'Hermes Agent',
    detect: ['~/.hermes'],
    skills: { user: '~/.hermes/skills' },
    mcp: { scope: 'user', file: '~/.hermes/config.yaml', format: 'yaml-mcp_servers' },
    view: MCP_MODES.managed, deferral: true,
    reason: 'Use the grouped tools for an interactive Hermes session. Choose autonomous explicitly for an unattended agent.',
  },
];
export const clientById = id => AGENT_CLIENTS.find(client => client.id === id) ?? null;
