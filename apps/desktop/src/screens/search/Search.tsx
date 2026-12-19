import { Button, EmptyState } from '@cueplusplus/ui';
import { Search as SearchIcon, SearchX, UserRound } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { ListDetail } from '../../components/ListDetail.tsx';
import { FilterMenu, ListControls, ListSearch } from '../../components/ListHeader.tsx';
import { NothingOpen, StatusMark } from '../../components/ListItems.tsx';
import type { MenuGroup } from '../../components/MenuButton.tsx';
import { NeedsNewerCli } from '../../components/NeedsNewerCli.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../../components/PageStates.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Screen } from '../../copy.ts';
import { type Loadable, useAppData } from '../../data.tsx';
import { errorMessage, type SearchQueryCall } from '../../ipc.ts';
import type { JoinedMessage, StatusKind } from '../../messages/join.ts';
import { type StoryContext, statusLabel } from '../../messages/story.ts';
import { NavigationProvider, useNavigate } from '../../navigation.tsx';
import {
  envelopedText,
  handleParts,
  namedPeople,
  type PersonView,
  questionProblem,
  readSearchResult,
  type SearchResultView,
  type SearchStatusView,
  type SearchWindow,
  windowSince,
} from '../../search.ts';
import { Meaning } from '../MessageParts.tsx';
import { MessageStory } from '../MessageStory.tsx';
import { AskIcon, MESSAGES_COPY, timeWords } from '../Messages.tsx';
import { ScreenFrame } from '../Screen.tsx';
import { STORY_HELP_SECTION } from '../story-help.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { PEOPLE_COPY, SEARCH_COPY } from './copy.ts';
import { FillBanner, FillOfferView, useFill } from './FillOffer.tsx';
import { seenWhere, useShowsPlace } from './ProfileParts.tsx';
import {
  HitCard,
  PersonName,
  SearchOff,
  SOMEONE_ON_SLACK,
  storyOf,
  storyReads,
  useAccountsInfo,
  useIndexOnOpen,
  usePeople,
  useSearchStatus,
  useSearchSupported,
  useStories,
  useStoryTakes,
} from './parts.tsx';

/** How many hits one search asks for: the most core gives, so a state narrows the best 50 (§6). */
export const SEARCH_LIMIT = 50;

/** The most accounts one search names: Rust's (`search.rs`, `SEARCH_ACCOUNTS_MAX`). */
const SEARCH_ACCOUNTS_MOST = 20;

/** What a search comes to where Search keeps none of the workspace's accounts: nothing, with nothing asked. */
const NOTHING_IN_VIEW: SearchResultView = {
  mode: 'words',
  pending: 0,
  model: null,
  modelNote: null,
  looked: 0,
  ms: 0,
  hits: [],
};

const ANYONE = 'anyone';
const ANY_STATE = 'any';

/** The help's heading for what Ask looks through, whose first line says it of the accounts Search keeps once read. */
const LOOKS_THROUGH = 'What it looks through';

/**
 * The page's help (0.37 design §1): Ask about past messages is Messages' second part, under its title, so its help is
 * this part's, under its own name. What stood as lines on the page (screen text T3) — that nothing leaves this Mac,
 * what Ask looks through, what is not encrypted, why a result is words only — is here too.
 */
export const SEARCH_HELP: PageHelpContent = {
  title: SEARCH_COPY.heading,
  what: [
    'Find what people asked you, by the words you type and by what they mean. It looks only through the messages Agent Comms kept on this Mac, and nothing leaves it.',
  ],
  steps: [
    'Type a question in your own words, such as: what did David ask about invoices? Then press Ask.',
    'Narrow it with From, When and State: who it is from, when it came, and what happened to it. State narrows the closest 50 found.',
    'A name in your question that matches someone offers Only from them. Names prove nothing, so it is only a suggestion.',
    'Open a message to see its story beside the list: what was done with it. Or see everything one person asked.',
    'What is kept, and for how long, is set in Settings → Search on this Mac.',
  ],
  sections: [
    {
      heading: LOOKS_THROUGH,
      lines: [
        'Ask looks through what Agent Comms saw: the messages agents read in the accounts Search keeps, and the replies sent, for as many days as Activity keeps. Messages agents didn’t read aren’t here.',
        'Search keeps what agents read from the day it was turned on. Fill from the past 30 days, above what was found while there is any, keeps what they read before then.',
        `${SEARCH_COPY.local} ${SEARCH_COPY.localWhy}`,
        SEARCH_COPY.notEncrypted,
      ],
    },
    {
      heading: 'Reading the results',
      lines: [
        'The closest come first.',
        `${SEARCH_COPY.partialChip}: ${SEARCH_COPY.partial}`,
        `${SEARCH_COPY.byMeaningChip}: ${SEARCH_COPY.byMeaning}`,
        `${SEARCH_COPY.wordsOnly}: ${SEARCH_COPY.noModel}`,
        'Pending: kept messages not searchable by meaning yet.',
      ],
    },
    { heading: SEARCH_COPY.whenOff, lines: [SEARCH_COPY.offWhy] },
    STORY_HELP_SECTION,
  ],
};

/** The help, with what Ask looks through said of the accounts Search keeps and its days, once its status is read. */
export function searchHelp(status: SearchStatusView | null): PageHelpContent {
  if (status === null) return SEARCH_HELP;
  const coverage = SEARCH_COPY.coverage(
    status.accounts.map((account) => account.alias),
    status.retentionDays,
  );
  return {
    ...SEARCH_HELP,
    sections: SEARCH_HELP.sections?.map((section) =>
      section.heading === LOOKS_THROUGH ? { ...section, lines: [coverage, ...section.lines.slice(1)] } : section,
    ),
  };
}

/** Ask's own words beside Search's: the board's empty states and the filter's captions (board `Ask`). */
export const ASK_COPY = {
  off: 'Search on this Mac is off',
  turnOn: 'Turn it on…',
  nothingKept: 'Nothing found in what’s kept',
  nothing: 'Nothing found',
  nothingNarrowed: 'Nothing found with these filters',
  unreadable: 'Couldn’t ask',
  anyState: 'Any',
} as const;

/**
 * The screen's frame: Messages' own, its title, help and the Ask icon pressed (board `Ask`: Ask about past messages is a
 * mode of Messages' list header, not a page of its own). Pressing the icon again goes back to the list.
 */
function Frame({
  onScreen,
  help = SEARCH_HELP,
  children,
}: {
  onScreen?: ((screen: Screen) => void) | undefined;
  help?: PageHelpContent;
  children: ReactNode;
}) {
  return (
    <ScreenFrame
      filtered
      title={MESSAGES_COPY.title}
      help={help}
      width="full"
      beside={<AskIcon onScreen={onScreen} asking />}
    >
      {children}
    </ScreenFrame>
  );
}

/** Who a person is, as words for a menu's choice: what `PersonName` draws, as plain text, never a handle's ids (W1). */
function personWords(person: PersonView): string {
  if (person.label !== null) return person.label;
  const first = person.handles[0];
  if (person.name === null && first !== undefined && first.handle.startsWith('slack:')) {
    const named = first.name === null ? '' : envelopedText(first.name).trim();
    return named === '' ? SOMEONE_ON_SLACK : named;
  }
  const sender =
    person.name !== null
      ? envelopedText(person.name).trim()
      : first === undefined
        ? null
        : handleParts(first.handle).shown;
  return sender === null || sender === '' ? PEOPLE_COPY.someone : sender;
}

/**
 * Ask about past messages (0.35.0, design 2026-10-26-local-search §6, board `Search`): what people asked, found on this
 * Mac by its words and by its meaning (`search query`), each hit joined to what was done with it as the Messages screen
 * joins it (S4), and its story a press away. Only the person reads it: no agent searches (S13).
 */
export function Search({ onScreen }: { onScreen?: (screen: Screen) => void }) {
  const { supported, installed } = useSearchSupported();
  if (!supported) {
    return (
      <Frame onScreen={onScreen}>
        <NeedsNewerCli feature="search" installed={installed} />
      </Frame>
    );
  }
  return (
    <NavigationProvider onScreen={onScreen}>
      <SearchView onScreen={onScreen} />
    </NavigationProvider>
  );
}

interface Asked {
  text: string;
  person: string | null;
  window: SearchWindow;
}

function SearchView({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined }) {
  const bridge = useBridge();
  const navigate = useNavigate();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const { status, reload: reloadStatus } = useSearchStatus(true);
  const { people, reload: reloadPeople } = usePeople();
  const accounts = useAccountsInfo();
  useIndexOnOpen(true, () => {
    void reloadStatus();
    void reloadPeople();
  });
  // One workspace's accounts that Search keeps (design 2026-11-06-workspaces §12), as `search query --account` names
  // them: null in All, which asks for every account kept, and empty where it keeps none of this workspace's.
  const { accountsInView, showsAccount, view } = useTenantView();
  // From lists who is in the workspace shown, as People does: someone who wrote only elsewhere can't narrow a question here.
  // Their messages' accounts or the places they were seen (discover people design §8).
  const showsPlace = useShowsPlace();
  const peopleInView = useMemo(
    () => (view.kind === 'all' ? people : people.filter((each) => seenWhere(each, showsPlace))),
    [people, view, showsPlace],
  );
  const kept = status.state === 'ready' ? status.value.accounts.map((account) => account.alias) : null;
  const scopeKey =
    accountsInView === null
      ? null
      : JSON.stringify(
          accountsInView.map((account) => account.name).filter((name) => kept === null || kept.includes(name)),
        );
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const [span, setSpan] = useState<SearchWindow>('kept');
  const [asked, setAsked] = useState<Asked | null>(null);
  const [result, setResult] = useState<Loadable<SearchResultView> | null>(null);
  const [state, setState] = useState<StatusKind | typeof ANY_STATE>(ANY_STATE);
  const [open, setOpen] = useState<string | null>(null);
  const askedNumber = useRef(0);
  const days = status.state === 'ready' ? status.value.retentionDays : 30;
  const context: StoryContext = useMemo(() => ({ time: timeWords, home }), [home]);

  const run = useCallback(
    async (next: Asked) => {
      const ask = ++askedNumber.current;
      setAsked(next);
      setResult({ state: 'loading' });
      setState(ANY_STATE);
      const since = windowSince(next.window);
      const scope = scopeKey === null ? null : (JSON.parse(scopeKey) as string[]);
      if (scope?.length === 0) {
        setResult({ state: 'ready', value: NOTHING_IN_VIEW });
        return;
      }
      const call: SearchQueryCall = {
        kind: 'searchQuery',
        text: next.text,
        limit: SEARCH_LIMIT,
        ...(next.person === null ? {} : { person: next.person }),
        ...(since === undefined ? {} : { since }),
        // Rust takes 1 to 20: a workspace with more asks for every account, and its hits are filtered in view below.
        ...(scope === null || scope.length > SEARCH_ACCOUNTS_MOST ? {} : { accounts: scope }),
      };
      let shown: Loadable<SearchResultView>;
      try {
        const answer = await bridge.cli(call);
        if (answer.status === 'ok') {
          const read = readSearchResult(answer.data);
          shown = read === null ? { state: 'error', message: SEARCH_COPY.unreadable } : { state: 'ready', value: read };
        } else {
          shown = {
            state: 'error',
            message:
              answer.status === 'failed'
                ? [answer.message, answer.hint].filter(Boolean).join(' ')
                : SEARCH_COPY.unreadable,
          };
        }
      } catch (error) {
        shown = { state: 'error', message: errorMessage(error) };
      }
      if (ask === askedNumber.current) setResult(shown);
    },
    [bridge, scopeKey],
  );
  // A question already asked is asked again of the workspace now shown.
  const lastScope = useRef(scopeKey);
  useEffect(() => {
    if (lastScope.current === scopeKey) return;
    lastScope.current = scopeKey;
    if (asked !== null) void run(asked);
  }, [scopeKey, asked, run]);

  const ask = (text: string = draft) => {
    const why = questionProblem(text);
    setProblem(why);
    if (why !== null) return;
    void run({ text: text.trim(), person, window: span });
  };
  // From and When narrow a question already asked: it is asked again with them.
  const narrow = (next: { person?: string | null; window?: SearchWindow }) => {
    const chosen = { person: next.person === undefined ? person : next.person, window: next.window ?? span };
    setPerson(chosen.person);
    setSpan(chosen.window);
    if (asked !== null) void run({ text: asked.text, ...chosen });
  };

  // Fill from the past 30 days (sub-navigation T2): Search keeps only what agents read since it was turned on, so a
  // question about older messages finds nothing until the person fills it. Once filled, the question is asked again.
  const fill = useFill(() => {
    void reloadStatus();
    void reloadPeople();
    if (asked !== null) void run(asked);
  });

  // Someone chosen in All, once a workspace they aren't in is shown, is let go: the question then asks everyone here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only who is in view decides it, not a question as it changes.
  useEffect(() => {
    if (person !== null && people.length > 0 && !peopleInView.some((each) => each.id === person)) {
      narrow({ person: null });
    }
  }, [person, people, peopleInView]);

  const hits = useMemo(
    () => (result?.state === 'ready' ? result.value.hits.filter((hit) => showsAccount(hit.account.id)) : null),
    [result, showsAccount],
  );
  const toJoin = useMemo(
    () => (hits === null ? null : hits.map((hit) => ({ sourceId: hit.sourceId, eventId: hit.eventId }))),
    [hits],
  );
  const stories = useStories(toJoin, { days, aliases: accounts.aliases });
  const joinedOf = (sourceId: string): JoinedMessage | null | undefined =>
    stories === null ? undefined : (stories.bySource.get(sourceId) ?? null);
  // Who has each message (0.35.0), read as Messages reads it once a story is open: its Who has it, from here too.
  const storyTakes = useStoryTakes(open !== null);
  const reads = useMemo(
    () =>
      stories === null
        ? null
        : storyReads(stories, days, accounts, {
            takes: storyTakes.takes,
            taking: storyTakes.taking,
            readAt: storyTakes.readAt,
          }),
    [stories, days, accounts, storyTakes.takes, storyTakes.taking, storyTakes.readAt],
  );
  const opened =
    open === null || stories === null || reads === null
      ? undefined
      : storyOf(stories, open, reads, hits?.find((hit) => hit.sourceId === open)?.account);

  const known = status.state === 'ready' ? status.value : null;
  const help = searchHelp(known);
  const toSettings = navigate === null ? undefined : () => navigate({ screen: 'settings', section: 'search' });

  const suggested = asked === null ? [] : namedPeople(asked.text, peopleInView).filter((each) => each.id !== person);
  const states = stateChoices(hits ?? [], joinedOf);
  const shown = (hits ?? []).filter((hit) => {
    if (state === ANY_STATE) return true;
    return joinedOf(hit.sourceId)?.status.kind === state;
  });
  const narrowed = person !== null || span !== 'kept';
  // Found nothing, while earlier messages agents read could still be kept: the empty state offers the fill, once.
  const nothingFound = result?.state === 'ready' && result.value.hits.length === 0;
  const fillInEmpty = nothingFound && fill.fillable;
  // Everything the person who wrote the open one asked: said once, on its story, not on every row.
  const openHit = open === null ? undefined : hits?.find((hit) => hit.sourceId === open);
  const writer = openHit?.person?.id ?? null;
  const seePerson =
    writer === null || navigate === null ? undefined : (
      <Button size="sm" variant="ghost" icon={UserRound} onClick={() => navigate({ screen: 'people', person: writer })}>
        {SEARCH_COPY.seePerson}
      </Button>
    );
  // A hit's story, beside the list: a placeholder while what was done with it is read.
  const detail =
    open === null ? null : opened !== undefined && reads !== null ? (
      <MessageStory
        key={open}
        listed={opened}
        reads={reads}
        context={context}
        onScreen={onScreen}
        onChanged={storyTakes.reload}
        more={seePerson}
      />
    ) : stories === null ? (
      <DetailSkeleton />
    ) : null;

  // From, When and State, behind the filter icon (L2), dotted while any narrows the question.
  const filters: MenuGroup[] = [
    {
      caption: SEARCH_COPY.from,
      items: [
        { id: `from:${ANYONE}`, label: SEARCH_COPY.anyone, checked: person === null },
        ...peopleInView.map((each) => ({
          id: `from:${each.id}`,
          label: personWords(each),
          checked: person === each.id,
        })),
      ],
    },
    {
      caption: SEARCH_COPY.when,
      items: (['kept', 'week', 'today'] as const).map((each) => ({
        id: `when:${each}`,
        label: each === 'kept' ? SEARCH_COPY.windows.kept(days) : SEARCH_COPY.windows[each],
        checked: span === each,
      })),
    },
    ...(states.length <= 1
      ? []
      : [
          {
            caption: SEARCH_COPY.state,
            items: [
              { id: `state:${ANY_STATE}`, label: ASK_COPY.anyState, checked: state === ANY_STATE },
              ...states.map((each) => ({
                id: `state:${each.value}`,
                label: each.label,
                count: each.count,
                checked: state === each.value,
              })),
            ],
          },
        ]),
  ];
  const filter = (id: string) => {
    const [group, value = ''] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    if (group === 'from') narrow({ person: value === ANYONE ? null : value });
    else if (group === 'when') narrow({ window: value as SearchWindow });
    else if (group === 'state') setState(value as StatusKind | typeof ANY_STATE);
  };
  // The list header in Ask's mode (L2, board `Ask`): one row with the question, Ask and the filter icon.
  const controls = (
    <ListControls
      search={
        <ListSearch
          wide
          open
          onOpenChange={() => undefined}
          label={SEARCH_COPY.field}
          placeholder={SEARCH_COPY.placeholder}
          value={draft}
          onValueChange={(value) => {
            setDraft(value);
            setProblem(null);
          }}
          onSubmit={(text) => {
            // Emptying the field asks nothing.
            if (text !== '') ask(text);
          }}
          submit={
            <Button type="submit" size="sm" variant="primary" className="shrink-0">
              {SEARCH_COPY.ask}
            </Button>
          }
        />
      }
    >
      <FilterMenu groups={filters} onPick={filter} set={narrowed || state !== ANY_STATE} />
    </ListControls>
  );
  // What stands under the row, said once and only while it holds: a question refused, Search off, a fill under way.
  const under = (
    <>
      {problem === null ? null : (
        <p role="status" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
          {problem}
        </p>
      )}
      {status.state === 'error' ? (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={status.message} />
        </p>
      ) : null}
      {known !== null && !known.on && known.kept.messages > 0 ? <SearchOff onSettings={toSettings} /> : null}
      {known?.words === 'needs-newer-node' ? <p className="m-0 text-warn">{SEARCH_COPY.needsNode}</p> : null}
      {suggested.length === 0 ? null : (
        <div className="flex flex-wrap items-center gap-(--cue-space-2)" data-slot="search-suggestion">
          {suggested.slice(0, 3).map((each) => (
            <Button key={each.id} size="sm" variant="secondary" onClick={() => narrow({ person: each.id })}>
              {SEARCH_COPY.onlyFrom} <PersonName person={each} inLine />
            </Button>
          ))}
        </div>
      )}
      {result?.state === 'ready' && result.value.hits.length > 0 ? <Mode result={result.value} /> : null}
      {/* A fill under way, or what it came to, stays in sight once something is found. */}
      {fillInEmpty ? null : <FillBanner fill={fill} sticky={false} />}
    </>
  );
  // The page alone, with no list column (board `Ask`: before asking, nothing found, Search off): the row of controls
  // across it, and what the page says under it.
  const alone = (content: ReactNode) => (
    <div data-slot="ask-alone" className="flex min-w-0 flex-col gap-(--cue-space-3)">
      {controls}
      {under}
      <div className="border-border border-t" />
      {content}
    </div>
  );
  const off = known !== null && !known.on && known.kept.messages === 0;
  const empty = off
    ? alone(
        <PageEmpty
          icon={SearchX}
          title={ASK_COPY.off}
          actions={
            toSettings === undefined ? undefined : (
              <Button size="sm" variant="primary" onClick={toSettings}>
                {ASK_COPY.turnOn}
              </Button>
            )
          }
        />,
      )
    : status.state === 'loading' && result === null
      ? // Search's status is still out: the page alone, as before a question, so the row stays where it will be.
        alone(<RowsSkeleton rows={3} />)
      : result === null
        ? alone(
            <div className="flex flex-wrap items-center gap-(--cue-space-2)" data-slot="ask-try">
              <span className="text-(length:--cue-text-ui) text-fg-subtle">{SEARCH_COPY.try}</span>
              {SEARCH_COPY.examples.map((example) => (
                <Button
                  key={example}
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setDraft(example);
                    ask(example);
                  }}
                >
                  {example}
                </Button>
              ))}
            </div>,
          )
        : result.state === 'error'
          ? alone(
              <PageError
                title={ASK_COPY.unreadable}
                reason={<UntrustedText text={result.message} />}
                onRetry={asked === null ? undefined : () => void run(asked)}
              />,
            )
          : nothingFound
            ? alone(
                <PageEmpty
                  icon={SearchIcon}
                  title={fillInEmpty ? ASK_COPY.nothingKept : narrowed ? ASK_COPY.nothingNarrowed : ASK_COPY.nothing}
                  actions={fillInEmpty ? <FillOfferView fill={fill} /> : undefined}
                />,
              )
            : undefined;

  return (
    <Frame onScreen={onScreen} help={help}>
      <ListDetail
        label={SEARCH_COPY.heading}
        busy={status.state === 'loading' || result?.state === 'loading'}
        detail={detail}
        onBack={() => setOpen(null)}
        placeholder={result?.state === 'loading' ? <DetailSkeleton /> : <NothingOpen title={SEARCH_COPY.nothingOpen} />}
        header={
          <>
            {controls}
            {under}
          </>
        }
        {...(empty === undefined ? {} : { empty })}
      >
        {status.state === 'loading' ? (
          <RowsSkeleton />
        ) : result === null || result.state !== 'ready' ? (
          <RowsSkeleton label={SEARCH_COPY.searching} />
        ) : (
          <section aria-label={SEARCH_COPY.count(shown.length)} className="flex min-w-0 flex-col gap-(--cue-space-2)">
            {stories?.problem ? (
              <p role="alert" className="m-0 text-danger">
                {SEARCH_COPY.storyProblem} <UntrustedText text={stories.problem} />
              </p>
            ) : null}
            {shown.length === 0 ? (
              <EmptyState title={SEARCH_COPY.nothingInState} />
            ) : (
              <ul className="m-0 flex min-w-0 list-none flex-col gap-(--cue-space-1) p-0">
                {shown.map((hit) => {
                  const joined = joinedOf(hit.sourceId);
                  return (
                    <HitCard
                      key={hit.sourceId}
                      hit={hit}
                      joined={joined}
                      current={open === hit.sourceId}
                      onOpen={joined ? () => setOpen(hit.sourceId) : undefined}
                    />
                  );
                })}
              </ul>
            )}
          </section>
        )}
      </ListDetail>
    </Frame>
  );
}

/**
 * How a search ran, as chips beside its count (screen text T2), each saying why on hover: Words only, when no local
 * model made it by meaning — with the model's own note when it gave one; or how many kept messages are pending, not
 * searchable by meaning yet. By words and meaning with none pending, nothing.
 */
function Mode({ result }: { result: SearchResultView }) {
  if (result.mode === 'hybrid') {
    return result.pending === 0 ? null : (
      <span className="flex">
        <Meaning meaning={SEARCH_COPY.pending(result.pending)} slot="search-pending">
          <StatusMark tone="neutral">{SEARCH_COPY.pendingChip(result.pending)}</StatusMark>
        </Meaning>
      </span>
    );
  }
  return (
    <span className="flex">
      <Meaning
        meaning={result.modelNote === null ? SEARCH_COPY.noModel : <UntrustedText text={result.modelNote} />}
        slot="search-words-only"
      >
        <StatusMark tone="warn">{SEARCH_COPY.wordsOnly}</StatusMark>
      </Meaning>
    </span>
  );
}

/** The states the joined hits are in, each once, in the join's order, in the chip's words. */
function stateChoices(
  hits: readonly { sourceId: string }[],
  joinedOf: (sourceId: string) => JoinedMessage | null | undefined,
): { value: string; label: string; count: number }[] {
  const seen = new Map<string, { label: string; count: number }>();
  for (const hit of hits) {
    const joined = joinedOf(hit.sourceId);
    if (joined === null || joined === undefined) continue;
    const had = seen.get(joined.status.kind);
    if (had !== undefined) {
      had.count += 1;
      continue;
    }
    seen.set(joined.status.kind, {
      label: statusLabel(joined.status).label.replace(/ by (you|an agent)$/, ''),
      count: 1,
    });
  }
  return [...seen.entries()].map(([value, { label, count }]) => ({ value, label, count }));
}
