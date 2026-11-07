// A stand-in for a model step, for tests: it reads the step's folder and writes what the prompt asks for, by rule.
//   writer  round 1: "Put plainly, <draft>" (with " 42" added when the draft says ADDNUM: an invariants failure);
//           round 2 (notes.json exists): "Said again, <draft>".
//   voice   fails a round-1 rewrite of a draft that says FAILVOICE; passes the rest.
//   fact    passes everything.
//   init    drafts a guide that names the samples and their text lengths (the proof init.json carried the texts),
//           with a checklist and the rules shape; argv[2]: "badrules" (an unknown preset), "badshape" (guide: 42).
//   learn   words one rule for the edit in edit.json; argv[2]: "echo" (the wording is the writer's final text, so a
//           candidate shows the passage reached the call), "badshape" (no word for the passage). No argv: "Close on
//           a short line." — the fixed wording two applies need for a promotion.
// Each run-step call is logged to <TIMBRE_RUN>/stub.log as `<step> <ids>`; the CLI steps log nothing (no run).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const step = process.env.TIMBRE_STEP;
const dir = process.env.TIMBRE_DIR;
const brief = readFileSync(0, 'utf8');
if (!brief.startsWith(`Folder: ${dir}`)) process.exit(3);
if (!existsSync(process.env.TIMBRE_PROMPT)) process.exit(4);
const mode = process.argv[2];

if (step === 'init') {
  const { samples } = JSON.parse(readFileSync(path.join(dir, 'init.json'), 'utf8'));
  const seen = samples.map((s) => `${s.name} (${s.text.length})`.replace(/[\n\r]/g, ' ')).join(', ');
  const draft = {
    guide:
      `# Voice guide\n\n## Traits\n\nThe stub writer of ${seen} is plain and short, and closes on a short line.\n\n## Checklist\n\n1. Says the same thing as the draft (must).\n2. Ends on a short line.\n\n## Guardrails\n\nNo new claims.\n`,
    rules: mode === 'badrules' ? { presets: ['nope'] } : {},
  };
  if (mode === 'badshape') draft.guide = 42;
  writeFileSync(path.join(dir, 'draft.json'), JSON.stringify(draft));
  console.log(JSON.stringify({ cost_usd: 0 }));
} else if (step === 'learn') {
  const e = JSON.parse(readFileSync(path.join(dir, 'edit.json'), 'utf8'));
  const wording = mode === 'echo' ? e.final : 'Close on a short line.';
  if (mode === 'badshape') writeFileSync(path.join(dir, 'learned.json'), JSON.stringify({ other: wording }));
  else writeFileSync(path.join(dir, 'learned.json'), JSON.stringify({ [e.id]: wording }));
  console.log(JSON.stringify({ cost_usd: 0 }));
} else {
  const read = (f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  const { passages, guide } = read('passages.json');
  if (!existsSync(guide)) process.exit(5);
  appendFileSync(path.join(process.env.TIMBRE_RUN, 'stub.log'), `${step} ${passages.map((p) => p.id).join(',')}\n`);
  if (step === 'writer') {
    const retry = existsSync(path.join(dir, 'notes.json'));
    const out = {};
    for (const p of passages) out[p.id] = retry ? { text: `Said again, ${p.text}`, round: 2 } : { text: `Put plainly, ${p.text}${p.text.includes('ADDNUM') ? ' 42' : ''}`, round: 1 };
    writeFileSync(path.join(dir, 'rewrites.json'), JSON.stringify(out));
  } else {
    const rw = read('rewrites.json');
    const out = {};
    for (const p of passages) {
      const failed = step === 'voice' && p.text.includes('FAILVOICE') && rw[p.id].round === 1;
      out[p.id] = { pass: !failed, ...(step === 'voice' && { checks: { 1: 'pass', 2: failed ? 'fail' : 'pass', 3: 'na' } }), notes: failed ? 'check 2: start with the point' : 'fine', borderline: '', advisory: '' };
    }
    writeFileSync(path.join(dir, `reviews-${step}.json`), JSON.stringify(out));
  }
  console.log(JSON.stringify({ cost_usd: 0 }));
}
