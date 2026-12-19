import {
  Button,
  Chip,
  DescriptionList,
  Field,
  FieldDescription,
  FieldError,
  type FieldIssue,
  FieldLabel,
  InfoTip,
  Input,
  Row as Line,
  Panel,
  Switch,
} from '@cueplusplus/ui';
import { Fragment, type ReactNode, useEffect, useId, useState } from 'react';
import { z } from 'zod';
import { useBridge } from '../bridge-context.tsx';
import { useAppearance } from '../components/AppearanceMenu.tsx';
import { EventServiceSettings, eventServiceStanding } from '../components/EventServiceSettings.tsx';
import {
  INTEGRATIONS_HELP,
  Integrations,
  integrationsStanding,
  useAgentSessions,
} from '../components/Integrations.tsx';
import { LoadingBlock, LoadingLine, LoadingPanelRows } from '../components/Loading.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { PartHeading } from '../components/PartHeading.tsx';
import { type ScreenPart, type ScreenPartGroup, ScreenParts, useScreenPart } from '../components/ScreenParts.tsx';
import { ScreenState } from '../components/ScreenState.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import type { Screen } from '../copy.ts';
import { type Loadable, useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import { type AppSettings, errorMessage, type FolderOverrides, type Folders, type UpdaterState } from '../ipc.ts';
import { SETTINGS_PARTS, type SettingsPart } from '../navigation.tsx';
import { Doctor, healthStanding } from './Doctor.tsx';
import { AsPart, ScreenFrame } from './Screen.tsx';
import { useSearchStatus } from './search/parts.tsx';
import { SEARCH_KIDS, SEARCH_SETTINGS_HELP, SearchSettings, searchStanding } from './search/SearchSettings.tsx';
import { APPEARANCE_HELP, AppearancePart, themeLabel } from './settings/AppearancePart.tsx';
import { Updates, updatesStanding } from './Updates.tsx';
import { YourAgents } from './YourAgents.tsx';

type FolderKey = keyof Required<FolderOverrides>;

/** The three folders Settings may name, each as the variable it stands for (DA12). */
const FOLDER_FIELDS: readonly { key: FolderKey; label: string; variable: string }[] = [
  { key: 'configDir', label: 'Config folder', variable: 'AGENT_COMMS_CONFIG_DIR' },
  { key: 'stateDir', label: 'State folder', variable: 'AGENT_COMMS_STATE_DIR' },
  { key: 'dataDir', label: 'Data folder', variable: 'AGENT_COMMS_DATA_DIR' },
];

/** The four folders every call pins, as `resolved` names them. */
const RESOLVED: readonly { key: keyof Folders; label: string }[] = [
  { key: 'configDir', label: 'Config' },
  { key: 'stateDir', label: 'State' },
  { key: 'dataDir', label: 'Data' },
  { key: 'secretsDir', label: 'Secrets' },
];

/** A whole path on this machine's disks: from `/` on macOS and Linux, from a drive (`C:\`) on Windows. */
const WHOLE_PATH = /^(?:\/|[A-Za-z]:[\\/])/;
/**
 * A network share, in any of its forms: two separators first (`\\server\share`, `//server/share`, `\\?\UNC\…`), or
 * an address (`smb://…`). Its owner would decide what the app runs: the launchers are read from the data folder.
 */
const NETWORK_SHARE = /^(?:[\\/]{2}|[A-Za-z][A-Za-z0-9+.-]+:\/\/)/;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

/** A folder override: empty leaves it to the environment and the defaults; otherwise a whole path. Rust checks again. */
const folder = z
  .string()
  .trim()
  .refine((value) => !NETWORK_SHARE.test(value), {
    message: "Give a folder on this machine's own disks: never a network share.",
  })
  .refine((value) => value === '' || NETWORK_SHARE.test(value) || WHOLE_PATH.test(value), {
    message: 'Give the whole path, from the root: /… on macOS and Linux, C:\\… on Windows.',
  })
  .refine((value) => !CONTROL_OR_FORMAT.test(value), { message: "A folder's path cannot hold control characters." });

const FOLDERS = z.object({ configDir: folder, stateDir: folder, dataDir: folder });

type Drafts = Record<FolderKey, string>;

function draftsOf(overrides: FolderOverrides): Drafts {
  return {
    configDir: overrides.configDir ?? '',
    stateDir: overrides.stateDir ?? '',
    dataDir: overrides.dataDir ?? '',
  };
}

/** The padding of what a panel holds that is not one of its rows, so it lines up with them. */
const INSET = 'px-(--cue-pad-row-x) py-(--cue-space-3)';

/** What Settings say when macOS did not answer whether the app starts at login (`loginItem` null). */
export const LOGIN_ITEM_UNKNOWN = "macOS isn't answering. Restarting the Mac usually brings it back.";

/**
 * The page's help (0.37 design §1), with its parts as the board's info sheet lists them (sub-navigation design N9): one
 * part shows at a time, so the sheet says what each holds. What a part's rows used to say beneath them is here too,
 * under the part's name (screen text design 2026-11-13, T3); Your agents, Updates and Health keep their own, beside
 * their titles, and the event service's states say theirs on hover.
 */
export const SETTINGS_HELP: PageHelpContent = {
  what: ['How this Mac runs Agent Comms. Pick a part on the left; only that part shows.'],
  stepsTitle: 'The parts',
  steps: [
    'General: this app’s updates, and whether it starts when you log in.',
    'Appearance: theme, light or dark, typeface and density.',
    'Your agents: how the messages your agents write for you are signed.',
    'Updates: the app and its tools, how often they update, and rolling back.',
    'Health: every check of every part, and what to look at.',
    'Event service: the program on this Mac that watches your accounts for your workflows.',
    'Search on this Mac: what it keeps, for how long, and how to delete it all.',
    'Integrations: the agent sessions a workflow can hand a message to.',
    'Folders: where Agent Comms keeps its files, if you moved them.',
    'Taking messages is set on each account, in the workspace’s settings.',
  ],
  sections: [
    APPEARANCE_HELP,
    INTEGRATIONS_HELP,
    SEARCH_SETTINGS_HELP,
    {
      heading: 'Folders',
      lines: [
        'Change folders… is only for someone who keeps agent-communications’ folders elsewhere, with AGENT_COMMS_* variables: an app started from the Dock or the Start menu sees no shell variables, so it needs the same folders named here.',
      ],
    },
  ],
};

/** The screen's words: its parts and rows, and each explanation moved into a hint beside what it explains. */
export const SETTINGS_COPY = {
  rail: 'Settings sections',
  general: 'General',
  automations: 'Automations',
  advanced: 'Advanced',
  updatesRegion: 'Updates for this app',
  updatesScreen: 'Updates ›',
  startAtLogin: 'Start at login',
  loginItemNotOffered: 'Not offered here',
  loginItemUnknownWhy:
    "macOS's login-items service is not responding, so whether Agent Comms starts at login can't be read or changed.",
  loginItemUnknownLabel: 'Why macOS is not answering',
  folders: 'Folders',
  inUse: 'Folders in use',
  inUseWhy: 'Every call pins these four folders, and starts the launcher in the data folder.',
  inUseLabel: 'What these folders are',
  changeFolders: 'Change folders…',
} as const;

/** Each part's name in the rail, as the board has it. */
export const SETTINGS_PART_NAMES: Readonly<Record<SettingsPart, string>> = {
  general: SETTINGS_COPY.general,
  appearance: 'Appearance',
  agents: 'Your agents',
  updates: 'Updates',
  health: 'Health',
  'event-service': 'Event service',
  search: 'Search on this Mac',
  integrations: 'Integrations',
  folders: SETTINGS_COPY.folders,
};

/** A row's name, and what stands beneath it: its state, or what went wrong. */
function RowText({ id, title, children }: { id?: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
      <span id={id} className="text-(length:--cue-text-body) font-medium text-fg">
        {title}
      </span>
      {children}
    </div>
  );
}

/** A line and its hint: the line says what is true, the hint (a focusable "i") why. */
function Hinted({ children, hint, label }: { children: ReactNode; hint: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-(--cue-space-2)">
      <span>{children}</span>
      <InfoTip text={hint} label={label} />
    </span>
  );
}

/** Start at login: a switch that takes effect at once, through the app (`set_login_item`). */
function LoginItem({ settings, onChange }: { settings: AppSettings; onChange: (next: AppSettings) => void }) {
  const bridge = useBridge();
  const labelId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const toggle = async (on: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await bridge.setLoginItem(on));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Line className="items-start py-(--cue-space-3)">
      <RowText id={labelId} title={SETTINGS_COPY.startAtLogin}>
        {settings.loginItemAvailable ? null : (
          <span className="self-start">
            <Chip tone="neutral" variant="tinted">
              {SETTINGS_COPY.loginItemNotOffered}
            </Chip>
          </span>
        )}
        {settings.loginItemAvailable && settings.loginItem === null ? (
          <p className="text-fg-muted">
            <Hinted hint={SETTINGS_COPY.loginItemUnknownWhy} label={SETTINGS_COPY.loginItemUnknownLabel}>
              {LOGIN_ITEM_UNKNOWN}
            </Hinted>
          </p>
        ) : null}
        {problem === null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
      </RowText>
      <Switch
        aria-labelledby={labelId}
        size="lg"
        checked={settings.loginItem === true}
        disabled={!settings.loginItemAvailable || settings.loginItem === null || busy}
        onCheckedChange={(on) => void toggle(on)}
      />
    </Line>
  );
}

/**
 * Settings → Folders, under Advanced (sub-navigation design N5): the four folders every call pins, as literal paths, with
 * the launcher; and, behind "Change folders…" at the part's heading, the config, state and data folders as the
 * `AGENT_COMMS_*` variables a Dock launch cannot see would set them (DA12). Those are needed only by someone who keeps
 * agent-communications' folders elsewhere, so they are open from the start only when one is set. Saving re-reads the
 * installation through them, and the folders in use show what they came to.
 */
function FolderSettings({
  settings,
  onChange,
  headingId,
}: {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  headingId: string;
}) {
  const bridge = useBridge();
  const { refresh } = useAppData();
  const [drafts, setDrafts] = useState<Drafts>(() => draftsOf(settings.folders));
  const [issues, setIssues] = useState<Partial<Record<FolderKey, FieldIssue[]>>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Open from the start only for someone who has named a folder: then what they named is in view.
  const [open, setOpen] = useState(() => FOLDER_FIELDS.some(({ key }) => draftsOf(settings.folders)[key] !== ''));
  const formId = useId();

  const save = async () => {
    setSaved(false);
    setProblem(null);
    const checked = FOLDERS.safeParse(drafts);
    if (!checked.success) {
      const found: Partial<Record<FolderKey, FieldIssue[]>> = {};
      for (const issue of checked.error.issues) {
        const key = issue.path[0] as FolderKey;
        found[key] = [...(found[key] ?? []), { message: issue.message }];
      }
      setIssues(found);
      return;
    }
    setIssues({});
    const folders: FolderOverrides = {
      configDir: checked.data.configDir === '' ? null : checked.data.configDir,
      stateDir: checked.data.stateDir === '' ? null : checked.data.stateDir,
      dataDir: checked.data.dataDir === '' ? null : checked.data.dataDir,
    };
    setBusy(true);
    try {
      const next = await bridge.setFolders(folders);
      onChange(next);
      setDrafts(draftsOf(next.folders));
      setSaved(true);
      // The calls pin the folders just saved: what is installed there is read again.
      await refresh('installation');
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PartHeading
        id={headingId}
        title={SETTINGS_COPY.folders}
        help={<InfoTip text={SETTINGS_COPY.inUseWhy} label={SETTINGS_COPY.inUseLabel} />}
        actions={
          <Button
            size="sm"
            aria-expanded={open}
            aria-controls={open ? formId : undefined}
            onClick={() => setOpen((shown) => !shown)}
          >
            {SETTINGS_COPY.changeFolders}
          </Button>
        }
      />
      <section aria-label={SETTINGS_COPY.inUse}>
        <Panel>
          <div className={INSET}>
            <DescriptionList.Root>
              {RESOLVED.map(({ key, label }) => (
                <Fragment key={key}>
                  <DescriptionList.Term>{label}</DescriptionList.Term>
                  <DescriptionList.Detail>
                    <span className="font-mono">
                      <UntrustedText text={settings.resolved[key]} />
                    </span>
                  </DescriptionList.Detail>
                </Fragment>
              ))}
              <DescriptionList.Term>Launcher</DescriptionList.Term>
              <DescriptionList.Detail>
                <span className="font-mono">
                  <UntrustedText text={settings.launcher} />
                </span>
              </DescriptionList.Detail>
            </DescriptionList.Root>
          </div>
          {settings.launcherProblem === null ? null : (
            <p role="alert" className={`${INSET} text-warn`}>
              <UntrustedText text={settings.launcherProblem} />
            </p>
          )}
        </Panel>
      </section>
      {open ? (
        <Panel id={formId}>
          <div className="flex flex-col gap-(--cue-space-4) p-(--cue-space-4)">
            {FOLDER_FIELDS.map(({ key, label, variable }) => (
              <Field key={key} name={key} invalid={(issues[key]?.length ?? 0) > 0}>
                <FieldLabel>{label}</FieldLabel>
                <Input
                  value={drafts[key]}
                  placeholder="Default"
                  spellCheck={false}
                  autoComplete="off"
                  onValueChange={(value: string) => {
                    setSaved(false);
                    setDrafts((current) => ({ ...current, [key]: value }));
                  }}
                />
                <FieldDescription>
                  Leave it empty to use <span className="font-mono">{variable}</span>, or the default.
                </FieldDescription>
                <FieldError issues={issues[key] ?? []} />
              </Field>
            ))}
            <div className="flex items-center gap-(--cue-space-3)">
              <Button variant="primary" loading={busy} onClick={() => void save()}>
                Save
              </Button>
              {saved ? (
                <p role="status" className="text-fg-muted">
                  Saved.
                </p>
              ) : null}
            </div>
            {problem === null ? null : (
              <p role="alert" className="text-danger">
                <UntrustedText text={problem} />
              </p>
            )}
          </div>
        </Panel>
      ) : null}
    </>
  );
}

/** What the app's own updater says, in words. */
function updaterLine(state: UpdaterState): string {
  switch (state.status) {
    case 'off':
      return state.message ?? 'Updates for this app are off.';
    case 'idle':
      return 'Not checked yet.';
    case 'checking':
      return 'Checking…';
    case 'available':
      return state.version === null ? 'An update is available.' : `Agent Comms ${state.version} is available.`;
    case 'none':
      return 'This is the latest version.';
    case 'downloading':
      return state.version === null ? 'Downloading the update…' : `Downloading Agent Comms ${state.version}…`;
    case 'ready':
      return 'The update is ready: the app restarts to finish it.';
    case 'error':
      return state.message ?? 'The check for updates did not work.';
  }
}

/** The states whose line is news to act on, said in the page's ink rather than its quiet one. */
const NEWS: ReadonlySet<UpdaterState['status']> = new Set(['available', 'ready', 'error']);

/**
 * The app's own updater (DA8): where it stands, Check for Updates, and Install and restart when an update is
 * available. A copy built without the updater key says its updater is off. Updates › opens the Updates screen, where the
 * shell is there to open it.
 */
function AppUpdater({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined }) {
  const bridge = useBridge();
  const [state, setState] = useState<Loadable<UpdaterState>>({ state: 'loading' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    bridge
      .updaterState()
      .then((value) => {
        if (live) setState({ state: 'ready', value });
      })
      .catch((error: unknown) => {
        if (live) setState({ state: 'error', message: errorMessage(error) });
      });
    // The silent check says when it finds one.
    const stop = bridge.on('updater', (value) => setState({ state: 'ready', value }));
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [bridge]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const current = state.state === 'ready' ? state.value : null;
  const working = current?.status === 'checking' || current?.status === 'downloading';
  return (
    <section aria-label={SETTINGS_COPY.updatesRegion}>
      <Line className="flex-wrap py-(--cue-space-3)">
        <RowText title={SETTINGS_COPY.updatesRegion}>
          <div className={current !== null && NEWS.has(current.status) ? 'text-fg' : 'text-fg-muted'}>
            <ScreenState value={state} loading={<LoadingLine wide />}>
              {(value) => <UntrustedText text={updaterLine(value)} />}
            </ScreenState>
          </div>
        </RowText>
        {current?.status === 'available' ? (
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void act(() => bridge.installUpdate())}>
            Install and restart
          </Button>
        ) : null}
        <Button
          size="sm"
          loading={busy}
          disabled={current === null || !current.on || working}
          onClick={() =>
            void act(async () => {
              setState({ state: 'ready', value: await bridge.checkForUpdates() });
            })
          }
        >
          Check for Updates
        </Button>
        {onScreen === undefined ? null : (
          <Button size="sm" variant="ghost" onClick={() => onScreen('updates')}>
            {SETTINGS_COPY.updatesScreen}
          </Button>
        )}
      </Line>
      {problem === null ? null : (
        <p role="alert" className={`${INSET} text-danger`}>
          <UntrustedText text={problem} />
        </p>
      )}
    </section>
  );
}

/** Settings' General part: this app's updater and Start at login (board `Settings`, General). */
function GeneralPart({
  settings,
  onChange,
  onScreen,
}: {
  settings: Loadable<AppSettings>;
  onChange: (value: AppSettings) => void;
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-(--cue-space-4)">
      <PartHeading id={headingId} title={SETTINGS_COPY.general} />
      <Panel>
        <AppUpdater onScreen={onScreen} />
        {settings.state === 'ready' ? (
          <LoginItem settings={settings.value} onChange={onChange} />
        ) : settings.state === 'loading' ? (
          // Start at login's row while the settings are read: its name, a line under it and its switch.
          <LoadingPanelRows rows={1} detail end="switch" />
        ) : (
          <div className={INSET}>
            <ScreenState value={settings}>{() => null}</ScreenState>
          </div>
        )}
      </Panel>
    </section>
  );
}

/** Settings' Folders part, once the app's settings are read. */
function FoldersPart({
  settings,
  onChange,
}: {
  settings: Loadable<AppSettings>;
  onChange: (value: AppSettings) => void;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-(--cue-space-3)">
      {settings.state === 'ready' ? (
        <FolderSettings settings={settings.value} onChange={onChange} headingId={headingId} />
      ) : (
        <>
          <PartHeading id={headingId} title={SETTINGS_COPY.folders} />
          <ScreenState
            value={settings}
            loading={
              // The folders in use, one line each, while the settings are read.
              <Panel>
                <div className={INSET}>
                  <LoadingBlock lines={RESOLVED.length + 1} />
                </div>
              </Panel>
            }
          >
            {() => null}
          </ScreenState>
        </>
      )}
    </section>
  );
}

/** A part of the rail, by its id, with how it stands. */
function part(id: SettingsPart, standing: Omit<ScreenPart, 'id' | 'name'> = {}): ScreenPart {
  return { id, name: SETTINGS_PART_NAMES[id], ...standing };
}

/**
 * Settings, one part at a time (sub-navigation design, board `Settings`; screens rework design 2026-11-16, §4): a rail
 * of its parts under the title — General, Appearance, Your agents, Updates and Health; under Automations the event
 * service, Search on this Mac, with its own sections listed under it while it is open, and Integrations; and Folders
 * under Advanced — each saying how it stands. Only the part chosen shows; Settings opens on the one the person left it on,
 * or the one a link asks for (`section`), open or not. Your agents, Updates and Doctor were screens of their own: each is
 * drawn here as a part (`AsPart`), and the links that named them land here. Taking messages is no part of it: it lives
 * on each account (S2).
 *
 * Each part does what its section did (N9): General and Folders run no CLI call, so they work before anything is
 * installed, when the person names the folders they keep it in; the parts that need the events service or core show
 * once those are here. What the rail says of a part is read here, once, and handed to the part, so opening Settings asks
 * nothing more than it did.
 */
export function Settings({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined } = {}) {
  const bridge = useBridge();
  const { installation, eventService, events, updateStatus, doctors } = useAppData();
  const { theme } = useAppearance();
  const [settings, setSettings] = useState<Loadable<AppSettings>>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    bridge
      .getSettings()
      .then((value) => {
        if (live) setSettings({ state: 'ready', value });
      })
      .catch((error: unknown) => {
        if (live) setSettings({ state: 'error', message: errorMessage(error) });
      });
    return () => {
      live = false;
    };
  }, [bridge]);
  const changed = (value: AppSettings) => setSettings({ state: 'ready', value });

  const installed = installation.state === 'ready' && installation.value.installed ? installation.value : null;
  const eventsHere = installed?.present.includes('events-daemon') ?? false;
  const sessions = useAgentSessions(eventsHere);
  const search = useSearchStatus(installed !== null && supports(installed.version, 'search'));

  // Your agents, Updates and Health need core, and Your agents the shell's way to open another screen.
  const ofThisMac =
    installed === null
      ? []
      : [
          ...(onScreen === undefined ? [] : [part('agents')]),
          part('updates', updatesStanding(updateStatus)),
          part('health', healthStanding(installed.present, doctors)),
        ];
  const automations = [
    ...(eventsHere ? [part('event-service', eventServiceStanding(eventService, events))] : []),
    ...(installed === null ? [] : [part('search', { ...searchStanding(search.status), kids: SEARCH_KIDS })]),
    ...(eventsHere ? [part('integrations', integrationsStanding(sessions))] : []),
  ];
  const groups: ScreenPartGroup[] = [
    { parts: [part('general'), part('appearance', { hint: themeLabel(theme) }), ...ofThisMac] },
    ...(automations.length === 0 ? [] : [{ caption: SETTINGS_COPY.automations, parts: automations }]),
    { caption: SETTINGS_COPY.advanced, parts: [part('folders')] },
  ];
  const shown = groups.flatMap((group) => group.parts.map((each) => each.id));
  const { part: current, pick } = useScreenPart({
    key: 'settings',
    screen: 'settings',
    parts: shown,
    fallback: SETTINGS_PARTS[0],
  });

  return (
    <ScreenFrame title="Settings" help={SETTINGS_HELP}>
      <ScreenParts label={SETTINGS_COPY.rail} groups={groups} current={current} onPick={pick} titled>
        <div className="flex w-full max-w-(--cue-measure-wide) flex-col gap-(--cue-space-4)">
          {current === 'general' ? <GeneralPart settings={settings} onChange={changed} onScreen={onScreen} /> : null}
          {current === 'appearance' ? <AppearancePart /> : null}
          {current === 'agents' && onScreen !== undefined ? (
            <AsPart>
              <YourAgents onScreen={onScreen} />
            </AsPart>
          ) : null}
          {current === 'updates' ? (
            <AsPart>
              <Updates />
            </AsPart>
          ) : null}
          {current === 'health' ? (
            <AsPart>
              <Doctor />
            </AsPart>
          ) : null}
          {current === 'event-service' ? <EventServiceSettings /> : null}
          {current === 'integrations' ? <Integrations sessions={sessions} /> : null}
          {current === 'search' ? <SearchSettings search={search} /> : null}
          {current === 'folders' ? <FoldersPart settings={settings} onChange={changed} /> : null}
        </div>
      </ScreenParts>
    </ScreenFrame>
  );
}
