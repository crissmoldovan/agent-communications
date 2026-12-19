import { Button } from '@cueplusplus/ui';
import { type ComponentType, useCallback, useEffect, useRef, useState } from 'react';
import { FirstStartQuestion, QuitQuestion } from './components/EventServiceQuestions.tsx';
import { LoadingApp } from './components/Loading.tsx';
import { UntrustedText } from './components/UntrustedText.tsx';
import { COPY, type Screen } from './copy.ts';
import { useAppData } from './data.tsx';
import { guardLeave } from './leave-guard.ts';
import { askForUnlessAsked, type Destination, landing, ShellNavigationProvider } from './navigation.tsx';
import { Shell } from './Shell.tsx';
import { ActiveWork } from './screens/ActiveWork.tsx';
import { Activity } from './screens/Activity.tsx';
import { Approvals } from './screens/Approvals.tsx';
import { Connections } from './screens/Connections.tsx';
import { Deliveries } from './screens/Deliveries.tsx';
import { FirstRun } from './screens/FirstRun.tsx';
import { Messages } from './screens/Messages.tsx';
import { Overview } from './screens/Overview.tsx';
import { Projects } from './screens/Projects.tsx';
import { Settings } from './screens/Settings.tsx';
import { People } from './screens/search/People.tsx';
import { Search } from './screens/search/Search.tsx';
import { SearchUpkeep } from './screens/search/upkeep.tsx';
import { AiAccountsScreen } from './screens/tenant/AiAccounts.tsx';
import { WorkspaceScreen } from './screens/tenant/WorkspacePage.tsx';
import { Workflows } from './screens/workflows/Workflows.tsx';

/** A screen may open another, as Overview opens Approvals; the others take nothing. */
const SCREENS: Record<Screen, ComponentType<{ onScreen: (screen: Screen) => void }>> = {
  workspace: WorkspaceScreen,
  'ai-accounts': AiAccountsScreen,
  overview: Overview,
  'active-work': ActiveWork,
  messages: Messages,
  people: People,
  projects: Projects,
  search: Search,
  // The screens that moved (screens rework design §4): `arrive` opens each where it went, so none is drawn on its own.
  accounts: WorkspaceScreen,
  connections: Connections,
  approvals: Approvals,
  activity: Activity,
  queue: ActiveWork,
  agent: Settings,
  updates: Settings,
  workflows: Workflows,
  judges: WorkspaceScreen,
  deliveries: Deliveries,
  doctor: Settings,
  settings: Settings,
};

/**
 * The app: First run when nothing is installed, otherwise the shell and the screen chosen. A deep link opens
 * Approvals. The event service's two questions (P1, P3) are the whole app's, over whatever is shown: Quit waits for
 * its answer even while the installation is still being read.
 */
export function App({ initialScreen }: { initialScreen?: Screen | undefined }) {
  return (
    <>
      <Main initialScreen={initialScreen} />
      <FirstStartQuestion />
      <QuitQuestion />
    </>
  );
}

/** The screens that moved (screens rework design §4), as a request names them: each opens where it went. */
const MOVED: Partial<Record<Screen, Destination>> = {
  accounts: { screen: 'accounts' },
  queue: { screen: 'queue' },
  agent: { screen: 'agent' },
  updates: { screen: 'updates' },
  doctor: { screen: 'doctor' },
  judges: { screen: 'judges' },
};

/**
 * The screen a request for `screen` opens: itself, or for a screen that moved — Accounts into the workspace's settings
 * (N14), Your agents, Updates and Doctor into Settings, the Queue into Active work, Judges into the workspace's AI part —
 * its new home at that part. A link that already asked for more
 * there (Doctor at Slack) keeps it.
 */
function arrive(screen: Screen): Screen {
  const moved = MOVED[screen];
  if (moved === undefined) return screen;
  const to = landing(moved);
  askForUnlessAsked(to);
  return to.screen;
}

function Main({ initialScreen = 'overview' }: { initialScreen?: Screen | undefined }) {
  const { installation, deepLink } = useAppData();
  const [screen, setShown] = useState<Screen>(() => arrive(initialScreen));
  const shown = useRef(screen);
  shown.current = screen;
  // Another screen is a way out of this one: a part holding changes not applied asks first (`guardLeave`).
  const setScreen = useCallback((next: Screen) => {
    if (next === shown.current) setShown(arrive(next));
    else guardLeave(() => setShown(arrive(next)));
  }, []);
  const [settingsFirst, setSettingsFirst] = useState(false);
  // First run, once nothing was found installed: it stays until its journey is over, past the install it notices.
  const [firstRun, setFirstRun] = useState(false);
  if (installation.state === 'ready' && !installation.value.installed && !firstRun) setFirstRun(true);

  useEffect(() => {
    if (deepLink !== null) setScreen('approvals');
  }, [deepLink, setScreen]);

  if (installation.state === 'loading') return <LoadingApp />;
  if (installation.state === 'error') {
    return (
      <p role="alert" className="text-danger">
        <UntrustedText text={installation.message} />
      </p>
    );
  }
  if (!installation.value.installed || firstRun) {
    // First run, and Settings, where the folders the CLI uses can be named; First run stays mounted under it, so an
    // install that runs goes on being shown when the person comes back.
    return (
      <>
        <div hidden={settingsFirst}>
          <FirstRun onSettings={() => setSettingsFirst(true)} onDone={() => setFirstRun(false)} />
        </div>
        {settingsFirst ? (
          <div className="flex flex-col gap-(--cue-space-4) p-(--cue-space-4)">
            <div>
              <Button variant="ghost" onClick={() => setSettingsFirst(false)}>
                {COPY.back}
              </Button>
            </div>
            <Settings />
          </div>
        ) : null}
      </>
    );
  }
  const Current = SCREENS[screen];
  return (
    <Shell screen={screen} onScreen={setScreen}>
      {/* A screen's banner opens Settings → Event service through the shell (0.37 test round 3, spec §5.3). */}
      <ShellNavigationProvider onScreen={setScreen}>
        <Current onScreen={setScreen} />
      </ShellNavigationProvider>
      <SearchUpkeep />
    </Shell>
  );
}
