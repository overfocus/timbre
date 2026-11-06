// The ready neuron: a rewrite that passed the script and both reviewers, or any round-2 one (it does not go back
// again), goes to the page in agent-neuron's draft/proposal convention (SPEC Appendix D), with a title and the checks
// as notes. Quiet for a failing round-1 rewrite: retry has it.
import { judge, roundLines, statusOf } from '../../src/proposal.mjs';
import { answer, readInput } from './lib.mjs';
import { verdicts } from './verdicts.mjs';

const v = verdicts(readInput());
if (v.round === 1 && !v.pass) process.exit(0);
const j = judge({ text: v.rewrite, round: v.round }, v.invariants, v.voice, v.fact);
const status = statusOf(j);
answer({
  title: `${v.passage.id} · ${status}${v.round > 1 ? ' · rewritten once after notes' : ''}`,
  draft: v.passage.text,
  proposal: v.rewrite,
  notes: [...(j.why.length ? [`Flagged: ${j.why.join(' | ')}`] : []), ...roundLines(j)],
  id: v.passage.id,
  round: v.round,
  status,
});
