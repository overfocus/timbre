// timbre's MCP model client: one spawn, one handshake, one tool call, per server, in order.
//
// A model server is an MCP server over stdio that exposes one tool which
// takes the step in ({step, expects, system_prompt, brief, files}) and
// answers the step's output object out — its own JSON, or an envelope
// {json, cost_usd}. timbre writes the step's file; a server never touches a
// run folder (docs/models-mcp.md, decided 2026-11-07).
//
// Failover: the servers of a step's config, in list order — spawn failure,
// handshake failure, a missing tool, a no-output stretch past the server's
// `ms` (default 30 s), and a reply that is not the step's object all move to
// the next server; every attempt is logged to <run>/costs.jsonl.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The file each step's output is written into, by the name its prompt owns. The run steps (writer, voice, fact) are
 *  staged inside a run; `init` and `learn` are the CLI's steps outside one (src/call.mjs), with a reply file of their own. */
export const STEP_FILE = { writer: 'rewrites.json', voice: 'reviews-voice.json', fact: 'reviews-fact.json', init: 'draft.json', learn: 'learned.json' };
const WATCHDOG_DEFAULT = 30_000;

const fail = (msg) => {
  throw new Error(msg);
};

/** The run's cost log, one row per attempt, `usd` present only when the server gave one. A call outside a run (init,
 *  learn) leaves no row: there is no run folder to keep it in. */
function costRow({ step, server, ms, usd, ok, why }) {
  const run = process.env.TIMBRE_RUN;
  if (!run) return;
  const row = { step, use: 'mcp', server, ms, ok, ...(usd != null && { usd }), ...(why && { why }) };
  appendFileSync(path.join(run, 'costs.jsonl'), `${JSON.stringify(row)}\n`);
}

/**
 * The servers of one step's config, in failover order: inline `servers`
 * (each `{name?, command, tool?, ms?}`), or one `server: "<name>"` answered
 * from the shared `models.servers` map. The tool: the entry's own, else
 * "answer".
 */
export function serversFor(step, m, models) {
  const entries = [];
  if (Array.isArray(m.servers)) {
    m.servers.forEach((s, i) => {
      if (!Array.isArray(s.command) || !s.command.length) fail(`config.json: server ${i + 1} of the "${step}" model has no command`);
      entries.push({ name: s.name ?? `server ${i + 1}`, command: s.command, tool: s.tool ?? 'answer', ms: s.ms });
    });
  } else if (typeof m.server === 'string') {
    const shared = models.servers?.[m.server];
    if (!shared) fail(`config.json: the "${step}" model names server "${m.server}", and the config's servers map has none`);
    if (!Array.isArray(shared.command) || !shared.command.length) fail(`config.json: the "${step}" model's server "${m.server}" has no command`);
    entries.push({ name: m.server, command: shared.command, tool: m.tool ?? shared.tool ?? 'answer', ms: shared.ms });
  } else {
    fail(`config.json: the "${step}" model with use "mcp" needs servers (an array) or server (a name in the shared map)`);
  }
  return entries;
}

/**
 * One server, end to end: spawn its command, speak the MCP stdio subset
 * (initialize, notifications/initialized, tools/list, tools/call), and
 * answer { obj, usd, ms }. Every failure throws with the server's name in
 * it, so the failover log and the final error name the server honestly.
 */
function callServer(entry, { step, dir, system_prompt, brief, files, expects, voice }) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let lastLine = Date.now();
    let child;
    let settled = false;
    let watchdogTimer = null;
    const settle = (ok, value) => {
      if (settled) return;
      settled = true;
      if (watchdogTimer) clearInterval(watchdogTimer);
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      (ok ? resolve : reject)(value);
    };
    const failOver = (why) => settle(false, new Error(`${entry.name}: ${why}`));

    try {
      child = spawn(entry.command[0], entry.command.slice(1), {
        cwd: dir,
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return settle(false, new Error(`${entry.name}: cannot spawn: ${e.message}`));
    }
    let buf = '';
    let pending = null; // one ask at a time: { id, method, resolve, reject }
    let nextId = 1;
    const watchdog = entry.ms ?? WATCHDOG_DEFAULT;
    watchdogTimer = setInterval(() => {
      if (pending && Date.now() - lastLine > watchdog) {
        const p = pending;
        pending = null;
        p.reject(new Error(`no output for ${watchdog} ms, waiting on ${p.method}`));
      }
    }, 250);

    child.stdout.on('data', (c) => {
      buf += String(c);
      for (;;) {
        const i = buf.indexOf('\n');
        if (i < 0) break;
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        lastLine = Date.now();
        let msg = null;
        try {
          msg = JSON.parse(line);
        } catch {
          /* not ours: the protocol's lines are JSON; anything else is the server's business */
        }
        if (msg && msg.jsonrpc === '2.0' && msg.id !== undefined && pending && msg.id === pending.id) {
          const p = pending;
          pending = null;
          if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
          else p.resolve(msg.result);
        }
        // Server notifications and anything else are ignored: the client
        // speaks the MCP subset, and the protocol subset has no
        // server-initiated asks a model server makes.
      }
    });
    child.on('error', (e) => settle(false, new Error(`${entry.name}: cannot spawn: ${e.message}`)));
    child.on('close', (code) => {
      if (pending) {
        const p = pending;
        pending = null;
        p.reject(new Error(`the server ended (exit ${code}) during ${p.method}`));
      }
    });

    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    const ask = (method, params) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending = { id, method, resolve: res, reject: rej };
        send({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) });
      });

    (async () => {
      const hello = await ask('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'timbre', version: '0.0.0' },
      });
      if (typeof hello?.protocolVersion !== 'string') fail(`the handshake answered no protocol version`);
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const listed = await ask('tools/list', {});
      if (!Array.isArray(listed?.tools) || !listed.tools.some((t) => t.name === entry.tool)) {
        fail(`offers ${(listed?.tools ?? []).map((t) => t.name).join(', ') || 'no tools'}, not "${entry.tool}"`);
      }
      const call = await ask('tools/call', {
        name: entry.tool,
        arguments: { step, expects, system_prompt, brief, files, ...(voice && { voice }) },
      });
      if (call.isError) fail('the tool answered with an error');
      child.stdin.end();
      const ms = Date.now() - started;
      let payload;
      if (call.structuredContent && typeof call.structuredContent === 'object') {
        payload = call.structuredContent;
      } else {
        const text = (call.content ?? []).find((c) => c.type === 'text')?.text ?? '';
        try {
          payload = JSON.parse(text);
        } catch {
          fail("the tool's answer is not a JSON object");
        }
      }
      // The envelope {json, cost_usd} the contract names, or the object
      // itself; `cost_usd` beside the object is read for the log and
      // removed from it.
      let obj = payload;
      let usd = null;
      const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
      if (plain(payload) && payload.json !== undefined && Object.keys(payload).every((k) => k === 'json' || k === 'cost_usd')) {
        obj = payload.json;
        usd = typeof payload.cost_usd === 'number' ? payload.cost_usd : null;
      } else if (plain(payload) && typeof payload.cost_usd === 'number') {
        usd = payload.cost_usd;
        const { cost_usd, ...rest } = payload;
        obj = rest;
      }
      if (!plain(obj)) fail("the answer is not the step's object");
      settle(true, { obj, usd, ms });
    })().catch((e) => failOver(e.message));
  });
}

/**
 * The mcp route of a model step: the servers of `m`, in order, one call
 * until one answers. Writes the step's file on success; throws naming the
 * last server when none did.
 */
export async function mcpModel({ step, dir, brief, m, models }) {
  if (!STEP_FILE[step]) fail(`an mcp step must be one of ${Object.keys(STEP_FILE).join(', ')}, not "${step}"`);
  const entries = serversFor(step, m, models);
  const promptFile = new URL(`../../prompts/${step}.md`, import.meta.url).pathname;
  const system_prompt = readFileSync(promptFile, 'utf8');
  // The folder the model sees: every JSON file the step was staged with.
  const files = Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => [f, JSON.parse(readFileSync(path.join(dir, f), 'utf8'))]),
  );
  const expects = STEP_FILE[step];
  // The voice folder's guide and samples are file paths in the staged
  // header; a model behind MCP cannot read files, so their contents ride the
  // call too (the chosen model call is the only place they go).
  const head = files['passages.json'];
  const readHere = (p) => {
    try {
      return { path: p, text: readFileSync(p, 'utf8') };
    } catch {
      return { path: p, unreadable: true };
    }
  };
  const voice =
    head?.guide
      ? { guide: readHere(head.guide), samples: (head.samples ?? []).map((s) => readHere(s)) }
      : null;
  let last = '';
  for (const entry of entries) {
    const t0 = Date.now();
    try {
      const { obj, usd } = await callServer(entry, { step, dir, system_prompt, brief, files, expects, voice });
      writeFileSync(path.join(dir, expects), `${JSON.stringify(obj, null, 2)}\n`);
      costRow({ step, server: entry.name, ms: Date.now() - t0, usd, ok: true });
      return;
    } catch (e) {
      last = e.message;
      costRow({ step, server: entry.name, ms: Date.now() - t0, ok: false, why: e.message.slice(0, 300) });
    }
  }
  fail(`${step} model failed (mcp; tried ${entries.length} server${entries.length === 1 ? '' : 's'}): ${last}`);
}
