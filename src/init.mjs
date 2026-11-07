// `timbre init <samples..>`: a new voice folder, drafted from the writer's own samples by ONE model call through the
// model layer (src/call.mjs).
//
// The samples are copied (not linked: the folder must stand alone when the originals move or are deleted — the guide
// was drawn from what they read like the day it was drafted) into <voice>/samples/. The call's reply drafts guide.md
// and a starting rules.json, validated by the same shape the run reads (compileRules). guide.md's first line says
// plainly that it is a draft for the user to correct: it is the contract the reviewers score against, and it is not
// that until the user has read it. Nothing else is written — no config.json; the channel a run uses is the user's to
// set. The call comes before any file of the voice folder is made, so a failed or refused init leaves nothing to
// clear up.
//
// Refusals: a voice folder that already has a guide.md (init will not draft over what the user has — correct it, or
// point --voice at a new folder), a voice path that is a file, and a sample that cannot be read. The channel on
// --through is checked the same way a config's models are (checkModels in src/voice.mjs).
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { callModel } from './call.mjs';
import { compileRules } from './rules.mjs';
import { checkModels, DEFAULT_MODELS } from './voice.mjs';

const today = () => new Date().toISOString().slice(0, 10);

/** The first line of every guide init writes: it is a draft to correct, plainly. */
export const DRAFT_NOTE = (date) =>
  `Draft (${date}): written once by a model from the samples, and wrong wherever it reads wrong. Correct it before the first run — its checklist is what the reviewers score every rewrite against.`;

/** `--through`: a models object inline (`{"default": {...}}`), or the path of a file holding one. */
export function throughModels(v) {
  if (v == null) return undefined;
  const raw = String(v).trim();
  if (raw.startsWith('[')) throw new Error('--through is a models object, like a config.json\'s "models": {"default": {"use": "claude-code"}}');
  const parsed = raw.startsWith('{') ? JSON.parse(raw) : JSON.parse(readFileSync(raw, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('--through is a models object, like a config.json\'s "models": {"default": {"use": "claude-code"}}');
  return parsed;
}

/** A copy name that does not clobber what samples/ already holds: `note.md` taken, then `note-2.md`. */
function freshName(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let out = name;
  for (let n = 2; existsSync(path.join(dir, out)); n++) out = `${base}-${n}${ext}`;
  return out;
}

/**
 * Draft a voice folder: `samples` (paths, read in full), `voice` (the folder; refuses one that already has a
 * guide.md), `through` (the models object). One call; the reply drafts guide.md (under the draft note) and
 * rules.json; samples copied; feedback.jsonl and backups/ made empty. Answers what was written.
 */
export async function initVoice({ samples, voice, through, date = today() } = {}) {
  if (!samples?.length) throw new Error('timbre init needs at least one sample file');
  voice = path.resolve(voice);
  if (existsSync(voice) && !statSync(voice).isDirectory()) throw new Error(`${voice} exists and is a file`);
  const guide = path.join(voice, 'guide.md');
  if (existsSync(guide))
    throw new Error(`${voice} already has a guide.md — init will not draft over it: correct the guide, or pass --voice for a new folder`);
  // every sample read before anything is called or written: an unreadable sample is a refusal; the same file twice is one sample
  const byPath = new Map();
  for (const f of samples) if (!byPath.has(path.resolve(f))) byPath.set(path.resolve(f), f);
  const read = [...byPath.values()].map((f) => {
    let text;
    try {
      text = readFileSync(f, 'utf8');
    } catch (e) {
      throw new Error(`cannot read sample ${f}: ${e.message}`);
    }
    return { file: f, name: path.basename(f), text };
  });
  const models = { ...DEFAULT_MODELS, ...(through ?? {}) };
  checkModels(models);
  // the one call: the samples' texts as its input, nothing else; the reply drafts the guide and the rules
  const { obj, use, ms } = await callModel({
    step: 'init',
    brief: 'Draft the guide and the rules from the samples in init.json.',
    files: { 'init.json': { samples: read.map(({ name, text }) => ({ name, text })) } },
    models,
  });
  if (typeof obj?.guide !== 'string' || !obj.guide.trim())
    throw new Error('the init reply drafts no guide (draft.json needs a "guide" string)');
  if (!obj.rules || typeof obj.rules !== 'object' || Array.isArray(obj.rules))
    throw new Error('the init reply drafts no rules (draft.json needs a "rules" object)');
  compileRules(obj.rules); // the same shape the run reads: it throws on a wrong preset or pattern
  // the folder, only once the call answered and its reply checked
  mkdirSync(voice, { recursive: true });
  const sdir = path.join(voice, 'samples');
  mkdirSync(sdir, { recursive: true });
  const copied = [];
  for (const { file, name } of read) {
    const to = freshName(sdir, name);
    copyFileSync(file, path.join(sdir, to));
    copied.push(to);
  }
  writeFileSync(guide, `${DRAFT_NOTE(date)}\n\n${obj.guide.trimEnd()}\n`);
  writeFileSync(path.join(voice, 'rules.json'), `${JSON.stringify(obj.rules, null, 2)}\n`);
  writeFileSync(path.join(voice, 'feedback.jsonl'), '');
  mkdirSync(path.join(voice, 'backups'), { recursive: true });
  return { voice, guide, rules: path.join(voice, 'rules.json'), samples: sdir, copied, rulesOf: obj.rules, use, ms, models, date };
}
