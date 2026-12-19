# The workflow builder's layout, page help, and full width (0.37, the owner's first test round)

The owner tried 0.37's test build on 2026-10-29. Their feedback, in their words, with what this release does about
each item. Every call below is the lead's unless marked as the owner's. Guidance came from the ui-ux-pro-max skill:
- WCAG 2.2 "consistent help": a help control sits in the same place on every page;
- prose holds a readable measure;
- a single-pointer alternative to every drag;
- visible focus in overlays.

## 1. Page help: an info button, not a paragraph

**The owner:** "There's a long explanatory text next to the button. Instead, that should be a little info button that,
when clicked, opens an overlay which shows exactly what this page is about and offers help. That should be pretty much
everywhere within the app."

- **`PageHelp`**, one component (`apps/desktop/src/components/PageHelp.tsx`):
  - an icon button (`Info` from lucide, `aria-label="About this page"`) right after a page's title, in the same place
    on every screen;
  - it opens a `Sheet` from the right with three parts: **What this page is for**, **How to use it** (a few short
    steps), and **Learn more** (a link to the README section or the reference, opened through `open_link`);
  - Escape and the close button end it, and focus returns to the button.
- **`ScreenFrame` takes a `help` prop** and renders the button beside its title through `PageShell`'s header. A
  sub-page with its own heading (a tab's panel) uses the same button beside that heading.
- **Every screen's introductory paragraph moves into its help.** What stays on the page: a one-line empty state where
  nothing is there yet ("No workflows yet." plus the button that makes one), and a short line where the page would
  mislead without it.
- **The help's words** are the paragraph's own, rewritten to plain words as the screens-in-plain-words memory asks:
  what it is, what to do, what happens.

## 2. The full width where the work needs it

**The owner:** "When I'm expanding the app to be completely full screen, the content stays the same width … when I'm
within the workflow builder, those step definitions … are basically almost like a secondary sidebar to the left.
Probably this should be applied pretty much everywhere."

- **Workspaces fill the window:** the workflow builder, a run's view, and the master–detail screens. `PageShell`
  `width="full"` there, and every canvas and list grows with the window.
- **Reading pages keep a readable measure:** settings, a single message's story text, help. Prose has no measure wider
  than about 75 characters.
- The builder that does §4 also audits every screen. It lists which became full width and why, and which kept their
  measure.

## 3. The workflow builder: three panes under a toolbar

**The owner:**
- "I tried to bring in … 'ask judge', and when I dropped it, nothing happened."
- "When I'm selecting a [step] … the conditions are shown below in that panel, and that makes it very hard to read."
- "Another panel on the right with the properties … at the top, there should be a banner which contains all the
  controls, things like trying it."

```
┌ Toolbar ──────────────────────────────────────────────────────────────────────────────────────────┐
│ ← All workflows  client-asks  v1 draft │ Canvas·Text·JSON │ Describe it… │ Try it │ ↶ ↷ │ 3 to fix ▾ │ Cancel  Save draft  Review and approve… │
├──────────────┬─────────────────────────────────────────────────────────┬──────────────────────────┤
│ Steps        │                                                         │ Properties               │
│ (palette)    │                 canvas (fills the rest)                 │ the selected step:       │
│ Decide       │                                                         │  its fields, its events, │
│  Condition   │                                                         │  each outcome → [step ▾] │
│  Ask a judge │                                                         │ nothing selected:        │
│ …            │                                                         │  the workflow's settings │
│ scrolls      │                                                         │  (trigger, limits, …)    │
└──────────────┴─────────────────────────────────────────────────────────┴──────────────────────────┘
```

- **The toolbar** is cue-ui's `Toolbar`, across the top of the editor, holding every control the editor had scattered:
  - back to the list, the name and the version chip;
  - the view switch (Canvas, Text, JSON), Describe it… and Try it;
  - undo and redo;
  - **the problems**, as a count that opens a list. Choosing one selects its step, or the workflow's settings;
  - Cancel, Save draft, and Review and approve….
- **The palette is a sidebar on the left,** the editor's full height and scrolling on its own. A step can still be
  pressed to add it, the single-pointer alternative to dragging.
- **The canvas fills what is left,** in width and height: no fixed 576 px. Its controls stay in its corner.
- **The properties panel on the right** is cue-ui's `Inspector`, the editor's full height and scrolling on its own.
  - **With a step selected:** that step's settings (what today renders below the canvas), its events to tick, and
    each outcome with a "Goes to" choice of step. That choice is the single-pointer way to wire an arrow; dragging an
    arrow on the canvas still works.
  - **With nothing selected:** the workflow's own settings — the trigger (account, which messages, what is kept), the
    limits, the event names, the chain and the dry run.
  - The two side panes can be resized (cue-ui `Resizable`) and the palette collapsed. Each pane keeps a minimum width.
- **Text and JSON** take the canvas's place, the full width, with the problems in the toolbar as for the canvas.
- **Narrower windows** (the app's minimum is 1016 px since 2026-11-18; 900 px before): the palette collapses to icons first, then the properties panel
  becomes a `Sheet` from the right that opens on selection.

**The drop that did nothing:**
- **The cause:** the app's window keeps Tauri's own drag-and-drop handler, which takes drops for files and stops
  HTML5 drops reaching the page in the app. Playwright's Chromium had no such handler, so the end-to-end test passed.
- **The fix:** `WebviewWindowBuilder::disable_drag_drop_handler()` in `src-tauri/src/window.rs`. The app uses no
  Tauri file drops, and its CLI guards are unchanged.
- **The proof:** the owner, dragging in the next test build. There is also a Rust test that the builder sets it, if
  the builder's options can be read in a test; otherwise a code comment and the owner's check.

## 4. Try it

**Today:** Try it walks the flow over an example, with an outcome chosen for each step, and lists what each step
*would* do. Nothing is sent, started or written.

**This release:**
- **The Try it button switches the properties panel to "Try it".** It holds:
  - the example: a catalogue example, or one of the account's recent messages, the person's own;
  - each deciding step's outcome, as a choice: route's project, find's idle, busy or none, wait's done or timed-out;
  - a **Run** button.
- **The canvas lights the path the run would take,** the run view's look.
- **The panel lists, step by step, what each step would do:**
  - the prompt a session would be sent;
  - the issue Linear would be given;
  - the events it would raise.
- **Leaving Try it** (its button again, or Escape) returns to the properties.

## Tests

- **Vitest, the app's own suites:**
  - `PageHelp` opens and closes, with focus returned to its button;
  - each `ScreenFrame` with help renders the button;
  - the builder's panes render;
  - selecting a step fills the properties, and nothing selected shows the workflow's settings;
  - "Goes to" wires an arrow, exactly as a drag does (`applyConnect`);
  - the problems list selects its step;
  - Try it's panel runs with chosen outcomes and lights the path.
- **End-to-end specs** whose selectors move are updated, scrolling into view before any mouse move. They run in CI
  when the release process starts, not now.
- **The owner's test build** is the check of how it looks and feels.
