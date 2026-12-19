# Agent Comms 0.37 prototype: Describe it as a conversation (2026-10-29)

Describe it as a conversation with the agent, one question at a time; talking about one step; one layout for every page; test cases, real examples and a simpler version. The owner reviewed these on 2026-10-29. The 2026-10-30 boards, in `2026-10-30-describe-agent`, replaced the conversation's look.

The spec is `docs/superpowers/specs/2026-10-29-describe-test-bench-design.md`. These files are the Claude Design canvas's sources, so the prototype doesn't depend on any
one Claude account.

## Open it on this Mac

```sh
cd docs/prototypes/2026-10-29-describe-conversation
python3 -m http.server 8320
```

Then open http://localhost:8320/. `index.html` lists every screen. They load `support.js`, the same small viewer as
`2026-10-26-0320` uses, so they need a local server, not `file://`.

## Put it back on a canvas (any Claude account)

Ask Claude to create a Design canvas from these files: each `*.dc.html` file and `canvas.json` go under the canvas's
`project/` folder; leave out `support.js`, `index.html` and this README.

The canvas is https://claude.ai/artifact/3VXXpxBopGrf5bzarhgwdw, private to the owner's account.

## What's here

| Screen | File |
|---|---|
| 1 · Describe it, as a conversation (canvas split: now | draft) | `Main.dc.html` |
| 2 · A question, one at a time | `Question.dc.html` |
| 3 · Talking about one step: you pick it, or the agent shows it | `StepTalk.dc.html` |
| 4 · One layout for every page, the sidebar grouped, the service banner | `Layout.dc.html` |
| 5 · Test cases: example messages run through the draft, nothing sent | `TestBench.dc.html` |
| 6 · Find real examples in your own messages | `RealExamples.dc.html` |
| 7 · A simpler version, offered only when every case still passes | `Simplify.dc.html` |

All names, messages and numbers are made up. None of them is real data.
