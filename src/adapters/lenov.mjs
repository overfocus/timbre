// The lenov adapter: a vault's edit proposal (`Proposals/edits/<id>-<slug>.md`) as passages, and the answers back
// into the proposal's `proposed` lines (docs/lenov-proposals.md is the spec; lenov's src/ is read-only for this).
//
// One text hunk (`current` + `proposed`) is one passage: `kind: 'edit hunk'`, the proposal's `level` on it, and the
// hunk's `scene`, `why` and the wording already suggested (`proposed`) riding. The draft is the hunk's `current` —
// the text the proposal would replace in its scene — so the page's draft/proposal diff is lenov's current/proposed
// diff verbatim (agent-neuron's Appendix D), and put's stale guard below holds behind it.
//
// The hunk id is the passage's key: `<edit id>#<n>`, n counted from 1 across the hunks, as lenov check numbers them.
// A re-run after the vault moves resolves the same keys, so the stale work is replaced, and apply guards each answer
// against the hunk's own current. A hunk with no `current` and no `proposed` is a developmental note: nothing to
// re-voice, no proposed line for an answer, and lenov can't accept an edit that has one — it is not a passage, and
// the note stays the author's to read.
//
// The scene's quotes come with the passage as `keep` tokens (src/rules.mjs): every front-matter quote of its scene
// (evidence, bonds, threads, turns, knowledge, when — the same quotes lenov checks) that the hunk's `current` holds
// must survive every rewrite, so a proposal that would drop a piece of evidence is flagged before the author approves
// anything — earlier than `lenov accept`, which refuses at accept time. The scenes are read from around the proposal:
// the adapter walks up to the folder holding `lenov.yaml` and reads `Manuscript/<stem>.md`. timbre apply needs none of
// it — it writes the proposal file it was given, and the voice folder's `check` command (say `lenov check <vault>`)
// is what looks at the vault, restore-on-failure as for any file.
//
// Where the run's proposal goes: not into `Proposals/` (lenov loads every .md there). `timbre run <edit> --out`.
//
// The values lenov's own examples write are single-line YAML scalars; those are what is read, plain or quoted. A
// written-back answer collapses to one line, plain where safe (it can never re-read as a number or a bool), else
// YAML double-quoted (what JSON.stringify writes, and what lenov's YAML reads back).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The scene's front-matter sections whose entries carry a quote. */
const QUOTE_SECTIONS = ['evidence', 'bonds', 'threads', 'turns', 'knowledge', 'when'];

const escapeReg = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One line's YAML scalar: to trim, plain, or single- or double-quoted with the usual escapes. */
function scalar(raw) {
  const s = raw.trim();
  const sq = /^'(.*)'$/.exec(s);
  if (sq) return sq[1].replace(/''/g, "'");
  const dq = /^"(.*)"$/.exec(s);
  if (dq) {
    return dq[1].replace(/\\u([0-9a-fA-F]{4})|\\([ntrbfev0"'\\/ ])/g, (all, hex, c) =>
      hex ? String.fromCharCode(parseInt(hex, 16)) : ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0', a: '\x07', e: '\x1b' })[c] ?? c,
    );
  }
  return s;
}

/** Whether `s` is safe as a plain YAML scalar: it must read back as the same string, not a number or a bool. */
function plainSafe(s) {
  if (!s.trim() || /^\s|\s$/.test(s)) return false;
  if (/[-?:,[\]{}#&*!|>'"%@`]/.test(s[0])) return false;
  if (/:\s|\s#/.test(s)) return false;
  if (/^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF|null|Null|NULL|~)$/.test(s)) return false;
  if (/^[-+]?(\d[\d_]*(\.\d[\d_]*)?([eE][-+]?\d+)?|\.[\d_]+)$/.test(s)) return false;
  return true;
}

/** `<indent><key>: <value>` on one line, plain where safe else double-quoted (YAML reads back what was meant). */
const field = (indent, key, value) => {
  const one = value.replace(/\s*\n\s*/g, ' ').trim();
  return `${indent}${key}: ${plainSafe(one) ? one : JSON.stringify(one)}`;
};

/** The edit's front matter: the first `---` to the one that closes it, line by line, hunks with their line numbers. */
export function editOf(src) {
  const lines = src.split('\n');
  if ((lines[0] ?? '').trim() !== '---') throw new Error('not a lenov edit proposal: it has no --- front matter');
  const close = lines.indexOf('---', 1);
  if (close < 0) throw new Error('not a lenov edit proposal: its front matter never closes');
  const meta = { hunks: [] };
  let hunk = null;
  for (let i = 1; i < close; i++) {
    const l = lines[i];
    const head = /^([ \t]*)- scene:(?:[ \t](.*))?$/.exec(l);
    if (head) {
      if (hunk && !hunk.scene) throw new Error(`hunk ${hunk.n}: no scene`);
      hunk = { n: meta.hunks.length + 1, scene: scalar(head[2] ?? ''), current: null, proposed: null, why: null, proposedLine: -1 };
      meta.hunks.push(hunk);
      continue;
    }
    const f = /^([ \t]+)(current|proposed|why):[ \t]?(.*)$/.exec(l);
    if (f) {
      if (hunk && f[1].length === 2) {
        if (f[2] === 'proposed') hunk.proposedLine = i;
        hunk[f[2]] = scalar(f[3]);
      }
      continue;
    }
    if (/^[ \t]/.test(l)) continue; // anything deeper than a hunk field is not lenov's shape, and not ours to mind
    const top = /^([A-Za-z][a-z-]*):(?:[ \t](.*))?$/.exec(l);
    if (top) {
      hunk = null;
      if (top[1] !== 'hunks') meta[top[1]] = scalar(top[2] ?? ''); // hunks: opens the list meta.hunks already holds
    }
  }
  return { meta, lines };
}

/** The vault around `dir`: the nearest folder above (or at) it holding `lenov.yaml`. */
function vaultRoot(dir) {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, 'lenov.yaml'))) return at;
    if (path.dirname(at) === at) return null;
  }
}

/** A scene file's front matter and body (the file without its `---` lines), or null. */
function frontMatter(text) {
  const lines = text.split('\n');
  if ((lines[0] ?? '').trim() !== '---') return null;
  const close = lines.indexOf('---', 1);
  if (close < 0) return null;
  return { yaml: lines.slice(1, close), body: lines.slice(close + 1).join('\n') };
}

/** The quote entries of a scene's front matter, by section: [{ field, quote }], empties left out. */
function quotesOf(yaml) {
  const out = [];
  let field = null;
  for (const l of yaml) {
    const section = /^([A-Za-z][a-z-]*):[ \t]*$/.exec(l);
    if (section) {
      field = section[1];
      continue;
    }
    if (!QUOTE_SECTIONS.includes(field ?? '')) continue;
    const q = /^[ \t]+quote:[ \t]?(.*)$/.exec(l);
    if (q && q[1].trim()) out.push({ field, quote: scalar(q[1]) });
  }
  return out;
}

/** The scene with `id` in `root`'s Manuscript/: { body (trimmed), quotes }, or null. */
function loadScene(root, id) {
  const dir = path.join(root, 'Manuscript');
  for (const f of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (!f.endsWith('.md') || f.startsWith('.')) continue;
    const fm = frontMatter(readFileSync(path.join(dir, f), 'utf8'));
    if (!fm) continue;
    const idLine = fm.yaml.find((l) => /^id:(?:[ \t](.*))?$/.exec(l));
    const m = idLine && /^id:(?:[ \t]?(.*))?$/.exec(idLine);
    if (!m || scalar(m[1] ?? '') !== id) continue;
    return { body: fm.body.trim(), quotes: quotesOf(fm.yaml) };
  }
  return null;
}

/** The paragraphs of `body` just around the one holding `text`: { before, after }. */
function around(body, text) {
  const paras = body.split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean);
  const at = paras.findIndex((p) => p.includes(text));
  return { before: at > 0 ? paras[at - 1] : '', after: at >= 0 && at + 1 < paras.length ? paras[at + 1] : '' };
}

/**
 * The text hunks as passages: [{ id, kind: 'edit hunk', text, before, after, level, scene, why, proposed, keep }].
 * `file` is the proposal's own path: its vault supplies the scenes, their quotes and the paragraphs around each
 * hunk's `current`.
 */
export function passages(src, file) {
  if (!file) throw new Error("the lenov adapter needs the proposal file's path (passages(src, file)): it reads the vault around it");
  const { meta } = editOf(src);
  const id = meta.id;
  if (!id) throw new Error(`not a lenov edit proposal: ${path.basename(file)} has no "id:" line`);
  if (!meta.hunks.length) throw new Error(`${id}: no hunks`);
  const root = vaultRoot(path.dirname(path.resolve(file)));
  if (!root) throw new Error(`no lenov.yaml above ${file}: the scenes' quotes come from the vault around the proposal`);
  const scenes = new Map();
  const out = [];
  for (const h of meta.hunks) {
    if (!h.scene) throw new Error(`${id} hunk ${h.n}: no scene`);
    if (h.current == null !== (h.proposed == null))
      throw new Error(`${id} hunk ${h.n}: give both current and proposed, or neither (a developmental note)`);
    if (h.current == null) continue; // a developmental note: the author's to read, nothing to re-voice or write back
    let sc = scenes.get(h.scene);
    if (!sc) {
      sc = loadScene(root, h.scene);
      if (!sc) throw new Error(`${id} hunk ${h.n}: no scene with id ${h.scene} in Manuscript/`);
      scenes.set(h.scene, sc);
    }
    const keep = sc.quotes
      .filter((q) => sc.body.includes(q.quote) && h.current.includes(q.quote))
      .map((q) => ({ name: `${q.field} quote`, pattern: escapeReg(q.quote) }));
    out.push({ id: `${id}#${h.n}`, kind: 'edit hunk', text: h.current, ...around(sc.body, h.current), level: meta.level ?? '', scene: h.scene, why: h.why ?? '', proposed: h.proposed, keep });
  }
  return out;
}

/**
 * `src` with the hunks' `proposed:` lines replaced by their finals. The draft a proposal was made from must still
 * match the hunk's `current`, or that id is skipped. Returns { src, done, skipped }.
 */
export function put(src, finals, drafts) {
  const { meta, lines } = editOf(src);
  const byId = new Map(meta.hunks.filter((h) => h.current != null && h.proposed != null).map((h) => [`${meta.id}#${h.n}`, h]));
  const done = [];
  const skipped = [];
  const edits = [];
  for (const [id, text] of Object.entries(finals)) {
    const h = byId.get(id);
    if (!h) {
      skipped.push(`${id}: not a passage of the file any more`);
      continue;
    }
    if (h.proposedLine < 0) {
      skipped.push(`${id}: the hunk has no proposed: line to write`);
      continue;
    }
    if (drafts[id] !== h.current) {
      skipped.push(`${id}: the hunk's current changed since the proposal`);
      continue;
    }
    const indent = /^([ \t]*)/.exec(lines[h.proposedLine])[1];
    edits.push({ at: h.proposedLine, line: field(indent, 'proposed', String(text)) });
    done.push(id);
  }
  edits.sort((a, b) => b.at - a.at);
  for (const e of edits) lines[e.at] = e.line;
  return { src: lines.join('\n'), done, skipped };
}
