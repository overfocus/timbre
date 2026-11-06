// What ready and retry share: the two verdicts of one round, from a threshold-2 input (agent-neuron SPEC 3.1:
// { payload, inputs }), one from each reviewer on the same rewrite.
import { fail } from './lib.mjs';

export function verdicts(input) {
  const ins = input?.inputs ?? [];
  const voice = ins.find((x) => x.who === 'voice');
  const fact = ins.find((x) => x.who === 'fact');
  if (!voice || !fact) fail('expected one verdict from each reviewer');
  if (voice.round !== fact.round || voice.rewrite !== fact.rewrite) fail(`the two verdicts are on different rewrites of ${voice.passage.id}`);
  const { passage, round, rewrite, invariants } = voice;
  const pass = !invariants.length && voice.review.pass && fact.review.pass;
  return { passage, round, rewrite, invariants, voice: voice.review, fact: fact.review, pass };
}
