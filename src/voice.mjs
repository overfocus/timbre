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
/** A config's `models` object, checked: the uses timbre knows, and each use's shape. Throws with what is wrong. */
export function checkModels(models) {
  if (models.servers) {
    const map = models.servers;
    if (!map || typeof map !== 'object' || Array.isArray(map))
      throw new Error('config.json: models.servers is a map of server names to { command, tool }');
    for (const [name, entry] of Object.entries(map)) {
      if (!entry || !Array.isArray(entry.command) || !entry.command.length)
        throw new Error(`config.json: models.servers["${name}"] needs a command array`);
    }
  }
  for (const [step, m] of Object.entries(models)) {
    if (step === 'servers') continue; // the shared servers map, not a step
    if (!['claude-code', 'command', 'mcp'].includes(m.use))
      throw new Error(`config.json: model "${step}" uses "${m.use}"; timbre knows claude-code, command and mcp`);
    if (m.use === 'command' && (!Array.isArray(m.command) || !m.command.length))
      throw new Error(`config.json: model "${step}" needs a command array`);
    if (m.use === 'mcp') {
      const has = (x) => x !== undefined;
      if (has(m.server) && has(m.servers))
        throw new Error(`config.json: model "${step}" names both server and servers; one is enough`);
      if (has(m.ms) && (!Number.isInteger(m.ms) || m.ms < 1))
        throw new Error(`config.json: model "${step}": ms is a whole number of milliseconds`);
      const bad = (why) => new Error(`config.json: model "${step}": ${why}`);
      if (has(m.servers)) {
        if (!Array.isArray(m.servers) || !m.servers.length) throw bad('servers is a non-empty array');
        m.servers.forEach((s, i) => {
          if (!Array.isArray(s.command) || !s.command.length) throw bad(`servers[${i}] needs a command array`);
          if (Object.keys(s).some((k) => !['name', 'command', 'tool', 'ms'].includes(k)))
            throw bad(`servers[${i}] has a field timbre does not know (name, command, tool, ms)`);
        });
      } else if (has(m.server)) {
        const shared = models.servers?.[m.server];
        if (!shared) throw bad(`names server "${m.server}", and the config's servers map has none`);
        if (!Array.isArray(shared.command) || !shared.command.length)
          throw bad(`names server "${m.server}", which has no command array`);
      } else {
        throw bad('an mcp model needs servers or server');
      }
    }
  }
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
  checkModels(models);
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
