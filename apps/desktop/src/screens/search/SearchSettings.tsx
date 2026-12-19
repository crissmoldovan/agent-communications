import {
  AlertDialog,
  Button,
  Chip,
  DescriptionList,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Row as Line,
  Panel,
  Select,
  Switch,
} from '@cueplusplus/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { CopyButton } from '../../components/CopyButton.tsx';
import {
  DraftBar,
  DraftKit,
  DraftMark,
  type DraftOp,
  type DraftRow,
  onOff,
  useDraftPart,
} from '../../components/DraftKit.tsx';
import { Fact, Facts } from '../../components/Facts.tsx';
import { LoadingRows, LoadingSections } from '../../components/Loading.tsx';
import { NeedsNewerCli } from '../../components/NeedsNewerCli.tsx';
import type { PageHelpSection } from '../../components/PageHelp.tsx';
import { PartGroup, PartHeading, PartHelp } from '../../components/PartHeading.tsx';
import type { ScreenPart } from '../../components/ScreenParts.tsx';
import { ReadProblem, ScreenState } from '../../components/ScreenState.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { type Loadable, useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { isAccountName, isSearchModelAddress } from '../../grammar.ts';
import { errorMessage, SEARCH_MODELS, type SearchModelName } from '../../ipc.ts';
import { readDeleteResult, readIndexRun, type SearchChannelWord, type SearchStatusView } from '../../search.ts';
import { byWorkspace } from '../../tenants.ts';
import { useFlow } from '../accounts/change-flow.tsx';
import { TenantMark } from '../tenant/Switcher.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { IN_NO_WORKSPACE } from '../tenant/TenantRow.tsx';
import { SEARCH_COPY, sizeWords, SEARCH_SETTINGS_COPY as WORDS } from './copy.ts';
import { useIndexOnOpen, useSearchSupported } from './parts.tsx';

/** Where Settings → Search on this Mac is, as an element: its part's region (a link asks for the part, `search`). */
export const SEARCH_SETTINGS_SECTION = 'search-settings';

/**
 * Search on this Mac's own sections, in the board's order, each the id of its group in the part: listed under the part
 * in Settings' rail while it is open, where a press scrolls to one (sub-navigation design N4).
 */
export const SEARCH_KIDS = [
  { id: 's-keep', name: WORDS.keptAccounts },
  { id: 's-long', name: WORDS.howLong },
  { id: 's-model', name: WORDS.model },
  { id: 's-where', name: WORDS.whereKept },
  { id: 's-again', name: WORDS.again },
] as const;

const KID = Object.fromEntries(SEARCH_KIDS.map((kid) => [kid.id, kid])) as Record<
  (typeof SEARCH_KIDS)[number]['id'],
  (typeof SEARCH_KIDS)[number]
>;

/**
 * What the part's rows mean, under its name in Settings' help (screen text design 2026-11-13, T3): the rows show only
 * the settings, and what is kept stays behind What it keeps.
 */
export const SEARCH_SETTINGS_HELP: PageHelpSection = {
  heading: WORDS.title,
  lines: [
    `${WORDS.local} ${WORDS.localWhy}`,
    `Switched off, nothing new is kept. ${WORDS.offKept}`,
    `Turning an account on only chooses it: one approval keeps every account chosen. ${WORDS.oneAtATime}`,
    `How long is Activity’s, and older messages are deleted as their days pass. ${WORDS.howLongChange}`,
    WORDS.modelAbout,
    `${WORDS.rebuild}: ${WORDS.rebuildWhy}`,
    `${WORDS.deleteRow}: ${WORDS.deleteWhy}`,
  ],
};

/** How Search on this Mac stands, for its part in Settings' rail: On, or Off; nothing until its status is read. */
export function searchStanding(status: Loadable<SearchStatusView>): Pick<ScreenPart, 'hint' | 'hintTone'> {
  if (status.state !== 'ready') return {};
  return status.value.on ? { hint: WORDS.on, hintTone: 'ok' } : { hint: 'Off' };
}

/** How long each step of Rebuild may make vectors for, in seconds, and how many steps it takes at most. */
const REBUILD_STEP = 20;
const REBUILD_STEPS = 30;

/** The padding of what a panel holds that is not one of its rows, so it lines up with them. */
const INSET = 'px-(--cue-pad-row-x) py-(--cue-space-3)';

/**
 * Settings → Search on this Mac (0.35.0, design 2026-10-26-local-search §8, board `SettingsSearch`; a part of Settings
 * since the sub-navigation design): off until the person switches it on, which is a loosening they approve — in the app on
 * a Mac, at a terminal elsewhere (S1); the accounts it keeps, chosen and then added together the same way (0.37.0), and
 * taken out at once; how long, which is Activity's (S12); the local model of the reviewed list, run by the person's own
 * Ollama, never a cloud API (S9); where it is kept; then Rebuild, and Delete everything, after a confirm (§7), last. What
 * is kept and what is not encrypted is said in plain words (S11), what is kept behind "What it keeps", and what the rows
 * mean in Settings' help (`SEARCH_SETTINGS_HELP`). `search` is Settings' own read of its status, which its rail says On
 * or Off from too.
 */
export function SearchSettings({
  search,
}: {
  search: { status: Loadable<SearchStatusView>; reload: () => Promise<void> };
}) {
  const { installation } = useAppData();
  const { supported, installed } = useSearchSupported();
  const headingId = useId();
  if (installation.state !== 'ready' || !installation.value.installed) return null;
  return (
    <section id={SEARCH_SETTINGS_SECTION} aria-labelledby={headingId} className="flex flex-col gap-(--cue-space-4)">
      <PartHeading id={headingId} title={WORDS.title} help={<WhatItKeeps />} />
      {supported ? (
        // Its switch and its accounts are the part's one draft (the owner's decision of 2026-11-18).
        <DraftKit what={WORDS.draftWhat}>
          <SearchSettingsView search={search} />
        </DraftKit>
      ) : (
        <NeedsNewerCli feature="search" installed={installed} />
      )}
    </section>
  );
}

/** What Search keeps, and only from what, behind a quiet button beside the part's name. */
function WhatItKeeps() {
  return (
    <PartHelp label={WORDS.whatItKeeps} title={WORDS.kept}>
      <p className="text-fg-muted">{WORDS.about}</p>
      <DescriptionList.Root>
        {WORDS.keptRows.map(({ term, detail }) => (
          <DescriptionRow key={term} term={term} detail={detail} />
        ))}
      </DescriptionList.Root>
      <p className="rounded-control bg-surface-2 px-(--cue-space-3) py-(--cue-space-2) text-fg-muted">
        {WORDS.coverage}
      </p>
    </PartHelp>
  );
}

function SearchSettingsView({
  search,
}: {
  search: { status: Loadable<SearchStatusView>; reload: () => Promise<void> };
}) {
  const { status, reload } = search;
  useIndexOnOpen(true, () => void reload());
  // Its first sections, each a heading over its panel, while Search's status is read.
  return (
    <ScreenState value={status} loading={<LoadingSections sections={2} />}>
      {(value) => <Shown status={value} reload={reload} />}
    </ScreenState>
  );
}

/** A Gmail mailbox or a Slack workspace Search may keep, as `accounts` lists it. */
interface Keepable {
  alias: string;
  channel: SearchChannelWord;
  /** The mailbox's address, or the workspace's name. */
  detail: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const word = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The Gmail mailboxes and Slack workspaces the app can list, each once; a list that fails to read adds none. */
/** The accounts Search could keep, or null while they are read. */
/** A channel's list of accounts that could not be read: which channel, and what went wrong. */
interface KeepableProblem {
  channel: SearchChannelWord;
  message: string;
  code?: string | undefined;
}

/**
 * Every Gmail mailbox and Slack workspace Search could keep, once both lists answered (null until then), with each list
 * that could not be read: a list that failed says so, and never stands for none.
 */
function useKeepable(): { rows: Keepable[]; problems: KeepableProblem[] } | null {
  const bridge = useBridge();
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present.join(',') : '';
  const [found, setFound] = useState<{ rows: Keepable[]; problems: KeepableProblem[] } | null>(null);
  useEffect(() => {
    let live = true;
    const products = present.split(',');
    const list = async (product: SearchChannelWord): Promise<Keepable[] | KeepableProblem> => {
      if (!products.includes(product)) return [];
      const unread = (message: string, code?: string): KeepableProblem => ({ channel: product, message, code });
      try {
        const result = await bridge.cli({ kind: 'accounts', product });
        if (result.status === 'failed') return unread(result.message, result.code);
        if (result.status !== 'ok' || !Array.isArray(result.data)) return unread('');
        return result.data.filter(isRecord).flatMap((account) => {
          const alias = word(account.alias);
          if (alias === null) return [];
          const detail =
            product === 'gmail' ? word(account.email) : (word(account.workspaceName) ?? word(account.workspaceId));
          return [{ alias, channel: product, detail }];
        });
      } catch (error) {
        return unread(errorMessage(error));
      }
    };
    void Promise.all([list('gmail'), list('slack')]).then((lists) => {
      if (!live) return;
      setFound({
        rows: lists.flatMap((each) => (Array.isArray(each) ? each : [])),
        problems: lists.flatMap((each) => (Array.isArray(each) ? [] : [each])),
      });
    });
    return () => {
      live = false;
    };
  }, [bridge, present]);
  return found;
}

/** A channel's name, as the page says it. */
const channelName = (channel: SearchChannelWord): string => (channel === 'gmail' ? 'Gmail' : 'Slack');

/** A row's name, and a quiet line or more beneath it. */
function RowText({ id, title, children }: { id?: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
      <span id={id} className="font-medium text-fg">
        {title}
      </span>
      {children}
    </div>
  );
}

/** What the draft holds: Search switched on or off, and the accounts chosen to keep or to take out. */
interface SearchDraft {
  readonly on?: boolean;
  readonly keep: readonly string[];
  readonly out: readonly string[];
}

const NO_DRAFT: SearchDraft = { keep: [], out: [] };

/**
 * What the draft comes to (the owner's decision of 2026-11-18), in order: each account taken out, at once; Search
 * switched off, at once, or on, which waits for the person's yes; then every account chosen, in one change that waits.
 */
function searchOps(status: SearchStatusView, draft: SearchDraft): DraftOp[] {
  const kept = new Set(status.accounts.map((account) => account.alias));
  const ops: DraftOp[] = [];
  const accountRow = (alias: string, keep: boolean): DraftRow => ({
    id: `search:${alias}`,
    group: 'search-accounts',
    groupTitle: WORDS.keptAccounts,
    title: alias,
    now: keep ? WORDS.notKeptChip : WORDS.keptChip,
    after: keep ? WORDS.keptChip : WORDS.notKeptChip,
    waits: keep,
  });
  for (const alias of draft.out.filter((each) => kept.has(each))) {
    ops.push({
      id: `search-out:${alias}`,
      rows: [accountRow(alias, false)],
      prepare: { kind: 'searchAccountsRemove', account: alias },
    });
  }
  if (draft.on !== undefined && draft.on !== status.on) {
    const on = draft.on;
    ops.push({
      id: 'search-on',
      rows: [
        {
          id: 'search:on',
          group: 'search',
          groupTitle: WORDS.title,
          title: WORDS.switchLabel,
          now: onOff(status.on),
          after: onOff(on),
          waits: on,
        },
      ],
      prepare: on ? { kind: 'searchOn' } : { kind: 'searchOff' },
      answer: on ? (approvalId) => ({ kind: 'searchOn', appApproval: approvalId }) : undefined,
    });
  }
  const keep = draft.keep.filter((each) => !kept.has(each));
  if (keep.length > 0) {
    ops.push({
      id: 'search-keep',
      rows: keep.map((alias) => accountRow(alias, true)),
      prepare: { kind: 'searchAccountsAdd', accounts: [...keep] },
      answer: (approvalId) => ({ kind: 'searchAccountsAdd', accounts: [...keep], appApproval: approvalId }),
    });
  }
  return ops;
}

function Shown({ status, reload }: { status: SearchStatusView; reload: () => Promise<void> }) {
  const switchId = useId();
  const [draft, setDraft] = useState<SearchDraft>(NO_DRAFT);
  useDraftPart('search', {
    order: 0,
    ops: searchOps(status, draft),
    discard: () => setDraft(NO_DRAFT),
    reload,
  });
  const kept = status.kept;
  const empty = kept.messages === 0 && kept.waiting === 0;
  const on = draft.on ?? status.on;
  const toggle = (next: boolean) =>
    setDraft((now) => {
      const { on: _dropped, ...rest } = now;
      return next === status.on ? rest : { ...rest, on: next };
    });
  return (
    <div className="flex flex-col gap-(--cue-space-4)">
      <DraftBar />
      <Panel>
        <Line className="items-start py-(--cue-space-3)">
          <RowText id={switchId} title={WORDS.switchLabel}>
            {status.on ? (
              <span className="flex flex-wrap items-center gap-(--cue-space-2) text-fg-muted">
                <Chip tone={empty ? 'neutral' : 'ok'} variant="tinted">
                  {empty ? WORDS.empty : WORDS.on}
                </Chip>
                {empty ? null : (
                  <span data-slot="search-kept">
                    {WORDS.keptLine(kept.messages, kept.people, sizeWords(kept.bytes), kept.oldestDay)}
                  </span>
                )}
              </span>
            ) : (
              <span className="text-fg-muted" data-slot="search-off">
                {WORDS.off}
              </span>
            )}
            {kept.waiting > 0 ? <span className="text-fg-muted">{WORDS.waiting(kept.waiting)}</span> : null}
          </RowText>
          {on === status.on ? null : <DraftMark />}
          <Switch aria-labelledby={switchId} size="lg" checked={on} onCheckedChange={toggle} />
        </Line>
      </Panel>
      {status.words === 'needs-newer-node' ? <p className="text-warn">{WORDS.needsNode}</p> : null}
      <Kept status={status} draft={draft} onDraft={setDraft} />
      <HowLong days={status.retentionDays} />
      <Model status={status} reload={reload} />
      <WhereKept status={status} />
      <StartAgain status={status} reload={reload} />
    </div>
  );
}

/**
 * What is kept, and from which accounts (S2, S3, S11). Each switch changes the page's draft (the owner's decision of
 * 2026-11-18): an account turned on is chosen, and every one chosen is kept in one change, approved with the page's set —
 * on a core that takes several (`searchSeveralAccounts`); an older core keeps one account per change, so choosing another
 * replaces the choice. An account turned off is taken out at once when the set is applied.
 */
function Kept({
  status,
  draft,
  onDraft,
}: {
  status: SearchStatusView;
  draft: SearchDraft;
  onDraft: (change: (now: SearchDraft) => SearchDraft) => void;
}) {
  const { installation } = useAppData();
  const several = supports(installation.state === 'ready' ? installation.value.version : null, 'searchSeveralAccounts');
  const keepable = useKeepable();
  const { tenants } = useTenantView();
  const listed = keepable?.rows ?? [];
  const kept = new Set(status.accounts.map((account) => account.alias));
  // Every account Search keeps is shown, listed or not; then every Gmail mailbox and Slack workspace it could keep: all of
  // this Mac's, under the workspace each is in (screens rework S2: the switcher filtered this This Mac list).
  const rows: Keepable[] = [
    ...listed,
    ...status.accounts
      .filter((account) => !listed.some((each) => each.alias === account.alias))
      .map((account) => ({ alias: account.alias, channel: account.channel, detail: null })),
  ];
  const groups =
    tenants.length === 0 ? [{ tenant: null, items: rows }] : byWorkspace(tenants, rows, (row) => row.alias);
  const flip = (row: Keepable, on: boolean) =>
    onDraft((now) => {
      const keep = now.keep.filter((each) => each !== row.alias);
      const out = now.out.filter((each) => each !== row.alias);
      if (kept.has(row.alias)) return { ...now, keep, out: on ? out : [...out, row.alias] };
      if (!on) return { ...now, keep, out };
      return { ...now, keep: several ? [...keep, row.alias] : [row.alias], out };
    });
  const onOf = (alias: string) => (kept.has(alias) ? !draft.out.includes(alias) : draft.keep.includes(alias));

  return (
    <PartGroup id={KID['s-keep'].id} title={KID['s-keep'].name}>
      <Panel>
        {/* A list that could not be read says so, in its channel's name, beside what was read. */}
        {(keepable?.problems ?? []).map((problem) => (
          <div key={problem.channel} className={INSET}>
            <ReadProblem
              value={{
                ...problem,
                message: `${WORDS.accountsUnreadable(channelName(problem.channel))} ${problem.message}`.trim(),
              }}
            />
          </div>
        ))}
        {/* Until the accounts are read, nothing says none is connected; nor when a list could not be read. */}
        {rows.length === 0 && keepable === null ? (
          <LoadingRows rows={2} />
        ) : rows.length === 0 && keepable !== null && keepable.problems.length > 0 ? null : rows.length === 0 ? (
          <p className={`${INSET} text-fg-muted`}>{WORDS.noAccounts}</p>
        ) : (
          groups.map(({ tenant, items }) => (
            <section
              key={tenant?.word ?? ''}
              aria-label={tenants.length === 0 ? undefined : (tenant?.label ?? IN_NO_WORKSPACE)}
              data-workspace={tenant?.word}
              className="flex flex-col border-border border-t first:border-t-0"
            >
              {tenants.length === 0 ? null : (
                <h4
                  className={`${INSET} flex items-center gap-(--cue-space-2) pb-0 font-medium text-(length:--cue-text-label) text-fg-muted`}
                >
                  {tenant === null ? null : <TenantMark tenant={tenant} />}
                  <span className="min-w-0 truncate">
                    <UntrustedText text={tenant?.label ?? IN_NO_WORKSPACE} />
                  </span>
                </h4>
              )}
              {items.map((row) => (
                <AccountRow
                  key={row.alias}
                  row={row}
                  on={onOf(row.alias)}
                  saved={kept.has(row.alias)}
                  onChange={(on) => flip(row, on)}
                />
              ))}
            </section>
          ))
        )}
        {rows.length > 0 && keepable === null ? <LoadingRows rows={1} /> : null}
      </Panel>
    </PartGroup>
  );
}

function DescriptionRow({ term, detail }: { term: string; detail: string }) {
  return (
    <>
      <DescriptionList.Term>{term}</DescriptionList.Term>
      <DescriptionList.Detail>{detail}</DescriptionList.Detail>
    </>
  );
}

/** One account Search could keep: kept or not (its switch, as the draft would leave it), marked where that changed. */
function AccountRow({
  row,
  on,
  saved,
  onChange,
}: {
  row: Keepable;
  on: boolean;
  saved: boolean;
  onChange: (on: boolean) => void;
}) {
  const labelId = useId();
  return (
    <Line className="items-center py-(--cue-space-2)" data-account={row.alias}>
      <RowText id={labelId} title={row.alias}>
        <span className="text-fg-muted">
          {row.channel === 'gmail' ? WORDS.gmailLine(row.detail) : WORDS.slackLine(row.detail)}
        </span>
      </RowText>
      {on === saved ? null : <DraftMark />}
      <Chip tone={on ? 'ok' : 'neutral'} variant="tinted">
        {on ? WORDS.keptChip : WORDS.notKeptChip}
      </Chip>
      <Switch
        aria-label={WORDS.accountSwitch(row.alias)}
        checked={on}
        disabled={!isAccountName(row.alias)}
        onCheckedChange={onChange}
      />
    </Line>
  );
}

/** How long: Activity's days (S12). */
function HowLong({ days }: { days: number }) {
  return (
    <PartGroup id={KID['s-long'].id} title={KID['s-long'].name}>
      <Panel className={INSET}>
        <p className="text-fg">{WORDS.howLongLine(days)}</p>
      </Panel>
    </PartGroup>
  );
}

/** The model a name stands for on the reviewed list, or null for one the app does not offer. */
function reviewed(name: string): SearchModelName | null {
  return SEARCH_MODELS.find((model) => model === name) ?? null;
}

/** How it's made searchable (S9): the person's own Ollama, at a loopback address, with a model of the reviewed list. */
function Model({ status, reload }: { status: SearchStatusView; reload: () => Promise<void> }) {
  const flow = useFlow(reload);
  const model = status.model;
  const offered = status.models.filter((each) => reviewed(each.name) !== null);
  const [chosen, setChosen] = useState<SearchModelName>(
    () => reviewed(model?.name ?? '') ?? reviewed(offered[0]?.name ?? '') ?? SEARCH_MODELS[0],
  );
  const [address, setAddress] = useState(model?.address ?? WORDS.defaultAddress);
  const [addressProblem, setAddressProblem] = useState<string | null>(null);
  const use = () => {
    const given = address.trim();
    if (!isSearchModelAddress(given)) {
      setAddressProblem(WORDS.addressRefused);
      return;
    }
    setAddressProblem(null);
    const asking = WORDS.askModel(chosen, given);
    void flow.run(
      'set',
      { kind: 'searchModelSet', address: given, model: chosen },
      {
        applied: asking.approved,
        asking: {
          ...asking,
          approve: (approvalId) => ({ kind: 'searchModelSet', address: given, model: chosen, appApproval: approvalId }),
        },
      },
    );
  };
  return (
    <PartGroup id={KID['s-model'].id} title={KID['s-model'].name}>
      <Panel>
        <div className={`${INSET} flex flex-col gap-(--cue-space-3)`}>
          {model === null ? (
            <p className="text-fg" data-slot="search-model-none">
              {WORDS.modelNone}
            </p>
          ) : (
            <>
              <Facts>
                <Fact name={WORDS.theModel}>
                  <span className="font-mono">{model.name}</span>
                </Fact>
                <Fact name={WORDS.where}>
                  <span className="font-mono">{model.address}</span>
                </Fact>
                <Fact name={WORDS.its}>
                  <span className="flex flex-col gap-(--cue-space-1)" data-slot="search-model-state">
                    <span className={model.state === 'running' ? 'text-ok' : 'text-warn'}>
                      {WORDS.states[model.state]}
                    </span>
                    {model.detail === '' ? null : (
                      <span className="text-fg-muted">
                        <UntrustedText text={model.detail} />
                      </span>
                    )}
                  </span>
                </Fact>
              </Facts>
              {model.state === 'missing' ? (
                <div className="flex flex-wrap items-center gap-(--cue-space-2)">
                  <span className="text-fg-muted">{WORDS.getIt}</span>
                  <code className="rounded-control bg-surface-2 px-(--cue-space-2) py-(--cue-space-1) font-mono">
                    {model.pull}
                  </code>
                  <CopyButton text={model.pull} />
                </div>
              ) : null}
              {model.localOnly ? null : <p className="text-warn">{WORDS.localOnlyOff}</p>}
              <div className="flex flex-wrap gap-(--cue-space-2)">
                <Button size="sm" variant="secondary" onClick={() => void reload()}>
                  {WORDS.checkAgain}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={flow.busy !== null}
                  loading={flow.busy === 'none'}
                  onClick={() =>
                    void flow.run('none', { kind: 'searchModelNone' }, { applied: WORDS.wordsOnlyApplied })
                  }
                >
                  {WORDS.wordsOnly}
                </Button>
              </div>
            </>
          )}
          <div className="flex flex-wrap items-end gap-(--cue-space-3)">
            <Field name="search-model">
              <FieldLabel>{WORDS.choose}</FieldLabel>
              <Select
                aria-label={WORDS.choose}
                size="sm"
                items={offered.map((each, index) => ({
                  value: each.name,
                  label: `${each.name} · ${WORDS.download(each.download, each.licence)}${index === 0 ? ` · ${WORDS.defaultModel}` : ''}`,
                }))}
                value={chosen}
                onValueChange={(value) => setChosen(reviewed(value ?? '') ?? chosen)}
              />
            </Field>
            <Field name="search-model-address" invalid={addressProblem !== null}>
              <FieldLabel>{WORDS.address}</FieldLabel>
              <Input
                size="sm"
                value={address}
                spellCheck={false}
                autoComplete="off"
                onValueChange={(value: string) => {
                  setAddress(value);
                  setAddressProblem(null);
                }}
              />
              <FieldDescription>{addressProblem ?? WORDS.addressHint}</FieldDescription>
            </Field>
            <Button
              size="sm"
              variant="primary"
              disabled={flow.busy !== null || offered.length === 0}
              loading={flow.busy === 'set'}
              onClick={use}
            >
              {WORDS.use}
            </Button>
          </div>
        </div>
        {flow.view === null ? null : <div className={INSET}>{flow.view}</div>}
      </Panel>
    </PartGroup>
  );
}

type Rebuilding =
  | { state: 'running'; made: number; pending: number }
  | { state: 'done' }
  | { state: 'paused'; pending: number }
  | { state: 'busy' }
  | { state: 'failed'; message: string };

/** Rebuild, with its progress; and Delete everything, after its confirm (§7). */
function StartAgain({ status, reload }: { status: SearchStatusView; reload: () => Promise<void> }) {
  const bridge = useBridge();
  const flow = useFlow(reload);
  const [rebuilding, setRebuilding] = useState<Rebuilding | null>(null);
  const stop = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stop.current = true;
    };
  }, []);
  const running = rebuilding?.state === 'running';
  const rebuild = async () => {
    stop.current = false;
    setRebuilding({ state: 'running', made: 0, pending: status.kept.messages });
    let made = 0;
    try {
      for (let step = 0; step < REBUILD_STEPS; step += 1) {
        const result = await bridge.cli(
          step === 0 ? { kind: 'searchRebuild', budget: REBUILD_STEP } : { kind: 'searchIndex', budget: REBUILD_STEP },
        );
        if (!alive.current) return;
        const run = result.status === 'ok' ? readIndexRun(result.data) : null;
        if (run === null) {
          setRebuilding({
            state: 'failed',
            message: result.status === 'failed' ? result.message : SEARCH_COPY.unreadable,
          });
          return;
        }
        if (run.busy) {
          setRebuilding({ state: 'busy' });
          return;
        }
        if (run.model !== null && run.model.state !== 'running') {
          setRebuilding({ state: 'failed', message: run.model.detail });
          return;
        }
        made += run.embedded;
        if (run.pending === 0) {
          setRebuilding({ state: 'done' });
          return;
        }
        if (stop.current) {
          setRebuilding({ state: 'paused', pending: run.pending });
          return;
        }
        setRebuilding({ state: 'running', made, pending: run.pending });
      }
      setRebuilding((now) => (now?.state === 'running' ? { state: 'paused', pending: now.pending } : now));
    } catch (error) {
      if (alive.current) setRebuilding({ state: 'failed', message: errorMessage(error) });
    } finally {
      if (alive.current) void reload();
    }
  };
  const noModel = status.model === null;
  return (
    <PartGroup id={KID['s-again'].id} title={KID['s-again'].name}>
      <Panel>
        <Line className="flex-wrap items-start py-(--cue-space-3)">
          <RowText title={WORDS.rebuildRow}>
            {noModel ? <span className="text-fg-muted">{WORDS.rebuildNeedsModel}</span> : null}
            {rebuilding === null ? null : (
              <span
                role="status"
                className={rebuilding.state === 'failed' ? 'text-danger' : 'text-fg'}
                data-slot="search-rebuild"
              >
                {rebuilding.state === 'running' ? WORDS.rebuilding(rebuilding.made, rebuilding.pending) : null}
                {rebuilding.state === 'done' ? WORDS.rebuilt : null}
                {rebuilding.state === 'paused' ? WORDS.rebuildPaused(rebuilding.pending) : null}
                {rebuilding.state === 'busy' ? WORDS.rebuildBusy : null}
                {rebuilding.state === 'failed' ? <UntrustedText text={rebuilding.message} /> : null}
              </span>
            )}
          </RowText>
          <span className="flex shrink-0 items-center gap-(--cue-space-2)">
            {running ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  stop.current = true;
                }}
              >
                {WORDS.stop}
              </Button>
            ) : null}
            <Button
              size="sm"
              disabled={noModel || running || flow.busy !== null}
              loading={running}
              onClick={() => void rebuild()}
            >
              {WORDS.rebuild}
            </Button>
          </span>
        </Line>
        <Line className="flex-wrap items-start py-(--cue-space-3)">
          <RowText title={WORDS.deleteRow} />
          <AlertDialog.Root>
            <AlertDialog.Trigger
              render={
                <Button
                  size="sm"
                  variant="danger-outline"
                  disabled={running || flow.busy !== null}
                  loading={flow.busy === 'delete'}
                >
                  {WORDS.deleteAll}
                </Button>
              }
            />
            <AlertDialog.Content>
              <AlertDialog.Title>{WORDS.deleteTitle}</AlertDialog.Title>
              <AlertDialog.Description>{WORDS.deleteBody(status.kept.messages)}</AlertDialog.Description>
              <AlertDialog.Footer>
                <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
                <AlertDialog.Action
                  tone="danger"
                  onClick={() =>
                    void flow.run(
                      'delete',
                      { kind: 'searchDeleteAll' },
                      {
                        applied: (data) => {
                          const deleted = readDeleteResult(data);
                          return WORDS.deleted(deleted?.files ?? 0, deleted?.keyDeleted ?? false);
                        },
                      },
                    )
                  }
                >
                  {WORDS.deleteAction}
                </AlertDialog.Action>
              </AlertDialog.Footer>
            </AlertDialog.Content>
          </AlertDialog.Root>
        </Line>
        {flow.view === null ? null : <div className={INSET}>{flow.view}</div>}
      </Panel>
    </PartGroup>
  );
}

/** Where it's kept, and what about it is and is not protected (S11): content-free, as doctor says it. */
function WhereKept({ status }: { status: SearchStatusView }) {
  return (
    <PartGroup id={KID['s-where'].id} title={KID['s-where'].name}>
      <Panel className={`${INSET} flex flex-col gap-(--cue-space-3)`}>
        <Facts>
          <Fact name={WORDS.folder}>
            <span className="font-mono break-all">
              <UntrustedText text={status.folder} />
            </span>
          </Fact>
          <Fact name={WORDS.backups}>{WORDS.backupStates[status.backups]}</Fact>
          <Fact name={WORDS.disk}>{WORDS.diskStates[status.diskEncryption]}</Fact>
          <Fact name={WORDS.key}>{WORDS.keyStores[status.keyStore]}</Fact>
        </Facts>
        <ul className="flex flex-col gap-(--cue-space-1)" data-slot="search-notes">
          {status.notes.map((note) => (
            <li key={note} className="text-fg-muted">
              <UntrustedText text={note} />
            </li>
          ))}
        </ul>
        {status.problems.map((problem) => (
          <p key={problem} role="alert" className="text-warn">
            <UntrustedText text={problem} />
          </p>
        ))}
        {status.lastCaptureFailure === null ? null : (
          <p className="text-fg-muted">
            {WORDS.lastFailure} <UntrustedText text={status.lastCaptureFailure.message} />
          </p>
        )}
      </Panel>
    </PartGroup>
  );
}
