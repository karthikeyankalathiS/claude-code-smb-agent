# File Analysis Agent — Claude Code CLI Service

Answers questions about a construction project's document archive, live over SMB, by
handing each question off to a **Claude Code CLI process acting as an autonomous
coworker** — not the Anthropic API, not a hand-rolled agent loop.

## Architecture

```
 HTTP client            server.js (Express, ~100 LOC)          SMB mount
 ───────────           ─────────────────────────────          ──────────────
 POST /query   ─────▶  spawn("claude", [...])          ─────▶  /…/smb-poc/mnt
 { question,           --model claude-opus-4-8                 Bidding/
   folder }             --add-dir <mount>                       RFIs/
                        --allowedTools Read,Glob,Grep            Submittals/
                        -p "<generated prompt>"                  ...
                              │
                              │ the "coworker": a fresh, sandboxed
                              │ Claude Code process that explores the
                              │ mount itself (Glob/Grep to find files,
                              │ Read to inspect them) and reasons over
                              │ what it finds — no file index, no
                              │ vector store, no SMB client library
                              ▼
 { "answer": "..." } ◀─────  stdout, captured whole and returned as JSON
```

The HTTP layer does two things and nothing else: build a prompt, spawn a process. All
reasoning, file discovery, and citation happens inside the `claude` subprocess.

## Request flow

1. Client `POST /query` with `{ "question": "...", "folder": "RFIs" }` (`folder` optional).
2. `buildPrompt()` describes the mount path (scoped to `folder` if given) and the archive's
   top-level folders, and asks the coworker to prefer matching by filename before reading
   file content, and to cite the paths it used.
3. `askClaudeCode()` spawns `claude --model <model> --add-dir <mount> --allowedTools
   Read,Glob,Grep -p "<prompt>"` with stdin closed (`ignore`) so the CLI never blocks
   waiting for piped input.
4. The coworker process globs/greps/reads the SMB mount on its own, then prints its final
   answer to stdout.
5. The server captures stdout verbatim and returns `{ "answer": "<stdout>" }`. No parsing
   of tool calls, no intermediate steps surfaced.

## Setup & run

```bash
npm install
node server.js
```

Env vars (all optional, see defaults in `server.js`):

| Var                  | Default                          | Meaning                                |
|----------------------|-----------------------------------|-----------------------------------------|
| `PORT`               | `3200`                            | HTTP port                               |
| `WORKDIR`            | `/Users/karthi/smb-poc/mnt`       | SMB mount root                          |
| `CLAUDE_MODEL`       | `claude-opus-4-8`                 | Model passed to the CLI                 |
| `CLAUDE_TIMEOUT_MS`  | `120000`                          | Kill the child process after this long  |

```bash
curl -X POST http://localhost:3200/query -H 'Content-Type: application/json' \
  -d '{"question": "What RFIs are there about footings?", "folder": "RFIs"}'
```

Or skip the server entirely and ask from the shell directly:

```bash
./ask.sh "What RFIs are there about footings?"
```

Auth note: this uses your existing Claude Pro/subscription login for the `claude` CLI —
no `ANTHROPIC_API_KEY`, no per-token billing, no Anthropic Console setup.

## Advantages

- **No API key, no billing.** Rides the Claude Pro/subscription session already logged
  into the CLI — nothing to provision, meter, or rate-limit against a credit balance.
- **Minimal code surface.** No SMB client library, no file indexer, no vector store, no
  hand-rolled agent loop — the whole service is a prompt builder and a `spawn()` call.
- **Sandboxing is declarative.** `--allowedTools Read,Glob,Grep` is enforced by the CLI
  itself; the app never has to implement its own read-only guardrail.
- **Self-directed file discovery.** The coworker finds its own evidence via Glob/Grep
  instead of the server maintaining an index that can drift from the live share.
- **Stateless per request.** Every call is an isolated child process — no shared memory,
  no session leakage between requests, trivially safe to run many in parallel (up to
  machine capacity).
- **Answers are traceable.** The prompt requires citing file paths, so answers can be
  checked against the actual archive.
- **Free upgrades.** Any capability or model improvement in Claude Code lands automatically
  the next time the CLI is updated — no code change here.

## Disadvantages

- **Per-request cold start.** Every question pays full CLI startup + fresh exploration —
  there's no warm state or cached file-location knowledge between calls.
- **No conversation memory.** Follow-up questions ("what was the response to that RFI?")
  can't build on a prior turn; each request starts from zero context.
- **Concurrency is bounded by the host machine.** Each request is a full OS process, not a
  lightweight request handler — scaling out means scaling the box, not just the app.
- **Depends on a human-authenticated session**, not a service-account credential — awkward
  for multi-tenant deployment, key rotation, or running unattended on a server nobody is
  logged into.
- **Answer is an opaque blob.** The response is "whatever stdout printed" — no structured
  tool-call trace, no streaming to the client, no enforced output schema.
- **No auth on the HTTP endpoint itself.** `POST /query` is open to anyone who can reach
  the port.
- **No retry/queue.** A timeout just fails the request; there's no backpressure handling
  or resumable work if the CLI stalls.

## Fixable (same architecture, more engineering)

- Add auth middleware (API key / JWT) in front of `/query`.
- Add a request queue to cap concurrent child processes and add backpressure.
- Stream the child's output back over SSE instead of buffering to a single JSON response.
- Cache recent Q&A per folder to cut repeated cold-start cost on common questions.
- Ask the CLI for `--output-format json` and parse it for a structured tool-call trace and
  an enforced answer schema instead of trusting raw stdout.
- Swap the human Pro-subscription login for a service-account credential when this needs
  to run unattended in production.

## Inflexible (would require a different architecture)

- **No real multi-turn state.** Because each turn is an independent subprocess, memory
  across turns means either resending the full prior transcript every call (defeats the
  "thin server" design) or moving to a persistent, session-based backend — i.e. abandoning
  the CLI-subprocess model entirely.
- **Tied to a machine with Claude Code + the SMB mount + a live Pro session.** Can't scale
  horizontally across stateless cloud containers the way a pure API-key service could,
  since the CLI's auth is bound to that machine's login.
- **Tool set is whatever the CLI exposes.** Custom tools beyond Read/Glob/Grep aren't
  possible without wrapping or forking the CLI itself.
- **Latency floor is the CLI's own startup + exploration time** — can't be optimized away
  without switching to a persistent/warm agent process, which is a different architecture.

## Demo

```bash
node server.js &
curl -X POST http://localhost:3200/query -H 'Content-Type: application/json' \
  -d '{"question": "What RFIs are there about footings?", "folder": "RFIs"}'
```

The response cites real file paths read live off the SMB mount, e.g. RFI 065 ("Concrete at
footings"), RFI 174 ("Bldg H Existing Ftg Depth"), RFI 182 ("Footing Over OX
Requirements") — pulled straight from `RFIs/`, not from a pre-built index.
