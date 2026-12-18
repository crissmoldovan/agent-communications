/**
 * Linear, from Describe it's question (design 2026-11-22-describe-linear §4.2, §4.3; board
 * `workflows-describe-linear.html`, states `ask` to `unread`): the app's own actions beside the model's choices, and the
 * team list a pick question is answered with.
 *
 * - **The app's actions** are drawn apart from the model's choices: dashed, with Linear's mark, never a radio. Connect
 *   Linear… shows while the workspace has no Linear connection; Connect another Linear account… shows under a pick
 *   question's teams once one is, as often as wanted. Both open Workspace settings' own connect steps as a sheet over
 *   the conversation (`ConnectLinearDialog`); Cancel leaves the question as it was, saying "Not connected".
 * - **The team list** is this workspace's connections and each one's allowed teams (`linear list --teams`), grouped by
 *   connection. Nothing is read from Linear until a team is ticked: then that team is read (`integration show linear
 *   --connection --team`), at most three at a time, its row spinning, then saying what was read in one line that opens to
 *   the lists. An unticked team shows nothing read. At most eight are ticked. A read that fails marks its team "not read"
 *   and says so once a connection, with Try again; the team can still be ticked, and goes as not read.
 *
 * The state lives in `LinearPickScope`, around the card, so moving between its questions keeps what was ticked and read.
 * Everything Linear's admins named — a team, a project, a status, a label, a person — and every connection's name is
 * shown as outside text, never as markup.
 */
import { Button, Checkbox, Chip, Spinner } from '@cueplusplus/ui';
import { Check, X } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import { LoadingLine } from '../../../components/Loading.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { readLinearTeam } from '../../../integrations.ts';
import { type CliResult, errorMessage, LINEAR_APP_ERRORS, type LinearTeamShowV1 } from '../../../ipc.ts';
import { useNavigate } from '../../../navigation.tsx';
import type { LinearConnectionView } from '../../../tenants.ts';
import { ConnectLinearDialog, useLinearConnections, useLinearSuggestions } from '../../tenant/LinearPage.tsx';
import { joinWords } from '../../tenant/TakeOutSheet.tsx';
import { useTenantView } from '../../tenant/TenantProvider.tsx';
import { DESCRIBE_LINEAR_LIMITS, type PickedTeam } from './linear-part.ts';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const LINEAR_PICK_COPY = {
  connect: 'Connect Linear…',
  none: (where: string) => `${where} has none`,
  notConnected: 'Not connected',
  another: 'Connect another Linear account…',
  connectedCount: (count: number) => `${count} connected`,
  connected: (name: string) => `Connected ${name}`,
  team: (key: string, name: string) => `${key} · ${name}`,
  group: (name: string, place: string) => `${name} · ${place}`,
  teams: 'Linear teams',
  reading: 'Reading…',
  counts: (read: LinearTeamShowV1) =>
    [
      read.projects === null ? null : plural(read.projects.length, 'project', 'projects'),
      read.states === null ? null : plural(read.states.length, 'status', 'statuses'),
      read.labels === null ? null : plural(read.labels.length, 'label', 'labels'),
      read.members === null ? null : plural(activePeople(read).length, 'person', 'people'),
    ]
      .filter((part): part is string => part !== null)
      .join(' · '),
  projects: 'Projects',
  statuses: 'Statuses',
  labels: 'Labels',
  people: 'People',
  more: (count: number) => `+${count}`,
  notRead: 'not read',
  couldNotRead: (connection: string, reason: string) => `Couldn’t read ${connection}: ${reason}`,
  tryAgain: 'Try again',
  read: (keys: readonly string[]) => `Read ${joinWords(keys)}`,
  refusedKey: 'Linear refused its key',
  needsApproval: 'Needs approving again in Linear',
  refused: 'Linear refused the request',
  unreachable: 'Linear didn’t answer',
  unreadable: 'its answer could not be read',
  connectionsUnreadable: 'The Linear connections could not be read.',
} as const;

/** The people a team's read names who are active: the ones Describe is told of. */
function activePeople(read: LinearTeamShowV1): { id: string; name: string }[] {
  return (read.members ?? []).filter((member) => member.active);
}

/** The most chips one of a team's lists shows before "+n". */
const CHIPS_SHOWN = 8;

/** The most team reads under way at once (§4.2). */
const READS_AT_ONCE = 3;

/** A team of a connection, by their ids. */
export interface TeamRef {
  readonly connection: string;
  readonly team: string;
}

const refKey = (ref: TeamRef) => `${ref.connection}/${ref.team}`;

/** What became of a team's read. */
export type TeamRead =
  | { readonly state: 'reading' }
  | { readonly state: 'read'; readonly read: LinearTeamShowV1 }
  | { readonly state: 'failed'; readonly reason: string };

/** A failed read in plain words: Linear's refusal of the key, of the request, or no answer. */
function reasonOf(result: CliResult | null, thrown: string | null): string {
  if (thrown !== null) return thrown;
  if (result === null || result.status !== 'failed') return LINEAR_PICK_COPY.unreadable;
  if (result.code === LINEAR_APP_ERRORS.needsApproval) return LINEAR_PICK_COPY.needsApproval;
  if (result.code === 'AUTH_REQUIRED') return LINEAR_PICK_COPY.refusedKey;
  if (result.code === 'PROVIDER_UNAVAILABLE') return LINEAR_PICK_COPY.refused;
  if (result.code === 'TRANSIENT') return LINEAR_PICK_COPY.unreachable;
  return result.message;
}

/** What the card's Linear parts read and do, for one question card. */
export interface LinearPick {
  /** The workspace's label, as its name is said. */
  readonly where: string;
  /** This workspace's Linear connections; null while they are read, `'unreadable'` when they can't be. */
  readonly connections: readonly LinearConnectionView[] | null | 'unreadable';
  readonly ticked: readonly TeamRef[];
  readonly reads: ReadonlyMap<string, TeamRead>;
  readonly tick: (ref: TeamRef, on: boolean) => void;
  /** Reads again a connection's ticked teams whose read failed. */
  readonly retry: (connection: string) => void;
  /** Opens the connect sheet over the conversation. */
  readonly connect: () => void;
  /** The connections made from this card, by name, in order. */
  readonly connected: readonly string[];
  /** The last sheet was closed without connecting. */
  readonly cancelled: boolean;
  /** The ticked teams, each with its connection and what was read of it (null: not read). */
  readonly picked: () => PickedTeam[];
}

const LinearPickContext = createContext<LinearPick | null>(null);

/** The Linear parts of the card around it; null outside a scope, and the card then offers none. */
export function useLinearPick(): LinearPick | null {
  return useContext(LinearPickContext);
}

/**
 * The Linear parts of one question card: this workspace's connections, the teams ticked and what was read of each, and
 * the connect sheet. `tenant` is the conversation's workspace by its word.
 */
export function LinearPickScope({ tenant, children }: { tenant: string; children: ReactNode }) {
  const bridge = useBridge();
  const navigate = useNavigate();
  const { tenants, choose, openSection } = useTenantView();
  const here = tenants.find((each) => each.word === tenant) ?? null;
  const { connections: all, result, reload } = useLinearConnections();
  const profiles = useLinearSuggestions(here === null ? [] : [here]);
  const { suggests } = profiles;
  const [ticked, setTicked] = useState<readonly TeamRef[]>([]);
  const [reads, setReads] = useState<ReadonlyMap<string, TeamRead>>(new Map());
  const [connecting, setConnecting] = useState(false);
  // The connections made from this card, by id: each is named once the list that holds it is read.
  const [made, setMade] = useState<readonly string[]>([]);
  const [cancelled, setCancelled] = useState(false);
  const queue = useRef<TeamRef[]>([]);
  const running = useRef(0);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  const connections = useMemo(
    () =>
      result.state === 'error' || (result.state === 'ready' && all === null)
        ? ('unreadable' as const)
        : all === null
          ? null
          : all.filter((each) => each.tenant === tenant),
    [all, result.state, tenant],
  );

  const connected = useMemo(() => made.flatMap((id) => all?.find((each) => each.id === id)?.name ?? []), [all, made]);

  const set = useCallback((ref: TeamRef, read: TeamRead) => {
    if (!live.current) return;
    setReads((before) => new Map(before).set(refKey(ref), read));
  }, []);

  // Starts the reads waiting, while fewer than three are under way.
  const pump = useCallback(() => {
    while (running.current < READS_AT_ONCE && queue.current.length > 0) {
      const ref = queue.current.shift() as TeamRef;
      running.current += 1;
      void (async () => {
        let result: CliResult | null = null;
        let thrown: string | null = null;
        try {
          result = await bridge.cli({
            kind: 'integrationShow',
            integration: 'linear',
            connection: ref.connection,
            team: ref.team,
          });
        } catch (error) {
          thrown = errorMessage(error);
        }
        const read = result?.status === 'ok' ? readLinearTeam(result.data) : null;
        set(ref, read === null ? { state: 'failed', reason: reasonOf(result, thrown) } : { state: 'read', read });
        running.current -= 1;
        pump();
      })();
    }
  }, [bridge, set]);

  const read = useCallback(
    (ref: TeamRef) => {
      set(ref, { state: 'reading' });
      queue.current.push(ref);
      pump();
    },
    [pump, set],
  );

  const tick = useCallback(
    (ref: TeamRef, on: boolean) => {
      const key = refKey(ref);
      if (!on) {
        setTicked((before) => before.filter((each) => refKey(each) !== key));
        return;
      }
      if (ticked.some((each) => refKey(each) === key) || ticked.length >= DESCRIBE_LINEAR_LIMITS.teams) return;
      setTicked([...ticked, ref]);
      // A team is read when it is ticked (§4.2), once: a read under way or done is not asked again.
      const was = reads.get(key);
      if (was === undefined || was.state === 'failed') read(ref);
    },
    [read, reads, ticked],
  );

  const retry = useCallback(
    (connection: string) => {
      for (const ref of ticked)
        if (ref.connection === connection && reads.get(refKey(ref))?.state === 'failed') read(ref);
    },
    [read, reads, ticked],
  );

  const picked = useCallback((): PickedTeam[] => {
    if (connections === null || connections === 'unreadable') return [];
    return ticked.flatMap((ref) => {
      const connection = connections.find((each) => each.id === ref.connection);
      const team = connection?.teams?.find((each) => each.id === ref.team);
      if (connection === undefined || team === undefined) return [];
      const got = reads.get(refKey(ref));
      return [{ connection, team, read: got?.state === 'read' ? got.read : null }];
    });
  }, [connections, reads, ticked]);

  const value: LinearPick = {
    where: here?.label ?? tenant,
    connections,
    ticked,
    reads,
    tick,
    retry,
    connect: () => {
      setCancelled(false);
      setConnecting(true);
    },
    connected,
    cancelled,
    picked,
  };

  return (
    <LinearPickContext.Provider value={value}>
      {children}
      {connecting ? (
        <ConnectLinearDialog
          tenants={tenants}
          into={tenant}
          fixed
          suggests={suggests}
          profiles={profiles}
          onClose={() => {
            setConnecting(false);
            setCancelled(true);
          }}
          onConnected={(connection) => {
            setConnecting(false);
            if (connection.id !== '') setMade((before) => [...before, connection.id]);
            void reload();
          }}
          onGoTo={
            navigate === null
              ? undefined
              : (word) => {
                  choose({ kind: 'one', word });
                  openSection({ kind: 'linear' });
                  navigate({ screen: 'workspace' });
                }
          }
        />
      ) : null}
    </LinearPickContext.Provider>
  );
}

/** Linear's mark, on the app's own actions. */
function Mark() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-control bg-surface-3 text-(length:--cue-text-label) text-fg-muted"
    >
      ◇
    </span>
  );
}

/** The app's own action in the model's question (§4.2): dashed, with Linear's mark, its words and a quiet note. */
function AppAction({ slot, label, note, onPress }: { slot: string; label: string; note: string; onPress: () => void }) {
  return (
    <button
      type="button"
      data-slot={slot}
      onClick={onPress}
      className="flex min-h-11 w-full items-center gap-(--cue-space-3) rounded-control border border-border border-dashed bg-transparent px-(--cue-space-3) py-(--cue-space-2) text-left text-fg hover:border-accent hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-(--cue-focus)"
    >
      <Mark />
      <span className="font-medium">{label}</span>
      <span className="ml-auto whitespace-nowrap text-(length:--cue-text-label) text-fg-muted">
        <UntrustedText text={note} />
      </span>
    </button>
  );
}

/** "✓ <words>": a line the app says in the conversation, as a look-up's line is said. */
function SaidLine({ slot, children }: { slot: string; children: ReactNode }) {
  return (
    <p role="status" data-slot={slot} className="m-0 flex items-center gap-(--cue-space-2) text-fg-muted">
      <Check aria-hidden="true" className="size-(--cue-icon-sm) text-ok" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** The connections made from this card, each said once. */
function ConnectedNotes({ pick }: { pick: LinearPick }) {
  return (
    <>
      {pick.connected.map((name, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: one note per connection made, in the order they were made.
        <SaidLine key={at} slot="linear-connected">
          <UntrustedText text={LINEAR_PICK_COPY.connected(name)} />
        </SaidLine>
      ))}
    </>
  );
}

/**
 * Connect Linear…, while the conversation's workspace has no Linear connection (§4.2): on a pick question, and on any
 * question about a Linear step. Nothing while the connections are read, or once there is one.
 */
export function ConnectLinearAction({ pick }: { pick: LinearPick }) {
  const none = Array.isArray(pick.connections) && pick.connections.length === 0;
  return (
    <>
      <ConnectedNotes pick={pick} />
      {none ? (
        <AppAction
          slot="linear-connect"
          label={LINEAR_PICK_COPY.connect}
          note={pick.cancelled ? LINEAR_PICK_COPY.notConnected : LINEAR_PICK_COPY.none(pick.where)}
          onPress={pick.connect}
        />
      ) : null}
    </>
  );
}

/** A team's lists, opened from its one line (board `teams`): each list's first chips, and how many more. */
function TeamLists({ read }: { read: LinearTeamShowV1 }) {
  const lists: [string, readonly { id: string; name: string; type?: string }[] | null][] = [
    [LINEAR_PICK_COPY.projects, read.projects],
    [LINEAR_PICK_COPY.statuses, read.states],
    [LINEAR_PICK_COPY.labels, read.labels],
    [LINEAR_PICK_COPY.people, read.members === null ? null : activePeople(read)],
  ];
  return (
    <dl
      data-slot="linear-team-lists"
      className="m-0 grid grid-cols-[5rem_minmax(0,1fr)] gap-x-(--cue-space-2) gap-y-(--cue-space-1) px-(--cue-space-3) pb-(--cue-space-2) text-(length:--cue-text-label)"
    >
      {lists.map(([label, list]) =>
        list === null ? null : (
          <div key={label} className="contents">
            <dt className="pt-0.5 text-fg-muted">{label}</dt>
            <dd className="m-0 flex flex-wrap gap-(--cue-space-1)">
              {list.slice(0, CHIPS_SHOWN).map((entry) => (
                <Chip key={entry.id} tone="neutral" variant="tag">
                  <UntrustedText text={entry.name} />
                </Chip>
              ))}
              {list.length > CHIPS_SHOWN ? (
                <span className="text-fg-muted">{LINEAR_PICK_COPY.more(list.length - CHIPS_SHOWN)}</span>
              ) : null}
            </dd>
          </div>
        ),
      )}
    </dl>
  );
}

/** One team to tick: its key and name, and once ticked, its read: spinning, its one line, or "not read". */
function TeamRow({
  pick,
  connection,
  team,
}: {
  pick: LinearPick;
  connection: LinearConnectionView;
  team: { id: string; key: string; name: string };
}) {
  const [open, setOpen] = useState(false);
  const ref = { connection: connection.id, team: team.id };
  const on = pick.ticked.some((each) => refKey(each) === refKey(ref));
  const full = !on && pick.ticked.length >= DESCRIBE_LINEAR_LIMITS.teams;
  // An unticked team says nothing of what was read (§4.2).
  const got = on ? pick.reads.get(refKey(ref)) : undefined;
  return (
    <div
      data-team={team.key}
      data-on={on}
      className={`flex flex-col rounded-control border ${on ? 'border-accent bg-accent-soft' : 'border-border bg-bg'}`}
    >
      <div className="flex items-start gap-(--cue-space-3) px-(--cue-space-3) py-(--cue-space-2)">
        <Checkbox
          aria-label={team.key}
          checked={on}
          disabled={full}
          className="mt-0.5"
          onCheckedChange={(checked) => pick.tick(ref, checked === true)}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
          <span className="font-medium text-fg">
            <UntrustedText text={LINEAR_PICK_COPY.team(team.key, team.name)} />
          </span>
          {got === undefined ? null : got.state === 'reading' ? (
            <span data-slot="linear-reading" className="flex items-center gap-(--cue-space-2) text-fg-muted">
              <Spinner size="sm" label={LINEAR_PICK_COPY.reading} />
              <span className="text-(length:--cue-text-label)">{LINEAR_PICK_COPY.reading}</span>
            </span>
          ) : got.state === 'failed' ? (
            <span className="self-start" data-slot="linear-not-read">
              <Chip tone="warn" variant="tinted">
                {LINEAR_PICK_COPY.notRead}
              </Chip>
            </span>
          ) : (
            <button
              type="button"
              data-slot="linear-counts"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="cursor-pointer self-start rounded-control border-0 bg-transparent p-0 text-left text-(length:--cue-text-label) text-fg-muted hover:text-fg"
            >
              {LINEAR_PICK_COPY.counts(got.read)}
              <span aria-hidden="true">{open ? ' ⌄' : ' ›'}</span>
            </button>
          )}
        </span>
      </div>
      {got?.state === 'read' && open ? <TeamLists read={got.read} /> : null}
    </div>
  );
}

/**
 * A pick question's teams (§4.2, board `teams`, `another`, `unread`): what the app read, said as a line; each connection
 * a read failed for, said once with Try again; the teams by connection; and Connect another Linear account….
 */
export function LinearTeamPick({ pick }: { pick: LinearPick }) {
  const { connections } = pick;
  if (connections === null) return <LoadingLine wide />;
  if (connections === 'unreadable')
    return (
      <p role="alert" className="m-0 text-danger">
        {LINEAR_PICK_COPY.connectionsUnreadable}
      </p>
    );
  if (connections.length === 0) return <ConnectLinearAction pick={pick} />;
  const teamOf = (ref: TeamRef) =>
    connections.find((each) => each.id === ref.connection)?.teams?.find((each) => each.id === ref.team) ?? null;
  const readKeys = pick.ticked.flatMap((ref) =>
    pick.reads.get(refKey(ref))?.state === 'read' ? [teamOf(ref)?.key ?? ''] : [],
  );
  // Each connection whose ticked teams could not be read, said once, with the first reason.
  const failed = connections.flatMap((connection) => {
    const reason = pick.ticked
      .filter((ref) => ref.connection === connection.id)
      .map((ref) => pick.reads.get(refKey(ref)))
      .find((got): got is Extract<TeamRead, { state: 'failed' }> => got?.state === 'failed');
    return reason === undefined ? [] : [{ connection, reason: reason.reason }];
  });
  return (
    <div data-slot="linear-teams" className="flex flex-col gap-(--cue-space-3)">
      <ConnectedNotes pick={pick} />
      {failed.map(({ connection, reason }) => (
        <div
          key={connection.id}
          role="alert"
          data-slot="linear-read-failed"
          className="flex flex-wrap items-center gap-(--cue-space-2) text-fg-muted"
        >
          <X aria-hidden="true" className="size-(--cue-icon-sm) text-warn" />
          <span className="min-w-0 flex-1">
            <UntrustedText text={LINEAR_PICK_COPY.couldNotRead(connection.name, reason)} />
          </span>
          <Button size="sm" variant="secondary" onClick={() => pick.retry(connection.id)}>
            {LINEAR_PICK_COPY.tryAgain}
          </Button>
        </div>
      ))}
      {readKeys.length === 0 ? null : (
        <SaidLine slot="linear-read">
          <UntrustedText text={LINEAR_PICK_COPY.read(readKeys)} />
        </SaidLine>
      )}
      <fieldset
        aria-label={LINEAR_PICK_COPY.teams}
        className="m-0 flex min-w-0 flex-col gap-(--cue-space-3) border-0 p-0"
      >
        {connections.map((connection) => (
          <div key={connection.id} data-connection={connection.id} className="flex flex-col gap-(--cue-space-2)">
            <p className="m-0 text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText
                text={LINEAR_PICK_COPY.group(
                  connection.name,
                  connection.organizationUrlKey === null
                    ? connection.organization
                    : `${connection.organizationUrlKey}.linear.app`,
                )}
              />
            </p>
            {(connection.teams ?? []).map((team) => (
              <TeamRow key={team.id} pick={pick} connection={connection} team={team} />
            ))}
          </div>
        ))}
      </fieldset>
      <AppAction
        slot="linear-another"
        label={LINEAR_PICK_COPY.another}
        note={LINEAR_PICK_COPY.connectedCount(connections.length)}
        onPress={pick.connect}
      />
    </div>
  );
}
