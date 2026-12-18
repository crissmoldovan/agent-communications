# Move an account to another workspace — notes for the board

Board: `move-account.html`. Prototype only; every name, address and workflow is made up (Acme Studio, Globex, Globex HQ,
`globex-requests`, `bug-reports`, `daily-digest`, `site-fixes`). Move to… for an account already in a workspace: today
only an account in no workspace can be moved, and core refuses the rest. Paths are on `feat/0.37-ws-screens` at
20626d155.

## States

| State | What it shows |
|---|---|
| `page` | Globex HQ, a Slack team on its own app, in Acme Studio; its name for agents is `acme/slack-2`. |
| `menu` | Its ⋯: Sign in again, Open writing profile, Copy name for agents, Move to…, then Disconnect…. |
| `sheet` | Move Globex HQ to another workspace?: Move it to (Globex · Personal), Name `acme/slack-2 → globex/slack` (ⓘ), Goes with it, These workflows stop (all four that watch it), Keep it in Acme Studio · Move it, and stop 4 workflows. |
| `confirm` | The approve card: Workspace Acme Studio → Globex, Name, Stops 4 workflows, Exact change folded; Cancel · Approve. |
| `macos` | Approve: macOS asks it's you. |
| `done` | The switcher shows Globex; Globex HQ is in its Accounts, `globex/slack`; "Globex HQ is now in Globex. bug-reports, daily-digest, globex-requests and site-fixes stopped." |
| `personal` | Personal picked: the name becomes `personal/slack`. |
| `nothing` | No workflow uses it, so nothing stops; the button is Move it. |
| `unread` | What would stop could not be read, so nothing has changed; Move it is off. |
| `refused-profile` | Acme, signed in through Acme's Slack app (its profile): it stays in Acme Studio; connect it again where you want it. |
| `refused-gone` | Globex was removed between the sheet and Approve: "Nothing was moved: no workspace called “globex”". |
| `refused-today` | What a core from before 28 Nov says to any placed account: "Nothing was moved: a mailbox or account stays in its workspace". |

The presses work: ⋯ → Move to…, Globex or Personal, Move it…, Cancel, Approve → Touch ID → done, Esc.

## Code facts it rests on

**Move to… today, and its rules.**
- Only for an account in no workspace: Workspaces → Not in a workspace, a Move to… menu of the workspaces
  (`apps/desktop/src/screens/tenant/AllWorkspaces.tsx:300-318`, `unplaced`), whose change waits on the approve card and is
  approved in the app with `appApproval` (`useMoveTo`, `:334-405`; IPC `tenantMove`, `apps/desktop/src/ipc.ts:1364`).
  "Nothing was moved: …" is its copy (`AllWorkspaces.tsx:73`).
- Core: `tenantMoveChange` (`packages/core/src/operations/tenants.ts:531-578`), CLI `agentcomms workspace move`, MCP
  `comms_tenant_move`, one `capabilities.json` row (`core.tenant.move`). It writes the account's `tenant` stamp. `moveOf`
  (`:487-512`) refuses `all`, an account or workspace that isn't there ("no workspace called …", `:192-194`), and **an
  account already placed**: "a mailbox or account stays in its workspace", `ACCOUNT_PLACED`, hint "…disconnect it and
  connect it again there". Every move is a change approved first, planned again at the claim from the file as it is
  then (`:557-566`), audited as `tenant.move`. Its preview's effects: "joins the workspace …: its workflows, projects and
  agents may use it from then on, and those of Personal no longer may" (`:547-556`); the board's exact change follows it.
- Membership: the stamp, else the name's word, else Personal (`packages/core/src/tenants.ts:161-174`).
- The owner's rule **WS3** (`docs/superpowers/specs/2026-11-06-workspaces-design.md:120-123`): "There is no 'move to
  another workspace': disconnect and connect again", with the 16 Nov exception for an account in no workspace. WS24 says
  WS3's reason is sign-ins and keys (`:291`). The screens design §4a repeats it (`2026-11-16-screens-rework-design.md:89-106`).

**What goes with it.**
- Its name: a name's first word is its workspace. A rename to another word is refused by the workspace the account is
  in now, not by its old name (`packages/core/src/names.ts:245-258`), so once stamped, `acme/slack-2 → globex/slack` would
  pass; former names keep pointing at its id (`names.ts:265-271`); agent rules follow the id (`behaviourRenamed`,
  `:263`). Left unrenamed, `doctor` reports a stamp that disagrees with the name (`tenantStampMismatches`,
  `tenants.ts:292`). The next number when the name is taken is Add an account's rule (`nameHere`,
  `AddAccountJourney.tsx:138`).
- Its sign-in: the token, bot token and client secret are kept by account id or app id (`secretRefFor(accountId)`,
  `packages/slack/src/operations/signin.ts:1310`; `slack/bot-token/<accountId>` and `slack/client-secret/<appId>`,
  `workspaces.ts:624-634`), so nothing is signed in again.
- Its settings (what agents may do, Taking, Look, replies approved in advance) are the account's own, on its page's tabs
  (`screens/accounts/AccountPage.tsx`).
- Its messages and search: core reads an account's workspace by its id (`tenantOfAccountId`, used by
  `core/src/operations/search.ts`, `activity-*.ts`, `take-flow.ts`).

**What stops.**
- A workflow's workspace is its trigger accounts' one workspace, worked out, never stored (WS18, design `:187-190`); its
  runs, deliveries, queue items and cases go with it (WS19, `:192`).
- The wall (`packages/events-daemon/src/runtime/wall.ts`) checks every reference a workflow makes against that workspace:
  trigger accounts, targets, subscribers, folders, lanes, projects, AI accounts, Linear, chains, Linear teams
  (`domain/wall-refs.ts`). Trigger accounts of two workspaces are no workspace, and that stops (`workspaceOfLiveAccounts`,
  `wall.ts:211`; `wallProblems`, `:240`). A stop is `WALL_CROSSED` (`wallRefusal`, `:134`).
- So after a move, a workflow that watches only this account is in the new workspace, and stops if it names anything of
  the old one (`bug-reports`: Acme Linear; `site-fixes`: the project `site`); one that also watches another of the old
  workspace's accounts stops (`daily-digest`); one that names nothing else would go on there (`globex-requests`).
- **28 Nov, the owner:** none goes on. Every active workflow that watches the account stops, and is approved again in
  its new workspace (WS23), so `globex-requests` stops too, and each stop's line is "It watches this account.". The wall
  alone does not stop `globex-requests`: it stops what crosses, and is no longer stopped once the gap is fixed (WS22).
  What stops a workflow until it is approved again is `workflow disable` (`revocations.ts`, `disableRule`: its versions
  are revoked, and `workflow enable` prepares a new approval), the stop a restored database uses for every workflow.
  The move uses that one, and no other kind of stop.
- Which workflows watch an account: active rules' `accountIds` (`workflowsOnAccount`,
  `screens/accounts/disconnect.tsx:45`). The wall reads the configuration it is given (`wallContext(database, config)`,
  `wall.ts:168`), so what would stop is the wall over the move's planned configuration.
- The sheet and its words are the project move's (`screens/tenant/MoveProjectSheet.tsx`: Move it to, Keep it in …, Move
  it, and stop N workflows, "… is now in …. … stopped.", "It starts its sessions in …") and the take-out sheet's
  (`TakeOutSheet.tsx:12-32`: These workflows stop, Stops, No workflow uses it, so nothing stops., What would stop could
  not be read, so nothing has changed.).

**Accounts an organisation signs in.**
- A Slack team connected through an organisation profile's app records that `organisation`, and signing it in again
  uses that profile's app (`packages/slack/src/operations/changes.ts:277-296`). A Gmail mailbox's Google client may be an
  organisation's too (`packages/gmail/src/operations/inboxes.ts:67`). Moved, either would still sign in as the old
  organisation's.

## What building it needs (found while drawing)

1. Core: `moveOf` stops refusing a placed account, and renames it to the new workspace's word in the same write, both in
   the preview.
2. A read of what stops: every active workflow that watches the account (`workflows list`'s `accountIds`, as
   `workflowsOnAccount` reads it), and, as the move applies, each one stopped with `workflow disable`. With every one
   stopping (28 Nov), the wall over the planned configuration is no longer needed.
3. The account page's ⋯ gets Move to…. Linear connections keep their own workspace in the events store and are not part
   of this board.

## Design calls (mine)

- Move to… sits in ⋯ above Disconnect…, as Projects has Move to another workspace….
- The sheet is the project move's: where to, the new name, Goes with it, These workflows stop, each with one line why;
  then the approve card, then macOS.
- An account signed in through an organisation's app is refused with one line, not hidden, so the reason is seen.
- The status line after the move names what stopped, as the project move's does.

## Questions only the owner can answer

1. WS3 is your rule: an account is never moved, you disconnect it and connect it again. This board undoes it for a
   placed account. Change WS3?
2. A workflow that watches only this account goes with it and keeps its approval; the wall then checks everything it
   names against the new workspace. Or should every workflow that watches it stop, to be approved again there? (WS23: "A
   move that kept the approval would be the wall's one door.")
3. An account signed in through an organisation's app (its profile's Slack app or Google client): keep it where it is,
   as the board does, or let it move?

**The owner's answers, 28 Nov** (their decisions on the boards, 8b):

1. **WS3 changes.** An account already in a workspace may be moved with Move to…, as the board draws. Its sign-in and
   settings go with it. Its name for agents changes to the new workspace's word (`acme/slack-2 → globex/slack`), taking
   the next free number as Add an account does, and its former names keep pointing at its id.
2. **Every workflow that watches it stops, and is approved again in its new workspace (WS23).** The move lists them
   before the approval; the sheet's These workflows stop lists every one. The state where a workflow goes on there and
   keeps its approval is dropped: `globex-requests` now stops too.
3. **An account on an organisation's app stays where it is,** with one line saying so (`refused-profile`): a Slack team on
   an organisation profile's Slack app, and a Gmail mailbox on an organisation's Google client.
