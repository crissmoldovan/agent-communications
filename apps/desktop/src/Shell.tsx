import { AppShell, PaneSeam, Sidebar, Tooltip } from '@cueplusplus/ui';
import {
  Activity as ActivityPulse,
  Bot,
  Building2,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  FolderGit2,
  History,
  Inbox,
  LayoutDashboard,
  MessagesSquare,
  Plug,
  RefreshCw,
  Scale,
  Search,
  Send,
  Settings,
  Sparkles,
  Stethoscope,
  UserRound,
  Users,
  Workflow,
} from 'lucide-react';
import { type ComponentType, type ReactNode, useCallback, useEffect, useState } from 'react';
import { useAppBuild } from './app-build.ts';
import { NewTag } from './components/NewTag.tsx';
import { QueueBadge } from './components/QueueBadge.tsx';
import { DevBuildBand, TestBuildBand, TestProfile } from './components/TestBuild.tsx';
import { NavRailContext, WorkspaceHost } from './components/Workspace.tsx';
import { type Screen, SECTION_GROUPS, SECTION_OF, SECTIONS } from './copy.ts';
import { useAppData } from './data.tsx';
import { isMac } from './platform.ts';
import { usePreload } from './preload.ts';
import { AdoptSheet } from './screens/tenant/AdoptSheet.tsx';
import { Switcher } from './screens/tenant/Switcher.tsx';
import { TenantProvider } from './screens/tenant/TenantProvider.tsx';
import { WorkspaceCog } from './screens/tenant/WorkspaceCog.tsx';
import { readPaneWidth, remPx, writePaneWidth } from './workflows/pane-widths.ts';

const ICONS: Record<Screen, ComponentType> = {
  workspace: Building2,
  'ai-accounts': Sparkles,
  overview: LayoutDashboard,
  'active-work': ActivityPulse,
  queue: Inbox,
  messages: MessagesSquare,
  people: UserRound,
  projects: FolderGit2,
  search: Search,
  accounts: Users,
  connections: Plug,
  approvals: CheckCheck,
  activity: History,
  agent: Bot,
  updates: RefreshCw,
  workflows: Workflow,
  judges: Scale,
  deliveries: Send,
  doctor: Stethoscope,
  settings: Settings,
};

export const RAIL_COPY = {
  collapse: 'Collapse sidebar',
  expand: 'Expand sidebar',
  resize: 'Resize the sections',
} as const;

/**
 * The sidebar's width while it shows the sections' names, in rems (the owner, 2026-11-13: resizable while expanded):
 * cue-ui's own to start, and the least and most a drag leaves it.
 */
const SECTIONS_REM = { start: 14, min: 12, max: 24 } as const;

/**
 * The icon rail's width (the owner's third look at 0.37 round 3: cue-ui's 3.5rem, with each item as wide as the column,
 * left the icons off the rail's middle): a square of the row's height (`--cue-control-md`), the same space either side
 * of it, and the rail's one-pixel edge. `styles.css` makes each item that square; every length is a token.
 */
export const RAIL_WIDTH = 'calc(var(--cue-control-md) + 2 * var(--cue-space-3) + var(--cue-border-width))';

/**
 * Where the person's choices are kept: the sidebar folded to icons in the workflow editor, or not, and everywhere else
 * (the owner, 2026-11-13: "I do not see a collapse button for the left main menu… there should be"). The editor folds at
 * first, for the canvas's room; every other screen shows the names at first.
 */
const RAIL_KEYS = { editor: 'agent-comms.editor-rail', screens: 'agent-comms.nav-rail' } as const;

/** Whether the sidebar is folded where `where` says: as last chosen, else as it starts. Storage may be missing or refuse. */
function readRail(where: keyof typeof RAIL_KEYS): boolean {
  const start = where === 'editor';
  try {
    const kept = localStorage.getItem(RAIL_KEYS[where]);
    return kept === null ? start : kept === 'icons';
  } catch {
    return start;
  }
}

function keepRail(where: keyof typeof RAIL_KEYS, railed: boolean): void {
  try {
    localStorage.setItem(RAIL_KEYS[where], railed ? 'icons' : 'names');
  } catch {
    // Not kept: the choice holds until the app quits.
  }
}

/** Where the screens a person has opened are kept, so a "New" tag clears once its screen has been opened (S3). */
const SEEN_KEY = 'agent-comms.seen-new';

/** The new sections opened before: as kept, else none. Storage may be missing or refuse. */
function readSeen(): ReadonlySet<string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
    return new Set(Array.isArray(kept) ? kept.filter((each): each is string => typeof each === 'string') : []);
  } catch {
    return new Set();
  }
}

function keepSeen(seen: ReadonlySet<string>): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
  } catch {
    // Not kept: the tag shows again after the app restarts.
  }
}

/** The sections new in this release whose screen has been opened, kept as each opens (screens rework design S3). */
function useSeenNew(screen: Screen): ReadonlySet<string> {
  const [seen, setSeen] = useState(readSeen);
  const section = SECTION_OF[screen] ?? screen;
  useEffect(() => {
    if (!SECTIONS.some((each) => each.screen === section && each.isNew === true)) return;
    setSeen((before) => {
      if (before.has(section)) return before;
      const next = new Set(before).add(section);
      keepSeen(next);
      return next;
    });
  }, [section]);
  return seen;
}

/**
 * Supbuddy's shell (DA2, DA3): a header that drags the window, holding the appearance menu, and a sidebar of the
 * sections in their five groups (0.37 test round 3, spec §5.1), Settings last in This Mac, Queue's with its open count
 * and a new section's with a New tag. On macOS the header leaves the traffic lights their room.
 *
 * The redesign's frame (the desktop design, D3 and §9): the header is no bar of its own but the top of the two columns
 * under it, the brand over the sidebar's ground and the menu over the page's, and text the screens leave unsized is the
 * rung's body size. Each is a token, so every theme paints it in its own colours.
 *
 * The frame stays put (the owner, 2026-11-18): a screen's rail of parts never folds into a menu, and the sidebar folds to
 * its icons only when the person folds it ("the leftmost panel collapses automatically… That should not happen"). Where
 * room is short the list and the item beside it narrow instead, and the window is never narrower than the sidebar, a
 * rail, a list and its detail at their least (`MIN_WINDOW_PX`).
 *
 * While the workflow editor is open (a workspace that asks for it, `Workspace`'s `rail`), the sidebar folds to an
 * icon rail, so the canvas has the window's width (0.37 round 3, the owner's second look: at 1000 pixels the canvas was
 * narrower than the properties). Each icon keeps its section's name, for a screen reader and as a tooltip; a button at
 * the rail's top shows the names again, and the choice is kept for the next time. Leaving the editor gives the
 * sidebar back as it was. Nothing in the rail is wider than its icons, and everything in it is on one axis: each
 * section a square with its icon in the middle (`styles.css`), the rail that square with even space either side
 * (`RAIL_WIDTH`), the brand's chip over it, the test profile at the foot a flask (`TestProfile`), and a badge laid over
 * its square's corner (`QueueBadge`). Each says its words to a screen reader, and its name on hover.
 *
 * The switcher sits at the sidebar's top with the cog beside it (screens rework design 2026-11-16, §4), which opens the
 * workspace's settings; a section's "New" clears once its screen has been opened, and the icon rail shows none (S3).
 *
 * The local test build (0.32.0, spec §3.7) is told apart: an orange band across the top, which then holds the traffic
 * lights; the brand Agent Comms Test with an orange chip and a stripe down the sidebar; and the test profile's folder
 * at the sidebar's foot. A release build, or one that cannot say which it is, shows none of them.
 */
function ShellFrame({
  screen,
  onScreen,
  mac = isMac(),
  children,
}: {
  screen: Screen;
  onScreen: (screen: Screen) => void;
  mac?: boolean;
  children: ReactNode;
}) {
  const build = useAppBuild();
  const test = build?.isTest === true ? build : null;
  // A dev build (0.37 round 4): the release's identifier, from a commit; marked by its own band and chip.
  const dev = test === null && build?.isDev === true ? build : null;
  const { installation } = useAppData();
  const installed = installation.state === 'ready' ? installation.value : null;
  // How many open workspaces ask for the rail, and the person's own choice while one does.
  const [asking, setAsking] = useState(0);
  const askRail = useCallback(() => {
    setAsking((count) => count + 1);
    return () => setAsking((count) => count - 1);
  }, []);
  const [editorRail, setEditorRail] = useState(() => readRail('editor'));
  const [screensRail, setScreensRail] = useState(() => readRail('screens'));
  const [sectionsWidth, setSectionsWidth] = useState(() => readPaneWidth('sections'));
  const keepSectionsWidth = (next: number) => {
    setSectionsWidth(next);
    writePaneWidth('sections', next);
  };
  const rem = remPx();
  const seen = useSeenNew(screen);
  const inEditor = asking > 0;
  const railed = inEditor ? editorRail : screensRail;
  // A release build on macOS draws the traffic lights over the window's top, with no band to hold them: they need a
  // strip of their own.
  const lights = mac && test === null && dev === null;
  const chooseRail = (next: boolean) => {
    if (inEditor) setEditorRail(next);
    else setScreensRail(next);
    keepRail(inEditor ? 'editor' : 'screens', next);
  };
  const item = (target: Screen, label: string, isNew?: true) => {
    const row = (
      <Sidebar.Item
        key={target}
        icon={ICONS[target]}
        active={(SECTION_OF[screen] ?? screen) === target}
        onClick={() => onScreen(target)}
        // What waits for the person (the Queue's open items and the messages nobody took, now Active work's Waiting for
        // you), once there is one, and a section new in this release's "New" (0.32.0) until its
        // screen has been opened; the icon rail shows no New (S3).
        {...(target === 'active-work'
          ? { badge: <QueueBadge /> }
          : isNew && !railed && !seen.has(target)
            ? { badge: <NewTag /> }
            : {})}
      >
        {label}
      </Sidebar.Item>
    );
    if (!railed) return row;
    // Folded to its icon, a section says its name on hover and on focus as well as to a screen reader.
    return (
      <Tooltip.Root key={target}>
        <Tooltip.Trigger render={row} />
        <Tooltip.Content side="right">{label}</Tooltip.Content>
      </Tooltip.Root>
    );
  };
  return (
    <NavRailContext.Provider value={askRail}>
      <AppShell.Root
        className={mac ? 'app-macos text-(length:--cue-text-body)' : 'text-(length:--cue-text-body)'}
        rail={railed}
        railWidth={RAIL_WIDTH}
        {...(sectionsWidth === null ? {} : { navWidth: `${sectionsWidth}px` })}
        onRailChange={chooseRail}
      >
        {test === null ? null : <TestBuildBand build={test} mac={mac} />}
        {dev === null ? null : <DevBuildBand build={dev} mac={mac} />}
        {/*
         * No app bar (owner feedback 2026-10-30: the brand and the palette above every screen wasted the top of the
         * window). On macOS the traffic lights need a strip of a title bar's height to sit on and drag the window by:
         * a build's band is that strip; a release, with no band, gets this one, with nothing on it.
         */}
        {lights ? (
          <div
            aria-hidden="true"
            data-slot="window-strip"
            data-tauri-drag-region=""
            className="h-7 shrink-0 select-none bg-sunken [-webkit-app-region:drag] [app-region:drag]"
          />
        ) : null}
        <AppShell.Body className="relative">
          {/*
           * The sidebar's own fold (the owner, 2026-11-14: "a toggle that kind of floats to the right of the sidebar"): a
           * small round button on the sidebar's edge, below the switcher and its cog (screens rework design §4: lower on the
           * seam, away from the chevron and the cog), that folds the names to icons and shows them again. It
           * sits on the edge whatever the sidebar's width (`--cue-nav-width`), over the seam that resizes it, never in the
           * sidebar's rows. A narrow window's drawer has none.
           */}
          <button
            type="button"
            data-slot="rail-toggle"
            aria-label={railed ? RAIL_COPY.expand : RAIL_COPY.collapse}
            aria-expanded={!railed}
            title={railed ? RAIL_COPY.expand : RAIL_COPY.collapse}
            onClick={() => chooseRail(!railed)}
            style={{ left: 'var(--cue-nav-width)' }}
            className="absolute top-[5.5rem] z-30 flex size-6 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-surface text-fg-muted shadow-sm transition-colors duration-fast hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus max-md:hidden"
          >
            {railed ? (
              <ChevronRight aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronLeft aria-hidden="true" className="size-3.5" />
            )}
          </button>
          {/* One ground per section glides to the screen that opens (cue-ui 0.34.0). The narrow window's drawer draws each
            item's own: the shell keeps the glide to the column. */}
          <AppShell.Sidebar
            aria-label="Sections"
            drawerTitle="Sections"
            collapsible={false}
            indicator
            // With its names shown, the seam after it is its edge.
            className={`${test === null ? 'bg-sunken' : 'bg-sunken shadow-[inset_3px_0_0_var(--cue-warn)]'}${railed ? '' : ' border-r-0'}`}
          >
            {/*
             * The workspace shown, first (design 2026-11-06-workspaces §12): a view of the whole app, which only looks; and
             * beside it the cog to its settings (screens rework design §4). Folded to icons, the cog sits under it.
             */}
            <div
              data-slot="switcher-row"
              className={`flex min-w-0 items-center ${railed ? 'flex-col gap-(--cue-space-1)' : 'gap-(--cue-space-1) pr-(--cue-space-2)'}`}
            >
              <div className="min-w-0 flex-1 self-stretch">
                <Switcher onScreen={onScreen} />
              </div>
              <WorkspaceCog
                active={screen === 'workspace' || screen === 'accounts'}
                onOpen={() => onScreen('workspace')}
              />
            </div>
            {/* The sections in their groups, each under its caption (screens rework design §4). */}
            {SECTION_GROUPS.map((group) => (
              <Sidebar.Section key={group.label} label={group.label}>
                {group.sections.map(({ screen: target, label, isNew }) => item(target, label, isNew))}
              </Sidebar.Section>
            ))}
            {/* The sidebar's foot: a test build's profile. Appearance is Settings' alone (the owner, 2026-11-13). */}
            {test === null || installed === null ? null : (
              <Sidebar.Section className="mt-auto">
                <TestProfile folders={installed.folders} home={installed.home} />
              </Sidebar.Section>
            )}
          </AppShell.Sidebar>
          {/* Its edge, to drag while the names show; the drawer of a narrow window has none. */}
          {railed ? null : (
            <PaneSeam
              className="max-md:hidden"
              label={RAIL_COPY.resize}
              min={SECTIONS_REM.min * rem}
              max={SECTIONS_REM.max * rem}
              value={sectionsWidth ?? SECTIONS_REM.start * rem}
              onValueChange={keepSectionsWidth}
            />
          )}
          <AppShell.Content>
            {/* A screen's page scrolls here; a workspace (the workflow builder, a run) takes its place (0.37 §2, §3). */}
            <WorkspaceHost page={screen}>{children}</WorkspaceHost>
          </AppShell.Content>
        </AppShell.Body>
      </AppShell.Root>
    </NavRailContext.Provider>
  );
}

/** The shell, and the workspace view for everything in it (design 2026-11-06-workspaces §12). */
export function Shell(props: Parameters<typeof ShellFrame>[0]) {
  // What the screens open with most, read once after the start (the owner, 2026-11-15).
  usePreload();
  return (
    <TenantProvider>
      <ShellFrame {...props} />
      <AdoptSheet onScreen={props.onScreen} />
    </TenantProvider>
  );
}
