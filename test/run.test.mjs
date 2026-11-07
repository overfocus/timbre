// The whole network on a real file, with a stub model and a scripted person: no model, no network, no page.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { adapterFor } from '../src/adapters/index.mjs';
import { applyProposal } from '../src/apply.mjs';
import { findEngine } from '../src/engine.mjs';
import { commandFor } from '../net/neurons/lib.mjs';
import { runTimbre } from '../src/run.mjs';
import { readVoice } from '../src/voice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let engine;
try {
  engine = findEngine();
} catch {
  engine = null;
}
const SKIP = !engine && 'neuron-engine binary not found (build it: cargo build --release in ../agent-neuron/rust-engine, or set TIMBRE_ENGINE to a folder with the built engine)';

function setup() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'timbre-test-'));
  cpSync(path.join(HERE, 'fixtures', 'voice'), path.join(tmp, 'voice'), { recursive: true });
  writeFileSync(path.join(tmp, 'voice', 'config.json'), JSON.stringify({ models: { default: { use: 'command', command: [process.execPath, path.join(HERE, 'stub-model.mjs')] } } }));
  cpSync(path.join(HERE, 'fixtures', 'post.md'), path.join(tmp, 'post.md'));
  return tmp;
}

test('claude-code: the prompt as the system prompt, file tools only, the brief not on the command line', () => {
  const { cmd, args } = commandFor('writer', { use: 'claude-code', model: 'opus' }, '/run/b/w', '/p/writer.md', ['/run/b/w', '/voice']);
  assert.equal(cmd, 'claude');
  assert.deepEqual(args.slice(0, 5), ['-p', '--system-prompt-file', '/p/writer.md', '--tools', 'Read,Write,Glob,Grep']);
  for (const a of ['--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(a));
  assert.equal(args[args.indexOf('--model') + 1], 'opus');
  assert.deepEqual(args.slice(-4), ['--add-dir', '/run/b/w', '--add-dir', '/voice']);
});

test('run then apply, end to end', { skip: SKIP, timeout: 120000 }, async () => {
  const tmp = setup();
  process.env.TIMBRE_BATCH_MS = '300';
  const file = path.join(tmp, 'post.md');
  const voice = readVoice(path.join(tmp, 'voice'));
  const asked = [];
  const person = (item) => {
    asked.push(item.payload);
    const { id } = item.payload;
    return id === 'a-post#0' ? { kind: 'approve' } : id === 'middle#0' ? { kind: 'edit', text: 'My own words for the second.' } : { kind: 'no' };
  };
  const res = await runTimbre({ file, voice, adapter: await adapterFor(file), engine, person, run: path.join(tmp, 'run'), date: '2026-11-06' });
  assert.deepEqual(res.errors, []);
  assert.equal(res.passages, 3);

  // what the person was shown: a title, the draft, the proposal, the checks as notes
  const byId = Object.fromEntries(asked.map((p) => [p.id, p]));
  assert.deepEqual(Object.keys(byId).sort(), ['a-post#0', 'middle#0', 'middle#1']);
  assert.equal(byId['a-post#0'].status, 'ready');
  assert.equal(byId['a-post#0'].round, 1);
  assert.equal(byId['middle#0'].round, 2); // failed the voice reviewer, retried
  assert.equal(byId['middle#1'].round, 2); // failed the invariants (a number added), retried without a review
  assert.match(byId['middle#1'].proposal, /^Said again, ADDNUM/);
  assert.ok(byId['a-post#0'].notes.some((n) => n.startsWith('Invariants: pass')));

  // batching: one model call per step per round, never one per passage
  const log = readFileSync(path.join(tmp, 'run', 'stub.log'), 'utf8').trim().split('\n');
  const calls = (step) => log.filter((l) => l.startsWith(`${step} `)).map((l) => l.split(' ')[1].split(',').sort().join(','));
  assert.equal(calls('writer')[0], 'a-post#0,middle#0,middle#1');
  assert.ok(calls('writer').length <= 3, log.join('\n'));
  assert.equal(calls('voice')[0], 'a-post#0,middle#0');
  assert.equal(calls('fact')[0], 'a-post#0,middle#0'); // middle#1 failed the invariants: no model saw it
  assert.equal(res.costs.calls, log.length);

  // the proposal, answered from the page
  const prop = readFileSync(res.proposal.file, 'utf8');
  assert.equal(res.proposal.file, path.join(tmp, 'post.timbre.md'));
  assert.match(prop, /## a-post#0[\s\S]*?Answer: ok\n/);
  assert.match(prop, /## middle#0[\s\S]*?Answer: My own words for the second\.\n/);
  assert.match(prop, /## middle#1[\s\S]*?Answer: no\n/);
  assert.match(prop, /## middle#0[\s\S]*?\*\*Rewrite 1\*\*[\s\S]*?\*\*Rewrite 2\*\* \(recommended\)/);
  assert.equal(readFileSync(file, 'utf8'), readFileSync(path.join(HERE, 'fixtures', 'post.md'), 'utf8'), 'run never edits the file');

  // a failing check puts the file back and logs nothing
  const failed = await applyProposal(res.proposal.file, { check: 'exit 1' });
  assert.equal(failed.restored, true);
  assert.equal(readFileSync(file, 'utf8'), readFileSync(path.join(HERE, 'fixtures', 'post.md'), 'utf8'));
  assert.ok(!existsSync(voice.feedback));

  const done = await applyProposal(res.proposal.file, { check: 'exit 0' });
  assert.deepEqual([done.applied, done.edited, done.rejected], [['a-post#0'], ['middle#0'], ['middle#1']]);
  const after = readFileSync(file, 'utf8');
  assert.match(after, /\nPut plainly, The first draft paragraph has 3 apples and a \[link\]\(https:\/\/example\.com\/a\)\.\n/);
  assert.match(after, /\n- My own words for the second\.\n- ADDNUM the third passage is another item\.\n/);
  assert.match(after, /```\ncode is never a passage\n```/);
  assert.ok(existsSync(done.backup));
  const fb = readFileSync(voice.feedback, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(fb.map((x) => [x.id, x.outcome]), [['a-post#0', 'approved'], ['middle#0', 'edited'], ['middle#1', 'rejected']]);

  // a second apply finds the file changed under the applied passages and logs nothing twice
  const again = await applyProposal(res.proposal.file);
  assert.deepEqual(again.applied, []);
  assert.equal(readFileSync(voice.feedback, 'utf8').trim().split('\n').length, 3);
});
