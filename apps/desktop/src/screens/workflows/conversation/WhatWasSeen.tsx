/**
 * What was seen (hand-over design 2026-11-22-discover-handover §5; board `workflows-discover-handover.html` `#writeup`,
 * `#info`, `#examples`, `#editing`, `#edited`): New workflow, opened from a finding whose write-up came back, before
 * Describe it starts.
 *
 * - **Top:** the heading, a From Discover chip and an ⓘ; one line under it, the finding's title · how often · its span ·
 *   by the AI; and "From the newest N messages" when the answer was cut and asked again with the newest half.
 * - **The parts, in order:** Starts it · Who and where · How often · What you did · Different times · It would need ·
 *   Not settled (what Describe it asks) · Examples. A line's count sits at its right, "n of N" or "n of N sessions";
 *   How often starts with the app's own line. It would need marks a Slack, Gmail or Linear line ✓ when the workspace has
 *   one, else offers Connect…; the other kinds carry no mark.
 * - **Examples**, folded: who · where · when, and what the person did where it differed; a press shows Discover's copy
 *   as outside text, to read only. Past sessions' acts are listed without text.
 * - **Edit:** a field a part, but It would need: its lines, one a line, without counts, at most 600 characters and 8
 *   lines. A changed part is the person's own, marked **Yours**. Start is off past 4,000 characters in all, and the
 *   field being edited says how many.
 * - **You wrote** (kept findings design 2026-11-23 §10): opened by Use what was seen, what the person wrote on the start
 *   page is on top, as their own words — plain, not someone else's — and goes first when Start is pressed. Back goes to
 *   the start page with them. Their words are not a field here; past 4,000 characters in all, the line under them says
 *   how many.
 *
 * Every word the model or a sender wrote shows through `SenderWords` or `OutsideName`, never as markup. What the page
 * means is in its ⓘ alone. It writes nothing: what it holds goes only when Start is pressed (`onStart`).
 */
import { Button, Chip, Textarea } from '@cueplusplus/ui';
import { ChevronDown, ChevronUp, CircleCheck } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { OutsideName, SenderWords } from '../../../components/OutsideText.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import {
  type DiscoverSeedV1,
  WRITEUP_PARTS,
  WRITEUP_WORDS_MOST,
  type WriteupNeedKind,
  type WriteupPart,
} from '../../../workflows/discover-writeup-types.ts';
import { useLinearConnections } from '../../tenant/LinearPage.tsx';
import { useOpenWorkspacePart } from '../../tenant/TenantProvider.tsx';
import { DISCOVER_WORKFLOWS_COPY } from '../discover/DiscoverWorkflows.tsx';
import { DISCOVER_MODEL_WORDS, whenWords } from '../discover/discover-workflows-model.ts';
import { WRITEUP_COPY as COPY } from './copy.ts';
import { type LookupAccount, StartLine } from './Start.tsx';
import type { Conversation } from './use-conversation.ts';
import {
  changedParts,
  countWords,
  editLines,
  fieldText,
  partLines,
  type ShownLine,
  typedWords,
  WRITEUP_FIELD_MOST,
  WRITEUP_LABELS,
  type WriteupEdits,
  withinField,
  writeupWords,
} from './writeup-words.ts';

/** The kinds a need can be connected for: the workspace's Slack and Gmail accounts, and its Linear. */
export type ConnectableNeed = Extract<WriteupNeedKind, 'slack' | 'gmail' | 'linear'>;

const CONNECTABLE: readonly WriteupNeedKind[] = ['slack', 'gmail', 'linear'];

/** How many examples show before Show all, as the board draws them. */
const FIRST_EXAMPLES = 4;

export interface WhatWasSeenProps {
  /** The finding, with its write-up. */
  readonly seed: DiscoverSeedV1;
  /** What this workspace has: a Slack account, a Gmail one, a Linear connection (null while not read). */
  readonly connected: { readonly slack: boolean; readonly gmail: boolean; readonly linear: boolean | null };
  /** Connect…: where the workspace connects one; null where it can't be opened from here. */
  readonly onConnect: ((need: ConnectableNeed) => void) | null;
  /** The quiet line: what it looks things up in and what drafts it. */
  readonly line: ReactNode;
  /** Start can't send now: a turn runs, or nothing may draft here. */
  readonly startOff: boolean;
  /** Start: what the person changed, by part. */
  readonly onStart: (edits: WriteupEdits) => void;
  /** Back: the finding it came from. */
  readonly onBack: () => void;
}

/**
 * What was seen in the editor: what this workspace has connected — its Slack and Gmail accounts, as Describe it may look
 * in them, and its Linear connections, read only when a line needs Linear — and Connect…, which opens the workspace's
 * Accounts (Slack, Gmail) or its Linear, where Set up sends the person.
 */
export function WhatWasSeenHere({
  seed,
  talk,
  accounts,
  accountsLoading,
  workspace,
  onStart,
  onBack,
}: {
  seed: DiscoverSeedV1;
  talk: Conversation;
  accounts: readonly LookupAccount[];
  accountsLoading: boolean;
  workspace: string | null;
  onStart: (edits: WriteupEdits) => void;
  onBack: () => void;
}) {
  const wantsLinear = seed.writeup?.parts.needs.some((need) => need.need === 'linear') === true;
  const { connections } = useLinearConnections({ off: !wantsLinear });
  const openPart = useOpenWorkspacePart();
  const linear =
    connections === null
      ? null
      : connections.some((connection) => talk.tenant === null || connection.tenant === talk.tenant);
  return (
    <WhatWasSeen
      seed={seed}
      connected={{
        slack: accounts.some((account) => account.channel === 'slack'),
        gmail: accounts.some((account) => account.channel === 'gmail'),
        linear: wantsLinear ? linear : null,
      }}
      onConnect={openPart === null ? null : (need) => openPart(need === 'linear' ? 'linear' : 'accounts', talk.tenant)}
      line={<StartLine talk={talk} accounts={accounts} accountsLoading={accountsLoading} workspace={workspace} />}
      startOff={talk.running || talk.offered?.length === 0}
      onStart={onStart}
      onBack={onBack}
    />
  );
}

export function WhatWasSeen({ seed, connected, onConnect, line, startOff, onStart, onBack }: WhatWasSeenProps) {
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState<WriteupEdits>({});
  const [focused, setFocused] = useState<WriteupPart | null>(null);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [allExamples, setAllExamples] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  if (seed.writeup === null) return null;
  const now = Date.now();
  const changed = new Set(changedParts(seed, edits, now));
  const length = [...writeupWords(seed, edits).words].length;
  const over = length > WRITEUP_WORDS_MOST;
  const messages = Math.max(0, seed.count - seed.acts.length);
  // A part with nothing in it is left out, unless it can be written in or the person emptied it.
  const parts = WRITEUP_PARTS.filter(
    (part) =>
      (editing && part !== 'needs') || part === 'often' || changed.has(part) || partLines(seed, part, now).length > 0,
  );
  const ai = seed.by === '' ? 'The AI' : seed.by;
  const typed = typedWords(seed);

  /** A need's mark: ✓ when it is connected, Connect… when it is not, nothing while unknown or for the other kinds. */
  const mark = (need: WriteupNeedKind | null): { before: ReactNode; after: ReactNode } => {
    if (need === null || !CONNECTABLE.includes(need)) return { before: null, after: null };
    const has = connected[need as ConnectableNeed];
    if (has === true)
      return {
        before: (
          <CircleCheck
            data-slot="need-connected"
            role="img"
            aria-label={COPY.connected}
            className="size-3.5 shrink-0 self-center text-ok"
          />
        ),
        after: null,
      };
    if (has === null || onConnect === null) return { before: null, after: null };
    return {
      before: null,
      after: (
        <Button
          size="sm"
          variant="ghost"
          data-slot="need-connect"
          className="ml-auto shrink-0 text-accent"
          onClick={() => onConnect(need as ConnectableNeed)}
        >
          {COPY.connect}
        </Button>
      ),
    };
  };

  /** One of the write-up's lines: the model's words someone else's, the app's its own, its count at the right. */
  const shownLine = (each: ShownLine, index: number) => {
    const { before, after } = mark(each.need);
    return (
      <li key={index} data-slot="writeup-line" className="flex min-w-0 items-baseline gap-(--cue-space-2)">
        {before}
        <span data-slot="writeup-text" className="min-w-0 text-fg">
          {each.app ? each.text : <SenderWords text={each.text} />}
        </span>
        {each.count === null ? null : (
          <span
            data-slot="writeup-count"
            className="ml-auto shrink-0 whitespace-nowrap ps-(--cue-space-3) text-(length:--cue-text-label) text-fg-subtle tabular-nums"
          >
            {countWords(each.count)}
          </span>
        )}
        {after}
      </li>
    );
  };

  /** The person's own line of a part they changed: plain, without a count. */
  const ownLine = (text: string, index: number) => (
    <li key={index} data-slot="writeup-line" className="flex min-w-0 items-baseline gap-(--cue-space-2)">
      <span data-slot="writeup-text" className="min-w-0 text-fg">
        <UntrustedText text={text} />
      </span>
    </li>
  );

  const label = (part: WriteupPart) => (
    <span
      data-slot="writeup-label"
      className="flex flex-wrap items-start gap-(--cue-space-2) pt-px text-(length:--cue-text-ui) text-fg-subtle"
    >
      <span>{WRITEUP_LABELS[part]}</span>
      {part === 'open' ? (
        <Chip tone="neutral" variant="tinted">
          {COPY.describeAsks}
        </Chip>
      ) : null}
      {changed.has(part) ? (
        <Chip tone="accent" variant="tinted" data-slot="writeup-yours">
          {COPY.yours}
        </Chip>
      ) : null}
    </span>
  );

  const ROW =
    'grid min-w-0 grid-cols-[9.5rem_minmax(0,1fr)] gap-x-(--cue-space-4) gap-y-(--cue-space-1) border-border border-t py-(--cue-space-3) first:border-t-0';

  const partRow = (part: WriteupPart) => {
    if (editing && part !== 'needs') {
      const value = edits[part] ?? fieldText(seed, part, now);
      return (
        <div key={part} data-slot="writeup-part" data-part={part} className={ROW}>
          {label(part)}
          <div className="flex min-w-0 flex-col gap-(--cue-space-1)">
            <Textarea
              aria-label={WRITEUP_LABELS[part]}
              rows={Math.min(WRITEUP_FIELD_MOST.lines, Math.max(2, value.split('\n').length))}
              maxLength={WRITEUP_FIELD_MOST.chars}
              value={value}
              onFocus={() => setFocused(part)}
              onChange={(event) => {
                const next = withinField(event.target.value);
                setFocused(part);
                setEdits((before) => ({ ...before, [part]: next }));
              }}
            />
            {over && focused === part ? (
              <p data-slot="writeup-chars" className="m-0 text-(length:--cue-text-label) text-warn">
                {COPY.chars(length, WRITEUP_WORDS_MOST)}
              </p>
            ) : null}
          </div>
        </div>
      );
    }
    const edit = edits[part];
    return (
      <div key={part} data-slot="writeup-part" data-part={part} className={ROW}>
        {label(part)}
        <ul className="m-0 flex min-w-0 list-none flex-col gap-(--cue-space-1) p-0">
          {changed.has(part) && edit !== undefined
            ? editLines(edit).map(ownLine)
            : partLines(seed, part, now).map(shownLine)}
        </ul>
      </div>
    );
  };

  const examples = allExamples ? seed.examples : seed.examples.slice(0, FIRST_EXAMPLES);
  const Chevron = examplesOpen ? ChevronUp : ChevronDown;
  const C = DISCOVER_WORKFLOWS_COPY;

  return (
    <div data-slot="what-was-seen" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-180 flex-col gap-(--cue-space-4) px-(--cue-space-5) py-(--cue-space-8)">
        <div className="flex flex-col gap-(--cue-space-1)">
          <div className="flex flex-wrap items-center gap-(--cue-space-2)">
            <h2 className="m-0 font-semibold text-(length:--cue-text-title) text-fg">{COPY.heading}</h2>
            <Chip tone="accent" variant="tinted" data-slot="from-discover">
              {COPY.fromDiscover}
            </Chip>
            <InfoPopover term={COPY.heading} label={COPY.about} sentences={COPY.info(ai, messages)} />
          </div>
          <p data-slot="writeup-sub" className="m-0 text-(length:--cue-text-ui) text-fg-subtle">
            <SenderWords text={seed.title} />
            {COPY.sub(seed.count, seed.span, seed.by)}
          </p>
          {seed.writeup.newest === null ? null : (
            <p data-slot="writeup-newest" className="m-0 text-(length:--cue-text-ui) text-fg-subtle">
              {COPY.newest(seed.writeup.newest)}
            </p>
          )}
        </div>
        <section
          aria-label={COPY.heading}
          data-slot="writeup"
          className="rounded-surface border border-border bg-surface-1 px-(--cue-space-4) shadow-(--cue-shadow-1)"
        >
          {typed === '' ? null : (
            // The person's own words, on top: theirs, so plain text and never marked as someone else's.
            <div data-slot="writeup-part" data-part="typed" className={ROW}>
              <span
                data-slot="writeup-label"
                className="flex flex-wrap items-start gap-(--cue-space-2) pt-px text-(length:--cue-text-ui) text-fg-subtle"
              >
                <span>{COPY.youWrote}</span>
              </span>
              <div className="flex min-w-0 flex-col gap-(--cue-space-1)">
                <p data-slot="writeup-typed" className="m-0 min-w-0 whitespace-pre-wrap break-words text-fg">
                  {typed}
                </p>
                {over && !editing ? (
                  <p data-slot="writeup-chars" className="m-0 text-(length:--cue-text-label) text-warn">
                    {COPY.chars(length, WRITEUP_WORDS_MOST)}
                  </p>
                ) : null}
              </div>
            </div>
          )}
          {parts.map(partRow)}
          <div data-slot="writeup-part" data-part="examples" className={ROW}>
            <span
              data-slot="writeup-label"
              className="flex flex-wrap items-start gap-(--cue-space-2) pt-px text-(length:--cue-text-ui) text-fg-subtle"
            >
              <span>{COPY.examplesLabel}</span>
            </span>
            <div className="min-w-0">
              <button
                type="button"
                data-slot="writeup-examples-toggle"
                aria-expanded={examplesOpen}
                onClick={() => setExamplesOpen((was) => !was)}
                className="inline-flex cursor-pointer items-center gap-(--cue-space-1) rounded-control border-0 bg-transparent px-(--cue-space-1) py-px text-(length:--cue-text-ui) text-fg-muted hover:bg-surface-2 hover:text-fg"
              >
                {COPY.examples(seed.examples.length)}
                <Chevron aria-hidden="true" className="size-3.5 text-fg-subtle" />
              </button>
            </div>
            {!examplesOpen ? null : (
              <div
                data-slot="writeup-examples"
                className="col-span-2 rounded-control bg-surface-2 px-(--cue-space-3) text-(length:--cue-text-ui)"
              >
                <ul className="m-0 flex list-none flex-col p-0">
                  {examples.map((example) => (
                    <li
                      key={example.id === '' ? example.sourceId : example.id}
                      data-slot="writeup-example"
                      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-(--cue-space-3) gap-y-px border-border border-t py-(--cue-space-2) first:border-t-0"
                    >
                      <span data-slot="example-who" className="min-w-0 truncate font-medium text-fg">
                        <SenderWords text={example.who ?? DISCOVER_MODEL_WORDS.someone} />
                        <span className="font-normal text-fg-muted">{' · '}</span>
                        <span className="font-normal text-fg-muted">
                          <SenderWords text={example.where} />
                        </span>
                      </span>
                      <span
                        data-slot="example-when"
                        className="text-(length:--cue-text-label) text-fg-subtle tabular-nums"
                      >
                        {whenWords(example.at, now)}
                      </span>
                      {opened.has(example.sourceId) ? (
                        <span className="col-span-2 min-w-0 text-fg">
                          <OutsideName text={example.preview} />
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-slot="example-open"
                          onClick={() => setOpened((was) => new Set([...was, example.sourceId]))}
                          className="col-span-2 min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-start text-fg-muted hover:text-fg"
                        >
                          <SenderWords text={example.preview} />
                        </button>
                      )}
                      {example.did === null ? null : (
                        <span
                          data-slot="example-did"
                          className="col-span-2 min-w-0 text-(length:--cue-text-label) text-fg-subtle"
                        >
                          <SenderWords text={example.did} />
                        </span>
                      )}
                    </li>
                  ))}
                  {!allExamples && seed.examples.length > FIRST_EXAMPLES
                    ? null
                    : seed.acts.map((act, index) => (
                        <li
                          // biome-ignore lint/suspicious/noArrayIndexKey: the acts come in their order and never move.
                          key={index}
                          data-slot="writeup-act"
                          className="flex min-w-0 items-baseline gap-(--cue-space-2) border-border border-t py-(--cue-space-2) first:border-t-0"
                        >
                          <span className="min-w-0 flex-1 truncate text-fg">
                            {C.sessionIn(act.project, C.sessionActs[act.kind])}
                            {' · '}
                            <SenderWords text={act.where} />
                          </span>
                          <span className="shrink-0 text-(length:--cue-text-label) text-fg-subtle tabular-nums">
                            {whenWords(act.at, now)}
                          </span>
                        </li>
                      ))}
                </ul>
                {allExamples || seed.examples.length <= FIRST_EXAMPLES ? null : (
                  <div className="flex items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) text-(length:--cue-text-label) text-fg-subtle">
                    <span>{COPY.more(seed.examples.length - FIRST_EXAMPLES)}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto text-accent"
                      onClick={() => setAllExamples(true)}
                    >
                      {COPY.showAll(seed.examples.length)}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
        {line}
        <div data-slot="writeup-actions" className="flex flex-wrap items-center gap-(--cue-space-2)">
          {editing ? (
            <Button variant="primary" onClick={() => setEditing(false)}>
              {COPY.done}
            </Button>
          ) : (
            <>
              <Button variant="primary" disabled={startOff || over} onClick={() => onStart(edits)}>
                {COPY.start}
              </Button>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                {COPY.edit}
              </Button>
              <Button variant="secondary" onClick={onBack}>
                {COPY.back}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
