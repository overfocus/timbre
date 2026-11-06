// A stand-in for a model step, for tests: it reads the step's folder and writes what the prompt asks for, by rule.
//   writer  round 1: "Put plainly, <draft>" (with " 42" added when the draft says ADDNUM: an invariants failure);
//           round 2 (notes.json exists): "Said again, <draft>".
//   voice   fails a round-1 rewrite of a draft that says FAILVOICE; passes the rest.
//   fact    passes everything.
// Each call is logged to <TIMBRE_RUN>/stub.log as `<step> <ids>`.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const step = process.env.TIMBRE_STEP;
const dir = process.env.TIMBRE_DIR;
const brief = readFileSync(0, 'utf8');
if (!brief.startsWith(`Folder: ${dir}`)) process.exit(3);
if (!existsSync(process.env.TIMBRE_PROMPT)) process.exit(4);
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
