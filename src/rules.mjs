// The invariants: what a rewrite must keep, checked by a script before any model reviews it. A rewrite changes how a
// passage says something, never what it says, so the things a script can see must survive: numbers, links, inline
// code, quotations, the user's own tokens, the passage's shape and roughly its length. A rule fails only on what the
// rewrite added or dropped, never on what the draft already had.
//
// rules.json in the voice folder (every key optional):
//   {
//     "builtins": { "numbers": true, "links": true, "code": true, "quotes": true, "shape": true, "length": 0.25 },
//     "presets":  ["no-dashes", "first-person-singular"],
//     "keep":     [{ "name": "cite", "pattern": "\\[@[^\\]]+\\]" }],          // tokens kept exactly, as many times
//     "ban":      [{ "name": "exclamation mark", "pattern": "!", "flags": "" }] // fails when the rewrite has more
//   }
// `length` is how much longer than the draft a rewrite may be (0.25 is a quarter); false turns it off.
import { existsSync, readFileSync } from 'node:fs';

export const DEFAULTS = { numbers: true, links: true, code: true, quotes: true, shape: true, length: 0.25 };

/** Opt-in sets of `ban` rules, for common house styles. */
export const PRESETS = {
  'no-dashes': [
    { name: 'em or en dash', pattern: '[—–]' },
    { name: 'spaced hyphen as a dash', pattern: ' - ' },
  ],
  'first-person-singular': [{ name: '"we", "our" or "us"', pattern: "\\b(?:we|our|ours|us|ourselves)\\b|\\bwe[’']\\w+", flags: 'i' }],
};

const LINK_TARGET = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>|(?<![(<\w])(https?:\/\/[^\s)>\]]+)/g;
const CODE = /`[^`\n]+`/g;
const NUMBER = /\d+(?:[.,]\d+)*/g;
const QUOTED = /“[^”]+”|"[^"\n]+"/g;

const all = (re, s) => [...s.matchAll(re)].map((m) => m.slice(1).find((x) => x !== undefined) ?? m[0]);
/** Text with link targets and code removed, so a number inside a URL or code is not counted as a number. */
const prose = (s) => s.replace(CODE, ' ').replace(LINK_TARGET, ' ');

function diff(a, b) {
  const m = new Map();
  for (const x of a) m.set(x, (m.get(x) ?? 0) + 1);
  for (const x of b) m.set(x, (m.get(x) ?? 0) - 1);
  return [...m].filter(([, n]) => n !== 0).map(([x, n]) => `${n > 0 ? 'dropped' : 'added'} ${x}${Math.abs(n) > 1 ? ` x${Math.abs(n)}` : ''}`);
}

const regex = (r, where) => {
  try {
    return new RegExp(r.pattern, `${(r.flags ?? '').replace(/g/g, '')}gu`);
  } catch (e) {
    throw new Error(`rules: ${where} "${r.name ?? r.pattern}" is not a valid pattern: ${e.message}`);
  }
};

/** A `keep` list compiled: tokens kept exactly, as many times ({ name, re }). A passage may carry more (lenov's bridge). */
export function keepList(raw = []) {
  return raw.map((r) => ({ name: r.name ?? r.pattern, re: regex(r, 'keep') }));
}

/** The rules from a voice folder's rules.json (or none), checked and compiled. */
export function loadRules(file) {
  const raw = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return compileRules(raw);
}

export function compileRules(raw = {}) {
  const builtins = { ...DEFAULTS, ...(raw.builtins ?? {}) };
  const ban = [];
  for (const p of raw.presets ?? []) {
    if (!PRESETS[p]) throw new Error(`rules: no preset "${p}" (there are: ${Object.keys(PRESETS).join(', ')})`);
    ban.push(...PRESETS[p]);
  }
  ban.push(...(raw.ban ?? []));
  return {
    builtins,
    keep: keepList(raw.keep),
    ban: ban.map((r) => ({ name: r.name ?? r.pattern, re: regex(r, 'ban') })),
    raw,
  };
}

/** The failures of `rewrite` against `draft` (empty is a pass). `kind` is 'p' or 'list'. */
export function invariants(draft, rewrite, kind, rules = compileRules()) {
  if (typeof rewrite !== 'string' || !rewrite.trim()) return ['empty rewrite'];
  const b = rules.builtins;
  const out = [];
  if (b.links) for (const x of diff(all(LINK_TARGET, draft), all(LINK_TARGET, rewrite))) out.push(`link: ${x}`);
  if (b.code) for (const x of diff(all(CODE, draft), all(CODE, rewrite))) out.push(`code: ${x}`);
  for (const k of rules.keep) for (const x of diff(all(k.re, draft), all(k.re, rewrite))) out.push(`${k.name}: ${x}`);
  const strip = (s) => rules.keep.reduce((t, k) => t.replace(k.re, ' '), prose(s));
  if (b.numbers) for (const x of diff(all(NUMBER, strip(draft)), all(NUMBER, strip(rewrite)))) out.push(`number: ${x}`);
  if (b.quotes) for (const q of all(QUOTED, draft)) if (!rewrite.includes(q)) out.push(`quotation not kept exactly: ${q.slice(0, 40)}`);
  for (const r of rules.ban) {
    const n = all(r.re, rewrite).length - all(r.re, draft).length;
    if (n > 0) out.push(`${r.name} added`);
  }
  if (b.shape && /\n/.test(rewrite.trim())) out.push(kind === 'list' ? 'a list item must stay one line' : 'a paragraph must stay one paragraph (no line break)');
  if (typeof b.length === 'number' && rewrite.trim().length > Math.ceil(draft.trim().length * (1 + b.length)) + 10)
    out.push(`more than ${Math.round(b.length * 100)}% longer than the draft (${rewrite.trim().length} characters for ${draft.trim().length})`);
  return out;
}
