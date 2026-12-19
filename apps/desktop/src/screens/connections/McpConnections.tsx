/**
 * Tools for agents (screens rework design 2026-11-16, §6; board `tools.html`): each place an app uses Agent Comms — a
 * connection — in a list beside the one open (L1). The list's top is one row, its title and + Add (L2); a row is its
 * name and when it was last used, its app and where, and a dot and a word only for what needs the person (Older
 * version, Old key, Not opened yet…), with one strip above the rows when some start an older Agent Comms (Update…). An
 * app that still starts Agent Comms as separate entries has a row too, whose page combines them into a connection.
 * A connection's page is `ConnectionPage`; Add a connection is a journey (`AddConnection`). Reads `connection list`,
 * `channels` (the parts, D20), `label` (the accounts a part can be kept to), `update --check`, and the person's
 * projects, for the where. Every change goes the way the app already sends it; the test build only shows.
 */
import { Button } from '@cueplusplus/ui';
import { Plug, Plus } from 'lucide-react';
import { type ReactNode, useId, useLayoutEffect, useMemo, useState } from 'react';
import { useAppBuild } from '../../app-build.ts';
import { setupsAtTerminal } from '../../components/DoInTerminal.tsx';
import { ListDetail } from '../../components/ListDetail.tsx';
import { ListIconButton } from '../../components/ListHeader.tsx';
import {
  DetailHeader,
  ListItem,
  ListItems,
  type MarkTone,
  NothingOpen,
  RowLines,
  StatusMark,
} from '../../components/ListItems.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../../components/PageStates.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useListSlot } from '../../components/Workspace.tsx';
import { APP_LABELS, readUpdateCheck, type UpdateCheckView } from '../../connections.ts';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import type { McpClient } from '../../ipc.ts';
import {
  type AccountChoice,
  appName,
  type ChannelsForConnections,
  type ConnectionView,
  nameOf,
  readAccountChoices,
  readConnectionList,
  readMigrated,
  readPartChoices,
} from '../../mcp-connections.ts';
import { takeDestination, useArrival } from '../../navigation.tsx';
import { type ProjectV1, readProjects } from '../../workflows/types.ts';
import { NeedsCard, SaidLine, ShortAgo } from '../agents-parts.tsx';
import { ScreenFrame } from '../Screen.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { AddConnection } from './AddConnection.tsx';
import { ConnectionPage } from './ConnectionPage.tsx';
import { MCP_COPY, MCP_HELP, ONE_COPY } from './copy.ts';
import { PreparedDialog } from './Prepared.tsx';
import { behindVersion, rowMeta, standingOf } from './rows.ts';

/** What the list reads, each read into the shape the screen shows. */
interface Reads {
  connections: { connections: ConnectionView[]; problems: string[] };
  channels: ChannelsForConnections;
  accounts: AccountChoice[];
}

/** What is open beside the list: a connection, or an app's separate entries. */
type Open = { kind: 'connection'; id: string; part?: string | undefined } | { kind: 'separate'; client: McpClient };

const TONE: Readonly<Record<'ok' | 'warn' | 'danger' | 'idle', MarkTone>> = {
  ok: 'ok',
  warn: 'warn',
  danger: 'danger',
  idle: 'neutral',
};

/** Which change is asked for in a dialog of its own: the update, or combining separate entries. */
type Asking = { kind: 'update' } | { kind: 'combine'; client: McpClient | null } | null;

export function McpConnections() {
  const { installation } = useAppData();
  const ready = installation.state === 'ready' ? installation.value : null;
  const version = ready?.version ?? null;
  const home = ready?.home ?? null;
  const eventsInstalled = ready?.present.includes('events-daemon') === true;
  const list = useCall<unknown>({ kind: 'connectionList' });
  const channels = useCall<unknown>({ kind: 'channels' });
  const label = useCall<unknown>({ kind: 'label' });
  const updates = supports(version, 'bringUpToDate');
  const checked = useCall<unknown>(updates ? { kind: 'updateCheck' } : null);
  const projectsRead = useCall<unknown>(eventsInstalled ? { kind: 'eventsProjectsList' } : null);
  const reload = async () => {
    await Promise.all([list.reload(), channels.reload(), label.reload()]);
  };
  useReloadOnReturn(reload);
  // The test build changes no app's settings: its core would write the person's real client configs (0.32.0).
  const readOnly = useAppBuild()?.isTest === true;
  // Where nothing attests the app as the person's (Windows and Linux), each loosening is approved in Terminal.
  const approveHere = !setupsAtTerminal();
  const { view: tenantView } = useTenantView();

  const [open, setOpen] = useState<Open | null>(() => {
    const asked = takeDestination('connections', (destination) => destination.connection !== undefined);
    return asked?.connection === undefined ? null : { kind: 'connection', id: asked.connection, part: asked.part };
  });
  useArrival(
    'connections',
    (destination) => {
      if (destination.connection !== undefined)
        setOpen({ kind: 'connection', id: destination.connection, part: destination.part });
    },
    (destination) => destination.connection !== undefined,
  );
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState<Asking>(null);
  const [said, setSaid] = useState<string | null>(null);

  const reads = useMemo(():
    | { state: 'loading' }
    | { state: 'error'; message: string }
    | { state: 'ready'; value: Reads } => {
    if (list.result.state === 'loading' || channels.result.state === 'loading' || label.result.state === 'loading')
      return { state: 'loading' };
    if (list.result.state === 'error') return { state: 'error', message: list.result.message };
    if (channels.result.state === 'error') return { state: 'error', message: channels.result.message };
    const connections = readConnectionList(list.result.value);
    if (connections === null) return { state: 'error', message: MCP_COPY.notRead };
    const parts = readPartChoices(channels.result.value);
    if (parts === null) return { state: 'error', message: MCP_COPY.partsNotRead };
    const accounts = label.result.state === 'ready' ? (readAccountChoices(label.result.value) ?? []) : [];
    return { state: 'ready', value: { connections, channels: parts, accounts } };
  }, [list.result, channels.result, label.result]);
  const check = useMemo((): UpdateCheckView | null => {
    if (!updates || checked.result.state !== 'ready') return null;
    return readUpdateCheck(checked.result.value);
  }, [updates, checked.result]);
  const projects = useMemo((): ProjectV1[] => {
    if (projectsRead.result.state !== 'ready') return [];
    try {
      return readProjects(projectsRead.result.value).projects;
    } catch {
      return [];
    }
  }, [projectsRead.result]);
  const ownProjects = projects.filter((project) => tenantView.kind === 'all' || project.tenant === tenantView.word);

  const views = reads.state === 'ready' ? reads.value.connections.connections : [];
  // The apps that still start Agent Comms as separate entries: a row each, which combines them.
  const separate = useMemo(() => {
    if (reads.state !== 'ready') return [];
    const by = new Map<McpClient, number>();
    for (const entry of reads.value.channels.standalone) by.set(entry.client, (by.get(entry.client) ?? 0) + 1);
    return [...by.entries()].map(([client, count]) => ({ client, count }));
  }, [reads]);
  const older = (view: ConnectionView) => behindVersion(view, check);
  const behind = views.filter((view) => older(view) !== null);
  // Beside the list, the first is open until another is picked (board: List); one at a time, none opens itself.
  const beside = useListSlot() !== undefined;
  const shownOpen: Open | null =
    open ?? (beside && views[0] !== undefined ? { kind: 'connection', id: views[0].id } : null);
  const none = reads.state === 'ready' && views.length === 0 && separate.length === 0;
  const [empty, setEmpty] = useState(false);
  useLayoutEffect(
    () => setEmpty(none || (reads.state === 'ready' && views.length === 0)),
    [none, reads.state, views.length],
  );

  const pick = (next: Open) => {
    setSaid(null);
    setOpen(next);
  };

  let body: ReactNode = null;
  let emptyState: ReactNode | undefined;
  let detail: ReactNode | null = null;
  if (reads.state === 'loading') {
    body = <RowsSkeleton rows={5} />;
    if (open !== null) detail = <DetailSkeleton />;
  } else if (reads.state === 'error') {
    emptyState = (
      <PageError
        title={MCP_COPY.unreadable}
        reason={<UntrustedText text={reads.message} />}
        onRetry={() => void reload()}
      />
    );
  } else if (views.length === 0) {
    emptyState = (
      <PageEmpty
        icon={Plug}
        title={MCP_COPY.empty}
        actions={
          readOnly ? null : (
            <>
              {separate.length === 0 ? null : (
                <Button variant="primary" onClick={() => setAsking({ kind: 'combine', client: null })}>
                  {MCP_COPY.combine}
                </Button>
              )}
              <Button variant={separate.length === 0 ? 'primary' : 'secondary'} onClick={() => setAdding(true)}>
                {MCP_COPY.addFirst}
              </Button>
            </>
          )
        }
      />
    );
  } else {
    const value = reads.value;
    body = (
      <>
        {behind.length === 0 ? null : (
          <div
            data-slot="update-strip"
            className="mx-(--cue-space-1) mb-(--cue-space-1) flex min-w-0 items-center gap-(--cue-space-2) rounded-control bg-(--cue-warn-soft) px-(--cue-space-3) py-(--cue-space-2)"
          >
            <span aria-hidden="true" className="size-[0.4375rem] shrink-0 rounded-full bg-warn" />
            <span className="min-w-0 flex-1 truncate text-(length:--cue-text-ui) text-fg">
              {MCP_COPY.needUpdate(behind.length)}
            </span>
            <Button size="sm" variant="secondary" disabled={readOnly} onClick={() => setAsking({ kind: 'update' })}>
              {MCP_COPY.update}
            </Button>
          </div>
        )}
        <ListItems label={MCP_COPY.title}>
          {views.map((view) => {
            const standing = standingOf(view, home, older(view));
            return (
              <ListItem
                key={view.id}
                current={shownOpen?.kind === 'connection' && shownOpen.id === view.id}
                onOpen={() => pick({ kind: 'connection', id: view.id })}
                label={MCP_COPY.openLabel(nameOf(view))}
                data-connection={view.id}
              >
                <RowLines
                  title={
                    <span data-slot="connection-name">
                      <UntrustedText text={nameOf(view)} />
                    </span>
                  }
                  when={view.lastUsed === null ? null : <ShortAgo at={view.lastUsed} />}
                  meta={<UntrustedText text={rowMeta(view, home, projects)} />}
                  status={
                    standing.quiet ? null : (
                      <span data-slot="connection-state" title={standing.line}>
                        <StatusMark tone={TONE[standing.tone]}>{standing.word}</StatusMark>
                      </span>
                    )
                  }
                />
              </ListItem>
            );
          })}
          {separate.map(({ client }) => (
            <ListItem
              key={`separate:${client}`}
              current={shownOpen?.kind === 'separate' && shownOpen.client === client}
              onOpen={() => pick({ kind: 'separate', client })}
              label={MCP_COPY.openLabel(APP_LABELS[client])}
              data-separate={client}
            >
              <RowLines
                title={APP_LABELS[client]}
                meta={MCP_COPY.separate(APP_LABELS[client])}
                status={<StatusMark tone="warn">{MCP_COPY.separateEntries}</StatusMark>}
              />
            </ListItem>
          ))}
        </ListItems>
        {value.connections.problems.length === 0 ? null : (
          <div className="flex flex-col gap-(--cue-space-1) px-(--cue-space-3) py-(--cue-space-2)">
            {value.connections.problems.map((problem) => (
              <p key={problem} role="alert" className="m-0 text-(length:--cue-text-ui) text-warn">
                <UntrustedText text={problem} />
              </p>
            ))}
          </div>
        )}
      </>
    );
    if (shownOpen?.kind === 'connection') {
      const one = views.find((view) => view.id === shownOpen.id);
      if (one !== undefined)
        detail = (
          <div className="flex min-w-0 flex-col gap-(--cue-space-3)">
            {said === null ? null : <SaidLine said={{ ok: true, text: <UntrustedText text={said} /> }} />}
            <ConnectionPage
              key={one.id}
              view={one}
              choices={value.channels.parts}
              accounts={value.accounts}
              home={home}
              projects={projects}
              older={older(one)}
              latest={check?.latest ?? version}
              approveHere={approveHere}
              readOnly={readOnly}
              partAsked={open?.kind === 'connection' && open.id === one.id ? open.part : undefined}
              onGone={(line) => {
                setOpen(null);
                setSaid(line);
                void reload();
              }}
              onChanged={reload}
              onUpdate={() => setAsking({ kind: 'update' })}
            />
          </div>
        );
    } else if (shownOpen?.kind === 'separate') {
      const entry = separate.find((each) => each.client === shownOpen.client);
      if (entry !== undefined)
        detail = (
          <SeparatePage
            client={entry.client}
            count={entry.count}
            readOnly={readOnly}
            onCombine={() => setAsking({ kind: 'combine', client: entry.client })}
          />
        );
    }
  }

  const behindNames = behind.map(nameOf);
  const behindApps = [...new Set(behind.map((view) => appName(view.app)))];
  const words = (items: readonly string[]) =>
    items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

  return (
    <ScreenFrame
      title={MCP_COPY.title}
      help={MCP_HELP}
      width="full"
      actions={
        readOnly || empty || reads.state !== 'ready' ? null : (
          // A + icon as Discover's, its name on hover (the owner, 2026-11-23: no filled button on a head).
          <ListIconButton label={MCP_COPY.addLabel} icon={Plus} onClick={() => setAdding(true)} />
        )
      }
    >
      {readOnly ? (
        <p role="note" className="rounded-control bg-(--cue-warn-soft) px-(--cue-space-3) py-(--cue-space-2) text-warn">
          {MCP_COPY.testBanner}
        </p>
      ) : null}
      <ListDetail
        label={MCP_COPY.title}
        detail={detail}
        placeholder={<NothingOpen title={MCP_COPY.nothingOpen} />}
        onBack={() => setOpen(null)}
        busy={reads.state === 'loading'}
        empty={emptyState}
      >
        {body}
      </ListDetail>
      {adding && reads.state === 'ready' && !readOnly ? (
        <AddConnection
          choices={reads.value.channels.parts}
          accounts={reads.value.accounts}
          existing={views}
          home={home}
          projects={ownProjects}
          eventsInstalled={eventsInstalled}
          approveHere={approveHere}
          onClose={() => {
            setAdding(false);
            void reload();
          }}
          onAdded={(line) => {
            setSaid(line);
            void reload();
          }}
          onOpen={(id) => {
            setAdding(false);
            setOpen({ kind: 'connection', id });
            void reload();
          }}
        />
      ) : null}
      {asking?.kind === 'update' ? (
        <PreparedDialog
          title={MCP_COPY.updateTitle}
          prepare={{ kind: 'update' }}
          approve={(approvalId) => ({ kind: 'updateApproved', approvalId })}
          words={{
            what: MCP_COPY.updateWhat(behindNames.length === 0 ? 'every app' : words(behindNames)),
            now:
              behind.length === 0
                ? undefined
                : MCP_COPY.updateNow(older(behind[0] as ConnectionView) ?? '', words(behindApps)),
            after:
              behind.length === 0 ? undefined : MCP_COPY.updateAfter(check?.latest ?? version ?? '', behind.length > 1),
            note: MCP_COPY.updateNote,
            approveLabel: MCP_COPY.updateApprove,
          }}
          approveHere={approveHere}
          failed={MCP_COPY.notUpdated}
          onApproved={(data, atOnce) => {
            setAsking(null);
            const result = data as { ok?: unknown; status?: unknown } | null;
            setSaid(
              atOnce
                ? MCP_COPY.upToDate
                : result?.ok === false
                  ? MCP_COPY.unfinished(typeof result.status === 'string' ? result.status : null)
                  : MCP_COPY.updated,
            );
            void Promise.all([reload(), checked.reload()]);
          }}
          onClose={() => setAsking(null)}
        />
      ) : null}
      {asking?.kind === 'combine' ? (
        <PreparedDialog
          title={MCP_COPY.combineTitle}
          prepare={
            asking.client === null
              ? { kind: 'connectionMigrate' }
              : { kind: 'connectionMigrate', client: asking.client }
          }
          approve={(approvalId) =>
            asking.client === null
              ? { kind: 'connectionMigrate', appApproval: approvalId }
              : { kind: 'connectionMigrate', client: asking.client, appApproval: approvalId }
          }
          words={{ what: MCP_COPY.combineWhat(asking.client === null ? null : APP_LABELS[asking.client]) }}
          approveHere={approveHere}
          failed={MCP_COPY.notMoved}
          onApproved={(data) => {
            setAsking(null);
            const result = readMigrated(data);
            setSaid(
              [
                ...result.migrated.map((each) => MCP_COPY.moved(each.name, each.app, each.replaced)),
                ...result.left.map((each) => MCP_COPY.left(each.name, each.path, each.why)),
                MCP_COPY.moveAfter,
              ].join(' '),
            );
            const first = result.migrated[0];
            setOpen(first === undefined ? null : { kind: 'connection', id: first.id });
            void reload();
          }}
          onClose={() => setAsking(null)}
        />
      ) : null}
    </ScreenFrame>
  );
}

/** An app's separate entries (board: Cursor · separate entries): its page, and the one way to combine them. */
function SeparatePage({
  client,
  count,
  readOnly,
  onCombine,
}: {
  client: McpClient;
  count: number;
  readOnly: boolean;
  onCombine: () => void;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-slot="separate-page"
      data-separate={client}
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-4)"
    >
      <DetailHeader
        titleId={titleId}
        title={APP_LABELS[client]}
        meta={MCP_COPY.separate(APP_LABELS[client])}
        state={{ tone: 'warn', words: MCP_COPY.separateEntries }}
      />
      <NeedsCard
        title={ONE_COPY.separateTitle}
        line={ONE_COPY.separateLine(count)}
        actions={
          readOnly ? null : (
            <Button size="sm" variant="primary" onClick={onCombine}>
              {ONE_COPY.combineOne}
            </Button>
          )
        }
      />
    </section>
  );
}
