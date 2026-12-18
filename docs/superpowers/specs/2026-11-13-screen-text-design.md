# Screen text: less of it (design, 2026-11-13)

**Status:** normative for every screen of the desktop app. Where an earlier spec, plan or board says otherwise, this is
the later word (list in §3).

## 1. Why

The owner has asked for less text on the screens on five days: 2026-10-24 ("I don't like the verbosity… a lot of lines,
a lot of text"), 2026-10-28 ("a long explanatory text next to the button… should be a little info button… pretty much
everywhere"), 2026-10-30 ("a box that is very unnecessary… That should go in the little info button"), and twice on
2026-11-13 ("this page is way too verbose… not to have all those explanations, and generally, that's the case"; "a lot
of unnecessary extra text… very generically in many places… information architecture are not good").

Each time the fix stayed local, and the text came back, because four things kept adding it:

- **A rule that read "plain words" as "add a sentence".** After the owner said internal names were jargon
  (2026-10-26), the working rule became "every status says what it means for the person in the same line and offers
  the action". Every row then grew a line of explanation (`TenantRow`'s `say`).
- **Specs that asked for the lines.** For example: "one line that says what is true and what it means"
  (0340 design §143–145); every status and warning "stays, and the tests that pin them are kept" (0.27 design
  §162–163, §364–365); a sign-in footnote word for word (account names §36–37); a trail of steps on every card (taking
  messages §357–358).
- **Boards made normative word for word.** Board rows carried `say:` and `note:` fields, and the sub-navigation spec
  said to copy every word a person reads from the board.
- **Tests that pin prose.** Once a test asserts a sentence, removing the sentence fails the build, so it stays.

## 2. The rules

- **T1. A row is its name, at most a short subtitle, a status chip and its actions.** A subtitle is a fact (an address,
  a plan's name), not a sentence. No line explaining the row, no footnote, no hint words beside a button ("Set it up
  first").
- **T2. A status is a chip of one to three plain words.** Plain words means renaming jargon ("Not watching", not
  "collecting off"), never adding a sentence. What a status means, when it is not obvious, is the chip's tooltip or the
  page's info sheet.
- **T3. A page's explanations live in its info sheet only.** No note under a list, no footnote, no line saying what the
  page shows or how long things are kept.
- **T4. Say a thing once.** A filter is marked where it is chosen (the rail, the tab), not echoed in a line above the
  list. A count shown in the rail or a tab is not repeated under the list.
- **T5. A sender's words standing on their own are plain text,** marked From outside once (`SenderWords`): for a screen
  reader and on hover. A box is for sender text inside a line of the app's own words, where it could pass for the app's
  (`OutsideText`). A message's text is never boxed line by line.
- **T6. Text that stays:** an error that stops the person, with what fixes it; the words of a preview a person approves
  (send, post, change); confirmations and questions in a sheet or a dialog; a form field's helper text only where the
  field would mislead without it.
- **T7. Tests pin behaviour, not prose.** Assert states, chips, slots and what a click does. Assert exact words only for
  T6's kinds.
- **T8. Boards follow T1–T6.** A board's labels and chips are copied as drawn; it draws no explanation lines for rows.

## 3. What this supersedes

- `2026-10-24-desktop-0270-design.md` §162–163, §364–365 (statuses and warnings stay with their pinned words).
- `2026-10-26-desktop-0340-design.md` §143–145 (one line saying what is true and what it means).
- `2026-10-29-workflow-builder-layout-design.md` §24–28 (a short line where the page would mislead): T6 decides.
- `2026-11-10-account-names-design.md` §36–37 (the sign-in footnote) and its "Under the name" column.
- `2026-10-26-taking-messages-design.md` §357–358 for cards: the trail of steps is the message's story's, not its card's.
- `2026-11-11-sub-navigation-design.md` §5–7 and N3: the boards' words are copied for labels and chips only; a part's
  `hint` is a chip-like word or count, never a sentence.

## 4. Applying it

1. Messages (2026-11-13): the card is one line (who, where, status, when), the subject and the start of the text; no
   step trail, no "read just now" note, no filter echo, no notes under the list; the sender's words unboxed (T5).
2. The shared row (`TenantRow`, 11 screens): `say` becomes the chip's tooltip; a row with no chip keeps it.
3. AI accounts, Workspace: no footnotes, no hint words, no "Checked this Mac just now" line.
4. Then each screen in the sub-navigation audit, one pass per screen against T1–T6.
