# Workflows · kept findings (board notes, 2026-11-23)

Board: `workflows-kept-findings.html`. Prototype only; every name, address and message is made up.

The owner asked why Discover's findings are not kept. They expected them to stay, to be found by meaning from the
top, and to be offered when a new workflow is described that matches one closely.

Their answers:
- Kept findings live in the Workflows list, under the workflows, as a group "Found by Discover". That group is also
  one of Show's choices.
- The head's find searches workflows and findings together, by meaning.
- "Not useful just deletes it, and then if I do it again, it will find it again." Dismissals are not remembered.

## States

| State | What it shows |
|---|---|
| `list` | Six workflows, then Found by Discover (3). Each found one has its title, channel · times · last, and a Found mark. Nothing is open: "Choose a workflow". |
| `show` | Show open: All 9, On 4, Not switched on 1, Off 1, then Found by Discover 3. |
| `finding` | A found one open beside the list. It has its title and ⓘ, Make it a workflow… (main) and Not useful. Under the title: when it was found and where. Then What was seen in reading form, and Examples folded. |
| `find` | Find opened with "invoice". The results are by meaning: the workflow first, then the found ones. The receipt one matches by meaning, not by word. |
| `find-words` | The same search without the local model: one quiet line, "Matched words only · the local model isn't running". Only word matches are listed. |
| `refound` | After a later Discover run. Mira's bug was found again: 11 → 14 times, last 6 days → 2 hours ago, marked "Found again". Staging is new, marked "New". |
| `removed` | After Not useful, the row is gone. "Removed. Undo" stands at the window's foot. There is no confirm dialog. |
| `describe-suggest` | Describe it's start page with the person's words typed. A card shows "Discover found this", the finding's title and facts, Use what was seen (main) and Not this. |
| `seen` | Use what was seen opens What was seen for that finding. "You wrote" is on top, with the person's words. Start and Edit go on to the hand-over board. |
| `made` | The invoice finding is now `supplier-invoices` (Not switched on). It has left Found by Discover; its row is at the top of the list and open. |
| `only-found` | No workflows yet, only found ones. The list shows just the Found by Discover group, not the empty page. |

The presses work too:
- Show filters the list.
- Sort has Latest first and Name, A to Z.
- The find icon opens find.
- Not useful removes a row, and Undo brings it back.
- Not this hides the suggestion.
- Opening a New or Found again row clears its mark.

## Calls I made

Each line is something the owner did not state. Correct any of them.

**The list**
- **Row facts.** A found row shows its channel, then "N times · last …": "Mail · 7 times · last 3 days ago". The mark
  sits where a workflow's status dot is. The title is alone on the first line.
- **Marks.** "Found" is a quiet grey pill. "Found again" is a slightly stronger grey. "New" is in the accent. None uses
  a dot, so a mark can't be read as a workflow's state.
- **Group order (Latest first).** The most recently found come first. A finding found again counts as found then.
  Ties go to the one with the latest message. So after a run, what is new or refreshed sits at the top of the group.
- **Sort.** Sort orders the rows inside each group. Found by Discover always stays under the workflows. The choices
  are Latest first (workflows by last run, findings as above) and Name, A to Z.
- **Show.** Found by Discover is the last choice, under a line. A choice with nothing in it is left out; All always
  stays. In `only-found`, Show lists only All and Found by Discover.
- **Nothing open.** The pane beside the list says "Choose a workflow". With only found ones it says "Choose one".

**Find**
- **What find returns.** Find keeps the two groups: workflows first, then found ones, each closest first. It searches
  a finding's title, what you did and What was seen. It does not search the finding's messages.
- **Words only.** Without the local model, the line sits above the results. It has no button to start the model.
  Find still works, by words.

**A found one**
- **Its page.** The meta line says when it was found ("Found 12 Nov", "Found again today", "Found today") and where
  ("Mail · ana@acme.example").
- **How often.** The first line of How often is the app's own, from the count and the last message. The AI's lines
  follow it.
- **When What was seen is written.** It is written the first time a found one is opened, then kept with it, so
  Discover's own ask stays small. The board shows it already written.
- **Examples.** They are folded under the write-up: "7 real messages". Opened, they show the first 3 and "Show all".
- **The ⓘ says** it was found by Claude from your messages and stays until you make it a workflow. Not useful removes
  it, and a later Discover may find it again.

**Not useful and Undo**
- **Not useful removes it at once.** The finding and its kept copies of messages are deleted. Nothing is remembered,
  so a later Discover can find it again.
- **Undo lasts 8 seconds,** then the status line goes. Undo puts the finding back where it was, open.

**A later Discover**
- **Matching.** A new finding that closely matches a kept one updates that one ("Found again") instead of adding a
  second row.
- **The count** is every distinct message seen across runs. A re-run over the same days doesn't double it.
- **"Last"** moves to the newest message.
- **The marks** stay on a row until you open it.
- **Already a workflow.** A finding that matches a workflow made from an earlier one is not kept again. It shows
  in Discover's pane under "A workflow does this already", as today.

**Making a workflow**
- **When it leaves the group.** A finding leaves Found by Discover once the workflow made from it is first saved; a
  draft counts. If Describe it is cancelled, the finding stays.
- **What carries over.** The new workflow keeps the finding's messages as its test cases ("From Discover · 7 examples
  in Test" on its page).

**Describe it's suggestion**
- **When it shows.** It shows while you write, once the words are close to one found one. Only the single closest
  one is offered, never a list.
- **The card** has the finding's title and its facts, with no steps. The ⓘ says why it is offered.
- **Not this** hides the card for this Describe it only. The finding stays in Workflows.
- **Use what was seen** opens What was seen with your words on top ("You wrote"). Describe it then gets both your
  words and the write-up.

**The board**
- **The workflows are listed newest run first,** to match Latest first. The other boards list them in another order.
- **The finding's names and the made workflow's name, `supplier-invoices`,** are mine.
