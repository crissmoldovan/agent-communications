# The 2026-11-16 prototype as a visual reference

The owner approved the prototype in this folder's parent (27 boards, with the plan in `../index.html`) on
2026-11-16, and asked for it to be kept as a reference in Playwright. This folder keeps it as pictures: every board,
in every state of its State control, at the owner's window size (1200 × 780), in dark mode. They are the reference
for the build of `docs/superpowers/specs/2026-11-16-screens-rework-design.md` (§12a): each phase compares its
screens with the pictures of the boards it builds.

`reference.spec.ts` opens each board in each state and compares it with
`reference.spec.ts-snapshots/<board>--<state>.png`. When a board changes, its test fails until its pictures are
updated on purpose.

As made on 2026-11-16: 27 boards, 229 states from their State controls plus 6 that open only from an address,
so 235 pictures (27.5 MB, or 26.3 MiB).

## Run it

Once per worktree, from the repository root. This installs the desktop app's Playwright and downloads no browser:

```sh
pnpm install --frozen-lockfile --filter '!@agentcomms/events-laya-runtime'
```

Then:

```sh
cd docs/prototypes/2026-11-16-screens/reference && nice -n 5 ../../../../apps/desktop/node_modules/.bin/playwright test
```

Don't use `npx playwright test` here: no package installs Playwright at this path, so npx would download one from npm.
The command above runs the desktop app's copy (1.64.1). The spec loads that same copy, and `tsconfig.json` points
editors at its types.

- **One board:** add `-g ' messages$'`. Each test is named after its board's file.
- **How long:** about 2 minutes with 4 workers. The run then waits up to 30 s while the headless shell closes. That
  is the browser: it takes as long to close after a blank page.
- **Server:** `serve.mjs` serves the boards folder on `127.0.0.1:4326`. If that port is taken the run stops; it never
  reuses a server it didn't start. `REFERENCE_PORT` sets another port; never use 4317 or 4318.
- **Browser:** the headless shell already installed in Playwright's own cache, at
  `~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell`.
  `REFERENCE_SHELL` sets another one.
- **When a comparison fails:** it leaves `<name>-actual.png` and `<name>-diff.png` in `test-results/`, which git ignores.

## What each picture shows

**The states** come from the board's own State control in its top bar, so a state added to a board is picked up:

| Boards | Control | State name | Opens from the address |
| --- | --- | --- | --- |
| ai-journeys, deliveries, describe, designer, judges, workflow-review, workflow-run, workflow-tools, workflows | select | option value | `?state=<value>` |
| add-account, ai-accounts, first-run, settings, workspace-settings, workspaces | select | option value | `#<value>` |
| active-work, approvals, ask, messages, overview, people, queue | buttons | button text, slugified | `#<data-st>` |
| activity, agents, approve-card, projects, tools | buttons | button text, slugified | `?s=<data-state>`, which loads the page again |

So `add-account--slack-look.png` is option `slack-look`. `approvals--recent-failed.png` is the button "Recent ·
failed", and `active-work--1000-px.png` is the button "1000 px".

**Six states open only from an address.** No control lists them, so `ADDRESS_ONLY` in the spec names each one, as
`<state>--<suffix>`:

- `agents--change-name--step-2`: `agents.html?s=name&step=2`
- `agents--change-word--step-2`: `agents.html?s=word&step=2`
- `agents--bind-a-lane--step-2`: `agents.html?s=bind&step=2`
- `agents--bind-a-lane--step-3`: `agents.html?s=bind&step=3`
- `approve-card--fallback-off-macos--waiting`: `approve-card.html?s=terminal&wait=1`
- `projects--add--step-name`: `projects.html?s=add&step=name`

**Each state opens in a fresh tab, as a first visit.** Storage holds only `proto-theme=dark`, and the page's colour
scheme is dark. So the sidebar's "New" tags show on every row except the open screen's, and no fold carries over
from another board.

**Everything that moves is frozen**, so every run takes the same picture:

- The clock is fixed at 2026-11-16 10:00 UTC. After each load or state change it moves on by exactly 1 s, so short
  timers fire the same way on every run. Active work's live session therefore shows its first lines, and no toast
  clears.
- Playwright stops CSS animations, so spinners show their first frame, and it hides the text caret.

**Nothing comes from the network.** Six boards ask Google Fonts for Inter: `add-account`, `ai-accounts`, `first-run`,
`settings`, `workspace-settings` and `workspaces`. The spec answers with the app's own `@fontsource-variable/inter`
and refuses every other outside request. The other boards name Inter but load none, so they show the system face (SF
on macOS), as the owner saw them.

**The picture is the 1200 × 780 window, not the whole page.** The board's note in the bottom right is part of it.

**Not covered:**

- states you reach only by clicking inside a board, such as a row, a menu, or a dialog's Next where no address
  leads;
- light mode.

## Where the pictures were made

The pictures were made on macOS 14.5 (arm64) with Chrome for Testing's headless shell 158.0.8127.18 (Playwright's
revision 1254), at device scale factor 1, under Playwright 1.64.1. Text renders differently on another machine or
system. The file names carry no platform suffix, so on another machine compare by eye, or make a set there that you
don't commit.

## When a board changes on purpose

1. Change the board.
2. Run `nice -n 5 ../../../../apps/desktop/node_modules/.bin/playwright test -g ' <board>$' --update-snapshots`. This
   rewrites the pictures of the states that changed and writes pictures for new states. It also removes the pictures
   of states the board no longer has; a plain run names those instead.
3. Look at every picture that changed (`git status`, then open each one). Check that only what you meant changed.
4. Commit the board and its pictures together.

A new state also shows up in a plain run: it fails once with "A snapshot doesn't exist … writing actual" and writes
the new picture. Look at that picture, then commit it.

If a new board has states that open only from an address, add them to `ADDRESS_ONLY`. A new board with no State
control fails: give it one, or add it to `NOT_BOARDS` (where the plan, `index`, already is).

## Comparing an app screen with its board

Open both at 1200 × 780 in dark mode.

1. **The board.** Use its picture in `reference.spec.ts-snapshots/` (for example `messages--thread.png`), or open it
   live:
   1. Run `node serve.mjs` in this folder.
   2. Open `http://127.0.0.1:4326/messages.html` in a 1200 × 780 window.
   3. Press Dark, then choose the state, or open it from its address (see the table above).
2. **The app.** Use the look harness:
   a scratch folder of the session that built these screens. A restart empties such a folder, so here are its
   essentials:
   1. Copy `look.config.ts` and a spec to your own scratch folder.
   2. In the copy, set `cwd` to your worktree's `apps/desktop`. Keep `executablePath` (the headless shell above),
      `viewport: { width: 1200, height: 780 }` and `colorScheme: 'dark'`.
   3. Pick your own `E2E_PORT`: not 4317 (the lead's), and not 4318 (Claude Stream's relay default).
   4. Run `nice -n 5 pnpm exec vite build`, then
      `E2E_PORT=<port> nice -n 5 pnpm exec playwright test --config <your copy> <your spec>`.
   5. Give the app made-up data with `installMockIpc(page, scenario)` from `apps/desktop/e2e/support/mock-ipc.ts`,
      and take the picture with `page.screenshot({ path })`.
3. **Compare.** Read the two pictures side by side: what is where, the text, the hierarchy and the spacing. The app is
   built from real components, so the pictures won't match pixel for pixel. The board is the reference for what shows
   and where.
