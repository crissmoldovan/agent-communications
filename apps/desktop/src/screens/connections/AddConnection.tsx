/**
 * Add a connection, as a journey of four steps (screens rework design 2026-11-16, J1; board `tools.html` Add: app,
 * where, parts, approve, Added). The app; where it has Agent Comms — for Claude Code every folder, one of the person's
 * projects (listed by name), another folder or another Claude profile; for Codex its own home or another; for another
 * app, its name — then its parts and accounts; then its name above the one approve card (J2), core's preview of exactly
 * that under Exact change, approved in the app (`--app-approval`, macOS) or in Terminal where nothing attests the app.
 * Nothing is written until it is approved. It ends where the connection now lives, with what to do next — and, for
 * another app, its snippet with its key, shown this once and never kept.
 *
 * An app with nowhere to choose (Claude Desktop, Cursor…) skips the where step: only questions left open are asked.
 */
import { Button, Field, FieldError, FieldLabel, Input } from '@cueplusplus/ui';
import { Folder } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { type ChangeOutcome, useChange } from '../../hooks/use-change.ts';
import { CONNECTION_APPS, type ConnectionAddCall, type ConnectionApp, errorMessage } from '../../ipc.ts';
import { shownFolder } from '../../lanes.ts';
import {
  type AccountChoice,
  type AddedConnection,
  accountsOf,
  CONNECTION_APP_LABELS,
  CONNECTION_APP_MARKS,
  CORE_PART,
  type ConnectionView,
  grantsFor,
  nameOf,
  nameProblem,
  type PartChoice,
  type PartSettings,
  partName,
  partsRequest,
  readAdded,
  samePlace,
  startingParts,
} from '../../mcp-connections.ts';
import type { ProjectV1 } from '../../workflows/types.ts';
import { OptionCard, Question, SaidLine } from '../agents-parts.tsx';
import { lastPart } from '../projects/standing.ts';
import { ADD_COPY, MCP_COPY } from './copy.ts';
import { PartsEditor } from './PartsEditor.tsx';
import { WaitingCard } from './Prepared.tsx';
import { Snippets } from './Snippets.tsx';

type Waiting = Extract<ChangeOutcome, { state: 'needsTerminal' }>;
type Step = 'app' | 'where' | 'parts' | 'approve' | 'done' | 'terminal';
type Place = 'all' | 'project' | 'folder' | 'profile' | 'this' | 'home';

/** The apps that have a where to choose: Claude Code's and Codex's places, and another app's name. */
const ASKS_WHERE: ReadonlySet<ConnectionApp> = new Set(['claude-code', 'codex', 'manual']);

/** An app's tile: its two letters. */
function AppTile({ app }: { app: ConnectionApp | null }) {
  return (
    <span className="font-semibold text-(length:--cue-text-ui) text-accent">
      {app === null || app === 'manual' ? '+' : CONNECTION_APP_MARKS[app]}
    </span>
  );
}

export function AddConnection({
  choices,
  accounts,
  existing,
  home,
  projects,
  eventsInstalled,
  approveHere,
  onClose,
  onAdded,
  onOpen,
}: {
  choices: readonly PartChoice[];
  accounts: readonly AccountChoice[];
  existing: readonly ConnectionView[];
  home: string | null;
  /** The person's projects, in the workspace in view: where Claude Code may have it. */
  projects: readonly ProjectV1[];
  eventsInstalled: boolean;
  approveHere: boolean;
  onClose: () => void;
  /** It was added: the list reads again, and says so. */
  onAdded: (said: string) => void;
  /** Open it: its page, beside the list. */
  onOpen: (id: string) => void;
}) {
  const bridge = useBridge();
  const change = useChange();
  const [step, setStep] = useState<Step>('app');
  const [app, setApp] = useState<ConnectionApp | null>(null);
  const [manualApp, setManualApp] = useState('');
  const [place, setPlace] = useState<Place | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [parts, setParts] = useState<PartSettings>(() => startingParts(choices, accounts, eventsInstalled));
  const [typedName, setTypedName] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: ReactNode } | null>(null);
  const [added, setAdded] = useState<AddedConnection | null>(null);

  const appWord =
    app === null ? '' : app === 'manual' ? manualApp.trim() || ADD_COPY.anotherApp : CONNECTION_APP_LABELS[app];
  const asksWhere = app !== null && ASKS_WHERE.has(app);
  const order: Step[] = asksWhere ? ['app', 'where', 'parts', 'approve'] : ['app', 'parts', 'approve'];
  const at = step === 'done' || step === 'terminal' ? order.length : order.indexOf(step) + 1;

  const shownAt = folder === null ? '' : shownFolder(folder, home);
  // What the connection is called: the project's, the folder's, or the app's own.
  const autoName = (): string => {
    if (app === null) return '';
    if (app === 'manual') return manualApp.trim();
    if (place === 'project' && projectName !== null) return projectName;
    if (place === 'folder' && folder !== null) return lastPart(shownAt);
    if ((place === 'profile' || place === 'home') && folder !== null)
      return `${CONNECTION_APP_LABELS[app]} — ${lastPart(shownAt).replace(/^\./u, '')}`;
    return CONNECTION_APP_LABELS[app];
  };
  const name = typedName ?? autoName();
  const nameWrong = nameProblem(name);
  const nameTaken = existing.some((view) => nameOf(view).toLowerCase() === name.toLowerCase());
  const nameOk = nameWrong === null && !nameTaken;
  // Where the agents are, as the parts' question and the card's lead say it.
  const whereName =
    place === 'project' && projectName !== null
      ? projectName
      : place === 'folder' && folder !== null
        ? lastPart(shownAt)
        : appWord;
  const lead =
    app === 'claude-code'
      ? place === 'project' || place === 'folder'
        ? `Agents in Claude Code, in ${shownAt}, could then:`
        : place === 'profile'
          ? `Agents in Claude Code, under the profile in ${shownAt}, could then:`
          : 'Agents in Claude Code, in every folder, could then:'
      : app === 'codex' && place === 'home'
        ? `Agents in Codex, under ${shownAt}, could then:`
        : `Agents in ${appWord} could then:`;

  const call = (): ConnectionAddCall | null =>
    app === null
      ? null
      : {
          kind: 'connectionAdd',
          app,
          name,
          parts: partsRequest(choices, parts),
          ...((place === 'project' || place === 'folder') && folder !== null ? { folder } : {}),
          ...((place === 'profile' || place === 'home') && folder !== null ? { profile: folder } : {}),
        };
  const asked = call();
  // What agents could then do, a line a part (board: "read and search mail in …; draft, and prepare mail …").
  const grants = (asked?.parts ?? []).map((part) =>
    grantsFor(
      [part],
      (server) => accountsOf(server, accounts),
      (server) => partName(server, choices.find((choice) => choice.server === server)?.name),
    ).join('; '),
  );

  // Approve's card is core's preview of exactly this connection, its name among it: prepared as the step opens, and
  // again once a changed name settles. The card it replaces revokes its own approval as it goes.
  const key = asked === null ? '' : JSON.stringify(asked);
  const latestKey = useRef(key);
  latestKey.current = key;
  useEffect(() => {
    if (step !== 'approve' || !nameOk || key === '') return;
    let live = true;
    const timer = setTimeout(() => {
      void change.run(JSON.parse(key) as ConnectionAddCall).then((outcome) => {
        if (!live || latestKey.current !== key) return;
        if (outcome.state === 'needsTerminal') {
          setWaiting(outcome);
        } else if (outcome.state === 'applied') {
          setAdded(readAdded(outcome.data));
          setStep('done');
        } else {
          setWaiting(null);
          setSaid({
            ok: false,
            text: <UntrustedText text={[ADD_COPY.notAdded(outcome.message), outcome.hint].filter(Boolean).join(' ')} />,
          });
        }
      });
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [step, key, nameOk, change]);

  const go = (next: Step) => {
    setSaid(null);
    if (next !== 'approve') setWaiting(null);
    setStep(next);
  };
  const pickApp = (next: ConnectionApp) => {
    setApp(next);
    setPlace(null);
    setFolder(null);
    setProjectName(null);
    setTypedName(null);
    go(ASKS_WHERE.has(next) ? 'where' : 'parts');
  };
  const pickPlace = (next: Place, at: string | null = null, project: string | null = null) => {
    setPlace(next);
    setFolder(at);
    setProjectName(project);
    setTypedName(null);
    go('parts');
  };
  const chooseFolder = async (next: Place) => {
    try {
      const chosen = await bridge.pickFolder();
      if (chosen !== null) pickPlace(next, chosen);
    } catch (error) {
      setSaid({ ok: false, text: <UntrustedText text={errorMessage(error)} /> });
    }
  };
  const reset = () => {
    setApp(null);
    setManualApp('');
    setPlace(null);
    setFolder(null);
    setProjectName(null);
    setParts(startingParts(choices, accounts, eventsInstalled));
    setTypedName(null);
    setWaiting(null);
    setAdded(null);
    go('app');
  };

  // Who has a place already: said on its answer (board: "Work has it").
  const hasAt = (view: Pick<ConnectionView, 'app' | 'where'>) =>
    existing.find((other) => app !== null && samePlace(other, view));
  const everyFolderHas =
    app === null ? undefined : hasAt({ app, where: { scope: 'user', folder: null, configDir: null } });
  const ownProjects = useMemo(
    () =>
      projects.flatMap((project) => {
        const first = project.folders.find((each) => each.kind !== 'worktree')?.folder;
        return first === undefined ? [] : [{ project, folder: first }];
      }),
    [projects],
  );

  // The steps answered, ticked above the question.
  const partsOn = Object.entries(parts)
    .filter(([server, setting]) => server !== CORE_PART && setting.on)
    .map(([server]) => partName(server, choices.find((choice) => choice.server === server)?.name));
  const listed = (items: readonly string[]) =>
    items.length <= 1 ? (items[0] ?? ADD_COPY.noParts) : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  const kept = Object.values(parts).some((setting) => setting.on && setting.account !== null);
  const done: JourneyDone[] = [];
  if (app !== null && step !== 'app')
    done.push({
      id: 'app',
      label: ADD_COPY.appStep,
      value: app === 'manual' ? ADD_COPY.anotherApp : appWord,
      onChange: step === 'done' ? undefined : reset,
      bare: true,
    });
  if (asksWhere && (step === 'parts' || step === 'approve' || step === 'done'))
    done.push({
      id: 'where',
      label: ADD_COPY.whereStep,
      value: (
        <UntrustedText
          text={
            app === 'manual'
              ? appWord
              : place === 'project' || place === 'folder'
                ? ADD_COPY.inWhere(whereName, shownAt)
                : place === 'profile'
                  ? ADD_COPY.profileAt(shownAt)
                  : place === 'home'
                    ? ADD_COPY.homeAt(shownAt)
                    : place === 'this'
                      ? ADD_COPY.thisCodex
                      : ADD_COPY.everywhere
          }
        />
      ),
      onChange: step === 'done' ? undefined : () => go('where'),
      bare: true,
    });
  if (step === 'approve' || step === 'done')
    done.push({
      id: 'parts',
      label: ADD_COPY.partsStep,
      // "Every account" is every account on this Mac, whichever workspace is in view: said as that.
      value: ADD_COPY.partsDone(listed(partsOn), kept ? null : ADD_COPY.everyAccount),
      onChange: step === 'done' ? undefined : () => go('parts'),
      bare: true,
    });

  let question: ReactNode = null;
  let actions: ReactNode = null;
  const back = (to: Step) => (
    <Button variant="secondary" onClick={() => go(to)}>
      {ADD_COPY.back}
    </Button>
  );
  if (step === 'app') {
    question = (
      <Question title={ADD_COPY.whichApp}>
        <div role="radiogroup" aria-label={ADD_COPY.whichApp} className="grid grid-cols-2 gap-(--cue-space-2)">
          {CONNECTION_APPS.filter((each) => each !== 'manual').map((each) => (
            <OptionCard
              key={each}
              checked={app === each}
              icon={<AppTile app={each} />}
              title={CONNECTION_APP_LABELS[each]}
              sub={ADD_COPY.appSubs[each]}
              onPick={() => pickApp(each)}
            />
          ))}
          <div className="col-span-2">
            <OptionCard
              checked={app === 'manual'}
              icon={<AppTile app="manual" />}
              title={ADD_COPY.anotherApp}
              sub={ADD_COPY.anotherAppSub}
              onPick={() => pickApp('manual')}
            />
          </div>
        </div>
      </Question>
    );
    actions = (
      <Button variant="secondary" onClick={onClose}>
        {ADD_COPY.cancel}
      </Button>
    );
  } else if (step === 'where' && app === 'manual') {
    question = (
      <Question title={ADD_COPY.manualTitle}>
        <Field name="manual-app">
          <FieldLabel>{ADD_COPY.manualLabel}</FieldLabel>
          <Input
            value={manualApp}
            autoComplete="off"
            placeholder={ADD_COPY.manualPlaceholder}
            onValueChange={(value: string) => {
              setManualApp(value);
              setTypedName(null);
            }}
          />
        </Field>
      </Question>
    );
    actions = (
      <>
        {back('app')}
        <Button variant="primary" disabled={manualApp.trim() === ''} onClick={() => go('parts')}>
          {ADD_COPY.continue}
        </Button>
      </>
    );
  } else if (step === 'where' && app === 'codex') {
    question = (
      <Question title={ADD_COPY.whereTitle(CONNECTION_APP_LABELS.codex)}>
        <div role="radiogroup" aria-label={ADD_COPY.whereTitle('Codex')} className="flex flex-col gap-(--cue-space-2)">
          <OptionCard
            checked={place === 'this'}
            title={ADD_COPY.thisCodex}
            sub={ADD_COPY.thisCodexSub}
            tag={
              everyFolderHas === undefined ? undefined : <UntrustedText text={ADD_COPY.has(nameOf(everyFolderHas))} />
            }
            onPick={() => pickPlace('this')}
          />
          <OptionCard
            icon={<Folder className="size-icon-sm" />}
            title={ADD_COPY.anotherHome}
            sub={ADD_COPY.anotherHomeSub}
            onPick={() => void chooseFolder('home')}
          />
        </div>
      </Question>
    );
    actions = back('app');
  } else if (step === 'where') {
    question = (
      <Question title={ADD_COPY.whereTitle(appWord)}>
        <div role="radiogroup" aria-label={ADD_COPY.whereTitle(appWord)} className="flex flex-col gap-(--cue-space-2)">
          <OptionCard
            checked={place === 'all'}
            title={ADD_COPY.everyFolder}
            sub={ADD_COPY.everyFolderSub(appWord)}
            tag={
              everyFolderHas === undefined ? undefined : <UntrustedText text={ADD_COPY.has(nameOf(everyFolderHas))} />
            }
            onPick={() => pickPlace('all')}
          />
          {ownProjects.length === 0 ? null : (
            <div data-slot="your-projects" className="flex flex-col gap-(--cue-space-2)">
              <div
                className={`flex flex-col gap-(--cue-space-1) rounded-surface border px-(--cue-space-3) py-(--cue-space-3) ${place === 'project' ? 'border-accent bg-(--cue-accent-soft)' : 'border-border bg-surface-1'}`}
              >
                <span className="font-medium text-(length:--cue-text-body) text-fg">{ADD_COPY.oneProject}</span>
                <span className="text-(length:--cue-text-ui) text-fg-muted">{ADD_COPY.oneProjectSub}</span>
              </div>
              <div className="ms-(--cue-space-6) flex flex-col gap-(--cue-space-2)">
                {ownProjects.map(({ project, folder: at }) => {
                  const there = hasAt({ app: 'claude-code', where: { scope: 'local', folder: at, configDir: null } });
                  return (
                    <OptionCard
                      key={project.projectId}
                      compact
                      checked={place === 'project' && folder === at}
                      title={<UntrustedText text={project.name} />}
                      sub={<UntrustedText text={shownFolder(at, home)} />}
                      tag={there === undefined ? undefined : <UntrustedText text={ADD_COPY.has(nameOf(there))} />}
                      onPick={() => pickPlace('project', at, project.name)}
                    />
                  );
                })}
              </div>
            </div>
          )}
          <OptionCard
            icon={<Folder className="size-icon-sm" />}
            title={ADD_COPY.anotherFolder}
            sub={ADD_COPY.anotherFolderSub}
            onPick={() => void chooseFolder('folder')}
          />
          <OptionCard
            checked={place === 'profile'}
            title={ADD_COPY.anotherProfile}
            sub={ADD_COPY.anotherProfileSub}
            onPick={() => void chooseFolder('profile')}
          />
        </div>
      </Question>
    );
    actions = back('app');
  } else if (step === 'parts') {
    question = (
      <Question title={<UntrustedText text={ADD_COPY.partsTitle(whereName)} />}>
        <PartsEditor
          choices={choices}
          accounts={accounts}
          settings={parts}
          disabled={false}
          onChange={(server, setting) => setParts((now) => ({ ...now, [server]: setting }))}
        />
      </Question>
    );
    actions = (
      <>
        {back(asksWhere ? 'where' : 'app')}
        <Button variant="primary" onClick={() => go('approve')}>
          {ADD_COPY.continue}
        </Button>
      </>
    );
  } else if (step === 'approve') {
    question = (
      <div className="flex min-w-0 flex-col gap-(--cue-space-3)">
        <Field name="connection-name" invalid={!nameOk}>
          <FieldLabel>{ADD_COPY.nameLabel}</FieldLabel>
          <Input value={name} autoComplete="off" onValueChange={(value: string) => setTypedName(value)} />
          <FieldError
            issues={
              nameWrong !== null ? [{ message: nameWrong }] : nameTaken ? [{ message: ADD_COPY.nameTaken(name) }] : []
            }
          />
        </Field>
        {waiting === null || !nameOk || JSON.stringify(waiting.call) !== key ? null : (
          <WaitingCard
            waiting={waiting}
            words={{
              what: ADD_COPY.approveWhat(name, appWord),
              could: { lead, lines: grants },
              approveLabel: ADD_COPY.approveAdd,
            }}
            approveHere={approveHere}
            approveCall={(approvalId) => ({ ...(asked as ConnectionAddCall), appApproval: approvalId })}
            failed={ADD_COPY.notAdded}
            onApproved={(data) => {
              setWaiting(null);
              setAdded(readAdded(data));
              go('done');
            }}
            onVoid={() => {
              setWaiting(null);
              setSaid({ ok: true, text: MCP_COPY.prepareAgain });
              void change.run(asked as ConnectionAddCall).then((outcome) => {
                if (outcome.state === 'needsTerminal') setWaiting(outcome);
              });
            }}
            onCancelled={onClose}
            onTerminal={() => {
              setWaiting(null);
              go('terminal');
            }}
          />
        )}
      </div>
    );
    actions = null;
  }

  const addedName = added?.connection === null || added === null ? name : nameOf(added.connection);
  const next =
    app === 'manual'
      ? ADD_COPY.pasteIt(appWord)
      : place === 'project' || place === 'folder'
        ? ADD_COPY.openFolder(shownAt, appWord)
        : ADD_COPY.restart(appWord);
  const end =
    step === 'done' && added !== null ? (
      <div className="flex min-w-0 flex-col gap-(--cue-space-3)">
        <p role="status" data-slot="added" className="m-0 text-(length:--cue-text-body) text-fg">
          <span className="font-semibold">
            <UntrustedText text={ADD_COPY.added(addedName)} />
          </span>
          <span className="text-fg-muted">
            {' · '}
            <UntrustedText text={next} />
          </span>
        </p>
        {added.verification === 'failed' ? (
          <p role="alert" className="m-0 text-warn">
            <UntrustedText text={ADD_COPY.notStarted(added.verifyDetail ?? '')} />
          </p>
        ) : null}
        {app === 'manual' && added.snippets !== null ? <Snippets snippets={added.snippets} /> : null}
      </div>
    ) : step === 'terminal' ? (
      <p role="status" className="m-0 text-fg-muted">
        {app === 'manual' ? ADD_COPY.terminalManual : ADD_COPY.terminalKnown}
      </p>
    ) : null;
  const endActions =
    step === 'done' ? (
      <>
        <Button variant="secondary" onClick={reset}>
          {ADD_COPY.addAnother}
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            onAdded(MCP_COPY.addedSaid(addedName, appWord, app === 'manual'));
            if (added?.connection != null) onOpen(added.connection.id);
            else onClose();
          }}
        >
          {added?.connection == null ? ADD_COPY.done : ADD_COPY.openIt}
        </Button>
      </>
    ) : step === 'terminal' ? (
      <Button
        variant="primary"
        onClick={() => {
          onAdded(MCP_COPY.inTerminal);
          onClose();
        }}
      >
        {ADD_COPY.done}
      </Button>
    ) : null;

  return (
    <JourneyShell
      open
      onOpenChange={(open) => {
        if (open) return;
        if (step === 'done') onAdded(MCP_COPY.addedSaid(addedName, appWord, app === 'manual'));
        onClose();
      }}
      title={ADD_COPY.title}
      step={Math.max(1, at)}
      of={order.length}
      done={done}
      actions={end === null ? actions : endActions}
      end={end}
    >
      <section
        aria-label={ADD_COPY.title}
        data-slot="add-connection"
        // The question scrolls inside the dialog, so a long one (the approve card) never runs off the window.
        className="-mx-(--cue-space-1) flex max-h-[calc(100vh-24rem)] min-w-0 flex-col gap-(--cue-space-3) overflow-y-auto px-(--cue-space-1)"
      >
        {question}
        <SaidLine said={said} />
      </section>
    </JourneyShell>
  );
}
