import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as md from '../src/adapters/markdown.mjs';
import * as txt from '../src/adapters/text.mjs';
import { buildProposal, decide, parseProposal } from '../src/proposal.mjs';
import { compileRules, invariants } from '../src/rules.mjs';

const POST = `---
title: front matter is not a passage
---
Before any heading.

# Hello world

First paragraph, soft
wrapped over two lines.

- one item
- two item
  continued here
1. numbered

> a quotation is not a passage

| a | table |
|---|---|

\`\`\`js
const code = 'not a passage';
\`\`\`

    indented code

## Hello world

Same heading again.
`;

test('markdown: paragraphs and list items, with section ids', () => {
  const ps = md.passages(POST);
  assert.deepEqual(
    ps.map((p) => [p.id, p.kind, p.text]),
    [
      ['top#0', 'p', 'Before any heading.'],
      ['hello-world#0', 'p', 'First paragraph, soft wrapped over two lines.'],
      ['hello-world#1', 'list', 'one item'],
      ['hello-world#2', 'list', 'two item continued here'],
      ['hello-world#3', 'list', 'numbered'],
      ['hello-world-2#0', 'p', 'Same heading again.'],
    ],
  );
  assert.equal(ps[1].before, 'Hello world');
  assert.equal(ps[1].after, 'one item');
});

test('markdown: a timbre region limits the passages, ids unchanged', () => {
  const src = `# T\n\nOne.\n\n${md.MARK}\n\nTwo.\n\n${md.END_MARK}\n\nThree.\n`;
  assert.deepEqual(md.passages(src).map((p) => [p.id, p.text]), [['t#1', 'Two.']]);
});

test('markdown: put replaces only the named passages, keeps markers and prefixes', () => {
  const ps = md.passages(POST);
  const drafts = Object.fromEntries(ps.map((p) => [p.id, p.text]));
  const r = md.put(POST, { 'hello-world#0': 'New first.', 'hello-world#2': 'New two\nlines.', 'hello-world#3': 'New numbered.' }, drafts);
  assert.deepEqual(r.done.sort(), ['hello-world#0', 'hello-world#2', 'hello-world#3']);
  assert.match(r.src, /\nNew first\.\n\n- one item\n- New two lines\.\n1\. New numbered\.\n/);
  assert.ok(r.src.startsWith('---\ntitle: front matter'));
  assert.ok(r.src.endsWith('Same heading again.\n'));
  const stale = md.put(POST, { 'top#0': 'x' }, { 'top#0': 'something else' });
  assert.deepEqual(stale.done, []);
  assert.match(stale.skipped[0], /changed since the proposal/);
});

test('text: paragraphs', () => {
  const ps = txt.passages('One\ntwo.\n\nThree.\n');
  assert.deepEqual(ps.map((p) => [p.id, p.text]), [['p#0', 'One two.'], ['p#1', 'Three.']]);
  assert.equal(txt.put('One\ntwo.\n\nThree.\n', { 'p#1': 'Four.' }, { 'p#1': 'Three.' }).src, 'One\ntwo.\n\nFour.\n');
});

test('rules: what a rewrite must keep', () => {
  const r = compileRules({ presets: ['no-dashes', 'first-person-singular'], keep: [{ name: 'cite', pattern: '\\[@[^\\]]+\\]' }], ban: [{ name: 'exclamation mark', pattern: '!' }] });
  const draft = 'I saw 3 cats [@smith] at [the site](https://example.com/2024) and said "hello there" with `code`.';
  assert.deepEqual(invariants(draft, 'At [the site](https://example.com/2024) I saw 3 cats [@smith], said "hello there" and `code`.', 'p', r), []);
  const bad = invariants(draft, 'We saw 4 cats at [a site](https://example.com/2025) — and said hello there! `other`', 'p', r);
  for (const want of ['link: dropped https://example.com/2024', 'link: added https://example.com/2025', 'code: dropped `code`', 'cite: dropped [@smith]', 'number: dropped 3', 'number: added 4', 'quotation not kept exactly', 'em or en dash added', '"we", "our" or "us" added', 'exclamation mark added'])
    assert.ok(bad.some((x) => x.startsWith(want)), `${want} in ${bad.join(' / ')}`);
  // a number inside a link target is not a number of the prose
  assert.deepEqual(invariants('See [it](https://x.org/v2).', 'Look at [it](https://x.org/v2).', 'p', compileRules()), []);
  // only what was added counts: a dash already in the draft may stay
  assert.deepEqual(invariants('A — B.', 'A — B, plainly.', 'p', r), []);
  assert.deepEqual(invariants('One.', 'One.\nTwo.', 'p', compileRules()), ['a paragraph must stay one paragraph (no line break)']);
  assert.match(invariants('Short.', 'Short, and then a great deal longer than it was before.', 'p', compileRules())[0], /longer than the draft/);
  assert.deepEqual(invariants('Short.', 'x'.repeat(80), 'p', compileRules({ builtins: { length: false } })), []);
  assert.throws(() => compileRules({ presets: ['nope'] }), /no preset "nope"/);
});

test('proposal: build, parse back, decide', () => {
  const passages = [
    { id: 'a#0', kind: 'p', text: 'Draft A.' },
    { id: 'a#1', kind: 'p', text: 'Draft B.' },
  ];
  const ok = { pass: true, checks: { 1: 'pass' }, notes: '', borderline: '', advisory: '' };
  const rounds = {
    'a#0': { 1: { rewrite: 'Rewrite A.', invariants: [], voice: ok, fact: ok } },
    'a#1': { 1: { rewrite: 'B one.', invariants: [], voice: { ...ok, pass: false, notes: 'try again' }, fact: ok }, 2: { rewrite: 'B two.', invariants: [], voice: { ...ok, advisory: 'fine' }, fact: ok } },
  };
  const b = buildProposal({ target: '/x/post.md', adapter: 'markdown', voice: '/v', date: '2026-11-06', passages, rounds, answers: { 'a#0': 'ok', 'a#1': 'My own\nwords.' } });
  assert.equal([b.ready, b.look, b.flagged].join(), '1,1,0');
  const p = parseProposal(b.text);
  assert.equal(p.target, '/x/post.md');
  assert.equal(p.adapter, 'markdown');
  const [ea, eb] = p.entries;
  assert.equal(ea.rewrite, 'Rewrite A.');
  assert.equal(eb.rewrite, 'B two.');
  assert.equal(eb.rewrite1, 'B one.');
  assert.deepEqual(decide(ea), { action: 'apply', final: 'Rewrite A.', edited: false });
  assert.deepEqual(decide(eb), { action: 'apply', final: 'My own\nwords.', edited: true });
  assert.deepEqual(decide({ ...eb, answer: 'ok 1' }), { action: 'apply', final: 'B one.', edited: false });
  assert.deepEqual(decide({ ...ea, answer: 'ok 2' }).action, 'none');
  assert.deepEqual(decide({ ...ea, answer: 'no' }), { action: 'skip' });
  assert.deepEqual(decide({ ...ea, answer: '' }), { action: 'none' });
});

test('cli: help is printed, and is not an error', () => {
  const bin = fileURLToPath(new URL('../bin/timbre.mjs', import.meta.url));
  for (const args of [[], ['help'], ['-h'], ['--help'], ['run', '--help']]) {
    const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, args.join(' '));
    assert.match(r.stdout, /^usage:/);
  }
});
