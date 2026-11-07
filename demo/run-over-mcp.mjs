// A real run beside the channels: one invented file, the writer step on the
// claude-code channel, the voice and fact steps through MCP (the server of
// demo/mcp-claude-server.mjs). Invented writer and invented text only —
// nothing of the maintainer's is ever read here. Run with Node 24:
//   node demo/run-over-mcp.mjs [model]
// It prints the run's figures and leaves the run folder in /tmp to inspect.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapterFor } from '../src/adapters/index.mjs';
import { findEngine } from '../src/engine.mjs';
import { runTimbre } from '../src/run.mjs';
import { readVoice } from '../src/voice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODEL = process.argv[2];
const engine = findEngine();

const tmp = mkdtempSync(path.join(os.tmpdir(), 'timbre-beside-'));
cpSync(path.join(HERE, '..', 'test', 'fixtures', 'voice'), path.join(tmp, 'voice'), { recursive: true });
cpSync(path.join(HERE, '..', 'test', 'fixtures', 'post.md'), path.join(tmp, 'post.md'));
const server = ['node', path.join(HERE, 'mcp-claude-server.mjs'), ...(MODEL ? [MODEL] : [])];
writeFileSync(
  path.join(tmp, 'voice', 'config.json'),
  JSON.stringify({
    models: {
      default: { use: 'claude-code', model: MODEL ?? 'sonnet' },
      voice: { use: 'mcp', tool: 'answer', servers: [{ name: 'claude-mcp', command: server }] },
      fact: { use: 'mcp', tool: 'answer', servers: [{ name: 'claude-mcp', command: server }] },
    },
  }),
);
mkdirSync(path.join(tmp, 'run'), { recursive: true });
process.env.TIMBRE_BATCH_MS = '300';

const asked = [];
const desk = {
  ask(q, answer) {
    asked.push(q.payload);
    setTimeout(() => answer(q.payload.proposal), 5); // the person approves everything, so the demo ends
  },
  withdraw() {},
};

const voice = readVoice(path.join(tmp, 'voice'));
const res = await runTimbre({
  file: path.join(tmp, 'post.md'),
  voice,
  adapter: await adapterFor(path.join(tmp, 'post.md')),
  engine,
  desk,
  run: path.join(tmp, 'run'),
  date: new Date().toISOString().slice(0, 10),
});

assert.deepEqual(res.errors, [], JSON.stringify(res.errors));
const rows = readFileSync(path.join(tmp, 'run', 'costs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
console.log('passages:', res.passages, 'asked on the page:', asked.length);
console.log('proposal:', res.proposal.file);
console.log('steps as they ran:');
for (const r of rows) console.log(`  ${r.step.padEnd(7)} use=${String(r.use).padEnd(11)} server=${String(r.server ?? '-').padEnd(10)} ok=${r.ok}${r.usd != null ? ` usd=${r.usd}` : ''}${r.why ? ` why=${r.why.slice(0, 80)}` : ''}`);
console.log('costs:', JSON.stringify(res.costs));
console.log('run folder (to inspect):', tmp);
const prop = readFileSync(res.proposal.file, 'utf8');
console.log('proposal head:\n', prop.split('\n').slice(0, 12).join('\n'));
