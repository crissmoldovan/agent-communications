/**
 * A profile's parts (discover people design §7; board `people-discover.html`, `#profile` and its states), shared by
 * People's person page and Discover's opened row: **Identities**, grouped Mail, Slack, Linear, each with where it was
 * seen and how much, Join with… at its head and Separate behind each one's ⋯; and **Also known as**, the names they go
 * by, a provider's marked by it and From outside, the person's own plain, with + Add, remove and an ⓘ.
 *
 * Nothing here reads or writes: the page passes what to show and what each press does. A name or a workspace's name a
 * provider gave is drawn through `SenderWords`; a handle's ids never are (W1).
 */
import { Button, DropdownMenu, IconButton, Input, Popover, Spinner } from '@cueplusplus/ui';
import { CircleDot, Ellipsis, Mail, MessageSquare, User, X } from 'lucide-react';
import { type ElementType, type ReactNode, useCallback, useId, useMemo, useState } from 'react';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { SenderWords } from '../../components/OutsideText.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnServiceTurn } from '../../hooks/use-reload-on-return.ts';
import type { AccountsInfo } from '../../messages/accounts.ts';
import { LINEAR_CONNECTIONS } from '../../screen-reads.ts';
import {
  type AkaNameView,
  envelopedText,
  folded,
  type IdentityView,
  type SearchProvider,
  SOMEONE_ON_LINEAR,
} from '../../search.ts';
import { type LinearConnectionView, readLinearConnections } from '../../tenants.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { SOMEONE_ON_SLACK } from './parts.tsx';

export const PROFILE_COPY = {
  identities: 'Identities',
  joinWith: 'Join with…',
  joinWithLabel: 'Join with',
  searchPeople: 'Search people',
  nobody: 'No one',
  separate: 'Separate',
  moreFor: (what: string) => `More for ${what}`,
  providers: { mail: 'Mail', slack: 'Slack', linear: 'Linear', you: 'Yours' } as const,
  aka: 'Also known as',
  akaAbout: 'About Also known as',
  akaInfo: [
    'The names they go by, as each provider shows them, and the ones you add. Same person? reads them.',
    'Remove one and it is no longer used.',
  ],
  add: '+ Add',
  another: 'Another name',
  addName: 'Add',
  cancel: 'Cancel',
  remove: (name: string) => `Remove ${name}`,
  newMark: 'New',
  messages: (n: number) => (n === 1 ? '1 message' : `${n} messages`),
  conversations: (n: number) => (n === 1 ? '1 conversation' : `${n} conversations`),
  issues: (n: number) => (n === 1 ? '1 issue' : `${n} issues`),
  pastSessions: 'Past sessions',
} as const;

/** The icon each provider is marked with, and the person's own names. */
export const PROVIDER_ICON: Readonly<Record<SearchProvider | 'you', ElementType>> = {
  mail: Mail,
  slack: MessageSquare,
  linear: CircleDot,
  you: User,
};

// ── Naming places and identities ───────────────────────────────────────────────────────────────────────────────

/** Whether the event service is here with workspaces (0.37.0): Linear's connections, people match. */
export function useEventsHere(): boolean {
  const { installation, eventsVersion } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  return (
    present && eventsVersion !== 'absent' && eventsVersion.state === 'ready' && supports(eventsVersion.value, 'tenants')
  );
}

/**
 * Whether the view shows a place someone was seen (discover people design §8, T4): an account of the workspace in view,
 * or one of its Linear connections; every place in All. A person shows in a workspace when their messages' accounts or
 * their places are in it.
 */
export function useShowsPlace(): (place: string) => boolean {
  const { view, showsAccount } = useTenantView();
  const linear = useLinearConnections();
  return useCallback(
    (place: string) => {
      if (view.kind === 'all') return true;
      if (place.startsWith('lnc_'))
        return (linear ?? []).some((connection) => connection.id === place && connection.tenant === view.word);
      return showsAccount(place);
    },
    [view, showsAccount, linear],
  );
}

/** Whether someone shows where `shows` looks: any of their messages' accounts, or any place they were seen. */
export function seenWhere(
  person: { accounts: readonly string[]; places: readonly string[] },
  shows: (place: string) => boolean,
): boolean {
  return person.accounts.some(shows) || person.places.some(shows);
}

/**
 * The Linear connections the event service keeps (`linear list`), as Linear's page reads them; none without it. Read
 * again as soon as the service starts or stops, so a list it couldn't give while off comes back once it runs.
 */
export function useLinearConnections(): readonly LinearConnectionView[] | null {
  const here = useEventsHere();
  const { result, reload } = useCall<unknown>(here ? LINEAR_CONNECTIONS : null);
  useReloadOnServiceTurn(reload);
  return useMemo(() => {
    if (!here) return [];
    return result.state === 'ready'
      ? (readLinearConnections(result.value) ?? [])
      : result.state === 'error'
        ? []
        : null;
  }, [here, result]);
}

/** What names an account or a Linear connection, by its id: the app's own reads, never an id shown. */
export interface PlaceNames {
  readonly accounts: AccountsInfo;
  readonly linear: readonly LinearConnectionView[];
}

/** A place's kind, by its id: a mailbox, a Slack workspace's account, a Linear connection. */
export function placeKind(place: string, names: PlaceNames): 'mail' | 'slack' | 'linear' | null {
  if (place.startsWith('lnc_')) return 'linear';
  if (names.accounts.gmailAddresses.has(place) || place.startsWith('ibx_')) return 'mail';
  if (names.accounts.slackTeams.has(place) || place.startsWith('acc_')) return 'slack';
  return null;
}

/** A place in words: a mailbox's address, a Slack workspace's name, a Linear workspace's; the account's name else. */
export function placeWords(place: string, names: PlaceNames): string | null {
  if (place.startsWith('lnc_')) {
    const connection = names.linear.find((each) => each.id === place);
    return connection === undefined ? null : connection.organization || connection.name;
  }
  const address = names.accounts.gmailAddresses.get(place);
  if (address !== undefined) return address;
  const team = names.accounts.slackTeams.get(place);
  const workspace = team === undefined ? undefined : names.accounts.slackWorkspaces.get(team);
  return workspace ?? names.accounts.aliases.get(place) ?? null;
}

/** How much, in the words of the place's kind: messages in a mailbox, conversations in Slack, issues in Linear. */
export function countWords(kind: 'mail' | 'slack' | 'linear' | null, count: number): string {
  if (kind === 'slack') return PROFILE_COPY.conversations(count);
  if (kind === 'linear') return PROFILE_COPY.issues(count);
  return PROFILE_COPY.messages(count);
}

/** A Slack or Linear workspace's name, from the handle's workspace id: Slack's from its accounts, Linear's from `linear list`. */
export function workspaceWords(
  identity: Pick<IdentityView, 'provider' | 'workspace'>,
  names: PlaceNames,
): string | null {
  if (identity.workspace === null) return null;
  if (identity.provider === 'slack') return names.accounts.slackWorkspaces.get(identity.workspace) ?? null;
  if (identity.provider === 'linear') {
    const connection = names.linear.find((each) => each.organizationId === identity.workspace);
    return connection === undefined ? null : connection.organization || connection.name;
  }
  return null;
}

/** An identity in words: an address as it is; a Slack user by `@` and the name they gave; a Linear user by theirs. */
export function IdentityWords({
  handle,
  provider,
  name,
}: {
  handle: string;
  provider: SearchProvider;
  name: string | null;
}) {
  if (provider === 'mail') {
    const address = handle.startsWith('email:') ? handle.slice('email:'.length) : handle;
    return <UntrustedText text={address} />;
  }
  const named = name === null ? '' : envelopedText(name).trim();
  if (named === '') return <span>{provider === 'slack' ? SOMEONE_ON_SLACK : SOMEONE_ON_LINEAR}</span>;
  return provider === 'slack' ? (
    <span>
      @<SenderWords text={named} />
    </span>
  ) : (
    <SenderWords text={named} />
  );
}

/** An identity's words as plain text, for a button's name: never an id. */
export function identityText(handle: string, provider: SearchProvider, name: string | null): string {
  if (provider === 'mail') return handle.startsWith('email:') ? handle.slice('email:'.length) : envelopedText(handle);
  const named = name === null ? '' : envelopedText(name).trim();
  if (named === '') return provider === 'slack' ? SOMEONE_ON_SLACK : SOMEONE_ON_LINEAR;
  return provider === 'slack' ? `@${named}` : named;
}

// ── Identities ─────────────────────────────────────────────────────────────────────────────────────────────────

/** One identity's line: its handle, its provider, what it is in words, and where it was seen. */
export interface IdentityLine {
  readonly key: string;
  readonly provider: SearchProvider;
  readonly handle: string;
  readonly name: string | null;
  /** Where it was seen and how much, in words; workspace names a provider gave are drawn as theirs. */
  readonly where: ReactNode;
  /** New to People: on a row Discover found. */
  readonly isNew?: boolean | undefined;
  /** The handle as core stores it, for Separate: never shown. */
  readonly matchKey?: string | null | undefined;
}

/** A profile's identities as lines: where each was seen, by place, as the app names its places. */
export function identityLines(identities: readonly IdentityView[], names: PlaceNames): IdentityLine[] {
  return identities.map((identity) => {
    const places = identity.seenIn.map((seen) => {
      const words = placeWords(seen.place, names);
      const count = countWords(placeKind(seen.place, names), seen.count);
      return { key: seen.place, words, count };
    });
    const workspace = workspaceWords(identity, names);
    const where =
      places.length === 0 ? (
        workspace === null ? null : (
          <UntrustedText key="workspace" text={workspace} />
        )
      ) : (
        places.map((place, at) => (
          <span key={place.key}>
            {at === 0 ? null : ', '}
            {place.words === null ? null : (
              <>
                <UntrustedText text={place.words} />
                {' · '}
              </>
            )}
            {place.count}
          </span>
        ))
      );
    return {
      key: identity.handle,
      provider: identity.provider,
      handle: identity.handle,
      name: identity.name,
      where,
      matchKey: identity.key,
    };
  });
}

/** One person Join with… may pick: their name and what tells them apart, each as the screen draws it. */
export interface JoinOption {
  readonly id: string;
  readonly name: ReactNode;
  readonly sub: ReactNode;
  /** Plain text it is found by. */
  readonly words: string;
}

/** Join with… (§5.3, §7): a searchable list of the others, at Identities' head. */
export function JoinWith({
  options,
  onPick,
  disabled,
}: {
  options: readonly JoinOption[];
  onPick: (id: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState('');
  const shown = useMemo(() => {
    const wanted = folded(words).trim();
    return wanted === '' ? options : options.filter((each) => folded(each.words).includes(wanted));
  }, [options, words]);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next: boolean) => {
        setOpen(next);
        if (!next) setWords('');
      }}
    >
      <Popover.Trigger
        render={
          <Button size="sm" variant="ghost" className="text-accent" disabled={disabled || options.length === 0}>
            {PROFILE_COPY.joinWith}
          </Button>
        }
      />
      <Popover.Content align="end" className="flex w-72 flex-col gap-(--cue-space-2)">
        <Input
          size="sm"
          autoFocus
          aria-label={PROFILE_COPY.searchPeople}
          placeholder={PROFILE_COPY.searchPeople}
          value={words}
          spellCheck={false}
          autoComplete="off"
          onValueChange={(value: string) => setWords(value)}
        />
        <div
          role="listbox"
          aria-label={PROFILE_COPY.joinWithLabel}
          data-slot="join-with"
          className="flex max-h-64 flex-col overflow-y-auto"
        >
          {shown.length === 0 ? (
            <p className="m-0 px-(--cue-space-2) py-(--cue-space-1) text-(length:--cue-text-ui) text-fg-subtle">
              {PROFILE_COPY.nobody}
            </p>
          ) : (
            shown.map((option) => (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={false}
                data-join={option.id}
                onClick={() => {
                  setOpen(false);
                  setWords('');
                  onPick(option.id);
                }}
                className="flex min-w-0 cursor-pointer flex-col items-start rounded-control border-0 bg-transparent px-(--cue-space-2) py-(--cue-space-1) text-left hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className="max-w-full truncate font-medium text-(length:--cue-text-ui) text-fg">
                  {option.name}
                </span>
                <span className="max-w-full truncate text-(length:--cue-text-label) text-fg-subtle">{option.sub}</span>
              </button>
            ))
          )}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

/** A section's head: its name, and at its end what acts on it. */
function SectionHead({ id, title, beside, end }: { id: string; title: string; beside?: ReactNode; end?: ReactNode }) {
  return (
    <div className="flex min-h-control-sm items-center gap-(--cue-space-2)">
      <h3 id={id} className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">
        {title}
      </h3>
      {beside}
      <span className="ml-auto flex items-center gap-(--cue-space-2)">{end}</span>
    </div>
  );
}

/**
 * Identities (board `#profile`, `#profile-separate`, `#profile-join`): grouped Mail, Slack, Linear, in that order, each
 * line its words and where it was seen; ⋯ with Separate on each when there are two or more.
 */
export function Identities({
  lines,
  join,
  onSeparate,
  separating,
  disabled = false,
  canSeparate,
}: {
  lines: readonly IdentityLine[];
  /** Join with…, at the head; null where there is no one to join. */
  join: ReactNode | null;
  /** Separate: the identity's handle. Null where nothing can be separated. */
  onSeparate: ((line: IdentityLine) => void) | null;
  /** The identity being separated now: its ⋯ shows it works. */
  separating?: string | null | undefined;
  disabled?: boolean | undefined;
  /** Whether a line may be separated here; every one where it is left out. */
  canSeparate?: ((line: IdentityLine) => boolean) | undefined;
}) {
  const headId = useId();
  const groups = (['mail', 'slack', 'linear'] as const)
    .map((provider) => [provider, lines.filter((line) => line.provider === provider)] as const)
    .filter(([, list]) => list.length > 0);
  const many = lines.length > 1 && onSeparate !== null;
  return (
    <section aria-labelledby={headId} data-slot="profile-identities" className="flex flex-col gap-(--cue-space-1)">
      <SectionHead id={headId} title={PROFILE_COPY.identities} end={join} />
      <ul className="m-0 flex list-none flex-col p-0">
        {groups.flatMap(([provider, list]) =>
          list.map((line, at) => {
            const text = identityText(line.handle, line.provider, line.name);
            return (
              <li
                key={line.key}
                data-identity={line.provider}
                data-new={line.isNew === true ? '' : undefined}
                className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0"
              >
                <span className="text-(length:--cue-text-ui) text-fg-subtle">
                  {at === 0 ? PROFILE_COPY.providers[provider] : ''}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="flex min-w-0 items-center gap-(--cue-space-2) text-(length:--cue-text-body) text-fg">
                    <span className="min-w-0 truncate">
                      <IdentityWords handle={line.handle} provider={line.provider} name={line.name} />
                    </span>
                    {line.isNew === true ? (
                      <span
                        data-slot="identity-new"
                        className="shrink-0 rounded-full bg-(--cue-accent-soft) px-(--cue-space-2) font-medium text-(length:--cue-text-label) text-accent"
                      >
                        {PROFILE_COPY.newMark}
                      </span>
                    ) : null}
                  </span>
                  {line.where === null ? null : (
                    <span className="min-w-0 truncate text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
                      {line.where}
                    </span>
                  )}
                </span>
                <span className="flex items-center">
                  {!many || canSeparate?.(line) === false ? null : separating === line.key ? (
                    <Spinner size="sm" label={PROFILE_COPY.separate} />
                  ) : (
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger
                        render={
                          <IconButton
                            size="sm"
                            variant="ghost"
                            icon={Ellipsis}
                            aria-label={PROFILE_COPY.moreFor(text)}
                            disabled={disabled}
                            data-slot="identity-menu"
                          />
                        }
                      />
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item onClick={() => onSeparate?.(line)}>
                          {PROFILE_COPY.separate}
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  )}
                </span>
              </li>
            );
          }),
        )}
      </ul>
    </section>
  );
}

// ── Also known as ──────────────────────────────────────────────────────────────────────────────────────────────

/** One name someone is also known as, as a chip draws it. */
export interface AkaChip {
  readonly key: string;
  /** A provider's, enveloped; the person's own, plain. */
  readonly name: string;
  readonly from: SearchProvider | 'you';
}

/** The names a profile shows: the hidden ones left out. */
export function akaChips(aka: readonly AkaNameView[]): AkaChip[] {
  return aka
    .filter((each) => !each.hidden)
    .map((each) => ({ key: `${each.from}:${envelopedText(each.name)}`, name: each.name, from: each.from }));
}

/**
 * Also known as (board `#profile`, `#profile-aka`): a chip for each name, a provider's marked by it and From outside, the
 * person's own as they wrote it; × removes one (a provider's is hidden, a person's deleted); + Add types one more.
 */
export function AlsoKnownAs({
  chips,
  onAdd,
  onRemove,
  busy = null,
  disabled = false,
  problem = null,
}: {
  chips: readonly AkaChip[];
  /** + Add: the name typed; null where names can't be added (a row not added yet, an older core). */
  onAdd: ((name: string) => Promise<boolean>) | null;
  /** ×: null where names can't be removed. */
  onRemove: ((chip: AkaChip) => void) | null;
  /** The chip being removed, or `add` while a name is added. */
  busy?: string | null | undefined;
  disabled?: boolean | undefined;
  problem?: string | null | undefined;
}) {
  const headId = useId();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const save = async () => {
    if (onAdd === null) return;
    if (await onAdd(draft.trim())) {
      setAdding(false);
      setDraft('');
    }
  };
  return (
    <section aria-labelledby={headId} data-slot="profile-aka" className="flex flex-col gap-(--cue-space-2)">
      <SectionHead
        id={headId}
        title={PROFILE_COPY.aka}
        beside={<InfoPopover term={PROFILE_COPY.aka} label={PROFILE_COPY.akaAbout} sentences={PROFILE_COPY.akaInfo} />}
        end={
          onAdd === null || adding ? null : (
            <Button
              size="sm"
              variant="ghost"
              className="text-accent"
              disabled={disabled}
              onClick={() => setAdding(true)}
            >
              {PROFILE_COPY.add}
            </Button>
          )
        }
      />
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        {chips.map((chip) => {
          const Icon = PROVIDER_ICON[chip.from];
          const plain = chip.from === 'you' ? chip.name : envelopedText(chip.name);
          return (
            <span
              key={chip.key}
              data-aka={chip.from}
              title={PROFILE_COPY.providers[chip.from]}
              className="inline-flex max-w-full items-center gap-(--cue-space-1) rounded-full border border-border bg-surface-2 py-(--cue-space-1) pr-(--cue-space-1) pl-(--cue-space-2) text-(length:--cue-text-ui) text-fg"
            >
              <Icon aria-hidden="true" className="size-3 shrink-0 text-fg-subtle" />
              <span className="min-w-0 truncate">
                {chip.from === 'you' ? <span>{chip.name}</span> : <SenderWords text={chip.name} />}
              </span>
              {onRemove === null ? null : busy === chip.key ? (
                <Spinner size="sm" label={PROFILE_COPY.remove(plain)} />
              ) : (
                <button
                  type="button"
                  aria-label={PROFILE_COPY.remove(plain)}
                  disabled={disabled || busy !== null}
                  onClick={() => onRemove(chip)}
                  className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-fg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:opacity-50"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              )}
            </span>
          );
        })}
        {!adding || onAdd === null ? null : (
          <form
            data-slot="aka-add"
            className="flex flex-wrap items-center gap-(--cue-space-2)"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Input
              size="sm"
              autoFocus
              aria-label={PROFILE_COPY.another}
              placeholder={PROFILE_COPY.another}
              value={draft}
              spellCheck={false}
              autoComplete="off"
              disabled={busy === 'add'}
              onValueChange={(value: string) => setDraft(value)}
              className="w-40"
            />
            <Button type="submit" size="sm" variant="primary" loading={busy === 'add'}>
              {PROFILE_COPY.addName}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy === 'add'}
              onClick={() => {
                setAdding(false);
                setDraft('');
              }}
            >
              {PROFILE_COPY.cancel}
            </Button>
          </form>
        )}
      </div>
      {problem === null ? null : (
        <p role="alert" className="m-0 text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
    </section>
  );
}
