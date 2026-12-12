# timbre

<img src="assets/brand/icon-256.png" width="92" align="right" alt="timbre's mark: a neon-green neuron whose axon is a sound wave, with a cyan signal on it, on black">

timbre rewrites drafted prose so it sounds like you wrote it. It never changes what a passage says: a script and a
second reviewer hold the claims, numbers, quotations and links in place, and nothing is written into your file until
you approve, edit or refuse each passage on a local page.

It is built on [agent-neuron](https://neuron.kevinferron.com), which runs scripts, AI models and people as one network:
the writer, the checks, the two reviewers and you are steps in [one JSON file](net/timbre.network.json), and
agent-neuron's engine runs it and serves the page you answer on.

**Status: early, and it works end to end.** It rewrites Markdown and plain text, drafts a voice folder from your own
writing, and learns from your edits. It reaches a model through Claude Code, any command, or an MCP server. A direct
Anthropic API channel is planned. There is no npm package: the `timbre` on npm is a different project.

## Get it

```sh
git clone https://github.com/overfocus/agent-neuron      # beside timbre, or where you like
git clone https://github.com/overfocus/timbre && cd timbre
cd ../agent-neuron/rust-engine && cargo build --release && cd ../../timbre
node bin/timbre.mjs --help
```

timbre is plain Node (22 or later) with **no dependencies** — nothing to install. It needs the engine the repo above
builds: `agent-neuron` cloned beside timbre, its `rust-engine/target/release/neuron-engine` found automatically, or at
`$TIMBRE_ENGINE` (a folder with a built engine in it: the repo, `rust-engine/`, or the folder that holds the binary),
`$AGENT_NEURON` (the older name for a checkout), else a `neuron-engine` on your `PATH`. The engine serves the person's
page itself, opens it at the start of a run, and timbre relays the `desk: <url>` line its run prints on stderr (the
CLI opens it on macOS; `--open no` declines).

## How it works

```
passages -> writer -> invariants -> voice review -+-> retry -> writer (once)
                                 \-> fact review -+-> ready -> you (the page)
```

Each passage is its own call through an [agent-neuron](https://github.com/overfocus/agent-neuron) network. The writer
and the two reviewers batch the passages that arrive together into one model call, so a file costs about one call per
step. The invariants are a script, run before any model reviews the rewrite. A rewrite that fails the script or either
reviewer goes back to the writer once with the notes. A passage reaches the page as soon as its own checks are done.

## Use

Needs [Claude Code](https://claude.com/claude-code) signed in (or any model channel the config names — `command` or
MCP servers), and the voice folder's first line of truth: its guide. Run timbre as `node bin/timbre.mjs` (or `npm
link` it as `timbre`):

```sh
node bin/timbre.mjs init samples/*.md --voice ~/.timbre/me   # once: a voice folder drafted from your own writing, a draft to correct
node bin/timbre.mjs passages post.md            # what would be rewritten, with ids
node bin/timbre.mjs run post.md --voice ~/.timbre/me          # the page opens as passages clear their checks; ends in post.timbre.md
node bin/timbre.mjs apply post.timbre.md        # writes what you approved or edited, backs up first, logs to the voice folder
node bin/timbre.mjs guide --voice ~/.timbre/me  # what the guide says now, what it has learned included
```

To see the whole pipeline without setting a voice folder up first, the demo runs one invented file with the writer on
Claude Code and the reviewers through an MCP server that fronts Claude — a real run's figures and proposal, all on
invented text:

```sh
node demo/run-over-mcp.mjs
```

`timbre run --only <id,id>` takes some passages; a `<!-- timbre -->` comment in a Markdown file limits the run to what
follows it (up to `<!-- /timbre -->`). Answers you did not give on the page can be written on the proposal's
`Answer:` lines: `ok`, `ok 1` or `ok 2` (a round), `no`, or your own text.

## Init: the voice folder, drafted from your samples

```sh
node bin/timbre.mjs init samples/*.md --voice ~/.timbre/me
```

One run of it: timbre reads each sample file, copies it into `samples/` (copies, not links: the folder must stand
alone when the originals move), and makes ONE model call with the samples' texts as its input. The reply is drafted
into `guide.md` — the traits, a numbered checklist (its musts marked), the guardrails — and a starting `rules.json`,
checked by the same shape the run reads. `feedback.jsonl` and `backups/` are created empty, and no `config.json` is
written: which channel a run uses stays yours to set.

The guide is a draft, and the first line inside it says so plainly: correct it before the first run, because its
checklist is what the voice reviewer scores every rewrite against.

The channel the draft goes through is `--through` — a models object exactly like a config's `"models"`, inline or as
a file:

```sh
node bin/timbre.mjs init samples/*.md --through '{"default": {"use": "command", "command": ["my-model", "--json"]}}'
node bin/timbre.mjs init samples/*.md --through models.json
```

Without it, the call goes through Claude Code as signed in (`{"default": {"use": "claude-code"}}`). `mcp` works the
same as in a config. timbre refuses to run when it can refuse: a voice folder that already has `guide.md` (correct
that one, or pass `--voice` for a new folder), a sample it cannot read, and a `--through` with a channel or shape the
config checks would refuse. A refused or failed init leaves no voice folder behind.

## Guide: what the voice folder says

```sh
node bin/timbre.mjs guide --voice ~/.timbre/me
```

Prints the voice folder's `guide.md` — the draft you corrected, and, when learning is on, the section that has
learned from your edits.

## Learning from your edits

Learning is opt-in, and by config: an apply with a `learn` model entry in the voice folder's config learns from the
passages you edited; without the entry it does nothing, since each edited passage burns a model call.

```json
{ "models": { "default": { "use": "claude-code", "model": "sonnet" }, "learn": { "use": "claude-code" } } }
```

After a successful apply, one model call per edited passage words a candidate rule from the writer's own edited text:
the rewrite you were shown, and what you kept instead. The call carries only that passage's before and after — never
the file, the guide or the samples. Each candidate lands in the guide's `## Learned from edits`, and every apply
re-checks the section: the same wording seen a second time (punctuation and case aside) is promoted to a rule, the
two candidates gone; a wording seen again later joins its rule's sources — the rule line says where and when each
sighting came from. A wording call that fails or answers the wrong shape is a note on the apply's output, never a
reason to undo it.

## The voice folder

`--voice <dir>`, else `$TIMBRE_VOICE`, else `~/.timbre/default`. It stays on your machine; only the model call leaves it.

| File | What it is |
|---|---|
| `guide.md` | Your voice: its traits, and a numbered **checklist** the voice reviewer scores every rewrite against. Mark a check "(must)" to make it decide the verdict. Written once by `timbre init` (its first line says it is a draft to correct). `apply` learns into it: under `## Learned from edits`, a candidate rule per edit, and a rule once the same wording has been seen twice. |
| `samples/` | Your own writing, copied here by `timbre init` (or dropped in yourself): read for patterns, never quoted back or written into your files. |
| `rules.json` | The script's rules (`src/rules.mjs`): built-ins on or off, `presets` (`no-dashes`, `first-person-singular`), `keep` tokens, `ban` patterns. Started by `timbre init`; optional. |
| `config.json` | `models`: per step (`default`, `writer`, `voice`, `fact`, `learn`) `{ "use": "claude-code", "model": "sonnet" }`, `{ "use": "command", "command": [...] }`, or `{ "use": "mcp", "servers": [{ "name", "command", "tool" }] }` (up to n MCP servers, tried in order until one answers; a shared `servers` map and per-step `tool`; `docs/models-mcp.md`); `learn` is the wording step learning runs when it is there, and skips when it is not; `check`: a command `apply` runs after writing (a failure puts the file back). Optional. |
| `feedback.jsonl` | Written by `apply`: every draft, rewrite and final, with the outcome. |
| `backups/` | Written by `apply`: the file as it was. |

A `command` model gets the step's folder (`TIMBRE_DIR`), its prompt file (`TIMBRE_PROMPT`, one of `prompts/`) and a
brief on stdin, and writes its JSON file into the folder, as `test/stub-model.mjs` does.

## Develop

`npm test` runs the adapters, the rules and proposal tests, `timbre init` and the learning with stub channels, and the
whole network end to end with a stub model and a scripted person (no model, no network). The engine is the built
`neuron-engine` binary: the end-to-end runs skip when it is not built (build it, or set `TIMBRE_ENGINE`).

## Licence

Apache-2.0. Brought to you by [kevinferron.com](https://kevinferron.com).
