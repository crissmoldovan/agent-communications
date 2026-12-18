/**
 * A project's Routing (screens rework design 2026-11-16, board `projects.html` Routing and Editing): what it is, in the
 * person's words, which a judge reads to choose a project; and what goes straight here without one — sender domains,
 * Slack conversations and people. Each is picked by name and shown by name (W1): a Slack conversation by the name Slack
 * gives it (`channels --ids`, and `channels` for the ones to choose), a person by the People list's name for them or
 * Slack's, a sender by its domain. Every change applies at once, as the whole project document (`project update -`).
 *
 * What Slack and senders call themselves is theirs: shown as plain text, marked From outside, never read as markup.
 */
import { Button, Field, FieldError, Input, Popover, Textarea } from '@cueplusplus/ui';
import { Check, Plus, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { SenderWords } from '../../components/OutsideText.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { splitEnvelopes } from '../../envelope.ts';
import { isSlackUser } from '../../grammar.ts';
import { useCall } from '../../hooks/use-call.ts';
import { errorMessage } from '../../ipc.ts';
import { PeopleNamesProvider, PersonOr } from '../../people-names.tsx';
import { readPeople } from '../../search.ts';
import type { ProjectHintsV1, ProjectV1 } from '../../workflows/types.ts';
import { Row, SaidLine, Section } from '../agents-parts.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { HINT_KEYS, PROFILE_MAX, PROJECTS_COPY, projectDocument } from './shared.tsx';

/** A Slack conversation as `channels --json` gives it: its id, the name Slack gives it (enveloped), and what it is. */
export interface SlackConversation {
  readonly id: string;
  readonly name: string | null;
  readonly isIm: boolean;
  readonly isMpim: boolean;
  readonly memberCount: number | null;
  readonly withUserId: string | null;
  /** The Slack account it was read through. */
  readonly account: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `channels --json`, read: each conversation with an id; nothing for any other answer. */
export function readSlackConversations(value: unknown, account: string): SlackConversation[] {
  if (!isRecord(value) || !Array.isArray(value.channels)) return [];
  return value.channels.flatMap((each): SlackConversation[] => {
    if (!isRecord(each) || typeof each.id !== 'string' || each.id === '') return [];
    return [
      {
        id: each.id,
        name: typeof each.name === 'string' && each.name !== '' ? each.name : null,
        isIm: each.isIm === true,
        isMpim: each.isMpim === true,
        memberCount:
          typeof each.memberCount === 'number' && Number.isSafeInteger(each.memberCount) ? each.memberCount : null,
        withUserId: typeof each.withUserId === 'string' ? each.withUserId : null,
        account,
      },
    ];
  });
}

/** A conversation's name as plain words, its envelope's tags left out: what a search matches. */
function plainName(conversation: SlackConversation): string {
  return conversation.name === null
    ? ''
    : splitEnvelopes(conversation.name)
        .map((part) => part.text)
        .join('')
        .trim();
}

/** A Slack conversation by name: `#name` for a channel, the person for a direct message. */
function ConversationName({ conversation }: { conversation: SlackConversation }) {
  if (conversation.isIm && conversation.withUserId !== null)
    return <PersonOr text={conversation.withUserId} fallback={PROJECTS_COPY.directMessage} />;
  if (conversation.name === null) return <>{PROJECTS_COPY.aConversation}</>;
  return (
    <span data-slot="conversation-name">
      {conversation.isMpim ? null : '#'}
      <SenderWords text={conversation.name} />
    </span>
  );
}

/**
 * The Slack accounts of the project's workspace, by name: the conversations a hint names are asked of them, in order.
 * Before workspaces, none: a hint is then shown as a conversation, unnamed.
 */
function useSlackAccounts(project: ProjectV1): string[] {
  const { tenants } = useTenantView();
  return useMemo(() => {
    const own = tenants.find((tenant) => tenant.word === project.tenant);
    const accounts = own === undefined ? tenants.flatMap((tenant) => tenant.accounts) : own.accounts;
    return [...new Set(accounts.filter((account) => account.platform === 'slack').map((account) => account.name))];
  }, [tenants, project.tenant]);
}

/** The conversations the ids name, asked of each Slack account in turn (`channels --ids`), at most 50 at a time. */
function useConversationNames(ids: readonly string[], accounts: readonly string[]): Map<string, SlackConversation> {
  const bridge = useBridge();
  const key = JSON.stringify([ids, accounts]);
  const [named, setNamed] = useState<Map<string, SlackConversation>>(() => new Map());
  useEffect(() => {
    const [asked, through] = JSON.parse(key) as [string[], string[]];
    let live = true;
    void (async () => {
      const found = new Map<string, SlackConversation>();
      for (const account of through) {
        const left = asked.filter((id) => !found.has(id) && /^[CGD][A-Z0-9]{2,20}$/u.test(id)).slice(0, 50);
        if (left.length === 0) break;
        try {
          const result = await bridge.cli({ kind: 'slackChannels', workspace: account, ids: left });
          if (result.status !== 'ok') continue;
          for (const conversation of readSlackConversations(result.data, account))
            found.set(conversation.id, conversation);
        } catch {
          // A workspace that can't be asked leaves its conversations unnamed.
        }
      }
      if (live) setNamed(found);
    })();
    return () => {
      live = false;
    };
  }, [bridge, key]);
  return named;
}

/** The conversations each Slack account is in (`channels`), read only while the picker is open. */
function useConversationList(accounts: readonly string[], on: boolean) {
  const bridge = useBridge();
  const key = JSON.stringify(accounts);
  const [list, setList] = useState<{ state: 'loading' } | { state: 'ready'; value: SlackConversation[] }>({
    state: 'loading',
  });
  useEffect(() => {
    if (!on) return;
    const through = JSON.parse(key) as string[];
    let live = true;
    setList({ state: 'loading' });
    void (async () => {
      const found: SlackConversation[] = [];
      for (const account of through) {
        try {
          const result = await bridge.cli({ kind: 'slackChannelList', workspace: account });
          if (result.status === 'ok') found.push(...readSlackConversations(result.data, account));
        } catch {
          // A workspace that can't be asked offers none of its conversations.
        }
      }
      if (live) setList({ state: 'ready', value: found });
    })();
    return () => {
      live = false;
    };
  }, [bridge, key, on]);
  return list;
}

/** One person the People list knows, as the picker offers them: their name, and the hints that stand for them. */
interface PersonChoice {
  readonly id: string;
  readonly name: string;
  readonly values: readonly string[];
}

/** The People list's people, with what goes straight here for each: their Slack ids and their mail addresses. */
function peopleChoices(value: unknown): PersonChoice[] {
  return (readPeople(value) ?? []).flatMap((person): PersonChoice[] => {
    const values = person.handles.flatMap(({ handle }) => {
      if (handle.startsWith('slack:')) {
        const user = handle.slice('slack:'.length).split('/')[1] ?? '';
        return isSlackUser(user) ? [user] : [];
      }
      if (handle.startsWith('email:')) return [handle.slice('email:'.length)];
      return [];
    });
    const name = person.label ?? person.name ?? '';
    return values.length === 0 || name.trim() === '' ? [] : [{ id: person.id, name, values }];
  });
}

/** A mail address as a People hint takes one. */
const ADDRESS = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/u;
/** A sender domain, as a Senders hint takes one. */
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/u;

/** Changes the project at once, as the whole document. */
function useUpdate(project: ProjectV1, onChanged: () => Promise<void>) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const update = async (change: Partial<Pick<ProjectV1, 'profile' | 'hints'>>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({
        kind: 'eventsProjectUpdate',
        document: projectDocument({ ...project, ...change }),
      });
      if (result.status !== 'ok') {
        setProblem(result.status === 'failed' ? result.message : PROJECTS_COPY.notRead);
        return false;
      }
      await onChanged();
      return true;
    } catch (error) {
      setProblem(errorMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { update, busy, problem };
}

/** A small link-like button at a section's end: Edit. */
function LinkButton({ children, onClick, label }: { children: ReactNode; onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="cursor-pointer border-0 bg-transparent p-0 font-medium text-(length:--cue-text-ui) text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      {children}
    </button>
  );
}

/** What it is (board: the profile, Written by you, and its day). */
function WhatItIs({ project, onChanged }: { project: ProjectV1; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState<string | null>(null);
  const { update, busy, problem } = useUpdate(project, onChanged);
  const long = editing !== null && [...editing].length > PROFILE_MAX;
  const day =
    project.profileAt === null
      ? null
      : new Date(project.profileAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return (
    <Section
      title={PROJECTS_COPY.whatItIs}
      slot="project-profile-section"
      actions={
        editing === null ? (
          <LinkButton
            label={`${PROJECTS_COPY.edit}: ${PROJECTS_COPY.whatItIs}`}
            onClick={() => setEditing(project.profile)}
          >
            {PROJECTS_COPY.edit}
          </LinkButton>
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(null)}>
              {PROJECTS_COPY.cancel}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={long}
              onClick={() =>
                void update({ profile: editing }).then((done) => {
                  if (done) setEditing(null);
                })
              }
            >
              {PROJECTS_COPY.save}
            </Button>
          </>
        )
      }
    >
      {editing === null ? (
        project.profile === '' ? (
          <Row muted>{PROJECTS_COPY.nothingYet}</Row>
        ) : (
          <Row
            sub={project.profileBy === 'person' && day !== null ? PROJECTS_COPY.writtenBy(day) : undefined}
            slot="project-profile"
          >
            <span className="whitespace-pre-wrap">
              <UntrustedText text={project.profile} />
            </span>
          </Row>
        )
      ) : (
        <div className="flex flex-col gap-(--cue-space-2) py-(--cue-space-3)">
          <Field name="profile" invalid={long}>
            <Textarea
              aria-label={PROJECTS_COPY.whatItIs}
              rows={4}
              value={editing}
              onChange={(event) => setEditing(event.target.value)}
            />
            <FieldError issues={long ? [{ message: PROJECTS_COPY.profileTooLong }] : []} />
          </Field>
        </div>
      )}
      <SaidLine said={problem === null ? null : { ok: false, text: <UntrustedText text={problem} /> }} />
    </Section>
  );
}

/** One hint, by name: a Slack conversation, a person, or a sender domain. */
function HintName({
  hintKey,
  value,
  conversations,
}: {
  hintKey: keyof ProjectHintsV1;
  value: string;
  conversations: ReadonlyMap<string, SlackConversation>;
}) {
  if (hintKey === 'slackConversations') {
    const conversation = conversations.get(value);
    return conversation === undefined ? PROJECTS_COPY.aConversation : <ConversationName conversation={conversation} />;
  }
  if (hintKey === 'people') return <PersonOr text={value} fallback={<UntrustedText text={value} />} />;
  return <UntrustedText text={value} />;
}

/** Goes straight here (board: Senders, Slack, People), shown by name, edited as chips with pickers. */
function GoesStraightHere({ project, onChanged }: { project: ProjectV1; onChanged: () => Promise<void> }) {
  const [draft, setDraft] = useState<ProjectHintsV1 | null>(null);
  const { update, busy, problem } = useUpdate(project, onChanged);
  const accounts = useSlackAccounts(project);
  const shown = draft ?? project.hints;
  const conversations = useConversationNames(shown.slackConversations, accounts);
  const [named, setNamed] = useState<ReadonlyMap<string, SlackConversation>>(new Map());
  // What a picker chose is named at once, before `channels --ids` is asked again.
  const allNames = useMemo(() => new Map([...named, ...conversations]), [named, conversations]);
  const toggle = (key: keyof ProjectHintsV1, values: readonly string[]) => {
    const now = draft ?? project.hints;
    const has = values.every((value) => now[key].includes(value));
    setDraft({
      ...now,
      [key]: has
        ? now[key].filter((each) => !values.includes(each))
        : [...now[key], ...values.filter((v) => !now[key].includes(v))],
    });
  };
  return (
    <Section
      title={PROJECTS_COPY.goesStraight}
      slot="project-hints"
      actions={
        draft === null ? (
          <LinkButton
            label={`${PROJECTS_COPY.edit}: ${PROJECTS_COPY.goesStraight}`}
            onClick={() => setDraft(project.hints)}
          >
            {PROJECTS_COPY.edit}
          </LinkButton>
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDraft(null)}>
              {PROJECTS_COPY.cancel}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              onClick={() =>
                void update({ hints: draft }).then((done) => {
                  if (done) setDraft(null);
                })
              }
            >
              {PROJECTS_COPY.save}
            </Button>
          </>
        )
      }
    >
      {HINT_KEYS.map((key) => (
        <Row key={key} term={PROJECTS_COPY.hintWords[key]} slot={`hints-${key}`}>
          {draft === null ? (
            shown[key].length === 0 ? (
              <span className="text-fg-muted">{PROJECTS_COPY.none}</span>
            ) : (
              <span data-hints={key}>
                {shown[key].map((value, index) => (
                  <span key={value}>
                    {index === 0 ? null : ', '}
                    <HintName hintKey={key} value={value} conversations={allNames} />
                  </span>
                ))}
              </span>
            )
          ) : (
            <span data-hints={key} className="flex flex-wrap items-center gap-(--cue-space-2)">
              {shown[key].map((value) => (
                <span
                  key={value}
                  data-hint={value}
                  className="inline-flex max-w-full items-center gap-(--cue-space-1) rounded-full border border-border bg-surface-2 py-(--cue-space-1) pr-(--cue-space-1) pl-(--cue-space-3) text-(length:--cue-text-ui)"
                >
                  <span className="min-w-0 truncate">
                    <HintName hintKey={key} value={value} conversations={allNames} />
                  </span>
                  <button
                    type="button"
                    aria-label={PROJECTS_COPY.removeHint(PROJECTS_COPY.hintWords[key])}
                    onClick={() => toggle(key, [value])}
                    className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-fg-subtle hover:bg-surface-3 hover:text-fg"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </span>
              ))}
              {key === 'senderDomains' ? (
                <DomainAdd onAdd={(domain) => toggle('senderDomains', [domain])} has={shown.senderDomains} />
              ) : key === 'slackConversations' ? (
                accounts.length === 0 ? null : (
                  <ConversationPicker
                    accounts={accounts}
                    chosen={shown.slackConversations}
                    onToggle={(conversation) => {
                      setNamed((before) => new Map([...before, [conversation.id, conversation]]));
                      toggle('slackConversations', [conversation.id]);
                    }}
                  />
                )
              ) : (
                <PeoplePicker chosen={shown.people} onToggle={(values) => toggle('people', values)} />
              )}
            </span>
          )}
        </Row>
      ))}
      <SaidLine said={problem === null ? null : { ok: false, text: <UntrustedText text={problem} /> }} />
    </Section>
  );
}

/** + Add, as a quiet link beside a hint's chips, that opens its picker. */
function AddTrigger({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-(--cue-space-1) font-medium text-(length:--cue-text-ui) text-accent">
      <Plus aria-hidden="true" className="size-3.5" />
      <span className="sr-only">{label}</span>
      <span aria-hidden="true">{PROJECTS_COPY.addWord}</span>
    </span>
  );
}

const TRIGGER =
  'cursor-pointer rounded-control border-0 bg-transparent px-(--cue-space-1) py-(--cue-space-1) hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

/** A sender domain, typed: a domain is a name, never an id. */
function DomainAdd({ onAdd, has }: { onAdd: (domain: string) => void; has: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const domain = typed.trim().toLowerCase().replace(/^@/u, '');
  const wrong = domain !== '' && !DOMAIN.test(domain);
  const add = () => {
    if (domain === '' || wrong) return;
    if (!has.includes(domain)) onAdd(domain);
    setTyped('');
    setOpen(false);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className={TRIGGER} aria-label={PROJECTS_COPY.addHint(PROJECTS_COPY.hintWords.senderDomains)}>
        <AddTrigger label={PROJECTS_COPY.addHint(PROJECTS_COPY.hintWords.senderDomains)} />
      </Popover.Trigger>
      <Popover.Content align="start" className="flex w-72 flex-col gap-(--cue-space-2)">
        <form
          className="flex items-start gap-(--cue-space-2)"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <Field name="domain" invalid={wrong} className="min-w-0 flex-1">
            <Input
              size="sm"
              aria-label={PROJECTS_COPY.domain}
              placeholder="acme.example"
              spellCheck={false}
              autoComplete="off"
              value={typed}
              onValueChange={(value: string) => setTyped(value)}
            />
            <FieldError issues={wrong ? [{ message: PROJECTS_COPY.domainWrong }] : []} />
          </Field>
          <Button size="sm" variant="primary" type="submit" disabled={domain === '' || wrong}>
            {PROJECTS_COPY.addWord}
          </Button>
        </form>
      </Popover.Content>
    </Popover.Root>
  );
}

/** One choice in a picker: ticked when chosen, its name, and what it is beside it. */
function PickerOption({
  chosen,
  onPick,
  children,
  aside,
}: {
  chosen: boolean;
  onPick: () => void;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={chosen}
      onClick={onPick}
      className={`flex min-h-control-md w-full min-w-0 cursor-pointer items-center gap-(--cue-space-2) rounded-control border-0 px-(--cue-space-2) text-left text-(length:--cue-text-body) text-fg hover:bg-surface-2 ${chosen ? 'bg-surface-2' : 'bg-transparent'}`}
    >
      <span aria-hidden="true" className="flex w-4 shrink-0 justify-center text-accent">
        {chosen ? <Check className="size-3.5" /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {aside == null ? null : (
        <span className="shrink-0 text-(length:--cue-text-label) text-fg-subtle tabular-nums">{aside}</span>
      )}
    </button>
  );
}

/** The Slack conversations of the project's workspace, by name, searchable; a pick adds or takes away at once. */
function ConversationPicker({
  accounts,
  chosen,
  onToggle,
}: {
  accounts: readonly string[];
  chosen: readonly string[];
  onToggle: (conversation: SlackConversation) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const list = useConversationList(accounts, open);
  const { tenants } = useTenantView();
  const workspaceOf = (account: string) =>
    tenants.find((tenant) => tenant.accounts.some((each) => each.name === account))?.label ?? account;
  const wanted = search.trim().toLowerCase().replace(/^#/u, '');
  const shown =
    list.state === 'ready'
      ? list.value.filter((each) => !each.isIm && (wanted === '' || plainName(each).toLowerCase().includes(wanted)))
      : [];
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={TRIGGER}
        aria-label={PROJECTS_COPY.addHint(PROJECTS_COPY.hintWords.slackConversations)}
      >
        <AddTrigger label={PROJECTS_COPY.addHint(PROJECTS_COPY.hintWords.slackConversations)} />
      </Popover.Trigger>
      <Popover.Content align="start" className="flex w-80 flex-col gap-(--cue-space-2)">
        <Input
          size="sm"
          aria-label={PROJECTS_COPY.searchConversations}
          placeholder={PROJECTS_COPY.searchConversations}
          autoComplete="off"
          spellCheck={false}
          value={search}
          onValueChange={(value: string) => setSearch(value)}
        />
        <div role="listbox" aria-label={PROJECTS_COPY.conversations} className="flex max-h-64 flex-col overflow-y-auto">
          {list.state === 'loading' ? (
            <span
              role="status"
              className="px-(--cue-space-2) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
            >
              {PROJECTS_COPY.reading}
            </span>
          ) : shown.length === 0 ? (
            <span className="px-(--cue-space-2) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
              {PROJECTS_COPY.noneFound}
            </span>
          ) : (
            shown.map((conversation) => (
              <PickerOption
                key={`${conversation.account}:${conversation.id}`}
                chosen={chosen.includes(conversation.id)}
                onPick={() => onToggle(conversation)}
                aside={
                  <UntrustedText
                    text={[
                      workspaceOf(conversation.account),
                      conversation.memberCount === null ? null : PROJECTS_COPY.members(conversation.memberCount),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  />
                }
              >
                <ConversationName conversation={conversation} />
              </PickerOption>
            ))
          )}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

/**
 * The people the People list knows, by name, searchable; a pick adds the Slack ids and addresses they write from. An
 * address typed whole is offered as it is, so a person the list doesn't know can still be added by their address.
 */
function PeoplePicker({
  chosen,
  onToggle,
}: {
  chosen: readonly string[];
  onToggle: (values: readonly string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const { result } = useCall<unknown>(open ? { kind: 'searchPeople' } : null);
  const people = useMemo(() => (result.state === 'ready' ? peopleChoices(result.value) : []), [result]);
  const wanted = search.trim().toLowerCase();
  const plain = (name: string) =>
    splitEnvelopes(name)
      .map((part) => part.text)
      .join('')
      .trim();
  const shown = people.filter((person) => wanted === '' || plain(person.name).toLowerCase().includes(wanted));
  const typedAddress = ADDRESS.test(search.trim()) ? search.trim().toLowerCase() : null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className={TRIGGER} aria-label={PROJECTS_COPY.addHint(PROJECTS_COPY.hintWords.people)}>
        <AddTrigger label={PROJECTS_COPY.addHint(PROJECTS_COPY.hintWords.people)} />
      </Popover.Trigger>
      <Popover.Content align="start" className="flex w-80 flex-col gap-(--cue-space-2)">
        <Input
          size="sm"
          aria-label={PROJECTS_COPY.searchPeople}
          placeholder={PROJECTS_COPY.searchPeople}
          autoComplete="off"
          spellCheck={false}
          value={search}
          onValueChange={(value: string) => setSearch(value)}
        />
        <div role="listbox" aria-label={PROJECTS_COPY.people} className="flex max-h-64 flex-col overflow-y-auto">
          {typedAddress === null ? null : (
            <PickerOption chosen={chosen.includes(typedAddress)} onPick={() => onToggle([typedAddress])}>
              {PROJECTS_COPY.addAddress(typedAddress)}
            </PickerOption>
          )}
          {result.state === 'loading' && open ? (
            <span
              role="status"
              className="px-(--cue-space-2) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
            >
              {PROJECTS_COPY.reading}
            </span>
          ) : shown.length === 0 && typedAddress === null ? (
            <span className="px-(--cue-space-2) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
              {PROJECTS_COPY.noneFound}
            </span>
          ) : (
            shown.map((person) => (
              <PickerOption
                key={person.id}
                chosen={person.values.every((value) => chosen.includes(value))}
                onPick={() => onToggle(person.values)}
              >
                <SenderWords text={person.name} />
              </PickerOption>
            ))
          )}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

/** Routing: what it is, and what goes straight here. People named by Slack id are named once the names are asked. */
export function ProjectRouting({ project, onChanged }: { project: ProjectV1; onChanged: () => Promise<void> }) {
  return (
    <PeopleNamesProvider>
      <div className="flex min-w-0 flex-col gap-(--cue-space-5)">
        <WhatItIs project={project} onChanged={onChanged} />
        <GoesStraightHere project={project} onChanged={onChanged} />
      </div>
    </PeopleNamesProvider>
  );
}
