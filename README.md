# timbre

timbre rewrites drafted prose so it sounds like you wrote it. It never changes what a passage says: a script and a
second reviewer hold the claims, numbers, quotations and links in place, and nothing is written into your file until
you approve, edit or refuse each passage on a local page.

**Status: private, being built.** Step 1 of `docs/DESIGN.md` (the run, the page, apply, Markdown and plain text,
Claude Code as the model) works. `timbre init`, the Anthropic API model and learning from your edits come next.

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

Needs Node 22 or later, [Claude Code](https://claude.com/claude-code) signed in, and agent-neuron's engine (not on npm
yet): clone it beside timbre, or anywhere and set `TIMBRE_ENGINE` to it, then `npm install && npm run build` there.

```sh
timbre passages post.md            # what would be rewritten, with ids
timbre run post.md                 # the page opens as passages clear their checks; ends in post.timbre.md
timbre apply post.timbre.md        # writes what you approved or edited, backs up first, logs to the voice folder
```

`timbre run --only <id,id>` takes some passages; a `<!-- timbre -->` comment in a Markdown file limits the run to what
follows it (up to `<!-- /timbre -->`). Answers you did not give on the page can be written on the proposal's
`Answer:` lines: `ok`, `ok 1` or `ok 2` (a round), `no`, or your own text.

## The voice folder

`--voice <dir>`, else `$TIMBRE_VOICE`, else `~/.timbre/default`. It stays on your machine; only the model call leaves it.

| File | What it is |
|---|---|
| `guide.md` | Your voice: its traits, and a numbered **checklist** the voice reviewer scores every rewrite against. Mark a check "(must)" to make it decide the verdict. |
| `samples/` | Your own writing, read for patterns, never copied. |
| `rules.json` | The script's rules (`src/rules.mjs`): built-ins on or off, `presets` (`no-dashes`, `first-person-singular`), `keep` tokens, `ban` patterns. Optional. |
| `config.json` | `models`: per step (`default`, `writer`, `voice`, `fact`) `{ "use": "claude-code", "model": "sonnet" }`, `{ "use": "command", "command": [...] }`, or `{ "use": "mcp", "servers": [{ "name", "command", "tool" }] }` (up to n MCP servers, tried in order until one answers; a shared `servers` map and per-step `tool`; `docs/models-mcp.md`); `check`: a command `apply` runs after writing (a failure puts the file back). Optional. |
| `feedback.jsonl` | Written by `apply`: every draft, rewrite and final, with the outcome. |
| `backups/` | Written by `apply`: the file as it was. |

A `command` model gets the step's folder (`TIMBRE_DIR`), its prompt file (`TIMBRE_PROMPT`, one of `prompts/`) and a
brief on stdin, and writes its JSON file into the folder, as `test/stub-model.mjs` does.

## Develop

`npm test` runs the adapters, rules and proposal tests, and the whole network end to end with a stub model and a
scripted person (no model, no network).

## Licence

Apache-2.0. Brought to you by [kevinferron.com](https://kevinferron.com).
