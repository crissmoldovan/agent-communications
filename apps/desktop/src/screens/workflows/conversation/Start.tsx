/**
 * Starting a workflow from words (0.37 round 4, design 2026-10-30 §1.1, §3.5; the prototype's board 1, Start):
 *
 * - **New workflow opens this page**, not an example drawn on a canvas: "Describe your workflow", a line under it, one
 *   large text box, and **Start**. "Start from scratch instead" opens the empty designer. The name is asked when the
 *   workflow is first saved.
 * - **What it may look things up in** (`LookupChoice`): "It can look things up in:", every connected Slack workspace
 *   and Gmail inbox as a toggle, all on, each to turn off for this conversation; then, said once, that what it reads
 *   goes to your Claude and stays in this conversation's history on this Mac, and that it can only look. With a key
 *   provider (OpenRouter, Anthropic) there are no look-ups in this release: the toggles give way to "Looks things up
 *   only with your Claude".
 * - **Who drafts it**: your Claude by default, or a key, a choice only where this workspace allows two or more (one
 *   is said by the line under it); with none, a line says so, and its link opens the workspace's AI part, where one is
 *   chosen (N14); and **What is sent**, one line that opens the words (0.36 §11.4, round 3), said before anything is
 *   sent — with your Claude and accounts on, that it also reads what it looks up, as someone else's words.
 *
 * The same choice heads the conversation when Describe it opens on a saved workflow, before anything is said.
 */
import {
  Button,
  Chip,
  Disclosure,
  Field,
  FieldLabel,
  Link,
  Popover,
  SegmentedControl,
  Textarea,
  Toggle,
  ToggleGroup,
} from '@cueplusplus/ui';
import { ChevronDown, CircleAlert, Info, Mail, MessagesSquare } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { LoadingLine } from '../../../components/Loading.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { DESCRIBE_PROVIDERS, type DescribeProvider } from '../../../ipc.ts';
import { useShellNavigate } from '../../../navigation.tsx';
import type { DiscoverSeedV1 } from '../../../workflows/discover-writeup-types.ts';
import { useOpenWorkspacePart, useTenantView } from '../../tenant/TenantProvider.tsx';
import { DESCRIBE_COPY } from '../Describe.tsx';
import { askWriteup } from '../discover/DiscoverWorkflows.tsx';
import { seedWords, withWriteup } from '../discover/discover-workflows-model.ts';
import { seedOfKept } from '../found/seed-of-kept.ts';
import { AlreadyPeek } from './Already.tsx';
import { type HaveWorkflow, haveText } from './already.ts';
import { ALREADY_COPY, CONVERSATION_COPY, START_COPY } from './copy.ts';
import { SuggestCard } from './SuggestCard.tsx';
import type { Conversation } from './use-conversation.ts';
import { WORDS_MAX } from './use-conversation.ts';
import { openKept, useSuggestion } from './use-suggestion.ts';

/**
 * The workflows the person has, for "You already have this" (board `describe-already.html`), and what each choice of Is
 * it the same? does: It's the same and Make a variation leave this page, with the person's words.
 */
export interface AlreadyHave {
  readonly workflows: readonly HaveWorkflow[];
  readonly names: AccountNames;
  /** It's the same: what was written is dropped, and the workflow opens. */
  readonly onSame: (id: string, words: string) => void;
  /** Make a variation: a copy of the workflow, with the words to change it by. */
  readonly onVariation: (id: string, words: string) => void;
}

/** One account Describe it may look things up in: a Slack workspace or a Gmail inbox, by alias. */
export interface LookupAccount {
  readonly alias: string;
  readonly channel: 'slack' | 'gmail';
}

/** The accounts and who drafts: the toggles, the line that says what is read, and the provider. */
export function LookupChoice({
  talk,
  accounts,
  loading = false,
  provider = true,
  lookups = true,
}: {
  talk: Pick<Conversation, 'provider' | 'setProvider' | 'lookupsOff' | 'setLookup' | 'offered' | 'tenant'>;
  accounts: readonly LookupAccount[];
  /** The accounts are still being read: until they are, none is said to be connected or not. */
  loading?: boolean;
  /** Who drafts it, and its line: the start page shows it in its own popover. */
  provider?: boolean;
  /** What it looks things up in, and what is sent: the start page's other popover. */
  lookups?: boolean;
}) {
  const on = accounts.filter((account) => !talk.lookupsOff.includes(account.alias)).map((account) => account.alias);
  const openPart = useOpenWorkspacePart();
  // Who drafts is a choice only between two or more: one is said by the line under it, none by the line that says so.
  const choices = talk.offered ?? DESCRIBE_PROVIDERS;
  return (
    <div data-slot="lookup-choice" className="flex flex-col gap-(--cue-space-3)">
      {!lookups ? null : talk.provider !== 'claude-cli' ? (
        <p data-slot="key-no-lookups" className="text-fg-muted">
          {START_COPY.keyOnly}
        </p>
      ) : accounts.length === 0 && loading ? (
        <LoadingLine wide />
      ) : accounts.length === 0 ? (
        <p data-slot="no-accounts" className="text-fg-muted">
          {START_COPY.noAccounts}
        </p>
      ) : (
        <div className="flex flex-col gap-(--cue-space-2)">
          <p id="describe-look-in" className="text-fg">
            {START_COPY.lookIn}
          </p>
          <ToggleGroup
            aria-labelledby="describe-look-in"
            multiple
            size="sm"
            value={on}
            onValueChange={(next: string[]) => {
              for (const account of accounts) talk.setLookup(account.alias, next.includes(account.alias));
            }}
            className="flex-wrap"
          >
            {accounts.map((account) => (
              <Toggle
                key={account.alias}
                value={account.alias}
                icon={account.channel === 'slack' ? MessagesSquare : Mail}
                data-account={account.alias}
              >
                {account.alias}
              </Toggle>
            ))}
          </ToggleGroup>
          <p data-slot="reads-line" className="text-(length:--cue-text-label) text-fg-muted">
            {START_COPY.reads}
          </p>
        </div>
      )}
      {!provider || choices.length < 2 ? null : (
        <div className="flex flex-wrap items-center gap-(--cue-space-2)">
          <span className="text-(length:--cue-text-label) text-fg-muted">{DESCRIBE_COPY.who}</span>
          <SegmentedControl
            indicator
            aria-label={DESCRIBE_COPY.who}
            size="sm"
            value={talk.provider}
            items={choices.map((each) => ({
              value: each,
              label: DESCRIBE_COPY.providerNames[each],
            }))}
            onValueChange={(value) => talk.setProvider(value as DescribeProvider)}
          />
        </div>
      )}
      {!provider ? null : talk.offered?.length === 0 ? (
        <p data-slot="nothing-available" role="status" className="text-warn">
          {START_COPY.nothingAvailable}
          {openPart === null ? null : (
            <>
              {' '}
              <Link
                href="#workspace-ai"
                onClick={(event) => {
                  event.preventDefault();
                  openPart('ai', talk.tenant);
                }}
              >
                {START_COPY.chooseOne}
              </Link>
            </>
          )}
        </p>
      ) : (
        <p data-slot="provider-line" className="text-(length:--cue-text-label) text-fg-muted">
          {DESCRIBE_COPY.providers[talk.provider]}
        </p>
      )}
      {!lookups ? null : (
        <Disclosure
          label={
            <span className="inline-flex items-center gap-(--cue-space-1)">
              <Info aria-hidden="true" className="size-(--cue-icon-sm)" />
              {DESCRIBE_COPY.sent}
            </span>
          }
        >
          <section aria-label={DESCRIBE_COPY.sent} className="flex flex-col gap-(--cue-space-1)">
            <p className="text-(length:--cue-text-ui) text-fg">{DESCRIBE_COPY.sentLine}</p>
            {talk.provider === 'claude-cli' && on.length > 0 ? (
              <p className="text-(length:--cue-text-ui) text-fg">{START_COPY.sentLookups}</p>
            ) : null}
            <p className="text-(length:--cue-text-ui) text-fg-muted">
              {talk.provider === 'claude-cli' && on.length > 0 ? START_COPY.neverWithLookups : DESCRIBE_COPY.neverLine}
            </p>
            <p className="text-(length:--cue-text-ui) text-fg-muted">
              {talk.provider === 'claude-cli' ? CONVERSATION_COPY.kept : CONVERSATION_COPY.keyKept}
            </p>
          </section>
        </Disclosure>
      )}
    </div>
  );
}

/** What Describe it looks things up in, in a few words: "Acme's Gmail and Slack", or the one account's name. */
function lookupWords(accounts: readonly LookupAccount[], off: readonly string[], workspace: string | null): string {
  const on = accounts.filter((account) => !off.includes(account.alias));
  if (on.length === 0) return START_COPY.nothingOn;
  if (on.length === 1) return on[0]?.alias ?? '';
  const kinds = [...new Set(on.map((account) => (account.channel === 'gmail' ? 'Gmail' : 'Slack')))].join(' and ');
  return workspace === null ? kinds : START_COPY.workspaceKinds(workspace, kinds);
}

/**
 * The start page's quiet line (board `describe.html`), each part a popover, its words the choice: what it looks things
 * up in and what drafts it; and, where nothing may draft here, the line that says so. What was seen shows it too.
 */
export function StartLine({
  talk,
  accounts,
  accountsLoading = false,
  workspace = null,
}: {
  talk: Pick<Conversation, 'provider' | 'setProvider' | 'lookupsOff' | 'setLookup' | 'offered' | 'tenant'>;
  accounts: readonly LookupAccount[];
  accountsLoading?: boolean;
  workspace?: string | null;
}) {
  const openPart = useOpenWorkspacePart();
  const keyed = talk.provider !== 'claude-cli';
  return (
    <>
      {/* One quiet line (board `describe.html`): each part a popover, its words the choice. */}
      <div
        data-slot="describe-line"
        className="flex flex-wrap items-center gap-x-(--cue-space-2) gap-y-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted"
      >
        {keyed ? (
          <span data-slot="key-no-lookups">{START_COPY.keyOnly}</span>
        ) : accounts.length === 0 && accountsLoading ? (
          <LoadingLine />
        ) : accounts.length === 0 ? (
          <span data-slot="no-accounts">{START_COPY.noAccountsShort}</span>
        ) : (
          <>
            <span>{START_COPY.looksIn}</span>
            <Popover.Root>
              <Popover.Trigger
                data-slot="lookups-button"
                className="inline-flex cursor-pointer items-center gap-(--cue-space-1) border-0 bg-transparent p-0 text-accent"
              >
                <UntrustedText text={lookupWords(accounts, talk.lookupsOff, workspace)} />
                <ChevronDown aria-hidden="true" className="size-(--cue-icon-sm)" />
              </Popover.Trigger>
              <Popover.Content align="start" className="flex max-w-96 flex-col gap-(--cue-space-3)">
                <LookupChoice talk={talk} accounts={accounts} loading={accountsLoading} provider={false} />
              </Popover.Content>
            </Popover.Root>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span>{START_COPY.draftsWith}</span>
        <Popover.Root>
          <Popover.Trigger
            data-slot="drafts-button"
            className="inline-flex cursor-pointer items-center gap-(--cue-space-1) border-0 bg-transparent p-0 text-accent"
          >
            {DESCRIBE_COPY.providerNames[talk.provider]}
            <ChevronDown aria-hidden="true" className="size-(--cue-icon-sm)" />
          </Popover.Trigger>
          <Popover.Content align="start" className="flex max-w-80 flex-col gap-(--cue-space-2)">
            <p data-slot="provider-line" className="m-0 text-(length:--cue-text-ui) text-fg">
              {DESCRIBE_COPY.providers[talk.provider]}
            </p>
            {workspace !== null && openPart !== null ? (
              // Chosen in the workspace's AI part (S2), not here.
              <Link
                href="#workspace-ai"
                onClick={(event) => {
                  event.preventDefault();
                  openPart('ai', talk.tenant);
                }}
              >
                {START_COPY.changeIn(workspace)}
              </Link>
            ) : (
              <LookupChoice talk={talk} accounts={[]} provider lookups={false} />
            )}
          </Popover.Content>
        </Popover.Root>
      </div>
      {talk.offered?.length === 0 ? (
        <p data-slot="nothing-available" role="status" className="m-0 text-warn">
          {START_COPY.nothingAvailable}
          {openPart === null ? null : (
            <>
              {' '}
              <Link
                href="#workspace-ai"
                onClick={(event) => {
                  event.preventDefault();
                  openPart('ai', talk.tenant);
                }}
              >
                {START_COPY.chooseOne}
              </Link>
            </>
          )}
        </p>
      ) : null}
    </>
  );
}

/**
 * The start page (screens rework design 2026-11-16, board `describe.html`): "Describe your workflow" with its ⓘ, the
 * words, then one quiet line — what it looks things up in and what drafts it, each a popover — and Start or Start from
 * scratch. Only this workspace's accounts are offered (S2); what drafts it is chosen in the workspace's AI part, linked
 * from its popover, and chosen here only where there is no workspace to choose it in.
 *
 * Opened from a finding of Discover workflows whose write-up couldn't be made (hand-over design 2026-11-22 §8, board
 * `#nowriteup`), the words are the finding's, shown in full and marked From Discover until the person edits them, with
 * how many of its messages are kept as test cases; above them, "Couldn't write up what was seen" and why, with **Try
 * again** where the write-up's request was kept — it spins, asks again, and on an answer gives the seed back
 * (`onSeed`), so a write-up opens What was seen — and **Set up…** when there is no AI account. Started unedited, the
 * words go as a suggestion the person started from, never as their own words (`suggested`).
 *
 * While the person writes their own words, a kept finding of Discover close to them is offered under the text box
 * (kept findings design 2026-11-23 §10): one card, by meaning only, never on a page that came from a finding. **Use what
 * was seen** spins while it reads the finding and, the first time, writes what was seen; then it gives the editor the
 * finding's seed with the person's words (`typed`), and What was seen opens with them on top as You wrote. A write-up
 * that couldn't be made says so on the card, with Try again; a finding gone meanwhile leaves the card.
 *
 * Start checks the workflows the person already has first (`already`; board `describe-already.html`, the owner
 * 2026-12-04): Start spins while it looks, and when one is close, You already have this sets the words beside it, with
 * Back to the words, Build a new one, which goes on with Start and sets it aside for this Describe it, Make a variation
 * and Use this one. None close, Start goes on as before.
 */
export function DescribeStart({
  talk,
  accounts,
  accountsLoading = false,
  onScratch,
  workspace = null,
  seed = null,
  onSeed,
  findings = false,
  typed = '',
  already,
}: {
  talk: Conversation;
  accounts: readonly LookupAccount[];
  /** The accounts are still being read. */
  accountsLoading?: boolean;
  /** Start from scratch instead: the empty designer. */
  onScratch: () => void;
  /** The workspace the draft is for, by its name: what the line says, and where its AI is chosen. */
  workspace?: string | null;
  /** A finding of Discover workflows it opened from: its words, its place and its messages. */
  seed?: DiscoverSeedV1 | null;
  /**
   * The seed with what Try again's write-up came to, or a kept finding's that Use what was seen opened, with the
   * workspace it is kept in; without it, there is no Try again and no card.
   */
  onSeed?: ((seed: DiscoverSeedV1, workspace?: string) => void) | undefined;
  /** The event service keeps Discover's findings: one close to the words may be offered. */
  findings?: boolean;
  /** The person's own words, written before: back from What was seen, they are in the box again. */
  typed?: string;
  /** The workflows the person has, to say "You already have this"; without it, none is offered. */
  already?: AlreadyHave | undefined;
}) {
  const bridge = useBridge();
  const navigate = useShellNavigate();
  const [retrying, setRetrying] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [seeded] = useState(() => (seed === null ? null : seedWords(seed)));
  const [words, setWords] = useState(seeded ?? typed);
  // Discover's words stay someone else's until the person changes them.
  const fromDiscover = seeded !== null && words.trim() === seeded;
  const tooLong = [...words].length > WORDS_MAX;
  const ready = words.trim() !== '' && !tooLong && !talk.running && talk.offered?.length !== 0;
  const send = () => talk.send({ kind: 'message', text: words.trim(), about: null }, { suggested: fromDiscover });
  // Start looks for a workflow the person already has first; until it answers, it spins.
  const [checking, setChecking] = useState(false);
  const start = async () => {
    if (!ready || checking) return;
    if (have.length === 0) {
      send();
      return;
    }
    setChecking(true);
    const hit = await suggestion.checkHave();
    if (!alive.current) return;
    setChecking(false);
    if (hit === null) send();
    else setPeeking(hit);
  };
  const waiting = seed === null ? 0 : seed.examples.length;
  /** Try again: the same request, asked again; what it came to goes back to the editor, which shows it. */
  const tryAgain = async () => {
    if (seed === null || seed.request === null || onSeed === undefined || retrying) return;
    setRetrying(true);
    const result = await askWriteup(bridge, seed.request);
    if (!alive.current) return;
    setRetrying(false);
    onSeed(withWriteup(seed, result));
  };
  const failed = seed?.writeupFailed ?? null;
  // A kept finding close to the person's own words (§10): never on a page that came from a finding.
  const here = talk.tenant ?? null;
  // The examples name their accounts as the pane's do, so each message can be read again (kept findings §9).
  const keptAccounts = useTenantView().tenants.flatMap((tenant) => tenant.accounts);
  const haveList = already?.workflows;
  const haveNames = already?.names;
  const have = useMemo(
    () =>
      seed !== null || haveList === undefined || haveNames === undefined
        ? []
        : haveList.map((workflow) => ({ workflow, text: haveText(workflow, haveNames) })),
    [seed, haveList, haveNames],
  );
  const suggestion = useSuggestion({
    words,
    workspace: here,
    on: findings && seed === null && onSeed !== undefined,
    have,
  });
  const offered = suggestion.offered;
  // You already have this: the workflow Start found, beside the person's words, which stay as they are on this page.
  const [peeking, setPeeking] = useState<HaveWorkflow | null>(null);
  // Use what was seen: the finding being read, and the one whose write-up couldn't be made.
  const [using, setUsing] = useState<string | null>(null);
  const [useFailed, setUseFailed] = useState<string | null>(null);
  const openSeen = async (id: string) => {
    if (here === null || onSeed === undefined || using !== null) return;
    const mine = words.trim();
    setUsing(id);
    setUseFailed(null);
    const opened = await openKept(bridge, here, id);
    if (!alive.current) return;
    setUsing(null);
    if (opened.kind === 'missing') suggestion.notThis(id);
    else if (opened.kind === 'failed') setUseFailed(id);
    else onSeed({ ...seedOfKept(opened.finding, opened.writeup, keptAccounts), typed: mine }, here);
  };
  if (peeking !== null && already !== undefined)
    return (
      <AlreadyPeek
        workflow={peeking}
        words={words.trim()}
        names={already.names}
        onBack={() => setPeeking(null)}
        onDifferent={() => {
          suggestion.notThisWorkflow(peeking.id);
          setPeeking(null);
          send();
        }}
        onVariation={() => already.onVariation(peeking.id, words.trim())}
        onSame={() => already.onSame(peeking.id, words.trim())}
      />
    );
  return (
    <div data-slot="describe-start" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-180 flex-col gap-(--cue-space-4) px-(--cue-space-5) py-(--cue-space-8)">
        <div className="flex items-center gap-(--cue-space-2)">
          <h2 className="m-0 font-semibold text-(length:--cue-text-title) text-fg">{START_COPY.heading}</h2>
          <InfoPopover term={START_COPY.infoTerm} sentences={START_COPY.info} />
        </div>
        {seed === null || failed === null ? null : (
          <p
            role="alert"
            data-slot="writeup-failed"
            className="m-0 flex flex-wrap items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
            <span>{START_COPY.couldntWriteUp(START_COPY.writeupWhy[failed](seed.by === '' ? 'The AI' : seed.by))}</span>
            {failed === 'no-account' && navigate !== null ? (
              <Button
                size="sm"
                variant="ghost"
                className="text-accent"
                onClick={() => navigate({ screen: 'ai-accounts' })}
              >
                {START_COPY.setUp}
              </Button>
            ) : null}
            {seed.request === null || onSeed === undefined ? null : (
              <Button
                size="sm"
                variant="ghost"
                className="text-accent"
                loading={retrying}
                onClick={() => void tryAgain()}
              >
                {START_COPY.tryAgain}
              </Button>
            )}
          </p>
        )}
        <Field name="describe-words" invalid={tooLong}>
          <FieldLabel className="sr-only">{START_COPY.wordsLabel}</FieldLabel>
          <Textarea
            rows={5}
            value={words}
            placeholder={START_COPY.placeholder}
            onChange={(event) => setWords(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void start();
              }
            }}
          />
          {tooLong ? <p className="text-(length:--cue-text-label) text-warn">{START_COPY.tooLong}</p> : null}
        </Field>
        {offered === null ? null : (
          <SuggestCard
            key={offered.id}
            row={offered}
            using={using === offered.id}
            failed={useFailed === offered.id}
            onUse={() => void openSeen(offered.id)}
            onNotThis={() => suggestion.notThis(offered.id)}
          />
        )}
        {seed === null || (!fromDiscover && waiting === 0) ? null : (
          <p
            data-slot="describe-seed"
            className="m-0 flex flex-wrap items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            {fromDiscover ? (
              <Chip tone="accent" variant="tinted" data-slot="from-discover">
                {START_COPY.fromDiscover}
              </Chip>
            ) : null}
            {waiting === 0 ? null : <span data-slot="seed-waiting">{START_COPY.examplesKept(waiting)}</span>}
          </p>
        )}
        <StartLine talk={talk} accounts={accounts} accountsLoading={accountsLoading} workspace={workspace} />
        <div className="flex flex-wrap items-center gap-(--cue-space-2)">
          <Button variant="primary" disabled={!ready} loading={checking} onClick={() => void start()}>
            {checking ? ALREADY_COPY.checking : START_COPY.start}
          </Button>
          <Button variant="secondary" onClick={onScratch}>
            {START_COPY.scratchShort}
          </Button>
        </div>
      </div>
    </div>
  );
}
