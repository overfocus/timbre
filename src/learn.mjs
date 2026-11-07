// Learning after apply: the writer's own edited text is the evidence, and the guide learns from it in two steps.
// One model call per edited passage words a candidate rule (src/call.mjs, the voice's `learn` model entry; the call
// carries only that passage's rewrite and final — never the file, the guide or the samples), and the candidate lands
// in the guide's "## Learned from edits". Each apply re-checks the section: a wording seen a second time is promoted
// from candidates to one rule line, and the candidates come out; a wording seen again after that joins its rule
// line's sources. (The kit's learnRule — agent-kit's plugins/loop — is where the semantics come from: normalise the
// wording, and promote on the second sighting. The lines here are timbre's own.)
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { callModel } from './call.mjs';
import { today } from './run.mjs';

export const LEARNED_HEADING = '## Learned from edits';
const LEARNED_INTRO =
  'One line per edited passage, worded by a model from what the writer kept. A candidate becomes a rule when the same wording has been seen in two edits; a candidate is a hint, a rule is part of the checklist.';
// `- candidate (<date> <file> <id>): <wording>` and `- rule (<date> <file> <id>, ...): <wording>`
const LINE = /^- (candidate|rule) \(([^)]*)\): (.+)$/;
const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, '').replace(/\s+/g, ' ').trim();
const source = (date, target, id) => `${date} ${path.basename(target)} ${id}`;
/** A source field is one or more sources, comma-separated; a rule line's may already hold several. */
const sourcesOf = (src) => src.split(',').map((s) => s.trim()).filter(Boolean);

/** The guide with the Learned section in it: appended once, at the end. */
function withSection(guide) {
  if (guide.includes(LEARNED_HEADING)) return guide;
  return `${guide.replace(/\s*$/, '')}\n\n${LEARNED_HEADING}\n\n${LEARNED_INTRO}\n`;
}

/** Append one candidate line for `wording` (the section made when the first one lands). */
export function addCandidate(guide, wording, src) {
  return `${withSection(guide).replace(/\s*$/, '')}\n- candidate (${src}): ${wording}\n`;
}

/**
 * The section re-checked: candidate wordings seen two or more times become one rule line (the first sighting's
 * wording, every sighting's sources), the candidates gone; a candidate whose wording a rule already holds joins that
 * rule's sources instead. `promoted` says what changed, `mode: "promoted"` for candidates made a rule, `"joined"` for
 * a sighting added to one. The guide is returned; equal to the input when nothing needed settling.
 */
export function settleLearned(guide) {
  const lines = guide.split('\n');
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const m = LINE.exec(lines[i]);
    if (m) items.push({ i, kind: m[1], src: m[2], wording: m[3], key: norm(m[3]) });
  }
  const groups = new Map();
  for (const it of items) {
    if (it.kind !== 'candidate') continue;
    const list = groups.get(it.key) ?? [];
    list.push(it);
    groups.set(it.key, list);
  }
  // The rules by wording, the last written one holding the key when two say the same.
  const rules = new Map([...items.filter((it) => it.kind === 'rule')].reverse().map((it) => [it.key, it]));
  const promoted = [];
  const drop = new Set();
  const at = new Map(); // line position -> the rule line written there
  for (const [key, list] of groups) {
    const rule = rules.get(key);
    if (!rule && list.length < 2) continue; // a single sighting stays a candidate
    const seen = rule ? [...sourcesOf(rule.src), ...list.map((x) => x.src)] : list.map((x) => x.src);
    const first = rule ?? list[0];
    at.set(first.i, `- rule (${seen.join(', ')}): ${first.wording}`);
    promoted.push({ wording: first.wording, seen: seen.length, sources: seen, mode: rule ? 'joined' : 'promoted' });
    if (rule) drop.add(rule.i);
    for (const x of list) drop.add(x.i);
  }
  if (!promoted.length) return { guide, promoted };
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (at.has(i)) {
      out.push(at.get(i));
      continue;
    }
    if (drop.has(i)) continue;
    out.push(lines[i]);
  }
  return { guide: out.join('\n'), promoted };
}

/**
 * Learn from one apply's edited passages: a wording call each, the candidates into the guide, the section settled.
 * `edits`: [{ id, rewrite, final }]. Answers { learned, promoted, failures, changed } — the wording call failures are
 * recorded, not thrown: the apply is done, and learning that half-landed still says so.
 */
export async function learnFromEdits({ voice, target, edits, models, date = today() }) {
  const learned = [];
  const failures = [];
  for (const e of edits) {
    try {
      const { obj } = await callModel({
        step: 'learn',
        brief: 'Word the writer’s edit (edit.json) as one rule.',
        files: { 'edit.json': { id: e.id, rewrite: e.rewrite ?? '', final: e.final } },
        models,
      });
      const wording = obj?.[e.id];
      if (typeof wording !== 'string' || !wording.trim()) throw new Error(`the learn reply words no rule for ${e.id}`);
      learned.push({ id: e.id, wording: wording.trim().replace(/\s*\n\s*/g, ' ') });
    } catch (err) {
      failures.push(`${e.id}: ${err.message}`);
    }
  }
  const original = readFileSync(voice.guide, 'utf8');
  let guide = original;
  for (const l of learned) guide = addCandidate(guide, l.wording, source(date, target, l.id));
  if (learned.length || guide.includes(LEARNED_HEADING)) {
    const settled = settleLearned(guide);
    guide = settled.guide;
    if (guide !== original) writeFileSync(voice.guide, guide);
    return { learned, promoted: settled.promoted, failures, changed: guide !== original };
  }
  return { learned, promoted: [], failures, changed: false };
}
