/**
 * Discover projects (design 2026-11-18-discover-projects; board `projects-discover.html`, approved by the owner
 * 2026-11-19): the folders agent sessions worked in that are no project yet, one row each, read from the activity record
 * alone — folders, counts, account and Slack conversation names, never what a message says — and the ticked ones added
 * with Add a project's own `project add`, one at a time.
 *
 * It opens beside the list when the person presses Discover projects…, and reads only then: a few days a call, newest
 * first, so its bar says how many of the kept days it has read, and Stop takes effect between calls (§3, §6). Nothing is
 * ticked at first, nothing is kept about the folders left unticked (owner decision 2), a folder outside the allowed ones
 * is listed with a warning triangle that allows it — here, or through Claude Stream's own link where Claude Stream sets
 * the folders — and can be ticked and allowed in bulk (§7). The home folder comes allowed, for a project that groups
 * (the owner, 2026-11-19), and is never sent to Claude Stream. Add leaves Routing empty (decision 1). What the page
 * means is in its ⓘ alone (screen text T3).
 */
import {
  AlertDialog,
  Button,
  Checkbox,
  Chip,
  DropdownMenu,
  IconButton,
  Input,
  Progress,
  Skeleton,
  Spinner,
} from '@cueplusplus/ui';
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Folder,
  FolderGit2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { DISCOVER_ICON } from '../../components/ListHeader.tsx';
import { DetailHeader, StatusMark } from '../../components/ListItems.tsx';
import { SenderWords } from '../../components/OutsideText.tsx';
import { PageEmpty, PageError } from '../../components/PageStates.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { isProjectId } from '../../grammar.ts';
import {
  folderIsInside,
  readAgentSessions,
  readFoldersTicket,
  rootsKey,
  WORKING_FOLDERS_MOST,
} from '../../integrations.ts';
import { type ActivityFoldersV1, type ActivityFolderV1, type CliResult, errorMessage } from '../../ipc.ts';
import { folderWords, shownFolder } from '../../lanes.ts';
import { useShellNavigate } from '../../navigation.tsx';
import { TENANT_PERSONAL, type TenantViewV1 } from '../../tenants.ts';
import {
  type ProjectFolderStateV1,
  type ProjectScanResultV1,
  type ProjectV1,
  readProjectFolder,
  readScan,
} from '../../workflows/types.ts';
import { appWords } from '../activity-places.ts';
import { ShortAgo } from '../agents-parts.tsx';
import { TenantMark } from '../tenant/Switcher.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { ADD_PROJECT_COPY } from './AddProject.tsx';
import {
  buildSuggestions,
  DEFAULT_KEPT_DAYS,
  daysCovered,
  type FolderReads,
  idProblems,
  inLinks,
  mergeWindow,
  nowSuggested,
  proposedWorkspace,
  type Resolution,
  readActivityFolders,
  resolveFolder,
  type Suggestion,
  WINDOW_DAYS,
  windowAt,
  workspaceHere,
  worktreesOf,
} from './discover-model.ts';
import { shortRepo } from './folder-git.ts';
import { projectDocument, projectIdOf } from './shared.tsx';

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** How often a folder sent to Claude Stream is read again, and for how long at most (§7.2). */
export const STREAM_READ_EVERY_MS = 2000;
export const STREAM_WAIT_MOST_MS = 2 * 60 * 1000;

export const DISCOVER_COPY = {
  open: 'Discover projects…',
  title: 'Discover projects',
  about: 'About Discover projects',
  // The ⓘ (board `#info`): the page's meaning, never on the page.
  info: (days: number) => [
    `Reads the activity record of the last ${days} days: the folders agent sessions worked in, how many sessions, and the accounts and Slack channels they used. Never what a message says.`,
    'Left out: folders already in a project, /, system and temporary folders. A repository’s worktrees and subfolders are one row.',
    'Nothing is added until you press Add.',
  ],
  close: 'Close',
  // Reading (`#scanning`) and adding (`#adding`): a banner with how far, and Stop.
  discovering: 'Discovering projects',
  days: (read: number, of: number) => `${read} of ${of} days`,
  stop: 'Stop',
  goOn: 'Go on',
  adding: 'Adding projects',
  addingOf: (at: number, of: number) => `${at} of ${of}`,
  // The selection bar (`#suggestions`).
  selectAll: 'Select all',
  ticked: (n: number, of: number) => `${n} of ${of}`,
  add: (n: number) => (n === 0 ? 'Add projects' : n === 1 ? 'Add 1 project' : `Add ${n} projects`),
  allowN: (n: number) => (n === 1 ? 'Allow 1 folder' : `Allow ${n} folders`),
  // One row.
  addRow: (name: string) => `Add ${name}`,
  nameFor: (folder: string) => `Name for ${folder}`,
  workspaceFor: (name: string) => `Workspace for ${name}`,
  workspaces: 'Workspaces',
  github: (repo: string) => `GitHub ${shortRepo(repo)}`,
  aFolder: 'A folder',
  worktrees: (n: number) => plural(n, 'worktree', 'worktrees'),
  // A folder outside the allowed ones (§7.1): a warning triangle named for it; its hover says why.
  allowFolder: (folder: string) => `Allow ${folder}`,
  notAllowedTip: 'Outside the folders sessions may work in',
  notAllowedStream: 'Outside the folders Claude Stream lets sessions work in',
  waiting: 'Waiting for Claude Stream',
  // A name from the session's title (§7.6), offered on the row: pressed, it fills the name.
  nameIt: (name: string) => `Name it ${name}`,
  // Claude Stream sets the folders and its relay has no link to add one (§7.2): the triangle's ⓘ says where they are set.
  whyStreamTerm: 'Working folders',
  whyStreamInfo: [
    'Claude Stream decides which folders sessions may work in: its Working folders.',
    'Add this folder in Claude Stream, under Hosts › This Mac › Settings, then open Discover projects again.',
  ],
  // Agent Comms' own confirm (§7.2), naming every folder.
  allowTitle: (folder: string) => `Allow ${folder}?`,
  allowBody: 'Sessions may then work in it.',
  allowManyTitle: (n: number) => `Allow ${n} folders?`,
  allowManyBody: 'Sessions may then work in them.',
  allowAction: 'Allow',
  ticketUnreadable: 'Claude Stream couldn’t be asked: its link wasn’t given.',
  sessions: (n: number) => plural(n, 'session', 'sessions'),
  messagesRead: (n: number) => plural(n, 'message read', 'messages read'),
  mail: 'Mail',
  slack: 'Slack',
  whatsapp: 'WhatsApp',
  conversations: 'Slack',
  ranIn: 'Ran in',
  folders: 'Folders',
  read: (n: number) => `Read ${n}`,
  wrote: (n: number) => `Wrote ${n}`,
  directMessages: (n: number) => plural(n, 'direct message', 'direct messages'),
  kinds: { checkout: 'Checkout', worktree: 'Worktree', inside: 'Folder', folder: 'Folder' },
  addingRow: 'Adding',
  added: 'Added',
  notAdded: 'Not added',
  // Done (`#done`).
  addedN: (n: number) => (n === 0 ? 'No project added' : n === 1 ? 'Added 1 project' : `Added ${n} projects`),
  openIt: 'Open',
  openIn: (workspace: string) => `Open in ${workspace}`,
  openLabel: (name: string) => `Open ${name}`,
  done: 'Done',
  showOthers: (n: number) => `Show the other ${n}`,
  // Nothing new (`#nothing`), the record unreadable (`#error`), and recording off (not drawn: a title and Settings).
  nothing: 'Nothing new found',
  lastDays: (n: number) => `Last ${n} days`,
  addAProject: 'Add a project…',
  unreadable: 'Couldn’t read the activity record',
  notRead: 'The activity record could not be read.',
  openHealth: 'Open Health',
  off: 'Activity isn’t being recorded',
  settings: 'Settings',
} as const;

// ── Reading the record, a window at a time ───────────────────────────────────────────────────────────────────

/** Where the reading stands. */
interface ScanData {
  readonly phase: 'scanning' | 'stopped' | 'complete' | 'off' | 'error';
  /** How many calls have been read. */
  readonly reads: number;
  readonly kept: number;
  readonly evidence: ReadonlyMap<string, ActivityFolderV1>;
  readonly resolved: ReadonlyMap<string, Resolution>;
  /** Why the last call failed, as it said. */
  readonly problem: string | null;
}

const START: ScanData = {
  phase: 'scanning',
  reads: 0,
  kept: DEFAULT_KEPT_DAYS,
  evidence: new Map(),
  resolved: new Map(),
  problem: null,
};

/** One run of reads: replaced by the next, so an older one's answers are never said of it. */
interface Control {
  readonly token: symbol;
  stop: boolean;
  readonly now: number;
  reads: number;
  kept: number | null;
  readonly seen: Set<string>;
}

/** What a call answered: its data, or why not. */
function dataOf(result: CliResult, fallback: string): { data: unknown } | { problem: string } {
  if (result.status === 'ok') return { data: result.data };
  return { problem: result.status === 'failed' ? result.message : fallback };
}

/** Add a project's two reads of a folder, each asked once a run: what it is to a workspace, and what git says. */
function useFolderReads(): FolderReads & { forget(path: string): void } {
  const bridge = useBridge();
  const states = useRef(new Map<string, Promise<ProjectFolderStateV1 | null>>());
  const scans = useRef(new Map<string, Promise<ProjectScanResultV1 | null>>());
  return useMemo(
    () => ({
      folderState(path: string, tenant: string) {
        const key = `${tenant}\u0000${path}`;
        let read = states.current.get(key);
        if (read === undefined) {
          read = bridge
            .cli({ kind: 'eventsProjectFolder', path, tenant })
            .then((result) => (result.status === 'ok' ? readProjectFolder(result.data) : null))
            .catch(() => null);
          states.current.set(key, read);
        }
        return read;
      },
      scan(path: string) {
        let read = scans.current.get(path);
        if (read === undefined) {
          read = bridge
            .cli({ kind: 'eventsProjectScan', roots: [path] })
            .then((result) => (result.status === 'ok' ? readScan(result.data) : null))
            .catch(() => null);
          scans.current.set(path, read);
        }
        return read;
      },
      forget(path: string) {
        for (const key of [...states.current.keys()]) if (key.endsWith(`\u0000${path}`)) states.current.delete(key);
      },
    }),
    [bridge],
  );
}

/**
 * The reading (§3, §6): `activity folders` for `WINDOW_DAYS` days a call, newest first, until the days the record keeps
 * (its first answer says how many) are read. Each window is merged by folder, and each folder new to it is joined with
 * projects before the next call. Stop takes effect between calls; Go on carries on from there.
 */
function useScan(tenants: readonly TenantViewV1[], here: string | null) {
  const bridge = useBridge();
  const reads = useFolderReads();
  const [data, setData] = useState<ScanData>(START);
  const [stopping, setStopping] = useState(false);
  const control = useRef<Control | null>(null);
  // The workspaces as they are now, for a folder read later in a run.
  const latest = useRef({ tenants, here });
  latest.current = { tenants, here };

  const run = useCallback(
    async (from: 'start' | 'resume') => {
      const before = control.current;
      const own: Control =
        from === 'resume' && before !== null
          ? { ...before, token: Symbol('scan'), stop: false }
          : { token: Symbol('scan'), stop: false, now: Date.now(), reads: 0, kept: null, seen: new Set() };
      control.current = own;
      const live = () => control.current?.token === own.token;
      setStopping(false);
      setData(from === 'start' ? START : (now) => ({ ...now, phase: 'scanning', problem: null }));
      for (;;) {
        if (own.kept !== null && own.reads * WINDOW_DAYS >= own.kept) {
          setData((now) => ({ ...now, phase: 'complete' }));
          return;
        }
        if (own.stop) {
          setData((now) => ({ ...now, phase: 'stopped' }));
          return;
        }
        let answer: ActivityFoldersV1 | null = null;
        let problem: string = DISCOVER_COPY.notRead;
        try {
          const said = dataOf(
            await bridge.cli({ kind: 'activityFolders', ...windowAt(own.now, own.reads, own.kept) }),
            DISCOVER_COPY.notRead,
          );
          if ('data' in said) answer = readActivityFolders(said.data);
          else problem = said.problem;
        } catch (error) {
          problem = errorMessage(error);
        }
        if (!live()) return;
        if (answer === null) {
          const first = own.reads === 0;
          setData((now) => ({ ...now, phase: first ? 'error' : 'stopped', problem }));
          return;
        }
        if (own.kept === null) {
          if (!answer.recording) {
            setData((now) => ({ ...now, phase: 'off' }));
            return;
          }
          own.kept = answer.keptDays > 0 ? answer.keptDays : DEFAULT_KEPT_DAYS;
        }
        own.reads += 1;
        const folders = answer.folders;
        const fresh = folders.filter((folder) => !own.seen.has(folder.folder));
        for (const folder of fresh) own.seen.add(folder.folder);
        const kept = own.kept;
        const done = own.reads;
        setData((now) => ({ ...now, kept, reads: done, evidence: mergeWindow(now.evidence, folders) }));
        const joined = await Promise.all(
          fresh.map(async (folder) => {
            const { tenants: listed, here: at } = latest.current;
            const tenant = proposedWorkspace(folder.accounts, listed, at) ?? at ?? TENANT_PERSONAL;
            return [folder.folder, await resolveFolder(folder.folder, tenant, reads)] as const;
          }),
        );
        if (!live()) return;
        setData((now) => {
          const resolved = new Map(now.resolved);
          for (const [folder, resolution] of joined) resolved.set(folder, resolution);
          return { ...now, resolved };
        });
      }
    },
    [bridge, reads],
  );

  useEffect(() => {
    void run('start');
    return () => {
      // Closed: any answer still out is said of nothing.
      control.current = null;
    };
  }, [run]);

  const stop = useCallback(() => {
    if (control.current !== null) control.current.stop = true;
    setStopping(true);
  }, []);

  /** Allowed now, maybe: the folder read again, and each folder that led to it says what it is now. What it read, back. */
  const reread = useCallback(
    async (folder: string, tenant: string): Promise<ProjectFolderStateV1 | null> => {
      reads.forget(folder);
      const state = await reads.folderState(folder, tenant);
      setData((now) => {
        const resolved = new Map(now.resolved);
        for (const [each, resolution] of now.resolved) {
          if (resolution.kind !== 'target' || resolution.folder !== folder) continue;
          if (state === null || state.state === 'outside-roots') continue;
          resolved.set(
            each,
            ['in-project', 'not-placed', 'moved', 'other-workspace', 'not-allowed'].includes(state.state)
              ? { kind: 'drop' }
              : { ...resolution, outside: null },
          );
        }
        return { ...now, resolved };
      });
      return state;
    },
    [reads],
  );

  return { data, stopping, run, stop, reread };
}

// ── One row ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A row's outcome while and after Add N projects runs. */
type Outcome =
  | { readonly state: 'waiting' }
  | { readonly state: 'adding' }
  | { readonly state: 'added'; readonly projectId: string }
  | { readonly state: 'refused'; readonly message: string };

/** A channel as a row's details head it. */
function channelWord(channel: string): string {
  if (channel === 'gmail' || channel === 'resend') return DISCOVER_COPY.mail;
  if (channel === 'slack') return DISCOVER_COPY.slack;
  if (channel === 'whatsapp') return DISCOVER_COPY.whatsapp;
  return channel;
}

/** Words joined with `, `, each drawn as it is. */
function joined(parts: readonly ReactNode[]): ReactNode {
  return parts.map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed for the row, in their order.
    <span key={index}>
      {index === 0 ? null : ', '}
      {part}
    </span>
  ));
}

/** What a row's sessions touched (board `#details`): each account's reads and writes, its conversations, where it ran. */
function Details({
  id,
  row,
  tenants,
  home,
}: {
  id: string;
  row: Suggestion;
  tenants: readonly TenantViewV1[];
  home: string | null;
}) {
  const { evidence } = row;
  const slack = evidence.accounts.filter((account) => account.channel === 'slack');
  const places: ReactNode[] = [
    ...evidence.conversations.map((name) => <UntrustedText key={name} text={name} />),
    ...(evidence.directMessages > 0 ? [DISCOVER_COPY.directMessages(evidence.directMessages)] : []),
  ];
  const nameOf = (accountId: string, alias: string | null, channel: string) =>
    alias ??
    tenants.flatMap((tenant) => tenant.accounts).find((account) => account.id === accountId)?.name ??
    channelWord(channel);
  const lines: { key: string; k: string; v: ReactNode; n: string }[] = evidence.accounts.map((account) => {
    const counts = [
      account.messagesRead > 0 ? DISCOVER_COPY.read(account.messagesRead) : null,
      account.wrote > 0 ? DISCOVER_COPY.wrote(account.wrote) : null,
    ].filter(Boolean);
    // The conversations go on the Slack account's line when there is one Slack account to say them of.
    const withPlaces = slack.length === 1 && account.channel === 'slack' && places.length > 0;
    return {
      key: account.id,
      k: channelWord(account.channel),
      v: (
        <>
          <UntrustedText text={nameOf(account.id, account.alias, account.channel)} />
          {withPlaces ? <> · {joined(places)}</> : null}
        </>
      ),
      n: counts.join(' · '),
    };
  });
  if (slack.length !== 1 && places.length > 0)
    lines.push({ key: 'conversations', k: DISCOVER_COPY.conversations, v: joined(places), n: '' });
  if (evidence.clients.length > 0)
    lines.push({
      key: 'clients',
      k: DISCOVER_COPY.ranIn,
      v: joined(evidence.clients.map((client) => <UntrustedText key={client} text={appWords(client)} />)),
      n: '',
    });
  return (
    <dl
      id={id}
      data-slot="discover-details"
      className="col-span-2 col-start-2 m-0 mt-(--cue-space-1) flex flex-col rounded-surface bg-surface-2 px-(--cue-space-3) py-(--cue-space-1)"
    >
      {[
        ...lines,
        {
          key: 'folders',
          k: DISCOVER_COPY.folders,
          v: (
            <span className="flex flex-col">
              {row.folded.map((each) => (
                <span key={each.folder} data-folded={each.as}>
                  <UntrustedText text={folderWords(shownFolder(each.folder, home))} />
                  <span className="text-fg-subtle"> · {DISCOVER_COPY.kinds[each.as]}</span>
                </span>
              ))}
            </span>
          ),
          n: '',
        },
      ].map((line) => (
        <div
          key={line.key}
          data-detail={line.key}
          className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-baseline gap-(--cue-space-3) border-border border-t py-(--cue-space-2) text-(length:--cue-text-ui) first:border-t-0"
        >
          <dt className="text-fg-subtle">{line.k}</dt>
          <dd className="m-0 min-w-0 break-words text-fg">{line.v}</dd>
          <dd className="m-0 whitespace-nowrap text-fg-subtle tabular-nums">{line.n}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The workspace a row goes in: a menu among two or more, else the one there is. */
function WorkspacePick({
  name,
  word,
  tenants,
  disabled,
  onPick,
}: {
  name: string;
  word: string | null;
  tenants: readonly TenantViewV1[];
  disabled: boolean;
  onPick: (word: string) => void;
}) {
  const tenant = tenants.find((each) => each.word === word) ?? null;
  const face = (
    <span className="flex min-w-0 items-center gap-(--cue-space-2)">
      <TenantMark tenant={tenant ?? (word === null ? null : { word, label: word })} />
      <span className="min-w-0 truncate">
        <UntrustedText text={tenant?.label ?? word ?? ''} />
      </span>
    </span>
  );
  if (tenants.length < 2)
    return word === null ? null : (
      <span data-slot="discover-workspace" className="text-(length:--cue-text-ui) text-fg-muted">
        {face}
      </span>
    );
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        render={
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            aria-label={DISCOVER_COPY.workspaceFor(name)}
            data-slot="discover-workspace"
            className="max-w-48 gap-(--cue-space-2)"
          >
            {face}
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-fg-subtle" />
          </Button>
        }
      />
      <DropdownMenu.Content align="end" aria-label={DISCOVER_COPY.workspaces}>
        {tenants.map((each) => (
          <DropdownMenu.CheckboxItem
            key={each.word}
            closeOnClick
            checked={each.word === word}
            onCheckedChange={() => onPick(each.word)}
          >
            <span className="flex min-w-0 items-center gap-(--cue-space-2)">
              <TenantMark tenant={each} />
              <UntrustedText text={each.label} />
            </span>
          </DropdownMenu.CheckboxItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/**
 * What a row outside the allowed folders offers (§7.1, §7.2): its triangle, which allows it — here, or through Claude
 * Stream's link; its triangle, which can only say where to add it (Claude Stream with no link); or, sent to Claude Stream,
 * a quiet mark while the app reads it again.
 */
type RowAllow =
  | { readonly kind: 'press'; readonly onPress: (() => void) | null }
  | { readonly kind: 'info' }
  | { readonly kind: 'waiting' };

/** One suggestion (board `.sg`): tick · its name, editable · its workspace; its folder; the evidence, which opens. */
function SuggestionRow({
  row,
  name,
  onName,
  ticked,
  onTick,
  workspace,
  onWorkspace,
  tenants,
  home,
  open,
  onToggle,
  idProblem,
  outcome,
  busy,
  allow,
}: {
  row: Suggestion;
  name: string;
  onName: (name: string) => void;
  ticked: boolean;
  onTick: (ticked: boolean) => void;
  workspace: string | null;
  onWorkspace: (word: string) => void;
  tenants: readonly TenantViewV1[];
  home: string | null;
  open: boolean;
  onToggle: () => void;
  idProblem: 'wrong' | 'taken' | undefined;
  outcome: Outcome | undefined;
  busy: boolean;
  /** Outside the allowed folders: what its triangle does; null for a row inside them. */
  allow: RowAllow | null;
}) {
  const detailsId = useId();
  const shown = folderWords(shownFolder(row.folder, home));
  const worktrees = worktreesOf(row);
  // Its session's title, taken as its name (§7.6): a sender's words, marked so on hover.
  const fromTitle = row.suggested !== null && name === row.suggested;
  const triangle = (
    <IconButton
      size="sm"
      variant="ghost"
      icon={TriangleAlert}
      aria-label={DISCOVER_COPY.allowFolder(shown)}
      title={row.outside?.relayRoots === true ? DISCOVER_COPY.notAllowedStream : DISCOVER_COPY.notAllowedTip}
      data-slot="discover-allow"
      className="text-warn"
      disabled={busy || (allow?.kind === 'press' && allow.onPress === null)}
      onClick={allow?.kind === 'press' ? (allow.onPress ?? undefined) : undefined}
    />
  );
  const right =
    outcome?.state === 'added' ? (
      <StatusMark tone="ok">{DISCOVER_COPY.added}</StatusMark>
    ) : outcome?.state === 'adding' ? (
      <span className="flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
        <Spinner size="sm" aria-hidden="true" />
        {DISCOVER_COPY.addingRow}
      </span>
    ) : outcome?.state === 'refused' ? (
      <StatusMark tone="danger">{DISCOVER_COPY.notAdded}</StatusMark>
    ) : (
      <WorkspacePick name={name} word={workspace} tenants={tenants} disabled={busy} onPick={onWorkspace} />
    );
  return (
    <li
      data-slot="discover-row"
      data-row={row.key}
      data-outside={row.outside === null ? undefined : ''}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-(--cue-space-3) gap-y-(--cue-space-1) border-border border-t py-(--cue-space-3) first:border-t-0"
    >
      <Checkbox
        size="sm"
        aria-label={DISCOVER_COPY.addRow(name)}
        checked={ticked}
        disabled={busy}
        onCheckedChange={(checked: boolean) => onTick(checked)}
      />
      <Input
        size="sm"
        value={name}
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        aria-label={DISCOVER_COPY.nameFor(shown)}
        aria-invalid={idProblem === undefined ? undefined : true}
        title={fromTitle ? COPY.fromOutside : undefined}
        data-from-outside={fromTitle ? '' : undefined}
        onValueChange={(value: string) => onName(value)}
        className={`max-w-80 font-semibold ${row.outside === null ? '' : 'text-fg-muted'}`}
      />
      <span className="flex items-center justify-end gap-(--cue-space-2)">{right}</span>
      <span
        data-slot="discover-folder"
        className="col-span-2 col-start-2 flex min-w-0 items-center gap-(--cue-space-2) whitespace-nowrap text-(length:--cue-text-ui) text-fg-subtle"
      >
        <span className="min-w-0 truncate" title={shown}>
          <UntrustedText text={shown} />
        </span>
        <span>
          · {row.repo === null ? DISCOVER_COPY.aFolder : <UntrustedText text={DISCOVER_COPY.github(row.repo)} />}
        </span>
        {worktrees > 0 ? <span>· {DISCOVER_COPY.worktrees(worktrees)}</span> : null}
        {row.suggested === null || fromTitle || outcome !== undefined ? null : (
          <>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              data-slot="discover-suggested"
              aria-label={DISCOVER_COPY.nameIt(row.suggested)}
              disabled={busy}
              onClick={() => onName(row.suggested ?? name)}
              className="min-w-0 cursor-pointer truncate rounded-control border-0 bg-transparent px-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default"
            >
              <SenderWords text={row.suggested} />
            </button>
          </>
        )}
        {allow === null ? null : (
          <>
            <span aria-hidden="true">·</span>
            {allow.kind === 'waiting' ? (
              <span data-slot="discover-waiting" className="flex items-center gap-(--cue-space-1) text-fg-muted">
                <Spinner size="sm" aria-hidden="true" />
                {DISCOVER_COPY.waiting}
              </span>
            ) : allow.kind === 'info' ? (
              <InfoPopover
                term={DISCOVER_COPY.whyStreamTerm}
                label={DISCOVER_COPY.allowFolder(shown)}
                sentences={DISCOVER_COPY.whyStreamInfo}
                trigger={triangle}
              />
            ) : (
              triangle
            )}
          </>
        )}
      </span>
      {idProblem === undefined || outcome !== undefined ? null : (
        <span
          role="alert"
          data-slot="discover-id"
          className="col-span-2 col-start-2 text-(length:--cue-text-ui) text-danger"
        >
          {idProblem === 'taken' ? ADD_PROJECT_COPY.idTaken : ADD_PROJECT_COPY.idWrong}
        </span>
      )}
      {outcome?.state === 'refused' ? (
        <span
          role="alert"
          data-slot="discover-refused"
          className="col-span-2 col-start-2 text-(length:--cue-text-ui) text-danger"
        >
          <UntrustedText text={outcome.message} />
        </span>
      ) : null}
      <button
        type="button"
        data-slot="discover-evidence"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={onToggle}
        className="col-span-2 col-start-2 inline-flex cursor-pointer items-center gap-(--cue-space-2) justify-self-start rounded-control border-0 bg-transparent px-(--cue-space-1) py-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted tabular-nums hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span>
          {DISCOVER_COPY.sessions(row.evidence.sessions)} ·{' '}
          {DISCOVER_COPY.messagesRead(row.evidence.accounts.reduce((sum, account) => sum + account.messagesRead, 0))} ·{' '}
          <ShortAgo at={row.evidence.lastSeen} />
        </span>
        <ChevronDown aria-hidden="true" className={`size-3.5 text-fg-subtle ${open ? 'rotate-180' : ''}`} />
      </button>
      {open ? <Details id={detailsId} row={row} tenants={tenants} home={home} /> : null}
    </li>
  );
}

/** Where the rows will go while the record is read (board `#scanning`): rows in their shape. */
function RowSkeletons() {
  return (
    <div role="presentation" aria-hidden="true" data-slot="discover-skeleton" className="flex flex-col">
      {['w-1/3', 'w-1/4'].map((width) => (
        <div
          key={width}
          className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-(--cue-space-3) gap-y-(--cue-space-2) border-border border-t py-(--cue-space-3)"
        >
          <Skeleton className="size-4" />
          <Skeleton className={`h-3.5 ${width}`} />
          <Skeleton className="h-6 w-24" />
          <Skeleton className="col-span-2 col-start-2 h-2.5 w-1/2" />
          <Skeleton className="col-span-2 col-start-2 h-2.5 w-2/5" />
        </div>
      ))}
    </div>
  );
}

/** The banner while it reads or adds (board `.bn`): a spinner, what it does, how far as a chip and a bar, and Stop. */
function Banner({
  title,
  chip,
  value,
  stopping,
  onStop,
}: {
  title: string;
  chip: string;
  value: number;
  stopping: boolean;
  onStop: () => void;
}) {
  return (
    <div data-slot="discover-banner-pin" className="sticky top-0 z-10 min-w-0 bg-bg pb-(--cue-space-2)">
      <section
        aria-label={title}
        aria-busy="true"
        data-slot="discover-banner"
        className="flex min-w-0 items-center gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
      >
        <Spinner size="sm" label={title} />
        <span className="shrink-0 font-semibold text-(length:--cue-text-ui) text-fg">{title}</span>
        <Chip
          tone="accent"
          variant="tinted"
          data-slot="discover-progress"
          role="status"
          className="shrink-0 tabular-nums"
        >
          {chip}
        </Chip>
        <Progress value={Math.min(100, Math.max(0, value))} aria-label={title} height={4} className="min-w-16 flex-1" />
        <Button size="sm" variant="secondary" loading={stopping} disabled={stopping} onClick={onStop}>
          {DISCOVER_COPY.stop}
        </Button>
      </section>
    </div>
  );
}

// ── The pane ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A project Add N projects added, for the list to open and mark New. */
export interface DiscoverAdded {
  readonly projectId: string;
  readonly tenant: string | null;
}

/** What one row is added as, fixed when Add N projects is pressed. */
interface AddPlan {
  readonly key: string;
  readonly row: Suggestion;
  readonly name: string;
  readonly projectId: string;
  readonly workspace: string | null;
}

export function DiscoverProjects({
  known,
  home,
  onClose,
  onAddProject,
  onAdded,
  onOpen,
  onAllowed,
  addFoldersLink,
}: {
  known: readonly ProjectV1[];
  home: string | null;
  onClose: () => void;
  /** Nothing new: Add a project… opens Add a project's journey. */
  onAddProject: () => void;
  /** Projects were added: the list reads them again and marks them New. */
  onAdded: (added: readonly DiscoverAdded[]) => void;
  /** Done's Open: the project, in its workspace. */
  onOpen: (added: DiscoverAdded) => void;
  /** A folder was allowed: the caller reads the allowed folders again. */
  onAllowed: () => void;
  /**
   * Claude Stream's own link to add working folders, as `integration show agent-sessions` says it (§7.3); null where
   * there is none. Where Claude Stream sets the folders, a row's triangle opens it, or else only says where to add it.
   */
  addFoldersLink: string | null;
}) {
  const bridge = useBridge();
  const navigate = useShellNavigate();
  const { view, tenants, supported } = useTenantView();
  const here = workspaceHere(view, tenants);
  const { data, stopping, run, stop, reread } = useScan(tenants, here);
  const titleId = useId();

  // The person's choices, by row: nothing ticked at first (§3), and nothing kept once the pane closes (decision 2).
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(new Map());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [leaveOut, setLeaveOut] = useState<ReadonlySet<string>>(new Set());
  // Allowing (§7.2): Agent Comms' own confirm, naming every folder; the rows sent to Claude Stream, while it is read again.
  const [asking, setAsking] = useState<readonly Suggestion[] | null>(null);
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
  const [allowBusy, setAllowBusy] = useState(false);
  /** How many of the confirmed folders are allowed so far: the confirm's list marks them while it works. */
  const [allowDone, setAllowDone] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  // Add N projects, while and after it runs.
  const [plans, setPlans] = useState<readonly AddPlan[] | null>(null);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map());
  const [addPhase, setAddPhase] = useState<'adding' | 'done' | null>(null);
  const [addStopping, setAddStopping] = useState(false);
  const addStop = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const rows = useMemo(
    () =>
      buildSuggestions({
        evidence: data.evidence,
        resolved: data.resolved,
        known,
        tenants,
        here,
        leaveOut,
        homeFolder: home,
      }),
    [data.evidence, data.resolved, known, tenants, here, leaveOut, home],
  );
  const nameOf = (row: Suggestion) => names.get(row.key) ?? row.name;
  const workspaceOf = (row: Suggestion) => chosen.get(row.key) ?? row.workspace;
  const tenantOf = (row: Suggestion) => workspaceOf(row) ?? here ?? TENANT_PERSONAL;
  // Every row can be ticked (§7.1); Add adds the ticked rows that are allowed, and Allow N folders the others it can.
  const tickedAll = rows.filter((row) => ticks.has(row.key));
  const tickedRows = tickedAll.filter((row) => row.outside === null);
  /**
   * How a row outside the allowed folders is allowed (§7.2): here, with Agent Comms' own confirm; through Claude
   * Stream's link; or not from here, where Claude Stream has no link.
   */
  const wayOf = (row: Suggestion): 'here' | 'link' | 'info' => {
    if (row.outside === null || !row.outside.relayRoots) return 'here';
    return addFoldersLink === null ? 'info' : 'link';
  };
  /** The home folder, or a folder holding it: never allowed from here, and never sent to Claude Stream (owner, 2026-11-19). */
  const holdsHome = (row: Suggestion) => row.home || (home !== null && folderIsInside(home, row.folder));
  const toAllow = tickedAll.filter(
    (row) => row.outside !== null && !holdsHome(row) && !waiting.has(row.key) && wayOf(row) !== 'info',
  );
  const problems = idProblems(
    rows.map((row) => ({ key: row.key, name: nameOf(row), ticked: ticks.has(row.key) && row.outside === null })),
    known,
    isProjectId,
  );
  const blocked = tickedRows.some((row) => problems.has(row.key));

  const tick = (key: string, on: boolean) =>
    setTicks((now) => {
      const next = new Set(now);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const addAll = async () => {
    const plan: AddPlan[] = tickedRows.map((row) => {
      const name = nameOf(row).trim();
      return { key: row.key, row, name, projectId: projectIdOf(name), workspace: workspaceOf(row) };
    });
    if (plan.length === 0) return;
    addStop.current = false;
    setAddStopping(false);
    setOpen(new Set());
    setPlans(plan);
    setOutcomes(new Map(plan.map((each) => [each.key, { state: 'waiting' } as const])));
    setAddPhase('adding');
    const added: DiscoverAdded[] = [];
    const say = (key: string, outcome: Outcome) => setOutcomes((now) => new Map(now).set(key, outcome));
    for (const each of plan) {
      // Stop ends after the add in hand (§4).
      if (addStop.current) break;
      say(each.key, { state: 'adding' });
      let outcome: Outcome;
      try {
        const result = await bridge.cli({
          kind: 'eventsProjectAdd',
          ...(supported && each.workspace !== null ? { tenant: each.workspace } : {}),
          // Add a project's own document: one folder, an empty profile, and Routing left empty (decision 1).
          document: projectDocument({
            projectId: each.projectId,
            name: each.name,
            repo: each.row.repo,
            profile: '',
            hints: { senderDomains: [], slackConversations: [], people: [] },
            folders: [
              {
                folder: each.row.folder,
                kind: each.row.folderKind,
                defaultBranch: each.row.folderKind === 'checkout' ? each.row.branch : null,
                worktreeRoot: null,
              },
            ],
          }),
        });
        outcome =
          result.status === 'ok'
            ? { state: 'added', projectId: each.projectId }
            : { state: 'refused', message: result.status === 'failed' ? result.message : ADD_PROJECT_COPY.unreadable };
      } catch (error) {
        outcome = { state: 'refused', message: errorMessage(error) };
      }
      if (!alive.current) return;
      say(each.key, outcome);
      if (outcome.state === 'added') added.push({ projectId: each.projectId, tenant: each.workspace });
    }
    if (!alive.current) return;
    setAddPhase('done');
    if (added.length > 0) onAdded(added);
  };

  /**
   * Each of `chosen` read again: those now a suggestion inside the allowed folders — a checkout, a folder inside one, or a
   * plain folder — are ticked, and come back. Any other answer (a project's already, one that can't be) is never ticked.
   */
  const recheck = async (chosen: readonly Suggestion[]): Promise<Set<string>> => {
    const states = await Promise.all(
      chosen.map(async (row) => [row.key, await reread(row.folder, tenantOf(row))] as const),
    );
    const inside = new Set(states.filter(([, state]) => state !== null && nowSuggested(state)).map(([key]) => key));
    if (alive.current && inside.size > 0) setTicks((now) => new Set([...now, ...inside]));
    return inside;
  };

  const unwait = (keys: Iterable<string>) => {
    const gone = new Set(keys);
    setWaiting((now) => new Set([...now].filter((key) => !gone.has(key))));
  };

  /**
   * Allows `chosen` (§7.1, §7.2): those Agent Comms sets the folders for after its one confirm, naming every folder;
   * those Claude Stream sets them for through its link. Never the home folder or one holding it.
   */
  const startAllow = (chosen: readonly Suggestion[]) => {
    const rows = chosen.filter(
      (row) => row.outside !== null && !holdsHome(row) && row.folder !== '/' && !waiting.has(row.key),
    );
    setProblem(null);
    const viaLink = rows.filter((row) => wayOf(row) === 'link');
    const viaHere = rows.filter((row) => wayOf(row) === 'here');
    if (viaLink.length > 0) void askClaudeStream(viaLink);
    if (viaHere.length > 0) setAsking(viaHere);
  };

  /** Agent Comms' own: each folder added to the person's list (`integration allow-folder`), then each read again. */
  const allowHere = async (chosen: readonly Suggestion[]) => {
    // The confirm stays open, its button busy, until every folder is allowed and read again (owner, 2026-11-20).
    setAllowBusy(true);
    setAllowDone(0);
    const allowed: Suggestion[] = [];
    for (const row of chosen) {
      try {
        const result = await bridge.cli({ kind: 'integrationAllowFolder', folder: row.folder });
        if (result.status !== 'ok') {
          setProblem(result.status === 'failed' ? result.message : ADD_PROJECT_COPY.folderUnreadable);
          break;
        }
        allowed.push(row);
        if (alive.current) setAllowDone(allowed.length);
      } catch (error) {
        setProblem(errorMessage(error));
        break;
      }
    }
    if (allowed.length > 0) {
      onAllowed();
      await recheck(allowed);
    }
    if (!alive.current) return;
    setAllowBusy(false);
    setAsking(null);
  };

  /** The folders a session may work in, as one word, or null where they couldn't be read. */
  const rootsNow = async (): Promise<string | null> => {
    try {
      const result = await bridge.cli({ kind: 'integrationShow', integration: 'agent-sessions' });
      const read = result.status === 'ok' ? readAgentSessions(result.data) : null;
      return read === null ? null : rootsKey(read);
    } catch {
      return null;
    }
  };

  /**
   * Claude Stream's (§7.2, security reviews of §7): a fresh ticket for each link of at most 20 folders, kept in Rust,
   * which puts it in the link and opens it in Claude Stream, which asks the person in its own dialog. The rows then wait while the app reads the
   * folders a session may work in every 2 seconds for up to 2 minutes; each time they change, it reads the waiting
   * folders again, and once more at the end. Those now inside are ticked; the rest go back to their triangle, no error.
   */
  const askClaudeStream = async (chosen: readonly Suggestion[]) => {
    setAllowBusy(true);
    const before = await rootsNow();
    const sent: Suggestion[] = [];
    try {
      for (const folders of inLinks(
        chosen.map((row) => row.folder),
        WORKING_FOLDERS_MOST,
      )) {
        // A fresh ticket for each link: Rust keeps it from this answer, and the window never sees it.
        const result = await bridge.cli({ kind: 'integrationFoldersTicket' });
        if (result.status !== 'ok' || readFoldersTicket(result.data) === null) {
          setProblem(result.status === 'failed' ? result.message : DISCOVER_COPY.ticketUnreadable);
          break;
        }
        await bridge.openWorkingFoldersLink(folders);
        sent.push(...chosen.filter((row) => folders.includes(row.folder)));
      }
    } catch (error) {
      setProblem(errorMessage(error));
    }
    if (!alive.current) return;
    setAllowBusy(false);
    if (sent.length === 0) return;
    setWaiting((now) => new Set([...now, ...sent.map((row) => row.key)]));
    const settle = async (left: readonly Suggestion[]) => {
      const inside = await recheck(left);
      if (inside.size > 0 && alive.current) {
        unwait(inside);
        onAllowed();
      }
      return left.filter((row) => !inside.has(row.key));
    };
    const until = Date.now() + STREAM_WAIT_MOST_MS;
    let left: readonly Suggestion[] = sent;
    let seen = before;
    while (left.length > 0 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, STREAM_READ_EVERY_MS));
      if (!alive.current) return;
      const now = await rootsNow();
      if (now === null || now === seen) continue;
      seen = now;
      left = await settle(left);
    }
    if (left.length > 0 && alive.current) left = await settle(left);
    if (alive.current) unwait(left.map((row) => row.key));
  };

  const days = data.kept;
  const header = (
    <DetailHeader
      titleId={titleId}
      title={DISCOVER_COPY.title}
      beside={
        <InfoPopover term={DISCOVER_COPY.title} label={DISCOVER_COPY.about} sentences={DISCOVER_COPY.info(days)} />
      }
      actions={
        <IconButton
          size="sm"
          variant="ghost"
          icon={X}
          aria-label={DISCOVER_COPY.close}
          title={DISCOVER_COPY.close}
          onClick={onClose}
        />
      }
    />
  );

  /** What a row's triangle does (§7.1, §7.2): nothing for a row inside the allowed folders, or one being added. */
  const allowOf = (row: Suggestion, outcome: Outcome | undefined): RowAllow | null => {
    if (row.outside === null || outcome !== undefined) return null;
    if (waiting.has(row.key)) return { kind: 'waiting' };
    if (wayOf(row) === 'info') return { kind: 'info' };
    // Pressed: that one folder is allowed, and the row ticked once it is. A folder holding the home is never.
    return { kind: 'press', onPress: allowBusy || holdsHome(row) ? null : () => startAllow([row]) };
  };

  const rowFor = (row: Suggestion, outcome?: Outcome) => (
    <SuggestionRow
      key={row.key}
      row={row}
      name={nameOf(row)}
      onName={(value) => setNames((now) => new Map(now).set(row.key, value))}
      ticked={ticks.has(row.key)}
      onTick={(on) => tick(row.key, on)}
      workspace={workspaceOf(row)}
      onWorkspace={(word) => setChosen((now) => new Map(now).set(row.key, word))}
      tenants={supported ? tenants : []}
      home={home}
      open={open.has(row.key)}
      onToggle={() =>
        setOpen((now) => {
          const next = new Set(now);
          if (next.has(row.key)) next.delete(row.key);
          else next.add(row.key);
          return next;
        })
      }
      idProblem={problems.get(row.key)}
      outcome={outcome}
      busy={addPhase === 'adding'}
      allow={allowOf(row, outcome)}
    />
  );

  let body: ReactNode;
  if (addPhase !== null && plans !== null) {
    if (addPhase === 'adding') {
      const at = plans.findIndex((each) => {
        const state = outcomes.get(each.key)?.state;
        return state === 'adding' || state === 'waiting';
      });
      const doneCount = at === -1 ? plans.length : at;
      body = (
        <>
          <Banner
            title={DISCOVER_COPY.adding}
            chip={DISCOVER_COPY.addingOf(Math.min(doneCount + 1, plans.length), plans.length)}
            value={((doneCount + 0.5) / plans.length) * 100}
            stopping={addStopping}
            onStop={() => {
              addStop.current = true;
              setAddStopping(true);
            }}
          />
          <ul data-slot="discover-rows" aria-label={DISCOVER_COPY.title} className="m-0 flex list-none flex-col p-0">
            {plans.map((each) => rowFor(each.row, outcomes.get(each.key)))}
          </ul>
        </>
      );
    } else {
      const tried = plans.filter((each) => {
        const state = outcomes.get(each.key)?.state;
        return state === 'added' || state === 'refused';
      });
      const addedKeys = new Set(
        tried.filter((each) => outcomes.get(each.key)?.state === 'added').map((each) => each.key),
      );
      const others = rows.filter((row) => !addedKeys.has(row.key)).length;
      body = (
        <DoneView
          tried={tried}
          outcomes={outcomes}
          tenants={supported ? tenants : []}
          viewWord={view.kind === 'one' ? view.word : null}
          home={home}
          others={others}
          onDone={onClose}
          onOpen={onOpen}
          onOthers={() => {
            setLeaveOut((now) => new Set([...now, ...addedKeys]));
            setTicks(new Set());
            setPlans(null);
            setOutcomes(new Map());
            setAddPhase(null);
          }}
        />
      );
    }
  } else if (data.phase === 'off') {
    body = (
      <PageEmpty
        icon={DISCOVER_ICON}
        title={DISCOVER_COPY.off}
        actions={
          navigate === null ? null : (
            <Button variant="primary" onClick={() => navigate({ screen: 'settings' })}>
              {DISCOVER_COPY.settings}
            </Button>
          )
        }
      />
    );
  } else if (data.phase === 'error') {
    body = (
      <PageError
        title={DISCOVER_COPY.unreadable}
        reason={data.problem === null ? undefined : <UntrustedText text={data.problem} />}
        onRetry={() => void run('start')}
        more={
          navigate === null ? null : (
            <Button size="sm" variant="secondary" onClick={() => navigate({ screen: 'settings', section: 'health' })}>
              {DISCOVER_COPY.openHealth}
            </Button>
          )
        }
      />
    );
  } else if (data.phase !== 'scanning' && rows.length === 0) {
    body = (
      <PageEmpty
        icon={Folder}
        title={DISCOVER_COPY.nothing}
        fact={DISCOVER_COPY.lastDays(daysCovered(data.reads, data.kept))}
        actions={
          <>
            <Button variant="primary" onClick={onAddProject}>
              {DISCOVER_COPY.addAProject}
            </Button>
            <Button variant="secondary" onClick={onClose}>
              {DISCOVER_COPY.done}
            </Button>
          </>
        }
      />
    );
  } else {
    const covered = daysCovered(data.reads, data.kept);
    const all = rows.length > 0 && tickedAll.length === rows.length;
    body = (
      <>
        {data.phase === 'scanning' ? (
          <Banner
            title={DISCOVER_COPY.discovering}
            chip={DISCOVER_COPY.days(covered, data.kept)}
            value={(covered / data.kept) * 100}
            stopping={stopping}
            onStop={stop}
          />
        ) : (
          <div data-slot="discover-select-pin" className="sticky top-0 z-10 min-w-0 bg-bg pb-(--cue-space-2)">
            <div
              data-slot="discover-select"
              className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
            >
              <Checkbox
                size="sm"
                label={DISCOVER_COPY.selectAll}
                checked={all}
                indeterminate={tickedAll.length > 0 && !all}
                disabled={rows.length === 0}
                onCheckedChange={() => setTicks(all ? new Set() : new Set(rows.map((row) => row.key)))}
              />
              <span data-slot="discover-count" className="text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
                {DISCOVER_COPY.ticked(tickedAll.length, rows.length)}
              </span>
              {data.phase === 'stopped' ? (
                <>
                  <Chip tone="neutral" variant="tinted" data-slot="discover-progress" className="tabular-nums">
                    {DISCOVER_COPY.days(covered, data.kept)}
                  </Chip>
                  <Button size="sm" variant="ghost" className="text-accent" onClick={() => void run('resume')}>
                    {DISCOVER_COPY.goOn}
                  </Button>
                </>
              ) : null}
              <span className="ml-auto flex items-center gap-(--cue-space-2)">
                {/* Allow first, then Add (§7.1): while a ticked row is outside and can be allowed from here. */}
                {toAllow.length === 0 ? null : (
                  <Button
                    variant="secondary"
                    size="sm"
                    data-slot="discover-allow-all"
                    loading={allowBusy}
                    onClick={() => startAllow(toAllow)}
                  >
                    {DISCOVER_COPY.allowN(toAllow.length)}
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="sm"
                  disabled={tickedRows.length === 0 || blocked || allowBusy}
                  onClick={() => void addAll()}
                >
                  {DISCOVER_COPY.add(tickedRows.length)}
                </Button>
              </span>
            </div>
          </div>
        )}
        {data.problem === null ? null : (
          <p role="alert" data-slot="discover-problem" className="m-0 text-(length:--cue-text-ui) text-danger">
            <UntrustedText text={data.problem} />
          </p>
        )}
        <ul data-slot="discover-rows" aria-label={DISCOVER_COPY.title} className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => rowFor(row))}
        </ul>
        {data.phase === 'scanning' ? <RowSkeletons /> : null}
      </>
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      data-slot="discover"
      data-phase={addPhase ?? data.phase}
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-3)"
    >
      {header}
      {problem === null ? null : (
        <p role="alert" data-slot="discover-said" className="m-0 text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
      {body}
      {/* Agent Comms' own confirm (§7.2): one, naming every folder. */}
      <AlertDialog.Root
        open={asking !== null}
        onOpenChange={(next: boolean) => (next || allowBusy ? undefined : setAsking(null))}
      >
        <AlertDialog.Content>
          <AlertDialog.Title>
            {asking !== null && asking.length > 1 ? (
              DISCOVER_COPY.allowManyTitle(asking.length)
            ) : (
              <UntrustedText
                text={DISCOVER_COPY.allowTitle(
                  asking?.[0] === undefined ? '' : folderWords(shownFolder(asking[0].folder, home)),
                )}
              />
            )}
          </AlertDialog.Title>
          <AlertDialog.Description>
            {asking !== null && asking.length > 1 ? DISCOVER_COPY.allowManyBody : DISCOVER_COPY.allowBody}
          </AlertDialog.Description>
          {asking !== null && asking.length > 1 ? (
            <ul
              data-slot="discover-allow-folders"
              className="m-0 flex max-h-48 list-none flex-col gap-(--cue-space-1) overflow-y-auto p-0 text-(length:--cue-text-ui) text-fg"
            >
              {asking.map((row, at) => {
                const state = !allowBusy ? null : at < allowDone ? 'done' : at === allowDone ? 'working' : 'waiting';
                return (
                  <li
                    key={row.key}
                    data-slot="discover-allow-folder"
                    data-state={state ?? undefined}
                    className="flex min-w-0 items-center gap-(--cue-space-2)"
                  >
                    {state === null ? null : (
                      <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
                        {state === 'done' ? (
                          <CircleCheck className="size-4 text-ok" />
                        ) : state === 'working' ? (
                          <Spinner size="sm" />
                        ) : null}
                      </span>
                    )}
                    <span className="truncate">
                      <UntrustedText text={folderWords(shownFolder(row.folder, home))} />
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <AlertDialog.Footer>
            <AlertDialog.Cancel disabled={allowBusy}>{COPY.cancel}</AlertDialog.Cancel>
            {/* A plain button, not the dialog's Action, which closes it at once: this one stays, busy, until done. */}
            <Button
              variant="primary"
              data-slot="discover-allow-confirm"
              loading={allowBusy}
              onClick={() => (asking === null ? undefined : void allowHere(asking))}
            >
              {DISCOVER_COPY.allowAction}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
    </section>
  );
}

/** Done (board `#done`): what came of each row tried — added, with Open; or refused, with its reason. */
function DoneView({
  tried,
  outcomes,
  tenants,
  viewWord,
  home,
  others,
  onDone,
  onOpen,
  onOthers,
}: {
  tried: readonly AddPlan[];
  outcomes: ReadonlyMap<string, Outcome>;
  tenants: readonly TenantViewV1[];
  viewWord: string | null;
  home: string | null;
  others: number;
  onDone: () => void;
  onOpen: (added: DiscoverAdded) => void;
  onOthers: () => void;
}) {
  const added = tried.filter((each) => outcomes.get(each.key)?.state === 'added').length;
  // The button pressed is gone: the keyboard's place moves to what came of it.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section
      data-slot="discover-done"
      aria-label={DISCOVER_COPY.addedN(added)}
      className="flex flex-col gap-(--cue-space-4)"
    >
      <h3
        ref={heading}
        tabIndex={-1}
        role="status"
        className="m-0 flex items-center gap-(--cue-space-2) font-semibold text-(length:--cue-text-emphasis) text-fg focus-visible:outline-none"
      >
        {added === 0 ? (
          <CircleAlert aria-hidden="true" className="size-5 shrink-0 text-warn" />
        ) : (
          <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-ok" />
        )}
        {DISCOVER_COPY.addedN(added)}
      </h3>
      <ul className="m-0 flex list-none flex-col rounded-surface border border-border bg-surface-1 p-0">
        {tried.map((each) => {
          const outcome = outcomes.get(each.key);
          const tenant = tenants.find((one) => one.word === each.workspace) ?? null;
          const elsewhere = viewWord !== null && each.workspace !== null && each.workspace !== viewWord;
          const Icon = each.row.repo === null ? Folder : FolderGit2;
          return (
            <li
              key={each.key}
              data-slot="discover-outcome"
              data-row={each.key}
              data-outcome={outcome?.state}
              className="flex min-w-0 items-start gap-(--cue-space-3) border-border border-t px-(--cue-space-3) py-(--cue-space-3) first:border-t-0"
            >
              <Icon aria-hidden="true" className="mt-(--cue-space-1) size-4 shrink-0 text-fg-subtle" />
              <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
                <span className="truncate font-medium text-(length:--cue-text-body) text-fg">
                  <UntrustedText text={each.name} />
                </span>
                <span className="truncate text-(length:--cue-text-ui) text-fg-muted">
                  <UntrustedText text={folderWords(shownFolder(each.row.folder, home))} />
                </span>
                {outcome?.state === 'refused' ? (
                  <span data-slot="discover-refused" className="text-(length:--cue-text-ui) text-danger">
                    <UntrustedText text={outcome.message} />
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-(--cue-space-3)">
                {tenant === null ? null : (
                  <span className="flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
                    <TenantMark tenant={tenant} />
                    <UntrustedText text={tenant.label} />
                  </span>
                )}
                {outcome?.state === 'added' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-accent"
                    aria-label={DISCOVER_COPY.openLabel(each.name)}
                    onClick={() => onOpen({ projectId: outcome.projectId, tenant: each.workspace })}
                  >
                    {elsewhere && tenant !== null ? DISCOVER_COPY.openIn(tenant.label) : DISCOVER_COPY.openIt}
                    <ChevronRight aria-hidden="true" className="size-3.5" />
                  </Button>
                ) : (
                  <StatusMark tone="danger">{DISCOVER_COPY.notAdded}</StatusMark>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-(--cue-space-2)">
        <Button variant="primary" onClick={onDone}>
          {DISCOVER_COPY.done}
        </Button>
        {others > 0 ? (
          <Button variant="secondary" onClick={onOthers}>
            {DISCOVER_COPY.showOthers(others)}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
