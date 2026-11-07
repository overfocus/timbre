# Timbre's model calls over MCP

**Status: accepted (Kevin, 2026-11-07).** Built on `feat/mcp-models`. What
this note does: it turned "the `send to claude` command sends to n MCP
servers" into a contract, a config shape, a lifecycle and a test plan. Where
it came from: agent-neuron's engine grew an MCP surface in M3
(`neuron-engine mcp`), and the kit's harnesses all speak MCP; timbre's model
layer is the last hardcoded channel in the family.

## The decisions (Kevin, 2026-11-07)

| # | Question (the proposal's wording) | Decision |
|---|---|---|
| 1 | Failover by list order, first answer wins? | **Yes, ordered failover.** The list order is the priority; no load sharing. |
| 2 | The reply is the step's output object itself (timbre writes the file), not a pointer to a server-written file? | **Yes.** No server touches a run folder; the brief and the files travel as the call's arguments. |
| 3 | Which uses may name servers for more than one step? | **Any step may;** a shared `servers` map keeps spawn commands in one place, and the tool name rides in each server entry (a step may override it per step). |

One change from the proposal while building it: the watchdog is a
**no-output** watchdog with a saner default of 30 s (a model call behind a
server can be silent for a while and be perfectly alive), per-server
`ms` to override; the proposal's sentence said 5 s.

## The item

A model step (`writer`, `voice`, `fact`) is called through MCP servers
instead of (or beside) the two current channels. The voice folder's config
names up to n servers per step; a step's call goes out to them in order
until one answers. Nothing else changes: the brief, the batching, the run
folders, the proposal and the page are as they are.

## Where the change lives

One function: `model()` in `net/neurons/lib.mjs` (with `commandFor`
gaining a third shape, and the config check in `src/voice.mjs` accepting the
new kind). timbre gains one new file: `net/neurons/mcp.mjs`, a small
hand-rolled MCP client — `initialize`, `tools/list`, `tools/call` over
newline-delimited JSON-RPC 2.0 on stdio, ~150 lines, no dependency
(the repo has none, and the engine's Rust side set the precedent). The
`claude-code` and `command` uses stay exactly as they are.

## The contract: a model server answers JSON

An MCP model server is any server that exposes **one tool that takes the
step in and answers one JSON object out**. timbre does not give servers
access to its run folders; it carries the folder to them:

- **Call** `tools/call` on the server's configured tool with:
  `{ system_prompt: <the prompt file's text>, brief: <the stdin brief>,
  files: { "passages.json": ..., "rewrites.json": ... },
  voice: { guide: { path, text }, samples: [{ path, text }] } }` — `files` holds
  every file the step's folder owes the model (the reviewers get
  `rewrites.json` beside `passages.json`; the writer does not), and `voice`
  carries the guide's and samples' **contents**, read locally, because a
  model behind MCP cannot read files and the step's prompt asks it to score
  against the guide. The chosen model call is the only place those
  contents go; a sample that cannot be read rides as `{ path, unreadable }`.
- **Reply** the server returns the step's output object — `rewrites.json`'s
  shape for the writer, a reviews file's object for a reviewer — plus
  optional `cost_usd` and the tool text may carry `usage`. timbre validates
  the object (the stub-model shapes are the schema: ids present, the fields
  a step owes), **writes the file itself** into the step's folder, and logs
  the row to `costs.jsonl` with the server's name and `usd`.
- **Server-side files:** deliberately not part of the contract. A server
  whose model wants tools (a coding harness) can be wrapped by three lines
  so that its `answer` tool calls its own harness with the prompt — that
  keeps N servers of the same shape, which is the point.

Why this contract: it makes **any** model-provider MCP server usable (the
n of "n servers" is not restricted to harnesses), it keeps `model()'s one
code path, and the file-writing stays on timbre's side where the validation
and the proposal already live. The cost is the `claude-code` channel's
file-tools freedom: an MCP step's model reads its files through the
arguments and cannot glob the folder — the prompts already say exactly
which files a step reads, so this loses nothing timbre relies on today.

## The config shape

```json
{ "models": {
    "writer":       { "use": "mcp", "tool": "answer",
                      "servers": [{ "name": "sonnet-a", "command": ["node", "srv.mjs"] },
                                  { "name": "hermes",  "command": ["hermes", "mcp-serve"] }] },
    "voice":        { "use": "mcp", "server": "one", "tool": "complete" },
    "default":      { "use": "claude-code", "model": "sonnet" } } }
```

- `use: "mcp"` on a step; `servers` (ordered, failover in list order) or
  one `server: "<name>"` by a shared `servers` map keyed in the same file —
  whichever reads better in a real voice folder, decided by use.
- A server is `{ name, command }` (a stdio server: timbre spawns it per
  call), with `tool` naming the tool to call (default `answer`).
- The `command` and `claude-code` uses are unchanged, and a step may name
  any of the three kinds.

## Lifecycle and failure

- **Spawn per call** (the batching keeps a file at one call per step, the
  same rate `claude -p` pays). Handshake per spawn: `initialize`, wait for
  the client's `notifications/initialized`, `tools/list` (error if the
  configured tool is not offered), `tools/call`, then EOF stdin.
- **Failover**: the servers are tried in list order; a spawn failure, a
  handshake failure, a missing tool, a 5 s stall on the call
  (configurable `ms`), or an unparseable reply moves to the next server.
  The last failure is what the step throws with, so a run's error names the
  server that actually failed last, and `costs.jsonl` records every attempt
  (`{ step, use: "mcp", server, ok }`).
- **Stdin brief:** today the brief rides the child's stdin. In the MCP
  contract the brief is a `brief` argument of the call; the spawn's stdin
  carries nothing (it is the MCP channel's).

## Decisions wanted (three)

| # | Question | My recommendation |
|---|---|---|
| 1 | Failover by list order, first answer wins? | Yes. Random and per-call round-robin are options only if a maintainer wants load sharing between two live servers; ordered failover is what a voice folder's list reads as. |
| 2 | The reply must be the step's output object itself (timbre writes the file), not a pointer to a server-written file? | Yes, as decided above. A `files_out` shape (the server writes and returns paths) would hand the run's folders to servers — timbre's privacy rule says a voice folder's contents never go anywhere but the chosen model call, and arguments are the tightest form of that. |
| 3 | Which uses may name servers for more than one step? | Any step may; the shared map exists so a maintainer does not repeat spawn commands. Per-step `tool` stays in the server entry, since a server that serves writer-vs-reviewer differences would need it. |

## Tests (the shapes they pin)

With stub servers in `test/` (tiny Node MCP servers, as `stub-model.mjs` is
a stub channel): a working server answers and timbre writes the step's file
and the cost row; a server that fails the handshake is skipped to the next
server (failover order pinned); a server that stalls past its `ms`; a
server whose reply fails the step's object check (the run errors, naming
the server); the config check in `src/voice.mjs` accepts `mcp` with
`server(s)` and rejects the malformed forms; the `claude-code` and
`command` paths re-run unchanged through the same run test.

## What is not in this item

- `timbre init`, learning, and the kit wrapper (steps 3-5 of the order of
  work) are untouched by it.
- HTTP/SSE transports for MCP servers: stdio only in this item, noted in
  the README when it lands.
- agent-neuron's own MCP server is **not** one of timbre's model servers:
  it exposes `check`/`run` (protocol surfaces), not a model. The two MCP
  surfaces exist for different jobs, and the point of this item is that
  timbre's n can be anyone else's servers.
