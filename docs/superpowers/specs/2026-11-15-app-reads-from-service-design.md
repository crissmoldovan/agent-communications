# The app reads from the running event service — design

Status: approved by the owner's "do all in order" (2026-11-15), as step 5 of the screens-load-faster plan. This
amends DA4 of `2026-10-19-desktop-app-design.md` for the reads listed here, and returns to what D1 and D12 of
`2026-10-05-local-event-emission-design.md` intended: "the Rust app [is a client] of a local versioned control
protocol". Where they differ, this document is the later word for these reads only.

## Why

The owner, 2026-11-15, on Workspace's AI part and AI accounts: "This one takes very long too. Why are these screens
actually being loaded like that? Why is that information not preloaded?"

Measured that day on the owner's Mac (load average 200–300): starting the events CLI and asking its version took
3.8–16 s; `ai list --json` 10–11 s; core's `--version` 0.5–1.3 s; Node doing nothing 0.25–0.46 s. The events CLI's
reads are already clients of the running service: each starts Node, loads the whole program, connects to the control
socket, sends one request and prints the reply (`operations/*.ts` → `EventControlClient.request`). Nearly all of the
time is the program starting. Steps 1–4 of the plan (readings kept, preloading, the shared version, a CLI that loads
only what a command needs) shorten it; this step removes it for the reads below.

## What changes for the person

While the event service runs, the screens listed below fill in about as fast as the service answers: a few
milliseconds, not seconds. When it does not run, or on Windows, nothing changes: the app runs the CLI as it does now,
and says what it says now.

## R1. Which reads

A read goes to the service directly only when all of these hold:

1. Its CLI command is a thin client of one **existing** `desktopCallable` wire in
   `runtime/control-operation-registry.ts`: the command sends one request and prints the reply's `data`, doing no work
   of its own (no `--check` that starts programs, no parsing the wire does not repeat, no `assertNotMcpServer` that
   matters for the app).
2. The wire checks **no origin**: not a `personRead` wire, and not one that needs `person-setup:*`. Those keep going
   through the CLI, whose codesign check of the app is what sets that origin (SEC-3b).
3. The request is read-only: it changes nothing. Every change, approval and secret keeps going through the CLI and
   the approval flow, unchanged.

The implementer fills this table from the code, with file:line evidence for each row, and only those rows go direct.
The rows themselves live in `apps/desktop/direct-reads.json`, which the app's Rust (`direct_reads.rs`, by
`include_str!`) and the daemon's test (`test/app-direct-reads.test.ts`) both read; the table below describes that file.
A call goes direct only when it is written exactly as a row's `call`: `{ kind: "eventsAiList", check: true }` is not
`{ kind: "eventsAiList" }`.

Lines are as of 69f0cf80. App: `apps/desktop/src-tauri/src/`. CLI, operation, registry and owner:
`packages/events-daemon/src/` (`cli/program.ts`, `operations/`, `runtime/control-operation-registry.ts`,
`runtime/owner.ts`, `runtime/b3-operator-control.ts`; B3 wires reach the operator through `owner.ts:2271-2290` and its
B3 service's `default` at `owner.ts:730`, which checks no origin for these).

| App `Call` kind | CLI command | Wire | Args | App words | CLI prints | Operation sends | Registry | Owner answers |
|---|---|---|---|---|---|---|---|---|
| `eventsStatus` | `status` | `status` | `{}` | `allowlist.rs:2436` | `program.ts:419-425` | `status.ts:20-27` | `:7` | `owner.ts:2299` |
| `eventsRules` | `workflows list` | `rules-list` | `{}` | `allowlist.rs:2439` | `program.ts:595-600` | `rules.ts:10-15` | `:18` | `owner.ts:2643` |
| `eventsDeliveries` | `deliveries list` | `deliveriesList` | `{}` | `allowlist.rs:2440` | `program.ts:2055-2058` | `deliveries.ts:12-19` | `:51` | `b3-operator-control.ts:156` |
| `eventsTargetsList` | `targets list` | `targets-list` | `{}` | `allowlist.rs:2687` | `program.ts:983-986` | `targets.ts:5-7` | `:25` | `owner.ts:2679` |
| `eventsSubscribersList` | `subscribers list` | `subscribersList` | `{}` | `allowlist.rs:2794` | `program.ts:1098-1104` | `subscribers.ts:8-10` | `:35` | `b3-operator-control.ts:121` |
| `eventsWorkflowEventsList` | `workflow-events list` | `workflow-events-list` | `{}` | `allowlist.rs:2793` | `program.ts:1217-1220` | `workflow-events.ts:6-8` | `:109-114` | `owner.ts:2600` |
| `judgesList` | `judges list` | `judgesList` | `{}` | `allowlist.rs:2445` | `program.ts:1227-1230` | `judges.ts:16-18` | `:39` | `b3-operator-control.ts:166` |
| `judgeKindsList` | `judge kinds list` | `judgeKindsList` | `{}` | `allowlist.rs:2444` | `program.ts:1277-1280` | `judges.ts:50-52` | `:46` | `b3-operator-control.ts:186` |
| `eventsJudgeModelStatus` | `judge model status` | `judgeModelStatus` | `{}` | `allowlist.rs:2442` | `program.ts:1293-1296` | `judges.ts:59-61` | `:49` | `b3-operator-control.ts:111-118, 192` |
| `providerList` | `provider list` | `provider-list` | `{}` | `allowlist.rs:2527` | `program.ts:1485-1491` | `providers.ts:15-17` | `:179` | `owner.ts:2542` |
| `queueCounts` | `queue counts` | `queue-counts` | `{}` | `allowlist.rs:2505` | `program.ts:2199-2205` | `queue.ts:62-67` | `:132` | `owner.ts:2349` |
| `laneList` | `lane list` | `lane-list` | `{}` | `allowlist.rs:2510` | `program.ts:2235-2242` | `lanes.ts:33-37` | `:139` | `owner.ts:2368-2371` |
| `eventsAiList` (no `check`) | `ai list` | `ai-accounts-list` | `{}` | `tenants.rs:647-660` | `program.ts:1538-1566` | `ai-accounts.ts:220-224` | `:182` | `owner.ts:2429-2431` |
| `eventsLinearList` (no `teams`) | `linear list` | `linear-connections-list` | `{}` | `tenants.rs:691-697` | `program.ts:1634-1643` | `linear-connections.ts:21-31` | `:200-205` | `owner.ts:2480-2489` |

Each row holds R1's three conditions:

1. The CLI command calls one operation, which sends this one request with these args from no caller (`caller` only
   comes from the MCP server), and prints the reply's data through `terminalSafeJson`, which escapes and keeps every
   value. `status` adds only `{ owner: "not-running" }` for a service that is not there, which is the fall-back case;
   `ai list` asks no program and no origin without `--check` (`program.ts:1550`, `ai-accounts.ts:224`). None calls
   `assertNotMcpServer` or `refuseAgentShell`.
2. No owner case for them reads `request.origin`, calls `personRead` or `personOnly`, or needs `person-setup:*`;
   `linear-connections-list` calls `personRead` only for `teams` (`owner.ts:2483-2484`).
3. Each reads. `queue counts` sweeps expired items first (`runtime/queue.ts:353`), as every queue read does: retention,
   not a change of the request's. `judge model status` reads the Laya manager's state (`runtime/laya/manager.ts:545`).

The daemon's test proves the first condition's half that the code can: each row's command, run against a fake service,
sends exactly that request, prints any reply's data unchanged, and shows a failure as the app does; and against a real
owner with something in every list (a workflow switched on with a mail through it, so deliveries, the queue and a lane;
two targets, a subscriber, a judge and a Linear connection), each row's request answers the same as `events-cli`,
`desktop-app` and `person-setup:desktop-app`, and the same as the command prints (R3).

Left on the CLI: `ai list --check` (starts the AI programs, `ai-accounts.ts:225-237`, and asks the person's origin,
`program.ts:1549-1557`); `judge routes` (no wire: a static table, `judges.ts:89`; step 4 makes it fast); `judge
local-status` (runs in the CLI, `judges.ts:129`); `linear list --teams` (person read, `owner.ts:2484`); `messages list`
(the CLI parses its query first, `program.ts:2307`); `queue list` (it parses its filters and refuses an MCP server's
process, `program.ts:2156, 2174`); `session-queue list` (the CLI keeps it the person's, `program.ts:2039-2041`);
`projects list` and `runs list` (the person's origin, `runtime/projects.ts:779`, `program.ts:733`); the event service's
`doctor`, which meets 1 to 3 (`operations/doctor.ts:313-315`) but whose report, with its times, this step did not
hold to the CLI's; every read that takes an argument (`rule
show`, `judge show`, `delivery show`, `integration show` and the rest), which this step leaves for a later one; the
version; and core's reads.

## R2. The client, in Rust

macOS and Linux only; on Windows the control endpoint is refused (`endpoint.ts`), so every read runs the CLI.

For each direct read, from the same folders the CLI is pinned to (DA12):

1. Read `<state>/events/instance.json`. Its `endpoint` must equal `<state>/events/socket/control.sock`.
2. Verify the endpoint as `control/endpoint.ts` does before a token is sent: the socket directory is owned by this
   user with mode 0700, no ancestor can be renamed or replaced by another user, and the socket is a socket owned by this
   user with no group or other bits. Any doubt is a refusal.
3. Read `<state>/events/control.token`: exactly 64 lowercase hex characters, whose SHA-256 (hex) equals the instance's
   `tokenFingerprint`. The token is held only for the connection, never logged, never in an error, never sent to the
   window, and wiped after (`zeroize`).
4. Connect to the Unix socket; send the hello `{hello:{supportedVersions:[1], token, client:{name:"desktop-app"}}}`;
   then one request `{version:1, requestId, session, operation, args}`; read one reply; close. Frames are a 4-byte
   big-endian length then UTF-8 JSON, at most 64 KiB, as `control/protocol.ts`; a longer one is refused.
5. A reply `{ok:true, data}` is the call's `CliResult` `{status:"ok", exit:0, data}`, the value the CLI's `--json` prints.
   A reply `{ok:false, error}` is `{status:"failed", code, message, hint}` with the service's own code.

**Falls back to the CLI, silently,** when there is no instance record, a check in 2–3 fails, the connection is refused
or closed before a reply, or the service answers `AUTH_REQUIRED` or `PROTOCOL_UNSUPPORTED`: the CLI then gives the answer
the person sees today (data, or "not running"). It does **not** fall back on a reply the service gave, nor on a timeout
(5 seconds): that reads as `APP_TIMEOUT`, as a slow CLI does, and the screen keeps what it had (`keptWhenSlow`).

As built (2026-11-16, after the security review of the branch). Where this differs from the steps above, this is
what the code does:

- **Which release.** A read goes direct only when the installed events-daemon, by its launcher's `.current`
  (`current=<version>-events-daemon`, the version part alone), is of the release `checkedAgainst` in
  `direct-reads.json` names (`0.37`, so any `0.37.x`); no pointer, or another release, runs the CLI. The daemon's test
  fails once the event service's own version leaves that release, so the rows are checked again before it moves.
- **The order.** The record, the endpoint checks (step 2), then the connection (step 4), then the peer, then the token
  (step 3): the token is read only once a connection is open to the checked socket. The peer must be this user, as the
  kernel says (`getpeereid` on macOS, `SO_PEERCRED` on Linux); another is one more fall-back. `instance.json` and
  `control.token` are opened with `O_NOFOLLOW | O_NONBLOCK` and must each be a plain file, by the file opened: a link
  or a pipe is one more fall-back, and nothing waits on it.
- **The time.** Not 5 seconds: the call's own CLI timeout (`Words::timeout`: 30 seconds, and 2 minutes for `ai list`
  and `linear list`), so a read that goes direct waits as long as the CLI would. The connection is non-blocking and
  every wait is `poll`ed against that deadline, on the calling thread, so nothing outlives it. Time running out before
  the request was sent is one more fall-back: the service was asked nothing, and the CLI is. Once the request was sent,
  it is `APP_TIMEOUT`, as step 5 says.
- **A failure** reads as the CLI's would have reached the window. Its code is the service's when core's
  `ERROR_REGISTRY` knows it, and else `BAD_DATA`, as `control/client.ts` makes it; its exit is that code's in the
  registry (`exits` in `direct-reads.json`, held to it by the daemon's test), so a screen that reads it (66 for gone)
  reads it the same. Its message and hint are written as the CLI writes them to stderr, core's `escapeForDisplay`
  (CRLF to LF, every character core's `isDangerous` names as `<U+XXXX>`; the ranges are `dangerous` in the same file,
  held to `isDangerous` for every code point), then trimmed and cut to 2,000 characters by the runner's own `excerpt`,
  as stderr is. The message and the hint stay apart, where the CLI path gives them as one `CLI_FAILED` message.
- **A frame that is no reply** — not JSON, not of the protocol's shape, over 64 KiB, or answering another request id —
  is one more fall-back, as is a hello that answers `ok` with a version other than 1 or no session. A hello that fails
  with any other code is the service's reply, and is the answer.

## R3. The same answer either way

A test runs a real owner on a temporary state folder (as the daemon's control tests do), and for every row of R1 checks
that the app's direct read and the CLI's `--json` output parse to the same value. A wire whose CLI output differs from
its reply's `data` does not go direct.

## R4. Security

- No new wire, no schema change, no new capability: the app becomes one more same-user client of wires that already
  exist and check no origin, inside the boundary the owner's spec already draws ("same-user token holders remain inside
  B3's trust boundary").
- The person-only reads and every change stay on the CLI, so nothing the app may do grows.
- The token handling above is reviewed once, as a security-edged change (lean checking, 2026-10-26).

## R5. Tests

- Rust unit tests: frame encode/decode and the 64 KiB cap; the endpoint checks (wrong owner, mode 0755 directory,
  writable ancestor, a file that is not a socket, endpoint mismatch) each refuse; a token of the wrong shape or
  fingerprint refuses; each refusal falls back; the token appears in no error or log line.
- The R3 equivalence test.
- The app suite and the daemon suite, unchanged in behaviour.

## Out of scope

Windows (the service does not run there); a long-lived connection (a session lasts 60 s and one request per
connection is what the CLI does); serving writes or person-only reads; changing the control protocol.
