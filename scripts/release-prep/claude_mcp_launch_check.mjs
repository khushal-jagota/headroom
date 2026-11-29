// Launch Claude once through the Claude Agent SDK, with the MCP server that the candidate's Claude
// adapter adds (`panels mcp`, stdio), and keep the session open as a Panels conversation does.
// Samples this process's descendants every 200 ms during the turn and for HOLD_S seconds after it,
// and reports any process whose command line holds "mcp", the MCP server status from the init
// message, the answer and the turn time. Run once with MCP=1 and once with MCP=0 to compare.
// The `panels` on PATH must point at the candidate CLI, with PLAN_SERVER_URL at a private home.
// Usage: SDK=<dir of @anthropic-ai/claude-agent-sdk> CLAUDE=<claude executable> MCP=1|0 HOLD_S=15 node claude_mcp_launch_check.mjs OUT_JSON
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { query } = await import(pathToFileURL(process.env.SDK + '/sdk.mjs').href);
const out = process.argv[2];
const hold = Number(process.env.HOLD_S ?? 15) * 1000;

function descendants() {
  const parent = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      parent.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch {}
  }
  const found = [];
  const walk = (pid) => {
    for (const [child, p] of parent) if (p === pid) {
      let cmd = '';
      try { cmd = readFileSync(`/proc/${child}/cmdline`, 'utf8').replaceAll('\0', ' ').trim(); } catch {}
      found.push({ pid: child, cmd: cmd.slice(0, 160) });
      walk(child);
    }
  };
  walk(process.pid);
  return found;
}

const samples = [];
const seen_mcp = new Map();
const sample = (phase) => {
  const list = descendants();
  for (const p of list) if (/\bpanels mcp\b|main\.ts mcp\b/.test(p.cmd) && !seen_mcp.has(p.pid)) seen_mcp.set(p.pid, { ...p, first_seen: Date.now() - started, phase });
  for (const [pid, p] of seen_mcp) if (!list.some((x) => x.pid === pid) && p.gone === undefined) p.gone = Date.now() - started;
  samples.push({ t: Date.now() - started, phase, count: list.length, mcp_alive: list.filter((p) => /\bpanels mcp\b|main\.ts mcp\b/.test(p.cmd)).length });
};

let release;
const held = new Promise((resolve) => { release = resolve; });
async function* input() {
  yield { type: 'user', message: { role: 'user', content: 'Reply with the single word OK. Do not use any tool.' }, parent_tool_use_id: null, session_id: '' };
  await held; // stay open, as a conversation does between turns
}
const started = Date.now();
let phase = 'turn';
const timer = setInterval(() => sample(phase), 200);
const options = {
  pathToClaudeCodeExecutable: process.env.CLAUDE,
  systemPrompt: { type: 'preset', preset: 'claude_code' },
  model: process.env.MODEL || 'claude-haiku-5-5',
  permissionMode: 'default',
  cwd: process.env.TMPDIR,
  env: { ...process.env },
  ...(process.env.MCP === '1' ? { mcpServers: { panels: { type: 'stdio', command: 'panels', args: ['mcp'] } } } : {}),
};
const result = { mcp_configured: process.env.MCP === '1', init_mcp_servers: null, init_tools_with_mcp: null, answer: null, turn_ms: null, is_error: null };
const q = query({ prompt: input(), options });
for await (const m of q) {
  if (m.type === 'system' && m.subtype === 'init') {
    result.init_mcp_servers = m.mcp_servers;
    result.init_tools_with_mcp = (m.tools || []).filter((t) => t.startsWith('mcp__'));
  }
  if (m.type === 'result') {
    result.answer = m.result ?? null;
    result.is_error = m.is_error;
    result.turn_ms = Date.now() - started;
    phase = 'held_open';
    await new Promise((r) => setTimeout(r, hold));
    break;
  }
}
release();
clearInterval(timer);
const after_turn = samples.filter((s) => s.phase === 'held_open');
result.processes_during_hold = { min: Math.min(...after_turn.map((s) => s.count)), max: Math.max(...after_turn.map((s) => s.count)) };
result.mcp_processes = [...seen_mcp.values()];
result.mcp_alive_during_hold = Math.max(0, ...after_turn.map((s) => s.mcp_alive));
writeFileSync(out, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
process.exit(0);
