# No Claude Stream, for now

2026-11-19. The owner's decision, after Discover projects blocked five folders because Claude Stream's Working folders
did not hold them: "my intention was for Claude Stream to be optional … Currently, I want these to hand sessions over to
native sessions, not to Claude Stream sessions." Asked how far, they chose **no Claude Stream at all**: Agent Comms keeps
its own allowed folders, work goes only to the sessions the person runs, and no workflow starts or types into a session
through Claude Stream until the native-sessions design (the owner's point 6 of 2026-11-06) is done.

This amends the agent-sessions design (0.33.0 §3.5), the workspaces design's note on allowed folders, and discover
projects §7.2–§7.3. Where they differ, this is the later word.

## 1. One switch

The event service has one switch for Claude Stream, and in this release it is **off**. Nothing in the app or the CLI
turns it on: the native-sessions design decides how a person chooses.

While it is off, the event service never reads Claude Stream's relay: not its home, its token, its port, its sessions,
or its allowed roots. Every place that would ask it gets the closed reason `CLAUDE_STREAM_OFF` instead. This reason is
not a failure to retry: nothing waits on it, backs off or retries.

## 2. The folders a session may work in

They are the person's own list: Settings → Integrations → Agent sessions, `integration set agent-sessions
--allow-folder`. Claude Stream's Working folders are not read. Every rule on that list stands: never `/`, the home folder
or one that holds it, and never a folder kept from sessions.

So Discover's ⚠ allows a folder in Agent Comms itself, with one confirm (§7.2's "Agent Comms sets the folders" case).
Its Claude Stream link (§7.3) is not used; the Claude Stream side of it stays on its branch, unreleased.

## 3. Handing work over

A lane hands its items to the session bound to it, which takes them through the lane (`events_wait`,
`events_lane_item`), as 0.31.0 built it. That is the only way work reaches a session while the switch is off. No
attempt is made through Claude Stream first, so no delivery to a lane waits, retries or dead-letters over Claude
Stream.

The home folder rules stand: a session working in `~` is never handed work (discover projects §7.4).

## 4. What needs Claude Stream, and stops

- **Steps:** Start a session, Find a session, and a Wait that waits for a session's turn to end. A workflow holding one
  is refused when it is approved or turned on (`CLAUDE_STREAM_OFF`). One already on stops at that step with the same
  reason, once, in Active work. The editor does not offer these steps.
- **Deliveries:** a session target found by its folder, or by the session the flow found, is refused at approval and
  turn-on with `CLAUDE_STREAM_OFF`; one found by lane is not (review of 2026-11-19, LOW 3). A delivery that would
  still type into a Claude Stream session, or queue for a busy one, is not made: its item stays with the lane when it
  has one, and otherwise is dead-lettered once with `CLAUDE_STREAM_OFF`.
- **Narrowing:** a version that only narrows one already on (fewer accounts, a lower cap) is not refused for these, so
  a workflow from before can still be tightened.
- **Describe it** is given the grammar without these steps, and a lane to hand work to.
- **Session reads:** the screens that read Claude Stream's sessions (`relay sessions`, a session's snapshot and events)
  answer `CLAUDE_STREAM_OFF`, and the app shows one short line: "Claude Stream isn't used". A refused approval reaches
  the app without its reason (the CLI's error carries a code, a message and a hint), so the app shows the event
  service's own words there.

`integration show agent-sessions` keeps its shape: `relay.found` and `relay.ready` are false, `relay.allowedRoots` and
`relay.addFoldersLink` null, `relay.problem` is `CLAUDE_STREAM_OFF`, and `waiting` is 0. The app reads that reason to
know the switch is off.

## 5. What stays

The relay client, its tests and the Claude Stream link code stay in the tree for the native-sessions design to reuse or
remove. Tests that cover them turn the switch on through a test seam; none reaches a real relay.
