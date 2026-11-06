// The plain-text adapter: every paragraph (lines up to a blank line) is a passage, `p#<n>` from 0. A replaced one is
// written back as one line.

export function passages(src) {
  const lines = src.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim()) {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].trim()) j++;
    out.push({ kind: 'p', text: lines.slice(i, j).map((l) => l.trim()).join(' '), start: i, end: j, prefix: '' });
    i = j;
  }
  return out.map((p, n) => ({ id: `p#${n}`, ...p, before: out[n - 1]?.text ?? '', after: out[n + 1]?.text ?? '' }));
}

export function put(src, finals, drafts) {
  const lines = src.split('\n');
  const byId = new Map(passages(src).map((p) => [p.id, p]));
  const done = [];
  const skipped = [];
  const edits = [];
  for (const [id, text] of Object.entries(finals)) {
    const p = byId.get(id);
    if (!p) skipped.push(`${id}: not a passage of the file any more`);
    else if (drafts[id] !== p.text) skipped.push(`${id}: the file's text changed since the proposal`);
    else {
      edits.push({ start: p.start, end: p.end, line: text.replace(/\s*\n\s*/g, ' ').trim() });
      done.push(id);
    }
  }
  edits.sort((a, b) => b.start - a.start);
  for (const e of edits) lines.splice(e.start, e.end - e.start, e.line);
  return { src: lines.join('\n'), done, skipped };
}
