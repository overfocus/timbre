// The voice folder: everything timbre knows about one writer's voice, on their own machine.
//
//   guide.md        traits, the numbered checklist the voice reviewer scores, guardrails (the contract)
//   samples/        the writer's own writing, read for patterns, never copied
//   rules.json      the invariants (src/rules.mjs); optional
//   config.json     which model runs each step, and a check command for apply; optional
//   feedback.jsonl  every draft, rewrite and final that apply wrote; timbre appends to it
//   backups/        the file as it was before each apply
//
// Found at --voice, else $TIMBRE_VOICE, else ~/.timbre/default.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_MODELS = { default: { use: 'claude-code' } };

export function voiceDir(flag, env = process.env) {
  return path.resolve(flag ?? env.TIMBRE_VOICE ?? path.join(os.homedir(), '.timbre', 'default'));
}

/** The voice folder at `dir`, read and checked. Throws with what is missing. */
export function readVoice(dir) {
  if (!existsSync(dir)) throw new Error(`no voice folder at ${dir} (make one with a guide.md, or pass --voice)`);
  const guide = path.join(dir, 'guide.md');
  if (!existsSync(guide)) throw new Error(`${dir} has no guide.md: it is the contract the reviewers score against`);
  const sdir = path.join(dir, 'samples');
  const samples = existsSync(sdir)
    ? readdirSync(sdir)
        .filter((f) => !f.startsWith('.'))
        .map((f) => path.join(sdir, f))
        .filter((f) => statSync(f).isFile())
        .sort()
    : [];
  const cfgFile = path.join(dir, 'config.json');
  const config = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, 'utf8')) : {};
  const models = { ...DEFAULT_MODELS, ...(config.models ?? {}) };
  for (const [step, m] of Object.entries(models)) {
    if (!['claude-code', 'command'].includes(m.use)) throw new Error(`config.json: model "${step}" uses "${m.use}"; timbre knows claude-code and command`);
    if (m.use === 'command' && (!Array.isArray(m.command) || !m.command.length)) throw new Error(`config.json: model "${step}" needs a command array`);
  }
  return {
    dir,
    guide,
    samples,
    rules: path.join(dir, 'rules.json'),
    feedback: path.join(dir, 'feedback.jsonl'),
    backups: path.join(dir, 'backups'),
    models,
    check: config.check,
  };
}
