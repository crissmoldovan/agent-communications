# Screens with their own sidebar — build plan

**Spec:** `docs/superpowers/specs/2026-11-11-sub-navigation-design.md`. **Boards (normative):**
`docs/prototypes/2026-11-11-sub-navigation/` — open the built `<Name>.dc.html` pages in a browser to see them work; read
their sources in `parts/boards/<Name>.html|js|json` (markup, logic, sample data) and `parts/subnav.css` (rail and row
styles). `index.html` is the audit, with the parts of the screens that have no board.

**Shared pieces, already built (do not change their behaviour; extend only if a board needs it, and say so):**
- `apps/desktop/src/components/ScreenParts.tsx`: `ScreenParts({ label, groups, current, onPick, foot?, menuWord?,
  children })`, `ScreenPart` (`id, name, hint?, hintTone?, dot?, count?, countTone?, kids?`), `ScreenPartGroup`
  (`caption?, parts`), `useScreenPart({ key, parts, fallback, screen?, match?, initial? }) → { part, pick }`.
  Test: `src/test/screen-parts.test.tsx`.
- `apps/desktop/src/navigation.tsx`: destinations carry `part` (Settings: `section`, one of `SETTINGS_PARTS`),
  Deliveries `tab`, new `doctor`, `projects`, `connections` destinations; `useArrival(screen, arrive, match?)` takes a
  destination asked for a screen that is already open.

## Global constraints

- Follow the boards closely: parts, order, words, hints, what each part holds. Where the app already has a section, move
  it into its part without changing what it does (same IPC calls, approvals, gates, refusals).
- Words come from the boards; never invent copy where a board has some. No explanatory paragraphs on pages: the info
  button (`help` on `ScreenFrame`) holds them, and lists the parts as the board's info sheet does.
- Made-up names only, in tests and fixtures. Never real mail, addresses, tokens or ids.
- Never send email, post to Slack or send through Resend. Never read `~/.agentcomms`, the real state folder, or any
  secret. Tests inject a temporary home.
- Rows: size by their own room (`@container`), as `screens/tenant/TenantRow.tsx` does; buttons never drop onto a line of
  their own.
- Anything a sender controls passes through the HTML sanitiser and the untrusted-content envelope
  (`UntrustedText` on screen) before it is shown.
- Work only in your own worktree. Never touch the shared checkout, never
  `git stash`, `reset` or `checkout --` anything you did not write. Never a plain `pnpm install` (if you must install:
  `pnpm install --frozen-lockfile --offline --filter '!@agentcomms/events-laya-runtime'`).
- Commit messages: conventional (`feat(desktop): …`), plain words, and **no AI attribution of any kind** — no
  Co-Authored-By naming Claude or Anthropic, no "Generated with", no mention of Claude, Anthropic or an AI tool.
  Stage files by explicit path.
- Lean checks (the owner asked for speed): run under `nice -n 10`. In `apps/desktop`: `pnpm exec tsc --noEmit -p .`,
  `pnpm exec biome check <files you touched>`, the vitest files for your screens, then the whole app suite once at the
  end (`pnpm exec vitest run`, about two minutes). Do not run other packages' full suites. Update the e2e specs your
  change breaks (`apps/desktop/e2e/*.spec.ts`; grep them for your screens' headings) and run just those specs:
  `pnpm exec vite build && E2E_PORT=<your port> pnpm exec playwright test -c <a scratch config> <spec>` with a config
  like the base one whose projects set `launchOptions.executablePath` to the headless shell already in Playwright's
  cache (`chromium_headless_shell-1254`; never install a browser). Keep the scratch config outside the repository.
- A screenshot of each screen you rebuilt, at 1280 and 860 wide, from that e2e setup (mock IPC), saved outside the repo,
  and the paths in your report, so the lead can compare with the boards.

## Builder S — Settings and Doctor (worktree `v037-sn-settings`, branch `feat/0.37-sn-settings`, E2E port 4201)

1. Settings (`screens/Settings.tsx`) becomes the board `Settings`: rail per spec §3, `useScreenPart({ key: 'settings',
   screen: 'settings', parts: SETTINGS_PARTS… })`. General holds "This app" (AppUpdater, LoginItem). Appearance is new:
   theme cards Soft / Cue / Terminal with their swatches, Light / Dark / Same as this Mac, Typeface Inter / SF Pro
   (under Soft), Density Smallest…Largest (`DENSITIES` from `@cueplusplus/tokens`, the board's words), and the live
   sample; it uses `useTheme()` and `LOOKS` / `rememberSoftFace` exactly as `components/AppearanceMenu.tsx` does (share
   the pick logic rather than copy it). The sidebar's Appearance menu stays.
2. Taking messages becomes one row per account with Change… expanding it, as the board draws it (`TakingSettings.tsx`'s
   behaviour unchanged). Event service, Integrations, Search on this Mac (with the five kids as anchors inside it:
   give each section an `id`), Folders under Advanced. Remove the parts' own `takeDestination` scrolling where the part
   now opens instead. Hints and dots per the board (Event service On / Paused / Stopped; Taking messages n of m;
   Integrations Ready; Search On / Off; Appearance the theme's name).
3. Doctor (`screens/Doctor.tsx`) becomes the board `Doctor`: "To look at" (count, problems first, each with its fix
   and a way to its part), then "Each part" with a dot and a hint per product (All good / 1 warning / 1 problem), one
   product's checks shown at a time; Refresh and Check Gmail stay; the rail's foot says when it was checked.
4. Tests: `settings.test.tsx`, `event-service-settings.test.tsx` (its section order assertion becomes the rail's),
   `integrations`, `taking`, `search`, `doctor.test.tsx`; e2e `settings.spec.ts`, `doctor.spec.ts`,
   `screen-top.spec.ts`, `events-judges.spec.ts`, `overview.spec.ts`. Add tests for Appearance (each choice calls the
   setter) and for a link opening a part while Settings is open.

## Builder A — One account, Workspace, Your agents (worktree `v037-sn-accounts`, branch `feat/0.37-sn-accounts`, port 4202)

1. One account (`screens/accounts/AccountPage.tsx`, `AgentsHere.tsx`) becomes the board `Account`: the About / Agents
   here switch goes; the rail's parts per spec §3 ("In one conversation" for Slack, "For some people" for Gmail, as the
   board switches), Disconnect last in About. `useScreenPart({ key: 'account', screen: 'accounts', initial })`: the
   screen's own reader of `{ screen: 'accounts', account, part }` passes `part` as `initial`. The account page's first
   crumb says "Accounts".
2. Workspace (`screens/tenant/WorkspacePage.tsx`) becomes the board `Workspace`: Set up (only while something is
   left: `WhatIsLeft`), Accounts, Linear (`LinearHere`, and the Linear page it opens), AI accounts, What each job uses,
   Profile (the profile page that hides behind `ProfileChip` today). With All workspaces chosen: the list of
   workspaces, no rail. `TenantProvider`'s `openSection` keeps working (map its sections to parts).
3. Your agents (`screens/YourAgents.tsx`): rail How people see it · Exceptions · Per account (audit; no board — follow
   the rail pattern and the Account board's look).
4. Tests: `account-page.test.tsx`, `accounts.test.tsx`, `account-names.test.tsx`, `tenant-pages.test.tsx`,
   `your-agents.test.tsx`, and e2e specs that open these.

## Builder W — Workflow, Deliveries, Projects, Tools for agents (worktree `v037-sn-workflows`, branch `feat/0.37-sn-workflows`, port 4203)

1. One workflow (`screens/events/RuleDetail.tsx`) becomes the board `Workflow`: Overview (plain words, the facets, the
   last 7 days), Runs, Deliveries, Versions, Technical details. `useScreenPart({ key: 'workflow', screen: 'workflows',
   match: (d) => d.rule === <this rule> or undefined })`.
2. Deliveries (`screens/Deliveries.tsx`): two tabs, What was delivered · Who gets events (`tab` destination); the
   fixed help column moves into the info button. A delivery's page and a run's page open as today.
3. Projects (`screens/Projects.tsx`): the list becomes short rows (`TenantRow`); one project opens a page with a rail
   Overview · Sessions working in it · What Agent Comms knows · Hints (`projects` destination with `project`, `part`).
4. One connection (`screens/connections/ConnectionPage.tsx`): rail About · Key · Parts and accounts · Recent activity ·
   Remove (last, apart; "Back to separate entries" stays where it applies). The list
   (`connections/McpConnections.tsx`): Move to one entry and Bring everything up to date move above the cards when
   they apply.
5. Tests: `events-rules.test.tsx`, `workflow-views.test.tsx`, `screens-split.test.tsx` (Who before What becomes
   tabs), `events-deliveries`, `subscribers`, `projects.test.tsx`, `mcp-connections.test.tsx`, `connections.test.tsx`;
   e2e specs that open them.

## Builder M — Messages and threads, People's filters (worktree `v037-sn-lists`, branch `feat/0.37-sn-lists`, port 4204)

1. Event service (spec T1): migration 42 `ingest-thread-key-v1` adds `ingest.thread_key TEXT` (with a CHECK like its
   neighbours'), written at both ingest INSERTs (`runtime/source-worker.ts`, `runtime/source-owner-work.ts`) from the
   occurrence's thread id (Gmail `threadId`; Slack `<channel>/<threadTs ?? ts>`; others null); `MessageEntryV1` gains
   `thread: string | null`; `messages list` selects it. Check the Rust side (`src-tauri/src/allowlist.rs`'s
   `eventsMessagesList`) passes the new field through, and the desktop's types (`messages/read.ts`). Run the daemon
   tests you touched, `test/built-surfaces.test.ts`, the migration tests, and the scripts
   `verify:events-phase-e-tests` and `verify:events-phase-e-prerequisites` (run their node commands directly). If a
   `schema_version` pin or a migration count is asserted anywhere (grep `41`), update it.
2. Messages (`screens/Messages.tsx`) becomes the board `Messages`: the filter rail (All messages · Channel · Account,
   with counts; an account's count tinted while one of its messages waits for you) replaces the Account dropdown;
   search box, "Group into threads" switch (on by default), Show above the list; thread rows that expand, as the board
   draws them. Messages without a thread show on their own. The rail's menu word is "Show" only if the board says so;
   else "Section".
3. People (`screens/search/People.tsx`) becomes the board `People` except Fill from the past 30 days (Builder F's): the
   filter rail (Everyone · channel · account), "Why so few?" (the board's words, in the info sheet or where the board
   puts it), find, sort, Show tabs (Waiting for you, From outside…, as the board has).
4. Tests: `messages.test.tsx` and its neighbours, `search.test.tsx`, `people-names.test.tsx`; add tests for grouping,
   the filter rail and the find/sort.

## Builder F — Fill Search from the past 30 days (starts when a builder above finishes; branch `feat/0.37-sn-fill`)

Spec T2, end to end: the operation in `packages/core/src/operations` (reads the activity record of the last N ≤ 30
days, for the accounts Search keeps, re-reads each named message through that channel's normal read path and captures
it exactly as `captureForSearch` does), a CLI command, a `capabilities.json` row (CLI only, or with the parity rules in
CONTRIBUTING "Adding a capability"), the desktop IPC kind and Rust allowlist entry, and People's offer row with its
confirm. Investigate first how a core operation can read a Gmail or Slack message today; if it needs a channel package
change, write the design in five lines and stop for the lead's word before coding. Security-edged: one review after.

## Report (every builder)

What you built per screen, the commits (sha and subject), the checks you ran with their exact results (counts), the
e2e specs updated and their results, screenshot paths, anything the boards asked for that you could not do and why,
and anything you changed in the shared pieces.
