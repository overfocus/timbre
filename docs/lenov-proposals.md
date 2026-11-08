# The lenov proposals bridge (proposed)

**Status: built (2026-11-07): the adapter, the fixture and the tests are in (see "What was built"); trying it on a
real proposal is what still waits on Kevin.** An experiment to run after steps
2-4 of `docs/DESIGN.md`, not before: it needs a pluggable model (step 2), and
its point is the guide as data, which step 3's `timbre init` already makes
true.

## What it is

lenov's edit proposals (`Proposals/edits/<id>-<slug>.md`) are prose rewrites
waiting for the author's call — the same shape a file before timbre is in. The
bridge is an input adapter: a `lenov` adapter (or two commands in the voice
folder's config) reads one edit's hunks — `scene`, `current`, `proposed`, `why` —
as passages (`kind: edit hunk`, the proposal's `level` on each), and the author's
answers go back into the proposal's `proposed` lines. The hunk id is the
passage's key, so a re-run after the vault moves replaces the stale ones, and
the page's draft/proposal diff shows `current` against `proposed`, which is
exactly agent-neuron's Appendix D convention.

What stays out: the vault. lenov's own rules put text into `Manuscript/` only
through `lenov accept`, on the author's say; timbre never calls it. `timbre
apply` writes the proposal file it was given (backup first, logged), and the
optional `check` command in `config.json` runs `lenov check <vault>` after —
a failure puts the file back, which is how a rewrite that breaks a quote is
caught before anyone accepts.

What this exercises: the claim under it is "the guide is data". Same writer,
invariants script, two reviewers, retry and page; a fiction voice guide
instead of a blog one. If the reviewers are useful on someone's second
work, timbre's core holds; if not, that boundary is now measured.

## What the invariants gain

One rule for free: an evidence quote the hunk's `current` sits in must still be
in the scene after the rewrite. lenov catches a removed quote at `lenov accept`
time and refuses; the proposal stage catches it earlier, on every answer to
every hunk, with the reason on the page before the author approves anything.
The scene's quotes come with the passage (the adapter reads them from the
vault's model), so they are keep tokens the script already knows how to hold.

## Why not now, and what it costs

Steps 2-4 first. Cost once built: the batch sizes are new (hunks are smaller
than paragraphs, often one), so the batched model calls cost more per prose
than timbre's file runs — worth measuring once, then deciding. Staleness is
handled but real: a vault change between when the edit was written and the run
makes `current` stale; lenov already marks that, and timbre's backup/restore
protects behind it.

## The fixture

An invented book and an invented edit, as lenov's `examples/harbor-one` is:
hunk ids e0001/e0002, two scenes, one quote to keep. No real manuscript. The
stub model stands in for both reviews, as today's tests do.

## What was built

- **`--adapter lenov`** (`src/adapters/lenov.mjs`), on a vault's
  `Proposals/edits/<id>-<slug>.md`: one text hunk (with `current` and
  `proposed`) is one passage — `kind: 'edit hunk'`, the edit's `level` on it,
  with `scene`, `why` and lenov's suggested `proposed` riding. The draft is
  the hunk's `current`, so the page's draft/proposal diff is lenov's diff
  verbatim. A developmental hunk (only `scene` and `why`; lenov refuses to
  accept an edit that has one) is no passage: the note stays the author's.
- **The hunk id is the passage's key**: `<edit id>#<n>`, n from 1 across the
  hunks as lenov check numbers them. A re-run after the vault moves resolves
  the same keys, so the stale work is replaced, and apply's drift guard (the
  same one every adapter has) protects each answer against the hunk's own
  `current`.
- **The scene's quotes ride the passage as `keep` tokens**: every front-matter
  quote of the hunk's scene (evidence, bonds, threads, turns, knowledge,
  when — the quotes lenov checks) that the hunk's `current` holds, so a
  rewrite that would drop the evidence fails the invariants before the page
  (net's `invariants.mjs` merges a passage's `keep` into the rules file's).
  The scenes come from the vault around the proposal: the adapter walks up to
  the folder holding `lenov.yaml` and reads `Manuscript/*.md`.
- **apply is unchanged** (`timbre apply <proposal>`): it writes the answers
  into the hunk's `proposed:` lines (one line, YAML-quoted where the plain
  scalar would not read back), backs the edit file up in the voice folder,
  and the voice folder's optional `check` command (`lenov check <vault>`)
  runs after — a failure restores the file. The value timbre never touches
  the vault is kept: no `lenov accept`, no writes outside the proposal file.
- **The run's proposal needs `--out`** outside the vault: a `Proposals/`
  folder loads every .md in lenov's check.
- **The fixture**: `test/fixtures/lenov-vault`, an invented vault
  (`canal-one`, two `Manuscript/` scenes, one evidence quote sitting in the
  first hunk's `current`) and the invented edit `e0001-the-second-boat.md`.
  **The tests**: `test/lenov.test.mjs` — hunks as passages with their keeps, a
  developmental hunk skipped, `put` with its drift guard and quoting, the
  quote-dropping rewrite failing the invariants, and the whole network on the
  fixture with the stub model and a scripted person: run, apply against the
  config's check and a failing one, the drift skip, and a re-run after the
  vault moved (same hunk keys).
