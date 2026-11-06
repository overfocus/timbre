// The proposal: one Markdown file per run, every passage with its draft, its rewrite (both rounds when it was retried),
// the checks, and an `Answer:` line. The page fills the Answer lines as you answer; you can also fill them by hand.
// `timbre apply` reads them back and writes only what you approved or edited.
//
// Answer lines: `ok` (the recommended rewrite), `ok 1` / `ok 2` (a round), `no`, or your own text.

const fence = (s) => `~~~text\n${s}\n~~~`;
const clean = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/**
 * One round of one passage: why it fails (`why`) and what to look at though it passed (`look`). The fact reviewer
 * decides whether the meaning changed: its fail stands even when the voice reviewer passed.
 */
export function judge(rw, i, v, f) {
  const why = [];
  if (!rw?.text) why.push('no rewrite');
  if (!i || i.length) why.push(`invariants: ${(i ?? ['not run']).join('; ')}`);
  if (!v?.pass) why.push(`voice reviewer: ${v ? 'failed' : 'no verdict'}`);
  if (!f?.pass) why.push(`fact reviewer: ${f ? 'failed' : 'no verdict'}`);
  const look = [];
  const failed = Object.entries(v?.checks ?? {}).filter(([, x]) => x === 'fail').map(([k]) => k);
  if (v?.pass && failed.length) look.push(`voice reviewer: check ${failed.join(', ')} failed within the pass`);
  for (const [who, r] of [['voice reviewer', v], ['fact reviewer', f]]) {
    if (clean(r?.advisory)) look.push(`${who} advisory: ${clean(r.advisory)}`);
    if (clean(r?.borderline)) look.push(`${who} borderline: ${clean(r.borderline)}`);
  }
  return { rw, i, v, f, why, look };
}

/** The lines that show one round's checks. */
export function roundLines({ i, v, f }) {
  const checks = v?.checks ? Object.entries(v.checks).map(([k, x]) => `${k}:${x}`).join(' ') : '';
  const note = (key) => [['voice reviewer', v], ['fact reviewer', f]].filter(([, r]) => clean(r?.[key])).map(([w, r]) => `${w}: ${clean(r[key])}`);
  const bor = note('borderline');
  const adv = note('advisory');
  return [
    `Invariants: ${!i ? 'not run' : i.length ? `FAIL, ${i.join('; ')}` : 'pass'}`,
    `Voice reviewer: ${v ? (v.pass ? 'pass' : 'FAIL') : 'none'}${checks ? `, checks ${checks}` : ''}${v?.notes ? `, ${clean(v.notes)}` : ''}`,
    `Fact reviewer: ${f ? (f.pass ? 'pass' : 'FAIL') : 'none'}${f?.notes ? `, ${clean(f.notes)}` : ''}`,
    ...(bor.length ? [`Borderline: ${bor.join(' | ')}`] : []),
    ...(adv.length ? [`Advisory: ${adv.join(' | ')}`] : []),
  ];
}

export const statusOf = (j) => (j.why.length ? 'flagged' : j.look.length ? 'look' : 'ready');

/** Which of two rounds to recommend: fewer failed checks; on a tie the one the fact reviewer passes, then round 2. */
export function recommend(r1, r2) {
  if (r1.why.length !== r2.why.length) return r1.why.length < r2.why.length ? 1 : 2;
  const fact1 = !r1.why.some((x) => x.startsWith('fact reviewer'));
  const fact2 = !r2.why.some((x) => x.startsWith('fact reviewer'));
  return fact1 && !fact2 ? 1 : 2;
}

/**
 * The proposal's text. `rounds`: id -> { 1: {rewrite, invariants, voice, fact}, 2: {...} } (round 2 only for a retried
 * passage); `answers`: id -> the Answer line to fill in.
 */
export function buildProposal({ target, adapter, voice, date, passages, rounds, answers = {} }) {
  const stat = { ready: 0, look: 0, flagged: 0 };
  const body = [];
  for (const p of passages) {
    const r = rounds[p.id] ?? {};
    const j = (n) => r[n] && judge({ text: r[n].rewrite, round: n }, r[n].invariants, r[n].voice, r[n].fact);
    const one = j(1);
    const two = r[2] && r[2].rewrite !== r[1]?.rewrite ? j(2) : null;
    const rec = two && one ? recommend(one, two) : two ? 2 : 1;
    const chosen = (rec === 2 ? two : one) ?? judge(undefined);
    const state = statusOf(chosen);
    stat[state]++;
    const status = state === 'flagged' ? `FLAGGED, ${chosen.why.join(' | ')}` : state === 'look' ? `look, ${chosen.look.join(' | ')}` : 'ready';
    body.push('---', '', `## ${p.id}`, '', `Status: ${status}`);
    if (one && two) body.push(`Recommended: round ${rec} (round 1: ${one.why.length} failed, round 2: ${two.why.length} failed). Answer \`ok 1\` or \`ok 2\` for a round.`);
    body.push('', '**Draft**', fence(p.text), '');
    if (one && two) for (const [n, x] of [[1, one], [2, two]]) body.push(`**Rewrite ${n}**${rec === n ? ' (recommended)' : ''}`, fence(x.rw.text ?? '(none)'), '', ...roundLines(x), '');
    else body.push('**Rewrite**', fence(chosen.rw?.text ?? '(none)'), '', ...roundLines(chosen), '');
    const a = answers[p.id];
    body.push(a == null ? 'Answer:' : a.includes('\n') ? `Answer:\n${fence(a)}` : `Answer: ${a}`, '');
  }
  const head = [
    `# timbre proposal: ${target}, ${date}`,
    '',
    `target: ${target}`,
    `adapter: ${adapter}`,
    `voice: ${voice}`,
    `date: ${date}`,
    `passages: ${passages.length}, ready: ${stat.ready}, look: ${stat.look}, flagged: ${stat.flagged}`,
    '',
    'Nothing here has been applied. On each `Answer:` line write `ok` (the recommended rewrite), `ok 1` or `ok 2` (a round, where a',
    'passage was rewritten twice), `no`, or your own text. "look" means both reviewers passed it with a note; a flagged passage can',
    'still be answered `ok`. Then run `timbre apply` on this file: only the passages you answered are touched.',
    '',
  ];
  return { text: [...head, ...body].join('\n'), ...stat };
}

/** A proposal read back: { target, adapter, voice, date, entries: [{ id, draft, rewrite, rewrite1?, rewrite2?, answer }] }. */
export function parseProposal(md) {
  const head = (k) => new RegExp(`^${k}: (.+)$`, 'm').exec(md)?.[1].trim();
  const target = head('target');
  if (!target) throw new Error('not a timbre proposal: no "target:" line');
  const entries = [];
  for (const sec of md.split(/^---$/m).slice(1)) {
    const id = /^## (\S+)/m.exec(sec)?.[1];
    if (!id) continue;
    const grab = (label) => new RegExp(`\\*\\*${label}\\*\\*[^\\n]*\\n~~~text\\n([\\s\\S]*?)\\n~~~`).exec(sec)?.[1];
    let answer = (/^Answer:[ \t]*([\s\S]*)$/m.exec(sec)?.[1] ?? '').trim();
    const f = /^~~~\w*\n([\s\S]*?)\n~~~$/.exec(answer);
    if (f) answer = f[1].trim();
    const r1 = grab('Rewrite 1');
    const r2 = grab('Rewrite 2');
    const rec = /^Recommended: round (\d)/m.exec(sec)?.[1];
    const rewrite = r1 != null && r2 != null ? (rec === '1' ? r1 : r2) : grab('Rewrite');
    entries.push({ id, draft: grab('Draft'), rewrite, ...(r1 != null && { rewrite1: r1 }), ...(r2 != null && { rewrite2: r2 }), answer });
  }
  return { target, adapter: head('adapter'), voice: head('voice'), date: head('date'), entries };
}

/** What an Answer line decides: { action: 'apply' | 'skip' | 'none', final?, edited?, invalid? }. */
export function decide(entry) {
  const a = entry.answer.replace(/[.!\s]+$/, '');
  if (!a) return { action: 'none' };
  const ok = /^ok(?:\s+(\d))?$/i.exec(a);
  if (ok) {
    const final = ok[1] ? entry[`rewrite${ok[1]}`] : entry.rewrite;
    if (final == null) return { action: 'none', invalid: `"${a}" but this passage has no round ${ok[1]}` };
    return { action: 'apply', final, edited: false };
  }
  if (/^no$/i.test(a)) return { action: 'skip' };
  if (/^ok\b/i.test(a) && a.length < 12) return { action: 'none', invalid: `"${a}" is not ok, ok <round>, no or text` };
  return { action: 'apply', final: entry.answer, edited: true };
}

/** The Answer line a page answer becomes: '' (No) is `no`; the recommended rewrite is `ok`; a round's is `ok <n>`. */
export function answerFor(entry, text) {
  if (text === '') return 'no';
  if (text === entry.rewrite) return 'ok';
  for (const n of [1, 2]) if (entry[`rewrite${n}`] === text) return `ok ${n}`;
  return text;
}
