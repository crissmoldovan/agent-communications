# Discover → Describe it: the hand-over (board notes, 2026-11-22)

Board: `workflows-discover-handover.html`. Owner ask 66: the hand-over from Discover must say much more about the
behaviour seen, so Describe it starts with rich context, and the finding's messages are the workflow's real examples
for testing and later work.

## Design calls

- **A second ask, per finding.** *Make it a workflow…* asks the same AI account once more, over that finding's own
  items (at most 50) and past-session facts. The Discover answer stays small; the write-up is made only for the finding
  the person picked.
- **The write-up has fixed parts, in short lines with counts:**
  - Starts it
  - Who and where
  - How often
  - What you did (each step with "n of m")
  - Different times
  - It would need (accounts, Linear team, approvals)
  - Not settled
  - Examples
- **The person sees it before Describe it starts.** They can read it, edit it, then press Start. Lines they change are
  theirs. Unedited lines stay someone else's words: they are sent enveloped with SUGGESTION_LINE, as the short words
  are today.
- **The write-up is Describe it's first message.** It is folded ("7 parts · 11 examples") and marked From Discover. The
  first reply drafts at once and asks only what "Not settled" lists.
- **"It would need" shows what is connected and what is missing.** A missing connection offers to connect, inline.
  That screen is ask 68's board.
- **The examples become the workflow's test cases, all of them, not the first 20.** Each keeps:
  - who, where and when;
  - what you did;
  - where it came from (channel, account, sourceId);
  - "It should …", proposed from what you did and marked "from what you did" until the person confirms it.
- **A test case keeps its own copy of the message, on this Mac, as cases do today.** The code keeps the text (up to
  8,000 characters), not just a pointer. A test then runs the same words every time and needs no Slack read per run.
  The pointer gives *Open in Slack ↗*.
- **A message deleted at its source is marked "Gone from Slack".** The copy still runs until the person presses
  Forget it.
- **The full text is read again when a case is kept.** Discover's copies are cut to 300 characters (theirs) and 200
  (yours), which is too short for a test case.
- **Describe it and Suggest read these examples only after the person's yes,** as Find real examples does today.
- **If the write-up can't be made,** Describe it opens as today, with the short words, a Try again link and the
  examples kept.

## Limits that shaped it

- A request holds at most 60 items and 60 facts, in a 64 KiB control frame. A finding has at most 50 items, so one
  finding fits in one ask.
- An answer is at most 4,096 output tokens. The write-up is capped at 20 lines of 100 characters, 8 ids a line, and a
  `did` for at most 12 messages at 60 characters: a maxed answer is at most 9,000 characters of JSON (builder check 2).
  Counts are by kind, messages or sessions, and the event service makes them from the ids.
- An ask times out after 60 s on a key and 90 s on a subscription. One ask per finding, and the button spins with a
  Stop.
- A workflow holds at most 200 test cases, each message at most 8,000 characters. Find real examples offers at most 20
  messages from Discover today (CANDIDATES_MAX); that limit has to rise to the finding's item count.
- There is no timed trigger. A finding that needs one stays "Can't be a workflow yet".

## Questions for the owner (answered 2026-11-22)

The owner chose the copy, with its pointer, and to stop on the write-up. The spec has the rest:
`docs/superpowers/specs/2026-11-22-discover-handover-design.md`. The board was changed after two builder checks:
- counts by kind;
- `did` only where something differed;
- no "doesn't start" expectation: a message the draft doesn't start on is flagged, not kept.

1. **Copy or pointer.** Should a kept example keep a copy of the message on this Mac, so tests repeat exactly and run
   offline? Or only the pointer, so it is read again from Slack or Gmail on each run, and a deleted message stops being
   a test? The board shows the copy.
2. **Stop on the write-up, or go straight to the draft?** The board stops so you can read and edit what the AI wrote
   from other people's messages before it becomes the brief. The other way is straight to the draft, with the write-up
   still editable as the first message.
