// The lenov bridge: a vault's edit proposal through the network and back into its `proposed` lines, with an invented
// vault and the stub model for the writer and both reviews. A proposal that would drop a scene quote fails the
// invariants before the page; the answers are written into the hunk's proposed lines and the optional check command
// (here the config's, and a failing flag) restores the file. The engine is the built neuron-engine, as run.test's.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { adapterFor } from '../src/adapters/index.mjs';
import * as lenov from '../src/adapters/lenov.mjs';
import { applyProposal } from '../src/apply.mjs';
import { findEngine } from '../src/engine.mjs';
import { parseProposal } from '../src/proposal.mjs';
import { compileRules, invariants, keepList } from '../src/rules.mjs';
import { runTimbre } from '../src/run.mjs';
import { readVoice } from '../src/voice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VAULT = path.join(HERE, 'fixtures', 'lenov-vault');
const EDIT = path.join(VAULT, 'Proposals', 'edits', 'e0001-the-second-boat.md');
const EDITMETA = lenov.editOf(readFileSync(EDIT, 'utf8')).meta;
const CURRENT1 = EDITMETA.hunks[0].current;
const CURRENT2 = EDITMETA.hunks[1].current;
let engine;
try {
  engine = findEngine();
} catch {
  engine = null;
}
const SKIP = !engine && 'neuron-engine binary not found (build it: cargo build --release in ../agent-neuron/rust-engine, or set TIMBRE_ENGINE to a folder with the built engine)';

function setup() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'timbre-lenov-'));
  cpSync(VAULT, path.join(tmp, 'vault'), { recursive: true });
  cpSync(path.join(HERE, 'fixtures', 'voice'), path.join(tmp, 'voice'), { recursive: true });
  // the config's own check command is the bridge's `lenov check <vault>` stand-in; a --check flag overrides it
  writeFileSync(
    path.join(tmp, 'voice', 'config.json'),
    JSON.stringify({ check: 'exit 0', models: { default: { use: 'command', command: [process.execPath, path.join(HERE, 'stub-model.mjs')] } } }),
  );
  return tmp;
}

test('the lenov adapter: text hunks as passages, the scene quote a keep token', async () => {
  const adapter = await adapterFor(EDIT, 'lenov');
  assert.equal(adapter.name, 'lenov');
  const ps = adapter.passages(readFileSync(EDIT, 'utf8'), EDIT);
  assert.deepEqual(
    ps.map((p) => p.id),
    ['e0001#1', 'e0001#2'],
  );
  assert.deepEqual(ps.map((p) => p.kind), ['edit hunk', 'edit hunk']);
  assert.deepEqual(ps.map((p) => p.level), ['line', 'line']);
  assert.equal(ps[0].text, CURRENT1);
  assert.equal(ps[0].scene, 's0001');
  assert.equal(ps[0].why, 'Two sentences give her counting its own beat.');
  assert.equal(ps[0].proposed, 'She signed where he pointed, keeping her voice even. She had counted the second boat.');
  assert.equal(ps[0].before, 'Mara reached the lock before the mist lifted and found Dole already writing in the ledger he never let her hold.');
  assert.equal(ps[0].after, 'Above the lock the mist burned off, and the morning went on like any other morning.');
  // the one quote the hunk's current holds, kept by every rewrite
  assert.deepEqual(ps[0].keep, [{ name: 'evidence quote', pattern: 'she had counted the second boat' }]);
  assert.equal(ps[1].text, CURRENT2, 'the hunk of the second scene');
  assert.equal(ps[1].scene, 's0002');
  assert.equal(ps[1].before, 'Dole turned the water before the bell was answered, and the second boat slid in low against the wall.');
  assert.equal(ps[1].after, '', "the hunk sits in the scene's last paragraph, so nothing follows");
  assert.deepEqual(ps[1].keep, []);
});

test('a developmental hunk is no passage, and put leaves it alone', () => {
  const src = '---\nid: e0002\nstatus: proposed\nlevel: developmental\nwhy: What should change there and what follows from it.\nhunks:\n- scene: s0001\n  why: Show the ledger before the water.\n---\n';
  const ps = lenov.passages(src, EDIT);
  assert.deepEqual(ps, []);
  const r = lenov.put(src, { 'e0002#1': 'A rewrite no one asked for.' }, {});
  assert.deepEqual(r.done, []);
  assert.match(r.skipped[0], /^e0002#1: not a passage of the file any more$/);
  assert.equal(r.src, src);
});

test('put writes the finals into the proposed lines, and guards each hunk', async () => {
  const adapter = await adapterFor(EDIT, 'lenov');
  const src = readFileSync(EDIT, 'utf8');
  const drafts = Object.fromEntries(adapter.passages(src, EDIT).map((p) => [p.id, p.text]));
  const r = adapter.put(src, { 'e0001#1': 'A plainer rewrite of her counting.', 'e0001#2': 'Mara wrote the hour in the ledger and left his page alone, quietly.' }, drafts);
  assert.deepEqual(r.done.sort(), ['e0001#1', 'e0001#2']);
  const values = (k) =>
    r.src
      .split('\n')
      .filter((l) => l.startsWith(`  ${k}: `))
      .map((l) => l.slice(`  ${k}: `.length));
  assert.deepEqual(values('proposed'), ['A plainer rewrite of her counting.', 'Mara wrote the hour in the ledger and left his page alone, quietly.'], 'the two proposed lines, in order');
  assert.deepEqual(values('current'), [CURRENT1, CURRENT2], 'the current lines untouched');
  // a value a plain scalar cannot carry comes back exactly what was meant
  const tricky = 'He said: "turn it" — a #2 answer, twice: yes.';
  const q = adapter.put(src, { 'e0001#1': tricky }, drafts);
  assert.equal(lenov.editOf(q.src).meta.hunks[0].proposed, tricky, 'the written value parses back');
  const again = adapter.put(q.src, { 'e0001#1': tricky }, drafts);
  assert.deepEqual(again.done, ['e0001#1']);
  // a hunk whose current moved since the run is skipped, not written
  const drift = adapter.put(src, { 'e0001#1': 'x' }, { 'e0001#1': 'A draft the file no longer holds.' });
  assert.deepEqual(drift.done, []);
  assert.match(drift.skipped[0], /^e0001#1: the hunk's current changed since the proposal$/);
  // a hunk with current but no proposed is lenov's to refuse, and the adapter refuses with it
  const bare = '---\nid: e0003\nstatus: proposed\nlevel: line\nhunks:\n- scene: s0001\n  current: She signed where he pointed.\n---\n';
  assert.throws(() => lenov.passages(bare, EDIT), /hunk 1: give both current and proposed, or neither/);
});

test('the scene quote a rewrite would drop fails the invariants', () => {
  const draft = CURRENT1;
  const base = compileRules();
  const rules = { ...base, keep: [...base.keep, ...keepList([{ name: 'evidence quote', pattern: 'she had counted the second boat' }])] };
  assert.deepEqual(
    invariants(draft, 'She signed where he pointed and kept her voice even, though she had counted the second boat herself.', 'edit hunk', rules),
    [],
    'the quote kept, with something on either side of it',
  );
  const drop = invariants(draft, 'She signed where he pointed and kept her voice even, though she saw a second boat.', 'edit hunk', rules);
  assert.deepEqual(drop, ['evidence quote: dropped she had counted the second boat']);
});

test('run then apply over a vault edit, end to end', { skip: SKIP, timeout: 120000 }, async () => {
  const tmp = setup();
  process.env.TIMBRE_BATCH_MS = '300';
  const vault = path.join(tmp, 'vault');
  const file = path.join(vault, 'Proposals', 'edits', 'e0001-the-second-boat.md');
  const voice = readVoice(path.join(tmp, 'voice'));
  const adapter = await adapterFor(file, 'lenov');
  const asked = [];
  const person = (item) => {
    asked.push(item.payload);
    return item.payload.id === 'e0001#1' ? { kind: 'approve' } : { kind: 'edit', text: 'Mara wrote the hour in the ledger and left his page alone.' };
  };
  // the timbre proposal goes outside the vault: a vault's Proposals/ loads every .md
  const res = await runTimbre({ file, voice, adapter, engine, person, run: path.join(tmp, 'run'), out: path.join(tmp, 'e0001.timbre.md'), date: '2026-11-06' });
  assert.deepEqual(res.errors, []);
  assert.equal(res.passages, 2);
  assert.equal(res.proposal.file, path.join(tmp, 'e0001.timbre.md'), 'the proposal lands outside the vault');

  // what the page asked: the hunk id, the draft against the proposal, the script's checks as notes
  const byId = Object.fromEntries(asked.map((p) => [p.id, p]));
  assert.deepEqual(Object.keys(byId).sort(), ['e0001#1', 'e0001#2']);
  assert.equal(byId['e0001#1'].status, 'ready');
  assert.equal(byId['e0001#1'].draft, CURRENT1);
  assert.ok(byId['e0001#1'].notes.some((n) => n.startsWith('Invariants: pass')));
  assert.equal(byId['e0001#2'].proposal, `Put plainly, ${CURRENT2}`, 'the rewrite the person edits from');

  // the proposal page shows current against proposed, as the hunk does
  const page = readFileSync(res.proposal.file, 'utf8');
  const prop = parseProposal(page);
  assert.equal(prop.target, file);
  assert.equal(prop.adapter, 'lenov');
  assert.ok(prop.entries.map((e) => e.id).sort().join(), 'e0001#1,e0001#2');
  assert.match(page, /## e0001#1[\s\S]*?\*\*Draft\*\*\n~~~text\nShe signed where he pointed[^\n]*second boat\.\n~~~[\s\S]*?Answer: ok\n/);
  assert.match(page, /## e0001#2[\s\S]*?Answer: Mara wrote the hour in the ledger and left his page alone\.\n/);

  // a failing check puts the file back exactly and logs nothing
  const original = readFileSync(file, 'utf8');
  const failed = await applyProposal(res.proposal.file, { check: 'exit 1' });
  assert.equal(failed.restored, true);
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.ok(!existsSync(voice.feedback));

  // the apply the config's check commands: backup, both proposed lines, feedback, nothing logged twice
  const done = await applyProposal(res.proposal.file);
  assert.deepEqual([done.applied, done.edited], [['e0001#1'], ['e0001#2']]);
  assert.ok(done.check.ok && done.check.cmd === 'exit 0', 'the config check ran');
  assert.ok(existsSync(done.backup));
  const after = readFileSync(file, 'utf8');
  assert.match(after, /\n  proposed: Put plainly, She signed where he pointed and kept her voice even, though she had counted the second boat\.\n/);
  assert.match(after, /\n  proposed: Mara wrote the hour in the ledger and left his page alone\.\n/);
  assert.match(after, /\n  current: She signed where he pointed and kept her voice even, though she had counted the second boat\.\n/);
  const fb = readFileSync(voice.feedback, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(
    fb.map((x) => [x.id, x.outcome]),
    [
      ['e0001#1', 'approved'],
      ['e0001#2', 'edited'],
    ],
  );
  assert.deepEqual(fb.map((x) => x.draft), [CURRENT1, CURRENT2]);

  // a second apply writes the same values again (proposed moves, current does not) and logs nothing twice
  const again = await applyProposal(res.proposal.file);
  assert.deepEqual([again.applied, again.edited], [['e0001#1'], ['e0001#2']]);
  assert.equal(readFileSync(file, 'utf8'), after);
  assert.equal(readFileSync(voice.feedback, 'utf8').trim().split('\n').length, 2);

  // a hunk whose current moved since the run is skipped, and the file stays as the last apply left it
  const drifted = after
    .replace('  current: She signed where he pointed and kept her voice even, though', '  current: She signed where he pointed and kept her voice even, for')
    .replace("  current: Mara wrote the hour in the ledger and left Dole's page alone.", "  current: Mara wrote the hour in the ledger and, that morning, left Dole's page alone.");
  writeFileSync(file, drifted);
  const skip = await applyProposal(res.proposal.file);
  assert.deepEqual([skip.applied, skip.edited], [[], []]);
  assert.deepEqual(skip.skipped.map((s) => s.split(':')[0]).sort(), ['e0001#1', 'e0001#2']);
  assert.equal(readFileSync(file, 'utf8'), drifted);
  assert.equal(readFileSync(voice.feedback, 'utf8').trim().split('\n').length, 2);
  writeFileSync(file, after);

  // the vault moved: a re-run there resolves the same hunk keys, so the stale work is replaced
  const moved = path.join(tmp, 'vault-moved');
  cpSync(vault, moved, { recursive: true });
  const file2 = path.join(moved, 'Proposals', 'edits', 'e0001-the-second-boat.md');
  const seen = [];
  const res2 = await runTimbre({
    file: file2,
    voice,
    adapter: await adapterFor(file2, 'lenov'),
    engine,
    person: (item) => {
      seen.push(item.payload.id);
      return { kind: 'no' };
    },
    run: path.join(tmp, 'run2'),
    out: path.join(tmp, 'e0001-moved.timbre.md'),
    date: '2026-11-07',
  });
  assert.deepEqual(res2.errors, []);
  assert.deepEqual(seen.sort(), ['e0001#1', 'e0001#2'], 'the same hunk keys after the vault moved');
  assert.equal(readFileSync(file2, 'utf8'), after, 'a run never edits the file');
});
