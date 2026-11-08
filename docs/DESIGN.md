# timbre: design note (2026-11-06)

**Status: accepted (Kevin, 2026-11-06).** Step 1 is built (2026-11-06), the MCP model channels with it (2026-11-07,
`docs/models-mcp.md`), and steps 3 and 4 — `timbre init` and the learning after apply — are built (2026-11-07). Step 2
(the Anthropic API model) and step 5 (the kit wrapper) are next.

## What it is

timbre rewrites drafted prose so it sounds like you wrote it, and gets better at it from every change you make. It
never changes what a passage says: a script and a second reviewer hold the claims, numbers, quotes and links in place,
and nothing is written into your file until you approve, edit or refuse each passage on a local page.

It is for anyone whose drafts are not yet in their own voice: their own first drafts, or drafts an AI wrote for them.

## Decided (Kevin, 2026-11-06)

| # | Question | Decision |
|---|---|---|
| 1 | How it reaches a model | **Pluggable, two built in.** Each model step is a command; timbre ships with Claude Code (`claude -p`) and the Anthropic API, and anyone can add another. |
| 2 | Where a new user starts | **From samples, then learn.** `timbre init` drafts a voice guide from a folder of the user's own writing, for them to edit; every edit they make on the page refines it. |
| 3 | Where it lives | **Its own repo, private until a stranger could use it end to end**, then public (Apache-2.0, as rigswig; agent-neuron is MIT). |
| 4 | Its look | **kevinferron.com's**, as rigswig and agent-neuron: black, neon green and cyan, Josefin Sans and Pixelify Sans, "brought to you by kevinferron.com". |
| 5 | Its name | **timbre**: the quality that makes one voice recognisable among others. |

## Where it comes from

It is the voice review Kevin has used on his own site since 2026-11-02 (agent-kit's `/content:voice` and `voice net`),
with what is his taken out. That pipeline already does the hard parts: a writer, a deterministic invariants script, two
independent reviewers (voice and facts), one retry on their notes, the person, apply, and learning rules from edits.
Since agent-neuron decision 0008 it runs as an agent-neuron network, its writer and reviewers batched over the passages
that arrive together, with the person on the engine's people page.

What is Kevin's today, and what each becomes:

| Today (Kevin's) | In timbre |
|---|---|
| TypeScript data blocks flagged `connective: true` | **Adapters.** Markdown and plain text built in; Kevin's block format stays in his kit as an adapter. |
| His handwritten guide in his vault | **A voice folder per user** (`timbre init` drafts its guide), outside any repo by default. |
| Invariants mixing general rules with his (no "we", no price, no dash, `[@cite]`, `[[link]]`) | **A rules file**: general rules built in, his as one preset. |
| Agents whose prompts name him, run as Claude Code plugin agents | **Prompt files** shipped with timbre, about "the writer", run by a model command. |
| A proposal in his vault, applied by the kit | **A proposal beside the file** (or in the voice folder), applied by `timbre apply`. |
| The rule wording learned from an edit, written by the session | **A model step** that words the rule, the same promotion on a second sighting. |

## How it works

```
timbre init ~/writing/*.md          # once: a voice folder with a drafted guide.md to edit
timbre run post.md                  # the network; the page opens as passages clear their checks
timbre apply post.timbre.md         # write what you approved or edited; log it; learn from your edits
```

`timbre run` is an agent-neuron network, one call per passage (its own trace, key, retry and page item):

```
passages -> writer -> invariants -> voice review -+-> retry -> writer (once)
                                 \-> fact review -+-> ready -> you (the page)
```

- **Writer, voice review, fact review** are level-1 neurons that batch the calls arriving together into one model call,
  so a file costs about one call per step.
- **Invariants** is a script, before any model sees the rewrite: what the rules file says must survive (numbers,
  quotes, links, tokens, a length limit, banned words or forms).
- **Retry**: a rewrite that fails the script or either reviewer goes back to the writer once with the notes.
- **You**: Approve, Edit or No on the page (the engine's own — the Rust engine binary serves it per Appendix D, and
  opens it when the run plants). Your answers are kept with their questions by the host (agent-neuron decision 0008,
  finding 1): the desk's state carries each ask with its payload, and every accepted answer lands as one line on the
  run's stderr; they end in the proposal.
- **Apply** writes only what you approved or edited, keeps a backup, runs an optional check command and restores the
  file if it fails, then logs draft, rewrite and final to the voice folder's feedback. When the config has a `learn`
  model entry, one model call per edited passage words a candidate rule from the writer's own edited text (only that
  passage's before and after travel), the candidate lands in the guide's `## Learned from edits`, and the same wording
  seen a second time becomes a rule; without the entry, none of it runs.

### Inputs (adapters)

An adapter turns a file into passages (`id`, `kind`, `text`, the neighbours for context) and puts finals back:

- **Markdown**: paragraphs and list items; headings, code, front matter and quotations are never passages. Which
  passages: all, those after a `<!-- timbre -->` marker, or `--only id,id`.
- **Plain text**: paragraphs.
- **Kevin's data blocks**: in his kit, not in timbre.

### The voice folder

```
~/.timbre/<voice>/       (or any path; never inside a repo unless the user puts it there)
  guide.md               traits, the checklist the reviewers score, guardrails, "Learned from edits"
  samples/               copies of, or links to, the writing it learned from
  rules.json             the invariants: built-ins on or off, banned patterns, tokens to keep
  feedback.jsonl         every draft, rewrite and final, with the outcome
```

`timbre init` reads the samples and drafts `guide.md` and a starting `rules.json`, then says plainly that the guide is
a draft for the user to correct: it is the contract the reviewers score against.

### Models

A model step is a command that gets a run folder and a prompt file and writes its JSON there, as the agents do now.
Built in:

- **claude-code**: `claude -p` with timbre's prompt as the system prompt, tools limited to reading the run and voice
  folders and writing the run folder.
- **anthropic**: the Messages API with `ANTHROPIC_API_KEY`; the run folder's files go in the request, the JSON comes
  back in the reply. No Claude Code needed.

Anything else is a command in the voice folder's config (`model: ["my-model", "--json"]`). A step may name its own
model (the reviewers on a smaller one).

### Privacy

The samples, guide, feedback and proposals stay on the user's machine. The only thing that leaves it is the model call,
to the provider the user chose. No telemetry. The page binds 127.0.0.1 behind a token (agent-neuron's gate).

## Kevin's kit afterwards

`/content:voice` becomes a thin wrapper, as the harness plugin is around rigswig: his data-block adapter, his rules as a
preset, his vault as the voice folder, his checks. His proposals and feedback keep working: the formats are the same.

## Order of work

1. **Skeleton** (done 2026-11-06): the repo, the CLI, the Markdown adapter, the rules file with the general rules, the network and its
   neurons ported from the kit with neutral prompts, the claude-code model. Tests with a stub model, as the kit's.
2. **The Anthropic API model.**
3. **`timbre init`** (done 2026-11-07): a guide drafted from samples. The samples are copied into `<voice>/samples/`
   (not links: the folder stands alone), one model call drafts `guide.md` — its first line says plainly it is a draft
   to correct — and a starting `rules.json`, validated by the shape the run reads. The channel is `--through`, a
   models object inline or as a file (`claude-code` signed in by default), checked like a voice folder's config; init
   refuses a folder that already has a guide, an unreadable sample, and leaves nothing behind on a failure. `timbre
   guide` prints the guide.
4. **Learning** (done 2026-11-07): the model step that words a rule from an edit; promotion; `timbre guide` to show
   what it learned. One call per edited passage through an optional `learn` model entry (skipped without it), the
   candidates land in the guide's `## Learned from edits` with their source and date, and the section is re-checked on
   every apply: a wording seen twice (punctuation and case aside) becomes one rule line, the candidates gone.
5. **Kevin's kit as a wrapper** (his adapter and preset), run on one of his real files beside the kit's own.
6. **The README, a demo with an invented writer, the page's look**; then a stranger's run end to end, and public.

## Open questions

- **Where agent-neuron ships to strangers** (changed meaning, 2026-11-07): timbre no longer depends on
  agent-neuron-as-a-Node-package — the engine is the Rust engine binary (`rust-engine/target/release/neuron-engine`),
  and timbre's install story is "clone agent-neuron, `cargo build --release`", `TIMBRE_ENGINE`, or `neuron-engine` on
  the PATH. Whether agent-neuron ever publishes to npm now matters for the TypeScript *reference* engine's users only;
  what a stranger needs from timbre is a way to fetch or install a built engine binary (a release download, or a
  published wrapper crate). Kevin's call, as agent-neuron keeps its `dist/` uncommitted and v0.0.0 off npm.
- **The npm name `timbre`** is likely taken; the package may need a scope.
- **Apply in place or proposal first**: the kit writes a proposal and applies it as a second step. timbre keeps both
  (`run` ends in a proposal; `run --apply` writes at the end), unless Kevin prefers one.
- **How strict the reviewers are**: the side-by-side (decision 0008) found one-passage-at-a-time reviews noisy. The
  batched version is the default; whether its notes are useful enough is the first real file's question.

A later experiment, not in this order of work: lenov's edit proposals through timbre's network, with the guide as
the tested claim (`docs/lenov-proposals.md`, proposed 2026-11-07).
