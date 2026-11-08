// One model call outside a run (`timbre init`, and learning after apply): the same three channels as the network's
// model() — claude-code, a command, n mcp servers in failover order — with a private temp folder instead of a run
// folder. The folder holds what the call sees: no guide, no samples, no voice config, no target file. The reply is
// the step's JSON file, written by the model (claude-code and command follow their prompt) or by timbre from an MCP
// server's answer (net/neurons/mcp.mjs); callModel reads it back and returns it. The folder is removed when the call
// ends; nothing of it outlives the call but what the caller keeps. Outside a run there are no cost rows (mcp) and no
// slots: one call at a time is the caller's own pace.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandFor, PROMPTS } from '../net/neurons/lib.mjs';
import { mcpModel, STEP_FILE } from '../net/neurons/mcp.mjs';
import { checkModels } from './voice.mjs';

/** Parse and validate the reply file the step's channel (or prompt) wrote. */
function readReply(step, dir) {
  const f = path.join(dir, STEP_FILE[step]);
  if (!existsSync(f)) throw new Error(`${step} model wrote no ${STEP_FILE[step]} (its prompt names it)`);
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch (e) {
    throw new Error(`${step}: the ${STEP_FILE[step]} it wrote does not parse: ${e.message}`);
  }
}

/**
 * Run model step `step` on `files` (one folder file per entry, JSON) with `brief` on stdin, through the `models`
 * object (a config's `models` shape; the step's own entry, else `default`). Answers the reply object; throws on a
 * dead channel, a wrong reply file, or an unusable one. The same checks a voice folder's config gets.
 */
export async function callModel({ step, brief, files, models }) {
  if (!STEP_FILE[step]) throw new Error(`a model step must be one of ${Object.keys(STEP_FILE).join(', ')}, not "${step}"`);
  checkModels(models);
  const m = models[step] ?? models.default;
  if (!m) throw new Error(`the models have no "${step}" entry and no default`);
  const dir = mkdtempSync(path.join(os.tmpdir(), `timbre-${step}-`));
  const started = Date.now();
  try {
    for (const [name, value] of Object.entries(files))
      writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
    if (m.use === 'mcp') {
      // The MCP channel, exactly as a run's step sees it: the servers in order, the reply written by timbre. The
      // staged folder holds no passages.json, so the call carries no guide and no samples (docs/models-mcp.md).
      await mcpModel({ step, dir, brief, m, models });
    } else {
      const prompt = path.join(PROMPTS, `${step}.md`);
      const { cmd, args, extraEnv } = commandFor(step, m, dir, prompt, [dir]);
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
      let res = {};
      try {
        res = JSON.parse(out);
      } catch {
        /* a command model may print anything */
      }
      if (!(code === 0 && !res.is_error)) throw new Error(`${step} model failed (exit ${code}, ${m.use}): ${String(res.result ?? err).slice(0, 300)}`);
    }
    return { obj: readReply(step, dir), use: m.use, ms: Date.now() - started };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
