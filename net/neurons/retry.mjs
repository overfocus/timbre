// The retry neuron: when a round-1 rewrite failed the script or either reviewer, send the passage back to the writer
// once, with every note. Quiet otherwise; a round-2 rewrite never comes back here twice, and
// the writer's maxHops refuses a third round besides.
import { answer, readInput } from './lib.mjs';
import { verdicts } from './verdicts.mjs';

const v = verdicts(readInput());
if (v.round === 1 && !v.pass) {
  const notes = [...v.invariants.map((x) => `invariants: ${x}`)];
  if (!v.invariants.length) {
    if (!v.voice.pass) notes.push(`voice reviewer: ${v.voice.notes}`);
    if (!v.fact.pass) notes.push(`fact reviewer: ${v.fact.notes}`);
  }
  answer({ passage: v.passage, round: 2, rewrite: v.rewrite, notes });
}
