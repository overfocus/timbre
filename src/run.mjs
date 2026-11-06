// `timbre run`: the network (net/timbre.network.json) on a file's passages, with the person on agent-neuron's page.
// What comes out is a proposal with the answers given on the page already filled in. Nothing here edits the file.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { answerFor, buildProposal, parseProposal } from './proposal.mjs';

export const NETWORK = fileURLToPath(new URL('../net/timbre.network.json', import.meta.url));
const slug = (id) => id.replace(/[^A-Za-z0-9._-]/g, '_');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
export const today = () => new Date().toISOString().slice(0, 10);

/** What a run folder holds for each passage: id -> { 1: { rewrite, invariants, voice, fact }, 2: {...} }. */
export function collect(run, passages) {
  const rounds = {};
  for (const p of passages) {
    for (const n of [1, 2]) {
      const dir = path.join(run, 'out', slug(p.id), `r${n}`);
      if (!existsSync(dir)) continue;
      const read = (f) => (existsSync(path.join(dir, f)) ? readJson(path.join(dir, f)) : undefined);
      (rounds[p.id] ??= {})[n] = {
        rewrite: read('rewrites.json')?.[p.id]?.text,
        invariants: read('invariants.json'),
        voice: read('reviews-voice.json')?.[p.id],
        fact: read('reviews-fact.json')?.[p.id],
      };
    }
  }
  return rounds;
}

/** `<file>.timbre.md` beside the file (or `out`), never over an existing one: `-2`, `-3` after it. */
function freshPath(file, out) {
  const want = out ? path.resolve(out) : file.replace(/(\.\w+)?$/, '.timbre.md');
  let p = want;
  for (let n = 2; existsSync(p); n++) p = want.replace(/\.md$/, `-${n}.md`);
  return p;
}

/** The proposal from what a run folder holds (passages.json, out/, answers.json): at the end, or for a run stopped part way. */
export function proposalFromRun({ run, out, date = today() }) {
  const { passages, ...h } = readJson(path.join(run, 'passages.json'));
  const answers = existsSync(path.join(run, 'answers.json')) ? readJson(path.join(run, 'answers.json')) : {};
  const rounds = collect(run, passages);
  const base = { target: h.target, adapter: h.adapter, voice: h.voice, date, passages, rounds };
  const entries = new Map(parseProposal(buildProposal(base).text).entries.map((e) => [e.id, e]));
  const lines = Object.fromEntries(Object.entries(answers).filter(([id]) => entries.has(id)).map(([id, a]) => [id, answerFor(entries.get(id), a.text)]));
  const built = buildProposal({ ...base, answers: lines });
  const file = freshPath(h.target, out);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, built.text);
  return { file, ready: built.ready, look: built.look, flagged: built.flagged, answered: Object.keys(lines).length };
}

/** Sum of <run>/costs.jsonl. */
export function costs(run) {
  const f = path.join(run, 'costs.jsonl');
  const rows = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const usd = rows.filter((r) => r.usd != null);
  return {
    calls: rows.length,
    failed: rows.filter((r) => !r.ok).length,
    usd: usd.length ? Math.round(usd.reduce((s, r) => s + r.usd, 0) * 100) / 100 : null,
    minutes: Math.round(rows.reduce((s, r) => s + r.ms, 0) / 600) / 100,
  };
}

/**
 * Run the network on `file`. `voice` is readVoice()'s result, `adapter` adapterFor()'s, `desk` the engine's desk for
 * the `you` neuron (the page, or a scripted person in tests). Resolves with the proposal and the run's figures.
 */
export async function runTimbre({ file, voice, adapter, engine, desk, only, slots, run, out, date, onAnswer, onEvent }) {
  const target = path.resolve(file);
  const all = adapter.passages(readFileSync(target, 'utf8')).map(({ id, kind, text, before, after }) => ({ id, kind, text, before, after }));
  for (const id of only ?? []) if (!all.some((p) => p.id === id)) throw new Error(`${file} has no passage ${id} (timbre passages ${file} lists them)`);
  const passages = only ? all.filter((p) => only.includes(p.id)) : all;
  if (!passages.length) throw new Error(`${file} has no passages to rewrite`);
  const dir = run ? path.resolve(run) : mkdtempSync(path.join(os.tmpdir(), 'timbre-'));
  mkdirSync(dir, { recursive: true });
  const header = { target, adapter: adapter.name, voice: voice.dir, guide: voice.guide, samples: voice.samples, rules: voice.rules, models: voice.models };
  writeJson(path.join(dir, 'passages.json'), { ...header, passages });

  const { runNetwork, formatTrace } = await import(pathToFileURL(engine.entry).href);
  // The neurons read these; the engine passes them through by name (the network's `env`), nothing else of ours.
  Object.assign(process.env, { TIMBRE_RUN: dir, ...(slots && { TIMBRE_SLOTS: String(slots) }) });
  const answers = {};
  const recorded = {
    ask: (q, reply) =>
      desk.ask(q, (text) => {
        answers[q.payload.id] = { text, round: q.payload.round, t: q.t };
        writeJson(path.join(dir, 'answers.json'), answers);
        onAnswer?.(q.payload.id, text);
        reply(text);
      }),
    withdraw: (id) => desk.withdraw(id),
  };
  const injections = passages.map((p) => ({ at: 0, source: 'passages', payload: p, replaces: p.id }));
  const trace = await runNetwork(NETWORK, injections, { desk: recorded, ...(onEvent && { onEvent }) });
  writeFileSync(path.join(dir, 'trace.json'), formatTrace(trace));
  const errors = trace.events.filter((e) => e.type === 'error').map((e) => `${e.neuron}: ${e.message ?? e.code}`);
  return { run: dir, proposal: proposalFromRun({ run: dir, out, date }), passages: passages.length, errors, costs: costs(dir) };
}
