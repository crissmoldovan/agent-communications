# Describe it · You already have this (board notes, 2026-12-04)

Board: `describe-already.html`. Prototype only; every name, address and workflow is made up (Acme Studio,
`supplier-invoices`, acme/gmail). It starts from `workflows-kept-findings.html`'s `describe-suggest` state.

The owner (4 Dec): "I want that existing workflow thing. 'You already have this.' I should be able to open it to see
if it's that, but that means the original thing [what I wrote] should somehow be kept there, so I may be able to peek
into it and see if it's the one that I need. And then, if it's the same, I should just dismiss what I did, or if it's
different, I should say this is a different one. I should be able to make a change or a variation to it."

## States

| State | What it shows |
|---|---|
| `typing` | Describe it's start page. The words are still being written ("When a supplier emails an invoice, make a Linear"). Nothing is offered. |
| `already` | The words are written. One card under the text box: "You already have this" with ⓘ, the workflow's name `supplier-invoices`, its one-line sentence, "On · last run 2:12 AM". Buttons: **Open it** (main) and **Not this**. |
| `peek` | Open it. The heading is "Is it the same?" with ⓘ. **You wrote** on the left holds the person's words, as they wrote them. **You have** on the right shows `supplier-invoices`, read only: its state, where it listens, its version and last run, its sentence and its five steps. Top right: **Back**, **It's different**, **Make a variation**, **It's the same** (main). |
| `same-done` | It's the same. Workflows opens on `supplier-invoices`' page. The window's foot says "What you wrote was dropped. Undo". |
| `variation` | Make a variation. The designer opens on an unsaved copy called `supplier-invoices-variation`, with "A copy of supplier-invoices · not saved" and "supplier-invoices stays as it is". The Describe it pane holds **What to change**: the person's words, with Send. |
| `different` | It's different. Back on the start page with the words as they were. The card is gone and Start is ready. |

The presses work too:
- ⓘ opens on the card, on Is it the same? and on the copy's name.
- Not this hides the card.
- Open it leads to `peek`. Back, and the ← there, return to `already`.
- Each of the three choices leads to its state.
- Undo returns to `already`. After a press, the line at the foot goes after 8 seconds.
- Send on the copy shows Describe it at work, with Notify me marked "changing".

## The rules it draws

- **One card, never a list.** As with Discover's card, only the single closest one is offered.
- **A workflow wins over a finding.** If a workflow and a kept finding both pass the bar, the workflow's card is the one
  shown. Discover's card ("Discover found this") does not show beside it. Reason: a workflow is something you already
  run, while a finding is only something you did. If Not this or It's different sets the workflow aside, the closest
  finding may then be offered, as Discover's card is today.
- **What you wrote is never lost until you choose.** Open it keeps the start page's words (the person can go Back to
  them). Only It's the same drops them, and even then Undo brings them back.

## Calls I made

Each line is something the owner did not state. Correct any of them.

- **The card's words.** "You already have this", then the name, the sentence, and the state with its last run. The
  icon is the Workflows icon from the sidebar, not Discover's wand, so it reads as yours. A workflow that is Off or Not
  switched on is offered too, with its state shown the same way.
- **The sentence.** A workflow has no one-line sentence today. The board's line is built from its steps: what starts
  it, then what it does ("When a supplier invoice with a PDF reaches acme/gmail, make a Linear issue in Finance and
  notify me."). See "What building it needs".
- **Open it stays inside Describe it.** It doesn't jump to the workflow's own page, so what you wrote stays on screen
  and Back returns you to it. The sidebar folds to icons to make room, as it does for What was seen.
- **It's the same is the main button** in the peek, because the card is only offered when the match is close.
- **It's the same, then Undo.** Nothing was saved yet, so dropping the words only closes Describe it. Undo, which lasts
  8 seconds, reopens Describe it with the words and the card. There is no confirm dialog.
- **It's different is remembered only for this Describe it,** like Not this. Nothing is stored. A new Describe it may
  offer the same workflow again. This matches Not useful, where the owner said dismissals are not remembered.
- **Not this and It's different do the same thing to the card.** The difference is only where you press them: Not this
  without opening it, It's different after comparing.
- **The variation's name.** A workflow's name has to be a plain id, so "supplier-invoices (variation)" can't be a name.
  The copy is held as `supplier-invoices-variation`, and the name is asked when it is first saved, offered as that.
  This is New workflow's "Name it later" rule; Duplicate… instead asks for the name first.
- **Your words are ready, not sent.** In the variation, the words wait under What to change with Send, so the person can
  edit them first, because they described a whole workflow, not a change. The other way would be to send them at
  once, with Describe it changing the copy straight away. Say if you want that.
- **The original is untouched.** The variation is a new, unsaved workflow. `supplier-invoices` keeps running as it is,
  and nothing about it changes until the copy is saved, and not even then.

## What building it needs

**Matching: already there.**
- `workflow find` (kept findings design 2026-11-23 §7) already returns `workflows: [{ id, near }]` beside the findings.
  `apps/desktop/src/screens/workflows/conversation/use-suggestion.ts` already asks it 600 ms after the person stops
  typing, once there are at least 3 words, and today throws the workflows away. Building it means taking them too:
  - the top workflow with `near` ≥ the bar wins;
  - otherwise the top finding is offered, as now.
- The bar for workflows: start with the same `SUGGEST_NEAR` = 0.6, meaning mode only. A workflow's find document is its
  name and its latest version's rule text, which differs from a finding's, so the bar may need its own value once
  tried on a real install.
- Not this and It's different add the workflow's id to the same hidden set `notThis` keeps today. That set lives in
  memory, for this Describe it only.

**The card and the peek.**
- The card's name, state and last run come from the Workflows list the app already reads.
- The peek's steps come from the version that is on. Each step's title and sentence already exist (`stepTitle` and
  `stepSentence` in `apps/desktop/src/workflows/canvas.ts`, used by Overview).
- **The one-line sentence is new.** Choices:
  1. build it from the steps, as the board does: the When step's sentence, then the last action's;
  2. keep the words a workflow was described with, beside its version (none for one made from scratch).

  I would do (1) first; it works for every workflow.

**Make a variation: what it means for the data.**
- It is a new workflow made from a copy of the existing one, through the same path as Duplicate… (`NewStart`
  `{ copy: ruleId }` and `copyWorkflow` in `WorkflowEditor.tsx`). Nothing is stored until Save; nothing runs until it
  is approved. The original's versions, runs and on/off state are not touched.
- **Which version it copies.** Duplicate… copies the version that is on, else the latest (`currentVersion`,
  `apps/desktop/src/events-rules.ts:190`). The brief for this board said "the latest version". I would use Duplicate's
  rule, so the copy is the version the peek showed. If a newer draft exists, the copy would not include it. Say if the
  latest draft should win instead.
- Describe it then runs in the designer on that copy, as it does from the designer's ✦ Describe it… today, with the
  person's words as the change asked for.
- If the existing workflow came from a kept finding, its test cases are not copied. Duplicate… doesn't copy them today
  either.

**It's the same.** It closes Describe it with nothing saved and opens the workflow's page. Undo reopens Describe it with
the words kept in memory. Nothing is written anywhere.

## Open question for the owner

**Matching needs the local model, which isn't running on your Mac.** Today Describe it's card is offered by meaning
only, through the local model (Ollama). On your Mac it isn't running, so nothing is offered, neither Discover's card nor
this one. `workflow find` still answers by words without it (`mode: 'words'`), but words alone can't say a workflow is
"the same".

One option: without the model, offer the card by words with a high bar. For example, only when almost every word you
wrote matches the workflow's name and steps. It would miss workflows described in other words, and could still offer
one that only shares words. Nothing is decided:

1. by meaning only (as today): with no local model, no card;
2. a words fallback with a high bar, when the local model isn't running;
3. something else.

## The board

- The workflow and its steps match `workflows-kept-findings.html`'s `made` state, where `supplier-invoices` was first
  made; here it has been switched on since.
- The person's words differ from it in one real way, "tell me on Slack", so that a variation makes sense.
- The repository's reference check (`reference/`) was run for this board only: it loads, its six states are read from
  its State control, and each is drawn. As with the other boards made after 16 Nov, no reference pictures are
  committed for it.
