// The invariants neuron: the rules file's checks on one rewrite (src/rules.mjs). It always answers, with the failures
// (empty is a pass), so the reviewers and the joins downstream see the same thing whatever the result.
import path from 'node:path';
import { loadRules, invariants } from '../../src/rules.mjs';
import { answer, header, readInput, results, writeJson } from './lib.mjs';

const input = readInput();
const found = invariants(input.passage.text, input.rewrite, input.passage.kind, loadRules(header().rules));
writeJson(path.join(results(input.passage.id, input.round), 'invariants.json'), found);
answer({ ...input, invariants: found });
