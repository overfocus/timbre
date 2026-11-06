// The Markdown adapter: a file's passages, and the file with some of them replaced.
//
// A passage is a paragraph or one list item. Headings, fenced and indented code, front matter, block quotes, tables
// and HTML blocks are never passages. Ids are `<section>#<n>`: the slug of the heading above (`top` before the first
// one) and the passage's number within that section, counted from 0.
//
// Which passages: if the file has a `<!-- timbre -->` comment, only those after it (up to a `<!-- /timbre -->` or the
// end; several regions are fine); otherwise all of them. `--only` narrows either further.
//
// A soft-wrapped paragraph or item is read as one line (its lines joined with a space), and a replaced one is written
// back as one line. Nothing else in the file changes.

export const MARK = '<!-- timbre -->';
export const END_MARK = '<!-- /timbre -->';

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/;
const OTHER = /^ {0,3}(>|\||<[A-Za-z!/]|[-*_](\s*[-*_]){2,}\s*$)/; // block quote, table, HTML, thematic break

export const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[`*_[\]()]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'section';

/** Every block of `src`: { type: 'p'|'list'|'heading'|'other', text, start, end (line indices, end exclusive), prefix }. */
function blocks(src) {
  const lines = src.split('\n');
  const out = [];
  let i = 0;
  // front matter: a first line of --- up to the next ---
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      out.push({ type: 'other', start: 0, end: end + 1 });
      i = end + 1;
    }
  }
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.trim() === MARK || line.trim() === END_MARK) {
      out.push({ type: 'mark', open: line.trim() === MARK, start: i, end: i + 1 });
      i++;
      continue;
    }
    const f = FENCE.exec(line);
    if (f) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trimStart().startsWith(f[1])) j++;
      out.push({ type: 'other', start: i, end: Math.min(j + 1, lines.length) });
      i = j + 1;
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      out.push({ type: 'heading', text: h[2], start: i, end: i + 1 });
      i++;
      continue;
    }
    if (/^( {4}|\t)/.test(line)) {
      // indented code (a list item's continuation is taken with its item below, so this is code)
      let j = i + 1;
      while (j < lines.length && (/^( {4}|\t)/.test(lines[j]) || !lines[j].trim())) j++;
      out.push({ type: 'other', start: i, end: j });
      i = j;
      continue;
    }
    if (OTHER.test(line)) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim()) j++;
      out.push({ type: 'other', start: i, end: j });
      i = j;
      continue;
    }
    const l = LIST.exec(line);
    if (l) {
      // the item and its continuation lines (indented past the marker, no new marker, no blank line)
      const indent = l[1].length + l[2].length + l[3].length;
      let j = i + 1;
      const parts = [l[4].trim()];
      while (j < lines.length && lines[j].trim() && !LIST.exec(lines[j]) && /^\s+/.test(lines[j]) && lines[j].search(/\S/) >= Math.min(indent, 2)) {
        parts.push(lines[j].trim());
        j++;
      }
      out.push({ type: 'list', text: parts.join(' '), start: i, end: j, prefix: l[1] + l[2] + l[3] });
      i = j;
      continue;
    }
    // a paragraph: up to a blank line or the start of another block
    let j = i + 1;
    const parts = [line.trim()];
    while (j < lines.length && lines[j].trim() && !FENCE.test(lines[j]) && !HEADING.test(lines[j]) && !LIST.test(lines[j]) && !OTHER.test(lines[j]) && lines[j].trim() !== MARK && lines[j].trim() !== END_MARK) {
      parts.push(lines[j].trim());
      j++;
    }
    out.push({ type: 'p', text: parts.join(' '), start: i, end: j, prefix: line.match(/^\s*/)[0] });
    i = j;
  }
  return out;
}

/** The passages of `src`: [{ id, kind: 'p'|'list', text, before, after, start, end, prefix }]. */
export function passages(src) {
  const bs = blocks(src);
  const marked = bs.some((b) => b.type === 'mark' && b.open);
  let inside = !marked;
  let section = 'top';
  const counts = new Map();
  const seen = new Map(); // a heading text used twice gets -2, -3, as most renderers do
  const out = [];
  const context = (b) => (b && (b.type === 'p' || b.type === 'list' || b.type === 'heading') ? b.text : '');
  bs.forEach((b, n) => {
    if (b.type === 'mark') {
      inside = b.open;
      return;
    }
    if (b.type === 'heading') {
      const s = slugify(b.text);
      const k = (seen.get(s) ?? 0) + 1;
      seen.set(s, k);
      section = k > 1 ? `${s}-${k}` : s;
      return;
    }
    if (b.type !== 'p' && b.type !== 'list') return;
    const index = counts.get(section) ?? 0;
    counts.set(section, index + 1);
    if (!inside) return;
    out.push({ id: `${section}#${index}`, kind: b.type, text: b.text, before: context(bs[n - 1]), after: context(bs[n + 1]), start: b.start, end: b.end, prefix: b.prefix });
  });
  return out;
}

/**
 * `src` with `finals` (id -> text) in place of those passages. `drafts` (id -> the text the proposal was made from) must
 * still match the file, else that id is skipped. Returns { src, done, skipped }.
 */
export function put(src, finals, drafts) {
  const lines = src.split('\n');
  const byId = new Map(passages(src).map((p) => [p.id, p]));
  const done = [];
  const skipped = [];
  const edits = [];
  for (const [id, text] of Object.entries(finals)) {
    const p = byId.get(id);
    if (!p) {
      skipped.push(`${id}: not a passage of the file any more`);
      continue;
    }
    if (drafts[id] !== p.text) {
      skipped.push(`${id}: the file's text changed since the proposal`);
      continue;
    }
    const one = text.replace(/\s*\n\s*/g, ' ').trim();
    edits.push({ start: p.start, end: p.end, line: p.prefix + one });
    done.push(id);
  }
  edits.sort((a, b) => b.start - a.start);
  for (const e of edits) lines.splice(e.start, e.end - e.start, e.line);
  return { src: lines.join('\n'), done, skipped };
}
