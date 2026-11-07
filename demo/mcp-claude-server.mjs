// A real MCP model server for timbre: one tool ("answer") that runs Claude
// behind it, per docs/models-mcp.md. The tool call carries the step's
// prompt, brief and files as arguments; the server runs one `claude -p`
// call with the prompt as the system prompt and the answer contract stated
// once (the reply is the step file's object, raw JSON, no files written),
// and answers {json, cost_usd}. The cost comes from Claude's own usage line.
//
// Usage: node demo/mcp-claude-server.mjs [model]   (stdio; a timbre voice
// folder's config names it: { "name": "claude-mcp", "command": ["node",
// ".../mcp-claude-server.mjs"], "tool": "answer" }). Needs Claude Code
// signed in; nothing of a voice folder leaves the machine but this call.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MODEL = process.argv[2]; // optional; absent = the account's default
let buf = '';

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);

/** One `claude -p` call for a tool call's arguments: the answer's {json, cost_usd}. */
function runClaude(args) {
  const system = `${args.system_prompt}
 
(You are behind an MCP channel, and timbre wrote the files for you. For the
 step you are given, your whole answer is the object the step's file would
 have contained — raw JSON and nothing around it: no prose, no fence.)`;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'timbre-mcp-claude-'));
  const promptFile = path.join(dir, 'system.md');
  writeFileSync(promptFile, system);
  const files = Object.entries(args.files ?? {})
    .map(([n, v]) => `--- ${n}\n${JSON.stringify(v, null, 2)}`)
    .join('\n\n');
  const user = `Voice guide and samples, contents included (read for patterns, never copied):
${JSON.stringify(args.voice ?? { guide: { unreadable: true }, samples: [] }, null, 2)}

Folder contents (read them here; never write a file):

${files}`;
  const out = spawnSync('claude', ['-p', '--system-prompt-file', promptFile, '--output-format', 'json', '--no-session-persistence', ...(MODEL ? ['--model', MODEL] : [])], {
    input: user,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 600_000, // the engine's own timeout governs the truthfulness; this is a backstop
  });
  rmSync(dir, { recursive: true, force: true });
  if (out.error) throw new Error(`claude could not run: ${out.error.message}`);
  if (out.status !== 0) throw new Error(`claude exited ${out.status}: ${String(out.stderr ?? '').slice(0, 300)}`);
  let res = {};
  try {
    res = JSON.parse(out.stdout);
  } catch {
    throw new Error(`claude's answer was not the JSON envelope: ${out.stdout.slice(0, 200)}`);
  }
  if (res.is_error) throw new Error(`claude reported an error: ${String(res.result ?? '').slice(0, 300)}`);
  let json;
  try {
    json = JSON.parse(String(res.result ?? '').replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new Error(`claude's answer is not a JSON object: ${String(res.result ?? '').slice(0, 200)}`);
  }
  return { json, cost_usd: res.total_cost_usd ?? null };
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  for (;;) {
    const i = buf.indexOf('\n');
    if (i < 0) break;
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id === undefined) continue; // notifications/initialized
    switch (msg.method) {
      case 'initialize':
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'claude-mcp', version: '0.0.0' } } });
        break;
      case 'tools/list':
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [{ name: 'answer', inputSchema: { type: 'object', required: ['step', 'expects', 'files'] } }],
          },
        });
        break;
      case 'tools/call': {
        try {
          const { json, cost_usd } = runClaude(msg.params.arguments);
          send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ json, cost_usd }) }] } });
        } catch (e) {
          send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
        }
        break;
      }
      default:
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `no method ${msg.method} here` } });
    }
  }
});
