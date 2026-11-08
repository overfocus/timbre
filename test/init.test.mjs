// `timbre init` with a stub channel: the folder, the copied samples, the draft note, the rules; the refusals; and
// one end to end — init, a stub config, run, proposal (no model, no network, no page).
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { adapterFor } from '../src/adapters/index.mjs';
import { findEngine } from '../src/engine.mjs';
import { initVoice, throughModels } from '../src/init.mjs';
import { runTimbre } from '../src/run.mjs';
import { readVoice } from '../src/voice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUB = path.join(HERE, 'stub-model.mjs');
const MCPSTUB = path.join(HERE, 'mcpstub.mjs');
const cmd = (mode) => ({ use: 'command', command: [process.execPath, STUB, ...(mode ? [mode] : [])] });
const mcp = (mode) => ({ use: 'mcp', servers: [{ name: 'stub', command: [process.execPath, MCPSTUB, ...(mode ? [mode] : [])] }] });

let engine;
try {
  engine = findEngine();
} catch {
  engine = null;
}
const SKIP = !engine && 'neuron-engine binary not found (build it: cargo build --release in ../agent-neuron/rust-engine, or set TIMBRE_ENGINE to a folder with the built engine)';

const tmpdir = () => mkdtempSync(path.join(os.tmpdir(), 'timbre-init-'));
const sample = (t, name, text) => {
  writeFileSync(path.join(t, name), text);
  return path.join(t, name);
};
const S1 = 'The writer closes on a short line.\n';
const S2 = 'A longer invented sample with a plain manner.\n\nSecond paragraph, also plain.\n';

test('init with a stub channel: the folder, the copied samples, the draft note, the rules', async () => {
  const t = tmpdir();
  const voice = path.join(t, 'voice');
  const r = await initVoice({ samples: [sample(t, 'note.md', S1), sample(t, 'longer-piece.md', S2)], voice, through: { default: cmd() }, date: '2026-11-07' });
  assert.equal(r.voice, voice);
  // the copies, named alike, contents intact
  assert.deepEqual(readdirSync(path.join(voice, 'samples')).sort(), ['longer-piece.md', 'note.md']);
  assert.equal(readFileSync(path.join(voice, 'samples', 'note.md'), 'utf8'), S1);
  assert.equal(readFileSync(path.join(voice, 'samples', 'longer-piece.md'), 'utf8'), S2);
  // the guide's FIRST line is the plain draft note
  const guide = readFileSync(r.guide, 'utf8');
  assert.match(
    guide.split('\n')[0],
    /^Draft \(2026-11-07\): written once by a model from the samples, and wrong wherever it reads wrong\. Correct it before the first run — its checklist is what the reviewers score every rewrite against\.$/,
  );
  // the stub worded its guide from the samples it was given: names and text lengths travelled (the texts, as contents)
  assert.ok(guide.includes(`note.md (${S1.length})`), guide);
  assert.ok(guide.includes(`longer-piece.md (${S2.length})`), guide);
  assert.match(guide, /## Checklist/);
  // the rules, validated by the shape the run reads, written as the run reads them; the other files empty
  assert.equal(readFileSync(r.rules, 'utf8'), '{}\n');
  assert.equal(statSync(path.join(voice, 'feedback.jsonl')).size, 0);
  assert.deepEqual(readdirSync(path.join(voice, 'backups')), []);
  // and no config.json: the channel a run uses is the user's to set
  assert.ok(!existsSync(path.join(voice, 'config.json')));
  // readVoice accepts what init made
  const v = readVoice(voice);
  assert.equal(v.guide, r.guide);
  assert.equal(v.samples.length, 2);
  // the same file twice is one sample
  const again = path.join(t, 'again');
  await initVoice({ samples: [sample(t, 'only.md', 'One invented sample.\n'), path.join(t, 'only.md')], voice: again, through: { default: cmd() } });
  assert.deepEqual(readdirSync(path.join(again, 'samples')), ['only.md']);
});

test('an existing voice folder is refused, before anything else', async () => {
  const t = tmpdir();
  const voice = path.join(t, 'voice');
  mkdirSync(voice);
  const mine = 'The user’s own guide, corrected.\n';
  writeFileSync(path.join(voice, 'guide.md'), mine);
  await assert.rejects(
    () => initVoice({ samples: [sample(t, 'a.md', 'x\n')], voice, through: { default: cmd() } }),
    /already has a guide\.md — init will not draft over it/,
  );
  assert.equal(readFileSync(path.join(voice, 'guide.md'), 'utf8'), mine);
});

test('refusals before anything is written: the voice a file, an unreadable sample', async () => {
  const t = tmpdir();
  const notAFolder = sample(t, 'voice.md', 'a file, not a folder\n');
  await assert.rejects(() => initVoice({ samples: [notAFolder], voice: notAFolder, through: { default: cmd() } }), /exists and is a file/);
  await assert.rejects(
    () => initVoice({ samples: [path.join(t, 'missing.md')], voice: path.join(t, 'voice'), through: { default: cmd() } }),
    /cannot read sample .*missing\.md/,
  );
  assert.ok(!existsSync(path.join(t, 'voice')), 'a failed init leaves no folder behind');
  // a channel the config checks would refuse, refused the same way
  await assert.rejects(
    () => initVoice({ samples: [sample(t, 'a.md', 'x\n')], voice: path.join(t, 'voice2'), through: { default: { use: 'nope' } } }),
    /uses "nope"; timbre knows claude-code, command and mcp/,
  );
});

test('--through: a models object inline or from a file, and the reply checked', async () => {
  const t = tmpdir();
  // a models FILE (the "init" step's own entry, not the default), as the CLI hands it over: throughModels, then initVoice
  const throughFile = path.join(t, 'through.mjs.json');
  writeFileSync(throughFile, JSON.stringify({ init: cmd('badrules') }));
  const bad = throughModels(throughFile);
  assert.equal(bad.init.command[1], STUB);
  const t1 = path.join(t, 'v1');
  await assert.rejects(() => initVoice({ samples: [sample(t, 'a.md', 'x\n')], voice: t1, through: bad }), /no preset "nope"/);
  assert.ok(!existsSync(t1), 'a reply that fails the rules shape leaves the folder unwritten');
  // the parser: inline JSON, a file path, and the wrong shapes
  assert.deepEqual(throughModels('{"default": {"use": "command", "command": ["x"]}}'), { default: { use: 'command', command: ['x'] } });
  assert.throws(() => throughModels('{no json here'), /JSON/);
  assert.throws(() => throughModels('[]'), /--through is a models object/);
  // the file form, working: the "init" entry's channel is the one the call went through
  writeFileSync(throughFile, JSON.stringify({ init: cmd() }));
  const t2 = path.join(t, 'v2');
  const r = await initVoice({ samples: [sample(t, 'a.md', 'x\n')], voice: t2, through: throughModels(throughFile) });
  assert.equal(r.use, 'command');
  assert.ok(existsSync(r.guide));
  // a reply with no guide is a refusal, not a folder
  const t3 = path.join(t, 'v3');
  await assert.rejects(() => initVoice({ samples: [sample(t, 'a.md', 'x\n')], voice: t3, through: { default: cmd('badshape') } }), /drafts no guide/);
  assert.ok(!existsSync(t3));
});

test('init through mcp: the samples travel as contents, and nothing else does', async () => {
  const t = tmpdir();
  const log = path.join(t, 'args.json');
  process.env.TIMBRE_LOG = log;
  try {
    const r = await initVoice({ samples: [sample(t, 'note.md', S1)], voice: path.join(t, 'voice'), through: { default: mcp('echo-call') }, date: '2026-11-07' });
    const a = JSON.parse(readFileSync(log, 'utf8'));
    assert.deepEqual(Object.keys(a.files), ['init.json'], 'only init.json travels');
    assert.equal(a.voice, undefined, 'no guide and no samples ride the call: there is no voice folder yet');
    assert.match(a.system_prompt, /^You draft a writer's voice guide/);
    assert.match(a.brief, /Draft the guide and the rules from the samples in init\.json\./);
    const guide = readFileSync(r.guide, 'utf8');
    assert.match(guide.split('\n')[0], /^Draft \(2026-11-07\):/);
    assert.ok(guide.includes(`note.md (${S1.length})`), guide);
  } finally {
    delete process.env.TIMBRE_LOG;
  }
});

test('end to end: init, a stub config, the run, a proposal — the folder boots a run', { skip: SKIP, timeout: 120000 }, async () => {
  const t = tmpdir();
  const voice = path.join(t, 'voice');
  await initVoice({ samples: [sample(t, 'note.md', S1), sample(t, 'other.md', S2)], voice, through: { default: cmd() }, date: '2026-11-07' });
  // the run's channel beside the drafted files
  writeFileSync(path.join(voice, 'config.json'), JSON.stringify({ models: { default: cmd() } }));
  cpSync(path.join(HERE, 'fixtures', 'post.md'), path.join(t, 'post.md'));
  process.env.TIMBRE_BATCH_MS = '300';
  const file = path.join(t, 'post.md');
  const v = readVoice(voice);
  const res = await runTimbre({ file, voice: v, adapter: await adapterFor(file), engine, person: () => ({ kind: 'approve' }), run: path.join(t, 'run'), date: '2026-11-07' });
  assert.deepEqual(res.errors, []);
  assert.equal(res.passages, 3);
  assert.ok(existsSync(res.proposal.file));
  // the guide the run scored against is still the draft init wrote, first line intact
  const guide = readFileSync(v.guide, 'utf8');
  assert.match(guide.split('\n')[0], /^Draft \(2026-11-07\):/);
});
