// `timbre apply`: write the passages a proposal's Answer lines approved or edited into the file, and log them.
//
// The file is backed up to the voice folder first. If a check command is given (--check, or `check` in config.json),
// it runs after the write, and a failure puts the file back and logs nothing. A passage whose text in the file changed
// since the proposal is skipped. Every answered passage (approved, edited or rejected) is appended to feedback.jsonl.
// When the voice's config has a `learn` model entry, each edited passage is worded into a candidate rule for the
// guide, and second sightings become rules (src/learn.mjs) — after the write, never instead of it.
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { adapterFor } from './adapters/index.mjs';
import { learnFromEdits } from './learn.mjs';
import { decide, parseProposal } from './proposal.mjs';
import { today } from './run.mjs';
import { readVoice, voiceDir } from './voice.mjs';

export async function applyProposal(proposalFile, { voice: voiceFlag, check, dryRun = false, cwd = process.cwd(), learnDate } = {}) {
  const prop = parseProposal(readFileSync(proposalFile, 'utf8'));
  const target = prop.target;
  if (!existsSync(target)) throw new Error(`the proposal's target ${target} does not exist`);
  const voice = readVoice(voiceDir(voiceFlag ?? prop.voice));
  const adapter = await adapterFor(target, prop.adapter);
  const finals = {};
  const drafts = {};
  const res = { target, applied: [], edited: [], rejected: [], unanswered: [], invalid: [], skipped: [], check: null, backup: null, learned: null };
  const outcome = {};
  for (const e of prop.entries) {
    const d = decide(e);
    if (d.invalid) res.invalid.push(`${e.id}: ${d.invalid}`);
    if (d.action === 'none') {
      if (!d.invalid) res.unanswered.push(e.id);
      continue;
    }
    if (d.action === 'skip') {
      res.rejected.push(e.id);
      outcome[e.id] = { outcome: 'rejected', final: null };
      continue;
    }
    finals[e.id] = d.final;
    drafts[e.id] = e.draft;
    outcome[e.id] = { outcome: d.edited ? 'edited' : 'approved', final: d.final };
  }
  const src = readFileSync(target, 'utf8');
  const put = adapter.put(src, finals, drafts);
  res.skipped = put.skipped;
  for (const id of put.done) (outcome[id].outcome === 'edited' ? res.edited : res.applied).push(id);
  if (dryRun) return res;

  const cmd = check ?? voice.check;
  if (put.done.length) {
    mkdirSync(voice.backups, { recursive: true });
    res.backup = path.join(voice.backups, `${path.basename(target)}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`);
    copyFileSync(target, res.backup);
    writeFileSync(target, put.src);
    if (cmd) {
      const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8' });
      res.check = { cmd, ok: r.status === 0, output: `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-2000) };
      if (!res.check.ok) {
        writeFileSync(target, src);
        return { ...res, restored: true };
      }
    }
  }
  // the log: every answered passage that was not skipped, once per proposal
  const entries = new Map(prop.entries.map((e) => [e.id, e]));
  const logged = existsSync(voice.feedback)
    ? new Set(readFileSync(voice.feedback, 'utf8').split('\n').filter(Boolean).map((l) => {
        const x = JSON.parse(l);
        return `${x.target}\u0000${x.proposalDate}\u0000${x.id}`;
      }))
    : new Set();
  const skippedIds = new Set(put.skipped.map((s) => s.split(':')[0]));
  for (const [id, o] of Object.entries(outcome)) {
    if (skippedIds.has(id) || logged.has(`${target}\u0000${prop.date}\u0000${id}`)) continue;
    const e = entries.get(id);
    appendFileSync(voice.feedback, `${JSON.stringify({ date: today(), proposalDate: prop.date, target, id, draft: e.draft, rewrite: e.rewrite, final: o.final, outcome: o.outcome })}\n`);
  }
  // learning, when the voice's config has a `learn` model entry (opt-in: it burns a call per edited passage): the
  // writer's own edited text words one candidate rule each, and every apply re-checks the guide's Learned section for
  // second sightings (src/learn.mjs). It runs after the write and the log; a failure here is a warning on stderr,
  // never an undo — the passages are written and logged as answered. Without the entry, no step at all.
  if (voice.models.learn) {
    try {
      res.learned = await learnFromEdits({
        voice,
        target,
        models: voice.models,
        date: learnDate,
        edits: res.edited.map((id) => ({ id, rewrite: entries.get(id)?.rewrite ?? '', final: outcome[id]?.final })),
      });
    } catch (e) {
      process.stderr.write(`timbre: learning failed: ${e.message}\n`);
      res.learned = { error: e.message, learned: [], promoted: [], failures: [] };
    }
  }
  return res;
}
