// The mcp model channel: the client against stub servers, then one file through the whole network over MCP.
//   docs/models-mcp.md is the contract; test/mcpstub.mjs is the stand-in server.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { adapterFor } from '../src/adapters/index.mjs';
import { findEngine } from '../src/engine.mjs';
import { mcpModel, serversFor, STEP_FILE } from '../net/neurons/mcp.mjs';
import { runTimbre } from '../src/run.mjs';
import { readVoice } from '../src/voice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUB = path.join(HERE, 'mcpstub.mjs');
const stub = (mode) => [process.execPath, STUB, mode];
let engine;
try {
  engine = findEngine();
} catch {
  engine = null;
}
const SKIP = !engine && 'neuron-engine binary not found (build it: cargo build --release in ../agent-neuron/rust-engine, or set TIMBRE_ENGINE to a folder with the built engine)';

let seq = 0;
function setup(mode, extra) {
  const run = mkdtempSync(path.join(os.tmpdir(), 'timbre-mcp-'));
  process.env.TIMBRE_RUN = run;
  const dir = path.join(run, 'b', 'writer-1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'passages.json'),
    JSON.stringify({ guide: '/guide.md', samples: [], rules: {}, passages: [{ id: 'x#1', text: 'One line.' }] }),
  );
  return { run, dir, servers: [{ name: 'test', command: stub(mode), tool: 'answer', ...(extra && { ...extra }) }] };
}

const costs = (run) =>
  readFileSync(path.join(run, 'costs.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

test('one working server: the file is written by timbre, the cost row is honest', async () => {
  const { run, dir, servers } = setup('ok');
  await mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers }, models: {} });
  const out = JSON.parse(readFileSync(path.join(dir, 'rewrites.json'), 'utf8'));
  assert.deepEqual(out, { 'x#1': { text: 'Put plainly, One line.', round: 1 } });
  const rows = costs(run);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].step, rows[0].use, rows[0].server, rows[0].ok], ['writer', 'mcp', 'test', true]);
  assert.equal(rows[0].usd, undefined);
});

test('a server ending during the handshake fails over; the rows keep the order', async () => {
  const { run, dir, servers } = setup('crash');
  const okServer = { name: 'good', command: stub(), tool: 'answer' };
  await mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers: [servers[0], okServer] }, models: {} });
  const rows = costs(run);
  assert.deepEqual(rows.map((r) => [r.server, r.ok]), [['test', false], ['good', true]]);
  assert.match(rows[0].why ?? '', /the server ended/);
});

test('a reply that is not the step object fails over, and the last one names itself', async () => {
  const { run, dir } = setup('badreply');
  await assert.rejects(
    mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers: [{ name: 'test', command: stub('badreply'), tool: 'answer' }] }, models: {} }),
    /writer model failed \(mcp; tried 1 server\): test: the tool's answer is not a JSON object/,
  );
  const rows = costs(run);
  assert.equal(rows[0].ok, false);
});

test('the envelope {json, cost_usd} is unwrapped; the file carries the object only', async () => {
  const { run, dir } = setup('envelope');
  await mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers: [{ name: 'test', command: stub('envelope'), tool: 'answer' }] }, models: {} });
  const out = JSON.parse(readFileSync(path.join(dir, 'rewrites.json'), 'utf8'));
  assert.ok(!('cost_usd' in out));
  assert.deepEqual(out, { 'x#1': { text: 'Put plainly, One line.', round: 1 } });
  assert.equal(costs(run)[0].usd, 0.01);
});

test('structuredContent and a bare cost_usd both reach the log', async () => {
  for (const mode of ['structured', 'plain-cost']) {
    const { run, dir } = setup(mode);
    await mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers: [{ name: 'test', command: stub(mode), tool: 'answer' }] }, models: {} });
    assert.equal(costs(run)[0].usd, mode === 'plain-cost' ? 0.02 : 0.01);
    const out = JSON.parse(readFileSync(path.join(dir, 'rewrites.json'), 'utf8'));
    assert.ok(!('cost_usd' in out));
  }
});

test('a missing tool fails over, and a no-output server past its ms does not hang', async () => {
  const { run, dir } = setup('hang');
  const entries = [
    { name: 'quiet', command: stub('other-tool'), tool: 'answer' },
    { name: 'hanger', command: stub('hang'), tool: 'answer', ms: 400 },
    { name: 'good', command: stub(), tool: 'answer' },
  ];
  await mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers: entries }, models: {} });
  const rows = costs(run);
  assert.deepEqual(rows.map((r) => r.ok), [false, false, true]);
  assert.match(rows[0].why, /offers x, not "answer"/);
  assert.match(rows[1].why, /no output for 400 ms/);
  assert.ok(costs(run)[1].ms < 3000, 'the watchdog fired, it did not wait');
});

test('a server named in the shared map, with the step tool overriding it', async () => {
  const { run, dir } = setup('ok');
  // The map names its tool "x", but this server speaks "answer": the map's
  // tool is only the default when the step does not name one.
  const models = { servers: { frommap: { command: stub(), tool: 'x' } } };
  await mcpModel({
    step: 'writer',
    dir,
    brief: 'b',
    m: { use: 'mcp', server: 'frommap', tool: 'answer' },
    models,
  });
  assert.ok(readFileSync(path.join(dir, 'rewrites.json'), 'utf8').length > 0);
  assert.equal(costs(run)[0].server, 'frommap');
  // Without the override the step asks for x, and this server's tool set answers.
  const dir2 = path.join(run, 'b', 'writer-2');
  mkdirSync(dir2, { recursive: true });
  writeFileSync(path.join(dir2, 'passages.json'), JSON.stringify({ guide: '/g', samples: [], rules: {}, passages: [{ id: 'x#1', text: 'One line.' }] }));
  await assert.rejects(
    mcpModel({ step: 'writer', dir: dir2, brief: 'b', m: { use: 'mcp', server: 'frommap' }, models }),
    /offers answer, not "x"/,
  );
});

test('serversFor: the shapes, and the errors name the step', async () => {
  assert.deepEqual(serversFor('voice', { use: 'mcp', server: 'a' }, { servers: { a: { command: ['n'] } } }).map((e) => e.name), ['a']);
  assert.throws(() => serversFor('voice', { use: 'mcp' }, {}), /the "voice" model with use "mcp" needs servers/);
  assert.throws(() => serversFor('writer', { use: 'mcp', server: 'nope' }, { servers: {} }), /names server "nope"/);
  await assert.rejects(mcpModel({ step: 'other', dir: '/tmp', brief: '', m: { use: 'mcp', servers: [{ command: ['n'] }] }, models: {} }), /must be one of/);
});

test('the config check accepts and rejects the mcp shapes', () => {
  const withVoice = (models) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'timbre-vcfg-'));
    writeFileSync(path.join(dir, 'guide.md'), 'one line');
    if (models) writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ models }));
    return dir;
  };
  const okDir = withVoice({ default: { use: 'mcp', servers: [{ command: ['node'], name: 's' }] } });
  assert.equal(readVoice(okDir).models.default.servers.length, 1);
  assert.throws(() => readVoice(withVoice({ default: { use: 'mcp', servers: [{ command: ['node'] }], server: 's' } })), /names both server and servers/);
  assert.throws(() => readVoice(withVoice({ default: { use: 'mcp', server: 's' } })), /the config's servers map has none/);
  assert.throws(() => readVoice(withVoice({ default: { use: 'mcp', servers: [{ command: ['n'], sneaky: 1 }] } })), /field timbre does not know/);
  assert.throws(() => readVoice(withVoice({ default: { use: 'mcp', servers: [] } })), /servers is a non-empty array/);
  assert.throws(() => readVoice(withVoice({ default: { use: 'mcp', ms: 0 } })), /ms is a whole number/);
  assert.throws(() => readVoice(withVoice({ default: { use: 'mcp' } })), /needs servers or server/);
  assert.throws(() => readVoice(withVoice({ servers: { broken: {} }, default: { use: 'claude-code' } })), /models\.servers\["broken"\] needs a command array/);
  assert.throws(() => readVoice(withVoice({ modelz: {} })), /uses "undefined"/);
});

test('the guide and samples travel in the call as contents', async () => {
  const { run, dir, servers } = setup('echo-voice');
  const g = path.join(run, 'guide.md');
  writeFileSync(g, 'THE GUIDE LINE\n');
  const s1 = path.join(run, 'sample-a.md');
  writeFileSync(s1, 'A SAMPLE LINE\n');
  writeFileSync(
    path.join(dir, 'passages.json'),
    JSON.stringify({ guide: g, samples: [s1], rules: {}, passages: [{ id: 'x#1', text: 'One line.' }] }),
  );
  await mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers }, models: {} });
  const v = JSON.parse(readFileSync(path.join(run, 'voice-args.json'), 'utf8'));
  assert.equal(v.guide.path, g);
  assert.equal(v.guide.text, 'THE GUIDE LINE\n');
  assert.deepEqual(v.samples.map((s) => s.path), [s1]);
  assert.equal(v.samples[0].text, 'A SAMPLE LINE\n');
});

test('a missing sample file rides as unreadable, not a thrown call', async () => {
  const { run, dir, servers } = setup('echo-voice');
  const g = path.join(run, 'guide.md');
  writeFileSync(g, 'THE GUIDE LINE\n');
  writeFileSync(
    path.join(dir, 'passages.json'),
    JSON.stringify({ guide: g, samples: [path.join(run, 'gone.md')], rules: {}, passages: [{ id: 'x#1', text: 'One line.' }] }),
  );
  await mcpModel({ step: 'writer', dir, brief: 'b', m: { use: 'mcp', servers }, models: {} });
  const v = JSON.parse(readFileSync(path.join(run, 'voice-args.json'), 'utf8'));
  assert.ok(v.samples[0].unreadable);
});

test('the whole network over MCP: three passages through the stub server', { skip: SKIP, timeout: 120000 }, async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'timbre-mcp-e2e-'));
  copyFileSync(path.join(HERE, 'fixtures', 'post.md'), path.join(tmp, 'post.md'));
  writeFileSync(path.join(tmp, 'guide.md'), 'A guide for an invented writer.\n');
  writeFileSync(
    path.join(tmp, 'config.json'),
    JSON.stringify({ models: { servers: { stub: { command: stub() } }, default: { use: 'mcp', server: 'stub' } } }),
  );
  const voice = readVoice(tmp);
  const asked = [];
  const person = (item) => {
    asked.push(item.payload);
    return { kind: 'approve' }; // the person approves everything, so the run ends
  };
  process.env.TIMBRE_BATCH_MS = '300';
  const res = await runTimbre({
    file: path.join(tmp, 'post.md'),
    voice,
    adapter: await adapterFor(path.join(tmp, 'post.md')),
    engine,
    person,
    run: path.join(tmp, 'run'),
    date: '2026-11-07',
  });
  assert.deepEqual(res.errors, []);
  assert.equal(res.passages, 3);
  const log = readFileSync(path.join(tmp, 'run', 'stub.log'), 'utf8').trim().split('\n');
  assert.ok(log.length >= 3, log.join('\n'));
  const rows = readFileSync(path.join(tmp, 'run', 'costs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, log.length, 'one attempt row per call when every server answers first');
  assert.ok(rows.every((r) => r.ok));
  assert.ok(existsSync(res.proposal.file));
  rmSync(tmp, { recursive: true, force: true });
});
