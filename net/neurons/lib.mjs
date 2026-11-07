// What the network's neurons share: reading the one JSON input (agent-neuron SPEC 3.1), the run's header, each
// passage's result folder, and running a model step, at most TIMBRE_SLOTS at a time.
//
// A model step gets a folder holding every passage that reached it together (passages.json, and rewrites.json and
// notes.json where the step needs them), a prompt file, and a short brief on stdin. It writes its answer into the
// folder: rewrites.json (writer), reviews-voice.json or reviews-fact.json (reviewers). Each reviewer's folder is its own,
// so neither sees the other's verdict.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mcpModel } from './mcp.mjs';

export const PROMPTS = fileURLToPath(new URL('../../prompts/', import.meta.url));

export const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
};
export const env = (k) => process.env[k] || fail(`${k} is not set (timbre run sets it)`);
export const readInput = () => JSON.parse(readFileSync(0, 'utf8'));
export const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
export const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
export const answer = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);

/** The run's header (target, voice folder, guide, samples, rules, models), written by timbre run beside the passages. */
export const header = () => {
  const { passages, ...rest } = readJson(path.join(env('TIMBRE_RUN'), 'passages.json'));
  return rest;
};

/** A passage id as a folder name: ids look like `section#n`. */
export const slug = (id) => id.replace(/[^A-Za-z0-9._-]/g, '_');

let batches = 0;
/** `<run>/b/<step>-<pid>-<n>`, made: one batch's folder, in which its model step works. */
export function batchFolder(step) {
  const dir = path.join(env('TIMBRE_RUN'), 'b', `${step}-${process.pid}-${++batches}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** `<run>/out/<id>/r<round>`, made: where a round's results are kept for the proposal, outside every model's folder. */
export function results(id, round) {
  const dir = path.join(env('TIMBRE_RUN'), 'out', slug(id), `r${round}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A step's folder: passages.json with these passages and the header's guide and samples, and the given files. */
export function stage(dir, passages, files = {}) {
  const h = header();
  writeJson(path.join(dir, 'passages.json'), { guide: h.guide, samples: h.samples, rules: h.rules, passages });
  for (const [name, value] of Object.entries(files)) writeJson(path.join(dir, name), value);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A slot among TIMBRE_SLOTS (a directory made atomically); a slot whose holder died is taken back. Returns the release. */
export async function slot() {
  const n = Math.max(1, Number(process.env.TIMBRE_SLOTS) || 4);
  const base = path.join(env('TIMBRE_RUN'), 'slots');
  mkdirSync(base, { recursive: true });
  for (;;) {
    for (let i = 0; i < n; i++) {
      const d = path.join(base, String(i));
      try {
        mkdirSync(d);
      } catch {
        const pid = Number(existsSync(path.join(d, 'pid')) ? readFileSync(path.join(d, 'pid'), 'utf8') : NaN);
        if (Number.isFinite(pid) && !alive(pid)) rmSync(d, { recursive: true, force: true });
        continue;
      }
      const pidFile = path.join(d, 'pid');
      writeFileSync(pidFile, String(process.pid));
      // Released once, and only while it is still ours: a second release must never free a slot another process took.
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        try {
          if (readFileSync(pidFile, 'utf8') === String(process.pid)) rmSync(d, { recursive: true, force: true });
        } catch {
          /* already gone */
        }
      };
      process.once('exit', release);
      return release;
    }
    await sleep(500 + Math.random() * 500);
  }
}

/** The command line for one step, from the voice folder's model config. */
export function commandFor(step, m, dir, prompt, dirs) {
  if (m.use === 'command') return { cmd: m.command[0], args: m.command.slice(1), extraEnv: { TIMBRE_STEP: step, TIMBRE_PROMPT: prompt, TIMBRE_DIR: dir } };
  // claude-code: the prompt is the whole system prompt; only the file tools, no MCP servers, no saved session. The
  // brief goes on stdin (--add-dir takes several values and would swallow a prompt after it).
  const args = [
    '-p',
    '--system-prompt-file',
    prompt,
    '--tools',
    'Read,Write,Glob,Grep',
    '--strict-mcp-config',
    '--permission-mode',
    'acceptEdits',
    '--output-format',
    'json',
    '--no-session-persistence',
    ...(m.model ? ['--model', m.model] : []),
    ...dirs.flatMap((d) => ['--add-dir', d]),
  ];
  return { cmd: m.bin ?? 'claude', args, extraEnv: {} };
}

const releases = new Set();
let onTerm = false;
/**
 * Run model step `step` (writer, voice, fact) on `dir` with `brief`. It may read the voice folder and write only in
 * `dir`; the caller reads its file. Each call goes to <run>/costs.jsonl. Throws on failure.
 */
export async function model(step, dir, brief) {
  const h = header();
  const m = h.models[step] ?? h.models.default;
  const prompt = path.join(PROMPTS, `${step}.md`);
  if (m.use === 'mcp') {
    // The MCP channel: the servers are tried in order and the step's file is
    // written by timbre from the tool's answer (net/neurons/mcp.mjs,
    // docs/models-mcp.md). The slot spans the whole failover: it is the
    // call's concurrency, not one spawn's.
    const release = await slot();
    releases.add(release);
    onTermHook();
    try {
      return await mcpModel({ step, dir, brief, m, models: h.models });
    } finally {
      release();
      releases.delete(release);
    }
  }
  const dirs = [...new Set([dir, h.voice])];
  const { cmd, args, extraEnv } = commandFor(step, m, dir, prompt, dirs);
  const release = await slot();
  releases.add(release);
  onTermHook();
  const started = Date.now();
  const child = spawn(cmd, args, { cwd: dir, env: { ...process.env, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end(`Folder: ${dir}\n${brief}`);
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (err += c));
  const code = await new Promise((r) => {
    child.on('error', (e) => {
      err += e.message;
      r(127);
    });
    child.on('close', r);
  });
  release();
  releases.delete(release);
  let res = {};
  try {
    res = JSON.parse(out);
  } catch {
    /* a command model may print anything */
  }
  const ok = code === 0 && !res.is_error;
  appendFileSync(path.join(env('TIMBRE_RUN'), 'costs.jsonl'), `${JSON.stringify({ step, use: m.use, dir: path.relative(env('TIMBRE_RUN'), dir), ms: Date.now() - started, usd: res.total_cost_usd ?? res.cost_usd ?? null, ok })}\n`);
  if (!ok) throw new Error(`${step} model failed (exit ${code}): ${String(res.result ?? err).slice(0, 300)}`);
}

/** The engine stops us with SIGTERM to the process group (SPEC 3.1, 3.2): the model calls go with us, and the slots. */
function onTermHook() {
  if (onTerm) return;
  onTerm = true;
  process.once('SIGTERM', () => {
    for (const r of releases) r();
    process.exit(143);
  });
}
