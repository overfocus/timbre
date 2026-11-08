// The invariants neuron: the rules file's checks on one rewrite (src/rules.mjs). It always answers, with the failures
// (empty is a pass), so the reviewers and the joins downstream see the same thing whatever the result. A passage may
// carry `keep` of its own (the lenov bridge's scene quotes, src/adapters/lenov.mjs): those ride the rules file's.
import path from 'node:path';
import { keepList, loadRules, invariants } from '../../src/rules.mjs';
import { answer, header, readInput, results, writeJson } from './lib.mjs';

const input = readInput();
const rules = loadRules(header().rules);
const keep = [...rules.keep, ...keepList(input.passage.keep)];
const found = invariants(input.passage.text, input.rewrite, input.passage.kind, { ...rules, keep });
writeJson(path.join(results(input.passage.id, input.round), 'invariants.json'), found);
answer({ ...input, invariants: found });
