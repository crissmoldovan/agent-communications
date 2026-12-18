# Screens with their own sidebar (0.37)

Status: approved by the owner on 2026-11-11 ("let's proceed with this and follow them closely, please") from the boards
in `docs/prototypes/2026-11-11-sub-navigation/` (built pages `*.dc.html`, their sources in `parts/`, the audit in
`index.html`). **The boards are normative.** Where this spec is silent, the board decides: its parts, their order,
their words, what each part holds, what a hint says. Copy every word a person reads from the board, unless the app
already says the same thing in other words that a test pins; then keep the app's. Names on the boards are made up.

## 1. What the owner asked

"Rework some screens, like the settings, to have subsections, like a secondary sub-sidebar, because they're way too
long … do an audit of all the screens and see how we could improve the UX by better grouping things into this kind of
sub-side menu that is specific to the screen." The same day: group Messages into threads; filter Messages by account
and by channel within the current workspace; explain why People shows so few and let it be filtered; expose the density
and theme controls.

## 2. The pattern (decisions)

- **N1. One part at a time.** A long screen gets a rail of its parts under its title, on the left. Picking one shows
  only that part. Built once, in `apps/desktop/src/components/ScreenParts.tsx` (`ScreenParts`, `useScreenPart`), on the
  design kit's `Sidebar`; no screen draws its own rail.
- **N2. Not a second main sidebar.** The rail sits on the page's ground; its chosen part is marked in the accent, the
  main sidebar's mark keeps its grey. Title, info button and the screen's own buttons stay where every screen has them
  (`ScreenFrame`).
- **N3. Each part says how it stands:** a short word, a dot or a count (`hint`, `dot`, `count`).
- **N4. Long parts list their own sections** under the part while it is open (`kids`, each the `id` of an element in the
  part). Never a third level.
- **N5. Rare and risky things go last,** apart: Folders under Advanced; Disconnect, Remove, Delete everything at the end
  of their part.
- **N6. It remembers.** Each screen opens on the part the person left it on (`agent-comms.parts.v1` in local storage, a
  convenience only). A link from elsewhere opens the right part, whether the screen was closed or open
  (`navigation.tsx`: `part` on a destination, `useArrival`). Settings' older links (`section`) are part ids.
- **N7. Narrow:** under 820 px of the screen's own room the rail folds into one "Section" button under the title,
  listing the same parts with the same words (container query, never the window's width).
- **N8. List screens get a filter rail** (Messages, People): All, then each channel, then each account, inside the
  workspace chosen, with counts. The state filters (Show: Waiting for you, Handled by an agent…) stay above the list.
- **N9. Each screen moves its sections into parts without changing what they do.** Behaviour, IPC calls, approvals and
  gates are unchanged unless §4 says otherwise. Every info button's sheet lists the parts, as the boards' do.
- **N10. A row keeps its buttons on its first line** (owner, 2026-11-11, `TenantRow` 35e1c331): every new row sizes by
  its own room (`@container`), never by fixed column widths.
- **N11. The rail is a column of its own** (owner, 2026-11-13, on the live install: in the page, under the title, it
  stopped short of the page's foot and stood in the page's margins). In the shell the rail is drawn against the main
  sidebar, the work area's full height, scrolling on its own (`useRailSlot` in `components/Workspace.tsx`); the title,
  info button, banner and the part stay in the page beside it. N7's 820 px is the work area's width
  (`@container/screen`). A page behind an open workspace draws no rail, so only the workspace's own shows. Outside the
  shell (a screen drawn on its own) the rail stays in the page as N1 first had it.
- **N12. Both sidebars resize** (owner, 2026-11-13) while they show their names: a seam (`PaneSeam`) is each one's edge,
  the main sidebar's from 12 to 24 rem (14 to start), the rail's from 10 to 22 rem (13.25 to start), one rail width for
  every screen. Each width is kept in the window's storage beside the editor's panes (`workflows/pane-widths.ts`,
  `sections` and `parts`). The sidebar folded to icons in the editor, and a narrow window's drawer, have no seam.
- **N13. A list and its detail** (owner, 2026-11-13: opening a thread's message "has basically taken me out of this
  shell into a single page… I expected it to be almost like a tree… This should become its own list and detail page
  when one is selected, instead of going to a completely different screen layout"). A list screen is rail | list |
  detail, on `ListDetail` and `ListTree` (`components/ListDetail.tsx`): the list a column of its own after the rail,
  the item opened in the page beside it; under `LIST_DETAIL_MIN_REM` of work area, or outside the shell, one at a time
  with Back. Opening never replaces the screen, and the list keeps its scroll and what is unfolded.
  - **Messages.** The list is the way around and the item beside it is what is read (the owner, 2026-11-14: the list
    was "extremely cramped and very unpleasant to read"). The list column's top holds the screen's heading, one row of
    Search these messages and Read again, and one row of Group into threads and Show (a compact choice, its counts in
    its options). The list is a tree of two levels at most, each row two lines (`RowLines`: its name and when; who and
    where, quiet, with its status as a dot and a word): with threads on, a conversation, then — when it has more than
    one — its exchanges (newest first); a Slack direct message conversation is named by who wrote. A conversation's
    messages are never rows. A message in no thread is a row of its own; a workflow's dry runs are one row that only
    folds, their messages under it. Open beside the list: a conversation or an exchange as a transcript
    (`DetailHeader`, then every message in time order as a chat shows it, under a quiet line for each exchange when
    there are several, the exchange holding what most needs the person marked); each message there opens its story
    (`MessageStory`, its header naming who sent it), with a small way back to the transcript, the row holding it still
    marked. Nothing open: one short title, "Nothing open". An event another screen asks for opens beside the list, the
    conversation holding it unfolded and its row marked.
  - **Exchanges** (`messages/exchanges.ts`, no model): in time order, a message joins the exchange of a message it is a
    known reply to, however late and whichever exchange that is (the owner: "They may come back later, but in between,
    I may have asked another question"); else the exchange of the message before it, when less than 3 hours passed;
    else it starts one. Known replies are ids only: a Slack message whose kept thread is another message's; an agent's
    Slack post in a thread; an agent's sent Gmail reply (its send names the draft, the draft's line names what it
    answers); a Slack acknowledgement that replied. An exchange row is how its first request starts (subject or first
    line, the sender's words), how many messages, who wrote, when it went on, and its latest message's status.
  - **Ask about past messages** is a list and its detail too: the question, From, When and Only from at the list
    column's top; what was found in it, each row opening its story beside it. Because Search keeps only what agents
    read since it was turned on, Fill from the past 30 days (T2) is offered there, compact, whenever there is something
    to fill; a question that finds nothing while there is says so in a few words with the fill, and the offer is not
    repeated above it. Its commands stay the person's, run only on their yes; filled, the question is asked again.
  - **Loading.** The rail draws placeholder rows while its places are read; the list column shows `LoadingRows` while
    the list or a question is read; the detail shows placeholder rows while a story's message is read, and a
    placeholder line where each message of a conversation has text still being read. No spinner stands alone.
  - Nothing reads more than before: a row or a conversation's message reads its text from its channel only when it is
    on screen and nothing kept who it is from, as a card did (owner feedback 2026-11-11), and keeps it nowhere.

- **N14. One home for each thing** (owner, 2026-11-13, on Workspace → an account → What each job uses: "Why do we have
  the accounts here too, when this should be part of the workspace? … Some of these things seem redundant … check and
  double-check everywhere"; "decide and do without asking me"). Each thing is shown and changed in one place; elsewhere
  it is at most a link there.
  1. **Mail, Slack, Resend and WhatsApp accounts belong to a workspace.** The sidebar has no Accounts row. Workspace →
     Accounts is their home: the workspace's accounts, grouped by channel, in a list column (`ListDetail`); opening one
     shows its page beside the list, in the same screen, its parts as tabs under its name (the workspace's rail is the
     screen's only rail, so never a third level). With All workspaces, Workspace has a rail of its own: Workspaces (the
     roll-up) and Accounts (every account, by workspace, any in no workspace last). An older core with no workspaces
     lists every account by channel under the update line. A link to an account (`{ screen: 'workspace', account,
     accountPart }`; the older `{ screen: 'accounts', … }` lands there through `landing`) moves the switcher to the
     account's own workspace, or to All for one in no workspace, and opens it at the part asked for. Everything Accounts
     did stays: add, sign in again, rename, disconnect, the writing profiles, the account's parts, WhatsApp's access.
  2. **Add an account… knows where it is pressed.** In a workspace its title is "Add an account to <name>" and it asks
     only what kind; in All it asks which workspace too, unless there is one; a question with one answer is never asked.
     Linear in a workspace opens its Linear part's own dialog; from All, the Linear page of every workspace.
  3. **AI accounts belong to this Mac.** This Mac → AI accounts is their home: a row is its name, a state chip and its
     actions (sign in, a key, remove); where it is allowed is the chip's hover, never edited there. A workspace has one
     AI part: one row per job (Judging, Describe it, Analyse), each a select of everything on this Mac that can do it,
     allowed here or not; choosing one not yet allowed allows it here first, through the same change, approval and
     terminal, then chooses it. An unchosen job shows the select's "Choose…" and a warn dot on the rail; a job nothing on
     this Mac can do says "None on this Mac", with Set one up (AI accounts). No disabled "not offered yet" choices, no
     "Not chosen" chip. Because a workspace's allowed AI accounts also bound its workflows' sessions, written parts and
     judges (core's wall, `aiAccountEnabledIn`), the AI part keeps a compact Allowed here list, a switch per account;
     turning one off lists the workflows that would stop first, as before.
  4. **The redundancy audit**: a question already answered by where the person is, a choice with one option, and the
     same list or control twice. Fixed with N14: an account row's three ways in (its name's Details, Open ›, its menu)
     are one row; an account page's trail back to a list that stays beside it; its Workspace fact, which the title says;
     its chip where its Sign in again says it; the kind line under a channel's own heading; All workspaces' AI accounts
     row, which the sidebar has; AI accounts' "This Mac, for every workspace" chip; a workspace's own Check again of
     the AI accounts; Enable another…'s list of the AI accounts; Your agents' Per account list; Linear's connect dialog
     asking which workspace from a workspace's own row; Copy to and Move to with one other workspace; a profile's Check
     now and Use a newer file beside its row's own; Your agents' exception asking which account of one; the Queue's
     workflow filter with nothing but All; Set up Jev's Add one on every row under its Open AI accounts. Others are
     their screens' owners' to fix (the builder's report lists them).

## 3. The screens

| Screen | Becomes | Parts, in order |
|---|---|---|
| Settings | rail (board `Settings`) | General · Appearance (new) — group Automations: Event service · Taking messages (one row per account) · Integrations — Search on this Mac (kids: Accounts it keeps, How long, How it's made searchable, Where it's kept, Start again) — group Advanced: Folders |
| One account | rail (board `Account`) | About · What agents may do · In one conversation / For some people · Taking messages · How messages look · Approved in advance (replaces the About / Agents here switch) |
| Accounts list | gone (N14) | Workspace → Accounts, an account's page beside its list |
| Workspace | rail (board `Workspace`; N14) | Set up (only while something is left) · Accounts · Linear · AI · Profile; with All workspaces, a rail of Workspaces · Accounts |
| One workflow | rail (board `Workflow`) | Overview · Runs · Deliveries · Versions · Technical details |
| Doctor | rail (board `Doctor`) | To look at (count) — Each part: Agent Comms · Gmail · Slack · Resend · WhatsApp · Event service, each with a dot and its state |
| Messages | filter rail (board `Messages`) | All messages · Channel: Gmail, Slack… · Account: each account; search, Group into threads, Show above the list |
| People | filter rail (board `People`) | Everyone · by channel · by account; Why so few?, Fill from the past 30 days…, find, sort, Show |
| Your agents | rail (audit) | How people see it · Exceptions · Per account |
| Projects | list, then a rail (audit) | The list becomes short rows; one project opens with Overview · Sessions working in it · What Agent Comms knows · Hints |
| One connection (Tools for agents) | rail (audit) | About · Key · Parts and accounts · Recent activity · Remove (last, apart) |
| Tools for agents, the list | keep | Move to one entry and Bring everything up to date move above the cards, when they apply |
| Deliveries | two tabs (audit) | What was delivered · Who gets events; the fixed help column moves into the info button |

Kept as they are: Overview, Queue, Approvals, Judges, AI accounts, Updates, the workflow designer, the lists. Activity
side by side, and an "on this page" list for a message, run, person or delivery, are later.

## 4. What changes behind the screens

- **T1. Threads.** The event service keeps a message's thread id beside its own ids: migration 42 adds
  `ingest.thread_key TEXT` (null for every older row). Gmail: the thread id the source already has; Slack:
  `<channel>/<thread ts, or the message's own ts when it starts one>`; WhatsApp and Resend: null. An id like the ones it
  keeps, never text. `messages list` gives each entry `thread` (string or null), additively. The app groups by it when
  Group into threads is on (the board's default); a message with no thread shows on its own. Messages caught from then
  on group; older ones stay single.
  - **2026-11-13 (owner: "DMs should be tracked as a thread"):** a Slack direct message's thread is its whole
    conversation. The app groups by the conversation's id (`D…`), read from the event's source or from the message's own
    id (`<channel>/<ts>`), so the messages only an agent read group too, older ones included (`directConversationOf` in
    `apps/desktop/src/messages/read.ts`). A channel's message keeps the event's thread. A long conversation is split
    into its exchanges (N13, board `2026-11-13-conversations`); topics, which a model would read, are later.
- **T2. Fill from the past 30 days.** Once, and only after the person says yes in the app, Search keeps the messages
  agents already read in the last 30 days: the activity record names them per account, and each is read again from
  Gmail or Slack through the account's normal read, then kept exactly as a capture is (same sanitiser, same envelope,
  same accounts Search keeps). It never copies a whole inbox or a whole Slack. A person's action: the app and the CLI,
  never an agent's MCP tool.
- **T3. Appearance in Settings** uses the same `useTheme()` setters and `LOOKS` as the sidebar's Appearance menu, which
  stays, for a quick change.

## 5. Out of scope

New themes beyond the three the app ships; Activity side by side; an "on this page" list for detail pages; changing
what any part does.

## N13. A list and its detail — People and the other lists

Added 2026-11-13, from the owner's words that day: "We need to generalize this main, sub, and sub-sidebars layout
throughout the app. Even when I'm selecting the people, I still retain the sub-sidebar, and then the new sidebar with the
list of people through which I can select remains in place. This should be everywhere, where there's a list with a
sublist and a sub-sublist, and so on." And: "Generally, we need skeletons everywhere things are being loaded." For these
screens it replaces §3's "Activity side by side … later" and §5's "Activity side by side". Messages and Search have a
subsection of their own.

- **N13.1 The list is a column of its own.** Where a list opens one item's page, the list is drawn by `ListDetail`
  (`components/ListDetail.tsx`) in the column after the screen's rail, the window's height, scrolling on its own, its
  width the person's to drag. Its search, Show and filters stay at its top (`header`). The item opens in the page beside
  it, under the screen's title and info button. Opening an item never replaces the screen: the list keeps its scroll,
  its filters and what is folded, and the open item's row is marked (`aria-current`). No Back and no "where you are"
  trail is drawn while both show. A work area under `LIST_DETAIL_MIN_REM`, or a screen drawn outside the shell, shows one
  at a time, with Back.
- **N13.2 Nothing open** shows one quiet line beside the list (`NothingOpen`: Choose a person, Choose a project, Choose a
  connection, Choose a delivery, Choose a workflow, Choose a session). A list with nothing in it says so in its column
  and draws nothing beside it.
- **N13.3 A row** (`ListItem` in `components/ListItems.tsx`) is one button that opens its item, laid out as T1 says.
  What acts on the item without opening it (its More menu, Its run) sits beside the row, and what a stopped workflow's
  fix needs sits under it: never inside the row's button. A row named for a screen reader ("Open Acme site") is
  described by what it shows, the chips' meanings among it; a chip inside a row takes no focus of its own.
- **N13.4 An item with parts of its own** (a project, a connection, a workflow) draws its rail in the column after the
  list (`DetailRails` in `components/Workspace.tsx`, the `screen-detail-rail` column): sidebar, the screen's rail if it
  has one, the list, the item's parts, the part. N7, N11 and N12 apply to it as to a screen's rail.
- **N13.5 Skeletons.** While a list is read, its column shows placeholder rows (`LoadingRows`) and is marked busy; a
  rail whose parts come from a read shows `loading`; an item's page shows `DetailLoading` until its read answers, and a
  part's own reads (a project's sessions, a delivery's tries, a dry run's record) show placeholder rows in their place.
  No bare spinner stands for a list, a page or a part. A button's own `loading`, for an action in progress, stays.
- **N13.6 Links** that open one of these items (`people.person`, `projects.project`, `connections.connection`,
  `deliveries.delivery`, `workflows.rule`) open it beside its list, the list read as the screen opens.

| Screen | The list, and its top | Beside it |
|---|---|---|
| People | after its rail (N8): Why so few? and Fill from the past 30 days…, find, sort and Show at the top | the person's page, at a reading width; a message opened from it shows in its place, with its own way back |
| Projects | the projects, by workspace in All; each row's More menu beside it | the project, its parts rail after the list; Add a project… stays in the title row |
| Tools for agents | how many and Add a connection… at the top; what the last act came to, Undo, Move to one entry and Bring everything up to date above the cards | the connection, its parts rail after the list |
| Deliveries | What was delivered: the dry-run chip, Show and a workflow's narrowing at the top; Its run beside a row. The two tabs stay above the page | the delivery |
| Workflows | Show at the top; each card's More menu beside it, a stopped workflow's fix under it | the workflow, its parts rail after the list; New workflow… stays in the title row |
| Activity | the time range and Read again at the top | the session's timeline |

Left as they are, because none is one item of a list: the workflow designer and a run's page (full-window workspaces
over the screen, on a canvas: a workflow's Runs and a delivery's Its run still open them); Add a project…, Add a
connection…, Add a subscriber…, the rule editor and Analyse (tasks, which take the page); Who gets events (rows that act
where they are, with no page of their own); Tools for agents before core 0.35.0 (a table of apps by server). Accounts and
an account's page are the workspace design's.
