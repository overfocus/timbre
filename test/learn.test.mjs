// Learning after apply: one wording call per edited passage through the voice's `learn` model entry, a candidate in
// the guide's Learned section, a second sighting promoted — and the privacy of the wording call.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { adapterFor } from '../src/adapters/index.mjs';
import { applyProposal } from '../src/apply.mjs';
import { addCandidate, settleLearned } from '../src/learn.mjs';
import { readVoice } from '../src/voice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUB = path.join(HERE, 'stub-model.mjs');
const MCPSTUB = path.join(HERE, 'mcpstub.mjs');

const learnConfig = (mode) => ({ use: 'command', command: [process.execPath, STUB, ...(mode ? [mode] : [])] });

/** A voice folder copied from the fixture, with the `learn` entry in its config (or none), and an invented post. */
function setup(learn) {
  const t = mkdtempSync(path.join(os.tmpdir(), 'timbre-learn-'));
  cpSync(path.join(HERE, 'fixtures', 'voice'), path.join(t, 'voice'), { recursive: true });
  const models = { default: learnConfig() };
  if (learn) models.learn = learn;
  writeFileSync(path.join(t, 'voice', 'config.json'), JSON.stringify({ models }));
  writeFileSync(path.join(t, 'post.md'), 'The rewrite stood here, plainly.\n\nA second paragraph, still plain.\n');
  return t;
}

const voiceOf = (t) => path.join(t, 'voice');
const guideOf = (t) => readFileSync(path.join(t, 'voice', 'guide.md'), 'utf8');
const feedbackOf = (t) =>
  readFileSync(path.join(t, 'voice', 'feedback.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** A proposal file beside the invented post: one passage, one Answer line (`answer`). */
async function proposal(t, date, id, answer) {
  const target = path.join(t, 'post.md');
  const ps = await adapterFor(target).then((a) => a).then((a) => a.passages(readFileSync(target, 'utf8')));
  const p = ps.find((x) => x.id === id);
  assert.ok(p, `post.md has no passage ${id}`);
  const file = path.join(t, `${id.replace(/[^A-Za-z0-9]+/g, '-')}.timbre.md`);
  writeFileSync(
    file,
    [
      `# timbre proposal: ${target}, ${date}`,
      '',
      `target: ${target}`,
      'adapter: markdown',
      `voice: ${voiceOf(t)}`,
      `date: ${date}`,
      'passages: 1, ready: 1, look: 0, flagged: 0',
      '',
      '---',
      '',
      `## ${id}`,
      '',
      'Status: ready',
      '',
      '**Draft**',
      '~~~text',
      p.text,
      '~~~',
      '',
      '**Rewrite**',
      '~~~text',
      `Said again, ${p.text}`,
      '~~~',
      '',
      'Invariants: pass',
      '',
      `Answer: ${answer}`,
      '',
    ].join('\n'),
  );
  return file;
}

test('the Learned section mechanics: candidates, promotion, a sighting after the promotion', () => {
  let g = addCandidate('# Voice guide\n', 'Ends on a short line.', '2026-11-07 post.md a#0');
  assert.match(g, /## Learned from edits/);
  assert.match(g, /a candidate is a hint, a rule is part of the checklist\./);
  assert.match(g, /- candidate \(2026-11-07 post\.md a#0\): Ends on a short line\./);
  g = addCandidate(g, 'ends, on A SHORT LINE', '2026-11-08 post.md b#1');
  const s = settleLearned(g);
  assert.deepEqual(s.promoted.map((p) => [p.mode, p.seen]), [['promoted', 2]]);
  assert.match(s.guide, /- rule \(2026-11-07 post\.md a#0, 2026-11-08 post\.md b#1\): Ends on a short line\./);
  assert.ok(!s.guide.includes('candidate ('), 'the two candidates are gone');
  assert.equal(s.guide.match(/## Learned from edits/g).length, 1);
  // a sighting after the promotion joins the rule's sources
  const j = settleLearned(addCandidate(s.guide, 'ends, on a short line!', '2026-11-09 post.md c#2'));
  assert.deepEqual(j.promoted.map((p) => [p.mode, p.seen]), [['joined', 3]]);
  assert.match(j.guide, /- rule \(2026-11-07 post\.md a#0, 2026-11-08 post\.md b#1, 2026-11-09 post\.md c#2\): Ends on a short line\./);
  assert.ok(!j.guide.includes('candidate ('));
  // one sighting stays a candidate
  const one = addCandidate('# Voice guide\n', 'A hint only.', '2026-11-01 post.md x#0');
  assert.deepEqual(settleLearned(one).promoted, []);
});

test('one edited passage: one candidate, worded from the passage that was edited', async () => {
  const t = setup(learnConfig('echo'));
  const file = await proposal(t, '2026-11-07', 'top#0', 'Keep the landing, short.');
  const r = await applyProposal(file, { learnDate: '2026-11-07' });
  assert.deepEqual(r.edited, ['top#0']);
  assert.equal(r.learned.error, undefined);
  assert.deepEqual(r.learned.learned, [{ id: 'top#0', wording: 'Keep the landing, short.' }]);
  assert.deepEqual(r.learned.promoted, []);
  const guide = guideOf(t);
  assert.ok(guide.includes('- candidate (2026-11-07 post.md top#0): Keep the landing, short.'), guide);
  assert.ok(!guide.includes('- rule ('), 'one sighting is not a rule yet');
  // the write and the rows keep working under it
  assert.match(readFileSync(path.join(t, 'post.md'), 'utf8'), /Keep the landing, short\./);
  assert.deepEqual(feedbackOf(t).map((x) => [x.id, x.outcome]), [['top#0', 'edited']]);
  // and the guide still reads as a voice folder's guide
  assert.match(readVoice(path.join(t, 'voice')).guide ? guide : '', /## Checklist/);
});

test('the same wording twice, across applies: promoted, the two candidates gone', async () => {
  const t = setup(learnConfig('echo'));
  const first = await proposal(t, '2026-11-07', 'top#0', 'Close on a short line.');
  const r1 = await applyProposal(first, { learnDate: '2026-11-07' });
  assert.deepEqual(r1.learned.promoted, []);
  // a different passage, and the wording that comes back is the same but for the marks and the case
  const second = await proposal(t, '2026-11-08', 'top#1', 'close, on a SHORT line!');
  const r2 = await applyProposal(second, { learnDate: '2026-11-08' });
  assert.deepEqual(r2.learned.promoted.map((p) => [p.mode, p.seen]), [['promoted', 2]]);
  const guide = guideOf(t);
  assert.ok(guide.includes('- rule (2026-11-07 post.md top#0, 2026-11-08 post.md top#1): Close on a short line.'), guide);
  assert.ok(!guide.includes('- candidate ('), 'the two candidates are gone');
  // the guide stays parseable and still the guide (traits, checklist kept above the section)
  const v = readVoice(voiceOf(t));
  const text = readFileSync(v.guide, 'utf8');
  assert.match(text, /## Traits/);
  assert.match(text, /## Checklist/);
  assert.match(text, /## Learned from edits/);
  assert.equal(text.split('## Learned from edits').length, 2);
});

test('a config without learn: apply is silent about it, the guide untouched', async () => {
  const t = setup(null);
  const before = guideOf(t);
  const file = await proposal(t, '2026-11-07', 'top#0', 'An edit nobody learns from.');
  const r = await applyProposal(file, { learnDate: '2026-11-07' });
  assert.deepEqual(r.edited, ['top#0']);
  assert.equal(r.learned, null);
  assert.equal(guideOf(t), before);
  assert.deepEqual(feedbackOf(t).map((x) => x.outcome), ['edited']);
});

test('a learn channel that fails: the apply stands, the guide untouched, the failure recorded', async () => {
  const t = setup({ use: 'command', command: [process.execPath, '-e', 'process.exit(1)'] });
  const before = guideOf(t);
  const file = await proposal(t, '2026-11-07', 'top#0', 'An edit the channel cannot word.');
  const r = await applyProposal(file, { learnDate: '2026-11-07' });
  assert.equal(r.learned.error, undefined);
  assert.deepEqual(r.learned.learned, []);
  assert.match(r.learned.failures[0], /learn model failed/);
  assert.equal(r.learned.changed, false);
  assert.equal(guideOf(t), before, 'no candidate is written without a wording');
  assert.match(readFileSync(path.join(t, 'post.md'), 'utf8'), /An edit the channel cannot word\./);
  assert.deepEqual(feedbackOf(t).map((x) => x.outcome), ['edited']);
});

test('a bad reply is recorded too: no word for the passage, no candidate', async () => {
  const t = setup(learnConfig('badshape'));
  const before = guideOf(t);
  const file = await proposal(t, '2026-11-07', 'top#0', 'An edit no id answers.');
  const r = await applyProposal(file, { learnDate: '2026-11-07' });
  assert.match(r.learned.failures[0], /words no rule for top#0/);
  assert.equal(guideOf(t), before);
});

test('every apply re-checks the section, wording calls or not', async () => {
  const t = setup(learnConfig()); // the fixed wording: "Close on a short line." — its presence would mean a call ran
  const guide = path.join(t, 'voice', 'guide.md');
  // a crashed apply left two candidates behind
  let g = guideOf(t);
  g = addCandidate(g, 'ends on a short line.', '2026-11-01 post.md a#0');
  g = addCandidate(g, 'Ends, on a short line!', '2026-11-02 post.md b#1');
  writeFileSync(guide, g);
  // an apply whose only answer is an approve, never an edit: the promotion still happens, no call made
  const file = await proposal(t, '2026-11-07', 'top#0', 'ok');
  const r = await applyProposal(file, { learnDate: '2026-11-07' });
  assert.deepEqual(r.edited, []);
  assert.deepEqual(r.learned.learned, []);
  assert.deepEqual(r.learned.promoted.map((p) => [p.mode, p.seen, p.wording]), [['promoted', 2, 'ends on a short line.']]);
  const after = readFileSync(guide, 'utf8');
  assert.ok(after.includes('- rule (2026-11-01 post.md a#0, 2026-11-02 post.md b#1): ends on a short line.'), after);
  assert.ok(!after.includes('candidate ('), 'both candidates are gone');
  assert.ok(!after.includes('Close on a short line.'), 'no wording call happened');
});

test('the wording call through mcp carries the passage only — no guide, no samples, no file', async () => {
  const t = setup({ use: 'mcp', servers: [{ name: 'stub', command: [process.execPath, MCPSTUB, 'echo-call'] }] });
  const log = path.join(t, 'args.json');
  process.env.TIMBRE_LOG = log;
  try {
    const file = await proposal(t, '2026-11-07', 'top#0', 'The writer kept this instead.');
    const r = await applyProposal(file, { learnDate: '2026-11-07' });
    assert.deepEqual(r.edited, ['top#0']);
    const a = JSON.parse(readFileSync(log, 'utf8'));
    assert.deepEqual(Object.keys(a.files), ['edit.json'], 'only the edit travels');
    assert.equal(a.voice, undefined, 'no guide and no samples ride the wording call');
    assert.deepEqual([a.files['edit.json'].id, a.files['edit.json'].rewrite, a.files['edit.json'].final], [
      'top#0',
      'Said again, The rewrite stood here, plainly.',
      'The writer kept this instead.',
    ]);
    assert.match(a.system_prompt, /^You word one rule/);
    // the wording came from the passage the call carried
    assert.match(guideOf(t), /- candidate \(2026-11-07 post\.md top#0\): From the passage: The writer kept this instead\./);
  } finally {
    delete process.env.TIMBRE_LOG;
  }
});
