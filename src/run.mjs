// `timbre run`: the network (net/timbre.network.json) on a file's passages, the person at the engine's desk.
// The engine is agent-neuron's Rust engine binary: this module writes the run's inputs file, spawns
// `<engine> run <network> --inputs <run>/inputs.jsonl --trace <run>/trace.json` with the environment inherited
// (the network's env lists carry TIMBRE_RUN/TIMBRE_SLOTS/TIMBRE_BATCH_MS to the neurons), streams its stderr
// through, and drives the desk the engine serves: it polls GET /state and lets `person` answer each waiting item
// by POST /answer. What comes out is a proposal with the answers given already filled in. Nothing here edits the file.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerFor, buildProposal, parseProposal } from './proposal.mjs';

export const NETWORK = fileURLToPath(new URL('../net/timbre.network.json', import.meta.url));
const slug = (id) => id.replace(/[^A-Za-z0-9._-]/g, '_');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
 * What an approve sends (SPEC Appendix D): the input's `proposal`, else the input as its text or its JSON — the
 * same rule the engine applies, read from the desk item's payload.
 */
function approveText(item) {
  const p = item.payload;
  if (typeof p === 'string') return p;
  if (typeof p?.proposal === 'string') return p.proposal;
  return JSON.stringify(p);
}

/**
 * Run the network on `file`. `voice` is readVoice()'s result, `adapter` adapterFor()'s, `engine` findEngine()'s.
 * `person` answers the `you` neuron: person(item, answer) -> { kind: 'approve'|'edit'|'no', text? }. `item` is a
 * desk item from GET /state (its id, neuron, title, notes, draft/proposal, status, and `payload` — what the
 * network asked, with the passage's id and round — and `t`, the run's millisecond at the ask). `answer` is the
 * answer the desk saw for the same item when somebody else answered it (the page did, or the person already
 * POSTed): it resolves with the answer as the run carries it, or null when the run ended first. A person that
 * returns decides: the shim POSTs /answer, and the recording (id -> { text, round, t }) rides the desk's answer
 * lines on the run's stderr — one for every accepted answer, whoever POSTed it — so `onAnswer(id, text)` fires
 * once per answer, and `onDesk(url)` once when the desk's page opens.
 */
export async function runTimbre({ file, voice, adapter, engine, person, only, slots, run, out, date, onAnswer, onDesk }) {
  const target = path.resolve(file);
  // The adapter's own passage fields (an edit hunk's level, why, proposed, scene, keep) ride; its start/end/prefix
  // line map is for put() and nothing else.
  const all = adapter.passages(readFileSync(target, 'utf8'), target).map(({ start, end, prefix, ...p }) => p);
  for (const id of only ?? []) if (!all.some((p) => p.id === id)) throw new Error(`${file} has no passage ${id} (timbre passages ${file} lists them)`);
  const passages = only ? all.filter((p) => only.includes(p.id)) : all;
  if (!passages.length) throw new Error(`${file} has no passages to rewrite`);
  const dir = run ? path.resolve(run) : mkdtempSync(path.join(os.tmpdir(), 'timbre-'));
  mkdirSync(dir, { recursive: true });
  const header = { target, adapter: adapter.name, voice: voice.dir, guide: voice.guide, samples: voice.samples, rules: voice.rules, models: voice.models };
  writeJson(path.join(dir, 'passages.json'), { ...header, passages });

  // The inputs file (SPEC 4.1's JSONL): every passage injected at once.
  const injections = passages.map((p) => ({ at: 0, source: 'passages', payload: p, replaces: p.id }));
  writeFileSync(path.join(dir, 'inputs.jsonl'), injections.map((i) => JSON.stringify(i)).join('\n') + '\n');

  // The neurons read these; the engine passes them through by name (the network's `env`), nothing else of ours.
  Object.assign(process.env, { TIMBRE_RUN: dir, ...(slots && { TIMBRE_SLOTS: String(slots) }) });

  const answers = {};
  const answersFile = path.join(dir, 'answers.json');
  const items = new Map(); // desk item id -> the state's item (payload, t), for the recording
  const itemsHandled = new Set();
  const handlers = [];
  let desk = null; // { port, token } from the `desk: <url>` stderr line
  let stopped = false;

  const record = (item, text) => {
    const id = typeof item.payload?.id === 'string' ? item.payload.id : undefined;
    if (id === undefined) return;
    answers[id] = { text, round: item.payload.round, t: item.t };
    writeJson(answersFile, answers);
    onAnswer?.(id, text);
  };

  // The desk's answer lines (`desk answer: {"item","kind","text"}`) are the run's answers, as it carries them:
  // one per accepted POST, whoever POSTed — the page or this shim — and they land the moment the POST is taken,
  // before the settle can end the run and close the desk. The recording rides them; no poll has to win a race.
  const unknown = new Map();
  const onDeskAnswerLine = (a) => {
    if (typeof a.item !== 'string') return;
    const item = items.get(a.item);
    if (item) record(item, a.text ?? '');
    else unknown.set(a.item, a.text ?? '');
    for (const [id] of unknown) if (items.has(id)) {
      record(items.get(id), unknown.get(id));
      unknown.delete(id);
    }
  };

  // The desk's HTTP calls, one connection each (`Connection: close`): a fetch's connection pool keeps a closed
  // desk's socket around and dies on its next write (an uncaught EINVAL, Node 24's undici). Plain http.request
  // has no pool to outlive the desk with.
  const request = (route, method, body) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: desk.port,
          path: route,
          method,
          headers: {
            host: `127.0.0.1:${desk.port}`,
            ...(method === 'POST' && { origin: `http://127.0.0.1:${desk.port}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
            'x-desk-token': desk.token,
            connection: 'close',
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, text: raw }));
        },
      );
      req.on('error', reject);
      if (body != null) req.write(body);
      req.end();
    });

  const stderrLine = (line) => process.stderr.write(`timbre: ${line}\n`);
  const post = (body) => request('/answer', 'POST', JSON.stringify(body));

  const getState = async () => {
    const r = await request('/state', 'GET', null);
    if (!r.ok) throw new Error(`the desk's state is not ours (${r.text.trim() || 'refused'})`);
    return JSON.parse(r.text);
  };

  // One waiting item: whoever answers first wins — the shim POSTs what the person decided; the page's answer (or
  // one that landed before the person's) is the one the answer line carries, and the person resolves from it.
  const handle = async (item) => {
    const answer = new Promise((resolve) => {
      (item.observers ??= new Set()).add(resolve);
    });
    let given = null;
    try {
      given = (await Promise.race([Promise.resolve().then(() => person(item, answer)), answer])) ?? null;
    } catch (e) {
      stderrLine(`desk person ${item.id} threw: ${e.message}`);
      given = null;
    }
    if (!given || !given.kind) {
      stderrLine(`desk person ${item.id} gave nothing: the item keeps waiting`);
      return;
    }
    const text = given.text ?? (given.kind === 'approve' ? approveText(item) : '');
    try {
      const it = (await getState().catch(() => null))?.items?.find((i) => i.id === item.id);
      if (it?.status !== 'waiting') return; // the page answered first: its own line records it
      const body = { item: item.id, kind: given.kind };
      if (given.kind === 'edit') body.text = text;
      const r = await post(body);
      if (!r.ok) stderrLine(`desk post ${item.id} was refused (${r.text.trim().slice(0, 120)}) — the page answered first`);
    } catch (e) {
      stderrLine(`desk person ${item.id} could not answer: ${e.message}`);
      return; // the desk is gone; what answered has its line
    }
  };

  /** Poll the desk's state until the run is over or the desk is gone with the run. */
  const pollDesk = async () => {
    for (;;) {
      if (stopped || !desk) return;
      let state;
      try {
        state = await getState();
      } catch {
        return;
      }
      for (const it of state.items ?? []) {
        if (!items.has(it.id)) items.set(it.id, it);
        if (person && it.status === 'waiting' && !itemsHandled.has(it.id)) {
          itemsHandled.add(it.id);
          handlers.push(handle(items.get(it.id)).catch(() => {}));
        }
      }
      if (state.over) return;
      await sleep(150);
    }
  };

  const child = spawn(engine.bin, ['run', NETWORK, '--inputs', path.join(dir, 'inputs.jsonl'), '--trace', path.join(dir, 'trace.json')], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const stderrTail = [];
  let pending = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    pending += chunk;
    for (;;) {
      const nl = pending.indexOf('\n');
      if (nl < 0) break;
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      process.stderr.write(`${line}\n`);
      stderrTail.push(line);
      if (stderrTail.length > 80) stderrTail.shift();
      const deskLine = /^desk: http:\/\/127\.0\.0\.1:(\d+)\/\?token=([0-9a-f]+)$/.exec(line);
      if (deskLine) {
        desk = { port: Number(deskLine[1]), token: deskLine[2] };
        onDesk?.(`http://127.0.0.1:${desk.port}/?token=${desk.token}`);
        pollDesk().catch(() => {});
        continue;
      }
      const answer = /^desk answer: (\{.*\})$/.exec(line);
      if (answer) {
        try {
          onDeskAnswerLine(JSON.parse(answer[1]));
        } catch {
          /* a malformed line never stops a run */
        }
      }
    }
  });
  const exit = await new Promise((resolve) => {
    child.on('error', (e) => resolve({ code: -1, message: e.message }));
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  // The run is over: no more answers. Anyone still waiting on an item goes empty (the item was withdrawn or
  // timed out; a settled answer already has its line, recorded above).
  stopped = true;
  for (const [, item] of items) if (item.observers) for (const r of item.observers) r(null);
  await Promise.allSettled(handlers);

  if (exit.code !== 0) {
    const why = stderrTail.filter((l) => !l.startsWith('desk')).join(' | ');
    throw new Error(`the engine refused the run (exit ${exit.code}${exit.message ? `, ${exit.message}` : ''}): ${why || 'its stderr said nothing'}`);
  }
  // The trace file the engine wrote (its own self-check holds); the errors are what the run reported.
  const trace = existsSync(path.join(dir, 'trace.json')) ? readJson(path.join(dir, 'trace.json')) : { events: [] };
  const errors = trace.events.filter((e) => e.type === 'error').map((e) => `${e.neuron}: ${e.message ?? e.code}`);
  return { run: dir, proposal: proposalFromRun({ run: dir, out, date }), passages: passages.length, errors, costs: costs(dir) };
}
