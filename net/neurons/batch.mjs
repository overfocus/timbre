// The writer and the two reviewers, as level-1 neurons (agent-neuron SPEC 3.2): `batch.mjs writer`, `batch.mjs voice`,
// `batch.mjs fact`. Each passage is still its own call (its own trace, key, joins and page item), but the calls that
// arrive together are gathered for TIMBRE_BATCH_MS (3000) of quiet and given to one model call; then each call is
// answered on its own. So a file costs about one model call per step, and a passage still reaches the writer's page as
// soon as its own checks are done.
//
//   writer  input: a passage (round 1), or { passage, round: 2, rewrite, notes } from retry. Answer { passage, round, rewrite }.
//           Rounds are batched apart: a round-2 batch gets its round-1 rewrites and notes.json.
//   voice   input: { passage, round, rewrite, invariants }. Answer: the input plus { who, review }. A rewrite that failed
//   fact    the invariants is not sent to a model: it fails here with the script's reasons.
import path from 'node:path';
import { createInterface } from 'node:readline';
import { batchFolder, model, readJson, results, stage, writeJson } from './lib.mjs';

const kind = process.argv[2];
if (!['writer', 'voice', 'fact'].includes(kind)) {
  process.stderr.write('usage: batch.mjs writer|voice|fact\n');
  process.exit(2);
}
const WAIT = Math.max(0, Number(process.env.TIMBRE_BATCH_MS ?? 3000));
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const pending = new Map(); // re -> input, gathered for the next batch
const cancelled = new Set(); // re cancelled while its batch runs: answered quiet, as 3.2 asks
let timer;

/** Answer one call, unless it was cancelled meanwhile (its slot is freed by a quiet either way). */
function reply(re, payload, error) {
  if (cancelled.delete(re)) return send({ type: 'quiet', re });
  if (error) return send({ type: 'error', re, message: error });
  send({ type: 'answer', re, payload });
}

async function writer(calls) {
  for (const round of [1, 2]) {
    const group = calls.filter(([, x]) => (x.round ?? 1) === round);
    if (!group.length) continue;
    const items = group.map(([re, x]) => ({ re, passage: x.passage ?? x, x }));
    const dir = batchFolder('writer');
    const files =
      round === 1
        ? {}
        : {
            'rewrites.json': Object.fromEntries(items.map((i) => [i.passage.id, { text: i.x.rewrite, round: 1 }])),
            'notes.json': Object.fromEntries(items.map((i) => [i.passage.id, i.x.notes])),
          };
    stage(dir, items.map((i) => i.passage), files);
    try {
      await model('writer', dir, round === 1 ? 'Write the rewrites.' : 'Retry: notes.json exists.');
    } catch (e) {
      for (const i of items) reply(i.re, undefined, e.message);
      continue;
    }
    const out = readJson(path.join(dir, 'rewrites.json'));
    for (const i of items) {
      const text = out[i.passage.id]?.text;
      if (typeof text !== 'string' || !text.trim()) {
        reply(i.re, undefined, `writer: no rewrite for ${i.passage.id}`);
        continue;
      }
      writeJson(path.join(results(i.passage.id, round), 'rewrites.json'), { [i.passage.id]: { text, round } });
      reply(i.re, { passage: i.passage, round, rewrite: text });
    }
  }
}

async function reviewer(calls) {
  const verdict = (x, review) => {
    writeJson(path.join(results(x.passage.id, x.round), `reviews-${kind}.json`), { [x.passage.id]: review });
    return { ...x, who: kind, review };
  };
  const clean = [];
  for (const [re, x] of calls) {
    if (x.invariants.length) reply(re, verdict(x, { pass: false, notes: `not reviewed: the invariants failed (${x.invariants.join('; ')})`, borderline: '', advisory: '' }));
    else clean.push([re, x]);
  }
  if (!clean.length) return;
  const dir = batchFolder(kind);
  stage(dir, clean.map(([, x]) => x.passage), { 'rewrites.json': Object.fromEntries(clean.map(([, x]) => [x.passage.id, { text: x.rewrite, round: x.round }])) });
  try {
    await model(kind, dir, 'Review every id.');
  } catch (e) {
    for (const [re] of clean) reply(re, undefined, e.message);
    return;
  }
  const out = readJson(path.join(dir, `reviews-${kind}.json`));
  for (const [re, x] of clean) {
    const review = out[x.passage.id];
    if (typeof review?.pass !== 'boolean') reply(re, undefined, `${kind} reviewer: no verdict for ${x.passage.id}`);
    else reply(re, verdict(x, review));
  }
}

function flush() {
  timer = undefined;
  const calls = [...pending];
  pending.clear();
  (kind === 'writer' ? writer(calls) : reviewer(calls)).catch((e) => {
    for (const [re] of calls) reply(re, undefined, `batch: ${e.message}`);
  });
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.type === 'hello') send({ v: 1, type: 'ready', maxInflight: 10000 });
  else if (m.type === 'signal') {
    pending.set(m.re, m.payload);
    clearTimeout(timer);
    timer = setTimeout(flush, WAIT);
  } else if (m.type === 'cancel') {
    if (pending.delete(m.re)) send({ type: 'quiet', re: m.re });
    else cancelled.add(m.re);
  } else if (m.type === 'ping') send({ type: 'pong', n: m.n });
});
rl.on('close', () => process.exit(0));
