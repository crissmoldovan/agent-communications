# Agent Comms 0.37 prototype: Describe it as an agent (2026-10-30)

A new workflow, described to an agent that works like a Claude session: start, working (it looks things up), ready (conversation, graph and inspector). Its look-ups, the draft it made and the cases it suggests are lines in the conversation, with no box round them (owner feedback 2026-11-04).

The spec is `docs/superpowers/specs/2026-10-30-describe-agent-design.md`. These files are the Claude Design canvas's sources, so the prototype doesn't depend on any
one Claude account.

## Open it on this Mac

```sh
cd docs/prototypes/2026-10-30-describe-agent
python3 -m http.server 8320
```

Then open http://localhost:8320/. `index.html` lists every screen. They load `support.js`, the same small viewer as
`2026-10-26-0320` uses, so they need a local server, not `file://`.

## Put it back on a canvas (any Claude account)

Ask Claude to create a Design canvas from these files: each `*.dc.html` file and `canvas.json` go under the canvas's
`project/` folder; leave out `support.js`, `index.html` and this README.

The canvas is https://claude.ai/artifact/5N9Hw6BKFqGCa9ZWbL9KD5, private to the owner's account.

## What's here

| Screen | File |
|---|---|
| 1 · Start: describe your workflow | `Main.dc.html` |
| 2 · Working: the agent looks things up, like a Claude session | `Working.dc.html` |
| 3 · Ready: conversation | graph | inspector, resizable | `Ready.dc.html` |

All names, messages and numbers are made up. None of them is real data.
